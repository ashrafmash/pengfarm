// ============================================================
// POSTING ENGINE
// Every money event becomes ONE balanced journal entry.
// Invariant enforced here: sum(debit) == sum(credit).
// Nothing else in the app writes journal_lines.
// ============================================================
import { A, accountMap } from './coa'
import { r2, nextSeq, num } from './util'
import { assertOpen } from './periods'

export interface JLine {
  code: string
  debit?: number
  credit?: number
  animalId?: number | null
  batchId?: number | null
  supplierId?: number | null
  customerId?: number | null
  memo?: string
}

export interface EntryOpts {
  date: string
  description: string
  sourceType: string
  sourceId?: number | null
  createdBy?: string
  status?: string
}

/** Create a balanced journal entry. Throws if debits != credits. */
export async function postEntry(db: D1Database, lines: JLine[], opts: EntryOpts): Promise<number> {
  const accts = await accountMap(db)
  const clean = lines
    .map((l) => ({ ...l, debit: r2(l.debit || 0), credit: r2(l.credit || 0) }))
    .filter((l) => l.debit !== 0 || l.credit !== 0)

  const dr = r2(clean.reduce((s, l) => s + l.debit, 0))
  const cr = r2(clean.reduce((s, l) => s + l.credit, 0))
  if (clean.length < 2) throw new Error(`Journal entry needs >=2 lines (got ${clean.length})`)
  if (Math.abs(dr - cr) > 0.009) {
    throw new Error(`Unbalanced journal entry: debit ${dr} != credit ${cr} — "${opts.description}"`)
  }
  for (const l of clean) {
    if (!accts.has(l.code)) throw new Error(`Unknown account code: ${l.code}`)
  }

  // A closed month is closed for every money path, not just the one that
  // remembers to check: the closing entry itself is the only exception.
  if ((opts.sourceType || '') !== 'close') await assertOpen(db, opts.date)

  const entryNo = await nextSeq(db, 'journal', 'JE-', 5)
  const ins = await db
    .prepare(
      `INSERT INTO journal_entries (entry_no,entry_date,description,source_type,source_id,status,created_by)
       VALUES (?,?,?,?,?,?,?)`
    )
    .bind(entryNo, opts.date, opts.description, opts.sourceType, opts.sourceId ?? null, opts.status ?? 'posted', opts.createdBy ?? 'system')
    .run()
  const entryId = Number(ins.meta.last_row_id)

  const stmts = clean.map((l) =>
    db
      .prepare(
        `INSERT INTO journal_lines (entry_id,entry_date,account_id,debit,credit,animal_id,batch_id,supplier_id,customer_id,memo)
         VALUES (?,?,?,?,?,?,?,?,?,?)`
      )
      .bind(
        entryId, opts.date, accts.get(l.code)!.id, l.debit, l.credit,
        l.animalId ?? null, l.batchId ?? null, l.supplierId ?? null, l.customerId ?? null, l.memo ?? null
      )
  )
  if (stmts.length) await db.batch(stmts)
  return entryId
}

/**
 * Void a journal entry. NEVER mutates posted amounts — the lines stay exactly
 * as posted for the audit trail; the entry is simply marked 'void' so it has
 * no financial effect.
 *
 * Why voiding rather than posting a contra entry: every balance query in the
 * app already excludes status='void'. Posting a contra entry as well would
 * mean the pair is counted ONCE (the contra) while the original is dropped —
 * which is a genuine accounting error. That was the original bug: reversing a
 * 45,000 labour entry moved the overhead control from -54,000 to -99,000
 * instead of leaving it at -54,000. Void-only makes the exclusion logic
 * correct by construction.
 *
 * Source documents are unwound too, so subsidiary ledgers and the sub-ledgers
 * (allocations, depreciation, cash transactions) stay in step with the GL.
 */
export async function reverseEntry(db: D1Database, entryId: number, reason: string, voidedBy = 'system'): Promise<number> {
  const e = await db.prepare(`SELECT * FROM journal_entries WHERE id=?`).bind(entryId).first<any>()
  if (!e) throw new Error('Entry not found')
  if (e.status === 'void') throw new Error(`Entry ${e.entry_no} is already void`)

  // 1. Unwind the source document BEFORE voiding the entry, so a partial
  //    failure leaves the entry posted and the operator can retry safely.
  const srcId = e.source_id ?? null

  if (e.source_type === 'allocation' && srcId) {
    const al = await db.prepare(`SELECT * FROM cost_allocations WHERE id=?`).bind(srcId).first<any>()
    if (al) {
      // cost_allocations carries UNIQUE(period_start,period_end,cost_nature,basis),
      // so the row must be removed for the period to become allocatable again.
      // The audit trail survives in the voided journal entry + audit_log.
      await db.prepare(`DELETE FROM cost_allocation_lines WHERE allocation_id=?`).bind(srcId).run()
      await db.prepare(`DELETE FROM cost_allocations WHERE id=?`).bind(srcId).run()
    }
  } else if (e.source_type === 'depreciation' && srcId) {
    const run = await db.prepare(`SELECT * FROM depreciation_runs WHERE id=?`).bind(srcId).first<any>()
    if (run) {
      // Reduce each asset by exactly what this run added, then remove the run
      // so the month can be recalculated.
      const lines = await db.prepare(`SELECT asset_id, amount FROM depreciation_lines WHERE run_id=?`).bind(srcId).all<any>()
      const rows = lines.results || []
      if (rows.length) {
        await db.batch(rows.map((l: any) =>
          db.prepare(`UPDATE fixed_assets SET accumulated_depreciation = MAX(0, accumulated_depreciation - ?) WHERE id=?`)
            .bind(l.amount, l.asset_id)
        ))
        await db.prepare(`DELETE FROM depreciation_lines WHERE run_id=?`).bind(srcId).run()
      } else {
        // Legacy run without per-asset detail: distribute the stored total
        // straight-line so the register still unwinds correctly.
        const assets = await db.prepare(`SELECT id FROM fixed_assets WHERE status='active'`).all<any>()
        const list = assets.results || []
        if (list.length) {
          const each = r2(num(run.amount) / list.length)
          await db.batch(list.map((a: any, i: number) => {
            const amt = i === list.length - 1 ? r2(num(run.amount) - each * (list.length - 1)) : each
            return db.prepare(`UPDATE fixed_assets SET accumulated_depreciation = MAX(0, accumulated_depreciation - ?) WHERE id=?`)
              .bind(amt, a.id)
          }))
        }
      }
      await db.prepare(`DELETE FROM depreciation_runs WHERE id=?`).bind(srcId).run()
    }
  } else if (e.source_type === 'txn' && srcId) {
    // Mark the cash transaction reversed (keep the row for the audit trail).
    await db.prepare(`UPDATE transactions SET approval_status='reversed' WHERE id=?`).bind(srcId).run()
  }

  // 2. Mark the entry void. Its lines remain untouched forever.
  await db.prepare(
    `UPDATE journal_entries SET status='void', void_reason=?, voided_at=datetime('now'), voided_by=? WHERE id=?`
  ).bind(reason, voidedBy, entryId).run()

  // 3. Audit trail.
  await db.prepare(
    `INSERT INTO audit_log (user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?)`
  ).bind(voidedBy, 'journal.void', 'journal_entries', entryId,
    `${e.entry_no} voided — ${reason}`).run()

  return entryId
}

/** Trial-balance check: whole ledger must be balanced. */
export async function trialBalance(db: D1Database): Promise<{ totalDr: number; totalCr: number; balanced: boolean }> {
  const r = await db
    .prepare(`SELECT COALESCE(SUM(debit),0) AS dr, COALESCE(SUM(credit),0) AS cr FROM journal_lines`)
    .first<{ dr: number; cr: number }>()
  const dr = r2(r?.dr ?? 0)
  const cr = r2(r?.cr ?? 0)
  return { totalDr: dr, totalCr: cr, balanced: Math.abs(dr - cr) < 0.01 }
}

/** Balance for an account code as of a date. */
export async function accountBalance(db: D1Database, code: string, asOf?: string): Promise<number> {
  const sql = asOf
    ? `SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS bal FROM journal_lines jl
       JOIN accounts a ON a.id=jl.account_id WHERE a.code=? AND jl.entry_date<=?
       AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')`
    : `SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS bal FROM journal_lines jl
       JOIN accounts a ON a.id=jl.account_id WHERE a.code=?
       AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')`
  const st = db.prepare(sql)
  const r = asOf ? await st.bind(code, asOf).first<any>() : await st.bind(code).first<any>()
  return r2(r?.bal ?? 0)
}

/** Accumulated cost capitalised against one animal (account 1300). */
export async function animalCost(db: D1Database, animalId: number): Promise<number> {
  const r = await db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS bal FROM journal_lines jl
       JOIN accounts a ON a.id=jl.account_id
       WHERE a.code=? AND jl.animal_id=?
       AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')`
    )
    .bind(A.LIVESTOCK, animalId)
    .first<any>()
  return r2(r?.bal ?? 0)
}

/** Bulk animal costs — one query instead of N. */
export async function animalCosts(db: D1Database, ids?: number[]): Promise<Map<number, number>> {
  let sql = `SELECT jl.animal_id AS id, COALESCE(SUM(jl.debit-jl.credit),0) AS bal FROM journal_lines jl
             JOIN accounts a ON a.id=jl.account_id
             WHERE a.code=? AND jl.animal_id IS NOT NULL
             AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')`
  const binds: any[] = [A.LIVESTOCK]
  if (ids && ids.length) {
    sql += ` AND jl.animal_id IN (${ids.map(() => '?').join(',')})`
    binds.push(...ids)
  }
  sql += ` GROUP BY jl.animal_id`
  const rows = await db.prepare(sql).bind(...binds).all<any>()
  const m = new Map<number, number>()
  for (const r of rows.results || []) m.set(r.id, r2(r.bal))
  return m
}

/** Cash position: sum of all cash-type accounts. */
export async function cashPosition(db: D1Database, asOf?: string): Promise<number> {
  const sql = `SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS bal FROM journal_lines jl
               JOIN accounts a ON a.id=jl.account_id
               WHERE a.is_cash=1 ${asOf ? 'AND jl.entry_date<=?' : ''}
               AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')`
  const st = db.prepare(sql)
  const r = asOf ? await st.bind(asOf).first<any>() : await st.first<any>()
  return r2(r?.bal ?? 0)
}
