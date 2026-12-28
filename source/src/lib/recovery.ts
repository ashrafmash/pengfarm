// ============================================================
// OFFLINE PASSWORD RECOVERY
//
// The phone build has no email and no server, so "forgot my password" had no
// answer at all: the Users screen lets the owner reset anybody else, never
// themselves, and the Settings screen pointed at a script that does not exist
// in the phone copy. One forgotten password meant the data was locked, and the
// only workaround was to have a second owner — which is not a workaround for a
// stranger running this alone.
//
// The recovery code closes that hole without a network:
//
//   • at first run the owner is shown a code once, and told to keep it with the
//     backup file;
//   • only its hash is stored (PBKDF2, same as a password), in `settings`, so it
//     travels inside every backup file — restore the backup on a new phone and
//     the same code still works;
//   • the recovery screen asks for the code and a new password, and refuses
//     after five wrong tries for fifteen minutes, exactly like the login.
//
// Nothing here can be used to read the data: the code only sets a new password
// on an account that already exists.
// ============================================================
import { hashPassword, verifyPassword } from './auth'
import type { DB } from './services'

/** No 0/O, 1/I/L: a code read off a screen and typed on a phone should not be a puzzle. */
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const GROUPS = 4
const GROUP_LEN = 4

export const RECOVERY_KEYS = {
  hash: 'recovery_hash',
  email: 'recovery_email',
  setAt: 'recovery_set_at',
} as const

export function newRecoveryCode(): string {
  const bytes = new Uint8Array(GROUPS * GROUP_LEN)
  crypto.getRandomValues(bytes)
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length])
  const groups: string[] = []
  for (let i = 0; i < GROUPS; i++) groups.push(chars.slice(i * GROUP_LEN, (i + 1) * GROUP_LEN).join(''))
  return groups.join('-')
}

/** "7k4p q9zm-3xtr" and "7K4P-Q9ZM-3XTR" are the same code. */
export function normaliseCode(raw: string): string {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export async function setRecoveryCode(db: DB, email: string, code: string): Promise<void> {
  const hash = await hashPassword(normaliseCode(code), 'recovery')
  await db.prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)`).bind(RECOVERY_KEYS.hash, hash).run()
  await db.prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)`).bind(RECOVERY_KEYS.email, email).run()
  await db
    .prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)`)
    .bind(RECOVERY_KEYS.setAt, new Date().toISOString())
    .run()
}

export interface RecoveryState {
  configured: boolean
  email: string
  setAt: string
}

export async function recoveryState(db: DB): Promise<RecoveryState> {
  const rows = await db
    .prepare(`SELECT key, value FROM settings WHERE key IN (?,?,?)`)
    .bind(RECOVERY_KEYS.hash, RECOVERY_KEYS.email, RECOVERY_KEYS.setAt)
    .all<{ key: string; value: string }>()
  const m = new Map((rows.results || []).map((r) => [r.key, r.value]))
  return {
    configured: !!m.get(RECOVERY_KEYS.hash),
    email: m.get(RECOVERY_KEYS.email) || '',
    setAt: m.get(RECOVERY_KEYS.setAt) || '',
  }
}

/** True when this email and code open the recovery door. */
export async function checkRecoveryCode(db: DB, email: string, code: string): Promise<boolean> {
  const st = await recoveryState(db)
  if (!st.configured) return false
  if (st.email && st.email.toLowerCase() !== String(email || '').trim().toLowerCase()) return false
  const row = await db.prepare(`SELECT value FROM settings WHERE key=?`).bind(RECOVERY_KEYS.hash).first<any>()
  if (!row?.value) return false
  const clean = normaliseCode(code)
  if (clean.length !== GROUPS * GROUP_LEN) return false
  const res = await verifyPassword(clean, 'recovery', String(row.value))
  return res.ok
}
