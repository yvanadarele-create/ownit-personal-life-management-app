import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { config } from "../config.js";
import { requireUser } from "../lib/auth.js";
import { parse, zDate } from "../lib/validate.js";
import { HttpError, paymentRequired } from "../lib/errors.js";
import { todayIn, weekStart } from "../lib/dates.js";
import { getEntitlement } from "../lib/entitlements.js";
import { aiAvailable, coachHistory, coachReply, coachUsage, dailyNote, weeklyReview } from "../lib/ai.js";
import { track } from "../lib/track.js";

export const aiRouter = Router();
aiRouter.use(requireUser);

// Each AI call costs money: cap bursts per user on top of the plan quotas.
const aiLimiter = rateLimit({
  windowMs: 60_000, limit: config.isTest ? 1000 : 8, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => req.user!.id,
  message: { error: "Slow down a little — try again in a minute.", code: "rate_limited" },
});

const consented = (req: any) => req.user!.preferences?.aiEnabled === true;
function requireConsent(req: any) {
  if (!consented(req)) throw new HttpError(403, "Turn on the AI coach first. It needs your OK to read your habits.", "ai_consent_required");
}
async function requirePremium(userId: string, feature: string) {
  if ((await getEntitlement(userId)).plan !== "premium") throw paymentRequired(`${feature} is part of OWNIT Premium.`);
}

aiRouter.get("/status", async (req, res) => {
  res.json({ available: aiAvailable(), enabled: consented(req), usage: await coachUsage(req.user!.id) });
});

/** Opt in or out. Opting out also deletes the coach conversation and AI notes. */
aiRouter.post("/consent", async (req, res) => {
  const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
  const u = req.user!;
  await pool.query(`UPDATE users SET preferences = preferences || $2::jsonb WHERE id=$1`, [u.id, JSON.stringify({ aiEnabled: enabled })]);
  if (!enabled) {
    await pool.query(`DELETE FROM coach_messages WHERE user_id=$1`, [u.id]);
    await pool.query(`DELETE FROM ai_notes WHERE user_id=$1`, [u.id]);
  }
  track(u.id, enabled ? "ai_enabled" : "ai_disabled");
  res.json({ ok: true });
});

aiRouter.get("/coach", async (req, res) => {
  const u = req.user!;
  res.json({ messages: consented(req) ? await coachHistory(u.id) : [], usage: await coachUsage(u.id), available: aiAvailable(), enabled: consented(req) });
});

aiRouter.post("/coach", aiLimiter, async (req, res) => {
  requireConsent(req);
  const { message } = parse(z.object({ message: z.string().trim().min(1).max(2000) }), req.body);
  const out = await coachReply(req.user!, message);
  track(req.user!.id, "ai_coach_message");
  res.json(out);
});

aiRouter.delete("/coach", async (req, res) => {
  await pool.query(`DELETE FROM coach_messages WHERE user_id=$1`, [req.user!.id]);
  res.json({ ok: true });
});

aiRouter.get("/daily", aiLimiter, async (req, res) => {
  requireConsent(req);
  await requirePremium(req.user!.id, "Your daily AI note");
  res.json(await dailyNote(req.user!));
});

aiRouter.post("/weekly-review", aiLimiter, async (req, res) => {
  requireConsent(req);
  const u = req.user!;
  await requirePremium(u.id, "The AI weekly review");
  const b = parse(z.object({ weekStart: zDate, refresh: z.boolean().optional() }), req.body);
  if (weekStart(b.weekStart) !== b.weekStart) throw new HttpError(400, "weekStart must be a Monday", "validation_error");
  if (b.weekStart > todayIn(u.timezone)) throw new HttpError(400, "That week hasn't started yet.", "future_date");
  track(u.id, "ai_weekly_review");
  res.json(await weeklyReview(u, b.weekStart, b.refresh));
});
