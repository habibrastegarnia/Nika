CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  fund_id INTEGER NOT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  total_amount INTEGER NOT NULL CHECK (total_amount > 0),
  split_method TEXT NOT NULL CHECK (split_method IN ('equal','area','headcount','custom')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_approval','approved','rejected','cancelled')),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  override_reason TEXT,
  document_id INTEGER REFERENCES documents(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  CHECK (status<>'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK (approved_by IS NULL OR approved_by<>created_by OR override_reason IS NOT NULL)
);

CREATE TABLE expense_shares (
  id INTEGER PRIMARY KEY,
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE RESTRICT,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE RESTRICT,
  user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_expense_share_unit ON expense_shares(expense_id,unit_id);
CREATE INDEX ix_expense_share_unit ON expense_shares(unit_id);

CREATE TRIGGER trg_expense_share_sum_ins
BEFORE INSERT ON expense_shares
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM expense_shares WHERE expense_id=NEW.expense_id),0)
 > (SELECT total_amount FROM expenses WHERE id=NEW.expense_id)
BEGIN SELECT RAISE(ABORT,'SHARES_EXCEED_EXPENSE'); END;

CREATE TRIGGER trg_expense_share_sum_upd
BEFORE UPDATE ON expense_shares
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM expense_shares
                          WHERE expense_id=NEW.expense_id AND id<>NEW.id),0)
 > (SELECT total_amount FROM expenses WHERE id=NEW.expense_id)
BEGIN SELECT RAISE(ABORT,'SHARES_EXCEED_EXPENSE'); END;

CREATE TRIGGER trg_expense_approve_balance
BEFORE UPDATE OF status ON expenses
WHEN NEW.status='approved'
 AND COALESCE((SELECT SUM(amount) FROM expense_shares WHERE expense_id=NEW.id),0)<>NEW.total_amount
BEGIN SELECT RAISE(ABORT,'SHARES_DO_NOT_MATCH_EXPENSE'); END;

CREATE TRIGGER trg_expense_approved_immutable
BEFORE UPDATE OF total_amount,split_method,fund_id ON expenses
WHEN OLD.status='approved'
BEGIN SELECT RAISE(ABORT,'APPROVED_EXPENSE_IMMUTABLE'); END;

CREATE TRIGGER trg_expense_approved_no_reopen
BEFORE UPDATE OF status ON expenses
WHEN OLD.status='approved' AND NEW.status<>'approved'
BEGIN SELECT RAISE(ABORT,'APPROVED_EXPENSE_STATUS_LOCKED'); END;

CREATE TRIGGER trg_expense_share_locked_ins
BEFORE INSERT ON expense_shares
WHEN (SELECT status FROM expenses WHERE id=NEW.expense_id)='approved'
BEGIN SELECT RAISE(ABORT,'EXPENSE_SHARES_LOCKED'); END;

CREATE TRIGGER trg_expense_share_locked_upd
BEFORE UPDATE ON expense_shares
WHEN (SELECT status FROM expenses WHERE id=OLD.expense_id)='approved'
BEGIN SELECT RAISE(ABORT,'EXPENSE_SHARES_LOCKED'); END;

CREATE TRIGGER trg_expense_share_locked_del
BEFORE DELETE ON expense_shares
WHEN (SELECT status FROM expenses WHERE id=OLD.expense_id)='approved'
BEGIN SELECT RAISE(ABORT,'EXPENSE_SHARES_LOCKED'); END;
