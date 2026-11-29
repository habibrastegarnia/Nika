CREATE TABLE funds (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (code IN ('monthly','owner')),
  title TEXT NOT NULL,
  liable_relation TEXT NOT NULL CHECK (liable_relation IN ('owner','resident')),
  default_split_method TEXT NOT NULL DEFAULT 'equal'
    CHECK (default_split_method IN ('equal','area','headcount','custom')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

CREATE TABLE fund_rates (
  id INTEGER PRIMARY KEY,
  fund_id INTEGER NOT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  amount_per_unit INTEGER NOT NULL CHECK (amount_per_unit > 0),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE INDEX ix_fund_rates ON fund_rates(fund_id,valid_from);

CREATE TRIGGER trg_fund_rate_overlap_ins
BEFORE INSERT ON fund_rates
WHEN EXISTS (
 SELECT 1 FROM fund_rates f
 WHERE f.fund_id=NEW.fund_id
 AND (f.valid_to IS NULL OR f.valid_to>NEW.valid_from)
 AND (NEW.valid_to IS NULL OR f.valid_from<NEW.valid_to)
)
BEGIN SELECT RAISE(ABORT,'FUND_RATE_PERIOD_OVERLAP'); END;

CREATE TRIGGER trg_fund_rate_overlap_upd
BEFORE UPDATE ON fund_rates
WHEN EXISTS (
 SELECT 1 FROM fund_rates f
 WHERE f.id<>NEW.id AND f.fund_id=NEW.fund_id
 AND (f.valid_to IS NULL OR f.valid_to>NEW.valid_from)
 AND (NEW.valid_to IS NULL OR f.valid_from<NEW.valid_to)
)
BEGIN SELECT RAISE(ABORT,'FUND_RATE_PERIOD_OVERLAP'); END;

INSERT INTO funds(code,title,liable_relation,default_split_method) VALUES
 ('monthly','صندوق شارژ ماهانه','resident','equal'),
 ('owner','صندوق شارژ مالکانه','owner','equal');
