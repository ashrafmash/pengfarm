// ============================================================
// Chart of Accounts
// Design note: this is a FATTENING operation, so production costs
// (feed, vet, labour, utilities) are CAPITALISED into account 1300
// "Live Animals — Accumulated Cost" per animal. Only on sale does
// that cost move to COGS (5000). This is what makes per-animal
// cost, per-animal profit and the balance sheet all reconcile.
// ============================================================

export type AcctType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'

export interface CoaRow {
  code: string
  name: string
  name_ar: string
  type: AcctType
  subtype: string
  is_cash?: number
  sort?: number
}

export const COA: CoaRow[] = [
  // --- ASSETS ---
  { code: '1000', name: 'Cash on Hand', name_ar: 'النقدية بالخزينة', type: 'asset', subtype: 'cash', is_cash: 1, sort: 1 },
  { code: '1010', name: 'Bank Account', name_ar: 'الحساب البنكي', type: 'asset', subtype: 'cash', is_cash: 1, sort: 2 },
  { code: '1020', name: 'Petty Cash', name_ar: 'النثريات', type: 'asset', subtype: 'cash', is_cash: 1, sort: 3 },
  { code: '1100', name: 'Accounts Receivable', name_ar: 'مدينون', type: 'asset', subtype: 'receivable', sort: 10 },
  { code: '1200', name: 'Feed Inventory', name_ar: 'مخزون الأعلاف', type: 'asset', subtype: 'inventory', sort: 20 },
  { code: '1210', name: 'Medicine Inventory', name_ar: 'مخزون الأدوية', type: 'asset', subtype: 'inventory', sort: 21 },
  { code: '1300', name: 'Live Animals — Accumulated Cost', name_ar: 'حيوانات حية — التكلفة المتراكمة', type: 'asset', subtype: 'livestock', sort: 30 },
  { code: '1900', name: 'Overhead Control (Unallocated)', name_ar: 'تحميل التكاليف غير الموزعة', type: 'asset', subtype: 'wip', sort: 35 },
  { code: '1500', name: 'Fixed Assets — Equipment', name_ar: 'أصول ثابتة — معدات', type: 'asset', subtype: 'fixed', sort: 40 },
  { code: '1501', name: 'Fixed Assets — Buildings', name_ar: 'أصول ثابتة — مباني', type: 'asset', subtype: 'fixed', sort: 41 },
  { code: '1590', name: 'Accumulated Depreciation', name_ar: 'مجمع الإهلاك', type: 'asset', subtype: 'contra', sort: 42 },

  // --- LIABILITIES ---
  { code: '2000', name: 'Accounts Payable', name_ar: 'دائنون', type: 'liability', subtype: 'payable', sort: 100 },
  { code: '2100', name: 'Loans Payable', name_ar: 'قروض', type: 'liability', subtype: 'loan', sort: 101 },
  { code: '2200', name: 'Accrued Expenses', name_ar: 'مصروفات مستحقة', type: 'liability', subtype: 'accrued', sort: 102 },
  { code: '2300', name: 'Customer Advances', name_ar: 'دفعات مقدمة من العملاء', type: 'liability', subtype: 'advance', sort: 103 },

  // --- EQUITY ---
  { code: '3000', name: "Owner's Capital", name_ar: 'رأس مال المالك', type: 'equity', subtype: 'capital', sort: 200 },
  { code: '3100', name: 'Partner Capital', name_ar: 'رأس مال الشركاء', type: 'equity', subtype: 'capital', sort: 201 },
  { code: '3200', name: "Owner's Drawings", name_ar: 'مسحوبات المالك', type: 'equity', subtype: 'drawings', sort: 202 },
  { code: '3900', name: 'Retained Earnings', name_ar: 'أرباح محتجزة', type: 'equity', subtype: 'retained', sort: 203 },

  // --- REVENUE ---
  { code: '4000', name: 'Sales — Cattle', name_ar: 'مبيعات مواشي', type: 'revenue', subtype: 'operating', sort: 300 },
  { code: '4010', name: 'Sales — Other (Manure etc.)', name_ar: 'مبيعات أخرى', type: 'revenue', subtype: 'operating', sort: 301 },
  { code: '4020', name: 'Other Income / Salvage', name_ar: 'إيرادات أخرى', type: 'revenue', subtype: 'other', sort: 302 },

  // --- EXPENSES ---
  { code: '5000', name: 'Cost of Cattle Sold', name_ar: 'تكلفة المواشي المباعة', type: 'expense', subtype: 'cogs', sort: 400 },
  { code: '5010', name: 'Mortality & Loss', name_ar: 'خسائر النفوق', type: 'expense', subtype: 'cogs', sort: 401 },
  { code: '5020', name: 'General & Administrative', name_ar: 'مصروفات عمومية وإدارية', type: 'expense', subtype: 'opex', sort: 402 },
  { code: '5030', name: 'Selling Expenses', name_ar: 'مصروفات بيع', type: 'expense', subtype: 'opex', sort: 403 },
  { code: '5040', name: 'Depreciation Expense', name_ar: 'مصروف الإهلاك', type: 'expense', subtype: 'opex', sort: 404 },
  { code: '5050', name: 'Interest Expense', name_ar: 'مصروف فائدة', type: 'expense', subtype: 'financing', sort: 405 },
]

export const A = {
  CASH: '1000', BANK: '1010', PETTY: '1020',
  AR: '1100', FEED_INV: '1200', MED_INV: '1210', LIVESTOCK: '1300', OVERHEAD: '1900',
  FA_EQ: '1500', FA_BLD: '1501', ACC_DEP: '1590',
  AP: '2000', LOANS: '2100', ACCRUED: '2200', ADVANCES: '2300',
  CAPITAL: '3000', PARTNER: '3100', DRAWINGS: '3200', RETAINED: '3900',
  REV_CATTLE: '4000', REV_OTHER: '4010', REV_MISC: '4020',
  COGS: '5000', MORTALITY: '5010', GAE: '5020', SELLING: '5030', DEP_EXP: '5040', INTEREST: '5050',
} as const

export const COST_NATURE_ACCOUNT: Record<string, string> = {
  labor: '5020', utilities: '5020', rent: '5020', maintenance: '5020',
  admin: '5020', security: '5020', depreciation: '5040',
  batch_vet: '5020', shared_transport: '5020', other: '5020',
}

export async function seedCoa(db: D1Database): Promise<void> {
  const existing = await db.prepare(`SELECT COUNT(*) AS n FROM accounts`).first<{ n: number }>()
  if ((existing?.n ?? 0) > 0) return
  const stmts = COA.map((r) =>
    db.prepare(
      `INSERT INTO accounts (code,name,name_ar,type,subtype,is_cash,sort_order) VALUES (?,?,?,?,?,?,?)`
    ).bind(r.code, r.name, r.name_ar, r.type, r.subtype, r.is_cash ?? 0, r.sort ?? 0)
  )
  await db.batch(stmts)
}

export async function accountMap(db: D1Database): Promise<Map<string, { id: number; name: string; type: string; is_cash: number }>> {
  const rows = await db.prepare(`SELECT id,code,name,type,is_cash FROM accounts`).all<any>()
  const m = new Map<string, any>()
  for (const r of rows.results || []) m.set(r.code, r)
  return m
}
