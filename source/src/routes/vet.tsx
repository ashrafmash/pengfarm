import { Hono } from 'hono'
import type { Env } from '../index'
import { layout, card, table, kpi, bar } from '../lib/layout'
import { money, fmtNum, esc, num, r2, today, daysBetween, LIVE_SQL, statusBadge, healthBadge, addDays } from '../lib/util'
import { input, select, textarea, fields, actions, body, n, moneyInput, dateInput } from '../lib/forms'
import { flashBox, monthRange } from '../lib/ui'
import { recordTreatment, completeVaccination, receiveMedicine } from '../lib/services'
import { A } from '../lib/coa'
import { attachmentPanel, listAttachments } from '../lib/attachments'
import { openBatches } from '../lib/stock'

const app = new Hono<Env>()

async function medStock(db: D1Database) {
  const rows = await db.prepare(
    `SELECT m.*, COALESCE(SUM(CASE WHEN mv.move_type='in' THEN mv.qty ELSE -mv.qty END),0) AS stock
     FROM medicines m LEFT JOIN medicine_moves mv ON mv.medicine_id=m.id
     WHERE m.is_active=1 GROUP BY m.id ORDER BY m.name`
  ).all<any>()
  return (rows.results || []).map((r: any) => ({ ...r, stock: r2(num(r.stock)), low: num(r.stock) < num(r.min_stock) }))
}

// ---------------- DASHBOARD ----------------
app.get('/', async (c) => {
  const db = c.env.DB
  const tab = c.req.query('tab') || 'overview'
  const range = monthRange(c.req.query('month'))

  const sick = await db.prepare(
    `SELECT a.id, a.animal_code, a.health_status, a.initial_weight,
       (SELECT t.diagnosis FROM treatments t WHERE t.animal_id=a.id ORDER BY t.start_date DESC LIMIT 1) AS dx,
       (SELECT t.start_date FROM treatments t WHERE t.animal_id=a.id ORDER BY t.start_date DESC LIMIT 1) AS since
     FROM animals a WHERE a.status IN ${LIVE_SQL} AND a.health_status IN ('sick','critical','watch') ORDER BY a.health_status DESC`
  ).all<any>()

  const activeTreat = await db.prepare(
    `SELECT t.*, a.animal_code FROM treatments t JOIN animals a ON a.id=t.animal_id
     WHERE t.status='active' ORDER BY t.start_date DESC`
  ).all<any>()

  const upcoming = await db.prepare(
    `SELECT v.*, a.animal_code FROM vaccinations v LEFT JOIN animals a ON a.id=v.animal_id
     WHERE v.status IN ('scheduled','due','overdue') ORDER BY v.scheduled_date LIMIT 60`
  ).all<any>()

  const overdue = (upcoming.results || []).filter((v: any) => v.scheduled_date < today())

  const monthCost = await db.prepare(
    `SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS c FROM journal_lines jl
     JOIN accounts ac ON ac.id=jl.account_id JOIN journal_entries je ON je.id=jl.entry_id
     WHERE ac.code=? AND je.source_type='vet' AND je.status!='void' AND je.entry_date>=? AND je.entry_date<=?`
  ).bind(A.LIVESTOCK, range.from, range.to).first<any>()

  const mort = await db.prepare(
    `SELECT m.*, a.animal_code FROM mortality_records m JOIN animals a ON a.id=m.animal_id ORDER BY m.death_date DESC LIMIT 30`
  ).all<any>()

  const diseaseFreq = await db.prepare(
    `SELECT COALESCE(NULLIF(diagnosis,''),'Undiagnosed') AS dx, COUNT(*) AS n, COALESCE(SUM(cost),0) AS c
     FROM treatments GROUP BY dx ORDER BY n DESC LIMIT 10`
  ).all<any>()

  const vetCostPerAnimal = await db.prepare(
    `SELECT COALESCE(SUM(cost),0) AS total, COUNT(DISTINCT animal_id) AS n FROM treatments`
  ).first<any>()

  const meds = await medStock(db)
  const liveCount = await db.prepare(`SELECT COUNT(*) AS n FROM animals WHERE status IN ${LIVE_SQL}`).first<any>()

  const vcTotal = num(monthCost?.c)
  const perAnimal = num(liveCount?.n) > 0 ? r2(vcTotal / num(liveCount?.n)) : 0

  const tabs = `
  <div class="tabs">
    <a class="tab${tab === 'overview' ? ' active' : ''}" href="/vet">Dashboard</a>
    <a class="tab${tab === 'vaccinations' ? ' active' : ''}" href="/vet?tab=vaccinations">Vaccinations</a>
    <a class="tab${tab === 'treatments' ? ' active' : ''}" href="/vet?tab=treatments">Treatments</a>
    <a class="tab${tab === 'medicines' ? ' active' : ''}" href="/vet?tab=medicines">Medicine store</a>
    <a class="tab${tab === 'mortality' ? ' active' : ''}" href="/vet?tab=mortality">Mortality</a>
  </div>`

  let content = ''

  if (tab === 'overview') {
    content = `
    <div class="kpi-grid">
      ${kpi('Animals flagged', fmtNum((sick.results || []).length, 0), { icon: '✚', tone: (sick.results || []).length ? 'warn' : 'ok', sub: 'Sick, critical or on watch' })}
      ${kpi('Active treatments', fmtNum((activeTreat.results || []).length, 0), { tone: 'warn', sub: 'Open cases' })}
      ${kpi('Vaccinations overdue', fmtNum(overdue.length, 0), { tone: overdue.length ? 'bad' : 'ok', sub: `${(upcoming.results || []).length} scheduled in total` })}
      ${kpi(`Vet cost ${range.label}`, money(vcTotal), { tone: 'info', sub: `≈ ${money(perAnimal)} per live animal` })}
      ${kpi('Deaths recorded', fmtNum((mort.results || []).length, 0), { tone: (mort.results || []).length ? 'warn' : 'ok', sub: 'All time' })}
      ${kpi('Low-stock medicines', fmtNum(meds.filter((m) => m.low).length, 0), { tone: meds.some((m) => m.low) ? 'warn' : 'ok' })}
    </div>

    <div class="grid-2">
      ${card('Animals requiring attention', table(['Animal', 'Health', 'Issue', 'Since'],
        (sick.results || []).map((s: any) => [
          `<a class="link mono" href="/animals/${s.id}">${esc(s.animal_code)}</a>`,
          healthBadge(s.health_status),
          `<span class="muted">${esc(s.dx || 'Not yet diagnosed')}</span>`,
          `<span class="mono muted">${esc(s.since || '—')}</span>`,
        ]), { empty: 'No animals flagged — herd health is good.' }), { cls: 'flush' })}

      ${card('Overdue vaccinations', table(['Animal', 'Vaccine', 'Due', 'Status'],
        overdue.slice(0, 12).map((v: any) => [
          v.animal_code ? `<a class="link mono" href="/animals/${v.animal_id}">${esc(v.animal_code)}</a>` : `<span class="muted">Batch #${esc(v.batch_id || '—')}</span>`,
          esc(v.vaccine_name),
          `<span class="mono neg">${esc(v.scheduled_date)}</span>`,
          `<span class="badge b-bad">${Math.abs(daysBetween(v.scheduled_date, today()))}d late</span>`,
        ]), { empty: 'No overdue vaccinations.' }), { cls: 'flush' })}
    </div>

    <div class="grid-2">
      ${card('Disease frequency', table(['Diagnosis', 'Cases', 'Cost'],
        (diseaseFreq.results || []).map((d: any) => [
          esc(d.dx), `<span class="ta-r">${fmtNum(d.n, 0)}</span>`, `<span class="ta-r">${money(d.c)}</span>`,
        ]), { empty: 'No treatments recorded.', align: [1, 2] }), { cls: 'flush' })}

      ${card('Veterinary cost per animal', `
        <div class="kpi" style="border:0;background:transparent;padding:0">
          <div class="kpi-label">All-time average treatment cost</div>
          <div class="kpi-value">${money(num(vetCostPerAnimal?.n) > 0 ? r2(num(vetCostPerAnimal?.total) / num(vetCostPerAnimal?.n)) : 0)}</div>
          <div class="kpi-sub">Across ${fmtNum(num(vetCostPerAnimal?.n), 0)} treated animals · total ${money(num(vetCostPerAnimal?.total))}</div>
        </div>
        <p class="hint" style="margin-top:16px">Vaccination and treatment protocols are configured by your veterinarian. This system records what is prescribed — it does not generate prescriptions or assume universal protocols.</p>
      `)}
    </div>`
  }

  if (tab === 'vaccinations') {
    const animals = await db.prepare(`SELECT id,animal_code FROM animals WHERE status IN ${LIVE_SQL} ORDER BY animal_code`).all<any>()
    const batches = await db.prepare(`SELECT id,code FROM batches WHERE status='open'`).all<any>()
    content = `
    <div class="grid-2">
      ${card('Schedule a vaccination', `<form method="post" action="/vet/vaccination">
        ${fields(`
          ${input({ name: 'vaccine_name', label: 'Vaccine name', required: true, placeholder: 'FMD Vaccine (Bivalent)' })}
          ${select({ name: 'scope', label: 'Apply to', options: [
            { value: 'animal', label: 'One animal' }, { value: 'batch', label: 'Whole batch' },
          ] })}
          ${select({ name: 'animal_id', label: 'Animal', options: [{ value: '', label: '— select —' }, ...(animals.results || []).map((a: any) => ({ value: a.id, label: a.animal_code }))] })}
          ${select({ name: 'batch_id', label: 'Batch', options: [{ value: '', label: '— select —' }, ...(batches.results || []).map((b: any) => ({ value: b.id, label: b.code }))] })}
          ${dateInput('scheduled_date', 'Scheduled date', today())}
          ${input({ name: 'dose', label: 'Dose', placeholder: '2 ml' })}
          ${select({ name: 'route', label: 'Route', options: [
            { value: 'IM', label: 'Intramuscular (IM)' }, { value: 'SC', label: 'Subcutaneous (SC)' },
            { value: 'oral', label: 'Oral' }, { value: 'intranasal', label: 'Intranasal' },
          ] })}
          ${input({ name: 'vet_name', label: 'Veterinarian' })}
          ${input({ name: 'lot_number', label: 'Batch / lot number' })}
          ${input({ name: 'lot_expiry', label: 'Lot expiry', type: 'date' })}
          ${moneyInput('cost', 'Cost per animal (EGP)')}
        `)}
        ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
        ${actions('Add to vaccination calendar')}
      </form>`)}

      ${card('Complete a vaccination', `<form method="post" action="/vet/vaccination/complete">
        ${fields(`
          ${select({ name: 'vaccination_id', label: 'Scheduled vaccination', required: true, options: [
            { value: '', label: '— select —' },
            ...(upcoming.results || []).map((v: any) => ({ value: v.id, label: `${v.animal_code || 'Batch'} · ${v.vaccine_name} · due ${v.scheduled_date}` })),
          ] })}
          ${dateInput('done_date', 'Date administered', today())}
          ${moneyInput('cost', 'Actual cost (EGP)')}
          ${input({ name: 'vet_name', label: 'Administered by' })}
          ${input({ name: 'lot_number', label: 'Lot number used' })}
          ${input({ name: 'next_due', label: 'Next due date', type: 'date', hint: 'Automatically creates the follow-up schedule' })}
        `)}
        ${actions('Record administration')}
      </form>`)}
    </div>

    ${card('Vaccination calendar', table(['Animal', 'Vaccine', 'Scheduled', 'Done', 'Dose', 'Route', 'Vet', 'Lot', 'Cost', 'Status'],
      (upcoming.results || []).concat(
        ((await db.prepare(`SELECT v.*, a.animal_code FROM vaccinations v LEFT JOIN animals a ON a.id=v.animal_id WHERE v.status='completed' ORDER BY v.done_date DESC LIMIT 30`).all<any>()).results || []) as any
      ).map((v: any) => [
        v.animal_code ? `<a class="link mono" href="/animals/${v.animal_id}">${esc(v.animal_code)}</a>` : `<span class="muted">Batch</span>`,
        esc(v.vaccine_name),
        `<span class="mono">${esc(v.scheduled_date)}</span>`,
        `<span class="mono muted">${esc(v.done_date || '—')}</span>`,
        `<span class="muted">${esc(v.dose || '—')}</span>`,
        `<span class="muted">${esc(v.route || '—')}</span>`,
        `<span class="muted">${esc(v.vet_name || '—')}</span>`,
        `<span class="mono muted">${esc(v.lot_number || '—')}</span>`,
        `<span class="ta-r">${money(v.cost)}</span>`,
        `<span class="badge b-${v.status === 'completed' ? 'ok' : v.status === 'overdue' ? 'bad' : 'info'}">${esc(v.status)}</span>`,
      ]), { empty: 'No vaccinations scheduled.', align: [8] }), { cls: 'flush' })}`
  }

  if (tab === 'treatments') {
    content = `
    ${card('Treatment records', table(['Animal', 'Start', 'Complaint / diagnosis', 'Medicine', 'Batch', 'Dosage', 'Vet', 'Cost', 'Outcome', ''],
      (activeTreat.results || []).concat(
        ((await db.prepare(`SELECT t.*, a.animal_code FROM treatments t JOIN animals a ON a.id=t.animal_id WHERE t.status!='active' ORDER BY t.start_date DESC LIMIT 40`).all<any>()).results || []) as any
      ).map((t: any) => [
        `<a class="link mono" href="/animals/${t.animal_id}">${esc(t.animal_code)}</a>`,
        `<span class="mono">${esc(t.start_date)}</span>`,
        `<span title="${esc(t.diagnosis || '')}">${esc((t.complaint || '').slice(0, 40))}${t.diagnosis ? `<div class="muted" style="font-size:11px">${esc(t.diagnosis)}</div>` : ''}</span>`,
        `<span class="muted">${esc(t.medicine_name || '—')}</span>`,
        `<span class="mono muted">${esc(t.batch_no || '—')}${t.batch_expiry ? `<div style="font-size:10.5px">exp ${esc(t.batch_expiry)}</div>` : ''}</span>`,
        `<span class="muted">${esc(t.dosage || '—')}</span>`,
        `<span class="muted">${esc(t.vet_name || '—')}</span>`,
        `<span class="ta-r">${money(t.cost)}</span>`,
        `<span class="badge b-${t.outcome === 'recovered' ? 'ok' : t.outcome === 'died' ? 'bad' : 'warn'}">${esc(t.outcome || t.status)}</span>`,
        `<a class="btn btn-sm" href="/vet/treatment/${t.id}">Open</a>`,
      ]), { empty: 'No treatments recorded.', align: [7] }), { cls: 'flush' })}
    <a class="btn btn-primary" href="/vet/treatment">+ Record a treatment</a>`
  }

  if (tab === 'medicines') {
    content = `
    <div class="grid-2">
      ${card('Receive medicine', `<form method="post" action="/vet/medicine/receive">
        ${fields(`
          ${select({ name: 'medicine_id', label: 'Medicine', required: true, options: [
            { value: '', label: '— select —' }, ...meds.map((m) => ({ value: m.id, label: `${m.name} (${m.code})` })),
          ] })}
          ${dateInput('date', 'Date', today())}
          ${input({ name: 'qty', label: 'Quantity', type: 'number', step: '1', required: true })}
          ${moneyInput('unit_cost', 'Unit cost (EGP)', undefined, true)}
          ${moneyInput('paid', 'Amount paid (EGP)')}
          ${input({ name: 'batch_no', label: 'Batch / lot number', hint: 'The number on the box — a treatment will point back to it.' })}
          ${input({ name: 'expiry', label: 'Expiry date', type: 'date' })}
        `)}
        ${actions('Receive into store')}
      </form>`)}
      ${card('Add medicine master', `<form method="post" action="/vet/medicine">
        ${fields(`
          ${input({ name: 'code', label: 'Code', required: true, placeholder: 'M-OXY' })}
          ${input({ name: 'name', label: 'Medicine name', required: true })}
          ${select({ name: 'unit', label: 'Unit', options: [
            { value: 'dose', label: 'Dose' }, { value: 'vial', label: 'Vial' },
            { value: 'ml', label: 'ml' }, { value: 'sachet', label: 'Sachet' },
          ] })}
          ${input({ name: 'min_stock', label: 'Min stock alert', type: 'number' })}
        `)}
        ${actions('Add medicine')}
      </form>`)}
    </div>

    ${card('Medicine inventory', table(['Code', 'Medicine', 'Unit', 'Stock', 'Min', 'Avg cost', 'Expiry', 'Status'],
      meds.map((m) => [
        `<span class="mono">${esc(m.code)}</span>`, esc(m.name), esc(m.unit),
        `<span class="ta-r">${fmtNum(m.stock, 0)}</span>`,
        `<span class="ta-r">${fmtNum(m.min_stock, 0)}</span>`,
        `<span class="ta-r">${money(m.avg_cost)}</span>`,
        `<span class="mono muted">${esc(m.expiry_date || '—')}</span>`,
        m.low ? `<span class="badge b-warn">Low stock</span>` : `<span class="badge b-ok">OK</span>`,
      ]), { empty: 'No medicines configured.', align: [3, 4, 5] }), { cls: 'flush' })}`
  }

  if (tab === 'mortality') {
    content = `${card('Mortality records', table(['Animal', 'Date', 'Cause', 'Vet', 'Disposal', 'Salvage'],
      (mort.results || []).map((m: any) => [
        `<a class="link mono" href="/animals/${m.animal_id}">${esc(m.animal_code)}</a>`,
        `<span class="mono">${esc(m.death_date)}</span>`,
        `<span class="muted">${esc(m.cause || '—')}</span>`,
        `<span class="muted">${esc(m.vet_name || '—')}</span>`,
        `<span class="muted">${esc(m.disposal || '—')}</span>`,
        `<span class="ta-r">${money(m.salvage_value)}</span>`,
      ]), { empty: 'No mortality recorded — a good sign.', align: [5] }), { cls: 'flush' })}
    <p class="hint">Each death writes off the animal's accumulated cost to Mortality &amp; Loss (5010) and removes it from live herd value. Full history is retained.</p>`
  }

  return c.html(layout({
    title: 'Veterinary Management', active: '/vet',
    subtitle: 'Health monitoring, vaccination calendar, treatments and medicine store',
    body: `${flashBox(c)}${tabs}${content}`,
    actions: `<a class="btn btn-primary" href="/vet/treatment">+ Record treatment</a>`,
  }))
})

// ---------------- TREATMENT FORM ----------------
app.get('/treatment', async (c) => {
  const db = c.env.DB
  const preAnimal = c.req.query('animal') || ''
  const animals = await db.prepare(`SELECT id,animal_code,health_status FROM animals WHERE status IN ${LIVE_SQL} ORDER BY animal_code`).all<any>()
  const meds = await medStock(db)

  const form = `<form method="post" action="/vet/treatment">
    ${fields(`
      ${select({ name: 'animal_id', label: 'Animal', required: true, value: preAnimal, options: [
        { value: '', label: '— select —' },
        ...(animals.results || []).map((a: any) => ({ value: a.id, label: `${a.animal_code} (${a.health_status})` })),
      ] })}
      ${dateInput('start_date', 'Treatment start date', today())}
      ${dateInput('end_date', 'Treatment end date', '', false)}
      ${input({ name: 'complaint', label: 'Presenting symptoms / complaint', required: true })}
      ${input({ name: 'diagnosis', label: 'Diagnosis' })}
      ${select({ name: 'medicine_id', label: 'Medicine from store', options: [
        { value: '', label: '— none / external purchase —' },
        ...meds.map((m) => ({ value: m.id, label: `${m.name} · ${fmtNum(m.stock, 0)} ${m.unit} in stock` })),
      ] })}
      ${input({ name: 'medicine_name', label: 'Medicine name (if external)', placeholder: 'Leave blank to use store item' })}
      ${input({ name: 'batch_no', label: 'Batch / lot (external medicine)', hint: 'For medicine from the store the batch is taken from the nearest-expiry stock automatically.' })}
      ${dateInput('batch_expiry', 'Batch expiry (external)', '', false)}
      ${input({ name: 'qty', label: 'Quantity used', type: 'number', step: '0.1' })}
      ${select({ name: 'unit', label: 'Unit', options: [
        { value: 'dose', label: 'Dose' }, { value: 'vial', label: 'Vial' }, { value: 'ml', label: 'ml' },
      ] })}
      ${input({ name: 'dosage', label: 'Dosage as prescribed', placeholder: '20 mg/kg IM for 4 days' })}
      ${input({ name: 'vet_name', label: 'Veterinarian' })}
      ${moneyInput('cost', 'Total treatment cost (EGP)', undefined, true)}
      ${dateInput('follow_up', 'Follow-up date', '', false)}
    `)}
    ${fields(textarea({ name: 'instructions', label: 'Veterinary instructions' }), true)}
    ${fields(textarea({ name: 'notes', label: 'Notes' }), true)}
    ${actions('Record treatment', '/vet?tab=treatments')}
  </form>`

  return c.html(layout({
    title: 'Record a treatment', active: '/vet',
    subtitle: 'Costs are capitalised to the animal. Medicine drawn from store reduces medicine inventory.',
    body: `${flashBox(c)}${card('', form)}
    <p class="hint">Dosage and protocol are entered as prescribed by your veterinarian. This system does not recommend or auto-prescribe medication.</p>`,
  }))
})

app.post('/treatment', async (c) => {
  const b = await body(c)
  try {
    if (!b.animal_id) throw new Error('Select an animal')
    await recordTreatment(c.env.DB, {
      animalId: Number(b.animal_id),
      startDate: b.start_date || today(),
      endDate: b.end_date || undefined,
      complaint: b.complaint,
      diagnosis: b.diagnosis,
      medicineId: b.medicine_id ? Number(b.medicine_id) : null,
      medicineName: b.medicine_name || undefined,
      qty: n(b.qty),
      unit: b.unit,
      dosage: b.dosage,
      vetName: b.vet_name,
      instructions: b.instructions,
      cost: n(b.cost),
      followUp: b.follow_up || undefined,
      notes: b.notes,
      batchNo: b.batch_no || undefined,
      batchExpiry: b.batch_expiry || undefined,
    })
    return c.redirect(`/vet?tab=treatments&ok=${encodeURIComponent('Treatment recorded and cost capitalised to the animal.')}`)
  } catch (e: any) {
    return c.redirect(`/vet/treatment?err=${encodeURIComponent(e.message)}`)
  }
})

// ---------------- VACCINATION ----------------
app.post('/vaccination', async (c) => {
  const b = await body(c)
  try {
    if (!b.vaccine_name) throw new Error('Vaccine name is required')
    const date = b.scheduled_date || today()
    if (b.scope === 'batch' && b.batch_id) {
      const animals = await c.env.DB.prepare(`SELECT id FROM animals WHERE batch_id=? AND status IN ${LIVE_SQL}`).bind(Number(b.batch_id)).all<any>()
      const list = animals.results || []
      if (!list.length) throw new Error('That batch has no live animals')
      await c.env.DB.batch(list.map((a: any) =>
        c.env.DB.prepare(`INSERT INTO vaccinations (animal_id,batch_id,vaccine_name,scheduled_date,dose,route,vet_name,lot_number,lot_expiry,cost,status,notes)
          VALUES (?,?,?,?,?,?,?,?,?,?,'scheduled',?)`)
          .bind(a.id, Number(b.batch_id), b.vaccine_name, date, b.dose || null, b.route || null, b.vet_name || null, b.lot_number || null, b.lot_expiry || null, n(b.cost), b.notes || null)
      ))
      return c.redirect(`/vet?tab=vaccinations&ok=${encodeURIComponent(`Scheduled for ${list.length} animals in the batch.`)}`)
    }
    if (!b.animal_id) throw new Error('Select an animal or a batch')
    await c.env.DB.prepare(
      `INSERT INTO vaccinations (animal_id,vaccine_name,scheduled_date,dose,route,vet_name,lot_number,lot_expiry,cost,status,notes)
       VALUES (?,?,?,?,?,?,?,?,?,'scheduled',?)`
    ).bind(Number(b.animal_id), b.vaccine_name, date, b.dose || null, b.route || null, b.vet_name || null, b.lot_number || null, b.lot_expiry || null, n(b.cost), b.notes || null).run()
    return c.redirect(`/vet?tab=vaccinations&ok=${encodeURIComponent('Vaccination scheduled.')}`)
  } catch (e: any) {
    return c.redirect(`/vet?tab=vaccinations&err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/vaccination/complete', async (c) => {
  const b = await body(c)
  try {
    if (!b.vaccination_id) throw new Error('Select a vaccination record')
    await completeVaccination(c.env.DB, {
      vaccinationId: Number(b.vaccination_id),
      doneDate: b.done_date || today(),
      cost: n(b.cost),
      vetName: b.vet_name,
      lotNumber: b.lot_number,
      nextDue: b.next_due || undefined,
    })
    return c.redirect(`/vet?tab=vaccinations&ok=${encodeURIComponent('Vaccination completed and cost posted.')}`)
  } catch (e: any) {
    return c.redirect(`/vet?tab=vaccinations&err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/medicine', async (c) => {
  const b = await body(c)
  try {
    await c.env.DB.prepare(`INSERT INTO medicines (code,name,unit,min_stock,avg_cost) VALUES (?,?,?,?,0)`)
      .bind(b.code, b.name, b.unit || 'dose', n(b.min_stock)).run()
    return c.redirect(`/vet?tab=medicines&ok=${encodeURIComponent('Medicine added.')}`)
  } catch (e: any) {
    return c.redirect(`/vet?tab=medicines&err=${encodeURIComponent(e.message)}`)
  }
})

app.post('/medicine/receive', async (c) => {
  const b = await body(c)
  try {
    await receiveMedicine(c.env.DB, {
      medicineId: Number(b.medicine_id), date: b.date || today(),
      qty: n(b.qty), unitCost: n(b.unit_cost), paid: b.paid ? n(b.paid) : undefined,
      expiry: b.expiry || undefined, batchNo: b.batch_no || undefined,
    })
    return c.redirect(`/vet?tab=medicines&ok=${encodeURIComponent('Medicine received into store.')}`)
  } catch (e: any) {
    return c.redirect(`/vet?tab=medicines&err=${encodeURIComponent(e.message)}`)
  }
})


// ---------------- TREATMENT DETAIL ----------------
app.get('/treatment/:id', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  if (!Number.isFinite(id) || id <= 0) return c.notFound()
  const t = await db
    .prepare(
      `SELECT t.*, a.animal_code, m.name AS store_medicine, m.code AS store_code
       FROM treatments t JOIN animals a ON a.id=t.animal_id
       LEFT JOIN medicines m ON m.id=t.medicine_id WHERE t.id=?`
    )
    .bind(id)
    .first<any>()
  if (!t) return c.notFound()
  const moves = await db
    .prepare(
      `SELECT mv.*, m.name AS med_name FROM medicine_moves mv JOIN medicines m ON m.id=mv.medicine_id
       WHERE mv.ref_type='treatment' AND mv.ref_id=? ORDER BY mv.id`
    )
    .bind(id)
    .all<any>()
  const attachments = await listAttachments(db, 'treatment', id)
  const row = (k: string, v: string) => `<div class="split-totals"><span class="muted">${esc(k)}</span><span>${v}</span></div>`

  const body = `
  ${flashBox(c)}
  <div class="grid-23">
    ${card('The case', `
      <dl class="dl" style="margin-bottom:14px">
        <dt>Animal</dt><dd><a class="link mono" href="/animals/${t.animal_id}">${esc(t.animal_code)}</a></dd>
        <dt>Started</dt><dd class="mono">${esc(t.start_date)}</dd>
        ${t.end_date ? `<dt>Ended</dt><dd class="mono">${esc(t.end_date)}</dd>` : ''}
        <dt>Complaint</dt><dd>${esc(t.complaint || '—')}</dd>
        <dt>Diagnosis</dt><dd>${esc(t.diagnosis || '—')}</dd>
        <dt>Vet</dt><dd>${esc(t.vet_name || '—')}</dd>
      </dl>
      ${row('Medicine', esc(t.medicine_name || t.store_medicine || '—'))}
      ${row('Quantity', `${fmtNum(t.qty, 2)} ${esc(t.unit || '')}`)}
      ${row('Batch used', `<span class="mono">${esc(t.batch_no || '—')}</span>`)}
      ${row('Batch expiry', `<span class="mono">${esc(t.batch_expiry || '—')}</span>`)}
      ${row('Dosage', esc(t.dosage || '—'))}
      ${row('Cost', money(t.cost))}
      ${row('Outcome', esc(t.outcome || t.status))}
      ${t.instructions ? row('Instructions', esc(t.instructions)) : ''}
      ${t.notes ? row('Notes', esc(t.notes)) : ''}
    `)}
    ${card('Stock drawn from the store', table(['Date', 'Medicine', 'Batch', 'Expiry', 'Qty', 'Value'],
      (moves.results || []).map((m: any) => [
        `<span class="mono">${esc(m.move_date)}</span>`,
        esc(m.med_name),
        `<span class="mono">${esc(m.batch_no || '—')}</span>`,
        `<span class="mono">${esc(m.expiry_date || '—')}</span>`,
        `<span class="ta-r">${fmtNum(m.qty, 2)}</span>`,
        `<span class="ta-r">${money(m.total_cost)}</span>`,
      ]), { empty: 'No stock was drawn — the medicine was bought outside the store.', align: [4, 5] }), { cls: 'flush' })}
  </div>
  ${attachmentPanel({ entityType: 'treatment', entityId: id, rows: attachments, back: `/vet/treatment/${id}` })}
  <a class="btn" href="/vet?tab=treatments">← All treatments</a>
  `
  return c.html(layout({ title: `Treatment — ${t.animal_code}`, active: '/vet', subtitle: `${t.complaint || ''} · ${t.start_date}`, body }))
})

export default app
