# Security & privacy audit

Self-assessment of the code as built (December 2026). This is an engineering review, **not** a legal compliance assessment. OWNIT does not claim GDPR, NDPR, POPIA or any other regulatory compliance; those need a review by qualified counsel (see LAUNCH.md).

## Verified by automated tests

| Control | Implementation | Test |
|---|---|---|
| Password storage | Argon2id (19 MiB, t=2), min length 10 | `api.test.ts › authentication` |
| No user enumeration | Identical error for unknown email / wrong password; dummy hash on unknown email to equalise timing | `logs in with correct credentials only` |
| Sessions | 256-bit random token in `httpOnly`, `SameSite=Lax`, `Secure` + `__Host-` prefix in production; only SHA-256 stored; 30-day expiry; logout deletes server-side; password change revokes other sessions; "sign out everywhere" | `logout invalidates the session server-side` |
| CSRF | Custom header required on every mutation + Origin must equal `APP_URL` | `requires the CSRF header and same origin` |
| Authorization / isolation | Every query scoped by session `user_id`; foreign ids return 404; cross-references (goal↔habit, challenge→habit, category) ownership-checked | `user data isolation` (11 attack attempts) |
| Admin protection | `role='admin'` (assigned only via `ADMIN_EMAILS` at signup or DB); metrics are aggregates; test asserts no journal text, habit names or emails in output | `admin` |
| Journal privacy | AES-256-GCM at rest with random IV + auth tag; key only in env; DB rows contain no plaintext | `stores journal content encrypted at rest` |
| Input validation | zod schemas on every body/param/query; length caps; IANA zone validation; DB CHECK constraints for schedules, moods, statuses | various 400 tests |
| Payment integrity | Premium derived only from webhook-written state; signatures verified with timing-safe compare + replay window; idempotent event ledger; no card data touches servers; checkout success URL grants nothing; no simulated payments | `billing.test.ts` |
| Account deletion | Password + typed confirmation; subscription cancelled at provider first; ON DELETE CASCADE everywhere | `exports and permanently deletes all personal data` |
| Data export | Complete JSON export | same |

## Other controls
- **Rate limiting**: 300 req/min/IP on the API; 20 auth attempts / 15 min / IP. In-memory per instance (see scaling note).
- **Headers** (helmet): strict CSP (`script-src 'self'`, no inline scripts, `frame-ancestors 'none'`), HSTS in production, nosniff, referrer policy; `X-Powered-By` removed; API responses `Cache-Control: no-store`.
- **Body limits**: 100 KB JSON, 1 MB webhooks.
- **Logging**: pino with redaction of cookies, auth headers, passwords, emails, content and bodies. Error records store method + route with UUIDs and dates masked, and the error message only.
- **Secrets**: none in frontend code (`/api/notifications/config` returns only the VAPID *public* key). Production refuses to start without `DATA_ENCRYPTION_KEY` / `DATABASE_URL` / `APP_URL`.
- **Analytics**: `activity_events` store only an event name + user id + time.
- **Service worker** handles push only; it caches nothing, so private data isn't left in browser caches.
- **SQL injection**: parameterised queries throughout; the only dynamic SQL fragments are column names from fixed code paths.
- **Accessibility**: axe-core WCAG 2 A/AA audit passes on all main screens (`tests/e2e/a11y.cjs`).

## Known gaps / risks (prioritised)
1. **No email verification or password reset yet** — requires an email provider. Until then a user who forgets their password cannot recover the account. *Must fix before public launch.*
2. **Rate limits are per instance** — move to Redis/Postgres-backed store before horizontal scaling.
3. **Encryption key management** — a single env key; no rotation tooling. Losing it makes journals unreadable; leaking it plus a DB dump exposes journals. Store in a secret manager, keep an offline copy, restrict DB access.
4. **Admin role** has no 2FA. Use a strong unique password; add TOTP before adding staff.
5. **Third-party fonts** load from Google Fonts (reveals IP to Google). Self-host the two font files if this matters for your markets/legal review.
6. **Dependency monitoring** — enable Dependabot/`npm audit` in CI (currently 0 known vulnerabilities at install).
7. **Error monitoring** — errors are recorded in `error_events` and shown in the founder dashboard; an external service (e.g. Sentry) is not wired in. Add it if you want alerting.
8. Schedule edits re-evaluate history (not a security issue; see ARCHITECTURE.md).
