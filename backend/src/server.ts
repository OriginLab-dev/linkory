import dotenv from "dotenv";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();
dotenv.config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });
import express from "express";
import type { ErrorRequestHandler } from "express";
import mongoose from "mongoose";
import { createAuthRouter } from "./auth.js";
import { getB2EndpointOrigin } from "./product-photos.js";
import { createWorkspaceRouter } from "./workspace.js";

const app = express();
const port = Number(process.env.PORT ?? 5000);
const configuredOrigin = process.env.AUTH_ORIGIN;
const origin = configuredOrigin ? new URL(configuredOrigin).origin : undefined;
const allowedOrigins = origin ? [origin] : [
  "http://localhost:5173", "http://127.0.0.1:5173", "http://[::1]:5173",
  "http://localhost:4173", "http://127.0.0.1:4173", "http://[::1]:4173",
];
const proxySetting = process.env.TRUST_PROXY_HOPS ?? process.env.TRUST_PROXY;
const proxyHops = proxySetting === undefined || proxySetting === "" ? 0 : Number(proxySetting);
if (process.env.NODE_ENV === "production" && !origin?.startsWith("https://")) {
  throw new Error("Set AUTH_ORIGIN to the public HTTPS origin in production.");
}
if (proxySetting !== undefined && proxySetting !== "" && !/^\d+$/.test(proxySetting)) {
  throw new Error("TRUST_PROXY_HOPS must be a non-negative integer.");
}
if (!Number.isSafeInteger(proxyHops) || proxyHops < 0) {
  throw new Error("TRUST_PROXY_HOPS must be a non-negative integer.");
}
if (process.env.NODE_ENV === "production" && proxySetting === undefined) {
  console.warn("TRUST_PROXY_HOPS is not set. Set it to the number of trusted reverse proxies so client IPs and secure cookies stay correct.");
}
app.set("trust proxy", proxyHops);

const b2Origin = getB2EndpointOrigin();
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  `img-src 'self' data: blob: ${b2Origin}`,
  "font-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  `connect-src 'self' ${b2Origin}`,
].join("; ");

app.use((_req, res, next) => {
  res.set({
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": contentSecurityPolicy,
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  if (process.env.NODE_ENV === "production") {
    res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

// One line per API request. The query string, headers, cookies, bodies and tokens are never
// logged; only the path without its query string, and path parameters here are opaque IDs.
app.use("/api", (req, res, next) => {
  const started = Date.now();
  // Capture the path now: req.path reflects whichever router handled the request by finish time.
  const path = req.originalUrl.split("?")[0];
  res.on("finish", () => {
    console.log(`${req.method} ${path} ${res.statusCode} ${Date.now() - started}ms`);
  });
  next();
});
app.use("/api", (req, res, next) => {
  if (req.method !== "GET" && !allowedOrigins.includes(req.get("Origin") ?? "")) {
    res.set("Cache-Control", "no-store").status(403).json({
      code: "ORIGIN_REQUIRED",
      message: "This request must come from Linkory.",
    });
    return;
  }
  next();
});
app.use(express.json({ limit: "64kb" }));

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", databaseConnected: mongoose.connection.readyState === 1 });
});

const authAttempts = 5;
const authRetryDelays = [3_000, 6_000, 9_000, 12_000];

// A database instance or its network access can still be coming online when the service boots.
// Each failed attempt is logged safely and disconnected before the next, and the final failure
// exits non-zero so the process manager restarts the service instead of leaving auth routes
// half-initialised. The delays total 30 seconds on top of the connection timeouts.
async function initializeAuth(uri: string) {
  for (let attempt = 1; attempt <= authAttempts; attempt += 1) {
    try {
      // Force IPv4 so dual-stack/IPv6 connections do not fail Atlas IPv4 allowlists.
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, family: 4 });
      return await createAuthRouter(mongoose.connection.db!, origin);
    } catch (error) {
      console.error(
        `MongoDB auth initialization failed (attempt ${attempt}/${authAttempts})`,
        error instanceof Error ? error.name : "unknown error",
      );
      await mongoose.disconnect().catch(() => {});
      const delay = authRetryDelays[attempt - 1];
      if (delay === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  console.error("MongoDB auth initialization failed after every attempt. Exiting so the process manager can restart the service.");
  process.exit(1);
}

const auth = process.env.MONGODB_URI ? await initializeAuth(process.env.MONGODB_URI) : undefined;
if (auth && mongoose.connection.db) {
  app.use("/api/auth", auth.router);
  app.use("/api/workspace", await createWorkspaceRouter(mongoose.connection.db, auth.requireAuth));
} else {
  app.use(["/api/auth", "/api/workspace"], (_req, res) => {
    res.set("Cache-Control", "no-store").status(503).json({ message: "Account services are temporarily unavailable." });
  });
}

const bodyError: ErrorRequestHandler = (error, _req, res, next) => {
  const status = error.status;
  if (status !== 400 && status !== 413) return next(error);
  res.status(status).json({ message: "The request could not be read. Check your entries and try again." });
};
app.use(bodyError);

app.use("/api", (_req, res) => res.status(404).json({ message: "API route not found." }));

if (process.env.NODE_ENV === "production") {
  const assets = fileURLToPath(new URL("../../frontend/dist/", import.meta.url));
  app.use(express.static(assets, { index: false }));
  app.get(/.*/, (req, res, next) => {
    if (extname(req.path) || !req.accepts("html")) return next();
    res.set("Cache-Control", "no-cache").sendFile("index.html", { root: assets });
  });
}

const server = app.listen(port, () => {
  console.log(`Linkory API running on port ${port}`);
});

// Keep failure logs short and free of stacks, which can carry request data. A process that reaches
// either handler is in an unknown state, so it exits and lets the process manager restart it.
function describeError(error: unknown) {
  if (!(error instanceof Error)) return String(error).slice(0, 300);
  return `${error.name}: ${error.message}`.slice(0, 300);
}

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", describeError(reason));
  process.exit(1);
});

process.on("uncaughtException", (error) => {
  console.error("Uncaught exception:", describeError(error));
  process.exit(1);
});

// Stop accepting connections, let in-flight requests finish, then close the database. A second
// signal is ignored, and a safety timer forces the exit if shutdown stalls.
let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received. Shutting down.`);
  const forced = setTimeout(() => {
    console.error("Graceful shutdown did not finish within 10 seconds. Exiting.");
    process.exit(1);
  }, 10_000);
  // The safety timer must not keep the process alive after a clean shutdown.
  forced.unref();
  server.close(async () => {
    await mongoose.disconnect().catch(() => {});
    clearTimeout(forced);
    process.exit(0);
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
