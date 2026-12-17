import { pool, type Queryable } from "../db/pool.js";
import { pricing } from "../pricing.js";
import { paymentRequired } from "./errors.js";

const PAST_DUE_GRACE_MS = 3 * 86400_000;

export interface Entitlement {
  plan: "free" | "premium";
  status: string | null;          // provider subscription status
  provider: string | null;
  planCode: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  limits: { maxActiveHabits: number | null; maxActiveGoals: number | null; historyDays: number | null };
}

/**
 * Server-side source of truth for Premium. Derived only from subscription rows written by
 * signature-verified provider webhooks or server-to-server verification — never from the client.
 */
export function entitlementFrom(sub: any | undefined, now = new Date()): Entitlement {
  let premium = false;
  if (sub) {
    const periodEnd = sub.current_period_end ? new Date(sub.current_period_end).getTime() : 0;
    const trialEnd = sub.trial_ends_at ? new Date(sub.trial_ends_at).getTime() : 0;
    const t = now.getTime();
    if (sub.status === "trialing") premium = trialEnd > t || periodEnd > t;
    else if (sub.status === "active") premium = periodEnd > t;
    else if (sub.status === "past_due") premium = periodEnd + PAST_DUE_GRACE_MS > t;
  }
  return {
    plan: premium ? "premium" : "free",
    status: sub?.status ?? null,
    provider: sub?.provider ?? null,
    planCode: sub?.plan_code ?? null,
    trialEndsAt: sub?.trial_ends_at ?? null,
    currentPeriodEnd: sub?.current_period_end ?? null,
    cancelAtPeriodEnd: !!sub?.cancel_at_period_end,
    limits: premium
      ? { maxActiveHabits: null, maxActiveGoals: null, historyDays: null }
      : { ...pricing.free },
  };
}

export async function getEntitlement(userId: string, db: Queryable = pool): Promise<Entitlement> {
  const { rows } = await db.query(`SELECT * FROM subscriptions WHERE user_id=$1`, [userId]);
  return entitlementFrom(rows[0]);
}

export async function assertCanAddActiveHabit(userId: string, db: Queryable = pool) {
  const ent = await getEntitlement(userId, db);
  if (ent.limits.maxActiveHabits === null) return;
  const { rows } = await db.query(`SELECT count(*)::int n FROM habits WHERE user_id=$1 AND status='active'`, [userId]);
  if (rows[0].n >= ent.limits.maxActiveHabits)
    throw paymentRequired(`The free plan includes up to ${ent.limits.maxActiveHabits} active habits. Pause one, or upgrade to Premium for unlimited habits.`, "habit_limit");
}

export async function assertCanAddActiveGoal(userId: string, db: Queryable = pool) {
  const ent = await getEntitlement(userId, db);
  if (ent.limits.maxActiveGoals === null) return;
  const { rows } = await db.query(`SELECT count(*)::int n FROM goals WHERE user_id=$1 AND status='active'`, [userId]);
  if (rows[0].n >= ent.limits.maxActiveGoals)
    throw paymentRequired(`The free plan includes up to ${ent.limits.maxActiveGoals} active goals. Upgrade to Premium for unlimited goals.`, "goal_limit");
}

export async function assertPremium(userId: string, feature: string) {
  const ent = await getEntitlement(userId);
  if (ent.plan !== "premium") throw paymentRequired(`${feature} is part of OWNIT Premium.`);
}
