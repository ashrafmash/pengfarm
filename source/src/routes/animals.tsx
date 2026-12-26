import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi, bar } from '../lib/layout'
import {
  money, fmtNum, esc, kg, pct, num, r2, today, daysBetween, statusBadge, healthBadge,
  LIVE_SQL, STATUS_FLOW, statusLabel, nextSeq,
} from '../lib/util'
import { animalRollup } from '../lib/reports'
import { animalCost } from '../lib/posting'
import { createAnimal, capitaliseAnimals, recordMortality } from '../lib/services'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox, btn } from '../lib/ui'
import { A } from '../lib/coa'

const app = new Hono<Env>()

async function lookups(db: D1Database) {
  const [batches, barns, suppliers] = await Promise.all([
    db.prepare(`SELECT id,code,status FROM batches ORDER BY code DESC`).all<any>(),
    db.prepare(`SELECT id,code,name FROM barns WHERE is_active=1 ORDER BY code`).all<any>(),
    db.prepare(`SELECT id,code,name FROM suppliers WHERE is_active=1 ORDER BY name`).all<any>(),
  ])
  return { batches: batches.results || [], barns: barns.results || [], suppliers: suppliers.results || [] }
}

// ---------------- LIST ----------------
app.get('/', async (c) => {
  const db = c.env.DB
  const q = (c.req.query('q') || '').trim()
  const status = c.req.query('status') || ''
  const batch = c.req.query('batch') || ''
  const barn = c.req.query('barn') || ''

  const where: string[] = ['1=1']
  const binds: any[] = []
  if (q) {
    where.push(`(a.animal_code LIKE ? OR a.ear_tag LIKE ? OR a.barcode LIKE ?)`)
    binds.push(`%${q}%`, `%${q}%`, `%${q}%`)
  }
  if (status === 'live') where.push(`a.status IN ${LIVE_SQL}`)
  else if (status) { where.push(`a.status=?`); binds.push(status) }
  if (batch) { where.push(`a.batch_id=?`); binds.push(Number(batch)) }
  if (barn) { where.push(`a.barn_id=?`); binds.push(Number(barn)) }

  const rows = await animalRollup(db, where.join(' AND '), binds)
  const { batches, barns } = await lookups(db)

  const totalCost = r2(rows.reduce((s, r) => s + r.cost, 0))
  const liveRows = rows.filter((r) => r.status !== 'sold' && r.status !== 'dead')
  const avgAdg = liveRows.length ? r2(liveRows.reduce((s, r) => s + r.adg, 0) / liveRows.length) : 0

  const trs = rows.map((a) => [
    `<a class="link mono" href="/animals/${a.id}">${esc(a.animal_code)}</a>`,
    `<span class="mono muted">${esc(a.ear_tag || '—')}</span>`,
    esc(a.breed),
    statusBadge(a.status),
    healthBadge(a.health_status),
    `<span class="muted mono">${esc(a.batch_code)}</span>`,
    `<span class="ta-r">${fmtNum(a.initial_weight, 0)}</span>`,
    `<span class="ta-r">${fmtNum(a.current_weight, 0)}</span>`,
    `<div style="display:flex;align-items:center;gap:8px">
      <span class="ta-r" style="min-width:52px">${fmtNum(a.adg, 2)}</span>
      ${bar(Math.min(100, (a.adg / 1.4) * 100), a.adg >= 1.1 ? 'ok' : a.adg >= 0.8 ? 'warn' : 'bad')}
    </div>`,
    `<span class="ta-r">${fmtNum(a.days_on_feed, 0)}d</span>`,
    `<span class="ta-r">${money(a.cost, 0)}</span>`,
    `<span class="ta-r">${a.current_weight > 0 ? fmtNum(a.cost / a.current_weight, 2) : '—'}</span>`,
    a.status === 'sold'
      ? `<span class="ta-r ${a.profit >= 0 ? '' : 'neg'}">${money(a.profit, 0)}</span>`
      : `<span class="muted ta-r">—</span>`,
  ])

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Animals shown', fmtNum(rows.length, 0), { icon: '◈', sub: `${liveRows.length} on feed` })}
    ${kpi('Total accumulated cost', money(totalCost), { sub: 'Capitalised in account 1300' })}
    ${kpi('Average ADG', fmtNum(avgAdg, 2) + ' kg', { tone: avgAdg >= 1.1 ? 'ok' : 'warn', sub: 'Live animals' })}
    ${kpi('Avg cost / kg liveweight', liveRows.length ? fmtNum(r2(totalCost / Math.max(1, liveRows.reduce((s, r) => s + r.current_weight, 0))), 2) : '0.00', { sub: 'Basis for sale pricing' })}
  </div>

  <form class="filter-bar" method="get" action="/animals">
    <div class="field"><label for="q">Search</label><input id="q" name="q" value="${esc(q)}" placeholder="Animal ID, ear tag, barcode"></div>
    <div class="field"><label for="status">Status</label>
      <select id="status" name="status">
        <option value="">All statuses</option>
        <option value="live"${status === 'live' ? ' selected' : ''}>— On feed (live)</option>
        ${STATUS_FLOW.map((s) => `<option value="${s}"${status === s ? ' selected' : ''}>${esc(statusLabel(s))}</option>`).join('')}
      </select></div>
    <div class="field"><label for="batch">Batch</label>
      <select id="batch" name="batch"><option value="">All batches</option>
      ${batches.map((b: any) => `<option value="${b.id}"${String(batch) === String(b.id) ? ' selected' : ''}>${esc(b.code)}</option>`).join('')}</select></div>
    <div class="field"><label for="barn">Barn</label>
      <select id="barn" name="barn"><option value="">All barns</option>
      ${barns.map((b: any) => `<option value="${b.id}"${String(barn) === String(b.id) ? ' selected' : ''}>${esc(b.code)}</option>`).join('')}</select></div>
    <button class="btn btn-primary" type="submit">Filter</button>
    <a class="btn" href="/animals">Clear</a>
    <a class="btn btn-primary" href="/animals/new" style="margin-left:auto">+ Register animal</a>
  </form>

  ${card('Animal register', table(
    ['Animal ID', 'Ear tag', 'Breed', 'Status', 'Health', 'Batch', 'In wt', 'Cur wt', 'ADG', 'Days', 'Total cost', 'EGP/kg', 'Profit'],
    trs, { empty: 'No animals match these filters.', align: [6, 7, 9, 10, 11, 12] }
  ), { cls: 'flush' })}
  <p class="hint">ADG = (current weight − initial weight) ÷ days on feed. Total cost = everything capitalised to 1300 for that animal: purchase, transport, feed allocation, veterinary and overhead allocation.</p>
  `
  return c.html(layout({
    title: 'Animals', active: '/animals',
    subtitle: `${rows.length} records · individual cost ledgers maintained per head`,
    body,
  }))
})

// ---------------- NEW ----------------
app.get('/new', async (c) => {
  const { batches, barns, suppliers } = await lookups(c.env.DB)
  const batchId = c.req.query('batch') || ''
  const form = `<form method="post" action="/animals/new">
    ${fields(`
      ${input({ name: 'animal_code', label: 'Animal ID', placeholder: 'Leave blank to auto-generate', hint: 'Permanent unique identifier. Auto: CF-YYYY-0001' })}
      ${input({ name: 'ear_tag', label: 'Ear tag number', placeholder: 'EG-00001' })}
      ${input({ name: 'barcode', label: 'Barcode', placeholder: '62810…' })}
      ${select({ name: 'breed', label: 'Breed', options: ['Baladi', 'Friesian Cross', 'Charolais Cross', 'Simmental Cross', 'Buffalo Cross', 'Other'].map((b) => ({ value: b, label: b })) })}
      ${select({ name: 'sex', label: 'Sex', options: [{ value: 'male', label: 'Male' }, { value: 'female', label: 'Female' }] })}
      ${dateInput('birth_date', 'Date of birth (if known)', '', false)}
      ${select({ name: 'supplier_id', label: 'Supplier / origin', options: [{ value: '', label: '— select —' }, ...suppliers.map((s: any) => ({ value: s.id, label: `${s.code} · ${s.name}` }))] })}
      ${dateInput('purchase_date', 'Purchase date', today())}
      ${dateInput('arrival_date', 'Arrival date', today())}
      ${select({ name: 'batch_id', label: 'Batch', value: batchId, options: [{ value: '', label: '— none —' }, ...batches.map((b: any) => ({ value: b.id, label: b.code }))] })}
      ${select({ name: 'barn_id', label: 'Barn', options: [{ value: '', label: '— none —' }, ...barns.map((b: any) => ({ value: b.id, label: `${b.code} · ${b.name}` }))] })}
      ${input({ name: 'pen', label: 'Pen number', placeholder: 'P-1' })}
    `)}
    <div class="section-title">Acquisition cost &amp; initial weigh-in</div>
    ${fields(`
      ${input({ name: 'initial_weight', label: 'Initial weight (kg)', type: 'number', step: '0.1', required: true })}
      ${moneyInput('purchase_price_per_kg', 'Purchase price / kg (EGP)', undefined, true)}
      ${moneyInput('transport_cost', 'Transportation (EGP)')}
      ${moneyInput('other_acq_cost', 'Commission / other (EGP)')}
      ${input({ name: 'target_weight', label: 'Target sale weight (kg)', type: 'number', step: '1', value: '450' })}
      ${select({ name: 'health_status', label: 'Initial health', options: [
        { value: 'good', label: 'Good' }, { value: 'watch', label: 'Watch' }, { value: 'sick', label: 'Sick' },
      ] })}
      ${moneyInput('paid_amount', 'Amount paid now (EGP)', undefined)}
      ${select({ name: 'cash_account', label: 'Paid from', options: [{ value: A.CASH, label: 'Cash on hand' }, { value: A.BANK, label: 'Bank account' }] })}
    `)}
    ${fields(`${textarea({ name: 'initial_condition', label: 'Initial condition / inspection notes', hint: 'Body condition, alertness, visible defects — this is the receiving inspection record.' })}`, true)}
    ${actions('Register animal', '/animals')}
  </form>`

  return c.html(layout({
    title: 'Register an animal', active: '/animals',
    subtitle: 'Creates the animal, the initial weigh-in, and capitalises the purchase into its individual cost ledger',
    body: `${flashBox(c)}${card('', form)}`,
  }))
})

app.post('/new', async (c) => {
  const db = c.env.DB
  const b = await body(c)
  try {
    if (!n(b.initial_weight)) throw new Error('Initial weight is required')
    if (!n(b.purchase_price_per_kg)) throw new Error('Purchase price per kg is required')

    const id = await createAnimal(db, {
      animal_code: b.animal_code?.trim() || undefined,
      ear_tag: b.ear_tag, barcode: b.barcode, breed: b.breed, sex: b.sex,
      birth_date: b.birth_date || undefined,
      supplier_id: b.supplier_id ? Number(b.supplier_id) : null,
      purchase_date: b.purchase_date || today(),
      arrival_date: b.arrival_date || b.purchase_date || today(),
      batch_id: b.batch_id ? Number(b.batch_id) : null,
      barn_id: b.barn_id ? Number(b.barn_id) : null,
      pen: b.pen,
      initial_weight: n(b.initial_weight),
      purchase_price_per_kg: n(b.purchase_price_per_kg),
      transport_cost: n(b.transport_cost),
      other_acq_cost: n(b.other_acq_cost),
      health_status: b.health_status || 'good',
      initial_condition: b.initial_condition,
      target_weight: n(b.target_weight, 450),
    })

    // capitalise acquisition cost
    const a = await db.prepare(`SELECT purchase_cost, transport_cost, other_acq_cost, batch_id, supplier_id FROM animals WHERE id=?`).bind(id).first<any>()
    const total = r2(num(a.purchase_cost) + num(a.transport_cost) + num(a.other_acq_cost))
    const paid = r2(Math.min(n(b.paid_amount, total), total))

    // Documentation layer: a single-animal intake must create a purchase invoice
    // too, exactly like bulk intake does. Without it the GL payable (2000) carries
    // a credit that the AP subsidiary ledger cannot see, and supplier statements
    // silently understate what is owed.
    const invNo = await nextSeq(db, 'pinv', 'PI-', 4)
    const inv = await db.prepare(
      `INSERT INTO purchase_invoices (invoice_no,invoice_date,supplier_id,category,subtotal,transport,commission,other_costs,total,paid_amount,payment_type,cash_account,status,notes)
       VALUES (?,?,?,'animals',?,?,?,0,?,?,?,?, 'posted', ?)`
    ).bind(
      invNo, b.purchase_date || today(), a.supplier_id ?? null,
      r2(num(a.purchase_cost)), r2(num(a.transport_cost)), r2(num(a.other_acq_cost)),
      total, paid, paid >= total ? 'cash' : 'credit', b.cash_account || A.CASH,
      `Animal purchase — ${b.animal_code || 'CF #' + id}`
    ).run()

    await capitaliseAnimals(db, [id], {
      date: b.purchase_date || today(),
      totalAmount: total,
      paid,
      cashCode: b.cash_account || A.CASH,
      supplierId: a.supplier_id ?? null,
      batchId: a.batch_id ?? null,
      description: `Animal purchase — ${b.animal_code || 'CF #' + id}`,
      sourceType: 'purchase',
      sourceId: Number(inv.meta.last_row_id),
    })

    return c.redirect(`/animals/${id}?ok=${encodeURIComponent('Animal registered and cost capitalised.')}`)
  } catch (e: any) {
    return c.redirect(`/animals/new?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------- PROFILE ----------------
app.get('/:id', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const a = await db.prepare(
    `SELECT a.*, b.code AS batch_code, bn.code AS barn_code, bn.name AS barn_name, s.name AS supplier_name
     FROM animals a LEFT JOIN batches b ON b.id=a.batch_id LEFT JOIN barns bn ON bn.id=a.barn_id
     LEFT JOIN suppliers s ON s.id=a.supplier_id WHERE a.id=?`
  ).bind(id).first<any>()
  if (!a) return c.notFound()

  const cost = await animalCost(db, id)
  const weights = await db.prepare(`SELECT * FROM weight_records WHERE animal_id=? ORDER BY weigh_date, id`).bind(id).all<any>()
  const wRows = weights.results || []

  // per-cost-component breakdown from the ledger
  const comp = await db.prepare(
    `SELECT je.source_type AS src, COALESCE(SUM(jl.debit-jl.credit),0) AS amt
     FROM journal_lines jl JOIN accounts ac ON ac.id=jl.account_id
     JOIN journal_entries je ON je.id=jl.entry_id
     WHERE ac.code=? AND jl.animal_id=? AND je.status!='void'
     GROUP BY je.source_type ORDER BY amt DESC`
  ).bind(A.LIVESTOCK, id).all<any>()
  const comps = comp.results || []
  const compLabel: Record<string, string> = {
    purchase: 'Purchase & acquisition', feed: 'Feed allocation', vet: 'Veterinary & medicine',
    allocation: 'Overhead allocation', adjustment: 'Adjustments', opening: 'Opening',
  }

  const allocs = await db.prepare(
    `SELECT ca.alloc_no, ca.cost_nature, ca.period_start, ca.period_end, ca.basis, cal.amount, cal.share_pct, cal.basis_value
     FROM cost_allocation_lines cal JOIN cost_allocations ca ON ca.id=cal.allocation_id
     WHERE cal.animal_id=? ORDER BY ca.period_end DESC`
  ).bind(id).all<any>()

  const feeds = await db.prepare(
    `SELECT fc.feed_date, fi.name, fa.qty, fa.amount, fa.basis_value, fa.basis
     FROM feed_consumption_allocations fa
     JOIN feed_consumptions fc ON fc.id=fa.consumption_id
     JOIN feed_items fi ON fi.id=fc.feed_item_id
     WHERE fa.animal_id=? ORDER BY fc.feed_date DESC LIMIT 40`
  ).bind(id).all<any>()

  const treats = await db.prepare(
    `SELECT * FROM treatments WHERE animal_id=? ORDER BY start_date DESC`
  ).bind(id).all<any>()

  const vaccs = await db.prepare(
    `SELECT * FROM vaccinations WHERE animal_id=? ORDER BY scheduled_date DESC`
  ).bind(id).all<any>()

  const events = await db.prepare(
    `SELECT * FROM animal_events WHERE animal_id=? ORDER BY event_date DESC, id DESC LIMIT 40`
  ).bind(id).all<any>()

  const journals = await db.prepare(
    `SELECT je.entry_no, je.entry_date, je.description, jl.debit, jl.credit, ac.code, ac.name AS acct
     FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id
     JOIN accounts ac ON ac.id=jl.account_id
     WHERE jl.animal_id=? AND je.status!='void' ORDER BY je.entry_date DESC, je.id DESC LIMIT 60`
  ).bind(id).all<any>()

  const iw = num(a.initial_weight)
  const cw = wRows.length ? num(wRows[wRows.length - 1].weight) : iw
  const gain = r2(Math.max(0, cw - iw))
  const start = a.arrival_date || a.purchase_date
  const end = a.exit_date || today()
  const days = Math.max(1, daysBetween(start, end))
  const adg = r2(gain / days)
  const target = num(a.target_weight, 450)
  const progress = Math.min(100, (cw / target) * 100)
  const costPerKg = cw > 0 ? r2(cost / cw) : 0
  const costPerKgGain = gain > 0 ? r2(cost / gain) : 0
  const lastPrice = await db.prepare(`SELECT price_per_kg FROM sale_invoices ORDER BY invoice_date DESC LIMIT 1`).first<any>()
  const mktPrice = num(lastPrice?.price_per_kg, 245)
  const expectedValue = r2(target * mktPrice)
  const expectedProfit = r2(expectedValue - cost)

  const weightChart = wRows.length
    ? `<div class="spark" style="height:120px;gap:3px;align-items:stretch">
        ${wRows.map((w: any) => {
          const h = Math.max(6, (num(w.weight) / Math.max(target, cw)) * 100)
          return `<span title="${esc(w.weigh_date)}: ${fmtNum(w.weight)} kg" style="height:${h}%;background:linear-gradient(180deg,var(--ok),rgba(47,191,113,.3))"></span>`
        }).join('')}
      </div>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--txt3);margin-top:6px">
        <span>${esc(wRows[0]?.weigh_date)} · ${fmtNum(wRows[0]?.weight)} kg</span>
        <span>${esc(wRows[wRows.length - 1]?.weigh_date)} · ${fmtNum(cw)} kg</span>
      </div>`
    : '<div class="empty">No weigh-ins recorded.</div>'

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Current weight', kg(cw, 0), { tone: 'info', sub: `Purchased at ${fmtNum(iw, 0)} kg · target ${fmtNum(target, 0)} kg` })}
    ${kpi('Average daily gain', fmtNum(adg, 2) + ' kg', { tone: adg >= 1.1 ? 'ok' : adg >= 0.8 ? 'warn' : 'bad', sub: `${fmtNum(gain, 1)} kg total over ${days} days` })}
    ${kpi('Accumulated cost', money(cost), { tone: 'gold', sub: 'Capitalised to account 1300' })}
    ${kpi('Cost per kg (live)', money(costPerKg), { sub: `Cost per kg gain: ${money(costPerKgGain)}` })}
    ${kpi('Expected sale value', money(expectedValue), { tone: 'info', sub: `At ${money(mktPrice, 0)}/kg (last market price)` })}
    ${kpi('Expected profit', money(expectedProfit), { tone: expectedProfit >= 0 ? 'ok' : 'bad', sub: 'Before selling expenses' })}
  </div>

  <div class="section-title">Weight development</div>
  ${card('', `
    <div style="margin-bottom:12px">
      <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--txt3);margin-bottom:5px">
        <span>Progress to target weight</span><span>${pct(progress)}</span>
      </div>
      ${bar(progress, progress >= 90 ? 'ok' : progress >= 60 ? 'info' : 'warn')}
    </div>
    ${weightChart}
  `)}

  <div class="grid-23">
    ${card('Individual financial ledger', `
      ${table(['Cost component', 'Amount'], comps.map((r: any) => [
        `<span class="muted">${esc(compLabel[r.src] || r.src)}</span>`,
        `<span class="ta-r">${money(r.amt)}</span>`,
      ]).concat([[`<strong>Total accumulated cost</strong>`, `<strong class="ta-r">${money(cost)}</strong>`]]), { align: [1] })}
      <div style="padding:12px 16px">
        <p class="hint">This is the animal's actual cost: purchase + direct expenses + allocated shared expenses. It is the figure used for profit on sale and for the live herd valuation on the balance sheet.</p>
      </div>
    `, { cls: 'flush' })}

    ${card('Animal identity', `
      <dl class="dl">
        <dt>Animal ID</dt><dd class="mono">${esc(a.animal_code)}</dd>
        <dt>Ear tag</dt><dd class="mono">${esc(a.ear_tag || '—')}</dd>
        <dt>Barcode</dt><dd class="mono">${esc(a.barcode || '—')}</dd>
        <dt>Breed</dt><dd>${esc(a.breed || '—')}</dd>
        <dt>Sex</dt><dd>${esc(a.sex || '—')}</dd>
        <dt>Status</dt><dd>${statusBadge(a.status)}</dd>
        <dt>Health</dt><dd>${healthBadge(a.health_status)}</dd>
        <dt>Batch</dt><dd class="mono">${esc(a.batch_code || '—')}</dd>
        <dt>Barn / Pen</dt><dd>${esc(a.barn_code || '—')} ${a.pen ? '/ ' + esc(a.pen) : ''}</dd>
        <dt>Supplier</dt><dd>${esc(a.supplier_name || '—')}</dd>
        <dt>Purchased</dt><dd>${esc(a.purchase_date || '—')}</dd>
        <dt>Arrived</dt><dd>${esc(a.arrival_date || '—')}</dd>
        ${a.exit_date ? `<dt>Exited</dt><dd>${esc(a.exit_date)}</dd>` : ''}
        <dt>Days on feed</dt><dd>${fmtNum(days, 0)} days</dd>
        <dt>Purchase price</dt><dd>${money(num(a.purchase_cost))} @ ${money(num(a.purchase_price_per_kg))}/kg</dd>
        <dt>Transport</dt><dd>${money(num(a.transport_cost))}</dd>
        <dt>Other acquisition</dt><dd>${money(num(a.other_acq_cost))}</dd>
      </dl>
      ${a.initial_condition ? `<p class="hint" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line)"><strong>Receiving inspection:</strong> ${esc(a.initial_condition)}</p>` : ''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px;padding-top:14px;border-top:1px solid var(--line)">
        <a class="btn btn-sm" href="/weights?animal=${id}">+ Weigh-in</a>
        <a class="btn btn-sm" href="/vet/treatment?animal=${id}">+ Treatment</a>
        ${a.status !== 'sold' && a.status !== 'dead' ? `<a class="btn btn-sm" href="/sales/new?animal=${id}">Sell animal</a>` : ''}
        ${a.status !== 'sold' && a.status !== 'dead' ? `<a class="btn btn-sm btn-danger" href="/animals/${id}/mortality">Record death</a>` : ''}
      </div>
    `)}
  </div>

  <div class="section-title">Weight records</div>
  ${card('', table(['Date', 'Weight', 'Change', 'Days', 'ADG', 'Method', 'Notes'],
    wRows.map((w: any, i: number) => {
      const prev = i > 0 ? num(wRows[i - 1].weight) : null
      const diff = prev !== null ? r2(num(w.weight) - prev) : null
      const dd = prev !== null ? Math.max(1, daysBetween(wRows[i - 1].weigh_date, w.weigh_date)) : 0
      return [
        `<span class="mono">${esc(w.weigh_date)}</span>`,
        `<span class="ta-r">${fmtNum(w.weight)} kg</span>`,
        diff === null ? '<span class="muted ta-r">—</span>' : `<span class="ta-r ${diff < 0 ? 'neg' : ''}">${diff > 0 ? '+' : ''}${fmtNum(diff)} kg</span>`,
        dd ? `<span class="ta-r muted">${dd}d</span>` : '<span class="muted">—</span>',
        dd && diff !== null ? `<span class="ta-r">${fmtNum(r2(diff / dd), 2)}</span>` : '<span class="muted">—</span>',
        `<span class="muted">${esc(w.method || 'scale')}</span>`,
        `<span class="muted">${esc(w.notes || '')}</span>`,
      ]
    }), { empty: 'No weigh-ins recorded.', align: [1, 2, 3, 4] })
  , { cls: 'flush' })}

  <div class="grid-2">
    ${card('Overhead allocations', table(['Allocation', 'Nature', 'Period', 'Basis', 'Share', 'Amount'],
      (allocs.results || []).map((r: any) => [
        `<span class="mono">${esc(r.alloc_no)}</span>`,
        esc(r.cost_nature),
        `<span class="muted">${esc(r.period_start)} → ${esc(r.period_end)}</span>`,
        esc(r.basis),
        `<span class="ta-r">${pct(r.share_pct)}</span>`,
        `<span class="ta-r">${money(r.amount)}</span>`,
      ]), { empty: 'No overhead allocations yet.', align: [4, 5] })
    , { cls: 'flush' })}

    ${card('Feed allocations', table(['Date', 'Feed', 'Qty', 'Amount'],
      (feeds.results || []).map((r: any) => [
        `<span class="mono">${esc(r.feed_date)}</span>`,
        esc(r.name),
        `<span class="ta-r">${fmtNum(r.qty, 1)} kg</span>`,
        `<span class="ta-r">${money(r.amount)}</span>`,
      ]), { empty: 'No feed allocations yet.', align: [2, 3] })
    , { cls: 'flush' })}
  </div>

  <div class="grid-2">
    ${card('Veterinary history', table(['Type', 'Name', 'Date', 'Status', 'Cost'],
      [
        ...(treats.results || []).map((t: any) => [
          `<span class="badge b-warn">Treatment</span>`,
          `<span title="${esc(t.diagnosis || '')}">${esc(t.medicine_name || t.complaint || 'Treatment')}</span>`,
          `<span class="mono">${esc(t.start_date)}</span>`,
          `<span class="muted">${esc(t.outcome || t.status)}</span>`,
          `<span class="ta-r">${money(t.cost)}</span>`,
        ]),
        ...(vaccs.results || []).map((v: any) => [
          `<span class="badge b-info">Vaccination</span>`,
          esc(v.vaccine_name),
          `<span class="mono">${esc(v.done_date || v.scheduled_date)}</span>`,
          `<span class="muted">${esc(v.status)}</span>`,
          `<span class="ta-r">${money(v.cost)}</span>`,
        ]),
      ], { empty: 'No veterinary records.', align: [4] })
    , { cls: 'flush' })}

    ${card('Lifecycle events', table(['Date', 'Event', 'Detail'],
      (events.results || []).map((e: any) => [
        `<span class="mono">${esc(e.event_date)}</span>`,
        `<span>Tone: ${esc(e.event_type)}</span>`.replace('Tone: ', ''),
        `<span class="muted">${esc(e.notes || (e.to_status ? statusLabel(e.to_status) : ''))}</span>`,
      ]), { empty: 'No events.', })
    , { cls: 'flush' })}
  </div>

  ${card('Journal entries affecting this animal', table(['Entry', 'Date', 'Account', 'Description', 'Debit', 'Credit'],
    (journals.results || []).map((j: any) => [
      `<span class="mono muted">${esc(j.entry_no)}</span>`,
      `<span class="mono">${esc(j.entry_date)}</span>`,
      `<span class="mono">${esc(j.code)}</span> <span class="muted">${esc(j.acct)}</span>`,
      `<span class="muted">${esc(j.description || '')}</span>`,
      `<span class="ta-r ledger-dr">${num(j.debit) ? money(j.debit) : ''}</span>`,
      `<span class="ta-r ledger-cr">${num(j.credit) ? money(j.credit) : ''}</span>`,
    ]), { empty: 'No ledger entries.', align: [4, 5] })
  , { cls: 'flush' })}
  <p class="hint">Full audit trail. Net of these lines = ${money(cost)}, which agrees with the accumulated cost above.</p>
  `

  return c.html(layout({
    title: `Animal ${a.animal_code}`,
    subtitle: `${a.breed || 'Unknown breed'} · ${statusLabel(a.status)} · ${fmtNum(days, 0)} days on feed`,
    active: '/animals',
    actions: `<a class="btn" href="/animals">← All animals</a>`,
    body,
  }))
})

// ---------------- MORTALITY ----------------
app.get('/:id/mortality', async (c) => {
  const a = await c.env.DB.prepare(`SELECT * FROM animals WHERE id=?`).bind(Number(c.req.param('id'))).first<any>()
  if (!a) return c.notFound()
  const cost = await animalCost(c.env.DB, a.id)
  const form = `<form method="post" action="/animals/${a.id}/mortality">
    <div class="error-box">This will mark <strong>${esc(a.animal_code)}</strong> as dead and write off its accumulated cost of <strong>${money(cost)}</strong> to Mortality &amp; Loss (5010). This action cannot be undone.</div>
    ${fields(`
      ${dateInput('death_date', 'Date of death', today())}
      ${input({ name: 'cause', label: 'Cause of death', placeholder: 'Diagnosed or suspected cause' })}
      ${input({ name: 'vet_name', label: 'Attending veterinarian' })}
      ${select({ name: 'disposal', label: 'Disposal method', options: [
        { value: 'Buried on-site', label: 'Buried on-site' },
        { value: 'Licensed renderer', label: 'Licensed renderer' },
        { value: 'Veterinary authority', label: 'Veterinary authority' },
      ] })}
      ${moneyInput('salvage_value', 'Salvage / insurance proceeds (EGP)')}
    `)}
    ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
    ${actions('Confirm death &amp; write off', `/animals/${a.id}`, 'Cancel')}
  </form>`
  return c.html(layout({
    title: `Record death — ${a.animal_code}`, active: '/animals',
    body: card('', form),
  }))
})

app.post('/:id/mortality', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const b = await body(c)
  try {
    await recordMortality(db, {
      animalId: id, deathDate: b.death_date || today(), cause: b.cause,
      vetName: b.vet_name, disposal: b.disposal, salvageValue: n(b.salvage_value),
      notes: b.notes,
    })
    return c.redirect(`/animals/${id}?ok=${encodeURIComponent('Death recorded and cost written off.')}`)
  } catch (e: any) {
    return c.redirect(`/animals/${id}/mortality?err=${encodeURIComponent(e.message)}`)
  }
})

export default app
