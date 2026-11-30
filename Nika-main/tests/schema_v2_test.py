#!/usr/bin/env python3
"""SQLite smoke/invariant tests for the isolated Nika v2 migrations.

Run from this directory with: python3 tests/schema_v2_test.py
Uses only Python's standard-library sqlite3; never connects to Cloudflare/D1.
"""
from pathlib import Path
import sqlite3
import unittest
from datetime import datetime, timedelta, timezone

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "migrations-v2"


def build_db():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    for migration in sorted(MIGRATIONS.glob("[0-9][0-9][0-9][0-9]_*.sql")):
        db.executescript(migration.read_text(encoding="utf-8"))
    return db


class SchemaV2Tests(unittest.TestCase):
    def setUp(self):
        self.db = build_db()
        self.db.execute("""INSERT INTO users
          (id,public_id,username,full_name,password_hash,password_salt,created_at,updated_at)
          VALUES (1,'p-owner','101-owner','مالک آزمایشی','x','s','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
                 (2,'p-resident','101-resident','ساکن آزمایشی','x','s','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
                 (3,'p-manager','manager','مدیر آزمایشی','x','s','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')""")
        self.unit_id = self.db.execute("SELECT id FROM units WHERE code='101'").fetchone()[0]
        self.db.executemany("""INSERT INTO unit_memberships
          (unit_id,user_id,relation,valid_from,created_at)
          VALUES (?,?,?,'2026-01-01','2026-01-01T00:00:00Z')""",
          [(self.unit_id,1,'owner'),(self.unit_id,2,'resident')])

    def tearDown(self):
        self.db.close()

    def test_exactly_one_current_owner_and_resident(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO unit_memberships
              (unit_id,user_id,relation,valid_from,created_at)
              VALUES (?,3,'owner','2026-02-01','2026-02-01T00:00:00Z')""",(self.unit_id,))

    def test_historical_membership_periods_cannot_overlap(self):
        self.db.execute("""UPDATE unit_memberships SET valid_to='2026-03-01'
          WHERE unit_id=? AND relation='resident'""",(self.unit_id,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO unit_memberships
              (unit_id,user_id,relation,valid_from,valid_to,created_at)
              VALUES (?,3,'resident','2026-02-15','2026-04-01','2026-02-15T00:00:00Z')""",(self.unit_id,))

    def _charge_and_liability(self):
        fund_id = self.db.execute("SELECT id FROM funds WHERE code='monthly'").fetchone()[0]
        self.db.execute("INSERT INTO charges(fund_id,unit_id,period,base_amount,issued_at) VALUES(?,?,'2026-01',1000,'2026-01-01T00:00:00Z')",(fund_id,self.unit_id))
        charge_id = self.db.execute("SELECT id FROM charges").fetchone()[0]
        self.db.execute("""INSERT INTO charge_liabilities
          (charge_id,user_id,amount,period_start,period_end,created_at)
          VALUES (?,2,1000,'2026-01-01','2026-01-31','2026-01-01T00:00:00Z')""",(charge_id,))
        return fund_id, charge_id

    def test_liability_belongs_to_resident_for_period(self):
        fund_id, charge_id = self._charge_and_liability()
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO charge_liabilities
              (charge_id,user_id,amount,period_start,period_end,created_at)
              VALUES (?,1,1,'2026-01-01','2026-01-31','2026-01-01T00:00:00Z')""",(charge_id,))

    def test_partial_payment_allocation_is_supported_and_capped(self):
        fund_id, _ = self._charge_and_liability()
        self.db.execute("""INSERT INTO payments
          (fund_id,payer_user_id,unit_id,amount,method,paid_at,recorded_by,created_at)
          VALUES (?,2,?,400,'transfer','2026-01-10T00:00:00Z',3,'2026-01-10T00:00:00Z')""",(fund_id,self.unit_id))
        payment_id = self.db.execute("SELECT id FROM payments").fetchone()[0]
        liability_id = self.db.execute("SELECT id FROM charge_liabilities").fetchone()[0]
        self.db.execute("INSERT INTO payment_allocations(payment_id,liability_id,amount,created_at) VALUES(?,?,300,'2026-01-10T00:00:00Z')",(payment_id,liability_id))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO payment_allocations(payment_id,liability_id,amount,created_at) VALUES(?,?,200,'2026-01-10T00:00:00Z')",(payment_id,liability_id))
        allocated = self.db.execute("SELECT SUM(amount) FROM payment_allocations WHERE liability_id=?",(liability_id,)).fetchone()[0]
        self.assertEqual(allocated,300)

    def test_ledger_is_append_only(self):
        fund_id, _ = self._charge_and_liability()
        self.db.execute("""INSERT INTO ledger_entries
          (fund_id,subject_type,subject_id,entry_type,amount,ref_type,created_by,created_at)
          VALUES (?, 'user',2,'debit',1000,'manual',3,'2026-01-01T00:00:00Z')""",(fund_id,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE ledger_entries SET memo='tamper' WHERE id=1")

    def test_chair_cannot_be_delegated(self):
        chair_role = self.db.execute("SELECT id FROM roles WHERE code='chair'").fetchone()[0]
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO manager_delegations
              (delegator_user_id,delegator_role_id,delegate_user_id,created_at,updated_at)
              VALUES (3,?,2,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')""",(chair_role,))

    def test_login_throttle_schema_does_not_store_credentials(self):
        cols = {r[1] for r in self.db.execute("PRAGMA table_info(login_attempts)")}
        self.assertEqual(cols, {"id","identifier_key","ip_key","attempted_at","succeeded"})
        self.assertFalse({"password","password_hash","token","token_hash"} & cols)


    def test_v2_role_catalog_and_chair_are_not_assignable(self):
        roles = dict(self.db.execute("SELECT code,is_assignable FROM roles"))
        self.assertEqual(
            set(roles),
            {"chair", "board_member", "exec_manager", "finance_manager", "owner", "resident", "janitor"},
        )
        self.assertEqual(roles["chair"], 0)
        self.assertTrue(all(value == 1 for code, value in roles.items() if code != "chair"))

    def test_initial_password_defaults_match_staging_login_policy(self):
        columns = {
            row[1]: row for row in self.db.execute("PRAGMA table_info(users)")
        }
        self.assertEqual(str(columns["password_iterations"][4]), "100000")
        self.assertEqual(str(columns["must_change_password"][4]), "0")

    def test_sessions_require_hashed_tokens_and_revocation_fields(self):
        columns = {row[1] for row in self.db.execute("PRAGMA table_info(sessions)")}
        self.assertTrue({"token_hash", "issued_at", "expires_at", "revoked_at"} <= columns)
        self.assertNotIn("token", columns)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                """INSERT INTO sessions(user_id,token_hash,issued_at,expires_at)
                   VALUES(1,'short','2026-01-01T00:00:00Z','2026-01-02T00:00:00Z')"""
            )

    def test_permissions_are_resolved_through_role_catalog(self):
        role_id = self.db.execute("SELECT id FROM roles WHERE code='resident'").fetchone()[0]
        codes = {
            row[0] for row in self.db.execute(
                """SELECT p.code FROM role_permissions rp
                   JOIN permissions p ON p.id=rp.permission_id
                   WHERE rp.role_id=?""", (role_id,)
            )
        }
        self.assertIn("finance.self.read", codes)
        self.assertIn("finance.self.pay", codes)
        self.assertNotIn("finance.approve", codes)

    def test_bootstrap_grants_store_only_sha256_hashes(self):
        columns = {row[1] for row in self.db.execute("PRAGMA table_info(bootstrap_grants)")}
        self.assertIn("token_hash", columns)
        self.assertNotIn("token", columns)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                """INSERT INTO bootstrap_grants(token_hash,created_at,expires_at)
                   VALUES('raw-secret','2026-01-01T00:00:00Z','2026-01-02T00:00:00Z')"""
            )


    def test_bootstrap_grant_is_consumed_and_opens_first_chair_tenure(self):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        created_at = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        expires_at = (now + timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.db.execute("""INSERT INTO bootstrap_grants
          (token_hash,created_at,expires_at)
          VALUES (?, ?, ?)""", ("a" * 64, created_at, expires_at))
        grant_id = self.db.execute(
            "SELECT id FROM bootstrap_grants WHERE token_hash=?", ("a" * 64,)
        ).fetchone()[0]

        self.db.execute("""INSERT INTO chair_transfers
          (kind,to_user_id,bootstrap_grant_id,status,requested_by,requested_at)
          VALUES ('bootstrap',1,?,'pending',1,?)""", (grant_id, created_at))
        transfer_id = self.db.execute(
            "SELECT id FROM chair_transfers WHERE bootstrap_grant_id=?", (grant_id,)
        ).fetchone()[0]
        self.db.execute("""UPDATE chair_transfers
          SET status='completed',completed_at=? WHERE id=?""", (created_at, transfer_id))
        self.db.execute("""INSERT INTO chair_tenures
          (user_id,started_at,granted_by_transfer_id)
          VALUES (1,?,?)""", (created_at, transfer_id))

        grant = self.db.execute("""SELECT consumed_at,consumed_by_transfer_id
          FROM bootstrap_grants WHERE id=?""", (grant_id,)).fetchone()
        tenure = self.db.execute("""SELECT user_id,granted_by_transfer_id
          FROM chair_tenures WHERE ended_at IS NULL""").fetchone()
        self.assertEqual(grant, (created_at, transfer_id))
        self.assertEqual(tenure, (1, transfer_id))

        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO chair_transfers
              (kind,to_user_id,bootstrap_grant_id,status,requested_by,requested_at)
              VALUES ('bootstrap',1,?,'pending',1,?)""", (grant_id, created_at))


    def test_expired_bootstrap_grant_cannot_start_transfer(self):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        created_at = (now - timedelta(days=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
        expires_at = (now - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.db.execute("""INSERT INTO bootstrap_grants
          (token_hash,created_at,expires_at) VALUES(?,?,?)""",
          ("b" * 64, created_at, expires_at))
        grant_id = self.db.execute(
            "SELECT id FROM bootstrap_grants WHERE token_hash=?", ("b" * 64,)
        ).fetchone()[0]
        requested_at = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO chair_transfers
              (kind,to_user_id,bootstrap_grant_id,status,requested_by,requested_at)
              VALUES ('bootstrap',1,?,'pending',1,?)""", (grant_id, requested_at))

    def test_non_member_cannot_become_first_chair(self):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        created_at = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        expires_at = (now + timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.db.execute("""INSERT INTO bootstrap_grants
          (token_hash,created_at,expires_at) VALUES(?,?,?)""",
          ("c" * 64, created_at, expires_at))
        grant_id = self.db.execute(
            "SELECT id FROM bootstrap_grants WHERE token_hash=?", ("c" * 64,)
        ).fetchone()[0]
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO chair_transfers
              (kind,to_user_id,bootstrap_grant_id,status,requested_by,requested_at)
              VALUES ('bootstrap',3,?,'pending',3,?)""", (grant_id, created_at))


    def _open_initial_chair(self, now):
        created_at = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        expires_at = (now + timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.db.execute("""INSERT INTO bootstrap_grants
          (token_hash,created_at,expires_at) VALUES(?,?,?)""",
          ("d" * 64, created_at, expires_at))
        grant_id = self.db.execute(
            "SELECT id FROM bootstrap_grants WHERE token_hash=?", ("d" * 64,)
        ).fetchone()[0]
        self.db.execute("""INSERT INTO chair_transfers
          (kind,to_user_id,bootstrap_grant_id,status,requested_by,requested_at)
          VALUES ('bootstrap',1,?,'pending',1,?)""", (grant_id, created_at))
        transfer_id = self.db.execute(
            "SELECT id FROM chair_transfers WHERE bootstrap_grant_id=?", (grant_id,)
        ).fetchone()[0]
        self.db.execute("""UPDATE chair_transfers
          SET status='completed',completed_at=? WHERE id=?""", (created_at, transfer_id))
        self.db.execute("""INSERT INTO chair_tenures
          (user_id,started_at,granted_by_transfer_id) VALUES(1,?,?)""",
          (created_at, transfer_id))
        return created_at, self.db.execute(
            "SELECT id FROM chair_tenures WHERE ended_at IS NULL"
        ).fetchone()[0]

    def test_chair_succession_closes_old_tenure_and_opens_only_successor(self):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        created_at, old_tenure_id = self._open_initial_chair(now)
        requested_at = (now + timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        completed_at = (now + timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.db.execute("""INSERT INTO chair_transfers
          (kind,from_tenure_id,from_user_id,to_user_id,status,requested_by,requested_at)
          VALUES('succession',?,1,2,'pending',1,?)""", (old_tenure_id, requested_at))
        transfer_id = self.db.execute(
            "SELECT id FROM chair_transfers WHERE kind='succession'"
        ).fetchone()[0]
        self.db.execute("""UPDATE chair_transfers
          SET status='completed',completed_at=? WHERE id=?""", (completed_at, transfer_id))
        closed = self.db.execute(
            "SELECT ended_at,ended_by_transfer_id FROM chair_tenures WHERE id=?",
            (old_tenure_id,)
        ).fetchone()
        self.assertEqual(closed, (completed_at, transfer_id))
        self.db.execute("""INSERT INTO chair_tenures
          (user_id,started_at,granted_by_transfer_id) VALUES(2,?,?)""",
          (completed_at, transfer_id))
        active = self.db.execute(
            "SELECT user_id FROM chair_tenures WHERE ended_at IS NULL"
        ).fetchall()
        self.assertEqual(active, [(2,)])

    def test_succession_to_non_member_is_rejected(self):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        _, old_tenure_id = self._open_initial_chair(now)
        requested_at = (now + timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CHAIR_SUCCESSOR_NOT_ELIGIBLE"):
            self.db.execute("""INSERT INTO chair_transfers
              (kind,from_tenure_id,from_user_id,to_user_id,status,requested_by,requested_at)
              VALUES('succession',?,1,3,'pending',1,?)""", (old_tenure_id, requested_at))

    def test_succession_requires_the_current_chair_tenure(self):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        self._open_initial_chair(now)
        requested_at = (now + timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "ACTIVE_CHAIR_TENURE_NOT_FOUND"):
            self.db.execute("""INSERT INTO chair_transfers
              (kind,from_tenure_id,from_user_id,to_user_id,status,requested_by,requested_at)
              VALUES('succession',999,1,2,'pending',1,?)""", (requested_at,))


    def test_fund_opening_balances_are_per_fund_unique_and_immutable(self):
        monthly_id = self.db.execute(
            "SELECT id FROM funds WHERE code='monthly'"
        ).fetchone()[0]
        owner_id = self.db.execute(
            "SELECT id FROM funds WHERE code='owner'"
        ).fetchone()[0]
        self.db.execute("""INSERT INTO fund_cash_openings
          (fund_id,amount,effective_from,created_by,created_at)
          VALUES (?,2500000,'2026-01-01',3,'2026-01-01T00:00:00Z')""",
          (monthly_id,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""INSERT INTO fund_cash_openings
              (fund_id,amount,effective_from,created_by,created_at)
              VALUES (?,3000000,'2026-02-01',3,'2026-02-01T00:00:00Z')""",
              (monthly_id,))
        with self.assertRaisesRegex(sqlite3.IntegrityError, "FUND_OPENING_IMMUTABLE"):
            self.db.execute(
                "UPDATE fund_cash_openings SET amount=1 WHERE fund_id=?",
                (monthly_id,)
            )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "FUND_OPENING_IMMUTABLE"):
            self.db.execute(
                "DELETE FROM fund_cash_openings WHERE fund_id=?",
                (monthly_id,)
            )
        self.db.execute("""INSERT INTO fund_cash_openings
          (fund_id,amount,effective_from,created_by,created_at)
          VALUES (?,0,'2026-01-01',3,'2026-01-01T00:00:00Z')""",
          (owner_id,))
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM fund_cash_openings").fetchone()[0],
            2
        )


    def test_miscellaneous_cash_transactions_require_review_and_preserve_audit_fields(self):
        fund_id = self.db.execute(
            "SELECT id FROM funds WHERE code='monthly'"
        ).fetchone()[0]
        self.db.execute("""INSERT INTO fund_cash_transactions
          (fund_id,direction,title,amount,method,occurred_at,status,recorded_by,created_at)
          VALUES (?,'income','کمک آزمایشی',5000,'transfer','2026-01-10T10:00:00Z',
                  'recorded',3,'2026-01-10T10:00:00Z')""", (fund_id,))
        transaction_id = self.db.execute(
            "SELECT id FROM fund_cash_transactions"
        ).fetchone()[0]
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "UPDATE fund_cash_transactions SET amount=6000 WHERE id=?",
                (transaction_id,)
            )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "DELETE FROM fund_cash_transactions WHERE id=?",
                (transaction_id,)
            )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""UPDATE fund_cash_transactions
              SET status='verified',reviewed_by=3,reviewed_at='2026-01-11T00:00:00Z'
              WHERE id=?""", (transaction_id,))
        self.db.execute("""UPDATE fund_cash_transactions
          SET status='verified',reviewed_by=1,reviewed_at='2026-01-11T00:00:00Z'
          WHERE id=?""", (transaction_id,))
        self.assertEqual(
            self.db.execute(
                "SELECT status,amount,recorded_by,reviewed_by FROM fund_cash_transactions WHERE id=?",
                (transaction_id,)
            ).fetchone(),
            ("verified", 5000, 3, 1)
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
