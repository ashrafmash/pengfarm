// Pengfarm 6.5 — data safety on the phone: daily copies and a save that fails.
//
//   node tests/safety.mjs
//
// Two things a phone-only program must not get wrong:
//
//   1. a day that went wrong must be undoable without a manual backup — the
//      program keeps the last seven mornings by itself;
//   2. a save that failed must never look like a save that worked. Before 6.5
//      the screen moved on and the change was gone.
//
// The second is proved by breaking IndexedDB on purpose before the page loads:
// every write to the database file throws, exactly as it does when the phone is
// out of space.
import puppeteer from 'puppeteer-core'
import { rmSync } from 'node:fs'

const BASE = process.env.BASE || 'http://localhost:4173/pengfarm/'
const PROFILE = process.env.PROFILE || '/tmp/pf-safety-profile'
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
  await sleep(300)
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
  await sleep(900)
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
    await goto(page, '/masters?tab=suppliers')
    await submit(page, '/masters/supplier', { code: 'SUP1', name: 'First Supplier', type: 'animals' })

    // The day's copy is written when the program opens. Clear the one written
    // before the supplier existed, so this run has a morning to go back to that
    // already contains it.
    await page.evaluate(async () => {
      await new Promise((resolve) => {
        const req = indexedDB.open('pengfarm', 1)
        req.onsuccess = () => {
          const db = req.result
          const store = db.transaction('files', 'readwrite').objectStore('files')
          const keys = store.getAllKeys()
          keys.onsuccess = () => {
            for (const k of keys.result) if (String(k).startsWith('snap:')) store.delete(k)
          }
          store.transaction.oncomplete = () => {
            db.close()
            resolve()
          }
        }
        req.onerror = () => resolve()
      })
    })
    await goto(page, '/settings')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 25000 })
    await sleep(600)
    const settings = await text(page)
    const today = new Date().toISOString().slice(0, 10)
    check('settings lists a daily copy for today', settings.includes(today), today)
    check('the daily copy has a way back', /go back to this day/i.test(settings))

    // Something goes wrong after the morning copy: a supplier that should not exist.
    await goto(page, '/masters?tab=suppliers')
    await submit(page, '/masters/supplier', { code: 'SUP2', name: 'Mistake Supplier', type: 'general' })
    check('the mistake is in the register before the restore', /Mistake Supplier/.test(await text(page)))

    await goto(page, '/settings')
    await page.evaluate((today) => {
      const form = document.querySelector('form[action="/settings/snapshots/restore"]')
      form.noValidate = true
      form.querySelector('[name="date"]').value = today
      form.requestSubmit()
    }, today)
    await sleep(3200) // the screen reloads itself after a restore
    await goto(page, '/masters?tab=suppliers')
    const after = await text(page)
    check('going back to the morning removes the mistake', !/Mistake Supplier/.test(after))
    check('and keeps what was there that morning', /First Supplier/.test(after))

    // ---- a save that fails must say so and must not move the screen
    const page2 = page
    await goto(page2, '/masters?tab=suppliers')
    // Break the write path only now, so the program loads normally and the
    // failure lands exactly where a full disk would put it: on the save.
    await page2.evaluate(() => {
      const original = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'files') throw new Error('QuotaExceededError: the phone is out of space')
        return original.apply(this, args)
      }
    })
    const before = page2.url()
    await submit(page2, '/masters/supplier', { code: 'SUP3', name: 'Lost Supplier', type: 'general' })
    await sleep(800)
    const warned = await text(page2)
    check('a failed save shows a blocking warning', /Data not saved/.test(warned))
    check('the warning says the work is not on the phone', /not on the phone/i.test(warned))
    check('the screen does not move on as if it had saved', page2.url() === before, `${before} -> ${page2.url()}`)

    check('no page errors on the normal path', errors.length === 0, errors.slice(0, 2).join(' | '))
  } finally {
    await browser.close()
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n===== ${results.length - failed.length}/${results.length} passed`)
  if (failed.length) {
    for (const f of failed) console.log(` - ${f.name} ${f.detail}`)
    process.exit(1)
  }
}

void main()
