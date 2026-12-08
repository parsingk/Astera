// Reading SQL (PE-05 stage 1): the schema read with parameters, never names joined into SQL, and a statement and its
// time limit checked before it runs.
import { describe, it, expect } from 'vitest'

const { schema, checkStatement, explainText } = await import('../lib/sql.mjs')

function conn(kind: 'mysql' | 'postgres') {
  const runs: Array<{ sql: string; o: Record<string, unknown> }> = []
  return {
    runs,
    kind,
    async run(sql: string, o: Record<string, unknown>) {
      runs.push({ sql, o })
      return { columns: ['name'], rows: [['items']], affectedRows: null, cut: false }
    }
  }
}

describe('reading SQL', () => {
  it('reads the schema with parameters, never with names in the SQL', async () => {
    const evil = "x'; DROP TABLE y; --"
    for (const kind of ['mysql', 'postgres'] as const) {
      const c = conn(kind)
      await schema(c, { level: 'databases' })
      await schema(c, { level: 'tables', database: evil })
      await schema(c, { level: 'columns', database: 'shop', table: evil })
      await schema(c, { level: 'indexes', database: 'shop', table: 'items' })
      for (const r of c.runs) {
        expect(r.sql, kind).not.toContain('DROP TABLE')
        expect(r.o).toMatchObject({ readOnly: true, maxRows: 5001 })
      }
      expect(c.runs[1].o.values).toEqual([evil])
      expect(c.runs[2].o.values).toEqual(['shop', evil])
      expect(c.runs[0].sql).toMatch(kind === 'mysql' ? /information_schema\.SCHEMATA/ : /information_schema\.schemata/)
      expect(c.runs[3].sql).toMatch(kind === 'mysql' ? /information_schema\.STATISTICS/ : /pg_indexes/)
    }
    await expect(schema(conn('mysql'), { level: 'tables' })).rejects.toThrow(/database/)
    await expect(schema(conn('mysql'), { level: 'triggers', database: 'x' })).rejects.toThrow(/level/)
  })

  it('checks a statement and its time limit', () => {
    expect(checkStatement('  SELECT 1  ', undefined)).toEqual({ ok: true, sql: 'SELECT 1', timeoutMs: 30_000 })
    expect(checkStatement('SELECT 1', 300)).toEqual({ ok: true, sql: 'SELECT 1', timeoutMs: 300_000 })
    for (const [s, t] of [['', 30], ['   ', 30], ['x'.repeat(1_000_001), 30], ['SELECT 1', 0], ['SELECT 1', 301], ['SELECT 1', 2.5], [7, 30]] as Array<[unknown, unknown]>)
      expect(checkStatement(s, t).ok, `${String(s).slice(0, 10)} ${String(t)}`).toBe(false)
  })

  it('writes the plan and the analyzed plan in each dialect', () => {
    expect(explainText('mysql', 'plan', 'SELECT 1')).toBe('EXPLAIN SELECT 1')
    expect(explainText('mysql', 'analyze', 'SELECT 1')).toBe('EXPLAIN ANALYZE SELECT 1')
    expect(explainText('postgres', 'plan', 'SELECT 1;')).toBe('EXPLAIN (FORMAT TEXT) SELECT 1')
    expect(explainText('postgres', 'analyze', 'SELECT 1')).toBe('EXPLAIN (ANALYZE, FORMAT TEXT) SELECT 1')
  })
})
