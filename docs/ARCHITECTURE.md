# Architecture

## Stack (what is actually built)

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node 22, TypeScript, ES modules | One language front to back; small ops footprint |
| API | Express 5 (async errors native), zod validation, helmet, express-rate-limit | Boring, well-understood, easy to hire for |
| Database | PostgreSQL (tested on 16), raw SQL via `pg`, SQL migration files | Relational data with real constraints; no ORM magic |
| Auth | Email + password (Argon2id), opaque session tokens in httpOnly cookies, SHA-256-hashed in DB | Revocable sessions, no JWT pitfalls |
| Frontend | React 19, React Router 7, Vite; hand-written CSS tokens; SVG/CSS charts | ~100 KB gzipped, no UI framework lock-in |
| Reminders | In-process 60-second scheduler + Web Push (VAPID) | No extra infrastructure; DB claim prevents double-sends across instances |
| Billing | Provider-agnostic subscription table; Stripe + Paystack adapters over REST | Supports international cards and African markets |
| Deploy | Single Docker image serving API + static app | One service + one database |

## Code map

```
server/
  index.ts            start: migrate → listen → scheduler
  app.ts              middleware chain, routers, error handler, static SPA
  config.ts           env parsing; production refuses to start without required secrets
  pricing.ts          prices, trial length, free limits — overridable via PRICING_JSON
  db/                 pool, migration runner, migrations/*.sql
  lib/schedule.ts     pure scheduling & statistics engine (unit-tested)
  lib/dates.ts        time-zone-aware calendar math (Luxon)
  lib/auth.ts         sessions, password hashing, CSRF guard, role guards
  lib/entitlements.ts Free vs Premium (server-side only)
  lib/crypto.ts       AES-256-GCM for journal & reflections
  lib/reminders.ts    due-reminder selection + push sending
  lib/data.ts         loaders, achievements, daily reflections
  billing/service.ts  Stripe & Paystack checkout, webhooks, cancel, restore
  routes/             auth, habits, progress (dashboard/stats/reviews), personal (me, onboarding,
                      categories, goals, journal, challenges, export, deletion), billing, notifications, admin
web/src/
  App.tsx             routes + responsive shell (bottom tabs on phones, rail on desktop)
  pages/              Landing, Auth, Onboarding, Today, Habits, Progress, Review, Goals, Journal, Settings, Admin, Privacy
```

## Database

All user-owned tables carry `user_id` (directly or through a parent with `ON DELETE CASCADE`), and every query filters on the session's user id. Deleting a user cascades to all their data.

| Table | Purpose / key columns |
|---|---|
| `users` | email (unique, case-insensitive), `password_hash` (argon2id), `display_name`, `timezone` (IANA), `role` (user/admin), `main_goals`, `preferences` jsonb (reminders, quiet hours, theme…), `onboarding_completed_at`, `last_active_at` |
| `sessions` | `token_hash` (SHA-256 of cookie token) PK, `user_id`, `expires_at`, `last_seen_at` |
| `categories` | user-defined life areas (7 defaults created at signup, fully editable); unique name per user |
| `habits` | name, description, `category_id`, `schedule_type` (`daily` / `days` / `weekly`), `days_of_week` smallint[] (1=Mon), `weekly_target` (1–7), `preferred_time`, `reminder_enabled`, `reminder_time`, `status` (active/paused), `start_date`; CHECK constraint enforces a valid schedule |
| `habit_pauses` | pause intervals `[start_date, end_date)` so paused days never count as missed |
| `habit_logs` | one row per habit per local date: `status` done/skipped; UNIQUE(habit_id, log_date) |
| `goals`, `goal_habits` | goals with status/target date; many-to-many habit links |
| `journal_entries` | `entry_date`, `mood` 1–5, `content_enc` (AES-256-GCM JSON: thoughts, achievements, challenges, reflections) |
| `weekly_reviews` | `week_start` (Monday), `content_enc` (wins, lessons, focus) |
| `challenges` | optional personal challenge: habit, N completions within M days |
| `user_achievements` | milestone codes (first step, 7/21/66 streaks, 50/100 completions, comeback, perfect week) + `seen` flag |
| `push_subscriptions`, `reminder_deliveries` | Web Push endpoints; PK(habit_id, local_date) guarantees ≤1 reminder per habit per day |
| `subscriptions` | one row per user: provider, customer/subscription ids, `plan_code`, `status`, `trial_ends_at`, `current_period_end`, `cancel_at_period_end`, `had_trial`, `converted_from_trial_at`, `canceled_at`, `provider_meta` |
| `billing_events` | webhook idempotency ledger + revenue (amount, currency); no card data |
| `activity_events` | content-free usage events (`event` name, user id, time) for DAU/MAU/feature usage |
| `error_events` | 5xx route (ids redacted), status, error message |

Migrations: `server/db/migrations/NNN_name.sql`, applied in order inside a transaction, recorded in `schema_migrations`. Policy: additive only; destructive changes need a separate, reviewed migration and a backup first.

## Dates and time zones

- Every user has an IANA `timezone`. "Today" = the user's local calendar date (`todayIn(tz)`), computed server-side.
- Completions are stored as a **local calendar date** (`DATE`), never a timestamp, so travel or DST cannot move a completion to another day. DATE columns are returned as strings (no JS `Date` conversion).
- Users can log today or up to 7 days back; never the future. Reminders fire at the habit's local time.
- Changing your time zone changes what "today" means from then on; history is unaffected.

## Statistics rules (honesty)

Implemented in `server/lib/schedule.ts`, covered by `tests/schedule.test.ts`:

- **Fixed habits** (daily / specific days) are measured per scheduled day: `achieved / expected`.
- **Flexible habits** ("N times per week") are measured per ISO week (Mon–Sun): `min(done, target) / target`. Partial first weeks and paused days prorate the target. In period stats, a week counts only once it has ended (the in-progress week is shown separately), so mid-week numbers are never artificially low or high.
- **Rest days** ("skip") are user-declared: removed from the denominator, never counted as done, always displayed.
- **Today's pending items are not misses** until the day ends.
- **Paused periods** and days before `start_date` are not scheduled.
- Completions beyond the schedule are reported as **extra** — rates can never exceed 100%.
- **Streaks**: consecutive due days done (weekly habits: consecutive weeks meeting target). Rest days and non-due days are neutral. Best streak (personal record) and total completions never reset.
- Known limitation: editing a habit's schedule re-evaluates its past days under the new schedule (schedule history is not versioned yet).

## Scaling notes

- Stateless app instances; sessions live in Postgres. Rate-limit counters are per-instance in memory — use a shared store (e.g. Redis) before running more than one instance.
- Reminder scheduler: safe to run on several instances (delivery rows are claimed atomically), but set `RUN_SCHEDULER=false` on all but one to save work.
- Stats are computed on request from habit logs (≤2 years loaded per request). Fine for MVP scale; add a daily roll-up table if users accumulate many habits × years.
- Future features (accountability partners, community challenges, programs) fit as new tables keyed by `user_id` with explicit sharing grants; nothing in the current schema assumes data is shared.
