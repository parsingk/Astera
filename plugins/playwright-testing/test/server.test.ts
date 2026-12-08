// Playwright Testing's message server (PE-06): what the panel sends through `window.astera.host.send` and what the Host
// code answers. It never throws: a message it cannot read is an answer saying so, and no answer passes 60,000 bytes.
// Nothing the panel names reaches a command line unchecked, nothing outside a run's folder is read, and a run outlives
// the panel that started it.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../../../src/core/testFixtures'
import { fakeRunner } from './fakeRunner'

const { createServer } = await import('../lib/server.mjs')
const { createRunFolders } = await import('../lib/runFolders.mjs')
const { FLUSH_MS } = await import('../lib/runs.mjs')
const { readList } = await import('../lib/report.mjs')

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100_000, 7)])
const made: string[] = []
afterEach(async () => {
  for (const d of made.splice(0)) await removeFixture(d)
})
const temp = (): string => {
  const d = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'astera-pw-server-')))
  made.push(d)
  return d
}
const slash = (p: string) => p.replaceAll('\\', '/')

/** A project with a config, its own @playwright/test, and a tests folder. */
function project(version = '1.65.2') {
  const root = temp()
  writeFileSync(path.join(root, 'playwright.config.ts'), 'export default {}\n')
  const pkg = path.join(root, 'node_modules', '@playwright', 'test')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@playwright/test', version }))
  writeFileSync(path.join(pkg, 'cli.js'), '')
  mkdirSync(path.join(root, 'tests'))
  return { root, cli: path.join(pkg, 'cli.js'), config: path.join(root, 'playwright.config.ts'), pkg }
}

const spec = (id: string, title: string, line: number, extra: object = {}) => ({
  id,
  title,
  file: 'a.spec.ts',
  line,
  column: 1,
  tests: [{ projectId: 'chromium', projectName: 'chromium', expectedStatus: 'passed', annotations: [], results: [], ...extra }]
})
/** Playwright's list as `--list --reporter=json` prints it, of three tests in one file and a describe group. */
function listJson(root: string, projects = ['chromium']) {
  return JSON.stringify({
    config: {
      rootDir: `${slash(root)}/tests`,
      version: '1.65.2',
      projects: projects.map((name) => ({ id: name, name })),
      filteredProjects: projects.map((name) => ({ name, use: { baseURL: 'http://127.0.0.1:4791' } }))
    },
    suites: [{ title: 'a.spec.ts', file: 'a.spec.ts', line: 0, column: 0, specs: [spec('s1', 'passes', 3), spec('s2', 'fails', 7)], suites: [{ title: 'group', file: 'a.spec.ts', line: 12, column: 6, specs: [spec('s3', 'leaks', 13)] }] }],
    errors: [],
    stats: {}
  })
}
/** A test's key as the list gives it, by its titles. */
function keyOf(root: string, title: string): string {
  const l = readList(listJson(root))
  if (!l.ok) throw new Error('malformed')
  return l.tests.find((t: any) => t.titles.join(' › ') === title)!.key
}
/** A run's report: one pass, one failure with a screenshot and a trace in the run's output folder, and one whose screenshot is outside it. */
function reportJson(root: string, out: string) {
  const shot = path.join(out, 'a-fails', 'test-failed-1.png')
  const trace = path.join(out, 'a-fails', 'trace.zip')
  mkdirSync(path.dirname(shot), { recursive: true })
  writeFileSync(shot, PNG)
  writeFileSync(trace, 'PK')
  const ok = { status: 'passed', duration: 10, errors: [], attachments: [] }
  const failed = {
    status: 'failed',
    duration: 20,
    error: { message: 'Error: \u001b[31mboom\u001b[39m', location: { file: path.join(root, 'tests', 'a.spec.ts'), line: 8, column: 3 } },
    errors: [],
    attachments: [
      { name: 'screenshot', contentType: 'image/png', path: shot },
      { name: 'trace', contentType: 'application/zip', path: trace }
    ]
  }
  const leaks = { status: 'failed', duration: 5, errors: [], attachments: [{ name: 'screenshot', contentType: 'image/png', path: path.join(os.homedir(), '.ssh', 'id_ed25519') }, { name: 'trace', contentType: 'application/zip', path: path.join(os.homedir(), 'x.zip') }] }
  return JSON.stringify({
    config: { rootDir: `${slash(root)}/tests`, version: '1.65.2', projects: [{ id: 'chromium', name: 'chromium' }] },
    suites: [
      {
        title: 'a.spec.ts',
        file: 'a.spec.ts',
        line: 0,
        column: 0,
        specs: [spec('s1', 'passes', 3, { status: 'expected', results: [ok] }), spec('s2', 'fails', 7, { status: 'unexpected', results: [failed] })],
        suites: [{ title: 'group', file: 'a.spec.ts', line: 12, column: 6, specs: [spec('s3', 'leaks', 13, { status: 'unexpected', results: [leaks] })] }]
      }
    ],
    errors: [],
    stats: {}
  })
}

function rig(o: { base?: string; dryRun?: string } = {}) {
  const base = o.base ?? path.join(temp(), 'runs')
  const node = fakeRunner([
    [/^--version$/, { stdout: 'v22.12.0\n' }],
    [/install --dry-run chromium$/, { stdout: o.dryRun ?? 'Chrome for Testing 159 (playwright chromium v1255)\n  Install location:    C:\\pw\\chromium-1255\n\n' }]
  ])
  const git = fakeRunner([
    [/^rev-parse HEAD$/, { stdout: `${HEAD}\n` }],
    [/status/, { stdout: '' }]
  ])
  // An hour behind real time: the flushes move it on faster than real time, and a report written now must not look
  // older than its run
  let clock = Date.now() - 3_600_000
  let n = 0
  const ticks: Array<() => void> = []
  const posted: Array<Record<string, any>> = []
  const warnings: string[] = []
  const traces: Array<{ cli: string; file: string; cwd: string; stopped: boolean; end(): void }> = []
  const folders = createRunFolders({ base, fs })
  const server = createServer({
    version: '0.1.0',
    hostname: 'pc',
    platform: process.platform,
    post: async (m: Record<string, any>) => void posted.push(m),
    now: () => clock,
    node,
    git,
    fs,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    folders,
    setInterval: ((fn: () => void) => {
      ticks.push(fn)
      return ticks.length
    }) as unknown as typeof setInterval,
    clearInterval: ((id: number) => {
      ticks[id - 1] = () => {}
    }) as unknown as typeof clearInterval,
    log: { warn: (message: string) => void warnings.push(message) },
    openTrace: (cli: string, file: string, cwd: string) => {
      let end = () => {}
      const done = new Promise((resolve) => (end = () => resolve(undefined)))
      const t = { cli, file, cwd, stopped: false, end }
      traces.push(t)
      return {
        stop() {
          t.stopped = true
          end()
        },
        done
      }
    }
  })
  const ask = (m: Record<string, unknown>) => server.handle({ v: 1, ...m }, { panel: 'tests' }) as Promise<Record<string, any>>
  /** Moves the clock on, a flush at a time, letting posts and file work settle. */
  const advance = async (ms: number) => {
    for (let t = 0; t < ms; t += FLUSH_MS) {
      clock += FLUSH_MS
      for (const fn of [...ticks]) fn()
      await new Promise((r) => setImmediate(r))
    }
  }
  /** Waits, flushing, until `fn` holds. */
  const until = async (fn: () => boolean | Promise<boolean>, what = 'the condition') => {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return
      await advance(FLUSH_MS)
      await new Promise((r) => setTimeout(r, 5))
    }
    throw new Error(`timed out waiting for ${what}; warnings: ${warnings.join(' | ')}`)
  }
  const ended = (runId: string) => () => posted.some((m) => m.type === 'run.end' && m.runId === runId)
  return { base, node, git, server, ask, posted, folders, advance, until, ended, traces }
}

/** Lists a project's tests through the server, answering with the list JSON. */
async function listed(r: ReturnType<typeof rig>, root: string, json = listJson(root)) {
  const a = await r.ask({ type: 'list', root, dir: '' })
  expect(a).toMatchObject({ ok: true })
  const s = r.node.streams.at(-1)!
  s.say(json)
  s.finish({ code: 0 })
  await r.until(r.ended(a.runId), 'the list to end')
  return a.runId as string
}

/** Runs all tests and ends the run with a report. */
async function ranAll(r: ReturnType<typeof rig>, root: string, failedTests: string[] = ['s2-x']) {
  const a = await r.ask({ type: 'run', root, dir: '', scope: 'all' })
  expect(a).toMatchObject({ ok: true })
  const runId = a.runId as string
  writeFileSync(r.folders.reportFile(runId), reportJson(root, r.folders.outputDir(runId)))
  writeFileSync(r.folders.lastRunFile(runId), JSON.stringify({ status: failedTests.length > 0 ? 'failed' : 'passed', failedTests }))
  r.node.streams.at(-1)!.finish({ code: failedTests.length > 0 ? 1 : 0 })
  await r.until(r.ended(runId), 'the run to end')
  return runId
}

describe('the message server', () => {
  it('answers hello with the version and the computer', async () => {
    const { ask, posted } = rig()
    expect(await ask({ type: 'hello' })).toEqual({ v: 1, ok: true, version: '0.1.0', hostname: 'pc', platform: process.platform })
    expect(posted).toEqual([])
  })

  it('refuses what is not a message, and never throws', async () => {
    const { server } = rig()
    const ask = (m: unknown) => server.handle(m, { panel: 'tests' }) as Promise<Record<string, any>>
    for (const m of [null, 'x', { type: 'hello' }, { v: 2, type: 'hello' }, { v: 1 }, { v: 1, type: '' }, [1]]) expect(await ask(m), JSON.stringify(m)).toMatchObject({ v: 1, ok: false, problem: 'bad-message' })
    expect(await ask({ v: 1, type: 'nope' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
    expect(await ask({ v: 1, type: 'toString' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
  })

  it('answers status with the configs in the root, node’s version and the active run', async () => {
    const r = rig()
    const { root } = project()
    writeFileSync(path.join(root, 'playwright.config.mjs'), '')
    const s = await r.ask({ type: 'status', root })
    expect(s).toEqual({ v: 1, ok: true, hostname: 'pc', projectHere: true, configs: ['playwright.config.ts', 'playwright.config.mjs'], node: 'v22.12.0', active: null, runs: [] })
    const run = await r.ask({ type: 'run', root, dir: '', scope: 'all' })
    r.node.streams.at(-1)!.say('[2/5] [chromium] › a.spec.ts:3:1 › passes\n')
    const busy = await r.ask({ type: 'status', root })
    expect(busy.active).toEqual({ runId: run.runId, kind: 'test', dir: '', progress: { done: 2, total: 5 } })
    expect(busy.runs).toHaveLength(1)
    expect(busy.runs[0]).toMatchObject({ runId: run.runId, state: 'running', dir: '' })
    expect(await r.ask({ type: 'status', root: path.join(os.tmpdir(), 'astera-no-such-project') })).toMatchObject({ ok: true, projectHere: false, configs: [] })
    expect(await r.ask({ type: 'status' })).toMatchObject({ ok: true, projectHere: null, configs: [], runs: [] })
  })

  it('answers folder with its config, its Playwright and its commit, and refuses one outside the project', async () => {
    const r = rig()
    const { root, pkg } = project()
    expect(await r.ask({ type: 'folder', root, dir: '' })).toEqual({ v: 1, ok: true, dir: '', config: 'playwright.config.ts', playwright: { version: '1.65.2', path: pkg, supported: true }, head: HEAD, key: createHash('sha256').update(`${root}\n`).digest('hex').slice(0, 32) })
    // The panel keeps its answers per folder under this key
    expect((await r.ask({ type: 'folder', root, dir: 'tests' })).key).toBe(createHash('sha256').update(`${root}\ntests`).digest('hex').slice(0, 32))
    expect(await r.ask({ type: 'folder', root, dir: '../x' })).toMatchObject({ ok: false, problem: 'outside' })
    expect(await r.ask({ type: 'folder', root, dir: 'nope' })).toMatchObject({ ok: false, problem: 'not-found' })
    expect(await r.ask({ type: 'folder', root, dir: 'tests' })).toMatchObject({ ok: true, dir: 'tests', config: null, playwright: { version: '1.65.2' } })
    expect(await r.ask({ type: 'folder', dir: '' })).toMatchObject({ ok: false, problem: 'bad-input' })
  })

  it('lists with the project’s own Playwright in the config’s folder, and pages the tests', async () => {
    const r = rig()
    const { root, cli, config } = project()
    const a = await r.ask({ type: 'list', root, dir: '' })
    expect(r.node.streams[0]).toMatchObject({ args: [cli, 'test', '--config', config, '--list', '--reporter=json'], timeoutMs: 120_000, cwd: root })
    // The final review: one of these in the Host's environment sent the list to a file instead of stdout
    expect(Object.entries(r.node.streams[0].env ?? {}).sort()).toEqual([
      ['PLAYWRIGHT_JSON_OUTPUT_DIR', undefined],
      ['PLAYWRIGHT_JSON_OUTPUT_FILE', undefined],
      ['PLAYWRIGHT_JSON_OUTPUT_NAME', undefined]
    ])
    r.node.streams[0].say(listJson(root))
    r.node.streams[0].finish({ code: 0 })
    await r.until(r.ended(a.runId))
    const end = r.posted.find((m) => m.type === 'run.end')!
    expect(end).toEqual({ v: 1, type: 'run.end', runId: a.runId, kind: 'list', summary: { ok: true, tests: 3, files: 1, projects: [{ name: 'chromium', baseURL: 'http://127.0.0.1:4791', local: true }], errors: [], truncated: false } })
    expect(r.posted.filter((m) => m.type === 'run.output')).toEqual([])
    const page = await r.ask({ type: 'tests', root, dir: '', offset: 0 })
    expect(page).toMatchObject({ ok: true, total: 3, offset: 0, next: null })
    expect(page.items.map((t: any) => t.titles.join(' › '))).toEqual(['passes', 'fails', 'group › leaks'])
    expect(await r.ask({ type: 'tests', root, dir: 'tests', offset: 0 })).toMatchObject({ ok: false, problem: 'no-list' })
  })

  it('marks a base address outside this computer and its local network, for the panel to ask about', async () => {
    const r = rig()
    const { root } = project()
    const j = JSON.parse(listJson(root, ['local', 'staging', 'none']))
    j.config.filteredProjects[1].use.baseURL = 'https://staging.example.invalid/app'
    delete j.config.filteredProjects[2].use.baseURL
    const runId = await listed(r, root, JSON.stringify(j))
    expect(r.posted.find((m) => m.type === 'run.end' && m.runId === runId)!.summary.projects).toEqual([
      { name: 'local', baseURL: 'http://127.0.0.1:4791', local: true },
      { name: 'staging', baseURL: 'https://staging.example.invalid/app', local: false },
      { name: 'none' }
    ])
  })

  it('pages a long list to fit one message', async () => {
    const r = rig()
    const { root } = project()
    const j = JSON.parse(listJson(root))
    j.suites[0].specs = Array.from({ length: 3000 }, (_, i) => spec(`id${i}`, `test number ${i} with a long title to fill the page`, i + 1))
    await listed(r, root, JSON.stringify(j))
    let offset: number | null = 0
    let pages = 0
    let seen = 0
    while (offset !== null) {
      const page: Record<string, any> = await r.ask({ type: 'tests', root, dir: '', offset })
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(60_000)
      seen += page.items.length
      offset = page.next
      pages++
    }
    expect(seen).toBe(3001)
    expect(pages).toBeGreaterThan(1)
  })

  it('says a config that throws, with stderr’s first line and no colour codes', async () => {
    const r = rig()
    const { root } = project()
    const a = await r.ask({ type: 'list', root, dir: '' })
    r.node.streams[0].finish({ code: 1, stderr: '\u001b[31mError: config boom\u001b[39m\n    at playwright.config.ts:3:9\n' })
    await r.until(r.ended(a.runId))
    const summary = r.posted.find((m) => m.type === 'run.end')!.summary
    expect(summary).toMatchObject({ ok: false, problem: 'config' })
    expect(summary.detail.split('\n')[0]).toBe('Error: config boom')
    expect(summary.detail).not.toContain('\u001b')
  })

  it('refuses to list or run without a config, without Playwright, or with one too old', async () => {
    const r = rig()
    const { root, pkg } = project()
    expect(await r.ask({ type: 'list', root, dir: 'tests' })).toMatchObject({ ok: false, problem: 'no-config' })
    writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: '1.43.1' }))
    expect(await r.ask({ type: 'list', root, dir: '' })).toMatchObject({ ok: false, problem: 'unsupported' })
    expect(await r.ask({ type: 'run', root, dir: '', scope: 'all' })).toMatchObject({ ok: false, problem: 'unsupported' })
    await fs.rm(path.join(root, 'node_modules'), { recursive: true })
    expect(await r.ask({ type: 'list', root, dir: '' })).toMatchObject({ ok: false, problem: 'no-playwright' })
    expect(r.node.streams).toEqual([])
  })

  it('runs all tests with its reports in its own folder, and Playwright’s other outputs off', async () => {
    const r = rig()
    const { root, cli, config } = project()
    const a = await r.ask({ type: 'run', root, dir: '', scope: 'all' })
    expect(a).toMatchObject({ v: 1, ok: true })
    const s = r.node.streams[0]
    const out = r.folders.outputDir(a.runId)
    expect(s.args).toEqual([cli, 'test', '--config', config, '--reporter=json,line', '--output', out])
    expect(s.cwd).toBe(root)
    expect(s.timeoutMs).toBe(2 * 60 * 60 * 1000)
    expect(Object.entries(s.env!).sort()).toEqual(
      [
        ['PLAYWRIGHT_JSON_OUTPUT_FILE', r.folders.reportFile(a.runId)],
        ['PLAYWRIGHT_LAST_RUN_OUTPUT_FILE', undefined],
        ['PLAYWRIGHT_HTML_OPEN', undefined],
        ['PLAYWRIGHT_JSON_OUTPUT_DIR', undefined],
        ['PLAYWRIGHT_JSON_OUTPUT_NAME', undefined]
      ].sort()
    )
    const record = (await r.folders.list())[0]
    expect(record).toMatchObject({ runId: a.runId, kind: 'test', root, dir: '', config: 'playwright.config.ts', scope: 'all', state: 'running', command: `test --config ${config} --reporter=json,line --output ${out}` })
    await r.until(async () => (await r.folders.list())[0].commit === HEAD, 'the commit')
    expect((await r.folders.list())[0]).toMatchObject({ commit: HEAD, dirty: false })
  })

  it('refuses a target that is not one of the list’s, before starting anything', async () => {
    const r = rig()
    const { root } = project()
    expect(await r.ask({ type: 'run', root, dir: '', scope: 'target', file: 'a.spec.ts', line: 3 })).toMatchObject({ ok: false, problem: 'bad-input' })
    await listed(r, root)
    const before = r.node.streams.length
    for (const bad of [
      { file: '../../x.spec.ts', line: 3 },
      // The final review: only a file and a line the list gave, and a Windows path refused on every system
      { file: 'b.spec.ts', line: 3 },
      { file: 'a.spec.ts', line: 4 },
      { file: 'C:\\Users\\x\\a.spec.ts', line: 3 },
      { file: 'a.spec.ts', line: 0 },
      { file: 'a.spec.ts', line: '3' },
      { file: 'a.spec.ts', line: 1e3 + 0.5 },
      { file: 'C:\\Users\\x\\a.spec.ts' },
      { file: 'a.spec.ts', line: 3, project: '--headed' },
      { file: 'a.spec.ts', line: 3, project: '*' },
      { file: 'a.spec.ts', line: 3, project: 'firefox' },
      { file: 42 }
    ])
      expect(await r.ask({ type: 'run', root, dir: '', scope: 'target', ...bad }), JSON.stringify(bad)).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(await r.ask({ type: 'run', root, dir: '', scope: 'everything' })).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(r.node.streams.length).toBe(before)
  })

  it('runs a test, a group or a file as Playwright’s filter, in one project when asked', async () => {
    const r = rig()
    const { root, cli, config } = project()
    await listed(r, root, listJson(root, ['desktop', 'mobile']))
    const file = `${escape(slash(path.join(root, 'tests', 'a.spec.ts')))}$`
    const a = await r.ask({ type: 'run', root, dir: '', scope: 'target', file: 'a.spec.ts', line: 7, project: 'mobile' })
    expect(a.ok).toBe(true)
    expect(r.node.streams.at(-1)!.args).toEqual([cli, 'test', '--config', config, '--reporter=json,line', '--output', r.folders.outputDir(a.runId), `${file}:7`, '--project=mobile'])
    expect((await r.folders.list())[0].target).toEqual({ file: 'a.spec.ts', line: 7, project: 'mobile' })
    r.node.streams.at(-1)!.finish({ code: 0 })
    await r.until(r.ended(a.runId))
    const b = await r.ask({ type: 'run', root, dir: '', scope: 'target', file: 'a.spec.ts' })
    expect(r.node.streams.at(-1)!.args.slice(-1)).toEqual([file])
    expect(b.ok).toBe(true)
  })

  // The real run: a config in two/ with testDir ../tests had each row's run refused as bad-input
  it('runs a test of a config whose testDir lies outside its own folder', async () => {
    const r = rig()
    const { root, cli } = project()
    mkdirSync(path.join(root, 'two'))
    writeFileSync(path.join(root, 'two', 'playwright.config.ts'), 'export default {}\n')
    const a = await r.ask({ type: 'list', root, dir: 'two' })
    r.node.streams.at(-1)!.say(listJson(root))
    r.node.streams.at(-1)!.finish({ code: 0 })
    await r.until(r.ended(a.runId))
    const run = await r.ask({ type: 'run', root, dir: 'two', scope: 'target', file: 'a.spec.ts', line: 3 })
    expect(run).toMatchObject({ ok: true })
    expect(r.node.streams.at(-1)!.args).toEqual([cli, 'test', '--config', path.join(root, 'two', 'playwright.config.ts'), '--reporter=json,line', '--output', r.folders.outputDir(run.runId), `${escape(slash(path.join(root, 'tests', 'a.spec.ts')))}$:3`])
    // The real run: places were relative to the config's folder, so two/'s tests showed no place for an error, and the
    // root's showed basic.spec.ts:11 beside tests/basic.spec.ts:13. Both are relative to the project now
    expect(await r.ask({ type: 'tests', root, dir: 'two', offset: 0 })).toMatchObject({ ok: true, base: 'tests' })
    writeFileSync(r.folders.reportFile(run.runId), reportJson(root, r.folders.outputDir(run.runId)))
    r.node.streams.at(-1)!.finish({ code: 1 })
    await r.until(r.ended(run.runId))
    const t = await r.ask({ type: 'test', runId: run.runId, key: keyOf(root, 'fails') })
    expect(t.attempts[0].error).toEqual({ message: 'Error: boom', file: 'tests/a.spec.ts', line: 8 })
  })

  // The final review: Playwright reports real paths, so a project opened through a link lost every place
  it('gives places from the project when the project is opened through a link', async () => {
    const r = rig()
    const { root } = project()
    const viaLink = path.join(temp(), 'shop-link')
    symlinkSync(root, viaLink, process.platform === 'win32' ? 'junction' : 'dir')
    // Playwright reports the real paths
    await listed(r, viaLink, listJson(root))
    expect(await r.ask({ type: 'tests', root: viaLink, dir: '', offset: 0 })).toMatchObject({ ok: true, base: 'tests' })
    const a = await r.ask({ type: 'run', root: viaLink, dir: '', scope: 'all' })
    writeFileSync(r.folders.reportFile(a.runId), reportJson(root, r.folders.outputDir(a.runId)))
    r.node.streams.at(-1)!.finish({ code: 1 })
    await r.until(r.ended(a.runId))
    const t = await r.ask({ type: 'test', runId: a.runId, key: keyOf(root, 'fails') })
    expect(t.attempts[0].error).toEqual({ message: 'Error: boom', file: 'tests/a.spec.ts', line: 8 })
    expect((await r.ask({ type: 'status', root: viaLink })).runs.map((x: any) => x.runId)).toEqual([a.runId])
  })

  it('says where a config’s testDir is in the project, for the panel to show places from the project', async () => {
    const r = rig()
    const { root } = project()
    await listed(r, root)
    expect(await r.ask({ type: 'tests', root, dir: '', offset: 0 })).toMatchObject({ ok: true, base: 'tests' })
    const j = JSON.parse(listJson(root))
    j.config.rootDir = slash(path.join(os.tmpdir(), 'elsewhere-tests'))
    await listed(r, root, JSON.stringify(j))
    expect((await r.ask({ type: 'tests', root, dir: '', offset: 0 })).base).toBeNull()
  })

  it('runs the failed tests of the folder’s last run again, and says when there were none', async () => {
    const r = rig()
    const { root } = project()
    const first = await ranAll(r, root)
    const a = await r.ask({ type: 'run', root, dir: '', scope: 'failed' })
    expect(a.ok).toBe(true)
    expect(r.node.streams.at(-1)!.args.slice(-2)).toEqual([r.folders.outputDir(a.runId), '--last-failed'])
    expect(JSON.parse(readFileSync(r.folders.lastRunFile(a.runId), 'utf8'))).toEqual({ status: 'failed', failedTests: ['s2-x'] })
    expect(first).not.toBe(a.runId)
    writeFileSync(r.folders.lastRunFile(a.runId), JSON.stringify({ status: 'passed', failedTests: [] }))
    writeFileSync(r.folders.reportFile(a.runId), reportJson(root, r.folders.outputDir(a.runId)))
    r.node.streams.at(-1)!.finish({ code: 0 })
    await r.until(r.ended(a.runId))
    const before = r.node.streams.length
    expect(await r.ask({ type: 'run', root, dir: '', scope: 'failed' })).toMatchObject({ ok: false, problem: 'nothing-failed' })
    expect(r.node.streams.length).toBe(before)
  })

  // The final review: the busy check came before several awaits, so two run messages at once (a double click, two views)
  // both started; an install in that moment did too
  it('starts one run when two run messages arrive together, and no install beside it', async () => {
    const r = rig()
    const { root } = project()
    const answers = await Promise.all([r.ask({ type: 'run', root, dir: '', scope: 'all' }), r.ask({ type: 'run', root, dir: '', scope: 'all' })])
    expect(answers.filter((a) => a.ok)).toHaveLength(1)
    expect(answers.filter((a) => a.problem === 'busy')).toHaveLength(1)
    expect(r.node.streams).toHaveLength(1)
    const other = project()
    const plan = await r.ask({ type: 'installPlan', root: other.root, dir: '' })
    r.node.streams[0].finish({ code: 1 })
    await r.until(r.ended(answers.find((a) => a.ok)!.runId))
    const [run, install] = await Promise.all([r.ask({ type: 'run', root, dir: '', scope: 'all' }), r.ask({ type: 'install', planId: plan.planId })])
    expect([run.ok, install.ok].filter(Boolean)).toHaveLength(1)
  })

  // The final review: an agent or a pull can change baseURL while the panel is open; the address question used the list
  it('refuses a run when the config changed since the folder was listed, until it is listed again', async () => {
    const r = rig()
    const { root, config } = project()
    await listed(r, root)
    writeFileSync(config, "export default { use: { baseURL: 'https://shop.example.invalid' } }\n")
    utimesSync(config, new Date(), new Date(Date.now() + 5000))
    const before = r.node.streams.length
    expect(await r.ask({ type: 'run', root, dir: '', scope: 'all' })).toMatchObject({ ok: false, problem: 'stale-list' })
    expect(await r.ask({ type: 'run', root, dir: '', scope: 'target', file: 'a.spec.ts', line: 3 })).toMatchObject({ ok: false, problem: 'stale-list' })
    expect(r.node.streams.length).toBe(before)
    await listed(r, root)
    expect((await r.ask({ type: 'run', root, dir: '', scope: 'all' })).ok).toBe(true)
  })

  it('runs one test run at a time, while a list may run beside it', async () => {
    const r = rig()
    const { root } = project()
    expect((await r.ask({ type: 'run', root, dir: '', scope: 'all' })).ok).toBe(true)
    expect(await r.ask({ type: 'run', root, dir: '', scope: 'all' })).toMatchObject({ ok: false, problem: 'busy' })
    expect((await r.ask({ type: 'list', root, dir: '' })).ok).toBe(true)
  })

  it('reads a fresh report into results at the run’s end, in pages, with the record', async () => {
    const r = rig()
    const { root } = project()
    const runId = await ranAll(r, root)
    const end = r.posted.find((m) => m.type === 'run.end' && m.runId === runId)!
    expect(end.summary).toMatchObject({ ok: true, state: 'done', counts: { passed: 1, failed: 2, timedOut: 0, skipped: 0, flaky: 0, interrupted: 0 } })
    const page = await r.ask({ type: 'results', runId, offset: 0 })
    expect(page).toMatchObject({ ok: true, total: 3, offset: 0, next: null, errors: [], record: { runId, state: 'done', counts: { passed: 1, failed: 2 } } })
    expect(page.items.map((x: any) => x.status)).toEqual(['passed', 'failed', 'failed'])
    const t = await r.ask({ type: 'test', runId, key: keyOf(root, 'fails') })
    expect(t).toEqual({ v: 1, ok: true, attempts: [{ status: 'failed', durationMs: 20, error: { message: 'Error: boom', file: 'tests/a.spec.ts', line: 8 }, attachments: [{ index: 0, name: 'screenshot', kind: 'screenshot', contentType: 'image/png' }, { index: 1, name: 'trace', kind: 'trace', contentType: 'application/zip' }] }] })
    expect(JSON.stringify([page, t])).not.toContain('test-failed-1.png')
    expect(await r.ask({ type: 'test', runId, key: 'nope' })).toMatchObject({ ok: false, problem: 'not-found' })
    expect(await r.ask({ type: 'results', runId: '00000000-0000-4000-8000-999999999999', offset: 0 })).toMatchObject({ ok: false, problem: 'not-found' })
  })

  it('never reads a report older than the run', async () => {
    const r = rig()
    const { root } = project()
    const a = await r.ask({ type: 'run', root, dir: '', scope: 'all' })
    const report = r.folders.reportFile(a.runId)
    writeFileSync(report, reportJson(root, r.folders.outputDir(a.runId)))
    utimesSync(report, new Date('2000-01-01'), new Date('2000-01-01'))
    r.node.streams[0].finish({ code: 1 })
    await r.until(r.ended(a.runId))
    expect(r.posted.find((m) => m.type === 'run.end')!.summary).toMatchObject({ ok: false, state: 'failed', problem: 'no-report' })
    expect((await r.folders.list())[0]).toMatchObject({ state: 'failed', problem: 'no-report' })
    expect(await r.ask({ type: 'results', runId: a.runId, offset: 0 })).toMatchObject({ ok: false, problem: 'no-report' })
  })

  it('cancels a run, records it as cancelled, and lets the next one start', async () => {
    const r = rig()
    const { root } = project()
    const a = await r.ask({ type: 'run', root, dir: '', scope: 'all' })
    expect(await r.ask({ type: 'cancel', runId: a.runId })).toEqual({ v: 1, ok: true, cancelled: true })
    expect(r.node.streams[0].stopped).toBe(true)
    await r.until(r.ended(a.runId))
    expect((await r.folders.list())[0]).toMatchObject({ runId: a.runId, state: 'cancelled' })
    expect((await r.ask({ type: 'run', root, dir: '', scope: 'all' })).ok).toBe(true)
  })

  it('records a run past its time limit as timed out', async () => {
    const r = rig()
    const { root } = project()
    const a = await r.ask({ type: 'run', root, dir: '', scope: 'all' })
    r.node.streams[0].finish({ code: null, failure: 'timeout' })
    await r.until(r.ended(a.runId))
    expect((await r.folders.list())[0]).toMatchObject({ state: 'timeout' })
  })

  it('sends a screenshot in pieces, and nothing outside the run’s folder', async () => {
    const r = rig()
    const { root } = project()
    const runId = await ranAll(r, root)
    const pieces: Buffer[] = []
    let offset: number | null = 0
    while (offset !== null) {
      const a: Record<string, any> = await r.ask({ type: 'shot', runId, key: keyOf(root, 'fails'), attempt: 0, index: 0, offset })
      expect(a).toMatchObject({ ok: true, size: PNG.length, type: 'image/png' })
      expect(Buffer.byteLength(JSON.stringify(a))).toBeLessThan(60_000)
      pieces.push(Buffer.from(a.data, 'base64'))
      offset = a.next
    }
    expect(pieces.length).toBe(3)
    expect(Buffer.concat(pieces).equals(PNG)).toBe(true)
    expect(await r.ask({ type: 'shot', runId, key: keyOf(root, 'group › leaks'), attempt: 0, index: 0, offset: 0 })).toMatchObject({ ok: false, problem: 'outside' })
    expect(await r.ask({ type: 'shot', runId, key: keyOf(root, 'fails'), attempt: 0, index: 1, offset: 0 })).toMatchObject({ ok: false, problem: 'not-image' })
    expect(await r.ask({ type: 'shot', runId, key: keyOf(root, 'fails'), attempt: 5, index: 0, offset: 0 })).toMatchObject({ ok: false, problem: 'not-found' })
    expect(await r.ask({ type: 'shot', runId, key: keyOf(root, 'fails'), attempt: 0, index: 0, offset: -1 })).toMatchObject({ ok: false, problem: 'bad-input' })
  })

  it('opens a trace in Playwright’s viewer, at most three at once', async () => {
    const r = rig()
    const { root, cli } = project()
    const runId = await ranAll(r, root)
    for (let i = 0; i < 3; i++) expect(await r.ask({ type: 'trace', runId, key: keyOf(root, 'fails'), attempt: 0, index: 1 })).toEqual({ v: 1, ok: true })
    expect(r.traces[0]).toMatchObject({ cli, file: path.join(r.folders.outputDir(runId), 'a-fails', 'trace.zip'), cwd: root })
    expect(await r.ask({ type: 'trace', runId, key: keyOf(root, 'fails'), attempt: 0, index: 1 })).toMatchObject({ ok: false, problem: 'too-many' })
    r.traces[0].end()
    await new Promise((res) => setImmediate(res))
    expect((await r.ask({ type: 'trace', runId, key: keyOf(root, 'fails'), attempt: 0, index: 1 })).ok).toBe(true)
    expect(await r.ask({ type: 'trace', runId, key: keyOf(root, 'group › leaks'), attempt: 0, index: 1 })).toMatchObject({ ok: false, problem: 'outside' })
    expect(await r.ask({ type: 'trace', runId, key: keyOf(root, 'fails'), attempt: 0, index: 0 })).toMatchObject({ ok: false, problem: 'not-trace' })
  })

  it('installs Chromium once for an approved plan', async () => {
    const r = rig()
    const { root, cli } = project()
    const plan = await r.ask({ type: 'installPlan', root, dir: '' })
    expect(plan).toMatchObject({ ok: true, browsers: [{ title: 'Chrome for Testing 159 (playwright chromium v1255)', folder: 'C:\\pw\\chromium-1255' }] })
    expect(r.node.calls.at(-1)).toMatchObject({ args: [cli, 'install', '--dry-run', 'chromium'], timeoutMs: 12_000, cwd: root })
    const a = await r.ask({ type: 'install', planId: plan.planId })
    expect(a).toMatchObject({ ok: true })
    expect(r.node.streams[0]).toMatchObject({ args: [cli, 'install', 'chromium'], timeoutMs: 30 * 60 * 1000, cwd: root })
    expect(await r.ask({ type: 'install', planId: plan.planId })).toMatchObject({ ok: false, problem: 'no-plan' })
    expect(await r.ask({ type: 'install', planId: 'nope' })).toMatchObject({ ok: false, problem: 'no-plan' })
    expect(await r.ask({ type: 'run', root, dir: '', scope: 'all' })).toMatchObject({ ok: false, problem: 'busy' })
    r.node.streams[0].say('Chrome downloaded to C:\\pw\\chromium-1255\n')
    r.node.streams[0].finish({ code: 0 })
    await r.until(r.ended(a.runId))
    expect(r.posted.find((m) => m.type === 'run.end')).toMatchObject({ kind: 'install', summary: { ok: true } })
    expect(await r.ask({ type: 'output', runId: a.runId })).toEqual({ v: 1, ok: true, text: 'Chrome downloaded to C:\\pw\\chromium-1255\n', progress: null })
  })

  it('lets a plan expire after five minutes', async () => {
    const r = rig()
    const { root } = project()
    const plan = await r.ask({ type: 'installPlan', root, dir: '' })
    await r.advance(5 * 60_000 + FLUSH_MS)
    expect(await r.ask({ type: 'install', planId: plan.planId })).toMatchObject({ ok: false, problem: 'no-plan' })
  })

  it('lets a run go on with no panel watching, and still answers its results', async () => {
    const r = rig()
    const { root } = project()
    const a = await r.ask({ type: 'run', root, dir: '', scope: 'all' })
    r.node.streams[0].say('[1/3] [chromium] › a.spec.ts:3:1 › passes\n')
    await r.advance(10 * 60_000)
    expect(r.node.streams[0].stopped).toBe(false)
    expect(await r.ask({ type: 'output', runId: a.runId })).toEqual({ v: 1, ok: true, text: '[1/3] [chromium] › a.spec.ts:3:1 › passes\n', progress: { done: 1, total: 3 } })
    writeFileSync(r.folders.reportFile(a.runId), reportJson(root, r.folders.outputDir(a.runId)))
    r.node.streams[0].finish({ code: 1 })
    await r.until(r.ended(a.runId))
    expect(await r.ask({ type: 'results', runId: a.runId, offset: 0 })).toMatchObject({ ok: true, total: 3 })
  })

  it('finds its earlier runs after a restart, and reads their results from disk', async () => {
    const first = rig()
    const { root } = project()
    const runId = await ranAll(first, root)
    first.server.stop()
    const again = rig({ base: first.base })
    const s = await again.ask({ type: 'status', root })
    expect(s.runs.map((x: any) => x.runId)).toEqual([runId])
    expect(await again.ask({ type: 'results', runId, offset: 0 })).toMatchObject({ ok: true, total: 3 })
    expect((await again.ask({ type: 'status', root: temp() })).runs).toEqual([])
  })

  it('says a run the plugin stopping cut short was cancelled', async () => {
    const first = rig()
    const { root } = project()
    const a = await first.ask({ type: 'run', root, dir: '', scope: 'all' })
    first.server.stop()
    const again = rig({ base: first.base })
    expect((await again.ask({ type: 'status', root })).runs[0]).toMatchObject({ runId: a.runId, state: 'cancelled' })
  })

  // The final review: answers and posts that carry text of any length must fit Astera's limits, Korean text included
  describe('answers that carry long text', () => {
    const fits = (a: unknown, max = 60_000) => expect(Buffer.byteLength(JSON.stringify(a))).toBeLessThanOrEqual(max)

    it('keeps status within one answer with ten runs that each left a long error', async () => {
      const r = rig()
      const { root } = project()
      for (let i = 1; i <= 10; i++) {
        const runId = `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`
        await r.folders.make(runId)
        await r.folders.write(runId, { runId, kind: 'test', root, folder: root, dir: '', config: 'playwright.config.ts', scope: 'all', command: 'test', startedAt: i, endedAt: i, commit: null, dirty: null, state: 'timeout', detail: '웹 서버가 응답하지 않습니다. '.repeat(250) })
      }
      const s = await r.ask({ type: 'status', root })
      expect(s).toMatchObject({ ok: true })
      expect(s.runs).toHaveLength(10)
      fits(s)
    })

    it('keeps a run’s output within one answer, ending as the run’s output ends', async () => {
      const r = rig()
      const { root } = project()
      const a = await r.ask({ type: 'run', root, dir: '', scope: 'all' })
      const lines = Array.from({ length: 2000 }, (_, i) => `[${i}/2000] [chromium] › 테스트 ${i}\n`).join('')
      r.node.streams[0].say(lines)
      const o = await r.ask({ type: 'output', runId: a.runId })
      expect(o.ok).toBe(true)
      fits(o)
      expect(o.text.endsWith('[1999/2000] [chromium] › 테스트 1999\n')).toBe(true)
    })

    it('keeps the first page of results within one answer beside its record and errors', async () => {
      const r = rig()
      const { root } = project()
      const a = await r.ask({ type: 'run', root, dir: '', scope: 'all' })
      const j = JSON.parse(reportJson(root, r.folders.outputDir(a.runId)))
      j.suites[0].specs = Array.from({ length: 1500 }, (_, i) => spec(`id${i}`, `테스트 ${i}`, i + 1, { status: 'expected', results: [{ status: 'passed', duration: 1, errors: [], attachments: [] }] }))
      j.errors = Array.from({ length: 12 }, () => ({ message: '설정 오류 '.repeat(800) }))
      writeFileSync(r.folders.reportFile(a.runId), JSON.stringify(j))
      r.node.streams[0].finish({ code: 1 })
      await r.until(r.ended(a.runId))
      const page = await r.ask({ type: 'results', runId: a.runId, offset: 0 })
      expect(page).toMatchObject({ ok: true, offset: 0 })
      expect(page.items.length).toBeGreaterThan(0)
      expect(page.errors.length).toBeGreaterThan(0)
      fits(page)
    })

    it('keeps a list’s end within one post when its files fail with long Korean errors', async () => {
      const r = rig()
      const { root } = project()
      const j = JSON.parse(listJson(root))
      j.errors = Array.from({ length: 12 }, (_, i) => ({ message: `파일 ${i}을 읽지 못했습니다. `.repeat(300), location: { file: path.join(root, 'tests', `b${i}.spec.ts`), line: 1, column: 1 } }))
      const runId = await listed(r, root, JSON.stringify(j))
      const end = r.posted.find((m) => m.type === 'run.end' && m.runId === runId)!
      expect(end.summary.ok).toBe(true)
      fits(end, 64 * 1024)
    })
  })

  it('keeps the newest ten runs', async () => {
    const r = rig()
    const { root } = project()
    const ids: string[] = []
    for (let i = 0; i < 11; i++) {
      ids.push(await ranAll(r, root, []))
      await r.advance(1000)
    }
    const runs = await r.folders.list()
    expect(runs).toHaveLength(10)
    expect(existsSync(path.join(r.base, ids[0]))).toBe(false)
  })

  it('ends a running test and every open trace when it stops', async () => {
    const r = rig()
    const { root } = project()
    const runId = await ranAll(r, root)
    await r.ask({ type: 'trace', runId, key: keyOf(root, 'fails'), attempt: 0, index: 1 })
    await r.ask({ type: 'run', root, dir: '', scope: 'all' })
    r.server.stop()
    expect(r.node.streams.at(-1)!.stopped).toBe(true)
    expect(r.traces[0].stopped).toBe(true)
  })
})

/** The regex escape the filter uses. */
function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
