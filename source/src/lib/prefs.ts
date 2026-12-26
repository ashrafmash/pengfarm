// Per-user settings: paper size, backup destination, backup reminders.
// Kept in its own table so a shared farm machine can serve several people,
// each with their own Drive folder and print size.
import type { DB } from './services'

export async function getPref(db: DB, userId: number, key: string, fallback = ''): Promise<string> {
  const r = await db
    .prepare(`SELECT value FROM user_settings WHERE user_id=? AND key=?`)
    .bind(userId, key)
    .first<{ value: string }>()
  return r?.value ?? fallback
}

export async function setPref(db: DB, userId: number, key: string, value: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_settings (user_id,key,value,updated_at) VALUES (?,?,?,datetime('now'))
       ON CONFLICT(user_id,key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`
    )
    .bind(userId, key, value)
    .run()
}

export async function allPrefs(db: DB, userId: number): Promise<Record<string, string>> {
  const r = await db.prepare(`SELECT key,value FROM user_settings WHERE user_id=?`).bind(userId).all<{ key: string; value: string }>()
  const out: Record<string, string> = {}
  for (const row of r.results || []) out[row.key] = row.value
  return out
}
