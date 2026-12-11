-- Migration 0011: operational workflows required by the Nika application.
-- Fresh v2 schema only. Apply after 0010 on a disposable, dedicated staging database.
-- This migration does not alter or upgrade any legacy database.

-- Effective-dated charge policy: monthly due day and ownership due date are stored
-- alongside each rate, so old policies remain reproducible.
ALTER TABLE fund_rates ADD COLUMN due_day INTEGER
  CHECK (due_day IS NULL OR due_day BETWEEN 1 AND 31);
ALTER TABLE fund_rates ADD COLUMN due_date TEXT;

-- Failed-login throttling. Store normalized identifiers and timestamps only;
-- never store passwords, password hashes, session tokens or bootstrap secrets here.
CREATE TABLE login_attempts (
  id INTEGER PRIMARY KEY,
  identifier_key TEXT NOT NULL,
  ip_key TEXT,
  attempted_at TEXT NOT NULL,
  succeeded INTEGER NOT NULL DEFAULT 0 CHECK (succeeded IN (0,1))
);
CREATE INDEX ix_login_attempts_identifier ON login_attempts(identifier_key,attempted_at);
CREATE INDEX ix_login_attempts_ip ON login_attempts(ip_key,attempted_at);

-- Official Iranian calendar cache; the source payload is replaceable by year.
CREATE TABLE official_calendar_cache (
  year INTEGER PRIMARY KEY,
  items_json TEXT NOT NULL,
  data_version TEXT,
  source_url TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Building calendar events. Recurrence is explicit and bounded; event occurrences
-- can be materialized for reminders without rewriting the original event.
CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT,
  event_date TEXT NOT NULL,
  event_time TEXT,
  recurrence TEXT NOT NULL DEFAULT 'none'
    CHECK (recurrence IN ('none','daily','weekly','monthly','yearly')),
  recurrence_until TEXT,
  audience TEXT NOT NULL DEFAULT 'all',
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  CHECK (recurrence='none' OR recurrence_until IS NOT NULL)
);
CREATE INDEX ix_events_date ON events(event_date,is_active);

CREATE TABLE event_occurrences (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  occurrence_date TEXT NOT NULL,
  occurrence_time TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(event_id,occurrence_date,occurrence_time)
);
CREATE INDEX ix_event_occurrences_date ON event_occurrences(occurrence_date,occurrence_time);

-- Explicit, revocable delegation of an assignable management responsibility.
-- Chair authority itself is never delegated by this table.
CREATE TABLE manager_delegations (
  id INTEGER PRIMARY KEY,
  delegator_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  delegator_role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  delegate_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (delegator_user_id<>delegate_user_id),
  UNIQUE(delegator_user_id,delegator_role_id)
);
CREATE INDEX ix_delegations_delegate ON manager_delegations(delegate_user_id,enabled);

-- Two-stage expense request workflow. Final approval produces a normal expense
-- record in expenses/expense_shares; request history remains immutable evidence.
CREATE TABLE expense_request_sequences (
  id INTEGER PRIMARY KEY CHECK (id=1),
  next_value INTEGER NOT NULL CHECK (next_value>0)
);
INSERT INTO expense_request_sequences(id,next_value) VALUES(1,1);

CREATE TABLE expense_requests (
  id INTEGER PRIMARY KEY,
  reference_no TEXT NOT NULL UNIQUE,
  fund_id INTEGER NOT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  category TEXT,
  amount INTEGER NOT NULL CHECK (amount>0),
  document_title TEXT NOT NULL,
  document_date TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_finance'
    CHECK (status IN ('pending_finance','revision_finance','pending_chair','revision_chair','finalized','cancelled')),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  finalized_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  finalized_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK ((status='finalized')=(finalized_at IS NOT NULL))
);
CREATE INDEX ix_expense_requests_status ON expense_requests(status,created_at);
CREATE INDEX ix_expense_requests_creator ON expense_requests(created_by,created_at);

CREATE TABLE expense_request_versions (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES expense_requests(id) ON DELETE RESTRICT,
  version_no INTEGER NOT NULL CHECK (version_no>0),
  snapshot TEXT NOT NULL,
  changed_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(request_id,version_no)
);

CREATE TABLE expense_request_history (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES expense_requests(id) ON DELETE RESTRICT,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  stage TEXT NOT NULL CHECK (stage IN ('executive','finance','chair')),
  action TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX ix_expense_request_history_actor ON expense_request_history(request_id,actor_id,stage);

CREATE TABLE expense_request_files (
  id INTEGER PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES expense_requests(id) ON DELETE RESTRICT,
  version_no INTEGER NOT NULL,
  document_id INTEGER REFERENCES documents(id) ON DELETE RESTRICT,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
  size INTEGER NOT NULL CHECK (size>0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  FOREIGN KEY(request_id,version_no) REFERENCES expense_request_versions(request_id,version_no) ON DELETE RESTRICT,
  CHECK (document_id IS NOT NULL)
);
CREATE INDEX ix_expense_request_files_version ON expense_request_files(request_id,version_no);

-- Building rules and board resolutions referenced by the existing application.
CREATE TABLE rules (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE resolutions (
  id INTEGER PRIMARY KEY,
  meeting_date TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','cancelled')),
  responsible_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  due_date TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ix_resolutions_status ON resolutions(status,due_date);


-- Delegation is limited to the three assignable management responsibilities.
-- The chair's constitutional authority is tenure-based and cannot be delegated.
CREATE TRIGGER trg_delegation_role_allowed_ins
BEFORE INSERT ON manager_delegations
WHEN (SELECT code FROM roles WHERE id=NEW.delegator_role_id)
     NOT IN ('board_member','exec_manager','finance_manager')
BEGIN SELECT RAISE(ABORT,'DELEGATION_ROLE_NOT_ALLOWED'); END;

CREATE TRIGGER trg_delegation_role_allowed_upd
BEFORE UPDATE OF delegator_role_id,delegator_user_id,delegate_user_id ON manager_delegations
WHEN (SELECT code FROM roles WHERE id=NEW.delegator_role_id)
     NOT IN ('board_member','exec_manager','finance_manager')
BEGIN SELECT RAISE(ABORT,'DELEGATION_ROLE_NOT_ALLOWED'); END;

CREATE TRIGGER trg_delegation_users_active_ins
BEFORE INSERT ON manager_delegations
WHEN NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.delegator_user_id AND status='active')
  OR NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.delegate_user_id AND status='active')
BEGIN SELECT RAISE(ABORT,'DELEGATION_USER_INACTIVE'); END;
