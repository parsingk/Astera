// A server project's runs on the app's side (server runs design §5.5, §5.8): one waiting request per server project in
// view, its rows read as the local Run tab reads runs, and the launches this computer pressed followed once.
import { describe, it, expect } from 'vitest'
import { createServerRunsLoop, followLaunch, isLoopbackUrl, runStatusOf, type ServerRunRow, type ServerRunsAnswer } from './serverRuns'
import { WATCH_BACKOFF_MS } from './serverWatch'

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

describe('isLoopbackUrl', () => {
  it('reads localhost, 127.0.0.1 and [::1] addresses as loopback, any port and path', () => {
    for (const u of ['http://localhost:5173/', 'http://127.0.0.1:8080/api?x=1', 'https://[::1]:3000', 'http://localhost', 'http://127.0.0.2:9'])
      expect(isLoopbackUrl(u), u).toBe(true)
    for (const u of ['http://example.com:5173/', 'http://10.0.0.5:3000', 'not a url', 'http://localhost.example.com/'])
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
