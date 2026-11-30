# Schema v2 compatibility audit — 2026-11-30

Scope: read-only comparison of the current application source and `migrations-v2` on branch `staging/isolated-d1-preview-clean`.
No Cloudflare, D1, Worker, secret, production resource, or application source file was changed by this audit.

## Executive decision

Do not connect or deploy the current application against the v2 schema. The application SQL is written for the legacy schema. V2 is a fresh-schema design, not an upgrade migration. A dedicated disposable SQLite database is required for validation before any isolated D1 is provisioned.

## Confirmed compatibility gaps

| Area | Current application expects | V2 schema provides | Required work |
|---|---|---|---|
| Identity | `users.name`, `unit_id`, `account_type`, phone-based identity | `full_name`, `username`, `public_id`; membership separated | Rewrite account lookup, registration, profile and unit resolution |
| Roles | `user_roles.role` text values; chair stored as a role | `user_roles.role_id`, role catalog; chair authority only via active `chair_tenures` | Rewrite role resolution, permission aggregation and chair succession |
| Sessions | Legacy token/session representation | `sessions.token_hash`, `issued_at`, `expires_at`, `revoked_at` | Rewrite token hashing, issue/expiry/revocation and cookie validation |
| Passwords | `password_hash`, `password_salt`; fixed legacy derivation | Adds per-user `password_iterations` | Verify exact PBKDF2 format and migrate auth/reset/setup paths |
| Units | `users.unit_id`; legacy unit fields | `unit_memberships` with owner/resident relation and validity dates | Rewrite all unit joins and enforce historical membership dates |
| Funds/rates | Legacy `funds.cash_balance` and charge/transaction model | `funds`, effective-dated `fund_rates` | Remove mutable balance assumptions; derive balances from ledger |
| Charges/debts | Legacy transactions and unit-level balance assumptions | `charges`, person-specific `charge_liabilities` | Implement liability generation, person ownership and historical periods |
| Ledger/payments | Legacy `transactions` table | Append-only `ledger_entries`, `payments`, `payment_allocations` | Rebuild posting, verification, allocation, partial-payment and balance logic |
| Expenses | `expense_requests`, versions, files, history and sequence tables | `expenses`, `expense_shares` | Rebuild expense workflow; separately decide how versioning, documents and approvals are represented |
| Messaging | Legacy `message_reads`, role recipients and legacy user joins | Direct sender/recipient messages, board approval fields, notifications | Rewrite message queries and read state |
| Requests/notices | Legacy column and audience conventions | V2 `requests` and `notices` exist, but with different columns and semantics | Adapt API handlers; do not treat these tables as absent |
| Audit | Legacy `audit_logs` columns including actor_role/details | Append-only `audit_logs` with entity/before_json/after_json | Rewrite audit writer and readers |
| Backups | Legacy table list and backup confirmation/checksum lifecycle | `backup_runs` with running/success/failed and storage metadata | Redesign backup manifest/export lifecycle; current SQL is incompatible |
| Delegation | `manager_delegations` | No delegation table in v2 migrations | Decide whether delegation remains a requirement; if yes, design constrained delegation schema and permissions |
| Calendar/reminders | `events`, `finance_settings` and legacy contracts/settings | No events, calendar, finance-settings, login-throttle or contract tables in v2 set | Add explicit schema and workflows before claiming feature parity |

## Important corrections

- V2 DOES contain `requests`, `notices`, `messages`, and `notifications`. The issue is incompatible columns/semantics, not missing tables.
- V2 has explicit historical memberships and person-specific liabilities. This supports keeping former residents' debts/credits with the responsible person, provided the application writes the correct liability periods and allocations.
- V2 protects the chair role through `chair_tenures` and transfer triggers. Existing code that assigns or removes a chair role directly must not be reused.
- The current preview configuration must not be used for v2 migrations. The migration README explicitly says the existing preview binding is not the isolated v2 database.

## Implementation order

1. **Schema completion:** add the missing application-domain structures only after deciding required workflows: calendar/events, contract records/reminders, login throttling, delegation (if retained), expense request review/version/document metadata, and backup manifest/confirmation if preserving the current offline archive workflow.
2. **Identity/auth adapter rewrite:** users, memberships, roles/permissions, chair tenure, bootstrap, password iteration handling and hashed sessions.
3. **Financial core rewrite:** charge generation, liabilities, append-only ledger, payment verification/allocation, partial payments, expenses/shares and balance reports.
4. **Operations rewrite:** requests, notices, messages, notifications, audit, documents and backup.
5. **Automated validation:** execute all migrations in a disposable local SQLite database; add schema invariant tests and negative-path tests; run API tests against the v2 schema. No D1 is needed for this phase.
6. Only after local tests pass: separately provision a dedicated staging D1, wire a separate preview Worker/config and secrets, apply migrations once, then test login for unit 101. Do not reuse existing D1 databases or production Worker.

## Required invariants for acceptance

- Exactly one active owner and one active resident membership per unit; historical membership intervals do not overlap.
- Owner and resident liabilities are attributed to the responsible person for the charge period; changing residents never transfers prior balances.
- Partial payments are accepted; allocations cannot exceed either payment or liability; fund boundaries are enforced.
- Ledger and audit records are append-only.
- Payment/expense creator cannot approve their own action unless an explicit, audited override is permitted by policy.
- Only the active chair tenure confers chair authority; chair succession is atomic.
- Backup confirmation may remove only eligible image payloads after verified archive completion; no financial, user, audit or other structured records are deleted.
- No secrets or raw bootstrap tokens are stored in D1 or emitted in logs.

## Current status

- Audit document only; no application code or migrations changed.
- No SQL executed.
- No staging D1 provisioned or modified.
- No Worker deployed; unit 101 login remains untested.

## Follow-up verification: authentication and request pipeline (2026-11-30)

The entry point and authentication implementation were inspected after the initial audit. This confirms that an isolated auth rewrite must include more than changing SQL column names.

### Exact blockers found

1. **User loading:** `auth.js::loadUser` selects legacy `unit_id`, `account_type`, `name`, `active`, `avatar_data`, and joins `units.unit_number`. V2 uses `users.full_name/status`, `units.code`, and time-bounded `unit_memberships`.
2. **Role resolution:** the code reads `user_roles.role` and expects `chair/finance/board/executive/caretaker/system_admin`. V2 stores numeric `role_id` and codes `chair/board_member/exec_manager/finance_manager/owner/resident/janitor`; chair is not assignable and must be resolved from the active tenure.
3. **Session format:** current code creates a UUID session ID and inserts `sessions(id,user_id,expires_at)`; v2 defines integer `id`, required `token_hash`, `issued_at`, `expires_at`, and nullable `revoked_at`. Current authentication checks neither token hash nor revocation.
4. **Password derivation:** current `lib.js` hardcodes PBKDF2 to 100,000 iterations. V2 stores `password_iterations` with a default of 600,000. The current Worker comment says its WebCrypto PBKDF2 ceiling is 100,000; therefore the v2 default cannot simply be passed to the existing Worker derivation. A compatible, explicitly tested password policy/derivation is required before accounts are created.
5. **Login throttling:** current code queries `login_attempts.key/count/window_start/locked_until`; migration 0011 instead creates `identifier_key/ip_key/attempted_at/succeeded`. The current three-key lockout implementation cannot run against that table as written.
6. **Bootstrap:** current `/api/setup` creates a legacy Admin user and inserts an assignable `chair` role. V2 requires a hashed, expiring `bootstrap_grants` token and a completed bootstrap transfer that opens the first chair tenure. Reusing the legacy endpoint would violate the v2 authority model.
7. **Audit:** current `lib.js::audit` inserts legacy `actor_id/entity_type/details/actor_role/is_delegate/reason` fields. V2 audit columns are `actor_id/action/entity/entity_id/before_json/after_json/ip/request_id/created_at`.
8. **Permissions:** current `perms.js` expects legacy permission codes such as `finance.owner.read`, `finance.approve`, `audit.read`, and `backup.manage`. V2 seeds codes such as `finance.self.read`, `finance.approve`, `audit.view`, and `backup`. The permission aggregation and route declarations must be migrated together.
9. **Request pipeline:** `index.js` selects active workspace roles using the legacy role names and applies legacy `PERMISSION_OWNER` mappings. This is part of the authorization rewrite; replacing only `auth.js` would leave incorrect access decisions.
10. **Downstream session assumptions:** profile/password/avatar and summary handlers still query legacy user fields, `message_reads`, and `transactions`. They must be migrated or explicitly disabled before the v2 Worker is considered usable.

### Safe implementation boundary

- Do not edit the live `auth.js` in place as a first step.
- Implement a v2 identity/auth layer behind isolated tests, covering: active user lookup, membership-derived unit context, role/permission joins, chair-tenure authority, bootstrap transfer, per-user password verification, hashed session issue/validation/revocation, and rate-limit storage.
- Keep the existing Worker and all configured D1 databases untouched. Do not claim API compatibility until the full route pipeline and dependent handlers have v2 coverage.
- The existing API test suite is written around the legacy bootstrap/user schema; it is a legacy baseline, not evidence that the v2 identity flow works.
