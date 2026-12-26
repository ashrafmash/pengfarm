// Sweep every screen in Arabic and list the text that is still English.
import puppeteer from 'puppeteer-core'

const BASE = process.env.BASE || 'http://localhost:4179/pengfarm/'
const PATHS = [
  '/', '/animals', '/animals/new', '/weights', '/feed', '/vet', '/purchases', '/sales',
  '/finance', '/costing', '/accounting', '/reports', '/masters', '/imports', '/users',
  '/settings', '/settings/restore',
]

const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] })
const p = await b.newPage()
await p.setViewport({ width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
await p.goto(BASE, { waitUntil: 'networkidle2' })
await new Promise((r) => setTimeout(r, 1800))
await p.type('#name', 'أشرف شولا')
await p.type('#farm', 'مزرعة أشرف')
await p.type('#email', 'owner@farm.local')
await p.type('#password', 'farm1234')
await p.type('#password2', 'farm1234')
await p.evaluate(() => document.querySelector('form button').click())
await new Promise((r) => setTimeout(r, 3500))

const found = new Map()
for (const path of PATHS) {
  await p.evaluate((to) => {
    history.pushState({}, '', to)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, BASE.replace(/\/$/, '') + path)
  await new Promise((r) => setTimeout(r, 900))
  const bits = await p.evaluate(() => {
    const out = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let n
    while ((n = walker.nextNode())) {
      const el = n.parentElement
      if (!el) continue
      const tag = el.tagName
      if (tag === 'SCRIPT' || tag === 'STYLE') continue
      if (el.closest('[lang="ar"]')) continue
      const t = n.textContent.replace(/\s+/g, ' ').trim()
      if (t.length < 6) continue
      // Latin letters and spaces only, at least two words: skip codes and numbers
      if (!/^[A-Za-z][A-Za-z0-9 ,.'’()\/&:%\-–—+]*$/.test(t)) continue
      if (t.split(' ').length < 2) continue
      out.push(t)
    }
    return out
  })
  for (const s of bits) if (!found.has(s)) found.set(s, path)
}

console.log(`\n${found.size} English strings left on Arabic screens:\n`)
for (const [s, path] of found) console.log(`${path}  ::  ${s}`)
await b.close()
