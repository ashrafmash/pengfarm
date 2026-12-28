// Full-data backup: every table dumped as JSON in one file.
//
// Why a file and not an upload: pushing to someone's Google Drive needs that
// person's Google sign-in, which the app deliberately does not hold. So the app
// produces the file and the owner drops it into the Drive folder they linked on
// the settings screen. The link, the interval and the last-backup date are kept
// per user, so each person on the machine keeps their own backup routine.
import type { DB } from './services'
import { VERSION } from './version'

export interface BackupFile {
  app: string
  version: string
  generated_at: string
  farm_name: string
  tables: Record<string, any[]>
  counts: Record<string, number>
  /** Attachments ride inside `tables.attachments`; this is just the summary. */
  attachments?: { count: number; bytes: number }
  notes?: string[]
}

const SKIP = new Set(['sqlite_sequence', '_cf_KV', 'd1_migrations'])

export async function dumpAll(db: DB, farmName: string): Promise<BackupFile> {
  const list = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all<{ name: string }>()
  const tables: Record<string, any[]> = {}
  const counts: Record<string, number> = {}
  for (const t of list.results || []) {
    if (SKIP.has(t.name)) continue
    const rows = await db.prepare(`SELECT * FROM "${t.name}"`).all<any>()
    tables[t.name] = rows.results || []
    counts[t.name] = (rows.results || []).length
  }
  // Attachments are rows in their own table, so they are already inside the
  // dump above. The summary is written so the owner can see, from the file
  // alone, how much of it is photos and whether the backup is still a size that
  // moves over a phone.
  const att = tables['attachments'] || []
  const attBytes = att.reduce((s2: number, r: any) => s2 + (Number(r?.size) || 0), 0)

  return {
    app: 'cattle-farm-erp',
    // Stamped from the release constant, never hardcoded: a backup file's version
    // is the only clue, two years later, about which program wrote it. It sat at
    // '3.1' through several releases because the string was typed by hand.
    version: VERSION,
    generated_at: new Date().toISOString(),
    farm_name: farmName,
    tables,
    counts,
    attachments: { count: att.length, bytes: attBytes },
    notes: [
      'Attached photos and files are stored inside the attachments table, so they travel inside this file. Restoring the file restores them.',
      'The file is plain JSON: open it in any text editor to read it.',
      `This file carries ${att.length} attachment(s) using ${(attBytes / 1048576).toFixed(1)} MB of its size.`,
    ],
  }
}

export const backupFileName = (farmName: string, when = new Date()): string => {
  const p = (n: number) => String(n).padStart(2, '0')
  // ASCII only: a download name with Arabic in it breaks the HTTP header.
  const slug = (farmName || 'farm')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'farm'
  return `backup-${slug}-${when.getFullYear()}${p(when.getMonth() + 1)}${p(when.getDate())}-${p(when.getHours())}${p(when.getMinutes())}.json`
}

/** True when the last backup is older than the chosen interval. */
export function backupDue(lastIso: string, intervalDays: number): boolean {
  if (!intervalDays) return false
  if (!lastIso) return true
  const last = Date.parse(lastIso)
  if (!Number.isFinite(last)) return true
  return Date.now() - last > intervalDays * 864e5
}
