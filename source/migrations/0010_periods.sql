-- ============================================================
-- 0010 — MANUAL JOURNAL ENTRIES AND CLOSED PERIODS
--
-- Every entry in this program was produced by a document. That is the right
-- default, but it leaves an accountant with no way to post an adjustment (a
-- depreciation the program does not know about, a correction, an accrual), and
-- no way to close a year so that last year's figures stop moving.
--
--   closed_periods   one row per locked month, with who closed it and the entry
--                    that zeroed the nominal accounts
--
-- The rule is enforced in postEntry(), which every money path already goes
-- through: nothing may post into a closed month. Reopening is possible, is
-- recorded, and is the only way back in.
-- ============================================================

CREATE TABLE IF NOT EXISTS closed_periods (
  period    TEXT PRIMARY KEY,               -- YYYY-MM
  closed_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_by TEXT,
  entry_id  INTEGER,                        -- the closing entry, when one was posted
  notes     TEXT
);
