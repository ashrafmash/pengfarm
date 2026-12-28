import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, LIVE_SQL, pct } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox, monthRange } from '../lib/ui'
import { A } from '../lib/coa'
import { attachmentPanel, listAttachments } from '../lib/attachments'
import { animalCost } from '../lib/posting'
import { recordSale } from '../lib/services'
import { cancelSaleInvoice } from '../lib/cancel'
import { arAging } from '../lib/reports'

const app = new Hono<Env>()

app.get('/', async (c) => {
  const db = c.env.DB
  const range = monthRange(c.req.query('month'))

  // Every invoice, cancelled ones included: a cancelled sale that vanishes from
  // the register is worse than the mistake it corrected, because the number in
  // the paper book then has no match in the program.
  const invoices = await db.prepare(
    `SELECT si.*, cu.name AS customer_name,
       (SELECT COUNT(*) FROM sale_invoice_lines l WHERE l.invoice_id=si.id) AS head
     FROM sale_invoices si LEFT JOIN customers cu ON cu.id=si.customer_id
     ORDER BY si.invoice_date DESC, si.id DESC LIMIT 80`
  ).all<any>()

  const totals = await db.prepare(
    `SELECT COALESCE(SUM(net_revenue),0) AS rev, COALESCE(SUM(received_amount),0) AS rec,
       COALESCE(SUM(gross_weight),0) AS wt FROM sale_invoices WHERE status='posted'`
  ).first<any>()

  const monthTotals = await db.prepare(
    `SELECT COALESCE(SUM(net_revenue),0) AS rev, COALESCE(SUM(gross_weight),0) AS wt, COUNT(*) AS n
     FROM sale_invoices WHERE status='posted' AND invoice_date>=? AND invoice_date<=?`
  ).bind(range.from, range.to).first<any>()

  const profitAgg = await db.prepare(
    `SELECT COALESCE(SUM(sl.profit),0) AS profit, COALESCE(SUM(sl.cost_released),0) AS cost, COALESCE(SUM(sl.amount),0) AS rev
     FROM sale_invoice_lines sl JOIN sale_invoices si ON si.id=sl.invoice_id WHERE si.status='posted'`
  ).first<any>()

  const aging = await arAging(db)
  const customers = await db.prepare(`SELECT id,code,name FROM customers WHERE is_active=1 ORDER BY name`).all<any>()
  const live = await db.prepare(
    `SELECT a.id, a.animal_code, a.initial_weight,
       COALESCE((SELECT w.weight FROM weight_records w WHERE w.animal_id=a.id ORDER BY w.weigh_date DESC, w.id DESC LIMIT 1), a.initial_weight) AS cw,
       COALESCE((SELECT SUM(jl.debit-jl.credit) FROM journal_lines jl JOIN accounts ac ON ac.id=jl.account_id
        WHERE ac.code='${A.LIVESTOCK}' AND jl.animal_id=a.id
        AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')),0) AS cost
     FROM animals a WHERE a.status IN ${LIVE_SQL} ORDER BY a.animal_code`
  ).all<any>()

  const invRows = (invoices.results || []).map((i: any) => [
    `<span class="mono${i.status === 'cancelled' ? ' muted' : ''}">${esc(i.invoice_no)}</span>${i.status === 'cancelled' ? ' <span class="badge b-muted">Cancelled</span>' : ''}`,
    `<span class="mono">${esc(i.invoice_date)}</span>`,
    esc(i.customer_name || '—'),
    `<span class="ta-r">${fmtNum(i.head, 0)} head</span>`,
    `<span class="ta-r">${fmtNum(i.gross_weight, 0)} kg</span>`,
    `<span class="ta-r">${money(i.price_per_kg, 2)}</span>`,
    `<span class="ta-r">${money(i.gross_amount)}</span>`,
    `<span class="ta-r muted">${money(num(i.discount) + num(i.commission) + num(i.transport) + num(i.other_expenses))}</span>`,
    `<span class="ta-r">${money(i.net_revenue)}</span>`,
    `<span class="ta-r">${money(i.received_amount)}</span>`,
    `<span class="ta-r ${num(i.net_revenue) - num(i.received_amount) > 0.5 && i.status === 'posted' ? 'neg' : ''}">${i.status === 'cancelled' ? '—' : money(r2(num(i.net_revenue) - num(i.received_amount)))}</span>`,
    `<a class="btn btn-sm" href="/sales/${i.id}">Open</a>`,
  ])

  const arRows = aging.map((a: any) => [
    esc(a.name),
    `<span class="ta-r">${money(a.dcur)}</span>`,
    `<span class="ta-r">${money(a.d30)}</span>`,
    `<span class="ta-r">${money(a.d60)}</span>`,
    `<span class="ta-r neg">${money(a.total)}</span>`,
  ])

  const rev = num(totals?.rev)
  const profit = num(profitAgg?.profit)
  const margin = rev > 0 ? r2((profit / rev) * 100) : 0

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Total sales revenue', money(rev), { icon: '⊟', tone: 'ok', sub: 'Net of selling expenses' })}
    ${kpi('Realised profit', money(profit), { tone: profit >= 0 ? 'ok' : 'bad', sub: `Cost released ${money(num(profitAgg?.cost))}` })}
    ${kpi('Gross margin', pct(margin), { tone: margin >= 20 ? 'ok' : margin >= 10 ? 'warn' : 'bad', sub: 'Profit ÷ net revenue' })}
    ${kpi(`Sold ${range.label}`, money(num(monthTotals?.rev)), { tone: 'info', sub: `${fmtNum(num(monthTotals?.n), 0)} invoices · ${fmtNum(num(monthTotals?.wt), 0)} kg` })}
    ${kpi('Accounts receivable', money(r2(rev - num(totals?.rec))), { tone: r2(rev - num(totals?.rec)) > 0 ? 'warn' : 'ok', sub: 'Awaiting collection' })}
    ${kpi('Average price / kg', fmtNum(num(totals?.wt) > 0 ? r2(rev / num(totals?.wt)) : 0, 2), { sub: 'Weighted across all sales' })}
  </div>

  <div class="grid-23">
    ${card('Record a sale', `<form method="post" action="/sales/new">
      ${fields(`
        ${dateInput('invoice_date', 'Sale date', today())}
        ${select({ name: 'customer_id', label: 'Buyer', required: true, options: [
          { value: '', label: '— select —' },
          ...(customers.results || []).map((s: any) => ({ value: s.id, label: `${s.code} · ${s.name}` })),
        ] })}
        ${moneyInput('price_per_kg', 'Price per kg (EGP)', undefined, true)}
        ${moneyInput('discount', 'Discount (EGP)')}
        ${moneyInput('commission', 'Commission (EGP)')}
        ${moneyInput('transport', 'Transport to buyer (EGP)')}
        ${moneyInput('other_expenses', 'Other selling expenses (EGP)')}
        ${moneyInput('received', 'Amount received (EGP)', undefined)}
        ${select({ name: 'cash_account', label: 'Received into', options: [
          { value: A.CASH, label: 'Cash on hand' }, { value: A.BANK, label: 'Bank account' },
        ] })}
      `)}
      <div class="section-title">Select animals (sale weight defaults to latest weighing)</div>
      <div class="tbl-wrap" style="max-height:360px;overflow-y:auto">
      <table><thead><tr><th></th><th>Animal</th><th>Current wt</th><th>Book cost</th><th>Sale weight (kg)</th></tr></thead><tbody>
      ${(live.results || []).map((a: any) => `<tr>
        <td><input type="checkbox" name="animal_ids" value="${a.id}" style="width:auto"></td>
        <td class="mono">${esc(a.animal_code)}</td>
        <td class="ta-r muted">${fmtNum(a.cw, 0)}</td>
        <td class="ta-r muted">${money(a.cost, 0)}</td>
        <td><input name="w_${a.id}" type="number" step="0.1" value="${fmtNum(a.cw, 1)}" style="padding:4px 7px"></td>
      </tr>`).join('')}
      </tbody></table></div>
      ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
      <div class="form-actions"><button class="btn btn-primary" type="submit">Post sale</button>
        <a class="btn" href="/sales">Cancel</a></div>
    </form>`, { cls: 'flush' })}

    <div>
      ${card('Accounts receivable aging', table(['Customer', 'Current', '31–60d', '60d+', 'Total'], arRows,
        { empty: 'Nothing outstanding — all collected.', align: [1, 2, 3, 4] }), { cls: 'flush' })}
      ${card('Customer collection', `<form method="post" action="/sales/collect">
        ${fields(`
          ${select({ name: 'customer_id', label: 'Customer', required: true, options: [
            { value: '', label: '— select —' },
            ...(customers.results || []).map((s: any) => ({ value: s.id, label: s.name })),
          ] })}
          ${dateInput('date', 'Date', today())}
          ${moneyInput('amount', 'Amount collected (EGP)', undefined, true)}
          ${select({ name: 'cash_account', label: 'Received into', options: [
            { value: A.CASH, label: 'Cash on hand' }, { value: A.BANK, label: 'Bank account' },
          ] })}
        `)}
        ${actions('Record collection')}
      </form>`)}
    </div>
  </div>

  ${card('Sales register', table(
    ['Invoice', 'Date', 'Buyer', 'Head', 'Weight', 'EGP/kg', 'Gross', 'Deductions', 'Net revenue', 'Received', 'Balance', ''],
    invRows, { empty: 'No sales recorded yet.', align: [3, 4, 5, 6, 7, 8, 9, 10] }
  ), { cls: 'flush' })}

  <p class="hint">Net sale revenue = gross amount − discount − commission − transport − other selling expenses. Realised profit = net revenue − the animal's final accumulated cost. After a sale the animal's full history is preserved and no further costs are allocated to it.</p>
  `
  return c.html(layout({
    title: 'Sales Management', active: '/sales',
    subtitle: 'Individual and batch sales, profitability and receivables',
    body,
  }))
})

app.post('/new', async (c) => {
  const db = c.env.DB
  const fd = await c.req.formData()
  try {
    const ids = fd.getAll('animal_ids').map((v) => Number(v)).filter(Boolean)
    if (!ids.length) throw new Error('Select at least one animal to sell')
    const price = n(fd.get('price_per_kg'))
    if (!(price > 0)) throw new Error('Price per kg is required')

    const weights = new Map<number, number>()
    for (const id of ids) {
      const w = n(fd.get(`w_${id}`))
      if (w > 0) weights.set(id, w)
    }

    const res = await recordSale(db, {
      date: String(fd.get('invoice_date') || today()),
      customerId: fd.get('customer_id') ? Number(fd.get('customer_id')) : null,
      animalIds: ids,
      pricePerKg: price,
      weights,
      discount: n(fd.get('discount')),
      commission: n(fd.get('commission')),
      transport: n(fd.get('transport')),
      otherExpenses: n(fd.get('other_expenses')),
      received: n(fd.get('received')),
      cashCode: String(fd.get('cash_account') || A.CASH),
    })
    return c.redirect(`/sales?ok=${encodeURIComponent(`Sale posted. Revenue ${money(res.revenue)}, cost released ${money(res.cost)}.`)}`)
  } catch (e: any) {
    return c.redirect(`/sales?err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/collect', async (c) => {
  const b = await body(c)
  try {
    const { recordCashTxn } = await import('../lib/services')
    if (!b.customer_id) throw new Error('Select a customer')
    await recordCashTxn(c.env.DB, {
      date: b.date || today(), direction: 'receipt',
      accountCode: b.cash_account || A.CASH, amount: n(b.amount),
      category: 'customer_collection', counterpartyType: 'customer',
      counterpartyId: Number(b.customer_id), description: 'Customer collection',
    })
    return c.redirect(`/sales?ok=${encodeURIComponent('Collection recorded against receivables.')}`)
  } catch (e: any) {
    return c.redirect(`/sales?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------- CANCEL A POSTED SALE ----------------
// Registered before the '/:id' GET so the more specific path always wins.
app.post('/:id/cancel', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const user = (c.get('user') as any)?.name || 'system'
  const b = await body(c)
  const reason = String(b.reason || '').trim()
  try {
    if (!reason) throw new Error('Write why this invoice is being cancelled — it goes into the audit trail.')
    const res = await cancelSaleInvoice(db, id, reason, user)
    const back = res.animalsRestored.map((a) => `${a.code} → ${a.status}`).join(', ')
    return c.redirect(
      `/sales/${id}?ok=${encodeURIComponent(
        `Invoice ${res.invoiceNo} cancelled. Revenue reversed ${money(res.amount)}` +
          (res.reversalEntryNo ? `, entry ${res.reversalEntryNo} voided` : '') +
          (back ? `. Back in the herd: ${back}` : '')
      )}`
    )
  } catch (e: any) {
    return c.redirect(`/sales/${id}?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------- INVOICE DETAIL ----------------
app.get('/:id', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const inv = await db.prepare(
    `SELECT si.*, cu.name AS customer_name, cu.code AS customer_code FROM sale_invoices si
     LEFT JOIN customers cu ON cu.id=si.customer_id WHERE si.id=?`
  ).bind(id).first<any>()
  if (!inv) return c.notFound()

  const lines = await db.prepare(
    `SELECT sl.*, a.animal_code, a.initial_weight, a.purchase_date, a.exit_date,
       (SELECT SUM(w.weight) FROM weight_records w WHERE w.animal_id=a.id) AS sum_w
     FROM sale_invoice_lines sl JOIN animals a ON a.id=sl.animal_id WHERE sl.invoice_id=?`
  ).bind(id).all<any>()

  const row = (label: string, val: string) => `<div class="split-totals"><span class="muted">${esc(label)}</span><span>${val}</span></div>`
  const attachments = await listAttachments(db, 'sale_invoice', id)

  const cancelled = inv.status === 'cancelled'
  const reversal = cancelled && inv.reversal_entry_id
    ? await db.prepare(`SELECT entry_no, void_reason, voided_at, voided_by FROM journal_entries WHERE id=?`).bind(inv.reversal_entry_id).first<any>()
    : null

  const body = `
  ${flashBox(c)}
  ${cancelled ? card('This invoice is cancelled', `
    <p class="hint" style="margin:0 0 10px">Nothing on this invoice is in the books any more: its journal entry is voided and the animals are back in the herd at their old status, with their cost intact. The document stays here, with its number, so the register and the paper book still match.</p>
    <div class="split-totals"><span class="muted">Reason</span><span>${esc(inv.cancel_reason || '—')}</span></div>
    <div class="split-totals"><span class="muted">Cancelled</span><span>${esc(String(inv.cancelled_at || '').slice(0, 16).replace('T', ' '))}${inv.cancelled_by ? ' · ' + esc(inv.cancelled_by) : ''}</span></div>
    ${reversal ? `<div class="split-totals"><span class="muted">Reversed entry</span><span class="mono">${esc(reversal.entry_no)} · voided ${esc(String(reversal.voided_at || '').slice(0, 10))}</span></div>` : ''}
  `) : ''}
  <div class="grid-23">
    ${card('Animals sold', table(['Animal', 'Purchase date', 'Sold', 'Sale weight', 'Book cost', 'Net revenue', 'Profit'],
      (lines.results || []).map((l: any) => [
        `<a class="link mono" href="/animals/${l.animal_id}">${esc(l.animal_code)}</a>`,
        `<span class="mono muted">${esc(l.purchase_date)}</span>`,
        `<span class="mono muted">${esc(l.exit_date)}</span>`,
        `<span class="ta-r">${fmtNum(l.weight_kg, 1)} kg</span>`,
        `<span class="ta-r">${money(l.cost_released)}</span>`,
        `<span class="ta-r">${money(l.amount)}</span>`,
        `<span class="ta-r ${num(l.profit) < 0 ? 'neg' : ''}">${money(l.profit)}</span>`,
      ]), { empty: 'No lines.', align: [3, 4, 5, 6] }), { cls: 'flush' })}

    ${card('Invoice summary', `
      <dl class="dl" style="margin-bottom:14px">
        <dt>Invoice</dt><dd class="mono">${esc(inv.invoice_no)}</dd>
        <dt>Date</dt><dd>${esc(inv.invoice_date)}</dd>
        <dt>Buyer</dt><dd>${esc(inv.customer_name || '—')}</dd>
      </dl>
      ${row('Gross weight', fmtNum(inv.gross_weight, 1) + ' kg')}
      ${row('Price per kg', money(inv.price_per_kg))}
      ${row('Gross amount', money(inv.gross_amount))}
      ${row('Less: discount', '−' + money_num(inv.discount))}
      ${row('Less: commission', '−' + money_num(inv.commission))}
      ${row('Less: transport', '−' + money_num(inv.transport))}
      ${row('Less: other selling', '−' + money_num(inv.other_expenses))}
      ${row('<strong>Net sale revenue</strong>', '<strong>' + money(inv.net_revenue) + '</strong>')}
      ${row('Received', money(inv.received_amount))}
      ${row('Outstanding', `<span class="${num(inv.net_revenue) - num(inv.received_amount) > 0.5 ? 'neg' : ''}">${money(r2(num(inv.net_revenue) - num(inv.received_amount)))}</span>`)}
    `)}
  </div>
  ${!cancelled ? card('Cancel this invoice', `<form method="post" action="/sales/${id}/cancel"
      onsubmit="return confirm('Cancel this invoice? The journal entry is voided and the animals go back to the herd.')">
    ${fields(input({ name: 'reason', label: 'Why is it being cancelled?', required: true, placeholder: 'Wrong animal, wrong price, duplicate…' }))}
    <p class="hint" style="margin:0 0 12px">The animals go back to the herd with their cost intact, the entry is voided and stays in the journal with this reason, and the invoice keeps its number so the register still matches the paper book. Nothing is deleted.</p>
    ${actions('Cancel the invoice')}
  </form>`) : ''}
  ${attachmentPanel({ entityType: 'sale_invoice', entityId: id, rows: attachments, back: `/sales/${id}` })}
  <a class="btn" href="/sales">← All sales</a>
  `
  return c.html(layout({ title: `Sale ${inv.invoice_no}`, active: '/sales', body }))
})

function money_num(v: any): string {
  return fmtNum(num(v), 2)
}

export default app
