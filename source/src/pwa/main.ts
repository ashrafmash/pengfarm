// Boot: open the database on this phone, start the program, draw the first screen.
import app from '../index'
import { Db } from './db'
import { loadSqlJs } from './sqljs'
import { listSnapshots, loadBytes, pruneSnapshots, readSnapshot, requestPersistence, saveBytes, saveSnapshot } from './idb'
import { MIGRATIONS } from './migrations.generated'
import { installRouter, navigate } from './router'
import { BASE, toAppPath } from './base'
import { initInstall } from './install'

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
    initInstall()
    const SQL = await loadSqlJs()
    const saved = await loadBytes()

    // The copy as it stands at the start of the day, kept for a week. This is
    // what "put me back to yesterday" restores: the state before today's first
    // edit, written before anything can go wrong today.
    if (saved) {
      const todayKey = new Date().toISOString().slice(0, 10)
      const existing = await listSnapshots()
      if (!existing.some((s) => s.date === todayKey)) {
        await saveSnapshot(todayKey, saved)
        await pruneSnapshots(7)
      }
    }
    const sql = saved ? new SQL.Database(saved) : new SQL.Database()
    sql.run('PRAGMA foreign_keys = ON')
    migrate(sql)

    const db = new Db(sql)
    db.dirty = !saved
    // Set when the database file has just been replaced by a daily copy: the
    // page in memory is the old one, and its pagehide save would write the old
    // data straight back over the copy that was just restored.
    let frozen = false

    const save = async () => {
      if (frozen || !db.dirty) return
      db.dirty = false
      try {
        await saveBytes(db.export())
      } catch (e) {
        // Put the flag back: the change is still only in memory, and the next
        // save attempt must try again rather than skip it as already written.
        db.dirty = true
        throw e
      }
    }

    // The same Hono app the desktop build runs, with the same routes, guards and
    // Arabic pass. SEED_DEMO is off: the first run asks the owner to create
    // their own login, exactly like the desktop build ships.
    // Snapshots are offered to the program as a capability, not imported by it:
    // the same routes run on a desktop copy that has no browser storage, and
    // there the screen simply says so.
    const env = {
      DB: db as any,
      SEED_DEMO: 'false',
      SNAPSHOTS: {
        list: () => listSnapshots(),
        restore: async (date: string) => {
          const bytes = await readSnapshot(date)
          if (!bytes) throw new Error('That daily copy is no longer on this phone.')
          await saveBytes(bytes)
          frozen = true
        },
      },
    }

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
