// Screen exports: /export/xlsx?path=/animals  and  /export/print?path=/animals
//
// Both re-render the screen server-side (same session, same language cookie,
// same filters) and convert the rendered HTML. That is why every screen has an
// export without a per-route implementation, and why an export always matches
// exactly what the operator sees on that screen.
import { Hono } from 'hono'
import type { Env } from '../index'
import { getApp } from '../lib/selfref'
import { parseScreen, printReport, screenToXlsx } from '../lib/export'
import { tr } from '../lib/i18n'
import { paperBar, resolvePaper } from '../lib/paper'
import { canAccess } from '../lib/roles'
import { getPref, setPref } from '../lib/prefs'
import { readCookie } from '../lib/cookies'

const exportRoutes = new Hono<Env>()

function currentLang(c: any): 'en' | 'ar' {
  // Arabic first, unless the owner picked English from the top bar.
  return readCookie('lang') === 'en' ? 'en' : 'ar'
}

/** Which screen to export: explicit ?path=, else the referring page. */
function sourcePath(c: any): string {
  let p = c.req.query('path') || ''
  if (!p) {
    const ref = c.req.header('referer') || ''
    try {
      const u = new URL(ref)
      p = u.pathname + u.search
    } catch {
      p = '/'
    }
  }
  if (!p.startsWith('/')) p = '/' + p
  // never export the exporter, the login page or the health probe
  if (/^\/(export|login|logout|health|lang)/.test(p)) p = '/'
  return p
}

async function renderScreen(c: any, path: string): Promise<string> {
  // An export re-renders another screen, so the role has to clear that screen
  // too — otherwise a vet could export the cash book through /export/xlsx.
  const role = (c.get('user') as any)?.role || 'vet'
  if (!canAccess(role, path)) throw new Error('That screen is not open to your role.')
  const app = getApp()
  const cookie = c.req.header('cookie') || ''
  const res = await app.request(path, { headers: { cookie, accept: 'text/html' } }, c.env)
  if (res.status !== 200) {
    throw new Error(
      `Could not read the screen (HTTP ${res.status}). Open the screen normally, then export from there.`
    )
  }
  return await res.text()
}

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function fileBase(path: string): string {
  const clean = path.split('?')[0].replace(/^\/+|\/+$/g, '').replace(/\//g, '-')
  const safe = (clean || 'dashboard').replace(/[^a-zA-Z0-9-]/g, '')
  return 'cattle-erp-' + safe
}

// ---------------------------------------------------------------- Excel
exportRoutes.get('/xlsx', async (c) => {
  const path = sourcePath(c)
  if (!canAccess((c.get('user') as any)?.role || 'vet', path)) {
    return c.text('That screen is not open to your role.', 403)
  }
  const html = await renderScreen(c, path)
  const doc = parseScreen(html, path)
  const lang = currentLang(c)
  const when = stamp()
  const meta =
    lang === 'ar'
      ? `تم الإنشاء \u2066${when}\u2069 · المصدر: \u2066${path}\u2069`
      : `Generated ${when} · Source: ${path}`
  const docTitle = `${doc.title} · ${when}`
  const bytes = screenToXlsx(doc, meta, docTitle, lang === 'ar' ? tr : (x: string) => x)
  const name = `${fileBase(path)}-${when.slice(0, 10)}.xlsx`
  return new Response(bytes as unknown as BodyInit, {
    status: 200,
    headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="${name}"`,
      'content-length': String(bytes.length),
      'cache-control': 'no-store',
    },
  })
})

// ---------------------------------------------------------------- Print / PDF
exportRoutes.get('/print', async (c) => {
  const path = sourcePath(c)
  if (!canAccess((c.get('user') as any)?.role || 'vet', path)) {
    return c.text('That screen is not open to your role.', 403)
  }
  const html = await renderScreen(c, path)
  const doc = parseScreen(html, path)
  const lang = currentLang(c)
  const when = stamp()
  const meta =
    lang === 'ar'
      ? `تم الإنشاء \u2066${when}\u2069 · المصدر: \u2066${path}\u2069`
      : `Generated ${when} · Source: ${path}`
  // ?auto=0 keeps the report open without firing the print dialog.
  // ?paper= (a5|a4|a4l|a5l|half|thermal|custom) sets the page size and is
  // remembered per user, so the next report prints the same way.
  const uid = (c.get('user') as any)?.uid ?? 0
  const saved = uid ? await getPref(c.env.DB, uid, 'paper_report', '') : ''
  const q = (k: string) => c.req.query(k)
  const paper = q('paper') || saved ? resolvePaper(q, saved || 'a4') : undefined
  if (uid && q('paper')) await setPref(c.env.DB, uid, 'paper_report', paper!.key)
  const bar = paper ? paperBar(paper, `/export/print?path=${encodeURIComponent(path)}&auto=0`, lang) : ''
  return c.html(printReport(doc, meta, q('auto') !== '0', paper, bar))
})

export default exportRoutes
