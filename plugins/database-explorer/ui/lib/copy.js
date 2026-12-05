// Copying picked rows of a result (plugin panel theme design): which rows a click picks, the text of each format (a
// spreadsheet's tab-separated text, CSV, JSON, INSERT statements), and the size of the clipboard call, which the bridge
// measures as the call's JSON. DOM-free; panel.js loads whole values first and writes the text with
// window.astera.clipboard.writeText.
;(() => {
  const TAB = String.fromCharCode(9)
  const NL = String.fromCharCode(10)
  const CR = String.fromCharCode(13)
  const BACKSLASH = String.fromCharCode(92)
  /** The formats, in the order the menu lists them; the first is the default. */
  const FORMATS = /** @type {const} */ (['tsv', 'csv', 'json', 'insert'])
  /** The most the bridge takes for one clipboard call, as JSON (BROKER_LIMITS.payloadLarge). */
  const CLIPBOARD_MAX = 10 * 1024 * 1024
  /** The bridge's gesture window is 5 seconds; a copy whose loading took longer than this asks for one more press. */
  const PRESS_AGAIN_MS = 4500

  /**
   * The rows picked after a click on row `index`: a plain click picks only it, Ctrl toggles it, Shift adds the range
   * from `last` (the row clicked before). Answers the picked rows in order and the new `last`.
   * @param {number[]} picked
   * @param {number} index
   * @param {{ shift: boolean, ctrl: boolean }} mods
   * @param {number | null} last
   * @returns {{ picked: number[], last: number }}
   */
  function pick(picked, index, mods, last) {
    const set = new Set(picked)
    if (mods.shift && last !== null) {
      const [a, b] = last < index ? [last, index] : [index, last]
      for (let i = a; i <= b; i++) set.add(i)
    } else if (mods.shift || !mods.ctrl) {
      set.clear()
      set.add(index)
    } else if (set.has(index)) set.delete(index)
    else set.add(index)
    return { picked: [...set].sort((x, y) => x - y), last: index }
  }

  /** @param {'mysql' | 'postgres'} dialect @param {string} name */
  function quoteIdent(dialect, name) {
    const q = dialect === 'mysql' ? '`' : '"'
    return q + name.split(q).join(q + q) + q
  }

  /** A cell for a delimited format: wrapped in quotes, its quotes doubled, when it holds the delimiter, a quote, CR or LF. */
  function delimited(text, delimiter) {
    return text.includes(delimiter) || text.includes('"') || text.includes(NL) || text.includes(CR) ? '"' + text.split('"').join('""') + '"' : text
  }

  /** @typedef {{ kind: 'null' } | { kind: 'text', text: string } | { kind: 'hex', hex: string }} Value */

  /** A value as the delimited formats and JSON write it: NULL as null, bytes as 0x and their hex. */
  function plain(v) {
    if (v.kind === 'null') return null
    if (v.kind === 'hex') return '0x' + v.hex
    return v.text
  }

  /** A value as an INSERT writes it for the dialect. */
  function literal(v, dialect) {
    if (v.kind === 'null') return 'NULL'
    if (v.kind === 'hex') return dialect === 'mysql' ? "X'" + v.hex + "'" : "'" + BACKSLASH + 'x' + v.hex + "'"
    let text = v.text.split("'").join("''")
    // MySQL reads a backslash in a string as an escape unless NO_BACKSLASH_ESCAPES is set; PostgreSQL does not
    if (dialect === 'mysql') text = text.split(BACKSLASH).join(BACKSLASH + BACKSLASH)
    return "'" + text + "'"
  }

  /**
   * The text of `rows` under `columns` in `format`. An INSERT names `table`, or `table_name` when none is picked.
   * @param {string[]} columns
   * @param {Value[][]} rows
   * @param {'tsv' | 'csv' | 'json' | 'insert'} format
   * @param {{ dialect: 'mysql' | 'postgres', table: string | null }} o
   */
  function rowsText(columns, rows, format, o) {
    if (format === 'json') return JSON.stringify(rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, plain(r[i] ?? { kind: 'null' })]))), null, 2)
    if (format === 'insert') {
      const head = `INSERT INTO ${quoteIdent(o.dialect, o.table ?? 'table_name')} (${columns.map((c) => quoteIdent(o.dialect, c)).join(', ')}) VALUES`
      return [head, rows.map((r) => '  (' + columns.map((_, i) => literal(r[i] ?? { kind: 'null' }, o.dialect)).join(', ') + ')').join(',' + NL) + ';'].join(NL)
    }
    const d = format === 'tsv' ? TAB : ','
    const line = (cells) => cells.map((c) => delimited(c ?? '', d)).join(d)
    return [line(columns), ...rows.map((r) => line(columns.map((_, i) => plain(r[i] ?? { kind: 'null' }))))].join(NL)
  }

  /** Whether a copy whose loading started at `startedAt` must ask for one more press at `now` (the gesture is gone). */
  function pressAgain(startedAt, now) {
    return now - startedAt > PRESS_AGAIN_MS
  }

  /** The size of the clipboard call for `text`, as the bridge measures it: `{ text }` as JSON. */
  function callSize(text) {
    return JSON.stringify({ text }).length
  }

  ;(globalThis.databaseExplorer ??= {}).copy = { FORMATS, CLIPBOARD_MAX, pick, quoteIdent, rowsText, pressAgain, callSize }
})()
