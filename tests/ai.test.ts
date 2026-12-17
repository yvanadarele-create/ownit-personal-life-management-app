import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import Anthropic from "@anthropic-ai/sdk";

// The Claude API is replaced by a scripted fake behind the real SDK (via its `fetch` option),
// so the SDK's tool runner, request building and error handling all run for real. No network.
process.env.ANTHROPIC_API_KEY = "test-key";

const { resetDb, signup, makePremium, userId } = await import("./helpers.js");
const { pool } = await import("../server/db/pool.js");
const { pricing } = await import("../server/pricing.js");
const { _setClaudeClient } = await import("../server/lib/ai.js");

type Reply = { content: any[]; stop_reason?: string } | { status: number };
let script: Reply[] = [];
let requests: any[] = [];

const text = (t: string): Reply => ({ content: [{ type: "text", text: t }], stop_reason: "end_turn" });
const toolUse = (name: string, input: object): Reply => ({ content: [{ type: "tool_use", id: `toolu_${requests.length}`, name, input }], stop_reason: "tool_use" });

const fakeFetch = async (_url: any, init: any) => {
  requests.push(JSON.parse(init.body));
  const next = script.shift() ?? text("ok");
  if ("status" in next) return new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "down" } }), { status: next.status, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify({
    id: `msg_${requests.length}`, type: "message", role: "assistant", model: "claude-opus-5-5",
    content: next.content, stop_reason: next.stop_reason ?? "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
  }), { status: 200, headers: { "content-type": "application/json" } });
};

beforeAll(async () => {
  await resetDb();
  _setClaudeClient(new Anthropic({ apiKey: "test-key", fetch: fakeFetch as any, maxRetries: 0 }));
});
beforeEach(() => { script = []; requests = []; });
afterAll(async () => { await pool.end(); });

const enable = (c: Awaited<ReturnType<typeof signup>>) => c.post("/api/ai/consent", { enabled: true });

describe("AI coach", () => {
  it("needs the user's consent before anything is sent to Claude", async () => {
    const c = await signup("consent@example.com");
    const r = await c.post("/api/ai/coach", { message: "hi" });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("ai_consent_required");
    expect(requests).toHaveLength(0);
    expect((await c.get("/api/ai/status")).body).toMatchObject({ available: true, enabled: false });
  });

  it("answers from the user's real data, can add a habit, and stores the chat encrypted", async () => {
    const c = await signup("coach@example.com");
    await enable(c);
    await c.post("/api/habits", { name: "Read 20 pages", schedule: { scheduleType: "daily" } });
    await c.post("/api/journal", { mood: 3, thoughts: "JOURNAL-SECRET-MARKER" });
    script = [toolUse("create_habit", { name: "Walk 20 minutes", schedule: "weekly", timesPerWeek: 3 }), text("Added a walk 3× a week. Keep reading!")];
    const r = await c.post("/api/ai/coach", { message: "Help me move more" });
    expect(r.status).toBe(200);
    expect(r.body.reply).toBe("Added a walk 3× a week. Keep reading!");
    expect(r.body.actions).toEqual([{ type: "habit_created", name: "Walk 20 minutes" }]);
    // The tool really created the habit for this user.
    const habits = (await c.get("/api/habits")).body.habits.map((h: any) => h.name);
    expect(habits).toContain("Walk 20 minutes");
    // Claude saw the habit data, never the journal.
    const sent = JSON.stringify(requests);
    expect(sent).toContain("Read 20 pages");
    expect(sent).not.toContain("JOURNAL-SECRET-MARKER");
    expect(requests[0]).toMatchObject({ model: "claude-opus-5-5", output_config: { effort: "low" }, fallbacks: "default" });
    // Second request carries the tool result back.
    expect(JSON.stringify(requests[1].messages)).toContain("Created habit");
    // History is returned to the owner and encrypted at rest.
    const h = (await c.get("/api/ai/coach")).body;
    expect(h.messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
    const raw = (await pool.query(`SELECT content_enc FROM coach_messages WHERE user_id=$1`, [await userId("coach@example.com")])).rows;
    expect(raw.every((x) => !x.content_enc.includes("Help me move more"))).toBe(true);
  });

  it("keeps each user's coach conversation private", async () => {
    const other = await signup("other@example.com");
    await enable(other);
    expect((await other.get("/api/ai/coach")).body.messages).toEqual([]);
  });

  it("can't create habits past the free plan limit", async () => {
    const c = await signup("coachlimit@example.com");
    await enable(c);
    for (let i = 0; i < pricing.free.maxActiveHabits; i++) await c.post("/api/habits", { name: `H${i}`, schedule: { scheduleType: "daily" } });
    script = [toolUse("create_habit", { name: "One too many", schedule: "daily" }), text("You're at the free limit.")];
    const r = await c.post("/api/ai/coach", { message: "add another" });
    expect(r.status).toBe(200);
    expect(r.body.actions).toEqual([]);
    expect(JSON.stringify(requests[1].messages)).toContain("Not created");
    expect((await c.get("/api/habits")).body.habits).toHaveLength(pricing.free.maxActiveHabits);
  });

  it("gives free users a monthly taste, then asks them to upgrade", async () => {
    const c = await signup("quota@example.com");
    await enable(c);
    for (let i = 0; i < pricing.free.aiCoachMessagesPerMonth; i++) expect((await c.post("/api/ai/coach", { message: `q${i}` })).status).toBe(200);
    const calls = requests.length;
    const over = await c.post("/api/ai/coach", { message: "one more" });
    expect(over.status).toBe(402);
    expect(over.body.code).toBe("ai_limit");
    expect(requests.length).toBe(calls); // Claude wasn't called
    await makePremium("quota@example.com");
    expect((await c.post("/api/ai/coach", { message: "now premium" })).status).toBe(200);
  });

  it("reports an outage honestly and doesn't use up a message", async () => {
    const c = await signup("outage@example.com");
    await enable(c);
    script = [{ status: 529 }];
    const r = await c.post("/api/ai/coach", { message: "hello?" });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("ai_unavailable");
    expect((await c.get("/api/ai/status")).body.usage.used).toBe(0);
  });

  it("turning the coach off deletes the conversation", async () => {
    const c = await signup("optout@example.com");
    await enable(c);
    await c.post("/api/ai/coach", { message: "hi" });
    await c.post("/api/ai/consent", { enabled: false });
    expect((await pool.query(`SELECT count(*)::int n FROM coach_messages WHERE user_id=$1`, [await userId("optout@example.com")])).rows[0].n).toBe(0);
    expect((await c.post("/api/ai/coach", { message: "hi" })).status).toBe(403);
  });
});

describe("daily note and AI weekly review", () => {
  it("are Premium features", async () => {
    const c = await signup("freenotes@example.com");
    await enable(c);
    expect((await c.get("/api/ai/daily")).status).toBe(402);
    const monday = (await c.get("/api/me")).body.today;
    expect((await c.post("/api/ai/weekly-review", { weekStart: monday })).status).toBeGreaterThanOrEqual(400);
    expect(requests).toHaveLength(0);
  });

  it("writes the daily note once per day", async () => {
    const c = await signup("daily@example.com");
    await makePremium("daily@example.com");
    await enable(c);
    script = [text("Two days of reading in a row. Today, just open the book.")];
    const a = await c.get("/api/ai/daily");
    expect(a.status).toBe(200);
    expect(a.body.text).toContain("open the book");
    const b = await c.get("/api/ai/daily");
    expect(b.body.text).toBe(a.body.text);
    expect(requests).toHaveLength(1);
  });

  it("writes and caches the weekly review; Rewrite regenerates it", async () => {
    const c = await signup("weekly@example.com");
    await makePremium("weekly@example.com");
    await enable(c);
    const today = (await c.get("/api/me")).body.today as string;
    const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    const monday = d.toISOString().slice(0, 10);
    script = [text("Solid week."), text("Rewritten week.")];
    expect((await c.post("/api/ai/weekly-review", { weekStart: monday })).body.text).toBe("Solid week.");
    expect((await c.post("/api/ai/weekly-review", { weekStart: monday })).body.text).toBe("Solid week.");
    expect((await c.post("/api/ai/weekly-review", { weekStart: monday, refresh: true })).body.text).toBe("Rewritten week.");
    expect(requests).toHaveLength(2);
    expect((await c.post("/api/ai/weekly-review", { weekStart: "2026-12-15" })).status).toBe(400); // not a Monday
  });
});
