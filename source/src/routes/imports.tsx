import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table } from '../lib/layout'
import { esc, today } from '../lib/util'
import { body } from '../lib/forms'
import { flashBox } from '../lib/ui'
import { postEntry } from '../lib/posting'
import { COA, A } from '../lib/coa'
import { animalsTemplate, balancesTemplate, num, parseCsv, README_TXT } from '../lib/opening'
import { buildXlsx } from '../lib/xlsx'

const app = new Hono<Env>()

const OPENING = 'opening_balance'
const OPENING_ANIMALS = 'opening_animals'

async function fileText(fd: FormData, field: string): Promise<string> {
  const f = fd.get(field)
  if (!f || typeof f === 'string') return ''
  const ab = await (f as File).arrayBuffer()
  return new TextDecoder('utf-8').decode(ab)
}

app.get('/', async (c) => {
  const db = c.env.DB

  const existing = await db
    .prepare(
      `SELECT id, entry_no, entry_date, description FROM journal_entries
       WHERE source_type IN (?,?) ORDER BY id DESC LIMIT 5`
    )
    .bind(OPENING, OPENING_ANIMALS)
    .all<any>()
  const rows = (existing.results || []).map((e: any) => [
    esc(e.entry_no),
    esc(e.entry_date),
    esc(e.description),
  ])

  const acctOpts = COA.filter((a) => a.type === 'equity' || a.type === 'liability')
    .map((a) => `<option value="${a.code}"${a.code === A.CAPITAL ? ' selected' : ''}>${esc(a.code)} — ${esc(a.name)}</option>`)
    .join('')

  const bodyHtml = `
  ${flashBox(c)}
  <div class="grid-2">
    ${card(
      'Opening balances',
      `<p class="hint" style="margin:0 0 12px">For a farm that already has history. Fill the file with one row per account, debit and credit, so the totals match. The import posts a single journal entry on the opening date — nothing else in the program changes.</p>
      <div class="actions" style="margin-bottom:12px">
        <a class="btn" href="/imports/template/balances.csv">Download balances template (CSV)</a>
        <a class="btn" href="/imports/template/all.xlsx">Same templates in Excel</a>
      </div>
      <form method="post" action="/imports/balances" enctype="multipart/form-data">
        <div class="field"><label for="opening_date">Opening date</label>
          <input id="opening_date" name="opening_date" type="date" value="${today()}" required></div>
        <div class="field"><label for="file">Balances file (CSV)</label>
          <input id="file" name="file" type="file" accept=".csv,text/csv" required></div>
        <div class="field"><label><input type="checkbox" name="force" value="1"> Replace an earlier opening entry</label>
          <p class="hint">Leave empty the first time. Tick it only if you imported opening balances before and want to redo them.</p></div>
        <div class="actions"><button class="btn btn-primary" type="submit">Import balances</button></div>
      </form>`
    )}
    ${card(
      'Animal register',
      `<p class="hint" style="margin:0 0 12px">One row per animal already in the barns: tag, barn, batch, arrival date, weight and cost. Barns and batches that do not exist are created. The total cost is posted into 1300 Live Animals against the account you choose below.</p>
      <div class="actions" style="margin-bottom:12px">
        <a class="btn" href="/imports/template/animals.csv">Download animals template (CSV)</a>
      </div>
      <form method="post" action="/imports/animals" enctype="multipart/form-data">
        <div class="field"><label for="opening_date_a">Opening date</label>
          <input id="opening_date_a" name="opening_date" type="date" value="${today()}" required></div>
        <div class="field"><label for="source_code">Herd cost came from</label>
          <select id="source_code" name="source_code">${acctOpts}</select>
          <p class="hint">Capital, a loan, or a payable. Do not also put the herd cost in the balances file.</p></div>
        <div class="field"><label for="file_a">Animals file (CSV)</label>
          <input id="file_a" name="file" type="file" accept=".csv,text/csv" required></div>
        <div class="actions"><button class="btn btn-primary" type="submit">Import animals</button></div>
      </form>`
    )}
  </div>
  ${card(
    'Previous opening entries',
    table(['Entry', 'Date', 'Description'], rows, { empty: 'No opening entry imported yet.' })
  )}
  <p class="hint">Both imports write ordinary journal entries, so they appear in the trial balance and the ledger like any other entry, and they can be reversed later the same way. Full instructions are in the downloaded readme.</p>
  `
  return c.html(
    layout({
      title: 'Import opening data',
      active: '/imports',
      subtitle: 'Start from the farm as it stands today',
      body: bodyHtml,
    })
  )
})

// ---------------------------------------------------------------- templates
app.get('/template/:kind', async (c) => {
  const kind = c.req.param('kind')
  if (kind === 'balances.csv') {
    return new Response(balancesTemplate(), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="balances.csv"',
      },
    })
  }
  if (kind === 'animals.csv') {
    return new Response(animalsTemplate(), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="animals.csv"',
      },
    })
  }
  if (kind === 'readme.txt') {
    return new Response(README_TXT, {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'attachment; filename="readme-opening.txt"' },
    })
  }
  if (kind === 'all.xlsx') {
    const b = parseCsv(balancesTemplate())
    const a = parseCsv(animalsTemplate())
    const bytes = buildXlsx(
      [
        {
          name: 'Balances',
          headers: ['account_code', 'account_name', 'debit', 'credit'],
          rows: b.map((r) => [r.account_code, r.account_name, num(r.debit), num(r.credit)]),
        },
        {
          name: 'Animals',
          headers: ['tag', 'barn', 'batch', 'arrival_date', 'weight_kg', 'cost', 'breed', 'sex', 'notes'],
          rows: a.map((r) => [r.tag, r.barn, r.batch, r.arrival_date, num(r.weight_kg), num(r.cost), r.breed, r.sex, r.notes]),
        },
        {
          name: 'Read me',
          headers: ['Opening-balance import'],
          rows: README_TXT.split('\n').map((l) => [l]),
        },
      ],
      'Opening balances and animal register'
    )
    return new Response(bytes as unknown as BodyInit, {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': 'attachment; filename="opening-balances.xlsx"',
      },
    })
  }
  return c.redirect('/imports?err=' + encodeURIComponent('Unknown template'))
})

// ---------------------------------------------------------------- balances
app.post('/balances', async (c) => {
  const db = c.env.DB
  const who = (c.get('user') as any)?.name || 'system'
  const fd = await c.req.formData()
  const date = String(fd.get('opening_date') || today())
  const force = String(fd.get('force') || '') === '1'
  const text = await fileText(fd, 'file')
  if (!text.trim()) return c.redirect('/imports?err=' + encodeURIComponent('The file is empty.'))

  try {
    const rows = parseCsv(text)
    if (!rows.length) throw new Error('No data rows found in the file.')
    const prior = await db
      .prepare(`SELECT COUNT(*) AS n FROM journal_entries WHERE source_type=?`)
      .bind(OPENING)
      .first<{ n: number }>()
    if ((prior?.n ?? 0) > 0 && !force) {
      throw new Error('An opening-balance entry already exists. Tick "Replace an earlier opening entry" to import again.')
    }

    const codes = new Set((await db.prepare(`SELECT code FROM accounts`).all<{ code: string }>()).results?.map((r) => r.code) || [])
    const lines: { code: string; debit: number; credit: number; memo: string }[] = []
    const problems: string[] = []
    for (const [i, r] of rows.entries()) {
      const code = String(r.account_code || '').trim()
      const dr = num(r.debit)
      const cr = num(r.credit)
      if (!code) continue
      if (!codes.has(code)) problems.push(`row ${i + 2}: unknown account code ${code}`)
      if (dr === 0 && cr === 0) continue
      lines.push({ code, debit: dr, credit: cr, memo: 'Opening balance' })
    }
    if (problems.length) throw new Error(problems.slice(0, 6).join(' · '))
    if (lines.length < 2) throw new Error('Need at least two accounts with an amount.')

    const dr = Math.round(lines.reduce((s, l) => s + l.debit, 0) * 100) / 100
    const cr = Math.round(lines.reduce((s, l) => s + l.credit, 0) * 100) / 100
    if (Math.abs(dr - cr) > 0.009) {
      throw new Error(`Debits ${dr.toLocaleString()} and credits ${cr.toLocaleString()} differ by ${Math.abs(dr - cr).toLocaleString()}. Nothing was imported.`)
    }

    if (force) {
      await db.prepare(`DELETE FROM journal_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE source_type=?)`).bind(OPENING).run()
      await db.prepare(`DELETE FROM journal_entries WHERE source_type=?`).bind(OPENING).run()
    }

    const entryId = await postEntry(
      db,
      lines.map((l) => ({ code: l.code, debit: l.debit, credit: l.credit, memo: l.memo })),
      { date, description: `Opening balances — ${lines.length} accounts`, sourceType: OPENING, createdBy: who }
    )
    const entryNo = (await db.prepare(`SELECT entry_no FROM journal_entries WHERE id=?`).bind(entryId).first<any>())?.entry_no || ''
    return c.redirect('/imports?ok=' + encodeURIComponent(`Imported ${lines.length} accounts as ${entryNo}: debit ${dr.toLocaleString()} = credit ${cr.toLocaleString()}.`))
  } catch (e: any) {
    return c.redirect('/imports?err=' + encodeURIComponent(e.message))
  }
})

// ---------------------------------------------------------------- animals
app.post('/animals', async (c) => {
  const db = c.env.DB
  const who = (c.get('user') as any)?.name || 'system'
  const fd = await c.req.formData()
  const date = String(fd.get('opening_date') || today())
  const sourceCode = String(fd.get('source_code') || A.CAPITAL)
  const text = await fileText(fd, 'file')
  if (!text.trim()) return c.redirect('/imports?err=' + encodeURIComponent('The file is empty.'))

  try {
    const rows = parseCsv(text)
    if (!rows.length) throw new Error('No data rows found in the file.')

    const barnCache = new Map<string, number>()
    const batchCache = new Map<string, number>()
    let created = 0
    let total = 0
    const problems: string[] = []

    for (const [i, r] of rows.entries()) {
      const tag = String(r.tag || r.ear_tag || r.animal_code || '').trim()
      if (!tag) continue
      const cost = num(r.cost)
      const weight = num(r.weight_kg)
      const barnCode = String(r.barn || '').trim()
      const batchCode = String(r.batch || '').trim()
      const arrival = String(r.arrival_date || '').trim() || date

      const dup = await db.prepare(`SELECT id FROM animals WHERE animal_code=?`).bind(tag).first<any>()
      if (dup) {
        problems.push(`row ${i + 2}: ${tag} already exists`)
        continue
      }

      let barnId: number | null = null
      if (barnCode) {
        if (!barnCache.has(barnCode)) {
          const found = await db.prepare(`SELECT id FROM barns WHERE code=?`).bind(barnCode).first<any>()
          if (found) barnCache.set(barnCode, found.id)
          else {
            const ins = await db.prepare(`INSERT INTO barns (code,name) VALUES (?,?)`).bind(barnCode, `Barn ${barnCode}`).run()
            barnCache.set(barnCode, Number(ins.meta.last_row_id))
          }
        }
        barnId = barnCache.get(barnCode)!
      }
      let batchId: number | null = null
      if (batchCode) {
        if (!batchCache.has(batchCode)) {
          const found = await db.prepare(`SELECT id FROM batches WHERE code=?`).bind(batchCode).first<any>()
          if (found) batchCache.set(batchCode, found.id)
          else {
            const ins = await db
              .prepare(`INSERT INTO batches (code,name,start_date,barn_id) VALUES (?,?,?,?)`)
              .bind(batchCode, batchCode, arrival, barnId)
              .run()
            batchCache.set(batchCode, Number(ins.meta.last_row_id))
          }
        }
        batchId = batchCache.get(batchCode)!
      }

      await db
        .prepare(
          `INSERT INTO animals (animal_code,ear_tag,breed,sex,arrival_date,purchase_date,batch_id,barn_id,
             initial_weight,purchase_cost,status,notes)
           VALUES (?,?,?,?,?,?,?,?,?,?,'active',?)`
        )
        .bind(
          tag, tag, String(r.breed || '') || null, String(r.sex || 'male') || 'male',
          arrival, arrival, batchId, barnId, weight, cost,
          String(r.notes || 'opening register') || 'opening register'
        )
        .run()
      created++
      total += cost
    }

    if (!created) throw new Error(problems.length ? problems.slice(0, 6).join(' · ') : 'No rows with a tag were found.')

    let entryNo = ''
    if (total > 0) {
      const entryId = await postEntry(
        db,
        [
          { code: A.LIVESTOCK, debit: total, credit: 0, memo: 'Opening herd register' },
          { code: sourceCode, debit: 0, credit: total, memo: 'Opening herd register' },
        ],
        { date, description: `Opening animal register — ${created} head`, sourceType: OPENING_ANIMALS, createdBy: who }
      )
      entryNo = (await db.prepare(`SELECT entry_no FROM journal_entries WHERE id=?`).bind(entryId).first<any>())?.entry_no || ''
    }

    const skipped = problems.length ? ` Skipped: ${problems.slice(0, 4).join(' · ')}` : ''
    return c.redirect('/imports?ok=' + encodeURIComponent(`Imported ${created} animals, cost ${total.toLocaleString()}${entryNo ? ` posted as ${entryNo}` : ''}.${skipped}`))
  } catch (e: any) {
    return c.redirect('/imports?err=' + encodeURIComponent(e.message))
  }
})

export default app
