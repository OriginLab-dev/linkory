type Bucket = { count: number; resetAt: number };

export type RateLimitResult = { allowed: boolean; retryAfter: number };

/**
 * In-memory fixed-window limiter for workspace writes. Each server instance keeps
 * its own buckets, which is enough to stop a single client from flooding writes.
 */
export function createRateLimiter({ windowMs, limit }: { windowMs: number; limit: number }) {
  const buckets = new Map<string, Bucket>();
  function prune(now: number) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }
  return function allow(key: string, now = Date.now()): RateLimitResult {
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (buckets.size > 10_000) prune(now);
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    if (bucket.count >= limit) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
    }
    bucket.count += 1;
    return { allowed: true, retryAfter: 0 };
  };
}
