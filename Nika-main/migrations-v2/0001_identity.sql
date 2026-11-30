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
