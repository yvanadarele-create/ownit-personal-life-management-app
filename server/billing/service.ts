/**
 * Billing: provider-agnostic subscription state + Stripe and Paystack adapters.
 *
 * Principles:
 *  - OWNIT never sees or stores card data: checkout happens on the provider's hosted page.
 *  - Premium is granted ONLY from signature-verified webhooks or server-to-server reads from the
 *    provider API. Redirect URLs (success pages) grant nothing.
 *  - If a provider is not configured, checkout returns 503 "not available" — never a fake success.
 */
import crypto from "node:crypto";
import { pool } from "../db/pool.js";
import { config } from "../config.js";
import { pricing, type PlanCode } from "../pricing.js";
import { HttpError } from "../lib/errors.js";
import { log } from "../lib/log.js";

export type Provider = "stripe" | "paystack";

export function availableProviders(): Provider[] {
  const out: Provider[] = [];
  if (config.stripe.secretKey && config.stripe.webhookSecret && Object.values(config.stripe.prices).every(Boolean)) out.push("stripe");
  if (config.paystack.secretKey && Object.values(config.paystack.plans).every(Boolean)) out.push("paystack");
  return out;
}

// ------------------------------------------------------------ shared state writer

interface SubState {
  userId: string; provider: Provider; customerId?: string | null; subscriptionId?: string | null; planCode: string;
  status: "trialing" | "active" | "past_due" | "canceled" | "incomplete" | "expired";
  trialEndsAt?: Date | null; currentPeriodEnd?: Date | null; cancelAtPeriodEnd?: boolean; meta?: Record<string, unknown>;
}

export async function upsertSubscription(s: SubState) {
  const plan = pricing.plans[s.planCode as PlanCode];
  await pool.query(
    `INSERT INTO subscriptions(user_id, provider, provider_customer_id, provider_subscription_id, plan_code, status,
        trial_ends_at, current_period_end, cancel_at_period_end, had_trial, provider_meta, amount_minor, currency,
        canceled_at, converted_from_trial_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$6='trialing',$10,$11,$12, CASE WHEN $6 IN ('canceled','expired') THEN now() END, NULL)
     ON CONFLICT (user_id) DO UPDATE SET
       provider=EXCLUDED.provider,
       provider_customer_id=COALESCE(EXCLUDED.provider_customer_id, subscriptions.provider_customer_id),
       provider_subscription_id=COALESCE(EXCLUDED.provider_subscription_id, subscriptions.provider_subscription_id),
       plan_code=EXCLUDED.plan_code, status=EXCLUDED.status,
       trial_ends_at=COALESCE(EXCLUDED.trial_ends_at, subscriptions.trial_ends_at),
       current_period_end=COALESCE(EXCLUDED.current_period_end, subscriptions.current_period_end),
       cancel_at_period_end=EXCLUDED.cancel_at_period_end,
       had_trial=subscriptions.had_trial OR EXCLUDED.had_trial,
       provider_meta=subscriptions.provider_meta || EXCLUDED.provider_meta,
       amount_minor=COALESCE(EXCLUDED.amount_minor, subscriptions.amount_minor),
       currency=COALESCE(EXCLUDED.currency, subscriptions.currency),
       converted_from_trial_at=CASE WHEN subscriptions.status='trialing' AND EXCLUDED.status='active' THEN now() ELSE subscriptions.converted_from_trial_at END,
       canceled_at=CASE WHEN EXCLUDED.status IN ('canceled','expired') AND subscriptions.status NOT IN ('canceled','expired') THEN now()
                        WHEN EXCLUDED.status IN ('active','trialing') THEN NULL ELSE subscriptions.canceled_at END,
       updated_at=now()`,
    [s.userId, s.provider, s.customerId ?? null, s.subscriptionId ?? null, s.planCode, s.status,
     s.trialEndsAt ?? null, s.currentPeriodEnd ?? null, !!s.cancelAtPeriodEnd, JSON.stringify(s.meta ?? {}),
     plan?.amountMinor ?? null, pricing.currency]);
}

/** Records a provider event once. Returns false if it was already processed (idempotency). */
async function recordEvent(provider: Provider, eventId: string, type: string, userId: string | null, amountMinor?: number | null, currency?: string | null) {
  const r = await pool.query(
    `INSERT INTO billing_events(provider, event_id, type, user_id, amount_minor, currency) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT DO NOTHING RETURNING 1`, [provider, eventId, type, userId, amountMinor ?? null, currency ?? null]);
  return !!r.rowCount;
}

async function userHadTrial(userId: string) {
  const r = await pool.query(`SELECT had_trial FROM subscriptions WHERE user_id=$1`, [userId]);
  return !!r.rows[0]?.had_trial;
}

// ------------------------------------------------------------ Stripe (REST, no SDK)

async function stripe(method: "GET" | "POST" | "DELETE", path: string, params?: Record<string, string>) {
  const body = params ? new URLSearchParams(params).toString() : undefined;
  const url = `https://api.stripe.com/v1${path}${method === "GET" && body ? `?${body}` : ""}`;
  const r = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${config.stripe.secretKey}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: method === "GET" ? undefined : body,
  });
  const json: any = await r.json();
  if (!r.ok) { log.error({ status: r.status, type: json?.error?.type }, "stripe api error"); throw new HttpError(502, "Payment provider error. Please try again.", "provider_error"); }
  return json;
}

const stripeStatus = (s: string): SubState["status"] =>
  (({ trialing: "trialing", active: "active", past_due: "past_due", unpaid: "past_due", canceled: "canceled",
      incomplete: "incomplete", incomplete_expired: "expired", paused: "canceled" } as Record<string, SubState["status"]>)[s] ?? "incomplete");

function planFromStripePrice(priceId: string): PlanCode | null {
  return (Object.entries(config.stripe.prices).find(([, v]) => v === priceId)?.[0] as PlanCode) ?? null;
}

async function applyStripeSubscription(sub: any, userIdHint?: string | null) {
  const userId = userIdHint ?? sub.metadata?.user_id ??
    (await pool.query(`SELECT user_id FROM subscriptions WHERE provider='stripe' AND (provider_subscription_id=$1 OR provider_customer_id=$2)`, [sub.id, sub.customer])).rows[0]?.user_id;
  if (!userId) { log.warn("stripe subscription without known user"); return null; }
  const item = sub.items?.data?.[0];
  const planCode = planFromStripePrice(item?.price?.id) ?? "premium_monthly";
  const periodEnd = item?.current_period_end ?? sub.current_period_end;
  await upsertSubscription({
    userId, provider: "stripe", customerId: sub.customer, subscriptionId: sub.id, planCode, status: stripeStatus(sub.status),
    trialEndsAt: sub.trial_end ? new Date(sub.trial_end * 1000) : null,
    currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
    cancelAtPeriodEnd: !!sub.cancel_at_period_end,
  });
  return userId;
}

export function verifyStripeSignature(raw: Buffer, header: string | undefined, secret: string, toleranceSec = 300) {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]).filter((p) => p.length === 2 && p[0] !== "v1"));
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.`).update(raw).digest("hex");
  return sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

export async function handleStripeWebhook(raw: Buffer, signature: string | undefined) {
  if (!config.stripe.webhookSecret) throw new HttpError(503, "Stripe is not configured", "not_configured");
  if (!verifyStripeSignature(raw, signature, config.stripe.webhookSecret)) throw new HttpError(400, "Invalid signature", "bad_signature");
  const event = JSON.parse(raw.toString("utf8"));
  const obj = event.data?.object ?? {};
  let userId: string | null = null;
  switch (event.type) {
    case "checkout.session.completed": {
      userId = obj.client_reference_id ?? null;
      if (obj.subscription) userId = await applyStripeSubscription(await stripe("GET", `/subscriptions/${obj.subscription}`), userId);
      break;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.trial_will_end":
      userId = await applyStripeSubscription(obj);
      break;
    case "invoice.paid":
    case "invoice.payment_failed": {
      const subId = obj.subscription ?? obj.parent?.subscription_details?.subscription;
      if (subId) userId = await applyStripeSubscription(await stripe("GET", `/subscriptions/${subId}`));
      break;
    }
  }
  const amount = event.type === "invoice.paid" ? obj.amount_paid : null;
  await recordEvent("stripe", event.id, event.type, userId, amount, obj.currency?.toUpperCase());
  return { received: true };
}

// ------------------------------------------------------------ Paystack

async function paystack(method: "GET" | "POST", path: string, body?: unknown) {
  const r = await fetch(`https://api.paystack.co${path}`, {
    method, headers: { Authorization: `Bearer ${config.paystack.secretKey}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json: any = await r.json();
  if (!r.ok || json.status === false) { log.error({ status: r.status }, "paystack api error"); throw new HttpError(502, "Payment provider error. Please try again.", "provider_error"); }
  return json.data;
}

export function verifyPaystackSignature(raw: Buffer, header: string | undefined, secret: string) {
  if (!header || !secret) return false;
  const expected = crypto.createHmac("sha512", secret).update(raw).digest("hex");
  return header.length === expected.length && crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}

const planFromPaystack = (code: string): PlanCode | null =>
  (Object.entries(config.paystack.plans).find(([, v]) => v === code)?.[0] as PlanCode) ?? null;

export async function handlePaystackWebhook(raw: Buffer, signature: string | undefined) {
  if (!config.paystack.secretKey) throw new HttpError(503, "Paystack is not configured", "not_configured");
  if (!verifyPaystackSignature(raw, signature, config.paystack.secretKey)) throw new HttpError(400, "Invalid signature", "bad_signature");
  const event = JSON.parse(raw.toString("utf8"));
  const d = event.data ?? {};
  const email = d.customer?.email?.toLowerCase();
  const byEmail = email ? (await pool.query(`SELECT id FROM users WHERE lower(email)=$1`, [email])).rows[0]?.id : null;
  const userId: string | null = d.metadata?.user_id ?? byEmail ?? null;
  const eventId = `${event.event}:${d.id ?? d.subscription_code ?? d.reference ?? crypto.createHash("sha256").update(raw).digest("hex")}`;
  if (!(await recordEvent("paystack", eventId, event.event, userId, event.event === "charge.success" ? d.amount : null, d.currency))) return { received: true, duplicate: true };
  if (!userId) return { received: true };
  const planCode = planFromPaystack(d.plan?.plan_code ?? "") ?? "premium_monthly";
  switch (event.event) {
    case "subscription.create":
      await upsertSubscription({ userId, provider: "paystack", customerId: d.customer?.customer_code, subscriptionId: d.subscription_code,
        planCode, status: "active", currentPeriodEnd: d.next_payment_date ? new Date(d.next_payment_date) : null, meta: { email_token: d.email_token } });
      break;
    case "subscription.not_renew":
      await upsertSubscription({ userId, provider: "paystack", subscriptionId: d.subscription_code, planCode, status: "active", cancelAtPeriodEnd: true,
        currentPeriodEnd: d.next_payment_date ? new Date(d.next_payment_date) : null });
      break;
    case "subscription.disable":
      await upsertSubscription({ userId, provider: "paystack", subscriptionId: d.subscription_code, planCode, status: "canceled" });
      break;
    case "invoice.payment_failed":
      await upsertSubscription({ userId, provider: "paystack", subscriptionId: d.subscription?.subscription_code, planCode, status: "past_due" });
      break;
    case "invoice.update":
    case "charge.success": {
      // Renewal paid: re-read the subscription from Paystack to get the authoritative next payment date.
      const code = d.subscription?.subscription_code ?? (await pool.query(`SELECT provider_subscription_id FROM subscriptions WHERE user_id=$1 AND provider='paystack'`, [userId])).rows[0]?.provider_subscription_id;
      if (code) await syncPaystack(userId, code);
      break;
    }
  }
  return { received: true };
}

async function syncPaystack(userId: string, code: string) {
  const s = await paystack("GET", `/subscription/${encodeURIComponent(code)}`);
  const status: SubState["status"] = s.status === "active" ? "active" : s.status === "non-renewing" ? "active" : s.status === "attention" ? "past_due" : "canceled";
  await upsertSubscription({ userId, provider: "paystack", customerId: s.customer?.customer_code, subscriptionId: s.subscription_code,
    planCode: planFromPaystack(s.plan?.plan_code) ?? "premium_monthly", status, cancelAtPeriodEnd: s.status === "non-renewing",
    currentPeriodEnd: s.next_payment_date ? new Date(s.next_payment_date) : null, meta: { email_token: s.email_token } });
}

// ------------------------------------------------------------ user-facing operations

export async function createCheckout(user: { id: string; email: string }, provider: Provider, planCode: PlanCode) {
  if (!availableProviders().includes(provider))
    throw new HttpError(503, "Payments are not available yet. Your free plan keeps working — we'll let you know when Premium opens.", "payments_unavailable");
  const current = (await pool.query(`SELECT status, current_period_end FROM subscriptions WHERE user_id=$1`, [user.id])).rows[0];
  if (current && ["active", "trialing", "past_due"].includes(current.status) && new Date(current.current_period_end) > new Date())
    throw new HttpError(409, "You already have an active subscription. Manage it from Settings.", "already_subscribed");
  if (provider === "stripe") {
    const params: Record<string, string> = {
      mode: "subscription",
      "line_items[0][price]": config.stripe.prices[planCode],
      "line_items[0][quantity]": "1",
      client_reference_id: user.id,
      customer_email: user.email,
      "subscription_data[metadata][user_id]": user.id,
      success_url: `${config.appUrl}/settings/billing?checkout=success`,
      cancel_url: `${config.appUrl}/settings/billing?checkout=cancelled`,
      allow_promotion_codes: "true",
    };
    if (pricing.trialDays > 0 && !(await userHadTrial(user.id))) {
      params["subscription_data[trial_period_days]"] = String(pricing.trialDays);
      params["subscription_data[trial_settings][end_behavior][missing_payment_method]"] = "cancel";
    }
    const s = await stripe("POST", "/checkout/sessions", params);
    return { url: s.url as string };
  }
  // Paystack: amount is taken from the plan configured in Paystack.
  const d = await paystack("POST", "/transaction/initialize", {
    email: user.email, amount: pricing.plans[planCode].amountMinor, plan: config.paystack.plans[planCode],
    callback_url: `${config.appUrl}/settings/billing?checkout=success`, metadata: { user_id: user.id, plan_code: planCode },
  });
  return { url: d.authorization_url as string };
}

/** Stripe: hosted customer portal (cancel, change card, invoices). */
export async function createPortal(userId: string) {
  const s = (await pool.query(`SELECT provider, provider_customer_id FROM subscriptions WHERE user_id=$1`, [userId])).rows[0];
  if (!s?.provider_customer_id || s.provider !== "stripe" || !availableProviders().includes("stripe")) return null;
  const p = await stripe("POST", "/billing_portal/sessions", { customer: s.provider_customer_id, return_url: `${config.appUrl}/settings/billing` });
  return { url: p.url as string };
}

/** Cancels at the provider. Default: at period end (user keeps what they paid for). */
export async function cancelAtProvider(userId: string, opts: { immediately?: boolean } = {}) {
  const s = (await pool.query(`SELECT * FROM subscriptions WHERE user_id=$1`, [userId])).rows[0];
  if (!s || ["canceled", "expired"].includes(s.status) || !s.provider_subscription_id) return { canceled: false };
  if (s.provider === "stripe" && config.stripe.secretKey) {
    const sub = opts.immediately
      ? await stripe("DELETE", `/subscriptions/${s.provider_subscription_id}`)
      : await stripe("POST", `/subscriptions/${s.provider_subscription_id}`, { cancel_at_period_end: "true" });
    await applyStripeSubscription(sub, userId);
    return { canceled: true };
  }
  if (s.provider === "paystack" && config.paystack.secretKey) {
    await paystack("POST", "/subscription/disable", { code: s.provider_subscription_id, token: s.provider_meta?.email_token });
    await syncPaystack(userId, s.provider_subscription_id);
    return { canceled: true };
  }
  throw new HttpError(503, "Could not reach the payment provider to cancel. Please contact support.", "provider_unavailable");
}

/** "Restore purchases": re-reads subscription state from the provider. */
export async function syncFromProvider(user: { id: string; email: string }) {
  const s = (await pool.query(`SELECT * FROM subscriptions WHERE user_id=$1`, [user.id])).rows[0];
  if (availableProviders().includes("stripe")) {
    let customer = s?.provider === "stripe" ? s.provider_customer_id : null;
    if (!customer) customer = (await stripe("GET", "/customers", { email: user.email, limit: "1" })).data?.[0]?.id ?? null;
    if (customer) {
      const subs = (await stripe("GET", "/subscriptions", { customer, status: "all", limit: "5" })).data ?? [];
      const best = subs.find((x: any) => ["active", "trialing", "past_due"].includes(x.status)) ?? subs[0];
      if (best) { await applyStripeSubscription(best, user.id); return { restored: true }; }
    }
  }
  if (availableProviders().includes("paystack") && s?.provider === "paystack" && s.provider_subscription_id) {
    await syncPaystack(user.id, s.provider_subscription_id);
    return { restored: true };
  }
  return { restored: false };
}
