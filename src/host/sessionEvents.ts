// The session events the Host records in its public event log (plugin Phase 3, events and notifications design N2,
// N3): a session waiting on a person, stopped at a usage limit, or moved to another account; and the end of a turn that
// asks nothing (Mobile M4), which a phone tells the person who wrote to the session from it. The first three are what the
// desktop notifications say, by the same rules (desktopNotifier.ts): input needed is a turn into `waiting` of the one
// attention state (src/core/sessions/attention.ts), never a read of it per event, so subagents finishing under an open
// prompt do not repeat it; a roll's `reattach` is a re-publish, not a new wait or switch.
//
// **Where the signals come from** is the split Slack in the Host uses (slackSources.ts): every hook event of the
// profile (the rolling's hook tap), the chats and chains this Host holds, and the app's `session-signal` for the chats
// and chains only the app holds. A forward for a session the Host sources itself is dropped, so each is recorded once.
// The Host's ACP agent sessions (S5 Task 8) are chats it holds too: a permission card turns one to waiting. Its agent
// terminal sessions (S5b Task 5) are judged by their manager, which says which move a person is told of (`notify`): each
// such move is one `session.input_needed`, and nothing is kept for them here. A Codex terminal says itself when it asks
// and when its turn is over (codexTurns.ts); once it has, what a hook of it says later is not taken.
//
// **The session is read at the time of recording** (`sessionById`), falling back to what the app forwarded, then to
// its id and kind. The reads are chained, so two events of one session keep their order. Never throws: a failure is
// logged and the next event goes on.
//
// Imports only core modules and this folder: this bundles into the Host.
import { createAttentionState } from '../core/sessions/attention'
import { createPendingPromptState } from '../core/sessions/pendingPrompt'
import { hookEventPrompt } from '../core/hooks/sessionState'
import { parseSessionSignal, type SignalSession } from '../core/sessions/sessionSignal'
import type { EventDraft } from '../core/orchestration/publicEvents'
import type { AgentTerminalSignal, HostSession } from '../core/orchestration/command'
import type { ChatEvent } from '../core/chat/types'
import type { CodexMove } from '../core/sessions/codexTurn'
import type { EventType } from '../core/publicContract'
import type { Attention, RollStateEvent } from '../core/types'
import type { PtyRegistry } from './registry'
import type { ProcRegistry } from './procRegistry'
import type { HostChats } from './hostChats'
import type { HostRolling } from './rolling'
import type { AcpSessionSignal } from './acpSessions'
import { firstWords, foreignLine } from '../core/log/foreign'

export interface HostSessionEvents {
  /** Every hook event of the profile (the rolling's hook tap). */
  onHookEvent(sessionId: string, payload: unknown): void
  /** A roll state of a chain this Host holds (the rolling's `onRollEvent`). */
  onRollState(e: RollStateEvent): void
  /** A `session-signal` body from a greeted app. */
  forwarded(raw: unknown): void
  /** Settles once every event noticed so far is recorded. */
  settled(): Promise<void>
  /** How many sessions it keeps anything for (at most SESSION_EVENTS_TRACKED_MAX). For tests and diagnostics. */
  tracked(): number
  dispose(): void
}

/** The most sessions the recorder keeps anything for. A session ends in this Host's registries and is forgotten then,
 *  but some never do (a pty an app started before it reached the Host, a chat status that lands after its proc's
 *  exit), so the least recently heard is forgotten past this many: a Host that runs for weeks keeps a bounded set
 *  (final review m1). A forgotten session that turns to waiting later is told as a fresh turn into it. */
export const SESSION_EVENTS_TRACKED_MAX = 1000

type Prompt = 'permission' | 'question' | null
type Kind = SignalSession['kind']
type ChatSignal = { type: 'status'; status: Attention } | { type: 'request'; request: 'approval' | 'question' | null }

export function createHostSessionEvents(d: {
  record(drafts: EventDraft[]): void
  sessionById(id: string): Promise<HostSession | null>
  /** The project a session is in, by its id and folder (sessionProject.ts). */
  projectOf(session: { id: string; cwd: string | null }): Promise<string | undefined>
  registry: Pick<PtyRegistry, 'onExit' | 'metaOf' | 'sessionPty'>
  procs: Pick<ProcRegistry, 'onExit' | 'list'>
  chats: Pick<HostChats, 'subscribe' | 'has'> | null
  rolling: Pick<HostRolling, 'has'> | null
  /** The Host's ACP session manager (S5 Task 8): a status signal is a chat's status, `waiting` with `prompt: 'permission'`
   *  while a card is open; `ended` forgets the session. */
  acp?: { subscribe(cb: (id: string, s: AcpSessionSignal) => void): () => void }
  /** The Host's Codex terminals (codexTurns.ts). */
  codex?: { subscribe(cb: (id: string, move: CodexMove) => void): () => void }
  /** The Host's agent terminal sessions (S5b Task 5): each change of one's state, with whether a person is to know. */
  agentTerminals?: { subscribe(cb: (id: string, s: AgentTerminalSignal) => void): () => void }
  log(message: string): void
}): HostSessionEvents {
  /** A log line never throws. */
  const log = (m: string): void => {
    try {
      d.log(m)
    } catch {
      /* nowhere to say it */
    }
  }
  const attention = createAttentionState()
  /** What each session would be waiting on, were it to turn to waiting now. */
  const asking = new Map<string, Prompt>()
  /** The call each terminal session waits on, by the app's own rules (pendingPrompt.ts): the latest PreToolUse wins, and a
   *  turn end from before the latest prompt is the previous turn's. A waiting on an AskUserQuestion is a question. */
  const pending = createPendingPromptState()
  const kinds = new Map<string, Kind>()
  /** The terminals that say themselves what they are at. */
  const speaks = new Set<string>()
  /** The chat as an app forwarded it, for a chat the Host has no row for. A forwarded roll carries its own. */
  const told = new Map<string, SignalSession>()
  /** The sessions any of these maps holds, least recently heard first. */
  const order = new Map<string, true>()
  let queue: Promise<void> = Promise.resolve()
  let disposed = false

  /** The session as the Host's row has it, else as the app told it, else its id and the kind its signal implies. */
  const sessionOf = async (id: string, fallback: SignalSession | undefined, kind: Kind | undefined): Promise<SignalSession> => {
    let found: HostSession | null = null
    try {
      found = await d.sessionById(id)
    } catch (err) {
      log(`session ${id} could not be read: ${String(err)}`)
    }
    const known = found ?? fallback ?? null
    return {
      id,
      kind: known?.kind ?? kind ?? 'terminal',
      ...(known?.title ? { title: known.title } : {}),
      ...(known?.provider ? { provider: known.provider } : {}),
      ...(known?.cwd ? { cwd: known.cwd } : {})
    }
  }

  const projectOf = async ({ id, cwd }: SignalSession): Promise<string | undefined> => {
    try {
      return await d.projectOf({ id, cwd: cwd ?? null })
    } catch (err) {
      log(`the project of session ${id} could not be read: ${String(err)}`)
      return undefined
    }
  }

  /** Queued behind the events before it; what the session is known by is taken now, before anything can forget it. */
  const record = (sessionId: string, type: EventType, rest: Record<string, unknown>, fallback = told.get(sessionId), kind = kinds.get(sessionId)): void => {
    queue = queue.then(async () => {
      const session = await sessionOf(sessionId, fallback, kind)
      const projectId = await projectOf(session)
      try {
        d.record([{ type, ...(projectId !== undefined ? { projectId } : {}), sessionId, payload: { session, ...rest } }])
      } catch (err) {
        log(`${type} of ${sessionId} could not be recorded: ${String(err)}`)
      }
    })
  }

  attention.subscribe((sessionId, value) => {
    if (value === 'waiting') record(sessionId, 'session.input_needed', { prompt: asking.get(sessionId) ?? null })
  })

  const turnEnded = (sessionId: string, kind?: Kind): void => record(sessionId, 'session.turn_ended', {}, told.get(sessionId), kind ?? kinds.get(sessionId))

  const ended = (sessionId: string): void => {
    speaks.delete(sessionId)
    attention.forget(sessionId)
    asking.delete(sessionId)
    pending.forget(sessionId)
    kinds.delete(sessionId)
    told.delete(sessionId)
    order.delete(sessionId)
  }

  /** The session was just heard from: it is the most recent, and the least recent past the bound is forgotten. */
  const touch = (sessionId: string): void => {
    order.delete(sessionId)
    order.set(sessionId, true)
    for (const oldest of order.keys()) {
      if (order.size <= SESSION_EVENTS_TRACKED_MAX) break
      ended(oldest)
    }
  }

  const onChat = (sessionId: string, e: ChatSignal): void => {
    touch(sessionId)
    kinds.set(sessionId, 'chat')
    // A chat's adapter emits its request before the status it puts the session in (adapterCore.ts flush), so the
    // prompt is known when the status turns to waiting.
    if (e.type === 'request') asking.set(sessionId, e.request === null ? null : e.request === 'approval' ? 'permission' : 'question')
    else {
      const ends = e.status === 'idle' && attention.get(sessionId) !== 'idle'
      attention.set(sessionId, e.status)
      if (ends) turnEnded(sessionId)
    }
  }

  const onCodex = (sessionId: string, move: CodexMove): void => {
    touch(sessionId)
    kinds.set(sessionId, 'terminal')
    speaks.add(sessionId)
    if (move.to === 'asks') asking.set(sessionId, move.prompt)
    const ends = move.to === 'rests' && attention.get(sessionId) !== 'idle'
    attention.set(sessionId, move.to === 'works' ? 'working' : move.to === 'asks' ? 'waiting' : 'idle')
    if (ends) turnEnded(sessionId)
  }

  /** A roll keeps nothing: it records or not by itself, with the session an app forwarded it with, if any. */
  const onRoll = (e: RollStateEvent, from?: SignalSession): void => {
    if (e.reattach) return
    const rest =
      e.state === 'waiting'
        ? // A limit judged from usage alone (manual) resumes nothing, so no retry time goes out with it.
          { type: 'session.limit_waiting' as const, payload: { ...(e.scope ? { scope: e.scope } : {}), ...(e.nextRetryAt && !e.manual ? { nextRetryAt: e.nextRetryAt } : {}) } }
        : e.state === 'switching' && e.accountLabel
          ? { type: 'session.account_switched' as const, payload: { accountLabel: e.accountLabel } }
          : null
    if (rest !== null) record(e.sessionId, rest.type, rest.payload, from ?? told.get(e.sessionId), from?.kind ?? kinds.get(e.sessionId))
  }

  const guard = (what: string, fn: () => void): void => {
    if (disposed) return
    try {
      fn()
    } catch (err) {
      log(`${what} failed: ${String(err)}`)
    }
  }

  const offs: Array<() => void> = [
    d.chats?.subscribe((sessionId, e: ChatEvent) =>
      guard('a chat event', () => {
        if (e.type === 'status') onChat(sessionId, { type: 'status', status: e.status })
        else if (e.type === 'request') onChat(sessionId, { type: 'request', request: e.request === null ? null : e.request.kind })
      })
    ) ?? (() => {}),
    d.acp?.subscribe((sessionId, s) =>
      guard('an ACP session signal', () => {
        if (s.type === 'ended') return ended(sessionId)
        // What it waits on first, then the status: a turn into waiting records with it
        onChat(sessionId, { type: 'request', request: s.status === 'waiting' && s.prompt === 'permission' ? 'approval' : null })
        onChat(sessionId, { type: 'status', status: s.status })
      })
    ) ?? (() => {}),
    d.agentTerminals?.subscribe((sessionId, s) =>
      guard('an agent terminal signal', () => {
        // The manager judged it: never the first state after the start, never a repeat, every other prompt
        if (s.notify) record(sessionId, 'session.input_needed', { prompt: s.prompt }, undefined, 'terminal')
        if (s.notify && s.prompt === null) turnEnded(sessionId, 'terminal')
      })
    ) ?? (() => {}),
    d.codex?.subscribe((sessionId, move) => guard('a move of a Codex terminal', () => onCodex(sessionId, move))) ?? (() => {}),
    d.registry.onExit((ptyId) =>
      guard('an exit', () => {
        const m = d.registry.metaOf(ptyId)
        // A respawn that keeps the id opens the new pty first (rolling.ts's rule): that exit is not its end.
        if (m?.kind === 'session' && d.registry.sessionPty(m.id) === null) ended(m.id)
      })
    ),
    d.procs.onExit((procId) =>
      guard('a chat exit', () => {
        const all = d.procs.list()
        const m = all.find((e) => e.id === procId)?.meta
        if (m?.kind === 'chat' && !all.some((e) => e.alive && e.meta?.kind === 'chat' && e.meta.id === m.id)) ended(m.id)
      })
    )
  ]

  return {
    onHookEvent: (sessionId, payload) =>
      guard('a hook event', () => {
        if (typeof payload !== 'object' || payload === null || speaks.has(sessionId)) return
        touch(sessionId)
        kinds.set(sessionId, 'terminal')
        pending.onHookEvent(sessionId, payload)
        // Set before attention hears the event: its subscriber, which records, runs inside onHookEvent.
        asking.set(sessionId, pending.get(sessionId)?.tool === 'AskUserQuestion' ? 'question' : hookEventPrompt(payload))
        attention.onHookEvent(sessionId, payload)
        // Not StopFailure: a turn that a limit or an error ended has said nothing
        if ((payload as { hook_event_name?: unknown }).hook_event_name === 'Stop') turnEnded(sessionId)
      }),
    onRollState: (e) => guard('a roll state', () => onRoll(e)),
    forwarded: (raw) =>
      guard('a forwarded signal', () => {
        const s = parseSessionSignal(raw)
        if (s === null) return log(foreignLine('a malformed session signal was dropped: the app', firstWords(String(JSON.stringify(raw)), 200)))
        if (s.kind === 'chat') {
          if (d.chats?.has(s.session.id)) return
          // Kept first: a first signal that is already the waiting records inside onChat, and is named by it.
          told.set(s.session.id, s.session)
          onChat(s.session.id, s.event)
        } else {
          if (d.rolling?.has(s.session.id)) return
          onRoll(s.event, s.session)
        }
      }),
    settled: () => queue,
    tracked: () => order.size,
    dispose() {
      disposed = true
      for (const off of offs) off()
    }
  }
}
