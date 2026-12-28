import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, installBox } from '../lib/layout'
import { esc } from '../lib/util'
import { body } from '../lib/forms'
import { flashBox } from '../lib/ui'
import { PAPERS, resolvePaper } from '../lib/paper'
import { allPrefs, getPref, setPref } from '../lib/prefs'
import { backupDue, backupFileName, dumpAll } from '../lib/backup'
import { parseBackup, previewBackup, applyBackup, saveSafetyCopy, readSafetyCopy, validateReferences } from '../lib/restore'
import { getSetting } from '../lib/util'
import { newRecoveryCode, setRecoveryCode, recoveryState } from '../lib/recovery'
import { verifyPassword } from '../lib/auth'
import { input, fields, actions, body as formBody } from '../lib/forms'
import { LICENCE, RELEASE_DATE, VERSION } from '../lib/version'

const app = new Hono<Env>()

const INTERVALS = [
  { key: '0', label: 'No reminder' },
  { key: '1', label: 'Every day' },
  { key: '3', label: 'Every 3 days' },
  { key: '7', label: 'Every week' },
  { key: '30', label: 'Every month' },
]

app.get('/', async (c) => {
  const db = c.env.DB
  const user = c.get('user') as any
  const uid = user?.uid ?? 0
  const prefs = await allPrefs(db, uid)
  const farmName = (await getSetting(db, 'farm_name', '')) || ''
  const voucherPaper = prefs['paper'] || 'a5'
  const reportPaper = prefs['paper_report'] || ''
  const driveLink = prefs['backup_link'] || ''
  const interval = prefs['backup_interval'] || '0'
  const lastBackup = prefs['backup_last_at'] || ''
  const lastName = prefs['backup_last_name'] || ''
  const due = backupDue(lastBackup, Number(interval) || 0)
  const recovery = await recoveryState(db)
  const snapshots = c.env.SNAPSHOTS ? await c.env.SNAPSHOTS.list() : null

  const paperOpts = (current: string, allowDefault: boolean) =>
    (allowDefault ? `<option value=""${current === '' ? ' selected' : ''}>Automatic (A4, landscape when wide)</option>` : '') +
    PAPERS.map((p) => `<option value="${p.key}"${p.key === current ? ' selected' : ''}>${esc(p.label)}</option>`).join('')

  const bodyHtml = `
  ${flashBox(c)}

  ${card(
    'Printing',
    `<form method="post" action="/settings/print">
      <div class="grid-2">
        <div class="field"><label for="paper">Voucher paper size</label>
          <select id="paper" name="paper">${paperOpts(voucherPaper, false)}</select>
          <p class="hint">Used by every printed receipt and payment voucher. You can still change it on the voucher page itself.</p></div>
        <div class="field"><label for="paper_report">Report paper size</label>
          <select id="paper_report" name="paper_report">${paperOpts(reportPaper, true)}</select>
          <p class="hint">Used by the Excel/PDF report pages. "Automatic" keeps wide registers on landscape A4.</p></div>
      </div>
      <div class="grid-3">
        <div class="field"><label for="paper_w">Custom width (mm)</label>
          <input id="paper_w" name="paper_w" type="number" min="20" max="1000" value="${esc(prefs['paper_w'] || '148')}"></div>
        <div class="field"><label for="paper_h">Custom height (mm)</label>
          <input id="paper_h" name="paper_h" type="number" min="20" max="1000" value="${esc(prefs['paper_h'] || '210')}"></div>
        <div class="field"><label for="paper_m">Margin (mm)</label>
          <input id="paper_m" name="paper_m" type="number" min="0" max="60" value="${esc(prefs['paper_m'] || '8')}"></div>
      </div>
      <p class="hint" style="margin:-6px 0 12px">Only used when the size above is "Custom size". A thermal roll is usually 80 mm wide, margin 3.</p>
      <div class="field"><label for="farm_name">Farm name (printed on vouchers and reports)</label>
        <input id="farm_name" name="farm_name" type="text" value="${esc(farmName)}" placeholder="Cattle Fattening Farm"></div>
      <div class="actions"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>`
  )}

  ${card(
    'Daily copies on this phone',
    snapshots === null
      ? `<p class="hint">This copy of the program does not keep daily copies — that needs the browser storage the phone build has.</p>`
      : `${snapshots.length
          ? `<p class="hint" style="margin:0 0 12px">The program keeps the last seven days by itself: the copy as it stood when you first opened it that day, written before any edit. If a day went wrong, put the farm back to the morning it started.</p>
             <div class="tbl-wrap"><table><thead><tr><th>Day</th><th class="ta-r">Size</th><th></th></tr></thead><tbody>
             ${snapshots.map((s) => `<tr>
               <td class="mono">${esc(s.date)}</td>
               <td class="ta-r muted">${(s.bytes / 1048576).toFixed(1)} MB</td>
               <td><form method="post" action="/settings/snapshots/restore" style="margin:0"
                 onsubmit="return confirm('Put the farm back to how it stood on the morning of ${esc(s.date)}? Everything recorded since then is replaced.')">
                 <input type="hidden" name="date" value="${esc(s.date)}">
                 <button class="btn btn-sm" type="submit">Go back to this day</button></form></td>
             </tr>`).join('')}
             </tbody></table></div>`
          : `<p class="hint">No daily copy yet. One is written the first time you open the program on a new day, so tomorrow morning there will be one here.</p>`}`
  )}

  ${card(
    'Backup (optional)',
    `<p class="hint" style="margin:0 0 12px">The program keeps your data on this phone only. A backup is one file that holds every table. Put your own Google Drive folder link here as a reminder, then use <strong>Download backup</strong> and move the file to that folder. The link and the reminder are yours alone.</p>
    <form method="post" action="/settings/backup">
      <div class="field"><label for="backup_link">Your Google Drive folder link</label>
        <input id="backup_link" name="backup_link" type="url" value="${esc(driveLink)}" placeholder="https://drive.google.com/drive/folders/...">
        <p class="hint">Open the folder in Drive, copy the address from the browser, paste it here.</p></div>
      <div class="field"><label for="backup_interval">Remind me</label>
        <select id="backup_interval" name="backup_interval">
          ${INTERVALS.map((i) => `<option value="${i.key}"${i.key === interval ? ' selected' : ''}>${esc(i.label)}</option>`).join('')}
        </select></div>
      <div class="actions">
        <button class="btn btn-primary" type="submit">Save backup settings</button>
        <a class="btn" href="/settings/backup/download">Download backup now</a>
        ${driveLink ? `<a class="btn" href="${esc(driveLink)}" target="_blank" rel="noopener">Open my Drive folder</a>` : ''}
      </div>
    </form>
    <div class="split-totals" style="margin-top:14px"><span class="muted">Last backup</span>
      <span>${lastBackup ? esc(lastBackup.slice(0, 16).replace('T', ' ')) + (lastName ? ' · ' + esc(lastName) : '') : 'never'}</span></div>
    <div class="split-totals"><span class="muted">Status</span>
      <span class="${due ? 'neg' : ''}">${Number(interval) === 0 ? 'reminder off' : due ? 'overdue — make a backup' : 'up to date'}</span></div>
    <p class="hint" style="margin-top:10px">A backup file is plain JSON. To read it later, open it in any text editor; to move the farm to another machine, unzip the program, copy the file next to it and ask for the restore steps.</p>`
  )}

  ${card(
    'About this copy',
    `<div class="split-totals"><span class="muted">Version</span><span>${esc(VERSION)} · released ${esc(RELEASE_DATE)}</span></div>
     <div class="split-totals"><span class="muted">Licence</span><span>${esc(LICENCE)} — free to use, change and pass on, with no warranty</span></div>
     <div class="split-totals"><span class="muted">Your data</span><span>stays on this phone, inside this browser</span></div>
     <p class="hint" style="margin-top:10px">If something looks wrong, download the diagnostics file and send it with a short note of what you were doing. It holds the version, table counts and the last errors — no names, no amounts.</p>
     <div class="actions"><a class="btn" href="/settings/diagnostics">Download diagnostics</a></div>`
  )}

  ${card(
    'Install on this phone',
    `<p class="hint" style="margin:0 0 12px">The program can sit on the home screen like any other app: its own icon, no address bar, and it opens without a connection. Your data stays exactly where it is — installing does not move or copy anything.</p>
     ${installBox()}
     <p class="hint" style="margin-top:10px">If the button does nothing, your browser has no install dialog: the steps appear when you press it.</p>`
  )}

  ${card(
    'Audit trail',
    `<p class="hint" style="margin:0 0 12px">Every action that matters is written down as it happens: logins created, invoices cancelled, payroll voided, restores, recovery codes issued. The table was already being written — this is the screen that shows it.</p>
     <div class="actions"><a class="btn" href="/settings/audit">Open the audit trail</a></div>`
  )}

  ${card(
    'Your account',
    `<div class="split-totals"><span class="muted">Name</span><span>${esc(user?.name || '')}</span></div>
     <div class="split-totals"><span class="muted">Role</span><span>${esc(user?.role || '')}</span></div>
     <div class="split-totals"><span class="muted">Password</span><span>the owner can reset anyone's from the Users screen; yours is changed here with the recovery code below</span></div>
     <p class="hint" style="margin-top:10px">Forgot it? On the sign-in screen choose <strong>Forgot your password?</strong> and enter the recovery code.</p>`
  )}

  ${card(
    'Recovery code',
    `<p class="hint" style="margin:0 0 12px">The way back in if the password is forgotten. There is no email and no server on this phone, so this code is the only alternative — keep it with your backup file. Only its hash is stored, and it travels inside every backup you download.</p>
     <div class="split-totals"><span class="muted">Status</span><span>${recovery.configured ? `set ${esc(recovery.setAt.slice(0, 10))}${recovery.email ? ' · ' + esc(recovery.email) : ''}` : 'not set'}</span></div>
     <form method="post" action="/settings/recovery" style="margin-top:12px">
       ${fields(input({ name: 'password', label: 'Your current password', type: 'password', required: true, hint: 'Needed so nobody at an unlocked phone can issue themselves a new way in.' }))}
       ${actions('Issue a new recovery code')}
     </form>
     <p class="hint" style="margin-top:10px">A new code cancels the old one immediately.</p>`
  )}
  `
  return c.html(
    layout({
      title: 'Settings',
      active: '/settings',
      subtitle: 'Printing, backup and your account',
      body: bodyHtml,
    })
  )
})

app.post('/print', async (c) => {
  const db = c.env.DB
  const uid = (c.get('user') as any)?.uid ?? 0
  const b = await body(c)
  const voucherPaper = String(b.paper || 'a5')
  const reportPaper = String(b.paper_report || '')
  const farmName = String(b.farm_name || '').trim()
  try {
    await setPref(db, uid, 'paper', resolvePaper(() => voucherPaper, 'a5').key)
    await setPref(db, uid, 'paper_report', reportPaper)
    await setPref(db, uid, 'paper_w', String(Number(b.paper_w) || 148))
    await setPref(db, uid, 'paper_h', String(Number(b.paper_h) || 210))
    await setPref(db, uid, 'paper_m', String(Number(b.paper_m ?? 8)))
    if (farmName) {
      await db.prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES ('farm_name', ?)`).bind(farmName).run()
    }
    return c.redirect('/settings?ok=' + encodeURIComponent('Printing settings saved.'))
  } catch (e: any) {
    return c.redirect('/settings?err=' + encodeURIComponent(e.message))
  }
})

app.post('/backup', async (c) => {
  const db = c.env.DB
  const uid = (c.get('user') as any)?.uid ?? 0
  const b = await body(c)
  const link = String(b.backup_link || '').trim()
  const interval = String(b.backup_interval || '0')
  if (link && !/^https?:\/\//i.test(link)) {
    return c.redirect('/settings?err=' + encodeURIComponent('The Drive link must start with https://'))
  }
  await setPref(db, uid, 'backup_link', link)
  await setPref(db, uid, 'backup_interval', interval)
  return c.redirect('/settings?ok=' + encodeURIComponent('Backup settings saved.'))
})

app.get('/backup/download', async (c) => {
  const db = c.env.DB
  const uid = (c.get('user') as any)?.uid ?? 0
  const farmName = (await getSetting(db, 'farm_name', '')) || 'Cattle Farm ERP'
  const dump = await dumpAll(db, farmName)
  const name = backupFileName(farmName)
  if (uid) {
    await setPref(db, uid, 'backup_last_at', new Date().toISOString())
    await setPref(db, uid, 'backup_last_name', name)
  }
  const text = JSON.stringify(dump, null, 1)
  return new Response(text, {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    },
  })
})

app.post('/onboarded', async (c) => {
  await c.env.DB.prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES ('onboarded','done')`).run()
  return c.redirect('/?ok=' + encodeURIComponent('Guide hidden. You can bring it back by deleting the "onboarded" setting.'))
})

app.get('/diagnostics', async (c) => {
  const db = c.env.DB
  const uid = (c.get('user') as any)?.uid ?? 0
  const role = (c.get('user') as any)?.role ?? ''
  const tables = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all<{ name: string }>()
  const counts: Record<string, number> = {}
  for (const t of tables.results || []) {
    const r = await db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).first<{ n: number }>()
    counts[t.name] = r?.n ?? 0
  }
  // No names, no amounts, no emails: version, structure and settings that
  // affect behaviour only.
  const report = {
    app: 'cattle-farm-erp',
    version: VERSION,
    released: RELEASE_DATE,
    licence: LICENCE,
    generated_at: new Date().toISOString(),
    role,
    paper: (await getPref(db, uid, 'paper', 'a5')),
    report_paper: (await getPref(db, uid, 'paper_report', '')) || 'automatic',
    seed_demo: await getSetting(db, 'seeded', ''),
    counts,
  }
  return new Response(JSON.stringify(report, null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment; filename="diagnostics.json"',
      'cache-control': 'no-store',
    },
  })
})

// ---------------- restore ----------------
// The other half of backup. Deliberately cautious: the file is parsed and shown
// first, and nothing is written until the owner types the farm name.
const PENDING_KEY = '_pending_restore'

function restoreCard(safety: { farm: string; at: string } | null, currentFarm: string): string {
  return card(
    'Restore from a backup',
    `<p class="hint" style="margin:0 0 12px">This <strong>replaces everything</strong> in this copy of the program — animals, vouchers, the whole ledger — with the contents of the backup file. A safety copy of what is here now is taken automatically first, and it can be downloaded from this screen afterwards.</p>
    <div class="split-totals"><span class="muted">Farm in this copy</span><span><strong>${esc(currentFarm)}</strong></span></div>
    <div class="split-totals"><span class="muted">Last safety copy</span><span>${safety ? `${esc(safety.at.slice(0, 16).replace('T', ' '))} · ${esc(safety.farm)}` : 'none'}</span></div>
    ${
      safety
        ? `<div class="actions" style="margin:10px 0 14px"><a class="btn" href="/settings/restore/safety">Download the safety copy</a></div>`
        : ''
    }
    <form method="post" action="/settings/restore/preview" enctype="multipart/form-data">
      <div class="field"><label for="file">Backup file (.json)</label>
        <input id="file" name="file" type="file" accept=".json,application/json" required>
        <p class="hint">The file the program produced with <strong>Download backup</strong>. Nothing is changed until you confirm on the next screen.</p></div>
      <div class="actions"><button class="btn btn-primary" type="submit">Read the file and show what it holds</button></div>
    </form>`
  )
}

app.get('/restore', async (c) => {
  const db = c.env.DB
  const currentFarm = (await getSetting(db, 'farm_name', '')) || 'Cattle Farm ERP'
  const safety = await readSafetyCopy(db)
  return c.html(
    layout({
      title: 'Restore',
      active: '/settings',
      subtitle: 'Put a backup file back',
      body: `${flashBox(c)}${restoreCard(safety ? { farm: safety.farm, at: safety.at } : null, currentFarm)}`,
    })
  )
})

app.post('/restore/preview', async (c) => {
  const db = c.env.DB
  const currentFarm = (await getSetting(db, 'farm_name', '')) || 'Cattle Farm ERP'
  const safety = await readSafetyCopy(db)
  const fd = await c.req.formData()
  const f = fd.get('file')
  const back = (msg: string) =>
    c.html(
      layout({
        title: 'Restore',
        active: '/settings',
        subtitle: 'Put a backup file back',
        body: `<div class="error-box">${esc(msg)}</div>${restoreCard(safety ? { farm: safety.farm, at: safety.at } : null, currentFarm)}`,
      }),
      400
    )
  if (!f || typeof f === 'string') return back('Choose the backup file first.')
  const text = new TextDecoder('utf-8').decode(await (f as File).arrayBuffer())
  const parsed = parseBackup(text)
  if (!parsed.ok || !parsed.data) return back(parsed.error || 'That file could not be read.')

  const prev = await previewBackup(db, parsed.data)

  // Refuse a file whose links do not resolve, BEFORE anything is erased.
  // Without this, a file that balances but points at a missing row passes every
  // earlier check, the wipe runs, and the insert then fails halfway — leaving the
  // farm half-loaded. The safety copy is the net; this is not needing it.
  const refs = await validateReferences(db, parsed.data)
  if (refs.total > 0) {
    const detail = refs.violations
      .map((v) => `${v.table}.${v.column} → ${v.parent} (${v.missing} row${v.missing === 1 ? '' : 's'}, e.g. "${v.value}")`)
      .join('; ')
    return back(
      `This file is internally inconsistent, so it was not loaded and nothing was erased. ` +
        `${refs.total} link${refs.total === 1 ? '' : 's'} point at rows the file does not contain: ${detail}. ` +
        `It may be a partial copy. Try an older backup.`
    )
  }

  // Hold the file until the owner confirms. Kept in settings, so it survives the
  // redirect without putting a megabyte of JSON in a hidden form field.
  await db
    .prepare(`INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)`)
    .bind(PENDING_KEY, JSON.stringify({ at: new Date().toISOString(), backup: text }))
    .run()

  const rows = Object.entries(prev.counts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `<div class="split-totals"><span class="muted">${esc(t)}</span><span>${n.toLocaleString('en-US')}</span></div>`)
    .join('')

  return c.html(
    layout({
      title: 'Confirm restore',
      active: '/settings',
      subtitle: 'Check the file, then type the farm name',
      body: `${card(
        'What this file holds',
        `<div class="split-totals"><span class="muted">Backup made</span><span>${esc(String(parsed.data.generated_at || '').slice(0, 16).replace('T', ' '))}</span></div>
         <div class="split-totals"><span class="muted">Farm in the file</span><span><strong>${esc(parsed.data.farm_name || 'not recorded')}</strong></span></div>
         <div class="split-totals"><span class="muted">Tables / rows</span><span>${prev.tables} / ${prev.rows.toLocaleString('en-US')}</span></div>
         ${prev.unknown.length ? `<div class="error-box">This file has tables this copy does not know: ${esc(prev.unknown.join(', '))}. They will be skipped.</div>` : ''}
         <div style="margin-top:10px">${rows}</div>`
      )}
      ${card(
        'Confirm — this erases the current data',
        `<p class="hint" style="margin:0 0 12px">A safety copy of the current data is saved before anything is replaced. If this was a mistake, download it from this screen and restore that.</p>
        <div class="split-totals"><span class="muted">Type this to confirm</span><span><strong>${esc(currentFarm)}</strong></span></div>
        <form method="post" action="/settings/restore/apply">
          <div class="field"><label for="confirm_name">Farm name</label>
            <input id="confirm_name" name="confirm_name" type="text" required autocomplete="off" placeholder="${esc(currentFarm)}"></div>
          <div class="actions">
            <button class="btn btn-primary" type="submit">Erase and restore from this file</button>
            <a class="btn" href="/settings/restore">Cancel</a>
          </div>
        </form>`
      )}`,
    })
  )
})

app.post('/restore/apply', async (c) => {
  const db = c.env.DB
  const uid = (c.get('user') as any)?.uid ?? 0
  const uname = (c.get('user') as any)?.name ?? 'system'
  const currentFarm = (await getSetting(db, 'farm_name', '')) || 'Cattle Farm ERP'
  const b = await body(c)
  const typed = String(b.confirm_name || '').trim()

  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
  if (!typed || norm(typed) !== norm(currentFarm)) {
    return c.html(
      layout({
        title: 'Restore cancelled',
        active: '/settings',
        subtitle: 'Nothing was changed',
        body: `${card(
          'The name did not match',
          `<p class="hint">You typed <strong>${esc(typed || '(nothing)')}</strong>, but the farm name on this copy is <strong>${esc(currentFarm)}</strong>. Nothing was erased.</p>
          <div class="actions"><a class="btn btn-primary" href="/settings/restore">Start again</a></div>`
        )}`,
      }),
      400
    )
  }

  const pendingRow = await db.prepare(`SELECT value FROM settings WHERE key=?`).bind(PENDING_KEY).first<any>()
  if (!pendingRow?.value) {
    return c.redirect('/settings/restore?err=' + encodeURIComponent('The file is no longer waiting. Choose it again.'))
  }
  let pending: { at: string; backup: string }
  try {
    pending = JSON.parse(pendingRow.value)
  } catch {
    return c.redirect('/settings/restore?err=' + encodeURIComponent('The waiting file was unreadable. Choose it again.'))
  }
  const parsed = parseBackup(pending.backup)
  if (!parsed.ok || !parsed.data) {
    return c.redirect('/settings/restore?err=' + encodeURIComponent(parsed.error || 'That file could not be read.'))
  }

  let dump: any = null
  try {
    // 1. Safety copy of what is here right now, before anything is deleted.
    dump = await dumpAll(db, currentFarm)
    await saveSafetyCopy(db, JSON.stringify(dump), { farm: currentFarm, at: new Date().toISOString() })

    // 2. Replace the data. session_secret is preserved by applyBackup, so the
    //    person doing this is not signed out by their own restore.
    const res = await applyBackup(db, parsed.data)

    // 3. Clear the waiting file and record what happened.
    await db.prepare(`DELETE FROM settings WHERE key=?`).bind(PENDING_KEY).run()
    await db
      .prepare(`INSERT INTO audit_log (user_id,user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)`)
      .bind(uid, uname, 'restore', 'database', 0, `restored ${res.statements} statements from a backup; ${res.skipped.length} table(s) skipped`)
      .run()

    const total = Object.values(res.restored).reduce((a, b2) => a + b2, 0)
    return c.redirect(
      '/settings?ok=' +
        encodeURIComponent(
          `Restored ${total.toLocaleString('en-US')} rows across ${Object.keys(res.restored).length} tables. A safety copy of the previous data was kept.`
        )
    )
  } catch (e: any) {
    // The restore stopped part-way. A safety copy alone is not enough: the wipe
    // has already run, so the live database is half-loaded and the owner's own
    // login may have been replaced by the other farm's users. Put the farm back
    // automatically, from the copy taken moments ago, before telling anyone.
    let rolledBack = false
    let rollbackError = ''
    if (dump) {
      try {
        await applyBackup(db, dump)
        rolledBack = true
      } catch (e2: any) {
        rollbackError = e2?.message || 'unknown error'
      }
    }
    const msg = rolledBack
      ? `The restore stopped: ${e.message}. Nothing from that file was kept — your farm was put back exactly as it was a moment ago.`
      : `The restore stopped: ${e.message}${rollbackError ? `, and putting the farm back also failed: ${rollbackError}` : ''}. A safety copy is on this screen — download it before doing anything else.`
    return c.redirect('/settings/restore?err=' + encodeURIComponent(msg))
  }
})

// ---------------- issue a new recovery code ----------------
app.post('/recovery', async (c) => {
  const db = c.env.DB
  const user = c.get('user') as any
  const b = await formBody(c)
  const password = String(b.password || '')
  const row = await db.prepare(`SELECT * FROM users WHERE id=?`).bind(user?.uid ?? 0).first<any>()
  const check = row ? await verifyPassword(password, row.salt, row.password_hash) : { ok: false }
  if (!row || !check.ok) {
    return c.redirect('/settings?err=' + encodeURIComponent('That is not your current password, so no new code was issued.'))
  }
  const code = newRecoveryCode()
  await setRecoveryCode(db, row.email, code)
  await db
    .prepare(`INSERT INTO audit_log (user_id,user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)`)
    .bind(row.id, row.name, 'update', 'recovery_code', row.id, 'new recovery code issued from Settings')
    .run()
  return c.html(
    layout({
      title: 'Your new recovery code',
      active: '/settings',
      subtitle: 'Shown once — write it down now',
      body: `${card(
        'Write this down',
        `<div class="code" style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin:10px 0 18px">
          ${code.split('-').map((g) => `<b style="font-family:var(--font-mono,monospace);font-size:21px;letter-spacing:.08em;background:var(--surface-2);border:1px solid var(--line);border-radius:10px;padding:10px 14px">${esc(g)}</b>`).join('')}
        </div>
        <p class="hint">The previous code no longer works. This one is stored only as a hash, so it cannot be shown again — if you lose it, issue another from here.</p>
        <div class="actions"><a class="btn btn-primary" href="/settings">Done</a></div>`
      )}`,
    })
  )
})

// ---------------- return to a daily copy ----------------
// ---------------- audit trail ----------------
app.get('/audit', async (c) => {
  const db = c.env.DB
  const action = c.req.query('action') || ''
  const rows = await db
    .prepare(
      `SELECT * FROM audit_log ${action ? 'WHERE action LIKE ?' : ''} ORDER BY id DESC LIMIT 400`
    )
    .bind(...(action ? [`%${action}%`] : []))
    .all<any>()
  const actions = await db.prepare(`SELECT action, COUNT(*) AS n FROM audit_log GROUP BY action ORDER BY n DESC`).all<any>()

  const body = `
    <form class="filter-bar" method="get" action="/settings/audit">
      <div class="field"><label for="action">Action</label>
        <input id="action" name="action" value="${esc(action)}" placeholder="sale.cancel"></div>
      <button class="btn btn-primary" type="submit">Filter</button>
      <a class="btn" href="/settings/audit">All</a>
    </form>
    <div class="tbl-wrap"><table>
      <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Record</th><th>Detail</th></tr></thead>
      <tbody>
      ${(rows.results || []).map((r: any) => `<tr>
        <td class="mono muted">${esc(String(r.ts || '').replace('T', ' ').slice(0, 16))}</td>
        <td>${esc(r.user_name || '—')}</td>
        <td><span class="pill">${esc(r.action)}</span></td>
        <td class="mono muted">${esc(r.entity || '')}${r.entity_id ? ' #' + esc(r.entity_id) : ''}</td>
        <td>${esc(r.detail || '')}</td>
      </tr>`).join('')}
      </tbody>
    </table></div>
    ${(rows.results || []).length ? '' : '<div class="empty">Nothing recorded yet.</div>'}
    <p class="hint">The newest 400 entries. ${(actions.results || []).length} kinds of action are recorded on this copy.</p>
  `
  return c.html(layout({ title: 'Audit trail', active: '/settings', subtitle: 'Who did what, and when', body }))
})

app.post('/snapshots/restore', async (c) => {
  const db = c.env.DB
  const user = c.get('user') as any
  const b = await formBody(c)
  const date = String(b.date || '').trim()
  if (!c.env.SNAPSHOTS) {
    return c.redirect('/settings?err=' + encodeURIComponent('This copy of the program does not keep daily copies.'))
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return c.redirect('/settings?err=' + encodeURIComponent('Pick a day from the list.'))
  }
  try {
    await c.env.SNAPSHOTS.restore(date)
  } catch (e: any) {
    return c.redirect('/settings?err=' + encodeURIComponent(e.message))
  }
  await db
    .prepare(`INSERT INTO audit_log (user_id,user_name,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)`)
    .bind(user?.uid ?? 0, user?.name ?? 'system', 'restore', 'snapshot', 0, `went back to the daily copy of ${date}`)
    .run()
  return c.html(
    `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="app-reload" content="1">
<title>Back to ${esc(date)}</title>
<link rel="stylesheet" href="/static/app.css"></head>
<body><div class="auth-wrap"><div class="auth-card">
<h1>The farm is back to the morning of ${esc(date)}</h1>
<p class="s">Everything recorded after that copy was written has been replaced. The program reloads itself now.</p>
<p class="s">If this was not what you wanted, the copy you were on before is not kept — use your backup file.</p>
</div></div></body></html>`
  )
})

app.get('/restore/safety', async (c) => {
  const safety = await readSafetyCopy(c.env.DB)
  if (!safety) return c.redirect('/settings/restore?err=' + encodeURIComponent('No safety copy has been taken yet.'))
  return new Response(safety.backup, {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="safety-before-restore.json"`,
      'cache-control': 'no-store',
    },
  })
})

export default app
