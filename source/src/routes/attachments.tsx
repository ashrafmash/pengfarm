import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi } from '../lib/layout'
import { esc, num, fmtNum } from '../lib/util'
import { flashBox } from '../lib/ui'
import {
  saveAttachment, getAttachment, deleteAttachment, listAttachments, attachmentTotals,
  fromBase64, humanSize, ENTITY_LABEL, attachmentPanel,
} from '../lib/attachments'

const app = new Hono<Env>()

/** Only ever redirect back inside the program. */
function safeBack(v: string | undefined, fallback = '/attachments'): string {
  const s = String(v || '')
  return s.startsWith('/') && !s.startsWith('//') ? s : fallback
}

function withFlash(back: string, key: 'ok' | 'err', msg: string): string {
  const join = back.includes('?') ? '&' : '?'
  return `${back}${join}${key}=${encodeURIComponent(msg)}`
}

app.post('/upload', async (c) => {
  const who = (c.get('user') as any)?.name || 'system'
  let fd: FormData
  try {
    fd = await c.req.formData()
  } catch {
    return c.redirect(withFlash('/attachments', 'err', 'The upload could not be read. Try again.'))
  }
  const entityType = String(fd.get('entity_type') || '')
  const entityId = Number(fd.get('entity_id') || 0)
  const note = String(fd.get('note') || '')
  const back = safeBack(String(fd.get('back') || ''), `/attachments/${entityType}/${entityId}`)
  try {
    const file = fd.get('file')
    if (!file || typeof file === 'string') throw new Error('Choose a file first')
    const bytes = new Uint8Array(await (file as File).arrayBuffer())
    await saveAttachment(c.env.DB, {
      entityType, entityId,
      filename: (file as File).name || 'file',
      mime: (file as File).type || 'application/octet-stream',
      bytes, note, user: who,
    })
    return c.redirect(withFlash(back, 'ok', `Attached (${humanSize(bytes.length)}).`))
  } catch (e: any) {
    return c.redirect(withFlash(back, 'err', e.message || 'The file could not be attached.'))
  }
})

app.post('/delete', async (c) => {
  const fd = await c.req.formData()
  const id = Number(fd.get('id') || 0)
  const back = safeBack(String(fd.get('back') || ''))
  try {
    await deleteAttachment(c.env.DB, id)
    return c.redirect(withFlash(back, 'ok', 'File deleted.'))
  } catch (e: any) {
    return c.redirect(withFlash(back, 'err', e.message))
  }
})

/** Serve one file. The page turns this into a blob and opens or downloads it. */
app.get('/file/:id', async (c) => {
  const row = await getAttachment(c.env.DB, Number(c.req.param('id')))
  if (!row) return c.text('Not found', 404)
  const bytes = fromBase64(String(row.data || ''))
  const name = String(row.filename || 'file').replace(/["\\\r\n]/g, '_')
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': String(row.mime || 'application/octet-stream'),
      'content-disposition': `inline; filename="${name}"`,
      'cache-control': 'no-store',
    },
  })
})

app.get('/:type/:id', async (c) => {
  const type = String(c.req.param('type'))
  const id = Number(c.req.param('id'))
  const rows = await listAttachments(c.env.DB, type, id)
  const label = ENTITY_LABEL[type] || type
  const back = backFor(type, id)
  const body = `
  ${flashBox(c)}
  ${attachmentPanel({ entityType: type, entityId: id, rows, back: `/attachments/${type}/${id}` })}
  ${card('', `<a class="btn" href="${esc(back)}">Open the document</a> <a class="btn" href="/attachments">All attachments</a>`)}`
  return c.html(
    layout({ title: `${label} #${id}`, active: back.split('?')[0], subtitle: 'Files attached to this document', body })
  )
})

/** Where the document behind an attachment type actually lives. */
function backFor(type: string, id: number): string {
  switch (type) {
    case 'txn': return `/finance/voucher/${id}`
    case 'purchase_invoice': return `/purchases/${id}`
    case 'sale_invoice': return `/sales/${id}`
    case 'treatment': return `/vet/treatment/${id}`
    case 'cheque': return `/cheques/${id}`
    case 'payroll_run': return `/labour/run/${id}`
    default: return '/attachments'
  }
}

app.get('/', async (c) => {
  const db = c.env.DB
  const totals = await attachmentTotals(db)
  const rows = await db
    .prepare(
      `SELECT id,entity_type,entity_id,filename,mime,size,note,uploaded_by,created_at
       FROM attachments ORDER BY id DESC LIMIT 300`
    )
    .all<any>()

  const body = `
  ${flashBox(c)}
  <div class="kpi-grid">
    ${kpi('Files stored', fmtNum(totals.count, 0), { icon: '⌸' })}
    ${kpi('Space used', humanSize(totals.bytes), { tone: totals.bytes > 20 * 1048576 ? 'warn' : 'info', sub: 'Inside the database, so inside every backup' })}
  </div>
  ${card('Every attached file', table(
    ['File', 'Document', 'Size', 'Added', 'Note', ''],
    (rows.results || []).map((r: any) => [
      `<a class="link" href="/attachments/file/${r.id}" target="_blank" rel="noopener">${esc(r.filename)}</a>`,
      `<a class="link" href="/attachments/${esc(r.entity_type)}/${r.entity_id}">${esc(ENTITY_LABEL[r.entity_type] || r.entity_type)} #${r.entity_id}</a>`,
      `<span class="muted">${humanSize(r.size)}</span>`,
      `<span class="mono muted">${esc(String(r.created_at).slice(0, 10))}</span>`,
      `<span class="muted">${esc(r.note || '')}</span>`,
      `<a class="btn btn-sm" href="${esc(backFor(r.entity_type, Number(r.entity_id)))}">Document</a>`,
    ]),
    { empty: 'No files attached yet. Attach one from a voucher, a purchase invoice, a treatment or a cheque.' }
  ), { cls: 'flush' })}
  <p class="hint">Files are stored inside the program's own database, which is why a backup carries them. Images are shrunk before they are saved. Keep the total small: a backup you can move on a phone matters more than an archive.</p>
  `
  return c.html(
    layout({
      title: 'Attachments',
      active: '/attachments',
      subtitle: 'The paper behind every document',
      body,
    })
  )
})

export default app
