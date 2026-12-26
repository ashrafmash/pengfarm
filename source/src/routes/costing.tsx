import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, pct, LIVE_SQL } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox, monthRange } from '../lib/ui'
import { A } from '../lib/coa'
import { runAllocation, eligibleAnimals } from '../lib/services'
import { accountBalance } from '../lib/posting'
import { incomeStatement } from '../lib/reports'

const app = new Hono<Env>()

const NATURES = [
  { value: 'labor', label: 'Labour & wages' },
  { value: 'utilities', label: 'Utilities (electricity, water)' },
  { value: 'rent', label: 'Rent / land lease' },
  { value: 'maintenance', label: 'Maintenance & repairs' },
  { value: 'security', label: 'Security' },
  { value: 'admin', label: 'General administration' },
  { value: 'depreciation', label: 'Depreciation' },
  { value: 'batch_vet', label: 'Batch veterinary visit' },
  { value: 'shared_transport', label: 'Shared transport' },
  { value: 'other', label: 'Other overhead' },
]

const BASES = [
  { value: 'animal_days', label: 'By animal-days on feed' },
  { value: 'weight', label: 'By current live weight' },
  { value: 'count', label: 'By animal count (equal)' },
  { value: 'initial_weight', label: 'By initial purchase weight' },
  { value: 'batch', label: 'Batch-level (spread across batch)' },
]

app.get('/', async (c) => {
  const db = c.env.DB
  const range = monthRange(c.req.query('month'))

  const allocations = await db.prepare(
    `SELECT ca.*, je.entry_no, COUNT(cal.id) AS lines, COALESCE(SUM(cal.amount),0) AS allocated
     FROM cost_allocations ca
     LEFT JOIN journal_entries je ON je.id=ca.entry_id
     LEFT JOIN cost_allocation_lines cal ON cal.allocation_id=ca.id
     GROUP BY ca.id ORDER BY ca.period_end DESC, ca.id DESC LIMIT 50`
  ).all<any>()

  const pool = await accountBalance(db, A.OVERHEAD) // unallocated overhead sitting in 1900
  const totalAllocated = await db.prepare(
    `SELECT COALESCE(SUM(amount),0) AS t FROM cost_allocations`
  ).first<any>()

  // cost structure %s from current-period P&L
  const is = await incomeStatement(db, range.from, range.to)
  const feedCost = await db.prepare(
    `SELECT COALESCE(SUM(total_cost),0) AS c FROM feed_consumptions WHERE feed_date>=? AND feed_date<=?`
  ).bind(range.from, range.to).first<any>()
  const vetCost = await db.prepare(
    `SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS c FROM journal_lines jl
     JOIN accounts ac ON ac.id=jl.account_id JOIN journal_entries je ON je.id=jl.entry_id
     WHERE ac.code=? AND je.source_type='vet' AND je.status!='void' AND je.entry_date>=? AND je.entry_date<=?`
  ).bind(A.LIVESTOCK, range.from, range.to).first<any>()

  const totalProdCost = r2(num(feedCost?.c) + num(vetCost?.c) + num(totalAllocated?.t))
  const feedPct = totalProdCost > 0 ? r2((num(feedCost?.c) / totalProdCost) * 100) : 0
  const vetPct = totalProdCost > 0 ? r2((num(vetCost?.c) / totalProdCost) * 100) : 0
  const ohPct = totalProdCost > 0 ? r2((num(totalAllocated?.t) / totalProdCost) * 100) : 0

  const [batches] = await Promise.all([
    db.prepare(`SELECT id,code FROM batches WHERE status='open' ORDER BY code`).all<any>(),
  ])

  // preview eligible animals count for the chosen period
  const previewAnimals = await eligibleAnimals(db, 'batch', null, range.from, range.to)

  const allocRows = (allocations.results || []).map((a: any) => [
    `<span class="mono">${esc(a.alloc_no)}</span>`,
    `<span class="muted">${esc(a.period_start)} → ${esc(a.period_end)}</span>`,
    `<span class="pill">${esc(a.cost_nature.replace(/_/g, ' '))}</span>`,
    `<span class="muted">${esc(a.basis.replace(/_/g, ' '))}</span>`,
    `<span class="ta-r">${fmtNum(a.animals_count, 0)}</span>`,
    `<span class="ta-r">${money(a.amount)}</span>`,
    `<span class="ta-r">${money(a.allocated)}</span>`,
    `<span class="mono muted">${esc(a.entry_no || '—')}</span>`,
  ])

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Allocated to date', money(num(totalAllocated?.t)), { icon: '⚖', tone: 'gold', sub: 'Overheads capitalised into animals' })}
    ${kpi('Unallocated overhead', money(pool), { tone: Math.abs(pool) > 1 ? 'warn' : 'ok', sub: 'Account 1900 — should be nil at period end' })}
    ${kpi('Feed share of cost', pct(feedPct), { tone: 'info', sub: money(num(feedCost?.c)) })}
    ${kpi('Veterinary share', pct(vetPct), { tone: 'info', sub: money(num(vetCost?.c)) })}
    ${kpi('Overhead share', pct(ohPct), { tone: 'info', sub: money(num(totalAllocated?.t)) })}
    ${kpi('Eligible animals', fmtNum(previewAnimals.length, 0), { sub: `In period ${range.label}` })}
  </div>

  <div class="grid-23">
    ${card('Run a cost allocation', `<form method="post" action="/costing/run">
      ${fields(`
        ${dateInput('period_start', 'Period start', range.from)}
        ${dateInput('period_end', 'Period end', range.to)}
        ${select({ name: 'cost_nature', label: 'Cost nature', options: NATURES, required: true })}
        ${moneyInput('amount', 'Amount to allocate (EGP)', undefined, true)}
        ${select({ name: 'basis', label: 'Allocation basis', options: BASES, required: true })}
        ${select({ name: 'batch_id', label: 'Restrict to batch', options: [
          { value: '', label: 'All live animals' }, ...(batches.results || []).map((b: any) => ({ value: b.id, label: b.code })),
        ], hint: 'Leave blank to allocate across the whole herd.' })}
      `)}
      ${fields(textarea({ name: 'notes', label: 'Audit note', hint: 'Saved against the allocation for audit purposes.' }), true)}
      <div class="ok-box" style="margin-top:6px">
        Posts one balanced journal entry: overhead control is credited once, and every eligible animal's cost ledger is debited its share.
        Animals sold or dead before the period end receive no share for the days after exit.
      </div>
      ${actions('Run allocation')}
    </form>`)}

    ${card('Allocation rules enforced', `
      <ul style="margin:0;padding-left:18px;line-height:1.85;font-size:12.5px;color:var(--txt2)">
        <li><strong>No duplicates.</strong> One allocation per period + cost nature + basis combination.</li>
        <li><strong>No post-exit allocation.</strong> Sold or dead animals are excluded from the period after exit.</li>
        <li><strong>Exact reconciliation.</strong> The sum of allocated shares always equals the posted amount.</li>
        <li><strong>Capital, not expense.</strong> Capex never lands in operating overhead.</li>
        <li><strong>Full audit trail.</strong> Each line stores its driver value and share percentage.</li>
      </ul>
      <p class="hint" style="margin-top:16px">Bases: animal-days weighs by how long each animal was actually on feed; live weight favours heavier animals (they eat more); count splits equally.</p>
    `)}
  </div>

  ${card('Allocation history', table(
    ['Allocation', 'Period', 'Cost nature', 'Basis', 'Animals', 'Amount', 'Allocated', 'Journal'],
    allocRows, { empty: 'No allocations run yet.', align: [4, 5, 6] }
  ), { cls: 'flush' })}

  <div class="section-title">Cost per animal / per kg / per batch</div>
  ${card('', table(['Measure', 'Current value', 'How it is calculated'], [
    ['Cost per animal (herd average)', money(r2((await db.prepare(
      `SELECT COALESCE(AVG(x.c),0) AS a FROM (SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS c FROM journal_lines jl
       JOIN accounts ac ON ac.id=jl.account_id WHERE ac.code=? AND jl.animal_id IS NOT NULL
       AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void') GROUP BY jl.animal_id) x`
    ).bind(A.LIVESTOCK).first<any>())?.a || 0), 0), 'Total accumulated cost ÷ live head count'],
    ['Feed cost as % of production cost', pct(feedPct), 'Feed ÷ (feed + vet + overhead)'],
    ['Veterinary cost as % of production cost', pct(vetPct), 'Vet ÷ (feed + vet + overhead)'],
    ['Overhead as % of production cost', pct(ohPct), 'Allocated overhead ÷ total production cost'],
  ]), { cls: 'flush' })}

  <p class="hint">Cost accounting principle used here: purchase, feed, veterinary and allocated overhead all capitalise into the animal (account 1300). The cost only becomes an expense when the animal is sold (COGS 5000) or dies (Mortality 5010). This keeps the balance sheet honest and lets you compare an animal's accumulated cost against its market value at any moment.</p>
  `
  return c.html(layout({
    title: 'Cost Allocation', active: '/costing',
    subtitle: 'Distribute shared and indirect costs to individual animals with a full audit trail',
    body,
  }))
})

app.post('/run', async (c) => {
  const b = await body(c)
  try {
    const res = await runAllocation(c.env.DB, {
      periodStart: b.period_start, periodEnd: b.period_end,
      costNature: b.cost_nature, amount: n(b.amount),
      basis: b.basis as any,
      batchId: b.batch_id ? Number(b.batch_id) : null,
      notes: b.notes,
    })
    return c.redirect(`/costing?ok=${encodeURIComponent(`Allocated ${money(n(b.amount))} across ${res.lines - 1} animals (entry ${res.entryId}).`)}`)
  } catch (e: any) {
    return c.redirect(`/costing?err=${encodeURIComponent(e.message)}`)
  }
})

export default app
