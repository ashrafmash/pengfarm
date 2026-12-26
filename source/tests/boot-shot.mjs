// The boot card only exists for a moment, so JavaScript is switched off to keep
// it on screen and photograph exactly what the user sees when the app opens.
import puppeteer from 'puppeteer-core'
const BASE = process.env.BASE || 'https://ashrafmash.github.io/pengfarm/'
const OUT = process.env.OUT || '/downloads/pf'
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] })
const p = await b.newPage()
await p.setViewport({ width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
await p.setJavaScriptEnabled(false)
await p.goto(BASE, { waitUntil: 'networkidle2', timeout: 40000 })
await new Promise((r) => setTimeout(r, 800))
const info = await p.evaluate(() => ({
  mark: document.querySelector('.boot-mark')?.textContent,
  title: document.querySelector('#boot h1')?.textContent,
  line: document.querySelector('#boot p')?.textContent,
}))
console.log(JSON.stringify(info, null, 1))
await p.screenshot({ path: `${OUT}/boot.png` })
await b.close()
