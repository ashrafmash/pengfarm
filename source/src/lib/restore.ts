// Restoring a backup over a live install.
//
// A backup without a restore is half a feature: the owner has a file they cannot
// use. This module puts that file back, and it is deliberately the most careful
// code in the program, because it is the only thing that ever deletes real data.
//
// Three rules shape it:
//
//   1. Nothing is applied until the owner types the farm name shown on screen.
//      A click can be a mistake; typing the name cannot be an accident.
//   2. A safety copy of the CURRENT database is taken and kept first, so the
//      restore itself can be undone. It is stored in settings('_safety_backup')
//      and survives the wipe because that key is preserved.
//   3. The install's own signing key is preserved. Restoring another machine's
//      backup must not silently invalidate every session on this one.
import type { DB } from './services'
import type { BackupFile } from './backup'

/** Keys in `settings` that belong to this install, not to the data being restored. */
export const KEEP_SETTINGS = ['session_secret', '_safety_backup']
export const SAFETY_KEY = '_safety_backup'
const MAX_BYTES = 25 * 1024 * 1024
const SAFE_COLUMN = /^[A-Za-z_][A-Za-z0-9_]*$/

export interface Parsed {
  ok: boolean
  error?: string
  data?: BackupFile
  bytes?: number
}

/** Read and sanity-check a backup file before anything is touched. */
export function parseBackup(text: string): Parsed {
  const bytes = new TextEncoder().encode(text).length
  if (bytes > MAX_BYTES) return { ok: false, error: `The file is ${(bytes / 1048576).toFixed(1)} MB. The limit is 25 MB.` }
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, error: 'That file is not valid JSON. Choose the .json file the program produced, not a renamed copy.' }
  }
  if (!data || typeof data !== 'object') return { ok: false, error: 'The file is empty or not a backup.' }
  if (data.app !== 'cattle-farm-erp') {
    return { ok: false, error: 'That is not a backup from this program (the "app" marker is missing).' }
  }
  if (!data.tables || typeof data.tables !== 'object' || Array.isArray(data.tables)) {
    return { ok: false, error: 'The file has no tables section, so there is nothing to restore.' }
  }
  const names = Object.keys(data.tables)
  if (!names.length) return { ok: false, error: 'The file contains no tables.' }
  // A journal is only meaningful if it balances. Refuse a file that does not,
  // rather than load a ledger that cannot reconcile.
  const lines = data.tables['journal_lines']
  if (Array.isArray(lines) && lines.length) {
    let dr = 0
    let cr = 0
    for (const l of lines) {
      dr += Number(l.debit) || 0
      cr += Number(l.credit) || 0
    }
    if (Math.abs(dr - cr) > 0.05) {
      return { ok: false, error: `The file's journal does not balance (debits ${dr.toFixed(2)}, credits ${cr.toFixed(2)}). It is damaged; refusing to load it.` }
    }
  }
  return { ok: true, data: data as BackupFile, bytes }
}

export interface Violation {
  table: string
  column: string
  value: string
  parent: string
  missing: number
}

/**
 * Check that every foreign key inside the file points at a row the file also
 * carries — BEFORE anything is deleted.
 *
 * This exists because of a real failure: a file whose journal line pointed at
 * account 99999999 balanced perfectly, so it passed parseBackup(), the safety
 * copy was taken, the tables were wiped, and the insert then hit
 * FOREIGN KEY constraint failed. The installed was left half-loaded and the
 * owner's own login had been replaced by the other farm's users. The safety copy
 * survived, but the operator should never have needed it.
 *
 * Validation here turns that into a refusal: nothing is erased at all.
 */
export async function validateReferences(
  db: DB,
  data: BackupFile,
  limit = 5
): Promise<{ violations: Violation[]; total: number }> {
  const tables = data.tables || {}
  const live = await liveTables(db)
  const violations: Violation[] = []
  let total = 0

  for (const t of Object.keys(tables)) {
    if (!live.has(t)) continue
    const rows = tables[t]
    if (!Array.isArray(rows) || !rows.length) continue

    let fks: any[] = []
    try {
      const r = await db.prepare(`PRAGMA foreign_key_list("${t}")`).all<any>()
      fks = r.results || []
    } catch {
      fks = []
    }

    for (const fk of fks) {
      const parent = String(fk.table || '')
      const fromCol = String(fk.from || '')
      const toCol = String(fk.to || 'id')
      if (!parent || !fromCol) continue
      // A parent table that the file does not carry cannot be validated here; the
      // restore skips unknown tables anyway.
      const parentRows = tables[parent]
      if (!Array.isArray(parentRows)) continue

      const keys = new Set(parentRows.map((r: any) => String((r || {})[toCol])))
      let missing = 0
      let sample: string | null = null
      for (const row of rows) {
        const v = (row || {})[fromCol]
        if (v === null || v === undefined) continue
        if (!keys.has(String(v))) {
          missing++
          if (sample === null) sample = String(v)
        }
      }
      if (missing > 0) {
        total += missing
        if (violations.length < limit) {
          violations.push({ table: t, column: fromCol, value: sample || '', parent, missing })
        }
      }
    }
  }

  return { violations, total }
}

export interface Preview {
  tables: number
  rows: number
  counts: Record<string, number>
  unknown: string[]
}

/** What the file would put back, checked against the tables this install has. */
export async function previewBackup(db: DB, data: BackupFile): Promise<Preview> {
  const live = await liveTables(db)
  const counts: Record<string, number> = {}
  const unknown: string[] = []
  let rows = 0
  for (const [t, list] of Object.entries(data.tables || {})) {
    const n = Array.isArray(list) ? list.length : 0
    counts[t] = n
    rows += n
    if (!live.has(t)) unknown.push(t)
  }
  return { tables: Object.keys(data.tables || {}).length, rows, counts, unknown }
}

async function liveTables(db: DB): Promise<Set<string>> {
  const r = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != 'd1_migrations'`)
    .all<{ name: string }>()
  return new Set((r.results || []).map((x) => x.name))
}

/**
 * Replace the data with the backup's data.
 *
 * Two constraints shaped this, and both are real:
 *
 *   - `settings` holds this install's own signing key (and the safety copy).
 *     The backup also contains a session_secret row, so a plain re-insert would
 *     hit the primary key and abort the whole restore. Rows whose key is in
 *     `keep` are therefore dropped from the file before inserting.
 *   - A real farm has thousands of journal lines, and D1 accepts only ~100 bound
 *     parameters per statement. One statement per row would mean thousands of
 *     round trips; one batch would mean a single statement far over the limit.
 *     Rows are packed into multi-row INSERTs sized to the column count, and the
 *     statements are sent in chunks.
 *
 * Chunking means the restore is not one atomic transaction, so it is only ever
 * run after a safety copy of the current database exists (see saveSafetyCopy).
 * If a chunk fails, that copy is what puts the farm back.
 */
export async function applyBackup(
  db: DB,
  data: BackupFile,
  opts: { keep?: string[] } = {}
): Promise<{ restored: Record<string, number>; skipped: string[]; statements: number }> {
  const keep = new Set(opts.keep || KEEP_SETTINGS)
  const live = await liveTables(db)
  const restored: Record<string, number> = {}
  const skipped: string[] = []
  let statements = 0

  // D1 allows about 100 bound parameters per statement. 90 leaves headroom.
  const PARAM_BUDGET = 90
  const CHUNK = 40

  // Foreign keys ARE enforced here (learned the hard way: an unordered delete
  // raised FOREIGN KEY constraint failed and stopped a restore mid-way). Tables
  // are therefore sorted by dependency depth: children are deleted first and
  // inserted last, parents the other way round.
  const order = await dependencyOrder(db, live)

  // 1. Clear every table this install owns, keeping install-local settings keys.
  //    Children first, or a parent delete would orphan rows that still point at it.
  const clear: any[] = []
  for (const t of [...order].reverse()) {
    if (t === 'settings') {
      const marks = [...keep].map(() => '?').join(',')
      clear.push(db.prepare(`DELETE FROM settings WHERE key NOT IN (${marks})`).bind(...keep))
    } else {
      clear.push(db.prepare(`DELETE FROM "${t}"`))
    }
  }
  await db.batch(clear)
  statements += clear.length

  // 2. Put the backup's rows back, column by column so a file from an older
  //    version still loads when it simply lacks a newer column.
  let pending: any[] = []
  const flush = async () => {
    if (!pending.length) return
    await db.batch(pending)
    statements += pending.length
    pending = []
  }

  // Insert in dependency order too: a parent row must exist before its children.
  const incoming = data.tables || {}
  const ordered = [...order.filter((t) => t in incoming), ...Object.keys(incoming).filter((t) => !order.includes(t))]

  for (const t of ordered) {
    const rows = incoming[t]
    if (!live.has(t)) {
      skipped.push(t)
      continue
    }
    if (!Array.isArray(rows) || !rows.length) {
      restored[t] = 0
      continue
    }
    // Never let an incoming row clobber a key this install must keep.
    const usable = t === 'settings' ? rows.filter((r: any) => r && !keep.has(String(r.key))) : rows
    if (!usable.length) {
      restored[t] = 0
      continue
    }

    // Column set: the union of keys across rows, filtered to safe identifiers,
    // restricted to columns this install actually has.
    const have = await tableColumns(db, t)
    const cols = [...new Set(usable.flatMap((r: any) => Object.keys(r || {})))]
      .filter((c) => SAFE_COLUMN.test(c) && have.has(c))
    if (!cols.length) {
      skipped.push(t)
      continue
    }
    const perStmt = Math.max(1, Math.floor(PARAM_BUDGET / cols.length))
    const colList = cols.map((c) => `"${c}"`).join(',')
    const oneRow = `(${cols.map(() => '?').join(',')})`

    for (let i = 0; i < usable.length; i += perStmt) {
      const slice = usable.slice(i, i + perStmt)
      const sql = `INSERT INTO "${t}" (${colList}) VALUES ${slice.map(() => oneRow).join(',')}`
      const vals: any[] = []
      for (const row of slice) {
        for (const c of cols) {
          const v = (row as any)?.[c]
          vals.push(v === undefined ? null : v)
        }
      }
      pending.push(db.prepare(sql).bind(...vals))
      if (pending.length >= CHUNK) await flush()
    }
    restored[t] = usable.length
  }
  await flush()

  return { restored, skipped, statements }
}

/**
 * Order tables so that a table always comes after the tables it references.
 * Runs Kahn's algorithm over PRAGMA foreign_key_list; any cycle (or table with
 * no relations) falls back to a stable alphabetical position, which is safe
 * because a self-referencing table is only ever cleared, never re-keyed.
 */
async function dependencyOrder(db: DB, tables: Set<string>): Promise<string[]> {
  const deps = new Map<string, Set<string>>()
  for (const t of tables) deps.set(t, new Set())
  for (const t of tables) {
    let fks: any[] = []
    try {
      const r = await db.prepare(`PRAGMA foreign_key_list("${t}")`).all<any>()
      fks = r.results || []
    } catch {
      fks = []
    }
    for (const fk of fks) {
      const parent = String(fk.table || '')
      // Self-references and unknown parents are ignored for ordering purposes.
      if (parent && parent !== t && tables.has(parent)) deps.get(t)!.add(parent)
    }
  }
  const out: string[] = []
  const done = new Set<string>()
  // Repeatedly take any table whose parents are all already placed.
  let guard = 0
  while (out.length < tables.size && guard++ < tables.size * tables.size + 10) {
    const ready = [...tables]
      .filter((t) => !done.has(t) && [...deps.get(t)!].every((p) => done.has(p)))
      .sort()
    if (!ready.length) {
      // Cycle: place the remainder alphabetically so the restore still proceeds.
      for (const t of [...tables].filter((x) => !done.has(x)).sort()) {
        out.push(t)
        done.add(t)
      }
      break
    }
    for (const t of ready) {
      out.push(t)
      done.add(t)
    }
  }
  return out
}

/** Column names this install actually has for a table. */
async function tableColumns(db: DB, table: string): Promise<Set<string>> {
  const r = await db.prepare(`PRAGMA table_info("${table}")`).all<{ name: string }>()
  return new Set((r.results || []).map((x) => x.name))
}

/** Store the pre-restore copy. Overwrites the previous one; one safety net is enough. */
export async function saveSafetyCopy(db: DB, json: string, meta: { farm: string; at: string }): Promise<void> {
  const payload = JSON.stringify({ farm: meta.farm, at: meta.at, backup: json })
  await db
    .prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)`)
    .bind(SAFETY_KEY, payload)
    .run()
}

export async function readSafetyCopy(db: DB): Promise<{ farm: string; at: string; backup: string } | null> {
  const r = await db.prepare(`SELECT value FROM settings WHERE key=?`).bind(SAFETY_KEY).first<any>()
  if (!r?.value) return null
  try {
    return JSON.parse(r.value)
  } catch {
    return null
  }
}
