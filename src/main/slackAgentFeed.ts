// The app's Slack following Antigravity and OpenCode sessions (release step 5) when the APP holds Slack: an older Host
// with no `HOST_YIELD_SLACK` handover, or an app that kept the socket. The Host's own Slack does this in
// host/slackAgentSessions.ts, from its managers' signals; the app hears the same things as pushes, `agent-terminal-state`
// (an `agt_` terminal) and `acp-session-state` (an `acp_` chat), and maps them the same way:
//
// - an agent terminal: `notify` with a prompt is a needs-you, `notify` with none a turn end, quoting its last answer (read
//   by `terminalAnswer` from the conversation and agent kind the push names, TURN_ANSWER_DELAY_MS after it), `alive: false`
//   its end;
// - an agent chat: `waiting` with a permission card is a needs-you, working→idle a turn end quoting its last answer,
//   `ended` its end.
//
// A session is followed from its first push that says `slack: true` (an older Host says nothing, and is not followed).
// **The app keeps an agent thread in memory only**: after an app restart a new root post starts a new thread, and the
// notifier has no way to move a thread from one id to another, so a checkpoint restart (`restartOf`) starts a new thread
// under the new id while the old id's ends with its own end note.
//
// A session's thread is titled by the name a person gave it (release step 7, the push's `customTitle`), else as before: a
// terminal by the push's title or its agent's name, a chat by its title. A push that names it differently moves a followed
// thread's title (null: back to the title it was followed by); one that says nothing of it (an older Host) moves nothing. A
// rename is pushed as the state the session stands in again, so a chat's card already told of is not told again.
//
// A reply typed into a thread goes only through `slackAgentDeliver`: the Host's `agent-send` (by 'slack'), never a pty write.
import { isAcpSessionId } from '../core/acpSessions/ids'
import { isAgentTerminalId } from '../core/agentTerminals/ids'
import type { AgentInputResult } from '../core/sessions/agentInput'
import type { SessionDriver } from '../core/sessions/sessionDriver'
import type { SlackNotifier } from '../core/slack/notifier'
import type { AgentHistoryKind } from '../core/agentHistory/types'
import { TURN_ANSWER_DELAY_MS } from '../host/slackAgentSessions'
import { AgentSendError } from './agentSend'

const REASONS: ReadonlySet<string> = new Set(['working', 'prompt', 'unknown', 'not-ready'])

/** A Slack reply for an agent session, through the Host's `agent-send` as a person's, answered as the inbox reads it. A
 *  refusal says nothing was typed unless the Host said the text is already in the agent's input (`typed`); an answer this
 *  does not know reads as nothing typed (`BUSY`, `unknown`), the safe reading. */
export function slackAgentDeliver(driver: SessionDriver): (id: string, text: string) => Promise<AgentInputResult> {
  return async (id, text) => {
    try {
      await driver.deliver(id, text, { person: true })
      return { ok: true }
    } catch (e) {
      if (!(e instanceof AgentSendError)) return { ok: false, code: 'BUSY', reason: 'unknown' }
      const typed = e.typed === true ? ({ typed: true } as const) : {}
      switch (e.code) {
        case 'NOT_FOUND':
          return { ok: false, code: 'NOT_FOUND' }
        case 'SESSION_ENDED':
          return { ok: false, code: 'ENDED', ...typed }
        case 'EMPTY_TEXT':
          return { ok: false, code: 'EMPTY' }
        case 'AGENT_BUSY':
          return { ok: false, code: 'BUSY', reason: e.reason !== undefined && REASONS.has(e.reason) ? (e.reason as 'working') : 'unknown', ...typed }
        default:
          return { ok: false, code: 'BUSY', reason: 'unknown' }
      }
    }
  }
}

/** The two inbox deps an app-held Slack gives for agent sessions: which ids are agent sessions (the notifier's), and the
 *  reply's route, the Host's `agent-send`. Passing both is what keeps a reply from being read as a Claude Code or Codex
 *  session's (a pty write) or a chat's (a card answer). */
export function agentReplyDeps(d: {
  notifier: Pick<SlackNotifier, 'isAgent'>
  driver: SessionDriver
}): { isAgent(id: string): boolean; deliverAgent(id: string, text: string): Promise<AgentInputResult> } {
  return { isAgent: (id) => d.notifier.isAgent(id), deliverAgent: slackAgentDeliver(d.driver) }
}

export interface SlackAgentFeed {
  /** One Host message; only `agent-terminal-state` is read. Never throws. */
  agentTerminal(m: unknown): void
  /** One Host message; only `acp-session-state` is read. Never throws. */
  acpSession(m: unknown): void
  /** Stops every turn end still waiting for its answer: they post nothing. */
  dispose(): void
}

const record = (m: unknown): Record<string, unknown> | null => (typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export function createSlackAgentFeed(d: {
  notifier: Pick<SlackNotifier, 'registerAgent' | 'onAgentNeedsYou' | 'onAgentTurnDone' | 'onAgentEnded' | 'isAgent' | 'rename'>
  /** Whether this app holds Slack now. */
  owns(): boolean
  /** The session's last answer (`sessions-read --id <acp> --turns 1`), or null. */
  lastAnswer(id: string): Promise<string | null>
  /** An agent terminal's last answer, by the conversation and agent the Host's push names (release step 6): read from the
   *  agent's own history with this app's environment. */
  terminalAnswer(id: string, c: { conversationId: string; agentKind: AgentHistoryKind }): Promise<string | null>
  log?(m: string): void
}): SlackAgentFeed {
  const log = (m: string): void => {
    try {
      d.log?.(m)
    } catch {
      /* nowhere to say it */
    }
  }
  /** Told ended while the notifier still holds them for the end's delay: a start again inside it is followed anew. */
  const ending = new Set<string>()
  /** Each followed agent chat's last status, for its working→idle edge. */
  const chatStatus = new Map<string, string>()
  const followed = (id: string): boolean => d.notifier.isAgent(id) && !ending.has(id)
  /** Each followed session's title as it was followed (`base`), and the name a person gave it as last pushed. */
  const titles = new Map<string, { base: string; custom: string | null }>()
  /** The name a push gives the session: a string, null for none, undefined when it says nothing of it. */
  const customOf = (v: Record<string, unknown>): string | null | undefined =>
    v.customTitle === undefined ? undefined : typeof v.customTitle === 'string' && v.customTitle !== '' ? v.customTitle : null
  const follow = (id: string, base: string, cwd: string, custom: string | null | undefined): void => {
    ending.delete(id)
    titles.set(id, { base, custom: custom ?? null })
    d.notifier.registerAgent({ id, title: custom ?? base, cwd })
  }
  /** A followed session's thread title, moved when a push names it differently. */
  const retitle = (id: string, custom: string | null | undefined): void => {
    const held = titles.get(id)
    if (custom === undefined || held === undefined || held.custom === custom) return
    held.custom = custom
    d.notifier.rename(id, custom ?? held.base)
  }
  const ended = (id: string): void => {
    cancelWaits(id)
    conversations.delete(id)
    titles.delete(id)
    if (!followed(id)) return
    ending.add(id)
    d.notifier.onAgentEnded(id)
  }
  /** The turn ends of agent terminals waiting for their answer, by session, and a session's end count, so a turn end whose
   *  read was under way at its end posts nothing. */
  const waits = new Map<string, Set<ReturnType<typeof setTimeout>>>()
  const generation = new Map<string, number>()
  let disposed = false
  /** Each agent terminal's conversation and agent kind, from the latest push that named them. */
  const conversations = new Map<string, { conversationId: string; agentKind: AgentHistoryKind }>()
  const cancelWaits = (id: string): void => {
    generation.set(id, (generation.get(id) ?? 0) + 1)
    for (const t of waits.get(id) ?? []) clearTimeout(t)
    waits.delete(id)
  }
  const guarded = (what: string, fn: () => void): void => {
    try {
      if (d.owns()) fn()
    } catch (err) {
      log(`slack agent feed: ${what} failed: ${String(err)}`)
    }
  }

  /** An agent terminal's turn end, posted once its answer had time to be written; a push that names no conversation, and a
   *  read that fails or is empty, still post it, with no excerpt (a failure logged once). */
  const terminalTurnDone = (id: string): void => {
    const gen = generation.get(id) ?? 0
    const timer = setTimeout(() => {
      const mine = waits.get(id)
      mine?.delete(timer)
      if (mine?.size === 0) waits.delete(id)
      void (async () => {
        let excerpt: string | null = null
        // The latest the Host has told by now: agy reports its conversation after its first turn's end
        const c = conversations.get(id) ?? null
        if (c !== null) {
          try {
            excerpt = (await d.terminalAnswer(id, c))?.trim() || null
          } catch (err) {
            log(`slack agent feed: the last answer of ${id} could not be read: ${String(err)}`)
          }
        }
        if (!disposed && (generation.get(id) ?? 0) === gen) guarded('a turn end', () => d.notifier.onAgentTurnDone(id, excerpt))
      })()
    }, TURN_ANSWER_DELAY_MS)
    const mine = waits.get(id) ?? new Set()
    mine.add(timer)
    waits.set(id, mine)
  }

  return {
    dispose: () => {
      disposed = true
      for (const id of [...waits.keys()]) cancelWaits(id)
    },
    agentTerminal: (m) =>
      guarded('an agent terminal push', () => {
        const v = record(m)
        if (v === null || v.t !== 'agent-terminal-state' || typeof v.id !== 'string' || !isAgentTerminalId(v.id)) return
        if (typeof v.alive !== 'boolean') return
        if (v.alive && typeof v.conversationId === 'string' && v.conversationId !== '' && (v.agentKind === 'antigravity' || v.agentKind === 'opencode')) {
          conversations.set(v.id, { conversationId: v.conversationId, agentKind: v.agentKind })
        }
        if (!v.alive) return ended(v.id)
        if (!followed(v.id)) {
          if (v.slack !== true) return
          follow(v.id, str(v.title) || str(v.name) || v.id, str(v.cwd), customOf(v))
        } else retitle(v.id, customOf(v))
        if (v.notify !== true) return
        if (v.prompt === null || v.prompt === undefined) terminalTurnDone(v.id)
        else d.notifier.onAgentNeedsYou(v.id)
      }),
    acpSession: (m) =>
      guarded('an agent chat push', () => {
        const v = record(m)
        if (v === null || v.t !== 'acp-session-state' || typeof v.id !== 'string' || !isAcpSessionId(v.id)) return
        const id = v.id
        const status = v.status
        if (status === 'ended') {
          chatStatus.delete(id)
          return ended(id)
        }
        if (status !== 'idle' && status !== 'working' && status !== 'waiting') return
        if (!followed(id)) {
          if (v.slack !== true) return
          follow(id, str(v.title) || str(v.name) || id, str(v.cwd), customOf(v))
        } else retitle(id, customOf(v))
        const before = chatStatus.get(id)
        chatStatus.set(id, status)
        // A card's wait told again (a rename's repeat) is the card already told of
        if (status === 'waiting' && v.prompt === 'permission' && before !== 'waiting') d.notifier.onAgentNeedsYou(id)
        else if (before === 'working' && status === 'idle') {
          // Its last answer, read once; a read that fails still posts the turn's end, with no excerpt.
          void d
            .lastAnswer(id)
            .catch((err: unknown) => {
              log(`slack agent feed: the last answer of ${id} could not be read: ${String(err)}`)
              return null
            })
            .then((text) => guarded('a turn end', () => d.notifier.onAgentTurnDone(id, text)))
        }
      })
  }
}
