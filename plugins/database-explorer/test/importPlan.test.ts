// An import's plan (schema export and import design, "Import" and calls 1, 2 and 5): what runs counted by kind, what is
// skipped and refused, the existing tables the file drops with their rows, the other schemas it names; and the file
// writer that gives statements back as a file mysql and psql run.
import { describe, it, expect } from 'vitest'

const { prepareImport, dropTargets, buildPlan, sqlFile } = await import('../lib/importPlan.mjs')
const { splitSql } = await import('../lib/sqlSplit.mjs')

type Existing = Array<{ schema: string; name: string; rows: number | null }>
const plan = (kind: 'mysql' | 'postgres', text: string, existing: Existing = [], target: Record<string, string> = kind === 'mysql' ? { database: 'shop' } : { schema: 'public' }, foldCase = true) =>
  buildPlan({ id: 'p1', kind, fileName: 'a.sql', profileName: 'Local', target, prepared: prepareImport(kind, text), existing, foldCase })

describe('the import plan', () => {
  it('counts what runs, skips and refuses, and offers Run only with nothing refused', () => {
    const p = plan('mysql', 'SET NAMES utf8mb4;\nCREATE TABLE a (id INT);\nCREATE TABLE b (id INT);\nGRANT ALL ON *.* TO u;\nINSERT INTO a VALUES (1);')
    expect(p).toMatchObject({ id: 'p1', kind: 'mysql', fileName: 'a.sql', profileName: 'Local', target: { database: 'shop' }, total: 3, counts: [['CREATE TABLE', 2], ['SET', 1]], skipped: [['grant', 1]], refusedCount: 1, runnable: false })
    expect(p.refused).toEqual([{ line: 5, head: 'INSERT INTO a VALUES (1)', why: 'data' }])
    expect(plan('mysql', 'CREATE TABLE a (id INT);').runnable).toBe(true)
    expect(plan('mysql', '-- nothing but a comment').runnable).toBe(false)
  })

  it('counts the DEFINER clauses it removed, and the psql commands it skips or refuses', () => {
    expect(plan('mysql', 'CREATE DEFINER=`root`@`%` VIEW v AS SELECT 1;').definers).toBe(1)
    const p = plan('postgres', '\\restrict k\nCREATE TABLE t (a int);\n\\connect other\n\\unrestrict k')
    expect(p.skipped).toEqual([['meta', 2]])
    expect(p.refused).toEqual([{ line: 3, head: '\\connect other', why: 'meta' }])
  })

  it('lists the existing tables the file drops, with their rows, once, and the Run button’s count', () => {
    const p = plan('mysql', 'DROP TABLE IF EXISTS `Orders`;\nCREATE TABLE orders (id INT);\nDROP TABLE IF EXISTS orders;\nDROP TABLE IF EXISTS gone;\nALTER TABLE items DROP COLUMN note;', [
      { schema: 'shop', name: 'orders', rows: 12400 },
      { schema: 'shop', name: 'items', rows: 830 }
    ])
    expect(p.drops).toEqual([
      { schema: 'shop', table: 'orders', what: 'table', rows: 12400, cascade: false },
      { schema: 'shop', table: 'items', what: 'column', column: 'note', rows: 830, cascade: false }
    ])
    expect(p.dropTables).toBe(1)
  })

  it('compares PostgreSQL names exactly: a quoted name in another case is another table', () => {
    const p = plan('postgres', 'DROP TABLE "Orders";\nDROP TABLE items;', [{ schema: 'public', name: 'orders', rows: 5 }, { schema: 'public', name: 'items', rows: null }], { schema: 'public' }, false)
    expect(p.drops.map((d: { table: string }) => d.table)).toEqual(['items'])
  })

  it('expands a dropped schema into its existing tables', () => {
    const p = plan('postgres', 'DROP SCHEMA old CASCADE;', [{ schema: 'old', name: 'a', rows: 3 }, { schema: 'old', name: 'b', rows: null }, { schema: 'public', name: 'c', rows: 1 }], { schema: 'public' }, false)
    expect(p.drops).toEqual([
      { schema: 'old', table: 'a', what: 'table', rows: 3, cascade: true },
      { schema: 'old', table: 'b', what: 'table', rows: null, cascade: true }
    ])
    expect(p.dropTables).toBe(2)
  })

  it('lands unqualified PostgreSQL drops where the file’s search_path says', () => {
    const prepared = prepareImport('postgres', "SELECT pg_catalog.set_config('search_path', 'app', false);\nDROP TABLE t;\nDROP TABLE other.u;")
    expect(dropTargets('postgres', prepared, { schema: 'public' })).toEqual([
      { schema: 'app', name: 't' },
      { schema: 'other', name: 'u' }
    ])
    expect(dropTargets('mysql', prepareImport('mysql', 'DROP TABLE a;'), { database: 'shop' })).toEqual([{ schema: 'shop', name: 'a' }])
  })

  it('names the other schemas a file touches', () => {
    expect(plan('postgres', 'CREATE TABLE app.t (a int);\nCREATE TABLE public.u (a int);', [], { schema: 'public' }).others).toEqual(['app'])
    expect(plan('postgres', 'CREATE SCHEMA billing;', [], { schema: 'public' }).others).toEqual(['billing'])
    expect(plan('mysql', 'CREATE TABLE shop.a (id INT);\nCREATE TABLE other.b (id INT);').others).toEqual(['other'])
  })

  it('refuses a file of too many statements, a statement too long, and a string left open', () => {
    const many = plan('mysql', 'SET @a = 1;'.repeat(10_001))
    expect(many).toMatchObject({ runnable: false, tooMany: true })
    const long = plan('mysql', `SET @a = '${'x'.repeat(1_000_001)}';`)
    expect(long.runnable).toBe(false)
    expect(long.refused).toEqual([{ line: 1, head: '', why: 'too-long' }])
    expect(plan('mysql', "SET @a = 'open").refused).toEqual([{ line: 1, head: '', why: 'unclosed-string' }])
  })

  it('keeps the refused list to 50 and counts them all', () => {
    const p = plan('mysql', 'INSERT INTO a VALUES (1);\n'.repeat(60))
    expect(p.refused).toHaveLength(50)
    expect(p.refusedCount).toBe(60)
  })
})

// Final review
describe('the plan, against crafted files', () => {
  it('reads a file with the MySQL server’s version: a comment it does not run hides nothing', () => {
    const p = buildPlan({ id: 'p', kind: 'mysql', fileName: 'a.sql', profileName: 'L', target: { database: 'shop' }, prepared: prepareImport('mysql', '/*!99999 CREATE TABLE z */ DELETE FROM orders;', { mysqlVersion: 80413 }), existing: [], foldCase: true })
    expect(p.refused).toEqual([{ line: 1, head: 'DELETE FROM orders', why: 'data' }])
  })

  it('stops reading at the statement limit, so a huge file of tiny statements costs little', () => {
    const prepared = prepareImport('mysql', 'a;'.repeat(2_000_000))
    expect(prepared.tooMany).toBe(true)
    expect(prepared.entries.length).toBeLessThanOrEqual(10_001)
  })

  it('keeps names the file gives short, so the plan fits one answer', () => {
    const long = (c: string) => c.repeat(40_000)
    const p = plan('postgres', `CREATE TABLE ${long('a')}.t (a int);\nCREATE TABLE ${long('b')}.u (a int);\nALTER TABLE t DROP COLUMN ${long('c')};`, [{ schema: 'public', name: 't', rows: 1 }], { schema: 'public' }, false)
    expect(p.others.every((x: string) => x.length <= 128)).toBe(true)
    expect(p.drops[0].column.length).toBeLessThanOrEqual(128)
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThan(60_000)
  })
})

describe('the file writer', () => {
  it('keeps every header line a comment, whatever a name holds', () => {
    const text = sqlFile('mysql', [], ['structure of `x`\nDROP TABLE orders; --', 'second\r\nCREATE TABLE y (id INT)'])
    expect(splitSql('mysql', text).statements).toEqual([])
  })

  it('writes a file mysql reads back to the same statements', () => {
    const entries = [
      { text: 'CREATE TABLE a (id INT) -- note', delimiter: ';', kind: 'CREATE TABLE' },
      { text: 'CREATE PROCEDURE p() BEGIN SELECT 1; END', delimiter: ';;', kind: 'CREATE PROCEDURE' },
      { text: "CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW SET NEW.id = ';;'", delimiter: ';', kind: 'CREATE TRIGGER' }
    ]
    const text = sqlFile('mysql', entries, ['Saved by Astera'])
    expect(text.startsWith('-- Saved by Astera')).toBe(true)
    expect(text).toContain('DELIMITER ;;')
    expect(splitSql('mysql', text).statements.map((s: { text: string }) => s.text)).toEqual(entries.map((e) => e.text))
  })

  it('writes a file psql reads back to the same statements', () => {
    const entries = [
      { text: 'CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1; $$', delimiter: ';', kind: 'CREATE FUNCTION' },
      { text: 'SET a = 1 -- trailing', delimiter: ';', kind: 'SET' }
    ]
    expect(splitSql('postgres', sqlFile('postgres', entries, [])).statements.map((s: { text: string }) => s.text)).toEqual(entries.map((e) => e.text))
  })
})
