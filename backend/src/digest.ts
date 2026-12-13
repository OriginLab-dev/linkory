import mongoose from "mongoose";
import { createTextMailer } from "./account-mail.js";
import type { TextMail } from "./account-mail.js";
import {
  addDays,
  aggregatePeriod,
  buildFigures,
  computeInventoryMetrics,
  type Sale,
} from "./ai-metrics.js";
import { dateFormatter, dayBoundary } from "./sales.js";
import { isDuplicateKey } from "./workspace-data.js";
import type { Database, Id } from "./workspace-data.js";
import type { WorkspaceScope } from "./workspace-auth.js";

type ShopDoc = {
  _id: Id;
  displayName?: string;
  businessName?: string;
  currency?: string;
  timeZone?: string;
  weeklyDigestEnabled?: boolean;
};

type MembershipDoc = {
  _id: Id;
  shopId: Id;
  userId: Id;
  role: "owner" | "worker";
  isActive: boolean;
};

type UserDoc = {
  _id: Id;
  fullName?: string;
  email?: string;
};

export type DigestDelivery = {
  _id: string;
  shopId: Id;
  weekKey: string;
  status: "sending" | "sent" | "failed" | "skipped";
  recipientCount: number;
  createdAt: Date;
  sentAt?: Date;
  errorCode?: string;
};

const weekdayMap: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

/**
 * Compute the shop-local weekly digest reporting window and idempotent Monday weekKey.
 * Uses Intl.DateTimeFormat so DST transitions and time zones are handled accurately.
 */
export function weeklyDigestWindow(now: Date, timeZone: string) {
  const localToday = dateFormatter(timeZone).format(now);
  const weekdayShort = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(now);
  const hourStr = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now);
  const localHour = Number(hourStr);
  const offsetFromMonday = weekdayMap[weekdayShort] ?? 0;
  const weekKey = addDays(localToday, -offsetFromMonday);
  const to = addDays(localToday, -1);
  const from = addDays(to, -6);
  const previousTo = addDays(from, -1);
  const previousFrom = addDays(previousTo, -6);

  return {
    localToday,
    localHour,
    isMondayMorning: offsetFromMonday === 0 && localHour >= 8,
    weekKey,
    from,
    to,
    previousFrom,
    previousTo,
  };
}

/**
 * Generate a plain-text weekly digest strictly from application-calculated figures (no AI call, no customer PII).
 */
export async function buildWeeklyDigestEmail(db: Database, shop: ShopDoc, now = new Date()) {
  const zone = shop.timeZone ?? "Asia/Kolkata";
  const currency = shop.currency ?? "INR";
  const shopName = shop.displayName || shop.businessName || "Your shop";
  const win = weeklyDigestWindow(now, zone);

  const ownerScope: WorkspaceScope = {
    userId: new mongoose.Types.ObjectId(),
    membershipId: new mongoose.Types.ObjectId(),
    shopId: shop._id,
    role: "owner",
    permissions: {
      pos: true,
      receiveStock: true,
      adjustStock: true,
      returns: true,
      viewCosts: true,
      viewReports: true,
      aiInsights: true,
    },
    assignedLocationIds: [],
  };

  const sales = db.collection<Sale>("sales");
  const baseFilter = { shopId: shop._id };
  const currentStart = dayBoundary(win.from, zone, false);
  const currentEnd = dayBoundary(win.to, zone, true);
  const previousStart = dayBoundary(win.previousFrom, zone, false);

  const [current, previous] = await Promise.all([
    aggregatePeriod(sales, baseFilter, currentStart, currentEnd, true, zone, true),
    aggregatePeriod(sales, baseFilter, previousStart, currentStart, true, zone, false),
  ]);

  const inventory = await computeInventoryMetrics(db, ownerScope, undefined, current.top, 7, win.to, zone, true);
  const figures = buildFigures({
    currency,
    zone,
    from: win.from,
    to: win.to,
    previousFrom: win.previousFrom,
    previousTo: win.previousTo,
    current,
    previous,
    inventory,
  });

  const lines: string[] = [
    `${shopName} — Weekly Summary (${win.from} to ${win.to}, ${zone})`,
    "",
    `Invoices: ${figures.current.invoices}`,
    `Gross sales: ${figures.current.grossSales} ${currency}`,
    `Net sales: ${figures.current.netSales} ${currency}${figures.salesChangePercent !== null ? ` (${figures.salesChangePercent >= 0 ? "+" : ""}${figures.salesChangePercent}% vs prior week)` : ""}`,
    `Refunds: ${figures.current.refunded} ${currency}${figures.current.refundRatePercent !== null ? ` (${figures.current.refundRatePercent}%)` : ""}`,
    `Discounts: ${figures.current.discounts} ${currency}`,
    `Tax: ${figures.current.tax} ${currency}`,
    `Average sale: ${figures.current.averageSale} ${currency}`,
  ];

  if (figures.current.grossMargin !== null) {
    lines.push(`Gross margin: ${figures.current.grossMargin} ${currency}`);
  }

  if (figures.topProducts.length > 0) {
    lines.push("", "Top products:");
    for (const p of figures.topProducts.slice(0, 5)) {
      lines.push(`- ${p.productName} (${p.skuCode}): ${p.unitsSold} units, ${p.revenue} ${currency}`);
    }
  }

  if (figures.busiestDay) {
    lines.push("", `Busiest day: ${figures.busiestDay.date} (${figures.busiestDay.invoices} invoices, ${figures.busiestDay.netSales} ${currency})`);
  }
  if (figures.busiestHour) {
    lines.push(`Busiest hour: ${figures.busiestHour.hour} (${figures.busiestHour.netSales} ${currency})`);
  }

  if (figures.fastSellersBelowReorder.length > 0) {
    lines.push("", "Fast sellers below reorder level:");
    for (const item of figures.fastSellersBelowReorder.slice(0, 5)) {
      lines.push(`- ${item.productName} (${item.skuCode}): ${item.onHand} on hand (reorder at ${item.reorderLevel}, est. order ${item.suggestedReorderQty})`);
    }
  }

  lines.push("", "Manage weekly digest settings in Workspace → Settings.");

  return {
    weekKey: win.weekKey,
    subject: `${shopName}: Weekly summary (${win.from} to ${win.to})`,
    text: lines.join("\n"),
    figures,
  };
}

/**
 * Send a weekly owner digest once per shop per week using a durable idempotency key.
 * Restricts recipients strictly to active owners with an email address.
 */
export async function sendWeeklyDigestForShop(
  db: Database,
  shopId: Id,
  options: { now?: Date; mailer?: (mail: TextMail) => Promise<void>; force?: boolean } = {},
) {
  const now = options.now ?? new Date();
  const shop = await db.collection<ShopDoc>("shops").findOne({ _id: shopId });
  if (!shop) return { sent: false as const, reason: "shop_not_found" as const };
  if (shop.weeklyDigestEnabled === false && !options.force) {
    return { sent: false as const, reason: "opted_out" as const };
  }

  const mailer = options.mailer ?? createTextMailer();
  if (!mailer) return { sent: false as const, reason: "mailer_unconfigured" as const };

  const ownerMemberships = await db
    .collection<MembershipDoc>("memberships")
    .find({ shopId, role: "owner", isActive: true })
    .toArray();
  const ownerUserIds = ownerMemberships.map((m) => m.userId);
  if (ownerUserIds.length === 0) return { sent: false as const, reason: "no_owners" as const };

  const owners = await db
    .collection<UserDoc>("users")
    .find({ _id: { $in: ownerUserIds }, email: { $type: "string" } }, { projection: { email: 1 } })
    .toArray();
  const recipientEmails = [...new Set(owners.map((u) => u.email?.trim()).filter((e): e is string => Boolean(e)))];
  if (recipientEmails.length === 0) return { sent: false as const, reason: "no_owner_emails" as const };

  const zone = shop.timeZone ?? "Asia/Kolkata";
  const { weekKey } = weeklyDigestWindow(now, zone);
  const deliveryId = `${shopId.toHexString()}:${weekKey}`;
  const deliveries = db.collection<DigestDelivery>("digestDeliveries");

  try {
    await deliveries.insertOne({
      _id: deliveryId,
      shopId,
      weekKey,
      status: "sending",
      recipientCount: recipientEmails.length,
      createdAt: now,
    });
  } catch (error) {
    if (isDuplicateKey(error)) {
      return { sent: false as const, reason: "already_sent" as const, weekKey };
    }
    throw error;
  }

  try {
    const email = await buildWeeklyDigestEmail(db, shop, now);
    for (const to of recipientEmails) {
      await mailer({ to, subject: email.subject, text: email.text });
    }
    await deliveries.updateOne(
      { _id: deliveryId },
      { $set: { status: "sent", sentAt: new Date(), recipientCount: recipientEmails.length } },
    );
    return { sent: true as const, weekKey, recipientCount: recipientEmails.length };
  } catch {
    const errorCode = "delivery_failed";
    await deliveries.updateOne({ _id: deliveryId }, { $set: { status: "failed", errorCode } }).catch(() => {});
    console.error(`Weekly digest delivery failed for shop ${shopId.toHexString()} (${weekKey}): ${errorCode}`);
    throw new Error("Weekly digest delivery failed.");
  }
}

export async function runDueWeeklyDigests(db: Database, now = new Date(), mailer?: (mail: TextMail) => Promise<void>) {
  const shops = await db
    .collection<ShopDoc>("shops")
    .find({ weeklyDigestEnabled: { $ne: false } }, { projection: { _id: 1, timeZone: 1 } })
    .toArray();
  const results: { shopId: string; sent: boolean; reason?: string }[] = [];
  for (const shop of shops) {
    const zone = shop.timeZone ?? "Asia/Kolkata";
    const win = weeklyDigestWindow(now, zone);
    if (!win.isMondayMorning) continue;
    try {
      const outcome = await sendWeeklyDigestForShop(db, shop._id, { now, ...(mailer && { mailer }) });
      results.push({ shopId: shop._id.toHexString(), sent: outcome.sent, ...("reason" in outcome && { reason: outcome.reason }) });
    } catch {
      results.push({ shopId: shop._id.toHexString(), sent: false, reason: "delivery_error" });
    }
  }
  return results;
}
