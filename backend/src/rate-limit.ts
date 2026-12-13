import { createHash } from "node:crypto";
import type { Filter } from "mongodb";
import { isDuplicateKey } from "./workspace-data.js";
import type { Database } from "./workspace-data.js";

export type RateLimitResult = { allowed: boolean; retryAfter: number };
type RateLimitRecord = { _id: string; count: number; expiresAt: Date };

/**
 * Derives the hashed document ID and the reset time for a fixed window. The window is bucketed by
 * the clock, so every instance agrees on when the counter resets. The raw key, which can be a
 * session cookie, is never stored: only the hash of the window and the key is used as the ID.
 */
export function rateLimitIdentity(key: string, windowMs: number, now = Date.now()) {
  const window = Math.floor(now / windowMs);
  const expiresAt = new Date((window + 1) * windowMs);
  return {
    _id: createHash("sha256").update(`${window}:${key}`).digest("hex"),
    expiresAt,
    retryAfter: Math.max(1, Math.ceil((expiresAt.getTime() - now) / 1000)),
  };
}

/**
 * Fixed-window limiter for workspace writes backed by MongoDB, so every server instance shares one
 * counter per session. The TTL index only cleans up old windows eventually; correctness comes from
 * the ID including the clock window and the expiry being the end of that window.
 */
export async function createMongoRateLimiter(db: Database, { windowMs, limit }: { windowMs: number; limit: number }) {
  const limits = db.collection<RateLimitRecord>("writeRateLimits");
  await limits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

  return async function allow(key: string, now = Date.now()): Promise<RateLimitResult> {
    const { _id, expiresAt, retryAfter } = rateLimitIdentity(key, windowMs, now);
    const update = { $inc: { count: 1 }, $setOnInsert: { expiresAt } };
    const belowLimit: Filter<RateLimitRecord> = { _id, count: { $lt: limit } };
    let record;
    try {
      record = await limits.findOneAndUpdate(belowLimit, update, { upsert: true, returnDocument: "after" });
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      // Another instance inserted this window's counter first, or the window is already full. The
      // document exists now, so retry without an upsert; a null result means the limit is reached.
      record = await limits.findOneAndUpdate(belowLimit, update, { returnDocument: "after" });
    }
    // A denied write does not count, matching the previous limiter's behaviour.
    return record ? { allowed: true, retryAfter: 0 } : { allowed: false, retryAfter };
  };
}
