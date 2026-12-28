-- ============================================================
-- 0009 — CANCELLING A POSTED INVOICE
--
-- Until now a posted invoice could not be undone. The only correction was a
-- reversing entry from the accounting screen, which fixed the money but left
-- the document and the animal register wrong: the invoice stayed "posted", the
-- animal stayed "sold", and the only way out was a manual edit nobody should
-- make on a live farm.
--
-- Cancelling is now a document-level action:
--   • the invoice keeps its number and its lines, and is marked 'cancelled';
--   • the journal entry it posted is voided with a reason (see reverseEntry in
--     lib/posting.ts for why a void and not a contra entry);
--   • the animals it moved go back to the status they had before, or out of the
--     herd if the purchase itself was the mistake;
--   • who cancelled it, when, and why are stored on the document, and the
--     reversal entry is linked to it, so the trail runs both ways.
--
-- Status is a plain column, so 'cancelled' sits alongside 'posted' without a
-- new table and every existing query that filters status='posted' keeps
-- working unchanged.
-- ============================================================

ALTER TABLE sale_invoices ADD COLUMN cancelled_at       TEXT;
ALTER TABLE sale_invoices ADD COLUMN cancelled_by       TEXT;
ALTER TABLE sale_invoices ADD COLUMN cancel_reason      TEXT;
ALTER TABLE sale_invoices ADD COLUMN reversal_entry_id  INTEGER;

ALTER TABLE purchase_invoices ADD COLUMN cancelled_at      TEXT;
ALTER TABLE purchase_invoices ADD COLUMN cancelled_by      TEXT;
ALTER TABLE purchase_invoices ADD COLUMN cancel_reason     TEXT;
ALTER TABLE purchase_invoices ADD COLUMN reversal_entry_id INTEGER;
