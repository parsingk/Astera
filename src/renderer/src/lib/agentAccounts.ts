// What Settings › Accounts decides about the registered agents that open in a terminal (S5c Task 8, R9): the registrations
// found on this PC, each a row of the Claude/Codex form, Antigravity's usage for that row's usage slot, and the edit a row
// makes. Node-free. Every result survives reviewerSettingsOf.
import type { AgentHistoryKind } from '../../../core/agentHistory/types'
import { accountDirOf, declaredSignInCommandOf, isAccountPreset, terminalSignInOf } from '../../../core/agents/agentAccount'
import { declaredAgentOf, declaredRefusal } from '../../../core/agents/declared'
import { isHomePreset } from '../../../core/agents/homeAgents'
import { registrationsForPreset } from '../../../core/agentTerminals/ids'
import type { AgentUsageRecord } from '../../../core/agentTerminals/usage'
import { DETECTED_NAME, TERMINAL_PRESET_ORDER, type AgentDetection, type TerminalPresetKey } from '../../../core/agents/detect'
import type { Message, MessageKey, MessageParams } from '../../../core/i18n'
import { presetOf, type ExternalReviewer, type ReviewerSettings } from '../../../core/settings/externalReviewers'
import type { AccountUsage, AgentSignIn } from '../../../core/types'
import type { AgentTerminalTab } from './agentTerminals'

/** Whether an account in the list has a sign-in to ask about: an agent's account, or a declared agent's (provider plugin
 *  SDK D2). Asking runs agy once per Antigravity account, so with none of them nothing is asked. A declared agent's counts
 *  whether or not this window has read its plugin yet, the two lists read side by side as it opens: main reads only those
 *  whose plugin gives them accounts (agentAccounts.ts readSignIn), by the size of a file. */
export function hasSignInToRead(regs: readonly ExternalReviewer[]): boolean {
  return regs.some((r) => r.hidden !== true && (isAccountPreset(presetOf(r)) || r.plugin !== undefined))
}

/** The words of the button that opens an account's sign-in tab (agentAccounts.signInTerminal), and of a chat of that
 *  account that failed for a sign-in, by the agent that signs in there (agentAccount.ts signsInByTerminal). */
export const SIGN_IN_TAB: Record<'deepseek-harness' | 'hermes', { button: MessageKey; chat: MessageKey }> = {
  'deepseek-harness': { button: 'account.signIn.deepseek', chat: 'chat.signIn.deepseek' },
  hermes: { button: 'account.signIn.hermes', chat: 'chat.signIn.hermes' }
}

/** The sign-in tab a chat that failed for a sign-in offers, by its agent's catalog id: DeepSeek's and Hermes's in their
 *  words, a plugin's agent's whose account signs in from a tab with the command it declares. Null for any other agent. */
export function chatSignInOf(agentId: unknown): { chat: Message; button: Message } | null {
  const tab = terminalSignInOf(agentId)
  if (tab !== null) return { chat: { key: SIGN_IN_TAB[tab].chat }, button: { key: SIGN_IN_TAB[tab].button } }
  const command = declaredSignInCommandOf(agentId)
  const a = command !== null && typeof agentId === 'string' ? declaredAgentOf(agentId) : undefined
  return command !== null && a !== undefined ? { chat: { key: 'chat.signIn.plugin', params: { agent: a.name, command } }, button: { key: 'account.signIn.plugin', params: { command } } } : null
}

export interface AgentAccountRowView {
  key: string
  /** 'plugin': a declared agent's registration, whose agent is `plugin`. */
  preset: TerminalPresetKey | 'plugin'
  reg: ExternalReviewer | null
  status: 'found' | 'missing'
  source: 'detected' | 'manual' | null
  path: string | null
  hidden: boolean
  /** The declared agent's key. Absent for a built-in agent's row. */
  plugin?: string
  /** A declared agent that cannot start now: its plugin gone (or no longer declaring it), or asleep. Absent otherwise. */
  dormant?: 'gone' | 'asleep'
}

/** The program each row's preset is read by (see presetOf) */
const AGENT_PROGRAM: Record<TerminalPresetKey, string> = { antigravity: 'agy', copilot: 'copilot', grok: 'grok', kimi: 'kimi', qwen: 'qwen', pi: 'pi', 'deepseek-harness': 'dsh', hermes: 'hermes', opencode: 'opencode' }

export function agentAccountRows(regs: readonly ExternalReviewer[], det: AgentDetection | null): AgentAccountRowView[] {
  const rows: AgentAccountRowView[] = []
  for (const preset of TERMINAL_PRESET_ORDER) {
    const own = registrationsForPreset(regs, preset)
    if (own.length === 0) {
      rows.push({ key: `preset:${preset}`, preset, reg: null, status: 'missing', source: null, path: null, hidden: false })
      continue
    }
    for (const reg of own) {
      // A bare `agy` is shown as the program the search found, with its folder
      const found = det?.presets[preset]
      const shown = reg.command.toLowerCase() === AGENT_PROGRAM[preset] && found?.found === true && found.path ? found.path : reg.command
      rows.push({
        key: reg.id, preset, reg,
        status: det?.commandExists[reg.id] === false ? 'missing' : 'found',
        source: reg.source === 'detected' ? 'detected' : 'manual',
        path: shown, hidden: reg.hidden === true
      })
    }
  }
  return rows
}

/** The rows Settings › Accounts shows (R9): a registration found on this PC and not taken out of the list, and an
 *  account of its own a person added whether its program is there or not, as a Claude account is. None is the list as it was
 *  before the agents came, with nothing added. */
export function foundAgentRows(regs: readonly ExternalReviewer[], det: AgentDetection | null): (AgentAccountRowView & { reg: ExternalReviewer })[] {
  const builtIn = agentAccountRows(regs, det).filter((r): r is AgentAccountRowView & { reg: ExternalReviewer } => r.reg !== null && (r.status === 'found' || accountDirOf(r.reg) !== null) && !r.hidden)
  return [...builtIn, ...declaredAccountRows(regs)]
}

/** A declared agent's registrations, after the built-in ones in their order (provider plugin SDK §4): each kept whatever
 *  its plugin does now, as a Claude account is kept with its program gone, and marked when the agent cannot start. */
function declaredAccountRows(regs: readonly ExternalReviewer[]): (AgentAccountRowView & { reg: ExternalReviewer })[] {
  return regs.flatMap((reg) => {
    if (reg.plugin === undefined || reg.hidden === true) return []
    const dormant = declaredRefusal(reg.plugin) === null ? undefined : declaredAgentOf(reg.plugin) === undefined ? ('gone' as const) : ('asleep' as const)
    return [{ key: reg.id, preset: 'plugin' as const, reg, status: 'found' as const, source: 'manual' as const, path: accountDirOf(reg), hidden: false, plugin: reg.plugin, ...(dormant !== undefined ? { dormant } : {}) }]
  })
}

/** Why an agent's account was not taken out: the sessions still on it, or that the Host could not say (`titles` empty). */
export const agentInUseText = (titles: readonly string[], t: (key: MessageKey, params?: MessageParams) => string): string =>
  titles.length > 0 ? t('account.agent.inUse', { titles: titles.join(', ') }) : t('account.agent.inUseUnknown')

/** Under the removal of an agent's account with no log-out of its own: its sign-in stays, and how the person ends it. Qwen
 *  Code has no command for that, nor DeepSeek Harness, whose keys are taken out in dsh web, nor Hermes, whose profile keeps
 *  its keys until `hermes -p <profile> logout`. Nothing for Antigravity, whose window has the log-out box, nor for OpenCode, no account. */
export const agentSignOutNote = (r: ExternalReviewer, t: (key: MessageKey, params?: MessageParams) => string): string | undefined => {
  const preset = presetOf(r)
  return isHomePreset(preset) ? t(preset === 'qwen' || preset === 'deepseek-harness' || preset === 'hermes' ? 'account.agent.signInStays' : 'account.agent.logoutNote', { agent: DETECTED_NAME[preset] }) : undefined
}

/** What moves on as a session of an account nobody is signed in to does: a sign-in ends in that session, and one made by a
 *  code typed on a phone never takes the focus from the window. Empty while there is no such session. */
export const signInWatch = (tabs: readonly Pick<AgentTerminalTab, 'registration' | 'state' | 'prompt'>[], signIn: Readonly<Record<string, AgentSignIn>>): string =>
  tabs
    .filter((x) => x.registration !== undefined && signIn[x.registration]?.loggedIn === false)
    .map((x) => `${x.registration} ${x.state} ${x.prompt}`)
    .join('\n')

/** The colour of the registration `id`, as an account's is found by its id. Null when it is gone or not known. */
export function agentColorOf(regs: readonly ExternalReviewer[], id: string | undefined): string | null {
  return regs.find((r) => r.id === id)?.color ?? null
}

/** The colour of a conversation in History, which says only whose store it is in: that agent's first registration's, of the
 *  account with the folder `home` (absent: the PC's own sign-in). */
export function agentStoreColorOf(regs: readonly ExternalReviewer[], kind: AgentHistoryKind, home?: string): string | null {
  return registrationsForPreset(regs, kind).find((r) => (accountDirOf(r) ?? undefined) === home)?.color ?? null
}

/** Antigravity's last reading as a Claude/Codex row's usage (R9): the weekly window, read as an Antigravity terminal's
 *  status reads it (core/agentTerminals/status.ts: the bucket whose name ends in `weekly`), and no 5-hour one. A
 *  remembered reading, taken while an Antigravity terminal ran, with the time it was taken. Nothing once that window
 *  reset, as a Claude/Codex reading past its reset is nothing. */
export function agentAccountUsage(rec: AgentUsageRecord | undefined, nowMs: number): AccountUsage | undefined {
  if (rec === undefined) return undefined
  const weekly = Object.entries(rec.buckets).find(([name]) => name.endsWith('weekly'))?.[1]
  if (weekly === undefined || !(Date.parse(weekly.resetTime) > nowMs)) return undefined
  return { session: null, weekly: { usedPercent: Math.round((1 - weekly.remainingFraction) * 100), resetsAt: weekly.resetTime }, readAt: rec.checkedAt, remembered: true }
}

export function withAgentHidden(s: ReviewerSettings, id: string, hidden: boolean): ReviewerSettings {
  return {
    ...s,
    reviewers: s.reviewers.map((r) => {
      if (r.id !== id) return r
      if (hidden) return { ...r, hidden: true }
      const { hidden: _gone, ...rest } = r
      return rest
    })
  }
}

/** Writes the settings, optimistically: `show` gets the new list at once, the saved one once the write resolves, and the
 *  old one back when it fails. Resolves whether the write succeeded. */
export async function writeAgentSettings(
  next: ReviewerSettings, prev: ReviewerSettings | null, write: (s: ReviewerSettings) => Promise<ReviewerSettings>,
  show: (s: ReviewerSettings) => void
): Promise<boolean> {
  show(next)
  try {
    show(await write(next))
    return true
  } catch {
    if (prev !== null) show(prev)
    return false
  }
}

/** What a finished load means for the rows. `loadAgentPickData` never rejects: a failed settings read comes back as
 *  `settings: null`, which is the failure, and the settings from before stay so the rows do not turn to "not found". */
export function agentLoadOutcome(
  data: { settings: ReviewerSettings | null }, prev: ReviewerSettings | null
): { failed: boolean; settings: ReviewerSettings | null } {
  return data.settings === null ? { failed: true, settings: prev } : { failed: false, settings: data.settings }
}
