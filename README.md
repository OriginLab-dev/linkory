# Linkory Cloud

Linkory helps retail teams ring up sales, track stock across locations and reconcile the numbers at the end of the day.

[Open the live app](https://linkory-wmue.onrender.com/) · [Run locally](#local-development) · [Automated tests](#automated-tests) · [Contribute](#contributing) · [ISC license](./LICENSE)

**React · TypeScript · Vite · Node.js · Express · MongoDB**

## From shelf to checkout

At PD Electronic Store, the cashier can browse products by category, search by SKU or scan a barcode. The checkout screen flags a USB-C cable with just 10 left. The inventory example from Paper Lane shows how stock alerts work. Four gel pens remain, below the reorder level of five.

| Checkout | Inventory |
| --- | --- |
| [![PD Electronic Store checkout with five products, a low-stock USB-C cable and an empty cart](./docs/screenshots/checkout.webp)](./docs/screenshots/checkout.webp) | [![Stock levels showing four gel pens and a reorder level of five](./docs/screenshots/stock.png)](./docs/screenshots/stock.png) |

Both examples use demo products. Select either image to see it at full size. The live workspace requires an account.

### What happens if the connection drops?

The [offline queue](./frontend/src/offline-sales.ts) keeps pending sales on the device and retries when the connection returns. If stock has changed, the cashier can review the affected cart. Each sale keeps its request ID across retries, and the [sales API](./backend/src/sales.ts) enforces a unique ID per shop to prevent duplicate invoices.

## Contributing

Fork this repository, create a branch in your fork and open a pull request against `main`. Include the problem, the change and the checks you ran. For interface changes, use sample data in screenshots. Keep credentials and local configuration out of commits.

The project’s original source code is available under the [ISC license](./LICENSE). Keep the copyright and permission notices in your copies. Third-party materials retain their own terms.

## Local development

Copy `backend/.env.example` to `backend/.env` and set `MONGODB_URI` to a MongoDB replica-set connection string. Run `npm install` in both `backend` and `frontend` on a clean checkout. From `backend`, run `npm run dev`. From `frontend` in a second terminal, run `npm run dev` and open the Vite URL.

To test owner password recovery without an email provider, use **Forgot password?** or open **Workspace → Settings → Account recovery** to request a verification email. In development, when no mail provider variables are set, the backend writes account links to `backend/auth-mail.local`. Open the latest verification link, then request a reset link. Keep the local file private because it contains live account links.

## Production

1. Run `npm run build` in both `frontend` and `backend`.
2. Configure `NODE_ENV=production`, `MONGODB_URI`, and `AUTH_ORIGIN` with the public HTTPS origin. When an HTTPS reverse proxy fronts Express, configure `TRUST_PROXY_HOPS` to match the trusted proxy path.
3. For account mail, set `RESEND_API_KEY` and `ACCOUNT_EMAIL_FROM` with a verified sender. Resend takes precedence over SMTP when both are configured. The local mail file is available only in development.
4. From `backend`, run `npm start`. Express serves the built React app and its API on the same origin.

Workspace writes are rate limited to 300 changes per minute per session; further requests receive `429 RATE_LIMITED` with `Retry-After`. Counters are stored in MongoDB as hashed fixed windows, so every backend instance shares the same limit and restarts do not reset it. Express also sends CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and HSTS (production) headers.

If MongoDB is unreachable at boot, the backend makes five connection attempts with 3, 6, 9, and 12 second delays, logging only the attempt number and error name. When the last attempt fails it exits with status `1`, so the start command must be supervised by a process manager that restarts a non-zero exit (`restart: always`, `Restart=always`, PM2, or the platform's equivalent). The worst case is about 80 seconds before that exit, which must fit inside the platform's startup timeout.

Sign-in is limited twice: per IP address and per account. An owner email or worker identity with 30 failed attempts inside the current clock hour gets `429 ACCOUNT_LOCKED` until the next hour begins, whichever address the attempts come from. Successful sign-ins never count, unknown and known identities fail identically, and lock records store only a hash plus an expiry. Because an attacker can spend 30 attempts to keep a real account locked, this favours brute-force resistance over availability. Before relying on it publicly, consider a lower threshold with progressive delays, alerting on repeated lockouts, and a support unlock path. Password recovery still works while an account is locked, but a reset does not clear the counter, so either the counter record is removed by support or the account waits for the next hour. Locks are bucketed by clock hour rather than starting at the first failure, so a burst near the end of an hour clears sooner.

## Point of sale

Open **Workspace → Settings → Checkout and receipts** to set the default tax rate, choose tax-inclusive or tax-exclusive catalog prices, and save an optional receipt footer. Existing shops default to 0% tax-exclusive until an owner changes the setting. An owner can set an optional tax rate and HSN code on each SKU. An empty SKU rate uses the shop default and an explicit 0% overrides it. Invoices preserve the rate and HSN on each line and show a tax breakdown for mixed carts. Checkout records Cash, Card, or UPI payments and refunds taken outside Linkory.

Checkout, receipts, and returns store money as integer paise. Inventory balances, ledger movements, and stock receipts store integer milli-units and return quantities to three decimal places. Checkout uses half-up rounding at the line level for price multiplied by quantity and for tax on the discounted line. A cart discount is allocated by rounded cumulative line subtotals, so allocated amounts add up to the recorded discount. Inclusive tax is shown as part of the recorded total. Stock receipts round each extended line cost before summing. Returns use the difference between rounded cumulative refunds from the original invoice, so a full return refunds exactly the amount paid.

**Print receipt** opens an invoice's print layout. Select the paper size in the browser print dialog to use a thermal roll or A4. Verify the tax configuration and receipt requirements for your shop before recording live sales.


## Inventory data upgrade

From `backend`, run `npm run migrate:inventory` to count legacy inventory documents. Run `npm run migrate:inventory -- --apply` to convert existing balances, movements, and receipts after upgrading all instances that write inventory. The command is idempotent. This version reads both formats during the upgrade.

Opening stock is recorded once per SKU and location. Use **Adjust stock** on Stock levels or a product to add or remove quantity with a required reason. Adjustments and their audit events commit together. Damaged returns record the damaged quantity in the ledger with zero change to sellable stock.

**Stock counts** keep a reviewable record of physical counts. Save a count as a draft to snapshot the recorded balance for each SKU, review the expected, counted, and variance columns, then post it. Posting applies the variance in one transaction and writes a `physicalCount` movement per changed SKU. If stock changed after the draft was saved, posting stops with `COUNT_STALE` so the count can be rechecked instead of overwriting newer activity. Owners and workers with `adjustStock` can count their assigned locations.

Workspace list APIs return `nextCursor` when another page exists. Pass that value as `cursor` using the same search and filters. `pageSize` optionally requests a smaller page. The corresponding screens have previous and next controls.

## Reports, reconciliation and alerts

**Workspace → Reports** totals net sales, invoice count, average sale, popular products and sales by day for a date range and location. Owners see every invoice in the shop. Workers need the `viewReports` grant and see only their own invoices at assigned locations. Cost and margin appear only when `viewCosts` is granted and the sold lines carry a cost snapshot. **Export CSV** downloads one row per invoice with the same filters and scope as the on-screen report.

**Workspace → Stock reconciliation** rebuilds each SKU balance from posted inventory movements and compares it with the on-hand balance. Filter by SKU or date, review the movement history and any posted stock count, and use a non-zero variance to find a missing or duplicated entry.

**Notifications** show low-stock, out-of-stock and, when the worker can receive stock, dispatched transfers awaiting receipt. A transfer alert links straight to its receive screen.

## AI insights

**Workspace → AI Insights** gives owners and permitted workers a read-only summary, verified store figures and charts, follow-up questions, multilingual answers, reorder alerts, and feedback controls. The backend computes all totals via MongoDB aggregation pipelines, runs whitelisted scoped report tools, sends only aggregated figures to the configured NVIDIA API (`NVIDIA_BASE_URL`, default `https://integrate.api.nvidia.com/v1`), validates structured JSON responses and numeric claims against trusted figures, and falls back to a deterministic application summary if the provider fails when enough store data exists. Customer names, emails, phone numbers, and tax IDs are never sent. See [PRIVACY.md](./PRIVACY.md) for full third-party processing details.

Owners always have access. Workers need the `aiInsights` grant from **Team**; their answers cover only their own sales at assigned locations, and cost or margin figures appear only when they also have `viewCosts`. Daily caps are enforced per user (10 questions / 30 summaries) and per shop (50 questions / 100 summaries). Identical questions are cached for 5 minutes in MongoDB, and provider/validation failures refund the reservation. Configure `NVIDIA_API_KEY`, `NVIDIA_BASE_URL`, and `NVIDIA_MODEL` in `backend/.env`.

Weekly owner email digests (`backend/src/digest.ts`) use trusted application figures (no AI call, no customer PII), restrict recipients to active owners with email addresses, and use durable weekly idempotency keys (`digestDeliveries`). Owners can opt in or out via `PATCH /api/workspace/settings/digest`.

## Automated tests

- From `backend`, run `npm test`. Set `MONGODB_TEST_URI` to a replica-set URI with permission to create and drop databases to include the transaction suite. The suite creates a randomly named database and removes it on exit.
- From `frontend`, install Chromium with `npx playwright-core install chromium` or set `LINKORY_CHROMIUM_PATH` to an installed Chrome or Edge executable. Run `npm test` for browser coverage of pagination, adjustment permissions, reports, reconciliation, transfers, AI insights, and retry behavior.

## Deployment credentials

Provision and verify replacement credentials before removing the old ones. Restrict Atlas Network Access to the trusted IPv4 egress addresses of the development and deployed clients, or use the deployment's private connectivity. Verify connectivity from each client before removing `0.0.0.0/0`. Keep MongoDB, SMTP, and Resend credentials in the deployment secret store.

[Atlas network access](https://www.mongodb.com/docs/atlas/security/ip-access-list/) · [Resend sender verification](https://resend.com/docs/dashboard/domains/introduction)
