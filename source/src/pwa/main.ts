// Boot: open the database on this phone, start the program, draw the first screen.
import app from '../index'
import { Db } from './db'
import { loadSqlJs } from './sqljs'
import { loadBytes, requestPersistence, saveBytes } from './idb'
import { MIGRATIONS } from './migrations.generated'
import { installRouter, navigate } from './router'
import { BASE, toAppPath } from './base'

const MIGRATIONS_TABLE = 'd1_migrations'

function migrate(sql: any): void {
  sql.run(`CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`)
  const applied = new Set<string>()
  const st = sql.prepare(`SELECT name FROM ${MIGRATIONS_TABLE}`)
  try {
    while (st.step()) applied.add(String(st.getAsObject().name))
  } finally {
    st.free()
  }
  for (const m of MIGRATIONS) {
    if (applied.has(m.name)) continue
    sql.exec(m.sql)
    sql.run(`INSERT INTO ${MIGRATIONS_TABLE} (name) VALUES (?)`, [m.name])
  }
}

function fail(message: string): void {
  const boot = document.getElementById('boot')
  if (!boot) return
  boot.innerHTML =
    '<div class="boot-card"><div class="boot-mark">CF</div>' +
    '<h1>البرنامج مقدرش يبدأ</h1>' +
    '<p class="boot-err"></p>' +
    '<p class="boot-hint">اقفل الصفحة وافتحها تاني. لو بتتكرر، يمكن المتصفح مانع التخزين للموقع ده.</p>' +
    '<button class="boot-btn" onclick="location.reload()">جرّب تاني</button>' +
    '<p class="boot-hint" style="margin-top:14px;direction:ltr">The program could not start. Reload the page.</p></div>'
  const p = boot.querySelector('.boot-err')
  if (p) p.textContent = message
  boot.classList.add('boot-failed')
}

async function boot(): Promise<void> {
  try {
    const SQL = await loadSqlJs()
    const saved = await loadBytes()
    const sql = saved ? new SQL.Database(saved) : new SQL.Database()
    sql.run('PRAGMA foreign_keys = ON')
    migrate(sql)

    const db = new Db(sql)
    db.dirty = !saved
    const save = async () => {
      if (!db.dirty) return
      db.dirty = false
      await saveBytes(db.export())
    }

    // The same Hono app the desktop build runs, with the same routes, guards and
    // Arabic pass. SEED_DEMO is off: the first run asks the owner to create
    // their own login, exactly like the desktop build ships.
    const env = { DB: db as any, SEED_DEMO: 'false' }

    installRouter({ app, env, db, save })
    const start = toAppPath(location.pathname) + location.search
    await navigate(start, { replace: true })

    const boot = document.getElementById('boot')
    if (boot) boot.remove()

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register(BASE + 'sw.js', { scope: BASE }).catch(() => {
        /* the app still runs online; offline is the only thing lost */
      })
    }
    void requestPersistence()

    // Last line of defence: if the tab is hidden mid-write, save before it goes.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void save()
    })
    window.addEventListener('pagehide', () => void save())
  } catch (e: any) {
    console.error(e)
    fail(e?.message || String(e))
  }
}

void boot()
