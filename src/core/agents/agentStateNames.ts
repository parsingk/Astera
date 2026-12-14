// The names of an agent's state and their order. No imports at all: the renderer takes these (controller ruling R1),
// while agentState.ts reaches node:crypto through agentChecks.ts.

export type AgentState =
  | 'unsearched' | 'not-installed' | 'found' | 'trust-unavailable' | 'untrusted' | 'secret-missing'
  | 'too-old' | 'sign-in' | 'ready' | 'error' | 'untested' | 'no-account' | 'accounts'

/** Best first: a row's state is its best instance's (agentState.ts bestState). The agent list orders rows by coarser
 *  groups of these (agentListView.ts visibleRows), so a row keeps its catalog place among the states of its group. */
export const STATE_RANK: readonly AgentState[] = [
  'ready', 'accounts', 'untested', 'sign-in', 'secret-missing', 'untrusted',
  'too-old', 'error', 'trust-unavailable', 'no-account', 'found', 'not-installed', 'unsearched'
]

/** The state a registration's last Test leaves it in once nothing before it decides (agentState.ts externalStateOf): the
 *  one rule the list's state and the details' last Test line both say. `kind` is ReviewerProbe's. */
export function testStateOf(check: { ok: boolean; kind: string }): 'ready' | 'error' | 'sign-in' | 'too-old' {
  if (check.kind === 'too-old' || check.kind === 'unsupported-version') return 'too-old'
  if (check.kind === 'sign-in') return 'sign-in'
  return check.ok ? 'ready' : 'error'
}
