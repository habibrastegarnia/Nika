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
