import mongoose from "mongoose";
import { invalid } from "./workspace-data.js";

type Key = [field: string, direction: 1 | -1, type: "string" | "date" | "id"];
export type Order = readonly Key[];
export const newest: Order = [["createdAt", -1, "date"], ["_id", -1, "id"]];
export const named: Order = [["name", 1, "string"], ["_id", 1, "id"]];
export const received: Order = [["receivedAt", -1, "date"], ...newest];

export function pageSize(value: unknown, max: number) {
  if (value === undefined) return max;
  if (typeof value !== "string" || !/^\d{1,3}$/.test(value) || Number(value) < 1 || Number(value) > max) {
    invalid("pageSize", `Choose a page size from 1 to ${max}.`);
  }
  return Number(value);
}

export function pageOrder(order: Order) {
  return Object.fromEntries(order.map(([field, direction]) => [field, direction]));
}

export function pageKeys(cursor: unknown, order: Order) {
  if (cursor === undefined) return undefined;
  if (typeof cursor !== "string" || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    invalid("cursor", "Choose a valid page.");
  }
  let keys: unknown;
  try { keys = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); }
  catch { invalid("cursor", "Choose a valid page."); }
  if (!Array.isArray(keys) || keys.length !== order.length) invalid("cursor", "Choose a valid page.");
  return order.map(([, , type], index) => {
    const value: unknown = keys[index];
    if (typeof value !== "string") invalid("cursor", "Choose a valid page.");
    if (type === "string") return value;
    if (type === "id" && /^[a-f0-9]{24}$/.test(value)) return new mongoose.Types.ObjectId(value);
    if (type === "date" && Number.isFinite(Date.parse(value))) return new Date(value);
    return invalid("cursor", "Choose a valid page.");
  });
}

export function pageFilter<T extends object>(filter: T, cursor: unknown, order: Order) {
  const keys = pageKeys(cursor, order);
  if (!keys) return filter;
  return {
    $and: [filter, {
      $or: order.map(([field, direction], index) => ({
        ...Object.fromEntries(order.slice(0, index).map(([previous], position) => [previous, keys[position]])),
        [field]: { [direction === 1 ? "$gt" : "$lt"]: keys[index] },
      })),
    }],
  };
}

export function takePage<T extends object>(rows: T[], limit: number, order: Order) {
  const data = rows.slice(0, limit);
  const last = data.at(-1);
  const hasMore = rows.length > limit;
  const nextCursor = hasMore && last ? Buffer.from(JSON.stringify(order.map(([field]) =>
    field.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], last),
  ))).toString("base64url") : undefined;
  return { data, limit, hasMore, nextCursor };
}
