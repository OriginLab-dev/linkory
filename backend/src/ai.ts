import { createHash } from "node:crypto";
import { Router } from "express";
import type { Collection, Filter } from "mongodb";
import { balanceMilli, toUnits } from "./inventory-units.js";
import type { StockBalance } from "./inventory-units.js";
import { roundMinor } from "./sales-money.js";
import { dateFormatter, dayBoundary } from "./sales.js";
import { AuthError } from "./workspace-auth.js";
import type { RequireAuth, WorkspaceScope } from "./workspace-auth.js";
import { costAllowed, invalid, isDuplicateKey, record, resolveLocation, text } from "./workspace-data.js";
import type { Database, Id, LocationDocument } from "./workspace-data.js";

type SaleItem = {
  skuId: Id; productName: string; skuCode: string; quantityMilli: number;
  lineTotalMinor: number; costPriceMinor?: number;
};
type Sale = {
  _id: Id; shopId: Id; locationId: Id; cashierUserId: Id; locationName: string;
  subtotalMinor: number; discountMinor: number; taxMinor: number; totalMinor: number;
  refundedMinor: number; items: SaleItem[]; createdAt: Date;
};
type Sku = { _id: Id; shopId: Id; skuCode: string; reorderLevel: number; isArchived?: boolean };
type Shop = { _id: Id; displayName?: string; currency?: string; timeZone?: string };
type Period = { from: string; to: string; timeZone: string };
type Scope = { locationId: string | null; locationName: string; userScoped: boolean };
type Source = { label: string; url: string };
type Answer = { answer: string; period: Period; scope: Scope; sources: Source[]; hasData: boolean };
type Completion = { choices?: { message?: { content?: string } }[] };
type Popular = { skuId: Id; productName: string; skuCode: string; quantityMilli: number; revenueMinor: number };
type AIUsage = { _id: string; count: number; expiresAt: Date };
type CachedAnswer = { _id: string; expiresAt: Date; answer: Answer };

const cacheLifetime = 5 * 60 * 1000;
const maxRangeDays = 366;
const questionDailyLimit = 10;
const summaryDailyLimit = 30;
const usageLifetime = 48 * 60 * 60 * 1000;
const defaultModel = "nvidia/nemotron-3.5-lightning-30b-a3b";
// Must stay character-for-character identical to summaryQuestion in frontend/src/AI.tsx.
export const summaryQuestion = "Summarize this week. Mention the top sellers, the busiest day and time, the sales change versus last week, and any fast sellers below reorder level.";

function addDays(value: string, days: number) {
  const date = new Date(value + "T00:00:00.000Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function dayCount(from: string, to: string) {
  return Math.round((Date.parse(to + "T00:00:00.000Z") - Date.parse(from + "T00:00:00.000Z")) / 86_400_000) + 1;
}

function money(minor: number) {
  return Math.round(minor) / 100;
}

function changePercent(current: number, previous: number) {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function hourLabel(hour: number) {
  return `${String(hour).padStart(2, "0")}:00–${String(hour).padStart(2, "0")}:59`;
}

function summarize(sales: Sale[], seeCosts: boolean, zone: string) {
  let grossSalesMinor = 0;
  let discountMinor = 0;
  let taxMinor = 0;
  let netSalesMinor = 0;
  let refundedMinor = 0;
  let costMinor = 0;
  let hasCostData = false;
  const popular = new Map<string, Popular>();
  const daily = new Map<string, { date: string; invoices: number; netSalesMinor: number }>();
  const hourly = new Map<number, number>();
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
        skuId: item.skuId, productName: item.productName, skuCode: item.skuCode,
        quantityMilli: 0, revenueMinor: 0,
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
  }

  const top = [...popular.values()]
    .sort((a, b) => b.quantityMilli - a.quantityMilli || b.revenueMinor - a.revenueMinor)
    .slice(0, 5);
  const busiestDay = [...daily.values()]
    .sort((a, b) => b.netSalesMinor - a.netSalesMinor || b.invoices - a.invoices)[0] ?? null;
  const busiestHourEntry = [...hourly.entries()].sort((a, b) => b[1] - a[1])[0];
  const busiestHour = busiestHourEntry
    ? { hour: hourLabel(busiestHourEntry[0]), netSalesMinor: busiestHourEntry[1] }
    : null;

  return {
    invoices: sales.length, grossSalesMinor, discountMinor, taxMinor, netSalesMinor, refundedMinor,
    averageSaleMinor: sales.length ? Math.round(netSalesMinor / sales.length) : 0,
    costMinor, hasCostData, top, busiestDay, busiestHour,
  };
}

async function fastSellersBelowReorder(
  db: Database, scope: WorkspaceScope, location: LocationDocument | undefined, top: Popular[],
) {
  if (!top.length) return [];
  const skuIds = top.map(({ skuId }) => skuId);
  const locationFilter = location ? { locationId: location._id } :
    scope.role === "worker" ? { locationId: { $in: scope.assignedLocationIds } } : {};
  const balanceFilter: Filter<StockBalance> = { shopId: scope.shopId, skuId: { $in: skuIds }, ...locationFilter };
  const [balances, skus] = await Promise.all([
    db.collection<StockBalance>("inventoryBalances").find(balanceFilter).toArray(),
    db.collection<Sku>("skus").find({ shopId: scope.shopId, _id: { $in: skuIds }, isArchived: { $ne: true } }).toArray(),
  ]);
  const onHand = new Map<string, number>();
  for (const balance of balances) {
    const key = balance.skuId.toHexString();
    onHand.set(key, (onHand.get(key) ?? 0) + balanceMilli(balance));
  }
  const skusById = new Map(skus.map((sku) => [sku._id.toHexString(), sku]));
  return top.flatMap((product) => {
    const sku = skusById.get(product.skuId.toHexString());
    if (!sku) return [];
    const quantity = toUnits(onHand.get(product.skuId.toHexString()) ?? 0);
    if (quantity > sku.reorderLevel) return [];
    return [{
      productName: product.productName, skuCode: product.skuCode,
      onHand: quantity, reorderLevel: sku.reorderLevel,
    }];
  });
}

function unavailable() {
  return new AuthError(503, "AI_UNAVAILABLE", "AI insights are temporarily unavailable. Try again later.");
}

function limitReached(label: string) {
  return new AuthError(429, "AI_DAILY_LIMIT", `You have reached today's AI ${label} limit. Try again tomorrow.`);
}

// One atomic update keeps the daily counter accurate when requests arrive together. An existing
// counter at the limit no longer matches the filter, so the upsert collides with its own _id and
// MongoDB reports a duplicate key instead of inserting a second document. A collision on the very
// first request of the day means another request inserted the counter first, so retry once against
// that document; a second collision is a real limit.
async function reserveUse(usage: Collection<AIUsage>, id: string, max: number, label: string) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const updated = await usage.findOneAndUpdate(
        { _id: id, count: { $lt: max } },
        { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(Date.now() + usageLifetime) } },
        { upsert: true, returnDocument: "after" },
      );
      if (updated) return;
      throw limitReached(label);
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      if (attempt > 0) throw limitReached(label);
    }
  }
}

// A refund must never replace the provider error the caller reports, so it stays silent.
async function releaseUse(usage: Collection<AIUsage>, id: string) {
  try {
    await usage.updateOne({ _id: id, count: { $gt: 0 } }, { $inc: { count: -1 } });
  } catch {
    // The counter expires on its own; a failed refund cannot fail the request again.
  }
}

export async function createAIRouter(db: Database, requireAuth: RequireAuth) {
  const router = Router();
  const sales = db.collection<Sale>("sales");
  const shops = db.collection<Shop>("shops");
  const locations = db.collection<LocationDocument>("locations");
  const aiUsage = db.collection<AIUsage>("aiUsage");
  const aiCache = db.collection<CachedAnswer>("aiCache");
  // The TTL index only removes expired answers eventually, so every read also excludes them.
  await aiCache.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

  async function readCache(key: string) {
    const hit = await aiCache.findOne({ _id: key, expiresAt: { $gt: new Date() } });
    return hit?.answer;
  }

  async function writeCache(key: string, value: Answer) {
    await aiCache.replaceOne(
      { _id: key },
      { expiresAt: new Date(Date.now() + cacheLifetime), answer: value },
      { upsert: true },
    );
  }

  router.post("/ai/ask", requireAuth({ anyPermission: ["aiInsights"] }), async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const body = record(req.body);
    const question = text(body.question, "question", "question", 300);
    const requestedPeriod = text(body.period, "period", "period", 10, false) || "week";
    if (requestedPeriod !== "week" && requestedPeriod !== "month" && requestedPeriod !== "custom") {
      invalid("period", "Choose this week, this month, or a custom date range.");
    }

    const shop = await shops.findOne({ _id: scope.shopId });
    const zone = shop?.timeZone ?? "Asia/Kolkata";
    const currency = shop?.currency ?? "INR";
    const today = dateFormatter(zone).format(new Date());
    let from: string;
    let to: string;
    if (requestedPeriod === "custom") {
      from = text(body.from, "from", "start date", 10);
      to = text(body.to, "to", "end date", 10);
      if (from > to) invalid("date", "The end date must be on or after the start date.");
      dayBoundary(from, zone, false);
      dayBoundary(to, zone, true);
      if (dayCount(from, to) > maxRangeDays) invalid("date", "Choose a date range of up to one year.");
    } else if (requestedPeriod === "month") {
      from = today.slice(0, 8) + "01";
      to = today;
    } else {
      from = addDays(today, -6);
      to = today;
    }

    const location = body.locationId === undefined || body.locationId === ""
      ? undefined : await resolveLocation(db, scope, body.locationId);
    const days = dayCount(from, to);
    const previousTo = addDays(from, -1);
    const previousFrom = addDays(previousTo, -(days - 1));
    const currentFromBound = dayBoundary(from, zone, false);
    const filter: Filter<Sale> = {
      shopId: scope.shopId,
      createdAt: { $gte: dayBoundary(previousFrom, zone, false), $lt: dayBoundary(to, zone, true) },
    };
    if (location) filter.locationId = location._id;
    else if (scope.role === "worker") filter.locationId = { $in: scope.assignedLocationIds };
    if (scope.role === "worker") filter.cashierUserId = scope.userId;
    const allSales = await sales.find(filter).sort({ createdAt: 1, _id: 1 }).toArray();
    const currentSales = allSales.filter((sale) => sale.createdAt >= currentFromBound);
    const previousSales = allSales.filter((sale) => sale.createdAt < currentFromBound);

    const seeCosts = costAllowed(scope);
    const current = summarize(currentSales, seeCosts, zone);
    const previous = summarize(previousSales, seeCosts, zone);
    const lowStock = await fastSellersBelowReorder(db, scope, location, current.top);

    let locationName = "All locations";
    let scopeLocationId: string | null = null;
    if (location) {
      locationName = location.name;
      scopeLocationId = location._id.toHexString();
    } else if (scope.role === "worker") {
      const assigned = await locations.find({
        shopId: scope.shopId, _id: { $in: scope.assignedLocationIds },
      }).sort({ isMain: -1, name: 1 }).toArray();
      locationName = assigned.length === 1 ? assigned[0]!.name : assigned.length ? "Your assigned locations" : "No assigned location";
      if (assigned.length === 1) scopeLocationId = assigned[0]!._id.toHexString();
    }

    const reportParams = new URLSearchParams({ from, to, ...(scopeLocationId && { locationId: scopeLocationId }) });
    const stockParams = new URLSearchParams({ ...(scopeLocationId && { locationId: scopeLocationId }) });
    const sources: Source[] = [
      { label: "Sales report", url: `/app/reports?${reportParams}` },
      { label: "Stock levels", url: `/app/stock${stockParams.size ? `?${stockParams}` : ""}` },
      { label: "Stock reconciliation", url: `/app/reconciliation${stockParams.size ? `?${stockParams}` : ""}` },
    ];
    const period: Period = { from, to, timeZone: zone };
    const resultScope: Scope = { locationId: scopeLocationId, locationName, userScoped: scope.role === "worker" };
    const hasData = current.invoices > 0 || previous.invoices > 0 || lowStock.length > 0;

    if (!hasData) {
      // Answered before any use is reserved, so an empty report never costs a daily use.
      const value: Answer = {
        answer: "No sales or stock data for this period. Try a different date range.",
        period, scope: resultScope, sources, hasData: false,
      };
      res.json(value);
      return;
    }

    const apiKey = process.env.NVIDIA_API_KEY?.trim();
    if (!apiKey) throw unavailable();
    const baseUrl = (process.env.NVIDIA_BASE_URL?.trim() || "https://integrate.api.nvidia.com/v1").replace(/\/+$/, "");
    const model = process.env.NVIDIA_MODEL?.trim() || defaultModel;
    const cacheKey = createHash("sha256").update(JSON.stringify({
      shopId: scope.shopId.toHexString(), role: scope.role, userId: scope.userId.toHexString(),
      membershipId: scope.membershipId.toHexString(), locationId: scopeLocationId,
      permissions: Object.entries(scope.permissions).sort(([a], [b]) => a.localeCompare(b)),
      assignedLocationIds: scope.assignedLocationIds.map((value) => value.toHexString()).sort(),
      from, to, timeZone: zone, currency, question: question.trim().toLowerCase(), model, baseUrl,
    })).digest("hex");
    const cached = await readCache(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    // Cached answers return above, so only a real provider call reserves a use. The key is the
    // user, the shop-local day (already derived from the shop time zone) and the request category.
    const isSummary = question === summaryQuestion;
    const category = isSummary ? "summary" : "ask";
    const usageId = `${scope.userId.toHexString()}:${today}:${category}`;
    await reserveUse(aiUsage, usageId, isSummary ? summaryDailyLimit : questionDailyLimit,
      isSummary ? "summary" : "question");

    const figures = {
      currency, timeZone: zone,
      currentPeriod: { from, to }, previousPeriod: { from: previousFrom, to: previousTo },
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
      },
      previous: { invoices: previous.invoices, netSales: money(previous.netSalesMinor) },
      salesChangePercent: changePercent(current.netSalesMinor, previous.netSalesMinor),
      topProducts: current.top.map((product) => ({
        productName: product.productName, skuCode: product.skuCode,
        unitsSold: toUnits(product.quantityMilli), revenue: money(product.revenueMinor),
      })),
      busiestDay: current.busiestDay ? {
        date: current.busiestDay.date, invoices: current.busiestDay.invoices,
        netSales: money(current.busiestDay.netSalesMinor),
      } : null,
      busiestHour: current.busiestHour ? {
        hour: current.busiestHour.hour, netSales: money(current.busiestHour.netSalesMinor),
      } : null,
      fastSellersBelowReorder: lowStock,
    };
    const systemPrompt = [
      "You are Linkory AI, a read-only retail assistant for Linkory Cloud.",
      "Rules:",
      "- Summarize the supplied report figures in short answers (2-4 sentences).",
      "- Always state the period, location scope, and the units or currency used.",
      "- Include links to the source reports when helpful.",
      "- Never suggest editing products, prices, sales, stock, or transfers.",
      "- If there is no data, say so clearly.",
      "- If grossMargin is null, explain that cost data is not available to this user; never estimate it.",
      "- The supplied figures are already scoped to what the user may see. If they ask for a wider scope, say the answer uses their permitted scope.",
      "- If asked for shop-wide financial figures and the user is a worker without permission, decline.",
      "- Use only the aggregated figures supplied. Never invent numbers, and never mention customer names, emails, phone numbers, or tax IDs.",
      `- Money amounts are in major units of ${currency}. Quantities are in units.`,
    ].join("\n");
    const userPrompt = [
      `Question: ${question}`,
      `Period: ${from} to ${to} (${zone})`,
      `Scope: ${locationName} (${scope.role === "worker" ? "worker: own sales at assigned locations" : "owner: shop-wide"})`,
      "Report figures:",
      JSON.stringify(figures, null, 2),
      "Source reports:",
      ...sources.map((source) => `${source.label}: ${source.url}`),
    ].join("\n");

    let content: string;
    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
          temperature: 0.3,
          max_tokens: 400,
          stream: false,
          // Nemotron can spend the entire output budget on reasoning.
          ...(model === defaultModel && { chat_template_kwargs: { enable_thinking: false } }),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw unavailable();
      const payload = await response.json().catch(() => undefined) as Completion | undefined;
      const answer = payload?.choices?.[0]?.message?.content?.trim();
      if (!answer) throw unavailable();
      content = answer;
    } catch (error) {
      // Single refund site: every failed provider call after a successful reservation is free.
      await releaseUse(aiUsage, usageId);
      throw error;
    }

    const value: Answer = {
      answer: content.slice(0, 4000),
      period, scope: resultScope, sources, hasData: true,
    };
    await writeCache(cacheKey, value);
    res.json(value);
  });

  return router;
}
