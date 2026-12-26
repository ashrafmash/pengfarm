// CSRF protection for state-changing requests.
//
// The session cookie alone is not enough. A page on another site can point a
// form at this program, and the browser will happily send it along with the
// cookies. The ledger would then move money because someone clicked a link.
//
// The defence is the double-submit pattern, done server-side so no JavaScript is
// needed and nothing changes on a farm PC:
//
//   1. Every response carries a random token in a cookie (frm_csrf, httpOnly).
//   2. Every POST form carries the same value in a hidden _csrf field, injected
//      into the HTML on the way out — routes and views stay untouched.
//   3. A POST is accepted only if both values are present and identical.
//
// A hostile page can make the browser send the cookie, but it can never read it,
// so it cannot fill in the hidden field. The session cookie is also SameSite=Lax,
// which stops it riding along on a cross-site POST at all — two independent
// barriers, on purpose.
import type { Context } from 'hono'
import { getCookie, setCookie } from './cookies'

export const CSRF_COOKIE = 'frm_csrf'
export const CSRF_FIELD = '_csrf'
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function newToken(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Constant-time comparison: a token is not guessable, but comparing it in
// variable time would leak information about how much of it was right.
export function tokensMatch(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * Read the token this browser already holds, or mint one and attach it to the
 * response. Called before the route runs so the cookie is set even when the
 * route ends in a redirect.
 */
export function ensureCsrfToken(c: Context): string {
  const existing = getCookie(c, CSRF_COOKIE)
  if (existing && /^[0-9a-f]{32}$/.test(existing)) return existing
  const token = newToken()
  setCookie(c, CSRF_COOKIE, token, {
    httpOnly: true,
    path: '/',
    sameSite: 'Lax',
    secure: new URL(c.req.url).protocol === 'https:',
    maxAge: 60 * 60 * 24 * 14,
  })
  return token
}

/**
 * Pull the submitted token from the form body or the header. Uses c.req.formData(),
 * which Hono caches, so a route calling it again costs nothing.
 */
export async function submittedToken(c: Context): Promise<string> {
  const header = c.req.header('x-csrf-token')
  if (header) return header
  const ct = c.req.header('content-type') || ''
  // Only form bodies are inspected — reading a JSON body here would consume
  // something the route still needs.
  if (!ct.includes('form-urlencoded') && !ct.includes('multipart/form-data')) return ''
  try {
    const fd = await c.req.formData()
    const v = fd.get(CSRF_FIELD)
    return typeof v === 'string' ? v : ''
  } catch {
    return ''
  }
}

export async function csrfFailed(c: Context): Promise<boolean> {
  if (!WRITE_METHODS.has(c.req.method.toUpperCase())) return false
  const cookie = getCookie(c, CSRF_COOKIE) || ''
  let sent = ''
  try {
    sent = await submittedToken(c)
  } catch {
    sent = ''
  }
  return !tokensMatch(cookie, sent)
}

// HTML for the hidden field. The value is hex, so it needs no escaping.
export function csrfField(token: string): string {
  return `<input type="hidden" name="${CSRF_FIELD}" value="${token}">`
}

/**
 * Insert the hidden field into every POST form in a rendered page.
 *
 * Injection at the response edge keeps the twenty-odd views untouched, and it
 * means a new form cannot be forgotten: it is protected the moment it is added.
 * GET forms (filters, search, print bars) are deliberately left alone.
 */
export function injectCsrfFields(html: string, token: string): string {
  if (!token) return html
  // Already done (a second pass, or a view that added its own field).
  if (html.includes(`name="${CSRF_FIELD}"`)) return html
  return html.replace(/<form\b[^>]*\bmethod\s*=\s*["']?post["']?[^>]*>/gi, (tag) => tag + csrfField(token))
}
