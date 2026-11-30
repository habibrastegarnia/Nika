-- ===== BEGIN 0009_comms.sql =====
CREATE TABLE requests (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  body TEXT,
  category TEXT NOT NULL CHECK (category IN ('service','financial','complaint','other')),
  kind TEXT NOT NULL DEFAULT 'request' CHECK (kind IN ('request','suggestion')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','rejected')),
  response TEXT,
  unit_id INTEGER REFERENCES units(id) ON DELETE RESTRICT,
  assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
  board_requested INTEGER NOT NULL DEFAULT 0 CHECK (board_requested IN (0,1)),
  document_id INTEGER REFERENCES documents(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ix_requests_category ON requests(category,status,created_at);
CREATE INDEX ix_requests_user ON requests(user_id,created_at);
CREATE INDEX ix_requests_assigned ON requests(assigned_to,status);

CREATE TABLE notices (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  audience TEXT NOT NULL DEFAULT 'all',
  kind TEXT NOT NULL DEFAULT 'general',
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1))
);
CREATE INDEX ix_notices_audience_date ON notices(audience,created_at DESC);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  body TEXT NOT NULL,
  board_requested INTEGER NOT NULL DEFAULT 0 CHECK (board_requested IN (0,1)),
  board_approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  board_approved_at TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL,
  CHECK (sender_id<>recipient_id),
  CHECK ((board_approved_by IS NULL)=(board_approved_at IS NULL)),
  CHECK (board_approved_by IS NULL OR board_requested=1)
);
CREATE INDEX ix_messages_recipient ON messages(recipient_id,read_at,created_at);
CREATE INDEX ix_messages_sender ON messages(sender_id,created_at);
CREATE INDEX ix_messages_board_queue ON messages(board_requested,board_approved_at);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app','sms')),
  title TEXT NOT NULL,
  body TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_notifications_user ON notifications(user_id,read_at,created_at);
-- ===== END 0009_comms.sql =====

-- ===== BEGIN 0010_audit_backup.sql =====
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
-- ===== END 0010_audit_backup.sql =====

-- ===== BEGIN 0011_operational_workflows.sql =====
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
-- ===== END 0011_operational_workflows.sql =====

-- ===== BEGIN 0012_building_settings.sql =====
-- Migration 0012: editable building profile and unit attributes.
-- Keep this migration in the isolated v2 sequence; never run it against legacy D1.
-- The canonical 32 units are seeded by 0003; this adds only building metadata.
CREATE TABLE building_settings (
  id INTEGER PRIMARY KEY CHECK (id=1),
  building_name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  building_type TEXT NOT NULL DEFAULT 'mixed'
    CHECK (building_type IN ('residential','commercial','mixed')),
  floors INTEGER NOT NULL DEFAULT 8 CHECK (floors=8),
  units_per_floor INTEGER NOT NULL DEFAULT 4 CHECK (units_per_floor=4),
  notes TEXT NOT NULL DEFAULT '',
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO building_settings(id,building_name,address,building_type,floors,units_per_floor,notes,updated_at)
VALUES(1,'نیکا','','mixed',8,4,'',strftime('%Y-%m-%dT%H:%M:%SZ','now'));
-- ===== END 0012_building_settings.sql =====

-- ===== BEGIN 0013_expense_liabilities.sql =====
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
-- ===== END 0013_expense_liabilities.sql =====

-- ===== BEGIN 0014_expense_disbursements.sql =====
-- Actual cash disbursements for approved building expenses.
CREATE TABLE expense_disbursements (
  id INTEGER PRIMARY KEY,
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK(amount>0),
  method TEXT NOT NULL CHECK(method IN ('cash','card','transfer','other')),
  paid_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'recorded' CHECK(status IN ('recorded','verified','rejected')),
  recorded_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  verified_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  verified_at TEXT,
  override_reason TEXT,
  created_at TEXT NOT NULL,
  CHECK(status<>'verified' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)),
  CHECK(verified_by IS NULL OR verified_by<>recorded_by OR override_reason IS NOT NULL)
);
CREATE INDEX ix_expense_disbursements_expense ON expense_disbursements(expense_id,status);
CREATE INDEX ix_expense_disbursements_paid ON expense_disbursements(paid_at,status);

CREATE TRIGGER trg_expense_disbursement_requires_approved
BEFORE INSERT ON expense_disbursements
WHEN (SELECT status FROM expenses WHERE id=NEW.expense_id)<>'approved'
BEGIN SELECT RAISE(ABORT,'EXPENSE_NOT_APPROVED'); END;

CREATE TRIGGER trg_expense_disbursement_total_ins
BEFORE INSERT ON expense_disbursements
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM expense_disbursements
 WHERE expense_id=NEW.expense_id AND status<>'rejected'),0)
 > (SELECT total_amount FROM expenses WHERE id=NEW.expense_id)
BEGIN SELECT RAISE(ABORT,'DISBURSEMENT_EXCEEDS_EXPENSE'); END;

CREATE TRIGGER trg_expense_disbursement_total_upd
BEFORE UPDATE OF amount,expense_id,status ON expense_disbursements
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM expense_disbursements
 WHERE expense_id=NEW.expense_id AND id<>NEW.id AND status<>'rejected'),0)
 > (SELECT total_amount FROM expenses WHERE id=NEW.expense_id)
BEGIN SELECT RAISE(ABORT,'DISBURSEMENT_EXCEEDS_EXPENSE'); END;
-- ===== END 0014_expense_disbursements.sql =====

-- ===== BEGIN 0015_fund_cash_openings.sql =====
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
-- ===== END 0015_fund_cash_openings.sql =====

-- ===== BEGIN 0016_fund_cash_transactions.sql =====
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
-- ===== END 0016_fund_cash_transactions.sql =====
