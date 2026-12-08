// @ts-check
// Results (PE-05 limits). A statement's rows are kept here, by result id, so the panel can page through them: each
// value as a cell (text, null, or binary by its size and hex), a cell kept up to CELL_MAX characters and a result up to
// RESULT_BYTES of cells (rows past that dropped, and said). A page carries at most PAGE_ROWS rows and PAGE_BYTES of JSON,
// each cell cut at CELL_SHOWN characters (further for a row that alone would not fit); the whole of one cell comes back
// in pieces of PIECE characters at most, each cut to fit one answer in bytes. Only the last
// results are kept: VIEW_KEPT a panel view and KEPT in all.

export const CELL_MAX = 1024 * 1024
export const CELL_SHOWN = 1000
export const PIECE = 40_000
export const PAGE_ROWS = 500
export const PAGE_BYTES = 48_000
export const RESULT_BYTES = 32 * 1024 * 1024
const VIEW_KEPT = 5
const KEPT = 10
/** How much of PAGE_BYTES a piece's text may take as JSON: the rest of its answer is a few dozen bytes. */
const PIECE_BYTES = PAGE_BYTES - 200
/** How far a row's cells are cut when that row alone would not fit a page. */
const SHOWN_STEPS = [CELL_SHOWN, 200, 50, 10, 0]

/** `text` cut to `n` characters, never ending on the first half of a surrogate pair. @param {string} text @param {number} n */
const sliceText = (text, n) => {
  const s = text.slice(0, n)
  return s.length > 0 && /[\uD800-\uDBFF]$/.test(s) ? s.slice(0, -1) : s
}

/** As much of `text` as fits PIECE_BYTES as JSON (Korean is 3 bytes a character, a control character 6), one character
 *  at least. @param {string} text */
function fitPiece(text) {
  let s = text
  for (;;) {
    const bytes = Buffer.byteLength(JSON.stringify(s))
    if (bytes <= PIECE_BYTES || s.length <= 1) return s
    s = sliceText(s, Math.max(1, Math.floor((s.length * PIECE_BYTES) / bytes) - 1))
  }
}

/**
 * A piece of a whole text from `offset` (at most PIECE characters, cut to fit one answer) and the text's length: a
 * cell's value, an exported file, an import's statements.
 * @param {string} whole
 * @param {unknown} offset
 */
export function textPiece(whole, offset) {
  const at = typeof offset === 'number' && Number.isInteger(offset) && offset >= 0 ? offset : 0
  return { text: fitPiece(sliceText(whole.slice(at), PIECE)), total: whole.length }
}

/** A value: its text, or for bytes their size and their hex (at most CELL_MAX characters of it); `clipped` when the
 *  value was longer than what is kept (plugin panel theme design: a copy then refuses rather than copy part of it).
 *  @typedef {{ text: string | null, binary?: number, hex?: string, clipped?: true }} Cell */
/** @typedef {{ columns: string[], rows: unknown[][], affectedRows: number | null, cut: boolean }} SqlResult */
/** @typedef {{ id: string, view: string, columns: string[], rows: Cell[][], cut: boolean, truncatedBytes: boolean }} Kept */

/**
 * A value as a cell: null as null, bytes by their size and hex, a date as ISO, an object as JSON, anything else as text.
 * @param {unknown} v
 * @returns {Cell}
 */
export function cellOf(v) {
  if (v === null || v === undefined) return { text: null }
  if (v instanceof Uint8Array) {
    const keep = Math.min(v.byteLength, CELL_MAX / 2)
    const hex = Buffer.from(v.buffer, v.byteOffset, keep).toString('hex')
    return keep < v.byteLength ? { text: null, binary: v.byteLength, hex, clipped: true } : { text: null, binary: v.byteLength, hex }
  }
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

/**
 * A cell as a page carries it: text cut at `shown` characters (said with `cut`), bytes by their size and, when their hex
 * fits `shown` characters, that hex (a longer one comes through `cell`), and `clipped` kept.
 * @param {Cell} c
 * @param {number} shown
 * @returns {Cell & { cut?: true }}
 */
function pageCell(c, shown) {
  const clipped = c.clipped ? { clipped: /** @type {const} */ (true) } : {}
  if (c.text === null) {
    if (c.binary === undefined) return { text: null }
    // A copy of rows with a short binary column (an id, a hash) then needs no call a value
    const hex = c.hex !== undefined && !c.clipped && c.hex.length <= shown ? { hex: c.hex } : {}
    return { text: null, binary: c.binary, ...hex, ...clipped }
  }
  if (c.text.length > shown) return { text: sliceText(c.text, shown), cut: /** @type {const} */ (true), ...clipped }
  return { text: c.text, ...clipped }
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
          return c.text !== null && c.text.length > CELL_MAX ? { text: c.text.slice(0, CELL_MAX), clipped: /** @type {const} */ (true) } : c
        })
        const n = row.reduce((m, c) => m + (c.text?.length ?? c.hex?.length ?? 0), 0)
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
        /** @param {number} shown */
        const cutAt = (shown) => r.rows[i].map((c) => pageCell(c, shown))
        let row = cutAt(CELL_SHOWN)
        let n = Buffer.byteLength(JSON.stringify(row)) + 1
        if (rows.length > 0 && bytes + n > PAGE_BYTES) break
        // A row that alone does not fit a page has its cells cut further: the whole value is still there to open
        for (const shown of SHOWN_STEPS.slice(1)) {
          if (bytes + n <= PAGE_BYTES) break
          row = cutAt(shown)
          n = Buffer.byteLength(JSON.stringify(row)) + 1
        }
        rows.push(row)
        bytes += n
      }
      const end = start + rows.length
      return { rows, next: end < r.rows.length ? end : null }
    },

    /**
     * A piece of one cell's whole text (its hex for bytes, said with `hex`) from `offset`, with its length and whether
     * the value was kept cut; null for no such cell, or a NULL.
     * @param {string} id
     * @param {number} row
     * @param {number} col
     * @param {number} offset
     * @returns {{ text: string, total: number, hex?: true, clipped?: true } | null}
     */
    cell(id, row, col, offset) {
      const c = kept.get(id)?.rows[row]?.[col]
      const whole = c === undefined ? null : c.text ?? c.hex ?? null
      if (c === undefined || whole === null) return null
      return {
        ...textPiece(whole, offset),
        ...(c.text === null ? { hex: /** @type {const} */ (true) } : {}),
        ...(c.clipped ? { clipped: /** @type {const} */ (true) } : {})
      }
    },

    /** @param {string} view */
    drop(view) {
      for (const r of [...kept.values()]) if (r.view === view) kept.delete(r.id)
    }
  }
}
