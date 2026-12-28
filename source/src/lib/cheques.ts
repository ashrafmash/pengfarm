// ============================================================
// CHEQUES — post-dated cheques in and out
//
// Why this is not "just another cash voucher": in Egypt a fattening farm buys
// animals and feed on post-dated cheques, and sells on them too. A cheque is a
// promise, not money. Booking it as cash the day it is written overstates the
// bank balance for weeks and makes the cash-basis figures the owner runs the
// farm on wrong.
//
// So a cheque sits in its own account until it actually clears:
//   incoming  → 1030 Cheques under collection   (an asset, not cash)
//   outgoing  → 2010 Post-dated cheques issued   (a liability, not cash)
// Collection/clearance moves it into or out of the bank account; a bounce puts
// it back where it came from. Every state that moves money posts exactly one
// balanced entry, and the cheque carries the entry id of the last one.
// 'deposited' (incoming) and 'delivered' (outgoing) are notes that the paper
// has moved, not money, so they post nothing — and the screen says so.
// ============================================================
import { A } from './coa'
import { postEntry, type JLine } from './posting'
import { r2, num, nextSeq, today, daysBetween } from './util'
import { insertTxnRow, type DB } from './services'

export type ChequeDir = 'incoming' | 'outgoing'
export type ChequeStatus =
  | 'received' | 'deposited' | 'collected' | 'bounced' | 'cancelled'
  | 'issued' | 'delivered' | 'cleared'

export const OPEN_STATUSES: Record<ChequeDir, ChequeStatus[]> = {
  incoming: ['received', 'deposited'],
  outgoing: ['issued', 'delivered'],
}

/** The statuses a cheque may move to from where it is now. */
export function nextStatuses(dir: ChequeDir, from: ChequeStatus): ChequeStatus[] {
  if (dir === 'incoming') {
    if (from === 'received') return ['deposited', 'collected', 'bounced', 'cancelled']
    if (from === 'deposited') return ['collected', 'bounced', 'cancelled']
    if (from === 'collected') return ['bounced']
    return []
  }
  if (from === 'issued') return ['delivered', 'cleared', 'bounced', 'cancelled']
  if (from === 'delivered') return ['cleared', 'bounced', 'cancelled']
  if (from === 'cleared') return ['bounced']
  return []
}

export const STATUS_LABEL: Record<string, string> = {
  received: 'Received',
  deposited: 'Deposited',
  collected: 'Collected',
  issued: 'Issued',
  delivered: 'Delivered',
  cleared: 'Cleared',
  bounced: 'Bounced',
  cancelled: 'Cancelled',
}

export const STATUS_LABEL_AR: Record<string, string> = {
  received: 'مستلم',
  deposited: 'مودع',
  collected: 'محصّل',
  issued: 'صادر',
  delivered: 'مسلّم',
  cleared: 'اتخصم',
  bounced: 'مرتجع',
  cancelled: 'ملغي',
}

export function statusTone(s: string): string {
  if (s === 'collected' || s === 'cleared') return 'ok'
  if (s === 'bounced') return 'bad'
  if (s === 'cancelled') return 'muted'
  if (s === 'received' || s === 'issued') return 'warn'
  return 'info'
}

/** One line of Arabic/English the state change means, for the timeline. */
export function statusMeaning(dir: ChequeDir, to: ChequeStatus): string {
  const incoming = dir === 'incoming'
  switch (to) {
    case 'received': return 'Cheque received — held until its date, no cash yet'
    case 'deposited': return 'Given to the bank — still not collected'
    case 'collected': return 'Money reached the bank account'
    case 'issued': return 'Cheque written and handed over — no cash out yet'
    case 'delivered': return 'Delivered to the supplier — still not cleared'
    case 'cleared': return 'The bank paid it — money left the account'
    case 'bounced': return 'Returned unpaid — the debt goes back'
    case 'cancelled': return 'Cancelled — the promise is withdrawn'
    default: return incoming ? '' : ''
  }
}

/**
 * The journal lines a transition produces, or null when no money moves.
 * `from` is null on the very first state (creation).
 */
export function linesFor(
  dir: ChequeDir,
  from: ChequeStatus | null,
  to: ChequeStatus,
  ch: { amount: number; accountCode: string; counterCode: string; partyType?: string | null; partyId?: number | null }
): JLine[] | null {
  const amt = r2(num(ch.amount))
  const bank = ch.accountCode || A.BANK
  const counter = ch.counterCode
  const party = {
    supplierId: ch.partyType === 'supplier' ? (ch.partyId ?? null) : null,
    customerId: ch.partyType === 'customer' ? (ch.partyId ?? null) : null,
  }
  const memo = (t: string) => t

  if (dir === 'incoming') {
    if (to === 'received') return [{ code: A.CHEQUES_IN, debit: amt, ...party, memo: memo('Cheque received') }, { code: counter, credit: amt, ...party }]
    if (to === 'collected') return [{ code: bank, debit: amt, memo: memo('Cheque collected') }, { code: A.CHEQUES_IN, credit: amt, ...party }]
    if (to === 'bounced') {
      if (from === 'collected') return [{ code: counter, debit: amt, ...party, memo: memo('Cheque returned unpaid') }, { code: bank, credit: amt }]
      return [{ code: counter, debit: amt, ...party, memo: memo('Cheque returned unpaid') }, { code: A.CHEQUES_IN, credit: amt, ...party }]
    }
    if (to === 'cancelled') return [{ code: counter, debit: amt, ...party, memo: memo('Cheque cancelled') }, { code: A.CHEQUES_IN, credit: amt, ...party }]
    return null
  }

  if (to === 'issued') return [{ code: counter, debit: amt, ...party, memo: memo('Cheque issued') }, { code: A.CHEQUES_OUT, credit: amt, ...party }]
  if (to === 'cleared') return [{ code: A.CHEQUES_OUT, debit: amt, ...party, memo: memo('Cheque cleared') }, { code: bank, credit: amt }]
  if (to === 'bounced') {
    if (from === 'cleared') return [{ code: bank, debit: amt, memo: memo('Cheque returned unpaid') }, { code: counter, credit: amt, ...party }]
    return [{ code: A.CHEQUES_OUT, debit: amt, ...party, memo: memo('Cheque returned unpaid') }, { code: counter, credit: amt, ...party }]
  }
  if (to === 'cancelled') return [{ code: A.CHEQUES_OUT, debit: amt, ...party, memo: memo('Cheque cancelled') }, { code: counter, credit: amt, ...party }]
  return null
}

export interface NewCheque {
  direction: ChequeDir
  partyType?: string | null
  partyId?: number | null
  partyName: string
  bankName?: string
  instrumentNo?: string
  amount: number
  dueDate: string
  accountCode?: string
  counterCode: string
  notes?: string
  user?: string
}

/** Register a cheque. The first state is 'received' (in) or 'issued' (out). */
export async function createCheque(db: DB, p: NewCheque): Promise<{ id: number; chequeNo: string; entryId: number }> {
  const amt = r2(num(p.amount))
  if (!(amt > 0)) throw new Error('Cheque amount must be greater than zero')
  if (!p.dueDate) throw new Error('Enter the cheque date')
  if (!p.counterCode) throw new Error('Choose what the cheque settles')
  if (!p.partyName) throw new Error('Enter the name on the cheque')
  if (p.counterCode === A.CHEQUES_IN || p.counterCode === A.CHEQUES_OUT) {
    throw new Error('The against-account cannot be a cheque clearing account')
  }

  const chequeNo = await nextSeq(db, 'cheque', 'CHQ-', 4)
  const status: ChequeStatus = p.direction === 'incoming' ? 'received' : 'issued'
  const ins = await db
    .prepare(
      `INSERT INTO cheques (cheque_no,direction,party_type,party_id,party_name,bank_name,instrument_no,amount,due_date,
        account_code,counter_code,status,notes,created_by,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))`
    )
    .bind(
      chequeNo, p.direction, p.partyType || 'other', p.partyId ?? null, p.partyName,
      p.bankName || null, p.instrumentNo || null, amt, p.dueDate,
      p.accountCode || A.BANK, p.counterCode, status, p.notes || null, p.user || 'system'
    )
    .run()
  const id = Number(ins.meta.last_row_id)

  const lines = linesFor(p.direction, null, status, {
    amount: amt, accountCode: p.accountCode || A.BANK, counterCode: p.counterCode,
    partyType: p.partyType, partyId: p.partyId,
  })
  let entryId = 0
  if (lines) {
    entryId = await postEntry(db, lines, {
      date: p.dueDate,
      description: `Cheque ${chequeNo} ${p.direction === 'incoming' ? 'received from' : 'issued to'} ${p.partyName}`,
      sourceType: 'cheque',
      sourceId: id,
      createdBy: p.user || 'system',
    })
    await db.prepare(`UPDATE cheques SET entry_id=? WHERE id=?`).bind(entryId, id).run()
  }
  await db.prepare(
    `INSERT INTO cheque_events (cheque_id,from_status,to_status,entry_id,user_name) VALUES (?,?,?,?,?)`
  ).bind(id, null, status, entryId || null, p.user || 'system').run()

  return { id, chequeNo, entryId }
}

/**
 * Move a cheque to a new state and post what that state means.
 * Refuses an impossible transition rather than silently correcting it.
 */
export async function changeCheque(
  db: DB,
  p: { id: number; to: ChequeStatus; date?: string; reason?: string; user?: string }
): Promise<{ entryId: number; posted: boolean }> {
  const ch = await db.prepare(`SELECT * FROM cheques WHERE id=?`).bind(p.id).first<any>()
  if (!ch) throw new Error('Cheque not found')
  const dir = ch.direction as ChequeDir
  const from = ch.status as ChequeStatus
  const allowed = nextStatuses(dir, from)
  if (!allowed.includes(p.to)) {
    throw new Error(
      allowed.length
        ? `A cheque that is "${STATUS_LABEL[from]}" can only become: ${allowed.map((s) => STATUS_LABEL[s]).join(', ')}`
        : `This cheque is ${STATUS_LABEL[from]} and cannot change any further`
    )
  }
  const date = p.date || today()
  const lines = linesFor(dir, from, p.to, {
    amount: num(ch.amount), accountCode: ch.account_code, counterCode: ch.counter_code,
    partyType: ch.party_type, partyId: ch.party_id,
  })

  let entryId = 0
  if (lines) {
    entryId = await postEntry(db, lines, {
      date,
      description: `Cheque ${ch.cheque_no} — ${STATUS_LABEL[p.to].toLowerCase()} (${ch.party_name})`,
      sourceType: 'cheque',
      sourceId: p.id,
      createdBy: p.user || 'system',
    })
    await db
      .prepare(`UPDATE cheques SET status=?, entry_id=?, updated_at=datetime('now') WHERE id=?`)
      .bind(p.to, entryId, p.id)
      .run()
    // A cheque that clears is a real cash movement: it belongs in the cash
    // register next to the vouchers, or the bank reconciliation will not tie.
    if (p.to === 'collected' || p.to === 'cleared') {
      await insertTxnRow(db, {
        entryId,
        date,
        direction: p.to === 'collected' ? 'receipt' : 'payment',
        accountCode: ch.account_code,
        amount: r2(num(ch.amount)),
        category: p.to === 'collected' ? 'cheque_collected' : 'cheque_cleared',
        counterCode: p.to === 'collected' ? A.CHEQUES_IN : A.CHEQUES_OUT,
        partyName: ch.party_name,
        counterpartyType: ch.party_type || 'other',
        counterpartyId: ch.party_id ?? null,
        method: 'cheque',
        reference: ch.instrument_no || ch.cheque_no,
        description: `Cheque ${ch.cheque_no} ${p.to === 'collected' ? 'collected' : 'cleared'} — ${ch.party_name}`,
        invoiceType: 'cheque',
        invoiceId: p.id,
      })
    }
    // A cheque that was collected and then bounced takes that register row back out.
    if (p.to === 'bounced' && from === 'collected') {
      await db.prepare(`UPDATE transactions SET approval_status='reversed' WHERE entry_id=?`).bind(ch.entry_id).run()
    }
  } else {
    await db.prepare(`UPDATE cheques SET status=?, updated_at=datetime('now') WHERE id=?`).bind(p.to, p.id).run()
  }

  await db
    .prepare(`INSERT INTO cheque_events (cheque_id,from_status,to_status,entry_id,reason,user_name) VALUES (?,?,?,?,?,?)`)
    .bind(p.id, from, p.to, entryId || null, p.reason || null, p.user || 'system')
    .run()

  return { entryId, posted: !!lines }
}

/** Cheques still waiting on the bank, nearest date first. */
export async function openCheques(db: DB, opts: { withinDays?: number; direction?: ChequeDir } = {}): Promise<any[]> {
  const within = opts.withinDays
  const rows = await db
    .prepare(
      `SELECT * FROM cheques
       WHERE status IN ('received','deposited','issued','delivered')
       ${opts.direction ? 'AND direction=?' : ''}
       ORDER BY due_date, id`
    )
    .bind(...(opts.direction ? [opts.direction] : []))
    .all<any>()
  const list = (rows.results || []) as any[]
  if (within === undefined) return list
  const limit = today()
  const cut = new Date(Date.parse(limit + 'T00:00:00Z') + within * 86400000).toISOString().slice(0, 10)
  return list.filter((c) => c.due_date <= cut)
}

export interface ChequeStats {
  incomingOpen: number
  outgoingOpen: number
  dueThisWeek: number
  overdue: number
  bounced: number
}

export async function chequeStats(db: DB, withinDays = 7): Promise<ChequeStats> {
  const open = await openCheques(db)
  const t = today()
  const cut = new Date(Date.parse(t + 'T00:00:00Z') + withinDays * 86400000).toISOString().slice(0, 10)
  const sum = (list: any[]) => r2(list.reduce((s, c) => s + num(c.amount), 0))
  return {
    incomingOpen: sum(open.filter((c) => c.direction === 'incoming')),
    outgoingOpen: sum(open.filter((c) => c.direction === 'outgoing')),
    dueThisWeek: open.filter((c) => c.due_date <= cut).length,
    overdue: open.filter((c) => c.due_date < t).length,
    bounced: 0,
  }
}

/** Days until the cheque's date: negative means it is already late. */
export const daysToDue = (dueDate: string, from = today()): number => daysBetween(from, dueDate)
