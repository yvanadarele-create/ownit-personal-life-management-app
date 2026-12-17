import { Router } from "express";
import { z } from "zod";
import { pool, tx } from "../db/pool.js";
import { requireUser } from "../lib/auth.js";
import { parse, zDate, zText, zTime, zUuid } from "../lib/validate.js";
import { HttpError, notFound } from "../lib/errors.js";
import { addDays, todayIn, weekStart } from "../lib/dates.js";
import { assertCanAddActiveHabit, getEntitlement } from "../lib/entitlements.js";
import { HABIT_COLUMNS, evaluateAchievements, loadHabitData, ACHIEVEMENTS } from "../lib/data.js";
import { dailySeries, isActiveOn, isFixedDue, isFlexible, pausesFor, rangeStats, streaks, weeklyDone, weeklyExpected, recentMisses } from "../lib/schedule.js";
import { track } from "../lib/track.js";

export const habitsRouter = Router();
habitsRouter.use(requireUser);

const BACKFILL_DAYS = 7;

const scheduleSchema = z.discriminatedUnion("scheduleType", [
  z.object({ scheduleType: z.literal("daily") }),
  z.object({ scheduleType: z.literal("days"), daysOfWeek: z.array(z.number().int().min(1).max(7)).min(1).max(7) }),
  z.object({ scheduleType: z.literal("weekly"), weeklyTarget: z.number().int().min(1).max(6) }),
]);

const baseFields = {
  name: z.string().trim().min(1).max(80),
  description: zText(500).nullable().optional(),
  categoryId: zUuid.nullable().optional(),
  preferredTime: zTime.nullable().optional(),
  reminderEnabled: z.boolean().optional(),
  reminderTime: zTime.nullable().optional(),
  goalIds: z.array(zUuid).max(20).optional(),
};

const createSchema = z.object({ ...baseFields, schedule: scheduleSchema, startDate: zDate.optional() });
const updateSchema = z.object({
  ...Object.fromEntries(Object.entries(baseFields).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])),
  schedule: scheduleSchema.optional(),
}) as unknown as z.ZodType<Partial<z.infer<typeof createSchema>>>;

function scheduleColumns(s: z.infer<typeof scheduleSchema>) {
  return {
    schedule_type: s.scheduleType,
    days_of_week: s.scheduleType === "days" ? [...new Set(s.daysOfWeek)].sort() : [],
    weekly_target: s.scheduleType === "weekly" ? s.weeklyTarget : null,
  };
}

async function assertOwnedRefs(userId: string, categoryId?: string | null, goalIds?: string[]) {
  if (categoryId) {
    const r = await pool.query(`SELECT 1 FROM categories WHERE id=$1 AND user_id=$2`, [categoryId, userId]);
    if (!r.rowCount) throw notFound("Category");
  }
  if (goalIds?.length) {
    const r = await pool.query(`SELECT count(*)::int n FROM goals WHERE id = ANY($1) AND user_id=$2`, [goalIds, userId]);
    if (r.rows[0].n !== new Set(goalIds).size) throw notFound("Goal");
  }
}

async function ownedHabit(userId: string, id: string) {
  parse(zUuid, id);
  const { rows } = await pool.query(`SELECT ${HABIT_COLUMNS} FROM habits h WHERE h.id=$1 AND h.user_id=$2`, [id, userId]);
  if (!rows[0]) throw notFound("Habit");
  return rows[0];
}

/** List habits with streaks and this-week progress. */
habitsRouter.get("/", async (req, res) => {
  const u = req.user!;
  const today = todayIn(u.timezone);
  const { habits, pauses, logs } = await loadHabitData(u.id, addDays(today, -730), today);
  const links = (await pool.query(
    `SELECT gh.habit_id, gh.goal_id FROM goal_habits gh JOIN goals g ON g.id=gh.goal_id WHERE g.user_id=$1`, [u.id])).rows;
  const ws = weekStart(today);
  const last30 = rangeStats(habits, pauses, logs, addDays(today, -29), today, today);
  res.json({
    today,
    habits: habits.map((h) => {
      const hp = pausesFor(pauses, h.id);
      const s = streaks(h, pauses, logs, today);
      const r30 = last30.find((x) => x.habitId === h.id)!;
      const total = [...(logs.get(h.id)?.values() ?? [])].filter((v) => v === "done").length;
      return {
        ...h,
        goalIds: links.filter((l) => l.habit_id === h.id).map((l) => l.goal_id),
        streak: s,
        consistency30: r30.rate,
        totalCompletions: total,
        week: isFlexible(h)
          ? { done: weeklyDone(h, logs, ws), target: weeklyExpected(h, hp, logs, ws) }
          : null,
        dueToday: isFlexible(h) ? isActiveOn(h, hp, today) : isFixedDue(h, hp, today),
        todayStatus: logs.get(h.id)?.get(today) ?? null,
        missedRecently: recentMisses(h, pauses, logs, today),
      };
    }),
  });
});

habitsRouter.post("/", async (req, res) => {
  const u = req.user!;
  const body = parse(createSchema, req.body);
  await assertOwnedRefs(u.id, body.categoryId, body.goalIds);
  const today = todayIn(u.timezone);
  const startDate = body.startDate ?? today;
  if (startDate < addDays(today, -BACKFILL_DAYS)) throw new HttpError(400, `Start date can be at most ${BACKFILL_DAYS} days in the past.`, "validation_error");
  const id = await tx(async (c) => {
    await assertCanAddActiveHabit(u.id, c);
    const sc = scheduleColumns(body.schedule);
    const { rows } = await c.query(
      `INSERT INTO habits(user_id, category_id, name, description, schedule_type, days_of_week, weekly_target,
                          preferred_time, reminder_enabled, reminder_time, start_date, position)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
               (SELECT coalesce(max(position),0)+1 FROM habits WHERE user_id=$1)) RETURNING id`,
      [u.id, body.categoryId ?? null, body.name, body.description ?? null, sc.schedule_type, sc.days_of_week, sc.weekly_target,
       body.preferredTime ?? null, body.reminderEnabled ?? false, body.reminderTime ?? null, startDate]);
    for (const g of new Set(body.goalIds ?? [])) await c.query(`INSERT INTO goal_habits(goal_id, habit_id) VALUES ($1,$2)`, [g, rows[0].id]);
    return rows[0].id;
  });
  track(u.id, "habit_created");
  res.status(201).json(await ownedHabit(u.id, id));
});

habitsRouter.get("/:id", async (req, res) => {
  res.json(await ownedHabit(req.user!.id, req.params.id));
});

habitsRouter.patch("/:id", async (req, res) => {
  const u = req.user!;
  const h = await ownedHabit(u.id, req.params.id);
  const body = parse(updateSchema, req.body);
  await assertOwnedRefs(u.id, body.categoryId, body.goalIds);
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col}=$${vals.length + 2}`); };
  if (body.name !== undefined) set("name", body.name);
  if (body.description !== undefined) set("description", body.description);
  if (body.categoryId !== undefined) set("category_id", body.categoryId);
  if (body.preferredTime !== undefined) set("preferred_time", body.preferredTime);
  if (body.reminderEnabled !== undefined) set("reminder_enabled", body.reminderEnabled);
  if (body.reminderTime !== undefined) set("reminder_time", body.reminderTime);
  if (body.schedule) {
    const sc = scheduleColumns(body.schedule);
    set("schedule_type", sc.schedule_type); set("days_of_week", sc.days_of_week); set("weekly_target", sc.weekly_target);
  }
  await tx(async (c) => {
    if (sets.length) await c.query(`UPDATE habits SET ${sets.join(", ")}, updated_at=now() WHERE id=$1 AND user_id=$2`, [h.id, u.id, ...vals]);
    if (body.goalIds) {
      await c.query(`DELETE FROM goal_habits WHERE habit_id=$1`, [h.id]);
      for (const g of new Set(body.goalIds)) await c.query(`INSERT INTO goal_habits(goal_id, habit_id) VALUES ($1,$2)`, [g, h.id]);
    }
  });
  res.json(await ownedHabit(u.id, h.id));
});

habitsRouter.delete("/:id", async (req, res) => {
  const h = await ownedHabit(req.user!.id, req.params.id);
  await pool.query(`DELETE FROM habits WHERE id=$1 AND user_id=$2`, [h.id, req.user!.id]);
  track(req.user!.id, "habit_deleted");
  res.status(204).end();
});

habitsRouter.post("/:id/pause", async (req, res) => {
  const u = req.user!;
  const h = await ownedHabit(u.id, req.params.id);
  if (h.status === "paused") return res.json(h);
  const today = todayIn(u.timezone);
  await tx(async (c) => {
    await c.query(`UPDATE habits SET status='paused', updated_at=now() WHERE id=$1`, [h.id]);
    // Pause takes effect today unless already completed today, in which case from tomorrow.
    const doneToday = (await c.query(`SELECT 1 FROM habit_logs WHERE habit_id=$1 AND log_date=$2`, [h.id, today])).rowCount;
    await c.query(`INSERT INTO habit_pauses(habit_id, start_date) VALUES ($1,$2)`, [h.id, doneToday ? addDays(today, 1) : today]);
  });
  track(u.id, "habit_paused");
  res.json(await ownedHabit(u.id, h.id));
});

habitsRouter.post("/:id/resume", async (req, res) => {
  const u = req.user!;
  const h = await ownedHabit(u.id, req.params.id);
  if (h.status === "active") return res.json(h);
  const today = todayIn(u.timezone);
  await tx(async (c) => {
    await assertCanAddActiveHabit(u.id, c);
    await c.query(`UPDATE habits SET status='active', updated_at=now() WHERE id=$1`, [h.id]);
    // Close the open pause. If it started in the future (tomorrow) or today, the pause becomes empty.
    await c.query(`UPDATE habit_pauses SET end_date=GREATEST($2::date, start_date) WHERE habit_id=$1 AND end_date IS NULL`, [h.id, today]);
    await c.query(`DELETE FROM habit_pauses WHERE habit_id=$1 AND end_date <= start_date`, [h.id]);
  });
  res.json(await ownedHabit(u.id, h.id));
});

/** Mark a habit done/skipped on a date (today or up to 7 days back). Idempotent. */
habitsRouter.put("/:id/logs/:date", async (req, res) => {
  const u = req.user!;
  const h = await ownedHabit(u.id, req.params.id);
  const date = parse(zDate, req.params.date);
  const { status } = parse(z.object({ status: z.enum(["done", "skipped"]) }), req.body);
  const today = todayIn(u.timezone);
  if (date > today) throw new HttpError(400, "You can't log a habit in the future.", "future_date");
  if (date < addDays(today, -BACKFILL_DAYS)) throw new HttpError(400, `You can update the last ${BACKFILL_DAYS} days only.`, "too_old");
  if (date < h.start_date) throw new HttpError(400, "This habit hadn't started on that date.", "before_start");
  const { habits, pauses } = await loadHabitData(u.id, date, date);
  if (!isActiveOn(habits.find((x) => x.id === h.id)!, pausesFor(pauses, h.id), date))
    throw new HttpError(400, "This habit was paused on that date.", "paused");
  await pool.query(
    `INSERT INTO habit_logs(user_id, habit_id, log_date, status) VALUES ($1,$2,$3,$4)
     ON CONFLICT (habit_id, log_date) DO UPDATE SET status=EXCLUDED.status, created_at=now()`,
    [u.id, h.id, date, status]);
  const unlocked = status === "done" ? await evaluateAchievements(u.id, h.id, today) : [];
  track(u.id, status === "done" ? "habit_completed" : "habit_skipped");
  res.json({ ok: true, achievements: unlocked.map((c) => ({ code: c, ...ACHIEVEMENTS[c] })) });
});

habitsRouter.delete("/:id/logs/:date", async (req, res) => {
  const u = req.user!;
  const h = await ownedHabit(u.id, req.params.id);
  const date = parse(zDate, req.params.date);
  const today = todayIn(u.timezone);
  if (date < addDays(today, -BACKFILL_DAYS) || date > today) throw new HttpError(400, `You can update the last ${BACKFILL_DAYS} days only.`, "too_old");
  await pool.query(`DELETE FROM habit_logs WHERE habit_id=$1 AND user_id=$2 AND log_date=$3`, [h.id, u.id, date]);
  res.json({ ok: true });
});

/** Completion history for one habit. Free plan: limited to the configured history window. */
habitsRouter.get("/:id/history", async (req, res) => {
  const u = req.user!;
  const h = await ownedHabit(u.id, req.params.id);
  const today = todayIn(u.timezone);
  const ent = await getEntitlement(u.id);
  const q = parse(z.object({ days: z.coerce.number().int().min(7).max(366).default(90) }), req.query);
  const days = ent.limits.historyDays ? Math.min(q.days, ent.limits.historyDays) : q.days;
  const from = addDays(today, -(days - 1));
  // Load a longer window so streaks are exact even when the displayed history is limited.
  const { habits, pauses, logs } = await loadHabitData(u.id, addDays(today, -730), today);
  const hh = habits.find((x) => x.id === h.id)!;
  const hp = pausesFor(pauses, h.id);
  const series = dailySeries([hh], pauses, logs, from, today, today).map((d) => ({
    date: d.date,
    due: isFlexible(hh) ? isActiveOn(hh, hp, d.date) : isFixedDue(hh, hp, d.date),
    status: logs.get(h.id)?.get(d.date) ?? null,
  }));
  const r = rangeStats([hh], pauses, logs, from, today, today)[0];
  res.json({ habit: h, from, to: today, limitedByPlan: days < q.days, days: series, stats: r, streak: streaks(hh, pauses, logs, today) });
});
