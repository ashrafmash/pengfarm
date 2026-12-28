// Pengfarm 6.5 — the live build, checked on the live URL.
//
//   node tests/live.mjs
//
// Three things only the live site can answer: which build is actually being
// served, whether the version on screen is the one that was published, and
// whether the install offer behaves — visible in a browser tab, gone when the
// program is already running from the home screen.
const BASE = process.env.BASE || 'https://ashrafmash.github.io/pengfarm/'
import puppeteer from 'puppeteer-core'
import { rmSync } from 'node:fs'

const PROFILE = '/tmp/pf-live-profile'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (n, ok, d = '') => {
  results.push({ n, ok: !!ok, d })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`)
}

rmSync(PROFILE, { recursive: true, force: true })
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  userDataDir: PROFILE,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage()
await page.setViewport({ width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))

async function open() {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 40000 })
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 40000 })
  await sleep(400)
}

try {
  // what the site says it is serving
  const sw = await page.goto(new URL('sw.js', BASE).href, { waitUntil: 'domcontentloaded' })
  const swText = await sw.text()
  const cache = (swText.match(/const VERSION = "([0-9a-f]+)"/) || [])[1] || ''
  check('the live service worker is the published build', cache === 'aaa0e1e99f62', cache)

  await open()
  const signIn = await page.evaluate(() => document.body.innerText)
  check('the live site answers', signIn.length > 40)

  // the version on screen: the sidebar footer, after signing in
  await page.evaluate(() => {
    const form = document.querySelector('form[action="/setup"]')
    if (!form) return
    form.noValidate = true
    const set = (name, value) => {
      const el = form.querySelector(`[name="${name}"]`)
      if (el) el.value = value
    }
    set('name', 'Live Check')
    set('farm', 'Live Farm')
    set('email', 'live@check.local')
    set('password', 'farm12345')
    set('password2', 'farm12345')
    form.requestSubmit()
  })
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 30000 })
  await sleep(600)
  // After setup the program shows the recovery code once; the sidebar is behind
  // it, so open the dashboard before reading the version off it.
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 30000 })
  await sleep(600)
  const afterSetup = await page.evaluate(() => document.body.innerText)
  const versionOnScreen = (afterSetup.match(/v(\d+\.\d+\.\d+)/) || [])[1] || ''
  check('the sidebar reports 6.5.0', versionOnScreen === '6.5.0', versionOnScreen)

  await page.goto(new URL('settings', BASE).href, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 30000 })
  await sleep(500)
  const settings = await page.evaluate(() => document.body.innerText)
  check('Settings reports 6.5.0 and the release date', /6\.5\.0/.test(settings), (settings.match(/6\.5\.0[^\n]{0,30}/) || [''])[0])
  // The live copy opens in Arabic, so the cards are read in Arabic — which is
  // also the check that the new screens are translated on the live build.
  check('Settings shows the daily copies card', /نسخ يومية/.test(settings))
  check('Settings shows the recovery card', /كود الاسترجاع/.test(settings))
  check('Settings shows the audit trail link', /سجل التدقيق/.test(settings))
  check('Settings shows the install card', /ثبّت على الموبايل/.test(settings))

  // The install offer: on the sign-in screen in a normal tab, and gone when the
  // program is running from the home screen (display-mode: standalone).
  await page.goto(new URL('logout', BASE).href, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 30000 })
  await sleep(400)
  const installTab = await page.evaluate(() => {
    const box = document.querySelector('[data-install-box]')
    if (!box) return 'missing'
    return getComputedStyle(box).display === 'none' ? 'hidden' : 'visible'
  })
  check('the install button shows on the sign-in screen in a browser tab', installTab === 'visible', installTab)

  const installed = await browser.newPage()
  await installed.setViewport({ width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  await installed.evaluateOnNewDocument(() => {
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) =>
      q === '(display-mode: standalone)'
        ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }
        : real(q)
  })
  await installed.goto(new URL('login', BASE).href, { waitUntil: 'domcontentloaded' })
  await installed.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 30000 })
  await sleep(500)
  const installStandalone = await installed.evaluate(() => {
    const box = document.querySelector('[data-install-box]')
    if (!box) return 'missing'
    return getComputedStyle(box).display === 'none' ? 'hidden' : 'visible'
  })
  check('the install button is gone when opened from the home screen', installStandalone === 'hidden', installStandalone)
  await installed.close()

  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '))
} finally {
  await browser.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n===== ${results.length - failed.length}/${results.length} passed`)
if (failed.length) process.exit(1)
