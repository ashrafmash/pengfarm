// The in-browser server loop.
//
// Every screen the program draws is still produced by the same Hono app it
// always used: routes, guards, CSRF, Arabic pass, exports. What used to be an
// HTTP request over the network is now a call inside this page. This file
// connects the two: it feeds a request in, takes the response apart, and either
// swaps the page, saves a file, or opens a printable report.
import { ASSET_BASE, toAppPath, toBrowserPath } from './base'
import { initPage } from './page'
import type { Db } from './db'

export interface Runtime {
  app: any
  env: any
  db: Db
  save: () => Promise<void>
}

let runtime: Runtime | null = null

export function installRouter(rt: Runtime): void {
  runtime = rt
  document.addEventListener('click', onClick)
  document.addEventListener('submit', onSubmit)
  window.addEventListener('popstate', () => {
    // The address bar carries this copy's sub-path; the program does not.
    void navigate(toAppPath(location.pathname) + location.search, { replace: true })
  })
}

interface Sent {
  res: Response
  /** Where the program actually ended up, after any redirects. */
  appPath: string
}

async function send(rt: Runtime, appPath: string, init: RequestInit): Promise<Sent> {
  const headers = new Headers(init.headers || {})
  if (!headers.has('accept')) headers.set('accept', 'text/html,application/xhtml+xml')
  let url = location.origin + appPath
  let res = await rt.app.request(url, { ...init, headers, redirect: 'manual' }, rt.env)
  // Follow redirects here, in the page: nothing else will.
  let hops = 0
  while (res.status >= 300 && res.status < 400 && hops++ < 6) {
    const location = res.headers.get('location')
    if (!location) break
    const next = new URL(location, url)
    const keep = res.status === 307 || res.status === 308
    const method = keep ? (init.method || 'GET').toUpperCase() : 'GET'
    const body = method === 'GET' || method === 'HEAD' ? undefined : init.body
    const h = new Headers(headers)
    if (method === 'GET') h.delete('content-type')
    url = next.origin + toAppPath(next.pathname) + next.search
    res = await rt.app.request(url, { method, body, headers: h, redirect: 'manual' }, rt.env)
  }
  const final = new URL(url)
  return { res, appPath: toAppPath(final.pathname) + final.search }
}

function initFor(method: string, body?: BodyInit | null): RequestInit {
  return { method, body: body ?? null, headers: new Headers() }
}

/**
 * Save, or stop the screen from moving on.
 *
 * A save can fail: the phone is out of space, or the browser has decided this
 * site may not write. Before 6.5 that failure was a console.error nobody sees,
 * and the next screen appeared as if the work had been kept — the worst kind of
 * silent loss, because the user keeps typing into a farm that is not recording.
 *
 * So a failed save now shows a blocking banner and the navigation does not
 * happen. The work is still in memory; Retry writes it once the cause is gone.
 */
async function persist(rt: Runtime): Promise<boolean> {
  if (!rt.db.dirty) return true
  try {
    await rt.save()
    return true
  } catch (e: any) {
    showSaveFailure(rt, e?.message || String(e))
    return false
  }
}

function showSaveFailure(rt: Runtime, message: string): void {
  let box = document.getElementById('save-failed')
  if (!box) {
    box = document.createElement('div')
    box.id = 'save-failed'
    box.className = 'save-failed'
    document.body.appendChild(box)
  }
  box.textContent = ''
  const title = document.createElement('strong')
  title.textContent = 'لم يتم حفظ البيانات — Data not saved'
  const detail = document.createElement('span')
  detail.textContent =
    'آخر تغيير لسه في الذاكرة ومش متسجل على التليفون. متكملش شغل قبل ما تحل المشكلة. ' +
    'Last change is still in memory and is not on the phone. Do not carry on until this is fixed: ' +
    message
  const retry = document.createElement('button')
  retry.className = 'btn btn-sm'
  retry.type = 'button'
  retry.textContent = 'حاول تاني — Retry'
  retry.addEventListener('click', async () => {
    try {
      await rt.save()
      box!.remove()
    } catch (e: any) {
      detail.textContent = 'Still failing: ' + (e?.message || String(e))
    }
  })
  box.append(title, detail, retry)
}

export async function navigate(
  appPath: string,
  opts: { replace?: boolean; push?: boolean; method?: string; body?: BodyInit | null } = {}
): Promise<void> {
  const rt = runtime!
  const { res, appPath: landed } = await send(rt, appPath, initFor(opts.method || 'GET', opts.body))
  if (!(await persist(rt))) return
  const type = res.headers.get('content-type') || ''
  if (type.includes('text/html')) {
    const html = await res.text()
    const url = toBrowserPath(landed)
    if (opts.replace) history.replaceState({}, '', url)
    else if (opts.push !== false) history.pushState({}, '', url)
    applyHtml(html)
    return
  }
  await deliver(res)
}

/** Save a download (Excel, backup, diagnostics) or open a printable report. */
async function deliver(res: Response, opened?: Window | null): Promise<void> {
  const type = res.headers.get('content-type') || ''
  if (type.includes('text/html')) {
    // A page opened as its own document (a voucher, a pay slip) has to find the
    // stylesheets by itself: a blob URL has no directory to resolve "/static/"
    // against, so the asset path is made absolute here.
    const html = (await res.text()).replace(
      /(href|src)="\/static\//g,
      (_m, attr: string) => `${attr}="${location.origin}${ASSET_BASE}`
    )
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
    if (opened) opened.location.href = url
    else window.open(url, '_blank')
    return
  }
  const blob = await res.blob()
  const name = fileName(res) || 'download'
  const objectUrl = URL.createObjectURL(blob)

  // Something the browser can show — a photo of an invoice, a PDF of a supplier
  // document — belongs in the tab that was just opened, so the user can look at
  // it. Forcing a download makes them hunt for it in the phone's Downloads
  // folder, which is not what "view the attachment" means.
  const viewable = /^(image\/|application\/pdf)/.test(type) || /^(image\/|application\/pdf)/.test(blob.type)
  if (opened && viewable) {
    opened.location.href = objectUrl
    setTimeout(() => URL.revokeObjectURL(objectUrl), 120000)
    return
  }

  const a = document.createElement('a')
  a.href = objectUrl
  a.download = name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(objectUrl), 20000)
  if (opened) opened.close()
}

function fileName(res: Response): string {
  const cd = res.headers.get('content-disposition') || ''
  const m = /filename="?([^";]+)"?/.exec(cd)
  if (m) return m[1]
  const type = res.headers.get('content-type') || ''
  if (type.includes('spreadsheet')) return 'export.xlsx'
  return 'download'
}

/** Replace the page with the HTML the app just rendered. */
function applyHtml(html: string): void {
  // /static/... becomes this copy's own asset path, so the app works from a
  // sub-path on GitHub Pages without touching a single route.
  const rooted = html.replace(/(href|src)="\/static\//g, (_m, attr: string) => `${attr}="${ASSET_BASE}`)
  const doc = new DOMParser().parseFromString(rooted, 'text/html')
  const root = doc.documentElement
  document.title = doc.title || document.title
  document.documentElement.lang = root.getAttribute('lang') || 'en'
  const dir = root.getAttribute('dir')
  if (dir) document.documentElement.setAttribute('dir', dir)
  else document.documentElement.removeAttribute('dir')

  // Login and setup screens carry their own <style>; swap those with the page.
  document.querySelectorAll('style[data-page]').forEach((n) => n.remove())
  doc.head.querySelectorAll('style').forEach((s) => {
    const el = document.createElement('style')
    el.setAttribute('data-page', '1')
    el.textContent = s.textContent
    document.head.appendChild(el)
  })

  // Script tags from the rendered page are inert here on purpose: the runtime
  // is already loaded, and initPage() is what used to live in app.js.
  document.body.innerHTML = doc.body.innerHTML.replace(/<script\b[^>]*>\s*<\/script>/gi, '')
  initPage()
  window.scrollTo(0, 0)

  // A screen that has just replaced the database cannot keep running on the
  // copy it loaded: the page reloads and the program opens the new file.
  if (doc.querySelector('meta[name="app-reload"]')) {
    setTimeout(() => location.reload(), 1800)
  }
}

async function onClick(event: MouseEvent): Promise<void> {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const el = event.target as Element | null
  const a = el && el.closest ? (el.closest('a') as HTMLAnchorElement | null) : null
  if (!a) return
  const href = a.getAttribute('href')
  if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return
  if (a.hasAttribute('download')) return
  const url = new URL(href, location.href)
  if (url.origin !== location.origin) return
  const appPath = toAppPath(url.pathname) + url.search
  event.preventDefault()
  // Two kinds of link must not swap the page: an export (it is a file or a print
  // document) and anything the markup marks target="_blank" — a voucher, a pay
  // slip, an attached file. The window is opened here, inside the click, or the
  // browser blocks it.
  const wantTab = a.getAttribute('target') === '_blank' || appPath.startsWith('/export/')
  if (wantTab) {
    const win = window.open('', '_blank')
    const rt = runtime!
    const { res } = await send(rt, appPath, initFor('GET'))
    if (!(await persist(rt))) {
      win?.close()
      return
    }
    await deliver(res, win)
    return
  }
  await navigate(appPath, { push: true })
}

async function onSubmit(event: Event): Promise<void> {
  const form = event.target as HTMLFormElement | null
  if (!form || form.tagName !== 'FORM') return
  event.preventDefault()
  const method = (form.getAttribute('method') || 'get').toUpperCase()
  const action = new URL(form.getAttribute('action') || location.pathname, location.href)
  const appPath = toAppPath(action.pathname)
  const submitter = (event as SubmitEvent).submitter as HTMLElement | null

  if (method === 'GET') {
    const params = new URLSearchParams()
    const data = new FormData(form, submitter as any)
    for (const [k, v] of data.entries()) if (typeof v === 'string') params.append(k, v)
    const query = params.toString()
    await navigate(appPath + (query ? '?' + query : ''), { push: true })
    return
  }

  const body = new FormData(form, submitter as any)
  await navigate(appPath, { replace: true, method, body })
}
