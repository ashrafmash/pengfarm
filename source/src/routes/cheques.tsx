import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox } from '../lib/ui'
import { A } from '../lib/coa'
import {
  createCheque, changeCheque, openCheques, chequeStats, nextStatuses, daysToDue,
  STATUS_LABEL, STATUS_LABEL_AR, statusTone, statusMeaning, type ChequeDir, type ChequeStatus,
} from '../lib/cheques'
import { attachmentPanel, listAttachments } from '../lib/attachments'

const app = new Hono<Env>()

const CASH_ACCOUNTS = [
  { code: A.BANK, label: 'Bank account' },
  { code: A.CASH, label: 'Cash on hand (main safe)' },
  { code: A.PETTY, label: 'Petty cash' },
]

const DIR_LABEL: Record<ChequeDir, string> = { incoming: 'Incoming — from a customer', outgoing: 'Outgoing — to a supplier' }

function statusBadge(s: string): string {
  return `<span class="badge b-${statusTone(s)}">${esc(STATUS_LABEL[s] || s)}</span>`
}

function chequeForm(opts: { dir: ChequeDir; accounts: any[]; suppliers: any[]; customers: any[] }) {
  const isIn = opts.dir === 'incoming'
  const parties = isIn ? opts.customers : opts.suppliers
  return `<form method="post" action="/cheques/new">
    <input type="hidden" name="direction" value="${opts.dir}">
    ${fields(`
      ${select({ name: 'party_type', label: isIn ? 'Who gave the cheque' : 'Who the cheque is for', options: isIn
        ? [{ value: 'customer', label: 'Customer' }, { value: 'other', label: 'Other (a person, a trader)' }]
        : [{ value: 'supplier', label: 'Supplier' }, { value: 'other', label: 'Other (a person, a garage)' }] })}
      ${input({ name: 'party_name', label: 'Name on the cheque', required: true })}
      ${select({ name: 'party_id', label: isIn ? 'Customer account' : 'Supplier account', options: [
        { value: '', label: '— not a saved account —' },
        ...(parties || []).map((s: any) => ({ value: s.id, label: `${s.code} · ${s.name}` })),
      ], hint: 'Pick the account so the cheque settles the right balance.' })}
      ${moneyInput('amount', 'Amount (EGP)', undefined, true)}
      ${dateInput('due_date', 'Cheque date (the date written on it)', today())}
      ${input({ name: 'instrument_no', label: 'Cheque number', placeholder: 'the number printed on the cheque' })}
      ${input({ name: 'bank_name', label: 'Bank' })}
      ${select({ name: 'account_code', label: 'Our bank account', options: CASH_ACCOUNTS })}
      ${select({ name: 'counter_code', label: isIn ? 'Against (what it settles)' : 'Against (what it pays)', options:
        (opts.accounts || []).map((a: any) => ({ value: a.code, label: `${a.code} — ${a.name}` })),
        value: isIn ? A.AR : A.AP,
        hint: isIn ? 'Usually 1100 Customers, or the revenue account for a direct sale.' : 'Usually 2000 Suppliers, or the expense the cheque covers.' })}
    `)}
    ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
    <div class="ok-box" style="margin-bottom:14px">A cheque is not cash until it clears. ${isIn
      ? 'It sits in 1030 Cheques under collection, and only the collection moves it into the bank.'
      : 'It sits in 2010 Post-dated cheques issued, and only the clearance takes it out of the bank.'}</div>
    ${actions(isIn ? 'Register the incoming cheque' : 'Register the outgoing cheque')}
  </form>`
}

app.get('/', async (c) => {
  const db = c.env.DB
  const tab = c.req.query('tab') || 'register'
  const stats = await chequeStats(db)
  const open = await openCheques(db)
  const all = await db
    .prepare(
      `SELECT c.*, s.name AS supplier_name, cu.name AS customer_name
       FROM cheques c
       LEFT JOIN suppliers s ON c.party_type='supplier' AND s.id=c.party_id
       LEFT JOIN customers cu ON c.party_type='customer' AND cu.id=c.party_id
       ORDER BY c.due_date DESC, c.id DESC LIMIT 200`
    )
    .all<any>()
  const accounts = await db.prepare(`SELECT code,name FROM accounts ORDER BY sort_order, code`).all<any>()
  const suppliers = await db.prepare(`SELECT id,code,name FROM suppliers WHERE is_active=1 ORDER BY name`).all<any>()
  const customers = await db.prepare(`SELECT id,code,name FROM customers WHERE is_active=1 ORDER BY name`).all<any>()

  const t = today()
  const dueList = open.filter((x: any) => daysToDue(x.due_date) <= 7)
  const overdue = open.filter((x: any) => x.due_date < t)

  const rows = (all.results || []).map((x: any) => [
    `<a class="mono link" href="/cheques/${x.id}">${esc(x.cheque_no)}</a>`,
    `<span class="badge b-${x.direction === 'incoming' ? 'info' : 'warn'}">${x.direction === 'incoming' ? 'In' : 'Out'}</span>`,
    esc(x.party_name || '—'),
    `<span class="mono">${esc(x.due_date)}</span>`,
    `<span class="mono muted">${esc(x.instrument_no || '')}</span>`,
    `<span class="ta-r">${money(x.amount)}</span>`,
    statusBadge(x.status),
    `<span class="mono muted">${esc(x.counter_code)}</span>`,
    `<a class="btn btn-sm" href="/cheques/${x.id}">Open</a>`,
  ])

  const dueRows = dueList.map((x: any) => {
    const d = daysToDue(x.due_date)
    return [
      `<a class="mono link" href="/cheques/${x.id}">${esc(x.cheque_no)}</a>`,
      `<span class="badge b-${x.direction === 'incoming' ? 'info' : 'warn'}">${x.direction === 'incoming' ? 'In' : 'Out'}</span>`,
      esc(x.party_name || '—'),
      `<span class="mono">${esc(x.due_date)}</span>`,
      `<span class="ta-r">${money(x.amount)}</span>`,
      d < 0
        ? `<span class="badge b-bad">${Math.abs(d)} day${Math.abs(d) === 1 ? '' : 's'} late</span>`
        : d === 0
          ? `<span class="badge b-warn">today</span>`
          : `<span class="badge b-info">in ${d} day${d === 1 ? '' : 's'}</span>`,
    ]
  })

  const tabs = `<div class="tabs">
    <a class="tab${tab === 'register' ? ' active' : ''}" href="/cheques">Register</a>
    <a class="tab${tab === 'due' ? ' active' : ''}" href="/cheques?tab=due">Due &amp; overdue</a>
    <a class="tab${tab === 'new-in' ? ' active' : ''}" href="/cheques?tab=new-in">+ Incoming</a>
    <a class="tab${tab === 'new-out' ? ' active' : ''}" href="/cheques?tab=new-out">+ Outgoing</a>
  </div>`

  let content = ''
  if (tab === 'due') {
    content = card(
      'Cheques falling due in the next 7 days, and any already late',
      table(['Cheque', 'Dir', 'Party', 'Date', 'Amount', 'When'], dueRows, {
        empty: 'Nothing due in the next 7 days.', align: [4],
      }),
      { cls: 'flush' }
    )
  } else if (tab === 'new-in' || tab === 'new-out') {
    content = card(
      tab === 'new-in' ? 'Register an incoming cheque' : 'Register an outgoing cheque',
      chequeForm({
        dir: tab === 'new-in' ? 'incoming' : 'outgoing',
        accounts: accounts.results || [],
        suppliers: suppliers.results || [],
        customers: customers.results || [],
      })
    )
  } else {
    content = card(
      'Cheque register',
      table(['Cheque', 'Dir', 'Party', 'Date', 'No.', 'Amount', 'Status', 'Against', ''], rows, {
        empty: 'No cheques registered yet.', align: [5],
      }),
      { cls: 'flush' }
    )
  }

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Cheques in hand', money(stats.incomingOpen), { icon: '⌗', tone: 'info', sub: 'Incoming, not collected yet' })}
    ${kpi('Cheques issued', money(stats.outgoingOpen), { tone: 'warn', sub: 'Outgoing, not cleared yet' })}
    ${kpi('Due this week', fmtNum(stats.dueThisWeek, 0), { tone: stats.dueThisWeek ? 'warn' : 'ok', sub: 'Next 7 days' })}
    ${kpi('Overdue', fmtNum(overdue.length, 0), { tone: overdue.length ? 'bad' : 'ok', sub: 'Date passed, still open' })}
  </div>
  ${tabs}
  ${content}
  <p class="hint">Cheques are promises, not money. A cheque received waits in 1030 Cheques under collection; a cheque issued waits in 2010 Post-dated cheques issued. Only collection and clearance touch the bank, so the cash figures stay true. Depositing or delivering the paper posts nothing — the screen says so when you do it.</p>
  `
  return c.html(
    layout({
      title: 'Cheques',
      active: '/cheques',
      subtitle: 'Incoming and outgoing cheques, their states, and what falls due',
      body,
    })
  )
})

app.post('/new', async (c) => {
  const b = await body(c)
  const who = (c.get('user') as any)?.name || 'system'
  try {
    const dir: ChequeDir = b.direction === 'incoming' ? 'incoming' : 'outgoing'
    const res = await createCheque(c.env.DB, {
      direction: dir,
      partyType: b.party_type || 'other',
      partyId: b.party_id ? Number(b.party_id) : null,
      partyName: b.party_name,
      bankName: b.bank_name,
      instrumentNo: b.instrument_no,
      amount: n(b.amount),
      dueDate: b.due_date || today(),
      accountCode: b.account_code || A.BANK,
      counterCode: b.counter_code || (dir === 'incoming' ? A.AR : A.AP),
      notes: b.notes,
      user: who,
    })
    return c.redirect(`/cheques/${res.id}?ok=${encodeURIComponent(`Cheque ${res.chequeNo} registered.`)}`)
  } catch (e: any) {
    return c.redirect(`/cheques?tab=${b.direction === 'incoming' ? 'new-in' : 'new-out'}&err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/:id/state', async (c) => {
  const id = Number(c.req.param('id'))
  const b = await body(c)
  const who = (c.get('user') as any)?.name || 'system'
  try {
    const to = String(b.to || '') as ChequeStatus
    const res = await changeCheque(c.env.DB, { id, to, date: b.date || today(), reason: b.reason, user: who })
    const msg = res.posted
      ? `Cheque marked ${STATUS_LABEL[to].toLowerCase()} and the entry posted.`
      : `Cheque marked ${STATUS_LABEL[to].toLowerCase()}. No money moved, so no entry was posted.`
    return c.redirect(`/cheques/${id}?ok=${encodeURIComponent(msg)}`)
  } catch (e: any) {
    return c.redirect(`/cheques/${id}?err=${encodeURIComponent(e.message)}`)
  }
})

app.get('/:id', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const ch = await db.prepare(`SELECT * FROM cheques WHERE id=?`).bind(id).first<any>()
  if (!ch) return c.redirect(`/cheques?err=${encodeURIComponent('Cheque not found')}`)
  const dir = ch.direction as ChequeDir
  const events = await db
    .prepare(`SELECT e.*, je.entry_no FROM cheque_events e LEFT JOIN journal_entries je ON je.id=e.entry_id WHERE e.cheque_id=? ORDER BY e.id`)
    .bind(id)
    .all<any>()
  const accounts = await db.prepare(`SELECT code,name FROM accounts`).all<any>()
  const nameOf = (code: string) => {
    const a = (accounts.results || []).find((x: any) => x.code === code)
    return a ? `${code} — ${a.name}` : code
  }
  const attachments = await listAttachments(db, 'cheque', id)
  const allowed = nextStatuses(dir, ch.status as ChequeStatus)
  const due = daysToDue(ch.due_date)

  const stateButtons = allowed.length
    ? `<form method="post" action="/cheques/${id}/state" class="filter-bar" style="align-items:flex-end">
        <div class="field"><label for="to">Move to</label>
          <select id="to" name="to">${allowed.map((s) => `<option value="${s}">${esc(STATUS_LABEL[s])} — ${esc(statusMeaning(dir, s))}</option>`).join('')}</select></div>
        <div class="field"><label for="date">Date it happened</label><input id="date" type="date" name="date" value="${esc(today())}"></div>
        <div class="field"><label for="reason">Reason (for a bounce or a cancel)</label><input id="reason" name="reason"></div>
        <button class="btn btn-primary" type="submit">Apply</button>
      </form>`
    : `<div class="ok-box">This cheque is ${esc((STATUS_LABEL[ch.status] || ch.status).toLowerCase())} and cannot change any further.</div>`

  const timeline = (events.results || []).map((e: any) => [
    `<span class="mono muted">${esc(String(e.ts).replace('T', ' ').slice(0, 16))}</span>`,
    e.from_status ? statusBadge(e.from_status) : `<span class="muted">—</span>`,
    `<span class="muted">→</span>`,
    statusBadge(e.to_status),
    e.entry_no
      ? `<a class="mono link" href="/accounting?entry=${e.entry_id}">${esc(e.entry_no)}</a>`
      : `<span class="muted">no entry</span>`,
    `<span class="muted">${esc(e.reason || '')}</span>`,
  ])

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Amount', money(ch.amount), { icon: '⌗', tone: dir === 'incoming' ? 'info' : 'warn' })}
    ${kpi('Cheque date', esc(ch.due_date), {
      tone: ch.status === 'bounced' ? 'bad' : due < 0 ? 'bad' : due <= 7 ? 'warn' : 'ok',
      sub: due < 0 ? `${Math.abs(due)} day(s) late` : due === 0 ? 'due today' : `in ${due} day(s)`,
    })}
    ${kpi('State', STATUS_LABEL[ch.status] || ch.status, { sub: statusMeaning(dir, ch.status as ChequeStatus) })}
    ${kpi('Against account', esc(ch.counter_code), { sub: nameOf(ch.counter_code) })}
  </div>

  <div class="grid-2">
    ${card('The cheque', `
      <div class="split-totals"><span class="muted">Our number</span><span class="mono">${esc(ch.cheque_no)}</span></div>
      <div class="split-totals"><span class="muted">Direction</span><span>${esc(DIR_LABEL[dir])}</span></div>
      <div class="split-totals"><span class="muted">Party</span><span>${esc(ch.party_name || '—')}</span></div>
      <div class="split-totals"><span class="muted">Cheque number</span><span class="mono">${esc(ch.instrument_no || '—')}</span></div>
      <div class="split-totals"><span class="muted">Bank</span><span>${esc(ch.bank_name || '—')}</span></div>
      <div class="split-totals"><span class="muted">Our account</span><span class="mono">${esc(nameOf(ch.account_code))}</span></div>
      <div class="split-totals"><span class="muted">Registered by</span><span>${esc(ch.created_by || 'system')}</span></div>
      ${ch.notes ? `<div class="split-totals"><span class="muted">Notes</span><span>${esc(ch.notes)}</span></div>` : ''}
    `)}

    ${card('Change the state', `
      <p class="hint" style="margin:0 0 12px">Each state that moves money posts one entry, and the entry number appears in the timeline below. A bounce after collection also reverses the cash register row.</p>
      ${stateButtons}
    `)}
  </div>

  ${card('Timeline — every state change', table(['When', 'From', '', 'To', 'Entry', 'Reason'], timeline, {
    empty: 'No state changes yet.', cls: '',
  }), { cls: 'flush' })}

  ${attachmentPanel({ entityType: 'cheque', entityId: id, rows: attachments, back: `/cheques/${id}` })}
  `
  return c.html(
    layout({
      title: `Cheque ${ch.cheque_no}`,
      active: '/cheques',
      subtitle: `${ch.party_name} · ${money(ch.amount)} · ${ch.due_date}`,
      body,
    })
  )
})

export default app
