import puppeteer from 'puppeteer-core'
import { rmSync } from 'node:fs'
const BASE = 'https://ashrafmash.github.io/pengfarm/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
rmSync('/tmp/pf-shots', { recursive: true, force: true })
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', userDataDir: '/tmp/pf-shots', args: ['--no-sandbox'] })
const p = await b.newPage()
await p.setViewport({ width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
await p.goto(BASE, { waitUntil: 'domcontentloaded' })
await p.waitForFunction(() => !document.getElementById('boot') && document.body.innerText.trim().length > 20, { timeout: 40000 })
await p.evaluate(() => {
  const f = document.querySelector('form[action="/setup"]')
  if (!f) return
  f.noValidate = true
  const set = (n, v) => { const el = f.querySelector(`[name="${n}"]`); if (el) el.value = v }
  set('name', 'أشرف'); set('farm', 'مزرعة النيل'); set('email', 'shot@check.local'); set('password', 'farm12345'); set('password2', 'farm12345')
  f.requestSubmit()
})
await sleep(2500)
await p.screenshot({ path: '/downloads/live-recovery-ar.png' })
const shots = [
  ['settings', '/downloads/live-settings-ar.png'],
  ['settings/audit', '/downloads/live-audit-ar.png'],
  ['reports/statement?type=supplier&id=1', '/downloads/live-statement-ar.png'],
  ['accounting?tab=manual', '/downloads/live-manual-ar.png'],
  ['accounting?tab=close', '/downloads/live-close-ar.png'],
]
for (const [path, file] of shots) {
  await p.goto(BASE + path, { waitUntil: 'domcontentloaded' })
  await sleep(1600)
  await p.screenshot({ path: file })
  console.log('shot', file)
}
await b.close()
