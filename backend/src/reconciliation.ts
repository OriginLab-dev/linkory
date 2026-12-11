import { Router } from "express";
import mongoose from "mongoose";
import type { Filter } from "mongodb";
import { balanceMilli, storedMilli, toUnits } from "./inventory-units.js";
import type { MilliValue, StockBalance } from "./inventory-units.js";
import { AuthError } from "./workspace-auth.js";
import type { RequireAuth, WorkspaceScope } from "./workspace-auth.js";
import { invalid, optionalIdentifier, resolveLocation, text } from "./workspace-data.js";
import type { Database, Id } from "./workspace-data.js";
import { dateFormatter, dayBoundary } from "./sales.js";

type Movement = {
  _id: Id; shopId: Id; locationId: Id; skuId: Id; productId: Id;
  type?: string; sourceType?: string; sourceRef?: string; note?: string;
  quantityDeltaMilli?: MilliValue; quantityDelta?: number;
  balanceAfterMilli?: MilliValue; balanceAfter?: number;
  actorUserId?: Id; createdAt: Date;
};
type Sku = { _id: Id; shopId: Id; productId: Id; skuCode: string; variantLabel?: string; isArchived: boolean };
type Product = { _id: Id; shopId: Id; name: string; isArchived: boolean };
type CountItem = {
  skuId: Id; skuCode: string; productName: string;
  expectedQuantityMilli?: MilliValue; countedQuantityMilli?: MilliValue; varianceMilli?: MilliValue;
};
type StockCount = {
  _id: Id; shopId: Id; locationId: Id; countNumber: string;
  status: "draft" | "posted"; items: CountItem[]; postedAt?: Date;
};
type User = { _id: Id; fullName: string };

export async function initializeReconciliationIndexes(db: Database) {
  await Promise.all([
    db.collection("inventoryMovements").createIndex({ shopId: 1, locationId: 1, skuId: 1, createdAt: -1 }),
    db.collection("stockCounts").createIndex({ shopId: 1, locationId: 1, status: 1, postedAt: -1 }),
  ]);
}

export function createReconciliationRouter(db: Database, requireAuth: RequireAuth) {
  const router = Router();
  const movements = db.collection<Movement>("inventoryMovements");
  const skus = db.collection<Sku>("skus");
  const products = db.collection<Product>("products");
  const balances = db.collection<StockBalance>("inventoryBalances");
  const counts = db.collection<StockCount>("stockCounts");
  const users = db.collection<User>("users");
  const shops = db.collection<{ _id: Id; timeZone?: string }>("shops");

  router.get("/reconciliation", requireAuth({ anyPermission: ["adjustStock", "viewReports"] }), async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const location = await resolveLocation(db, scope, req.query.locationId);
    const skuId = optionalIdentifier(req.query.skuId, "skuId");
    const from = text(req.query.from, "from", "start date", 10, false);
    const to = text(req.query.to, "to", "end date", 10, false);
    if (from && to && from > to) invalid("date", "The end date must be on or after the start date.");
    const shop = await shops.findOne({ _id: scope.shopId }, { projection: { timeZone: 1 } });
    const zone = shop?.timeZone ?? "Asia/Kolkata";
    const fromBound = from ? dayBoundary(from, zone, false) : undefined;
    const toBound = to ? dayBoundary(to, zone, true) : undefined;

    if (skuId) {
      const sku = await skus.findOne({ _id: skuId, shopId: scope.shopId });
      if (!sku) throw new AuthError(404, "SKU_NOT_FOUND", "That SKU is not available in this shop.");
    }

    const movementFilter: Filter<Movement> = {
      shopId: scope.shopId,
      locationId: location._id,
      ...(skuId && { skuId }),
      ...((fromBound || toBound) && { createdAt: {
        ...(fromBound && { $gte: fromBound }),
        ...(toBound && { $lt: toBound }),
      } }),
    };
    const history = await movements.find(movementFilter).sort({ createdAt: 1, _id: 1 }).toArray();
    const grouped = new Map<string, Movement[]>();
    for (const movement of history) {
      const key = movement.skuId.toHexString();
      const list = grouped.get(key) ?? [];
      list.push(movement);
      grouped.set(key, list);
    }
    const skuKeys = [...grouped.keys()];
    if (skuId && !grouped.has(skuId.toHexString())) skuKeys.push(skuId.toHexString());
    const ids = skuKeys.map((key) => new mongoose.Types.ObjectId(key));

    const postedAt = { ...(fromBound && { $gte: fromBound }), ...(toBound && { $lt: toBound }) };
    const countFilter: Filter<StockCount> = {
      shopId: scope.shopId,
      locationId: location._id,
      status: "posted",
      ...(skuId && { "items.skuId": skuId }),
      ...(Object.keys(postedAt).length ? { postedAt } : {}),
    };

    const [skuDocs, balanceDocs, postedCounts] = await Promise.all([
      ids.length ? skus.find({ shopId: scope.shopId, _id: { $in: ids } }).toArray() : [],
      ids.length ? balances.find({ shopId: scope.shopId, locationId: location._id, skuId: { $in: ids } }).toArray() : [],
      counts.find(countFilter).sort({ postedAt: 1, _id: 1 }).toArray(),
    ]);
    const productIds = [...new Set(skuDocs.map(({ productId }) => productId.toHexString()))].map((key) => new mongoose.Types.ObjectId(key));
    const productDocs = productIds.length
      ? await products.find({ shopId: scope.shopId, _id: { $in: productIds } }).toArray() : [];
    const skuById = new Map(skuDocs.map((sku) => [sku._id.toHexString(), sku]));
    const productById = new Map(productDocs.map((product) => [product._id.toHexString(), product]));
    const balanceBySku = new Map(balanceDocs.map((balance) => [balance.skuId.toHexString(), balance]));

    const latestCount = new Map<string, { count: StockCount; item: CountItem }>();
    for (const count of postedCounts) {
      for (const item of count.items) {
        if (skuId && !item.skuId.equals(skuId)) continue;
        latestCount.set(item.skuId.toHexString(), { count, item });
      }
    }

    const actorIds = [...new Set(history.flatMap(({ actorUserId }) => actorUserId ? [actorUserId.toHexString()] : []))]
      .map((key) => new mongoose.Types.ObjectId(key));
    const actors = actorIds.length ? await users.find({ _id: { $in: actorIds } }).project({ fullName: 1 }).toArray() : [];
    const actorNames = new Map(actors.map((actor) => [actor._id.toHexString(), actor.fullName]));

    const entries = skuKeys.map((key) => {
      const sku = skuById.get(key);
      const product = sku ? productById.get(sku.productId.toHexString()) : undefined;
      const movementList = grouped.get(key) ?? [];
      const expectedMilli = movementList.reduce((sum, movement) =>
        sum + storedMilli(movement.quantityDeltaMilli, movement.quantityDelta), 0);
      const currentMilli = balanceMilli(balanceBySku.get(key));
      const count = latestCount.get(key);
      const countedMilli = count ? storedMilli(count.item.countedQuantityMilli) : undefined;
      return {
        skuId: key,
        skuCode: sku?.skuCode ?? count?.item.skuCode ?? "Unknown SKU",
        productName: product?.name ?? count?.item.productName ?? "Unknown product",
        ...(sku?.variantLabel && { variantLabel: sku.variantLabel }),
        locationId: location._id.toHexString(),
        locationName: location.name,
        expectedQuantity: toUnits(expectedMilli),
        currentQuantity: toUnits(currentMilli),
        variance: toUnits(currentMilli - expectedMilli),
        balanced: expectedMilli === currentMilli,
        ...(countedMilli !== undefined && {
          countedQuantity: toUnits(countedMilli),
          countVariance: toUnits(countedMilli - expectedMilli),
          countNumber: count!.count.countNumber,
          ...(count!.count.postedAt && { countedAt: count!.count.postedAt }),
        }),
        movements: history.filter((movement) => movement.skuId.toHexString() === key).slice(-50).map((movement) => ({
          _id: movement._id,
          type: movement.type ?? "movement",
          sourceType: movement.sourceType ?? movement.type ?? "movement",
          sourceRef: movement.sourceRef ?? "",
          quantityDelta: toUnits(storedMilli(movement.quantityDeltaMilli, movement.quantityDelta)),
          balanceAfter: toUnits(storedMilli(movement.balanceAfterMilli, movement.balanceAfter)),
          createdAt: movement.createdAt,
          actorName: (movement.actorUserId && actorNames.get(movement.actorUserId.toHexString())) ?? "Former user",
          ...(movement.note && { note: movement.note }),
        })),
      };
    }).sort((a, b) => a.skuCode.localeCompare(b.skuCode));

    res.json({
      location: { id: location._id, name: location.name },
      ...(from && { from }), ...(to && { to }),
      ...(from || to ? { period: { ...(from && { from }), ...(to && { to }), timeZone: zone } } : {}),
      checkedAt: dateFormatter(zone).format(new Date()),
      skus: entries,
      entries,
    });
  });

  return router;
}
