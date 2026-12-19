// A past conversation of a registered agent opened by a new session of it: in its own terminal
// (release step 6, host/agentTerminals.ts) or in a chat (round 3, R10, host/acpSessions.ts). Both starts refuse the same
// things with the same codes, so the checks live here once.
import { opencodeMajor } from '../core/agentTerminals/launch'
import type { AgentHistoryStore } from '../core/agentHistory/types'
import { presetOf, type ExternalReviewer, type PresetKey } from '../core/settings/externalReviewers'

export type ConversationRefusal = Error & { code: string; agent?: string; details?: Record<string, unknown> }

function refusal(message: string, code: string, agent?: string, details?: Record<string, unknown>): ConversationRefusal {
  return Object.assign(new Error(message), { code, ...(agent !== undefined ? { agent } : {}), ...(details !== undefined ? { details } : {}) })
}

/** Which agent each store's conversations are of. */
const AGENT_OF_STORE: Record<AgentHistoryStore, PresetKey> = {
  agy: 'antigravity',
  copilot: 'copilot',
  'grok-v1': 'grok',
  'grok-v2': 'grok',
  kimi: 'kimi',
  qwen: 'qwen',
  pi: 'pi',
  dsh: 'deepseek-harness',
  hermes: 'hermes',
  'opencode-v1': 'opencode',
  'opencode-v2': 'opencode'
}
/** The stores an agent of 2.x keeps its own in, beside the ones its 1.x did. */
const SECOND_STORES: ReadonlySet<AgentHistoryStore> = new Set(['opencode-v2', 'grok-v2'])

/** A past conversation's store against the agent alone, with no version read: an agent opens only its own stores. Throws CONVERSATION_AGENT_MISMATCH naming the agent. A chat's
 *  start on a conversation checks it first (round 3 fix round, H6), where an agent terminal's start refuses an agent it
 *  opens no terminal for. */
export function checkConversationAgent(reg: ExternalReviewer, store: AgentHistoryStore): void {
  if (presetOf(reg) !== AGENT_OF_STORE[store])
    throw refusal(`${reg.name} cannot open a conversation from the ${store} store: it belongs to another agent`, 'CONVERSATION_AGENT_MISMATCH', reg.name)
}

/** A past conversation's store against the agent and its version (release step 6): the agent as checkConversationAgent
 *  checks it, then an OpenCode or Grok Build of 1.x opens only its '-v1' store and one of 2.x only its '-v2', since each
 *  keeps its sessions where its own version reads them. An unreadable version cannot say which, so nothing is guessed. Throws
 *  CONVERSATION_AGENT_MISMATCH, CONVERSATION_VERSION_UNKNOWN or CONVERSATION_STORE_MISMATCH (`details`: the store and the
 *  agent's major), each naming the agent. */
export function checkConversationStore(reg: ExternalReviewer, store: AgentHistoryStore, version: string | null): void {
  checkConversationAgent(reg, store)
  if (store !== 'opencode-v1' && store !== 'grok-v1' && !SECOND_STORES.has(store)) return
  const major = opencodeMajor(version)
  if (major === null)
    throw refusal(`${reg.name}'s version could not be read, so it cannot be told whether it opens a conversation from the ${store} store`, 'CONVERSATION_VERSION_UNKNOWN', reg.name)
  if (SECOND_STORES.has(store) !== (major >= 2))
    throw refusal(`${reg.name} ${version ?? ''} cannot open a conversation from the ${store} store`, 'CONVERSATION_STORE_MISMATCH', reg.name, { store, agentMajor: major })
}

/** A conversation is continued where it is open (release step 6): a second agent process on it would be a second writer
 *  in the agent's own store, which none of these agents was ever seen to handle. `holder` is the session of this Host
 *  that holds it, an agent terminal or an agent chat. */
export const conversationOpen = (conversationId: string, holder: string): ConversationRefusal =>
  refusal(`conversation ${conversationId} is open in session ${holder} on this Host: continue it there`, 'CONVERSATION_OPEN', undefined, { sessionId: holder })
