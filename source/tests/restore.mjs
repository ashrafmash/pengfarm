// The destructive half of restore: erase and put the backup back.
import puppeteer from 'puppeteer-core'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'

const BASE = process.env.BASE || 'https://ashrafmash.github.io/pengfarm/'
const OUT = '/downloads/restore-test'
const DL = OUT + '/dl'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (n, ok, d = '') => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`)
}

rmSync(OUT, { recursive: true, force: true })
mkdirSync(DL, { recursive: true })

const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] })
const client = await browser.target().createCDPSession()
await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true })
const page = await browser.newPage()
await page.setViewport({ width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const text = () => page.evaluate(() => document.body.innerText)

const addAnimal = async (weight, price) => {
  await page.evaluate(() => document.querySelector('a[href="/animals/new"]')?.click())
  await sleep(900)
  await page.type('input[name=initial_weight]', String(weight))
  await page.type('input[name=purchase_price_per_kg]', String(price))
  await page.evaluate(() => document.querySelector('form[action="/animals/new"] button').click())
  await sleep(2500)
  return /CF-\d{4}-\d{4}/.test(await text())
}

try {
  await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 40000 })
  await sleep(1500)
  await page.type('#name', 'Ashraf Shola')
  await page.type('#farm', 'Ashraf Cattle Farm')
  await page.type('#email', 'owner@farm.local')
  await page.type('#password', 'farm1234')
  await page.type('#password2', 'farm1234')
  await page.evaluate(() => document.querySelector('form button').click())
  await sleep(3000)

  // 1. one animal, then a backup of that state
  await page.evaluate(() => document.querySelector('a[href="/animals"]')?.click())
  await sleep(800)
  check('first animal saved', await addAnimal(300, 65))
  await page.evaluate(() => document.querySelector('a[href="/settings"]')?.click())
  await sleep(900)
  await page.evaluate(() => document.querySelector('a[href="/settings/backup/download"]')?.click())
  let backup = null
  for (let i = 0; i < 25 && !backup; i++) {
    await sleep(400)
    backup = readdirSync(DL).find((f) => f.startsWith('backup-')) || null
  }
  check('backup downloaded', !!backup, backup || '')

  // 2. a second animal, so the two states differ
  await page.evaluate(() => document.querySelector('a[href="/animals"]')?.click())
  await sleep(800)
  check('second animal saved', await addAnimal(420, 70))
  let t = await text()
  check('two animals on the register now', /2 records/.test(t), t.match(/\d+ records/)?.[0] || '')

  // 3. restore the one-animal backup over it
  await page.evaluate(() => document.querySelector('a[href="/settings/restore"]')?.click())
  await sleep(900)
  const input = await page.$('input[type=file]')
  await input.uploadFile(`${DL}/${backup}`)
  await page.evaluate(() => {
    const f = [...document.querySelectorAll('form')].find((x) => (x.getAttribute('action') || '').includes('restore/preview'))
    f.querySelector('button').click()
  })
  await sleep(2500)
  t = await text()
  check('confirmation screen asks for the farm name', /Type this to confirm/i.test(t), t.slice(0, 80).replace(/\n/g, ' '))

  await page.type('#confirm_name', 'Ashraf Cattle Farm')
  await page.evaluate(() => document.querySelector('form[action="/settings/restore/apply"] button').click())
  await sleep(3500)
  t = await text()
  check('restore reports what it put back', /Restored/i.test(t), t.slice(0, 120).replace(/\n/g, ' '))
  await page.screenshot({ path: `${OUT}/restore-applied.png` })

  // 4. the register is back to the state in the file
  await page.evaluate(() => document.querySelector('a[href="/animals"]')?.click())
  await sleep(1200)
  t = await text()
  check('register is back to one animal', /1 records/.test(t), t.match(/\d+ records/)?.[0] || '')
  check('the kept animal is the one from the backup', /300/.test(t))
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '))
} catch (e) {
  console.log('CRASH', e.message)
} finally {
  await browser.close()
}
const bad = results.filter((r) => !r).length
console.log(`\n${results.length - bad}/${results.length} checks passed`)
