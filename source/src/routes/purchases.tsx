import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, statusBadge } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox } from '../lib/ui'
import { A } from '../lib/coa'
import { postEntry } from '../lib/posting'
import { nextSeq } from '../lib/util'
import { attachmentPanel, listAttachments } from '../lib/attachments'
import { cancelPurchaseInvoice } from '../lib/cancel'

const app = new Hono<Env>()

app.get('/', async (c) => {
  const db = c.env.DB
  const invoices = await db.prepare(
    `SELECT pi.*, s.name AS supplier_name FROM purchase_invoices pi
     LEFT JOIN suppliers s ON s.id=pi.supplier_id ORDER BY pi.invoice_date DESC, pi.id DESC LIMIT 80`
  ).all<any>()

  const totals = await db.prepare(
    `SELECT COALESCE(SUM(total),0) AS total, COALESCE(SUM(paid_amount),0) AS paid FROM purchase_invoices WHERE status='posted'`
  ).first<any>()
  const outstanding = r2(num(totals?.total) - num(totals?.paid))

  const apBySupplier = await db.prepare(
    `SELECT s.id, s.code, s.name, s.type,
       COALESCE(SUM(pi.total - pi.paid_amount),0) AS balance
     FROM suppliers s LEFT JOIN purchase_invoices pi ON pi.supplier_id=s.id AND pi.status='posted'
     GROUP BY s.id ORDER BY balance DESC`
  ).all<any>()

  const suppliers = await db.prepare(`SELECT id,code,name,type FROM suppliers WHERE is_active=1 ORDER BY name`).all<any>()
  const feedItems = await db.prepare(`SELECT id,name,unit FROM feed_items WHERE is_active=1 ORDER BY name`).all<any>()
  const medItems = await db.prepare(`SELECT id,name,unit FROM medicines WHERE is_active=1 ORDER BY name`).all<any>()

  const invRows = (invoices.results || []).map((i: any) => [
    `<span class="mono${i.status === 'cancelled' ? ' muted' : ''}">${esc(i.invoice_no)}</span>`,
    `<span class="mono">${esc(i.invoice_date)}</span>`,
    esc(i.supplier_name || '—'),
    `<span class="pill">${esc(i.category)}</span>`,
    `<span class="ta-r">${money(i.subtotal)}</span>`,
    `<span class="ta-r">${money(num(i.transport) + num(i.commission) + num(i.other_costs))}</span>`,
    `<span class="ta-r">${money(i.total)}</span>`,
    `<span class="ta-r">${money(i.paid_amount)}</span>`,
    `<span class="ta-r ${num(i.total) - num(i.paid_amount) > 0.5 && i.status === 'posted' ? 'neg' : ''}">${i.status === 'cancelled' ? '—' : money(num(i.total) - num(i.paid_amount))}</span>`,
    i.status === 'cancelled'
      ? `<span class="badge b-muted">Cancelled</span>`
      : `<span class="badge b-${num(i.total) - num(i.paid_amount) < 0.5 ? 'ok' : 'warn'}">${num(i.total) - num(i.paid_amount) < 0.5 ? 'Paid' : 'Open'}</span>`,
    `<a class="btn btn-sm" href="/purchases/${i.id}">Open</a>`,
  ])

  const apRows = (apBySupplier.results || []).filter((s: any) => num(s.balance) > 0.5).map((s: any) => [
    `<span class="mono">${esc(s.code)}</span>`,
    esc(s.name),
    `<span class="pill">${esc(s.type)}</span>`,
    `<span class="ta-r neg">${money(s.balance)}</span>`,
  ])

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Total purchases', money(num(totals?.total)), { icon: '⊞', sub: 'All posted invoices' })}
    ${kpi('Paid', money(num(totals?.paid)), { tone: 'ok', sub: 'Settled to suppliers' })}
    ${kpi('Accounts payable', money(outstanding), { tone: outstanding > 0 ? 'warn' : 'ok', sub: 'Outstanding to suppliers' })}
    ${kpi('Suppliers', fmtNum((suppliers.results || []).length, 0), { sub: 'Active accounts' })}
  </div>

  <div class="grid-2">
    ${card('Record a purchase invoice', `<form method="post" action="/purchases/new">
      ${fields(`
        ${input({ name: 'invoice_no', label: 'Invoice number', required: true, placeholder: 'PI-0005' })}
        ${dateInput('invoice_date', 'Invoice date', today())}
        ${select({ name: 'supplier_id', label: 'Supplier', required: true, options: [
          { value: '', label: '— select —' },
          ...(suppliers.results || []).map((s: any) => ({ value: s.id, label: `${s.code} · ${s.name}` })),
        ] })}
        ${select({ name: 'category', label: 'Purchase type', options: [
          { value: 'feed', label: 'Feed' }, { value: 'medicine', label: 'Medicine / veterinary supplies' },
          { value: 'equipment', label: 'Equipment (capital)' }, { value: 'general', label: 'General / consumables' },
        ] })}
        ${select({ name: 'stock_item', label: 'Feed or medicine item (only for those types)', options: [
          { value: '', label: '— not a stock purchase —' },
          ...(feedItems.results || []).map((f: any) => ({ value: `feed:${f.id}`, label: `Feed · ${f.name}` })),
          ...(medItems.results || []).map((m: any) => ({ value: `med:${m.id}`, label: `Medicine · ${m.name}` })),
        ], hint: 'Choosing an item puts the quantity into that store, with its batch and expiry.' })}
        ${input({ name: 'stock_qty', label: 'Quantity into store', type: 'number', step: '0.1', min: '0' })}
        ${input({ name: 'batch_no', label: 'Batch / lot number' })}
        ${dateInput('expiry', 'Expiry date', '', false)}
        ${moneyInput('subtotal', 'Subtotal (EGP)', undefined, true)}
        ${moneyInput('transport', 'Transport (EGP)')}
        ${moneyInput('commission', 'Commission (EGP)')}
        ${moneyInput('other_costs', 'Other costs (EGP)')}
        ${moneyInput('paid_amount', 'Amount paid now (EGP)')}
        ${select({ name: 'cash_account', label: 'Paid from', options: [
          { value: A.CASH, label: 'Cash on hand' }, { value: A.BANK, label: 'Bank account' },
        ] })}
        ${dateInput('due_date', 'Payment due date', '', false)}
      `)}
      ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
      ${actions('Post purchase')}
    </form>`, { cls: '' })}

    ${card('Supplier balances (accounts payable)', table(
      ['Code', 'Supplier', 'Type', 'Balance'], apRows, { empty: 'No outstanding supplier balances.', align: [3] }
    ), { cls: 'flush' })}
  </div>

  ${card('Purchase invoices', table(
    ['Invoice', 'Date', 'Supplier', 'Type', 'Subtotal', 'Additions', 'Total', 'Paid', 'Balance', 'Status', ''],
    invRows, { empty: 'No purchase invoices yet.', align: [4, 5, 6, 7, 8] }
  ), { cls: 'flush' })}

  <p class="hint">Feeds and medicines purchased here are added to inventory automatically. Equipment purchases are booked to fixed assets, not to operating expenses — capital expenditure must never inflate operating cost.</p>
  `
  return c.html(layout({
    title: 'Purchases &amp; Suppliers', active: '/purchases',
    subtitle: 'Invoices, supplier accounts and accounts payable',
    body,
  }))
})

app.post('/new', async (c) => {
  const db = c.env.DB
  const b = await body(c)
  try {
    const subtotal = n(b.subtotal)
    const transport = n(b.transport)
    const commission = n(b.commission)
    const other = n(b.other_costs)
    const total = r2(subtotal + transport + commission + other)
    if (!(total > 0)) throw new Error('Purchase total must be greater than zero')
    const paid = r2(Math.min(n(b.paid_amount), total))
    const supplierId = b.supplier_id ? Number(b.supplier_id) : null
    const cash = b.cash_account || A.CASH
    const cat = b.category || 'general'

    let drCode = A.OVERHEAD
    let desc = 'General purchase'
    if (cat === 'feed') { drCode = A.FEED_INV; desc = 'Feed purchase' }
    else if (cat === 'medicine') { drCode = A.MED_INV; desc = 'Medicine purchase' }
    else if (cat === 'equipment') { drCode = A.FA_EQ; desc = 'Equipment purchase (capital)' }

    const dueDate = b.due_date || null
    const inv = await db.prepare(
      `INSERT INTO purchase_invoices (invoice_no,invoice_date,supplier_id,category,subtotal,transport,commission,other_costs,total,paid_amount,payment_type,cash_account,due_date,status,notes)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'posted', ?)`
    ).bind(
      b.invoice_no, b.invoice_date || today(), supplierId, cat, subtotal, transport, commission, other, total, paid,
      paid >= total ? 'cash' : 'credit', cash, dueDate, b.notes || null
    ).run()

    const lines = [{ code: drCode, debit: total, supplierId, memo: desc }]
    if (paid > 0) lines.push({ code: cash, credit: paid, memo: 'Paid' } as any)
    if (r2(total - paid) > 0) lines.push({ code: A.AP, credit: r2(total - paid), supplierId, memo: 'On account' } as any)

    await postEntry(db, lines, {
      date: b.invoice_date || today(), description: `${desc} — ${b.invoice_no}`,
      sourceType: 'purchase', sourceId: Number(inv.meta.last_row_id),
    })

    // A feed or medicine purchase moves real stock. The old code added ONE unit
    // to whichever feed item happened to be first, at the whole invoice value —
    // which quietly corrupted both the quantity and the average cost. Now the
    // item and the quantity are chosen on the form, and the batch and expiry go
    // on the movement so the expiry report can see them.
    if ((cat === 'feed' || cat === 'medicine') && b.stock_item) {
      const [kind, rawId] = String(b.stock_item).split(':')
      const itemId = Number(rawId)
      const qty = n(b.stock_qty)
      if (itemId && qty > 0) {
        const unitCost = r2(subtotal / qty)
        const isFeed = kind === 'feed'
        const table = isFeed ? 'feed_items' : 'medicines'
        const moves = isFeed ? 'feed_moves' : 'medicine_moves'
        const fk = isFeed ? 'feed_item_id' : 'medicine_id'
        const item = await db.prepare(`SELECT id,avg_cost FROM ${table} WHERE id=?`).bind(itemId).first<any>()
        if (item) {
          const stock = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN move_type='in' THEN qty ELSE -qty END),0) AS q FROM ${moves} WHERE ${fk}=?`).bind(itemId).first<any>()
          const oldQty = r2(num(stock?.q))
          const newQty = r2(oldQty + qty)
          const newAvg = newQty > 0 ? r2((r2(oldQty * num(item.avg_cost)) + subtotal) / newQty) : 0
          await db.prepare(
            `INSERT INTO ${moves} (${fk},move_date,move_type,qty,unit_cost,total_cost,ref_type,ref_id,expiry_date,batch_no,notes)
             VALUES (?,?,'in',?,?,?,'purchase',?,?,?,?)`
          ).bind(itemId, b.invoice_date || today(), qty, unitCost, subtotal, Number(inv.meta.last_row_id),
                 b.expiry || null, b.batch_no || null, `Purchase invoice ${b.invoice_no}`).run()
          await db.prepare(`UPDATE ${table} SET avg_cost=? WHERE id=?`).bind(newAvg, itemId).run()
        }
      }
    }

    return c.redirect(`/purchases?ok=${encodeURIComponent('Purchase invoice posted.')}`)
  } catch (e: any) {
    return c.redirect(`/purchases?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------- ANIMAL PURCHASE ENTRY ----------------
app.get('/animals', async (c) => {
  const db = c.env.DB
  const batches = await db.prepare(`SELECT id,code FROM batches WHERE status='open' ORDER BY code`).all<any>()
  const barns = await db.prepare(`SELECT id,code,name FROM barns WHERE is_active=1`).all<any>()
  const suppliers = await db.prepare(`SELECT id,code,name FROM suppliers WHERE is_active=1`).all<any>()

  const form = `<form method="post" action="/purchases/animals">
    ${fields(`
      ${select({ name: 'supplier_id', label: 'Supplier', required: true, options: [
        { value: '', label: '— select —' },
        ...(suppliers.results || []).map((s: any) => ({ value: s.id, label: `${s.code} · ${s.name}` })),
      ] })}
      ${dateInput('purchase_date', 'Purchase date', today())}
      ${select({ name: 'batch_id', label: 'Batch', options: [{ value: '', label: '— none —' }, ...(batches.results || []).map((b: any) => ({ value: b.id, label: b.code }))] })}
      ${select({ name: 'barn_id', label: 'Barn', options: [{ value: '', label: '— none —' }, ...(barns.results || []).map((b: any) => ({ value: b.id, label: b.code }))] })}
      ${moneyInput('price_per_kg', 'Price per kg (EGP)', undefined, true)}
      ${moneyInput('paid_amount', 'Amount paid now (EGP)')}
      ${select({ name: 'cash_account', label: 'Paid from', options: [
        { value: A.CASH, label: 'Cash on hand' }, { value: A.BANK, label: 'Bank account' },
      ] })}
      ${input({ name: 'head_count', label: 'Number of animals', type: 'number', required: true, value: '1', min: '1' })}
      ${input({ name: 'avg_weight', label: 'Average weight (kg)', type: 'number', step: '0.1', required: true })}
      ${input({ name: 'breed', label: 'Breed', placeholder: 'Baladi' })}
      ${input({ name: 'transport_per_head', label: 'Transport per head (EGP)', type: 'number', step: '0.01', value: '0' })}
      ${input({ name: 'commission_per_head', label: 'Commission per head (EGP)', type: 'number', step: '0.01', value: '0' })}
    `)}
    ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
    ${actions('Register animals &amp; post purchase', '/purchases')}
  </form>`
  return c.html(layout({
    title: 'Animal purchase', active: '/purchases',
    subtitle: 'Creates individual animal records and capitalises the purchase cost per head',
    body: `${flashBox(c)}${card('', form)}
    <p class="hint">Each animal gets its own permanent ID, initial weigh-in and cost ledger. Individual weights can be adjusted per animal afterwards.</p>`,
  }))
})

app.post('/animals', async (c) => {
  const db = c.env.DB
  const b = await body(c)
  try {
    const head = Math.max(1, Math.floor(n(b.head_count, 1)))
    const priceKg = n(b.price_per_kg)
    const avgW = n(b.avg_weight)
    if (!(priceKg > 0) || !(avgW > 0)) throw new Error('Price per kg and average weight are required')

    const { createAnimal, capitaliseAnimals } = await import('../lib/services')
    const ids: number[] = []
    for (let i = 0; i < head; i++) {
      const id = await createAnimal(db, {
        ear_tag: `AUTO-${Date.now().toString().slice(-6)}-${i + 1}`,
        breed: b.breed || 'Baladi',
        supplier_id: b.supplier_id ? Number(b.supplier_id) : null,
        purchase_date: b.purchase_date || today(),
        arrival_date: b.purchase_date || today(),
        batch_id: b.batch_id ? Number(b.batch_id) : null,
        barn_id: b.barn_id ? Number(b.barn_id) : null,
        initial_weight: avgW,
        purchase_price_per_kg: priceKg,
        transport_cost: n(b.transport_per_head),
        other_acq_cost: n(b.commission_per_head),
        target_weight: 450,
      })
      ids.push(id)
    }

    const per = r2(avgW * priceKg + n(b.transport_per_head) + n(b.commission_per_head))
    const total = r2(per * head)
    const invNo = await nextSeq(db, 'pinv', 'PI-', 4)
    const inv = await db.prepare(
      `INSERT INTO purchase_invoices (invoice_no,invoice_date,supplier_id,category,subtotal,transport,commission,other_costs,total,paid_amount,payment_type,cash_account,status,notes)
       VALUES (?,?,?,'animals',?,?,?,0,?,?,?,?, 'posted', ?)`
    ).bind(
      invNo, b.purchase_date || today(), b.supplier_id ? Number(b.supplier_id) : null,
      r2(avgW * priceKg * head), r2(n(b.transport_per_head) * head), r2(n(b.commission_per_head) * head),
      total, n(b.paid_amount), n(b.paid_amount) >= total ? 'cash' : 'credit', b.cash_account || A.CASH,
      `${head} head — ${b.breed || 'Baladi'}`
    ).run()

    await capitaliseAnimals(db, ids, {
      date: b.purchase_date || today(), totalAmount: total, paid: n(b.paid_amount),
      cashCode: b.cash_account || A.CASH, supplierId: b.supplier_id ? Number(b.supplier_id) : null,
      batchId: b.batch_id ? Number(b.batch_id) : null,
      description: `Animal purchase — ${head} head`, sourceType: 'purchase',
      sourceId: Number(inv.meta.last_row_id),
    })

    return c.redirect(`/purchases/animals?ok=${encodeURIComponent(`${head} animals registered and purchase capitalised.`)}`)
  } catch (e: any) {
    return c.redirect(`/purchases/animals?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------- CANCEL A POSTED PURCHASE ----------------
app.post('/:id/cancel', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const user = (c.get('user') as any)?.name || 'system'
  const b = await body(c)
  const reason = String(b.reason || '').trim()
  try {
    if (!reason) throw new Error('Write why this invoice is being cancelled — it goes into the audit trail.')
    const res = await cancelPurchaseInvoice(db, id, reason, user)
    const stock = res.stockReversed.map((s2) => `${s2.item} (${s2.qty})`).join(', ')
    return c.redirect(
      `/purchases/${id}?ok=${encodeURIComponent(
        `Invoice ${res.invoiceNo} cancelled. ${money(res.amount)} reversed` +
          (res.reversalEntryNo ? `, entry ${res.reversalEntryNo} voided` : '') +
          (res.animalsRemoved.length ? `. Out of the herd: ${res.animalsRemoved.map((a) => a.code).join(', ')}` : '') +
          (stock ? `. Stock taken back out: ${stock}` : '')
      )}`
    )
  } catch (e: any) {
    return c.redirect(`/purchases/${id}?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------- INVOICE DETAIL ----------------
// Registered LAST: '/animals' above is a real path, and a '/:id' route placed
// before it would swallow it (Number('animals') is NaN, so the page 404s).
app.get('/:id', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  if (!Number.isFinite(id) || id <= 0) return c.notFound()
  const inv = await db
    .prepare(
      `SELECT pi.*, s.name AS supplier_name, s.code AS supplier_code, s.phone AS supplier_phone
       FROM purchase_invoices pi LEFT JOIN suppliers s ON s.id=pi.supplier_id WHERE pi.id=?`
    )
    .bind(id)
    .first<any>()
  if (!inv) return c.notFound()

  const lines = await db.prepare(`SELECT * FROM purchase_invoice_lines WHERE invoice_id=?`).bind(id).all<any>()
  const entry = await db
    .prepare(`SELECT je.* FROM journal_entries je WHERE je.source_type='purchase' AND je.source_id=? ORDER BY je.id DESC LIMIT 1`)
    .bind(id)
    .first<any>()
  const movements = await db
    .prepare(
      `SELECT 'feed' AS kind, f.name AS name, m.qty AS qty, m.unit_cost AS unit_cost, m.batch_no AS batch_no, m.expiry_date AS expiry_date
         FROM feed_moves m JOIN feed_items f ON f.id=m.feed_item_id
        WHERE m.ref_type='purchase' AND m.ref_id=?
       UNION ALL
       SELECT 'medicine' AS kind, md.name AS name, m.qty AS qty, m.unit_cost AS unit_cost, m.batch_no AS batch_no, m.expiry_date AS expiry_date
         FROM medicine_moves m JOIN medicines md ON md.id=m.medicine_id
        WHERE m.ref_type='purchase' AND m.ref_id=?`
    )
    .bind(id, id)
    .all<any>()
  const attachments = await listAttachments(db, 'purchase_invoice', id)
  const row = (label: string, val: string) => `<div class="split-totals"><span class="muted">${esc(label)}</span><span>${val}</span></div>`
  const balance = r2(num(inv.total) - num(inv.paid_amount))
  const lineRows = (lines.results || []) as any[]

  const cancelled = inv.status === 'cancelled'
  const reversal = cancelled && inv.reversal_entry_id
    ? await db.prepare(`SELECT entry_no, voided_at FROM journal_entries WHERE id=?`).bind(inv.reversal_entry_id).first<any>()
    : null

  const body = `
  ${flashBox(c)}
  ${cancelled ? card('This invoice is cancelled', `
    <p class="hint" style="margin:0 0 10px">Nothing on this invoice is in the books any more: its journal entry is voided, the stock it brought in is out of the store, and any animals it registered are out of the herd. The document stays here, with its number, so the register still matches the paper invoice.</p>
    <div class="split-totals"><span class="muted">Reason</span><span>${esc(inv.cancel_reason || '—')}</span></div>
    <div class="split-totals"><span class="muted">Cancelled</span><span>${esc(String(inv.cancelled_at || '').slice(0, 16).replace('T', ' '))}${inv.cancelled_by ? ' · ' + esc(inv.cancelled_by) : ''}</span></div>
    ${reversal ? `<div class="split-totals"><span class="muted">Reversed entry</span><span class="mono">${esc(reversal.entry_no)} · voided ${esc(String(reversal.voided_at || '').slice(0, 10))}</span></div>` : ''}
  `) : ''}
  <div class="grid-23">
    ${card('Invoice summary', `
      <dl class="dl" style="margin-bottom:14px">
        <dt>Invoice</dt><dd class="mono">${esc(inv.invoice_no)}</dd>
        <dt>Date</dt><dd>${esc(inv.invoice_date)}</dd>
        <dt>Supplier</dt><dd>${esc(inv.supplier_name || '—')}</dd>
        <dt>Type</dt><dd>${esc(inv.category)}</dd>
        ${inv.due_date ? `<dt>Due</dt><dd class="mono">${esc(inv.due_date)}</dd>` : ''}
      </dl>
      ${row('Subtotal', money(inv.subtotal))}
      ${row('Transport', money(inv.transport))}
      ${row('Commission', money(inv.commission))}
      ${row('Other costs', money(inv.other_costs))}
      ${row('<strong>Total</strong>', '<strong>' + money(inv.total) + '</strong>')}
      ${row('Paid', money(inv.paid_amount))}
      ${row('Balance', `<span class="${balance > 0.5 ? 'neg' : ''}">${money(balance)}</span>`)}
      ${entry ? row('Journal entry', `<span class="mono">${esc(entry.entry_no)}</span>`) : ''}
    `)}
    ${card('Stock received', table(['Store', 'Item', 'Quantity', 'Unit cost', 'Batch', 'Expiry'],
      (movements.results || []).map((m: any) => [
        `<span class="pill">${esc(m.kind)}</span>`,
        esc(m.name),
        `<span class="ta-r">${fmtNum(m.qty, 1)}</span>`,
        `<span class="ta-r">${money(m.unit_cost)}</span>`,
        `<span class="mono">${esc(m.batch_no || '—')}</span>`,
        `<span class="mono">${esc(m.expiry_date || '—')}</span>`,
      ]), { empty: 'No stock lines on this invoice. For feed or medicine, choose the item when recording it so the store and the expiry report see it.', align: [2, 3] }), { cls: 'flush' })}
  </div>
  ${lineRows.length ? card('Invoice lines', table(['Type', 'Description', 'Qty', 'Unit cost', 'Amount'],
    lineRows.map((l: any) => [
      `<span class="pill">${esc(l.line_type)}</span>`, esc(l.description || ''), fmtNum(l.qty, 2), money(l.unit_cost), money(l.amount),
    ]), { align: [2, 3, 4] }), { cls: 'flush' }) : ''}
  ${!cancelled ? card('Cancel this invoice', `<form method="post" action="/purchases/${id}/cancel"
      onsubmit="return confirm('Cancel this invoice? The entry is voided, the stock goes back out and any animals it registered leave the herd.')">
    ${fields(input({ name: 'reason', label: 'Why is it being cancelled?', required: true, placeholder: 'Wrong supplier, wrong amount, duplicate…' }))}
    <p class="hint" style="margin:0 0 12px">The entry is voided and stays in the journal with this reason, the stock this invoice brought in goes back out of the store, and any animals it registered leave the herd. If those animals have been used since — sold, weighed, treated or fed — the program refuses and tells you what is in the way.</p>
    ${actions('Cancel the invoice')}
  </form>`) : ''}
  ${attachmentPanel({ entityType: 'purchase_invoice', entityId: id, rows: attachments, back: `/purchases/${id}` })}
  <a class="btn" href="/purchases">← All purchases</a>
  `
  return c.html(layout({ title: `Purchase ${inv.invoice_no}`, active: '/purchases', subtitle: `${inv.supplier_name || 'No supplier'} · ${money(inv.total)}`, body }))
})

export default app
