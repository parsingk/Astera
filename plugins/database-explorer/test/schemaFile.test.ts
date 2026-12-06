// The panel's helpers for export and import (schema export and import design, "Export" and "Import"): the file sent in
// pieces that fit a call, the export's counts and file name, the approval card's lines (what the file drops first), and
// the words for each way an import ends. DOM-free, loaded as the page loads it.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { schemaFile, text } = loadUi(['lib/text.js', 'lib/schemaFile.js'])
const t = text.translator('en')

const PLAN = {
  id: 'p1',
  kind: 'mysql',
  fileName: 'shop_schema.sql',
  profileName: 'Local MySQL',
  target: { database: 'shop' },
  total: 41,
  counts: [['SET', 21], ['CREATE TABLE', 12]],
  skipped: [['gtid', 1], ['grant', 1]],
  definers: 4,
  refused: [],
  refusedCount: 0,
  drops: [],
  dropTables: 0,
  others: [],
  tooMany: false,
  runnable: true
}

describe('the file sent in pieces', () => {
  it('cuts a file into pieces that fit a call and join back whole, Korean and emoji included', () => {
    const big = '가'.repeat(30_000) + '\u{1F600}'.repeat(10_000) + 'a'.repeat(50_000) + '"\\\n'.repeat(5000)
    const pieces: string[] = schemaFile.chunks(big)
    expect(pieces.join('')).toBe(big)
    for (const p of pieces) expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(schemaFile.UPLOAD_BYTES)
    for (const p of pieces) expect(/^[\uDC00-\uDFFF]/.test(p)).toBe(false)
    expect(schemaFile.UPLOAD_BYTES).toBe(40_000)
    expect(schemaFile.chunks('')).toEqual([''])
  })
})

describe('the export', () => {
  it('says sizes and suggests a file name', () => {
    expect(schemaFile.sizeText(812)).toBe('812 B')
    expect(schemaFile.sizeText(18_400)).toBe('18 KB')
    expect(schemaFile.sizeText(2.4 * 1024 * 1024)).toBe('2.4 MB')
    expect(schemaFile.suggestedName('Local MySQL / shop', new Date(Date.UTC(2026, 11, 6, 14, 2)))).toBe('Local-MySQL-shop-structure-20261206-1402.sql')
    expect(schemaFile.suggestedName('???', new Date(Date.UTC(2026, 11, 6, 14, 2)))).toBe('db-structure-20261206-1402.sql')
    expect(schemaFile.countsLine(t, { tables: 12, views: 2, routines: 3, triggers: 1 }, 18_400)).toBe('12 tables, 2 views, 3 routines, 1 triggers · 18 KB')
  })
})

describe('the approval card', () => {
  it('says what a plan drops first, and labels Run with the tables it drops', () => {
    const v = schemaFile.planView(t, {
      ...PLAN,
      drops: [
        { schema: 'shop', table: 'orders', what: 'table', rows: 12400, cascade: false },
        { schema: 'shop', table: 'items', what: 'column', column: 'note', rows: null, cascade: false },
        { schema: 'other', table: 'logs', what: 'table', rows: 3, cascade: true }
      ],
      dropTables: 2
    })
    expect(v.drops).toEqual(['orders · about 12,400 rows', 'items · column note · rows not known', 'other.logs · about 3 rows · with CASCADE'])
    expect(v.title).toBe('Run shop_schema.sql on Local MySQL')
    expect(v.counts).toBe('41 statements: SET 21, CREATE TABLE 12')
    expect(v.skipped).toBe('Skipped, tied to the source server: GTID settings 1, GRANT and REVOKE 1')
    expect(v.definers).toBe('DEFINER clauses removed: 4')
    expect(v.note).toMatch(/^MySQL commits each statement/)
    expect(schemaFile.runLabel(t, { dropTables: 2 })).toBe('Drop 2 tables and run')
    expect(schemaFile.runLabel(t, { dropTables: 0 })).toBe('Run')
  })

  it('lists what it refuses, how many more, the other schemas, and too many statements', () => {
    const v = schemaFile.planView(t, {
      ...PLAN,
      kind: 'postgres',
      target: { schema: 'public' },
      skipped: [],
      definers: 0,
      refused: [{ line: 88, head: 'INSERT INTO orders VALUES (1)', why: 'data' }, { line: 3, head: '', why: 'unclosed-string' }],
      refusedCount: 60,
      others: ['app'],
      tooMany: true,
      runnable: false
    })
    expect(v.refused).toEqual([
      { line: 'line 88', head: 'INSERT INTO orders VALUES (1)', why: 'statements that change data are not imported' },
      { line: 'line 3', head: '', why: 'a string is never closed' }
    ])
    expect(v.refusedMore).toBe('and 58 more')
    expect(v.others).toBe('The file also names: app')
    expect(v.tooMany).toBe('The file has more than 10,000 statements.')
    expect(v.skipped).toBeNull()
    expect(v.definers).toBeNull()
    expect(v.note).toMatch(/^PostgreSQL runs the file in one transaction/)
  })
})

describe('the end of an import', () => {
  const end = (o: Record<string, unknown>) => schemaFile.endView(t, { fileName: 'a.sql', total: 41, done: 12, running: null, ...o })

  it('words each way an import ends, and when the rest can be saved', () => {
    expect(end({ state: 'done', kind: 'mysql', done: 41 })).toMatchObject({ lines: ['Imported a.sql: all 41 statements ran.'], failed: null, rest: false, tone: 'ok' })
    const mysql = end({ state: 'failed', kind: 'mysql', failed: { number: 13, line: 23, text: 'CREATE TABLE x (a INT)', message: 'nope' } })
    expect(mysql).toMatchObject({ lines: ['Statement 13 (line 23) failed. The 12 before it ran and stay; 29 were not run.'], rest: true, tone: 'err' })
    expect(mysql.failed).toEqual({ head: 'The server said:', text: 'CREATE TABLE x (a INT)', message: 'nope' })
    expect(end({ state: 'failed', kind: 'postgres', done: 8, failed: { number: 9, line: 41, text: 'ALTER TABLE …', message: 'missing' } })).toMatchObject({ rest: false, lines: ['Statement 9 (line 41) failed. The transaction was rolled back: nothing was changed.'] })
    expect(end({ state: 'failed', kind: 'mysql', done: 0, failed: { number: 0, line: 0, text: '', message: 'Unknown database' } })).toMatchObject({ lines: ['The import could not start, so nothing ran.'], rest: false })
    expect(end({ state: 'cancelled', kind: 'mysql' })).toMatchObject({ lines: ['Stopped: 12 statements ran, 29 were not run.'], rest: true, tone: 'warn' })
    expect(end({ state: 'cancelled', kind: 'postgres' })).toMatchObject({ lines: ['Cancelled and rolled back: nothing was changed.'], rest: false })
    expect(end({ state: 'time', kind: 'mysql' })).toMatchObject({ rest: true, lines: ['The import ran for 30 minutes and was stopped: 12 statements ran, 29 were not run.'] })
    expect(end({ state: 'stopped', kind: 'mysql', running: 13 })).toMatchObject({
      lines: ['The import stopped when the plugin stopped: 12 statements ran, 29 were not run.', 'Statement 13 was running then and may have run.'],
      rest: true
    })
    expect(end({ state: 'stopped', kind: 'mysql', done: null })).toMatchObject({ lines: ['The import stopped when the plugin stopped; how far it got is not known.'], rest: false })
    expect(end({ state: 'stopped', kind: 'postgres' })).toMatchObject({ lines: ['The import stopped when the plugin stopped: nothing was changed.'], rest: false })
    expect(end({ state: 'running', kind: 'mysql' })).toMatchObject({ lines: ['12 of 41 statements'], tone: 'run' })
  })
})
