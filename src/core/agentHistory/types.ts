import type { TranscriptMessage } from '../types'

export const AGENT_HISTORY_KINDS = ['antigravity', 'copilot', 'grok', 'kimi', 'qwen', 'pi', 'deepseek-harness', 'hermes', 'opencode'] as const
export type AgentHistoryKind = (typeof AGENT_HISTORY_KINDS)[number]
export const isAgentHistoryKind = (v: unknown): v is AgentHistoryKind => (AGENT_HISTORY_KINDS as readonly unknown[]).includes(v)
/** Which store a conversation came from: the version of the agent's own format decides how it can be read and continued. */
export const AGENT_HISTORY_STORES = ['agy', 'copilot', 'grok-v1', 'grok-v2', 'kimi', 'qwen', 'pi', 'dsh', 'hermes', 'opencode-v1', 'opencode-v2'] as const
export type AgentHistoryStore = (typeof AGENT_HISTORY_STORES)[number]

export interface AgentConversation {
  kind: AgentHistoryKind
  store: AgentHistoryStore
  id: string
  title: string
  folder: string
  /** ISO time of the conversation's last change. */
  updatedAt: string
  /** ISO time it began, where the store says (DeepSeek Harness, Hermes Agent). */
  createdAt?: string
  /** What opened it, where the store keeps both kinds (Hermes Agent: its TUI, or an ACP chat). */
  openedIn?: 'terminal' | 'chat'
  steps?: number
}

export interface AgentTranscript {
  messages: TranscriptMessage[]
  /** True when older messages were left out to stay within the asked count. */
  truncated: boolean
}
