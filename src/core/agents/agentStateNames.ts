// The names of an agent's state and their order. No imports at all: the renderer takes these (controller ruling R1),
// while agentState.ts reaches node:crypto through agentChecks.ts.

export type AgentState =
  | 'unsearched' | 'not-installed' | 'found' | 'trust-unavailable' | 'untrusted' | 'secret-missing'
  | 'too-old' | 'sign-in' | 'ready' | 'error' | 'untested' | 'no-account' | 'accounts'

/** Best first: a row's state is its best instance's; the Agents tab sorts by it. */
export const STATE_RANK: readonly AgentState[] = [
  'ready', 'accounts', 'untested', 'sign-in', 'secret-missing', 'untrusted',
  'too-old', 'error', 'trust-unavailable', 'no-account', 'found', 'not-installed', 'unsearched'
]
