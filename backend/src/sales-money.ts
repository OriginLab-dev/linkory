import { invalid, quantity } from "./workspace-data.js";

export function minorAmount(value: unknown, field: string, fallback = 0): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    invalid(field, "Enter a non-negative amount in minor currency units.");
  }
  return value;
}

export function milliQuantity(value: unknown, field = "quantity"): number {
  return Math.round(quantity(value, field) * 1000);
}

// Calculate non-negative ratios with half-up rounding and exact intermediates.
export function roundMinor(amount: number, numerator: number, denominator: number): number {
  const product = BigInt(amount) * BigInt(numerator);
  const divisor = BigInt(denominator);
  const result = Number((product * 2n + divisor) / (2n * divisor));
  if (!Number.isSafeInteger(result)) invalid("items", "The amount is too large to record safely.");
  return result;
}

export function sumMinor(values: number[]): number {
  const result = values.reduce((total, value) => total + value, 0);
  if (!Number.isSafeInteger(result)) invalid("items", "The amount is too large to record safely.");
  return result;
}
