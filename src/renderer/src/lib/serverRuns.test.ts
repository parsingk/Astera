// A server project's runs on the app's side (server runs design §5.5, §5.8): one waiting request per server project in
// view, its rows read as the local Run tab reads runs, and the launches this computer pressed followed once.
import { describe, it, expect } from 'vitest'
import { configsKeyOf, createServerRunsLoop, endedWithHost, followLaunch, isLoopbackUrl, runStatusOf, serverRefusal, serverRunPick, serverRunShown, type ServerRunRow, type ServerRunsAnswer } from './serverRuns'
import { WATCH_BACKOFF_MS } from './serverWatch'
import type { RunConfig } from '../../../core/types'

const answer = (cursor: number, over: Partial<ServerRunsAnswer> = {}): ServerRunsAnswer => ({ cursor, runs: [], launches: [], ...over })

/** A loop over scripted answers: each watch takes the next, and the loop is stopped once they run out. */
function rig(script: Array<ServerRunsAnswer | null>, o: { up?: () => boolean; paused?: () => boolean } = {}) {
  const asked: Array<number | undefined> = []
  const slept: number[] = []
  const got: ServerRunsAnswer[] = []
  let loop: ReturnType<typeof createServerRunsLoop>
  const done = new Promise<void>((resolve) => {
    loop = createServerRunsLoop({
      watch: async (cursor) => {
        asked.push(cursor)
        if (script.length === 0) {
          loop.stop()
          resolve()
          return null
        }
        return script.shift() ?? null
      },
      linkUp: o.up ?? (() => true),
      paused: o.paused ?? (() => false),
      onAnswer: (a) => got.push(a),
      sleep: async (ms) => void slept.push(ms)
    })
  })
  return { asked, slept, got, done }
}

describe('createServerRunsLoop', () => {
  it('asks again with the cursor of the last answer', async () => {
    const h = rig([answer(5), answer(6)])
    await h.done
    expect(h.asked).toEqual([undefined, 5, 6])
    expect(h.got.map((a) => a.cursor)).toEqual([5, 6])
  })

  it('forgets the cursor after a failure and waits before asking again', async () => {
    const h = rig([answer(5), null, answer(9)])
    await h.done
    expect(h.asked).toEqual([undefined, 5, undefined, 9])
    expect(h.slept).toContain(WATCH_BACKOFF_MS)
  })

  it('asks nothing while the link is down or nobody can see the window, and forgets the cursor', async () => {
    let up = true
    let n = 0
    const h = rig([answer(5), answer(7)], {
      up: () => {
        n += 1
        // Down for the second round only
        if (n === 2) return false
        return up
      }
    })
    await h.done
    expect(h.asked).toEqual([undefined, undefined, 7])
    up = false
  })
})

const row = (over: Partial<ServerRunRow> = {}): ServerRunRow => ({
  runId: 'r1',
  ptyId: 'pty-1',
  configId: 'user:dev',
  configName: 'dev',
  command: 'vite',
  seq: 1,
  status: 'running',
  startedAt: 1000,
  cwd: '',
  byOther: false,
  launchId: 'L1',
  ...over
})

describe('runStatusOf', () => {
  it('maps a row to a run status in the server project', () => {
    expect(runStatusOf(row({ status: 'exited', exitCode: 1, exitedAt: 2000, stopped: true }), { path: '/srv/web', projectName: 'web' })).toEqual({
      runId: 'r1',
      projectPath: '/srv/web',
      projectName: 'web',
      configId: 'user:dev',
      configName: 'dev',
      command: 'vite',
      seq: 1,
      status: 'exited',
      exitCode: 1,
      startedAt: 1000,
      exitedAt: 2000,
      stopped: true
    })
    expect(runStatusOf(row(), { path: '/srv/web', projectName: 'web' })).not.toHaveProperty('exitCode')
  })
})

describe('followLaunch', () => {
  it("selects the pressed configuration's run once and toasts a failed step once", () => {
    const held = { launchId: 'L1' }
    expect(followLaunch(held, answer(1, { launches: [{ launchId: 'L1' }] }))).toEqual({ done: false })
    const focused = followLaunch(held, answer(2, { launches: [{ launchId: 'L1', focusRunId: 'r2' }] }))
    expect(focused).toEqual({ select: 'r2', done: true })
    expect(followLaunch({ ...held, focused: 'r2' }, answer(3, { launches: [{ launchId: 'L1', focusRunId: 'r2' }] }))).toEqual({ done: true })
    const failed = followLaunch(held, answer(4, { launches: [{ launchId: 'L1', failed: { configName: 'main', reason: 'build ended with code 1' } }] }))
    expect(failed).toEqual({ failed: { configName: 'main', reason: 'build ended with code 1' }, done: true })
    expect(followLaunch({ ...held, failed: true }, answer(5, { launches: [{ launchId: 'L1', failed: { configName: 'main', reason: 'x' } }] }))).toEqual({ done: true })
    // A launch the server no longer keeps (it restarted, or twenty newer) is let go
    expect(followLaunch(held, answer(6, { launches: [{ launchId: 'L9' }] }))).toEqual({ done: true })
  })
})

// Real check (server runs): after a restart the toolbar showed the first configuration while another one ran on the
// server; the local toolbar takes the running one when nothing was picked, and keeps it once taken
describe('serverRunPick', () => {
  const cfgs = (...ids: string[]): RunConfig[] => ids.map((id) => ({ id, name: id, type: 'npm', script: id }) as RunConfig)
  it('takes the running configuration when nothing was picked, and remembers it', () => {
    expect(serverRunPick(cfgs('test', 'dev'), undefined, 'dev')).toEqual({ id: 'dev', remember: true })
  })
  it('keeps a configuration the person picked over the running one, with nothing new to remember', () => {
    expect(serverRunPick(cfgs('test', 'dev'), 'test', 'dev')).toEqual({ id: 'test', remember: false })
  })
  it('shows the first one when nothing was picked and nothing runs, without remembering it', () => {
    // A run the loop finds a moment later still takes the toolbar
    expect(serverRunPick(cfgs('test', 'dev'), undefined, undefined)).toEqual({ id: 'test', remember: false })
    expect(serverRunPick([], undefined, 'dev')).toEqual({ id: null, remember: false })
  })
  it('takes the running one in place of a picked configuration that is gone', () => {
    expect(serverRunPick(cfgs('test', 'dev'), 'gone', 'dev')).toEqual({ id: 'dev', remember: true })
  })
})

// Real check (server runs): stopping the run on screen, never picked on this start, moved the console to another run;
// the local Run tab keeps a run on screen while it is listed
describe('useServerRuns sends its language with a start', () => {
  it('names the language the toast is read in', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const path = await import('node:path')
    const hook = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'useServerRuns.ts'), 'utf8')
    expect(hook).toMatch(/remoteCall\(runtimeId, 'consoles-start', \{ root: projectId, config: configId, lang \}\)/)
    expect(hook).toMatch(/const \{ t, lang \} = useI18n\(\)/)
  })
})

// Final review (server runs), Minor 3: a refused ▶ or Apply showed the Host's code or its English sentence
describe('serverRefusal', () => {
  const t = (key: string, p?: object): string => (p ? `${key} ${JSON.stringify(p)}` : key)
  it('words each refusal the app can name, and leaves the rest to the detail', () => {
    expect(serverRefusal('RUNTIME_BUSY', t)).toBe('serverRun.busy {"max":16}')
    expect(serverRefusal('RUNTIME_PERMISSION_DENIED', t)).toBe('serverRun.readOnly')
    expect(serverRefusal('CONFIG_NOT_FOUND', t)).toBe('serverRun.configGone')
    expect(serverRefusal('ROOT_NOT_FOUND', t)).toBe('serverRun.projectGone')
    expect(serverRefusal('AMBIGUOUS_ROOT', t)).toBe('serverRun.projectGone')
    expect(serverRefusal('CWD_REFUSED', t)).toBe('serverRun.cwdRefused')
    expect(serverRefusal('REPAIR_NEEDED', t)).toBe('serverRun.config.repairNeeded')
    expect(serverRefusal('TOO_LARGE', t)).toBe('serverRun.config.tooLarge')
    expect(serverRefusal('APP_ATTACHED', t)).toBe('serverRun.config.appAttached')
    expect(serverRefusal('KIND_UNSUPPORTED', t)).toBe('serverRun.config.dockerReadOnly')
    expect(serverRefusal('OFFLINE', t)).toBe('serverRun.offline')
    expect(serverRefusal('CONFIG_INCOMPLETE', t)).toBeNull()
    expect(serverRefusal('START_FAILED', t)).toBeNull()
    expect(serverRefusal(undefined, t)).toBeNull()
  })
})

// Final review (server runs), Important 2: the Host restarted and its runs went with it; the app saw them vanish as if
// dismissed elsewhere
describe('endedWithHost', () => {
  const row = (runId: string, status: ServerRunRow['status'], over: Partial<ServerRunRow> = {}): ServerRunRow => ({
    runId, ptyId: `pty-${runId}`, configId: 'user:dev', configName: 'dev', command: 'vite', seq: 1, status, startedAt: 100, cwd: '', byOther: false, launchId: 'L', ...over
  })
  it('keeps the runs an earlier service showed, each ended, once the service changes', () => {
    const before = answer(1, { service: 's1', now: 500, runs: [row('a', 'running'), row('b', 'exited', { exitCode: 0, exitedAt: 300 })] })
    const after = answer(2, { service: 's2', now: 900, runs: [] })
    expect(endedWithHost(before, after)).toEqual([row('a', 'exited', { exitedAt: 900 }), row('b', 'exited', { exitCode: 0, exitedAt: 300 })])
  })
  it('keeps none for the same service, a first answer, or a Host that names none', () => {
    const one = answer(1, { service: 's1', now: 5, runs: [row('a', 'running')] })
    expect(endedWithHost(one, answer(2, { service: 's1', now: 6, runs: [] }))).toEqual([])
    expect(endedWithHost(null, one)).toEqual([])
    expect(endedWithHost(answer(1, { runs: [row('a', 'running')] }), answer(2, { runs: [] }))).toEqual([])
  })
})

// Final review (server runs), Minor 11: a run's times are the server's clock, and the running time was taken against
// this computer's
describe('runStatusOf', () => {
  it("moves a row's times onto this computer's clock by the server's lead", () => {
    const r: ServerRunRow = { runId: 'a', ptyId: null, configId: 'c', configName: 'c', command: 'x', seq: 1, status: 'exited', startedAt: 10_000, exitedAt: 12_000, cwd: '', byOther: false, launchId: '' }
    const s = runStatusOf(r, { path: '/srv/p', projectName: 'p' }, 3_000)
    expect([s.startedAt, s.exitedAt]).toEqual([7_000, 9_000])
    expect(runStatusOf(r, { path: '/srv/p', projectName: 'p' }).startedAt).toBe(10_000)
  })
})

// Final review (server runs), Important 3: what a watch says of the configurations, compared with what was read
describe('configsKeyOf', () => {
  it('differs when the revision or the server app hold differs', () => {
    expect(configsKeyOf({ revision: 'r1', appAttached: false })).toBe(configsKeyOf({ revision: 'r1', appAttached: false }))
    expect(configsKeyOf({ revision: 'r1', appAttached: false })).not.toBe(configsKeyOf({ revision: 'r2', appAttached: false }))
    expect(configsKeyOf({ revision: 'r1', appAttached: false })).not.toBe(configsKeyOf({ revision: 'r1', appAttached: true }))
    expect(configsKeyOf({ revision: null, appAttached: false })).not.toBe(configsKeyOf({ revision: 'null', appAttached: false }))
  })
})

describe('serverRunShown', () => {
  const runs = (...xs: Array<[string, string]>): Array<{ runId: string; status: string }> => xs.map(([runId, status]) => ({ runId, status }))
  it('shows the run picked or started once it is listed', () => {
    expect(serverRunShown(runs(['a', 'exited'], ['b', 'running']), 'a', 'b')).toBe('a')
  })
  it('keeps the run it showed when that one ends, rather than moving to another', () => {
    expect(serverRunShown(runs(['test', 'exited'], ['dev', 'exited']), null, 'dev')).toBe('dev')
  })
  it('keeps the run it showed while a run just started is not listed yet', () => {
    expect(serverRunShown(runs(['dev', 'exited']), 'new-run', 'dev')).toBe('dev')
  })
  it('shows the first live run, else the first, when nothing it showed is listed', () => {
    expect(serverRunShown(runs(['a', 'exited'], ['b', 'running']), null, 'gone')).toBe('b')
    expect(serverRunShown(runs(['a', 'exited']), null, null)).toBe('a')
    expect(serverRunShown([], null, 'gone')).toBeNull()
  })
})

describe('isLoopbackUrl', () => {
  it('reads localhost, 127.0.0.1 and [::1] addresses as loopback, any port and path', () => {
    for (const u of ['http://localhost:5173/', 'http://127.0.0.1:8080/api?x=1', 'https://[::1]:3000', 'http://localhost', 'http://127.0.0.2:9'])
      expect(isLoopbackUrl(u), u).toBe(true)
    for (const u of ['http://example.com:5173/', 'http://10.0.0.5:3000', 'not a url', 'http://localhost.example.com/'])
      expect(isLoopbackUrl(u), u).toBe(false)
  })

  // Final review (server runs), Minor 7: servers print the address they listen on, often every interface or a name under
  // localhost, and each of those opened in this computer's browser reached this computer instead of the server
  it("reads every-interface and *.localhost addresses as the server's own too", () => {
    for (const u of ['http://0.0.0.0:8000/', 'http://[::]:8000', 'http://app.localhost:3000/', 'http://[::ffff:127.0.0.1]:80', 'http://LOCALHOST:1/'])
      expect(isLoopbackUrl(u), u).toBe(true)
    for (const u of ['http://0.0.0.1:8000/', 'http://localhostx:1/', 'http://[::2]:80'])
      expect(isLoopbackUrl(u), u).toBe(false)
  })
})

// useServerRuns cannot render under vitest's node environment, so its wiring is pinned by its text
describe('useServerRuns', () => {
  it('waits only while the window is seen and the link is up, follows its own launches and reads the configurations after a save', async () => {
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    const path = await import('node:path')
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'useServerRuns.ts'), 'utf8')
    expect(src).toMatch(/paused: \(\) => document\.hidden/)
    expect(src).toMatch(/linkUp: \(\) => !serverLinkOf\(runtimeId\)\.down/)
    expect(src).toMatch(/followLaunch\(h, a\)[\s\S]*?toast\.error\(tRef\.current\('serverRun\.launchFailed'/)
    expect(src).toMatch(/body\.ok === true\) \{\s*await reloadConfigs\(\)/)
    expect(src).toMatch(/code === 'CONFIGS_CHANGED'\) return 'changed'/)
    // An answer for a project the view left is dropped
    expect(src).toMatch(/onAnswer: \(a\) => \{\s*if \(current\.current !== key\) return/)
  })
})
