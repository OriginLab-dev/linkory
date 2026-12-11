import { named, newest, pageFilter, pageOrder, pageSize, received, takePage } from "./workspace-pagination.js";
import type { Order } from "./workspace-pagination.js";
import { balanceMilli, mongoMilli, movementQuantities, receiptQuantities, toUnits } from "./inventory-units.js";
import type { MovementQuantities, StockBalance } from "./inventory-units.js";
import type { Receipt } from "./inventory.js";
import mongoose from "mongoose";
import { Router } from "express";
import type { Filter } from "mongodb";
import type { Types } from "mongoose";
import { AuthError } from "./workspace-auth.js";
import type { RequireAuth, WorkspaceScope } from "./workspace-auth.js";
import type { Database } from "./workspace-data.js";
import {
  attributes, costAllowed, identifier, invalid, isDuplicateKey, movementVisibility, priceMinor,
  quantity, record, resolveLocation, searchPattern, text,
} from "./workspace-data.js";

type Id = Types.ObjectId;
type Product = {
  _id: Id;
  shopId: Id;
  name: string;
  category: string;
  unit: string;
  description?: string;
  attributes: Record<string, string>;
  hasVariants: boolean;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
};
type Sku = {
  _id: Id;
  shopId: Id;
  productId: Id;
  skuCode: string;
  variantLabel?: string;
  barcode?: string;
  sellingPriceMinor: number;
  costPriceMinor?: number;
  taxRateBps?: number;
  hsn?: string;
  reorderLevel: number;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
};
type Supplier = {
  _id: Id;
  shopId: Id;
  name: string;
  contactName?: string;
  phone?: string;
  email?: string;
  category?: string;
  address?: string;
  gstin?: string;
  notes?: string;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
};
type Movement = {
  _id: Id;
  shopId: Id;
  locationId: Id;
  skuId: Id;
  productId: Id;
  createdAt: Date;
  type: string;
  sourceType: string;
  sourceId: Id;
  sourceRef: string;
  actorUserId: Id;
  note?: string;
  saleId?: Id;
  saleCashierUserId?: Id;
  requestId?: string;
} & MovementQuantities;

export async function initializeCatalogIndexes(db: Database) {
  const products = db.collection<Product>("products");
  const skus = db.collection<Sku>("skus");
  const suppliers = db.collection<Supplier>("suppliers");
  await Promise.all([
    products.createIndex({ shopId: 1, isArchived: 1, name: 1 }),
    products.createIndex({ shopId: 1, category: 1 }),
    skus.createIndex({ shopId: 1, skuCode: 1 }, { unique: true }),
    skus.createIndex(
      { shopId: 1, barcode: 1 },
      { unique: true, partialFilterExpression: { barcode: { $type: "string" } } },
    ),
    skus.createIndex({ shopId: 1, productId: 1 }),
    suppliers.createIndex({ shopId: 1, isArchived: 1, name: 1 }),
  ]);
}

function skuCode(value: unknown): string {
  const code = text(value, "skuCode", "SKU code", 80).toUpperCase();
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._/-]*$/u.test(code)) invalid("skuCode", "Use letters, numbers, dots, slashes, or hyphens for the SKU code.");
  return code;
}

function minorUnits(value: unknown, field: string, optional = false): number | undefined {
  if (optional && (value === undefined || value === "")) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    invalid(field, "Enter a non-negative integer amount in minor currency units.");
  }
  return value;
}

function skuValues(raw: unknown, hasVariants: boolean, existing?: Sku) {
  const input = record(raw, "SKU");
  const sellingPriceMinor = input.sellingPriceMinor === undefined
    ? input.sellingPrice === undefined && existing ? existing.sellingPriceMinor : priceMinor(input.sellingPrice, "sellingPrice")!
    : minorUnits(input.sellingPriceMinor, "sellingPriceMinor")!;
  const costPriceMinor = input.costPriceMinor === undefined
    ? input.costPrice === undefined ? existing?.costPriceMinor : priceMinor(input.costPrice, "costPrice", true)
    : minorUnits(input.costPriceMinor, "costPriceMinor", true);
  const rate = input.taxRateBps === undefined ? existing?.taxRateBps : input.taxRateBps;
  if (rate != null && (typeof rate !== "number" || !Number.isInteger(rate) || rate < 0 || rate > 10_000)) {
    invalid("taxRateBps", "Enter a tax rate between 0% and 100%.");
  }
  const hsn = text(input.hsn === undefined ? existing?.hsn : input.hsn ?? "", "hsn", "HSN code", 8, false);
  if (hsn && !/^[0-9]{4,8}$/.test(hsn)) invalid("hsn", "Enter a 4–8 digit HSN code.");
  const values = {
    skuCode: skuCode(input.skuCode === undefined ? existing?.skuCode : input.skuCode),
    variantLabel: text(input.variantLabel === undefined ? existing?.variantLabel : input.variantLabel, "variantLabel", "variant label", 120, false),
    barcode: text(input.barcode === undefined ? existing?.barcode : input.barcode, "barcode", "barcode", 120, false),
    sellingPriceMinor,
    costPriceMinor,
    reorderLevel: quantity(input.reorderLevel === undefined ? existing?.reorderLevel ?? 0 : input.reorderLevel, "reorderLevel", true),
    isArchived: input.isArchived === undefined ? existing?.isArchived === true : input.isArchived === true,
  };
  if (input.isArchived !== undefined && typeof input.isArchived !== "boolean") invalid("isArchived", "Choose a valid SKU archive state.");
  if (!existing && values.isArchived) invalid("isArchived", "Save a variant before archiving it.");
  if (hasVariants && !values.isArchived && !values.variantLabel) invalid("variantLabel", "Enter a label for each product variant.");
  return {
    skuCode: values.skuCode,
    ...(values.variantLabel && { variantLabel: values.variantLabel }),
    ...(values.barcode && { barcode: values.barcode }),
    sellingPriceMinor: values.sellingPriceMinor,
    ...(values.costPriceMinor !== undefined && { costPriceMinor: values.costPriceMinor }),
    ...(typeof rate === "number" && { taxRateBps: rate }),
    ...(hsn && { hsn }),
    reorderLevel: values.reorderLevel,
    isArchived: values.isArchived,
  };
}

function hideCost(sku: Sku, allowed: boolean) {
  if (allowed) return sku;
  const { costPriceMinor: _costPriceMinor, ...visible } = sku;
  return visible;
}

function supplierFields(body: Record<string, unknown>, partial = false) {
  const result: Record<string, string> = {};
  const fields = [
    ["name", "supplier name", 120, true],
    ["contactName", "contact name", 120, false],
    ["phone", "phone number", 40, false],
    ["email", "email address", 254, false],
    ["category", "category", 80, false],
    ["address", "address", 400, false],
    ["gstin", "GSTIN", 32, false],
    ["notes", "notes", 1000, false],
  ] as const;
  for (const [field, label, max, required] of fields) {
    if (partial && body[field] === undefined) continue;
    result[field] = text(body[field], field, label, max, required);
  }
  if (result.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)) {
    invalid("email", "Enter a valid email address.");
  }
  return result;
}

export function createCatalogRouter(db: Database, requireAuth: RequireAuth) {
  const router = Router();
  const products = db.collection<Product>("products");
  const skus = db.collection<Sku>("skus");
  const suppliers = db.collection<Supplier>("suppliers");
  const balances = db.collection<StockBalance>("inventoryBalances");
  const movements = db.collection<Movement>("inventoryMovements");
  const receipts = db.collection<Receipt>("stockReceipts");

  router.get("/products", requireAuth(), async (req, res) => {
    const scope = res.locals.workspace;
    const includeArchived = scope.role === "owner" && req.query.includeArchived === "true";
    const category = text(req.query.category, "category", "category", 80, false);
    const q = text(req.query.q, "q", "search", 120, false);
    const status = text(req.query.status, "status", "stock status", 20, false) || "all";
    if (!["all", "in_stock", "low", "out"].includes(status)) invalid("status", "Choose a valid stock status.");
    const location = await resolveLocation(db, scope, req.query.locationId);
    const visibility = { shopId: scope.shopId, ...(includeArchived ? {} : { isArchived: false }) };
    const pattern = q ? searchPattern(q) : undefined;
    const limit = pageSize(req.query.pageSize, 100);
    const [matched, categories] = await Promise.all([
      products.aggregate<Product & { skus: (Sku & { quantity: number; status: string })[] }>([
        { $match: pageFilter({ ...visibility, ...(category && { category }) }, req.query.cursor, named) },
        { $sort: pageOrder(named) },
        { $lookup: {
          from: "skus",
          localField: "_id",
          foreignField: "productId",
          pipeline: [
            { $match: visibility },
            { $sort: { skuCode: 1 } },
            { $lookup: {
              from: "inventoryBalances",
              localField: "_id",
              foreignField: "skuId",
              pipeline: [{ $match: { shopId: scope.shopId, locationId: location._id } }, { $project: { quantityMilli: mongoMilli("$quantityMilli", "$quantity") } }],
              as: "balance",
            } },
            { $set: { quantity: { $divide: [{ $ifNull: [{ $first: "$balance.quantityMilli" }, 0] }, 1000] } } },
            { $set: { status: { $cond: [
              { $lte: ["$quantity", 0] }, "out",
              { $cond: [{ $lte: ["$quantity", "$reorderLevel"] }, "low", "in_stock"] },
            ] } } },
            { $unset: "balance" },
          ],
          as: "skus",
        } },
        ...(pattern ? [{ $match: { $or: [{ name: pattern }, { "skus.skuCode": pattern }, { "skus.barcode": pattern }] } }] : []),
        ...(status !== "all" ? [
          { $match: { "skus.status": status } },
          { $set: { skus: { $filter: { input: "$skus", as: "sku", cond: { $eq: ["$$sku.status", status] } } } } },
        ] : [{ $match: { "skus.0": { $exists: true } } }]),
        { $limit: limit + 1 },
      ]).toArray(),
      products.distinct("category", visibility),
    ]);
    const { data, ...page } = takePage(matched, limit, named);
    res.json({
      location: { id: location._id, name: location.name },
      categories: categories.filter(Boolean).sort((a, b) => a.localeCompare(b)),
      ...page,
      products: data.map((product) => ({
        ...product, skus: product.skus.map((sku) => hideCost(sku, costAllowed(scope))),
      })),
    });
  });

  router.get("/products/:id", requireAuth(), async (req, res) => {
    const scope = res.locals.workspace;
    const productId = identifier(req.params.id, "id");
    const product = await products.findOne({ _id: productId, shopId: scope.shopId, ...(scope.role !== "owner" && { isArchived: false }) });
    if (!product) throw new AuthError(404, "PRODUCT_NOT_FOUND", "That product is not available in this shop.");
    const location = await resolveLocation(db, scope, req.query.locationId);
    const skuRows = await skus.find({ shopId: scope.shopId, productId, ...(scope.role !== "owner" && { isArchived: false }) }).sort({ skuCode: 1 }).toArray();
    const skuIds = skuRows.map(({ _id }) => _id);
    const limit = pageSize(req.query.pageSize, 30);
    const [stockRows, matches, openingRows] = await Promise.all([
      balances.find({ shopId: scope.shopId, locationId: location._id, skuId: { $in: skuIds } }).toArray(),
      movements.find(pageFilter({
        shopId: scope.shopId, productId, locationId: location._id, ...movementVisibility(scope),
      }, req.query.cursor, newest)).sort(pageOrder(newest)).limit(limit + 1).toArray(),
      movements.find({
        shopId: scope.shopId,
        locationId: location._id,
        skuId: { $in: skuIds },
        type: "opening_stock",
      }).toArray(),
    ]);
    const { data: movementRows, ...page } = takePage(matches, limit, newest);
    const actorIds = [...new Set(movementRows.map(({ actorUserId }) => actorUserId.toHexString()))]
      .map((id) => new mongoose.Types.ObjectId(id));
    const actors = actorIds.length
      ? await db.collection<{ _id: Id; fullName: string }>("users").find({ _id: { $in: actorIds } }).toArray()
      : [];
    const actorNames = new Map(actors.map((actor) => [actor._id.toHexString(), actor.fullName]));
    const quantityBySku = new Map(stockRows.map((row) => [row.skuId.toHexString(), toUnits(balanceMilli(row))]));
    const balancedSkuIds = new Set(stockRows.map(({ skuId }) => skuId.toHexString()));
    const openedSkuIds = new Set(openingRows.map(({ skuId }) => skuId.toHexString()));
    res.json({
      location: { id: location._id, name: location.name },
      product,
      skus: skuRows.map((sku) => ({
        ...hideCost(sku, costAllowed(scope)),
        quantity: quantityBySku.get(sku._id.toHexString()) ?? 0,
        openingAvailable: !sku.isArchived && !product.isArchived && !balancedSkuIds.has(sku._id.toHexString()) && !openedSkuIds.has(sku._id.toHexString()),
      })),
      ...page,
      movements: movementRows.map(({ saleId, saleCashierUserId, requestId: _requestId, ...movement }) => ({
        ...movementQuantities(movement),
        ...(saleId && scope.permissions.pos && (scope.role === "owner" || saleCashierUserId?.equals(scope.userId)) && { saleId }),
        actorName: actorNames.get(movement.actorUserId.toHexString()) ?? "Former user",
        locationName: location.name,
      })),
    });
  });

  router.post("/products", requireAuth({ role: "owner" }), async (req, res) => {
    const scope = res.locals.workspace;
    const body = record(req.body);
    const name = text(body.name, "name", "product name", 160);
    const category = text(body.category, "category", "category", 80);
    const unit = text(body.unit, "unit", "unit", 40);
    const description = text(body.description, "description", "description", 1000, false);
    const hasVariants = body.hasVariants === true;
    if (body.hasVariants !== undefined && typeof body.hasVariants !== "boolean") {
      invalid("hasVariants", "Choose whether this product has variants.");
    }
    if (!Array.isArray(body.skus) || body.skus.length < 1 || body.skus.length > 100) {
      invalid("skus", "Add between one and 100 sellable SKUs.");
    }
    if (!hasVariants && body.skus.length !== 1) {
      invalid("skus", "A standard product must have exactly one SKU.");
    }
    const skuValuesList = body.skus.map((sku) => skuValues(sku, hasVariants));
    if (new Set(skuValuesList.map(({ skuCode }) => skuCode)).size !== skuValuesList.length) {
      invalid("skus", "Each SKU code must be unique.");
    }
    const now = new Date();
    const product: Product = {
      _id: new mongoose.Types.ObjectId(), shopId: scope.shopId, name, category, unit,
      ...(description && { description }),
      attributes: attributes(body.attributes), hasVariants, isArchived: false, createdAt: now, updatedAt: now,
    };
    const skuDocs: Sku[] = skuValuesList.map((values) => ({
      _id: new mongoose.Types.ObjectId(), shopId: scope.shopId, productId: product._id,
      skuCode: values.skuCode, ...(values.variantLabel && { variantLabel: values.variantLabel }),
      ...(values.barcode && { barcode: values.barcode }), sellingPriceMinor: values.sellingPriceMinor,
      ...(values.costPriceMinor !== undefined && { costPriceMinor: values.costPriceMinor }),
      ...(values.taxRateBps !== undefined && { taxRateBps: values.taxRateBps }),
      ...(values.hsn && { hsn: values.hsn }),
      reorderLevel: values.reorderLevel, isArchived: false, createdAt: now, updatedAt: now,
    }));
    try {
      await mongoose.connection.transaction(async (session) => {
        await products.insertOne(product, { session });
        await skus.insertMany(skuDocs, { session });
      });
    } catch (error) {
      if (isDuplicateKey(error)) throw new AuthError(409, "CATALOG_VALUE_IN_USE", "A SKU code or barcode is already in use in this shop.");
      throw error;
    }
    res.status(201).json({ product, skus: skuDocs });
  });

  router.patch("/products/:id", requireAuth({ role: "owner" }), async (req, res) => {
    const scope = res.locals.workspace;
    const productId = identifier(req.params.id, "id");
    const body = record(req.body);
    const changes: Partial<Product> & Pick<Product, "updatedAt"> = { updatedAt: new Date() };
    if (body.name !== undefined) changes.name = text(body.name, "name", "product name", 160);
    if (body.category !== undefined) changes.category = text(body.category, "category", "category", 80);
    if (body.unit !== undefined) changes.unit = text(body.unit, "unit", "unit", 40);
    if (body.description !== undefined) changes.description = text(body.description, "description", "description", 1000, false);
    if (body.attributes !== undefined) changes.attributes = attributes(body.attributes);
    if (body.hasVariants !== undefined) {
      if (typeof body.hasVariants !== "boolean") invalid("hasVariants", "Choose whether this product has variants.");
      changes.hasVariants = body.hasVariants;
    }
    if (body.isArchived !== undefined) {
      if (typeof body.isArchived !== "boolean") invalid("isArchived", "Choose a valid archive state.");
      changes.isArchived = body.isArchived;
    }
    let skuChanges: unknown[] | undefined;
    if (body.skus !== undefined) {
      if (!Array.isArray(body.skus) || body.skus.length < 1 || body.skus.length > 100) {
        invalid("skus", "Enter between one and 100 SKU rows.");
      }
      skuChanges = body.skus;
    }
    if (skuChanges && changes.isArchived !== undefined) invalid("skus", "Archive or restore the product separately from SKU changes.");
    if (!skuChanges && Object.keys(changes).length === 1) invalid("body", "Enter at least one product or SKU change.");

    try {
      await mongoose.connection.transaction(async (session) => {
        const current = await products.findOne({ _id: productId, shopId: scope.shopId }, { session });
        if (!current) throw new AuthError(404, "PRODUCT_NOT_FOUND", "That product is not available in this shop.");
        if (current.isArchived && changes.isArchived !== false) invalid("isArchived", "Restore this product before editing it.");
        const targetHasVariants = changes.hasVariants ?? current.hasVariants;
        const skuScope = { shopId: scope.shopId, productId };
        await products.updateOne({ _id: productId, shopId: scope.shopId }, { $set: changes }, { session });
        if (changes.isArchived === true) return;

        const seenIds = new Set<string>();
        let added = 0;
        for (const raw of skuChanges ?? []) {
          const input = record(raw, "SKU");
          const skuId = input.skuId === undefined ? undefined : identifier(input.skuId, "skuId");
          const existing = skuId ? await skus.findOne({ ...skuScope, _id: skuId }, { session }) : null;
          if (skuId && !existing) throw new AuthError(404, "SKU_NOT_FOUND", "A SKU is not available in this product.");
          const values = skuValues(input, targetHasVariants, existing ?? undefined);
          if (existing) {
            const id = existing._id.toHexString();
            if (seenIds.has(id)) invalid("skus", "Each saved SKU can appear only once.");
            seenIds.add(id);
            const unset: Record<string, ""> = {};
            if (!values.variantLabel) unset.variantLabel = "";
            if (!values.barcode) unset.barcode = "";
            if (values.costPriceMinor === undefined) unset.costPriceMinor = "";
            if (values.taxRateBps === undefined) unset.taxRateBps = "";
            if (!values.hsn) unset.hsn = "";
            await skus.updateOne({ ...skuScope, _id: existing._id }, {
              $set: { ...values, updatedAt: changes.updatedAt },
              ...(Object.keys(unset).length ? { $unset: unset } : {}),
            }, { session });
          } else {
            added += 1;
            await skus.insertOne({
              _id: new mongoose.Types.ObjectId(), ...skuScope, ...values,
              createdAt: new Date(), updatedAt: new Date(),
            }, { session });
          }
        }

        const skuRows = await skus.find(skuScope, { session }).sort({ createdAt: 1, _id: 1 }).toArray();
        let active = skuRows.filter((sku) => !sku.isArchived);
        // Older versions cascaded product archives to every SKU.
        if (!active.length && current.isArchived && changes.isArchived === false && skuRows.length) {
          active = targetHasVariants ? skuRows : skuRows.slice(0, 1);
          await skus.updateMany({ ...skuScope, _id: { $in: active.map(({ _id }) => _id) } },
            { $set: { isArchived: false } }, { session });
        }
        if (!active.length) invalid("skus", "Keep at least one active SKU. Unarchive another variant first.");
        if (added && skuRows.length > 100) invalid("skus", "Use no more than 100 saved SKUs per product.");
        if (!targetHasVariants && active.length !== 1) invalid("skus", "Archive extra variants before switching to a standard product.");
        if (targetHasVariants && active.some((sku) => !sku.variantLabel?.trim())) invalid("variantLabel", "Enter a label for each active variant.");
      });
    } catch (error) {
      if (isDuplicateKey(error)) throw new AuthError(409, "CATALOG_VALUE_IN_USE", "A SKU code or barcode is already in use in this shop.");
      throw error;
    }
    res.json({ success: true });
  });

  router.get("/skus/search", requireAuth(), async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const q = text(req.query.q, "q", "search", 120, false);
    const category = text(req.query.category, "category", "category", 80, false);
    const exact = req.query.mode === "barcode";
    if (exact && !q) invalid("q", "Enter or scan a barcode.");
    const location = await resolveLocation(db, scope, req.query.locationId);
    const pattern = q ? searchPattern(q) : undefined;
    const active = { shopId: scope.shopId, isArchived: false };
    const order: Order = [["product.name", 1, "string"], ["skuCode", 1, "string"], ["_id", 1, "id"]];
    const limit = pageSize(req.query.pageSize, 48);
    const [matches, categories] = await Promise.all([
      skus.aggregate<Sku & { product: Product }>([
        { $match: { ...active, ...(exact && { barcode: q }) } },
        { $lookup: {
          from: "products", localField: "productId", foreignField: "_id",
          pipeline: [{ $match: { ...active, ...(category && { category }) } }], as: "product",
        } },
        { $unwind: "$product" },
        ...(!exact && pattern ? [{ $match: { $or: [{ skuCode: pattern }, { barcode: pattern }, { "product.name": pattern }] } }] : []),
        { $match: pageFilter({}, req.query.cursor, order) },
        { $sort: pageOrder(order) },
        { $limit: limit + 1 },
      ]).toArray(),
      exact ? Promise.resolve([] as string[]) : products.distinct("category", active),
    ]);
    const { data: rows, ...page } = takePage(matches, limit, order);
    const balancesBySku = new Map((await balances.find({
      shopId: scope.shopId, locationId: location._id, skuId: { $in: rows.map(({ _id }) => _id) },
    }).toArray()).map((row) => [row.skuId.toString(), toUnits(balanceMilli(row))]));
    res.json({
      location: { id: location._id, name: location.name },
      categories: categories.filter(Boolean).sort((a, b) => a.localeCompare(b)),
      ...page,
      skus: rows.map(({ product, ...sku }) => ({
        ...hideCost(sku, costAllowed(scope)), productName: product.name, category: product.category, unit: product.unit,
        quantity: balancesBySku.get(sku._id.toString()) ?? 0, nameMatch: pattern?.test(product.name) ?? false,
      })),
    });
  });

  router.get("/suppliers", requireAuth({ permissions: ["receiveStock"] }), async (req, res) => {
    const scope = res.locals.workspace;
    const q = text(req.query.q, "q", "search", 120, false);
    const includeArchived = scope.role === "owner" && req.query.includeArchived === "true";
    const filter: Filter<Supplier> = { shopId: scope.shopId };
    if (!includeArchived) filter.isArchived = false;
    if (q) filter.name = searchPattern(q);
    const limit = pageSize(req.query.pageSize, 100);
    const supplierRows = await suppliers.find(pageFilter(filter, req.query.cursor, named)).sort(pageOrder(named)).limit(limit + 1).toArray();
    const { data, ...page } = takePage(supplierRows, limit, named);
    res.json({ suppliers: data, ...page });
  });

  router.get("/suppliers/:id", requireAuth({ permissions: ["receiveStock"] }), async (req, res) => {
    const scope = res.locals.workspace;
    const supplierId = identifier(req.params.id, "id");
    const supplier = await suppliers.findOne({ _id: supplierId, shopId: scope.shopId });
    if (!supplier) throw new AuthError(404, "SUPPLIER_NOT_FOUND", "That supplier is not available in this shop.");
    const requestedLocation = req.query.locationId;
    const locationIds = requestedLocation
      ? [(await resolveLocation(db, scope, requestedLocation))._id]
      : scope.role === "worker" ? scope.assignedLocationIds : undefined;
    const receiptFilter: Filter<Receipt> = {
      shopId: scope.shopId,
      supplierId,
    };
    if (locationIds) receiptFilter.locationId = { $in: locationIds };
    const limit = pageSize(req.query.pageSize, 50);
    const receiptRows = await receipts.find(pageFilter(receiptFilter, req.query.cursor, received)).sort(pageOrder(received)).limit(limit + 1).toArray();
    const { data, ...page } = takePage(receiptRows, limit, received);
    const canSeeCost = costAllowed(scope);
    res.json({
      supplier,
      ...page,
      receipts: data.map((receipt) => receiptQuantities(receipt, canSeeCost)),
    });
  });

  router.post("/suppliers", requireAuth({ role: "owner" }), async (req, res) => {
    const scope = res.locals.workspace;
    const body = record(req.body);
    const values = supplierFields(body);
    const now = new Date();
    const supplier: Supplier = {
      _id: new mongoose.Types.ObjectId(), shopId: scope.shopId, name: values.name!,
      ...(values.contactName && { contactName: values.contactName }),
      ...(values.phone && { phone: values.phone }),
      ...(values.email && { email: values.email }),
      ...(values.category && { category: values.category }),
      ...(values.address && { address: values.address }),
      ...(values.gstin && { gstin: values.gstin }),
      ...(values.notes && { notes: values.notes }),
      isArchived: false, createdAt: now, updatedAt: now,
    };
    await suppliers.insertOne(supplier);
    res.status(201).json({ supplier });
  });

  router.patch("/suppliers/:id", requireAuth({ role: "owner" }), async (req, res) => {
    const scope = res.locals.workspace;
    const supplierId = identifier(req.params.id, "id");
    const body = record(req.body);
    const current = await suppliers.findOne({ _id: supplierId, shopId: scope.shopId });
    if (!current) throw new AuthError(404, "SUPPLIER_NOT_FOUND", "That supplier is not available in this shop.");
    if (current.isArchived && body.isArchived !== false) {
      invalid("isArchived", "Restore this supplier before editing it.");
    }
    const changes = supplierFields(body, true);
    if (body.isArchived !== undefined) {
      if (typeof body.isArchived !== "boolean") invalid("isArchived", "Choose a valid archive state.");
      Object.assign(changes, { isArchived: body.isArchived });
    }
    if (!Object.keys(changes).length) invalid("body", "Enter at least one supplier change.");
    await suppliers.updateOne({ _id: supplierId, shopId: scope.shopId }, { $set: { ...changes, updatedAt: new Date() } });
    res.json({ success: true });
  });

  return router;
}


