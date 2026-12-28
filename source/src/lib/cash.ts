// Cash-first recording (the owner's chosen model).
//
// The voucher is the primary document: money in or out, into a chosen account,
// against a chosen counter-account. Everything else — the journal entry, the
// numbered receipt/payment voucher and, for purchases and sales, the invoice —
// is produced from it.
//
// This file holds the category catalogue, the editable category -> account map,
// the amount-in-words used on the printed voucher, and the voucher page itself.
import { A } from './coa'
import { esc, fmtNum } from './util'

export type CashDir = 'receipt' | 'payment'
export type CashKind = 'operating' | 'investing' | 'financing'

export interface CashCat {
  key: string
  label: string
  labelAr: string
  dir: CashDir
  kind: CashKind
  defaultCounter: string
  /** When set, recording this category also creates the matching invoice. */
  invoice?: 'feed' | 'medicine' | 'sale'
}

export const CASH_CATS: CashCat[] = [
  // ---- money in ----
  { key: 'cattle_sale', label: 'Sale of cattle — cash received', labelAr: 'بيع مواشي — تحصيل نقدي', dir: 'receipt', kind: 'operating', defaultCounter: A.REV_CATTLE, invoice: 'sale' },
  { key: 'customer_collection', label: 'Customer collection (against receivable)', labelAr: 'تحصيل من عميل (على حساب المدينين)', dir: 'receipt', kind: 'operating', defaultCounter: A.AR },
  { key: 'other_receipt', label: 'Other income / receipt', labelAr: 'إيراد أو تحصيل آخر', dir: 'receipt', kind: 'operating', defaultCounter: A.REV_MISC },
  { key: 'capital_injection', label: 'Owner capital injection', labelAr: 'إيداع رأس مال من المالك', dir: 'receipt', kind: 'financing', defaultCounter: A.CAPITAL },
  { key: 'partner_contribution', label: 'Partner contribution', labelAr: 'مساهمة شريك', dir: 'receipt', kind: 'financing', defaultCounter: A.PARTNER },
  { key: 'loan_received', label: 'Loan received', labelAr: 'قرض مستلم', dir: 'receipt', kind: 'financing', defaultCounter: A.LOANS },

  // ---- money out ----
  { key: 'feed_purchase', label: 'Feed purchase — paid now', labelAr: 'شراء أعلاف — دفع نقدي', dir: 'payment', kind: 'operating', defaultCounter: A.FEED_INV, invoice: 'feed' },
  { key: 'medicine_purchase', label: 'Medicine purchase — paid now', labelAr: 'شراء أدوية — دفع نقدي', dir: 'payment', kind: 'operating', defaultCounter: A.MED_INV, invoice: 'medicine' },
  { key: 'supplier_payment', label: 'Supplier payment (against payable)', labelAr: 'دفعة لمورد (على حساب الدائنين)', dir: 'payment', kind: 'operating', defaultCounter: A.AP },
  { key: 'salaries', label: 'Salaries & wages', labelAr: 'أجور ومرتبات', dir: 'payment', kind: 'operating', defaultCounter: A.OVERHEAD },
  { key: 'employee_advance', label: 'Advance to a worker (recovered from wages)', labelAr: 'سلفة لعامل (بتتخصم من المرتب)', dir: 'payment', kind: 'operating', defaultCounter: A.EMP_ADV },
  { key: 'utilities', label: 'Utilities (water, electricity)', labelAr: 'مرافق (كهرباء ومياه)', dir: 'payment', kind: 'operating', defaultCounter: A.OVERHEAD },
  { key: 'rent', label: 'Rent', labelAr: 'إيجار', dir: 'payment', kind: 'operating', defaultCounter: A.OVERHEAD },
  { key: 'maintenance', label: 'Maintenance & repairs', labelAr: 'صيانة وإصلاحات', dir: 'payment', kind: 'operating', defaultCounter: A.OVERHEAD },
  { key: 'security', label: 'Security & guards', labelAr: 'أمن وحراسة', dir: 'payment', kind: 'operating', defaultCounter: A.OVERHEAD },
  { key: 'transport', label: 'Transport & freight', labelAr: 'نقل وشحن', dir: 'payment', kind: 'operating', defaultCounter: A.OVERHEAD },
  { key: 'veterinary', label: 'Veterinary fees & services', labelAr: 'أتعاب وخدمات بيطرية', dir: 'payment', kind: 'operating', defaultCounter: A.OVERHEAD },
  { key: 'admin_expense', label: 'Administrative expenses', labelAr: 'مصروفات إدارية', dir: 'payment', kind: 'operating', defaultCounter: A.OVERHEAD },
  { key: 'other_payment', label: 'Other payment', labelAr: 'مصروف آخر', dir: 'payment', kind: 'operating', defaultCounter: A.OVERHEAD },
  { key: 'equipment_purchase', label: 'Equipment purchase (capital)', labelAr: 'شراء معدات (رأسمالي)', dir: 'payment', kind: 'investing', defaultCounter: A.FA_EQ },
  { key: 'owner_withdrawal', label: 'Owner withdrawal', labelAr: 'مسحوبات المالك', dir: 'payment', kind: 'financing', defaultCounter: A.DRAWINGS },
  { key: 'partner_withdrawal', label: 'Partner withdrawal', labelAr: 'مسحوبات شريك', dir: 'payment', kind: 'financing', defaultCounter: A.DRAWINGS },
  { key: 'loan_repayment', label: 'Loan principal repayment', labelAr: 'سداد أصل قرض', dir: 'payment', kind: 'financing', defaultCounter: A.LOANS },
  { key: 'interest_paid', label: 'Interest paid', labelAr: 'فوائد مدفوعة', dir: 'payment', kind: 'financing', defaultCounter: A.INTEREST },
]

export const CAT_BY_KEY: Record<string, CashCat> = Object.fromEntries(CASH_CATS.map((c) => [c.key, c]))

/** Default mapping, used until the owner edits it. */
export function defaultMap(): Record<string, string> {
  const m: Record<string, string> = {}
  for (const c of CASH_CATS) m[c.key] = c.defaultCounter
  return m
}

export async function loadMap(db: D1Database): Promise<Record<string, string>> {
  const m = defaultMap()
  try {
    const rows = await db.prepare(`SELECT category, counter_code FROM txn_account_map`).all<any>()
    for (const r of rows.results || []) {
      if (CAT_BY_KEY[r.category]) m[r.category] = String(r.counter_code)
    }
  } catch {
    // table missing on a database created before migration 0004 — defaults stand
  }
  return m
}

export async function saveMap(db: D1Database, values: Record<string, string>): Promise<void> {
  const stmts = Object.entries(values)
    .filter(([k, v]) => CAT_BY_KEY[k] && /^\d{4}$/.test(String(v)))
    .map(([k, v]) =>
      db
        .prepare(`INSERT INTO txn_account_map (category,counter_code,updated_at) VALUES (?,?,datetime('now'))
                  ON CONFLICT(category) DO UPDATE SET counter_code=excluded.counter_code, updated_at=excluded.updated_at`)
        .bind(k, String(v))
    )
  if (stmts.length) await db.batch(stmts)
}

// ---------------------------------------------------------------- amount in words
const EN_ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

function enUnder1000(n: number): string {
  if (n === 0) return ''
  const parts: string[] = []
  const h = Math.floor(n / 100)
  const r = n % 100
  if (h) parts.push(EN_ONES[h] + ' hundred')
  if (h && r) parts.push('and')
  if (r) {
    if (r < 20) parts.push(EN_ONES[r])
    else {
      const t = Math.floor(r / 10)
      const o = r % 10
      parts.push(EN_TENS[t] + (o ? '-' + EN_ONES[o] : ''))
    }
  }
  return parts.join(' ')
}

export function wordsEn(amount: number): string {
  const n = Math.round(amount * 100)
  const pounds = Math.floor(n / 100)
  const piastres = n % 100
  if (pounds === 0 && piastres === 0) return 'zero Egyptian pounds'
  const scales: Array<[number, string]> = [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']]
  const out: string[] = []
  let rest = pounds
  for (const [value, name] of scales) {
    const q = Math.floor(rest / value)
    if (q) {
      out.push(`${enUnder1000(q)} ${name}`)
      rest -= q * value
    }
  }
  if (rest) out.push(enUnder1000(rest))
  let s = out.join(' ') || 'zero'
  s += pounds === 1 ? ' Egyptian pound' : ' Egyptian pounds'
  if (piastres) s += ` and ${enUnder1000(piastres)} piastres`
  return s
}

const AR_ONES = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة',
  'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر']
const AR_TENS = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون']
const AR_HUNDREDS = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة']

function arUnder1000(n: number): string {
  if (n === 0) return ''
  const parts: string[] = []
  const h = Math.floor(n / 100)
  const r = n % 100
  if (h) parts.push(AR_HUNDREDS[h])
  if (r) {
    if (r < 20) parts.push(AR_ONES[r])
    else {
      const t = Math.floor(r / 10)
      const o = r % 10
      parts.push(o ? `${AR_ONES[o]} و${AR_TENS[t]}` : AR_TENS[t])
    }
  }
  return parts.join(' و')
}

export function wordsAr(amount: number): string {
  const n = Math.round(amount * 100)
  const pounds = Math.floor(n / 100)
  const piastres = n % 100
  if (pounds === 0 && piastres === 0) return 'صفر جنيه مصري'
  const out: string[] = []
  let rest = pounds
  const millions = Math.floor(rest / 1e6)
  if (millions) {
    out.push(millions === 1 ? 'مليون' : millions === 2 ? 'مليونان' : `${arUnder1000(millions)} ملايين`)
    rest -= millions * 1e6
  }
  const thousands = Math.floor(rest / 1000)
  if (thousands) {
    out.push(thousands === 1 ? 'ألف' : thousands === 2 ? 'ألفان' : `${arUnder1000(thousands)} آلاف`)
    rest -= thousands * 1000
  }
  if (rest) out.push(arUnder1000(rest))
  let s = out.join(' و') || 'صفر'
  s += pounds === 1 ? ' جنيه مصري' : ' جنيهًا مصريًا'
  if (piastres) s += ` و${arUnder1000(piastres)} قرشًا`
  return s
}

import { paperBodyWidth, type Paper } from './paper'

// ---------------------------------------------------------------- voucher page
export interface VoucherData {
  voucherNo: string
  direction: CashDir
  date: string
  amount: number
  cashCode: string
  cashName: string
  counterCode: string
  counterName: string
  categoryLabel: string
  categoryLabelAr: string
  partyName: string
  description: string
  reference: string
  invoiceNo: string
  farmName: string
  createdBy: string
  lang: 'en' | 'ar'
  /** Size picker rendered above the sheet (empty on printed copies). */
  paperBar?: string
}

const VOUCHER_CSS = `
@page{size:__SIZE__;margin:__MARGIN__mm}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff;color:#111}
body{font:11px/1.5 'Inter',-apple-system,'Segoe UI',sans-serif;padding:2mm}
.v{border:1.5px solid #111;border-radius:4px;padding:9px 11px;max-width:__BODY__mm;margin:0 auto}
.v-head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1px solid #111;padding-bottom:6px;margin-bottom:8px}
.farm{font-size:12.5px;font-weight:700}
.farm small{display:block;font-weight:400;font-size:9px;color:#555;margin-top:1px}
.vtitle{text-align:right}
.vtitle strong{font-size:14px;display:block}
.vtitle span{font-size:9px;color:#555}
.meta{display:flex;justify-content:space-between;font-size:10px;margin-bottom:7px}
.amt{border:1px solid #111;border-radius:3px;padding:7px 9px;margin-bottom:8px;background:#f7f7f7}
.amt .fig{font-size:15px;font-weight:700;direction:ltr;unicode-bidi:isolate}
.amt .fig small{font-size:10px;font-weight:400;color:#444}
.amt .words{font-size:10px;margin-top:3px}
.rows{display:grid;grid-template-columns:38% 62%;gap:2px 6px;font-size:10px;margin-bottom:10px}
.rows .k{color:#555}
.rows .val{border-bottom:1px dotted #999;min-height:15px}
.sign{display:flex;justify-content:space-between;gap:8px;margin-top:14px;font-size:9px;color:#333}
.sign div{flex:1;border-top:1px solid #777;padding-top:3px;text-align:center}
.foot{margin-top:8px;font-size:8px;color:#777;display:flex;justify-content:space-between}
.bar{margin:0 auto 10px;max-width:__BODY__mm;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.bar select,.bar input{font:inherit;padding:4px 6px;border-radius:4px;border:1px solid #999;background:#fff;color:#111}
.bar label{display:flex;gap:4px;align-items:center;font-size:11px;color:#333}
.bar input[type=number]{width:62px}
.bar .hintx{font-size:10px;color:#666}
.bar button{font:inherit;padding:6px 13px;border-radius:5px;border:1px solid #111;background:#111;color:#fff;cursor:pointer}
.bar button.alt{background:#fff;color:#111}
html[dir="rtl"] body{font-family:'Cairo','Inter',sans-serif}
html[dir="rtl"] .vtitle{text-align:left}
html[dir="rtl"] .v-head{flex-direction:row-reverse}
@media print{.bar,.paper-bar{display:none}}
`

export function voucherHtml(v: VoucherData, auto = true, paper?: Paper): string {
  const pap = paper || { key: 'a5', w: 148, h: 210, margin: 8 }
  const css = VOUCHER_CSS.replace('__SIZE__', `${pap.w}mm ${pap.h}mm`)
    .replace('__MARGIN__', String(pap.margin))
    .replace(/__BODY__/g, String(paperBodyWidth(pap)))
  const ar = v.lang === 'ar'
  const L = (en: string, arText: string) => (ar ? arText : en)
  const title = v.direction === 'receipt' ? L('Receipt Voucher', 'سند قبض') : L('Payment Voucher', 'سند صرف')
  const amountFig = `<div class="fig">${fmtNum(v.amount, 2)} <small>EGP</small></div>`
  const words = ar
    ? `${esc(wordsAr(v.amount))}<div style="direction:ltr;unicode-bidi:isolate;color:#666;font-size:9px;margin-top:2px">${esc(wordsEn(v.amount))}</div>`
    : `${esc(wordsEn(v.amount))}`

  // dir="auto" so an Arabic description or party name renders right-to-left
  // inside an otherwise English voucher (and vice versa).
  const row = (k: string, val: string) => `<div class="k">${esc(k)}</div><div class="val" dir="auto">${esc(val || '—')}</div>`

  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(v.voucherNo)}</title><style>${css}</style></head><body>
<div class="bar">
  <button type="button" onclick="window.print()">${L('Print / Save as PDF', 'طباعة / حفظ PDF')}</button>
  <button type="button" class="alt" onclick="window.close()">${L('Close', 'إغلاق')}</button>
</div>
${v.paperBar || ''}
<div class="v">
  <div class="v-head">
    <div class="farm">${esc(v.farmName)}<small>${L('Cattle fattening · Egypt', 'تسمين ماشية · مصر')}</small></div>
    <div class="vtitle"><strong>${esc(title)}</strong><span>${esc(v.voucherNo)}</span></div>
  </div>
  <div class="meta">
    <span>${L('Date', 'التاريخ')}: <strong>${esc(v.date)}</strong></span>
    <span>${L('Cash account', 'حساب النقدية')}: <strong>${esc(v.cashName)}</strong></span>
  </div>
  <div class="amt">
    ${amountFig}
    <div class="words">${L('In words', 'المبلغ بالحروف')}: ${words}</div>
  </div>
  <div class="rows">
    ${row(L('Received from / paid to', 'من / إلى'), v.partyName)}
    ${row(L('Category', 'نوع العملية'), ar ? v.categoryLabelAr : v.categoryLabel)}
    ${row(L('Counter account', 'الحساب المقابل'), `${v.counterCode} — ${v.counterName}`)}
    ${row(L('Description', 'البيان'), v.description)}
    ${row(L('Reference', 'المستند المرجعي'), v.reference)}
    ${row(L('Invoice', 'الفاتورة'), v.invoiceNo)}
  </div>
  <div class="sign">
    <div>${L('Prepared by', 'المُعِد')}<br>${esc(v.createdBy)}</div>
    <div>${L('Cashier', 'أمين الخزينة')}</div>
    <div>${L('Received by', 'المستلم')}</div>
    <div>${L('Manager', 'المدير')}</div>
  </div>
  <div class="foot"><span>${esc(v.farmName)}</span><span>${esc(v.voucherNo)} · ${esc(v.date)}</span></div>
</div>
${auto ? `<script>window.addEventListener('load',function(){setTimeout(function(){try{window.print()}catch(e){}},450)})</script>` : ''}
</body></html>`
}
