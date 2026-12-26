-- ============================================================
-- Cattle Fattening Farm ERP  --  Core Schema
-- Design principle: ONE double-entry journal is the single
-- source of truth for money. Cash flow, P&L, balance sheet and
-- per-animal cost ledgers are all DERIVED from it.
-- ============================================================

PRAGMA foreign_keys = ON;

-- ---------- 1. CHART OF ACCOUNTS ----------
CREATE TABLE IF NOT EXISTS accounts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  name_ar       TEXT,
  type          TEXT NOT NULL,              -- asset|liability|equity|revenue|expense
  subtype       TEXT,                       -- cash|receivable|inventory|fixed|current_liability|...
  parent_code   TEXT,
  is_cash       INTEGER NOT NULL DEFAULT 0, -- 1 = cash & bank account (for cash-flow)
  is_active     INTEGER NOT NULL DEFAULT 1,
  sort_order    INTEGER DEFAULT 0
);

-- ---------- 2. MASTER DATA ----------
CREATE TABLE IF NOT EXISTS barns (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  code      TEXT NOT NULL UNIQUE,
  name      TEXT NOT NULL,
  capacity  INTEGER,
  notes     TEXT,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS batches (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT,
  start_date    TEXT NOT NULL,
  barn_id       INTEGER REFERENCES barns(id),
  supplier_id   INTEGER,
  target_weight REAL,
  status        TEXT NOT NULL DEFAULT 'open',   -- open|closed
  notes         TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS suppliers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  code           TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  type           TEXT DEFAULT 'general',        -- animals|feed|medicine|general
  phone          TEXT,
  address        TEXT,
  opening_balance REAL NOT NULL DEFAULT 0,
  notes          TEXT,
  is_active      INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS customers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  code            TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  type            TEXT DEFAULT 'trader',        -- trader|butcher|farm|other
  phone           TEXT,
  address         TEXT,
  opening_balance REAL NOT NULL DEFAULT 0,
  notes           TEXT,
  is_active       INTEGER NOT NULL DEFAULT 1
);

-- ---------- 3. ANIMALS ----------
CREATE TABLE IF NOT EXISTS animals (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  animal_code      TEXT NOT NULL UNIQUE,        -- human permanent ID  e.g. CF-2025-0001
  ear_tag          TEXT,
  barcode          TEXT,
  photo_url        TEXT,
  breed            TEXT,
  sex              TEXT DEFAULT 'male',         -- male|female
  birth_date       TEXT,
  supplier_id      INTEGER REFERENCES suppliers(id),
  purchase_date    TEXT,
  arrival_date     TEXT,
  batch_id         INTEGER REFERENCES batches(id),
  barn_id          INTEGER REFERENCES barns(id),
  pen              TEXT,
  initial_weight   REAL,
  purchase_price_per_kg REAL,
  purchase_cost    REAL NOT NULL DEFAULT 0,
  transport_cost   REAL NOT NULL DEFAULT 0,
  other_acq_cost   REAL NOT NULL DEFAULT 0,
  health_status    TEXT DEFAULT 'good',         -- good|watch|sick|critical
  initial_condition TEXT,
  target_weight    REAL DEFAULT 450,
  status           TEXT NOT NULL DEFAULT 'active',
     -- purchased|transported|received|quarantine|active|treatment|ready|sold|dead|returned|transferred|suspended
  exit_date        TEXT,                        -- sale / death / return date
  sale_price_total REAL DEFAULT 0,
  notes            TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_animals_batch  ON animals(batch_id);
CREATE INDEX IF NOT EXISTS idx_animals_status ON animals(status);
CREATE INDEX IF NOT EXISTS idx_animals_barn   ON animals(barn_id);

CREATE TABLE IF NOT EXISTS animal_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  animal_id  INTEGER NOT NULL REFERENCES animals(id),
  event_date TEXT NOT NULL,
  event_type TEXT NOT NULL,   -- status_change|note|weigh|treat|vaccinate|feed|sale|death
  from_status TEXT,
  to_status   TEXT,
  notes      TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_events_animal ON animal_events(animal_id);

CREATE TABLE IF NOT EXISTS weight_records (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  animal_id   INTEGER NOT NULL REFERENCES animals(id),
  weigh_date  TEXT NOT NULL,
  weight      REAL NOT NULL,
  method      TEXT DEFAULT 'scale',
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_weight_animal ON weight_records(animal_id, weigh_date);

-- ---------- 4. FEED ----------
CREATE TABLE IF NOT EXISTS feed_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  code        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  name_ar     TEXT,
  category    TEXT NOT NULL,   -- concentrate|silage|hay|straw|rice_straw|corn|bran|other
  unit        TEXT NOT NULL DEFAULT 'kg',
  warehouse   TEXT,
  min_stock   REAL DEFAULT 0,
  avg_cost    REAL NOT NULL DEFAULT 0,   -- moving average unit cost
  notes       TEXT,
  is_active   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS feed_moves (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  feed_item_id INTEGER NOT NULL REFERENCES feed_items(id),
  move_date   TEXT NOT NULL,
  move_type   TEXT NOT NULL,       -- in|out|adjust
  qty         REAL NOT NULL,
  unit_cost   REAL NOT NULL DEFAULT 0,
  total_cost  REAL NOT NULL DEFAULT 0,
  ref_type    TEXT,
  ref_id      INTEGER,
  expiry_date TEXT,
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_feedmoves_item ON feed_moves(feed_item_id, move_date);

CREATE TABLE IF NOT EXISTS feed_consumptions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  feed_date    TEXT NOT NULL,
  feed_item_id INTEGER NOT NULL REFERENCES feed_items(id),
  target_type  TEXT NOT NULL,     -- animal|batch|barn
  target_id    INTEGER,
  qty          REAL NOT NULL,
  unit_cost    REAL NOT NULL DEFAULT 0,
  total_cost   REAL NOT NULL DEFAULT 0,
  basis        TEXT NOT NULL DEFAULT 'equal',  -- individual|equal|weight|days
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS feed_consumption_allocations (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  consumption_id   INTEGER NOT NULL REFERENCES feed_consumptions(id),
  animal_id        INTEGER NOT NULL REFERENCES animals(id),
  qty              REAL NOT NULL,
  amount           REAL NOT NULL,
  basis_value      REAL,
  basis            TEXT
);
CREATE INDEX IF NOT EXISTS idx_fca_animal ON feed_consumption_allocations(animal_id);

-- ---------- 5. VETERINARY ----------
CREATE TABLE IF NOT EXISTS medicines (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  code        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  unit        TEXT DEFAULT 'dose',
  min_stock   REAL DEFAULT 0,
  avg_cost    REAL NOT NULL DEFAULT 0,
  expiry_date TEXT,
  notes       TEXT,
  is_active   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS medicine_moves (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  medicine_id  INTEGER NOT NULL REFERENCES medicines(id),
  move_date    TEXT NOT NULL,
  move_type    TEXT NOT NULL,
  qty          REAL NOT NULL,
  unit_cost    REAL NOT NULL DEFAULT 0,
  total_cost   REAL NOT NULL DEFAULT 0,
  ref_type     TEXT,
  ref_id       INTEGER,
  expiry_date  TEXT,
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS vaccinations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  animal_id      INTEGER REFERENCES animals(id),
  batch_id       INTEGER REFERENCES batches(id),
  vaccine_name   TEXT NOT NULL,
  scheduled_date TEXT NOT NULL,
  done_date      TEXT,
  dose           TEXT,
  route          TEXT,              -- IM|SC|oral|intranasal
  vet_name       TEXT,
  lot_number     TEXT,
  lot_expiry     TEXT,
  cost           REAL NOT NULL DEFAULT 0,
  next_due_date  TEXT,
  status         TEXT NOT NULL DEFAULT 'scheduled',  -- scheduled|due|overdue|completed|cancelled
  notes          TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_vacc_animal ON vaccinations(animal_id);
CREATE INDEX IF NOT EXISTS idx_vacc_status ON vaccinations(status);

CREATE TABLE IF NOT EXISTS treatments (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  animal_id      INTEGER NOT NULL REFERENCES animals(id),
  start_date     TEXT NOT NULL,
  end_date       TEXT,
  complaint      TEXT,
  diagnosis      TEXT,
  medicine_id    INTEGER REFERENCES medicines(id),
  medicine_name  TEXT,
  qty            REAL DEFAULT 0,
  unit           TEXT,
  dosage         TEXT,
  vet_name       TEXT,
  instructions   TEXT,
  cost           REAL NOT NULL DEFAULT 0,
  follow_up_date TEXT,
  outcome        TEXT,             -- ongoing|recovered|died|culled|no_change
  status         TEXT NOT NULL DEFAULT 'active',
  notes          TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_treat_animal ON treatments(animal_id);

CREATE TABLE IF NOT EXISTS mortality_records (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  animal_id   INTEGER NOT NULL REFERENCES animals(id),
  death_date  TEXT NOT NULL,
  cause       TEXT,
  vet_name    TEXT,
  disposal    TEXT,
  salvage_value REAL DEFAULT 0,
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- 6. PURCHASES & SALES ----------
CREATE TABLE IF NOT EXISTS purchase_invoices (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no    TEXT NOT NULL UNIQUE,
  invoice_date  TEXT NOT NULL,
  supplier_id   INTEGER REFERENCES suppliers(id),
  category      TEXT NOT NULL,   -- animals|feed|medicine|equipment|general
  subtotal      REAL NOT NULL DEFAULT 0,
  transport     REAL NOT NULL DEFAULT 0,
  commission    REAL NOT NULL DEFAULT 0,
  other_costs   REAL NOT NULL DEFAULT 0,
  total         REAL NOT NULL DEFAULT 0,
  paid_amount   REAL NOT NULL DEFAULT 0,
  payment_type  TEXT DEFAULT 'credit',   -- cash|credit
  cash_account  TEXT,
  due_date      TEXT,
  status        TEXT NOT NULL DEFAULT 'posted',
  notes         TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS purchase_invoice_lines (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id   INTEGER NOT NULL REFERENCES purchase_invoices(id),
  line_type    TEXT NOT NULL,      -- animal|feed|medicine|asset|expense
  animal_id    INTEGER REFERENCES animals(id),
  feed_item_id INTEGER REFERENCES feed_items(id),
  medicine_id  INTEGER REFERENCES medicines(id),
  description  TEXT,
  qty          REAL NOT NULL DEFAULT 1,
  unit         TEXT,
  unit_cost    REAL NOT NULL DEFAULT 0,
  amount       REAL NOT NULL DEFAULT 0,
  weight_kg    REAL
);

CREATE TABLE IF NOT EXISTS sale_invoices (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no     TEXT NOT NULL UNIQUE,
  invoice_date   TEXT NOT NULL,
  customer_id    INTEGER REFERENCES customers(id),
  gross_weight   REAL NOT NULL DEFAULT 0,
  price_per_kg   REAL NOT NULL DEFAULT 0,
  gross_amount   REAL NOT NULL DEFAULT 0,
  discount       REAL NOT NULL DEFAULT 0,
  commission     REAL NOT NULL DEFAULT 0,
  transport      REAL NOT NULL DEFAULT 0,
  other_expenses REAL NOT NULL DEFAULT 0,
  net_revenue    REAL NOT NULL DEFAULT 0,
  received_amount REAL NOT NULL DEFAULT 0,
  payment_type   TEXT DEFAULT 'credit',
  cash_account   TEXT,
  status         TEXT NOT NULL DEFAULT 'posted',
  notes          TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sale_invoice_lines (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id  INTEGER NOT NULL REFERENCES sale_invoices(id),
  animal_id   INTEGER NOT NULL REFERENCES animals(id),
  weight_kg   REAL NOT NULL DEFAULT 0,
  price_per_kg REAL NOT NULL DEFAULT 0,
  amount      REAL NOT NULL DEFAULT 0,
  cost_released REAL NOT NULL DEFAULT 0,
  profit      REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_saleline_inv ON sale_invoice_lines(invoice_id);

-- ---------- 7. THE JOURNAL (single source of truth) ----------
CREATE TABLE IF NOT EXISTS journal_entries (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_no     TEXT NOT NULL UNIQUE,
  entry_date   TEXT NOT NULL,
  description  TEXT,
  source_type  TEXT NOT NULL,   -- opening|purchase|sale|feed|vet|txn|allocation|depreciation|adjustment|mortality
  source_id    INTEGER,
  status       TEXT NOT NULL DEFAULT 'posted',  -- draft|posted|void
  approved_by  TEXT,
  created_by   TEXT DEFAULT 'system',
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_je_date ON journal_entries(entry_date);

CREATE TABLE IF NOT EXISTS journal_lines (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id    INTEGER NOT NULL REFERENCES journal_entries(id),
  entry_date  TEXT NOT NULL,
  account_id  INTEGER NOT NULL REFERENCES accounts(id),
  debit       REAL NOT NULL DEFAULT 0,
  credit      REAL NOT NULL DEFAULT 0,
  animal_id   INTEGER REFERENCES animals(id),
  batch_id    INTEGER REFERENCES batches(id),
  supplier_id INTEGER,
  customer_id INTEGER,
  memo        TEXT
);
CREATE INDEX IF NOT EXISTS idx_jl_entry   ON journal_lines(entry_id);
CREATE INDEX IF NOT EXISTS idx_jl_account ON journal_lines(account_id);
CREATE INDEX IF NOT EXISTS idx_jl_animal  ON journal_lines(animal_id);
CREATE INDEX IF NOT EXISTS idx_jl_date    ON journal_lines(entry_date);

-- ---------- 8. CASH / FINANCIAL TRANSACTIONS ----------
-- Every cash movement is a journal entry + a row here for the business
-- metadata (category, reference, method, document). Not double-counted:
-- figures come from the journal.
CREATE TABLE IF NOT EXISTS transactions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  txn_no         TEXT NOT NULL UNIQUE,
  entry_id       INTEGER REFERENCES journal_entries(id),
  txn_date       TEXT NOT NULL,
  direction      TEXT NOT NULL,   -- receipt|payment|transfer
  account_code   TEXT NOT NULL,   -- cash/bank account code
  to_account_code TEXT,           -- for transfers
  amount         REAL NOT NULL,
  category       TEXT NOT NULL,
  counterparty_type TEXT,         -- supplier|customer|owner|partner|employee|other
  counterparty_id   INTEGER,
  payment_method TEXT DEFAULT 'cash',
  reference_no   TEXT,
  description    TEXT,
  document_url   TEXT,
  animal_id      INTEGER,
  batch_id       INTEGER,
  created_by     TEXT DEFAULT 'system',
  approval_status TEXT NOT NULL DEFAULT 'approved',
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_txn_date ON transactions(txn_date);

-- ---------- 9. COST ALLOCATION ----------
CREATE TABLE IF NOT EXISTS cost_allocations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  alloc_no       TEXT NOT NULL UNIQUE,
  entry_id       INTEGER REFERENCES journal_entries(id),
  period_start   TEXT NOT NULL,
  period_end     TEXT NOT NULL,
  account_code   TEXT NOT NULL,       -- where the cost came from (usually 1900 overhead control)
  cost_nature    TEXT NOT NULL,       -- labor|utilities|rent|maintenance|admin|depreciation|batch_vet|shared_transport
  amount         REAL NOT NULL,
  basis          TEXT NOT NULL,       -- count|weight|animal_days|initial_weight|batch|manual
  animals_count  INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'posted',
  notes          TEXT,
  created_by     TEXT DEFAULT 'system',
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(period_start, period_end, cost_nature, basis)
);

CREATE TABLE IF NOT EXISTS cost_allocation_lines (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  allocation_id  INTEGER NOT NULL REFERENCES cost_allocations(id),
  animal_id      INTEGER NOT NULL REFERENCES animals(id),
  basis_value    REAL NOT NULL,       -- raw driver value (days, kg, count)
  share_pct      REAL NOT NULL,
  amount         REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cal_animal ON cost_allocation_lines(animal_id);

-- ---------- 10. SETTINGS / SEQUENCES ----------
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS sequences (
  name   TEXT PRIMARY KEY,
  value  INTEGER NOT NULL DEFAULT 0
);

-- ---------- 11. FIXED ASSETS ----------
CREATE TABLE IF NOT EXISTS fixed_assets (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  category      TEXT,
  purchase_date TEXT NOT NULL,
  cost          REAL NOT NULL,
  salvage_value REAL NOT NULL DEFAULT 0,
  useful_life_years INTEGER NOT NULL DEFAULT 5,
  accumulated_depreciation REAL NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active',
  notes         TEXT
);

CREATE TABLE IF NOT EXISTS depreciation_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id     INTEGER REFERENCES journal_entries(id),
  period_month TEXT NOT NULL UNIQUE,   -- YYYY-MM
  amount       REAL NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
