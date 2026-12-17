import request from "supertest";
import { createApp } from "../server/app.js";
import { pool } from "../server/db/pool.js";
import { migrate } from "../server/db/migrate.js";

export const app = createApp();

export async function resetDb() {
  await migrate(false);
  const { rows } = await pool.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations'`);
  await pool.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(", ")} CASCADE`);
}

/** A logged-in test client (cookie jar via supertest agent). */
export async function signup(email: string, opts: { timezone?: string; password?: string } = {}) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/register").set("X-Requested-With", "ownit")
    .send({ email, password: opts.password ?? "correct horse battery", displayName: email.split("@")[0], timezone: opts.timezone ?? "UTC" });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  const h = { "X-Requested-With": "ownit" };
  return {
    agent,
    get: (url: string) => agent.get(url),
    post: (url: string, body?: object) => agent.post(url).set(h).send(body ?? {}),
    put: (url: string, body?: object) => agent.put(url).set(h).send(body ?? {}),
    patch: (url: string, body?: object) => agent.patch(url).set(h).send(body ?? {}),
    del: (url: string, body?: object) => agent.delete(url).set(h).send(body ?? {}),
  };
}
export type Client = Awaited<ReturnType<typeof signup>>;

export const userId = async (email: string) => (await pool.query(`SELECT id FROM users WHERE email=$1`, [email])).rows[0].id as string;

export async function makePremium(email: string, status = "active", periodEndOffsetDays = 30) {
  await pool.query(
    `INSERT INTO subscriptions(user_id, provider, plan_code, status, current_period_end, provider_subscription_id)
     VALUES ($1,'stripe','premium_monthly',$2, now() + ($3 || ' days')::interval, 'sub_test_' || gen_random_uuid()::text)
     ON CONFLICT (user_id) DO UPDATE SET status=EXCLUDED.status, current_period_end=EXCLUDED.current_period_end`,
    [await userId(email), status, String(periodEndOffsetDays)]);
}
