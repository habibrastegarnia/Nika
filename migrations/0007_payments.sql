CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  fund_id INTEGER NOT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  payer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  unit_id INTEGER REFERENCES units(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','card','transfer','other')),
  paid_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded','verified','rejected')),
  recorded_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  verified_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  verified_at TEXT,
  override_reason TEXT,
  document_id INTEGER REFERENCES documents(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  CHECK (status<>'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)),
  CHECK (verified_by IS NULL OR verified_by<>recorded_by OR override_reason IS NOT NULL)
);
CREATE INDEX ix_payments_fund ON payments(fund_id,paid_at);
CREATE INDEX ix_payments_payer ON payments(payer_user_id,paid_at);

CREATE TABLE payment_allocations (
  id INTEGER PRIMARY KEY,
  payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  liability_id INTEGER NOT NULL REFERENCES charge_liabilities(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at TEXT NOT NULL
);
CREATE INDEX ix_alloc_payment ON payment_allocations(payment_id);
CREATE INDEX ix_alloc_liability ON payment_allocations(liability_id);

CREATE TRIGGER trg_alloc_payment_sum_ins
BEFORE INSERT ON payment_allocations
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM payment_allocations WHERE payment_id=NEW.payment_id),0)
 > (SELECT amount FROM payments WHERE id=NEW.payment_id)
BEGIN SELECT RAISE(ABORT,'ALLOCATION_EXCEEDS_PAYMENT'); END;

CREATE TRIGGER trg_alloc_liability_sum_ins
BEFORE INSERT ON payment_allocations
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM payment_allocations WHERE liability_id=NEW.liability_id),0)
 > (SELECT amount FROM charge_liabilities WHERE id=NEW.liability_id)
BEGIN SELECT RAISE(ABORT,'ALLOCATION_EXCEEDS_LIABILITY'); END;

CREATE TRIGGER trg_alloc_same_fund_ins
BEFORE INSERT ON payment_allocations
WHEN (SELECT fund_id FROM payments WHERE id=NEW.payment_id)
 <> (SELECT c.fund_id FROM charge_liabilities l JOIN charges c ON c.id=l.charge_id WHERE l.id=NEW.liability_id)
BEGIN SELECT RAISE(ABORT,'CROSS_FUND_ALLOCATION'); END;

CREATE TRIGGER trg_alloc_payment_sum_upd
BEFORE UPDATE ON payment_allocations
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM payment_allocations
                          WHERE payment_id=NEW.payment_id AND id<>NEW.id),0)
 > (SELECT amount FROM payments WHERE id=NEW.payment_id)
BEGIN SELECT RAISE(ABORT,'ALLOCATION_EXCEEDS_PAYMENT'); END;

CREATE TRIGGER trg_alloc_liability_sum_upd
BEFORE UPDATE ON payment_allocations
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM payment_allocations
                          WHERE liability_id=NEW.liability_id AND id<>NEW.id),0)
 > (SELECT amount FROM charge_liabilities WHERE id=NEW.liability_id)
BEGIN SELECT RAISE(ABORT,'ALLOCATION_EXCEEDS_LIABILITY'); END;

CREATE TRIGGER trg_alloc_same_fund_upd
BEFORE UPDATE ON payment_allocations
WHEN (SELECT fund_id FROM payments WHERE id=NEW.payment_id)
 <> (SELECT c.fund_id FROM charge_liabilities l JOIN charges c ON c.id=l.charge_id WHERE l.id=NEW.liability_id)
BEGIN SELECT RAISE(ABORT,'CROSS_FUND_ALLOCATION'); END;

CREATE TRIGGER trg_payment_amount_locked
BEFORE UPDATE OF amount,fund_id ON payments
WHEN EXISTS(SELECT 1 FROM payment_allocations WHERE payment_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'PAYMENT_LOCKED_BY_ALLOCATION'); END;

CREATE TRIGGER trg_liability_locked_after_allocation
BEFORE UPDATE ON charge_liabilities
WHEN EXISTS(SELECT 1 FROM payment_allocations WHERE liability_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'LIABILITY_LOCKED_BY_ALLOCATION'); END;
