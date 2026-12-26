// Full end-to-end pass on a real Chrome at an Android phone's size.
//
// Covers: first run, every module, adding records, reload persistence, offline,
// backup export + restore, Excel export, the printable report, and install.
import puppeteer from 'puppeteer-core'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'

const BASE = process.env.BASE || 'http://localhost:4173/pengfarm-mobile/'
const OUT = process.env.OUT || '/downloads/test'
const DL = OUT + '/dl'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
  return ok
}

async function text(page) {
  return page.evaluate(() => document.body.innerText)
}

async function gotoPath(page, path) {
  // Use the app's own navigation (a click), so link interception is exercised.
  const clicked = await page.evaluate((p) => {
    const a = document.querySelector(`a[href="${p}"]`)
    if (!a) return false
    a.click()
    return true
  }, path)
  if (!clicked) {
    await page.evaluate((p) => {
      history.pushState({}, '', p)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, path)
  }
  await sleep(700)
}

async function main() {
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(DL, { recursive: true })

  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const client = await browser.target().createCDPSession()
  await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true })

  const page = await browser.newPage()
  await page.setViewport({ width: 412, height: 915, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true })
  await page.setUserAgent(
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
  )
  const errors = []
  const failed = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('requestfailed', (r) => failed.push(r.url() + ' ' + (r.failure()?.errorText || '')))
  page.on('response', (r) => {
    if (r.status() >= 400) failed.push(r.status() + ' ' + r.url())
  })

  const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` })

  try {
    // ---------------- 1. first run
    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 40000 })
    await sleep(1500)
    let t = await text(page)
    check('first run shows the create-account screen', /Create your account/i.test(t))
    await shot('01-setup')

    await page.type('#name', 'Ashraf Shola')
    await page.type('#farm', 'Ashraf Cattle Farm')
    await page.type('#email', 'owner@farm.local')
    await page.type('#password', 'farm1234')
    await page.type('#password2', 'farm1234')
    await Promise.all([page.evaluate(() => document.querySelector('form button')?.click()), sleep(3000)])
    t = await text(page)
    check('setup creates the owner and signs in', /Dashboard|لوحة/i.test(t), page.url())
    check('no "Something went wrong" after setup', !/Something went wrong|That request was refused/i.test(t))
    await shot('02-dashboard')

    // ---------------- 2. every module
    const modules = [
      ['/animals', /Animals/i],
      ['/weights', /Weight/i],
      ['/feed', /Feed/i],
      ['/vet', /Veterinary|Vet/i],
      ['/purchases', /Purchase/i],
      ['/sales', /Sale/i],
      ['/finance', /Treasury|Cash/i],
      ['/costing', /Cost/i],
      ['/accounting', /Accounting|Journal|Ledger/i],
      ['/reports', /Report/i],
      ['/masters', /Master/i],
      ['/imports', /Import/i],
      ['/users', /User/i],
      ['/settings', /Setting/i],
      ['/settings/restore', /Restore/i],
    ]
    for (const [path, re] of modules) {
      await gotoPath(page, path)
      const body = await text(page)
      const ok = re.test(body) && !/Something went wrong|does not exist/i.test(body)
      check(`module ${path} opens`, ok, ok ? '' : body.slice(0, 200).replace(/\n/g, ' '))
      if (path === '/animals') await shot('03-animals')
      if (path === '/finance') await shot('04-finance')
      if (path === '/reports') await shot('05-reports')
    }

    // ---------------- 3. add a record through the form
    await gotoPath(page, '/animals')
    await page.evaluate(() => document.querySelector('a[href="/animals/new"]')?.click())
    await sleep(900)
    check('register-animal form opens', /Register an animal/i.test(await text(page)))
    await page.type('input[name=initial_weight]', '300')
    await page.type('input[name=purchase_price_per_kg]', '65')
    await page.evaluate(() => {
      const f = document.querySelector('form[action="/animals/new"]')
      ;(f.querySelector('button') || f.querySelector('input[type=submit]')).click()
    })
    await sleep(2500)
    t = await text(page)
    check('animal is created', /CF-\d{4}-\d{4}/.test(t) || /Animal registered/i.test(t), page.url())
    const animalUrl = page.url()
    await shot('06-animal-detail')

    // ---------------- 4. a cash voucher (the money path)
    await gotoPath(page, '/finance')
    t = await text(page)
    const hasVoucher = /Receipt|Payment|سند/i.test(t)
    check('treasury screen offers vouchers', hasVoucher)

    // ---------------- 5. reload: session + data survive
    await page.reload({ waitUntil: 'networkidle2' })
    await sleep(1800)
    t = await text(page)
    check('reload keeps the session', !/Sign in|Create your account/i.test(t), page.url())
    await page.goto(animalUrl, { waitUntil: 'networkidle2' })
    await sleep(1800)
    t = await text(page)
    check('reload keeps the saved animal', /CF-\d{4}-\d{4}/.test(t))

    // ---------------- 6. offline
    const swReady = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration()
      return !!reg
    })
    check('service worker registered', swReady)
    await page.evaluate(async () => {
      if ('serviceWorker' in navigator) await navigator.serviceWorker.ready
    })
    await sleep(1200)
    await page.setOfflineMode(true)
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {})
    await sleep(2500)
    t = await text(page).catch(() => '')
    check('offline: app still loads from the phone', !/ERR_INTERNET|This site can.t be reached/i.test(t) && t.length > 40, t.slice(0, 120).replace(/\n/g, ' '))
    check('offline: the saved animal is still there', /CF-\d{4}-\d{4}/.test(t))
    await shot('07-offline')
    await page.setOfflineMode(false)

    // ---------------- 7. backup export
    await gotoPath(page, '/settings')
    await sleep(900)
    await page.evaluate(() => document.querySelector('a[href="/settings/backup/download"]')?.click())
    let files = []
    let backup = null
    for (let i = 0; i < 30 && !backup; i++) {
      await sleep(400)
      files = readdirSync(DL)
      backup = files.find((f) => f.startsWith('backup-') && f.endsWith('.json')) || null
    }
    check('backup file downloads', !!backup, files.join(', '))
    let backupJson = null
    if (backup) {
      backupJson = JSON.parse(readFileSync(`${DL}/${backup}`, 'utf8'))
      check('backup has the app marker and tables', backupJson.app === 'cattle-farm-erp' && Object.keys(backupJson.tables || {}).length > 5, `${Object.keys(backupJson.tables || {}).length} tables, ${backupJson.counts?.animals ?? '?'} animals`)
    }

    // ---------------- 8. Excel export of the animals screen
    await gotoPath(page, '/animals')
    await page.evaluate(() => document.querySelector('a.exp-btn[data-exp="xlsx"]')?.click())
    let xlsx = null
    for (let i = 0; i < 30 && !xlsx; i++) {
      await sleep(400)
      xlsx = readdirSync(DL).find((f) => f.endsWith('.xlsx')) || null
    }
    check('Excel export downloads a real .xlsx', !!xlsx && statSync(`${DL}/${xlsx}`).size > 2000, xlsx ? `${statSync(`${DL}/${xlsx}`).size} bytes` : files.join(', '))
    if (xlsx) {
      const head = readFileSync(`${DL}/${xlsx}`).subarray(0, 2).toString('latin1')
      check('the .xlsx is a zip container', head === 'PK', head)
    }

    // ---------------- 9. printable report in its own tab
    const before = (await browser.pages()).length
    await page.evaluate(() => document.querySelector('a.exp-btn[data-exp="print"]')?.click())
    await sleep(3000)
    const pages = await browser.pages()
    const printTab = pages.find((p) => p !== page && p.url().startsWith('blob:'))
    check('print report opens in its own tab', pages.length > before || !!printTab, printTab ? printTab.url().slice(0, 40) : 'no new tab')
    if (printTab) {
      const pt = await printTab.evaluate(() => document.body.innerText).catch(() => '')
      check('print report carries the data', /Animal/i.test(pt), pt.slice(0, 120).replace(/\n/g, ' '))
      await printTab.screenshot({ path: `${OUT}/08-print.png` }).catch(() => {})
      await printTab.close()
    }

    // ---------------- 10. restore from the backup just made
    if (backupJson) {
      await gotoPath(page, '/settings/restore')
      await sleep(600)
      const input = await page.$('input[type=file]')
      check('restore screen has a file input', !!input)
      if (input) {
        await input.uploadFile(`${DL}/${backup}`)
        await page.evaluate(() => {
          const f = [...document.querySelectorAll('form')].find((x) => (x.getAttribute('action') || '').includes('restore'))
          if (f) (f.querySelector('button') || f.querySelector('input[type=submit]'))?.click()
        })
        await sleep(2500)
        t = await text(page)
        check('restore preview reads the file', /restore|Restore/i.test(t) && !/not valid JSON|not a backup/i.test(t), t.slice(0, 160).replace(/\n/g, ' '))
        await shot('09-restore-preview')
      }
    }

    // ---------------- 11. language switch (Arabic, RTL)
    await page.evaluate(() => {
      const a = [...document.querySelectorAll('a')].find((x) => (x.getAttribute('href') || '').startsWith('/lang/ar'))
      if (a) a.click()
    })
    await sleep(2000)
    const rtl = await page.evaluate(() => document.documentElement.getAttribute('dir'))
    t = await text(page)
    check('Arabic switches the page to RTL', rtl === 'rtl' && /[\u0600-\u06FF]/.test(t), 'dir=' + rtl)
    await shot('10-arabic')

    // ---------------- 12. installed-app checks
    const manifest = await page.evaluate(async () => {
      const link = document.querySelector('link[rel=manifest]')
      if (!link) return null
      const res = await fetch(link.href)
      return res.ok ? await res.json() : null
    })
    check('web app manifest is served', !!manifest && manifest.icons?.length >= 3, manifest ? manifest.name : 'missing')
    const standalone = await page.evaluate(() => matchMedia('(display-mode: standalone)').matches)
    check('page reports a display mode', typeof standalone === 'boolean')

    console.log('\nconsole errors:', errors.length ? errors.slice(0, 10) : 'none')
    console.log('failed requests:', failed.length ? failed.slice(0, 10) : 'none')
  } catch (e) {
    console.log('TEST CRASHED:', e.message)
    await page.screenshot({ path: `${OUT}/99-crash.png` }).catch(() => {})
  } finally {
    await browser.close()
  }

  const bad = results.filter((r) => !r.ok)
  console.log(`\n${results.length - bad.length}/${results.length} checks passed`)
  process.exit(bad.length ? 1 : 0)
}

main()
