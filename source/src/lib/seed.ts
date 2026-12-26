// ============================================================
// DEMO SEED — realistic Egyptian fattening operation.
// Every money movement goes through the real service layer, so the
// resulting ledger is genuinely balanced (this doubles as a live test).
// ============================================================
import { A } from './coa'
import { postEntry } from './posting'
import {
  createAnimal, capitaliseAnimals, receiveFeed, receiveMedicine, recordFeedConsumption,
  recordTreatment, recordCashTxn, runAllocation, runDepreciation, recordSale, recordMortality,
} from './services'
import { addDays, today, r2, monthKey, num } from './util'

const iso = (d: Date) => d.toISOString().slice(0, 10)
const shift = (days: number) => addDays(today(), days)

async function chunked(db: D1Database, stmts: any[], size = 40) {
  for (let i = 0; i < stmts.length; i += size) {
    await db.batch(stmts.slice(i, i + size))
  }
}

export async function seedDemoData(db: D1Database): Promise<void> {
  const base = today()

  // Reserve the PI-0001..PI-0099 range for the hand-written invoices below, so
  // auto-generated purchase invoices (via nextSeq) start safely at PI-0100.
  await db.prepare(`INSERT INTO sequences (name,value) VALUES ('pinv',99)
    ON CONFLICT(name) DO UPDATE SET value=MAX(value,99)`).run()

  // ---------------- master data ----------------
  await db.batch([
    db.prepare(`INSERT INTO barns (code,name,capacity,notes) VALUES ('B1','Barn 1 — Fattening',120,'Main fattening barn, north side')`),
    db.prepare(`INSERT INTO barns (code,name,capacity,notes) VALUES ('B2','Barn 2 — Quarantine',40,'Receiving & quarantine pens')`),
    db.prepare(`INSERT INTO barns (code,name,capacity,notes) VALUES ('B3','Barn 3 — Finishing',80,'Final finishing before sale')`),
  ])

  await db.batch([
    db.prepare(`INSERT INTO suppliers (code,name,type,phone,opening_balance) VALUES ('SUP-01','Al-Nile Livestock Traders','animals','0100 111 2233',0)`),
    db.prepare(`INSERT INTO suppliers (code,name,type,phone,opening_balance) VALUES ('SUP-02','Delta Feed Company','feed','0100 444 5566',0)`),
    db.prepare(`INSERT INTO suppliers (code,name,type,phone,opening_balance) VALUES ('SUP-03','Vet Care Supplies','medicine','0100 777 8899',0)`),
    db.prepare(`INSERT INTO customers (code,name,type,phone,opening_balance) VALUES ('CUS-01','Cairo Meat Wholesale','butcher','0111 222 3344',0)`),
    db.prepare(`INSERT INTO customers (code,name,type,phone,opening_balance) VALUES ('CUS-02','Giza Cattle Market Trader','trader','0111 555 6677',0)`),
    db.prepare(`INSERT INTO customers (code,name,type,phone,opening_balance) VALUES ('CUS-03','El-Mansoura Butchery','butcher','0111 888 9900',0)`),
  ])

  await db.batch([
    db.prepare(`INSERT INTO feed_items (code,name,name_ar,category,unit,min_stock,avg_cost) VALUES ('F-CONC','Concentrate Ration 16%','عليقة مركزة','concentrate','kg',2000,0)`),
    db.prepare(`INSERT INTO feed_items (code,name,name_ar,category,unit,min_stock,avg_cost) VALUES ('F-SIL','Corn Silage','سيلاج ذرة','silage','kg',5000,0)`),
    db.prepare(`INSERT INTO feed_items (code,name,name_ar,category,unit,min_stock,avg_cost) VALUES ('F-HAY','Berseem Hay','برسيم جاف','hay','kg',800,0)`),
    db.prepare(`INSERT INTO feed_items (code,name,name_ar,category,unit,min_stock,avg_cost) VALUES ('F-STRAW','Rice Straw','قش أرز','rice_straw','kg',1000,0)`),
    db.prepare(`INSERT INTO feed_items (code,name,name_ar,category,unit,min_stock,avg_cost) VALUES ('F-BRAN','Wheat Bran','ردة','bran','kg',500,0)`),
  ])

  await db.batch([
    db.prepare(`INSERT INTO medicines (code,name,unit,min_stock,avg_cost) VALUES ('M-FMD','FMD Vaccine (Bivalent)','dose',50,0)`),
    db.prepare(`INSERT INTO medicines (code,name,unit,min_stock,avg_cost) VALUES ('M-CLOST','Clostridial Vaccine','dose',50,0)`),
    db.prepare(`INSERT INTO medicines (code,name,unit,min_stock,avg_cost) VALUES ('M-OXY','Oxytetracycline 20%','vial',20,0)`),
    db.prepare(`INSERT INTO medicines (code,name,unit,min_stock,avg_cost) VALUES ('M-IVR','Ivermectin Injection','vial',20,0)`),
    db.prepare(`INSERT INTO medicines (code,name,unit,min_stock,avg_cost) VALUES ('M-ANTI','Anti-inflammatory (Flunixin)','vial',15,0)`),
  ])

  const batchA = await db.prepare(`INSERT INTO batches (code,name,start_date,barn_id,supplier_id,target_weight,status)
    VALUES ('BTH-A','Batch A — Spring Intake',?,1,1,470,'open')`).bind(shift(-120)).run()
  const batchB = await db.prepare(`INSERT INTO batches (code,name,start_date,barn_id,supplier_id,target_weight,status)
    VALUES ('BTH-B','Batch B — Summer Intake',?,3,1,460,'open')`).bind(shift(-60)).run()
  const idA = Number(batchA.meta.last_row_id)
  const idB = Number(batchB.meta.last_row_id)

  // ---------------- capital ----------------
  await recordCashTxn(db, {
    date: shift(-125), direction: 'receipt', accountCode: A.BANK,
    amount: 2_200_000, category: 'capital_injection',
    counterpartyType: 'owner', description: 'Owner capital — operating float for fattening cycle',
  })

  // ---------------- animals ----------------
  const breeds = ['Baladi', 'Friesian Cross', 'Charolais Cross', 'Simmental Cross', 'Buffalo Cross']
  const mkAnimals = async (
    count: number, startIdx: number, purchaseDay: number, batchId: number, barnId: number, baseW: number, growthDays: number
  ): Promise<number[]> => {
    const ids: number[] = []
    for (let i = 0; i < count; i++) {
      const iw = r2(baseW + ((i * 7) % 23) - 11)
      const priceKg = 212 + ((i % 5) * 3)
      const id = await createAnimal(db, {
        ear_tag: `EG-${String(startIdx + i).padStart(5, '0')}`,
        barcode: `62810${String(startIdx + i).padStart(6, '0')}`,
        breed: breeds[i % breeds.length],
        sex: 'male',
        supplier_id: 1,
        purchase_date: shift(purchaseDay),
        arrival_date: shift(purchaseDay + 1),
        batch_id: batchId,
        barn_id: barnId,
        pen: `P-${(i % 4) + 1}`,
        initial_weight: iw,
        purchase_price_per_kg: priceKg,
        transport_cost: 850 + (i % 3) * 120,
        other_acq_cost: 300,
        health_status: 'good',
        initial_condition: 'Alert, good body condition on arrival',
        target_weight: batchId === idA ? 470 : 460,
      })
      ids.push(id)

      // advance the lifecycle: received -> active fattening
      await db.prepare(`UPDATE animals SET status='active' WHERE id=?`).bind(id).run()
      await db.prepare(`INSERT INTO animal_events (animal_id,event_date,event_type,from_status,to_status,notes) VALUES (?,?,'status_change','received','active','Passed receiving inspection — moved to fattening')`)
        .bind(id, shift(purchaseDay + 2)).run()

      // periodic weigh-ins
      const steps = Math.floor(growthDays / 30)
      let w = iw
      const dailyGain = 1.15 + ((i % 6) * 0.06)
      for (let s = 1; s <= steps; s++) {
        w = r2(w + dailyGain * 30)
        const d = shift(purchaseDay + s * 30)
        if (d <= base) {
          await db.prepare(`INSERT INTO weight_records (animal_id,weigh_date,weight,method,notes) VALUES (?,?,?,'scale','Routine monthly weighing')`)
            .bind(id, d, w).run()
        }
      }
    }
    return ids
  }

  const animalsA = await mkAnimals(14, 1, -120, idA, 1, 218, 120)
  const animalsB = await mkAnimals(10, 15, -60, idB, 3, 205, 60)

  // purchase capitalisation (one entry per batch)
  const costA = await sumPurchase(db, animalsA)
  await capitaliseAnimals(db, animalsA, {
    date: shift(-120), totalAmount: costA, paid: r2(costA * 0.7), cashCode: A.BANK,
    supplierId: 1, batchId: idA, description: 'Purchase — Batch A (14 head)', sourceType: 'purchase',
  })
  const costB = await sumPurchase(db, animalsB)
  await capitaliseAnimals(db, animalsB, {
    date: shift(-60), totalAmount: costB, paid: r2(costB * 0.6), cashCode: A.BANK,
    supplierId: 1, batchId: idB, description: 'Purchase — Batch B (10 head)', sourceType: 'purchase',
  })

  // purchase invoices (documentation layer)
  await db.batch([
    db.prepare(`INSERT INTO purchase_invoices (invoice_no,invoice_date,supplier_id,category,subtotal,transport,commission,total,paid_amount,payment_type,status,notes)
      VALUES ('PI-0001',?,1,'animals',?,?,?,?,?,'credit','posted','Batch A purchase')`)
      .bind(shift(-120), r2(costA - animalsA.length * 910), animalsA.length * 910, 5000, costA, r2(costA * 0.7)),
    db.prepare(`INSERT INTO purchase_invoices (invoice_no,invoice_date,supplier_id,category,subtotal,transport,commission,total,paid_amount,payment_type,status,notes)
      VALUES ('PI-0002',?,1,'animals',?,?,?,?,?,'credit','posted','Batch B purchase')`)
      .bind(shift(-60), r2(costB - animalsB.length * 910), animalsB.length * 910, 3500, costB, r2(costB * 0.6)),
  ])

  // ---------------- feed purchases ----------------
  await receiveFeed(db, { feedItemId: 1, date: shift(-122), qty: 20000, unitCost: 15.4, paid: 300000, cashCode: A.BANK, supplierId: 2 })
  await receiveFeed(db, { feedItemId: 2, date: shift(-118), qty: 12000, unitCost: 2.85, paid: 34200, cashCode: A.BANK, supplierId: 2 })
  await receiveFeed(db, { feedItemId: 3, date: shift(-115), qty: 2500, unitCost: 7.2, paid: 18000, cashCode: A.BANK, supplierId: 2 })
  // outstanding feed payable (tests AP)
  await receiveFeed(db, { feedItemId: 4, date: shift(-30), qty: 1800, unitCost: 3.4, paid: 0, supplierId: 2 })

  // NOTE: feed & medicine purchase invoices are created automatically by
  // receiveFeed() / receiveMedicine(), so they must NOT be hand-written here —
  // doing so would double-count the payable in the subsidiary ledger.

  // ---------------- medicines in ----------------
  await receiveMedicine(db, { medicineId: 1, date: shift(-119), qty: 120, unitCost: 22, paid: 2640, cashCode: A.BANK })
  await receiveMedicine(db, { medicineId: 2, date: shift(-119), qty: 120, unitCost: 18, paid: 2160, cashCode: A.BANK })
  await receiveMedicine(db, { medicineId: 3, date: shift(-119), qty: 40, unitCost: 55, paid: 2200, cashCode: A.BANK })
  await receiveMedicine(db, { medicineId: 4, date: shift(-119), qty: 20, unitCost: 48, paid: 960, cashCode: A.BANK })
  await receiveMedicine(db, { medicineId: 5, date: shift(-119), qty: 15, unitCost: 30, paid: 450, cashCode: A.BANK })

  // ---------------- feed consumption (weekly, by batch, by weight) ----------------
  const feedPlan: { item: number; perHeadDay: number }[] = [
    { item: 1, perHeadDay: 5.4 },
    { item: 2, perHeadDay: 3.0 },
    { item: 3, perHeadDay: 0.6 },
  ]
  const runs: { batchId: number; head: number; fromDay: number; toDay: number }[] = [
    { batchId: idA, head: 14, fromDay: -118, toDay: 0 },
    { batchId: idB, head: 10, fromDay: -58, toDay: 0 },
  ]
  for (const run of runs) {
    for (let d = run.fromDay; d <= run.toDay - 6; d += 7) {
      const date = shift(d)
      for (const fp of feedPlan) {
        const qty = r2(run.head * fp.perHeadDay * 7)
        try {
          await recordFeedConsumption(db, {
            date, feedItemId: fp.item, targetType: 'batch', targetId: run.batchId,
            qty, basis: 'weight', notes: 'Weekly batch ration',
          })
        } catch { /* stock guard — skip rather than break seed */ }
      }
    }
  }

  // ---------------- vaccinations ----------------
  const vaccPlan = [
    { name: 'FMD Vaccine (Bivalent)', day: -117, done: true, cost: 45, next: 180 },
    { name: 'Clostridial Vaccine', day: -110, done: true, cost: 32, next: 365 },
    { name: 'FMD Vaccine (Bivalent)', day: -56, done: true, cost: 45, next: 180 },
    { name: 'Clostridial Vaccine', day: -50, done: true, cost: 32, next: 365 },
  ]
  for (const v of vaccPlan) {
    const animals = v.day < -80 ? animalsA : animalsB
    for (const aid of animals) {
      await db.prepare(
        `INSERT INTO vaccinations (animal_id,vaccine_name,scheduled_date,done_date,dose,route,vet_name,lot_number,cost,next_due_date,status)
         VALUES (?,?,?,?,?,'IM','Dr. Hany Farouk',?,?,?,'completed')`
      ).bind(
        aid, v.name, shift(v.day), shift(v.day + 1), '2 ml', `LOT-${Math.abs(v.day)}`,
        v.cost, shift(v.day + 1 + v.next)
      ).run()
      await postEntry(db, [
        { code: A.LIVESTOCK, debit: v.cost, animalId: aid, memo: `Vaccination: ${v.name}` },
        { code: A.MED_INV, credit: v.cost, memo: 'Vaccine issued from store' },
      ], { date: shift(v.day + 1), description: `Vaccination — ${v.name}`, sourceType: 'vet' })
    }
  }
  // upcoming / due vaccinations (dashboard alerts)
  for (const aid of animalsB.slice(0, 6)) {
    await db.prepare(
      `INSERT INTO vaccinations (animal_id,vaccine_name,scheduled_date,status,notes) VALUES (?,?,?,'scheduled','Booster due — confirm with vet')`
    ).bind(aid, 'FMD Vaccine (Bivalent)', shift(4)).run()
  }
  for (const aid of animalsA.slice(0, 3)) {
    await db.prepare(
      `INSERT INTO vaccinations (animal_id,vaccine_name,scheduled_date,status,notes) VALUES (?,?,?,'overdue','Overdue booster')`
    ).bind(aid, 'Clostridial Vaccine', shift(-8)).run()
  }

  // ---------------- treatments ----------------
  const sick1 = animalsA[3]
  await recordTreatment(db, {
    animalId: sick1, startDate: shift(-45), complaint: 'Fever, reduced appetite, nasal discharge',
    diagnosis: 'Bovine respiratory disease (shipping fever)', medicineId: 3, medicineName: 'Oxytetracycline 20%',
    qty: 4, unit: 'vial', dosage: '20 mg/kg IM for 4 days', vetName: 'Dr. Hany Farouk',
    instructions: 'Complete the 4-day course; re-check in 5 days', cost: 440, followUp: shift(-38),
    notes: 'Recovered fully',
  })
  await db.prepare(`UPDATE treatments SET outcome='recovered', status='closed', end_date=? WHERE animal_id=?`).bind(shift(-41), sick1).run()
  await db.prepare(`UPDATE animals SET health_status='good', status='active' WHERE id=?`).bind(sick1).run()

  const sick2 = animalsB[2]
  await recordTreatment(db, {
    animalId: sick2, startDate: shift(-12), complaint: 'Diarrhoea, dehydration',
    diagnosis: 'Undetermined enteritis — faecal sample sent', medicineId: 5, medicineName: 'Anti-inflammatory (Flunixin)',
    qty: 2, unit: 'vial', dosage: '2.2 mg/kg IV once daily', vetName: 'Dr. Hany Farouk',
    instructions: 'Supportive fluids; withhold concentrates 24h', cost: 260, followUp: shift(-5),
    notes: 'Under observation',
  })

  // ---------------- overheads ----------------
  const overheads: { day: number; cat: string; amt: number; desc: string }[] = []
  for (const mth of [3, 2, 1]) {
    overheads.push(
      { day: -30 * mth, cat: 'salaries', amt: 45000, desc: 'Farm labour & herder wages' },
      { day: -30 * mth + 1, cat: 'utilities', amt: 12000, desc: 'Electricity & water' },
      { day: -30 * mth + 2, cat: 'rent', amt: 15000, desc: 'Land & barn lease' },
      { day: -30 * mth + 3, cat: 'maintenance', amt: 4200, desc: 'Feed trough & fencing repairs' },
    )
  }
  for (const o of overheads) {
    if (o.day > -1) continue
    await recordCashTxn(db, {
      date: shift(o.day), direction: 'payment', accountCode: A.BANK, amount: o.amt,
      category: o.cat, counterpartyType: 'other', description: o.desc,
    })
  }

  // ---------------- overhead allocation ----------------
  const allocMonths = [-3, -2, -1].map((k) => {
    const d = new Date()
    d.setUTCMonth(d.getUTCMonth() + k)
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
  })
  for (const ym of allocMonths) {
    const [y, mo] = ym.split('-').map(Number)
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
    const ps = `${ym}-01`, pe = `${ym}-${String(last).padStart(2, '0')}`
    try {
      await runAllocation(db, {
        periodStart: ps, periodEnd: pe, costNature: 'labor', amount: 45000, basis: 'animal_days' as any,
        notes: 'Monthly labour allocation by animal-days',
      })
      await runAllocation(db, {
        periodStart: ps, periodEnd: pe, costNature: 'utilities', amount: 12000, basis: 'animal_days' as any,
      })
      await runAllocation(db, {
        periodStart: ps, periodEnd: pe, costNature: 'rent', amount: 15000, basis: 'animal_days' as any,
      })
      await runAllocation(db, {
        periodStart: ps, periodEnd: pe, costNature: 'maintenance', amount: 4200, basis: 'animal_days' as any,
      })
    } catch { /* period may predate the herd — skip */ }
  }

  // ---------------- fixed assets + depreciation ----------------
  await db.batch([
    db.prepare(`INSERT INTO fixed_assets (code,name,category,purchase_date,cost,salvage_value,useful_life_years) VALUES ('FA-001','Feed Mixer Wagon','equipment',?,285000,25000,10)`).bind(shift(-200)),
    db.prepare(`INSERT INTO fixed_assets (code,name,category,purchase_date,cost,salvage_value,useful_life_years) VALUES ('FA-002','Water Troughs & Piping','equipment',?,64000,4000,8)`).bind(shift(-190)),
    db.prepare(`INSERT INTO fixed_assets (code,name,category,purchase_date,cost,salvage_value,useful_life_years) VALUES ('FA-003','Barn Roof & Shading','buildings',?,180000,0,15)`).bind(shift(-180)),
  ])
  await recordCashTxn(db, {
    date: shift(-200), direction: 'payment', accountCode: A.BANK, amount: 285000,
    category: 'equipment_purchase', description: 'Feed mixer wagon (capital)',
  })
  for (const mk of [-3, -2, -1]) {
    const d = new Date()
    d.setUTCMonth(d.getUTCMonth() + mk)
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
    try { await runDepreciation(db, ym) } catch { /* already run */ }
  }

  // ---------------- mortality ----------------
  const dead = animalsB[8]
  await recordMortality(db, {
    animalId: dead, deathDate: shift(-20), cause: 'Acute bloat — suspected frothy bloat',
    vetName: 'Dr. Hany Farouk', disposal: 'Buried on-site per protocol', salvageValue: 0,
    notes: 'Sudden onset, no prior symptoms recorded',
  })

  // ---------------- sales ----------------
  const sellA = animalsA.slice(0, 5)
  await recordSale(db, {
    date: shift(-18), customerId: 1, animalIds: sellA, pricePerKg: 246,
    commission: r2(5 * 320), transport: 4800, discount: 0,
    received: 0, cashCode: A.BANK,
  })
  const sellA2 = animalsA.slice(5, 7)
  await recordSale(db, {
    date: shift(-6), customerId: 2, animalIds: sellA2, pricePerKg: 251,
    commission: r2(2 * 300), transport: 1900, received: 0, cashCode: A.BANK,
  })

  // collections from customers (creates AR movement)
  await recordCashTxn(db, {
    date: shift(-10), direction: 'receipt', accountCode: A.BANK, amount: 400000,
    category: 'customer_collection', counterpartyType: 'customer', counterpartyId: 1,
    description: 'Collection — Cairo Meat Wholesale', reference: 'TRF-88120',
  })
  await recordCashTxn(db, {
    date: shift(-3), direction: 'receipt', accountCode: A.CASH, amount: 60000,
    category: 'customer_collection', counterpartyType: 'customer', counterpartyId: 2,
    description: 'Cash collection — Giza trader',
  })
  // part-payment to animal supplier (deliberately LESS than owed, so a
  // healthy payable remains — overpaying would create a debit balance)
  await recordCashTxn(db, {
    date: shift(-25), direction: 'payment', accountCode: A.BANK, amount: 300000,
    category: 'supplier_payment', counterpartyType: 'supplier', counterpartyId: 1,
    description: 'Part payment — Al-Nile Livestock Traders',
  })

  // update purchase invoice paid amounts to reflect the payment
  await db.prepare(`UPDATE purchase_invoices SET paid_amount = paid_amount + 300000 WHERE invoice_no='PI-0002'`).run()

  // Allocate the collections above against the open sales invoices (FIFO) so the
  // invoice subsidiary ledger agrees exactly with the GL receivable balance.
  await allocateCollectionsToInvoices(db)

  // bank -> petty cash transfer (must NOT hit P&L)
  await recordCashTxn(db, {
    date: shift(-8), direction: 'transfer', accountCode: A.BANK, toAccountCode: A.CASH,
    amount: 25000, category: 'transfer', description: 'Transfer to petty cash float',
  })

  // owner drawing (must NOT hit P&L)
  await recordCashTxn(db, {
    date: shift(-14), direction: 'payment', accountCode: A.CASH, amount: 40000,
    category: 'owner_withdrawal', counterpartyType: 'owner', description: 'Owner drawings',
  })
}

async function sumPurchase(db: D1Database, ids: number[]): Promise<number> {
  if (!ids.length) return 0
  const r = await db.prepare(
    `SELECT COALESCE(SUM(purchase_cost + transport_cost + other_acq_cost),0) AS t FROM animals WHERE id IN (${ids.map(() => '?').join(',')})`
  ).bind(...ids).first<any>()
  return r2(num(r?.t))
}

/**
 * Settle open sale invoices FIFO against total cash collected, so that
 * SUM(invoice.net_revenue - invoice.received_amount) equals the GL receivable (1100).
 * Without this, the aging report and the general ledger silently disagree.
 */
async function allocateCollectionsToInvoices(db: D1Database): Promise<void> {
  const cashIn = await db.prepare(
    `SELECT COALESCE(SUM(jl.debit-jl.credit),0) AS net FROM journal_lines jl
     JOIN accounts a ON a.id=jl.account_id JOIN journal_entries je ON je.id=jl.entry_id
     LEFT JOIN transactions t ON t.entry_id=je.id
     WHERE a.code='1100' AND je.status!='void'`
  ).first<any>()

  const invoices = await db.prepare(
    `SELECT id, net_revenue FROM sale_invoices WHERE status='posted' ORDER BY invoice_date, id`
  ).all<any>()

  // receivable arises from invoices; collections reduce it.
  const collected = r2(num(invoices.results?.reduce?.((s: number, i: any) => s + num(i.net_revenue), 0)) - num(cashIn?.net))
  let remaining = r2(collected)
  const stmts: any[] = []
  for (const inv of invoices.results || []) {
    if (remaining <= 0) break
    const apply = r2(Math.min(remaining, num(inv.net_revenue)))
    remaining = r2(remaining - apply)
    stmts.push(db.prepare(`UPDATE sale_invoices SET received_amount = ? WHERE id=?`).bind(apply, inv.id))
  }
  if (stmts.length) await db.batch(stmts)
}
