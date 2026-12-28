import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today } from '../lib/util'
import { flashBox } from '../lib/ui'
import { openBatches, expiryRows, storeLabel, type StoreKind } from '../lib/stock'

const app = new Hono<Env>()

app.get('/', async (c) => {
  const db = c.env.DB
  const tab = (c.req.query('tab') === 'medicine' ? 'medicine' : 'feed') as StoreKind
  const soon = Number(c.req.query('soon') || 30)

  const rows = await expiryRows(db, soon)
  const mine = rows.filter((r) => r.kind === tab)
  const expired = rows.filter((r) => r.state === 'expired')
  const soonRows = rows.filter((r) => r.state === 'soon')

  // What each item holds, batch by batch — including batches with no expiry,
  // which is why this is a separate query rather than a filter of the above.
  const items = await db
    .prepare(
      tab === 'feed'
        ? `SELECT id,name,unit,avg_cost,min_stock FROM feed_items WHERE is_active=1 ORDER BY name`
        : `SELECT id,name,unit,avg_cost,min_stock FROM medicines WHERE is_active=1 ORDER BY name`
    )
    .all<any>()

  const batchBlocks: string[] = []
  for (const it of items.results || []) {
    const batches = await openBatches(db, tab, Number(it.id))
    if (!batches.length) continue
    const total = r2(batches.reduce((s, b) => s + b.qty, 0))
    batchBlocks.push(`<div class="section-title">${esc(it.name)} <span class="muted mono">· ${fmtNum(total, 1)} ${esc(it.unit || '')} in store</span></div>
      ${table(['Batch', 'Expiry', 'Quantity', 'Value', 'State'],
        batches.map((b) => {
          const d = b.expiry_date ? Math.round((Date.parse(b.expiry_date + 'T00:00:00Z') - Date.parse(today() + 'T00:00:00Z')) / 86400000) : null
          return [
            `<span class="mono">${esc(b.batch_no || '—')}</span>`,
            b.expiry_date ? `<span class="mono">${esc(b.expiry_date)}</span>` : `<span class="muted">no date</span>`,
            `<span class="ta-r">${fmtNum(b.qty, 1)}</span>`,
            `<span class="ta-r">${money(r2(b.qty * num(it.avg_cost)))}</span>`,
            d === null
              ? `<span class="badge b-muted">no expiry</span>`
              : d < 0
                ? `<span class="badge b-bad">expired ${Math.abs(d)}d ago</span>`
                : d <= soon
                  ? `<span class="badge b-warn">${d} days left</span>`
                  : `<span class="badge b-ok">${d} days left</span>`,
          ]
        }), { align: [2, 3] })}`)
  }

  const expiryTable = table(
    ['Store', 'Item', 'Batch', 'Expiry', 'Quantity', 'Value', 'State'],
    mine.map((r) => [
      `<span class="pill">${esc(storeLabel(r.kind))}</span>`,
      esc(r.item_name),
      `<span class="mono">${esc(r.batch_no || '—')}</span>`,
      `<span class="mono">${esc(r.expiry_date)}</span>`,
      `<span class="ta-r">${fmtNum(r.qty, 1)} ${esc(r.unit)}</span>`,
      `<span class="ta-r">${money(r.value)}</span>`,
      r.state === 'expired'
        ? `<span class="badge b-bad">expired ${Math.abs(r.days_left)}d ago</span>`
        : r.state === 'soon'
          ? `<span class="badge b-warn">${r.days_left} days left</span>`
          : `<span class="badge b-ok">${r.days_left} days left</span>`,
    ]),
    { empty: 'Nothing in this store carries an expiry date yet.', align: [4, 5] }
  )

  const tabs = `<div class="tabs">
    <a class="tab${tab === 'feed' ? ' active' : ''}" href="/stock?tab=feed&soon=${soon}">Feed store</a>
    <a class="tab${tab === 'medicine' ? ' active' : ''}" href="/stock?tab=medicine&soon=${soon}">Medicine store</a>
  </div>`

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Expired in store', fmtNum(expired.length, 0), { icon: '⌛', tone: expired.length ? 'bad' : 'ok', sub: 'Write these off, do not use them' })}
    ${kpi('Expired value', money(r2(expired.reduce((s, r) => s + r.value, 0))), { tone: expired.length ? 'bad' : 'ok', sub: 'At the store cost' })}
    ${kpi(`Expiring in ${soon} days`, fmtNum(soonRows.length, 0), { tone: soonRows.length ? 'warn' : 'ok', sub: 'Use these first' })}
    ${kpi('Batches tracked', fmtNum(new Set(rows.map((r) => `${r.kind}:${r.item_id}:${r.batch_no}`)).size, 0), { tone: 'info', sub: 'With a date on them' })}
  </div>

  <form class="filter-bar" method="get" action="/stock">
    <input type="hidden" name="tab" value="${tab}">
    <div class="field"><label for="soon">Alert window (days)</label>
      <input id="soon" type="number" min="1" max="365" name="soon" value="${soon}"></div>
    <button class="btn btn-primary" type="submit">Apply</button>
  </form>

  ${tabs}
  ${card(tab === 'feed' ? 'Feed expiring or expired' : 'Medicine expiring or expired', expiryTable, { cls: 'flush' })}
  ${card('Batches in this store', batchBlocks.join('') || `<div class="empty">No stock in this store yet.</div>`)}
  <p class="hint">An issue always takes the nearest expiry first, and the movement records which batch it came from, so a treatment can be traced to its vial. A batch received without a date is listed as "no date" — it cannot warn you.</p>
  `
  return c.html(
    layout({
      title: 'Stores, batches &amp; expiry',
      active: '/stock',
      subtitle: 'What is about to expire, what already has, and which batch everything came from',
      body,
    })
  )
})

export default app
