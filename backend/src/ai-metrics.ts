import type { Collection, Filter } from "mongodb";
import { balanceMilli, toUnits } from "./inventory-units.js";
import type { StockBalance } from "./inventory-units.js";
import { roundMinor } from "./sales-money.js";
import { dateFormatter, dayBoundary } from "./sales.js";
import type { WorkspaceScope } from "./workspace-auth.js";
import type { Database, Id, LocationDocument } from "./workspace-data.js";

export type SaleItem = {
  skuId: Id;
  productId?: Id;
  productName: string;
  skuCode: string;
  quantityMilli: number;
  lineTotalMinor: number;
  costPriceMinor?: number;
};

export type SplitPayment = {
  method: "cash" | "card" | "upi" | string;
  amountMinor: number;
};

export type Sale = {
  _id: Id;
  shopId: Id;
  locationId: Id;
  cashierUserId: Id;
  cashierName?: string;
  locationName: string;
  paymentMethod?: "cash" | "card" | "upi" | string;
  payments?: SplitPayment[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  refundedMinor: number;
  items: SaleItem[];
  createdAt: Date;
};

export type SkuDoc = {
  _id: Id;
  shopId: Id;
  productId: Id;
  skuCode: string;
  variantLabel?: string;
  sellingPriceMinor: number;
  costPriceMinor?: number;
  reorderLevel: number;
  isArchived?: boolean;
};

export type ProductDoc = {
  _id: Id;
  shopId: Id;
  name: string;
  category?: string;
  unit: string;
  isArchived?: boolean;
};

export type Period = { from: string; to: string; timeZone: string };
export type Scope = { locationId: string | null; locationName: string; userScoped: boolean };
export type Source = { label: string; url: string };
export type Popular = {
  skuId: Id;
  productName: string;
  skuCode: string;
  quantityMilli: number;
  revenueMinor: number;
};

export type PaymentMixRow = {
  payment: string;
  invoices: number;
  amountMinor: number;
};

export type DailyTrendRow = {
  date: string;
  invoices: number;
  netSalesMinor: number;
};

export type BranchComparisonRow = {
  locationId: string;
  locationName: string;
  invoices: number;
  netSales: number;
};

export type FastSellerLowStock = {
  skuId?: string;
  productName: string;
  skuCode: string;
  onHand: number;
  reorderLevel: number;
  daysOfStockRemaining?: number | null;
  suggestedReorderQty?: number;
  isEstimate?: boolean;
};

export type SlowStockItem = {
  skuId: string;
  productName: string;
  skuCode: string;
  onHand: number;
  unitsSoldLast30Days: number;
};

export type InventoryValueSummary = {
  costBasis: number | null;
  retailBasis: number;
  valuedSkuCount: number;
  totalStockedSkuCount: number;
  basisNote: string;
};

export type AIFigures = {
  currency: string;
  timeZone: string;
  currentPeriod: { from: string; to: string };
  previousPeriod: { from: string; to: string };
  current: {
    invoices: number;
    grossSales: number;
    netSales: number;
    refunded: number;
    discounts: number;
    tax: number;
    averageSale: number;
    costOfGoods: number | null;
    grossMargin: number | null;
    refundRatePercent: number | null;
  };
  previous: { invoices: number; netSales: number };
  salesChangePercent: number | null;
  topProducts: { productName: string; skuCode: string; unitsSold: number; revenue: number }[];
  dailyTrend?: { date: string; invoices: number; netSales: number }[];
  busiestDay: { date: string; invoices: number; netSales: number } | null;
  busiestHour: { hour: string; netSales: number } | null;
  fastSellersBelowReorder: FastSellerLowStock[];
  paymentMix?: { payment: string; invoices: number; amount: number }[];
  slowStock?: { count30DayZeroSales: number; items: SlowStockItem[] };
  inventoryValue?: InventoryValueSummary;
  branchComparison?: BranchComparisonRow[];
};

export type Answer = {
  answer: string;
  answerId?: string;
  promptVersion?: string;
  fallback?: boolean;
  figures?: AIFigures;
  period: Period;
  scope: Scope;
  sources: Source[];
  hasData: boolean;
};

export const REORDER_LEAD_TIME_DAYS = 7;
export const REORDER_SAFETY_DAYS = 7;
export const REORDER_TARGET_DAYS = 21;

export function addDays(value: string, days: number) {
  const date = new Date(value + "T00:00:00.000Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function dayCount(from: string, to: string) {
  return Math.round((Date.parse(to + "T00:00:00.000Z") - Date.parse(from + "T00:00:00.000Z")) / 86_400_000) + 1;
}

export function money(minor: number) {
  return Math.round(minor) / 100;
}

export function changePercent(current: number, previous: number) {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export function refundRatePercent(refundedMinor: number, netSalesMinor: number) {
  if (netSalesMinor <= 0) return null;
  return Math.round((refundedMinor / netSalesMinor) * 1000) / 10;
}

export function daysOfStockRemaining(onHandUnits: number, periodUnitsSold: number, periodDays: number): number | null {
  if (periodUnitsSold <= 0 || periodDays <= 0) return null;
  const avgDaily = periodUnitsSold / periodDays;
  if (avgDaily <= 0) return null;
  return Math.round((onHandUnits / avgDaily) * 10) / 10;
}

/**
 * Calculate estimated suggested reorder quantity using documented coverage rules:
 * - Target coverage = 21 days (7-day lead time + 7-day safety stock + 7-day cycle).
 * - Floor target = 2x configured SKU reorderLevel.
 * - Only triggered when onHand <= reorderLevel.
 */
export function suggestedReorderQuantity(
  onHandUnits: number,
  reorderLevel: number,
  periodUnitsSold: number,
  periodDays: number,
): number {
  if (onHandUnits > reorderLevel) return 0;
  const avgDaily = periodDays > 0 && periodUnitsSold > 0 ? periodUnitsSold / periodDays : 0;
  const demandTarget = avgDaily > 0 ? Math.ceil(avgDaily * REORDER_TARGET_DAYS) : 0;
  const minimumTarget = reorderLevel > 0 ? Math.ceil(reorderLevel * 2) : 1;
  const targetStock = Math.max(demandTarget, minimumTarget);
  return Math.max(0, Math.ceil(targetStock - onHandUnits));
}

export function hourLabel(hour: number) {
  return `${String(hour).padStart(2, "0")}:00–${String(hour).padStart(2, "0")}:59`;
}

/**
 * Pure Node reference calculation used to verify parity with MongoDB aggregation pipelines.
 */
export function summarize(sales: Sale[], seeCosts: boolean, zone: string) {
  let grossSalesMinor = 0;
  let discountMinor = 0;
  let taxMinor = 0;
  let netSalesMinor = 0;
  let refundedMinor = 0;
  let costMinor = 0;
  let hasCostData = false;
  const popular = new Map<string, Popular>();
  const daily = new Map<string, DailyTrendRow>();
  const hourly = new Map<number, number>();
  const paymentMap = new Map<string, { invoices: number; amountMinor: number }>();
  const dayFormat = dateFormatter(zone);
  const hourFormat = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", hourCycle: "h23" });

  for (const sale of sales) {
    grossSalesMinor += sale.subtotalMinor;
    discountMinor += sale.discountMinor;
    taxMinor += sale.taxMinor;
    netSalesMinor += sale.totalMinor;
    refundedMinor += sale.refundedMinor;
    for (const item of sale.items) {
      const key = item.skuId.toHexString();
      const aggregate = popular.get(key) ?? {
        skuId: item.skuId,
        productName: item.productName,
        skuCode: item.skuCode,
        quantityMilli: 0,
        revenueMinor: 0,
      };
      aggregate.quantityMilli += item.quantityMilli;
      aggregate.revenueMinor += item.lineTotalMinor;
      popular.set(key, aggregate);
      if (seeCosts && item.costPriceMinor !== undefined) {
        hasCostData = true;
        costMinor += roundMinor(item.costPriceMinor, item.quantityMilli, 1000);
      }
    }
    const date = dayFormat.format(sale.createdAt);
    const day = daily.get(date) ?? { date, invoices: 0, netSalesMinor: 0 };
    day.invoices += 1;
    day.netSalesMinor += sale.totalMinor;
    daily.set(date, day);

    const hour = Number(hourFormat.format(sale.createdAt));
    if (Number.isFinite(hour)) hourly.set(hour, (hourly.get(hour) ?? 0) + sale.totalMinor);

    if (Array.isArray(sale.payments) && sale.payments.length > 0) {
      const seenMethods = new Set<string>();
      for (const tender of sale.payments) {
        const method = tender.method || "unknown";
        const current = paymentMap.get(method) ?? { invoices: 0, amountMinor: 0 };
        if (!seenMethods.has(method)) {
          current.invoices += 1;
          seenMethods.add(method);
        }
        current.amountMinor += tender.amountMinor;
        paymentMap.set(method, current);
      }
    } else {
      const method = sale.paymentMethod || "unknown";
      const current = paymentMap.get(method) ?? { invoices: 0, amountMinor: 0 };
      current.invoices += 1;
      current.amountMinor += sale.totalMinor;
      paymentMap.set(method, current);
    }
  }

  const top = [...popular.values()]
    .sort((a, b) => b.quantityMilli - a.quantityMilli || b.revenueMinor - a.revenueMinor)
    .slice(0, 5);
  const dailyTrend = [...daily.values()].sort((a, b) => a.date.localeCompare(b.date));
  const busiestDay = [...daily.values()]
    .sort((a, b) => b.netSalesMinor - a.netSalesMinor || b.invoices - a.invoices || a.date.localeCompare(b.date))[0] ?? null;
  const busiestHourEntry = [...hourly.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  const busiestHour = busiestHourEntry
    ? { hour: hourLabel(busiestHourEntry[0]), netSalesMinor: busiestHourEntry[1] }
    : null;
  const paymentMix: PaymentMixRow[] = [...paymentMap.entries()]
    .map(([payment, stats]) => ({ payment, invoices: stats.invoices, amountMinor: stats.amountMinor }))
    .sort((a, b) => b.amountMinor - a.amountMinor);

  return {
    invoices: sales.length,
    grossSalesMinor,
    discountMinor,
    taxMinor,
    netSalesMinor,
    refundedMinor,
    averageSaleMinor: sales.length ? Math.round(netSalesMinor / sales.length) : 0,
    costMinor,
    hasCostData,
    top,
    dailyTrend,
    busiestDay,
    busiestHour,
    paymentMix,
  };
}

export type SummaryResult = ReturnType<typeof summarize>;

type FacetResult = {
  totals: {
    invoices: number;
    grossSalesMinor: number;
    discountMinor: number;
    taxMinor: number;
    netSalesMinor: number;
    refundedMinor: number;
  }[];
  costs: {
    hasCostData: number;
    costMinor: number;
  }[];
  popular: {
    _id: Id;
    productName: string;
    skuCode: string;
    quantityMilli: number;
    revenueMinor: number;
  }[];
  busiestDay: {
    _id: string;
    invoices: number;
    netSalesMinor: number;
  }[];
  dailyTrend: {
    _id: string;
    invoices: number;
    netSalesMinor: number;
  }[];
  busiestHour: {
    _id: number;
    netSalesMinor: number;
  }[];
  paymentMix: {
    _id: string;
    invoices: number;
    amountMinor: number;
  }[];
  branches: {
    _id: Id;
    locationName: string;
    invoices: number;
    netSalesMinor: number;
  }[];
};

/**
 * Build the MongoDB aggregation pipeline for a single reporting period.
 * Uses $match first so MongoDB uses the shopId/locationId/createdAt compound indexes,
 * and $facet so invoice-level sums are never multiplied by $unwind("$items").
 */
export function buildPeriodPipeline(
  filter: Filter<Sale>,
  seeCosts: boolean,
  zone: string,
  includeExtras = false,
) {
  return [
    { $match: filter },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              invoices: { $sum: 1 },
              grossSalesMinor: { $sum: "$subtotalMinor" },
              discountMinor: { $sum: "$discountMinor" },
              taxMinor: { $sum: "$taxMinor" },
              netSalesMinor: { $sum: "$totalMinor" },
              refundedMinor: { $sum: "$refundedMinor" },
            },
          },
        ],
        costs: seeCosts
          ? [
              { $unwind: "$items" },
              { $match: { "items.costPriceMinor": { $exists: true, $ne: null } } },
              {
                $group: {
                  _id: null,
                  hasCostData: { $sum: 1 },
                  costMinor: {
                    $sum: {
                      $trunc: {
                        $divide: [
                          { $add: [{ $multiply: ["$items.costPriceMinor", "$items.quantityMilli"] }, 500] },
                          1000,
                        ],
                      },
                    },
                  },
                },
              },
            ]
          : [],
        popular: [
          { $unwind: "$items" },
          {
            $group: {
              _id: "$items.skuId",
              productName: { $first: "$items.productName" },
              skuCode: { $first: "$items.skuCode" },
              quantityMilli: { $sum: "$items.quantityMilli" },
              revenueMinor: { $sum: "$items.lineTotalMinor" },
            },
          },
          { $sort: { quantityMilli: -1, revenueMinor: -1 } },
          { $limit: 5 },
        ],
        busiestDay: [
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: zone } },
              invoices: { $sum: 1 },
              netSalesMinor: { $sum: "$totalMinor" },
            },
          },
          { $sort: { netSalesMinor: -1, invoices: -1, _id: 1 } },
          { $limit: 1 },
        ],
        dailyTrend: includeExtras
          ? [
              {
                $group: {
                  _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: zone } },
                  invoices: { $sum: 1 },
                  netSalesMinor: { $sum: "$totalMinor" },
                },
              },
              { $sort: { _id: 1 } },
              { $limit: 90 },
            ]
          : [],
        busiestHour: [
          {
            $group: {
              _id: { $hour: { date: "$createdAt", timezone: zone } },
              netSalesMinor: { $sum: "$totalMinor" },
            },
          },
          { $sort: { netSalesMinor: -1, _id: 1 } },
          { $limit: 1 },
        ],
        paymentMix: includeExtras
          ? [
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
              { $sort: { amountMinor: -1 } },
            ]
          : [],
        branches: includeExtras
          ? [
              {
                $group: {
                  _id: "$locationId",
                  locationName: { $first: "$locationName" },
                  invoices: { $sum: 1 },
                  netSalesMinor: { $sum: "$totalMinor" },
                },
              },
              { $sort: { netSalesMinor: -1 } },
              { $limit: 20 },
            ]
          : [],
      },
    },
  ];
}

export async function aggregatePeriod(
  sales: Collection<Sale>,
  baseFilter: Filter<Sale>,
  periodStart: Date,
  periodEnd: Date,
  seeCosts: boolean,
  zone: string,
  includeExtras = false,
): Promise<SummaryResult & { branches: BranchComparisonRow[] }> {
  const filter: Filter<Sale> = {
    ...baseFilter,
    createdAt: { $gte: periodStart, $lt: periodEnd },
  };
  const pipeline = buildPeriodPipeline(filter, seeCosts, zone, includeExtras);
  const [facet] = await sales.aggregate<FacetResult>(pipeline).toArray();

  const totalRow = facet?.totals[0];
  const invoices = totalRow?.invoices ?? 0;
  const netSalesMinor = totalRow?.netSalesMinor ?? 0;
  const costRow = facet?.costs[0];
  const hasCostData = seeCosts && (costRow?.hasCostData ?? 0) > 0;
  const costMinor = hasCostData ? (costRow?.costMinor ?? 0) : 0;

  const top: Popular[] = (facet?.popular ?? []).map((item) => ({
    skuId: item._id,
    productName: item.productName,
    skuCode: item.skuCode,
    quantityMilli: item.quantityMilli,
    revenueMinor: item.revenueMinor,
  }));

  const dayRow = facet?.busiestDay[0];
  const busiestDay = dayRow
    ? { date: dayRow._id, invoices: dayRow.invoices, netSalesMinor: dayRow.netSalesMinor }
    : null;

  const hourRow = facet?.busiestHour[0];
  const busiestHour = hourRow && Number.isFinite(hourRow._id)
    ? { hour: hourLabel(hourRow._id), netSalesMinor: hourRow.netSalesMinor }
    : null;

  const dailyTrend: DailyTrendRow[] = (facet?.dailyTrend ?? []).map((d) => ({
    date: d._id,
    invoices: d.invoices,
    netSalesMinor: d.netSalesMinor,
  }));

  const paymentMix: PaymentMixRow[] = (facet?.paymentMix ?? []).map((p) => ({
    payment: p._id,
    invoices: p.invoices,
    amountMinor: p.amountMinor,
  }));

  const branches: BranchComparisonRow[] = (facet?.branches ?? []).map((b) => ({
    locationId: b._id.toHexString(),
    locationName: b.locationName,
    invoices: b.invoices,
    netSales: money(b.netSalesMinor),
  }));

  return {
    invoices,
    grossSalesMinor: totalRow?.grossSalesMinor ?? 0,
    discountMinor: totalRow?.discountMinor ?? 0,
    taxMinor: totalRow?.taxMinor ?? 0,
    netSalesMinor,
    refundedMinor: totalRow?.refundedMinor ?? 0,
    averageSaleMinor: invoices ? Math.round(netSalesMinor / invoices) : 0,
    costMinor,
    hasCostData,
    top,
    dailyTrend,
    busiestDay,
    busiestHour,
    paymentMix,
    branches,
  };
}

/**
 * Compute inventory metrics in application code:
 * - Fast sellers below reorder level (with days of stock remaining & suggested reorder qty)
 * - 30-day slow/dead stock (active stocked SKUs with 0 units sold in last 30 days)
 * - Inventory value (retail basis always; cost basis only when seeCosts is true)
 */
export async function computeInventoryMetrics(
  db: Database,
  scope: WorkspaceScope,
  location: LocationDocument | undefined,
  top: Popular[],
  periodDays: number,
  toDate: string,
  zone: string,
  seeCosts: boolean,
): Promise<{
  fastSellersBelowReorder: Required<FastSellerLowStock>[];
  slowStock: { count30DayZeroSales: number; items: SlowStockItem[] };
  inventoryValue: InventoryValueSummary;
}> {
  const locationFilter = location
    ? { locationId: location._id }
    : scope.role === "worker"
      ? { locationId: { $in: scope.assignedLocationIds } }
      : {};

  const slowFrom = addDays(toDate, -29);
  const slowStart = dayBoundary(slowFrom, zone, false);
  const slowEnd = dayBoundary(toDate, zone, true);

  const salesFilter: Filter<Sale> = {
    shopId: scope.shopId,
    ...locationFilter,
    ...(scope.role === "worker" && { cashierUserId: scope.userId }),
    createdAt: { $gte: slowStart, $lt: slowEnd },
  };

  const [balances, skus, products, soldLast30] = await Promise.all([
    db.collection<StockBalance>("inventoryBalances").find({ shopId: scope.shopId, ...locationFilter }).toArray(),
    db.collection<SkuDoc>("skus").find({ shopId: scope.shopId, isArchived: { $ne: true } }).toArray(),
    db.collection<ProductDoc>("products").find({ shopId: scope.shopId, isArchived: { $ne: true } }).toArray(),
    db.collection<Sale>("sales").aggregate<{ _id: Id; quantityMilli: number }>([
      { $match: salesFilter },
      { $unwind: "$items" },
      { $group: { _id: "$items.skuId", quantityMilli: { $sum: "$items.quantityMilli" } } },
    ]).toArray(),
  ]);

  const onHandBySku = new Map<string, number>();
  for (const balance of balances) {
    const key = balance.skuId.toHexString();
    onHandBySku.set(key, (onHandBySku.get(key) ?? 0) + balanceMilli(balance));
  }

  const skusById = new Map(skus.map((sku) => [sku._id.toHexString(), sku]));
  const productsById = new Map(products.map((p) => [p._id.toHexString(), p]));
  const sold30Map = new Map(soldLast30.map((row) => [row._id.toHexString(), row.quantityMilli]));

  const fastSellersBelowReorder: Required<FastSellerLowStock>[] = top.flatMap((product) => {
    const skuKey = product.skuId.toHexString();
    const sku = skusById.get(skuKey);
    if (!sku) return [];
    const onHandUnits = toUnits(onHandBySku.get(skuKey) ?? 0);
    if (onHandUnits > sku.reorderLevel) return [];
    const periodUnitsSold = toUnits(product.quantityMilli);
    return [{
      skuId: skuKey,
      productName: product.productName,
      skuCode: product.skuCode,
      onHand: onHandUnits,
      reorderLevel: sku.reorderLevel,
      daysOfStockRemaining: daysOfStockRemaining(onHandUnits, periodUnitsSold, periodDays),
      suggestedReorderQty: suggestedReorderQuantity(onHandUnits, sku.reorderLevel, periodUnitsSold, periodDays),
      isEstimate: true as const,
    }];
  });

  let retailBasisMinor = 0;
  let costBasisMinor = 0;
  let valuedSkuCount = 0;
  let totalStockedSkuCount = 0;
  const slowItems: SlowStockItem[] = [];

  for (const sku of skus) {
    const product = productsById.get(sku.productId.toHexString());
    if (!product) continue;
    const skuKey = sku._id.toHexString();
    const milli = onHandBySku.get(skuKey) ?? 0;
    if (milli <= 0) continue;

    totalStockedSkuCount += 1;
    retailBasisMinor += roundMinor(sku.sellingPriceMinor, milli, 1000);
    if (seeCosts && sku.costPriceMinor !== undefined) {
      valuedSkuCount += 1;
      costBasisMinor += roundMinor(sku.costPriceMinor, milli, 1000);
    }

    const sold30 = sold30Map.get(skuKey) ?? 0;
    if (sold30 <= 0) {
      slowItems.push({
        skuId: skuKey,
        productName: sku.variantLabel ? `${product.name} (${sku.variantLabel})` : product.name,
        skuCode: sku.skuCode,
        onHand: toUnits(milli),
        unitsSoldLast30Days: 0,
      });
    }
  }

  slowItems.sort((a, b) => b.onHand - a.onHand || a.skuCode.localeCompare(b.skuCode));

  return {
    fastSellersBelowReorder,
    slowStock: {
      count30DayZeroSales: slowItems.length,
      items: slowItems.slice(0, 10),
    },
    inventoryValue: {
      costBasis: seeCosts && valuedSkuCount > 0 ? money(costBasisMinor) : null,
      retailBasis: money(retailBasisMinor),
      valuedSkuCount: seeCosts ? valuedSkuCount : 0,
      totalStockedSkuCount,
      basisNote: seeCosts
        ? "Cost basis uses recorded SKU cost price (where set); retail basis uses current selling price."
        : "Retail basis uses current selling price; cost basis requires cost-view permission.",
    },
  };
}

/**
 * Build the structured figures object from trusted application calculations.
 */
export function buildFigures(params: {
  currency: string;
  zone: string;
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  current: SummaryResult & { branches?: BranchComparisonRow[] };
  previous: SummaryResult;
  inventory: Awaited<ReturnType<typeof computeInventoryMetrics>>;
}): AIFigures {
  const { currency, zone, from, to, previousFrom, previousTo, current, previous, inventory } = params;
  return {
    currency,
    timeZone: zone,
    currentPeriod: { from, to },
    previousPeriod: { from: previousFrom, to: previousTo },
    current: {
      invoices: current.invoices,
      grossSales: money(current.grossSalesMinor),
      netSales: money(current.netSalesMinor),
      refunded: money(current.refundedMinor),
      discounts: money(current.discountMinor),
      tax: money(current.taxMinor),
      averageSale: money(current.averageSaleMinor),
      costOfGoods: current.hasCostData ? money(current.costMinor) : null,
      grossMargin: current.hasCostData ? money(current.netSalesMinor - current.costMinor) : null,
      refundRatePercent: refundRatePercent(current.refundedMinor, current.netSalesMinor),
    },
    previous: {
      invoices: previous.invoices,
      netSales: money(previous.netSalesMinor),
    },
    salesChangePercent: changePercent(current.netSalesMinor, previous.netSalesMinor),
    topProducts: current.top.map((product) => ({
      productName: product.productName,
      skuCode: product.skuCode,
      unitsSold: toUnits(product.quantityMilli),
      revenue: money(product.revenueMinor),
    })),
    dailyTrend: current.dailyTrend.map((d) => ({
      date: d.date,
      invoices: d.invoices,
      netSales: money(d.netSalesMinor),
    })),
    busiestDay: current.busiestDay
      ? {
          date: current.busiestDay.date,
          invoices: current.busiestDay.invoices,
          netSales: money(current.busiestDay.netSalesMinor),
        }
      : null,
    busiestHour: current.busiestHour
      ? {
          hour: current.busiestHour.hour,
          netSales: money(current.busiestHour.netSalesMinor),
        }
      : null,
    fastSellersBelowReorder: inventory.fastSellersBelowReorder,
    paymentMix: current.paymentMix.map((p) => ({
      payment: p.payment,
      invoices: p.invoices,
      amount: money(p.amountMinor),
    })),
    slowStock: inventory.slowStock,
    inventoryValue: inventory.inventoryValue,
    branchComparison: current.branches ?? [],
  };
}

/**
 * Generate a deterministic plain-text fallback summary using ONLY application-calculated figures.
 */
export function generateFallbackSummary(params: {
  figures: AIFigures;
  seeCosts: boolean;
  locationName: string;
  scopeRole: string;
  period: Period;
  scope: Scope;
  sources: Source[];
  answerId?: string;
  promptVersion?: string;
}): Answer {
  const { figures, seeCosts, locationName, scopeRole, period, scope, sources, answerId, promptVersion } = params;
  const { current, previous, currency, timeZone, currentPeriod, salesChangePercent: change } = figures;
  const hasPrevious = previous.invoices > 0;
  const parts: string[] = [];

  parts.push(`${locationName} · ${currentPeriod.from} to ${currentPeriod.to} (${timeZone})`);
  parts.push(`Scope: ${scopeRole === "worker" ? "Your sales at assigned locations" : "Shop-wide"}`);

  parts.push(
    `${current.invoices} invoice${current.invoices !== 1 ? "s" : ""}, ` +
    `gross ${current.grossSales} ${currency}, ` +
    `net ${current.netSales} ${currency}` +
    `${hasPrevious && change !== null ? ` (${change >= 0 ? "+" : ""}${change}% vs prior period)` : ""}`,
  );
  parts.push(`Refunds: ${current.refunded} ${currency}${current.refundRatePercent !== null ? ` (${current.refundRatePercent}%)` : ""}`);
  parts.push(`Discounts: ${current.discounts} ${currency}`);
  parts.push(`Tax: ${current.tax} ${currency}`);
  if (seeCosts && current.costOfGoods !== null && current.grossMargin !== null) {
    parts.push(`Cost of goods: ${current.costOfGoods} ${currency}, Gross margin: ${current.grossMargin} ${currency}`);
  }
  parts.push(`Average sale: ${current.averageSale} ${currency}`);

  if (figures.topProducts.length > 0) {
    const topNames = figures.topProducts
      .slice(0, 3)
      .map((p) => `${p.productName} (${p.unitsSold} units, ${p.revenue} ${currency})`)
      .join("; ");
    parts.push(`Top sellers: ${topNames}`);
  }

  if (figures.busiestDay) {
    parts.push(
      `Busiest day: ${figures.busiestDay.date} (${figures.busiestDay.invoices} invoices, ${figures.busiestDay.netSales} ${currency})`,
    );
  }

  if (figures.busiestHour) {
    parts.push(`Busiest hour: ${figures.busiestHour.hour} (${figures.busiestHour.netSales} ${currency})`);
  }

  if (figures.fastSellersBelowReorder.length > 0) {
    const names = figures.fastSellersBelowReorder
      .slice(0, 3)
      .map((l) =>
        `${l.productName} (${l.onHand} on hand, reorder ${l.reorderLevel}` +
        (l.daysOfStockRemaining === undefined ? "" : l.daysOfStockRemaining === null ? ", ∞" : `, ${l.daysOfStockRemaining}d left`) +
        (l.suggestedReorderQty === undefined ? "" : `, est. reorder ${l.suggestedReorderQty}`) + ")",
      )
      .join("; ");
    parts.push(`Fast sellers below reorder: ${names}`);
  } else if (figures.topProducts.length > 0) {
    parts.push("No fast sellers below reorder level");
  }

  if (hasPrevious && change !== null) {
    parts.push(`Sales ${change >= 0 ? "up" : "down"} ${Math.abs(change)}% versus the prior period`);
  }

  const answerText = parts.join(". ") + ".";

  return {
    answer: answerText.slice(0, 4000),
    ...(answerId && { answerId }),
    ...(promptVersion && { promptVersion }),
    fallback: true,
    figures,
    period,
    scope,
    sources,
    hasData: true,
  };
}
