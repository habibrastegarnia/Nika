# Nika — isolated v2 staging migrations

These migrations define a fresh, isolated v2 schema. They are not an upgrade path for the legacy production or staging databases.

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
12. `0012_building_settings.sql` — editable building profile; canonical 32 units remain seeded by migration 0003
13. `0013_expense_liabilities.sql` — person-specific approved expense liabilities and payment allocations
14. `0014_expense_disbursements.sql` — verified actual cash outflows for approved expenses
15. `0015_fund_cash_openings.sql` — one-time opening cash balance per fund
16. `0016_fund_cash_transactions.sql` — miscellaneous fund income and withdrawals with independent review

## Isolation rules

- Apply migrations 0001–0016 only to a newly provisioned, dedicated v2 staging D1 database.
- Never apply them to `nika-db` (production) or `nika-staging` (the pre-existing legacy preview database).
- The repository already has a Cloudflare Preview Worker and the legacy `nika-staging` database. The Preview was previously deployed and its 19 legacy migrations were applied there. That does **not** mean the v2 schema has been installed.
- The production deployment workflow is restricted to the `main` branch. Staging pushes do not deploy production.
- The v2 migrations are validated by the repository's in-memory SQLite schema workflow. No v2 migration has been applied to Cloudflare D1.
- The v2 implementation work in this branch has not created or modified a Cloudflare database, Worker deployment, or Cloudflare secret.
- Bootstrap grant rows contain only SHA-256 hashes. Raw bootstrap secrets must remain outside D1 and must never be logged.

## Important implementation contract

- Resolve chair authority from the single active `chair_tenures` row. The `chair` role is deliberately non-assignable through `user_roles`.
- Bootstrap insertion must bind the SHA-256 hash and derive `bootstrap_grant_id` from the matching, unconsumed, unexpired `bootstrap_grants` row in the same INSERT statement. Never accept the grant row ID from the client.
- Chair succession must complete in one D1 batch: insert pending transfer, mark it completed (which closes the old tenure), then insert the new tenure.
- Use the same UTC ISO-8601 `YYYY-MM-DDTHH:MM:SSZ` format for all persisted timestamps compared lexicographically.
- The GitHub Actions SQLite schema workflow executes migrations 0001–0016 in an in-memory SQLite database and checks schema invariants. This validates SQL compatibility with that SQLite runtime; it does not validate Cloudflare D1 behavior.

## Isolated v2 HTTP authentication

The Worker dispatches `/api/v2/auth/*` to a separate HTTP adapter before the legacy API handler. The adapter uses only `env.DB_V2`; if that binding is absent it returns `503 V2_DATABASE_NOT_CONFIGURED` and never falls back to `env.DB`.

Implemented endpoints:

- `POST /api/v2/auth/login` — unit number + registered initial mobile password; sets an HttpOnly, SameSite=Lax session cookie.
- `GET /api/v2/auth/me` — returns the authenticated v2 profile, roles, permissions and active unit memberships.
- `POST /api/v2/auth/logout` — revokes the current v2 session.
- `POST /api/v2/auth/password` — optional password change; keeps the current session and revokes other sessions.
- `PATCH /api/v2/auth/profile` — updates the authenticated account's name and contact details.

All mutating requests require an exact same-origin `Origin` header and the `X-Nika-Client: 1` header. The dedicated v2 test workflow runs authentication, HTTP and SQLite-backed integration tests. The latest verified run completed 46 tests successfully; these tests do not connect to Cloudflare D1.

## Preview readiness — current blocker

The existing Preview config at the repository root binds `DB` to the legacy `nika-staging` database. It does not declare `DB_V2`. The v2 login page therefore correctly receives `503 V2_DATABASE_NOT_CONFIGURED` and must not fall back to the legacy API.

Before v2 can be exercised online, all of the following must be completed deliberately:

1. Provision a **new** D1 database dedicated to the v2 preview. Do not reuse `nika-db` or `nika-staging`.
2. Apply migrations `0001_identity.sql` through `0016_fund_cash_transactions.sql` to that new database and verify the migration list.
3. Bind that database to the preview Worker as `DB_V2`; keep the existing legacy `DB` binding separate and do not point either binding at production.
4. Configure `V2_BOOTSTRAP_TOKEN` as a secret on the preview Worker only. The bootstrap endpoint reads this exact environment binding and compares it with the `X-Nika-Bootstrap` request header. Do not put the raw token in browser code, repository files, workflow logs, or D1. The legacy `JWT_SECRET` and `BOOTSTRAP_KEY` names belong to the legacy API/configuration path; they do not satisfy the v2 bootstrap endpoint.
5. Verify the preview reports the v2 database as configured before creating synthetic test accounts.

Until those steps are complete, the v2 login page is a code-level preview only, not an online login service.

## Keep migration histories separate

The legacy application uses `Nika-main/migrations`. The fresh v2 schema lives in `Nika-main/migrations-v2`. Never mix these directories or run the v2 files through the legacy migration workflow.


## Financial fund rates

- The schema seeds two independent funds: monthly charges payable by the current resident, and ownership charges payable by the current owner. Both use equal per-unit allocation.
- `GET /api/v2/admin/finance-settings` lists the active rate for each fund.
- `PUT /api/v2/admin/finance-settings` records a new per-unit amount and effective date. The previous open-ended rate is closed at that date; historical rate rows are retained.
- Amounts are integer toman values. These settings define rates only; they do not issue charges or record payments.
- Endpoints are chair-only and use `DB_V2` exclusively. No D1 migrations or deployments were performed as part of this code change.

## Building profile and units

- `GET /api/v2/admin/building` and `PUT /api/v2/admin/building` read/update the singleton building profile.
- `GET /api/v2/admin/units` lists the canonical 32 units, current owner/resident names, occupancy count, area and status.
- `PATCH /api/v2/admin/units/{unitCode}` updates only the unit's area and active/inactive status; unit codes and floor layout remain fixed.
- These endpoints are chair-only and use `DB_V2` exclusively. No legacy database fallback is permitted.
- Migration 0012 seeds the building profile as «نیکا», mixed-use, 8 floors × 4 units. Address and notes can be completed in the preview panel.


## Monthly and ownership charge issuance

- `GET /api/v2/admin/charges/preview?fundCode=monthly|owner&period=YYYY-MM` previews the applicable rate, eligible units, missing full-period memberships, previously issued units and total amount.
- `POST /api/v2/admin/charges/issue` issues one charge per active eligible unit. The rate effective on the first day of the selected month is used.
- Monthly charges are assigned to residents; ownership charges to owners. A membership must cover the entire calendar month. Units without a qualifying member are skipped and listed in preview.
- Each liability belongs to the person responsible for that period and creates an append-only debit ledger entry. Replacing a member does not transfer historical liabilities.
- Unique unit/fund/month charge keys prevent duplicate issuance. Endpoints are chair-only and use `DB_V2` exclusively. Payment recording and verification remain separate.


## Payment recording and verification

- `POST /api/v2/payments` lets a current owner or resident record a payment to their applicable fund. Recorded payments do not reduce liabilities.
- `GET /api/v2/payments/me` returns personal payment history, allocations and billed/allocated totals.
- `GET /api/v2/admin/payments?status=recorded` lists pending payments for chair and finance manager.
- `POST /api/v2/admin/payments/{id}/verify` requires a reviewer other than the recorder. Verified payments are allocated oldest-liability-first to the same payer and fund. Excess remains as unallocated credit. A credit ledger entry is appended for the full verified amount.
- `POST /api/v2/admin/payments/{id}/reject` rejects a pending payment with a required reason. Recorded/rejected payments do not create ledger credits.
- All routes use `DB_V2` only. No Cloudflare D1 operation is performed by these code changes.


## Building expenses

- Finance managers and the chair can record an expense against the monthly or ownership fund, using equal, area, headcount or custom allocation (custom allocation is available through the API).
- A recorded expense remains pending; only the chair can approve it, and the creator cannot approve their own expense.
- Approval creates person-specific expense liabilities and append-only debit ledger entries. Equal/area/headcount shares are rounded deterministically so shares sum exactly to the expense total.
- Area allocation requires a recorded area for every eligible unit. Headcount currently counts one liable membership per eligible unit, matching the current one-owner/one-resident model.
- Rejection requires a reason. All operations use DB_V2 only; no Cloudflare D1 or deployment action is part of this change.


- Migration 0013 adds separate expense-liability payment allocations so verified payments can settle both issued charges and approved expense shares without mixing their source records.


## Financial reports (read-only)

- `GET /api/v2/admin/reports/financial` is available to the chair and finance manager.
- Optional filters: `from=YYYY-MM-DD`, `to=YYYY-MM-DD`, and `fundCode=all|monthly|owner`.
- The response aggregates charge liabilities, approved expense liabilities, verified payments, and payment allocations by fund and by unit/person. Historical account identities remain separate; balances are never reassigned to a replacement owner or resident.
- The report's `netBalance` is the net flow within the selected date range (billed liabilities minus verified payments), not the bank/cash balance of the fund. Actual cash-on-hand reporting requires a separate record of expense disbursements; approved expense shares are liabilities and are not treated as cash paid out.
- Pending or rejected payments and unapproved expenses are excluded.
- This endpoint is read-only and uses `DB_V2` only. It has not been connected to or executed against Cloudflare D1.


## Actual expense disbursements and cash movement

- Migration `0014_expense_disbursements.sql` records actual cash outflows separately from expense approval and expense liabilities.
- Migration `0015_fund_cash_openings.sql` stores one immutable opening balance for each fund. The chair records the amount and effective date once.
- Migration `0016_fund_cash_transactions.sql` stores miscellaneous receipts and withdrawals separately from resident charge payments and approved-expense disbursements. Finance managers record these items; only the chair can verify or reject them. Unverified or rejected records do not affect cash reports.
- The report calculates cash on hand as opening balance plus verified charge payments and miscellaneous receipts, minus verified expense disbursements and miscellaneous withdrawals through the report end date. If no opening balance exists, cash-on-hand is returned as null rather than guessed.
- Finance manager or chair may record one or more partial disbursements against an approved expense. Total non-rejected disbursements cannot exceed the approved expense amount.
- Only the chair can verify/reject a disbursement, and the recorder cannot verify their own record.
- Verified cash movement by fund/date is reported as verified resident/owner payments received minus verified expense disbursements paid. This is net movement for the selected period, not an opening-to-closing bank balance; opening balances and other income/withdrawal categories require separate records.
- `POST /api/v2/admin/fund-opening-balances` is chair-only and records one immutable opening balance per fund. Duplicate openings are rejected.
- Financial reports retain period cash movement and also return cash balance as of the report end date when an opening balance exists.
- `POST /api/v2/admin/cash-transactions` is finance-manager-only. The chair reviews pending entries through `GET /api/v2/admin/cash-transactions?status=recorded` and the per-record `/verify` or `/reject` endpoints.
- Financial reports distinguish resident/owner charge receipts, miscellaneous receipts, approved-expense disbursements, and miscellaneous withdrawals.
- All new routes use `DB_V2` only. Migrations 0014–0016 are validated in SQLite CI only until a separate v2 D1 is provisioned.
