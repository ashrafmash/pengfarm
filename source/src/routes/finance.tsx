import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi, bar } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, pct } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox, monthRange } from '../lib/ui'
import { A } from '../lib/coa'
import { accountBalance } from '../lib/posting'
import { recordCashTxn, insertTxnRow, receiveFeed, receiveMedicine, recordSale } from '../lib/services'
import { cashFlow, balanceSheet } from '../lib/reports'
import { CASH_CATS, CAT_BY_KEY, loadMap, saveMap, voucherHtml, type CashCat } from '../lib/cash'
import { paperBar, resolvePaper, type Paper } from '../lib/paper'
import { allPrefs, setPref } from '../lib/prefs'
import { getSetting } from '../lib/util'
import { attachmentCounts, attachChip, listAttachments } from '../lib/attachments'

const app = new Hono<Env>()

const CASH_ACCOUNTS = [
  { code: A.CASH, label: 'Cash on hand (main safe)' },
  { code: A.BANK, label: 'Bank account' },
  { code: A.PETTY, label: 'Petty cash' },
]

function lang(c: any): 'en' | 'ar' {
  const raw = c.req.header('cookie') || ''
  const m = raw.match(/(?:^|;\s*)lang=([^;]*)/)
  return m && decodeURIComponent(m[1]) === 'ar' ? 'ar' : 'en'
}

function catOptions(dir: 'receipt' | 'payment', map: Record<string, string>) {
  return CASH_CATS.filter((c) => c.dir === dir).map((c) => ({ value: c.key, label: c.label, counter: map[c.key] || c.defaultCounter }))
}

// ---------------------------------------------------------------- the voucher form
function voucherForm(opts: {
  dir: 'receipt' | 'payment'
  accounts: any[]
  map: Record<string, string>
  suppliers: any[]
  customers: any[]
  feeds: any[]
  medicines: any[]
  animals: any[]
}) {
  const { dir } = opts
  const isReceipt = dir === 'receipt'
  const catList = catOptions(dir, opts.map)

  const accountOpts = opts.accounts.map((a) => ({ value: a.code, label: `${a.code} — ${a.name}` }))
  const cashOpts = CASH_ACCOUNTS.map((a) => ({ value: a.code, label: a.label }))

  const catSelect = `<div class="field">
    <label for="cat-${dir}">Category <span class="req">*</span></label>
    <select id="cat-${dir}" name="category" required data-voucher-cat data-dir="${dir}">
      ${catList
        .map(
          (c) =>
            `<option value="${esc(c.value)}" data-counter="${esc(c.counter)}" data-inv="${
              CAT_BY_KEY[c.value]?.invoice || ''
            }">${esc(c.label)}</option>`
        )
        .join('')}
    </select>
    <span class="hint">What the money is for. It decides the other side of the entry.</span>
  </div>`

  const counterSelect = `<div class="field">
    <label for="counter-${dir}">Against account (the other side) <span class="req">*</span></label>
    <select id="counter-${dir}" name="counter_code" required data-voucher-counter data-dir="${dir}">
      ${accountOpts
        .map((a) => `<option value="${esc(a.value)}"${a.value === (catList[0]?.counter || '') ? ' selected' : ''}>${esc(a.label)}</option>`)
        .join('')}
    </select>
    <span class="hint">Filled from the category. Change it when the money belongs somewhere else.</span>
  </div>`

  const partySelect = `<div class="field">
    <label for="party-${dir}">Party</label>
    <select id="party-${dir}" name="counterparty_type">
      ${(isReceipt
        ? [
            { value: 'customer', label: 'Customer' },
            { value: 'owner', label: 'Owner' },
            { value: 'partner', label: 'Partner' },
            { value: 'other', label: 'Other' },
          ]
        : [
            { value: 'supplier', label: 'Supplier' },
            { value: 'owner', label: 'Owner' },
            { value: 'partner', label: 'Partner' },
            { value: 'employee', label: 'Employee' },
            { value: 'other', label: 'Other' },
          ]
      )
        .map((o) => `<option value="${o.value}">${o.label}</option>`)
        .join('')}
    </select>
  </div>`

  const partyIdSelect = `<div class="field">
    <label for="partyid-${dir}">${isReceipt ? 'Customer' : 'Supplier'} account</label>
    <select id="partyid-${dir}" name="counterparty_id">
      <option value="">— n/a —</option>
      ${(isReceipt ? opts.customers : opts.suppliers).map((s: any) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}
    </select>
    <span class="hint">Use this so the invoice and the statement carry the name.</span>
  </div>`

  const invoiceBlocks = isReceipt
    ? `<div class="inv-block" data-inv="sale" style="display:none">
        <div class="section-title">Cattle sale — the invoice is created from this voucher</div>
        <div class="form-grid">
          <div class="field"><label for="sale-animal">Animal <span class="req">*</span></label>
            <select id="sale-animal" name="sale_animal_id">
              ${opts.animals.map((a: any) => `<option value="${a.id}">${esc(a.animal_code)} — ${esc(a.breed || '')} (${fmtNum(a.cur_w, 0)} kg)</option>`).join('')}
            </select></div>
          <div class="field"><label for="sale-price">Price per kg (EGP) <span class="req">*</span></label>
            <input id="sale-price" name="sale_price_kg" type="number" step="0.01" min="0"></div>
          <div class="field"><label for="sale-weight">Sale weight (kg)</label>
            <input id="sale-weight" name="sale_weight" type="number" step="0.1" min="0" placeholder="Latest weigh-in">
            <span class="hint">Leave empty to use the latest weight on record.</span></div>
        </div>
      </div>`
    : `<div class="inv-block" data-inv="feed" style="display:none">
        <div class="section-title">Feed purchase — the invoice is created from this voucher</div>
        <div class="form-grid">
          <div class="field"><label for="feed-item">Feed item <span class="req">*</span></label>
            <select id="feed-item" name="feed_item_id">
              ${opts.feeds.map((f: any) => `<option value="${f.id}">${esc(f.name)}</option>`).join('')}
            </select></div>
          <div class="field"><label for="feed-qty">Quantity (kg) <span class="req">*</span></label>
            <input id="feed-qty" name="qty" type="number" step="0.1" min="0"></div>
          <div class="field"><label for="feed-unit">Unit cost (EGP/kg) <span class="req">*</span></label>
            <input id="feed-unit" name="unit_cost" type="number" step="0.01" min="0">
            <span class="hint">Quantity × unit cost becomes the amount paid.</span></div>
        </div>
      </div>
      <div class="inv-block" data-inv="medicine" style="display:none">
        <div class="section-title">Medicine purchase — the invoice is created from this voucher</div>
        <div class="form-grid">
          <div class="field"><label for="med-item">Medicine <span class="req">*</span></label>
            <select id="med-item" name="medicine_id">
              ${opts.medicines.map((m: any) => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}
            </select></div>
          <div class="field"><label for="med-qty">Quantity (units) <span class="req">*</span></label>
            <input id="med-qty" name="qty_med" type="number" step="0.1" min="0"></div>
          <div class="field"><label for="med-unit">Unit cost (EGP) <span class="req">*</span></label>
            <input id="med-unit" name="unit_cost_med" type="number" step="0.01" min="0"></div>
        </div>
      </div>`

  return `<form method="post" action="/finance/txn" data-voucher-form>
    ${fields(`
      ${select({ name: 'account_code', label: isReceipt ? 'Into account' : 'From account', options: cashOpts, required: true })}
      ${dateInput('date', 'Date', today())}
      ${moneyInput('amount', 'Amount (EGP)', undefined, false)}
      ${catSelect}
      ${counterSelect}
      ${partySelect}
      ${partyIdSelect}
      ${input({ name: 'party_name', label: 'Name (when not a saved supplier/customer)', placeholder: 'e.g. labour crew, garage' })}
      ${input({ name: 'reference', label: 'Reference / document no.' })}
      ${input({ name: 'description', label: 'Description' })}
    `)}
    ${invoiceBlocks}
    <input type="hidden" name="direction" value="${dir}">
    ${actions(isReceipt ? 'Post receipt and issue voucher' : 'Post payment and issue voucher')}
  </form>`
}

// ---------------------------------------------------------------- the page
app.get('/', async (c) => {
  const db = c.env.DB
  const range = monthRange(c.req.query('month'))
  const acc = c.req.query('acc') || ''

  const balances = await Promise.all(
    CASH_ACCOUNTS.map(async (a) => ({ ...a, balance: await accountBalance(db, a.code) }))
  )
  const totalCash = r2(balances.reduce((s, b) => s + b.balance, 0))

  const cf = await cashFlow(db, range.from, range.to)
  const bs = await balanceSheet(db, range.to)
  const map = await loadMap(db)

  let where = `1=1`
  const binds: any[] = []
  if (acc) {
    where += ` AND t.account_code=?`
    binds.push(acc)
  }

  const txns = await db
    .prepare(
      `SELECT t.*, je.entry_no FROM transactions t LEFT JOIN journal_entries je ON je.id=t.entry_id
       WHERE ${where} ORDER BY t.txn_date DESC, t.id DESC LIMIT 100`
    )
    .bind(...binds)
    .all<any>()

  const suppliers = await db.prepare(`SELECT id,name FROM suppliers WHERE is_active=1 ORDER BY name`).all<any>()
  const customers = await db.prepare(`SELECT id,name FROM customers WHERE is_active=1 ORDER BY name`).all<any>()
  const feeds = await db.prepare(`SELECT id,name FROM feed_items WHERE is_active=1 ORDER BY name`).all<any>()
  const medicines = await db.prepare(`SELECT id,name FROM medicines WHERE is_active=1 ORDER BY name`).all<any>()
  const animals = await db
    .prepare(
      `SELECT a.id, a.animal_code, a.breed,
        COALESCE((SELECT w.weight FROM weight_records w WHERE w.animal_id=a.id ORDER BY w.weigh_date DESC, w.id DESC LIMIT 1), a.initial_weight) AS cur_w
       FROM animals a
       WHERE a.status IN ('purchased','transported','received','quarantine','active','treatment','ready','suspended')
       ORDER BY a.animal_code`
    )
    .all<any>()
  const accounts = await db.prepare(`SELECT code,name,name_ar,type FROM accounts ORDER BY sort_order, code`).all<any>()

  const catRows = cf.byCategory.map((r) => [
    `<span class="pill">${esc(r.category.replace(/_/g, ' '))}</span>`,
    `<span class="ta-r ${r.amount < 0 ? 'neg' : ''}">${money(r.amount)}</span>`,
    bar(
      Math.min(
        100,
        (Math.abs(r.amount) / Math.max(1, Math.max(...cf.byCategory.map((x) => Math.abs(x.amount))))) * 100
      ),
      r.amount < 0 ? 'bad' : 'ok'
    ),
  ])

  const files = await attachmentCounts(db, 'txn', (txns.results || []).map((t: any) => Number(t.id)))
  const txnRows = (txns.results || []).map((t: any) => [
    `<a class="mono link" href="/finance/voucher/${t.id}">${esc(t.txn_no)}</a>`,
    `<span class="mono">${esc(t.txn_date)}</span>`,
    `<span class="badge b-${t.direction === 'receipt' ? 'ok' : t.direction === 'payment' ? 'bad' : 'info'}">${esc(t.direction)}</span>`,
    esc(t.account_code),
    `<span class="pill">${esc(String(t.category).replace(/_/g, ' '))}</span>`,
    `<span class="ta-r ${t.direction === 'payment' ? 'neg' : ''}">${money(t.amount)}</span>`,
    `<span class="muted">${esc(t.description || '')}</span>`,
    `<span class="mono muted">${esc(t.reference_no || '')}</span>`,
    attachChip('txn', Number(t.id), files.get(Number(t.id)) || 0),
    `<a class="btn btn-sm" href="/finance/voucher/${t.id}">Voucher</a>`,
  ])

  const mapRows = CASH_CATS.map((cat) => {
    const current = map[cat.key] || cat.defaultCounter
    return `<div class="field">
      <label for="map-${cat.key}">${esc(cat.label)}</label>
      <select id="map-${cat.key}" name="map_${cat.key}">
        ${(accounts.results || [])
          .map((a: any) => `<option value="${esc(a.code)}"${a.code === current ? ' selected' : ''}>${esc(a.code)} — ${esc(a.name)}</option>`)
          .join('')}
      </select>
    </div>`
  }).join('')

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${balances.map((b) => kpi(b.label, money(b.balance), { icon: '◉', tone: b.balance >= 0 ? 'ok' : 'bad' })).join('')}
    ${kpi('Total cash position', money(totalCash), { tone: 'gold', sub: 'All accounts combined' })}
    ${kpi(`Receipts ${range.label}`, money(cf.receipts), { tone: 'ok' })}
    ${kpi(`Payments ${range.label}`, money(cf.payments), { tone: 'bad' })}
  </div>

  <div class="grid-23">
    ${card('Record a cash voucher', `
      <p class="hint" style="margin:0 0 14px">Money in or out is the starting point. Choose the account the money moved into or out of, what it was for, and the account on the other side. The journal entry, the numbered voucher and — for purchases and sales — the invoice are created from it.</p>
      <div class="tabs" style="margin-bottom:14px">
        <span class="tab active" data-pane="pane-receipt">Receipt</span>
        <span class="tab" data-pane="pane-payment">Payment</span>
        <span class="tab" data-pane="pane-transfer">Transfer</span>
      </div>
      <div id="pane-receipt" class="pane">
        ${voucherForm({ dir: 'receipt', accounts: accounts.results || [], map, suppliers: suppliers.results || [], customers: customers.results || [], feeds: feeds.results || [], medicines: medicines.results || [], animals: animals.results || [] })}
      </div>
      <div id="pane-payment" class="pane" style="display:none">
        ${voucherForm({ dir: 'payment', accounts: accounts.results || [], map, suppliers: suppliers.results || [], customers: customers.results || [], feeds: feeds.results || [], medicines: medicines.results || [], animals: animals.results || [] })}
      </div>
      <div id="pane-transfer" class="pane" style="display:none">
        <form method="post" action="/finance/txn">
          ${fields(`
            ${select({ name: 'account_code', label: 'From account', options: CASH_ACCOUNTS.map((a) => ({ value: a.code, label: a.label })) })}
            ${select({ name: 'to_account_code', label: 'To account', options: CASH_ACCOUNTS.map((a) => ({ value: a.code, label: a.label })) })}
            ${dateInput('date', 'Date', today())}
            ${moneyInput('amount', 'Amount (EGP)', undefined, true)}
            ${input({ name: 'description', label: 'Description' })}
          `)}
          <input type="hidden" name="direction" value="transfer">
          <input type="hidden" name="category" value="transfer">
          <div class="ok-box" style="margin-top:14px">Transfers move money between your own accounts. They are never treated as revenue or as an expense.</div>
          ${actions('Post transfer')}
        </form>
      </div>
    `)}

    ${card('Cash flow statement', `
      <div class="split-totals"><span class="muted">Opening balance</span><span>${money(cf.opening)}</span></div>
      <div class="split-totals"><span class="muted">+ Receipts</span><span style="color:var(--ok)">${money(cf.receipts)}</span></div>
      <div class="split-totals"><span class="muted">− Payments</span><span style="color:var(--bad)">${money(cf.payments)}</span></div>
      <div class="split-totals"><span><strong>Closing balance</strong></span><span><strong>${money(cf.closing)}</strong></span></div>
      <div class="section-title" style="margin-top:20px">By activity</div>
      <div class="split-totals"><span class="muted">Operating activities</span><span class="${cf.operating < 0 ? 'neg' : ''}">${money(cf.operating)}</span></div>
      <div class="split-totals"><span class="muted">Investing activities</span><span class="${cf.investing < 0 ? 'neg' : ''}">${money(cf.investing)}</span></div>
      <div class="split-totals"><span class="muted">Financing activities</span><span class="${cf.financing < 0 ? 'neg' : ''}">${money(cf.financing)}</span></div>
      <p class="hint" style="margin-top:14px">Opening + receipts − payments = closing. Derived entirely from the journal; transfers between own accounts net to zero and capital is financing, not revenue.</p>
    `)}
  </div>

  <div class="grid-2">
    ${card('Cash movement by category', table(['Category', 'Net movement', 'Scale'], catRows, { empty: 'No movement this period.' }), { cls: 'flush' })}
    ${card('Working capital position', `
      <div class="split-totals"><span class="muted">Cash &amp; bank</span><span>${money(bs.cash)}</span></div>
      <div class="split-totals"><span class="muted">Receivables</span><span>${money(bs.ar)}</span></div>
      <div class="split-totals"><span class="muted">Feed inventory</span><span>${money(bs.feedInv)}</span></div>
      <div class="split-totals"><span class="muted">Medicine inventory</span><span>${money(bs.medInv)}</span></div>
      <div class="split-totals"><span class="muted">Live herd (at cost)</span><span>${money(bs.livestock)}</span></div>
      <div class="split-totals"><span class="muted">Less: payables</span><span class="neg">(${money(bs.ap)})</span></div>
      <div class="split-totals"><span><strong>Working capital</strong></span><span><strong>${money(
        r2(bs.cash + bs.ar + bs.feedInv + bs.medInv + bs.livestock - bs.totalLiabilities)
      )}</strong></span></div>
    `)}
  </div>

  ${card(
    'Category → account mapping',
    `<form method="post" action="/finance/map">
      <p class="hint" style="margin:0 0 12px">The account each category posts against. Change one here and every future voucher of that category uses it.</p>
      <div class="form-grid">${mapRows}</div>
      ${actions('Save mapping')}
    </form>`
  )}

  <form class="filter-bar" method="get" action="/finance">
    <div class="field"><label for="month">Period</label><input id="month" type="month" name="month" value="${esc(range.label)}"></div>
    <div class="field"><label for="acc">Account</label>
      <select id="acc" name="acc"><option value="">All accounts</option>
      ${CASH_ACCOUNTS.map((a) => `<option value="${a.code}"${acc === a.code ? ' selected' : ''}>${esc(a.label)}</option>`).join('')}
      </select></div>
    <button class="btn btn-primary" type="submit">Apply</button>
    <a class="btn" href="/finance">Clear</a>
  </form>

  ${card(
    'Cash register — every voucher',
    table(
      ['Voucher', 'Date', 'Type', 'Account', 'Category', 'Amount', 'Description', 'Reference', 'Files', ''],
      txnRows,
      { cls: 'cash-reg', empty: 'No vouchers recorded yet.', align: [5] }
    ),
    { cls: 'flush' }
  )}

  <p class="hint">Capital contributions are equity, not revenue. Owner withdrawals are equity, not expense. Loan principal repayment is a liability movement, not an operating cost. Interest is recorded separately. Each rule is enforced by the posting engine.</p>
  `
  return c.html(
    layout({
      title: 'Cash & Treasury',
      active: '/finance',
      subtitle: 'Cash vouchers, receipts, payments, transfers and cash-flow control',
      body,
    })
  )
})

// ---------------------------------------------------------------- post a voucher
app.post('/txn', async (c) => {
  const db = c.env.DB
  const b = await body(c)
  const map = await loadMap(db)
  const who = (c.get('user') as any)?.name || 'system'
  try {
    const date = b.date || today()

    if (b.direction === 'transfer') {
      if (b.account_code === b.to_account_code) throw new Error('Source and destination accounts must differ')
      const { txnId } = await recordCashTxn(db, {
        date,
        direction: 'transfer',
        accountCode: b.account_code,
        toAccountCode: b.to_account_code,
        amount: n(b.amount),
        category: 'transfer',
        description: b.description || 'Internal transfer',
      })
      return c.redirect(`/finance/voucher/${txnId}`)
    }

    const dir: 'receipt' | 'payment' = b.direction === 'receipt' ? 'receipt' : 'payment'
    const cat = CAT_BY_KEY[b.category]
    if (!cat) throw new Error('Choose a category')
    if (cat.dir !== dir) throw new Error('That category does not belong to this voucher type')
    const cashCode = b.account_code || A.CASH
    const counterCode = b.counter_code || map[b.category] || cat.defaultCounter
    const cpType = b.counterparty_type || 'other'
    const cpId = cpType === 'customer' || cpType === 'supplier' ? (b.counterparty_id ? Number(b.counterparty_id) : null) : null
    const partyName = b.party_name || ''

    // ---- cattle sale: invoice + entry + voucher from one action ----
    if (cat.invoice === 'sale') {
      const animalId = Number(b.sale_animal_id || 0)
      const priceKg = n(b.sale_price_kg)
      if (!animalId) throw new Error('Choose the animal being sold')
      if (!(priceKg > 0)) throw new Error('Enter the price per kg')
      const weights = new Map<number, number>()
      if (n(b.sale_weight) > 0) weights.set(animalId, n(b.sale_weight))
      const res = await recordSale(db, {
        date,
        customerId: cpId,
        animalIds: [animalId],
        pricePerKg: priceKg,
        weights,
        received: 0, // the cash is recorded below, so the sale books a receivable and the voucher settles it
        cashCode,
      })
      const settle = await recordCashTxn(db, {
        date,
        direction: 'receipt',
        accountCode: cashCode,
        amount: res.revenue,
        category: 'customer_collection',
        counterCode: A.AR,
        partyName: partyName || null,
        counterpartyType: 'customer',
        counterpartyId: cpId,
        reference: b.reference || null,
        description: b.description || `Collection — sale invoice ${res.saleId}`,
      })
      await db
        .prepare(`UPDATE transactions SET invoice_type='sale_invoice', invoice_id=? WHERE id=?`)
        .bind(res.saleId, settle.txnId)
        .run()
      return c.redirect(`/finance/voucher/${settle.txnId}`)
    }

    // ---- feed purchase ----
    if (cat.invoice === 'feed') {
      const qty = n(b.qty)
      const unit = n(b.unit_cost)
      if (!b.feed_item_id) throw new Error('Choose the feed item')
      if (!(qty > 0) || !(unit > 0)) throw new Error('Enter quantity and unit cost')
      const total = r2(qty * unit)
      const res = await receiveFeed(db, {
        feedItemId: Number(b.feed_item_id),
        date,
        qty,
        unitCost: unit,
        paid: total,
        cashCode,
        supplierId: cpId,
        notes: b.description || undefined,
      })
      const txnId = await insertTxnRow(db, {
        entryId: res.entryId,
        date,
        direction: 'payment',
        accountCode: cashCode,
        amount: total,
        category: 'feed_purchase',
        counterCode: A.FEED_INV,
        partyName: partyName || null,
        counterpartyType: cpType,
        counterpartyId: cpId,
        reference: b.reference || null,
        description: b.description || `Feed purchase — ${qty} kg`,
        invoiceType: 'purchase_invoice',
        invoiceId: res.invoiceId,
      })
      return c.redirect(`/finance/voucher/${txnId}`)
    }

    // ---- medicine purchase ----
    if (cat.invoice === 'medicine') {
      const qty = n(b.qty_med)
      const unit = n(b.unit_cost_med)
      if (!b.medicine_id) throw new Error('Choose the medicine')
      if (!(qty > 0) || !(unit > 0)) throw new Error('Enter quantity and unit cost')
      const total = r2(qty * unit)
      const res = await receiveMedicine(db, {
        medicineId: Number(b.medicine_id),
        date,
        qty,
        unitCost: unit,
        paid: total,
        cashCode,
        notes: b.description || undefined,
      })
      const txnId = await insertTxnRow(db, {
        entryId: res.entryId,
        date,
        direction: 'payment',
        accountCode: cashCode,
        amount: total,
        category: 'medicine_purchase',
        counterCode: A.MED_INV,
        partyName: partyName || null,
        counterpartyType: cpType,
        counterpartyId: cpId,
        reference: b.reference || null,
        description: b.description || `Medicine purchase — ${qty} units`,
        invoiceType: 'purchase_invoice',
        invoiceId: res.invoiceId,
      })
      return c.redirect(`/finance/voucher/${txnId}`)
    }

    // ---- everything else: a plain cash voucher ----
    const amount = n(b.amount)
    if (!(amount > 0)) throw new Error('Enter an amount')
    const { txnId } = await recordCashTxn(db, {
      date,
      direction: dir,
      accountCode: cashCode,
      amount,
      category: b.category,
      counterCode,
      partyName: partyName || null,
      counterpartyType: cpType,
      counterpartyId: cpId,
      reference: b.reference,
      description: b.description || partyName || cat.label,
    })
    return c.redirect(`/finance/voucher/${txnId}`)
  } catch (e: any) {
    return c.redirect(`/finance?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------------------------------------------------------- mapping
app.post('/map', async (c) => {
  const b = await body(c)
  const values: Record<string, string> = {}
  for (const [k, v] of Object.entries(b)) {
    if (k.startsWith('map_')) values[k.slice(4)] = v
  }
  try {
    await saveMap(c.env.DB, values)
    return c.redirect(`/finance?ok=${encodeURIComponent('Category mapping saved.')}`)
  } catch (e: any) {
    return c.redirect(`/finance?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------------------------------------------------------- printed voucher
app.get('/voucher/:id', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const t = await db.prepare(`SELECT * FROM transactions WHERE id=?`).bind(id).first<any>()
  if (!t) return c.redirect('/finance?err=Voucher%20not%20found')

  const accts = await db.prepare(`SELECT code,name,name_ar FROM accounts`).all<any>()
  const nameOf = (code: string) => {
    const a = (accts.results || []).find((x: any) => x.code === code)
    return a ? a.name : code
  }
  const cat = CAT_BY_KEY[t.category]
  let invoiceNo = ''
  if (t.invoice_type && t.invoice_id) {
    const table_ = t.invoice_type === 'sale_invoice' ? 'sale_invoices' : 'purchase_invoices'
    const col = t.invoice_type === 'sale_invoice' ? 'invoice_no' : 'invoice_no'
    const inv = await db.prepare(`SELECT ${col} AS no FROM ${table_} WHERE id=?`).bind(t.invoice_id).first<any>()
    invoiceNo = inv?.no || ''
  }
  let partyName = ''
  if (t.counterparty_type === 'supplier' && t.counterparty_id) {
    const s = await db.prepare(`SELECT name FROM suppliers WHERE id=?`).bind(t.counterparty_id).first<any>()
    partyName = s?.name || ''
  } else if (t.counterparty_type === 'customer' && t.counterparty_id) {
    const s = await db.prepare(`SELECT name FROM customers WHERE id=?`).bind(t.counterparty_id).first<any>()
    partyName = s?.name || ''
  }
  const farmName = (await getSetting(db, 'farm_name', '')) || 'Cattle Fattening Farm'

  // Paper size: the query wins and is remembered for this user, so the next
  // voucher prints on the same size without choosing again.
  const uid = (c.get('user') as any)?.uid ?? 0
  const prefs: Record<string, string> = uid ? await allPrefs(db, uid) : {}
  const savedPaper = prefs['paper'] || 'a5'
  const pick = (k: string) => c.req.query(k) ?? (k === 'w' ? prefs['paper_w'] : k === 'h' ? prefs['paper_h'] : k === 'm' ? prefs['paper_m'] : undefined)
  const paper: Paper = resolvePaper(pick, savedPaper)
  if (uid && c.req.query('save') === '1' && c.req.query('paper')) {
    await setPref(db, uid, 'paper', paper.key)
    await setPref(db, uid, 'paper_w', String(paper.w))
    await setPref(db, uid, 'paper_h', String(paper.h))
    await setPref(db, uid, 'paper_m', String(paper.margin))
  }

  const files = await listAttachments(db, 'txn', id)
  const html = voucherHtml(
    {
      voucherNo: t.txn_no,
      direction: t.direction === 'receipt' ? 'receipt' : 'payment',
      date: t.txn_date,
      amount: num(t.amount),
      cashCode: t.account_code,
      cashName: nameOf(t.account_code),
      counterCode: t.counter_code || (cat ? cat.defaultCounter : ''),
      counterName: nameOf(t.counter_code || (cat ? cat.defaultCounter : '')),
      categoryLabel: cat ? cat.label : String(t.category).replace(/_/g, ' '),
      categoryLabelAr: cat ? cat.labelAr : String(t.category).replace(/_/g, ' '),
      partyName: t.party_name || partyName || '',
      description: t.description || '',
      reference: t.reference_no || '',
      invoiceNo,
      farmName,
      createdBy: t.created_by || 'system',
      lang: lang(c),
      paperBar:
        paperBar(paper, `/finance/voucher/${id}`, lang(c)) +
        `<a href="/attachments/txn/${id}" style="display:inline-block;margin:0 6px;padding:6px 12px;border:1px solid #bbb;border-radius:6px;color:#111;text-decoration:none;font-size:12px">📎 ${files.length ? `${files.length} ` : ''}${lang(c) === 'ar' ? 'مرفقات' : 'Attachments'}</a>`,
    },
    c.req.query('auto') === '1',
    paper
  )
  return c.html(html)
})

export default app
