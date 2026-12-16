/**
 * OWNIT scheduling & statistics engine (pure functions, no I/O).
 *
 * Honesty rules (documented in docs/STATISTICS.md):
 *  - Fixed habits (daily / specific days) are measured per scheduled day.
 *  - Flexible habits ("N times per week") are measured per ISO week (Mon–Sun).
 *  - A "skipped" day is a user-declared rest: it is excluded from the denominator,
 *    never counted as a completion, and always shown as skipped.
 *  - Paused periods and days before a habit's start date are not scheduled.
 *  - Completions beyond what was scheduled are reported as "extra", never inflate rates above 100%.
 *  - Days in the future are never counted.
 */
import { addDays, eachDay, weekday, weekStart, type ISODate } from "./dates.js";

export type ScheduleType = "daily" | "days" | "weekly";
export type LogStatus = "done" | "skipped";

export interface HabitLike {
  id: string;
  schedule_type: ScheduleType;
  days_of_week: number[];
  weekly_target: number | null;
  start_date: ISODate;
  status: "active" | "paused" | "archived";
}
export interface Pause { habit_id: string; start_date: ISODate; end_date: ISODate | null }
/** habitId -> date -> status */
export type LogIndex = Map<string, Map<ISODate, LogStatus>>;

export function indexLogs(rows: { habit_id: string; log_date: ISODate; status: LogStatus }[]): LogIndex {
  const idx: LogIndex = new Map();
  for (const r of rows) {
    if (!idx.has(r.habit_id)) idx.set(r.habit_id, new Map());
    idx.get(r.habit_id)!.set(r.log_date, r.status);
  }
  return idx;
}

export function pausesFor(all: Pause[], habitId: string) {
  return all.filter((p) => p.habit_id === habitId);
}

export function isActiveOn(h: HabitLike, pauses: Pause[], date: ISODate): boolean {
  if (date < h.start_date) return false;
  for (const p of pauses) if (p.start_date <= date && (p.end_date === null || date < p.end_date)) return false;
  return true;
}

export const isFlexible = (h: HabitLike) => h.schedule_type === "weekly";

/** True if a fixed-schedule habit is due on this date. Always false for flexible habits. */
export function isFixedDue(h: HabitLike, pauses: Pause[], date: ISODate): boolean {
  if (isFlexible(h) || !isActiveOn(h, pauses, date)) return false;
  return h.schedule_type === "daily" || h.days_of_week.includes(weekday(date));
}

const statusOn = (logs: LogIndex, habitId: string, date: ISODate) => logs.get(habitId)?.get(date);

/** Weekly target for a flexible habit in the week starting `ws`, prorated for inactive days and reduced by declared skips. */
export function weeklyExpected(h: HabitLike, pauses: Pause[], logs: LogIndex, ws: ISODate): number {
  const days = eachDay(ws, addDays(ws, 6));
  const active = days.filter((d) => isActiveOn(h, pauses, d)).length;
  if (active === 0) return 0;
  const target = h.weekly_target ?? 1;
  const prorated = active === 7 ? target : Math.ceil((target * active) / 7);
  const skips = days.filter((d) => statusOn(logs, h.id, d) === "skipped").length;
  return Math.max(0, Math.min(prorated, active) - skips);
}

export function weeklyDone(h: HabitLike, logs: LogIndex, ws: ISODate, upTo?: ISODate): number {
  let n = 0;
  for (const d of eachDay(ws, addDays(ws, 6))) {
    if (upTo && d > upTo) break;
    if (statusOn(logs, h.id, d) === "done") n++;
  }
  return n;
}

// ---------------------------------------------------------------- Today

export interface TodayItem {
  habitId: string;
  state: "done" | "skipped" | "pending";
  flexible: boolean;
  weekDone?: number;
  weekTarget?: number;
}

/**
 * What the user committed to today. Flexible habits appear while the week's target is not yet met
 * (or if completed today). Flexible habits whose target is already met are returned in `metThisWeek`.
 */
export function todayPlan(habits: HabitLike[], pauses: Pause[], logs: LogIndex, today: ISODate) {
  const items: TodayItem[] = [];
  const metThisWeek: TodayItem[] = [];
  const ws = weekStart(today);
  for (const h of habits) {
    if (h.status !== "active") continue;
    const hp = pausesFor(pauses, h.id);
    const st = statusOn(logs, h.id, today);
    if (isFlexible(h)) {
      if (!isActiveOn(h, hp, today)) continue;
      const target = weeklyExpected(h, hp, logs, ws);
      const doneBeforeToday = weeklyDone(h, logs, ws, addDays(today, -1));
      const doneTotal = weeklyDone(h, logs, ws);
      const item: TodayItem = { habitId: h.id, flexible: true, state: st ?? "pending", weekDone: doneTotal, weekTarget: h.weekly_target ?? 1 };
      if (st === "done" || st === "skipped" || doneBeforeToday < target) items.push(item);
      else metThisWeek.push(item);
    } else if (isFixedDue(h, hp, today)) {
      items.push({ habitId: h.id, flexible: false, state: st ?? "pending" });
    }
  }
  const counted = items.filter((i) => i.state !== "skipped");
  const done = counted.filter((i) => i.state === "done").length;
  return {
    items,
    metThisWeek,
    total: counted.length,
    done,
    skipped: items.length - counted.length,
    percent: counted.length ? Math.round((done / counted.length) * 100) : null,
  };
}

// ---------------------------------------------------------------- Ranges

export interface HabitRangeStat {
  habitId: string;
  expected: number;
  achieved: number;
  skipped: number;
  extra: number;
  rate: number | null; // 0..1, null if nothing was expected
}

/**
 * Per-habit expected vs achieved between from..to (inclusive), never past `today`.
 * Flexible habits count only ISO weeks that are complete (Sunday ≤ min(to, yesterday-of-week-end))
 * unless includeCurrentWeek is set, in which case the in-progress week counts with its full target.
 */
export function rangeStats(
  habits: HabitLike[], pauses: Pause[], logs: LogIndex, from: ISODate, to: ISODate, today: ISODate,
  opts: { includeCurrentWeek?: boolean } = {},
): HabitRangeStat[] {
  const end = to < today ? to : today;
  const out: HabitRangeStat[] = [];
  for (const h of habits) {
    const hp = pausesFor(pauses, h.id);
    let expected = 0, achieved = 0, skipped = 0, extra = 0;
    if (from > end) { out.push({ habitId: h.id, expected, achieved, skipped, extra, rate: null }); continue; }
    if (isFlexible(h)) {
      for (let ws = weekStart(from); ws <= end; ws = addDays(ws, 7)) {
        const we = addDays(ws, 6);
        const inProgress = we >= today;
        if (we > to && !inProgress) continue;                 // week not ending inside range
        if (we < from) continue;
        if (inProgress && !opts.includeCurrentWeek) continue;
        const exp = weeklyExpected(h, hp, logs, ws);
        const done = weeklyDone(h, logs, ws, end);
        expected += exp;
        achieved += Math.min(done, exp);
        extra += Math.max(0, done - exp);
        skipped += eachDay(ws, we).filter((d) => statusOn(logs, h.id, d) === "skipped").length;
      }
    } else {
      for (const d of eachDay(from, end)) {
        const st = statusOn(logs, h.id, d);
        if (isFixedDue(h, hp, d)) {
          if (st === "skipped") skipped++;
          else {
            // Today's pending item is not a miss yet: only count it once completed.
            if (d === today && st !== "done") continue;
            expected++;
            if (st === "done") achieved++;
          }
        } else if (st === "done") extra++;
      }
    }
    out.push({ habitId: h.id, expected, achieved, skipped, extra, rate: expected ? achieved / expected : null });
  }
  return out;
}

export function aggregate(stats: HabitRangeStat[]) {
  const expected = stats.reduce((a, s) => a + s.expected, 0);
  const achieved = stats.reduce((a, s) => a + s.achieved, 0);
  return { expected, achieved, rate: expected ? achieved / expected : null };
}

/** Day-by-day completion of fixed-schedule habits. `rate` is null on days with nothing scheduled. */
export function dailySeries(habits: HabitLike[], pauses: Pause[], logs: LogIndex, from: ISODate, to: ISODate, today: ISODate) {
  const end = to < today ? to : today;
  return eachDay(from, end).map((d) => {
    let scheduled = 0, done = 0, skipped = 0, flexDone = 0;
    for (const h of habits) {
      const st = statusOn(logs, h.id, d);
      if (isFlexible(h)) { if (st === "done") flexDone++; continue; }
      if (!isFixedDue(h, pausesFor(pauses, h.id), d)) continue;
      if (st === "skipped") { skipped++; continue; }
      if (d === today && st !== "done") { scheduled++; continue; }
      scheduled++;
      if (st === "done") done++;
    }
    return { date: d, scheduled, done, skipped, flexDone, rate: scheduled ? done / scheduled : null };
  });
}

// ---------------------------------------------------------------- Streaks

/**
 * Current & best streak. Fixed habits: consecutive due days completed (skips and non-due days are
 * neutral; today's pending item does not break the streak). Flexible habits: consecutive weeks meeting target.
 */
export function streaks(h: HabitLike, pauses: Pause[], logs: LogIndex, today: ISODate, lookbackDays = 730) {
  const hp = pausesFor(pauses, h.id);
  const startFloor = addDays(today, -lookbackDays);
  const from = h.start_date > startFloor ? h.start_date : startFloor;
  let best = 0, run = 0, current = 0;
  if (isFlexible(h)) {
    const weeks: ISODate[] = [];
    for (let ws = weekStart(from); ws <= today; ws = addDays(ws, 7)) weeks.push(ws);
    for (const ws of weeks) {
      const exp = weeklyExpected(h, hp, logs, ws);
      const done = weeklyDone(h, logs, ws, today);
      const inProgress = addDays(ws, 6) >= today;
      if (exp === 0) continue;                     // fully paused / fully skipped week: neutral
      if (done >= exp) run++;
      else if (!inProgress) run = 0;
      best = Math.max(best, run);
    }
    current = run;
    return { current, best, unit: "weeks" as const };
  }
  for (const d of eachDay(from, today)) {
    if (!isFixedDue(h, hp, d)) continue;
    const st = statusOn(logs, h.id, d);
    if (st === "skipped") continue;
    if (st === "done") run++;
    else if (d !== today) run = 0;
    best = Math.max(best, run);
  }
  current = run;
  return { current, best, unit: "days" as const };
}

/** Number of consecutive most-recent due days missed (excluding today). Used for "comeback" support. */
export function recentMisses(h: HabitLike, pauses: Pause[], logs: LogIndex, today: ISODate): number {
  if (isFlexible(h)) return 0;
  const hp = pausesFor(pauses, h.id);
  let misses = 0;
  for (let d = addDays(today, -1), i = 0; d >= h.start_date && i < 60; d = addDays(d, -1), i++) {
    if (!isFixedDue(h, hp, d)) continue;
    const st = statusOn(logs, h.id, d);
    if (st === "skipped") continue;
    if (st === "done") break;
    misses++;
  }
  return misses;
}
