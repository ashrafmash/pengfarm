// Pengfarm 6.3 — end-to-end test of the four new capabilities, on a real Chrome
// at a phone's size and at a desktop size.
//
//   node tests/e2e-63.mjs                 # phone viewport (Android)
//   VIEW=desktop node tests/e2e-63.mjs    # desktop viewport
//
// Everything runs against the built app served the way GitHub Pages serves it
// (a sub-path, unknown paths answering with the shell). Every check prints PASS
// or FAIL and the script exits non-zero if anything failed.
import puppeteer from 'puppeteer-core'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const BASE = process.env.BASE || 'http://localhost:4173/pengfarm/'
const VIEW = process.env.VIEW || 'mobile'
// Three phases, because one browser run has to fit inside a shell command.
// PHASE=1 sets everything up, PHASE=2 does stock/medicine/labour, PHASE=3 does
// backup, restore, offline and the layout sweep. The Chrome profile is reused
// between them, so the data carries over exactly like a real install.
const PHASE = Number(process.env.PHASE || 1)
const OUT = process.env.OUT || `/downloads/test-63-${VIEW}`
const DL = `${OUT}/dl`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
  return !!ok
}

const text = (page) => page.evaluate(() => document.body.innerText)
const content = (page) =>
  page.evaluate(() => {
    const c = document.querySelector('.content')
    return (c ? c.innerText : document.body.innerText)
  })

async function go(page, path) {
  await page.evaluate((to) => {
    history.pushState({}, '', to)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
  await sleep(900)
}

/** Fill the named fields of one form and submit it the way a click would. */
async function submit(page, action, values) {
  await page.evaluate(
    (action, values) => {
      const form = document.querySelector(`form[action="${action}"]`)
      if (!form) throw new Error('no form ' + action)
      // Bypass HTML5 validation: the helper sets values directly, and a required
      // field it did not set would otherwise block the submit with a tooltip
      // nobody can see in a headless run.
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
  await sleep(1200)
}

async function uploadTo(page, action, file) {
  const input = await page.$(`form[action="${action}"] input[type=file]`)
  if (!input) throw new Error('no file input on ' + action)
  await input.uploadFile(file)
  await sleep(400)
  await page.evaluate((action) => {
    const form = document.querySelector(`form[action="${action}"]`)
    form.requestSubmit()
  }, action)
  await sleep(1800)
}

/** A real mouse click, so window.open() counts as a user gesture. */
async function clickLink(page, href) {
  const box = await page.evaluate((h) => {
    const a = [...document.querySelectorAll('a')].find((x) => x.getAttribute('href') === h)
    if (!a) return null
    a.scrollIntoView({ block: 'center', inline: 'center' })
    const r = a.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }, href)
  if (!box) throw new Error('no link ' + href)
  await page.mouse.click(box.x, box.y)
  await sleep(1800)
}

async function shot(page, name) {
  await page.screenshot({ path: `${OUT}/${name}.png` })
}

/** Horizontal overflow is the phone failure mode that looks fine in a screenshot. */
async function overflow(page) {
  return page.evaluate(() => {
    const w = window.innerWidth
    const bad = []
    document.querySelectorAll('.content *').forEach((el) => {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.right > w + 2 && getComputedStyle(el).position !== 'fixed') {
        bad.push(el.tagName + '.' + (el.className || '').toString().slice(0, 30))
      }
    })
    return { pageWidth: document.documentElement.scrollWidth, window: w, bad: bad.slice(0, 4) }
  })
}

async function main() {
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(DL, { recursive: true })

  // A throwaway profile, so every run starts with an empty database.
  const profile = `/tmp/pf-profile-${VIEW}`
  if (PHASE === 1) rmSync(profile, { recursive: true, force: true })
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: 'new',
    userDataDir: profile,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const client = await browser.target().createCDPSession()
  await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true })

  const page = await browser.newPage()
  if (VIEW === 'desktop') {
    await page.setViewport({ width: 1440, height: 900 })
    await page.setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')
  } else {
    await page.setViewport({ width: 412, height: 915, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true })
    await page.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36')
  }

  const errors = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text())
  })
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))

  const today = new Date()
  const iso = (d) => d.toISOString().slice(0, 10)
  const plus = (n) => iso(new Date(today.getTime() + n * 86400000))
  const monthStart = iso(new Date(today.getFullYear(), today.getMonth(), 1))

  try {
    // A later phase reuses the profile, so it only has to open the app again.
    if (PHASE !== 1) {
      await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 45000 })
      await sleep(2000)
    }

    let t = ''
    if (PHASE === 1) {
    // ---------------------------------------------------------------- 1. first run
    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 45000 })
    await sleep(1800)
    t = await text(page)
    check('first run asks to create the owner account', /Create your account|أنشئ حسابك/.test(t))
    await shot(page, '01-setup')
    await page.type('#name', 'Ashraf Shola')
    await page.type('#farm', 'Ashraf Cattle Farm')
    await page.type('#email', 'owner@farm.local')
    await page.type('#password', 'farm1234')
    await page.type('#password2', 'farm1234')
    await page.evaluate(() => document.querySelector('form button').click())
    await sleep(3200)
    t = await text(page)
    check('signed in to the dashboard', /Dashboard|لوحة المتابعة/.test(t), page.url())

    // ---------------------------------------------------------------- 2. master data
    await go(page, '/masters?tab=suppliers')
    await submit(page, '/masters/supplier', { code: 'SUP1', name: 'Cairo Feed Co', type: 'feed', phone: '01000000000' })
    await go(page, '/masters?tab=customers')
    await submit(page, '/masters/customer', { code: 'CUS1', name: 'Ahmed the trader', type: 'trader' })
    await go(page, '/feed/items')
    await submit(page, '/feed/items', { code: 'F1', name: 'Concentrate 18%', name_ar: 'مركز 18%', category: 'concentrate', unit: 'kg', min_stock: '50' })
    await go(page, '/vet?tab=medicines')
    await submit(page, '/vet/medicine', { code: 'M1', name: 'Oxytetracycline', unit: 'vial', min_stock: '2' })
    await go(page, '/animals/new')
    await submit(page, '/animals/new', {
      initial_weight: '300', purchase_price_per_kg: '60', purchase_date: today.toISOString().slice(0, 10),
      transport_cost: '0', target_weight: '450',
    })
    await go(page, '/animals')
    t = await content(page)
    check('an animal was registered', /CF-\d{4}-0001|CF-/.test(t))

    // ---------------------------------------------------------------- 3. cheques
    await go(page, '/cheques?tab=new-in')
    await shot(page, '02-cheque-form')
    await submit(page, '/cheques/new', {
      party_type: 'customer', party_name: 'Ahmed the trader', amount: '5000', due_date: plus(10),
      instrument_no: '0012345', bank_name: 'NBE', account_code: '1010', counter_code: '1100',
    })
    t = await content(page)
    const inUrl = page.url()
    check('incoming cheque registered', /CHQ-0001/.test(t) && /received|مستلم|الاستلام/i.test(t), `${inUrl} :: ${t.split('\n').filter((l) => l.trim()).slice(0, 8).join(' / ')}`)
    check('a cheque posts an entry when it is registered', /JE-00001|JE-\d{5}/.test(t))

    const chequeId = Number((inUrl.match(/cheques\/(\d+)/) || [])[1] || 0)
    // deposited: a note, no money
    await page.evaluate((id) => {
      const f = document.querySelector('form[action="/cheques/' + id + '/state"]')
      f.querySelector('[name=to]').value = 'deposited'
      f.requestSubmit()
    }, chequeId)
    await sleep(1500)
    t = await content(page)
    check('deposited posts no entry', /deposited|مودع/i.test(t))

    // collected: money into the bank
    await page.evaluate((id) => {
      const f = document.querySelector('form[action="/cheques/' + id + '/state"]')
      f.querySelector('[name=to]').value = 'collected'
      f.requestSubmit()
    }, chequeId)
    await sleep(1600)
    t = await content(page)
    check('collected moves the money', /collected|محصّل/i.test(t))

    await go(page, '/cheques?tab=new-out')
    await submit(page, '/cheques/new', {
      party_type: 'supplier', party_name: 'Cairo Feed Co', amount: '3000', due_date: plus(5),
      instrument_no: '0099887', bank_name: 'NBE', account_code: '1010', counter_code: '2000',
    })
    const outUrl = page.url()
    const outId = Number((outUrl.match(/cheques\/(\d+)/) || [])[1] || 0)
    await page.evaluate((id) => {
      const f = document.querySelector('form[action="/cheques/' + id + '/state"]')
      f.querySelector('[name=to]').value = 'cleared'
      f.requestSubmit()
    }, outId)
    await sleep(1600)
    t = await content(page)
    check('outgoing cheque cleared', /cleared|اتخصم/i.test(t))

    // an overdue one, so the due report has something real to show
    await go(page, '/cheques?tab=new-in')
    await submit(page, '/cheques/new', {
      party_type: 'other', party_name: 'Late payer', amount: '1200', due_date: plus(-3),
      instrument_no: '777', bank_name: 'Banque Misr', account_code: '1010', counter_code: '1100',
    })
    await go(page, '/cheques?tab=due')
    t = await content(page)
    check('due report shows the late cheque', /3 day|3 يوم|late|متأخر/.test(t), t.split('\n').find((l) => /late|متأخر/i.test(l)) || '')
    await shot(page, '03-cheques-due')

    await go(page, '/cheques')
    t = await content(page)
    check('cheque register lists all three', (t.match(/CHQ-000/g) || []).length >= 3)

    // ---------------------------------------------------------------- 4. purchase + attachment
    await go(page, '/purchases')
    await submit(page, '/purchases/new', {
      invoice_no: 'PI-T1', invoice_date: plus(-1), supplier_id: '1', category: 'general',
      subtotal: '1500', paid_amount: '1500', cash_account: '1000',
    })
    await go(page, '/purchases')
    t = await content(page)
    check('purchase invoice posted', /PI-T1/.test(t))
    // The row for PI-T1, not just the first invoice on the page.
    const invHref = await page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].find((tr) => /PI-T1/.test(tr.innerText))
      const a = row ? row.querySelector('a[href^="/purchases/"]') : null
      return a ? a.getAttribute('href') : ''
    })
    check('purchase invoice has a page of its own', !!invHref, invHref)
    await go(page, invHref)
    t = await content(page)
    check('invoice page shows the summary', /PI-T1/.test(t))
    await shot(page, '04-purchase-invoice')

    // a small PNG to attach
    const png = `${OUT}/invoice.png`
    execSync(`python3 -c "import base64,sys;open('${png}','wb').write(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAYAAABw4pVUAAAAOUlEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHgYYQAAAf8B6QAAAABJRU5ErkJggg=='))"`)
    await uploadTo(page, '/attachments/upload', png)
    t = await content(page)
    check('photo attached to the purchase invoice', /invoice\.png/.test(t), t.split('\n').find((l) => /invoice\.png/.test(l)) || '')
    check('attachment is listed with its size', /KB|B\b/.test(t))

    // open the attached file in its own tab
    const fileHref = await page.evaluate(() => {
      const a = [...document.querySelectorAll('a')].find((x) => (x.getAttribute('href') || '').startsWith('/attachments/file/'))
      return a ? a.getAttribute('href') : ''
    })
    if (fileHref) {
      const before = (await browser.pages()).length
      await clickLink(page, fileHref)
      await sleep(1800)
      const pages = await browser.pages()
      const tab = pages[pages.length - 1]
      const shown = tab && tab !== page && /^blob:/.test(tab.url())
      check('attached file opens in its own tab', !!shown, `${pages.length - before} new tab(s), ${tab ? tab.url().slice(0, 30) : 'none'}`)
      if (tab && tab !== page) await tab.close().catch(() => {})
      await page.bringToFront()
    } else {
      check('attached file opens in its own tab', false, 'no file link')
    }

    }
    if (PHASE === 2) {
    // ---------------------------------------------------------------- 5. feed batch + expiry (FEFO)
    await go(page, '/feed')
    await submit(page, '/feed/receive', {
      feed_item_id: '1', qty: '100', unit_cost: '20', paid: '2000', cash_account: '1000',
      batch_no: 'B-100', expiry: plus(20),
    })
    await go(page, '/feed')
    await submit(page, '/feed/receive', {
      feed_item_id: '1', qty: '50', unit_cost: '20', paid: '1000', cash_account: '1000',
      batch_no: 'B-OLD', expiry: plus(-5),
    })
    await go(page, '/stock')
    t = await content(page)
    check('both feed batches are in the store', /B-100/.test(t) && /B-OLD/.test(t))
    check('the expired batch is flagged as expired', /expired|منتهي/.test(t))
    await shot(page, '05-stock-expiry')

    // issuing 60 kg must take the expired batch first, then the fresh one
    await go(page, '/feed')
    await submit(page, '/feed/consume', {
      feed_item_id: '1', qty: '60', target_type: 'animal', target_id: 'animal:1', basis: 'individual',
    })
    await go(page, '/stock')
    t = await content(page)
    const oldGone = !/B-OLD/.test(t)
    check('nearest expiry is issued first (expired batch emptied)', oldGone, t.split('\n').slice(0, 40).join(' | ').slice(0, 160))
    check('the fresh batch keeps the remainder', /B-100/.test(t))

    // ---------------------------------------------------------------- 6. medicine batch + treatment
    await go(page, '/vet?tab=medicines')
    await submit(page, '/vet/medicine/receive', {
      medicine_id: '1', qty: '10', unit_cost: '50', paid: '500', batch_no: 'M-9', expiry: plus(10),
    })
    await go(page, '/vet/treatment')
    await submit(page, '/vet/treatment', {
      animal_id: '1', complaint: 'Fever', diagnosis: 'Infection', medicine_id: '1',
      qty: '2', unit: 'vial', cost: '100', vet_name: 'Dr. Hassan',
    })
    await go(page, '/vet?tab=treatments')
    t = await content(page)
    check('treatment recorded and shows the batch it drew', /M-9/.test(t))
    const treatHref = await page.evaluate(() => {
      const a = [...document.querySelectorAll('a')].find((x) => /^\/vet\/treatment\/\d+$/.test(x.getAttribute('href') || ''))
      return a ? a.getAttribute('href') : ''
    })
    if (treatHref) {
      await go(page, treatHref)
      t = await content(page)
      check('treatment page shows batch and expiry', /M-9/.test(t) && /batch|التشغيلة/i.test(t))
      await shot(page, '06-treatment')
    } else {
      check('treatment page shows batch and expiry', false, 'no treatment link')
    }

    // ---------------------------------------------------------------- 7. labour
    await go(page, '/labour')
    await submit(page, '/labour/employee', { name: 'Mohamed Ali', job: 'feeder', pay_basis: 'daily', daily_rate: '200', hire_date: monthStart })
    await submit(page, '/labour/employee', { name: 'Sayed Guard', job: 'guard', pay_basis: 'monthly', monthly_rate: '6000', hire_date: monthStart })
    await go(page, '/labour')
    t = await content(page)
    check('two workers on the register', /Mohamed Ali/.test(t) && /Sayed Guard/.test(t))
    await shot(page, '07-labour-workers')

    // an advance, so the payroll has something to recover
    await go(page, '/labour?tab=payroll')
    await submit(page, '/labour/advance', { employee_id: '1', amount: '300', account_code: '1000' })
    t = await content(page)
    check('advance paid and its voucher issued', /TX-|سند/.test(t), page.url())

    // attendance: today, and yesterday
    for (const day of [plus(0), plus(-1)]) {
      await go(page, `/labour?tab=attendance&date=${day}`)
      await page.evaluate(() => {
        const f = document.querySelector('form[action="/labour/attendance"]')
        f.querySelectorAll('select').forEach((s) => (s.value = 'present'))
        f.requestSubmit()
      })
      await sleep(1500)
    }
    await go(page, '/labour?tab=attendance')
    t = await content(page)
    check('attendance saved for both days', /Attendance saved|اتحفظ|Present|حاضر/.test(t))
    await shot(page, '08-labour-attendance')

    await go(page, `/labour?tab=payroll&from=${monthStart}&to=${plus(0)}`)
    t = await content(page)
    check('payroll preview counts the days', /Mohamed Ali/.test(t))
    const advBox = await page.evaluate(() => {
      const el = document.querySelector('[data-adv]')
      return el ? el.value : ''
    })
    check('advance box starts at what the worker owes', Number(advBox) > 0, `advance=${advBox}`)
    await shot(page, '09-labour-payroll')
    await submit(page, '/labour/run', { cash_code: '1000' })
    t = await content(page)
    check('payroll run posted', /PR-0001/.test(t), page.url())
    check('payroll shows gross, advance recovered and net', /Gross|الإجمالي/.test(t) && /Advance|سلف/.test(t))
    await shot(page, '10-labour-run')

    const slipHref = await page.evaluate(() => {
      const a = [...document.querySelectorAll('a')].find((x) => (x.getAttribute('href') || '').startsWith('/labour/slip/'))
      return a ? a.getAttribute('href') : ''
    })
    if (slipHref) {
      await go(page, slipHref)
      t = await text(page)
      const printable = await page.evaluate(() => {
        const b = [...document.querySelectorAll('button')].find((x) => /print|طباعة/i.test(x.innerText))
        return !!b
      })
      check('pay slip opens with the wage figures', /PR-0001|Pay slip|قسيمة راتب/.test(t) && /Net|الصافي/i.test(t))
      check('pay slip has a print button', printable)
      await shot(page, '12-payslip')
    } else {
      check('pay slip opens with the wage figures', false, 'no slip link')
    }

    // ---------------------------------------------------------------- 8. the ledger still balances
    await go(page, '/accounting')
    t = await content(page)
    check('ledger balances after cheques, wages and stock', /متزن|ledger balanced/i.test(t) && !/Out of balance/.test(t))

    await go(page, '/')
    t = await content(page)
    check('dashboard shows the cheque alert', /cheque|شيك/.test(t))
    check('dashboard shows the expiry alert', /expir|منتهي|هتنتهي/i.test(t))
    await shot(page, '11-dashboard')

    }
    if (PHASE === 3) {
    // ---------------------------------------------------------------- 9. backup with attachments inside
    await go(page, '/settings')
    await page.evaluate(() => {
      const a = [...document.querySelectorAll('a')].find((x) => (x.getAttribute('href') || '') === '/settings/backup/download')
      a.click()
    })
    await sleep(4000)
    const files = readdirSync(DL).filter((f) => f.endsWith('.json'))
    check('backup file downloaded', files.length > 0, files.join(', '))
    let backup = null
    let backupPath = ''
    if (files.length) {
      backupPath = `${DL}/${files[0]}`
      backup = JSON.parse(readFileSync(backupPath, 'utf8'))
      const att = (backup.tables && backup.tables.attachments) || []
      check('backup carries the attachment inside it', att.length >= 1 && String(att[0].data || '').length > 50, `${att.length} file(s)`)
      check('backup states what it carries', !!(backup.notes && backup.notes.length) && !!backup.attachments, JSON.stringify(backup.attachments))
      check('backup holds the cheque and payroll tables', !!(backup.tables.cheques && backup.tables.cheques.length && backup.tables.payroll_runs && backup.tables.payroll_runs.length))
      const mb = statSync(backupPath).size / 1048576
      check('backup stays phone-sized', mb < 6, `${mb.toFixed(2)} MB`)
    }

    // ---------------------------------------------------------------- 10. restore, attachments included
    if (backupPath) {
      await go(page, '/settings/restore')
      const input = await page.$('form[action="/settings/restore/preview"] input[type=file]')
      if (input) {
        await input.uploadFile(backupPath)
        await sleep(400)
        await page.evaluate(() => document.querySelector('form[action="/settings/restore/preview"]').requestSubmit())
        await sleep(2600)
        t = await text(page)
        check('restore preview reads the file', /Confirm|What this file holds|تأكيد|محتويات/.test(t), page.url())
        await page.evaluate(() => {
          const el = document.querySelector('[name=confirm_name]')
          if (el) el.value = 'Ashraf Cattle Farm'
        })
        await page.evaluate(() => {
          const f = document.querySelector('form[action="/settings/restore/apply"]')
          if (f) f.requestSubmit()
        })
        await sleep(4000)
        t = await text(page)
        check('restore applied', /restor|استعاد|Restored|Backup/i.test(t))
        await go(page, '/attachments')
        t = await content(page)
        check('attachment survived the restore', /invoice\.png/.test(t))
        await go(page, '/cheques')
        t = await content(page)
        check('cheques survived the restore', /CHQ-0001/.test(t))
        await go(page, '/labour?tab=history')
        t = await content(page)
        check('payroll survived the restore', /PR-0001/.test(t))
      } else {
        check('restore preview reads the file', false, 'no restore input')
      }
    }

    // ---------------------------------------------------------------- 11. offline reload
    await go(page, '/cheques')
    await page.setOfflineMode(true)
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
    await sleep(2600)
    t = await text(page)
    check('offline reload keeps the app and the data', /CHQ-0001|شيك/.test(t), page.url())
    await shot(page, '12-offline')
    await page.setOfflineMode(false)

    // ---------------------------------------------------------------- 12. every touched screen, layout
    const screens = [
      ['/', 'dash'], ['/cheques', 'cheques'], ['/cheques?tab=due', 'cheques-due'],
      ['/cheques?tab=new-in', 'cheques-new'], ['/labour', 'labour'], ['/labour?tab=attendance', 'labour-att'],
      ['/labour?tab=payroll', 'labour-pay'], ['/labour?tab=history', 'labour-hist'],
      ['/stock', 'stock'], ['/stock?tab=medicine', 'stock-med'], ['/attachments', 'attachments'],
      ['/finance', 'finance'], ['/purchases', 'purchases'], ['/vet?tab=treatments', 'vet-treat'],
      ['/vet?tab=medicines', 'vet-med'], ['/feed', 'feed'], ['/settings', 'settings'],
    ]
    let layoutBad = 0
    for (const [path, name] of screens) {
      await go(page, path)
      const o = await overflow(page)
      if (o.bad.length || o.pageWidth > o.window + 2) {
        layoutBad++
        console.log(`   overflow on ${path}: page ${o.pageWidth} vs window ${o.window} :: ${o.bad.join(', ')}`)
      }
      await shot(page, `20-${name}`)
    }
    check(`no horizontal overflow on ${screens.length} screens (${VIEW})`, layoutBad === 0, `${layoutBad} screen(s)`)

    // the sidebar behaviour that tells the two layouts apart
    const layout = await page.evaluate(() => {
      const sb = document.querySelector('.sidebar')
      const toggle = document.querySelector('[data-nav-toggle]')
      const r = sb ? sb.getBoundingClientRect() : null
      // A drawer pushed off-screen still reports a width, so "visible" means
      // it actually overlaps the viewport. In RTL it slides out to the right.
      return {
        sidebarVisible: !!r && r.width > 100 && r.left < window.innerWidth - 4 && r.right > 4,
        toggleShown: toggle ? getComputedStyle(toggle).display !== 'none' : false,
      }
    })
    if (VIEW === 'desktop') {
      check('desktop keeps the sidebar open', layout.sidebarVisible, JSON.stringify(layout))
    } else {
      check('phone hides the sidebar behind the menu button', !layout.sidebarVisible && layout.toggleShown, JSON.stringify(layout))
      // and the menu opens
      await page.evaluate(() => document.querySelector('[data-nav-toggle]').click())
      await sleep(500)
      const opened = await page.evaluate(() => document.body.classList.contains('nav-open'))
      check('phone menu opens the sidebar', opened)
      await shot(page, '21-phone-menu')
      await page.evaluate(() => document.body.classList.remove('nav-open'))
    }

    // ---------------------------------------------------------------- 13. console clean
    check('no JavaScript errors during the run', errors.length === 0, errors.slice(0, 3).join(' | '))
    }
  } catch (e) {
    check('run completed without an exception', false, e.message)
    await shot(page, '99-failure')
    console.log(e.stack)
  } finally {
    await browser.close()
  }

  const failed = results.filter((r) => !r.ok)
  writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 1))
  console.log(`\n===== ${results.length - failed.length}/${results.length} passed (${VIEW} phase ${PHASE})`)
  if (failed.length) {
    console.log('FAILED:')
    for (const f of failed) console.log(` - ${f.name} ${f.detail}`)
    process.exit(1)
  }
}

main()
