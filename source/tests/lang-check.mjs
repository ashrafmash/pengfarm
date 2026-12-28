// Arabic check: open every screen and list the visible lines that are still
// English. Anything printed here is a missing dictionary entry.
import puppeteer from 'puppeteer-core'

const BASE = process.env.BASE || 'http://localhost:4173/pengfarm/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage()
await page.setViewport({ width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
const errors = []
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))

await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 40000 })
await sleep(1600)
const t = await page.evaluate(() => document.body.innerText)
if (/Create your account|أنشئ حسابك/.test(t)) {
  await page.type('#name', 'Ashraf Shola')
  await page.type('#farm', 'Ashraf Cattle Farm')
  await page.type('#email', 'owner@farm.local')
  await page.type('#password', 'farm1234')
  await page.type('#password2', 'farm1234')
  await page.evaluate(() => document.querySelector('form button').click())
  await sleep(3000)
}

const pages = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      '/', '/cheques', '/cheques?tab=due', '/cheques?tab=new-in', '/cheques?tab=new-out',
      '/labour', '/labour?tab=attendance', '/labour?tab=payroll', '/labour?tab=history',
      '/stock', '/stock?tab=medicine', '/attachments',
      '/animals', '/weights', '/feed', '/vet', '/vet?tab=vaccinations', '/vet?tab=treatments',
      '/vet?tab=medicines', '/vet?tab=mortality', '/vet/treatment',
      '/purchases', '/purchases/animals', '/sales', '/finance', '/costing', '/accounting',
      '/reports', '/masters', '/imports', '/users', '/settings',
    ]

let bad = 0
for (const p of pages) {
  await page.evaluate((to) => {
    history.pushState({}, '', to)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, p)
  await sleep(900)
  const lines = await page.evaluate(() => {
    const c = document.querySelector('.content') || document.body
    return c.innerText.split('\n').map((s) => s.trim()).filter(Boolean)
  })
  // Latin words of 3+ letters that are not account codes, numbers or known names
  const suspect = lines.filter((l) => /[A-Za-z]{3,}/.test(l) && !/^[A-Z]{1,3}$/.test(l))
  if (suspect.length) {
    console.log(`\n--- ${p}`)
    for (const l of suspect.slice(0, 30)) console.log('   ' + l.slice(0, 110))
    bad += suspect.length
  }
}
console.log(`\n=== ${bad} suspect line(s)`)
console.log(errors.length ? errors.join('\n') : 'no page errors')
await browser.close()
