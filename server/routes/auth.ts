import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool, tx } from "../db/pool.js";
import { config } from "../config.js";
import { parse, zTimezone } from "../lib/validate.js";
import { burnPasswordCheck, createSession, destroySession, hashPassword, requireUser, verifyPassword } from "../lib/auth.js";
import { HttpError } from "../lib/errors.js";
import { track } from "../lib/track.js";
import { DEFAULT_CATEGORIES } from "../lib/defaults.js";

export const authRouter = Router();

// Brute-force protection (per instance; use a shared store such as Redis when running >1 instance).
const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: config.isTest ? 1000 : 20, standardHeaders: true, legacyHeaders: false,
  message: { error: "Too many attempts. Please wait a few minutes and try again.", code: "rate_limited" } });

const zPassword = z.string().min(10, "must be at least 10 characters").max(200);

authRouter.post("/register", authLimiter, async (req, res) => {
  const body = parse(z.object({
    email: z.string().trim().toLowerCase().email().max(254),
    password: zPassword,
    displayName: z.string().trim().min(1).max(60),
    timezone: zTimezone.default("UTC"),
  }), req.body);
  const exists = await pool.query(`SELECT 1 FROM users WHERE lower(email)=$1`, [body.email]);
  if (exists.rowCount) throw new HttpError(409, "An account with this email already exists. Try signing in.", "email_taken");
  const pwHash = await hashPassword(body.password);
  const role = config.adminEmails.includes(body.email) ? "admin" : "user";
  const user = await tx(async (c) => {
    const { rows } = await c.query(
      `INSERT INTO users(email, password_hash, display_name, timezone, role) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [body.email, pwHash, body.displayName, body.timezone, role]);
    const id = rows[0].id;
    for (const [i, cat] of DEFAULT_CATEGORIES.entries())
      await c.query(`INSERT INTO categories(user_id,name,color,icon,position) VALUES ($1,$2,$3,$4,$5)`, [id, cat.name, cat.color, cat.icon, i]);
    return { id };
  });
  await createSession(res, user.id);
  track(user.id, "signup");
  res.status(201).json({ ok: true });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const body = parse(z.object({ email: z.string().trim().toLowerCase().max(254), password: z.string().max(200) }), req.body);
  const { rows } = await pool.query(`SELECT id, password_hash FROM users WHERE lower(email)=$1`, [body.email]);
  const ok = rows[0] ? await verifyPassword(rows[0].password_hash, body.password) : (await burnPasswordCheck(body.password), false);
  if (!ok) throw new HttpError(401, "Email or password is incorrect.", "invalid_credentials");
  // Accounts listed in ADMIN_EMAILS become admins on sign-in too, not only at sign-up.
  if (config.adminEmails.includes(body.email))
    await pool.query(`UPDATE users SET role='admin' WHERE id=$1 AND role<>'admin'`, [rows[0].id]);
  await createSession(res, rows[0].id);
  track(rows[0].id, "login");
  res.json({ ok: true });
});

authRouter.post("/logout", async (req, res) => {
  await destroySession(req, res);
  res.json({ ok: true });
});

authRouter.post("/logout-all", requireUser, async (req, res) => {
  await pool.query(`DELETE FROM sessions WHERE user_id=$1`, [req.user!.id]);
  await destroySession(req, res);
  res.json({ ok: true });
});

authRouter.post("/change-password", requireUser, authLimiter, async (req, res) => {
  const body = parse(z.object({ currentPassword: z.string().max(200), newPassword: zPassword }), req.body);
  const { rows } = await pool.query(`SELECT password_hash FROM users WHERE id=$1`, [req.user!.id]);
  if (!(await verifyPassword(rows[0].password_hash, body.currentPassword)))
    throw new HttpError(400, "Current password is incorrect.", "invalid_credentials");
  await pool.query(`UPDATE users SET password_hash=$2 WHERE id=$1`, [req.user!.id, await hashPassword(body.newPassword)]);
  // Invalidate every other session.
  await pool.query(`DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2`, [req.user!.id, req.sessionTokenHash]);
  res.json({ ok: true });
});
