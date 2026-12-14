// The door the dispatch loop sends a chat coordinator its news through (core/orchestration/chatNews.ts, ACP chat
// coordinator Task 5). A turn goes in by the Host's one input path (AgentInput), which refuses unless the chat is ready, so a
// permission card can never be answered by it; and the chat's own conversation is where the loop looks to see that a batch
// was already carried (a restart between the send and its ack), by the marker the turn holds.
import { isAcpSessionId } from '../core/acpSessions/ids'
import type { AgentInput } from '../core/sessions/agentInput'
import type { DispatchLoopContext } from '../core/orchestration/exec/dispatchLoop'
import type { AcpSessionManager } from './acpSessions'

/** How many of the chat's last turns are read for the marker: the news turn is the last or one just before it. */
const CARRIED_LOOK_BACK = 8

export function chatNewsPort(d: {
  acp: () => Pick<AcpSessionManager, 'has' | 'chatTurns'> | null
  input: () => AgentInput
}): NonNullable<DispatchLoopContext['chat']> {
  return {
    isChat: (id) => isAcpSessionId(id) && (d.acp()?.has(id) ?? false),
    send: async (id, text) => {
      const r = await d.input().deliver(id, text, 'news')
      if (r.ok) return 'sent'
      if (r.code === 'NOT_FOUND') return 'gone'
      if (r.code === 'ENDED') return 'ended'
      return 'busy'
    },
    carried: async (id, marker) => {
      const turns = (await d.acp()?.chatTurns(id, CARRIED_LOOK_BACK)) ?? []
      return turns.some((t) => t.role === 'user' && t.text.includes(marker))
    }
  }
}
