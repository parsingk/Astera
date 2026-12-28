// One Task with its attempts (MCP design §3b), for the MCP get_task tool through the Host command
// `tasks-get`. The Task's own fields go through the CLI's public allowlist; the attempts carry no
// session id and no worker output.
import { TASK_PUBLIC_FIELDS } from './cliPublic'
import { placedOn } from './computerView'
import type { OrchState } from './state'
import type { Provider } from '../providers/meta'
import type { Outcome, RepairReason } from './types'

export interface TaskAttempt {
  id: string
  provider: Provider
  accountId: string
  repair?: RepairReason
  review?: true
  /** The external reviewer that made this review attempt; `provider` and `accountId` above are then placeholders */
  externalReviewer?: { id: string; name: string }
  /** The other computer this attempt ran on, by name. `accountId` is then empty: its accounts are not this one's */
  computer?: string
  /** The external agent that worked this attempt (Phase 5 A1); `provider` and `accountId` are then placeholders */
  externalAgent?: { id: string; name: string }
  outcome?: Outcome
  startedAt: string
  endedAt?: string
  /** This attempt's worker shows a permission prompt a person has to answer in Astera. Only on an
   *  open attempt, and only where the caller can read its session (command.ts `waitingForApprovalIn`). */
  waitingForApproval?: true
  /** The agent profile this attempt's worker ran as, by its id (Dispatch.agentProfileId). */
  agentProfileId?: string
}

export type TaskDetail = Record<string, unknown> & { attempts: TaskAttempt[]; openQuestionId?: string }

/** `waiting`: the ids of the Dispatches whose worker shows a permission prompt now. */
export function taskDetailOf(s: OrchState, taskId: string, waiting: ReadonlySet<string> = new Set()): TaskDetail | null {
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task) return null
  const out: Record<string, unknown> = {}
  for (const f of TASK_PUBLIC_FIELDS) if (f in task) out[f] = (task as unknown as Record<string, unknown>)[f]
  const attempts = s.dispatches
    .filter((d) => d.taskId === taskId)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .map(
      (d): TaskAttempt => ({
        id: d.id,
        provider: d.provider,
        accountId: d.accountId,
        ...(d.repair !== undefined ? { repair: d.repair } : {}),
        ...(d.review === true ? { review: true as const } : {}),
        ...(d.remote !== undefined ? { computer: d.remote.computer } : {}),
        ...(d.externalReviewer !== undefined ? { externalReviewer: d.externalReviewer } : {}),
        ...(d.externalAgent !== undefined ? { externalAgent: d.externalAgent } : {}),
        ...(d.outcome !== undefined ? { outcome: d.outcome } : {}),
        startedAt: d.startedAt,
        ...(d.endedAt !== undefined ? { endedAt: d.endedAt } : {}),
        ...(waiting.has(d.id) ? { waitingForApproval: true as const } : {}),
        ...(d.agentProfileId !== undefined ? { agentProfileId: d.agentProfileId } : {})
      })
    )
  const open = s.gates.find((g) => g.taskId === taskId && g.status === 'open')
  const computer = placedOn(s, task)
  return { ...out, ...(computer !== undefined ? { computer } : {}), attempts, ...(open ? { openQuestionId: open.id } : {}) }
}
