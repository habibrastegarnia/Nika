-- Every account receives a manager-selected login name. Legacy identifiers are not backfilled.
ALTER TABLE users ADD COLUMN username TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_unique
  ON users(lower(username))
  WHERE username IS NOT NULL AND username <> '';
