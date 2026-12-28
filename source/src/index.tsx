import { Hono } from 'hono'
import { seedCoa } from './lib/coa'
import { createSessionCookie, readSession, clearSession, hashPassword, verifyPassword, type Session } from './lib/auth'
import { guard as roleGuard, navRoles } from './lib/roles'
import { getSetting, esc } from './lib/util'
import { seedDemoData } from './lib/seed'
import { layout, installBox } from './lib/layout'
import { btn, page } from './lib/ui'
import { toArabicPage } from './lib/i18n'
import { ensureCsrfToken, csrfFailed, injectCsrfFields } from './lib/csrf'
import dashboard from './routes/dashboard'
import animals from './routes/animals'
import weights from './routes/weights'
import feed from './routes/feed'
import vet from './routes/vet'
import purchases from './routes/purchases'
import sales from './routes/sales'
import finance from './routes/finance'
import cheques from './routes/cheques'
import labour from './routes/labour'
import stock from './routes/stock'
import attachments from './routes/attachments'
import costing from './routes/costing'
import accounting from './routes/accounting'
import reports from './routes/reports'
import masters from './routes/masters'
import exportRoutes from './routes/export'
import settings from './routes/settings'
import imports from './routes/imports'
import users from './routes/users'
import { setApp } from './lib/selfref'
import { readCookie, writeCookie } from './lib/cookies'
import { newRecoveryCode, setRecoveryCode, checkRecoveryCode } from './lib/recovery'

export type Bindings = {
  DB: D1Database
  SEED_DEMO?: string
  /** Daily copies on the phone. Absent in a copy that has no browser storage. */
  SNAPSHOTS?: {
    list: () => Promise<{ date: string; bytes: number }[]>
    restore: (date: string) => Promise<void>
  }
}

/**
 * Session signing key. Exactly one source: a key generated inside this install's
 * own database on first use. There is deliberately no environment override and no
 * shipped default, so two copies of this program can never share a signing key and
 * a cookie stolen from one machine is worthless on another.
 */
export async function sessionSecret(c: any): Promise<string> {
  const stored = await getSetting(c.env.DB, 'session_secret', '')
  if (stored) return stored
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  const made = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  // INSERT OR IGNORE, not REPLACE: if a concurrent first request already wrote a
  // key, keep theirs. Replacing would invalidate the cookie that request just
  // issued and log the user straight back out.
  await c.env.DB.prepare(`INSERT OR IGNORE INTO settings (key,value) VALUES ('session_secret', ?)`).bind(made).run()
  const settled = await getSetting(c.env.DB, 'session_secret', '')
  return settled || made
}
export type Env = { Bindings: Bindings; Variables: { user: Session; csrf: string } }

const app = new Hono<Env>()

// ---------------- language: English (default) or Arabic ----------------
// The routes render English; Arabic is produced at the response edge by
// src/lib/i18n.ts, so the accounting logic is never touched by translation.
type Lang = 'en' | 'ar'
function cookieValue(c: any, name: string): string | undefined {
  return readCookie(name)
}
function currentLang(c: any): Lang {
  // Arabic first. The farm this program is for works in Arabic, so a copy with
  // no language choice recorded opens in Arabic and right-to-left. The English
  // switch in the top bar stores its choice and that always wins afterwards.
  return cookieValue(c, 'lang') === 'en' ? 'en' : 'ar'
}

app.get('/lang/:code', (c) => {
  const code = c.req.param('code') === 'ar' ? 'ar' : 'en'
  const back = c.req.query('next') || '/'
  const target = back.startsWith('/') ? back : '/'
  writeCookie('lang', code, { maxAge: 31536000 })
  return new Response(null, { status: 302, headers: { Location: target } })
})

// ---------------- CSRF: token, then enforcement ----------------
// Registered first so the token exists before any route runs, and so the
// injection below runs last — after the Arabic pass — and therefore sees the
// final markup. See src/lib/csrf.ts for why this pattern is used.
const CSRF_SKIP = (p: string) => p.startsWith('/static') || p.startsWith('/lang') || p === '/health'

app.use('*', async (c, next) => {
  if (CSRF_SKIP(c.req.path)) return next()
  // Mint on the way in: a cookie set here still goes out on a redirect.
  const token = ensureCsrfToken(c)
  c.set('csrf', token)
  await next()
  // Fill every POST form with the hidden field on the way out.
  const res = c.res
  if (!(res.headers.get('content-type') || '').includes('text/html')) return
  const html = await res.text()
  const headers = new Headers(res.headers)
  headers.delete('content-length')
  c.res = new Response(injectCsrfFields(html, token), { status: res.status, headers })
})

// A POST without a matching token is refused before it can touch the database.
// This runs after the token middleware's "before" and before the auth guard, so
// a forged request never reaches a route.
app.use('*', async (c, next) => {
  if (CSRF_SKIP(c.req.path)) return next()
  if (await csrfFailed(c)) {
    return c.html(
      `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Request refused</title>
<link rel="stylesheet" href="/static/app.css"><link rel="stylesheet" href="/static/style.css"></head>
<body><div class="auth-wrap"><div class="auth-card">
<h1>That request was refused</h1>
<p class="s">The form did not carry this browser's security token, so it was not applied. Nothing was posted to the ledger.</p>
<p class="s">This normally means the page was open for a long time, or the submission came from another website.</p>
<p><a class="btn btn-primary" href="/">Back to the dashboard</a> <a class="btn" href="/login">Sign in again</a></p>
</div></div></body></html>`,
      403
    )
  }
  await next()
})

// Registered before the routes so it wraps every HTML response, including login.
app.use('*', async (c, next) => {
  await next()
  if (currentLang(c) !== 'ar') return
  const res = c.res
  if (!(res.headers.get('content-type') || '').includes('text/html')) return
  const body = await res.text()
  const headers = new Headers(res.headers)
  headers.delete('content-length')
  c.res = new Response(toArabicPage(body), { status: res.status, headers })
})

// The sidebar only shows what this role can open. Done at the response edge so
// the routes stay untouched and a hidden link is never the only protection —
// the guard above still refuses the page itself.
app.use('*', async (c, next) => {
  await next()
  const res = c.res
  if (!(res.headers.get('content-type') || '').includes('text/html')) return
  const user = c.get('user') as any
  if (!user) return
  const body = await res.text()
  const filtered = body.replace(
    /<a href="(\/[a-z-]*)" class="nav-item([^"]*)">[\s\S]*?<\/a>/g,
    (m, href: string) => (navRoles(href).includes(user.role) ? m : '')
  )
  const headers = new Headers(res.headers)
  headers.delete('content-length')
  c.res = new Response(filtered, { status: res.status, headers })
})

// Static assets in public/ are served automatically by Cloudflare Pages.
// (Do NOT use hono/cloudflare-workers serveStatic here — it needs the
// __STATIC_CONTENT binding, which Pages does not provide.)

// ---------------- bootstrap (runs for EVERY request, fails loudly) ----------------
// Design rules, learned the hard way:
//  1. It must run for ANY request — not just POST /login. Otherwise a fresh
//     database renders a perfectly healthy-looking, completely EMPTY app.
//  2. If it fails it must FAIL LOUDLY. Silent failure is worse than a crash:
//     the operator sees a working system while the ledger is empty.
//  3. It must NEVER destroy data. Demo seeding is allowed only on a genuinely
//     empty database. If business rows already exist, that is REAL data and we
//     refuse to touch it — a missing 'seeded' flag is not permission to wipe.
let booted = false
let bootPromise: Promise<void> | null = null
let bootError: string | null = null

async function countRows(db: D1Database, table: string): Promise<number> {
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>()
  return r?.n ?? 0
}

async function bootstrap(db: D1Database, seedDemo = true) {
  if (booted) return
  if (!bootPromise) {
    bootPromise = (async () => {
      // Chart of accounts is idempotent (it self-checks before inserting).
      await seedCoa(db)

      const flag = await db.prepare(`SELECT value FROM settings WHERE key='seeded'`).first<any>()
      const animals = await countRows(db, 'animals')

      // Already seeded and holding data — nothing to do.
      if (flag && animals > 0) { booted = true; return }

      // A 'seeded' flag with zero animals is a broken state. Repair it without
      // deleting anything: if there are genuine business rows, the flag was
      // simply never committed, so mark it and move on.
      if (animals > 0 || (await countRows(db, 'journal_lines')) > 0) {
        console.warn('bootstrap: business data exists without a seeded flag — marking ready, no data touched')
        await db.prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES ('seeded', datetime('now'))`).run()
        booted = true
        return
      }

      // Clean install (SEED_DEMO=false): chart of accounts only. NO user and no
      // demo data — the owner creates their own login on the first-run setup
      // screen, so the program never ships with a password anyone can guess.
      if (!seedDemo) {
        await db.prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES ('seeded', datetime('now'))`).run()
        await db.prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES ('seed_mode', 'clean')`).run()
        booted = true
        return
      }

      // Demo mode (SEED_DEMO=true): a known login so the demo is usable at once.
      const salt = 'demo-salt'
      const hash = await hashPassword('farm1234', salt)
      await db
        .prepare(`INSERT OR IGNORE INTO users (email,name,role,password_hash,salt) VALUES (?,?,?,?,?)`)
        .bind('owner@farm.local', 'Ashraf — Farm Owner', 'owner', hash, salt)
        .run()

      await seedDemoData(db)

      // Commit point: the flag is written only after a fully successful seed.
      await db.prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES ('seeded', datetime('now'))`).run()

      const check = await countRows(db, 'animals')
      if (check === 0) throw new Error('seed completed but no animals exist — refusing to report healthy')

      booted = true
    })().catch((e) => {
      // Never mark booted; surface the failure on every subsequent request.
      bootError = e instanceof Error ? e.message : String(e)
      // Allow a later request to retry a transient failure (e.g. D1 hiccup).
      bootPromise = null
      console.error('BOOTSTRAP FAILED:', e)
      throw e
    })
  }
  await bootPromise
}

// ---------------- bootstrap guard (registered BEFORE every route) ----------------
// Hono only applies app.use() to routes registered AFTER it. This MUST stay
// above the /login routes, otherwise the sign-in page itself would skip
// bootstrap and render a healthy-looking empty app — the exact defect we fixed.
// If bootstrap throws, onError renders a loud 500 instead of a fake-healthy page.
app.use('*', async (c, next) => {
  if (c.req.path.startsWith('/static')) return next()
  await bootstrap(c.env.DB, c.env.SEED_DEMO !== 'false')
  await next()
})

// ---------------- auth pages ----------------
function loginPage(msg = '', demo = true): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in · Fattening ERP</title>
<link rel="stylesheet" href="/static/fonts.css">
<link rel="stylesheet" href="/static/app.css">
<style>
body{display:grid;place-items:center;min-height:100vh;background:var(--bg);color:var(--txt);
  font-family:var(--font-sans)}
.login{width:380px;max-width:100%;background:var(--surface);border:1px solid var(--line);
  border-radius:var(--r-lg);padding:30px;box-shadow:var(--sh-2)}
.login h1{font-size:18px;margin-bottom:4px}
.login p.s{color:var(--txt-3);font-size:12.5px;margin:0 0 22px}
.creds{margin-top:16px;padding:11px 13px;background:var(--surface-2);border:1px solid var(--line);
  border-radius:var(--r-sm);font-size:11.5px;color:var(--txt-2);line-height:1.7}
.creds b{color:var(--brand)}
</style></head><body>
<form class="login" method="post" action="/login">
  <div class="brand" style="border:0;padding:0 0 18px">
    <div class="brand-mark">PF</div>
    <div class="brand-text"><strong>Cattle Fattening</strong><span>Farm ERP · Egypt</span></div>
  </div>
  <h1>Sign in</h1>
  <p class="s">Management &amp; financial control system</p>
  <div class="lang-switch" style="margin:0 0 14px"><a href="/lang/ar?next=/login">العربية</a><a href="/lang/en?next=/login">English</a></div>
  ${msg ? `<div class="error-box">${msg}</div>` : ''}
  <div class="field" style="margin-bottom:12px"><label for="email">Email</label>
    <input id="email" name="email" type="email" value="${demo ? 'owner@farm.local' : ''}" required autofocus></div>
  <div class="field" style="margin-bottom:18px"><label for="password">Password</label>
    <input id="password" name="password" type="password" value="${demo ? 'farm1234' : ''}" required></div>
  <button class="btn btn-primary" style="width:100%;justify-content:center;padding:10px">Sign in</button>
  <div style="margin-top:14px">${installBox()}</div>
  <div class="creds">${demo ? 'Demo credentials<br><b>owner@farm.local</b> / <b>farm1234</b>' : ''}</div>
  <p class="s" style="margin-top:14px;font-size:12.5px"><a href="/recover">Forgot your password?</a> — use the recovery code you saved when this copy was set up.</p>
</form></body></html>`
}

app.get('/login', (c) => c.html(loginPage('', c.env.SEED_DEMO !== 'false')))

app.post('/login', async (c) => {
  await bootstrap(c.env.DB, c.env.SEED_DEMO !== 'false')
  const fd = await c.req.formData()
  const email = String(fd.get('email') || '').trim().toLowerCase()
  const password = String(fd.get('password') || '')
  const locked = await loginLocked(c.env.DB, email)
  if (locked) {
    return c.html(
      loginPage(`Too many wrong attempts. Try again in ${locked} minute${locked === 1 ? '' : 's'}.`, c.env.SEED_DEMO !== 'false'),
      429
    )
  }
  const u = await c.env.DB.prepare(`SELECT * FROM users WHERE email=? AND is_active=1`).bind(email).first<any>()
  if (!u) {
    await noteLoginFail(c.env.DB, email)
    return c.html(loginPage('No account with that email address.', c.env.SEED_DEMO !== 'false'), 401)
  }
  const check = await verifyPassword(password, u.salt, u.password_hash)
  if (!check.ok) {
    await noteLoginFail(c.env.DB, email)
    return c.html(loginPage('Incorrect password. Please try again.', c.env.SEED_DEMO !== 'false'), 401)
  }
  // A hash written by version 1 is upgraded here, on a correct password only, so
  // no one has to reset anything and a stolen old table stops being useful.
  if (check.needsRehash && check.upgraded) {
    await c.env.DB
      .prepare(`UPDATE users SET password_hash=?, salt=? WHERE id=?`)
      .bind(check.upgraded, u.salt, u.id)
      .run()
  }
  await clearLoginFails(c.env.DB, email)
  await createSessionCookie(
    c,
    { uid: u.id, name: u.name, role: u.role, exp: Date.now() + 14 * 864e5 },
    await sessionSecret(c)
  )
  return c.redirect('/')
})

// ---------------- login rate limiting ----------------
// Five wrong passwords for the same email inside fifteen minutes locks that
// email for fifteen minutes. Local machine, so this is about a person guessing
// over the shoulder, not a botnet — and it is cheap.
const MAX_FAILS = 5
const WINDOW_MIN = 15

async function loginLocked(db: D1Database, email: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n, MAX(created_at) AS last FROM login_attempts
       WHERE email=? AND ok=0 AND created_at > datetime('now','-${WINDOW_MIN} minutes')`
    )
    .bind(email)
    .first<{ n: number; last: string }>()
  if ((row?.n ?? 0) < MAX_FAILS) return 0
  const first = await db
    .prepare(
      `SELECT MIN(created_at) AS first FROM login_attempts
       WHERE email=? AND ok=0 AND created_at > datetime('now','-${WINDOW_MIN} minutes')`
    )
    .bind(email)
    .first<{ first: string }>()
  if (!first?.first) return 0
  const unlock = new Date(first.first.replace(' ', 'T') + 'Z').getTime() + WINDOW_MIN * 60000
  return Math.max(1, Math.ceil((unlock - Date.now()) / 60000))
}

async function noteLoginFail(db: D1Database, email: string): Promise<void> {
  await db.prepare(`INSERT INTO login_attempts (email,ok) VALUES (?,0)`).bind(email).run()
}

async function clearLoginFails(db: D1Database, email: string): Promise<void> {
  await db.prepare(`DELETE FROM login_attempts WHERE email=?`).bind(email).run()
  await db.prepare(`INSERT INTO login_attempts (email,ok) VALUES (?,1)`).bind(email).run()
}

// ---------------- first run: the owner creates their own login ----------------
function setupPage(msg = ''): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Create your account · Fattening ERP</title>
<link rel="stylesheet" href="/static/fonts.css">
<link rel="stylesheet" href="/static/app.css">
<style>
body{display:grid;place-items:center;min-height:100vh;background:var(--bg);color:var(--txt);
  font-family:var(--font-sans);padding:20px}
.setup{width:430px;max-width:100%;background:var(--surface);border:1px solid var(--line);
  border-radius:var(--r-lg);padding:30px;box-shadow:var(--sh-2)}
.setup h1{font-size:18px;margin-bottom:4px}
.setup p.s{color:var(--txt-3);font-size:12.5px;margin:0 0 20px}
</style></head><body>
<form class="setup" method="post" action="/setup">
  <div class="brand" style="border:0;padding:0 0 16px">
    <div class="brand-mark">PF</div>
    <div class="brand-text"><strong>Cattle Fattening</strong><span>Farm ERP · Egypt</span></div>
  </div>
  <h1>Create your account</h1>
  <p class="s">This is the first run. The login you create here is the owner account — it is stored only on this phone.</p>
  <div class="lang-switch" style="margin:0 0 14px"><a href="/lang/ar?next=/setup">العربية</a><a href="/lang/en?next=/setup">English</a></div>
  ${msg ? `<div class="error-box">${msg}</div>` : ''}
  <div class="field" style="margin-bottom:12px"><label for="name">Your name</label>
    <input id="name" name="name" type="text" required autofocus></div>
  <div class="field" style="margin-bottom:12px"><label for="farm">Farm name (printed on vouchers and reports)</label>
    <input id="farm" name="farm" type="text" placeholder="Cattle Fattening Farm"></div>
  <div class="field" style="margin-bottom:12px"><label for="email">Email (your login)</label>
    <input id="email" name="email" type="email" required placeholder="you@example.com"></div>
  <div class="field" style="margin-bottom:12px"><label for="password">Password (8 characters or more)</label>
    <input id="password" name="password" type="password" required minlength="8"></div>
  <div class="field" style="margin-bottom:18px"><label for="password2">Repeat the password</label>
    <input id="password2" name="password2" type="password" required minlength="8"></div>
  <button class="btn btn-primary" style="width:100%;justify-content:center;padding:10px">Create account and sign in</button>
  <div style="margin-top:14px">${installBox()}</div>
  <p class="hint" style="margin-top:14px"><span class="i18n-en">You can change this password later on the Users screen, and switch between العربية and English any time from the top bar.</span><span class="i18n-ar" lang="ar">تقدر تغيّر كلمة السر بعد كده من شاشة المستخدمين، وتقدر تبدّل بين العربي والإنجليزي من الشريط اللي فوق.</span></p>
</form></body></html>`
}

async function countUsers(db: D1Database): Promise<number> {
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE is_active=1`).first<{ n: number }>()
  return r?.n ?? 0
}

app.get('/setup', async (c) => {
  await bootstrap(c.env.DB, c.env.SEED_DEMO !== 'false')
  if ((await countUsers(c.env.DB)) > 0) return c.redirect('/login')
  return c.html(setupPage())
})

app.post('/setup', async (c) => {
  await bootstrap(c.env.DB, c.env.SEED_DEMO !== 'false')
  if ((await countUsers(c.env.DB)) > 0) return c.redirect('/login')
  const fd = await c.req.formData()
  const name = String(fd.get('name') || '').trim()
  const farm = String(fd.get('farm') || '').trim()
  const email = String(fd.get('email') || '').trim().toLowerCase()
  const password = String(fd.get('password') || '')
  const password2 = String(fd.get('password2') || '')
  const fail = (m: string) => c.html(setupPage(m), 400)
  if (!name) return fail('Enter your name.')
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('Enter a valid email address.')
  if (password.length < 8) return fail('The password must be at least 8 characters.')
  if (password !== password2) return fail('The two passwords do not match.')
  const salt = (crypto.randomUUID() as string).replace(/-/g, '')
  const hash = await hashPassword(password, salt)
  const res = await c.env.DB
    .prepare(`INSERT INTO users (email,name,role,password_hash,salt) VALUES (?,?,'owner',?,?)`)
    .bind(email, name, hash, salt)
    .run()
  if (farm) {
    await c.env.DB
      .prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES ('farm_name', ?)`)
      .bind(farm)
      .run()
  }
  await c.env.DB
    .prepare(`INSERT INTO audit_log (user_id,user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)`)
    .bind(Number(res.meta.last_row_id), name, 'create', 'user', Number(res.meta.last_row_id), `first-run owner account ${email}`)
    .run()
  await createSessionCookie(
    c,
    { uid: Number(res.meta.last_row_id), name, role: 'owner', exp: Date.now() + 14 * 864e5 },
    await sessionSecret(c)
  )

  // The recovery code, shown once and stored only as a hash. It is the only way
  // back in if this password is forgotten, and it lives in the backup file, so
  // the phone and the backup carry the same key.
  const code = newRecoveryCode()
  await setRecoveryCode(c.env.DB, email, code)
  await c.env.DB
    .prepare(`INSERT INTO audit_log (user_id,user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)`)
    .bind(Number(res.meta.last_row_id), name, 'create', 'recovery_code', Number(res.meta.last_row_id), 'recovery code issued')
    .run()
  return c.html(recoveryCodePage(code, name))
})

// ---------------- the recovery code, shown once ----------------
function recoveryCodePage(code: string, name: string): string {
  const groups = code.split('-')
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Your recovery code · Fattening ERP</title>
<link rel="stylesheet" href="/static/fonts.css">
<link rel="stylesheet" href="/static/app.css">
<style>
body{display:grid;place-items:center;min-height:100vh;background:var(--bg);color:var(--txt);
  font-family:var(--font-sans);padding:20px}
.card2{width:470px;max-width:100%;background:var(--surface);border:1px solid var(--line);
  border-radius:var(--r-lg);padding:28px;box-shadow:var(--sh-2)}
.card2 h1{font-size:18px;margin:0 0 6px}
.card2 p.s{color:var(--txt-3);font-size:12.5px;line-height:1.7;margin:0 0 16px}
.code{display:flex;gap:10px;justify-content:center;margin:18px 0 20px;flex-wrap:wrap}
.code b{font-family:var(--font-mono,monospace);font-size:21px;letter-spacing:.08em;
  background:var(--surface-2);border:1px solid var(--line);border-radius:10px;padding:10px 14px}
.warn{background:#fff6e5;border:1px solid #f0c36d;border-radius:10px;padding:12px 14px;
  font-size:12.5px;line-height:1.7;color:#7a5200}
</style></head><body>
<div class="card2">
  <h1>Save your recovery code, ${esc(name)}</h1>
  <p class="s">This is the only way back in if you forget your password — there is no email and no
  server on this phone. It is shown once, right now.</p>
  <div class="code">${groups.map((g) => `<b>${esc(g)}</b>`).join('')}</div>
  <div class="warn">Write it on paper, or keep it with your backup file. Anyone holding it can set a
  new password on this copy, so keep it somewhere private. You can issue a new one later from
  Settings — that cancels this one.</div>
  <p class="s" style="margin-top:16px">It travels inside every backup file you download: restore that
  file on a new phone and the same code still works.</p>
  <a class="btn btn-primary" href="/" style="width:100%;justify-content:center;padding:10px">I have written it down — continue</a>
</div></body></html>`
}

// ---------------- recovering a forgotten password ----------------
function recoverPage(msg = '', email = ''): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Recover access · Fattening ERP</title>
<link rel="stylesheet" href="/static/fonts.css">
<link rel="stylesheet" href="/static/app.css">
<style>
body{display:grid;place-items:center;min-height:100vh;background:var(--bg);color:var(--txt);
  font-family:var(--font-sans);padding:20px}
.rec{width:430px;max-width:100%;background:var(--surface);border:1px solid var(--line);
  border-radius:var(--r-lg);padding:28px;box-shadow:var(--sh-2)}
.rec h1{font-size:18px;margin:0 0 6px}
.rec p.s{color:var(--txt-3);font-size:12.5px;line-height:1.7;margin:0 0 18px}
</style></head><body>
<form class="rec" method="post" action="/recover">
  <div class="brand" style="border:0;padding:0 0 14px">
    <div class="brand-mark">PF</div>
    <div class="brand-text"><strong>Cattle Fattening</strong><span>Farm ERP · Egypt</span></div>
  </div>
  <h1>Set a new password</h1>
  <p class="s">Enter the recovery code you saved when you created this copy, and choose a new password.
  Nothing is sent anywhere — the check happens on this phone.</p>
  ${msg ? `<div class="error-box">${esc(msg)}</div>` : ''}
  <div class="field" style="margin-bottom:12px"><label for="email">Your email (the login)</label>
    <input id="email" name="email" type="email" value="${esc(email)}" required autofocus></div>
  <div class="field" style="margin-bottom:12px"><label for="code">Recovery code</label>
    <input id="code" name="code" type="text" placeholder="XXXX-XXXX-XXXX-XXXX" autocomplete="off"
      spellcheck="false" style="font-family:var(--font-mono,monospace);letter-spacing:.06em" required></div>
  <div class="field" style="margin-bottom:12px"><label for="password">New password (8 characters or more)</label>
    <input id="password" name="password" type="password" minlength="8" required></div>
  <div class="field" style="margin-bottom:18px"><label for="password2">Repeat the new password</label>
    <input id="password2" name="password2" type="password" minlength="8" required></div>
  <button class="btn btn-primary" style="width:100%;justify-content:center;padding:10px" type="submit">Set the new password</button>
  <p class="s" style="margin-top:14px">No code? Then this copy cannot be opened by password — restore the last
  backup file, which carries the code with it. <a href="/login">Back to sign in</a></p>
</form></body></html>`
}

app.get('/recover', (c) => c.html(recoverPage()))

app.post('/recover', async (c) => {
  const fd = await c.req.formData()
  const email = String(fd.get('email') || '').trim().toLowerCase()
  const code = String(fd.get('code') || '')
  const password = String(fd.get('password') || '')
  const password2 = String(fd.get('password2') || '')

  const locked = await loginLocked(c.env.DB, email)
  if (locked) {
    return c.html(recoverPage(`Too many wrong attempts. Try again in ${locked} minute${locked === 1 ? '' : 's'}.`, email), 429)
  }
  if (password.length < 8) return c.html(recoverPage('The new password must be at least 8 characters.', email), 400)
  if (password !== password2) return c.html(recoverPage('The two passwords do not match.', email), 400)

  const u = await c.env.DB.prepare(`SELECT * FROM users WHERE email=? AND is_active=1`).bind(email).first<any>()
  const ok = await checkRecoveryCode(c.env.DB, email, code)
  if (!u || !ok) {
    await noteLoginFail(c.env.DB, email)
    return c.html(recoverPage('That email and recovery code do not open this copy.', email), 401)
  }

  const salt = (crypto.randomUUID() as string).replace(/-/g, '')
  const hash = await hashPassword(password, salt)
  await c.env.DB.prepare(`UPDATE users SET password_hash=?, salt=? WHERE id=?`).bind(hash, salt, u.id).run()
  await clearLoginFails(c.env.DB, email)
  await c.env.DB
    .prepare(`INSERT INTO audit_log (user_id,user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)`)
    .bind(u.id, u.name, 'user.recover', 'users', u.id, 'password reset with the recovery code')
    .run()
  await createSessionCookie(
    c,
    { uid: u.id, name: u.name, role: u.role, exp: Date.now() + 14 * 864e5 },
    await sessionSecret(c)
  )
  return c.redirect('/')
})

app.get('/logout', (c) => {
  clearSession(c)
  return c.redirect('/login')
})

// ---------------- bootstrap guard (runs for EVERY page, not just login) ----------------
// This is deliberately registered BEFORE the auth guard. A fresh database must
// never render as a healthy-looking empty app: bootstrap runs first, and if it
// throws, onError renders a loud 500 explaining the app is not ready.
app.use('*', async (c, next) => {
  if (c.req.path.startsWith('/static')) return next()
  await bootstrap(c.env.DB, c.env.SEED_DEMO !== 'false')
  await next()
})

// ---------------- auth guard ----------------
app.use('*', async (c, next) => {
  const p = c.req.path
  if (p.startsWith('/static') || p.startsWith('/lang') || p === '/health') return next()
  const users = await countUsers(c.env.DB)
  // Fresh install: the owner creates the account before anything else.
  if (p === '/setup') return users > 0 ? c.redirect('/login') : next()
  if (users === 0) return c.redirect('/setup')
  if (p === '/login' || p === '/logout' || p === '/recover') return next()
  const sess = await readSession(c, await sessionSecret(c))
  if (!sess) return c.redirect('/login')
  c.set('user', sess)
  await next()
})

// ---------------- role guard ----------------
// Re-reads the user from the database on every request, so a role change or a
// deactivated account takes effect immediately, then checks the path against
// the access table in lib/roles.ts.
app.use('*', async (c, next) => {
  const p = c.req.path
  if (p.startsWith('/static') || p.startsWith('/lang') || p === '/health' || p === '/login' || p === '/logout' || p === '/setup' || p === '/recover') {
    return next()
  }
  if (!c.get('user')) return next()
  return roleGuard(c.env.DB, c, next)
})

app.get('/health', async (c) => {
  // Health must tell the truth about readiness, not just "does SQLite answer".
  const r = await c.env.DB.prepare(`SELECT 1 AS ok`).first<any>()
  const animals = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM animals`).first<{ n: number }>()
  const seeded = await c.env.DB.prepare(`SELECT value FROM settings WHERE key='seeded'`).first<any>()
  // A clean install legitimately holds zero animals, so readiness is
  // "schema seeded and bootstrap did not fail" — not "animals exist".
  const ready = r?.ok === 1 && !!seeded && !bootError
  return c.json(
    {
      ok: ready,
      db: r?.ok === 1,
      animals: animals?.n ?? 0,
      seeded: !!seeded,
      bootstrapError: bootError,
      ts: new Date().toISOString(),
    },
    ready ? 200 : 503
  )
})

// ---------------- modules ----------------
app.route('/users', users)
app.route('/settings', settings)
app.route('/imports', imports)
app.route('/', dashboard)
app.route('/animals', animals)
app.route('/weights', weights)
app.route('/feed', feed)
app.route('/vet', vet)
app.route('/purchases', purchases)
app.route('/sales', sales)
app.route('/finance', finance)
app.route('/cheques', cheques)
app.route('/labour', labour)
app.route('/stock', stock)
app.route('/attachments', attachments)
app.route('/costing', costing)
app.route('/accounting', accounting)
app.route('/reports', reports)
app.route('/masters', masters)
app.route('/export', exportRoutes)

app.notFound((c) =>
  c.html(
    layout({
      title: 'Not found',
      active: '',
      body: page('That page does not exist.', `<p class="muted">Check the address, or return to the dashboard.</p>${btn('Back to dashboard', '/')}`),
    }),
    404
  )
)

app.onError((err, c) => {
  console.error('ERROR', err)
  const msg = err instanceof Error ? err.message : String(err)
  const p = c.req.path
  if (p.startsWith('/api/')) return c.json({ ok: false, error: msg }, 500)
  return c.html(
    layout({
      title: 'Something went wrong',
      body: `<div class="error-box"><strong>${msg}</strong></div>
      <p class="muted">The action was not applied. Nothing was posted to the ledger.</p>${btn('Back', '/')}`,
    }),
    500
  )
})

// Export routes re-render a screen through this same app instance.
setApp(app)

export default app
