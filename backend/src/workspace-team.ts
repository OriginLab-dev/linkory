import { randomBytes } from "node:crypto";
import { Router } from "express";
import mongoose from "mongoose";
import type { Membership, Session, User } from "./auth.js";
import { hashPassword, PasswordCapacityError } from "./credentials.js";
import { recordActivity } from "./workspace-activity.js";
import { AuthError } from "./workspace-auth.js";
import type { RequireAuth, WorkspaceScope } from "./workspace-auth.js";
import { identifier, invalid, isDuplicateKey, record, text } from "./workspace-data.js";
import type { Database, Id, LocationDocument } from "./workspace-data.js";

const permissionKeys = ["pos", "receiveStock", "adjustStock", "returns", "viewCosts", "viewReports", "aiInsights"] as const;

function accessFrom(body: Record<string, unknown>) {
  const preset = body.preset;
  if (preset !== "cashier" && preset !== "inventory") invalid("preset", "Choose a role preset.");
  const supplied = body.permissions === undefined ? {} : record(body.permissions, "permissions");
  for (const [key, value] of Object.entries(supplied)) {
    if (!permissionKeys.some((permission) => permission === key) || typeof value !== "boolean") {
      invalid("permissions", "Choose valid permissions.");
    }
  }
  const permissions = Object.fromEntries(permissionKeys.map((key) => [
    key, supplied[key] ?? (preset === "cashier" ? key === "pos" : key === "receiveStock"),
  ])) as Record<string, boolean>;
  return { preset, permissions } as const;
}

async function temporaryCredential() {
  const temporaryPassword = randomBytes(15).toString("base64url");
  const passwordHash = await hashPassword(temporaryPassword).catch((error: unknown) => {
    if (error instanceof PasswordCapacityError) throw new AuthError(429, "TOO_MANY_ATTEMPTS", "Try again in a moment.");
    throw error;
  });
  const temporaryPasswordExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  return { temporaryPassword, passwordHash, temporaryPasswordExpiresAt };
}

function workerView(worker: Membership, fullName: string) {
  return {
    id: worker._id, fullName, workerId: worker.workerId, isActive: worker.isActive,
    preset: worker.preset ?? (worker.permissions?.receiveStock && !worker.permissions.pos ? "inventory" : "cashier"),
    permissions: worker.permissions ?? {}, assignedLocationIds: worker.assignedLocationIds,
  };
}

export function createTeamRouter(db: Database, requireAuth: RequireAuth) {
  const router = Router();
  const owner = requireAuth({ role: "owner" });
  const memberships = db.collection<Membership>("memberships");
  const users = db.collection<User>("users");
  const shops = db.collection<{ _id: Id; shopCode: string }>("shops");
  const locations = db.collection<LocationDocument>("locations");
  const sessions = db.collection<Session>("sessions");

  function workerFilter(scope: WorkspaceScope, id: unknown) {
    return { _id: identifier(id, "id"), shopId: scope.shopId, role: "worker" as const };
  }

  const missingWorker = () => new AuthError(404, "WORKER_NOT_FOUND", "That worker is not available in this shop.");

  async function assignedLocations(shopId: Id, value: unknown) {
    const available = await locations.find({ shopId }).sort({ isMain: -1, _id: 1 }).toArray();
    if (available.length === 1) return [available[0]!._id];
    if (!Array.isArray(value) || !value.length || value.length > available.length) {
      invalid("assignedLocationIds", "Choose at least one shop location.");
    }
    const selected = [...new Set(value.map((id: unknown) => identifier(id, "assignedLocationIds").toHexString()))];
    const assigned = available.filter(({ _id }) => selected.includes(_id.toHexString())).map(({ _id }) => _id);
    if (assigned.length !== selected.length) invalid("assignedLocationIds", "Choose locations in this shop.");
    return assigned;
  }

  router.get("/team", owner, async (_req, res) => {
    const { shopId }: WorkspaceScope = res.locals.workspace;
    const [shop, workers] = await Promise.all([
      shops.findOne({ _id: shopId }, { projection: { shopCode: 1 } }),
      memberships.find({ shopId, role: "worker" }).sort({ workerId: 1 }).toArray(),
    ]);
    const people = await users.find({ _id: { $in: workers.map(({ userId }) => userId) } })
      .project<{ _id: Id; fullName: string }>({ fullName: 1 }).toArray();
    const names = new Map(people.map(({ _id, fullName }) => [_id.toHexString(), fullName]));
    res.json({ shopCode: shop?.shopCode, workers: workers.map((worker) => workerView(worker, names.get(worker.userId.toHexString()) ?? "Former user")) });
  });

  router.post("/team", owner, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const body = record(req.body);
    const fullName = text(body.fullName, "fullName", "full name", 120);
    const workerId = text(body.workerId, "workerId", "worker ID", 80).toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{0,79}$/.test(workerId)) invalid("workerId", "Use letters, numbers, hyphens, or underscores for the worker ID.");
    const access = accessFrom(body);
    const assignedLocationIds = await assignedLocations(scope.shopId, body.assignedLocationIds);
    const { temporaryPassword, passwordHash, temporaryPasswordExpiresAt } = await temporaryCredential();
    const user: User = { _id: new mongoose.Types.ObjectId(), fullName, passwordHash, credentialVersion: 1 };
    const worker: Membership = {
      _id: new mongoose.Types.ObjectId(), userId: user._id, shopId: scope.shopId, role: "worker", workerId, isActive: true,
      ...access, assignedLocationIds, mustChangePassword: true, temporaryPasswordExpiresAt,
    };
    const shop = await shops.findOne({ _id: scope.shopId });
    try {
      await mongoose.connection.transaction(async (session) => {
        await users.insertOne(user, { session });
        await memberships.insertOne(worker, { session });
        await recordActivity(db, scope, session, "worker_added", workerId);
      });
    } catch (error) {
      if (isDuplicateKey(error)) throw new AuthError(409, "workerId", "That worker ID is already in use in this shop.");
      throw error;
    }
    res.status(201).json({ worker: workerView(worker, fullName), shopCode: shop?.shopCode, temporaryPassword, temporaryPasswordExpiresAt });
  });

  router.patch("/team/:id", owner, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const filter = workerFilter(scope, req.params.id);
    const body = record(req.body);
    const access = accessFrom(body);
    const assignedLocationIds = body.assignedLocationIds === undefined ? undefined : await assignedLocations(scope.shopId, body.assignedLocationIds);
    await mongoose.connection.transaction(async (session) => {
      const worker = await memberships.findOneAndUpdate(filter, {
        $set: { ...access, ...(assignedLocationIds && { assignedLocationIds }) },
      }, { session });
      if (!worker) throw missingWorker();
      const permissionsChanged = permissionKeys.some(
        (key) => (worker.permissions?.[key] ?? false) !== access.permissions[key],
      );
      await recordActivity(db, scope, session, "worker_updated", worker.workerId ?? "");
      // A worker keeps a signed-in session in every open tab, so a changed grant must end those
      // sessions and force a fresh sign-in. It shares the transaction with the permission update.
      if (permissionsChanged) await sessions.deleteMany({ userId: worker.userId, membershipId: worker._id }, { session });
    });
    res.status(204).end();
  });

  router.patch("/team/:id/status", owner, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const filter = workerFilter(scope, req.params.id);
    const { isActive, confirmed } = record(req.body);
    if (typeof isActive !== "boolean" || confirmed !== true) invalid("confirmed", "Confirm the worker status change.");
    await mongoose.connection.transaction(async (session) => {
      const worker = await memberships.findOneAndUpdate(filter, { $set: { isActive } }, { session });
      if (!worker) throw missingWorker();
      if (worker.isActive === isActive) return;
      if (!isActive) await sessions.deleteMany({ userId: worker.userId, membershipId: worker._id }, { session });
      await recordActivity(db, scope, session, isActive ? "worker_reactivated" : "worker_deactivated", worker.workerId ?? "");
    });
    res.status(204).end();
  });

  router.post("/team/:id/reset-password", owner, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const filter = workerFilter(scope, req.params.id);
    const { temporaryPassword, passwordHash, temporaryPasswordExpiresAt } = await temporaryCredential();
    const result = await mongoose.connection.transaction(async (session) => {
      const worker = await memberships.findOneAndUpdate({ ...filter, isActive: true }, {
        $set: { mustChangePassword: true, temporaryPasswordExpiresAt },
      }, { session });
      if (!worker) throw missingWorker();
      const user = await users.findOneAndUpdate({ _id: worker.userId }, { $set: { passwordHash }, $inc: { credentialVersion: 1 } }, { session });
      if (!user) throw missingWorker();
      await sessions.deleteMany({ userId: user._id }, { session });
      await recordActivity(db, scope, session, "worker_password_reset", worker.workerId ?? "");
      return workerView(worker, user.fullName);
    });
    const shop = await shops.findOne({ _id: scope.shopId });
    res.json({ worker: result, shopCode: shop?.shopCode, temporaryPassword, temporaryPasswordExpiresAt });
  });

  return router;
}
