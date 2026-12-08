// @ts-check
// What the drivers and the server share (PE-05): errors without the password, the row cut, a statement's first word,
// and which statements PostgreSQL reads through a cursor, MySQL's read mode runs, and MySQL's write mode can roll back.

/**
 * A statement's first word, lowercased, past white space and comments: `--` to the line's end (for MySQL only when a
 * space or a control character follows, as MySQL reads it), `#` to the line's end for MySQL, and block comments
 * (nested for PostgreSQL). A comment MySQL or MariaDB runs (`/*!`, `/*M!`) or a hint (`/*+`) is not skipped: it reads as "/", never
 * as a word it could hide. "" for nothing, or a block comment left open; the character itself when no word starts there.
 * Words are matched only to refuse or to say more, never to let a statement past what the server itself holds.
 * @param {'mysql' | 'postgres'} kind
 * @param {string} sql
 */
export function firstWord(kind, sql) {
  let i = 0
  for (;;) {
    while (i < sql.length && /\s/.test(sql[i])) i++
    const rest = sql.slice(i)
    // eslint-disable-next-line no-control-regex
    const lineComment = kind === 'mysql' ? /^(?:--[\s\x00-\x1f]|#)/.test(rest) : rest.startsWith('--')
    if (lineComment) {
      const nl = sql.indexOf('\n', i)
      if (nl < 0) return ''
      i = nl + 1
      continue
    }
    // MySQL runs /*! … */ and MariaDB /*M! … */; /*+ … */ is a hint: none is skipped
    if (rest.startsWith('/*') && !(kind === 'mysql' && /^\/\*(?:[!+]|M!)/.test(rest))) {
      let depth = 0
      let j = i
      while (j < sql.length) {
        if (sql.startsWith('/*', j)) {
          depth = kind === 'postgres' ? depth + 1 : 1
          j += 2
        } else if (sql.startsWith('*/', j)) {
          depth--
          j += 2
          if (depth === 0) break
        } else j++
      }
      if (depth !== 0) return ''
      i = j
      continue
    }
    // A word read whole (`table2` is not `table`)
    const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(rest)
    return word !== null ? word[0].toLowerCase() : rest.slice(0, 1)
  }
}

/** A failure that is a statement's time limit: the server's own words, or a driver's that timed its own statement. */
const TIMEOUT_WORDS = /statement timeout|max_execution_time|maximum statement execution time|ran to its time limit/i
/** @param {string} message */
export const isTimeout = (message) => TIMEOUT_WORDS.test(message)

/** A statement PostgreSQL's DECLARE CURSOR takes: a query (SELECT, WITH, VALUES, TABLE, or one in parentheses). */
const CURSOR_WORDS = new Set(['select', 'with', 'values', 'table', '('])
/** @param {string} sql */
export const cursorable = (sql) => CURSOR_WORDS.has(firstWord('postgres', sql))

/** What MySQL's read mode runs: a statement that reads. MySQL commits before a schema change, a grant, a lock and the
 *  like, so its read-only transaction holds none of those, and anything else is refused before it is sent. */
export const MYSQL_READS = new Set(['select', 'with', 'show', 'describe', 'desc', 'explain', 'table', 'values', '('])
/** What MySQL's write mode runs in a transaction it can roll back: a statement that changes rows. Any other one is said
 *  to commit at once and runs without a transaction, no rollback offered. */
export const MYSQL_ROW_CHANGES = new Set(['insert', 'update', 'delete', 'replace', 'select', 'with', 'table', 'values', '('])

/**
 * The message with every occurrence of the password replaced, so no driver's words (some echo a connection string)
 * carry it into an answer or a log.
 * @param {string} message
 * @param {string | undefined} password
 */
export function scrub(message, password) {
  if (typeof password !== 'string' || password === '') return message
  return message.split(password).join('••••')
}

/**
 * A driver's failure as an Error of its words alone, the password removed: no driver object or profile attached.
 * @param {unknown} e
 * @param {string | undefined} password
 */
export function failure(e, password) {
  const message = e instanceof Error ? e.message : String(e)
  return new Error(scrub(message || 'the database refused without saying why', password))
}

/**
 * The rows kept of `maxRows` asked for: one more than are kept is asked, so a cut can be told.
 * @param {unknown[][]} rows
 * @param {number} maxRows
 */
export function cutRows(rows, maxRows) {
  const keep = maxRows - 1
  return rows.length > keep ? { rows: rows.slice(0, keep), cut: true } : { rows, cut: false }
}

/** @param {string} sql */
export const withoutTrailingSemicolons = (sql) => sql.replace(/[;\s]+$/, '')
