// The public DTOs: what the client's typed methods return, in the public shape the CLI prints (fields.ts). The app
// checks at compile time that its own objects fit these (src/core/orchestration/publicTypes.ts), so a field added,
// renamed or retyped on either side breaks its typecheck. Answers the app builds as plain records (the Job and Run
// views' derived fields, wait endings, a stop's answer) are defined here and pinned by tests.

export type Provider = 'claude' | 'codex'
export type TaskStatus = 'pending' | 'ready' | 'dispatched' | 'validating' | 'reviewing' | 'completed' | 'failed' | 'blocked'
export type Outcome = 'succeeded' | 'failed'
export type MessageType = 'status' | 'worker_done' | 'question' | 'escalation' | 'heartbeat' | 'decision_gate'
export type RepairReason = 'check-failure' | 'review-failure'
export type GateKind =
  | 'convergence-exhausted'
  | 'convergence-blocked'
  | 'check-unavailable'
  | 'github-no-ci'
  | 'github-ci-cap'
  | 'github-external-head'
  | 'github-pr-ambiguous'
  | 'github-pr-closed'
  | 'github-ci-outside'
  | 'github-carry'
export type ReviewSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info'

/** When a scheduled Job fires again. */
export type ScheduleRule =
  | { readonly kind: 'interval'; readonly minutes: number }
  | { readonly kind: 'daily'; readonly time: string }
  | { readonly kind: 'weekly'; readonly weekdays: readonly number[]; readonly time: string }
  | { readonly kind: 'monthly'; readonly days: readonly number[]; readonly time: string }

/** Repair and recheck a failing Task within these bounds. Present (even empty) means on. */
export interface ConvergencePolicy {
  readonly maxFixAttempts?: number
  readonly maxReviewRounds?: number
  readonly blockingSeverity?: 'high' | 'medium'
  readonly maxTotalMinutes?: number
}

export interface GitRange {
  readonly base?: string
  readonly head?: string
}

export interface Progress {
  /** Tasks completed. */
  readonly done: number
  readonly total: number
}

/** Tokens sessions spent, as the Host read them from what Claude and Codex write. `input` counts every input token the
 *  model read, cached ones included; `total` is `input + output`. What they cost in money is not known. */
export interface TokenTotals {
  readonly input: number
  readonly output: number
  readonly total: number
}

/** How a Job stands: `pending` before its first Run, `paused` when its latest Run is. */
export type JobOutcome = 'running' | 'completed' | 'failed' | 'paused' | 'pending'
export type RunOutcome = 'running' | 'completed' | 'failed' | 'paused'

export interface Project {
  readonly id: string
  readonly path: string
  readonly name: string
  readonly addedAt: string
}

/** A job source's item a Job was made from: the source (a plugin's id, or `github` for GitHub issues), the item's id
 *  there, how a person names it (`Linear ENG-123`), and where to open it. */
export interface JobSource {
  readonly id: string
  readonly itemId: string
  readonly label: string
  /** The item's title, as the app names the Job: someone else's text, at most 300 characters. */
  readonly title?: string
  readonly url?: string
  /** A GitHub issue's body hash and update time when the Job was made (Astera 1.4.15 and later): Astera compares them
   *  to notice an edit after the Job began. */
  readonly capturedBodyHash?: string
  readonly capturedUpdatedAt?: string
}

/** A Job's GitHub lifecycle policy (Astera 1.4.15 and later): which CI checks decide a pull request's head, and the
 *  bounds of reruns and waits. Its presence means Astera may push, open a PR and rerun CI on the Job's branches. */
export interface GitHubLifecyclePolicy {
  readonly ci: { readonly mode: 'required' | 'selected'; readonly selectedChecks?: readonly string[] }
  readonly autoRerunInfrastructureFailures: boolean
  readonly maxInfrastructureReruns: number
  readonly ciWaitMinutes: number
}

/** Where a GitHub lifecycle Run's pull request stands, or, while the Run's lifecycle Task works, where that Task stands
 *  (Astera 1.4.15 and later). */
export type GitHubLifecycleState =
  | 'unbound'
  | 'pr-bound'
  | 'ci-pending'
  | 'ci-passed'
  | 'ci-failed'
  | 'pr-merged'
  | 'pr-closed'
  | 'external-state-unavailable'
  | 'pr-ready'
  | 'awaiting-push'
  | 'repairing'
  | 'reviewing'
  | 'waiting-for-user'
  | 'exhausted'
  | 'ci-infrastructure-failure'
  | 'merge-ready'

/** Why merge-ready was withheld by the review's verdict or withdrawn by a later read (Astera 1.4.15 and later). */
export type GitHubInvalidatedReason =
  | 'not-bound'
  | 'external-state-unavailable'
  | 'pr-not-open'
  | 'head-not-pushed'
  | 'review-of-another-head'
  | 'ci-not-passed'
  | 'question-open'
  | 'local-check-failed'
  | 'local-check-skipped'
  | 'closed'
  | 'merged'
  | 'head-changed'
  | 'base-changed'
  | 'ci-failed'
  | 'checks-changed'

/** A GitHub lifecycle Run's pull request and CI, as Astera last read them. */
export interface GitHubLifecycle {
  readonly state: GitHubLifecycleState
  readonly pr?: {
    readonly number: number
    readonly url: string
    readonly isDraft: boolean
    readonly state: 'open' | 'closed' | 'merged'
    readonly mergeStateStatus?: string
    /** GitHub's own review decision (APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED); shown, never Astera's verdict. */
    readonly reviewDecision?: string
  }
  /** The PR's head commit. */
  readonly headSha?: string
  readonly ci?: {
    /** The commit these checks belong to. */
    readonly sha: string
    /** Which checks decide: the required ones, every reported one (no required checks), or the Job's selection. */
    readonly basis: 'required' | 'all-reported' | 'selected'
    readonly verdict: 'pending' | 'passed' | 'failed' | 'none'
    readonly checks: readonly { readonly name: string; readonly status: 'queued' | 'in-progress' | 'completed'; readonly conclusion?: string; readonly required: boolean }[]
  }
  /** The check that failed first; `class` (test, build, lint, typecheck, infrastructure, ...) and `summary` say why, as
   *  Astera classified it. */
  readonly failing?: { readonly check: string; readonly class?: string; readonly summary?: string; readonly detailsUrl?: string }
  readonly candidates?: readonly number[]
  readonly sourceChanged?: true
  /** Merge-ready while it holds: the head Astera's review found ready, when, and `ciOverride: 'no-ci'` when a person chose
   *  to go on without CI. */
  readonly mergeReady?: { readonly headSha: string; readonly evaluatedAt: string; readonly ciOverride?: 'no-ci' }
  /** Why merge-ready was withheld by the review's verdict or withdrawn since (`GitHubInvalidatedReason`). */
  readonly invalidated?: { readonly reason: GitHubInvalidatedReason; readonly at: string }
  /** The commit Astera last pushed. */
  readonly pushedSha?: string
  /** A head on GitHub Astera did not push, until Astera pushes again. */
  readonly externalHead?: { readonly sha?: string; readonly at: string }
  /** The pull request's base as bound, and when it was bound again after the pull request was retargeted. */
  readonly base?: { readonly branch: string; readonly reboundAt?: string }
  /** The lifecycle Task's repair attempt against the Job's budget, once it has repaired, and while a repair runs what it
   *  repairs: GitHub CI (its failing check), a local check the last round failed, or the review's findings. */
  readonly repair?: {
    readonly attempt: number
    readonly max: number
    readonly subject?: { readonly kind: 'ci'; readonly check?: string } | { readonly kind: 'local'; readonly check: string } | { readonly kind: 'review' }
  }
  /** A person chose to go on without CI for the head. */
  readonly noCi?: true
  /** Where Astera's review of the lifecycle Task stands: running, passed, or the blocking issues the last review found. */
  readonly review?: { readonly state: 'running' } | { readonly state: 'passed' } | { readonly state: 'found-issues'; readonly blocking: number }
}

export interface Job {
  readonly id: string
  readonly objective: string
  readonly cwd: string
  readonly projectId?: string
  readonly createdAt: string
  readonly concurrency?: number
  readonly coordinatorAccountId?: string
  /** A registered agent that opens in a terminal (its `ext_` id), which coordinates the Job's Runs instead of an account. */
  readonly coordinatorAgentId?: string
  /** `'chat'` when that agent coordinates from a chat session; absent, from a terminal. */
  readonly coordinatorAgentKind?: 'chat'
  /** The Claude or Codex account the agent coordinator's workers run on. Only with `coordinatorAgentId`. */
  readonly workerAccountId?: string
  readonly autoDispatch?: boolean
  readonly schedule?: ScheduleRule
  readonly fireCount?: number
  readonly pendingStart?: boolean
  readonly paused?: boolean
  readonly convergence?: ConvergencePolicy
  /** Where the Job came from: a job source and its item, set by Astera when it made the Job from that item (Astera
   *  1.4.14 and later). */
  readonly source?: JobSource
  /** The GitHub lifecycle policy, when the Job carries its work through a pull request and GitHub CI. */
  readonly github?: GitHubLifecyclePolicy
  /** The agent profile the Job's Tasks run as unless a Task names its own, by its id. It never picks the coordinator. */
  readonly agentProfileId?: string
  /** The model profile (an `mp_` id) its Tasks for an OpenCode external agent run on unless a Task names its own. */
  readonly modelProfileId?: string
  /** Derived on every read: how the Job's latest Run (or the Job itself before one) stands. */
  readonly outcome: JobOutcome
  readonly progress: Progress
  readonly questionsOpen: number
  /** `jobs.list` and `jobs.get` only, and only when there is one: the names of the archived agent profiles a scheduled
   *  Job that is not paused uses. Its fires wait instead of making a Run until they are restored. An Astera before this
   *  leaves it out. */
  readonly archivedProfiles?: readonly string[]
}

/** Why a session of a Run waits on its own screen for a person: Claude's consent for skipping permissions, a folder
 *  trust question, a sign-in, Claude's permission question, or a Codex approval. Astera answers none of them. */
export type BlockedReason = 'consent' | 'folder-trust' | 'sign-in' | 'permission-question' | 'approval'

/** One session of a Run that waits on its screen: a worker (with its Task) or the Run's coordinator, since `since`. */
export interface BlockedMark {
  readonly who: 'worker' | 'coordinator'
  readonly taskId?: string
  /** The session whose screen waits: the one to answer on (`sessions read`, `sessions input`). */
  readonly sessionId: string
  readonly reason: BlockedReason
  readonly since: string
}

export interface Run {
  readonly id: string
  readonly jobId: string
  /** From 1: the Job's first Run is 1. */
  readonly ordinal: number
  readonly createdAt: string
  readonly coordinatorSessionId?: string
  /** The folder the Run works in, when it has its own worktree. */
  readonly worktree?: string
  readonly git?: GitRange
  readonly paused?: boolean
  readonly autoDispatch?: boolean
  readonly outcome: RunOutcome
  readonly progress: Progress
  readonly questionsOpen: number
  /** `runs.get` only, and only above zero: Tasks whose worker shows a permission prompt. */
  readonly waitingForApproval?: number
  /** `runs.get` and `runs.list`, only when there is one: the sessions of the Run that wait on their own screen for a person. */
  readonly blocked?: readonly BlockedMark[]
  /** A GitHub lifecycle Job's Run only: its pull request and CI, derived on every read. */
  readonly github?: GitHubLifecycle
  /** `runs.get` only: the tokens its Tasks' sessions spent, every attempt and every session a roll moved one to. Absent
   *  when the Host read none (a session it did not run, an Astera from before token totals). */
  readonly tokens?: TokenTotals
  /** `runs.get` only: the tokens the coordinator Astera started for the Run spent, apart from `tokens`. Absent when the
   *  Host read none. */
  readonly coordinatorTokens?: TokenTotals
  /** `runs.get` only: what the external agents of the Run's attempts reported about their own usage, one entry per agent,
   *  apart from `tokens` and `coordinatorTokens` and never added to them. Absent when no attempt reported any. */
  readonly externalUsage?: readonly ExternalAgentUsage[]
}

/** What one external agent (an ACP agent registered in Settings, Agents) reported about its attempts at a Run, in the
 *  units it reported: nothing here is priced or estimated by Astera. `attempts` counts the attempts that reported any;
 *  `tokens` and `costs` are sums of what was sent (`costs` has one entry per currency the agent named), and are absent
 *  when the agent sent none. One entry per agent and model: the model provider, model, model profile and runtime its
 *  attempts ran on (`modelProviderId` `unknown` and the others null for attempts on no model profile). Astera before
 *  model profiles sent no model fields. */
export interface ExternalAgentUsage {
  readonly agentId: string
  readonly modelProviderId?: string
  readonly modelId?: string | null
  readonly modelProfileId?: string | null
  readonly runtimeId?: string
  readonly billingKind?: 'subscription' | 'metered-api' | 'local' | 'unknown'
  readonly attempts: number
  readonly tokens?: {
    readonly input?: number
    readonly output?: number
    readonly total?: number
    readonly thought?: number
    readonly cachedRead?: number
    readonly cachedWrite?: number
  }
  readonly costs?: readonly { readonly currency: string; readonly amount: number }[]
}

/** `jobs.get`: the Job, with the Run it names or its latest folded in. */
export type JobWithRun = Job & { readonly run?: Run }

/** One finding of a completion check plugin (Astera 1.4.14). */
export interface CheckDiagnostic {
  readonly file?: string
  readonly line?: number
  readonly message: string
  /** What the test failed with, from the check's test report: its first 400 characters. */
  readonly detail?: string
  readonly severity?: 'error' | 'warning'
}

/** How many tests of a check's report came to what; one that broke before it could fail is `failed`. */
export interface CheckTests {
  readonly passed: number
  readonly failed: number
  readonly skipped: number
}

export interface CheckResult {
  /** A run configuration's id, or `plugin:<pluginId>` for a completion check plugin's check. */
  readonly configId: string
  readonly name: string
  /** `error`: a plugin's check could not be made (twice), or, with `unknown`, could not tell whether the work passes;
   *  the Task waits on a `check-unavailable` question. */
  readonly status: 'passed' | 'failed' | 'timed-out' | 'not-run' | 'error'
  readonly exitCode?: number
  /** The last 4000 characters of the check's output. */
  readonly outputTail?: string
  /** From the test report the check's run configuration names, whether it passed or not. */
  readonly tests?: CheckTests
  readonly startedAt?: string
  readonly endedAt?: string
  readonly unstable?: true
  /** A plugin check's own words: what it found, or why it could not be made. */
  readonly summary?: string
  /** A plugin check's findings, at most 20; a passed check keeps none. */
  readonly diagnostics?: readonly CheckDiagnostic[]
  /** How many findings it gave, when more than `diagnostics` holds: Astera keeps 20, and a completion event lists none. */
  readonly diagnosticsTotal?: number
  /** Where a plugin check's whole report is. */
  readonly externalUrl?: string
  /** A person let the round go on without this check; its status is `not-run`. */
  readonly skipped?: true
  /** The check ran but could not tell whether this work passes (its status is `error`): its result was for another commit
   *  or for a folder holding changes in no commit, it was still pending after 30 minutes, or it said so. */
  readonly unknown?: true
  /** The commit a completion check plugin's result named, as Astera judged it. */
  readonly revision?: string
  /** That commit was not the Task's, so the result is `unknown`. */
  readonly revisionNotHead?: true
  /** The check ran outside any sandbox though the Task's workers were sandboxed: Claude Code on Windows has none. */
  readonly outsideSandbox?: true
  /** The variables Astera's Credentials list kept from the check's environment, by name, never a value. */
  readonly hiddenEnv?: readonly string[]
}

export interface ReviewIssue {
  readonly id: string
  readonly severity: ReviewSeverity
  readonly blocking: boolean
  readonly title: string
  readonly description: string
  readonly file?: string
  readonly line?: number
  readonly suggestedFix?: string
}

export interface Task {
  readonly id: string
  /** Exactly one of `runId` (a Run's Task) and `jobId` (a Job's definition Task). */
  readonly runId?: string
  readonly jobId?: string
  readonly title: string
  readonly spec: string
  readonly deps: readonly string[]
  readonly parentId?: string
  readonly status: TaskStatus
  readonly result?: string
  readonly filesModified?: readonly string[]
  readonly accountIds?: readonly string[]
  /** The external agent that works this Task instead of accounts (an `ext_` id from Settings, Agents). */
  readonly externalAgentId?: string
  /** The model profile (an `mp_` id) its OpenCode external agent runs on, read again at each attempt's start. */
  readonly modelProfileId?: string
  /** What the Task must satisfy: at most 20 criteria of at most 500 characters. */
  readonly acceptanceCriteria?: readonly string[]
  /** Who handed the Task over: a session id or `'person'`, and when. The caller's idempotency key is not published. */
  readonly delegation?: { readonly by: string; readonly at: string }
  /** The revision the Task is on; absent means 1. */
  readonly revision?: number
  readonly revisionRequests?: readonly { readonly revision: number; readonly instruction: string; readonly by: string; readonly at: string }[]
  /** Who reviews the Task: one agent (an OpenCode one on a model profile, its `mp_` id), or the accounts to choose from. */
  readonly reviewer?: { readonly agentId: string; readonly modelProfileId?: string } | { readonly accountIds: readonly string[] }
  /** Each review must be by another model than the work (`requireDifferentModel` on `tasks.add` and `tasks.delegate`):
   *  a reviewer on the same model, or one whose model is unknown, is refused when the review starts. */
  readonly requireDifferentModel?: true
  /** Cancelled with `tasks.cancel`: see TaskCancel. */
  readonly cancelled?: TaskCancel
  readonly validateConfigId?: string
  readonly validateConfigIds?: readonly string[]
  readonly checks?: readonly CheckResult[]
  /** Its checks are running again, at a person's word (`astera tasks recheck`), since `at`. `status` and `checks` stay as
   *  they are until they end. */
  readonly recheck?: { readonly at: string }
  /** Why the last such run could not be made, one line: `checks` are still the ones before it. Until the next one. */
  readonly recheckFailed?: string
  readonly reviewIssues?: readonly ReviewIssue[]
  /** Its last review ran with Claude Code's file-tool protection only: the work was sandboxed, and Claude Code has no
   *  sandbox on Windows, so the reviewer's shell ran outside one. */
  readonly reviewFileToolsOnly?: true
  /** A person's decision to pass the Task over its checks. */
  readonly completionOverride?: { readonly reason: string; readonly at: string }
  readonly consecutiveFailures: number
  /** `'lifecycle'`: the Task Astera adds once every other Task of a GitHub lifecycle Run is completed, to carry the
   *  Run through GitHub (push, draft pull request, CI, repair, review). It has no worker. Absent on every other Task. */
  readonly kind?: 'lifecycle'
  /** The agent profile the Task runs as, by its id: it decides the Task's shared MCP servers and permission prompts, and
   *  gave the Task its accounts when none were named. */
  readonly agentProfileId?: string
  readonly createdAt: string
  readonly updatedAt: string
  /** The paired computer the Task runs on, by its name there. Absent for one that runs on this computer, and in the Host's
   *  events. */
  readonly computer?: string
  /** `tasks.list({ brief: true })` only: the spec was cut to 160 characters. */
  readonly spec_truncated?: boolean
}

/** What `tasks.result` answers: the worker's words (`report`, always untrusted) apart from what Astera observed. The
 *  attempt's fields (`attempt`, `agentId`, `instance`, `modelProviderId`, `modelId`, `modelProfileId`, `modelProfileName`,
 *  `sessionId`, `report`, `observed.baseCommit`, `observed.resultCommit`, `observed.review` and `refs.diff`) are absent
 *  only for a Task cancelled before the revision's first attempt, which had none: its `status` is `cancelled` (`unknown`
 *  while the cancel is not confirmed). */
export interface CollaborationResult {
  readonly jobId: string
  readonly runId: string
  readonly taskId: string
  readonly revision: number
  /** The 1-based position of the reported attempt among the revision's attempts. */
  readonly attempt?: number
  readonly agentId?: string
  readonly instance?: AgentInstance
  /** The model profile the attempt ran on, as recorded at its start: its model provider (`ollama`), model id, profile id
   *  and name. An attempt on no model profile is `unknown`, with none of the other three, as every attempt was before
   *  model profiles. */
  readonly modelProviderId?: string
  readonly modelId?: string
  readonly modelProfileId?: string
  readonly modelProfileName?: string
  readonly sessionId?: string
  /** The paired computer the attempt ran on, by name; there is then no `sessionId`, and its checks ran there. */
  readonly computer?: string
  /** Astera's reading of the Task, never taken from the report. `unknown` is not a success. */
  readonly status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'blocked' | 'unknown'
  readonly taskStatus: TaskStatus
  readonly report?: { readonly text: string; readonly untrusted: true } | null
  readonly observed: {
    readonly baseCommit?: string
    readonly resultCommit?: string
    /** The commit `checks` ran on. */
    readonly checkedCommit?: string
    /** The commit that work is at now, or was at when the next attempt began in its folder. Read only where the work had a
     *  worktree of its own, never in the project's folder; absent when it could not be. */
    readonly currentCommit?: string
    /** The code is not what the checks ran on any more: another commit, or edits in none. */
    readonly changedSinceChecks?: true
    readonly changedPaths: readonly string[]
    readonly checks: readonly { readonly evidenceId: string; readonly configId: string; readonly exitCode?: number; readonly status: string }[]
    /** `independence` is the label recorded when the Task's own reviewer took the review (`tasks.review`, a delegation's
     *  `reviewer`), absent for the automatic choice. `modelIndependence` says whether the reviewer ran another model than
     *  the work, recorded for every review when it started; absent on an older review. */
    readonly review?: {
      readonly reviewer: string
      readonly verdict: string
      readonly blocking: number
      readonly revision: number
      readonly sameAgent: boolean
      readonly independence?: ReviewIndependenceLabel
      readonly modelIndependence?: ModelIndependenceLabel
    }
  }
  readonly acceptanceCriteria: readonly string[]
  readonly limitations: readonly string[]
  readonly refs: { readonly diff?: string; readonly checks: string; readonly transcript?: string }
}

/** What `tasks.delegate` answers: the Task with `placedBy: 'astera'` when it was made now, or with `deduplicated: true`
 *  when its key had made it before (nothing was started then). */
export interface DelegatedTask {
  readonly task: Task
  readonly placedBy?: 'astera'
  readonly deduplicated?: true
}

/** What `tasks.revise` answers: the Task on its new revision and that revision, with `deduplicated: true` when its key
 *  had made that revision before (nothing changed then). */
export interface RevisedTask {
  readonly task: Task
  readonly revision: number
  readonly deduplicated?: true
  /** `'hand'` when nothing places the next attempt: a Run a person made from their own shell, whose attempts that person
   *  starts (`worker-start`). Absent when Astera or the Run's coordinator places it. */
  readonly placedBy?: 'hand'
  /** With `placedBy`: what to do, in words. */
  readonly note?: string
}

/** How a reviewer stands to the agent that did the work: another agent, or the same agent in a separate session. Neither
 *  says the models behind them differ. */
export type ReviewIndependenceLabel = 'cross-agent' | 'same-agent-separate-session'

/** Whether a reviewer runs another model than the work it reviews, by model provider and model id: an account's provider
 *  with no model id, an external agent's model profile, and unknown without one. Only `different-model` claims the models
 *  differ. */
export type ModelIndependenceLabel = 'same-model' | 'different-model' | 'model-unknown'

/** What `tasks.review` answers (universal agents Task 13): the Task, now reviewing or still waiting for the review it
 *  keeps the reviewer for, and the review asked for. A Task blocked because its chosen reviewer could not start takes
 *  another too: that question is closed as superseded. `independence.sameAgent` is the reviewer being the agent that did the
 *  work, `sameProvider` the same catalog agent (`claude`, `codex`, or one external agent's entry); the label never claims
 *  model independence, `model` says it (absent from an older Host). `queued` when the review was still to come and takes
 *  this reviewer; then nothing started now. The
 *  review's Dispatch opens after the answer, so `dispatchId` is absent; `tasks.result` shows the review. */
export interface ReviewRequested {
  readonly task: Task
  readonly review: {
    readonly dispatchId?: string
    readonly reviewer: string
    readonly independence: {
      readonly sameAgent: boolean
      readonly sameProvider: boolean
      readonly label: ReviewIndependenceLabel
      readonly model?: ModelIndependenceLabel
    }
    readonly queued?: true
    /** The review will be refused when it starts: the Task or Astera's settings require a different model, and the
     *  reviewer's is the same or unknown. The reason, in words. */
    readonly modelRefusal?: string
  }
  /** `'hand'` when nothing but the person places what a verdict sends back: a Run a person made from their own shell, whose
   *  attempts that person starts (`worker-start`). Absent when Astera or the Run's coordinator places it. */
  readonly placedBy?: 'hand'
  /** With `placedBy`: what to do, in words. */
  readonly note?: string
}

/** A Task's cancel (universal agents Task 14): who cancelled it (a session id, or `person`), when, why, and whether its
 *  stop was confirmed. `confirmed` is true only once the end of every process the cancel stopped was seen, or at once
 *  when nothing of the Task was running; until then `tasks.result` says `unknown`. */
export interface TaskCancel {
  readonly by: string
  readonly at: string
  readonly reason?: string
  readonly confirmed: boolean
}

/** What `tasks.cancel` answers (universal agents Task 14): the Task, failed, its cancel record, and the Tasks built on it,
 *  which stay pending. `repeated` when the Task had been cancelled before: the record is that first one, as it is. */
export interface CancelledTask {
  readonly task: Task
  readonly cancelled: TaskCancel
  readonly dependents: readonly string[]
  readonly repeated?: true
}

/** What an agent profile asks of a session's permission prompts: `inherit` follows Astera's own setting, `bypass` runs
 *  without them and `ask` shows them. */
export type AgentProfilePermission = 'inherit' | 'bypass' | 'ask'

/** An agent profile: the accounts a Job, Task or session started from it runs on, in order, the shared MCP servers it
 *  leaves out and its permission choice. Profiles are made and changed in Astera and with the `astera agent-profiles`
 *  commands. */
export interface AgentProfile {
  readonly id: string
  readonly name: string
  readonly description?: string
  /** An archived profile starts no new work; work that already holds it goes on. */
  readonly status: 'active' | 'archived'
  /** The accounts, in failover order. An account removed from Astera is left out. */
  readonly accountIds: readonly string[]
  /** The ids of the shared MCP servers its sessions do not get. */
  readonly mcpExclude: readonly string[]
  readonly permission: AgentProfilePermission
  /** Its sessions start in their agent CLI's own sandbox. Absent from an Astera before the sandbox, which has none. */
  readonly sandbox?: boolean
  readonly createdAt: string
  readonly updatedAt: string
  readonly lastUsedAt?: string
  /** An archived profile only: when it was last archived. An Astera before this record leaves it out. */
  readonly archivedAt?: string
  /** An archived profile only, and only when the person gave one: the one line saying why. */
  readonly archivedReason?: string
}

/** What an agent's status rests on: `supported` only where a run with a real account showed it; `unverified` where
 *  only contract tests did, or nothing has; never shown as supported when unknown. */
export type AgentAvailability = 'supported' | 'limited' | 'unsupported' | 'unverified'

/** The four roles an agent may take in Astera. */
export type AgentRole = 'interactive' | 'coordinator' | 'worker' | 'reviewer'

/** Where an agent runs: a native agent's accounts (all of one provider), or one registration from Settings › Agents.
 *  A registration carries its command and arguments, never an environment value. */
export type AgentInstance =
  | { readonly kind: 'account'; readonly provider: Provider; readonly accountIds: readonly string[] }
  | {
      readonly kind: 'external'
      readonly id: string
      readonly name: string
      readonly command: string
      readonly args: readonly string[]
      readonly preset?: string
    }

/** Whether an agent may take a role now, and why not when it may not (a reason that has a code starts with it, as `AUTH_REQUIRED: …`; a policy reason has none). */
export interface AgentRoleAdmission {
  readonly role: AgentRole
  readonly eligible: boolean
  readonly status: AgentAvailability
  readonly reason?: string
}

/** One agent as `agents.list` gives it (`astera agents list`): a built-in one by its catalog id, or a registered agent
 *  that matches no preset as `custom.<ext id>`. */
export interface Agent {
  readonly agentId: string
  readonly name: string
  readonly kind: 'native' | 'acp' | 'structured-cli' | 'pty' | 'plugin'
  readonly stage: 'stable' | 'preview' | 'legacy'
  readonly source: 'builtin' | 'official-registry' | 'verified-plugin' | 'custom'
  readonly instances: readonly AgentInstance[]
  readonly roles: Readonly<Record<AgentRole, AgentRoleAdmission>>
  /** Whether it may coordinate a Run from a chat session, through the Astera tools handed to it. Only on an agent that can. */
  readonly chatCoordinator?: AgentRoleAdmission
  /** Something to know before choosing it, as that a successor exists. */
  readonly notice?: string
}

/** One entry of `agents.eligible`: an agent instance and a role it may or may not take in a Run. */
export interface EligibleAgent {
  readonly agentId: string
  /** The one instance this is for: an account instance holds only the account `ref` names. */
  readonly instance: AgentInstance
  readonly role: Exclude<AgentRole, 'interactive'>
  readonly eligible: boolean
  /** The catalog's status for the role, unchanged. */
  readonly status: AgentAvailability
  /** Why the status is short of `supported`, in the catalog's words for the role (`contract tests only`, `not run`, or
   *  why it is unsupported): present whenever `status` is not `supported`, eligible or not. */
  readonly statusReason?: string
  /** Why not, when it is not eligible. */
  readonly reason?: string
  /** A coordinator entry of a registered ACP agent only: `terminal` (from its own terminal session) or `chat` (from a chat
   *  session, through the Astera tools handed to it). An agent may have one of each under the same `ref`. */
  readonly kind?: 'terminal' | 'chat'
  /** The id to name this instance by: an account id, or an `ext_` id. */
  readonly ref: string
}

/** One piece of proof: a contract test, or a run with a real account. */
export interface AgentEvidence {
  readonly kind: 'contract' | 'real-account'
  readonly ref: string
  readonly date: string
  readonly version?: string
  readonly platform?: string
  readonly note?: string
}

/** One capability of an agent: its status, its value where it has one and why when it is not supported. */
export interface AgentCapability {
  readonly status: AgentAvailability
  readonly value?: unknown
  readonly reason?: string
  readonly evidence?: readonly AgentEvidence[]
}

/** `agents.inspect`: the agent, every capability (`roles` among them) and the evidence records its statuses rest on. */
export interface AgentDetail extends Agent {
  readonly capabilities: { readonly roles: Readonly<Record<AgentRole, AgentCapability>> } & Readonly<Record<string, unknown>>
  readonly evidence: readonly { readonly capability: string; readonly evidence: AgentEvidence }[]
}

/** One worker attempt at a Task. */
export interface TaskAttempt {
  readonly id: string
  readonly provider: Provider
  readonly accountId: string
  readonly repair?: RepairReason
  readonly review?: true
  /** A review attempt made by an external reviewer: its id and name. `provider` and `accountId` are then the
   *  implementer's provider and an empty string, not the reviewer's. */
  readonly externalReviewer?: { readonly id: string; readonly name: string }
  /** The paired computer this attempt ran on, by name. `accountId` is then an empty string: its account is one there. */
  readonly computer?: string
  /** The external agent that worked this attempt (Phase 5 A1); `provider` and `accountId` are then placeholders. */
  readonly externalAgent?: { readonly id: string; readonly name: string }
  readonly outcome?: Outcome
  readonly startedAt: string
  readonly endedAt?: string
  readonly waitingForApproval?: true
  /** The agent profile this attempt's worker ran as, by its id. */
  readonly agentProfileId?: string
}

/** `tasks.get`: the Task with its attempts and the question it waits on, if any. */
export type TaskDetail = Omit<Task, 'spec_truncated'> & {
  readonly attempts: readonly TaskAttempt[]
  readonly openQuestionId?: string
  /** The tokens the sessions of its attempts spent. Absent when the Host read none. */
  readonly tokens?: TokenTotals
}

/** A question for a person (a gate). */
export interface Question {
  readonly id: string
  readonly runId: string
  readonly taskId: string
  readonly question: string
  readonly options?: readonly string[]
  readonly kind?: GateKind
  readonly status: 'open' | 'resolved'
  readonly resolution?: string
  readonly createdAt: string
  readonly resolvedAt?: string
}

/** `questions.answer`: the resolved question; `retryOnceFailed` says why a "retry once" answer could not start. */
export type AnsweredQuestion = Question & { readonly retryOnceFailed?: string }

export type CompletionState =
  | 'not-started'
  | 'checking'
  | 'rechecking'
  | 'reviewing'
  | 'working'
  | 'fixing'
  | 'fixing-review'
  | 'waiting-for-user'
  | 'exhausted'
  | 'converged'
  | 'failed'

export interface CompletionCheckDetail {
  readonly configId: string
  readonly name: string
  readonly status: 'passed' | 'failed' | 'timed-out' | 'not-run' | 'error'
  readonly exitCode?: number
  readonly outputTail?: string
  readonly tests?: CheckTests
  readonly unstable?: true
  readonly summary?: string
  readonly diagnostics?: readonly CheckDiagnostic[]
  readonly diagnosticsTotal?: number
  readonly externalUrl?: string
  readonly skipped?: true
  /** It ran but could not tell whether the work passes; its status is `error`. */
  readonly unknown?: true
  /** The commit a completion check plugin's result named, as Astera judged it. */
  readonly revision?: string
  /** That commit was not the Task's, so the result is `unknown`. */
  readonly revisionNotHead?: true
  readonly outsideSandbox?: true
  readonly hiddenEnv?: readonly string[]
}

export interface CompletionDetail {
  readonly taskId: string
  readonly checks: readonly CompletionCheckDetail[]
  readonly blockingIssues: readonly ReviewIssue[]
  readonly otherIssueCount: number
  readonly suspiciousFiles: readonly string[]
  readonly policyChanged: boolean
  readonly reviewFileToolsOnly?: true
}

export interface TaskCompletion {
  readonly taskId: string
  readonly title: string
  readonly state: CompletionState
  readonly attempt: number
  /** The policy's repair budget; null without convergence. */
  readonly maxAttempts: number | null
  readonly detail: CompletionDetail | null
  readonly failureSummary: string | null
  readonly lastFailure: string | null
}

/** `completion.get`: where each Task of a Run stands on its way to done. */
export interface RunCompletion {
  readonly runId: string
  readonly jobId: string
  readonly state: CompletionState
  readonly tasks: readonly TaskCompletion[]
}

/** A Run's timeline kinds; the `github-*` ones are a GitHub lifecycle Run's steps, from the pull request to merge-ready. */
export type RunEventKind =
  | 'run-created'
  | 'task-created'
  | 'dispatch-started'
  | 'message'
  | 'gate-opened'
  | 'gate-resolved'
  | 'limit-hit'
  | 'resumed'
  | 'runtime-lost'
  | 'recovery'
  /** A Task on another computer: that computer stopped answering, */
  | 'remote-lost'
  /** answered again, */
  | 'remote-back'
  /** its result came, */
  | 'remote-fetched'
  /** and the Task was started over on another one. */
  | 'remote-moved'
  | 'github-pr-bound'
  | 'github-pr-created'
  | 'github-pushed'
  | 'github-ci-started'
  | 'github-ci-failed'
  | 'github-ci-rerun'
  | 'github-ci-passed'
  | 'github-merge-ready'
  | 'github-invalidated'
  | 'github-source-changed'

/** One event of a Run's timeline, as `runs.follow` yields it. */
export interface RunEvent {
  readonly at: string
  readonly kind: RunEventKind
  /** Unique within `kind`. */
  readonly sourceId: string
  readonly taskId?: string
  readonly taskTitle?: string
  readonly messageType?: MessageType
  readonly summary: string
  readonly outcome?: Outcome
  readonly provider?: Provider
  readonly retry?: boolean
  readonly review?: boolean
  readonly repair?: RepairReason
  /** The other computer the line is about, and how many commits went there with the work or came back. */
  readonly computer?: string
  readonly commits?: number
  /** `remote-moved`: from which computer to which; a side left out is the Host's own. */
  readonly moved?: { readonly from?: string; readonly to?: string }
}

interface WaitBase {
  readonly runId: string
  readonly jobId: string
  readonly progress: Progress
}

/** Where a wait ends: the work is done (`completed`, `failed`), or it needs a person (`waiting` on a question,
 *  `paused`, `blocked` on a session's own screen), or every worker waits for a usage limit to reset (`limited`). Data,
 *  not an error. */
export type WaitEnding =
  | (WaitBase & { readonly state: 'waiting'; readonly questionId: string; readonly taskId: string })
  | (WaitBase & { readonly state: 'paused' })
  | (WaitBase & { readonly state: 'blocked'; readonly blocked: readonly BlockedMark[] })
  | (WaitBase & { readonly state: 'limited'; readonly resetsAt: string })
  | (WaitBase & { readonly state: 'completed' | 'failed' })

/** The Host's deadline passed first. `runId` is null when a Job had no Run yet; `jobId` is absent when a Run id named no
 *  Run. */
export interface WaitTimeout {
  readonly state: 'timeout'
  readonly jobId?: string
  readonly runId: string | null
  readonly progress: Progress
}

export type WaitResult = WaitEnding | WaitTimeout

/** `runs.stop`: workers released and the Run paused (`runs.resume` takes it back). */
export interface StopResult {
  readonly runId: string
  readonly stopped: number
  readonly paused: true
  readonly coordinatorStopped: boolean
}

/** A list. The Host answers whole lists today, so `nextCursor` is not set yet; the shape is ready for paging. */
export interface ListResult<T> {
  readonly items: readonly T[]
  readonly nextCursor?: string
}

/** What the Host's public event log records (SDK spec §6, the session events of plugin Phase 3, and the GitHub
 *  lifecycle's `github.*` from Astera 1.4.15). `run.cancelled` and `runtime.*` are not produced: a Run has no cancel (a
 *  stop pauses: `run.paused`), and a Runtime's presence does not move the state. */
export type EventType =
  | 'job.created'
  | 'job.updated'
  | 'run.started'
  | 'run.paused'
  | 'run.resumed'
  | 'run.completed'
  | 'run.failed'
  | 'task.started'
  | 'task.completed'
  | 'task.failed'
  | 'question.created'
  | 'question.answered'
  | 'completion.started'
  | 'completion.failed'
  | 'completion.repair_started'
  | 'completion.converged'
  | 'completion.exhausted'
  | 'session.input_needed'
  | 'session.turn_ended'
  | 'session.limit_waiting'
  | 'session.account_switched'
  | 'github.pr_bound'
  | 'github.pr_created'
  | 'github.head_changed'
  | 'github.ci_passed'
  | 'github.ci_failed'
  | 'github.ci_rerun_requested'
  | 'github.source_changed'
  | 'github.merge_ready'
  | 'github.merge_ready_invalidated'

/** Where an ACP agent session's conversation is (`astera sessions create --agent`): a prompt is taken only while it is
 *  `ready`. */
export type AcpLifecycle =
  | 'created'
  | 'starting'
  | 'ready'
  | 'running'
  | 'awaitingApproval'
  | 'canceling'
  | 'disconnected'
  | 'recovering'
  | 'unknown'
  | 'closing'
  | 'closed'
  | 'failed'

/** A registered agent's session's agent: its catalog id, the `ext_` registration it was started from, and its name then.
 *  `acp` for an ACP conversation (a `chat` row), `pty` for the agent's own terminal screen (a `terminal` row on no
 *  account). */
export interface SessionAgent {
  readonly id: string
  readonly instanceId: string
  readonly name: string
  readonly adapter: 'acp' | 'pty'
}

/** Where the Host reads each fact of a session from; `none` means it cannot say. An agent terminal session reads its status
 *  and prompt from the agent's own OSC 7501 records (`osc7501`) or OpenCode's status plugin (`plugin`), Antigravity's
 *  usage from its statusLine (`agent-statusline`), and its conversation from where the agent keeps it (`store`).
 *  A Codex terminal's prompt is its own OSC 7501 record too. */
export interface SessionSources {
  readonly status: 'hooks' | 'rollout' | 'chat' | 'osc7501' | 'plugin' | 'none'
  readonly prompt: 'hooks' | 'chat' | 'osc7501' | 'plugin' | 'none'
  readonly usage: 'statusline' | 'rollout' | 'chat' | 'agent-statusline' | 'none'
  readonly conversation: 'transcript' | 'rollout' | 'chat' | 'store' | 'none'
}

/** The model profile an OpenCode agent session was started on, as it was then: the profile's id, name and revision, the
 *  model and its provider, the endpoint, where it runs, how it is billed and how it signs in. */
export interface SessionModel {
  readonly profileId: string
  readonly revision: number
  readonly name: string
  readonly modelProviderId: string
  readonly modelId: string
  readonly baseUrl: string
  readonly runtimeId: string
  readonly billingKind: 'subscription' | 'metered-api' | 'local' | 'unknown'
  readonly authKind: 'provider-native' | 'api-key' | 'local-no-auth' | 'unknown'
}

/** One session as `astera sessions list` and `sessions create` answer it. An ACP agent session (`--agent`) is a `chat`
 *  row with no account, naming its `agent` and `lifecycle`, and `restartOf` when it was restarted from another; an agent
 *  terminal session is a `terminal` row with no account naming its `agent`; the other sessions
 *  have none of the three. */
export interface HostSession {
  readonly id: string
  readonly kind: 'terminal' | 'chat'
  readonly title: string | null
  /** An agent session that runs without permission checks; absent otherwise. A chat with no choice of its own follows
   *  Astera's permission mode, which only `sessions list` settles for it: a `sessions create` answer leaves it out. */
  readonly skipsChecks?: true
  readonly accountId: string | null
  readonly cwd: string | null
  readonly alive: boolean
  readonly state: 'working' | 'waiting' | 'unknown'
  readonly provider?: Provider
  readonly rolledFrom?: string
  readonly agentProfileId?: string
  readonly sandboxed?: true
  readonly sandboxKind?: 'sandbox' | 'deny-only'
  readonly sources?: SessionSources
  readonly agent?: SessionAgent
  readonly lifecycle?: AcpLifecycle
  readonly restartOf?: string
  /** The model profile an OpenCode agent session was started on; absent for every other session. */
  readonly model?: SessionModel
}

/** The session a session event is about: five of the fields `astera sessions list` shows for it. `title`, `provider`
 *  and `cwd` are absent when the Host does not know them. */
export interface EventSession {
  readonly id: string
  readonly kind: 'terminal' | 'chat'
  readonly title?: string
  readonly provider?: 'claude' | 'codex'
  readonly cwd?: string
}

/** `session.input_needed`: the session turned to waiting on a person, once per turn into it. `prompt` says for what:
 *  a permission, a question, or `null` when the Host cannot tell. */
export interface SessionInputNeeded {
  readonly session: EventSession
  readonly prompt: 'permission' | 'question' | null
}

/** `session.turn_ended`: the session came to the end of a turn and asks nothing. A turn that a usage limit or an error
 *  ended is not told where the Host can tell it from another. */
export interface SessionTurnEnded {
  readonly session: EventSession
}

/** `session.limit_waiting`: the session stopped at a usage limit and waits for it to reset; `scope` and `nextRetryAt`
 *  when the Host knows them. */
export interface SessionLimitWaiting {
  readonly session: EventSession
  readonly scope?: 'session' | 'weekly'
  readonly nextRetryAt?: string
}

/** `session.account_switched`: the session goes on under another account, named by its label. */
export interface SessionAccountSwitched {
  readonly session: EventSession
  readonly accountLabel: string
}

/** Each event's payload: the public DTO of the object it is about, as it stood right after the change. A Task is cut
 *  like `tasks.list({ brief: true })` and its checks carry no output; a plugin check, in a Task or a `TaskCompletion`,
 *  carries how many findings it has (`diagnosticsTotal`) and not the findings. `get` reads the whole object. A session
 *  event carries its session and what happened to it. */
export interface EventPayloads {
  readonly 'job.created': Job
  readonly 'job.updated': Job
  readonly 'run.started': Run
  readonly 'run.paused': Run
  readonly 'run.resumed': Run
  readonly 'run.completed': Run
  readonly 'run.failed': Run
  readonly 'task.started': Task
  readonly 'task.completed': Task
  readonly 'task.failed': Task
  readonly 'question.created': Question
  readonly 'question.answered': Question
  readonly 'completion.started': TaskCompletion
  readonly 'completion.failed': TaskCompletion
  readonly 'completion.repair_started': TaskCompletion
  readonly 'completion.converged': TaskCompletion
  readonly 'completion.exhausted': TaskCompletion
  readonly 'session.input_needed': SessionInputNeeded
  readonly 'session.turn_ended': SessionTurnEnded
  readonly 'session.limit_waiting': SessionLimitWaiting
  readonly 'session.account_switched': SessionAccountSwitched
  readonly 'github.pr_bound': Run
  readonly 'github.pr_created': Run
  readonly 'github.head_changed': Run
  readonly 'github.ci_passed': Run
  readonly 'github.ci_failed': Run
  readonly 'github.ci_rerun_requested': Run
  readonly 'github.source_changed': Run
  readonly 'github.merge_ready': Run
  readonly 'github.merge_ready_invalidated': Run
}

/** One event. A notification, not the source of truth: read the object again when it matters. Delivered at least
 *  once; `id` never repeats, so a consumer drops one it has seen. `sequence` orders the events of one log. */
export type AsteraEvent<K extends EventType = EventType> = {
  readonly [P in K]: {
    readonly id: string
    readonly type: P
    readonly sequence: number
    readonly occurredAt: string
    readonly projectId?: string
    readonly jobId?: string
    readonly runId?: string
    readonly taskId?: string
    readonly sessionId?: string
    readonly payload: EventPayloads[P]
  }
}[K]

/** `events.subscribe` yields this when events between its cursor and the next one are gone (older than the Host
 *  keeps, or a cursor from a log this Host does not hold): read the state again. It names no object, so an event's
 *  ids read `undefined` on it and `event.runId` needs no narrowing first. */
export interface EventGap {
  readonly type: 'gap'
  readonly id?: undefined
  readonly projectId?: undefined
  readonly jobId?: undefined
  readonly runId?: undefined
  readonly taskId?: undefined
  readonly sessionId?: undefined
}

/** `events.list`: a page of events, the cursor to read on from, and whether events before the page were lost. Unlike
 *  `ListResult`, `nextCursor` is always set: an empty `items` means caught up. */
export interface EventList {
  readonly items: readonly AsteraEvent[]
  readonly nextCursor: string
  readonly gap: boolean
}
