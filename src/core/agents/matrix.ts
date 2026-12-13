// The collaboration matrix (universal agents Task 19, spec §12.1 "Collaboration coverage"): every agent as a coordinator
// against every agent as a worker, each directed pair eligible or blocked and why, every eligible reviewer over each
// eligible pair, and the records that show a pair or triple ran, contract and real-account kept apart (§10.1.3). Pure
// over the entries `agents eligible` gives: the pairs are the cartesian product of the agents those entries name, so a
// new agent adds its pairs and no pair is written down anywhere. What decides a pair is each agent's own role entry; what
// verifies it is only a collaboration record of that pair (EVIDENCE.collaborations), never what each agent showed in its
// role alone. That role evidence is tallied per role, apart.
import type { OrchState } from '../orchestration/state'
import type { ReviewIndependence } from '../orchestration/types'
import { eligibleAgents, entryOf, statusReasonOf, COLLABORATION_ROLES, type EligibleAgent } from './eligible'
import { ACP_CLASS, recordsOf, type CollaborationRecord, type EVIDENCE } from './evidence'
import { catalogEntry } from './catalog'
import type { AgentInstance } from './resolve'
import type { Role } from './types'
import type { AgentRow } from './view'

type CollaborationRole = (typeof COLLABORATION_ROLES)[number]
/** The kinds of record that show a pair or triple ran, each kept on its own. */
export type RunRecordKind = 'contract' | 'real-account'

export interface MatrixPair {
  coordinator: string
  worker: string
  status: 'eligible' | 'blocked'
  /** Why it is blocked: `coordinator: …` and `worker: …`, the side or sides that may not, joined with `; `. */
  reason?: string
  /** The same, each side on its own; empty on an eligible pair. */
  reasons: { coordinator?: string; worker?: string }
  /** The best kind of record of this pair, for a reader that wants one word; `records` has every kind. */
  verified: 'real-account' | 'contract' | 'none'
  /** Every kind of record of this pair (alone or with a reviewer), each once, sorted; empty when none. */
  records: RunRecordKind[]
}

export interface MatrixTriple {
  coordinator: string
  worker: string
  reviewer: string
  /** `same-agent-separate-session` when the reviewer is the worker's catalog agent, whatever account either runs on. */
  independence: string
  verified: 'real-account' | 'contract' | 'none'
  /** Every kind of record of this very triple, each once, sorted. */
  records: RunRecordKind[]
}

/** One role over the catalog agents eligible for it: how many, and how many of those have a real-account or a contract
 *  record of that role (an agent with both counts in both), or neither. */
export interface RoleTally {
  eligible: number
  realAccount: number
  contract: number
  unverified: number
}

export interface CollaborationMatrix {
  pairs: MatrixPair[]
  triples: MatrixTriple[]
  /** Over the eligible pairs. `contractPassed` and `realPassed` are counted apart, so a pair with both kinds of record is
   *  in both; `unverified` is the pairs with neither. */
  counts: { eligiblePairs: number; contractPassed: number; realPassed: number; unverified: number }
  /** Per role, over the eligible catalog agents, from their role evidence. It verifies no pair. */
  roles: Record<CollaborationRole, RoleTally>
}

type RoleCheck = { eligible: true } | { eligible: false; reason: string }

/** Whether any entry of the agent may take the role: one candidate per catalog agent, whatever its accounts or
 *  registrations. When none may, their reasons, each once. */
function roleCheck(eligible: EligibleAgent[], agentId: string, role: Role): RoleCheck {
  const mine = eligible.filter((e) => e.agentId === agentId && e.role === role)
  if (mine.some((e) => e.eligible)) return { eligible: true }
  if (mine.length === 0) return { eligible: false, reason: `nothing lists it for the ${role} role` }
  return { eligible: false, reason: [...new Set(mine.map((e) => e.reason ?? 'not eligible'))].join('; ') }
}

const kindsOf = (kinds: readonly RunRecordKind[]): RunRecordKind[] => [...new Set(kinds)].sort()

/** Whether a record's agent names this agent: its own catalog id, or the class `acp` (ACP_CLASS), which names every agent
 *  whose integration is ACP, a built-in ACP entry or a registered custom one, and no other. */
const names = (recorded: string, agentId: string): boolean =>
  recorded === agentId || (recorded === ACP_CLASS && (agentId.startsWith('custom.') || catalogEntry(agentId)?.kind === 'acp'))

/** The kinds of record of this pair (or, given a reviewer, this triple). A triple's record shows its pair ran too; a
 *  pair's record shows no reviewer did. */
function recordsOfRun(records: readonly CollaborationRecord[], coordinator: string, worker: string, reviewer?: string): RunRecordKind[] {
  return kindsOf(
    records
      .filter((r) => names(r.coordinator, coordinator) && names(r.worker, worker) && (reviewer === undefined || (r.reviewer !== undefined && names(r.reviewer, reviewer))))
      .map((r) => r.kind)
  )
}

const best = (kinds: readonly RunRecordKind[]): MatrixPair['verified'] => (kinds.includes('real-account') ? 'real-account' : kinds.includes('contract') ? 'contract' : 'none')

export function collaborationMatrix(eligible: EligibleAgent[], evidence: typeof EVIDENCE): CollaborationMatrix {
  // The agents in the order the entries first name them
  const agents = [...new Set(eligible.map((e) => e.agentId))]
  const checks = new Map(
    agents.map((id) => [id, Object.fromEntries(COLLABORATION_ROLES.map((role) => [role, roleCheck(eligible, id, role)])) as Record<CollaborationRole, RoleCheck>])
  )
  const check = (id: string, role: CollaborationRole): RoleCheck => checks.get(id)![role]

  const pairs = agents.flatMap((coordinator) =>
    agents.map((worker): MatrixPair => {
      const c = check(coordinator, 'coordinator')
      const w = check(worker, 'worker')
      const reasons = { ...(c.eligible ? {} : { coordinator: c.reason }), ...(w.eligible ? {} : { worker: w.reason }) }
      const why = [...(c.eligible ? [] : [`coordinator: ${c.reason}`]), ...(w.eligible ? [] : [`worker: ${w.reason}`])]
      const records = recordsOfRun(evidence.collaborations, coordinator, worker)
      return {
        coordinator,
        worker,
        status: why.length === 0 ? 'eligible' : 'blocked',
        ...(why.length > 0 ? { reason: why.join('; ') } : {}),
        reasons,
        verified: best(records),
        records
      }
    })
  )
  // Eligible pairs first, each part in coordinator then worker order (sort is stable)
  pairs.sort((x, y) => Number(y.status === 'eligible') - Number(x.status === 'eligible'))
  const open = pairs.filter((p) => p.status === 'eligible')

  const reviewers = agents.filter((id) => check(id, 'reviewer').eligible)
  const triples = open.flatMap((p) =>
    reviewers.map((reviewer): MatrixTriple => {
      // independenceOf's rule at the catalog agent's level: the same agent as the worker is never called independent,
      // whichever of its accounts or registrations either runs on
      const independence: ReviewIndependence = reviewer === p.worker ? 'same-agent-separate-session' : 'cross-agent'
      const records = recordsOfRun(evidence.collaborations, p.coordinator, p.worker, reviewer)
      return { coordinator: p.coordinator, worker: p.worker, reviewer, independence, verified: best(records), records }
    })
  )

  // Each role's evidence as the catalog reads it (recordsOf), for the agents eligible for that role
  const roles = Object.fromEntries(
    COLLABORATION_ROLES.map((role) => {
      const kinds = agents.filter((id) => check(id, role).eligible).map((id) => kindsOf(recordsOf(evidence, id, `role:${role}`).map((r) => r.kind)))
      const tally: RoleTally = {
        eligible: kinds.length,
        realAccount: kinds.filter((k) => k.includes('real-account')).length,
        contract: kinds.filter((k) => k.includes('contract')).length,
        unverified: kinds.filter((k) => k.length === 0).length
      }
      return [role, tally]
    })
  ) as Record<CollaborationRole, RoleTally>

  return {
    pairs,
    triples,
    counts: {
      eligiblePairs: open.length,
      contractPassed: open.filter((p) => p.records.includes('contract')).length,
      realPassed: open.filter((p) => p.records.includes('real-account')).length,
      unverified: open.filter((p) => p.records.length === 0).length
    },
    roles
  }
}

/** An agent with no account or registration as stand-in entries: one per collaboration role, none eligible, each with its
 *  row's reason (AUTH_REQUIRED or NOT_REGISTERED). */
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
          trusted: false,
          env: [],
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

/**
 * What `agents matrix` reads for a Run, for `collaborationMatrix` alone: the entries `agents eligible` gives there, and,
 * so that every row of `agents list` is a candidate and none is dropped, an agent with no account or registration (which
 * `agents eligible` leaves out for having nothing to name) as **stand-in entries**: one per collaboration role, none
 * eligible, each with its row's reason (AUTH_REQUIRED or NOT_REGISTERED), an empty `ref`, and an empty instance (an
 * account instance of no account, or the catalog's own launch command with an empty `ext` id). A stand-in names nothing
 * and starts nothing: never hand one to anything that delegates, reviews or shows an instance. In the order of
 * `agents list`.
 */
export function matrixEntries(
  s: OrchState,
  input: { runId?: string; rows: AgentRow[]; callerSandboxed: boolean; platform?: NodeJS.Platform }
): EligibleAgent[] {
  const listed = eligibleAgents(s, input)
  return input.rows.flatMap((row) => (row.instances.length > 0 ? listed.filter((e) => e.agentId === row.agentId) : uninstanced(row)))
}
