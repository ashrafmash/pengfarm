// Pengfarm 6.5 — the offline recovery code, proved on a phone viewport.
//
//   node tests/recover.mjs
//
// There is no email and no server, so the code shown at first run is the only
// way back into a copy whose password was forgotten. This test takes that path
// end to end: setup shows a code, the wrong code is refused, the right code
// sets a new password, the old password stops working, and issuing a new code
// from Settings cancels the old one.
import puppeteer from 'puppeteer-core'
import { rmSync } from 'node:fs'

const BASE = process.env.BASE || 'http://localhost:4173/pengfarm/'
const PROFILE = process.env.PROFILE || '/tmp/pf-recover-profile'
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

const text = (page) => page.evaluate(() => document.body.innerText)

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
  await sleep(350)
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
  page.on('dialog', (d) => d.accept().catch(() => {}))
  page.on('pageerror', (e) => errors.push(e.message))

  try {
    await goto(page, '/lang/en?next=/')
    await goto(page, '/')
    await submit(page, '/setup', {
      name: 'Owner Test', farm: 'Test Farm', email: 'owner@test.local',
      password: 'farm12345', password2: 'farm12345',
    })

    const code = await page.evaluate(() =>
      [...document.querySelectorAll('.code b')].map((b) => b.innerText.trim()).join('-')
    )
    check('setup shows a recovery code once', /^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/.test(code), code)
    check('the code screen says where to keep it', /backup/i.test(await text(page)))

    await goto(page, '/logout')
    check('signing out reaches the login screen', /sign in/i.test(await text(page)))
    check('the login screen offers recovery', /forgot your password/i.test(await text(page)))

    await goto(page, '/recover')
    await submit(page, '/recover', { email: 'owner@test.local', code: 'AAAA-BBBB-CCCC-DDDD', password: 'newpass123', password2: 'newpass123' })
    check('a wrong recovery code is refused', /do not open this copy|not open/i.test(await text(page)))

    await submit(page, '/recover', { email: 'owner@test.local', code, password: 'newpass123', password2: 'newpass123' })
    check('the right code signs in and lands on the dashboard', /dashboard/i.test(await text(page)), (await text(page)).slice(0, 60))

    await goto(page, '/logout')
    await submit(page, '/login', { email: 'owner@test.local', password: 'farm12345' })
    check('the old password no longer works', /incorrect password/i.test(await text(page)))
    await submit(page, '/login', { email: 'owner@test.local', password: 'newpass123' })
    check('the new password works', /dashboard/i.test(await text(page)))

    // A new code from Settings cancels the old one.
    await goto(page, '/settings')
    await submit(page, '/settings/recovery', { password: 'newpass123' })
    const fresh = await page.evaluate(() =>
      [...document.querySelectorAll('.code b')].map((b) => b.innerText.trim()).join('-')
    )
    check('settings issues a new code', /^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/.test(fresh) && fresh !== code, fresh)

    await goto(page, '/logout')
    await goto(page, '/recover')
    await submit(page, '/recover', { email: 'owner@test.local', code, password: 'thirdpass1', password2: 'thirdpass1' })
    check('the old code stops working after a new one is issued', /do not open this copy|not open/i.test(await text(page)))
    await submit(page, '/recover', { email: 'owner@test.local', code: fresh, password: 'thirdpass1', password2: 'thirdpass1' })
    check('the new code opens the copy', /dashboard/i.test(await text(page)))

    check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '))
  } finally {
    await browser.close()
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n===== ${results.length - failed.length}/${results.length} passed`)
  if (failed.length) process.exit(1)
}

void main()
