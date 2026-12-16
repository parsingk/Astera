// Who may take which collaboration role in a Run, and why not (universal agents Task 9, `agents eligible`). One
// entry per (instance, role): an account instance gives one entry per account id, an external one a single entry
// named by its `ext_` id. Pure over the rows (view.ts) and the orchestration state: nothing is started and nothing is
// asked of the installed program, so it reads like `agents list`. No pair of agents is named here: what decides is the
// catalog entry's role status and the policy `resolveAgent` applies (kind, role, sandbox).
import type { OrchState } from '../orchestration/state'
import { BUILTIN_CATALOG, customEntry } from './catalog'
import { resolveAgent, type AdmissionContext, type AgentInstance } from './resolve'
import type { Availability, CatalogEntry, Role } from './types'
import type { AgentRow } from './view'

/** The roles a Task or Run hands to another agent, in the order they are listed. `interactive` is no such role. */
export const COLLABORATION_ROLES = ['worker', 'reviewer', 'coordinator'] as const satisfies readonly Role[]

export interface EligibleAgent {
  agentId: string
  /** The one instance this entry is for: an account instance holds only the account `ref` names. */
  instance: AgentInstance
  role: Role
  eligible: boolean
  /** The catalog's status for this role, unchanged: `unverified` stays `unverified`. */
  status: Availability
  /** Why the status is short of `supported`, as the catalog gives it for this role (`contract tests only`, `not run`, or
   *  why it is unsupported); present whenever the status is not `supported`, eligible or not (universal agents Task 18). */
  statusReason?: string
  /** Why it is not eligible; only on an entry that is not. */
  reason?: string
  /** Which session an external coordinator entry is for: a terminal one (`astera` from its shell) or a chat one (the Astera tools handed to its chat). Absent on every other entry. */
  kind?: 'terminal' | 'chat'
  /** What `task-delegate --agent` and `task-review --reviewer` take: an account id, or an `ext_` id. */
  ref: string
}

/** The catalog entry a row is of: a built-in one, or a registered agent's `custom.<ext id>`. */
export const entryOf = (row: AgentRow): CatalogEntry | undefined =>
  row.agentId.startsWith('custom.') ? customEntry(row.agentId, row.name) : BUILTIN_CATALOG.find((e) => e.id === row.agentId)

/** The catalog's own words for a role status short of `supported`, as resolveAgent reads them for an unsupported role. */
export const statusReasonOf = (entry: CatalogEntry, role: Role, status: Availability): string | undefined =>
  status === 'supported' ? undefined : (entry.capabilities.roles[role].reason ?? (status === 'unsupported' ? 'not supported' : undefined))

/** Whether the Run's Job runs in a sandbox (Job.sandboxed, the mark `task-create` refuses an external agent by). A Job id
 *  stands for the Job itself, as task-create takes one for a Task of the Job's plan (universal agents Task 18). */
export function runJobSandboxed(s: OrchState, runId: string | undefined): boolean {
  if (runId === undefined) return false
  const jobId = s.runs.find((r) => r.id === runId)?.jobId ?? (s.jobs.some((j) => j.id === runId) ? runId : undefined)
  return jobId !== undefined && s.jobs.some((j) => j.id === jobId && j.sandboxed === true)
}

export function eligibleAgents(
  s: OrchState,
  input: { runId?: string; role?: Role; rows: AgentRow[]; callerSandboxed: boolean; platform?: NodeJS.Platform }
): EligibleAgent[] {
  const ctx: AdmissionContext = {
    platform: input.platform ?? process.platform,
    jobSandboxed: runJobSandboxed(s, input.runId),
    callerSandboxed: input.callerSandboxed
  }
  const roles: readonly Role[] = input.role !== undefined ? [input.role] : COLLABORATION_ROLES
  const out: { e: EligibleAgent; order: number }[] = []
  let order = 0
  for (const row of input.rows) {
    const entry = entryOf(row)
    if (entry === undefined) continue
    // One (instance, ref) at a time: an account instance is narrowed to each of its accounts
    const refs: { instance: AgentInstance; ref: string }[] = row.instances.flatMap((i): { instance: AgentInstance; ref: string }[] =>
      i.kind === 'account' ? i.accountIds.map((id) => ({ instance: { ...i, accountIds: [id] }, ref: id })) : [{ instance: i, ref: i.id }]
    )
    for (const { instance, ref } of refs) {
      const resolved = resolveAgent(entry, instance, ctx)
      for (const role of roles) {
        const a = resolved.roles[role]
        const statusReason = statusReasonOf(entry, role, a.status)
        out.push({
          e: {
            agentId: row.agentId,
            instance,
            role,
            eligible: a.eligible,
            status: a.status,
            ...(statusReason !== undefined ? { statusReason } : {}),
            ...(a.reason !== undefined ? { reason: a.reason } : {}),
            ...(instance.kind === 'external' && role === 'coordinator' ? { kind: 'terminal' as const } : {}),
            ref
          },
          order: order++
        })
        if (instance.kind === 'external' && role === 'coordinator') {
          const cc = entry.capabilities.chatCoordinator
          const ccReason = cc.reason ?? (cc.status === 'unsupported' ? 'not supported' : undefined)
          out.push({
            e: {
              agentId: row.agentId,
              instance,
              role,
              eligible: resolved.chatCoordinator.eligible,
              status: resolved.chatCoordinator.status,
              ...(ccReason !== undefined ? { statusReason: ccReason } : {}),
              ...(resolved.chatCoordinator.reason !== undefined ? { reason: resolved.chatCoordinator.reason } : {}),
              kind: 'chat',
              ref
            },
            order: order++
          })
        }
      }
    }
  }
  const roleRank = (r: Role): number => COLLABORATION_ROLES.indexOf(r as (typeof COLLABORATION_ROLES)[number])
  const rowRank = new Map(input.rows.map((r, i) => [r.agentId, i]))
  // Eligible first, then the rows' (catalog) order, role order, ref; `order` keeps ties as they came
  out.sort(
    (x, y) =>
      Number(y.e.eligible) - Number(x.e.eligible) ||
      (rowRank.get(x.e.agentId) ?? 0) - (rowRank.get(y.e.agentId) ?? 0) ||
      roleRank(x.e.role) - roleRank(y.e.role) ||
      (x.e.ref < y.e.ref ? -1 : x.e.ref > y.e.ref ? 1 : 0) ||
      x.order - y.order
  )
  return out.map((x) => x.e)
}
