# Nika — isolated staging migrations

These migrations define a fresh, isolated staging schema. They are not an upgrade path for the legacy production or staging databases.

## Order

1. `0001_identity.sql` — users, roles, permissions, sessions, bootstrap grant and chair tenure governance
2. `0002_documents.sql` — R2 object metadata
3. `0003_units.sql` — units 101–804, ownership/residency memberships, and chair eligibility guards
4. `0004_funds_rates.sql` — monthly and ownership funds and effective-dated rates
5. `0005_charges_liabilities.sql` — charges and person-specific liabilities
6. `0006_ledger.sql` — append-only ledger
7. `0007_payments.sql` — payments and liability allocations
8. `0008_expenses.sql` — expenses and unit shares
9. `0009_comms.sql` — requests, notices, messages and notifications
10. `0010_audit_backup.sql` — append-only audit log and backup run records
11. `0011_operational_workflows.sql` — login throttling, official calendar cache, building events, manager delegation, expense request review history/files, rules and board resolutions

## Isolation rules

- Apply only to a newly provisioned, dedicated staging D1 database.
- Do not apply to `nika-db` or `nika-staging`.
- Do not bind these migrations to the production Worker.
- Migrations 0001–0011 have passed the repository's in-memory SQLite schema workflow. This does not constitute a migration run against Cloudflare D1.
- No D1 database, secret, or deployment has been created or changed. The production deployment workflow is restricted to `main`; staging pushes do not deploy.
- Bootstrap grant rows contain only SHA-256 hashes. Raw bootstrap secrets must remain outside D1 and must never be logged.

## Important implementation contract

- The application must resolve chair authority from the single active `chair_tenures` row. The `chair` role is deliberately non-assignable through `user_roles`.
- Bootstrap insertion must bind the SHA-256 hash and derive `bootstrap_grant_id` from the matching, unconsumed, unexpired `bootstrap_grants` row in the same INSERT statement. Never accept the grant row ID from the client.
- Chair succession must complete in one D1 batch: insert pending transfer, mark it completed (which closes the old tenure), then insert the new tenure.
- Use the same UTC ISO-8601 `YYYY-MM-DDTHH:MM:SSZ` format for all persisted timestamps compared lexicographically.
- The GitHub Actions workflow `Isolated v2 SQLite schema tests` executes all migrations 0001–0011 in an in-memory SQLite database and checks seven schema invariants. This validates SQL compatibility with that SQLite runtime and those specific invariants only; it is not application/API integration testing and does not validate Cloudflare D1 behavior. Before enabling the preview application, add auth/API integration tests against the v2 schema, then validate on a newly provisioned dedicated staging D1. No migration has been run against Cloudflare D1.

## Isolated v2 HTTP authentication

The Worker now dispatches `/api/v2/auth/*` to a separate HTTP adapter before the legacy API handler. The adapter uses only `env.DB_V2`; if that binding is absent it returns `503 V2_DATABASE_NOT_CONFIGURED` and never falls back to `env.DB`.

Implemented endpoints:

- `POST /api/v2/auth/login` — unit number + registered initial mobile password; sets an HttpOnly, SameSite=Lax session cookie.
- `GET /api/v2/auth/me` — returns the authenticated v2 profile, roles, permissions and active unit memberships.
- `POST /api/v2/auth/logout` — revokes the current v2 session.
- `POST /api/v2/auth/password` — optional password change; keeps the current session and revokes other sessions.
- `PATCH /api/v2/auth/profile` — updates the authenticated account's name and contact details.

All mutating requests require an exact same-origin `Origin` header and the `X-Nika-Client: 1` header. The dedicated v2 test workflow runs authentication and HTTP tests plus SQLite-backed integration tests for login, session cookies, logout, profile updates, CSRF/origin rejection and no-fallback behavior. These tests do not provision or connect a Cloudflare D1 database. The latest run reports 46 passing tests.

## Preview binding warning

The branch-level `wrangler.toml` currently still declares the existing `nika-staging` D1 binding for Worker Previews. That database is not the new isolated database for these migrations. Do not open or exercise the Preview Worker against that binding for application tests, and do not run these migrations through the current Preview config. A separate D1 must be provisioned and its ID wired into the Preview configuration before the application can be safely exercised.

## Current application migration history

The application already has an active, separate migration history in `Nika-main/migrations`. These fresh-schema files deliberately live in `Nika-main/migrations-v2` and must not be mixed into the existing migration runner. The staging branch config still references production `nika-db`; do not use it for this fresh-schema set or deploy this branch until isolated Worker/D1 configuration is prepared.
