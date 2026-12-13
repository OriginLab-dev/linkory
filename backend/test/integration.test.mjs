import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";
import express from "express";
import mongoose from "mongoose";
import sharp from "sharp";
import { createAuthRouter } from "../dist/auth.js";
import { createWorkspaceRouter } from "../dist/workspace.js";
import { backfillInventoryUnits } from "../dist/migrate-inventory-units.js";
import { digest } from "../dist/credentials.js";
import { createMongoRateLimiter, rateLimitIdentity } from "../dist/rate-limit.js";

const uri = process.env.MONGODB_TEST_URI;
const password = "Linkory test " + randomUUID();

test("inventory and checkout transactions on a MongoDB replica set", {
  skip: !uri && "Set MONGODB_TEST_URI to run real transaction tests",
  timeout: 240_000,
}, async (t) => {
  const dbName = "linkory_integration_" + randomUUID().replaceAll("-", "").slice(0, 18);
  await mongoose.connect(uri, { dbName, family: 4, serverSelectionTimeoutMS: 10_000 });
  const db = mongoose.connection.db;
  let server;
  let ownsDatabase = false;
  t.after(async () => {
    try {
      if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      if (ownsDatabase) await db.dropDatabase();
    }
    finally { await mongoose.disconnect(); }
  });
  assert.equal(db.databaseName, dbName);
  assert.deepEqual(await db.listCollections().toArray(), []);
  ownsDatabase = true;
  const app = express();
  app.use(express.json());
  // Tests that need distinct client IPs send X-Forwarded-For.
  app.set("trust proxy", 1);
  const auth = await createAuthRouter(db);
  const photoObjects = new Map();
  const deletedPhotoVersions = [];
  let photoSeq = 0;
  const mockPhotoStore = {
    isConfigured: () => true,
    createPresignedPut: async (key) => `https://mock-b2.test/${encodeURIComponent(key)}`,
    getObjectBytes: async (key) => {
      const entry = photoObjects.get(key);
      if (!entry) {
        const err = new Error("Not found");
        err.name = "NoSuchKey";
        throw err;
      }
      return entry;
    },
    putFinalObject: async (key, bytes) => {
      const versionId = `v-${++photoSeq}`;
      photoObjects.set(key, { bytes, versionId });
      return { versionId };
    },
    createPresignedGet: async (key, versionId) => `https://mock-b2.test/signed/${encodeURIComponent(key)}?versionId=${encodeURIComponent(versionId ?? "")}`,
    deleteObject: async (key, versionId) => {
      deletedPhotoVersions.push({ key, versionId });
      const current = photoObjects.get(key);
      if (current && (!versionId || current.versionId === versionId)) {
        photoObjects.delete(key);
      }
    },
  };
  app.use("/auth", auth.router);
  app.use("/workspace", await createWorkspaceRouter(db, auth.requireAuth, mockPhotoStore));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;

  function actor() {
    let cookie = "";
    const api = async (route, expected, method = "GET", body) => {
      const response = await fetch(url + route, {
        method, signal: AbortSignal.timeout(45_000),
        headers: { cookie, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await response.json().catch(() => undefined);
      const nextCookie = response.headers.get("set-cookie");
      if (nextCookie) cookie = nextCookie.split(";")[0];
      if (expected !== undefined) assert.equal(response.status, expected, `${method} ${route} ${data?.code ?? ""} ${data?.message ?? ""}`);
      return { status: response.status, data, headers: response.headers };
    };
    api.cookie = () => cookie;
    return api;
  }

  async function register(name) {
    const api = actor();
    const { data } = await api("/auth/register", 201, "POST", {
      ownerName: name, email: `${name}@example.test`, password, shopName: name,
      businessName: name, shopType: "Grocery & general retail",
    });
    return { api, shopCode: data.shop.shopCode, shopId: new mongoose.Types.ObjectId(data.shop.id) };
  }

  async function worker(owner, workerId, permissions, assignedLocationIds) {
    const { data: invite } = await owner.api("/workspace/team", 201, "POST", {
      fullName: workerId, workerId, preset: "cashier", permissions, assignedLocationIds,
    });
    const api = actor();
    const input = { mode: "worker", shopCode: owner.shopCode, workerId, password: invite.temporaryPassword };
    await api("/auth/login", 200, "POST", input);
    await api("/workspace", 403);
    await api("/auth/change-first-password", 200, "POST", { currentPassword: invite.temporaryPassword, newPassword: password });
    return { api, id: new mongoose.Types.ObjectId(invite.worker.id) };
  }

  const owner = await register("owner");
  const outsider = await register("outsider");
  const cashier = await worker(owner, "CASH", { pos: true, returns: true });
  const cashier2 = await worker(owner, "CASH2", { pos: true });
  const inventory = await worker(owner, "STOCK", { receiveStock: true, adjustStock: true });
  const shop = { shopId: owner.shopId };
  const { data: workspace } = await owner.api("/workspace", 200);
  const locationId = workspace.locations[0].id;
  const balances = db.collection("inventoryBalances");
  const movements = db.collection("inventoryMovements");
  const id = (value) => new mongoose.Types.ObjectId(value);
  const stockKey = (skuId) => ({ ...shop, locationId: id(locationId), skuId: id(skuId) });
  const quantityInDb = async (skuId) => (await balances.findOne(stockKey(skuId))).quantityMilli;
  const { data: catalog } = await owner.api("/workspace/products", 201, "POST", {
    name: "Test products", category: "Test", unit: "piece", hasVariants: true,
    skus: [
      { variantLabel: "Standard", skuCode: "STANDARD", sellingPriceMinor: 101, costPriceMinor: 50, hsn: "0012" },
      { variantLabel: "Other", skuCode: "OTHER", sellingPriceMinor: 10000, taxRateBps: 1200 },
    ],
  });
  const [skuId, otherSkuId] = catalog.skus.map((sku) => sku._id);
  const { data: { supplier } } = await owner.api("/workspace/suppliers", 201, "POST", { name: "Supplier" });

  await t.test("legacy stock reads and the idempotent backfill", async () => {
    await balances.insertOne({ ...stockKey(skuId), quantity: 1.001, updatedAt: new Date() });
    await balances.insertOne({ ...stockKey(otherSkuId), quantity: 1.234, updatedAt: new Date() });
    const supplierId = id(supplier._id);
    await db.collection("stockReceipts").insertOne({
      ...shop, locationId: id(locationId), receiptNumber: "LEGACY", supplierId, supplierName: supplier.name,
      receivedAt: new Date(0), createdAt: new Date(0), totalQuantity: 0.33, items: [{ skuId: id(skuId), quantity: 0.33 }],
    });
    await movements.insertOne({ ...stockKey(skuId), productId: id(catalog.product._id), type: "opening_stock", quantityDelta: 1.001, balanceAfter: 1.001 });
    const { data: before } = await owner.api("/workspace/stock", 200);
    assert.equal(before.stock.find((sku) => sku._id === skuId).quantity, 1.001);
    assert.deepEqual(await backfillInventoryUnits(db, false), { inventoryBalances: 2, inventoryMovements: 1, stockReceipts: 1 });
    assert.deepEqual(await backfillInventoryUnits(db, true), { inventoryBalances: 2, inventoryMovements: 1, stockReceipts: 1 });
    assert.deepEqual(await backfillInventoryUnits(db, true), { inventoryBalances: 0, inventoryMovements: 0, stockReceipts: 0 });
    assert.equal(await quantityInDb(skuId), 1001);
    assert.equal((await movements.findOne({ ...stockKey(skuId), type: "opening_stock" })).quantityDeltaMilli, 1001);
    const migrated = await db.collection("stockReceipts").findOne({ ...shop, receiptNumber: "LEGACY" });
    assert.equal(migrated.items[0].quantityMilli, 330);
    assert.equal(migrated.totalQuantityMilli, 330);
    assert.equal(migrated.items[0].quantity, undefined);
    // This historical record only exists to exercise the migration.
    await movements.deleteOne({ ...stockKey(skuId), type: "opening_stock" });
  });

  let sale;
  const items = [{ skuId, quantity: 1.001 }];
  async function checkout(api, sourceItems = items) {
    const { data: quote } = await api("/workspace/sales/quote", 200, "POST", { locationId, items: sourceItems });
    return { locationId, items: sourceItems, quoteId: quote.quoteId, requestId: randomUUID(), paymentMethod: "cash" };
  }

  await t.test("concurrent checkouts cannot oversell and request replay is idempotent", async () => {
    const cart = await checkout(cashier.api);
    // Two devices signed in as different cashiers race for the same last unit.
    const results = await Promise.all([
      cashier.api("/workspace/sales", undefined, "POST", cart),
      cashier2.api("/workspace/sales", undefined, "POST", { ...cart, requestId: randomUUID() }),
    ]);
    assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
    sale = results.find((result) => result.status === 201).data;
    const winnerApi = results[0].status === 201 ? cashier.api : cashier2.api;
    const winner = results[0].status === 201 ? cart.requestId : (await db.collection("sales").findOne({ _id: id(sale._id) })).requestId;
    const replay = await winnerApi("/workspace/sales", 200, "POST", { ...cart, requestId: winner });
    assert.equal(replay.data._id, sale._id);
    // An offline retry may re-price the cart before replaying, so the quote is checked against
    // live stock instead of being part of the request fingerprint.
    const repriced = await winnerApi("/workspace/sales", 200, "POST", { ...cart, requestId: winner, quoteId: "a".repeat(64) });
    assert.equal(repriced.data._id, sale._id);
    const changedCart = await winnerApi("/workspace/sales", 409, "POST", {
      ...cart, requestId: winner, items: [{ skuId: otherSkuId, quantity: 1 }],
    });
    assert.equal(changedCart.data.code, "REQUEST_CONFLICT");
    assert.equal(await quantityInDb(skuId), 0);
    assert.equal(await movements.countDocuments({ ...shop, type: "sale" }), 1);
    assert.equal(await db.collection("sales").countDocuments(shop), 1);
  });

  await t.test("sellable and damaged fractional returns preserve the original amount and leave a ledger", async () => {
    const url = `/workspace/sales/${sale._id}/returns`;
    const damaged = { requestId: randomUUID(), items: [{ skuId, quantity: 0.333, condition: "damaged", reason: "Broken" }] };
    const sellable = { requestId: randomUUID(), items: [{ skuId, quantity: 0.668, condition: "sellable", reason: "Returned" }] };
    await cashier.api(url, 201, "POST", damaged);
    await cashier.api(url, 200, "POST", damaged);
    const { data: refund } = await cashier.api(url, 201, "POST", sellable);
    assert.equal(refund.refundedMinor, sale.totalMinor);
    assert.equal(await quantityInDb(skuId), 668);
    const damage = await movements.findOne({ ...shop, type: "damaged_return" });
    assert.equal(damage.quantityDeltaMilli, 0);
    assert.equal(damage.balanceAfterMilli, 0);
    assert.equal(damage.damagedQuantityMilli, 333);
    const ledger = await cashier.api("/workspace/movements?type=damaged_return", 200);
    assert.equal(ledger.data.movements[0].damagedQuantity, 0.333);
  });

  await t.test("stock adjustments enforce grants, apply once and reject underflow", async () => {
    const url = "/workspace/stock/adjustments";
    const body = { skuId, locationId, quantity: "0.005", direction: "increase", reason: "Count correction", requestId: randomUUID() };
    await cashier.api(url, 403, "POST", body);
    await outsider.api(url, 404, "POST", body);
    const results = await Promise.all([inventory.api(url, undefined, "POST", body), inventory.api(url, undefined, "POST", body)]);
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 201]);
    await inventory.api(url, 409, "POST", { ...body, quantity: 1 });
    await inventory.api(url, 409, "POST", { ...body, requestId: randomUUID(), direction: "decrease", quantity: 1 });
    assert.equal(await quantityInDb(skuId), 673);
    assert.equal(await movements.countDocuments({ ...shop, type: "adjustment" }), 1);
    assert.equal(await db.collection("auditEvents").countDocuments({ ...shop, action: "stock_adjusted" }), 1);
  });

  await t.test("multi-line receipt rolls back all writes when a later balance cannot be updated", async () => {
    const receiptItems = [{ skuId, quantity: 0.127 }, { skuId: otherSkuId, quantity: 0.001 }];
    const receipt = { locationId, supplierId: supplier._id, items: receiptItems };
    await balances.updateOne(stockKey(otherSkuId), { $set: { quantityMilli: Number.MAX_SAFE_INTEGER } });
    await inventory.api("/workspace/receipts", 422, "POST", receipt);
    assert.equal(await quantityInDb(skuId), 673);
    assert.equal(await movements.countDocuments({ ...shop, type: "receipt" }), 0);
    assert.equal(await db.collection("stockReceipts").countDocuments(shop), 1);
    assert.equal(await db.collection("auditEvents").countDocuments({ ...shop, action: "stock_received" }), 0);
    await balances.updateOne(stockKey(otherSkuId), { $set: { quantityMilli: 1234 } });
    const { data } = await inventory.api("/workspace/receipts", 201, "POST", receipt);
    assert.equal(data.receipt.totalQuantity, 0.128);
    assert.equal(await quantityInDb(skuId), 800);
    const stored = await db.collection("stockReceipts").findOne({ _id: id(data.receipt._id) });
    assert.equal(stored.items[0].quantityMilli, 127);
    assert.equal(stored.totalQuantityMilli, 128);
    assert.equal(stored.totalQuantity, undefined);
    const [types] = await db.collection("stockReceipts").aggregate([
      { $match: { _id: stored._id } },
      { $project: { total: { $type: "$totalQuantityMilli" }, line: { $type: { $first: "$items.quantityMilli" } } } },
    ]).toArray();
    assert.equal(types.total, "long");
    assert.equal(types.line, "long");
    const [balanceType] = await balances.aggregate([
      { $match: stockKey(skuId) }, { $project: { type: { $type: "$quantityMilli" } } },
    ]).toArray();
    assert.equal(balanceType.type, "long");
  });

  await t.test("mixed tax preserves the effective rates and invoice snapshot", async () => {
    const url = "/workspace/settings/checkout";
    const mixed = [{ skuId, quantity: 0.5 }, { skuId: otherSkuId, quantity: 1 }];
    await owner.api(url, 204, "PATCH", { taxRateBps: 500, taxMode: "exclusive" });
    const { data } = await owner.api("/workspace/sales/quote", 200, "POST", { locationId, items: mixed });
    assert.equal(data.subtotalMinor, 10051);
    assert.deepEqual(data.taxByRate, [{ taxRateBps: 500, taxMinor: 3 }, { taxRateBps: 1200, taxMinor: 1200 }]);
    assert.equal(data.totalMinor, 11254);
    assert.equal(data.items.find((item) => item.skuId === skuId).hsn, "0012");
    const { data: ownerSale } = await owner.api("/workspace/sales", 201, "POST", { locationId, items: mixed, quoteId: data.quoteId, requestId: randomUUID(), paymentMethod: "upi" });
    await owner.api(url, 204, "PATCH", { taxRateBps: 1800, taxMode: "inclusive" });
    const { data: history } = await owner.api(`/workspace/sales/${ownerSale._id}`, 200);
    assert.deepEqual(history.taxByRate, data.taxByRate);
    await cashier.api(`/workspace/sales/${ownerSale._id}`, 403);
    await outsider.api(`/workspace/sales/${ownerSale._id}`, 404);
  });

  await t.test("an offline sale that loses the last unit can be reviewed and resubmitted once", async () => {
    await balances.updateOne(stockKey(otherSkuId), { $set: { quantityMilli: 2000, updatedAt: new Date() } }, { upsert: true });
    const pendingItems = [{ skuId: otherSkuId, quantity: 2 }];
    const pendingQuote = (await cashier.api("/workspace/sales/quote", 200, "POST", { locationId, items: pendingItems })).data;
    const requestId = randomUUID();
    // Another device takes one unit before the queued sale can sync.
    const winnerItems = [{ skuId: otherSkuId, quantity: 1 }];
    const winnerQuote = (await cashier2.api("/workspace/sales/quote", 200, "POST", { locationId, items: winnerItems })).data;
    const win = await cashier2.api("/workspace/sales", 201, "POST", {
      locationId, items: winnerItems, quoteId: winnerQuote.quoteId, requestId: randomUUID(), paymentMethod: "card",
    });
    assert.equal(await quantityInDb(otherSkuId), 1000);
    const conflict = await cashier.api("/workspace/sales", 409, "POST", {
      locationId, items: pendingItems, quoteId: pendingQuote.quoteId, requestId, paymentMethod: "cash",
    });
    assert.equal(conflict.data.code, "STOCK_CHANGED");
    assert.deepEqual(
      conflict.data.details.items.map(({ requested, available, reason }) => ({ requested, available, reason })),
      [{ requested: 2, available: 1, reason: "short" }],
    );
    assert.equal(await db.collection("sales").countDocuments({ ...shop, requestId }), 0);
    // The cashier reviews the cart, reduces the quantity, and resubmits with the same request ID.
    const revisedItems = [{ skuId: otherSkuId, quantity: 1 }];
    const revised = (await cashier.api("/workspace/sales/quote", 200, "POST", { locationId, items: revisedItems })).data;
    const resubmit = await cashier.api("/workspace/sales", 201, "POST", {
      locationId, items: revisedItems, quoteId: revised.quoteId, requestId, paymentMethod: "cash",
    });
    assert.match(resubmit.data.invoiceNumber, /^INV-\d{3,}$/);
    assert.equal(resubmit.data.totalMinor, win.data.totalMinor);
    assert.equal(await quantityInDb(otherSkuId), 0);
    assert.equal(await db.collection("sales").countDocuments({ ...shop, requestId }), 1);
  });

  await t.test("keyset pages preserve filters, timestamp ties and tenant isolation", async () => {
    const fresh = await owner.api("/workspace/products", 201, "POST", {
      name: "Another", category: "Test", unit: "piece", skus: [{ skuCode: "FIRST", sellingPriceMinor: 100 }],
    });
    assert.ok(fresh.data);
    await owner.api("/workspace/suppliers", 201, "POST", { name: "Second supplier" });
    await db.collection("sales").updateMany(shop, { $set: { createdAt: new Date() } });
    for (const [path, key] of [
      ["products", "products"], ["stock", "stock"], ["skus/search", "skus"], ["receipts", "receipts"],
      ["movements", "movements"], ["activity", "events"], ["suppliers", "suppliers"], ["sales", "sales"],
    ]) {
      const route = `/workspace/${path}?pageSize=1`;
      const { data: first } = await owner.api(route, 200);
      assert.ok(first.nextCursor, path);
      const { data: next } = await owner.api(`${route}&cursor=${first.nextCursor}`, 200);
      const identifier = (row) => row.id ?? row._id;
      assert.notEqual(identifier(first[key][0]), identifier(next[key][0]), path);
    }
    const results = await owner.api("/workspace/sales?pageSize=1", 200);
    const { data: empty } = await outsider.api(`/workspace/sales?pageSize=1&cursor=${results.data.nextCursor}`, 200);
    assert.deepEqual(empty.sales, []);
    await owner.api("/workspace/stock?cursor=invalid", 422);
  });

  await t.test("workers cannot read owner-only records, costs or other shops", async () => {
    await cashier.api("/workspace/activity", 403);
    await cashier.api("/workspace/team", 403);
    await cashier.api("/workspace/settings", 403);
    await cashier.api("/workspace/receipts", 403);
    assert.equal((await cashier.api(`/workspace/sales/${sale._id}`, 200)).data.items[0].costPriceMinor, undefined);
    const { data } = await outsider.api("/workspace/products", 200);
    assert.deepEqual(data.products, []);
    await owner.api(`/workspace/team/${cashier.id}/status`, 204, "PATCH", { isActive: false, confirmed: true });
    await cashier.api("/workspace/sales", 401);
    assert.equal(await db.collection("sessions").countDocuments({ membershipId: cashier.id }), 0);
    assert.ok(await db.collection("sales").findOne({ _id: id(sale._id) }));
  });

  await t.test("password reset revokes all worker sessions and increments the credential version", async () => {
    const sessions = db.collection("sessions");
    const membership = await db.collection("memberships").findOne({ _id: inventory.id });
    const users = db.collection("users");
    const version = (await users.findOne({ _id: membership.userId })).credentialVersion;
    const route = `/workspace/team/${inventory.id}/reset-password`;
    const workerLogin = { mode: "worker", shopCode: owner.shopCode, workerId: "STOCK", password };
    const second = actor();
    await second("/auth/login", 200, "POST", workerLogin);
    assert.equal(await sessions.countDocuments({ userId: membership.userId }), 2);
    await inventory.api(route, 403, "POST", {});
    await outsider.api(route, 404, "POST", {});
    const { data: reset } = await owner.api(route, 200, "POST", {});
    assert.equal(reset.worker.isActive, true);
    assert.equal((await users.findOne({ _id: membership.userId })).credentialVersion, version + 1);
    assert.equal(await sessions.countDocuments({ userId: membership.userId }), 0);
    await inventory.api("/workspace/stock", 401);
    await second("/auth/me", 401);
    await second("/auth/login", 401, "POST", workerLogin);
    const { data: next } = await inventory.api("/auth/login", 200, "POST", { ...workerLogin, password: reset.temporaryPassword });
    assert.equal(next.type, "first_password");
    await inventory.api("/workspace/stock", 403);
    await inventory.api("/auth/change-first-password", 200, "POST", { currentPassword: reset.temporaryPassword, newPassword: password });
    await inventory.api("/workspace/stock", 200);
  });

  await t.test("branches preserve the original shop and transfers post each side exactly once", async () => {
    const originalBalance = await quantityInDb(skuId);
    const originalSales = await db.collection("sales").countDocuments({ ...shop, locationId: id(locationId) });
    await inventory.api("/workspace/locations", 403, "POST", { name: "North branch" });
    const { data: branch } = await owner.api("/workspace/locations", 201, "POST", { name: " North branch " });
    assert.equal(branch.name, "North branch");
    assert.equal(branch.isMain, false);
    await owner.api("/workspace/locations", 409, "POST", { name: "north branch" });
    const { data: overview } = await owner.api("/workspace", 200);
    assert.equal(overview.locations.length, 2);
    assert.equal(overview.locations.find(({ isMain }) => isMain).id, locationId);
    assert.equal(await quantityInDb(skuId), originalBalance);
    assert.equal(await db.collection("sales").countDocuments({ ...shop, locationId: id(locationId) }), originalSales);

    const destinationStock = async () => {
      const { data } = await owner.api("/workspace/stock?locationId=" + branch.id, 200);
      return data.stock.find(({ _id }) => _id === skuId).quantity;
    };
    assert.equal(await destinationStock(), 0);
    await inventory.api("/workspace/stock?locationId=" + branch.id, 403);
    await inventory.api("/workspace/transfers?locationId=" + branch.id, 403);
    const receiver = await worker(owner, "NORTH", { receiveStock: true }, [branch.id]);
    await receiver.api("/workspace/stock?locationId=" + locationId, 403);
    const { data: visible } = await receiver.api("/workspace", 200);
    assert.deepEqual(visible.locations.map(({ id }) => id), [branch.id]);

    const count = { locationId, skuId, countedQuantity: 2.5, reason: "Shelf count", requestId: randomUUID() };
    await receiver.api("/workspace/stock/adjustments", 403, "POST", count);
    await owner.api("/workspace/stock/adjustments", 201, "POST", count);
    await owner.api("/workspace/stock/adjustments", 200, "POST", count);
    const countFilter = "/workspace/movements?type=adjustment&locationId=" + locationId;
    const { data: countHistory } = await owner.api(countFilter, 200);
    assert.equal(countHistory.movements.find(({ note }) => note === count.reason).countedQuantity, 2.5);

    const payload = {
      sourceLocationId: locationId, destinationLocationId: branch.id, requestId: randomUUID(),
      items: [{ skuId, quantityMilli: 1250 }],
    };
    await inventory.api("/workspace/transfers", 403, "POST", payload);
    const { data: draft } = await owner.api("/workspace/transfers", 201, "POST", payload);
    const { data: replay } = await owner.api("/workspace/transfers", 200, "POST", payload);
    assert.equal(replay._id, draft._id);
    assert.equal(draft.status, "draft");
    const path = "/workspace/transfers/" + draft._id;
    await receiver.api(path + "/dispatch", 403, "POST", { requestId: randomUUID() });
    await owner.api(path + "/receive", 409, "POST", { requestId: randomUUID() });
    assert.equal(await quantityInDb(skuId), 2500);
    assert.equal(await destinationStock(), 0);

    const dispatchRequest = { requestId: randomUUID() };
    const dispatches = await Promise.all([
      inventory.api(path + "/dispatch", undefined, "POST", dispatchRequest),
      inventory.api(path + "/dispatch", undefined, "POST", dispatchRequest),
    ]);
    assert.deepEqual(dispatches.map(({ status }) => status).sort(), [200, 409]);
    assert.equal(await quantityInDb(skuId), 1250);
    assert.equal(await destinationStock(), 0);
    await inventory.api(path + "/receive", 403, "POST", { requestId: randomUUID() });
    const receiveRequest = { requestId: randomUUID() };
    assert.equal((await receiver.api(path + "/receive", 200, "POST", receiveRequest)).data.status, "received");
    await receiver.api(path + "/receive", 409, "POST", receiveRequest);
    assert.equal(await quantityInDb(skuId), 1250);
    assert.equal(await destinationStock(), 1.25);

    const detail = (await owner.api(path, 200)).data;
    assert.deepEqual(detail.movements.map(({ type, quantityDelta }) => [type, quantityDelta]),
      [["transfer_out", -1.25], ["transfer_in", 1.25]]);
    assert.deepEqual((await inventory.api(path, 200)).data.movements.map(({ type }) => type), ["transfer_out"]);
    assert.deepEqual((await receiver.api(path, 200)).data.movements.map(({ type }) => type), ["transfer_in"]);
    await outsider.api(path, 404);

    const { data: tooLarge } = await owner.api("/workspace/transfers", 201, "POST", {
      ...payload, requestId: randomUUID(), items: [{ skuId, quantityMilli: 1251 }],
    });
    const tooLargePath = "/workspace/transfers/" + tooLarge._id;
    assert.equal((await owner.api(tooLargePath + "/dispatch", 409, "POST", {})).data.code, "INSUFFICIENT_STOCK");
    const failed = (await owner.api(tooLargePath, 200)).data;
    assert.equal(failed.transfer.status, "draft");
    assert.deepEqual(failed.movements, []);
    assert.equal(await quantityInDb(skuId), 1250);

    const { data: east } = await owner.api("/workspace/locations", 201, "POST", { name: "East branch" });
    const { data: outsideAssignment } = await owner.api("/workspace/transfers", 201, "POST", {
      ...payload, requestId: randomUUID(), sourceLocationId: branch.id, destinationLocationId: east.id,
    });
    const otherPath = "/workspace/transfers/" + outsideAssignment._id;
    await inventory.api(otherPath, 403);
    await inventory.api(otherPath + "/dispatch", 403, "POST", {});
    await inventory.api(otherPath + "/receive", 403, "POST", {});
    const list = (await inventory.api("/workspace/transfers", 200)).data.transfers;
    assert.deepEqual(new Set(list.map(({ _id }) => _id)), new Set([draft._id, tooLarge._id]));

    const zeroCount = { ...count, countedQuantity: 0, requestId: randomUUID() };
    const { data: posted } = await owner.api("/workspace/stock/adjustments", 201, "POST", zeroCount);
    assert.equal(posted.quantityDelta, -1.25);
    assert.equal(posted.balanceAfter, 0);

    const countRequest = {
      locationId, note: "Quarterly shelf count", requestId: randomUUID(),
      items: [{ skuId, countedQuantity: 3 }],
    };
    await receiver.api("/workspace/stock/counts", 403, "POST", countRequest);
    const { data: createdCount } = await inventory.api("/workspace/stock/counts", 201, "POST", countRequest);
    const { count: draftCount } = createdCount;
    assert.equal(draftCount.status, "draft");
    assert.match(draftCount.countNumber, /^CNT-\d{3}$/);
    assert.deepEqual(draftCount.items.map(({ expectedQuantity, countedQuantity, variance }) =>
      [expectedQuantity, countedQuantity, variance]), [[0, 3, 3]]);
    const replayedCount = (await inventory.api("/workspace/stock/counts", 200, "POST", countRequest)).data.count;
    assert.equal(replayedCount._id, draftCount._id);
    const countPath = "/workspace/stock/counts/" + draftCount._id;
    const branchCounter = await worker(owner, "BRANCHCOUNT", { adjustStock: true }, [branch.id]);
    await branchCounter.api("/workspace/stock/counts?locationId=" + locationId, 403);
    assert.equal((await branchCounter.api("/workspace/stock/counts", 200)).data.counts.length, 0);
    await branchCounter.api(countPath, 403);
    const listed = (await inventory.api("/workspace/stock/counts?locationId=" + locationId + "&status=draft", 200)).data.counts;
    assert.equal(listed.some(({ _id }) => _id === draftCount._id), true);
    assert.equal((await inventory.api(countPath, 200)).data.count.items[0].countedQuantity, 3);

    const postedCount = (await inventory.api(countPath + "/post", 200, "POST", { requestId: randomUUID() })).data.count;
    assert.equal(postedCount.status, "posted");
    assert.ok(postedCount.postedAt);
    assert.equal(await quantityInDb(skuId), 3000);
    assert.equal((await inventory.api(countPath + "/post", 200, "POST", {})).data.count.status, "posted");
    assert.equal(await quantityInDb(skuId), 3000);
    const countMovements = (await owner.api("/workspace/movements?type=adjustment&locationId=" + locationId, 200)).data.movements;
    const countMovement = countMovements.find(({ sourceRef }) => sourceRef === draftCount.countNumber);
    assert.equal(countMovement.sourceType, "physicalCount");
    assert.equal(countMovement.countedQuantity, 3);
    assert.equal(countMovement.quantityDelta, 3);

    const staleCount = (await inventory.api("/workspace/stock/counts", 201, "POST", {
      locationId, requestId: randomUUID(), items: [{ skuId, countedQuantity: 2 }],
    })).data.count;
    await owner.api("/workspace/stock/adjustments", 201, "POST", {
      locationId, skuId, quantity: 1, direction: "increase", reason: "Stock arrived", requestId: randomUUID(),
    });
    const stale = await inventory.api("/workspace/stock/counts/" + staleCount._id + "/post", 409, "POST", {});
    assert.equal(stale.data.code, "COUNT_STALE");
    assert.equal((await inventory.api("/workspace/stock/counts/" + staleCount._id, 200)).data.count.status, "draft");
    assert.equal(await quantityInDb(skuId), 4000);
  });

  await t.test("assigned worker locations are enforced on direct reads, search and adjustment", async () => {
    const unassigned = new mongoose.Types.ObjectId();
    await db.collection("locations").insertOne({ _id: unassigned, ...shop, name: "Other store", isMain: false });
    const query = `locationId=${unassigned}`;
    for (const route of ["stock", "movements", "receipts", "search", "notifications", "products",
      `products/${catalog.product._id}`, "skus/search", `suppliers/${supplier._id}`]) {
      await inventory.api(`/workspace/${route}?${query}`, 403);
    }
    await inventory.api("/workspace/stock/adjustments", 403, "POST", {
      locationId: unassigned.toHexString(), skuId, quantity: 1, direction: "increase", reason: "Test", requestId: randomUUID(),
    });
    const { data: workspace } = await inventory.api("/workspace", 200);
    assert.deepEqual(workspace.locations.map(({ id }) => id), [locationId]);
    const { data: header } = await inventory.api("/workspace/search?q=INV", 200);
    assert.deepEqual(header.sales, []);
    await inventory.api("/workspace/reports", 403);
  });

  await t.test("owner reports, CSV export, reconciliation, and alerts", async () => {
    const reportDay = new Date("2024-03-05T06:00:00.000Z");
    const workerDay = new Date("2024-03-06T06:00:00.000Z");
    await owner.api("/workspace/settings/checkout", 204, "PATCH", { taxRateBps: 0, taxMode: "exclusive" });

    const { data: reportCatalog } = await owner.api("/workspace/products", 201, "POST", {
      name: "Report item", category: "Reports", unit: "piece", hasVariants: true,
      skus: [
        { variantLabel: "Costed", skuCode: "REPORT-COST", sellingPriceMinor: 10000, costPriceMinor: 4000 },
        { variantLabel: "Uncosted", skuCode: "REPORT-NOCOST", sellingPriceMinor: 5000 },
      ],
    });
    const reportSkuId = reportCatalog.skus.find((sku) => sku.skuCode === "REPORT-COST")._id;
    const noCostSkuId = reportCatalog.skus.find((sku) => sku.skuCode === "REPORT-NOCOST")._id;
    for (const skuId of [reportSkuId, noCostSkuId]) {
      await owner.api("/workspace/stock/opening", 201, "POST", { skuId, locationId, quantity: 10 });
    }

    async function sell(api, sourceItems, extra = {}) {
      const body = { locationId, items: sourceItems, ...extra };
      const { data: quote } = await api("/workspace/sales/quote", 200, "POST", body);
      return (await api("/workspace/sales", 201, "POST", {
        ...body, quoteId: quote.quoteId, requestId: randomUUID(), paymentMethod: "cash",
      })).data;
    }

    const costSale = await sell(owner.api, [{ skuId: reportSkuId, quantity: 2 }], { discountMinor: 1000 });
    const noCostSale = await sell(owner.api, [{ skuId: noCostSkuId, quantity: 1 }]);
    assert.equal(costSale.totalMinor, 19000);
    assert.equal(noCostSale.totalMinor, 5000);
    const refund = await owner.api(`/workspace/sales/${costSale._id}/returns`, 201, "POST", {
      requestId: randomUUID(), items: [{ skuId: reportSkuId, quantity: 1, condition: "sellable", reason: "Report return" }],
    });
    assert.equal(refund.data.refundedMinor, 9500);
    assert.equal(refund.data.returns[0].refundTotalMinor, 9500);
    await db.collection("sales").updateMany(
      { _id: { $in: [id(costSale._id), id(noCostSale._id)] } }, { $set: { createdAt: reportDay } },
    );

    const reportPath = `/workspace/reports?from=2024-03-05&to=2024-03-05&locationId=${locationId}`;
    const { data: report } = await owner.api(reportPath, 200);
    assert.deepEqual(report.period, { from: "2024-03-05", to: "2024-03-05", timeZone: "Asia/Kolkata" });
    assert.equal(report.totals.invoices, 2);
    assert.equal(report.totals.netSalesMinor, 24000);
    assert.equal(report.totals.grossSalesMinor, 25000);
    assert.equal(report.totals.discountMinor, 1000);
    assert.equal(report.totals.taxMinor, 0);
    assert.equal(report.totals.refundedMinor, 9500);
    assert.equal(report.totals.costOfGoodsMinor, 8000);
    assert.equal(report.totals.grossMarginMinor, 16000);
    assert.equal(report.totals.averageSaleMinor, 12000);
    assert.equal(report.totals.hasCostData, true);
    assert.deepEqual(report.salesByDay, [{
      date: "2024-03-05", invoices: 2, netSalesMinor: 24000, refundedMinor: 9500, grossMarginMinor: 16000,
    }]);
    assert.equal(report.popularProducts[0].skuCode, "REPORT-COST");
    assert.equal(report.popularProducts[0].unitsSold, 2);
    assert.equal(report.popularProducts[0].revenueMinor, 19000);

    const csv = await fetch(url + reportPath + "&format=csv", { headers: { cookie: owner.api.cookie() } });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type"), /^text\/csv/);
    assert.equal(
      csv.headers.get("content-disposition"),
      'attachment; filename="linkory-sales-report-20240305-to-20240305.csv"',
    );
    const [csvHeader, ...csvRows] = (await csv.text()).split("\r\n");
    assert.equal(csvHeader, "date,invoice_number,location,customer_name,payment_method,subtotal_minor,discount_minor,tax_minor,total_minor,cost_minor,margin_minor,return_status");
    assert.equal(csvRows.length, 2);
    assert.ok(csvRows.every((row) => row.startsWith("2024-03-05,INV-")));
    assert.ok(csvRows.some((row) => row.endsWith(",partial")));
    assert.ok(csvRows.some((row) => row.endsWith(",none")));

    const reporter = await worker(owner, "REPORTS", { pos: true, viewReports: true }, [locationId]);
    const workerSale = await sell(reporter.api, [{ skuId: reportSkuId, quantity: 1 }]);
    await db.collection("sales").updateOne({ _id: id(workerSale._id) }, { $set: { createdAt: workerDay } });

    const { data: workerReport } = await reporter.api(
      `/workspace/reports?from=2024-03-06&to=2024-03-06&locationId=${locationId}`, 200,
    );
    assert.equal(workerReport.totals.invoices, 1);
    assert.equal(workerReport.totals.netSalesMinor, 10000);
    assert.equal(workerReport.totals.costOfGoodsMinor, null);
    assert.equal(workerReport.totals.grossMarginMinor, null);
    assert.equal(workerReport.totals.hasCostData, false);
    const { data: otherDay } = await reporter.api(
      `/workspace/reports?from=2024-03-05&to=2024-03-05&locationId=${locationId}`, 200,
    );
    assert.equal(otherDay.totals.invoices, 0, "workers only see their own sales");
    const { data: reportWorkspace } = await owner.api("/workspace", 200);
    const branch = reportWorkspace.locations.find(({ name }) => name === "North branch");
    assert.ok(branch);
    await reporter.api(`/workspace/reports?from=2024-03-05&to=2024-03-05&locationId=${branch.id}`, 403);
    await inventory.api(reportPath, 403);

    const { data: reconciliation } = await owner.api(
      `/workspace/reconciliation?locationId=${locationId}&skuId=${reportSkuId}`, 200,
    );
    const entry = reconciliation.skus.find(({ skuId }) => skuId === reportSkuId);
    assert.ok(entry);
    assert.equal(entry.expectedQuantity, 8);
    assert.equal(entry.currentQuantity, 8);
    assert.equal(entry.variance, 0);
    assert.equal(entry.movements.reduce((sum, movement) => sum + movement.quantityDelta, 0), 8);
    assert.ok(entry.movements.some(({ type }) => type === "opening_stock"));
    assert.ok(entry.movements.some(({ type }) => type === "sale"));
    assert.ok(entry.movements.some(({ type }) => type === "return"));

    const { data: createdCount } = await owner.api("/workspace/stock/counts", 201, "POST", {
      locationId, requestId: randomUUID(), items: [{ skuId: reportSkuId, countedQuantity: 8 }],
    });
    await owner.api(`/workspace/stock/counts/${createdCount.count._id}/post`, 200, "POST", { requestId: randomUUID() });
    const { data: counted } = await owner.api(
      `/workspace/reconciliation?locationId=${locationId}&skuId=${reportSkuId}`, 200,
    );
    const countedEntry = counted.skus.find(({ skuId }) => skuId === reportSkuId);
    assert.equal(countedEntry.countedQuantity, 8);
    assert.equal(countedEntry.countVariance, 0);
    assert.equal(countedEntry.countNumber, createdCount.count.countNumber);

    const transfer = await owner.api("/workspace/transfers", 201, "POST", {
      sourceLocationId: locationId, destinationLocationId: branch.id, requestId: randomUUID(),
      items: [{ skuId: reportSkuId, quantityMilli: 500 }],
    });
    await owner.api(`/workspace/transfers/${transfer.data._id}/dispatch`, 200, "POST", { requestId: randomUUID() });
    const { data: alerts } = await owner.api(
      `/workspace/notifications?includeTransfers=true&locationId=${branch.id}`, 200,
    );
    const transferAlert = alerts.alerts.find((alert) => alert.type === "transfer_awaiting_receipt");
    assert.ok(transferAlert, "dispatched transfers await receipt");
    assert.equal(transferAlert.transferId, transfer.data._id);
    assert.equal(transferAlert.units, 0.5);
    assert.equal(transferAlert.destinationLocationName, branch.name);
    assert.equal(alerts.transferCount, 1);
    const { data: withoutTransfers } = await owner.api(`/workspace/notifications?locationId=${branch.id}`, 200);
    assert.equal(withoutTransfers.alerts.some((alert) => alert.type === "transfer_awaiting_receipt"), false);
  });

  await t.test("AI insights are scoped, cached, and fail safely", async () => {
    const aiDay = new Date("2024-03-08T06:00:00.000Z");
    await owner.api("/workspace/settings/checkout", 204, "PATCH", { taxRateBps: 0, taxMode: "exclusive" });
    const { data: aiCatalog } = await owner.api("/workspace/products", 201, "POST", {
      name: "AI report item", category: "AI", unit: "piece", hasVariants: true,
      skus: [{ variantLabel: "Standard", skuCode: "AI-SKU", sellingPriceMinor: 5000, costPriceMinor: 2000 }],
    });
    const aiSkuId = aiCatalog.skus[0]._id;
    await owner.api("/workspace/stock/opening", 201, "POST", { skuId: aiSkuId, locationId, quantity: 20 });

    const { data: aiInvite } = await owner.api("/workspace/team", 201, "POST", {
      fullName: "AI worker", workerId: "AIWORK", preset: "cashier",
      permissions: { pos: true, aiInsights: true }, assignedLocationIds: [locationId],
    });
    assert.equal(aiInvite.worker.permissions.aiInsights, true);
    const aiWorkerApi = actor();
    await aiWorkerApi("/auth/login", 200, "POST", {
      mode: "worker", shopCode: owner.shopCode, workerId: "AIWORK", password: aiInvite.temporaryPassword,
    });
    await aiWorkerApi("/workspace", 403);
    await aiWorkerApi("/auth/change-first-password", 200, "POST", {
      currentPassword: aiInvite.temporaryPassword, newPassword: password,
    });

    async function aiSell(api, quantity) {
      const body = { locationId, items: [{ skuId: aiSkuId, quantity }] };
      const { data: quote } = await api("/workspace/sales/quote", 200, "POST", body);
      return (await api("/workspace/sales", 201, "POST", {
        ...body, quoteId: quote.quoteId, requestId: randomUUID(), paymentMethod: "cash",
      })).data;
    }
    const ownerSale = await aiSell(owner.api, 2);
    const workerSale = await aiSell(aiWorkerApi, 1);
    await db.collection("sales").updateMany(
      { _id: { $in: [id(ownerSale._id), id(workerSale._id)] } }, { $set: { createdAt: aiDay } },
    );

    const prompts = [];
    let summary = JSON.stringify({
      headline: "Main location recorded 150 INR net sales across 2 invoices from 2024-03-08 to 2024-03-08.",
      insights: [
        "AI-SKU led sales with 150 INR revenue.",
        "Gross margin was 90 INR.",
      ],
      suggestedAction: "Review the Sales report for details.",
    });
    let workerSummary = JSON.stringify({
      headline: "Main location recorded 50 INR net sales across 1 invoice from 2024-03-08 to 2024-03-08.",
      insights: [
        "AI-SKU sold 1 unit for 50 INR.",
        "Cost data is not available for your role.",
      ],
      suggestedAction: "Review the Sales report for details.",
    });
    let failure = "";
    const provider = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        let parsedBody;
        try { parsedBody = JSON.parse(raw); } catch { parsedBody = undefined; }
        prompts.push(parsedBody);
        if (failure === "error") {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "upstream failed" }));
          return;
        }
        if (failure === "auth") {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        if (failure === "bad-json") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end("not json");
          return;
        }
        const userText = parsedBody?.messages?.at(-1)?.content ?? "";
        const reply = userText.includes('"invoices":1') ? workerSummary : summary;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
      });
    });
    provider.listen(0, "127.0.0.1");
    await once(provider, "listening");
    const saved = {
      key: process.env.NVIDIA_API_KEY, base: process.env.NVIDIA_BASE_URL, model: process.env.NVIDIA_MODEL,
    };
    process.env.NVIDIA_API_KEY = "test-key";
    process.env.NVIDIA_BASE_URL = `http://127.0.0.1:${provider.address().port}/v1`;
    delete process.env.NVIDIA_MODEL;
    t.after(async () => {
      if (saved.key === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = saved.key;
      if (saved.base === undefined) delete process.env.NVIDIA_BASE_URL;
      else process.env.NVIDIA_BASE_URL = saved.base;
      if (saved.model === undefined) delete process.env.NVIDIA_MODEL;
      else process.env.NVIDIA_MODEL = saved.model;
      await new Promise((resolve) => provider.close(resolve));
    });

    const request = {
      question: "How did sales change, and what sold best?",
      period: "custom", from: "2024-03-08", to: "2024-03-08", locationId,
    };
    const { data: ownerAnswer } = await owner.api("/workspace/ai/ask", 200, "POST", request);
    assert.match(ownerAnswer.answer, /150 INR/);
    assert.equal(ownerAnswer.fallback, false);
    assert.ok(ownerAnswer.answerId);
    assert.equal(ownerAnswer.figures.current.invoices, 2);
    assert.equal(ownerAnswer.figures.current.netSales, 150);
    assert.equal(ownerAnswer.figures.current.grossMargin, 90);
    assert.deepEqual(ownerAnswer.period, { from: "2024-03-08", to: "2024-03-08", timeZone: "Asia/Kolkata" });
    assert.equal(ownerAnswer.scope.userScoped, false);
    assert.equal(ownerAnswer.scope.locationId, locationId);
    assert.ok(ownerAnswer.sources.some(({ label, url }) => label === "Sales report" && url.includes("/app/reports?")));
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].model, "nvidia/nemotron-3.5-lightning-30b-a3b");
    assert.deepEqual(prompts[0].chat_template_kwargs, { enable_thinking: false });
    const ownerPrompt = prompts[0].messages[1].content;
    assert.match(ownerPrompt, /"invoices":2/);
    assert.match(ownerPrompt, /"netSales":150/);
    assert.match(ownerPrompt, /"grossMargin":90/);
    assert.match(ownerPrompt, /AI-SKU/);
    assert.doesNotMatch(ownerPrompt, /customer/i);

    // Explain plan confirms AI sales queries use an index rather than a collection scan.
    const explain = await db.collection("sales").find({
      shopId: owner.shopId, locationId: id(locationId),
      createdAt: { $gte: new Date("2024-03-08T00:00:00Z"), $lt: new Date("2024-03-09T00:00:00Z") },
    }).explain("executionStats");
    assert.equal(explain.queryPlanner.winningPlan.stage === "COLLSCAN", false, "sales query must use an index");

    await owner.api("/workspace/ai/ask", 200, "POST", request);
    assert.equal(prompts.length, 1, "identical answers are cached");

    const { data: workerAnswer } = await aiWorkerApi("/workspace/ai/ask", 200, "POST", request);
    assert.equal(workerAnswer.scope.userScoped, true);
    assert.equal(workerAnswer.scope.locationId, locationId);
    assert.equal(prompts.length, 2);
    const workerPrompt = prompts[1].messages[1].content;
    assert.match(workerPrompt, /"invoices":1/);
    assert.match(workerPrompt, /"netSales":50/);
    assert.match(workerPrompt, /"costOfGoods":null/);
    assert.match(workerPrompt, /"grossMargin":null/);
    assert.doesNotMatch(workerPrompt, /customer/i);

    const { data: aiBranch } = await owner.api("/workspace/locations", 201, "POST", { name: "AI branch" });
    await aiWorkerApi("/workspace/ai/ask", 403, "POST", { ...request, locationId: aiBranch.id });
    const noAI = await worker(owner, "NOAI", { pos: true }, [locationId]);
    await noAI.api("/workspace/ai/ask", 403, "POST", request);

    const beforeEmpty = prompts.length;
    const { data: emptyAnswer } = await owner.api("/workspace/ai/ask", 200, "POST", {
      ...request, question: "Any sales on this quiet day?", from: "2020-01-01", to: "2020-01-01",
    });
    assert.equal(emptyAnswer.hasData, false);
    assert.equal(emptyAnswer.answer, "No sales or stock data for this period. Try a different date range.");
    assert.equal(prompts.length, beforeEmpty, "no-data answers do not call the model");

    // Daily limits are per user, per shop-local day and per category. Clear the counters so the
    // numbers below describe only this block.
    const usage = db.collection("aiUsage");
    const shopUsage = db.collection("aiShopUsage");
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    const ask = (question) => owner.api("/workspace/ai/ask", 200, "POST", { ...request, question });
    const counter = async (category) =>
      (await usage.find({}).toArray()).find((doc) => doc._id.endsWith(`:${category}`))?.count ?? 0;
    assert.ok((await usage.indexes()).some((index) => index.key.expiresAt === 1 && index.expireAfterSeconds === 0),
      "aiUsage is cleaned up through a TTL index");
    await usage.deleteMany({});
    await shopUsage.deleteMany({});

    // Ten typed questions are allowed; the eleventh is refused with the documented error.
    for (let index = 1; index <= 10; index += 1) await ask(`Limit check ${index}: what sold best?`);
    const limited = await owner.api("/workspace/ai/ask", 429, "POST", {
      ...request, question: "Limit check 11: what sold best?",
    });
    assert.equal(limited.data.code, "AI_DAILY_LIMIT");
    assert.match(limited.data.message, /question/);
    assert.equal(await counter("ask"), 10);

    // A cached answer is served even at the limit, so it neither counts nor is charged.
    const cachedCalls = prompts.length;
    await ask("Limit check 1: what sold best?");
    assert.equal(prompts.length, cachedCalls, "the repeated question is served from cache");
    assert.equal(await counter("ask"), 10);

    // An empty report is answered before a use is reserved, so it is free even at the limit.
    const emptyAtLimit = await owner.api("/workspace/ai/ask", 200, "POST", {
      ...request, question: "Limit check: any sales?", from: "2020-01-01", to: "2020-01-01",
    });
    assert.equal(emptyAtLimit.data.hasData, false);
    assert.equal(await counter("ask"), 10);

    const [usageDoc] = await usage.find({}).toArray();
    assert.match(usageDoc._id, new RegExp(`^[a-f0-9]{24}:${today}:(ask|summary)$`));
    const hoursToExpiry = (usageDoc.expiresAt.getTime() - Date.now()) / 3_600_000;
    assert.ok(hoursToExpiry > 47 && hoursToExpiry < 49, `counters expire after about 48 hours: ${hoursToExpiry}`);

    // Provider failures refund the reservation and return deterministic fallback when enough data exists.
    // Transient 5xx retries once (2 provider calls, 1 logical reservation); permanent 401 does not retry.
    await usage.deleteMany({});
    await shopUsage.deleteMany({});
    for (const [mode, expectedCalls] of [["error", 2], ["auth", 1], ["bad-json", 1]]) {
      failure = mode;
      const before = prompts.length;
      const fallbackRes = await owner.api("/workspace/ai/ask", 200, "POST", {
        ...request, question: `Refund check (${mode}): what sold best?`,
      });
      assert.equal(fallbackRes.data.fallback, true, `${mode} returns deterministic fallback`);
      assert.match(fallbackRes.data.answer, /150 INR/);
      assert.equal(prompts.length - before, expectedCalls, `${mode} retry policy`);
      assert.equal(await counter("ask"), 0, `${mode} failures refund the reservation`);
    }
    // Prior-period data still supports a verified comparison when the provider is unavailable.
    failure = "error";
    const previousOnly = await owner.api("/workspace/ai/ask", 200, "POST", {
      ...request, from: "2024-03-09", to: "2024-03-09", question: "Compare with the prior period",
    });
    assert.equal(previousOnly.data.fallback, true);
    assert.equal(previousOnly.data.figures.current.invoices, 0);
    assert.ok(previousOnly.data.figures.previous.invoices > 0);
    assert.equal(await counter("ask"), 0);

    failure = "";
    const ownerSummary = summary;
    summary = "";
    const blankFallback = await owner.api("/workspace/ai/ask", 200, "POST", {
      ...request, question: "Refund check: blank answer",
    });
    assert.equal(blankFallback.data.fallback, true);
    summary = ownerSummary;
    assert.equal(await counter("ask"), 0, "a blank completion refunds the reservation");
    await ask("Refund check: blank answer");
    assert.equal(await counter("ask"), 1, "the retry of a refunded question charges once");

    // Feedback and reorder alerts endpoints work with scoping.
    await owner.api("/workspace/ai/feedback", 201, "POST", {
      answerId: ownerAnswer.answerId, rating: "up", locationId,
    });
    const alertsRes = await owner.api(`/workspace/ai/reorder-alerts?locationId=${locationId}`, 200);
    assert.ok(Array.isArray(alertsRes.data.alerts));

    // Automatic summaries have their own allowance of thirty per day.
    const summaryQuestion = "Summarize this week. Mention the top sellers, the busiest day and time, "
      + "the sales change versus last week, and any fast sellers below reorder level.";
    const dayOffset = (days) => new Date(Date.UTC(2024, 2, 8 + days)).toISOString().slice(0, 10);
    await usage.deleteMany({});
    await shopUsage.deleteMany({});
    await ask("Questions still work next to summaries");
    assert.equal(await counter("ask"), 1);
    for (let index = 0; index < 30; index += 1) {
      await owner.api("/workspace/ai/ask", 200, "POST", { ...request, question: summaryQuestion, to: dayOffset(index) });
    }
    assert.equal(await counter("summary"), 30);
    assert.equal(await counter("ask"), 1, "summaries do not touch the question counter");
    const summaryLimited = await owner.api("/workspace/ai/ask", 429, "POST", {
      ...request, question: summaryQuestion, to: dayOffset(30),
    });
    assert.equal(summaryLimited.data.code, "AI_DAILY_LIMIT");
    assert.match(summaryLimited.data.message, /summary/);

    // Two requests racing for the first use of the day both succeed instead of colliding on the
    // counter insert.
    await usage.deleteMany({});
    await shopUsage.deleteMany({});
    const opening = await Promise.all([1, 2].map((index) =>
      owner.api("/workspace/ai/ask", undefined, "POST", { ...request, question: `Opening race ${index}: what sold best?` })));
    assert.deepEqual(opening.map((result) => result.status), [200, 200]);
    assert.equal(await counter("ask"), 2, "the first-day counter insert is shared, not double counted");

    // Two requests racing for the last use: exactly one is reserved and reaches the provider.
    await usage.deleteMany({});
    await shopUsage.deleteMany({});
    for (let index = 1; index <= 9; index += 1) await ask(`Race check ${index}: what sold best?`);
    assert.equal(await counter("ask"), 9);
    const callsBeforeRace = prompts.length;
    const race = await Promise.all([10, 11].map((index) =>
      owner.api("/workspace/ai/ask", undefined, "POST", { ...request, question: `Race check ${index}: what sold best?` })));
    assert.deepEqual(race.map((result) => result.status).sort(), [200, 429]);
    assert.equal(race.find((result) => result.status === 429).data.code, "AI_DAILY_LIMIT");
    assert.equal(await counter("ask"), 10);
    assert.equal(prompts.length, callsBeforeRace + 1, "only the allowed request reaches the provider");

    delete process.env.NVIDIA_API_KEY;
    const { data: unconfiguredAnswer } = await owner.api("/workspace/ai/ask", 200, "POST", {
      ...request, question: "What is my net sales?",
    });
    assert.equal(unconfiguredAnswer.fallback, true);
    assert.match(unconfiguredAnswer.answer, /150 INR/);
    assert.equal(await counter("ask"), 10);
  });

  await t.test("AI answers are cached in the shared collection", async () => {
    const cache = db.collection("aiCache");
    const docs = await cache.find({}).toArray();
    assert.ok(docs.length > 0, "answers reached the shared cache");
    assert.ok(docs.every((doc) => doc.expiresAt instanceof Date && doc.expiresAt > new Date()));
    assert.ok(docs.every((doc) => doc.answer?.hasData === true && typeof doc.answer.answer === "string"));
    assert.ok(docs.every((doc) => !JSON.stringify(doc).includes("test-key")), "no provider credentials in cached answers");
    const indexes = await cache.indexes();
    assert.ok(indexes.some((index) => index.key?.expiresAt === 1 && index.expireAfterSeconds === 0),
      "expired answers are removed by TTL");
  });

  await t.test("shared write limits use hashed fixed windows across instances", async () => {
    // Two limiters model two backend instances sharing one database.
    const first = await createMongoRateLimiter(db, { windowMs: 60_000, limit: 3 });
    const second = await createMongoRateLimiter(db, { windowMs: 60_000, limit: 3 });
    const key = "linkory_sid=" + randomUUID().replaceAll("-", "").repeat(2).slice(0, 64);
    const at = Date.UTC(2024, 2, 8, 6, 0, 0);

    for (let index = 0; index < 3; index += 1) {
      assert.deepEqual(await first(key, at + index), { allowed: true, retryAfter: 0 });
    }
    assert.deepEqual(await second(key, at + 3), { allowed: false, retryAfter: 60 }, "the other instance sees the limit");
    assert.equal((await second(key, at + 4)).allowed, false, "a denied write does not free budget");
    const record = await db.collection("writeRateLimits").findOne({ _id: rateLimitIdentity(key, 60_000, at)._id });
    assert.equal(record?.count, 3);
    assert.match(record._id, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(record).includes(key), "the raw session cookie is never stored");
    assert.equal((await second(key, at + 60_000)).allowed, true, "the next window starts a new counter");
    assert.notEqual(
      rateLimitIdentity(key, 60_000, at)._id,
      rateLimitIdentity(key, 60_000, at + 60_000)._id,
    );
    const indexes = await db.collection("writeRateLimits").indexes();
    assert.ok(indexes.some((index) => index.key?.expiresAt === 1 && index.expireAfterSeconds === 0),
      "old windows are removed by TTL");
  });

  await t.test("permission changes revoke only the edited worker's sessions", async () => {
    const shop = await register("permowner");
    const { data: shopWorkspace } = await shop.api("/workspace", 200);
    const shopLocationId = shopWorkspace.locations[0].id;
    const edited = await worker(shop, "EDIT", { pos: true }, [shopLocationId]);
    const bystander = await worker(shop, "KEEP", { pos: true }, [shopLocationId]);
    const sessions = db.collection("sessions");
    const countFor = (membershipId) => sessions.countDocuments({ membershipId });

    await shop.api(`/workspace/team/${edited.id}`, 204, "PATCH", {
      preset: "cashier", permissions: { pos: true, returns: true },
    });
    await edited.api("/workspace", 401);
    await bystander.api("/workspace", 200);
    assert.equal(await countFor(edited.id), 0, "the edited worker's sessions are revoked");
    assert.ok(await countFor(bystander.id) > 0, "another worker keeps their session");

    const relogin = actor();
    const login = { mode: "worker", shopCode: shop.shopCode, workerId: "EDIT", password };
    await relogin("/auth/login", 200, "POST", login);
    await relogin("/workspace", 200);
    assert.ok(await countFor(edited.id) > 0);

    // Saving the same permissions or changing only locations must not sign the worker out.
    await shop.api(`/workspace/team/${edited.id}`, 204, "PATCH", {
      preset: "cashier", permissions: { pos: true, returns: true },
    });
    await relogin("/workspace", 200);
    await shop.api(`/workspace/team/${edited.id}`, 204, "PATCH", {
      preset: "cashier", permissions: { pos: true, returns: true }, assignedLocationIds: [shopLocationId],
    });
    await relogin("/workspace", 200);
    assert.ok(await countFor(edited.id) > 0, "an unchanged or location-only edit keeps the session");
  });

  await t.test("active sessions expose safe metadata and sign-out-everywhere revokes them", async () => {
    const shop = await register("sessionowner");
    const email = "sessionowner@example.test";
    const sessions = db.collection("sessions");
    const userId = (await db.collection("users").findOne({ email }))._id;
    const other = actor();
    await other("/auth/login", 200, "POST", { mode: "owner", email, password });
    assert.equal(await sessions.countDocuments({ userId }), 2, "two browsers hold two sessions");

    const listed = await shop.api("/auth/sessions", 200);
    assert.equal(listed.data.sessions.length, 2);
    assert.equal(listed.data.sessions.filter((session) => session.current).length, 1);
    for (const session of listed.data.sessions) {
      assert.deepEqual(Object.keys(session).sort(), ["createdAt", "current", "expiresAt", "id"]);
      assert.match(session.id, /^[a-f0-9]{16}$/);
      assert.ok(!JSON.stringify(session).includes("tokenHash"), "token hashes stay in the database");
    }
    // Another account can only see its own sessions.
    const outsiderSessions = (await outsider.api("/auth/sessions", 200)).data.sessions;
    assert.equal(outsiderSessions.length, 1);
    assert.ok(!outsiderSessions.some((session) => listed.data.sessions.some((own) => own.id === session.id)));

    const cleared = await shop.api("/auth/logout-all", 204, "POST");
    assert.match(cleared.headers.get("set-cookie"), /^linkory_sid=;/);
    assert.equal(await sessions.countDocuments({ userId }), 0, "every session for the account is revoked");
    await shop.api("/auth/me", 401);
    await other("/auth/me", 401);
    await outsider.api("/auth/me", 200);
  });

  await t.test("HTTPS deployments issue and clear __Host- cookies", async () => {
    const secureApp = express();
    secureApp.use(express.json());
    const secureAuth = await createAuthRouter(db, "https://linkory.example");
    secureApp.use("/auth", secureAuth.router);
    const secureServer = secureApp.listen(0, "127.0.0.1");
    await once(secureServer, "listening");
    const base = "http://127.0.0.1:" + secureServer.address().port;
    try {
      const response = await fetch(base + "/auth/register", {
        method: "POST", signal: AbortSignal.timeout(45_000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ownerName: "Host cookie", email: "hostcookie@example.test", password,
          shopName: "Host cookie", businessName: "Host cookie", shopType: "Grocery & general retail",
        }),
      });
      assert.equal(response.status, 201);
      const setCookie = response.headers.get("set-cookie");
      assert.match(setCookie, /^__Host-linkory_sid=[a-f0-9]{64};/);
      assert.match(setCookie, /; Secure/);
      assert.match(setCookie, /; Path=\//);
      assert.doesNotMatch(setCookie, /; Domain=/i, "__Host- cookies must not set a domain");

      const cookie = setCookie.split(";")[0];
      const cleared = await fetch(base + "/auth/logout", {
        method: "POST", signal: AbortSignal.timeout(45_000), headers: { cookie },
      });
      assert.equal(cleared.status, 204);
      assert.match(cleared.headers.get("set-cookie"), /^__Host-linkory_sid=;/);
      assert.equal(await db.collection("sessions").countDocuments({ tokenHash: digest(cookie.split("=")[1]) }), 0);
    } finally {
      await new Promise((resolve, reject) => secureServer.close((error) => error ? reject(error) : resolve()));
    }
  });

  await t.test("account lockout counts failed logins per identity across IPs", async () => {
    // Only throwaway identities in this temporary database are ever locked.
    const locked = await register("lockowner");
    const email = "lockowner@example.test";
    const limits = db.collection("authRateLimits");
    const lockWindow = 60 * 60_000;
    const bucket = Math.floor(Date.now() / lockWindow);
    const post = async (ip, route, body) => {
      const response = await fetch(url + route, {
        method: "POST", signal: AbortSignal.timeout(45_000),
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify(body),
      });
      return { status: response.status, data: await response.json().catch(() => undefined), headers: response.headers };
    };
    const attempt = (ip, body) => post(ip, "/auth/login", body);
    const ownerLogin = { mode: "owner", email, password };
    const ownerLockId = digest(`${bucket}:owner:${email}`);

    const wrong = await attempt("203.0.113.1", { ...ownerLogin, password: "wrong " + password });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.data.code, "INVALID_CREDENTIALS");
    assert.equal((await limits.findOne({ _id: ownerLockId }))?.count, 1);

    const good = await attempt("203.0.113.2", ownerLogin);
    assert.equal(good.status, 200);
    assert.equal((await limits.findOne({ _id: ownerLockId }))?.count, 1, "a successful login is not a failure");

    const missing = await attempt("203.0.113.3", { mode: "owner", email: "ghost-lock@example.test", password });
    const wrongAgain = await attempt("203.0.113.4", { ...ownerLogin, password: "wrong-again" });
    assert.equal(missing.status, 401);
    assert.deepEqual(missing.data, wrongAgain.data, "unknown and known emails fail identically");

    const failIps = ["203.0.113.10", "203.0.113.11", "203.0.113.12"];
    for (let index = 0; index < 28; index += 1) {
      const result = await attempt(failIps[index % failIps.length], { ...ownerLogin, password: `wrong-${index}-${password}` });
      assert.equal(result.status, 401, `owner failure ${index}`);
    }
    const record = await limits.findOne({ _id: ownerLockId });
    assert.equal(record.count, 30);
    assert.match(record._id, /^[a-f0-9]{64}$/);
    assert.ok(!record._id.includes(email) && !record._id.includes(password), "only a hash of the identity is stored");
    assert.equal(record.expiresAt.getTime(), (bucket + 1) * lockWindow, "the lock expires at the next clock hour");

    const blocked = await attempt("203.0.113.20", ownerLogin);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.data.code, "ACCOUNT_LOCKED", "the correct password does not bypass the lock");
    const retryAfter = Number(blocked.headers.get("retry-after"));
    const untilNextHour = Math.ceil(((bucket + 1) * lockWindow - Date.now()) / 1000);
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && Math.abs(retryAfter - untilNextHour) <= 3,
      `ACCOUNT_LOCKED points at the next clock hour: ${retryAfter} vs ${untilNextHour}`);
    const blockedWrong = await attempt("203.0.113.21", { ...ownerLogin, password: "still-wrong" });
    assert.equal(blockedWrong.status, 429);

    const recovery = await post("203.0.113.22", "/auth/forgot-password", { email });
    assert.ok([202, 503].includes(recovery.status), `recovery stays available while locked: ${recovery.status}`);
    assert.notEqual(recovery.data?.code, "ACCOUNT_LOCKED");

    // A full counter from the previous clock hour must not block the current hour.
    await limits.deleteOne({ _id: ownerLockId });
    const previousLockId = digest(`${bucket - 1}:owner:${email}`);
    await limits.insertOne({ _id: previousLockId, count: 30, expiresAt: new Date(bucket * lockWindow) });
    assert.equal((await limits.findOne({ _id: previousLockId }))?.count, 30);
    const afterHour = await attempt("203.0.113.23", ownerLogin);
    assert.equal(afterHour.status, 200, "the lock is scoped to the clock-hour bucket");

    await worker(locked, "LOCK", { pos: true }, [locationId]);
    const workerLogin = { mode: "worker", shopCode: locked.shopCode, workerId: "LOCK", password };
    const workerLockId = digest(`${bucket}:worker:${JSON.stringify([locked.shopCode, "LOCK"])}`);
    const workerIps = ["203.0.113.13", "203.0.113.14", "203.0.113.15", "203.0.113.16"];
    for (let index = 0; index < 30; index += 1) {
      const result = await attempt(workerIps[index % workerIps.length], { ...workerLogin, password: `wrong-${index}` });
      assert.equal(result.status, 401, `worker failure ${index}`);
    }
    assert.equal((await limits.findOne({ _id: workerLockId }))?.count, 30);
    const unknownWorker = await attempt("203.0.113.17", { ...workerLogin, workerId: "NOPE" });
    assert.equal(unknownWorker.status, 401);
    assert.equal(
      (await limits.findOne({ _id: digest(`${bucket}:worker:${JSON.stringify([locked.shopCode, "NOPE"])}`) }))?.count,
      1,
      "an unknown worker ID is counted against its own identity",
    );
    const workerBlocked = await attempt("203.0.113.18", workerLogin);
    assert.equal(workerBlocked.status, 429);
    assert.equal(workerBlocked.data.code, "ACCOUNT_LOCKED");

    const stored = await limits.find({}).toArray();
    assert.ok(stored.every((doc) => /^[a-f0-9]{64}$/.test(doc._id)), "every rate-limit and lock record is hashed");
  });

  await t.test("product photo upload, decode verification, preserve, replace, remove and cleanup", async () => {
    const pngBytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 20, g: 120, b: 200 } } }).png().toBuffer();
    const webpBytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 220, g: 80, b: 20 } } }).webp().toBuffer();

    await inventory.api("/workspace/products/photo-upload", 403, "POST", { contentType: "image/png", size: pngBytes.byteLength });
    const { data: grant1 } = await owner.api("/workspace/products/photo-upload", 201, "POST", {
      contentType: "image/png", size: pngBytes.byteLength,
    });
    const pendingKey1 = decodeURIComponent(new URL(grant1.uploadUrl).pathname.slice(1));
    assert.match(pendingKey1, new RegExp(`^pending/${owner.shopId.toHexString()}/${grant1.uploadId}\\.png$`));
    photoObjects.set(pendingKey1, { bytes: pngBytes, versionId: "pv-1" });

    // Cross-shop uploadId cannot be used by outsider.
    await outsider.api("/workspace/products", 404, "POST", {
      name: "Stolen photo", category: "Test", unit: "piece", photoUploadId: grant1.uploadId,
      skus: [{ skuCode: "STOLEN-1", sellingPrice: 10 }],
    });

    // Attach photo on product creation.
    const { data: created } = await owner.api("/workspace/products", 201, "POST", {
      name: "Photo Mug", category: "Home", unit: "piece", photoUploadId: grant1.uploadId,
      skus: [{ skuCode: "MUG-1", sellingPrice: 250 }],
    });
    assert.equal(created.product.hasPhoto, true);
    assert.match(created.product.photoUrl, /^\/api\/workspace\/products\/[a-f0-9]{24}\/photo\?/);
    assert.equal(created.product.photo, undefined, "raw B2 object key is never returned in JSON");
    assert.equal(photoObjects.has(pendingKey1), false, "pending object cleaned up after commit");

    const storedProduct = await db.collection("products").findOne({ _id: id(created.product._id) });
    assert.match(storedProduct.photo.key, new RegExp(`^shops/${owner.shopId.toHexString()}/products/${created.product._id}/`));
    assert.ok(storedProduct.photo.versionId);

    // Upload ID cannot be reused once consumed.
    await owner.api("/workspace/products", 409, "POST", {
      name: "Reused photo", category: "Home", unit: "piece", photoUploadId: grant1.uploadId,
      skus: [{ skuCode: "MUG-REUSE", sellingPrice: 250 }],
    });

    // Authenticated photo endpoint redirects for owner/worker and rejects outsider.
    const ownerPhoto = await fetch(`${url}/workspace/products/${created.product._id}/photo`, {
      headers: { cookie: owner.api.cookie() }, redirect: "manual",
    });
    assert.equal(ownerPhoto.status, 302);
    assert.match(ownerPhoto.headers.get("location"), /https:\/\/mock-b2\.test\/signed\//);
    const cashierPhoto = await fetch(`${url}/workspace/products/${created.product._id}/photo`, {
      headers: { cookie: cashier.api.cookie() }, redirect: "manual",
    });
    assert.equal(cashierPhoto.status, 302);
    const outsiderPhoto = await fetch(`${url}/workspace/products/${created.product._id}/photo`, {
      headers: { cookie: outsider.api.cookie() }, redirect: "manual",
    });
    assert.equal(outsiderPhoto.status, 404);

    // POS /skus/search includes photoUrl for cashier and owner.
    const { data: posBefore } = await cashier.api(`/workspace/skus/search?locationId=${locationId}&q=MUG-1`, 200);
    assert.equal(posBefore.skus[0].photoUrl, created.product.photoUrl);

    // Omitting photo fields on PATCH preserves existing photo.
    await owner.api(`/workspace/products/${created.product._id}`, 200, "PATCH", { name: "Photo Mug Updated" });
    const afterRename = await db.collection("products").findOne({ _id: id(created.product._id) });
    assert.deepEqual(afterRename.photo, storedProduct.photo);

    // Invalid decoded file on save is rejected and preserves existing photo.
    const { data: badGrant } = await owner.api("/workspace/products/photo-upload", 201, "POST", {
      contentType: "image/png", size: 64,
    });
    const badPendingKey = decodeURIComponent(new URL(badGrant.uploadUrl).pathname.slice(1));
    photoObjects.set(badPendingKey, { bytes: Buffer.from("not-a-real-image"), versionId: "pv-bad" });
    await owner.api(`/workspace/products/${created.product._id}`, 422, "PATCH", { photoUploadId: badGrant.uploadId });
    assert.deepEqual((await db.collection("products").findOne({ _id: id(created.product._id) })).photo, storedProduct.photo);

    // Failed save (duplicate SKU) cleans up newly created orphan final object and preserves existing photo.
    const { data: grant2 } = await owner.api("/workspace/products/photo-upload", 201, "POST", {
      contentType: "image/webp", size: webpBytes.byteLength,
    });
    const pendingKey2 = decodeURIComponent(new URL(grant2.uploadUrl).pathname.slice(1));
    photoObjects.set(pendingKey2, { bytes: webpBytes, versionId: "pv-2" });
    const countBeforeFail = photoObjects.size;
    await owner.api(`/workspace/products/${created.product._id}`, 409, "PATCH", {
      photoUploadId: grant2.uploadId,
      skus: [{ skuCode: "STANDARD", sellingPrice: 100 }], // duplicate SKU in shop
    });
    assert.equal(photoObjects.size, countBeforeFail, "orphaned final object was cleaned up on failed save");
    assert.deepEqual((await db.collection("products").findOne({ _id: id(created.product._id) })).photo, storedProduct.photo);

    // Successful replace commits new photo and deletes previous photo by key and versionId.
    await owner.api(`/workspace/products/${created.product._id}`, 200, "PATCH", { photoUploadId: grant2.uploadId });
    const replaced = await db.collection("products").findOne({ _id: id(created.product._id) });
    assert.notEqual(replaced.photo.key, storedProduct.photo.key);
    assert.ok(deletedPhotoVersions.some((d) => d.key === storedProduct.photo.key && d.versionId === storedProduct.photo.versionId));
    const { data: posReplaced } = await owner.api(`/workspace/skus/search?locationId=${locationId}&q=MUG-1`, 200);
    assert.notEqual(posReplaced.skus[0].photoUrl, created.product.photoUrl);
    assert.match(posReplaced.skus[0].photoUrl, /v=/);

    // Explicit removePhoto clears photo and deletes old object by key and versionId.
    await owner.api(`/workspace/products/${created.product._id}`, 200, "PATCH", { removePhoto: true });
    const removed = await db.collection("products").findOne({ _id: id(created.product._id) });
    assert.equal(removed.photo, undefined);
    assert.ok(deletedPhotoVersions.some((d) => d.key === replaced.photo.key && d.versionId === replaced.photo.versionId));
    await owner.api(`/workspace/products/${created.product._id}/photo`, 404);
    const { data: posRemoved } = await owner.api(`/workspace/skus/search?locationId=${locationId}&q=MUG-1`, 200);
    assert.equal(posRemoved.skus[0].photoUrl, null);
  });

});
