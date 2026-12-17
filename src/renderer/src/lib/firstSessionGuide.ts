// What the empty screen's first-session guide lists as installed: the Host's rows reduced to names, with whether a native
// agent still has no account. Pure, so the guide and its test read the same rule.
import { signsInInSession } from '../../../core/agents/agentAccount'
import { SCREEN_HIDDEN_AGENTS, screenNameOf } from './agentListView'
import { loadAgentPickData, pickableIds } from './sessionPick'
import type { AgentRow } from '../../../core/agents/view'
import { parseTab } from '../../../core/panes/tabId'
import { leaves, type PaneNode } from '../../../core/panes/tree'
import type { CoreApi } from '../../../core/types'

export interface GuideAgent {
  name: string
  noAccount: boolean
}

/** Natives in state `accounts` or `no-account` (`noAccount` for the latter); ACP agents with a registration in
 *  `pickable` (see sessionPick's pickableIds), and one with accounts of its own installed with none, an account to add as Claude's is. A hidden
 *  catalog row without a registration is dropped. */
export function guideAgentsOf(rows: readonly AgentRow[], pickable: ReadonlySet<string>): GuideAgent[] {
  const out: GuideAgent[] = []
  for (const row of rows) {
    // Only the catalog row is hidden; a person's own registration of the same program shows, as in the tab (visibleRows)
    if (SCREEN_HIDDEN_AGENTS.has(row.agentId) && row.instances.length === 0) continue
    if (row.kind === 'native') {
      if (row.state === 'accounts' || row.state === 'no-account') out.push({ name: screenNameOf(row), noAccount: row.state === 'no-account' })
    } else if (row.instances.some((i) => i.kind === 'external' && pickable.has(i.id))) {
      out.push({ name: screenNameOf(row), noAccount: false })
    } else if (signsInInSession(row.agentId) && row.instances.length === 0 && row.state === 'found') {
      out.push({ name: screenNameOf(row), noAccount: true })
    }
  }
  return out
}

/** The guide's agents, or null when a read failed (the caller reads again later). Main's pick data comes first:
 *  loadAgentPickData awaits agentAccounts.state(), which awaits main's start-up search, and on a new install that search
 *  is what writes agent-search.json (the Host's answer for Claude and Codex) and registers OpenCode. A Host
 *  read made before it would show those as never searched, or not there at all. */
export async function readGuideAgents(api: Pick<CoreApi, 'agentAccounts' | 'settings' | 'agentList'>): Promise<GuideAgent[] | null> {
  const pick = await loadAgentPickData(api).catch(() => null)
  if (pick === null) return null
  const list = await api.agentList.read().catch(() => null)
  if (list === null || !list.ok) return null
  return guideAgentsOf(list.rows, pickableIds(pick.regs, pick.detection.commandExists))
}

/** Whether the workbench holds a session tab, local or on a paired Runtime (`sessionTab`'s id, kind `session`): what ends
 *  the guide (design 4.3, the guide goes away once a session is made). A file, preview or git tab opened first does not. */
export function hasSessionTab(layout: PaneNode | null): boolean {
  return layout !== null && leaves(layout).some((g) => g.tabIds.some((id) => parseTab(id)?.kind === 'session'))
}
