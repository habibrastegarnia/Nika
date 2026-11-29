CREATE TABLE ledger_entries (
  id INTEGER PRIMARY KEY,
  fund_id INTEGER NOT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('user','unit')),
  subject_id INTEGER NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('debit','credit','correction')),
  amount INTEGER NOT NULL CHECK (amount <> 0),
  ref_type TEXT NOT NULL CHECK (ref_type IN ('charge_liability','payment','expense_share','manual')),
  ref_id INTEGER,
  correction_of_id INTEGER REFERENCES ledger_entries(id) ON DELETE RESTRICT,
  memo TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  CHECK ((entry_type='correction')=(correction_of_id IS NOT NULL))
);
CREATE INDEX ix_ledger_subject ON ledger_entries(fund_id,subject_type,subject_id,created_at);
CREATE INDEX ix_ledger_ref ON ledger_entries(ref_type,ref_id);

CREATE TRIGGER trg_ledger_no_update BEFORE UPDATE ON ledger_entries
BEGIN SELECT RAISE(ABORT,'LEDGER_APPEND_ONLY'); END;
CREATE TRIGGER trg_ledger_no_delete BEFORE DELETE ON ledger_entries
BEGIN SELECT RAISE(ABORT,'LEDGER_APPEND_ONLY'); END;
