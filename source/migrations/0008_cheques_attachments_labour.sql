-- ============================================================
-- 0008 — CHEQUES · ATTACHMENTS · BATCH/EXPIRY · LABOUR
--
-- Four things the program was missing for a real Egyptian cattle farm:
--   1. Post-dated cheques (buying animals and feed on a cheque is the norm).
--   2. A photo or a file behind a document, so a dispute has paper.
--   3. Batch and expiry on medicines and feed, so a treatment is traceable and
--      nothing is used past its date.
--   4. Workers: attendance, advances and a payroll run that posts one entry.
--
-- Accounting shape, kept inside the same double-entry journal:
--   Cheques are NOT cash until they clear. A cheque received sits in 1030
--   "Cheques under collection"; a cheque issued sits in 2010 "Post-dated
--   cheques issued". Only collection/clearance touches a cash account, so the
--   cash-basis figures the owner relies on stay true.
--   Wages post to 1900 Overhead Control like every other overhead, so the
--   existing cost allocation can capitalise them into the animals.
--   Employee advances are an asset (1110) until the payroll recovers them.
-- ============================================================

-- ---------- 1. CHEQUES ----------
CREATE TABLE IF NOT EXISTS cheques (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  cheque_no     TEXT NOT NULL UNIQUE,          -- CHQ-0001, the program's own number
  direction     TEXT NOT NULL,                 -- incoming | outgoing
  party_type    TEXT,                          -- supplier | customer | other
  party_id      INTEGER,
  party_name    TEXT,
  bank_name     TEXT,
  instrument_no TEXT,                          -- the number printed on the cheque
  amount        REAL NOT NULL,
  due_date      TEXT NOT NULL,
  account_code  TEXT NOT NULL DEFAULT '1010',  -- the bank account it will hit
  counter_code  TEXT NOT NULL,                 -- what it settles (AR, AP, an expense...)
  status        TEXT NOT NULL,                 -- received|deposited|collected|bounced|cancelled
                                               -- issued|delivered|cleared|bounced|cancelled
  entry_id      INTEGER,                       -- the entry of the LAST state change
  notes         TEXT,
  created_by    TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_cheques_due    ON cheques(status, due_date);
CREATE INDEX IF NOT EXISTS idx_cheques_party  ON cheques(party_type, party_id);

-- Every state change, with the entry it produced. This is the audit trail the
-- cheque itself cannot carry.
CREATE TABLE IF NOT EXISTS cheque_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  cheque_id   INTEGER NOT NULL REFERENCES cheques(id),
  ts          TEXT NOT NULL DEFAULT (datetime('now')),
  from_status TEXT,
  to_status   TEXT NOT NULL,
  entry_id    INTEGER,
  reason      TEXT,
  user_name   TEXT
);
CREATE INDEX IF NOT EXISTS idx_cheque_events ON cheque_events(cheque_id, id);

-- ---------- 2. ATTACHMENTS ----------
-- The bytes live in the database, so they travel inside the backup file and
-- there is no folder on the phone to lose. Images are compressed in the page
-- before they get here; the cap below is the hard stop.
CREATE TABLE IF NOT EXISTS attachments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,     -- txn|purchase_invoice|sale_invoice|treatment|cheque|payroll_run
  entity_id   INTEGER NOT NULL,
  filename    TEXT NOT NULL,
  mime        TEXT,
  size        INTEGER NOT NULL DEFAULT 0,
  data        TEXT NOT NULL,     -- base64
  note        TEXT,
  uploaded_by TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_att_entity ON attachments(entity_type, entity_id);

-- ---------- 3. BATCH / LOT ON STOCK MOVEMENTS ----------
-- The expiry date column already existed on feed_moves/medicine_moves; what was
-- missing is the batch number that ties a treatment to the vial it came from,
-- and a way to take the nearest-expiry batch first (see lib/stock.ts).
ALTER TABLE feed_moves     ADD COLUMN batch_no TEXT;
ALTER TABLE medicine_moves ADD COLUMN batch_no TEXT;
ALTER TABLE treatments     ADD COLUMN batch_no TEXT;
ALTER TABLE treatments     ADD COLUMN batch_expiry TEXT;

-- ---------- 4. LABOUR ----------
CREATE TABLE IF NOT EXISTS employees (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  code         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  job          TEXT,
  phone        TEXT,
  pay_basis    TEXT NOT NULL DEFAULT 'daily',   -- daily | monthly
  daily_rate   REAL NOT NULL DEFAULT 0,
  monthly_rate REAL NOT NULL DEFAULT 0,
  hire_date    TEXT,
  is_active    INTEGER NOT NULL DEFAULT 1,
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attendance (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  att_date    TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'present',  -- present|half|absent|leave|holiday
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(employee_id, att_date)
);
CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(att_date);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_no       TEXT NOT NULL UNIQUE,
  period_start TEXT NOT NULL,
  period_end   TEXT NOT NULL,
  entry_id     INTEGER,
  gross        REAL NOT NULL DEFAULT 0,
  advances     REAL NOT NULL DEFAULT 0,
  deductions   REAL NOT NULL DEFAULT 0,
  net          REAL NOT NULL DEFAULT 0,
  cash_code    TEXT,
  status       TEXT NOT NULL DEFAULT 'posted',  -- posted | void
  notes        TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
-- One live run per period; a voided run must not block re-running that period,
-- so the uniqueness is a partial index rather than a table constraint.
CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_period
  ON payroll_runs(period_start, period_end) WHERE status <> 'void';

CREATE TABLE IF NOT EXISTS payroll_lines (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id           INTEGER NOT NULL REFERENCES payroll_runs(id),
  employee_id      INTEGER NOT NULL REFERENCES employees(id),
  days_present     REAL NOT NULL DEFAULT 0,
  days_absent      REAL NOT NULL DEFAULT 0,
  rate             REAL NOT NULL DEFAULT 0,
  gross            REAL NOT NULL DEFAULT 0,
  advance_deducted REAL NOT NULL DEFAULT 0,
  other_deduction  REAL NOT NULL DEFAULT 0,
  net              REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_payroll_lines_run ON payroll_lines(run_id);

-- ---------- 5. THE THREE NEW ACCOUNTS ----------
-- INSERT OR IGNORE: a fresh install seeds the whole chart of accounts in
-- seedCoa() (which is itself idempotent), so this only fills an existing
-- database that predates this migration.
INSERT OR IGNORE INTO accounts (code,name,name_ar,type,subtype,is_cash,sort_order) VALUES
  ('1030','Cheques under collection','شيكات تحت التحصيل','asset','receivable',0,11),
  ('1110','Employee advances','سلف العمال','asset','receivable',0,12),
  ('2010','Post-dated cheques issued','شيكات صادرة مؤجلة','liability','payable',0,104);
