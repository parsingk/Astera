// @ts-check
// What the Trivy panel asks its Host code (batch D design §12), through `window.astera.host.send`: Trivy and its
// database's age, Update database, Scan now of the panel's project, and cancel. An update and a scan run past a panel
// message's 15 seconds, so a press answers at once and the end is posted to the panel (`{ t: 'db' }`, `{ t: 'scan' }`).
// One update at a time, by the Trivy the check would run (a refused one never downloads), with Trivy's own cache; a scan
// is the check's (server and check share prepare and scanWithBase), compared with the folder's last commit when the
// folder has changes in no commit. Every answer is `{ v: 1, ok: true, ... }` or `{ v: 1, ok: false, problem, detail }`.
import { SEVERITIES } from './report.mjs'
import { DB_DISK_GB, DB_FALLBACK, DB_SIZE_MB, DB_SOURCE } from './trivy.mjs'
import { Stop, prepare, scanWithBase, settingsOf } from './check.mjs'
import { dbStale } from './report.mjs'

/** An update of the vulnerability database: about the size DB_SIZE_MB says, from DB_SOURCE. */
export const UPDATE_TIMEOUT_MS = 15 * 60_000
/** The findings a scan's answer carries, the worst first, under a panel message's 64 KiB. */
export const FINDINGS_MAX = 250

/** @typedef {import('./check.mjs').CheckDeps} CheckDeps */
/** @typedef {import('./report.mjs').Finding} Finding */
/** @typedef {{ at: string, head: string | null, dirty: boolean | null, compared: string | null, threshold: string, findings: Array<Finding & { isNew?: boolean }>, more: number, ignore: import('./check.mjs').IgnoreView[], notes: string[] }} ScanView */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {Record<string, unknown>} body */
const reply = (body) => ({ v: 1, ok: true, ...body })
/** @param {string} problem @param {string} detail */
const no = (problem, detail) => ({ v: 1, ok: false, problem, detail })

/**
 * @param {{
 *   deps: (signal?: AbortSignal) => CheckDeps,
 *   post: (message: unknown) => void,
 *   now: () => number,
 *   log: (line: string) => void
 * }} d
 */
export function createServer(d) {
  /** @type {{ running: AbortController | null, result?: 'done' | 'failed' | 'cancelled', detail?: string, at?: string }} */
  const update = { running: null }
  /** @type {Map<string, AbortController>} */
  const scanning = new Map()
  /** @type {Map<string, ScanView>} */
  const scans = new Map()
  /** @type {Map<string, string>} */
  const scanErrors = new Map()

  /** @param {string} root */
  async function stateOf(root) {
    const deps = d.deps()
    const s = settingsOf(deps.settings)
    const p = await prepare(deps, s)
    const db = p.ok ? p.info.db : p.db
    const problem = p.ok || p.kind === 'noDb' || p.kind === 'stale' ? null : p.kind
    return {
      trivy: { found: p.ok || p.program !== null, path: p.ok ? p.program : p.program, version: p.ok ? p.info.version : p.version, problem },
      db: db ? { version: db.version, updatedAt: db.updatedAt, stale: dbStale(db.updatedAt, d.now(), s.staleDays) } : null,
      threshold: s.threshold,
      staleDays: s.staleDays,
      dbSource: DB_SOURCE,
      dbFallback: DB_FALLBACK,
      dbSizeMb: DB_SIZE_MB,
      dbDiskGb: DB_DISK_GB,
      update: { running: update.running !== null, ...(update.result ? { result: update.result } : {}), ...(update.detail ? { detail: update.detail } : {}), ...(update.at ? { at: update.at } : {}) },
      scanning: scanning.has(root),
      scan: scans.get(root) ?? null,
      ...(scanErrors.has(root) ? { scanError: scanErrors.get(root) } : {})
    }
  }

  /** Update database: by a Trivy the check would run, one at a time, in the background. */
  async function startUpdate() {
    if (update.running) return no('busy', 'the database is being updated')
    const deps = d.deps()
    const p = await prepare(deps, settingsOf(deps.settings))
    if (!p.ok && p.kind !== 'noDb' && p.kind !== 'stale') return no(p.kind, p.result.summary ?? 'Trivy is not run')
    const program = /** @type {string} */ (p.program)
    const ac = new AbortController()
    update.running = ac
    delete update.result
    delete update.detail
    const trivy = deps.trivy(program)
    void trivy
      .run(['fs', '--download-db-only', '--no-progress'], { timeoutMs: UPDATE_TIMEOUT_MS, signal: ac.signal })
      .then((r) => {
        if (r.failure === 'cancelled' || ac.signal.aborted) update.result = 'cancelled'
        else if (r.code === 0) update.result = 'done'
        else {
          update.result = 'failed'
          update.detail = (r.failure === 'timeout' ? `timed out after ${UPDATE_TIMEOUT_MS / 60_000} minutes` : (r.detail ?? r.stderr).trim().split('\n').slice(-3).join(' ')).slice(0, 400)
        }
      })
      .catch((e) => {
        update.result = 'failed'
        update.detail = e instanceof Error ? e.message : String(e)
      })
      .finally(() => {
        update.running = null
        update.at = new Date(d.now()).toISOString()
        d.post({ t: 'db' })
      })
    return reply({ started: true })
  }

  /** Scan now of the panel's project, in the background. @param {string} root */
  async function startScan(root) {
    if (root === '') return no('no-project', 'the panel has no project')
    if (scanning.has(root)) return no('busy', 'the project is being scanned')
    const ac = new AbortController()
    const deps = d.deps(ac.signal)
    const s = settingsOf(deps.settings)
    const p = await prepare(deps, s)
    if (!p.ok) return no(p.kind, p.result.summary ?? 'Trivy is not run')
    if (!(await deps.isFolder(root))) return no('unreadable', `${root} cannot be read`)
    scanning.set(root, ac)
    scanErrors.delete(root)
    void scanWithBase(root, ({ head, dirty }) => ({ ignoreCommit: head, compareCommit: dirty === true ? head : null }), deps, p.trivy)
      .then((r) => {
        const newIds = new Set(r.counted)
        const all = r.found
          .map((f) => (r.compared !== null ? { ...f, isNew: newIds.has(f) } : f))
          .sort((a, b) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity))
        scans.set(root, { at: new Date(d.now()).toISOString(), head: r.head, dirty: r.dirty, compared: r.compared, threshold: s.threshold, findings: all.slice(0, FINDINGS_MAX), more: Math.max(0, all.length - FINDINGS_MAX), ignore: r.ignore, notes: r.notes })
      })
      .catch((e) => {
        if (!(e instanceof Stop && e.why === 'cancelled')) scanErrors.set(root, e instanceof Stop ? String(e.result.summary) : e instanceof Error ? e.message : String(e))
        if (!(e instanceof Stop)) d.log(`scan of ${root}: ${e instanceof Error ? e.message : String(e)}`)
      })
      .finally(() => {
        scanning.delete(root)
        d.post({ t: 'scan', projectRoot: root })
      })
    return reply({ started: true })
  }

  /**
   * A panel's message.
   * @param {unknown} message
   */
  async function handle(message) {
    if (!isObject(message) || message.v !== 1 || typeof message.type !== 'string') return no('bad-message', 'a message is { v: 1, type }')
    const root = typeof message.projectRoot === 'string' ? message.projectRoot : ''
    try {
      switch (message.type) {
        case 'state':
          return reply(await stateOf(root))
        case 'db.update':
          return await startUpdate()
        case 'scan':
          return await startScan(root)
        case 'cancel':
          if (message.what === 'update') update.running?.abort()
          else scanning.get(root)?.abort()
          return reply({})
        default:
          return no('unknown-message', `no message ${message.type}`)
      }
    } catch (e) {
      d.log(`${message.type}: ${e instanceof Error ? e.message : String(e)}`)
      return no('failed', e instanceof Error ? e.message : String(e))
    }
  }

  return {
    handle,
    /** Everything running stopped: the plugin is stopping. */
    stopAll() {
      update.running?.abort()
      for (const ac of scanning.values()) ac.abort()
    }
  }
}
