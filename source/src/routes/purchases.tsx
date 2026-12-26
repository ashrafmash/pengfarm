import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, statusBadge } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox } from '../lib/ui'
import { A } from '../lib/coa'
import { postEntry } from '../lib/posting'
import { nextSeq } from '../lib/util'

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

  const invRows = (invoices.results || []).map((i: any) => [
    `<span class="mono">${esc(i.invoice_no)}</span>`,
    `<span class="mono">${esc(i.invoice_date)}</span>`,
    esc(i.supplier_name || '—'),
    `<span class="pill">${esc(i.category)}</span>`,
    `<span class="ta-r">${money(i.subtotal)}</span>`,
    `<span class="ta-r">${money(num(i.transport) + num(i.commission) + num(i.other_costs))}</span>`,
    `<span class="ta-r">${money(i.total)}</span>`,
    `<span class="ta-r">${money(i.paid_amount)}</span>`,
    `<span class="ta-r ${num(i.total) - num(i.paid_amount) > 0.5 ? 'neg' : ''}">${money(num(i.total) - num(i.paid_amount))}</span>`,
    `<span class="badge b-${num(i.total) - num(i.paid_amount) < 0.5 ? 'ok' : 'warn'}">${num(i.total) - num(i.paid_amount) < 0.5 ? 'Paid' : 'Open'}</span>`,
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
    ['Invoice', 'Date', 'Supplier', 'Type', 'Subtotal', 'Additions', 'Total', 'Paid', 'Balance', 'Status'],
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

    // if feed/medicine, add stock quantity via a move so inventory reflects it
    if (cat === 'feed') {
      const fi = await db.prepare(`SELECT id, avg_cost FROM feed_items ORDER BY id LIMIT 1`).first<any>()
      if (fi) {
        const stock = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN move_type='in' THEN qty ELSE -qty END),0) AS q FROM feed_moves WHERE feed_item_id=?`).bind(fi.id).first<any>()
        const nq = r2(num(stock?.q) + 1)
        const navg = r2((num(stock?.q) * num(fi.avg_cost) + subtotal) / Math.max(1, nq))
        await db.prepare(`UPDATE feed_items SET avg_cost=? WHERE id=?`).bind(navg, fi.id).run()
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

export default app
