-- The printed voucher needs the payer/payee name as typed, not just a
-- counterparty type label ("supplier"). Free-text parties (a labour crew, a
-- garage, the electricity company) have no supplier/customer record, so the
-- name has to live on the voucher itself.
ALTER TABLE transactions ADD COLUMN party_name TEXT;
