import { pool, type Queryable } from "../db/pool.js";
import { indexLogs, streaks, recentMisses, rangeStats, aggregate, type HabitLike, type Pause } from "./schedule.js";
import type { ISODate } from "./dates.js";
import { addDays, weekStart } from "./dates.js";

export const HABIT_COLUMNS = `h.id, h.name, h.description, h.category_id, h.schedule_type, h.days_of_week, h.weekly_target,
  to_char(h.preferred_time,'HH24:MI') preferred_time, h.reminder_enabled, to_char(h.reminder_time,'HH24:MI') reminder_time,
  h.status, h.start_date, h.position, h.created_at, h.updated_at`;

export type HabitRow = HabitLike & { name: string; description: string | null; category_id: string | null; [k: string]: unknown };

/** Loads a user's habits (optionally including paused), their pause history and logs in a date window. */
export async function loadHabitData(userId: string, from: ISODate, to: ISODate, db: Queryable = pool, includePaused = true) {
  const habits: HabitRow[] = (await db.query(
    `SELECT ${HABIT_COLUMNS} FROM habits h WHERE h.user_id=$1 ${includePaused ? "" : "AND h.status='active'"} ORDER BY h.position, h.created_at`,
    [userId])).rows;
  const ids = habits.map((h) => h.id);
  const pauses: Pause[] = ids.length
    ? (await db.query(`SELECT habit_id, start_date, end_date FROM habit_pauses WHERE habit_id = ANY($1)`, [ids])).rows : [];
  const logs = (await db.query(
    `SELECT habit_id, log_date, status FROM habit_logs WHERE user_id=$1 AND log_date BETWEEN $2 AND $3`, [userId, from, to])).rows;
  return { habits, pauses, logs: indexLogs(logs), rawLogs: logs };
}

export const ACHIEVEMENTS: Record<string, { title: string; description: string }> = {
  first_step: { title: "First step", description: "You completed your first habit. Ownership starts here." },
  streak_7: { title: "One week strong", description: "7 in a row." },
  streak_21: { title: "Three weeks of ownership", description: "21 in a row." },
  streak_66: { title: "It's who you are", description: "66 in a row — the average time to form a habit." },
  total_50: { title: "50 completions", description: "Fifty times you showed up." },
  total_100: { title: "100 completions", description: "One hundred decisions owned." },
  comeback: { title: "Comeback", description: "You missed a few days and came back. That is what ownership looks like." },
  perfect_week: { title: "Perfect week", description: "Every scheduled habit done for a whole week." },
};

/** Evaluates milestone achievements after a completion. Returns newly unlocked codes. */
export async function evaluateAchievements(userId: string, habitId: string, today: ISODate, db: Queryable = pool): Promise<string[]> {
  const unlocked: string[] = [];
  const grant = async (code: string, perHabit: boolean) => {
    const r = await db.query(
      `INSERT INTO user_achievements(user_id, code, habit_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING code`,
      [userId, code, perHabit ? habitId : null]);
    if (r.rowCount) unlocked.push(code);
  };
  const total = (await db.query(`SELECT count(*)::int n FROM habit_logs WHERE user_id=$1 AND status='done'`, [userId])).rows[0].n;
  if (total >= 1) await grant("first_step", false);
  if (total >= 50) await grant("total_50", false);
  if (total >= 100) await grant("total_100", false);

  const { habits, pauses, logs } = await loadHabitData(userId, addDays(today, -730), today, db);
  const h = habits.find((x) => x.id === habitId);
  if (h) {
    const s = streaks(h, pauses, logs, today);
    for (const n of [7, 21, 66]) if (s.current >= n) await grant(`streak_${n}`, true);
    // Comeback: completed today after missing 2+ consecutive due days.
    const m = recentMisses(h, pauses, logs, today); // counts due days missed before today
    if (m >= 2 && logs.get(h.id)?.get(today) === "done") await grant("comeback", true);
  }
  // Perfect week: last complete ISO week, every fixed due day done (and flexible targets met), at least 3 items.
  const lastWs = addDays(weekStart(today), -7);
  const key = `perfect_week:${lastWs}`;
  const agg = aggregate(rangeStats(habits, pauses, logs, lastWs, addDays(lastWs, 6), today));
  if (agg.expected >= 3 && agg.achieved === agg.expected) {
    const r = await db.query(
      `INSERT INTO user_achievements(user_id, code) SELECT $1,$2 WHERE NOT EXISTS (SELECT 1 FROM user_achievements WHERE user_id=$1 AND code=$2) RETURNING code`,
      [userId, key]);
    if (r.rowCount) unlocked.push("perfect_week");
  }
  return unlocked;
}

const REFLECTIONS = [
  "You can't control everything that happens to you. You can control what you do next.",
  "Small actions, repeated, become who you are.",
  "Progress isn't erased by one missed day. Begin again — that's the skill.",
  "Discipline is remembering what you want most, not what you want now.",
  "Lead yourself first. Everything else follows.",
  "Do the next right thing. Then the one after that.",
  "You don't rise to the level of your goals. You fall to the level of your systems.",
  "Consistency beats intensity.",
  "Own the morning, and the day follows.",
  "Be the president of yourself: make the decision, then keep it.",
  "Rest is part of the work. Plan it, don't apologise for it.",
  "The version of you that you're building is watching what you do today.",
  "A kept promise to yourself is worth more than a perfect plan.",
  "Start where you are. Use what you have. Do what you can.",
];
/** Deterministic per user per day, so it doesn't change on every refresh. */
export function reflectionFor(userId: string, date: ISODate) {
  let h = 0;
  for (const ch of userId + date) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return REFLECTIONS[h % REFLECTIONS.length];
}
