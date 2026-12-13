import { newest, pageFilter, pageOrder, pageSize, takePage } from "./workspace-pagination.js";
import { balanceMilli, bsonMilli, changeBalance, toUnits } from "./inventory-units.js";
import type { MovementQuantities, StockBalance } from "./inventory-units.js";
import { createHash } from "node:crypto";
import { Router } from "express";
import mongoose from "mongoose";
import { recordActivity } from "./workspace-activity.js";
import type { ClientSession, Filter } from "mongodb";
import { AuthError } from "./workspace-auth.js";
import type { RequireAuth, WorkspaceScope } from "./workspace-auth.js";
import { costAllowed, identifier, invalid, isDuplicateKey, optionalIdentifier, record, resolveLocation, searchPattern, text } from "./workspace-data.js";
import type { Database, Id, LocationDocument } from "./workspace-data.js";
import { milliQuantity, minorAmount, roundMinor, sumMinor } from "./sales-money.js";

type TaxMode = "inclusive" | "exclusive";
type Payment = "cash" | "card" | "upi";
type Condition = "sellable" | "damaged";
type Shop = { _id: Id; businessName: string; displayName: string; address?: string; gstin?: string; currency?: string; timeZone?: string; taxRateBps?: number; taxMode?: TaxMode; receiptFooter?: string };
type Sku = { _id: Id; shopId: Id; productId: Id; skuCode: string; variantLabel?: string; sellingPriceMinor: number; costPriceMinor?: number; taxRateBps?: number; hsn?: string; isArchived: boolean };
type Product = { _id: Id; shopId: Id; name: string; unit: string; isArchived: boolean };
type CartItem = { skuId: Id; quantityMilli: number; discountMinor: number };
type Cart = { locationId: Id; items: CartItem[]; discountMinor: number };
type StockIssue = { skuId: Id; skuCode?: string; productName?: string; requested: number; available: number; reason: "short" | "unavailable" };
type InvoiceItem = {
  skuId: Id; productId: Id; productName: string; skuCode: string; variantLabel?: string; unit: string;
  unitPriceMinor: number; costPriceMinor?: number; quantityMilli: number; subtotalMinor: number;
  discountMinor: number; taxMinor: number; lineTotalMinor: number; taxRateBps?: number; hsn?: string;
};
type Totals = { subtotalMinor: number; discountMinor: number; taxMinor: number; totalMinor: number; taxMode: TaxMode; taxRateBps: number; taxByRate?: { taxRateBps: number; taxMinor: number }[] };
type Business = { businessName: string; displayName: string; address: string; gstin: string; currency: string; timeZone: string; receiptFooter: string };
type Sale = Totals & {
  _id: Id; shopId: Id; locationId: Id; locationName: string; requestId: string; fingerprint: string;
  invoiceNumber: string; business: Business; cashierUserId: Id; cashierName: string; paymentMethod: Payment;
  customerName: string; note: string; items: InvoiceItem[]; createdAt: Date;
  returnStatus: "none" | "partial" | "full"; returned: { skuId: Id; quantityMilli: number }[]; refundedMinor: number;
};
type ReturnItem = { skuId: Id; quantityMilli: number; condition: Condition; reason: string; refundMinor: number; taxMinor: number };
type SaleReturn = {
  _id: Id; shopId: Id; saleId: Id; invoiceNumber: string; requestId: string; fingerprint: string;
  actorUserId: Id; actorName: string; items: ReturnItem[]; refundTotalMinor: number; createdAt: Date;
};
type HeldCart = Cart & { _id: Id; shopId: Id; cashierUserId: Id; label: string; note: string; createdAt: Date };
type Movement = {
  shopId: Id; locationId: Id; skuId: Id; productId: Id;
  type: "sale" | "return" | "damaged_return"; sourceType: "sale" | "return"; sourceId: Id; sourceRef: string;
  saleId: Id; saleCashierUserId: Id; actorUserId: Id; note?: string; createdAt: Date;
} & MovementQuantities;

const payments = ["cash", "card", "upi"];
const returnStatuses = ["none", "partial", "full"];
const basis = 10_000;

export async function initializeSalesIndexes(db: Database) {
  await Promise.all([
    db.collection("sales").createIndexes([
      { key: { shopId: 1, requestId: 1 }, unique: true },
      { key: { shopId: 1, invoiceNumber: 1 }, unique: true },
      { key: { shopId: 1, createdAt: -1 } },
      { key: { shopId: 1, locationId: 1, createdAt: -1 } },
      { key: { shopId: 1, cashierUserId: 1, locationId: 1, createdAt: -1 } },
    ]),
    db.collection("saleReturns").createIndexes([
      { key: { shopId: 1, requestId: 1 }, unique: true },
      { key: { shopId: 1, saleId: 1, createdAt: 1 } },
      { key: { shopId: 1, createdAt: -1 } },
    ]),
    db.collection("heldCarts").createIndex({ shopId: 1, locationId: 1, cashierUserId: 1, createdAt: -1 }),
  ]);
}

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function requestKey(value: unknown) {
  const key = text(value, "requestId", "request ID", 80);
  if (!/^[a-zA-Z0-9_-]{16,80}$/.test(key)) invalid("requestId", "Use a valid checkout or return request ID.");
  return key;
}

function cartFrom(body: Record<string, unknown>, scope: WorkspaceScope, location: LocationDocument): Cart {
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 100) {
    invalid("items", "Add between one and 100 items to the sale.");
  }
  const items = body.items.map((raw) => {
    const item = record(raw, "cart item");
    return { skuId: identifier(item.skuId, "skuId"), quantityMilli: milliQuantity(item.quantity), discountMinor: minorAmount(item.discountMinor, "discountMinor") };
  }).sort((a, b) => a.skuId.toString().localeCompare(b.skuId.toString()));
  if (new Set(items.map(({ skuId }) => skuId.toString())).size !== items.length) invalid("items", "Combine quantities for the same SKU.");
  const discountMinor = minorAmount(body.discountMinor, "discountMinor");
  if (items.some((item) => item.discountMinor > 0)) {
    if (discountMinor) invalid("discountMinor", "Use item discounts or a cart discount for this sale.");
  }
  if (scope.role !== "owner" && (discountMinor || items.some((item) => item.discountMinor > 0))) {
    throw new AuthError(403, "DISCOUNT_FORBIDDEN", "Only a shop owner can apply discounts.");
  }
  return { locationId: location._id, items, discountMinor };
}

function businessFrom(shop: Shop): Business {
  return {
    businessName: shop.businessName, displayName: shop.displayName, address: shop.address ?? "",
    gstin: shop.gstin ?? "", currency: shop.currency ?? "INR", timeZone: shop.timeZone ?? "Asia/Kolkata",
    receiptFooter: shop.receiptFooter ?? "",
  };
}

function saleVisibility(scope: WorkspaceScope): Filter<Sale> {
  return scope.role === "owner" ? { shopId: scope.shopId } : {
    shopId: scope.shopId, cashierUserId: scope.userId, locationId: { $in: scope.assignedLocationIds },
  };
}

function publicItem(item: InvoiceItem, seeCosts: boolean) {
  const { costPriceMinor, ...visible } = item;
  return { ...visible, quantity: item.quantityMilli / 1000, ...(seeCosts && costPriceMinor !== undefined && { costPriceMinor }) };
}

function invoice(sale: Sale, scope: WorkspaceScope, returns: SaleReturn[] = []) {
  const { requestId: _requestId, fingerprint: _fingerprint, shopId: _shopId, items, returned, ...visible } = sale;
  const returnedBySku = new Map(returned.map(({ skuId, quantityMilli }) => [skuId.toString(), quantityMilli]));
  return {
    ...visible,
    items: items.map((item) => ({
      ...publicItem(item, costAllowed(scope)),
      returnedQuantity: (returnedBySku.get(item.skuId.toString()) ?? 0) / 1000,
      remainingQuantity: (item.quantityMilli - (returnedBySku.get(item.skuId.toString()) ?? 0)) / 1000,
    })),
    returns: returns.map(({ requestId: _idempotency, fingerprint: _digest, shopId: _returnShop, items, ...entry }) => ({
      ...entry, items: items.map((item) => ({ ...item, quantity: item.quantityMilli / 1000 })),
    })),
  };
}

export function dateFormatter(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, calendar: "iso8601", year: "numeric", month: "2-digit", day: "2-digit" });
}

export function dayBoundary(value: string, timeZone: string, nextDay: boolean) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid("date", "Enter a valid date.");
  const day = new Date(value + "T00:00:00.000Z");
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value) invalid("date", "Enter a valid date.");
  if (nextDay) day.setUTCDate(day.getUTCDate() + 1);
  const target = day.toISOString().slice(0, 10);
  const format = dateFormatter(timeZone);
  let low = day.getTime() - 86_400_000;
  let high = day.getTime() + 86_400_000;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (format.format(middle) < target) low = middle + 1;
    else high = middle;
  }
  return new Date(low);
}

function csvField(value: string | number | undefined) {
  const text = value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function createSalesRouter(db: Database, requireAuth: RequireAuth) {
  const router = Router();
  const shops = db.collection<Shop>("shops");
  const skus = db.collection<Sku>("skus");
  const products = db.collection<Product>("products");
  const balances = db.collection<StockBalance>("inventoryBalances");
  const movements = db.collection<Movement>("inventoryMovements");
  const users = db.collection<{ _id: Id; fullName: string }>("users");
  const sales = db.collection<Sale>("sales");
  const returns = db.collection<SaleReturn>("saleReturns");
  const held = db.collection<HeldCart>("heldCarts");
  const counters = db.collection<{ _id: string; value: number }>("shopCounters");
  const canSell = requireAuth({ permissions: ["pos"] });
  const canReturn = requireAuth({ permissions: ["pos", "returns"] });

  async function actorName(scope: WorkspaceScope, session?: ClientSession) {
    const actor = await users.findOne({ _id: scope.userId }, { ...(session && { session }), projection: { fullName: 1 } });
    return actor?.fullName ?? "Former user";
  }

  async function getShop(scope: WorkspaceScope, session?: ClientSession) {
    const shop = await shops.findOne({ _id: scope.shopId }, session ? { session } : {});
    if (!shop) throw new AuthError(404, "SHOP_NOT_FOUND", "This shop could not be loaded.");
    return shop;
  }

  async function cartStock(scope: WorkspaceScope, cart: Cart, session?: ClientSession) {
    const options = session ? { session } : {};
    const ids = cart.items.map(({ skuId }) => skuId);
    const skuRows = await skus.find({ shopId: scope.shopId, _id: { $in: ids } }, options).toArray();
    const productRows = await products.find({ shopId: scope.shopId, _id: { $in: skuRows.map(({ productId }) => productId) } }, options).toArray();
    const stockRows = await balances.find({ shopId: scope.shopId, locationId: cart.locationId, skuId: { $in: ids } }, options).toArray();
    const skuById = new Map(skuRows.map((row) => [row._id.toString(), row]));
    const productById = new Map(productRows.map((row) => [row._id.toString(), row]));
    const stockById = new Map(stockRows.map((row) => [row.skuId.toString(), balanceMilli(row)]));
    const issues: StockIssue[] = [];
    const lines = cart.items.map((item) => {
      const sku = skuById.get(item.skuId.toString());
      const product = sku ? productById.get(sku.productId.toString()) : undefined;
      const active = Boolean(sku && product && !sku.isArchived && !product.isArchived);
      const availableMilli = active ? stockById.get(item.skuId.toString()) ?? 0 : 0;
      if (!active || availableMilli < item.quantityMilli) {
        issues.push({
          skuId: item.skuId, ...(sku && { skuCode: sku.skuCode }), ...(product && { productName: product.name }),
          requested: toUnits(item.quantityMilli), available: toUnits(availableMilli), reason: active ? "short" : "unavailable",
        });
      }
      return { item, sku, product, available: toUnits(availableMilli) };
    });
    return { lines, issues };
  }

  function stockChanged(issues: StockIssue[]): never {
    throw new AuthError(409, "STOCK_CHANGED", "Stock changed. Review the affected items before completing the sale.", { items: issues });
  }

  async function calculate(scope: WorkspaceScope, cart: Cart, session?: ClientSession) {
    const shop = await getShop(scope, session);
    const { lines, issues } = await cartStock(scope, cart, session);
    if (issues.length) stockChanged(issues);
    const taxMode = shop.taxMode === "inclusive" ? "inclusive" : "exclusive";
    const shopRate = shop.taxRateBps ?? 0;
    const taxByRate = new Map<number, number>();
    const subtotalMinor = sumMinor(lines.map(({ item, sku }) => roundMinor(sku!.sellingPriceMinor, item.quantityMilli, 1000)));
    if (cart.discountMinor > subtotalMinor) invalid("discountMinor", "The cart discount cannot exceed the subtotal.");
    let cumulative = 0;
    let allocated = 0;
    const items: InvoiceItem[] = lines.map(({ item, sku, product }) => {
      const lineSubtotal = roundMinor(sku!.sellingPriceMinor, item.quantityMilli, 1000);
      cumulative += lineSubtotal;
      const nextAllocated = cart.discountMinor ? roundMinor(cart.discountMinor, cumulative, subtotalMinor) : 0;
      const discountMinor = item.discountMinor + nextAllocated - allocated;
      allocated = nextAllocated;
      if (discountMinor > lineSubtotal) invalid("discountMinor", "An item discount cannot exceed that item's subtotal.");
      const net = lineSubtotal - discountMinor;
      const taxRateBps = sku!.taxRateBps ?? shopRate;
      const taxMinor = roundMinor(net, taxRateBps, taxMode === "inclusive" ? basis + taxRateBps : basis);
      taxByRate.set(taxRateBps, sumMinor([taxByRate.get(taxRateBps) ?? 0, taxMinor]));
      return {
        skuId: item.skuId, productId: sku!.productId, productName: product!.name, skuCode: sku!.skuCode,
        ...(sku!.variantLabel && { variantLabel: sku!.variantLabel }), unit: product!.unit,
        unitPriceMinor: sku!.sellingPriceMinor, ...(sku!.costPriceMinor !== undefined && { costPriceMinor: sku!.costPriceMinor }),
        quantityMilli: item.quantityMilli, subtotalMinor: lineSubtotal, discountMinor, taxMinor, taxRateBps,
        ...(sku!.hsn && { hsn: sku!.hsn }),
        lineTotalMinor: sumMinor([net, taxMode === "exclusive" ? taxMinor : 0]),
      };
    });
    const totals: Totals = {
      subtotalMinor, discountMinor: sumMinor(items.map((item) => item.discountMinor)),
      taxMinor: sumMinor(items.map((item) => item.taxMinor)), totalMinor: sumMinor(items.map((item) => item.lineTotalMinor)),
      taxRateBps: taxByRate.size === 1 ? items[0]!.taxRateBps! : shopRate, taxMode,
      taxByRate: [...taxByRate].sort(([a], [b]) => a - b).map(([taxRateBps, taxMinor]) => ({ taxRateBps, taxMinor })),
    };
    const business = businessFrom(shop);
    const quoteId = hash({ locationId: cart.locationId, items: items.map((item) => publicItem(item, false)), totals, currency: business.currency });
    return { items, totals, business, quoteId };
  }

  function quoteResponse(quote: Awaited<ReturnType<typeof calculate>>) {
    return { ...quote.totals, items: quote.items.map((item) => publicItem(item, false)), quoteId: quote.quoteId, currency: quote.business.currency };
  }

  function heldScope(scope: WorkspaceScope, locationId: Id) {
    return { shopId: scope.shopId, cashierUserId: scope.userId, locationId };
  }

  async function runTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await mongoose.connection.transaction(work);
      } catch (error) {
        // A concurrent first use of a counter or a request ID can produce a duplicate-key error.
        if (!isDuplicateKey(error) || attempt >= 2) throw error;
      }
    }
  }

  router.post("/sales/quote", canSell, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const body = record(req.body);
    const location = await resolveLocation(db, scope, body.locationId);
    res.json(quoteResponse(await calculate(scope, cartFrom(body, scope, location))));
  });

  router.post("/sales", canSell, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const body = record(req.body);
    const location = await resolveLocation(db, scope, body.locationId);
    const cart = cartFrom(body, scope, location);
    const requestId = requestKey(body.requestId);
    const paymentMethod = text(body.paymentMethod, "paymentMethod", "payment method", 20) as Payment;
    if (!payments.includes(paymentMethod)) invalid("paymentMethod", "Choose Cash, Card, or UPI.");
    const customerName = text(body.customerName, "customerName", "customer name", 120, false);
    const note = text(body.note, "note", "note", 500, false);
    const heldId = optionalIdentifier(body.heldId, "heldId");
    const quoteId = text(body.quoteId, "quoteId", "reviewed quote", 64);
    // The reviewed quote is checked against the live cart below. It is deliberately not part
    // of the fingerprint: an offline sale can be re-priced while syncing, and a replay after a
    // lost response must still return the sale created by the first attempt.
    const fingerprint = hash({ cart, paymentMethod, customerName, note, heldId });
    const { sale, created } = await runTransaction(async (session) => {
      const existing = await sales.findOne({ shopId: scope.shopId, requestId }, { session });
      if (existing) {
        if (!existing.cashierUserId.equals(scope.userId) || existing.fingerprint !== fingerprint) {
          throw new AuthError(409, "REQUEST_CONFLICT", "This request ID belongs to a different checkout.");
        }
        return { sale: existing, created: false };
      }
      if (heldId && !await held.findOne({ ...heldScope(scope, location._id), _id: heldId }, { session })) {
        throw new AuthError(409, "HELD_CART_MISSING", "This held sale is no longer available.");
      }
      const quote = await calculate(scope, cart, session);
      if (quote.quoteId !== quoteId) {
        throw new AuthError(409, "QUOTE_CHANGED", "Prices or tax changed. Review the revised total before confirming.", { quote: quoteResponse(quote) });
      }
      const counter = await counters.findOneAndUpdate({ _id: `sale:${scope.shopId}` }, { $inc: { value: 1 } }, { upsert: true, returnDocument: "after", session });
      if (!counter) throw new Error("Invoice counter unavailable");
      const now = new Date();
      const sale: Sale = {
        _id: new mongoose.Types.ObjectId(), shopId: scope.shopId, locationId: location._id, locationName: location.name,
        invoiceNumber: `INV-${String(counter.value).padStart(3, "0")}`, requestId, fingerprint, business: quote.business,
        cashierUserId: scope.userId, cashierName: await actorName(scope, session), paymentMethod, customerName, note,
        items: quote.items, ...quote.totals, createdAt: now, returnStatus: "none", returned: [], refundedMinor: 0,
      };
      for (const item of sale.items) {
        const stockScope = { shopId: scope.shopId, locationId: location._id, skuId: item.skuId };
        const balance = await changeBalance(balances, stockScope, -item.quantityMilli, now, session);
        if (!balance.ok) {
          stockChanged([{ skuId: item.skuId, skuCode: item.skuCode, productName: item.productName, requested: toUnits(item.quantityMilli), available: toUnits(balance.quantityMilli), reason: "short" }]);
        }
        await movements.insertOne({
          ...stockScope, productId: item.productId, type: "sale",
          quantityDeltaMilli: bsonMilli(-item.quantityMilli), balanceAfterMilli: bsonMilli(balance.quantityMilli),
          sourceType: "sale", sourceId: sale._id, sourceRef: sale.invoiceNumber, saleId: sale._id,
          saleCashierUserId: scope.userId, actorUserId: scope.userId, createdAt: now,
        }, { session });
      }
      await sales.insertOne(sale, { session });
      if (heldId) {
        const removed = await held.deleteOne({ ...heldScope(scope, location._id), _id: heldId }, { session });
        if (!removed.deletedCount) throw new AuthError(409, "HELD_CART_MISSING", "This held sale is no longer available.");
      }
      return { sale, created: true };
    });
    const history = created ? [] : await returns.find({ shopId: scope.shopId, saleId: sale._id }).sort({ createdAt: 1, _id: 1 }).toArray();
    res.status(created ? 201 : 200).json(invoice(sale, scope, history));
  });

  router.get("/reports", requireAuth({ permissions: ["viewReports"] }), async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const shop = await getShop(scope);
    const zone = shop.timeZone ?? "Asia/Kolkata";
    const today = dateFormatter(zone).format(new Date());
    const from = text(req.query.from, "from", "start date", 10, false) ||
      dateFormatter(zone).format(new Date(Date.now() - 29 * 86_400_000));
    const to = text(req.query.to, "to", "end date", 10, false) || today;
    if (from > to) invalid("date", "The end date must be on or after the start date.");
    const format = text(req.query.format, "format", "report format", 10, false);
    if (format && format !== "json" && format !== "csv") invalid("format", "Choose the JSON or CSV report format.");

    const visibility: Filter<Sale> = saleVisibility(scope);
    let location: LocationDocument | undefined;
    if (req.query.locationId !== undefined && req.query.locationId !== "") {
      location = await resolveLocation(db, scope, req.query.locationId);
      visibility.locationId = location._id;
    }
    const seeCosts = costAllowed(scope);
    const currency = shop.currency ?? "INR";
    const matchFilter: Filter<Sale> = {
      ...visibility,
      createdAt: { $gte: dayBoundary(from, zone, false), $lt: dayBoundary(to, zone, true) },
    };

    const itemCostExpr = {
      $trunc: {
        $divide: [
          { $add: [{ $multiply: ["$$item.costPriceMinor", "$$item.quantityMilli"] }, 500] },
          1000,
        ],
      },
    };
    const costedItemsExpr = {
      $filter: {
        input: "$items",
        as: "item",
        cond: { $gte: ["$$item.costPriceMinor", 0] },
      },
    };

    if (format === "csv") {
      const csvRows = await sales.aggregate<{
        date: string;
        invoiceNumber: string;
        locationName: string;
        customerName: string;
        paymentMethod: Payment;
        subtotalMinor: number;
        discountMinor: number;
        taxMinor: number;
        totalMinor: number;
        returnStatus: Sale["returnStatus"];
        hasCost?: boolean;
        costMinor?: number;
      }>([
        { $match: matchFilter },
        { $sort: { createdAt: 1, _id: 1 } },
        {
          $project: {
            _id: 0,
            date: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: zone } },
            invoiceNumber: 1,
            locationName: 1,
            customerName: 1,
            paymentMethod: 1,
            subtotalMinor: 1,
            discountMinor: 1,
            taxMinor: 1,
            totalMinor: 1,
            returnStatus: 1,
            ...(seeCosts && {
              hasCost: { $gt: [{ $size: costedItemsExpr }, 0] },
              costMinor: { $sum: { $map: { input: costedItemsExpr, as: "item", in: itemCostExpr } } },
            }),
          },
        },
      ]).toArray();
      const header = [
        "date", "invoice_number", "location", "customer_name", "payment_method",
        "subtotal_minor", "discount_minor", "tax_minor", "total_minor",
        ...(seeCosts ? ["cost_minor", "margin_minor"] : []),
        "return_status",
      ];
      const lines = csvRows.map((sale) => [
        sale.date, sale.invoiceNumber, sale.locationName, sale.customerName,
        sale.paymentMethod, sale.subtotalMinor, sale.discountMinor, sale.taxMinor, sale.totalMinor,
        ...(seeCosts ? [
          sale.hasCost ? (sale.costMinor ?? 0) : "",
          sale.hasCost ? sale.totalMinor - (sale.costMinor ?? 0) : "",
        ] : []),
        sale.returnStatus,
      ].map(csvField).join(","));
      const fileFrom = dateFormatter(zone).format(dayBoundary(from, zone, false)).replaceAll("-", "");
      const fileTo = dateFormatter(zone).format(dayBoundary(to, zone, false)).replaceAll("-", "");
      const filename = `linkory-sales-report-${fileFrom}-to-${fileTo}.csv`;
      res.set({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
      });
      res.send([header, ...lines].join("\r\n"));
      return;
    }

    type AggReport = {
      totals: {
        invoices: number;
        grossSalesMinor: number;
        netSalesMinor: number;
        refundedMinor: number;
        discountMinor: number;
        taxMinor: number;
        costOfGoodsMinor: number;
        hasCostDataCount: number;
      }[];
      popularProducts: {
        skuId: Id;
        skuCode: string;
        productName: string;
        quantityMilli: number;
        revenueMinor: number;
      }[];
      salesByDay: {
        date: string;
        invoices: number;
        netSalesMinor: number;
        refundedMinor: number;
        costMinor: number;
      }[];
      rows: {
        _id: Id;
        date: string;
        invoiceNumber: string;
        location: string;
        customer: string;
        customerName: string;
        paymentMethod: Payment;
        subtotalMinor: number;
        discountMinor: number;
        taxMinor: number;
        totalMinor: number;
        hasCost?: boolean;
        costMinor?: number;
        status: Sale["returnStatus"];
      }[];
    };

    const [aggregated] = await sales.aggregate<AggReport>([
      { $match: matchFilter },
      { $sort: { createdAt: 1, _id: 1 } },
      {
        $project: {
          date: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: zone } },
          invoiceNumber: 1,
          locationName: 1,
          customerName: 1,
          paymentMethod: 1,
          subtotalMinor: 1,
          discountMinor: 1,
          taxMinor: 1,
          totalMinor: 1,
          refundedMinor: 1,
          returnStatus: 1,
          items: 1,
          hasCost: seeCosts ? { $gt: [{ $size: costedItemsExpr }, 0] } : { $literal: false },
          costMinor: seeCosts ? { $sum: { $map: { input: costedItemsExpr, as: "item", in: itemCostExpr } } } : { $literal: 0 },
        },
      },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                invoices: { $sum: 1 },
                grossSalesMinor: { $sum: "$subtotalMinor" },
                netSalesMinor: { $sum: "$totalMinor" },
                refundedMinor: { $sum: "$refundedMinor" },
                discountMinor: { $sum: "$discountMinor" },
                taxMinor: { $sum: "$taxMinor" },
                costOfGoodsMinor: { $sum: "$costMinor" },
                hasCostDataCount: { $sum: { $cond: ["$hasCost", 1, 0] } },
              },
            },
          ],
          popularProducts: [
            { $unwind: "$items" },
            {
              $group: {
                _id: "$items.skuId",
                skuCode: { $first: "$items.skuCode" },
                productName: { $first: "$items.productName" },
                quantityMilli: { $sum: "$items.quantityMilli" },
                revenueMinor: { $sum: "$items.lineTotalMinor" },
              },
            },
            { $sort: { quantityMilli: -1, revenueMinor: -1 } },
            { $limit: 10 },
            {
              $project: {
                _id: 0,
                skuId: "$_id",
                skuCode: 1,
                productName: 1,
                quantityMilli: 1,
                revenueMinor: 1,
              },
            },
          ],
          salesByDay: [
            {
              $group: {
                _id: "$date",
                invoices: { $sum: 1 },
                netSalesMinor: { $sum: "$totalMinor" },
                refundedMinor: { $sum: "$refundedMinor" },
                costMinor: { $sum: "$costMinor" },
              },
            },
            { $sort: { _id: 1 } },
            {
              $project: {
                _id: 0,
                date: "$_id",
                invoices: 1,
                netSalesMinor: 1,
                refundedMinor: 1,
                costMinor: 1,
              },
            },
          ],
          rows: [
            {
              $project: {
                _id: 1,
                date: 1,
                invoiceNumber: 1,
                location: "$locationName",
                customer: "$customerName",
                customerName: 1,
                paymentMethod: 1,
                subtotalMinor: 1,
                discountMinor: 1,
                taxMinor: 1,
                totalMinor: 1,
                hasCost: 1,
                costMinor: 1,
                status: "$returnStatus",
              },
            },
          ],
        },
      },
    ]).toArray();

    const totalRow = aggregated?.totals[0];
    const invoices = totalRow?.invoices ?? 0;
    const netSalesMinor = totalRow?.netSalesMinor ?? 0;
    const costOfGoodsMinor = totalRow?.costOfGoodsMinor ?? 0;
    const costVisible = seeCosts && (totalRow?.hasCostDataCount ?? 0) > 0;
    const totals = {
      invoices,
      grossSalesMinor: totalRow?.grossSalesMinor ?? 0,
      netSalesMinor,
      refundedMinor: totalRow?.refundedMinor ?? 0,
      discountMinor: totalRow?.discountMinor ?? 0,
      taxMinor: totalRow?.taxMinor ?? 0,
      costOfGoodsMinor: costVisible ? costOfGoodsMinor : null,
      grossMarginMinor: costVisible ? netSalesMinor - costOfGoodsMinor : null,
      averageSaleMinor: invoices ? Math.round(netSalesMinor / invoices) : 0,
      hasCostData: costVisible,
    };
    const popularProducts = (aggregated?.popularProducts ?? []).map(({ quantityMilli, ...entry }) => ({
      ...entry,
      unitsSold: toUnits(quantityMilli),
    }));
    const salesByDay = (aggregated?.salesByDay ?? []).map(({ costMinor, ...day }) => ({
      ...day,
      ...(costVisible ? { grossMarginMinor: day.netSalesMinor - costMinor } : {}),
    }));
    const rows = (aggregated?.rows ?? []).map(({ hasCost, costMinor, ...row }) => ({
      ...row,
      ...(seeCosts && hasCost ? { costMinor: costMinor ?? 0, marginMinor: row.totalMinor - (costMinor ?? 0) } : {}),
    }));

    res.json({
      period: { from, to, timeZone: zone },
      from, to, currency, timeZone: zone,
      location: location ? { id: location._id, name: location.name } : null,
      totals, popularProducts, salesByDay, sales: rows,
    });
  });

  router.get("/sales", canSell, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const q = text(req.query.q, "q", "invoice search", 80, false);
    const payment = text(req.query.payment, "payment", "payment method", 20, false);
    const status = text(req.query.status, "status", "return status", 20, false);
    const from = text(req.query.from, "from", "start date", 10, false);
    const to = text(req.query.to, "to", "end date", 10, false);
    if (payment && !payments.includes(payment)) invalid("payment", "Choose a valid payment method.");
    if (status && !returnStatuses.includes(status)) invalid("status", "Choose a valid sale status.");
    if (from && to && from > to) invalid("date", "The end date must be on or after the start date.");
    const visibility = saleVisibility(scope);
    if (req.query.locationId) visibility.locationId = (await resolveLocation(db, scope, req.query.locationId))._id;
    const filter = { ...visibility };
    if (q) filter.invoiceNumber = searchPattern(q);
    if (payment) filter.paymentMethod = payment as Payment;
    if (status) filter.returnStatus = status as Sale["returnStatus"];
    const includeToday = scope.role === "worker" && req.query.summary === "true";
    const shop = from || to || includeToday ? await getShop(scope) : undefined;
    const zone = shop?.timeZone ?? "Asia/Kolkata";
    if (from || to) {
      filter.createdAt = { ...(from && { $gte: dayBoundary(from, zone, false) }), ...(to && { $lt: dayBoundary(to, zone, true) }) };
    }
    const today = includeToday ? dateFormatter(zone).format(new Date()) : "";
    const limit = pageSize(req.query.pageSize, 100);
    const [rows, paymentsToday] = await Promise.all([
      sales.find(pageFilter(filter, req.query.cursor, newest)).sort(pageOrder(newest)).limit(limit + 1).toArray(),
      includeToday ? sales.aggregate<{ _id: Payment; invoices: number; amountMinor: number }>([
        { $match: { ...visibility, createdAt: { $gte: dayBoundary(today, zone, false), $lt: dayBoundary(today, zone, true) } } },
        { $group: { _id: "$paymentMethod", invoices: { $sum: 1 }, amountMinor: { $sum: "$totalMinor" } } },
      ]).toArray() : [],
    ]);
    const { data, ...page } = takePage(rows, limit, newest);
    res.json({
      sales: data.map(({ _id, invoiceNumber, createdAt, cashierName, paymentMethod, totalMinor, returnStatus, business, locationName }) => ({
        _id, invoiceNumber, createdAt, cashierName, paymentMethod, totalMinor, returnStatus, currency: business.currency, timeZone: business.timeZone, locationName,
      })), ...page,
      ...(includeToday && { today: {
        currency: shop?.currency ?? "INR",
        invoices: paymentsToday.reduce((sum, payment) => sum + payment.invoices, 0),
        amountMinor: paymentsToday.reduce((sum, payment) => sum + payment.amountMinor, 0),
        byPayment: Object.fromEntries(paymentsToday.map(({ _id, amountMinor }) => [_id, amountMinor])),
      } }),
    });
  });

  async function findSale(scope: WorkspaceScope, saleId: Id, session?: ClientSession) {
    const sale = await sales.findOne({ ...saleVisibility(scope), _id: saleId }, session ? { session } : {});
    if (!sale && scope.role === "worker") throw new AuthError(403, "FORBIDDEN", "You don't have access to this invoice.");
    if (!sale) throw new AuthError(404, "SALE_NOT_FOUND", "This invoice is not available.");
    return sale;
  }

  router.get("/sales/:id", canSell, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const sale = await findSale(scope, identifier(req.params.id, "id"));
    const history = await returns.find({ shopId: scope.shopId, saleId: sale._id }).sort({ createdAt: 1, _id: 1 }).toArray();
    res.json(invoice(sale, scope, history));
  });

  router.post("/sales/:id/returns", canReturn, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const body = record(req.body);
    const saleId = identifier(req.params.id, "id");
    const requestId = requestKey(body.requestId);
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 200) invalid("items", "Choose the items to return.");
    const items = body.items.map((raw) => {
      const item = record(raw, "return item");
      const condition = text(item.condition, "condition", "condition", 20) as Condition;
      if (condition !== "sellable" && condition !== "damaged") invalid("condition", "Choose sellable or damaged for each item.");
      return { skuId: identifier(item.skuId, "skuId"), quantityMilli: milliQuantity(item.quantity), condition, reason: text(item.reason, "reason", "return reason", 300) };
    }).sort((a, b) => a.skuId.toString().localeCompare(b.skuId.toString()) || a.condition.localeCompare(b.condition));
    if (new Set(items.map(({ skuId, condition }) => `${skuId}:${condition}`)).size !== items.length) invalid("items", "Combine return quantities for the same SKU and condition.");
    const fingerprint = hash({ saleId, items });
    const result = await runTransaction(async (session) => {
      const sale = await findSale(scope, saleId, session);
      const existing = await returns.findOne({ shopId: scope.shopId, requestId }, { session });
      if (existing) {
        if (!existing.actorUserId.equals(scope.userId) || existing.fingerprint !== fingerprint) {
          throw new AuthError(409, "REQUEST_CONFLICT", "This request ID belongs to a different return.");
        }
        return { sale, created: false };
      }

      const previous = new Map(sale.returned.map(({ skuId, quantityMilli }) => [skuId.toString(), quantityMilli]));
      const invoiceLines = new Map(sale.items.map((line) => [line.skuId.toString(), line]));
      const returnedItems = items.map((entry) => {
        const key = entry.skuId.toString();
        const original = invoiceLines.get(key);
        if (!original) invalid("skuId", "Choose a SKU from the original invoice.");
        const before = previous.get(key) ?? 0;
        const after = before + entry.quantityMilli;
        if (after > original.quantityMilli) {
          throw new AuthError(409, "RETURN_QUANTITY_CHANGED", `Only ${(original.quantityMilli - before) / 1000} of ${original.skuCode} can still be returned.`);
        }
        previous.set(key, after);
        const proportional = (amount: number) => roundMinor(amount, after, original.quantityMilli) - roundMinor(amount, before, original.quantityMilli);
        return { ...entry, refundMinor: proportional(original.lineTotalMinor), taxMinor: proportional(original.taxMinor) };
      });
      const now = new Date();
      const refund: SaleReturn = {
        _id: new mongoose.Types.ObjectId(), shopId: scope.shopId, saleId, invoiceNumber: sale.invoiceNumber,
        requestId, fingerprint, actorUserId: scope.userId, actorName: await actorName(scope, session),
        items: returnedItems, refundTotalMinor: sumMinor(returnedItems.map((item) => item.refundMinor)), createdAt: now,
      };

      const returned = [...previous.entries()].map(([skuId, quantityMilli]) => ({ skuId: new mongoose.Types.ObjectId(skuId), quantityMilli }));
      const returnStatus = sale.items.every((item) => previous.get(item.skuId.toString()) === item.quantityMilli) ? "full" : "partial";
      const changes = { returned, returnStatus, refundedMinor: sumMinor([sale.refundedMinor, refund.refundTotalMinor]) } as const;
      await sales.updateOne({ _id: saleId, shopId: scope.shopId }, { $set: changes }, { session });
      for (const item of returnedItems) {
        const damaged = item.condition === "damaged";
        const stockScope = { shopId: scope.shopId, locationId: sale.locationId, skuId: item.skuId };
        const quantityDeltaMilli = damaged ? 0 : item.quantityMilli;
        const balance = await changeBalance(balances, stockScope, quantityDeltaMilli, now, session);
        await movements.insertOne({
          ...stockScope, productId: invoiceLines.get(item.skuId.toString())!.productId,
          type: damaged ? "damaged_return" : "return",
          quantityDeltaMilli: bsonMilli(quantityDeltaMilli), balanceAfterMilli: bsonMilli(balance.quantityMilli),
          ...(damaged && { damagedQuantityMilli: bsonMilli(item.quantityMilli) }),
          sourceType: "return", sourceId: refund._id, saleId, sourceRef: sale.invoiceNumber,
          saleCashierUserId: sale.cashierUserId, actorUserId: scope.userId, note: item.reason, createdAt: now,
        }, { session });
      }
      await returns.insertOne(refund, { session });
      await recordActivity(db, scope, session, "sale_returned", sale.invoiceNumber);
      return { sale: { ...sale, ...changes }, created: true };
    });
    const latest = await findSale(scope, result.sale._id);
    const history = await returns.find({ shopId: scope.shopId, saleId }).sort({ createdAt: 1, _id: 1 }).toArray();
    res.status(result.created ? 201 : 200).json(invoice(latest, scope, history));
  });

  router.get("/held-carts", canSell, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const location = await resolveLocation(db, scope, req.query.locationId);
    const limit = pageSize(req.query.pageSize, 100);
    const carts = await held.find(pageFilter(heldScope(scope, location._id), req.query.cursor, newest)).sort(pageOrder(newest)).limit(limit + 1).toArray();
    const { data, ...page } = takePage(carts, limit, newest);
    res.json({
      carts: data.map(({ _id, label, note, createdAt, items }) => ({ _id, label, note, createdAt, itemCount: items.length })),
      ...page,
    });
  });

  router.post("/held-carts", canSell, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const body = record(req.body);
    const location = await resolveLocation(db, scope, body.locationId);
    const cart = cartFrom(body, scope, location);
    const label = text(body.label, "label", "label", 80, false);
    const note = text(body.note, "note", "note", 500, false);
    const id = optionalIdentifier(body.heldId, "heldId") ?? identifier(body.draftId, "draftId");
    const saved = await held.findOneAndUpdate({ ...heldScope(scope, location._id), _id: id }, {
      $set: { ...cart, label, note },
      $setOnInsert: { createdAt: new Date() },
    }, { upsert: body.heldId === undefined, returnDocument: "after" }).catch((error: unknown) => {
      if (isDuplicateKey(error)) throw new AuthError(409, "HELD_CART_CONFLICT", "This held sale could not be saved again.");
      throw error;
    });
    if (!saved) throw new AuthError(404, "HELD_CART_MISSING", "This held sale is no longer available.");
    res.status(201).json({ id: saved._id });
  });

  router.get("/held-carts/:id", canSell, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const location = await resolveLocation(db, scope, req.query.locationId);
    const cart = await held.findOne({ ...heldScope(scope, location._id), _id: identifier(req.params.id, "id") });
    if (!cart) throw new AuthError(404, "HELD_CART_MISSING", "This held sale is no longer available.");
    const { lines, issues } = await cartStock(scope, cart);
    res.json({
      id: cart._id, label: cart.label, note: cart.note, discountMinor: cart.discountMinor, issues,
      items: lines.map(({ item, sku, product, available }) => ({
        skuId: item.skuId, skuCode: sku?.skuCode ?? "Unavailable SKU", productName: product?.name ?? "Unavailable item",
        variantLabel: sku?.variantLabel, unit: product?.unit, unitPriceMinor: sku?.sellingPriceMinor ?? 0,
        available, quantity: item.quantityMilli / 1000, discountMinor: item.discountMinor,
      })),
    });
  });

  router.post("/held-carts/:id/discard", canSell, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const location = await resolveLocation(db, scope, record(req.body).locationId);
    await held.deleteOne({ ...heldScope(scope, location._id), _id: identifier(req.params.id, "id") });
    res.status(204).end();
  });

  return router;
}
