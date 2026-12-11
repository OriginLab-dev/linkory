import { mongoMilli, storedMilli } from "./inventory-units.js";
import { Router } from "express";
import type { RequireAuth, WorkspaceScope } from "./workspace-auth.js";
import { AuthError } from "./workspace-auth.js";
import { resolveLocation, searchPattern, text } from "./workspace-data.js";
import type { Database, Id } from "./workspace-data.js";

const groupLimit = 8;
const alertLimit = 100;

type SearchMatch = { id: Id; title: string; subtitle?: string };
type CatalogMatch = { _id: Id; name: string; category?: string; matchedSku?: { skuCode: string; variantLabel?: string } };
type StockAlert = {
  skuId: Id; productId: Id; skuCode: string; productName: string; variantLabel?: string;
  quantity: number; reorderLevel: number; type: "out" | "low";
};
type TransferAlert = {
  type: "transfer_awaiting_receipt"; transferId: Id; transferRef: string;
  sourceLocation: string; destinationLocation: string; quantity: number;
  sourceLocationName: string; destinationLocationName: string; units: number;
  dispatchedAt?: Date; daysInTransit: number;
};
type Transfer = {
  _id: Id; transferNumber?: string; sourceLocationName: string; destinationLocationName: string;
  status: "draft" | "dispatched" | "received"; createdAt: Date; dispatchedAt?: Date;
  items: { quantityMilli?: number; quantity?: number }[];
};

export function createWorkspaceHeaderRouter(db: Database, requireAuth: RequireAuth) {
  const router = Router();

  router.get("/search", requireAuth({ anyPermission: ["pos", "receiveStock", "adjustStock"] }), async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const q = text(req.query.q, "q", "search", 120, false);
    const location = req.query.locationId === undefined || req.query.locationId === ""
      ? undefined : await resolveLocation(db, scope, req.query.locationId);
    if (!q) {
      res.json({ products: [], sales: [], receipts: [], suppliers: [] });
      return;
    }

    const pattern = searchPattern(q);
    const active = { shopId: scope.shopId, isArchived: false };
    const locationFilter = location ? { locationId: location._id } :
      scope.role === "worker" ? { locationId: { $in: scope.assignedLocationIds } } : {};
    const [products, sales, receipts, suppliers] = await Promise.all([
      db.collection("products").aggregate<CatalogMatch>([
        { $match: active },
        { $lookup: {
          from: "skus", localField: "_id", foreignField: "productId",
          pipeline: [
            { $match: { ...active, $or: [{ skuCode: pattern }, { barcode: pattern }, { variantLabel: pattern }] } },
            { $sort: { skuCode: 1, _id: 1 } },
            { $limit: 1 },
            { $project: { _id: 0, skuCode: 1, variantLabel: 1 } },
          ],
          as: "matched",
        } },
        { $match: { $or: [{ name: pattern }, { "matched.0": { $exists: true } }] } },
        { $sort: { name: 1, _id: 1 } },
        { $limit: groupLimit },
        { $project: { name: 1, category: 1, matchedSku: { $first: "$matched" } } },
      ]).toArray(),
      scope.permissions.pos ? db.collection<{ _id: Id; invoiceNumber: string; locationName?: string }>("sales").find({
        shopId: scope.shopId, ...locationFilter,
        ...(scope.role === "worker" && { cashierUserId: scope.userId }),
        $or: [{ invoiceNumber: pattern }, { "items.productName": pattern }, { "items.skuCode": pattern }],
      }).project<{ _id: Id; invoiceNumber: string; locationName?: string }>({ invoiceNumber: 1, locationName: 1 })
        .sort({ createdAt: -1, _id: -1 }).limit(groupLimit).toArray() : [],
      scope.permissions.receiveStock ? db.collection<{ _id: Id; receiptNumber: string; supplierName?: string }>("stockReceipts").find({
        shopId: scope.shopId, ...locationFilter,
        $or: [{ receiptNumber: pattern }, { supplierName: pattern }, { supplierReference: pattern }, { "items.productName": pattern }, { "items.skuCode": pattern }],
      }).project<{ _id: Id; receiptNumber: string; supplierName?: string }>({ receiptNumber: 1, supplierName: 1 })
        .sort({ receivedAt: -1, _id: -1 }).limit(groupLimit).toArray() : [],
      scope.permissions.receiveStock ? db.collection<{ _id: Id; name: string; category?: string }>("suppliers").find({
        ...active, $or: [{ name: pattern }, { contactName: pattern }],
      }).project<{ _id: Id; name: string; category?: string }>({ name: 1, category: 1 })
        .sort({ name: 1, _id: 1 }).limit(groupLimit).toArray() : [],
    ]);

    res.json({
      products: products.map(({ _id, name, category, matchedSku }): SearchMatch => ({
        id: _id, title: name,
        subtitle: matchedSku ? [matchedSku.skuCode, matchedSku.variantLabel].filter(Boolean).join(" · ") : category ?? "",
      })),
      sales: sales.map(({ _id, invoiceNumber, locationName }): SearchMatch => ({ id: _id, title: invoiceNumber, subtitle: locationName ?? "" })),
      receipts: receipts.map(({ _id, receiptNumber, supplierName }): SearchMatch => ({ id: _id, title: receiptNumber, subtitle: supplierName ?? "" })),
      suppliers: suppliers.map(({ _id, name, category }): SearchMatch => ({ id: _id, title: name, subtitle: category ?? "" })),
    });
  });

  router.get("/notifications", requireAuth(), async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    if (scope.role === "worker" && !scope.assignedLocationIds.length && (req.query.locationId === undefined || req.query.locationId === "")) {
      res.json({ count: 0, lowCount: 0, outCount: 0, transferCount: 0, alerts: [], limit: alertLimit, hasMore: false, location: null });
      return;
    }
    const location = await resolveLocation(db, scope, req.query.locationId);
    const active = { shopId: scope.shopId, isArchived: false };
    const summary = req.query.summary === "true";
    const includeTransfers = req.query.includeTransfers === "true" &&
      (scope.role === "owner" || scope.permissions.receiveStock === true || scope.permissions.adjustStock === true);
    const [data] = await db.collection("skus").aggregate<{
      count: { value: number }[]; low?: { value: number }[]; out?: { value: number }[]; alerts?: StockAlert[];
    }>([
      { $match: active },
      { $lookup: {
        from: "inventoryBalances", localField: "_id", foreignField: "skuId",
        pipeline: [{ $match: { shopId: scope.shopId, locationId: location._id } }, { $project: { _id: 0, quantityMilli: mongoMilli("$quantityMilli", "$quantity") } }],
        as: "balances",
      } },
      { $set: { quantity: { $divide: [{ $ifNull: [{ $first: "$balances.quantityMilli" }, 0] }, 1000] } } },
      { $match: { $expr: { $or: [{ $lte: ["$quantity", 0] }, { $lte: ["$quantity", "$reorderLevel"] }] } } },
      { $lookup: {
        from: "products", localField: "productId", foreignField: "_id",
        pipeline: [{ $match: active }, { $project: { _id: 0, name: 1 } }], as: "product",
      } },
      { $unwind: "$product" },
      { $facet: {
        count: [{ $count: "value" }],
        low: [{ $match: { quantity: { $gt: 0 } } }, { $count: "value" }],
        out: [{ $match: { quantity: { $lte: 0 } } }, { $count: "value" }],
        ...(summary ? {} : { alerts: [
          { $set: { type: { $cond: [{ $lte: ["$quantity", 0] }, "out", "low"] } } },
          { $sort: { type: -1, "product.name": 1, skuCode: 1, _id: 1 } },
          { $limit: alertLimit },
          { $project: {
            _id: 0, skuId: "$_id", productId: 1, skuCode: 1, variantLabel: 1, quantity: 1, reorderLevel: 1,
            productName: "$product.name", type: 1,
          } },
        ] }),
      } },
    ]).toArray();

    const stockCount = data?.count[0]?.value ?? 0;
    const lowCount = data?.low?.[0]?.value ?? 0;
    const outCount = data?.out?.[0]?.value ?? 0;
    let transferCount = 0;
    let transferAlerts: TransferAlert[] = [];
    if (includeTransfers) {
      const transfers = db.collection<Transfer>("stockTransfers");
      const filter = { shopId: scope.shopId, destinationLocationId: location._id, status: "dispatched" as const };
      const [count, rows] = await Promise.all([
        transfers.countDocuments(filter),
        summary ? [] : transfers.find(filter).sort({ dispatchedAt: 1, _id: 1 }).limit(alertLimit).toArray(),
      ]);
      transferCount = count;
      transferAlerts = rows.map((transfer) => {
        const units = transfer.items.reduce((sum, item) => sum + storedMilli(item.quantityMilli, item.quantity), 0) / 1000;
        return {
          type: "transfer_awaiting_receipt",
          transferId: transfer._id,
          transferRef: transfer.transferNumber ?? "TRF-" + transfer._id.toHexString().slice(-6).toUpperCase(),
          sourceLocation: transfer.sourceLocationName,
          destinationLocation: transfer.destinationLocationName,
          quantity: units,
          sourceLocationName: transfer.sourceLocationName,
          destinationLocationName: transfer.destinationLocationName,
          units,
          ...(transfer.dispatchedAt && { dispatchedAt: transfer.dispatchedAt }),
          daysInTransit: Math.max(0, Math.floor((Date.now() - (transfer.dispatchedAt ?? transfer.createdAt).getTime()) / 86_400_000)),
        };
      });
    }

    const alerts = [...(data?.alerts ?? []), ...transferAlerts].slice(0, alertLimit);
    const count = stockCount + transferCount;
    res.json({
      count, lowCount, outCount, transferCount, alerts,
      limit: alertLimit, hasMore: count > alertLimit,
      location: { id: location._id, name: location.name },
    });
  });

  router.get("/profile", requireAuth(), async (_req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const [user, shop, membership] = await Promise.all([
      db.collection("users").findOne({ _id: scope.userId }, { projection: { fullName: 1, ...(scope.role === "owner" && { email: 1 }) } }),
      db.collection("shops").findOne({ _id: scope.shopId }, { projection: { displayName: 1 } }),
      scope.role === "worker" ? db.collection("memberships").findOne(
        { _id: scope.membershipId, shopId: scope.shopId, userId: scope.userId, isActive: true },
        { projection: { workerId: 1 } },
      ) : undefined,
    ]);
    if (!user || !shop || (scope.role === "worker" && !membership)) throw new AuthError(401, "SESSION_REQUIRED", "Please sign in again.");
    res.json({
      fullName: user.fullName, shopName: shop.displayName, role: scope.role,
      ...(scope.role === "owner" ? { email: user.email } : { workerId: membership?.workerId }),
    });
  });

  return router;
}
