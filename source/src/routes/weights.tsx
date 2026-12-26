import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi, bar } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, daysBetween, LIVE_SQL, statusLabel } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, dateInput } from '../lib/forms'
import { flashBox } from '../lib/ui'

const app = new Hono<Env>()

// ---------------- WEIGHT LIST / ENTRY ----------------
app.get('/', async (c) => {
  const db = c.env.DB
  const animalFilter = c.req.query('animal') || ''

  const animals = await db.prepare(
    `SELECT a.id, a.animal_code, a.ear_tag, a.status, a.initial_weight, a.arrival_date, a.purchase_date, a.target_weight,
       COALESCE((SELECT w.weight FROM weight_records w WHERE w.animal_id=a.id ORDER BY w.weigh_date DESC, w.id DESC LIMIT 1), a.initial_weight) AS cw,
       (SELECT MAX(w.weigh_date) FROM weight_records w WHERE w.animal_id=a.id) AS last_weigh
     FROM animals a WHERE a.status IN ${LIVE_SQL} ORDER BY a.animal_code`
  ).all<any>()

  const rows = (animals.results || []).map((a: any) => {
    const iw = num(a.initial_weight)
    const cw = num(a.cw)
    const days = Math.max(1, daysBetween(a.arrival_date || a.purchase_date, today()))
    const gain = r2(cw - iw)
    return {
      ...a, iw, cw, days, gain,
      adg: r2(gain / days),
      gainPct: iw > 0 ? r2((gain / iw) * 100) : 0,
      stale: a.last_weigh ? daysBetween(a.last_weigh, today()) : 999,
    }
  })

  const alerts = rows.filter((r) => r.adg < 0.7 || r.gain < 0 || r.stale > 30)
  const avgAdg = rows.length ? r2(rows.reduce((s, r) => s + r.adg, 0) / rows.length) : 0

  const trs = rows.map((r) => [
    `<a class="link mono" href="/animals/${r.id}">${esc(r.animal_code)}</a>`,
    `<span class="muted mono">${esc(r.ear_tag || '—')}</span>`,
    `<span class="ta-r">${fmtNum(r.iw, 0)}</span>`,
    `<span class="ta-r">${fmtNum(r.cw, 0)}</span>`,
    `<span class="ta-r ${r.gain < 0 ? 'neg' : ''}">${r.gain > 0 ? '+' : ''}${fmtNum(r.gain, 1)}</span>`,
    `<span class="ta-r">${fmtNum(r.days, 0)}d</span>`,
    `<div style="display:flex;align-items:center;gap:8px">
      <span class="ta-r" style="min-width:52px">${fmtNum(r.adg, 2)}</span>
      ${bar(Math.min(100, (r.adg / 1.4) * 100), r.adg >= 1.1 ? 'ok' : r.adg >= 0.8 ? 'warn' : 'bad')}
    </div>`,
    `<span class="ta-r">${fmtNum(r.gainPct, 1)}%</span>`,
    `<span class="ta-r">${fmtNum(r.target_weight, 0)}</span>`,
    r.stale > 30
      ? `<span class="badge b-warn">${r.last_weigh ? r.stale + 'd ago' : 'never'}</span>`
      : `<span class="muted">${esc(r.last_weigh || '—')}</span>`,
  ])

  const singleForm = `<form method="post" action="/weights/add">
    ${fields(`
      ${select({ name: 'animal_id', label: 'Animal', required: true, value: animalFilter, options: [
        { value: '', label: '— select animal —' },
        ...rows.map((r) => ({ value: r.id, label: `${r.animal_code} — currently ${fmtNum(r.cw, 0)} kg` })),
      ] })}
      ${dateInput('weigh_date', 'Weighing date', today())}
      ${input({ name: 'weight', label: 'Weight (kg)', type: 'number', step: '0.1', required: true })}
      ${select({ name: 'method', label: 'Method', options: [
        { value: 'scale', label: 'Livestock scale' }, { value: 'tape', label: 'Weight tape' },
        { value: 'estimate', label: 'Visual estimate' },
      ] })}
    `)}
    ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
    ${actions('Record weigh-in')}
  </form>`

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Animals on feed', fmtNum(rows.length, 0), { icon: '◈' })}
    ${kpi('Average ADG', fmtNum(avgAdg, 2) + ' kg', { tone: avgAdg >= 1.1 ? 'ok' : avgAdg >= 0.8 ? 'warn' : 'bad' })}
    ${kpi('Total live weight gain', fmtNum(rows.reduce((s, r) => s + r.gain, 0), 0) + ' kg', { tone: 'info' })}
    ${kpi('Performance alerts', fmtNum(alerts.length, 0), { tone: alerts.length ? 'warn' : 'ok', sub: 'Low gain, loss, or overdue weighing' })}
  </div>

  <div class="grid-23">
    ${card('Record a weigh-in', singleForm)}
    ${card('Bulk weigh-in entry', `
      <p class="hint" style="margin:0 0 12px">Enter today's weights for multiple animals at once. Leave a field blank to skip that animal. Blank entries are never treated as zero.</p>
      <form method="post" action="/weights/bulk">
        <input type="hidden" name="weigh_date" value="${today()}">
        <div class="tbl-wrap" style="max-height:340px;overflow-y:auto">
        <table><thead><tr><th>Animal</th><th>Last weight</th><th>New weight (kg)</th></tr></thead><tbody>
        ${rows.slice(0, 40).map((r) => `<tr>
          <td class="mono">${esc(r.animal_code)}</td>
          <td class="ta-r muted">${fmtNum(r.cw, 0)}</td>
          <td><input name="w_${r.id}" type="number" step="0.1" placeholder="—" style="padding:5px 8px"></td>
        </tr>`).join('')}
        </tbody></table></div>
        <div class="form-actions"><button class="btn btn-primary" type="submit">Save all entries</button></div>
      </form>
    `, { cls: 'flush' })}
  </div>

  ${alerts.length ? card('Performance alerts', alerts.map((a) => `
    <div class="alert-row">
      <span class="alert-dot" style="background:var(--${a.adg < 0.7 ? 'bad' : 'warn'})"></span>
      <a class="link" href="/animals/${a.id}">${esc(a.animal_code)}</a>
      <span class="muted">${a.gain < 0 ? 'Weight loss recorded' : `ADG ${fmtNum(a.adg, 2)} kg/day below target`}${a.stale > 30 ? ` · not weighed for ${a.stale === 999 ? 'any time' : a.stale + ' days'}` : ''}</span>
    </div>`).join(''), { cls: 'flush' }) : ''}

  ${card('Weight performance — all live animals', table(
    ['Animal', 'Ear tag', 'Initial', 'Current', 'Gain', 'Days', 'ADG', '% gain', 'Target', 'Last weighed'],
    trs, { empty: 'No animals on feed.', align: [2, 3, 4, 5, 6, 7, 8] }
  ), { cls: 'flush' })}

  <div class="section-title">Formulas applied</div>
  ${card('', `
    <div class="grid-2">
      <dl class="dl">
        <dt>ADG</dt><dd>(Current weight − Previous weight) ÷ days between weighings</dd>
        <dt>Total gain</dt><dd>Current weight − Initial weight</dd>
        <dt>Gain %</dt><dd>(Total gain ÷ Initial weight) × 100</dd>
      </dl>
      <dl class="dl">
        <dt>Cost per kg</dt><dd>Accumulated animal cost ÷ Current weight</dd>
        <dt>Cost per kg gain</dt><dd>Accumulated animal cost ÷ Total weight gain</dd>
        <dt>Expected profit</dt><dd>(Target weight × market price) − Accumulated cost − selling expenses</dd>
      </dl>
    </div>
  `)}
  `
  return c.html(layout({
    title: 'Weight Management', active: '/weights',
    subtitle: 'Individual and bulk weigh-ins · ADG and performance monitoring',
    body,
  }))
})

app.post('/add', async (c) => {
  const db = c.env.DB
  const b = await body(c)
  try {
    const aid = Number(b.animal_id)
    const w = n(b.weight)
    if (!aid) throw new Error('Select an animal')
    if (!(w > 0)) throw new Error('Weight must be greater than zero')
    const a = await db.prepare(`SELECT status FROM animals WHERE id=?`).bind(aid).first<any>()
    if (!a) throw new Error('Animal not found')
    if (a.status === 'sold' || a.status === 'dead') throw new Error('Cannot weigh an animal that has exited')

    await db.prepare(`INSERT INTO weight_records (animal_id,weigh_date,weight,method,notes) VALUES (?,?,?,?,?)`)
      .bind(aid, b.weigh_date || today(), w, b.method || 'scale', b.notes || null).run()
    await db.prepare(`INSERT INTO animal_events (animal_id,event_date,event_type,notes) VALUES (?,?,'weigh',?)`)
      .bind(aid, b.weigh_date || today(), `Weighed ${w} kg`).run()
    return c.redirect(`/weights?ok=${encodeURIComponent('Weigh-in recorded.')}`)
  } catch (e: any) {
    return c.redirect(`/weights?err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/bulk', async (c) => {
  const db = c.env.DB
  const b = await body(c)
  const date = b.weigh_date || today()
  const stmts: any[] = []
  let count = 0
  for (const [k, v] of Object.entries(b)) {
    if (!k.startsWith('w_')) continue
    const aid = Number(k.slice(2))
    const w = n(v)
    if (!(w > 0)) continue
    stmts.push(db.prepare(`INSERT INTO weight_records (animal_id,weigh_date,weight,method,notes) VALUES (?,?,?,'scale','Bulk entry')`).bind(aid, date, w))
    stmts.push(db.prepare(`INSERT INTO animal_events (animal_id,event_date,event_type,notes) VALUES (?,?,'weigh',?)`).bind(aid, date, `Weighed ${w} kg (bulk)`))
    count++
  }
  if (!count) return c.redirect(`/weights?err=${encodeURIComponent('No weights entered.')}`)
  await db.batch(stmts)
  return c.redirect(`/weights?ok=${encodeURIComponent(`${count} weigh-ins recorded.`)}`)
})

export default app
