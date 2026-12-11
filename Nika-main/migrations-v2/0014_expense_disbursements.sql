-- Actual cash disbursements for approved building expenses.
CREATE TABLE expense_disbursements (
  id INTEGER PRIMARY KEY,
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK(amount>0),
  method TEXT NOT NULL CHECK(method IN ('cash','card','transfer','other')),
  paid_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'recorded' CHECK(status IN ('recorded','verified','rejected')),
  recorded_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  verified_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  verified_at TEXT,
  override_reason TEXT,
  created_at TEXT NOT NULL,
  CHECK(status<>'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)),
  CHECK(verified_by IS NULL OR verified_by<>recorded_by OR override_reason IS NOT NULL)
);
CREATE INDEX ix_expense_disbursements_expense ON expense_disbursements(expense_id,status);
CREATE INDEX ix_expense_disbursements_paid ON expense_disbursements(paid_at,status);

CREATE TRIGGER trg_expense_disbursement_requires_approved
BEFORE INSERT ON expense_disbursements
WHEN (SELECT status FROM expenses WHERE id=NEW.expense_id)<>'approved'
BEGIN SELECT RAISE(ABORT,'EXPENSE_NOT_APPROVED'); END;

CREATE TRIGGER trg_expense_disbursement_total_ins
BEFORE INSERT ON expense_disbursements
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM expense_disbursements
 WHERE expense_id=NEW.expense_id AND status<>'rejected'),0)
 > (SELECT total_amount FROM expenses WHERE id=NEW.expense_id)
BEGIN SELECT RAISE(ABORT,'DISBURSEMENT_EXCEEDS_EXPENSE'); END;

CREATE TRIGGER trg_expense_disbursement_total_upd
BEFORE UPDATE OF amount,expense_id,status ON expense_disbursements
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM expense_disbursements
 WHERE expense_id=NEW.expense_id AND id<>NEW.id AND status<>'rejected'),0)
 > (SELECT total_amount FROM expenses WHERE id=NEW.expense_id)
BEGIN SELECT RAISE(ABORT,'DISBURSEMENT_EXCEEDS_EXPENSE'); END;
