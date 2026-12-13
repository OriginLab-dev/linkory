import { Router } from "express";
import type { RequestHandler } from "express";
import mongoose from "mongoose";
import type { Connection, Types } from "mongoose";
import { createCatalogRouter, initializeCatalogIndexes } from "./catalog.js";
import { createInventoryRouter, initializeInventoryIndexes } from "./inventory.js";
import { createTransferRouter, initializeTransferIndexes } from "./stock-transfers.js";
import { createStockCountRouter, initializeStockCountIndexes } from "./stock-counts.js";
import { createReconciliationRouter, initializeReconciliationIndexes } from "./reconciliation.js";
import { createSalesRouter, initializeSalesIndexes } from "./sales.js";
import { createAIRouter } from "./ai.js";
import { createWorkspaceHeaderRouter } from "./workspace-header.js";
import { createTeamRouter } from "./workspace-team.js";
import { createActivityRouter, recordActivity } from "./workspace-activity.js";
import { createMongoRateLimiter } from "./rate-limit.js";
import { invalid, isDuplicateKey, record, text } from "./workspace-data.js";
import { AuthError, authErrorHandler } from "./workspace-auth.js";
import type { RequireAuth, WorkspaceLocals } from "./workspace-auth.js";

import type { ProductPhotoStore } from "./product-photos.js";

type Database = NonNullable<Connection["db"]>;
type Id = Types.ObjectId;

export async function createWorkspaceRouter(db: Database, requireAuth: RequireAuth, photoStore?: ProductPhotoStore) {
  const locations = db.collection<{ _id: Id; shopId: Id; name: string; isMain: boolean }>("locations");
  await Promise.all([
    initializeCatalogIndexes(db), initializeInventoryIndexes(db), initializeSalesIndexes(db),
    initializeTransferIndexes(db), initializeStockCountIndexes(db),
    initializeReconciliationIndexes(db),
    locations.createIndex({ shopId: 1, name: 1 }, { unique: true, collation: { locale: "en", strength: 2 } }),
    db.collection("auditEvents").createIndex({ shopId: 1, createdAt: -1, _id: -1 }),
    db.collection("aiUsage").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("digestDeliveries").createIndex({ shopId: 1, weekKey: 1 }, { unique: true }),
    db.collection("reorderAlertStates").createIndex({ shopId: 1, locationId: 1, skuId: 1 }, { unique: true }),
  ]);
  const router = Router();
  const allowWrite = await createMongoRateLimiter(db, { windowMs: 60_000, limit: 300 });

  // Express 5 forwards a rejected async middleware promise to the error handler, so a database
  // failure here becomes a normal 500 instead of an unhandled rejection.
  router.use(async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      next();
      return;
    }
    const token = /(?:^|;\s*)linkory_sid=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? "")?.[1];
    const result = await allowWrite(token ?? req.ip ?? "unknown");
    if (!result.allowed) {
      res.set("Retry-After", String(result.retryAfter)).status(429).json({
        code: "RATE_LIMITED",
        message: "Too many changes in a short time. Wait a moment and try again.",
      });
      return;
    }
    next();
  });

  const overview: RequestHandler<Record<string, string>, unknown, unknown, unknown, WorkspaceLocals> = async (_req, res) => {
    const { shopId, role, assignedLocationIds } = res.locals.workspace;
    const filter = role === "owner" ? { shopId } : { shopId, _id: { $in: assignedLocationIds } };
    const [visible, productCount, openingCount, firstSale] = await Promise.all([
      locations.find(filter).sort({ isMain: -1, name: 1 }).toArray(),
      role === "owner" ? db.collection("products").countDocuments({ shopId, isArchived: false }) : Promise.resolve(0),
      role === "owner" ? db.collection("inventoryMovements").countDocuments({ shopId, type: "opening_stock" }) : Promise.resolve(0),
      role === "owner" ? db.collection("sales").findOne({ shopId }, { projection: { _id: 1 } }) : Promise.resolve(null),
    ]);
    res.json({
      locations: visible.map(({ _id, name, isMain }) => ({ id: _id, name, isMain })),
      ...(role === "owner" && { setup: { hasProducts: productCount > 0, hasOpeningStock: openingCount > 0, hasSales: Boolean(firstSale) } }),
    });
  };
  router.get("/", requireAuth(), overview);
  router.post("/locations", requireAuth({ role: "owner" }), async (req, res) => {
    const { shopId }: WorkspaceLocals["workspace"] = res.locals.workspace;
    const name = text(record(req.body).name, "name", "location name", 100);
    const location = { _id: new mongoose.Types.ObjectId(), shopId, name, isMain: false };
    try {
      await mongoose.connection.transaction(async (session) => {
        await locations.insertOne(location, { session });
      });
    } catch (error) {
      if (isDuplicateKey(error)) throw new AuthError(409, "LOCATION_NAME_EXISTS", "A location already has that name.");
      throw error;
    }
    res.status(201).json({ id: location._id, name, isMain: false });
  });

  const settings: RequestHandler<Record<string, string>, unknown, unknown, unknown, WorkspaceLocals> = async (_req, res) => {
    const { shopId, userId } = res.locals.workspace;
    const [profile, owner] = await Promise.all([
      db.collection("shops").findOne({ _id: shopId }, { projection: {
        businessName: 1, displayName: 1, shopCode: 1, shopType: 1, customShopType: 1, currency: 1,
        timeZone: 1, phone: 1, gstin: 1, address: 1, description: 1, taxRateBps: 1, taxMode: 1, receiptFooter: 1,
        weeklyDigestEnabled: 1,
      } }),
      db.collection("users").findOne({ _id: userId }, { projection: { email: 1, recoveryEmailVerifiedAt: 1 } }),
    ]);
    if (!profile || !owner) throw new AuthError(401, "SESSION_REQUIRED", "Please sign in again.");
    res.json({
      profile,
      recovery: { email: owner.email, verified: Boolean(owner.recoveryEmailVerifiedAt) },
    });
  };
  router.get("/settings", requireAuth({ role: "owner" }), settings);
  router.patch("/settings/checkout", requireAuth({ role: "owner" }), async (req, res) => {
    const scope: WorkspaceLocals["workspace"] = res.locals.workspace;
    const body = record(req.body);
    const taxRateBps = body.taxRateBps;
    if (typeof taxRateBps !== "number" || !Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) {
      invalid("taxRateBps", "Enter a tax rate from 0% to 100% with up to two decimal places.");
    }
    if (body.taxMode !== "inclusive" && body.taxMode !== "exclusive") invalid("taxMode", "Choose how tax is included in prices.");
    const receiptFooter = text(body.receiptFooter, "receiptFooter", "receipt footer", 300, false);
    await mongoose.connection.transaction(async (session) => {
      const result = await db.collection("shops").updateOne({ _id: scope.shopId }, { $set: { taxRateBps, taxMode: body.taxMode, receiptFooter } }, { session });
      if (!result.matchedCount) throw new AuthError(404, "SHOP_NOT_FOUND", "This shop could not be loaded.");
      if (result.modifiedCount) await recordActivity(db, scope, session, "checkout_updated", "Checkout settings");
    });
    res.status(204).end();
  });
  router.patch("/settings/digest", requireAuth({ role: "owner" }), async (req, res) => {
    const scope: WorkspaceLocals["workspace"] = res.locals.workspace;
    const body = record(req.body);
    if (typeof body.weeklyDigestEnabled !== "boolean") {
      invalid("weeklyDigestEnabled", "Choose whether to receive the weekly owner summary email.");
    }
    await db.collection("shops").updateOne(
      { _id: scope.shopId },
      { $set: { weeklyDigestEnabled: body.weeklyDigestEnabled } },
    );
    res.status(204).end();
  });
  router.use(createCatalogRouter(db, requireAuth, photoStore));
  router.use(createInventoryRouter(db, requireAuth));
  router.use(createTransferRouter(db, requireAuth));
  router.use(createStockCountRouter(db, requireAuth));
  router.use(createReconciliationRouter(db, requireAuth));
  router.use(createSalesRouter(db, requireAuth));
  router.use(await createAIRouter(db, requireAuth));
  router.use(createWorkspaceHeaderRouter(db, requireAuth));
  router.use(createTeamRouter(db, requireAuth));
  router.use(createActivityRouter(db, requireAuth));
  router.use(authErrorHandler);
  return router;
}
