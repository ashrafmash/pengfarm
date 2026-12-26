// A D1-shaped database on top of SQLite compiled to WebAssembly.
//
// The program was written against Cloudflare D1: db.prepare(sql).bind(...).run()
// / .all() / .first(), db.batch([...]). D1 is SQLite, and so is this, so the
// whole business layer — vouchers, posting, reports, restore — runs unchanged.
// Only the transport changes: no server, no network, the file sits on the phone.
import type { Database, Statement } from 'sql.js'

type Param = string | number | null | Uint8Array

export interface D1Meta {
  changes: number
  last_row_id: number
  duration: number
}

export interface D1Result<T = any> {
  results: T[]
  success: true
  meta: D1Meta
}

function normalise(v: any): Param {
  if (v === undefined || v === null) return null
  if (typeof v === 'boolean') return v ? 1 : 0
  if (v instanceof Date) return v.toISOString()
  if (typeof v === 'bigint') return Number(v)
  return v as Param
}

export class PreparedStatement {
  constructor(private db: Db, private sql: string, private params: Param[] = []) {}

  bind(...values: any[]): PreparedStatement {
    return new PreparedStatement(this.db, this.sql, values.map(normalise))
  }

  private rows(): any[] {
    const st: Statement = this.db.raw.prepare(this.sql)
    try {
      if (this.params.length) st.bind(this.params as any)
      const out: any[] = []
      while (st.step()) out.push(st.getAsObject())
      return out
    } finally {
      st.free()
    }
  }

  async all<T = any>(): Promise<D1Result<T>> {
    const t0 = performance.now()
    const results = this.rows() as T[]
    return { results, success: true, meta: { changes: 0, last_row_id: 0, duration: performance.now() - t0 } }
  }

  async first<T = any>(column?: string): Promise<T | null> {
    const rows = this.rows()
    if (!rows.length) return null
    if (column) return (rows[0][column] ?? null) as T
    return rows[0] as T
  }

  async raw_(): Promise<any[]> {
    return this.rows().map((r) => Object.values(r))
  }

  async run(): Promise<D1Result> {
    const t0 = performance.now()
    const db = this.db.raw
    db.run(this.sql, this.params as any)
    this.db.dirty = true
    const meta: D1Meta = {
      changes: Number(this.db.scalar('SELECT changes() AS n')),
      last_row_id: Number(this.db.scalar('SELECT last_insert_rowid() AS n')),
      duration: performance.now() - t0,
    }
    return { results: [], success: true, meta }
  }
}

export class Db {
  dirty = false
  constructor(public raw: Database) {}

  prepare(sql: string): PreparedStatement {
    return new PreparedStatement(this, sql, [])
  }

  scalar(sql: string): any {
    const st = this.raw.prepare(sql)
    try {
      if (!st.step()) return null
      return st.get()[0]
    } finally {
      st.free()
    }
  }

  /**
   * All statements or none. The business layer relies on this: a voucher that
   * posts its journal entry but not its invoice would leave the books wrong.
   */
  async batch(statements: PreparedStatement[]): Promise<D1Result[]> {
    const out: D1Result[] = []
    this.raw.run('BEGIN')
    try {
      for (const s of statements) out.push(await s.run())
      this.raw.run('COMMIT')
      return out
    } catch (e) {
      try {
        this.raw.run('ROLLBACK')
      } catch {
        /* the transaction was already gone */
      }
      throw e
    }
  }

  async exec(sql: string): Promise<{ count: number; duration: number }> {
    const t0 = performance.now()
    this.raw.exec(sql)
    this.dirty = true
    return { count: 0, duration: performance.now() - t0 }
  }

  export(): Uint8Array {
    return this.raw.export()
  }
}
