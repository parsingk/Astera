// Where the page is drawn and what it draws there (plugin results in tabs). The sidebar holds what a person picks from:
// the connections, the schema, what agents did. A table's rows, its structure, a new table, a database's settings, a
// statement, an export, an import, a Redis's keys and a write an agent asked for each open as a workbench tab of this
// panel (`panels.open`), which hands the page back what it is for. The panel's own tab, and an Astera older than 1.5.12 (whose context says no view), draw it all side by side.
// A classic script with no DOM: tested in Node.
'use strict'
;(() => {
  /** What Astera keeps of a tab is at most 16 KiB of JSON (PANEL_TAB_LIMITS): some of it is left for the names. */
  const KEPT_MAX = 15 * 1024
  const isText = (v) => typeof v === 'string' && v !== ''
  /** What each kind of tab must say beside its connection. */
  const NEEDS = {
    table: (d) => isText(d.database) && isText(d.table),
    query: (d) => Number.isInteger(d.n),
    export: (d) => isText(d.database),
    import: () => true,
    redis: () => true,
    agent: (d) => isText(d.request),
    structure: (d) => isText(d.database) && isText(d.table),
    newtable: (d) => isText(d.database) && isText(d.id),
    database: (d) => isText(d.database)
  }
  const STRUCTURES = ['structure', 'newtable', 'database']
  /** The kinds whose key names their database, and their table. */
  const BY_DATABASE = ['table', 'export', ...STRUCTURES]
  const BY_TABLE = ['table', 'structure']

  /** The view this page is in, `side`, `tab` (with what the tab is for) or `both`, from window.astera.context(). */
  function placeOf(ctx) {
    if (ctx && ctx.view === 'sidebar') return { view: 'side', what: null }
    const d = ctx && ctx.view === 'tab' && ctx.tab ? ctx.tab.data : null
    if (d !== null && typeof d === 'object' && Object.hasOwn(NEEDS, d.kind) && isText(d.profileId) && NEEDS[d.kind](d)) return { view: 'tab', what: d }
    return { view: 'both', what: null }
  }

  /** The parts a view draws for a connection of `dbKind` (null with none picked): the schema list, the statement box, the
   *  Redis keys, the structure editor, and what the sidebar's button opens. */
  function parts(place, dbKind) {
    const kind = place.view === 'tab' ? place.what.kind : null
    const sql = dbKind !== null && dbKind !== 'redis'
    const both = place.view === 'both'
    return {
      schema: sql && place.view !== 'tab',
      sql: sql && (both || kind === 'table' || kind === 'query'),
      redis: dbKind === 'redis' && (both || kind === 'redis'),
      structure: sql && STRUCTURES.includes(kind),
      open: place.view !== 'side' || dbKind === null ? null : sql ? 'query' : 'redis'
    }
  }

  /** 53 bits of `text` as 14 hex digits (cyrb53): a table's names have any length and any character, a tab's key has not. */
  function hash(text) {
    let a = 0xdeadbeef
    let b = 0x41c6ce57
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      a = Math.imul(a ^ c, 2654435761)
      b = Math.imul(b ^ c, 1597334677)
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16).padStart(14, '0')
  }
  /** The key a tab is opened under: the same thing opened again comes back to its tab. */
  const keyOf = (what) =>
    `${what.kind}:${what.profileId}:${hash(JSON.stringify([BY_DATABASE.includes(what.kind) ? what.database : '', BY_TABLE.includes(what.kind) ? what.table : '', what.request ?? '', what.id ?? '']))}`

  /** What the tab keeps for the next start: what it is for, with the statement in its box when that is not the one the tab
   *  starts with (`first`). `long` says the statement was too long to keep. */
  function kept(what, sql, first) {
    const { sql: _sql, long: _long, ...rest } = what
    if (sql === first) return rest
    return JSON.stringify(sql).length > KEPT_MAX - JSON.stringify(rest).length ? { ...rest, long: true } : { ...rest, sql }
  }

  /** What a structure's tab keeps: its draft (the changes, and the revision they were made on), or `long` for one too long. */
  function keptDraft(what, draft) {
    const { draft: _draft, long: _long, drop: _drop, ...rest } = what
    if (draft === null) return rest
    return JSON.stringify(draft).length > KEPT_MAX - JSON.stringify(rest).length ? { ...rest, long: true } : { ...rest, draft }
  }

  ;(globalThis.databaseExplorer ??= {}).tabs = { placeOf, parts, keyOf, kept, keptDraft }
})()
