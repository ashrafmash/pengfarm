-- Per-user preferences and the optional backup destination.
-- Each user sets their own Google Drive folder link and their own print size;
-- one farm machine can therefore serve several people without them fighting
-- over the same setting.
CREATE TABLE IF NOT EXISTS user_settings (
  user_id    INTEGER NOT NULL,
  key        TEXT NOT NULL,
  value      TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, key)
);
