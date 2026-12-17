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
import { pool, tx as dbTx, type Queryable } from "../db/pool.js";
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
  /** Verified values from the provider; fall back to display config when unknown. */
  amountMinor?: number | null; currency?: string | null; billingInterval?: "month" | "year" | null;
  providerPlanId?: string | null; lastPaymentReference?: string | null;
}

export async function upsertSubscription(s: SubState, db: Queryable = pool) {
  const plan = pricing.plans[s.planCode as PlanCode];
  await db.query(
    `INSERT INTO subscriptions(user_id, provider, provider_customer_id, provider_subscription_id, plan_code, status,
        trial_ends_at, current_period_end, cancel_at_period_end, had_trial, provider_meta, amount_minor, currency,
        canceled_at, converted_from_trial_at, billing_interval, provider_plan_id, last_payment_reference)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$6='trialing',$10,$11,$12, CASE WHEN $6 IN ('canceled','expired') THEN now() END, NULL, $13, $14, $15)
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
       billing_interval=COALESCE(EXCLUDED.billing_interval, subscriptions.billing_interval),
       provider_plan_id=COALESCE(EXCLUDED.provider_plan_id, subscriptions.provider_plan_id),
       last_payment_reference=COALESCE(EXCLUDED.last_payment_reference, subscriptions.last_payment_reference),
       converted_from_trial_at=CASE WHEN subscriptions.status='trialing' AND EXCLUDED.status='active' THEN now() ELSE subscriptions.converted_from_trial_at END,
       canceled_at=CASE WHEN EXCLUDED.status IN ('canceled','expired') AND subscriptions.status NOT IN ('canceled','expired') THEN now()
                        WHEN EXCLUDED.status IN ('active','trialing') THEN NULL ELSE subscriptions.canceled_at END,
       updated_at=now()`,
    [s.userId, s.provider, s.customerId ?? null, s.subscriptionId ?? null, s.planCode, s.status,
     s.trialEndsAt ?? null, s.currentPeriodEnd ?? null, !!s.cancelAtPeriodEnd, JSON.stringify(s.meta ?? {}),
     s.amountMinor ?? plan?.amountMinor ?? null, s.currency ?? pricing.currency,
     s.billingInterval ?? plan?.interval ?? null, s.providerPlanId ?? null, s.lastPaymentReference ?? null]);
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

/** Raised when Paystack can't be reached or answers 5xx: callers must not treat the payment as failed. */
const providerUnavailable = () =>
  new HttpError(503, "We couldn't reach the payment provider to confirm this payment. Please try again in a moment.", "provider_unavailable");

async function paystack(method: "GET" | "POST", path: string, body?: unknown) {
  let r: Response;
  try {
    r = await fetch(`https://api.paystack.co${path}`, {
      method, headers: { Authorization: `Bearer ${config.paystack.secretKey}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    log.error({ path: path.split("/").slice(0, 2).join("/") }, "paystack unreachable");
    throw providerUnavailable();
  }
  if (r.status >= 500) { log.error({ status: r.status }, "paystack 5xx"); throw providerUnavailable(); }
  const json: any = await r.json().catch(() => ({}));
  if (!r.ok || json.status === false) { log.error({ status: r.status }, "paystack api error"); throw new HttpError(502, "Payment provider error. Please try again.", "provider_error"); }
  return json.data;
}

export function verifyPaystackSignature(raw: Buffer, header: string | undefined, secret: string) {
  if (!header || !secret) return false;
  const expected = crypto.createHmac("sha512", secret).update(raw).digest("hex");
  return header.length === expected.length && crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}

const planFromPaystack = (code: string | null | undefined): PlanCode | null =>
  (code && (Object.entries(config.paystack.plans).find(([, v]) => v === code)?.[0] as PlanCode)) || null;

export interface ProviderPlan { planCode: PlanCode; providerPlanId: string; id: number; amountMinor: number; currency: string; interval: "month" | "year" }

const planCache = new Map<string, { at: number; plan: ProviderPlan }>();
/** The plan as configured in Paystack (trusted source for amount, currency and interval). Cached 10 minutes. */
export async function paystackPlan(planCode: PlanCode): Promise<ProviderPlan> {
  const providerPlanId = config.paystack.plans[planCode];
  const hit = planCache.get(providerPlanId);
  if (hit && Date.now() - hit.at < 600_000) return hit.plan;
  const p = await paystack("GET", `/plan/${encodeURIComponent(providerPlanId)}`);
  const interval = p.interval === "annually" ? "year" : p.interval === "monthly" ? "month" : null;
  if (!interval || typeof p.amount !== "number" || !p.currency)
    throw new HttpError(500, "The Paystack plan is not set up as a monthly or annual plan.", "plan_misconfigured");
  const plan: ProviderPlan = { planCode, providerPlanId, id: p.id, amountMinor: p.amount, currency: String(p.currency).toUpperCase(), interval };
  planCache.set(providerPlanId, { at: Date.now(), plan });
  return plan;
}
export const _clearPaystackPlanCache = () => planCache.clear();

/** Real prices as charged by Paystack, for display. Never throws: returns null if Paystack can't be read. */
export async function paystackPrices() {
  if (!availableProviders().includes("paystack")) return null;
  try {
    const out: Partial<Record<PlanCode, { amountMinor: number; currency: string; interval: string }>> = {};
    for (const code of Object.keys(config.paystack.plans) as PlanCode[]) {
      const p = await paystackPlan(code);
      out[code] = { amountMinor: p.amountMinor, currency: p.currency, interval: p.interval };
    }
    return out;
  } catch { return null; }
}

const addInterval = (d: Date, interval: "month" | "year") => {
  const x = new Date(d);
  if (interval === "year") x.setUTCFullYear(x.getUTCFullYear() + 1); else x.setUTCMonth(x.getUTCMonth() + 1);
  return x;
};

type ChargeOutcome =
  | { ok: true; applied: boolean; reference: string }
  | { ok: false; reason: "unknown_plan" | "amount_mismatch" | "currency_mismatch" | "customer_mismatch" | "unknown_user"; reference: string };

/**
 * Applies a successful Paystack charge, read from Paystack's API (never from the browser).
 * Checks plan, amount, currency and customer against trusted server configuration, then marks the
 * payment row successful exactly once and activates the subscription. Safe to call repeatedly and
 * concurrently (verify endpoint + webhook): only the first call applies.
 */
async function applyPaystackCharge(tx: any, userId: string | null): Promise<ChargeOutcome> {
  const reference = String(tx.reference);
  const existing = (await pool.query(`SELECT * FROM payments WHERE provider='paystack' AND reference=$1`, [reference])).rows[0];
  if (existing?.status === "success") return { ok: true, applied: false, reference };
  userId = existing?.user_id ?? userId;
  const reject = async (reason: Exclude<ChargeOutcome, { ok: true }>["reason"]) => {
    log.warn({ reason }, "paystack charge rejected");
    await pool.query(
      `INSERT INTO payments(user_id, provider, reference, status, failure_reason, amount_minor, currency, provider_transaction_id, verified_at)
       VALUES ($1,'paystack',$2,'rejected',$3,$4,$5,$6,now())
       ON CONFLICT (provider, reference) DO UPDATE SET status='rejected', failure_reason=EXCLUDED.failure_reason,
         amount_minor=EXCLUDED.amount_minor, currency=EXCLUDED.currency, provider_transaction_id=EXCLUDED.provider_transaction_id,
         verified_at=now(), updated_at=now()
       WHERE payments.status <> 'success'`,
      [userId, reference, reason, tx.amount ?? null, tx.currency ? String(tx.currency).toUpperCase() : null, tx.id != null ? String(tx.id) : null]);
    return { ok: false as const, reason, reference };
  };
  if (!userId) return reject("unknown_user");

  const planCode = planFromPaystack(tx.plan_object?.plan_code ?? (typeof tx.plan === "string" ? tx.plan : tx.plan?.plan_code));
  if (!planCode || (existing?.plan_code && existing.plan_code !== planCode)) return reject("unknown_plan");
  const plan = await paystackPlan(planCode);
  const currency = String(tx.currency ?? "").toUpperCase();
  if (currency !== plan.currency) return reject("currency_mismatch");
  if (tx.amount !== plan.amountMinor || (existing?.expected_amount_minor != null && tx.amount !== existing.expected_amount_minor)) return reject("amount_mismatch");
  const user = (await pool.query(`SELECT email FROM users WHERE id=$1`, [userId])).rows[0];
  if (!user || String(tx.customer?.email ?? "").toLowerCase() !== user.email.toLowerCase()) return reject("customer_mismatch");

  const paidAt = tx.paid_at ? new Date(tx.paid_at) : new Date();

  // Find the recurring subscription Paystack created for this customer + plan (may lag a few seconds).
  let sub: any = null;
  if (tx.customer?.id != null) {
    try {
      const list = await paystack("GET", `/subscription?customer=${encodeURIComponent(tx.customer.id)}&plan=${encodeURIComponent(plan.id)}`);
      sub = (Array.isArray(list) ? list : []).filter((x: any) => ["active", "non-renewing"].includes(x.status))
        .sort((a: any, b: any) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))[0] ?? null;
    } catch { sub = null; } // payment is verified; the subscription code arrives later via webhook
    if (sub?.subscription_code) {
      const owner = (await pool.query(`SELECT user_id FROM subscriptions WHERE provider='paystack' AND provider_subscription_id=$1`, [sub.subscription_code])).rows[0]?.user_id;
      if (owner && owner !== userId) { log.warn("paystack subscription code already linked to another account; ignoring it"); sub = null; }
    }
  }

  // Claim the payment and activate in ONE transaction: either both happen or neither does,
  // and only one concurrent caller (verify page or webhook) gets the claim.
  return dbTx(async (db) => {
    const claimed = await db.query(
      `INSERT INTO payments(user_id, provider, reference, plan_code, provider_plan_id, billing_interval, expected_amount_minor, expected_currency,
          amount_minor, currency, status, provider_transaction_id, paid_at, verified_at)
       VALUES ($1,'paystack',$2,$3,$4,$5,$6,$7,$6,$7,'success',$8,$9,now())
       ON CONFLICT (provider, reference) DO UPDATE SET status='success', plan_code=EXCLUDED.plan_code, provider_plan_id=EXCLUDED.provider_plan_id,
         billing_interval=EXCLUDED.billing_interval, amount_minor=EXCLUDED.amount_minor, currency=EXCLUDED.currency,
         provider_transaction_id=EXCLUDED.provider_transaction_id, paid_at=EXCLUDED.paid_at, failure_reason=NULL, verified_at=now(), updated_at=now()
       WHERE payments.status <> 'success'
       RETURNING 1`,
      [userId, reference, planCode, plan.providerPlanId, plan.interval, plan.amountMinor, plan.currency, tx.id != null ? String(tx.id) : null, paidAt]);
    if (!claimed.rowCount) return { ok: true as const, applied: false, reference };
    await upsertSubscription({
      userId: userId!, provider: "paystack", customerId: tx.customer?.customer_code ?? null, subscriptionId: sub?.subscription_code ?? null,
      planCode, status: "active", cancelAtPeriodEnd: sub?.status === "non-renewing",
      // The verified payment covers one interval; Paystack's next payment date replaces it when known.
      currentPeriodEnd: sub?.next_payment_date ? new Date(sub.next_payment_date) : addInterval(paidAt, plan.interval),
      meta: sub ? { email_token: sub.email_token, next_payment_verified: !!sub.next_payment_date } : { next_payment_verified: false },
      amountMinor: tx.amount, currency, billingInterval: plan.interval, providerPlanId: plan.providerPlanId, lastPaymentReference: reference,
    }, db);
    return { ok: true as const, applied: true, reference };
  });
}

const REFERENCE_RE = /^[A-Za-z0-9._\-=]{6,100}$/;

export type VerifyStatus = "success" | "pending" | "failed" | "abandoned" | "rejected";

/** Summary of a payment for the success page, from stored (verified) data only. */
async function paymentSummary(reference: string, userId: string) {
  const p = (await pool.query(`SELECT * FROM payments WHERE provider='paystack' AND reference=$1 AND user_id=$2`, [reference, userId])).rows[0];
  const s = (await pool.query(`SELECT * FROM subscriptions WHERE user_id=$1`, [userId])).rows[0];
  const isCurrent = s?.last_payment_reference === reference;
  let savingsPct: number | null = null;
  if (p?.plan_code === "premium_annual") {
    try {
      const [m, a] = await Promise.all([paystackPlan("premium_monthly"), paystackPlan("premium_annual")]);
      if (m.currency === a.currency && m.amountMinor > 0) savingsPct = Math.round((1 - a.amountMinor / (m.amountMinor * 12)) * 100);
    } catch { savingsPct = null; }
  }
  return {
    reference,
    productName: pricing.productName,
    planCode: p?.plan_code ?? null,
    planLabel: p?.plan_code ? pricing.plans[p.plan_code as PlanCode]?.label ?? null : null,
    interval: p?.billing_interval ?? null,
    amountMinor: p?.status === "success" ? p.amount_minor : null,
    currency: p?.status === "success" ? p.currency : null,
    paidAt: p?.paid_at ?? null,
    // Only shown when it came from Paystack's subscription record.
    nextBillingDate: isCurrent && s?.provider_meta?.next_payment_verified && !s.cancel_at_period_end ? s.current_period_end : null,
    savingsPct,
  };
}

/** Called by the success page. Confirms a payment with Paystack's API for the signed-in user. */
export async function verifyPaystackPayment(user: { id: string; email: string }, reference: string) {
  if (!config.paystack.secretKey) throw new HttpError(503, "Paystack is not configured", "not_configured");
  if (!REFERENCE_RE.test(reference)) throw new HttpError(400, "This payment link is not valid.", "invalid_reference");
  const row = (await pool.query(`SELECT * FROM payments WHERE provider='paystack' AND reference=$1`, [reference])).rows[0];
  // Unknown reference or someone else's: same answer, so references can't be probed.
  if (!row || row.user_id !== user.id) throw new HttpError(404, "We couldn't find this payment on your account.", "invalid_reference");
  if (row.status === "success") return { status: "success" as VerifyStatus, alreadyProcessed: true, payment: await paymentSummary(reference, user.id) };
  if (row.status === "rejected") return { status: "rejected" as VerifyStatus, alreadyProcessed: true, reason: row.failure_reason, payment: await paymentSummary(reference, user.id) };

  const tx = await paystack("GET", `/transaction/verify/${encodeURIComponent(reference)}`);
  if (String(tx.reference) !== reference) throw new HttpError(502, "Payment provider error. Please try again.", "provider_error");
  let status: VerifyStatus;
  let reason: string | undefined;
  if (tx.status === "success") {
    const out = await applyPaystackCharge(tx, user.id);
    status = out.ok ? "success" : "rejected";
    if (!out.ok) reason = out.reason;
    if (out.ok && !out.applied) return { status, alreadyProcessed: true, payment: await paymentSummary(reference, user.id) };
  } else {
    status = tx.status === "failed" || tx.status === "reversed" ? "failed" : tx.status === "abandoned" ? "abandoned" : "pending";
    await pool.query(`UPDATE payments SET status=$2, updated_at=now() WHERE provider='paystack' AND reference=$1 AND status NOT IN ('success','rejected')`,
      [reference, status === "pending" ? "pending" : status]);
  }
  return { status, alreadyProcessed: false, ...(reason ? { reason } : {}), payment: await paymentSummary(reference, user.id) };
}

export async function handlePaystackWebhook(raw: Buffer, signature: string | undefined) {
  if (!config.paystack.secretKey) throw new HttpError(503, "Paystack is not configured", "not_configured");
  if (!verifyPaystackSignature(raw, signature, config.paystack.secretKey)) throw new HttpError(400, "Invalid signature", "bad_signature");
  const event = JSON.parse(raw.toString("utf8"));
  const d = event.data ?? {};
  const email = d.customer?.email?.toLowerCase();
  const byEmail = email ? (await pool.query(`SELECT id FROM users WHERE lower(email)=$1`, [email])).rows[0]?.id : null;
  const byPayment = d.reference ? (await pool.query(`SELECT user_id FROM payments WHERE provider='paystack' AND reference=$1`, [String(d.reference)])).rows[0]?.user_id : null;
  const userId: string | null = byPayment ?? d.metadata?.user_id ?? byEmail ?? null;
  const eventId = `${event.event}:${d.id ?? d.subscription_code ?? d.reference ?? crypto.createHash("sha256").update(raw).digest("hex")}`;
  if (!(await recordEvent("paystack", eventId, event.event, userId, event.event === "charge.success" ? d.amount : null, d.currency))) return { received: true, duplicate: true };
  try {
    if (!userId && event.event !== "charge.success") return { received: true };
    const planCode = planFromPaystack(d.plan?.plan_code);
    switch (event.event) {
      case "charge.success": {
        // Never trust the payload alone: re-read the transaction from Paystack's API.
        if (!d.reference) break;
        const tx = await paystack("GET", `/transaction/verify/${encodeURIComponent(String(d.reference))}`);
        if (tx.status === "success" && (tx.plan || tx.plan_object?.plan_code)) await applyPaystackCharge(tx, userId);
        break;
      }
      case "subscription.create":
        if (!planCode) break;
        await upsertSubscription({ userId: userId!, provider: "paystack", customerId: d.customer?.customer_code, subscriptionId: d.subscription_code,
          planCode, status: "active", currentPeriodEnd: d.next_payment_date ? new Date(d.next_payment_date) : null,
          meta: { email_token: d.email_token, ...(d.next_payment_date ? { next_payment_verified: true } : {}) } });
        break;
      case "subscription.not_renew":
        if (!planCode) break;
        await upsertSubscription({ userId: userId!, provider: "paystack", subscriptionId: d.subscription_code, planCode, status: "active", cancelAtPeriodEnd: true,
          currentPeriodEnd: d.next_payment_date ? new Date(d.next_payment_date) : null });
        break;
      case "subscription.disable":
        if (!planCode) break;
        await upsertSubscription({ userId: userId!, provider: "paystack", subscriptionId: d.subscription_code, planCode, status: "canceled" });
        break;
      case "invoice.payment_failed":
        if (!planCode && !d.subscription?.plan?.plan_code) break;
        await upsertSubscription({ userId: userId!, provider: "paystack", subscriptionId: d.subscription?.subscription_code,
          planCode: planCode ?? planFromPaystack(d.subscription?.plan?.plan_code)!, status: "past_due" });
        break;
      case "invoice.update": {
        const code = d.subscription?.subscription_code;
        if (code && userId) await syncPaystack(userId, code);
        break;
      }
    }
  } catch (e) {
    // Let Paystack retry: forget the event so the retry is processed.
    await pool.query(`DELETE FROM billing_events WHERE provider='paystack' AND event_id=$1`, [eventId]);
    throw e;
  }
  return { received: true };
}

async function syncPaystack(userId: string, code: string) {
  const s = await paystack("GET", `/subscription/${encodeURIComponent(code)}`);
  const planCode = planFromPaystack(s.plan?.plan_code);
  if (!planCode) { log.warn("paystack subscription with unknown plan"); return; }
  const status: SubState["status"] = s.status === "active" ? "active" : s.status === "non-renewing" ? "active" : s.status === "attention" ? "past_due" : "canceled";
  await upsertSubscription({ userId, provider: "paystack", customerId: s.customer?.customer_code, subscriptionId: s.subscription_code,
    planCode, status, cancelAtPeriodEnd: s.status === "non-renewing",
    currentPeriodEnd: s.next_payment_date ? new Date(s.next_payment_date) : null,
    meta: { email_token: s.email_token, ...(s.next_payment_date ? { next_payment_verified: true } : {}) } });
}

// ------------------------------------------------------------ user-facing operations

export async function createCheckout(user: { id: string; email: string }, provider: Provider, planCode: PlanCode, baseUrl: string = config.appUrl) {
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
      success_url: `${baseUrl}/settings/billing?checkout=success`,
      cancel_url: `${baseUrl}/settings/billing?checkout=cancelled`,
      allow_promotion_codes: "true",
    };
    if (pricing.trialDays > 0 && !(await userHadTrial(user.id))) {
      params["subscription_data[trial_period_days]"] = String(pricing.trialDays);
      params["subscription_data[trial_settings][end_behavior][missing_payment_method]"] = "cancel";
    }
    const s = await stripe("POST", "/checkout/sessions", params);
    return { url: s.url as string };
  }
  // Paystack: amount and currency come from the plan as configured in Paystack, not from display config.
  const plan = await paystackPlan(planCode);
  const reference = `ownit_${crypto.randomUUID().replace(/-/g, "")}`;
  await pool.query(
    `INSERT INTO payments(user_id, provider, reference, plan_code, provider_plan_id, billing_interval, expected_amount_minor, expected_currency, status)
     VALUES ($1,'paystack',$2,$3,$4,$5,$6,$7,'initialized')`,
    [user.id, reference, planCode, plan.providerPlanId, plan.interval, plan.amountMinor, plan.currency]);
  const d = await paystack("POST", "/transaction/initialize", {
    email: user.email, amount: plan.amountMinor, currency: plan.currency, plan: plan.providerPlanId, reference,
    callback_url: `${baseUrl}/payment/success`, metadata: { user_id: user.id, plan_code: planCode },
  });
  return { url: d.authorization_url as string, reference };
}

/** Stripe: hosted customer portal (cancel, change card, invoices). */
export async function createPortal(userId: string, baseUrl: string = config.appUrl) {
  const s = (await pool.query(`SELECT provider, provider_customer_id FROM subscriptions WHERE user_id=$1`, [userId])).rows[0];
  if (!s?.provider_customer_id || s.provider !== "stripe" || !availableProviders().includes("stripe")) return null;
  const p = await stripe("POST", "/billing_portal/sessions", { customer: s.provider_customer_id, return_url: `${baseUrl}/settings/billing` });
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
