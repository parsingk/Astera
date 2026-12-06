// @ts-check
// Splitting a .sql file into statements (schema export and import design, "Splitting"), read as the `mysql` and `psql`
// clients read it, so a terminator inside a string, an identifier, a comment or a function body never ends a statement.
// Each statement keeps the line it starts on, for the approval card and for a failure. MySQL: strings '…' and "…"
// (backslash escapes, doubled quotes), identifiers `…`, comments `-- ` (dash, dash, then white space, a control
// character or the end), `#` and /* … */; an executable comment /*! … */ that the server runs (no version, or one up to
// the server's) is statement text, its content read as code, while MariaDB's /*M! … */ and one above the server's
// version are plain comments, as MySQL reads them; a DELIMITER line changes the terminator and is no statement.
// PostgreSQL: strings '…' (backslash literal), E'…' (backslash escapes), identifiers "…", dollar-quoted bodies
// $tag$ … $tag$ (the tag may hold letters past ASCII), comments -- and nested
// /* … */; a backslash outside them starts a psql command, kept apart as a meta to its line's end.

/**
 * @typedef {{ text: string, line: number, delimiter: string }} Statement
 * @typedef {{ line: number, why: 'unclosed-string' | 'unclosed-identifier' | 'unclosed-comment' | 'unclosed-dollar' }} Problem
 */

/** A character that can be part of a name: letters, digits, _ and $, and anything past ASCII. @param {string} c */
const isName = (c) => /[A-Za-z0-9_$]/.test(c) || c.charCodeAt(0) >= 0x80

/**
 * The PostgreSQL dollar quote opening at `i` (`$$` or `$tag$`, the tag a letter, `_` or anything past ASCII, then those
 * and digits, as PostgreSQL reads it), or null.
 * @param {string} text
 * @param {number} i
 */
export function dollarTag(text, i) {
  if (text[i] !== '$') return null
  let j = i + 1
  const ok = (/** @type {string | undefined} */ c, first = false) => c !== undefined && (/[A-Za-z_]/.test(c) || (!first && /[0-9]/.test(c)) || c.charCodeAt(0) >= 0x80)
  if (ok(text[j], true)) {
    j++
    while (ok(text[j])) j++
  }
  return text[j] === '$' ? text.slice(i, j + 1) : null
}

/**
 * Whether MySQL runs the comment opening at `i`: `/*!` with no version or a version up to the server's (`mysqlVersion`,
 * as 80413 for 8.4.13; with none known, every one). MariaDB's `/*M!` and a version above the server's are plain
 * comments to MySQL.
 * @param {string} text
 * @param {number} i
 * @param {number | undefined} mysqlVersion
 */
export function runsComment(text, i, mysqlVersion) {
  if (!text.startsWith('/*!', i)) return false
  const digits = /^[0-9]*/.exec(text.slice(i + 3, i + 9))?.[0] ?? ''
  return mysqlVersion === undefined || digits === '' || Number(digits) <= mysqlVersion
}

/**
 * @param {'mysql' | 'postgres'} kind
 * @param {string} text
 * @param {{ max?: number, mysqlVersion?: number }} [o] stop after `max` statements (`more` then says whether text was
 *   left); `mysqlVersion` decides which executable comments MySQL runs
 * @returns {{ statements: Statement[], metas: Array<{ text: string, line: number }>, problems: Problem[], more: boolean }}
 */
export function splitSql(kind, text, o = {}) {
  /** @type {Statement[]} */
  const statements = []
  /** @type {Array<{ text: string, line: number }>} */
  const metas = []
  /** @type {Problem[]} */
  const problems = []
  const n = text.length
  const mysql = kind === 'mysql'
  let delimiter = ';'
  let i = 0
  let line = 1
  /** Where the statement being read starts (its first character that is no comment), -1 for none yet. */
  let start = -1
  let startLine = 0
  /** Inside a MySQL executable comment: its content is code, and its `*` `/` closes it. */
  let inExec = false
  let execLine = 0

  /** Moves to `to`, counting the lines passed (`\r\n` once, a lone `\r` once). @param {number} to */
  const moveTo = (to) => {
    for (; i < to && i < n; i++) {
      const c = text[i]
      if (c === '\n') line++
      else if (c === '\r' && text[i + 1] !== '\n') line++
    }
  }
  /** Where the line holding `at` ends (its `\r` or `\n`, or the end). @param {number} at */
  const lineEnd = (at) => {
    let j = at
    while (j < n && text[j] !== '\n' && text[j] !== '\r') j++
    return j
  }
  /** Whether only white space comes before `at` on its line. @param {number} at */
  const atLineStart = (at) => {
    let j = at - 1
    while (j >= 0 && text[j] !== '\n' && text[j] !== '\r' && /\s/.test(text[j])) j--
    return j < 0 || text[j] === '\n' || text[j] === '\r'
  }
  const begin = () => {
    if (start < 0) {
      start = i
      startLine = line
    }
  }
  /** @param {number} end */
  const push = (end) => {
    if (start >= 0) {
      const t = text.slice(start, end).trim()
      if (t !== '') statements.push({ text: t, line: startLine, delimiter })
    }
    start = -1
  }
  /**
   * Past a quoted run opening at `i` with `quote`; doubled quotes stay inside, and a backslash escapes the next
   * character when `backslash`. Answers false when it never closes.
   * @param {string} quote
   * @param {boolean} backslash
   * @param {number} skip characters before the quote (E of E'…')
   */
  const quoted = (quote, backslash, skip = 0) => {
    let j = i + skip + 1
    while (j < n) {
      const c = text[j]
      if (backslash && c === '\\') j += 2
      else if (c === quote) {
        if (text[j + 1] === quote) j += 2
        else {
          moveTo(j + 1)
          return true
        }
      } else j++
    }
    return false
  }
  /** @param {Problem['why']} why @param {number} at */
  const fail = (why, at) => {
    problems.push({ why, line: at })
    moveTo(n)
  }

  while (i < n) {
    const c = text[i]
    if (/\s/.test(c)) {
      moveTo(i + 1)
      continue
    }
    const here = line
    // A line comment: to the line's end, the line break left for the next turn
    // eslint-disable-next-line no-control-regex
    if ((c === '-' && text[i + 1] === '-' && (!mysql || i + 2 >= n || /[\s\x00-\x1f]/.test(text[i + 2]))) || (mysql && c === '#')) {
      moveTo(lineEnd(i))
      continue
    }
    if (mysql && inExec && c === '*' && text[i + 1] === '/') {
      inExec = false
      moveTo(i + 2)
      continue
    }
    if (c === '/' && text[i + 1] === '*') {
      if (mysql && !inExec && runsComment(text, i, o.mysqlVersion)) {
        begin()
        inExec = true
        execLine = here
        moveTo(i + 3)
        continue
      }
      // PostgreSQL nests block comments; MySQL ends one at the first */
      let depth = 0
      let j = i
      while (j < n) {
        if (text.startsWith('/*', j)) {
          depth = mysql ? 1 : depth + 1
          j += 2
        } else if (text.startsWith('*/', j)) {
          depth--
          j += 2
          if (depth === 0) break
        } else j++
      }
      if (depth !== 0) {
        fail('unclosed-comment', here)
        break
      }
      moveTo(j)
      continue
    }
    if (c === "'" || c === '"' || (mysql && c === '`')) {
      begin()
      if (!quoted(c, mysql && c !== '`')) {
        fail(c === "'" || (mysql && c === '"') ? 'unclosed-string' : 'unclosed-identifier', here)
        break
      }
      continue
    }
    if (!mysql && (c === 'E' || c === 'e') && text[i + 1] === "'" && (i === 0 || !isName(text[i - 1]))) {
      begin()
      if (!quoted("'", true, 1)) {
        fail('unclosed-string', here)
        break
      }
      continue
    }
    if (!mysql && c === '$' && (i === 0 || !isName(text[i - 1]))) {
      const tag = dollarTag(text, i)
      if (tag !== null) {
        begin()
        const close = text.indexOf(tag, i + tag.length)
        if (close < 0) {
          fail('unclosed-dollar', here)
          break
        }
        moveTo(close + tag.length)
        continue
      }
    }
    if (mysql && start < 0 && !inExec && /^delimiter[ \t]/i.test(text.slice(i, i + 10)) && atLineStart(i)) {
      const eol = lineEnd(i)
      const d = text.slice(i + 9, eol).trim().split(/\s+/)[0]
      if (d !== undefined && d !== '') delimiter = d
      moveTo(eol)
      continue
    }
    if (!mysql && c === '\\') {
      const eol = lineEnd(i)
      metas.push({ text: text.slice(i, eol).trim(), line: here })
      moveTo(eol)
      continue
    }
    if (mysql ? !inExec && text.startsWith(delimiter, i) : c === ';') {
      push(i)
      moveTo(i + (mysql ? delimiter.length : 1))
      if (o.max !== undefined && statements.length >= o.max) return { statements, metas, problems, more: text.slice(i).trim() !== '' }
      continue
    }
    begin()
    moveTo(i + 1)
  }
  if (inExec && problems.length === 0) problems.push({ why: 'unclosed-comment', line: execLine })
  push(n)
  return { statements, metas, problems, more: false }
}
