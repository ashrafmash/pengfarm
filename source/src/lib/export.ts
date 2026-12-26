// Export layer: turns any rendered screen into (a) a real Excel workbook and
// (b) a clean print/PDF report.
//
// It works from the HTML the screen already renders, so every screen gets an
// export — including screens added later — and the export always matches what
// the operator sees (same filters, same totals, same language).
import { esc } from './util'
import { buildXlsx, type Cell, type Sheet } from './xlsx'
import { paperPageCss, type Paper } from './paper'

export interface XTable {
  title: string
  headers: string[]
  rows: Array<{ cells: string[]; cls: string[] }>
}

export interface XDoc {
  title: string
  subtitle: string
  kpis: Array<{ label: string; value: string; sub: string }>
  tables: XTable[]
  path: string
}

// ---------------------------------------------------------------- html helpers
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
  '#x27': "'",
}

export function decodeEnt(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, k: string) => {
    if (NAMED[k] !== undefined) return NAMED[k]
    if (k[0] === '#') {
      const code = k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10)
      if (Number.isFinite(code)) return String.fromCodePoint(code)
    }
    return m
  })
}

/** Visible text of an HTML fragment. */
export function cellText(html: string): string {
  const once = decodeEnt(
    html
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/(div|p|span|td|th)>/gi, ' ')
      .replace(/<[^>]*>/g, '')
  )
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // some card titles are escaped twice upstream ("&amp;amp;") — normalise
  return /&(amp|lt|gt|quot|#\d+|#x[0-9a-fA-F]+);/.test(once) ? decodeEnt(once) : once
}

/** A cell that is really a number becomes a number; everything else stays text. */
export function cellValue(raw: string): Cell {
  const t = raw.trim()
  if (!t) return ''
  if (/[%]/.test(t)) return t // keep percentages readable ("12.5%")
  const s = t
    .replace(/^(EGP|LE|USD|£|\$)\s*/i, '')
    .replace(/\s*(EGP|LE|kg|days?|months?|units?|head)$/i, '')
    .replace(/,/g, '')
    .trim()
  if (/^-?\d{1,15}(\.\d{1,6})?$/.test(s)) {
    const n = Number(s)
    if (Number.isFinite(n)) return n
  }
  return t
}

// ---------------------------------------------------------------- screen parse
function firstMatch(html: string, re: RegExp): string {
  const m = html.match(re)
  return m ? cellText(m[1]) : ''
}

/** Every <table> on the screen, plus its nearest preceding card heading. */
function parseTables(html: string): XTable[] {
  const out: XTable[] = []
  const tableRe = /<table([^>]*)>([\s\S]*?)<\/table>/g
  let m: RegExpExecArray | null
  let idx = 0
  while ((m = tableRe.exec(html))) {
    const inner = m[2]
    const before = html.slice(0, m.index)
    const heads = [...before.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)]
    const title = heads.length ? cellText(heads[heads.length - 1][1]) : `Table ${idx + 1}`

    const headers: string[] = []
    const thead = inner.match(/<thead[^>]*>([\s\S]*?)<\/thead>/i)
    if (thead) {
      const thRe = /<th[^>]*>([\s\S]*?)<\/th>/gi
      let t: RegExpExecArray | null
      while ((t = thRe.exec(thead[1]))) headers.push(cellText(t[1]))
    }

    const rows: Array<{ cells: string[]; cls: string[] }> = []
    const tbody = inner.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i)
    if (tbody) {
      const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
      let r: RegExpExecArray | null
      while ((r = trRe.exec(tbody[1]))) {
        const cells: string[] = []
        const cls: string[] = []
        const tdRe = /<td([^>]*)>([\s\S]*?)<\/td>/gi
        let d: RegExpExecArray | null
        while ((d = tdRe.exec(r[1]))) {
          cells.push(cellText(d[2]))
          const cm = d[1].match(/class="([^"]*)"/)
          cls.push(cm ? cm[1] : '')
        }
        if (cells.length) rows.push({ cells, cls })
      }
    }
    if (headers.length || rows.length) {
      out.push({ title, headers, rows })
      idx++
    }
  }
  return out
}

function parseKpis(html: string): Array<{ label: string; value: string; sub: string }> {
  const out: Array<{ label: string; value: string; sub: string }> = []
  const re = /<div class="kpi-label">([\s\S]*?)<\/div>\s*<div class="kpi-value">([\s\S]*?)<\/div>(?:\s*<div class="kpi-sub">([\s\S]*?)<\/div>)?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    // the KPI card prints a decorative glyph before the label ("◈ Animals shown")
    const label = cellText(m[1]).replace(/^[^0-9A-Za-z\u0600-\u06FF]+/, '')
    out.push({ label, value: cellText(m[2]), sub: m[3] ? cellText(m[3]) : '' })
  }
  return out
}

export function parseScreen(html: string, path: string): XDoc {
  const title = firstMatch(html, /<h1[^>]*>([\s\S]*?)<\/h1>/) || 'Report'
  const subtitle = firstMatch(html, /<p class="sub">([\s\S]*?)<\/p>/)
  return { title, subtitle, kpis: parseKpis(html), tables: parseTables(html), path }
}

// ---------------------------------------------------------------- excel build
export type Tr = (s: string) => string

export function docToSheets(doc: XDoc, meta: string, t: Tr = (s) => s): Sheet[] {
  const sheets: Sheet[] = []
  if (doc.kpis.length) {
    sheets.push({
      name: t('Overview'),
      title: doc.title,
      meta,
      headers: [t('Indicator'), t('Value'), t('Note')],
      rows: doc.kpis.map((k) => [k.label, cellValue(k.value), k.sub]),
    })
  }
  for (const tb of doc.tables) {
    sheets.push({
      name: tb.title || t('Data'),
      title: tb.title || doc.title,
      meta,
      headers: tb.headers,
      rows: tb.rows.map((r) => r.cells.map((c) => cellValue(c))),
    })
  }
  if (!sheets.length) {
    sheets.push({
      name: t('Report'),
      title: doc.title,
      meta,
      headers: [t('Item'), t('Value')],
      rows: [[t('This screen holds no tabular data'), '']],
    })
  }
  return sheets
}

export function screenToXlsx(doc: XDoc, meta: string, docTitle: string, t: Tr = (s) => s): Uint8Array {
  return buildXlsx(docToSheets(doc, meta, t), docTitle)
}

// ---------------------------------------------------------------- print / pdf
const PRINT_CSS = `
@page{size:A4;margin:13mm 11mm}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff;color:#111}
body{font:11px/1.45 'Inter',-apple-system,'Segoe UI',sans-serif}
.rep-head{border-bottom:2px solid #111;padding-bottom:8px;margin:0 0 12px}
.rep-brand{font-size:9px;letter-spacing:.14em;text-transform:uppercase;color:#555}
.rep-head h1{font-size:19px;margin:5px 0 2px;font-weight:600}
.rep-sub{margin:0;color:#444;font-size:11px}
.rep-meta{margin-top:6px;color:#666;font-size:9px}
.rep-bar{display:flex;gap:10px;align-items:center;margin:0 0 14px}
.rep-bar button{font:inherit;padding:7px 15px;border-radius:6px;border:1px solid #111;background:#111;color:#fff;cursor:pointer}
.rep-bar button.alt{background:#fff;color:#111}
.rep-bar span{color:#666;font-size:10px}
h2{font-size:12px;margin:16px 0 6px;padding-bottom:3px;border-bottom:1px solid #bbb;font-weight:600}
section{page-break-inside:auto}
table{width:100%;border-collapse:collapse;font-size:9.5px;margin:0 0 4px}
thead{display:table-header-group}
th{background:#f1f3f5;border:1px solid #c9ced6;padding:4px 6px;text-align:left;font-weight:600;vertical-align:bottom}
td{border:1px solid #dfe3e8;padding:3px 6px;vertical-align:top}
tbody tr:nth-child(even) td{background:#fafbfc}
tr{page-break-inside:avoid}
.num{direction:ltr;unicode-bidi:isolate;white-space:nowrap}
.ta-r{text-align:right}
.kpi-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:7px;margin:0 0 10px}
.kpi{border:1px solid #d5dae1;border-radius:6px;padding:7px 9px}
.kpi .l{font-size:8.5px;text-transform:uppercase;letter-spacing:.06em;color:#666}
.kpi .v{font-size:13px;font-weight:600;margin-top:2px;direction:ltr;unicode-bidi:isolate}
.kpi .s{font-size:8.5px;color:#777;margin-top:1px}
.rep-foot{margin-top:14px;padding-top:6px;border-top:1px solid #ccc;color:#777;font-size:8.5px;display:flex;justify-content:space-between}
html[dir="rtl"] body{font-family:'Cairo','Inter',sans-serif}
html[dir="rtl"] th,html[dir="rtl"] td{text-align:right}
html[dir="rtl"] .ta-r{text-align:left}
html[dir="rtl"] .kpi .l{letter-spacing:0}
@media print{.rep-bar{display:none}}
`

const ARABIC = /[\u0600-\u06FF]/

function cellHtml(text: string, cls: string): string {
  const c = cls ? ` class="${esc(cls)}"` : ''
  // Latin/digit-only cells (codes, dates, amounts, "kg 35.1") must not be
  // re-ordered or wrapped by the RTL layout.
  if (!ARABIC.test(text) && text.length <= 28) return `<td${c}><span class="num">${esc(text)}</span></td>`
  return `<td${c}>${esc(text)}</td>`
}

export function printReport(doc: XDoc, meta: string, auto = true, paper?: Paper, bar?: string): string {
  const kpiBlock = doc.kpis.length
    ? `<div class="kpi-grid">${doc.kpis
        .map(
          (k) =>
            `<div class="kpi"><div class="l">${esc(k.label)}</div><div class="v">${esc(k.value)}</div>${
              k.sub ? `<div class="s">${esc(k.sub)}</div>` : ''
            }</div>`
        )
        .join('')}</div>`
    : ''

  const tableBlock = doc.tables
    .map(
      (t) => `<section><h2>${esc(t.title)}</h2><table>
<thead><tr>${t.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${
        t.rows.length
          ? t.rows
              .map((r) => `<tr>${r.cells.map((c, i) => cellHtml(c, r.cls[i] || '')).join('')}</tr>`)
              .join('')
          : `<tr><td colspan="${Math.max(t.headers.length, 1)}">No records</td></tr>`
      }</tbody></table></section>`
    )
    .join('')

  const empty = !doc.kpis.length && !doc.tables.length
  // wide registers (the animal list has 12 columns) need a landscape page
  const maxCols = Math.max(0, ...doc.tables.map((t) => t.headers.length))
  // Paper: an explicit choice wins; otherwise wide registers go landscape.
  const pageCss = paper
    ? `${paperPageCss(paper)}${maxCols > 8 ? 'table{font-size:9px}.kpi-grid{grid-template-columns:repeat(4,1fr)}' : ''}`
    : maxCols > 8
      ? '@page{size:A4 landscape;margin:10mm}table{font-size:9px}.kpi-grid{grid-template-columns:repeat(4,1fr)}'
      : ''

  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(doc.title)}</title>
<style>${PRINT_CSS}${pageCss}</style></head>
<body>
<div class="rep-head">
  <div class="rep-brand">Cattle Fattening · Farm ERP · Egypt</div>
  <h1>${esc(doc.title)}</h1>
  ${doc.subtitle ? `<p class="rep-sub">${esc(doc.subtitle)}</p>` : ''}
  <div class="rep-meta">${esc(meta)}</div>
</div>
${bar || ''}
<div class="rep-bar">
  <button type="button" onclick="window.print()">Print / Save as PDF</button>
  <button type="button" class="alt" onclick="window.close()">Close</button>
  <span>Choose "Save as PDF" in the print dialog to keep a copy.</span>
</div>
${kpiBlock}${tableBlock}
${empty ? '<p>This screen holds no data to export.</p>' : ''}
<div class="rep-foot"><span>Cattle Fattening ERP</span><span>${esc(meta)}</span></div>
${auto ? `<script>window.addEventListener('load',function(){setTimeout(function(){try{window.print()}catch(e){}},500)})</script>` : ''}
</body></html>`
}
