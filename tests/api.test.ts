import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { app, resetDb, signup, makePremium, userId, type Client } from "./helpers.js";
import { pool } from "../server/db/pool.js";
import { addDays, todayIn, weekStart } from "../server/lib/dates.js";
import { entitlementFrom } from "../server/lib/entitlements.js";
import { pricing } from "../server/pricing.js";

let alice: Client, bob: Client;
const today = () => todayIn("UTC");

beforeAll(async () => {
  await resetDb();
  alice = await signup("alice@example.com");
  bob = await signup("bob@example.com");
});
afterAll(async () => { await pool.end(); });

describe("authentication", () => {
  it("rejects duplicate emails and weak passwords", async () => {
    const r1 = await request(app).post("/api/auth/register").set("X-Requested-With", "ownit")
      .send({ email: "ALICE@example.com", password: "another long password", displayName: "A" });
    expect(r1.status).toBe(409);
    const r2 = await request(app).post("/api/auth/register").set("X-Requested-With", "ownit")
      .send({ email: "new@example.com", password: "short", displayName: "N" });
    expect(r2.status).toBe(400);
  });

  it("logs in with correct credentials only, sets an httpOnly cookie", async () => {
    const bad = await request(app).post("/api/auth/login").set("X-Requested-With", "ownit").send({ email: "alice@example.com", password: "wrong password!!" });
    expect(bad.status).toBe(401);
    const unknown = await request(app).post("/api/auth/login").set("X-Requested-With", "ownit").send({ email: "nobody@example.com", password: "whatever12345" });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error).toBe(bad.body.error); // no user enumeration
    const ok = await request(app).post("/api/auth/login").set("X-Requested-With", "ownit").send({ email: "alice@example.com", password: "correct horse battery" });
    expect(ok.status).toBe(200);
    expect(String(ok.headers["set-cookie"])).toMatch(/HttpOnly/i);
  });

  it("protects endpoints from anonymous access", async () => {
    for (const url of ["/api/habits", "/api/dashboard", "/api/journal", "/api/goals", "/api/me", "/api/stats"]) {
      expect((await request(app).get(url)).status).toBe(401);
    }
  });

  it("requires the CSRF header and same origin on mutations", async () => {
    expect((await alice.agent.post("/api/habits").send({ name: "x", schedule: { scheduleType: "daily" } })).status).toBe(403);
    const cross = await alice.agent.post("/api/habits").set("X-Requested-With", "ownit").set("Origin", "https://evil.example")
      .send({ name: "x", schedule: { scheduleType: "daily" } });
    expect(cross.status).toBe(403);
    // A foreign page can't pass by claiming our hostname in the Host header either.
    const spoof = await alice.agent.post("/api/habits").set("X-Requested-With", "ownit").set("Host", "ownit.example")
      .set("Origin", "https://evil.example").send({ name: "x", schedule: { scheduleType: "daily" } });
    expect(spoof.status).toBe(403);
  });

  it("accepts sign-up and sign-in from any address the site is served on", async () => {
    const reg = await request(app).post("/api/auth/register").set("X-Requested-With", "ownit")
      .set("Host", "ownit-alias.example.app").set("Origin", "http://ownit-alias.example.app")
      .send({ email: "alias-user@example.com", password: "correct horse battery", displayName: "Alias" });
    expect(reg.status).toBe(201);
    const login = await request(app).post("/api/auth/login").set("X-Requested-With", "ownit")
      .set("Host", "ownit-alias.example.app").set("Origin", "http://ownit-alias.example.app")
      .send({ email: "alias-user@example.com", password: "correct horse battery" });
    expect(login.status).toBe(200);
  });

  it("logout invalidates the session server-side", async () => {
    const c = await signup("temp@example.com");
    expect((await c.get("/api/me")).status).toBe(200);
    await c.post("/api/auth/logout");
    expect((await c.get("/api/me")).status).toBe(401);
  });
});

describe("habits", () => {
  let habitId: string;
  it("creates daily, specific-day and N-per-week habits with validation", async () => {
    const r = await alice.post("/api/habits", { name: "Read 20 pages", schedule: { scheduleType: "daily" }, reminderEnabled: true, reminderTime: "07:30" });
    expect(r.status).toBe(201);
    habitId = r.body.id;
    expect((await alice.post("/api/habits", { name: "Gym", schedule: { scheduleType: "days", daysOfWeek: [1, 3, 5] } })).status).toBe(201);
    expect((await alice.post("/api/habits", { name: "Run", schedule: { scheduleType: "weekly", weeklyTarget: 3 } })).status).toBe(201);
    expect((await alice.post("/api/habits", { name: "Bad", schedule: { scheduleType: "days", daysOfWeek: [] } })).status).toBe(400);
    expect((await alice.post("/api/habits", { name: "Bad", schedule: { scheduleType: "weekly", weeklyTarget: 9 } })).status).toBe(400);
    expect((await alice.post("/api/habits", { name: "", schedule: { scheduleType: "daily" } })).status).toBe(400);
  });

  it("completes today with one call, idempotently, and shows on the dashboard", async () => {
    const r1 = await alice.put(`/api/habits/${habitId}/logs/${today()}`, { status: "done" });
    expect(r1.status).toBe(200);
    expect(r1.body.achievements.map((a: any) => a.code)).toContain("first_step");
    expect((await alice.put(`/api/habits/${habitId}/logs/${today()}`, { status: "done" })).status).toBe(200);
    const d = await alice.get("/api/dashboard");
    expect(d.status).toBe(200);
    const item = d.body.items.find((i: any) => i.habitId === habitId);
    expect(item.state).toBe("done");
    expect(d.body.progress.done).toBeGreaterThanOrEqual(1);
    expect(d.body.progress.percent).toBeLessThanOrEqual(100);
    expect(d.body.newAchievements.length).toBeGreaterThan(0);
  });

  it("can undo a completion", async () => {
    await alice.del(`/api/habits/${habitId}/logs/${today()}`);
    const d = await alice.get("/api/dashboard");
    expect(d.body.items.find((i: any) => i.habitId === habitId).state).toBe("pending");
    await alice.put(`/api/habits/${habitId}/logs/${today()}`, { status: "done" });
  });

  it("rejects future dates and dates older than the backfill window", async () => {
    expect((await alice.put(`/api/habits/${habitId}/logs/${addDays(today(), 1)}`, { status: "done" })).status).toBe(400);
    expect((await alice.put(`/api/habits/${habitId}/logs/${addDays(today(), -30)}`, { status: "done" })).status).toBe(400);
  });

  it("edits, pauses and resumes a habit; paused habits leave today's plan", async () => {
    const editor = await signup("editor@example.com");
    const r = await editor.post("/api/habits", { name: "Meditate", schedule: { scheduleType: "daily" } });
    const id = r.body.id;
    const e = await editor.patch(`/api/habits/${id}`, { name: "Meditate 10 min", schedule: { scheduleType: "days", daysOfWeek: [1, 2, 3, 4, 5, 6, 7] }, description: "Quiet" });
    expect(e.body).toMatchObject({ name: "Meditate 10 min", schedule_type: "days", description: "Quiet" });
    await editor.post(`/api/habits/${id}/pause`);
    let d = await editor.get("/api/dashboard");
    expect(d.body.items.some((i: any) => i.habitId === id)).toBe(false);
    expect((await editor.put(`/api/habits/${id}/logs/${today()}`, { status: "done" })).status).toBe(400);
    await editor.post(`/api/habits/${id}/resume`);
    d = await editor.get("/api/dashboard");
    expect(d.body.items.some((i: any) => i.habitId === id)).toBe(true);
    expect((await editor.del(`/api/habits/${id}`)).status).toBe(204);
    expect((await editor.get(`/api/habits/${id}`)).status).toBe(404);
  });

  it("returns completion history", async () => {
    // Free accounts see their recent window; Premium sees everything.
    const h = await alice.get(`/api/habits/${habitId}/history?days=30`);
    expect(h.status).toBe(200);
    expect(h.body.days).toHaveLength(pricing.free.historyDays);
    expect(h.body.days.at(-1)).toMatchObject({ date: today(), status: "done" });
  });
});

describe("user data isolation", () => {
  it("bob cannot read, change, complete or delete alice's data", async () => {
    const aHabit = (await alice.get("/api/habits")).body.habits[0].id;
    const aJournal = (await alice.post("/api/journal", { mood: 4, thoughts: "Alice's private thought" })).body.id;
    const aGoal = (await alice.post("/api/goals", { title: "Alice goal" })).body.id;
    expect((await bob.get(`/api/habits/${aHabit}`)).status).toBe(404);
    expect((await bob.patch(`/api/habits/${aHabit}`, { name: "pwned" })).status).toBe(404);
    expect((await bob.put(`/api/habits/${aHabit}/logs/${today()}`, { status: "done" })).status).toBe(404);
    expect((await bob.get(`/api/habits/${aHabit}/history`)).status).toBe(404);
    expect((await bob.post(`/api/habits/${aHabit}/pause`)).status).toBe(404);
    expect((await bob.del(`/api/habits/${aHabit}`)).status).toBe(404);
    expect((await bob.patch(`/api/journal/${aJournal}`, { thoughts: "x" })).status).toBe(404);
    expect((await bob.del(`/api/journal/${aJournal}`)).status).toBe(404);
    expect((await bob.patch(`/api/goals/${aGoal}`, { title: "x" })).status).toBe(404);
    expect((await bob.del(`/api/goals/${aGoal}`)).status).toBe(404);
    // Cannot attach alice's habit to his own goal, or create a challenge on it.
    expect((await bob.post("/api/goals", { title: "Bob", habitIds: [aHabit] })).status).toBe(404);
    expect((await bob.post("/api/challenges", { habitId: aHabit, title: "x", targetCount: 1, windowDays: 1 })).status).toBe(404);
    // Bob's lists contain none of alice's data.
    expect((await bob.get("/api/habits")).body.habits).toHaveLength(0);
    expect((await bob.get("/api/journal")).body).toHaveLength(0);
    expect((await bob.get("/api/goals")).body).toHaveLength(0);
    expect(JSON.stringify((await bob.get("/api/account/export")).body)).not.toContain("Alice");
    // And alice's data is intact.
    expect((await alice.get(`/api/habits/${aHabit}`)).status).toBe(200);
  });
});

describe("journal privacy", () => {
  it("stores journal content encrypted at rest", async () => {
    await alice.post("/api/journal", { mood: 3, thoughts: "SECRET-PLAINTEXT-MARKER", challenges: "c" });
    const raw = await pool.query(`SELECT content_enc FROM journal_entries`);
    expect(raw.rows.every((r) => !r.content_enc.includes("SECRET"))).toBe(true);
    const list = await alice.get("/api/journal");
    expect(list.body.some((e: any) => e.thoughts === "SECRET-PLAINTEXT-MARKER")).toBe(true);
  });
  it("rejects future-dated and empty entries", async () => {
    expect((await alice.post("/api/journal", { entryDate: addDays(today(), 2), thoughts: "x" })).status).toBe(400);
    expect((await alice.post("/api/journal", {})).status).toBe(400);
  });
});

describe("free plan limits & entitlements", () => {
  it("blocks active habits beyond the free limit, but not pausing/deleting", async () => {
    const c = await signup("limits@example.com");
    for (let i = 0; i < pricing.free.maxActiveHabits; i++) expect((await c.post("/api/habits", { name: `H${i}`, schedule: { scheduleType: "daily" } })).status).toBe(201);
    const over = await c.post("/api/habits", { name: "H8", schedule: { scheduleType: "daily" } });
    expect(over.status).toBe(402);
    expect(over.body.code).toBe("habit_limit");
    // Pausing frees a slot; resuming over the limit is blocked.
    const first = (await c.get("/api/habits")).body.habits[0].id;
    await c.post(`/api/habits/${first}/pause`);
    expect((await c.post("/api/habits", { name: "H8", schedule: { scheduleType: "daily" } })).status).toBe(201);
    expect((await c.post(`/api/habits/${first}/resume`)).status).toBe(402);
    // Premium lifts the limit.
    await makePremium("limits@example.com");
    expect((await c.post(`/api/habits/${first}/resume`)).status).toBe(200);
    expect((await c.post("/api/habits", { name: "H9", schedule: { scheduleType: "daily" } })).status).toBe(201);
    expect((await c.get("/api/me")).body.entitlement.plan).toBe("premium");
  });

  it("gates yearly reports and premium themes", async () => {
    expect((await bob.get("/api/stats?range=year")).status).toBe(402);
    expect((await bob.patch("/api/me", { preferences: { theme: "midnight" } })).status).toBe(402);
    expect((await bob.patch("/api/me", { preferences: { theme: "royal" } })).status).toBe(200);
  });

  it("refuses checkout honestly when no payment provider is configured", async () => {
    const r = await bob.post("/api/billing/checkout", { provider: "stripe", plan: "premium_monthly" });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("payments_unavailable");
    expect((await bob.get("/api/me")).body.entitlement.plan).toBe("free");
  });

  it("derives Premium only from subscription state", () => {
    const future = new Date(Date.now() + 86400_000).toISOString();
    const past = new Date(Date.now() - 86400_000).toISOString();
    expect(entitlementFrom(undefined).plan).toBe("free");
    expect(entitlementFrom({ status: "active", current_period_end: future }).plan).toBe("premium");
    expect(entitlementFrom({ status: "active", current_period_end: past }).plan).toBe("free");
    expect(entitlementFrom({ status: "trialing", trial_ends_at: future }).plan).toBe("premium");
    expect(entitlementFrom({ status: "past_due", current_period_end: past }).plan).toBe("premium"); // 3-day grace
    expect(entitlementFrom({ status: "past_due", current_period_end: new Date(Date.now() - 5 * 86400_000).toISOString() }).plan).toBe("free");
    expect(entitlementFrom({ status: "canceled", current_period_end: future }).plan).toBe("free");
    expect(entitlementFrom({ status: "incomplete", current_period_end: future }).plan).toBe("free");
  });
});

describe("progress, reviews, goals", () => {
  it("returns week and month stats with rates never above 100%", async () => {
    for (const range of ["week", "month"]) {
      const s = await alice.get(`/api/stats?range=${range}`);
      expect(s.status).toBe(200);
      for (const h of s.body.habits) if (h.rate !== null) expect(h.rate).toBeLessThanOrEqual(1);
      if (s.body.summary.rate !== null) expect(s.body.summary.rate).toBeLessThanOrEqual(1);
    }
  });
  it("free plan cannot view periods beyond its history window", async () => {
    expect((await bob.get("/api/stats?range=month&offset=3")).status).toBe(402);
  });
  it("weekly review computes and saves an encrypted reflection", async () => {
    const ws = weekStart(today());
    const r = await alice.get(`/api/reviews/${ws}`);
    expect(r.status).toBe(200);
    expect(r.body.suggestions.length).toBeGreaterThan(0);
    expect((await alice.put(`/api/reviews/${ws}`, { wins: "Read daily", focus: "Sleep earlier" })).status).toBe(200);
    expect((await alice.get(`/api/reviews/${ws}`)).body.reflection).toMatchObject({ wins: "Read daily", focus: "Sleep earlier" });
    expect((await alice.get(`/api/reviews/${addDays(ws, 1)}`)).status).toBe(400); // not a Monday
  });
  it("links habits to goals and reports their contribution", async () => {
    const planner = await signup("planner@example.com");
    for (const name of ["Run", "Stretch"]) await planner.post("/api/habits", { name, schedule: { scheduleType: "daily" } });
    const hs = (await planner.get("/api/habits")).body.habits.map((h: any) => h.id);
    const g = await planner.post("/api/goals", { title: "Improve fitness", habitIds: hs.slice(0, 2) });
    expect(g.status).toBe(201);
    const list = await planner.get("/api/goals");
    const goal = list.body.find((x: any) => x.id === g.body.id);
    expect(goal.habits).toHaveLength(2);
  });
  it("free plan allows a limited number of active goals", async () => {
    const c = await signup("goals@example.com");
    for (let i = 0; i < pricing.free.maxActiveGoals; i++) expect((await c.post("/api/goals", { title: `G${i}` })).status).toBe(201);
    expect((await c.post("/api/goals", { title: "one more" })).status).toBe(402);
  });
});

describe("time zones", () => {
  it("uses the user's own calendar date for 'today'", async () => {
    // Pick two zones ~25h apart: at any moment their dates differ or match predictably.
    const east = await signup("east@example.com", { timezone: "Pacific/Kiritimati" });
    const west = await signup("west@example.com", { timezone: "Pacific/Pago_Pago" });
    const eToday = (await east.get("/api/me")).body.today;
    const wToday = (await west.get("/api/me")).body.today;
    expect(eToday).toBe(todayIn("Pacific/Kiritimati"));
    expect(wToday).toBe(todayIn("Pacific/Pago_Pago"));
    expect(eToday > wToday).toBe(true);
    // West can't log east's "today" because it's still the future for them.
    const h = (await west.post("/api/habits", { name: "x", schedule: { scheduleType: "daily" } })).body.id;
    expect((await west.put(`/api/habits/${h}/logs/${eToday}`, { status: "done" })).status).toBe(400);
  });
  it("rejects invalid time zones", async () => {
    expect((await alice.patch("/api/me", { timezone: "Mars/Olympus" })).status).toBe(400);
  });
});

describe("onboarding", () => {
  it("creates a small personalised starting set", async () => {
    const c = await signup("onboard@example.com");
    const r = await c.post("/api/onboarding", {
      mainGoals: "Get fit and read more", focusAreas: ["Physical", "Mental"], preferredSchedule: "morning", reminderTime: "08:00",
      habits: [{ name: "Exercise", category: "Physical", scheduleType: "weekly", weeklyTarget: 3 }, { name: "Read", category: "Mental", scheduleType: "daily" }],
      goal: { title: "Improve physical fitness" },
    });
    expect(r.status).toBe(200);
    const d = await c.get("/api/dashboard");
    expect(d.body.onboarded).toBe(true);
    expect(d.body.items).toHaveLength(2);
    expect((await c.get("/api/goals")).body[0].habits).toHaveLength(2);
    // Too many habits at once is refused (don't overwhelm).
    expect((await c.post("/api/onboarding", { habits: Array.from({ length: 6 }, (_, i) => ({ name: `h${i}`, scheduleType: "daily" })) })).status).toBe(400);
  });
});

describe("admin", () => {
  it("is forbidden for normal users", async () => {
    expect((await alice.get("/api/admin/metrics")).status).toBe(403);
  });
  it("shows aggregates only — no journal or habit content", async () => {
    await pool.query(`UPDATE users SET role='admin' WHERE email='bob@example.com'`);
    const m = await bob.get("/api/admin/metrics");
    expect(m.status).toBe(200);
    expect(m.body.users.total).toBeGreaterThan(3);
    const s = JSON.stringify(m.body);
    expect(s).not.toContain("SECRET-PLAINTEXT-MARKER");
    expect(s).not.toContain("Read 20 pages");
    expect(s).not.toContain("alice@example.com");
  });
});

describe("account", () => {
  it("exports and permanently deletes all personal data", async () => {
    const c = await signup("leaver@example.com");
    await c.post("/api/habits", { name: "Leave", schedule: { scheduleType: "daily" } });
    await c.post("/api/journal", { thoughts: "bye" });
    const ex = await c.get("/api/account/export");
    expect(ex.body.habits).toHaveLength(1);
    expect(ex.body.journal[0].thoughts).toBe("bye");
    const id = await userId("leaver@example.com");
    expect((await c.del("/api/account", { password: "wrong", confirm: "DELETE" })).status).toBe(400);
    expect((await c.del("/api/account", { password: "correct horse battery", confirm: "DELETE" })).status).toBe(200);
    for (const t of ["habits", "journal_entries", "habit_logs", "sessions", "categories"])
      expect((await pool.query(`SELECT count(*)::int n FROM ${t} WHERE user_id=$1`, [id])).rows[0].n).toBe(0);
    expect((await c.get("/api/me")).status).toBe(401);
  });
});
