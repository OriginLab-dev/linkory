import type { Request, RequestHandler, Response } from "express";
import type { Types } from "mongoose";

export class AuthError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}

export type WorkspaceScope = {
  userId: Types.ObjectId;
  shopId: Types.ObjectId;
  membershipId: Types.ObjectId;
  role: "owner" | "worker";
  permissions: Record<string, boolean>;
  assignedLocationIds: Types.ObjectId[];
};

type Policy = { role?: WorkspaceScope["role"]; permissions?: readonly string[]; anyPermission?: readonly string[] };
export type WorkspaceLocals = { workspace: WorkspaceScope };
export type RequireAuth = (policy?: Policy) => RequestHandler;

export function createWorkspaceGuard(resolve: (req: Request) => Promise<WorkspaceScope>): RequireAuth {
  return (policy = {}) => async (req, res, next) => {
    const scope = await resolve(req);
    if ((policy.role && scope.role !== policy.role) ||
        policy.permissions?.some((permission) => scope.permissions[permission] !== true) ||
        (policy.anyPermission && !policy.anyPermission.some((permission) => scope.permissions[permission] === true))) {
      throw new AuthError(403, "FORBIDDEN", "You don't have access to this part of the workspace.");
    }
    res.locals.workspace = scope;
    next();
  };
}

export function authErrorHandler(error: unknown, _req: Request, res: Response, _next: unknown) {
  if (error instanceof AuthError) {
    res.status(error.status).json({ code: error.code, message: error.message, ...(error.details !== undefined && { details: error.details }) });
    return;
  }
  console.error("Account request failed", error instanceof Error ? error.name : "");
  res.status(503).json({ code: "AUTH_UNAVAILABLE", message: "Account services are temporarily unavailable. Try again shortly." });
}
