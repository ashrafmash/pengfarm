-- Public-distribution hardening.
-- 1. Login attempts, so a password cannot be guessed at over a shoulder.
-- 2. Nothing else needs a schema change: roles live on users.role and the
--    session secret lives in settings('session_secret'), generated per install.
CREATE TABLE IF NOT EXISTS login_attempts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL,
  ok         INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(email, created_at);
