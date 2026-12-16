import { Router } from "express";
import { pool } from "../db/pool.js";
import { requireAdmin } from "../lib/auth.js";
import { availableProviders } from "../billing/service.js";
import { pricing } from "../pricing.js";

/**
 * Founder dashboard. Aggregates ONLY: counts, rates and revenue. Never returns journal content,
 * habit names, goals, reflections or per-user personal records.
 */
export const adminRouter = Router();
adminRouter.use(requireAdmin);

const PREMIUM_SQL = `(status='trialing' AND COALESCE(trial_ends_at,current_period_end) > now())
   OR (status='active' AND current_period_end > now())
   OR (status='past_due' AND current_period_end + interval '3 days' > now())`;

adminRouter.get("/metrics", async (_req, res) => {
  const one = async (sql: string) => (await pool.query(sql)).rows[0];
  const all = async (sql: string) => (await pool.query(sql)).rows;
  const users = await one(`SELECT count(*)::int total,
      count(*) FILTER (WHERE created_at > now()-interval '7 days')::int new7,
      count(*) FILTER (WHERE created_at > now()-interval '30 days')::int new30,
      count(*) FILTER (WHERE onboarding_completed_at IS NOT NULL)::int onboarded,
      count(*) FILTER (WHERE last_active_at > now()-interval '1 day')::int dau,
      count(*) FILTER (WHERE last_active_at > now()-interval '7 days')::int wau,
      count(*) FILTER (WHERE last_active_at > now()-interval '30 days')::int mau FROM users`);
  const subs = await one(`SELECT
      count(*) FILTER (WHERE ${PREMIUM_SQL})::int premium,
      count(*) FILTER (WHERE status='trialing' AND trial_ends_at > now())::int in_trial,
      count(*) FILTER (WHERE had_trial)::int trials_started,
      count(*) FILTER (WHERE converted_from_trial_at IS NOT NULL)::int trials_converted,
      count(*) FILTER (WHERE canceled_at > now()-interval '30 days')::int cancellations30,
      count(*) FILTER (WHERE cancel_at_period_end AND status IN ('active','trialing'))::int pending_cancellations,
      count(*) FILTER (WHERE status='past_due')::int past_due,
      COALESCE(sum(CASE WHEN status IN ('active','past_due') AND current_period_end > now() THEN
        CASE WHEN plan_code='premium_annual' THEN amount_minor/12.0 ELSE amount_minor END END),0)::int mrr_minor
    FROM subscriptions`);
  const revenue = await all(`SELECT currency, provider,
      COALESCE(sum(amount_minor) FILTER (WHERE received_at > now()-interval '30 days'),0)::int last30_minor,
      COALESCE(sum(amount_minor),0)::int all_time_minor, count(*) FILTER (WHERE amount_minor IS NOT NULL)::int payments
    FROM billing_events WHERE amount_minor IS NOT NULL GROUP BY currency, provider`);
  const paymentFailures30 = (await one(`SELECT count(*)::int n FROM billing_events WHERE type IN ('invoice.payment_failed') AND received_at > now()-interval '30 days'`)).n;
  // Retention: share of a signup cohort that was active again in a later window.
  const retention = await one(`SELECT
      count(*) FILTER (WHERE created_at BETWEEN now()-interval '14 days' AND now()-interval '7 days')::int w1_cohort,
      count(*) FILTER (WHERE created_at BETWEEN now()-interval '14 days' AND now()-interval '7 days'
        AND EXISTS (SELECT 1 FROM activity_events e WHERE e.user_id=users.id AND e.created_at >= users.created_at + interval '7 days'))::int w1_retained,
      count(*) FILTER (WHERE created_at BETWEEN now()-interval '60 days' AND now()-interval '30 days')::int d30_cohort,
      count(*) FILTER (WHERE created_at BETWEEN now()-interval '60 days' AND now()-interval '30 days'
        AND EXISTS (SELECT 1 FROM activity_events e WHERE e.user_id=users.id AND e.created_at >= users.created_at + interval '30 days'))::int d30_retained
    FROM users`);
  const usage = await all(`SELECT event, count(*)::int n, count(DISTINCT user_id)::int users FROM activity_events
      WHERE created_at > now()-interval '30 days' GROUP BY event ORDER BY n DESC`);
  const dailyActive = await all(`SELECT to_char(date_trunc('day', created_at),'YYYY-MM-DD') AS day, count(DISTINCT user_id)::int users
      FROM activity_events WHERE created_at > now()-interval '30 days' GROUP BY 1 ORDER BY 1`);
  const errors = await one(`SELECT count(*) FILTER (WHERE created_at > now()-interval '1 day')::int last24h,
      count(*) FILTER (WHERE created_at > now()-interval '7 days')::int last7d FROM error_events`);
  const recentErrors = await all(`SELECT route, status, message, created_at FROM error_events ORDER BY created_at DESC LIMIT 25`);
  res.json({
    generatedAt: new Date().toISOString(),
    users, subscriptions: { ...subs, free: users.total - subs.premium, currency: pricing.currency },
    revenue, paymentFailures30, retention, usage, dailyActive, errors, recentErrors,
    config: { providers: availableProviders(), pricing },
  });
});
