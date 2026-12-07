// @ts-check
// The completion check (batch D design §11). The person's Trivy, found and version gated, against a vulnerability
// database not older than the limit (the check never downloads anything: --skip-db-update, --offline-scan). The Task's
// folder is scanned for vulnerable dependencies; when the Task's base commit is recorded, that commit is exported to a
// temporary folder and scanned the same way, and a finding counts only when the base had no finding of the same
// vulnerability, package and file. Passed when nothing counted is at or above the threshold; failed with up to 20 findings
// when something is; unknown whenever it cannot tell (no Trivy, a refused one, an old or missing database, a scan that
// failed, timed out or was cancelled); error when the folder cannot be read. Ignore entries count only from the base's
// committed .trivyignore.yaml, with a statement and an expiry not passed, handed to both scans as a temporary file.
// The temporary folders are removed in any case. No `revision`: the scan is of the folder as it is.
import path from 'node:path'
import { ADVISORY, TRIVY_MIN, parseVersion, versionProblem } from './trivy.mjs'
import { SEVERITIES, atOrAbove, dbStale, newSince, parseReport } from './report.mjs'
import { judgeIgnores, parseIgnoreYaml, writeIgnoreYaml } from './ignore.mjs'
import { dirtyOf, exportCommit, fileAtCommit, headOf } from './git.mjs'

export const VERSION_TIMEOUT_MS = 30_000
/** One scan: two of them fit a check round's 30 minutes with the export beside them. */
export const SCAN_TIMEOUT_MS = 12 * 60_000
export const DIAGNOSTICS_MAX = 20
const SUMMARY_MAX = 1000
const IGNORE_FILE = '.trivyignore.yaml'
const THRESHOLDS = SEVERITIES.slice(1)

/** @typedef {import('./process.mjs').Runner} Runner */
/** @typedef {import('./report.mjs').Finding} Finding */
/** @typedef {import('@astera-app/plugin-sdk').CompletionCheckInput} CompletionCheckInput */
/** @typedef {import('@astera-app/plugin-sdk').CompletionCheckResult} CompletionCheckResult */

/**
 * @typedef {{
 *   settings: Record<string, unknown>,
 *   findTrivy: (setting: string | undefined) => string | null,
 *   trivy: (program: string) => Runner,
 *   git: Runner,
 *   tar: Runner,
 *   now: () => number,
 *   tmpdir: () => Promise<string>,
 *   rm: (dir: string) => Promise<void>,
 *   writeFile: (p: string, text: string) => Promise<void>,
 *   readFile: (p: string) => Promise<string | null>,
 *   isFolder: (p: string) => Promise<boolean>,
 *   signal?: AbortSignal
 * }} CheckDeps
 */

/** The threshold and the database's age limit the person set, each within what it can be. @param {Record<string, unknown>} s */
export function settingsOf(s) {
  const threshold = typeof s.threshold === 'string' && THRESHOLDS.includes(s.threshold) ? s.threshold : 'HIGH'
  const raw = typeof s.staleDays === 'number' && Number.isFinite(s.staleDays) ? Math.round(s.staleDays) : 7
  return { threshold, staleDays: Math.min(30, Math.max(1, raw)), trivyPath: typeof s.trivyPath === 'string' ? s.trivyPath : undefined }
}

/** @param {string} s */
const cut = (s) => (s.length <= SUMMARY_MAX ? s : `${s.slice(0, SUMMARY_MAX - 1)}…`)
/** @param {string} summary @returns {CompletionCheckResult} */
const unknown = (summary) => ({ status: 'unknown', summary: cut(summary) })

class Stop extends Error {
  /** @param {CompletionCheckResult} result */
  constructor(result) {
    super(result.summary)
    this.result = result
  }
}

/**
 * One scan of `folder` with the honoured ignore entries in `ignorefile`.
 * @param {Runner} trivy @param {string} folder @param {string} ignorefile @param {string} which @param {AbortSignal | undefined} signal
 * @returns {Promise<Finding[]>}
 */
async function scan(trivy, folder, ignorefile, which, signal) {
  const args = ['fs', '--scanners', 'vuln', '--format', 'json', '--skip-db-update', '--skip-java-db-update', '--offline-scan', '--quiet', '--ignorefile', ignorefile, folder]
  const r = await trivy.run(args, { timeoutMs: SCAN_TIMEOUT_MS, ...(signal ? { signal } : {}) })
  if (r.failure === 'cancelled' || signal?.aborted) throw new Stop(unknown('The check was cancelled.'))
  if (r.failure === 'timeout') throw new Stop(unknown(`Trivy's scan of ${which} timed out after ${SCAN_TIMEOUT_MS / 60_000} minutes and was stopped.`))
  if (r.code !== 0) {
    const why = (r.detail ?? r.stderr).trim().split('\n').slice(-3).join(' ').slice(0, 400)
    throw new Stop(unknown(`Trivy's scan of ${which} failed${why ? `: ${why}` : ` (exit ${r.code})`}.`))
  }
  const report = parseReport(r.stdout)
  if (!report.ok) throw new Stop(unknown(`Trivy's scan of ${which} gave no report this check can read.`))
  return report.findings
}

/** @param {Finding} f */
const lineOf = (f) => `${f.severity} ${f.id} ${f.pkg} ${f.installed} → ${f.fixed ?? 'no fix'}`

/**
 * @param {CompletionCheckInput} input
 * @param {CheckDeps} d
 * @returns {Promise<CompletionCheckResult>}
 */
export async function runTrivyCheck(input, d) {
  const s = settingsOf(d.settings)
  const root = input.workspace.root
  const program = d.findTrivy(s.trivyPath)
  if (program === null)
    return unknown(s.trivyPath ? `Trivy was not found at ${s.trivyPath} (the plugin's Trivy setting): set the path of the trivy program, or clear it to use trivy on PATH.` : 'Trivy was not found on PATH: install Trivy, or set its path in the plugin\'s Trivy setting.')
  const trivy = d.trivy(program)
  const v = await trivy.run(['version', '--format', 'json'], { timeoutMs: VERSION_TIMEOUT_MS, ...(d.signal ? { signal: d.signal } : {}) })
  const info = v.code === 0 ? parseVersion(v.stdout) : null
  const problem = versionProblem(info?.version ?? null, TRIVY_MIN)
  if (problem === 'compromised')
    return unknown(`Trivy ${info?.version} is the release whose binaries were replaced with malicious ones in March 2026 (${ADVISORY}): remove it and install a newer Trivy.`)
  if (problem === 'tooOld') return unknown(`Trivy ${info?.version} is older than ${TRIVY_MIN}, the oldest this check runs: install a newer Trivy.`)
  if (problem === 'unreadable' || info === null) return unknown(`${program} did not say which Trivy it is (trivy version --format json): is it Trivy?`)
  if (info.db === null || dbStale(info.db.updatedAt, d.now(), s.staleDays))
    return unknown(
      info.db === null
        ? 'Trivy has no vulnerability database yet: press Update in the Trivy panel, then check again.'
        : `Trivy's vulnerability database was updated ${info.db.updatedAt.slice(0, 16).replace('T', ' ')} UTC, more than ${s.staleDays} days ago: press Update in the Trivy panel, then check again.`
    )
  if (!(await d.isFolder(root))) return { status: 'error', summary: cut(`The Task's folder ${root} cannot be read.`) }

  const head = await headOf(root, d.git)
  const dirty = head !== null ? await dirtyOf(root, d.git) : null
  const base = typeof input.workspace.base === 'string' && /^[0-9a-f]{7,64}$/.test(input.workspace.base) ? input.workspace.base : null

  // The ignore entries: the base's, justified and dated; the folder's own only to name what the Task added
  /** @type {string[]} */
  const notes = []
  /** @type {import('./ignore.mjs').IgnoreEntry[]} */
  let honoured = []
  const own = await d.readFile(path.join(root, IGNORE_FILE))
  const ownEntries = own === null ? [] : (() => {
    const p = parseIgnoreYaml(own)
    return p.ok ? p.entries : []
  })()
  if (base !== null) {
    const committed = await fileAtCommit(root, base, IGNORE_FILE, d.git)
    const parsed = committed === null ? { ok: /** @type {const} */ (true), entries: [] } : parseIgnoreYaml(committed)
    if (!parsed.ok) notes.push(`the base's ${IGNORE_FILE} could not be read, so no entry of it counts`)
    else {
      const j = judgeIgnores(parsed.entries, ownEntries, new Date(d.now()).toISOString().slice(0, 10))
      honoured = j.honoured
      if (j.honoured.length > 0) notes.push(`ignored as the base allows: ${j.honoured.map((e) => e.id).join(', ')}`)
      if (j.unjustified.length > 0) notes.push(`not honoured, no statement or expiry: ${j.unjustified.join(', ')}`)
      if (j.expired.length > 0) notes.push(`not honoured, expired: ${j.expired.join(', ')}`)
      if (j.addedByTask.length > 0) notes.push(`not honoured, added or changed by the Task: ${j.addedByTask.join(', ')}`)
    }
  } else if (ownEntries.length > 0) notes.push(`${IGNORE_FILE} not honoured without a base commit`)

  const tmp = await d.tmpdir()
  try {
    const ignorefile = path.join(tmp, 'ignore.yaml')
    await d.writeFile(ignorefile, writeIgnoreYaml(honoured))
    const found = await scan(trivy, root, ignorefile, 'the folder', d.signal)
    /** @type {Finding[]} */
    let counted = found
    /** @type {Finding[]} */
    let already = []
    if (base !== null) {
      const baseDir = path.join(tmp, 'base')
      try {
        await exportCommit(root, base, baseDir, { git: d.git, tar: d.tar }, d.signal)
      } catch (e) {
        if (d.signal?.aborted) throw new Stop(unknown('The check was cancelled.'))
        throw new Stop(unknown(`The base commit ${base.slice(0, 7)} could not be exported for its own scan: ${e instanceof Error ? e.message : String(e)}`))
      }
      const n = newSince(found, await scan(trivy, baseDir, ignorefile, `the base ${base.slice(0, 7)}`, d.signal))
      counted = n.counted
      already = n.already
    }
    const failing = counted.filter((f) => atOrAbove(f, s.threshold)).sort((a, b) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity))
    const where = head === null ? 'a folder in no commit' : `commit ${head.slice(0, 7)}${dirty === true ? ' with uncommitted changes' : dirty === null ? ' (changes unknown)' : ''}`
    const parts = [
      `Trivy ${info.version}, database v${info.db.version} updated ${info.db.updatedAt.slice(0, 16).replace('T', ' ')} UTC, ${where}, threshold ${s.threshold}.`,
      base === null
        ? 'No base commit was recorded: the whole folder was judged.'
        : `${failing.length} at or above ${s.threshold} brought by the Task${already.length > 0 ? `, ${already.length} already in the base (not counted)` : ''}.`,
      ...(base === null && failing.length > 0 ? [`${failing.length} at or above ${s.threshold}.`] : []),
      ...(notes.length > 0 ? [`Ignore: ${notes.join('; ')}.`] : [])
    ]
    if (failing.length === 0) return { status: 'passed', summary: cut(parts.join(' ')) }
    return {
      status: 'failed',
      summary: cut(parts.join(' ')),
      diagnostics: failing.slice(0, DIAGNOSTICS_MAX).map((f) => ({ message: lineOf(f), severity: /** @type {'error'} */ ('error'), file: f.target })),
      diagnosticsTotal: failing.length
    }
  } catch (e) {
    if (e instanceof Stop) return e.result
    throw e
  } finally {
    await d.rm(tmp).catch(() => {})
  }
}
