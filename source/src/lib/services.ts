// ============================================================
// BUSINESS SERVICES
// All money-moving operations. Each function posts exactly one
// balanced journal entry and keeps subsidiary ledgers in sync.
// ============================================================
import { A } from './coa'
import { postEntry, JLine, animalCost } from './posting'
import { writeIssue } from './stock'
import { r2, today, nextSeq, daysBetween, num, LIVE_STATUSES } from './util'

export type DB = D1Database

// ------------------------------------------------------------
// ANIMAL CREATION
// ------------------------------------------------------------
export interface NewAnimal {
  animal_code?: string
  ear_tag?: string
  barcode?: string
  breed?: string
  sex?: string
  birth_date?: string
  supplier_id?: number | null
  purchase_date: string
  arrival_date?: string
  batch_id?: number | null
  barn_id?: number | null
  pen?: string
  initial_weight: number
  purchase_price_per_kg: number
  transport_cost?: number
  other_acq_cost?: number
  health_status?: string
  initial_condition?: string
  target_weight?: number
  notes?: string
}

export async function createAnimal(db: DB, a: NewAnimal): Promise<number> {
  const code = a.animal_code || (await nextSeq(db, 'animal', `CF-${a.purchase_date.slice(0, 4)}-`, 4))
  const purchaseCost = r2(num(a.initial_weight) * num(a.purchase_price_per_kg))
  const res = await db
    .prepare(
      `INSERT INTO animals (animal_code,ear_tag,barcode,breed,sex,birth_date,supplier_id,purchase_date,arrival_date,
        batch_id,barn_id,pen,initial_weight,purchase_price_per_kg,purchase_cost,transport_cost,other_acq_cost,
        health_status,initial_condition,target_weight,status,notes)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'received',?)`
    )
    .bind(
      code, a.ear_tag || null, a.barcode || null, a.breed || null, a.sex || 'male', a.birth_date || null,
      a.supplier_id ?? null, a.purchase_date, a.arrival_date || a.purchase_date,
      a.batch_id ?? null, a.barn_id ?? null, a.pen || null,
      r2(num(a.initial_weight)), r2(num(a.purchase_price_per_kg)), purchaseCost,
      r2(num(a.transport_cost)), r2(num(a.other_acq_cost)),
      a.health_status || 'good', a.initial_condition || null,
      r2(num(a.target_weight, 450)), a.notes || null
    )
    .run()
  const id = Number(res.meta.last_row_id)

  await db.prepare(`INSERT INTO weight_records (animal_id,weigh_date,weight,method,notes) VALUES (?,?,?,?,?)`)
    .bind(id, a.purchase_date, r2(num(a.initial_weight)), 'purchase', 'Initial / purchase weight').run()

  await db.prepare(`INSERT INTO animal_events (animal_id,event_date,event_type,to_status,notes) VALUES (?,?,?,?,?)`)
    .bind(id, a.purchase_date, 'status_change', 'received', 'Animal registered').run()
  return id
}

/** Capitalise a batch of animals in ONE journal entry (efficient + auditable). */
export async function capitaliseAnimals(
  db: DB,
  animalIds: number[],
  opts: {
    date: string
    totalAmount: number
    paid: number
    cashCode?: string
    supplierId?: number | null
    batchId?: number | null
    description: string
    sourceType?: string
    sourceId?: number | null
    perAnimal?: Map<number, number>
  }
): Promise<number> {
  const lines: JLine[] = []
  if (opts.perAnimal && opts.perAnimal.size) {
    for (const [aid, amt] of opts.perAnimal) {
      if (amt === 0) continue
      lines.push({ code: A.LIVESTOCK, debit: amt, animalId: aid, batchId: opts.batchId ?? null, supplierId: opts.supplierId ?? null })
    }
  } else {
    const each = r2(opts.totalAmount / Math.max(1, animalIds.length))
    let acc = 0
    animalIds.forEach((aid, i) => {
      const amt = i === animalIds.length - 1 ? r2(opts.totalAmount - acc) : each
      acc = r2(acc + amt)
      lines.push({ code: A.LIVESTOCK, debit: amt, animalId: aid, batchId: opts.batchId ?? null, supplierId: opts.supplierId ?? null })
    })
  }
  const paid = r2(Math.min(opts.paid, opts.totalAmount))
  const unpaid = r2(opts.totalAmount - paid)
  if (paid > 0) lines.push({ code: opts.cashCode || A.CASH, credit: paid, memo: 'Paid at purchase' })
  if (unpaid > 0) lines.push({ code: A.AP, credit: unpaid, supplierId: opts.supplierId ?? null, memo: 'On account' })

  return postEntry(db, lines, {
    date: opts.date, description: opts.description,
    sourceType: opts.sourceType || 'purchase', sourceId: opts.sourceId ?? null,
  })
}

// ------------------------------------------------------------
// INVENTORY: FEED & MEDICINE
// ------------------------------------------------------------
export async function receiveFeed(
  db: DB,
  p: { feedItemId: number; date: string; qty: number; unitCost: number; paid?: number; cashCode?: string; supplierId?: number | null; expiry?: string; batchNo?: string; notes?: string }
): Promise<{ entryId: number; moveId: number; invoiceId: number }> {
  const total = r2(p.qty * p.unitCost)
  const paid = r2(p.paid ?? total)

  const item = await db.prepare(`SELECT avg_cost, name FROM feed_items WHERE id=?`).bind(p.feedItemId).first<any>()
  if (!item) throw new Error('Feed item not found')
  const stock = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN move_type='in' THEN qty ELSE -qty END),0) AS q FROM feed_moves WHERE feed_item_id=?`).bind(p.feedItemId).first<any>()
  const oldQty = r2(stock?.q ?? 0)
  const oldVal = r2(oldQty * num(item.avg_cost))
  const newQty = r2(oldQty + p.qty)
  const newAvg = newQty > 0 ? r2((oldVal + total) / newQty) : 0

  // The batch number and expiry are what make a later issue traceable to the
  // sack it came from, and what the expiry report is built on.
  const mv = await db.prepare(
    `INSERT INTO feed_moves (feed_item_id,move_date,move_type,qty,unit_cost,total_cost,ref_type,expiry_date,batch_no,notes)
     VALUES (?,?,'in',?,?,?,'purchase',?,?,?)`
  ).bind(p.feedItemId, p.date, p.qty, p.unitCost, total, p.expiry || null, p.batchNo || null, p.notes || null).run()
  await db.prepare(`UPDATE feed_items SET avg_cost=? WHERE id=?`).bind(newAvg, p.feedItemId).run()

  const lines: JLine[] = [{ code: A.FEED_INV, debit: total, memo: 'Feed received' }]
  if (paid > 0) lines.push({ code: p.cashCode || A.CASH, credit: paid })
  if (r2(total - paid) > 0) lines.push({ code: A.AP, credit: r2(total - paid), supplierId: p.supplierId ?? null })

  const entryId = await postEntry(db, lines, { date: p.date, description: 'Feed purchase', sourceType: 'feed', sourceId: Number(mv.meta.last_row_id) })

  // Documentation layer: always create a purchase invoice so the AP subsidiary
  // ledger (invoices) reconciles exactly with the GL payable balance (2000).
  const feedName = item?.name
  const inv = await db.prepare(
    `INSERT INTO purchase_invoices (invoice_no,invoice_date,supplier_id,category,subtotal,transport,commission,other_costs,total,paid_amount,payment_type,cash_account,status,notes)
     VALUES (?,?,?,'feed',?,0,0,0,?,?,?,?,'posted',?)`
  ).bind(
    await nextSeq(db, 'pinv', 'PI-', 4), p.date, p.supplierId ?? null,
    total, total, paid, paid >= total ? 'cash' : 'credit', p.cashCode || A.CASH,
    `Feed received — ${feedName || 'feed'} (${p.qty} kg)`
  ).run()

  return { entryId, moveId: Number(mv.meta.last_row_id), invoiceId: Number(inv.meta.last_row_id) }
}

export async function receiveMedicine(
  db: DB,
  p: { medicineId: number; date: string; qty: number; unitCost: number; paid?: number; cashCode?: string; expiry?: string; batchNo?: string; notes?: string }
): Promise<{ entryId: number; invoiceId: number }> {
  const total = r2(p.qty * p.unitCost)
  const paid = r2(p.paid ?? total)
  const item = await db.prepare(`SELECT avg_cost, name FROM medicines WHERE id=?`).bind(p.medicineId).first<any>()
  if (!item) throw new Error('Medicine not found')
  const stock = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN move_type='in' THEN qty ELSE -qty END),0) AS q FROM medicine_moves WHERE medicine_id=?`).bind(p.medicineId).first<any>()
  const oldQty = r2(stock?.q ?? 0)
  const newQty = r2(oldQty + p.qty)
  const newAvg = newQty > 0 ? r2((r2(oldQty * num(item.avg_cost)) + total) / newQty) : 0

  await db.prepare(
    `INSERT INTO medicine_moves (medicine_id,move_date,move_type,qty,unit_cost,total_cost,ref_type,expiry_date,batch_no,notes)
     VALUES (?,?,'in',?,?,?,'purchase',?,?,?)`
  ).bind(p.medicineId, p.date, p.qty, p.unitCost, total, p.expiry || null, p.batchNo || null, p.notes || null).run()
  await db.prepare(`UPDATE medicines SET avg_cost=? WHERE id=?`).bind(newAvg, p.medicineId).run()

  const lines: JLine[] = [{ code: A.MED_INV, debit: total, memo: 'Medicine received' }]
  if (paid > 0) lines.push({ code: p.cashCode || A.CASH, credit: paid })
  if (r2(total - paid) > 0) lines.push({ code: A.AP, credit: r2(total - paid) })

  const entryId = await postEntry(db, lines, { date: p.date, description: 'Medicine purchase', sourceType: 'vet' })

  // Same documentation rule as feed: keep the AP subsidiary ledger in step with the GL.
  const med = await db.prepare(`SELECT name FROM medicines WHERE id=?`).bind(p.medicineId).first<any>()
  const inv = await db.prepare(
    `INSERT INTO purchase_invoices (invoice_no,invoice_date,category,subtotal,transport,commission,other_costs,total,paid_amount,payment_type,cash_account,status,notes)
     VALUES (?,?,'medicine',?,0,0,0,?,?,?,?,'posted',?)`
  ).bind(
    await nextSeq(db, 'pinv', 'PI-', 4), p.date,
    total, total, paid, paid >= total ? 'cash' : 'credit', p.cashCode || A.CASH,
    `Medicine received — ${med?.name || 'medicine'} (${p.qty} units)`
  ).run()

  return { entryId, invoiceId: Number(inv.meta.last_row_id) }
}

// ------------------------------------------------------------
// FEED CONSUMPTION + ALLOCATION
// ------------------------------------------------------------
export interface EligibleAnimal {
  id: number
  weight: number
  initial_weight: number
  days: number
}

/** Animals alive/active over a period, with driver values for allocation. */
export async function eligibleAnimals(
  db: DB,
  targetType: 'animal' | 'batch' | 'barn',
  targetId: number | null,
  from: string,
  to: string
): Promise<EligibleAnimal[]> {
  let where = `a.status IN ('purchased','transported','received','quarantine','active','treatment','ready','suspended')`
  const binds: any[] = []
  if (targetType === 'animal') { where += ` AND a.id=?`; binds.push(targetId) }
  if (targetType === 'batch') { where += ` AND a.batch_id=?`; binds.push(targetId) }
  if (targetType === 'barn') { where += ` AND a.barn_id=?`; binds.push(targetId) }

  const rows = await db.prepare(
    `SELECT a.id, a.initial_weight,
            COALESCE((SELECT w.weight FROM weight_records w WHERE w.animal_id=a.id ORDER BY w.weigh_date DESC, w.id DESC LIMIT 1), a.initial_weight) AS weight,
            a.arrival_date, a.purchase_date, a.exit_date
     FROM animals a WHERE ${where}`
  ).bind(...binds).all<any>()

  const out: EligibleAnimal[] = []
  for (const r of rows.results || []) {
    const start = r.arrival_date || r.purchase_date || from
    const end = r.exit_date && r.exit_date < to ? r.exit_date : to
    const days = Math.max(0, daysBetween(start < from ? from : start, end) + 1)
    if (days <= 0) continue
    out.push({ id: r.id, weight: num(r.weight), initial_weight: num(r.initial_weight), days })
  }
  return out
}

export function allocateBy(
  animals: EligibleAnimal[],
  basis: 'equal' | 'weight' | 'days' | 'initial_weight' | 'individual',
  totalAmount: number,
  individual?: { animalId: number; value: number }[]
): { animalId: number; basisValue: number; sharePct: number; amount: number }[] {
  if (basis === 'individual' && individual?.length) {
    const tot = individual.reduce((s, x) => s + x.value, 0) || 1
    return individual.map((x) => ({
      animalId: x.animalId, basisValue: x.value, sharePct: r2((x.value / tot) * 100),
      amount: r2(totalAmount * (x.value / tot)),
    }))
  }
  const driver = (a: EligibleAnimal) =>
    basis === 'weight' ? a.weight : basis === 'days' ? a.days : basis === 'initial_weight' ? a.initial_weight : 1
  const total = animals.reduce((s, a) => s + driver(a), 0) || 1
  let acc = 0
  return animals.map((a, i) => {
    const amt = i === animals.length - 1 ? r2(totalAmount - acc) : r2(totalAmount * (driver(a) / total))
    acc = r2(acc + amt)
    return { animalId: a.id, basisValue: driver(a), sharePct: r2((driver(a) / total) * 100), amount: amt }
  })
}

export async function recordFeedConsumption(
  db: DB,
  p: {
    date: string
    feedItemId: number
    targetType: 'animal' | 'batch' | 'barn'
    targetId: number | null
    qty: number
    basis: 'individual' | 'equal' | 'weight' | 'days'
    individual?: { animalId: number; value: number }[]
    notes?: string
  }
): Promise<{ consumptionId: number; entryId: number; totalCost: number }> {
  const item = await db.prepare(`SELECT avg_cost, name FROM feed_items WHERE id=?`).bind(p.feedItemId).first<any>()
  if (!item) throw new Error('Feed item not found')
  const unitCost = r2(num(item.avg_cost))
  const totalCost = r2(p.qty * unitCost)

  const stock = await db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN move_type='in' THEN qty ELSE -qty END),0) AS q FROM feed_moves WHERE feed_item_id=?`
  ).bind(p.feedItemId).first<any>()
  const avail = r2(stock?.q ?? 0)
  if (p.qty > avail + 0.0001) throw new Error(`Insufficient stock for ${item.name}: available ${avail}, requested ${p.qty}`)

  const animals = await eligibleAnimals(db, p.targetType, p.targetId, p.date, p.date)
  if (!animals.length) throw new Error('No eligible animals for this consumption target/date')

  const allocs = allocateBy(animals, p.basis, totalCost, p.individual)

  const cons = await db.prepare(
    `INSERT INTO feed_consumptions (feed_date,feed_item_id,target_type,target_id,qty,unit_cost,total_cost,basis,notes)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).bind(p.date, p.feedItemId, p.targetType, p.targetId, p.qty, unitCost, totalCost, p.basis, p.notes || null).run()
  const consId = Number(cons.meta.last_row_id)

  // Feed leaves the store nearest-expiry first, and each out-move carries the
  // batch it came from (lib/stock.ts). Old stock recorded without a batch still
  // issues: it comes back as one untagged slice.
  await writeIssue(db, {
    kind: 'feed', itemId: p.feedItemId, date: p.date, qty: p.qty,
    unitCost, refType: 'consumption', refId: consId,
  })

  const stmts = allocs.map((al) =>
    db.prepare(`INSERT INTO feed_consumption_allocations (consumption_id,animal_id,qty,amount,basis_value,basis) VALUES (?,?,?,?,?,?)`)
      .bind(consId, al.animalId, r2(p.qty * (al.sharePct / 100)), al.amount, al.basisValue, p.basis)
  )
  if (stmts.length) await db.batch(stmts)

  const lines: JLine[] = allocs.filter((a) => a.amount !== 0).map((al) => ({
    code: A.LIVESTOCK, debit: al.amount, animalId: al.animalId, memo: `Feed allocation (${p.basis})`,
  }))
  lines.push({ code: A.FEED_INV, credit: totalCost, memo: 'Feed issued from store' })

  const entryId = await postEntry(db, lines, {
    date: p.date, description: `Feed consumption — ${item.name} (${p.qty} kg)`, sourceType: 'feed', sourceId: consId,
  })
  return { consumptionId: consId, entryId, totalCost }
}

// ------------------------------------------------------------
// VETERINARY
// ------------------------------------------------------------
export async function recordTreatment(
  db: DB,
  p: {
    animalId: number; startDate: string; endDate?: string; complaint?: string; diagnosis?: string
    medicineId?: number | null; medicineName?: string; qty?: number; unit?: string; dosage?: string
    vetName?: string; instructions?: string; cost: number; followUp?: string; notes?: string
    paidFromCash?: boolean; cashCode?: string
    /** Batch/lot used, when the medicine came from outside the store. */
    batchNo?: string
    batchExpiry?: string
  }
): Promise<{ treatmentId: number; entryId: number }> {
  const cost = r2(p.cost)
  // Which batch was drawn is only known once the store has been asked, so the
  // treatment row is written first and stamped below.
  const tr = await db.prepare(
    `INSERT INTO treatments (animal_id,start_date,end_date,complaint,diagnosis,medicine_id,medicine_name,qty,unit,dosage,
      vet_name,instructions,cost,follow_up_date,outcome,status,notes,batch_no,batch_expiry)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'ongoing','active',?,?,?)`
  ).bind(
    p.animalId, p.startDate, p.endDate || null, p.complaint || null, p.diagnosis || null,
    p.medicineId ?? null, p.medicineName || null, r2(num(p.qty)), p.unit || null, p.dosage || null,
    p.vetName || null, p.instructions || null, cost, p.followUp || null, p.notes || null,
    p.batchNo || null, p.batchExpiry || null
  ).run()
  const trId = Number(tr.meta.last_row_id)

  const lines: JLine[] = [{ code: A.LIVESTOCK, debit: cost, animalId: p.animalId, memo: 'Treatment cost' }]

  if (p.medicineId && (p.qty || 0) > 0 && !p.paidFromCash) {
    // Nearest-expiry batch first, and the treatment records which vial it was,
    // so a reaction can be traced back to a lot.
    const slices = await writeIssue(db, {
      kind: 'medicine', itemId: p.medicineId, date: p.startDate, qty: num(p.qty),
      unitCost: num(p.qty) > 0 ? r2(cost / num(p.qty)) : 0,
      refType: 'treatment', refId: trId,
    })
    const tagged = slices.filter((s) => s.batch_no || s.expiry_date)
    if (tagged.length) {
      await db.prepare(`UPDATE treatments SET batch_no=?, batch_expiry=? WHERE id=?`)
        .bind(tagged.map((s) => s.batch_no || '—').join(', '), tagged[0].expiry_date || null, trId)
        .run()
    }
    lines.push({ code: A.MED_INV, credit: cost, memo: 'Medicine issued' })
  } else {
    lines.push({ code: p.cashCode || A.CASH, credit: cost, memo: 'Vet cost paid' })
  }

  const entryId = await postEntry(db, lines, {
    date: p.startDate, description: `Treatment — animal #${p.animalId}`, sourceType: 'vet', sourceId: trId,
  })
  await db.prepare(`UPDATE animals SET health_status='sick', status=CASE WHEN status IN ('active','ready') THEN 'treatment' ELSE status END WHERE id=?`)
    .bind(p.animalId).run()
  await db.prepare(`INSERT INTO animal_events (animal_id,event_date,event_type,notes) VALUES (?,?,'treat',?)`)
    .bind(p.animalId, p.startDate, p.complaint || 'Treatment recorded').run()
  return { treatmentId: trId, entryId }
}

export async function completeVaccination(
  db: DB,
  p: { vaccinationId: number; doneDate: string; cost: number; vetName?: string; lotNumber?: string; nextDue?: string; cashCode?: string }
): Promise<number> {
  const v = await db.prepare(`SELECT * FROM vaccinations WHERE id=?`).bind(p.vaccinationId).first<any>()
  if (!v) throw new Error('Vaccination record not found')
  const cost = r2(p.cost)
  await db.prepare(
    `UPDATE vaccinations SET done_date=?, status='completed', cost=?, vet_name=COALESCE(?,vet_name),
      lot_number=COALESCE(?,lot_number), next_due_date=COALESCE(?,next_due_date) WHERE id=?`
  ).bind(p.doneDate, cost, p.vetName || null, p.lotNumber || null, p.nextDue || null, p.vaccinationId).run()

  const lines: JLine[] = [{ code: A.LIVESTOCK, debit: cost, animalId: v.animal_id ?? null, batchId: v.batch_id ?? null, memo: `Vaccination: ${v.vaccine_name}` }]
  lines.push({ code: p.cashCode || A.CASH, credit: cost })

  const entryId = await postEntry(db, lines, { date: p.doneDate, description: `Vaccination — ${v.vaccine_name}`, sourceType: 'vet', sourceId: p.vaccinationId })

  if (v.animal_id) {
    await db.prepare(`INSERT INTO animal_events (animal_id,event_date,event_type,notes) VALUES (?,?,'vaccinate',?)`)
      .bind(v.animal_id, p.doneDate, v.vaccine_name).run()
  }
  if (p.nextDue) {
    await db.prepare(
      `INSERT INTO vaccinations (animal_id,batch_id,vaccine_name,scheduled_date,status,notes) VALUES (?,?,?,?,'scheduled','Auto-scheduled follow-up')`
    ).bind(v.animal_id ?? null, v.batch_id ?? null, v.vaccine_name, p.nextDue).run()
  }
  return entryId
}

export async function recordMortality(
  db: DB,
  p: { animalId: number; deathDate: string; cause?: string; vetName?: string; disposal?: string; salvageValue?: number; notes?: string }
): Promise<{ entryId: number; written: number }> {
  const a = await db.prepare(`SELECT * FROM animals WHERE id=?`).bind(p.animalId).first<any>()
  if (!a) throw new Error('Animal not found')
  if (a.status === 'sold' || a.status === 'dead') throw new Error('Animal already exited')
  const carried = await animalCost(db, p.animalId)
  const salvage = r2(num(p.salvageValue))

  await db.prepare(`INSERT INTO mortality_records (animal_id,death_date,cause,vet_name,disposal,salvage_value,notes) VALUES (?,?,?,?,?,?,?)`)
    .bind(p.animalId, p.deathDate, p.cause || null, p.vetName || null, p.disposal || null, salvage, p.notes || null).run()

  const lines: JLine[] = []
  if (carried > 0) lines.push({ code: A.MORTALITY, debit: r2(carried - salvage), animalId: p.animalId, memo: 'Loss on death (book value)' })
  if (salvage > 0) lines.push({ code: A.CASH, debit: salvage, memo: 'Salvage proceeds' })
  if (carried > 0) lines.push({ code: A.LIVESTOCK, credit: carried, animalId: p.animalId, memo: 'Remove animal from live stock' })

  const entryId = lines.length
    ? await postEntry(db, lines, { date: p.deathDate, description: `Mortality — ${a.animal_code}`, sourceType: 'mortality', sourceId: p.animalId })
    : 0

  await db.prepare(`UPDATE animals SET status='dead', exit_date=?, health_status='critical' WHERE id=?`).bind(p.deathDate, p.animalId).run()
  await db.prepare(`INSERT INTO animal_events (animal_id,event_date,event_type,from_status,to_status,notes) VALUES (?,?,'death',?,'dead',?)`)
    .bind(p.animalId, p.deathDate, a.status, p.cause || 'Death recorded').run()
  return { entryId, written: r2(carried - salvage) }
}

// ------------------------------------------------------------
// SALES
// ------------------------------------------------------------
export async function recordSale(
  db: DB,
  p: {
    date: string; customerId: number | null; animalIds: number[]
    pricePerKg: number
    weights?: Map<number, number>
    discount?: number; commission?: number; transport?: number; otherExpenses?: number
    received?: number; cashCode?: string
  }
): Promise<{ saleId: number; entryId: number; revenue: number; cost: number }> {
  if (!p.animalIds.length) throw new Error('Select at least one animal')
  const animals: any[] = []
  for (const id of p.animalIds) {
    const a = await db.prepare(`SELECT * FROM animals WHERE id=?`).bind(id).first<any>()
    if (!a) throw new Error(`Animal ${id} not found`)
    // Only an animal that is actually in the herd can be sold. 'sold', 'dead'
    // and 'cancelled' (a purchase invoice that was reversed) are all out.
    if (!(LIVE_STATUSES as string[]).includes(String(a.status))) {
      throw new Error(`${a.animal_code} is not available for sale (${a.status})`)
    }
    // Sale weight precedence: explicitly supplied > latest weigh-in > initial weight.
    // Never silently default to the PURCHASE weight — that would book the animal
    // at arrival weight and manufacture a fictitious loss.
    let w = p.weights?.get(id)
    if (w === undefined || !(w > 0)) {
      const latest = await db.prepare(
        `SELECT weight FROM weight_records WHERE animal_id=? AND weigh_date<=?
         ORDER BY weigh_date DESC, id DESC LIMIT 1`
      ).bind(id, p.date).first<any>()
      w = num(latest?.weight) > 0 ? num(latest.weight) : num(a.initial_weight)
    }
    const cost = await animalCost(db, id)
    animals.push({ ...a, saleWeight: r2(num(w)), cost })
  }

  const grossWeight = r2(animals.reduce((s, a) => s + a.saleWeight, 0))
  const grossAmount = r2(grossWeight * p.pricePerKg)
  const totalCost = r2(animals.reduce((s, a) => s + a.cost, 0))
  const disc = r2(num(p.discount))
  const comm = r2(num(p.commission))
  const trans = r2(num(p.transport))
  const other = r2(num(p.otherExpenses))
  const netRevenue = r2(grossAmount - disc - comm - trans - other)
  const received = r2(num(p.received, netRevenue))

  // allocate net revenue across animals pro-rata by weight
  const netPerKg = grossWeight > 0 ? netRevenue / grossWeight : 0

  const inv = await db.prepare(
    `INSERT INTO sale_invoices (invoice_no,invoice_date,customer_id,gross_weight,price_per_kg,gross_amount,discount,
      commission,transport,other_expenses,net_revenue,received_amount,payment_type,cash_account,status,notes)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'posted',?)`
  ).bind(
    await nextSeq(db, 'sale', 'SL-', 4), p.date, p.customerId ?? null, grossWeight, p.pricePerKg, grossAmount, disc,
    comm, trans, other, netRevenue, received, received >= netRevenue ? 'cash' : 'credit',
    p.cashCode || A.CASH, `Cattle sale — ${animals.length} head`
  ).run()
  const saleId = Number(inv.meta.last_row_id)
  await db.prepare(`UPDATE sale_invoices SET invoice_no=? WHERE id=?`)
    .bind(`SL-${String(saleId).padStart(4, '0')}`, saleId).run()

  const lineStmts: any[] = []
  const costLines: JLine[] = []
  for (const a of animals) {
    const lineRevenue = r2(a.saleWeight * netPerKg)
    const profit = r2(lineRevenue - a.cost)
    lineStmts.push(
      db.prepare(`INSERT INTO sale_invoice_lines (invoice_id,animal_id,weight_kg,price_per_kg,amount,cost_released,profit) VALUES (?,?,?,?,?,?,?)`)
        .bind(saleId, a.id, a.saleWeight, p.pricePerKg, lineRevenue, a.cost, profit)
    )
    costLines.push({ code: A.LIVESTOCK, credit: a.cost, animalId: a.id, memo: 'Cost released on sale' })
    await db.prepare(`UPDATE animals SET status='sold', exit_date=?, sale_price_total=? WHERE id=?`)
      .bind(p.date, lineRevenue, a.id).run()
    await db.prepare(`INSERT INTO animal_events (animal_id,event_date,event_type,from_status,to_status,notes) VALUES (?,?,'sale',?,'sold',?)`)
      .bind(a.id, p.date, a.status, `Sold ${a.saleWeight}kg @ ${p.pricePerKg}/kg`).run()
  }
  if (lineStmts.length) await db.batch(lineStmts)

  const lines: JLine[] = [
    ...(received > 0 ? [{ code: p.cashCode || A.CASH, debit: received, memo: 'Sale proceeds received' } as JLine] : []),
    ...(r2(netRevenue - received) > 0 ? [{ code: A.AR, debit: r2(netRevenue - received), customerId: p.customerId ?? null, memo: 'Receivable' } as JLine] : []),
    { code: A.REV_CATTLE, credit: netRevenue, customerId: p.customerId ?? null, memo: 'Cattle sales' },
    { code: A.COGS, debit: totalCost, memo: 'Cost of cattle sold' },
    ...costLines,
  ]

  const entryId = await postEntry(db, lines, { date: p.date, description: `Cattle sale — ${animals.length} head`, sourceType: 'sale', sourceId: saleId })
  await db.prepare(`UPDATE sale_invoices SET invoice_no=?, notes=? WHERE id=?`).bind(`SL-${String(saleId).padStart(4, '0')}`, `Entry ${entryId}`, saleId).run()

  if (p.customerId && received > 0) {
    await db.prepare(`INSERT INTO transactions (txn_no,entry_id,txn_date,direction,account_code,amount,category,counterparty_type,counterparty_id,description,created_by)
      VALUES (?,?,?,'receipt',?,?,'animal_sales','customer',?,?,'system')`)
      .bind(await nextSeq(db, 'txn', 'TX-', 5), entryId, p.date, p.cashCode || A.CASH, received, p.customerId, `Sale #${saleId}`).run()
  }
  return { saleId, entryId, revenue: netRevenue, cost: totalCost }
}

// ------------------------------------------------------------
// CASH TRANSACTIONS (capital, drawings, loans, expenses)
// ------------------------------------------------------------
export const TXN_RULES: Record<string, { dr: string; cr: string; kind: string }> = {
  capital_injection:     { dr: A.CASH,     cr: A.CAPITAL,   kind: 'financing' },
  partner_contribution:  { dr: A.CASH,     cr: A.PARTNER,   kind: 'financing' },
  loan_received:         { dr: A.CASH,     cr: A.LOANS,     kind: 'financing' },
  loan_repayment:        { dr: A.LOANS,    cr: A.CASH,      kind: 'financing' },
  interest_paid:         { dr: A.INTEREST, cr: A.CASH,      kind: 'financing' },
  owner_withdrawal:      { dr: A.DRAWINGS, cr: A.CASH,      kind: 'financing' },
  partner_withdrawal:    { dr: A.DRAWINGS, cr: A.CASH,      kind: 'financing' },
  salaries:              { dr: A.OVERHEAD, cr: A.CASH,      kind: 'operating' },
  employee_advance:      { dr: A.EMP_ADV,  cr: A.CASH,      kind: 'operating' },
  utilities:             { dr: A.OVERHEAD, cr: A.CASH,      kind: 'operating' },
  rent:                  { dr: A.OVERHEAD, cr: A.CASH,      kind: 'operating' },
  maintenance:           { dr: A.OVERHEAD, cr: A.CASH,      kind: 'operating' },
  security:              { dr: A.OVERHEAD, cr: A.CASH,      kind: 'operating' },
  admin_expense:         { dr: A.OVERHEAD, cr: A.CASH,      kind: 'operating' },
  other_payment:         { dr: A.OVERHEAD, cr: A.CASH,      kind: 'operating' },
  other_receipt:         { dr: A.CASH,     cr: A.REV_MISC,  kind: 'operating' },
  customer_collection:   { dr: A.CASH,     cr: A.AR,        kind: 'operating' },
  supplier_payment:      { dr: A.AP,       cr: A.CASH,      kind: 'operating' },
  equipment_purchase:    { dr: A.FA_EQ,    cr: A.CASH,      kind: 'investing' },
}

export async function recordCashTxn(
  db: DB,
  p: {
    date: string; direction: 'receipt' | 'payment' | 'transfer'
    accountCode: string; toAccountCode?: string; amount: number; category: string
    counterpartyType?: string; counterpartyId?: number | null
    method?: string; reference?: string; description?: string; animalId?: number | null; batchId?: number | null
    documentUrl?: string
    /** Free-text payer/payee as typed on the voucher. */
    partyName?: string | null
    /** Chosen counter-account. Falls back to the category rule when omitted. */
    counterCode?: string
    invoiceType?: string
    invoiceId?: number | null
  }
): Promise<{ txnId: number; entryId: number }> {
  const amt = r2(p.amount)
  if (!(amt > 0)) throw new Error('Amount must be greater than zero')

  let lines: JLine[] = []
  if (p.direction === 'transfer') {
    if (!p.toAccountCode) throw new Error('Transfer requires a destination account')
    lines = [
      { code: p.toAccountCode, debit: amt, memo: 'Transfer in' },
      { code: p.accountCode, credit: amt, memo: 'Transfer out' },
    ]
  } else {
    const rule = TXN_RULES[p.category]
    const counter = p.counterCode || (rule ? (p.direction === 'receipt' ? rule.cr : rule.dr) : '')
    if (!counter) throw new Error(`Unknown transaction category: ${p.category}`)
    if (p.direction === 'receipt') {
      // money comes IN: debit the chosen cash/bank account, credit the origin
      lines = [
        { code: p.accountCode, debit: amt, memo: p.description || p.category },
        {
          code: counter, credit: amt, memo: p.description || p.category,
          animalId: p.animalId ?? null, batchId: p.batchId ?? null,
          supplierId: p.counterpartyType === 'supplier' ? (p.counterpartyId ?? null) : null,
          customerId: p.counterpartyType === 'customer' ? (p.counterpartyId ?? null) : null,
        },
      ]
    } else {
      // money goes OUT: debit the destination, credit the chosen cash/bank account
      lines = [
        {
          code: counter, debit: amt, memo: p.description || p.category,
          animalId: p.animalId ?? null, batchId: p.batchId ?? null,
          supplierId: p.counterpartyType === 'supplier' ? (p.counterpartyId ?? null) : null,
          customerId: p.counterpartyType === 'customer' ? (p.counterpartyId ?? null) : null,
        },
        { code: p.accountCode, credit: amt, memo: p.description || p.category },
      ]
    }
  }

  const entryId = await postEntry(db, lines, {
    date: p.date, description: p.description || p.category, sourceType: 'txn',
    // sourceId patched after insert
  })

  const txnId = await insertTxnRow(db, {
    entryId,
    date: p.date,
    direction: p.direction,
    accountCode: p.accountCode,
    toAccountCode: p.toAccountCode || null,
    amount: amt,
    category: p.category,
    counterCode: p.counterCode || null,
    partyName: p.partyName || null,
    counterpartyType: p.counterpartyType || null,
    counterpartyId: p.counterpartyId ?? null,
    method: p.method || 'cash',
    reference: p.reference || null,
    description: p.description || null,
    documentUrl: p.documentUrl || null,
    animalId: p.animalId ?? null,
    batchId: p.batchId ?? null,
    invoiceType: p.invoiceType || null,
    invoiceId: p.invoiceId ?? null,
  })
  return { txnId, entryId }
}

/**
 * Write the cash-register row for an entry that was posted elsewhere (a feed or
 * medicine purchase, or a sale). This is what makes the voucher the document
 * without double-posting the journal.
 */
export async function insertTxnRow(
  db: DB,
  p: {
    entryId: number | null
    date: string
    direction: 'receipt' | 'payment' | 'transfer'
    accountCode: string
    toAccountCode?: string | null
    amount: number
    category: string
    counterCode?: string | null
    partyName?: string | null
    counterpartyType?: string | null
    counterpartyId?: number | null
    method?: string
    reference?: string | null
    description?: string | null
    documentUrl?: string | null
    animalId?: number | null
    batchId?: number | null
    invoiceType?: string | null
    invoiceId?: number | null
  }
): Promise<number> {
  const txnNo = await nextSeq(db, 'txn', 'TX-', 5)
  const txn = await db.prepare(
    `INSERT INTO transactions (txn_no,entry_id,txn_date,direction,account_code,to_account_code,amount,category,
      counterparty_type,counterparty_id,payment_method,reference_no,description,document_url,animal_id,batch_id,created_by,
      counter_code,invoice_type,invoice_id,party_name)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'system',?,?,?,?)`
  ).bind(
    txnNo, p.entryId, p.date, p.direction, p.accountCode, p.toAccountCode || null, r2(p.amount), p.category,
    p.counterpartyType || null, p.counterpartyId ?? null, p.method || 'cash', p.reference || null,
    p.description || null, p.documentUrl || null, p.animalId ?? null, p.batchId ?? null,
    p.counterCode || null, p.invoiceType || null, p.invoiceId ?? null, p.partyName || null
  ).run()
  return Number(txn.meta.last_row_id)
}

// ------------------------------------------------------------
// COST ALLOCATION (overheads -> animals)
// ------------------------------------------------------------
export async function runAllocation(
  db: DB,
  p: {
    periodStart: string; periodEnd: string; costNature: string; amount: number
    basis: 'count' | 'weight' | 'animal_days' | 'initial_weight' | 'batch' | 'manual'
    batchId?: number | null
    manual?: { animalId: number; amount: number }[]
    notes?: string
  }
): Promise<{ allocId: number; entryId: number; lines: number }> {
  const amt = r2(p.amount)
  if (!(amt > 0)) throw new Error('Allocation amount must be greater than zero')

  const existing = await db.prepare(
    `SELECT id FROM cost_allocations WHERE period_start=? AND period_end=? AND cost_nature=? AND basis=?`
  ).bind(p.periodStart, p.periodEnd, p.costNature, p.basis).first<any>()
  if (existing) throw new Error('An allocation for this period / cost type / basis already exists — duplicate prevented')

  // Never capitalise overhead that was never actually incurred. Cost sitting in
  // 1900 Overhead Control is what may be allocated; allocating more than that
  // would invent cost, overstate animal inventory, and manufacture a fictitious
  // loss on sale or death. A negative balance here means earlier allocations
  // already consumed more than exists — also refused.
  const ohBal = await db.prepare(
    `SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS v FROM journal_lines jl
     JOIN accounts a ON a.id=jl.account_id
     WHERE a.code=? AND jl.entry_id NOT IN (SELECT id FROM journal_entries WHERE status='void')`
  ).bind(A.OVERHEAD).first<any>()
  const available = r2(num(ohBal?.v))
  if (available <= 0) {
    throw new Error(
      `Nothing to allocate: 1900 Overhead Control holds ${available.toFixed(2)}. ` +
      `Record the actual overhead cost (salaries, utilities, rent, maintenance) first.`
    )
  }
  if (amt > available + 0.005) {
    throw new Error(
      `Allocation (${amt.toFixed(2)}) exceeds unallocated overhead (${available.toFixed(2)}) in 1900. ` +
      `Only cost actually incurred can be capitalised into animals.`
    )
  }

  let rows: { animalId: number; basisValue: number; sharePct: number; amount: number }[] = []

  if (p.basis === 'manual' && p.manual?.length) {
    const tot = p.manual.reduce((s, m) => s + m.amount, 0)
    if (Math.abs(tot - amt) > 0.5) throw new Error(`Manual allocation total (${tot}) must equal the amount (${amt})`)
    rows = p.manual.map((m) => ({ animalId: m.animalId, basisValue: m.amount, sharePct: r2((m.amount / amt) * 100), amount: r2(m.amount) }))
  } else {
    let where = `a.status IN ('purchased','transported','received','quarantine','active','treatment','ready','suspended')`
    const binds: any[] = []
    if (p.batchId) { where += ` AND a.batch_id=?`; binds.push(p.batchId) }
    const animals = await db.prepare(
      `SELECT a.id, a.initial_weight,
              COALESCE((SELECT w.weight FROM weight_records w WHERE w.animal_id=a.id ORDER BY w.weigh_date DESC, w.id DESC LIMIT 1), a.initial_weight) AS weight,
              a.arrival_date, a.purchase_date, a.exit_date
       FROM animals a WHERE ${where}`
    ).bind(...binds).all<any>()

    const eligible: EligibleAnimal[] = []
    for (const r of animals.results || []) {
      const start = r.arrival_date || r.purchase_date || p.periodStart
      const end = r.exit_date && r.exit_date < p.periodEnd ? r.exit_date : p.periodEnd
      const days = Math.max(0, daysBetween(start < p.periodStart ? p.periodStart : start, end) + 1)
      if (days <= 0) continue
      eligible.push({ id: r.id, weight: num(r.weight), initial_weight: num(r.initial_weight), days })
    }
    if (!eligible.length) throw new Error('No eligible animals for this period')

    const b = p.basis === 'weight' ? 'weight' : p.basis === 'initial_weight' ? 'initial_weight' : p.basis === 'animal_days' ? 'days' : 'equal'
    rows = allocateBy(eligible, b as any, amt)
  }

  const allocNo = await nextSeq(db, 'alloc', 'AL-', 4)
  const al = await db.prepare(
    `INSERT INTO cost_allocations (alloc_no,period_start,period_end,account_code,cost_nature,amount,basis,animals_count,notes,created_by)
     VALUES (?,?,?,?,?,?,?,?,?,'system')`
  ).bind(allocNo, p.periodStart, p.periodEnd, A.OVERHEAD, p.costNature, amt, p.basis, rows.length, p.notes || null).run()
  const allocId = Number(al.meta.last_row_id)

  await db.batch(rows.map((r) =>
    db.prepare(`INSERT INTO cost_allocation_lines (allocation_id,animal_id,basis_value,share_pct,amount) VALUES (?,?,?,?,?)`)
      .bind(allocId, r.animalId, r.basisValue, r.sharePct, r.amount)
  ))

  const lines: JLine[] = rows.filter((r) => r.amount !== 0).map((r) => ({
    code: A.LIVESTOCK, debit: r.amount, animalId: r.animalId, memo: `Overhead allocation — ${p.costNature}`,
  }))
  lines.push({ code: A.OVERHEAD, credit: amt, memo: `Allocate ${p.costNature} (${p.basis})` })

  const entryId = await postEntry(db, lines, {
    date: p.periodEnd, description: `Overhead allocation — ${p.costNature} (${p.basis})`, sourceType: 'allocation', sourceId: allocId,
  })
  await db.prepare(`UPDATE cost_allocations SET entry_id=? WHERE id=?`).bind(entryId, allocId).run()
  return { allocId, entryId, lines: lines.length }
}

// ------------------------------------------------------------
// DEPRECIATION
// ------------------------------------------------------------
export async function runDepreciation(db: DB, month: string): Promise<{ entryId: number; amount: number }> {
  const exists = await db.prepare(`SELECT id FROM depreciation_runs WHERE period_month=?`).bind(month).first<any>()
  if (exists) throw new Error(`Depreciation already posted for ${month}`)

  const assets = await db.prepare(`SELECT * FROM fixed_assets WHERE status='active'`).all<any>()
  let total = 0
  const stmts: any[] = []
  const detail: { assetId: number; amount: number }[] = []
  for (const a of assets.results || []) {
    const depreciable = r2(num(a.cost) - num(a.salvage_value))
    const monthly = r2(depreciable / (num(a.useful_life_years, 5) * 12))
    const remaining = r2(depreciable - num(a.accumulated_depreciation))
    const amt = Math.min(monthly, Math.max(0, remaining))
    if (amt <= 0) continue
    total = r2(total + amt)
    detail.push({ assetId: a.id, amount: amt })
    stmts.push(db.prepare(`UPDATE fixed_assets SET accumulated_depreciation=accumulated_depreciation+? WHERE id=?`).bind(amt, a.id))
  }
  if (total <= 0) throw new Error('No depreciable assets for this period')
  await db.batch(stmts)

  const entryId = await postEntry(db, [
    { code: A.DEP_EXP, debit: total, memo: `Monthly depreciation ${month}` },
    { code: A.ACC_DEP, credit: total, memo: `Accumulated depreciation ${month}` },
  ], { date: month + '-28', description: `Depreciation ${month}`, sourceType: 'depreciation' })

  const run = await db.prepare(`INSERT INTO depreciation_runs (entry_id,period_month,amount) VALUES (?,?,?)`).bind(entryId, month, total).run()
  const runId = Number(run.meta.last_row_id)

  // Persist per-asset detail so this run can be reversed EXACTLY.
  await db.prepare(`UPDATE journal_entries SET source_id=? WHERE id=?`).bind(runId, entryId).run()
  await db.batch(detail.map((d) =>
    db.prepare(`INSERT INTO depreciation_lines (run_id,asset_id,amount) VALUES (?,?,?)`).bind(runId, d.assetId, d.amount)
  ))

  return { entryId, amount: total }
}
