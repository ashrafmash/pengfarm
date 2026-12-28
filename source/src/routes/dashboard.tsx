import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, kpi, card, table, bar, bi } from '../lib/layout'
import { money, fmtNum, pct, esc, today, LIVE_SQL, num, r2 } from '../lib/util'
import { financialDashboard, opsKpis, batchRollup, animalRollup } from '../lib/reports'
import { monthRange, flashBox } from '../lib/ui'
import { expiryStats } from '../lib/stock'

const app = new Hono<Env>()

app.get('/', async (c) => {
  const db = c.env.DB
  const range = monthRange(c.req.query('month'))
  const from = c.req.query('from') || range.from
  const to = c.req.query('to') || range.to

  const fin = await financialDashboard(db, from, to)
  const ops = await opsKpis(db, from, to)
  const batches = await batchRollup(db)

  // alerts
  const alerts: { tone: string; text: string; href: string }[] = []
  const overdueV = await db.prepare(
    `SELECT COUNT(*) AS n FROM vaccinations WHERE status!='completed' AND status!='cancelled' AND scheduled_date<?`
  ).bind(today()).first<any>()
  if (num(overdueV?.n) > 0) alerts.push({ tone: 'bad', text: `${num(overdueV?.n)} vaccination(s) overdue`, href: '/vet?tab=vaccinations' })

  const lowFeed = await db.prepare(
    `SELECT f.name, f.min_stock, COALESCE(SUM(CASE WHEN m.move_type='in' THEN m.qty ELSE -m.qty END),0) AS q
     FROM feed_items f LEFT JOIN feed_moves m ON m.feed_item_id=f.id GROUP BY f.id HAVING q < f.min_stock`
  ).all<any>()
  for (const f of lowFeed.results || []) {
    alerts.push({ tone: 'warn', text: `Low stock: ${f.name} (${fmtNum(f.q, 0)} kg left, min ${fmtNum(f.min_stock, 0)})`, href: '/feed' })
  }

  const weightLoss = await db.prepare(
    `SELECT a.animal_code, w1.weight AS latest, w2.weight AS prev
     FROM animals a
     JOIN weight_records w1 ON w1.animal_id=a.id AND w1.id=(SELECT id FROM weight_records WHERE animal_id=a.id ORDER BY weigh_date DESC, id DESC LIMIT 1)
     JOIN weight_records w2 ON w2.animal_id=a.id AND w2.id=(SELECT id FROM weight_records WHERE animal_id=a.id ORDER BY weigh_date DESC, id DESC LIMIT 1 OFFSET 1)
     WHERE a.status IN ${LIVE_SQL} AND w1.weight < w2.weight`
  ).all<any>()
  for (const w of (weightLoss.results || []).slice(0, 4)) {
    alerts.push({ tone: 'bad', text: `Weight loss: ${w.animal_code} (${fmtNum(w.prev)} → ${fmtNum(w.latest)} kg)`, href: '/weights' })
  }

  const staleTreat = await db.prepare(
    `SELECT COUNT(*) AS n FROM treatments WHERE status='active' AND date(start_date) <= date('now','-10 day')`
  ).first<any>()
  if (num(staleTreat?.n) > 0) alerts.push({ tone: 'warn', text: `${num(staleTreat?.n)} treatment(s) open over 10 days — review outcome`, href: '/vet' })

  // Cheques: a post-dated cheque that passes its date unremarked is how a farm
  // ends up bounced and blacklisted.
  const chequeDue = await db.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN due_date < date('now') THEN 1 ELSE 0 END),0) AS late
     FROM cheques WHERE status IN ('received','deposited','issued','delivered') AND due_date <= date('now','+7 day')`
  ).first<any>()
  if (num(chequeDue?.n) > 0) {
    alerts.push({
      tone: num(chequeDue?.late) > 0 ? 'bad' : 'warn',
      text: `${num(chequeDue?.n)} cheque(s) due within 7 days${num(chequeDue?.late) > 0 ? `, ${num(chequeDue?.late)} already late` : ''}`,
      href: '/cheques?tab=due',
    })
  }

  // Expiry: the money already lost, and the money about to be.
  const exp = await expiryStats(db)
  if (exp.expired > 0) {
    alerts.push({ tone: 'bad', text: `${exp.expired} batch(es) expired in store — ${money(exp.expiredValue)} to write off`, href: '/stock' })
  }
  if (exp.soon > 0) {
    alerts.push({ tone: 'warn', text: `${exp.soon} batch(es) expiring within 30 days — use them first`, href: '/stock' })
  }

  if (!fin.bs.balanced) alerts.push({ tone: 'bad', text: `Ledger out of balance by ${money(fin.bs.diff)} — investigate`, href: '/accounting' })

  const feedPct = fin.is.totalRevenue > 0 ? (fin.liveCost && 0) : 0

  const kp = `
  <div class="section-title">Capital &amp; cash position</div>
  <div class="kpi-grid">
    ${kpi('Capital invested', money(fin.capitalInvested), { icon: '₤', tone: 'gold', sub: 'Owner &amp; partner injections' })}
    ${kpi('Cash balance', money(fin.cashBalance), { icon: '◉', tone: fin.cashBalance >= 0 ? 'ok' : 'bad', sub: 'All cash &amp; bank accounts' })}
    ${kpi('Working capital', money(fin.workingCapital), { tone: fin.workingCapital >= 0 ? 'ok' : 'bad', sub: 'Current assets − liabilities' })}
    ${kpi('Accounts receivable', money(fin.bs.ar), { tone: fin.bs.ar > 0 ? 'warn' : 'ok', sub: 'Uncollected sales' })}
    ${kpi('Accounts payable', money(fin.bs.ap), { tone: fin.bs.ap > 0 ? 'warn' : 'ok', sub: 'Owed to suppliers' })}
    ${kpi('Live herd at cost', money(fin.bs.livestock), { icon: '◈', sub: `${ops.activeAnimals} animals on feed` })}
  </div>

  <div class="section-title">Profitability · ${esc(from)} → ${esc(to)}</div>
  <div class="kpi-grid">
    ${kpi('Sales revenue', money(fin.is.totalRevenue), { tone: 'ok', sub: 'Net of selling costs' })}
    ${kpi('Realised gross profit', money(fin.is.grossProfit), { tone: fin.is.grossProfit >= 0 ? 'ok' : 'bad', sub: `COGS ${money(fin.is.cogs)}` })}
    ${kpi('Net operating profit', money(fin.is.netProfit), { tone: fin.is.netProfit >= 0 ? 'ok' : 'bad', sub: `Opex ${money(fin.is.totalOpex + fin.is.mortality)}` })}
    ${kpi('Expected profit (unsold)', money(fin.expectedProfit), { tone: 'info', sub: `${ops.activeAnimals} head @ ${money(fin.expectedPricePerKg, 0)}/kg` })}
    ${kpi('Cash burn / month', money(fin.cashBurn), { tone: 'warn', sub: 'Avg. payments, last 3 months' })}
    ${kpi('ROIC (period)', pct(fin.roic), { tone: fin.roic >= 0 ? 'ok' : 'bad', sub: 'Net profit ÷ capital' })}
  </div>

  <div class="section-title">Herd performance</div>
  <div class="kpi-grid">
    ${kpi('Active animals', fmtNum(ops.activeAnimals, 0), { icon: '◈', sub: `${ops.totalAnimals} ever registered` })}
    ${kpi('Avg. daily gain', fmtNum(ops.adg, 2) + ' kg', { tone: ops.adg >= 1.1 ? 'ok' : ops.adg >= 0.8 ? 'warn' : 'bad', sub: 'Live animals, since arrival' })}
    ${kpi('Avg. current weight', fmtNum(ops.avgCurrentWeight, 0) + ' kg', { sub: `Purchased @ ${fmtNum(ops.avgPurchaseWeight, 0)} kg` })}
    ${kpi('Mortality rate', pct(ops.mortalityRate), { tone: ops.mortalityRate <= 2 ? 'ok' : ops.mortalityRate <= 5 ? 'warn' : 'bad', sub: `${ops.mortalityTotal} deaths total` })}
    ${kpi('Sick animals', fmtNum(ops.sick, 0), { tone: ops.sick === 0 ? 'ok' : 'warn', sub: 'Requiring attention' })}
    ${kpi('Near target weight', fmtNum(ops.nearTarget, 0), { tone: 'info', sub: '≥95% of target — ready to sell' })}
    ${kpi('Vaccinations due', fmtNum(ops.vaccinationsDue, 0), { tone: num(ops.vaccinationsDue) ? 'warn' : 'ok', sub: 'Scheduled or overdue' })}
    ${kpi('Avg. cycle length', fmtNum(ops.avgCycleDays, 0) + ' days', { sub: 'Sold animals, arrival→exit' })}
  </div>`

  const alertsHtml = alerts.length
    ? alerts.map((a) => `<a class="alert-row" href="${a.href}"><span class="alert-dot" style="background:var(--${a.tone === 'bad' ? 'bad' : a.tone === 'warn' ? 'warn' : 'ok'})"></span><span>${esc(a.text)}</span><span style="margin-left:auto;color:var(--txt3)">→</span></a>`).join('')
    : '<div class="empty">All clear — no operational alerts.</div>'

  const batchRows = batches.slice(0, 6).map((b) => [
    `<a class="link" href="/animals?batch=${b.id}">${esc(b.code)}</a>`,
    `<span class="muted">${esc(b.start_date)}</span>`,
    fmtNum(b.head, 0),
    fmtNum(b.liveHead, 0),
    fmtNum(b.soldHead, 0),
    fmtNum(b.deadHead, 0),
    `<span class="${b.mortalityPct > 3 ? 'neg' : ''}">${pct(b.mortalityPct)}</span>`,
    `<span class="ta-r">${money(b.cost, 0)}</span>`,
    `<span class="ta-r">${money(b.revenue, 0)}</span>`,
    `<span class="ta-r ${b.profit < 0 ? 'neg' : ''}">${money(b.profit, 0)}</span>`,
  ])

  const topPerformers = (await animalRollup(db, `a.status IN ${LIVE_SQL}`)).sort((a, b) => b.adg - a.adg)
  const bestRows = topPerformers.slice(0, 5).map((a) => [
    `<a class="link" href="/animals/${a.id}">${esc(a.animal_code)}</a>`,
    `<span class="muted">${esc(a.breed)}</span>`,
    fmtNum(a.current_weight, 0) + ' kg',
    `<span class="badge b-ok">${fmtNum(a.adg, 2)} kg/day</span>`,
    `<span class="ta-r">${money(a.cost, 0)}</span>`,
  ])
  const worstRows = [...topPerformers].reverse().slice(0, 5).map((a) => [
    `<a class="link" href="/animals/${a.id}">${esc(a.animal_code)}</a>`,
    `<span class="muted">${esc(a.breed)}</span>`,
    fmtNum(a.current_weight, 0) + ' kg',
    `<span class="badge ${a.adg < 0.8 ? 'b-bad' : 'b-warn'}">${fmtNum(a.adg, 2)} kg/day</span>`,
    `<span class="ta-r">${money(a.cost, 0)}</span>`,
  ])

  // First-run guide: only until the owner has been through the three steps.
  const onboarded = await db.prepare(`SELECT value FROM settings WHERE key='onboarded'`).first<any>()
  const animalsCount = await db.prepare(`SELECT COUNT(*) AS n FROM animals`).first<{ n: number }>()
  const hasEntry = await db.prepare(`SELECT COUNT(*) AS n FROM journal_entries WHERE source_type!='opening'`).first<{ n: number }>()
  const steps = [
    { done: true, label: 'Create your account', labelAr: 'أنشئ حسابك', href: '/settings', hint: 'done when you signed up', hintAr: 'خلص بمجرد ما سجلت' },
    { done: (animalsCount?.n ?? 0) > 0, label: 'Add your barns and animals', labelAr: 'أضف العنابر والحيوانات', href: '/animals', hint: 'or import the herd register', hintAr: 'أو استورد سجل القطيع' },
    { done: false, label: 'Enter your opening balances', labelAr: 'سجّل الأرصدة الافتتاحية', href: '/imports', hint: 'template download on that screen', hintAr: 'قالب التحميل في نفس الشاشة' },
    { done: (hasEntry?.n ?? 0) > 0, label: 'Record your first cash voucher', labelAr: 'سجّل أول سند نقدية', href: '/finance', hint: 'receipt or payment', hintAr: 'قبض أو صرف' },
  ]
  const guide =
    onboarded?.value === 'done'
      ? ''
      : card(
          '',
          `<div class="grid-2" style="align-items:start">
            <div>${steps
              .map(
                (st, i) =>
                  `<div class="split-totals"><span><span class="step-mark${st.done ? ' done' : ''}" role="img" aria-label="${st.done ? 'done' : 'not done'}"></span><strong>${i + 1}. ${bi(st.label, st.labelAr)}</strong><br><span class="muted">${bi(st.hint, st.hintAr)}</span></span><span><a class="btn" href="${st.href}">${bi('Open', 'افتح')}</a></span></div>`
              )
              .join('')}</div>
            <div><p class="hint" style="margin:0 0 10px">${bi(
              'Every step is optional to explore, but doing them in order means the reports are right from day one. Your work is saved on this phone as you go, and the program keeps the last seven days in Settings, so nothing you type today is lost.',
              // The file names are Latin and sit inside an Arabic sentence: without
              // isolation marks the bidi algorithm reorders the surrounding words
              // and the two names run together. U+2066 … U+2069 pin each name to
              // left-to-right, so the sentence reads correctly around them.
              'كل خطوة اختيارية للتجربة، لكن ترتيبها بيخلي التقارير صح من أول يوم. شغلك بيتحفظ على التليفون أول بأول، والبرنامج بيحتفظ بآخر سبع أيام في الإعدادات، فمفيش حاجة تكتبها النهارده بتضيع.',
            )}</p>
            <form method="post" action="/settings/onboarded"><button class="btn" type="submit">${bi('Hide this guide', 'اخفي الدليل')}</button></form></div>
          </div>`,
          { titleHtml: bi('Start here — four steps to a working farm', 'ابدأ من هنا — أربع خطوات لمزرعة شغالة') }
        )

  const body = `
  ${flashBox(c)}
  ${guide}
  <form class="filter-bar" method="get" action="/">
    <div class="field"><label for="from">From</label><input id="from" type="date" name="from" value="${esc(from)}"></div>
    <div class="field"><label for="to">To</label><input id="to" type="date" name="to" value="${esc(to)}"></div>
    <button class="btn btn-primary" type="submit">Apply</button>
    <a class="btn" href="/">Reset</a>
  </form>

  ${kp}

  <div class="grid-23">
    ${card('Operational alerts', alertsHtml, { cls: 'flush' })}
    ${card('Balance sheet check', `
      ${table(['Check', 'Value'], [
        ['Total assets', `<span class="ta-r">${money(fin.bs.totalAssets)}</span>`],
        ['Total liabilities', `<span class="ta-r">${money(fin.bs.totalLiabilities)}</span>`],
        ['Total equity', `<span class="ta-r">${money(fin.bs.totalEquity)}</span>`],
        ['Difference', `<span class="ta-r ${Math.abs(fin.bs.diff) > 1 ? 'neg' : ''}">${money(fin.bs.diff)}</span>`],
      ], { align: [1, 2] })}
      <div style="padding:0 16px 16px">
        <span class="badge ${fin.bs.balanced ? 'b-ok' : 'b-bad'}">${fin.bs.balanced ? '✓ Ledger balanced' : '✗ Out of balance'}</span>
        <p class="hint" style="margin-top:8px">Every figure derives from the double-entry journal. Assets must equal liabilities + equity.</p>
      </div>`, { cls: 'flush' })}
  </div>

  <div class="section-title">Batch performance</div>
  ${card('', table(
    ['Batch', 'Started', 'Head', 'Live', 'Sold', 'Dead', 'Mortality', 'Cost', 'Revenue', 'Profit'],
    batchRows, { empty: 'No batches yet.', align: [2, 3, 4, 5, 6, 7, 8, 9] }
  ), { cls: 'flush' })}

  <div class="grid-2">
    ${card('Top performing animals', table(['Animal', 'Breed', 'Weight', 'ADG', 'Cost'], bestRows, { empty: 'No live animals.' }), { cls: 'flush' })}
    ${card('Underperforming animals', table(['Animal', 'Breed', 'Weight', 'ADG', 'Cost'], worstRows, { empty: 'No live animals.' }), { cls: 'flush' })}
  </div>
  `

  return c.html(layout({
    title: 'Executive Dashboard',
    subtitle: `${ops.activeAnimals} animals on feed · ${esc(from)} to ${esc(to)} · all figures from the posted ledger`,
    active: '/',
    body,
  }))
})

export default app
