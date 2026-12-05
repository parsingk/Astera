// The result grid's words (PE-05): NULL as NULL, binary by its size, a cell the Host code cut marked with …, and a page
// copied as tab-separated text. A classic script with no DOM: tested in Node.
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

  /** A page as tab-separated text: a header line, NULL as NULL, binary as nothing, tabs and line ends escaped. */
  function toTsv(columns, rows) {
    const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\r?\n/g, '\\n')
    const cell = (c) => (c.text === null ? (typeof c.binary === 'number' ? '' : 'NULL') : esc(c.text))
    return [columns.map(esc).join('\t'), ...rows.map((r) => r.map(cell).join('\t'))].join('\n') + '\n'
  }

  ;(globalThis.databaseExplorer ??= {}).grid = { formatBytes, formatCell, toTsv }
})()
