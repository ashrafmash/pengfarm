// ============================================================
// STOCK BATCHES AND EXPIRY (feed store + medicine store)
//
// A fattening farm loses real money on two things: a sack of feed that went
// mouldy, and a vial of medicine used two months past its date because nobody
// looked. Both are cheap to prevent once the batch is recorded.
//
// Rules kept here:
//   • every receipt may carry a batch number and an expiry date;
//   • an issue takes the NEAREST EXPIRY FIRST (FEFO), the way a pharmacy does,
//     and the out-move carries the batch it came from — so a treatment is
//     traceable to the vial;
//   • costing stays on the item's moving average, exactly as before, so the
//     books do not change shape just because stock is now tracked by batch.
// ============================================================
import { r2, num, today, daysBetween } from './util'
import type { DB } from './services'

export type StoreKind = 'feed' | 'medicine'

const TABLES = {
  feed: { moves: 'feed_moves', item: 'feed_items', fk: 'feed_item_id' },
  medicine: { moves: 'medicine_moves', item: 'medicines', fk: 'medicine_id' },
} as const

export interface OpenBatch {
  batch_no: string | null
  expiry_date: string | null
  qty: number
}

/**
 * What is left in each batch of one item, nearest expiry first.
 * Grouping the in and out moves by batch number is what makes the remainder
 * per batch correct without a second table to keep in step.
 */
export async function openBatches(db: DB, kind: StoreKind, itemId: number): Promise<OpenBatch[]> {
  const t = TABLES[kind]
  const rows = await db
    .prepare(
      `SELECT batch_no,
              MIN(CASE WHEN move_type='in' THEN expiry_date END) AS expiry_date,
              SUM(CASE WHEN move_type='in' THEN qty ELSE -qty END) AS qty
       FROM ${t.moves}
       WHERE ${t.fk}=?
       GROUP BY batch_no
       HAVING SUM(CASE WHEN move_type='in' THEN qty ELSE -qty END) > 0.0001
       ORDER BY CASE WHEN MIN(CASE WHEN move_type='in' THEN expiry_date END) IS NULL
                      OR MIN(CASE WHEN move_type='in' THEN expiry_date END)='' THEN 1 ELSE 0 END,
                MIN(CASE WHEN move_type='in' THEN expiry_date END),
                batch_no`
    )
    .bind(itemId)
    .all<any>()
  return (rows.results || []).map((r: any) => ({
    batch_no: r.batch_no ?? null,
    expiry_date: r.expiry_date ?? null,
    qty: r2(num(r.qty)),
  }))
}

export interface Issue {
  batch_no: string | null
  expiry_date: string | null
  qty: number
}

/**
 * Split a requested quantity across batches, nearest expiry first.
 * Returns what each batch gives up. The remainder that no batch covers (stock
 * recorded before batches existed) comes back as one untagged slice, so old
 * data keeps working instead of blocking the issue.
 */
export function planIssue(batches: OpenBatch[], wanted: number): Issue[] {
  const out: Issue[] = []
  let left = r2(wanted)
  for (const b of batches) {
    if (left <= 0.0001) break
    const take = Math.min(left, b.qty)
    if (take <= 0.0001) continue
    out.push({ batch_no: b.batch_no, expiry_date: b.expiry_date, qty: r2(take) })
    left = r2(left - take)
  }
  if (left > 0.0001) out.push({ batch_no: null, expiry_date: null, qty: r2(left) })
  return out
}

/** Write the out-moves for an issue. Returns the slices actually written. */
export async function writeIssue(
  db: DB,
  p: { kind: StoreKind; itemId: number; date: string; qty: number; unitCost: number; refType: string; refId: number | null }
): Promise<Issue[]> {
  const batches = await openBatches(db, p.kind, p.itemId)
  const slices = planIssue(batches, p.qty)
  const t = TABLES[p.kind]
  const stmts = slices.map((s) =>
    db
      .prepare(
        `INSERT INTO ${t.moves} (${t.fk},move_date,move_type,qty,unit_cost,total_cost,ref_type,ref_id,expiry_date,batch_no)
         VALUES (?,?,'out',?,?,?,?,?,?,?)`
      )
      .bind(p.itemId, p.date, s.qty, p.unitCost, r2(s.qty * p.unitCost), p.refType, p.refId, s.expiry_date, s.batch_no)
  )
  if (stmts.length) await db.batch(stmts)
  return slices
}

export interface ExpiryRow {
  kind: StoreKind
  item_id: number
  item_name: string
  unit: string
  batch_no: string | null
  expiry_date: string
  qty: number
  value: number
  days_left: number
  state: 'expired' | 'soon' | 'ok'
}

/**
 * Everything still in store that carries an expiry date.
 * `soon` is what expires inside the alert window (default 30 days).
 */
export async function expiryRows(db: DB, soonDays = 30, todayDate = today()): Promise<ExpiryRow[]> {
  const out: ExpiryRow[] = []
  for (const kind of ['feed', 'medicine'] as StoreKind[]) {
    const t = TABLES[kind]
    const rows = await db
      .prepare(
        `SELECT i.id AS item_id, i.name AS item_name, i.unit AS unit, i.avg_cost AS avg_cost,
                m.batch_no AS batch_no,
                MIN(CASE WHEN m.move_type='in' THEN m.expiry_date END) AS expiry_date,
                SUM(CASE WHEN m.move_type='in' THEN m.qty ELSE -m.qty END) AS qty
         FROM ${t.item} i JOIN ${t.moves} m ON m.${t.fk}=i.id
         WHERE m.expiry_date IS NOT NULL AND m.expiry_date <> ''
         GROUP BY i.id, m.batch_no
         HAVING SUM(CASE WHEN m.move_type='in' THEN m.qty ELSE -m.qty END) > 0.0001`
      )
      .all<any>()
    for (const r of rows.results || []) {
      const expiry = String(r.expiry_date || '')
      if (!expiry) continue
      const left = daysBetween(todayDate, expiry)
      out.push({
        kind,
        item_id: Number(r.item_id),
        item_name: String(r.item_name),
        unit: String(r.unit || ''),
        batch_no: r.batch_no ?? null,
        expiry_date: expiry,
        qty: r2(num(r.qty)),
        value: r2(num(r.qty) * num(r.avg_cost)),
        days_left: left,
        state: left < 0 ? 'expired' : left <= soonDays ? 'soon' : 'ok',
      })
    }
  }
  return out.sort((a, b) => a.days_left - b.days_left)
}

export async function expiryStats(db: DB, soonDays = 30): Promise<{ expired: number; soon: number; expiredValue: number }> {
  const rows = await expiryRows(db, soonDays)
  return {
    expired: rows.filter((r) => r.state === 'expired').length,
    soon: rows.filter((r) => r.state === 'soon').length,
    expiredValue: r2(rows.filter((r) => r.state === 'expired').reduce((s, r) => s + r.value, 0)),
  }
}

export const storeLabel = (k: StoreKind): string => (k === 'feed' ? 'Feed' : 'Medicine')
export const storeLabelAr = (k: StoreKind): string => (k === 'feed' ? 'أعلاف' : 'أدوية')
