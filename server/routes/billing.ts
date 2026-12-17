import { Router, raw } from "express";
import { z } from "zod";
import { requireUser, siteUrl } from "../lib/auth.js";
import { parse } from "../lib/validate.js";
import { getEntitlement } from "../lib/entitlements.js";
import { pricing, PLAN_CODES } from "../pricing.js";
import { availableProviders, cancelAtProvider, paystackPrices, verifyPaystackPayment, createCheckout, createPortal, handlePaystackWebhook, handleStripeWebhook, syncFromProvider } from "../billing/service.js";
import { track } from "../lib/track.js";
import { pool } from "../db/pool.js";

export const billingRouter = Router();

/** Public pricing (display values from config). */
billingRouter.get("/pricing", async (_req, res) => {
  // providerPrices: what Paystack will actually charge (its plan currency may differ from the display currency).
  res.json({ ...pricing, providers: availableProviders(), providerPrices: { paystack: await paystackPrices() } });
});

/** Success page: confirm a Paystack payment server-to-server. The URL reference alone proves nothing. */
billingRouter.post("/paystack/verify", requireUser, async (req, res) => {
  const b = parse(z.object({ reference: z.string().trim().min(1).max(200) }), req.body);
  const r = await verifyPaystackPayment(req.user!, b.reference);
  if (r.status === "success" && !r.alreadyProcessed) track(req.user!.id, "subscription_activated");
  res.json(r);
});

// Webhooks need the raw body for signature verification.
billingRouter.post("/webhooks/stripe", raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
  res.json(await handleStripeWebhook(req.body as Buffer, req.get("stripe-signature")));
});
billingRouter.post("/webhooks/paystack", raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
  res.json(await handlePaystackWebhook(req.body as Buffer, req.get("x-paystack-signature")));
});

billingRouter.get("/status", requireUser, async (req, res) => {
  const s = (await pool.query(`SELECT had_trial FROM subscriptions WHERE user_id=$1`, [req.user!.id])).rows[0];
  res.json({ entitlement: await getEntitlement(req.user!.id), trialAvailable: pricing.trialDays > 0 && !s?.had_trial, providers: availableProviders() });
});

billingRouter.post("/checkout", requireUser, async (req, res) => {
  const b = parse(z.object({ provider: z.enum(["stripe", "paystack"]), plan: z.enum(PLAN_CODES as [string, ...string[]]) }), req.body);
  track(req.user!.id, "checkout_started");
  res.json(await createCheckout(req.user!, b.provider, b.plan as any, siteUrl(req)));
});

billingRouter.post("/portal", requireUser, async (req, res) => {
  res.json((await createPortal(req.user!.id, siteUrl(req))) ?? { url: null });
});

billingRouter.post("/cancel", requireUser, async (req, res) => {
  const r = await cancelAtProvider(req.user!.id);
  track(req.user!.id, "subscription_cancel_requested");
  res.json({ ...r, entitlement: await getEntitlement(req.user!.id) });
});

billingRouter.post("/restore", requireUser, async (req, res) => {
  const r = await syncFromProvider(req.user!);
  res.json({ ...r, entitlement: await getEntitlement(req.user!.id) });
});
