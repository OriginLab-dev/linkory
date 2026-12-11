import mongoose from "mongoose";
import type { ClientSession, Collection, Long } from "mongodb";
import { AuthError } from "./workspace-auth.js";
import type { Id } from "./workspace-data.js";

export type StockKey = { shopId: Id; locationId: Id; skuId: Id };
export type MilliValue = number | Long;
export type StockBalance = StockKey & { quantityMilli?: MilliValue; quantity?: number; updatedAt: Date };

export type MovementQuantities = {
  quantityDeltaMilli?: MilliValue; balanceAfterMilli?: MilliValue; damagedQuantityMilli?: MilliValue;
  quantityDelta?: number; balanceAfter?: number; countedQuantityMilli?: MilliValue;
};

type ReceiptQuantities = {
  totalQuantityMilli?: MilliValue; totalQuantity?: number; totalCostMinor?: number;
};
type LineQuantities = { quantityMilli?: MilliValue; quantity?: number; unitCostMinor?: number };

export const toUnits = (milli: number) => milli / 1000;
export const bsonMilli = (milli: number) => mongoose.mongo.Long.fromNumber(milli);
export const storedMilli = (milli?: MilliValue, oldUnits = 0) =>
  typeof milli === "number" ? milli : milli?.toNumber() ?? Math.round(oldUnits * 1000);
export const balanceMilli = (balance?: StockBalance | null) => storedMilli(balance?.quantityMilli, balance?.quantity);

// Used by read-only aggregations and the legacy-data backfill.
export function mongoMilli(milliField: string, oldField: string) {
  return { $ifNull: [milliField, { $toLong: { $round: [{ $multiply: [{ $ifNull: [oldField, 0] }, 1000] }] } }] };
}

export async function changeBalance(
  balances: Collection<StockBalance>, key: StockKey, deltaMilli: number, now: Date, session: ClientSession,
) {
  const current = await balances.findOne(key, { session });
  const before = balanceMilli(current);
  const after = before + deltaMilli;
  if (after < 0) return { ok: false as const, quantityMilli: before };
  if (!Number.isSafeInteger(after)) throw new AuthError(422, "STOCK_LIMIT", "The resulting stock quantity is too large.");
  if (!current && deltaMilli === 0) return { ok: true as const, quantityMilli: 0 };
  await balances.updateOne(key, {
    $set: { quantityMilli: bsonMilli(after), updatedAt: now }, $unset: { quantity: "" },
  }, { session, upsert: true });
  return { ok: true as const, quantityMilli: after };
}

export function movementQuantities<T extends MovementQuantities>(movement: T) {
  const { quantityDeltaMilli, balanceAfterMilli, damagedQuantityMilli, countedQuantityMilli, quantityDelta, balanceAfter, ...rest } = movement;
  return {
    ...rest,
    quantityDelta: toUnits(storedMilli(quantityDeltaMilli, quantityDelta)),
    balanceAfter: toUnits(storedMilli(balanceAfterMilli, balanceAfter)),
    ...(damagedQuantityMilli !== undefined && { damagedQuantity: toUnits(storedMilli(damagedQuantityMilli)) }),
    ...(countedQuantityMilli !== undefined && { countedQuantity: toUnits(storedMilli(countedQuantityMilli)) }),
  };
}

export function receiptQuantities<T extends ReceiptQuantities & { items: LineQuantities[] }>(receipt: T, seeCosts: boolean) {
  const { totalQuantityMilli, totalQuantity, totalCostMinor, items, ...rest } = receipt;
  return {
    ...rest, totalQuantity: toUnits(storedMilli(totalQuantityMilli, totalQuantity)),
    ...(seeCosts && totalCostMinor !== undefined && { totalCostMinor }),
    items: items.map(({ quantityMilli, quantity, unitCostMinor, ...item }) => ({
      ...item, quantity: toUnits(storedMilli(quantityMilli, quantity)),
      ...(seeCosts && unitCostMinor !== undefined && { unitCostMinor }),
    })),
  };
}
