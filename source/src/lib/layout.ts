import { esc, fmtNum } from './util'
import { VERSION_LABEL } from './version'

export interface NavItem { href: string; label: string; labelAr: string; icon: string; group: string }

/**
 * Bilingual text, both languages in the markup.
 *
 * Arabic is normally produced by translating the finished page at the response
 * edge, but that only works for strings that are registered in the dictionary.
 * A missing key silently leaves English on screen, which is exactly how the
 * sidebar kept saying "Users" in Arabic mode. So anything that must be right
 * either way carries both versions here and CSS shows the correct one:
 *
 *   .i18n-ar is hidden by default; html[dir="rtl"] hides .i18n-en instead.
 *
 * No JavaScript, no request, and it cannot drift out of sync with a dictionary.
 */
export function bi(en: string, ar: string): string {
  return `<span class="i18n-en">${esc(en)}</span><span class="i18n-ar" lang="ar">${esc(ar)}</span>`
}

// Sidebar group headings. These are fixed labels, so they live with the nav
// rather than in the translation dictionary.
const GROUP_AR: Record<string, string> = {
  Overview: 'نظرة عامة',
  Operations: 'التشغيل',
  Commerce: 'التجارة',
  Finance: 'المالية',
  Setup: 'الإعداد',
}

export const NAV: NavItem[] = [
  { href: '/', label: 'Dashboard', labelAr: 'لوحة المتابعة', icon: '▤', group: 'Overview' },
  { href: '/animals', label: 'Animals', labelAr: 'الحيوانات', icon: '◈', group: 'Operations' },
  { href: '/weights', label: 'Weights', labelAr: 'الأوزان', icon: '↗', group: 'Operations' },
  { href: '/feed', label: 'Feed', labelAr: 'الأعلاف', icon: '❋', group: 'Operations' },
  { href: '/vet', label: 'Veterinary', labelAr: 'البيطري', icon: '✚', group: 'Operations' },
  { href: '/stock', label: 'Batches & expiry', labelAr: 'الصلاحية والتشغيلات', icon: '⌛', group: 'Operations' },
  { href: '/labour', label: 'Workers & wages', labelAr: 'العمال والمرتبات', icon: '☗', group: 'Operations' },
  { href: '/purchases', label: 'Purchases', labelAr: 'المشتريات', icon: '⊞', group: 'Commerce' },
  { href: '/sales', label: 'Sales', labelAr: 'المبيعات', icon: '⊟', group: 'Commerce' },
  { href: '/finance', label: 'Cash & Treasury', labelAr: 'الخزينة', icon: '₤', group: 'Finance' },
  { href: '/cheques', label: 'Cheques', labelAr: 'الشيكات', icon: '⌗', group: 'Finance' },
  { href: '/costing', label: 'Cost Allocation', labelAr: 'توزيع التكاليف', icon: '⚖', group: 'Finance' },
  { href: '/accounting', label: 'Accounting', labelAr: 'المحاسبة', icon: '▦', group: 'Finance' },
  { href: '/reports', label: 'Reports', labelAr: 'التقارير', icon: '⌸', group: 'Finance' },
  { href: '/masters', label: 'Master Data', labelAr: 'البيانات الأساسية', icon: '⚙', group: 'Setup' },
  { href: '/imports', label: 'Import opening data', labelAr: 'استيراد أرصدة افتتاحية', icon: '⇪', group: 'Setup' },
  { href: '/users', label: 'Users', labelAr: 'المستخدمون', icon: '👥', group: 'Setup' },
  { href: '/settings', label: 'Settings', labelAr: 'الإعدادات', icon: '⚒', group: 'Setup' },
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
      (g) => `<div class="nav-group"><div class="nav-label">${bi(g, GROUP_AR[g] || g)}</div>${NAV.filter((n) => n.group === g)
        .map(
          (n) =>
            `<a href="${n.href}" class="nav-item${opts.active === n.href ? ' active' : ''}"><span class="nav-ico">${n.icon}</span><span>${bi(n.label, n.labelAr)}</span></a>`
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
  <div class="nav-scrim" data-nav-scrim></div>
  <aside class="sidebar">
    <div class="brand">
      <div class="brand-mark">PF</div>
      <div class="brand-text"><strong>Cattle Fattening</strong><span>Farm ERP · Egypt</span></div>
    </div>
    <nav id="main-nav">${nav}</nav>
    <div class="sidebar-foot"><span class="dot-live"></span> Ledger balanced<span class="nav-version">${VERSION_LABEL}</span></div>
  </aside>
  <main class="main">
    <header class="topbar">
      <button class="nav-toggle" type="button" data-nav-toggle aria-label="Menu">☰</button>
      <div>
        <h1>${esc(opts.title)}</h1>
        ${opts.subtitle ? `<p class="sub">${esc(opts.subtitle)}</p>` : ''}
      </div>
      <div class="topbar-actions"><span class="lang-switch"><a href="/lang/ar?next=${encodeURIComponent(opts.active || '/')}">العربية</a><a href="/lang/en?next=${encodeURIComponent(opts.active || '/')}">English</a></span><div class="exp-bar">
        <a class="btn btn-sm exp-btn" data-exp="xlsx" href="/export/xlsx" title="Export this screen to Excel">⤓ Excel</a>
        <a class="btn btn-sm exp-btn" data-exp="print" href="/export/print" target="_blank" rel="noopener" title="Print or save this screen as PDF">⎙ PDF</a>
      </div>${opts.actions || ''}</div>
    </header>
    <div class="content">${opts.body}</div>
  </main>
</div>
<script src="/static/app.js"></script>
</body>
</html>`
}

/**
 * "Install on this phone" — one button, wired by the page runtime.
 *
 * Rendered on the sign-in screen and in Settings. The runtime hides it when the
 * program is already running from the home screen, and it never appears in the
 * sidebar, so a desktop screen is not cluttered with a phone instruction.
 */
export function installBox(cls = ''): string {
  return `<div class="install-box ${cls}" data-install-box style="display:none">
    <button class="btn btn-primary" type="button" data-install-app>ثبّت على الموبايل · Install on this phone</button>
    <p class="hint" data-install-help hidden style="margin:8px 0 0"></p>
  </div>`
}

export function kpi(label: string, value: string, opts: { sub?: string; tone?: string; icon?: string } = {}): string {
  return `<div class="kpi ${opts.tone ? 'k-' + opts.tone : ''}">
    <div class="kpi-label">${opts.icon ? `<span class="kpi-ico">${opts.icon}</span>` : ''}${esc(label)}</div>
    <div class="kpi-value">${value}</div>
    ${opts.sub ? `<div class="kpi-sub">${opts.sub}</div>` : ''}
  </div>`
}

export function card(title: string, body: string, opts: { actions?: string; cls?: string; titleHtml?: string } = {}): string {
  // A title given as markup is already built by the caller (see bi()), so it is
  // inserted as-is. Everything else keeps going through esc().
  const head = opts.titleHtml ? opts.titleHtml : title ? esc(title) : ''
  return `<section class="card ${opts.cls || ''}">
    ${head ? `<div class="card-head"><h2>${head}</h2>${opts.actions || ''}</div>` : ''}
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
