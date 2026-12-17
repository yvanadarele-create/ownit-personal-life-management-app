import type { Request, Response, NextFunction } from "express";
import { hash, verify } from "@node-rs/argon2";
import { pool } from "../db/pool.js";
import { config } from "../config.js";
import { randomToken, sha256 } from "./crypto.js";
import { HttpError, forbidden } from "./errors.js";

export const SESSION_COOKIE = config.isProd ? "__Host-ownit_session" : "ownit_session";

export interface AuthUser {
  id: string; email: string; display_name: string; timezone: string; role: "user" | "admin";
  preferences: Record<string, unknown>; onboarding_completed_at: string | null; main_goals: string | null; created_at: string;
}
declare global {
  namespace Express { interface Request { user?: AuthUser; sessionTokenHash?: string } }
}

// OWASP-recommended argon2id parameters
export const hashPassword = (pw: string) => hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
export const verifyPassword = (h: string, pw: string) => verify(h, pw).catch(() => false);
// Constant-ish work when the email does not exist, to avoid user enumeration by timing.
let dummyHash: Promise<string> | null = null;
export const burnPasswordCheck = async (pw: string) => { dummyHash ??= hashPassword("not-a-real-password"); await verifyPassword(await dummyHash, pw); };

export async function createSession(res: Response, userId: string) {
  const token = randomToken();
  const expires = new Date(Date.now() + config.sessionDays * 86400_000);
  await pool.query(`INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1,$2,$3)`, [sha256(token), userId, expires]);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, secure: config.isProd, sameSite: "lax", path: "/", expires,
  });
}

export async function destroySession(req: Request, res: Response) {
  if (req.sessionTokenHash) await pool.query(`DELETE FROM sessions WHERE token_hash=$1`, [req.sessionTokenHash]);
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

/** Loads the user from the session cookie, if any. Never throws for anonymous requests. */
export async function loadUser(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token !== "string" || token.length < 20) return next();
  const th = sha256(token);
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.display_name, u.timezone, u.role, u.preferences, u.onboarding_completed_at, u.main_goals, u.created_at,
            s.last_seen_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash=$1 AND s.expires_at > now()`, [th]);
  if (rows[0]) {
    const { last_seen_at, ...user } = rows[0];
    req.user = user;
    req.sessionTokenHash = th;
    // Touch at most every 10 minutes to keep writes low; drives DAU/MAU.
    if (Date.now() - new Date(last_seen_at).getTime() > 600_000) {
      await pool.query(`UPDATE sessions SET last_seen_at=now() WHERE token_hash=$1`, [th]);
      await pool.query(`UPDATE users SET last_active_at=now() WHERE id=$1`, [user.id]);
    }
  }
  next();
}

export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, "Please sign in", "unauthenticated"));
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, "Please sign in", "unauthenticated"));
  if (req.user.role !== "admin") return next(forbidden());
  next();
}

/**
 * CSRF defence for cookie auth: state-changing requests must come from our own origin
 * (Origin/Referer check) and carry the custom X-Requested-With header that cross-site forms cannot set.
 */
/**
 * The site's own origin as the browser sees it. A deployment can answer on several
 * hostnames (e.g. Vercel aliases); a request whose Origin equals the host it was sent to
 * is same-origin, which a cross-site page cannot fake.
 */
export function requestOrigin(req: Request): string {
  const host = req.get("host");
  if (!host || !/^[A-Za-z0-9.-]+(:\d+)?$/.test(host)) return config.appUrl;
  return `${config.isProd ? "https" : req.protocol}://${host}`;
}

/** Base URL for links back to OWNIT (payment returns): the origin the user is on, else APP_URL. */
export function siteUrl(req: Request): string {
  const origin = req.get("origin");
  return origin && origin === requestOrigin(req) ? origin : config.appUrl;
}

export function csrfGuard(req: Request, _res: Response, next: NextFunction) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.path.startsWith("/billing/webhooks/")) return next(); // signature-verified instead
  if (req.get("x-requested-with") !== "ownit") return next(forbidden("Missing CSRF header"));
  const origin = req.get("origin");
  if (origin && origin !== config.appUrl && origin !== requestOrigin(req) && !(!config.isProd && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)))
    return next(forbidden("Cross-origin request blocked"));
  next();
}
