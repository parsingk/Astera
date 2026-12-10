// The agent terminal sessions' state, to the app (S5b Task 8). The manager (agentTerminals.ts) tells each change of a
// session's state; this hands it to every app that holds agent terminals, as `agent-terminal-state`, and tells such an
// app, right after its hello, where every session stands now. The app forwards it to its renderer (the tab's spinner and
// mark) and to its attention verdict, from which the desktop notification fires when `notify` says so.
//
// Only to the apps whose hello yields `agent-terminals`: an older app holds none of these sessions (the Host never shows
// it their ptys, ptyHost.ts) and has no reader for the message.
import { HOST_YIELD_AGENT_TERMINALS, type HostMessage } from '../core/host/protocol'
import type { AgentTerminalSignal, AgentTerminalsPort } from '../core/orchestration/command'

export interface AgentTerminalPush {
  /** An app has just proved it is the app, or said hello again (server.ts `onAppGreeted`): when it yields
   *  `agent-terminals`, it is sent where each session the manager lists stands, live or ended, none as a notification. */
  greeted(send: (m: HostMessage) => void, yields: ReadonlySet<string>): void
  dispose(): void
}

const holdsAgents = (y: ReadonlySet<string>): boolean => y.has(HOST_YIELD_AGENT_TERMINALS)

const stateMessage = (id: string, s: AgentTerminalSignal): HostMessage => ({
  t: 'agent-terminal-state',
  id,
  state: s.state,
  prompt: s.prompt,
  alive: s.alive,
  ...(s.title !== undefined ? { title: s.title } : {}),
  notify: s.notify
})

export function attachAgentTerminalPush(d: {
  terminals: Pick<AgentTerminalsPort, 'subscribe' | 'list' | 'turnOf'>
  /** server.ts `broadcast`: `to` filters by each app's hello. */
  broadcast(m: HostMessage, to: (yields: ReadonlySet<string>, features: ReadonlySet<string>) => boolean): void
  log?(m: string): void
}): AgentTerminalPush {
  const off = d.terminals.subscribe((id, s) => {
    // Inside the manager's own report: a push that cannot go out must not cost the session its state.
    try {
      d.broadcast(stateMessage(id, s), holdsAgents)
    } catch (err) {
      d.log?.(`agent-terminal-state broadcast failed session=${id}: ${String(err)}`)
    }
  })
  return {
    greeted: (send, yields) => {
      if (!holdsAgents(yields)) return
      for (const row of d.terminals.list()) {
        const turn = d.terminals.turnOf(row.id)
        if (turn) send(stateMessage(row.id, { ...turn, notify: false }))
      }
    },
    dispose: off
  }
}
