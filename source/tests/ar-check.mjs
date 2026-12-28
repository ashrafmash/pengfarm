// Pengfarm 6.5 — no English left on an Arabic screen.
//
//   node tests/ar-check.mjs
//
// The interface is written in English and translated at the response edge, so a
// string that is missing from the dictionary stays English — invisible in a
// test that reads the English screen. This walks the screens that matter, in
// Arabic, and reports every run of four or more Latin words that survived.
import puppeteer from 'puppeteer-core'
import { rmSync } from 'node:fs'

const BASE = process.env.BASE || 'http://localhost:4173/pengfarm/'
const PROFILE = '/tmp/pf-ar-profile'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// VIEW=desktop runs the same suite at a laptop size; the default is the phone.
const VIEW = process.env.VIEW || 'mobile'
const VIEWPORT =
  VIEW === 'desktop'
    ? { width: 1440, height: 900 }
    : { width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true }

const PAGES = [
  '/recover',
  '/settings',
  '/settings/audit',
  '/reports/statement?type=customer&id=1&from=2026-12-01&to=2026-12-31',
  '/accounting?tab=manual',
  '/accounting?tab=close',
  '/accounting?tab=trial',
  '/sales',
  '/purchases',
]

// Latin runs of four or more words: a sentence, not a code, a unit or a name.
const LATIN = /(?:[A-Za-z][A-Za-z'’-]+\s+){3,}[A-Za-z][A-Za-z'’-]+/g

rmSync(PROFILE, { recursive: true, force: true })
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  userDataDir: PROFILE,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage()
await page.setViewport(VIEWPORT)

async function goto(path) {
  await page.goto(BASE + path.replace(/^\//, ''), { waitUntil: 'domcontentloaded', timeout: 20000 })
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 25000 })
  await sleep(300)
}
async function submit(action, values) {
  await page.evaluate(
    (action, values) => {
      const form = document.querySelector(`form[action="${action}"]`)
      if (!form) throw new Error('no form ' + action)
      form.noValidate = true
      for (const [k, v] of Object.entries(values)) {
        const el = form.querySelector(`[name="${k}"]`)
        if (!el) continue
        el.value = String(v)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      form.requestSubmit()
    },
    action,
    values
  )
  await sleep(1200)
}

const leaks = []
try {
  await goto('/lang/ar?next=/')
  await goto('/')
  await submit('/setup', { name: 'مالك', farm: 'مزرعة', email: 'o@t.local', password: 'farm12345', password2: 'farm12345' })
  await goto('/masters?tab=suppliers')
  await submit('/masters/supplier', { code: 'SUP1', name: 'مورد' })
  await goto('/masters?tab=customers')
  await submit('/masters/customer', { code: 'CUS1', name: 'عميل' })
  await goto('/purchases/animals')
  await submit('/purchases/animals', { supplier_id: '1', price_per_kg: '20', avg_weight: '200', head_count: '1', paid_amount: '0' })

  for (const path of PAGES) {
    await goto(path)
    const found = await page.evaluate((src) => {
      const out = []
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      let n
      while ((n = walk.nextNode())) {
        const t = (n.textContent || '').replace(/\s+/g, ' ').trim()
        if (t.length < 12) continue
        const parent = n.parentElement
        if (!parent || parent.closest('script,style,.i18n-en')) continue
        // A line that already carries Arabic is bilingual on purpose (the
        // install button, the install steps): the English is the second half,
        // not a string that was missed.
        if (/[\u0600-\u06FF]/.test(t)) continue
        const re = new RegExp(src, 'g')
        const hits = t.match(re)
        if (hits) out.push(...hits)
      }
      return out
    }, LATIN.source)
    for (const hit of found) leaks.push(`${path}: ${hit}`)
  }
} finally {
  await browser.close()
}

if (leaks.length) {
  console.log(`FAIL  ${leaks.length} English sentence(s) left on Arabic screens:`)
  for (const l of leaks) console.log('  - ' + l)
  process.exit(1)
}
console.log('PASS  no English sentences left on the Arabic screens checked')
