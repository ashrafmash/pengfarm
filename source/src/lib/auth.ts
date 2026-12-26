// Lightweight session + password helpers (Web Crypto only - Workers-safe)
import type { Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from './cookies'

const enc = new TextEncoder()

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(s: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)))
}

// ---------------- password hashing ----------------
// Version 1 of this program hashed with one pass of SHA-256. That is far too
// fast: a stolen users table falls to a commodity GPU in minutes. Passwords are
// now stretched with PBKDF2-HMAC-SHA-256, which is deliberately slow and is
// built into the runtime, so no dependency ships and nothing changes on a farm PC.
//
// The stored value carries its own parameters, so the cost can be raised later
// without a migration:
//
//   pbkdf2$<iterations>$<salt>$<hex digest>
//
// Older rows (a bare 64-character hex digest) are still accepted at sign-in and
// are upgraded to the current format on the spot - see verifyPassword().
export const PBKDF2_ITERATIONS = 600000
// Verification-only constant. Never used to create a hash; it exists so the
// few hashes made by version 1 can still be recognised at sign-in.
const LEGACY_V1_PEPPER = 'fattening-erp-v1'

async function pbkdf2Hex(password: string, salt: string, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations, hash: 'SHA-256' },
    key,
    256
  )
  return toHex(bits)
}

/** Create a new password hash. Returns the self-describing string stored in users.password_hash. */
export async function hashPassword(password: string, salt: string): Promise<string> {
  const digest = await pbkdf2Hex(password, salt, PBKDF2_ITERATIONS)
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt}$${digest}`
}

/** True for rows written by version 1 (bare SHA-256 hex, no algorithm marker). */
export function isLegacyHash(stored: string): boolean {
  return !!stored && !stored.startsWith('pbkdf2$')
}

// Length-independent comparison in constant time, so a wrong password cannot be
// narrowed down by timing how long the check took.
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export interface VerifyResult {
  ok: boolean
  /** The stored hash is weaker than current policy and should be replaced now. */
  needsRehash: boolean
  /** The replacement hash to store, present only when needsRehash is true. */
  upgraded?: string
}

/**
 * Check a password against a stored hash. Handles both the current PBKDF2 format
 * and the version-1 SHA-256 format, and tells the caller when an old hash should
 * be upgraded. The upgrade is only ever offered after a correct password, so an
 * attacker cannot force work or replace a hash by guessing.
 */
export async function verifyPassword(password: string, salt: string, stored: string): Promise<VerifyResult> {
  const row = /^pbkdf2\$(\d+)\$([^$]*)\$([0-9a-f]{64})$/.exec(stored || '')
  if (row) {
    const iterations = Number(row[1])
    const rowSalt = row[2] || salt
    // A row claiming an absurd iteration count is corrupt or hostile: refuse it
    // rather than let it burn the request's CPU budget.
    if (!Number.isFinite(iterations) || iterations < 1000 || iterations > 2000000) {
      return { ok: false, needsRehash: false }
    }
    const digest = await pbkdf2Hex(password, rowSalt, iterations)
    const ok = sameSecret(digest, row[3])
    const needsRehash = ok && iterations < PBKDF2_ITERATIONS
    return { ok, needsRehash, upgraded: needsRehash ? await hashPassword(password, rowSalt) : undefined }
  }
  // Version 1: single pass of SHA-256 over salt + password + fixed pepper.
  const digest = await sha256Hex(`${salt}:${password}:${LEGACY_V1_PEPPER}`)
  const ok = sameSecret(digest, stored || '')
  return { ok, needsRehash: ok, upgraded: ok ? await hashPassword(password, salt) : undefined }
}

function b64url(s: string): string {
  return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function unb64url(s: string): string {
  const p = s.replace(/-/g, '+').replace(/_/g, '/')
  return decodeURIComponent(escape(atob(p + '='.repeat((4 - (p.length % 4)) % 4))))
}

async function sign(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload))
  return toHex(sig).slice(0, 32)
}

export interface Session { uid: number; name: string; role: string; exp: number }

export async function createSessionCookie(c: Context, s: Session, secret: string): Promise<void> {
  const payload = b64url(JSON.stringify(s))
  const sig = await sign(payload, secret)
  setCookie(c, 'frm_sess', `${payload}.${sig}`, {
    httpOnly: true, path: '/', sameSite: 'Lax', maxAge: 60 * 60 * 24 * 14,
  })
}

export async function readSession(c: Context, secret: string): Promise<Session | null> {
  const raw = getCookie(c, 'frm_sess')
  if (!raw || !raw.includes('.')) return null
  const [payload, sig] = raw.split('.')
  const expect = await sign(payload, secret)
  if (!sameSecret(sig, expect)) return null
  try {
    const s = JSON.parse(unb64url(payload)) as Session
    if (!s.exp || s.exp < Date.now()) return null
    return s
  } catch {
    return null
  }
}

export function clearSession(c: Context): void {
  deleteCookie(c, 'frm_sess', { path: '/' })
}

// No fixed fallback key ships with the program: index.tsx generates one per
// install and keeps it in settings('session_secret').
