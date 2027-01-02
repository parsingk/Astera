// Plugin Phase 3 (events and notifications design N2, N3): the session events the Host records. Hook events, the
// Host's own chats and chains, and what an app forwards become `session.*` drafts, by the rules the desktop
// notifications follow. The registries and chats are small fakes: only their callbacks are read.
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostSessionEvents, SESSION_EVENTS_TRACKED_MAX } from './sessionEvents'
import { createAgentTerminals } from './agentTerminals'
import { removeFixture } from '../core/testFixtures'
import type { EventDraft } from '../core/orchestration/publicEvents'
import type { AgentTerminalSignal, HostSession } from '../core/orchestration/command'
import type { ChatEvent } from '../core/chat/types'
import type { CodexMove } from '../core/sessions/codexTurn'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import type { AcpSessionSignal } from './acpSessions'
import type { LaunchGate } from '../core/agents/launchGate'

/** The launch gate these tests start through: each registration confirmed, nothing to add to its environment. */
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }

const row = (id: string, over: Partial<HostSession> = {}): HostSession => ({
  id,
  kind: 'terminal',
  title: 'Fix the build',
  accountId: 'a1',
  cwd: 'D:\\proj',
  alive: true,
  state: 'waiting',
  provider: 'claude',
  sources: { status: 'hooks', prompt: 'hooks', usage: 'statusline', conversation: 'transcript' },
  ...over
})

function rig(
  o: {
    rows?: Record<string, HostSession>
    heldChats?: string[]
    heldChains?: string[]
    lookup?: (id: string) => Promise<HostSession | null>
    record?: (d: EventDraft[]) => void
    projectOf?: (s: { id: string; cwd: string | null }) => Promise<string | undefined>
    /** The Host's ACP session manager as a source (S5 Task 8). */
    acp?: boolean
    /** The Host's Codex terminals as a source. */
    codex?: boolean
    /** The Host's agent terminal sessions as a source (S5b Task 5): `true` for a fake feed, or the manager itself. */
    agentTerminals?: true | { subscribe(cb: (id: string, s: AgentTerminalSignal) => void): () => void }
  } = {}
) {
  const drafts: EventDraft[] = []
  const logged: string[] = []
  const exits = new Set<(id: string, code: number) => void>()
  const procExits = new Set<(id: string, code: number) => void>()
  const chatListeners = new Set<(id: string, e: ChatEvent) => void>()
  const acpListeners = new Set<(id: string, s: AcpSessionSignal) => void>()
  const agentListeners = new Set<(id: string, s: AgentTerminalSignal) => void>()
  const codexListeners = new Set<(id: string, to: CodexMove) => void>()
  const agentFeed =
    o.agentTerminals === true
      ? { subscribe: (cb: (id: string, s: AgentTerminalSignal) => void) => (agentListeners.add(cb), () => agentListeners.delete(cb)) }
      : o.agentTerminals
  const metas = new Map<string, { kind: 'session'; id: string; restore: Record<string, unknown> }>()
  const procs: Array<{ id: string; alive: boolean; meta?: { kind: 'chat'; id: string; restore: Record<string, unknown> } }> = []
  /** A session's live pty, as `sessionPty` answers it: a respawn that keeps the id opens its new pty first. */
  const livePty = new Map<string, string>()
  const events = createHostSessionEvents({
    record: o.record ?? ((d) => drafts.push(...d)),
    sessionById: o.lookup ?? (async (id) => o.rows?.[id] ?? null),
    projectOf: o.projectOf ?? (async () => undefined),
    registry: {
      onExit: (cb) => (exits.add(cb), () => exits.delete(cb)),
      metaOf: (id) => metas.get(id) ?? null,
      sessionPty: (id) => livePty.get(id) ?? null
    },
    procs: { onExit: (cb) => (procExits.add(cb), () => procExits.delete(cb)), list: () => procs as never },
    chats: { subscribe: (fn) => (chatListeners.add(fn), () => chatListeners.delete(fn)), has: (id) => (o.heldChats ?? []).includes(id) },
    rolling: { has: (id) => (o.heldChains ?? []).includes(id) },
    ...(o.acp ? { acp: { subscribe: (cb: (id: string, s: AcpSessionSignal) => void) => (acpListeners.add(cb), () => acpListeners.delete(cb)) } } : {}),
    ...(agentFeed ? { agentTerminals: agentFeed } : {}),
    ...(o.codex ? { codex: { subscribe: (cb: (id: string, to: CodexMove) => void) => (codexListeners.add(cb), () => codexListeners.delete(cb)) } } : {}),
    log: (m) => logged.push(m)
  })
  return {
    events,
    drafts,
    logged,
    listening: () => exits.size + procExits.size + chatListeners.size + acpListeners.size + agentListeners.size + codexListeners.size,
    chat: (id: string, e: ChatEvent) => chatListeners.forEach((l) => l(id, e)),
    acp: (id: string, s: AcpSessionSignal) => acpListeners.forEach((l) => l(id, s)),
    codex: (id: string, to: CodexMove) => codexListeners.forEach((l) => l(id, to)),
    agent: (id: string, s: AgentTerminalSignal) => agentListeners.forEach((l) => l(id, s)),
    ptyExit: (ptyId: string, sessionId: string, respawnedAs?: string) => {
      metas.set(ptyId, { kind: 'session', id: sessionId, restore: {} })
      if (respawnedAs) livePty.set(sessionId, respawnedAs)
      exits.forEach((cb) => cb(ptyId, 0))
    },
    procExit: (procId: string, sessionId: string, liveSibling?: string) => {
      if (liveSibling) procs.push({ id: liveSibling, alive: true, meta: { kind: 'chat', id: sessionId, restore: {} } })
      procs.push({ id: procId, alive: false, meta: { kind: 'chat', id: sessionId, restore: {} } })
      procExits.forEach((cb) => cb(procId, 0))
    }
  }
}

const AGY: ExternalReviewer = { id: 'ext_0000a9a9', name: 'Google Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
const roots: string[] = []
afterEach(async () => {
  for (const r of roots.splice(0)) await removeFixture(r)
})

/** An agy terminal session held by the Host's real manager, over a fake pty registry: `osc` is a record in its output.
 *  No agent runs: the version check and the command lookup are stubbed. */
async function agyTerminal() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-agt-events-'))
  roots.push(root)
  const cwd = path.join(root, 'work')
  fs.mkdirSync(cwd)
  const dataCbs = new Set<(id: string, data: string) => void>()
  const exitCbs = new Set<(id: string, code: number) => void>()
  let ptyId = ''
  const m = createAgentTerminals({
    profileDir: path.join(root, 'profile'),
    platform: process.platform,
    ptys: {
      open: (a) => {
        ptyId = a.id
        return { ok: true, pid: 1 }
      },
      onData: (cb) => (dataCbs.add(cb), () => dataCbs.delete(cb)),
      onExit: (cb) => (exitCbs.add(cb), () => exitCbs.delete(cb)),
      personSubmittedBetween: () => false,
      personTypedAfter: () => null,
      note: () => {},
      kill: () => {}
    },
    agents: async () => [AGY],
    bypass: async () => true,
    policyMode: async () => 'compatibility',
    env: () => ({}),
    nodePath: () => 'node',
    orchEnv: () => undefined,
    checkVersion: async () => null,
    resolveCommand: async (r) => ({ ok: true, file: r.command, args: r.args }),
    statusPollMs: 60_000,
    launch: OPEN_GATE,
    log: () => {}
  })
  const row = await m.create({ agentId: AGY.id, cwd, title: 'agy work' }, { callerBoxed: false })
  return {
    m,
    row,
    cwd,
    osc: (body: string) => dataCbs.forEach((cb) => cb(ptyId, `\x1b]7501;${body}\x07`)),
    exit: () => exitCbs.forEach((cb) => cb(ptyId, 0))
  }
}

const hook = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ hook_event_name: name, ...extra })
const permissionPrompt = hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })
const session = { id: 's1', kind: 'terminal', title: 'Fix the build', provider: 'claude', cwd: 'D:\\proj' }
const approval: ChatEvent = { type: 'request', request: { id: 'r1', kind: 'approval', about: {} as never, decisions: [] } }
const asking: ChatEvent = { type: 'request', request: { id: 'r2', kind: 'question', form: {} as never } }

describe('the Host session events', () => {
  it('records input needed when a terminal session turns to a permission prompt', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onHookEvent('s1', hook('PreToolUse', { tool_use_id: 't1', tool_name: 'Bash' }))
    r.events.onHookEvent('s1', permissionPrompt)
    await r.events.settled()
    expect(r.drafts).toEqual([{ type: 'session.input_needed', sessionId: 's1', payload: { session, prompt: 'permission' } }])
  })

  // Mobile M1 design §10: a phone is told only of its projects' events
  it('names the project of the session, from its row or from what the app told, and none when there is none', async () => {
    const asked: unknown[] = []
    const r = rig({
      rows: { s1: row('s1') },
      projectOf: async (s) => {
        asked.push(s)
        return s.cwd === 'D:\\proj' ? 'prj_1' : undefined
      }
    })
    r.events.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' })
    r.events.forwarded({ kind: 'chat', session: { id: 'c1', kind: 'chat', cwd: 'D:\\proj' }, event: { type: 'status', status: 'waiting' } })
    r.events.forwarded({ kind: 'chat', session: { id: 'c2', kind: 'chat' }, event: { type: 'status', status: 'waiting' } })
    await r.events.settled()
    expect(r.drafts.map((d) => [d.sessionId, d.projectId])).toEqual([['s1', 'prj_1'], ['c1', 'prj_1'], ['c2', undefined]])
    expect(asked).toEqual([{ id: 's1', cwd: 'D:\\proj' }, { id: 'c1', cwd: 'D:\\proj' }, { id: 'c2', cwd: null }])
    expect(r.drafts[2]).not.toHaveProperty('projectId')
  })

  it('is recorded without a project when the state cannot say it', async () => {
    const r = rig({ rows: { s1: row('s1') }, projectOf: async () => { throw new Error('no state') } })
    r.events.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' })
    await r.events.settled()
    expect(r.drafts).toMatchObject([{ type: 'session.input_needed', sessionId: 's1' }])
    expect(r.drafts[0]).not.toHaveProperty('projectId')
    expect(r.logged.join()).toContain('no state')
  })

  it('says question for an AskUserQuestion that waits', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onHookEvent('s1', hook('PreToolUse', { tool_use_id: 't1', tool_name: 'AskUserQuestion', tool_input: {} }))
    r.events.onHookEvent('s1', permissionPrompt)
    await r.events.settled()
    expect(r.drafts.map((d) => (d.payload as { prompt: unknown }).prompt)).toEqual(['question'])
  })

  // Final review m2: the waiting call follows pendingPrompt's rules (src/core/sessions/pendingPrompt.ts): the latest
  // PreToolUse wins, and a turn end from before the latest prompt is the previous turn's
  it('says permission once a declined question is followed by another call', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onHookEvent('s1', hook('PreToolUse', { tool_use_id: 'q', tool_name: 'AskUserQuestion', tool_input: {} }))
    // declined: no PostToolUse for it, and the turn goes on to a Bash call that needs permission
    r.events.onHookEvent('s1', hook('PreToolUse', { tool_use_id: 'b', tool_name: 'Bash', tool_input: { command: 'ls' } }))
    r.events.onHookEvent('s1', permissionPrompt)
    await r.events.settled()
    expect(r.drafts.map((d) => (d.payload as { prompt: unknown }).prompt)).toEqual(['permission'])
  })

  it('keeps a question up when the previous turn’s StopFailure lands late', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onHookEvent('s1', hook('UserPromptSubmit', { astera_at: 2000 }))
    r.events.onHookEvent('s1', hook('PreToolUse', { tool_use_id: 'q', tool_name: 'AskUserQuestion', tool_input: {}, astera_at: 2100 }))
    r.events.onHookEvent('s1', hook('StopFailure', { astera_at: 1900 }))
    r.events.onHookEvent('s1', hook('Notification', { notification_type: 'permission_prompt', message: 'm', astera_at: 2200 }))
    await r.events.settled()
    expect(r.drafts.map((d) => (d.payload as { prompt: unknown }).prompt)).toEqual(['question'])
  })

  it('says null for a waiting it cannot name', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onHookEvent('s1', hook('PreToolUse', { tool_use_id: 't1', tool_name: 'Bash' }))
    r.events.onHookEvent('s1', hook('Notification', { notification_type: 'something_new', message: 'm' }))
    await r.events.settled()
    expect(r.drafts.map((d) => (d.payload as { prompt: unknown }).prompt)).toEqual([null])
  })

  // Review Focus 1: attention's transition rule (src/core/sessions/attention.ts), not one notice per event
  it('records input needed once per turn into waiting', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onHookEvent('s1', hook('PreToolUse', { tool_use_id: 'task', tool_name: 'Task' }))
    r.events.onHookEvent('s1', permissionPrompt)
    // subagents finishing underneath the open prompt: more notifications while the session is already waiting
    for (let i = 0; i < 4; i++) r.events.onHookEvent('s1', hook('Notification', { notification_type: 'permission_prompt', message: `again ${i}` }))
    await r.events.settled()
    expect(r.drafts).toHaveLength(1)
    // answered, then a new prompt: a second turn into waiting is a second event
    r.events.onHookEvent('s1', hook('PostToolUse', { tool_use_id: 'task' }))
    r.events.onHookEvent('s1', hook('PreToolUse', { tool_use_id: 't2', tool_name: 'Bash' }))
    r.events.onHookEvent('s1', permissionPrompt)
    await r.events.settled()
    expect(r.drafts).toHaveLength(2)
  })

  it('records a chat the Host holds turning to waiting, with what its open request asks', async () => {
    const r = rig({ rows: { c1: row('c1', { kind: 'chat', provider: 'codex', title: null }) } })
    r.chat('c1', approval)
    r.chat('c1', { type: 'status', status: 'waiting' })
    r.chat('c1', { type: 'status', status: 'working' })
    r.chat('c1', asking)
    r.chat('c1', { type: 'status', status: 'waiting' })
    r.chat('c1', { type: 'request', request: null })
    r.chat('c1', { type: 'status', status: 'idle' })
    r.chat('c1', { type: 'status', status: 'waiting' })
    await r.events.settled()
    const chat = { id: 'c1', kind: 'chat', provider: 'codex', cwd: 'D:\\proj' }
    expect(r.drafts).toEqual([
      { type: 'session.input_needed', sessionId: 'c1', payload: { session: chat, prompt: 'permission' } },
      { type: 'session.input_needed', sessionId: 'c1', payload: { session: chat, prompt: 'question' } },
      { type: 'session.turn_ended', sessionId: 'c1', payload: { session: chat } },
      { type: 'session.input_needed', sessionId: 'c1', payload: { session: chat, prompt: null } }
    ])
  })

  // S5 Task 8: an ACP session's permission card turns it to waiting, as a chat's approval does
  it('a waiting ACP session records session.input_needed once', async () => {
    const id = 'acp_0123456789ab'
    const r = rig({ acp: true, rows: { [id]: row(id, { kind: 'chat', title: 'Agent chat', accountId: null, provider: undefined }) } })
    const waiting: AcpSessionSignal = { type: 'status', status: 'waiting', prompt: 'permission' }
    r.acp(id, { type: 'status', status: 'working' })
    r.acp(id, waiting)
    // a second card while the first is open, and the same signal again: still the one turn into waiting
    r.acp(id, waiting)
    r.acp(id, { type: 'status', status: 'working' })
    r.acp(id, { type: 'status', status: 'idle' })
    await r.events.settled()
    const acpChat = { id, kind: 'chat', title: 'Agent chat', cwd: 'D:\\proj' }
    expect(r.drafts).toEqual([
      { type: 'session.input_needed', sessionId: id, payload: { session: acpChat, prompt: 'permission' } },
      { type: 'session.turn_ended', sessionId: id, payload: { session: acpChat } }
    ])
    // a later card is a second turn into waiting
    r.acp(id, { type: 'status', status: 'working' })
    r.acp(id, waiting)
    await r.events.settled()
    expect(r.drafts).toHaveLength(3)
    // an ended session is forgotten, and stops being tracked
    r.acp(id, { type: 'ended' })
    expect(r.events.tracked()).toBe(0)
    r.events.dispose()
    expect(r.listening()).toBe(0)
  })

  // S5b Task 5: an agent terminal session's manager says which move a person is told of; each is one input_needed
  it('an agent terminal records input needed for each signal that says to notify, and only those', async () => {
    const id = 'agt_0123456789ab'
    const r = rig({ agentTerminals: true, rows: { [id]: row(id, { title: 'agy work', accountId: null, provider: undefined }) } })
    r.agent(id, { state: 'working', prompt: null, alive: true, notify: false })
    r.agent(id, { state: 'waiting', prompt: null, alive: true, notify: true })
    r.agent(id, { state: 'working', prompt: null, alive: true, notify: false })
    r.agent(id, { state: 'waiting', prompt: 'permission', title: 'agy', alive: true, notify: true })
    r.agent(id, { state: 'unknown', prompt: null, alive: false, notify: false })
    await r.events.settled()
    const agentTerminal = { id, kind: 'terminal', title: 'agy work', cwd: 'D:\\proj' }
    expect(r.drafts).toEqual([
      { type: 'session.input_needed', sessionId: id, payload: { session: agentTerminal, prompt: null } },
      { type: 'session.turn_ended', sessionId: id, payload: { session: agentTerminal } },
      { type: 'session.input_needed', sessionId: id, payload: { session: agentTerminal, prompt: 'permission' } }
    ])
    // It keeps nothing for them, and stops hearing them once disposed
    expect(r.events.tracked()).toBe(0)
    r.events.dispose()
    expect(r.listening()).toBe(0)
  })

  it('an auth or setup block reads as waiting with a question and fires input_needed once', async () => {
    const t = await agyTerminal()
    const r = rig({ agentTerminals: t.m, lookup: async (id) => t.m.list().find((x) => x.id === id) ?? null })
    // agy's start, signed out: its first state is the sign-in screen, which the person who opened it is looking at
    t.osc('state=blocked:kind=auth')
    expect(t.m.turnOf(t.row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
    // then its setup asks a question: a person is needed, once
    t.osc('state=blocked:kind=question')
    t.osc('state=blocked:kind=question')
    expect(t.m.turnOf(t.row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
    await r.events.settled()
    const agentTerminal = { id: t.row.id, kind: 'terminal', title: 'agy work', cwd: t.cwd }
    expect(r.drafts).toEqual([{ type: 'session.input_needed', sessionId: t.row.id, payload: { session: agentTerminal, prompt: 'question' } }])
    // A sign-in that ends in idle is no news; a later permission is
    t.osc('state=idle')
    t.osc('state=blocked:kind=permission')
    await r.events.settled()
    expect(r.drafts.map((d) => (d.payload as { prompt: unknown }).prompt)).toEqual(['question', 'permission'])
    t.exit()
  })

  const said = (r: ReturnType<typeof rig>): unknown[] => r.drafts.map((d) => [d.type.replace('session.', ''), ...('prompt' in (d.payload as object) ? [(d.payload as { prompt: unknown }).prompt] : [])])
  it('says that the turn of a terminal session ended, and not of one that failed', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onHookEvent('s1', { hook_event_name: 'Stop' })
    r.events.onHookEvent('s1', { hook_event_name: 'StopFailure' })
    await r.events.settled()
    expect(r.drafts).toEqual([{ type: 'session.turn_ended', sessionId: 's1', payload: { session } }])
  })
  it('says that the turn of a chat ended, once, and not as it is first heard at rest', async () => {
    const r = rig({ heldChats: ['c1'] })
    const status = (s: 'idle' | 'working'): void => r.chat('c1', { type: 'status', status: s, truncated: false } as ChatEvent)
    for (const s of ['idle', 'working', 'idle', 'idle'] as const) status(s)
    await r.events.settled()
    expect(said(r)).toEqual([['turn_ended']])
  })
  it('says that the turn of an agent terminal ended, beside the waiting it records for it', async () => {
    const r = rig({ agentTerminals: true })
    const at = (over: object): void => r.agent('t1', { state: 'waiting', prompt: null, alive: true, notify: true, ...over })
    at({})
    at({ prompt: 'permission' })
    at({ notify: false })
    await r.events.settled()
    expect(said(r)).toEqual([['input_needed', null], ['turn_ended'], ['input_needed', 'permission']])
  })
  it('says once of a Codex terminal that it asks, for each time it turns to asking, and that its turn ended', async () => {
    const r = rig({ codex: true })
    const asks: CodexMove = { to: 'asks', prompt: 'permission' }
    for (const to of [{ to: 'works' }, asks, asks, { to: 'works' }, asks, { to: 'works' }, { to: 'rests' }, { to: 'rests' }] as CodexMove[]) r.codex('s1', to)
    r.codex('s1', { to: 'works' })
    r.codex('s1', { to: 'fails' })
    await r.events.settled()
    expect(said(r)).toEqual([['input_needed', 'permission'], ['input_needed', 'permission'], ['turn_ended']])
    expect(r.drafts[0].payload).toEqual({ session: { id: 's1', kind: 'terminal' }, prompt: 'permission' })
  })
  it('does not say it twice where a hook of that Codex says so too, however late', async () => {
    const r = rig({ codex: true })
    r.codex('s1', { to: 'works' })
    r.codex('s1', { to: 'asks', prompt: 'permission' })
    r.events.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
    r.codex('s1', { to: 'works' })
    r.events.onHookEvent('s1', { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
    await r.events.settled()
    expect(said(r)).toEqual([['input_needed', 'permission']])
  })

  it('records a limit wait and an account switch, and not their re-publishes or the other states', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onRollState({ sessionId: 's1', state: 'waiting', scope: 'weekly', nextRetryAt: '2026-10-15T03:00:00.000Z' })
    r.events.onRollState({ sessionId: 's1', state: 'waiting', reattach: true })
    r.events.onRollState({ sessionId: 's1', state: 'switching', accountLabel: 'work' })
    r.events.onRollState({ sessionId: 's1', state: 'switching', accountLabel: 'work', reattach: true })
    r.events.onRollState({ sessionId: 's1', state: 'switching' })
    for (const state of ['trust', 'nudged', 'stalled', 'adopted', 'none'] as const) r.events.onRollState({ sessionId: 's1', state })
    await r.events.settled()
    expect(r.drafts).toEqual([
      { type: 'session.limit_waiting', sessionId: 's1', payload: { session, scope: 'weekly', nextRetryAt: '2026-10-15T03:00:00.000Z' } },
      { type: 'session.account_switched', sessionId: 's1', payload: { session, accountLabel: 'work' } }
    ])
  })

  // A limit judged from usage alone (manual) resumes nothing, so the public event carries no retry time —
  // a plugin then says the session stopped at a limit, not that it tries again at a time (2026-10-19).
  it('records a waiting judged from usage alone without a retry time', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onRollState({ sessionId: 's1', state: 'waiting', scope: 'session', nextRetryAt: '2026-10-15T03:00:00.000Z', manual: true })
    await r.events.settled()
    expect(r.drafts).toEqual([{ type: 'session.limit_waiting', sessionId: 's1', payload: { session, scope: 'session' } }])
  })

  it('records what an app forwards for the sessions the Host does not source', async () => {
    const r = rig()
    const appChat = { id: 'c9', kind: 'chat', title: 'App chat', provider: 'claude', cwd: 'D:\\a' }
    r.events.forwarded({ kind: 'chat', session: appChat, event: { type: 'request', request: 'question' } })
    r.events.forwarded({ kind: 'chat', session: appChat, event: { type: 'status', status: 'waiting' } })
    r.events.forwarded({ kind: 'roll-state', session: { id: 's9', kind: 'terminal', title: 'App term' }, event: { sessionId: 's9', state: 'waiting' } })
    await r.events.settled()
    expect(r.drafts).toEqual([
      { type: 'session.input_needed', sessionId: 'c9', payload: { session: appChat, prompt: 'question' } },
      { type: 'session.limit_waiting', sessionId: 's9', payload: { session: { id: 's9', kind: 'terminal', title: 'App term' } } }
    ])
  })

  it('names a forwarded chat whose first signal is already its waiting', async () => {
    const r = rig()
    r.events.forwarded({ kind: 'chat', session: { id: 'c9', kind: 'chat', title: 'App chat' }, event: { type: 'status', status: 'waiting' } })
    await r.events.settled()
    expect(r.drafts).toEqual([{ type: 'session.input_needed', sessionId: 'c9', payload: { session: { id: 'c9', kind: 'chat', title: 'App chat' }, prompt: null } }])
  })

  it('reads the session the Host has a row for over what the app forwarded', async () => {
    const r = rig({ rows: { s9: row('s9', { title: 'Host title' }) } })
    r.events.forwarded({ kind: 'roll-state', session: { id: 's9', kind: 'terminal', title: 'App title' }, event: { sessionId: 's9', state: 'switching', accountLabel: 'b' } })
    await r.events.settled()
    expect((r.drafts[0].payload as { session: { title: string } }).session.title).toBe('Host title')
  })

  it('drops a forward for a chat or chain the Host holds itself, and a malformed one', async () => {
    const r = rig({ heldChats: ['c1'], heldChains: ['s1'] })
    r.events.forwarded({ kind: 'chat', session: { id: 'c1', kind: 'chat' }, event: { type: 'status', status: 'waiting' } })
    r.events.forwarded({ kind: 'roll-state', session: { id: 's1', kind: 'terminal' }, event: { sessionId: 's1', state: 'waiting' } })
    r.events.forwarded({ kind: 'roll-state', session: { id: 's1', kind: 'terminal' }, event: { sessionId: 's2', state: 'waiting' } })
    await r.events.settled()
    expect(r.drafts).toEqual([])
    expect(r.logged.filter((m) => m.includes('malformed'))).toHaveLength(1)
  })

  // Review Focus 5
  it('keeps order and falls back when the session cannot be read', async () => {
    let release!: () => void
    const slow = new Promise<void>((res) => (release = res))
    const r = rig({
      lookup: async (id) => {
        if (id === 's1') {
          await slow
          return null
        }
        throw new Error('registry gone')
      }
    })
    r.events.onRollState({ sessionId: 's1', state: 'waiting' })
    r.events.onRollState({ sessionId: 's1', state: 'switching', accountLabel: 'b' })
    r.events.onRollState({ sessionId: 's2', state: 'waiting' })
    release()
    await r.events.settled()
    expect(r.drafts.map((d) => [d.type, d.sessionId, (d.payload as { session: unknown }).session])).toEqual([
      ['session.limit_waiting', 's1', { id: 's1', kind: 'terminal' }],
      ['session.account_switched', 's1', { id: 's1', kind: 'terminal' }],
      ['session.limit_waiting', 's2', { id: 's2', kind: 'terminal' }]
    ])
    expect(r.logged.some((m) => m.includes('registry gone'))).toBe(true)
  })

  it('forgets a session that ended, so its next turn into waiting is told', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onHookEvent('s1', hook('PreToolUse', { tool_use_id: 't1', tool_name: 'Bash' }))
    r.events.onHookEvent('s1', permissionPrompt)
    r.ptyExit('pty1', 's1')
    r.events.onHookEvent('s1', permissionPrompt)
    await r.events.settled()
    expect(r.drafts).toHaveLength(2)
  })

  it('forgets a chat whose proc ended', async () => {
    const r = rig({ rows: { c1: row('c1', { kind: 'chat' }) } })
    r.chat('c1', { type: 'status', status: 'waiting' })
    r.procExit('p1', 'c1')
    r.chat('c1', { type: 'status', status: 'waiting' })
    await r.events.settled()
    expect(r.drafts).toHaveLength(2)
  })

  // Final review m4: an exit that is not the session's end keeps what the session is waiting on, so a prompt still up
  // is not told again
  it('does not end a session whose respawn kept its id', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    r.events.onHookEvent('s1', hook('PreToolUse', { tool_use_id: 't1', tool_name: 'Bash' }))
    r.events.onHookEvent('s1', permissionPrompt)
    r.ptyExit('pty1', 's1', 'pty2')
    r.events.onHookEvent('s1', permissionPrompt)
    await r.events.settled()
    expect(r.drafts).toHaveLength(1)
  })

  it('does not end a chat while another of its procs is alive', async () => {
    const r = rig({ rows: { c1: row('c1', { kind: 'chat' }) } })
    r.chat('c1', { type: 'status', status: 'waiting' })
    r.procExit('p1', 'c1', 'p2')
    r.chat('c1', { type: 'status', status: 'waiting' })
    await r.events.settled()
    expect(r.drafts).toHaveLength(1)
  })

  // Final review m1: what the recorder keeps per session is bounded for the Host's life. A session that never ends in
  // this Host's registries (an app's own pty, a chat whose status lands after its exit) is forgotten oldest first.
  it('keeps at most a bounded number of sessions, forgetting the oldest', async () => {
    const r = rig()
    for (let i = 0; i < SESSION_EVENTS_TRACKED_MAX + 5; i++) r.events.onHookEvent(`s${i}`, hook('PreToolUse', { tool_use_id: 't', tool_name: 'Bash' }))
    expect(r.events.tracked()).toBe(SESSION_EVENTS_TRACKED_MAX)
    // the oldest was forgotten, so its prompt is a fresh turn into waiting; the newest still knows its call
    r.events.onHookEvent('s0', permissionPrompt)
    r.events.onHookEvent(`s${SESSION_EVENTS_TRACKED_MAX + 4}`, permissionPrompt)
    await r.events.settled()
    expect(r.drafts.map((d) => d.sessionId)).toEqual(['s0', `s${SESSION_EVENTS_TRACKED_MAX + 4}`])
    expect(r.events.tracked()).toBe(SESSION_EVENTS_TRACKED_MAX)
  })

  it('keeps nothing for a forwarded roll state, a final one after the session ended included', async () => {
    const r = rig()
    r.events.forwarded({ kind: 'roll-state', session: { id: 's9', kind: 'terminal', title: 'App term' }, event: { sessionId: 's9', state: 'none' } })
    r.events.forwarded({ kind: 'roll-state', session: { id: 's9', kind: 'terminal', title: 'App term' }, event: { sessionId: 's9', state: 'waiting' } })
    await r.events.settled()
    expect(r.drafts).toEqual([{ type: 'session.limit_waiting', sessionId: 's9', payload: { session: { id: 's9', kind: 'terminal', title: 'App term' } } }])
    expect(r.events.tracked()).toBe(0)
  })

  it('never throws: a record that throws is logged', async () => {
    const r = rig({
      rows: { s1: row('s1') },
      record: () => {
        throw new Error('disk')
      }
    })
    expect(() => r.events.onRollState({ sessionId: 's1', state: 'waiting' })).not.toThrow()
    expect(() => r.events.onHookEvent('s1', null)).not.toThrow()
    expect(() => r.events.forwarded(undefined)).not.toThrow()
    await r.events.settled()
    expect(r.logged.some((m) => m.includes('disk'))).toBe(true)
  })

  it('stops hearing its sources once disposed', async () => {
    const r = rig({ rows: { s1: row('s1') } })
    expect(r.listening()).toBe(3)
    r.events.dispose()
    expect(r.listening()).toBe(0)
    r.events.onRollState({ sessionId: 's1', state: 'waiting' })
    r.events.forwarded({ kind: 'chat', session: { id: 'c1', kind: 'chat' }, event: { type: 'status', status: 'waiting' } })
    await r.events.settled()
    expect(r.drafts).toEqual([])
  })
})
