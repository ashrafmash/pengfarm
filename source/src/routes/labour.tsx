import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox } from '../lib/ui'
import { A } from '../lib/coa'
import { recordCashTxn } from '../lib/services'
import { getSetting } from '../lib/util'
import {
  addEmployee, setEmployeeActive, markAttendance, attendanceFor, dayCounts, advanceBalances,
  payrollPreview, runPayroll, voidPayroll, defaultPeriod, periodDays,
  ATT_LABEL, ATT_WEIGHT, type AttStatus,
} from '../lib/labour'
import { attachmentPanel, listAttachments } from '../lib/attachments'

const app = new Hono<Env>()

const CASH_ACCOUNTS = [
  { code: A.CASH, label: 'Cash on hand (main safe)' },
  { code: A.BANK, label: 'Bank account' },
  { code: A.PETTY, label: 'Petty cash' },
]

const ATT_LIST: AttStatus[] = ['present', 'half', 'absent', 'leave', 'holiday']

app.get('/', async (c) => {
  const db = c.env.DB
  const tab = c.req.query('tab') || 'workers'
  const attDate = c.req.query('date') || today()
  const period = defaultPeriod()
  const from = c.req.query('from') || period.from
  const to = c.req.query('to') || period.to

  const emps = await db.prepare(`SELECT * FROM employees ORDER BY is_active DESC, name`).all<any>()
  const list = (emps.results || []) as any[]
  const active = list.filter((e) => Number(e.is_active) === 1)
  const marks = await attendanceFor(db, attDate)
  const advances = await advanceBalances(db)
  const preview = await payrollPreview(db, from, to)
  const counts = await dayCounts(db, from, to)

  const runs = await db
    .prepare(
      `SELECT r.*, je.entry_no FROM payroll_runs r LEFT JOIN journal_entries je ON je.id=r.entry_id
       ORDER BY r.period_end DESC, r.id DESC LIMIT 60`
    )
    .all<any>()

  const wagesThisMonth = await db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS v FROM journal_lines jl
       JOIN accounts a ON a.id=jl.account_id
       JOIN journal_entries je ON je.id=jl.entry_id
       WHERE a.code=? AND je.source_type='payroll' AND je.status!='void' AND jl.entry_date>=?
         AND jl.entry_date<=?`
    )
    .bind(A.OVERHEAD, period.from, period.to)
    .first<any>()

  const openAdvances = r2([...advances.values()].reduce((s, v) => s + Math.max(0, v), 0))
  const presentToday = active.filter((e) => {
    const m = marks.get(Number(e.id))
    return m && (m.status === 'present' || m.status === 'half')
  }).length

  const empRows = list.map((e: any) => {
    const adv = r2(Math.max(0, advances.get(Number(e.id)) || 0))
    const rate = e.pay_basis === 'monthly' ? num(e.monthly_rate) : num(e.daily_rate)
    return [
      `<span class="mono">${esc(e.code)}</span>`,
      `<span>${esc(e.name)}</span>`,
      `<span class="muted">${esc(e.job || '')}</span>`,
      `<span class="pill">${e.pay_basis === 'monthly' ? 'Monthly' : 'Daily'}</span>`,
      `<span class="ta-r">${money(rate)}</span>`,
      `<span class="ta-r ${adv > 0 ? 'neg' : ''}">${money(adv)}</span>`,
      Number(e.is_active) === 1 ? `<span class="badge b-ok">Active</span>` : `<span class="badge b-muted">Stopped</span>`,
      `<form method="post" action="/labour/employee/toggle" style="display:inline">
         <input type="hidden" name="id" value="${e.id}">
         <input type="hidden" name="active" value="${Number(e.is_active) === 1 ? 0 : 1}">
         <button class="btn btn-sm" type="submit">${Number(e.is_active) === 1 ? 'Stop' : 'Restart'}</button>
       </form>`,
    ]
  })

  const attRows = active.map((e: any) => {
    const m = marks.get(Number(e.id))
    const cur = (m?.status || 'present') as AttStatus
    return [
      `<span class="mono">${esc(e.code)}</span>`,
      `<span>${esc(e.name)}</span>`,
      `<select name="st_${e.id}">${ATT_LIST.map(
        (s) => `<option value="${s}"${s === cur ? ' selected' : ''}>${esc(ATT_LABEL[s])}</option>`
      ).join('')}</select>`,
      `<input name="note_${e.id}" value="${esc(m?.note || '')}" placeholder="note">`,
    ]
  })

  const payRows = preview.map((l) => [
    `<span class="mono">${esc(l.code)}</span>`,
    `<span>${esc(l.name)}</span>`,
    `<span class="pill">${l.payBasis === 'monthly' ? 'Monthly' : 'Daily'}</span>`,
    `<span class="ta-r">${fmtNum(l.daysPresent, 1)}</span>`,
    `<span class="ta-r ${l.daysAbsent ? 'neg' : ''}">${fmtNum(l.daysAbsent, 0)}</span>`,
    `<span class="ta-r">${money(l.rate)}</span>`,
    `<span class="ta-r">${money(l.gross)}</span>`,
    `<span class="ta-r muted">${money(l.advanceOutstanding)}</span>`,
    `<input class="ta-r" style="width:110px" type="number" step="0.01" min="0" name="adv_${l.employeeId}" value="${l.advance}" data-adv data-gross="${l.gross}">`,
    `<input class="ta-r" style="width:100px" type="number" step="0.01" min="0" name="ded_${l.employeeId}" value="0" data-ded data-gross="${l.gross}">`,
    `<span class="ta-r" data-net="${l.employeeId}">${money(l.net)}</span>`,
  ])

  const runRows = (runs.results || []).map((r: any) => [
    `<a class="mono link" href="/labour/run/${r.id}">${esc(r.run_no)}</a>`,
    `<span class="mono">${esc(r.period_start)} → ${esc(r.period_end)}</span>`,
    `<span class="ta-r">${money(r.gross)}</span>`,
    `<span class="ta-r muted">${money(r.advances)}</span>`,
    `<span class="ta-r muted">${money(r.deductions)}</span>`,
    `<span class="ta-r">${money(r.net)}</span>`,
    r.status === 'void'
      ? `<span class="badge b-muted">Void</span>`
      : `<span class="badge b-ok">Posted</span>`,
    r.entry_no ? `<a class="mono link" href="/accounting">${esc(r.entry_no)}</a>` : `<span class="muted">—</span>`,
    `<a class="btn btn-sm" href="/labour/run/${r.id}">Open</a>`,
  ])

  const tabs = `<div class="tabs">
    <a class="tab${tab === 'workers' ? ' active' : ''}" href="/labour">Workers</a>
    <a class="tab${tab === 'attendance' ? ' active' : ''}" href="/labour?tab=attendance">Attendance</a>
    <a class="tab${tab === 'payroll' ? ' active' : ''}" href="/labour?tab=payroll">Payroll</a>
    <a class="tab${tab === 'history' ? ' active' : ''}" href="/labour?tab=history">History</a>
  </div>`

  let content = ''

  if (tab === 'attendance') {
    content = `
    ${card('Mark the day', `
      <form method="get" action="/labour" class="filter-bar">
        <input type="hidden" name="tab" value="attendance">
        <div class="field"><label for="date">Day</label><input id="date" type="date" name="date" value="${esc(attDate)}"></div>
        <button class="btn" type="submit">Show that day</button>
      </form>
      ${active.length
        ? `<form method="post" action="/labour/attendance">
            <input type="hidden" name="date" value="${esc(attDate)}">
            <div class="tbl-wrap"><table>
              <thead><tr><th>Code</th><th>Worker</th><th>Status</th><th>Note</th></tr></thead>
              <tbody>${attRows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody>
            </table></div>
            <p class="hint">Present counts as a full day, half as half, absent as nothing paid, leave and holiday as neither paid nor penalised. Re-marking a day replaces what was there.</p>
            ${actions('Save the day')}
          </form>`
        : `<div class="empty">No active workers yet. Add them on the Workers tab.</div>`}
    `)}
    ${card('Days recorded in the current payroll period', table(
      ['Worker', 'Present', 'Half', 'Absent', 'Leave', 'Holiday'],
      active.map((e: any) => {
        const d = counts.get(Number(e.id)) || { present: 0, half: 0, absent: 0, leave: 0, holiday: 0 }
        return [esc(e.name), fmtNum(d.present, 0), fmtNum(d.half, 0), fmtNum(d.absent, 0), fmtNum(d.leave, 0), fmtNum(d.holiday, 0)]
      }),
      { empty: 'No attendance recorded for this period yet.', align: [1, 2, 3, 4, 5] }
    ), { cls: 'flush' })}`
  } else if (tab === 'payroll') {
    content = `
    ${card('Run the payroll', `
      <form method="get" action="/labour" class="filter-bar">
        <input type="hidden" name="tab" value="payroll">
        <div class="field"><label for="from">From</label><input id="from" type="date" name="from" value="${esc(from)}"></div>
        <div class="field"><label for="to">To</label><input id="to" type="date" name="to" value="${esc(to)}"></div>
        <button class="btn" type="submit">Recalculate</button>
      </form>
      <div class="split-totals"><span class="muted">Days in this period</span><span class="mono">${fmtNum(periodDays(from, to), 0)}</span></div>
      <p class="hint">A daily worker is paid the days marked present, and a half day is half. A monthly worker gets the salary less 1/30 for each absent day. The advance box starts at what the worker still owes and can be lowered.</p>
      ${preview.length
        ? `<form method="post" action="/labour/run" data-payroll-form>
            <input type="hidden" name="from" value="${esc(from)}">
            <input type="hidden" name="to" value="${esc(to)}">
            <div class="tbl-wrap"><table>
              <thead><tr><th>Code</th><th>Worker</th><th>Basis</th><th>Days</th><th>Absent</th><th>Rate</th><th>Gross</th><th>Advance owed</th><th>Recover</th><th>Deduct</th><th>Net</th></tr></thead>
              <tbody>${payRows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody>
            </table></div>
            <div class="form-grid" style="margin-top:14px">
              ${select({ name: 'cash_code', label: 'Pay from', options: CASH_ACCOUNTS })}
              ${input({ name: 'notes', label: 'Notes on this run' })}
            </div>
            <div class="ok-box" style="margin-bottom:14px">One entry: wages to 1900 Overhead Control, advances recovered to 1110, other deductions to 4020, and the net out of the chosen account. The wages then follow the same cost allocation as every other overhead.</div>
            ${actions('Post the payroll')}
          </form>`
        : `<div class="empty">No active workers to pay.</div>`}
    `)}
    ${card('Advance to a worker', `
      <form method="post" action="/labour/advance">
        ${fields(`
          ${select({ name: 'employee_id', label: 'Worker', required: true, options: [
            { value: '', label: '— select —' },
            ...active.map((e: any) => ({ value: e.id, label: `${e.code} · ${e.name}` })),
          ] })}
          ${moneyInput('amount', 'Advance (EGP)', undefined, true)}
          ${dateInput('date', 'Date', today())}
          ${select({ name: 'account_code', label: 'Paid from', options: CASH_ACCOUNTS })}
          ${input({ name: 'description', label: 'Note' })}
        `)}
        ${actions('Pay the advance')}
      </form>
      <p class="hint">An advance is not an expense: it sits in 1110 Employee advances and is recovered from the next payroll.</p>
    `)}`
  } else if (tab === 'history') {
    content = card(
      'Payroll runs',
      table(['Run', 'Period', 'Gross', 'Advances', 'Deductions', 'Net', 'Status', 'Entry', ''], runRows, {
        empty: 'No payroll has been run yet.', align: [2, 3, 4, 5],
      }),
      { cls: 'flush' }
    )
  } else {
    content = `
    <div class="grid-2">
      ${card('Add a worker', `
        <form method="post" action="/labour/employee">
          ${fields(`
            ${input({ name: 'name', label: 'Name', required: true })}
            ${input({ name: 'job', label: 'Job', placeholder: 'feeder, guard, herdsman' })}
            ${input({ name: 'phone', label: 'Phone' })}
            ${select({ name: 'pay_basis', label: 'Paid by', options: [
              { value: 'daily', label: 'Day rate' }, { value: 'monthly', label: 'Monthly salary' },
            ] })}
            ${moneyInput('daily_rate', 'Day rate (EGP)')}
            ${moneyInput('monthly_rate', 'Monthly salary (EGP)')}
            ${dateInput('hire_date', 'Started on', today(), false)}
          `)}
          ${actions('Add the worker')}
        </form>
      `)}
      ${card('What wages do to the books', `
        <p class="hint" style="margin:0 0 12px">A payroll run posts one entry:</p>
        <div class="split-totals"><span class="muted">Dr</span><span>1900 Overhead Control — the gross wage</span></div>
        <div class="split-totals"><span class="muted">Cr</span><span>1110 Employee advances — what was recovered</span></div>
        <div class="split-totals"><span class="muted">Cr</span><span>4020 Other income — deductions</span></div>
        <div class="split-totals"><span class="muted">Cr</span><span>cash / bank — the net paid</span></div>
        <p class="hint" style="margin-top:12px">Because the cost lands in 1900, the monthly cost allocation can capitalise it into the animals on feed, exactly like feed and vet cost. Nothing about the cash-basis vouchers changes.</p>
      `)}
    </div>
    ${card('Workers', table(['Code', 'Name', 'Job', 'Basis', 'Rate', 'Advance owed', 'Status', ''], empRows, {
      empty: 'No workers yet.', align: [4, 5],
    }), { cls: 'flush' })}`
  }

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Active workers', fmtNum(active.length, 0), { icon: '☗', sub: `${list.length} on the register` })}
    ${kpi('Present today', fmtNum(presentToday, 0), { tone: presentToday ? 'ok' : 'warn', sub: esc(attDate) })}
    ${kpi(`Wages ${period.label}`, money(num(wagesThisMonth?.v)), { tone: 'info', sub: 'Posted to overhead control' })}
    ${kpi('Advances outstanding', money(openAdvances), { tone: openAdvances > 0 ? 'warn' : 'ok', sub: 'To be recovered from wages' })}
  </div>
  ${tabs}
  ${content}
  `
  return c.html(
    layout({
      title: 'Workers &amp; Wages',
      active: '/labour',
      subtitle: 'Attendance, advances and the payroll run',
      body,
    })
  )
})

app.post('/employee', async (c) => {
  const b = await body(c)
  try {
    await addEmployee(c.env.DB, {
      name: b.name,
      job: b.job,
      phone: b.phone,
      payBasis: b.pay_basis === 'monthly' ? 'monthly' : 'daily',
      dailyRate: n(b.daily_rate),
      monthlyRate: n(b.monthly_rate),
      hireDate: b.hire_date,
      notes: b.notes,
    })
    return c.redirect(`/labour?ok=${encodeURIComponent('Worker added.')}`)
  } catch (e: any) {
    return c.redirect(`/labour?err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/employee/toggle', async (c) => {
  const b = await body(c)
  await setEmployeeActive(c.env.DB, Number(b.id), String(b.active) === '1')
  return c.redirect(`/labour?ok=${encodeURIComponent('Worker updated.')}`)
})

app.post('/attendance', async (c) => {
  const b = await body(c)
  try {
    const date = b.date || today()
    const rows = Object.keys(b)
      .filter((k) => k.startsWith('st_'))
      .map((k) => ({
        employeeId: Number(k.slice(3)),
        status: (b[k] as AttStatus),
        note: b['note_' + k.slice(3)] || undefined,
      }))
    if (!rows.length) throw new Error('No workers on the register to mark')
    const nWritten = await markAttendance(c.env.DB, { date, rows })
    return c.redirect(`/labour?tab=attendance&date=${date}&ok=${encodeURIComponent(`Attendance saved for ${nWritten} worker(s).`)}`)
  } catch (e: any) {
    return c.redirect(`/labour?tab=attendance&err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/advance', async (c) => {
  const b = await body(c)
  const who = (c.get('user') as any)?.name || 'system'
  try {
    const empId = Number(b.employee_id)
    if (!empId) throw new Error('Choose the worker')
    const emp = await c.env.DB.prepare(`SELECT * FROM employees WHERE id=?`).bind(empId).first<any>()
    if (!emp) throw new Error('Worker not found')
    const res = await recordCashTxn(c.env.DB, {
      date: b.date || today(),
      direction: 'payment',
      accountCode: b.account_code || A.CASH,
      amount: n(b.amount),
      category: 'employee_advance',
      counterCode: A.EMP_ADV,
      counterpartyType: 'employee',
      counterpartyId: empId,
      partyName: emp.name,
      description: b.description || `Advance to ${emp.name}`,
    })
    return c.redirect(`/finance/voucher/${res.txnId}?ok=${encodeURIComponent('Advance paid and its voucher issued.')}`)
  } catch (e: any) {
    return c.redirect(`/labour?tab=payroll&err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/run', async (c) => {
  const b = await body(c)
  const who = (c.get('user') as any)?.name || 'system'
  try {
    const overrides = new Map<number, { advance?: number; deduction?: number }>()
    for (const k of Object.keys(b)) {
      if (k.startsWith('adv_')) {
        const id = Number(k.slice(4))
        overrides.set(id, { ...(overrides.get(id) || {}), advance: n(b[k]) })
      } else if (k.startsWith('ded_')) {
        const id = Number(k.slice(4))
        overrides.set(id, { ...(overrides.get(id) || {}), deduction: n(b[k]) })
      }
    }
    const res = await runPayroll(c.env.DB, {
      from: b.from, to: b.to, cashCode: b.cash_code || A.CASH, overrides, notes: b.notes, user: who,
    })
    return c.redirect(`/labour/run/${res.runId}?ok=${encodeURIComponent(`Payroll ${res.runNo} posted — one entry for ${money(res.net)} net.`)}`)
  } catch (e: any) {
    return c.redirect(`/labour?tab=payroll&err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/run/:id/void', async (c) => {
  const id = Number(c.req.param('id'))
  const who = (c.get('user') as any)?.name || 'system'
  try {
    await voidPayroll(c.env.DB, id, who)
    return c.redirect(`/labour/run/${id}?ok=${encodeURIComponent('Payroll voided and its entry reversed.')}`)
  } catch (e: any) {
    return c.redirect(`/labour/run/${id}?err=${encodeURIComponent(e.message)}`)
  }
})

app.get('/run/:id', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const run = await db
    .prepare(`SELECT r.*, je.entry_no FROM payroll_runs r LEFT JOIN journal_entries je ON je.id=r.entry_id WHERE r.id=?`)
    .bind(id)
    .first<any>()
  if (!run) return c.redirect(`/labour?tab=history&err=${encodeURIComponent('Payroll run not found')}`)
  const lines = await db
    .prepare(
      `SELECT l.*, e.name, e.code FROM payroll_lines l JOIN employees e ON e.id=l.employee_id
       WHERE l.run_id=? ORDER BY e.name`
    )
    .bind(id)
    .all<any>()
  const attachments = await listAttachments(db, 'payroll_run', id)

  const rows = (lines.results || []).map((l: any) => [
    `<span class="mono">${esc(l.code)}</span>`,
    `<a class="link" href="/labour/slip/${id}/${l.employee_id}">${esc(l.name)}</a>`,
    `<span class="ta-r">${fmtNum(l.days_present, 1)}</span>`,
    `<span class="ta-r">${fmtNum(l.days_absent, 0)}</span>`,
    `<span class="ta-r">${money(l.rate)}</span>`,
    `<span class="ta-r">${money(l.gross)}</span>`,
    `<span class="ta-r muted">${money(l.advance_deducted)}</span>`,
    `<span class="ta-r muted">${money(l.other_deduction)}</span>`,
    `<span class="ta-r"><strong>${money(l.net)}</strong></span>`,
    `<a class="btn btn-sm" href="/labour/slip/${id}/${l.employee_id}">Pay slip</a>`,
  ])

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Gross wages', money(run.gross), { icon: '☗', tone: 'info' })}
    ${kpi('Advances recovered', money(run.advances), { tone: 'warn' })}
    ${kpi('Deductions', money(run.deductions), { tone: 'warn' })}
    ${kpi('Net paid', money(run.net), { tone: 'ok', sub: esc(run.cash_code || '') })}
  </div>
  ${card('The run', `
    <div class="split-totals"><span class="muted">Run</span><span class="mono">${esc(run.run_no)}</span></div>
    <div class="split-totals"><span class="muted">Period</span><span class="mono">${esc(run.period_start)} → ${esc(run.period_end)}</span></div>
    <div class="split-totals"><span class="muted">Journal entry</span><span>${run.entry_no ? `<a class="mono link" href="/accounting">${esc(run.entry_no)}</a>` : '—'}</span></div>
    <div class="split-totals"><span class="muted">Status</span><span>${run.status === 'void' ? `<span class="badge b-muted">Void</span>` : `<span class="badge b-ok">Posted</span>`}</span></div>
    ${run.notes ? `<div class="split-totals"><span class="muted">Notes</span><span>${esc(run.notes)}</span></div>` : ''}
    ${run.status === 'void'
      ? ''
      : `<form method="post" action="/labour/run/${id}/void" style="margin-top:14px"
           onsubmit="return confirm('Void this payroll? The entry is reversed and the period becomes runnable again.')">
           <button class="btn btn-danger" type="submit">Void this run</button>
         </form>`}
  `)}
  ${card('Per worker', table(
    ['Code', 'Worker', 'Days', 'Absent', 'Rate', 'Gross', 'Advance', 'Deduct', 'Net', ''],
    rows, { empty: 'No lines on this run.', align: [2, 3, 4, 5, 6, 7, 8] }
  ), { cls: 'flush' })}
  ${attachmentPanel({ entityType: 'payroll_run', entityId: id, rows: attachments, back: `/labour/run/${id}` })}
  `
  return c.html(
    layout({
      title: `Payroll ${run.run_no}`,
      active: '/labour',
      subtitle: `${run.period_start} to ${run.period_end} · ${money(run.net)} net`,
      body,
    })
  )
})

/** A pay slip a worker can be handed, printed on the same paper as a voucher. */
app.get('/slip/:runId/:empId', async (c) => {
  const db = c.env.DB
  const runId = Number(c.req.param('runId'))
  const empId = Number(c.req.param('empId'))
  const run = await db.prepare(`SELECT * FROM payroll_runs WHERE id=?`).bind(runId).first<any>()
  const line = await db
    .prepare(`SELECT l.*, e.name, e.code, e.job FROM payroll_lines l JOIN employees e ON e.id=l.employee_id WHERE l.run_id=? AND l.employee_id=?`)
    .bind(runId, empId)
    .first<any>()
  if (!run || !line) return c.redirect(`/labour?tab=history&err=${encodeURIComponent('Pay slip not found')}`)
  const farm = (await getSetting(db, 'farm_name', '')) || 'Cattle Fattening Farm'
  return c.html(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>قسيمة راتب — ${esc(line.name)}</title>
<link rel="stylesheet" href="/static/fonts.css">
<link rel="stylesheet" href="/static/app.css">
<style>
  @page { size: A5; margin: 8mm; }
  body { background:#fff; color:#111; font-family:'Inter','Segoe UI',sans-serif; padding:10mm }
  .slip { max-width: 148mm; margin: 0 auto; border:1px solid #999; border-radius:8px; padding:14px 16px }
  .slip h1 { font-size:15px; margin:0 0 2px }
  .slip .farm { font-size:12px; color:#555; margin:0 0 12px }
  .slip table { width:100%; border-collapse:collapse; font-size:12.5px }
  .slip td { padding:5px 4px; border-bottom:1px dashed #ccc }
  .slip td.l { color:#555; width:52% }
  .slip td.v { text-align:left; font-variant-numeric:tabular-nums }
  .slip .net { margin-top:10px; display:flex; justify-content:space-between; font-weight:700; font-size:14px; border-top:2px solid #333; padding-top:8px }
  .sign { display:flex; justify-content:space-between; margin-top:26px; font-size:11.5px; color:#555 }
  .sign div { border-top:1px solid #999; padding-top:4px; width:44%; text-align:center }
  .bar { margin:0 auto 10px; max-width:148mm; text-align:left }
  @media print { .bar { display:none } body { padding:0 } }
</style></head><body>
<div class="bar"><button class="btn" onclick="window.print()">طباعة / Print</button></div>
<div class="slip">
  <h1>قسيمة راتب — Pay slip</h1>
  <p class="farm">${esc(farm)} · ${esc(run.run_no)} · ${esc(run.period_start)} → ${esc(run.period_end)}</p>
  <table>
    <tr><td class="l">العامل / Worker</td><td class="v">${esc(line.name)} (${esc(line.code)})</td></tr>
    <tr><td class="l">الوظيفة / Job</td><td class="v">${esc(line.job || '—')}</td></tr>
    <tr><td class="l">أيام الحضور / Days present</td><td class="v">${fmtNum(line.days_present, 1)}</td></tr>
    <tr><td class="l">أيام الغياب / Days absent</td><td class="v">${fmtNum(line.days_absent, 0)}</td></tr>
    <tr><td class="l">المعدل / Rate</td><td class="v">${money(line.rate)}</td></tr>
    <tr><td class="l">الأجر / Gross wage</td><td class="v">${money(line.gross)}</td></tr>
    <tr><td class="l">سلفة مخصومة / Advance recovered</td><td class="v">${money(line.advance_deducted)}</td></tr>
    <tr><td class="l">خصم آخر / Other deduction</td><td class="v">${money(line.other_deduction)}</td></tr>
  </table>
  <div class="net"><span>الصافي / Net paid</span><span>${money(line.net)}</span></div>
  <div class="sign"><div>توقيع العامل / Worker</div><div>عن المزرعة / For the farm</div></div>
</div>
</body></html>`)
})

export default app
