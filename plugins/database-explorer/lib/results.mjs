// @ts-check
// Results (PE-05 limits). A statement's rows are kept here, by result id, so the panel can page through them: each
// value as a cell (text, null, or binary by its size), a cell kept up to CELL_MAX characters and a result up to
// RESULT_BYTES of cells (rows past that dropped, and said). A page carries at most PAGE_ROWS rows and PAGE_BYTES of JSON,
// each cell cut at CELL_SHOWN characters; the whole of one cell comes back in pieces of PIECE characters. Only the last
// results are kept: VIEW_KEPT a panel view and KEPT in all.

export const CELL_MAX = 1024 * 1024
export const CELL_SHOWN = 1000
export const PIECE = 40_000
export const PAGE_ROWS = 500
export const PAGE_BYTES = 48_000
export const RESULT_BYTES = 32 * 1024 * 1024
const VIEW_KEPT = 5
const KEPT = 10

/** @typedef {{ text: string | null, binary?: number }} Cell */
/** @typedef {{ columns: string[], rows: unknown[][], affectedRows: number | null, cut: boolean }} SqlResult */
/** @typedef {{ id: string, view: string, columns: string[], rows: Cell[][], cut: boolean, truncatedBytes: boolean }} Kept */

/**
 * A value as a cell: null as null, bytes by their size, a date as ISO, an object as JSON, anything else as text.
 * @param {unknown} v
 * @returns {Cell}
 */
export function cellOf(v) {
  if (v === null || v === undefined) return { text: null }
  if (v instanceof Uint8Array) return { text: null, binary: v.byteLength }
  if (v instanceof Date) return { text: Number.isNaN(v.getTime()) ? String(v) : v.toISOString() }
  if (typeof v === 'object') {
    try {
      return { text: JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? String(x) : x)) }
    } catch {
      return { text: String(v) }
    }
  }
  return { text: String(v) }
}

/** @param {{ newId(): string }} deps */
export function createResults(deps) {
  /** @type {Map<string, Kept>} in the order they were kept */
  const kept = new Map()

  return {
    /**
     * Keeps a statement's result for `view`: its id, columns, how many rows were kept, and what was cut.
     * @param {string} view
     * @param {SqlResult} r
     */
    keep(view, r) {
      /** @type {Cell[][]} */
      const rows = []
      let bytes = 0
      let truncatedBytes = false
      for (const raw of r.rows) {
        const row = raw.map((v) => {
          const c = cellOf(v)
          return c.text !== null && c.text.length > CELL_MAX ? { text: c.text.slice(0, CELL_MAX) } : c
        })
        const n = row.reduce((m, c) => m + (c.text?.length ?? 0), 0)
        if (bytes + n > RESULT_BYTES) {
          truncatedBytes = true
          break
        }
        bytes += n
        rows.push(row)
      }
      const id = deps.newId()
      kept.set(id, { id, view, columns: r.columns, rows, cut: r.cut, truncatedBytes })
      // The last VIEW_KEPT of this view, and the last KEPT in all
      const ofView = [...kept.values()].filter((x) => x.view === view)
      for (const old of ofView.slice(0, Math.max(0, ofView.length - VIEW_KEPT))) kept.delete(old.id)
      while (kept.size > KEPT) kept.delete(/** @type {string} */ (kept.keys().next().value))
      return { id, columns: r.columns, rowCount: rows.length, cut: r.cut, truncatedBytes }
    },

    /**
     * Rows from `offset`, as many as fit a page, each cell cut at CELL_SHOWN characters.
     * @param {string} id
     * @param {number} offset
     * @returns {{ rows: Array<Array<Cell & { cut?: true }>>, next: number | null } | null}
     */
    page(id, offset) {
      const r = kept.get(id)
      if (r === undefined) return null
      const start = Number.isInteger(offset) && offset >= 0 ? offset : 0
      /** @type {Array<Array<Cell & { cut?: true }>>} */
      const rows = []
      let bytes = 2
      for (let i = start; i < r.rows.length && rows.length < PAGE_ROWS; i++) {
        const row = r.rows[i].map((c) => (c.text !== null && c.text.length > CELL_SHOWN ? { text: c.text.slice(0, CELL_SHOWN), cut: /** @type {const} */ (true) } : c))
        const n = Buffer.byteLength(JSON.stringify(row)) + 1
        if (rows.length > 0 && bytes + n > PAGE_BYTES) break
        rows.push(row)
        bytes += n
      }
      const end = start + rows.length
      return { rows, next: end < r.rows.length ? end : null }
    },

    /**
     * A piece of one cell's whole text from `offset`, with its length; null for no such cell, or one with no text.
     * @param {string} id
     * @param {number} row
     * @param {number} col
     * @param {number} offset
     * @returns {{ text: string, total: number } | null}
     */
    cell(id, row, col, offset) {
      const c = kept.get(id)?.rows[row]?.[col]
      if (c === undefined || c.text === null) return null
      const at = Number.isInteger(offset) && offset >= 0 ? offset : 0
      return { text: c.text.slice(at, at + PIECE), total: c.text.length }
    },

    /** @param {string} view */
    drop(view) {
      for (const r of [...kept.values()]) if (r.view === view) kept.delete(r.id)
    }
  }
}
