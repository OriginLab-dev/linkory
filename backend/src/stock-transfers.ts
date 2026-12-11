import { Router } from "express";
import mongoose from "mongoose";
import type { ClientSession, Filter } from "mongodb";
import { bsonMilli, changeBalance, movementQuantities, toUnits } from "./inventory-units.js";
import type { MovementQuantities, StockBalance } from "./inventory-units.js";
import { AuthError } from "./workspace-auth.js";
import type { RequireAuth, WorkspaceScope } from "./workspace-auth.js";
import { identifier, invalid, isDuplicateKey, optionalIdentifier, record, resolveLocation, text } from "./workspace-data.js";
import type { Database, Id, LocationDocument } from "./workspace-data.js";
import { newest, pageFilter, pageOrder, pageSize, takePage } from "./workspace-pagination.js";

type Item = { skuId: Id; quantityMilli: number; productId: Id; skuCode: string; productName: string };
type Transfer = {
  _id: Id; shopId: Id; sourceLocationId: Id; destinationLocationId: Id;
  sourceLocationName: string; destinationLocationName: string;
  status: "draft" | "dispatched" | "received"; items: Item[]; requestId: string; actorUserId: Id;
  createdAt: Date; dispatchedAt?: Date; receivedAt?: Date; note?: string;
  dispatchRequestId?: string; receiveRequestId?: string;
};
type TransferMovement = MovementQuantities & {
  shopId: Id; locationId: Id; skuId: Id; productId: Id; type: "transfer_out" | "transfer_in";
  sourceType: "stockTransfer"; sourceId: Id; sourceRef: string; actorUserId: Id; createdAt: Date; requestId?: string;
};

export async function initializeTransferIndexes(db: Database) {
  const transfers = db.collection<Transfer>("stockTransfers");
  await Promise.all([
    transfers.createIndex({ shopId: 1, requestId: 1 }, { unique: true }),
    transfers.createIndex({ shopId: 1, dispatchRequestId: 1 }, {
      unique: true, partialFilterExpression: { dispatchRequestId: { $type: "string" } },
    }),
    transfers.createIndex({ shopId: 1, receiveRequestId: 1 }, {
      unique: true, partialFilterExpression: { receiveRequestId: { $type: "string" } },
    }),
    transfers.createIndex({ shopId: 1, createdAt: -1, _id: -1 }),
    transfers.createIndex({ shopId: 1, sourceLocationId: 1, createdAt: -1, _id: -1 }),
    transfers.createIndex({ shopId: 1, destinationLocationId: 1, createdAt: -1, _id: -1 }),
    transfers.createIndex({ shopId: 1, destinationLocationId: 1, status: 1 }),
  ]);
}

function requestKey(value: unknown) {
  const key = text(value, "requestId", "request ID", 80);
  if (!/^[a-zA-Z0-9_-]{16,80}$/.test(key)) invalid("requestId", "Use a valid transfer request ID.");
  return key;
}

function assigned(scope: WorkspaceScope, locationId: Id) {
  return scope.role === "owner" || scope.assignedLocationIds.some((id) => id.equals(locationId));
}

export function createTransferRouter(db: Database, requireAuth: RequireAuth) {
  const router = Router();
  const transfers = db.collection<Transfer>("stockTransfers");
  const movements = db.collection<TransferMovement>("inventoryMovements");
  const balances = db.collection<StockBalance>("inventoryBalances");
  const locations = db.collection<LocationDocument>("locations");
  const skus = db.collection<{ _id: Id; shopId: Id; productId: Id; skuCode: string; isArchived: boolean }>("skus");
  const products = db.collection<{ _id: Id; shopId: Id; name: string; isArchived: boolean }>("products");
  const canView = requireAuth({ anyPermission: ["receiveStock", "adjustStock"] });

  async function findTransfer(scope: WorkspaceScope, id: Id, session?: ClientSession) {
    const transfer = await transfers.findOne({ _id: id, shopId: scope.shopId }, session ? { session } : {});
    if (!transfer) throw new AuthError(404, "TRANSFER_NOT_FOUND", "That transfer is not available in this shop.");
    if (!assigned(scope, transfer.sourceLocationId) && !assigned(scope, transfer.destinationLocationId)) {
      throw new AuthError(403, "LOCATION_FORBIDDEN", "You don't have access to this transfer.");
    }
    return transfer;
  }

  router.get("/transfers", canView, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const requested = optionalIdentifier(req.query.locationId, "locationId");
    const ids = requested ? [(await resolveLocation(db, scope, requested))._id] :
      scope.role === "worker" ? scope.assignedLocationIds : undefined;
    const filter: Filter<Transfer> = { shopId: scope.shopId };
    if (ids) filter.$or = [{ sourceLocationId: { $in: ids } }, { destinationLocationId: { $in: ids } }];
    const limit = pageSize(req.query.pageSize, 100);
    const rows = await transfers.find(pageFilter(filter, req.query.cursor, newest)).sort(pageOrder(newest)).limit(limit + 1).toArray();
    const { data, ...page } = takePage(rows, limit, newest);
    res.json({ transfers: data, ...page });
  });

  router.get("/transfers/:id", canView, async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const transfer = await findTransfer(scope, identifier(req.params.id, "id"));
    const locationIds = [transfer.sourceLocationId, transfer.destinationLocationId].filter((id) => assigned(scope, id));
    const history = await movements.find({
      shopId: scope.shopId, sourceId: transfer._id, sourceType: "stockTransfer", locationId: { $in: locationIds },
      type: { $in: transfer.status === "received" ? ["transfer_out", "transfer_in"] :
        transfer.status === "dispatched" ? ["transfer_out"] : [] },
    }).sort({ createdAt: 1, _id: 1 }).toArray();
    res.json({ transfer, movements: history.map(movementQuantities) });
  });

  router.post("/transfers", requireAuth({ role: "owner" }), async (req, res) => {
    const scope: WorkspaceScope = res.locals.workspace;
    const body = record(req.body);
    const sourceLocationId = identifier(body.sourceLocationId, "sourceLocationId");
    const destinationLocationId = identifier(body.destinationLocationId, "destinationLocationId");
    if (sourceLocationId.equals(destinationLocationId)) invalid("destinationLocationId", "Choose a different destination.");
    const requestId = requestKey(body.requestId);
    const note = text(body.note, "note", "note", 500, false);
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 100) {
      invalid("items", "Enter between 1 and 100 transfer items.");
    }
    const items = body.items.map((raw: unknown) => {
      const item = record(raw, "transfer item");
      const skuId = identifier(item.skuId, "skuId");
      const quantityMilli = item.quantityMilli;
      if (typeof quantityMilli !== "number" || !Number.isSafeInteger(quantityMilli) || quantityMilli <= 0 || quantityMilli > 1_000_000_000_000) {
        invalid("quantityMilli", "Enter a positive quantity in milli-units.");
      }
      return { skuId, quantityMilli };
    });
    if (new Set(items.map(({ skuId }) => skuId.toHexString())).size !== items.length) invalid("items", "List each SKU once.");

    const create = () => mongoose.connection.transaction(async (session) => {
      const { shopId, userId } = scope;
      const prior = await transfers.findOne({ shopId, requestId }, { session });
      if (prior) {
        if (!prior.actorUserId.equals(userId) || !prior.sourceLocationId.equals(sourceLocationId) ||
            !prior.destinationLocationId.equals(destinationLocationId) || (prior.note ?? "") !== note ||
            prior.items.length !== items.length || !items.every((item) =>
              prior.items.some((saved) => saved.skuId.equals(item.skuId) && saved.quantityMilli === item.quantityMilli))) {
          throw new AuthError(409, "REQUEST_CONFLICT", "This request ID belongs to a different transfer.");
        }
        return { transfer: prior, created: false };
      }
      const branches = await locations.find({ shopId, _id: { $in: [sourceLocationId, destinationLocationId] } }, { session }).toArray();
      const source = branches.find(({ _id }) => _id.equals(sourceLocationId));
      const destination = branches.find(({ _id }) => _id.equals(destinationLocationId));
      if (!source || !destination) throw new AuthError(404, "LOCATION_NOT_FOUND", "Both locations must belong to this shop.");
      const skuRows = await skus.find({ shopId, _id: { $in: items.map(({ skuId }) => skuId) }, isArchived: false }, { session }).toArray();
      const productRows = await products.find({
        shopId, _id: { $in: skuRows.map(({ productId }) => productId) }, isArchived: false,
      }, { session }).toArray();
      const transfer: Transfer = {
        _id: new mongoose.Types.ObjectId(), shopId, sourceLocationId, destinationLocationId,
        sourceLocationName: source.name, destinationLocationName: destination.name,
        status: "draft", requestId, actorUserId: userId, createdAt: new Date(), ...(note && { note }),
        items: items.map((item) => {
          const sku = skuRows.find(({ _id }) => _id.equals(item.skuId));
          const product = sku && productRows.find(({ _id }) => _id.equals(sku.productId));
          if (!sku || !product) throw new AuthError(404, "SKU_NOT_FOUND", "Each item must be an active SKU in this shop.");
          return { ...item, productId: product._id, productName: product.name, skuCode: sku.skuCode };
        }),
      };
      await transfers.insertOne(transfer, { session });
      return { transfer, created: true };
    });
    const result = await create().catch((error: unknown) => {
      if (!isDuplicateKey(error)) throw error;
      return create();
    });
    res.status(result.created ? 201 : 200).json(result.transfer);
  });

  for (const step of ["dispatch", "receive"] as const) {
    const dispatch = step === "dispatch";
    const expected = dispatch ? "draft" : "dispatched";
    const requestField = dispatch ? "dispatchRequestId" : "receiveRequestId";
    router.post(`/transfers/:id/${step}`, dispatch ? canView : requireAuth({ permissions: ["receiveStock"] }), async (req, res) => {
      const scope: WorkspaceScope = res.locals.workspace;
      const id = identifier(req.params.id, "id");
      const body = req.body === undefined ? {} : record(req.body);
      const requestId = body.requestId === undefined ? undefined : requestKey(body.requestId);
      const post = () => mongoose.connection.transaction(async (session) => {
        const transfer = await findTransfer(scope, id, session);
        const locationId = dispatch ? transfer.sourceLocationId : transfer.destinationLocationId;
        if (!assigned(scope, locationId)) throw new AuthError(403, "LOCATION_FORBIDDEN", "You don't have access to post at that location.");
        if (requestId && await transfers.findOne({ shopId: scope.shopId, _id: { $ne: id }, [requestField]: requestId }, { session })) {
          throw new AuthError(409, "REQUEST_CONFLICT", "This request ID belongs to a different transfer.");
        }
        const now = new Date();
        const updated = await transfers.findOneAndUpdate({ _id: id, shopId: scope.shopId, status: expected }, {
          $set: {
            ...(dispatch ? { status: "dispatched", dispatchedAt: now } : { status: "received", receivedAt: now }),
            ...(requestId && { [requestField]: requestId }),
          },
        }, { session, returnDocument: "after" });
        if (!updated) throw new AuthError(409, "TRANSFER_STATUS_CONFLICT", dispatch ?
          "Only draft transfers can be dispatched." : "Only dispatched transfers can be received.");
        for (const { skuId, productId, quantityMilli, skuCode } of transfer.items) {
          const key = { shopId: scope.shopId, locationId, skuId };
          const delta = dispatch ? -quantityMilli : quantityMilli;
          const balance = await changeBalance(balances, key, delta, now, session);
          if (!balance.ok) throw new AuthError(409, "INSUFFICIENT_STOCK", `There is not enough stock for ${skuCode}.`, {
            skuId, available: toUnits(balance.quantityMilli),
          });
          await movements.insertOne({
            ...key, productId, type: dispatch ? "transfer_out" : "transfer_in", sourceType: "stockTransfer",
            sourceId: id, sourceRef: id.toHexString(), actorUserId: scope.userId, createdAt: now,
            quantityDeltaMilli: bsonMilli(delta), balanceAfterMilli: bsonMilli(balance.quantityMilli),
            ...(requestId && { requestId }),
          }, { session });
        }
        return updated;
      });
      // A different stock workflow may have created a missing destination balance concurrently.
      const result = await post().catch((error: unknown) => {
        if (!isDuplicateKey(error)) throw error;
        return post();
      });
      res.json(result);
    });
  }
  return router;
}
