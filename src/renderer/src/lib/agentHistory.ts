// The history panel's side of an Antigravity or OpenCode conversation: whose it is, which registrations can continue it, and
// the start that opens it again as a new terminal tab (from the resume window a Claude/Codex row opens too).
import type { HistoryEntry, Provider } from '../../../core/types'
import type { Message, MessageKey } from '../../../core/i18n'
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
 *  registrations are still being read. A registration whose program is not there (`missing`) is never continued on, and a
 *  refusal a retry cannot change (`final`, refusalIsFinal) holds the button until another registration is picked. */
export function continueDialogState(
  s: {
    folderExists: boolean | null
    choices: { id: string; missing?: boolean }[] | null
    chosenId: string
    starting: boolean
    refusal: { text: string; final: boolean } | null
    loadError: string | null
  },
  t: (key: 'history.agent.folderMissing' | 'history.agent.none' | 'history.agent.loadFailed') => string
): { notice: string | null; accountNotice: string | null; canOpen: boolean } {
  const notice = s.refusal?.text ?? (s.folderExists === false ? t('history.agent.folderMissing') : null)
  const accountNotice = s.loadError !== null ? t('history.agent.loadFailed') : s.choices !== null && s.choices.length === 0 ? t('history.agent.none') : null
  const chosen = s.choices?.some((c) => c.id === s.chosenId && c.missing !== true) === true
  return { notice, accountNotice, canOpen: chosen && s.folderExists === true && !s.starting && s.refusal?.final !== true }
}

/** Refusals of a start on a past conversation that the same registration gets again however often it is asked (review I1):
 *  its store or major against the conversation's, a version that could not be read (the Host has read it again afresh by
 *  then), another agent's conversation, a registration that opens no terminal or is gone, Enforce and a sandboxed caller.
 *  What can change stays retryable: a running session holding the conversation (CONVERSATION_OPEN), a busy or lost Host, a
 *  folder, a sign-in, a start that failed. */
const FINAL_REFUSALS: ReadonlySet<MessageKey> = new Set<MessageKey>([
  'history.agent.storeMismatch',
  'history.agent.storeMismatchNoMajor',
  'history.agent.versionUnknown',
  'history.agent.otherAgent',
  'agentTerminal.unsupportedAgent',
  'session.spawn.enforce.agentTerminal',
  'session.spawn.sandbox.agentTerminal',
  'acp.session.notFound'
])

/** Whether a refusal of the resume window's start holds its confirm button: one a retry on the same registration cannot
 *  change. A version older than Astera starts (UNSUPPORTED_VERSION) is one too. */
export function refusalIsFinal(m: Message): boolean {
  if (FINAL_REFUSALS.has(m.key)) return true
  return m.key === 'session.spawn.agentFailed' && m.params?.code === 'UNSUPPORTED_VERSION'
}

/** The registration the window continues on once its registrations are read: the one picked while it is listed and its
 *  program is there, else the first whose program is there (as New Session never picks a missing one), else none. */
export function agentPickAfterLoad(cur: string, choices: readonly { id: string; missing?: boolean }[]): string {
  const ok = choices.filter((c) => c.missing !== true)
  return ok.some((c) => c.id === cur) ? cur : (ok[0]?.id ?? '')
}

/** The schedule rows' hint in the resume window: New Session's agent hint for an agent's conversation (its schedule waits
 *  while the agent works), the window's own otherwise. */
export function resumeScheduleHintKey(entry: HistoryEntry): 'session.new.schedHintAgent' | undefined {
  return entry.agent ? 'session.new.schedHintAgent' : undefined
}
