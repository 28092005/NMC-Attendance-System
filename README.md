# Campus Smart Attendance — Module 1

Multi-tenant QR-based Smart Attendance platform for campuses with Schools, PU Colleges, Hostels (day scholar & residential), Canteens, and Mess.

> **Current Status:** **Module 1** complete (database schema + RLS, auth + password reset + PIN, Super Admin console, billing interface, dynamic RBAC role builder, routing matrix, custom fields + DPDP consent ledger, branding live preview, and `/admin/settings/timings-rules` with 7 tabs + WebSocket push). Modules 2–6 are intentionally not started yet.

## Tech Stack
- **Mobile + Web:** Expo SDK 52 (React Native + React Native Web, TypeScript, `expo-router`)
- **Backend:** Node.js 22 LTS + TypeScript + Fastify 5 (REST + WebSocket)
- **Database:** PostgreSQL 16 with `FORCE ROW LEVEL SECURITY` and separated `app_migrator` / `app_runtime` (`NOBYPASSRLS`) roles
- **Cache / PubSub / Queues:** Redis 7 (server-only)
- **Auth:** `argon2` (Argon2id) + `jose` JWT (short-lived access + rotating refresh tokens)
- **Testing:** Vitest + Playwright

## Seeded Dev Accounts (Development Only!)
All users sign in from the **same unified `/login` screen** (no toggle or separate URL needed). Leave **Workspace Slug** blank for `SUPER_ADMIN` or unique emails; enter it only if an email/username exists in multiple campuses.

| Role | Workspace Slug | Username / Email | Password |
|---|---|---|---|
| `SUPER_ADMIN` | *(leave blank)* | `superadmin@campus.local` | `Sourav@27` |
| Tenant A `ADMIN` | `nmc-campus` | `admin` | `Admin@2026!` |
| Tenant A Guard (mobile-only template) | `nmc-campus` | `guard1` | `Staff@2026!` |
| Tenant B `ADMIN` | `alpha-academy` | `admin` | `Admin@2026!` |

## How to Run Locally
1. Copy env file:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Start PostgreSQL 16 & Redis 7 via Docker Compose:
   ```powershell
   npm run infra:up
   ```
   *(Optional MinIO object storage: `docker compose -f infra/docker-compose.yml --profile storage up -d`)*
3. Install dependencies & build shared package:
   ```powershell
   npm install
   npm run build:shared
   ```
4. Run migrations & seed:
   ```powershell
   npm run db:migrate
   npm run db:seed
   ```
5. Start the API server (port `4000`):
   ```powershell
   npm run dev:api
   ```
6. Start the Expo Web app (port `8081`):
   ```powershell
   npm run dev:web
   ```
   *(For mobile Expo Go: `npm run dev:app`)*

## Automated Tests
```powershell
npm run typecheck
npm run test:api       # Vitest: rule engine, boundary times, RLS isolation, RBAC, audit immutability, password reset, billing
npm run test:e2e       # Playwright: web login & /admin/settings/timings-rules flow (requires API + Web running)
```

## Security & DPDP Notes
- Every tenant table enforces PostgreSQL RLS via `SET LOCAL app.current_tenant_id`.
- `audit_logs` has a `BEFORE UPDATE OR DELETE` trigger blocking mutation and `REVOKE UPDATE, DELETE, TRUNCATE` on `app_runtime`.
- `institution_settings` rows are immutable version history — every save inserts a new `version`.
- Plan expiry transitions to `GRACE` / `EXPIRED` without ever deleting data or blocking offline scans.
- India DPDP Act 2023 compliance (consent notice text and retention duration) should be reviewed with legal counsel before production rollout.
