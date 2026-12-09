// The collaboration matrix (universal agents Task 19, spec §12.1 "Collaboration coverage"): every agent as a coordinator
// against every agent as a worker, each directed pair eligible or blocked and why, every eligible reviewer over each
// eligible pair, and whether a run of exactly that pair or triple was shown. Pure over the entries `agents eligible`
// gives: the pairs are the cartesian product of the agents those entries name, so a new agent adds its pairs and no pair
// is written down anywhere. What decides a pair is each agent's own role entry; what verifies it is only a collaboration
// record of that pair (EVIDENCE.collaborations), never what each agent showed in its role alone.
import type { OrchState } from '../orchestration/state'
import type { ReviewIndependence } from '../orchestration/types'
import { eligibleAgents, entryOf, statusReasonOf, COLLABORATION_ROLES, type EligibleAgent } from './eligible'
import type { CollaborationRecord, EVIDENCE } from './evidence'
import type { AgentInstance } from './resolve'
import type { Role } from './types'
import type { AgentRow } from './view'

type Verified = 'real-account' | 'contract' | 'none'
type RoleCheck = { eligible: true } | { eligible: false; reason: string }

/** Whether any entry of the agent may take the role: one candidate per catalog agent, whatever its accounts or
 *  registrations. When none may, their reasons, each once. */
function roleCheck(eligible: EligibleAgent[], agentId: string, role: Role): RoleCheck {
  const mine = eligible.filter((e) => e.agentId === agentId && e.role === role)
  if (mine.some((e) => e.eligible)) return { eligible: true }
  if (mine.length === 0) return { eligible: false, reason: `nothing lists it for the ${role} role` }
  return { eligible: false, reason: [...new Set(mine.map((e) => e.reason ?? 'not eligible'))].join('; ') }
}

/** What shows this pair (or, given a reviewer, this triple) ran: a real-account record over a contract one, else none.
 *  A triple's record shows its pair ran too; a pair's record shows no reviewer did. */
function verifiedOf(records: readonly CollaborationRecord[], coordinator: string, worker: string, reviewer?: string): Verified {
  const ran = records.filter((r) => r.coordinator === coordinator && r.worker === worker && (reviewer === undefined || r.reviewer === reviewer))
  if (ran.some((r) => r.kind === 'real-account')) return 'real-account'
  if (ran.some((r) => r.kind === 'contract')) return 'contract'
  return 'none'
}

export function collaborationMatrix(eligible: EligibleAgent[], evidence: typeof EVIDENCE): { pairs: { coordinator: string; worker: string; status: 'eligible' | 'blocked'; reason?: string; verified: 'real-account' | 'contract' | 'none' }[]; triples: { coordinator: string; worker: string; reviewer: string; independence: string; verified: 'real-account' | 'contract' | 'none' }[]; counts: { eligiblePairs: number; contractPassed: number; realPassed: number; unverified: number } } {
  // The agents in the order the entries first name them
  const agents = [...new Set(eligible.map((e) => e.agentId))]
  const checks = new Map(agents.map((id) => [id, Object.fromEntries(COLLABORATION_ROLES.map((role) => [role, roleCheck(eligible, id, role)])) as Record<(typeof COLLABORATION_ROLES)[number], RoleCheck>]))
  const check = (id: string, role: (typeof COLLABORATION_ROLES)[number]): RoleCheck => checks.get(id)![role]

  const pairs = agents.flatMap((coordinator) =>
    agents.map((worker) => {
      const c = check(coordinator, 'coordinator')
      const w = check(worker, 'worker')
      const why = [...(c.eligible ? [] : [`coordinator: ${c.reason}`]), ...(w.eligible ? [] : [`worker: ${w.reason}`])]
      return {
        coordinator,
        worker,
        status: why.length === 0 ? ('eligible' as const) : ('blocked' as const),
        ...(why.length > 0 ? { reason: why.join('; ') } : {}),
        verified: verifiedOf(evidence.collaborations, coordinator, worker)
      }
    })
  )
  // Eligible pairs first, each part in coordinator then worker order (sort is stable)
  pairs.sort((x, y) => Number(y.status === 'eligible') - Number(x.status === 'eligible'))
  const open = pairs.filter((p) => p.status === 'eligible')

  const reviewers = agents.filter((id) => check(id, 'reviewer').eligible)
  const triples = open.flatMap((p) =>
    reviewers.map((reviewer) => {
      // independenceOf's rule at the catalog agent's level: the same agent as the worker is never called independent,
      // whichever of its accounts or registrations either runs on
      const independence: ReviewIndependence = reviewer === p.worker ? 'same-agent-separate-session' : 'cross-agent'
      return { coordinator: p.coordinator, worker: p.worker, reviewer, independence, verified: verifiedOf(evidence.collaborations, p.coordinator, p.worker, reviewer) }
    })
  )

  return {
    pairs,
    triples,
    counts: {
      eligiblePairs: open.length,
      contractPassed: open.filter((p) => p.verified === 'contract').length,
      realPassed: open.filter((p) => p.verified === 'real-account').length,
      unverified: open.filter((p) => p.verified === 'none').length
    }
  }
}

/** An agent with no account or registration, which `agents eligible` leaves out for having nothing to name: one entry per
 *  collaboration role, none eligible, each with its row's reason (AUTH_REQUIRED or NOT_REGISTERED). Its instance is the
 *  empty one (an account instance of no account, or the catalog's own launch command) and its `ref` is empty: nothing
 *  names it, and neither leaves the matrix. */
function uninstanced(row: AgentRow): EligibleAgent[] {
  const entry = entryOf(row)
  if (entry === undefined) return []
  const instance: AgentInstance =
    entry.provider !== undefined
      ? { kind: 'account', provider: entry.provider, accountIds: [] }
      : {
          kind: 'external',
          id: '',
          name: entry.name,
          command: entry.launch?.command ?? '',
          args: [...(entry.launch?.args ?? [])],
          ...(entry.presetKey !== undefined ? { preset: entry.presetKey } : {})
        }
  return COLLABORATION_ROLES.map((role) => {
    const { status, reason } = row.roles[role]
    const statusReason = statusReasonOf(entry, role, status)
    return {
      agentId: row.agentId,
      instance,
      role,
      eligible: false,
      status,
      ...(statusReason !== undefined ? { statusReason } : {}),
      reason: reason ?? 'no account or registration',
      ref: ''
    }
  })
}

/** What `agents matrix` reads for a Run: the entries `agents eligible` gives there, and an agent with no account or
 *  registration as well (uninstanced), so every row of `agents list` is a candidate and none is dropped. In the order of
 *  `agents list`. */
export function matrixEntries(
  s: OrchState,
  input: { runId?: string; rows: AgentRow[]; callerSandboxed: boolean; platform?: NodeJS.Platform }
): EligibleAgent[] {
  const listed = eligibleAgents(s, input)
  return input.rows.flatMap((row) => (row.instances.length > 0 ? listed.filter((e) => e.agentId === row.agentId) : uninstanced(row)))
}
