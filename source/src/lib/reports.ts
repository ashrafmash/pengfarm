// ============================================================
// REPORTING ENGINE — everything derived from journal_lines
// ============================================================
import { A } from './coa'
import { r2, daysBetween, num, today, LIVE_SQL } from './util'

export type DB = D1Database

const NOT_VOID = `jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')`
// A closing entry zeroes the nominal accounts at a period boundary. It is a
// bookkeeping action, not trade, so no statement counts it as activity.
const NOT_CLOSE = `jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE source_type='close')`

// ---------- account balances grouped ----------
export async function balancesByCode(db: DB, codes: string[], from?: string, to?: string): Promise<Map<string, number>> {
  const ph = codes.map(() => '?').join(',')
  let sql = `SELECT a.code AS code, COALESCE(SUM(jl.debit-jl.credit),0) AS bal
             FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id
             WHERE a.code IN (${ph}) AND ${NOT_VOID} AND ${NOT_CLOSE}`
  const b: any[] = [...codes]
  if (from) { sql += ` AND jl.entry_date>=?`; b.push(from) }
  if (to) { sql += ` AND jl.entry_date<=?`; b.push(to) }
  sql += ` GROUP BY a.code`
  const rows = await db.prepare(sql).bind(...b).all<any>()
  const m = new Map<string, number>()
  for (const r of rows.results || []) m.set(r.code, r2(r.bal))
  return m
}

// ---------- income statement ----------
export interface IS {
  revenueCattle: number; revenueOther: number; otherIncome: number; totalRevenue: number
  cogs: number; mortality: number; grossProfit: number
  gae: number; selling: number; depreciation: number; totalOpex: number
  operatingProfit: number; interest: number; netProfit: number
}

export async function incomeStatement(db: DB, from: string, to: string): Promise<IS> {
  const m = await balancesByCode(db, [A.REV_CATTLE, A.REV_OTHER, A.REV_MISC, A.COGS, A.MORTALITY, A.GAE, A.SELLING, A.DEP_EXP, A.INTEREST], from, to)
  // revenue accounts are credit balances => negate
  const revC = -num(m.get(A.REV_CATTLE))
  const revO = -num(m.get(A.REV_OTHER))
  const revM = -num(m.get(A.REV_MISC))
  const cogs = num(m.get(A.COGS))
  const mort = num(m.get(A.MORTALITY))
  const gae = num(m.get(A.GAE))
  const sell = num(m.get(A.SELLING))
  const dep = num(m.get(A.DEP_EXP))
  const int = num(m.get(A.INTEREST))
  const totalRevenue = r2(revC + revO + revM)
  const grossProfit = r2(totalRevenue - cogs - mort)
  const totalOpex = r2(gae + sell + dep)
  const operatingProfit = r2(grossProfit - totalOpex)
  const netProfit = r2(operatingProfit - int)
  return {
    revenueCattle: r2(revC), revenueOther: r2(revO), otherIncome: r2(revM), totalRevenue,
    cogs, mortality: mort, grossProfit, gae, selling: sell, depreciation: dep, totalOpex,
    operatingProfit, interest: int, netProfit,
  }
}

// ---------- balance sheet ----------
export interface BS {
  cash: number; ar: number; feedInv: number; medInv: number; livestock: number; unallocated: number
  fixedNet: number; totalAssets: number
  ap: number; loans: number; totalLiabilities: number
  capital: number; drawings: number; retained: number; totalEquity: number
  balanced: boolean; diff: number
}

export async function balanceSheet(db: DB, asOf: string): Promise<BS> {
  const m = await balancesByCode(
    db,
    // Every account a posting can land on has to be here. 1030, 1110 and 2010
    // arrived with the cheques and wages work in 6.3 and were left out, so a
    // farm holding a cheque saw a balance sheet that did not add up (and the
    // dashboard's "out of balance" alert) even though the ledger itself balanced.
    [A.CASH, A.BANK, A.PETTY, A.CHEQUES_IN, A.AR, A.EMP_ADV, A.FEED_INV, A.MED_INV,
     A.LIVESTOCK, A.OVERHEAD,
     A.FA_EQ, A.FA_BLD, A.ACC_DEP, A.AP, A.CHEQUES_OUT, A.LOANS, A.ACCRUED, A.ADVANCES,
     A.CAPITAL, A.PARTNER, A.DRAWINGS, A.RETAINED,
     A.REV_CATTLE, A.REV_OTHER, A.REV_MISC, A.COGS, A.MORTALITY, A.GAE, A.SELLING, A.DEP_EXP, A.INTEREST],
    undefined, asOf
  )
  const cash = r2(num(m.get(A.CASH)) + num(m.get(A.BANK)) + num(m.get(A.PETTY)))
  // A cheque in hand is money owed to the farm, and an advance to a worker is
  // money owed by the worker: both are receivables, both were missing before.
  const ar = r2(num(m.get(A.AR)) + num(m.get(A.CHEQUES_IN)) + num(m.get(A.EMP_ADV)))
  const feedInv = num(m.get(A.FEED_INV))
  const medInv = num(m.get(A.MED_INV))
  const livestock = num(m.get(A.LIVESTOCK))
  const unallocated = num(m.get(A.OVERHEAD))
  const fixedGross = r2(num(m.get(A.FA_EQ)) + num(m.get(A.FA_BLD)))
  const accDep = r2(-num(m.get(A.ACC_DEP)))
  const fixedNet = r2(fixedGross - accDep)
  const totalAssets = r2(cash + ar + feedInv + medInv + livestock + unallocated + fixedNet)

  // A post-dated cheque the farm issued is money it owes, the same as a payable.
  const ap = r2(-num(m.get(A.AP)) - num(m.get(A.CHEQUES_OUT)))
  const loans = r2(-num(m.get(A.LOANS)))
  const accrued = r2(-num(m.get(A.ACCRUED)))
  const advances = r2(-num(m.get(A.ADVANCES)))
  const totalLiabilities = r2(ap + loans + accrued + advances)

  const capital = r2(-num(m.get(A.CAPITAL)) - num(m.get(A.PARTNER)))
  const drawings = num(m.get(A.DRAWINGS))
  // earnings to date = -(revenue) - expenses  (all P&L accounts)
  const revTotal = -r2(num(m.get(A.REV_CATTLE)) + num(m.get(A.REV_OTHER)) + num(m.get(A.REV_MISC)))
  const expTotal = r2(num(m.get(A.COGS)) + num(m.get(A.MORTALITY)) + num(m.get(A.GAE)) + num(m.get(A.SELLING)) + num(m.get(A.DEP_EXP)) + num(m.get(A.INTEREST)))
  const retained = r2(revTotal - expTotal)
  const totalEquity = r2(capital - drawings + retained)

  const diff = r2(totalAssets - (totalLiabilities + totalEquity))
  return {
    cash, ar, feedInv, medInv, livestock, unallocated, fixedNet, totalAssets,
    ap, loans, totalLiabilities, capital, drawings, retained, totalEquity,
    balanced: Math.abs(diff) < 1, diff,
  }
}

// ---------- trial balance ----------
export async function trialBalanceRows(db: DB, asOf?: string) {
  // A voided entry has no financial effect, and every other balance in the
  // program already skips it. This query did not, so a reversal left the trial
  // balance showing both the original and the correction — the one report an
  // accountant checks first was the one that lied. Proved while testing invoice
  // cancellation: after voiding a 7,500 sale the trial balance still showed the
  // 7,500 of revenue, while the balance sheet and the income statement had
  // already dropped it.
  let sql = `SELECT a.code, a.name, a.type, a.subtype,
               COALESCE(SUM(jl.debit),0) AS dr, COALESCE(SUM(jl.credit),0) AS cr
             FROM accounts a
             LEFT JOIN journal_lines jl ON jl.account_id=a.id ${asOf ? 'AND jl.entry_date<=?' : ''}
               AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')
             WHERE 1=1
             GROUP BY a.id ORDER BY a.code`
  const st = db.prepare(sql)
  const rows = asOf ? await st.bind(asOf).all<any>() : await st.all<any>()
  return (rows.results || [])
    .map((r: any) => ({ ...r, dr: r2(r.dr), cr: r2(r.cr), bal: r2(r.dr - r.cr) }))
    .filter((r: any) => r.dr !== 0 || r.cr !== 0)
}

// ---------- cash flow (derived from journal, cash accounts only) ----------
export interface CashFlow {
  opening: number; receipts: number; payments: number; closing: number
  operating: number; investing: number; financing: number
  byCategory: { category: string; amount: number }[]
}

export async function cashFlow(db: DB, from: string, to: string): Promise<CashFlow> {
  const opening = await cashBalanceBefore(db, from)
  const rows = await db.prepare(
    `SELECT jl.debit, jl.credit, je.source_type, COALESCE(t.category, je.source_type) AS cat
     FROM journal_lines jl
     JOIN accounts a ON a.id=jl.account_id AND a.is_cash=1
     JOIN journal_entries je ON je.id=jl.entry_id
     LEFT JOIN transactions t ON t.entry_id=jl.entry_id
     WHERE jl.entry_date>=? AND jl.entry_date<=? AND je.status!='void'`
  ).bind(from, to).all<any>()

  let receipts = 0, payments = 0, operating = 0, investing = 0, financing = 0
  const catMap = new Map<string, number>()
  for (const r of rows.results || []) {
    const d = r2(num(r.debit)), c = r2(num(r.credit))
    receipts = r2(receipts + d)
    payments = r2(payments + c)
    const net = r2(d - c)
    const kind = classifyCash(r.cat || r.source_type)
    if (kind === 'investing') investing = r2(investing + net)
    else if (kind === 'financing') financing = r2(financing + net)
    else operating = r2(operating + net)
    const key = r.cat || r.source_type
    catMap.set(key, r2((catMap.get(key) || 0) + net))
  }
  return {
    opening, receipts, payments, closing: r2(opening + receipts - payments),
    operating, investing, financing,
    byCategory: [...catMap.entries()].map(([category, amount]) => ({ category, amount })).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
  }
}

function classifyCash(cat: string): 'operating' | 'investing' | 'financing' {
  if (['equipment_purchase', 'equipment', 'asset'].includes(cat)) return 'investing'
  if (['capital_injection', 'partner_contribution', 'loan_received', 'loan_repayment', 'interest_paid', 'owner_withdrawal', 'partner_withdrawal'].includes(cat)) return 'financing'
  if (['sale', 'purchase', 'feed', 'vet', 'allocation', 'mortality', 'txn'].includes(cat)) return 'operating'
  return 'operating'
}

export async function cashBalanceBefore(db: DB, date: string): Promise<number> {
  const r = await db.prepare(
    `SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS bal FROM journal_lines jl
     JOIN accounts a ON a.id=jl.account_id AND a.is_cash=1
     JOIN journal_entries je ON je.id=jl.entry_id
     WHERE jl.entry_date<? AND je.status!='void'`
  ).bind(date).first<any>()
  return r2(r?.bal ?? 0)
}

// ---------- operational KPIs ----------
export interface OpsKpis {
  activeAnimals: number; totalAnimals: number; popStart: number
  purchasedThisMonth: number; soldThisMonth: number
  avgPurchaseWeight: number; avgCurrentWeight: number; adg: number
  mortalityTotal: number; mortalityRate: number
  sick: number; vaccinationsDue: number; vaccinationsOverdue: number
  nearTarget: number; avgCycleDays: number
  totalWeightGain: number; totalKgSold: number
  feedStockKg: number; feedValue: number
}

export async function opsKpis(db: DB, monthFrom: string, monthTo: string): Promise<OpsKpis> {
  const live = await db.prepare(`SELECT COUNT(*) AS n, COALESCE(AVG(initial_weight),0) AS aw FROM animals WHERE status IN ${LIVE_SQL}`).first<any>()
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM animals`).first<any>()
  const purch = await db.prepare(`SELECT COUNT(*) AS n FROM animals WHERE purchase_date>=? AND purchase_date<=?`).bind(monthFrom, monthTo).first<any>()
  const sold = await db.prepare(`SELECT COUNT(*) AS n FROM animals WHERE status='sold' AND exit_date>=? AND exit_date<=?`).bind(monthFrom, monthTo).first<any>()
  const dead = await db.prepare(`SELECT COUNT(*) AS n FROM animals WHERE status='dead'`).first<any>()
  const sick = await db.prepare(`SELECT COUNT(*) AS n FROM animals WHERE status IN ${LIVE_SQL} AND health_status IN ('sick','critical')`).first<any>()
  const vDue = await db.prepare(`SELECT COUNT(*) AS n FROM vaccinations WHERE status IN ('due','overdue','scheduled') AND scheduled_date<=?`).bind(monthTo).first<any>()
  const vOver = await db.prepare(`SELECT COUNT(*) AS n FROM vaccinations WHERE status!='completed' AND status!='cancelled' AND scheduled_date<?`).bind(today()).first<any>()

  const cur = await db.prepare(
    `SELECT a.id, a.initial_weight,
      COALESCE((SELECT w.weight FROM weight_records w WHERE w.animal_id=a.id ORDER BY w.weigh_date DESC, w.id DESC LIMIT 1), a.initial_weight) AS cw,
      a.arrival_date, a.purchase_date, a.target_weight
     FROM animals a WHERE a.status IN ${LIVE_SQL}`
  ).all<any>()

  let sumW = 0, sumGain = 0, sumDays = 0, nearTarget = 0, cnt = 0
  for (const r of cur.results || []) {
    const cw = num(r.cw), iw = num(r.initial_weight)
    sumW += cw
    sumGain += Math.max(0, cw - iw)
    const start = r.arrival_date || r.purchase_date
    const d = Math.max(1, daysBetween(start, today()))
    sumDays += d
    if (cw >= num(r.target_weight, 450) * 0.95) nearTarget++
    cnt++
  }
  const avgCur = cnt ? sumW / cnt : 0
  const adg = cnt && sumDays ? sumGain / sumDays : 0

  // realised ADG from sold animals
  const soldAgg = await db.prepare(
    `SELECT COALESCE(SUM(sl.weight_kg),0) AS kgA, COUNT(*) AS n FROM sale_invoice_lines sl
     JOIN sale_invoices si ON si.id=sl.invoice_id
     JOIN animals a ON a.id=sl.animal_id
     WHERE si.invoice_date>=? AND si.invoice_date<=?`
  ).bind(monthFrom, monthTo).first<any>()

  const cycle = await db.prepare(
    `SELECT COALESCE(AVG(julianday(exit_date)-julianday(COALESCE(arrival_date,purchase_date))),0) AS d
     FROM animals WHERE status='sold' AND exit_date IS NOT NULL`
  ).first<any>()

  const feedStock = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN move_type='in' THEN qty ELSE -qty END),0) AS q FROM feed_moves`).first<any>()
  const feedVal = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN move_type='in' THEN qty*unit_cost ELSE -qty*unit_cost END),0) AS v FROM feed_moves`).first<any>()

  const activeN = num(live?.n)
  const deadN = num(dead?.n)
  const allEver = Math.max(1, num(total?.n))

  return {
    activeAnimals: activeN, totalAnimals: num(total?.n), popStart: activeN,
    purchasedThisMonth: num(purch?.n), soldThisMonth: num(sold?.n),
    avgPurchaseWeight: r2(num(live?.aw)), avgCurrentWeight: r2(avgCur), adg: r2(adg),
    mortalityTotal: deadN, mortalityRate: r2((deadN / allEver) * 100),
    sick: num(sick?.n), vaccinationsDue: num(vDue?.n), vaccinationsOverdue: num(vOver?.n),
    nearTarget, avgCycleDays: Math.round(num(cycle?.d)),
    totalWeightGain: r2(sumGain), totalKgSold: r2(num(soldAgg?.kgA)),
    feedStockKg: r2(num(feedStock?.q)), feedValue: r2(num(feedVal?.v)),
  }
}

// ---------- per animal rollup ----------
export interface AnimalRow {
  id: number; animal_code: string; ear_tag: string; status: string; health_status: string
  batch_id: number | null; batch_code: string; barn_code: string; breed: string
  initial_weight: number; current_weight: number; target_weight: number
  purchase_date: string; exit_date: string | null; days_on_feed: number
  cost: number; purchase_cost: number; feed_cost: number; vet_cost: number; alloc_cost: number
  adg: number; total_gain: number; cost_per_kg: number; cost_per_kg_gain: number
  sale_revenue: number; profit: number
}

export async function animalRollup(db: DB, where = '1=1', binds: any[] = []): Promise<AnimalRow[]> {
  const rows = await db.prepare(
    `SELECT a.*, b.code AS batch_code, bn.code AS barn_code,
       COALESCE((SELECT w.weight FROM weight_records w WHERE w.animal_id=a.id ORDER BY w.weigh_date DESC, w.id DESC LIMIT 1), a.initial_weight) AS current_weight,
       COALESCE((SELECT SUM(jl.debit-jl.credit) FROM journal_lines jl JOIN accounts ac ON ac.id=jl.account_id
                 WHERE ac.code='${A.LIVESTOCK}' AND jl.animal_id=a.id
                 AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')),0) AS cost,
       COALESCE((SELECT SUM(fa.amount) FROM feed_consumption_allocations fa WHERE fa.animal_id=a.id),0) AS feed_cost,
       COALESCE((SELECT SUM(t.cost) FROM treatments t WHERE t.animal_id=a.id),0) AS vet_cost,
       COALESCE((SELECT SUM(cal.amount) FROM cost_allocation_lines cal WHERE cal.animal_id=a.id),0) AS alloc_cost
     FROM animals a
     LEFT JOIN batches b ON b.id=a.batch_id
     LEFT JOIN barns bn ON bn.id=a.barn_id
     WHERE ${where} ORDER BY a.animal_code`
  ).bind(...binds).all<any>()

  return (rows.results || []).map((r: any) => {
    const iw = num(r.initial_weight)
    const cw = num(r.current_weight)
    const gain = r2(Math.max(0, cw - iw))
    const start = r.arrival_date || r.purchase_date
    const end = r.exit_date || today()
    const days = Math.max(1, daysBetween(start, end))
    const cost = r2(num(r.cost))
    const saleRev = r2(num(r.sale_price_total))
    return {
      id: r.id, animal_code: r.animal_code, ear_tag: r.ear_tag || '', status: r.status, health_status: r.health_status,
      batch_id: r.batch_id, batch_code: r.batch_code || '—', barn_code: r.barn_code || '—', breed: r.breed || '—',
      initial_weight: iw, current_weight: cw, target_weight: num(r.target_weight, 450),
      purchase_date: r.purchase_date, exit_date: r.exit_date, days_on_feed: days,
      cost, purchase_cost: r2(num(r.purchase_cost) + num(r.transport_cost) + num(r.other_acq_cost)),
      feed_cost: r2(num(r.feed_cost)), vet_cost: r2(num(r.vet_cost)), alloc_cost: r2(num(r.alloc_cost)),
      adg: r2(gain / days), total_gain: gain,
      cost_per_kg: cw > 0 ? r2(cost / cw) : 0,
      cost_per_kg_gain: gain > 0 ? r2(cost / gain) : 0,
      sale_revenue: saleRev,
      profit: r.status === 'sold' ? r2(saleRev - cost) : r2(-cost),
    }
  })
}

// ---------- batch rollup ----------
export async function batchRollup(db: DB) {
  const rows = await db.prepare(
    `SELECT b.id, b.code, b.name, b.start_date, b.status,
       (SELECT COUNT(*) FROM animals a WHERE a.batch_id=b.id) AS head,
       (SELECT COUNT(*) FROM animals a WHERE a.batch_id=b.id AND a.status IN ${LIVE_SQL}) AS live_head,
       (SELECT COUNT(*) FROM animals a WHERE a.batch_id=b.id AND a.status='sold') AS sold_head,
       (SELECT COUNT(*) FROM animals a WHERE a.batch_id=b.id AND a.status='dead') AS dead_head,
       (SELECT COALESCE(SUM(jl.debit-jl.credit),0) FROM journal_lines jl JOIN accounts ac ON ac.id=jl.account_id
         WHERE ac.code='${A.LIVESTOCK}' AND jl.batch_id=b.id
         AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')) AS cost,
       (SELECT COALESCE(SUM(sl.amount),0) FROM sale_invoice_lines sl JOIN animals a2 ON a2.id=sl.animal_id WHERE a2.batch_id=b.id) AS revenue,
       (SELECT COALESCE(SUM(sl.cost_released),0) FROM sale_invoice_lines sl JOIN animals a2 ON a2.id=sl.animal_id WHERE a2.batch_id=b.id) AS cost_released
     FROM batches b ORDER BY b.start_date DESC`
  ).all<any>()
  return (rows.results || []).map((r: any) => ({
    id: r.id, code: r.code, name: r.name || r.code, start_date: r.start_date, status: r.status,
    head: num(r.head), liveHead: num(r.live_head), soldHead: num(r.sold_head), deadHead: num(r.dead_head),
    cost: r2(num(r.cost)), revenue: r2(num(r.revenue)), costReleased: r2(num(r.cost_released)),
    profit: r2(num(r.revenue) - num(r.cost_released)),
    mortalityPct: num(r.head) ? r2((num(r.dead_head) / num(r.head)) * 100) : 0,
  }))
}

// ---------- AR / AP aging ----------
export async function arAging(db: DB) {
  const rows = await db.prepare(
    `SELECT c.id, c.name, c.code,
       COALESCE(SUM(CASE WHEN si.invoice_date <= date('now','-60 day') THEN si.net_revenue - si.received_amount ELSE 0 END),0) AS d60,
       COALESCE(SUM(CASE WHEN si.invoice_date <= date('now','-30 day') AND si.invoice_date > date('now','-60 day') THEN si.net_revenue - si.received_amount ELSE 0 END),0) AS d30,
       COALESCE(SUM(CASE WHEN si.invoice_date > date('now','-30 day') THEN si.net_revenue - si.received_amount ELSE 0 END),0) AS dcur,
       COALESCE(SUM(si.net_revenue - si.received_amount),0) AS total
     FROM customers c JOIN sale_invoices si ON si.customer_id=c.id
     WHERE si.status='posted' GROUP BY c.id HAVING total > 0.5 ORDER BY total DESC`
  ).all<any>()
  return (rows.results || []).map((r: any) => ({
    ...r, d60: r2(r.d60), d30: r2(r.d30), dcur: r2(r.dcur), total: r2(r.total),
  }))
}

export async function apAging(db: DB) {
  const rows = await db.prepare(
    `SELECT s.id, s.name, s.code,
       COALESCE(SUM(CASE WHEN pi.invoice_date <= date('now','-60 day') THEN pi.total - pi.paid_amount ELSE 0 END),0) AS d60,
       COALESCE(SUM(CASE WHEN pi.invoice_date <= date('now','-30 day') AND pi.invoice_date > date('now','-60 day') THEN pi.total - pi.paid_amount ELSE 0 END),0) AS d30,
       COALESCE(SUM(CASE WHEN pi.invoice_date > date('now','-30 day') THEN pi.total - pi.paid_amount ELSE 0 END),0) AS dcur,
       COALESCE(SUM(pi.total - pi.paid_amount),0) AS total
     FROM suppliers s JOIN purchase_invoices pi ON pi.supplier_id=s.id
     WHERE pi.status='posted' GROUP BY s.id HAVING total > 0.5 ORDER BY total DESC`
  ).all<any>()
  return (rows.results || []).map((r: any) => ({
    ...r, d60: r2(r.d60), d30: r2(r.d30), dcur: r2(r.dcur), total: r2(r.total),
  }))
}

// ---------- dashboard financial block ----------
export async function financialDashboard(db: DB, from: string, to: string) {
  const is = await incomeStatement(db, from, to)
  const bs = await balanceSheet(db, to)
  const cf = await cashFlow(db, from, to)

  const capitalIn = await db.prepare(
    `SELECT COALESCE(SUM(amount),0) AS n FROM transactions WHERE direction='receipt' AND category IN ('capital_injection','partner_contribution')`
  ).first<any>()

  // expected profit on live animals (unrealised)
  const live = await db.prepare(
    `SELECT a.id, a.target_weight, a.initial_weight,
       COALESCE((SELECT SUM(jl.debit-jl.credit) FROM journal_lines jl JOIN accounts ac ON ac.id=jl.account_id
                 WHERE ac.code='${A.LIVESTOCK}' AND jl.animal_id=a.id
                 AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')),0) AS cost
     FROM animals a WHERE a.status IN ${LIVE_SQL}`
  ).all<any>()

  const lastPrice = await db.prepare(
    `SELECT price_per_kg FROM sale_invoices ORDER BY invoice_date DESC LIMIT 1`
  ).first<any>()
  const price = num(lastPrice?.price_per_kg, 0)

  let expectedRevenue = 0, liveCost = 0, liveWeight = 0
  for (const r of live.results || []) {
    const tw = num(r.target_weight, 450)
    expectedRevenue += r2(tw * price)
    liveCost += num(r.cost)
    liveWeight += tw
  }

  // cash burn: average monthly operating outflow last 3 months
  const burn = await db.prepare(
    `SELECT COALESCE(SUM(jl.credit),0)/3.0 AS burn FROM journal_lines jl
     JOIN accounts a ON a.id=jl.account_id AND a.is_cash=1
     JOIN journal_entries je ON je.id=jl.entry_id
     WHERE je.status!='void' AND jl.entry_date>=date('now','-90 day')`
  ).first<any>()

  const capitalTotal = r2(num(capitalIn.n) + bs.totalEquity * 0)
  const roic = num(capitalIn.n) > 0 ? r2((is.netProfit / num(capitalIn.n)) * 100) : 0

  return {
    is, bs, cf,
    capitalInvested: r2(num(capitalIn.n)),
    cashBalance: bs.cash,
    feedExpense: 0, // feed is capitalised, shown separately
    workingCapital: r2(bs.cash + bs.ar + bs.feedInv + bs.medInv + bs.livestock - bs.totalLiabilities),
    expectedRevenue: r2(expectedRevenue),
    liveCost: r2(liveCost),
    expectedProfit: r2(expectedRevenue - liveCost),
    expectedPricePerKg: price,
    cashBurn: r2(num(burn?.burn)),
    roic,
  }
}

// ---------- cash basis: receipts and payments account ----------
// The owner runs the farm on cash. This is the profit figure on that basis:
// money actually received, money actually paid, no accruals. Herd costing keeps
// running in the background on the accrual side, which is why the two numbers
// differ and why both are shown.

export interface CashLine { code: string; name: string; name_ar: string; amount: number }
export interface CashBasisPL {
  receipts: CashLine[]
  payments: CashLine[]
  financing: CashLine[]
  investing: CashLine[]
  totalReceipts: number
  totalPayments: number
  operatingNet: number
  financingNet: number
  investingNet: number
  netMovement: number
}

const CASH_REV = new Set(['4000', '4010', '4020'])
const CASH_EXP = new Set(['5000', '5010', '5020', '5030', '5040', '5050'])
const CASH_STOCK = new Set(['1200', '1210', '1300', '1900'])
const CASH_AR = '1100'
const CASH_AP = '2000'

export async function cashBasisPL(db: DB, from: string, to: string): Promise<CashBasisPL> {
  const rows = await db
    .prepare(
      `WITH ce AS (
         SELECT DISTINCT jl.entry_id
         FROM journal_lines jl
         JOIN accounts a ON a.id = jl.account_id AND a.is_cash = 1
         JOIN journal_entries je ON je.id = jl.entry_id AND je.status != 'void'
         WHERE je.entry_date >= ? AND je.entry_date <= ?
       )
       SELECT jl.entry_id, a.code, a.name, a.name_ar, a.is_cash, jl.debit, jl.credit
       FROM journal_lines jl
       JOIN accounts a ON a.id = jl.account_id
       JOIN ce ON ce.entry_id = jl.entry_id`
    )
    .bind(from, to)
    .all<any>()

  const byEntry = new Map<number, any[]>()
  for (const r of rows.results || []) {
    const list = byEntry.get(r.entry_id) || []
    list.push(r)
    byEntry.set(r.entry_id, list)
  }

  const receipts = new Map<string, CashLine>()
  const payments = new Map<string, CashLine>()
  const financing = new Map<string, CashLine>()
  const investing = new Map<string, CashLine>()
  const add = (m: Map<string, CashLine>, r: any, amount: number) => {
    const cur = m.get(r.code) || { code: r.code, name: r.name, name_ar: r.name_ar, amount: 0 }
    cur.amount = r2(cur.amount + amount)
    m.set(r.code, cur)
  }

  for (const [, lines] of byEntry) {
    const cashLines = lines.filter((l) => l.is_cash === 1)
    if (cashLines.length !== 1) continue // a transfer between own accounts: neither income nor expense
    const cash = cashLines[0]
    const moneyIn = num(cash.debit) - num(cash.credit)
    const others = lines.filter((l) => l.is_cash !== 1)

    // Cash-basis reporting hangs the movement on the counter accounts of the entry.
    const total = others.reduce((s, l) => s + Math.abs(num(l.debit) - num(l.credit)), 0) || Math.abs(moneyIn)
    for (const l of others) {
      const weight = total ? Math.abs(num(l.debit) - num(l.credit)) / total : 1
      const amount = r2(moneyIn * weight)
      if (!amount) continue
      if (CASH_REV.has(l.code) || l.code === CASH_AR) add(receipts, l, Math.abs(amount))
      else if (CASH_EXP.has(l.code) || CASH_AP === l.code || CASH_STOCK.has(l.code)) add(payments, l, Math.abs(amount))
      else if (l.code === '1500' || l.code === '1501') add(investing, l, amount)
      else add(financing, l, amount)
    }
  }

  const sum = (m: Map<string, CashLine>) => r2([...m.values()].reduce((s, x) => s + x.amount, 0))
  const totalReceipts = sum(receipts)
  const totalPayments = sum(payments)
  const financingNet = sum(financing)
  const investingNet = sum(investing)
  return {
    receipts: [...receipts.values()].sort((a, b) => b.amount - a.amount),
    payments: [...payments.values()].sort((a, b) => b.amount - a.amount),
    financing: [...financing.values()].sort((a, b) => b.amount - a.amount),
    investing: [...investing.values()].sort((a, b) => b.amount - a.amount),
    totalReceipts,
    totalPayments,
    operatingNet: r2(totalReceipts - totalPayments),
    financingNet,
    investingNet,
    netMovement: r2(totalReceipts - totalPayments + financingNet + investingNet),
  }
}
