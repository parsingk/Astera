// A session's facts as the Host can source them (remote runtime design Phase 9, X1-06, C2 N13): its status, the prompt
// it waits on, its usage and its model, each from the source its provider and kind allow (host/sessions.ts
// `sourcesOf`). A fact with no source is `unknown`; a session is never reported idle for lack of a signal. Read on
// demand, so it runs whether or not Slack or Account Rolling is on.
//
// - Claude terminal: status and prompt from its hook events (`sessionTurn`), usage and model from its statusline.
// - Codex terminal: status from the end of its rollout (a turn started is working; a turn completed or interrupted is
//   waiting; input written after that is unknown, since a few keys are not a turn and the rollout has not said), no
//   prompt source, usage and model from the rollout.
// - Chat: status from the chat's turn, prompt from its open request, model from the chat, usage from the last usage
//   event it sent (Claude; Codex chats send none). Only events seen since these facts began count: a chat whose last
//   turn ended before (a Host restarted under it) has no usage until its next turn ends, rather than a stale figure.
// - Agent terminal (S5b): status and prompt from its manager's turn (agy's OSC 7501 records, OpenCode's status plugin),
//   through `sessionTurn`; agy's usage and model from its statusLine as the manager last read it. OpenCode has neither,
//   but its usage by model and the model of its last answer, read from OpenCode's own store by its manager (model profiles
//   design 3.6, 3.9: `modelUsage`, `observedModel`), each left out when the store says nothing or cannot be read.
import { stat } from 'node:fs/promises'
import type { AgentTerminalsPort, HostSession, SessionSources } from '../core/orchestration/command'
import type { SessionUsage } from '../core/types'
import type { ChatContextUsage, ChatRequest } from '../core/chat/types'
import type { HostChats } from './hostChats'
import type { SessionTurn } from './sessions'
import { parseStatusLinePayload, extractStatusLineModel } from '../core/usage/statusline'
import { contextFromLines, sessionUsageOf } from '../core/usage/codex'
import { limitStateFromLines } from '../core/rolling/codexSignal'
import { extractCodexModel } from '../core/history/codexConversation'
import { chatSessionUsage } from '../core/usage/chatSession'
import { tailLines } from '../core/rolling/tailLines'
import type { ModelUsageTotal, ObservedModel } from '../core/modelProfiles/usage'

export interface SessionFacts {
  id: string
  alive: boolean
  status: 'working' | 'waiting' | 'idle' | 'unknown'
  prompt: 'permission' | 'question' | null | 'unknown'
  usage: SessionUsage | null
  model: string | null
  sources: SessionSources
  /** A chat's open approval or question cards, for a controller to show and answer (sessions-answer). */
  requests?: ChatRequest[]
  /** An OpenCode session's usage by model (model profiles design 3.9). Absent for every other session, and when none is known. */
  modelUsage?: ModelUsageTotal[]
  /** The model OpenCode reports the session runs on (design 3.6). Absent for every other session, and when none is known. */
  observedModel?: ObservedModel
}

export interface SessionFactsDeps {
  /** The one session asked about (performance audit H4: never the whole list for one id). */
  sessionById(id: string): Promise<HostSession | null>
  sessionTurn(id: string): Promise<SessionTurn | null>
  statusLinePayload(sessionId: string): Promise<unknown | null>
  /** The rollout a Codex terminal writes, from its pty's note; null before it is known. */
  rolloutOf(ptyId: string): string | null
  /** When a person last wrote to this pty (registry `lastWrite`). */
  lastWrite(ptyId: string): number | null
  chats: Pick<HostChats, 'turnOf' | 'requests' | 'chosenModelOf' | 'subscribe'> | null
  /** The Host's agent terminal sessions (S5b): agy's usage and model, and an OpenCode one's usage by model. Absent: an agent
   *  terminal has none of them. */
  agentTerminals?: Pick<AgentTerminalsPort, 'usageOf' | 'modelOf' | 'modelUsageOf'> | null
  /** The end of a file as whole lines, and its modification time; null when it cannot be read. Test seam. */
  readTail?(path: string): Promise<{ lines: string[]; mtimeMs: number } | null>
}

const UNKNOWN = { status: 'unknown', prompt: 'unknown' } as const
const NO_SOURCES: SessionSources = { status: 'none', prompt: 'none', usage: 'none', conversation: 'none' }

const readTailOf = async (path: string): Promise<{ lines: string[]; mtimeMs: number } | null> => {
  const [lines, st] = await Promise.all([tailLines(path), stat(path).catch(() => null)])
  return lines && st ? { lines, mtimeMs: st.mtimeMs } : null
}

interface TurnMark {
  kind: 'started' | 'complete'
  at: number
}
/** The rollout's last turn mark: a start, an end, or nothing yet, with its time. */
function lastTurnMark(lines: string[]): TurnMark | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    let obj: unknown
    try {
      obj = JSON.parse(lines[i])
    } catch {
      continue
    }
    const o = obj as { type?: unknown; timestamp?: unknown; payload?: { type?: unknown } }
    if (o?.type !== 'event_msg') continue
    const t = o.payload?.type
    const at = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN
    // An interrupted turn (Esc) ends as surely as a finished one (review I1).
    if (t === 'task_complete' || t === 'turn_aborted') return { kind: 'complete', at }
    if (t === 'task_started' || t === 'user_message') return { kind: 'started', at }
  }
  return null
}

export interface SessionFactsReader {
  factsOf(id: string): Promise<SessionFacts | null>
  /** The status and prompt alone, as a list says them of every session: a file is read again only once it changed. */
  turnOf(s: HostSession): Promise<Pick<SessionFacts, 'status' | 'prompt'>>
  dispose(): void
}

export function createSessionFacts(d: SessionFactsDeps): SessionFactsReader {
  const readTail = d.readTail ?? readTailOf
  /** A Claude chat's last context figure, from its usage events. */
  const chatContext = new Map<string, ChatContextUsage>()
  const stop =
    d.chats?.subscribe((sid, e) => {
      if (e.type === 'usage') chatContext.set(sid, e.context)
      else if (e.type === 'exit') chatContext.delete(sid)
    }) ?? null

  const codexStatus = (s: HostSession, mark: TurnMark | null): SessionFacts['status'] => {
    if (!s.alive || !mark) return 'unknown'
    if (mark.kind === 'started') return 'working'
    // Written to since the turn ended: a turn may have begun, or only a few keys were typed. Unknown, not a guess.
    const wrote = s.ptyId ? d.lastWrite(s.ptyId) : null
    return wrote !== null && Number.isFinite(mark.at) && wrote > mark.at ? 'unknown' : 'waiting'
  }

  const codex = async (s: HostSession, base: SessionFacts): Promise<SessionFacts> => {
    const path = s.ptyId ? d.rolloutOf(s.ptyId) : null
    const tail = path ? await readTail(path) : null
    if (!tail) return base
    const usage = sessionUsageOf(contextFromLines(tail.lines), limitStateFromLines(tail.lines, Date.now()))
    return { ...base, status: codexStatus(s, lastTurnMark(tail.lines)), usage, model: extractCodexModel(tail.lines).model }
  }

  /** A terminal's status and prompt off its turn. The prompt is answered only while the session waits; otherwise there is
   *  none, and an unknown status leaves it unknown. */
  const turnFacts = (turn: SessionTurn | null): Pick<SessionFacts, 'status' | 'prompt'> => {
    const status: SessionFacts['status'] = turn && turn.alive && turn.state !== 'unknown' ? turn.state : 'unknown'
    return { status, prompt: status === 'waiting' ? (turn?.prompt ?? null) : status === 'unknown' ? 'unknown' : null }
  }

  const claudeTerminal = async (s: HostSession, base: SessionFacts): Promise<SessionFacts> => {
    const [turn, payload] = await Promise.all([d.sessionTurn(s.id), d.statusLinePayload(s.id).catch(() => null)])
    return {
      ...base,
      ...turnFacts(turn),
      usage: payload ? parseStatusLinePayload(payload) : null,
      model: payload ? extractStatusLineModel(payload).model : null
    }
  }

  /** An OpenCode terminal's usage by model and the model of its last answer, from its manager; each left out when unknown.
   *  A read that fails leaves both out and never fails the facts (the manager tells it in the Host's log). */
  const opencodeUsage = async (id: string): Promise<Pick<SessionFacts, 'modelUsage' | 'observedModel'>> => {
    const terminals = d.agentTerminals
    if (!terminals?.modelUsageOf) return {}
    let got: Awaited<ReturnType<NonNullable<AgentTerminalsPort['modelUsageOf']>>> = null
    try {
      got = await terminals.modelUsageOf(id)
    } catch {
      got = null
    }
    if (got === null) return {}
    return { ...(got.totals.length > 0 ? { modelUsage: got.totals } : {}), ...(got.last !== null ? { observedModel: got.last } : {}) }
  }

  /** Usage and model only where the row says agy's statusLine is the source; status and prompt where it has one; an
   *  OpenCode terminal's usage by model. */
  const agentTerminal = async (s: HostSession, base: SessionFacts): Promise<SessionFacts> => {
    const statusLine = base.sources.usage === 'agent-statusline'
    const read = {
      usage: statusLine ? (d.agentTerminals?.usageOf(s.id) ?? null) : null,
      model: statusLine ? (d.agentTerminals?.modelOf(s.id) ?? null) : null,
      ...(s.agent?.id === 'opencode' ? await opencodeUsage(s.id) : {})
    }
    if (base.sources.status === 'none') return { ...base, ...read }
    return { ...base, ...turnFacts(await d.sessionTurn(s.id)), ...read }
  }

  const chatTurn = (chats: NonNullable<SessionFactsDeps['chats']>, id: string): Pick<SessionFacts, 'status' | 'prompt'> => {
    const turn = chats.turnOf(id)
    if (!turn || !turn.alive) return UNKNOWN
    const open = chats.requests(id)[0]
    return { status: turn.status, prompt: open ? (open.kind === 'approval' ? 'permission' : 'question') : null }
  }

  const chat = (s: HostSession, base: SessionFacts): SessionFacts => {
    if (!d.chats) return base
    const requests = d.chats.requests(s.id)
    const model = d.chats.chosenModelOf(s.id)
    const context = s.provider === 'claude' ? (chatContext.get(s.id) ?? null) : null
    return {
      ...base,
      ...chatTurn(d.chats, s.id),
      usage: context ? chatSessionUsage({ context, model, limits: null, account: null }) : null,
      model,
      requests
    }
  }

  /** Of each Codex terminal, the last turn mark of its rollout as it was when it was read. */
  const marks = new Map<string, { stamp: string; mark: TurnMark | null }>()
  const codexMark = async (s: HostSession): Promise<TurnMark | null> => {
    const path = s.ptyId ? d.rolloutOf(s.ptyId) : null
    const st = path && (await stat(path).catch(() => null))
    if (!path || !st) return null
    const stamp = `${path} ${st.size}:${st.mtimeMs}`
    const was = marks.get(s.id)
    if (was?.stamp === stamp) return was.mark
    const tail = await readTail(path)
    const mark = tail && lastTurnMark(tail.lines)
    if (tail) marks.set(s.id, { stamp, mark })
    return mark
  }

  return {
    turnOf: async (s) => {
      if ((s.sources ?? NO_SOURCES).status === 'none') return UNKNOWN
      if (s.agent?.adapter !== 'pty') {
        if (s.kind === 'chat') return d.chats ? chatTurn(d.chats, s.id) : UNKNOWN
        if (s.provider === 'codex') return { status: codexStatus(s, await codexMark(s)), prompt: 'unknown' }
      }
      return turnFacts(await d.sessionTurn(s.id))
    },
    factsOf: async (id) => {
      const s = await d.sessionById(id)
      if (!s) return null
      const sources = s.sources ?? NO_SOURCES
      const base: SessionFacts = { id: s.id, alive: s.alive, status: 'unknown', prompt: 'unknown', usage: null, model: null, sources }
      if (s.agent?.adapter === 'pty') return agentTerminal(s, base)
      if (sources.status === 'none') return base
      if (s.kind === 'chat') return chat(s, base)
      return s.provider === 'codex' ? codex(s, base) : claudeTerminal(s, base)
    },
    dispose: () => stop?.()
  }
}
