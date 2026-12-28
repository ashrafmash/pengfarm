import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, statusBadge } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox } from '../lib/ui'
import { COA } from '../lib/coa'

const app = new Hono<Env>()

app.get('/', async (c) => {
  const db = c.env.DB
  const tab = c.req.query('tab') || 'barns'

  const tabs = [
    { key: 'barns', label: 'Barns' },
    { key: 'batches', label: 'Batches' },
    { key: 'suppliers', label: 'Suppliers' },
    { key: 'customers', label: 'Customers' },
    { key: 'coa', label: 'Chart of accounts' },
  ]
  const tabsHtml = `<div class="tabs">${tabs.map((t) =>
    `<a class="tab${tab === t.key ? ' active' : ''}" href="/masters?tab=${t.key}">${esc(t.label)}</a>`
  ).join('')}</div>`

  let content = ''

  if (tab === 'barns') {
    const rows = await db.prepare(
      `SELECT b.*, (SELECT COUNT(*) FROM animals a WHERE a.barn_id=b.id AND a.status IN ('purchased','transported','received','quarantine','active','treatment','ready','suspended')) AS live
       FROM barns b ORDER BY b.code`
    ).all<any>()
    content = `
    ${card('Add a barn', `<form method="post" action="/masters/barn">
      ${fields(`
        ${input({ name: 'code', label: 'Barn code', required: true, placeholder: 'B4' })}
        ${input({ name: 'name', label: 'Barn name', required: true, placeholder: 'Barn 4 — Growing' })}
        ${input({ name: 'capacity', label: 'Capacity (head)', type: 'number' })}
        ${input({ name: 'notes', label: 'Notes' })}
      `)}
      ${actions('Add barn')}
    </form>`)}
    ${card('Barns', table(['Code', 'Name', 'Capacity', 'Live animals', 'Utilisation', 'Notes'],
      (rows.results || []).map((b: any) => [
        `<span class="mono">${esc(b.code)}</span>`, esc(b.name),
        `<span class="ta-r">${fmtNum(b.capacity, 0)}</span>`,
        `<span class="ta-r">${fmtNum(b.live, 0)}</span>`,
        `<span class="ta-r">${num(b.capacity) > 0 ? fmtNum(r2((num(b.live) / num(b.capacity)) * 100), 0) + '%' : '—'}</span>`,
        `<span class="muted">${esc(b.notes || '')}</span>`,
      ]), { empty: 'No barns configured.', align: [2, 3, 4] }), { cls: 'flush' })}`
  }

  if (tab === 'batches') {
    const rows = await db.prepare(
      `SELECT b.*, bn.code AS barn_code, s.name AS supplier_name,
        (SELECT COUNT(*) FROM animals a WHERE a.batch_id=b.id) AS head
       FROM batches b LEFT JOIN barns bn ON bn.id=b.barn_id LEFT JOIN suppliers s ON s.id=b.supplier_id
       ORDER BY b.start_date DESC`
    ).all<any>()
    const barns = await db.prepare(`SELECT id,code,name FROM barns WHERE is_active=1 ORDER BY code`).all<any>()
    const suppliers = await db.prepare(`SELECT id,name FROM suppliers WHERE is_active=1 ORDER BY name`).all<any>()

    content = `
    ${card('Create a batch', `<form method="post" action="/masters/batch">
      ${fields(`
        ${input({ name: 'code', label: 'Batch code', required: true, placeholder: 'BTH-C' })}
        ${input({ name: 'name', label: 'Description', placeholder: 'Batch C — Winter intake' })}
        ${dateInput('start_date', 'Start date', today())}
        ${select({ name: 'barn_id', label: 'Barn', options: [{ value: '', label: '— none —' }, ...(barns.results || []).map((b: any) => ({ value: b.id, label: `${b.code} · ${b.name}` }))] })}
        ${select({ name: 'supplier_id', label: 'Supplier', options: [{ value: '', label: '— none —' }, ...(suppliers.results || []).map((s: any) => ({ value: s.id, label: s.name }))] })}
        ${input({ name: 'target_weight', label: 'Target sale weight (kg)', type: 'number', value: '450' })}
      `)}
      ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
      ${actions('Create batch')}
    </form>`)}

    ${card('Batches', table(['Code', 'Description', 'Started', 'Barn', 'Supplier', 'Head', 'Target', 'Status'],
      (rows.results || []).map((b: any) => [
        `<a class="link mono" href="/animals?batch=${b.id}">${esc(b.code)}</a>`,
        esc(b.name || '—'),
        `<span class="mono muted">${esc(b.start_date)}</span>`,
        `<span class="muted">${esc(b.barn_code || '—')}</span>`,
        `<span class="muted">${esc(b.supplier_name || '—')}</span>`,
        `<span class="ta-r">${fmtNum(b.head, 0)}</span>`,
        `<span class="ta-r">${fmtNum(b.target_weight, 0)} kg</span>`,
        `<span class="badge b-${b.status === 'open' ? 'ok' : 'muted'}">${esc(b.status)}</span>`,
      ]), { empty: 'No batches yet.', align: [5, 6] }), { cls: 'flush' })}`
  }

  if (tab === 'suppliers') {
    const rows = await db.prepare(
      `SELECT s.*, COALESCE(SUM(pi.total - pi.paid_amount),0) AS balance,
        (SELECT COUNT(*) FROM purchase_invoices p2 WHERE p2.supplier_id=s.id) AS invoices
       FROM suppliers s LEFT JOIN purchase_invoices pi ON pi.supplier_id=s.id AND pi.status='posted'
       GROUP BY s.id ORDER BY s.name`
    ).all<any>()
    content = `
    ${card('Add a supplier', `<form method="post" action="/masters/supplier">
      ${fields(`
        ${input({ name: 'code', label: 'Supplier code', required: true, placeholder: 'SUP-04' })}
        ${input({ name: 'name', label: 'Supplier name', required: true })}
        ${select({ name: 'type', label: 'Type', options: [
          { value: 'animals', label: 'Livestock' }, { value: 'feed', label: 'Feed' },
          { value: 'medicine', label: 'Medicine' }, { value: 'general', label: 'General' },
        ] })}
        ${input({ name: 'phone', label: 'Phone' })}
        ${input({ name: 'address', label: 'Address' })}
        ${moneyInput('opening_balance', 'Opening balance (EGP)')}
      `)}
      ${actions('Add supplier')}
    </form>`)}
    ${card('Supplier accounts', table(['Code', 'Name', 'Type', 'Phone', 'Invoices', 'Balance owed'],
      (rows.results || []).map((s: any) => [
        `<span class="mono">${esc(s.code)}</span>`, esc(s.name), `<span class="pill">${esc(s.type)}</span>`,
        `<span class="muted">${esc(s.phone || '—')}</span>`,
        `<span class="ta-r">${fmtNum(s.invoices, 0)}</span>`,
        `<span class="ta-r ${num(s.balance) > 0.5 ? 'neg' : ''}">${money(s.balance)}</span>`,
      ]), { empty: 'No suppliers.', align: [4, 5] }), { cls: 'flush' })}`
  }

  if (tab === 'customers') {
    const rows = await db.prepare(
      `SELECT cu.*, COALESCE(SUM(si.net_revenue - si.received_amount),0) AS balance,
        (SELECT COUNT(*) FROM sale_invoices s2 WHERE s2.customer_id=cu.id) AS invoices,
        COALESCE(SUM(si.net_revenue),0) AS revenue
       FROM customers cu LEFT JOIN sale_invoices si ON si.customer_id=cu.id AND si.status='posted'
       GROUP BY cu.id ORDER BY revenue DESC`
    ).all<any>()
    content = `
    ${card('Add a customer', `<form method="post" action="/masters/customer">
      ${fields(`
        ${input({ name: 'code', label: 'Customer code', required: true, placeholder: 'CUS-04' })}
        ${input({ name: 'name', label: 'Customer name', required: true })}
        ${select({ name: 'type', label: 'Type', options: [
          { value: 'trader', label: 'Trader' }, { value: 'butcher', label: 'Butcher' },
          { value: 'farm', label: 'Farm' }, { value: 'other', label: 'Other' },
        ] })}
        ${input({ name: 'phone', label: 'Phone' })}
        ${input({ name: 'address', label: 'Address' })}
        ${moneyInput('opening_balance', 'Opening balance (EGP)')}
      `)}
      ${actions('Add customer')}
    </form>`)}
    ${card('Customer accounts', table(['Code', 'Name', 'Type', 'Phone', 'Invoices', 'Revenue', 'Outstanding'],
      (rows.results || []).map((cu: any) => [
        `<span class="mono">${esc(cu.code)}</span>`, esc(cu.name), `<span class="pill">${esc(cu.type)}</span>`,
        `<span class="muted">${esc(cu.phone || '—')}</span>`,
        `<span class="ta-r">${fmtNum(cu.invoices, 0)}</span>`,
        `<span class="ta-r">${money(cu.revenue)}</span>`,
        `<span class="ta-r ${num(cu.balance) > 0.5 ? 'neg' : ''}">${money(cu.balance)}</span>`,
      ]), { empty: 'No customers.', align: [4, 5, 6] }), { cls: 'flush' })}`
  }

  if (tab === 'coa') {
    const bal = await db.prepare(
      `SELECT a.code, a.name, a.name_ar, a.type, a.is_cash,
        COALESCE(SUM(jl.debit-jl.credit),0) AS balance
       FROM accounts a LEFT JOIN journal_lines jl ON jl.account_id=a.id
       GROUP BY a.id ORDER BY a.code`
    ).all<any>()
    const rows = (bal.results || [])
    const groups = ['asset', 'liability', 'equity', 'revenue', 'expense']
    const sections = groups.map((g) => {
      const items = rows.filter((r: any) => r.type === g)
      return card(`${g.charAt(0).toUpperCase() + g.slice(1)} accounts`,
        table(['Code', 'Account', 'Arabic', 'Cash', 'Balance'],
          items.map((r: any) => [
            `<span class="mono">${esc(r.code)}</span>`,
            esc(r.name),
            `<span class="muted" style="direction:rtl">${esc(r.name_ar || '')}</span>`,
            r.is_cash ? '<span class="badge b-info">cash</span>' : '<span class="muted">—</span>',
            `<span class="ta-r">${money(r.balance)}</span>`,
          ]), { align: [4] }), { cls: 'flush' })
    }).join('')

    content = `
    <div class="ok-box">Chart of accounts is pre-configured for a fattening operation: production costs capitalise to account 1300 (Live Animals — Accumulated Cost) per animal, and transfer to COGS 5000 only when an animal is sold.</div>
    ${sections}`
  }

  return c.html(layout({
    title: 'Master Data', active: '/masters',
    subtitle: 'Barns, batches, trading partners and the chart of accounts',
    body: `${flashBox(c)}${tabsHtml}${content}`,
  }))
})

// ---------------- POST handlers ----------------
// These are paths on the SUB-APP (mounted at /masters), so they must not repeat
// the /masters prefix. They did, which meant every route was registered as
// /masters/masters/supplier and the form — pointing at /masters/supplier — fell
// through to the 404 page. Adding a supplier, customer, barn or batch from this
// screen never worked until this was fixed.
const handlers: [string, string, (b: any) => [string, any[]]][] = [
  ['/barn', 'barns', (b) => [
    `INSERT INTO barns (code,name,capacity,notes) VALUES (?,?,?,?)`,
    [b.code, b.name, n(b.capacity), b.notes || null],
  ]],
  ['/batch', 'batches', (b) => [
    `INSERT INTO batches (code,name,start_date,barn_id,supplier_id,target_weight,status,notes) VALUES (?,?,?,?,?,?,'open',?)`,
    [b.code, b.name || null, b.start_date || today(), b.barn_id ? Number(b.barn_id) : null, b.supplier_id ? Number(b.supplier_id) : null, n(b.target_weight, 450), b.notes || null],
  ]],
  ['/supplier', 'suppliers', (b) => [
    `INSERT INTO suppliers (code,name,type,phone,address,opening_balance) VALUES (?,?,?,?,?,?)`,
    [b.code, b.name, b.type || 'general', b.phone || null, b.address || null, n(b.opening_balance)],
  ]],
  ['/customer', 'customers', (b) => [
    `INSERT INTO customers (code,name,type,phone,address,opening_balance) VALUES (?,?,?,?,?,?)`,
    [b.code, b.name, b.type || 'trader', b.phone || null, b.address || null, n(b.opening_balance)],
  ]],
]

for (const [path, tab, build] of handlers) {
  app.post(path, async (c) => {
    const b = await body(c)
    try {
      const [sql, params] = build(b)
      await c.env.DB.prepare(sql).bind(...params).run()
      return c.redirect(`/masters?tab=${tab}&ok=${encodeURIComponent('Record added.')}`)
    } catch (e: any) {
      return c.redirect(`/masters?tab=${tab}&err=${encodeURIComponent(e.message)}`)
    }
  })
}

export default app
