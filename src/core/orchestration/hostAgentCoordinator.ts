// The app's orchestration commands that make, start or stop a Job's Antigravity or OpenCode coordinator (release step 2,
// Task 3b). The app runs its own commands in main, whose copy of the command layer has no agent terminals
// (`OrchServerDeps.agentTerminals` is the Host's alone), so New Run with an agent coordinator answered 409 from the app,
// and a ▶, resume or stop of such a Job's Run never reached the Host's agent branch. Main sends them to the Host, as it
// sends the agents' (hostAgents.ts) and GitHub's (hostGitHub.ts). So is a Job that has other computers, whoever coordinates
// it: the brief its coordinator starts with says what each of them offers, and only the Host can ask them. Any other Claude
// or Codex coordinator's Job, a Job with none, and an id this state does not hold stay here. Node-free.
import { appCoordinatorOf } from './appCoordinator'
import type { OrchState } from './state'
import type { Job } from './types'

const idOf = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

/** The Job of the Run this id names, or undefined. */
const jobOfRun = (s: OrchState, id: unknown): Job | undefined => {
  const runId = idOf(id)
  const run = runId === null ? undefined : s.runs.find((r) => r.id === runId)
  return run && s.jobs.find((j) => j.id === run.jobId)
}

/** The Job this id names, or undefined. */
const jobNamed = (s: OrchState, id: unknown): Job | undefined => {
  const jobId = idOf(id)
  return jobId === null ? undefined : s.jobs.find((j) => j.id === jobId)
}

const byHost = (job: Job | undefined): boolean => appCoordinatorOf(job)?.kind === 'agent' || job?.computers !== undefined

export function needsHostAgentCoordinator(s: OrchState, cmd: string, args: Record<string, unknown>): boolean {
  switch (cmd) {
    // A Job made with an agent coordinator (`coordinatorAgentArgs`, which asks the agent terminals). jobs-create forwards
    // to run-create, and the two source commands to jobs-create. The Host checks the value.
    case 'run-create':
    case 'jobs-create':
    case 'jobs-create-from-source':
    case 'jobs-create-from-issue':
      return args.coordinatorAgent !== undefined
    // Each starts a Run's coordinator (handToCoordinator), or stops one (retireCoordinator): run-start by a Run id (its
    // row's ▶) or a Job id, as the command reads it
    case 'run-start':
      return byHost(jobOfRun(s, args.run) ?? jobNamed(s, args.run))
    // run-spawn retires the latest Run's coordinator for a fire, then starts the new Run's; jobs-run forwards to run-start
    // or run-spawn. Both by a Job id.
    case 'run-spawn':
      return byHost(jobNamed(s, args.run))
    case 'jobs-run':
      return byHost(jobNamed(s, args.id))
    case 'runs-resume':
    case 'runs-stop':
      return byHost(jobOfRun(s, args.id))
    case 'run-coordinator-stop':
      return byHost(jobOfRun(s, args.run))
    default:
      return false
  }
}

/** How long the app waits for the Host to answer one of them: a start's Run worktree, the agent's version read (5 s, and
 *  15 s more for an OpenCode read afresh, host/agentTerminals.ts) and its launch, or a resume's wait for the stop before it
 *  (RESUME_STOP_WAIT_MS, 10 s), with room for the Host to answer. The default 15 s would read a slow start as lost. */
export const AGENT_COORDINATOR_ROUTE_MS = 2 * 60_000
