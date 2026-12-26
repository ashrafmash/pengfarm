import puppeteer from 'puppeteer-core'
const BASE = 'https://ashrafmash.github.io/pengfarm/'
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] })
const p = await b.newPage()
await p.setViewport({ width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
await p.goto(BASE, { waitUntil: 'networkidle2', timeout: 40000 })
await new Promise((r) => setTimeout(r, 2000))
console.log('start:', await p.title(), '|', await p.evaluate(() => document.documentElement.dir))
await p.evaluate(() => {
  const a = [...document.querySelectorAll('a')].find((x) => (x.getAttribute('href') || '') === '/lang/en?next=%2Flogin' || (x.getAttribute('href') || '').startsWith('/lang/en'))
  if (a) a.click()
})
await new Promise((r) => setTimeout(r, 2000))
console.log('after English:', await p.title(), '|', await p.evaluate(() => document.documentElement.lang + '/' + document.documentElement.dir))
await p.screenshot({ path: '/downloads/ar-shell/setup-en.png' })
// and back to Arabic, to prove the stored choice works both ways
await p.evaluate(() => {
  const a = [...document.querySelectorAll('a')].find((x) => (x.getAttribute('href') || '').startsWith('/lang/ar'))
  if (a) a.click()
})
await new Promise((r) => setTimeout(r, 2000))
console.log('back to Arabic:', await p.title(), '|', await p.evaluate(() => document.documentElement.lang + '/' + document.documentElement.dir))
await b.close()
