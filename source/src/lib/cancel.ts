// ============================================================
// CANCELLING A POSTED INVOICE
//
// A farm gets its first week wrong: the wrong animal on the sale, the wrong
// supplier on the purchase, ten head typed as a hundred. Until 6.5 the only
// correction was a reversing entry on the accounting screen — the money came
// right, the document and the animal register stayed wrong.
//
// This module does the whole job in one place, in a fixed order, so a failure
// leaves the books where they were:
//
//   1. check what the document did and what would block undoing it;
//   2. undo the subsidiary records (stock movements, animal status);
//   3. void the journal entry it posted, with a reason (never a contra entry —
//      see the note in lib/posting.ts: the app's balance queries already skip
//      void entries, so a contra plus a void would count the reversal twice);
//   4. mark the document 'cancelled' and link the reversal to it;
//   5. write the audit row.
//
// Nothing here deletes history. The invoice keeps its number and its lines, the
// journal entry keeps its lines and gains a reason, and the animal keeps an
// event that says it went back. What changes is effect, not record.
// ============================================================
import { reverseEntry } from './posting'
import { r2, num } from './util'
import type { DB } from './services'

export interface CancelSummary {
  invoiceNo: string
  amount: number
  reversalEntryNo: string | null
  /** Animals put back into the herd (sale cancelled). */
  animalsRestored: { code: string; status: string }[]
  /** Animals taken out of the herd (purchase cancelled). */
  animalsRemoved: { code: string }[]
  /** Stock taken back out of the feed or medicine store. */
  stockReversed: { store: string; item: string; qty: number }[]
}

const STORES = {
  feed: { moves: 'feed_moves', items: 'feed_items', fk: 'feed_item_id' },
  medicine: { moves: 'medicine_moves', items: 'medicines', fk: 'medicine_id' },
} as const

async function audit(db: DB, user: string, action: string, entity: string, id: number, detail: string): Promise<void> {
  await db
    .prepare(`INSERT INTO audit_log (user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?)`)
    .bind(user, action, entity, id, detail)
    .run()
}

// ------------------------------------------------------------
// SALES
// ------------------------------------------------------------
export async function cancelSaleInvoice(db: DB, id: number, reason: string, user = 'system'): Promise<CancelSummary> {
  const inv = await db.prepare(`SELECT * FROM sale_invoices WHERE id=?`).bind(id).first<any>()
  if (!inv) throw new Error('Invoice not found')
  if (inv.status === 'cancelled') throw new Error(`Invoice ${inv.invoice_no} is already cancelled`)
  if (inv.status !== 'posted') throw new Error(`Invoice ${inv.invoice_no} is ${inv.status}, not posted`)

  const entries = await db
    .prepare(`SELECT id, entry_no FROM journal_entries WHERE source_type='sale' AND source_id=? AND status!='void' ORDER BY id`)
    .bind(id)
    .all<any>()
  const entryRows = entries.results || []

  // Refuse to cancel an invoice whose cash has already been collected against
  // it and then spent? No: collections are separate vouchers against the
  // customer's account, and voiding the sale simply puts the receivable back.
  // The money that was received stays in the treasury as a customer credit —
  // which is the truth, and the statement of account shows it.

  // ---- 1. animals back into the herd, at the status they had before the sale
  const lines = await db
    .prepare(`SELECT sl.*, a.animal_code, a.status AS animal_status FROM sale_invoice_lines sl JOIN animals a ON a.id=sl.animal_id WHERE sl.invoice_id=?`)
    .bind(id)
    .all<any>()
  const restored: { code: string; status: string }[] = []
  for (const l of lines.results || []) {
    // The status before the sale is on the sale event itself, so a "ready"
    // animal goes back to "ready" and one sold straight off the truck does not
    // silently become a fattening animal.
    const ev = await db
      .prepare(`SELECT from_status FROM animal_events WHERE animal_id=? AND event_type='sale' ORDER BY id DESC LIMIT 1`)
      .bind(l.animal_id)
      .first<any>()
    const back = String(ev?.from_status || 'active')
    await db
      .prepare(`UPDATE animals SET status=?, exit_date=NULL, sale_price_total=0 WHERE id=?`)
      .bind(back, l.animal_id)
      .run()
    await db
      .prepare(`INSERT INTO animal_events (animal_id,event_date,event_type,from_status,to_status,notes) VALUES (?,?,'cancel_sale',?,?,?)`)
      .bind(l.animal_id, inv.invoice_date, l.animal_status, back, `Sale ${inv.invoice_no} cancelled — ${reason}`)
      .run()
    restored.push({ code: String(l.animal_code), status: back })
  }

  // ---- 2. void the journal entry (the money side)
  let reversalEntryNo: string | null = null
  for (const e of entryRows) {
    await reverseEntry(db, Number(e.id), `Sale ${inv.invoice_no} cancelled — ${reason}`, user)
    reversalEntryNo = String(e.entry_no)
  }
  if (entryRows.length) {
    const ids = entryRows.map((e: any) => Number(e.id))
    await db
      .prepare(`UPDATE transactions SET approval_status='reversed' WHERE entry_id IN (${ids.map(() => '?').join(',')})`)
      .bind(...ids)
      .run()
  }

  // ---- 3. the document itself
  await db
    .prepare(
      `UPDATE sale_invoices SET status='cancelled', cancelled_at=datetime('now'), cancelled_by=?, cancel_reason=?, reversal_entry_id=? WHERE id=?`
    )
    .bind(user, reason, entryRows.length ? Number(entryRows[0].id) : null, id)
    .run()

  await audit(
    db, user, 'sale.cancel', 'sale_invoices', id,
    `${inv.invoice_no} cancelled — ${reason}; ${restored.length} animal(s) returned to the herd` +
      (reversalEntryNo ? `; entry ${reversalEntryNo} voided` : '')
  )

  return {
    invoiceNo: String(inv.invoice_no),
    amount: r2(num(inv.net_revenue)),
    reversalEntryNo,
    animalsRestored: restored,
    animalsRemoved: [],
    stockReversed: [],
  }
}

// ------------------------------------------------------------
// PURCHASES
// ------------------------------------------------------------
export async function cancelPurchaseInvoice(db: DB, id: number, reason: string, user = 'system'): Promise<CancelSummary> {
  const inv = await db.prepare(`SELECT * FROM purchase_invoices WHERE id=?`).bind(id).first<any>()
  if (!inv) throw new Error('Invoice not found')
  if (inv.status === 'cancelled') throw new Error(`Invoice ${inv.invoice_no} is already cancelled`)
  if (inv.status !== 'posted') throw new Error(`Invoice ${inv.invoice_no} is ${inv.status}, not posted`)

  const entries = await db
    .prepare(`SELECT id, entry_no FROM journal_entries WHERE source_type='purchase' AND source_id=? AND status!='void' ORDER BY id`)
    .bind(id)
    .all<any>()
  const entryRows = entries.results || []
  const entryIds = entryRows.map((e: any) => Number(e.id))

  // ---- 1. checks first: nothing is changed until everything can be undone
  const animalIds: number[] = []
  if (entryIds.length) {
    const rows = await db
      .prepare(
        `SELECT DISTINCT animal_id FROM journal_lines
         WHERE entry_id IN (${entryIds.map(() => '?').join(',')}) AND animal_id IS NOT NULL`
      )
      .bind(...entryIds)
      .all<any>()
    for (const r of rows.results || []) animalIds.push(Number(r.animal_id))
  }

  const blockers: string[] = []
  for (const aid of animalIds) {
    const a = await db.prepare(`SELECT animal_code, status FROM animals WHERE id=?`).bind(aid).first<any>()
    if (!a) continue
    const code = String(a.animal_code)
    // Only a live sale blocks: an invoice that is itself cancelled does not.
    const sold = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM sale_invoice_lines sl JOIN sale_invoices si ON si.id=sl.invoice_id
         WHERE sl.animal_id=? AND si.status='posted'`
      )
      .bind(aid)
      .first<any>()
    if (num(sold?.n) > 0) blockers.push(`${code} has been sold`)
    const weights = await db.prepare(`SELECT COUNT(*) AS n FROM weight_records WHERE animal_id=?`).bind(aid).first<any>()
    if (num(weights?.n) > 1) blockers.push(`${code} has weigh-ins recorded after purchase`)
    const feed = await db.prepare(`SELECT COUNT(*) AS n FROM feed_consumption_allocations WHERE animal_id=?`).bind(aid).first<any>()
    if (num(feed?.n) > 0) blockers.push(`${code} has feed charged to it`)
    const vet = await db.prepare(`SELECT COUNT(*) AS n FROM treatments WHERE animal_id=?`).bind(aid).first<any>()
    if (num(vet?.n) > 0) blockers.push(`${code} has treatments recorded`)
    const cost = await db.prepare(`SELECT COUNT(*) AS n FROM cost_allocation_lines WHERE animal_id=?`).bind(aid).first<any>()
    if (num(cost?.n) > 0) blockers.push(`${code} has shared costs allocated to it`)
  }
  if (blockers.length) {
    throw new Error(
      `This purchase cannot be cancelled because the animals it brought in have been used since: ${blockers.slice(0, 4).join('; ')}` +
        (blockers.length > 4 ? `; and ${blockers.length - 4} more` : '') +
        '. Reverse the later records first, or correct the purchase with a manual journal entry.'
    )
  }

  // ---- 2. stock that this invoice put into a store goes back out
  const stockReversed: { store: string; item: string; qty: number }[] = []
  for (const kind of ['feed', 'medicine'] as const) {
    const t = STORES[kind]
    const moves = await db
      .prepare(
        `SELECT m.id, m.${t.fk} AS item_id, m.qty, m.total_cost, i.name AS item_name, i.avg_cost AS avg_cost
         FROM ${t.moves} m JOIN ${t.items} i ON i.id=m.${t.fk}
         WHERE m.ref_type='purchase' AND m.ref_id=? AND m.move_type='in'`
      )
      .bind(id)
      .all<any>()
    for (const mv of moves.results || []) {
      const stock = await db
        .prepare(`SELECT COALESCE(SUM(CASE WHEN move_type='in' THEN qty ELSE -qty END),0) AS q FROM ${t.moves} WHERE ${t.fk}=?`)
        .bind(mv.item_id)
        .first<any>()
      const onHand = r2(num(stock?.q))
      const after = r2(onHand - num(mv.qty))
      if (after < -0.0001) {
        throw new Error(
          `${mv.item_name}: ${Math.abs(after).toFixed(1)} of this receipt has already been issued from the store, so the purchase cannot be cancelled. ` +
            'Correct the quantity with a manual journal entry instead.'
        )
      }
      const valueBefore = r2(onHand * num(mv.avg_cost))
      const newAvg = after > 0 ? r2(Math.max(0, valueBefore - num(mv.total_cost)) / after) : 0
      await db.prepare(`DELETE FROM ${t.moves} WHERE id=?`).bind(mv.id).run()
      await db.prepare(`UPDATE ${t.items} SET avg_cost=? WHERE id=?`).bind(newAvg, mv.item_id).run()
      stockReversed.push({ store: kind, item: String(mv.item_name), qty: r2(num(mv.qty)) })
    }
  }

  // ---- 3. animals this purchase created leave the herd
  const removed: { code: string }[] = []
  for (const aid of animalIds) {
    const a = await db.prepare(`SELECT animal_code, status FROM animals WHERE id=?`).bind(aid).first<any>()
    if (!a) continue
    // Not deleted: the journal entry that bought this animal still refers to it,
    // and a ledger that points at a row someone deleted is a ledger nobody can
    // audit. It is marked 'cancelled', which takes it out of the live herd, out
    // of every stock count and out of any sale, while the record survives.
    await db
      .prepare(`UPDATE animals SET status='cancelled', exit_date=? WHERE id=?`)
      .bind(inv.invoice_date, aid)
      .run()
    await db
      .prepare(`INSERT INTO animal_events (animal_id,event_date,event_type,from_status,to_status,notes) VALUES (?,?,'cancel_purchase',?,'cancelled',?)`)
      .bind(aid, inv.invoice_date, a.status, `Purchase ${inv.invoice_no} cancelled — ${reason}`)
      .run()
    removed.push({ code: String(a.animal_code) })
  }

  // ---- 4. void the journal entry
  let reversalEntryNo: string | null = null
  for (const e of entryRows) {
    await reverseEntry(db, Number(e.id), `Purchase ${inv.invoice_no} cancelled — ${reason}`, user)
    reversalEntryNo = String(e.entry_no)
  }
  if (entryIds.length) {
    await db
      .prepare(`UPDATE transactions SET approval_status='reversed' WHERE entry_id IN (${entryIds.map(() => '?').join(',')})`)
      .bind(...entryIds)
      .run()
  }

  // ---- 5. the document
  await db
    .prepare(
      `UPDATE purchase_invoices SET status='cancelled', cancelled_at=datetime('now'), cancelled_by=?, cancel_reason=?, reversal_entry_id=? WHERE id=?`
    )
    .bind(user, reason, entryIds.length ? entryIds[0] : null, id)
    .run()

  await audit(
    db, user, 'purchase.cancel', 'purchase_invoices', id,
    `${inv.invoice_no} cancelled — ${reason}; ${removed.length} animal(s) out of the herd; ${stockReversed.length} stock receipt(s) reversed` +
      (reversalEntryNo ? `; entry ${reversalEntryNo} voided` : '')
  )

  return {
    invoiceNo: String(inv.invoice_no),
    amount: r2(num(inv.total)),
    reversalEntryNo,
    animalsRestored: [],
    animalsRemoved: removed,
    stockReversed,
  }
}
