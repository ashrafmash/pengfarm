import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, pct } from '../lib/util'
import { flashBox, monthRange } from '../lib/ui'
import { incomeStatement, balanceSheet, trialBalanceRows, cashFlow, cashBasisPL } from '../lib/reports'
import { trialBalance, reverseEntry } from '../lib/posting'
import { runDepreciation } from '../lib/services'
import { body, n, input, select, fields, actions, dateInput, moneyInput } from '../lib/forms'
import { readCookie } from '../lib/cookies'

const app = new Hono<Env>()

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'trial', label: 'Trial Balance' },
  { key: 'pl', label: 'Income Statement' },
  { key: 'bs', label: 'Balance Sheet' },
  { key: 'cashflow', label: 'Cash Flow' },
  { key: 'cashbasis', label: 'Cash Basis (receipts & payments)' },
  { key: 'journal', label: 'General Journal' },
  { key: 'ledger', label: 'General Ledger' },
  { key: 'assets', label: 'Fixed Assets' },
]

app.get('/', async (c) => {
  const db = c.env.DB
  const tab = c.req.query('tab') || 'overview'
  const range = monthRange(c.req.query('month'))
  const asOf = c.req.query('asof') || range.to

  const tabsHtml = `<div class="tabs">${TABS.map((t) =>
    `<a class="tab${tab === t.key ? ' active' : ''}" href="/accounting?tab=${t.key}&month=${range.label}">${esc(t.label)}</a>`
  ).join('')}</div>`

  let content = ''

  if (tab === 'overview') {
    const tb = await trialBalance(db)
    const is = await incomeStatement(db, range.from, range.to)
    const bs = await balanceSheet(db, asOf)
    const jeCount = await db.prepare(`SELECT COUNT(*) AS n FROM journal_entries WHERE status!='void'`).first<any>()
    const lineCount = await db.prepare(`SELECT COUNT(*) AS n FROM journal_lines`).first<any>()

    content = `
    <div class="kpi-grid">
      ${kpi('Ledger integrity', tb.balanced ? 'BALANCED' : 'OUT OF BALANCE', { icon: '▦', tone: tb.balanced ? 'ok' : 'bad', sub: `Dr ${money(tb.totalDr)} = Cr ${money(tb.totalCr)}` })}
      ${kpi('Journal entries', fmtNum(num(jeCount?.n), 0), { sub: `${fmtNum(num(lineCount?.n), 0)} journal lines` })}
      ${kpi('Net profit (period)', money(is.netProfit), { tone: is.netProfit >= 0 ? 'ok' : 'bad', sub: `${esc(range.from)} → ${esc(range.to)}` })}
      ${kpi('Total assets', money(bs.totalAssets), { tone: 'gold', sub: `As at ${esc(asOf)}` })}
      ${kpi('Assets = L + E', bs.balanced ? 'YES' : 'NO', { tone: bs.balanced ? 'ok' : 'bad', sub: `Difference ${money(bs.diff)}` })}
    </div>

    <div class="grid-2">
      ${card('Double-entry controls', `
        <ul style="margin:0;padding-left:18px;line-height:1.9;font-size:12.5px;color:var(--txt2)">
          <li>Every money event posts one balanced journal entry — debits must equal credits or the post is rejected.</li>
          <li>Posted entries are never edited. Corrections are made by reversing entry, preserving history.</li>
          <li>Production costs capitalise to the herd; they become expense only on sale or death.</li>
          <li>Cash-flow, P&amp;L and balance sheet are all derived from the same journal — no parallel ledgers.</li>
          <li>Cost allocations record their driver value and share percentage for audit.</li>
        </ul>
      `)}
      ${card('Accrual vs cash view', `
        <p class="hint" style="margin:0 0 14px">Both views are available at any time, and both reconcile to the same ledger.</p>
        <div class="split-totals"><span class="muted">Net profit — accrual basis</span><span>${money(is.netProfit)}</span></div>
        <div class="split-totals"><span class="muted">Net cash movement (period)</span><span>${money(r2((await cashFlow(db, range.from, range.to)).receipts - (await cashFlow(db, range.from, range.to)).payments))}</span></div>
        <div class="split-totals"><span class="muted">Live herd at cost (not expensed)</span><span>${money(bs.livestock)}</span></div>
        <div class="split-totals"><span class="muted">Cash tied in inventory</span><span>${money(r2(bs.feedInv + bs.medInv))}</span></div>
        <p class="hint" style="margin-top:14px">The difference between accrual profit and cash movement is explained by herd capitalisation, inventory and receivables — not by an error.</p>
      `)}
    </div>

    ${card('Run depreciation', `<form method="post" action="/accounting/depreciation">
      ${fields(`
        ${input({ name: 'month', label: 'Period (YYYY-MM)', value: range.label, required: true })}
      `)}
      ${actions('Post monthly depreciation')}
    </form>
    <p class="hint">Straight-line depreciation of fixed assets, posted to Depreciation Expense (5040) and Accumulated Depreciation (1590). One run per month — duplicates are rejected.</p>`)}`
  }

  if (tab === 'trial') {
    const rows = await trialBalanceRows(db, asOf)
    const dr = r2(rows.reduce((s: number, r: any) => s + Math.max(0, r.bal), 0))
    const cr = r2(rows.reduce((s: number, r: any) => s + Math.max(0, -r.bal), 0))

    const trs = rows.map((r: any) => [
      `<span class="mono">${esc(r.code)}</span>`,
      esc(r.name),
      `<span class="pill">${esc(r.type)}</span>`,
      `<span class="ta-r">${r.bal > 0 ? money(r.bal) : ''}</span>`,
      `<span class="ta-r">${r.bal < 0 ? money(-r.bal) : ''}</span>`,
    ])

    content = `
    <form class="filter-bar" method="get" action="/accounting">
      <input type="hidden" name="tab" value="trial">
      <div class="field"><label for="asof">As at</label><input id="asof" type="date" name="asof" value="${esc(asOf)}"></div>
      <button class="btn btn-primary" type="submit">Apply</button>
    </form>
    ${card(`Trial balance as at ${asOf}`, table(['Code', 'Account', 'Type', 'Debit', 'Credit'], trs,
      { empty: 'No postings yet.', align: [3, 4] }) +
      `<tfoot><tr><td colspan="3">Totals</td>
        <td class="ta-r">${money(dr)}</td><td class="ta-r">${money(cr)}</td></tr></tfoot>`,
      { cls: 'flush' })}
    <p class="hint">Debit total ${money(dr)} vs credit total ${money(cr)} — difference ${money(r2(dr - cr))}. ${Math.abs(dr - cr) < 1 ? 'The ledger balances.' : 'The ledger does NOT balance — investigate before trusting any statement.'}</p>`
  }

  if (tab === 'pl') {
    const is = await incomeStatement(db, range.from, range.to)
    const line = (label: string, v: number, bold = false, negate = false) =>
      `<div class="split-totals"><span class="${bold ? '' : 'muted'}">${bold ? `<strong>${esc(label)}</strong>` : esc(label)}</span>
        <span class="${v < 0 ? 'neg' : ''}">${bold ? `<strong>${money(v)}</strong>` : money(v)}</span></div>`

    content = `
    <form class="filter-bar" method="get" action="/accounting">
      <input type="hidden" name="tab" value="pl">
      <div class="field"><label for="from">From</label><input id="from" type="date" name="from" value="${esc(range.from)}"></div>
      <div class="field"><label for="to">To</label><input id="to" type="date" name="to" value="${esc(range.to)}"></div>
      <button class="btn btn-primary" type="submit">Apply</button>
    </form>
    ${card(`Income statement · ${range.from} → ${range.to}`, `
      <div class="section-title">Revenue</div>
      ${line('Cattle sales', is.revenueCattle)}
      ${line('Other operating sales', is.revenueOther)}
      ${line('Other income / salvage', is.otherIncome)}
      ${line('Total revenue', is.totalRevenue, true)}
      <div class="section-title">Cost of sales</div>
      ${line('Cost of cattle sold', is.cogs)}
      ${line('Mortality &amp; loss', is.mortality)}
      ${line('Gross profit', is.grossProfit, true)}
      <div class="section-title">Operating expenses</div>
      ${line('General &amp; administrative', is.gae)}
      ${line('Selling expenses', is.selling)}
      ${line('Depreciation', is.depreciation)}
      ${line('Total operating expenses', is.totalOpex, true)}
      ${line('Operating profit', is.operatingProfit, true)}
      <div class="section-title">Financing</div>
      ${line('Interest expense', is.interest)}
      ${line('Net profit', is.netProfit, true)}
      <p class="hint" style="margin-top:16px">Gross margin ${is.totalRevenue > 0 ? pct(r2((is.grossProfit / is.totalRevenue) * 100)) : '—'} · Net margin ${is.totalRevenue > 0 ? pct(r2((is.netProfit / is.totalRevenue) * 100)) : '—'}</p>
    `)}`
  }

  if (tab === 'bs') {
    const bs = await balanceSheet(db, asOf)
    const row = (label: string, v: number, bold = false) =>
      `<div class="split-totals"><span class="${bold ? '' : 'muted'}">${bold ? `<strong>${esc(label)}</strong>` : esc(label)}</span>
        <span>${bold ? `<strong>${money(v)}</strong>` : money(v)}</span></div>`

    content = `
    <form class="filter-bar" method="get" action="/accounting">
      <input type="hidden" name="tab" value="bs">
      <div class="field"><label for="asof">As at</label><input id="asof" type="date" name="asof" value="${esc(asOf)}"></div>
      <button class="btn btn-primary" type="submit">Apply</button>
    </form>
    <div class="grid-2">
      ${card('Assets', `
        <div class="section-title">Current assets</div>
        ${row('Cash &amp; bank', bs.cash)}
        ${row('Accounts receivable', bs.ar)}
        ${row('Feed inventory', bs.feedInv)}
        ${row('Medicine inventory', bs.medInv)}
        ${row('Live herd — accumulated cost', bs.livestock)}
        ${bs.unallocated !== 0 ? row('Unallocated overhead control', bs.unallocated) : ''}
        <div class="section-title">Non-current assets</div>
        ${row('Fixed assets (net of depreciation)', bs.fixedNet)}
        ${row('TOTAL ASSETS', bs.totalAssets, true)}
      `)}
      ${card('Liabilities &amp; equity', `
        <div class="section-title">Liabilities</div>
        ${row('Accounts payable', bs.ap)}
        ${row('Loans payable', bs.loans)}
        ${row('Total liabilities', bs.totalLiabilities, true)}
        <div class="section-title">Equity</div>
        ${row('Capital', bs.capital)}
        ${row('Less: drawings', -bs.drawings)}
        ${row('Retained earnings (cumulative)', bs.retained)}
        ${row('Total equity', bs.totalEquity, true)}
        ${row('TOTAL LIABILITIES &amp; EQUITY', r2(bs.totalLiabilities + bs.totalEquity), true)}
      `)}
    </div>
    <div class="${bs.balanced ? 'ok-box' : 'error-box'}" style="margin-top:4px">
      ${bs.balanced
        ? '✓ Assets equal liabilities plus equity. The balance sheet reconciles.'
        : `✗ Out of balance by ${money(bs.diff)}. Do not rely on these figures until resolved.`}
    </div>`
  }

  if (tab === 'cashflow') {
    const cf = await cashFlow(db, range.from, range.to)
    const row = (label: string, v: number, bold = false) =>
      `<div class="split-totals"><span class="${bold ? '' : 'muted'}">${bold ? `<strong>${esc(label)}</strong>` : esc(label)}</span>
        <span class="${v < 0 ? 'neg' : ''}">${bold ? `<strong>${money(v)}</strong>` : money(v)}</span></div>`

    content = `
    <form class="filter-bar" method="get" action="/accounting">
      <input type="hidden" name="tab" value="cashflow">
      <div class="field"><label for="from">From</label><input id="from" type="date" name="from" value="${esc(range.from)}"></div>
      <div class="field"><label for="to">To</label><input id="to" type="date" name="to" value="${esc(range.to)}"></div>
      <button class="btn btn-primary" type="submit">Apply</button>
    </form>
    <div class="grid-2">
      ${card('Cash flow statement', `
        ${row('Opening cash balance', cf.opening)}
        ${row('Operating activities', cf.operating)}
        ${row('Investing activities', cf.investing)}
        ${row('Financing activities', cf.financing)}
        ${row('Net movement', r2(cf.operating + cf.investing + cf.financing), true)}
        ${row('Closing cash balance', cf.closing, true)}
      `)}
      ${card('Movement by source', table(['Source', 'Net cash'],
        cf.byCategory.map((r) => [
          `<span class="pill">${esc(r.category.replace(/_/g, ' '))}</span>`,
          `<span class="ta-r ${r.amount < 0 ? 'neg' : ''}">${money(r.amount)}</span>`,
        ]), { empty: 'No cash movement in this period.', align: [1] }), { cls: 'flush' })}
    </div>
    <p class="hint">Opening ${money(cf.opening)} + receipts ${money(cf.receipts)} − payments ${money(cf.payments)} = closing ${money(cf.closing)}. Cash only counts accounts flagged as cash/bank — accruals and inventory do not appear here.</p>`
  }


  if (tab === 'cashbasis') {
    const cb = await cashBasisPL(db, range.from, range.to)
    const isAr = readCookie('lang') === 'ar'
    const nm = (l: any) => (isAr && l.name_ar ? l.name_ar : l.name)
    const lineRows = (list: any[]) =>
      list.map((l) => [`<span class="mono muted">${esc(l.code)}</span> ${esc(nm(l))}`, `<span class="ta-r">${money(l.amount)}</span>`])

    content = `
    <div class="kpi-grid">
      ${kpi('Money received', money(cb.totalReceipts), { icon: '↓', tone: 'ok', sub: `${range.from} → ${range.to}` })}
      ${kpi('Money paid', money(cb.totalPayments), { icon: '↑', tone: 'bad' })}
      ${kpi('Cash result (operating)', money(cb.operatingNet), { tone: cb.operatingNet >= 0 ? 'ok' : 'bad', sub: 'Receipts − payments' })}
      ${kpi('Net cash movement', money(cb.netMovement), { tone: cb.netMovement >= 0 ? 'gold' : 'bad', sub: 'Including financing and investing' })}
    </div>
    <div class="grid-2">
      ${card('Money received', table(['Source', 'Amount'], lineRows(cb.receipts).concat([['<strong>Total received</strong>', `<strong>${money(cb.totalReceipts)}</strong>`]]), { empty: 'No receipts in this period.', align: [1] }), { cls: 'flush' })}
      ${card('Money paid', table(['Nature', 'Amount'], lineRows(cb.payments).concat([['<strong>Total paid</strong>', `<strong>${money(cb.totalPayments)}</strong>`]]), { empty: 'No payments in this period.', align: [1] }), { cls: 'flush' })}
    </div>
    <div class="grid-2">
      ${card('Financing', table(['Item', 'Amount'], lineRows(cb.financing), { empty: 'None this period.', align: [1] }), { cls: 'flush' })}
      ${card('Investing', table(['Item', 'Amount'], lineRows(cb.investing), { empty: 'None this period.', align: [1] }), { cls: 'flush' })}
    </div>
    <p class="hint">This is the books on a cash basis: revenue when the money arrives, cost when the money leaves. The accrual income statement is on its own tab, and herd cost per head is still built on the accrual side — that is why the two results differ, and neither is an error.</p>`
  }

  if (tab === 'journal') {
    const entries = await db.prepare(
      `SELECT je.*, COALESCE(SUM(jl.debit),0) AS total FROM journal_entries je
       LEFT JOIN journal_lines jl ON jl.entry_id=je.id
       GROUP BY je.id ORDER BY je.entry_date DESC, je.id DESC LIMIT 120`
    ).all<any>()
    const openId = c.req.query('entry')
    let detail = ''
    if (openId) {
      const lines = await db.prepare(
        `SELECT jl.*, ac.code, ac.name AS acct, a.animal_code FROM journal_lines jl
         JOIN accounts ac ON ac.id=jl.account_id LEFT JOIN animals a ON a.id=jl.animal_id
         WHERE jl.entry_id=? ORDER BY jl.id`
      ).bind(Number(openId)).all<any>()
      const e = entries.results?.find((x: any) => String(x.id) === String(openId))
      detail = card(`Entry ${esc(e?.entry_no || '')} — ${esc(e?.description || '')}`, `
        ${table(['Account', 'Animal', 'Memo', 'Debit', 'Credit'],
          (lines.results || []).map((l: any) => [
            `<span class="mono">${esc(l.code)}</span> ${esc(l.acct)}`,
            l.animal_code ? `<a class="link mono" href="/animals/${l.animal_id}">${esc(l.animal_code)}</a>` : '<span class="muted">—</span>',
            `<span class="muted">${esc(l.memo || '')}</span>`,
            `<span class="ta-r">${num(l.debit) ? money(l.debit) : ''}</span>`,
            `<span class="ta-r">${num(l.credit) ? money(l.credit) : ''}</span>`,
          ]), { align: [3, 4] })}
        ${e && e.status !== 'void' ? `<form method="post" action="/accounting/reverse" style="padding:0 16px 16px"
          onsubmit="return confirm('Post a reversing entry for this journal? The original stays in the audit trail.')">
          <input type="hidden" name="entry_id" value="${openId}">
          <div class="field" style="max-width:420px;margin-bottom:10px"><label for="reason">Reason for reversal</label>
            <input id="reason" name="reason" required placeholder="e.g. Duplicate posting"></div>
          <button class="btn btn-danger" type="submit">Reverse this entry</button>
        </form>` : ''}
      `, { cls: 'flush' })
    }

    content = `
    ${detail}
    ${card('General journal', table(['Entry', 'Date', 'Source', 'Description', 'Amount', 'Status', ''],
      (entries.results || []).map((e: any) => [
        `<a class="link mono" href="/accounting?tab=journal&entry=${e.id}">${esc(e.entry_no)}</a>`,
        `<span class="mono">${esc(e.entry_date)}</span>`,
        `<span class="pill">${esc(e.source_type)}</span>`,
        `<span class="muted">${esc(e.description || '')}</span>`,
        `<span class="ta-r">${money(e.total)}</span>`,
        e.status === 'void' ? `<span class="badge b-bad">void</span>` : `<span class="badge b-ok">posted</span>`,
        `<a class="btn btn-sm" href="/accounting?tab=journal&entry=${e.id}">View</a>`,
      ]), { empty: 'No journal entries.', align: [4] }), { cls: 'flush' })}`
  }

  if (tab === 'ledger') {
    const accts = await db.prepare(`SELECT id,code,name,type FROM accounts ORDER BY code`).all<any>()
    const sel = c.req.query('acc') || '1300'
    const from = c.req.query('from') || ''
    const to = c.req.query('to') || ''

    let sql = `SELECT jl.entry_date, je.entry_no, je.description, jl.debit, jl.credit, jl.memo,
                 jl.animal_id, a.animal_code, ac.code, ac.name AS acct
               FROM journal_lines jl JOIN accounts ac ON ac.id=jl.account_id
               JOIN journal_entries je ON je.id=jl.entry_id
               LEFT JOIN animals a ON a.id=jl.animal_id
               WHERE ac.code=? AND je.status!='void'`
    const binds: any[] = [sel]
    if (from) { sql += ` AND jl.entry_date>=?`; binds.push(from) }
    if (to) { sql += ` AND jl.entry_date<=?`; binds.push(to) }
    sql += ` ORDER BY jl.entry_date, jl.id LIMIT 400`
    const lines = await db.prepare(sql).bind(...binds).all<any>()

    let run = 0
    const rows = (lines.results || []).map((l: any) => {
      run = r2(run + num(l.debit) - num(l.credit))
      return [
        `<span class="mono">${esc(l.entry_date)}</span>`,
        `<span class="mono muted">${esc(l.entry_no)}</span>`,
        `<span class="muted">${esc(l.description || '')}</span>`,
        l.animal_code ? `<a class="link mono" href="/animals/${l.animal_id}">${esc(l.animal_code)}</a>` : '<span class="muted">—</span>',
        `<span class="ta-r">${num(l.debit) ? money(l.debit) : ''}</span>`,
        `<span class="ta-r">${num(l.credit) ? money(l.credit) : ''}</span>`,
        `<span class="ta-r">${money(run)}</span>`,
      ]
    })

    content = `
    <form class="filter-bar" method="get" action="/accounting">
      <input type="hidden" name="tab" value="ledger">
      <div class="field" style="min-width:240px"><label for="acc">Account</label>
        <select id="acc" name="acc">${(accts.results || []).map((a: any) => `<option value="${esc(a.code)}"${sel === a.code ? ' selected' : ''}>${esc(a.code)} · ${esc(a.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="from">From</label><input id="from" type="date" name="from" value="${esc(from)}"></div>
      <div class="field"><label for="to">To</label><input id="to" type="date" name="to" value="${esc(to)}"></div>
      <button class="btn btn-primary" type="submit">View ledger</button>
    </form>
    ${card('General ledger', table(['Date', 'Entry', 'Description', 'Animal', 'Debit', 'Credit', 'Balance'], rows,
      { empty: 'No postings for this account.', align: [4, 5, 6] }) +
      `<tfoot><tr><td colspan="6">Closing balance</td><td class="ta-r">${money(run)}</td></tr></tfoot>`,
      { cls: 'flush' })}`
  }

  if (tab === 'assets') {
    const assets = await db.prepare(`SELECT * FROM fixed_assets ORDER BY code`).all<any>()
    const runs = await db.prepare(`SELECT * FROM depreciation_runs ORDER BY period_month DESC LIMIT 24`).all<any>()

    content = `
    ${card('Add a fixed asset', `<form method="post" action="/accounting/asset">
      ${fields(`
        ${input({ name: 'code', label: 'Asset code', required: true, placeholder: 'FA-004' })}
        ${input({ name: 'name', label: 'Asset name', required: true })}
        ${select({ name: 'category', label: 'Category', options: [
          { value: 'equipment', label: 'Equipment' }, { value: 'buildings', label: 'Buildings' },
          { value: 'vehicles', label: 'Vehicles' }, { value: 'other', label: 'Other' },
        ] })}
        ${dateInput('purchase_date', 'Purchase date', today())}
        ${moneyInput('cost', 'Cost (EGP)', undefined, true)}
        ${moneyInput('salvage_value', 'Salvage value (EGP)')}
        ${input({ name: 'useful_life_years', label: 'Useful life (years)', type: 'number', value: '10', required: true })}
      `)}
      ${actions('Add asset')}
    </form>`)}

    ${card('Fixed asset register', table(['Code', 'Asset', 'Category', 'Purchased', 'Cost', 'Accum. dep.', 'Net book value'],
      (assets.results || []).map((a: any) => [
        `<span class="mono">${esc(a.code)}</span>`, esc(a.name), `<span class="pill">${esc(a.category)}</span>`,
        `<span class="mono muted">${esc(a.purchase_date)}</span>`,
        `<span class="ta-r">${money(a.cost)}</span>`,
        `<span class="ta-r">${money(a.accumulated_depreciation)}</span>`,
        `<span class="ta-r">${money(r2(num(a.cost) - num(a.accumulated_depreciation)))}</span>`,
      ]), { empty: 'No fixed assets registered.', align: [4, 5, 6] }), { cls: 'flush' })}

    ${card('Depreciation runs', table(['Period', 'Amount', 'Entry'],
      (runs.results || []).map((r: any) => [
        `<span class="mono">${esc(r.period_month)}</span>`,
        `<span class="ta-r">${money(r.amount)}</span>`,
        `<span class="mono muted">#${esc(r.entry_id)}</span>`,
      ]), { empty: 'No depreciation posted yet.', align: [1] }), { cls: 'flush' })}`
  }

  return c.html(layout({
    title: 'Accounting', active: '/accounting',
    subtitle: 'Double-entry ledger, trial balance, financial statements and the fixed asset register',
    body: `${flashBox(c)}${tabsHtml}${content}`,
  }))
})

app.post('/depreciation', async (c) => {
  const b = await body(c)
  try {
    const res = await runDepreciation(c.env.DB, b.month)
    return c.redirect(`/accounting?tab=assets&ok=${encodeURIComponent(`Depreciation posted: ${money(res.amount)} for ${b.month}.`)}`)
  } catch (e: any) {
    return c.redirect(`/accounting?err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/reverse', async (c) => {
  const b = await body(c)
  try {
    await reverseEntry(c.env.DB, Number(b.entry_id), b.reason || 'Reversal')
    return c.redirect(`/accounting?tab=journal&ok=${encodeURIComponent('Reversing entry posted. The original remains in the audit trail.')}`)
  } catch (e: any) {
    return c.redirect(`/accounting?tab=journal&err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/asset', async (c) => {
  const b = await body(c)
  try {
    await c.env.DB.prepare(
      `INSERT INTO fixed_assets (code,name,category,purchase_date,cost,salvage_value,useful_life_years) VALUES (?,?,?,?,?,?,?)`
    ).bind(b.code, b.name, b.category, b.purchase_date, n(b.cost), n(b.salvage_value), n(b.useful_life_years, 10)).run()
    return c.redirect(`/accounting?tab=assets&ok=${encodeURIComponent('Fixed asset registered.')}`)
  } catch (e: any) {
    return c.redirect(`/accounting?tab=assets&err=${encodeURIComponent(e.message)}`)
  }
})

export default app
