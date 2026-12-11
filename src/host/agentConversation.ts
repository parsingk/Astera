// A past conversation of Antigravity or OpenCode opened by a new session of a registered agent: in its own terminal
// (release step 6, host/agentTerminals.ts) or in a chat (round 3, R10, host/acpSessions.ts). Both starts refuse the same
// things with the same codes, so the checks live here once.
import { opencodeMajor } from '../core/agentTerminals/launch'
import type { AgentHistoryStore } from '../core/agentHistory/types'
import { presetOf, type ExternalReviewer } from '../core/settings/externalReviewers'

export type ConversationRefusal = Error & { code: string; agent?: string; details?: Record<string, unknown> }

function refusal(message: string, code: string, agent?: string, details?: Record<string, unknown>): ConversationRefusal {
  return Object.assign(new Error(message), { code, ...(agent !== undefined ? { agent } : {}), ...(details !== undefined ? { details } : {}) })
}

/** A past conversation's store against the agent and its version (release step 6): Antigravity opens only 'agy', and
 *  OpenCode 1.x only 'opencode-v1' and 2.x only 'opencode-v2', since each keeps its sessions where its own version reads
 *  them; any other agent opens none of them. An unreadable OpenCode version cannot say which, so nothing is guessed.
 *  Throws CONVERSATION_AGENT_MISMATCH, CONVERSATION_VERSION_UNKNOWN or CONVERSATION_STORE_MISMATCH (`details`: the store
 *  and the agent's major), each naming the agent. */
export function checkConversationStore(reg: ExternalReviewer, store: AgentHistoryStore, version: string | null): void {
  const preset = presetOf(reg)
  const isOpencode = preset === 'opencode'
  if ((preset !== 'antigravity' && !isOpencode) || (isOpencode ? store === 'agy' : store !== 'agy'))
    throw refusal(`${reg.name} cannot open a conversation from the ${store} store: it belongs to another agent`, 'CONVERSATION_AGENT_MISMATCH', reg.name)
  if (!isOpencode) return
  const major = opencodeMajor(version)
  if (major === null)
    throw refusal(`${reg.name}'s version could not be read, so it cannot be told whether it opens a conversation from the ${store} store`, 'CONVERSATION_VERSION_UNKNOWN', reg.name)
  if ((store === 'opencode-v2') !== (major >= 2))
    throw refusal(`${reg.name} ${version ?? ''} cannot open a conversation from the ${store} store`, 'CONVERSATION_STORE_MISMATCH', reg.name, { store, agentMajor: major })
}

/** A conversation is continued where it is open (release step 6): a second agent process on it would be a second writer
 *  in the agent's own store, which neither agy nor OpenCode was ever seen to handle. `holder` is the session of this Host
 *  that holds it, an agent terminal or an agent chat. */
export const conversationOpen = (conversationId: string, holder: string): ConversationRefusal =>
  refusal(`conversation ${conversationId} is open in session ${holder} on this Host: continue it there`, 'CONVERSATION_OPEN', undefined, { sessionId: holder })
