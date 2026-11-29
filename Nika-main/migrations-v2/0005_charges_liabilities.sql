CREATE TABLE charges (
  id INTEGER PRIMARY KEY,
  fund_id INTEGER NOT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE RESTRICT,
  period TEXT NOT NULL CHECK (period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  rate_id INTEGER REFERENCES fund_rates(id) ON DELETE RESTRICT,
  base_amount INTEGER NOT NULL CHECK (base_amount > 0),
  issued_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  issued_at TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_charges_period ON charges(unit_id,fund_id,period);
CREATE INDEX ix_charges_fund_period ON charges(fund_id,period);

CREATE TABLE charge_liabilities (
  id INTEGER PRIMARY KEY,
  charge_id INTEGER NOT NULL REFERENCES charges(id) ON DELETE RESTRICT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK (amount > 0),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (period_end >= period_start)
);
CREATE INDEX ix_liability_user ON charge_liabilities(user_id,charge_id);
CREATE INDEX ix_liability_charge ON charge_liabilities(charge_id);

CREATE TRIGGER trg_liability_membership_ins
BEFORE INSERT ON charge_liabilities
WHEN NOT EXISTS (
 SELECT 1 FROM charges c JOIN funds f ON f.id=c.fund_id
 JOIN unit_memberships m ON m.unit_id=c.unit_id AND m.relation=f.liable_relation
  AND m.user_id=NEW.user_id AND m.valid_from<=NEW.period_end
  AND (m.valid_to IS NULL OR m.valid_to>NEW.period_start)
 WHERE c.id=NEW.charge_id
)
BEGIN SELECT RAISE(ABORT,'LIABLE_USER_NOT_MEMBER_IN_PERIOD'); END;

CREATE TRIGGER trg_liability_sum_ins
BEFORE INSERT ON charge_liabilities
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM charge_liabilities WHERE charge_id=NEW.charge_id),0)
 > (SELECT base_amount FROM charges WHERE id=NEW.charge_id)
BEGIN SELECT RAISE(ABORT,'LIABILITY_SUM_EXCEEDS_CHARGE'); END;

CREATE TRIGGER trg_liability_membership_upd
BEFORE UPDATE ON charge_liabilities
WHEN NOT EXISTS (
 SELECT 1 FROM charges c JOIN funds f ON f.id=c.fund_id
 JOIN unit_memberships m ON m.unit_id=c.unit_id AND m.relation=f.liable_relation
  AND m.user_id=NEW.user_id AND m.valid_from<=NEW.period_end
  AND (m.valid_to IS NULL OR m.valid_to>NEW.period_start)
 WHERE c.id=NEW.charge_id
)
BEGIN SELECT RAISE(ABORT,'LIABLE_USER_NOT_MEMBER_IN_PERIOD'); END;

CREATE TRIGGER trg_liability_sum_upd
BEFORE UPDATE ON charge_liabilities
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM charge_liabilities
                          WHERE charge_id=NEW.charge_id AND id<>NEW.id),0)
 > (SELECT base_amount FROM charges WHERE id=NEW.charge_id)
BEGIN SELECT RAISE(ABORT,'LIABILITY_SUM_EXCEEDS_CHARGE'); END;
