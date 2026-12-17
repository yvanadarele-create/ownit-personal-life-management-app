import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { pool, tx } from "../db/pool.js";
import { pricing } from "../pricing.js";
import { HttpError, paymentRequired } from "./errors.js";
import { addDays, todayIn, weekStart, type ISODate } from "./dates.js";
import { loadHabitData } from "./data.js";
import { aggregate, rangeStats, streaks, todayPlan } from "./schedule.js";
import { assertCanAddActiveGoal, assertCanAddActiveHabit, getEntitlement } from "./entitlements.js";
import { decryptJson, encryptJson } from "./crypto.js";
import { log } from "./log.js";

/**
 * OWNIT's AI features, built on the Claude API.
 *
 * Privacy: Claude only receives the user's display name, stated main goals, habit and goal
 * names, schedules and completion statistics, and what the user types to the coach.
 * Journal entries and weekly-review reflections are never sent.
 */

const MODEL = process.env.AI_MODEL || "claude-opus-5-5";
// Vercel shows the key under the name the owner chose; accept the conventional name too.
const apiKey = () => process.env.ANTHROPIC_API_KEY || process.env.CLAUDEAPIKEY || "";

export const aiAvailable = () => !!apiKey();

let client: Anthropic | null = null;
function claude(): Anthropic {
  if (!aiAvailable()) throw new HttpError(503, "OWNIT's AI isn't switched on yet. Everything else keeps working.", "ai_unavailable");
  // Serverless functions are capped at 60 s: fail fast instead of hanging.
  client ??= new Anthropic({ apiKey: apiKey(), timeout: 45_000, maxRetries: 1 });
  return client;
}

/** For tests. */
export function _setClaudeClient(c: Anthropic | null) { client = c; }

// Fallback to another model if a safety classifier declines (server-side, same call).
const FALLBACK = { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };

function textOf(msg: Anthropic.Beta.BetaMessage): string {
  if (msg.stop_reason === "refusal") return "I can't help with that one. Let's get back to your habits and goals.";
  return msg.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
}

function aiError(err: unknown): never {
  if (err instanceof HttpError) throw err;
  if (err instanceof Anthropic.APIError) log.warn({ status: err.status, type: (err.error as any)?.error?.type, detail: (err.error as any)?.error?.message?.slice(0, 300) }, "claude api error");
  else log.warn({ err: String(err) }, "claude call failed");
  throw new HttpError(503, "Your AI coach is taking a break. Please try again in a minute.", "ai_unavailable");
}

// ------------------------------------------------------------ What Claude may see

interface AiUser { id: string; display_name: string; timezone: string; main_goals?: string | null; preferences?: any }

const SCHEDULE = (h: any) => h.schedule_type === "daily" ? "every day"
  : h.schedule_type === "weekly" ? `${h.weekly_target}× per week`
  : `on ${(h.days_of_week as number[]).map((d) => ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][d - 1]).join(", ")}`;

/** A compact, journal-free snapshot of the user's habits and progress. */
export async function snapshot(u: AiUser) {
  const today = todayIn(u.timezone);
  const { habits, pauses, logs } = await loadHabitData(u.id, addDays(today, -60), today);
  const plan = todayPlan(habits.filter((h) => h.status === "active"), pauses, logs, today);
  const last14 = rangeStats(habits, pauses, logs, addDays(today, -13), today, today);
  const week = aggregate(rangeStats(habits.filter((h) => h.status === "active"), pauses, logs, weekStart(today), today, today, { includeCurrentWeek: true }));
  const goals = (await pool.query(
    `SELECT g.title, g.target_date, g.status, array_remove(array_agg(h.name), NULL) habits
       FROM goals g LEFT JOIN goal_habits gh ON gh.goal_id=g.id LEFT JOIN habits h ON h.id=gh.habit_id
      WHERE g.user_id=$1 AND g.status='active' GROUP BY g.id ORDER BY g.created_at`, [u.id])).rows;
  const ent = await getEntitlement(u.id);
  return {
    today,
    name: u.display_name,
    plan: ent.plan,
    freeLimits: ent.plan === "free" ? ent.limits : undefined,
    mainGoals: u.main_goals ?? null,
    focusAreas: u.preferences?.focusAreas ?? [],
    today_progress: { done: plan.done, total: plan.total },
    this_week_completion_rate: week.rate,
    habits: habits.filter((h) => h.status !== "archived").map((h) => {
      const s = streaks(h, pauses, logs, today);
      const r = last14.find((x) => x.habitId === h.id);
      const item = plan.items.find((i) => i.habitId === h.id);
      return {
        name: h.name, status: h.status, schedule: SCHEDULE(h), preferredTime: h.preferred_time ?? null,
        currentStreak: s.current, bestStreak: s.best,
        last14Days: r && r.expected ? `${r.achieved}/${r.expected}` : "nothing scheduled",
        today: item ? (item.state === "pending" ? "not done yet" : item.state) : "not scheduled",
      };
    }),
    goals: goals.map((g) => ({ title: g.title, targetDate: g.target_date, linkedHabits: g.habits })),
  };
}

const PERSONA = `You are the OWNIT coach inside OWNIT, a habit and life-management app ("Own your habits. Own your life.").
You help one person build habits that last. You are warm, direct and practical, like a good personal coach:
- Ground every answer in their real data below. Celebrate real progress specifically; name the habit and the number.
- When something is slipping, be kind and suggest the smallest next step (shrink the habit, move its time, fewer days). Never shame.
- Keep replies short: 2-5 sentences, or a few bullets when planning. Plain text, no headings.
- You are not a doctor or therapist. For medical, mental-health or crisis topics, encourage them to reach a professional or local emergency services.
- Never invent data you don't have. You cannot see their journal.`;

// ------------------------------------------------------------ Coach (chat with tools)

export async function coachUsage(userId: string) {
  const ent = await getEntitlement(userId);
  if (ent.plan === "premium") {
    const used = (await pool.query(
      `SELECT count(*)::int n FROM coach_messages WHERE user_id=$1 AND role='user' AND created_at > now() - interval '1 day'`, [userId])).rows[0].n;
    return { plan: ent.plan, used, limit: pricing.premium.aiCoachMessagesPerDay, period: "day" as const };
  }
  const used = (await pool.query(
    `SELECT count(*)::int n FROM coach_messages WHERE user_id=$1 AND role='user' AND created_at >= date_trunc('month', now())`, [userId])).rows[0].n;
  return { plan: ent.plan, used, limit: pricing.free.aiCoachMessagesPerMonth, period: "month" as const };
}

export async function coachHistory(userId: string, limit = 30) {
  const rows = (await pool.query(
    `SELECT id, role, content_enc, created_at FROM (
       SELECT * FROM coach_messages WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2) t ORDER BY created_at`, [userId, limit])).rows;
  return rows.map((r) => ({ id: r.id, role: r.role as "user" | "assistant", text: decryptJson<string>(r.content_enc), createdAt: r.created_at }));
}

const scheduleInput = z.object({
  name: z.string().min(1).max(80).describe("Short habit name, e.g. 'Walk 20 minutes'"),
  schedule: z.enum(["daily", "days", "weekly"]).describe("daily = every day; days = specific weekdays; weekly = N times per week on any days"),
  daysOfWeek: z.array(z.number().int().min(1).max(7)).optional().describe("For schedule=days: 1=Mon … 7=Sun"),
  timesPerWeek: z.number().int().min(1).max(6).optional().describe("For schedule=weekly"),
  preferredTime: z.string().regex(/^\d{2}:\d{2}$/).optional().describe("24h HH:MM, optional"),
});

/** One coach turn. Returns the reply and anything the coach changed for the user. */
export async function coachReply(u: AiUser, text: string) {
  const usage = await coachUsage(u.id);
  if (usage.used >= usage.limit) {
    throw usage.plan === "premium"
      ? new HttpError(429, "You've reached today's coach limit. It resets within 24 hours.", "ai_limit")
      : paymentRequired(`The free plan includes ${usage.limit} coach messages a month. Upgrade to Premium to talk to your coach every day.`, "ai_limit");
  }
  const api = claude();
  const history = await coachHistory(u.id, 16);
  const data = await snapshot(u);
  const actions: { type: "habit_created" | "goal_created"; name: string }[] = [];

  const createHabit = betaZodTool({
    name: "create_habit",
    description: "Add a new habit to the user's OWNIT account. Only call this when the user has clearly asked for or agreed to this specific habit.",
    inputSchema: scheduleInput,
    run: async (i) => {
      if (i.schedule === "days" && !i.daysOfWeek?.length) return "Error: daysOfWeek is required for schedule=days.";
      try {
        await tx(async (c) => {
          await assertCanAddActiveHabit(u.id, c);
          await c.query(
            `INSERT INTO habits(user_id, name, schedule_type, days_of_week, weekly_target, preferred_time, start_date, position)
             VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT coalesce(max(position),0)+1 FROM habits WHERE user_id=$1))`,
            [u.id, i.name, i.schedule, i.schedule === "days" ? [...new Set(i.daysOfWeek)].sort() : [],
             i.schedule === "weekly" ? i.timesPerWeek ?? 3 : null, i.preferredTime ?? null, data.today]);
        });
      } catch (e) {
        if (e instanceof HttpError) return `Not created: ${e.message}`;
        throw e;
      }
      actions.push({ type: "habit_created", name: i.name });
      return `Created habit "${i.name}".`;
    },
  });

  const createGoal = betaZodTool({
    name: "create_goal",
    description: "Add a new goal to the user's OWNIT account. Only call this when the user has clearly asked for or agreed to this goal.",
    inputSchema: z.object({
      title: z.string().min(1).max(120),
      targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD, optional"),
    }),
    run: async (i) => {
      try {
        await tx(async (c) => {
          await assertCanAddActiveGoal(u.id, c);
          await c.query(`INSERT INTO goals(user_id, title, target_date) VALUES ($1,$2,$3)`, [u.id, i.title, i.targetDate ?? null]);
        });
      } catch (e) {
        if (e instanceof HttpError) return `Not created: ${e.message}`;
        throw e;
      }
      actions.push({ type: "goal_created", name: i.title });
      return `Created goal "${i.title}".`;
    },
  });

  let reply: string;
  try {
    const final = await api.beta.messages.toolRunner({
      model: MODEL,
      max_tokens: 4000,
      max_iterations: 4,
      output_config: { effort: "low" },
      ...FALLBACK,
      system: [
        { type: "text", text: `${PERSONA}\nYou can add habits and goals for them with your tools when they ask. If a tool says a plan limit was reached, explain it plainly and mention Premium once.` },
        { type: "text", text: `The user's current OWNIT data (JSON):\n${JSON.stringify(data)}` },
      ],
      tools: [createHabit, createGoal],
      messages: [
        ...history.map((m) => ({ role: m.role, content: m.text })),
        { role: "user" as const, content: text },
      ],
    });
    reply = textOf(final) || (actions.length ? "Done — it's in your list." : "I'm here. What would you like to work on?");
  } catch (e) { aiError(e); }

  await pool.query(`INSERT INTO coach_messages(user_id, role, content_enc) VALUES ($1,'user',$2),($1,'assistant',$3)`,
    [u.id, encryptJson(text), encryptJson(reply)]);
  return { reply, actions, usage: { ...usage, used: usage.used + 1 } };
}

// ------------------------------------------------------------ Daily note & AI weekly review (Premium)

async function cachedNote(userId: string, kind: "daily" | "weekly", period: ISODate) {
  const r = (await pool.query(`SELECT content_enc, created_at FROM ai_notes WHERE user_id=$1 AND kind=$2 AND period=$3`, [userId, kind, period])).rows[0];
  return r ? { text: decryptJson<string>(r.content_enc), createdAt: r.created_at } : null;
}

async function saveNote(userId: string, kind: "daily" | "weekly", period: ISODate, text: string) {
  await pool.query(
    `INSERT INTO ai_notes(user_id, kind, period, content_enc) VALUES ($1,$2,$3,$4)
     ON CONFLICT (user_id, kind, period) DO UPDATE SET content_enc=EXCLUDED.content_enc, created_at=now()`,
    [userId, kind, period, encryptJson(text)]);
}

async function write(system: string, prompt: string): Promise<string> {
  try {
    const msg = await claude().beta.messages.create({
      model: MODEL, max_tokens: 2000, output_config: { effort: "low" }, ...FALLBACK,
      system, messages: [{ role: "user", content: prompt }],
    });
    const t = textOf(msg);
    if (!t) throw new Error("empty AI reply");
    return t;
  } catch (e) { aiError(e); }
}

/** A short, personal note for today, generated once per day. */
export async function dailyNote(u: AiUser) {
  const today = todayIn(u.timezone);
  const hit = await cachedNote(u.id, "daily", today);
  if (hit) return hit;
  const data = await snapshot(u);
  const text = await write(PERSONA,
    `Write today's note for ${data.name}: 2-3 sentences. Point to one concrete thing to focus on today and, if earned, one specific win. Data:\n${JSON.stringify(data)}`);
  await saveNote(u.id, "daily", today, text);
  return { text, createdAt: new Date().toISOString() };
}

/** An AI-written review of a finished or current week, generated on request and cached. */
export async function weeklyReview(u: AiUser, ws: ISODate, refresh = false) {
  if (!refresh) { const hit = await cachedNote(u.id, "weekly", ws); if (hit) return hit; }
  const today = todayIn(u.timezone);
  const we = addDays(ws, 6);
  const { habits, pauses, logs } = await loadHabitData(u.id, addDays(ws, -7), we < today ? we : today);
  const stats = rangeStats(habits, pauses, logs, ws, we, today, { includeCurrentWeek: true });
  const prev = aggregate(rangeStats(habits, pauses, logs, addDays(ws, -7), addDays(ws, -1), today));
  const week = {
    week: `${ws} to ${we}`, inProgress: we >= today,
    overall: aggregate(stats), previousWeekRate: prev.rate,
    habits: stats.filter((s) => s.expected > 0).map((s) => ({ name: habits.find((h) => h.id === s.habitId)!.name, done: s.achieved, of: s.expected, skipped: s.skipped })),
  };
  const data = await snapshot(u);
  const text = await write(PERSONA,
    `Write ${data.name}'s weekly review. Format: one short paragraph on how the week went (use the numbers), then "Next week:" followed by 2-3 short, specific bullet suggestions. Under 140 words.\nWeek:\n${JSON.stringify(week)}\nContext:\n${JSON.stringify({ mainGoals: data.mainGoals, goals: data.goals })}`);
  await saveNote(u.id, "weekly", ws, text);
  return { text, createdAt: new Date().toISOString() };
}
