// @ts-check
// What the three drivers share (PE-05): errors without the password, the row cut, and which statements PostgreSQL reads
// through a cursor.

/** A statement PostgreSQL's DECLARE CURSOR takes: a query (SELECT, WITH, VALUES, TABLE, or one in parentheses). */
export const CURSORABLE = /^\s*(?:select|with|values|table|\()/i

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
