import { invalid } from "./workspace-data.js";
import type { AIFigures } from "./ai-metrics.js";
import type { ToolResult } from "./ai-tools.js";

export type StructuredAIResponse = {
  headline: string;
  insights: string[];
  suggestedAction: string;
};

export type HistoryTurn = {
  role: "user" | "assistant";
  content: string;
};

const MAX_HISTORY_TURNS = 3;
const MAX_HISTORY_MESSAGES = MAX_HISTORY_TURNS * 2;
const MAX_HISTORY_CONTENT_LENGTH = 500;

/**
 * Strip ASCII control characters (except newlines/tabs when allowed) and remove prompt delimiters.
 */
export function sanitizePromptText(value: string, maxLen: number, allowNewlines = false): string {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) {
      out += ch;
    } else if (allowNewlines && (ch === "\n" || ch === "\t")) {
      out += ch;
    } else {
      out += " ";
    }
  }
  return out
    .replace(/<\/?(?:untrusted_business_data|user_question|tool_output|conversation_history)\s*>/gi, "")
    .trim()
    .slice(0, maxLen);
}

const SENSITIVE_PII_KEYS = new Set([
  "customername",
  "customerfirstname",
  "customerlastname",
  "customer",
  "customeremail",
  "customerphone",
  "email",
  "phone",
  "gstin",
  "taxid",
  "taxidentificationnumber",
  "password",
  "passwordhash",
  "tokenhash",
  "apikey",
]);

function redactPiiPatterns(value: string): string {
  return value
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/(?<!\w)(?:\+?\d[\d\s-]{8,}\d)(?!\w)/g, "[redacted-phone]")
    .replace(/\b(?:\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]|[A-Z]{5}\d{4}[A-Z])\b/gi, "[redacted-tax-id]");
}

/**
 * Recursively strip customer PII keys, redact email/phone patterns, and sanitize strings
 * inside business data objects before placing them in untrusted prompt sections.
 */
export function sanitizeBusinessData<T>(value: T): T {
  if (typeof value === "string") {
    return sanitizePromptText(redactPiiPatterns(value), 240) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeBusinessData(item)) as T;
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !SENSITIVE_PII_KEYS.has(key.replace(/[^a-z0-9]/gi, "").toLowerCase()))
      .map(([key, item]) => [sanitizePromptText(key, 240), sanitizeBusinessData(item)])) as T;
  }
  return value;
}

/**
 * Validate and sanitize client-supplied follow-up conversation history (max 3 turns = 6 messages).
 * Only "user" and "assistant" roles are permitted; never "system" or "tool".
 */
export function validateHistory(raw: unknown): HistoryTurn[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) invalid("history", "Conversation history must be a list.");
  return raw.map((item): HistoryTurn => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      invalid("history", "Each conversation turn must be an object.");
    }
    const entry = item as Record<string, unknown>;
    if (entry.role !== "user" && entry.role !== "assistant") {
      invalid("history", "Conversation history roles must be user or assistant.");
    }
    if (typeof entry.content !== "string" || !entry.content.trim()) {
      invalid("history", "Conversation history entries must include text content.");
    }
    return {
      role: entry.role,
      content: sanitizePromptText(entry.content, MAX_HISTORY_CONTENT_LENGTH),
    };
  }).slice(-MAX_HISTORY_MESSAGES);
}

/**
 * Strictly validate the AI provider's JSON response against { headline, insights, suggestedAction }.
 * Rejects missing, malformed, or unexpected fields.
 */
export function parseAndValidateStructuredResponse(raw: string): StructuredAIResponse | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const keys = Object.keys(obj);
  const allowed = new Set(["headline", "insights", "suggestedAction"]);
  if (keys.length !== 3 || !keys.every((k) => allowed.has(k))) {
    return null;
  }

  if (typeof obj.headline !== "string" || !obj.headline.trim() || obj.headline.length > 260) return null;
  if (!Array.isArray(obj.insights) || obj.insights.length < 2 || obj.insights.length > 3) return null;
  if (!obj.insights.every((item) => typeof item === "string" && item.trim().length > 0 && item.length <= 360)) {
    return null;
  }
  if (typeof obj.suggestedAction !== "string" || !obj.suggestedAction.trim() || obj.suggestedAction.length > 360) {
    return null;
  }

  const result = {
    headline: sanitizePromptText(obj.headline, 240),
    insights: obj.insights.map((item) => sanitizePromptText(item, 320)),
    suggestedAction: sanitizePromptText(obj.suggestedAction, 320),
  };
  return result.headline && result.insights.every(Boolean) && result.suggestedAction ? result : null;
}

function collectNumbersAndTokens(
  value: unknown,
  numbers: Set<number>,
  dates: Set<string>,
  hours: Set<string>,
  codeTokens: Set<string>,
) {
  if (typeof value === "number" && Number.isFinite(value)) {
    numbers.add(value);
    numbers.add(Math.abs(value));
    numbers.add(Math.round(value));
    numbers.add(Math.round(Math.abs(value)));
    numbers.add(Math.round(value * 10) / 10);
    numbers.add(Math.round(Math.abs(value) * 10) / 10);
    numbers.add(Math.round(value * 100) / 100);
    numbers.add(Math.round(Math.abs(value) * 100) / 100);
    return;
  }
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) dates.add(value);
    if (/^\d{2}:\d{2}[–-]\d{2}:\d{2}$/.test(value)) {
      hours.add(value);
      const start = value.slice(0, 5);
      const end = value.slice(6, 11);
      hours.add(start);
      hours.add(end);
      numbers.add(Number(start.slice(0, 2)));
    }
    if (value.trim()) codeTokens.add(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectNumbersAndTokens(item, numbers, dates, hours, codeTokens);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) collectNumbersAndTokens(item, numbers, dates, hours, codeTokens);
  }
}

function escapeRegExp(str: string) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasOnlyVerifiedClaims(
  text: string,
  allowedNumbers: Set<number>,
  allowedDates: Set<string>,
  allowedHours: Set<string>,
  codeTokens: string[],
): boolean {
  let scrubbed = text;

  // Verify and strip explicit YYYY-MM-DD dates.
  const dateMatches = scrubbed.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  for (const d of dateMatches) {
    if (!allowedDates.has(d)) return false;
  }
  scrubbed = scrubbed.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ");

  // Verify and strip HH:MM time tokens against known busiest hours.
  const timeRangeMatches = scrubbed.match(/\b\d{2}:\d{2}(?:[–-]\d{2}:\d{2})?\b/g) ?? [];
  for (const t of timeRangeMatches) {
    if (allowedHours.size > 0 && !allowedHours.has(t)) return false;
  }
  scrubbed = scrubbed.replace(/\b\d{2}:\d{2}(?:[–-]\d{2}:\d{2})?\b/g, " ");

  // Strip known product names, SKU codes, invoice numbers, and location names so embedded digits don't false-trigger.
  for (const token of codeTokens) {
    if (token.length >= 2 && /\d/.test(token)) {
      scrubbed = scrubbed.replace(new RegExp(escapeRegExp(token), "gi"), " ");
    }
  }

  // Extract remaining numbers (supporting comma thousands separators and decimals).
  const rawNumbers = scrubbed.match(/-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g) ?? [];
  for (const raw of rawNumbers) {
    const parsed = Number(raw.replaceAll(",", ""));
    if (!Number.isFinite(parsed)) return false;
    let matched = allowedNumbers.has(parsed);
    if (!matched) {
      for (const candidate of allowedNumbers) {
        if (Math.abs(candidate - parsed) <= 0.01) {
          matched = true;
          break;
        }
      }
    }
    if (!matched) return false;
  }

  return true;
}

function safeHeadline(figures: AIFigures, locationName: string): string {
  const { current, currentPeriod, currency } = figures;
  return `${locationName} (${currentPeriod.from} to ${currentPeriod.to}): ${current.invoices} invoices and ${current.netSales} ${currency} net sales.`;
}

function safeInsights(figures: AIFigures): string[] {
  const { current, currency, topProducts, busiestDay, fastSellersBelowReorder, salesChangePercent } = figures;
  const list: string[] = [];
  if (topProducts[0]) {
    list.push(`Top product: ${topProducts[0].productName} (${topProducts[0].unitsSold} units, ${topProducts[0].revenue} ${currency}).`);
  }
  if (busiestDay) {
    list.push(`Busiest day: ${busiestDay.date} with ${busiestDay.invoices} invoices and ${busiestDay.netSales} ${currency} net sales.`);
  }
  if (salesChangePercent !== null) {
    list.push(`Net sales changed ${salesChangePercent >= 0 ? "+" : ""}${salesChangePercent}% compared with the prior period.`);
  }
  if (fastSellersBelowReorder[0]) {
    const item = fastSellersBelowReorder[0];
    list.push(`${item.productName} is below reorder level (${item.onHand} on hand vs reorder ${item.reorderLevel}).`);
  }
  if (list.length < 2) {
    list.push(`Average sale was ${current.averageSale} ${currency} with ${current.refunded} ${currency} in refunds.`);
  }
  if (list.length < 2) {
    list.push(`Discounts totaled ${current.discounts} ${currency} and tax totaled ${current.tax} ${currency}.`);
  }
  return list.slice(0, 3);
}

function safeAction(figures: AIFigures): string {
  if (figures.fastSellersBelowReorder.length > 0) {
    const first = figures.fastSellersBelowReorder[0]!;
    return `Review stock levels for ${first.productName} (${first.onHand} on hand) and inspect the Sales report.`;
  }
  return "Review the Sales report and Stock levels for detailed item breakdowns.";
}

/**
 * Verify every numeric claim in the structured AI response against trusted figures & tool outputs.
 * Unverified claims are omitted or replaced with safe application-generated explanations.
 */
export function verifyAndFormatAnswer(
  structured: StructuredAIResponse,
  figures: AIFigures,
  toolResults: ToolResult[],
  locationName: string,
): {
  answer: string;
  verifiedHeadline: string;
  verifiedInsights: string[];
  verifiedAction: string;
  unverifiedClaimsReplaced: number;
} {
  const allowedNumbers = new Set<number>([0, 30]); // 30-day slow-stock window constant
  const allowedDates = new Set<string>();
  const allowedHours = new Set<string>();
  const codeTokensSet = new Set<string>();

  collectNumbersAndTokens(figures, allowedNumbers, allowedDates, allowedHours, codeTokensSet);
  for (const result of toolResults) {
    collectNumbersAndTokens(result, allowedNumbers, allowedDates, allowedHours, codeTokensSet);
  }
  // Sort longest tokens first so longer SKUs/names scrub cleanly before shorter substrings.
  const codeTokens = [...codeTokensSet].sort((a, b) => b.length - a.length);

  let unverifiedClaimsReplaced = 0;

  let verifiedHeadline = structured.headline;
  if (!hasOnlyVerifiedClaims(verifiedHeadline, allowedNumbers, allowedDates, allowedHours, codeTokens)) {
    verifiedHeadline = safeHeadline(figures, locationName);
    unverifiedClaimsReplaced += 1;
  }

  const verifiedInsights: string[] = [];
  for (const insight of structured.insights) {
    if (hasOnlyVerifiedClaims(insight, allowedNumbers, allowedDates, allowedHours, codeTokens)) {
      verifiedInsights.push(insight);
    } else {
      unverifiedClaimsReplaced += 1;
    }
  }

  if (verifiedInsights.length < 2) {
    for (const fallbackInsight of safeInsights(figures)) {
      if (verifiedInsights.length >= 2) break;
      if (!verifiedInsights.includes(fallbackInsight)) {
        verifiedInsights.push(fallbackInsight);
      }
    }
  }

  let verifiedAction = structured.suggestedAction;
  if (!hasOnlyVerifiedClaims(verifiedAction, allowedNumbers, allowedDates, allowedHours, codeTokens)) {
    verifiedAction = safeAction(figures);
    unverifiedClaimsReplaced += 1;
  }

  const parts = [verifiedHeadline, ...verifiedInsights, verifiedAction].map((line) =>
    line.endsWith(".") || line.endsWith("।") || line.endsWith("?") || line.endsWith("!") ? line : `${line}.`,
  );
  const answer = parts.join(" ").slice(0, 4000);

  return {
    answer,
    verifiedHeadline,
    verifiedInsights,
    verifiedAction,
    unverifiedClaimsReplaced,
  };
}
