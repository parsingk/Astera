// What a paired phone is shown of this computer (Mobile M1 design §8): the state cut down to the projects it was given, and
// the parts of the command layer its reads may use. The cut is one place, before any command runs, so an answer cannot carry
// what its command does not have. **The world is for reading only**: a change runs on the whole state, or the projects left
// out would be written away with it, and its target is looked up in the world first (`phoneTargetIn`).
import type { HostSession, OrchServerDeps } from '../orchestration/command'
import { jobInProject } from '../orchestration/projects'
import { permissionQuestions, type OrchState } from '../orchestration/state'
import type { AsteraEvent } from '../publicContract'
import type { CheckResult, Dispatch, Gate, Job, JobRun, Message, Task } from '../orchestration/types'
import type { PhoneGrant } from '../remote/phoneGrant'
import type { PhoneTarget } from './phoneGate'

/** The longest name a Job's objective gives. */
const NAME_MAX = 120

function pick<T extends object, K extends keyof T>(from: T, keys: readonly K[]): Pick<T, K> {
  const out = {} as Pick<T, K>
  for (const k of keys) if (from[k] !== undefined) out[k] = from[k]
  return out
}

// Names and states, chosen field by field: a field added to a record later is a text until somebody adds it here
const CHECK_NAMES = ['configId', 'name', 'status', 'exitCode', 'startedAt', 'endedAt', 'unstable', 'skipped', 'unknown'] as const satisfies readonly (keyof CheckResult)[]
const jobNames = (j: Job): Job => ({
  ...pick(j, ['id', 'cwd', 'projectId', 'createdAt', 'concurrency', 'coordinatorAccountId', 'coordinatorAgentId', 'coordinatorAgentKind', 'workerAccountId', 'autoDispatch', 'schedule', 'fireCount', 'pendingStart', 'paused', 'convergence']),
  objective: j.objective.split('\n', 1)[0].slice(0, NAME_MAX)
})
const runNames = (r: JobRun): JobRun =>
  pick(r, ['id', 'jobId', 'ordinal', 'createdAt', 'coordinatorSessionId', 'coordinatorStop', 'coordinatorStartingAt', 'externalCoordinatorSessionId', 'endedAt', 'mergedAt', 'worktree', 'paused', 'autoDispatch'])
const taskNames = (t: Task): Task => ({
  ...pick(t, ['id', 'runId', 'jobId', 'title', 'deps', 'parentId', 'status', 'kind', 'accountIds', 'externalAgentId', 'revision', 'validateConfigId', 'validateConfigIds', 'reviewRequested', 'consecutiveFailures', 'createdAt', 'updatedAt']),
  spec: '',
  // Which of a review's findings block is what turned the work down (runChecks.ts): without them it would read as passed
  ...(t.reviewIssues ? { reviewIssues: t.reviewIssues.map((i) => ({ ...pick(i, ['id', 'severity', 'blocking']), title: '', description: '' })) } : {}),
  ...(t.checks ? { checks: t.checks.map((c) => pick(c, CHECK_NAMES)) } : {})
})
const dispatchNames = (d: Dispatch): Dispatch => ({
  ...pick(d, ['id', 'taskId', 'provider', 'accountId', 'sessionId', 'cwd', 'retryOf', 'startedAt', 'workerState', 'outcome', 'endedAt', 'closedBy', 'exitObserved', 'limitResetsAt', 'retained', 'review', 'revision', 'externalAgent', 'externalReviewer', 'superseded']),
  ...(d.resumes ? { resumes: d.resumes.map((r) => pick(r, ['stoppedAt', 'reason', 'resetsAt', 'fromAccountId', 'resumedAt', 'toAccountId'])) } : {}),
  specPath: ''
})
const messageNames = (m: Message): Message => ({ ...pick(m, ['id', 'runId', 'type', 'taskId', 'dispatchId', 'outcome', 'answered', 'createdAt']), subject: '', body: '' })
const gateNames = (g: Gate): Gate => ({ ...pick(g, ['id', 'runId', 'taskId', 'kind', 'status', 'createdAt', 'resolvedAt', 'resolvedBy']), question: '' })

/** The state as this phone reads it. Whose a Job is, is judged on the whole state: a Job that names no project belongs to
 *  the nearest root that holds its folder, and a root left out would give it to the one around it. */
export function phoneWorld(s: OrchState, grant: PhoneGrant): OrchState {
  const projects = s.projects.filter((p) => grant.projects.includes(p.id))
  const jobs = s.jobs.filter((j) => projects.some((p) => jobInProject(s, j, p)))
  const jobIds = new Set(jobs.map((j) => j.id))
  const runs = s.runs.filter((r) => jobIds.has(r.jobId))
  const runIds = new Set(runs.map((r) => r.id))
  const tasks = s.tasks.filter((t) => (t.runId !== undefined ? runIds.has(t.runId) : t.jobId !== undefined && jobIds.has(t.jobId)))
  const taskIds = new Set(tasks.map((t) => t.id))
  const dispatches = s.dispatches.filter((d) => taskIds.has(d.taskId))
  const messages = s.messages.filter((m) => runIds.has(m.runId))
  const deliveries = s.deliveries.filter((d) => runIds.has(d.runId))
  const gates = s.gates.filter((g) => runIds.has(g.runId))
  if (!grant.namesOnly) return { projects, jobs, runs, tasks, dispatches, messages, deliveries, gates }
  return {
    projects,
    jobs: jobs.map(jobNames),
    runs: runs.map(runNames),
    tasks: tasks.map(taskNames),
    dispatches: dispatches.map(dispatchNames),
    messages: messages.map(messageNames),
    deliveries,
    gates: gates.map(gateNames)
  }
}

/** Whether a phone may be told of an event: of a Job by the rule its lists go by, of a session by the project the event names.
 *  Judged on the whole state as it is now, so a Job made while a phone waits is heard of. */
export function phoneHears(s: OrchState, e: Pick<AsteraEvent, 'jobId' | 'projectId'>, grant: PhoneGrant): boolean {
  const mine = s.projects.filter((p) => grant.projects.includes(p.id))
  if (e.jobId === undefined) return mine.some((p) => p.id === e.projectId)
  const job = s.jobs.find((j) => j.id === e.jobId)
  return job !== undefined && mine.some((p) => jobInProject(s, job, p))
}

/** A session as a phone lists it: what it is called, where it belongs and how it is. Not how this computer holds it. */
export function phoneSessionRow(s: HostSession, projectId: string, mark?: string): Record<string, unknown> {
  return {
    ...pick(s, ['id', 'kind', 'title', 'customTitle', 'accountId', 'cwd', 'alive', 'state', 'provider', 'skipsChecks', 'sandboxed', 'lifecycle']),
    projectId,
    ...(s.agent ? { agent: { id: s.agent.id, name: s.agent.name, ...(mark ? { mark } : {}) } } : {})
  }
}

/** Whether what a command names is in the phone's world. `projectOf` answers a session's project by its id. What is not
 *  there and what is another project's answer alike. */
export async function phoneTargetIn(target: PhoneTarget, args: Record<string, unknown>, world: OrchState, projectOf: (sessionId: string) => Promise<string | undefined>): Promise<boolean> {
  const id = target === 'project' ? args.project : target === 'task' ? args.task : args.id
  if (typeof id !== 'string' || id === '') return false
  const has = (list: readonly { id: string }[]): boolean => list.some((x) => x.id === id)
  switch (target) {
    case 'project':
      return has(world.projects)
    case 'job':
      return has(world.jobs)
    case 'run':
      return has(world.runs)
    case 'task':
      return has(world.tasks)
    case 'question':
      return has(world.gates) || permissionQuestions(world).some((q) => q.question.id === id)
    case 'session': {
      const project = await projectOf(id)
      return project !== undefined && world.projects.some((p) => p.id === project)
    }
  }
}

/** The command layer's parts a phone's read may use, named one by one, over its world. Nothing here starts, writes or types,
 *  and a part a command comes to need later is missing until it is named. `hidden`: whether a file in a Task's folder is of a
 *  project that is not the Task's. */
export function phoneReadDeps(deps: OrchServerDeps, world: () => OrchState, hidden: (folder: string, rel: string) => boolean): OrchServerDeps {
  const closed = (name: string) => async (): Promise<never> => {
    throw new Error(`a phone's read does not reach ${name}`)
  }
  const { files, resultFiles, computers } = deps
  return {
    getState: world,
    setState: closed('the state'),
    startWorker: closed('a worker'),
    releaseWorker: closed('a worker'),
    readWorker: closed('a worker’s output'),
    readSession: closed('a screen'),
    readChat: closed('a chat'),
    listAccounts: (provider, opts) => deps.listAccounts(provider, opts),
    ...pick(deps, ['now', 'log', 'changes', 'auditWrites', 'spentTokens', 'blockedSessions', 'readAgentProfiles', 'sessionTurn', 'agents', 'listSessions', 'acpSessions', 'agentTerminals']),
    ...(resultFiles && {
      resultFiles: {
        kept: closed('what a delete takes'),
        list: (span) => resultFiles.list(span, (rel) => hidden(span.folder, rel)),
        chunk: (span, file, a) => resultFiles.chunk(span, file, a, (rel) => hidden(span.folder, rel))
      }
    }),
    ...(computers && {
      computers: { media: (work, cmd, args) => computers.media(work, cmd, args), paired: closed('the computers'), read: closed('the computers'), keptByApp: () => false }
    }),
    ...(files && {
      files: {
        list: closed('a folder'),
        read: closed('a file'),
        write: closed('a file'),
        search: closed('a search'),
        find: closed('a search'),
        changes: closed('changes'),
        diff: closed('changes'),
        // Never a file that holds a login, whoever asks
        image: (root, rel) => files.image(root, rel, { credentials: false }),
        ...(files.chunk && { chunk: (root, rel, a) => files.chunk!(root, rel, a, { credentials: false }) })
      }
    })
  }
}
