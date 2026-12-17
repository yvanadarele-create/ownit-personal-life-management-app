import * as webpush from "web-push";
import { pool } from "../db/pool.js";
import { config } from "../config.js";
import { localTimeIn, todayIn, addDays, weekStart } from "./dates.js";
import { loadHabitData } from "./data.js";
import { todayPlan } from "./schedule.js";
import { log } from "./log.js";

export const pushConfigured = () => !!(config.vapid.publicKey && config.vapid.privateKey && config.vapid.subject);
if (pushConfigured()) webpush.setVapidDetails(config.vapid.subject, config.vapid.publicKey, config.vapid.privateKey);

const inQuietHours = (t: string, start?: string | null, end?: string | null) => {
  if (!start || !end) return false;
  return start <= end ? t >= start && t < end : t >= start || t < end;
};

/**
 * Finds reminders that are due right now. A reminder is due when:
 *  - the habit is active, has reminders on, and is still pending today (not done/skipped, weekly target not met)
 *  - the user's local time is at/after the reminder time (catch-up window: 2 hours)
 *  - not already sent today (reminder_deliveries), not in quiet hours, under the user's daily cap
 * Pure selection — sending is done by the caller. Exported for tests.
 */
export async function dueReminders(now = new Date()) {
  const users = (await pool.query(
    `SELECT DISTINCT u.id, u.timezone, u.preferences FROM users u JOIN habits h ON h.user_id=u.id
      WHERE h.reminder_enabled AND h.status='active' AND h.reminder_time IS NOT NULL
        AND COALESCE((u.preferences->>'remindersEnabled')::boolean, true)`)).rows;
  const out: { userId: string; habitId: string; habitName: string; localDate: string }[] = [];
  for (const u of users) {
    const today = todayIn(u.timezone, now);
    const nowLocal = localTimeIn(u.timezone, now);
    const prefs = u.preferences ?? {};
    if (inQuietHours(nowLocal, prefs.quietHoursStart, prefs.quietHoursEnd)) continue;
    const sentToday = (await pool.query(
      `SELECT count(*)::int n FROM reminder_deliveries d JOIN habits h ON h.id=d.habit_id WHERE h.user_id=$1 AND d.local_date=$2`, [u.id, today])).rows[0].n;
    let budget = (prefs.maxRemindersPerDay ?? 5) - sentToday;
    if (budget <= 0) continue;
    const { habits, pauses, logs } = await loadHabitData(u.id, addDays(weekStart(today), -1), today, pool, false);
    const plan = todayPlan(habits, pauses, logs, today);
    const pending = new Set(plan.items.filter((i) => i.state === "pending").map((i) => i.habitId));
    for (const h of habits) {
      if (!h.reminder_enabled || !h.reminder_time || !pending.has(h.id)) continue;
      const rt = String(h.reminder_time);
      const [hh, mm] = rt.split(":").map(Number);
      const windowEnd = hh + 2 > 23 ? "23:59" : `${String(hh + 2).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
      if (nowLocal < rt || nowLocal > windowEnd) continue;
      const already = await pool.query(`SELECT 1 FROM reminder_deliveries WHERE habit_id=$1 AND local_date=$2`, [h.id, today]);
      if (already.rowCount) continue;
      out.push({ userId: u.id, habitId: h.id, habitName: h.name, localDate: today });
      if (--budget <= 0) break;
    }
  }
  return out;
}

export async function runReminderTick(now = new Date()) {
  if (!pushConfigured()) return { sent: 0, skipped: "push not configured" };
  let sent = 0;
  for (const r of await dueReminders(now)) {
    // Claim first so that concurrent instances never double-send.
    const claim = await pool.query(`INSERT INTO reminder_deliveries(habit_id, local_date) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING 1`, [r.habitId, r.localDate]);
    if (!claim.rowCount) continue;
    const subs = (await pool.query(`SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id=$1`, [r.userId])).rows;
    for (const s of subs) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ title: "OWNIT", body: `Time for: ${r.habitName}`, url: "/" }), { TTL: 3600 });
        sent++;
      } catch (e: any) {
        if (e.statusCode === 404 || e.statusCode === 410) await pool.query(`DELETE FROM push_subscriptions WHERE id=$1`, [s.id]);
        else log.warn({ status: e.statusCode }, "push send failed");
      }
    }
  }
  return { sent };
}

/** Removes expired sessions and old delivery records. */
export async function housekeeping() {
  await pool.query(`DELETE FROM sessions WHERE expires_at < now()`);
  await pool.query(`DELETE FROM reminder_deliveries WHERE sent_at < now() - interval '14 days'`);
}

export function startScheduler() {
  const tick = () => runReminderTick().catch((e) => log.error({ err: e.message }, "reminder tick failed"));
  setInterval(tick, 60_000).unref();
  // Housekeeping: expired sessions and old delivery records.
  setInterval(() => housekeeping().catch(() => {}), 3600_000).unref();
}
