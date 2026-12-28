// Plugin results in tabs: the sidebar picks, and a table's rows, a statement, an export, an import, a Redis's keys and an
// agent's request each open as a workbench tab of the panel. What a tab is for, the key it is kept under and what the
// page draws where are decided here, with no DOM.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { tabs } = loadUi(['lib/tabs.js'])
const ID = 'a1b2c3d4e5f60718'
const orders = { kind: 'table', profileId: ID, database: 'shop', table: 'orders' }

describe('where the page is drawn', () => {
  it('reads the sidebar, a tab opened for one thing, and the whole panel', () => {
    expect(tabs.placeOf({ view: 'sidebar' })).toEqual({ view: 'side', what: null })
    expect(tabs.placeOf({ view: 'tab', tab: { key: 'k', data: orders } })).toEqual({ view: 'tab', what: orders })
    expect(tabs.placeOf({ view: 'tab' })).toEqual({ view: 'both', what: null })
  })

  it('draws the whole panel on an Astera that does not say, and for a tab it cannot read', () => {
    for (const ctx of [undefined, null, {}, { view: 'tab', tab: { key: 'k' } }, { view: 'tab', tab: { key: 'k', data: { kind: 'table', profileId: ID } } }, { view: 'tab', tab: { key: 'k', data: { kind: 'drop', profileId: ID } } }, { view: 'tab', tab: { key: 'k', data: { ...orders, profileId: 7 } } }])
      expect(tabs.placeOf(ctx), JSON.stringify(ctx)).toEqual({ view: 'both', what: null })
  })

  it('keeps what each kind of tab needs', () => {
    for (const what of [{ kind: 'query', profileId: ID, n: 3, sql: 'SELECT 1' }, { kind: 'export', profileId: ID, database: 'shop' }, { kind: 'export', profileId: ID, database: 'shop', table: 'orders' }, { kind: 'import', profileId: ID, database: 'shop' }, { kind: 'import', profileId: ID }, { kind: 'redis', profileId: ID }, { kind: 'agent', profileId: ID, request: 'r1' }])
      expect(tabs.placeOf({ view: 'tab', tab: { key: 'k', data: what } }).what, what.kind).toEqual(what)
  })
})

describe('the parts each view draws', () => {
  const tab = (what: object) => ({ view: 'tab', what })
  it('draws the list in the sidebar, the statement in a table’s or a statement’s tab, and both in the whole panel', () => {
    expect(tabs.parts({ view: 'side', what: null }, 'mysql')).toMatchObject({ schema: true, sql: false, redis: false, open: 'query' })
    expect(tabs.parts({ view: 'side', what: null }, 'redis')).toMatchObject({ schema: false, sql: false, redis: false, open: 'redis' })
    expect(tabs.parts({ view: 'side', what: null }, null)).toMatchObject({ schema: false, sql: false, redis: false, open: null })
    expect(tabs.parts({ view: 'both', what: null }, 'postgres')).toMatchObject({ schema: true, sql: true, redis: false, open: null })
    expect(tabs.parts({ view: 'both', what: null }, 'redis')).toMatchObject({ schema: false, sql: false, redis: true, open: null })
    expect(tabs.parts(tab(orders), 'mysql')).toMatchObject({ schema: false, sql: true, redis: false, open: null })
    expect(tabs.parts(tab({ kind: 'query', profileId: ID, n: 1 }), 'mysql').sql).toBe(true)
    for (const kind of ['export', 'import', 'agent']) expect(tabs.parts(tab({ kind, profileId: ID }), 'mysql'), kind).toMatchObject({ schema: false, sql: false, redis: false })
    expect(tabs.parts(tab({ kind: 'redis', profileId: ID }), 'redis').redis).toBe(true)
  })
})

describe('a tab’s key', () => {
  it('is one for each table, export and import, and for each statement its own', () => {
    expect(tabs.keyOf(orders)).toBe(tabs.keyOf({ ...orders, sql: 'SELECT 2' }))
    const keys = [orders, { ...orders, table: 'users' }, { ...orders, database: 'shop2' }, { ...orders, profileId: 'ffffffffffffffff' }, { kind: 'export', profileId: ID, database: 'shop' }, { kind: 'import', profileId: ID }, { kind: 'redis', profileId: ID }, { kind: 'agent', profileId: ID, request: 'r1' }, { kind: 'agent', profileId: ID, request: 'r2' }, { kind: 'query', profileId: ID, n: 1, id: 'x1' }, { kind: 'query', profileId: ID, n: 1, id: 'x2' }].map(tabs.keyOf)
    expect(new Set(keys).size).toBe(keys.length)
    // Another table of the database opens the same export
    expect(tabs.keyOf({ kind: 'export', profileId: ID, database: 'shop', table: 'orders' })).toBe(tabs.keyOf({ kind: 'export', profileId: ID, database: 'shop' }))
  })

  it('tells a dot in a name from the one between two names, and fits whatever the names are', () => {
    expect(tabs.keyOf({ ...orders, database: 'a.b', table: 'c' })).not.toBe(tabs.keyOf({ ...orders, database: 'a', table: 'b.c' }))
    const long = tabs.keyOf({ ...orders, database: '데'.repeat(128), table: `이\n${'름'.repeat(128)}` })
    expect(long.length).toBeLessThanOrEqual(128)
    expect(long).toMatch(/^[a-z0-9:]+$/)
  })
})

describe('what a tab keeps of its statement', () => {
  it('keeps the statement the person wrote, and for a table only one they changed', () => {
    const first = 'SELECT * FROM `shop`.`orders` LIMIT 100;'
    expect(tabs.kept({ kind: 'query', profileId: ID, n: 1 }, 'SELECT 1', '')).toEqual({ kind: 'query', profileId: ID, n: 1, sql: 'SELECT 1' })
    expect(tabs.kept(orders, first, first)).toEqual(orders)
    expect(tabs.kept(orders, 'SELECT 2', first)).toEqual({ ...orders, sql: 'SELECT 2' })
    expect(tabs.kept({ ...orders, sql: 'SELECT 2' }, first, first)).toEqual(orders)
  })

  it('says a statement too long to keep was not kept', () => {
    const what = { kind: 'query', profileId: ID, n: 1 }
    expect(tabs.kept(what, 'x'.repeat(20_000), '')).toEqual({ ...what, long: true })
    expect(tabs.kept({ ...what, long: true }, 'SELECT 1', '')).toEqual({ ...what, sql: 'SELECT 1' })
    // Measured as JSON: a quote and a line break take two characters there
    expect(tabs.kept(what, '"\n'.repeat(5000), '')).toEqual({ ...what, long: true })
  })
})

// Structure editor design: a table's structure, a new table and a MySQL database's settings each in a tab of its own
describe('a structure’s tab', () => {
  const orders = { kind: 'structure', profileId: ID, database: 'shop', table: 'orders' }
  const fresh = { kind: 'newtable', profileId: ID, database: 'shop', id: 'x1' }
  const settings = { kind: 'database', profileId: ID, database: 'shop' }

  it('keeps what it needs, and is not read without it', () => {
    for (const what of [orders, { ...orders, draft: { revision: 'r', changes: {} } }, fresh, settings]) expect(tabs.placeOf({ view: 'tab', tab: { key: 'k', data: what } }).what, what.kind).toEqual(what)
    for (const what of [{ ...orders, table: undefined }, { ...fresh, id: '' }, { ...settings, database: undefined }]) expect(tabs.placeOf({ view: 'tab', tab: { key: 'k', data: what } }).view, what.kind).toBe('both')
  })

  it('draws only that', () => {
    for (const what of [orders, fresh, settings]) expect(tabs.parts({ view: 'tab', what }, 'mysql'), what.kind).toEqual({ schema: false, sql: false, redis: false, structure: true, open: null })
    expect(tabs.parts({ view: 'both', what: null }, 'mysql').structure).toBe(false)
    expect(tabs.parts({ view: 'tab', what: { ...orders, kind: 'table' } }, 'mysql').structure).toBe(false)
    expect(tabs.parts({ view: 'tab', what: orders }, null).structure).toBe(false)
  })

  it('has a key of its own beside the rows’, whatever it keeps, and each new table one', () => {
    const keys = [orders, { ...orders, kind: 'table' }, { ...orders, table: 'users' }, { ...orders, database: 'b' }, fresh, { ...fresh, id: 'x2' }, settings, { ...settings, database: 'b' }].map(tabs.keyOf)
    expect(new Set(keys).size).toBe(keys.length)
    expect(tabs.keyOf({ ...orders, drop: true, draft: { revision: 'r', changes: {} } })).toBe(tabs.keyOf(orders))
  })

  it('keeps its draft, says one too long was not kept, and lets go of one taken back', () => {
    const draft = { revision: 'r1', changes: { table: { name: 'orders2' } } }
    expect(tabs.keptDraft({ ...orders, long: true, drop: true }, draft)).toEqual({ ...orders, draft })
    expect(tabs.keptDraft({ ...orders, draft }, null)).toEqual(orders)
    expect(tabs.keptDraft(orders, { revision: 'r1', changes: { table: { comment: 'x'.repeat(20_000) } } })).toEqual({ ...orders, long: true })
  })
})
