// @ts-check
// The Host code's answers to the panel (PE-06). The panel sends `{ v: 1, type, ... }` through
// `window.astera.host.send`; Astera hands it to `onPanelMessage`, which must settle within 15 seconds and answer at most
// 64 KiB of JSON. Every answer is `{ v: 1, ok: true, ... }` or `{ v: 1, ok: false, problem, detail }`, never more than
// ANSWER_MAX bytes: a message this server cannot read is an answer saying so, never a throw. Listing, a test run and
// the browser install are runs (runs.mjs), reported by posts; everything else is read inside the call, with no
// process longer than 12 seconds. Nothing the panel names reaches a command line before find.mjs has checked it, and
// nothing is read from a report but inside its run's own folder (runFolders.mjs).
import { createHash } from 'node:crypto'
import path from 'node:path'
import { CONFIG_NAMES, findConfig, findPlaywright, isLocalHost, resolveFolder, targetFilter } from './find.mjs'
import { head, identity } from './git.mjs'
import { installArgs, readDryRun } from './install.mjs'
import { cut, readList, readResults, stripAnsi } from './report.mjs'
import { RUN_ID } from './runFolders.mjs'
import { createRuns } from './runs.mjs'

/** No answer is larger, as JSON: Astera's limit is 64 KiB. */
export const ANSWER_MAX = 60_000
/** The items of a list a page carries, as JSON. */
const PAGE_MAX = 48_000
export const LIST_TIMEOUT_MS = 120_000
export const RUN_TIMEOUT_MS = 2 * 60 * 60 * 1000
export const INSTALL_TIMEOUT_MS = 30 * 60 * 1000
/** A process started inside a panel call: well inside its 15 seconds. */
export const QUICK_TIMEOUT_MS = 12_000
const PLAN_KEPT_MS = 5 * 60 * 1000
export const RUNS_KEPT = 10
export const TRACES_MAX = 3
/** A screenshot's piece: its base64 and the answer around it stay under ANSWER_MAX. */
export const SHOT_PIECE = 44_000
const LIST_STDOUT_MAX = 64 * 1024 * 1024
const LISTS_KEPT = 8
const RESULTS_KEPT = 4
const DETAIL_MAX = 4000
/** A file system's mtime can be a second or two coarse: a report this much older than its run still counts as its own. */
const REPORT_SLACK_MS = 2000
const ERRORS_SENT = 10
const ERROR_SENT_MAX = 3000

/**
 * @typedef {object} ServerDeps
 * @property {string} version the plugin's version, as installed
 * @property {string} hostname this computer's name, which the panel shows: the plugin runs tests on the computer its Host runs on
 * @property {string} platform `process.platform`
 * @property {(message: object) => Promise<void>} post `ctx.panels.post`
 * @property {() => number} now
 * @property {{ warn(message: string): void }} [log]
 * @property {import('./process.mjs').Runner} node the `node` on PATH
 * @property {import('./process.mjs').Runner} git
 * @property {typeof import('node:fs').promises} fs
 * @property {() => string} newId a UUID
 * @property {import('./runFolders.mjs').RunFolders} folders
 * @property {typeof setInterval} setInterval
 * @property {typeof clearInterval} clearInterval
 * @property {(cli: string, file: string, cwd: string) => { stop(): void, done: Promise<unknown> }} openTrace Playwright's trace viewer
 */

/**
 * @typedef {object} RunRecord
 * @property {string} runId
 * @property {'test'} kind
 * @property {string} root the open project's folder as the panel names it
 * @property {string} [realRoot] that folder through its links, which Playwright's paths are read against
 * @property {string} folder
 * @property {string} dir
 * @property {string} config
 * @property {'all' | 'failed' | 'target'} scope
 * @property {{ file: string, line?: number, project?: string }} [target]
 * @property {string} command
 * @property {number} startedAt
 * @property {number} [endedAt]
 * @property {string | null} commit
 * @property {boolean | null} dirty
 * @property {'running' | 'done' | 'cancelled' | 'timeout' | 'failed'} state
 * @property {Record<string, number>} [counts]
 * @property {{ path: string, browser: string }} [browsersMissing]
 * @property {string} [problem]
 * @property {string} [detail]
 */

/**
 * @param {string} problem
 * @param {string} detail
 * @returns {{ v: 1, ok: false, problem: string, detail: string }}
 */
const refuse = (problem, detail) => ({ v: 1, ok: false, problem, detail })

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {object} answer */
const sizeOf = (answer) => Buffer.byteLength(JSON.stringify(answer))
/** @param {string} s */
const detailOf = (s) => cut(stripAnsi(s ?? '').trim(), DETAIL_MAX)
/** @param {unknown} n */
const isIndex = (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0

/**
 * Cuts a list into a page of at most `budget` bytes from `offset`.
 * @param {object[]} all
 * @param {number} offset
 * @param {number} [budget] PAGE_MAX, less what an answer carries beside its items
 */
function pageOf(all, offset, budget = PAGE_MAX) {
  /** @type {object[]} */
  const items = []
  let bytes = 2
  for (let i = offset; i < all.length; i++) {
    const n = sizeOf(all[i]) + 1
    if (items.length > 0 && bytes + n > budget) break
    items.push(all[i])
    bytes += n
  }
  const end = offset + items.length
  return { items, total: all.length, offset, next: end < all.length ? end : null }
}

/**
 * Text cut to at most `max` bytes as UTF-8, ending with … when cut: a limit in characters lets Korean text grow three
 * times larger than it reads.
 * @param {string} s
 * @param {number} max
 */
function cutBytes(s, max) {
  if (Buffer.byteLength(s) <= max) return s
  let out = s.slice(0, max)
  while (Buffer.byteLength(out) > max - 3) out = out.slice(0, Math.floor(out.length * 0.9))
  return `${out}…`
}

/**
 * The errors an answer or a post carries: at most ten, each at most ERROR_SENT_MAX bytes.
 * @param {Array<{ message: string, file?: string, line?: number }>} errors
 */
const errorsSent = (errors) => errors.slice(0, ERRORS_SENT).map((e) => ({ ...e, message: cutBytes(e.message, ERROR_SENT_MAX) }))

/**
 * A run record as an answer carries it: its stderr's tail cut to `max` bytes.
 * @param {Record<string, any>} r
 * @param {number} max
 */
const recordSent = (r, max) => (typeof r.detail === 'string' ? { ...r, detail: cutBytes(r.detail, max) } : r)

/** @param {ServerDeps} deps */
export function createServer(deps) {
  const { fs } = deps
  const runs = createRuns({ post: deps.post, now: deps.now, newId: deps.newId, setInterval: deps.setInterval, clearInterval: deps.clearInterval })
  /** @type {Map<string, { list: Extract<ReturnType<typeof readList>, { ok: true }>, at: number, configMtime: number | null }>} the last list of each folder */
  const lists = new Map()
  /** @type {Map<string, Extract<ReturnType<typeof readResults>, { ok: true }>>} the results of the runs read last */
  const results = new Map()
  /** @type {Map<string, { cli: string, folder: string, root: string, dir: string, at: number }>} */
  const plans = new Map()
  /** @type {Map<string, { root: string, dir: string }>} where each active run runs */
  const where = new Map()
  /** @type {Set<{ stop(): void, done: Promise<unknown> }>} */
  const traces = new Set()
  /** @type {Map<string, Promise<void>>} each record's writes, one after another */
  const writes = new Map()
  /** @type {string | null} node's version, once read */
  let nodeVersion = null
  /** A test run is between its busy check and its registration. */
  let starting = false
  /** A test run or an install runs, or a test run is starting: one at a time, since two would fight over the web server. */
  const busy = () => starting || runs.active() !== null

  const fold = (/** @type {string} */ p) => (deps.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p))
  /** @param {unknown} a @param {string} b */
  const sameRoot = (a, b) => typeof a === 'string' && fold(a) === fold(b)
  /**
   * Where a config's testDir is in the project, with `/` (`''` the project's own folder), or null when it is outside:
   * the panel shows a test's file from the project, as a run's places are.
   * @param {string} root
   * @param {string} rootDir
   */
  const baseOf = (root, rootDir) => {
    const p = deps.platform === 'win32' ? path.win32 : path.posix
    const rel = p.relative(root, rootDir)
    if (rel.startsWith('..') || p.isAbsolute(rel)) return null
    return rel.split(p.sep).join('/')
  }
  /** @param {unknown} root */
  const rootOf = (root) => (typeof root === 'string' && root !== '' ? root : null)

  /** @param {string} p */
  const isFolder = async (p) => {
    try {
      return (await fs.stat(p)).isDirectory()
    } catch {
      return false
    }
  }
  /**
   * A file's modification time, or null when it cannot be read.
   * @param {string} p
   */
  const mtimeOf = async (p) => {
    try {
      return (await fs.stat(p)).mtimeMs
    } catch {
      return null
    }
  }
  /** @param {string} p */
  const isFile = async (p) => {
    try {
      return (await fs.stat(p)).isFile()
    } catch {
      return false
    }
  }

  const readNode = async () => {
    if (nodeVersion !== null) return nodeVersion
    const r = await deps.node.run(['--version'], { timeoutMs: QUICK_TIMEOUT_MS })
    const v = r.stdout.trim()
    if (r.code === 0 && /^v\d+\.\d+\.\d+/.test(v)) nodeVersion = v
    return nodeVersion
  }

  /**
   * The folder a message names, checked inside the open project.
   * @param {Record<string, unknown>} m
   * @returns {Promise<{ ok: true, root: string, realRoot: string, folder: string, dir: string } | { v: 1, ok: false, problem: string, detail: string }>}
   */
  const placeOf = async (m) => {
    const root = rootOf(m.root)
    if (root === null) return refuse('bad-input', 'no project is open')
    const dir = m.dir === undefined || m.dir === null ? '' : m.dir
    if (typeof dir !== 'string') return refuse('bad-input', 'a folder is a path inside the project')
    const r = await resolveFolder(root, dir, fs, deps.platform)
    if (!r.ok) return refuse(r.problem, r.problem === 'outside' ? 'the folder is not inside the open project' : 'the folder is not there')
    return { ok: true, root, realRoot: r.realRoot, folder: r.folder, dir: r.dir }
  }

  /**
   * The folder's config and Playwright, both needed to list or run.
   * @param {string} folder
   * @returns {Promise<{ ok: true, config: string, cli: string } | { v: 1, ok: false, problem: string, detail: string }>}
   */
  const toolsOf = async (folder) => {
    const config = await findConfig(folder, fs)
    if (config === null) return refuse('no-config', `no ${CONFIG_NAMES[0]} or another Playwright config in the folder`)
    const pw = await findPlaywright(folder, fs)
    if (pw === null) return refuse('no-playwright', 'no node_modules/@playwright/test in the folder or above it')
    if (!pw.supported) return refuse('unsupported', `Playwright ${pw.version} is older than 1.44`)
    return { ok: true, config, cli: pw.cli }
  }

  /**
   * Writes a record, after its earlier writes.
   * @param {RunRecord} record
   */
  const save = (record) => {
    const snapshot = { ...record }
    const next = (writes.get(record.runId) ?? Promise.resolve())
      .then(() => deps.folders.write(record.runId, snapshot))
      .catch((e) => deps.log?.warn(`run record not written: ${e instanceof Error ? e.message : String(e)}`))
    writes.set(record.runId, next)
    return next
  }

  /**
   * A run's report, when it is a file written since the run started, its places given from the project.
   * @param {string} runId
   * @param {number} startedAt
   * @param {string} root the open project's folder
   */
  const readReport = async (runId, startedAt, root) => {
    const file = deps.folders.reportFile(runId)
    try {
      const st = await fs.stat(file)
      if (!st.isFile() || st.mtimeMs < startedAt - REPORT_SLACK_MS) return null
      const r = readResults(await fs.readFile(file, 'utf8'), root)
      if (!r.ok) return null
      results.set(runId, r)
      while (results.size > RESULTS_KEPT) results.delete(/** @type {string} */ (results.keys().next().value))
      return r
    } catch {
      return null
    }
  }

  /** @param {unknown} runId */
  const recordOf = async (runId) => {
    if (typeof runId !== 'string' || !RUN_ID.test(runId)) return null
    return /** @type {RunRecord | undefined} */ ((await deps.folders.list()).find((r) => r.runId === runId)) ?? null
  }

  /**
   * A run's record and results, read from its report when they are not kept.
   * @param {unknown} runId
   */
  const resultsOf = async (runId) => {
    const record = await recordOf(runId)
    if (record === null) return refuse('not-found', 'no such run')
    if (record.state === 'running') return refuse('running', 'the run has not ended')
    const kept = results.get(record.runId)
    if (kept !== undefined) {
      results.delete(record.runId)
      results.set(record.runId, kept)
    }
    const r = kept ?? (await readReport(record.runId, record.startedAt, record.realRoot ?? record.root))
    if (r === null) return refuse('no-report', 'the run left no report')
    return { ok: /** @type {const} */ (true), record, r }
  }

  /**
   * An attachment of a result, as the report names it, read only from inside its run's folder.
   * @param {Record<string, unknown>} m
   * @param {'image' | 'trace'} want
   */
  const attachmentOf = async (m, want) => {
    const got = await resultsOf(m.runId)
    if (!got.ok) return got
    if (typeof m.key !== 'string' || !isIndex(m.attempt) || !isIndex(m.index)) return refuse('bad-input', 'an attachment is named by its test, attempt and index')
    const attempt = /** @type {number} */ (m.attempt)
    const index = /** @type {number} */ (m.index)
    const item = got.r.attempts.get(m.key)?.[attempt]?.attachments[index]
    const raw = got.r.paths.get(m.key)?.[attempt]?.[index]
    if (item === undefined || raw === undefined) return refuse('not-found', 'no such attachment')
    if (want === 'image' && item.kind !== 'screenshot') return refuse('not-image', 'that attachment is not a screenshot')
    if (want === 'trace' && item.kind !== 'trace') return refuse('not-trace', 'that attachment is not a trace')
    const a = await deps.folders.attachment(got.record.runId, raw, want)
    if (!a.ok) return refuse(a.problem, 'the attachment is not one the plugin reads')
    return { ok: /** @type {const} */ (true), a, record: got.record }
  }

  /**
   * A test run's start after its busy check: the target, the failed tests to rerun, its folder, its record and its
   * process. Called only while `starting` is held.
   * @param {Record<string, unknown>} m
   * @param {'all' | 'failed' | 'target'} scope
   * @param {{ ok: true, root: string, realRoot: string, folder: string, dir: string }} p
   * @param {{ ok: true, config: string, cli: string }} t
   */
  const startTestRun = async (m, scope, p, t) => {
    // The final review: the config can change while the panel is open (an agent, a pull); the address question and the
    // targets come from the list, so a run after the config changed waits for the folder to be listed again
    const kept0 = lists.get(p.folder)
    if (kept0 !== undefined && (await mtimeOf(t.config)) !== kept0.configMtime) return refuse('stale-list', 'the config changed since the tests were listed')
    /** @type {string[]} */
    let filter = []
    /** @type {RunRecord['target']} */
    let target
    if (scope === 'target') {
      const kept = lists.get(p.folder)
      if (kept === undefined) return refuse('bad-input', 'list the folder’s tests first')
      const line = m.line === undefined || m.line === null ? undefined : /** @type {number} */ (m.line)
      // Only a file the list gave, and a line of one of its tests or groups: what Playwright itself listed
      const listed = kept.list.tests.some((x) => x.file === m.file && (line === undefined || x.line === line || x.groupLines.includes(line)))
      const f = listed ? targetFilter(kept.list.rootDir, /** @type {string} */ (m.file), line) : null
      if (f === null) return refuse('bad-input', 'not a test, a group or a file of this folder')
      const project = m.project === undefined || m.project === null ? undefined : m.project
      if (project !== undefined && (typeof project !== 'string' || project.includes('*') || !kept.list.projects.some((x) => x.name === project)))
        return refuse('bad-input', 'not a project of this folder’s config')
      filter = [f, ...(project !== undefined ? [`--project=${project}`] : [])]
      target = { file: /** @type {string} */ (m.file), ...(line !== undefined ? { line } : {}), ...(project !== undefined ? { project } : {}) }
    }
    /** @type {string | null} */
    let lastRun = null
    if (scope === 'failed') {
      const prev = (await deps.folders.list()).find((r) => r.kind === 'test' && sameRoot(r.root, p.root) && r.dir === p.dir && r.state === 'done')
      if (prev !== undefined) {
        try {
          const text = await fs.readFile(deps.folders.lastRunFile(prev.runId), 'utf8')
          const j = JSON.parse(text)
          if (Array.isArray(j?.failedTests) && j.failedTests.length > 0) lastRun = text
        } catch {
          // no failures recorded
        }
      }
      if (lastRun === null) return refuse('nothing-failed', 'the folder’s last run failed no test')
    }
    const runId = deps.newId()
    await deps.folders.make(runId)
    const out = deps.folders.outputDir(runId)
    // Playwright reads the failed tests from the output folder before it empties it (planning ruling 1)
    if (lastRun !== null) await fs.writeFile(deps.folders.lastRunFile(runId), lastRun)
    const args = [t.cli, 'test', '--config', t.config, '--reporter=json,line', '--output', out, ...(scope === 'failed' ? ['--last-failed'] : []), ...filter]
    /** @type {Record<string, string | undefined>} */
    const env = {
      PLAYWRIGHT_JSON_OUTPUT_FILE: deps.folders.reportFile(runId),
      PLAYWRIGHT_LAST_RUN_OUTPUT_FILE: undefined,
      PLAYWRIGHT_HTML_OPEN: undefined,
      PLAYWRIGHT_JSON_OUTPUT_DIR: undefined,
      PLAYWRIGHT_JSON_OUTPUT_NAME: undefined
    }
    const startedAt = deps.now()
    /** @type {RunRecord} */
    const record = { runId, kind: 'test', root: p.root, realRoot: p.realRoot, folder: p.folder, dir: p.dir, config: path.basename(t.config), scope, ...(target !== undefined ? { target } : {}), command: args.slice(1).join(' '), startedAt, commit: null, dirty: null, state: 'running' }
    await save(record)
    // Read beside the run's start, so a slow git never holds the panel's call
    const who = identity(deps.git, p.folder).catch(() => ({ commit: null, dirty: null }))
    void who.then((id) => {
      if (record.state !== 'running') return
      record.commit = id.commit
      record.dirty = id.dirty
      void save(record)
    })
    where.set(runId, { root: p.root, dir: p.dir })
    runs.start({
      id: runId,
      kind: 'test',
      begin: (onOutput) => deps.node.stream(args, { timeoutMs: RUN_TIMEOUT_MS, cwd: p.folder, env, onOutput: (text) => onOutput(text) }),
      onEnd: async (r) => {
        const id = await who
        record.commit = id.commit
        record.dirty = id.dirty
        /** @type {RunRecord['state']} */
        let state = r.failure === 'cancelled' ? 'cancelled' : r.failure === 'timeout' ? 'timeout' : r.failure !== undefined ? 'failed' : 'done'
        /** @type {string | undefined} */
        let problem = state === 'failed' ? r.failure : undefined
        const report = await readReport(runId, startedAt, p.realRoot)
        if (report !== null) {
          record.counts = report.counts
          if (report.browsersMissing !== null) record.browsersMissing = report.browsersMissing
        } else if (state === 'done') {
          state = 'failed'
          problem = 'no-report'
        }
        record.state = state
        record.endedAt = deps.now()
        if (problem !== undefined) record.problem = problem
        if (report === null && state !== 'cancelled') record.detail = detailOf(r.stderr)
        where.delete(runId)
        await save(record)
        writes.delete(runId)
        await deps.folders.prune(RUNS_KEPT, null)
        return {
          ok: state === 'done',
          state,
          ...(record.counts !== undefined ? { counts: record.counts } : {}),
          ...(record.browsersMissing !== undefined ? { browsersMissing: record.browsersMissing } : {}),
          ...(problem !== undefined ? { problem } : {}),
          ...(record.detail !== undefined ? { detail: record.detail } : {})
        }
      }
    })
    return { v: 1, ok: true, runId }
  }

  /** @type {Record<string, (m: Record<string, unknown>) => Promise<object> | object>} */
  const handlers = {
    hello: () => ({ v: 1, ok: true, version: deps.version, hostname: deps.hostname, platform: deps.platform }),

    async status(m) {
      const root = rootOf(m.root)
      const projectHere = root === null ? null : await isFolder(root)
      /** @type {string[]} */
      const configs = []
      if (root !== null && projectHere) for (const name of CONFIG_NAMES) if (await isFile(path.join(root, name))) configs.push(name)
      const node = await readNode()
      const a = runs.active()
      const at = a === null ? undefined : where.get(a.runId)
      const active = a === null ? null : { runId: a.runId, kind: a.kind, dir: at?.dir ?? '', progress: runs.progress(a.runId) }
      const records = root === null ? [] : (await deps.folders.list()).filter((r) => sameRoot(r.root, root))
      // A record still running that is not this process's active run was cut short by the plugin stopping
      // Each record's stderr tail short (the final review: ten long Korean ones passed one answer); results carry it whole
      const shown = records.map((r) => recordSent(r.state === 'running' && r.runId !== a?.runId ? { ...r, state: 'cancelled' } : r, 600))
      const answer = { v: 1, ok: true, hostname: deps.hostname, projectHere, configs, node, active, runs: shown }
      while (sizeOf(answer) > ANSWER_MAX && answer.runs.length > 0) answer.runs = answer.runs.slice(0, -1)
      return answer
    },

    async folder(m) {
      const p = await placeOf(m)
      if (!p.ok) return p
      const config = await findConfig(p.folder, fs)
      const pw = await findPlaywright(p.folder, fs)
      return {
        v: 1,
        ok: true,
        dir: p.dir,
        config: config === null ? null : path.basename(config),
        playwright: pw === null ? null : { version: pw.version, path: pw.packageDir, supported: pw.supported },
        head: await head(deps.git, p.folder),
        // What the panel keeps its answers for this folder under: its consent and its remembered addresses
        key: createHash('sha256').update(`${p.root}\n${p.dir}`).digest('hex').slice(0, 32)
      }
    },

    async list(m) {
      const p = await placeOf(m)
      if (!p.ok) return p
      const t = await toolsOf(p.folder)
      if (!t.ok) return t
      // The config as this list reads it: a run after it changed is refused until the folder is listed again
      const configMtime = await mtimeOf(t.config)
      let stdout = ''
      let over = false
      /** @type {{ stop(): void } | null} */
      let handle = null
      const runId = runs.start({
        kind: 'list',
        begin: (onOutput) => {
          const h = deps.node.stream([t.cli, 'test', '--config', t.config, '--list', '--reporter=json'], {
            timeoutMs: LIST_TIMEOUT_MS,
            cwd: p.folder,
            // The list comes on stdout: none of these may send it to a file instead
            env: { PLAYWRIGHT_JSON_OUTPUT_FILE: undefined, PLAYWRIGHT_JSON_OUTPUT_DIR: undefined, PLAYWRIGHT_JSON_OUTPUT_NAME: undefined },
            onOutput: (text, from) => {
              if (from === 'err') return onOutput(text)
              if (over) return
              if (stdout.length + text.length > LIST_STDOUT_MAX) {
                over = true
                handle?.stop()
                return
              }
              stdout += text
            }
          })
          handle = h
          return h
        },
        onEnd: (r) => {
          if (over) return { ok: false, problem: 'too-large', detail: 'the list was larger than 64 MiB' }
          const list = readList(stdout, p.realRoot)
          if (list.ok) {
            lists.delete(p.folder)
            lists.set(p.folder, { list, at: deps.now(), configMtime })
            while (lists.size > LISTS_KEPT) lists.delete(/** @type {string} */ (lists.keys().next().value))
            // Each base address marked as this computer or its local network, or not: the panel asks before a run that goes out
            const projects = list.projects.map((x) => (x.baseURL === undefined ? x : { ...x, local: isLocalHost(new URL(x.baseURL).hostname) }))
            return { ok: true, tests: list.tests.length, files: new Set(list.tests.map((x) => x.file)).size, projects, errors: errorsSent(list.errors), truncated: list.truncated }
          }
          if (r.failure !== undefined) return { ok: false, problem: r.failure, detail: detailOf(r.stderr) }
          return { ok: false, problem: stdout.trim() === '' ? 'config' : 'malformed', detail: detailOf(r.stderr) }
        }
      })
      return { v: 1, ok: true, runId }
    },

    async tests(m) {
      const p = await placeOf(m)
      if (!p.ok) return p
      const kept = lists.get(p.folder)
      if (kept === undefined) return refuse('no-list', 'the folder’s tests have not been listed')
      const offset = isIndex(m.offset) ? /** @type {number} */ (m.offset) : 0
      return { v: 1, ok: true, ...pageOf(kept.list.tests, offset), base: baseOf(p.realRoot, kept.list.rootDir) }
    },

    async run(m) {
      const scope = m.scope
      if (scope !== 'all' && scope !== 'failed' && scope !== 'target') return refuse('bad-input', 'a run is of all tests, the failed ones or a target')
      const p = await placeOf(m)
      if (!p.ok) return p
      const t = await toolsOf(p.folder)
      if (!t.ok) return t
      if (busy()) return refuse('busy', 'a test run or an install is running')
      // Held from here until the run is registered: the steps below wait on files, and a second run message in
      // that moment would see no active run (the final review: two runs started at once)
      starting = true
      try {
        return await startTestRun(m, scope, p, t)
      } finally {
        starting = false
      }
    },

    async results(m) {
      const got = await resultsOf(m.runId)
      if (!got.ok) return got
      const offset = isIndex(m.offset) ? /** @type {number} */ (m.offset) : 0
      // The first page carries the record and the errors beside its items, within the same answer
      const extras = offset === 0 ? { record: recordSent(got.record, 4000), errors: errorsSent(got.r.errors) } : {}
      const page = pageOf(got.r.results, offset, PAGE_MAX - sizeOf(extras))
      return { v: 1, ok: true, ...page, ...extras }
    },

    async test(m) {
      const got = await resultsOf(m.runId)
      if (!got.ok) return got
      const attempts = typeof m.key === 'string' ? got.r.attempts.get(m.key) : undefined
      if (attempts === undefined) return refuse('not-found', 'no such test in the run')
      // Many retries of a long error would not fit one answer: their messages are cut shorter until they do
      for (const max of [Infinity, 4000, 2000, 1000, 300]) {
        const answer = { v: 1, ok: true, attempts: attempts.map((a) => (a.error === undefined ? a : { ...a, error: { ...a.error, message: cut(a.error.message, max) } })) }
        if (sizeOf(answer) <= ANSWER_MAX) return answer
      }
      return refuse('failed', 'the test’s attempts do not fit one answer')
    },

    async shot(m) {
      if (!isIndex(m.offset)) return refuse('bad-input', 'a piece starts at a byte offset')
      const got = await attachmentOf(m, 'image')
      if (!got.ok) return got
      const { path: file, size, type } = got.a
      const offset = /** @type {number} */ (m.offset)
      if (offset > 0 && offset >= size) return refuse('bad-input', 'past the end of the screenshot')
      const buf = Buffer.alloc(Math.min(SHOT_PIECE, size - offset))
      const h = await fs.open(file, 'r')
      let n = 0
      try {
        n = (await h.read(buf, 0, buf.length, offset)).bytesRead
      } finally {
        await h.close()
      }
      const end = offset + n
      return { v: 1, ok: true, data: buf.subarray(0, n).toString('base64'), size, type, next: n > 0 && end < size ? end : null }
    },

    async trace(m) {
      const got = await attachmentOf(m, 'trace')
      if (!got.ok) return got
      if (traces.size >= TRACES_MAX) return refuse('too-many', `at most ${TRACES_MAX} trace viewers at once`)
      const pw = await findPlaywright(got.record.folder, fs)
      if (pw === null) return refuse('no-playwright', 'no node_modules/@playwright/test for the run’s folder')
      const h = deps.openTrace(pw.cli, got.a.path, got.record.folder)
      traces.add(h)
      const gone = () => void traces.delete(h)
      h.done.then(gone, gone)
      return { v: 1, ok: true }
    },

    async installPlan(m) {
      const p = await placeOf(m)
      if (!p.ok) return p
      const pw = await findPlaywright(p.folder, fs)
      if (pw === null) return refuse('no-playwright', 'no node_modules/@playwright/test in the folder or above it')
      const r = await deps.node.run(installArgs(pw.cli, true), { timeoutMs: QUICK_TIMEOUT_MS, cwd: p.folder })
      if (r.failure !== undefined) return refuse(r.failure, detailOf(r.stderr))
      if (r.code !== 0) return refuse('failed', detailOf(r.stderr))
      const t = deps.now()
      for (const [id, plan] of plans) if (t - plan.at > PLAN_KEPT_MS) plans.delete(id)
      const planId = deps.newId()
      plans.set(planId, { cli: pw.cli, folder: p.folder, root: p.root, dir: p.dir, at: t })
      return { v: 1, ok: true, planId, browsers: readDryRun(r.stdout) }
    },

    install(m) {
      const plan = typeof m.planId === 'string' ? plans.get(m.planId) : undefined
      if (plan === undefined || deps.now() - plan.at > PLAN_KEPT_MS) {
        if (typeof m.planId === 'string') plans.delete(m.planId)
        return refuse('no-plan', 'that install was not planned, or was planned more than 5 minutes ago or already used')
      }
      if (busy()) return refuse('busy', 'a test run or an install is running')
      plans.delete(/** @type {string} */ (m.planId))
      const runId = deps.newId()
      where.set(runId, { root: plan.root, dir: plan.dir })
      runs.start({
        id: runId,
        kind: 'install',
        begin: (onOutput) => deps.node.stream(installArgs(plan.cli, false), { timeoutMs: INSTALL_TIMEOUT_MS, cwd: plan.folder, onOutput: (text) => onOutput(text) }),
        onEnd: (r) => {
          where.delete(runId)
          if (r.failure !== undefined) return { ok: false, problem: r.failure, detail: detailOf(r.stderr) }
          return r.code === 0 ? { ok: true } : { ok: false, problem: 'failed', code: r.code, detail: detailOf(r.stderr) }
        }
      })
      return { v: 1, ok: true, runId }
    },

    output(m) {
      if (typeof m.runId !== 'string') return refuse('bad-input', 'a run is named by its id')
      // The tail kept (64 Ki characters) can be larger than one answer: its start goes, a line at a time where it can
      let text = runs.tail(m.runId)
      const progress = runs.progress(m.runId)
      while (sizeOf({ v: 1, ok: true, text, progress }) > ANSWER_MAX) {
        const from = Math.ceil(text.length / 8)
        const line = text.indexOf('\n', from)
        text = text.slice(line >= 0 && line - from < 400 ? line + 1 : from)
      }
      return { v: 1, ok: true, text, progress }
    },

    cancel(m) {
      return { v: 1, ok: true, cancelled: typeof m.runId === 'string' && runs.cancel(m.runId) }
    }
  }

  return {
    /**
     * @param {unknown} message
     * @param {{ panel: string }} _from
     * @returns {Promise<object>}
     */
    async handle(message, _from) {
      if (!isObject(message) || message.v !== 1 || typeof message.type !== 'string' || message.type === '')
        return refuse('bad-message', 'a message is { v: 1, type, ... }')
      const handler = Object.hasOwn(handlers, message.type) ? handlers[message.type] : undefined
      if (handler === undefined) return refuse('unknown-type', `no message of type ${JSON.stringify(message.type).slice(0, 80)}`)
      try {
        const answer = await handler(message)
        return sizeOf(answer) > ANSWER_MAX ? refuse('failed', 'the answer was too large for one message') : answer
      } catch (e) {
        deps.log?.warn(`${message.type} failed: ${e instanceof Error ? e.message : String(e)}`)
        return refuse('failed', e instanceof Error ? e.message : String(e))
      }
    },
    stop() {
      runs.stopAll()
      for (const h of traces) h.stop()
      traces.clear()
    }
  }
}
