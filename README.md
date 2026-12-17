# OWNIT

**Own your habits. Own your life.** A personal command center for the daily actions that shape a life — physical, mental, emotional, spiritual, academic/professional, financial and personal.

- `server/` — Node 22 + Express 5 + PostgreSQL API (TypeScript)
- `web/` — React 19 + Vite single-page app, mobile-first, installable (PWA manifest + push service worker)
- `tests/` — unit + integration tests against a real Postgres, browser E2E and accessibility audits

Docs: [Architecture & database](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Security & privacy audit](docs/SECURITY.md) · [Launch status, founder checklist & roadmap](docs/LAUNCH.md)

## Run locally

```bash
# PostgreSQL 14+ with a database and user (defaults: ownit/ownit @ localhost, dbs ownit_dev and ownit_test)
npm install
npm run migrate            # applies server/db/migrations/*.sql
npm run dev:server         # API on :3000
npm run dev:web            # app on :5173 (proxies /api)
```

Set `ADMIN_EMAILS=you@example.com` before registering to get the founder dashboard.

## Test

```bash
npm test                   # 57 unit + integration tests (needs the ownit_test database)
npm run typecheck
npm run build && npm start # then, in another shell:
npm run test:e2e -- http://localhost:3000   # browser flow: signup → onboarding → complete habits → progress → journal
npm run test:a11y -- http://localhost:3000  # axe-core WCAG 2 A/AA audit of every main screen
```

## Deploy

Any host that runs a Docker image (or Node 22) plus managed PostgreSQL — e.g. Railway, Render, Fly.io.

1. Create a managed PostgreSQL database with automated daily backups.
2. `npm run secrets` → store `DATA_ENCRYPTION_KEY` and VAPID keys in the host's secret manager (and keep an offline copy of the encryption key).
3. Configure the variables in [`.env.example`](.env.example). `APP_URL` must be your HTTPS origin.
4. Deploy the `Dockerfile`. Migrations run on start; they are forward-only and never drop data.
5. Point your domain at the service; the host terminates HTTPS. Health check: `GET /api/health`.
6. Payments: see [docs/LAUNCH.md](docs/LAUNCH.md#payments). Without keys, Premium checkout is shown as "not open yet" — nothing is simulated.
