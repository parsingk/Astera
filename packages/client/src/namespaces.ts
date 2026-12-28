// The typed namespaces on the client (SDK spec §5): each method sends the Host command and arguments the public CLI
// sends (docs/superpowers/specs/2026-10-12-sdk-1c-command-reference.md §A), does the pre-reads MCP does (a project
// id to its folder), and answers in the DTO shapes of types.ts. Lists come back as `{ items }`; a wait's ending is
// data, not an error.
import path from 'node:path'
import type { CallOptions, CallResult } from './client.js'
import { DEFAULT_WAIT_TIMEOUT_MS, FOLLOW_WINDOW_MS, TIMEOUT_HEADROOM_MS } from './deadlines.js'
import { AsteraError } from './errors.js'
import { HOST_FEATURE_AGENT_COORDINATOR, HOST_FEATURE_EXTERNAL_AGENTS, HOST_FEATURE_TASK_REVIEWER } from './protocol.js'
import { createEventsApi, stoppable, type EventsApi } from './events.js'
import { eventKey } from './follow.js'
import { publicEvent } from './shape.js'
import type {
  Agent,
  AgentDetail,
  DelegatedTask,
  RevisedTask,
  ReviewRequested,
  CancelledTask,
  EligibleAgent,
  CollaborationResult,
  AgentProfile,
  AnsweredQuestion,
  ConvergencePolicy,
  Job,
  JobWithRun,
  ListResult,
  Progress,
  Project,
  Provider,
  Question,
  Run,
  RunCompletion,
  RunEvent,
  StopResult,
  Task,
  TaskDetail,
  TaskStatus,
  WaitEnding,
  WaitResult,
  WaitTimeout
} from './types.js'

export interface ReadOptions {
  readonly signal?: AbortSignal
  /** How long to wait for the answer, in ms (`CallOptions.timeoutMs`). */
  readonly timeoutMs?: number
}

export interface WriteOptions extends ReadOptions {
  /** Makes a retry safe while the same Host is up: the Host runs the command once per id (`CallOptions.requestId`). */
  readonly requestId?: string
}

export interface WaitOptions {
  readonly signal?: AbortSignal
  /** How long the Host waits, in ms. Default: the Host's own (1 hour). The client waits past it. */
  readonly timeoutMs?: number
}

/** A Job's state as `jobs.list` filters it (the CLI's `jobs list --status`). */
export type JobState = 'pending' | 'paused' | 'scheduled' | 'waiting' | 'running' | 'completed' | 'failed'

/** Who coordinates a Job's Runs: one account, a provider's default account, or a registered agent that opens in a terminal
 *  (its `ext_` id, from `agents.list`) with the Claude or Codex account its workers run on. An agent needs a Host that
 *  announces `agent-coordinator`. */
export type Coordinator =
  | { readonly accountId: string; readonly provider?: never; readonly agentId?: never; readonly workerAccountId?: never }
  | { readonly provider: Provider; readonly accountId?: never; readonly agentId?: never; readonly workerAccountId?: never }
  | { readonly agentId: string; readonly workerAccountId?: string; readonly accountId?: never; readonly provider?: never }

interface CreateJobFields {
  readonly objective: string
  /** Who coordinates the Job's Runs. None means a Job that runs only the Tasks added to it (the CLI's default). */
  readonly coordinator?: Coordinator
  readonly concurrency?: number
  /** Repair and recheck failing Tasks: `true` for the Host's defaults, or a policy. */
  readonly convergence?: true | ConvergencePolicy
  /** The agent profile its Tasks run as unless a Task names its own: an id or a name (`agentProfiles.list`). It does not
   *  pick the coordinator. */
  readonly agentProfileId?: string
}

/** Where the work happens: a project id (its folder is looked up) or an absolute folder, exactly one. A relative
 *  folder is refused: the Host would resolve it against its own folder, not the caller's. */
export type CreateJobInput = CreateJobFields &
  ({ readonly projectId: string; readonly cwd?: never } | { readonly cwd: string; readonly projectId?: never })

export interface ProjectsApi {
  list(options?: ReadOptions): Promise<ListResult<Project>>
  get(projectId: string, options?: ReadOptions): Promise<Project>
}

export interface JobsApi {
  list(filter?: { readonly status?: JobState; readonly projectId?: string }, options?: ReadOptions): Promise<ListResult<Job>>
  get(jobId: string, options?: ReadOptions): Promise<JobWithRun>
  create(input: CreateJobInput, options?: WriteOptions): Promise<Job>
  run(jobId: string, options?: WriteOptions): Promise<Run>
  /** Until the latest Run ends, needs a person, or the Host's deadline passes. */
  wait(jobId: string, options?: WaitOptions): Promise<WaitResult>
}

interface CreateTaskFields {
  readonly spec: string
  readonly title?: string
  readonly deps?: readonly string[]
  readonly parentId?: string
  /** The accounts to run it on, in failover order. Default: its agent profile's accounts (its own `agentProfileId`, or
   *  its Job's), else the Job's coordinator account, else the worker account of the agent that coordinates it. */
  readonly accountIds?: readonly string[]
  /** Run configurations to check the work with, in order. */
  readonly validate?: readonly string[]
  /** Ask for a review of the work. */
  readonly review?: boolean
  /** The agent profile it runs as, an id or a name. Without `accountIds` the Task runs on the profile's accounts. A Task
   *  names none to run as its Job's profile. */
  readonly agentProfileId?: string
  /** An external agent a person registered in Astera's Settings, Agents (`ext_` and 8 hex), that works the Task in the Run
   *  folder instead of accounts. Give it or `accountIds` and `agentProfileId`, not both. */
  readonly externalAgentId?: string
  /** Who reviews it, kept as the Task's own reviewer: one account id or one external agent's `ext_` id, one that
   *  `agents.eligible({ runId, role: 'reviewer' })` lists as eligible. It decides every review of the Task, `review`'s
   *  included; without it Astera's settings decide, as before. Needs a Host that announces `task-reviewer`. */
  readonly reviewer?: string
}

/** Whose Task: a Job's definition (`jobId`) or a Run's (`runId`), exactly one. */
export type CreateTaskInput = CreateTaskFields &
  ({ readonly jobId: string; readonly runId?: never } | { readonly runId: string; readonly jobId?: never })

/** `tasks.delegate` (universal agents Task 10): a Task in a Run for any eligible agent, which Astera places itself. */
export interface DelegateTaskInput {
  readonly runId: string
  /** The work, in full. The Task's spec is this, then the criteria under `## Acceptance criteria`. */
  readonly objective: string
  /** Who works it: account ids in failover order, or an external agent's `ext_` id, one that
   *  `agents.eligible({ runId, role: 'worker' })` lists as eligible. */
  readonly agent: string | readonly string[]
  /** What the result must meet: 1 to 20 criteria of at most 500 characters. */
  readonly acceptance?: readonly string[]
  /** The checks the result must pass before it counts as done, as `tasks.add` takes them: run configuration ids, or
   *  `plugin:<id>` for a completion check plugin. */
  readonly validate?: readonly string[]
  /** A short name. Default: the objective's first line. */
  readonly title?: string
  /** The ids of the Tasks it waits for. */
  readonly deps?: readonly string[]
  /** Ask for a review of the work. */
  readonly review?: boolean
  /** Who reviews it, checked as `agent` is against the reviewer role; kept on the Task. */
  readonly reviewer?: string | readonly string[]
  /** Unique in the Run, and kept on the Task: a retry with the same key and input answers the Task it made
   *  (`deduplicated: true`) and starts nothing, after the Host restarts too. The same key with other input is refused. */
  readonly key?: string
}

/** One step of `runs.follow`: an event of the Run's timeline, then its ending last. */
export type FollowItem = { readonly event: RunEvent } | { readonly ending: WaitEnding | WaitTimeout }

export interface RunsApi {
  list(filter?: { readonly jobId?: string }, options?: ReadOptions): Promise<ListResult<Run>>
  get(runId: string, options?: ReadOptions): Promise<Run>
  /** Until the Run ends, needs a person, or the Host's deadline passes. */
  wait(runId: string, options?: WaitOptions): Promise<WaitResult>
  /** The Run's events as they happen, each once, and its ending last; a timeout ending at `timeoutMs` (default an
   *  hour). An AbortSignal ends it with its reason. */
  follow(runId: string, options?: WaitOptions): AsyncIterable<FollowItem>
  /** Releases the Run's workers and pauses it (a Run has no cancel: `resume` takes it back). */
  stop(runId: string, options?: WriteOptions): Promise<StopResult>
  resume(runId: string, options?: WriteOptions): Promise<Run>
}

export interface TasksApi {
  list(
    filter?: { readonly runId?: string; readonly status?: TaskStatus; readonly ready?: boolean; readonly brief?: boolean },
    options?: ReadOptions
  ): Promise<ListResult<Task>>
  get(taskId: string, options?: ReadOptions): Promise<TaskDetail>
  create(input: CreateTaskInput, options?: WriteOptions): Promise<Task>
  /** Hands a Task to any eligible agent with the criteria it must meet. Astera places it whoever drives the Run, a Run
   *  its coordinator drives included. Inside an agent session only the Run's coordinator may; a worker is refused. */
  delegate(input: DelegateTaskInput, options?: WriteOptions): Promise<DelegatedTask>
  /** What a Task came to (universal agents Task 11): the worker's own `report` (untrusted words) apart from what Astera
   *  `observed` itself, with `limitations` where something is not recorded. The last attempt of the current revision, or of
   *  `revision`. Inside an agent session a worker may read only a Task of a Run it works on. */
  result(taskId: string, input?: { readonly revision?: number }, options?: ReadOptions): Promise<CollaborationResult>
  /** Sends a completed, failed or blocked Task back to its agent with `instruction`, as its next revision (universal
   *  agents Task 12): at most five after the first. A Run that has ended runs again. Refused while a lifecycle Task
   *  carries the Run, an attempt is open, a Task built on it has started, its folder is gone, or nobody would place the
   *  next attempt (a Task Astera does not place, in a Run whose coordinator is no longer running; in a Run a person made
   *  from their own shell the answer's `placedBy: 'hand'` says they start it); a completed Task is refused
   *  too once its Run was merged or carried through GitHub. Its last checks and review are cleared, so the revision is
   *  checked afresh with a budget of its own. With `key` a retry answers the revision it made. Inside an agent session
   *  only the Run's coordinator may; a worker is refused. */
  revise(taskId: string, input: { readonly instruction: string; readonly key?: string }, options?: WriteOptions): Promise<RevisedTask>
  /** Puts a Task's current revision before `reviewer` (universal agents Task 13): an account id or an external agent's
   *  `ext_` id that `agents.eligible` lists as an eligible reviewer for its Run, for any agent that did the work. It is kept
   *  as the Task's reviewer, so its later reviews are that reviewer's too. A completed Task goes back to reviewing and
   *  Astera starts the review, over the range from the Task's own base to the head its last attempt recorded; a Task still
   *  validating, or reviewing before its review started, keeps the reviewer for the review to come (`queued: true`). A
   *  Task blocked because its chosen reviewer could not start takes another the same way. The verdict is read as every review's is. `revision` must be the current one (an
   *  earlier one is superseded); `requireIndependent` refuses the agent that did the work. Refused as `tasks.revise` is
   *  once the work has moved on. Inside an agent session only the Run's coordinator may; a worker is refused. */
  review(
    taskId: string,
    input: { readonly reviewer: string; readonly revision?: number; readonly requireIndependent?: boolean },
    options?: WriteOptions
  ): Promise<ReviewRequested>
  /** Stops a Task's work (universal agents Task 14): each open attempt, its work or its review, is closed and its
   *  process stopped, and the Task fails with its `cancelled` record. `confirmed` is true only once the end of every
   *  process it stopped was seen, or at once when nothing was running; the answer waits a few seconds for it, and an end
   *  seen later still confirms it (`tasks.result` says `unknown` until then). The Tasks built on it stay pending, listed
   *  in `dependents`. A second cancel answers the first record with `repeated: true`. Refused for a completed Task, one
   *  that already failed otherwise, a lifecycle Task, a session held by worker-retain, and a worker still starting.
   *  Inside an agent session only the Run's coordinator may; a worker is refused. */
  cancel(taskId: string, input?: { readonly reason?: string }, options?: WriteOptions): Promise<CancelledTask>
}

export interface QuestionsApi {
  /** `status` in the Host's words: `open` or `resolved`. */
  list(filter?: { readonly runId?: string; readonly taskId?: string; readonly status?: 'open' | 'resolved' }, options?: ReadOptions): Promise<ListResult<Question>>
  get(questionId: string, options?: ReadOptions): Promise<Question>
  answer(questionId: string, input: { readonly answer: string }, options?: WriteOptions): Promise<AnsweredQuestion>
}

export interface AgentProfilesApi {
  list(options?: ReadOptions): Promise<ListResult<AgentProfile>>
  /** One profile, by its id or its name (names are matched without regard to case). */
  get(idOrName: string, options?: ReadOptions): Promise<AgentProfile>
}

/** The agents Astera knows (universal agents Task 6), read only: whether a program is installed is asked only by
 *  `astera agents doctor`, which no SDK method sends. */
export interface AgentsApi {
  /** Every agent: the built-in ones in a fixed order, then each registered agent that matches no preset. */
  list(options?: ReadOptions): Promise<ListResult<Agent>>
  /** One agent by its id from `list`, or a registration's `ext_` id, with every capability and its evidence. */
  inspect(agentId: string, options?: ReadOptions): Promise<AgentDetail>
  /** Who may take which role (worker, reviewer or coordinator), and why not (universal agents Task 9): one entry per
   *  account and registration and role, eligible ones first. `runId` brings in the Run's Job being sandboxed. */
  eligible(input?: { runId?: string; role?: 'worker' | 'reviewer' | 'coordinator' }, options?: ReadOptions): Promise<ListResult<EligibleAgent>>
}

export interface CompletionApi {
  /** Where each Task of a Run stands on its way to done. Read only: whether work is done stays Astera's call. */
  get(runId: string, options?: ReadOptions): Promise<RunCompletion>
}

export interface Namespaces {
  readonly projects: ProjectsApi
  readonly jobs: JobsApi
  readonly runs: RunsApi
  readonly tasks: TasksApi
  readonly questions: QuestionsApi
  readonly completion: CompletionApi
  readonly agentProfiles: AgentProfilesApi
  readonly agents: AgentsApi
  readonly events: EventsApi
}

type Call = (cmd: string, args?: Record<string, unknown>, options?: CallOptions) => Promise<CallResult>

const CONVERGENCE_KNOBS = ['maxFixAttempts', 'maxReviewRounds', 'blockingSeverity', 'maxTotalMinutes'] as const
const PROVIDERS: readonly string[] = ['claude', 'codex']
/** The longest Host deadline a wait may name: the client waits past it by the headroom, inside setTimeout's range. */
const MAX_WAIT_MS = 2 ** 31 - 1 - TIMEOUT_HEADROOM_MS

const invalid = (message: string): AsteraError => new AsteraError('INVALID_ARGUMENTS', message)
/** The Host answered in a shape this method does not promise: say so rather than hand it on as the promised one. */
const unexpected = (cmd: string, what: string): AsteraError => new AsteraError('FAILED', `the Host answered ${cmd} with ${what}`)
/** A plain object: not null, not an array. */
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A list of ids the Host takes comma-joined: non-empty, and no id empty or holding a comma. */
const idList = (name: string, value: readonly unknown[]): string => {
  if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== 'string' || v.length === 0 || v.includes(',')))
    throw invalid(`${name} is a non-empty list of ids, none empty or holding a comma`)
  return value.join(',')
}

/** A required id or text: a non-empty string. */
const need = (name: string, value: unknown): string => {
  if (typeof value !== 'string' || value.length === 0) throw invalid(`${name} is required (a non-empty string)`)
  return value
}

/** Only the call options that were given: an absent one must not reach `call` as `undefined`. */
const callOptions = (o: WriteOptions | undefined): CallOptions => ({
  ...(o?.signal !== undefined ? { signal: o.signal } : {}),
  ...(o?.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}),
  ...(o?.requestId !== undefined ? { requestId: o.requestId } : {})
})
/** A read's options: never a request id, which only a write may carry. */
const readOptions = (o: ReadOptions | undefined): CallOptions => callOptions(o === undefined ? undefined : { signal: o.signal, timeoutMs: o.timeoutMs })

/** `features` is the connected Host's, read per use: a reconnect may reach another Host. `closed` is the client's
 *  close(), which ends a subscription waiting to try again. */
export function createNamespaces(call: Call, features: () => readonly string[], closed?: AbortSignal): Namespaces {
  const body = async <T>(cmd: string, args: Record<string, unknown>, o: CallOptions): Promise<T> => (await call(cmd, args, o)).body as T
  const list = async <T>(cmd: string, args: Record<string, unknown>, o: CallOptions): Promise<ListResult<T>> => {
    const items = await body<unknown>(cmd, args, o)
    if (!Array.isArray(items)) throw unexpected(cmd, 'something that is not a list')
    return { items: items as T[] }
  }
  /** A project id's folder, which is what the Host's `jobs-create` and `jobs-list --project` take. */
  const folderOf = async (projectId: string, o: CallOptions): Promise<string> => {
    const folder = (await body<Partial<Record<string, unknown>>>('projects-get', { id: projectId }, readOptions(o))).path
    if (typeof folder !== 'string' || folder === '') throw unexpected('projects-get', `a project without a folder (${projectId})`)
    return folder
  }
  const waitArgs = (id: string, o: WaitOptions | undefined): Record<string, unknown> => {
    const ms = o?.timeoutMs
    if (ms !== undefined && (!Number.isInteger(ms) || ms <= 0 || ms > MAX_WAIT_MS))
      throw invalid(`timeoutMs must be a whole number of milliseconds from 1 to ${MAX_WAIT_MS}, not ${String(ms)}`)
    return { id, ...(ms !== undefined ? { timeoutMs: ms } : {}) }
  }
  const waitOptions = (o: WaitOptions | undefined): CallOptions => (o?.signal !== undefined ? { signal: o.signal } : {})

  const projects: ProjectsApi = {
    list: (o) => list<Project>('projects-list', {}, readOptions(o)),
    get: async (projectId, o) => body<Project>('projects-get', { id: need('projectId', projectId) }, readOptions(o))
  }

  const jobs: JobsApi = {
    list: async (filter = {}, o) => {
      const r = readOptions(o)
      const project = filter.projectId !== undefined ? await folderOf(need('projectId', filter.projectId), r) : undefined
      return list<Job>('jobs-list', { ...(filter.status !== undefined ? { status: filter.status } : {}), ...(project !== undefined ? { project } : {}) }, r)
    },
    get: async (jobId, o) => body<JobWithRun>('jobs-get', { id: need('jobId', jobId) }, readOptions(o)),
    create: async (input, o) => {
      const objective = need('objective', input.objective)
      if ((input.projectId === undefined) === (input.cwd === undefined)) throw invalid('give exactly one of projectId or cwd')
      if (input.cwd !== undefined && !path.isAbsolute(need('cwd', input.cwd)))
        throw invalid(`cwd must be an absolute folder: the Host would resolve '${input.cwd}' against its own folder`)
      const given = input.coordinator as unknown
      if (given !== undefined && !isRecord(given)) throw invalid('coordinator is { accountId }, { provider } or { agentId }')
      const coordinator = given as { accountId?: unknown; provider?: unknown; agentId?: unknown; workerAccountId?: unknown } | undefined
      const policy = input.convergence as unknown
      if (policy !== undefined && policy !== true && !isRecord(policy)) throw invalid('convergence is true or a policy object')
      if (coordinator !== undefined) {
        const hasAccount = coordinator.accountId !== undefined
        const hasProvider = coordinator.provider !== undefined
        const hasAgent = coordinator.agentId !== undefined
        if (Number(hasAccount) + Number(hasProvider) + Number(hasAgent) !== 1)
          throw invalid('coordinator is { accountId }, { provider } or { agentId }, exactly one of them')
        if (hasAccount) need('coordinator.accountId', coordinator.accountId)
        if (hasProvider && !PROVIDERS.includes(String(coordinator.provider))) throw invalid(`coordinator.provider is one of ${PROVIDERS.join(', ')}`)
        if (hasAgent) need('coordinator.agentId', coordinator.agentId)
        if (coordinator.workerAccountId !== undefined) {
          if (!hasAgent) throw invalid('coordinator.workerAccountId goes with coordinator.agentId')
          need('coordinator.workerAccountId', coordinator.workerAccountId)
        }
        // An older Host ignores both arguments and makes a Job with no coordinator: refused before anything is sent
        if (hasAgent && !features().includes(HOST_FEATURE_AGENT_COORDINATOR))
          throw new AsteraError('VERSION_MISMATCH', `this Host cannot start an agent coordinator (no '${HOST_FEATURE_AGENT_COORDINATOR}' feature): it is older than this SDK, or it cannot start agent terminals; update or restart the Astera app`)
      }
      const profile = input.agentProfileId !== undefined ? need('agentProfileId', input.agentProfileId) : undefined
      const cwd = input.cwd !== undefined ? input.cwd : await folderOf(need('projectId', input.projectId), callOptions(o))
      const args: Record<string, unknown> = {
        objective,
        cwd,
        ...(coordinator?.accountId !== undefined ? { coordinatorAccount: coordinator.accountId } : {}),
        ...(coordinator?.provider !== undefined ? { coordinatorProvider: coordinator.provider } : {}),
        ...(coordinator?.agentId !== undefined ? { coordinatorAgent: coordinator.agentId } : {}),
        ...(coordinator?.workerAccountId !== undefined ? { workerAccount: coordinator.workerAccountId } : {}),
        ...(input.concurrency !== undefined ? { concurrency: input.concurrency } : {}),
        ...(policy !== undefined ? { convergence: true } : {}),
        ...(isRecord(policy) ? Object.fromEntries(CONVERGENCE_KNOBS.filter((k) => policy[k] !== undefined).map((k) => [k, policy[k]])) : {}),
        ...(profile !== undefined ? { agentProfile: profile } : {})
      }
      return body<Job>('jobs-create', args, callOptions(o))
    },
    run: async (jobId, o) => {
      const run = await body<unknown>('jobs-run', { id: need('jobId', jobId) }, callOptions(o))
      // The Host hands back its inner run-start answer when it finds no Run after starting one (a race with a delete)
      if (!isRecord(run) || typeof run.id !== 'string' || typeof run.jobId !== 'string' || typeof run.ordinal !== 'number')
        throw unexpected('jobs-run', 'something that is not a Run; read the Job with jobs.get')
      return run as unknown as Run
    },
    wait: async (jobId, o) => body<WaitResult>('jobs-wait', waitArgs(need('jobId', jobId), o), waitOptions(o))
  }

  /** One `runs-follow` answer. */
  interface FollowPage {
    runId?: string
    jobId?: string
    progress?: Progress
    count?: number
    events?: RunEvent[]
    ending?: WaitEnding | null
  }

  /** The CLI's follow (src/cli/follow.ts followRun): windows of `runs-follow` on one connection, each event once by
   *  `eventKey` though the Host answers the whole timeline when anything is new, the ending last. */
  async function* follow(runId: string, o: WaitOptions = {}): AsyncGenerator<FollowItem> {
    const id = need('runId', runId)
    const total = waitArgs(id, o).timeoutMs as number | undefined
    const deadline = Date.now() + (total ?? DEFAULT_WAIT_TIMEOUT_MS)
    const shown = new Set<string>()
    // The count the Host last answered: it can pass how many were shown, by the lines a full log no longer keeps
    let seen = 0
    for (;;) {
      const waitMs = Math.max(0, Math.min(FOLLOW_WINDOW_MS, deadline - Date.now()))
      const page = await body<FollowPage>('runs-follow', { id, seen, waitMs }, { ...waitOptions(o), timeoutMs: waitMs + TIMEOUT_HEADROOM_MS })
      for (const e of page.events ?? []) {
        const key = eventKey(e)
        if (shown.has(key)) continue
        shown.add(key)
        yield { event: publicEvent(e) as RunEvent }
      }
      seen = Math.max(shown.size, page.count ?? 0)
      if (page.ending) {
        yield { ending: page.ending }
        return
      }
      if (Date.now() >= deadline) {
        yield { ending: { state: 'timeout', runId: page.runId ?? id, jobId: page.jobId, progress: page.progress ?? { done: 0, total: 0 } } }
        return
      }
    }
  }

  const runs: RunsApi = {
    list: async (filter = {}, o) => list<Run>('runs-list', filter.jobId !== undefined ? { job: need('jobId', filter.jobId) } : {}, readOptions(o)),
    get: async (runId, o) => body<Run>('runs-get', { id: need('runId', runId) }, readOptions(o)),
    wait: async (runId, o) => body<WaitResult>('runs-wait', waitArgs(need('runId', runId), o), waitOptions(o)),
    // return() while a window waits ends that window's call too (events.ts stoppable)
    follow: (runId, o = {}) => stoppable((signal) => follow(runId, { ...o, signal }), o.signal),
    stop: async (runId, o) => body<StopResult>('runs-stop', { id: need('runId', runId) }, callOptions(o)),
    resume: async (runId, o) => body<Run>('runs-resume', { id: need('runId', runId) }, callOptions(o))
  }

  const tasks: TasksApi = {
    list: async (filter = {}, o) =>
      list<Task>(
        'tasks-list',
        {
          ...(filter.runId !== undefined ? { run: need('runId', filter.runId) } : {}),
          ...(filter.status !== undefined ? { status: filter.status } : {}),
          ...(filter.ready === true ? { ready: true } : {}),
          ...(filter.brief === true ? { brief: true } : {})
        },
        readOptions(o)
      ),
    get: async (taskId, o) => body<TaskDetail>('tasks-get', { id: need('taskId', taskId) }, readOptions(o)),
    create: async (input, o) => {
      if ((input.jobId === undefined) === (input.runId === undefined)) throw invalid('give exactly one of jobId or runId')
      const owner = input.jobId !== undefined ? { job: need('jobId', input.jobId) } : { run: need('runId', input.runId) }
      const spec = need('spec', input.spec)
      const validate = input.validate !== undefined ? idList('validate', input.validate) : undefined
      if (input.title !== undefined) need('title', input.title)
      if (input.parentId !== undefined) need('parentId', input.parentId)
      if (input.deps !== undefined && (!Array.isArray(input.deps) || input.deps.some((d) => typeof d !== 'string' || d.length === 0)))
        throw invalid('deps is a list of Task ids, none empty')
      const profile = input.agentProfileId !== undefined ? need('agentProfileId', input.agentProfileId) : undefined
      const external = input.externalAgentId !== undefined ? need('externalAgentId', input.externalAgentId) : undefined
      // An older Host ignores the argument and runs the Task on accounts (final review M10): refused before anything is sent
      if (external !== undefined && !features().includes(HOST_FEATURE_EXTERNAL_AGENTS))
        throw new AsteraError('VERSION_MISMATCH', `this Host cannot give a Task to an external agent (no '${HOST_FEATURE_EXTERNAL_AGENTS}' feature); update the Astera app`)
      const reviewer = input.reviewer !== undefined ? need('reviewer', input.reviewer) : undefined
      // The same for a Task's own reviewer (universal agents Task 18): an older Host would make the Task without it
      if (reviewer !== undefined && !features().includes(HOST_FEATURE_TASK_REVIEWER))
        throw new AsteraError('VERSION_MISMATCH', `this Host cannot give a Task its own reviewer (no '${HOST_FEATURE_TASK_REVIEWER}' feature); update the Astera app`)
      let account = input.accountIds !== undefined ? idList('accountIds', input.accountIds) : undefined
      // A profile named here gives the Task its accounts, so the Host needs no account; an external agent needs none
      if (account === undefined && profile === undefined && external === undefined) {
        // MCP's default (create_task): the Job's profile, which the Host reads itself, else the Job's coordinator
        // account, else the worker account of the agent that coordinates it. The Host takes a Run id for jobs-get too.
        const job = await body<JobWithRun>('jobs-get', { id: input.jobId ?? input.runId }, readOptions(o))
        if (typeof job.agentProfileId !== 'string' || job.agentProfileId === '') {
          const fallback = [job.coordinatorAccountId, job.workerAccountId].find((x): x is string => typeof x === 'string' && x !== '')
          if (fallback === undefined) throw invalid('accountIds is required: this Job has no coordinator account to default to')
          account = fallback
        }
      }
      const args: Record<string, unknown> = {
        ...owner,
        spec,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.deps !== undefined && input.deps.length > 0 ? { deps: [...input.deps] } : {}),
        ...(input.parentId !== undefined ? { parent: input.parentId } : {}),
        ...(account !== undefined ? { account } : {}),
        ...(validate !== undefined ? { validate } : {}),
        ...(input.review === true ? { review: true } : {}),
        ...(profile !== undefined ? { agentProfile: profile } : {}),
        ...(external !== undefined ? { externalAgent: external } : {}),
        ...(reviewer !== undefined ? { reviewer } : {})
      }
      return body<Task>('tasks-add', args, callOptions(o))
    },
    result: async (taskId, input, o) => {
      const task = need('taskId', taskId)
      if (input?.revision !== undefined && (!Number.isInteger(input.revision) || input.revision < 1)) throw invalid('revision is a whole number from 1')
      const got = await body<unknown>('tasks-result', { task, ...(input?.revision !== undefined ? { revision: input.revision } : {}) }, readOptions(o))
      if (!isRecord(got) || !isRecord(got.observed)) throw unexpected('tasks-result', 'something that is not a Task result')
      return got as unknown as CollaborationResult
    },
    delegate: async (input, o) => {
      const who = (name: string, v: string | readonly string[]): string => (typeof v === 'string' ? need(name, v) : idList(name, v))
      const run = need('runId', input.runId)
      const objective = need('objective', input.objective)
      const agent = who('agent', input.agent)
      const reviewer = input.reviewer !== undefined ? who('reviewer', input.reviewer) : undefined
      const validate = input.validate !== undefined ? idList('validate', input.validate) : undefined
      if (input.acceptance !== undefined && (!Array.isArray(input.acceptance) || input.acceptance.some((c) => typeof c !== 'string')))
        throw invalid('acceptance is a list of criteria')
      if (input.title !== undefined) need('title', input.title)
      if (input.key !== undefined) need('key', input.key)
      if (input.deps !== undefined && (!Array.isArray(input.deps) || input.deps.some((d) => typeof d !== 'string' || d.length === 0)))
        throw invalid('deps is a list of Task ids, none empty')
      const args: Record<string, unknown> = {
        run,
        objective,
        agent,
        ...(input.acceptance !== undefined ? { acceptance: [...input.acceptance] } : {}),
        ...(validate !== undefined ? { validate } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.deps !== undefined && input.deps.length > 0 ? { deps: [...input.deps] } : {}),
        ...(input.review === true ? { review: true } : {}),
        ...(reviewer !== undefined ? { reviewer } : {}),
        ...(input.key !== undefined ? { key: input.key } : {})
      }
      const made = await body<unknown>('tasks-delegate', args, callOptions(o))
      if (!isRecord(made) || !isRecord(made.task)) throw unexpected('tasks-delegate', 'something that is not a delegated Task')
      return made as unknown as DelegatedTask
    },
    revise: async (taskId, input, o) => {
      const task = need('taskId', taskId)
      const asked: Record<string, unknown> = isRecord(input) ? input : {}
      const instruction = need('instruction', asked.instruction)
      if (asked.key !== undefined) need('key', asked.key)
      const args = { task, instruction, ...(asked.key !== undefined ? { key: asked.key } : {}) }
      const made = await body<unknown>('tasks-revise', args, callOptions(o))
      if (!isRecord(made) || !isRecord(made.task) || typeof made.revision !== 'number') throw unexpected('tasks-revise', 'something that is not a revised Task')
      return made as unknown as RevisedTask
    },
    review: async (taskId, input, o) => {
      const task = need('taskId', taskId)
      const asked: Record<string, unknown> = isRecord(input) ? input : {}
      const reviewer = need('reviewer', asked.reviewer)
      const revision = asked.revision
      if (revision !== undefined && (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1)) throw invalid('revision is a whole number from 1')
      const args = { task, reviewer, ...(revision !== undefined ? { revision } : {}), ...(asked.requireIndependent === true ? { requireIndependent: true } : {}) }
      const made = await body<unknown>('tasks-review', args, callOptions(o))
      if (!isRecord(made) || !isRecord(made.task) || !isRecord(made.review)) throw unexpected('tasks-review', 'something that is not a requested review')
      return made as unknown as ReviewRequested
    },
    cancel: async (taskId, input, o) => {
      const task = need('taskId', taskId)
      const asked: Record<string, unknown> = isRecord(input) ? input : {}
      if (asked.reason !== undefined) need('reason', asked.reason)
      const args = { task, ...(asked.reason !== undefined ? { reason: asked.reason } : {}) }
      const made = await body<unknown>('tasks-cancel', args, callOptions(o))
      if (!isRecord(made) || !isRecord(made.task) || !isRecord(made.cancelled) || !Array.isArray(made.dependents))
        throw unexpected('tasks-cancel', 'something that is not a cancelled Task')
      return made as unknown as CancelledTask
    }
  }

  const questions: QuestionsApi = {
    list: async (filter = {}, o) =>
      list<Question>(
        'questions-list',
        {
          ...(filter.runId !== undefined ? { run: need('runId', filter.runId) } : {}),
          ...(filter.taskId !== undefined ? { task: need('taskId', filter.taskId) } : {}),
          ...(filter.status !== undefined ? { status: filter.status } : {})
        },
        readOptions(o)
      ),
    get: async (questionId, o) => body<Question>('questions-get', { id: need('questionId', questionId) }, readOptions(o)),
    answer: async (questionId, input, o) =>
      body<AnsweredQuestion>('questions-answer', { id: need('questionId', questionId), answer: need('answer', input.answer) }, callOptions(o))
  }

  const completion: CompletionApi = {
    get: async (runId, o) => body<RunCompletion>('runs-completion', { id: need('runId', runId) }, readOptions(o))
  }

  const agentProfiles: AgentProfilesApi = {
    list: async (o) => {
      const listed = await body<{ profiles?: unknown }>('agent-profiles-list', {}, readOptions(o))
      if (!Array.isArray(listed?.profiles)) throw unexpected('agent-profiles-list', 'something that is not a list of profiles')
      return { items: listed.profiles as AgentProfile[] }
    },
    get: async (idOrName, o) => {
      const found = await body<{ profile?: unknown }>('agent-profiles-get', { idOrName: need('idOrName', idOrName) }, readOptions(o))
      if (!isRecord(found?.profile)) throw unexpected('agent-profiles-get', 'something that is not a profile')
      return found.profile as unknown as AgentProfile
    }
  }

  const agents: AgentsApi = {
    list: async (o) => {
      const listed = await body<unknown>('agents-list', {}, readOptions(o))
      if (!Array.isArray(listed)) throw unexpected('agents-list', 'something that is not a list of agents')
      return { items: listed as Agent[] }
    },
    inspect: async (agentId, o) => {
      const found = await body<unknown>('agents-inspect', { agent: need('agentId', agentId) }, readOptions(o))
      if (!isRecord(found)) throw unexpected('agents-inspect', 'something that is not an agent')
      return found as unknown as AgentDetail
    },
    eligible: async (input, o) => {
      const listed = await body<unknown>(
        'agents-eligible',
        { ...(input?.runId !== undefined ? { run: need('runId', input.runId) } : {}), ...(input?.role !== undefined ? { role: input.role } : {}) },
        readOptions(o)
      )
      if (!Array.isArray(listed)) throw unexpected('agents-eligible', 'something that is not a list of eligible agents')
      return { items: listed as EligibleAgent[] }
    }
  }

  return { projects, jobs, runs, tasks, questions, completion, agentProfiles, agents, events: createEventsApi(call, features, closed !== undefined ? { closed } : {}) }
}
