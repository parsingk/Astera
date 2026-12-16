// The agent terminal sessions' state, to the app (S5b Task 8). The manager (agentTerminals.ts) tells each change of a
// session's state; this hands it to every app that holds agent terminals, as `agent-terminal-state`, and tells such an
// app, right after its hello, where every session stands now. The app forwards it to its renderer (the tab's spinner and
// mark) and to its attention verdict, from which the desktop notification fires when `notify` says so.
//
// Only to the apps whose hello yields `agent-terminals`: an older app holds none of these sessions (the Host never shows
// it their ptys, ptyHost.ts) and has no reader for the message.
import { isAgentHistoryKind } from '../core/agentHistory/types'
import { HOST_YIELD_AGENT_TERMINALS, type HostMessage } from '../core/host/protocol'
import type { AgentTerminalSignal, AgentTerminalsPort, HostSession } from '../core/orchestration/command'

export interface AgentTerminalPush {
  /** An app has just proved it is the app, or said hello again (server.ts `onAppGreeted`): when it yields
   *  `agent-terminals`, it is sent where each session the manager lists stands, live or ended, none as a notification. */
  greeted(send: (m: HostMessage) => void, yields: ReadonlySet<string>): void
  dispose(): void
}

const holdsAgents = (y: ReadonlySet<string>): boolean => y.has(HOST_YIELD_AGENT_TERMINALS)

/** The catalog id of OpenCode, the one agent a model profile runs (core/agents/catalog.ts). */
const OPENCODE = 'opencode'

/** `row` is the session's row as the manager lists it: its agent's name, folder and Slack choice ride along, none for a session the manager no longer lists, and an OpenCode session's model profile (null for none), so the app's tab follows a resume made anywhere (Task 12 real run). `rec` is its record: the conversation (once it has one), the agent's kind, and the name a person gave it (release step 7), null for none, so a clear is told too. */
const stateMessage = (id: string, s: AgentTerminalSignal, row?: HostSession, rec?: { preset?: string; conversationId?: string; customTitle?: string }): HostMessage => ({
  t: 'agent-terminal-state',
  id,
  state: s.state,
  prompt: s.prompt,
  alive: s.alive,
  ...(s.title !== undefined ? { title: s.title } : {}),
  ...(row !== undefined
    ? {
        ...(row.agent !== undefined ? { name: row.agent.name } : {}),
        ...(row.cwd !== null ? { cwd: row.cwd } : {}),
        slack: row.slack === true,
        ...(row.agent?.id === OPENCODE ? { model: row.model ?? null } : {})
      }
    : {}),
  ...(rec?.conversationId ? { conversationId: rec.conversationId } : {}),
  ...(isAgentHistoryKind(rec?.preset) ? { agentKind: rec.preset } : {}),
  ...(rec !== undefined ? { customTitle: typeof rec.customTitle === 'string' && rec.customTitle !== '' ? rec.customTitle : null } : {}),
  notify: s.notify
})

export function attachAgentTerminalPush(d: {
  terminals: Pick<AgentTerminalsPort, 'subscribe' | 'list' | 'turnOf' | 'record'>
  /** server.ts `broadcast`: `to` filters by each app's hello. */
  broadcast(m: HostMessage, to: (yields: ReadonlySet<string>, features: ReadonlySet<string>) => boolean): void
  log?(m: string): void
}): AgentTerminalPush {
  const off = d.terminals.subscribe((id, s) => {
    // Inside the manager's own report: a push that cannot go out must not cost the session its state.
    try {
      d.broadcast(stateMessage(id, s, d.terminals.list().find((r) => r.id === id), d.terminals.record(id)), holdsAgents)
    } catch (err) {
      d.log?.(`agent-terminal-state broadcast failed session=${id}: ${String(err)}`)
    }
  })
  return {
    greeted: (send, yields) => {
      if (!holdsAgents(yields)) return
      for (const row of d.terminals.list()) {
        const turn = d.terminals.turnOf(row.id)
        if (turn) send(stateMessage(row.id, { ...turn, notify: false }, row, d.terminals.record(row.id)))
      }
    },
    dispose: off
  }
}
