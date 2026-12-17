import { describe, it, expect } from "vitest";
import { aggregate, dailySeries, indexLogs, rangeStats, recentMisses, streaks, todayPlan, type HabitLike, type Pause } from "../server/lib/schedule.js";
import { addDays, todayIn, weekStart } from "../server/lib/dates.js";

const H = (id: string, over: Partial<HabitLike> = {}): HabitLike => ({
  id, schedule_type: "daily", days_of_week: [], weekly_target: null, start_date: "2026-11-02", status: "active", ...over,
});
const L = (...rows: [string, string, "done" | "skipped"][]) => indexLogs(rows.map(([habit_id, log_date, status]) => ({ habit_id, log_date, status })));
// 2026-11-02 is a Monday.
const MON = "2026-11-02";

describe("dates", () => {
  it("computes local 'today' per time zone", () => {
    const now = new Date("2026-12-16T23:30:00Z");
    expect(todayIn("UTC", now)).toBe("2026-12-16");
    expect(todayIn("Africa/Lagos", now)).toBe("2026-12-17");      // UTC+1
    expect(todayIn("America/Los_Angeles", now)).toBe("2026-12-16");
    expect(todayIn("Pacific/Kiritimati", now)).toBe("2026-12-17"); // UTC+14
  });
  it("weeks start on Monday", () => {
    expect(weekStart("2026-11-08")).toBe(MON); // Sunday
    expect(weekStart(MON)).toBe(MON);
  });
});

describe("fixed schedules", () => {
  it("daily: counts each due day, excludes today's pending item and skips", () => {
    const h = H("a");
    const logs = L(["a", MON, "done"], ["a", "2026-11-03", "skipped"], ["a", "2026-11-05", "done"]);
    const today = "2026-11-06"; // Friday, pending
    const [s] = rangeStats([h], [], logs, MON, addDays(MON, 6), today);
    // due Mon..Thu = 4, minus skipped Tue = 3 expected; done Mon,Thu = 2. Friday pending not counted.
    expect(s).toMatchObject({ expected: 3, achieved: 2, skipped: 1, extra: 0 });
  });

  it("specific days: completions on non-due days are 'extra' and never push rate above 100%", () => {
    const h = H("b", { schedule_type: "days", days_of_week: [1, 3, 5] });
    const logs = L(["b", MON, "done"], ["b", "2026-11-03", "done"], ["b", "2026-11-04", "done"], ["b", "2026-11-06", "done"]);
    const [s] = rangeStats([h], [], logs, MON, addDays(MON, 6), "2026-11-09");
    expect(s).toMatchObject({ expected: 3, achieved: 3, extra: 1, rate: 1 });
  });

  it("never counts the future", () => {
    const [s] = rangeStats([H("a")], [], L(), MON, "2026-11-30", "2026-11-04");
    expect(s.expected).toBe(2); // Mon, Tue missed; Wed = today pending
  });

  it("paused days are not scheduled", () => {
    const pauses: Pause[] = [{ habit_id: "a", start_date: "2026-11-03", end_date: "2026-11-05" }]; // paused Tue, Wed
    const [s] = rangeStats([H("a")], pauses, L(), MON, addDays(MON, 6), "2026-11-09");
    expect(s.expected).toBe(5);
  });

  it("days before start date are not scheduled", () => {
    const [s] = rangeStats([H("a", { start_date: "2026-11-05" })], [], L(), MON, addDays(MON, 6), "2026-11-09");
    expect(s.expected).toBe(4);
  });
});

describe("flexible weekly habits", () => {
  const h = H("w", { schedule_type: "weekly", weekly_target: 3 });
  it("measures per week, caps at target, reports extra", () => {
    const logs = L(["w", MON, "done"], ["w", "2026-11-03", "done"], ["w", "2026-11-04", "done"], ["w", "2026-11-05", "done"]);
    const [s] = rangeStats([h], [], logs, MON, addDays(MON, 6), "2026-11-10");
    expect(s).toMatchObject({ expected: 3, achieved: 3, extra: 1, rate: 1 });
  });
  it("excludes the in-progress week from period rates unless asked", () => {
    const logs = L(["w", MON, "done"]);
    expect(rangeStats([h], [], logs, MON, addDays(MON, 6), "2026-11-04")[0].expected).toBe(0);
    expect(rangeStats([h], [], logs, MON, addDays(MON, 6), "2026-11-04", { includeCurrentWeek: true })[0]).toMatchObject({ expected: 3, achieved: 1 });
  });
  it("prorates target in a partial first week", () => {
    const late = H("w", { schedule_type: "weekly", weekly_target: 3, start_date: "2026-11-06" }); // Fri: 3 active days
    const [s] = rangeStats([late], [], L(), MON, addDays(MON, 6), "2026-11-10");
    expect(s.expected).toBe(2); // ceil(3*3/7)
  });
  it("today plan hides it once the week's target is met before today", () => {
    const logs = L(["w", MON, "done"], ["w", "2026-11-03", "done"], ["w", "2026-11-04", "done"]);
    const p = todayPlan([h], [], logs, "2026-11-05");
    expect(p.items).toHaveLength(0);
    expect(p.metThisWeek).toHaveLength(1);
    expect(p.percent).toBeNull();
  });
});

describe("today plan & daily series", () => {
  it("percent = done / (due - skipped)", () => {
    const hs = [H("a"), H("b"), H("c"), H("d", { schedule_type: "days", days_of_week: [2] })];
    const logs = L(["a", MON, "done"], ["b", MON, "skipped"]);
    const p = todayPlan(hs, [], logs, MON);
    expect(p).toMatchObject({ total: 2, done: 1, skipped: 1, percent: 50 });
  });
  it("paused habits never appear", () => {
    expect(todayPlan([H("a", { status: "paused" })], [], L(), MON).items).toHaveLength(0);
  });
  it("daily series has null rate on days with nothing due", () => {
    const s = dailySeries([H("d", { schedule_type: "days", days_of_week: [1] })], [], L(["d", MON, "done"]), MON, addDays(MON, 2), "2026-11-10");
    expect(s.map((x) => x.rate)).toEqual([1, null, null]);
  });
});

describe("streaks & recovery", () => {
  it("current streak survives a pending today and skips; best is remembered after a miss", () => {
    const h = H("a");
    const logs = L(["a", MON, "done"], ["a", "2026-11-03", "done"], ["a", "2026-11-04", "done"], // 3
      /* Thu missed */ ["a", "2026-11-06", "done"], ["a", "2026-11-07", "skipped"], ["a", "2026-11-08", "done"]);
    const s = streaks(h, [], logs, "2026-11-09"); // Monday, pending
    expect(s).toMatchObject({ current: 2, best: 3, unit: "days" });
  });
  it("weekly streak counts consecutive weeks meeting target", () => {
    const h = H("w", { schedule_type: "weekly", weekly_target: 2 });
    const logs = L(["w", MON, "done"], ["w", "2026-11-04", "done"], ["w", "2026-11-10", "done"], ["w", "2026-11-12", "done"], ["w", "2026-11-16", "done"]);
    expect(streaks(h, [], logs, "2026-11-17")).toMatchObject({ current: 2, best: 2, unit: "weeks" }); // current week in progress doesn't break
  });
  it("recentMisses counts consecutive missed due days before today", () => {
    const logs = L(["a", MON, "done"]);
    expect(recentMisses(H("a"), [], logs, "2026-11-05")).toBe(2); // Tue, Wed
  });
  it("aggregate rate is null when nothing expected", () => {
    expect(aggregate([]).rate).toBeNull();
  });
});
