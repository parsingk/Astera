// The result grid's words (PE-05): NULL as NULL, binary by its size, a cell the Host code cut marked with …, the line
// above a result, and a key's TTL. A classic script with no DOM: tested in Node.
'use strict'
;(() => {
  const formatBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1048576).toFixed(1)} MiB`)

  /** A cell as the grid shows it, and what kind it is (for its style). */
  function formatCell(cell) {
    if (cell.text === null && typeof cell.binary === 'number') return { text: formatBytes(cell.binary), kind: 'binary' }
    if (cell.text === null) return { text: 'NULL', kind: 'null' }
    if (cell.cut) return { text: `${cell.text}…`, kind: 'cut' }
    return { text: cell.text, kind: 'text' }
  }

  /** The line above a result: how many rows, which of them this page shows when it is not all of them, and the time
   *  the statement took when it was measured (a Redis value's and a write's rows were not). */
  function resultLine(t, r) {
    const rows = r.offset === 0 && r.shown >= r.rowCount ? t('rowsCount', { rows: r.rowCount }) : t('rowsRange', { rows: r.rowCount, from: r.offset + 1, to: r.offset + r.shown })
    return typeof r.ms === 'number' ? `${rows} · ${t('elapsed', { ms: r.ms })}` : rows
  }

  /** A key's TTL in the unit that reads (seconds under 2 minutes, minutes under 2 hours, hours under 2 days, then days),
   *  rounded down so it never says more is left than is. */
  function ttlText(t, ttlMs) {
    if (ttlMs < 0) return t('ttlNone')
    const s = Math.floor(ttlMs / 1000)
    if (s < 120) return t('ttlLeft', { s })
    if (s < 7200) return t('ttlMinutes', { n: Math.floor(s / 60) })
    if (s < 172_800) return t('ttlHours', { n: Math.floor(s / 3600) })
    return t('ttlDays', { n: Math.floor(s / 86_400) })
  }

  /** The pause between two pieces of a whole value: Astera lets a panel make 20 calls a second, and a 1 MiB value is 27
   *  pieces, so they go at most 12 a second, leaving room for the panel's other calls. */
  const PIECE_GAP_MS = 80

  /** A whole cell read piece by piece: `piece(offset)` answers `{ text, total }` or throws, `progress(done, total)` is told
   *  after each piece, and `sleep(ms)` paces them. */
  async function loadWhole(piece, o) {
    let whole = ''
    for (let offset = 0; offset < o.max; ) {
      if (offset > 0) await o.sleep(PIECE_GAP_MS)
      const a = await piece(offset)
      whole += a.text
      offset += a.text.length
      o.progress?.(offset, a.total)
      if (a.text.length === 0 || offset >= a.total) break
    }
    return whole
  }

  ;(globalThis.databaseExplorer ??= {}).grid = { PIECE_GAP_MS, formatBytes, formatCell, resultLine, ttlText, loadWhole }
})()
