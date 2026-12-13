import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import mongoose from "mongoose";
import { summaryQuestion } from "../dist/ai.js";
import { balanceMilli, bsonMilli, movementQuantities, receiptQuantities } from "../dist/inventory-units.js";
import { createAccountMailer } from "../dist/account-mail.js";
import { milliQuantity, roundMinor, sumMinor } from "../dist/sales-money.js";
import { newest, pageFilter, pageKeys, pageSize, takePage } from "../dist/workspace-pagination.js";
import { rateLimitIdentity } from "../dist/rate-limit.js";

test("fractional quantities and money round with exact integer arithmetic", () => {
  assert.equal(milliQuantity("0.001"), 1);
  assert.equal(milliQuantity("1.235"), 1235);
  assert.throws(() => milliQuantity("0.0001"));
  assert.equal(roundMinor(101, 500, 1000), 51);
  assert.equal(roundMinor(101, 1800, 11800), 15);
  assert.throws(() => sumMinor([Number.MAX_SAFE_INTEGER, 1]));

  const splits = [333, 667, 1000];
  const refunds = splits.map((after, index) =>
    roundMinor(101, after, 1000) - roundMinor(101, splits[index - 1] ?? 0, 1000));
  assert.deepEqual(refunds, [34, 33, 34]);
});

test("quantity responses keep legacy records readable and hide unauthorized costs", () => {
  assert.equal(balanceMilli({ quantity: 0.123 }), 123);
  assert.equal(balanceMilli({ quantity: 0.123, quantityMilli: 0 }), 0);
  assert.equal(balanceMilli({ quantityMilli: bsonMilli(4_000_000_001) }), 4_000_000_001);
  assert.deepEqual(movementQuantities({ type: "damaged_return", quantityDeltaMilli: 0, balanceAfterMilli: 123, damagedQuantityMilli: 50 }),
    { type: "damaged_return", quantityDelta: 0, balanceAfter: 0.123, damagedQuantity: 0.05 });
  assert.deepEqual(receiptQuantities({ totalQuantity: 0.125, totalCostMinor: 2, items: [{ quantityMilli: 125, unitCostMinor: 15 }] }, false),
    { totalQuantity: 0.125, items: [{ quantity: 0.125 }] });
});

test("Resend takes precedence when both mail providers are configured", async (t) => {
  const keys = ["RESEND_API_KEY", "ACCOUNT_EMAIL_FROM", "SMTP_USER", "SMTP_PASS"];
  const previous = keys.map((key) => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  }));
  process.env.RESEND_API_KEY = "test-key";
  process.env.ACCOUNT_EMAIL_FROM = "Linkory <account@example.test>";
  process.env.SMTP_USER = "smtp@example.test";
  process.env.SMTP_PASS = "test-password";
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 200 }));
  await createAccountMailer()("worker@example.test", "Test email", "https://example.test/verify");
  const [url, request] = fetch.mock.calls[0].arguments;
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(JSON.parse(request.body).from, "Linkory <account@example.test>");
});

test("workspace write limiting keys a hashed fixed window and reports the reset delay", () => {
  const start = rateLimitIdentity("session-a", 1_000, 0);
  assert.match(start._id, /^[a-f0-9]{64}$/);
  assert.equal(start._id, rateLimitIdentity("session-a", 1_000, 999)._id, "one bucket per clock window");
  assert.notEqual(start._id, rateLimitIdentity("session-a", 1_000, 1_000)._id, "the next window gets a new bucket");
  assert.notEqual(start._id, rateLimitIdentity("session-b", 1_000, 0)._id, "different keys never share a bucket");
  assert.ok(!start._id.includes("session-a"), "the raw key is never part of the document ID");
  assert.equal(start.expiresAt.getTime(), 1_000);
  assert.equal(start.retryAfter, 1);
  assert.equal(rateLimitIdentity("session-a", 1_000, 400).retryAfter, 1);
  assert.equal(rateLimitIdentity("session-a", 60_000, 0).retryAfter, 60);
  assert.equal(rateLimitIdentity("session-a", 60_000, 59_500).retryAfter, 1);
  assert.equal(rateLimitIdentity("session-a", 60_000, 59_500).expiresAt.getTime(), 60_000);
});

test("cursors use both the timestamp and the ID and validate untrusted input", () => {
  const createdAt = new Date("2026-12-10T00:00:00.000Z");
  const last = { _id: new mongoose.Types.ObjectId(), createdAt };
  const page = takePage([last, { _id: new mongoose.Types.ObjectId(), createdAt }], 1, newest);
  assert.deepEqual(page.data, [last]);
  assert.deepEqual(pageKeys(page.nextCursor, newest), [createdAt, last._id]);
  assert.deepEqual(pageFilter({ shopId: last._id }, page.nextCursor, newest), {
    $and: [{ shopId: last._id }, { $or: [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: last._id } }] }],
  });
  assert.throws(() => pageKeys("bad", newest), { code: "cursor" });
  assert.throws(() => pageSize("101", 100), { code: "pageSize" });
});

test("the automatic summary question matches the frontend character-for-character", () => {
  const source = readFileSync(new URL("../../frontend/src/AI.tsx", import.meta.url), "utf8");
  const literal = /const summaryQuestion = '([^']*)'/.exec(source)?.[1];
  assert.equal(literal, summaryQuestion);
  assert.ok(!literal.includes("'"), "the summary question must stay a single-quoted literal");
});
