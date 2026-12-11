-- One immutable opening cash balance for each fund.
CREATE TABLE fund_cash_openings (
  id INTEGER PRIMARY KEY,
  fund_id INTEGER NOT NULL UNIQUE REFERENCES funds(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK(amount>=0),
  effective_from TEXT NOT NULL CHECK(
    length(effective_from)=10 AND date(effective_from) IS NOT NULL
    AND date(effective_from)=effective_from
  ),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TRIGGER trg_fund_cash_openings_no_update
BEFORE UPDATE ON fund_cash_openings
BEGIN SELECT RAISE(ABORT,'FUND_OPENING_IMMUTABLE'); END;

CREATE TRIGGER trg_fund_cash_openings_no_delete
BEFORE DELETE ON fund_cash_openings
BEGIN SELECT RAISE(ABORT,'FUND_OPENING_IMMUTABLE'); END;
