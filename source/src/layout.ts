import { esc, fmtNum } from './util'

export interface NavItem { href: string; label: string; labelAr: string; icon: string; group: string }

export const NAV: NavItem[] = [
  { href: '/', label: 'Dashboard', labelAr: 'لوحة المتابعة', icon: '▤', group: 'Overview' },
  { href: '/animals', label: 'Animals', labelAr: 'الحيوانات', icon: '◈', group: 'Operations' },
  { href: '/weights', label: 'Weights', labelAr: 'الأوزان', icon: '↗', group: 'Operations' },
  { href: '/feed', label: 'Feed', labelAr: 'الأعلاف', icon: '❋', group: 'Operations' },
  { href: '/vet', label: 'Veterinary', labelAr: 'البيطري', icon: '✚', group: 'Operations' },
  { href: '/purchases', label: 'Purchases', labelAr: 'المشتريات', icon: '⊞', group: 'Commerce' },
  { href: '/sales', label: 'Sales', labelAr: 'المبيعات', icon: '⊟', group: 'Commerce' },
  { href: '/finance', label: 'Cash & Treasury', labelAr: 'الخزينة', icon: '₤', group: 'Finance' },
  { href: '/costing', label: 'Cost Allocation', labelAr: 'توزيع التكاليف', icon: '⚖', group: 'Finance' },
  { href: '/accounting', label: 'Accounting', labelAr: 'المحاسبة', icon: '▦', group: 'Finance' },
  { href: '/reports', label: 'Reports', labelAr: 'التقارير', icon: '⌸', group: 'Finance' },
  { href: '/masters', label: 'Master Data', labelAr: 'البيانات الأساسية', icon: '⚙', group: 'Setup' },
]

export function layout(opts: {
  title: string
  body: string
  active?: string
  subtitle?: string
  actions?: string
}): string {
  const groups = [...new Set(NAV.map((n) => n.group))]
  const nav = groups
    .map(
      (g) => `<div class="nav-group"><div class="nav-label">${esc(g)}</div>${NAV.filter((n) => n.group === g)
        .map(
          (n) =>
            `<a href="${n.href}" class="nav-item${opts.active === n.href ? ' active' : ''}"><span class="nav-ico">${n.icon}</span><span>${esc(n.label)}</span></a>`
        )
        .join('')}</div>`
    )
    .join('')

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(opts.title)} · Fattening ERP</title>
<link rel="stylesheet" href="/static/fonts.css">
<link rel="stylesheet" href="/static/app.css">
</head>
<body>
<div class="shell">
  <aside class="sidebar">
    <div class="brand">
      <div class="brand-mark">CF</div>
      <div class="brand-text"><strong>Cattle Fattening</strong><span>Farm ERP · Egypt</span></div>
    </div>
    <nav id="main-nav">${nav}</nav>
    <div class="sidebar-foot"><span class="dot-live"></span> Ledger balanced</div>
  </aside>
  <main class="main">
    <header class="topbar">
      <div>
        <h1>${esc(opts.title)}</h1>
        ${opts.subtitle ? `<p class="sub">${esc(opts.subtitle)}</p>` : ''}
      </div>
      <div class="topbar-actions"><span class="lang-switch"><a href="/lang/ar?next=${encodeURIComponent(opts.active || '/')}">العربية</a><a href="/lang/en?next=${encodeURIComponent(opts.active || '/')}">English</a></span>${opts.actions || ''}</div>
    </header>
    <div class="content">${opts.body}</div>
  </main>
</div>
<script src="/static/app.js"></script>
</body>
</html>`
}

export function kpi(label: string, value: string, opts: { sub?: string; tone?: string; icon?: string } = {}): string {
  return `<div class="kpi ${opts.tone ? 'k-' + opts.tone : ''}">
    <div class="kpi-label">${opts.icon ? `<span class="kpi-ico">${opts.icon}</span>` : ''}${esc(label)}</div>
    <div class="kpi-value">${value}</div>
    ${opts.sub ? `<div class="kpi-sub">${opts.sub}</div>` : ''}
  </div>`
}

export function card(title: string, body: string, opts: { actions?: string; cls?: string } = {}): string {
  return `<section class="card ${opts.cls || ''}">
    ${title ? `<div class="card-head"><h2>${esc(title)}</h2>${opts.actions || ''}</div>` : ''}
    <div class="card-body">${body}</div>
  </section>`
}

export function table(headers: string[], rows: string[][], opts: { cls?: string; empty?: string; align?: number[] } = {}): string {
  if (!rows.length) return `<div class="empty">${esc(opts.empty || 'No records yet.')}</div>`
  const th = headers.map((h) => `<th>${esc(h)}</th>`).join('')
  const tr = rows
    .map(
      (r) =>
        `<tr>${r
          .map((c, i) => {
            const a = opts.align?.includes(i) ? ' class="ta-r"' : ''
            return `<td${a}>${c}</td>`
          })
          .join('')}</tr>`
    )
    .join('')
  return `<div class="tbl-wrap"><table class="${opts.cls || ''}"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>`
}

export function bar(pctv: number, tone = 'ok'): string {
  const p = Math.max(0, Math.min(100, pctv))
  return `<div class="bar"><span class="bar-fill b-${tone}" style="width:${p.toFixed(1)}%"></span></div>`
}

export const minus = (v: number) => (v < 0 ? 'neg' : '')
export const moneyCell = (v: number) => `<span class="${v < 0 ? 'neg' : ''}">${fmtNum(v, 2)}</span>`
