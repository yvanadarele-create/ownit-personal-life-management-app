import { describe, it, expect, beforeAll, afterAll } from "vitest";

process.env.CRON_SECRET = "test-cron-secret-value";

const { app, resetDb } = await import("./helpers.js");
const { pool } = await import("../server/db/pool.js");
const request = (await import("supertest")).default;

beforeAll(resetDb);
afterAll(() => pool.end());

describe("cron endpoints", () => {
  it("rejects requests without the secret", async () => {
    expect((await request(app).get("/api/cron/reminders")).status).toBe(401);
    expect((await request(app).get("/api/cron/daily").set("Authorization", "Bearer wrong")).status).toBe(401);
  });
  it("runs the reminder tick and housekeeping with the secret", async () => {
    await pool.query(`INSERT INTO users(email, password_hash, display_name) VALUES ('c@x.io','x','c')`);
    const u = (await pool.query(`SELECT id FROM users WHERE email='c@x.io'`)).rows[0];
    await pool.query(`INSERT INTO sessions(user_id, token_hash, expires_at) VALUES ($1, 'h1', now() - interval '1 day')`, [u.id]);
    const auth = { Authorization: "Bearer test-cron-secret-value" };
    const r = await request(app).get("/api/cron/reminders").set(auth);
    expect(r.status).toBe(200);
    expect(r.body.sent ?? 0).toBe(0);
    const d = await request(app).get("/api/cron/daily").set(auth);
    expect(d.status).toBe(200);
    expect((await pool.query(`SELECT count(*)::int n FROM sessions`)).rows[0].n).toBe(0);
  });
});
