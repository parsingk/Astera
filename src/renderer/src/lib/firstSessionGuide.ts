// What the empty screen's first-session guide lists as installed: the Host's rows reduced to names, with whether a native
// agent still has no account. Pure, so the guide and its test read the same rule.
import { SCREEN_HIDDEN_AGENTS, screenNameOf } from './agentListView'
import type { AgentRow } from '../../../core/agents/view'

export interface GuideAgent {
  name: string
  noAccount: boolean
}

/** Natives in state `accounts` or `no-account` (`noAccount` for the latter); ACP agents with a registration in
 *  `pickable` (see sessionPick's pickableIds). A hidden catalog row without a registration is dropped. */
export function guideAgentsOf(rows: readonly AgentRow[], pickable: ReadonlySet<string>): GuideAgent[] {
  const out: GuideAgent[] = []
  for (const row of rows) {
    // Only the catalog row is hidden; a person's own registration of the same program shows, as in the tab (visibleRows)
    if (SCREEN_HIDDEN_AGENTS.has(row.agentId) && row.instances.length === 0) continue
    if (row.kind === 'native') {
      if (row.state === 'accounts' || row.state === 'no-account') out.push({ name: screenNameOf(row), noAccount: row.state === 'no-account' })
    } else if (row.instances.some((i) => i.kind === 'external' && pickable.has(i.id))) {
      out.push({ name: screenNameOf(row), noAccount: false })
    }
  }
  return out
}
