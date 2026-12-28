// ============================================================
// LABOUR — attendance, advances and the payroll run
//
// On a fattening farm wages are one of the two or three biggest cost lines,
// and until now they were a single anonymous "salaries" voucher. This module
// keeps the people, the days they actually worked, the money they took in
// advance, and turns the period into ONE payroll entry.
//
// Accounting shape, chosen to fit the rest of the program rather than fight it:
//   • the wage cost posts to 1900 Overhead Control, exactly like rent and
//     utilities, so the existing cost allocation can capitalise it into the
//     animals on feed. A payroll entry never invents a new cost path.
//   • an advance is not an expense: it is 1110 Employee advances (an asset)
//     until the payroll recovers it.
//   • other deductions (a fine, a damage charge) go to 4020 Other income, so
//     the entry balances and the reason is visible in the ledger.
//   • the net is paid out of the chosen cash or bank account.
// ============================================================
import { A } from './coa'
import { postEntry, reverseEntry, type JLine } from './posting'
import { r2, num, nextSeq, today, daysBetween, addDays } from './util'
import type { DB } from './services'

export type PayBasis = 'daily' | 'monthly'
export type AttStatus = 'present' | 'half' | 'absent' | 'leave' | 'holiday'

export const ATT_LABEL: Record<AttStatus, string> = {
  present: 'Present',
  half: 'Half day',
  absent: 'Absent',
  leave: 'Leave',
  holiday: 'Holiday',
}

export const ATT_LABEL_AR: Record<AttStatus, string> = {
  present: 'حاضر',
  half: 'نص يوم',
  absent: 'غايب',
  leave: 'إجازة',
  holiday: 'عطلة',
}

/** How much of a day each status pays. Leave and holiday are neither paid nor penalised. */
export const ATT_WEIGHT: Record<AttStatus, number> = { present: 1, half: 0.5, absent: 0, leave: 0, holiday: 0 }

export interface NewEmployee {
  name: string
  job?: string
  phone?: string
  payBasis: PayBasis
  dailyRate?: number
  monthlyRate?: number
  hireDate?: string
  notes?: string
}

export async function addEmployee(db: DB, p: NewEmployee): Promise<number> {
  if (!p.name || !p.name.trim()) throw new Error('Enter the worker’s name')
  const daily = r2(num(p.dailyRate))
  const monthly = r2(num(p.monthlyRate))
  if (p.payBasis === 'daily' && !(daily > 0)) throw new Error('Enter a daily rate')
  if (p.payBasis === 'monthly' && !(monthly > 0)) throw new Error('Enter a monthly salary')
  const code = await nextSeq(db, 'employee', 'EMP-', 3)
  const res = await db
    .prepare(
      `INSERT INTO employees (code,name,job,phone,pay_basis,daily_rate,monthly_rate,hire_date,notes)
       VALUES (?,?,?,?,?,?,?,?,?)`
    )
    .bind(code, p.name.trim(), p.job || null, p.phone || null, p.payBasis, daily, monthly, p.hireDate || null, p.notes || null)
    .run()
  return Number(res.meta.last_row_id)
}

export async function setEmployeeActive(db: DB, id: number, active: boolean): Promise<void> {
  await db.prepare(`UPDATE employees SET is_active=? WHERE id=?`).bind(active ? 1 : 0, id).run()
}

/** One day's register, written in one go. Re-marking a day overwrites it. */
export async function markAttendance(
  db: DB,
  p: { date: string; rows: { employeeId: number; status: AttStatus; note?: string }[] }
): Promise<number> {
  const stmts = p.rows
    .filter((r) => r.employeeId && ATT_WEIGHT[r.status] !== undefined)
    .map((r) =>
      db
        .prepare(
          `INSERT INTO attendance (employee_id,att_date,status,note) VALUES (?,?,?,?)
           ON CONFLICT(employee_id,att_date) DO UPDATE SET status=excluded.status, note=excluded.note`
        )
        .bind(r.employeeId, p.date, r.status, r.note || null)
    )
  if (stmts.length) await db.batch(stmts)
  return stmts.length
}

export async function attendanceFor(db: DB, date: string): Promise<Map<number, any>> {
  const r = await db.prepare(`SELECT * FROM attendance WHERE att_date=?`).bind(date).all<any>()
  const m = new Map<number, any>()
  for (const row of r.results || []) m.set(Number(row.employee_id), row)
  return m
}

/** Per-employee day counts over a period, from the register. */
export async function dayCounts(
  db: DB,
  from: string,
  to: string
): Promise<Map<number, { present: number; half: number; absent: number; leave: number; holiday: number }>> {
  const r = await db
    .prepare(
      `SELECT employee_id, status, COUNT(*) AS n FROM attendance
       WHERE att_date>=? AND att_date<=? GROUP BY employee_id, status`
    )
    .bind(from, to)
    .all<any>()
  const m = new Map<number, { present: number; half: number; absent: number; leave: number; holiday: number }>()
  for (const row of r.results || []) {
    const id = Number(row.employee_id)
    if (!m.has(id)) m.set(id, { present: 0, half: 0, absent: 0, leave: 0, holiday: 0 })
    const rec = m.get(id)!
    const st = String(row.status) as AttStatus
    if (st in rec) (rec as any)[st] = Number(row.n)
  }
  return m
}

/**
 * Outstanding advance per worker: money paid out as an advance, less what past
 * payrolls have already recovered. Both sides are recorded, so the figure can
 * never drift away from the ledger.
 */
export async function advanceBalances(db: DB): Promise<Map<number, number>> {
  const paid = await db
    .prepare(
      `SELECT counterparty_id AS id, COALESCE(SUM(amount),0) AS amt FROM transactions
       WHERE category='employee_advance' AND counterparty_id IS NOT NULL
         AND approval_status<>'reversed'
       GROUP BY counterparty_id`
    )
    .all<any>()
  const recovered = await db
    .prepare(
      `SELECT employee_id AS id, COALESCE(SUM(advance_deducted),0) AS amt FROM payroll_lines GROUP BY employee_id`
    )
    .all<any>()
  const m = new Map<number, number>()
  for (const r of paid.results || []) m.set(Number(r.id), r2(num(r.amt)))
  for (const r of recovered.results || []) m.set(Number(r.id), r2((m.get(Number(r.id)) || 0) - num(r.amt)))
  return m
}

export interface PayLine {
  employeeId: number
  name: string
  code: string
  payBasis: PayBasis
  daysPresent: number
  daysAbsent: number
  rate: number
  gross: number
  advanceOutstanding: number
  advance: number
  deduction: number
  net: number
}

/**
 * What the period would pay, before anything is posted.
 *   daily   → days worked × daily rate (a half day is half)
 *   monthly → the salary, less the absent days at 1/30 each
 * Leave and holidays are not counted as absence.
 */
export async function payrollPreview(db: DB, from: string, to: string): Promise<PayLine[]> {
  const emps = await db.prepare(`SELECT * FROM employees WHERE is_active=1 ORDER BY name`).all<any>()
  const counts = await dayCounts(db, from, to)
  const advances = await advanceBalances(db)
  const out: PayLine[] = []
  for (const e of emps.results || []) {
    const c = counts.get(Number(e.id)) || { present: 0, half: 0, absent: 0, leave: 0, holiday: 0 }
    const daysPresent = r2(c.present + c.half * 0.5)
    const daysAbsent = c.absent
    let gross = 0
    let rate = 0
    if (e.pay_basis === 'monthly') {
      rate = r2(num(e.monthly_rate))
      gross = r2(Math.max(0, rate - (daysAbsent * rate) / 30))
    } else {
      rate = r2(num(e.daily_rate))
      gross = r2(daysPresent * rate)
    }
    const outstanding = r2(Math.max(0, advances.get(Number(e.id)) || 0))
    const advance = r2(Math.min(outstanding, gross))
    out.push({
      employeeId: Number(e.id),
      name: String(e.name),
      code: String(e.code),
      payBasis: e.pay_basis as PayBasis,
      daysPresent,
      daysAbsent,
      rate,
      gross,
      advanceOutstanding: outstanding,
      advance,
      deduction: 0,
      net: r2(gross - advance),
    })
  }
  return out
}

export interface PayrollInput {
  from: string
  to: string
  cashCode: string
  /** Per-employee overrides: how much advance to recover, and any other deduction. */
  overrides?: Map<number, { advance?: number; deduction?: number }>
  notes?: string
  user?: string
}

/** Post the period as one entry, and keep the per-worker detail behind it. */
export async function runPayroll(
  db: DB,
  p: PayrollInput
): Promise<{ runId: number; runNo: string; entryId: number; gross: number; advances: number; deductions: number; net: number }> {
  if (!p.from || !p.to) throw new Error('Choose the payroll period')
  if (p.to < p.from) throw new Error('The period ends before it starts')
  const existing = await db
    .prepare(`SELECT run_no FROM payroll_runs WHERE period_start=? AND period_end=? AND status<>'void'`)
    .bind(p.from, p.to)
    .first<any>()
  if (existing) throw new Error(`Payroll for this period was already run (${existing.run_no}). Void it first if you need to redo it.`)

  const preview = await payrollPreview(db, p.from, p.to)
  const lines: PayLine[] = preview.map((l) => {
    const ov = p.overrides?.get(l.employeeId)
    const adv = ov?.advance !== undefined ? r2(Math.max(0, Math.min(num(ov.advance), l.gross))) : l.advance
    const ded = ov?.deduction !== undefined ? r2(Math.max(0, num(ov.deduction))) : 0
    const net = r2(l.gross - adv - ded)
    if (net < 0) throw new Error(`Deductions for ${l.name} are more than the wage`)
    return { ...l, advance: adv, deduction: ded, net }
  })
  const payable = lines.filter((l) => l.gross > 0 || l.advance > 0 || l.deduction > 0)
  if (!payable.length) throw new Error('No wages to pay for this period — mark attendance first, or check the dates')

  const gross = r2(payable.reduce((s, l) => s + l.gross, 0))
  const advances = r2(payable.reduce((s, l) => s + l.advance, 0))
  const deductions = r2(payable.reduce((s, l) => s + l.deduction, 0))
  const net = r2(payable.reduce((s, l) => s + l.net, 0))

  const jlines: JLine[] = [{ code: A.OVERHEAD, debit: gross, memo: `Wages ${p.from} → ${p.to}` }]
  if (advances > 0) jlines.push({ code: A.EMP_ADV, credit: advances, memo: 'Advances recovered' })
  if (deductions > 0) jlines.push({ code: A.REV_MISC, credit: deductions, memo: 'Deductions' })
  if (net > 0) jlines.push({ code: p.cashCode || A.CASH, credit: net, memo: 'Wages paid' })

  const runNo = await nextSeq(db, 'payroll', 'PR-', 4)
  const entryId = await postEntry(db, jlines, {
    date: p.to,
    description: `Payroll ${runNo} — ${payable.length} worker(s), ${p.from} to ${p.to}`,
    sourceType: 'payroll',
    createdBy: p.user || 'system',
  })
  const run = await db
    .prepare(
      `INSERT INTO payroll_runs (run_no,period_start,period_end,entry_id,gross,advances,deductions,net,cash_code,status,notes,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,'posted',?,?)`
    )
    .bind(runNo, p.from, p.to, entryId, gross, advances, deductions, net, p.cashCode || A.CASH, p.notes || null, p.user || 'system')
    .run()
  const runId = Number(run.meta.last_row_id)

  await db.batch(
    payable.map((l) =>
      db
        .prepare(
          `INSERT INTO payroll_lines (run_id,employee_id,days_present,days_absent,rate,gross,advance_deducted,other_deduction,net)
           VALUES (?,?,?,?,?,?,?,?,?)`
        )
        .bind(runId, l.employeeId, l.daysPresent, l.daysAbsent, l.rate, l.gross, l.advance, l.deduction, l.net)
    )
  )

  return { runId, runNo, entryId, gross, advances, deductions, net }
}

/** Undo a payroll run: the entry is voided, the detail stays for the record. */
export async function voidPayroll(db: DB, runId: number, user = 'system', reason = 'Payroll voided'): Promise<void> {
  const run = await db.prepare(`SELECT * FROM payroll_runs WHERE id=?`).bind(runId).first<any>()
  if (!run) throw new Error('Payroll run not found')
  if (run.status === 'void') throw new Error('This payroll run is already void')
  if (run.entry_id) await reverseEntry(db, Number(run.entry_id), reason, user)
  await db.prepare(`UPDATE payroll_runs SET status='void' WHERE id=?`).bind(runId).run()
}

/** The default payroll period: last month, 1st to the last day. */
export function defaultPeriod(): { from: string; to: string; label: string } {
  const t = today()
  const firstOfThis = t.slice(0, 8) + '01'
  const lastMonthEnd = addDays(firstOfThis, -1)
  return { from: lastMonthEnd.slice(0, 8) + '01', to: lastMonthEnd, label: lastMonthEnd.slice(0, 7) }
}

/** Days in a period, for the "n of m days" hint. */
export const periodDays = (from: string, to: string): number => Math.max(1, daysBetween(from, to) + 1)
