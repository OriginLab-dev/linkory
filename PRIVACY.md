# Linkory AI & Data Processing Privacy Disclosure

This document describes how **Linkory AI Insights** processes business data when enabled by a shop owner.

## 1. Third-Party AI Processor

By default, AI requests from Linkory are sent over HTTPS to the **NVIDIA API** endpoint configured via `NVIDIA_BASE_URL` (default: `https://integrate.api.nvidia.com/v1`) using the model configured via `NVIDIA_MODEL` (default: `nvidia/nemotron-3.5-lightning-30b-a3b`). If a deployment operator configures a different OpenAI-compatible `NVIDIA_BASE_URL`, that configured endpoint receives the request instead.

If `NVIDIA_API_KEY` is blank or the provider is unavailable, Linkory does not send data externally and uses deterministic application-side fallback summaries when sufficient store figures exist.

## 2. Categories of Data Sent to the AI Provider

Only **scoped, aggregated business figures** and the user's question are sent to the AI provider:

- Reporting period (`from`, `to`), shop time zone, and currency code.
- Active branch name and role scope (shop-wide for owners; own sales at assigned branches for workers).
- Aggregated sales totals (invoice count, gross sales, net sales, refunds, refund rate, discounts, tax, average sale, and prior-period comparison).
- Cost of goods and gross margin **only** when the requesting user has `viewCosts` permission.
- Top product summaries (product name, SKU code, units sold, revenue), busiest day/hour, payment method totals (cash/card/UPI), branch sales totals, 30-day slow-stock counts, inventory value totals, and fast sellers below reorder level.
- Whitelisted report tool aggregates requested for a specific question (sales by category, sales by cashier for owners only, payment mix, slow movers, and return summaries).
- The current question and up to the last 3 conversation turns (`user`/`assistant`) when asking follow-ups.

## 3. Data Never Sent or Logged

Linkory **never** sends or logs the following to the AI provider, AI cache, AI usage counters, or AI feedback records:

- Customer names, customer email addresses, customer phone numbers, or customer tax IDs/GSTIN.
- Account passwords, session cookies, API keys, or raw database credentials.
- Unscoped cross-tenant or unassigned-branch records.

## 4. Nature of Shared Data, Purpose, and Retention

- **Not anonymous:** Aggregated shop metrics, product names, SKU codes, and cashier display names (for owner-only cashier reports) are business/pseudonymized operational data — they are **not** claimed to be anonymous.
- **Purpose:** Generating read-only explanations and insights in the language of the user's question. Linkory AI never modifies catalog, pricing, sales, or inventory records.
- **Caching & operational records in MongoDB:**
  - `aiCache`: caches verified answers for 5 minutes (TTL) keyed by shop, role, user, permissions, location, period, currency, time zone, question, history, model, and endpoint.
  - `aiUsage` & `aiShopUsage`: stores daily request counters with a 48-hour TTL.
  - `aiFeedback`: stores thumbs-up/down ratings with answer ID, prompt/model version, timestamp, and a one-way user hash (no raw prompts or customer PII).
- **Cross-border processing:** Requests sent to external AI endpoints (such as NVIDIA's hosted API) may be processed outside the shop's local region in accordance with the operator's configured provider terms.
