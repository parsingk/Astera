// Save for agent (PE-05): the Markdown file the panel shows before it writes it into the project, which is how an agent
// gets a database's shape: the selected table's schema, the last plan, and at most 50 rows of the current result, with
// values in columns whose name looks secret or personal masked. It never holds the host, the user or a password.
// A classic script with no DOM: tested in Node.
'use strict'
;(() => {
  const MASK = '••••'
  const MASKED = /pass|pwd|secret|token|key|hash|salt|email|phone/i
  const ROWS_MAX = 50
  const CELL_MAX = 200
  const KINDS = { mysql: 'MySQL', postgres: 'PostgreSQL', redis: 'Redis' }

  /** A fence longer than any backtick run in `text`, three at least. */
  function fenced(text) {
    const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
    const fence = '`'.repeat(Math.max(3, longest + 1))
    return `${fence}\n${text}\n${fence}`
  }

  /** A value in a Markdown table cell: pipes escaped, line ends as spaces, cut at 200 characters. */
  function cellText(v) {
    if (v === null || v === undefined) return 'NULL'
    const s = String(v).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')
    return s.length > CELL_MAX ? `${s.slice(0, CELL_MAX)}…` : s
  }

  function contextMarkdown(o) {
    const out = []
    const kind = KINDS[o.profile.kind] ?? o.profile.kind
    out.push(`# ${o.profile.name}`, '', `${kind}, database \`${o.profile.database}\`.`)
    if (o.schema && Array.isArray(o.schema.tables))
      for (const t of o.schema.tables) {
        out.push('', `## Table \`${t.name}\``, '', '| Column | Type | Null |', '|---|---|---|')
        for (const c of t.columns) out.push(`| ${cellText(c.name)} | ${cellText(c.type)} | ${cellText(c.nullable)} |`)
        if (Array.isArray(t.indexes) && t.indexes.length > 0) out.push('', 'Indexes:', ...t.indexes.map((i) => `- ${i}`))
      }
    if (typeof o.plan === 'string' && o.plan !== '') out.push('', '## Plan', '', fenced(o.plan))
    if (o.rows && Array.isArray(o.rows.columns)) {
      // The rows given are the page shown; `total` is the whole result's
      const total = typeof o.rows.total === 'number' ? o.rows.total : o.rows.rows.length
      const rows = o.rows.rows.slice(0, ROWS_MAX)
      const masked = o.rows.columns.map((c) => MASKED.test(c))
      out.push('', `## Rows (${rows.length} of ${total})`)
      if (masked.some(Boolean)) out.push('', `Values in ${o.rows.columns.filter((_, i) => masked[i]).map((c) => `\`${c}\``).join(', ')} are masked as ${MASK}.`)
      out.push('', `| ${o.rows.columns.map(cellText).join(' | ')} |`, `|${o.rows.columns.map(() => '---').join('|')}|`)
      for (const r of rows) out.push(`| ${r.map((v, i) => (masked[i] && v !== null ? MASK : cellText(v))).join(' | ')} |`)
    }
    return `${out.join('\n')}\n`
  }

  /** A plan's rows as text: PostgreSQL's one column as its lines; a table of them (MySQL's) with its column names first,
   *  tab-separated, NULL as nothing. A string literal in it (a PostgreSQL filter quotes the statement's values) is
   *  masked. */
  function planText(columns, rows) {
    const line = (r) => r.map((c) => (c === null ? '' : c)).join('\t')
    return [...(columns.length > 1 ? [columns.join('\t')] : []), ...rows.map(line)].join('\n').replace(/'(?:[^']|'')*'/g, `'${MASK}'`)
  }

  /** A page's cells as the file's values: text, null for NULL, and a binary cell by its size (never as NULL). */
  const cellValues = (rows, formatBytes) => rows.map((r) => r.map((c) => (c.text === null && typeof c.binary === 'number' ? `(binary, ${formatBytes(c.binary)})` : c.text)))

  ;(globalThis.databaseExplorer ??= {}).context = { MASK, MASKED, contextMarkdown, planText, cellValues }
})()
