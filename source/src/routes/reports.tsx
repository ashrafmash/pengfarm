import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, pct, LIVE_SQL, statusLabel } from '../lib/util'
import { flashBox, monthRange } from '../lib/ui'
import {
  animalRollup, batchRollup, arAging, apAging, incomeStatement,
  balanceSheet, cashFlow, opsKpis,
} from '../lib/reports'
import { A } from '../lib/coa'

const app = new Hono<Env>()

// ---------------- STATEMENT OF ACCOUNT ----------------
// A printable document, not a screen: the customer or supplier gets it, and it
// has to add up from an opening balance to a closing one, line by line, the way
// a paper statement does.
app.get('/statement', async (c) => {
  const db = c.env.DB
  const type = c.req.query('type') === 'supplier' ? 'supplier' : 'customer'
  const id = Number(c.req.query('id') || 0)
  const range = monthRange(c.req.query('month'))
  const from = c.req.query('from') || range.from
  const to = c.req.query('to') || range.to

  const parties = await db
    .prepare(`SELECT id, code, name FROM ${type === 'supplier' ? 'suppliers' : 'customers'} ORDER BY name`)
    .all<any>()
  const party = id
    ? await db
        .prepare(`SELECT * FROM ${type === 'supplier' ? 'suppliers' : 'customers'} WHERE id=?`)
        .bind(id)
        .first<any>()
    : null

  interface Line { date: string; doc: string; what: string; debit: number; credit: number }
  let opening = 0
  let lines: Line[] = []

  if (party) {
    const openingBalance = num(party.opening_balance)
    if (type === 'customer') {
      const inv = await db
        .prepare(`SELECT invoice_no AS doc, invoice_date AS date, net_revenue AS amount FROM sale_invoices WHERE customer_id=? AND status='posted'`)
        .bind(id)
        .all<any>()
      const paid = await db
        .prepare(
          `SELECT txn_no AS doc, txn_date AS date, amount FROM transactions
           WHERE counterparty_type='customer' AND counterparty_id=? AND direction='receipt'
             AND approval_status<>'reversed'`
        )
        .bind(id)
        .all<any>()
      const all: Line[] = [
        ...(inv.results || []).map((r: any) => ({ date: String(r.date), doc: String(r.doc), what: 'Sale invoice', debit: r2(num(r.amount)), credit: 0 })),
        ...(paid.results || []).map((r: any) => ({ date: String(r.date), doc: String(r.doc), what: 'Collection received', debit: 0, credit: r2(num(r.amount)) })),
      ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      opening = r2(openingBalance + all.filter((l) => l.date < from).reduce((s2, l) => s2 + l.debit - l.credit, 0))
      lines = all.filter((l) => l.date >= from && l.date <= to)
    } else {
      const inv = await db
        .prepare(`SELECT invoice_no AS doc, invoice_date AS date, total AS amount FROM purchase_invoices WHERE supplier_id=? AND status='posted'`)
        .bind(id)
        .all<any>()
      const paid = await db
        .prepare(
          `SELECT txn_no AS doc, txn_date AS date, amount FROM transactions
           WHERE counterparty_type='supplier' AND counterparty_id=? AND direction='payment'
             AND approval_status<>'reversed'`
        )
        .bind(id)
        .all<any>()
      const all: Line[] = [
        ...(inv.results || []).map((r: any) => ({ date: String(r.date), doc: String(r.doc), what: 'Purchase invoice', debit: 0, credit: r2(num(r.amount)) })),
        ...(paid.results || []).map((r: any) => ({ date: String(r.date), doc: String(r.doc), what: 'Payment made', debit: r2(num(r.amount)), credit: 0 })),
      ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      opening = r2(-openingBalance + all.filter((l) => l.date < from).reduce((s2, l) => s2 + l.credit - l.debit, 0))
      lines = all.filter((l) => l.date >= from && l.date <= to)
    }
  }

  let running = opening
  const rows = lines.map((l) => {
    running = r2(running + (type === 'customer' ? l.debit - l.credit : l.credit - l.debit))
    return [
      `<span class="mono">${esc(l.date)}</span>`,
      `<span class="mono">${esc(l.doc)}</span>`,
      esc(l.what),
      l.debit ? `<span class="ta-r">${money(l.debit)}</span>` : '<span class="ta-r muted">—</span>',
      l.credit ? `<span class="ta-r">${money(l.credit)}</span>` : '<span class="ta-r muted">—</span>',
      `<span class="ta-r">${money(running)}</span>`,
    ]
  })
  const closing = r2(running)

  const picker = `<form class="filter-bar" method="get" action="/reports/statement">
    <div class="field"><label for="type">Party</label>
      <select id="type" name="type">
        <option value="customer"${type === 'customer' ? ' selected' : ''}>Customer</option>
        <option value="supplier"${type === 'supplier' ? ' selected' : ''}>Supplier</option>
      </select></div>
    <div class="field"><label for="id">Account</label>
      <select id="id" name="id">${(parties.results || []).map((p: any) => `<option value="${p.id}"${Number(p.id) === id ? ' selected' : ''}>${esc(p.code)} · ${esc(p.name)}</option>`).join('')}</select></div>
    <div class="field"><label for="from">From</label><input id="from" type="date" name="from" value="${esc(from)}"></div>
    <div class="field"><label for="to">To</label><input id="to" type="date" name="to" value="${esc(to)}"></div>
    <button class="btn btn-primary" type="submit">Show</button>
  </form>`

  const body = party
    ? `${picker}
      <div class="card"><div class="card-body">
        <div class="split-totals"><span class="muted">Statement for</span><span><strong>${esc(party.name)}</strong> · ${esc(party.code)}</span></div>
        <div class="split-totals"><span class="muted">Period</span><span class="mono">${esc(from)} → ${esc(to)}</span></div>
        <div class="split-totals"><span class="muted">Opening balance</span><span>${money(opening)}</span></div>
      </div></div>
      ${card('Movements', table(['Date', 'Document', 'What', 'Debit', 'Credit', 'Balance'], rows, {
        empty: 'No movements in this period.',
        align: [3, 4, 5],
      }), { cls: 'flush' })}
      <div class="card"><div class="card-body">
        <div class="split-totals"><span class="muted">Opening balance</span><span>${money(opening)}</span></div>
        <div class="split-totals"><span><strong>Closing balance</strong></span><span><strong>${money(closing)}</strong></span></div>
        <p class="hint">${type === 'customer' ? 'What this customer owes the farm at the end of the period.' : 'What the farm owes this supplier at the end of the period.'} A cancelled invoice is not in these figures.</p>
        <div class="actions"><a class="btn" target="_blank" rel="noopener" href="/export/print?path=${encodeURIComponent(`/reports/statement?type=${type}&id=${id}&from=${from}&to=${to}`)}">Print / save as PDF</a></div>
      </div></div>`
    : `${picker}${card('Pick an account', '<p class="hint">Choose a customer or supplier above to print their statement of account.</p>')}`

  return c.html(layout({ title: 'Statement of account', active: '/reports', subtitle: 'What a customer or supplier owes, from one date to another', body }))
})

const TABS = [
  { key: 'animals', label: 'Animal profitability' },
  { key: 'batches', label: 'Batch profitability' },
  { key: 'monthly', label: 'Monthly sales' },
  { key: 'receivables', label: 'Receivables aging' },
  { key: 'payables', label: 'Payables aging' },
  { key: 'feed', label: 'Feed analysis' },
  { key: 'vet', label: 'Veterinary analysis' },
  { key: 'cycle', label: 'Fattening cycle' },
  { key: 'statement', label: 'Statement of account' },
]

app.get('/', async (c) => {
  const db = c.env.DB
  const tab = c.req.query('tab') || 'animals'
  const range = monthRange(c.req.query('month'))

  const tabsHtml = `<div class="tabs">${TABS.map((t) =>
    `<a class="tab${tab === t.key ? ' active' : ''}" href="/reports?tab=${t.key}&month=${range.label}">${esc(t.label)}</a>`
  ).join('')}</div>`

  let content = ''

  if (tab === 'animals') {
    const all = await animalRollup(db)
    const sold = all.filter((a) => a.status === 'sold')
    const live = all.filter((a) => a.status !== 'sold' && a.status !== 'dead')

    const best = [...sold].sort((a, b) => b.profit - a.profit).slice(0, 10)
    const worst = [...sold].sort((a, b) => a.profit - b.profit).slice(0, 10)

    const mk = (rows: any[]) => rows.map((a) => [
      `<a class="link mono" href="/animals/${a.id}">${esc(a.animal_code)}</a>`,
      `<span class="muted">${esc(a.batch_code)}</span>`,
      fmtNum(a.current_weight, 0) + ' kg',
      `<span class="ta-r">${fmtNum(a.adg, 2)}</span>`,
      `<span class="ta-r">${money(a.cost)}</span>`,
      `<span class="ta-r">${money(a.sale_revenue)}</span>`,
      `<span class="ta-r ${a.profit < 0 ? 'neg' : ''}">${money(a.profit)}</span>`,
      `<span class="ta-r">${a.sale_revenue > 0 ? pct(r2((a.profit / a.sale_revenue) * 100)) : '—'}</span>`,
    ])

    const totalProfit = r2(sold.reduce((s, a) => s + a.profit, 0))
    const totalCostSold = r2(sold.reduce((s, a) => s + a.cost, 0))
    const totalRevSold = r2(sold.reduce((s, a) => s + a.sale_revenue, 0))
    const winCount = sold.filter((a) => a.profit > 0).length

    content = `
    <div class="kpi-grid">
      ${kpi('Animals sold', fmtNum(sold.length, 0), { icon: '⊟' })}
      ${kpi('Realised profit', money(totalProfit), { tone: totalProfit >= 0 ? 'ok' : 'bad' })}
      ${kpi('Average profit / head', money(sold.length ? r2(totalProfit / sold.length) : 0), { tone: 'info' })}
      ${kpi('Profitable sales', sold.length ? pct(r2((winCount / sold.length) * 100)) : '—', { tone: winCount === sold.length ? 'ok' : 'warn', sub: `${winCount} of ${sold.length} head` })}
      ${kpi('Live animals', fmtNum(live.length, 0), { sub: 'Cost not yet expensed' })}
      ${kpi('Live herd at cost', money(r2(live.reduce((s, a) => s + a.cost, 0))), { tone: 'gold' })}
    </div>
    <div class="grid-2">
      ${card('Most profitable animals', table(['Animal', 'Batch', 'Wt', 'ADG', 'Cost', 'Revenue', 'Profit', 'Margin'], mk(best),
        { empty: 'No sales yet.', align: [2, 3, 4, 5, 6, 7] }), { cls: 'flush' })}
      ${card('Least profitable animals', table(['Animal', 'Batch', 'Wt', 'ADG', 'Cost', 'Revenue', 'Profit', 'Margin'], mk(worst),
        { empty: 'No sales yet.', align: [2, 3, 4, 5, 6, 7] }), { cls: 'flush' })}
    </div>
    <p class="hint">Profit per animal = net sale revenue − final accumulated cost. This is the true unit economics of fattening: it captures feed conversion, health outcomes and overhead drag on each head.</p>`
  }

  if (tab === 'batches') {
    const batches = await batchRollup(db)
    const rows = batches.map((b) => [
      `<span class="mono">${esc(b.code)}</span>`,
      `<span class="muted">${esc(b.start_date)}</span>`,
      fmtNum(b.head, 0),
      fmtNum(b.liveHead, 0),
      fmtNum(b.soldHead, 0),
      fmtNum(b.deadHead, 0),
      `<span class="${b.mortalityPct > 3 ? 'neg' : ''}">${pct(b.mortalityPct)}</span>`,
      `<span class="ta-r">${money(b.cost)}</span>`,
      `<span class="ta-r">${money(b.revenue)}</span>`,
      `<span class="ta-r ${b.profit < 0 ? 'neg' : ''}">${money(b.profit)}</span>`,
      `<span class="ta-r">${b.soldHead ? money(r2(b.profit / b.soldHead)) : '—'}</span>`,
    ])
    const totCost = r2(batches.reduce((s, b) => s + b.cost, 0))
    content = `
    <div class="kpi-grid">
      ${kpi('Open batches', fmtNum(batches.filter((b) => b.status === 'open').length, 0), { icon: '◈' })}
      ${kpi('Total batch cost', money(totCost), { tone: 'gold' })}
      ${kpi('Realised batch profit', money(r2(batches.reduce((s, b) => s + b.profit, 0))), { tone: 'ok' })}
    </div>
    ${card('Batch profitability', table(
      ['Batch', 'Started', 'Head', 'Live', 'Sold', 'Dead', 'Mortality', 'Cost', 'Revenue', 'Profit', 'Profit / head'],
      rows, { empty: 'No batches.', align: [2, 3, 4, 5, 6, 7, 8, 9, 10] }), { cls: 'flush' })}`
  }

  if (tab === 'monthly') {
    const rows = await db.prepare(
      `SELECT substr(si.invoice_date,1,7) AS ym, COUNT(DISTINCT si.id) AS invoices,
         COUNT(sl.id) AS head, COALESCE(SUM(sl.weight_kg),0) AS kg,
         COALESCE(SUM(si.net_revenue),0) AS revenue,
         COALESCE(SUM(sl.cost_released),0) AS cost,
         COALESCE(SUM(sl.profit),0) AS profit
       FROM sale_invoices si JOIN sale_invoice_lines sl ON sl.invoice_id=si.id
       WHERE si.status='posted' GROUP BY ym ORDER BY ym DESC`
    ).all<any>()
    const trs = (rows.results || []).map((r: any) => [
      `<span class="mono">${esc(r.ym)}</span>`,
      fmtNum(r.invoices, 0), fmtNum(r.head, 0),
      `<span class="ta-r">${fmtNum(r.kg, 0)} kg</span>`,
      `<span class="ta-r">${money(r2(r.kg > 0 ? r.revenue / r.kg : 0), 2)}</span>`,
      `<span class="ta-r">${money(r.revenue)}</span>`,
      `<span class="ta-r">${money(r.cost)}</span>`,
      `<span class="ta-r ${num(r.profit) < 0 ? 'neg' : ''}">${money(r.profit)}</span>`,
      `<span class="ta-r">${num(r.revenue) > 0 ? pct(r2((num(r.profit) / num(r.revenue)) * 100)) : '—'}</span>`,
    ])
    content = `${card('Monthly sales report', table(
      ['Month', 'Invoices', 'Head', 'Weight', 'EGP/kg', 'Revenue', 'Cost', 'Profit', 'Margin'],
      trs, { empty: 'No sales recorded.', align: [1, 2, 3, 4, 5, 6, 7, 8] }), { cls: 'flush' })}`
  }

  if (tab === 'receivables') {
    const rows = await arAging(db)
    const tot = r2(rows.reduce((s, r: any) => s + num(r.total), 0))
    const over60 = r2(rows.reduce((s, r: any) => s + num(r.d60), 0))
    content = `
    <div class="kpi-grid">
      ${kpi('Total receivables', money(tot), { icon: '₤', tone: tot > 0 ? 'warn' : 'ok' })}
      ${kpi('Over 60 days', money(over60), { tone: over60 > 0 ? 'bad' : 'ok', sub: 'Collection risk' })}
      ${kpi('Customers owing', fmtNum(rows.length, 0), {})}
    </div>
    ${card('Accounts receivable aging', table(['Customer', 'Current', '31–60 days', 'Over 60 days', 'Total'],
      rows.map((r: any) => [
        esc(r.name),
        `<span class="ta-r">${money(r.dcur)}</span>`,
        `<span class="ta-r">${money(r.d30)}</span>`,
        `<span class="ta-r ${num(r.d60) > 0 ? 'neg' : ''}">${money(r.d60)}</span>`,
        `<span class="ta-r">${money(r.total)}</span>`,
      ]), { empty: 'No outstanding receivables.', align: [1, 2, 3, 4] }), { cls: 'flush' })}`
  }

  if (tab === 'payables') {
    const rows = await apAging(db)
    const tot = r2(rows.reduce((s, r: any) => s + num(r.total), 0))
    content = `
    <div class="kpi-grid">
      ${kpi('Total payables', money(tot), { icon: '₤', tone: tot > 0 ? 'warn' : 'ok' })}
      ${kpi('Suppliers owed', fmtNum(rows.length, 0), {})}
    </div>
    ${card('Accounts payable aging', table(['Supplier', 'Current', '31–60 days', 'Over 60 days', 'Total'],
      rows.map((r: any) => [
        esc(r.name),
        `<span class="ta-r">${money(r.dcur)}</span>`,
        `<span class="ta-r">${money(r.d30)}</span>`,
        `<span class="ta-r ${num(r.d60) > 0 ? 'neg' : ''}">${money(r.d60)}</span>`,
        `<span class="ta-r">${money(r.total)}</span>`,
      ]), { empty: 'No outstanding payables.', align: [1, 2, 3, 4] }), { cls: 'flush' })}`
  }

  if (tab === 'feed') {
    const byItem = await db.prepare(
      `SELECT fi.name, fi.category,
         COALESCE(SUM(fc.qty),0) AS qty, COALESCE(SUM(fc.total_cost),0) AS cost, COUNT(*) AS runs
       FROM feed_consumptions fc JOIN feed_items fi ON fi.id=fc.feed_item_id
       WHERE fc.feed_date>=? AND fc.feed_date<=?
       GROUP BY fi.id ORDER BY cost DESC`
    ).bind(range.from, range.to).all<any>()

    const byBasis = await db.prepare(
      `SELECT basis, COUNT(*) AS n, COALESCE(SUM(total_cost),0) AS cost FROM feed_consumptions
       WHERE feed_date>=? AND feed_date<=? GROUP BY basis`
    ).bind(range.from, range.to).all<any>()

    const gainAgg = await db.prepare(
      `SELECT COALESCE(SUM(
        COALESCE((SELECT w.weight FROM weight_records w WHERE w.animal_id=a.id ORDER BY w.weigh_date DESC, w.id DESC LIMIT 1), a.initial_weight) - a.initial_weight
      ),0) AS gain FROM animals a WHERE a.status IN ${LIVE_SQL}`
    ).first<any>()

    const totQty = r2((byItem.results || []).reduce((s: number, r: any) => s + num(r.qty), 0))
    const totCost = r2((byItem.results || []).reduce((s: number, r: any) => s + num(r.cost), 0))
    const gain = num(gainAgg?.gain)
    const fcr = gain > 0 ? r2(totQty / gain) : 0

    content = `
    <form class="filter-bar" method="get" action="/reports">
      <input type="hidden" name="tab" value="feed">
      <div class="field"><label for="month">Month</label><input id="month" type="month" name="month" value="${esc(range.label)}"></div>
      <button class="btn btn-primary" type="submit">Apply</button>
    </form>
    <div class="kpi-grid">
      ${kpi('Feed consumed', fmtNum(totQty, 0) + ' kg', { icon: '❋' })}
      ${kpi('Feed cost', money(totCost), { tone: 'gold' })}
      ${kpi('Cost per kg gain', gain > 0 ? money(r2(totCost / gain)) : '—', { tone: 'info' })}
      ${kpi('Feed conversion', fcr ? fmtNum(fcr, 2) : '—', { tone: fcr && fcr <= 7 ? 'ok' : 'warn', sub: 'kg feed / kg gain' })}
    </div>
    <div class="grid-2">
      ${card('Consumption by feed material', table(['Feed', 'Category', 'Quantity', 'Cost', 'Share'],
        (byItem.results || []).map((r: any) => [
          esc(r.name), `<span class="pill">${esc(r.category)}</span>`,
          `<span class="ta-r">${fmtNum(r.qty, 0)} kg</span>`,
          `<span class="ta-r">${money(r.cost)}</span>`,
          `<span class="ta-r">${totCost > 0 ? pct(r2((num(r.cost) / totCost) * 100)) : '—'}</span>`,
        ]), { empty: 'No feeding this month.', align: [2, 3, 4] }), { cls: 'flush' })}
      ${card('Allocation bases used', table(['Basis', 'Runs', 'Cost'],
        (byBasis.results || []).map((r: any) => [
          `<span class="pill">${esc(r.basis)}</span>`, fmtNum(r.n, 0), `<span class="ta-r">${money(r.cost)}</span>`,
        ]), { empty: 'No feed allocations.', align: [1, 2] }), { cls: 'flush' })}
    </div>
    <p class="hint">FCR here is an operational guide, not a precise biological measure — group feeding allocations are apportioned by the basis you selected, so FCR is only as exact as the underlying allocations. Where individual intake is not recorded, the system reports what it knows rather than assuming consumption.</p>`
  }

  if (tab === 'vet') {
    const byDx = await db.prepare(
      `SELECT COALESCE(NULLIF(diagnosis,''),'Undiagnosed') AS dx, COUNT(*) AS cases,
         COALESCE(SUM(cost),0) AS cost, COALESCE(AVG(cost),0) AS avg_cost
       FROM treatments GROUP BY dx ORDER BY cases DESC`
    ).all<any>()
    const vaccinations = await db.prepare(
      `SELECT vaccine_name, COUNT(*) AS n, COALESCE(SUM(cost),0) AS cost,
         SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS done
       FROM vaccinations GROUP BY vaccine_name ORDER BY n DESC`
    ).all<any>()
    const costs = await db.prepare(
      `SELECT je.entry_date, SUM(jl.debit-jl.credit) AS amt FROM journal_lines jl
       JOIN accounts ac ON ac.id=jl.account_id JOIN journal_entries je ON je.id=jl.entry_id
       WHERE ac.code=? AND je.source_type='vet' AND je.status!='void'
       GROUP BY substr(je.entry_date,1,7) ORDER BY je.entry_date DESC LIMIT 12`
    ).bind(A.LIVESTOCK).all<any>()

    content = `
    <div class="grid-2">
      ${card('Disease frequency &amp; cost', table(['Diagnosis', 'Cases', 'Avg cost', 'Total cost'],
        (byDx.results || []).map((r: any) => [
          esc(r.dx), fmtNum(r.cases, 0), `<span class="ta-r">${money(r.avg_cost)}</span>`, `<span class="ta-r">${money(r.cost)}</span>`,
        ]), { empty: 'No treatments recorded.', align: [1, 2, 3] }), { cls: 'flush' })}
      ${card('Vaccination coverage', table(['Vaccine', 'Scheduled', 'Completed', 'Cost'],
        (vaccinations.results || []).map((r: any) => [
          esc(r.vaccine_name), fmtNum(r.n, 0), fmtNum(r.done, 0), `<span class="ta-r">${money(r.cost)}</span>`,
        ]), { empty: 'No vaccinations recorded.', align: [1, 2, 3] }), { cls: 'flush' })}
    </div>
    ${card('Monthly veterinary spend (capitalised per animal)', table(['Month', 'Amount'],
      (costs.results || []).map((r: any) => [
        `<span class="mono">${esc(r.entry_date)}</span>`, `<span class="ta-r">${money(r.amt)}</span>`,
      ]), { empty: 'No veterinary spend.', align: [1] }), { cls: 'flush' })}`
  }

  if (tab === 'cycle') {
    const cycles = await db.prepare(
      `SELECT b.code AS batch_code, a.animal_code, a.purchase_date, a.exit_date,
         a.initial_weight, sl.weight_kg AS sale_weight, sl.amount AS revenue, sl.cost_released AS cost, sl.profit,
         CAST(julianday(a.exit_date) - julianday(COALESCE(a.arrival_date,a.purchase_date)) AS INTEGER) AS cycle_days
       FROM sale_invoice_lines sl JOIN animals a ON a.id=sl.animal_id
       LEFT JOIN batches b ON b.id=a.batch_id
       JOIN sale_invoices si ON si.id=sl.invoice_id
       WHERE si.status='posted' ORDER BY a.exit_date DESC LIMIT 100`
    ).all<any>()

    const rows = cycles.results || []
    const avgDays = rows.length ? Math.round(rows.reduce((s: number, r: any) => s + num(r.cycle_days), 0) / rows.length) : 0
    const avgGain = rows.length ? r2(rows.reduce((s: number, r: any) => s + (num(r.sale_weight) - num(r.initial_weight)), 0) / rows.length) : 0

    content = `
    <div class="kpi-grid">
      ${kpi('Average cycle length', fmtNum(avgDays, 0) + ' days', { icon: '↗', sub: 'Arrival to sale' })}
      ${kpi('Average weight gained', fmtNum(avgGain, 0) + ' kg', { tone: 'ok' })}
      ${kpi('Cycles analysed', fmtNum(rows.length, 0), {})}
      ${kpi('Avg profit per head', money(rows.length ? r2(rows.reduce((s: number, r: any) => s + num(r.profit), 0) / rows.length) : 0), { tone: 'gold' })}
    </div>
    ${card('Fattening cycle detail', table(
      ['Batch', 'Animal', 'Purchased', 'Sold', 'Cycle', 'In wt', 'Sale wt', 'Gain', 'Revenue', 'Cost', 'Profit'],
      rows.map((r: any) => [
        `<span class="muted mono">${esc(r.batch_code || '—')}</span>`,
        `<span class="mono">${esc(r.animal_code)}</span>`,
        `<span class="mono muted">${esc(r.purchase_date)}</span>`,
        `<span class="mono muted">${esc(r.exit_date)}</span>`,
        `<span class="ta-r">${fmtNum(r.cycle_days, 0)}d</span>`,
        `<span class="ta-r">${fmtNum(r.initial_weight, 0)}</span>`,
        `<span class="ta-r">${fmtNum(r.sale_weight, 0)}</span>`,
        `<span class="ta-r">${fmtNum(r2(num(r.sale_weight) - num(r.initial_weight)), 0)}</span>`,
        `<span class="ta-r">${money(r.revenue)}</span>`,
        `<span class="ta-r">${money(r.cost)}</span>`,
        `<span class="ta-r ${num(r.profit) < 0 ? 'neg' : ''}">${money(r.profit)}</span>`,
      ]), { empty: 'No completed cycles yet.', align: [4, 5, 6, 7, 8, 9, 10] }), { cls: 'flush' })}`
  }

  return c.html(layout({
    title: 'Reports', active: '/reports',
    subtitle: 'Operational and financial reporting · every figure drawn from posted transactions',
    body: `${flashBox(c)}${tabsHtml}${content}`,
  }))
})

export default app
