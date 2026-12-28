// Pengfarm 6.5 — cancelling a posted invoice, proved with numbers.
//
//   node tests/cancel.mjs
//
// The scenario is the one a real farm gets wrong in its first week:
//
//   buy 2 head  @ 20 EGP/kg, 200 kg each        -> 8,000 capitalised
//   sell 1 head @ 25 EGP/kg, 300 kg             -> 7,500 revenue, 4,000 cost
//   cancel the sale   -> the animal is back, the ledger is where it was
//   cancel the purchase -> the herd is empty, the ledger is where it was
//
// Every figure is read off the trial balance screen, not from the database, so
// the test proves what the user sees. It also proves the refusal path: a
// purchase whose animals have been weighed since cannot be cancelled.
import puppeteer from 'puppeteer-core'
import { rmSync } from 'node:fs'

const BASE = process.env.BASE || 'http://localhost:4173/pengfarm/'
const PROFILE = process.env.PROFILE || '/tmp/pf-cancel-profile'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// VIEW=desktop runs the same suite at a laptop size; the default is the phone.
const VIEW = process.env.VIEW || 'mobile'
const VIEWPORT =
  VIEW === 'desktop'
    ? { width: 1440, height: 900 }
    : { width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true }

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
  return !!ok
}

const num = (s) => Number(String(s).replace(/[^\d.-]/g, '')) || 0
const bodyText = (page) => page.evaluate(() => document.body.innerText)

/**
 * Open a screen and wait for the program to actually draw it.
 *
 * The app boots inside the page: sql.js loads, the migrations run, then the
 * router swaps in the screen. A fixed sleep is a coin toss — on a cold profile
 * the first paint takes well over a second, and every figure below is read off
 * the rendered page.
 */
async function goto(page, path) {
  process.stdout.write(`   · ${path}\n`)
  await page.goto(BASE + path.replace(/^\//, ''), { waitUntil: 'domcontentloaded', timeout: 20000 })
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 25000 })
  await sleep(250)
}

/** Put values on a form without submitting it (so a checkbox and a weight can both land). */
async function fill(page, action, values = {}, checks = []) {
  await page.evaluate(
    (action, values, checks) => {
      const form = document.querySelector(`form[action="${action}"]`)
      if (!form) throw new Error('no form ' + action)
      form.noValidate = true
      for (const [k, v] of Object.entries(values)) {
        const el = form.querySelector(`[name="${k}"]`)
        if (!el) continue
        el.value = String(v)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      for (const id of checks) {
        const box = form.querySelector(`input[name="animal_ids"][value="${id}"]`)
        if (box) {
          box.checked = true
          box.dispatchEvent(new Event('change', { bubbles: true }))
        }
      }
    },
    action,
    values,
    checks
  )
}

/** Submit a form already filled in, and wait for the next screen. */
async function submitForm(page, action) {
  await page.evaluate((action) => {
    const form = document.querySelector(`form[action="${action}"]`)
    if (!form) throw new Error('no form ' + action)
    form.requestSubmit()
  }, action)
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 25000 })
  await sleep(300)
}

async function submit(page, action, values = {}, checks = []) {
  await fill(page, action, values, checks)
  await submitForm(page, action)
}

/** The trial balance as {code: {debit, credit, name}} plus totals. */
async function trialBalance(page) {
  await goto(page, '/accounting?tab=trial')
  await page.waitForSelector('table tbody tr', { timeout: 15000 }).catch(() => {})
  return page.evaluate(() => {
    const out = {}
    let dr = 0
    let cr = 0
    document.querySelectorAll('table tbody tr').forEach((tr) => {
      const td = [...tr.querySelectorAll('td')].map((t) => t.innerText.trim())
      if (td.length < 5) return
      const code = td[0]
      const debit = Number(td[3].replace(/[^\d.-]/g, '').replace(/,/g, '')) || 0
      const credit = Number(td[4].replace(/[^\d.-]/g, '').replace(/,/g, '')) || 0
      out[code] = { name: td[1], debit, credit }
      dr += debit
      cr += credit
    })
    const foot = document.querySelector('table tfoot')
    return { rows: out, dr, cr, foot: foot ? foot.innerText : '' }
  })
}

/** One animal row from the animals register. */
async function animalRow(page, code) {
  await goto(page, '/animals?status=')
  await page.waitForSelector('table tbody tr', { timeout: 15000 }).catch(() => {})
  return page.evaluate((code) => {
    const rows = [...document.querySelectorAll('table tbody tr')]
    const hit = rows.find((tr) => tr.innerText.includes(code))
    return hit ? hit.innerText.replace(/\s+/g, ' ').trim() : ''
  }, code)
}

async function main() {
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
  // The cancel forms ask "are you sure?" — accept it, the way a person would.
  page.on('dialog', (d) => d.accept().catch(() => {}))
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    // GitHub Pages answers every deep link with 404.html — the app shell — so a
    // document-level 404 on a navigation is how the site is built, not a fault.
    if (r.status() >= 400 && r.request().resourceType() !== 'document') errors.push(`${r.status()} ${r.url()}`)
  })
  page.on('console', (m) => {
    // "Failed to load resource" repeats the response listener above, which can
    // tell a real missing file from Pages' 404.html shell; this cannot.
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text())
  })

  try {
    await goto(page, '/lang/en?next=/')
    await goto(page, '/')
    await submit(page, '/setup', {
      name: 'Owner Test',
      farm: 'Test Farm',
      email: 'owner@test.local',
      password: 'farm12345',
      password2: 'farm12345',
    })
    check('first run creates the owner account', !(await page.evaluate(() => !!document.querySelector('form[action="/setup"]'))))

    await goto(page, '/masters?tab=suppliers')
    await submit(page, '/masters/supplier', { code: 'SUP1', name: 'مورد الأبقار', type: 'animals' })
    await goto(page, '/masters?tab=customers')
    await submit(page, '/masters/customer', { code: 'CUS1', name: 'تاجر الجملة', type: 'trader' })

    // ---- buy 2 head, 200 kg each at 20/kg = 8,000 on account
    await goto(page, '/purchases/animals')
    await submit(page, '/purchases/animals', {
      supplier_id: '1',
      price_per_kg: '20',
      avg_weight: '200',
      head_count: '2',
      paid_amount: '0',
      breed: 'Baladi',
    })
    let tb = await trialBalance(page)
    check('purchase capitalises 8,000 into the herd', tb.rows['1300']?.debit === 8000, `1300 debit ${tb.rows['1300']?.debit}`)
    check('purchase sits in accounts payable', tb.rows['2000']?.credit === 8000, `2000 credit ${tb.rows['2000']?.credit}`)
    check('ledger balances after the purchase', Math.abs(tb.dr - tb.cr) < 0.01, `Dr ${tb.dr} = Cr ${tb.cr}`)

    // ---- sell one head: 300 kg at 25/kg = 7,500
    await goto(page, '/sales')
    await fill(page, '/sales/new', { invoice_date: new Date().toISOString().slice(0, 10), customer_id: '1', price_per_kg: '25', received: '0', w_1: '300' }, ['1'])
    await submitForm(page, '/sales/new')
    tb = await trialBalance(page)
    check('sale releases the animal cost 4,000 to COGS', tb.rows['5000']?.debit === 4000, `5000 debit ${tb.rows['5000']?.debit}`)
    check('sale books 7,500 of revenue', tb.rows['4000']?.credit === 7500, `4000 credit ${tb.rows['4000']?.credit}`)
    check('one animal left in the herd at 4,000', tb.rows['1300']?.debit === 4000, `1300 debit ${tb.rows['1300']?.debit}`)
    const sold = await animalRow(page, 'CF-')
    check('the sold animal shows as sold', /Sold|مبيع/.test(sold), sold.slice(0, 90))

    // ---- cancel the sale
    await goto(page, '/sales/1')
    check('the sale invoice offers a cancel action', /cancel this invoice/i.test(await bodyText(page)))
    await submit(page, '/sales/1/cancel', { reason: 'الحيوان غلط — اتباع بدل التاني' })
    const afterSale = await bodyText(page)
    check('the invoice now says it is cancelled', /cancelled|ملغاة/i.test(afterSale), afterSale.match(/cancelled|ملغاة/i)?.[0] || '')
    tb = await trialBalance(page)
    check('cancelling the sale removes the revenue', !tb.rows['4000'] || tb.rows['4000'].credit === 0, `4000 credit ${tb.rows['4000']?.credit ?? 0}`)
    check('cancelling the sale removes the COGS', !tb.rows['5000'] || tb.rows['5000'].debit === 0, `5000 debit ${tb.rows['5000']?.debit ?? 0}`)
    check('both animals are back in the herd at 8,000', tb.rows['1300']?.debit === 8000, `1300 debit ${tb.rows['1300']?.debit}`)
    check('no receivable is left behind', !tb.rows['1100'] || tb.rows['1100'].debit === 0, `1100 debit ${tb.rows['1100']?.debit ?? 0}`)
    check('ledger balances after the sale cancellation', Math.abs(tb.dr - tb.cr) < 0.01, `Dr ${tb.dr} = Cr ${tb.cr}`)
    const back = await animalRow(page, 'CF-')
    check('the animal is live again, not sold', !/Sold|مبيع/.test(back), back.slice(0, 90))

    // ---- a second purchase whose animals have been weighed cannot be cancelled
    await goto(page, '/purchases/animals')
    await submit(page, '/purchases/animals', {
      supplier_id: '1', price_per_kg: '20', avg_weight: '150', head_count: '1', paid_amount: '0',
    })
    await goto(page, '/weights')
    await submit(page, '/weights/add', { animal_id: '3', weigh_date: new Date().toISOString().slice(0, 10), weight: '170' })
    await goto(page, '/purchases/2')
    await submit(page, '/purchases/2/cancel', { reason: 'تجربة' })
    const refusal = await bodyText(page)
    check('a purchase whose animal was weighed since is refused', /cannot be cancelled|weighed/i.test(refusal), refusal.match(/cannot be cancelled[^.]*\./i)?.[0]?.slice(0, 120) || '')

    // ---- cancel the first purchase: the two animals leave the herd
    await goto(page, '/purchases/1')
    await submit(page, '/purchases/1/cancel', { reason: 'فاتورة مورد مكررة' })
    tb = await trialBalance(page)
    // Only the second purchase (1 head, 150 kg @ 20 = 3,000) is left.
    check('cancelling the purchase takes its 8,000 out of the herd', tb.rows['1300']?.debit === 3000, `1300 debit ${tb.rows['1300']?.debit ?? 0}`)
    check('cancelling the purchase takes its 8,000 off the payable', tb.rows['2000']?.credit === 3000, `2000 credit ${tb.rows['2000']?.credit ?? 0}`)
    check('ledger balances after the purchase cancellation', Math.abs(tb.dr - tb.cr) < 0.01, `Dr ${tb.dr} = Cr ${tb.cr}`)
    await goto(page, '/animals?status=cancelled')
    const cancelled = await bodyText(page)
    check('the two animals are marked as cancelled purchases', (cancelled.match(/CF-/g) || []).length >= 2, `${(cancelled.match(/CF-/g) || []).length} rows`)

    check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
  } finally {
    await browser.close()
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n===== ${results.length - failed.length}/${results.length} passed`)
  if (failed.length) {
    console.log('FAILED:')
    for (const f of failed) console.log(` - ${f.name} ${f.detail}`)
    process.exit(1)
  }
}

void main()
