// What Settings › 에이전트 목록 shows of the Host's agent rows: which rows, in what order, under which names, with which
// buttons. Pure, so the screen and the empty-screen guide read the same rules. The state names come from agentStateNames.ts
// only (controller ruling R1): agentState.ts reaches node:crypto, which the renderer must not pull.
import type { MessageKey } from '../../../core/i18n'
import { signsInInSession } from '../../../core/agents/agentAccount'
import type { AgentState } from '../../../core/agents/agentStateNames'
import { catalogEntry } from '../../../core/agents/catalog'
import { isTerminalPreset } from '../../../core/agents/detect'
import type { AgentRow } from '../../../core/agents/view'

/** Catalog rows the screen leaves out. A person's own registration of the same program still shows (see visibleRows). */
export const SCREEN_HIDDEN_AGENTS: ReadonlySet<string> = new Set(['deepseek-harness'])

// Screen names only: the catalog name, `astera agents list` and the reviewer add menu keep theirs.
const SCREEN_NAMES: Readonly<Record<string, string>> = {
  'gemini-cli': 'Gemini',
  'github-copilot-cli': 'GitHub Copilot',
  'google-antigravity': 'Antigravity'
}

export function screenNameOf(row: Pick<AgentRow, 'agentId' | 'name'>): string {
  return SCREEN_NAMES[row.agentId] ?? row.name
}

export type AgentFilter = 'all' | 'installed' | 'available' | 'custom'

const stateOf = (row: AgentRow): AgentState => row.state ?? 'unsearched'

export function visibleRows(rows: readonly AgentRow[], filter: AgentFilter, query: string): AgentRow[] {
  const q = query.trim().toLowerCase()
  const kept = rows.filter((row) => {
    if (SCREEN_HIDDEN_AGENTS.has(row.agentId) && row.instances.length === 0) return false
    const state = stateOf(row)
    if (filter === 'installed' && (state === 'not-installed' || state === 'unsearched')) return false
    if (filter === 'available' && !(row.source === 'builtin' && state === 'not-installed')) return false
    if (filter === 'custom' && row.source !== 'custom') return false
    if (q) {
      const publisher = catalogEntry(row.agentId)?.publisher ?? ''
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

/** `state` is a registration's own state, or the row's for a row nobody registered; `preset` is that registration's. */
export function rowActionsOf(row: AgentRow, state: AgentState, preset?: string): RowAction[] {
  if (state === 'unsearched') return ['search']
  if (row.kind === 'native') {
    if (state === 'not-installed') return ['install-native']
    return state === 'no-account' || state === 'accounts' ? ['accounts'] : []
  }
  switch (state) {
    case 'not-installed': return ['install-guide']
    // One with accounts of its own is an account, added in Accounts as a Claude one is (main/agentAccounts.ts)
    case 'found': return [signsInInSession(row.agentId) ? 'accounts' : 'register']
    case 'trust-unavailable': return []
    case 'untrusted': return ['confirm', 'details']
    case 'secret-missing': return ['details']
    case 'too-old': return ['install-guide', 'details']
    // An agent with a terminal session signs in there
    case 'sign-in': return [isTerminalPreset(preset) ? 'open-terminal' : 'test', 'details']
    case 'ready':
    case 'error':
    case 'untested': return ['details', 'test']
    default: return []
  }
}

export function kindLabelKey(row: AgentRow): MessageKey {
  if (row.source === 'custom') return 'agentList.kind.custom'
  if (row.kind === 'native') return 'agentList.kind.native'
  if (row.stage === 'legacy') return 'agentList.kind.legacy'
  return row.stage === 'preview' ? 'agentList.kind.preview' : 'agentList.kind.acp'
}

export function stateLabelKey(state: AgentState): MessageKey {
  return `agentList.state.${state}` as MessageKey
}
