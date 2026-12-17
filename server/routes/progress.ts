import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { requireUser } from "../lib/auth.js";
import { parse, zDate, zText } from "../lib/validate.js";
import { HttpError, paymentRequired } from "../lib/errors.js";
import { addDays, monthEnd, monthStart, todayIn, weekStart, weekday, localTimeIn } from "../lib/dates.js";
import { getEntitlement } from "../lib/entitlements.js";
import { ACHIEVEMENTS, loadHabitData, reflectionFor, type HabitRow } from "../lib/data.js";
import { aggregate, dailySeries, rangeStats, recentMisses, streaks, todayPlan, type HabitRangeStat } from "../lib/schedule.js";
import { decryptJson, encryptJson } from "../lib/crypto.js";
import { track } from "../lib/track.js";

export const progressRouter = Router();
progressRouter.use(requireUser);

function greeting(hhmm: string) {
  const h = Number(hhmm.slice(0, 2));
  return h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

// ------------------------------------------------------------ Dashboard

progressRouter.get("/dashboard", async (req, res) => {
  const u = req.user!;
  const today = todayIn(u.timezone);
  const { habits, pauses, logs } = await loadHabitData(u.id, addDays(today, -400), today);
  const active = habits.filter((h) => h.status === "active");
  const plan = todayPlan(active, pauses, logs, today);
  const byId = new Map(habits.map((h) => [h.id, h]));
  const cats = (await pool.query(`SELECT id, name, color, icon FROM categories WHERE user_id=$1`, [u.id])).rows;
  const catById = new Map(cats.map((c) => [c.id, c]));
  const decorate = (i: (typeof plan.items)[number]) => {
    const h = byId.get(i.habitId)!;
    return {
      ...i,
      name: h.name,
      description: h.description,
      preferredTime: h.preferred_time,
      category: h.category_id ? catById.get(h.category_id) ?? null : null,
      streak: streaks(h, pauses, logs, today),
      missedRecently: recentMisses(h, pauses, logs, today),
    };
  };
  const items = plan.items.map(decorate).sort((a, b) => String(a.preferredTime ?? "99").localeCompare(String(b.preferredTime ?? "99")));
  const week = aggregate(rangeStats(active, pauses, logs, weekStart(today), today, today, { includeCurrentWeek: true }));
  const newAchievements = (await pool.query(
    `UPDATE user_achievements SET seen=true WHERE user_id=$1 AND seen=false RETURNING code`, [u.id])).rows
    .map((r) => { const code = r.code.startsWith("perfect_week:") ? "perfect_week" : r.code; return { code, ...ACHIEVEMENTS[code] }; });
  const lastWeekStart = addDays(weekStart(today), -7);
  const reviewDone = (await pool.query(`SELECT 1 FROM weekly_reviews WHERE user_id=$1 AND week_start=$2`, [u.id, lastWeekStart])).rowCount;
  track(u.id, "dashboard_view");
  res.json({
    greeting: greeting(localTimeIn(u.timezone)),
    name: u.display_name,
    today,
    weekday: weekday(today),
    reflection: reflectionFor(u.id, today),
    progress: { done: plan.done, total: plan.total, skipped: plan.skipped, percent: plan.percent },
    items,
    metThisWeek: plan.metThisWeek.map(decorate),
    pausedCount: habits.filter((h) => h.status === "paused").length,
    hasHabits: habits.length > 0,
    week: { ...week, percent: week.rate === null ? null : Math.round(week.rate * 100) },
    newAchievements,
    weeklyReviewDue: !reviewDone && habits.some((h) => h.start_date <= addDays(lastWeekStart, 6)) ? lastWeekStart : null,
    onboarded: !!u.onboarding_completed_at,
  });
});

// ------------------------------------------------------------ Stats

function categoryBreakdown(habits: HabitRow[], stats: HabitRangeStat[], cats: { id: string; name: string; color: string }[]) {
  const groups = new Map<string, { id: string | null; name: string; color: string; expected: number; achieved: number }>();
  for (const s of stats) {
    const h = habits.find((x) => x.id === s.habitId)!;
    const c = cats.find((x) => x.id === h.category_id);
    const key = c?.id ?? "none";
    const g = groups.get(key) ?? { id: c?.id ?? null, name: c?.name ?? "Uncategorised", color: c?.color ?? "#8A8578", expected: 0, achieved: 0 };
    g.expected += s.expected; g.achieved += s.achieved;
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.expected > 0).map((g) => ({ ...g, rate: g.achieved / g.expected }))
    .sort((a, b) => b.rate - a.rate);
}

/**
 * Progress for a period. range=week|month|year; offset=0 is current period, 1 the previous, etc.
 * Free plan: periods must fall within the free history window (default 30 days); year view is Premium.
 */
progressRouter.get("/stats", async (req, res) => {
  const u = req.user!;
  const q = parse(z.object({ range: z.enum(["week", "month", "year"]).default("week"), offset: z.coerce.number().int().min(0).max(60).default(0) }), req.query);
  const today = todayIn(u.timezone);
  const ent = await getEntitlement(u.id);
  let from: string, to: string, prevFrom: string, prevTo: string;
  if (q.range === "week") {
    from = addDays(weekStart(today), -7 * q.offset); to = addDays(from, 6);
    prevFrom = addDays(from, -7); prevTo = addDays(from, -1);
  } else if (q.range === "month") {
    let m = monthStart(today);
    for (let i = 0; i < q.offset; i++) m = monthStart(addDays(m, -1));
    from = m; to = monthEnd(m); prevFrom = monthStart(addDays(m, -1)); prevTo = addDays(m, -1);
  } else {
    const y = Number(today.slice(0, 4)) - q.offset;
    from = `${y}-01-01`; to = `${y}-12-31`; prevFrom = `${y - 1}-01-01`; prevTo = `${y - 1}-12-31`;
  }
  if (ent.plan !== "premium") {
    if (q.range === "year") throw paymentRequired("Yearly reports are part of OWNIT Premium.");
    const floor = addDays(today, -(ent.limits.historyDays! - 1));
    if (to < floor) throw paymentRequired(`The free plan shows the last ${ent.limits.historyDays} days. Upgrade to see your full history.`, "history_limit");
  }
  const { habits, pauses, logs } = await loadHabitData(u.id, addDays(prevFrom, -7), to < today ? to : today);
  const opts = { includeCurrentWeek: q.range === "week" };
  const stats = rangeStats(habits, pauses, logs, from, to, today, opts);
  const prevStats = rangeStats(habits, pauses, logs, prevFrom, prevTo, today, opts);
  const cats = (await pool.query(`SELECT id, name, color FROM categories WHERE user_id=$1`, [u.id])).rows;
  const series = dailySeries(habits, pauses, logs, from, to, today);
  const agg = aggregate(stats);
  const prev = aggregate(prevStats);
  const premium = ent.plan === "premium";
  // Monthly bucketing for the year view.
  const months = q.range === "year"
    ? Array.from({ length: 12 }, (_, i) => {
        const ms = `${from.slice(0, 4)}-${String(i + 1).padStart(2, "0")}-01`;
        const a = aggregate(rangeStats(habits, pauses, logs, ms, monthEnd(ms), today));
        return { month: ms, ...a };
      })
    : undefined;
  res.json({
    range: q.range, from, to, today, plan: ent.plan,
    summary: agg,
    previous: prev,
    trend: agg.rate !== null && prev.rate !== null ? agg.rate - prev.rate : null,
    days: q.range === "year" ? undefined : series,
    months,
    habits: stats.filter((s) => s.expected > 0 || s.extra > 0).map((s) => {
      const h = habits.find((x) => x.id === s.habitId)!;
      return { ...s, name: h.name, categoryId: h.category_id, status: h.status, streak: streaks(h, pauses, logs, today) };
    }).sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1)),
    categories: categoryBreakdown(habits, stats, cats),
    // Premium insight: which weekday is strongest/weakest across this period.
    weekdayInsight: premium && series.length >= 7 ? weekdayInsight(series) : null,
  });
});

function weekdayInsight(series: ReturnType<typeof dailySeries>) {
  const acc = new Map<number, { s: number; d: number }>();
  for (const d of series) {
    if (!d.scheduled) continue;
    const w = weekday(d.date);
    const a = acc.get(w) ?? { s: 0, d: 0 };
    a.s += d.scheduled; a.d += d.done; acc.set(w, a);
  }
  const rows = [...acc.entries()].filter(([, a]) => a.s >= 2).map(([w, a]) => ({ weekday: w, rate: a.d / a.s }));
  if (rows.length < 2) return null;
  rows.sort((a, b) => b.rate - a.rate);
  return { strongest: rows[0], weakest: rows[rows.length - 1] };
}

// ------------------------------------------------------------ Weekly review

const reviewContent = z.object({
  wins: zText(2000).optional().default(""),
  lessons: zText(2000).optional().default(""),
  focus: zText(1000).optional().default(""),
});

progressRouter.get("/reviews/:weekStart", async (req, res) => {
  const u = req.user!;
  const ws = parse(zDate, req.params.weekStart);
  if (weekStart(ws) !== ws) throw new HttpError(400, "weekStart must be a Monday", "validation_error");
  const today = todayIn(u.timezone);
  if (ws > today) throw new HttpError(400, "That week hasn't started yet.", "future_date");
  const ent = await getEntitlement(u.id);
  if (ent.limits.historyDays && ws < addDays(today, -ent.limits.historyDays))
    throw paymentRequired("Older weekly reviews are part of OWNIT Premium.", "history_limit");
  const we = addDays(ws, 6);
  const { habits, pauses, logs } = await loadHabitData(u.id, addDays(ws, -7), we < today ? we : today);
  const stats = rangeStats(habits, pauses, logs, ws, we, today, { includeCurrentWeek: true });
  const relevant = stats.filter((s) => s.expected > 0);
  const named = (s: HabitRangeStat) => ({ ...s, name: habits.find((h) => h.id === s.habitId)!.name });
  const consistent = relevant.filter((s) => s.rate! >= 0.8).map(named);
  const needsAttention = relevant.filter((s) => s.rate! < 0.5).map(named);
  const cats = (await pool.query(`SELECT id, name, color FROM categories WHERE user_id=$1`, [u.id])).rows;
  const categories = categoryBreakdown(habits, stats, cats);
  const agg = aggregate(stats);
  const totalDone = [...logs.entries()].reduce((n, [, m]) => n + [...m.entries()].filter(([d, s]) => d >= ws && d <= we && s === "done").length, 0);
  const saved = (await pool.query(`SELECT content_enc, updated_at FROM weekly_reviews WHERE user_id=$1 AND week_start=$2`, [u.id, ws])).rows[0];
  const premium = ent.plan === "premium";
  let detail = null;
  if (premium) {
    const prev = aggregate(rangeStats(habits, pauses, logs, addDays(ws, -7), addDays(ws, -1), today));
    const series = dailySeries(habits, pauses, logs, ws, we, today).filter((d) => d.scheduled > 0);
    const best = [...series].sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0))[0] ?? null;
    detail = {
      previousRate: prev.rate,
      change: agg.rate !== null && prev.rate !== null ? agg.rate - prev.rate : null,
      bestDay: best,
      days: series,
      streaks: habits.filter((h) => h.status === "active").map((h) => ({ habitId: h.id, name: h.name, ...streaks(h, pauses, logs, we < today ? we : today) })),
    };
  }
  // Supportive, non-judgemental suggestions derived only from the user's own data.
  const suggestions: string[] = [];
  if (needsAttention.length) {
    const n = needsAttention[0];
    suggestions.push(`"${n.name}" was hard this week (${n.achieved}/${n.expected}). Consider a smaller version or fewer days — consistency first, intensity later.`);
  }
  const weakCat = categories.filter((c) => c.rate < 0.5).at(-1);
  if (weakCat) suggestions.push(`Your ${weakCat.name} area could use some attention next week.`);
  if (consistent.length) suggestions.push(`Keep protecting what works: ${consistent.slice(0, 2).map((c) => `"${c.name}"`).join(" and ")}.`);
  if (!relevant.length) suggestions.push("Nothing was scheduled this week. Pick one small habit to own next week.");
  res.json({
    weekStart: ws, weekEnd: we, inProgress: we >= today, plan: ent.plan,
    summary: { ...agg, totalCompletions: totalDone },
    consistent, needsAttention, categories, suggestions, detail,
    reflection: saved ? { ...decryptJson<z.infer<typeof reviewContent>>(saved.content_enc), updatedAt: saved.updated_at } : null,
  });
});

progressRouter.put("/reviews/:weekStart", async (req, res) => {
  const u = req.user!;
  const ws = parse(zDate, req.params.weekStart);
  if (weekStart(ws) !== ws) throw new HttpError(400, "weekStart must be a Monday", "validation_error");
  if (ws > todayIn(u.timezone)) throw new HttpError(400, "That week hasn't started yet.", "future_date");
  const content = parse(reviewContent, req.body);
  await pool.query(
    `INSERT INTO weekly_reviews(user_id, week_start, content_enc) VALUES ($1,$2,$3)
     ON CONFLICT (user_id, week_start) DO UPDATE SET content_enc=EXCLUDED.content_enc, updated_at=now()`,
    [u.id, ws, encryptJson(content)]);
  track(u.id, "weekly_review_saved");
  res.json({ ok: true });
});

progressRouter.get("/achievements", async (req, res) => {
  const rows = (await pool.query(
    `SELECT a.code, a.achieved_at, a.habit_id, h.name habit_name FROM user_achievements a LEFT JOIN habits h ON h.id=a.habit_id
      WHERE a.user_id=$1 ORDER BY a.achieved_at DESC`, [req.user!.id])).rows;
  res.json(rows.map((r) => {
    const code = r.code.startsWith("perfect_week:") ? "perfect_week" : r.code;
    return { code, ...ACHIEVEMENTS[code], achievedAt: r.achieved_at, habitName: r.habit_name, week: r.code.split(":")[1] ?? null };
  }));
});
