// The tools Docker Explorer offers agents (plugin agent tools design §7): reads of a Docker context the person allowed,
// the current one when the call names none, pinned with --context; an allowance ends when the context's endpoint
// changes. An action waits on the panel's card, runs as the panel runs one once the person runs it, and its end is told
// to the agent.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import { fakeRunner, lines, VERSION, CONTEXTS, PS, IMAGES, COMPOSE_LS, type FakeAnswer } from './fakeRunner'

const { createServer } = await import('../lib/server.mjs')

const ID = PS[0].ID
const VIEW = 'view0123456789ab'
const ENDPOINT = 'npipe:////./pipe/dockerDesktopLinuxEngine'
const ALLOWED = { 'agents:contexts': [{ name: 'desktop-linux', endpoint: ENDPOINT }] }
const INSPECT = [{ Id: ID, Name: '/shop-cache-1', Config: { Env: ['REDIS_PASSWORD=hunter2', 'PATH=/usr/bin'] } }]

function rig(o: { storage?: Record<string, unknown>; extra?: Array<[RegExp, FakeAnswer]> } = {}) {
  const run = fakeRunner([
    ...(o.extra ?? []),
    [/^version /, { stdout: JSON.stringify(VERSION) }],
    [/^context ls /, { stdout: lines(CONTEXTS) }],
    [/^--context desktop-linux ps /, { stdout: lines(PS) }],
    [/^--context desktop-linux images /, { stdout: lines(IMAGES) }],
    [/^--context desktop-linux inspect /, { stdout: JSON.stringify(INSPECT) }],
    [/^--context desktop-linux logs /, { stdout: '2026-12-06T00:00:00Z ready\n' }],
    [/^--context desktop-linux compose ls /, { stdout: JSON.stringify(COMPOSE_LS) }]
  ])
  let clock = 0
  let n = 0
  const timeouts = new Map<number, { at: number; fn: () => void }>()
  let tid = 0
  const posted: Array<Record<string, any>> = []
  const store: Record<string, unknown> = { ...o.storage }
  const server = createServer({
    version: '0.1.0',
    hostname: 'pc',
    // The fixtures are Docker's answers on Windows (fakeRunner): their Compose files are Windows paths
    platform: 'win32',
    post: async (m: Record<string, any>) => void posted.push(m),
    now: () => clock,
    runner: run,
    fs,
    env: {},
    newId: () => `id-${++n}`,
    emptyDir: async () => 'EMPTY-FOLDER',
    setInterval: (() => 1) as unknown as typeof setInterval,
    clearInterval: (() => {}) as unknown as typeof clearInterval,
    setTimeout: ((fn: () => void, ms: number) => {
      timeouts.set(++tid, { at: clock + ms, fn })
      return tid
    }) as unknown as typeof setTimeout,
    clearTimeout: ((id: number) => void timeouts.delete(id)) as unknown as typeof clearTimeout,
    storage: {
      get: async (k: string) => store[k],
      set: async (k: string, v: unknown) => void (store[k] = v),
      delete: async (k: string) => void delete store[k],
      keys: async () => Object.keys(store)
    }
  })
  const settle = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve()
  }
  const advance = async (ms: number) => {
    clock += ms
    for (const [id, x] of [...timeouts])
      if (x.at <= clock) {
        timeouts.delete(id)
        x.fn()
      }
    await settle()
  }
  const ask = (m: unknown) => server.handle(m, { panel: 'explorer' }) as Promise<Record<string, any>>
  const tool = (name: string, input: Record<string, unknown>, call: Record<string, unknown>) => server.callTool(name, input, call) as Promise<Record<string, any>>
  return { run, server, ask, tool, posted, store, settle, advance }
}
const read = (over: Record<string, unknown> = {}) => ({ id: 'c1', effect: 'read', approveBy: null, project: { root: 'C:\\shop', name: 'shop' }, agent: { session: 's1', name: 'api-check', vendor: 'codex' }, ...over })
const change = (over: Record<string, unknown> = {}) => read({ effect: 'change', approveBy: new Date(600_000).toISOString(), ...over })
const pinned = (r: ReturnType<typeof rig>) => r.run.calls.filter((c) => c.args[0] === '--context')

describe('Docker Explorer agent reads', () => {
  it('reads only an allowed context, the current one when the call names none', async () => {
    const off = rig()
    expect(await off.tool('containers', {}, read())).toMatchObject({ refused: { problem: 'not-allowed', detail: expect.stringContaining('Allow AI agents') } })
    expect(pinned(off)).toEqual([])
    const r = rig({ storage: ALLOWED })
    expect(await r.tool('containers', {}, read())).toEqual({
      summary: 'desktop-linux: 2 containers',
      data: {
        context: 'desktop-linux',
        containers: [
          { id: ID, name: 'shop-cache-1', image: 'redis:7-alpine', state: 'running', status: 'Up 3 days', ports: '0.0.0.0:6379->6379/tcp', project: 'shop' },
          { id: PS[1].ID, name: 'lonely', image: 'ubuntu:24.04', state: 'exited', status: 'Exited (0) 2 weeks ago', ports: '', project: null }
        ],
        cut: false
      }
    })
    expect((await r.tool('images', { context: 'desktop-linux' }, read())).data.images).toEqual([{ id: '329bb78715a6', repository: 'redis', tag: '7-alpine', size: '41MB' }])
    expect(await r.tool('containers', { context: 'default' }, read())).toMatchObject({ refused: { problem: 'not-allowed' } })
    expect(await r.tool('containers', { context: 'nope' }, read())).toMatchObject({ refused: { problem: 'no-context' } })
    expect(pinned(r).every((c) => c.args[1] === 'desktop-linux')).toBe(true)
  })

  it('refuses a context whose endpoint changed since it was allowed (Review Focus 5)', async () => {
    const r = rig({ storage: { 'agents:contexts': [{ name: 'desktop-linux', endpoint: 'tcp://10.0.4.12:2376' }] } })
    expect(await r.tool('containers', {}, read())).toMatchObject({ refused: { problem: 'not-allowed' } })
    expect(pinned(r)).toEqual([])
  })

  it('inspects a container with its environment masked as the panel masks it', async () => {
    const r = rig({ storage: ALLOWED })
    const a = await r.tool('inspect', { container: ID }, read())
    expect(a.summary).toBe('inspect shop-cache-1 on desktop-linux')
    expect(a.data.text).toContain('REDIS_PASSWORD=••••')
    expect(a.data.text).not.toContain('hunter2')
    expect(await r.tool('inspect', { container: 'not-an-id' }, read())).toMatchObject({ refused: { problem: 'bad-input' } })
  })

  it('reads a container’s last log lines: 200 by default, at most 500, the end kept within 40,000 characters', async () => {
    const r = rig({ storage: ALLOWED })
    await r.tool('logs', { container: ID }, read())
    expect(pinned(r).at(-1)?.args).toEqual(['--context', 'desktop-linux', 'logs', '--tail', '200', '--timestamps', ID])
    await r.tool('logs', { container: ID, tail: 500, since: '10m' }, read())
    expect(pinned(r).at(-1)?.args).toEqual(['--context', 'desktop-linux', 'logs', '--tail', '500', '--timestamps', '--since', '10m', ID])
    for (const bad of [{ tail: 501 }, { tail: 0 }, { since: '10m; rm -rf /' }])
      expect(await r.tool('logs', { container: ID, ...bad }, read()), JSON.stringify(bad)).toMatchObject({ refused: { problem: 'bad-input' } })
    const long = rig({ storage: ALLOWED, extra: [[/^--context desktop-linux logs /, { stdout: `${'x'.repeat(60_000)}THE END\n`, stderr: 'warn\n' }]] })
    const a = await long.tool('logs', { container: ID }, read())
    expect(a.data.cut).toBe(true)
    expect(a.data.stdout.endsWith('THE END\n')).toBe(true)
    expect(a.data.stderr).toBe('warn\n')
    expect(JSON.stringify(a.data).length).toBeLessThanOrEqual(40_000)
    // Final review M7: within Astera's 30 s with the status read before it, and every line counted
    expect(pinned(long).at(-1)?.timeoutMs).toBe(15_000)
    const both = rig({ storage: ALLOWED, extra: [[/^--context desktop-linux logs /, { stdout: 'a\n', stderr: 'b\n' }]] })
    expect((await both.tool('logs', { container: ID }, read())).summary).toBe(`logs of ${ID.slice(0, 12)} on desktop-linux: 2 lines`)
  })
})

describe('Docker Explorer agent actions', () => {
  async function asked(r: ReturnType<typeof rig>, input: Record<string, unknown> = { action: 'stop', container: ID }) {
    const outcome = r.tool('action', input, change())
    await r.settle()
    const req = r.posted.filter((m) => m.type === 'agent.request').at(-1)
    expect(req, 'agent.request posted').toBeDefined()
    return { outcome, id: req!.request.id as string, request: req!.request }
  }

  it('waits on the card until the person runs it, then tells the agent it was done', async () => {
    const r = rig({ storage: ALLOWED })
    const { outcome, id, request } = await asked(r)
    expect(request).toMatchObject({ kind: 'action', action: 'stop', target: 'shop-cache-1', command: `docker --context desktop-linux stop ${ID}`, context: 'desktop-linux', remote: false, agent: { name: 'api-check', vendor: 'codex' }, projectName: 'shop', expiresAt: 600_000 })
    expect(request.root).toBeUndefined()
    expect(r.run.streams).toEqual([])
    expect(await r.ask({ v: 1, type: 'agent.pending' })).toMatchObject({ ok: true, requests: [{ id }] })
    const plan = await r.ask({ v: 1, type: 'plan', agentRequest: id })
    expect(plan).toMatchObject({ ok: true, plan: { command: request.command, agentRequest: id } })
    expect(await r.ask({ v: 1, type: 'plan', agentRequest: id })).toMatchObject({ ok: false, problem: 'no-request' })
    expect(await r.ask({ v: 1, type: 'act', view: VIEW, planId: plan.plan.id })).toMatchObject({ ok: true })
    expect(r.run.streams.map((s) => s.args)).toEqual([['--context', 'desktop-linux', 'stop', ID]])
    r.run.streams[0].say('shop-cache-1\n')
    r.run.streams[0].finish({ code: 0 })
    expect(await outcome).toEqual({ summary: `docker --context desktop-linux stop ${ID}: done`, data: { outcome: 'done', command: request.command, output: 'shop-cache-1\n' } })
  })

  it('tells the agent an action the person declined, one that failed, and one nobody ran in time (Review Focus 1)', async () => {
    const r = rig({ storage: ALLOWED })
    const first = await asked(r)
    expect(await r.ask({ v: 1, type: 'agent.decline', id: first.id })).toEqual({ v: 1, ok: true, declined: true })
    expect(await first.outcome).toEqual({ refused: { problem: 'declined', detail: 'the person declined it in Docker Explorer' } })
    const second = await asked(r, { action: 'restart', container: ID })
    const plan = await r.ask({ v: 1, type: 'plan', agentRequest: second.id })
    await r.ask({ v: 1, type: 'act', view: VIEW, planId: plan.plan.id })
    r.run.streams.at(-1)!.say('Error response from daemon: boom\n')
    r.run.streams.at(-1)!.finish({ code: 1 })
    // Final review I4: it ran and failed, which the agent hears as a failure, never as "refused"
    await expect(second.outcome).rejects.toThrow('docker exited with 1: Error response from daemon: boom')
    const late = await asked(r)
    await r.advance(600_000)
    expect(await late.outcome).toEqual({ refused: { problem: 'not-approved', detail: 'nobody approved it in Docker Explorer in time' } })
  })

  // Final review I3: a Run that never reaches its action still ends the agent's call
  it('ends the call of an action whose Run could not plan it, or that never started after Run', async () => {
    let broken = false
    const r = rig({ storage: ALLOWED, extra: [[/^context ls /, () => (broken ? { code: 1, stderr: 'error during connect: daemon gone' } : { stdout: lines(CONTEXTS) })]] })
    const first = await asked(r)
    broken = true
    expect(await r.ask({ v: 1, type: 'plan', agentRequest: first.id })).toMatchObject({ ok: false, problem: 'failed' })
    expect(await first.outcome).toMatchObject({ refused: { problem: 'not-run' } })
    broken = false
    const second = await asked(r)
    expect((await r.ask({ v: 1, type: 'plan', agentRequest: second.id })).ok).toBe(true)
    await r.advance(130_000)
    expect(await second.outcome).toEqual({ refused: { problem: 'not-run', detail: 'Run was pressed in Docker Explorer, but the action never started' } })
  })

  // Final review I4: an action stopped while it ran may have half run
  it('tells the agent an action cancelled while it ran as a failure', async () => {
    const r = rig({ storage: ALLOWED })
    const { outcome, id } = await asked(r)
    const plan = await r.ask({ v: 1, type: 'plan', agentRequest: id })
    const act = await r.ask({ v: 1, type: 'act', view: VIEW, planId: plan.plan.id })
    await r.ask({ v: 1, type: 'cancel', runId: act.runId })
    await expect(outcome).rejects.toThrow('stopped in Docker Explorer before it finished')
  })

  it('refuses at Run an action whose context was switched off or whose endpoint changed since the agent asked', async () => {
    const r = rig({ storage: ALLOWED })
    const { outcome, id } = await asked(r)
    r.store['agents:contexts'] = []
    expect(await r.ask({ v: 1, type: 'plan', agentRequest: id })).toMatchObject({ ok: false, problem: 'not-allowed' })
    expect(await outcome).toMatchObject({ refused: { problem: 'not-allowed' } })
    expect(r.run.streams).toEqual([])
  })

  it('refuses an action it cannot plan before asking the person', async () => {
    const r = rig({ storage: ALLOWED })
    expect(await r.tool('action', { action: 'up', project: 'shop' }, change())).toMatchObject({ refused: { problem: 'elsewhere' } })
    expect(await r.tool('action', { action: 'stop', project: 'shop' }, change())).toMatchObject({ refused: { problem: 'bad-input' } })
    expect(await r.tool('action', { action: 'stop' }, change())).toMatchObject({ refused: { problem: 'bad-input' } })
    expect(r.posted.filter((m) => m.type === 'agent.request')).toEqual([])
  })
})

describe('the Docker contexts allowed for agents', () => {
  it('keeps a context with the endpoint the person saw, refuses one that changed, and lets it go', async () => {
    const r = rig()
    expect(await r.ask({ v: 1, type: 'agents.allow', context: 'desktop-linux', endpoint: ENDPOINT, on: true })).toEqual({ v: 1, ok: true })
    expect(r.store['agents:contexts']).toEqual([{ name: 'desktop-linux', endpoint: ENDPOINT }])
    expect(await r.ask({ v: 1, type: 'agents.allowed' })).toEqual({ v: 1, ok: true, contexts: [{ name: 'desktop-linux', endpoint: ENDPOINT }] })
    expect(await r.ask({ v: 1, type: 'agents.allow', context: 'default', endpoint: 'tcp://elsewhere:2376', on: true })).toMatchObject({ ok: false, problem: 'context-changed' })
    expect(await r.ask({ v: 1, type: 'agents.allow', context: 'desktop-linux', endpoint: ENDPOINT, on: false })).toEqual({ v: 1, ok: true })
    expect(r.store['agents:contexts']).toEqual([])
  })
})
