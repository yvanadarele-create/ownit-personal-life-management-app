import crypto from "node:crypto";

const env = process.env;
const isProd = env.NODE_ENV === "production";
const isTest = env.NODE_ENV === "test";

function required(name: string, devDefault?: string): string {
  const v = env[name];
  if (v) return v;
  if (!isProd && devDefault !== undefined) return devDefault;
  throw new Error(`Missing required environment variable ${name}`);
}

function encryptionKey(): Buffer {
  const raw = env.DATA_ENCRYPTION_KEY;
  if (raw) {
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) throw new Error("DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
    return key;
  }
  if (isProd) throw new Error("Missing required environment variable DATA_ENCRYPTION_KEY");
  // Development-only key. Never used in production (startup fails above).
  return crypto.createHash("sha256").update("ownit-dev-only-key").digest();
}

const cfg = {
  isProd,
  isTest,
  port: Number(env.PORT ?? 3000),
  // On Vercel, fall back to the project's production URL when APP_URL is not set.
  appUrl: (env.APP_URL || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : "") ||
    required("APP_URL", "http://localhost:5173")).replace(/\/$/, ""),
  databaseUrl: required(
    "DATABASE_URL",
    isTest ? "postgres://ownit:ownit@localhost:5432/ownit_test" : "postgres://ownit:ownit@localhost:5432/ownit_dev",
  ),
  databaseSsl: env.DATABASE_SSL === "true",
  trustProxy: env.TRUST_PROXY ?? (isProd ? "1" : "0"),
  encryptionKey: encryptionKey(),
  adminEmails: (env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
  sessionDays: Number(env.SESSION_DAYS ?? 30),
  vapid: {
    publicKey: env.VAPID_PUBLIC_KEY ?? "",
    privateKey: env.VAPID_PRIVATE_KEY ?? "",
    subject: env.VAPID_SUBJECT ?? "", // "mailto:..." or an https URL; falls back to APP_URL below
  },
  stripe: {
    secretKey: env.STRIPE_SECRET_KEY ?? "",
    webhookSecret: env.STRIPE_WEBHOOK_SECRET ?? "",
    prices: { premium_monthly: env.STRIPE_PRICE_MONTHLY ?? "", premium_annual: env.STRIPE_PRICE_ANNUAL ?? "" } as Record<string, string>,
  },
  paystack: {
    secretKey: env.PAYSTACK_SECRET_KEY ?? "",
    plans: { premium_monthly: env.PAYSTACK_PLAN_MONTHLY ?? "", premium_annual: env.PAYSTACK_PLAN_ANNUAL ?? "" } as Record<string, string>,
  },
  // Shared secret for /api/cron/* (Vercel Cron sends it as "Authorization: Bearer <CRON_SECRET>").
  cronSecret: env.CRON_SECRET ?? "",
  dbPoolMax: Number(env.DB_POOL_MAX ?? (env.VERCEL ? 3 : 10)),
  runScheduler: env.RUN_SCHEDULER !== "false" && !isTest,
};

if (!cfg.vapid.subject && cfg.vapid.publicKey) cfg.vapid.subject = cfg.appUrl;
export const config = cfg;
