# Launch status, founder checklist & roadmap

## Genuinely operational (built, wired end-to-end, tested)

- Registration, sign-in, sign-out, sign-out everywhere, password change
- Onboarding: philosophy intro, goals, life areas, ≤3 starter habits (suggestions or your own), schedule preference, reminder time, time zone — every step skippable — producing a personalised Today screen and a linked goal
- Today dashboard: greeting, date, honest % ring with crown, still-to-do / completed lists, weekly-target section, one-tap complete/undo, rest days, daily reflection, milestone toasts, comeback prompt, weekly-review prompt
- Habits: create/edit/delete/pause/resume; daily, specific days, or 1–6× per week; life area; description; preferred time; per-habit reminder; goal links; 90-day history heatmap; fix the last 7 days
- User-defined life areas (7 defaults, rename/add/delete)
- Progress: week/month (free) and year (Premium) views, previous-period trend, day-by-day chart, per-area and per-habit consistency, personal records, milestones, Premium weekday insight
- Weekly review with accomplishments, slipped habits, areas, data-based suggestions, private encrypted reflection; Premium comparison/best day/streaks
- Goals with linked habits and contribution stats (free: 1 active)
- AI coach (Claude): opt-in chat that knows the user's habits and can add habits/goals; daily AI note and AI weekly review (Premium); free users get a few coach messages a month. Tested against a simulated Claude API, not yet against the live key
- Personal challenges (N times in M days)
- Streaks, personal records, 8 milestone types, rest days, comeback messaging — no shame copy, no artificial urgency
- Private journal (mood + thoughts/achievements/challenges/reflections), encrypted at rest
- Reminder engine (local time, catch-up window, quiet hours, daily cap, one per habit per day, never for completed habits) + Web Push delivery + device subscription UI
- Free/Premium entitlements enforced server-side; pricing/limits configurable without code
- Stripe and Paystack checkout, webhooks (trial, active, past-due grace, cancel), customer portal (Stripe), cancel, restore — **tested with signed simulated webhooks and a mocked provider API, not yet against live provider accounts**
- Data export, account deletion, privacy notice draft
- Founder dashboard: users, DAU/WAU/MAU, free vs Premium, trials & conversion, cancellations, payment failures, revenue, MRR estimate, retention cohorts, feature usage, errors
- Premium themes (4)
- Production build, Dockerfile, health check, forward-only migrations, backup script

## Incomplete / not yet operational

| Item | Status | What's needed |
|---|---|---|
| **Deployment / public URL** | Not deployed. Code runs locally and in production mode. | Your hosting account + approval (see below) |
| **Live payments** | Code complete; no provider account connected, so checkout shows "Premium isn't open yet". | Provider accounts, prices/plans, keys, webhook setup |
| Password reset & email verification | Not built | An email provider (e.g. Postmark, Resend, Brevo) |
| Email reminders / weekly summary email | Not built (push only) | Email provider |
| Push on iPhone | Works only when OWNIT is added to the Home Screen (iOS 16.4+) | Nothing; explain in onboarding/help |
| Native mobile apps / app-store purchases | Not built (responsive PWA instead) | A decision to go native; would require Apple/Google billing for in-app purchases |
| Paystack trials | Paystack plans have no native trial; Paystack checkout charges immediately | Accept, or implement a card-authorisation trial |
| Paystack customer portal | Not available; users cancel in OWNIT Settings (works) | — |
| External error monitoring/alerting | Internal error log only | Sentry DSN (optional) |
| Shared rate limiting | Per instance | Redis, only when scaling beyond one instance |
| Schedule versioning | Editing a schedule re-evaluates past days | Future migration |
| Legal: terms of service, final privacy policy, cookie/consent review | Drafted privacy notice only | Counsel |
| Localisation (French, etc.) | English only | Translation pass |
| Social features (partners, community challenges, programs) | Deliberately out of MVP scope | — |

## Hosting on Vercel (free Hobby plan)

- `vercel.json` builds the web app to `dist/web` (served from Vercel's CDN) and sends `/api/*` to one function (`api/index.js` → `server/serverless.ts`). Migrations run on the function's first request after a cold start (forward-only, never destructive).
- Database: Neon Postgres from the Vercel Marketplace (free plan). It sets `DATABASE_URL` on the project.
- Required environment variables: `APP_URL`, `DATA_ENCRYPTION_KEY`, `CRON_SECRET`, plus `VAPID_*` for push and `ADMIN_EMAILS`.
- No in-process timer runs on serverless. Vercel Cron calls `/api/cron/daily` once a day (the Hobby limit). For reminders on time, `.github/workflows/reminders.yml` calls `/api/cron/reminders` every 15 minutes once the repository secrets `OWNIT_URL` and `CRON_SECRET` are set. GitHub may run scheduled workflows late at busy times; reminders have a 2-hour catch-up window.
- **The Hobby plan is for non-commercial use only.** Move to Vercel Pro (or another host) before charging customers.

## Payments

**Status: not live. No payment provider has been verified for your business.** Eligibility depends on *where your business is registered*, which I don't know.

What current public sources indicate (verify on the providers' own pages before signing up):
- **Stripe** serves businesses in roughly 46–50 countries (US, UK, EU, etc.). It does not offer direct merchant accounts in Nigeria, Ghana, Kenya; those markets are served through **Paystack**, a Stripe company. ([Stripe global](https://stripe.com/ie/use-cases/global-businesses), [Paystack on Stripe in Nigeria](https://paystack.com/stripe/nigeria))
- **Paystack** reportedly supports businesses in Nigeria, Ghana, South Africa, Kenya and Côte d'Ivoire (some reports add Egypt and Rwanda), with plans/subscriptions and local methods (cards, bank transfer, mobile money in some markets). USD acceptance is limited to eligible businesses. ([Chargebee Paystack docs](https://chargebee.com/docs/payments/2.0/paystack.html), [Paystack support](https://support.paystack.com/hc/en-us/articles/360009881140-What-is-Paystack))
- Likely setup: a business in an EU/UK/US Stripe country → Stripe for international cards; a business in a Paystack country → Paystack for local customers (and possibly Stripe via a foreign entity later). OWNIT supports both at once; users see only configured providers.
- If you want a merchant of record that handles global VAT/sales tax for you (Paddle, Lemon Squeezy, Dodo Payments…), that's a new adapter in `server/billing/service.ts` — roughly a day's work.

Prices are **€4.99/month, €39.99/year, 3-day trial** as display defaults (untested hypotheses). Change via `PRICING_JSON` — but the amount actually charged is the price/plan you create at the provider, so keep them in sync. For African markets consider local-currency plans (e.g. NGN, KES) at purchasing-power-adjusted prices.

To go live with Stripe: create Products/Prices (monthly + annual, recurring) → set `STRIPE_PRICE_MONTHLY/ANNUAL` → add webhook endpoint `https://<domain>/api/billing/webhooks/stripe` with events `checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted, invoice.paid, invoice.payment_failed` → set `STRIPE_WEBHOOK_SECRET` and `STRIPE_SECRET_KEY` → enable the Customer Portal (cancellation on) → run one real test-mode purchase end to end.
To go live with Paystack: create two Plans → set `PAYSTACK_PLAN_MONTHLY/ANNUAL` and `PAYSTACK_SECRET_KEY` → set webhook URL `https://<domain>/api/billing/webhooks/paystack` → test-mode purchase end to end. The charged amount and currency come from the Paystack plan, not from the € display prices; the checkout button and `/payment/success` show what Paystack actually charges. No callback URL is needed in the Paystack dashboard (it is set per transaction).

## What the founder must provide or decide

1. **Hosting account** (Railway, Render, Fly.io…) and approval to deploy; budget (~$5–25/month at launch).
2. **Managed PostgreSQL** with automated daily backups (usually from the same host).
3. **Domain name** and DNS access (HTTPS is then automatic on these hosts).
4. **Secrets**: generate with `npm run secrets`; store `DATA_ENCRYPTION_KEY` in the host's secret manager **and** offline. Losing it = losing every journal.
5. **Business entity country** → decides Stripe and/or Paystack. Then provider accounts, KYC, bank account, and the keys/prices above.
6. **Final prices & currencies** per market; whether to keep the 3-day trial.
7. **Email provider** account (for password reset — required before public launch — and optional summaries).
8. **Legal**: company name/address for the privacy notice, terms of service, refund policy, review of data-protection obligations in your target markets (EU GDPR, Nigeria NDPA, South Africa POPIA, Kenya DPA…).
9. **Founder admin email** (`ADMIN_EMAILS`).
10. Optional: Sentry DSN for alerting; support email address; app icon/brand refinements.

## Roadmap to the first paying customers

**Week 0–1 — make it reachable**
- Deploy to a host + managed Postgres + domain; set secrets; enable backups; register the founder account.
- Add password reset via an email provider (only hard blocker for strangers using it).
- Self-host fonts; add Sentry (optional).

**Week 1–3 — private beta (free), 20–50 people**
- Recruit from your own network and communities you belong to (students, faith groups, fitness groups, early-career professionals).
- Watch the founder dashboard: onboarding completion, day-7 retention, completions per active user. Target before charging: ≥30% of signups still active in week 2.
- Interview 8–10 users: what made them come back, what they'd pay for. Fix the top 3 frictions.

**Week 3–5 — turn on payments**
- Set up the provider(s) for your entity; test-mode purchase; then live.
- Keep the free plan generous; position Premium around full history, reports, unlimited habits/goals, insights, themes.
- Offer beta users a founding-member annual price (a real discount, clearly time-limited — not fake urgency).

**Week 5–8 — first 10 paying customers**
- In-app: gentle upgrade prompts only at natural moments (hitting the habit limit, opening older history, yearly view) — already implemented.
- Weekly content around ownership/self-leadership on one or two channels where your audience is; link to signup.
- Measure free→paid conversion (aim 2–5% of actives), trial→paid, churn; iterate on price per market.

**After that**
- Email weekly summaries, localisation (French for West/Central Africa), schedule versioning, optional accountability partner (first social feature), then native app wrappers if users ask.
