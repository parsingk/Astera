// Where each agent stands, decided from what is already known (universal agents Task 4): main's startup search, the
// last Test of each registration, the names of the stored secrets and whether each registration's program is there.
// Nothing here starts a program or reads a file; `agents list` and `inspect` hand the facts in.
import { currentCheck, type AgentCheck } from './agentChecks'
import { PROGRAM_OF_AGENT, type AgentSearchRecord } from './agentSearch'
import { STATE_RANK, testStateOf, type AgentState } from './agentStateNames'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { DECLARED_AGENT_KEY } from './declaredKey'

export { STATE_RANK, type AgentState }

export interface AgentStateInput {
  search: AgentSearchRecord | null
  checks: Record<string, AgentCheck>
  /** registration id to the names of its stored secrets; null when the store could not be read. */
  stored: Record<string, string[]> | null
  trustUnavailable: boolean
  /** registration id, or the key of a declared agent nobody registered, to whether its program is there (the Host's
   *  locateProgram, which runs nothing). */
  found: Record<string, boolean>
  platform: NodeJS.Platform
}

/** The first rule that matches wins: not there, trust unknown, not confirmed, a secret missing, then the last Test of
 *  this content (an older record is not current), and untested when there is none. */
export function externalStateOf(
  r: ExternalReviewer,
  trusted: ReadonlySet<string> | null,
  s: AgentStateInput
): { state: AgentState; found: boolean; lastCheck?: AgentCheck } {
  const found = s.found[r.id] !== false
  const lastCheck = currentCheck(s.checks, r)
  const withCheck = (state: AgentState): { state: AgentState; found: boolean; lastCheck?: AgentCheck } => ({ state, found, ...(lastCheck !== undefined ? { lastCheck } : {}) })
  if (!found) return withCheck('not-installed')
  if (s.trustUnavailable || s.stored === null || trusted === null) return withCheck('trust-unavailable')
  if (!trusted.has(r.id)) return withCheck('untrusted')
  const names = Object.hasOwn(s.stored, r.id) ? s.stored[r.id] : []
  if ((r.env ?? []).some((v) => v.secret && !names.includes(v.name))) return withCheck('secret-missing')
  if (lastCheck === undefined) return withCheck('untested')
  return withCheck(testStateOf(lastCheck))
}

/** The search's path for the program of a catalog agent: undefined when nothing was searched or the agent has no program. */
function searchedPath(agentId: string, s: AgentStateInput): string | null | undefined {
  const program = PROGRAM_OF_AGENT[agentId]
  return s.search === null || program === undefined ? undefined : s.search.programs[program]
}

/** An ACP agent nobody registered: only the search says whether it is installed. */
export function unregisteredStateOf(agentId: string, s: AgentStateInput): { state: AgentState; found?: boolean; path?: string } {
  // A declared agent's program is its plugin's: main's search never looks for it, the Host does (host/agents.ts)
  if (DECLARED_AGENT_KEY.test(agentId)) {
    const found = s.found[agentId]
    return found === undefined ? { state: 'unsearched' } : found ? { state: 'found', found: true } : { state: 'not-installed', found: false }
  }
  if (s.search === null) return { state: 'unsearched' }
  const path = searchedPath(agentId, s)
  return typeof path === 'string' ? { state: 'found', found: true, path } : { state: 'not-installed', found: false }
}

export function nativeStateOf(agentId: 'claude' | 'codex', accountCount: number, s: AgentStateInput): { state: AgentState; found?: boolean; path?: string } {
  if (s.search === null) return { state: 'unsearched' }
  const path = searchedPath(agentId, s)
  if (typeof path !== 'string') return { state: 'not-installed', found: false }
  return { state: accountCount === 0 ? 'no-account' : 'accounts', found: true, path }
}

/** The state that comes first in STATE_RANK. */
export function bestState(states: readonly AgentState[]): AgentState {
  return states.reduce((best, s) => (STATE_RANK.indexOf(s) < STATE_RANK.indexOf(best) ? s : best))
}
