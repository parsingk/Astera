import type { TranscriptMessage } from '../types'

export type AgentHistoryKind = 'antigravity' | 'opencode'
/** Which store a conversation came from: the version of the agent's own format decides how it can be read and continued. */
export type AgentHistoryStore = 'agy' | 'opencode-v1' | 'opencode-v2'

export interface AgentConversation {
  kind: AgentHistoryKind
  store: AgentHistoryStore
  id: string
  title: string
  folder: string
  /** ISO time of the conversation's last change. */
  updatedAt: string
  steps?: number
}

export interface AgentTranscript {
  messages: TranscriptMessage[]
  /** True when older messages were left out to stay within the asked count. */
  truncated: boolean
}
