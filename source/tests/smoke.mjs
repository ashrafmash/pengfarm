// End-to-end check on a real Chrome, at an Android phone's size.
import puppeteer from 'puppeteer-core'

const BASE = process.env.BASE || 'http://localhost:4173/pengfarm-mobile/'
const OUT = process.env.OUT || '/downloads/test'
const SHOTS = process.env.SHOTS || '1'

const log = (...a) => console.log('[test]', ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function open() {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 412, height: 915, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true })
  await page.setUserAgent(
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
  )
  const errors = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text())
  })
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  return { browser, page, errors }
}

export async function shot(page, name) {
  if (SHOTS !== '1') return
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false })
}

async function main() {
  const { browser, page, errors } = await open()
  try {
    log('opening', BASE)
    await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 })
    await sleep(1500)
    log('title:', await page.title())
    log('url:', page.url())
    const body = await page.evaluate(() => document.body.innerText.slice(0, 800))
    log('body:', JSON.stringify(body))
    await shot(page, '01-first-run')
  } finally {
    log('errors:', errors.length ? errors : 'none')
    await browser.close()
  }
}

if (process.argv[1].endsWith('smoke.mjs')) main()
