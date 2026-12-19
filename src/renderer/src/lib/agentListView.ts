// What Settings › 에이전트 목록 shows of the Host's agent rows: which rows, in what order, under which names, with which
// buttons. Pure, so the screen and the empty-screen guide read the same rules. The state names come from agentStateNames.ts
// only (controller ruling R1): agentState.ts reaches node:crypto, which the renderer must not pull.
import type { Message, MessageKey } from '../../../core/i18n'
import { signsInByTerminal, signsInInSession } from '../../../core/agents/agentAccount'
import type { AgentState } from '../../../core/agents/agentStateNames'
import { agentEntry } from '../../../core/agents/catalog'
import { declaredAgentOf, declaredAgents, declaredRefusal, type DeclaredAgent } from '../../../core/agents/declared'
import { isTerminalPreset } from '../../../core/agents/detect'
import type { AgentRow } from '../../../core/agents/view'


// Screen names only: the catalog name, `astera agents list` and the reviewer add menu keep theirs.
const SCREEN_NAMES: Readonly<Record<string, string>> = {
  'gemini-cli': 'Gemini',
  'github-copilot-cli': 'GitHub Copilot',
  'google-antigravity': 'Antigravity'
}

export function screenNameOf(row: Pick<AgentRow, 'agentId' | 'name'>): string {
  return SCREEN_NAMES[row.agentId] ?? row.name
}

export type AgentFilter = 'all' | 'installed' | 'available' | 'plugin' | 'custom'

const stateOf = (row: AgentRow): AgentState => row.state ?? 'unsearched'

export function visibleRows(rows: readonly AgentRow[], filter: AgentFilter, query: string): AgentRow[] {
  const q = query.trim().toLowerCase()
  const kept = rows.filter((row) => {
    const state = stateOf(row)
    if (filter === 'installed' && (state === 'not-installed' || state === 'unsearched')) return false
    if (filter === 'available' && !(row.source === 'builtin' && state === 'not-installed')) return false
    if (filter === 'plugin' && row.source !== 'plugin') return false
    if (filter === 'custom' && row.source !== 'custom') return false
    if (q) {
      // A declared agent's publisher is its declaration's (agentEntry reads the plugins' list)
      const publisher = agentEntry(row.agentId)?.publisher ?? ''
      if (!screenNameOf(row).toLowerCase().includes(q) && !publisher.toLowerCase().includes(q)) return false
    }
    return true
  })
  // Array.prototype.sort is stable, so the Host's order (view.ts agentRows: the catalog's, then custom registrations in
  // registration order) holds within one group. A Test that passes moves a row to the first group, after the rows the
  // catalog puts before it there, not to the top.
  return kept
    .map((row) => ({ row, group: listGroupOf(stateOf(row)) }))
    .sort((a, b) => a.group - b.group)
    .map((x) => x.row)
}

/** The list's group of a state (design 4.1 순서): usable first, then the states that need a step from the person, then
 *  installed but not registered, then not installed and, last, never searched. Coarser than STATE_RANK, which picks a row's
 *  state from its registrations' (view.ts bestState): inside a group the order is the catalog's, not the state's. */
function listGroupOf(state: AgentState): number {
  switch (state) {
    case 'ready':
    case 'accounts': return 0
    case 'found': return 2
    case 'not-installed': return 3
    case 'unsearched': return 4
    default: return 1
  }
}

export type RowAction =
  | 'install-guide' | 'install-native' | 'register' | 'confirm' | 'details' | 'test' | 'open-terminal' | 'accounts' | 'search'
  | 'find-plugin' | 'remove'

/** `state` is a registration's own state, or the row's for a row nobody registered; `preset` is that registration's. */
export function rowActionsOf(row: AgentRow, state: AgentState, preset?: string): RowAction[] {
  if (state === 'unsearched') return ['search']
  if (row.kind === 'native') {
    if (state === 'not-installed') return ['install-native']
    return state === 'no-account' || state === 'accounts' ? ['accounts'] : []
  }
  // A declared agent whose plugin gives it accounts is an account, added in Accounts as an Antigravity one is
  if (row.source === 'plugin' && (state === 'found' || state === 'sign-in')) {
    const accounts = declaredAgentOf(row.agentId)?.account !== undefined
    return state === 'found' ? [accounts ? 'accounts' : 'register'] : [accounts ? 'accounts' : 'test', 'details']
  }
  switch (state) {
    case 'not-installed': return ['install-guide']
    // One with accounts of its own is an account, added in Accounts as a Claude one is (main/agentAccounts.ts)
    case 'found': return [signsInInSession(row.agentId) ? 'accounts' : 'register']
    case 'trust-unavailable': return []
    case 'untrusted': return ['confirm', 'details']
    case 'secret-missing': return ['details']
    case 'too-old': return ['install-guide', 'details']
    // An agent with a terminal session signs in there; DeepSeek with dsh web and Hermes with hermes model, from its account's
    // row in Accounts
    case 'sign-in': return [signsInByTerminal(preset ?? null) ? 'accounts' : isTerminalPreset(preset) ? 'open-terminal' : 'test', 'details']
    case 'ready':
    case 'error':
    case 'untested': return ['details', 'test']
    default: return []
  }
}

/** The line under a row's name (the approved mockup): its kind, with what that kind needs said beside it: ACP before a
 *  preview, the way to Antigravity beside the older agent, a plugin's agent its plugin by name and version. A plugin
 *  gone says only that it is a plugin's. */
export function kindLineOf(row: AgentRow): Message[] {
  if (row.source === 'plugin') {
    const plugin = declaredAgents().plugins.find((p) => p.id === pluginIdOf(row.agentId))
    if (plugin === undefined) return [{ key: 'agentList.kind.plugin' }]
    return [
      plugin.version === undefined
        ? { key: 'agentList.kind.pluginNamed', params: { plugin: plugin.displayName } }
        : { key: 'agentList.kind.pluginVersion', params: { plugin: plugin.displayName, version: plugin.version } }
    ]
  }
  if (row.source === 'custom') return [{ key: 'agentList.kind.custom' }]
  if (row.kind === 'native') return [{ key: 'agentList.kind.nativeAgent' }]
  if (row.stage === 'legacy') return [{ key: 'agentList.kind.legacy' }, { key: 'agentList.legacyNotice' }]
  return row.stage === 'preview' ? [{ key: 'agentList.kind.acp' }, { key: 'agentList.kind.preview' }] : [{ key: 'agentList.kind.acp' }]
}

/** The plugin a declared agent's key names: what comes before its first colon. */
const pluginIdOf = (agentId: string): string => agentId.slice(0, Math.max(0, agentId.indexOf(':')))

export function stateLabelKey(state: AgentState): MessageKey {
  return `agentList.state.${state}` as MessageKey
}

/** Why a plugin's row cannot start now (its plugin gone, asleep, or no longer declaring it), in the words the row's hint
 *  says it; null for a row that can, and for any row not of a plugin. Reads this window's list of declared agents. */
export function cannotStartOf(row: Pick<AgentRow, 'agentId' | 'source'>): Message | null {
  return row.source === 'plugin' ? declaredRefusal(row.agentId) : null
}

/** Nothing to find in Settings › 플러그인 when Astera builds the agent in now, Safe Mode runs no plugin, or the list is
 *  not read yet. */
const NOTHING_TO_FIND: ReadonlySet<MessageKey> = new Set<MessageKey>(['agentList.dormant.built-in', 'agentList.dormant.safe-mode', 'agentList.declared.notRead'])

/** The buttons of a plugin's line that cannot start: its plugin on the agent's row, taking it out on a registration's
 *  line. Never a Test or a start: the start would only be refused. */
export function cannotStartActionsOf(refusal: Message, line: { row: boolean; registration: boolean }): RowAction[] {
  return [...(line.row && !NOTHING_TO_FIND.has(refusal.key) ? (['find-plugin'] as const) : []), ...(line.registration ? (['remove'] as const) : [])]
}

/** Where a plugin's row comes from: its plugin and publisher; the plugin alone once it no longer declares the agent; its
 *  id alone once it is gone. */
export function declaredSourceOf(row: Pick<AgentRow, 'agentId'>): Message {
  const pluginId = pluginIdOf(row.agentId)
  const a = declaredAgentOf(row.agentId)
  if (a !== undefined) return { key: 'agentList.detail.sourcePlugin', params: { plugin: a.plugin.displayName, id: a.plugin.id, publisher: a.publisher } }
  const plugin = declaredAgents().plugins.find((p) => p.id === pluginId)
  return plugin !== undefined ? { key: 'agentList.detail.sourcePluginOnly', params: { plugin: plugin.displayName, id: plugin.id } } : { key: 'agentList.detail.sourcePluginGone', params: { id: pluginId } }
}

/** The sides a declared agent runs on. */
export function declaredModeOf(a: DeclaredAgent): { acp: boolean; terminal: boolean } {
  return { acp: a.acp !== undefined, terminal: a.terminal !== undefined }
}

/** The lines a declared agent runs, chat side then terminal side, as its plugin declares them (a script by its file). */
export function declaredCommandLines(a: DeclaredAgent): string[] {
  const program = a.command ?? a.script ?? ''
  return [a.acp, a.terminal].flatMap((side) => (side === undefined ? [] : [[program, ...side.args].join(' ')]))
}
