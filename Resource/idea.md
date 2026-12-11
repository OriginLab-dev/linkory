# Linkory Cloud Project Idea

**Project** A multi-tenant inventory and point-of-sale web app for retailers, built with MERN.  
**Audience** Shop owners and their staff, from a single counter to a business with several outlets.  
**Status** Proposed product and implementation plan. The existing UI images are design references.

## 1. Product idea

Linkory Cloud gives a retailer one place to track what is in stock, receive deliveries, make sales, issue receipts, and understand how the shop is performing. Anyone can read about Linkory on the public website. A shop owner can then register online, create a private shop workspace, and begin using the system with one location. The same owner can add branches and assign staff as the business grows.

The project solves three day-to-day problems.

| Problem | How Linkory Cloud helps |
| --- | --- |
| A shopkeeper knows a product is missing but has to check deliveries, receipts, and handwritten notes to find out why. | Linkory links each stock change to its delivery, sale, return, transfer, or adjustment. |
| Cashiers need to work quickly while the owner needs to control access to costs, reports, and settings. | A dedicated POS screen supports fast checkout, while server-side permissions limit the information each worker can access. |
| Retailers have sales data but little time to review it. | The dashboard, reports, and optional AI assistant summarize sales patterns and inventory issues from recorded data. |

Linkory Cloud can be offered as a subscription per shop workspace. Branch count, staff count, and reporting needs are sensible dimensions for future plans. For the master’s project, demonstrate the complete retail workflow and clear account boundaries before adding subscription billing.

## 2. Public website and entry points

The homepage at **/** introduces Linkory to someone visiting for the first time. It should explain who can use it, show a preview of the app, and illustrate the basic workflow from adding a product to making a sale.

| Entry point | Purpose |
| --- | --- |
| **/** | Landing page with a product explanation, supported shop types, a simple walkthrough, and a POS preview. |
| **/register** | The **Try now** button in the header and hero opens owner registration. The form also links to sign-in for existing users. |
| **/login** | A permanent direct sign-in link that owners and workers can bookmark or receive from their administrator. The public site also links to it. |
| **/app** | The signed-in workspace. An expired or missing session leads to **/login** so the user can sign in again. |

The landing page should answer four questions quickly. **What is Linkory?** It manages stock and sales. **Who can use it?** Retailers with one shop or several. **How do I start?** Register the shop, add products and opening stock, then start selling. **How do I come back?** Open the direct sign-in link. Keep product screenshots and copy consistent with the workflows available at launch.

## 3. Registration and shop setup

1. The owner enters their name, email, and password.
2. They enter the business name, shop display name, and shop type. The owner can add a description, phone number, business address, logo, and optional GSTIN. The **Other** shop type lets the owner describe their business in their own words.
3. The server creates the shop workspace, owner membership, and one internal stock location. It issues a unique **shop code** that the owner can find again under **Settings → Team access**.
4. The owner opens the workspace. Guide a new shop through three tasks: **add the first product**, **record opening stock**, and **make the first sale**.

The owner signs in with email and password. A worker selects **Worker sign-in** and enters the **shop code, worker ID, and password** supplied through the owner’s staff setup. The shop code identifies the workspace and can be shared with staff. A worker ID is unique within that shop, so the same ID may exist in another business. Recommend a temporary password or invitation and a personal password setup on first sign-in.

Keep GSTIN optional. Store currency, time zone, tax settings, and receipt preferences with the shop. The owner can edit these under Settings. Final invoice fields and tax behavior should be validated for the intended market before launch.

## 4. One shop first, additional locations when requested

Every new business gets one stock location internally, but the single-shop interface can simply say **Stock**, **Sales**, and **Register**. It has no branch picker or transfer menu. Keep **Settings → Add another location** available to the owner.

When the owner creates the second location:

- The original location becomes the main shop and retains its existing balances, sales, receipts, and staff history.
- The new location starts with separate balances and can receive stock or accept a transfer.
- The shared catalog remains available across the business. Prices can be shop-wide initially, while quantities are tracked per location.
- Linkory reveals the Branches screen, branch picker, assigned-location permissions, branch report filters, and Transfers screen.
- Where a worker is assigned to one location, show that location and scope their work automatically. Where they are authorized for several, let them pick among those locations.

Branches are locations within one business workspace. If an owner runs two independent businesses with separate books, each should have its own workspace and shop code.

## 5. Users and access

The **shop owner** manages their business workspace. **Workers** are created and assigned permissions by that owner. Use inventory staff and cashier as starting permission presets. An owner can give stock-receiving access to a cashier who also handles deliveries.

| Capability | Shop owner | Worker |
| --- | --- | --- |
| Open POS and record sales | All authorized locations in the shop | Assigned location only, with POS access |
| See catalog, selling prices, and available stock | Yes | Yes, within the job and location scope |
| Receive stock and view receiving history | Yes | If granted stock-receiving access |
| View sales history and receipts | All shop sales within the selected filters | Sales they recorded at authorized locations |
| Adjust stock or handle returns | Yes | Separate permission when the owner delegates the task |
| Edit products, selling prices, or business settings | Yes | Owner by default |
| See purchase costs, shop revenue, profit, or financial exports | Yes | Owner by default |
| Add or deactivate workers and create branches | Yes | Owner only |
| Use AI insights | Enabled for the owner | Explicit AI grant, limited to the same data the worker can already access |

Workers see the total due and the recorded payment method for a sale they handle. Shop-wide money, margins, and financial exports have separate permissions. When purchase costs are restricted, a receiving worker can log the supplier, item, and quantity, while the owner can enter or review costs.

The API must verify the session, shop, role or permission, and location for every relevant operation, including direct links, exports, and AI requests. Deactivating a worker ends their access and preserves their historical sales and activity.

## 6. Features and how they work

### Catalog and shop types

Every sellable item has a SKU, name, selling price, unit, category, and stock settings. Its barcode and image are optional. Support variants and additional attributes through the catalog so retailers can use the same product form with appropriate defaults.

| Shop type | Examples of useful catalog fields |
| --- | --- |
| Grocery and general retail | Pack size, units by piece or weight, batch, and expiry where useful |
| Electrical and electronics | Brand, model number, specifications, optional serial number, and warranty details |
| Clothing | Size and color combinations, each with a separate SKU and quantity |
| Shoes | Size, style, color, and quantity per variant |
| Other retail | Custom categories, units, and product attributes |

Start with standard items and variants. Add lot-level expiry, serial-level tracking, and warranty workflows as shop-specific extensions. Archive discontinued items so their historical receipts and reports remain readable.

### Stock and suppliers

- **Opening stock** records the quantity already on hand when a product is set up.
- **Receiving** captures a supplier, delivery date, reference, location, SKU, and quantity for each delivered item. Posting the receipt increases the relevant balances and records the movements.
- **Stock view** shows on-hand quantity and reorder level. Low-stock and out-of-stock wording should appear with color and clear quantities.
- **Stock counts and adjustments** compare the recorded balance with a physical count. An approved correction records the reason, quantity difference, staff member, and date.
- **Movement history** explains how each balance changed and links back to its source document.
- **Branch transfers** follow Draft, Dispatched or In transit, and Received. Dispatch decreases stock at the source, while receipt increases it at the destination. Staff can see the in-transit quantity between those steps.
- **Supplier records** keep contact details and show previous deliveries. Purchase orders and partial receiving can build on this workflow later.

For example, a shop opens with **20** units of rice, sells **3**, and accepts **1** sellable return. The on-hand quantity is **18**. The movement log shows the opening balance, the sale invoice, and the related return.

### Checkout, receipts, and returns

1. The cashier searches by product, SKU, or barcode. The POS shows the correct location’s availability and prevents adding unavailable items.
2. They add items, adjust quantities, and review the subtotal, discount if authorized, tax, and total. The server validates the pricing and stock again when the sale is submitted.
3. They record the payment method, such as cash, card, or UPI, and confirm the sale. Linkory creates the invoice, records the payment method, and deducts stock together. A payment-provider integration can be introduced as a later feature.
4. The cashier can print the receipt or start a new sale. A held sale keeps the cart for later review and rechecks stock when resumed.
5. A return starts from the original invoice. The system checks how many units remain returnable, records the refund, and returns sellable items to stock. Damaged or otherwise unsellable items follow the adjustment workflow.

Save item names, quantities, prices, discounts, tax, and cost on the invoice at the time of sale. This keeps older invoices stable when the catalog changes. Record currency amounts in minor units and apply one consistent rounding rule across checkout and reporting.

### Reports and notifications

Give the owner a dashboard and reports for net sales, invoice count, average sale value, top products, slow sellers, low stock, and sales by day or time of day. Show the selected period and location, and use the same scope for CSV exports. Show gross margin where cost data exists and distinguish it from net profit, which requires expense data. Workers get an equivalent personal sales view filtered to their own transactions.

Notifications can highlight stock below its reorder level, stockouts, and transfers waiting to be received. An activity log shows who made important changes to stock, pricing, staff access, and settings.

## 7. AI insights

**Linkory AI** is an owner-facing, read-only assistant that gives brief answers using the same records as the reports. It should be useful from the first visit, with a weekly summary and suggested questions such as:

- Which products sold the most this week by units?
- Which day and time had the highest sales?
- How did this week compare with last week?
- Which fast-selling products are below their reorder level?
- What changed when sales fell last week?
- How much net sales revenue or gross margin did the shop record in the selected period?

An answer can be as short as this fictional example:

> **Riverside Store · 2–8 December**  
> **Top seller:** Basmati Rice, 42 units.  
> **Busiest time:** Saturday, 5–7 p.m.  
> **Net sales:** 8% lower than the previous week. Invoice count fell by 14.  
> **Stock to check:** Two top sellers are below their reorder level.  
> *Sources: Sales report and stock report for the selected branch.*

The Express backend checks the owner’s or worker’s permissions before it runs a query. Approved report functions compute totals, periods, rankings, and trends in MongoDB. The AI receives the resulting figures needed for the question and turns them into a short summary. Answers should show the period, branch, units or currency, and links to their source reports. If the period has no data or the figures do not explain a change, say so.

An owner can grant and revoke **AI insights** for a worker independently of other permissions. For example, a cashier with AI access can ask about their own sales and the stock they can view. The assistant uses that cashier’s scope for every query. Shop-wide money and finance permissions remain owner-only by default. The assistant cannot edit records, change prices, complete sales, or make transfers.

## 8. MERN system architecture

Use one React web app and one modular Node.js API. Serve the public site, account entry points, and application workspace under one origin, so owners and workers can bookmark one stable address.

~~~mermaid
flowchart LR
    Visitor["Visitor"] --> Public["Public homepage"]
    Public --> Access["Owner registration and direct sign-in"]
    Owner["Owner"] --> Access
    Worker["Worker"] --> Access
    Access --> React["React workspace"]
    React --> API["Express REST API on Node.js"]
    API --> Policy["Session, shop, permission, and location checks"]
    Policy --> Core["Catalog, inventory, sales, and staff modules"]
    Policy --> Reports["Reporting and AI tools"]
    Core --> Mongo[("MongoDB replica set")]
    Reports --> Mongo
    Reports --> AI["AI summary provider"]
~~~

| Layer | Design |
| --- | --- |
| **React** | Public pages, accessible forms, owner and worker workspaces, checkout, inventory screens, and reports. Reuse the approved Linkory design tokens and components. |
| **Node.js and Express** | Auth and sessions, shop setup, permissions, catalog, inventory, sales, reporting, and AI. Each module owns its business rules. The POS, receiving, and returns use the same inventory service. |
| **MongoDB** | Document records with shop and location scopes, unique identifiers, indexes for common reads, and transactions for workflows that update several documents. Use a replica-set deployment for transactional writes. |
| **Image storage** | Store product and shop images in object storage and keep references in MongoDB. |
| **Hosting and operation** | Use HTTPS, separate development and deployed databases, managed configuration for secrets, backups, and operational logs. Keep public pages usable independently of logged-in workspace routines. |

### Collections

| Collection | Main responsibility |
| --- | --- |
| `shops` | Shop code, business profile, optional GSTIN, currency, time zone, and preferences. |
| `users`, `memberships`, `sessions` | Identities, authentication sessions, shop membership, staff IDs, role grants, location assignments, and active state. |
| `locations` | The initial stock location plus locations added by the owner. |
| `products`, `skus` | Shared catalog, variants, prices, barcode, units, and stock thresholds. |
| `inventoryBalances`, `inventoryMovements` | Current units per SKU and location, plus the append-only history of every change. |
| `suppliers`, `stockReceipts`, `stockCounts` | Supplier information, deliveries, and physical counts. |
| `sales`, `returns`, `stockTransfers` | Invoice snapshots, refund records, and transfer stages. |
| `auditEvents`, `notifications`, `aiConversations` | Administrative activity, alerts, and optional saved AI conversations scoped to the user and shop. |

Put a shop identifier on each business record. Branch-level records also carry a location identifier. Enforce uniqueness for shop codes, staff IDs within a shop, invoice numbers within a shop, and each shop-location-SKU balance. Use session and membership data to derive the authorized scope. Validate identifiers sent by the browser against that scope.

### Main API responsibilities

| API area | Example operations |
| --- | --- |
| Account and setup | Register owner and shop, sign in as owner or worker, sign out, get profile, and manage worker access. |
| Catalog and inventory | Search SKUs, create a product, view balances, post a delivery or adjustment, and trace movements. |
| POS and sales | Validate checkout, post a sale, retrieve or print an invoice, resume a held cart, and record a return. |
| Branches and transfers | Add a location, assign workers, draft a transfer, dispatch it, and confirm destination receipt. |
| Reports and AI | Aggregate sales or stock for authorized dates and locations, export CSV, and request a scoped AI summary. |

Hash passwords with an established password-hashing algorithm and use secure, HTTP-only session cookies. Limit repeated sign-in attempts, expire sessions, and revoke access when a worker is deactivated. Keep passwords, session tokens, customer identifiers, and unrelated business data outside AI requests. Log business actions with the actor and scope while leaving secrets out of logs.

### Reliable inventory writes

Checkout, receiving, and returns update the business record, stock balance, and inventory movement in one MongoDB transaction. For checkout, validate the quantities and only deduct a stock balance if it can cover the requested amount. If any item is unavailable, abort the transaction so every item and invoice remains consistent. Give each checkout a request ID so a retry can return the existing invoice without recording another sale.

Dispatch and receipt are separate transactions in a transfer. Each step checks the current transfer status before updating stock, so refreshing or retrying a completed step cannot repeat the movement. Use the movement history to reconcile the current balance and to investigate discrepancies.

## 9. Build plan and project demonstration

| Stage | Deliverable | Completion check |
| --- | --- | --- |
| **1. Public website and accounts** | Homepage, Try now, direct sign-in, owner registration, optional GSTIN, and a generated shop code. | An owner can register, sign out, and return directly through **/login**. |
| **2. Single-shop retail workflow** | Products, variants, suppliers, opening stock, receiving, POS, invoices, and stock history. | Receiving and selling the same item produces the correct balance and traceable records. |
| **3. Workers and permissions** | Staff setup, worker sign-in, scoped inventory, personal sales, and activity log. | A worker can sell and receive when authorized, while another worker’s sales and private reports are inaccessible. |
| **4. Optional branches and returns** | Enable locations when the owner adds a branch, plus transfers, stock counts, and returns. | Existing stock and sales remain at the original location. Dispatch and receipt reconcile, and a sale can be partially returned. |
| **5. Owner reporting and AI** | Dashboards, financial exports, short summaries, and delegated AI access. | An AI answer agrees with the report for its selected dates and branch. A worker’s AI answer respects the worker’s permissions. |

High-value tests for the viva include two cashiers attempting to sell the last unit, a repeated checkout request producing one invoice, a worker attempting a cross-shop or cross-location read, a deactivated worker losing access, and an AI request for figures the current user cannot view. Demonstrate one business registering as a single shop and then adding a branch without losing history.

Suggested next features are spreadsheet import for opening a large catalog, barcode labels, low-stock reorder suggestions, cashier shift reconciliation, and shop-specific expiry or serial tracking. Prioritize them after a retailer can reliably complete the core workflow.

## 10. Next UI revision

Use this brief to update the [Linkory UI design guide](linkory-ui-design/design.md). The approved POS and action palette remain the visual reference. The next design pass needs screens or variants for these product decisions:

1. **Public homepage** with supported shop types, a three-step introduction, Try now, and a clear sign-in link.
2. **Direct sign-in** with distinct owner and worker forms. Show the shop code field only on worker sign-in.
3. **Shop registration** with separate owner and business information and a clearly optional GSTIN field.
4. **Setup confirmation** with the issued shop code and quick actions for product, stock, and first sale.
5. **Single-shop workspace** with no branch navigation, plus the owner’s **Add another location** action in Settings.
6. **Multi-branch workspace** with a location selector, branch administration, assigned workers, and transfer navigation.
7. **Team and permission states** with worker credentials or invite flow, capability presets, assigned locations, and an AI access toggle.
8. **Owner AI workspace** with weekly summary cards, suggested questions, compact answers, and links back to reports. Include limited worker, access-denied, no-data, and AI-unavailable states.

These changes align the mockups with how real shops discover Linkory Cloud, set it up, give workers access, and grow without changing systems.
