import { randomBytes, randomInt } from "node:crypto";
import { Router } from "express";
import type { CookieOptions, Request, Response } from "express";
import mongoose from "mongoose";
import type { Connection } from "mongoose";
import { digest, hashPassword, PasswordCapacityError, verifyPassword } from "./credentials.js";
import { createAccountMailer } from "./account-mail.js";
import { AuthError, authErrorHandler, createWorkspaceGuard } from "./workspace-auth.js";

type Id = mongoose.Types.ObjectId;
type Database = NonNullable<Connection["db"]>;
type SessionType = "workspace" | "workspace_selection" | "first_password";
export type User = { _id: Id; fullName: string; email?: string; passwordHash: string; credentialVersion: number; recoveryEmailVerifiedAt?: Date };
type Shop = { _id: Id; shopCode: string; displayName: string; businessName: string; shopType: string; currency: string; timeZone: string };
export type Membership = {
  _id: Id;
  userId: Id;
  shopId: Id;
  role: "owner" | "worker";
  workerId?: string;
  preset?: "cashier" | "inventory";
  signInCount?: number;
  isActive: boolean;
  assignedLocationIds: Id[];
  permissions?: Record<string, boolean>;
  mustChangePassword?: boolean;
  temporaryPasswordExpiresAt?: Date;
};
export type Session = {
  tokenHash: string;
  type: SessionType;
  userId: Id;
  credentialVersion: number;
  membershipId?: Id;
  shopId?: Id;
  createdAt?: Date;
  expiresAt: Date;
};
type AccountToken = {
  tokenHash: string;
  purpose: "verify" | "reset";
  userId: Id;
  email: string;
  credentialVersion: number;
  expiresAt: Date;
};

const shopTypes = ["Grocery & general retail", "Electrical & electronics", "Clothing", "Footwear", "Other"];
const ownerPermissions = { pos: true, receiveStock: true, adjustStock: true, returns: true, viewCosts: true, viewReports: true, aiInsights: true };
const plainCookieName = "linkory_sid";
const secureCookieName = "__Host-linkory_sid";
const minute = 60_000;
const workspaceLifetime = 7 * 24 * 60 * minute;
const limitedLifetime = 10 * minute;
const rateWindow = 15 * minute;
const lockWindow = 60 * minute;

function invalid(field: string, message: string): never {
  throw new AuthError(422, field, message);
}

function input(body: Request["body"], field: string, label: string, max: number, required = true) {
  const value: unknown = body?.[field];
  if (value === undefined && !required) return "";
  if (typeof value !== "string" || value.length > max || (required && !value.trim())) {
    invalid(field, `Enter a valid ${label} (up to ${max} characters).`);
  }
  return value.trim();
}

function passwordFrom(body: Request["body"], field: string, isNew = false) {
  const value: unknown = body?.[field];
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    invalid(field, "Enter a password of up to 256 characters.");
  }
  if (isNew && Array.from(value).length < 15) invalid(field, "Use at least 15 characters for your password.");
  return value;
}

function emailFrom(body: Request["body"]) {
  const email = input(body, "email", "email address", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid("email", "Enter a valid email address.");
  return email;
}

function duplicate(error: unknown, field?: string) {
  return error instanceof mongoose.mongo.MongoServerError && error.code === 11000 &&
    (!field || Object.hasOwn(error.keyPattern ?? {}, field));
}

function missingSession(): never {
  throw new AuthError(401, "SESSION_REQUIRED", "Please sign in again.");
}

function throttled(): never {
  throw new AuthError(429, "TOO_MANY_ATTEMPTS", "Too many attempts. Wait a few minutes and try again.");
}

// Read only the cookie name for the current environment, so a plain cookie injected by another
// host cannot be presented to a deployment that issues __Host- cookies.
function requestToken(req: Request, name: string) {
  return new RegExp(`(?:^|;\\s*)${name}=([a-f0-9]{64})(?:;|$)`).exec(req.headers.cookie ?? "")?.[1];
}

function shopCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return "LNK-" + Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

export async function createAuthRouter(db: Database, origin: string | undefined) {
  const users = db.collection<User>("users");
  const shops = db.collection<Shop>("shops");
  const locations = db.collection<{ _id: Id; shopId: Id; name: string; isMain: boolean }>("locations");
  const memberships = db.collection<Membership>("memberships");
  const sessions = db.collection<Session>("sessions");
  const limits = db.collection<{ _id: string; count: number; expiresAt: Date }>("authRateLimits");
  const accountTokens = db.collection<AccountToken>("accountTokens");
  const mail = createAccountMailer();

  await Promise.all([
    users.createIndex({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: "string" } } }),
    shops.createIndex({ shopCode: 1 }, { unique: true }),
    locations.createIndex({ shopId: 1 }),
    memberships.createIndexes([
      { key: { userId: 1, shopId: 1 }, unique: true },
      { key: { shopId: 1, workerId: 1 }, unique: true, partialFilterExpression: { workerId: { $type: "string" } } },
    ]),
    sessions.createIndexes([
      { key: { tokenHash: 1 }, unique: true },
      { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
      { key: { userId: 1 } },
    ]),
    limits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    accountTokens.createIndexes([
      { key: { tokenHash: 1 }, unique: true },
      { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
      { key: { userId: 1 } },
    ]),
  ]);

  const router = Router();
  const secureCookies = origin?.startsWith("https:") ?? false;
  // __Host- requires Secure, Path=/ and no Domain, which only works over HTTPS. Development keeps
  // the plain name so the cookie still works on http://localhost.
  const cookieName = secureCookies ? secureCookieName : plainCookieName;
  const cookieOptions: CookieOptions = { httpOnly: true, sameSite: "lax", secure: secureCookies, path: "/" };

  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  async function limit(identity: string, max: number) {
    const window = Math.floor(Date.now() / rateWindow);
    const _id = digest(`${window}:${identity}`);
    const update = { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((window + 1) * rateWindow) } };
    const record = await limits.findOneAndUpdate({ _id }, update, { upsert: true, returnDocument: "after" })
      .catch((error: unknown) => {
        if (!duplicate(error)) throw error;
        return limits.findOneAndUpdate({ _id }, update, { returnDocument: "after" });
      });
    if (!record || record.count > max) throttled();
  }

  // A lock is scoped to the clock-hour bucket and keyed by a hash of the identity, so every IP
  // shares one counter per identity and no address, email or worker ID is stored in the record.
  // The expiry is the start of the next clock hour, not sixty minutes after the first failure.
  function lockRecord(identity: string) {
    const bucket = Math.floor(Date.now() / lockWindow);
    return { _id: digest(`${bucket}:${identity}`), expiresAt: new Date((bucket + 1) * lockWindow) };
  }

  async function accountLocked(identity: string, max: number) {
    const record = await limits.findOne({ _id: lockRecord(identity)._id });
    if (record && record.count >= max) {
      throw new AuthError(429, "ACCOUNT_LOCKED", "Too many failed sign-in attempts. Try again after the hour begins.");
    }
  }

  async function recordFailure(identity: string) {
    const { _id, expiresAt } = lockRecord(identity);
    const update = { $inc: { count: 1 }, $setOnInsert: { expiresAt } };
    // The counter exists after the first failure, so a duplicate key retries the same update
    // without an upsert and a second lock record can never be inserted.
    await limits.findOneAndUpdate({ _id }, update, { upsert: true, returnDocument: "after" })
      .catch((error: unknown) => {
        if (!duplicate(error)) throw error;
        return limits.findOneAndUpdate({ _id }, update, { returnDocument: "after" });
      });
  }

  function newSession(user: User, type: SessionType, membership?: Membership) {
    const token = randomBytes(32).toString("hex");
    const deadline = Date.now() + (type === "workspace" ? workspaceLifetime : limitedLifetime);
    const temporaryDeadline = type === "first_password" ? membership?.temporaryPasswordExpiresAt?.getTime() : undefined;
    const session: Session = {
      tokenHash: digest(token), type, userId: user._id, credentialVersion: user.credentialVersion,
      createdAt: new Date(),
      expiresAt: new Date(Math.min(deadline, temporaryDeadline ?? deadline)),
      ...(membership && { membershipId: membership._id, shopId: membership.shopId }),
    };
    return { token, session };
  }

  function issueCookie(res: Response, created: ReturnType<typeof newSession>) {
    res.cookie(cookieName, created.token, { ...cookieOptions, expires: created.session.expiresAt });
  }

  async function activeOwnerShops(userId: Id) {
    const owned = await memberships.find({ userId, role: "owner", isActive: true }).toArray();
    const available = await shops.find({ _id: { $in: owned.map(({ shopId }) => shopId) } }).sort({ displayName: 1, _id: 1 }).toArray();
    return available.map((shop) => ({ shop, membership: owned.find(({ shopId }) => shopId.equals(shop._id))! }));
  }

  async function workspaceData(user: User, shop: Shop, membership: Membership, locationCount?: number) {
    return {
      type: "workspace" as const,
      user: { id: user._id, fullName: user.fullName },
      shop: {
        id: shop._id, displayName: shop.displayName,
        locationCount: locationCount ?? await locations.countDocuments({ shopId: shop._id }),
        ...(membership.role === "owner" && { shopCode: shop.shopCode }),
      },
      membership: { role: membership.role, preset: membership.preset, permissions: membership.role === "owner" ? ownerPermissions : membership.permissions ?? {}, assignedLocationIds: membership.assignedLocationIds },
    };
  }

  function choicesData(available: Awaited<ReturnType<typeof activeOwnerShops>>) {
    return { type: "workspace_selection" as const, shops: available.map(({ shop }) => ({ id: shop._id, displayName: shop.displayName })) };
  }

  async function currentSession(req: Request) {
    const token = requestToken(req, cookieName);
    if (!token) missingSession();
    const session = await sessions.findOne({ tokenHash: digest(token), expiresAt: { $gt: new Date() } });
    if (!session) missingSession();
    const user = await users.findOne({ _id: session.userId, credentialVersion: session.credentialVersion });
    if (!user) missingSession();
    return { user, session };
  }

  async function currentMembership(session: Session) {
    if (!session.membershipId || !session.shopId) missingSession();
    const membership = await memberships.findOne({ _id: session.membershipId, shopId: session.shopId, userId: session.userId, isActive: true });
    if (!membership) missingSession();
    if (session.type === "workspace" && membership.mustChangePassword) missingSession();
    if (session.type === "first_password" && (membership.role !== "worker" || !membership.mustChangePassword ||
        (membership.temporaryPasswordExpiresAt?.getTime() ?? 0) <= Date.now())) missingSession();
    const shop = await shops.findOne({ _id: membership.shopId });
    if (!shop) missingSession();
    return { membership, shop };
  }

  const requireAuth = createWorkspaceGuard(async (req) => {
    const { user, session } = await currentSession(req);
    if (session.type !== "workspace") throw new AuthError(403, "SIGN_IN_INCOMPLETE", "Finish signing in to open the workspace.");
    const { membership } = await currentMembership(session);
    return {
      userId: user._id, shopId: membership.shopId, membershipId: membership._id, role: membership.role,
      permissions: membership.role === "owner" ? ownerPermissions : membership.permissions ?? {},
      assignedLocationIds: membership.assignedLocationIds,
    };
  });

  async function removePresentedSession(req: Request) {
    const token = requestToken(req, cookieName);
    if (token) await sessions.deleteOne({ tokenHash: digest(token) });
  }

  router.post("/register", async (req, res) => {
    await limit(`register:ip:${req.ip}`, 15);
    const fullName = input(req.body, "ownerName", "full name", 120);
    const email = emailFrom(req.body);
    const password = passwordFrom(req.body, "password", true);
    const businessName = input(req.body, "businessName", "business name", 120);
    const displayName = input(req.body, "shopName", "shop display name", 120);
    const shopType = input(req.body, "shopType", "shop type", 40);
    if (!shopTypes.includes(shopType)) invalid("shopType", "Select a shop type.");
    const profile = {
      customShopType: shopType === "Other" ? input(req.body, "customShopType", "shop type description", 120) : "",
      phone: input(req.body, "phone", "business phone number", 40, false),
      gstin: input(req.body, "gstin", "GSTIN", 32, false),
      address: input(req.body, "address", "business address", 400, false),
      description: input(req.body, "description", "business description", 1000, false),
    };
    const user = { _id: new mongoose.Types.ObjectId(), fullName, email, passwordHash: await hashPassword(password), credentialVersion: 0 };
    const shop: Shop = { _id: new mongoose.Types.ObjectId(), shopCode: "", businessName, displayName, shopType, currency: "INR", timeZone: "Asia/Kolkata" };
    const location = { _id: new mongoose.Types.ObjectId(), shopId: shop._id, name: displayName, isMain: true };
    const membership: Membership = {
      _id: new mongoose.Types.ObjectId(), userId: user._id, shopId: shop._id, role: "owner",
      isActive: true, assignedLocationIds: [location._id], permissions: ownerPermissions,
    };
    const created = newSession(user, "workspace", membership);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      shop.shopCode = shopCode();
      try {
        await mongoose.connection.transaction(async (session) => {
          await users.insertOne(user, { session });
          await shops.insertOne({ ...shop, ...profile }, { session });
          await locations.insertOne(location, { session });
          await memberships.insertOne(membership, { session });
          await sessions.insertOne(created.session, { session });
          const previous = requestToken(req, cookieName);
          if (previous) await sessions.deleteOne({ tokenHash: digest(previous) }, { session });
        });
        issueCookie(res, created);
        res.status(201).json(await workspaceData(user, shop, membership, 1));
        return;
      } catch (error) {
        if (duplicate(error, "email")) throw new AuthError(409, "EMAIL_IN_USE", "This email already has an account. Sign in to continue.");
        if (!duplicate(error, "shopCode") || attempt === 3) throw error;
      }
    }
  });

  router.post("/login", async (req, res) => {
    await limit(`login:ip:${req.ip}`, 50);
    const mode: unknown = req.body?.mode;
    if (mode !== "owner" && mode !== "worker") invalid("mode", "Choose how to sign in.");
    const password = passwordFrom(req.body, "password");
    if (mode === "owner") {
      const email = emailFrom(req.body);
      await limit(`login:owner:${req.ip}:${email}`, 12);
      const identity = `owner:${email}`;
      await accountLocked(identity, 30);
      const user = await users.findOne({ email });
      const valid = await verifyPassword(password, user?.passwordHash);
      const available = valid && user ? await activeOwnerShops(user._id) : [];
      if (!user || !valid || !available.length) {
        await recordFailure(identity);
        throw new AuthError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
      }
      const first = available[0]!;
      const created = available.length === 1 ? newSession(user, "workspace", first.membership) : newSession(user, "workspace_selection");
      await sessions.insertOne(created.session);
      await removePresentedSession(req);
      issueCookie(res, created);
      res.json(available.length === 1 ? await workspaceData(user, first.shop, first.membership) : choicesData(available));
      return;
    }

    const code = input(req.body, "shopCode", "shop code", 80).toUpperCase();
    const workerId = input(req.body, "workerId", "worker ID", 80).toUpperCase();
    await limit(`login:worker:${req.ip}:${code}/${workerId}`, 12);
    // JSON keeps the two components unambiguous, so a slash inside either one cannot collide
    // with a different worker's identity.
    const identity = `worker:${JSON.stringify([code, workerId])}`;
    await accountLocked(identity, 30);
    const shop = await shops.findOne({ shopCode: code });
    const membership = shop ? await memberships.findOne({ shopId: shop._id, workerId, role: "worker", isActive: true }) : null;
    const user = membership ? await users.findOne({ _id: membership.userId }) : null;
    const valid = await verifyPassword(password, user?.passwordHash);
    if (!valid || !user || !shop || !membership) {
      await recordFailure(identity);
      throw new AuthError(401, "INVALID_CREDENTIALS", "Invalid shop code, worker ID, or password.");
    }
    if (membership.mustChangePassword && (membership.temporaryPasswordExpiresAt?.getTime() ?? 0) <= Date.now()) {
      throw new AuthError(403, "TEMP_PASSWORD_EXPIRED", "Your temporary password has expired. Ask your shop owner for a new one.");
    }
    const created = newSession(user, membership.mustChangePassword ? "first_password" : "workspace", membership);
    const active = await mongoose.connection.transaction(async (session) => {
      // Serialize session issuance with membership deactivation and credential replacement.
      const current = await memberships.findOneAndUpdate(
        { _id: membership._id, isActive: true }, { $inc: { signInCount: 1 } }, { session },
      );
      const currentUser = current && await users.findOne({ _id: user._id, credentialVersion: user.credentialVersion }, { session });
      if (!current || !currentUser) throw new AuthError(401, "INVALID_CREDENTIALS", "Invalid shop code, worker ID, or password.");
      if (current.mustChangePassword && (current.temporaryPasswordExpiresAt?.getTime() ?? 0) <= Date.now()) {
        throw new AuthError(403, "TEMP_PASSWORD_EXPIRED", "Your temporary password has expired. Ask your shop owner for a new one.");
      }
      await sessions.insertOne(created.session, { session });
      const presented = requestToken(req, cookieName);
      if (presented) await sessions.deleteOne({ tokenHash: digest(presented) }, { session });
      return current;
    });
    issueCookie(res, created);
    res.json(active.mustChangePassword ? { type: "first_password" } : await workspaceData(user, shop, active));
  });

  router.get("/me", async (req, res) => {
    const { user, session } = await currentSession(req);
    if (session.type === "workspace_selection") {
      const available = await activeOwnerShops(user._id);
      if (!available.length) missingSession();
      res.json(choicesData(available));
      return;
    }
    const { membership, shop } = await currentMembership(session);
    res.json(session.type === "first_password" ? { type: "first_password" } : await workspaceData(user, shop, membership));
  });

  router.post("/select-shop", async (req, res) => {
    const { user, session: previous } = await currentSession(req);
    if (previous.type !== "workspace_selection") missingSession();
    const id = input(req.body, "shopId", "shop", 24);
    if (!/^[a-f0-9]{24}$/.test(id)) invalid("shopId", "Choose a shop.");
    const choice = (await activeOwnerShops(user._id)).find(({ shop }) => shop._id.toHexString() === id);
    if (!choice) throw new AuthError(403, "SHOP_UNAVAILABLE", "You no longer have access to this shop.");
    const created = newSession(user, "workspace", choice.membership);
    await mongoose.connection.transaction(async (session) => {
      const removed = await sessions.deleteOne({ tokenHash: previous.tokenHash, expiresAt: { $gt: new Date() } }, { session });
      if (!removed.deletedCount) missingSession();
      await sessions.insertOne(created.session, { session });
    });
    issueCookie(res, created);
    res.json(await workspaceData(user, choice.shop, choice.membership));
  });

  router.post("/change-first-password", async (req, res) => {
    const { user, session: previous } = await currentSession(req);
    if (previous.type !== "first_password") missingSession();
    const { membership, shop } = await currentMembership(previous);
    await limit(`password:ip:${req.ip}`, 40);
    await limit(`password:user:${user._id}`, 12);
    const currentPassword = passwordFrom(req.body, "currentPassword");
    const newPassword = passwordFrom(req.body, "newPassword", true);
    if (!await verifyPassword(currentPassword, user.passwordHash)) invalid("currentPassword", "The temporary password is incorrect.");
    if (currentPassword === newPassword) invalid("newPassword", "Choose a password different from your temporary password.");
    const passwordHash = await hashPassword(newPassword);
    const credentialVersion = user.credentialVersion + 1;
    const created = newSession({ ...user, credentialVersion }, "workspace", membership);
    await mongoose.connection.transaction(async (session) => {
      const removed = await sessions.deleteOne({ tokenHash: previous.tokenHash, expiresAt: { $gt: new Date() } }, { session });
      if (!removed.deletedCount) missingSession();
      const updatedMembership = await memberships.updateOne({
        _id: membership._id, isActive: true, mustChangePassword: true, temporaryPasswordExpiresAt: { $gt: new Date() },
      }, { $set: { mustChangePassword: false }, $unset: { temporaryPasswordExpiresAt: "" } }, { session });
      const updatedUser = await users.updateOne({ _id: user._id, credentialVersion: user.credentialVersion },
        { $set: { passwordHash, credentialVersion } }, { session });
      if (!updatedMembership.matchedCount || !updatedUser.matchedCount) missingSession();
      await sessions.deleteMany({ userId: user._id }, { session });
      await sessions.insertOne(created.session, { session });
    });
    issueCookie(res, created);
    res.json(await workspaceData(user, shop, membership));
  });

  router.post("/logout", async (req, res) => {
    await removePresentedSession(req);
    res.clearCookie(cookieName, cookieOptions).status(204).end();
  });

  // Ends every session for the signed-in account, including other browsers and devices. The
  // deletion is scoped to the user resolved by requireAuth, never to a supplied ID.
  router.post("/logout-all", requireAuth(), async (_req, res) => {
    await sessions.deleteMany({ userId: res.locals.workspace.userId });
    res.clearCookie(cookieName, cookieOptions).status(204).end();
  });

  router.get("/sessions", requireAuth(), async (req, res) => {
    const token = requestToken(req, cookieName);
    const presented = token ? digest(token) : "";
    const active = await sessions
      .find({ userId: res.locals.workspace.userId, expiresAt: { $gt: new Date() } })
      .sort({ createdAt: -1, expiresAt: -1 })
      .toArray();
    // Only opaque metadata leaves the server: an irreversible identifier, timestamps and whether
    // this browser owns the session. Token hashes never leave the database.
    res.json({
      sessions: active.map((session) => ({
        id: digest(`session:${session.tokenHash}`).slice(0, 16),
        createdAt: session.createdAt ?? null,
        expiresAt: session.expiresAt,
        current: session.tokenHash === presented,
      })),
    });
  });

  function mailOrigin(req: Request) {
    const url = origin ?? req.get("Origin");
    if (!mail || !url) throw new AuthError(503, "MAIL_UNAVAILABLE", "Account emails are temporarily unavailable. Try again shortly.");
    return url;
  }

  async function sendAccountLink(user: User, purpose: AccountToken["purpose"], base: string) {
    if (!mail || !user.email) return;
    const secret = randomBytes(32).toString("hex");
    const token: AccountToken = {
      tokenHash: digest(secret), purpose, userId: user._id, email: user.email,
      credentialVersion: user.credentialVersion,
      expiresAt: new Date(Date.now() + (purpose === "verify" ? 24 * 60 : 30) * minute),
    };
    const url = new URL(purpose === "verify" ? "/verify-email" : "/reset-password", base);
    url.hash = new URLSearchParams({ token: secret }).toString();
    await accountTokens.insertOne(token);
    try {
      await mail(user.email, purpose === "verify" ? "Verify your Linkory email" : "Reset your Linkory password", url.href);
    } catch (error) {
      await accountTokens.deleteOne({ tokenHash: token.tokenHash });
      throw error;
    }
  }

  function invalidLink(): never {
    throw new AuthError(400, "INVALID_LINK", "This link is invalid or has expired. Request a new one.");
  }

  function accountTokenFilter(req: Request, purpose: AccountToken["purpose"]) {
    const value: unknown = req.body?.token;
    if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) invalidLink();
    return { tokenHash: digest(value), purpose, expiresAt: { $gt: new Date() } };
  }

  router.post("/verify-email/request", requireAuth({ role: "owner" }), async (req, res) => {
    const base = mailOrigin(req);
    const user = await users.findOne({ _id: res.locals.workspace.userId });
    if (!user?.email) missingSession();
    if (!user.recoveryEmailVerifiedAt) {
      await limit(`verify:user:${user._id}`, 4);
      await sendAccountLink(user, "verify", base);
    }
    res.status(204).end();
  });

  router.post("/verify-email", async (req, res) => {
    await limit(`verify-link:ip:${req.ip}`, 30);
    const filter = accountTokenFilter(req, "verify");
    await mongoose.connection.transaction(async (session) => {
      const token = await accountTokens.findOneAndDelete({ ...filter, expiresAt: { $gt: new Date() } }, { session });
      if (!token) invalidLink();
      const result = await users.updateOne(
        { _id: token.userId, email: token.email, credentialVersion: token.credentialVersion },
        { $set: { recoveryEmailVerifiedAt: new Date() } }, { session },
      );
      if (!result.matchedCount) invalidLink();
    });
    res.status(204).end();
  });

  router.post("/forgot-password", async (req, res) => {
    const base = mailOrigin(req);
    await limit(`recovery:ip:${req.ip}`, 20);
    const email = emailFrom(req.body);
    await limit(`recovery:email:${req.ip}:${email}`, 5);
    res.status(202).json({ message: "If the address is eligible for recovery, we'll send the next step." });
    void users.findOne({ email }).then(async (user) => {
      if (user && await memberships.findOne({ userId: user._id, role: "owner", isActive: true })) {
        await sendAccountLink(user, user.recoveryEmailVerifiedAt ? "reset" : "verify", base);
      }
    }).catch((error: unknown) => console.error("Reset email delivery failed", error instanceof Error ? error.name : ""));
  });

  router.post("/reset-password", async (req, res) => {
    await limit(`reset:ip:${req.ip}`, 20);
    const filter = accountTokenFilter(req, "reset");
    const password = passwordFrom(req.body, "password", true);
    if (!await accountTokens.findOne(filter)) invalidLink();
    const passwordHash = await hashPassword(password);
    await mongoose.connection.transaction(async (session) => {
      const token = await accountTokens.findOneAndDelete({ ...filter, expiresAt: { $gt: new Date() } }, { session });
      if (!token) invalidLink();
      const result = await users.updateOne({
        _id: token.userId, email: token.email, credentialVersion: token.credentialVersion,
        recoveryEmailVerifiedAt: { $type: "date" },
      }, { $set: { passwordHash }, $inc: { credentialVersion: 1 } }, { session });
      if (!result.matchedCount) invalidLink();
      await sessions.deleteMany({ userId: token.userId }, { session });
      await accountTokens.deleteMany({ userId: token.userId }, { session });
    });
    res.status(204).end();
  });

  router.use((error: unknown, req: Request, res: Response, next: unknown) => {
    if (error instanceof PasswordCapacityError) {
      res.set("Retry-After", "2").status(429).json({ code: "BUSY", message: "Sign-in is busy. Wait a moment and try again." });
    } else {
      if (error instanceof AuthError && error.code === "ACCOUNT_LOCKED") {
        // A lock lasts until the next clock-hour bucket, so tell the client when to retry.
        const now = Date.now();
        const retryAfter = Math.max(1, Math.ceil(((Math.floor(now / lockWindow) + 1) * lockWindow - now) / 1000));
        res.set("Retry-After", String(retryAfter));
      }
      authErrorHandler(error, req, res, next);
    }
  });

  return { router, requireAuth };
}
