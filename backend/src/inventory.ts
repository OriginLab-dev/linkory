import { newest, pageFilter, pageKeys, pageOrder, pageSize, received, takePage } from "./workspace-pagination.js";
import type { Order } from "./workspace-pagination.js";
import mongoose from "mongoose";
import { recordActivity } from "./workspace-activity.js";
import { Router } from "express";
import type { Filter } from "mongodb";
import type { Types } from "mongoose";
import { AuthError } from "./workspace-auth.js";
import type { RequireAuth, WorkspaceScope } from "./workspace-auth.js";
import type { Database } from "./workspace-data.js";
import { balanceMilli, bsonMilli, changeBalance, movementQuantities, receiptQuantities, storedMilli, toUnits } from "./inventory-units.js";
import type { MilliValue, MovementQuantities, StockBalance } from "./inventory-units.js";
import { milliQuantity, roundMinor, sumMinor } from "./sales-money.js";
import {
  costAllowed, identifier, invalid, isDuplicateKey, movementVisibility, optionalIdentifier,
  quantity, record, resolveLocation, searchPattern, text,
} from "./workspace-data.js";

type Id = Types.ObjectId;
type Product = { _id: Id; shopId: Id; name: string; category: string; unit: string; isArchived: boolean };
type Sku = {
  _id: Id; shopId: Id; productId: Id; skuCode: string; variantLabel?: string; barcode?: string;
  sellingPriceMinor: number; costPriceMinor?: number; reorderLevel: number; isArchived: boolean;
};
type Supplier = { _id: Id; shopId: Id; name: string; isArchived: boolean };
type Location = { _id: Id; shopId: Id; name: string; isMain: boolean };
type Movement = {
  _id: Id; shopId: Id; locationId: Id; skuId: Id; productId: Id; type: string;
  sourceType: string; sourceId: Id; requestId?: string;
  sourceRef: string; actorUserId: Id; note?: string; createdAt: Date;
  saleId?: Id; saleCashierUserId?: Id;
} & MovementQuantities;
export type ReceiptItem = {
  skuId: Id; productId: Id; skuCode: string; productName: string; variantLabel?: string;
  quantityMilli?: MilliValue; quantity?: number; unitCostMinor?: number;
};
export type Receipt = {
  _id: Id; shopId: Id; locationId: Id; receiptNumber: string; supplierId: Id;
  supplierName: string; supplierReference?: string; receivedAt: Date; notes?: string;
  items: ReceiptItem[]; totalQuantityMilli?: MilliValue; totalQuantity?: number; totalCostMinor?: number;
  actorUserId: Id; createdAt: Date;
};
type Counter = { _id: string; value: number };

export async function initializeInventoryIndexes(db: Database) {
  const balances = db.collection<StockBalance>("inventoryBalances");
  const movements = db.collection<Movement>("inventoryMovements");
  const receipts = db.collection<Receipt>("stockReceipts");
  await Promise.all([
    balances.createIndex({ shopId: 1, locationId: 1, skuId: 1 }, { unique: true }),
    movements.createIndex({ shopId: 1, skuId: 1, createdAt: -1 }),
    movements.createIndex({ shopId: 1, locationId: 1, createdAt: -1 }),
    movements.createIndex({ shopId: 1, sourceId: 1 }),
    movements.createIndex({ shopId: 1, requestId: 1 }, {
      unique: true, partialFilterExpression: { type: "adjustment", requestId: { $type: "string" } },
    }),
    movements.createIndex(
      { shopId: 1, locationId: 1, skuId: 1 },
      { unique: true, partialFilterExpression: { type: "opening_stock" } },
    ),
    receipts.createIndex({ shopId: 1, receiptNumber: 1 }, { unique: true }),
    receipts.createIndex({ shopId: 1, supplierId: 1, receivedAt: -1 }),
  ]);
}

function visibleSku(sku: Sku, canSeeCosts: boolean) {
  if (canSeeCosts) return sku;
  const { costPriceMinor: _costPriceMinor, ...visible } = sku;
  return visible;
}

function locationFilter<T extends { locationId: Id }>(scope: WorkspaceScope): Filter<T> {
  if (scope.role === "owner") return {};
  return { locationId: { $in: scope.assignedLocationIds } } as Filter<T>;
}

function costValue(value: unknown): number | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    invalid("unitCostMinor", "Enter a non-negative cost in minor currency units.");
  }
  return value;
}

export function createInventoryRouter(db: Database, requireAuth: RequireAuth) {
  const router = Router();
  const products = db.collection<Product>("products");
  const skus = db.collection<Sku>("skus");
  const suppliers = db.collection<Supplier>("suppliers");
  const balances = db.collection<StockBalance>("inventoryBalances");
  const movements = db.collection<Movement>("inventoryMovements");
  const receipts = db.collection<Receipt>("stockReceipts");
  const counters = db.collection<Counter>("shopCounters");

  router.get("/stock", requireAuth(), async (req, res) => {
    const scope = res.locals.workspace;
    const status = text(req.query.status, "status", "stock status", 20, false) || "all";
    if (!["all", "low", "out"].includes(status)) invalid("status", "Choose all, low, or out of stock.");
    const q = text(req.query.q, "q", "search", 120, false);
    const category = text(req.query.category, "category", "category", 80, false);
    const availableOnly = req.query.available === "true";
    const location = await resolveLocation(db, scope, req.query.locationId);
    const [allProducts, allSkus, stockRows] = await Promise.all([
      products.find({ shopId: scope.shopId, isArchived: false }).toArray(),
      skus.find({ shopId: scope.shopId, isArchived: false }).sort({ skuCode: 1, _id: 1 }).toArray(),
      balances.find({ shopId: scope.shopId, locationId: location._id }).toArray(),
    ]);
    const productsById = new Map(allProducts.map((product) => [product._id.toHexString(), product]));
    const quantityBySku = new Map(stockRows.map((balance) => [balance.skuId.toHexString(), balanceMilli(balance)]));
    const summary = { totalUnits: 0, lowCount: 0, outCount: 0, activeProducts: allProducts.length, activeSkus: 0 };
    const categories = [...new Set(allProducts.map((product) => product.category).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b));
    const pattern = q ? searchPattern(q) : undefined;
    const limit = pageSize(req.query.pageSize, 500);
    const order: Order = [["skuCode", 1, "string"]];
    const cursor = pageKeys(req.query.cursor, order)?.[0];
    const matching: Array<ReturnType<typeof visibleSku> & {
      productName: string; category: string; unit: string; quantity: number; status: string;
    }> = [];
    for (const sku of allSkus) {
      const product = productsById.get(sku.productId.toHexString());
      if (!product) continue;
      const onHand = quantityBySku.get(sku._id.toHexString()) ?? 0;
      const stockStatus = onHand <= 0 ? "out" : onHand <= Math.round(sku.reorderLevel * 1000) ? "low" : "in_stock";
      summary.activeSkus += 1;
      summary.totalUnits += onHand;
      if (stockStatus === "out") summary.outCount += 1;
      if (stockStatus === "low") summary.lowCount += 1;
      if ((typeof cursor === "string" && Buffer.compare(Buffer.from(sku.skuCode), Buffer.from(cursor)) <= 0) || matching.length > limit || (category && category !== product.category) || (status !== "all" && status !== stockStatus) || (availableOnly && onHand <= 0)) continue;
      if (pattern && ![product.name, sku.skuCode, sku.barcode ?? ""].some((value) => pattern.test(value))) continue;
      matching.push({
        ...visibleSku(sku, costAllowed(scope)), productName: product.name, category: product.category, unit: product.unit,
        quantity: toUnits(onHand), status: stockStatus,
      });
    }
    const { data: displayed, ...page } = takePage(matching, limit, order);
    const withoutBalance = displayed.filter(({ _id }) => !quantityBySku.has(_id.toHexString()));
    const openingRows = withoutBalance.length ? await movements.find({
      shopId: scope.shopId, locationId: location._id, skuId: { $in: withoutBalance.map(({ _id }) => _id) }, type: "opening_stock",
    }).project({ skuId: 1 }).toArray() : [];
    const openedSkuIds = new Set(openingRows.map(({ skuId }) => skuId.toHexString()));
    const stock = displayed.map((sku) => ({
      ...sku, openingAvailable: !quantityBySku.has(sku._id.toHexString()) && !openedSkuIds.has(sku._id.toHexString()),
    }));
    summary.totalUnits = toUnits(summary.totalUnits);
    res.json({ location: { id: location._id, name: location.name }, categories, summary, stock, ...page });
  });

  router.post("/stock/opening", requireAuth({ permissions: ["adjustStock"] }), async (req, res) => {
    const scope = res.locals.workspace;
    const body = record(req.body);
    const skuId = identifier(body.skuId, "skuId");
    const amount = milliQuantity(body.quantity);
    const note = text(body.note, "note", "note", 500, false);
    const location = await resolveLocation(db, scope, body.locationId);
    const sku = await skus.findOne({ _id: skuId, shopId: scope.shopId, isArchived: false });
    if (!sku) throw new AuthError(404, "SKU_NOT_FOUND", "That SKU is not available in this shop.");
    const product = await products.findOne({ _id: sku.productId, shopId: scope.shopId, isArchived: false });
    if (!product) throw new AuthError(404, "PRODUCT_NOT_FOUND", "That product is not available in this shop.");
    const now = new Date();
    const movementId = new mongoose.Types.ObjectId();
    let balanceAfter = 0;
    try {
      await mongoose.connection.transaction(async (session) => {
        const alreadyOpened = await movements.findOne(
          { shopId: scope.shopId, locationId: location._id, skuId, type: "opening_stock" },
          { session },
        );
        const existingBalance = await balances.findOne(
          { shopId: scope.shopId, locationId: location._id, skuId },
          { session },
        );
        if (alreadyOpened || existingBalance) {
          throw new AuthError(409, "OPENING_STOCK_EXISTS", "Opening stock has already been recorded for this SKU and location.");
        }
        const updated = await changeBalance(balances, { shopId: scope.shopId, locationId: location._id, skuId }, amount, now, session);
        balanceAfter = updated.quantityMilli;
        await movements.insertOne({
          _id: movementId, shopId: scope.shopId, locationId: location._id, skuId, productId: product._id,
          type: "opening_stock", quantityDeltaMilli: bsonMilli(amount), balanceAfterMilli: bsonMilli(balanceAfter),
          sourceType: "opening", sourceId: movementId, sourceRef: "OPENING",
          actorUserId: scope.userId, ...(note && { note }), createdAt: now,
        }, { session });
        await recordActivity(db, scope, session, "opening_stock", sku.skuCode);
      });
    } catch (error) {
      if (isDuplicateKey(error)) throw new AuthError(409, "OPENING_STOCK_EXISTS", "Opening stock has already been recorded for this SKU and location.");
      throw error;
    }
    res.status(201).json({ movementId, quantity: toUnits(amount), balanceAfter: toUnits(balanceAfter) });
  });

  router.post("/stock/adjustments", requireAuth({ permissions: ["adjustStock"] }), async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const body = record(req.body);
    const skuId = identifier(body.skuId, "skuId");
    const isCount = body.countedQuantity !== undefined;
    const counted = isCount ? Math.round(quantity(body.countedQuantity, "countedQuantity", true) * 1000) : undefined;
    const direction = body.direction;
    if (!isCount && direction !== "increase" && direction !== "decrease") invalid("direction", "Choose whether to add or remove stock.");
    const requestedDelta = isCount ? undefined : milliQuantity(body.quantity) * (direction === "increase" ? 1 : -1);
    const note = text(body.reason, "reason", "reason", 500);
    const requestId = text(body.requestId, "requestId", "request ID", 80);
    if (!/^[a-zA-Z0-9_-]{16,80}$/.test(requestId)) invalid("requestId", "Use a valid stock adjustment request ID.");
    const location = await resolveLocation(db, scope, body.locationId);
    const stock = { shopId: scope.shopId, locationId: location._id, skuId };
    const id = new mongoose.Types.ObjectId();
    const adjust = () => mongoose.connection.transaction(async (session) => {
      const previous = await movements.findOne({ shopId: scope.shopId, type: "adjustment", requestId }, { session });
      if (previous) {
        const sameQuantity = counted !== undefined
          ? previous.countedQuantityMilli !== undefined && storedMilli(previous.countedQuantityMilli) === counted
          : previous.countedQuantityMilli === undefined && storedMilli(previous.quantityDeltaMilli) === requestedDelta;
        if (!previous.actorUserId.equals(scope.userId) || !previous.locationId.equals(location._id) ||
            !previous.skuId.equals(skuId) || previous.note !== note || !sameQuantity) {
          throw new AuthError(409, "REQUEST_CONFLICT", "This request ID belongs to a different adjustment.");
        }
        return { movement: previous, created: false };
      }
      const sku = await skus.findOne({ _id: skuId, shopId: scope.shopId, isArchived: false }, { session });
      const product = sku && await products.findOne({ _id: sku.productId, shopId: scope.shopId, isArchived: false }, { session });
      if (!sku || !product) throw new AuthError(404, "SKU_NOT_FOUND", "That SKU is not available in this shop.");
      const now = new Date();
      const quantityDeltaMilli = counted === undefined ? requestedDelta! :
        counted - balanceMilli(await balances.findOne(stock, { session }));
      const balance = await changeBalance(balances, stock, quantityDeltaMilli, now, session);
      if (!balance.ok) {
        throw new AuthError(409, "INSUFFICIENT_STOCK", "The adjustment would make stock negative.", { available: toUnits(balance.quantityMilli) });
      }
      const movement: Movement = {
        _id: id, ...stock, productId: product._id, type: "adjustment", sourceType: isCount ? "physicalCount" : "adjustment", sourceId: id,
        ...(counted !== undefined && { countedQuantityMilli: bsonMilli(counted) }),
        sourceRef: sku.skuCode, requestId, quantityDeltaMilli: bsonMilli(quantityDeltaMilli), balanceAfterMilli: bsonMilli(balance.quantityMilli),
        actorUserId: scope.userId, note, createdAt: now,
      };
      await movements.insertOne(movement, { session });
      await recordActivity(db, scope, session, "stock_adjusted", sku.skuCode);
      return { movement, created: true };
    });
    const result = await adjust().catch((error: unknown) => {
      if (!isDuplicateKey(error)) throw error;
      return adjust();
    });
    const { quantityDelta, balanceAfter } = movementQuantities(result.movement);
    res.status(result.created ? 201 : 200).json({ movementId: result.movement._id, quantityDelta, balanceAfter });
  });

  router.get("/receipts", requireAuth({ permissions: ["receiveStock"] }), async (req, res) => {
    const scope = res.locals.workspace;
    const supplierId = optionalIdentifier(req.query.supplierId, "supplierId");
    const requestedLocation = optionalIdentifier(req.query.locationId, "locationId");
    const locationIds = requestedLocation
      ? [(await resolveLocation(db, scope, requestedLocation))._id]
      : scope.role === "worker" ? scope.assignedLocationIds : undefined;
    const filter: Filter<Receipt> = { shopId: scope.shopId };
    if (locationIds) filter.locationId = { $in: locationIds };
    if (supplierId) filter.supplierId = supplierId;
    const limit = pageSize(req.query.pageSize, 100);
    const rows = await receipts.find(pageFilter(filter, req.query.cursor, received)).sort(pageOrder(received)).limit(limit + 1).toArray();
    const { data, ...page } = takePage(rows, limit, received);
    res.json({ receipts: data.map((receipt) => receiptQuantities(receipt, costAllowed(scope))), ...page });
  });

  router.get("/receipts/:id", requireAuth({ permissions: ["receiveStock"] }), async (req, res) => {
    const scope = res.locals.workspace;
    const receiptId = identifier(req.params.id, "id");
    const receipt = await receipts.findOne({
      _id: receiptId,
      shopId: scope.shopId,
      ...locationFilter(scope),
    });
    if (!receipt) throw new AuthError(404, "RECEIPT_NOT_FOUND", "That receipt is not available in this shop.");
    const receiptMovements = await movements.find({ shopId: scope.shopId, locationId: receipt.locationId, sourceId: receiptId, sourceType: "stockReceipt" }).sort({ createdAt: 1, _id: 1 }).toArray();
    const actorIds = [...new Set(receiptMovements.map(({ actorUserId }) => actorUserId.toHexString()))]
      .map((id) => new mongoose.Types.ObjectId(id));
    const actors = actorIds.length
      ? await db.collection<{ _id: Id; fullName: string }>("users").find({ _id: { $in: actorIds } }).toArray()
      : [];
    const actorNames = new Map(actors.map((actor) => [actor._id.toHexString(), actor.fullName]));
    const receiptLocation = await db.collection<Location>("locations").findOne({
      _id: receipt.locationId,
      shopId: scope.shopId,
    });
    res.json({
      receipt: receiptQuantities(receipt, costAllowed(scope)),
      movements: receiptMovements.map((movement) => ({
        ...movementQuantities(movement),
        actorName: actorNames.get(movement.actorUserId.toHexString()) ?? "Former user",
        locationName: receiptLocation?.name ?? "Location",
      })),
    });
  });

  router.post("/receipts", requireAuth({ permissions: ["receiveStock"] }), async (req, res) => {
    const scope = res.locals.workspace;
    const body = record(req.body);
    const supplierId = identifier(body.supplierId, "supplierId");
    const supplierReference = text(body.supplierReference, "supplierReference", "supplier reference", 120, false);
    const notes = text(body.notes, "notes", "notes", 1000, false);
    const deliveryDate = text(body.receivedAt, "receivedAt", "delivery date", 40, false);
    const receivedAt = deliveryDate ? new Date(deliveryDate) : new Date();
    if (Number.isNaN(receivedAt.getTime()) ||
        (/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate) && receivedAt.toISOString().slice(0, 10) !== deliveryDate)) {
      invalid("receivedAt", "Enter a valid delivery date.");
    }
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100) {
      invalid("items", "Add between one and 100 delivery items.");
    }
    const itemInputs = body.items.map((raw) => {
      const item = record(raw, "receipt item");
      const skuId = identifier(item.skuId, "skuId");
      const quantityMilli = milliQuantity(item.quantity);
      const unitCostMinor = costValue(item.unitCostMinor);
      if (scope.role !== "owner" && !costAllowed(scope) && unitCostMinor !== undefined) {
        throw new AuthError(403, "COST_FORBIDDEN", "Purchase costs are not available to your account.");
      }
      return { skuId, quantityMilli, unitCostMinor };
    });
    if (new Set(itemInputs.map(({ skuId }) => skuId.toHexString())).size !== itemInputs.length) {
      invalid("items", "Each SKU can appear only once on a receipt.");
    }
    const location = await resolveLocation(db, scope, body.locationId);
    const supplier = await suppliers.findOne({ _id: supplierId, shopId: scope.shopId, isArchived: false });
    if (!supplier) throw new AuthError(404, "SUPPLIER_NOT_FOUND", "That supplier is not available in this shop.");
    const skuRows = await skus.find({
      shopId: scope.shopId,
      _id: { $in: itemInputs.map(({ skuId }) => skuId) },
      isArchived: false,
    }).toArray();
    if (skuRows.length !== itemInputs.length) {
      throw new AuthError(422, "SKU_UNAVAILABLE", "One or more items are unavailable or archived.");
    }
    const productIds = [...new Set(skuRows.map(({ productId }) => productId.toHexString()))]
      .map((id) => new mongoose.Types.ObjectId(id));
    const productRows = await products.find({
      shopId: scope.shopId,
      _id: { $in: productIds },
      isArchived: false,
    }).toArray();
    if (productRows.length !== productIds.length) {
      throw new AuthError(422, "PRODUCT_UNAVAILABLE", "One or more products are unavailable or archived.");
    }
    const productById = new Map(productRows.map((product) => [product._id.toHexString(), product]));
    const skuById = new Map(skuRows.map((sku) => [sku._id.toHexString(), sku]));
    const items = itemInputs.map((input) => {
      const sku = skuById.get(input.skuId.toHexString())!;
      const product = productById.get(sku.productId.toHexString())!;
      return {
        skuId: sku._id, productId: product._id, skuCode: sku.skuCode, productName: product.name,
        ...(sku.variantLabel && { variantLabel: sku.variantLabel }),
        quantityMilli: input.quantityMilli,
        ...(input.unitCostMinor !== undefined && { unitCostMinor: input.unitCostMinor }),
      };
    });
    const receiptId = new mongoose.Types.ObjectId();
    const now = new Date();
    let receiptNumber = "";
    const totalQuantityMilli = items.reduce((total, item) => total + item.quantityMilli, 0);
    const totalCostMinor = items.every(({ unitCostMinor }) => unitCostMinor !== undefined)
      ? sumMinor(items.map((item) => roundMinor(item.unitCostMinor ?? 0, item.quantityMilli, 1000)))
      : undefined;
    if (totalCostMinor !== undefined && !Number.isSafeInteger(totalCostMinor)) {
      invalid("items", "The receipt cost is too large to record safely.");
    }
    try {
      await mongoose.connection.transaction(async (session) => {
        const counter = await counters.findOneAndUpdate(
          { _id: `receipt:${scope.shopId.toHexString()}` },
          { $inc: { value: 1 }, $setOnInsert: { _id: `receipt:${scope.shopId.toHexString()}` } },
          { upsert: true, returnDocument: "after", session },
        );
        if (!counter) throw new AuthError(503, "RECEIPT_NUMBER_UNAVAILABLE", "A receipt number could not be reserved.");
        receiptNumber = `GRN-${String(counter.value).padStart(3, "0")}`;
        const receipt: Receipt = {
          _id: receiptId, shopId: scope.shopId, locationId: location._id,
          receiptNumber, supplierId, supplierName: supplier.name,
          ...(supplierReference && { supplierReference }),
          receivedAt, ...(notes && { notes }), totalQuantityMilli: bsonMilli(totalQuantityMilli),
          items: items.map((item) => ({ ...item, quantityMilli: bsonMilli(item.quantityMilli) })),
          ...(totalCostMinor !== undefined && { totalCostMinor }),
          actorUserId: scope.userId, createdAt: now,
        };
        await receipts.insertOne(receipt, { session });
        await recordActivity(db, scope, session, "stock_received", receiptNumber);
        for (const item of items) {
          const updated = await changeBalance(balances, {
            shopId: scope.shopId, locationId: location._id, skuId: item.skuId,
          }, item.quantityMilli, now, session);
          await movements.insertOne({
            _id: new mongoose.Types.ObjectId(), shopId: scope.shopId, locationId: location._id,
            skuId: item.skuId, productId: item.productId, type: "receipt",
            quantityDeltaMilli: bsonMilli(item.quantityMilli), balanceAfterMilli: bsonMilli(updated.quantityMilli),
            sourceType: "stockReceipt", sourceId: receiptId, sourceRef: receiptNumber,
            actorUserId: scope.userId, ...(notes && { note: notes }), createdAt: now,
          }, { session });
        }
      });
    } catch (error) {
      if (isDuplicateKey(error)) throw new AuthError(409, "RECEIPT_CONFLICT", "The receipt could not be posted. Refresh and try again.");
      throw error;
    }
    const created = await receipts.findOne({ _id: receiptId, shopId: scope.shopId });
    if (!created) throw new AuthError(503, "RECEIPT_UNAVAILABLE", "The receipt was posted but could not be loaded.");
    res.status(201).json({ receipt: receiptQuantities(created, costAllowed(scope)) });
  });

  router.get("/movements", requireAuth(), async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const locationId = optionalIdentifier(req.query.locationId, "locationId");
    const skuId = optionalIdentifier(req.query.skuId, "skuId");
    const type = text(req.query.type, "type", "movement type", 40, false);
    let locationIds: Id[] | undefined;
    if (locationId) {
      const location = await resolveLocation(db, scope, locationId);
      locationIds = [location._id];
    } else if (scope.role === "worker") {
      locationIds = scope.assignedLocationIds;
    }
    const filter: Filter<Movement> = { shopId: scope.shopId, ...movementVisibility(scope) };
    if (locationIds) filter.locationId = { $in: locationIds };
    if (skuId) filter.skuId = skuId;
    if (type) filter.type = type;
    const limit = pageSize(req.query.pageSize, 200);
    const matches = await movements.find(pageFilter(filter, req.query.cursor, newest)).sort(pageOrder(newest)).limit(limit + 1).toArray();
    const { data: rows, ...page } = takePage(matches, limit, newest);
    const skuIds = [...new Set(rows.map(({ skuId: id }) => id.toHexString()))].map((id) => new mongoose.Types.ObjectId(id));
    const productIds = [...new Set(rows.map(({ productId }) => productId.toHexString()))].map((id) => new mongoose.Types.ObjectId(id));
    const actorIds = [...new Set(rows.map(({ actorUserId }) => actorUserId.toHexString()))].map((id) => new mongoose.Types.ObjectId(id));
    const movementLocationIds = [...new Set(rows.map(({ locationId: id }) => id.toHexString()))]
      .map((id) => new mongoose.Types.ObjectId(id));
    const visibleLocationIds = scope.role === "owner"
      ? movementLocationIds
      : movementLocationIds.filter((id) => scope.assignedLocationIds.some((assigned) => assigned.equals(id)));
    const [skuRows, productRows, userRows, locationRows] = await Promise.all([
      skuIds.length ? skus.find({ shopId: scope.shopId, _id: { $in: skuIds } }).toArray() : [],
      productIds.length ? products.find({ shopId: scope.shopId, _id: { $in: productIds } }).toArray() : [],
      actorIds.length ? db.collection<{ _id: Id; fullName: string }>("users").find({ _id: { $in: actorIds } }).toArray() : [],
      visibleLocationIds.length
        ? db.collection<Location>("locations").find({
          shopId: scope.shopId,
          _id: { $in: visibleLocationIds },
        }).toArray()
        : [],
    ]);
    const skuById = new Map(skuRows.map((sku) => [sku._id.toHexString(), sku]));
    const productById = new Map(productRows.map((product) => [product._id.toHexString(), product]));
    const usersById = new Map(userRows.map((user) => [user._id.toHexString(), user.fullName]));
    const locationsById = new Map(locationRows.map((location) => [location._id.toHexString(), location.name]));
    res.json({
      ...page,
      movements: rows.map(({ saleId, saleCashierUserId, requestId: _requestId, ...movement }) => ({
        ...movementQuantities(movement),
        ...(saleId && scope.permissions.pos && (scope.role === "owner" || saleCashierUserId?.equals(scope.userId)) && { saleId }),
        skuCode: skuById.get(movement.skuId.toHexString())?.skuCode ?? "Archived SKU",
        productName: productById.get(movement.productId.toHexString())?.name ?? "Archived product",
        actorName: usersById.get(movement.actorUserId.toHexString()) ?? "Former user",
        locationName: locationsById.get(movement.locationId.toHexString()) ?? "Location",
      })),
    });
  });

  return router;
}


