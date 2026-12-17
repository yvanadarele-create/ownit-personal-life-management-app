import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import crypto from "node:crypto";

// Paystack test-mode configuration for this file only. Paystack's API is replaced by an in-memory
// fake that returns test-mode-shaped payloads; no network is used.
process.env.PAYSTACK_SECRET_KEY = "sk_test_paystack";
process.env.PAYSTACK_PLAN_MONTHLY = "PLN_month";
process.env.PAYSTACK_PLAN_ANNUAL = "PLN_year";

const { app, resetDb, signup, userId } = await import("./helpers.js");
const { pool } = await import("../server/db/pool.js");
const { _clearPaystackPlanCache } = await import("../server/billing/service.js");
const request = (await import("supertest")).default;

// ---------------------------------------------------------------- fake Paystack
const plans: Record<string, any> = {
  PLN_month: { id: 101, plan_code: "PLN_month", amount: 499, currency: "EUR", interval: "monthly" },
  PLN_year: { id: 102, plan_code: "PLN_year", amount: 3999, currency: "EUR", interval: "annually" },
};
const txs = new Map<string, any>();          // reference -> transaction
let subscriptions: any[] = [];
let paystackDown = false;
let calls: string[] = [];

function ok(data: unknown) { return new Response(JSON.stringify({ status: true, message: "ok", data }), { status: 200 }); }
beforeAll(async () => {
  await resetDb();
  vi.stubGlobal("fetch", async (url: string, init: any) => {
    const u = new URL(url);
    calls.push(`${init?.method ?? "GET"} ${u.pathname}`);
    if (paystackDown) throw new TypeError("fetch failed");
    const path = u.pathname;
    if (path.startsWith("/plan/")) return ok(plans[decodeURIComponent(path.slice(6))]);
    if (path === "/transaction/initialize") {
      const b = JSON.parse(init.body);
      txs.set(b.reference, { id: Math.floor(Math.random() * 1e9), reference: b.reference, status: "abandoned", amount: b.amount, currency: b.currency,
        plan: b.plan, plan_object: plans[b.plan], customer: { id: 555, email: b.email, customer_code: "CUS_test" }, metadata: b.metadata, paid_at: null, callback_url: b.callback_url });
      return ok({ authorization_url: `https://checkout.paystack.com/${b.reference}`, reference: b.reference });
    }
    if (path.startsWith("/transaction/verify/")) {
      const t = txs.get(decodeURIComponent(path.slice("/transaction/verify/".length)));
      return t ? ok(t) : new Response(JSON.stringify({ status: false, message: "Transaction reference not found" }), { status: 400 });
    }
    if (path === "/subscription") return ok(subscriptions);
    return new Response(JSON.stringify({ status: false, message: "not mocked" }), { status: 404 });
  });
});
beforeEach(() => { paystackDown = false; calls = []; _clearPaystackPlanCache(); });
afterAll(async () => { vi.unstubAllGlobals(); await pool.end(); });

const paystackSign = (body: string) => crypto.createHmac("sha512", "sk_test_paystack").update(body).digest("hex");
const webhook = (evt: object) => {
  const body = JSON.stringify(evt);
  return request(app).post("/api/billing/webhooks/paystack").set("x-paystack-signature", paystackSign(body)).set("Content-Type", "application/json").send(body);
};
/** Simulates the customer completing payment on Paystack's hosted page. */
function pay(reference: string, patch: Record<string, unknown> = {}) {
  const t = txs.get(reference);
  Object.assign(t, { status: "success", paid_at: new Date().toISOString() }, patch);
}
async function checkout(c: Awaited<ReturnType<typeof signup>>, plan: "premium_monthly" | "premium_annual") {
  const r = await c.post("/api/billing/checkout", { provider: "paystack", plan });
  expect(r.status).toBe(200);
  return r.body.reference as string;
}
const verify = (c: Awaited<ReturnType<typeof signup>>, reference: string) => c.post("/api/billing/paystack/verify", { reference });

describe("checkout", () => {
  it("uses the plan's real amount and currency from Paystack and the /payment/success callback", async () => {
    const c = await signup("chk@example.com");
    const ref = await checkout(c, "premium_annual");
    const init = txs.get(ref);
    expect(init).toMatchObject({ amount: 3999, currency: "EUR", plan: "PLN_year" });
    const row = (await pool.query(`SELECT * FROM payments WHERE reference=$1`, [ref])).rows[0];
    expect(row).toMatchObject({ status: "initialized", plan_code: "premium_annual", expected_amount_minor: 3999, expected_currency: "EUR", user_id: await userId("chk@example.com") });
    expect((await c.get("/api/me")).body.entitlement.plan).toBe("free");
  });

  it("returns the customer to the same site address they paid from", async () => {
    const c = await signup("alias@example.com");
    const r = await c.agent.post("/api/billing/checkout").set("X-Requested-With", "ownit")
      .set("Host", "ownit-alias.example.app").set("Origin", "http://ownit-alias.example.app")
      .send({ provider: "paystack", plan: "premium_monthly" });
    expect(r.status).toBe(200);
    expect(txs.get(r.body.reference).callback_url).toBe("http://ownit-alias.example.app/payment/success");
  });
});

describe("verification", () => {
  it("monthly: verifies with Paystack, activates once, and shows the verified details", async () => {
    const c = await signup("monthly@example.com");
    const ref = await checkout(c, "premium_monthly");
    subscriptions = [{ subscription_code: "SUB_m", status: "active", next_payment_date: "2027-01-17T00:00:00.000Z", email_token: "tok_m", createdAt: new Date().toISOString() }];
    pay(ref);
    const r = await verify(c, ref);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "success", alreadyProcessed: false });
    expect(r.body.payment).toMatchObject({ productName: "Extra Colour Themes", planCode: "premium_monthly", planLabel: "Monthly", interval: "month",
      amountMinor: 499, currency: "EUR", reference: ref, nextBillingDate: expect.stringContaining("2027-01-17"), savingsPct: null });
    const ent = (await c.get("/api/me")).body.entitlement;
    expect(ent).toMatchObject({ plan: "premium", provider: "paystack", planCode: "premium_monthly" });
    const sub = (await pool.query(`SELECT * FROM subscriptions WHERE user_id=$1`, [await userId("monthly@example.com")])).rows[0];
    expect(sub).toMatchObject({ provider_subscription_id: "SUB_m", billing_interval: "month", provider_plan_id: "PLN_month", amount_minor: 499, currency: "EUR", last_payment_reference: ref });
    subscriptions = [];
  });

  it("annual: activates the annual plan and reports the real savings", async () => {
    const c = await signup("annual@example.com");
    const ref = await checkout(c, "premium_annual");
    pay(ref);
    const r = await verify(c, ref);
    expect(r.body).toMatchObject({ status: "success" });
    expect(r.body.payment).toMatchObject({ planCode: "premium_annual", planLabel: "Annual", interval: "year", amountMinor: 3999, currency: "EUR", savingsPct: 33 });
    // Subscription code not yet created by Paystack: no unverified next billing date is shown, but access covers the paid year.
    expect(r.body.payment.nextBillingDate).toBeNull();
    const ent = (await c.get("/api/me")).body.entitlement;
    expect(ent.plan).toBe("premium");
    expect(new Date(ent.currentPeriodEnd).getTime()).toBeGreaterThan(Date.now() + 360 * 86400_000);
  });

  it("refresh / duplicate verification: answers from stored data without re-applying", async () => {
    const c = await signup("dup@example.com");
    const ref = await checkout(c, "premium_monthly");
    pay(ref);
    const [a, b] = await Promise.all([verify(c, ref), verify(c, ref)]);
    expect([a.body.status, b.body.status]).toEqual(["success", "success"]);
    calls = [];
    const again = await verify(c, ref);
    expect(again.body).toMatchObject({ status: "success", alreadyProcessed: true, payment: { amountMinor: 499 } });
    expect(calls.filter((x) => x.includes("/transaction/verify"))).toHaveLength(0);
    const uid = await userId("dup@example.com");
    expect((await pool.query(`SELECT count(*)::int n FROM subscriptions WHERE user_id=$1`, [uid])).rows[0].n).toBe(1);
    expect((await pool.query(`SELECT count(*)::int n FROM payments WHERE user_id=$1 AND status='success'`, [uid])).rows[0].n).toBe(1);
    // A second checkout while subscribed is refused (no duplicate subscriptions).
    expect((await c.post("/api/billing/checkout", { provider: "paystack", plan: "premium_annual" })).status).toBe(409);
  });

  it("pending, then success on retry", async () => {
    const c = await signup("pending@example.com");
    const ref = await checkout(c, "premium_monthly");
    txs.get(ref).status = "ongoing";
    expect((await verify(c, ref)).body).toMatchObject({ status: "pending", payment: { amountMinor: null } });
    expect((await c.get("/api/me")).body.entitlement.plan).toBe("free");
    pay(ref);
    expect((await verify(c, ref)).body.status).toBe("success");
  });

  it("failed and abandoned payments grant nothing", async () => {
    const c = await signup("fail@example.com");
    const r1 = await checkout(c, "premium_monthly");
    txs.get(r1).status = "failed";
    expect((await verify(c, r1)).body.status).toBe("failed");
    const r2 = await checkout(c, "premium_monthly");
    txs.get(r2).status = "abandoned";
    expect((await verify(c, r2)).body.status).toBe("abandoned");
    expect((await c.get("/api/me")).body.entitlement.plan).toBe("free");
    expect((await pool.query(`SELECT status FROM payments WHERE reference=ANY($1) ORDER BY status`, [[r1, r2]])).rows.map((r) => r.status)).toEqual(["abandoned", "failed"]);
  });

  it("rejects incorrect amounts and currencies, and never activates", async () => {
    const c = await signup("tamper@example.com");
    const r1 = await checkout(c, "premium_annual");
    pay(r1, { amount: 499 });
    expect((await verify(c, r1)).body).toMatchObject({ status: "rejected", reason: "amount_mismatch" });
    const r2 = await checkout(c, "premium_monthly");
    pay(r2, { currency: "NGN" });
    expect((await verify(c, r2)).body).toMatchObject({ status: "rejected", reason: "currency_mismatch" });
    expect((await c.get("/api/me")).body.entitlement.plan).toBe("free");
    // Rejected stays rejected on refresh.
    expect((await verify(c, r1)).body).toMatchObject({ status: "rejected", alreadyProcessed: true });
  });

  it("invalid, unknown and other users' references", async () => {
    const owner = await signup("owner@example.com");
    const other = await signup("other@example.com");
    const ref = await checkout(owner, "premium_monthly");
    pay(ref);
    expect((await verify(other, "bad ref!")).body.code).toBe("invalid_reference");
    expect((await verify(other, "bad ref!")).status).toBe(400);
    expect((await verify(other, "ownit_doesnotexist123")).status).toBe(404);
    const stolen = await verify(other, ref);
    expect(stolen.status).toBe(404);
    expect((await other.get("/api/me")).body.entitlement.plan).toBe("free");
    // Signed-out visitors can't verify anything.
    const anon = await request(app).post("/api/billing/paystack/verify").set("X-Requested-With", "ownit").send({ reference: ref });
    expect(anon.status).toBe(401);
  });

  it("a subscription code already linked to another account doesn't break activation", async () => {
    const a = await signup("codeA@example.com");
    const b = await signup("codeB@example.com");
    subscriptions = [{ subscription_code: "SUB_shared", status: "active", next_payment_date: "2027-02-01T00:00:00.000Z", email_token: "t", createdAt: new Date().toISOString() }];
    const ra = await checkout(a, "premium_monthly"); pay(ra);
    expect((await verify(a, ra)).body.status).toBe("success");
    const rb = await checkout(b, "premium_monthly"); pay(rb);
    const res = await verify(b, rb);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "success", payment: { nextBillingDate: null } });
    expect((await b.get("/api/me")).body.entitlement.plan).toBe("premium");
    subscriptions = [];
  });

  it("if activation fails, the payment is not marked processed, so a retry activates it", async () => {
    const c = await signup("atomic@example.com");
    const ref = await checkout(c, "premium_monthly"); pay(ref);
    const uid = await userId("atomic@example.com");
    // Force the subscription write to fail once.
    await pool.query(`CREATE OR REPLACE FUNCTION _fail_once() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$ LANGUAGE plpgsql`);
    await pool.query(`CREATE TRIGGER _fail_sub BEFORE INSERT OR UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION _fail_once()`);
    expect((await verify(c, ref)).status).toBe(500);
    await pool.query(`DROP TRIGGER _fail_sub ON subscriptions; DROP FUNCTION _fail_once()`);
    expect((await pool.query(`SELECT status FROM payments WHERE reference=$1`, [ref])).rows[0].status).not.toBe("success");
    expect((await verify(c, ref)).body).toMatchObject({ status: "success", alreadyProcessed: false });
    expect((await pool.query(`SELECT count(*)::int n FROM subscriptions WHERE user_id=$1`, [uid])).rows[0].n).toBe(1);
  });

  it("Paystack unavailable: 503, nothing changes, retry later succeeds", async () => {
    const c = await signup("down@example.com");
    const ref = await checkout(c, "premium_monthly");
    pay(ref);
    paystackDown = true;
    const r = await verify(c, ref);
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("provider_unavailable");
    expect((await c.get("/api/me")).body.entitlement.plan).toBe("free");
    paystackDown = false;
    expect((await verify(c, ref)).body.status).toBe("success");
  });
});

describe("webhooks", () => {
  it("charge.success is re-verified with the API, applied once, and duplicate events are ignored", async () => {
    const c = await signup("hook@example.com");
    const ref = await checkout(c, "premium_annual");
    pay(ref);
    const evt = { event: "charge.success", data: { id: txs.get(ref).id, reference: ref, amount: 3999, currency: "EUR", customer: { email: "hook@example.com" } } };
    expect((await webhook(evt)).status).toBe(200);
    expect((await webhook(evt)).body).toMatchObject({ duplicate: true });
    expect(calls.filter((x) => x.includes("/transaction/verify"))).toHaveLength(1);
    expect((await c.get("/api/me")).body.entitlement).toMatchObject({ plan: "premium", planCode: "premium_annual" });
    // The success page afterwards sees an already-processed payment.
    expect((await verify(c, ref)).body).toMatchObject({ status: "success", alreadyProcessed: true });
  });

  it("a forged charge.success payload can't grant access: the API says it wasn't paid", async () => {
    const c = await signup("forge@example.com");
    const ref = await checkout(c, "premium_monthly");   // never paid
    const evt = { event: "charge.success", data: { id: 999, reference: ref, amount: 499, currency: "EUR", customer: { email: "forge@example.com" } } };
    expect((await webhook(evt)).status).toBe(200);
    expect((await c.get("/api/me")).body.entitlement.plan).toBe("free");
  });

  it("if processing fails, the event is not marked done, so Paystack's retry is applied", async () => {
    const c = await signup("retry@example.com");
    const ref = await checkout(c, "premium_monthly");
    pay(ref);
    const evt = { event: "charge.success", data: { id: txs.get(ref).id, reference: ref, customer: { email: "retry@example.com" } } };
    paystackDown = true;
    expect((await webhook(evt)).status).toBe(503);
    paystackDown = false;
    expect((await webhook(evt)).body).toEqual({ received: true });
    expect((await c.get("/api/me")).body.entitlement.plan).toBe("premium");
  });

  it("rejects bad signatures", async () => {
    const body = JSON.stringify({ event: "charge.success", data: {} });
    const r = await request(app).post("/api/billing/webhooks/paystack").set("x-paystack-signature", "00").set("Content-Type", "application/json").send(body);
    expect(r.status).toBe(400);
  });
});
