// The status bar on an Antigravity or OpenCode tab (release step 7, Task 3), terminal (`agt_`) or chat (`acp_`): the items
// the bar shows of a Claude tab, item for item. Its account item is the agent's badge, where a Claude tab's account dot
// is, and its registration label. Its title follows the tab's naming rule (Task 2). The chips are only the ones the
// Host's facts say the agent fills: Context and weekly, from agy's statusLine. There is no 5-hour chip, because
// Antigravity has no 5-hour bucket. OpenCode and a chat get no chips. The session count keeps its old words while no
// agent tab is open. Node-free.
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { SessionUsage } from '../../../core/types'
import { acpTabTitle, type AcpTabRef } from './acpSessions'
import type { AgentTerminalTab } from './agentTerminals'
import { modelLineOf } from './modelProfilesText'
import type { RemoteFacts } from './remoteSessions'

type Words = (key: MessageKey, params?: MessageParams) => string

/** host/sessionFacts.ts `SessionFacts` as `sessions-facts` carries it (the renderer cannot import the Host's module, which
 *  is node's): a session's facts, its usage, and the source of each (core/orchestration/command.ts `SessionSources`). */
export interface SessionFacts extends Omit<RemoteFacts, 'usage'> {
  usage: SessionUsage | null
  sources: {
    status: string
    prompt: string
    usage: 'statusline' | 'rollout' | 'chat' | 'agent-statusline' | 'none'
    conversation: string
  }
}

/** The bar's session count: the Claude and Codex sessions, and the agent tabs open (`agt_` and `acp_`). With no agent tab
 *  open these are the same words as before this step. */
export function sessionCountText(t: Words, claudeCodex: number, agents: number): string {
  if (agents === 0) return t('session.statusbar.count', { count: claudeCodex })
  return t('session.statusbar.countWithAgents', { count: claudeCodex + agents, agents })
}

/** Whether an agent tab shows usage chips: only where the Host says agy's statusLine fills its usage (an Antigravity
 *  terminal). Hidden, with no word said, for OpenCode, a chat session, and before any facts are read. */
export function agentChipsShown(facts: SessionFacts | null): boolean {
  return facts?.sources?.usage === 'agent-statusline'
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A `sessions-facts` answer's facts. Null for a refusal, a failed call, or an answer that does not say where its facts
 *  came from. */
export function sessionFactsOf(r: { status: number; body: unknown }): SessionFacts | null {
  return r.status === 200 && isRecord(r.body) && isRecord(r.body.sources) ? (r.body as unknown as SessionFacts) : null
}

export type AgentBadgeKind = 'antigravity' | 'opencode' | 'custom'

/** The catalog ids (core/agents/catalog.ts) that have a mark of their own. */
const BADGE_OF_CATALOG: Readonly<Record<string, AgentBadgeKind>> = { 'google-antigravity': 'antigravity', opencode: 'opencode' }

/** The badge of the agent a row names by its catalog id (`agent.id`): its own mark, or the bot for any other agent. Null
 *  while the agent is not known. */
export function agentBadgeKindOf(catalogId: string | null | undefined): AgentBadgeKind | null {
  if (!catalogId) return null
  return BADGE_OF_CATALOG[catalogId] ?? 'custom'
}

/** What the bar shows of an agent tab, item for item as it shows a Claude tab's. */
export interface AgentBar {
  /** The session, which its facts are read for. */
  id: string
  /** The folder its calls go through (one main allows). */
  route: string
  /** Drawn where a Claude tab's account dot is. Null while a chat tab's agent is not yet known. */
  badge: AgentBadgeKind | null
  /** Its registration's label, as New Session's account list and its tab name it. */
  account: string
  /** The name the person gave the session alone, else the session's own title (Task 2). */
  title: string
  /** The session's folder. */
  cwd: string
  /** The session runs without permission checks: the bar draws one more item. Absent otherwise. */
  skipsChecks?: true
  /** The provider and model of the profile the session runs on, as 'Ollama · gpt-oss:20b': the bar draws one more item. Absent otherwise. */
  model?: string
}

/** The bar of the agent tab on screen, a terminal or a chat one; null for none. The title follows the tab's rule with the
 *  agent's label left out, because the account item already shows it. */
export function agentBarOf(o: { terminal?: AgentTerminalTab | null; chat?: AcpTabRef | null }, t: Words): AgentBar | null {
  const term = o.terminal
  if (term) {
    return {
      id: term.sessionId,
      route: term.route,
      badge: term.preset,
      account: t('session.pick.agentAccount', { name: term.name }),
      title: acpTabTitle({ title: term.title, agentName: null, customTitle: term.customTitle }),
      cwd: term.cwd,
      ...(term.skipsChecks === true ? { skipsChecks: true as const } : {}),
      ...(term.model ? { model: modelLineOf(term.model) } : {})
    }
  }
  const chat = o.chat
  if (chat) {
    return {
      id: chat.id,
      route: chat.route,
      badge: agentBadgeKindOf(chat.agentId),
      account: chat.agentName === null ? '' : t('session.pick.agentAccount', { name: chat.agentName }),
      title: acpTabTitle({ title: chat.title, agentName: null, customTitle: chat.customTitle }),
      cwd: chat.cwd,
      ...(chat.skipsChecks === true ? { skipsChecks: true as const } : {}),
      ...(chat.model ? { model: modelLineOf(chat.model) } : {})
    }
  }
  return null
}
