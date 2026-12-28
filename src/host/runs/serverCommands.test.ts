// The run-configs and consoles commands a paired computer sends (server runs design §5.3): who may send which, by project
// and run id, with each refusal the status the screens read.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { emptyState, type OrchState } from '../../core/orchestration/state'
import { serverRunCommand } from './serverCommands'
import { ServerRunRefused, type ServerRuns } from './serverRuns'
import { configsRevision } from './configs'
import type { ServerTests } from './serverTests'
import type { MediaProbe } from '../media/probe'
import type { RunConfig } from '../../core/run/config'
import type { TestCase, TestRunResult } from '../../core/tests/model'

const NOW = '2026-12-23T00:00:00.000Z'
let dirs: string[] = []
afterEach(async () => {
  for (const d of dirs) await fs.rm(d, { recursive: true, force: true })
  dirs = []
})

type Principal = { clientId: string; name: string; permission: 'full-control' | 'read-only'; kind?: 'person' | 'agent' | 'unsaid' }
const person: Principal = { clientId: 'c1', name: 'laptop', permission: 'full-control', kind: 'person' }
const reader: Principal = { ...person, permission: 'read-only' }

async function rig(o: { start?: ServerRuns['start']; appAttached?: boolean; results?: TestRunResult[]; probe?: MediaProbe['probe'] } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-srvcmd-'))
  dirs.push(dir)
  const root = path.join(dir, 'web')
  await fs.mkdir(root)
  await fs.writeFile(path.join(root, 'package.json'), '{"scripts":{"dev":"vite"}}', 'utf8')
  const configsFile = path.join(dir, 'run-configs.json')
  const state: OrchState = { ...emptyState(), projects: [{ id: 'p1', path: root, name: 'web', addedAt: NOW }] }
  const roots = new Map<string, string>([['run-1', root], ['run-far', path.join(dir, 'elsewhere')]])
  const runs = {
    start: vi.fn(o.start ?? (async () => ({ launchId: 'L1', firstRunId: 'run-1' }))),
    stop: vi.fn(() => true),
    dismiss: vi.fn(() => true),
    input: vi.fn(() => true),
    resize: vi.fn(() => true),
    output: vi.fn(() => ({ text: 'hi', end: 2 })),
    link: vi.fn(async (_id: string, target: string) => (target === 'package.json' ? { rel: 'package.json' } : null)),
    watch: vi.fn(async () => ({ cursor: 3, service: 's1', now: 5, runs: [], launches: [] })),
    rootOf: vi.fn((id: string) => roots.get(id) ?? null),
    changed: vi.fn(),
    closing: vi.fn(),
    setOutputs: vi.fn(),
    live: vi.fn(() => [])
  } satisfies ServerRuns
  const tests = {
    recordExit: vi.fn(async () => false),
    markRerun: vi.fn(),
    list: vi.fn(async (_root: string) => o.results ?? []),
    forgetGone: vi.fn(async () => {}),
    seqOf: vi.fn(() => 7)
  } satisfies ServerTests
  const probe = { probe: vi.fn<MediaProbe['probe']>(o.probe ?? (async () => ({ width: 2, height: 1 }))) } satisfies MediaProbe
  const run = (cmd: string, args: Record<string, unknown> = {}, principal: Principal = person, agent = false) =>
    serverRunCommand({
      cmd,
      args,
      caller: { principal: principal as never, agent },
      state,
      runs,
      tests,
      probe,
      configsFile,
      platform: 'linux',
      appAttached: () => o.appAttached ?? false,
      loginPath: { fresh: async () => '/home/u/.nvm/bin' },
      helpers: {
        jdks: vi.fn(async () => []),
        pythonInterpreters: vi.fn(async () => []),
        dotnetProjects: vi.fn(async () => [])
      }
    })
  return { run, runs, tests, probe, root, configsFile, dir }
}

const READS = ['run-configs-get', 'run-configs-helpers', 'consoles-watch', 'consoles-output', 'consoles-link', 'tests-list', 'media-probe', 'files-link']
const CONTROLS = ['run-configs-set', 'consoles-start', 'consoles-stop', 'consoles-dismiss', 'consoles-input', 'consoles-resize', 'tests-rerun']

describe('serverRunCommand', () => {
  it('refuses every command to an agent, reads included', async () => {
    const h = await rig()
    for (const cmd of [...READS, ...CONTROLS]) {
      expect(await h.run(cmd, { root: 'p1', id: 'run-1' }, person, true), cmd).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
      expect(await h.run(cmd, { root: 'p1', id: 'run-1' }, { ...person, kind: 'agent' }), cmd).toMatchObject({ status: 403 })
    }
    expect(h.runs.start).not.toHaveBeenCalled()
  })

  it('refuses a control to a read-only pairing and answers its reads', async () => {
    const h = await rig()
    for (const cmd of CONTROLS) expect(await h.run(cmd, { root: 'p1', id: 'run-1', config: 'user:a' }, reader), cmd).toMatchObject({ status: 403 })
    expect(await h.run('consoles-watch', { root: 'p1', wait: 0 }, reader)).toEqual({
      status: 200,
      body: { cursor: 3, service: 's1', now: 5, runs: [], launches: [], configs: { revision: configsRevision([]), appAttached: false }, testsSeq: 7 }
    })
    expect(h.runs.watch).toHaveBeenCalledWith({ root: h.root, caller: 'c1', wait: 0 })
    expect(await h.run('consoles-output', { id: 'run-1' }, reader)).toEqual({ status: 200, body: { text: 'hi', end: 2 } })
    expect((await h.run('run-configs-get', { root: 'p1' }, reader)).status).toBe(200)
    expect(await h.run('run-configs-helpers', { root: 'p1' }, reader)).toEqual({ status: 200, body: { jdks: [], pythonInterpreters: [], dotnetProjects: [] } })
  })

  it('looks the helpers up with the login shell PATH first', async () => {
    const h = await rig()
    const helpers = {
      jdks: vi.fn(async (_env: NodeJS.ProcessEnv): Promise<unknown[]> => []),
      pythonInterpreters: vi.fn(async (_root: string, _env: NodeJS.ProcessEnv): Promise<unknown[]> => []),
      dotnetProjects: vi.fn(async (_root: string): Promise<string[]> => [])
    }
    await serverRunCommand({
      cmd: 'run-configs-helpers',
      args: { root: 'p1' },
      caller: { principal: person as never, agent: false },
      state: { ...emptyState(), projects: [{ id: 'p1', path: h.root, name: 'web', addedAt: NOW }] },
      runs: h.runs,
      tests: h.tests,
      probe: h.probe,
      configsFile: h.configsFile,
      platform: 'linux',
      appAttached: () => false,
      loginPath: { fresh: async () => '/home/u/.nvm/bin' },
      helpers
    })
    const env = helpers.jdks.mock.calls[0][0]
    expect(env.PATH?.startsWith('/home/u/.nvm/bin')).toBe(true)
    expect(helpers.pythonInterpreters).toHaveBeenCalledWith(h.root, env)
    expect(helpers.dotnetProjects).toHaveBeenCalledWith(h.root)
  })

  it('answers 404 for a project the server does not have, and for a run of none of its projects', async () => {
    const h = await rig()
    for (const cmd of ['run-configs-get', 'run-configs-set', 'run-configs-helpers', 'consoles-watch', 'consoles-start', 'tests-list', 'tests-rerun'])
      expect(await h.run(cmd, { root: 'nope', config: 'user:a' }), cmd).toMatchObject({ status: 404 })
    for (const cmd of ['consoles-stop', 'consoles-dismiss', 'consoles-input', 'consoles-resize', 'consoles-output', 'consoles-link']) {
      const args = { data: 'x', cols: 80, rows: 24, target: 'package.json' }
      expect(await h.run(cmd, { ...args, id: 'run-none' }), cmd).toMatchObject({ status: 404, body: { code: 'RUN_NOT_FOUND' } })
    }
    for (const cmd of ['consoles-input', 'consoles-resize', 'consoles-output', 'consoles-link']) {
      const args = { data: 'x', cols: 80, rows: 24, target: 'package.json' }
      expect(await h.run(cmd, { ...args, id: 'run-far' }), cmd).toMatchObject({ status: 404, body: { code: 'RUN_NOT_FOUND' } })
    }
    expect(h.runs.stop).not.toHaveBeenCalled()
  })

  // Final review (server runs), Minor 8: a run whose project left the server's list kept going and holding its port with
  // nothing able to stop it until the Host restarted. Ending a run the Host holds is always allowed
  it('stops and dismisses a run the Host holds whose project is no longer listed', async () => {
    const h = await rig()
    expect(await h.run('consoles-stop', { id: 'run-far' })).toEqual({ status: 200, body: { ok: true } })
    expect(h.runs.stop).toHaveBeenCalledWith('run-far')
    expect(await h.run('consoles-dismiss', { id: 'run-far' })).toEqual({ status: 200, body: { ok: true } })
    expect(h.runs.dismiss).toHaveBeenCalledWith('run-far')
  })

  it('maps a start refusal to its status: 429 busy, 404 unknown configuration, 409 incomplete or a folder out', async () => {
    const cases: Array<[ServerRunRefused['code'], number]> = [
      ['RUNTIME_BUSY', 429],
      ['CONFIG_NOT_FOUND', 404],
      ['CONFIG_INCOMPLETE', 409],
      ['CWD_REFUSED', 409],
      ['START_FAILED', 500]
    ]
    for (const [code, status] of cases) {
      const h = await rig({ start: async () => Promise.reject(new ServerRunRefused(code, 'no')) })
      expect(await h.run('consoles-start', { root: 'p1', config: 'user:a' }), code).toEqual({ status, body: { code, error: 'no' } })
    }
    const h = await rig()
    expect(await h.run('consoles-start', { root: 'p1', config: 'user:a' })).toEqual({ status: 200, body: { launchId: 'L1', firstRunId: 'run-1' } })
    expect(h.runs.start).toHaveBeenCalledWith({ root: h.root, projectId: 'p1', configId: 'user:a', by: 'c1' })
    expect(await h.run('consoles-start', { root: 'p1' })).toMatchObject({ status: 400 })
  })

  it("passes the pressing computer's language to the start, and only one this Astera knows", async () => {
    const h = await rig()
    await h.run('consoles-start', { root: 'p1', config: 'user:a', lang: 'ko' })
    expect(h.runs.start).toHaveBeenLastCalledWith({ root: h.root, projectId: 'p1', configId: 'user:a', by: 'c1', lang: 'ko' })
    await h.run('consoles-start', { root: 'p1', config: 'user:a', lang: 'xx' })
    expect(h.runs.start).toHaveBeenLastCalledWith({ root: h.root, projectId: 'p1', configId: 'user:a', by: 'c1' })
  })

  it('answers a console link only inside the project', async () => {
    const h = await rig()
    expect(await h.run('consoles-link', { id: 'run-1', target: 'package.json' })).toEqual({ status: 200, body: { rel: 'package.json' } })
    expect(await h.run('consoles-link', { id: 'run-1', target: '../x' })).toEqual({ status: 200, body: { rel: null } })
    expect(await h.run('consoles-link', { id: 'run-1', target: 'x'.repeat(4097) })).toMatchObject({ status: 400 })
  })

  it('types and sizes as the computer that sent it, within bounds', async () => {
    const h = await rig()
    expect(await h.run('consoles-input', { id: 'run-1', data: 'y\r' })).toEqual({ status: 200, body: { ok: true } })
    expect(h.runs.input).toHaveBeenCalledWith('run-1', 'y\r', 'c1')
    expect(await h.run('consoles-input', { id: 'run-1', data: 'x'.repeat(64 * 1024 + 1) })).toMatchObject({ status: 400 })
    expect(await h.run('consoles-input', { id: 'run-1' })).toMatchObject({ status: 400 })
    expect(await h.run('consoles-resize', { id: 'run-1', cols: 100, rows: 30 })).toEqual({ status: 200, body: { ok: true } })
    expect(h.runs.resize).toHaveBeenCalledWith('run-1', 100, 30, 'c1')
    for (const bad of [{ cols: 0, rows: 30 }, { cols: 1.5, rows: 30 }, { cols: 100 }]) expect(await h.run('consoles-resize', { id: 'run-1', ...bad })).toMatchObject({ status: 400 })
    h.runs.input.mockReturnValueOnce(false)
    expect(await h.run('consoles-input', { id: 'run-1', data: 'y' })).toMatchObject({ status: 409, body: { code: 'RUN_ENDED' } })
  })

  it('saves configurations through the server rules, and refuses while the app is attached', async () => {
    const h = await rig({ appAttached: true })
    const configs = [{ id: 'user:a', name: 'a', type: 'shell', command: 'echo a' }]
    expect(await h.run('run-configs-set', { root: 'p1', revision: configsRevision([]), configs })).toMatchObject({ status: 409, body: { code: 'APP_ATTACHED' } })
    expect(h.runs.changed).not.toHaveBeenCalled()
    const g = await rig()
    expect(await g.run('run-configs-set', { root: 'p1', revision: configsRevision([]), configs })).toMatchObject({ status: 200, body: { ok: true } })
    const got = await g.run('run-configs-get', { root: 'p1' })
    expect((got.body as { configs: Array<{ id: string }> }).configs.map((c) => c.id)).toContain('user:a')
    // Final review (server runs), Important 3: the other computers' watches answer now, with the new revision
    expect(g.runs.changed).toHaveBeenCalledWith(g.root)
    const watched = await g.run('consoles-watch', { root: 'p1', wait: 0 })
    expect((watched.body as { configs: unknown }).configs).toEqual({ revision: (got.body as { revision: string }).revision, appAttached: false })
  })

  // Final review (server runs), Important 3: a computer whose first read failed, or whose list another computer changed,
  // never read the list again. The watch says which revision is stored and whether the server's app holds it
  it("names the stored revision and the server app's hold in each watch answer, and no revision for a damaged file", async () => {
    const h = await rig({ appAttached: true })
    expect(((await h.run('consoles-watch', { root: 'p1', wait: 0 })).body as { configs: unknown }).configs).toEqual({ revision: configsRevision([]), appAttached: true })
    await fs.writeFile(h.configsFile, '{ broken', 'utf8')
    const damaged = await h.run('consoles-watch', { root: 'p1', wait: 0 })
    expect(damaged.status).toBe(200)
    expect((damaged.body as { configs: unknown }).configs).toEqual({ revision: null, appAttached: true })
  })

  it('answers 409 for a damaged configurations file', async () => {
    const h = await rig()
    await fs.writeFile(h.configsFile, '{ broken', 'utf8')
    expect(await h.run('run-configs-get', { root: 'p1' })).toMatchObject({ status: 409, body: { code: 'REPAIR_NEEDED' } })
    h.runs.start.mockRejectedValueOnce(new (await import('../../core/settings/repairNeeded')).RepairNeeded('damaged', 'run-configs.json'))
    expect(await h.run('consoles-start', { root: 'p1', config: 'user:a' })).toMatchObject({ status: 409, body: { code: 'REPAIR_NEEDED' } })
  })

  // Server tests (design §5.9, §5.10)
  describe('tests', () => {
    const pyCfg = { id: 'user:py', name: 'unit', type: 'pytest', interpreter: 'python3', testReport: { format: 'junit-xml', path: 'out/pytest.xml' } } as RunConfig
    const failing = (name: string): TestCase => ({ id: `tests/test_a.py::${name}`, file: 'tests/test_a.py', suite: [], name, status: 'failed' })
    const resultOf = (cases: TestCase[]): TestRunResult => ({
      schemaVersion: 1,
      projectPath: '/x',
      cwd: '/x',
      configId: 'user:py',
      configName: 'unit',
      format: 'junit-xml',
      runId: 'r0',
      startedAt: NOW,
      endedAt: NOW,
      outcome: 'failed',
      cases,
      counts: { passed: 0, failed: cases.length, skipped: 0, errored: 0 }
    })
    const store = async (file: string, root: string, list: RunConfig[]): Promise<void> => fs.writeFile(file, JSON.stringify({ [root]: list }), 'utf8')

    it("lists a project's results for a read-only pairing", async () => {
      const results = [resultOf([failing('test_one')])]
      const h = await rig({ results })
      expect(await h.run('tests-list', { root: 'p1' }, reader)).toEqual({ status: 200, body: { results } })
      expect(h.tests.list).toHaveBeenCalledWith(h.root)
    })

    it('refuses tests-rerun to a read-only pairing', async () => {
      const h = await rig()
      expect(await h.run('tests-rerun', { root: 'p1', config: 'user:py', failures: true }, reader)).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
      expect(h.runs.start).not.toHaveBeenCalled()
    })

    it('reruns only the failures: the filter on the pressed configuration, the mark on its run', async () => {
      const base = resultOf([failing('test_one'), failing('test_two')])
      const h = await rig({ results: [base] })
      await store(h.configsFile, h.root, [pyCfg])
      const answered = await h.run('tests-rerun', { root: 'p1', config: 'user:py', failures: true, lang: 'ko' })
      expect(answered).toEqual({ status: 200, body: { launchId: 'L1', firstRunId: 'run-1', scope: 'failures' } })
      const call = h.runs.start.mock.calls[0][0] as Parameters<ServerRuns['start']>[0]
      expect(call).toMatchObject({ root: h.root, projectId: 'p1', configId: 'user:py', by: 'c1', lang: 'ko' })
      expect(call.append).toBe(' tests/test_a.py::test_one tests/test_a.py::test_two')
      call.onRoot?.('run-9')
      expect(h.tests.markRerun).toHaveBeenCalledWith('run-9', base)
    })

    it('reruns the whole configuration when there is no result to narrow, and says why', async () => {
      const h = await rig()
      await store(h.configsFile, h.root, [pyCfg])
      expect(await h.run('tests-rerun', { root: 'p1', config: 'user:py', failures: true })).toEqual({
        status: 200,
        body: { launchId: 'L1', firstRunId: 'run-1', scope: 'all', why: 'not-narrowable' }
      })
      const call = h.runs.start.mock.calls[0][0] as Parameters<ServerRuns['start']>[0]
      expect(call.append ?? '').toBe('')
      expect(call.onRoot).toBeUndefined()
    })

    it('reruns the whole configuration when asked to', async () => {
      const h = await rig({ results: [resultOf([failing('test_one')])] })
      await store(h.configsFile, h.root, [pyCfg])
      expect(await h.run('tests-rerun', { root: 'p1', config: 'user:py' })).toEqual({ status: 200, body: { launchId: 'L1', firstRunId: 'run-1', scope: 'all' } })
      expect(h.tests.list).not.toHaveBeenCalled()
    })

    it('answers 404 for a configuration that is not stored, and 400 for none', async () => {
      const h = await rig()
      expect(await h.run('tests-rerun', { root: 'p1', config: 'user:none' })).toMatchObject({ status: 404, body: { code: 'CONFIG_NOT_FOUND' } })
      expect(await h.run('tests-rerun', { root: 'p1' })).toMatchObject({ status: 400 })
      expect(h.runs.start).not.toHaveBeenCalled()
    })

    it('maps a refused start as consoles-start does', async () => {
      const h = await rig({ start: async () => Promise.reject(new ServerRunRefused('RUNTIME_BUSY', 'busy')) })
      await store(h.configsFile, h.root, [pyCfg])
      expect(await h.run('tests-rerun', { root: 'p1', config: 'user:py' })).toEqual({ status: 429, body: { code: 'RUNTIME_BUSY', error: 'busy' } })
    })

    it('lets go of the results of configurations a save removed or stopped naming a report', async () => {
      const h = await rig()
      await store(h.configsFile, h.root, [pyCfg])
      const plain = { ...pyCfg, testReport: undefined }
      const answered = await h.run('run-configs-set', { root: 'p1', revision: configsRevision([pyCfg]), configs: [plain] })
      expect(answered).toMatchObject({ status: 200, body: { ok: true } })
      expect(h.tests.forgetGone).toHaveBeenCalledWith(h.root, [pyCfg], [expect.objectContaining({ id: 'user:py' })])
      expect(h.tests.forgetGone.mock.invocationCallOrder[0]).toBeLessThan(h.runs.changed.mock.invocationCallOrder[0])
    })
  })

  it('stops, dismisses and reads a run of the project', async () => {
    const h = await rig()
    expect(await h.run('consoles-stop', { id: 'run-1' })).toEqual({ status: 200, body: { ok: true } })
    expect(await h.run('consoles-dismiss', { id: 'run-1' })).toEqual({ status: 200, body: { ok: true } })
    h.runs.dismiss.mockReturnValueOnce(false)
    expect(await h.run('consoles-dismiss', { id: 'run-1' })).toMatchObject({ status: 409, body: { code: 'RUN_LIVE' } })
  })

  // Remote render and outputs design §7.5, §7.6: a media file's facts, for a person at a paired computer
  describe('media-probe', () => {
    const clip = async (h: Awaited<ReturnType<typeof rig>>, rel = 'out/clip.mp4'): Promise<void> => {
      await fs.mkdir(path.dirname(path.join(h.root, rel)), { recursive: true })
      await fs.writeFile(path.join(h.root, rel), 'x')
    }
    it('answers the facts of a project file, asked by its real path', async () => {
      const h = await rig()
      await clip(h)
      expect(await h.run('media-probe', { root: 'p1', path: 'out/clip.mp4' })).toEqual({ status: 200, body: { width: 2, height: 1 } })
      expect(h.probe.probe).toHaveBeenCalledTimes(1)
      expect(await fs.realpath(h.probe.probe.mock.calls[0][0])).toBe(await fs.realpath(path.join(h.root, 'out', 'clip.mp4')))
      expect(path.isAbsolute(h.probe.probe.mock.calls[0][0])).toBe(true)
    })
    it('answers a read-only pairing too', async () => {
      const h = await rig()
      await clip(h)
      expect((await h.run('media-probe', { root: 'p1', path: 'out/clip.mp4' }, reader)).status).toBe(200)
    })
    it('refuses an extension outside the table before reading anything', async () => {
      const h = await rig()
      for (const p of ['package.json', 'a.svg', 'list.m3u8', '', 7])
        expect(await h.run('media-probe', { root: 'p1', path: p }), String(p)).toMatchObject({ status: 400, body: { code: 'NOT_MEDIA' } })
      expect(h.probe.probe).not.toHaveBeenCalled()
    })
    it('says when there is no ffprobe and when it could not read the file', async () => {
      const none = await rig({ probe: async () => 'no-ffprobe' })
      await clip(none)
      expect(await none.run('media-probe', { root: 'p1', path: 'out/clip.mp4' })).toMatchObject({ status: 404, body: { code: 'NO_FFPROBE' } })
      const failed = await rig({ probe: async () => 'failed' })
      await clip(failed)
      expect(await failed.run('media-probe', { root: 'p1', path: 'out/clip.mp4' })).toMatchObject({ status: 422, body: { code: 'PROBE_FAILED' } })
    })
    // Final review Minor 3: ffprobe opens what it is given, and a named pipe called out/live.mp4 would be read for five
    // seconds, taking bytes meant for its real reader
    it('refuses what is not a regular file before ffprobe is run', async () => {
      const h = await rig()
      await fs.mkdir(path.join(h.root, 'out', 'folder.mp4'), { recursive: true })
      expect(await h.run('media-probe', { root: 'p1', path: 'out/folder.mp4' })).toMatchObject({ status: 400, body: { code: 'NOT_A_FILE' } })
      expect(h.probe.probe).not.toHaveBeenCalled()
    })
    it('refuses a path outside the project, a missing file and an unknown project by the read rules', async () => {
      const h = await rig()
      await fs.writeFile(path.join(h.dir, 'outside.mp4'), 'x')
      for (const p of ['../outside.mp4', path.join(h.dir, 'outside.mp4'), 'gone.mp4']) {
        const r = await h.run('media-probe', { root: 'p1', path: p })
        expect(r.status, p).toBeGreaterThanOrEqual(400)
        expect(r.status, p).toBeLessThan(500)
      }
      expect(await h.run('media-probe', { root: 'nope', path: 'a.mp4' })).toMatchObject({ status: 404, body: { code: 'ROOT_NOT_FOUND' } })
      expect(h.probe.probe).not.toHaveBeenCalled()
    })
  })

  // Remote render and outputs design §7.8: the file a path printed in a remote session names
  describe('files-link', () => {
    const files = async (h: Awaited<ReturnType<typeof rig>>): Promise<void> => {
      await fs.mkdir(path.join(h.root, 'out'), { recursive: true })
      await fs.writeFile(path.join(h.root, 'out', 'clip.mp4'), 'x')
      await fs.writeFile(path.join(h.dir, 'outside.txt'), 'x')
    }
    it('resolves from the given folder, and from the project root when none is given', async () => {
      const h = await rig()
      await files(h)
      expect(await h.run('files-link', { root: 'p1', cwd: path.join(h.root, 'out'), target: 'clip.mp4' })).toEqual({ status: 200, body: { rel: 'out/clip.mp4' } })
      expect(await h.run('files-link', { root: 'p1', target: 'out/clip.mp4' })).toEqual({ status: 200, body: { rel: 'out/clip.mp4' } })
      expect(await h.run('files-link', { root: 'p1', cwd: h.root, target: 'package.json' }, reader)).toEqual({ status: 200, body: { rel: 'package.json' } })
    })
    it('answers null for a target it cannot name a file for', async () => {
      const h = await rig()
      await files(h)
      for (const target of ['nope.txt', '../outside.txt', path.join(h.dir, 'outside.txt'), 'out'])
        expect(await h.run('files-link', { root: 'p1', target }), target).toEqual({ status: 200, body: { rel: null } })
    })
    it('answers null for a folder outside the project, a relative one, and one that is no text', async () => {
      const h = await rig()
      await files(h)
      for (const cwd of [h.dir, path.join(h.dir, 'elsewhere'), 'out', '', 7])
        expect(await h.run('files-link', { root: 'p1', cwd, target: 'package.json' }), String(cwd)).toEqual({ status: 200, body: { rel: null } })
    })
    it('refuses an empty or overlong target, and an unknown project', async () => {
      const h = await rig()
      for (const target of ['', 'x'.repeat(4097), 7, undefined])
        expect(await h.run('files-link', { root: 'p1', target }), String(target).slice(0, 8)).toMatchObject({ status: 400, body: { code: 'INVALID_TARGET' } })
      expect(await h.run('files-link', { root: 'nope', target: 'a' })).toMatchObject({ status: 404 })
    })
  })
})
