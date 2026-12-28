// ============================================================
// ATTACHMENTS — the paper behind a document
//
// A supplier dispute is won with a photo of the invoice, not with a memory.
// The bytes are stored in the database (base64 in the attachments table), not
// in a folder, for one reason: the backup file is a dump of the database, so an
// attachment travels inside the backup automatically. Nothing is left behind on
// a phone that gets wiped.
//
// Size discipline, because a backup has to stay small enough to move over a
// phone: the page compresses an image with a canvas before submitting it, and
// the server refuses anything over MAX_FILE after that. PDFs and documents are
// stored as they are, so they get a smaller cap.
// ============================================================
import { esc, r2, num } from './util'
import type { DB } from './services'

export const MAX_IMAGE = 2 * 1024 * 1024
export const MAX_FILE = 4 * 1024 * 1024
export const MAX_TOTAL = 40 * 1024 * 1024

/** The document kinds a file may hang off. Kept in one place so the UI agrees. */
export const ENTITY_LABEL: Record<string, string> = {
  txn: 'Cash voucher',
  purchase_invoice: 'Purchase invoice',
  sale_invoice: 'Sale invoice',
  treatment: 'Veterinary treatment',
  cheque: 'Cheque',
  payroll_run: 'Payroll run',
}

export const ENTITY_LABEL_AR: Record<string, string> = {
  txn: 'سند خزينة',
  purchase_invoice: 'فاتورة شراء',
  sale_invoice: 'فاتورة بيع',
  treatment: 'علاج بيطري',
  cheque: 'شيك',
  payroll_run: 'مسير مرتبات',
}

export interface AttachmentRow {
  id: number
  entity_type: string
  entity_id: number
  filename: string
  mime: string | null
  size: number
  note: string | null
  uploaded_by: string | null
  created_at: string
}

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[])
  }
  return btoa(s)
}

export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

export function humanSize(bytes: number): string {
  const b = num(bytes)
  if (b < 1024) return `${b} B`
  if (b < 1048576) return `${(b / 1024).toFixed(0)} KB`
  return `${(b / 1048576).toFixed(1)} MB`
}

export interface SaveInput {
  entityType: string
  entityId: number
  filename: string
  mime?: string | null
  bytes: Uint8Array
  note?: string | null
  user?: string
}

export async function saveAttachment(db: DB, p: SaveInput): Promise<number> {
  if (!ENTITY_LABEL[p.entityType]) throw new Error(`Unknown document type: ${p.entityType}`)
  if (!p.entityId) throw new Error('Attach the file to a saved document first')
  if (!p.bytes || !p.bytes.length) throw new Error('The file is empty')
  const isImage = (p.mime || '').startsWith('image/')
  const cap = isImage ? MAX_IMAGE : MAX_FILE
  if (p.bytes.length > cap) {
    throw new Error(
      `The file is ${humanSize(p.bytes.length)}. The limit for a ${isImage ? 'photo' : 'document'} is ${humanSize(cap)}.`
    )
  }
  const total = await totalBytes(db)
  if (total + p.bytes.length > MAX_TOTAL) {
    throw new Error(
      `The program already holds ${humanSize(total)} of attachments and the limit is ${humanSize(MAX_TOTAL)}. Delete a few old ones first.`
    )
  }
  const name = (p.filename || 'file').slice(0, 160)
  const res = await db
    .prepare(
      `INSERT INTO attachments (entity_type,entity_id,filename,mime,size,data,note,uploaded_by)
       VALUES (?,?,?,?,?,?,?,?)`
    )
    .bind(
      p.entityType, p.entityId, name, p.mime || 'application/octet-stream',
      p.bytes.length, toBase64(p.bytes), p.note || null, p.user || 'system'
    )
    .run()
  return Number(res.meta.last_row_id)
}

export async function getAttachment(db: DB, id: number): Promise<any | null> {
  return db.prepare(`SELECT * FROM attachments WHERE id=?`).bind(id).first<any>()
}

export async function deleteAttachment(db: DB, id: number): Promise<void> {
  await db.prepare(`DELETE FROM attachments WHERE id=?`).bind(id).run()
}

export async function listAttachments(db: DB, entityType: string, entityId: number): Promise<AttachmentRow[]> {
  const r = await db
    .prepare(
      `SELECT id,entity_type,entity_id,filename,mime,size,note,uploaded_by,created_at
       FROM attachments WHERE entity_type=? AND entity_id=? ORDER BY id`
    )
    .bind(entityType, entityId)
    .all<AttachmentRow>()
  return (r.results || []) as AttachmentRow[]
}

/** Counts for a whole list screen: one query, not one per row. */
export async function attachmentCounts(db: DB, entityType: string, ids: number[]): Promise<Map<number, number>> {
  const m = new Map<number, number>()
  if (!ids.length) return m
  const r = await db
    .prepare(
      `SELECT entity_id, COUNT(*) AS n FROM attachments
       WHERE entity_type=? AND entity_id IN (${ids.map(() => '?').join(',')}) GROUP BY entity_id`
    )
    .bind(entityType, ...ids)
    .all<any>()
  for (const row of r.results || []) m.set(Number(row.entity_id), Number(row.n))
  return m
}

export async function totalBytes(db: DB): Promise<number> {
  const r = await db.prepare(`SELECT COALESCE(SUM(size),0) AS n FROM attachments`).first<any>()
  return num(r?.n)
}

export async function attachmentTotals(db: DB): Promise<{ count: number; bytes: number }> {
  const r = await db.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(size),0) AS b FROM attachments`).first<any>()
  return { count: num(r?.c), bytes: num(r?.b) }
}

/**
 * The upload + list panel that sits on a document screen.
 * `back` is where to return after a change, so the user stays on the document.
 */
export function attachmentPanel(opts: {
  entityType: string
  entityId: number
  rows: AttachmentRow[]
  back: string
  canDelete?: boolean
}): string {
  const { rows } = opts
  const bytes = rows.reduce((s, r) => s + num(r.size), 0)
  const list = rows.length
    ? `<div class="tbl-wrap"><table><thead><tr><th>File</th><th>Size</th><th>Added</th><th>Note</th><th></th></tr></thead><tbody>${rows
        .map(
          (r) => `<tr>
        <td><a class="link" href="/attachments/file/${r.id}" target="_blank" rel="noopener">${esc(r.filename)}</a></td>
        <td class="nowrap muted">${humanSize(r.size)}</td>
        <td class="nowrap mono muted">${esc(String(r.created_at).slice(0, 10))}</td>
        <td class="muted">${esc(r.note || '')}</td>
        <td class="nowrap">${
          opts.canDelete === false
            ? ''
            : `<form method="post" action="/attachments/delete" style="display:inline" onsubmit="return confirm('Delete this file? It cannot be undone.')">
                 <input type="hidden" name="id" value="${r.id}">
                 <input type="hidden" name="back" value="${esc(opts.back)}">
                 <button class="btn btn-sm btn-danger" type="submit">Delete</button>
               </form>`
        }</td>
      </tr>`
        )
        .join('')}</tbody></table></div>`
    : `<div class="empty">No files attached yet.</div>`

  return `<section class="card">
    <div class="card-head"><h2>Attachments</h2><span class="muted mono">${rows.length} · ${humanSize(bytes)}</span></div>
    <div class="card-body">
      <form method="post" action="/attachments/upload" enctype="multipart/form-data">
        <input type="hidden" name="entity_type" value="${esc(opts.entityType)}">
        <input type="hidden" name="entity_id" value="${opts.entityId}">
        <input type="hidden" name="back" value="${esc(opts.back)}">
        <div class="form-grid">
          <div class="field">
            <label for="att-file-${opts.entityType}-${opts.entityId}">Photo or file</label>
            <input id="att-file-${opts.entityType}-${opts.entityId}" type="file" name="file" data-compress
              accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.txt,.csv" required>
            <span class="hint" data-file-info>A photo is shrunk before it is saved. Max 2 MB for a photo, 4 MB for a document.</span>
          </div>
          <div class="field">
            <label for="att-note-${opts.entityType}-${opts.entityId}">Note (optional)</label>
            <input id="att-note-${opts.entityType}-${opts.entityId}" name="note" placeholder="e.g. supplier invoice, signed delivery note">
          </div>
        </div>
        <div class="form-actions"><button class="btn btn-primary" type="submit">Attach file</button></div>
      </form>
      ${list}
      <p class="hint">Files are stored inside the program's database, so they travel inside the backup file. Keep the total small — a backup you can move on a phone is worth more than an archive you cannot.</p>
    </div>
  </section>`
}

/** A compact "Files (2)" chip for a list row. */
export function attachChip(entityType: string, entityId: number, count: number): string {
  if (!count) return `<span class="muted">—</span>`
  return `<a class="badge b-info" href="/attachments/${entityType}/${entityId}">${count} file${count === 1 ? '' : 's'}</a>`
}
