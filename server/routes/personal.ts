import { Router } from "express";
import { z } from "zod";
import { pool, tx } from "../db/pool.js";
import { requireUser, verifyPassword, destroySession } from "../lib/auth.js";
import { parse, zColor, zDate, zText, zTime, zTimezone, zUuid } from "../lib/validate.js";
import { HttpError, notFound } from "../lib/errors.js";
import { addDays, todayIn } from "../lib/dates.js";
import { assertCanAddActiveGoal, assertCanAddActiveHabit, getEntitlement } from "../lib/entitlements.js";
import { decryptJson, encryptJson } from "../lib/crypto.js";
import { loadHabitData } from "../lib/data.js";
import { rangeStats, aggregate, streaks } from "../lib/schedule.js";
import { HABIT_SUGGESTIONS } from "../lib/defaults.js";
import { track } from "../lib/track.js";
import { pricing } from "../pricing.js";
import { cancelAtProvider } from "../billing/service.js";

export const personalRouter = Router();
personalRouter.use(requireUser);

// ------------------------------------------------------------ Me / settings

personalRouter.get("/me", async (req, res) => {
  const u = req.user!;
  res.json({ user: u, entitlement: await getEntitlement(u.id), today: todayIn(u.timezone) });
});

const prefsSchema = z.object({
  remindersEnabled: z.boolean().optional(),
  dailySummaryTime: zTime.nullable().optional(),
  quietHoursStart: zTime.nullable().optional(),
  quietHoursEnd: zTime.nullable().optional(),
  maxRemindersPerDay: z.number().int().min(0).max(20).optional(),
  weekStartsOn: z.literal(1).optional(),
  theme: z.enum(["royal", "midnight", "forest", "sunrise"]).optional(),
  preferredSchedule: z.enum(["morning", "afternoon", "evening", "flexible"]).optional(),
  focusAreas: z.array(z.string().max(60)).max(10).optional(),
}).strict();

personalRouter.patch("/me", async (req, res) => {
  const u = req.user!;
  const body = parse(z.object({
    displayName: z.string().trim().min(1).max(60).optional(),
    timezone: zTimezone.optional(),
    mainGoals: zText(1000).nullable().optional(),
    preferences: prefsSchema.optional(),
  }), req.body);
  if (body.preferences?.theme && body.preferences.theme !== "royal" && (await getEntitlement(u.id)).plan !== "premium")
    throw new HttpError(402, "Additional themes are part of OWNIT Premium.", "upgrade_required");
  await pool.query(
    `UPDATE users SET display_name=COALESCE($2,display_name), timezone=COALESCE($3,timezone),
       main_goals=CASE WHEN $4::boolean THEN $5 ELSE main_goals END,
       preferences=preferences || $6::jsonb WHERE id=$1`,
    [u.id, body.displayName ?? null, body.timezone ?? null, body.mainGoals !== undefined, body.mainGoals ?? null, JSON.stringify(body.preferences ?? {})]);
  res.json({ ok: true });
});

// ------------------------------------------------------------ Onboarding

personalRouter.get("/onboarding/suggestions", (_req, res) => res.json(HABIT_SUGGESTIONS));

personalRouter.post("/onboarding", async (req, res) => {
  const u = req.user!;
  const body = parse(z.object({
    mainGoals: zText(1000).optional(),
    focusAreas: z.array(z.string().max(60)).max(7).default([]),
    preferredSchedule: z.enum(["morning", "afternoon", "evening", "flexible"]).optional(),
    reminderTime: zTime.nullable().optional(),
    timezone: zTimezone.optional(),
    habits: z.array(z.object({
      name: z.string().trim().min(1).max(80),
      category: z.string().max(60).optional(),
      scheduleType: z.enum(["daily", "weekly"]),
      weeklyTarget: z.number().int().min(1).max(6).optional(),
    })).max(5).default([]),     // deliberately small: don't overwhelm new users
    goal: z.object({ title: z.string().trim().min(1).max(120) }).optional(),
  }), req.body);
  await tx(async (c) => {
    await c.query(
      `UPDATE users SET main_goals=COALESCE($2,main_goals), timezone=COALESCE($3,timezone), onboarding_completed_at=COALESCE(onboarding_completed_at, now()),
         preferences=preferences || $4::jsonb WHERE id=$1`,
      [u.id, body.mainGoals ?? null, body.timezone ?? null,
       JSON.stringify({ focusAreas: body.focusAreas, preferredSchedule: body.preferredSchedule ?? "flexible", remindersEnabled: !!body.reminderTime })]);
    const tz = body.timezone ?? u.timezone;
    const cats = (await c.query(`SELECT id, name FROM categories WHERE user_id=$1`, [u.id])).rows;
    let goalId: string | null = null;
    if (body.goal) {
      await assertCanAddActiveGoal(u.id, c);
      goalId = (await c.query(`INSERT INTO goals(user_id, title) VALUES ($1,$2) RETURNING id`, [u.id, body.goal.title])).rows[0].id;
    }
    for (const [i, h] of body.habits.entries()) {
      await assertCanAddActiveHabit(u.id, c);
      const cat = cats.find((x) => x.name.toLowerCase() === (h.category ?? "").toLowerCase());
      const r = await c.query(
        `INSERT INTO habits(user_id, category_id, name, schedule_type, weekly_target, start_date, reminder_enabled, reminder_time, position)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [u.id, cat?.id ?? null, h.name, h.scheduleType, h.scheduleType === "weekly" ? h.weeklyTarget ?? 3 : null,
         todayIn(tz), !!body.reminderTime, body.reminderTime ?? null, i]);
      if (goalId) await c.query(`INSERT INTO goal_habits(goal_id, habit_id) VALUES ($1,$2)`, [goalId, r.rows[0].id]);
    }
  });
  track(u.id, "onboarding_completed");
  res.json({ ok: true });
});

// ------------------------------------------------------------ Categories

const catSchema = z.object({ name: z.string().trim().min(1).max(60), color: zColor.optional(), icon: z.string().max(30).optional() });

personalRouter.get("/categories", async (req, res) => {
  res.json((await pool.query(`SELECT id, name, color, icon, position FROM categories WHERE user_id=$1 ORDER BY position, name`, [req.user!.id])).rows);
});
personalRouter.post("/categories", async (req, res) => {
  const b = parse(catSchema, req.body);
  try {
    const { rows } = await pool.query(
      `INSERT INTO categories(user_id,name,color,icon,position) VALUES ($1,$2,COALESCE($3,'#5B2A86'),COALESCE($4,'circle'),
        (SELECT coalesce(max(position),0)+1 FROM categories WHERE user_id=$1)) RETURNING id, name, color, icon, position`,
      [req.user!.id, b.name, b.color ?? null, b.icon ?? null]);
    res.status(201).json(rows[0]);
  } catch (e: any) {
    if (e.code === "23505") throw new HttpError(409, "You already have a category with that name.", "duplicate");
    throw e;
  }
});
personalRouter.patch("/categories/:id", async (req, res) => {
  const id = parse(zUuid, req.params.id);
  const b = parse(catSchema.partial(), req.body);
  const { rows } = await pool.query(
    `UPDATE categories SET name=COALESCE($3,name), color=COALESCE($4,color), icon=COALESCE($5,icon)
      WHERE id=$1 AND user_id=$2 RETURNING id, name, color, icon, position`, [id, req.user!.id, b.name ?? null, b.color ?? null, b.icon ?? null]);
  if (!rows[0]) throw notFound("Category");
  res.json(rows[0]);
});
personalRouter.delete("/categories/:id", async (req, res) => {
  const id = parse(zUuid, req.params.id);
  const r = await pool.query(`DELETE FROM categories WHERE id=$1 AND user_id=$2`, [id, req.user!.id]);
  if (!r.rowCount) throw notFound("Category");
  res.status(204).end(); // habits keep existing, uncategorised
});

// ------------------------------------------------------------ Goals

const goalSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: zText(1000).nullable().optional(),
  categoryId: zUuid.nullable().optional(),
  targetDate: zDate.nullable().optional(),
  status: z.enum(["active", "achieved", "archived"]).optional(),
  habitIds: z.array(zUuid).max(30).optional(),
});

async function assertHabitsOwned(userId: string, ids?: string[]) {
  if (!ids?.length) return;
  const r = await pool.query(`SELECT count(*)::int n FROM habits WHERE id = ANY($1) AND user_id=$2`, [ids, userId]);
  if (r.rows[0].n !== new Set(ids).size) throw notFound("Habit");
}

personalRouter.get("/goals", async (req, res) => {
  const u = req.user!;
  const today = todayIn(u.timezone);
  const goals = (await pool.query(`SELECT id, title, description, category_id, target_date, status, created_at FROM goals WHERE user_id=$1 ORDER BY status, created_at`, [u.id])).rows;
  const links = (await pool.query(`SELECT gh.goal_id, gh.habit_id FROM goal_habits gh JOIN goals g ON g.id=gh.goal_id WHERE g.user_id=$1`, [u.id])).rows;
  const { habits, pauses, logs } = await loadHabitData(u.id, addDays(today, -400), today);
  res.json(goals.map((g) => {
    const hs = habits.filter((h) => links.some((l) => l.goal_id === g.id && l.habit_id === h.id));
    const s30 = rangeStats(hs, pauses, logs, addDays(today, -29), today, today);
    const all = rangeStats(hs, pauses, logs, g.created_at.toISOString().slice(0, 10), today, today);
    return {
      ...g,
      habits: hs.map((h) => ({ id: h.id, name: h.name, status: h.status, streak: streaks(h, pauses, logs, today), rate30: s30.find((s) => s.habitId === h.id)!.rate })),
      consistency30: aggregate(s30).rate,
      sinceStart: aggregate(all),
    };
  }));
});

personalRouter.post("/goals", async (req, res) => {
  const u = req.user!;
  const b = parse(goalSchema, req.body);
  await assertHabitsOwned(u.id, b.habitIds);
  if (b.categoryId && !(await pool.query(`SELECT 1 FROM categories WHERE id=$1 AND user_id=$2`, [b.categoryId, u.id])).rowCount) throw notFound("Category");
  const id = await tx(async (c) => {
    await assertCanAddActiveGoal(u.id, c);
    const { rows } = await c.query(`INSERT INTO goals(user_id,title,description,category_id,target_date) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [u.id, b.title, b.description ?? null, b.categoryId ?? null, b.targetDate ?? null]);
    for (const h of new Set(b.habitIds ?? [])) await c.query(`INSERT INTO goal_habits(goal_id,habit_id) VALUES ($1,$2)`, [rows[0].id, h]);
    return rows[0].id;
  });
  track(u.id, "goal_created");
  res.status(201).json({ id });
});

personalRouter.patch("/goals/:id", async (req, res) => {
  const u = req.user!;
  const id = parse(zUuid, req.params.id);
  const b = parse(goalSchema.partial(), req.body);
  await assertHabitsOwned(u.id, b.habitIds);
  const g = (await pool.query(`SELECT status FROM goals WHERE id=$1 AND user_id=$2`, [id, u.id])).rows[0];
  if (!g) throw notFound("Goal");
  await tx(async (c) => {
    if (b.status === "active" && g.status !== "active") await assertCanAddActiveGoal(u.id, c);
    await c.query(
      `UPDATE goals SET title=COALESCE($3,title), description=CASE WHEN $4::boolean THEN $5 ELSE description END,
         target_date=CASE WHEN $6::boolean THEN $7::date ELSE target_date END, status=COALESCE($8,status), updated_at=now()
       WHERE id=$1 AND user_id=$2`,
      [id, u.id, b.title ?? null, b.description !== undefined, b.description ?? null, b.targetDate !== undefined, b.targetDate ?? null, b.status ?? null]);
    if (b.habitIds) {
      await c.query(`DELETE FROM goal_habits WHERE goal_id=$1`, [id]);
      for (const h of new Set(b.habitIds)) await c.query(`INSERT INTO goal_habits(goal_id,habit_id) VALUES ($1,$2)`, [id, h]);
    }
  });
  res.json({ ok: true });
});

personalRouter.delete("/goals/:id", async (req, res) => {
  const id = parse(zUuid, req.params.id);
  const r = await pool.query(`DELETE FROM goals WHERE id=$1 AND user_id=$2`, [id, req.user!.id]);
  if (!r.rowCount) throw notFound("Goal");
  res.status(204).end();
});

// ------------------------------------------------------------ Journal (encrypted at rest, private, never in analytics)

const journalSchema = z.object({
  entryDate: zDate.optional(),
  mood: z.number().int().min(1).max(5).nullable().optional(),
  thoughts: zText(10000).optional().default(""),
  achievements: zText(4000).optional().default(""),
  challenges: zText(4000).optional().default(""),
  reflections: zText(4000).optional().default(""),
});
type JournalContent = Pick<z.infer<typeof journalSchema>, "thoughts" | "achievements" | "challenges" | "reflections">;
const journalOut = (r: any) => ({ id: r.id, entryDate: r.entry_date, mood: r.mood, createdAt: r.created_at, updatedAt: r.updated_at, ...decryptJson<JournalContent>(r.content_enc) });

personalRouter.get("/journal", async (req, res) => {
  const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), before: zDate.optional() }), req.query);
  const rows = (await pool.query(
    `SELECT * FROM journal_entries WHERE user_id=$1 AND ($2::date IS NULL OR entry_date < $2) ORDER BY entry_date DESC, created_at DESC LIMIT $3`,
    [req.user!.id, q.before ?? null, q.limit])).rows;
  res.json(rows.map(journalOut));
});

personalRouter.post("/journal", async (req, res) => {
  const u = req.user!;
  const b = parse(journalSchema, req.body);
  const date = b.entryDate ?? todayIn(u.timezone);
  if (date > todayIn(u.timezone)) throw new HttpError(400, "Journal entries can't be dated in the future.", "future_date");
  const { thoughts, achievements, challenges, reflections } = b;
  if (!thoughts && !achievements && !challenges && !reflections && !b.mood) throw new HttpError(400, "Write something or pick a mood first.", "validation_error");
  const { rows } = await pool.query(`INSERT INTO journal_entries(user_id, entry_date, mood, content_enc) VALUES ($1,$2,$3,$4) RETURNING *`,
    [u.id, date, b.mood ?? null, encryptJson({ thoughts, achievements, challenges, reflections })]);
  track(u.id, "journal_entry_created");
  res.status(201).json(journalOut(rows[0]));
});

personalRouter.patch("/journal/:id", async (req, res) => {
  const id = parse(zUuid, req.params.id);
  const b = parse(journalSchema, req.body);
  const { thoughts, achievements, challenges, reflections } = b;
  const { rows } = await pool.query(
    `UPDATE journal_entries SET mood=$3, content_enc=$4, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`,
    [id, req.user!.id, b.mood ?? null, encryptJson({ thoughts, achievements, challenges, reflections })]);
  if (!rows[0]) throw notFound("Journal entry");
  res.json(journalOut(rows[0]));
});

personalRouter.delete("/journal/:id", async (req, res) => {
  const id = parse(zUuid, req.params.id);
  const r = await pool.query(`DELETE FROM journal_entries WHERE id=$1 AND user_id=$2`, [id, req.user!.id]);
  if (!r.rowCount) throw notFound("Journal entry");
  res.status(204).end();
});

// ------------------------------------------------------------ Optional challenges (personal, private)

personalRouter.get("/challenges", async (req, res) => {
  const u = req.user!;
  const today = todayIn(u.timezone);
  const rows = (await pool.query(
    `SELECT c.*, h.name habit_name FROM challenges c JOIN habits h ON h.id=c.habit_id WHERE c.user_id=$1 ORDER BY c.created_at DESC`, [u.id])).rows;
  const counts = rows.length ? (await pool.query(
    `SELECT c.id, count(l.*)::int n FROM challenges c LEFT JOIN habit_logs l ON l.habit_id=c.habit_id AND l.status='done'
       AND l.log_date BETWEEN c.start_date AND c.start_date + (c.window_days - 1)
      WHERE c.user_id=$1 GROUP BY c.id`, [u.id])).rows : [];
  res.json(rows.map((c) => {
    const done = counts.find((x) => x.id === c.id)?.n ?? 0;
    const endDate = addDays(c.start_date, c.window_days - 1);
    const state = done >= c.target_count ? "completed" : c.status === "abandoned" ? "abandoned" : today > endDate ? "ended" : "active";
    return { id: c.id, title: c.title, habitId: c.habit_id, habitName: c.habit_name, targetCount: c.target_count, windowDays: c.window_days, startDate: c.start_date, endDate, done, state };
  }));
});

personalRouter.post("/challenges", async (req, res) => {
  const u = req.user!;
  const b = parse(z.object({
    habitId: zUuid, title: z.string().trim().min(1).max(100),
    targetCount: z.number().int().min(1).max(365), windowDays: z.number().int().min(1).max(365),
  }).refine((x) => x.targetCount <= x.windowDays, "target can't exceed the number of days"), req.body);
  await assertHabitsOwned(u.id, [b.habitId]);
  const { rows } = await pool.query(
    `INSERT INTO challenges(user_id, habit_id, title, target_count, window_days, start_date) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [u.id, b.habitId, b.title, b.targetCount, b.windowDays, todayIn(u.timezone)]);
  track(u.id, "challenge_started");
  res.status(201).json({ id: rows[0].id });
});

personalRouter.delete("/challenges/:id", async (req, res) => {
  const id = parse(zUuid, req.params.id);
  const r = await pool.query(`DELETE FROM challenges WHERE id=$1 AND user_id=$2`, [id, req.user!.id]);
  if (!r.rowCount) throw notFound("Challenge");
  res.status(204).end();
});

// ------------------------------------------------------------ Privacy: export & deletion

/** Full export of the user's own data in readable JSON (journal decrypted for the owner only). */
personalRouter.get("/account/export", async (req, res) => {
  const id = req.user!.id;
  const q = async (sql: string) => (await pool.query(sql, [id])).rows;
  const data = {
    exportedAt: new Date().toISOString(),
    profile: (await q(`SELECT email, display_name, timezone, main_goals, preferences, created_at FROM users WHERE id=$1`))[0],
    categories: await q(`SELECT id, name, color, icon FROM categories WHERE user_id=$1`),
    habits: await q(`SELECT id, name, description, category_id, schedule_type, days_of_week, weekly_target, preferred_time, reminder_enabled, reminder_time, status, start_date, created_at FROM habits WHERE user_id=$1`),
    pauses: await q(`SELECT p.habit_id, p.start_date, p.end_date FROM habit_pauses p JOIN habits h ON h.id=p.habit_id WHERE h.user_id=$1`),
    completions: await q(`SELECT habit_id, log_date, status FROM habit_logs WHERE user_id=$1 ORDER BY log_date`),
    goals: await q(`SELECT id, title, description, category_id, target_date, status, created_at FROM goals WHERE user_id=$1`),
    goalHabits: await q(`SELECT gh.goal_id, gh.habit_id FROM goal_habits gh JOIN goals g ON g.id=gh.goal_id WHERE g.user_id=$1`),
    journal: (await q(`SELECT * FROM journal_entries WHERE user_id=$1 ORDER BY entry_date`)).map(journalOut),
    weeklyReviews: (await q(`SELECT week_start, content_enc FROM weekly_reviews WHERE user_id=$1`)).map((r) => ({ weekStart: r.week_start, ...decryptJson<object>(r.content_enc) })),
    challenges: await q(`SELECT habit_id, title, target_count, window_days, start_date, status FROM challenges WHERE user_id=$1`),
    achievements: await q(`SELECT code, habit_id, achieved_at FROM user_achievements WHERE user_id=$1`),
    aiCoachMessages: (await q(`SELECT role, content_enc, created_at FROM coach_messages WHERE user_id=$1 ORDER BY created_at`))
      .map((r: any) => ({ role: r.role, text: decryptJson(r.content_enc), createdAt: r.created_at })),
    payments: await q(`SELECT provider, reference, plan_code, billing_interval, amount_minor, currency, status, paid_at, created_at FROM payments WHERE user_id=$1 ORDER BY created_at`),
    subscription: (await q(`SELECT provider, plan_code, status, trial_ends_at, current_period_end, cancel_at_period_end FROM subscriptions WHERE user_id=$1`))[0] ?? null,
  };
  track(id, "data_exported");
  res.setHeader("Content-Disposition", `attachment; filename="ownit-export-${todayIn(req.user!.timezone)}.json"`);
  res.json(data);
});

/** Permanently deletes the account and all personal data (cascade). Requires password re-entry. */
personalRouter.delete("/account", async (req, res) => {
  const u = req.user!;
  const b = parse(z.object({ password: z.string().max(200), confirm: z.literal("DELETE") }), req.body);
  const { rows } = await pool.query(`SELECT password_hash FROM users WHERE id=$1`, [u.id]);
  if (!(await verifyPassword(rows[0].password_hash, b.password))) throw new HttpError(400, "Password is incorrect.", "invalid_credentials");
  // Stop future charges before deleting local records.
  await cancelAtProvider(u.id, { immediately: true });
  await pool.query(`DELETE FROM users WHERE id=$1`, [u.id]);
  await destroySession(req, res);
  res.json({ ok: true });
});

export { pricing };
