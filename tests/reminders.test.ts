import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { resetDb, signup, type Client } from "./helpers.js";
import { pool } from "../server/db/pool.js";
import { dueReminders } from "../server/lib/reminders.js";
import { todayIn } from "../server/lib/dates.js";

let c: Client; let habitId: string;
// Lagos is UTC+1 all year. 06:45Z = 07:45 local.
const at = (hhmmUtc: string) => { const d = todayIn("Africa/Lagos"); return new Date(`${d}T${hhmmUtc}:00Z`); };

beforeAll(async () => {
  await resetDb();
  c = await signup("rem@example.com", { timezone: "Africa/Lagos" });
  habitId = (await c.post("/api/habits", { name: "Pray", schedule: { scheduleType: "daily" }, reminderEnabled: true, reminderTime: "07:30" })).body.id;
  await c.post("/api/habits", { name: "No reminder", schedule: { scheduleType: "daily" } });
});
afterAll(() => pool.end());

describe("reminders", () => {
  it("fires in the user's local time zone, within the catch-up window only", async () => {
    expect(await dueReminders(at("06:00"))).toHaveLength(0);      // 07:00 local: too early
    const due = await dueReminders(at("06:45"));                 // 07:45 local
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ habitId, habitName: "Pray" });
    expect(await dueReminders(at("10:00"))).toHaveLength(0);      // 11:00 local: window passed
  });
  it("is never sent twice for the same day", async () => {
    await pool.query(`INSERT INTO reminder_deliveries(habit_id, local_date) VALUES ($1,$2)`, [habitId, todayIn("Africa/Lagos", at("06:45"))]);
    expect(await dueReminders(at("06:50"))).toHaveLength(0);
    await pool.query(`DELETE FROM reminder_deliveries`);
  });
  it("respects quiet hours and the global off switch", async () => {
    await c.patch("/api/me", { preferences: { quietHoursStart: "07:00", quietHoursEnd: "09:00" } });
    expect(await dueReminders(at("06:45"))).toHaveLength(0);
    await c.patch("/api/me", { preferences: { quietHoursStart: null, quietHoursEnd: null, remindersEnabled: false } });
    expect(await dueReminders(at("06:45"))).toHaveLength(0);
    await c.patch("/api/me", { preferences: { remindersEnabled: true } });
    expect(await dueReminders(at("06:45"))).toHaveLength(1);
  });
  it("does not remind about a habit already done", async () => {
    await c.put(`/api/habits/${habitId}/logs/${todayIn("Africa/Lagos")}`, { status: "done" });
    expect(await dueReminders(at("06:45"))).toHaveLength(0);
  });
});
