import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PtyRegistry, type RegistryPty } from './registry'
import { ProcRegistry } from './procRegistry'
import { composeHostSlack, hostSlackLog, HOST_SLACK_START_GRACE_MS } from './slackWiring'
import { flushAllLogsSync } from '../core/log/logWriter'
import { t } from '../core/i18n'
import type { HostSlackSdk } from './slackSdk'
import type { SlackConfig } from '../core/slack/config'
import type { Account } from '../core/types'
import type { CodexRolloutDeps } from '../core/sessions/codexRolloutWatcher'
import { rolloutOwnerReader } from '../core/rolling/rolloutOwner'
import type { AgentTerminalSignal, HostSession } from '../core/orchestration/command'
import type { AcpSessionSignal } from './acpSessions'
import type { AcpSessionRecord } from '../core/acpSessions/registry'
import type { NotedThread } from '../core/slack/threadNote'
import type { ChatTurn } from '../core/sessions/chatRead'
import type { AgentInput, AgentInputResult } from '../core/sessions/agentInput'

// The deps composeHostSlack hands its codex rollout watcher; the class itself stays the real one
const captured = vi.hoisted(() => ({ watcherDeps: [] as unknown[] }))
vi.mock('../core/sessions/codexRolloutWatcher', async (orig) => {
  const m = await orig<typeof import('../core/sessions/codexRolloutWatcher')>()
  class Recording extends m.CodexRolloutWatcher {
    constructor(d: ConstructorParameters<typeof m.CodexRolloutWatcher>[0]) {
      super(d)
      captured.watcherDeps.push(d)
    }
  }
  return { ...m, CodexRolloutWatcher: Recording }
})

const CFG: SlackConfig = { webhookUrl: null, botToken: 'xoxb-fake', channelId: 'C1', appToken: 'xapp-fake', memberId: 'U1', runReports: true }
const account: Account = { id: 'a1', label: 'home', configDir: 'C:\\c1', color: '#fff', createdAt: '2026-09-26T00:00:00Z' }

/** A fake SDK. `live` is the set of open sockets; `peak` the most ever open at once; `trail` the order
 *  of opens and closes. `delay` makes start and disconnect take a turn of the timer queue, so a close
 *  and an open that were not serialized would overlap. */
function fakeSlack(o: { delay?: number } = {}) {
  const live = new Set<object>()
  const clients: Array<{ emit(ev: string, arg: unknown): void }> = []
  const posts: Array<{ channel: string; text: string; thread_ts?: string }> = []
  const trail: string[] = []
  let peak = 0
  let ts = 0
  const wait = (): Promise<void> => (o.delay ? new Promise((r) => setTimeout(r, o.delay)) : Promise.resolve())
  let posters = 0
  const sdk: HostSlackSdk = {
    createPoster: () => { posters++; return { chat: { postMessage: async (m) => { posts.push(m); return { ok: true, ts: `t${++ts}` } } } } },
    createClient: () => {
      const handlers = new Map<string, (arg: never) => void>()
      const n = clients.length + 1
      const c = {
        on: (e: string, l: (arg: never) => void) => { handlers.set(e, l) },
        start: async () => { trail.push(`open ${n}`); live.add(c); peak = Math.max(peak, live.size); await wait() },
        // A disconnect of a socket already closed closes nothing (the inbox closes a start that resolves
        // after its stop, final review C1).
        disconnect: async () => { await wait(); if (live.delete(c)) trail.push(`close ${n}`) },
        emit: (e: string, arg: unknown) => handlers.get(e)?.(arg as never)
      }
      clients.push(c)
      return c
    }
  }
  return { sdk, live, clients, posts, trail, peak: () => peak, posters: () => posters }
}

function fakePty(): RegistryPty & { emit(d: string): void; sent: string[] } {
  let onData: (d: string) => void = () => {}
  const sent: string[] = []
  return { pid: 1, sent, onData: (cb) => { onData = cb }, onExit: () => {}, write: (d) => { sent.push(d) }, resize: () => {}, kill: () => {}, pause: () => {}, resume: () => {}, emit: (d) => onData(d) }
}

/** An agent terminal manager (S5b) over fixed rows: `tell` is one of its signals. */
function fakeAgentTerminals(rows: HostSession[] = [], answer: string | null = null) {
  const listeners = new Set<(id: string, s: AgentTerminalSignal) => void>()
  const threads: Array<[string, NotedThread | null]> = []
  return {
    rows,
    threads,
    subscribe: (cb: (id: string, s: AgentTerminalSignal) => void) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    list: () => rows.map((r) => ({ ...r })),
    lastAnswer: async () => answer,
    setSlackThread: (id: string, t: NotedThread | null) => {
      threads.push([id, t])
    },
    tell: (id: string, s: Partial<AgentTerminalSignal>) => {
      for (const cb of [...listeners]) cb(id, { state: 'waiting', prompt: null, alive: true, notify: false, ...s })
    }
  }
}
const agentRow = (id: string, o: Partial<HostSession> = {}): HostSession => ({
  id,
  kind: 'terminal',
  title: null,
  accountId: null,
  cwd: 'D:/a',
  alive: true,
  state: 'unknown',
  agent: { id: 'opencode', instanceId: 'ext_1', name: 'OpenCode', adapter: 'pty' },
  slack: true,
  ...o
})
/** An ACP session manager (S5) over fixed records, `live` the ids whose agent runs; `tell` is one of its signals. */
function fakeAcp(records: AcpSessionRecord[] = [], live: string[] = [], turns: ChatTurn[] = []) {
  const listeners = new Set<(id: string, s: AcpSessionSignal) => void>()
  const threads: Array<[string, NotedThread | null]> = []
  return {
    records,
    liveIds: live,
    threads,
    subscribe: (cb: (id: string, s: AcpSessionSignal) => void) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    live: () => live.map((id) => ({ id, cwd: 'D:/c', title: id })),
    chatTurns: vi.fn(async (_id: string, _last: number) => turns),
    setSlackThread: (id: string, t: NotedThread | null) => {
      threads.push([id, t])
    },
    recordOf: (id: string) => records.find((r) => r.id === id) ?? null,
    tell: (id: string, s: AcpSessionSignal) => {
      for (const cb of [...listeners]) cb(id, s)
    }
  }
}
const acpRecord = (id: string, o: Partial<AcpSessionRecord> = {}): AcpSessionRecord =>
  ({
    schemaVersion: 1,
    id,
    title: null,
    cwd: 'D:/c',
    agent: { id: 'antigravity', instanceId: 'ext_2', name: 'Antigravity', adapter: 'acp' },
    lifecycle: 'ready',
    slack: true,
    ...o
  }) as AcpSessionRecord

async function rig(o: { asks?: (sessionId: string) => Promise<boolean>; keep?: boolean; sdk?: boolean; delay?: number; profileDir?: string; readConfig?: (() => Promise<SlackConfig>) | null; statusLinePayload?: () => Promise<unknown>; hostChains?: string[]; manualGrace?: boolean; agentTerminals?: ReturnType<typeof fakeAgentTerminals>; acp?: ReturnType<typeof fakeAcp>; agentInput?: AgentInput } = {}) {
  const slack = fakeSlack({ delay: o.delay })
  const ptys = new Map<string, ReturnType<typeof fakePty>>()
  let next = ''
  const registry = new PtyRegistry({ spawn: () => { const p = fakePty(); ptys.set(next, p); return p }, log: () => {} })
  const procs = new ProcRegistry({ spawn: () => { throw new Error('no procs here') }, log: () => {} })
  // `app`: a greeted app is attached (it may yield Slack); `keep`: one that keeps Slack is.
  const state = { keep: o.keep ?? false, app: false }
  // The start grace (final review I1). By default it ends at once, so a rig with no app activates on
  // start as before; `manualGrace` holds it until the test calls `grace.fire()`.
  const grace = { ms: -1, fn: null as (() => void) | null, cancelled: false, fire: () => grace.fn?.() }
  const after = o.manualGrace
    ? (ms: number, fn: () => void) => {
        grace.ms = ms
        grace.fn = () => { if (!grace.cancelled) fn() }
        return () => { grace.cancelled = true }
      }
    : (_ms: number, fn: () => void) => { queueMicrotask(fn); return () => {} }
  const logs: string[] = []
  /** The app's acts (a chat send, a card answer through slackChatAnswer). */
  const act = vi.fn(async () => null)
  const wiring = composeHostSlack({
    profileDir: o.profileDir ?? mkdtempSync(path.join(os.tmpdir(), 'astera-host-slack-')),
    sdk: o.sdk === false ? null : slack.sdk,
    registry,
    procs,
    statusLinePayload: o.statusLinePayload ?? (async () => null),
    chats: null,
    rolling: { has: (id: string) => (o.hostChains ?? []).includes(id), account: (id: string) => (id === account.id ? account : null) },
    server: () => ({ appsKeep: () => state.keep, hasApp: () => state.keep || state.app, act }),
    lang: () => 'en',
    log: (m) => logs.push(m),
    ...(o.readConfig === null ? {} : { readConfig: o.readConfig ?? (async () => ({ ...CFG })) }),
    every: () => () => {},
    after,
    agentTerminals: () => o.agentTerminals ?? null,
    acp: () => o.acp ?? null,
    agentInput: () => o.agentInput ?? null,
    ...(o.asks ? { asks: o.asks } : {})
  })
  /** An agent terminal session's own pty (S5b), as the agent terminal manager opens it. */
  const openAgentPty = (id: string) => {
    next = `p-${id}`
    registry.open({ id: next, file: 'x', args: [], opts: { cwd: 'D:/a', cols: 80, rows: 24, env: {} }, meta: { kind: 'agent', id, restore: { agentId: 'ext_1', cwd: 'D:/a', title: null } } })
  }
  const openSession = (id: string, restore: Record<string, unknown> = {}) => {
    next = `p-${id}`
    registry.open({ id: next, file: 'x', args: [], opts: { cwd: 'D:/p', cols: 80, rows: 24, env: {} }, meta: { kind: 'session', id, restore: { accountId: 'a1', cwd: 'D:/p', title: id, slackNotify: true, ...restore } } })
  }
  return { wiring, slack, registry, ptys, state, logs, act, openSession, openAgentPty, grace, active: () => vi.waitFor(() => expect(wiring.active()).toBe(true)) }
}

describe('composeHostSlack (Slack in the Host Task 5, S1, S2, S4)', () => {
  // Task D review Minor 5: the Host's codex watcher asks whose codex holds a rollout about the session's pty process.
  // Lost, that wiring went back to folder and time without a word.
  it('gives its codex rollout watcher the session’s pty pid and this platform’s owner reader', async () => {
    const before = captured.watcherDeps.length
    const h = await rig()
    const deps = captured.watcherDeps[before] as CodexRolloutDeps
    h.openSession('s1')
    expect(deps.rolloutOwner?.pidOf('s1')).toBe(1)
    expect(deps.rolloutOwner?.pidOf('s-none')).toBeNull()
    expect(deps.rolloutOwner?.read).toBe(rolloutOwnerReader(process.platform))
    await h.wiring.dispose()
  })

  // Review Focus 1, the Host half.
  it('holds exactly one socket while no attached app keeps Slack, none while one does', async () => {
    const h = await rig()
    h.wiring.start()
    await vi.waitFor(() => expect(h.slack.live.size).toBe(1))
    h.state.keep = true
    h.wiring.onAppsChanged()
    await vi.waitFor(() => expect(h.slack.live.size).toBe(0))
    expect(h.wiring.active()).toBe(false)
    h.state.keep = false
    h.wiring.onAppsChanged()
    await vi.waitFor(() => expect(h.slack.live.size).toBe(1))
    expect(h.slack.clients).toHaveLength(2)
    await h.wiring.dispose()
    expect(h.slack.live.size).toBe(0)
  })

  // The critical invariant under a race: an app that keeps Slack attaching while the Host's socket is
  // still opening, then leaving and coming back, faster than a socket opens or closes. Each close is
  // done before the next open starts, so there is never a second socket, and the last word wins.
  it('never has two sockets open at once, however fast apps come and go, and ends where the last change says', async () => {
    const h = await rig({ delay: 5 })
    h.wiring.start()
    for (const keep of [true, false, true, false, true]) {
      h.state.keep = keep
      h.wiring.onAppsChanged()
      await new Promise((r) => setTimeout(r, 1))
    }
    await vi.waitFor(() => expect(h.slack.live.size).toBe(0))
    await h.wiring.reload()
    expect(h.slack.peak()).toBe(1)
    // Opens and closes strictly alternate: open 1, close 1, open 2, close 2, ...
    const kinds = h.slack.trail.map((t) => t.split(' ')[0])
    kinds.forEach((k, i) => expect(k).toBe(i % 2 === 0 ? 'open' : 'close'))
    h.state.keep = false
    h.wiring.onAppsChanged()
    await vi.waitFor(() => expect(h.slack.live.size).toBe(1))
    await h.wiring.dispose()
    expect(h.slack.live.size).toBe(0)
    expect(h.slack.peak()).toBe(1)
  })

  it('an app that keeps Slack attaching closes the socket and stops the posts before anything else is posted', async () => {
    const h = await rig()
    h.wiring.start()
    await h.active()
    h.openSession('s1')
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(1))
    h.state.keep = true
    h.wiring.onAppsChanged()
    await vi.waitFor(() => expect(h.slack.live.size).toBe(0))
    h.openSession('s2')
    await h.wiring.reload()
    await new Promise((r) => setTimeout(r, 10))
    expect(h.slack.posts).toHaveLength(1)
    expect(h.logs.join('\n')).toMatch(/this Host leaves Slack alone/)
  })

  it('posts nothing while an attached app keeps Slack, and nothing at all without an SDK', async () => {
    for (const o of [{ keep: true }, { sdk: false }]) {
      const h = await rig(o)
      h.wiring.start()
      h.openSession('s1')
      await new Promise((r) => setTimeout(r, 10))
      expect(h.slack.posts).toEqual([])
      expect(h.slack.live.size).toBe(0)
      expect(h.wiring.active()).toBe(false)
    }
  })

  it('registers a Slack session when its pty opens, posts its root and notes the thread', async () => {
    const h = await rig()
    h.wiring.start()
    await h.active()
    h.openSession('s1', { title: 'Build' })
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(1))
    expect(h.slack.posts[0]).toMatchObject({ channel: 'C1' })
    expect(h.slack.posts[0].text).toContain('Build')
    // The account label comes from the rolling's own accounts snapshot (Task 6).
    expect(h.slack.posts[0].text).toContain('home')
    await vi.waitFor(() => expect(h.registry.metaOf('p-s1')?.restore).toMatchObject({ slackThreadTs: 't1', slackChannel: 'C1' }))
  })

  // Task 7: the inbox's reply writer is the Host's routes, not Task 5's `() => false`. Mutation: put the
  // stub back, and every reply in a terminal session's thread is answered "this session has ended".
  it("types a reply in a terminal session's thread into its pty, and says an unknown thread has ended", async () => {
    const h = await rig()
    h.wiring.start()
    await h.active()
    h.openSession('s1')
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(1))
    const socket = h.slack.clients[0]
    socket.emit('message', { ack: async () => {}, event: { ts: '9.1', thread_ts: 't1', channel: 'C1', user: 'U1', text: 'hi' } })
    await vi.waitFor(() => expect(h.ptys.get('p-s1')?.sent).toContain('hi'))
    socket.emit('message', { ack: async () => {}, event: { ts: '9.2', thread_ts: 'nope', channel: 'C1', user: 'U1', text: 'hi' } })
    await vi.waitFor(() => expect(h.slack.posts.some((m) => m.thread_ts === 'nope')).toBe(true))
    expect(h.ptys.get('p-s1')?.sent.filter((d) => d === 'hi')).toHaveLength(1)
    await h.wiring.dispose()
  })

  // Mobile M3b design §4.1: a Codex menu loses the reply, and its Enter picks the menu's first choice
  it('types no reply into a session that asks a person something, and says so in its thread', async () => {
    const h = await rig({ asks: async (id) => id === 's1' })
    h.wiring.start()
    await h.active()
    h.openSession('s1')
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(1))
    h.slack.clients[0].emit('message', { ack: async () => {}, event: { ts: '9.1', thread_ts: 't1', channel: 'C1', user: 'U1', text: 'hi' } })
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(2))
    expect(h.slack.posts[1]).toMatchObject({ thread_ts: 't1', text: t('en', 'slack.inbox.asks') })
    expect(h.ptys.get('p-s1')?.sent).toEqual([])
    await h.wiring.dispose()
  })

  // Review Focus 4, the Host half: the app owned Slack and noted its root; the app leaves, and the Host
  // carries the same thread on with no second root.
  it('takes over the thread the app noted while it kept Slack: no second root', async () => {
    const h = await rig({ keep: true })
    h.wiring.start()
    h.openSession('s1')
    h.registry.note('p-s1', { slackThreadTs: 'app.1', slackChannel: 'C1' })
    await new Promise((r) => setTimeout(r, 5))
    h.state.keep = false
    h.wiring.onAppsChanged()
    await h.active()
    h.ptys.get('p-s1')!.emit('Claude usage limit ' + 'reached ∙ resets 3am')
    await vi.waitFor(() => expect(h.slack.posts.length).toBeGreaterThan(0))
    expect(h.slack.posts.every((p) => p.thread_ts === 'app.1')).toBe(true)
    expect(h.registry.metaOf('p-s1')?.restore).toMatchObject({ slackThreadTs: 'app.1', slackChannel: 'C1' })
  })

  // Slack in the Host Task 6 (the Task 5 carry): a record from an earlier activation must not keep its old
  // root when the app, owning Slack in between, noted a new one for the session in the same channel.
  it('prefers the thread the app noted meanwhile over the record from an earlier activation', async () => {
    const h = await rig()
    h.wiring.start()
    await h.active()
    h.openSession('s1')
    await vi.waitFor(() => expect(h.registry.metaOf('p-s1')?.restore).toMatchObject({ slackThreadTs: 't1' }))
    h.state.keep = true
    h.wiring.onAppsChanged()
    await vi.waitFor(() => expect(h.wiring.active()).toBe(false))
    h.registry.note('p-s1', { slackThreadTs: 'app.2', slackChannel: 'C1' })
    h.state.keep = false
    h.wiring.onAppsChanged()
    await h.active()
    const before = h.slack.posts.length
    h.ptys.get('p-s1')!.emit('Claude usage limit ' + 'reached ∙ resets 3am')
    await vi.waitFor(() => expect(h.slack.posts.length).toBeGreaterThan(before))
    expect(h.slack.posts.slice(before).every((p) => p.thread_ts === 'app.2')).toBe(true)
    expect(h.wiring.notifier.resolveSessionByThread('app.2')).toBe('s1')
    expect(h.wiring.notifier.resolveSessionByThread('t1')).toBeNull()
  })

  it('hands forwarded events, the Host roll events and hook events to the notifier, and drops a forward of its own chain', async () => {
    const h = await rig({ hostChains: ['s2'] })
    h.wiring.start()
    await h.active()
    h.openSession('s1')
    h.openSession('s2')
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(2))
    h.wiring.forwarded({ kind: 'roll-state', event: { sessionId: 's1', state: 'stalled' } })
    h.wiring.forwarded({ kind: 'roll-state', event: { sessionId: 's2', state: 'stalled' } })
    h.wiring.onRollEvent({ t: 'roll-state', event: { sessionId: 's2', state: 'nudged' } })
    h.wiring.onHookEvent('s1', { hook_event_name: 'StopFailure', error: 'overloaded' })
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(5))
    await new Promise((r) => setTimeout(r, 10))
    const inThread = (ts: string | undefined) => h.slack.posts.slice(2).filter((p) => p.thread_ts === ts)
    expect(inThread('t1')).toHaveLength(2)
    expect(inThread('t2').map((p) => p.text).join(' ')).toContain('Limit reset')
    expect(inThread('t2').map((p) => p.text).join(' ')).not.toContain('stuck')
    expect(h.logs.some((m) => m.includes('roll state of s2 dropped'))).toBe(true)
  })

  // Task 8 carry 2: an app-held roll. The app forwards the `rolled` in the same turn as the respawn's
  // pty-spawn, behind it on the socket, but the Host may open the new pty before or after it handles the
  // forward. Either way the new session goes on in the old root, and no second one is posted.
  it("an app roll's forwarded rolled and the new pty's note land in either order with no second root", async () => {
    for (const order of ['pty first', 'rolled first'] as const) {
      const h = await rig()
      h.wiring.start()
      await h.active()
      h.openSession('s1')
      await vi.waitFor(() => expect(h.registry.metaOf('p-s1')?.restore).toMatchObject({ slackThreadTs: 't1' }))
      const rolled = { kind: 'rolled' as const, oldSessionId: 's1', info: { id: 's2', accountId: 'a1', cwd: 'D:/p', title: 's1', slackNotify: true } as never }
      if (order === 'pty first') {
        h.openSession('s2', { rolledFrom: 's1', title: 's1' })
        h.wiring.forwarded(rolled)
      } else {
        h.wiring.forwarded(rolled)
        h.openSession('s2', { rolledFrom: 's1', title: 's1' })
      }
      await vi.waitFor(() => expect(h.registry.metaOf('p-s2')?.restore).toMatchObject({ slackThreadTs: 't1', slackChannel: 'C1' }))
      h.ptys.get('p-s2')!.emit('Claude usage limit ' + 'reached ∙ resets 3am')
      await vi.waitFor(() => expect(h.slack.posts.length).toBeGreaterThan(1))
      await new Promise((r) => setTimeout(r, 10))
      expect(h.slack.posts.filter((p) => p.thread_ts === undefined), order).toHaveLength(1)
      expect(h.slack.posts.slice(1).every((p) => p.thread_ts === 't1'), order).toBe(true)
      expect(h.wiring.notifier.resolveSessionByThread('t1'), order).toBe('s2')
      await h.wiring.dispose()
    }
  })

  it('reads slack.json from the profile and never writes it, a reload included (S4)', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-host-slack-'))
    try {
      const file = path.join(dir, 'slack.json')
      writeFileSync(file, JSON.stringify(CFG, null, 2))
      const bytes = readFileSync(file, 'utf8')
      const mtime = statSync(file).mtimeMs
      const h = await rig({ profileDir: dir, readConfig: null })
      h.wiring.start()
      await h.active()
      await h.wiring.reload()
      expect(readFileSync(file, 'utf8')).toBe(bytes)
      expect(statSync(file).mtimeMs).toBe(mtime)
      await h.wiring.dispose()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    for (const f of ['slackWiring.ts', 'slackSessions.ts'])
      expect(readFileSync(path.join(__dirname, f), 'utf8'), f).not.toMatch(/SlackConfigStore|writeFile|\.patch\(|\.save\(/)
  })

  it('a reload with another channel drops the noted threads from the notes', async () => {
    let cfg = { ...CFG }
    const h = await rig({ readConfig: async () => ({ ...cfg }) })
    h.wiring.start()
    await h.active()
    h.openSession('s1')
    await vi.waitFor(() => expect(h.registry.metaOf('p-s1')?.restore.slackThreadTs).toBe('t1'))
    cfg = { ...CFG, channelId: 'C2' }
    await h.wiring.reload()
    expect(h.registry.metaOf('p-s1')?.restore).toMatchObject({ slackThreadTs: null, slackChannel: null })
  })

  it('no unhandled rejection from a failing config read, statusline read or log (R3)', async () => {
    const seen: unknown[] = []
    const on = (e: unknown): void => { seen.push(e) }
    process.on('unhandledRejection', on)
    try {
      const h = await rig({ readConfig: async () => { throw new Error('EBUSY') }, statusLinePayload: async () => { throw new Error('boom') } })
      h.wiring.start()
      await h.wiring.reload()
      h.openSession('s1')
      h.ptys.get('p-s1')!.emit('Claude usage limit ' + 'reached ∙ resets 3am')
      await new Promise((r) => setTimeout(r, 20))
      expect(seen).toEqual([])
      expect(h.logs.join('\n')).toMatch(/slack\.json could not be read/)
      // The same with the config read fine and the statusline read failing, on a session that is registered.
      const g = await rig({ statusLinePayload: async () => { throw new Error('boom') } })
      g.wiring.start()
      await g.active()
      g.openSession('s1')
      g.ptys.get('p-s1')!.emit('Claude usage limit ' + 'reached ∙ resets 3am')
      await new Promise((r) => setTimeout(r, 20))
      expect(seen).toEqual([])
      await g.wiring.dispose()
    } finally {
      process.off('unhandledRejection', on)
    }
  })

  // Final review I1: a fresh Host that took Slack at start opened a second socket beside an app that holds
  // Slack, until that app's keeping hello arrived; a reply Slack routed to the new Host was answered
  // "this session has ended".
  it('a fresh Host waits for the first hello: an app that already holds Slack greets within the grace, and no socket ever opens', async () => {
    const h = await rig({ manualGrace: true })
    h.wiring.start()
    await new Promise((r) => setTimeout(r, 5))
    expect(h.slack.clients).toHaveLength(0)
    expect(h.grace.ms).toBe(HOST_SLACK_START_GRACE_MS)
    expect(HOST_SLACK_START_GRACE_MS).toBe(10_000)
    h.state.keep = true
    h.wiring.onAppsChanged()
    await new Promise((r) => setTimeout(r, 5))
    h.grace.fire()
    await new Promise((r) => setTimeout(r, 5))
    expect(h.slack.clients).toHaveLength(0)
    expect(h.wiring.active()).toBe(false)
    expect(h.grace.cancelled).toBe(true)
  })

  it('a headless Host takes Slack when the start grace ends with no app, and a yielding hello inside it takes Slack at once', async () => {
    const h = await rig({ manualGrace: true })
    h.wiring.start()
    await new Promise((r) => setTimeout(r, 5))
    expect(h.slack.clients).toHaveLength(0)
    h.grace.fire()
    await h.active()
    expect(h.slack.live.size).toBe(1)
    const g = await rig({ manualGrace: true })
    g.wiring.start()
    g.state.app = true
    g.wiring.onAppsChanged()
    await g.active()
    expect(g.slack.live.size).toBe(1)
    expect(g.grace.cancelled).toBe(true)
    await h.wiring.dispose()
    await g.wiring.dispose()
  })

  // Final review M1: every hello or close re-applied the config while the Host stayed active, which built
  // a new transport and dropped a root still in flight, so the next notice opened a second root.
  it('a hello, a close or a reload that changes nothing leaves the active config alone', async () => {
    let cfg = { ...CFG }
    const h = await rig({ readConfig: async () => ({ ...cfg }) })
    h.wiring.start()
    await h.active()
    const built = h.slack.posters()
    h.state.app = true
    h.wiring.onAppsChanged()
    h.state.app = false
    h.wiring.onAppsChanged()
    await h.wiring.reload()
    expect(h.slack.posters()).toBe(built)
    cfg = { ...CFG, channelId: 'C2' }
    await h.wiring.reload()
    expect(h.slack.posters()).toBe(built + 1)
    await h.wiring.dispose()
  })

  it('posts a run report while it holds Slack', async () => {
    const h = await rig()
    h.wiring.start()
    await h.active()
    expect(await h.wiring.postRunReport('the report')).toBe('posted')
    expect(h.slack.posts).toEqual([{ channel: 'C1', text: 'the report' }])
    await h.wiring.dispose()
  })

  it('does not post while an app keeps Slack', async () => {
    const h = await rig({ keep: true })
    h.wiring.start()
    expect(await h.wiring.postRunReport('the report')).toBe('not-held')
    expect(h.slack.posts).toEqual([])
    expect(h.logs.some((l) => /run report/.test(l))).toBe(true)
    await h.wiring.dispose()
  })

  it('the switch off posts nothing', async () => {
    const h = await rig({ readConfig: async () => ({ ...CFG, runReports: false }) })
    h.wiring.start()
    await h.active()
    expect(await h.wiring.postRunReport('the report')).toBe('off')
    expect(h.slack.posts).toEqual([])
    await h.wiring.dispose()
  })

  it('answers not-set-up with no transport, and failed when the post throws, with no token in the log', async () => {
    const none = await rig({ readConfig: async () => ({ ...CFG, botToken: null, channelId: null }) })
    none.wiring.start()
    await none.active()
    expect(await none.wiring.postRunReport('r')).toBe('not-set-up')
    await none.wiring.dispose()
    const h = await rig()
    h.wiring.start()
    await h.active()
    h.wiring.notifier.setTransport({ supportsThreads: true, post: async () => { throw new Error('xoxb-fake leaked') } }, 'C1')
    expect(await h.wiring.postRunReport('r')).toBe('failed')
    expect(h.logs.join(' ')).not.toContain('xoxb-fake')
    await h.wiring.dispose()
  })

  it('toggling run reports keeps the transport', async () => {
    let cfg = { ...CFG }
    const h = await rig({ readConfig: async () => ({ ...cfg }) })
    h.wiring.start()
    await h.active()
    const built = h.slack.posters()
    cfg = { ...CFG, runReports: false }
    await h.wiring.reload()
    expect(h.slack.posters()).toBe(built)
    expect(await h.wiring.postRunReport('r')).toBe('off')
    cfg = { ...CFG, runReports: true }
    await h.wiring.reload()
    expect(h.slack.posters()).toBe(built)
    expect(await h.wiring.postRunReport('r')).toBe('posted')
    await h.wiring.dispose()
  })

  it('a forward that arrives while the Host is taking Slack is told once it has, not dropped', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((r) => { release = r })
    const h = await rig({ keep: true, readConfig: async () => { await gate; return { ...CFG } } })
    h.wiring.start()
    h.openSession('s1')
    h.state.keep = false
    h.wiring.onAppsChanged()
    h.wiring.forwarded({ kind: 'roll-state', event: { sessionId: 's1', state: 'stalled' } })
    release()
    await h.active()
    await vi.waitFor(() => expect(h.slack.posts.filter((p) => p.thread_ts === 't1')).toHaveLength(1))
    await h.wiring.dispose()
  })

  it('hostSlackLog appends [host] lines to <profile>/slack.log and never throws', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-host-slack-'))
    try {
      hostSlackLog(dir)('hello')
      // Buffered by the shared writer (stage 3, task 3); on disk once flushed.
      flushAllLogsSync()
      expect(readFileSync(path.join(dir, 'slack.log'), 'utf8')).toMatch(/^\S+ \[host\] hello\n$/)
      expect(() => hostSlackLog(path.join(dir, 'missing', 'deeper'))('x')).not.toThrow()
      const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
      expect(() => flushAllLogsSync()).not.toThrow()
      err.mockRestore()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// Release step 5 (Task 5): the Host's Slack follows the Antigravity and OpenCode sessions whose record says `slack: true`,
// an agent terminal (`agt_`) and an agent chat (`acp_`) alike: one thread each, with needs-you, turn done and ended, and a
// thread reply typed only through agentInput.
describe('composeHostSlack follows agent sessions (release step 5)', () => {
  const reply = (h: Awaited<ReturnType<typeof rig>>, thread: string, text: string, ts: string) =>
    h.slack.clients[0].emit('message', { ack: async () => {}, event: { ts, thread_ts: thread, channel: 'C1', user: 'U1', text } })
  const inThread = (h: Awaited<ReturnType<typeof rig>>, ts: string) => h.slack.posts.filter((p) => p.thread_ts === ts).map((p) => p.text)

  it('an agent session with slack posts a root and follows its thread; one without posts nothing', async () => {
    const terms = fakeAgentTerminals()
    const acp = fakeAcp()
    const h = await rig({ agentTerminals: terms, acp })
    h.wiring.start()
    await h.active()
    // Made after the Host took Slack: the first word from each follows it
    terms.rows.push(agentRow('agt_1'), agentRow('agt_2', { slack: false }))
    terms.tell('agt_1', { state: 'working' })
    terms.tell('agt_2', { state: 'working' })
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(1))
    expect(h.slack.posts[0]).toEqual({ channel: 'C1', text: '🖥 OpenCode\nD:/a' })
    await vi.waitFor(() => expect(terms.threads).toEqual([['agt_1', { ts: 't1', channel: 'C1' }]]))
    acp.records.push(acpRecord('acp_1', { title: 'Fix login' }))
    acp.tell('acp_1', { type: 'status', status: 'idle' })
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(2))
    expect(h.slack.posts[1]).toEqual({ channel: 'C1', text: '🖥 Fix login\nD:/c' })
    await vi.waitFor(() => expect(acp.threads).toEqual([['acp_1', { ts: 't2', channel: 'C1' }]]))
    terms.tell('agt_1', { state: 'waiting', notify: true })
    acp.tell('acp_1', { type: 'status', status: 'waiting', prompt: 'permission' })
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(4), { timeout: 4000 })
    // The prefix is the title, or the agent's name, and no account
    expect(inThread(h, 't1')).toEqual(['[OpenCode] ✅ Response complete'])
    expect(inThread(h, 't2')).toEqual(['[Fix login] 🙋 Input needed'])
    expect(h.wiring.notifier.isAgent('agt_2')).toBe(false)
    await h.wiring.dispose()
  })

  it('needs-you: a terminal permission prompt and a chat permission card post one line each', async () => {
    const terms = fakeAgentTerminals([agentRow('agt_1')])
    const acp = fakeAcp([acpRecord('acp_1')], ['acp_1'])
    const h = await rig({ agentTerminals: terms, acp })
    h.wiring.start()
    await h.active()
    terms.tell('agt_1', { state: 'waiting', prompt: 'permission', notify: true })
    acp.tell('acp_1', { type: 'status', status: 'waiting', prompt: 'permission' })
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(4))
    const roots = h.slack.posts.filter((p) => p.thread_ts === undefined)
    expect(roots.map((p) => p.text)).toEqual(['🖥 OpenCode\nD:/a', '🖥 Antigravity\nD:/c'])
    expect(h.slack.posts.filter((p) => p.thread_ts !== undefined).map((p) => p.text).sort()).toEqual(['[Antigravity] 🙋 Input needed', '[OpenCode] 🙋 Input needed'])
    await h.wiring.dispose()
  })

  it("turn done: a terminal turn end quotes its last answer from its agent's history, a chat turn end from chatTurns", async () => {
    const terms = fakeAgentTerminals([agentRow('agt_1', { slackThread: { ts: 'a.1', channel: 'C1' } })], 'Built it.')
    const acp = fakeAcp([acpRecord('acp_1', { slackThread: { ts: 'c.1', channel: 'C1' } })], ['acp_1'], [{ role: 'assistant', text: 'All green.\n3 files changed', tools: [] }])
    const h = await rig({ agentTerminals: terms, acp })
    h.wiring.start()
    await h.active()
    terms.tell('agt_1', { state: 'waiting', notify: true })
    acp.tell('acp_1', { type: 'status', status: 'working' })
    acp.tell('acp_1', { type: 'status', status: 'idle' })
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(2), { timeout: 4000 })
    expect(inThread(h, 'a.1')).toEqual(['[OpenCode] ✅ Response complete\n> Built it.'])
    expect(inThread(h, 'c.1')).toEqual(['[Antigravity] ✅ Response complete\n> All green.\n> 3 files changed'])
    expect(acp.chatTurns).toHaveBeenCalledWith('acp_1', 1)
    await h.wiring.dispose()
  })

  // Review Focus 4: with no answer to quote, two turn ends of an agent terminal are the same text.
  it('agent turn ends are not deduplicated: two turn ends a minute apart post twice', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-12T10:00:00Z'))
      const terms = fakeAgentTerminals([agentRow('agt_1', { slackThread: { ts: 'a.1', channel: 'C1' } })])
      const h = await rig({ agentTerminals: terms })
      h.wiring.start()
      await h.active()
      terms.tell('agt_1', { state: 'waiting', notify: true })
      await vi.waitFor(() => expect(h.slack.posts).toHaveLength(1), { timeout: 4000 })
      vi.setSystemTime(new Date('2026-12-12T10:01:00Z'))
      terms.tell('agt_1', { state: 'working' })
      terms.tell('agt_1', { state: 'waiting', notify: true })
      await vi.waitFor(() => expect(h.slack.posts).toHaveLength(2), { timeout: 4000 })
      expect(inThread(h, 'a.1')).toEqual(['[OpenCode] ✅ Response complete', '[OpenCode] ✅ Response complete'])
      await h.wiring.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ended: an agent terminal end and an agent chat end post one line each after the exit delay', async () => {
    const terms = fakeAgentTerminals([agentRow('agt_1', { slackThread: { ts: 'a.1', channel: 'C1' } })])
    const acp = fakeAcp([acpRecord('acp_1', { slackThread: { ts: 'c.1', channel: 'C1' } })], ['acp_1'])
    const h = await rig({ agentTerminals: terms, acp })
    h.wiring.start()
    await h.active()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      terms.tell('agt_1', { alive: false, state: 'unknown' })
      acp.tell('acp_1', { type: 'ended' })
      acp.tell('acp_1', { type: 'ended' })
      await vi.advanceTimersByTimeAsync(2_999)
      expect(h.slack.posts).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
    } finally {
      vi.useRealTimers()
    }
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(2))
    expect(inThread(h, 'a.1')).toEqual(['[OpenCode] ⏹ Session ended'])
    expect(inThread(h, 'c.1')).toEqual(['[Antigravity] ⏹ Session ended'])
    expect(h.wiring.notifier.resolveSessionByThread('a.1')).toBeNull()
    await h.wiring.dispose()
  })

  // The Task 4 carry: after a checkpoint restart the old, closed record keeps `slack` and the same thread as the new one.
  it('after a Host restart the thread is reused, and only the live session of a restart is followed: posts land once', async () => {
    const T = { ts: 'c.1', channel: 'C1' }
    const terms = fakeAgentTerminals([agentRow('agt_1', { slackThread: { ts: 'a.1', channel: 'C1' } }), agentRow('agt_0', { alive: false, slackThread: { ts: 'a.0', channel: 'C1' } })])
    const acp = fakeAcp([acpRecord('acp_old', { lifecycle: 'closed', slackThread: T }), acpRecord('acp_new', { restartOf: 'acp_old', slackThread: T })], ['acp_new'], [{ role: 'assistant', text: 'ok', tools: [] }])
    const h = await rig({ agentTerminals: terms, acp })
    h.wiring.start()
    await h.active()
    await new Promise((r) => setTimeout(r, 10))
    expect(h.slack.posts).toEqual([])
    expect(h.wiring.notifier.resolveSessionByThread('c.1')).toBe('acp_new')
    expect(h.wiring.notifier.isAgent('acp_old')).toBe(false)
    expect(h.wiring.notifier.isAgent('agt_0')).toBe(false)
    acp.tell('acp_old', { type: 'ended' })
    terms.tell('agt_1', { state: 'waiting', notify: true })
    acp.tell('acp_new', { type: 'status', status: 'working' })
    acp.tell('acp_new', { type: 'status', status: 'idle' })
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(2), { timeout: 4000 })
    await new Promise((r) => setTimeout(r, 10))
    expect(inThread(h, 'a.1')).toEqual(['[OpenCode] ✅ Response complete'])
    expect(inThread(h, 'c.1')).toEqual(['[Antigravity] ✅ Response complete\n> ok'])
    expect(h.slack.posts).toHaveLength(2)
    expect(terms.threads).toEqual([])
    expect(acp.threads).toEqual([])
    await h.wiring.dispose()
  })

  it('a reply is typed through agentInput: once, as a Slack reply, nothing written to the pty, the thread kept in the record', async () => {
    const deliver = vi.fn(async (): Promise<AgentInputResult> => ({ ok: true }))
    const terms = fakeAgentTerminals()
    const h = await rig({ agentTerminals: terms, agentInput: { deliver } })
    h.wiring.start()
    await h.active()
    h.openAgentPty('agt_1')
    terms.rows.push(agentRow('agt_1'))
    terms.tell('agt_1', { state: 'waiting' })
    await vi.waitFor(() => expect(terms.threads).toEqual([['agt_1', { ts: 't1', channel: 'C1' }]]))
    reply(h, 't1', 'run the tests', '9.1')
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 300))
    expect(deliver).toHaveBeenCalledWith('agt_1', 'run the tests', 'slack')
    expect(h.ptys.get('p-agt_1')?.sent).toEqual([])
    expect(h.slack.posts).toHaveLength(1)
    // The thread is the record's, not the agent pty's note
    expect(h.registry.metaOf('p-agt_1')?.restore).not.toHaveProperty('slackThreadTs')
    await h.wiring.dispose()
  })

  // While an app keeps Slack the Host posts nothing; a session it follows meanwhile opens its root with its first post once
  // the Host holds Slack, not all at once at the handover (the notifier's lazy reopen).
  it('a session followed while an app keeps Slack posts nothing then, and opens its root with its first post after', async () => {
    const terms = fakeAgentTerminals()
    const h = await rig({ keep: true, agentTerminals: terms })
    h.wiring.start()
    terms.rows.push(agentRow('agt_1'))
    terms.tell('agt_1', { state: 'waiting', prompt: 'permission', notify: true })
    await new Promise((r) => setTimeout(r, 10))
    expect(h.slack.posts).toEqual([])
    h.state.keep = false
    h.wiring.onAppsChanged()
    await h.active()
    await new Promise((r) => setTimeout(r, 10))
    expect(h.slack.posts).toEqual([])
    terms.tell('agt_1', { state: 'waiting', prompt: null, notify: true })
    await vi.waitFor(() => expect(h.slack.posts).toHaveLength(2), { timeout: 4000 })
    expect(h.slack.posts).toEqual([
      { channel: 'C1', text: '🖥 OpenCode\nD:/a' },
      { channel: 'C1', text: '[OpenCode] ✅ Response complete', thread_ts: 't1' }
    ])
    await vi.waitFor(() => expect(terms.threads).toEqual([['agt_1', { ts: 't1', channel: 'C1' }]]))
    await h.wiring.dispose()
  })

  // Review Focus 3.
  it('a reply at a prompt is not typed: the thread is told, and 1, y, allow or an empty line never answer a card', async () => {
    const deliver = vi.fn(async (): Promise<AgentInputResult> => ({ ok: false, code: 'BUSY', reason: 'prompt' }))
    const terms = fakeAgentTerminals([agentRow('agt_1', { slackThread: { ts: 'a.1', channel: 'C1' } })])
    const acp = fakeAcp([acpRecord('acp_1', { slackThread: { ts: 'c.1', channel: 'C1' } })], ['acp_1'])
    const h = await rig({ agentTerminals: terms, acp, agentInput: { deliver } })
    h.openAgentPty('agt_1')
    h.wiring.start()
    await h.active()
    // The chat's card is open
    acp.tell('acp_1', { type: 'status', status: 'waiting', prompt: 'permission' })
    reply(h, 'a.1', 'go on', '9.0')
    for (const [i, text] of ['1', 'y', 'allow', ''].entries()) reply(h, 'c.1', text, `9.${i + 1}`)
    const NOT_TYPED = 'Not typed: the session is working or waiting for a confirmation. Answer confirmations in the app.'
    await vi.waitFor(() => expect(inThread(h, 'c.1').filter((t) => t === NOT_TYPED)).toHaveLength(3))
    await vi.waitFor(() => expect(inThread(h, 'a.1')).toEqual([NOT_TYPED]))
    expect(deliver.mock.calls).toEqual([['agt_1', 'go on', 'slack'], ['acp_1', '1', 'slack'], ['acp_1', 'y', 'slack'], ['acp_1', 'allow', 'slack']])
    expect(h.ptys.get('p-agt_1')?.sent).toEqual([])
    // No card answer and no chat turn through the app (slackChatAnswer, chatSend)
    expect(h.act).not.toHaveBeenCalled()
    await h.wiring.dispose()
  })

  it('a reply to an ended agent session gets the session-ended note; one typed but not sent says so', async () => {
    const answers: AgentInputResult[] = [{ ok: false, code: 'ENDED' }, { ok: false, code: 'NOT_FOUND' }, { ok: false, code: 'BUSY', reason: 'prompt', typed: true }]
    const deliver = vi.fn(async (): Promise<AgentInputResult> => answers.shift()!)
    const terms = fakeAgentTerminals([agentRow('agt_1', { slackThread: { ts: 'a.1', channel: 'C1' } })])
    const h = await rig({ agentTerminals: terms, agentInput: { deliver } })
    h.wiring.start()
    await h.active()
    reply(h, 'a.1', 'one', '9.1')
    await vi.waitFor(() => expect(inThread(h, 'a.1')).toHaveLength(1))
    reply(h, 'a.1', 'two', '9.2')
    await vi.waitFor(() => expect(inThread(h, 'a.1')).toHaveLength(2))
    reply(h, 'a.1', 'three', '9.3')
    await vi.waitFor(() => expect(inThread(h, 'a.1')).toHaveLength(3))
    expect(inThread(h, 'a.1')).toEqual([
      '⚠️ This session has ended, so the input could not be delivered',
      '⚠️ This session has ended, so the input could not be delivered',
      'Typed but not sent: a confirmation opened or the session became busy. Check it in the app.'
    ])
    await h.wiring.dispose()
  })
})
