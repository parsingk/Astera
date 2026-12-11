// The history panel's side of an Antigravity or OpenCode conversation: whose it is, which registrations can continue it, and
// the start that opens it again as a new terminal tab (from the resume window a Claude/Codex row opens too).
import type { HistoryEntry, Provider } from '../../../core/types'
import type { Message } from '../../../core/i18n'
import type { AcpCall } from './acpSessions'
import { createAgentTerminalArgs, sendAgentTerminalCreate, type AgentTerminalTab } from './agentTerminals'

const AGENT_LABEL = { antigravity: 'Antigravity', opencode: 'OpenCode' } as const

/** Whose words a transcript's assistant turns are: the agent's name for an agent row, else Codex or Claude. */
export function assistantLabel(entry: HistoryEntry, provider: Provider | undefined): string {
  if (entry.agent) return AGENT_LABEL[entry.agent.kind]
  return provider === 'codex' ? 'Codex' : 'Claude'
}

/** The registrations that can continue the entry's conversation: those of its agent, none for a row that is not an agent's. */
export function agentChoices<T extends { id: string; preset?: string; name: string }>(entry: HistoryEntry, registrations: T[]): T[] {
  const kind = entry.agent?.kind
  return kind === undefined ? [] : registrations.filter((r) => r.preset === kind)
}

/** `sessions-create` for a history resume of an agent's conversation: a new terminal in the conversation's folder, on the
 *  conversation. Slack is asked for as New Session's agent terminal start asks: only when its box is ticked. */
export function continueArgs(entry: HistoryEntry, f: { agentId: string; bypassPermissions: boolean; slack?: boolean }): Record<string, unknown> {
  if (!entry.agent) throw new Error('not an agent conversation')
  return createAgentTerminalArgs({ agentId: f.agentId, cwd: entry.projectPath, title: '', slack: f.slack, bypassPermissions: f.bypassPermissions, conversation: entry.sessionId, conversationStore: entry.agent.store })
}

/** The resume through the folder's call: the new terminal's tab, or the refusal in the app's words. */
export function continueConversation(
  call: AcpCall,
  entry: HistoryEntry,
  f: { agentId: string; agentName: string; bypassPermissions: boolean; slack?: boolean }
): Promise<{ tab: AgentTerminalTab } | { refusal: Message }> {
  return sendAgentTerminalCreate(call, continueArgs(entry, f), { cwd: entry.projectPath, agentName: f.agentName })
}

/** What the resume window says for an agent's conversation and whether its confirm button works. `notice`, above the
 *  buttons: a refusal first, then a folder that is gone. `accountNotice`, in the account row in place of its list (as the
 *  window says no logged-in account): registrations that could not be read (`loadError`; never "none registered", which
 *  would be false), then no registration of the agent. Nothing is said, and nothing starts, while the folder or the
 *  registrations are still being read. */
export function continueDialogState(
  s: { folderExists: boolean | null; choices: { id: string }[] | null; chosenId: string; starting: boolean; refusal: string | null; loadError: string | null },
  t: (key: 'history.agent.folderMissing' | 'history.agent.none' | 'history.agent.loadFailed') => string
): { notice: string | null; accountNotice: string | null; canOpen: boolean } {
  const notice = s.refusal ?? (s.folderExists === false ? t('history.agent.folderMissing') : null)
  const accountNotice = s.loadError !== null ? t('history.agent.loadFailed') : s.choices !== null && s.choices.length === 0 ? t('history.agent.none') : null
  const chosen = s.choices?.some((c) => c.id === s.chosenId) === true
  return { notice, accountNotice, canOpen: chosen && s.folderExists === true && !s.starting }
}
