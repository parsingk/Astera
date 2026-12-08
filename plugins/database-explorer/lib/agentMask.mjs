// @ts-check
// What an agent's read masks (plugin agent tools design §6): values in columns whose name looks secret or personal, by
// the rule the panel's Save for agent masks with (ui/lib/context.js; a test holds the two the same). A null stays null.

export const MASK = '••••'
export const MASKED = /pass|pwd|secret|token|key|hash|salt|email|phone/i

/**
 * The rows with masked columns' values replaced, and the names of the columns masked.
 * @param {string[]} columns
 * @param {unknown[][]} rows
 * @returns {{ rows: unknown[][], masked: string[] }}
 */
export function maskRows(columns, rows) {
  const masked = columns.map((c) => MASKED.test(c))
  return {
    rows: rows.map((r) => r.map((v, i) => (masked[i] && v !== null ? MASK : v))),
    masked: columns.filter((_, i) => masked[i])
  }
}
