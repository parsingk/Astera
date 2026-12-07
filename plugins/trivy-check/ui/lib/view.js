// Trivy Security Scanner's panel models (batch D design §12): the database's age in words, the findings counted by
// severity worst first, what a scan means for a completion check, why an ignore entry is or is not honoured, and a
// refusal in words. A classic script with no DOM: tested in Node (test/view.test.ts).
'use strict'
;(() => {
  const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN']
  const ORDER = ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']
  const DAY = 24 * 60 * 60 * 1000
  const ADVISORY = 'GHSA-69fq-xp46-6x23'

  /** The database's age: today or how many days ago, a warning past the limit or with none. */
  function dbAge(db, now, t) {
    if (!db) return { text: t('dbNone'), tone: 'warn' }
    const days = Math.floor((now - Date.parse(db.updatedAt)) / DAY)
    return { text: days <= 0 ? t('dbToday') : t('dbDaysAgo', { n: days }), tone: db.stale ? 'warn' : 'ok' }
  }

  /** How many findings of each severity, the worst first, a severity with none left out. */
  function severityCounts(findings) {
    const counts = new Map()
    for (const f of findings) counts.set(f.severity, (counts.get(f.severity) ?? 0) + 1)
    return SEVERITIES.filter((s) => counts.has(s)).map((s) => [s, counts.get(s)])
  }

  /** Whether a finding is at or above the threshold; UNKNOWN is below every one. */
  const atOrAbove = (f, threshold) => f.severity !== 'UNKNOWN' && ORDER.indexOf(f.severity) >= ORDER.indexOf(threshold)

  /** What a scan means for a completion check: compared with the last commit, the new ones that would fail; else the
   *  whole folder's count at or above the threshold. */
  function verdict(scan, t) {
    if (scan.compared) {
      const n = scan.findings.filter((f) => f.isNew && atOrAbove(f, scan.threshold)).length
      return n > 0 ? t('verdictNew', { n, threshold: scan.threshold }) : t('verdictNoneNew', { threshold: scan.threshold })
    }
    return t('verdictWhole', { n: scan.findings.filter((f) => atOrAbove(f, scan.threshold)).length, threshold: scan.threshold })
  }

  const IGNORE_KEYS = { honoured: 'igHonoured', unjustified: 'igUnjustified', expired: 'igExpired', added: 'igAdded', noBase: 'igNoBase' }
  /** Why an ignore entry is or is not honoured. */
  const ignoreReason = (status, t) => t(IGNORE_KEYS[status] ?? 'igUnjustified')

  const PROBLEM_KEYS = { missing: 'pMissing', compromised: 'pCompromised', tooOld: 'pTooOld', unreadable: 'pUnreadable', busy: 'pBusy', stale: 'pStale', noDb: 'pNoDb', 'no-project': 'noProject' }
  /** A refusal code in the panel's words, anything else as it came. */
  function problemText(code, params, t) {
    const key = PROBLEM_KEYS[code]
    return key ? t(key, { ...params, advisory: ADVISORY }) : t('problem', { detail: String(code) })
  }

  ;(globalThis.trivy ??= {}).view = { dbAge, severityCounts, verdict, ignoreReason, problemText, atOrAbove }
})()
