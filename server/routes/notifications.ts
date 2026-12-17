import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { requireUser } from "../lib/auth.js";
import { parse } from "../lib/validate.js";
import { config } from "../config.js";
import { pushConfigured } from "../lib/reminders.js";
import { HttpError } from "../lib/errors.js";

export const notificationsRouter = Router();
notificationsRouter.use(requireUser);

notificationsRouter.get("/config", async (req, res) => {
  const n = (await pool.query(`SELECT count(*)::int n FROM push_subscriptions WHERE user_id=$1`, [req.user!.id])).rows[0].n;
  res.json({ pushAvailable: pushConfigured(), vapidPublicKey: pushConfigured() ? config.vapid.publicKey : null, devices: n });
});

notificationsRouter.post("/subscriptions", async (req, res) => {
  if (!pushConfigured()) throw new HttpError(503, "Push notifications are not configured on this server yet.", "not_configured");
  const b = parse(z.object({ endpoint: z.string().url().max(1000).startsWith("https://"), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }), req.body);
  await pool.query(
    `INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth) VALUES ($1,$2,$3,$4)
     ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth`,
    [req.user!.id, b.endpoint, b.keys.p256dh, b.keys.auth]);
  res.status(201).json({ ok: true });
});

notificationsRouter.delete("/subscriptions", async (req, res) => {
  await pool.query(`DELETE FROM push_subscriptions WHERE user_id=$1`, [req.user!.id]);
  res.json({ ok: true });
});
