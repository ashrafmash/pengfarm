// ---------- formatting & misc helpers ----------
export const esc = (v: any): string =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))

export const num = (v: any, d = 0): number => {
  if (v === null || v === undefined || v === '') return d
  const n = Number(v)
  return Number.isFinite(n) ? n : d
}

export const r2 = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100

export function fmtNum(v: any, dec = 2): string {
  const n = Number(v) || 0
  const s = Math.abs(n).toFixed(dec)
  const [i, f] = s.split('.')
  const g = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return (n < 0 ? '-' : '') + g + (f ? '.' + f : '')
}

export const money = (v: any, dec = 2): string => 'EGP ' + fmtNum(v, dec)
export const kg = (v: any, dec = 1): string => fmtNum(v, dec) + ' kg'
export const pct = (v: any, dec = 1): string => fmtNum(v, dec) + '%'

export const today = (): string => new Date().toISOString().slice(0, 10)
export const monthKey = (d: string): string => (d || today()).slice(0, 7)

export const daysBetween = (a: string, b: string): number => {
  const t1 = Date.parse(a + 'T00:00:00Z')
  const t2 = Date.parse(b + 'T00:00:00Z')
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 0
  return Math.round((t2 - t1) / 86400000)
}

export const addDays = (d: string, n: number): string => {
  const t = Date.parse(d + 'T00:00:00Z')
  return new Date(t + n * 86400000).toISOString().slice(0, 10)
}

export function arr(b: Record<string, any>, key: string): string[] {
  const v = b[key]
  if (v === undefined || v === null) return []
  if (Array.isArray(v)) return v.map((x) => String(x))
  return [String(v)]
}

// ---------- sequences ----------
export async function nextSeq(db: D1Database, name: string, prefix = '', pad = 4): Promise<string> {
  const row = await db
    .prepare(`INSERT INTO sequences (name,value) VALUES (?,1) ON CONFLICT(name) DO UPDATE SET value=value+1 RETURNING value`)
    .bind(name)
    .first<{ value: number }>()
  return prefix + String(row?.value ?? 1).padStart(pad, '0')
}

export async function getSetting(db: D1Database, key: string, dflt = ''): Promise<string> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key=?`).bind(key).first<{ value: string }>()
  return row?.value ?? dflt
}

// ---------- animal status model ----------
export const STATUS_FLOW = [
  'purchased', 'transported', 'received', 'quarantine',
  'active', 'treatment', 'ready', 'sold', 'dead', 'returned', 'transferred', 'suspended', 'cancelled',
] as const

export const LIVE_STATUSES = ['purchased', 'transported', 'received', 'quarantine', 'active', 'treatment', 'ready', 'suspended']

export const statusLabel = (s: string): string =>
  ({
    purchased: 'Purchased', transported: 'In Transit', received: 'Received', quarantine: 'Quarantine',
    active: 'Active Fattening', treatment: 'Under Treatment', ready: 'Ready for Sale', sold: 'Sold',
    dead: 'Dead', returned: 'Returned', transferred: 'Transferred', suspended: 'Suspended',
    // A purchase invoice that was cancelled: the animal never belonged to the
    // herd, but its record stays so the voided entry still points at something.
    cancelled: 'Purchase cancelled',
  }[s] || s)

export const statusBadge = (s: string): string => {
  const tone: Record<string, string> = {
    active: 'ok', ready: 'info', sold: 'muted', dead: 'bad', treatment: 'warn',
    quarantine: 'warn', suspended: 'warn', received: 'info', purchased: 'info', transported: 'info',
    returned: 'muted', transferred: 'muted', cancelled: 'muted',
  }
  return `<span class="badge b-${tone[s] || 'muted'}">${esc(statusLabel(s))}</span>`
}

export const healthBadge = (s: string): string => {
  const tone: Record<string, string> = { good: 'ok', watch: 'info', sick: 'warn', critical: 'bad' }
  return `<span class="badge b-${tone[s] || 'muted'}">${esc(s || '-')}</span>`
}

// ---------- live status set for SQL ----------
export const LIVE_SQL = `('purchased','transported','received','quarantine','active','treatment','ready','suspended')`
