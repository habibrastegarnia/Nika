-- Expense liabilities and payment allocations for the isolated v2 schema.
CREATE TABLE expense_liabilities (
  id INTEGER PRIMARY KEY,
  expense_share_id INTEGER NOT NULL UNIQUE REFERENCES expense_shares(id) ON DELETE RESTRICT,
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE RESTRICT,
  fund_id INTEGER NOT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK(amount>0),
  created_at TEXT NOT NULL
);
CREATE INDEX ix_expense_liabilities_user ON expense_liabilities(user_id,fund_id);
CREATE TABLE expense_payment_allocations (
  id INTEGER PRIMARY KEY,
  payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  expense_liability_id INTEGER NOT NULL REFERENCES expense_liabilities(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK(amount>0),
  created_at TEXT NOT NULL,
  UNIQUE(payment_id,expense_liability_id)
);
CREATE INDEX ix_expense_payment_alloc_payment ON expense_payment_allocations(payment_id);
CREATE INDEX ix_expense_payment_alloc_liability ON expense_payment_allocations(expense_liability_id);
CREATE TRIGGER trg_expense_alloc_payment_sum_ins
BEFORE INSERT ON expense_payment_allocations
WHEN NEW.amount
 + COALESCE((SELECT SUM(amount) FROM payment_allocations WHERE payment_id=NEW.payment_id),0)
 + COALESCE((SELECT SUM(amount) FROM expense_payment_allocations WHERE payment_id=NEW.payment_id),0)
 > (SELECT amount FROM payments WHERE id=NEW.payment_id)
BEGIN SELECT RAISE(ABORT,'ALLOCATION_EXCEEDS_PAYMENT'); END;
CREATE TRIGGER trg_expense_alloc_liability_sum_ins
BEFORE INSERT ON expense_payment_allocations
WHEN NEW.amount + COALESCE((SELECT SUM(amount) FROM expense_payment_allocations WHERE expense_liability_id=NEW.expense_liability_id),0)
 > (SELECT amount FROM expense_liabilities WHERE id=NEW.expense_liability_id)
BEGIN SELECT RAISE(ABORT,'ALLOCATION_EXCEEDS_EXPENSE_LIABILITY'); END;
CREATE TRIGGER trg_expense_alloc_same_fund_ins
BEFORE INSERT ON expense_payment_allocations
WHEN (SELECT fund_id FROM payments WHERE id=NEW.payment_id)
 <> (SELECT fund_id FROM expense_liabilities WHERE id=NEW.expense_liability_id)
BEGIN SELECT RAISE(ABORT,'CROSS_FUND_ALLOCATION'); END;
CREATE TRIGGER trg_expense_alloc_same_payer_ins
BEFORE INSERT ON expense_payment_allocations
WHEN (SELECT payer_user_id FROM payments WHERE id=NEW.payment_id)
 <> (SELECT user_id FROM expense_liabilities WHERE id=NEW.expense_liability_id)
BEGIN SELECT RAISE(ABORT,'CROSS_PAYER_ALLOCATION'); END;
