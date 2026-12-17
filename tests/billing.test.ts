import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import crypto from "node:crypto";

// Provider configuration for this test file only (fake test-mode identifiers; no network is reached).
process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";
process.env.STRIPE_PRICE_MONTHLY = "price_month";
process.env.STRIPE_PRICE_ANNUAL = "price_year";
process.env.PAYSTACK_SECRET_KEY = "sk_test_paystack";
process.env.PAYSTACK_PLAN_MONTHLY = "PLN_month";
process.env.PAYSTACK_PLAN_ANNUAL = "PLN_year";

const { app, resetDb, signup, userId } = await import("./helpers.js");
const { pool } = await import("../server/db/pool.js");
const request = (await import("supertest")).default;

const stripeSign = (body: string, secret = "whsec_test_secret", t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
const paystackSign = (body: string) => crypto.createHmac("sha512", "sk_test_paystack").update(body).digest("hex");

const fetchCalls: { url: string; init: any }[] = [];
let stripeSubscription: any;
beforeAll(async () => {
  await resetDb();
  vi.stubGlobal("fetch", async (url: string, init: any) => {
    fetchCalls.push({ url, init });
    if (url.includes("/v1/checkout/sessions")) return new Response(JSON.stringify({ url: "https://checkout.stripe.com/c/pay/test" }), { status: 200 });
    if (url.includes("/v1/subscriptions/")) return new Response(JSON.stringify(stripeSubscription), { status: 200 });
    return new Response(JSON.stringify({ error: { type: "not_mocked" } }), { status: 500 });
  });
});
afterAll(async () => { vi.unstubAllGlobals(); await pool.end(); });

const period = () => Math.floor(Date.now() / 1000) + 30 * 86400;

describe("stripe", () => {
  it("checkout sends the right price, trial and user reference — and grants nothing by itself", async () => {
    const c = await signup("payer@example.com");
    const r = await c.post("/api/billing/checkout", { provider: "stripe", plan: "premium_monthly" });
    expect(r.status).toBe(200);
    expect(r.body.url).toContain("checkout.stripe.com");
    const sent = new URLSearchParams(fetchCalls.at(-1)!.init.body);
    expect(sent.get("line_items[0][price]")).toBe("price_month");
    expect(sent.get("client_reference_id")).toBe(await userId("payer@example.com"));
    expect(sent.get("subscription_data[trial_period_days]")).toBe("3");
    // Visiting the success URL / creating a session does NOT grant Premium.
    expect((await c.get("/api/me")).body.entitlement.plan).toBe("free");
  });

  it("rejects webhooks with a bad or stale signature", async () => {
    const body = JSON.stringify({ id: "evt_x", type: "customer.subscription.updated", data: { object: {} } });
    const bad = await request(app).post("/api/billing/webhooks/stripe").set("Stripe-Signature", stripeSign(body, "wrong")).set("Content-Type", "application/json").send(body);
    expect(bad.status).toBe(400);
    const stale = await request(app).post("/api/billing/webhooks/stripe").set("Stripe-Signature", stripeSign(body, undefined, Math.floor(Date.now() / 1000) - 3600)).set("Content-Type", "application/json").send(body);
    expect(stale.status).toBe(400);
  });

  it("trial → active → payment failed (grace) → canceled lifecycle", async () => {
    const uid = await userId("payer@example.com");
    const c = request.agent(app);
    await c.post("/api/auth/login").set("X-Requested-With", "ownit").send({ email: "payer@example.com", password: "correct horse battery" });
    const send = async (evt: object) => {
      const body = JSON.stringify(evt);
      return request(app).post("/api/billing/webhooks/stripe").set("Stripe-Signature", stripeSign(body)).set("Content-Type", "application/json").send(body);
    };
    stripeSubscription = { id: "sub_1", customer: "cus_1", status: "trialing", trial_end: period(), cancel_at_period_end: false,
      metadata: { user_id: uid }, items: { data: [{ price: { id: "price_month" }, current_period_end: period() }] } };
    expect((await send({ id: "evt_1", type: "checkout.session.completed", data: { object: { client_reference_id: uid, subscription: "sub_1" } } })).status).toBe(200);
    let me = (await c.get("/api/me")).body.entitlement;
    expect(me).toMatchObject({ plan: "premium", status: "trialing" });
    // Trial converts
    expect((await send({ id: "evt_2", type: "customer.subscription.updated", data: { object: { ...stripeSubscription, status: "active", trial_end: null } } })).status).toBe(200);
    expect((await pool.query(`SELECT converted_from_trial_at FROM subscriptions WHERE user_id=$1`, [uid])).rows[0].converted_from_trial_at).not.toBeNull();
    // Payment fails at renewal: past_due keeps access within grace
    stripeSubscription = { ...stripeSubscription, status: "past_due" };
    await send({ id: "evt_3", type: "invoice.payment_failed", data: { object: { subscription: "sub_1", amount_paid: 0 } } });
    me = (await c.get("/api/me")).body.entitlement;
    expect(me).toMatchObject({ plan: "premium", status: "past_due" });
    // Canceled → free; habits and data remain.
    await send({ id: "evt_4", type: "customer.subscription.deleted", data: { object: { ...stripeSubscription, status: "canceled" } } });
    me = (await c.get("/api/me")).body.entitlement;
    expect(me).toMatchObject({ plan: "free", status: "canceled" });
    // No second free trial.
    await c.post("/api/billing/checkout").set("X-Requested-With", "ownit").send({ provider: "stripe", plan: "premium_annual" });
    expect(new URLSearchParams(fetchCalls.at(-1)!.init.body).get("subscription_data[trial_period_days]")).toBeNull();
  });

  it("records paid invoices for revenue and processes duplicate events safely", async () => {
    const uid = await userId("payer@example.com");
    stripeSubscription = { ...stripeSubscription, status: "active" };
    const evt = JSON.stringify({ id: "evt_paid", type: "invoice.paid", data: { object: { subscription: "sub_1", amount_paid: 499, currency: "eur" } } });
    for (let i = 0; i < 2; i++)
      await request(app).post("/api/billing/webhooks/stripe").set("Stripe-Signature", stripeSign(evt)).set("Content-Type", "application/json").send(evt);
    const rows = (await pool.query(`SELECT * FROM billing_events WHERE event_id='evt_paid'`)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount_minor: 499, currency: "EUR", user_id: uid });
  });
});

describe("paystack", () => {
  it("verifies signatures and applies subscription lifecycle", async () => {
    const c = await signup("ng@example.com", { timezone: "Africa/Lagos" });
    const uid = await userId("ng@example.com");
    const send = (evt: object, sig?: string) => {
      const body = JSON.stringify(evt);
      return request(app).post("/api/billing/webhooks/paystack").set("x-paystack-signature", sig ?? paystackSign(body)).set("Content-Type", "application/json").send(body);
    };
    const create = { event: "subscription.create", data: { id: 1, subscription_code: "SUB_1", email_token: "tok", next_payment_date: new Date(Date.now() + 30 * 86400_000).toISOString(),
      plan: { plan_code: "PLN_month" }, customer: { email: "ng@example.com", customer_code: "CUS_1" } } };
    expect((await send(create, "deadbeef")).status).toBe(400);
    expect((await send(create)).status).toBe(200);
    expect((await c.get("/api/me")).body.entitlement).toMatchObject({ plan: "premium", provider: "paystack" });
    const sub = (await pool.query(`SELECT provider_meta FROM subscriptions WHERE user_id=$1`, [uid])).rows[0];
    expect(sub.provider_meta.email_token).toBe("tok");
    await send({ event: "subscription.disable", data: { id: 2, subscription_code: "SUB_1", plan: { plan_code: "PLN_month" }, customer: { email: "ng@example.com" } } });
    expect((await c.get("/api/me")).body.entitlement.plan).toBe("free");
  });
});

describe("payments not configured", () => {
  it("never simulates success", async () => {
    const c = await signup("np@example.com");
    // 'paystack' plan list exists, but an unknown provider is rejected by validation.
    expect((await c.post("/api/billing/checkout", { provider: "fakepay", plan: "premium_monthly" })).status).toBe(400);
  });
});
