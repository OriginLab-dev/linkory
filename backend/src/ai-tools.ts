import type { Filter } from "mongodb";
import { balanceMilli, toUnits } from "./inventory-units.js";
import type { StockBalance } from "./inventory-units.js";
import { dayBoundary } from "./sales.js";
import { AuthError } from "./workspace-auth.js";
import type { WorkspaceScope } from "./workspace-auth.js";
import { invalid, resolveLocation, text } from "./workspace-data.js";
import type { Database, Id, LocationDocument } from "./workspace-data.js";
import {
  dayCount,
  daysOfStockRemaining,
  money,
  type ProductDoc,
  type Sale,
  type SkuDoc,
} from "./ai-metrics.js";

export type ToolName =
  | "sales_by_category"
  | "sales_by_cashier"
  | "payment_mix"
  | "slow_movers"
  | "returns_refunds";

export const ALLOWED_TOOLS = new Set<ToolName>([
  "sales_by_category",
  "sales_by_cashier",
  "payment_mix",
  "slow_movers",
  "returns_refunds",
]);

export type ToolArgs = {
  from: string;
  to: string;
  locationId?: string;
  category?: string;
  limit?: number;
};

export type ToolResult =
  | {
      type: "sales_by_category";
      data: { category: string; invoices: number; netSales: number; unitsSold: number }[];
    }
  | {
      type: "sales_by_cashier";
      data: { cashierName: string; invoices: number; netSales: number }[];
    }
  | {
      type: "payment_mix";
      data: { payment: string; invoices: number; amount: number }[];
    }
  | {
      type: "slow_movers";
      data: {
        productName: string;
        skuCode: string;
        unitsSold: number;
        onHand: number;
        daysOfStockRemaining: number | null;
      }[];
    }
  | {
      type: "returns_refunds";
      data: { invoiceNumber: string; date: string; refunded: number; reason: string }[];
    };

type SaleReturn = {
  _id: Id;
  shopId: Id;
  saleId: Id;
  invoiceNumber: string;
  items: { skuId: Id; quantityMilli: number; condition: "sellable" | "damaged"; reason: string; refundMinor: number }[];
  refundTotalMinor: number;
  createdAt: Date;
};

const MAX_TOOL_RANGE_DAYS = 366;

export const AI_TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "sales_by_category",
      description: "Get aggregated sales breakdown by product category within the user's permitted scope.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          from: { type: "string", description: "Start date (YYYY-MM-DD)" },
          to: { type: "string", description: "End date (YYYY-MM-DD)" },
          locationId: { type: "string", description: "Optional 24-hex-char location ID" },
          category: { type: "string", description: "Optional category name filter" },
          limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
        },
        required: ["from", "to"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sales_by_cashier",
      description: "Get aggregated sales breakdown by cashier (owner role only).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          from: { type: "string", description: "Start date (YYYY-MM-DD)" },
          to: { type: "string", description: "End date (YYYY-MM-DD)" },
          locationId: { type: "string", description: "Optional 24-hex-char location ID" },
          limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
        },
        required: ["from", "to"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "payment_mix",
      description: "Get aggregated payment method breakdown (cash, card, UPI).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          from: { type: "string", description: "Start date (YYYY-MM-DD)" },
          to: { type: "string", description: "End date (YYYY-MM-DD)" },
          locationId: { type: "string", description: "Optional 24-hex-char location ID" },
        },
        required: ["from", "to"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "slow_movers",
      description: "Get stocked products with low or zero sales in the date range.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          from: { type: "string", description: "Start date (YYYY-MM-DD)" },
          to: { type: "string", description: "End date (YYYY-MM-DD)" },
          locationId: { type: "string", description: "Optional 24-hex-char location ID" },
          limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
        },
        required: ["from", "to"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "returns_refunds",
      description: "Get aggregated returns and refunds (no customer personal details).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          from: { type: "string", description: "Start date (YYYY-MM-DD)" },
          to: { type: "string", description: "End date (YYYY-MM-DD)" },
          locationId: { type: "string", description: "Optional 24-hex-char location ID" },
          limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
        },
        required: ["from", "to"],
      },
    },
  },
] as const;

function cleanText(value: string, maxLen: number) {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) out += ch;
  }
  return out.trim().slice(0, maxLen);
}

/**
 * Validate untrusted tool arguments before any database query runs.
 */
export function validateToolArgs(toolName: string, rawArgs: unknown, zone: string): { tool: ToolName; args: ToolArgs } {
  if (!ALLOWED_TOOLS.has(toolName as ToolName)) {
    throw new AuthError(400, "INVALID_TOOL", "Requested report tool is not supported.");
  }
  const tool = toolName as ToolName;
  if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) {
    invalid("toolArgs", "Tool arguments must be an object.");
  }
  const obj = rawArgs as Record<string, unknown>;
  const allowedKeys = new Set(["from", "to", "locationId", "limit", ...(tool === "sales_by_category" ? ["category"] : [])]);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      invalid("toolArgs", `Unexpected tool argument: ${key}`);
    }
  }

  const from = text(obj.from, "from", "start date", 10);
  const to = text(obj.to, "to", "end date", 10);
  if (from > to) invalid("date", "The end date must be on or after the start date.");
  dayBoundary(from, zone, false);
  dayBoundary(to, zone, true);
  if (dayCount(from, to) > MAX_TOOL_RANGE_DAYS) {
    invalid("date", "Choose a date range of up to one year.");
  }

  let locationId: string | undefined;
  if (obj.locationId !== undefined && obj.locationId !== null && obj.locationId !== "") {
    if (typeof obj.locationId !== "string" || !/^[a-f0-9]{24}$/i.test(obj.locationId)) {
      invalid("locationId", "Choose a valid location.");
    }
    locationId = obj.locationId;
  }

  let category: string | undefined;
  if (tool === "sales_by_category" && obj.category !== undefined && obj.category !== null && obj.category !== "") {
    category = text(obj.category, "category", "category", 80);
  }

  let limit: number | undefined;
  if (obj.limit !== undefined && obj.limit !== null) {
    if (typeof obj.limit !== "number" || !Number.isInteger(obj.limit)) {
      invalid("limit", "Limit must be an integer.");
    }
    const maxLimit = tool === "slow_movers" || tool === "returns_refunds" ? 50 : 20;
    limit = Math.max(1, Math.min(maxLimit, obj.limit));
  }

  return {
    tool,
    args: {
      from,
      to,
      ...(locationId !== undefined && { locationId }),
      ...(category !== undefined && { category }),
      ...(limit !== undefined && { limit }),
    },
  };
}

/**
 * Execute a whitelisted, scoped report tool using validated arguments.
 */
export async function executeTool(
  db: Database,
  scope: WorkspaceScope,
  rawToolName: string,
  rawArgs: unknown,
  defaultLocation: LocationDocument | undefined,
  zone: string,
): Promise<ToolResult> {
  const { tool, args } = validateToolArgs(rawToolName, rawArgs, zone);

  const locationId = args.locationId ?? defaultLocation?._id;
  const effectiveLocation = locationId ? await resolveLocation(db, scope, locationId) : undefined;

  const locationFilter = effectiveLocation
    ? { locationId: effectiveLocation._id }
    : scope.role === "worker"
      ? { locationId: { $in: scope.assignedLocationIds } }
      : {};

  const fromBound = dayBoundary(args.from, zone, false);
  const toBound = dayBoundary(args.to, zone, true);
  const saleFilter: Filter<Sale> = {
    shopId: scope.shopId,
    ...locationFilter,
    ...(scope.role === "worker" && { cashierUserId: scope.userId }),
    createdAt: { $gte: fromBound, $lt: toBound },
  };

  const sales = db.collection<Sale>("sales");
  const returns = db.collection<SaleReturn>("saleReturns");
  const skus = db.collection<SkuDoc>("skus");
  const products = db.collection<ProductDoc>("products");
  const balances = db.collection<StockBalance>("inventoryBalances");

  if (tool === "sales_by_category") {
    const limit = args.limit ?? 10;
    const categoryRegex = args.category
      ? new RegExp(`^${args.category.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i")
      : undefined;

    const data = await sales.aggregate<{
      category: string;
      invoices: number;
      netSalesMinor: number;
      quantityMilli: number;
    }>([
      { $match: saleFilter },
      { $unwind: "$items" },
      {
        $lookup: {
          from: "skus",
          let: { skuId: "$items.skuId" },
          pipeline: [
            { $match: { $expr: { $and: [{ $eq: ["$_id", "$$skuId"] }, { $eq: ["$shopId", scope.shopId] }] } } },
            { $project: { productId: 1 } },
          ],
          as: "skuInfo",
        },
      },
      {
        $set: {
          resolvedProductId: { $ifNull: ["$items.productId", { $first: "$skuInfo.productId" }] },
        },
      },
      {
        $lookup: {
          from: "products",
          let: { productId: "$resolvedProductId" },
          pipeline: [
            { $match: { $expr: { $and: [{ $eq: ["$_id", "$$productId"] }, { $eq: ["$shopId", scope.shopId] }] } } },
            { $project: { category: 1 } },
          ],
          as: "productInfo",
        },
      },
      {
        $set: {
          category: { $ifNull: [{ $first: "$productInfo.category" }, "Uncategorized"] },
        },
      },
      ...(categoryRegex ? [{ $match: { category: categoryRegex } }] : []),
      {
        $group: {
          _id: "$category",
          invoices: { $addToSet: "$_id" },
          netSalesMinor: { $sum: "$items.lineTotalMinor" },
          quantityMilli: { $sum: "$items.quantityMilli" },
        },
      },
      {
        $project: {
          _id: 0,
          category: "$_id",
          invoices: { $size: "$invoices" },
          netSalesMinor: 1,
          quantityMilli: 1,
        },
      },
      { $sort: { netSalesMinor: -1, category: 1 } },
      { $limit: limit },
    ]).toArray();

    return {
      type: "sales_by_category",
      data: data.map((d) => ({
        category: cleanText(d.category || "Uncategorized", 80),
        invoices: d.invoices,
        netSales: money(d.netSalesMinor),
        unitsSold: toUnits(d.quantityMilli),
      })),
    };
  }

  if (tool === "sales_by_cashier") {
    if (scope.role !== "owner") {
      throw new AuthError(403, "FORBIDDEN", "Only shop owners can view sales by cashier.");
    }
    const limit = args.limit ?? 10;
    const data = await sales.aggregate<{ cashierName: string; invoices: number; netSalesMinor: number }>([
      { $match: saleFilter },
      {
        $group: {
          _id: { $ifNull: ["$cashierName", "Unknown"] },
          invoices: { $sum: 1 },
          netSalesMinor: { $sum: "$totalMinor" },
        },
      },
      { $project: { _id: 0, cashierName: "$_id", invoices: 1, netSalesMinor: 1 } },
      { $sort: { netSalesMinor: -1, cashierName: 1 } },
      { $limit: limit },
    ]).toArray();

    return {
      type: "sales_by_cashier",
      data: data.map((d) => ({
        cashierName: cleanText(d.cashierName || "Unknown", 80),
        invoices: d.invoices,
        netSales: money(d.netSalesMinor),
      })),
    };
  }

  if (tool === "payment_mix") {
    const data = await sales.aggregate<{ payment: string; invoices: number; amountMinor: number }>([
      { $match: saleFilter },
      {
        $project: {
          tenders: {
            $cond: [
              { $gt: [{ $size: { $ifNull: ["$payments", []] } }, 0] },
              "$payments",
              [{ method: { $ifNull: ["$paymentMethod", "unknown"] }, amountMinor: "$totalMinor" }],
            ],
          },
        },
      },
      { $unwind: "$tenders" },
      {
        $group: {
          _id: { saleId: "$_id", method: { $ifNull: ["$tenders.method", "unknown"] } },
          amountMinor: { $sum: "$tenders.amountMinor" },
        },
      },
      {
        $group: {
          _id: "$_id.method",
          invoices: { $sum: 1 },
          amountMinor: { $sum: "$amountMinor" },
        },
      },
      { $project: { _id: 0, payment: "$_id", invoices: 1, amountMinor: 1 } },
      { $sort: { amountMinor: -1, payment: 1 } },
    ]).toArray();

    return {
      type: "payment_mix",
      data: data.map((d) => ({
        payment: cleanText(d.payment || "unknown", 24),
        invoices: d.invoices,
        amount: money(d.amountMinor),
      })),
    };
  }

  if (tool === "slow_movers") {
    const limit = args.limit ?? 20;
    const periodDays = dayCount(args.from, args.to);
    const [salesData, allSkus, allProducts, balanceDocs] = await Promise.all([
      sales.aggregate<{ _id: Id; quantityMilli: number }>([
        { $match: saleFilter },
        { $unwind: "$items" },
        { $group: { _id: "$items.skuId", quantityMilli: { $sum: "$items.quantityMilli" } } },
      ]).toArray(),
      skus.find({ shopId: scope.shopId, isArchived: { $ne: true } }).toArray(),
      products.find({ shopId: scope.shopId, isArchived: { $ne: true } }).toArray(),
      balances.find({ shopId: scope.shopId, ...locationFilter }).toArray(),
    ]);

    const soldMap = new Map(salesData.map((s) => [s._id.toHexString(), s.quantityMilli]));
    const productMap = new Map(allProducts.map((p) => [p._id.toHexString(), p]));
    const onHandMap = new Map<string, number>();
    for (const b of balanceDocs) {
      const key = b.skuId.toHexString();
      onHandMap.set(key, (onHandMap.get(key) ?? 0) + balanceMilli(b));
    }

    const results = allSkus
      .flatMap((sku) => {
        const product = productMap.get(sku.productId.toHexString());
        if (!product) return [];
        const skuKey = sku._id.toHexString();
        const onHandUnits = toUnits(onHandMap.get(skuKey) ?? 0);
        if (onHandUnits <= 0) return [];
        const unitsSold = toUnits(soldMap.get(skuKey) ?? 0);
        const name = sku.variantLabel ? `${product.name} (${sku.variantLabel})` : product.name;
        return [{
          productName: cleanText(name, 120),
          skuCode: cleanText(sku.skuCode, 80),
          unitsSold,
          onHand: onHandUnits,
          daysOfStockRemaining: daysOfStockRemaining(onHandUnits, unitsSold, periodDays),
        }];
      })
      .sort((a, b) => a.unitsSold - b.unitsSold || b.onHand - a.onHand || a.skuCode.localeCompare(b.skuCode))
      .slice(0, limit);

    return { type: "slow_movers", data: results };
  }

  // returns_refunds: always join parent sale so locationId & worker cashierUserId scoping are strictly enforced.
  const limit = args.limit ?? 20;
  const scopedSaleMatch: Record<string, unknown> = {
    $expr: {
      $and: [
        { $eq: ["$_id", "$$saleId"] },
        { $eq: ["$shopId", scope.shopId] },
        ...(effectiveLocation ? [{ $eq: ["$locationId", effectiveLocation._id] }] : []),
        ...(scope.role === "worker"
          ? [
              { $eq: ["$cashierUserId", scope.userId] },
              { $in: ["$locationId", scope.assignedLocationIds] },
            ]
          : []),
      ],
    },
  };

  const returnsData = await returns.aggregate<{
    invoiceNumber: string;
    date: string;
    refundTotalMinor: number;
    reasons: string[];
  }>([
    { $match: { shopId: scope.shopId, createdAt: { $gte: fromBound, $lt: toBound } } },
    {
      $lookup: {
        from: "sales",
        let: { saleId: "$saleId" },
        pipeline: [{ $match: scopedSaleMatch }, { $project: { _id: 1 } }],
        as: "parentSale",
      },
    },
    { $match: { "parentSale.0": { $exists: true } } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $limit: limit },
    {
      $project: {
        _id: 0,
        invoiceNumber: 1,
        date: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: zone } },
        refundTotalMinor: 1,
        reasons: "$items.reason",
      },
    },
  ]).toArray();

  return {
    type: "returns_refunds",
    data: returnsData.map((r) => ({
      invoiceNumber: cleanText(r.invoiceNumber, 40),
      date: r.date,
      refunded: money(r.refundTotalMinor),
      reason: cleanText(r.reasons.filter(Boolean).join("; "), 200),
    })),
  };
}
