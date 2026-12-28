// Pengfarm 6.5 — the supplier side of the statement of account.
//
//   node tests/supplier-statement.mjs
//
// A supplier statement reads the other way round from a customer's: it shows
// what the farm owes. This proves the sign with a real purchase and a real
// payment, and that the closing balance on the printed page is the same number
// as the Accounts Payable account in the ledger — the only thing that makes a
// statement worth sending.
import puppeteer from 'puppeteer-core'
import { rmSync } from 'node:fs'

const BASE = process.env.BASE || 'http://localhost:4173/pengfarm/'
const PROFILE = '/tmp/pf-supplier-statement'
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
  await sleep(300)
}
async function submit(page, action, values) {
  await page.evaluate(
    (action, values) => {
      // The cash screen has one form per voucher type under the same action;
      // pick the one that actually carries this category.
      const forms = [...document.querySelectorAll(`form[action="${action}"]`)]
      const form = values.category
        ? forms.find((f) => f.querySelector(`option[value="${values.category}"]`)) || forms[0]
        : forms[0]
      if (!form) throw new Error('no form ' + action)
      form.noValidate = true
      for (const [k, v] of Object.entries(values)) {
        const el = form.querySelector(`[name="${k}"]`)
        if (!el) continue
        el.value = String(v)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      form.requestSubmit()
    },
    action,
    values
  )
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 25000 })
  await sleep(400)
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
const money = (s) => Number(String(s).replace(/[^\d.-]/g, '').replace(/,/g, '')) || 0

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
  await submit(page, '/masters/supplier', { code: 'SUP1', name: 'Feed Supplier', type: 'feed' })

  // a real purchase on credit: 1 head at 20/kg, 200 kg = 4,000, nothing paid
  await goto(page, '/purchases/animals')
  await submit(page, '/purchases/animals', { supplier_id: '1', price_per_kg: '20', avg_weight: '200', head_count: '1', paid_amount: '0' })

  // a real payment against the supplier: 1,000 out of the cash box
  await goto(page, '/finance')
  await submit(page, '/finance/txn', {
    direction: 'payment',
    category: 'supplier_payment',
    account_code: '1000',
    counter_code: '2000',
    amount: '1000',
    counterparty_type: 'supplier',
    counterparty_id: '1',
    date: '2026-12-20',
    description: 'Part payment to the feed supplier',
  })

  const tb = await trial(page)
  const apFromLedger = (tb['2000']?.cr || 0) - (tb['2000']?.dr || 0)

  await goto(page, '/reports/statement?type=supplier&id=1&from=2026-12-01&to=2026-12-31')
  const st = await text(page)
  check('the supplier statement lists the purchase', /PI-0001/.test(st), st.match(/PI-0001/)?.[0] || '')
  check('it lists the payment', /1,000/.test(st))
  check('the closing balance is what the farm owes: 3,000', /3,000\.00/.test(st), (st.match(/Closing balance[\s\S]{0,40}/) || [''])[0].replace(/\n/g, ' '))

  // the printed total has to agree with the ledger
  const closing = (() => {
    const rows = [...st.split('\n')]
    const i = rows.findIndex((r) => /Closing balance/i.test(r))
    return i >= 0 ? money(rows.slice(i, i + 3).join(' ')) : NaN
  })()
  check('the statement closing balance equals Accounts Payable in the ledger', Math.abs(closing - apFromLedger) < 0.01, `statement ${closing} vs ledger ${apFromLedger}`)
  check('a payable is a positive balance owed, not a negative one', closing > 0, String(closing))
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '))
} finally {
  await browser.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n===== ${results.length - failed.length}/${results.length} passed`)
if (failed.length) process.exit(1)
