import "dotenv/config";
import mongoose from "mongoose";
import { mongoMilli } from "./inventory-units.js";
import type { Database } from "./workspace-data.js";

export async function backfillInventoryUnits(db: Database, apply: boolean) {
  const plans = [
    {
      collection: "inventoryBalances",
      filter: { quantity: { $exists: true } },
      update: [
        { $set: { quantityMilli: mongoMilli("$quantityMilli", "$quantity") } },
        { $unset: "quantity" },
      ],
    },
    {
      collection: "inventoryMovements",
      filter: { $or: [{ quantityDelta: { $exists: true } }, { balanceAfter: { $exists: true } }] },
      update: [
        { $set: {
          quantityDeltaMilli: mongoMilli("$quantityDeltaMilli", "$quantityDelta"),
          balanceAfterMilli: mongoMilli("$balanceAfterMilli", "$balanceAfter"),
        } },
        { $unset: ["quantityDelta", "balanceAfter"] },
      ],
    },
    {
      collection: "stockReceipts",
      filter: { $or: [{ totalQuantity: { $exists: true } }, { "items.quantity": { $exists: true } }] },
      update: [
        { $set: {
          items: { $map: {
            input: "$items", as: "line",
            in: { $mergeObjects: ["$$line", { quantityMilli: mongoMilli("$$line.quantityMilli", "$$line.quantity") }] },
          } },
        } },
        { $set: { totalQuantityMilli: { $sum: "$items.quantityMilli" } } },
        { $unset: ["totalQuantity", "items.quantity"] },
      ],
    },
  ];
  const results: Record<string, number> = {};
  for (const { collection, filter, update } of plans) {
    const docs = db.collection(collection);
    results[collection] = apply ? (await docs.updateMany(filter, update)).modifiedCount : await docs.countDocuments(filter);
  }
  return results;
}

if (import.meta.main) {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("Set MONGODB_URI for the inventory migration.");
  const apply = process.argv.includes("--apply");
  await mongoose.connect(uri, { family: 4, serverSelectionTimeoutMS: 10_000 });
  try {
    console.log(JSON.stringify({ mode: apply ? "apply" : "preview", collections: await backfillInventoryUnits(mongoose.connection.db!, apply) }));
  } finally {
    await mongoose.disconnect();
  }
}
