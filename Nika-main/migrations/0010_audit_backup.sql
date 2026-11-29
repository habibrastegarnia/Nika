CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  before_json TEXT,
  after_json TEXT,
  ip TEXT,
  request_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_audit_actor ON audit_logs(actor_id,created_at);
CREATE INDEX ix_audit_entity ON audit_logs(entity,entity_id);

CREATE TRIGGER trg_audit_no_update
BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT,'AUDIT_APPEND_ONLY'); END;

CREATE TRIGGER trg_audit_no_delete
BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT,'AUDIT_APPEND_ONLY'); END;

CREATE TABLE backup_runs (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('running','success','failed')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  byte_size INTEGER CHECK (byte_size IS NULL OR byte_size>=0),
  storage_key TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  error TEXT,
  CHECK (status='running' OR finished_at IS NOT NULL)
);
CREATE INDEX ix_backup_runs_status ON backup_runs(status,started_at DESC);
