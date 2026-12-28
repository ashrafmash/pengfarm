import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi, bar } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, LIVE_SQL, pct } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox, monthRange } from '../lib/ui'
import { receiveFeed, recordFeedConsumption } from '../lib/services'
import { A } from '../lib/coa'

const app = new Hono<Env>()

const FEED_CATEGORIES = [
  { value: 'concentrate', label: 'Concentrated feed' },
  { value: 'silage', label: 'Silage' },
  { value: 'hay', label: 'Hay' },
  { value: 'straw', label: 'Straw' },
  { value: 'rice_straw', label: 'Rice straw' },
  { value: 'corn', label: 'Corn' },
  { value: 'bran', label: 'Bran' },
  { value: 'other', label: 'Other feed material' },
]

async function feedStock(db: D1Database) {
  const rows = await db.prepare(
    `SELECT f.*,
       COALESCE(SUM(CASE WHEN m.move_type='in' THEN m.qty ELSE -m.qty END),0) AS stock_qty,
       COALESCE(SUM(CASE WHEN m.move_type='in' THEN m.qty*m.unit_cost ELSE -m.qty*m.unit_cost END),0) AS stock_value,
       COALESCE(SUM(CASE WHEN m.move_type='out' THEN m.qty ELSE 0 END),0) AS issued_qty
     FROM feed_items f LEFT JOIN feed_moves m ON m.feed_item_id=f.id
     WHERE f.is_active=1 GROUP BY f.id ORDER BY f.category, f.name`
  ).all<any>()
  return (rows.results || []).map((r: any) => ({
    ...r,
    stock_qty: r2(num(r.stock_qty)), stock_value: r2(num(r.stock_value)),
    issued_qty: r2(num(r.issued_qty)),
    low: num(r.stock_qty) < num(r.min_stock),
  }))
}

// ---------------- MAIN ----------------
app.get('/', async (c) => {
  const db = c.env.DB
  const range = monthRange(c.req.query('month'))
  const stock = await feedStock(db)

  const totalValue = r2(stock.reduce((s, f) => s + f.stock_value, 0))
  const lowCount = stock.filter((f) => f.low).length

  // consumption this month
  const cons = await db.prepare(
    `SELECT fc.*, fi.name FROM feed_consumptions fc JOIN feed_items fi ON fi.id=fc.feed_item_id
     WHERE fc.feed_date>=? AND fc.feed_date<=? ORDER BY fc.feed_date DESC LIMIT 60`
  ).bind(range.from, range.to).all<any>()

  const monthCost = await db.prepare(
    `SELECT COALESCE(SUM(total_cost),0) AS c, COALESCE(SUM(qty),0) AS q FROM feed_consumptions WHERE feed_date>=? AND feed_date<=?`
  ).bind(range.from, range.to).first<any>()

  const [batches, barns] = await Promise.all([
    db.prepare(`SELECT id,code FROM batches WHERE status='open' ORDER BY code`).all<any>(),
    db.prepare(`SELECT id,code,name FROM barns WHERE is_active=1 ORDER BY code`).all<any>(),
  ])
  const liveAnimals = await db.prepare(
    `SELECT id,animal_code FROM animals WHERE status IN ${LIVE_SQL} ORDER BY animal_code`
  ).all<any>()

  // FCR / cost per kg gain — aggregate
  const gainAgg = await db.prepare(
    `SELECT COALESCE(SUM(COALESCE((SELECT w.weight FROM weight_records w WHERE w.animal_id=a.id ORDER BY w.weigh_date DESC, w.id DESC LIMIT 1), a.initial_weight) - a.initial_weight),0) AS gain
     FROM animals a WHERE a.status IN ${LIVE_SQL}`
  ).first<any>()
  const feedCostTotal = await db.prepare(`SELECT COALESCE(SUM(total_cost),0) AS c FROM feed_consumptions`).first<any>()
  const feedQtyTotal = await db.prepare(`SELECT COALESCE(SUM(qty),0) AS q FROM feed_consumptions`).first<any>()
  const gain = num(gainAgg?.gain)
  const fcr = gain > 0 ? r2(num(feedQtyTotal?.q) / gain) : 0
  const costPerKgGain = gain > 0 ? r2(num(feedCostTotal?.c) / gain) : 0

  const stockRows = stock.map((f) => [
    `<span class="mono">${esc(f.code)}</span>`,
    `<strong>${esc(f.name)}</strong><div class="muted" style="font-size:11px">${esc(f.name_ar || '')}</div>`,
    `<span class="pill">${esc(f.category.replace('_', ' '))}</span>`,
    `<span class="ta-r">${fmtNum(f.stock_qty, 0)} ${esc(f.unit)}</span>`,
    `<span class="ta-r">${fmtNum(f.min_stock, 0)}</span>`,
    `<span class="ta-r">${money(f.avg_cost, 2)}</span>`,
    `<span class="ta-r">${money(f.stock_value, 0)}</span>`,
    f.low ? `<span class="badge b-warn">Low stock</span>` : `<span class="badge b-ok">OK</span>`,
  ])

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Feed inventory value', money(totalValue), { icon: '❋', tone: 'gold', sub: 'Account 1200 · feed store' })}
    ${kpi('Feed lines', fmtNum(stock.length, 0), { sub: `${lowCount} below minimum stock` })}
    ${kpi(`Consumed ${range.label}`, money(num(monthCost?.c)), { tone: 'info', sub: `${fmtNum(num(monthCost?.q), 0)} kg issued` })}
    ${kpi('Feed conversion ratio', fcr ? fmtNum(fcr, 2) : '—', { tone: fcr && fcr <= 7 ? 'ok' : 'warn', sub: 'kg feed per kg liveweight gain' })}
    ${kpi('Feed cost per kg gain', costPerKgGain ? money(costPerKgGain) : '—', { tone: 'info', sub: 'All-time, live animals' })}
  </div>

  <div class="grid-2">
    ${card('Receive feed into store', `<form method="post" action="/feed/receive">
      ${fields(`
        ${select({ name: 'feed_item_id', label: 'Feed material', required: true, options: [
          { value: '', label: '— select —' },
          ...stock.map((f) => ({ value: f.id, label: `${f.name} (${f.code})` })),
        ] })}
        ${dateInput('date', 'Purchase date', today())}
        ${input({ name: 'qty', label: 'Quantity', type: 'number', step: '0.1', required: true })}
        ${moneyInput('unit_cost', 'Unit cost (EGP/kg)', undefined, true)}
        ${moneyInput('paid', 'Amount paid now (EGP)', undefined)}
        ${select({ name: 'cash_account', label: 'Paid from', options: [
          { value: A.CASH, label: 'Cash on hand' }, { value: A.BANK, label: 'Bank account' },
        ] })}
        ${input({ name: 'batch_no', label: 'Batch / lot number', hint: 'Write the number on the sack. Issues take the nearest expiry first.' })}
        ${input({ name: 'expiry', label: 'Expiry date (if any)', type: 'date' })}
      `)}
      ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
      ${actions('Receive into store')}
    </form>`)}

    ${card('Record daily feeding', `<form method="post" action="/feed/consume">
      ${fields(`
        ${select({ name: 'feed_item_id', label: 'Feed material', required: true, options: [
          { value: '', label: '— select —' },
          ...stock.map((f) => ({ value: f.id, label: `${f.name} · ${fmtNum(f.stock_qty, 0)} kg in store` })),
        ] })}
        ${dateInput('date', 'Feeding date', today())}
        ${input({ name: 'qty', label: 'Quantity issued (kg)', type: 'number', step: '0.1', required: true })}
        ${select({ name: 'target_type', label: 'Feed to', required: true, options: [
          { value: 'batch', label: 'A batch (group)' },
          { value: 'barn', label: 'A barn (group)' },
          { value: 'animal', label: 'One animal (individual)' },
        ], hint: 'Group feeding is allocated to individual animals by the basis you choose.' })}
        ${select({ name: 'target_id', label: 'Batch / barn / animal', options: [
          { value: '', label: '— choose target type first —' },
          ...(batches.results || []).map((b: any) => ({ value: `batch:${b.id}`, label: `Batch ${b.code}` })),
          ...(barns.results || []).map((b: any) => ({ value: `barn:${b.id}`, label: `Barn ${b.code}` })),
          ...(liveAnimals.results || []).slice(0, 200).map((a: any) => ({ value: `animal:${a.id}`, label: `Animal ${a.animal_code}` })),
        ] })}
        ${select({ name: 'basis', label: 'Cost allocation basis', options: [
          { value: 'weight', label: 'By current live weight' },
          { value: 'days', label: 'By animal-days on feed' },
          { value: 'equal', label: 'Equal share per head' },
          { value: 'individual', label: 'Individual (single animal)' },
        ], hint: 'Saved on every allocation line for audit.' })}
      `)}
      ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
      ${actions('Post feeding')}
    </form>`) }
  </div>

  ${card('Feed inventory &amp; stock', table(
    ['Code', 'Feed material', 'Category', 'Stock', 'Min', 'Avg cost', 'Value', 'Status'],
    stockRows, { empty: 'No feed items configured.', align: [3, 4, 5, 6] }
  ), { cls: 'flush' })}

  ${card(`Feeding operations — ${range.label}`, table(
    ['Date', 'Feed', 'Target', 'Qty', 'Unit cost', 'Cost', 'Basis'],
    (cons.results || []).map((r: any) => [
      `<span class="mono">${esc(r.feed_date)}</span>`,
      esc(r.name),
      `<span class="pill">${esc(r.target_type)}${r.target_id ? ' #' + r.target_id : ''}</span>`,
      `<span class="ta-r">${fmtNum(r.qty, 0)} kg</span>`,
      `<span class="ta-r">${money(r.unit_cost, 2)}</span>`,
      `<span class="ta-r">${money(r.total_cost)}</span>`,
      `<span class="muted">${esc(r.basis)}</span>`,
    ]), { empty: 'No feeding recorded this month.', align: [3, 4, 5] })
  , { cls: 'flush' })}

  <div class="section-title">Allocation integrity</div>
  ${card('', `<p class="hint" style="margin:0">
    Group feeding posts <strong>one</strong> journal entry: feed inventory is credited once, and each animal's cost ledger is debited
    with its own share. Feed issued from the store is always the exact quantity recorded — the system never assumes consumption
    where no record exists. If stock is insufficient, the posting is rejected rather than allowed to go negative.
  </p>`)}
  `
  return c.html(layout({
    title: 'Feed Management', active: '/feed',
    subtitle: 'Inventory, daily feeding, allocation bases and conversion analysis',
    body,
    actions: `<a class="btn" href="/feed/items">Manage feed items</a>`,
  }))
})

// ---------------- ITEMS ----------------
app.get('/items', async (c) => {
  const db = c.env.DB
  const stock = await feedStock(db)
  const form = `<form method="post" action="/feed/items">
    ${fields(`
      ${input({ name: 'code', label: 'Code', required: true, placeholder: 'F-CONC' })}
      ${input({ name: 'name', label: 'Feed name', required: true })}
      ${input({ name: 'name_ar', label: 'Name (Arabic)' })}
      ${select({ name: 'category', label: 'Category', options: FEED_CATEGORIES })}
      ${select({ name: 'unit', label: 'Unit', options: [
        { value: 'kg', label: 'Kilogram' }, { value: 'ton', label: 'Ton' }, { value: 'bale', label: 'Bale' },
      ] })}
      ${input({ name: 'min_stock', label: 'Minimum stock (alert level)', type: 'number', step: '1', value: '0' })}
      ${input({ name: 'warehouse', label: 'Warehouse' })}
    `)}
    ${actions('Add feed item')}
  </form>`

  return c.html(layout({
    title: 'Feed items', active: '/feed',
    subtitle: 'Master data for feed materials and stock alert thresholds',
    body: `${flashBox(c)}${card('Add feed item', form)}
    ${card('Configured feed items', table(['Code', 'Name', 'Category', 'Unit', 'Min stock', 'Stock'],
      stock.map((f) => [
        `<span class="mono">${esc(f.code)}</span>`, esc(f.name), esc(f.category), esc(f.unit),
        `<span class="ta-r">${fmtNum(f.min_stock, 0)}</span>`,
        `<span class="ta-r">${fmtNum(f.stock_qty, 0)}</span>`,
      ]), { align: [4, 5] }), { cls: 'flush' })}`,
  }))
})

app.post('/items', async (c) => {
  const b = await body(c)
  try {
    await c.env.DB.prepare(
      `INSERT INTO feed_items (code,name,name_ar,category,unit,warehouse,min_stock,avg_cost) VALUES (?,?,?,?,?,?,?,0)`
    ).bind(b.code, b.name, b.name_ar || null, b.category, b.unit || 'kg', b.warehouse || null, n(b.min_stock)).run()
    return c.redirect(`/feed/items?ok=${encodeURIComponent('Feed item added.')}`)
  } catch (e: any) {
    return c.redirect(`/feed/items?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------- RECEIVE ----------------
app.post('/receive', async (c) => {
  const b = await body(c)
  try {
    await receiveFeed(c.env.DB, {
      feedItemId: Number(b.feed_item_id),
      date: b.date || today(),
      qty: n(b.qty),
      unitCost: n(b.unit_cost),
      paid: b.paid ? n(b.paid) : n(b.qty) * n(b.unit_cost),
      cashCode: b.cash_account || A.CASH,
      expiry: b.expiry || undefined,
      batchNo: b.batch_no || undefined,
      notes: b.notes,
    })
    return c.redirect(`/feed?ok=${encodeURIComponent('Feed received into store and posted to inventory.')}`)
  } catch (e: any) {
    return c.redirect(`/feed?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------- CONSUME ----------------
app.post('/consume', async (c) => {
  const b = await body(c)
  try {
    const [tt, tid] = String(b.target_id || '').split(':')
    const targetType = (tt || b.target_type) as 'animal' | 'batch' | 'barn'
    if (!tid) throw new Error('Choose the batch, barn or animal to feed')
    await recordFeedConsumption(c.env.DB, {
      date: b.date || today(),
      feedItemId: Number(b.feed_item_id),
      targetType,
      targetId: Number(tid),
      qty: n(b.qty),
      basis: (b.basis || 'weight') as any,
      notes: b.notes,
    })
    return c.redirect(`/feed?ok=${encodeURIComponent('Feeding posted and allocated to individual animals.')}`)
  } catch (e: any) {
    return c.redirect(`/feed?err=${encodeURIComponent(e.message)}`)
  }
})

export default app
