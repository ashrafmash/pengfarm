// ============================================================
// MANUAL ENTRIES AND CLOSED PERIODS
//
// A ledger with no manual entry is a ledger an accountant cannot finish the
// year in: adjustments, accruals and corrections all need one. And a ledger
// where last year can still change is a ledger whose figures nobody can sign.
//
// Both live here. The lock is enforced inside postEntry(), which every money
// path in the program already goes through, so no route can forget it.
// ============================================================
import { A } from './coa'
import { postEntry, type JLine } from './posting'
import { r2, num } from './util'
import type { DB } from './services'

export const periodOf = (date: string): string => String(date || '').slice(0, 7)

export async function isClosed(db: DB, date: string): Promise<boolean> {
  const row = await db.prepare(`SELECT period FROM closed_periods WHERE period=?`).bind(periodOf(date)).first<any>()
  return !!row
}

/** Throws when the month of `date` has been closed. Called by postEntry(). */
export async function assertOpen(db: DB, date: string): Promise<void> {
  const p = periodOf(date)
  if (!p || p.length !== 7) return
  const row = await db.prepare(`SELECT period, closed_by FROM closed_periods WHERE period=?`).bind(p).first<any>()
  if (row) {
    throw new Error(
      `The period ${p} is closed${row.closed_by ? ' by ' + row.closed_by : ''}. Reopen it from Accounting → Close period before posting anything dated in it.`
    )
  }
}

export interface ClosedPeriod {
  period: string
  closed_at: string
  closed_by: string
  entry_id: number | null
  entry_no: string | null
}

export async function closedPeriods(db: DB): Promise<ClosedPeriod[]> {
  const rows = await db
    .prepare(
      `SELECT c.period, c.closed_at, c.closed_by, c.entry_id, je.entry_no
       FROM closed_periods c LEFT JOIN journal_entries je ON je.id=c.entry_id
       ORDER BY c.period DESC`
    )
    .all<any>()
  return (rows.results || []) as ClosedPeriod[]
}

/** The revenue and expense balances of one month, as they stand now. */
async function nominalBalances(db: DB, period: string): Promise<{ code: string; name: string; bal: number; type: string }[]> {
  const rows = await db
    .prepare(
      `SELECT a.code, a.name, a.type, COALESCE(SUM(jl.debit-jl.credit),0) AS bal
       FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id
       WHERE a.type IN ('revenue','expense')
         AND jl.entry_date>=? AND jl.entry_date<=?
         AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void' OR source_type='close')
       GROUP BY a.id
       HAVING ABS(COALESCE(SUM(jl.debit-jl.credit),0)) > 0.004
       ORDER BY a.code`
    )
    .bind(`${period}-01`, `${period}-31`)
    .all<any>()
  return (rows.results || []).map((r: any) => ({ code: r.code, name: r.name, type: r.type, bal: r2(num(r.bal)) }))
}

export interface CloseResult {
  period: string
  entryId: number | null
  entryNo: string | null
  netToRetained: number
}

/**
 * Close a month: zero its revenue and expense accounts into retained earnings,
 * then lock it. The closing entry is marked source_type='close', which every
 * report skips, so the income statement still shows the month's real activity
 * while the ledger itself is clean at the year boundary.
 */
export async function closePeriod(db: DB, period: string, user = 'system', notes = ''): Promise<CloseResult> {
  if (!/^\d{4}-\d{2}$/.test(period)) throw new Error('Pick a month in the form YYYY-MM')
  const already = await db.prepare(`SELECT period FROM closed_periods WHERE period=?`).bind(period).first<any>()
  if (already) throw new Error(`The period ${period} is already closed`)

  const balances = await nominalBalances(db, period)
  let entryId: number | null = null
  let entryNo: string | null = null
  let net = 0

  if (balances.length) {
    const lines: JLine[] = []
    for (const b of balances) {
      // revenue sits as a credit balance, expense as a debit balance; the
      // closing entry does the opposite of each, and the difference lands in
      // retained earnings.
      if (b.bal < 0) lines.push({ code: b.code, debit: r2(-b.bal), memo: `Close ${period}` })
      else lines.push({ code: b.code, credit: r2(b.bal), memo: `Close ${period}` })
      net = r2(net - b.bal)
    }
    if (net > 0) lines.push({ code: A.RETAINED, credit: net, memo: `Result of ${period} transferred to retained earnings` })
    else if (net < 0) lines.push({ code: A.RETAINED, debit: r2(-net), memo: `Loss of ${period} transferred to retained earnings` })

    entryId = await postEntry(db, lines, {
      date: `${period}-28`,
      description: `Closing entry — ${period}`,
      sourceType: 'close',
      createdBy: user,
    })
    const e = await db.prepare(`SELECT entry_no FROM journal_entries WHERE id=?`).bind(entryId).first<any>()
    entryNo = e?.entry_no ?? null
  }

  await db
    .prepare(`INSERT INTO closed_periods (period, closed_by, entry_id, notes) VALUES (?,?,?,?)`)
    .bind(period, user, entryId, notes || null)
    .run()
  await db
    .prepare(`INSERT INTO audit_log (user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?)`)
    .bind(user, 'period.close', 'closed_periods', 0, `${period} closed${entryNo ? '; closing entry ' + entryNo : ''}; result ${net}`)
    .run()

  return { period, entryId, entryNo, netToRetained: net }
}

/** Unlock a month. The closing entry, if any, is voided so nothing is left behind. */
export async function reopenPeriod(db: DB, period: string, user = 'system', reason = ''): Promise<void> {
  const row = await db.prepare(`SELECT * FROM closed_periods WHERE period=?`).bind(period).first<any>()
  if (!row) throw new Error(`The period ${period} is not closed`)
  if (row.entry_id) {
    const { reverseEntry } = await import('./posting')
    await reverseEntry(db, Number(row.entry_id), `Period ${period} reopened — ${reason || 'no reason given'}`, user)
  }
  await db.prepare(`DELETE FROM closed_periods WHERE period=?`).bind(period).run()
  await db
    .prepare(`INSERT INTO audit_log (user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?)`)
    .bind(user, 'period.reopen', 'closed_periods', 0, `${period} reopened — ${reason || 'no reason given'}`)
    .run()
}

export { nominalBalances }
