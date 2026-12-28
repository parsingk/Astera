// The Host's server run service (server runs design §5.2, §5.5, §5.6): a paired computer's ▶ on a server project, over
// a real PtyRegistry whose spawner records what it was asked and never starts a process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PtyRegistry, type RegistryPty } from '../registry'
import { t } from '../../core/i18n'
import type { RunConfig } from '../../core/run/config'
import { createServerRuns, SERVER_RUNS_LIVE_MAX, type ServerRuns, type ServerRunsAnswer } from './serverRuns'

type FakePty = RegistryPty & { exit(c: number): void; written: string[] }

let dir: string
let root: string
let configsFile: string
let spawned: Array<{ file: string; args: string[] | string; opts: { cwd: string; env: Record<string, string | undefined> }; pty: FakePty }>
let registry: PtyRegistry
let runs: ServerRuns
let loginPath: string | null
let exits: Array<{ runId: string; status: string; cwd: string }>

const build: RunConfig = { id: 'user:build', name: 'build', type: 'shell', command: 'make' }
const main: RunConfig = { id: 'user:main', name: 'main', type: 'shell', command: 'serve', beforeLaunch: ['user:build'] }
const dev: RunConfig = { id: 'user:dev', name: 'dev', type: 'shell', command: 'vite' }
const many: RunConfig = { id: 'user:many', name: 'many', type: 'shell', command: 'sleep 9', allowMultipleInstances: true }

async function store(list: RunConfig[]): Promise<void> {
  await fs.writeFile(configsFile, JSON.stringify({ [root]: list }), 'utf8')
}

function service(): ServerRuns {
  return createServerRuns({
    registry,
    platform: 'linux',
    env: { PATH: '/usr/bin:/bin', HOME: '/home/u' },
    configsFile,
    loginPath: { fresh: async () => loginPath, current: () => loginPath },
    log: () => {},
    t: (key, params) => t('en', key as never, params),
    onExited: (s, cwd) => void exits.push({ runId: s.runId, status: s.status, cwd })
  })
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-srvruns-'))
  root = path.join(dir, 'proj')
  await fs.mkdir(path.join(root, 'sub'), { recursive: true })
  await fs.mkdir(path.join(root, 'src', 'main', 'java', 'com', 'x'), { recursive: true })
  await fs.writeFile(path.join(root, 'src', 'main', 'java', 'com', 'x', 'App.java'), 'class App {}', 'utf8')
  await fs.writeFile(path.join(root, 'package.json'), '{}', 'utf8')
  await fs.writeFile(path.join(root, '.env'), 'TOKEN=1', 'utf8')
  await fs.writeFile(path.join(dir, 'outside.txt'), 'x', 'utf8')
  configsFile = path.join(dir, 'run-configs.json')
  spawned = []
  loginPath = null
  exits = []
  registry = new PtyRegistry({
    spawn: (file, args, opts) => {
      let onExit: (e: { exitCode: number }) => void = () => {}
      const pty: FakePty = {
        pid: 3000 + spawned.length,
        written: [],
        onData: () => {},
        onExit: (cb) => {
          onExit = cb
        },
        write: (d: string) => void pty.written.push(d),
        resize() {},
        // As a real kill does, the exit comes a little later
        kill: () => void setTimeout(() => pty.exit(143), 5),
        pause() {},
        resume() {},
        exit: (c) => onExit({ exitCode: c })
      }
      spawned.push({ file, args, opts: opts as never, pty })
      return pty
    },
    log: () => {}
  })
  runs = service()
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const press = (configId: string, by = 'c1'): ReturnType<ServerRuns['start']> => runs.start({ root, projectId: 'p1', configId, by })
const answer = (caller = 'c1'): Promise<ServerRunsAnswer> => runs.watch({ root, caller, wait: 0 })
const live = (a: ServerRunsAnswer): ServerRunsAnswer['runs'] => a.runs.filter((r) => r.status !== 'exited')
const ptyOf = (runId: string): FakePty => {
  const e = registry.list().find((x) => x.meta?.id === runId)
  return spawned.find((s) => s.pty.pid === e?.pid)!.pty
}

describe('createServerRuns', () => {
  it('starts a configuration and lists it to its starter and, marked, to another computer', async () => {
    await store([dev])
    const { firstRunId, launchId } = await press('user:dev')
    const mine = await answer('c1')
    expect(mine.runs).toEqual([
      expect.objectContaining({ runId: firstRunId, configId: 'user:dev', configName: 'dev', command: 'vite', status: 'running', cwd: '', byOther: false, launchId })
    ])
    expect(mine.runs[0].ptyId).toBe(registry.list()[0].id)
    expect(registry.metaOf(mine.runs[0].ptyId!)).toMatchObject({ kind: 'server-run', id: firstRunId, restore: { projectId: 'p1', by: 'c1', launchId } })
    expect((await answer('c2')).runs[0].byOther).toBe(true)
    expect(spawned[0]).toMatchObject({ file: 'sh', args: ['-c', 'vite'], opts: { cwd: root } })
  })

  it('runs a before-launch task first and records the failure of the step it stops', async () => {
    await store([build, main])
    const { firstRunId, launchId } = await press('user:main')
    expect((await answer()).runs.map((r) => r.configName)).toEqual(['build'])
    ptyOf(firstRunId).exit(1)
    await vi.waitFor(async () => expect((await answer()).launches).toEqual([{ launchId, failed: { configName: 'main', reason: 'build ended with code 1' } }]))
    expect((await answer()).runs.map((r) => r.configName)).toEqual(['build'])
  })

  // Real check (server runs): the reason came in the server's language beside the pressing computer's own words
  it("words a launch's failure and its refusals in the pressing computer's language", async () => {
    await store([build, main, many])
    const { firstRunId, launchId } = await runs.start({ root, projectId: 'p1', configId: 'user:main', by: 'c1', lang: 'ko' })
    ptyOf(firstRunId).exit(1)
    await vi.waitFor(async () =>
      expect((await answer()).launches).toEqual([{ launchId, failed: { configName: 'main', reason: t('ko', 'serverRun.stepExited', { name: 'build', code: 1 }) } }])
    )
    for (let i = 0; i < SERVER_RUNS_LIVE_MAX; i++) await press('user:many')
    await expect(runs.start({ root, projectId: 'p1', configId: 'user:many', by: 'c1', lang: 'ko' })).rejects.toMatchObject({
      code: 'RUNTIME_BUSY',
      message: t('ko', 'serverRun.busy', { max: SERVER_RUNS_LIVE_MAX })
    })
  })

  it('moves the launch focus to the pressed configuration once it starts', async () => {
    await store([build, main])
    const { firstRunId, launchId } = await press('user:main')
    ptyOf(firstRunId).exit(0)
    await vi.waitFor(async () => expect((await answer()).runs.map((r) => r.configName)).toEqual(['build', 'main']))
    const a = await answer()
    expect(a.launches).toEqual([{ launchId, focusRunId: a.runs[1].runId }])
  })

  // Server tests (design §5.9): a run's end is where its test report is read
  it('tells onExited once when a run exits, with its working folder', async () => {
    await store([{ ...dev, cwd: 'sub' }])
    const { firstRunId } = await press('user:dev')
    expect(exits).toEqual([])
    ptyOf(firstRunId).exit(1)
    await vi.waitFor(() => expect(exits).toEqual([{ runId: firstRunId, status: 'exited', cwd: path.join(root, 'sub') }]))
  })

  // Final review (server tests), Important 2: a Host that leaves kills its runs, and a run killed so is not a run that
  // ended. A report folder then holds only the classes that finished, so its result would read passed. As on this
  // computer, whose app keeps nothing for a run it lost sight of, the run's earlier result stays.
  it('tells onExited of no run that ends once the Host is leaving, and still wakes the watch', async () => {
    await store([dev])
    const { firstRunId } = await press('user:dev')
    const before = await answer()
    runs.closing()
    ptyOf(firstRunId).exit(143)
    await vi.waitFor(async () => expect((await answer()).cursor).toBeGreaterThan(before.cursor))
    expect(exits).toEqual([])
  })

  it("adds append to the pressed configuration's command only, and tells onRoot its run", async () => {
    await store([build, { ...main, command: 'vitest run' }])
    const onRoot = vi.fn()
    const { firstRunId } = await runs.start({ root, projectId: 'p1', configId: 'user:main', by: 'c1', append: " -t 'a b'", onRoot })
    expect(spawned[0].args).toEqual(['-c', 'make'])
    expect(onRoot).not.toHaveBeenCalled()
    ptyOf(firstRunId).exit(0)
    await vi.waitFor(() => expect(spawned).toHaveLength(2))
    expect(spawned[1].args).toEqual(['-c', "vitest run -t 'a b'"])
    const mainRun = (await answer()).runs.find((r) => r.configName === 'main')!
    expect(onRoot).toHaveBeenCalledWith(mainRun.runId)
  })

  it('two presses of one configuration at once leave one live run', async () => {
    await store([dev])
    await Promise.all([press('user:dev'), press('user:dev')])
    expect(live(await answer()).length).toBe(1)
  })

  it('refuses a seventeenth live run', async () => {
    await store([many])
    for (let i = 0; i < SERVER_RUNS_LIVE_MAX; i++) await press('user:many')
    const before = (await answer()).launches
    await expect(press('user:many')).rejects.toMatchObject({ code: 'RUNTIME_BUSY', message: '16 runs are already going on the server' })
    expect(spawned).toHaveLength(SERVER_RUNS_LIVE_MAX)
    expect((await answer()).launches).toEqual(before)
  })

  // Final review (server runs), Minor 1: the cap was checked before the plan too, so ▶ on a running configuration, which
  // only restarts it, was refused with 16 runs going
  it('restarts a running configuration with sixteen runs going, since a restart adds none', async () => {
    await store([dev, many])
    const first = await press('user:dev')
    for (let i = 0; i < SERVER_RUNS_LIVE_MAX - 1; i++) await press('user:many')
    expect(live(await answer())).toHaveLength(SERVER_RUNS_LIVE_MAX)
    const again = await press('user:dev')
    expect(again.firstRunId).not.toBe(first.firstRunId)
    await vi.waitFor(async () => {
      const now = live(await answer())
      expect(now).toHaveLength(SERVER_RUNS_LIVE_MAX)
      expect(now.filter((r) => r.configId === 'user:dev').map((r) => r.runId)).toEqual([again.firstRunId])
    })
  })

  it('refuses a configuration it does not have, and one left incomplete', async () => {
    await store([{ id: 'user:empty', name: 'empty', type: 'shell', command: '' } as RunConfig])
    await expect(press('user:none')).rejects.toMatchObject({ code: 'CONFIG_NOT_FOUND' })
    await expect(press('user:empty')).rejects.toMatchObject({ code: 'CONFIG_INCOMPLETE' })
  })

  it('refuses a working folder that became a symlink out of the project after it was saved', async () => {
    await store([{ ...dev, cwd: 'sub' }])
    await fs.rm(path.join(root, 'sub'), { recursive: true })
    await fs.mkdir(path.join(dir, 'away'))
    try {
      await fs.symlink(path.join(dir, 'away'), path.join(root, 'sub'), 'junction')
    } catch {
      return // this machine may not make a link
    }
    await expect(press('user:dev')).rejects.toMatchObject({ code: 'CWD_REFUSED' })
    expect(spawned).toEqual([])
  })

  it('starts from the login shell PATH with the configuration env on top', async () => {
    loginPath = '/n/bin:/usr/bin'
    await store([dev, { ...build, env: { PATH: '/c' } }])
    await press('user:dev')
    expect(spawned[0].opts.env.PATH).toBe('/n/bin:/usr/bin:/bin')
    expect(spawned[0].opts.env.HOME).toBe('/home/u')
    await press('user:build')
    expect(spawned[1].opts.env.PATH).toBe('/c')
  })

  it('a watch answers at once for an unknown cursor and waits for a change past a known one', async () => {
    await store([dev])
    const first = await runs.watch({ root, caller: 'c1', wait: 25_000 })
    expect(first.runs).toEqual([])
    let settled = false
    const next = runs.watch({ root, caller: 'c1', cursor: first.cursor, wait: 25_000 }).then((a) => ((settled = true), a))
    await new Promise((r) => setTimeout(r, 30))
    expect(settled).toBe(false)
    await press('user:dev')
    const a = await next
    expect(a.cursor).not.toBe(first.cursor)
    expect(a.runs).toHaveLength(1)
    // Nothing changes: the wait runs out and answers the same
    const quiet = await runs.watch({ root, caller: 'c1', cursor: (await answer()).cursor, wait: 20 })
    expect(quiet.runs).toHaveLength(1)
    // An abort answers at once
    const ac = new AbortController()
    const aborted = runs.watch({ root, caller: 'c1', cursor: quiet.cursor, wait: 25_000, signal: ac.signal })
    ac.abort()
    await expect(aborted).resolves.toMatchObject({ cursor: quiet.cursor })
  })

  it('a new service (the Host restarted) lists no runs', async () => {
    await store([dev])
    const before = await (await press('user:dev'), answer())
    const again = service()
    const a = await again.watch({ root, caller: 'c1', cursor: before.cursor, wait: 25_000 })
    expect(a.runs).toEqual([])
    // Final review (server runs), Important 2: the app saw its runs vanish and could not say they ended with the Host.
    // Each service names itself, so a computer tells a restart from runs dismissed elsewhere
    expect(a.service).toEqual(expect.any(String))
    expect(a.service).not.toBe(before.service)
    expect((await answer()).service).toBe(before.service)
  })

  // Final review (server runs), Minor 11: a run's times are the server's clock, and the app's running time took them
  // against its own. The answer carries the server's clock for the app to correct by
  it("carries the server's clock beside the runs' times", async () => {
    const was = Date.now()
    const a = await answer()
    expect(a.now).toBeGreaterThanOrEqual(was)
    expect(a.now).toBeLessThanOrEqual(Date.now())
  })

  // Final review (server runs), Important 3: a configuration save on another computer reached a waiting watch only when
  // its wait ran out
  it('wakes a waiting watch when told the configurations changed', async () => {
    const first = await answer()
    let settled = false
    const next = runs.watch({ root, caller: 'c1', cursor: first.cursor, wait: 25_000 }).then((a) => ((settled = true), a))
    await new Promise((r) => setTimeout(r, 20))
    expect(settled).toBe(false)
    runs.changed(root)
    expect((await next).cursor).not.toBe(first.cursor)
  })

  // Remote status real check, finding B: a stop ends what the run started, not its pty's process alone
  it('a stop ends the run\u2019s processes through the tree ender it was given, by the pty\u2019s pid', async () => {
    const asked: number[] = []
    runs = createServerRuns({
      registry,
      platform: 'linux',
      env: { PATH: '/usr/bin:/bin', HOME: '/home/u' },
      configsFile,
      loginPath: { fresh: async () => loginPath, current: () => loginPath },
      log: () => {},
      t: (key, params) => t('en', key as never, params),
      endTree: async (pid) => void asked.push(pid)
    })
    await store([dev])
    const { firstRunId } = await press('user:dev')
    expect(runs.stop(firstRunId)).toBe(true)
    expect(asked).toEqual([spawned[0]!.pty.pid])
    await vi.waitFor(async () => expect((await answer()).runs[0]).toMatchObject({ status: 'exited', stopped: true }))
  })

  it('stops and dismisses a run, and says no for one it does not hold', async () => {
    await store([dev])
    const { firstRunId } = await press('user:dev')
    expect(runs.stop(firstRunId)).toBe(true)
    await vi.waitFor(async () => expect((await answer()).runs[0]).toMatchObject({ status: 'exited', stopped: true }))
    expect(runs.dismiss(firstRunId)).toBe(true)
    expect((await answer()).runs).toEqual([])
    expect(runs.stop('nope')).toBe(false)
    expect(runs.dismiss('nope')).toBe(false)
    expect(runs.rootOf(firstRunId)).toBeNull()
  })

  it('resolves a console path under the run folder, then the source roots, never a credential file or a path outside', async () => {
    await store([dev])
    const { firstRunId } = await press('user:dev')
    expect(runs.rootOf(firstRunId)).toBe(root)
    await expect(runs.link(firstRunId, 'package.json')).resolves.toEqual({ rel: 'package.json' })
    await expect(runs.link(firstRunId, 'com/x/App.java')).resolves.toEqual({ rel: 'src/main/java/com/x/App.java' })
    await expect(runs.link(firstRunId, '.env')).resolves.toBeNull()
    await expect(runs.link(firstRunId, '../outside.txt')).resolves.toBeNull()
    await expect(runs.link(firstRunId, path.join(dir, 'outside.txt'))).resolves.toBeNull()
    await expect(runs.link(firstRunId, 'sub')).resolves.toBeNull()
    await expect(runs.link('nope', 'package.json')).resolves.toBeNull()
  })

  it("types as the computer that sent it, and sizes by the sessions' rule", async () => {
    await store([dev])
    const { firstRunId } = await press('user:dev')
    const write = vi.spyOn(registry, 'write')
    const resizeFor = vi.spyOn(registry, 'resizeFor')
    const ptyId = (await answer()).runs[0].ptyId!
    expect(runs.input(firstRunId, 'y\r', 'c2')).toBe(true)
    expect(write).toHaveBeenCalledWith(ptyId, 'y\r', { person: true, side: 'controller:c2' })
    runs.resize(firstRunId, 100, 30, 'c2')
    expect(resizeFor).toHaveBeenCalledWith(ptyId, 'controller:c2', 100, 30)
    expect(runs.input('nope', 'x', 'c2')).toBe(false)
    expect(runs.resize('nope', 1, 1, 'c2')).toBe(false)
  })

  it('answers the recent output of a run, and null for one it does not hold', async () => {
    await store([dev])
    const { firstRunId } = await press('user:dev')
    expect(runs.output(firstRunId)).toEqual({ text: '', end: 0 })
    expect(runs.output('nope')).toBeNull()
  })

  // Remote render and outputs design §7.4: a finished run's outputs ride on its row and live as long as it does
  const outputs = { total: 1, cut: false, files: [{ rel: 'out/a.mp4', kind: 'video' as const, size: 9, mtimeMs: 1 }] }
  it('a run row carries the outputs set for it, and a watcher waiting hears of them', async () => {
    await store([dev])
    const { firstRunId } = await press('user:dev')
    ptyOf(firstRunId).exit(0)
    await vi.waitFor(async () => expect((await answer()).runs[0].status).toBe('exited'))
    const before = await answer()
    expect(before.runs[0]).not.toHaveProperty('outputs')
    let settled = false
    const next = runs.watch({ root, caller: 'c1', cursor: before.cursor, wait: 25_000 }).then((a) => ((settled = true), a))
    await new Promise((r) => setTimeout(r, 30))
    expect(settled).toBe(false)
    runs.setOutputs(firstRunId, outputs)
    const a = await next
    expect(a.cursor).not.toBe(before.cursor)
    expect(a.runs[0].outputs).toEqual(outputs)
    expect((await answer('c2')).runs[0].outputs).toEqual(outputs)
  })

  it('outputs set for a run it does not hold are ignored, and wake nobody', async () => {
    await store([dev])
    const first = await answer()
    expect(() => runs.setOutputs('nope', outputs)).not.toThrow()
    expect((await answer()).cursor).toBe(first.cursor)
  })

  it('a dismissed run takes its outputs with it, and a rerun starts with none', async () => {
    await store([dev])
    const { firstRunId } = await press('user:dev')
    ptyOf(firstRunId).exit(0)
    await vi.waitFor(async () => expect((await answer()).runs[0].status).toBe('exited'))
    runs.setOutputs(firstRunId, outputs)
    // ▶ again: the new run takes the finished one's seat under a new id
    const again = await press('user:dev')
    expect(again.firstRunId).not.toBe(firstRunId)
    const rows = (await answer()).runs
    expect(rows).toHaveLength(1)
    expect(rows[0]).not.toHaveProperty('outputs')
    // a late answer for the run that is gone changes nothing
    runs.setOutputs(firstRunId, outputs)
    expect((await answer()).runs[0]).not.toHaveProperty('outputs')
    ptyOf(again.firstRunId).exit(0)
    await vi.waitFor(async () => expect((await answer()).runs[0].status).toBe('exited'))
    runs.setOutputs(again.firstRunId, outputs)
    expect(runs.dismiss(again.firstRunId)).toBe(true)
    expect((await answer()).runs).toEqual([])
  })
})

describe('every live server run at once (a Runtime\u2019s overview and stop-all)', () => {
  it('lists a running run with its pty, its configuration\u2019s name, its start and who started it', async () => {
    await store([dev])
    const { firstRunId } = await press('user:dev', 'c7')
    const live = runs.live()
    expect(live).toEqual([{ runId: firstRunId, ptyId: registry.list()[0].id, configName: 'dev', startedAt: expect.any(Number), by: 'c7' }])
  })

  it('lists the runs of every project and leaves out one that has exited', async () => {
    await store([dev, many])
    const a = await press('user:dev', 'c1')
    const b = await press('user:many', 'c2')
    expect(runs.live().map((r) => r.runId).sort()).toEqual([a.firstRunId, b.firstRunId].sort())
    ptyOf(a.firstRunId).exit(0)
    expect(runs.live().map((r) => r.runId)).toEqual([b.firstRunId])
  })
})
