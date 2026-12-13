import { balanceMilli, toUnits } from "./inventory-units.js";
import type { StockBalance } from "./inventory-units.js";
import { dateFormatter, dayBoundary } from "./sales.js";
import { AuthError } from "./workspace-auth.js";
import type { WorkspaceScope } from "./workspace-auth.js";
import { identifier, resolveLocation } from "./workspace-data.js";
import type { Database, Id, LocationDocument } from "./workspace-data.js";
import {
  addDays,
  daysOfStockRemaining,
  suggestedReorderQuantity,
  type ProductDoc,
  type Sale,
  type SkuDoc,
} from "./ai-metrics.js";

export type ReorderAlertState = {
  _id: string;
  shopId: Id;
  locationId: Id;
  skuId: Id;
  lastTriggeredAt: Date;
  lastOnHandMilli: number;
  snoozedUntil?: Date;
};

export type ReorderAlertItem = {
  skuId: string;
  productId: string;
  skuCode: string;
  productName: string;
  variantLabel?: string;
  locationId: string;
  locationName: string;
  onHand: number;
  reorderLevel: number;
  daysOfStockRemaining: number | null;
  suggestedReorderQty: number;
  isEstimate: true;
  type: "out" | "low";
  snoozed: boolean;
  snoozedUntil?: string;
  reorderUrl: string;
  productUrl: string;
};

/**
 * Compute deduplicated, branch-specific low-stock reorder alerts with application-calculated
 * suggested reorder quantities and optional snooze filtering.
 */
export async function computeReorderAlerts(
  db: Database,
  scope: WorkspaceScope,
  requestedLocation: LocationDocument,
  options: { now?: Date; timeZone?: string; includeSnoozed?: boolean; persistState?: boolean } = {},
): Promise<ReorderAlertItem[]> {
  const location = await resolveLocation(db, scope, requestedLocation._id);
  const now = options.now ?? new Date();
  const zone = options.timeZone ?? "Asia/Kolkata";
  const today = dateFormatter(zone).format(now);
  const from30 = addDays(today, -29);
  const start30 = dayBoundary(from30, zone, false);
  const end30 = dayBoundary(today, zone, true);

  const [skus, products, balances, sold30, states] = await Promise.all([
    db.collection<SkuDoc>("skus").find({ shopId: scope.shopId, isArchived: { $ne: true } }).toArray(),
    db.collection<ProductDoc>("products").find({ shopId: scope.shopId, isArchived: { $ne: true } }).toArray(),
    db.collection<StockBalance>("inventoryBalances").find({ shopId: scope.shopId, locationId: location._id }).toArray(),
    db.collection<Sale>("sales").aggregate<{ _id: Id; quantityMilli: number }>([
      {
        $match: {
          shopId: scope.shopId,
          locationId: location._id,
          createdAt: { $gte: start30, $lt: end30 },
        },
      },
      { $unwind: "$items" },
      { $group: { _id: "$items.skuId", quantityMilli: { $sum: "$items.quantityMilli" } } },
    ]).toArray(),
    db.collection<ReorderAlertState>("reorderAlertStates")
      .find({ shopId: scope.shopId, locationId: location._id })
      .toArray(),
  ]);

  const productsById = new Map(products.map((p) => [p._id.toHexString(), p]));
  const onHandBySku = new Map(balances.map((b) => [b.skuId.toHexString(), balanceMilli(b)]));
  const soldBySku = new Map(sold30.map((s) => [s._id.toHexString(), s.quantityMilli]));
  const stateBySku = new Map(states.map((s) => [s.skuId.toHexString(), s]));

  const alertStates = db.collection<ReorderAlertState>("reorderAlertStates");
  const recoveredIds: string[] = [];
  const alerts: ReorderAlertItem[] = [];

  for (const sku of skus) {
    const product = productsById.get(sku.productId.toHexString());
    if (!product) continue;
    const skuKey = sku._id.toHexString();
    const milli = onHandBySku.get(skuKey) ?? 0;
    const onHandUnits = toUnits(milli);
    const state = stateBySku.get(skuKey);

    if (onHandUnits > sku.reorderLevel && onHandUnits > 0) {
      if (state) recoveredIds.push(state._id);
      continue;
    }

    const unitsSold30 = toUnits(soldBySku.get(skuKey) ?? 0);
    const suggestedQty = suggestedReorderQuantity(onHandUnits, sku.reorderLevel, unitsSold30, 30);
    const daysLeft = daysOfStockRemaining(onHandUnits, unitsSold30, 30);
    const snoozed = Boolean(state?.snoozedUntil && state.snoozedUntil > now);
    const stateId = `${scope.shopId.toHexString()}:${location._id.toHexString()}:${skuKey}`;

    if (options.persistState !== false && !state) {
      await alertStates.updateOne(
        { _id: stateId },
        {
          $setOnInsert: {
            shopId: scope.shopId,
            locationId: location._id,
            skuId: sku._id,
            lastTriggeredAt: now,
            lastOnHandMilli: milli,
          },
        },
        { upsert: true },
      ).catch(() => {});
    }

    if (snoozed && !options.includeSnoozed) continue;

    alerts.push({
      skuId: skuKey,
      productId: product._id.toHexString(),
      skuCode: sku.skuCode,
      productName: product.name,
      ...(sku.variantLabel && { variantLabel: sku.variantLabel }),
      locationId: location._id.toHexString(),
      locationName: location.name,
      onHand: onHandUnits,
      reorderLevel: sku.reorderLevel,
      daysOfStockRemaining: daysLeft,
      suggestedReorderQty: suggestedQty,
      isEstimate: true,
      type: onHandUnits <= 0 ? "out" : "low",
      snoozed,
      ...(snoozed && state?.snoozedUntil && { snoozedUntil: state.snoozedUntil.toISOString() }),
      reorderUrl: `/app/receipts/new?skuId=${skuKey}&locationId=${location._id.toHexString()}`,
      productUrl: `/app/products/${product._id.toHexString()}`,
    });
  }

  if (options.persistState !== false && recoveredIds.length > 0) {
    await alertStates.deleteMany({ _id: { $in: recoveredIds } }).catch(() => {});
  }

  alerts.sort((a, b) => {
    if (a.type !== b.type) return a.type === "out" ? -1 : 1;
    return a.productName.localeCompare(b.productName) || a.skuCode.localeCompare(b.skuCode);
  });

  return alerts;
}

export async function snoozeReorderAlert(
  db: Database,
  scope: WorkspaceScope,
  rawSkuId: unknown,
  rawLocationId: unknown,
  hours = 24,
) {
  const skuId = identifier(rawSkuId, "skuId");
  const location = await resolveLocation(db, scope, rawLocationId);
  const sku = await db.collection<SkuDoc>("skus").findOne({ _id: skuId, shopId: scope.shopId, isArchived: { $ne: true } });
  if (!sku) throw new AuthError(404, "SKU_NOT_FOUND", "That SKU is not available in this shop.");
  const clampedHours = Math.max(1, Math.min(168, Math.round(hours)));
  const now = new Date();
  const snoozedUntil = new Date(now.getTime() + clampedHours * 3_600_000);
  const stateId = `${scope.shopId.toHexString()}:${location._id.toHexString()}:${skuId.toHexString()}`;
  const balance = await db.collection<StockBalance>("inventoryBalances").findOne({
    shopId: scope.shopId,
    locationId: location._id,
    skuId,
  });

  await db.collection<ReorderAlertState>("reorderAlertStates").updateOne(
    { _id: stateId },
    {
      $set: {
        snoozedUntil,
        lastTriggeredAt: now,
        lastOnHandMilli: balanceMilli(balance),
      },
      $setOnInsert: {
        shopId: scope.shopId,
        locationId: location._id,
        skuId,
      },
    },
    { upsert: true },
  );

  return {
    skuId: skuId.toHexString(),
    locationId: location._id.toHexString(),
    snoozedUntil: snoozedUntil.toISOString(),
  };
}
