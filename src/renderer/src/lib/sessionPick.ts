// New Session's one list of accounts and agents (S5c Task 5). Claude and Codex accounts and the registered agents are
// drawn as one grouped list; this file decides what is listed, what can be picked and what a kind switch does to the
// pick. Node-free: the dialog and its tests import it.
import { isTerminalPresetRegistration } from '../../../core/agentTerminals/ids'
import { agentUsageView, type AgentUsageStore, type AgentUsageView } from '../../../core/agentTerminals/usage'
import { ACCOUNT_PRESETS, accountDirOf } from '../../../core/agents/agentAccount'
import { declaredAgentOf } from '../../../core/agents/declared'
import { DETECTED_NAME, isTerminalPreset, NONE_FOUND, TERMINAL_PRESET_ORDER, type AgentDetection, type TerminalPresetKey } from '../../../core/agents/detect'
import type { Message } from '../../../core/i18n'
import { providerOf } from '../../../core/providers/meta'
import { presetOf, type ExternalReviewer, type ReviewerSettings } from '../../../core/settings/externalReviewers'
import type { AgentStates } from '../../../core/agents/trustView'
import type { Account, CoreApi, DefaultAgent } from '../../../core/types'

export type SessionPick = { kind: 'account'; id: string } | { kind: 'agent'; id: string }
/** 'plugin': a declared agent's, one group for each agent under its name. */
export type PickKind = 'claude' | 'codex' | TerminalPresetKey | 'custom' | 'plugin'
export const PICK_KIND_LABEL: Record<Exclude<PickKind, 'custom' | 'plugin'>, string> = {
  ...DETECTED_NAME, claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity(Gemini)'
}
export interface PickItem {
  pick: SessionPick
  kind: PickKind
  name: string
  disabled: boolean
  missing: boolean
  usage: AgentUsageView | null
  /** The Host's catalog does not verify this agent in the role the list is for (the coordinator list marks it). */
  unverified?: boolean
  /** The registration is not confirmed yet: it stays selectable and says so after its name (a start would be refused). */
  untrusted?: true
  /** A declared agent's key, for its badge. Absent for any other item. */
  agentId?: string
  /** A declared agent's registration with no folder of its own: it runs on this PC's own sign-in, and says so. */
  pcLogin?: true
}
export interface PickGroup {
  kind: PickKind
  items: PickItem[]
  /** A declared agent's group: its key and its name. Absent for any other group. */
  agentId?: string
  name?: string
}

/** The saved registrations whose id is not confirmed. Only what is known is marked: states that could not be read, or
 *  that carry a problem, give no set, so nothing is marked and a start says why it was refused. */
export function untrustedIds(regs: readonly Pick<ExternalReviewer, 'id'>[], states: AgentStates | null | undefined): ReadonlySet<string> | undefined {
  if (states === null || states === undefined || states.problem !== undefined) return undefined
  const trusted = new Set(states.trusted)
  return new Set(regs.filter((r) => !trusted.has(r.id)).map((r) => r.id))
}

/** The registrations New Session can pick: not hidden, and not known to be missing (a command not answered for yet counts).
 *  The one function behind the picker (sessionPickGroups draws a registration outside it as missing, and a terminal
 *  session lists only the terminal presets on top of it), the entry gate (hasPickableAgent, agents screen design 4.4) and
 *  the empty screen's guide (firstSessionGuide.ts guideAgentsOf). */
export function pickableIds(
  regs: readonly Pick<ExternalReviewer, 'id' | 'hidden'>[], commandExists: Readonly<Record<string, boolean>>
): ReadonlySet<string> {
  return new Set(regs.filter((r) => r.hidden !== true && commandExists[r.id] !== false).map((r) => r.id))
}

/** Whether New Session has an agent to start, by pickableIds's rule: the entry gate's question (agents screen design 4.4),
 *  whose install screen covers the app only while the answer is no. A command not answered for yet counts, so a person with
 *  a registration gets in before the startup search answers. */
export function hasPickableAgent(
  regs: readonly Pick<ExternalReviewer, 'id' | 'hidden'>[], commandExists: Readonly<Record<string, boolean>>
): boolean {
  return pickableIds(regs, commandExists).size > 0
}

/** Whether the person has an agent to work with: one New Session can start, or one with accounts of its own on this PC, which
 *  they add as an account (the entry gate lets them in to do it, as with Claude installed and no account yet). */
export function hasAgentToUse(regs: readonly Pick<ExternalReviewer, 'id' | 'hidden'>[], detection: Pick<AgentDetection, 'commandExists' | 'presets'>): boolean {
  return ACCOUNT_PRESETS.some((p) => detection.presets[p].found) || hasPickableAgent(regs, detection.commandExists)
}

const ORDER: readonly PickKind[] = ['claude', 'codex', ...TERMINAL_PRESET_ORDER, 'custom']

export function sessionPickGroups(o: {
  sessionKind: 'terminal' | 'chat'
  accounts: readonly Pick<Account, 'id' | 'label' | 'provider'>[]
  regs: readonly ExternalReviewer[]
  commandExists: Readonly<Record<string, boolean>>
  usage: Readonly<AgentUsageStore>
  now: number
  terminalAgents: boolean
  chatAccounts: boolean
  chatAgents: boolean
  /** The registrations known not to be confirmed; absent when that is not known, so nothing is marked. */
  untrusted?: ReadonlySet<string>
}): PickGroup[] {
  const by = Object.fromEntries(ORDER.map((k) => [k, []])) as unknown as Record<PickKind, PickItem[]>
  if (o.sessionKind === 'terminal' || o.chatAccounts) {
    for (const a of o.accounts) {
      const kind: PickKind = providerOf(a)
      by[kind].push({ pick: { kind: 'account', id: a.id }, kind, name: a.label, disabled: false, missing: false, usage: null })
    }
  }
  const agents = o.sessionKind === 'terminal' ? o.terminalAgents : o.chatAgents
  // A declared agent's groups, in the order their registrations come
  const declared = new Map<string, PickGroup>()
  if (agents) {
    // The entry gate's rule (pickableIds): a hidden registration is not listed, and one outside it otherwise is missing
    const pickable = pickableIds(o.regs, o.commandExists)
    for (const r of o.regs) {
      if (r.hidden === true) continue
      if (r.plugin !== undefined) {
        // Only one that can start now, in the list of a side it has (provider plugin SDK §11)
        const a = declaredAgentOf(r.plugin)
        if (a === undefined || a.dormant !== null || (o.sessionKind === 'terminal' ? a.terminal : a.acp) === undefined) continue
        const group = declared.get(a.key) ?? { kind: 'plugin' as const, agentId: a.key, name: a.name, items: [] }
        declared.set(a.key, group)
        const missing = !pickable.has(r.id)
        group.items.push({
          pick: { kind: 'agent', id: r.id }, kind: 'plugin', name: r.name, disabled: missing, missing, usage: null, agentId: a.key,
          ...(accountDirOf(r) === null ? { pcLogin: true as const } : {}),
          ...(o.untrusted?.has(r.id) ? { untrusted: true as const } : {})
        })
        continue
      }
      if (o.sessionKind === 'terminal' && !isTerminalPresetRegistration(r)) continue
      const p = presetOf(r)
      const kind: PickKind = isTerminalPreset(p) ? p : 'custom'
      const missing = !pickable.has(r.id)
      by[kind].push({
        pick: { kind: 'agent', id: r.id }, kind, name: r.name, disabled: missing, missing,
        usage: kind === 'antigravity' ? agentUsageView(o.usage[r.id], o.now) : null,
        ...(o.untrusted?.has(r.id) ? { untrusted: true as const } : {})
      })
    }
  }
  const builtIn = ORDER.filter((k) => k !== 'custom' && by[k].length > 0).map((kind) => ({ kind, items: by[kind] }))
  return [...builtIn, ...declared.values(), ...(by.custom.length > 0 ? [{ kind: 'custom' as const, items: by.custom }] : [])]
}

export const pickValue = (p: SessionPick): string => `${p.kind}:${p.id}`

export function pickOfValue(v: string): SessionPick | null {
  const i = v.indexOf(':')
  if (i < 0) return null
  const kind = v.slice(0, i)
  const id = v.slice(i + 1)
  if (id === '' || (kind !== 'account' && kind !== 'agent')) return null
  return { kind, id }
}

export function pickItemOf(groups: readonly PickGroup[], p: SessionPick): PickItem | undefined {
  for (const g of groups) for (const i of g.items) if (i.pick.kind === p.kind && i.pick.id === p.id) return i
  return undefined
}

export const hasAccountGroup = (groups: readonly PickGroup[]): boolean =>
  groups.some((g) => g.items.some((i) => i.pick.kind === 'account'))

/** The pick after the session kind changed: the pick itself while the new list has it and it can start, else the first
 *  account that can start, else the first item that can. */
export function pickAfterKindSwitch(p: SessionPick | null, groups: readonly PickGroup[]): SessionPick | null {
  if (p !== null) {
    const it = pickItemOf(groups, p)
    if (it !== undefined && !it.disabled) return p
  }
  const all = groups.flatMap((g) => g.items).filter((i) => !i.disabled)
  return (all.find((i) => i.pick.kind === 'account') ?? all[0])?.pick ?? null
}

export function defaultAgentPick(
  stored: DefaultAgent | null, sessionKind: 'terminal' | 'chat', groups: readonly PickGroup[]
): SessionPick | null {
  if (stored === null || stored.kind !== sessionKind) return null
  const p: SessionPick = { kind: 'agent', id: stored.id }
  const it = pickItemOf(groups, p)
  return it !== undefined && !it.disabled ? p : null
}

/** "m/d" in local time, zero-padded: `12/17`. */
export function shortDate(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
}

export function pickUsageSummary(view: AgentUsageView | null): Message | null {
  if (view === null || view.buckets.length === 0) return null
  const b = view.buckets.find((x) => x.name.endsWith('weekly')) ?? view.buckets[0]
  if (b.reset) return { key: 'session.pick.usageReset', params: { bucket: b.name } }
  return { key: 'session.pick.usage', params: { bucket: b.name, percent: b.remainingPercent, date: shortDate(b.resetTime) } }
}

const NO_DETECTION: AgentDetection = {
  presets: NONE_FOUND,
  commandExists: {},
  searchedAt: null
}

/** What the picker reads when New Session opens. The detection is awaited first so a registration made by the search at
 *  start is in the list, and in `settings`, which a screen that saves the whole list back writes from. A failed read gives
 *  that part's empty value (`settings` null), so the accounts still show. */
export async function loadAgentPickData(
  api: Pick<CoreApi, 'agentAccounts' | 'settings'>
): Promise<{ regs: ExternalReviewer[]; settings: ReviewerSettings | null; detection: AgentDetection; usage: AgentUsageStore; untrusted?: ReadonlySet<string> }> {
  const detection = await api.agentAccounts.state().catch(() => NO_DETECTION)
  const [s, usage, states] = await Promise.all([
    api.settings.getReviewerSettings().catch((): ReviewerSettings | null => null),
    api.agentAccounts.usage().catch((): AgentUsageStore => ({})),
    Promise.resolve().then(() => api.settings.agentStates()).catch((): AgentStates | null => null)
  ])
  const untrusted = s === null ? undefined : untrustedIds(s.reviewers, states)
  return { regs: s?.reviewers ?? [], settings: s, detection, usage, ...(untrusted !== undefined ? { untrusted } : {}) }
}

/** Whether New Session has an agent to pick right now, without waiting for the startup search (the entry gate's first
 *  question, agents screen design 4.4, ruling R17): the registrations, and main's answer about their commands as it stands
 *  (`agentAccounts.peek`), in which an absolute command answers by its file and a bare preset name reads as not found until
 *  the search found it. A read that fails counts nothing, which leaves the answer to the search. */
export async function pickableAtOnce(api: Pick<CoreApi, 'agentAccounts' | 'settings'>): Promise<boolean> {
  const [s, detection] = await Promise.all([
    api.settings.getReviewerSettings().catch((): ReviewerSettings | null => null),
    api.agentAccounts.peek().catch((): AgentDetection | null => null)
  ])
  return s !== null && detection !== null && hasPickableAgent(s.reviewers, detection.commandExists)
}
