-- ============================================================
-- 0003 — REVERSAL / VOID SEMANTICS
--
-- Why this migration exists:
-- reverseEntry() used to post a contra entry AND mark the original 'void'.
-- Every balance query in the app excludes void entries, so the pair was
-- counted only once — the contra — while the original was dropped. Net
-- effect of a reversal was therefore a WRONG balance (proved in testing:
-- 1900 Overhead Control reported -99,000 when the truth was -54,000).
--
-- The fix keeps the original meaning of 'void' (the entry has no financial
-- effect) and records who/why. No contra entry is created, so the existing
-- exclusion logic is correct by construction and cannot be forgotten in
-- some future report query.
-- ============================================================

ALTER TABLE journal_entries ADD COLUMN void_reason TEXT;
ALTER TABLE journal_entries ADD COLUMN voided_at   TEXT;
ALTER TABLE journal_entries ADD COLUMN voided_by   TEXT;

-- Per-asset depreciation detail, so a depreciation run can be reversed
-- EXACTLY (each asset's accumulated depreciation is reduced by precisely
-- what was added). Without this the run only stored a total and reversal
-- would have to guess how to unwind it.
CREATE TABLE IF NOT EXISTS depreciation_lines (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id   INTEGER NOT NULL REFERENCES depreciation_runs(id),
  asset_id INTEGER NOT NULL REFERENCES fixed_assets(id),
  amount   REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dep_lines_run ON depreciation_lines(run_id);
CREATE INDEX IF NOT EXISTS idx_je_status      ON journal_entries(status);
