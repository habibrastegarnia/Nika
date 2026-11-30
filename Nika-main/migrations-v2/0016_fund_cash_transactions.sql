-- Miscellaneous cash receipts and withdrawals, separate from charge payments
-- and approved-expense disbursements. Finance managers record; chair reviews.
CREATE TABLE fund_cash_transactions (
  id INTEGER PRIMARY KEY,
  fund_id INTEGER NOT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  direction TEXT NOT NULL CHECK(direction IN ('income','withdrawal')),
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 3 AND 160),
  amount INTEGER NOT NULL CHECK(amount>0),
  method TEXT NOT NULL CHECK(method IN ('cash','card','transfer','other')),
  occurred_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'recorded' CHECK(status IN ('recorded','verified','rejected')),
  recorded_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TEXT,
  rejection_reason TEXT,
  created_at TEXT NOT NULL,
  CHECK(status='recorded' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  CHECK(status<>'rejected' OR length(trim(COALESCE(rejection_reason,''))) BETWEEN 3 AND 500),
  CHECK(reviewed_by IS NULL OR reviewed_by<>recorded_by)
);
CREATE INDEX ix_fund_cash_transactions_fund_date
  ON fund_cash_transactions(fund_id,direction,occurred_at,status);
CREATE INDEX ix_fund_cash_transactions_status
  ON fund_cash_transactions(status,created_at);

CREATE TRIGGER trg_fund_cash_transactions_details_immutable
BEFORE UPDATE OF fund_id,direction,title,amount,method,occurred_at,recorded_by,created_at
ON fund_cash_transactions
BEGIN SELECT RAISE(ABORT,'CASH_TRANSACTION_IMMUTABLE'); END;

CREATE TRIGGER trg_fund_cash_transactions_review_once
BEFORE UPDATE ON fund_cash_transactions
WHEN OLD.status<>'recorded' OR NEW.status NOT IN ('verified','rejected')
  OR NEW.reviewed_by IS NULL OR NEW.reviewed_at IS NULL
BEGIN SELECT RAISE(ABORT,'CASH_TRANSACTION_REVIEW_INVALID'); END;

CREATE TRIGGER trg_fund_cash_transactions_no_delete
BEFORE DELETE ON fund_cash_transactions
BEGIN SELECT RAISE(ABORT,'CASH_TRANSACTION_IMMUTABLE'); END;
