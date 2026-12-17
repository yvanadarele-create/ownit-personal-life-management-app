import crypto from "node:crypto";
import { Router, type Request } from "express";
import { config } from "../config.js";
import { HttpError } from "../lib/errors.js";
import { housekeeping, runReminderTick } from "../lib/reminders.js";

/**
 * Scheduled jobs for serverless hosting, where no in-process timer runs.
 * Called by Vercel Cron and/or the GitHub Actions workflow with "Authorization: Bearer <CRON_SECRET>".
 * Disabled (404) when CRON_SECRET is not set.
 */
export const cronRouter = Router();

function authorized(req: Request) {
  if (!config.cronSecret) return false;
  const given = Buffer.from(req.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${config.cronSecret}`);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

cronRouter.use((req, _res, next) => {
  if (!config.cronSecret) return next(new HttpError(404, "Not found", "not_found"));
  if (!authorized(req)) return next(new HttpError(401, "Unauthorized", "unauthorized"));
  next();
});

cronRouter.get("/reminders", async (_req, res) => {
  res.json(await runReminderTick());
});

cronRouter.get("/daily", async (_req, res) => {
  await housekeeping();
  res.json({ ok: true, reminders: await runReminderTick() });
});
