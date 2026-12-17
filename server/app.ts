import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { pool } from "./db/pool.js";
import { csrfGuard, loadUser } from "./lib/auth.js";
import { HttpError } from "./lib/errors.js";
import { log } from "./lib/log.js";
import { authRouter } from "./routes/auth.js";
import { habitsRouter } from "./routes/habits.js";
import { progressRouter } from "./routes/progress.js";
import { personalRouter } from "./routes/personal.js";
import { aiRouter } from "./routes/ai.js";
import { billingRouter } from "./routes/billing.js";
import { notificationsRouter } from "./routes/notifications.js";
import { adminRouter } from "./routes/admin.js";
import { cronRouter } from "./routes/cron.js";

export function createApp() {
  const app = express();
  app.set("trust proxy", /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy);
  app.disable("x-powered-by");
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "https://fonts.gstatic.com"], imgSrc: ["'self'", "data:"], connectSrc: ["'self'"],
        frameAncestors: ["'none'"], formAction: ["'self'"], upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    strictTransportSecurity: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
  }));

  const api = express.Router();
  api.use(rateLimit({ windowMs: 60_000, limit: config.isTest ? 100000 : 300, standardHeaders: true, legacyHeaders: false,
    message: { error: "Too many requests. Please slow down.", code: "rate_limited" } }));
  api.use(cookieParser());
  // Billing webhooks parse their own raw body; everything else is JSON.
  api.use((req, res, next) => (req.path.startsWith("/billing/webhooks/") ? next() : express.json({ limit: "100kb" })(req, res, next)));
  api.use(loadUser);
  api.use(csrfGuard);
  api.use((req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });

  api.get("/health", async (_req, res) => {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  });
  api.use("/auth", authRouter);
  api.use("/habits", habitsRouter);
  api.use("/billing", billingRouter);
  api.use("/notifications", notificationsRouter);
  api.use("/admin", adminRouter);
  api.use("/cron", cronRouter);
  api.use("/ai", aiRouter);
  api.use("/", progressRouter);
  api.use("/", personalRouter);
  api.use((_req, _res, next) => next(new HttpError(404, "Not found", "not_found")));

  const onError: ErrorRequestHandler = (err, req, res, _next) => {
    let status = err instanceof HttpError ? err.status : err?.type === "entity.parse.failed" ? 400 : err?.status === 413 ? 413 : 500;
    const body: Record<string, unknown> = err instanceof HttpError
      ? { error: err.message, code: err.code, details: err.details }
      : status === 500 ? { error: "Something went wrong on our side. Please try again.", code: "server_error" }
      : { error: status === 413 ? "Request too large" : "Malformed request", code: "bad_request" };
    if (status >= 500) {
      const route = `${req.method} ${req.originalUrl.split("?")[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ":id").replace(/\d{4}-\d{2}-\d{2}/g, ":date")}`;
      // Store only the error class/message, never request bodies or user content.
      log.error({ route, status, err: err?.message, stack: config.isProd ? undefined : err?.stack }, "request failed");
      pool.query(`INSERT INTO error_events(route, status, message) VALUES ($1,$2,$3)`, [route, status, String(err?.message ?? "error").slice(0, 300)]).catch(() => {});
    }
    res.status(status).json(body);
  };
  api.use(onError);
  app.use("/api", api);

  // Static frontend (production build).
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webDist = [path.join(here, "../web"), path.join(here, "../dist/web")].find((d) => fs.existsSync(path.join(d, "index.html")));
  if (webDist) {
    app.use(express.static(webDist, { index: false, maxAge: "1h", setHeaders: (res, p) => {
      if (p.includes(`${path.sep}assets${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    } }));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(webDist, "index.html")));
  }
  return app;
}
