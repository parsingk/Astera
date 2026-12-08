// @ts-check
// Reading Playwright's JSON (PE-06): the list (`test --list --reporter=json`) and a run's report
// (`PLAYWRIGHT_JSON_OUTPUT_FILE`). What reaches the panel is test names, places, projects with their http(s) base
// addresses, and results; never the config's `use`, `metadata`, headers or storage state, never an attachment's path
// (kept on the Host to read a screenshot or open a trace), and Playwright's text with its colour codes removed.
import { createHash } from 'node:crypto'
import path from 'node:path'

/** At most this many tests from one list. */
export const TESTS_MAX = 20_000
/** An error's message is cut to this many characters. */
export const ERROR_MAX = 8000
/** A test's or a group's title is cut to this many characters. */
const TITLE_MAX = 1000
const STATUSES = /** @type {const} */ (['passed', 'failed', 'timedOut', 'skipped', 'flaky', 'interrupted'])

/** @param {string} s */
export const stripAnsi = (s) => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')

/**
 * @param {string} s
 * @param {number} n
 */
export const cut = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`)

/**
 * @typedef {object} TestItem
 * @property {string} key the test's file and titles (20 hex digits of their SHA-1), then `|<projectId>`
 * @property {string} file relative to the config's rootDir, with `/`
 * @property {number} line
 * @property {number} column
 * @property {string[]} titles the describe groups' titles, then the test's
 * @property {number[]} groupLines the line of each describe group in `titles`
 * @property {string} project
 * @property {string} expected
 * @property {boolean} skipped
 */

/**
 * @typedef {'passed' | 'failed' | 'timedOut' | 'skipped' | 'flaky' | 'interrupted'} Status
 * @typedef {{ key: string, status: Status, durationMs: number, attempts: number, shots: number, trace: boolean }} ResultItem
 * @typedef {{ message: string, file?: string, line?: number }} ErrorItem
 * @typedef {{ index: number, name: string, kind: 'screenshot' | 'trace' | 'other', contentType: string }} AttachmentItem
 * @typedef {{ status: string, durationMs: number, error?: ErrorItem, attachments: AttachmentItem[] }} Attempt
 */

/** @param {unknown} x @returns {x is Record<string, any>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)

/** @param {string} p */
const flavour = (p) => (/^[A-Za-z]:[\\/]|^\\\\/.test(p) ? path.win32 : path.posix)

/**
 * A place relative to `base` with `/`, or undefined when it is outside it.
 * @param {string} base
 * @param {unknown} file
 */
function placeIn(base, file) {
  if (typeof file !== 'string' || file === '' || typeof base !== 'string' || base === '') return undefined
  const p = flavour(base)
  const rel = p.relative(base, file)
  if (rel === '' || rel.startsWith('..') || p.isAbsolute(rel)) return undefined
  return rel.split(p.sep).join('/').replaceAll('\\', '/')
}

/**
 * @param {unknown} e an error as Playwright's JSON writes it
 * @param {string} base
 * @param {unknown} [fallbackLocation]
 * @returns {ErrorItem | undefined}
 */
function errorOf(e, base, fallbackLocation) {
  if (!isObject(e) || typeof e.message !== 'string') return undefined
  /** @type {ErrorItem} */
  const out = { message: cut(stripAnsi(e.message), ERROR_MAX) }
  const loc = isObject(e.location) ? e.location : isObject(fallbackLocation) ? fallbackLocation : null
  const file = loc === null ? undefined : placeIn(base, loc.file)
  if (file !== undefined && loc !== null) {
    out.file = file
    if (Number.isInteger(loc.line)) out.line = loc.line
  }
  return out
}

/**
 * Each test of a report's or a list's suites, depth first, a suite's specs before its nested suites.
 * @param {unknown[]} suites
 * @param {(spec: Record<string, any>, test: Record<string, any>, titles: string[], groupLines: number[]) => boolean} visit answers false to stop
 */
function walk(suites, visit) {
  /**
   * @param {Record<string, any>} suite
   * @param {string[]} titles
   * @param {number[]} lines
   * @returns {boolean}
   */
  const one = (suite, titles, lines) => {
    for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
      if (!isObject(spec)) continue
      for (const test of Array.isArray(spec.tests) ? spec.tests : []) if (isObject(test) && !visit(spec, test, titles, lines)) return false
    }
    for (const child of Array.isArray(suite.suites) ? suite.suites : [])
      if (isObject(child) && !one(child, [...titles, String(child.title ?? '')], [...lines, Number.isInteger(child.line) ? child.line : 0])) return false
    return true
  }
  for (const file of suites) if (isObject(file) && !one(file, [], [])) return
}

/**
 * A test's key, the same in the list and in every run: its file, its titles and its project. Not the spec's id, which is
 * its first test's, so a run of one project of two gives it another (the real run); Playwright refuses two tests of one
 * title in a file, so the file and titles name one test.
 * @param {Record<string, any>} spec
 * @param {Record<string, any>} test
 * @param {string[]} titles the describe groups' titles
 */
const keyOf = (spec, test, titles) =>
  `${createHash('sha1').update(JSON.stringify([String(spec.file ?? '').replaceAll('\\', '/'), [...titles, String(spec.title ?? '')]])).digest('hex').slice(0, 20)}|${String(test.projectId ?? '')}`

/** @param {string} text */
function parse(text) {
  try {
    const j = JSON.parse(text)
    return isObject(j) && Array.isArray(j.suites) ? j : null
  } catch {
    return null
  }
}

/**
 * @param {unknown} url
 * @returns {string | undefined} the address when it is http or https
 */
function webAddress(url) {
  if (typeof url !== 'string') return undefined
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    // A user, a password, a query or a fragment can hold a credential: the panel gets the address without them
    if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`
    return url
  } catch {
    return undefined
  }
}

/**
 * The list: each test with its place and project, the projects with their http(s) base addresses, and the errors of
 * test files that did not load.
 * @param {string} stdout
 * @param {string} [base] the folder an error's place is given from (the open project's, as a run's are); the config's
 *   rootDir when not given
 * @returns {{ ok: true, rootDir: string, version: string, projects: Array<{ name: string, baseURL?: string }>, tests: TestItem[], errors: ErrorItem[], truncated: boolean } | { ok: false, problem: 'malformed' }}
 */
export function readList(stdout, base) {
  const j = parse(stdout)
  if (j === null || !isObject(j.config) || typeof j.config.rootDir !== 'string') return { ok: false, problem: 'malformed' }
  const config = j.config
  const rootDir = config.rootDir
  const filtered = Array.isArray(config.filteredProjects) ? config.filteredProjects.filter(isObject) : []
  /** @type {Array<{ name: string, baseURL?: string }>} */
  const projects = []
  for (const p of Array.isArray(config.projects) ? config.projects : []) {
    if (!isObject(p) || typeof p.name !== 'string') continue
    const baseURL = webAddress(p.use?.baseURL) ?? webAddress(filtered.find((f) => f.name === p.name)?.use?.baseURL)
    projects.push(baseURL === undefined ? { name: p.name } : { name: p.name, baseURL })
  }
  /** @type {TestItem[]} */
  const tests = []
  let truncated = false
  walk(j.suites, (spec, test, titles, groupLines) => {
    if (tests.length >= TESTS_MAX) {
      truncated = true
      return false
    }
    tests.push({
      key: keyOf(spec, test, titles),
      file: String(spec.file ?? '').replaceAll('\\', '/'),
      line: Number.isInteger(spec.line) ? spec.line : 0,
      column: Number.isInteger(spec.column) ? spec.column : 0,
      // Each title cut, so no single test is larger than a page (the final review); the key keeps the whole titles
      titles: [...titles, String(spec.title ?? '')].map((x) => cut(x, TITLE_MAX)),
      groupLines,
      project: String(test.projectName ?? ''),
      expected: String(test.expectedStatus ?? ''),
      skipped: test.expectedStatus === 'skipped'
    })
    return true
  })
  const errors = (Array.isArray(j.errors) ? j.errors : []).map((e) => errorOf(e, base ?? rootDir)).filter((e) => e !== undefined)
  return { ok: true, rootDir, version: String(config.version ?? ''), projects, tests, errors, truncated }
}

/**
 * @param {Record<string, any>} a
 * @returns {AttachmentItem['kind']}
 */
function kindOf(a) {
  // Any PNG or JPEG file a result names, not only Playwright's own "screenshot": toHaveScreenshot's actual and diff images
  // and an image a test attached itself too (the final review); the server still checks the file's first bytes
  if ((a.contentType === 'image/png' || a.contentType === 'image/jpeg') && typeof a.path === 'string' && a.path !== '') return 'screenshot'
  if (a.name === 'trace' && typeof a.path === 'string' && a.path.endsWith('.zip')) return 'trace'
  return 'other'
}

const MISSING = /browserType\.launch: Executable doesn't exist at (\S+)/

/**
 * A run's report: each test's outcome, its attempts with their errors and attachments, the counts, and a missing
 * browser. `paths.get(key)[attempt][index]` is an attachment's path as Playwright wrote it, for the Host only.
 * @param {string} text
 * @param {string} folder the folder places are given relative to: the open project's, so a place reads the same
 *   whichever of its configs ran
 * @returns {{ ok: true, results: ResultItem[], attempts: Map<string, Attempt[]>, paths: Map<string, string[][]>, counts: Record<Status, number>, errors: ErrorItem[], browsersMissing: { path: string, browser: 'chromium' | 'other' } | null } | { ok: false, problem: 'malformed' }}
 */
export function readResults(text, folder) {
  const j = parse(text)
  if (j === null) return { ok: false, problem: 'malformed' }
  /** @type {ResultItem[]} */
  const results = []
  /** @type {Map<string, Attempt[]>} */
  const attempts = new Map()
  /** @type {Map<string, string[][]>} */
  const paths = new Map()
  /** @type {Record<Status, number>} */
  const counts = { passed: 0, failed: 0, timedOut: 0, skipped: 0, flaky: 0, interrupted: 0 }
  /** @type {{ path: string, browser: 'chromium' | 'other' } | null} */
  let browsersMissing = null
  walk(j.suites, (spec, test, titles) => {
    const key = keyOf(spec, test, titles)
    const raw = Array.isArray(test.results) ? test.results.filter(isObject) : []
    /** @type {Attempt[]} */
    const tries = []
    /** @type {string[][]} */
    const tryPaths = []
    let shots = 0
    let trace = false
    let durationMs = 0
    for (const r of raw) {
      const d = typeof r.duration === 'number' && Number.isFinite(r.duration) ? r.duration : 0
      durationMs += d
      const list = Array.isArray(r.attachments) ? r.attachments.filter(isObject) : []
      const attachments = list.map((a, index) => {
        const kind = kindOf(a)
        if (kind === 'screenshot') shots++
        if (kind === 'trace') trace = true
        return { index, name: String(a.name ?? ''), kind, contentType: String(a.contentType ?? '') }
      })
      tryPaths.push(list.map((a) => (typeof a.path === 'string' ? a.path : '')))
      const error = errorOf(r.error ?? (Array.isArray(r.errors) ? r.errors[0] : undefined), folder, r.errorLocation)
      if (browsersMissing === null && error !== undefined) {
        const m = MISSING.exec(error.message)
        if (m) browsersMissing = { path: m[1], browser: /[\\/]chromium(?:_headless_shell)?-\d/.test(m[1]) ? 'chromium' : 'other' }
      }
      tries.push({ status: String(r.status ?? ''), durationMs: d, ...(error !== undefined ? { error } : {}), attachments })
    }
    const last = raw.length > 0 ? raw[raw.length - 1].status : 'skipped'
    /** @type {Status} */
    const status = test.status === 'flaky' ? 'flaky' : STATUSES.includes(last) ? last : 'failed'
    counts[status]++
    results.push({ key, status, durationMs, attempts: raw.length, shots, trace })
    attempts.set(key, tries)
    paths.set(key, tryPaths)
    return true
  })
  const errors = (Array.isArray(j.errors) ? j.errors : []).map((e) => errorOf(e, folder)).filter((e) => e !== undefined)
  return { ok: true, results, attempts, paths, counts, errors, browsersMissing }
}
