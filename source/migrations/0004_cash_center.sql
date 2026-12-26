-- Cash-first recording (option B): the voucher is the primary document.
-- 1. The transaction row learns which counter-account it hit and which invoice
--    (if any) it produced.
-- 2. The category -> account mapping becomes data the owner can edit, instead of
--    a table hard-coded in the service layer.

ALTER TABLE transactions ADD COLUMN counter_code TEXT;
ALTER TABLE transactions ADD COLUMN invoice_type TEXT;
ALTER TABLE transactions ADD COLUMN invoice_id INTEGER;

CREATE TABLE IF NOT EXISTS txn_account_map (
  category     TEXT PRIMARY KEY,
  counter_code TEXT NOT NULL,
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
