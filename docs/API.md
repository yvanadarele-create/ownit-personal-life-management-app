# OWNIT API

Base path `/api`. JSON in and out. Authentication is a session cookie set by register/login.

**Every non-GET request must send `X-Requested-With: ownit`** (CSRF protection), and if an `Origin` header is present it must equal `APP_URL`. Webhooks are exempt (signature-verified instead).

Errors: `{ "error": "human-readable message", "code": "machine_code", "details"?: [...] }` with status
`400` validation · `401` unauthenticated · `402` needs Premium / plan limit (`habit_limit`, `goal_limit`, `history_limit`, `upgrade_required`) · `403` forbidden / CSRF · `404` not found **or not yours** (other users' ids are indistinguishable from missing ones) · `409` conflict · `429` rate limited · `503` feature not configured (e.g. `payments_unavailable`).

Dates are `YYYY-MM-DD` in the user's time zone; times are `HH:MM`.

## Auth — `/auth`
| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/auth/register` | `email, password (≥10), displayName, timezone?` | Creates account + default life areas, signs in. 20 req / 15 min / IP |
| POST | `/auth/login` | `email, password` | Same error for unknown email and wrong password |
| POST | `/auth/logout` | — | Deletes this session |
| POST | `/auth/logout-all` | — | Deletes every session of the user |
| POST | `/auth/change-password` | `currentPassword, newPassword` | Signs out other sessions |

## Profile, onboarding, privacy
| Method | Path | Notes |
|---|---|---|
| GET | `/me` | `{ user, entitlement, today }` |
| PATCH | `/me` | `displayName?, timezone?, mainGoals?, preferences?{remindersEnabled, quietHoursStart, quietHoursEnd, maxRemindersPerDay, theme, preferredSchedule, focusAreas}` — non-default themes need Premium |
| GET | `/onboarding/suggestions` | A few optional habit ideas per life area |
| POST | `/onboarding` | `mainGoals?, focusAreas[], preferredSchedule?, reminderTime?, timezone?, habits[≤5]{name, category?, scheduleType daily/weekly, weeklyTarget?}, goal?{title}` — all optional |
| GET | `/account/export` | Full JSON export of the user's data (journal decrypted for the owner) |
| DELETE | `/account` | `password, confirm: "DELETE"` — cancels subscription at provider, deletes everything |

## Life areas — `/categories`
`GET /categories` · `POST /categories {name, color?, icon?}` · `PATCH /categories/:id` · `DELETE /categories/:id` (habits become uncategorised)

## Habits — `/habits`
| Method | Path | Notes |
|---|---|---|
| GET | `/habits` | All habits with `streak`, `consistency30`, `totalCompletions`, weekly progress, `goalIds`, `todayStatus` |
| POST | `/habits` | `name, description?, categoryId?, schedule, preferredTime?, reminderEnabled?, reminderTime?, goalIds?, startDate?` — `schedule` is `{scheduleType:"daily"}` · `{scheduleType:"days", daysOfWeek:[1..7]}` · `{scheduleType:"weekly", weeklyTarget:1..6}`. Free plan: 402 `habit_limit` past 7 active |
| GET | `/habits/:id` | One habit |
| PATCH | `/habits/:id` | Any create field |
| DELETE | `/habits/:id` | Deletes habit and its history |
| POST | `/habits/:id/pause` · `/resume` | Pausing never counts as missing; resume re-checks the free limit |
| PUT | `/habits/:id/logs/:date` | `{status: "done" \| "skipped"}` — today or ≤7 days back; idempotent. Returns newly unlocked `achievements` |
| DELETE | `/habits/:id/logs/:date` | Undo |
| GET | `/habits/:id/history?days=7..366` | Day-by-day status, stats, streak. Free plan capped to 30 days (`limitedByPlan`) |

## Progress
| Method | Path | Notes |
|---|---|---|
| GET | `/dashboard` | Greeting, today's items (with category, streak, weekly progress), `progress {done,total,skipped,percent}`, week %, reflection, new achievements, `weeklyReviewDue` |
| GET | `/stats?range=week\|month\|year&offset=0..` | Summary, previous period + trend, daily series, monthly buckets (year), per-habit and per-area rates, Premium weekday insight. Free: within 30 days; year → 402 |
| GET | `/reviews/:weekStart` | Monday date. Accomplished/consistent/needs-attention habits, areas, suggestions, saved reflection; Premium adds comparison, best day, streaks |
| PUT | `/reviews/:weekStart` | `wins?, lessons?, focus?` (encrypted) |
| GET | `/achievements` | Unlocked milestones |
| GET/POST/DELETE | `/challenges[/:id]` | `POST {habitId, title, targetCount, windowDays}` |

## Goals — `/goals`
`GET /goals` (with linked habits, 30-day consistency, progress since start) · `POST /goals {title, description?, categoryId?, targetDate?, habitIds?}` (free: 2 active) · `PATCH /goals/:id {…, status active/achieved/archived}` · `DELETE /goals/:id`

## Journal — `/journal`
`GET /journal?limit&before` · `POST /journal {entryDate?, mood?, thoughts?, achievements?, challenges?, reflections?}` · `PATCH /journal/:id` · `DELETE /journal/:id`. Stored encrypted; never exposed to admin or analytics.

## Notifications — `/notifications`
`GET /notifications/config` → `{pushAvailable, vapidPublicKey, devices}` · `POST /notifications/subscriptions` (browser PushSubscription JSON) · `DELETE /notifications/subscriptions`

## Billing — `/billing`
| Method | Path | Notes |
|---|---|---|
| GET | `/billing/pricing` | Public display prices, trial days, free limits, configured providers, `providerPrices.paystack` (the real amount/currency of each configured Paystack plan, read from Paystack; `null` if unavailable) |
| GET | `/billing/status` | Entitlement, `trialAvailable` |
| POST | `/billing/checkout` | `{provider: "stripe"\|"paystack", plan: "premium_monthly"\|"premium_annual"}` → `{url}` of hosted checkout (Paystack also returns `reference`). 503 if provider not configured. Paystack: records a `payments` row with the plan's real amount/currency and sets `callback_url` to `/payment/success`. **Grants nothing by itself** |
| POST | `/billing/paystack/verify` | Signed in. `{reference}` → verifies the transaction with Paystack's API (never trusts the URL), checks owner, plan, amount, currency and customer, then activates the subscription once (atomic, idempotent). Returns `{status: "success"\|"pending"\|"failed"\|"abandoned"\|"rejected", alreadyProcessed, payment}`. 400 malformed / 404 unknown or another user's reference / 503 Paystack unreachable |
| POST | `/billing/portal` | Stripe customer portal URL (card, invoices, cancel) |
| POST | `/billing/cancel` | Cancel at period end |
| POST | `/billing/restore` | Re-read subscription from provider |
| POST | `/billing/webhooks/stripe` | Verifies `Stripe-Signature` (HMAC-SHA256, 5-min tolerance). Handles checkout.session.completed, customer.subscription.*, invoice.paid, invoice.payment_failed |
| POST | `/billing/webhooks/paystack` | Verifies `x-paystack-signature` (HMAC-SHA512). Handles subscription.create / not_renew / disable, charge.success, invoice.update, invoice.payment_failed |

## AI coach — `/ai` (signed in; Claude API)
Nothing is sent to Claude until the user opts in. Claude receives display name, main goals, habits, schedules, streaks, completion numbers, goals and coach messages — never journal entries or weekly reflections. Coach messages and AI notes are encrypted at rest.

| Method | Path | Notes |
|---|---|---|
| GET | `/ai/status` | `{available, enabled, usage}` |
| POST | `/ai/consent` | `{enabled}`. Turning it off deletes the coach conversation and AI notes |
| GET | `/ai/coach` | Conversation history (last 30) and usage |
| POST | `/ai/coach` | `{message}` → `{reply, actions, usage}`. The coach can create habits/goals (free-plan limits still apply). Free: a few messages a month (402 `ai_limit` after); Premium: daily fair-use cap (429). 403 `ai_consent_required`, 503 `ai_unavailable` |
| DELETE | `/ai/coach` | Clear the conversation |
| GET | `/ai/daily` | Premium. Personal note for today, generated once a day |
| POST | `/ai/weekly-review` | Premium. `{weekStart (Monday), refresh?}` → AI-written review, cached per week |

## Admin — `/admin` (role `admin` only)
`GET /admin/metrics` — users (total, new, DAU/WAU/MAU, onboarding), free vs premium, trials and conversion, cancellations, payment failures, revenue by currency/provider, estimated MRR, week-1 and day-30 retention, feature usage counts, recent errors. Aggregates only.

## Health
`GET /health` → `{ok:true}` after a DB round-trip.
