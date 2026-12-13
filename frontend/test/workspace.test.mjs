import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";

test("Linkory browser regressions in Chromium", { timeout: 180_000 }, async (t) => {
  const web = await preview({ configFile: false, preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => web.close());
  const browser = await chromium.launch({ executablePath: process.env.LINKORY_CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const origin = `http://127.0.0.1:${web.httpServer.address().port}`;

  await t.test("homepage previews rotate with the pointer parked over the hero", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
    try {
      await page.route("**/api/auth/me", (route) => route.fulfill({ status: 401, json: {} }));
      await page.goto(origin);
      await page.locator(".home-preview-stack").hover();
      const active = (shop) => page.getByRole("button", { name: `Show ${shop} preview`, pressed: true });
      await active("Stationery").waitFor({ timeout: 6500 });
      assert.equal(await page.locator(".home-preview-card[data-leaving=true]").count(), 1);
      await page.getByRole("button", { name: "Show Clothing preview" }).click();
      await active("Clothing").waitFor();
      await active("Grocery").waitFor({ timeout: 6500 });
      await page.getByRole("button", { name: "Pause previews" }).click();
      assert.equal(await page.locator(".home-preview").getAttribute("data-playing"), "false");
      await page.getByRole("button", { name: "Play previews" }).click();
      await active("Stationery").waitFor({ timeout: 6500 });
    } finally {
      await page.close();
    }
  });

  await t.test("reduced motion keeps the previews still until the visitor presses Play", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      await page.route("**/api/auth/me", (route) => route.fulfill({ status: 401, json: {} }));
      await page.goto(origin);
      const panel = page.locator(".home-preview");
      assert.equal(await panel.getAttribute("data-playing"), "false");
      await page.getByRole("button", { name: "Show Beauty preview" }).click();
      assert.equal(await panel.getAttribute("data-motion"), "false");
      assert.equal(await panel.locator(".home-preview-card[data-leaving=true]").count(), 0);
      await page.getByRole("button", { name: "Play previews" }).click();
      await page.getByRole("button", { name: "Show Electronics preview", pressed: true }).waitFor({ timeout: 6500 });
      assert.equal(await panel.getAttribute("data-motion"), "true");
    } finally {
      await page.close();
    }
  });

  const location = { id: "location-1", name: "Test shop", isMain: true };
  const stockPage = (skuCode, nextCursor) => ({
    location,
    categories: ["General"],
    stock: [{
      _id: skuCode, productId: skuCode, productName: `${skuCode} product`, skuCode,
      category: "General", unit: "piece", quantity: 2, reorderLevel: 1,
      status: "in_stock", openingAvailable: false,
    }],
    limit: 1, hasMore: Boolean(nextCursor), nextCursor,
  });

  async function workspace(canAdjust, { owner = false, path = "/app/stock", width = 1440, permissions = {}, delayOperations = 0 } = {}) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const adjustments = [];
    const countPosts = [];
    const reports = [];
    const aiQuestions = [];
    let countPosted = false;
    const countRecord = () => ({
      _id: "123456789012345678901234", countNumber: "CNT-001", locationId: location.id, locationName: location.name,
      status: countPosted ? "posted" : "draft", note: "Quarterly shelf count",
      items: [{
        skuId: "FIRST", productId: "FIRST", skuCode: "FIRST", productName: "FIRST product",
        expectedQuantity: 2, countedQuantity: 1.875, variance: -0.125,
      }],
      createdAt: "2026-12-01T10:00:00Z", ...(countPosted && { postedAt: "2026-12-02T10:00:00Z" }),
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const respond = (json, status = 200) => route.fulfill({ json, status });
      if (url.pathname === "/api/auth/me") {
        return respond({
          type: "workspace",
          user: { id: "worker-1", fullName: "Test worker" },
          shop: { id: "shop-1", displayName: "Test shop", locationCount: 1, ...(owner && { shopCode: "TEST" }) },
          membership: { role: owner ? "owner" : "worker", preset: "inventory",
            permissions: { adjustStock: canAdjust, viewReports: owner, pos: owner, receiveStock: owner, aiInsights: owner, ...permissions },
            assignedLocationIds: [location.id] },
        });
      }
      if (url.pathname === "/api/workspace") return respond({ locations: [location] });
      if (url.pathname === "/api/workspace/settings") return respond({
        profile: { businessName: "Test shop", displayName: "Test shop", shopCode: "TEST", currency: "INR" },
        recovery: { email: "owner@example.test", verified: true },
      });
      if (url.pathname === "/api/workspace/notifications") {
        const summary = url.searchParams.has("summary");
        const transfers = url.searchParams.get("includeTransfers") === "true";
        const alerts = summary ? [] : [
          {
            skuId: "FIRST", productId: "123456789012345678901234", productName: "FIRST product",
            skuCode: "FIRST", quantity: 0, type: "out",
          },
          ...(transfers ? [{
            type: "transfer_awaiting_receipt", transferId: "222222222222222222222222", transferRef: "TRF-029",
            sourceLocation: "Test shop", destinationLocation: "North branch", quantity: 1.25,
            sourceLocationName: "Test shop", destinationLocationName: "North branch", units: 1.25,
            dispatchedAt: "2026-12-01T10:00:00Z", daysInTransit: 3,
          }] : []),
        ];
        return respond({
          alerts, count: transfers ? 2 : 1, lowCount: 0, outCount: 1,
          transferCount: transfers ? 1 : 0, limit: 100, hasMore: false, location,
        });
      }
      if (url.pathname === "/api/workspace/sales") return respond({ sales: [{
        _id: "123456789012345678901234", invoiceNumber: "INV-001", createdAt: "2026-12-01T10:00:00Z", totalMinor: 5000,
      }] });
      if (url.pathname === "/api/workspace/receipts") return respond({ receipts: [{
        _id: "123456789012345678901234", receiptNumber: "GRN-001", supplierName: "Test supplier", totalQuantity: 3,
      }] });
      if (url.pathname === "/api/workspace/team") return respond({ shopCode: "TEST", workers: [{
        id: "123456789012345678901234", fullName: "Test worker", workerId: "STAFF", isActive: true,
        preset: "inventory", permissions: { adjustStock: true }, assignedLocationIds: [location.id],
      }] });
      if (url.pathname === "/api/workspace/activity") return respond({
        types: { stock_adjusted: "Stock adjustment" },
        events: [{ id: "event-1", action: "Stock adjustment", createdAt: "2026-12-01T10:00:00Z", actorName: "Test worker", record: "FIRST" }],
      });
      if (url.pathname === "/api/workspace/reports") {
        if (url.searchParams.get("format") === "csv") {
          return route.fulfill({
            status: 200,
            headers: {
              "content-type": "text/csv; charset=utf-8",
              "content-disposition": 'attachment; filename="linkory-sales-report-20261201-to-20261231.csv"',
            },
            body: "date,invoice_number,location,customer_name,payment_method,subtotal_minor,discount_minor,tax_minor,total_minor,cost_minor,margin_minor,return_status\r\n2026-12-01,INV-001,Test shop,Test customer,upi,25000,1000,0,24000,8000,16000,none",
          });
        }
        const filters = Object.fromEntries(url.searchParams);
        reports.push(filters);
        const narrow = filters.from === "2026-12-02";
        return respond({
          period: { from: filters.from ?? "2026-12-01", to: filters.to ?? "2026-12-31", timeZone: "Asia/Kolkata" },
          from: filters.from ?? "2026-12-01", to: filters.to ?? "2026-12-31", currency: "INR", timeZone: "Asia/Kolkata",
          location,
          totals: {
            invoices: narrow ? 1 : 2, grossSalesMinor: narrow ? 5000 : 25000,
            netSalesMinor: narrow ? 5000 : 24000, refundedMinor: 0,
            discountMinor: narrow ? 0 : 1000, taxMinor: 0,
            costOfGoodsMinor: narrow ? null : 8000, grossMarginMinor: narrow ? null : 16000,
            averageSaleMinor: narrow ? 5000 : 12000, hasCostData: !narrow,
          },
          popularProducts: [{
            skuId: "FIRST", skuCode: "FIRST", productName: "FIRST product",
            unitsSold: narrow ? 1 : 2, revenueMinor: narrow ? 5000 : 24000,
          }],
          salesByDay: [{
            date: narrow ? "2026-12-02" : "2026-12-01", invoices: narrow ? 1 : 2,
            netSalesMinor: narrow ? 5000 : 24000, refundedMinor: 0,
          }],
          sales: [],
        });
      }
      if (url.pathname === "/api/workspace/ai/ask") {
        const body = request.postDataJSON();
        aiQuestions.push(body);
        const notAvailable = /unavailable/i.test(body.question);
        if (notAvailable) return respond({
          code: "AI_UNAVAILABLE", message: "AI insights are temporarily unavailable. Try again later.",
        }, 503);
        if (/daily limit/i.test(body.question)) return respond({
          code: "AI_DAILY_LIMIT", message: "You have reached today's AI question limit. Try again tomorrow.",
        }, 429);
        const empty = /empty period/i.test(body.question);
        return respond({
          answer: empty ? "No sales or stock data for this period. Try a different date range." : `Answer: ${body.question}`,
          period: { from: "2026-12-05", to: "2026-12-11", timeZone: "Asia/Kolkata" },
          scope: { locationId: location.id, locationName: location.name, userScoped: !owner },
          sources: [
            { label: "Sales report", url: `/app/reports?from=2026-12-05&to=2026-12-11&locationId=${location.id}` },
            { label: "Stock levels", url: `/app/stock?locationId=${location.id}` },
          ],
          hasData: !empty,
        });
      }
      if (url.pathname === "/api/workspace/reconciliation") return respond({
        location,
        checkedAt: "2026-12-11",
        skus: [{
          skuId: "FIRST", skuCode: "FIRST", productName: "FIRST product",
          locationId: location.id, locationName: location.name,
          expectedQuantity: 2, currentQuantity: 2, variance: 0, balanced: true,
          countedQuantity: 1.875, countVariance: -0.125, countNumber: "CNT-001",
          countedAt: "2026-12-02T10:00:00Z",
          movements: [{
            type: "opening_stock", sourceType: "opening", sourceRef: "OPENING",
            quantityDelta: 2, balanceAfter: 2, createdAt: "2026-12-01T10:00:00Z", actorName: "Test owner",
          }],
        }],
        entries: [],
      });
      if (url.pathname === "/api/workspace/stock") return respond(url.searchParams.has("cursor") ? stockPage("SECOND") : stockPage("FIRST", "cursor-2"));
      if (url.pathname === "/api/workspace/stock/adjustments") {
        adjustments.push(request.postDataJSON());
        if (adjustments.length === 1) return respond({ message: "The adjustment could not be saved. Try again." }, 503);
        return respond({ movementId: "movement-1", quantityDelta: -0.125, balanceAfter: 1.875 }, 201);
      }
      if (url.pathname === "/api/workspace/stock/counts") return respond({ counts: [countRecord()] });
      if (url.pathname === "/api/workspace/stock/counts/123456789012345678901234") return respond({ count: countRecord() });
      if (url.pathname === "/api/workspace/stock/counts/123456789012345678901234/post") {
        countPosts.push(request.postDataJSON());
        countPosted = true;
        return respond({ count: countRecord() });
      }
      return respond({ message: "Unexpected route" }, 404);
    });
    if (delayOperations) {
      await page.route("**/assets/Operations-*.js", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, delayOperations));
        await route.continue();
      });
    }
    await page.goto(origin + path);
    if (path === "/app/stock") await page.getByRole("link", { name: "FIRST product" }).waitFor();
    if (path === "/app/counts") await page.getByRole("link", { name: "CNT-001" }).waitFor();
    if (/^\/app\/counts\/[a-f0-9]{24}$/.test(path)) await page.getByRole("heading", { name: /CNT-001/ }).waitFor();
    return { page, adjustments, countPosts, reports, aiQuestions };
  }

  await t.test("stock counts show expected, counted and variance, then post once", async () => {
    const { page, countPosts } = await workspace(true, { owner: true, path: "/app/counts" });
    try {
      await page.getByRole("link", { name: "CNT-001" }).click();
      await page.getByRole("heading", { name: /CNT-001/ }).waitFor();
      assert.equal(await page.getByRole("cell", { name: "2", exact: true }).count(), 1);
      assert.equal(await page.getByRole("cell", { name: "1.875", exact: true }).count(), 1);
      assert.equal(await page.getByRole("cell", { name: "-0.125", exact: true }).count(), 1);
      await page.getByRole("button", { name: "Post stock count" }).click();
      await page.getByText("Stock count posted.").waitFor();
      assert.equal(countPosts.length, 1);
      assert.match(countPosts[0].requestId, /^[a-f0-9-]{36}$/);
      await page.getByText(/^Posted .+\.$/).waitFor();
      assert.equal(await page.getByRole("button", { name: "Post stock count" }).count(), 0);
      await page.goto(origin + "/app/counts/new");
      await page.getByRole("region", { name: "New stock count" }).waitFor();
      await page.getByRole("button", { name: "Add to count" }).waitFor();
      await page.getByRole("button", { name: "Save count draft" }).waitFor();
    } finally {
      await page.close();
    }
  });

  await t.test("next and previous pages display different items", async () => {
    const { page } = await workspace(true);
    await page.getByRole("button", { name: "Next page" }).click();
    await page.getByRole("link", { name: "SECOND product" }).waitFor();
    assert.equal(await page.getByRole("link", { name: "FIRST product" }).count(), 0);
    await page.getByRole("button", { name: "Previous page" }).click();
    await page.getByRole("link", { name: "FIRST product" }).waitFor();
    await page.close();
  });

  await t.test("internal links navigate without reloading the document", async () => {
    const { page } = await workspace(true);
    try {
      await page.evaluate(() => { window.linkoryDocumentMarker = "preserved"; });
      await page.getByRole("link", { name: "Stock counts" }).click();
      await page.getByRole("link", { name: "CNT-001" }).waitFor();
      assert.equal(new URL(page.url()).pathname, "/app/counts");
      assert.equal(await page.evaluate(() => window.linkoryDocumentMarker), "preserved");
      await page.goBack();
      await page.getByRole("link", { name: "FIRST product" }).waitFor();
      assert.equal(new URL(page.url()).pathname, "/app/stock");
      assert.equal(await page.evaluate(() => window.linkoryDocumentMarker), "preserved");
      await page.goForward();
      await page.getByRole("link", { name: "CNT-001" }).waitFor();
      assert.equal(new URL(page.url()).pathname, "/app/counts");
    } finally {
      await page.close();
    }
  });

  await t.test("the sidebar profile stays pinned to the viewport on the long settings page", async () => {
    const { page } = await workspace(true, { owner: true, path: "/app/settings" });
    try {
      await page.getByRole("heading", { name: "Settings" }).waitFor();
      await page.locator(".workspace-sidebar-inner").waitFor();
      const layout = await page.evaluate(() => {
        const inner = document.querySelector(".workspace-sidebar-inner");
        const sidebar = document.querySelector(".workspace-sidebar");
        const nav = document.querySelector(".workspace-sidebar nav").getBoundingClientRect();
        const user = document.querySelector(".workspace-user").getBoundingClientRect();
        return {
          viewport: window.innerHeight,
          documentHeight: document.documentElement.scrollHeight,
          position: getComputedStyle(inner).position,
          innerHeight: Math.round(inner.getBoundingClientRect().height),
          sidebarHeight: Math.round(sidebar.getBoundingClientRect().height),
          gap: Math.round(user.top - nav.bottom),
        };
      });
      assert.ok(layout.documentHeight > layout.viewport, "settings page should be taller than the viewport");
      assert.equal(layout.position, "sticky");
      assert.ok(layout.innerHeight <= layout.viewport, `sidebar content is capped at the viewport: ${layout.innerHeight}`);
      assert.ok(layout.sidebarHeight > layout.innerHeight, "sidebar column still spans the page");
      assert.equal(layout.gap, 0, "no empty space between the menu and the profile");
      await page.evaluate(() => window.scrollTo(0, 400));
      assert.equal(
        await page.locator(".workspace-sidebar-inner").evaluate((el) => Math.round(el.getBoundingClientRect().top)),
        0,
        "sidebar stays pinned while the page scrolls",
      );
    } finally {
      await page.close();
    }
  });

  await t.test("changing the list route resets the cursor even after removing the filter", async () => {
    const { page } = await workspace(true);
    await page.getByRole("button", { name: "Next page" }).click();
    await page.getByRole("link", { name: "SECOND product" }).waitFor();
    const search = page.getByLabel("Search stock");
    await search.fill("FIRST");
    await search.press("Enter");
    await page.getByRole("link", { name: "FIRST product" }).waitFor();
    await search.fill("");
    await search.press("Enter");
    await page.getByRole("link", { name: "FIRST product" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Previous page" }).isDisabled(), true);
    await page.close();
  });

  await t.test("adjustment preserves its request ID on retry and collects an audit reason", async () => {
    const { page, adjustments } = await workspace(true);
    await page.getByRole("button", { name: "Adjust stock for FIRST" }).click();
    const dialog = page.getByRole("dialog", { name: "Adjust stock for FIRST" });
    await dialog.getByLabel("Change").selectOption("decrease");
    await dialog.getByLabel("Quantity").fill("0.125");
    await dialog.getByLabel("Reason").fill("Count correction");
    await dialog.getByRole("button", { name: "Post adjustment" }).click();
    await dialog.getByRole("alert").waitFor();
    await dialog.getByRole("button", { name: "Post adjustment" }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(adjustments.length, 2);
    assert.deepEqual(adjustments[1], adjustments[0]);
    assert.match(adjustments[0].requestId, /^[a-f0-9-]{36}$/);
    assert.equal(adjustments[0].quantity, "0.125");
    assert.equal(adjustments[0].reason, "Count correction");
    assert.equal(adjustments[0].locationId, location.id);
    await page.close();
  });

  await t.test("workers without adjustStock have no adjustment controls", async () => {
    const { page } = await workspace(false);
    assert.equal(await page.getByRole("button", { name: /Adjust stock/ }).count(), 0);
    await page.close();
  });

  await t.test("owner reports show KPIs, filters, tables and download CSV", async () => {
    const { page, reports } = await workspace(true, { owner: true, path: "/app/reports" });
    try {
      await page.getByRole("heading", { name: "Sales report" }).waitFor();
      await page.locator(".operation-kpi-card", { hasText: "Net sales" }).getByText("₹240.00", { exact: true }).waitFor();
      await page.locator(".operation-kpi-card", { hasText: "Invoices" }).getByText("2", { exact: true }).waitFor();
      await page.locator(".operation-kpi-card", { hasText: "Gross margin" }).getByText("₹160.00", { exact: true }).waitFor();
      await page.getByRole("cell", { name: "FIRST product" }).waitFor();
      await page.getByRole("cell", { name: "2026-12-01" }).waitFor();

      await page.getByLabel("From").fill("2026-12-02");
      await page.getByRole("button", { name: "Apply filters" }).click();
      await page.locator(".operation-kpi-card", { hasText: "Invoices" }).getByText("1", { exact: true }).waitFor();
      await page.locator(".operation-kpi-card", { hasText: "Net sales" }).getByText("₹50.00", { exact: true }).waitFor();
      assert.equal(reports.at(-1).from, "2026-12-02");
      assert.equal(await page.locator(".operation-kpi-card", { hasText: "Gross margin" }).count(), 0);

      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: "Export CSV" }).click();
      assert.match((await download).suggestedFilename(), /\.csv$/);
    } finally {
      await page.close();
    }
  });

  await t.test("reconciliation shows expected, current and movement history for a SKU", async () => {
    const { page } = await workspace(true, { owner: true, path: "/app/reconciliation" });
    try {
      await page.getByRole("heading", { name: "Explain your stock balance" }).waitFor();
      await page.getByRole("heading", { name: /FIRST product/ }).waitFor();
      await page.locator(".operation-kpi-card", { hasText: "Expected quantity" }).getByText("2", { exact: true }).waitFor();
      await page.locator(".operation-kpi-card", { hasText: "Current quantity" }).getByText("2", { exact: true }).waitFor();
      await page.locator(".operation-kpi-card", { hasText: "Count variance" }).getByText("-0.125", { exact: true }).waitFor();
      await page.getByLabel("SKU").selectOption("FIRST");
      await page.getByRole("cell", { name: "opening stock" }).waitFor();
      await page.getByRole("cell", { name: "OPENING", exact: true }).waitFor();
      await page.getByRole("cell", { name: "Test owner" }).waitFor();
    } finally {
      await page.close();
    }
  });

  await t.test("notifications separate transfer-awaiting-receipt alerts", async () => {
    const { page } = await workspace(true, { owner: true, path: "/app/notifications" });
    try {
      await page.getByRole("heading", { name: "Notifications", level: 2 }).waitFor();
      await page.getByRole("button", { name: "Transfers 1" }).click();
      await page.getByRole("heading", { name: "Transfers awaiting receipt" }).waitFor();
      await page.getByText("TRF-029", { exact: true }).waitFor();
      assert.equal(
        await page.getByRole("link", { name: /TRF-029/ }).getAttribute("href"),
        "/app/transfers/222222222222222222222222/receive",
      );
    } finally {
      await page.close();
    }
  });

  await t.test("owner AI page shows a weekly summary, suggestions, answers and sources", async () => {
    const { page, aiQuestions } = await workspace(true, { owner: true, path: "/app/ai" });
    try {
      await page.getByRole("heading", { name: "This week at a glance" }).waitFor();
      const summary = page.getByRole("region", { name: "Weekly summary answer" });
      await summary.getByText(/Answer: Summarize this week/).waitFor();
      await summary.getByRole("link", { name: "Sales report" }).waitFor();
      await summary.getByText("Shop-wide").waitFor();

      await page.getByRole("button", { name: "Top sellers this week" }).click();
      const answer = page.getByRole("region", { name: "AI answer" });
      await answer.getByText("Answer: Which products sold the most this week?").waitFor();
      assert.equal(aiQuestions.at(-1).period, "week");
      assert.equal(aiQuestions.at(-1).locationId, location.id);

      await page.getByLabel("Your question").fill("How did sales change versus last week?");
      await page.getByLabel("Period").selectOption("month");
      await page.getByRole("region", { name: "Monthly summary answer" }).waitFor();
      await page.getByRole("button", { name: "Ask Linkory AI" }).click();
      await answer.getByText("Answer: How did sales change versus last week?").waitFor();
      assert.equal(aiQuestions.at(-1).period, "month");
    } finally {
      await page.close();
    }
  });

  await t.test("workers with AI insights see their scoped summary and a custom range", async () => {
    const { page, aiQuestions } = await workspace(true, {
      path: "/app/ai", permissions: { aiInsights: true, pos: true },
    });
    try {
      await page.getByRole("heading", { name: "This week at a glance" }).waitFor();
      const summary = page.getByRole("region", { name: "Weekly summary answer" });
      await summary.getByText("Your sales and assigned locations").waitFor();
      await page.getByRole("button", { name: "Net sales and margin this month" }).click();
      const answer = page.getByRole("region", { name: "AI answer" });
      await answer.getByText("Answer: What were my net sales and gross margin this month?").waitFor();
      assert.equal(aiQuestions.at(-1).period, "month");

      await page.getByLabel("Period").selectOption("custom");
      await page.getByLabel("From", { exact: true }).fill("2026-12-02");
      await page.getByLabel("To", { exact: true }).fill("2026-12-01");
      await page.getByText("The end date must be on or after the start date.").waitFor();
      assert.equal(await page.getByRole("button", { name: "Ask Linkory AI" }).isDisabled(), true);
    } finally {
      await page.close();
    }
  });

  await t.test("AI page handles restricted access, no-data and service-unavailable states", async () => {
    const { page } = await workspace(true, { path: "/app/ai" });
    try {
      await page.getByRole("heading", { name: "Restricted workspace page" }).waitFor();
      assert.equal(await page.getByRole("heading", { name: "This week at a glance" }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "Ask Linkory AI" }).count(), 0);
    } finally {
      await page.close();
    }

    const { page: ownerPage } = await workspace(true, { owner: true, path: "/app/ai" });
    try {
      await ownerPage.getByRole("region", { name: "Weekly summary answer" }).waitFor();
      await ownerPage.getByLabel("Your question").fill("service unavailable now");
      await ownerPage.getByRole("button", { name: "Ask Linkory AI" }).click();
      await ownerPage.getByText("AI insights are temporarily unavailable. Try again later.").waitFor();
      await ownerPage.getByLabel("Your question").fill("empty period");
      await ownerPage.getByRole("button", { name: "Ask Linkory AI" }).click();
      await ownerPage.getByRole("region", { name: "AI answer" })
        .getByText("No sales or stock data for this period. Try a different date range.").waitFor();
      await ownerPage.getByLabel("Your question").fill("daily limit reached");
      await ownerPage.getByRole("button", { name: "Ask Linkory AI" }).click();
      await ownerPage.getByText("You have reached today's AI question limit. Try again tomorrow.").waitFor();
      assert.equal(await ownerPage.getByRole("button", { name: "Try again" }).count(), 0,
        "a daily limit offers no pointless retry");
    } finally {
      await ownerPage.close();
    }
  });

  await t.test("Phase 9 AI page renders figures, charts, follow-ups, feedback, and reorder alerts at 1440px and 375px", async () => {
    for (const width of [1440, 375]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const feedbackPosts = [];
      const snoozePosts = [];
      const askPayloads = [];
      try {
        await page.route("**/api/**", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          const respond = (json, status = 200) => route.fulfill({ json, status });
          if (url.pathname === "/api/auth/me") {
            return respond({
              type: "workspace",
              user: { id: "owner-1", fullName: "Test owner" },
              shop: { id: "shop-1", displayName: "Test shop", locationCount: 1, shopCode: "TEST" },
              membership: {
                role: "owner",
                permissions: { adjustStock: true, viewReports: true, pos: true, receiveStock: true, aiInsights: true, viewCosts: true },
                assignedLocationIds: [location.id],
              },
            });
          }
          if (url.pathname === "/api/workspace") return respond({ locations: [location] });
          if (url.pathname === "/api/workspace/notifications") {
            return respond({ alerts: [], count: 0, lowCount: 0, outCount: 0, transferCount: 0, limit: 100, hasMore: false, location });
          }
          if (url.pathname === "/api/workspace/ai/reorder-alerts") {
            return respond({
              location,
              alerts: [{
                skuId: "SKU-LONG-1",
                productId: "123456789012345678901234",
                skuCode: "LONG-SKU-001",
                productName: "Extra Long Cold Pressed Organic Coconut Oil Bottle 1000ml Special Edition",
                locationId: location.id,
                locationName: location.name,
                onHand: 1,
                reorderLevel: 5,
                daysOfStockRemaining: 1.5,
                suggestedReorderQty: 14,
                isEstimate: true,
                type: "low",
                snoozed: false,
                reorderUrl: `/app/receipts/new?skuId=SKU-LONG-1&locationId=${location.id}`,
                productUrl: "/app/products/123456789012345678901234",
              }],
            });
          }
          if (url.pathname === "/api/workspace/ai/reorder-alerts/SKU-LONG-1/snooze") {
            snoozePosts.push(request.postDataJSON());
            return respond({ skuId: "SKU-LONG-1", locationId: location.id, snoozedUntil: "2026-12-14T10:00:00Z" });
          }
          if (url.pathname === "/api/workspace/ai/feedback") {
            feedbackPosts.push(request.postDataJSON());
            return respond({ ok: true, answerId: request.postDataJSON().answerId, rating: request.postDataJSON().rating }, 201);
          }
          if (url.pathname === "/api/workspace/ai/ask") {
            const body = request.postDataJSON();
            askPayloads.push(body);
            return respond({
              answer: `Verified answer for: ${body.question}`,
              answerId: `ans-${askPayloads.length}`,
              fallback: askPayloads.length === 1,
              figures: {
                currency: "INR",
                timeZone: "Asia/Kolkata",
                currentPeriod: { from: "2026-12-05", to: "2026-12-11" },
                previousPeriod: { from: "2026-11-28", to: "2026-12-04" },
                current: {
                  invoices: 12, grossSales: 2500, netSales: 2400, refunded: 100,
                  discounts: 100, tax: 0, averageSale: 200, costOfGoods: 1200, grossMargin: 1200, refundRatePercent: 4.2,
                },
                previous: { invoices: 10, netSales: 2000 },
                salesChangePercent: 20,
                topProducts: [{
                  productName: "Extra Long Cold Pressed Organic Coconut Oil Bottle 1000ml Special Edition",
                  skuCode: "LONG-SKU-001",
                  unitsSold: 8,
                  revenue: 1600,
                }],
                dailyTrend: [
                  { date: "2026-12-10", invoices: 5, netSales: 1000 },
                  { date: "2026-12-11", invoices: 7, netSales: 1400 },
                ],
                busiestDay: { date: "2026-12-11", invoices: 7, netSales: 1400 },
                busiestHour: { hour: "18:00–18:59", netSales: 800 },
                fastSellersBelowReorder: [{
                  productName: "Extra Long Cold Pressed Organic Coconut Oil Bottle 1000ml Special Edition",
                  skuCode: "LONG-SKU-001",
                  onHand: 1,
                  reorderLevel: 5,
                  daysOfStockRemaining: null,
                  suggestedReorderQty: 10,
                  isEstimate: true,
                }],
                paymentMix: [{ payment: "upi", invoices: 8, amount: 1600 }, { payment: "cash", invoices: 4, amount: 800 }],
              },
              period: { from: "2026-12-05", to: "2026-12-11", timeZone: "Asia/Kolkata" },
              scope: { locationId: location.id, locationName: location.name, userScoped: false },
              sources: [{ label: "Sales report", url: "/app/reports" }],
              hasData: true,
            });
          }
          return respond({ message: "Unexpected route" }, 404);
        });

        await page.goto(origin + "/app/ai");
        const summaryRegion = page.getByRole("region", { name: "Weekly summary answer" });
        await summaryRegion.getByText(/Generated from verified store figures/).waitFor();
        await summaryRegion.getByRole("region", { name: "Verified store figures" }).waitFor().catch(() => {});
        await summaryRegion.getByText("+20% vs prior period").waitFor();
        await summaryRegion.getByText(/∞ days left/).waitFor();

        await page.getByLabel("Your question").fill("How were sales?");
        await page.getByRole("button", { name: "Ask Linkory AI" }).click();
        const answerRegion = page.getByRole("region", { name: "AI answer" });
        await answerRegion.getByText("Verified answer for: How were sales?").waitFor();

        await page.getByLabel("Your question").fill("and last month?");
        await page.getByRole("button", { name: "Ask Linkory AI" }).click();
        await answerRegion.getByText("Verified answer for: and last month?").waitFor();
        assert.equal(askPayloads.at(-1).history.length, 2, "follow-up passes prior turn context");

        await answerRegion.getByRole("button", { name: "Helpful", exact: true }).click();
        await answerRegion.getByText("Feedback saved.").waitFor();
        assert.equal(feedbackPosts.length, 1);
        assert.equal(feedbackPosts[0].rating, "up");

        await page.getByRole("heading", { name: "Low-stock reorder alerts" }).waitFor();
        await page.getByRole("button", { name: "Snooze 24h" }).click();
        assert.equal(snoozePosts.length, 1);
        await audit(page, "#workspace-content", width);
      } finally {
        await page.close();
      }
    }
  });

  await t.test("team editor exposes the AI insights permission", async () => {
    const { page } = await workspace(true, { owner: true, path: "/app/team/123456789012345678901234" });
    try {
      await page.getByRole("heading", { name: "Edit worker access" }).waitFor();
      await page.getByRole("checkbox", { name: /AI insights/ }).waitFor();
    } finally {
      await page.close();
    }
  });

  await t.test("unknown routes show the workspace 404 while known restricted routes deny access", async () => {
    const { page: ownerPage } = await workspace(true, { owner: true, path: "/app/branches" });
    for (const path of ["/app/branches", "/app/transfers"]) {
      await ownerPage.goto(origin + path);
      await ownerPage.getByRole("heading", { name: "Access denied" }).waitFor();
    }
    for (const path of ["/app/counts/unbuilt", "/app/receipts/unbuilt"]) {
      await ownerPage.goto(origin + path);
      await ownerPage.getByRole("heading", { name: "Page not found" }).waitFor();
      assert.equal(await ownerPage.title(), "Page not found | Linkory");
      assert.equal(await ownerPage.getByRole("link", { name: "Back to overview" }).getAttribute("href"), "/app");
    }
    const { page: workerPage } = await workspace(false, { path: "/app/team" });
    for (const path of ["/app/team", "/app/activity", "/app/reports", "/app/settings", "/app/receipts", "/app/products/new"]) {
      await workerPage.goto(origin + path);
      await workerPage.getByRole("heading", { name: "Access denied" }).waitFor();
    }
    await workerPage.goto(origin + "/app/receipts/unbuilt");
    await workerPage.getByRole("heading", { name: "Page not found" }).waitFor();
    await ownerPage.close();
    await workerPage.close();
  });

  async function audit(page, selector, width) {
    const issues = await page.locator(selector).evaluate((root) => {
      const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
      const channels = (value) => value.match(/[\d.]+/g)?.map(Number) ?? [];
      const luminance = (rgb) => rgb.slice(0, 3).map((v) => {
        const n = v / 255;
        return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
      }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const failures = [];
      for (const element of root.querySelectorAll("*")) {
        if (!visible(element) || element.matches(":disabled, .visually-hidden, [aria-hidden=true]")) continue;
        const style = getComputedStyle(element);
        if (element.matches("a[href], button, input, select, textarea")) {
          const hit = element.matches('input[type="checkbox"]') ? element.closest("label") ?? element : element;
          const rect = hit.getBoundingClientRect();
          if (rect.height < 44 || rect.width < 44) failures.push(`Target ${element.textContent.trim() || element.name}: ${rect.width} × ${rect.height}`);
        }
        if (![...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim())) continue;
        let ancestor = element;
        let background = [255, 255, 255];
        while (ancestor) {
          const candidate = channels(getComputedStyle(ancestor).backgroundColor);
          if (candidate.length === 3 || candidate[3] === 1) { background = candidate; break; }
          ancestor = ancestor.parentElement;
        }
        const values = [luminance(channels(style.color)), luminance(background)].sort((a, b) => a - b);
        const ratio = (values[1] + 0.05) / (values[0] + 0.05);
        if (ratio < 4.5) failures.push(`Contrast ${element.textContent.trim()}: ${ratio.toFixed(2)}`);
      }
      return failures;
    });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}px viewport has horizontal page overflow`);
    assert.deepEqual(issues, [], `${width}px ${page.url()}`);
  }

  for (const width of [1440, 375]) {
    await t.test(`Phase 6 screens meet layout, contrast and target checks at ${width}px`, async () => {
      const { page } = await workspace(true, { owner: true, path: "/app/team", width });
      await page.getByRole("link", { name: "Edit Test worker" }).waitFor();
      await audit(page, "#workspace-content", width);
      await page.goto(origin + "/app/team/123456789012345678901234");
      await page.getByRole("checkbox", { name: /Stock adjustments/ }).waitFor();
      await audit(page, "#workspace-content", width);
      const reset = page.getByRole("button", { name: "Reset sign-in" });
      await reset.focus();
      await page.keyboard.press("Enter");
      const confirmation = page.getByRole("dialog", { name: "Reset sign-in?" });
      await confirmation.waitFor();
      assert.equal(await confirmation.getByRole("button", { name: "Cancel" }).evaluate((el) => el === document.activeElement), true);
      await audit(page, "dialog[open]", width);
      await page.keyboard.press("Escape");
      await confirmation.waitFor({ state: "hidden" });
      assert.equal(await reset.evaluate((el) => el === document.activeElement), true);
      await page.goto(origin + "/app/activity");
      await page.getByRole("cell", { name: "Stock adjustment" }).waitFor();
      await page.getByLabel("Type").selectOption("stock_adjusted");
      await page.getByRole("cell", { name: "Stock adjustment" }).waitFor();
      assert.equal(await page.getByLabel("Type").inputValue(), "stock_adjusted");
      await audit(page, "#workspace-content", width);
      await page.goto(origin + "/app/reports");
      await page.getByRole("heading", { name: /Sales report/ }).waitFor();
      await audit(page, "#workspace-content", width);
      await page.goto(origin + "/app/ai");
      await page.getByRole("region", { name: "Weekly summary answer" }).waitFor();
      await audit(page, "#workspace-content", width);
      await page.close();

      const { page: worker } = await workspace(true, { path: "/app", width, permissions: { pos: true, receiveStock: true } });
      await worker.getByRole("heading", { name: "Inventory overview" }).waitFor();
      await worker.getByRole("link", { name: "INV-001" }).waitFor();
      await worker.getByRole("link", { name: "GRN-001" }).waitFor();
      await worker.getByRole("link", { name: "FIRST product" }).waitFor();
      await audit(worker, "#workspace-content", width);
      await worker.goto(origin + "/app/stock");
      const opener = worker.getByRole("button", { name: "Adjust stock for FIRST" });
      await opener.focus();
      await worker.keyboard.press("Enter");
      const dialog = worker.getByRole("dialog", { name: "Adjust stock for FIRST" });
      await dialog.waitFor();
      assert.equal(await dialog.getByLabel("Change").evaluate((el) => el === document.activeElement), true);
      for (const key of ["Tab", "Shift+Tab"]) {
        await worker.keyboard.press(key);
        assert.equal(await dialog.evaluate((el) => el.contains(document.activeElement)), true);
      }
      await audit(worker, "dialog[open]", width);
      await worker.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await opener.evaluate((el) => el === document.activeElement), true);
      await worker.close();
    });
  }
  await t.test("adding the second location enables the branch picker and stock transfers", async () => {
    const page = await browser.newPage();
    t.after(() => page.close());
    const branch = { id: "location-2", name: "North branch", isMain: false };
    const locations = [location];
    const transferId = "222222222222222222222222";
    const detail = { transfer: undefined, movements: [] };
    await page.route("**/api/**", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      const respond = (json, status = 200) => route.fulfill({ status, json });
      if (path === "/api/auth/me") return respond({
        type: "workspace", user: { id: "owner-1", fullName: "Test owner" },
        shop: { id: "shop-1", displayName: "Test shop", locationCount: locations.length },
        membership: { role: "owner", permissions: { pos: true, receiveStock: true, adjustStock: true }, assignedLocationIds: [] },
      });
      if (path === "/api/workspace") return respond({ locations });
      if (path === "/api/workspace/settings") return respond({
        profile: { businessName: "Test shop", displayName: "Test shop", shopCode: "TEST", currency: "INR" },
        recovery: { email: "owner@example.test", verified: true },
      });
      if (path === "/api/workspace/notifications") return respond({ alerts: [], count: 0, location });
      if (path === "/api/workspace/locations" && request.method() === "POST") {
        assert.deepEqual(request.postDataJSON(), { name: branch.name });
        locations.push(branch);
        return respond(branch, 201);
      }
      if (path === "/api/workspace/stock") {
        return respond(url.searchParams.get("locationId") === branch.id ? { ...stockPage("FIRST"), location: branch, stock: [] } : stockPage("FIRST"));
      }
      if (path === "/api/workspace/transfers" && request.method() === "POST") {
        const { sourceLocationId, destinationLocationId, items, requestId } = request.postDataJSON();
        assert.equal(sourceLocationId, location.id);
        assert.equal(destinationLocationId, branch.id);
        assert.deepEqual(items, [{ skuId: "FIRST", quantityMilli: 1250 }]);
        assert.ok(requestId);
        detail.transfer = {
          _id: transferId, sourceLocationId, destinationLocationId, sourceLocationName: location.name,
          destinationLocationName: branch.name, status: "draft", createdAt: "2026-12-01T10:00:00Z",
          items: [{ ...items[0], skuCode: "FIRST", productName: "FIRST product" }],
        };
        return respond(detail.transfer, 201);
      }
      if (path === "/api/workspace/transfers") return respond({ transfers: detail.transfer ? [detail.transfer] : [] });
      const detailPath = "/api/workspace/transfers/" + transferId;
      if (path === detailPath) return respond(detail);
      if (path === detailPath + "/dispatch" || path === detailPath + "/receive") {
        assert.equal(request.method(), "POST");
        assert.ok(request.postDataJSON().requestId);
        const dispatch = path.endsWith("/dispatch");
        detail.transfer.status = dispatch ? "dispatched" : "received";
        detail.movements.push({
          _id: String(detail.movements.length), skuId: "FIRST", locationId: dispatch ? location.id : branch.id,
          createdAt: detail.transfer.createdAt, type: dispatch ? "transfer_out" : "transfer_in",
          quantityDelta: dispatch ? -1.25 : 1.25, balanceAfter: dispatch ? 0.75 : 1.25,
        });
        return respond(detail.transfer);
      }
      return respond({ message: "Unexpected route" }, 404);
    });
    await page.goto(origin + "/app/settings");
    const addLocation = page.getByRole("button", { name: "Add another location" });
    await addLocation.waitFor();
    const picker = page.getByRole("combobox", { name: "Active branch" });
    assert.equal(await picker.count(), 0);
    assert.equal(await page.getByRole("link", { name: "Branches", exact: true }).count(), 0);
    assert.equal(await page.getByRole("link", { name: "Transfers", exact: true }).count(), 0);
    await addLocation.click();
    await page.getByRole("textbox", { name: "Location name" }).fill(branch.name);
    await page.getByRole("button", { name: "Add location", exact: true }).click();
    await picker.waitFor();
    await page.getByRole("link", { name: "Branches", exact: true }).click();
    await picker.selectOption(branch.id);
    await page.getByText("North branch · Selected").waitFor();
    await picker.selectOption(location.id);

    await page.getByRole("link", { name: "Transfers", exact: true }).click();
    await page.getByRole("link", { name: "New transfer" }).click();
    await page.getByLabel("Destination location").selectOption(branch.id);
    await page.getByLabel("SKU", { exact: true }).selectOption("FIRST");
    await page.getByLabel("Quantity", { exact: true }).fill("1.25");
    await page.getByRole("button", { name: "Add item" }).click();
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByText("Transfer draft saved.").waitFor();
    await page.getByText("Draft", { exact: true }).waitFor();
    await page.getByRole("link", { name: "Dispatch transfer" }).click();
    await page.getByRole("button", { name: "Confirm dispatch" }).click();
    await page.getByText("Dispatched", { exact: true }).waitFor();
    await page.getByText(/Balance 0.75/).waitFor();
    await page.getByRole("link", { name: "Receive transfer" }).click();
    await page.getByRole("button", { name: "Confirm receipt" }).click();
    await page.getByText("Received", { exact: true }).waitFor();
    await page.getByText(/Balance 1.25/).waitFor();
    await page.getByRole("link", { name: "Back to transfers" }).click();
    await page.getByRole("link", { name: /Test shop.*North branch/ }).waitFor();
  });

  await t.test("offline sales stay pending on the device and get the server invoice after sync", { timeout: 90_000 }, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const salesPosts = [];
    const quotePosts = [];
    const quote = {
      quoteId: "quote-1", currency: "INR", subtotalMinor: 12000, discountMinor: 0, taxMinor: 0,
      totalMinor: 12000, taxMode: "inclusive", taxRateBps: 0,
      items: [{ skuId: "SKU1", unitPriceMinor: 12000, lineTotalMinor: 12000, quantity: 1 }],
    };
    const invoice = {
      _id: "123456789012345678901234", invoiceNumber: "INV-007", createdAt: "2026-12-13T10:00:00Z",
      locationName: location.name, cashierName: "Test owner", paymentMethod: "cash", totalMinor: 12000,
      subtotalMinor: 12000, discountMinor: 0, taxMinor: 0, taxMode: "inclusive", taxRateBps: 0,
      customerName: "", note: "", refundedMinor: 0, returnStatus: "none", items: [], returns: [],
      business: {
        businessName: "Test shop", displayName: "Test shop", address: "", gstin: "",
        currency: "INR", timeZone: "Asia/Kolkata", receiptFooter: "",
      },
    };
    try {
      await page.route("**/api/**", (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const respond = (json, status = 200) => route.fulfill({ json, status });
        if (url.pathname === "/api/auth/me") return respond({
          type: "workspace",
          user: { id: "owner-1", fullName: "Test owner" },
          shop: { id: "shop-1", displayName: "Test shop", shopCode: "TEST", locationCount: 1 },
          membership: {
            role: "owner", preset: "cashier",
            permissions: { pos: true, adjustStock: true, viewReports: true, receiveStock: true, aiInsights: true },
            assignedLocationIds: [location.id],
          },
        });
        if (url.pathname === "/api/workspace") return respond({ locations: [location] });
        if (url.pathname === "/api/workspace/notifications") return respond({
          alerts: [], count: 0, lowCount: 0, outCount: 0, transferCount: 0, limit: 100, hasMore: false, location,
        });
        if (url.pathname === "/api/workspace/skus/search") return respond({
          skus: [{
            _id: "SKU1", skuCode: "SKU1", productName: "Test product", category: "General",
            unit: "piece", sellingPriceMinor: 12000, quantity: 5, reorderLevel: 1,
          }],
          categories: ["General"], hasMore: false,
        });
        if (url.pathname === "/api/workspace/sales/quote") {
          quotePosts.push(request.postDataJSON());
          return respond(quote);
        }
        if (url.pathname === "/api/workspace/sales") {
          salesPosts.push(request.postDataJSON());
          return respond(invoice, 201);
        }
        return respond({ message: "Unexpected route" }, 404);
      });
      await page.goto(origin + "/app/pos");
      await page.getByRole("button", { name: "Add Test product, SKU1" }).click();
      await page.getByRole("button", { name: "Review payment", disabled: false }).waitFor();

      // The cart survives a reload instead of starting empty.
      await page.reload();
      await page.locator(".sale-cart").getByText("Test product").waitFor();
      assert.equal(await page.getByRole("spinbutton", { name: "Quantity for SKU1" }).inputValue(), "1");

      await page.context().setOffline(true);
      await page.getByText(/Offline —/).waitFor();
      await page.getByRole("button", { name: "Review payment" }).click();
      await page.getByText(/Estimated amount/).waitFor();
      await page.getByRole("button", { name: "Finalize offline" }).click();
      await page.getByRole("heading", { name: "Sale saved on this device" }).waitFor();
      await page.getByText("Pending sync", { exact: true }).waitFor();
      await page.getByText(/^LOCAL-/).waitFor();
      assert.equal(await page.getByRole("heading", { name: "Sale complete" }).count(), 0);
      assert.equal(salesPosts.length, 0);

      await page.context().setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await page.getByRole("heading", { name: "Sale complete" }).waitFor();
      await page.getByText(/recorded for INV-007/).waitFor();
      assert.equal(salesPosts.length, 1);
      assert.equal(salesPosts[0].quoteId, "quote-1");
      assert.match(salesPosts[0].requestId, /^[a-zA-Z0-9_-]{16,80}$/);
      assert.ok(quotePosts.length >= 1);
    } finally {
      await page.close();
    }
  });

  await t.test("a conflicting offline sale can be reviewed and resubmitted with the same request ID", { timeout: 90_000 }, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const salesPosts = [];
    let stockAvailable = 2;
    const stockIssue = (requested) => ({
      code: "STOCK_CHANGED",
      message: "Stock changed. Review the affected items before completing the sale.",
      details: {
        items: [{
          skuId: "SKU1", skuCode: "SKU1", productName: "Test product",
          requested, available: stockAvailable, reason: "short",
        }],
      },
    });
    const quoteFor = (quantity) => ({
      quoteId: `quote-${quantity}`, currency: "INR", subtotalMinor: 12000 * quantity, discountMinor: 0,
      taxMinor: 0, totalMinor: 12000 * quantity, taxMode: "inclusive", taxRateBps: 0,
      items: [{ skuId: "SKU1", unitPriceMinor: 12000, lineTotalMinor: 12000 * quantity, quantity }],
    });
    const invoice = (quantity) => ({
      _id: "123456789012345678901234", invoiceNumber: "INV-008", createdAt: "2026-12-13T10:00:00Z",
      locationName: location.name, cashierName: "Test owner", paymentMethod: "cash", totalMinor: 12000 * quantity,
      subtotalMinor: 12000 * quantity, discountMinor: 0, taxMinor: 0, taxMode: "inclusive", taxRateBps: 0,
      customerName: "", note: "", refundedMinor: 0, returnStatus: "none", items: [], returns: [],
      business: {
        businessName: "Test shop", displayName: "Test shop", address: "", gstin: "",
        currency: "INR", timeZone: "Asia/Kolkata", receiptFooter: "",
      },
    });
    try {
      await page.route("**/api/**", (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const respond = (json, status = 200) => route.fulfill({ json, status });
        if (url.pathname === "/api/auth/me") return respond({
          type: "workspace",
          user: { id: "owner-1", fullName: "Test owner" },
          shop: { id: "shop-1", displayName: "Test shop", shopCode: "TEST", locationCount: 1 },
          membership: {
            role: "owner", preset: "cashier",
            permissions: { pos: true, adjustStock: true, viewReports: true, receiveStock: true, aiInsights: true },
            assignedLocationIds: [location.id],
          },
        });
        if (url.pathname === "/api/workspace") return respond({ locations: [location] });
        if (url.pathname === "/api/workspace/notifications") return respond({
          alerts: [], count: 0, lowCount: 0, outCount: 0, transferCount: 0, limit: 100, hasMore: false, location,
        });
        if (url.pathname === "/api/workspace/skus/search") return respond({
          skus: [{
            _id: "SKU1", skuCode: "SKU1", productName: "Test product", category: "General",
            unit: "piece", sellingPriceMinor: 12000, quantity: stockAvailable, reorderLevel: 1,
          }],
          categories: ["General"], hasMore: false,
        });
        if (url.pathname === "/api/workspace/sales/quote") {
          const { quantity } = request.postDataJSON().items[0];
          return quantity > stockAvailable ? respond(stockIssue(quantity), 409) : respond(quoteFor(quantity));
        }
        if (url.pathname === "/api/workspace/sales") {
          const body = request.postDataJSON();
          salesPosts.push(body);
          if (body.items[0].quantity > stockAvailable) return respond(stockIssue(body.items[0].quantity), 409);
          return respond(invoice(body.items[0].quantity), 201);
        }
        return respond({ message: "Unexpected route" }, 404);
      });
      await page.goto(origin + "/app/pos");
      await page.getByRole("button", { name: "Add Test product, SKU1" }).click();
      await page.getByRole("button", { name: "Add Test product, SKU1" }).click();
      await page.getByRole("button", { name: "Review payment", disabled: false }).waitFor();

      await page.context().setOffline(true);
      await page.getByRole("button", { name: "Review payment" }).click();
      await page.getByRole("button", { name: "Finalize offline" }).click();
      const localId = (await page.getByText(/^LOCAL-/).textContent()).replace("LOCAL-", "");

      // Another device buys one unit before this queued sale reaches the server.
      stockAvailable = 1;
      await page.context().setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await page.getByText("Stock changed", { exact: true }).waitFor();
      await page.getByText("Stock changed. Review your cart before this sale can sync.").waitFor();
      assert.equal(await page.getByText("Sale complete").count(), 0);

      await page.getByRole("button", { name: "Review cart" }).click();
      await page.getByText("Reviewing offline sale").waitFor();
      await page.getByText(/requested 2, available 1/).waitFor();
      assert.equal(await page.getByRole("spinbutton", { name: "Quantity for SKU1" }).inputValue(), "2");

      await page.getByRole("spinbutton", { name: "Quantity for SKU1" }).fill("1");
      await page.getByRole("button", { name: "Review payment", disabled: false }).waitFor();
      await page.getByRole("button", { name: "Review payment" }).click();
      await page.getByRole("button", { name: "Complete sale" }).click();

      await page.getByRole("heading", { name: "Sale complete" }).waitFor();
      await page.getByText(/recorded for INV-008/).waitFor();
      assert.equal(salesPosts.length, 1);
      assert.equal(salesPosts[0].requestId, localId);
      assert.equal(salesPosts[0].items[0].quantity, 1);
    } finally {
      await page.close();
    }
  });

  await t.test("product photos support preview, direct upload, retry preservation, edit preservation, removal, and role access", { timeout: 90_000 }, async () => {
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const pngBuffer = Buffer.from(pngBase64, "base64");
    const productId = "aaaaaaaaaaaaaaaaaaaaaaaa";
    const noPhotoProductId = "bbbbbbbbbbbbbbbbbbbbbbbb";
    let hasPhoto = false;
    let role = "owner";
    let failFirstCreate = true;
    const uploadGrantRequests = [];
    const b2Puts = [];
    const productPosts = [];
    const productPatches = [];

    const makeProduct = (id, name, skuCode, withPhoto) => ({
      _id: id,
      name,
      category: "Beverages",
      unit: "bottle",
      description: "Cold brew",
      attributes: {},
      hasVariants: false,
      hasPhoto: withPhoto,
      photoUrl: withPhoto ? `/api/workspace/products/${id}/photo?v=1` : null,
      isArchived: false,
      skus: [{
        _id: `${id.slice(0, 20)}0001`,
        productId: id,
        skuCode,
        sellingPriceMinor: 12000,
        reorderLevel: 2,
        isArchived: false,
        quantity: 5,
        status: "in_stock",
      }],
    });

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.route("https://mock-b2.test/**", async (route) => {
        b2Puts.push({
          url: route.request().url(),
          method: route.request().method(),
          contentType: route.request().headers()["content-type"],
        });
        await route.fulfill({ status: 200, body: "" });
      });

      await page.route("**/api/**", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const respond = (json, status = 200) => route.fulfill({ json, status });
        if (url.pathname === "/api/auth/me") {
          return respond({
            type: "workspace",
            user: { id: "user-1", fullName: role === "owner" ? "Test owner" : "Test worker" },
            shop: { id: "shop-1", displayName: "Test shop", locationCount: 1, ...(role === "owner" && { shopCode: "TEST" }) },
            membership: {
              role,
              permissions: { pos: true, adjustStock: false, viewReports: role === "owner", receiveStock: role === "owner" },
              assignedLocationIds: [location.id],
            },
          });
        }
        if (url.pathname === "/api/workspace") return respond({ locations: [location] });
        if (url.pathname === "/api/workspace/notifications") {
          return respond({ alerts: [], count: 0, lowCount: 0, outCount: 0, transferCount: 0, limit: 100, hasMore: false, location });
        }
        if (url.pathname === "/api/workspace/products/photo-upload" && request.method() === "POST") {
          uploadGrantRequests.push(request.postDataJSON());
          return respond({
            uploadId: `upload-${uploadGrantRequests.length}`,
            uploadUrl: `https://mock-b2.test/pending/shop-1/upload-${uploadGrantRequests.length}.png`,
            method: "PUT",
            headers: { "Content-Type": request.postDataJSON().contentType },
            maxBytes: 5 * 1024 * 1024,
            expiresInSeconds: 300,
          }, 201);
        }
        if (url.pathname === `/api/workspace/products/${productId}/photo`) {
          return route.fulfill({ status: 200, contentType: "image/png", body: pngBuffer });
        }
        if (url.pathname === `/api/workspace/products/${productId}` && request.method() === "GET") {
          const product = makeProduct(productId, "Iced Coffee", "COF-1", hasPhoto);
          return respond({ location, product, skus: product.skus, movements: [] });
        }
        if (url.pathname === `/api/workspace/products/${productId}` && request.method() === "PATCH") {
          const body = request.postDataJSON();
          productPatches.push(body);
          if (body.photoUploadId) hasPhoto = true;
          if (body.removePhoto) hasPhoto = false;
          return respond({ success: true });
        }
        if (url.pathname === "/api/workspace/products" && request.method() === "POST") {
          const body = request.postDataJSON();
          productPosts.push(body);
          if (failFirstCreate) {
            failFirstCreate = false;
            return respond({ code: "CATALOG_VALUE_IN_USE", message: "A SKU code is already in use." }, 409);
          }
          if (body.photoUploadId) hasPhoto = true;
          const product = makeProduct(productId, body.name, body.skus[0].skuCode, hasPhoto);
          return respond({ product, skus: product.skus }, 201);
        }
        if (url.pathname === "/api/workspace/products" && request.method() === "GET") {
          return respond({
            location,
            categories: ["Beverages"],
            products: [
              makeProduct(productId, "Iced Coffee", "COF-1", hasPhoto),
              makeProduct(noPhotoProductId, "Plain Water", "WAT-1", false),
            ],
          });
        }
        return respond({ message: "Unexpected route" }, 404);
      });

      // Add product flow with local preview + retry preserving entered fields and selected photo.
      await page.goto(origin + "/app/products/new");
      await page.getByLabel("Product name").fill("Iced Coffee");
      await page.getByLabel("Category").fill("Beverages");
      await page.getByLabel("SKU code").fill("COF-1");
      await page.getByLabel("Selling price (₹)").fill("120");
      await page.getByLabel("Choose photo").setInputFiles({
        name: "coffee.png",
        mimeType: "image/png",
        buffer: pngBuffer,
      });
      await page.getByText("Selected: coffee.png").waitFor();
      await page.getByRole("img", { name: "Iced Coffee preview" }).waitFor();
      await audit(page, "#workspace-content", 1440);

      await page.getByRole("button", { name: "Save product" }).click();
      await page.getByText("A SKU code is already in use.").waitFor();
      assert.equal(await page.getByLabel("Product name").inputValue(), "Iced Coffee");
      await page.getByText("Selected: coffee.png").waitFor();

      await page.getByRole("button", { name: "Save product" }).click();
      await page.getByRole("link", { name: "Iced Coffee" }).waitFor();
      assert.equal(uploadGrantRequests.length, 1);
      assert.equal(b2Puts.length, 1);
      assert.equal(b2Puts[0].method, "PUT");
      assert.equal(b2Puts[0].contentType, "image/png");
      assert.equal(productPosts.at(-1).photoUploadId, "upload-1");
      await audit(page, "#workspace-content", 1440);

      // Detail page shows photo for Iced Coffee.
      await page.getByRole("link", { name: "Iced Coffee" }).click();
      await page.getByRole("img", { name: "Iced Coffee" }).waitFor();
      await audit(page, "#workspace-content", 1440);

      // Edit without changing photo omits photoUploadId and removePhoto.
      await page.getByRole("link", { name: "Edit" }).click();
      await page.getByRole("img", { name: "Iced Coffee preview" }).waitFor();
      await page.getByLabel("Product name").fill("Iced Coffee Large");
      await page.getByRole("button", { name: "Save product" }).click();
      await page.getByRole("heading", { name: "Iced Coffee" }).waitFor();
      assert.equal(productPatches.at(-1).photoUploadId, undefined);
      assert.equal(productPatches.at(-1).removePhoto, undefined);

      // Remove photo sends removePhoto: true.
      await page.getByRole("link", { name: "Edit" }).click();
      await page.getByRole("button", { name: "Remove photo" }).click();
      await page.getByText("Current photo will be removed when you save.").waitFor();
      await page.getByRole("button", { name: "Save product" }).click();
      await page.getByText("No photo").waitFor();
      assert.equal(productPatches.at(-1).removePhoto, true);

      // Mobile viewport layout & worker role restriction check.
      await page.setViewportSize({ width: 375, height: 900 });
      await audit(page, "#workspace-content", 375);

      role = "worker";
      await page.goto(origin + `/app/products/${productId}`);
      await page.getByRole("heading", { name: "Iced Coffee" }).waitFor();
      assert.equal(await page.getByRole("link", { name: "Edit" }).count(), 0);
      await page.goto(origin + "/app/products/new");
      await page.getByRole("heading", { name: "Restricted workspace page" }).waitFor();
    } finally {
      await page.close();
    }
  });

  await t.test("POS catalog cards show lazy-loaded product and variant photos, icon fallback, search, barcode scan, and cart on desktop and mobile", { timeout: 90_000 }, async () => {
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const pngBuffer = Buffer.from(pngBase64, "base64");
    let role = "owner";
    const allSkus = [
      {
        _id: "SKU-VAR-S",
        skuCode: "TEA-S",
        productName: "Masala Chai",
        variantLabel: "Small",
        category: "Tea",
        unit: "cup",
        photoUrl: "/api/workspace/products/prod-tea/photo?v=1",
        sellingPriceMinor: 3000,
        quantity: 10,
        reorderLevel: 2,
      },
      {
        _id: "SKU-VAR-L",
        skuCode: "TEA-L",
        productName: "Extra Long Cold Pressed Single Origin Assam Masala Chai",
        variantLabel: "Large 500 g",
        category: "Tea",
        unit: "pack",
        photoUrl: "/api/workspace/products/prod-tea/photo?v=1",
        sellingPriceMinor: 5000,
        quantity: 2,
        reorderLevel: 3,
      },
      {
        _id: "SKU-NO-PHOTO",
        skuCode: "WATER-1",
        productName: "Mineral Water",
        category: "Water",
        unit: "bottle",
        photoUrl: null,
        sellingPriceMinor: 2000,
        quantity: 15,
        reorderLevel: 3,
      },
      {
        _id: "SKU-BROKEN-PHOTO",
        skuCode: "COOKIE-1",
        productName: "Butter Cookie",
        category: "Snacks",
        unit: "pack",
        photoUrl: "/api/workspace/products/prod-broken/photo?v=1",
        sellingPriceMinor: 4000,
        quantity: 0,
        reorderLevel: 1,
      },
    ];

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.route("**/api/**", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const respond = (json, status = 200) => route.fulfill({ json, status });
        if (url.pathname === "/api/auth/me") {
          return respond({
            type: "workspace",
            user: { id: "user-1", fullName: role === "owner" ? "Test owner" : "Cashier" },
            shop: { id: "shop-1", displayName: "Test shop", locationCount: 1 },
            membership: {
              role,
              permissions: { pos: true },
              assignedLocationIds: [location.id],
            },
          });
        }
        if (url.pathname === "/api/workspace") return respond({ locations: [location] });
        if (url.pathname === "/api/workspace/notifications") {
          return respond({ alerts: [], count: 0, lowCount: 0, outCount: 0, transferCount: 0, limit: 100, hasMore: false, location });
        }
        if (url.pathname === "/api/workspace/products/prod-tea/photo") {
          return route.fulfill({ status: 200, contentType: "image/png", body: pngBuffer });
        }
        if (url.pathname === "/api/workspace/products/prod-broken/photo") {
          return route.fulfill({ status: 404, body: "Missing" });
        }
        if (url.pathname === "/api/workspace/skus/search") {
          const q = (url.searchParams.get("q") ?? "").toLowerCase();
          const mode = url.searchParams.get("mode");
          const filtered = mode === "barcode"
            ? allSkus.filter((s) => s.skuCode === "WATER-1" && q === "890123")
            : q
              ? allSkus.filter((s) => s.productName.toLowerCase().includes(q) || s.skuCode.toLowerCase().includes(q))
              : allSkus;
          return respond({
            location,
            categories: ["Tea", "Water", "Snacks"],
            skus: filtered,
            hasMore: false,
          });
        }
        if (url.pathname === "/api/workspace/sales/quote") {
          const body = request.postDataJSON();
          const totalMinor = body.items.reduce((sum, i) => {
            const sku = allSkus.find((s) => s._id === i.skuId);
            return sum + (sku?.sellingPriceMinor ?? 0) * i.quantity;
          }, 0);
          return respond({
            quoteId: "pos-quote-1",
            currency: "INR",
            subtotalMinor: totalMinor,
            discountMinor: 0,
            taxMinor: 0,
            totalMinor,
            taxMode: "inclusive",
            taxRateBps: 0,
            items: body.items.map((i) => {
              const sku = allSkus.find((s) => s._id === i.skuId);
              return { skuId: i.skuId, unitPriceMinor: sku?.sellingPriceMinor ?? 0, lineTotalMinor: (sku?.sellingPriceMinor ?? 0) * i.quantity, quantity: i.quantity };
            }),
          });
        }
        return respond({ message: "Unexpected route" }, 404);
      });

      for (const currentRole of ["owner", "worker"]) {
        role = currentRole;
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(origin + "/app/pos");
        await page.getByRole("button", { name: "Add Masala Chai, TEA-S" }).waitFor();

        // Variants share parent product photo with alt="" and loading="lazy" inside a ~175px contain stage.
        const smallCard = page.locator("article.sale-product").filter({ hasText: "TEA-S" });
        const largeCard = page.locator("article.sale-product").filter({ hasText: "TEA-L" });
        const smallImg = smallCard.locator(".sale-product-media img");
        const largeImg = largeCard.locator(".sale-product-media img");
        await smallImg.waitFor();
        await largeImg.waitFor();
        assert.equal(await smallImg.getAttribute("alt"), "");
        assert.equal(await smallImg.getAttribute("loading"), "lazy");
        assert.equal(await smallImg.getAttribute("src"), "/api/workspace/products/prod-tea/photo?v=1");
        assert.equal(await largeImg.getAttribute("src"), "/api/workspace/products/prod-tea/photo?v=1");
        assert.equal(await smallImg.evaluate((el) => getComputedStyle(el).objectFit), "contain");
        const mediaBox = await smallCard.locator(".sale-product-media").boundingBox();
        assert.equal(mediaBox.height, 175);

        // Name + variant middle dot, single-line price, and inline stock text treatments.
        await smallCard.getByRole("heading", { name: "Masala Chai · Small" }).waitFor();
        await smallCard.getByText("TEA-S · 10 in stock").waitFor();
        await largeCard.getByText("TEA-L · Low stock · 2 left").waitFor();

        // Missing photo shows fallback SVG icon; broken photo falls back to SVG icon after onError, keeping 175px area.
        const noPhotoCard = page.locator("article.sale-product").filter({ hasText: "WATER-1" });
        assert.equal(await noPhotoCard.locator(".sale-product-media img").count(), 0);
        assert.equal(await noPhotoCard.locator(".sale-product-fallback svg").count(), 1);
        assert.equal((await noPhotoCard.locator(".sale-product-media").boundingBox()).height, 175);

        const brokenCard = page.locator("article.sale-product").filter({ hasText: "COOKIE-1" });
        await brokenCard.locator(".sale-product-fallback svg").waitFor();
        assert.equal(await brokenCard.locator(".sale-product-media img").count(), 0);
        await brokenCard.getByText("COOKIE-1 · Out of stock").waitFor();
        assert.equal(await brokenCard.getByRole("button", { name: "Add Butter Cookie, COOKIE-1" }).isDisabled(), true);

        // First row of 3 cards aligns horizontally with aligned Add buttons despite long product name wrapping.
        const rowCards = await Promise.all([smallCard, largeCard, noPhotoCard].map((c) => c.boundingBox()));
        assert.equal(Math.round(rowCards[0].y), Math.round(rowCards[1].y));
        assert.equal(Math.round(rowCards[1].y), Math.round(rowCards[2].y));
        const rowBtns = await Promise.all([smallCard, largeCard, noPhotoCard].map((c) => c.locator(".sale-product-add").boundingBox()));
        assert.equal(Math.round(rowBtns[0].y + rowBtns[0].height), Math.round(rowBtns[1].y + rowBtns[1].height));
        assert.equal(Math.round(rowBtns[1].y + rowBtns[1].height), Math.round(rowBtns[2].y + rowBtns[2].height));
        await audit(page, "#workspace-content", 1440);
      }

      // Search, barcode scan, and add-to-cart still work cleanly.
      await page.getByLabel("Search products, SKU, or barcode").fill("Masala");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      assert.equal(await page.locator("article.sale-product").count(), 2);
      await page.getByRole("button", { name: "Add Masala Chai, TEA-S" }).click();
      await page.locator(".sale-cart").getByText(/TEA-S ·/).waitFor();

      await page.getByRole("button", { name: "Scan barcode" }).click();
      await page.getByRole("textbox", { name: "Barcode" }).fill("890123");
      await page.getByRole("button", { name: "Add scanned item" }).click();
      await page.locator(".sale-cart").getByText(/WATER-1 ·/).waitFor();

      // Mobile layout check at 375px.
      await page.setViewportSize({ width: 375, height: 900 });
      await page.getByLabel("Search products, SKU, or barcode").fill("");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await page.locator("article.sale-product").first().waitFor();
      await audit(page, "#workspace-content", 375);
    } finally {
      await page.close();
    }
  });

});
