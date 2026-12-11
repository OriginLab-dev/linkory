import mongoose from "mongoose";
import type { Connection, Types } from "mongoose";
import { AuthError } from "./workspace-auth.js";
import type { WorkspaceScope } from "./workspace-auth.js";

export type Database = NonNullable<Connection["db"]>;
export type Id = Types.ObjectId;
export type LocationDocument = { _id: Id; shopId: Id; name: string; isMain: boolean };

export function invalid(field: string, message: string): never {
  throw new AuthError(422, field, message);
}

export function record(value: unknown, label = "request"): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    invalid("body", `Enter a valid ${label}.`);
  }
  return value as Record<string, unknown>;
}

export function text(value: unknown, field: string, label: string, max: number, required = true): string {
  if (value === undefined && !required) return "";
  if (typeof value !== "string" || value.length > max || (required && !value.trim())) {
    invalid(field, `Enter a valid ${label} (up to ${max} characters).`);
  }
  return value.trim();
}

export function identifier(value: unknown, field: string): Id {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    invalid(field, "Choose a valid item.");
  }
  return new mongoose.Types.ObjectId(value);
}

export function optionalIdentifier(value: unknown, field: string): Id | undefined {
  return value === undefined || value === "" ? undefined : identifier(value, field);
}

export function quantity(value: unknown, field: string, allowZero = false): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || parsed > 1_000_000_000 || (allowZero ? parsed < 0 : parsed <= 0)) {
    invalid(field, allowZero ? "Enter a quantity of zero or more." : "Enter a quantity greater than zero.");
  }
  if (Math.round(parsed * 1000) / 1000 !== parsed) invalid(field, "Use up to three decimal places for quantities.");
  return parsed;
}

export function priceMinor(value: unknown, field: string, optional = false): number | undefined {
  if (optional && (value === undefined || value === "")) return undefined;
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000_000) {
    invalid(field, "Enter a valid non-negative price.");
  }
  return Math.round(parsed * 100);
}

export function attributes(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  const source = record(value, "attributes");
  const result: Record<string, string> = Object.create(null);
  for (const [key, raw] of Object.entries(source)) {
    const name = key.trim();
    if (!/^[\p{L}\p{N}_ -]{1,40}$/u.test(name) || typeof raw !== "string" || raw.length > 200) {
      invalid("attributes", "Use attribute names up to 40 characters and values up to 200 characters.");
    }
    if (raw.trim()) result[name] = raw.trim();
  }
  if (Object.keys(result).length > 30) invalid("attributes", "Use no more than 30 product attributes.");
  return result;
}

export function searchPattern(value: string): RegExp {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

export function isDuplicateKey(error: unknown): boolean {
  return error instanceof mongoose.mongo.MongoServerError && error.code === 11000;
}

export async function resolveLocation(
  db: Database,
  scope: WorkspaceScope,
  requested: unknown,
): Promise<LocationDocument> {
  const locations = db.collection<LocationDocument>("locations");
  if (requested !== undefined && requested !== "") {
    const locationId = requested instanceof mongoose.Types.ObjectId
      ? requested
      : identifier(requested, "locationId");
    const location = await locations.findOne({ _id: locationId, shopId: scope.shopId });
    if (!location) throw new AuthError(404, "LOCATION_NOT_FOUND", "That location is not available in this shop.");
    if (scope.role === "worker" && !scope.assignedLocationIds.some((id) => id.equals(locationId))) {
      throw new AuthError(403, "LOCATION_FORBIDDEN", "You don't have access to that location.");
    }
    return location;
  }

  const firstAssignedLocation = scope.assignedLocationIds[0];
  if (scope.role === "worker" && scope.assignedLocationIds.length === 1 && firstAssignedLocation) {
    const location = await locations.findOne({ _id: firstAssignedLocation, shopId: scope.shopId });
    if (location) return location;
  }

  const main = await locations.findOne({ shopId: scope.shopId, isMain: true });
  if (main && (scope.role === "owner" || scope.assignedLocationIds.some((id) => id.equals(main._id)))) {
    return main;
  }

  if (scope.role === "worker" && scope.assignedLocationIds.length > 0) {
    const assigned = await locations.findOne({
      shopId: scope.shopId,
      _id: { $in: scope.assignedLocationIds },
    });
    if (assigned) return assigned;
  }

  if (main) throw new AuthError(403, "LOCATION_FORBIDDEN", "You don't have access to the main location.");
  throw new AuthError(409, "LOCATION_NOT_CONFIGURED", "This shop does not have an active stock location.");
}

export function costAllowed(scope: WorkspaceScope): boolean {
  return scope.role === "owner" || scope.permissions.viewCosts === true;
}

export function movementVisibility(scope: WorkspaceScope) {
  if (scope.role === "owner") return {};
  return { $or: [
    { type: { $in: ["opening_stock", "adjustment"] } },
    ...(scope.permissions.receiveStock || scope.permissions.adjustStock ? [{ type: { $in: ["transfer_out", "transfer_in"] } }] : []),
    ...(scope.permissions.receiveStock ? [{ type: "receipt" }] : []),
    ...(scope.permissions.pos ? [{ type: { $in: ["sale", "return", "damaged_return"] }, saleCashierUserId: scope.userId }] : []),
  ] };
}
