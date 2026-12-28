// Pengfarm 6.5 — the accountant's tools: manual entry, closed periods, a printed
// statement, and the audit trail. Run: node tests/books.mjs
import puppeteer from 'puppeteer-core'
import { rmSync } from 'node:fs'

const BASE = process.env.BASE || 'http://localhost:4173/pengfarm/'
const PROFILE = '/tmp/pf-books-profile'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// VIEW=desktop runs the same suite at a laptop size; the default is the phone.
const VIEW = process.env.VIEW || 'mobile'
const VIEWPORT =
  VIEW === 'desktop'
    ? { width: 1440, height: 900 }
    : { width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
const results = []
const check = (n, ok, d = '') => {
  results.push({ n, ok: !!ok, d })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`)
}
const text = (p) => p.evaluate(() => document.body.innerText)

async function goto(page, path) {
  await page.goto(BASE + path.replace(/^\//, ''), { waitUntil: 'domcontentloaded', timeout: 20000 })
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 25000 })
  await sleep(250)
}
async function submit(page, action, values) {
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
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 25000 })
  await sleep(450)
}
async function trial(page) {
  await goto(page, '/accounting?tab=trial')
  await page.waitForSelector('table tbody tr', { timeout: 15000 }).catch(() => {})
  return page.evaluate(() => {
    const out = {}
    document.querySelectorAll('table tbody tr').forEach((tr) => {
      const td = [...tr.querySelectorAll('td')].map((t) => t.innerText.trim())
      if (td.length < 5) return
      out[td[0]] = {
        dr: Number(td[3].replace(/[^\d.-]/g, '').replace(/,/g, '')) || 0,
        cr: Number(td[4].replace(/[^\d.-]/g, '').replace(/,/g, '')) || 0,
      }
    })
    return out
  })
}

rmSync(PROFILE, { recursive: true, force: true })
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  userDataDir: PROFILE,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage()
await page.setViewport(VIEWPORT)
const errors = []
page.on('dialog', (d) => d.accept().catch(() => {}))
page.on('pageerror', (e) => errors.push(e.message))
try {
  await goto(page, '/lang/en?next=/')
  await goto(page, '/')
  await submit(page, '/setup', { name: 'Owner', farm: 'Test Farm', email: 'o@t.local', password: 'farm12345', password2: 'farm12345' })
  await goto(page, '/masters?tab=suppliers')
  await submit(page, '/masters/supplier', { code: 'SUP1', name: 'Supplier One', type: 'animals' })
  await goto(page, '/masters?tab=customers')
  await submit(page, '/masters/customer', { code: 'CUS1', name: 'Customer One' })
  await goto(page, '/purchases/animals')
  await submit(page, '/purchases/animals', { supplier_id: '1', price_per_kg: '20', avg_weight: '200', head_count: '1', paid_amount: '0' })
  await goto(page, '/sales')
  await page.evaluate(() => {
    const b = document.querySelector('input[name="animal_ids"]')
    b.checked = true
  })
  await submit(page, '/sales/new', { invoice_date: '2026-12-20', customer_id: '1', price_per_kg: '25', received: '0', w_1: '300' })

  // a manual entry: 1,000 of rent paid outside the program
  await goto(page, '/accounting?tab=manual')
  await submit(page, '/accounting/journal', {
    entry_date: '2026-12-21', description: 'Rent paid outside the program',
    code_0: '1900', dr_0: '1000', code_1: '1000', cr_1: '1000',
  })
  let tb = await trial(page)
  check('a manual entry posts to the ledger', tb['1900']?.dr === 1000 && tb['1000']?.cr === 1000, `1900 dr ${tb['1900']?.dr}, 1000 cr ${tb['1000']?.cr}`)

  await goto(page, '/accounting?tab=manual')
  await submit(page, '/accounting/journal', { entry_date: '2026-12-21', description: 'Wrong', code_0: '1900', dr_0: '500', code_1: '1000', cr_1: '400' })
  check('an unbalanced entry is refused', /do not equal credits/i.test(await text(page)))

  await goto(page, '/reports/statement?type=customer&id=1&from=2026-12-01&to=2026-12-31')
  const st = await text(page)
  check('the customer statement shows the sale', /SL-0001/.test(st), st.match(/SL-0001/)?.[0] || '')
  check('the statement carries a closing balance', /closing balance/i.test(st))

  await goto(page, '/accounting?tab=close')
  await submit(page, '/accounting/close', { period: '2026-12', notes: 'year end' })
  check('the month is closed', /reopen/i.test(await text(page)))
  tb = await trial(page)
  check('the closing entry zeroes revenue in the ledger', !tb['4000'] || tb['4000'].cr === 0, `4000 cr ${tb['4000']?.cr ?? 0}`)
  check('the result moved to retained earnings', (tb['3900']?.cr || 0) !== 0, `3900 cr ${tb['3900']?.cr ?? 0}`)

  await goto(page, '/accounting?tab=manual')
  await submit(page, '/accounting/journal', { entry_date: '2026-12-22', description: 'Late', code_0: '1900', dr_0: '10', code_1: '1000', cr_1: '10' })
  check('posting into a closed month is refused', /is closed/i.test(await text(page)))

  await goto(page, '/accounting?tab=close')
  await submit(page, '/accounting/reopen', { period: '2026-12', reason: 'test' })
  await goto(page, '/accounting?tab=manual')
  await submit(page, '/accounting/journal', { entry_date: '2026-12-22', description: 'After reopen', code_0: '1900', dr_0: '10', code_1: '1000', cr_1: '10' })
  check('after reopening, posting works again', !/is closed/i.test(await text(page)))

  await goto(page, '/settings/audit')
  const au = await text(page)
  check('the audit trail lists the manual entry', /journal\.manual/.test(au))
  check('the audit trail lists the close and the reopen', /period\.close/.test(au) && /period\.reopen/.test(au))
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '))
} finally {
  await browser.close()
}
const failed = results.filter((r) => !r.ok)
console.log(`\n===== ${results.length - failed.length}/${results.length} passed`)
if (failed.length) process.exit(1)
