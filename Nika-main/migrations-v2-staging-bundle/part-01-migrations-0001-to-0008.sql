-- ===== BEGIN 0001_identity.sql =====
-- Nika isolated staging schema
-- Migration 0001: identity, permissions, chair bootstrap and succession.
-- No application secrets or bootstrap tokens are stored in this migration.

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_iterations INTEGER NOT NULL DEFAULT 100000 CHECK (password_iterations >= 100000),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX ix_users_username_status ON users(username,status);

CREATE TABLE roles (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (code IN ('chair','board_member','exec_manager','finance_manager','owner','resident','janitor')),
  title TEXT NOT NULL,
  is_assignable INTEGER NOT NULL DEFAULT 1 CHECK (is_assignable IN (0,1))
);

CREATE TABLE permissions (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL
);

CREATE TABLE role_permissions (
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

-- Bootstrap grants contain only SHA-256 hashes. Raw one-time secrets stay outside D1.
CREATE TABLE bootstrap_grants (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE
    CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  consumed_by_transfer_id INTEGER UNIQUE,
  CHECK (expires_at > created_at),
  CHECK ((consumed_at IS NULL) = (consumed_by_transfer_id IS NULL))
);

-- from_tenure_id intentionally has no FK to avoid a circular FK dependency.
-- consumed_by_transfer_id intentionally has no FK for the same reason.
CREATE TABLE chair_transfers (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('bootstrap','succession')),
  from_tenure_id INTEGER,
  from_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  to_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  bootstrap_grant_id INTEGER REFERENCES bootstrap_grants(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','cancelled')),
  requested_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  requested_at TEXT NOT NULL,
  completed_at TEXT,
  ip TEXT,
  CHECK (from_user_id IS NULL OR from_user_id <> to_user_id),
  CHECK (status <> 'completed' OR completed_at IS NOT NULL),
  CHECK (
    (kind = 'bootstrap' AND from_tenure_id IS NULL AND from_user_id IS NULL AND bootstrap_grant_id IS NOT NULL)
    OR
    (kind = 'succession' AND from_tenure_id IS NOT NULL AND from_user_id IS NOT NULL AND bootstrap_grant_id IS NULL)
  )
);
CREATE UNIQUE INDEX ux_chair_transfer_pending ON chair_transfers(status) WHERE status = 'pending';
CREATE UNIQUE INDEX ux_chair_bootstrap_once ON chair_transfers(kind)
  WHERE kind = 'bootstrap' AND status IN ('pending','completed');

CREATE TABLE chair_tenures (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  granted_by_transfer_id INTEGER NOT NULL REFERENCES chair_transfers(id) ON DELETE RESTRICT,
  ended_by_transfer_id INTEGER REFERENCES chair_transfers(id) ON DELETE RESTRICT,
  CHECK (ended_at IS NULL OR ended_at > started_at),
  CHECK ((ended_at IS NULL) = (ended_by_transfer_id IS NULL))
);
CREATE UNIQUE INDEX ux_chair_tenure_single_active ON chair_tenures((1)) WHERE ended_at IS NULL;
CREATE INDEX ix_chair_tenures_user ON chair_tenures(user_id, started_at);

CREATE TABLE user_roles (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  granted_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  CHECK (revoked_at IS NULL OR revoked_at > granted_at)
);
CREATE UNIQUE INDEX ux_user_roles_active ON user_roles(user_id, role_id) WHERE revoked_at IS NULL;
CREATE INDEX ix_user_roles_user ON user_roles(user_id, revoked_at);

CREATE TABLE sessions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE
    CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  ip TEXT,
  user_agent TEXT,
  CHECK (expires_at > issued_at)
);
CREATE INDEX ix_sessions_user ON sessions(user_id, expires_at);

INSERT INTO roles (code,title,is_assignable) VALUES
 ('chair','رئیس هیئت‌مدیره',0),
 ('board_member','عضو هیئت‌مدیره',1),
 ('exec_manager','مدیر اجرایی',1),
 ('finance_manager','مدیر مالی',1),
 ('owner','مالک واحد',1),
 ('resident','ساکن واحد',1),
 ('janitor','سرایدار',1);

INSERT INTO permissions (code,title) VALUES
 ('notices.read','مشاهده اطلاعیه‌ها'),
 ('notices.manage','مدیریت و انتشار اطلاعیه‌ها'),
 ('requests.create','ثبت درخواست و پیشنهاد'),
 ('requests.manage','مدیریت درخواست‌ها'),
 ('messages.use','استفاده از صندوق پیام'),
 ('messages.manage','مدیریت پیام‌ها'),
 ('finance.self.read','مشاهده وضعیت مالی شخصی'),
 ('finance.self.pay','ثبت پرداخت شخصی'),
 ('finance.view','مشاهده امور مالی ساختمان'),
 ('finance.record','ثبت عملیات مالی'),
 ('finance.approve','تأیید عملیات مالی'),
 ('finance.settings','تنظیمات مالی'),
 ('expenses.create','ثبت هزینه'),
 ('expenses.approve','تأیید هزینه'),
 ('units.read','مشاهده واحدها'),
 ('units.manage','مدیریت واحدها'),
 ('users.read','مشاهده کاربران'),
 ('users.manage','مدیریت کاربران'),
 ('roles.assign','تخصیص نقش‌ها'),
 ('reports.view','مشاهده گزارش‌ها'),
 ('audit.view','مشاهده سوابق ممیزی'),
 ('system.settings','تنظیمات سامانه'),
 ('backup','مدیریت پشتیبان‌گیری');

-- The chair receives the complete permission set. Chair authority itself is determined
-- by the active chair_tenures row, not by an assignable user_roles record.
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code='chair';

INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code IN (
 'notices.read','requests.create','messages.use','finance.self.read','finance.self.pay',
 'finance.view','units.read','users.read','reports.view'
) WHERE r.code='board_member';

INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code IN (
 'notices.read','notices.manage','requests.create','requests.manage','messages.use','messages.manage',
 'finance.self.read','finance.self.pay','finance.view','finance.record','expenses.create',
 'units.read','units.manage','users.read','users.manage','reports.view'
) WHERE r.code='exec_manager';

INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code IN (
 'notices.read','requests.create','messages.use','finance.self.read','finance.self.pay',
 'finance.view','finance.record','finance.approve','finance.settings','expenses.create',
 'expenses.approve','units.read','users.read','reports.view'
) WHERE r.code='finance_manager';

INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code IN (
 'notices.read','requests.create','messages.use','finance.self.read','finance.self.pay','units.read'
) WHERE r.code IN ('owner','resident');

INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code IN (
 'notices.read','requests.create','requests.manage','messages.use','units.read'
) WHERE r.code='janitor';

-- Only explicitly assignable roles may be granted through user_roles.
CREATE TRIGGER trg_user_roles_assignable
BEFORE INSERT ON user_roles
WHEN (SELECT is_assignable FROM roles WHERE id=NEW.role_id) <> 1
BEGIN SELECT RAISE(ABORT,'ROLE_NOT_ASSIGNABLE'); END;

CREATE TRIGGER trg_user_roles_no_chair_update
BEFORE UPDATE OF role_id,user_id ON user_roles
WHEN (SELECT code FROM roles WHERE id=OLD.role_id)='chair'
  OR (SELECT code FROM roles WHERE id=NEW.role_id)='chair'
BEGIN SELECT RAISE(ABORT,'CHAIR_ROLE_IS_TENURE_BASED'); END;

-- Bootstrap transfer must point to the exact unconsumed, unexpired grant.
CREATE TRIGGER trg_ct_bootstrap_grant_valid
BEFORE INSERT ON chair_transfers
WHEN NEW.kind='bootstrap' AND NOT EXISTS (
 SELECT 1 FROM bootstrap_grants g
 WHERE g.id=NEW.bootstrap_grant_id AND g.consumed_at IS NULL
   AND g.expires_at > strftime('%Y-%m-%dT%H:%M:%SZ','now')
)
BEGIN SELECT RAISE(ABORT,'BOOTSTRAP_GRANT_NOT_FOUND'); END;

CREATE TRIGGER trg_ct_succession_valid
BEFORE INSERT ON chair_transfers
WHEN NEW.kind='succession' AND NOT EXISTS (
 SELECT 1 FROM chair_tenures t
 WHERE t.id=NEW.from_tenure_id AND t.user_id=NEW.from_user_id AND t.ended_at IS NULL
)
BEGIN SELECT RAISE(ABORT,'ACTIVE_CHAIR_TENURE_NOT_FOUND'); END;

CREATE TRIGGER trg_ct_must_start_pending
BEFORE INSERT ON chair_transfers
WHEN NEW.status <> 'pending'
BEGIN SELECT RAISE(ABORT,'CHAIR_TRANSFER_MUST_START_PENDING'); END;

CREATE TRIGGER trg_ct_terminal
BEFORE UPDATE OF status ON chair_transfers
WHEN OLD.status IN ('completed','cancelled') AND NEW.status<>OLD.status
BEGIN SELECT RAISE(ABORT,'CHAIR_TRANSFER_TERMINAL'); END;

CREATE TRIGGER trg_ct_immutable
BEFORE UPDATE OF kind,from_tenure_id,from_user_id,to_user_id,bootstrap_grant_id,requested_by,requested_at
ON chair_transfers
WHEN OLD.kind IS NOT NEW.kind OR OLD.from_tenure_id IS NOT NEW.from_tenure_id
 OR OLD.from_user_id IS NOT NEW.from_user_id OR OLD.to_user_id IS NOT NEW.to_user_id
 OR OLD.bootstrap_grant_id IS NOT NEW.bootstrap_grant_id
 OR OLD.requested_by IS NOT NEW.requested_by OR OLD.requested_at IS NOT NEW.requested_at
BEGIN SELECT RAISE(ABORT,'CHAIR_TRANSFER_IMMUTABLE'); END;

CREATE TRIGGER trg_ct_bootstrap_complete_valid
BEFORE UPDATE OF status ON chair_transfers
WHEN NEW.status='completed' AND NEW.kind='bootstrap'
 AND (
   OLD.status<>'pending'
   OR EXISTS(SELECT 1 FROM chair_tenures WHERE ended_at IS NULL)
   OR NOT EXISTS(SELECT 1 FROM bootstrap_grants g
                 WHERE g.id=NEW.bootstrap_grant_id AND g.consumed_at IS NULL
                   AND g.expires_at > strftime('%Y-%m-%dT%H:%M:%SZ','now'))
 )
BEGIN SELECT RAISE(ABORT,'BOOTSTRAP_COMPLETION_INVALID'); END;

CREATE TRIGGER trg_ct_complete_valid
BEFORE UPDATE OF status ON chair_transfers
WHEN NEW.status='completed' AND NEW.kind='succession'
 AND (
   OLD.status<>'pending'
   OR NOT EXISTS(SELECT 1 FROM chair_tenures t
                 WHERE t.id=NEW.from_tenure_id AND t.user_id=NEW.from_user_id AND t.ended_at IS NULL)
 )
BEGIN SELECT RAISE(ABORT,'SUCCESSION_COMPLETION_INVALID'); END;

CREATE TRIGGER trg_ct_bootstrap_consume
AFTER UPDATE OF status ON chair_transfers
WHEN NEW.status='completed' AND NEW.kind='bootstrap'
 AND EXISTS(SELECT 1 FROM bootstrap_grants g
            WHERE g.id=NEW.bootstrap_grant_id AND g.consumed_at IS NULL
              AND g.expires_at > strftime('%Y-%m-%dT%H:%M:%SZ','now'))
BEGIN
 UPDATE bootstrap_grants
 SET consumed_at=NEW.completed_at, consumed_by_transfer_id=NEW.id
 WHERE id=NEW.bootstrap_grant_id AND consumed_at IS NULL;
END;

CREATE TRIGGER trg_ct_succession_close_tenure
AFTER UPDATE OF status ON chair_transfers
WHEN NEW.status='completed' AND NEW.kind='succession'
 AND EXISTS(SELECT 1 FROM chair_tenures t
            WHERE t.id=NEW.from_tenure_id AND t.ended_at IS NULL AND t.user_id=NEW.from_user_id)
BEGIN
 UPDATE chair_tenures
 SET ended_at=NEW.completed_at, ended_by_transfer_id=NEW.id
 WHERE id=NEW.from_tenure_id AND ended_at IS NULL;
END;

CREATE TRIGGER trg_ct_no_delete
BEFORE DELETE ON chair_transfers
BEGIN SELECT RAISE(ABORT,'CHAIR_TRANSFER_NO_DELETE'); END;

CREATE TRIGGER trg_bootstrap_grant_consume_valid
BEFORE UPDATE OF consumed_at ON bootstrap_grants
WHEN NEW.consumed_at IS NOT OLD.consumed_at
 AND (NEW.consumed_at IS NULL OR NOT EXISTS(
   SELECT 1 FROM chair_transfers t
   WHERE t.id=NEW.consumed_by_transfer_id AND t.kind='bootstrap'
     AND t.status='completed' AND t.bootstrap_grant_id=OLD.id
     AND t.completed_at=NEW.consumed_at))
BEGIN SELECT RAISE(ABORT,'BOOTSTRAP_GRANT_CONSUME_INVALID'); END;

CREATE TRIGGER trg_bootstrap_grant_no_reuse
BEFORE UPDATE ON bootstrap_grants
WHEN OLD.consumed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT,'BOOTSTRAP_GRANT_ALREADY_CONSUMED'); END;

CREATE TRIGGER trg_bootstrap_grant_immutable
BEFORE UPDATE OF token_hash,created_at,expires_at ON bootstrap_grants
WHEN OLD.token_hash IS NOT NEW.token_hash OR OLD.created_at IS NOT NEW.created_at
 OR OLD.expires_at IS NOT NEW.expires_at
BEGIN SELECT RAISE(ABORT,'BOOTSTRAP_GRANT_IMMUTABLE'); END;

CREATE TRIGGER trg_bootstrap_grant_no_delete
BEFORE DELETE ON bootstrap_grants
BEGIN SELECT RAISE(ABORT,'BOOTSTRAP_GRANT_NO_DELETE'); END;

CREATE TRIGGER trg_tenure_open_valid
BEFORE INSERT ON chair_tenures
WHEN NOT EXISTS(SELECT 1 FROM chair_transfers t
                WHERE t.id=NEW.granted_by_transfer_id AND t.status='completed'
                  AND t.to_user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'CHAIR_TENURE_REQUIRES_COMPLETED_TRANSFER'); END;

CREATE TRIGGER trg_tenure_close_valid
BEFORE UPDATE OF ended_at,ended_by_transfer_id ON chair_tenures
WHEN OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM chair_transfers t
                WHERE t.id=NEW.ended_by_transfer_id AND t.kind='succession'
                  AND t.status='completed' AND t.from_tenure_id=OLD.id
                  AND t.from_user_id=OLD.user_id AND t.completed_at=NEW.ended_at)
BEGIN SELECT RAISE(ABORT,'CHAIR_TENURE_CLOSE_REQUIRES_SUCCESSION'); END;

CREATE TRIGGER trg_tenure_immutable
BEFORE UPDATE OF user_id,started_at,granted_by_transfer_id ON chair_tenures
WHEN OLD.user_id IS NOT NEW.user_id OR OLD.started_at IS NOT NEW.started_at
 OR OLD.granted_by_transfer_id IS NOT NEW.granted_by_transfer_id
BEGIN SELECT RAISE(ABORT,'CHAIR_TENURE_IMMUTABLE'); END;

CREATE TRIGGER trg_tenure_no_delete
BEFORE DELETE ON chair_tenures
BEGIN SELECT RAISE(ABORT,'CHAIR_TENURE_NO_DELETE'); END;


-- Additional invariants: a completed transfer can grant at most one tenure.
CREATE UNIQUE INDEX ux_chair_tenure_grant_transfer
  ON chair_tenures(granted_by_transfer_id);

-- A closed tenure is terminal; it cannot be reopened or rewritten.
CREATE TRIGGER trg_tenure_no_reopen
BEFORE UPDATE OF ended_at,ended_by_transfer_id ON chair_tenures
WHEN OLD.ended_at IS NOT NULL
 AND (NEW.ended_at IS NOT OLD.ended_at OR NEW.ended_by_transfer_id IS NOT OLD.ended_by_transfer_id)
BEGIN SELECT RAISE(ABORT,'CHAIR_TENURE_ALREADY_CLOSED'); END;

-- Completion timestamp and chair identity are immutable after completion.
CREATE TRIGGER trg_ct_completed_at_immutable
BEFORE UPDATE OF completed_at ON chair_transfers
WHEN OLD.status='completed' AND NEW.completed_at IS NOT OLD.completed_at
BEGIN SELECT RAISE(ABORT,'CHAIR_TRANSFER_COMPLETION_IMMUTABLE'); END;

CREATE TRIGGER trg_roles_chair_protected
BEFORE UPDATE OF code,is_assignable ON roles
WHEN (OLD.code='chair' AND (NEW.code<>'chair' OR NEW.is_assignable<>0))
  OR (NEW.code='chair' AND NEW.is_assignable<>0)
BEGIN SELECT RAISE(ABORT,'CHAIR_ROLE_CONFIGURATION_PROTECTED'); END;
-- ===== END 0001_identity.sql =====

-- ===== BEGIN 0002_documents.sql =====
-- File metadata only. Binary objects are stored in R2, never in D1.
CREATE TABLE documents (
  id INTEGER PRIMARY KEY,
  storage_key TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  uploaded_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_documents_uploaded_by ON documents(uploaded_by,created_at);
-- ===== END 0002_documents.sql =====

-- ===== BEGIN 0003_units.sql =====
CREATE TABLE units (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  floor INTEGER NOT NULL CHECK (floor BETWEEN 1 AND 8),
  area_sqm REAL CHECK (area_sqm IS NULL OR area_sqm > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at TEXT NOT NULL
);

CREATE TABLE unit_memberships (
  id INTEGER PRIMARY KEY,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE RESTRICT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  relation TEXT NOT NULL CHECK (relation IN ('owner','resident')),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE UNIQUE INDEX ux_unit_membership_current ON unit_memberships(unit_id,relation) WHERE valid_to IS NULL;
CREATE INDEX ix_unit_membership_unit ON unit_memberships(unit_id,relation,valid_to);
CREATE INDEX ix_unit_membership_user ON unit_memberships(user_id,valid_to);

CREATE TRIGGER trg_membership_overlap_ins
BEFORE INSERT ON unit_memberships
WHEN EXISTS (
 SELECT 1 FROM unit_memberships m
 WHERE m.unit_id=NEW.unit_id AND m.relation=NEW.relation
 AND (m.valid_to IS NULL OR m.valid_to>NEW.valid_from)
 AND (NEW.valid_to IS NULL OR m.valid_from<NEW.valid_to)
)
BEGIN SELECT RAISE(ABORT,'MEMBERSHIP_PERIOD_OVERLAP'); END;

CREATE TRIGGER trg_membership_overlap_upd
BEFORE UPDATE ON unit_memberships
WHEN EXISTS (
 SELECT 1 FROM unit_memberships m
 WHERE m.id<>NEW.id AND m.unit_id=NEW.unit_id AND m.relation=NEW.relation
 AND (m.valid_to IS NULL OR m.valid_to>NEW.valid_from)
 AND (NEW.valid_to IS NULL OR m.valid_from<NEW.valid_to)
)
BEGIN SELECT RAISE(ABORT,'MEMBERSHIP_PERIOD_OVERLAP'); END;

-- Chair candidates must be current owners or residents of this building.
CREATE TRIGGER trg_ct_to_eligible
BEFORE INSERT ON chair_transfers
WHEN NOT EXISTS (
 SELECT 1 FROM unit_memberships m
 WHERE m.user_id=NEW.to_user_id AND m.valid_from<=NEW.requested_at
   AND (m.valid_to IS NULL OR m.valid_to>NEW.requested_at)
)
BEGIN SELECT RAISE(ABORT,'CHAIR_SUCCESSOR_NOT_ELIGIBLE'); END;

CREATE TRIGGER trg_ct_complete_eligible
BEFORE UPDATE OF status ON chair_transfers
WHEN NEW.status='completed' AND NOT EXISTS (
 SELECT 1 FROM unit_memberships m
 WHERE m.user_id=NEW.to_user_id AND m.valid_from<=NEW.completed_at
   AND (m.valid_to IS NULL OR m.valid_to>NEW.completed_at)
)
BEGIN SELECT RAISE(ABORT,'CHAIR_SUCCESSOR_NOT_ELIGIBLE'); END;

-- Canonical 32-unit building structure: floors 1-8, units 01-04.
WITH RECURSIVE floors(f) AS (SELECT 1 UNION ALL SELECT f+1 FROM floors WHERE f<8),
slots(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM slots WHERE n<4)
INSERT INTO units(code,floor,created_at)
SELECT CAST(f*100+n AS TEXT),f,strftime('%Y-%m-%dT%H:%M:%SZ','now')
FROM floors CROSS JOIN slots;
-- ===== END 0003_units.sql =====

-- ===== BEGIN 0004_funds_rates.sql =====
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
-- ===== END 0004_funds_rates.sql =====

-- ===== BEGIN 0005_charges_liabilities.sql =====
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
-- ===== END 0005_charges_liabilities.sql =====

-- ===== BEGIN 0006_ledger.sql =====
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
-- ===== END 0006_ledger.sql =====

-- ===== BEGIN 0007_payments.sql =====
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
-- ===== END 0007_payments.sql =====

-- ===== BEGIN 0008_expenses.sql =====
CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  fund_id INTEGER NOT NULL REFERENCES funds(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  total_amount INTEGER NOT NULL CHECK (total_amount > 0),
  split_method TEXT NOT NULL CHECK (split_method IN ('equal','area','headcount','custom')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_approval','approved','rejected','cancelled')),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TEXT,
  override_reason TEXT,
  document_id INTEGER REFERENCES documents(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  CHECK (status<>'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK (approved_by IS NULL OR approved_by<>created_by OR override_reason IS NOT NULL)
);

CREATE TABLE expense_shares (
  id INTEGER PRIMARY KEY,
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE RESTRICT,
  unit_id INTEGER NOT NULL REFERENCES units(id) ON DELETE RESTRICT,
  user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_expense_share_unit ON expense_shares(expense_id,unit_id);
CREATE INDEX ix_expense_share_unit ON expense_shares(unit_id);

CREATE TRIGGER trg_expense_share_sum_ins
BEFORE INSERT ON expense_shares
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM expense_shares WHERE expense_id=NEW.expense_id),0)
 > (SELECT total_amount FROM expenses WHERE id=NEW.expense_id)
BEGIN SELECT RAISE(ABORT,'SHARES_EXCEED_EXPENSE'); END;

CREATE TRIGGER trg_expense_share_sum_upd
BEFORE UPDATE ON expense_shares
WHEN NEW.amount+COALESCE((SELECT SUM(amount) FROM expense_shares
                          WHERE expense_id=NEW.expense_id AND id<>NEW.id),0)
 > (SELECT total_amount FROM expenses WHERE id=NEW.expense_id)
BEGIN SELECT RAISE(ABORT,'SHARES_EXCEED_EXPENSE'); END;

CREATE TRIGGER trg_expense_approve_balance
BEFORE UPDATE OF status ON expenses
WHEN NEW.status='approved'
 AND COALESCE((SELECT SUM(amount) FROM expense_shares WHERE expense_id=NEW.id),0)<>NEW.total_amount
BEGIN SELECT RAISE(ABORT,'SHARES_DO_NOT_MATCH_EXPENSE'); END;

CREATE TRIGGER trg_expense_approved_immutable
BEFORE UPDATE OF total_amount,split_method,fund_id ON expenses
WHEN OLD.status='approved'
BEGIN SELECT RAISE(ABORT,'APPROVED_EXPENSE_IMMUTABLE'); END;

CREATE TRIGGER trg_expense_approved_no_reopen
BEFORE UPDATE OF status ON expenses
WHEN OLD.status='approved' AND NEW.status<>'approved'
BEGIN SELECT RAISE(ABORT,'APPROVED_EXPENSE_STATUS_LOCKED'); END;

CREATE TRIGGER trg_expense_share_locked_ins
BEFORE INSERT ON expense_shares
WHEN (SELECT status FROM expenses WHERE id=NEW.expense_id)='approved'
BEGIN SELECT RAISE(ABORT,'EXPENSE_SHARES_LOCKED'); END;

CREATE TRIGGER trg_expense_share_locked_upd
BEFORE UPDATE ON expense_shares
WHEN (SELECT status FROM expenses WHERE id=OLD.expense_id)='approved'
BEGIN SELECT RAISE(ABORT,'EXPENSE_SHARES_LOCKED'); END;

CREATE TRIGGER trg_expense_share_locked_del
BEFORE DELETE ON expense_shares
WHEN (SELECT status FROM expenses WHERE id=OLD.expense_id)='approved'
BEGIN SELECT RAISE(ABORT,'EXPENSE_SHARES_LOCKED'); END;
-- ===== END 0008_expenses.sql =====
