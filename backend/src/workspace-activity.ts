import { newest, pageFilter, pageOrder, pageSize, takePage } from "./workspace-pagination.js";
import { Router } from "express";
import type { ClientSession } from "mongodb";
import type { RequireAuth, WorkspaceScope } from "./workspace-auth.js";
import { invalid, searchPattern, text } from "./workspace-data.js";
import type { Database, Id } from "./workspace-data.js";

const labels = {
  worker_added: "Worker added",
  worker_updated: "Worker access updated",
  worker_deactivated: "Worker deactivated",
  worker_reactivated: "Worker reactivated",
  worker_password_reset: "Temporary password reset",
  stock_received: "Stock receipt posted",
  opening_stock: "Opening stock recorded",
  stock_adjusted: "Stock adjustment posted",
  stock_count_posted: "Stock count posted",
  sale_returned: "Sale return posted",
  checkout_updated: "Checkout settings updated",
};

type Action = keyof typeof labels;
type AuditEvent = {
  shopId: Id;
  actorUserId: Id;
  actorName: string;
  action: Action;
  record: string;
  createdAt: Date;
};

export async function recordActivity(db: Database, scope: WorkspaceScope, session: ClientSession, action: Action, record: string) {
  const actor = await db.collection<{ _id: Id; fullName: string }>("users").findOne(
    { _id: scope.userId }, { session, projection: { fullName: 1 } },
  );
  await db.collection<AuditEvent>("auditEvents").insertOne({
    shopId: scope.shopId, actorUserId: scope.userId, actorName: actor?.fullName ?? "Former user",
    action, record, createdAt: new Date(),
  }, { session });
}

export function createActivityRouter(db: Database, requireAuth: RequireAuth) {
  const router = Router();
  router.get("/activity", requireAuth({ role: "owner" }), async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const q = text(req.query.q, "q", "search", 120, false);
    const action = text(req.query.action, "action", "action", 40, false);
    if (action && !Object.hasOwn(labels, action)) invalid("action", "Choose an activity type.");
    const days = text(req.query.days, "days", "date range", 3, false);
    if (days && !["7", "30", "90"].includes(days)) invalid("days", "Choose a date range.");
    const pattern = searchPattern(q);
    const limit = pageSize(req.query.pageSize, 100);
    const events = await db.collection<AuditEvent>("auditEvents").find(pageFilter({
      shopId: scope.shopId,
      ...(action && { action: action as Action }),
      ...(days && { createdAt: { $gte: new Date(Date.now() - Number(days) * 86_400_000) } }),
      ...(q && { $or: [
        { record: pattern }, { actorName: pattern },
        { action: { $in: (Object.keys(labels) as Action[]).filter((key) => pattern.test(labels[key])) } },
      ] }),
    }, req.query.cursor, newest)).sort(pageOrder(newest)).limit(limit + 1).toArray();
    const { data, ...page } = takePage(events, limit, newest);
    res.json({
      types: labels,
      events: data.map(({ _id, action, actorName, record, createdAt }) => ({
        id: _id, action: labels[action], actorName, record, createdAt,
      })),
      ...page,
    });
  });
  return router;
}
