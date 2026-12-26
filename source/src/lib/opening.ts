// Opening-balance import for a farm that is already running.
//
// Two sheets, both CSV so Excel, Numbers and Google Sheets all open them
// without a converter:
//   balances.csv  account_code, account_name, debit, credit
//   animals.csv   tag, barn, batch, arrival_date, weight_kg, cost, breed, sex
//
// The balances file posts ONE journal entry dated on the opening date; it is
// refused unless debits equal credits, so an import can never leave the ledger
// unbalanced. The animals file creates the herd register and capitalises each
// animal's cost into 1300 against the source account the owner picks.

export interface CsvRow {
  [k: string]: string
}

/** Minimal RFC4180 reader: quotes, embedded commas, embedded newlines, BOM. */
export function parseCsv(text: string): CsvRow[] {
  let s = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += ch
  }
  if (cell.length || row.length) {
    row.push(cell)
    rows.push(row)
  }
  const clean = rows.filter((r) => r.some((c) => c.trim() !== ''))
  if (!clean.length) return []
  const head = clean[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'))
  return clean.slice(1).map((r) => {
    const o: CsvRow = {}
    head.forEach((h, i) => (o[h] = (r[i] ?? '').trim()))
    return o
  })
}

export const num = (v: string | undefined): number => {
  if (v === undefined || v === null) return 0
  const n = Number(String(v).replace(/[,\s]/g, '').replace(/[^\d.\-]/g, ''))
  return Number.isFinite(n) ? n : 0
}

// ---------------------------------------------------------------- templates
const csvCell = (v: string | number) => {
  const s = String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
const toCsv = (rows: (string | number)[][]) => '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n'

export function balancesTemplate(): string {
  return toCsv([
    ['account_code', 'account_name', 'debit', 'credit'],
    ['1000', 'Cash on Hand', 150000, 0],
    ['1010', 'Bank Account', 400000, 0],
    ['1200', 'Feed Inventory', 60000, 0],
    ['1300', 'Live Animals — Accumulated Cost', 1250000, 0],
    ['1500', 'Fixed Assets — Equipment', 180000, 0],
    ['2000', 'Accounts Payable', 0, 95000],
    ['2100', 'Loans Payable', 0, 300000],
    ['3000', "Owner's Capital", 0, 1645000],
    ['3900', 'Retained Earnings', 0, 0],
  ])
}

export function animalsTemplate(): string {
  return toCsv([
    ['tag', 'barn', 'batch', 'arrival_date', 'weight_kg', 'cost', 'breed', 'sex', 'notes'],
    ['CF-2026-0001', 'B1', 'BATCH-2026-A', '2026-11-01', 280, 42500, 'Simmental × local', 'male', 'opening register'],
    ['CF-2026-0002', 'B1', 'BATCH-2026-A', '2026-11-01', 265, 39800, 'Simmental × local', 'male', 'opening register'],
  ])
}

export const README_TXT = `Opening-balance import

1) balances.csv
   Fill one row per account you want in the opening trial balance.
   account_code  - the code from the chart of accounts (1000, 1010, 1300, 3000 ...)
   account_name  - only for your own reference; the code is what posts
   debit / credit - the opening amount on that side. Leave 0 on the other side.
   Total debit MUST equal total credit. If they differ, nothing is imported and
   the screen tells you the difference.

2) animals.csv
   One row per animal already in the barns.
   tag           - the ear tag or your own number; must be unique
   barn / batch  - codes; a barn or batch that does not exist is created
   arrival_date  - YYYY-MM-DD
   weight_kg     - arrival weight
   cost          - what the animal cost you (goes to account 1300)
   breed / sex   - free text; sex is male or female

   The animals import posts the total cost of the herd into 1300 "Live Animals —
   Accumulated Cost", against the source account you choose (default 3000
   Owner's Capital). Do NOT also put the herd cost in balances.csv, or it will
   be counted twice.

3) Import both files from the Import screen. Each import writes one journal
   entry dated on the opening date you enter, and shows you the entry number.
`
