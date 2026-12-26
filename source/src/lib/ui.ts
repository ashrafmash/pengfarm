// Small view primitives shared by route modules.
import { esc, money, fmtNum } from './util'

export function page(intro: string, body: string): string {
  return `${intro ? `<p class="muted" style="margin:0 0 16px;max-width:820px">${esc(intro)}</p>` : ''}${body}`
}

export function btn(label: string, href: string, cls = 'btn'): string {
  return `<a class="${cls}" href="${esc(href)}">${esc(label)}</a>`
}

export function btnPost(label: string, action: string, cls = 'btn', confirm = ''): string {
  return `<form method="post" action="${esc(action)}" style="display:inline"
    ${confirm ? `onsubmit="return confirm('${esc(confirm).replace(/'/g, "\\'")}')"` : ''}>
    <button class="${cls}" type="submit">${esc(label)}</button></form>`
}

export function stat(label: string, value: string, cls = ''): string {
  return `<div class="split-totals"><span class="muted">${esc(label)}</span><span class="${cls}">${value}</span></div>`
}

export const m = (v: number) => money(v)
export const f = (v: number, d = 1) => fmtNum(v, d)

export function emptyState(msg: string, action?: string): string {
  return `<div class="empty">${esc(msg)}${action ? `<div style="margin-top:12px">${action}</div>` : ''}</div>`
}

/** Standard month range for a given YYYY-MM, defaults to current month. */
export function monthRange(ym?: string): { from: string; to: string; label: string } {
  const now = new Date()
  const key = ym && /^\d{4}-\d{2}$/.test(ym) ? ym : now.toISOString().slice(0, 7)
  const [y, mo] = key.split('-').map(Number)
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return { from: `${key}-01`, to: `${key}-${String(last).padStart(2, '0')}`, label: key }
}

export function flash(c: any): { ok: string; err: string } {
  return { ok: c.req.query('ok') || '', err: c.req.query('err') || '' }
}

/**
 * Render the redirect flash message.
 *
 * c.req.query() ALREADY percent-decodes the value once — that is the contract.
 * Calling decodeURIComponent() a second time throws "URIError: URI malformed"
 * for any message containing a literal '%' (e.g. "50% off", "20% VAT"), and a
 * raw throw here produced a 500 on an otherwise valid page.
 *
 * So: never decode again. Any legacy double-encoded value is decoded exactly
 * once, defensively, and a malformed sequence degrades to the raw text instead
 * of taking the page down.
 */
function decodeOnce(v: string): string {
  if (!v) return ''
  try {
    return decodeURIComponent(v)
  } catch {
    return v
  }
}

export function flashBox(c: any): string {
  const { ok, err } = flash(c)
  const e = decodeOnce(err)
  const o = decodeOnce(ok)
  return `${e ? `<div class="error-box">${esc(e)}</div>` : ''}${
    o ? `<div class="ok-box">${esc(o)}</div>` : ''
  }`
}
