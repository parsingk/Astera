// The history panel's side of an Antigravity or OpenCode conversation: whose it is, which registrations can continue it, and
// the start that opens it again as a new terminal tab or, since round 3 (R10), a new chat tab (from the resume window a
// Claude/Codex row opens too).
import type { HistoryEntry, Provider, SessionKind } from '../../../core/types'
import type { Message, MessageKey } from '../../../core/i18n'
import { acpRefusalMessage, acpRowsOf, acpTabOf, createAgentSessionArgs, type AcpCall, type AcpTabRef } from './acpSessions'
import { createAgentTerminalArgs, sendAgentTerminalCreate, type AgentTerminalTab } from './agentTerminals'
import { agentTerminalCodeMessage } from './spawnErrors'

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

/** `sessions-create` for 대화 of a history resume of an agent's conversation (round 3, R10): New Session's agent chat start
 *  (createAgentSessionArgs) in the conversation's folder, under its title, on the conversation. */
export function continueChatArgs(entry: HistoryEntry, f: { agentId: string; bypassPermissions: boolean; slack?: boolean }): Record<string, unknown> {
  if (!entry.agent) throw new Error('not an agent conversation')
  return {
    ...createAgentSessionArgs({ agentId: f.agentId, cwd: entry.projectPath, title: entry.title, prompt: '', slack: f.slack, bypassPermissions: f.bypassPermissions }),
    conversation: entry.sessionId,
    conversationStore: entry.agent.store
  }
}

/** 대화's resume through the folder's call: the new chat session's tab (its calls through the conversation's folder), or the
 *  refusal in the app's words. The conversation's own refusals are said as 터미널's are (agentTerminalCodeMessage); an agent
 *  that offers no way to open a past conversation (a 424 UNSUPPORTED_CAPABILITY) by its name; the rest as New Session's
 *  agent chat start says them (acpRefusalMessage). */
export async function continueChatConversation(
  call: AcpCall,
  entry: HistoryEntry,
  f: { agentId: string; agentName: string; bypassPermissions: boolean; slack?: boolean }
): Promise<{ tab: AcpTabRef } | { refusal: Message }> {
  const r = await call('sessions-create', continueChatArgs(entry, f))
  const [row] = r.status === 200 ? acpRowsOf([r.body]) : []
  if (row) return { tab: acpTabOf(row, entry.projectPath) }
  const b = (r.body ?? {}) as { code?: unknown; agent?: unknown }
  // An agent that offers neither open, or refused this conversation when asked (round 3 fix round, H2): it cannot open it
  // in a chat, whatever a retry does
  if (r.status === 424 && (b.code === 'UNSUPPORTED_CAPABILITY' || b.code === 'CONVERSATION_REFUSED'))
    return { refusal: { key: 'history.agent.chatCannotOpen', params: { agent: typeof b.agent === 'string' && b.agent !== '' ? b.agent : f.agentName } } }
  const conversation = typeof b.code === 'string' && b.code.startsWith('CONVERSATION_') ? agentTerminalCodeMessage(r, f.agentName) : null
  if (conversation !== null) return { refusal: conversation }
  return { refusal: acpRefusalMessage(r, { agent: f.agentName }) }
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
 *  then), another agent's conversation, a registration that opens no terminal or is gone, Enforce and a sandboxed caller;
 *  for 대화 (round 3, R10) an agent that opens no past conversation in a chat, and Enforce and a sandbox for a chat.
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
  'acp.session.notFound',
  'history.agent.chatCannotOpen',
  'session.spawn.enforce.acpAgent',
  'session.spawn.sandbox.acpAgent'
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
 *  while the agent works), its agent chat one under 대화 (round 3, R10), the window's own otherwise. */
export function resumeScheduleHintKey(entry: HistoryEntry, kind: SessionKind): 'session.new.schedHintAgent' | 'session.new.schedHintAgentChat' | undefined {
  if (!entry.agent) return undefined
  return kind === 'chat' ? 'session.new.schedHintAgentChat' : 'session.new.schedHintAgent'
}
