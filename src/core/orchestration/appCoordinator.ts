import type { Job } from './types'

/** Who Astera starts as a Job's coordinator: a Claude/Codex account, or a registered agent (`ext_` id) that opens a
 *  terminal session. */
export type AppCoordinator = { kind: 'account'; id: string } | { kind: 'agent'; id: string }

/** The coordinator Astera starts for this Job, or undefined when it starts none. The one place that asks, so a check
 *  does not read `coordinatorAccountId` alone and miss an agent. A hand-edited file with both fields gets the account, and
 *  an empty id names none, as the start sites read it before an agent could coordinate (release step 2). */
export function appCoordinatorOf(job: Pick<Job, 'coordinatorAccountId' | 'coordinatorAgentId'> | undefined): AppCoordinator | undefined {
  if (job?.coordinatorAccountId) return { kind: 'account', id: job.coordinatorAccountId }
  if (job?.coordinatorAgentId) return { kind: 'agent', id: job.coordinatorAgentId }
  return undefined
}
