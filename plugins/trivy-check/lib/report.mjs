// @ts-check
// Trivy's JSON report (schema 2) and how it is judged (batch D design §11): each finding with its vulnerability id,
// package, installed and fixed versions, severity and the file Trivy found it in; a finding counts against a Task only
// when the Task's base has no finding of the same vulnerability, package and file; the threshold; and the database's age.

export const SEVERITIES = ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']
const DAY_MS = 24 * 60 * 60 * 1000

/** @typedef {{ id: string, pkg: string, installed: string, fixed?: string, severity: string, target: string, title?: string }} Finding */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {Record<string, unknown>} o @param {string} k */
const text = (o, k) => (typeof o[k] === 'string' && o[k] !== '' ? /** @type {string} */ (o[k]) : undefined)

/**
 * The findings of a report, in Trivy's order; `ok: false` for what is not a schema 2 report.
 * @param {string} json
 * @returns {{ ok: true, findings: Finding[] } | { ok: false }}
 */
export function parseReport(json) {
  /** @type {unknown} */
  let v
  try {
    v = JSON.parse(json)
  } catch {
    return { ok: false }
  }
  if (!isObject(v) || v.SchemaVersion !== 2) return { ok: false }
  if (v.Results === null || v.Results === undefined) return { ok: true, findings: [] }
  if (!Array.isArray(v.Results)) return { ok: false }
  /** @type {Finding[]} */
  const findings = []
  for (const r of v.Results) {
    if (!isObject(r)) continue
    const target = text(r, 'Target') ?? ''
    for (const x of Array.isArray(r.Vulnerabilities) ? r.Vulnerabilities : []) {
      if (!isObject(x)) continue
      const id = text(x, 'VulnerabilityID')
      const pkg = text(x, 'PkgName')
      if (id === undefined || pkg === undefined) continue
      const severity = text(x, 'Severity')
      const fixed = text(x, 'FixedVersion')
      const title = text(x, 'Title')
      findings.push({
        id,
        pkg,
        installed: text(x, 'InstalledVersion') ?? '',
        ...(fixed ? { fixed } : {}),
        severity: severity !== undefined && SEVERITIES.includes(severity) ? severity : 'UNKNOWN',
        target,
        ...(title ? { title } : {})
      })
    }
  }
  return { ok: true, findings }
}

/**
 * A dependency file Trivy could not read, from its --debug output: Trivy skips such a file (a lockfile that does not
 * parse) and the scan passes, so this line is the only sign of it (measured with Trivy 0.77.0). A "Walk error" names the
 * file; an "Analysis error" (a Pipfile.lock, say) names it only in its reason. A package.json under node_modules is left
 * out: the npm analyzer reads those for licences only. Null for any other line. Trivy reads some files leniently (a
 * Gemfile.lock of garbage read as no gems, said nowhere): those this cannot see.
 * @param {string} line
 * @returns {{ file: string, why: string } | null}
 */
export function unreadOf(line) {
  const unquote = (/** @type {string} */ s) => s.replace(/\\(.)/g, '$1')
  const walk = /\tWalk error\t.*?file_path="((?:[^"\\]|\\.)*)"(?:.*?\berr="((?:[^"\\]|\\.)*)")?/.exec(line)
  if (walk) {
    const file = unquote(walk[1])
    if (/(^|[\\/])node_modules[\\/]/.test(file)) return null
    return { file, why: unquote(walk[2] ?? '') }
  }
  const analysis = /\bAnalysis error\t.*?\berr="((?:[^"\\]|\\.)*)"/.exec(line)
  if (!analysis) return null
  const why = unquote(analysis[1])
  const named = /\b(?:unable to parse|failed to parse) "?([^\s":]+)"?/.exec(why)
  return { file: named ? named[1] : 'a dependency file', why }
}

/** Whether a finding is at or above the threshold; UNKNOWN is below every threshold. @param {Finding} f @param {string} threshold */
export function atOrAbove(f, threshold) {
  const t = SEVERITIES.indexOf(threshold)
  return f.severity !== 'UNKNOWN' && t > 0 && SEVERITIES.indexOf(f.severity) >= t
}

/** @param {Finding} f */
const keyOf = (f) => `${f.id}|${f.pkg}|${f.target}`

/**
 * The folder's findings the base did not have (counted), and those it had (already), by vulnerability, package and
 * file: a Task that only moved a vulnerable package to another version of it brought nothing new.
 * @param {Finding[]} head
 * @param {Finding[]} base
 */
export function newSince(head, base) {
  const had = new Set(base.map(keyOf))
  return { counted: head.filter((f) => !had.has(keyOf(f))), already: head.filter((f) => had.has(keyOf(f))) }
}

/**
 * Whether the vulnerability database is too old to judge by: older than `days`, or not there.
 * @param {string | undefined} updatedAt
 * @param {number} nowMs
 * @param {number} days
 */
export function dbStale(updatedAt, nowMs, days) {
  if (typeof updatedAt !== 'string') return true
  const at = Date.parse(updatedAt)
  return !Number.isFinite(at) || nowMs - at > days * DAY_MS
}
