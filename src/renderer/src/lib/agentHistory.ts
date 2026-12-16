// The history panel's side of an Antigravity or OpenCode conversation: whose it is, which registrations can continue it, and
// the start that opens it again as a new terminal tab or, since round 3 (R10), a new chat tab (from the resume window a
// Claude/Codex row opens too). Since release step 7 (Task 6), also the rows of the other kinds that window offers for any
// conversation, and the start of one of them briefed by the conversation's continue memo.
import type { Account, HistoryEntry, Provider, SessionKind } from '../../../core/types'
import type { Message, MessageKey } from '../../../core/i18n'
import { providerOf } from '../../../core/providers/meta'
import { resumeAccountOptions, resumeChatAllowed } from '../../../core/resume'
import { acpRefusalMessage, acpRowsOf, acpTabOf, createAgentSessionArgs, type AcpCall, type AcpTabRef } from './acpSessions'
import { createAgentTerminalArgs, sendAgentTerminalCreate, type AgentTerminalTab } from './agentTerminals'
import type { AgentLimitChoice } from '../../../core/agentTerminals/limitChoice'
import type { PickGroup, PickItem, SessionPick } from './sessionPick'
import { agentTerminalCodeMessage } from './spawnErrors'
import { sendAcceptingModelChange, type ModelChangeConfirm } from './modelProfileChange'

const AGENT_LABEL = { antigravity: 'Antigravity', opencode: 'OpenCode' } as const

/** Whose words a transcript's assistant turns are: the agent's name for an agent row, else Codex or Claude. */
export function assistantLabel(entry: HistoryEntry, provider: Provider | undefined): string {
  if (entry.agent) return AGENT_LABEL[entry.agent.kind]
  return provider === 'codex' ? 'Codex' : 'Claude'
}

/** A registration as the resume window lists it. `home`: the folder of an Antigravity account of its own (agyAccount.ts). */
export interface AgentRegistration { id: string; name: string; preset?: string; home?: string; missing?: boolean; hidden?: boolean }

/** The registrations that can continue the entry's conversation: those of its agent, none for a row that is not an agent's.
 *  An Antigravity conversation is in one account's folder, and only that account's agy finds it. */
export function agentChoices<T extends { id: string; preset?: string; name: string; home?: string }>(entry: HistoryEntry, registrations: T[]): T[] {
  const agent = entry.agent
  return agent === undefined ? [] : registrations.filter((r) => r.preset === agent.kind && r.home === agent.home)
}

/** `sessions-create` for a history resume of an agent's conversation: a new terminal in the conversation's folder, on the
 *  conversation. Slack is asked for as New Session's agent terminal start asks: only when its box is ticked. */
export function continueArgs(entry: HistoryEntry, f: { agentId: string; bypassPermissions: boolean; slack?: boolean; limitResume?: AgentLimitChoice }): Record<string, unknown> {
  if (!entry.agent) throw new Error('not an agent conversation')
  return createAgentTerminalArgs({ agentId: f.agentId, cwd: entry.projectPath, title: '', slack: f.slack, bypassPermissions: f.bypassPermissions, conversation: entry.sessionId, conversationStore: entry.agent.store, limitResume: f.limitResume })
}

/** The resume through the folder's call: the new terminal's tab, or the refusal in the app's words. */
export function continueConversation(
  call: AcpCall,
  entry: HistoryEntry,
  f: { agentId: string; agentName: string; bypassPermissions: boolean; slack?: boolean; limitResume?: AgentLimitChoice },
  confirm?: ModelChangeConfirm
): Promise<{ tab: AgentTerminalTab } | { refusal: Message } | { canceled: true }> {
  const args = continueArgs(entry, f)
  const where = { cwd: entry.projectPath, agentName: f.agentName }
  // A model profile that changed since the conversation was last open is put to the person (modelProfileChange.ts)
  return confirm !== undefined ? sendAgentTerminalCreate(call, args, where, confirm) : sendAgentTerminalCreate(call, args, where)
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
  f: { agentId: string; agentName: string; bypassPermissions: boolean; slack?: boolean },
  confirm?: ModelChangeConfirm
): Promise<{ tab: AcpTabRef } | { refusal: Message } | { canceled: true }> {
  // A model profile that changed since the conversation was last open is put to the person (modelProfileChange.ts): the
  // start goes again accepting it when they agree, and is canceled when they do not
  const r = await sendAcceptingModelChange((extra) => call('sessions-create', { ...continueChatArgs(entry, f), ...extra }), confirm)
  if (r === 'canceled') return { canceled: true }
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
  'session.spawn.sandbox.acpAgent',
  // A continue in another agent with no memo (release step 7, Task 6): the same conversation reads the same again
  'session.resume.nothingToCarry',
  'session.resume.entryGone',
  'session.resume.providerUnknown'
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
 *  while the agent works), its agent chat one under 대화 (round 3, R10), the window's own otherwise. Another kind picked
 *  (release step 7, Task 6): that kind's, an agent's or an account's. */
export function resumeScheduleHintKey(
  entry: HistoryEntry,
  kind: SessionKind,
  other: ContinueTarget | null = null
): 'session.new.schedHintAgent' | 'session.new.schedHintAgentChat' | undefined {
  if (other !== null ? other.pick.kind !== 'agent' : !entry.agent) return undefined
  return kind === 'chat' ? 'session.new.schedHintAgentChat' : 'session.new.schedHintAgent'
}

// Release step 7, Task 6: 세션 이어하기 offers the other agents (the person's option 1; ledger P2, Claude↔Codex included).
// Picking another kind is the person's consent (ruling 7): the new session starts on no past conversation, briefed by the
// continue memo main builds (Task 5) — a Claude or Codex account through the spawn's `continueFrom`, an agent's terminal
// with the memo's one-line pointer as its first prompt, an agent's chat with the memo's text (ruling 8).

/** A row of the resume window's list: a Claude or Codex account, or an Antigravity or OpenCode registration (`missing`:
 *  its program is not there). */
export interface ContinueTarget {
  pick: SessionPick
  kind: 'claude' | 'codex' | 'antigravity' | 'opencode'
  name: string
  missing: boolean
}

/** New Session's order of its groups (sessionPick.ts), custom agents aside: those continue nothing. */
const TARGET_ORDER = ['claude', 'codex', 'antigravity', 'opencode'] as const

const TARGET_LABEL: Record<ContinueTarget['kind'], string> = { claude: 'Claude', codex: 'Codex', ...AGENT_LABEL }

/** The kind's name, as the window's hint says where the conversation goes (session.resume.otherAgent). */
export const continueTargetLabel = (kind: ContinueTarget['kind']): string => TARGET_LABEL[kind]

/** What the resume window offers to continue the entry's conversation on. `same` is today's list for the entry's kind: a
 *  Claude or Codex row's logged-in accounts of its provider, its owner first (resumeAccountOptions), an agent's row's
 *  registrations of its agent, one whose program is not there included (agentChoices). `other` is the logged-in accounts
 *  and the found registrations (shown, their program there) of the other kinds, in New Session's order: Codex accounts and
 *  both agents for a Claude row, Claude accounts and both agents for a Codex row, Claude and Codex accounts and the other
 *  agent for an agent's row. An Antigravity row's `other` starts with the Antigravity accounts that do not hold it. `accounts` are the logged-in registered accounts; `owner` the row's owner when known, a ghost
 *  included, whose provider is a Claude or Codex row's kind (Claude when unknown, as resumeAccountOptions takes it). */
export function continueTargets(
  entry: HistoryEntry,
  accounts: readonly Account[],
  regs: readonly AgentRegistration[],
  owner?: Account
): { same: ContinueTarget[]; other: ContinueTarget[] } {
  const own: ContinueTarget['kind'] = entry.agent?.kind ?? (owner ? providerOf(owner) : 'claude')
  const shown = regs.filter((r) => r.hidden !== true)
  const ofAccount = (a: Account): ContinueTarget => ({ pick: { kind: 'account', id: a.id }, kind: providerOf(a), name: a.label, missing: false })
  const ofAgent = (r: { id: string; name: string; missing?: boolean }, kind: 'antigravity' | 'opencode'): ContinueTarget => ({
    pick: { kind: 'agent', id: r.id },
    kind,
    name: r.name,
    missing: r.missing === true
  })
  const same = entry.agent
    ? agentChoices(entry, shown).map((r) => ofAgent(r, entry.agent!.kind))
    : resumeAccountOptions([...accounts], new Set(accounts.map((a) => a.id)), owner).map(ofAccount)
  const ofKind = (k: 'antigravity' | 'opencode'): ContinueTarget[] => shown.filter((r) => r.preset === k && r.missing !== true).map((r) => ofAgent(r, k))
  const other = TARGET_ORDER.filter((k) => k !== own).flatMap((k) => (k === 'claude' || k === 'codex' ? accounts.filter((a) => providerOf(a) === k).map(ofAccount) : ofKind(k)))
  const otherAccounts = entry.agent ? ofKind(entry.agent.kind).filter((x) => !same.some((s) => s.pick.id === x.pick.id)) : []
  return { same, other: [...otherAccounts, ...other] }
}

/** The resume window's list in New Session's group form (sessionPickOptions draws it): the entry's own kind first, with
 *  the other accounts of that kind, then the other kinds in New Session's order. `nameOf` names a row (the original account's suffix); a registration whose
 *  program is not there cannot be picked. */
export function continuePickGroups(
  t: { same: readonly ContinueTarget[]; other: readonly ContinueTarget[] },
  nameOf: (x: ContinueTarget) => string = (x) => x.name
): PickGroup[] {
  const item = (x: ContinueTarget): PickItem => ({ pick: x.pick, kind: x.kind, name: nameOf(x), disabled: x.missing, missing: x.missing, usage: null })
  const groups: PickGroup[] = t.same.length > 0 ? [{ kind: t.same[0].kind, items: t.same.map(item) }] : []
  for (const k of TARGET_ORDER) {
    const items = t.other.filter((x) => x.kind === k).map(item)
    if (items.length === 0) continue
    if (groups[0]?.kind === k) groups[0].items.push(...items)
    else groups.push({ kind: k, items })
  }
  return groups
}

/** Whether another kind's row can start 대화: an account while the Host runs chat (resumeChatAllowed), an agent while the
 *  Host holds agent sessions, as New Session offers them. */
export function continueTargetChat(target: ContinueTarget, host: { chatEnabled: boolean; agentSessions: boolean }): boolean {
  return target.pick.kind === 'agent' ? host.agentSessions : resumeChatAllowed({ chatEnabled: host.chatEnabled, selectedId: target.pick.id })
}

/** Whether the confirm starts on another kind's row: its folder there, nothing starting, no refusal a retry cannot change,
 *  and a program that is there (as continueDialogState for the entry's own agent). */
export function continueOtherCanOpen(s: {
  target: ContinueTarget
  folderExists: boolean | null
  starting: boolean
  refusal: { text: string; final: boolean } | null
}): boolean {
  return !s.target.missing && s.folderExists === true && !s.starting && s.refusal?.final !== true
}

/** `sessions-create` for a continue in an agent's terminal: a new terminal in the folder, the memo's one-line pointer its
 *  first prompt (the app's `firstPrompt`, Task 5), with 권한 and Slack as New Session's agent terminal start sends them. */
export function continueMemoTerminalArgs(f: { agentId: string; cwd: string; pointer: string; bypassPermissions: boolean; slack?: boolean; limitResume?: AgentLimitChoice }): Record<string, unknown> {
  return { ...createAgentTerminalArgs({ agentId: f.agentId, cwd: f.cwd, title: '', slack: f.slack, bypassPermissions: f.bypassPermissions, limitResume: f.limitResume }), firstPrompt: f.pointer }
}

/** `sessions-create` for a continue in an agent's chat: New Session's agent chat start in the folder, the memo's text its
 *  first prompt. */
export function continueMemoChatArgs(f: { agentId: string; cwd: string; text: string; bypassPermissions: boolean; slack?: boolean }): Record<string, unknown> {
  return createAgentSessionArgs({ agentId: f.agentId, cwd: f.cwd, title: '', prompt: f.text, slack: f.slack, bypassPermissions: f.bypassPermissions })
}

/** Why main has no memo for a row (`history.continueBrief`). */
export type ContinueBriefError = 'NO_CONVERSATION' | 'NOT_FOUND' | 'PROVIDER_UNKNOWN'

const BRIEF_REFUSAL_KEYS: Record<ContinueBriefError, MessageKey> = {
  NO_CONVERSATION: 'session.resume.nothingToCarry',
  NOT_FOUND: 'session.resume.entryGone',
  // Task 5 fix round 2: a Claude or Codex row whose account is neither registered nor left on disk. Its conversation is
  // still listed, so it is never said to be gone from the history
  PROVIDER_UNKNOWN: 'session.resume.providerUnknown'
}

/** What the window says when main has no memo for the row (`history.continueBrief`): nothing of the conversation could be
 *  read, the history no longer has it, or whether it is Claude's or Codex's is not known. Nothing starts either way. */
export function continueBriefRefusal(error: ContinueBriefError): Message {
  return { key: BRIEF_REFUSAL_KEYS[error] }
}

/** A continue in an agent: the memo of the entry for the folder first, and nothing started without one (ruling 7); then
 *  the agent's terminal with the memo's pointer, or under 대화 its chat with the memo's text (ruling 8). The new tab, or
 *  the refusal in the app's words, as New Session's agent starts say them. */
export async function continueInAgent(
  d: {
    brief: (entryId: string, cwd: string) => Promise<{ pointer: string; text: string } | { error: ContinueBriefError }>
    call: AcpCall
  },
  entry: HistoryEntry,
  kind: SessionKind,
  f: { agentId: string; agentName: string; cwd: string; bypassPermissions: boolean; slack?: boolean; limitResume?: AgentLimitChoice }
): Promise<{ terminal: AgentTerminalTab } | { chat: AcpTabRef } | { refusal: Message }> {
  const brief = await d.brief(entry.id, f.cwd)
  if ('error' in brief) return { refusal: continueBriefRefusal(brief.error) }
  const start = { agentId: f.agentId, cwd: f.cwd, bypassPermissions: f.bypassPermissions, ...(f.slack === true ? { slack: true } : {}) }
  if (kind === 'chat') {
    const r = await d.call('sessions-create', continueMemoChatArgs({ ...start, text: brief.text }))
    const [row] = r.status === 200 ? acpRowsOf([r.body]) : []
    if (row) return { chat: acpTabOf(row, f.cwd) }
    return { refusal: acpRefusalMessage(r, { agent: f.agentName }) }
  }
  const r = await sendAgentTerminalCreate(d.call, continueMemoTerminalArgs({ ...start, pointer: brief.pointer, ...(f.limitResume !== undefined ? { limitResume: f.limitResume } : {}) }), { cwd: f.cwd, agentName: f.agentName })
  return 'tab' in r ? { terminal: r.tab } : r
}
