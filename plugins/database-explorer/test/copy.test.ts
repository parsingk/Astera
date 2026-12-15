// Copying picked rows (plugin panel theme design): which rows a click picks, and the text of the four formats, with NULL,
// binary as hex, quoting and the table an INSERT names; and the size the clipboard call has, which the bridge measures as
// the call's JSON.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { copy } = loadUi(['lib/copy.js'])
const T = (text: string) => ({ kind: 'text', text })
const NULL = { kind: 'null' }
const H = (hex: string) => ({ kind: 'hex', hex })
const TAB = String.fromCharCode(9)
const NL = String.fromCharCode(10)
const BACKSLASH = String.fromCharCode(92)

describe('picking rows', () => {
  it('a plain click picks only that row', () => {
    expect(copy.pick([1, 2], 4, { shift: false, ctrl: false }, 2)).toEqual({ picked: [4], last: 4 })
  })
  it('Ctrl toggles one row', () => {
    expect(copy.pick([1, 2], 4, { shift: false, ctrl: true }, 2)).toEqual({ picked: [1, 2, 4], last: 4 })
    expect(copy.pick([1, 2, 4], 2, { shift: false, ctrl: true }, 4)).toEqual({ picked: [1, 4], last: 2 })
  })
  it('Shift adds the range from the last row, either way', () => {
    expect(copy.pick([1], 4, { shift: true, ctrl: false }, 1)).toEqual({ picked: [1, 2, 3, 4], last: 4 })
    expect(copy.pick([6], 3, { shift: true, ctrl: false }, 6)).toEqual({ picked: [3, 4, 5, 6], last: 3 })
    expect(copy.pick([], 3, { shift: true, ctrl: false }, null)).toEqual({ picked: [3], last: 3 })
  })
})

describe('the copy formats', () => {
  const cols = ['id', 'note', 'blob']
  const tricky = `it's "quoted", with${TAB}tab and${NL}line`
  const rows = [
    [T('1'), T('plain'), H('00ff')],
    [T('2'), NULL, NULL],
    [T('3'), T(tricky), H('')]
  ]

  it('TSV: a header row, tabs, and a value holding a tab, newline or quote wrapped in quotes', () => {
    expect(copy.rowsText(cols, rows, 'tsv', { dialect: 'mysql', table: null })).toBe(
      [
        ['id', 'note', 'blob'].join(TAB),
        ['1', 'plain', '0x00ff'].join(TAB),
        ['2', '', ''].join(TAB),
        ['3', `"it's ""quoted"", with${TAB}tab and${NL}line"`, '0x'].join(TAB)
      ].join(NL)
    )
  })

  it('CSV: RFC 4180 quoting', () => {
    expect(copy.rowsText(cols, rows, 'csv', { dialect: 'mysql', table: null })).toBe(
      ['id,note,blob', '1,plain,0x00ff', '2,,', `3,"it's ""quoted"", with${TAB}tab and${NL}line",0x`].join(NL)
    )
  })

  it('JSON: objects keyed by column, null for NULL and 0x for bytes', () => {
    expect(JSON.parse(copy.rowsText(cols, rows.slice(0, 2), 'json', { dialect: 'mysql', table: null }))).toEqual([
      { id: '1', note: 'plain', blob: '0x00ff' },
      { id: '2', note: null, blob: null }
    ])
  })

  // SELECT a.id, b.id … : an object keeps one value a key, so a repeated name gets the first free _2, _3 …
  it('JSON keeps every column of a result whose columns share a name', () => {
    const parsed = JSON.parse(copy.rowsText(['id', 'id', 'id_2', 'id'], [[T('a'), T('b'), T('c'), T('d')]], 'json', { dialect: 'mysql', table: null }))
    expect(parsed).toEqual([{ id: 'a', id_3: 'b', id_2: 'c', id_4: 'd' }])
    expect(Object.keys(parsed[0])).toEqual(['id', 'id_3', 'id_2', 'id_4'])
  })

  it('INSERT for MySQL: backticks, quoted strings, NULL and X-quoted hex', () => {
    expect(copy.rowsText(cols, rows.slice(0, 2), 'insert', { dialect: 'mysql', table: 'items' })).toBe(
      ['INSERT INTO `items` (`id`, `note`, `blob`) VALUES', "  ('1', 'plain', X'00ff'),", "  ('2', NULL, NULL);"].join(NL)
    )
  })

  it('INSERT for PostgreSQL: double quotes and the bytea hex form', () => {
    expect(copy.rowsText(['id', 'b'], [[T('1'), H('00ff')]], 'insert', { dialect: 'postgres', table: 'items' })).toBe(
      ['INSERT INTO "items" ("id", "b") VALUES', `  ('1', '${BACKSLASH}x00ff');`].join(NL)
    )
  })

  it('INSERT names table_name when no table is picked, and doubles a quote inside a value', () => {
    const text = copy.rowsText(['n'], [[T("it's")]], 'insert', { dialect: 'mysql', table: null })
    expect(text).toContain('INSERT INTO `table_name` (`n`) VALUES')
    expect(text).toContain("('it''s')")
  })

  it('INSERT for MySQL doubles a backslash, which MySQL reads as an escape', () => {
    expect(copy.rowsText(['p'], [[T(`C:${BACKSLASH}tmp`)]], 'insert', { dialect: 'mysql', table: 't' })).toContain(`('C:${BACKSLASH}${BACKSLASH}tmp')`)
    expect(copy.rowsText(['p'], [[T(`C:${BACKSLASH}tmp`)]], 'insert', { dialect: 'postgres', table: 't' })).toContain(`('C:${BACKSLASH}tmp')`)
  })

  it('quotes an identifier for each dialect, doubling its own quote', () => {
    expect(copy.quoteIdent('mysql', 'we`ird')).toBe('`we``ird`')
    expect(copy.quoteIdent('postgres', 'we"ird')).toBe('"we""ird"')
  })

  it('builds the first-100-rows statement with each dialect’s quoting', () => {
    expect(copy.rowsStatement('mysql', 'shop', 'orders')).toBe('SELECT * FROM `shop`.`orders` LIMIT 100;')
    expect(copy.rowsStatement('postgres', 'public', 'orders')).toBe('SELECT * FROM "public"."orders" LIMIT 100;')
    expect(copy.rowsStatement('mysql', 'we`ird', 'a`b')).toBe('SELECT * FROM `we``ird`.`a``b` LIMIT 100;')
    expect(copy.rowsStatement('postgres', 'S', 'we"ird')).toBe('SELECT * FROM "S"."we""ird" LIMIT 100;')
  })

  it('names the four formats', () => {
    expect([...copy.FORMATS]).toEqual(['tsv', 'csv', 'json', 'insert'])
  })
})

describe('around the clipboard call', () => {
  it('asks for one more press once loading took past the gesture window', () => {
    expect(copy.pressAgain(1000, 5000)).toBe(false)
    expect(copy.pressAgain(1000, 6000)).toBe(true)
  })
  it('measures the call as the bridge does: { text } as JSON', () => {
    expect(copy.callSize('ab')).toBe(JSON.stringify({ text: 'ab' }).length)
    expect(copy.callSize(`a${TAB}b${NL}"`)).toBe(JSON.stringify({ text: `a${TAB}b${NL}"` }).length)
    expect(copy.CLIPBOARD_MAX).toBe(10 * 1024 * 1024)
  })
})

describe('loading the whole values a copy needs', () => {
  // A fake clock: sleep moves it on, each load is stamped with it
  const rig = (still = () => true) => {
    let now = 0
    const at: number[] = []
    const progress: Array<[number, number]> = []
    const o = {
      load: async (need: { col: number }) => {
        at.push(now)
        return `v${need.col}`
      },
      sleep: async (ms: number) => {
        now += ms
      },
      gap: 80,
      still,
      progress: (done: number, total: number) => progress.push([done, total])
    }
    return { o, at, progress }
  }

  it('loads one value after another, a gap apart, under Astera’s call limit', async () => {
    const { o, at, progress } = rig()
    const r = await copy.loadValues([{ col: 0 }, { col: 1 }, { col: 2 }], o)
    expect(r).toEqual({ ok: true, values: ['v0', 'v1', 'v2'] })
    expect(at).toEqual([0, 80, 160])
    expect(progress).toEqual([
      [0, 3],
      [1, 3],
      [2, 3]
    ])
  })

  it('stops as soon as the result it copies from is no longer the one shown', async () => {
    let shown = true
    const { o, at } = rig(() => shown)
    o.load = async (need: { col: number }) => {
      at.push(need.col)
      shown = false
      return 'x'
    }
    expect(await copy.loadValues([{ col: 0 }, { col: 1 }], o)).toEqual({ ok: false })
    expect(at).toEqual([0])
  })

  it('loads nothing when nothing is needed', async () => {
    const { o, at } = rig()
    expect(await copy.loadValues([], o)).toEqual({ ok: true, values: [] })
    expect(at).toEqual([])
  })
})
