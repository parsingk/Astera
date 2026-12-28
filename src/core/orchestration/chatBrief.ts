// The inputs of a coordinator's brief and the chat coordinator brief of a Run as it stands now. One place builds both,
// so the brief `startAndAttach` (command.ts) sends and the one a checkpoint restart sends a replacing chat can never
// drift: same objective, concurrency, Task count, convergence, GitHub lifecycle, Job id and worker account.
import { appCoordinatorOf, type AppCoordinator } from './appCoordinator'
import { buildChatHandoverPrompt } from './chatHandover'
import { policyOf } from './convergence'
import type { BriefComputers, HandoverInput } from './handover'
import type { OrchState } from './state'
import { DEFAULT_CONCURRENCY, type Job } from './types'

/** What the brief of `runId` is built from, read on `state` (the state that holds the Run and its Tasks as they are). */
export function coordinatorBriefInput(state: OrchState, job: Job, runId: string, coord: AppCoordinator, computers?: BriefComputers): HandoverInput {
  return {
    ...(computers ? { computers } : {}),
    runId,
    objective: job.objective,
    concurrency: job.concurrency ?? DEFAULT_CONCURRENCY,
    taskCount: state.tasks.filter((t) => t.runId === runId).length,
    // policyOf, never `convergence !== undefined`: a hand-edited "convergence": null is no policy
    convergence: policyOf(state, { runId }) !== null,
    githubLifecycle: job.github !== undefined,
    jobId: job.id,
    // An agent runs on no account: its planning section names the worker account it may use instead (release step 2)
    ...(coord.kind === 'account'
      ? { accountId: coord.id }
      : // An empty worker account is none, as appCoordinatorOf reads an empty id
        { coordinator: 'agent' as const, ...(job.workerAccountId ? { workerAccountId: job.workerAccountId } : {}) })
  }
}

/** The chat coordinator brief for the Run whose `coordinatorSessionId` is `sessionId`, or null: no unfinished Run holds
 *  the slot, its Job no longer exists, or the Job is not coordinated from a chat. `computers` asks a Job's other computers. */
export async function chatCoordinatorBriefOf(state: OrchState, sessionId: string, computers: (job: Job) => Promise<BriefComputers | undefined>): Promise<string | null> {
  const run = state.runs.find((r) => r.coordinatorSessionId === sessionId)
  if (!run || run.endedAt !== undefined) return null
  const job = state.jobs.find((j) => j.id === run.jobId)
  if (!job || job.coordinatorAgentKind !== 'chat') return null
  const coord = appCoordinatorOf(job)
  if (coord?.kind !== 'agent') return null
  return buildChatHandoverPrompt(coordinatorBriefInput(state, job, run.id, coord, await computers(job)))
}
