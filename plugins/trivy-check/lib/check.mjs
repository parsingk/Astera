// @ts-check
// The completion check (batch D design §11). The person's Trivy, found and version gated, against a vulnerability
// database not older than the limit (the check never downloads anything: --skip-db-update, --offline-scan). The Task's
// folder is scanned for vulnerable dependencies; when the Task's base commit is recorded, that commit is exported to a
// temporary folder and scanned the same way, and a finding counts only when the base had no finding of the same
// vulnerability, package and file. Passed when nothing counted is at or above the threshold; failed with up to 20 findings
// when something is; unknown whenever it cannot tell (no Trivy, a refused one, an old or missing database, a scan that
// failed, timed out or was cancelled, a file Trivy could not read); error when the folder cannot be read. Ignore entries
// count only from the base's committed .trivyignore.yaml, with a statement and an expiry not passed, handed to both scans
// as a temporary file. Every scan asks for every severity, reads no config file and none of the person's TRIVY_
// variables but the cache's, so nothing narrows what it reports past its arguments. The temporary folders are removed in
// any case. No `revision`: the scan is of the folder as it is.
//
// `prepare` and `scanWithBase` are shared with the panel's Scan now (server.mjs), which compares the folder with its
// last commit instead of a Task's base.
import path from 'node:path'
import { ADVISORY, TRIVY_MIN, parseVersion, versionProblem } from './trivy.mjs'
import { SEVERITIES, atOrAbove, dbStale, newSince, parseReport, unreadOf } from './report.mjs'
import { judgeIgnores, parseIgnoreYaml, writeIgnoreYaml } from './ignore.mjs'
import { dirtyOf, exportCommit, fileAtCommit, headOf } from './git.mjs'
/** The most of an ignore file read, the folder's own as the base's; a larger one is not read. */
export { IGNORE_MAX_BYTES } from './git.mjs'

export const VERSION_TIMEOUT_MS = 30_000
/** One scan: two of them and the export (5 minutes at most) fit a check round's 30 minutes. */
export const SCAN_TIMEOUT_MS = 10 * 60_000
export const DIAGNOSTICS_MAX = 20
const SUMMARY_MAX = 1000
export const IGNORE_FILE = '.trivyignore.yaml'
const THRESHOLDS = SEVERITIES.slice(1)

/** @typedef {import('./process.mjs').Runner} Runner */
/** @typedef {import('./report.mjs').Finding} Finding */
/** @typedef {import('@astera-app/plugin-sdk').CompletionCheckInput} CompletionCheckInput */
/** @typedef {import('@astera-app/plugin-sdk').CompletionCheckResult} CompletionCheckResult */
/** @typedef {{ version: string, db: { version: number, updatedAt: string, nextUpdate?: string, downloadedAt?: string } }} TrivyInfo */
/** @typedef {{ id: string, statement?: string, expiredAt?: string, status: 'honoured' | 'unjustified' | 'expired' | 'added' | 'noBase' }} IgnoreView */

/**
 * @typedef {{
 *   settings: Record<string, unknown>,
 *   findTrivy: (setting: string | undefined) => string | null,
 *   trivy: (program: string, purpose: 'scan' | 'update') => Runner,
 *   git: Runner,
 *   now: () => number,
 *   tmpdir: () => Promise<string>,
 *   rm: (dir: string) => Promise<void>,
 *   writeFile: (p: string, text: string) => Promise<void>,
 *   readIgnore: (p: string) => Promise<{ ok: true, text: string } | { ok: false, why: string }>,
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
/** An ISO time as `yyyy-MM-dd HH:mm UTC`. @param {string} iso */
const utc = (iso) => `${iso.slice(0, 16).replace('T', ' ')} UTC`

/** Why a scan could not answer, carried out of it with the answer to give. */
export class Stop extends Error {
  /** @param {CompletionCheckResult} result @param {'cancelled' | 'timeout' | 'failed'} [why] */
  constructor(result, why = 'failed') {
    super(result.summary)
    this.result = result
    this.why = why
  }
}

/**
 * Trivy found, its version gated and its database fresh enough; or the answer to give when not. `kind` says which way it
 * failed, for the panel.
 * @param {CheckDeps} d
 * @param {ReturnType<typeof settingsOf>} s
 * @returns {Promise<{ ok: true, program: string, trivy: Runner, info: TrivyInfo } | { ok: false, kind: 'missing' | 'compromised' | 'tooOld' | 'unreadable' | 'noDb' | 'stale' | 'cancelled', program: string | null, version: string | null, db: TrivyInfo['db'] | null, result: CompletionCheckResult }>}
 */
export async function prepare(d, s) {
  const program = d.findTrivy(s.trivyPath)
  if (program === null)
    return {
      ok: false,
      kind: 'missing',
      program: null,
      version: null,
      db: null,
      result: unknown(s.trivyPath ? `Trivy was not found at ${s.trivyPath} (the plugin's Trivy setting): set the path of the trivy program, or clear it to use trivy on PATH.` : "Trivy was not found on PATH: install Trivy, or set its path in the plugin's Trivy setting.")
    }
  const trivy = d.trivy(program, 'scan')
  const v = await trivy.run(['version', '--format', 'json'], { timeoutMs: VERSION_TIMEOUT_MS, ...(d.signal ? { signal: d.signal } : {}) })
  if (v.failure === 'cancelled' || d.signal?.aborted) return { ok: false, kind: 'cancelled', program, version: null, db: null, result: unknown('The check was cancelled.') }
  const info = v.code === 0 ? parseVersion(v.stdout) : null
  const version = info?.version ?? null
  const db = info?.db ?? null
  const problem = versionProblem(version, TRIVY_MIN)
  if (problem === 'compromised')
    return { ok: false, kind: problem, program, version, db, result: unknown(`Trivy ${version} is the release whose binaries were replaced with malicious ones in March 2026 (${ADVISORY}): remove it and install a newer Trivy.`) }
  if (problem === 'tooOld') return { ok: false, kind: problem, program, version, db, result: unknown(`Trivy ${version} is older than ${TRIVY_MIN}, the oldest this check runs: install a newer Trivy.`) }
  if (problem === 'unreadable' || info === null)
    return { ok: false, kind: 'unreadable', program, version, db, result: unknown(`${program} did not say which Trivy it is (trivy version --format json): is it Trivy?`) }
  if (info.db === null) return { ok: false, kind: 'noDb', program, version, db, result: unknown('Trivy has no vulnerability database yet: press Update in the Trivy panel, then check again.') }
  if (dbStale(info.db.updatedAt, d.now(), s.staleDays))
    return { ok: false, kind: 'stale', program, version, db, result: unknown(`Trivy's vulnerability database was updated ${utc(info.db.updatedAt)}, more than ${s.staleDays} days ago: press Update in the Trivy panel, then check again.`) }
  return { ok: true, program, trivy, info: { version: info.version, db: info.db } }
}

/**
 * One scan of `folder` with the honoured ignore entries in `ignorefile`: its findings, and the files Trivy could not
 * read. The folder's scan stops at such a file (`strict`); the base's goes on, and the caller counts those files'
 * findings as the Task's.
 * @param {Runner} trivy @param {string} folder @param {string} ignorefile @param {string} which @param {AbortSignal | undefined} signal @param {boolean} strict
 * @returns {Promise<{ findings: Finding[], unread: Array<{ file: string, why: string }> }>}
 */
async function scan(trivy, folder, ignorefile, which, signal, strict) {
  // --debug, not --quiet: a file Trivy cannot read is skipped and said only in a debug line, read here as it comes (the
  // whole of stderr, not its tail); the report alone is stdout. Every severity, no config file (a trivy.yaml in the
  // folder narrowed the scan when measured), no telemetry, no version check.
  const args = [
    'fs', '--scanners', 'vuln', '--format', 'json', '--severity', 'UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL', '--config=', '--skip-db-update',
    '--skip-java-db-update', '--offline-scan', '--disable-telemetry', '--skip-version-check', '--debug', '--ignorefile', ignorefile, folder
  ]
  /** @type {string[]} */
  const out = []
  /** @type {Array<{ file: string, why: string }>} */
  const unread = []
  let line = ''
  const call = trivy.stream(args, {
    timeoutMs: SCAN_TIMEOUT_MS,
    onOutput: (text, from) => {
      if (from === 'out') return void out.push(text)
      line += text
      let i
      while ((i = line.indexOf('\n')) !== -1) {
        const w = unreadOf(line.slice(0, i))
        if (w && unread.length < 10) unread.push(w)
        line = line.slice(i + 1)
      }
    }
  })
  const stop = () => call.stop()
  signal?.addEventListener('abort', stop, { once: true })
  const r = await call.done.finally(() => signal?.removeEventListener('abort', stop))
  const last = unreadOf(line)
  if (last && unread.length < 10) unread.push(last)
  if (r.failure === 'cancelled' || signal?.aborted) throw new Stop(unknown('The check was cancelled.'), 'cancelled')
  if (r.failure === 'timeout') throw new Stop(unknown(`Trivy's scan of ${which} timed out after ${SCAN_TIMEOUT_MS / 60_000} minutes and was stopped.`), 'timeout')
  if (r.code !== 0) {
    const why = (r.detail ?? r.stderr)
      .trim()
      .split('\n')
      .filter((l) => !/\tDEBUG\t/.test(l))
      .slice(-3)
      .join(' ')
      .slice(0, 400)
    throw new Stop(unknown(`Trivy's scan of ${which} failed${why ? `: ${why}` : ` (exit ${r.code})`}.`))
  }
  if (unread.length > 0 && strict)
    throw new Stop(unknown(`Trivy could not read ${unread.map((u) => `${u.file} (${u.why.slice(0, 160)})`).join(', ')} in ${which}, so its dependencies were not checked.`))
  const report = parseReport(out.join(''))
  if (!report.ok) throw new Stop(unknown(`Trivy's scan of ${which} gave no report this check can read.`))
  return { findings: report.findings, unread }
}

/**
 * The folder scanned, and compared with a commit when `pick` names one: the ignore entries from `ignoreCommit`'s
 * committed file (justified and dated), the findings that commit already had kept apart. Throws Stop when it cannot
 * answer; the temporary folder goes in any case.
 * @param {string} root
 * @param {(at: { head: string | null, dirty: boolean | null }) => { ignoreCommit: string | null, compareCommit: string | null }} pick
 * @param {CheckDeps} d
 * @param {Runner} trivy
 */
export async function scanWithBase(root, pick, d, trivy) {
  const head = await headOf(root, d.git)
  const dirty = head !== null ? await dirtyOf(root, d.git) : null
  const { ignoreCommit, compareCommit } = pick({ head, dirty })

  // The ignore entries: the commit's, justified and dated; the folder's own only to name what was added since
  /** @type {string[]} */
  const notes = []
  /** @type {IgnoreView[]} */
  const views = []
  /** @type {import('./ignore.mjs').IgnoreEntry[]} */
  let honoured = []
  const own = await d.readIgnore(path.join(root, IGNORE_FILE))
  const ownParsed = own.ok ? parseIgnoreYaml(own.text) : null
  const ownEntries = ownParsed?.ok ? ownParsed.entries : []
  if ((!own.ok && own.why !== 'missing') || (ownParsed && !ownParsed.ok)) notes.push(`the folder's ${IGNORE_FILE} could not be read`)
  if (ignoreCommit !== null) {
    const committed = await fileAtCommit(root, ignoreCommit, IGNORE_FILE, d.git)
    const parsed = committed.ok ? parseIgnoreYaml(committed.text) : committed.why === 'missing' ? { ok: /** @type {const} */ (true), entries: [] } : { ok: /** @type {const} */ (false) }
    if (!parsed.ok) notes.push(`the base's ${IGNORE_FILE} could not be read, so no entry of it counts`)
    else {
      const j = judgeIgnores(parsed.entries, ownEntries, new Date(d.now()).toISOString().slice(0, 10))
      honoured = j.honoured
      for (const e of parsed.entries)
        views.push({ ...e, status: j.honoured.includes(e) ? 'honoured' : j.expired.includes(e.id) && e.statement && e.expiredAt ? 'expired' : 'unjustified' })
      const kept = new Set(parsed.entries.map((e) => JSON.stringify(e)))
      for (const e of ownEntries) if (!kept.has(JSON.stringify(e)) && j.addedByTask.includes(e.id)) views.push({ ...e, status: 'added' })
      if (j.honoured.length > 0) notes.push(`ignored as the base allows: ${j.honoured.map((e) => e.id).join(', ')}`)
      if (j.unjustified.length > 0) notes.push(`not honoured, no statement or expiry: ${j.unjustified.join(', ')}`)
      if (j.expired.length > 0) notes.push(`not honoured, expired: ${j.expired.join(', ')}`)
      if (j.addedByTask.length > 0) notes.push(`not honoured, added or changed by the Task: ${j.addedByTask.join(', ')}`)
    }
  } else if (ownEntries.length > 0) {
    notes.push(`${IGNORE_FILE} not honoured without a base commit`)
    for (const e of ownEntries) views.push({ ...e, status: 'noBase' })
  }

  const tmp = await d.tmpdir()
  try {
    const ignorefile = path.join(tmp, 'ignore.yaml')
    await d.writeFile(ignorefile, writeIgnoreYaml(honoured))
    const found = (await scan(trivy, root, ignorefile, 'the folder', d.signal, true)).findings
    /** @type {Finding[]} */
    let counted = found
    /** @type {Finding[]} */
    let already = []
    if (compareCommit !== null) {
      const baseDir = path.join(tmp, 'base')
      try {
        await exportCommit(root, compareCommit, baseDir, d.git, d.signal)
      } catch (e) {
        if (d.signal?.aborted) throw new Stop(unknown('The check was cancelled.'), 'cancelled')
        throw new Stop(unknown(`The base commit ${compareCommit.slice(0, 7)} could not be exported for its own scan: ${e instanceof Error ? e.message : String(e)}`))
      }
      const b = await scan(trivy, baseDir, ignorefile, `the base ${compareCommit.slice(0, 7)}`, d.signal, false)
      // A base file Trivy could not read has no findings to compare with: its findings count as the Task's
      if (b.unread.length > 0) notes.push(`the base's ${b.unread.map((u) => u.file).join(', ')} could not be read, so findings in it count as the Task's`)
      const n = newSince(found, b.findings)
      counted = n.counted
      already = n.already
    }
    return { head, dirty, compared: compareCommit, found, counted, already, ignore: views, notes }
  } finally {
    await d.rm(tmp).catch(() => {})
  }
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
  const ready = await prepare(d, s)
  if (!ready.ok) return ready.result
  const { info } = ready
  if (!(await d.isFolder(root))) return { status: 'error', summary: cut(`The Task's folder ${root} cannot be read.`) }
  const base = typeof input.workspace.base === 'string' && /^[0-9a-f]{7,64}$/.test(input.workspace.base) ? input.workspace.base : null
  /** @type {Awaited<ReturnType<typeof scanWithBase>>} */
  let r
  try {
    r = await scanWithBase(root, () => ({ ignoreCommit: base, compareCommit: base }), d, ready.trivy)
  } catch (e) {
    if (e instanceof Stop) return e.result
    throw e
  }
  const failing = r.counted.filter((f) => atOrAbove(f, s.threshold)).sort((a, b) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity))
  const where = r.head === null ? 'a folder in no commit' : `commit ${r.head.slice(0, 7)}${r.dirty === true ? ' with uncommitted changes' : r.dirty === null ? ' (changes unknown)' : ''}`
  const parts = [
    `Trivy ${info.version}, database v${info.db.version} updated ${utc(info.db.updatedAt)}, ${where}, threshold ${s.threshold}.`,
    base === null
      ? 'No base commit was recorded: the whole folder was judged.'
      : `${failing.length} at or above ${s.threshold} brought by the Task${r.already.length > 0 ? `, ${r.already.length} already in the base (not counted): ${[...new Set(r.already.map((f) => f.id))].slice(0, 5).join(', ')}${new Set(r.already.map((f) => f.id)).size > 5 ? ' and more' : ''}` : ''}.`,
    ...(base === null && failing.length > 0 ? [`${failing.length} at or above ${s.threshold}.`] : []),
    ...(r.notes.length > 0 ? [`Ignore: ${r.notes.join('; ')}.`] : [])
  ]
  if (failing.length === 0) return { status: 'passed', summary: cut(parts.join(' ')) }
  return {
    status: 'failed',
    summary: cut(parts.join(' ')),
    diagnostics: failing.slice(0, DIAGNOSTICS_MAX).map((f) => ({ message: lineOf(f), severity: /** @type {'error'} */ ('error'), file: f.target })),
    diagnosticsTotal: failing.length
  }
}
