// Minimal, dependency-free .xlsx writer.
//
// Why hand-rolled: the app has to build and run on the operator's own machine
// with `npm install` doing as little as possible. A real .xlsx (rather than a
// CSV renamed, or a SpreadsheetML file Excel warns about) keeps Arabic text
// intact, keeps numbers as numbers, and opens without a "format differs"
// dialog. It is a zip of XML parts, so that is what this file writes: a
// store-only zip (no compression) plus the six parts Excel needs.

export type Cell = string | number | null | undefined
export interface Sheet {
  name: string
  title?: string
  meta?: string
  headers: string[]
  rows: Cell[][]
}

// ---------------------------------------------------------------- zip (store)
let crcTable: Uint32Array | null = null

function crc32(buf: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff]
  return (crc ^ 0xffffffff) >>> 0
}

function zipStore(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder()
  const now = new Date()
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)
  const dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()

  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0

  for (const f of files) {
    const nameBytes = enc.encode(f.name)
    const crc = crc32(f.data)
    const local = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true) // version needed
    lv.setUint16(6, 0x0800, true) // UTF-8 file names
    lv.setUint16(8, 0, true) // stored
    lv.setUint16(10, dosTime, true)
    lv.setUint16(12, dosDate, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, f.data.length, true)
    lv.setUint32(22, f.data.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true)
    local.set(nameBytes, 30)
    parts.push(local, f.data)

    const cen = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(cen.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint16(12, dosTime, true)
    cv.setUint16(14, dosDate, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, f.data.length, true)
    cv.setUint32(24, f.data.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    cen.set(nameBytes, 46)
    central.push(cen)

    offset += local.length + f.data.length
  }

  const centralSize = central.reduce((a, b) => a + b.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)

  const all = [...parts, ...central, eocd]
  const total = all.reduce((a, b) => a + b.length, 0)
  const out = new Uint8Array(total)
  let pos = 0
  for (const p of all) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

// ---------------------------------------------------------------- xml helpers
function xmlEsc(s: string): string {
  return String(s)
    // strip control chars Excel rejects
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function colName(n: number): string {
  // 1 -> A, 27 -> AA
  let s = ''
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

function safeSheetName(name: string, used: Set<string>, fallback: string): string {
  let n = (name || fallback).replace(/[\[\]\*\/\\\?:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31)
  if (!n) n = fallback
  let base = n
  let i = 2
  while (used.has(n.toLowerCase())) {
    const suffix = ` (${i})`
    n = base.slice(0, 31 - suffix.length) + suffix
    i++
  }
  used.add(n.toLowerCase())
  return n
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00"/><numFmt numFmtId="165" formatCode="#,##0"/></numFmts>
<fonts count="4">
<font><sz val="10"/><name val="Calibri"/></font>
<font><b/><sz val="14"/><name val="Calibri"/><color rgb="FF111827"/></font>
<font><sz val="9"/><name val="Calibri"/><color rgb="FF6B7280"/></font>
<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>
</fonts>
<fills count="3">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF1F2937"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFD1D5DB"/></left><right style="thin"><color rgb="FFD1D5DB"/></right><top style="thin"><color rgb="FFD1D5DB"/></top><bottom style="thin"><color rgb="FFD1D5DB"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" horizontal="right"/></xf>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" horizontal="right"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

const S_TITLE = 1
const S_META = 2
const S_HEAD = 3
const S_TEXT = 4
const S_NUM2 = 5
const S_NUM0 = 6

type SST = { index: (v: string) => number; list: string[] }

function sheetXml(s: Sheet, sst: SST): string {
  const nCols = Math.max(s.headers.length, ...s.rows.map((r) => r.length), 1)
  const headRow = 4 // rows 1-2 are title/meta, row 3 is blank
  const rows: string[] = []

  const strCell = (ref: string, style: number, text: string) =>
    `<c r="${ref}" s="${style}" t="s"><v>${sst.index(text)}</v></c>`

  const titleRow = `<row r="1" ht="21" customHeight="1">${strCell('A1', S_TITLE, s.title || s.name)}</row>`
  rows.push(titleRow)
  if (s.meta) rows.push(`<row r="2">${strCell('A2', S_META, s.meta)}</row>`)
  rows.push(`<row r="3"/>`)

  const headCells = s.headers.map((h, i) => strCell(`${colName(i + 1)}${headRow}`, S_HEAD, h)).join('')
  rows.push(`<row r="${headRow}" ht="26" customHeight="1">${headCells}</row>`)

  let lastRow = headRow
  s.rows.forEach((row, ri) => {
    const r = headRow + 1 + ri
    lastRow = r
    const cells = row
      .map((v, ci) => {
        const ref = `${colName(ci + 1)}${r}`
        if (v === null || v === undefined || v === '') return ''
        if (typeof v === 'number' && Number.isFinite(v)) {
          const st = Number.isInteger(v) ? S_NUM0 : S_NUM2
          return `<c r="${ref}" s="${st}"><v>${v}</v></c>`
        }
        return strCell(ref, S_TEXT, String(v))
      })
      .join('')
    rows.push(`<row r="${r}">${cells}</row>`)
  })

  // column widths from content length
  const widths: number[] = []
  for (let i = 0; i < nCols; i++) {
    let w = String(s.headers[i] || '').length + 2
    for (const row of s.rows.slice(0, 400)) {
      const v = row[i]
      const len = v === null || v === undefined ? 0 : String(v).length + 2
      if (len > w) w = len
    }
    widths.push(Math.min(Math.max(w, 8), 46))
  }
  const cols = `<cols>${widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('')}</cols>`

  const lastCol = colName(Math.max(nCols, 1))
  const filter = s.rows.length ? `<autoFilter ref="A${headRow}:${lastCol}${lastRow}"/>` : ''

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="${headRow}" topLeftCell="A${
    headRow + 1
  }" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
${cols}
<sheetData>${rows.join('')}</sheetData>
${filter}
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>`
}

export function buildXlsx(sheets: Sheet[], docTitle: string): Uint8Array {
  const enc = new TextEncoder()
  const used = new Set<string>()
  const named = sheets.map((s, i) => ({ ...s, name: safeSheetName(s.name, used, `Sheet${i + 1}`) }))

  // Shared string table: every text value goes here once. Inline strings are
  // valid OOXML but some readers skip them, so the workbook uses the classic
  // sharedStrings form that Excel and LibreOffice both read.
  const sstMap = new Map<string, number>()
  const sstList: string[] = []
  const sst: SST = {
    index(v: string) {
      const key = String(v)
      const hit = sstMap.get(key)
      if (hit !== undefined) return hit
      const i = sstList.length
      sstMap.set(key, i)
      sstList.push(key)
      return i
    },
    list: sstList,
  }
  const parts: Array<{ name: string; data: Uint8Array }> = []
  const add = (name: string, text: string) => parts.push({ name, data: enc.encode(text) })

  const n = named.length
  const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${named
  .map(
    (_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
  )
  .join('\n')}
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`
  add('[Content_Types].xml', ct)

  add(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`
  )

  const stamp = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  add(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${xmlEsc(docTitle)}</dc:title><dc:creator>Cattle Fattening ERP</dc:creator>
<dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created>
</cp:coreProperties>`
  )
  add(
    'docProps/app.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Cattle Fattening ERP</Application></Properties>`
  )

  add(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${named
      .map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets>
</workbook>`
  )

  add(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${named
  .map(
    (_, i) =>
      `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
  )
  .join('\n')}
<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId${n + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`
  )

  add('xl/styles.xml', STYLES)
  // sheets first: writing them fills the shared string table
  const sheetXmls = named.map((sh) => sheetXml(sh, sst))
  add(
    'xl/sharedStrings.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sstList.length}" uniqueCount="${sstList.length}">${sstList
      .map((v) => `<si><t xml:space="preserve">${xmlEsc(v)}</t></si>`)
      .join('')}</sst>`
  )
  sheetXmls.forEach((x, i) => add(`xl/worksheets/sheet${i + 1}.xml`, x))

  return zipStore(parts)
}
