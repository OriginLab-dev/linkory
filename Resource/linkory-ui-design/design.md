# Linkory Cloud UI Design

The design follows the Linkory Cloud product scope in the project’s idea.md. It contains 89 desktop and mobile PNG mockups, including screens, dialogs, permission variants, and recovery states. The images use a fictional shop and sample INR amounts.

Use the [approved POS concept](reference/approved-pos.png) as the visual reference. The [standalone Linkory logo](brand/Linkory-Logo.png), [app icon](brand/Linkory-App-Icon.png), and [brand board](brand/Linkory-Brand-Board.png) carry forward the approved identity.

## Key journeys

| Journey | Page sequence and behavior |
| --- | --- |
| Discover Linkory | The public homepage at **/** explains supported shops, shows the product, and links **Try now** to **/register** and **Sign in** to the permanent **/login** page. |
| Register a shop | Owner details → business details → shop code confirmation → single-shop checklist. Shop type changes the suggested fields. **Other** reveals a shop-type description. GSTIN remains optional. |
| Return to Linkory | Owners and workers use the same direct **/login** page. Owners use email and password. Workers use shop code, worker ID, and password. Staff with temporary credentials set a personal password after signing in. |
| Start with one shop | The header shows the shop name. The left navigation has no Branches or Transfers entry, and forms use the current shop. Settings has an owner-only Add another location action. |
| Enable branches | Settings → Add another location → confirmation → branch selector, Branches, and Transfers. The original location keeps existing sales and inventory. The new location starts with its own balances. |
| Sell and receive | Search or scan, add items, review payment, and issue the invoice. A worker with receiving access can also post quantity-only stock receipts. |
| Ask Linkory AI | Owners receive weekly insights and report links. A separately granted worker sees answers scoped to their own sales and accessible inventory. |

## Preserved visual system

| Role | Color | Where to use it |
| --- | --- | --- |
| Primary action | **#1D4ED8** | Continue, review payment, confirm a sale, save, and selected navigation. |
| Scan and transfer | **#6D28D9** · tint **#F1EAFF** | Barcode lookup and transfer creation or dispatch. |
| Add and receive | **#0F766E** · tint **#DFF6F2** | Add products or lines, receive stock, and success states. |
| Hold and review | **#854D0E** · tint **#FFF1D4** | Hold a sale, show low stock, and review a variance. |
| Remove and unavailable | **#B91C1C** · tint **#FEEBEB** | Remove items, archive, validation issues, and out-of-stock states. |
| Canvas, surface, text | **#F5F7FC**, **#FFFFFF**, **#172033** | Cool workspace canvas, white panels, and navy text. |
| Secondary text and border | **#536079**, **#DCE3EF** | Metadata, labels, panel outlines, and table separators. |

Use the supplied cobalt-and-teal logo. The design uses Segoe UI with a sans-serif fallback, 38 px desktop page headings, 30 px mobile page headings, and 15 px body text. Use 8 px control corners, 12 px panel corners, and a 4/8 px spacing rhythm. Major cashier actions should have at least a 44 px target. Pair color with a label and, when useful, an icon.

## Role and branch rules

- **Owner** sees shop operations, settings, reports, staff controls, and AI. In a multi-branch shop, the active location is visible and can be changed.
- **Cashier** sees the register, own sales, permitted catalog and stock, and invoices they recorded. Owner reports and other workers’ sales are outside that scope.
- **Inventory staff** see assigned-location stock, suppliers, authorized receiving and counts, and transfers when enabled. The quantity-only receiving form withholds unit costs and totals from workers without purchase-cost permission.
- **AI access** is granted and revoked separately. Staff answers use their existing permissions; even with AI enabled, private shop finances remain restricted. The dashboard and reports show a date range, branch, and clear metric definitions.
- The app must enforce the same boundaries for direct URLs and API calls. The UI examples show what each role can see, including denied and unavailable states.

## Interaction guidance

- Keep checkout search, barcode scan, cart totals, and review payment readily accessible. Use the amber hold action for interrupted sales and the Held sales list to resume. Recheck stock when resuming or submitting. On an availability conflict, show the item, requested quantity, and current quantity.
- Use the same receipt and return patterns across roles. Show a return action only when the user can perform it. Historical invoices retain their recorded amounts and item labels.
- Use a signed quantity and a source record on stock movement rows. Transfers show draft, dispatch, in transit, and receipt; physical counts show expected quantity, counted quantity, variance, and review state.
- Use visible labels and inline errors for form fields. Preserve entered values after a failed action. A dialog should move focus inside, support Escape when safe, and restore focus on close.
- In the live app, provide keyboard access, 4.5:1 contrast for normal text, responsive tables, and loading, empty, and retry states. Use icons and text alongside colors. The delivered PNGs document visual intent and representative states.
- Use the mobile pages as references for layout changes. Stack the product area and cart, collapse navigation, retain the direct sign-in paths, and keep AI scope visible.

## Browse the overview sheets

- [Public website and onboarding](overview/public-and-onboarding.png)
- [Workspace and branches](overview/workspaces.png)
- [Checkout and sales](overview/checkout-and-sales.png)
- [Catalog and receiving](overview/catalog-and-receiving.png)
- [Branches, transfers, and counts](overview/branches-transfers-counts.png)
- [Team, permissions, and settings](overview/team-and-settings.png)
- [Reports and AI](overview/reports-and-ai.png)

## Public website and onboarding

| Mockup | Scope | Design detail |
| --- | --- | --- |
| [Linkory Cloud homepage](screens/public-homepage.png) | Visitor · / | Product introduction, shop types, how to start, Try now to /register, and a bookmarkable /login link. |
| [Mobile homepage](screens/public-homepage-mobile.png) | Visitor · / | Responsive public landing page with both account entry points and supported shop types. |
| [Sign in to Linkory](screens/owner-sign-in.png) | Public access | Direct /login for owners. Worker sign-in is available as a separate tab. |
| [Worker sign-in · Worker sign in](screens/worker-sign-in.png) | Public access | Direct /login worker tab with shop code, worker ID, and password. Owner fields are absent. |
| [Worker sign-in · Worker sign in error](screens/worker-sign-in-error.png) | Public access | Credential error keeps the worker form in view and provides a recovery path. |
| [Set your password](screens/worker-first-password.png) | Public access | Worker invitation or temporary credential flows into personal password setup. |
| [Reset password](screens/password-reset.png) | Public access | Owner account recovery with a dedicated email form. |
| [Check your email](screens/password-reset-confirmation.png) | New shop owner | Generic reset confirmation avoids revealing whether an account exists. |
| [Create your owner account](screens/register-owner.png) | Public access | Try now starts owner registration. The business form follows. |
| [Set up your shop · Register shop](screens/register-shop.png) | Public access | Shop identity, store type, contact information, and optional GSTIN. Signup starts with one location. |
| [Set up your shop · Register shop other](screens/register-shop-other.png) | Public access | Choosing Other reveals a custom shop-type field. GSTIN remains optional. |
| [Your shop is ready](screens/shop-setup-confirmation.png) | New shop owner | Generated shop code, copy action, and three onboarding tasks. |
| [Worker sign-in · Worker sign in mobile](screens/worker-sign-in-mobile.png) | Public access | Phone-width version of the direct worker sign-in form. |

## Workspace and branches

| Mockup | Scope | Design detail |
| --- | --- | --- |
| [Shop overview · Single shop overview](screens/single-shop-overview.png) | Owner · single shop | Single-shop owner dashboard. It uses the shop name without a branch picker, Branches page, or Transfers entry. |
| [Set up your shop](screens/first-workspace.png) | Owner · single shop | New shop setup checklist, without branch complexity. Opening stock and POS tasks follow product creation. |
| [Branch overview](screens/multi-branch-overview.png) | Owner · branches enabled | Owner dashboard after adding a second location, with a branch picker, branch-scoped metrics, and transfers. |
| [My workspace · Cashier overview](screens/cashier-overview.png) | Cashier · single shop | Cashier home shows personal sales and permitted stock. Shop-wide reporting and management links are absent. |
| [Inventory overview](screens/inventory-staff-overview.png) | Inventory staff · branches enabled | Inventory worker view with assigned location, stock alerts, and receiving. Private shop reports and costs are hidden. |
| [Shop overview · Mobile owner overview](screens/mobile-owner-overview.png) | Owner · single shop | Phone-width owner view with no branch selector, condensed metrics, and stock alerts. |
| [My workspace · Mobile cashier overview](screens/mobile-cashier-overview.png) | Cashier · single shop | Phone-width cashier overview with personal sales and permitted stock. |

## Checkout and sales

| Mockup | Scope | Design detail |
| --- | --- | --- |
| [Point of sale · Single shop pos](screens/single-shop-pos.png) | Cashier · single shop | Register with no branch selector, containing product search, stock states, quantity controls, and the approval palette. |
| [Branch point of sale](screens/branch-pos.png) | Cashier · branches enabled | Register for a cashier assigned to Riverside Store. Availability and sales follow the assigned location. |
| [Point of sale · Mobile pos](screens/mobile-pos.png) | Cashier · single shop | Compact phone-width register. Scan, product cards, and cart stack vertically. |
| [Point of sale · Scan barcode](screens/scan-barcode.png) | Cashier · single shop | Violet scanning dialog supports a keyboard-wedge scanner and manual barcode entry. |
| [Point of sale · Review payment](screens/review-payment.png) | Cashier · single shop | Review the payable amount, method, and optional customer before confirming. |
| [Point of sale · Hold sale](screens/hold-sale.png) | Cashier · single shop | Amber hold action saves a cart for later without completing a sale. |
| [Point of sale · Held sales](screens/held-sales.png) | Cashier · single shop | Held register carts show label, time, item count, and a direct Resume action. |
| [Point of sale · Stock changed](screens/stock-changed.png) | Cashier · single shop | Checkout recovery identifies the affected item and retains the cart. |
| [Point of sale · Sale complete](screens/sale-complete.png) | Cashier · single shop | Success state shows the amount, invoice, and options to print or start another sale. |
| [Sales history](screens/sales-history.png) | Owner · single shop | Owner shop-wide history. Search by invoice and filter by time, payment method, and status. |
| [My sales](screens/my-sales.png) | Cashier · single shop | Worker history filters to invoices recorded by the signed-in worker. Shop revenue and other staff sales are absent. |
| [Invoice INV-1048 · Invoice](screens/invoice.png) | Owner · single shop | Owner view of a historical invoice with payment summary, print, and authorized return. |
| [Invoice INV-1048 · Worker invoice](screens/worker-invoice.png) | Cashier · single shop | Worker can view and print their own invoice. Return action is absent for a worker without that permission. |
| [Print receipt](screens/printable-receipt.png) | Owner · single shop | Print-friendly view with stored sale details and receipt footer. Business tax fields follow shop configuration. |
| [Return items](screens/return-items.png) | Owner · single shop | Return limits derive from the invoice. Show refund total and whether stock will be restored. |

## Catalog and receiving

| Mockup | Scope | Design detail |
| --- | --- | --- |
| [Products](screens/products.png) | Owner · single shop | Catalog list with SKU, price, balance, low/out-of-stock states, category filters, and add product. |
| [Basmati Rice · Product detail](screens/product-detail.png) | Owner · single shop | Owner product detail shows pricing, optional cost, stock, and movement history. |
| [Add product](screens/add-product.png) | Owner · single shop | Owner catalog creation with optional barcode and image. Opening balance is a separate stock movement. |
| [Edit product](screens/edit-product.png) | Owner · single shop | Updates current catalog values. Archive action preserves links from historical invoices. |
| [Product variants](screens/product-variants.png) | Owner · single shop | Variant catalog for footwear and apparel. Track price and quantity by size and color combination. |
| [Catalog settings](screens/catalog-attributes.png) | Owner · single shop | Shop type suggests catalog attributes without restricting the products a shop can sell. |
| [Record opening stock](screens/opening-stock.png) | Owner · single shop | A traceable opening-balance movement records existing inventory. |
| [Stock levels · Stock levels](screens/stock-levels.png) | Owner · single shop | Owner stock levels for a single shop. Add stock or open movement history without a branch selector. |
| [Stock levels · Worker stock levels](screens/worker-stock-levels.png) | Inventory staff · branches enabled | Assigned-location worker stock. Pricing costs, owner adjustments, and financial exports are hidden. |
| [Basmati Rice · Stock adjustment](screens/stock-adjustment.png) | Owner · single shop | Authorized adjustment captures new quantity and reason with a stock-history note. |
| [Inventory movements](screens/inventory-movements.png) | Owner · single shop | Signed stock movements link to original delivery, sale, adjustment, or opening balance. |
| [Stock receipts](screens/stock-receipts.png) | Owner · single shop | Posted delivery list with supplier references and quantity totals. |
| [Receive stock · Receive stock](screens/receive-stock.png) | Owner · single shop | Owner receiving form supports multiple SKUs, quantity, and unit costs. |
| [Receive stock · Worker receive stock](screens/worker-receive-stock.png) | Inventory staff · branches enabled | Authorized receipt entry for a worker without purchase-cost permission. Cost and value fields are absent. |
| [Receipt GRN-208](screens/receipt-detail.png) | Owner · single shop | Owner view of posted delivery and stock movement with cost. |
| [Suppliers · Suppliers](screens/suppliers.png) | Owner · single shop | Search and filter the supplier directory. |
| [Greenfield Foods](screens/supplier-detail.png) | Owner · single shop | Supplier contact profile and linked stock receipts. |
| [Suppliers · Add supplier](screens/add-supplier.png) | Owner · single shop | New supplier dialog collects contact, category, and business details. |

## Branches, transfers, and counts

| Mockup | Scope | Design detail |
| --- | --- | --- |
| [Branches · Branches](screens/branches.png) | Owner · branches enabled | Branch administration appears after a second location exists. Main shop is clearly labeled. |
| [Add another location](screens/add-first-branch.png) | Owner · single shop | Owner-only first branch creation. Existing shop data stays in the original location; new location starts separately. |
| [Branch created](screens/branch-enabled.png) | Owner · branches enabled | Post-creation state reveals branch picker and transfers while labeling the original main shop. |
| [Branch overview](screens/branch-picker.png) | Owner · branches enabled | Branch picker lists workspace locations. The selected branch scopes inventory and reports. |
| [Branches · Edit branch](screens/edit-branch.png) | Owner · branches enabled | Edit an enabled branch’s name, address, and contact details. Its prior transactions stay with the branch. |
| [Transfers](screens/transfers.png) | Owner · branches enabled | Queue for draft, in-transit, and received transfers. |
| [New transfer](screens/new-transfer.png) | Owner · branches enabled | Transfer draft with location pair, source availability, requested quantity, and reason. |
| [Transfer TRF-029](screens/dispatch-transfer.png) | Owner · branches enabled | Confirm dispatch from the source. Destination balances only increase when receipt is posted. |
| [Transfer TRF-031](screens/receive-transfer.png) | Owner · branches enabled | Track in-transit stock and post receipt only at the receiving location. |
| [Stock counts](screens/stock-counts.png) | Owner · single shop | Physical count history with expected quantity, counted quantity, variance, and posting status. |
| [New stock count](screens/new-stock-count.png) | Owner · single shop | Count entry compares observed stock with current recorded stock before posting. |
| [Count CNT-013](screens/count-reconciliation.png) | Owner · single shop | Owner or granted worker can post the documented variance after review. |

## Team, permissions, and settings

| Mockup | Scope | Design detail |
| --- | --- | --- |
| [Team](screens/team.png) | Owner · single shop | Owner team directory includes worker IDs, capability summaries, and the shareable shop code. |
| [Add worker](screens/add-worker.png) | Owner · single shop | Worker creation with shop-scoped ID, role preset, and separate permission controls. Single-shop setup has no branch assignment. |
| [Worker access ready](screens/worker-invite-confirmation.png) | Owner · single shop | Owner can share shop code, worker ID, and bookmarkable sign-in route. Personal password setup follows first access. |
| [Edit worker access · Worker permissions](screens/worker-permissions.png) | Owner · branches enabled | Owner can assign locations and grant AI separately from sales, inventory, or financial permissions. |
| [Edit worker access · Deactivate worker](screens/deactivate-worker.png) | Owner · branches enabled | Explicit deactivation confirmation explains access revocation and retention of prior sales and activity. |
| [Settings · Single shop settings](screens/single-shop-settings.png) | Owner · single shop | Single-shop settings show the owner-only Add another location entry, optional GSTIN, receipt preferences, and shop code. |
| [Settings · Multi branch settings](screens/multi-branch-settings.png) | Owner · branches enabled | After branch activation, settings link to branch administration. Shop code and business identity remain shared. |
| [Activity log](screens/activity-log.png) | Owner · single shop | Owner audit trail links changes to the staff member and source record. |
| [Notifications](screens/notifications.png) | Owner · branches enabled | Actionable alerts for low stock, stockouts, and pending transfer receipt. |
| [My profile](screens/profile.png) | Owner · single shop | Profile summarizes identity and current shop. Sign-out is available. |
| [Shop overview](screens/workspace-search.png) | Owner · single shop | Global search shows only results in the active shop and user’s permission scope. |
| [Access denied](screens/workspace-access-denied.png) | Cashier · single shop | A directly opened restricted page displays a safe recovery message with no restricted records. |

## Reports and AI

| Mockup | Scope | Design detail |
| --- | --- | --- |
| [Reports · Reports](screens/reports.png) | Owner · single shop | Owner reports show net sales, gross margin, tax, top products, filters, and export, without exposing data to workers. |
| [Reports · Branch reports](screens/branch-reports.png) | Owner · branches enabled | Branch reports expose location and date scope, and the same scope applies to CSV export. |
| [Stock reconciliation](screens/stock-reconciliation.png) | Owner · single shop | Reconciliation matches current balances with movement totals and makes any variance visible. |
| [Linkory AI · Ai overview](screens/ai-overview.png) | Owner · branches enabled | Owner AI home with weekly summary, prescribed date/branch scope, and suggestions. |
| [Linkory AI · Ai owner answer](screens/ai-owner-answer.png) | Owner · branches enabled | Owner answer uses explicit dates, location, units, and linked sales and stock reports. |
| [Linkory AI · Ai worker limited](screens/ai-worker-limited.png) | Cashier · single shop | Delegated worker AI stays within the same worker-specific scope. No shop-wide financial cards or reports. |
| [Linkory AI · Ai access denied](screens/ai-access-denied.png) | Cashier · single shop | Direct AI link for a worker without an AI grant. AI is absent from the normal worker sidebar. |
| [Linkory AI · Ai finance restricted](screens/ai-finance-restricted.png) | Cashier · single shop | AI can be granted without financial permissions. The request is declined without exposing the report. |
| [Linkory AI · Ai no data](screens/ai-no-data.png) | Owner · single shop | No-data response avoids inferred figures and gives a clear change-dates action. |
| [Linkory AI · Ai unavailable](screens/ai-unavailable.png) | Owner · single shop | Assistant failure keeps the drafted question and routes the owner to direct reports. |
| [Linkory AI · Mobile ai summary](screens/mobile-ai-summary.png) | Owner · branches enabled | Mobile AI keeps the period and location visible and stacks the weekly cards and short answer. |
| [Linkory AI · Ai single shop](screens/ai-single-shop.png) | Owner · single shop | Single-shop owner AI uses shop scope and a date selector. Branch controls remain hidden. |

## Updating the design

Start with the closest screen and apply the same Linkory palette, type scale, labels, and actions. Record the intended role, location behavior, data visibility, and recovery states when adding a screen. Keep the overview sheets, PNG file names, and this index in sync. In the live product, follow the API and workflow requirements in the project idea.md.

The mockups illustrate the Cloud experience. Signup, checkout, transfers, and AI require their corresponding MERN implementation.
