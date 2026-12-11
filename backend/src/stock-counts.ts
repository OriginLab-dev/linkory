import { Router } from "express";
import mongoose from "mongoose";
import type { ClientSession, Filter } from "mongodb";
import { balanceMilli, bsonMilli, changeBalance, storedMilli, toUnits } from "./inventory-units.js";
import type { MilliValue, StockBalance } from "./inventory-units.js";
import { quantity } from "./workspace-data.js";
import { AuthError } from "./workspace-auth.js";
import type { RequireAuth, WorkspaceScope } from "./workspace-auth.js";
import { identifier, invalid, isDuplicateKey, optionalIdentifier, record, resolveLocation, text } from "./workspace-data.js";
import type { Database, Id } from "./workspace-data.js";
import { recordActivity } from "./workspace-activity.js";
import { newest, pageFilter, pageOrder, pageSize, takePage } from "./workspace-pagination.js";

type CountItem = {
  skuId: Id; productId: Id; skuCode: string; productName: string;
  expectedQuantityMilli: MilliValue; countedQuantityMilli: MilliValue; varianceMilli: MilliValue;
};
type StockCount = {
  _id: Id; shopId: Id; locationId: Id; locationName: string;
  countNumber: string; status: "draft" | "posted";
  items: CountItem[]; note?: string;
  requestId: string; postRequestId?: string;
  actorUserId: Id; createdAt: Date; postedAt?: Date; postedByUserId?: Id;
};
type CountMovement = {
  shopId: Id; locationId: Id; skuId: Id; productId: Id; type: "adjustment";
  sourceType: "physicalCount"; sourceId: Id; sourceRef: string; actorUserId: Id; createdAt: Date;
  quantityDeltaMilli: MilliValue; balanceAfterMilli: MilliValue; countedQuantityMilli: MilliValue; note?: string;
};
type Counter = { _id: string; value: number };
type Sku = { _id: Id; shopId: Id; productId: Id; skuCode: string; isArchived: boolean };
type Product = { _id: Id; shopId: Id; name: string; isArchived: boolean };

export async function initializeStockCountIndexes(db: Database) {
  const counts = db.collection<StockCount>("stockCounts");
  await Promise.all([
    counts.createIndex({ shopId: 1, countNumber: 1 }, { unique: true }),
    counts.createIndex({ shopId: 1, requestId: 1 }, { unique: true }),
    counts.createIndex({ shopId: 1, postRequestId: 1 }, {
      unique: true, partialFilterExpression: { postRequestId: { $type: "string" } },
    }),
    counts.createIndex({ shopId: 1, createdAt: -1, _id: -1 }),
    counts.createIndex({ shopId: 1, locationId: 1, createdAt: -1, _id: -1 }),
  ]);
}

function requestKey(value: unknown, label: string) {
  const key = text(value, "requestId", "request ID", 80);
  if (!/^[a-zA-Z0-9_-]{16,80}$/.test(key)) invalid("requestId", `Use a valid ${label} request ID.`);
  return key;
}

function assigned(scope: WorkspaceScope, locationId: Id) {
  return scope.role === "owner" || scope.assignedLocationIds.some((id) => id.equals(locationId));
}

function countView(count: StockCount) {
  const { items, ...rest } = count;
  return {
    ...rest,
    items: items.map(({ expectedQuantityMilli, countedQuantityMilli, varianceMilli, ...item }) => ({
      ...item,
      expectedQuantity: toUnits(storedMilli(expectedQuantityMilli)),
      countedQuantity: toUnits(storedMilli(countedQuantityMilli)),
      variance: toUnits(storedMilli(varianceMilli)),
    })),
  };
}

export function createStockCountRouter(db: Database, requireAuth: RequireAuth) {
  const router = Router();
  const counts = db.collection<StockCount>("stockCounts");
  const movements = db.collection<CountMovement>("inventoryMovements");
  const balances = db.collection<StockBalance>("inventoryBalances");
  const skus = db.collection<Sku>("skus");
  const products = db.collection<Product>("products");
  const counters = db.collection<Counter>("shopCounters");
  const canCount = requireAuth({ permissions: ["adjustStock"] });

  async function findCount(scope: WorkspaceScope, id: Id, session?: ClientSession) {
    const count = await counts.findOne({ _id: id, shopId: scope.shopId }, session ? { session } : {});
    if (!count) throw new AuthError(404, "COUNT_NOT_FOUND", "That stock count is not available in this shop.");
    if (!assigned(scope, count.locationId)) {
      throw new AuthError(403, "LOCATION_FORBIDDEN", "You don't have access to this stock count.");
    }
    return count;
  }

  router.get("/stock/counts", canCount, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const requested = optionalIdentifier(req.query.locationId, "locationId");
    const status = text(req.query.status, "status", "status", 20, false);
    if (status && status !== "draft" && status !== "posted") invalid("status", "Choose draft or posted counts.");
    const locationIds = requested
      ? [(await resolveLocation(db, scope, requested))._id]
      : scope.role === "worker" ? scope.assignedLocationIds : undefined;
    const filter: Filter<StockCount> = { shopId: scope.shopId };
    if (locationIds) filter.locationId = { $in: locationIds };
    if (status) filter.status = status as StockCount["status"];
    const limit = pageSize(req.query.pageSize, 100);
    const rows = await counts.find(pageFilter(filter, req.query.cursor, newest)).sort(pageOrder(newest)).limit(limit + 1).toArray();
    const { data, ...page } = takePage(rows, limit, newest);
    res.json({ counts: data.map(countView), ...page });
  });

  router.get("/stock/counts/:id", canCount, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const count = await findCount(scope, identifier(req.params.id, "id"));
    res.json({ count: countView(count) });
  });

  router.post("/stock/counts", canCount, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const body = record(req.body);
    const requestId = requestKey(body.requestId, "stock count");
    const note = text(body.note, "note", "note", 500, false);
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100) {
      invalid("items", "Count between one and 100 SKUs.");
    }
    const itemInputs = body.items.map((raw: unknown) => {
      const item = record(raw, "count item");
      const skuId = identifier(item.skuId, "skuId");
      const countedQuantityMilli = Math.round(quantity(item.countedQuantity, "countedQuantity", true) * 1000);
      return { skuId, countedQuantityMilli };
    });
    if (new Set(itemInputs.map(({ skuId }) => skuId.toHexString())).size !== itemInputs.length) {
      invalid("items", "List each SKU once.");
    }
    const location = await resolveLocation(db, scope, body.locationId);
    const skuRows = await skus.find({
      shopId: scope.shopId, _id: { $in: itemInputs.map(({ skuId }) => skuId) }, isArchived: false,
    }).toArray();
    if (skuRows.length !== itemInputs.length) {
      throw new AuthError(422, "SKU_UNAVAILABLE", "One or more counted SKUs are unavailable or archived.");
    }
    const productIds = [...new Set(skuRows.map(({ productId }) => productId.toHexString()))]
      .map((id) => new mongoose.Types.ObjectId(id));
    const productRows = await products.find({
      shopId: scope.shopId, _id: { $in: productIds }, isArchived: false,
    }).toArray();
    if (productRows.length !== productIds.length) {
      throw new AuthError(422, "PRODUCT_UNAVAILABLE", "One or more counted products are unavailable or archived.");
    }
    const skuById = new Map(skuRows.map((sku) => [sku._id.toHexString(), sku]));
    const productById = new Map(productRows.map((product) => [product._id.toHexString(), product]));
    const balanceRows = await balances.find({
      shopId: scope.shopId, locationId: location._id, skuId: { $in: itemInputs.map(({ skuId }) => skuId) },
    }).toArray();
    const balanceBySku = new Map(balanceRows.map((balance) => [balance.skuId.toHexString(), balanceMilli(balance)]));
    const items: CountItem[] = itemInputs.map((input) => {
      const sku = skuById.get(input.skuId.toHexString())!;
      const product = productById.get(sku.productId.toHexString())!;
      const expected = balanceBySku.get(input.skuId.toHexString()) ?? 0;
      return {
        skuId: sku._id, productId: product._id, skuCode: sku.skuCode, productName: product.name,
        expectedQuantityMilli: bsonMilli(expected),
        countedQuantityMilli: bsonMilli(input.countedQuantityMilli),
        varianceMilli: bsonMilli(input.countedQuantityMilli - expected),
      };
    });
    const countId = new mongoose.Types.ObjectId();
    const now = new Date();
    const create = () => mongoose.connection.transaction(async (session) => {
      const prior = await counts.findOne({ shopId: scope.shopId, requestId }, { session });
      if (prior) {
        const sameItems = prior.items.length === items.length && items.every((item) =>
          prior.items.some((saved) => saved.skuId.equals(item.skuId) &&
            storedMilli(saved.countedQuantityMilli) === storedMilli(item.countedQuantityMilli)));
        if (!prior.actorUserId.equals(scope.userId) || !prior.locationId.equals(location._id) ||
            (prior.note ?? "") !== note || !sameItems) {
          throw new AuthError(409, "REQUEST_CONFLICT", "This request ID belongs to a different stock count.");
        }
        return { count: prior, created: false };
      }
      const counter = await counters.findOneAndUpdate(
        { _id: `count:${scope.shopId.toHexString()}` },
        { $inc: { value: 1 }, $setOnInsert: { _id: `count:${scope.shopId.toHexString()}` } },
        { upsert: true, returnDocument: "after", session },
      );
      if (!counter) throw new AuthError(503, "COUNT_NUMBER_UNAVAILABLE", "A stock count number could not be reserved.");
      const count: StockCount = {
        _id: countId, shopId: scope.shopId, locationId: location._id, locationName: location.name,
        countNumber: `CNT-${String(counter.value).padStart(3, "0")}`,
        status: "draft", items, ...(note && { note }), requestId, actorUserId: scope.userId, createdAt: now,
      };
      await counts.insertOne(count, { session });
      return { count, created: true };
    });
    const result = await create().catch((error: unknown) => {
      if (!isDuplicateKey(error)) throw error;
      return create();
    });
    res.status(result.created ? 201 : 200).json({ count: countView(result.count) });
  });

  router.post("/stock/counts/:id/post", canCount, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const id = identifier(req.params.id, "id");
    const body = req.body === undefined ? {} : record(req.body);
    const requestId = body.requestId === undefined ? undefined : requestKey(body.requestId, "stock count posting");
    const post = () => mongoose.connection.transaction(async (session) => {
      const count = await findCount(scope, id, session);
      if (count.status === "posted") {
        if (requestId && count.postRequestId && count.postRequestId !== requestId) {
          throw new AuthError(409, "REQUEST_CONFLICT", "This request ID belongs to a different stock count posting.");
        }
        return { count, postRequestId: count.postRequestId };
      }
      const now = new Date();
      const claimed = await counts.findOneAndUpdate({ _id: id, shopId: scope.shopId, status: "draft" }, {
        $set: {
          status: "posted", postedAt: now, postedByUserId: scope.userId,
          ...(requestId && { postRequestId: requestId }),
        },
      }, { session, returnDocument: "after" });
      if (!claimed) {
        const current = await counts.findOne({ _id: id, shopId: scope.shopId }, { session });
        if (current?.status === "posted") return { count: current, postRequestId: current.postRequestId };
        throw new AuthError(409, "COUNT_STATUS_CONFLICT", "This stock count can no longer be posted.");
      }
      for (const item of count.items) {
        const variance = storedMilli(item.varianceMilli);
        const current = await balances.findOne({
          shopId: scope.shopId, locationId: count.locationId, skuId: item.skuId,
        }, { session });
        const expected = storedMilli(item.expectedQuantityMilli);
        const currentMilli = balanceMilli(current);
        if (currentMilli !== expected) {
          throw new AuthError(409, "COUNT_STALE",
            `Stock for ${item.skuCode} changed after this count was saved. Recheck the count before posting.`, {
              skuCode: item.skuCode, expected: toUnits(expected), current: toUnits(currentMilli),
            });
        }
        if (variance === 0) continue;
        const balance = await changeBalance(balances, {
          shopId: scope.shopId, locationId: count.locationId, skuId: item.skuId,
        }, variance, now, session);
        if (!balance.ok) {
          throw new AuthError(409, "INSUFFICIENT_STOCK", `The count would make stock for ${item.skuCode} negative.`, {
            skuCode: item.skuCode, available: toUnits(balance.quantityMilli),
          });
        }
        const movement: CountMovement = {
          shopId: scope.shopId, locationId: count.locationId, skuId: item.skuId, productId: item.productId,
          type: "adjustment", sourceType: "physicalCount", sourceId: count._id, sourceRef: count.countNumber,
          actorUserId: scope.userId, createdAt: now, note: count.note || "Physical count",
          quantityDeltaMilli: bsonMilli(variance), balanceAfterMilli: bsonMilli(balance.quantityMilli),
          countedQuantityMilli: item.countedQuantityMilli,
        };
        await movements.insertOne(movement, { session });
      }
      await recordActivity(db, scope, session, "stock_count_posted", count.countNumber);
      return { count: claimed, postRequestId: requestId };
    });
    const result = await post().catch((error: unknown) => {
      if (!isDuplicateKey(error)) throw error;
      if (!requestId) throw error;
      return post();
    });
    res.json({ count: countView(result.count) });
  });

  return router;
}
