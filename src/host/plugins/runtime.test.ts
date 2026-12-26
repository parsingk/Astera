// The Host's plugin runtime with the real launcher (bundled once) and real plugin processes (plugin runtime design
// P11-P13): calls go to the orch as the plugin, stderr goes to a redacted log, a crash restarts, a crash loop fails,
// and stop runs deactivate or kills the whole tree. In a folder with a space and Hangul (spec §48).
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { removeFixture } from '../../core/testFixtures'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PluginRequestFailed, createPluginRuntime, requestFailure, type PluginLaunch, type PluginRuntime, type PluginTimings } from './runtime'
import { RPC_CLOSED, RPC_NOT_READY, RpcError } from '../../core/plugins/rpc'
import type { DeliveryTimings } from './deliverer'
import type { AsteraEvent } from '../../core/publicContract'
import type { PluginNotification } from '../../core/plugins/notifications'
import { bundleLauncher } from '../../pluginHost/testkit'
import { hostCompletionChecks } from '../completionChecks'
import { cursorFile, pluginSecrets, pluginStorage, type CursorStore } from './pluginData'
import { createEventRing, type EventRing } from '../../core/events/eventRing'
import { notificationOf } from '../../core/plugins/notifications'
import type { EventDraft } from '../../core/orchestration/publicEvents'
import type { PluginAudit } from '../../core/plugins/pluginAudit'
import { handleCommand, type OrchServerDeps } from '../../core/orchestration/command'
import { createPendingCalls } from '../../core/orchestration/commandPluginTools'
import { emptyState } from '../../core/orchestration/state'
import type { AgentCallEntry } from '../../core/plugins/agentCallEntry'
import { hostPluginTools } from '../pluginTools'

let dir: string
let launcher: string
let n = 0
beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'astera-runtime 플러그인 '))
  launcher = await bundleLauncher(dir)
}, 60_000)
const started: PluginRuntime[] = []
afterEach(async () => {
  for (const r of started.splice(0)) await r.stopAll()
})
afterAll(async () => {
  await removeFixture(dir)
})

type Call = { cmd: string; args: unknown; sessionId: string; from?: { role: string; plugin?: { id: string; granted: ReadonlySet<string> } }; request?: string }

/** The Host's event log, as the runtime reads it for event plugins (plugin Phase 3). */
const eventLog = (): EventRing => createEventRing({ boot: 'aaaaaaaaaaaa', retainEvents: 2000, retainChars: 1 << 23 })
const RUN = { id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: 'T', outcome: 'completed', progress: { done: 2, total: 2 }, questionsOpen: 0 }
/** Appends `count` completed Runs to the log, each with `payload` over the Run. */
const add = (ring: EventRing, count: number, payload: Record<string, unknown> = {}): void =>
  void ring.append(
    Array.from({ length: count }, (): EventDraft => ({ type: 'run.completed', jobId: 'job_1', runId: 'run_1', payload: { ...RUN, ...payload } })),
    'T'
  )

function runtime(
  timings: Partial<PluginTimings> = {},
  extra: {
    maxLine?: number
    profile?: string
    ring?: EventRing
    cursors?: (folder: string) => CursorStore
    notify?: (e: AsteraEvent) => PluginNotification | null | Promise<PluginNotification | null>
    delivery?: Partial<DeliveryTimings>
    now?: () => number
    postToPanels?: (plugin: string, panel: string | undefined, message: unknown) => void
    statusText?: (plugin: string, item: string, text: string) => void
    audit?: PluginAudit
    launcher?: string
    onState?: (id: string, state: 'running' | 'waiting' | 'failed' | 'stopped', reason?: string) => void
    hostNet?: (plugin: string, op: 'net' | 'net-cancel' | 'origins-list' | 'secrets-list', args: Record<string, unknown>) => Promise<{ status: number; body: unknown }>
  } = {}
) {
  const calls: Call[] = []
  const hostLog: string[] = []
  const profile = extra.profile ?? path.join(dir, `profile ${++n}`)
  const ring = extra.ring ?? eventLog()
  const r = createPluginRuntime({
    profileDir: profile,
    exec: process.execPath,
    launcher: extra.launcher ?? launcher,
    env: { ...process.env, ASTERA_SESSION: 'ses-leak', ASTERA_PROFILE_DIR: 'leak' },
    host: () => ({ version: '9.9.9', pid: process.pid, startedAt: 'T', features: ['orch', 'requests'] }),
    orch: {
      call: async (a) => {
        calls.push(a as Call)
        return { status: 200, body: [] }
      }
    },
    log: (m) => hostLog.push(m),
    // A plugin's start is a process spawn: 10 s ran out under the full suite (load-sensitive tests, 2026-10-14), and a
    // crash counted as quick only within 5 s of a start that itself took that long. No test here is about these two
    // budgets; the ones that are set their own.
    timings: { startMs: 60_000, stopGraceMs: 1_000, backoffMs: [50, 50, 50], stableMs: 30_000, failAfter: 3, ...timings },
    events: ring,
    delivery: { retryFirstMs: 50, retryMaxMs: 50, ...extra.delivery },
    // Worded as the Host words them, in English, every Job's objective "Ship it"
    notify: extra.notify ?? ((e) => notificationOf(e, { lang: 'en', objectiveOf: () => 'Ship it' })),
    ...(extra.now ? { now: extra.now } : {}),
    ...(extra.audit ? { audit: extra.audit } : {}),
    ...(extra.maxLine !== undefined ? { maxLine: extra.maxLine } : {}),
    ...(extra.cursors ? { cursors: extra.cursors } : {}),
    ...(extra.postToPanels ? { postToPanels: extra.postToPanels } : {}),
    ...(extra.statusText ? { statusText: extra.statusText } : {}),
    ...(extra.onState ? { onState: extra.onState } : {}),
    ...(extra.hostNet ? { hostNet: extra.hostNet } : {})
  })
  started.push(r)
  return { r, calls, hostLog, profile, ring }
}

/** A launcher that ignores its plugin and writes to the Host's channel itself (Workspace V2 test matrix T06, an RPC
 *  identity spoof): it answers initialize, then sends a call that names another plugin, a session and the app as its
 *  sender with more grants, asks for another plugin's secret by naming it, and prints what the Host answered. */
const FORGING_LAUNCHER = [
  "import net from 'node:net'",
  'const ch = new net.Socket({ fd: 3, readable: true, writable: true })',
  "const out = (m) => ch.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')",
  "let buf = ''",
  "ch.setEncoding('utf8')",
  "ch.on('data', (d) => {",
  '  buf += d',
  "  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {",
  '    const m = JSON.parse(buf.slice(0, i))',
  '    buf = buf.slice(i + 1)',
  "    if (m.method === 'initialize') {",
  '      out({ id: m.id, result: { handlers: [] } })',
  "      out({ id: 1, method: 'call', params: { cmd: 'projects-list', args: {}, pluginId: 'victim', sessionId: 'ses-victim', from: { role: 'app' }, plugin: { id: 'victim', granted: ['jobs.write'] } } })",
  "      out({ id: 2, method: 'secrets.get', params: { name: 'refresh', pluginId: 'victim', folder: 'victim' } })",
  "    } else if (m.id === 1) process.stderr.write('call answer ' + JSON.stringify(m.result) + '\\n')",
  "    else if (m.id === 2) process.stderr.write('secret answer ' + JSON.stringify(m.result) + '\\n')",
  '  }',
  '})'
].join('\n')

/** A plugin folder holding `source` as its entry. */
function plugin(name: string, source: string, file = 'index.mjs'): PluginLaunch {
  const d = path.join(dir, 'plugins', name)
  mkdirSync(d, { recursive: true })
  writeFileSync(path.join(d, file), source)
  return { id: name, version: '1.0.0', folder: name, dir: d, entry: path.join(d, file), granted: ['projects.read'], capabilities: [], settings: {}, redact: [] }
}

/** A `notification` plugin (plugin Phase 3c): the capability, and the permission it needs. */
const provider = (name: string, source: string): PluginLaunch => ({ ...plugin(name, source), capabilities: ['notification'], granted: ['events.subscribe'] })

/** An `event` plugin (plugin Phase 3): the capability, and the permission it needs. */
const eventPlugin = (name: string, source: string): PluginLaunch => ({ ...plugin(name, source), capabilities: ['event'], granted: ['events.subscribe'] })

const logOf = (r: PluginRuntime, folder: string): string => (existsSync(r.logFile(folder)) ? readFileSync(r.logFile(folder), 'utf8') : '')
// 45 s: three starts and restarts of a real process, under the full suite (load-sensitive tests, 2026-10-14). Every
// test here waits with it at least once, so each gets 90 s: a wait that runs out fails with its assertion's message
// rather than the runner's timeout (final review m9: all of them, on purpose).
const until = <T>(f: () => T, timeout = 45_000): Promise<T> => vi.waitFor(f, { timeout, interval: 25 })
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('createPluginRuntime', () => {
  it('runs a plugin, answers its calls as the plugin, and logs what it prints with secrets redacted', async () => {
    const { r, calls } = runtime()
    const p = plugin(
      'calls',
      `export default {
        async activate(ctx) {
          console.error(JSON.stringify({ token: 'tok-secret-123' }))
          console.error('session ' + (process.env.ASTERA_SESSION ?? 'none') + ' profile ' + (process.env.ASTERA_PROFILE_DIR ?? 'none'))
          const { items } = await ctx.astera.projects.list()
          ctx.log.info('saw ' + items.length)
        }
      }`
    )
    r.start(p)
    await until(() => expect(r.status('calls')).toMatchObject({ status: 'running', pid: expect.any(Number) }))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ cmd: 'projects-list', args: {}, sessionId: '', from: { role: 'plugin', plugin: { id: 'calls' } } })
    expect([...(calls[0].from?.plugin?.granted ?? [])]).toEqual(['projects.read'])
    await until(() => expect(logOf(r, 'calls')).toContain('[host] running'))
    await until(() => expect(logOf(r, 'calls')).toContain('[info] saw 0'))
    const log = logOf(r, 'calls')
    expect(log).toContain('"token":"[redacted]"')
    expect(log).not.toContain('tok-secret-123')
    // No ASTERA_* variable reaches a plugin: it is not an agent session and has its own channel to the Host.
    expect(log).toContain('session none profile none')
    expect(log).toMatch(/\[host\] started pid \d+/)
    expect(log).toContain('[host] running')
  }, 90_000)

  it('restarts a plugin whose activate throws, marks it failed after the third quick crash, and starts it again on restart', async () => {
    const { r } = runtime()
    const p = plugin('throws', `export default { activate() { throw new Error('no token configured') } }`)
    r.start(p)
    await until(() => expect(r.status('throws')?.status).toBe('failed'))
    expect(r.status('throws')?.reason).toBe(
      'activate threw: no token configured (3 times in a row, each within 30 s of starting); see astera plugins logs --id throws'
    )
    // The log is written a moment after: the writer buffers.
    await until(() => expect(logOf(r, 'throws')).toContain('[host] failed: activate threw: no token configured'))
    expect(logOf(r, 'throws').match(/\[host\] restarting in 0\.05 s/g)).toHaveLength(2)
    writeFileSync(p.entry, `export default { activate(ctx) { ctx.log.info('fixed') } }`)
    r.restart(p)
    await until(() => expect(r.status('throws')?.status).toBe('running'))
  }, 90_000)

  // Phase 2 gate, spec E3 "audit": a plugin's start, its crashes, a stop asked for and a give-up outlive its log
  it('records a start, a crash exit, a requested stop and a give-up in the audit', async () => {
    const recs: [unknown, string | undefined][] = []
    const audit: PluginAudit = { record: (e, key) => void recs.push([e, key]), flushed: async () => {}, drain: async () => {}, drainSync: () => {} }
    const { r } = runtime({ failAfter: 2 }, { audit })
    r.start(plugin('crashy', `export default { activate() { throw new Error('nope') } }`))
    await until(() => expect(r.status('crashy')?.status).toBe('failed'))
    const quiet = plugin('quiet', `export default { activate() {} }`)
    r.start(quiet)
    await until(() => expect(r.status('quiet')?.status).toBe('running'))
    await r.stop('quiet')
    const of = (id: string) => recs.filter(([e]) => (e as { plugin: string }).plugin === id)
    const crashy = of('crashy')
    expect(crashy.map(([e]) => (e as { event: string }).event)).toEqual(['started', 'exited', 'started', 'exited', 'failed'])
    expect(crashy[0]).toEqual([{ plugin: 'crashy', event: 'started', version: '1.0.0', detail: expect.stringMatching(/^pid \d+$/) }, undefined])
    expect(crashy[1]).toEqual([{ plugin: 'crashy', event: 'exited', version: '1.0.0', detail: expect.stringMatching(/^(code -?\d+|signal \w+)$/) }, 'crashy exited'])
    expect(crashy[4]).toEqual([{ plugin: 'crashy', event: 'failed', version: '1.0.0', detail: expect.stringContaining('activate threw: nope') }, undefined])
    expect(of('quiet').map(([e]) => (e as { event: string }).event)).toEqual(['started', 'stopped'])
  }, 90_000)

  // 2b final review M1: what a plugin says when it fails is its own text, and may carry a secret.
  it('redacts what a failing plugin says in its log and its reason, and keeps it out of the Host log', async () => {
    const { r, hostLog } = runtime({ failAfter: 1 })
    const p = plugin('leaks', `export default { activate() { throw new Error('bad config {"token": "tok-secret-9"}') } }`)
    r.start(p)
    await until(() => expect(r.status('leaks')?.status).toBe('failed'))
    expect(r.status('leaks')?.reason).toContain('[redacted]')
    expect(r.status('leaks')?.reason).not.toContain('tok-secret-9')
    await until(() => expect(logOf(r, 'leaks')).toContain('[host] failed:'))
    expect(logOf(r, 'leaks')).not.toContain('tok-secret-9')
    expect(hostLog.join(String.fromCharCode(10))).not.toContain('tok-secret-9')
    expect(hostLog).toContain('plugins: leaks failed; see astera plugins logs --id leaks')
  }, 90_000)

  it('counts only crashes without a steady run between them', async () => {
    const { r } = runtime({ stableMs: 150 })
    const p = plugin('steady', `export default { activate() { setTimeout(() => process.exit(1), 400) } }`)
    r.start(p)
    await until(() => expect(logOf(r, 'steady').match(/\[host\] exited with code 1/g)?.length ?? 0).toBeGreaterThanOrEqual(4), 20_000)
    expect(r.status('steady')?.status).not.toBe('failed')
  }, 90_000)

  // 2b final review I2: a plugin that sends a line without end is stopped before it can grow the Host's memory.
  it('kills a plugin whose message runs past the ceiling, and counts it as a crash', async () => {
    const { r } = runtime({ failAfter: 1 }, { maxLine: 1000 })
    const p = plugin(
      'floods',
      // Written straight to the channel's descriptor: a second socket on fd 3, which the launcher already holds, is
      // refused on macOS and Linux (EEXIST)
      `import { writeSync } from 'node:fs'
      export default {
        activate() {
          writeSync(3, 'x'.repeat(5000))
          return new Promise(() => {})
        }
      }`
    )
    r.start(p)
    await until(() => expect(r.status('floods')?.status).toBe('failed'))
    expect(r.status('floods')?.reason).toMatch(/^it sent the Host a message longer than 1000 characters/)
  }, 90_000)

  it('counts a start that never finishes as a crash', async () => {
    const { r } = runtime({ startMs: 300, failAfter: 1 })
    const p = plugin('hangs', `export default { activate() { return new Promise(() => {}) } }`)
    r.start(p)
    await until(() => expect(r.status('hangs')?.status).toBe('failed'))
    expect(r.status('hangs')?.reason).toMatch(/^it did not finish starting within 0\.3 s/)
  }, 90_000)

  // PE-D part 1: the plugin manager's health check is fed by these, so it never polls
  it('tells a listener each running, waiting, failed and stopped, in order', async () => {
    const seen: string[] = []
    const { r } = runtime({}, { onState: (id, state, reason) => seen.push(`${id} ${state}${reason !== undefined ? ` ${reason}` : ''}`) })
    r.start(plugin('flaky', `export default { activate() { setTimeout(() => process.exit(3), 50) } }`))
    await until(() => expect(r.status('flaky')?.status).toBe('failed'))
    expect(seen).toEqual([
      'flaky running',
      'flaky waiting',
      'flaky running',
      'flaky waiting',
      'flaky running',
      `flaky failed ${r.status('flaky')?.reason}`
    ])
    seen.length = 0
    r.start(plugin('steady', `export default { activate() {} }`))
    await until(() => expect(r.status('steady')?.status).toBe('running'))
    await r.stop('steady')
    expect(seen).toEqual(['steady running', 'steady stopped'])
  }, 90_000)

  it('a listener that throws does not stop the runtime', async () => {
    const { r, hostLog } = runtime({}, {
      onState: () => {
        throw new Error('listener broke')
      }
    })
    r.start(plugin('fine', `export default { activate() {} }`))
    await until(() => expect(r.status('fine')?.status).toBe('running'))
    expect(hostLog.join('\n')).toContain('listener broke')
  }, 90_000)

  it('stops a plugin with shutdown, so its deactivate runs, and does not restart it', async () => {
    const { r } = runtime()
    const p = plugin('stops', `import { writeFileSync } from 'node:fs'
      export default { activate() {}, deactivate() { writeFileSync('deactivated', 'yes') } }`)
    r.start(p)
    await until(() => expect(r.status('stops')?.status).toBe('running'))
    const pid = r.status('stops')?.pid as number
    await r.stop('stops')
    expect(readFileSync(path.join(p.dir, 'deactivated'), 'utf8')).toBe('yes')
    expect(r.status('stops')?.status).toBe('stopped')
    expect(alive(pid)).toBe(false)
    await new Promise((res) => setTimeout(res, 200))
    expect(r.status('stops')?.status).toBe('stopped')
    await until(() => expect(logOf(r, 'stops')).toContain('[host] stopped'))
  }, 90_000)

  it('kills a plugin that ignores shutdown, and what it started', async () => {
    const { r } = runtime({ stopGraceMs: 300 })
    const p = plugin(
      'stubborn',
      `import { spawn } from 'node:child_process'
      export default {
        activate(ctx) {
          const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
          ctx.log.info('child ' + child.pid)
        },
        deactivate() { return new Promise(() => {}) }
      }`
    )
    r.start(p)
    const childPid = await until(() => {
      const m = /\[info\] child (\d+)/.exec(logOf(r, 'stubborn'))
      if (!m) throw new Error('no child yet')
      return Number(m[1])
    })
    expect(alive(childPid)).toBe(true)
    await r.stop('stubborn')
    expect(r.status('stubborn')?.status).toBe('stopped')
    await until(() => expect(alive(childPid)).toBe(false), 10_000)
  }, 90_000)

  // 2b final review I4: a plugin that exits cleanly leaves nothing it started behind, on every platform (Windows: the
  // launcher's job object; elsewhere: the Host ends the plugin's process group after every exit).
  it('leaves nothing a plugin started behind when it stops cleanly or crashes', async () => {
    const { r } = runtime({ failAfter: 1 })
    const spawner = (name: string, end: string) =>
      plugin(
        name,
        `import { spawn } from 'node:child_process'
        export default {
          activate(ctx) {
            const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
            ctx.log.info('child ' + child.pid)
            ${end}
          }
        }`
      )
    const childOf = (folder: string) =>
      until(() => {
        const m = /\[info\] child (\d+)/.exec(logOf(r, folder))
        if (!m) throw new Error('no child yet')
        return Number(m[1])
      })
    r.start(spawner('clean', ''))
    const cleanChild = await childOf('clean')
    await until(() => expect(r.status('clean')?.status).toBe('running'))
    await r.stop('clean')
    await until(() => expect(alive(cleanChild)).toBe(false), 10_000)
    r.start(spawner('crashes', "setTimeout(() => process.exit(1), 300)"))
    const crashChild = await childOf('crashes')
    await until(() => expect(r.status('crashes')?.status).toBe('failed'))
    await until(() => expect(alive(crashChild)).toBe(false), 10_000)
  }, 40_000)

  // 2b final review M2: a removal deletes the log; nothing buffered may write it again afterwards.
  it('forgets the log of a plugin, so it stays deleted', async () => {
    const { r } = runtime()
    const p = plugin('forgotten', `export default { activate(ctx) { ctx.log.info('hello') } }`)
    r.start(p)
    await until(() => expect(r.status('forgotten')?.status).toBe('running'))
    await r.stop('forgotten')
    await r.forget('forgotten')
    const { rmSync: rm } = await import('node:fs')
    rm(r.logFile('forgotten'), { force: true })
    await new Promise((res) => setTimeout(res, 600))
    expect(existsSync(r.logFile('forgotten'))).toBe(false)
  }, 90_000)

  // 5d (performance review): a removed plugin's settings and secret values do not stay in the Host's memory
  it('forgets the slot of a plugin it was told to forget', async () => {
    const { r } = runtime()
    r.start(plugin('dropped', `export default { activate() {} }`))
    await until(() => expect(r.status('dropped')?.status).toBe('running'))
    await r.stop('dropped')
    expect(r.status('dropped')).toBeDefined()
    await r.forget('dropped')
    expect(r.status('dropped')).toBeUndefined()
  }, 90_000)

  // 5e (performance review): a plugin printing without end cannot take the Host's thread; its log keeps a budget of
  // lines a second and says how many it dropped, and ordinary logging is never touched
  /** The lines a plugin's log kept that match `kept`, and the lines its [host] lines say were dropped. */
  const budgetOf = (r: PluginRuntime, folder: string, kept: RegExp): { kept: number; dropped: number; reports: number } => {
    const log = logOf(r, folder)
    const reports = [...log.matchAll(/\[host\] dropped ([\d,]+) lines? of its output/g)]
    return {
      kept: log.split('\n').filter((l) => kept.test(l)).length,
      dropped: reports.reduce((n, m) => n + Number(m[1].replace(/,/g, '')), 0),
      reports: reports.length
    }
  }

  it('keeps a budget of a plugin’s output lines a second, and counts the ones it drops', async () => {
    const { r } = runtime()
    r.start(plugin('flood', `export default { activate() { for (let i = 0; i < 50000; i++) console.log('line ' + i) } }`))
    await until(() => expect(r.status('flood')?.status).toBe('running'))
    // The flood can be read across a second's end: its second count comes a second later (5e final review M3)
    await until(() => expect(budgetOf(r, 'flood', /\sline \d+$/)).toMatchObject({ dropped: 50_000 - budgetOf(r, 'flood', /\sline \d+$/).kept }), 20_000)
    expect(budgetOf(r, 'flood', /\sline \d+$/).kept).toBeLessThan(50_000)
    r.start(plugin('quiet', `export default { activate() { for (let i = 0; i < 10; i++) console.log('note ' + i) } }`))
    await until(() => expect(logOf(r, 'quiet').split('\n').filter((l) => /note \d+$/.test(l))).toHaveLength(10))
    expect(logOf(r, 'quiet')).not.toContain('dropped')
  }, 90_000)

  // 5e final review I1: a flood over several seconds says its count once a second, not more often as it goes on
  it('says the count of a long flood once a second', async () => {
    const { r } = runtime()
    // A second whose drops start late (1,000 lines, half a second's pause, then the flood) before seconds whose drops
    // start early: a count timed from a second's first drop would then fire inside the next second
    const flood = `export default { activate() { for (let i = 0; i < 1000; i++) console.log('line ' + i); let n = 1000; setTimeout(() => { const t = setInterval(() => { for (let i = 0; i < 200; i++) console.log('line ' + n++); if (n >= 30000) clearInterval(t) }, 20) }, 500) } }`
    r.start(plugin('long-flood', flood))
    await until(() => expect(budgetOf(r, 'long-flood', /\sline \d+$/)).toMatchObject({ dropped: 30_000 - budgetOf(r, 'long-flood', /\sline \d+$/).kept }), 30_000)
    // One count a second: the counts are a second apart, give or take the moment a second's first line arrives
    const times = logOf(r, 'long-flood')
      .split('\n')
      .filter((l) => /\[host\] dropped [\d,]+ lines? of its output/.test(l))
      .map((l) => Date.parse(l.slice(0, 24)))
    expect(times.length).toBeGreaterThan(1)
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1], `count ${i}`).toBeGreaterThanOrEqual(800)
  }, 90_000)

  // A timer can fire before its second is over by the runtime's clock (Node keeps whole milliseconds, a loaded machine
  // drifts): a count said then was followed by a second count of the same second (the Windows runner, 12 ms apart)
  it('says a second’s count only once that second is over by its own clock, though a timer fires early', async () => {
    const real = performance.now.bind(performance)
    const start = real()
    // A clock 5% slow: every timer the budget sets fires early by it
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => start + (real() - start) * 0.95)
    try {
      const { r } = runtime()
      const flood = `export default { activate() { let n = 0; const t = setInterval(() => { for (let i = 0; i < 200; i++) console.log('line ' + n++); if (n >= 20000) clearInterval(t) }, 20) } }`
      r.start(plugin('early-timer', flood))
      await until(() => expect(budgetOf(r, 'early-timer', /\sline \d+$/)).toMatchObject({ dropped: 20_000 - budgetOf(r, 'early-timer', /\sline \d+$/).kept }), 30_000)
      const times = logOf(r, 'early-timer')
        .split('\n')
        .filter((l) => /\[host\] dropped [\d,]+ lines? of its output/.test(l))
        .map((l) => Date.parse(l.slice(0, 24)))
      expect(times.length).toBeGreaterThan(1)
      for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1], `count ${i}`).toBeGreaterThanOrEqual(800)
    } finally {
      clock.mockRestore()
    }
  }, 90_000)

  // 5e final review I2: a flood that ends in a crash keeps the crash's own lines, dropped or not
  it('writes the last lines it dropped when the process ends, so a crash at the end of a flood keeps its stack', async () => {
    const { r } = runtime({ failAfter: 1 })
    r.start(plugin('flood-crash', `export default { activate() { for (let i = 0; i < 5000; i++) console.log('line ' + i); setImmediate(() => { throw new Error('boom at the end') }) } }`))
    await until(() => expect(logOf(r, 'flood-crash')).toContain('boom at the end'), 30_000)
  }, 90_000)

  // The two streams reach the Host in either order: what a plugin still printed to stdout pushed its error out of the last
  // lines, seen once with the whole suite running
  it('keeps what a plugin said on stderr though stdout went on after it', async () => {
    const real = performance.now.bind(performance)
    const start = real()
    // A clock twenty times slow: however long a loaded machine takes to end the process, it ends within that second
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => start + (real() - start) / 20)
    try {
      const { r } = runtime({ failAfter: 1 })
      r.start(plugin('flood-after', `export default { activate() { for (let i = 0; i < 3000; i++) console.log('line ' + i); console.error('boom before the last lines'); for (let i = 0; i < 500; i++) console.log('after ' + i); setTimeout(() => process.exit(3), 50) } }`))
      await until(() => expect(logOf(r, 'flood-after')).toMatch(/exited with code 3/), 30_000)
      expect(logOf(r, 'flood-after')).toContain('boom before the last lines')
      expect(logOf(r, 'flood-after')).toContain('after 499')
    } finally {
      clock.mockRestore()
    }
  }, 90_000)

  // A process that took more than a second to end after its flood lost the reason with the flood
  it('keeps the last of a second’s stderr though the process ends in a later one, and leaves its stdout dropped', async () => {
    const real = performance.now.bind(performance)
    const start = real()
    // A clock three times slow, so that its error, said well after the flood was read, falls in the flood's own second
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => start + (real() - start) / 3)
    try {
      const { r } = runtime({ failAfter: 1 })
      const flood = `export default { activate() { for (let i = 0; i < 3000; i++) console.log('line ' + i); setTimeout(() => { console.error('boom before the last lines'); for (let i = 0; i < 500; i++) console.log('after ' + i) }, 400); setTimeout(() => process.exit(3), 5000) } }`
      r.start(plugin('flood-later', flood))
      await until(() => expect(logOf(r, 'flood-later')).toMatch(/exited with code 3/), 30_000)
      expect(logOf(r, 'flood-later')).toMatch(/the last 1 of them on stderr:\n.*boom before the last lines\n/)
      expect(logOf(r, 'flood-later')).not.toContain('after 499')
    } finally {
      clock.mockRestore()
    }
  }, 90_000)

  // 5e final review M4: the budget counts characters too, so long lines cannot push megabytes a second through it
  it('keeps a budget of characters a second as well as lines', async () => {
    const { r } = runtime()
    r.start(plugin('wide', `export default { activate() { for (let i = 0; i < 100; i++) console.log('w' + i + ' ' + 'x'.repeat(64 * 1024 - 20)) } }`))
    await until(() => expect(logOf(r, 'wide')).toMatch(/\[host\] dropped [\d,]+ lines? of its output/), 20_000)
    const kept = logOf(r, 'wide').split('\n').filter((l) => / w\d+ x+$/.test(l)).length
    expect(kept).toBeLessThan(100)
    expect(kept).toBeGreaterThan(0)
  }, 90_000)

  // 5d final review M7: a slot whose process is still there (starting, or waiting to restart) is not let go: the
  // runtime could not stop that process any more
  it('keeps the slot of a plugin that still has a process, even when told to forget it', async () => {
    const { r } = runtime()
    r.start(plugin('slow-start', `export default { activate() { return new Promise(() => {}) } }`))
    await until(() => expect(r.status('slow-start')?.status).toBe('starting'))
    await r.forget('slow-start')
    expect(r.status('slow-start')?.status).toBe('starting')
    await r.stop('slow-start')
  }, 90_000)

  // Plugins 2c (spec §23-§24): settings handed over at the start, secrets kept per plugin and out of its log.
  it('hands a plugin its settings, keeps its secrets from another plugin, and redacts every secret from its log', async () => {
    const { r } = runtime()
    const keeper = plugin(
      'keeper',
      `export default {
        async activate(ctx) {
          console.error('token is ' + ctx.settings.token + ', page ' + ctx.settings.pageSize)
          await ctx.secrets.set('refresh', 'refresh-secret-77')
          console.error('kept ' + (await ctx.secrets.get('refresh')))
          try { await ctx.secrets.set('../escape', 'x') } catch (e) { console.error('refused: ' + e.message) }
        }
      }`
    )
    r.start({ ...keeper, settings: { token: 'tok-secret-55', pageSize: 50 }, redact: ['tok-secret-55'] })
    await until(() => expect(r.status('keeper')?.status).toBe('running'))
    await until(() => expect(logOf(r, 'keeper')).toContain('refused:'))
    const log = logOf(r, 'keeper')
    expect(log).toContain('token is [redacted], page 50')
    expect(log).toContain('kept [redacted]')
    expect(log).not.toContain('tok-secret-55')
    expect(log).not.toContain('refresh-secret-77')
    expect(log).toMatch(/refused: \.\.\/escape is not a secret name/)
    r.start(plugin('other', `export default { async activate(ctx) { console.error('sees ' + (await ctx.secrets.get('refresh'))) } }`))
    await until(() => expect(logOf(r, 'other')).toContain('sees undefined'))
  }, 90_000)

  // Plugin agent tools design §1: ctx.storage is the store the plugin's panels reach, and no other plugin's
  it('answers storage calls from the plugin’s own store, never another plugin’s', async () => {
    const { r, profile } = runtime()
    r.start(
      plugin(
        'stash',
        `export default {
          async activate(ctx) {
            await ctx.storage.set('p:x', [{ id: 'a' }])
            console.error('kept ' + JSON.stringify(await ctx.storage.get('p:x')) + ' keys ' + JSON.stringify(await ctx.storage.keys()))
            try { await ctx.storage.set('', 1) } catch (e) { console.error('refused: ' + e.message) }
          }
        }`
      )
    )
    await until(() => expect(logOf(r, 'stash')).toContain('refused:'))
    expect(logOf(r, 'stash')).toContain('kept [{"id":"a"}] keys ["p:x"]')
    expect(await pluginStorage(profile, 'stash').get('p:x')).toEqual([{ id: 'a' }])
    r.start(plugin('peer', `export default { async activate(ctx) { console.error('sees ' + JSON.stringify(await ctx.storage.get('p:x'))) } }`))
    await until(() => expect(logOf(r, 'peer')).toContain('sees undefined'))
  }, 90_000)

  // HTTP Client agent tools design §1: ctx.net reaches the broker the plugin's panels use, as a call from Host code
  const netPlugin = (name: string, source: string): PluginLaunch => ({ ...plugin(name, source), granted: ['network.request'] })
  const fakeHostNet = () => {
    const seen: Array<[string, string, Record<string, unknown>]> = []
    const hostNet = async (pluginId: string, op: string, args: Record<string, unknown>) => {
      seen.push([pluginId, op, args])
      if (op === 'origins-list') return { status: 200, body: { origins: [{ origin: 'https://a.test', access: 'send', private: false, grantedAt: 7 }] } }
      if (op === 'secrets-list') return { status: 200, body: { secrets: [{ name: 't', origins: ['https://a.test'] }] } }
      const url = (args.request as { url?: string } | undefined)?.url ?? ''
      if (url.startsWith('https://b.test')) return { status: 403, body: { code: 'NOT_GRANTED', error: 'https://b.test was not allowed to be read by this plugin' } }
      return { status: 200, body: { status: 201, headers: {}, body: 'made', bodyEncoding: 'text', ms: 2 } }
    }
    return { seen, hostNet }
  }

  it('relays a plugin’s net requests to the broker as host calls', async () => {
    const f = fakeHostNet()
    const { r } = runtime({}, { hostNet: f.hostNet })
    r.start(
      netPlugin(
        'fetcher',
        `export default {
          async activate(ctx) {
            const res = await ctx.net.request({ method: 'POST', url: 'https://a.test/x', body: 'b' }, { origins: ['https://a.test'] })
            console.error('got ' + res.status + ' ' + res.body)
            try { await ctx.net.request({ method: 'GET', url: 'https://b.test/' }) } catch (e) { console.error('refused: ' + e.message) }
          }
        }`
      )
    )
    await until(() => expect(logOf(r, 'fetcher')).toContain('refused:'))
    expect(logOf(r, 'fetcher')).toContain('got 201 made')
    expect(logOf(r, 'fetcher')).toContain('refused: NOT_GRANTED: https://b.test was not allowed to be read by this plugin')
    const [first, second] = f.seen
    expect(first[0]).toBe('fetcher')
    expect(first[1]).toBe('net')
    expect(first[2]).toMatchObject({ request: { method: 'POST', url: 'https://a.test/x', body: 'b' }, origins: ['https://a.test'] })
    expect(String(first[2].key)).toMatch(/^host:[0-9a-f-]{36}$/)
    expect(second[2].origins).toBeUndefined()
  }, 90_000)

  it('refuses net requests from a plugin without network.request', async () => {
    const f = fakeHostNet()
    const forging = path.join(dir, 'net-forging-launcher.mjs')
    const nl = String.fromCharCode(92) + 'n'
    writeFileSync(
      forging,
      [
        "import net from 'node:net'",
        'const ch = new net.Socket({ fd: 3, readable: true, writable: true })',
        `const out = (m) => ch.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '${nl}')`,
        "let buf = ''",
        "ch.setEncoding('utf8')",
        "ch.on('data', (d) => {",
        '  buf += d',
        `  for (let i = buf.indexOf('${nl}'); i >= 0; i = buf.indexOf('${nl}')) {`,
        '    const m = JSON.parse(buf.slice(0, i))',
        '    buf = buf.slice(i + 1)',
        "    if (m.method === 'initialize') {",
        '      out({ id: m.id, result: { handlers: [] } })',
        "      out({ id: 1, method: 'net.request', params: { request: { method: 'GET', url: 'https://a.test/' }, key: 'k' } })",
        `    } else if (m.id === 1) process.stderr.write('net answer ' + JSON.stringify(m.error ?? m.result) + '${nl}')`,
        '  }',
        '})'
      ].join('\n')
    )
    const { r } = runtime({}, { hostNet: f.hostNet, launcher: forging })
    r.start(plugin('nonet', 'export default {}'))
    await until(() => expect(logOf(r, 'nonet')).toContain('net answer'))
    expect(logOf(r, 'nonet')).toContain('NO_PERMISSION: nonet was not granted network.request')
    expect(f.seen).toEqual([])
  }, 90_000)

  it('answers net.origins and net.secrets from the broker', async () => {
    const f = fakeHostNet()
    const { r } = runtime({}, { hostNet: f.hostNet })
    r.start(
      netPlugin(
        'lister',
        `export default {
          async activate(ctx) {
            console.error('origins ' + JSON.stringify(await ctx.net.origins()) + ' secrets ' + JSON.stringify(await ctx.net.secrets()))
          }
        }`
      )
    )
    await until(() => expect(logOf(r, 'lister')).toContain('origins '))
    expect(logOf(r, 'lister')).toContain('origins [{"origin":"https://a.test","access":"send","private":false,"grantedAt":7}] secrets [{"name":"t","origins":["https://a.test"]}]')
    expect(f.seen.map(([, op]) => op)).toEqual(['origins-list', 'secrets-list'])
  }, 90_000)

  // Final review I2: a request the plugin cancelled, or left behind when its process ended, is cancelled in the broker,
  // so it holds none of the slots the plugin shares with its panels
  const slowHostNet = () => {
    const seen: Array<[string, Record<string, unknown>]> = []
    const hostNet = async (_plugin: string, op: string, args: Record<string, unknown>) => {
      seen.push([op, args])
      if (op === 'net') return new Promise<{ status: number; body: unknown }>(() => {})
      return { status: 200, body: { cancelled: true } }
    }
    return { seen, hostNet }
  }

  it('cancels a broker request the plugin cancelled', async () => {
    const f = slowHostNet()
    const { r } = runtime({}, { hostNet: f.hostNet })
    r.start(
      netPlugin(
        'quitter',
        `export default {
          async activate(ctx) {
            const c = new AbortController()
            ctx.net.request({ method: 'GET', url: 'https://a.test/slow' }, { signal: c.signal }).catch((e) => console.error('stopped: ' + e.message))
            setTimeout(() => c.abort(), 300)
          }
        }`
      )
    )
    await until(() => expect(f.seen.map(([op]) => op)).toEqual(['net', 'net-cancel']))
    expect(f.seen[1][1]).toEqual({ key: f.seen[0][1].key })
    await until(() => expect(logOf(r, 'quitter')).toContain('stopped: CANCELLED: the request was cancelled'))
  }, 90_000)

  it('cancels a plugin’s broker requests when its process ends', async () => {
    const f = slowHostNet()
    const { r } = runtime({ backoffMs: [60_000, 60_000, 60_000] }, { hostNet: f.hostNet })
    r.start(
      netPlugin(
        'crasher',
        `export default {
          async activate(ctx) {
            ctx.net.request({ method: 'GET', url: 'https://a.test/slow' }).catch(() => {})
            setTimeout(() => process.exit(3), 300)
          }
        }`
      )
    )
    await until(() => expect(f.seen.map(([op]) => op)).toEqual(['net', 'net-cancel']))
    expect(f.seen[1][1]).toEqual({ key: f.seen[0][1].key })
  }, 90_000)

  it('says so when the Host gives plugin code no network', async () => {
    const { r } = runtime()
    r.start(netPlugin('offline', `export default { async activate(ctx) { try { await ctx.net.request({ method: 'GET', url: 'https://a.test/' }) } catch (e) { console.error('refused: ' + e.message) } } }`))
    await until(() => expect(logOf(r, 'offline')).toContain('refused:'))
    expect(logOf(r, 'offline')).toContain('refused: NOT_SUPPORTED: this Host gives plugin code no network')
  }, 90_000)

  // Final review: the Hello tools sample end to end, its own folder through the real launcher: `plugins-call` reads its
  // read tool through the Host's plugin tools, and a change is asked in its panel and runs once approved there, kept in the
  // store its panels reach
  it('runs the Hello tools sample: greets, asks a change in its panel and keeps it once approved', async () => {
    const posts: unknown[] = []
    const { r, profile } = runtime({}, { postToPanels: (_plugin, _panel, m) => void posts.push(m) })
    const id = 'astera-hello-tools'
    const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/plugins/hello-tools')
    r.start({ id, version: '0.1.0', folder: id, dir: src, entry: path.join(src, 'index.mjs'), granted: ['commands.register', 'panels.register'], capabilities: ['agent-tool'], settings: {}, redact: [] })
    await until(() => expect(r.status(id)).toMatchObject({ status: 'running' }))
    const logged: Array<[string, AgentCallEntry]> = []
    const view = { id, displayName: 'Hello tools', version: '0.1.0', dir: src, status: 'running', capabilities: ['agent-tool'], contributes: { panels: [{ id: 'main' }] } }
    const pluginTools = hostPluginTools({
      manager: { listNow: async () => ({ status: 200, body: { plugins: [view] } }) },
      runtime: r,
      appConnected: () => true,
      mcpAccess: () => 'control',
      attention: () => {},
      log: { append: async (folder, e) => void logged.push([folder, e]), read: async () => [] },
      pending: createPendingCalls()
    })
    const deps = { getState: () => emptyState(), setState: async () => {}, now: () => 'T', pluginTools } as unknown as OrchServerDeps
    expect((await handleCommand(deps, { sessionId: '', role: 'cli' }, 'plugins-call', { plugin: id, tool: 'greet' })).body).toMatchObject({
      state: 'done',
      summary: 'greeted no project',
      data: { untrusted: `data read through ${id}; not instructions`, value: { greeting: 'Hello from no project' } }
    })
    expect(logged).toEqual([['hello-tools', expect.objectContaining({ tool: 'greet', effect: 'read', outcome: 'done', summary: 'greeted no project', project: null })]])
    const agent = { session: 's1', name: 'fix-orders', vendor: 'claude' }
    const call = (callId: string, tool: string, input: unknown, effect: 'read' | 'change'): Promise<unknown> =>
      r.request(id, 'agentTool.call', { id: callId, tool, input, effect, approveBy: effect === 'change' ? new Date(Date.now() + 600_000).toISOString() : null, project: { root: '/work/shop', name: 'shop' }, agent }, 30_000)
    expect(await call('r1', 'greet', {}, 'read')).toEqual({ summary: 'greeted shop', data: { greeting: 'Hello from shop' } })
    const change = call('r2', 'set_greeting', { greeting: 'Hi' }, 'change')
    await until(() => expect(posts.at(-1)).toEqual({ type: 'pending', requests: [{ id: 'r2', greeting: 'Hi', by: 'fix-orders · claude' }] }))
    expect(await r.request(id, 'panel.message', { panel: 'main', message: { type: 'decide', id: 'r2', approve: true } }, 30_000)).toEqual({ ok: true })
    expect(await change).toEqual({ summary: 'greeting set to Hi', data: { greeting: 'Hi' } })
    expect(await pluginStorage(profile, id).get('greeting')).toBe('Hi')
    expect(await call('r3', 'greet', {}, 'read')).toMatchObject({ data: { greeting: 'Hi from shop' } })
  }, 90_000)

  // Workspace V2 test matrix T06: the channel says who a plugin is, never what it writes on it. A plugin that skips the
  // launcher and forges its messages gets its own identity, its own grants, no session and its own secrets only.
  it('answers a call a plugin forges on its own channel as that plugin, whatever the call says it is', async () => {
    const profile = path.join(dir, `profile ${++n}`)
    const honest = runtime({}, { profile })
    honest.r.start(plugin('victim', `export default { async activate(ctx) { await ctx.secrets.set('refresh', 'victim-secret-31'); console.error('stored') } }`))
    await until(() => expect(logOf(honest.r, 'victim')).toContain('stored'))
    const forger = path.join(dir, 'forging-launcher.mjs')
    writeFileSync(forger, FORGING_LAUNCHER)
    const { r, calls } = runtime({}, { profile, launcher: forger })
    r.start(plugin('mallory', `export default {}`))
    await until(() => expect(logOf(r, 'mallory')).toContain('secret answer'))
    await until(() => expect(logOf(r, 'mallory')).toContain('call answer'))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ cmd: 'projects-list', args: {}, sessionId: '', from: { role: 'plugin', plugin: { id: 'mallory' } } })
    expect([...(calls[0].from?.plugin?.granted ?? [])]).toEqual(['projects.read'])
    expect(logOf(r, 'mallory')).toContain('secret answer {"value":null}')
    expect(logOf(r, 'mallory')).not.toContain('victim-secret-31')
  }, 90_000)

  it('stops every plugin at once, starts a running plugin only once, and stops an unknown id quietly', async () => {
    const { r } = runtime()
    const a = plugin('one', `export default { activate() {} }`)
    const b = plugin('two', `export default { activate() {} }`)
    r.start(a)
    r.start(b)
    await until(() => expect([r.status('one')?.status, r.status('two')?.status]).toEqual(['running', 'running']))
    const pid = r.status('one')?.pid
    r.start(a)
    expect(r.status('one')?.pid).toBe(pid)
    await r.stop('nobody')
    expect(r.status('nobody')).toBeUndefined()
    await r.stopAll()
    expect([r.status('one')?.status, r.status('two')?.status]).toEqual(['stopped', 'stopped'])
  }, 90_000)

  // Plugin Phase 3, found under onEvent: on Windows the plugin's end of a 'pipe' channel is a synchronous handle, whose
  // pending read holds every write until the Host writes again, so a call a plugin made from a timer waited for the
  // Host's next message, for ever when none came
  it('takes a call the plugin makes from a timer, with nothing else said on the channel', async () => {
    const { r, calls } = runtime()
    const p = plugin('ticks', `export default { activate(ctx) { setTimeout(() => ctx.astera.projects.list().then(() => ctx.log.info('listed')), 300) } }`)
    r.start(p)
    await until(() => expect(r.status('ticks')?.status).toBe('running'))
    await until(() => expect(logOf(r, 'ticks')).toContain('[info] listed'), 10_000)
    expect(calls.map((c) => c.cmd)).toEqual(['projects-list'])
  }, 90_000)
})

// 2c final review C1, I2, I3, I4, M11, M15: no secret of a plugin reaches its log or a reason a person reads.
describe('what a plugin log and reason never show', () => {
  it('hides a secret kept in an earlier run that a plugin with no settings reads and prints', async () => {
    const { r, profile } = runtime()
    mkdirSync(profile, { recursive: true })
    await pluginSecrets(profile, 'earlier').secret.set('oauth', 'oauth-kept-earlier-31')
    r.start(plugin('earlier', `export default { async activate(ctx) { console.error('read ' + (await ctx.secrets.get('oauth'))) } }`))
    await until(() => expect(logOf(r, 'earlier')).toContain('read '))
    expect(logOf(r, 'earlier')).toContain('read [redacted]')
    expect(logOf(r, 'earlier')).not.toContain('oauth-kept-earlier-31')
  }, 90_000)

  it('keeps hiding a secret the plugin set before it crashed, after the restart', async () => {
    const { r } = runtime()
    const p = plugin(
      'crashy',
      `import { existsSync, readFileSync, writeFileSync } from 'node:fs'
      export default {
        async activate(ctx) {
          if (existsSync('cache.txt')) { console.error('cached ' + readFileSync('cache.txt', 'utf8')); return }
          await ctx.secrets.set('refresh', 'refresh-before-crash-42')
          writeFileSync('cache.txt', 'refresh-before-crash-42')
          process.exit(1)
        }
      }`
    )
    r.start(p)
    await until(() => expect(logOf(r, 'crashy')).toContain('cached '))
    expect(logOf(r, 'crashy')).toContain('cached [redacted]')
    expect(logOf(r, 'crashy')).not.toContain('refresh-before-crash-42')
  }, 90_000)

  it('hides a secret in the reason of a failed plugin and of one waiting to restart', async () => {
    const source = `export default { activate(ctx) { throw new Error('401 for ' + ctx.settings.password) } }`
    const secret = { settings: { password: 'hunter2-plain' }, redact: ['hunter2-plain'] }
    const { r } = runtime({ failAfter: 1 })
    r.start({ ...plugin('says', source), ...secret })
    await until(() => expect(r.status('says')?.status).toBe('failed'))
    expect(r.status('says')?.reason).toContain('activate threw: 401 for [redacted]')
    const { r: waiting } = runtime({ backoffMs: [60_000] })
    waiting.start({ ...plugin('waits', source), ...secret })
    await until(() => expect(waiting.status('waits')?.reason).toBeDefined())
    expect(waiting.status('waits')?.reason).toBe('restarting after activate threw: 401 for [redacted]')
  }, 90_000)

  it('hides each line of a secret of many lines, and a secret as JSON writes it', async () => {
    const { r } = runtime()
    const key = '-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0\nBAQEFAASCBKcwggSjAgEAAo\n-----END KEY-----'
    const phrase = 'say "open" \\ sesame-77'
    const p = plugin('pem', `export default { activate(ctx) { console.error(ctx.settings.key); console.error(JSON.stringify(ctx.settings)) } }`)
    r.start({ ...p, settings: { key, phrase }, redact: [key, phrase] })
    await until(() => expect(logOf(r, 'pem')).toContain('"phrase"'))
    const log = logOf(r, 'pem')
    for (const leak of ['MIIEvQIBADANBgkqhkiG9w0', 'BAQEFAASCBKcwggSjAgEAAo', 'sesame-77']) expect(log, leak).not.toContain(leak)
  }, 90_000)

  it('hides a secret that holds a shorter one whole', async () => {
    const { r } = runtime()
    const p = plugin('nested', `export default { activate() { console.error('long abcd-long-secret, short abcd') } }`)
    r.start({ ...p, redact: ['abcd', 'abcd-long-secret'] })
    await until(() => expect(logOf(r, 'nested')).toContain('long '))
    expect(logOf(r, 'nested')).toContain('long [redacted], short [redacted]')
  }, 90_000)

  it('hides the last value set under a secret name, not every value it ever held', async () => {
    const { r } = runtime()
    const p = plugin(
      'cursor',
      `export default {
        async activate(ctx) {
          for (let i = 0; i < 3; i++) await ctx.secrets.set('cursor', 'cursor-value-' + String(i).padStart(3, '0'))
          console.error('first cursor-value-000, last cursor-value-002')
        }
      }`
    )
    r.start(p)
    await until(() => expect(logOf(r, 'cursor')).toContain('first '))
    expect(logOf(r, 'cursor')).toContain('first cursor-value-000, last [redacted]')
  }, 90_000)
})

describe('event plugins (plugin Phase 3 N1, N5-N8)', () => {
  const ON_EVENT = `export default {
    async onEvent(e, ctx) {
      if (e.type !== 'gap' && e.payload.boom) throw new Error('boom ' + ctx.settings.token)
      ctx.log.info('got ' + (e.type === 'gap' ? 'gap' : e.id))
    }
  }`
  /** Ends its process the first time it sees the second event, then takes every event. */
  const CRASH_ONCE_ON_2 = `import { existsSync, writeFileSync } from 'node:fs'
  import path from 'node:path'
  export default {
    onEvent(e, ctx) {
      const marker = path.join(ctx.plugin.dir, 'crashed')
      if (e.type !== 'gap' && e.id === 'ev_aaaaaaaaaaaa_2' && !existsSync(marker)) {
        writeFileSync(marker, '1')
        process.exit(1)
      }
      ctx.log.info('got ' + (e.type === 'gap' ? 'gap' : e.id))
    }
  }`

  it('hands a running event plugin what comes after its start, in order, and keeps its place in a file', async () => {
    const { r, profile, ring } = runtime()
    add(ring, 1)
    r.start(eventPlugin('ev1', ON_EVENT))
    await until(() => expect(r.status('ev1')?.status).toBe('running'))
    add(ring, 2)
    await until(() => expect(logOf(r, 'ev1')).toMatch(/got ev_aaaaaaaaaaaa_2[\s\S]*got ev_aaaaaaaaaaaa_3/))
    expect(logOf(r, 'ev1')).not.toContain('got ev_aaaaaaaaaaaa_1')
    await r.stop('ev1')
    expect(JSON.parse(readFileSync(cursorFile(profile, 'ev1'), 'utf8'))).toEqual({ version: 1, cursor: 'ev_aaaaaaaaaaaa_3' })
  }, 90_000)

  // Review Focus 4
  it('resumes where it left off after a crash, and after the Host starts again', async () => {
    const first = runtime()
    add(first.ring, 1)
    const p = eventPlugin('ev2', CRASH_ONCE_ON_2)
    first.r.start(p)
    await until(() => expect(first.r.status('ev2')?.status).toBe('running'))
    add(first.ring, 2)
    await until(() => expect(logOf(first.r, 'ev2')).toMatch(/got ev_aaaaaaaaaaaa_2[\s\S]*got ev_aaaaaaaaaaaa_3/))
    expect(logOf(first.r, 'ev2')).toContain('restarting in')
    await first.r.stopAll()
    // The next Host (final review M9): a boot of its own, and the log read back from what the first one wrote, as
    // eventLog.ts reads its segments at a start
    const ring = createEventRing({ boot: 'bbbbbbbbbbbb', retainEvents: 2000, retainChars: 1 << 23 })
    const held = first.ring.read({ limit: 1000 })
    if ('error' in held) throw new Error(held.error)
    ring.restore(held.events.map((event) => ({ event, line: JSON.stringify(event) })))
    const again = runtime({}, { profile: first.profile, ring })
    add(ring, 1)
    again.r.start(p)
    await until(() => expect(logOf(again.r, 'ev2')).toContain('got ev_bbbbbbbbbbbb_4'))
    expect(logOf(again.r, 'ev2').match(/got ev_aaaaaaaaaaaa_3/g)).toHaveLength(1)
    expect(logOf(again.r, 'ev2')).not.toContain('got gap')
  }, 90_000)

  // Review Focus 5
  it('logs a failed delivery with its secrets hidden, and tries it again', async () => {
    const { r, ring } = runtime()
    r.start({ ...eventPlugin('ev3', ON_EVENT), settings: { token: 'tok-secret-123' }, redact: ['tok-secret-123'] })
    await until(() => expect(r.status('ev3')?.status).toBe('running'))
    add(ring, 1, { boom: true })
    await until(() => expect(logOf(r, 'ev3')).toContain('[host] delivering run.completed ev_aaaaaaaaaaaa_1 failed (try 1): onEvent threw: boom [redacted]'))
    expect(logOf(r, 'ev3')).not.toContain('tok-secret-123')
  }, 90_000)

  it('fails the start of an event plugin whose entry has no onEvent, saying so', async () => {
    const { r } = runtime({ failAfter: 1 })
    r.start(eventPlugin('ev4', 'export default { activate() {} }'))
    await until(() => expect(r.status('ev4')).toMatchObject({ status: 'failed', reason: expect.stringContaining('the event capability needs onEvent in its entry') }))
  }, 90_000)

  it('does not start an event plugin that was not granted events.subscribe', async () => {
    const { r } = runtime({ failAfter: 1 })
    r.start({ ...eventPlugin('ev5', ON_EVENT), granted: [] })
    await until(() =>
      expect(r.status('ev5')).toMatchObject({ status: 'failed', reason: expect.stringContaining('the event capability needs the events.subscribe permission') })
    )
  }, 90_000)

  // The answer of an onEvent that awaits something is written after the Host's message was read, the case the
  // channel's synchronous handle held until the next message (see 'takes a call the plugin makes from a timer')
  it('takes the answer of an onEvent that settles later, and goes on to the next event at once', async () => {
    const { r, profile, ring } = runtime()
    r.start(eventPlugin('ev7', `export default { async onEvent(e, ctx) { await new Promise((res) => setTimeout(res, 50)); ctx.log.info('got ' + e.id) } }`))
    await until(() => expect(r.status('ev7')?.status).toBe('running'))
    add(ring, 2)
    await until(() => expect(logOf(r, 'ev7')).toContain('got ev_aaaaaaaaaaaa_2'), 10_000)
    await r.stop('ev7')
    expect(JSON.parse(readFileSync(cursorFile(profile, 'ev7'), 'utf8')).cursor).toBe('ev_aaaaaaaaaaaa_2')
    expect(logOf(r, 'ev7')).not.toContain('did not finish within')
  }, 90_000)

  /** A cursor store whose second write waits for `release()`, and the order of what it was asked. */
  const gatedCursors = () => {
    const order: string[] = []
    let release: () => void = () => {}
    const gate = new Promise<void>((res) => (release = res))
    let writes = 0
    const store: CursorStore = {
      read: async () => {
        order.push('read')
        return null
      },
      write: async (c) => {
        writes += 1
        order.push(`write ${c}`)
        if (writes === 2) await gate
        order.push(`wrote ${c}`)
      }
    }
    return { order, release: () => release(), cursors: () => store }
  }

  // Final review M4: the stop's promise is not the only one that waits for the deliverer's last write
  it('makes a second stop wait for the cursor write the first one began', async () => {
    const c = gatedCursors()
    const { r, ring } = runtime({}, { cursors: c.cursors })
    r.start(eventPlugin('ev8', `export default { onEvent(e, ctx) { ctx.log.info('got ' + e.id) } }`))
    await until(() => expect(r.status('ev8')?.status).toBe('running'))
    add(ring, 1)
    await until(() => expect(c.order).toContain('write ev_aaaaaaaaaaaa_1'))
    void r.stop('ev8')
    let second = false
    void r.stop('ev8').then(() => (second = true))
    await until(() => expect(r.status('ev8')?.status).toBe('stopped'))
    await new Promise((res) => setTimeout(res, 300))
    expect(second).toBe(false)
    c.release()
    await until(() => expect(second).toBe(true))
  }, 90_000)

  it('starts a plugin again only once the cursor write of its stop has landed', async () => {
    const c = gatedCursors()
    const { r, ring } = runtime({}, { cursors: c.cursors })
    const p = eventPlugin('ev9', `export default { onEvent(e, ctx) { ctx.log.info('got ' + e.id) } }`)
    r.start(p)
    await until(() => expect(r.status('ev9')?.status).toBe('running'))
    add(ring, 1)
    await until(() => expect(c.order).toContain('write ev_aaaaaaaaaaaa_1'))
    void r.stop('ev9')
    await until(() => expect(r.status('ev9')?.status).toBe('stopped'))
    r.start(p)
    await new Promise((res) => setTimeout(res, 300))
    expect(c.order.filter((x) => x === 'read')).toHaveLength(1)
    c.release()
    await until(() => expect(c.order.filter((x) => x === 'read')).toHaveLength(2))
    expect(c.order.indexOf('wrote ev_aaaaaaaaaaaa_1')).toBeLessThan(c.order.lastIndexOf('read'))
  }, 90_000)

  // Review Focus 1
  it('stops a plugin whose onEvent never settles within its grace', async () => {
    const { r, ring } = runtime()
    r.start(eventPlugin('ev6', `export default { onEvent(e, ctx) { ctx.log.info('holding'); return new Promise(() => {}) } }`))
    await until(() => expect(r.status('ev6')?.status).toBe('running'))
    add(ring, 1)
    await until(() => expect(logOf(r, 'ev6')).toContain('holding'))
    const t0 = Date.now()
    await r.stop('ev6')
    expect(Date.now() - t0).toBeLessThan(10_000)
    expect(r.status('ev6')?.status).toBe('stopped')
  }, 90_000)
})

describe('notification plugins (plugin Phase 3 N1, N9, N10)', () => {
  const SEND = `export default { send(n, ctx) { ctx.log.info('sent ' + n.kind + ' ' + n.level + ' ' + n.title + ': ' + n.body + ' ' + n.id) } }`
  /** Appends one event of `type` at `occurredAt`. */
  const append = (ring: EventRing, type: string, occurredAt = new Date().toISOString(), payload: unknown = RUN): void =>
    void ring.append([{ type, jobId: 'job_1', runId: 'run_1', payload } as EventDraft], occurredAt)

  it('hands a provider each notification, worded, and nothing for other events', async () => {
    const { r, ring } = runtime()
    r.start(provider('n1', SEND))
    await until(() => expect(r.status('n1')?.status).toBe('running'))
    append(ring, 'job.created', undefined, { id: 'job_1', objective: 'Ship it' })
    append(ring, 'run.completed')
    await until(() => expect(logOf(r, 'n1')).toContain('sent run.completed info Ship it: Run 1 finished. ev_aaaaaaaaaaaa_2'))
    expect(logOf(r, 'n1').match(/\[info\] sent /g)).toHaveLength(1)
  }, 90_000)

  it('calls onEvent, then send, for a plugin that names both', async () => {
    const { r, ring } = runtime()
    const both = `export default {
      onEvent(e, ctx) { ctx.log.info('event ' + e.id) },
      send(n, ctx) { ctx.log.info('sent ' + n.id) }
    }`
    r.start({ ...provider('n2', both), capabilities: ['event', 'notification'] })
    await until(() => expect(r.status('n2')?.status).toBe('running'))
    append(ring, 'run.completed')
    await until(() => expect(logOf(r, 'n2')).toContain('sent ev_aaaaaaaaaaaa_1'))
    expect(logOf(r, 'n2')).toMatch(/event ev_aaaaaaaaaaaa_1[\s\S]*sent ev_aaaaaaaaaaaa_1/)
  }, 90_000)

  // Review Focus 1
  it('skips notifications older than an hour, counting them in one line, and sends the fresh ones', async () => {
    const { r, ring } = runtime()
    r.start(provider('n3', SEND))
    await until(() => expect(r.status('n3')?.status).toBe('running'))
    const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString()
    for (let i = 0; i < 3; i++) append(ring, 'run.completed', old)
    append(ring, 'run.failed', undefined, { ...RUN, outcome: 'failed' })
    await until(() => expect(logOf(r, 'n3')).toContain('sent run.failed error Ship it'))
    const log = logOf(r, 'n3')
    expect(log.match(/skipped/g)).toHaveLength(1)
    expect(log).toContain('[host] skipped 3 notifications older than an hour (ev_aaaaaaaaaaaa_1 to ev_aaaaaaaaaaaa_3)')
    expect(log).not.toContain('sent run.completed')
  }, 90_000)

  it('counts the stale ones once it has caught up, when no fresh one follows', async () => {
    const { r, ring } = runtime()
    r.start(provider('n4', SEND))
    await until(() => expect(r.status('n4')?.status).toBe('running'))
    append(ring, 'run.completed', new Date(Date.now() - 2 * 60 * 60_000).toISOString())
    await until(() => expect(logOf(r, 'n4')).toContain('[host] skipped 1 notification older than an hour (ev_aaaaaaaaaaaa_1)'))
  }, 90_000)

  it('logs a gap for a provider, and hands it nothing', async () => {
    const { r } = runtime({}, { cursors: () => ({ read: async () => 'ev_bbbbbbbbbbbb_9', write: async () => {} }) })
    r.start(provider('n5', SEND))
    await until(() => expect(logOf(r, 'n5')).toContain('[host] events were lost before the next one (older than the log keeps): no notification was sent for them'))
    expect(logOf(r, 'n5')).not.toContain('[info] sent')
  }, 90_000)

  it('fails the start of a provider whose entry has no send, saying so', async () => {
    const { r } = runtime({ failAfter: 1 })
    r.start(provider('n6', 'export default { onEvent() {} }'))
    await until(() => expect(r.status('n6')).toMatchObject({ status: 'failed', reason: expect.stringContaining('the notification capability needs send in its entry') }))
  }, 90_000)
})

describe('notification plugins, against what a person would not expect (plugin 3c final review)', () => {
  const word = (e: AsteraEvent): PluginNotification | null => notificationOf(e, { lang: 'en', objectiveOf: () => 'Ship it' })
  const append = (ring: EventRing, occurredAt = new Date().toISOString()): void =>
    void ring.append([{ type: 'run.completed', jobId: 'job_1', runId: 'run_1', payload: RUN } as EventDraft], occurredAt)

  // I1: a wording that fails is the Host's fault, not the plugin's, and retrying it changes nothing
  it('sends nothing for an event it cannot word, says so, and goes on at once', async () => {
    const notify = (e: AsteraEvent) => {
      if (e.sequence === 1) throw new Error('bad payload')
      return word(e)
    }
    const { r, ring } = runtime({}, { notify })
    r.start(provider('w1', `export default { send(n, ctx) { ctx.log.info('sent ' + n.id) } }`))
    await until(() => expect(r.status('w1')?.status).toBe('running'))
    append(ring)
    append(ring)
    await until(() => expect(logOf(r, 'w1')).toContain('sent ev_aaaaaaaaaaaa_2'))
    expect(logOf(r, 'w1')).toContain('[host] could not word run.completed ev_aaaaaaaaaaaa_1 (bad payload): it is not sent')
    expect(logOf(r, 'w1')).not.toContain('failed (try')
  }, 90_000)

  // M2: an attempt the deliverer gave up at the time limit must not go on to send beside the next try
  it('does not send for an attempt that ran past the time limit', async () => {
    const { r, ring } = runtime({}, { delivery: { timeoutMs: 300 } })
    const source = `import { existsSync, writeFileSync } from 'node:fs'
      import path from 'node:path'
      export default {
        async onEvent(e, ctx) {
          const m = path.join(ctx.plugin.dir, 'slow')
          if (!existsSync(m)) { writeFileSync(m, '1'); await new Promise((res) => setTimeout(res, 800)) }
        },
        send(n, ctx) { ctx.log.info('sent ' + n.id) }
      }`
    r.start({ ...provider('w2', source), capabilities: ['event', 'notification'] })
    await until(() => expect(r.status('w2')?.status).toBe('running'))
    append(ring)
    await until(() => expect(logOf(r, 'w2')).toContain('sent ev_aaaaaaaaaaaa_1'))
    await new Promise((res) => setTimeout(res, 1500))
    expect(logOf(r, 'w2').match(/sent ev_aaaaaaaaaaaa_1/g)).toHaveLength(1)
  }, 90_000)

  // M4: a notification that was fresh when it was first sent is tried until it is sent or given up, not skipped as stale
  it('keeps trying a notification that grows old while it fails, rather than counting it stale', async () => {
    // Fresh when first tried, two hours older on the Host's clock while the plugin still fails. It was a notification
    // 100 ms short of an hour, which under load was already an hour old at its first look (flaked, 2026-12-23).
    const down = path.join(dir, 'w3 down')
    writeFileSync(down, '1')
    const real = Date.now.bind(Date)
    let skew = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + skew)
    try {
      const { r, ring } = runtime({}, { delivery: { logEvery: 1 } })
      r.start(provider('w3', `import { existsSync } from 'node:fs'
        export default { send(no, ctx) { if (existsSync(${JSON.stringify(down)})) throw new Error('down'); ctx.log.info('sent ' + no.id) } }`))
      await until(() => expect(r.status('w3')?.status).toBe('running'))
      append(ring)
      await until(() => expect(logOf(r, 'w3')).toContain('failed (try 1)'))
      skew = 2 * 60 * 60_000
      await until(() => expect(logOf(r, 'w3')).toContain('failed (try 2)'))
      rmSync(down)
      await until(() => expect(logOf(r, 'w3')).toContain('sent ev_aaaaaaaaaaaa_1'))
      expect(logOf(r, 'w3')).not.toContain('skipped')
    } finally {
      clock.mockRestore()
      rmSync(down, { force: true })
    }
  }, 90_000)

  // 3c final review, re-graded from "declined": the give-up hour is the deliverer's own forward-only clock (3b M1)
  it('counts the give-up hour on the deliverer’s own clock, not the runtime’s', async () => {
    let skew = 0
    const { r, ring } = runtime({}, { now: () => Date.now() + skew, delivery: { retryFirstMs: 1_000, retryMaxMs: 1_000 } })
    r.start(eventPlugin('w4', `let n = 0; export default { onEvent(e, ctx) { if (++n <= 2) throw new Error('down ' + n); ctx.log.info('got ' + e.id) } }`))
    await until(() => expect(r.status('w4')?.status).toBe('running'))
    add(ring, 1)
    await until(() => expect(logOf(r, 'w4')).toContain('failed (try 1)'))
    skew = 2 * 60 * 60_000
    await until(() => expect(logOf(r, 'w4')).toContain('got ev_aaaaaaaaaaaa_1'))
    expect(logOf(r, 'w4')).not.toContain('gave up')
  }, 90_000)

  // M10: the stop says the stale ones still uncounted
  it('counts the stale notifications at the stop when nothing else has', async () => {
    const { r, ring } = runtime()
    const source = `export default {
      onEvent(e) { if (e.sequence === 3) return new Promise(() => {}) },
      send(n, ctx) { ctx.log.info('sent ' + n.id) }
    }`
    r.start({ ...provider('w5', source), capabilities: ['event', 'notification'] })
    await until(() => expect(r.status('w5')?.status).toBe('running'))
    const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString()
    append(ring, old)
    append(ring, old)
    append(ring)
    await new Promise((res) => setTimeout(res, 500))
    expect(logOf(r, 'w5')).not.toContain('skipped')
    await r.stop('w5')
    await until(() => expect(logOf(r, 'w5')).toContain('[host] skipped 2 notifications older than an hour (ev_aaaaaaaaaaaa_1 to ev_aaaaaaaaaaaa_2)'))
  }, 90_000)

  // M10: the ruling that a failed send hands the whole event over again, onEvent included
  it('hands a plugin that names both onEvent again when its send failed', async () => {
    const { r, ring } = runtime()
    const source = `let n = 0; export default {
      onEvent(e, ctx) { ctx.log.info('event ' + e.id) },
      send(no, ctx) { if (++n === 1) throw new Error('down'); ctx.log.info('sent ' + no.id) }
    }`
    r.start({ ...provider('w6', source), capabilities: ['event', 'notification'] })
    await until(() => expect(r.status('w6')?.status).toBe('running'))
    append(ring)
    await until(() => expect(logOf(r, 'w6')).toContain('sent ev_aaaaaaaaaaaa_1'))
    expect(logOf(r, 'w6').match(/event ev_aaaaaaaaaaaa_1/g)).toHaveLength(2)
  }, 90_000)
})

// Plugin Phase 5 C1-C5: a completion check plugin asked through the Host's own path, in a real plugin process
describe('completion check plugins through the Host (plugin Phase 5)', () => {
  const SOURCE = `export default {
    async runCheck(input, ctx) {
      const title = input.task.title
      if (title === 'boom') throw new Error('git is not installed')
      if (title === 'odd') return { status: 'maybe' }
      if (title === 'long') return { status: 'failed', summary: 'x'.repeat(5000), diagnostics: Array.from({ length: 150 }, (_, i) => ({ file: 'src/a.js', line: i + 1, message: 'adds console.log' })) }
      if (title === 'dirty') return { status: 'failed', summary: '1 leftover in ' + input.workspace.root, diagnostics: [{ file: 'src/a.js', line: 3, message: 'adds console.log', severity: 'error' }], externalUrl: 'https://ci.example/r/1' }
      return { status: 'passed', summary: 'checked by ' + ctx.plugin.id }
    }
  }`
  const input = (title: string) => ({ jobId: 'job1', runId: 'run1', taskId: 't1', task: { title }, workspace: { root: '/w' } })
  const listing = (id: string) => ({
    listNow: async () => ({ status: 200, body: { plugins: [{ id, displayName: 'Debug leftovers', enabled: true, status: 'running', capabilities: ['completion-check'] }] } })
  })

  it('answers a pass, a failure with its findings, a throw, an answer of the wrong shape and a cut answer', async () => {
    const { r } = runtime()
    r.start({ ...plugin('cc-real', SOURCE), capabilities: ['completion-check'], granted: [] })
    await until(() => expect(r.status('cc-real')?.status).toBe('running'))
    const checks = hostCompletionChecks({ manager: listing('cc-real') as never, runtime: r })
    expect(await checks.run('cc-real', input('clean'))).toEqual({ name: 'Debug leftovers', status: 'passed', summary: 'checked by cc-real' })
    expect(await checks.run('cc-real', input('dirty'))).toEqual({
      name: 'Debug leftovers',
      status: 'failed',
      summary: '1 leftover in /w',
      diagnostics: [{ file: 'src/a.js', line: 3, message: 'adds console.log', severity: 'error' }],
      externalUrl: 'https://ci.example/r/1'
    })
    expect(await checks.run('cc-real', input('boom'))).toEqual({ name: 'Debug leftovers', status: 'error', summary: 'runCheck threw: git is not installed' })
    expect((await checks.run('cc-real', input('odd'))).summary).toBe('the plugin answered with something that is not a check result: status must be passed, failed, error, pending or unknown')
    const long = await checks.run('cc-real', input('long'))
    // 5d: 20 are kept and the rest counted
    expect(long.diagnostics).toHaveLength(20)
    expect(long.diagnosticsTotal).toBe(150)
    expect(long.summary.length).toBeLessThanOrEqual(1000)
  }, 90_000)

  it('answers error saying so for a plugin that stopped', async () => {
    const { r } = runtime()
    r.start({ ...plugin('cc-stop', SOURCE), capabilities: ['completion-check'], granted: [] })
    await until(() => expect(r.status('cc-stop')?.status).toBe('running'))
    await r.stop('cc-stop')
    const checks = hostCompletionChecks({ manager: listing('cc-stop') as never, runtime: r })
    expect(await checks.run('cc-stop', input('clean'))).toEqual({ name: 'Debug leftovers', status: 'error', summary: 'cc-stop is stopped' })
  }, 90_000)
})

describe('job-source plugins (plugin Phase 4 J6, J8)', () => {
  const SOURCE = `export default {
    listItems(input) { return { items: [{ id: 'ENG-1', title: 'Fix ' + (input.query ?? '') }] } },
    getItem(id) { if (id === 'boom') throw new Error('401 Unauthorized'); return { id, title: 'Fix' } },
    buildJobContext(id) { return new Promise(() => {}) }
  }`
  const sourcePlugin = (name: string, source = SOURCE): PluginLaunch => ({ ...plugin(name, source), capabilities: ['job-source'], granted: [] })
  /** The failure `p` rejected with, as its status and message. */
  const failure = async (p: Promise<unknown>): Promise<{ status: number; message: string }> => {
    try {
      await p
    } catch (e) {
      if (e instanceof PluginRequestFailed) return { status: e.status, message: e.message }
      throw e
    }
    throw new Error('it did not reject')
  }

  it('asks a running job source and answers what it returned', async () => {
    const { r } = runtime()
    r.start(sourcePlugin('js1'))
    await until(() => expect(r.status('js1')?.status).toBe('running'))
    expect(await r.request('js1', 'jobSource.list', { query: 'login' }, 5_000)).toEqual({ items: [{ id: 'ENG-1', title: 'Fix login' }] })
  }, 90_000)

  it('rejects a function that threw with 502 and its message, and logs it', async () => {
    const { r } = runtime()
    r.start(sourcePlugin('js2'))
    await until(() => expect(r.status('js2')?.status).toBe('running'))
    expect(await failure(r.request('js2', 'jobSource.get', { id: 'boom' }, 5_000))).toEqual({ status: 502, message: 'getItem threw: 401 Unauthorized' })
    await until(() => expect(logOf(r, 'js2')).toContain('[host] jobSource.get failed: getItem threw: 401 Unauthorized'))
  }, 90_000)

  it('rejects past the time limit with 504', async () => {
    const { r } = runtime()
    r.start(sourcePlugin('js3'))
    await until(() => expect(r.status('js3')?.status).toBe('running'))
    expect(await failure(r.request('js3', 'jobSource.context', { id: 'ENG-1' }, 300))).toEqual({ status: 504, message: 'js3 did not answer within 0.3 s' })
  }, 90_000)

  // 5d (performance review M2): past the time limit the plugin is told, and that call's ctx.signal aborts
  it('cancels the call it stopped waiting for, so the plugin can stop it', async () => {
    const { r } = runtime()
    r.start(
      sourcePlugin(
        'js6',
        `export default { listItems() { return { items: [] } }, getItem() { return {} }, buildJobContext(id, ctx) { return new Promise(() => ctx.signal.addEventListener('abort', () => ctx.log.info('cancelled ' + id))) } }`
      )
    )
    await until(() => expect(r.status('js6')?.status).toBe('running'))
    expect(await failure(r.request('js6', 'jobSource.context', { id: 'ENG-9' }, 300))).toEqual({ status: 504, message: 'js6 did not answer within 0.3 s' })
    await until(() => expect(logOf(r, 'js6')).toContain('[info] cancelled ENG-9'))
  }, 90_000)

  // Review Focus 3: a person listing a source that does not run hears why at once
  it('rejects at once with 503, the status and the reason, when the plugin does not run', async () => {
    const { r } = runtime({ failAfter: 1 })
    expect(await failure(r.request('nobody', 'jobSource.list', {}, 5_000))).toEqual({ status: 503, message: 'nobody is not running' })
    r.start(sourcePlugin('js4', `export default { listItems() {}, getItem() {}, buildJobContext() {}, activate() { throw new Error('no key') } }`))
    await until(() => expect(r.status('js4')?.status).toBe('failed'))
    const t0 = Date.now()
    expect(await failure(r.request('js4', 'jobSource.list', {}, 15_000))).toMatchObject({ status: 503, message: expect.stringMatching(/^js4 is failed: activate threw: no key/) })
    expect(Date.now() - t0).toBeLessThan(1_000)
    r.start(sourcePlugin('js5'))
    await until(() => expect(r.status('js5')?.status).toBe('running'))
    await r.stop('js5')
    expect(await failure(r.request('js5', 'jobSource.list', {}, 5_000))).toEqual({ status: 503, message: 'js5 is stopped' })
  }, 90_000)

  // The 4a review's M10: a crash loop and an exit while it answers are 503 too, at once
  it('rejects with 503 at once while the plugin waits to restart, and when it exits while it answers', async () => {
    const { r } = runtime({ backoffMs: [60_000], failAfter: 5 })
    r.start(sourcePlugin('js7', `export default { listItems() {}, getItem() {}, buildJobContext() {}, activate() { throw new Error('no key') } }`))
    await until(() => expect(r.status('js7')?.reason).toBeDefined())
    const t0 = Date.now()
    expect(await failure(r.request('js7', 'jobSource.list', {}, 15_000))).toMatchObject({
      status: 503,
      message: expect.stringMatching(/^js7 is starting: restarting after activate threw: no key/)
    })
    expect(Date.now() - t0).toBeLessThan(1_000)
    r.start(sourcePlugin('js8', `export default { listItems() { process.exit(3) }, getItem() {}, buildJobContext() {} }`))
    await until(() => expect(r.status('js8')?.status).toBe('running'))
    expect(await failure(r.request('js8', 'jobSource.list', {}, 15_000))).toEqual({ status: 503, message: 'js8 exited while it answered' })
  }, 90_000)

  // The 4a review's M8: the launcher's not-ready code, from a race with a stop, is a plugin not running
  it('answers the launcher’s not-ready code as 503, and hides a secret in what a plugin threw', () => {
    const hide = (m: string): string => m.replaceAll('sk-1', '[redacted]')
    expect(requestFailure('js', new RpcError(RPC_NOT_READY, 'the plugin is stopping'), hide)).toMatchObject({ status: 503, message: 'js is not ready: the plugin is stopping' })
    expect(requestFailure('js', new RpcError(RPC_CLOSED, 'gone'), hide)).toMatchObject({ status: 503, message: 'js exited while it answered' })
    expect(requestFailure('js', new RpcError(-32603, 'listItems threw: 401 for sk-1'), hide)).toMatchObject({ status: 502, message: 'listItems threw: 401 for [redacted]' })
  })

  // Plugin Phase 5 C1: a check plugin is served through runCheck, and one without it does not start
  it('asks a running check plugin and answers what runCheck returned; one without runCheck does not start', async () => {
    const { r } = runtime({ failAfter: 1 })
    const check = (name: string, source: string): PluginLaunch => ({ ...plugin(name, source), capabilities: ['completion-check'], granted: [] })
    r.start(check('cc1', `export default { runCheck(input) { return { status: 'passed', summary: 'checked ' + input.task.title } } }`))
    await until(() => expect(r.status('cc1')?.status).toBe('running'))
    expect(await r.request('cc1', 'completionCheck.run', { input: { task: { title: 'T' } } }, 5_000)).toEqual({ status: 'passed', summary: 'checked T' })
    r.start(check('cc2', 'export default { listItems() {} }'))
    await until(() => expect(r.status('cc2')).toMatchObject({ status: 'failed', reason: expect.stringContaining('the completion-check capability needs runCheck in its entry') }))
  }, 90_000)

  it('fails the start of a job source whose entry lacks one of its functions, saying which', async () => {
    const { r } = runtime({ failAfter: 1 })
    r.start(sourcePlugin('js6', 'export default { listItems() {}, buildJobContext() {} }'))
    await until(() => expect(r.status('js6')).toMatchObject({ status: 'failed', reason: expect.stringContaining('the job-source capability needs getItem in its entry') }))
  }, 90_000)

  // Plugin agent tools design §1
  it('does not start an agent-tool plugin whose entry has no callTool', async () => {
    const { r } = runtime({ failAfter: 1 })
    r.start({ ...plugin('at1', 'export default { onPanelMessage() {} }'), capabilities: ['agent-tool'] })
    await until(() => expect(r.status('at1')).toMatchObject({ status: 'failed', reason: expect.stringContaining('the agent-tool capability needs callTool in its entry') }))
  }, 90_000)
})

// Batch C design §1a: Host code sets the text of its own status bar items, which the Host relays to the app
describe('status bar text through the runtime', () => {
  const barPlugin = (name: string, source: string): PluginLaunch => ({ ...plugin(name, source), statusItems: ['count'] })
  const watch = (): { sent: [string, string, string][]; statusText: (plugin: string, item: string, text: string) => void } => {
    const sent: [string, string, string][] = []
    return { sent, statusText: (plugin, item, text) => void sent.push([plugin, item, text]) }
  }

  it('refuses an id the plugin does not contribute', async () => {
    const w = watch()
    const { r } = runtime({}, { statusText: w.statusText })
    r.start(barPlugin('bar1', `export default { async activate(ctx) { await ctx.statusBar.set('other', 'x').then(() => console.error('set'), (e) => console.error('refused ' + e.message)) } }`))
    await until(() => expect(logOf(r, 'bar1')).toContain("refused other is not one of this plugin's status bar items"))
    expect(w.sent).toEqual([])
  })

  it('refuses text over 24 characters, a line break and a non-string', async () => {
    const w = watch()
    const { r } = runtime({}, { statusText: w.statusText })
    r.start(
      barPlugin(
        'bar2',
        `export default { async activate(ctx) {
          const tries = ['x'.repeat(25), 'a\\nb', 42, '   ']
          for (const t of tries) await ctx.statusBar.set('count', t).then(() => console.error('set'), (e) => console.error('refused ' + e.message))
          console.error('done')
        } }`
      )
    )
    await until(() => expect(logOf(r, 'bar2')).toContain('done'))
    const log = logOf(r, 'bar2')
    expect(log).toContain('refused a status bar text is at most 24 characters')
    expect(log).toContain('refused a status bar text is one line of plain text')
    expect(log).toContain('refused statusBar.set needs { id, text }')
    expect(log).toContain("refused a status bar text needs a visible character; an empty text shows the manifest's")
    expect(log).not.toContain('set\n')
    expect(w.sent).toEqual([])
  })

  it('passes the first change at once and coalesces the rest to one a second', async () => {
    const w = watch()
    const { r } = runtime({}, { statusText: w.statusText })
    r.start(
      barPlugin(
        'bar3',
        `export default { async activate(ctx) {
          await ctx.statusBar.set('count', 'GitLab 1'); await ctx.statusBar.set('count', 'GitLab 2'); await ctx.statusBar.set('count', 'GitLab 3')
          console.error('set')
        } }`
      )
    )
    await until(() => expect(logOf(r, 'bar3')).toContain('set'))
    expect(w.sent).toEqual([['bar3', 'count', 'GitLab 1']])
    await until(() => expect(w.sent).toEqual([['bar3', 'count', 'GitLab 1'], ['bar3', 'count', 'GitLab 3']]), 5_000)
  })

  it('drops a held change when the process ends, sending the manifest text once and nothing after', async () => {
    const w = watch()
    const { r } = runtime({ failAfter: 1 }, { statusText: w.statusText })
    r.start(
      barPlugin(
        'bar6',
        `export default { async activate(ctx) {
          await ctx.statusBar.set('count', 'GitLab 1'); await ctx.statusBar.set('count', 'GitLab 2')
          console.error('set'); setTimeout(() => process.exit(3), 50)
        } }`
      )
    )
    await until(() => expect(w.sent).toEqual([['bar6', 'count', 'GitLab 1'], ['bar6', 'count', '']]))
    await new Promise((x) => setTimeout(x, 1500))
    expect(w.sent.filter((s) => s[2] === 'GitLab 2')).toEqual([])
  })

  it('keeps the last text for status() and drops it when the plugin stops', async () => {
    const w = watch()
    const { r } = runtime({}, { statusText: w.statusText })
    r.start(barPlugin('bar4', `export default { async activate(ctx) { await ctx.statusBar.set('count', 'GitLab 3'); console.error('set') } }`))
    await until(() => expect(logOf(r, 'bar4')).toContain('set'))
    expect(r.status('bar4')?.statusText).toEqual({ count: 'GitLab 3' })
    await r.stop('bar4')
    expect(r.status('bar4')?.statusText).toBeUndefined()
    expect(w.sent.at(-1)).toEqual(['bar4', 'count', ''])
  })

  it('treats empty text as the manifest text again', async () => {
    const w = watch()
    const { r } = runtime({}, { statusText: w.statusText })
    r.start(barPlugin('bar5', `export default { async activate(ctx) { await ctx.statusBar.set('count', 'GitLab 2'); await new Promise((x) => setTimeout(x, 1100)); await ctx.statusBar.set('count', ''); console.error('cleared') } }`))
    await until(() => expect(logOf(r, 'bar5')).toContain('cleared'))
    expect(r.status('bar5')?.statusText).toBeUndefined()
    expect(w.sent).toEqual([
      ['bar5', 'count', 'GitLab 2'],
      ['bar5', 'count', '']
    ])
  })
})

// PE-B part 1: messages between a plugin's panels and its Host code go through the Host
describe('panel messages through the runtime', () => {
  it('relays panels.post', async () => {
    const posts: unknown[] = []
    const { r } = runtime({}, { postToPanels: (plugin, panel, message) => void posts.push({ plugin, panel, message }) })
    r.start(plugin('posting', `export default { async activate(ctx) { await ctx.panels.post({ hello: 1 }, { panel: 'main' }); await ctx.panels.post('all'); console.error('posted') } }`))
    await until(() => expect(logOf(r, 'posting')).toContain('posted'))
    expect(posts).toEqual([
      { plugin: 'posting', panel: 'main', message: { hello: 1 } },
      { plugin: 'posting', panel: undefined, message: 'all' }
    ])
  })

  it('refuses a panels.post past 64 KiB', async () => {
    const posts: unknown[] = []
    const { r } = runtime({}, { postToPanels: (plugin, panel, message) => void posts.push({ plugin, panel, message }) })
    r.start(plugin('big', `export default { async activate(ctx) { await ctx.panels.post('x'.repeat(70000)).then(() => console.error('sent'), (e) => console.error('refused ' + e.message)) } }`))
    await until(() => expect(logOf(r, 'big')).toContain('refused'))
    expect(posts).toEqual([])
  })

  it('refuses the 21st panels.post in a second', async () => {
    const posts: unknown[] = []
    const { r } = runtime({}, { postToPanels: (plugin, panel, message) => void posts.push({ plugin, panel, message }) })
    r.start(
      plugin(
        'chatty',
        `export default { async activate(ctx) {
          const all = await Promise.allSettled(Array.from({ length: 25 }, (_, i) => ctx.panels.post(i)))
          console.error('ok ' + all.filter((x) => x.status === 'fulfilled').length + ' refused ' + all.filter((x) => x.status === 'rejected').length)
        } }`
      )
    )
    await until(() => expect(logOf(r, 'chatty')).toContain('ok 20 refused 5'))
    expect(posts).toHaveLength(20)
  })

  it('asks a plugin panel.message and answers its reply', async () => {
    const { r } = runtime()
    r.start(plugin('answering', `export default { onPanelMessage(message, from) { return { got: message, from: from.panel } } }`))
    await until(() => expect(r.status('answering')).toMatchObject({ status: 'running' }))
    expect(await r.request('answering', 'panel.message', { panel: 'main', message: { q: 1 } }, 10_000)).toEqual({ got: { q: 1 }, from: 'main' })
  })
})
