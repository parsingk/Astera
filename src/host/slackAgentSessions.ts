// The Antigravity and OpenCode sessions the Host's Slack follows (release step 5, spec §4.5): an agent terminal (`agt_`,
// host/agentTerminals.ts) and an agent chat (`acp_`, host/acpSessions.ts) whose record says `slack: true`, each in one
// thread, told from its manager's own signals (r5-facts §4):
//
// - an agent terminal: `notify` with a prompt is a needs-you, `notify` with none a turn end, quoting its last answer from
//   its agent's own history (`lastAnswer`, release step 6) read TURN_ANSWER_DELAY_MS after the signal, once the agent has
//   written it, `alive: false` its end;
// - an agent chat: `waiting` with a permission card is a needs-you, working→idle a turn end quoting its last answer from
//   its journal (`chatTurns`, read once: a turn reads idle only once its lines are written), `ended` its end.
//
// **Only a session that runs is followed.** At the start, the agent terminals listed alive and the agent chats `live()`
// lists; after it, a session on its first signal (its first state after a start, or a resume's), and the rolling tick's
// net (`reconcile`) for an agent terminal that has said nothing since. A checkpoint restart's old, closed record keeps
// `slack` and the very thread the new one carries on, and a closed session sends no status signal, so it never gets a
// feed (the Task 4 carry).
//
// The thread the notifier opens goes into the session's own record (`setSlackThread`, through `noteThread`), so a Host
// restart resumes it. A reply in it is typed only through agentInput (slackRoutes.ts), never here.
//
// **A session's thread is titled by the name a person gave it** (release step 7, `customTitle`), else its title, else its
// agent's name, as a Claude session's rename titles its thread. A rename is told as the state it stands in again: a
// followed session's thread title moves then, and that repeat is no news (a chat's card already told of is not told again).
//
// Imports only core and this folder: this bundles into the Host.
import type { AgentTerminalsPort, HostSession } from '../core/orchestration/command'
import type { AcpSessionRecord } from '../core/acpSessions/registry'
import type { SlackNotifier } from '../core/slack/notifier'
import type { NotedThread } from '../core/slack/threadNote'
import type { AcpSessionManager } from './acpSessions'

/** How long a terminal's turn end waits before its last answer is read: the agent's signal can come before its history
 *  holds the answer. The app's own Slack (main/slackAgentFeed.ts) waits the same. */
export const TURN_ANSWER_DELAY_MS = 1500

export type SlackAgentTerminals = Pick<AgentTerminalsPort, 'subscribe' | 'list' | 'setSlackThread' | 'lastAnswer'>
export type SlackAcpSessions = Pick<AcpSessionManager, 'subscribe' | 'live' | 'chatTurns' | 'setSlackThread'> & {
  recordOf(id: string): AcpSessionRecord | null
}

export interface HostSlackAgentSessions {
  /** Every live agent session with Slack that is not followed yet is followed now: the rolling tick's net. */
  reconcile(): void
  /** The notifier's `remember` for a session followed here: its thread (null: none) into its record, by the manager that
   *  holds it. False for an id this does not follow. */
  noteThread(id: string, t: NotedThread | null): boolean
  dispose(): void
}

export function createHostSlackAgentSessions(d: {
  notifier: Pick<SlackNotifier, 'registerAgent' | 'onAgentNeedsYou' | 'onAgentTurnDone' | 'onAgentEnded' | 'isAgent' | 'hasTransport' | 'rename'>
  /** Read once, here: built after the Slack composition, so each is a getter, and one that is not there yet is logged. */
  agentTerminals: () => SlackAgentTerminals | null
  acp: () => SlackAcpSessions | null
  log(m: string): void
}): HostSlackAgentSessions {
  const log = (m: string): void => {
    try {
      d.log(m)
    } catch {
      /* nowhere to say it */
    }
  }
  /** A listener here runs inside a manager's signal: it never throws into it. */
  const safe = (what: string, fn: () => void): void => {
    try {
      fn()
    } catch (err) {
      log(`slack agent sessions: ${what} failed: ${String(err)}`)
    }
  }
  const read = <T>(what: string, get: () => T | null): T | null => {
    try {
      return get()
    } catch (err) {
      log(`slack agent sessions: the ${what} could not be read: ${String(err)}`)
      return null
    }
  }
  const terminals = read('agent terminals', d.agentTerminals)
  const acp = read('agent chats', d.acp)
  let disposed = false
  /** Which manager holds each session followed here, for its thread's record. */
  const kinds = new Map<string, 'terminal' | 'chat'>()
  /** The title each session followed here was last given the notifier, so a rename moves it once. */
  const titles = new Map<string, string>()
  /** Told ended while the notifier still holds them for the end's delay: a start again inside it is followed anew. */
  const ending = new Set<string>()
  /** Each followed agent chat's last status, for its working→idle edge. */
  const chatStatus = new Map<string, 'idle' | 'working' | 'waiting'>()
  /** The turn ends of agent terminals waiting for their answer, by session; each timer is its own turn end's. */
  const waits = new Map<string, Set<ReturnType<typeof setTimeout>>>()
  /** Bumped at a session's end, so a turn end whose read was under way then posts nothing. */
  const generation = new Map<string, number>()
  const cancelWaits = (id: string): void => {
    generation.set(id, (generation.get(id) ?? 0) + 1)
    for (const t of waits.get(id) ?? []) clearTimeout(t)
    waits.delete(id)
  }

  const followed = (id: string): boolean => d.notifier.isAgent(id) && !ending.has(id)
  const follow = (id: string, kind: 'terminal' | 'chat', title: string, cwd: string, thread: NotedThread | null): void => {
    kinds.set(id, kind)
    ending.delete(id)
    titles.set(id, title)
    d.notifier.registerAgent({ id, title, cwd }, { thread })
  }
  /** A followed session's thread title, moved when the name a person gave it changed. */
  const retitle = (id: string, title: string): void => {
    if (!followed(id) || titles.get(id) === title) return
    titles.set(id, title)
    d.notifier.rename(id, title)
  }
  const terminalTitle = (r: HostSession): string => r.customTitle || r.title || r.agent?.name || r.id
  const chatTitle = (r: AcpSessionRecord): string => r.customTitle || r.title || r.agent.name || r.id
  const followTerminal = (r: HostSession): boolean => {
    if (!r.alive || r.slack !== true) return false
    follow(r.id, 'terminal', terminalTitle(r), r.cwd ?? '', r.slackThread ?? null)
    return true
  }
  /** Followed already, or now when its manager lists it running with Slack. */
  const terminalFollowed = (id: string): boolean => {
    if (followed(id)) return true
    const row = terminals?.list().find((r) => r.id === id)
    return row !== undefined && followTerminal(row)
  }
  /** Followed already, or now when its record says Slack. Asked on a status signal, which a closed session never sends. */
  const chatFollowed = (id: string): boolean => {
    if (followed(id)) return true
    const r = acp?.recordOf(id) ?? null
    if (r === null || r.slack !== true) return false
    follow(id, 'chat', chatTitle(r), r.cwd, r.slackThread ?? null)
    return true
  }
  const ended = (id: string): void => {
    cancelWaits(id)
    titles.delete(id)
    if (!followed(id)) return
    ending.add(id)
    d.notifier.onAgentEnded(id)
  }
  /** Its last answer, read once from the journal; a read that fails still posts the turn's end, with no excerpt. */
  const chatTurnDone = async (a: SlackAcpSessions, id: string): Promise<void> => {
    let excerpt: string | null = null
    try {
      const last = (await a.chatTurns(id, 1)).at(-1)
      if (last?.role === 'assistant' && last.text.trim() !== '') excerpt = last.text.trim()
    } catch (err) {
      log(`slack agent sessions: the last answer of ${id} could not be read: ${String(err)}`)
    }
    if (!disposed) safe('a turn end', () => d.notifier.onAgentTurnDone(id, excerpt))
  }
  /** An agent terminal's turn end, posted once its answer had time to be written, with its last answer read once; a read that
   *  fails still posts it, with no excerpt. A session that ends, or this feed's end, during the wait or the read posts none. */
  const terminalTurnDone = (t: SlackAgentTerminals, id: string): void => {
    const gen = generation.get(id) ?? 0
    const timer = setTimeout(() => {
      const mine = waits.get(id)
      mine?.delete(timer)
      if (mine?.size === 0) waits.delete(id)
      void (async () => {
        let excerpt: string | null = null
        try {
          excerpt = (await t.lastAnswer(id))?.trim() || null
        } catch (err) {
          log(`slack agent sessions: the last answer of ${id} could not be read: ${String(err)}`)
        }
        if (!disposed && (generation.get(id) ?? 0) === gen) safe('a turn end', () => d.notifier.onAgentTurnDone(id, excerpt))
      })()
    }, TURN_ANSWER_DELAY_MS)
    const mine = waits.get(id) ?? new Set()
    mine.add(timer)
    waits.set(id, mine)
  }

  const offTerminals =
    terminals?.subscribe((id, s) => {
      if (disposed) return
      safe(`a signal of ${id}`, () => {
        if (!s.alive) return ended(id)
        if (!terminalFollowed(id)) return
        const row = terminals?.list().find((r) => r.id === id)
        if (row !== undefined) retitle(id, terminalTitle(row))
        if (!s.notify) return
        if (s.prompt !== null) d.notifier.onAgentNeedsYou(id)
        // With no transport (the app holds Slack, or Slack is off) nothing would be posted: no wait, and no copy of the
        // agent's store for a quote nobody reads
        else if (terminals !== null && d.notifier.hasTransport()) terminalTurnDone(terminals, id)
      })
    }) ?? null
  const offAcp =
    acp?.subscribe((id, s) => {
      if (disposed) return
      safe(`a signal of ${id}`, () => {
        if (s.type === 'ended') {
          chatStatus.delete(id)
          return ended(id)
        }
        if (!chatFollowed(id)) return
        const r = acp.recordOf(id)
        if (r !== null) retitle(id, chatTitle(r))
        const before = chatStatus.get(id)
        chatStatus.set(id, s.status)
        // A card's wait told again (a rename's repeat) is the card already told of
        if (s.status === 'waiting' && s.prompt === 'permission' && before !== 'waiting') d.notifier.onAgentNeedsYou(id)
        else if (before === 'working' && s.status === 'idle') void chatTurnDone(acp, id)
      })
    }) ?? null

  const reconcile = (): void => {
    if (disposed) return
    for (const r of terminals?.list() ?? []) if (!followed(r.id)) safe(`following ${r.id}`, () => followTerminal(r))
    // A chat told ended may still be listed (its process outlives the lifecycle's end): following it anew here would
    // drop the pending end post. A real start again comes through its status signal, which clears `ending`.
    for (const { id } of acp?.live() ?? []) if (!ending.has(id)) safe(`following ${id}`, () => chatFollowed(id))
  }
  safe('the start', () => reconcile())

  return {
    reconcile: () => safe('reconcile', reconcile),
    noteThread: (id, t) => {
      const kind = kinds.get(id)
      if (kind === undefined) return false
      safe(`noting the thread of ${id}`, () => (kind === 'terminal' ? terminals?.setSlackThread(id, t) : acp?.setSlackThread(id, t)))
      return true
    },
    dispose: () => {
      disposed = true
      for (const id of [...waits.keys()]) cancelWaits(id)
      offTerminals?.()
      offAcp?.()
    }
  }
}
