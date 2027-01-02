// The orchestration command layer — every `cmd` the CLI and the app can ask for, and what each one
// does to OrchState.
//
// handleCommand was always kept separate from HTTP because routing, authorization and argument
// validation are the logic worth testing, and HTTP was a thin shell on top of it. **This file is that
// separation being spent** (host control plane design §5): it lives in core so the Host can import it
// without importing Electron, and the Host's `orch-call` handler is now the only shell that calls it
// — the app's loopback HTTP server was removed once nothing reached it any more (§7). Nothing here
// knows whether a dependency is answered locally or across a socket, which is what lets the same
// command layer run in both places.
import { signsInInSession } from '../agents/agentAccount'
import { isLaunchRefusalCode, LAUNCH_REFUSAL_STATUS } from '../agents/launchGate'
import { FOLLOW_WINDOW_MS, type AnsweredQuestion, type BlockedMark, type StopResult, type WaitEnding, type WaitTimeout } from '../publicContract'
import { placedOn } from './computerView'
import { briefTask, externalUsageOf, jobView, latestRunOf, runTokensOf, runView, taskTokensOf, type SpentTokens } from './publicViews'
import { lastByState } from './stateMemo'
import { randomBytes } from 'node:crypto'
import { ACP_IMAGES_TOTAL_MAX_BYTES, ACP_IMAGE_MAX_BYTES } from '../acp/attachmentLimits'
import { promises as fsp } from 'node:fs'
import nodePath from 'node:path'
import {
  ackDelivery,
  applyReply,
  permissionQuestions,
  applyReviewResult,
  applyWorkerDone,
  blockForReview,
  closeDispatch,
  createGate,
  createQuestion,
  createJob,
  beginLifecycleValidation,
  beginLifecycleCi,
  recordLifecycleCiWait,
  openGitHubGate,
  answerGitHubGate,
  createTask,
  emptyState,
  latestRun,
  nextDelivery,
  openDispatch,
  resolveGate,
  answerCheckUnavailable,
  isCheckUnavailableAnswer,
  CHECK_UNAVAILABLE_OPTIONS,
  deleteRuns,
  deleteJobs,
  startJobRun,
  pausedForTask,
  releaseJob,
  jobOf,
  jobOfRunId,
  runIdOf,
  attachCoordinator,
  detachCoordinator,
  recordExternalCoordinator,
  pauseSchedule,
  resumeSchedule,
  resumeRun,
  setRunWorktree,
  recordRunGit,
  recordRunGitHub,
  reconvergeRun,
  resolveRunId,
  recordDispatchGit,
  recordFindingAnchors,
  placedByApp,
  rootFromAstera,
  coordinatorStarting,
  workSandboxed,
  leavingEnd,
  type OrchState,
  type RepairTarget,
  type Res
} from './state'
import { foldersLetGo, outputSpan } from './taskOutputs'
import { CLI_PROTOCOL } from './cliOutput'
import { attemptRanges, collectChanges, rangeOf, rangesFor, type ChangesPart } from './changedFiles'
import { attributeChangedFiles } from '../review/changesAttribution'
import { diffFindings } from '../review/diffFindings'
import type { ChangedFile } from '../git/changes'
import type { SwitchedCommand } from './cliAgentContext'
import { findProject, findProjectByKey, findProjectByPath, findProjectContaining, jobInProject } from './projects'
import type { Refused } from '../files/remoteFiles'
import type { FilesPort } from '../files/filesPort'
import { withoutFolders, type PieceAsked, type ResultFiles } from '../files/resultFiles'
import type { TaskMedia } from '../remote/outputs'
import type { ServerShellCommand, ServerShellsPort } from '../remote/serverShells'
import type { GitWriteReply } from '../git/panelTypes'
import { SERVER_GIT_WRITES, type NoGit as ServerNoGit, type ServerGitCommand, type ServerGitPort, type ServerGitRefusal } from '../remote/serverGit'
import { SESSION_INPUT_MAX } from '../remote/sessions'
import type { PhoneGrant } from '../remote/phoneGrant'
import { SESSION_BY_HERE, SESSION_BY_NOBODY } from '../remote/overview'
import { admit, type GateFigures } from '../remote/limits'
import { holdRefusal } from '../remote/holdText'
import { jobForController } from '../remote/sanitize'
import { relPathRefusal } from '../files/relPath'
import { isCredentialFile } from '../files/textMatch'
import { stateWord } from './cliHuman'
import { checksForRun } from './runChecks'
import { completionForRun } from './runCompletion'
import { taskDetailOf } from './taskDetail'
import { checkOutputSlice, tailWindow } from './taskOutput'
import { TAIL_UNTRACKED, TAIL_EMPTY, EXTERNAL_REVIEW_NO_OUTPUT, EXTERNAL_WORK_NO_OUTPUT, remoteWorkOutput } from './exec/tail'
import { eventCountFor, timelineWith } from './timeline'
import { workerDoneFieldError } from './sendArgs'
import type { SessionState } from '../hooks/sessionState'
import type { ConvTurn } from '../history/convTypes'
import type { AcpAttachment } from '../acp/connection'
import type { AcpLifecycle } from '../acpSessions/lifecycle'
import { isAcpSessionId } from '../acpSessions/ids'
import { isUnder } from '../context/contextRef'
import { isAgentTerminalId } from '../agentTerminals/ids'
import { agentSessionTitle, type AgentLimitChoice } from '../agentTerminals/registry'
import type { ChatAnswer, ChatRequest } from '../chat/types'
import {
  CHAT_TURNS_DEFAULT,
  CHAT_TURNS_MAX,
  chatPendingOf,
  type ChatAnswerResult,
  type ChatPending,
  type ChatPrompt,
  type ChatPromptList,
  type ChatTurn
} from '../sessions/chatRead'
import {
  DEFAULT_ASK_TIMEOUT_MS,
  DEFAULT_CHECK_TIMEOUT_MS,
  DEFAULT_WAIT_TIMEOUT_MS,
  DEFAULT_CONCURRENCY,
  FAILURE_LIMIT,
  GITHUB_GATE_KINDS,
  canTransition,
  isGitHubGateKind,
  isPlaceholderSessionId,
  revisionOf,
  recomputeReady,
  type AskedFinding,
  type CheckResult,
  type Gate,
  type ConvergencePolicy,
  type Dispatch,
  type FolderState,
  type FindingAnchor,
  type Job,
  type JobRun,
  type JobSourceRef,
  type MessageType,
  type Project,
  type RemoteWork,
  type Task,
  type TaskStatus,
  DEFAULT_TITLE_MAX,
  EXTERNAL_REVIEW_SESSION_PREFIX,
  REMOTE_SESSION_PREFIX
} from './types'
import { endName, mergedEnds, resultBranches, runRootOf, runWorktrees, startEnds, workingInRunRoot, type End } from './integrate'
import { capAsked, readyForRepair, repairEligibility, repairInstruction } from './taskRepair'
import { planRecheck, recheckIdsOf, type RecheckWhy } from './recheck'
import { isFolder } from '../files/isFolder'
import { taskFindings, taskFoldersOf, taskRowRefs } from '../problems/completionProblems'
import { cleanNote, findingRevision, findingSourceOf, moveFinding } from '../problems/findingStates'
import { isPathWithin } from '../files/tree'
import { buildHandoverPrompt } from './handover'
import { buildChatHandoverPrompt } from './chatHandover'
import { coordinatorBriefInput } from './chatBrief'
import { parseReviewFile, type ReviewIssueInput } from './review'
import { nameForRun } from '../worktrees/naming'
import type { Provider } from '../providers/meta'
import { isValidRule, type ScheduleRule } from '../scheduler/rule'
import { parseCheckFlag } from '../workUnit/verification'
import { isTerminal as taskFinished, outcomeOf, progressOf } from './view'
import type { SessionBlock } from './blockedScreen'
import { runningRunCount, withoutSupersededLifecycle } from './running'
import { FINISHED_RUN_GRACE_MS } from './exec/dispatchLoop'
import { appDriven, openWorkCount } from './schedule'
import type { JobEvent, McpAccess, SandboxKind, SessionUsage, WorktreeInfo } from '../types'
import { ghFailureSentence, type GhFailed, type GhRunner } from '../github/gh'
import { ciRunHead, failedLogTail, readPrChecks, rerunFailed } from '../github/checks'
import { ghRepoArg, repoOfBinding, type GitHubRepo } from '../github/remote'
import { isLifecycleTask, openLifecycleTaskOf, withLifecycleTask, workerProfileOf } from './lifecycleTask'
import { prByNumber, prForBranch, prHead } from '../github/prs'
import { ISSUE_JOB_ASSOCIATIONS, readIssue } from '../github/issue'
import { GITHUB_SOURCE_ID, issueContext } from '../github/issueSource'
import { fillFromCommits, type CommitSummary } from '../github/fill'
import type { PrCreateDeps, PrCreateRequest, PrCreateResult } from '../github/prCreate'
import { GITHUB_LIFECYCLE_DEFAULTS, LIFECYCLE_CHECKS_MAX, LIFECYCLE_CHECK_NAME_MAX, type GitHubLifecyclePolicy } from '../github/lifecycle'
import { lifecyclePreflight } from '../github/preflight'
import type { GitHubLifecycleDefaults } from '../github/lifecycleDefaults'
import { RepairNeeded } from '../settings/repairNeeded'
import { EXTERNAL_AGENT_ID, presetOf, type ExternalReviewer, type ReviewerSettings } from '../settings/externalReviewers'
import { findProfile, liveAccounts } from '../agentProfiles/store'
import type { AgentProfile, AgentProfileStore } from '../agentProfiles/types'
import { AGENT_HISTORY_STORES, type AgentHistoryStore } from '../agentHistory/types'
import { findModelProfile } from '../modelProfiles/store'
import type { ModelBinding, ModelProfile, ModelProfileStore, ModelProfilesPort } from '../modelProfiles/types'
import { modelUsageRowsOf, type ModelUsageTotal, type ObservedModel } from '../modelProfiles/usage'
import { archivedProfilesOfJob, profileIdsOfJob } from './archivedProfiles'
import { parseRunGitHubPatch, type RunGitHubPatch } from '../github/runState'
import { sanitize } from './checkpoint'
import type { SessionCheck } from '../workUnit/types'
import { PTY_LOST_SIGHT_EXIT_CODE } from '../sessions/pty'
import { SANDBOX_UNAVAILABLE } from '../sandbox/unavailable'
import { LAUNCH_FORBIDDEN } from '../sessions/commands'
import { parseHandoffBody } from '../handoff/parse'
import type { HandoffBody } from '../handoff/types'
import { t, type Lang } from '../i18n'
import { isOverrideCompletion, policyOf, resolvedConvergence } from './convergence'
import { leftNothingBehind, type ControllerPrincipal } from '../host/orchProtocol'
import { UNSAID_CLI_NOTE } from '../host/controllerGate'
import { APP_CALLER, HOST_CALLER } from '../host/driver'
import { UNREADABLE, recordDetail, recordSummary, recordsFor, type StoreShape } from '../understanding/read'
import { JOB_SOURCE, SOURCE_COMMANDS, capturedIssue, createFromContext, sourcesCommand, type JobSourcesDeps } from './commandSources'
import { PLUGIN_TOOL_COMMANDS, pluginToolsCommand, type PluginToolsDeps } from './commandPluginTools'
export { JOB_SOURCE } from './commandSources'
import { parseCheckIds, pluginIdOfCheck, type CompletionCheckInput, type PluginCheckAnswer } from './pluginChecks'
import { checkIdsOf, pluginCheckRefusal, tasksOfNextRun } from './commandChecks'
import { startedSandboxKind } from './exec/checkSandbox'
import { StartRefused, type StartFrom, type TaskEnd } from './exec/startCommit'
import type { AgentCommands, AgentRow } from '../agents/view'
import { eligibleAgents } from '../agents/eligible'
import { collaborationMatrix, matrixEntries } from '../agents/matrix'
import { EVIDENCE } from '../agents/evidence'
import { delegateTask } from './delegate'
import { planRevision, reviseTask, revisionSectionOf, type RevisionSection } from './revise'
import { HERE, type ComputersPort } from './computers'
import { briefComputers, computersOfNewJob, jobComputers, listComputers, NO_COMPUTERS, notHere, OLDER_APP, placeNewTask } from './jobComputers'
import { askedBy } from './remotePlacement'
import { moveTask } from './moveTask'
import { eligibleReviewer, requestReview, reviewerNamed } from './reviewRequest'
import { cancelSeen, cancelTask, observeStopEnd } from './cancelTask'
import { EXTERNAL_OPEN_POLL_MS } from './exec/externalReview'
import { CANCEL_WAIT_MS } from '../acp/client'
import { GROUP_KILL_GRACE_MS } from '../sessions/nodeProcFactory'
import { changedSince, sinceChecks } from './checkedCommit'
import { collaborationResultOf, reportedAttemptOf, type ChangedPathsReading } from './collabResult'
import { dispatchView } from './dispatchView'
import type { Role as AgentRole } from '../agents/types'
import { callerScopeOf, runInScope, scopeBinds, taskInScope } from './scope'
import { mcpCoordinatorRefusal } from './mcpCoordinator'
import { appCoordinatorOf, type AppCoordinator } from './appCoordinator'
import type { AgentInput } from '../sessions/agentInput'
import type { NotedThread } from '../slack/threadNote'

/** One row of `listAccounts`. Named only because the declaration below is a union and repeating the
 *  shape on both sides invites the two halves to drift. */
export interface OrchAccount {
  id: string
  label: string
  provider: Provider
  /** Its provider's default account (defaultAccountIdOf). Only when the list was asked for
   *  `withDefault`: deciding it probes every account's login, so the other callers do not pay for it. */
  default?: true
  /** Whether the account can run right now, by the same probe that decides `default` (remote runtime N5). Only when
   *  the list was asked `withDefault`, for the same reason. */
  signedIn?: boolean
}

/** One run configuration as this layer sees it: what `--validate` takes and what `run-configs`
 *  lists. The rest of a configuration (its command, env, cwd) stays with the app. */
export interface OrchRunConfig {
  id: string
  name: string
  type: string
}

/** One agent session the Host holds — a row of `sessions list` (CLI phase C).
 *
 *  **`id` is the app's id for the session**, not the Host's id for its pty: the app mints a pty id of
 *  its own at spawn (main/host/ptyFactory.ts) and carries the session id in the note. The session id
 *  is the one a person or an agent already has — `ASTERA_SESSION` inside the session, a Dispatch's
 *  `sessionId` — so it is the one every command here takes. The other three fields come out of that
 *  note, which the app writes and nothing checks, so each is `null` when it is not a string. */
export interface HostSession {
  id: string
  /** `terminal` is an agent CLI in a pty; `chat` is a chat session's line process. */
  kind: 'terminal' | 'chat'
  /** An agent session's (`agt_`, `acp_`) is the name a person gave it while it has one (`customTitle`), else the one it was
   *  started with. */
  title: string | null
  /** The name a person gave an agent session (release step 7, `agent-rename`); absent for none, and for every other row. */
  customTitle?: string
  /** An agent session (`agt_`, `acp_`) that runs without permission checks: a terminal whose last start gave the agent its
   *  skip flag, or a chat whose permission requests Astera answers itself (its own bypass, or none and Astera's mode is
   *  bypass). Absent otherwise, for every other row, and for an agent's own mode (Antigravity Auto, an OpenCode whose
   *  version could not be read). A chat that follows Astera's mode has no choice of its own, so only `sessions list`
   *  settles it for that chat: a create or resume answer leaves it out. */
  skipsChecks?: true
  accountId: string | null
  cwd: string | null
  alive: boolean
  /** Whether a turn is running (`working`) or the session is waiting on a person (`waiting`): a Claude session's read
   *  off the hook event file the capture script appends for it (core/hooks/sessionState.ts), a Codex one's from what its
   *  terminal says and its rollout (core/sessions/codexTurn.ts); `unknown` when there is no signal to read — a chat
   *  session, an ended one, no turn yet, or input typed after the last one. */
  state: SessionState
  /** The pty behind a terminal session (remote runtime Phase 9a): what a controller subscribes to. */
  ptyId?: string
  /** The line process behind a chat session. */
  procId?: string
  /** The session's account's provider; absent when the account is gone. */
  provider?: 'claude' | 'codex'
  /** An agent session's own choice of a Slack thread (release step 5), and the thread it owns; absent for every other row. */
  slack?: boolean
  slackThread?: NotedThread | null
  /** The session this one replaced in an account roll (the note's `restore.rolledFrom`). */
  rolledFrom?: string
  /** The agent profile it was started from, by its id (the note's `restore.agentProfileId`, Agent Profiles design §6). */
  agentProfileId?: string
  /** It runs in its agent CLI's own sandbox (the note's `restore.sandboxed`, SessionInfo.sandboxed); absent outside it. */
  sandboxed?: true
  /** What protection that is (SessionInfo.sandboxKind): `sandbox`, the CLI's own (for Claude Code on Windows, its shell in
   *  Codex's sandbox), or `deny-only`, Claude Code on Windows without that route, whose shell is not restricted. Absent when not sandboxed, or for a kind this build does not know. */
  sandboxKind?: SandboxKind
  /** Where the Host reads each fact of this session from (X1-06); `none` means the Host cannot say, and the fact is
   *  shown as unknown, never as idle. */
  sources?: SessionSources
  /** A registered agent's session: its catalog id, the `ext_` registration it was started from, and the name it was
   *  started with; `acp` for an ACP conversation (S5, a `chat` row), `pty` for an agent's own terminal screen in a Host pty
   *  (S5b, a `terminal` row on no account). Absent for every other session. */
  agent?: { id: string; instanceId: string; name: string; adapter: 'acp' | 'pty' }
  /** An ACP agent session's lifecycle (spec 3.3); `state` reads it coarsely, this is the truth. */
  lifecycle?: AcpLifecycle
  /** The ACP session this one was restarted from by checkpoint (S5 Task 10); never shown as that session resumed. */
  restartOf?: string
  /** The model profile an OpenCode agent session was started on (model profiles design 3.10), its record's binding as it
   *  is; absent for every other row. JSON carries it whole; the screens never show its revision. */
  model?: ModelBinding
}

/** What `sessions create --agent` hands the Host's ACP session manager (S5 Task 7). `agentId` is the registration's
 *  `ext_` id; `briefing` is a checkpoint restart's first prompt, sent when no `prompt` is given. */
export interface AcpSessionCreate {
  agentId: string
  cwd: string
  title?: string
  prompt?: string
  unattended?: 'hold' | 'deny-after-60s'
  startedBy?: 'agent'
  createdBy?: string
  restartOf?: string
  briefing?: string
  /** The session posts its progress to Slack (release step 5). */
  slack?: boolean
  /** The Slack thread it owns: a checkpoint restart carries the old session's, so the thread goes on. */
  slackThread?: NotedThread | null
  /** The session's own choice of running without permission checks (release step 5, Task 7a: the start form's box): its
   *  requests within a turn are answered allow_once at once (true) or put to a card (false), whatever the app-wide mode
   *  says. Absent, the app-wide mode is read at each request, as before. A checkpoint restart carries the old session's. */
  bypassPermissions?: boolean
  /** A past conversation of the agent's the session opens instead of a new one (round 3, R10: History's 세션 이어하기 ›
   *  대화): its id and the history store it was read from, checked as an agent terminal's start on it is checked. */
  conversation?: { id: string; store: AgentHistoryStore }
  /** The model profile an OpenCode chat starts on (model profiles design 3.3), by id or name: `sessions create` hands it
   *  the id it resolved. The manager reads it and checks its Ollama again; absent, OpenCode's own settings. */
  modelProfile?: string
  /** A person accepted that the model profile its `conversation` was last open on changed or went (model profiles design
   *  3.5): the chat starts on the profile as it is now, or on OpenCode's own settings for one gone. Absent, such a start
   *  is refused MODEL_PROFILE_CHANGED. Never an agent's. */
  acceptModelChange?: boolean
}

/** The members of the Host's ACP session manager (host/acpSessions.ts) the command layer and orchDeps call, as a
 *  structural port, so nothing in core imports the Host. */
export interface AcpSessionsPort {
  rows(): HostSession[]
  /** The rows `sessions list` answers: as `rows`, with each chat's `skipsChecks` settled against Astera's permission mode,
   *  read once for the whole list. Optional: a port without it lists `rows`. */
  listRows?(): Promise<HostSession[]>
  has(id: string): boolean
  /** `usage`: what an OpenCode chat's turns reported, by model (model profiles design 3.9), as its record keeps it. */
  record(id: string): { createdBy?: string; usage?: ModelUsageTotal[] } | undefined
  /** Rejects, before anything is written or spawned: `ENFORCE_UNAVAILABLE: acp-agent` / `SANDBOX_UNAVAILABLE:
   *  acp-agent`; `code: 'NOT_FOUND'` for an unknown registration; `CWD_MISSING: …` for a folder that is not there;
   *  `code: 'UNSUPPORTED_VERSION'` (and `agent`) below the preset's minimum; `code: 'COMMAND_REFUSED'` (and `agent`) for a
   *  command that cannot be run as registered (a relative path, cmd.exe syntax in an argument). After the spawn, a start
   *  failure leaves a `failed` session and rejects with an AgentErrorCode `code` and `agent`. With a `conversation` (round 3,
   *  R10) it is refused as AgentTerminalsPort.create refuses one (CONVERSATION_OPEN, CONVERSATION_AGENT_MISMATCH,
   *  CONVERSATION_VERSION_UNKNOWN, CONVERSATION_STORE_MISMATCH), an agent that offers neither session/load nor
   *  session/resume rejects with `code: 'UNSUPPORTED_CAPABILITY'` and `agent`, and one that answers its session/load or
   *  session/resume with an error with `code: 'CONVERSATION_REFUSED'` and `agent`: such a start, and any other that does
   *  not open, leaves no session at all. */
  create(o: AcpSessionCreate, c: { callerBoxed: boolean }): Promise<HostSession>
  /** Closes a chat (chat coordinator): the session/close the agent offers, else a kill. The Host's `stopCoordinator` calls it
   *  for an `acp_` coordinator. Optional: a port without it closes nothing. */
  stop?(id: string): Promise<{ via: 'session/close' | 'kill' | 'already-closed' }>
  /** Rejects `code: 'BUSY'`, naming the lifecycle, unless the session is ready, and `code: 'COMMAND_WITHHELD'` for a command
   *  its agent would approve by itself with (acp/dialect.ts); nothing is sent then. */
  send(id: string, text: string, by?: { person: true }, attachments?: readonly AcpAttachment[]): Promise<ChatSendResult>
  /** What the agent's prompt accepts besides text; null before its initialize answered, undefined for an unknown id. */
  promptCapabilities?(id: string): { image: boolean; embeddedContext: boolean } | null | undefined
  turnOf(id: string): ChatTurnState | undefined
  chatTurns(id: string, last: number): Promise<ChatTurn[]>
  /** Gives the session the name a person chose (release step 7), as agentSessionTitle leaves it; null or a blank name clears
   *  it. Its record is written once, then a session whose agent runs is told again in the status it stands in, which the
   *  app's push carries the name on. False for an id this manager does not hold, with nothing written or told. Never
   *  rejects for a record it cannot write: that is logged, and the name holds until the Host restarts. */
  rename(id: string, title: string | null): Promise<boolean>
}

/** What a terminal session of a registered agent is started with (S5b): `agentId` is the registration's `ext_` id, whose
 *  preset must be one that opens in a terminal (Antigravity, OpenCode). */
export interface AgentTerminalCreate {
  agentId: string
  cwd: string
  title?: string
  createdBy?: string
  startedBy?: 'agent'
  /** The session posts its progress to Slack (release step 5). */
  slack?: boolean
  /** The session's own choice of running without permission checks (release step 5, Task 7a: the start form's box): the
   *  agent's own flag that approves without asking (true), or its asking launch (false), at the start and at every resume,
   *  whatever the app-wide mode says. Absent, the app-wide mode is read at each start, as before. */
  bypassPermissions?: boolean
  /** The app's choice to ask a session that hit its quota limit to go on once it lifts (release step 9). Antigravity only:
   *  the manager refuses it for any other preset, before anything is written, with `code: 'LIMIT_RESUME_UNSUPPORTED'`. */
  limitResume?: AgentLimitChoice
  /** The session's first prompt, on the agent's command line (release step 2: an agent coordinator's one-line launch
   *  prompt, coordinatorLaunchPrompt; release step 7: the app's `firstPrompt`, the continue memo's pointer). Never given
   *  again on a resume. */
  initialPrompt?: string
  /** A Run's coordinator (release step 2): a hidden registration is refused, as a deleted one is. Any other start of a
   *  hidden one goes on, since hidden takes it out of the account list only. */
  coordinator?: true
  /** A past conversation the terminal opens on instead of a new one (release step 6): its id and the history store it was
   *  read from. The Host checks the store against the agent and its version. Never with `initialPrompt`. */
  conversation?: { id: string; store: AgentHistoryStore }
  /** The model profile an OpenCode terminal starts on (model profiles design 3.3), by id or name: `sessions create` hands
   *  it the id it resolved. The manager reads it and checks its Ollama again; absent, OpenCode's own settings. */
  modelProfile?: string
  /** A person accepted that the model profile its `conversation` was last open on changed or went (model profiles design
   *  3.5), as AcpSessionCreate's. Never an agent's. */
  acceptModelChange?: boolean
}

/** The Host's agent terminal sessions (host/agentTerminals.ts, S5b) as a structural port, so nothing in core imports the
 *  Host. */
export interface AgentTerminalsPort {
  /** Rejects, before anything is written or started: `ENFORCE_UNAVAILABLE: agent-terminal` / `SANDBOX_UNAVAILABLE:
   *  agent-terminal`; `code: 'NOT_FOUND'` for an unknown registration, and for a hidden one a `coordinator` start names;
   *  `code: 'UNSUPPORTED_AGENT'` for one whose preset does not open in a terminal; `CWD_MISSING: …` for a folder that is
   *  not there; the settings file's own error when it cannot be read; `code: 'UNSUPPORTED_VERSION'` (and `agent`) below
   *  the preset's minimum, and for a `coordinator` start of an OpenCode whose version cannot be read, which would start
   *  without Astera's commands; `code: 'COMMAND_REFUSED'` (and `agent`) for a command that cannot be run as registered;
   *  `code: 'CONVERSATION_OPEN'` (`details.sessionId`) for a `conversation` a running session of this Host holds, or one
   *  being resumed or started on it. A program that is not there, and a pty that cannot be
   *  opened, reject with `code: 'PROVIDER_CRASH'` (and `agent`), and no session is recorded: on Windows the pty's own open
   *  refuses a missing program (`File not found`); on macOS and Linux it is looked up on PATH before the pty is opened,
   *  where node-pty would start a pty that ends at once. */
  create(o: AgentTerminalCreate, c: { callerBoxed: boolean }): Promise<HostSession>
  /** Every session this Host started, and every one an earlier Host left in the registry (ended), as `terminal` rows,
   *  each with the state it last reported. */
  list(): HostSession[]
  has(id: string): boolean
  /** Who started the session (`createdBy`), as its record says: the agent rules read it (ADR-UA-11). `preset` and
   *  `conversationId` (once the agent has one) tell which agent's history its conversation is in. `customTitle` is the
   *  name a person gave it (release step 7). */
  record(id: string): { createdBy?: string; preset?: string; conversationId?: string; customTitle?: string } | undefined
  /** Gives the session the name a person chose (release step 7), as agentSessionTitle leaves it; null or a blank name clears
   *  it. Its record is written once, then a running session is told again as the state it is in (notify false), which the
   *  app's push carries the name on; an ended one is told nothing. False for an id this Host does not hold, with nothing
   *  written or told. Never rejects for a record it cannot write: that is logged, and the name holds until the Host
   *  restarts. */
  rename(id: string, title: string | null): Promise<boolean>
  /** The session's last answer, trimmed, read from its agent's own history (agy's files, OpenCode's database) by its
   *  conversation; null for a session this Host does not hold, one with no conversation yet (nothing is read), an empty
   *  answer, a conversation the store does not hold, and a store that cannot be read (told in the Host's log): it never
   *  rejects. */
  lastAnswer(id: string): Promise<string | null>
  /** The session's conversation as its agent keeps it, a page at a time: the newest, or the one before `before`, an earlier
   *  page's `from`. Not `available` while the session has named no conversation, and for one that cannot be read or found
   *  (a plugin's agent does not say where it keeps them); null for a session this Host does not hold. */
  conversation(id: string, before?: number): Promise<{ turns: ConvTurn[]; from: number; more: boolean; available: boolean } | null>
  /** The last thing said in that conversation, by either side, and when it last went on; null when there is none to read. */
  lastSaid(id: string): Promise<{ text?: string; at: string } | null>
  /** Remembers the Slack thread the session owns (null: none), in its record, so a Host restart finds it. An unknown id is ignored. */
  setSlackThread(id: string, t: NotedThread | null): void
  /** Ends the session's pty: `killed` once it is sent its kill (the end itself comes through the pty's exit, as any end
   *  does), `already-closed` for a session that is not running, `wait-ended` for one that is not running and whose record held a
   *  usage-limit wait, which the stop ended. The record and the folder stay: a resume needs them.
   *  Rejects `code: 'BUSY'` while the session is being resumed, `code: 'NOT_FOUND'` for an id this Host does not hold. */
  stop(id: string): Promise<{ via: 'killed' | 'already-closed' | 'wait-ended' }>
  /** Starts the agent again in the same session (id, folder, cwd, title and record) on the conversation it last
   *  reported: agy with `--conversation`, OpenCode with `--session`. Asking, the version gate and the session's files are
   *  read and written again, as at a start, and the last run's status is cleared first. Rejects, before anything is
   *  started: `code: 'BUSY'` while it runs or is being resumed; `code: 'NO_CONVERSATION'` when it never reported a
   *  conversation (a new session is the way on); `code: 'CONVERSATION_OPEN'` (`details.sessionId`) when another
   *  session of this Host holds that conversation now; create's Enforce and sandbox refusals; `code: 'NOT_FOUND'` (and
   *  `agent`) when its registration is gone; `code: 'UNSUPPORTED_AGENT'` when the registration no longer opens this
   *  conversation in a terminal; then create's own folder, settings, version and command refusals. A session started on a
   *  model profile is started on it again as it is now: one that changed or went since rejects `code:
   *  'MODEL_PROFILE_CHANGED'` (`details`: what changed, and whether the terminal keeps its last model) before anything is
   *  started, unless `acceptModelChange`. A program that is not there, and a pty that cannot be opened, reject with
   *  `code: 'PROVIDER_CRASH'` as at a start, and the session stays ended. */
  resume(id: string, c: { callerBoxed: boolean; acceptModelChange?: boolean }): Promise<HostSession>
  /** Reads the registry once, at the Host's start: every record an earlier Host left is listed, ended (its pty died with
   *  that Host), and can be resumed. Never rejects: a registry that cannot be read is logged and lists nothing. */
  boot(): Promise<void>
  /** Where the session stands, as `sessions send --wait` and the facts read it; null for an id this Host does not hold.
   *  An ended one is `unknown` and not alive. `since` (epoch ms) is when a send began: a state the agent moved to before
   *  then is the turn before's, and reads `unknown`. A state is timed when it changes, the same state said again is not
   *  a new one: by the status file's own time when the file gave it, else when the Host received it. OpenCode's file is
   *  written only on a change, so one newer than the state it gave times that state anew: a turn whose middle the Host
   *  did not see. */
  turnOf(id: string, since?: number): { alive: boolean; state: SessionState; prompt: 'permission' | 'question' | null } | null
  /** agy's context and weekly quota from its statusLine, as last reported; null before it has, and always for OpenCode. */
  usageOf(id: string): SessionUsage | null
  /** The model agy's statusLine last named; null before it has, and always for OpenCode. */
  modelOf(id: string): string | null
  /** An OpenCode session's usage by model and the model of its last answer (model profiles design 3.6, 3.9), read from
   *  OpenCode's own store, a copy of it, by its conversation. Null for an id this Host does not hold, any other agent, a
   *  session with no conversation yet, and a store that is not there or cannot be read (told in the Host's log, once):
   *  never rejects. A store that has not changed since the last read is not read again, and one read less than 15 s ago
   *  stands, for the status bar's polls; `fresh` reads it again whenever it changed (`sessions read`). Optional: a port
   *  without it reads none. */
  modelUsageOf?(id: string, o?: { fresh?: boolean }): Promise<{ totals: ModelUsageTotal[]; last: ObservedModel | null } | null>
  /** Each change of a session's state or prompt, and its end: one signal with `alive: false`, whatever came before it.
   *  A resume is told as one signal with `alive: true` and state `unknown`. Returns the unsubscribe. */
  subscribe(cb: (id: string, s: AgentTerminalSignal) => void): () => void
}

/** One agent terminal session's state as its manager tells it (S5b). */
export interface AgentTerminalSignal {
  state: SessionState
  prompt: 'permission' | 'question' | null
  /** False once, for its pty's end: the state is then `unknown`. True again from its resume on. */
  alive: boolean
  /** The agent's own title, when the OSC 7501 record that moved the state carried one. */
  title?: string
  /** A person is to be told (`session.input_needed`, the desktop notification): a move from `working` to `waiting`, or
   *  into a waiting with a prompt from any other state or prompt. Never the first state after the start, which the
   *  person who opened the session is looking at (agy's sign-in screen), and never a repeat. */
  notify: boolean
}

/** The members of the ACP sessions' permission gate (host/acpPermissions.ts) the command layer and orchDeps call, as a
 *  structural port beside AcpSessionsPort: the open cards of one session, every open card as `chats pending` lists it,
 *  and one answer. `by` is who answered: the app is a person, a shell's CLI is `cli`. */
export interface AcpGatePort {
  open(sessionId: string): ChatRequest[]
  prompts(sessionId?: string): ChatPrompt[]
  answer(sessionId: string, requestId: string, a: ChatAnswer, by: 'person' | 'cli'): ChatAnswerResult
}

/** The Host's source for each fact of a session, by provider and kind (remote runtime design Phase 9, X1-06). An agent
 *  terminal session (S5b) reads its status and prompt from agy's OSC 7501 records (`osc7501`) or OpenCode's status plugin
 *  (`plugin`), agy's usage from its statusLine (`agent-statusline`), and its conversation from where its agent keeps it
 *  (`store`). */
export interface SessionSources {
  status: 'hooks' | 'rollout' | 'chat' | 'osc7501' | 'plugin' | 'none'
  prompt: 'hooks' | 'chat' | 'osc7501' | 'plugin' | 'none'
  usage: 'statusline' | 'rollout' | 'chat' | 'agent-statusline' | 'none'
  conversation: 'transcript' | 'rollout' | 'chat' | 'store' | 'none'
}

/** What `sessions read` shows: a terminal session's scrollback replayed into a terminal at the size
 *  the tab has (host/sessions.ts). `screen` is the visible rows, top first, with the blank rows under
 *  the last painted one dropped; `scrollback` is up to `--lines` rows just above it, oldest first.
 *  Each row is the text in its cells, trailing spaces trimmed. `screenWrapped` and `scrollbackWrapped`
 *  say, row for row, whether that row continues the one above it (the terminal wrapped a line wider
 *  than the tab); absent from a Host older than them. */
export interface SessionScreen {
  cols: number
  rows: number
  screen: string[]
  scrollback: string[]
  screenWrapped?: boolean[]
  scrollbackWrapped?: boolean[]
}

/** What a turn sent to a chat session came to. The app refuses one while the session holds a card
 *  open (an approval or a question): answering it is the person's, in the app, and a turn typed at
 *  it would be read as the answer by nobody and queued behind it by the CLI. */
export type ChatSendResult =
  | { sent: true }
  | { sent: false; pending: ChatPending }
  /** The app is attached but does not hold the session yet (it is taking the Host's sessions back
   *  after a start), or could not say whether a card is open. Nothing was sent; try again. */
  | { sent: false; reason: 'not-held' }

/** Why `removeWorktrees` did not remove `path`, when it says so: `dirty` (uncommitted changes) or
 *  `unchecked` (its folder could not be reached, or its status could not be read). Null for a path it
 *  did not remove for another reason — in use, or a removal that failed. Kept is not "in use". */
export function keptBecause(
  r: { dirty?: string[]; unchecked?: string[] },
  path: string
): 'dirty' | 'unchecked' | null {
  if (r.dirty?.includes(path)) return 'dirty'
  if (r.unchecked?.includes(path)) return 'unchecked'
  return null
}

/** The log phrase for a kept folder. */
export function keptPhrase(why: 'dirty' | 'unchecked'): string {
  return why === 'dirty'
    ? 'holds uncommitted changes'
    : 'could not be checked (its folder did not answer, or git could not read its status)'
}

/** What a worker start hands back: its session, its folder and its spec file, and the protection its session runs in
 *  (Task K), which its Dispatch records (exec/checkSandbox.ts startedSandboxKind). */
export interface StartedWorker {
  sessionId: string
  cwd: string
  specPath: string
  sandboxKind?: SandboxKind
  /** The work the Task builds on that is not in `cwd`, a folder that is not Astera's to merge into (exec/startCommit.ts):
   *  worker-start answers it, and the worker's brief names it. Absent when nothing lacks. */
  lacking?: TaskEnd[]
}

/** What `startCoordinator` is handed: one Run's coordinator, started on a Claude or Codex account, or as a registered
 *  Antigravity or OpenCode agent (`ext_` id, release step 2), which the Host opens as an agent terminal session.
 *  `brief` is the hand-over brief's **body**: the wiring writes it to a file and gives the session one line pointing at it
 *  (handover.ts's coordinatorLaunchPrompt), since several lines cannot pass through argv. `sandbox`: the Job was made by
 *  a sandboxed session (Job.sandboxed), and its coordinator starts in its CLI's sandbox (final fix pass, C3); never sent
 *  with an agent. */
export type CoordinatorStart = { runId: string; cwd: string; brief: string } & (
  | { accountId: string; agentId?: never; sandbox?: true }
  | { agentId: string; accountId?: never; sandbox?: never; limitResume?: AgentLimitChoice; kind?: 'chat' }
)

export interface OrchServerDeps {
  getState(): OrchState
  /** The folder the app keeps pasted images in (`<profile>/attachments`); an image attachment to an agent chat session must
   *  lie under it. Absent: no image is sent. */
  attachmentsDir?: string
  /** `rollsBack`: this commit undoes an earlier commit of **the same command**, and the command left
   *  nothing else behind either (Host S3 follow-up A36). Only worker-start's failure rollback says
   *  so, after its own `openDispatch`, and only when `startWorker`'s error says the start left
   *  nothing (`leftNothingBehind`: refused before acting, or undone before failing). The Host's receipts then count the two commits as none. Every
   *  other wiring may ignore it: it changes nothing about what is written. */
  setState(next: OrchState, how?: { rollsBack: true }): Promise<void>
  /** Filled in by the wiring that wraps the coordinator (OrchCoordinator.startWorker). worker-start
   *  has already created the dispatchId (after committing openDispatch) and passes it in — this
   *  function only creates the session process, the worktree and the spec file, and never touches
   *  OrchState at all: the server owns the state. retryOf is not here — openDispatch has already
   *  validated it. */
  startWorker(a: {
    dispatchId: string
    taskId: string
    title: string
    spec: string
    /** The finished spec file, when the caller assembled it itself — passed straight through to
     *  OrchCoordinator.startWorker, where the reason it exists is documented. worker-start never sets
     *  it (task.spec is a body and the implementer's template is the right wrapper for it); the
     *  wiring's review path does. */
    specFileContent?: string
    provider: Provider
    accountId: string
    runCwd: string
    worktree: string
    name?: string
    terminal?: string
    terminalCwd?: string
    terminalProvider?: Provider
    terminalAccountId?: string
    /** Set only by recovery (core/recovery/execute.ts) — this wrapper forwards it straight through
     *  to OrchCoordinator.startWorker, where the reason it exists is documented. Nothing else in this
     *  file reads it. */
    resume?: { nativeSessionId?: string; briefing?: string }
    /** Forwarded straight through to OrchCoordinator.startWorker, where the reason it exists is
     *  documented. Type-only pass-through here — this file adds no behaviour for it. */
    launchPhrase?: string
    /** The accounts to roll through when the Task names none of its own (GitHub lifecycle G3c1): a lifecycle Task has
     *  no account by design, and its repair rolls through the Run's latest ordinary Task's (startWorkerWithChain). */
    rollFrom?: string[]
    /** The agent profile the worker starts as (Agent Profiles design §6), read off its Dispatch (`Dispatch.agentProfileId`):
     *  forwarded to the session spawn, which resolves it and falls back to implicit, logged, when it is gone. A reviewer's
     *  start never sets it. */
    agentProfileId?: string
    /** Start the worker in its CLI's sandbox whatever profile it names (final fix pass, C3): a sandboxed session asked
     *  for it (`worker-start`). The wiring adds a Task's or Job's own mark (workSandboxed, exec/workerStart.ts). */
    sandbox?: true
    /** With `sandbox`: where the CLI has no sandbox (Claude Code on Windows without its shell route into Codex's
     *  sandbox), start with its deny rules only, as a sandboxed profile's session does there, rather than be refused. A reviewer of work a profile's switch sandboxed
     *  asks for it (Task K fix rounds 1 and 2, the controller's rulings after E2); a worker, and a reviewer of a
     *  sandboxed session's work, never do (C3 refuses). */
    sandboxDenyOnly?: true
    /** A revised Task's request (universal agents Task 12, revise.ts revisionSectionOf), forwarded to
     *  OrchCoordinator.startWorker for the brief it writes. worker-start sets it on a revision past the first. */
    revision?: RevisionSection
    /** The Task was made by `tasks delegate`: its worker commits wherever it works, the project folder too (commitDuty). */
    delegated?: true
    /** Another computer handed the Task over (Job.placed): its brief says that nothing is pushed. */
    placed?: true
    /** The work the Task builds on, and the root it is brought to (exec/startCommit.ts). worker-start always sets it; the
     *  review, repair and recovery paths start in the folder the work was done in and never do. A start that cannot have
     *  that work throws StartRefused. */
    start?: StartFrom
  }): Promise<StartedWorker>
  releaseWorker(a: { dispatchId: string }): Promise<void>
  /** 그 세션의 롤링 체인을 버린다 — **세션은 죽이지 않는다**(releaseWorker 와 그 점이 다르다).
   *
   *  **Dispatch 가 닫혔는데 세션이 살아 있는 자리에서만 부른다.** 워커는 보고한 뒤에도 일부러 살아
   *  있고(가이드 8절), 롤링 체인은 세션이 죽을 때만 버려졌다. 그 사이의 창에서 롤링은 이미 끝난 일의
   *  세션에 재개 프롬프트를 타이핑하거나(먼저 걸린 대기가 끝난 claude 의 resumeInPlace) 그 세션을 죽이고 다시 띄운다(codex 의
   *  maxed+silent 폴백) — 아무도 요청하지 않은 작업이고, 워크트리 워커라면 커밋 의무까지 딸린다.
   *
   *  **세션을 죽이는 경로에서는 부르지 않는다**(worker-stop, run-delete, run-pause, 그리고
   *  handleExit). 그쪽은 세션 종료가 알아서 체인을 버린다.
   *
   *  주입되지 않으면 아무것도 하지 않는다 — probeLimit?/startValidation? 과 같은 "주입되지 않으면
   *  그 기능이 없다" 관례다. 모르는 sessionId 도 무해하다(코디네이터 쪽 계약). */
  unregisterRolling?(sessionId: string): void
  /** Copies the current `orchestration.json` to `.bak` right before a destructive operation. The
   *  wiring passes OrchestrationStore.backup. Optional for the same reason as now? and log? — if it
   *  is not injected the backup is skipped (existing tests that do not use the store). */
  backup?(): Promise<void>
  /** 이 Run 의 워크트리 브랜치들을 프로젝트 폴더에 합친다 — `run-merge`(사람이 상세 창에서 누른다)
   *  와 `run-delete --merge` 가 부른다. 실패하면 사람이 읽을 이유를 돌려주고, 그때 삭제는 일어나지
   *  않는다(그 case 의 주석). 둘 다 **합친 워크트리를 걷지 않는다** — 폴더 정리는 삭제 모달의
   *  체크박스가 따로 하는 일이다(배선의 reap 옵션, src/core/orchestration/exec/integrateGit.ts 의
   *  worktreeDeps).
   *  주입인 이유: 실제 병합은 git 을 돌리고 Gate 문구까지 만드는 배선의 일이라
   *  src/core/orchestration/exec/integrateGit.ts 에 있고(앱은 src/main/ipc.ts 에서, Host 는
   *  src/host/worktrees.ts 에서 그것을 부른다), 이 파일은 그것을 호출만 한다 — now?/backup? 과 같은
   *  관례로 optional 이다(주입되지 않으면
   *  병합을 요청받아도 할 수 없으므로 거절한다).
   *  `ends` 는 워크트리 폴더이거나 폴더 없는 브랜치다(integrate.ts 의 End). `merged` 는 그중 폴더가 아직 남아 있던
   *  것들과 브랜치의 이름이다(이미 사라진 폴더는 배선이 조용히 걸러 낸다) — 호출자는 이 값을 그대로 사람에게 보여야 한다, 넘긴 목록을 그대로
   *  돌려주면 아무것도 합치지 못했을 때도 성공을 알리게 된다. */
  mergeWorktrees?(
    runCwd: string,
    ends: End[]
  ): Promise<
    | {
        ok: true
        merged: string[]
        uncommitted: number
        /** Worktrees whose uncommitted changes could not be checked (git status failed) — unknown, not 0. */
        unchecked?: string[]
        /** Worktrees that hold uncommitted changes. They are only in that folder, so `run-delete
         *  --remove-worktrees` keeps these folders rather than deleting the changes with them. */
        dirty?: string[]
        /** Worktrees that were not merged because their folder could not be reached (an offline
         *  drive). Their work stays on their branch; `run-delete` keeps these folders too. */
        notMerged?: string[]
      }
    /** `conflict`: the branch that does not merge and the files it conflicts in, when that is why. */
    | { ok: false; reason: string; conflict?: { branch: string; files: string[] } }
  >
  /** 이 경로들의 워크트리를 폴더째 지운다 — `run-delete --remove-worktrees` 가 부른다. 그 안에서
   *  도는 세션을 닫는 일까지 배선이 한다(removeWorktree 의 isPathInUse 가 그러지 않으면 거절한다).
   *  실패한 경로는 돌려준다 — 삭제를 막지는 않지만 응답에 실어 사람이 알 수 있게 한다.
   *
   *  **커밋되지 않은 변경이 있거나 그것을 확인하지 못한 폴더는 지우지 않는다**(배선은
   *  integrateGit.ts 의 worktreeDeps). `failed` 는 지워지지 않은 경로 전부이고, 그 가운데 이유가
   *  있어 남긴 것을 `dirty`(변경이 있다)와 `unchecked`(폴더에 닿지 못했거나 status 를 읽지 못했다)가
   *  말한다. `uncommitted` 는 센 변경의 수다. 셋 다 optional 이다: 그것을 모르는 배선(옛 앱)은
   *  `failed` 만 준다.
   *
   *  `results` 는 폴더 없이 브랜치만 있는 결과들이다(다른 컴퓨터에서 돈 Task). 폴더와 함께 지워지는 브랜치처럼, 합쳐진
   *  것은 지우고 아닌 것은 남겨 `branchesKept` 로 알린다. */
  removeWorktrees?(paths: string[], results?: { repo: string; branches: string[] }): Promise<{
    failed: string[]
    uncommitted?: number
    dirty?: string[]
    unchecked?: string[]
    /** The branches of removed folders, and the results' own, that git kept, their commits never merged (headless runtime
     *  design §7). */
    branchesKept?: string[]
  }>
  /** Risk-6's orphan cleanup: best-effort removal of a Run worktree `run-start` just made with
   *  `makeRunWorktree`, once starting the coordinator then failed. **Never decides that command's
   *  status** — a refused or failed cleanup is logged wherever it is wired (the Host's own version,
   *  `hostOrchDeps`, never calls the app-required flag for it) and left as an orphan on disk; the
   *  command keeps its own 400 and its own reason (Host S3 fix round 1, I1). `inUse` says which kind
   *  of "not removed" it was — still busy, or an outright failure — so the 400's own note can say
   *  which (fix round 2, R2). Optional: without it, the cleanup falls back to `removeWorktrees` alone
   *  if that is wired — see the `run-start` case. **That fallback is new in 88f2700 (Host S3 Task 7),
   *  not something this file always did**: before it, a coordinator that failed to start left `bad(…)`
   *  with no cleanup at all, and the fresh Run worktree was simply orphaned (final review m4). */
  discardRunWorktree?(path: string): Promise<{ removed: boolean; inUse: boolean }>
  /** 이 Run 을 관리할 코디네이터 세션을 띄운다. **`startWorker` 와 같은 꼴이다** — 배선이 채우고,
   *  세션 프로세스만 만들고 OrchState 는 건드리지 않는다(서버가 상태를 소유한다). 첫 입력으로
   *  인수 프롬프트를 받는다(core/orchestration/handover.ts).
   *
   *  주입되지 않으면 코디네이터를 띄우지 않는다 — `probeLimit`·`removeWorktrees` 와 같은 관례이고,
   *  그때 Run 은 앱이 돌린다(옛 동작). */
  startCoordinator?(a: CoordinatorStart): Promise<{
    sessionId: string
    /** A chat coordinator's brief (and the watch on its first turn) is sent only once the Run's slot holds the chat, since the
     *  chat's own collaboration calls are refused until then. Called once, right after the slot is committed, never when another
     *  coordinator took the slot. Absent for every other kind, whose brief travels with the launch. */
    afterAttach?: () => Promise<void>
  }>
  /** Stops a coordinator session `startCoordinator` opened, when the hand-over finds another one
   *  already in the Run's slot (Task 1 fix round 1, I2). Optional: without it that session is left
   *  running and the command says so in the log. `reason` is why, for the log line of whoever stops it.
   *  An agent coordinator's `agt_` id is stopped by the Host's agent terminals (release step 2). */
  stopCoordinator?(sessionId: string, reason?: string): Promise<void>
  /** How long `runs resume` waits for a stopped coordinator's slot to empty before it refuses (review
   *  fix round 1, I2). Absent means RESUME_STOP_WAIT_MS; tests shorten it. */
  resumeStopWaitMs?: number
  /** How long `tasks cancel` waits for the end of what it stopped to be seen before it answers (universal agents Task
   *  14). Absent means CANCEL_SEEN_WAIT_MS; tests shorten it. */
  cancelWaitMs?: number
  /** Records a `check --wait` long-poll entering, for this Run and caller session; the returned
   *  function records its exit (final round 2, I-A; checkWaits.ts). Optional: the Host's command server,
   *  where every CLI call is served, wires it; the app serves no session's `check` and does not. */
  enterCheckWait?(runId: string, sessionId: string): () => void
  /** Whether a Run's coordinator is parked: `true` only while that session has a `check --wait` for that
   *  Run in flight in the process that serves it (I-A). `false` or `null` (cannot tell) otherwise. Absent
   *  means `null`. A fire replaces an idle-only Run, and `run-coordinator-stop` stops an unfinished one,
   *  only on `true`: nothing else tells "parked in check --wait" from "thinking". **May be a Promise**
   *  (final round 3): the app, when it drives, asks the Host, which serves the waits (`coordinator-idle`). */
  coordinatorIdle?(runId: string, sessionId: string): boolean | null | Promise<boolean | null>
  /** 이 Run 이 일할 워크트리를 하나 만들고 그 경로를 낸다. **`startCoordinator` 와 같은 꼴** —
   *  배선이 채우고, 디스크만 만들고 OrchState 는 건드리지 않는다(기록은 setRunWorktree 가 한다).
   *
   *  **왜 인계 시점에 필요한가.** 평소에는 앱의 스케줄러가 첫 슬롯을 채우기 직전에 게으르게 만든다.
   *  그런데 Run 을 코디네이터에게 넘기면 앱은 그 Run 의 슬롯을 더 채우지 않으므로, 만들어 줄 사람이
   *  없어진다 — 한도 1 인 Run 의 코디네이터는 "`--worktree` 를 생략하라"는 배치 규칙을 따를 자리가
   *  아예 없게 된다(handover.ts 가 그렇게 지시한다).
   *
   *  주입되지 않으면 만들지 않는다 — 그때는 worker-start 가 `--worktree` 없는 호출을 소리 내어
   *  거절하므로(아래) 코디네이터가 `--worktree new` 로 갈 수 있다. */
  makeRunWorktree?(a: { repoPath: string; name: string }): Promise<string>
  /** **Either an array or a promise of one, and the three call sites `await` it.**
   *
   *  It is answered locally in the app and across a socket in the Host, and the command layer must
   *  not care which — that is the whole point of the split (host control plane design §5). The union
   *  rather than `Promise<…>` outright: `await` on a plain array is already correct, so the app's
   *  wiring and every test double that returns one stay exactly as they are. */
  listAccounts(provider?: Provider, opts?: { withDefault?: boolean }): OrchAccount[] | Promise<OrchAccount[]>
  readWorker(a: { dispatchId: string; limit?: number }): Promise<string>
  /** Whether work-unit tracking is on — the toggle the three session-task-* commands answer to.
   *  **Orchestration itself has no such toggle**: it is a thing Astera has, like sessions, so the
   *  commands below it are never refused for being switched off. Optional so the existing test
   *  harnesses (and any wiring that predates work-unit tracking) keep compiling; the session-task-*
   *  commands treat a missing implementation the same as `false`.
   *
   *  **A value or a promise of one, and its one call site awaits it — the same union as
   *  `listAccounts` and `repairTargetFor`** (host control plane design §5). Inside the app it is the
   *  settings read it always was; inside the Host it crosses a socket to the app, and this layer must
   *  not be able to tell which. `await` on a plain boolean is already correct, so every existing
   *  wiring and test double stays exactly as it is. */
  trackingEnabled?(): boolean | Promise<boolean>
  /** The agent browser toggle — what `browser-js` answers to. Optional for the same reason as
   *  trackingEnabled, and a value or a promise of one for the same reason. */
  browserEnabled?(): boolean | Promise<boolean>
  /** Runs one script in the calling session's agent browser (main/agentBrowser/runs.ts). Optional:
   *  not injected, `browser-js` answers "agent browser is off". */
  browserRun?(sessionId: string, script: string, sandboxed: boolean): Promise<
    | { ok: true; result: { log: string[]; error?: { message: string; at: string } } }
    | { ok: false; status: 404 | 409; error: string }
  >
  /** The Smart Resume setting — what the `handoff` command answers to. The memo only ever feeds a
   *  Smart Resume briefing, so there is no separate switch (spec §11). Optional for the same reason
   *  as trackingEnabled; absent reads as off, and a value or a promise of one for the same reason. */
  handoffEnabled?(): boolean | Promise<boolean>
  /** Stores a validated memo for the calling session. The server hands over only what it checked
   *  (the body); ipc.ts fills in the facts only the app can vouch for — cwd, provider, git, the
   *  clock — before writing. 409 is "unknown session" (the app has not caught up to a tab that just
   *  opened); 500 is a write that failed. */
  handoffs?: {
    save(
      sessionId: string,
      body: HandoffBody
    ): Promise<{ ok: true; savedAt: string } | { ok: false; status: 409 | 500; error: string }>
  }
  /** The handle the three session-task-* commands call through, shaped so `ipc.ts` can pass
   *  `WorkUnitCollector.startTask/completeTask/cancelTask` straight in. Optional for the same reason
   *  as `trackingEnabled` — when it is not injected, the commands answer `work unit tracking is
   *  off` rather than throwing. */
  sessionTasks?: {
    start(
      sessionId: string,
      objective: string
    ): Promise<{ ok: true; id: string; interruptedId?: string } | { ok: false; reason: string }>
    complete(
      sessionId: string,
      input: { source: 'agent'; checks?: SessionCheck[]; summary?: string }
    ): Promise<{ ok: true; id: string } | { ok: false; reason: string }>
    cancel(
      sessionId: string,
      reason?: string
    ): Promise<{ ok: true; id: string } | { ok: false; reason: string }>
  }
  now?(): string
  /**
   * Decides whether an ended worker session hit a quota limit and returns the reset time (epoch ms).
   * null when it was not a limit or when it could not be decided — the two are not distinguished.
   * If it is not injected, no limit detection happens at all.
   */
  probeLimit?: (d: Dispatch) => Promise<number | null>
  /**
   * 임의 경로를 그것이 속한 프로젝트 루트로 되돌린다. run-create 가 --cwd 를 저장하기 전에
   * 통과시킨다.
   *
   * 소유 판정(core/orchestration/view.ts 의 runsForProject)이 '동일 경로'라, 하위 디렉터리에서
   * 만들어진 Run 은 어떤 프로젝트 목록에도 나타나지 않는다. 질의를 넓히는 대신 저장 값을
   * 여기서 바로잡는다.
   *
   * 주입되지 않으면 정규화하지 않는다 — now?/log?/backup?/probeLimit? 와 같은 관례다.
   */
  resolveProjectRoot?(cwd: string): Promise<string>
  /** Run 의 프로젝트에 저장된 실행 구성 목록. 주입되지 않으면 빈 목록이다 —
   *  now?/log?/backup?/probeLimit? 와 같은 관례다. */
  listRunConfigs?(projectPath: string): Promise<OrchRunConfig[]>
  /** The paired computers, read over the Host's own links (host/remoteComputers.ts). Only the Host injects it. */
  computers?: ComputersPort
  /** 지금 도는 세션 수. **상태에 없는 값이라 주입된다** — 세션은 SessionManager 의 것이고
   *  (core.sessions) 이 층은 OrchState 만 본다. `status` 하나가 쓴다. */
  runningSessions?(): number
  /** 앱의 버전. 주입되지 않으면 `version` 이 그 칸을 비워 답한다 — CLI 는 자기 버전을 빌드에서
   *  받으므로, 앱 쪽 값이 없다고 명령이 실패할 이유는 없다. */
  appVersion?(): string
  /** 검증을 시작한다. **동기다** — 검증은 몇 분이 걸리므로 기다리면 worker_done 응답이 그만큼
   *  늦어지고, 워커 세션이 그 자리에서 멈춘다. 결과는 배선이 나중에 setState 로 커밋한다.
   *  주입되지 않으면 검증이 없는 것으로 동작한다 — validateConfigId 가 걸린 Task 도 worker_done
   *  성공에 곧바로 completed 로 간다(applyWorkerDone 의 canValidate 인자로 전달된다).
   *  validating 으로 보내지 않는 이유는 그 상태에서 꺼내 줄 것이 아무것도 없기 때문이다 —
   *  now?/log?/backup?/probeLimit? 와 같은 "주입되지 않으면 그 기능이 없다" 관례다. */
  startValidation?(a: { taskId: string; cwd: string }): void
  /** 검토를 시작한다. **동기다** — startValidation 과 같은 이유이고, 검토는 세션을 하나 띄우므로
   *  더 오래 걸린다. 배선이 provider·계정을 고르고, 검토 Dispatch 를 열고, 세션을 띄운다.
   *  주입되지 않으면 검토가 없는 것으로 동작한다(applyWorkerDone/applyValidationResult 의
   *  canReview 인자로 전달된다) — reviewing 으로 보내면 그 상태에서 꺼내 줄 것이 없다.
   *
   *  **cwd 를 넘기지 않는다.** 배선은 provider 를 고르려고 구현 Dispatch 를 어차피 찾아야 하고,
   *  그 Dispatch 가 cwd 를 들고 있다. 여기서 넘기면 두 호출자(이 서버와 검증 통과 경로)가 같은 값을
   *  서로 다른 방법으로 구하게 되고, 그 둘은 갈라진다. */
  startReview?(a: { taskId: string }): void
  /** `<specPath>.review.json` 의 본문 — **완성된 경로를 받는다.** suffix(`.review.json`)는 이 파일의
   *  호출부(아래 send worker_done 의 검토 분기)가 붙인다, 한 곳에서만. 여기서 또 붙이면
   *  `….md.review.json.review.json` 을 찾다가 조용히 못 찾아, 구조화된 판정 기능 자체가 죽은 채로
   *  아무 신호도 내지 않는다.
   *  없으면 null(outcome 으로 해석). 읽기 실패는 **던진다** — 서버가 잡아 'malformed' 로 다룬다
   *  (조용히 삼키면 "이슈 없음" 으로 읽혀 깨진 판정이 통과가 된다, 설계 §8.2). convergence 가 없는
   *  Run 에서는 이 함수가 있어도 부르지 않는다 — 그 경로는 오늘과 바이트 단위로 같아야 한다. */
  readReviewFile?(path: string): Promise<string | null>
  /** 판정 직전의 repair 대상(repair.ts 의 repairTargetFor 를 배선이 감싼다) — 마지막 구현·수리
   *  세션이 살아 있으면 그 세션, 아니면 새 워커(설계 D3). applyValidationResult/applyReviewResult 의
   *  `repair` 로 그대로 넘긴다; 주입되지 않으면 넘기지 않고, convergence Run 에서 repair 를 열어야
   *  하는 판정은 그 순수 층이 Gate 로 보낸다(routeFailure, jobs.convergence.gate.repairFailed) —
   *  오늘의 배선은 항상 넘기므로 닿지 않지만, 닿았을 때도 Task 가 validating 에 갇히지 않는다.
   *
   *  **값이거나 그 약속이다 — `listAccounts` 와 같은 이유다**(host control plane 설계 §5). 앱
   *  안에서는 그 자리에서 답하고 Host 에서는 소켓을 건너 답하며, 명령 층은 어느 쪽인지 몰라야
   *  한다. 부르는 자리는 하나뿐이고 거기서 await 한다. */
  repairTargetFor?(taskId: string): RepairTarget | null | Promise<RepairTarget | null>
  /** 판정이 새로 연 repair Dispatch 의 부수 효과(repair.ts 의 performRepair) — spec 파일을 쓰고
   *  살아 있는 세션에 넣거나 새 워커를 띄운다. **커밋 뒤에만 부른다** — 이 파일의 다른 모든 부수
   *  효과와 같은 순서(Dispatch 먼저, 세션은 그다음)다.
   *
   *  **Host 가 앱 없이 이 명령을 받아도 안전한 이유는 이 칸이 아니라 `repairTargetFor` 다**
   *  (ruling F58). 둘 다 host/orchDeps.ts 의 HOST_DRIVES 에 있고, 호출마다 같은 술어
   *  `drive.owns()` 를 동기로 묻는다(S4+S5 R8). Host 가 몰면 둘 다 Host 가 답한다: 대상은 Host 의
   *  레지스트리로 판정하고, 이 훅은 Host 가 직접 spec 을 쓰고 세션을 띄운다. 몰지 않으면 둘 다 S5
   *  이전의 길로 간다: 이 훅은 앱으로 전달되거나, 앱이 없으면 로그만 남기고 삼켜지며,
   *  `repairTargetFor` 는 앱에 묻고 물을 수 없으면 `null` 을 답해 판정이 repair Dispatch 를 열지
   *  않고 `repairFailed` Gate 를 연다. **그러니 삼켜지는 갈래에는 가리킬 Dispatch 가 없다.** 앱이
   *  대상을 답한 뒤 이 훅 전에 떠나면, 운전이 그 사이 Host 로 넘어와 Host 가 띄운다. **두 칸을
   *  다른 묶음이나 다른 술어로 나누는 날 이 문장은 거짓이 된다.** */
  startRepair?(a: { dispatchId: string }): void
  /** Phase 5 A1: starts the run of an external agent on a Dispatch `external-work-start` opened (exec/externalWork.ts).
   *  Absent: the caller has no such driver, and the command refuses. */
  startExternalWork?(a: { dispatchId: string }): void
  /** Sends the work of a Dispatch `remote-work-start` opened to its computer and brings it back (exec/remoteWork.ts). Only the
   *  Host has it: absent, the command refuses. */
  startRemoteWork?(a: { dispatchId: string }): void
  /** 소진 Gate(kind: 'convergence-exhausted')의 retry-once 답(repair.ts 의 repairOnce) — 예산 밖의
   *  repair 를 정확히 하나 연다. gate-resolve 가 그 kind 의 Gate 를 이 답으로 풀 때만 부른다.
   *  **비동기다 — gate-resolve 가 그 반환을 기다린다.** repairOnce 자신은 Dispatch 를 열어 커밋한
   *  뒤에야 resolve 하고 실제 부수 효과(spec 파일 쓰기, 세션 띄우기)는 백그라운드로 넘긴다 — 그래서
   *  이것을 기다리는 것은 "그 Dispatch 가 이미 커밋됐다" 까지만 기다리는 것이다. 기다리지 않으면
   *  gate-resolve 응답이 먼저 나가고, 그 사이 Task 는 ready 에 Dispatch 없이 있어
   *  worker-release·worker-start 가 그 창으로 same-session repair 가 노리는 세션에 슬쩍 들어올 수
   *  있다.
   *
   *  **결과를 돌려준다(전체 브랜치 리뷰, Finding 5).** 사람의 "한 번 더" 가 실제로 아무것도 열지
   *  못했을 때(예: 이 Task 를 막는 다른 Gate 가 이미 열려 있다) gate-resolve 의 200 응답이 그 사실을
   *  담을 수 있게 한다 — repairOnce 자신은 실패를 이미 로그하므로(그 함수의 주석) 이 반환값은 응답에
   *  싣는 용도이지, 여기서 또 로그할 것이 있어서가 아니다. */
  repairOnce?(a: { taskId: string; from?: OrchState; asked?: readonly AskedFinding[] }): Promise<{ ok: true } | { ok: false; error: string }>
  /** Runs a finished Task's checks again (recheck.ts): marks it and starts them in one turn, or refuses with nothing
   *  committed. Only the Host that drives has it: absent, the command refuses. */
  recheck?(a: { taskId: string }): Promise<{ ok: true } | { ok: false; error: string; why?: RecheckWhy }>
  /** Gate 문구의 언어. 배선이 앱 언어를 넘긴다(applyValidationResult/applyReviewResult 의 `lang`
   *  으로 그대로 간다); 주입되지 않으면 영어다.
   *
   *  **값이거나 그 약속이다 — `listAccounts`·`repairTargetFor` 와 같은 이유다**(host control plane
   *  설계 §5). 부르는 자리는 하나뿐이고, 거기서 `repairTargetFor` 바로 옆에서 await 한다. */
  lang?(): Lang | Promise<Lang>
  /** Audit log left behind when task-update bypasses the transition table (canTransition) — the same
   *  shape as log(message: string) in coordinator.ts. The wiring decides where it goes. If it is not
   *  injected (existing tests and the like) logging is skipped — optional for the same reason as
   *  now?. */
  log?(message: string): void
  /** Job Continuity: a worker Dispatch just closed without an outcome, so its Task is stranded.
   *  The app's wiring always injects it and decides inside whether there is anything to do — the
   *  Job Continuity toggle is read there, not here. Optional so tests can leave it out. */
  onDispatchLost?(a: { dispatchId: string }): void
  /** The Run's journal rows the timeline shows (Host journal J7, P10): each ATTEMPT_LOST as `runtime-lost`
   *  and each RECOVERY_STRATEGY_SELECTED as `recovery`. Answered by the Host's own journal (orchDeps'
   *  NOT_FORWARDED). Absent: `runs-follow` shows the state's events only, as before. */
  journalTimeline?(runId: string, state: OrchState): JobEvent[]
  /** The agent sessions the Host holds, live and ended (`sessions list`). **Only the Host injects
   *  the three below**, from its own registries (host/sessions.ts): it is the process that holds the
   *  ptys, so it answers with or without an app. Absent, the three commands answer 409. */
  listSessions?(): Promise<HostSession[]>
  /** A terminal session's screen, rendered, by the app's session id, with up to `lines` rows of
   *  scrollback — empty once it has ended, because the scrollback goes with it. */
  readSession?(id: string, lines: number): Promise<SessionScreen>
  /** Types into a terminal session by the app's session id, then presses Enter when `enter` once the session has
   *  shown the text and gone quiet (ptyDriver's convention), one delivery at a time per session. A write to one that has
   *  ended is dropped by the registry, as every write is. `by.person`: a person sent it, written marked as a person's
   *  (observe deferred fix round 2, Minor b). `guard`: see SendGuard; what it refused with is answered. */
  sendSession?(id: string, text: string, enter: boolean, by?: { person: true }, guard?: SendGuard): ReturnType<SendGuard>
  /** A chat session's last `turns` turns, oldest first, from the transcript or rollout file its agent
   *  CLI writes (core/sessions/chatRead.ts). Host-injected, beside the three above. */
  readChat?(id: string, turns: number): Promise<ChatTurn[]>
  /** The card a chat session holds open, or `null` for none. **Only the app can say**: the card is
   *  in its adapter's protocol state. The app injects it (`core.chat.state(id).request`); the Host
   *  forwards it, and answers `undefined` when the app cannot be asked, which means "not known" and
   *  leaves `pending` out of the reply rather than claiming there is no card. The app answers
   *  `undefined` too for a session it does not hold (yet): it cannot know that session's card. */
  chatPending?(id: string): Promise<ChatPending | null | undefined>
  /** One turn into a chat session. With the app attached the app delivers it through its session
   *  driver (the scheduler's and Slack's), so its turn state stays its own, and refuses while a card
   *  is open. With no app the Host writes the adapter's own bytes to the process itself
   *  (host/orchDeps.ts `chatSend`). Either way one at a time per session. `by.person`: a person sent it (a person's
   *  `sessions send`, a Slack reply), written marked as a person's line (observe deferred fix round 2). */
  chatSend?(id: string, text: string, by?: { person: true }): Promise<ChatSendResult>
  /** The open prompts, from the process that is each session's writer (chat takeover §3.5). The Host
   *  answers its own writer sessions and asks an attached app for the rest; `complete` is false when the
   *  app could not be asked. The app answers every session it holds, complete. */
  chatPrompts?(sessionId?: string): Promise<ChatPromptList>
  /** Allow or deny one open approval, by the session's writer. Never throws for a closed prompt: that is
   *  `{ answered: false, reason: 'not-open' }`. */
  chatAnswer?(sessionId: string, requestId: string, decision: 'allow' | 'deny'): Promise<ChatAnswerResult>
  /** Places one ready Task now, for `tasks dispatch` (CLI spec §18): the driving process's dispatch loop
   *  (exec/dispatchLoop.ts `dispatchOne`), through the slot the loop fills. **Only the Host injects it**,
   *  and answers 409 itself when it does not drive. Absent, the command answers 409. */
  dispatchTask?(taskId: string): Promise<Reply>
  /** What this computer holds a Job's work agent back for (remote short resources design §5.2): its limits and the
   *  disk and memory it measured. **Only a Host injects it**, and it answers null unless the computer is used as a
   *  remote. `worker-start`, `tasks-dispatch` and `external-work-start` read it **before the state**, then decide in
   *  the turn that reads the state and opens the Dispatch, counting the open work agents themselves: two starts at
   *  once cannot both take the last place. A held start answers 409 `RUNTIME_HOLDS_WORK` with the reason. Absent, or
   *  null, every start is admitted. */
  gateFigures?(): Promise<GateFigures | null>
  /** What this computer is short of right now, as one English clause for the record of a work agent that just ended
   *  (remote short resources design §5.7): `the Runtime's disk was full (12 MB free)`, or null. **Only a Host injects
   *  it**, and it answers null unless the computer is used as a remote. Asked when a work agent's session ends with
   *  no report and when one reports `failed`, before the state is read; a failure to read it is logged and costs the
   *  exit or the report nothing (as `probeLimit`'s). Absent, nothing is added. */
  shortNote?(): Promise<string | null>
  /** Starts an agent session for `sessions create` (CLI spec §14): a terminal one through the Host's
   *  spawner (the path its workers take), a chat one through the Host's chat manager (the path its rolls
   *  take). **Only the Host injects it.** Rejects with the reason when the start fails; answers the new
   *  session's row as `sessions list` shows it. */
  createSession?(o: SessionCreate): Promise<HostSession>
  /** Told of every session `sessions create` started and where it was asked from: the pairing's id for a paired
   *  computer, `SESSION_BY_HERE` for this machine's app, CLI or MCP (remote status design §7.3.1). A Runtime's overview
   *  reads it to say "started from this PC / another computer / that computer". Only the Host injects it. */
  noteSessionStarter?(sessionId: string, by: string): void
  /** Whether the session that made a call runs in its CLI's sandbox (its note's `sandboxed`, by the id the call's token
   *  names): what it starts then starts in the sandbox too (final fix pass, C3). Only the Host injects it; absent, no
   *  caller reads as sandboxed. */
  sessionSandboxed?(sessionId: string): boolean | Promise<boolean>
  /** A terminal session's turn, for `sessions send --wait` (CLI spec §15): the hook-event state
   *  `sessions list` reads, with the prompt a `waiting` is. `since` is when the send began; an event
   *  stamped before it reads `unknown`. `typed`: by what the session said last, whatever was typed into it since. null for a
   *  session the Host does not hold. Host-injected, beside `listSessions`. */
  sessionTurn?(id: string, since?: number, typed?: true): Promise<SessionTurn | null>
  /** The agent sessions whose screen waits on a person now, by session id (headless runtime design §4,
   *  host/blockedSessions.ts): a map in the Host's memory, read on every probe of `runs wait` and `runs follow`, so it
   *  is synchronous. Host-injected; absent, nothing is blocked. */
  blockedSessions?(): ReadonlyMap<string, SessionBlock>
  /** A chat session's turn, for the same wait: the status of the adapter that decodes it (the Host's own
   *  when it holds one, the app's otherwise), its last turn's error, and the prompt it is waiting on.
   *  `undefined` when nobody can say. */
  chatTurn?(id: string): Promise<ChatTurnState | undefined>
  /** The Host's ACP agent sessions (S5 Task 9, host/acpSessions.ts) and their permission gate: `sessions create --agent`
   *  starts one, and the sessions and chats commands reach one by its `acp_` id, before any chat name would forward it
   *  to an attached app. **Only the Host injects it**; absent, `--agent` answers 409 and no `acp_` id is known. */
  acpSessions?: AcpSessionsPort & { gate: AcpGatePort }
  /** The Host's agent terminal sessions (S5b, host/agentTerminals.ts): `sessions create --agent --kind terminal` starts
   *  one, and `sessions list --acp` lists them beside the ACP sessions, as the agent sessions started with --agent. Their
   *  read, send and turn are a terminal's, through `listSessions`, `readSession`, `sendSession` and `sessionTurn`, which
   *  the Host joins them into. **Only the Host injects it**; absent, `--agent --kind terminal` answers 409. `stop` ends an
   *  agent coordinator (release step 2): the Host's `stopCoordinator` sends it an `agt_` id. `rename` is `agent-rename`'s
   *  (release step 7). `modelUsageOf` is an OpenCode terminal's usage by model, for `sessions read` (model profiles
   *  design 3.9). */
  agentTerminals?: Pick<AgentTerminalsPort, 'create' | 'list' | 'stop' | 'rename' | 'modelUsageOf'>
  /** The Host's one input path into agent sessions (release step 5, host/agentInput.ts): the scheduler's and Slack's text,
   *  typed only when the agent is free. **Only the Host injects it**; absent, `agent-send` answers 409. */
  agentInput?: AgentInput
  /** Whether this Host can start an Antigravity or OpenCode coordinator (agent terminals and a specs folder). False: run-create
   *  refuses `--coordinator-agent` before anything is written. Absent is as before: only `agentTerminals` decides. */
  canStartAgentCoordinator?: boolean
  /** Whether this Host can start a chat coordinator (an ACP chat the Host opens with the chat brief, for a Job made with
   *  `--coordinator-kind chat`). False or absent: run-create refuses it before anything is written. **Only the Host injects it.** */
  canStartChatCoordinator?: boolean
  /** The MCP access setting (Settings, CLI tab): a chat coordinator works through the Astera tools, so a chat Job is made and
   *  started only while it is `control`. Absent reads as not control. **Only the Host injects it.** */
  mcpAccess?(): Promise<McpAccess>
  /** GitHub through the user's gh (MCP P2-B): the runner, and the worktree registry's entry for a
   *  Run's worktree (its branch, base and repository), or null when the registry does not hold it.
   *  `worktreeOf` is absent on a Host that never loaded its registry (one with no spawner).
   *  `github-pr-create`'s three: push then create (`createPullRequest`), the commits the branch adds
   *  over a base, and the worktree's uncommitted change count (throws when git cannot read it).
   *  **Only the Host injects it**: gh runs on the Host's PATH and login. Absent, the `github-*`
   *  commands answer 409. */
  /** The turn log of an external agent's attempt, a file the Host writes itself (exec/externalWork.ts, `<profile>/orch/review-logs`), or null
   *  when none was written. `tasks-output` answers an external attempt from it, so it needs no app and no terminal tail. Absent,
   *  such an attempt reads as recorded nothing. */
  readExternalLog?(a: { taskId: string; dispatchId: string }): Promise<string | null>
  /** A Run's changed files and one file's diff from this machine's git (remote runtime design Phase 10):
   *  `core/git/changes.ts` over a repo and a range. The Host and the app both inject it. Absent, `runs-changed-files`
   *  and `runs-diff` answer 409. */
  changes?: {
    read(repo: string, base: string, head: string | null): Promise<ChangedFile[] | null>
    diff(repo: string, base: string, head: string | null, f: ChangedFile): Promise<{ diff: string; truncated: boolean } | null>
    /** Whether base is an ancestor of head (Phase 3 Part 4: a range that is not a fast-forward is attributed to no one);
     *  null when git cannot tell. Absent, `runs-changed-files` answers no attribution. */
    isAncestor?(repo: string, base: string, head: string): Promise<boolean | null>
    /** What a folder is at (host/folderCommit.ts); null when git cannot say. Absent, `tasks-result` does not say whether
     *  the code went on since its checks. */
    state?(folder: string): Promise<FolderState | null>
  }
  /** The `files` commands' service (remote files design): core/files/remoteFiles.ts and core/git/projectChanges.ts over a
   *  registered project's folder, read where the project lives. The Host and the app both inject it. Absent, every
   *  `files-*` command answers 409. */
  files?: FilesPort
  /** The Host's server shells (server terminal design 1.1, host/serverShells.ts): a shell a person at a paired computer
   *  opens in a registered project. Absent (the app, a Host built without them), every `terminals-*` answers 501. */
  serverShells?: ServerShellsPort
  /** The Host's language servers hear its own writes (server language servers design §5.1): a file written, renamed,
   *  removed or restored, and a Git discard or pull, by absolute path; `all` reads every open file under the root again
   *  (a folder or a pull changes files nobody named). Absent (the app), nothing is told. */
  lspChanged?(c: { root: string; paths: string[]; deleted: string[]; all?: true }): void
  /** The Host's server Git (server terminal and Git writes design, Part 2, host/serverGit.ts): a project's Git read by a
   *  pairing and written by a person at a paired computer with full control. Absent (the app, a Host built without it),
   *  every `git-*` answers 501. */
  serverGit?: ServerGitPort
  /** The paths the observe audit saw a Task write in a window (Phase 3 Part 4, core/review/auditWrites.ts), or null with
   *  no records. What raises an attribution to "confirmed by observe audit". */
  auditWrites?(a: { taskId: string; since: string; until: string }): Promise<ReadonlySet<string> | null>
  /** The videos and images Tasks made on this machine (Mobile M3d design, core/files/resultFiles.ts). */
  resultFiles?: ResultFiles
  github?: {
    run: GhRunner
    worktreeOf?(path: string): WorktreeInfo | null
    /** `deps` lets the Host record the push and the gh call for whoever asked (credentials design §6). */
    createPr(req: PrCreateRequest, deps?: PrCreateDeps): Promise<PrCreateResult>
    readCommits(worktree: string, base: string): Promise<CommitSummary[]>
    isClean(worktree: string): Promise<{ changedCount: number }>
    /** The folder's `origin` URL, or null (GitHub lifecycle L24); the lifecycle's preflight reads it. */
    originOf?(cwd: string): Promise<string | null>
    /** The Run root brought up to `origin/<branch>`, fast-forward only: "continue" on a GitHub external-head question
     *  (GitHub lifecycle G3b2). */
    fastForward?(cwd: string, branch: string): Promise<{ ok: true } | { ok: false; message: string }>
    /** Settings › GitHub's policy defaults a new lifecycle Job takes (G7a, design §5.1): app-settings.json read when the
     *  Job is made. Rejects when the file cannot be read. Absent, the built-in defaults. */
    lifecycleDefaults?(): Promise<GitHubLifecycleDefaults>
  }
  /** How It Works records (MCP P2-C): understanding.json as it is on disk now, read on every call and
   *  never written (`readUnderstandingFile`). **Only the Host injects it**, over its profile's file: the
   *  app has the records in its own store and no caller asks it. Absent, `understanding-*` answer 409. */
  readUnderstanding?(): Promise<StoreShape>
  /** The agent profile store (Agent Profiles design §6), read when a Job or Task is made from a profile: `run-create`
   *  and `task-create` resolve the id or name and copy the accounts then. The Host and the app both inject it, over the
   *  same profile's file (the Host writes it; both read it), since the app answers its own UI's creates. Absent (the
   *  CLI's state-file reader with no Host, which writes nothing anyway), a Job or Task named with a profile answers
   *  409. Throws RepairNeeded when the file is damaged. */
  readAgentProfiles?(): Promise<AgentProfileStore>
  /** The model profile store and its Ollama check (model profiles design 3.3): `sessions create --model-profile` resolves
   *  the id or name through `read` before anything starts, and the agent managers read it again and check it. **Only the
   *  Host injects it**, over its profile's model-profiles.json. Absent, a session named with a profile is refused as
   *  MODEL_PROFILE_UNKNOWN. `read` throws RepairNeeded when the file is damaged. */
  modelProfiles?: ModelProfilesPort
  /** Settings › 검토자 as app-settings.json holds them (readReviewerSettings), read by `tasks review` to say whether the
   *  review it asks for will be refused for its reviewer's model (model profiles design 3.11, reviewRequireDifferentModel).
   *  Only the Host injects it; absent, only the Task's own ask is told. */
  reviewerSettings?(): Promise<ReviewerSettings>
  /** Whether the app-wide permission mode skips permission checks (app-settings.json's agentPermissionMode is 'yolo'),
   *  read per call when an agent's shell, an MCP client or a plugin starts work as a profile that runs without them
   *  (`profileBypassRefusal`), or an agent session that does (`agentSessionBypassRefusal`). Rejects with RepairNeeded when
   *  the file cannot be read. **Only the Host injects it**: the app answers only its own UI, a person. Absent, such a
   *  caller is refused. */
  appWideYolo?(): Promise<boolean>
  /** The job-source plugins (plugin Phase 4 J10): which there are and a question to one. **Only the Host injects it**,
   *  from its plugin manager and runtime; absent, the sources are GitHub's alone. */
  jobSources?: JobSourcesDeps
  /** The plugins that offer agent tools (plugin agent tools design §2): their tools, a call of one, the app's attention
   *  and the records. **Only the Host injects it**, from its plugin manager and runtime; absent, plugins-tools and
   *  plugins-call answer 409. */
  pluginTools?: PluginToolsDeps
  /** The completion check plugins (plugin Phase 5 C7, C8): which there are, for `tasks add` and `jobs run` to refuse a
   *  missing one early, and a check asked of one, for the checks to run. The Host's is its plugin manager and runtime;
   *  the app's goes through the Host (`plugins-list`, `checks-plugin-run`). Absent, nothing is refused early and a
   *  plugin check is an `error` that says so. */
  completionChecks?: CompletionChecksDeps
  /** What each session spent for a Dispatch or a Run's coordinator (observe mode design §10), which `runs-get` and
   *  `tasks-get` total. **Only the Host injects it**, from its token store (host/tokens/store.ts): it reads the sessions.
   *  Absent, the two leave their token fields out. */
  spentTokens?(): readonly SpentTokens[]
  /** The agents Astera knows (universal agents Task 6): `agents-list`, `agents-inspect` and `agents-doctor`, over the
   *  catalog and the registrations in app-settings.json. **Only the Host injects it** (host/agents.ts); absent, the three
   *  answer 409. */
  agents?: AgentCommands
}

/** A plugin as the early refusal reads it (plugin Phase 5 C7). */
export interface CompletionCheckPlugin {
  id: string
  displayName: string
  /** Its manifest names `completion-check` */
  check: boolean
  enabled: boolean
}

/** How completion check plugins are reached (plugin Phase 5 C7, C8). */
export interface CompletionChecksDeps {
  /** Every installed plugin, or null when the list could not be read (then nothing is refused early). */
  plugins(): Promise<CompletionCheckPlugin[] | null>
  /** Asks plugin `plugin` to check: its answer checked and cut (`checkAnswerOf`), named by its display name. Never
   *  rejects: a plugin that could not answer is an `error` answer saying why. `timeoutMs`: the limit the check's round
   *  has left for this call (PE-B part 2), CHECK_TIMEOUT_MS when absent. */
  run(plugin: string, input: CompletionCheckInput, opts?: { timeoutMs?: number }): Promise<PluginCheckAnswer>
}

/** A chat session's turn as `chatTurn` reads it. `prompt` is the open prompt, as `chats pending` lists
 *  it, or null. */
export interface ChatTurnState {
  alive: boolean
  status: 'idle' | 'working' | 'waiting'
  error: string | null
  prompt: ChatPrompt | null
}

/** What `sessions create` hands the Host, checked. `rollAccountIds` is the whole chain, the account
 *  included, or empty for none; `unattended` is only ever set for a chat session. */
export interface SessionCreate {
  kind: 'terminal' | 'chat'
  accountId: string
  cwd: string
  title?: string
  prompt?: string
  rollAccountIds: string[]
  unattended?: 'hold' | 'deny-after-60s'
  /** `'agent'` when the CLI, MCP or a plugin asked for it (SessionInfo.startedBy): its tab closes when it ends. Absent
   *  for a person's, from a remote controller's new-session dialog or the app. */
  startedBy?: 'agent'
  /** The agent profile the session is started from (Agent Profiles design §5), by its id: `sessions create
   *  --agent-profile` resolves a name first. */
  agentProfileId?: string
  /** The model a chat starts on and how hard it thinks, as a phone's person picked them (mobile model design): held to the
   *  account's own list before anything starts. The CLI has no flag for them. */
  model?: string
  effort?: string
  /** A sandboxed session asked for it (final fix pass, C3): it starts in its CLI's sandbox whatever its profile says,
   *  or is refused (`SANDBOX_UNAVAILABLE`) where that CLI has no sandbox. */
  sandbox?: true
}

type Reply = { status: number; body: unknown }
/** Where a terminal session's turn is (OrchServerDeps.sessionTurn). */
export interface SessionTurn {
  alive: boolean
  state: SessionState
  prompt: 'permission' | 'question' | null
}
/** The looks at a terminal session a text is typed into. The first is asked when the sends before it are done: a reply refuses
 *  it and nothing is typed. The second, with the turn as the session itself told it since, is asked before Enter: a reply
 *  leaves the text there without one. */
export type SendGuard = (typed?: SessionTurn | null) => Promise<Reply | null | void>
const okBody = (body: unknown): Reply => ({ status: 200, body })
/** An optional integer flag within [min, max]; the error text when it is not. */
const boundedInt = (v: unknown, name: string, min: number, max: number, fallback: number): number | string => {
  if (v === undefined) return fallback
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
    return max === Number.MAX_SAFE_INTEGER ? `--${name} must be an integer >= ${min}` : `--${name} must be an integer from ${min} to ${max}`
  return v
}
const bad = (msg: string): Reply => ({ status: 400, body: { error: msg } })
/** 지목한 것이 없다. **400 과 가르는 이유는 CLI 다** — 스크립트가 "인자를 잘못 줬다"(exit 2)와
 *  "그런 id 가 없다"(exit 4)를 구별할 수 있어야 한다(공개 CLI 설계 §8). 그 전에는 둘 다 400 이라
 *  부르는 쪽이 문구를 읽어야 알 수 있었다. */
const notFound = (msg: string): Reply => ({ status: 404, body: { error: msg } })
/** The GitHub writes a worker session is refused (GitHub lifecycle §7.1, G3c2, and `runs-reconverge` since G5c);
 *  `jobs-create` with the lifecycle on and `jobs-create-from-source` from the github source or with the lifecycle on are
 *  refused beside them. */
const GITHUB_WRITES: ReadonlySet<string> = new Set(['github-pr-create', 'github-ci-rerun', 'jobs-create-from-issue', 'runs-reconverge'])
const githubWriteRefusal = (cmd: string): string => `worker sessions cannot write to GitHub: ${cmd} is the coordinator's or the person's`
/** A pure-layer refusal handed straight to the caller: 404 when it is marked `missing` (the id the
 *  caller named is not there — state.ts marks it where it refuses), 400 otherwise. For the cases that
 *  do not go through `commit()`; the same fact must not exit 4 from one command and 2 from another. */
const refused = (r: { error: string; missing?: true }): Reply =>
  r.missing ? notFound(r.error) : bad(r.error)
const denied = (msg: string): Reply => ({ status: 403, body: { error: msg } })
const conflict = (msg: string): Reply => ({ status: 409, body: { error: msg } })
/** An answer that names its failure by `code` (and what else the caller needs to tell it apart, `details`). */
const coded = (status: number, msg: string, code: string, details?: Record<string, unknown>): Reply => ({
  status,
  body: { error: msg, code, ...(details ? { details } : {}) }
})
/** A Run's work that was not merged: with the files it conflicts in and, when what does not merge is the result of another
 *  computer, that computer's name (several-remotes design §17). */
const mergeRefused = (s: OrchState, r: { reason: string; conflict?: { branch: string; files: string[] } }): Reply => {
  const computer = r.conflict && s.dispatches.find((d) => d.remote?.branch === r.conflict!.branch)?.remote?.computer
  return coded(409, r.reason, 'MERGE_FAILED', r.conflict && { files: r.conflict.files, ...(computer !== undefined ? { computer } : {}) })
}

/** A start refused over the work its Task builds on (exec/startCommit.ts): what stands in the way, and for a conflict what
 *  settles it. An integration Task (`parent`) starts without that work, since merging it is its own; it merges in the Run's
 *  worktree, or in a folder of its own where the Run has none, never in the person's project folder. */
const workNotBrought = (s: OrchState, run: JobRun, task: Task, e: StartRefused): Reply => {
  const open = s.tasks.find((t) => t.parentId === task.id && t.status !== 'completed')
  const last = open && s.dispatches.filter((d) => d.taskId === open.id && d.review !== true).at(-1)
  const gate = open && s.gates.find((g) => g.taskId === open.id && g.status === 'open')
  const first =
    open?.status === 'failed'
      ? `run it again with worker-start --task ${open.id}${last ? ` --retry-of ${last.id}` : ''}, and `
      : gate
        ? `its question ${gate.id} is to be answered first; `
        : ''
  const settles =
    e.code !== 'START_CONFLICT'
      ? ''
      : open
        ? ` Its integration task ${open.id} is ${open.status}: ${first}start ${task.id} again when that one is completed.`
        : ` Make a task that merges them with task-create --parent ${task.id}${task.deps.length > 0 ? ` --deps '${JSON.stringify(task.deps)}'` : ''}, ` +
          `start it ${run.worktree !== undefined ? 'without --worktree' : 'with --worktree new --name <name>'}, and start ${task.id} again when it is completed.`
  return coded(409, `task ${task.id} was not started: ${e.message.replace(/\.$/, '')}.${settles}`, e.code, { reason: e.message, lacking: e.ends })
}

/** The worktrees and result branches of `all` a merge leaves out, since the attempt in each was done again elsewhere
 *  (integrate.ts overtaken): logged, and said in the answer, so that nobody takes them for merged. */
const saidRedone = (deps: Pick<OrchServerDeps, 'log'>, id: string, all: string[], merging: End[]): { redone?: string[] } => {
  const names = merging.map(endName)
  const redone = all.filter((p) => !names.includes(p))
  if (redone.length === 0) return {}
  deps.log?.(`merge of ${id}: left out, since another attempt did that work again: ${redone.join(', ')}`)
  return { redone }
}

/** The commands that start a Job's work agent, and so wait at the Runtime's gate. */
const HELD_AT_GATE: ReadonlySet<string> = new Set(['worker-start', 'tasks-dispatch', 'external-work-start'])
/** The gate's answer over `s` as it is in this turn: the wait to answer, or null when the start may go on.
 *  Synchronous on purpose. The figures were read before the state; the open work agents are counted here. */
function heldBack(figures: GateFigures | null, s: OrchState): Reply | null {
  if (!figures) return null
  const answer = admit({ ...figures, open: openWorkCount(s) })
  return answer.ok ? null : holdRefusal(answer.hold)
}

/** A lifecycle Task is carried by Astera (GitHub lifecycle §3.3): no worker is started on it by request. */
const LIFECYCLE_NO_WORKER = 'Astera carries this Task through GitHub itself; it has no worker'

const CHECK_STATUSES: readonly string[] = ['passed', 'failed', 'timed-out', 'not-run', 'error']
/** A validation round's results as a validator sends them (lifecycle-ci-begin): each names its check and a status. */
const checkResultsOk = (v: unknown): v is CheckResult[] =>
  Array.isArray(v) &&
  v.every((r) => {
    const o = r as Record<string, unknown> | null
    return typeof o === 'object' && o !== null && typeof o.configId === 'string' && typeof o.name === 'string' && CHECK_STATUSES.includes(o.status as string)
  })
/** How long after its `startedAt` a `pending:` Dispatch still counts as a start in flight (Host S2
 *  fix round 2, N1). A start waits at most a spawn deadline (SPAWN_DEADLINE_MS, 20 s) plus the
 *  coordinator's idle wait before its prompt (30 s), plus trust and account reads; two minutes covers
 *  that with room to spare, and a test pins that it stays above the sum. Past it, the placeholder is
 *  a start that died: an app that quit inside worker-start leaves one, and nothing else ever closes
 *  it, so the stop goes ahead. */
export const PENDING_START_WINDOW_MS = 2 * 60_000

/** The refusal of every command that stops workers, for a Dispatch whose worker-start has not
 *  answered yet (Host S2 fix round, I1). Its session id is still the `pending:` placeholder, so there
 *  is nothing to kill, and the spawn may still complete and write the real id onto the Dispatch.
 *  Recording it stopped would leave a live agent on a closed Dispatch, and the next `--retry-of`
 *  would put a second one in the same worktree. So the command writes nothing and says to try again.
 *
 *  **Only inside the start window** (`PENDING_START_WINDOW_MS`, fix round 2). An older placeholder
 *  is a start that died, and refusing it forever would leave a Dispatch nothing can close short of
 *  `worker-abandon` or a Host restart. Such a one goes ahead, with no release (`releases`).
 *  Null when no Dispatch among `open` is still starting. */
const stillStarting = (open: readonly Dispatch[], now: string): Reply | null => {
  const d = open.find(
    (x) => isPlaceholderSessionId(x.sessionId) && Date.parse(now) - Date.parse(x.startedAt) < PENDING_START_WINDOW_MS
  )
  // `reason` lets a caller that retries on its own tell this apart (a revoke's pause, remote governance R7-2)
  return d ? { status: 409, body: { error: `the worker is still starting; try again in a moment (dispatch ${d.id})`, code: 'BUSY', reason: 'still-starting' } } : null
}
/** Whether stopping this Dispatch has a session to kill. A placeholder that got past `stillStarting`
 *  is a start that died: no pty was ever opened for it, so there is nothing to release. An external review
 *  never had a session (its `acp:` id names no pty), so there is nothing to release either, and the session of a Task
 *  another computer works is there. */
const releases = (d: Dispatch): boolean => !isPlaceholderSessionId(d.sessionId) && !d.externalReviewer && !d.externalAgent && !d.remote

/** The Job's latest Run **while it still runs**, else undefined. `jobs run` refuses on it, and a fire
 *  skips on it (`run-spawn --unless-running`; the user's ruling of 2026-09-25 on U1): the same test in
 *  both, so a schedule never starts a second Run of a Job beside one `jobs run` would count as running. */
const runningRunOf = (s: OrchState, job: Job, now: string): JobRun | undefined => {
  const latest = latestRunOf(s, job)
  return latest && runMoves(s, job, latest, now) ? latest : undefined
}

/**
 * **Whether something can still move this Run** (Task 1 fix round 1, C1). "Its outcome is `running`"
 * was the test, and it is true of a Run nothing will ever move: one with no Tasks (`outcomeOf` reads
 * that as running, so a just-made Run is not `completed`), one whose coordinator failed to start, or
 * died before it made a Task, or died leaving `ready` Tasks no loop places. Each of those stopped every
 * later fire of its schedule, and every later `jobs run` of its Job, for good.
 *
 * Not running: a finished Run (every Task done), and a paused one (a person resumes it; unchanged from
 * before). Otherwise it runs when any of these holds:
 * - its coordinator's start is in flight (`coordinatorStarting`, I1);
 * - a worker is at work on it (an open Dispatch), a check is (a Task `validating` or `reviewing`),
 *   or it waits on a person (an open Gate);
 * - it is `limited`: its agents resume by themselves at the reset (Task 1 review Minor 3);
 * - its driver, a live coordinator or the app's loop (`placedByApp`), can still start one of its
 *   Tasks (`startable`).
 *
 * **The last clause asks about the Tasks, not only the driver** (final review I1, and the user's U4 of
 * 2026-09-25). An app-placed Run with a Task that failed once, or a `pending` Task behind a dependency
 * that failed for good, has an unfinished Task that nothing will ever start, and it counted as running
 * for ever. A live coordinator on a Run with no Task it can start did the same: a Run made from an
 * objective alone has no Task, and its coordinator is told not to make any (handover.ts).
 *
 * **Such a Run is "idle only", and one rule covers both callers.** `jobs run` does not count it as
 * running and makes the next Run beside it, leaving its coordinator alone (a person may be reading
 * that tab). A fire of a scheduled Job replaces it (`run-spawn --unless-running`, `retireCoordinator`):
 * it stops that coordinator, ends the Run, and makes the next one. So a Run the fire would replace is
 * never one `jobs run` refuses on, and a Run `jobs run` refuses on is never replaced.
 */
export const runMoves = (s: OrchState, job: Job, run: JobRun, now: string): boolean => {
  // A lifecycle Task `runs reconverge` superseded is not part of the Run's work any more (G5c final review I1)
  const tasks = withoutSupersededLifecycle(s.tasks.filter((t) => t.runId === run.id))
  if (tasks.length > 0 && tasks.every(taskFinished)) return false
  if (run.paused === true || job.paused === true) return false
  if (coordinatorStarting(run, Date.parse(now))) return true
  const ids = new Set(tasks.map((t) => t.id))
  if (s.dispatches.some((d) => ids.has(d.taskId) && !d.outcome && !d.endedAt)) return true
  if (tasks.some((t) => t.status === 'validating' || t.status === 'reviewing')) return true
  if (s.gates.some((g) => g.status === 'open' && g.runId === run.id)) return true
  if (limitedUntil(s, run.id, now) !== null) return true
  const coordinated = run.coordinatorSessionId !== undefined
  if (!coordinated && !placedByApp(job, run)) return false
  return startable(tasks, coordinated).size > 0
}

/**
 * The Tasks of one Run its driver can still start, by id (final review I1). The driver is a live
 * coordinator when `coordinated`, else the app's loop.
 * - `ready` under the circuit break: the loop places it (slotsToFill), or opens a Gate on it when it
 *   has no account (tasksMissingAccounts); a coordinator starts it.
 * - `failed` under the circuit break, and `dispatched` with its Dispatch closed: **only a coordinator**
 *   starts them again (`worker-start --retry-of`). Nothing in the app does: slotsToFill takes `ready`
 *   only, and recovery acts on open Dispatches alone. (`runs resume` puts the ones a stop left back to
 *   `ready` on a Run the loop places: state.ts resumeRun.)
 * - `pending`: when each of its dependencies can still complete (`canComplete`), since recomputeReady
 *   frees it only once they are all `completed`.
 */
const startable = (tasks: readonly Task[], coordinated: boolean): Set<string> => {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const memo = new Map<string, boolean>()
  /** Whether this Task can still reach `completed`. A Task under way or with a person (`validating`,
   *  `reviewing`, `blocked`) can. A cycle, or a dependency outside this Run, cannot. */
  const canComplete = (id: string): boolean => {
    const known = memo.get(id)
    if (known !== undefined) return known
    memo.set(id, false)
    const t = byId.get(id)
    const answer =
      t !== undefined &&
      (t.status === 'completed' ||
        t.status === 'validating' ||
        t.status === 'reviewing' ||
        t.status === 'blocked' ||
        canStart(t))
    memo.set(id, answer)
    return answer
  }
  const canStart = (t: Task): boolean => {
    switch (t.status) {
      case 'ready':
        return t.consecutiveFailures < FAILURE_LIMIT
      case 'failed':
      case 'dispatched':
        // A lifecycle Task has no worker, so a coordinator never starts it again: worker-start refuses it (G5c final
        // review I1). Only a person's task-update or `runs reconverge` moves it on.
        return coordinated && t.kind !== 'lifecycle' && t.consecutiveFailures < FAILURE_LIMIT
      case 'pending':
        return t.deps.every(canComplete)
      default:
        return false
    }
  }
  return new Set(tasks.filter(canStart).map((t) => t.id))
}

/**
 * `wait` 가 끝나는 자리. **아직 아니면 null 이고, 그때만 계속 기다린다.**
 *
 * 네 가지로 끝난다. 둘은 일이 끝난 것이고(completed·failed), 둘은 **사람이 손대야 움직이는
 * 것**이다(waiting·paused). 뒤의 둘을 끝으로 치는 이유는 그렇게 안 하면 CI 가 한 시간을 조용히
 * 매달리기 때문이다 — 아무도 안 보는 대기는 실패보다 나쁜 소식이다.
 *
 * 질문을 먼저 본다. 열린 질문이 있는 회차는 Task 가 전부 terminal 이어도 아직 사람을 기다리는
 * 중이고, 그쪽이 스크립트가 먼저 알아야 하는 사실이다.
 */
const waitEndingFor = (s: OrchState, runId: string, now: string, blocks: ReadonlyMap<string, SessionBlock>): WaitEnding | null => {
  const run = s.runs.find((r) => r.id === runId)
  if (!run) return null
  const job = s.jobs.find((j) => j.id === run.jobId)
  const base = { runId, jobId: run.jobId, progress: progressOf(s, runId) }
  const open = s.gates.find((g) => g.status === 'open' && g.runId === runId)
  if (open) return { ...base, state: 'waiting', questionId: open.id, taskId: open.taskId }
  if (run.paused === true || job?.paused === true) return { ...base, state: 'paused' }
  // Headless runtime design §4: a session of the Run waits on its own screen for a person (a consent, a trust question, a
  // sign-in, a permission question, an approval). Nothing moves until someone answers it there, which Astera never does.
  // Only a mark held for BLOCKED_SETTLE_MS ends a wait: rolling answers a rolled session's trust question 400 ms after it
  // sees it, and a mark read in that window is gone a second later.
  const settled = Date.parse(now) - BLOCKED_SETTLE_MS
  const blocked = blockedMarksOf(s, runId, blocks).filter((m) => Date.parse(m.since) <= settled)
  if (blocked.length > 0) return { ...base, state: 'blocked', blocked }
  // Q3 (S6): every worker of this Run waits for a usage limit to reset, so nothing moves before then.
  // The worker resumes by itself at the reset; this only lets a script stop holding on. No Gate (A58).
  // The coordinator's own wait counts as well (S6 limits D2, limitedUntil).
  const limited = limitedUntil(s, runId, now)
  if (limited) return { ...base, state: 'limited', resetsAt: limited }
  const outcome = outcomeOf(s, runId)
  return outcome === 'running' ? null : { ...base, state: outcome }
}

const NO_BLOCKS: ReadonlyMap<string, SessionBlock> = new Map()

/** How long a session's mark must hold before a wait ends on it (waitEndingFor). */
const BLOCKED_SETTLE_MS = 3_000

/** The Host's marks (`blockedSessions`) that are this Run's while it runs: its open Dispatches' sessions, each with its
 *  Task, then its coordinator's. A mark on a Dispatch that ended, another Run's session or a finished Run is not shown. */
export const blockedMarksOf = (s: OrchState, runId: string, blocks: ReadonlyMap<string, SessionBlock>): BlockedMark[] => {
  if (blocks.size === 0 || outcomeOf(s, runId) !== 'running') return []
  const run = s.runs.find((r) => r.id === runId)
  if (!run) return []
  const tasks = new Set(s.tasks.filter((t) => t.runId === runId).map((t) => t.id))
  const marks: BlockedMark[] = []
  for (const d of s.dispatches) {
    if (!tasks.has(d.taskId) || d.outcome || d.endedAt) continue
    const b = blocks.get(d.sessionId)
    if (b) marks.push({ who: 'worker', taskId: d.taskId, sessionId: d.sessionId, reason: b.reason, since: b.since })
  }
  const c = run.coordinatorSessionId !== undefined ? blocks.get(run.coordinatorSessionId) : undefined
  if (c && run.coordinatorSessionId !== undefined) marks.push({ who: 'coordinator', sessionId: run.coordinatorSessionId, reason: c.reason, since: c.since })
  return marks
}

/** How long past its reset a coordinator's stop still counts (S6 limits D2). A stop that should have
 *  been cleared by now (a clear that never came: a lost 'none', a tap that went away mid-episode) must
 *  not end every `runs wait` at once, forever. Ten minutes is past any reset the chain waits out and
 *  resumes after (the resume lands within a minute of the reset). */
const STALE_COORDINATOR_STOP_MS = 10 * 60_000

/** The reset the Run's coordinator is stopped for, or null when it is not stopped, its stop knows no
 *  reset (a switch to another account), or that reset is stale (STALE_COORDINATOR_STOP_MS). */
const coordinatorResetOf = (run: JobRun, now: string): string | null => {
  const at = run.coordinatorSessionId !== undefined ? run.coordinatorStop?.resetsAt : undefined
  if (at === undefined) return null
  const t = Date.parse(at)
  if (!Number.isFinite(t) || t < Date.parse(now) - STALE_COORDINATOR_STOP_MS) return null
  return at
}

/** The earliest reset every agent of the Run is waiting for, or null when any of them is not, or when
 *  the Run is no longer running (its outcome is completed or failed).
 *
 *  **`limited` means "nothing moves on its own before the reset"**, not "nothing can move". A person can
 *  still start a ready Task by hand (RunDetail's start button, or `worker-start`), the same way a person
 *  answers a `waiting` Run's question or resumes a `paused` one. Like those, it ends the wait because
 *  holding on would change nothing by itself.
 *
 *  Workers: every open Dispatch waits on a known reset. Null when any open one does not, a check is
 *  running, a Task is ready to start (the loop may still dispatch it), or nothing is open.
 *
 *  **The coordinator counts too** (S6 limits D2). Stopped with a known reset (coordinatorResetOf), it
 *  makes the Run limited when every open Dispatch is also limited or none is open, and the earliest
 *  reset of them all is the answer. A `ready` Task does not hold that off when the Run is not
 *  app-driven (`appDriven`, schedule.ts): then no loop dispatches it (`slotsToFill` only fills app-driven
 *  Runs) and only the coordinator starts it, which is stopped. */
const limitedUntil = (s: OrchState, runId: string, now: string): string | null => {
  // **Only a Run still running can be limited** (final review I1). A finished Run keeps its
  // coordinatorSessionId (the isRunCoordinator note in handleCommand), so a coordinator that hits a limit
  // after writing its closing summary would otherwise turn `completed` into `limited`, and `jobs run`
  // would refuse the Job until the reset. The Run is over; its real outcome is the answer.
  if (outcomeOf(s, runId) !== 'running') return null
  const run = s.runs.find((r) => r.id === runId)
  const coordinator = run ? coordinatorResetOf(run, now) : null
  const readyHolds = coordinator === null || (run !== undefined && appDriven(s, run))
  const tasks = new Set(s.tasks.filter((t) => t.runId === runId).map((t) => t.id))
  if (
    s.tasks.some(
      (t) =>
        tasks.has(t.id) &&
        (t.status === 'validating' || t.status === 'reviewing' || (t.status === 'ready' && readyHolds))
    )
  )
    return null
  const open = s.dispatches.filter((d) => tasks.has(d.taskId) && !d.endedAt && !d.outcome)
  if (open.length === 0) return coordinator
  let earliest: string | null = coordinator
  for (const d of open) {
    const last = d.resumes?.[d.resumes.length - 1]
    if (!last || last.resumedAt !== undefined || last.resetsAt === undefined) return null
    if (earliest === null || Date.parse(last.resetsAt) < Date.parse(earliest)) earliest = last.resetsAt
  }
  return earliest
}

/**
 * The open Dispatches among `ds` whose worker shows a permission prompt now, by id: the hook-event
 * state `sessions list` reads, with its prompt (host/sessions.ts `sessionTurn`). Only the Host can read
 * it, so elsewhere this is empty, and so is a session it cannot read. A Codex worker writes no hook
 * events and never shows here. Read only: a person answers the prompt in Astera.
 */
const waitingForApprovalIn = async (deps: OrchServerDeps, ds: readonly Dispatch[]): Promise<Set<string>> => {
  const turnOf = deps.sessionTurn
  if (!turnOf) return new Set()
  const open = ds.filter((d) => !d.outcome && !d.endedAt)
  const turns = await Promise.all(open.map((d) => turnOf(d.sessionId).catch(() => null)))
  return new Set(open.filter((_, i) => turns[i]?.prompt === 'permission').map((d) => d.id))
}

/** Commands only the orchestrator may call. Workers do not need check (the worker preamble uses only
 *  send and ask) — and on top of that the single unacknowledged Delivery is shared per Run with the
 *  coordinator, so a worker calling check --ack would acknowledge, on the coordinator's behalf, a
 *  batch the coordinator has not seen yet.
 *
 *  **inbox is blocked too**: ask --resume has an ownership guard so a worker cannot peek at another
 *  worker's answer (the ask branch below), but inbox returns all of s.messages.slice(-limit)
 *  unfiltered and so bypasses that guard — a single `inbox --limit 200` lets a worker read another
 *  worker's question, the body of the coordinator's reply (applyReply puts the answer straight into
 *  the body of a status message), and the spec and results of other Tasks. The remaining read
 *  commands (worker-show, worker-read, tasks-list, questions-list, accounts, jobs-list, jobs-get,
 *  dispatch-show) do not carry another worker's private conversation, so they are not blocked. */
const COORDINATOR_ONLY = new Set([
  'run-create',
  'run-use',
  'run-delete',
  'run-spawn',
  'run-coordinator-stop',
  'run-start-marks-clear',
  'run-start',
  'run-worktree-set',
  'run-pause',
  'run-resume',
  'run-merge',
  'task-create',
  'task-update',
  'worker-start',
  'worker-release',
  'worker-retain',
  'worker-stop',
  'worker-abandon',
  'gate-create',
  'gate-resolve',
  'reply',
  'reset',
  'check',
  'inbox',
  // A worker placing another Task is nested orchestration, refused for worker-start's reason.
  'tasks-dispatch',
  // A worker handing work on is nested orchestration too, as its task-create is (universal agents Task 10).
  'tasks-delegate',
  // A worker sending a Task back to be done again is too (universal agents Task 12).
  'tasks-revise',
  // So is a worker putting a Task before a reviewer of its choosing (universal agents Task 13).
  'tasks-review',
  // And a worker stopping a Task's work, as its worker-stop is (universal agents Task 14).
  'tasks-cancel'
])

/** Session-task commands answer to the work-unit tracking toggle, not the orchestration one. They
 *  are the only commands that do: everything else here drives Jobs, which is what "orchestration"
 *  names. */
const SESSION_TASK_CMDS = new Set(['session-task-start', 'session-task-complete', 'session-task-cancel'])

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)


/** 1 이상의 정수만 통과. CLI 는 숫자를 문자열로 넘길 수도 있으므로 둘 다 받는다. */
const posInt = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
  return Number.isInteger(n) && n >= 1 ? n : null
}

// TaskStatus 유니온에서 파생되지 않는 손수 쓴 목록이다 — 빠뜨려도 컴파일은 통과한다.
// 유일한 증상은 `task-update --status <빠진 상태>` 가 "must be one of ..." 로 거절되는 것이다:
// isTaskStatus 를 쓰는 자리는 그 명령 하나뿐이고(아래 task-update), task-list 는 --status 를
// 검증하지 않는다(모르는 값이면 조용히 빈 목록이 된다). 이 주석은 예전에 task-list 를 가리키고
// 있었는데, 그 문장을 믿고 쓴 테스트는 아무것도 검증하지 못한다.
const TASK_STATUSES: TaskStatus[] = [
  'pending',
  'ready',
  'dispatched',
  'validating',
  'reviewing',
  'completed',
  'failed',
  'blocked'
]
const isTaskStatus = (v: string): v is TaskStatus => (TASK_STATUSES as string[]).includes(v)

/**
 * The values `jobs list --status` takes: the state word the `--human` table prints in its first
 * column (cliHuman.ts `stateWord`), lower case, with `COMPLETE` spelled `completed` as `outcome` spells
 * it. **The filter reads the same word the table shows**, so a person who filtered on `paused` sees
 * PAUSED on every row, and a script can compute the same word from the fields it already gets
 * (`pendingStart`, `paused`, `schedule`, `questionsOpen`, `outcome`).
 */
const JOB_STATES = ['pending', 'paused', 'scheduled', 'waiting', 'running', 'completed', 'failed'] as const
const jobStateOf = (view: Parameters<typeof stateWord>[0]): string => {
  const word = stateWord(view).toLowerCase()
  return word === 'complete' ? 'completed' : word
}

/** The values `sessions list --status` takes. Two read `alive` (the ALIVE/ENDED column of `--human`)
 *  and three read `state`, so each value names one field a script can see. */
const SESSION_STATUSES = ['alive', 'ended', 'working', 'waiting', 'unknown'] as const

/** A filter's value, or why it is refused. `undefined` when the flag was not given. A bare flag
 *  (`--status` with nothing after it arrives as `true`) and an empty value are refused rather than read
 *  as "no filter": a script whose value came back empty would list everything (review M1 on
 *  `runs list --job`). */
function enumFilter<T extends string>(
  flag: string,
  given: unknown,
  known: readonly T[]
): { value: T | undefined } | { error: string } {
  if (given === undefined) return { value: undefined }
  if (typeof given !== 'string' || given === '') return { error: `--${flag} needs a value: one of ${known.join(', ')}` }
  if (!(known as readonly string[]).includes(given))
    return { error: `unknown --${flag}: ${given} (expected one of ${known.join(', ')})` }
  return { value: given as T }
}

/** A list command's `--project`: the project that holds the folder (`findProjectContaining`, the
 *  rule `projects find` uses), `undefined` when the flag was not given, or the refusal: a bare or empty
 *  flag is 400 (never "no filter"), a folder no project holds is 404. */
function projectFilter(s: OrchState, given: unknown): { project: Project | undefined } | { error: Reply } {
  if (given === undefined) return { project: undefined }
  const p = str(given)
  if (p === null) return { error: bad('--project needs a value: a project folder (from `projects list`)') }
  const project = findProjectContaining(s, p)
  return project ? { project } : { error: notFound(`no project registered for: ${p}`) }
}

/** Where a `github-*` command runs gh. A Run's: its worktree, with the branch, base and repository its
 *  registry entry holds. A project's: its registered root. `gh` is the Host's runner. */
export type GithubTarget =
  | { gh: GhRunner; cwd: string; repoPath: string; branch: string; baseRef: string; run: JobRun }
  | { gh: GhRunner; cwd: string; project: Project }

/**
 * The `--run` or `--project` of a `github-*` command (MCP P2-B), exactly one of them.
 *
 * `--project` is the project's **id** (from `projects list`), unlike a list command's `--project`
 * folder: the caller is the MCP server, which names projects by id. A Run's branch is its own only
 * when it works in a worktree the registry still holds; a Run in the project folder, or one whose
 * entry is gone, has none, and gh is never run for it.
 */
export function githubTarget(
  deps: OrchServerDeps,
  s: OrchState,
  args: Record<string, unknown>
): GithubTarget | { error: Reply } {
  if (!deps.github) return { error: conflict(NO_GITHUB_HERE) }
  const gh = deps.github.run
  if ((args.run === undefined) === (args.project === undefined))
    return { error: bad('give exactly one of --run (a Run id) or --project (a project id)') }
  if (args.run !== undefined) {
    const id = str(args.run)
    if (id === null) return { error: bad('--run needs a value: a Run id') }
    const run = s.runs.find((r) => r.id === id)
    if (!run) return { error: notFound(`unknown run: ${id}`) }
    const { worktreeOf } = deps.github
    if (!worktreeOf)
      return { error: conflict("This Host has not loaded its worktree registry (it starts no sessions), so it cannot find a Run's branch") }
    const info = run.worktree ? worktreeOf(run.worktree) : null
    if (!info) return { error: conflict('This Run has no branch of its own') }
    return { gh, cwd: info.path, repoPath: info.repoPath, branch: info.branch, baseRef: info.baseRef, run }
  }
  const id = str(args.project)
  if (id === null) return { error: bad('--project needs a value: a project id (from `projects list`)') }
  const project = findProject(s, id)
  return project ? { gh, cwd: project.path, project } : { error: notFound(`unknown project: ${id}`) }
}

const NO_GITHUB_HERE = 'GitHub commands are answered by the Astera Host, and this caller is not one'

/** The failed Actions run a `rerun` answer reruns (GitHub lifecycle G4): the failing check of the CI read on the head the
 *  round waits on, in the bound repository, from the Run root; or why there is none. */
function rerunTargetOf(
  s: OrchState,
  task: Task
): { cwd: string; repo: GitHubRepo; ciRunId: number; attempt: number; sha: string; check: string; externalId: string } | string {
  const run = s.runs.find((r) => r.id === task.runId)
  const gs = run?.githubState
  const repo = gs?.binding ? repoOfBinding(gs.binding) : null
  const sha = task.ciWait?.sha
  const ci = gs?.ci
  // The failure names its run (final review M2); the check by its id is the fallback for a record older than that.
  // Never by name: two workflows can have checks of one name.
  const failure = ci?.verdict === 'failed' && sha !== undefined && ci.sha === sha ? ci.failure : undefined
  const check = failure ? ci?.checks.find((c) => c.externalId === failure.externalId) : undefined
  const ciRunId = failure?.ciRunId ?? check?.ciRunId
  if (!run?.worktree || !repo || sha === undefined || !failure || ciRunId === undefined)
    return 'No failed CI run of the head this round waits on can be rerun: wait, or mark the Task failed'
  const attempt = failure.ciRunAttempt ?? check?.ciRunAttempt ?? 1
  return { cwd: run.worktree, repo, ciRunId, attempt, sha, check: failure.check, externalId: failure.externalId }
}

/** A failed gh call as a reply: not-found 404, something the person must fix (gh missing, not logged
 *  in) 409, anything else 502, GitHub or gh having failed. The message is `ghFailureSentence`'s. */
export function ghRefusal(f: GhFailed): Reply {
  const status = f.kind === 'not-found' ? 404 : f.kind === 'not-installed' || f.kind === 'auth' ? 409 : 502
  return { status, body: { error: f.message } }
}

const POLL_MS = 50

// How long one `runs-follow` call holds before it answers with nothing new (CLI spec §22): the SDK package's
// FOLLOW_WINDOW_MS (packages/client/src/deadlines.ts), which the CLI and @astera-app/client ask for too. The client asks
// again at once, so this bounds only how long a poll outlives a client that went away, and how often an idle follow
// costs a round trip. `FOLLOW_WINDOW_MAX_MS` caps what a caller may ask for.
export { FOLLOW_WINDOW_MS }
/** How long `runs resume` waits for the coordinator `runs stop` stopped to be gone: the exit release
 *  waits EXIT_DEFER_MS (3 s) after the process exits, so a stop that landed has emptied the slot well
 *  within this. */
export const RESUME_STOP_WAIT_MS = 10_000
/** How long `tasks cancel` waits for the end of what it stopped to be seen (universal agents Task 14): the stop and kill
 *  graces the code already has, added up along the slowest path, an external agent's. Its run sees the closed Dispatch at
 *  its next poll (EXTERNAL_OPEN_POLL_MS), lets the agent end its turn (CANCEL_WAIT_MS), then kills its process group,
 *  which has GROUP_KILL_GRACE_MS before SIGKILL. An account worker's session end reaches handleExit EXIT_DEFER_MS (3 s)
 *  after the exit, within it. Past it the answer says unconfirmed, and an end seen later still confirms the cancel. */
export const CANCEL_SEEN_WAIT_MS = EXTERNAL_OPEN_POLL_MS + CANCEL_WAIT_MS + GROUP_KILL_GRACE_MS
export const FOLLOW_WINDOW_MAX_MS = 60_000

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** How often `sessions send --wait` asks for the turn. Each ask reads the end of a hook file, or crosses
 *  a socket to the app for a chat session it holds, so it is slower than the state polls (POLL_MS). */
export const SESSION_TURN_POLL_MS = 250

/** How a waited turn ended (`sessions send --wait`): `ended` (the turn is over; `error` when it failed),
 *  `prompt` (a person must answer a permission prompt or a question first), `exited` (the session ended
 *  during the wait) or `timeout`. */
type TurnEnding =
  | { state: 'ended'; error?: string }
  | { state: 'prompt'; promptId?: string; prompt: { kind: string; tool?: string | null; summary?: string } }
  | { state: 'exited' }
  | { state: 'timeout' }

/** Asks `probe` every `SESSION_TURN_POLL_MS` until it answers an ending or `timeoutMs` passes. The
 *  asynchronous twin of `pollUntil`, for probes that read a file or cross a socket. */
async function pollTurn(probe: () => Promise<TurnEnding | null>, timeoutMs: number): Promise<TurnEnding> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = await probe()
    if (v !== null) return v
    if (Date.now() >= deadline) return { state: 'timeout' }
    await sleep(Math.min(SESSION_TURN_POLL_MS, Math.max(0, deadline - Date.now())))
  }
}

/** Polls until the condition becomes true or the deadline passes. Returns the value once it is true.
 *  deps.setState is an injected function, so it cannot be intercepted to implement "wake up when a
 *  write happens" — 50ms polling stands in for that. The scheduler already sets a precedent with its
 *  15s polling, and at this app's scale the accuracy is good enough. */
async function pollUntil<T>(
  probe: () => T | null,
  timeoutMs: number
): Promise<{ value: T } | { timedOut: true }> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = probe()
    if (v !== null) return { value: v }
    if (Date.now() >= deadline) return { timedOut: true }
    await sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())))
  }
}

/** 쉼표로 온 계정 목록을 읽고 거절할 이유를 낸다. `null` 이면 통과다.
 *
 *  **두 자리가 같은 규칙을 쓴다** — Task 의 `--account`(그 Task 의 워커)와 Run 의
 *  `--coordinator-account`(그 Run 의 관리자). 층은 다르지만 규칙은 같다: 실재하는 계정이어야
 *  하고, 한 목록 안에서 provider 가 섞이면 안 되고(첫 계정이 provider 를 정하고 나머지는 갈아탈
 *  순서다), 빈 칸과 중복은 손이 미끄러진 것이다. 규칙을 두 번 적으면 한쪽만 고쳐지는 날이 온다. */
function parseAccountList(
  raw: string,
  known: { id: string; provider: Provider }[],
  flag: string
): { ok: true; ids: string[] } | { ok: false; reason: string; missing?: true } {
  const parts = raw.split(',').map((x) => x.trim())
  if (parts.some((x) => x === '')) return { ok: false, reason: `${flag} must not contain an empty entry` }
  const dup = parts.find((x, i) => parts.indexOf(x) !== i)
  if (dup !== undefined) return { ok: false, reason: `${flag} lists ${dup} twice` }
  const unknown = parts.find((x) => !known.some((k) => k.id === x))
  // `missing` is the one refusal here that is about an id the caller named not existing — the
  // caller answers it 404, the rest 400. Carried as a field so nobody has to read it off the words.
  if (unknown !== undefined) return { ok: false, reason: `unknown account: ${unknown}`, missing: true }
  const providerOfId = (id: string): Provider => known.find((k) => k.id === id)!.provider
  const head = providerOfId(parts[0])
  const odd = parts.find((x) => providerOfId(x) !== head)
  if (odd !== undefined)
    return {
      ok: false,
      reason: `${flag} must not mix providers: ${parts[0]} is ${head}, ${odd} is ${providerOfId(odd)}`
    }
  return { ok: true, ids: parts }
}

/** A refusal of the agent profile a Job or Task is made from, with its reason as a field so nobody reads it off the
 *  words (Agent Profiles design §6). */
const profileRefused = (reason: 'agent-profile-unavailable' | 'agent-profile-no-account', msg: string): Reply => ({
  status: 400,
  body: { error: msg, reason }
})

/** Who asks, as the agent rules read it: the Host connection's role, and on a remote controller the principal the Host
 *  bound it to (OrchCaller.principal). */
/** `agentShell`: the CLI runs in the shell of an agent Astera hands no session, and says so (Hermes, spec 2026-12-19
 *  decision 7; host/orch.ts agentShell). Read with role `cli` only: it is a session's shell to every rule here. */
export type RuleCaller = { sessionId: string; role?: string; principal?: ControllerPrincipal; byToken?: true; agentShell?: true }

/** A caller that is an agent rather than a person: an agent session's shell (the CLI with a session id, or with the
 *  agent-shell mark), an MCP client or a plugin. The app and a person's own shell (the CLI with none) are a person's. A remote controller is a person's
 *  only when its client said it is (remote governance design §7.3): an MCP client, a CLI inside an agent session, and
 *  one that did not say (`unsaid`, or no kind) meet every rule an agent here meets. The Runtime's own MCP settings are
 *  not asked of a remote call: MCP authority over a link is decided on the controller's computer (design X1-07). */
export const agentCaller = (caller: RuleCaller): boolean =>
  caller.role === 'mcp' ||
  caller.role === 'plugin' ||
  (caller.role === 'cli' && (caller.sessionId !== '' || caller.agentShell === true)) ||
  (caller.role === 'controller' && caller.principal?.kind !== 'person')

/** Who an ACP agent session belongs to, as its record's `createdBy` names it (S5 Task 9, ADR-UA-11): the agent session
 *  that started it, or a remote controller's client, which has no session (orch.ts drops it). Undefined for a caller
 *  with neither: a person, an MCP client, a plugin. */
export function acpCreatorOf(caller: RuleCaller): string | undefined {
  if (caller.role === 'controller') return caller.principal ? `controller:${caller.principal.clientId}` : undefined
  if (caller.sessionId === '' || caller.sessionId === APP_CALLER || caller.sessionId === HOST_CALLER) return undefined
  return caller.sessionId
}

/** **An agent reaches only the ACP sessions it started** (S5 Task 9, ADR-UA-11): an agent caller reading, sending to,
 *  answering or changing an ACP session is refused with a 403 that names the id unless the session's record names it
 *  as its creator. A person is not bound, and an agent with no identity to be named by (an MCP client, a plugin) reaches
 *  none. Null for a caller the rule lets through and for an id the sessions do not hold, which keeps its own answer. */
export function acpScopeRefusal(acp: Pick<AcpSessionsPort, 'has' | 'record'>, caller: RuleCaller, id: string): Reply | null {
  if (!agentCaller(caller) || !acp.has(id)) return null
  const creator = acpCreatorOf(caller)
  if (creator !== undefined && acp.record(id)?.createdBy === creator) return null
  return denied(withUnsaidNote(caller, `agent session ${id} was not started by this caller: an agent reaches only the agent sessions it started`))
}

/** An OpenCode terminal's usage by model as `sessions read` answers it (model profiles design 3.9): read fresh from
 *  OpenCode's store by the Host's manager. [] for none, and for a read that failed, which never fails the answer. */
async function terminalUsageOf(deps: Pick<OrchServerDeps, 'agentTerminals'>, id: string): Promise<ModelUsageTotal[]> {
  try {
    return (await deps.agentTerminals?.modelUsageOf?.(id, { fresh: true }))?.totals ?? []
  } catch {
    return []
  }
}

/** What `sessions create --agent` answers when the Host's ACP session manager refused or the agent did not start (S5
 *  Task 9), and `sessions resume` for the same refusals (Task 10, host/remoteSessions.ts). Enforce and a sandboxed caller
 *  are 409 with their code (ACP is no sandbox, UA-18); an unknown registration is 404; a start failure is 424 with the
 *  agent's error code and name, and a sign-in is said as what to do (the app words the code itself). */
export function acpStartRefusal(e: unknown): Reply {
  const message = e instanceof Error ? e.message : String(e)
  const code = (e as { code?: unknown } | null)?.code
  const agent = (e as { agent?: unknown } | null)?.agent
  const model = modelProfileRefusal(e)
  if (model) return model
  // The launch gate's refusals (an unconfirmed agent, a missing secret, an unreadable trust store): before the generic 424
  if (isLaunchRefusalCode(code) && typeof agent === 'string')
    return {
      status: LAUNCH_REFUSAL_STATUS[code],
      body: { error: message, code, agent, details: (e as { details?: unknown }).details, nextSteps: (e as { nextSteps?: unknown }).nextSteps }
    }
  for (const prefix of ['ENFORCE_UNAVAILABLE', 'SANDBOX_UNAVAILABLE'])
    if (message.startsWith(`${prefix}:`)) return { status: 409, body: { error: message, code: prefix } }
  if (code === 'NOT_FOUND') return notFound(message)
  if (message.startsWith('CWD_MISSING')) return { status: 400, body: { error: message, code: 'CWD_MISSING' } }
  // An agent's account signs in from a session of its own: its program typed in a terminal signs in the PC's (agentAccount.ts)
  const agentId = (e as { agentId?: unknown } | null)?.agentId
  if (code === 'AUTH_REQUIRED' && typeof agent === 'string' && signsInInSession(agentId))
    return {
      status: 424,
      body: {
        // DeepSeek's account signs in with `dsh web` in its sign-in tab, Hermes's with `hermes model` (agentAccount.ts signInStep)
        error: agentId === 'deepseek-harness'
          ? `${agent} needs you to sign in. Run \`dsh web\` in a terminal with that account in Astera, sign in there, then try again.`
          : agentId === 'hermes-agent'
            ? `${agent} needs you to sign in. Run \`hermes model\` in a terminal with that account in Astera, sign in there, then try again.`
            : `${agent} needs you to sign in. Open a terminal session with it in Astera, sign in there, then try again.`,
        code, agent, agentId
      }
    }
  // The agent's key beside its name, by which the app words a plugin's agent that cannot start (provider plugin SDK §7)
  if (typeof code === 'string' && typeof agent === 'string')
    return {
      status: 424,
      body: {
        error: code === 'AUTH_REQUIRED' ? `${agent} needs you to sign in. Run its command in a terminal, sign in, then try again.` : message,
        code,
        agent,
        ...(typeof agentId === 'string' ? { agentId } : {})
      }
    }
  // The Host is leaving: nothing was started
  if (code === 'CANCELED') return { status: 409, body: { error: message, code } }
  return bad(`could not start the session: ${message}`)
}

/** The status of each model profile refusal (model profiles design 3.3), as the managers and `sessions create` give them.
 *  MODEL_PROFILE_NOT_SELECTABLE (ruling 29): a chat reopened on its profile whose agent did not take the profile's model,
 *  a 424 as a failed check is, with its `reason`. */
const MODEL_PROFILE_STATUS: Readonly<Record<string, number>> = {
  MODEL_PROFILE_UNKNOWN: 404,
  MODEL_PROFILE_ARCHIVED: 409,
  MODEL_PROFILE_UNSUPPORTED: 400,
  MODEL_PROFILE_CHECK_FAILED: 424,
  MODEL_PROFILE_CHANGED: 409,
  MODEL_PROFILE_NOT_ALLOWED: 403,
  MODEL_PROFILE_NOT_SELECTABLE: 424
}

/** A model profile refusal as the caller is answered: `{ error, code }`, with the `reason` (UNSUPPORTED: `agent` or
 *  `runtime`; CHECK_FAILED: the check's failure; NOT_SELECTABLE: `no-model-option`, `model-not-offered` or `refused`) and
 *  the `details` (CHANGED) it carries. */
const modelProfileRefused = (status: number, error: string, code: string, extra: { reason?: string; details?: Record<string, unknown> } = {}): Reply => ({
  status,
  body: { error, code, ...(extra.reason !== undefined ? { reason: extra.reason } : {}), ...(extra.details !== undefined ? { details: extra.details } : {}) }
})

/** What a manager's model profile refusal answers (a start's, host/agentTerminals.ts and host/acpSessions.ts through
 *  modelProfileStart); null for any other error. */
function modelProfileRefusal(e: unknown): Reply | null {
  const code = (e as { code?: unknown } | null)?.code
  if (typeof code !== 'string' || !Object.hasOwn(MODEL_PROFILE_STATUS, code)) return null
  const reason = (e as { reason?: unknown }).reason
  const details = (e as { details?: unknown }).details
  return modelProfileRefused(MODEL_PROFILE_STATUS[code], e instanceof Error ? e.message : String(e), code, {
    ...(typeof reason === 'string' ? { reason } : {}),
    ...(details !== null && typeof details === 'object' && !Array.isArray(details) ? { details: details as Record<string, unknown> } : {})
  })
}

/** **An agent may name only a model profile its owner allowed in collaboration** (model profiles design 3.3): an agent
 *  caller (`agentCaller`: an agent session's shell, an MCP client, a plugin, a remote controller that is not a person) that
 *  `named` a profile whose `allowInCollaboration` is false is refused with a 403. A person is not bound, and neither is a
 *  profile the caller did not name itself (a Job's own, which a person chose). Null when the caller may. */
export function collabProfileRefusal(caller: RuleCaller, p: ModelProfile, named: boolean): Reply | null {
  if (!named || !agentCaller(caller) || p.allowInCollaboration) return null
  return modelProfileRefused(
    403,
    withUnsaidNote(caller, `model profile ${p.name} is not allowed in collaboration: an agent may name only a profile allowed there. Allow it in Settings, or start the session yourself`),
    'MODEL_PROFILE_NOT_ALLOWED'
  )
}

/** **A changed model profile is a person's to accept** (model profiles design 3.5): `acceptModelChange` from an agent
 *  caller (`agentCaller`) is refused with a 403, on `sessions resume` (host/remoteSessions.ts) and on a start on a past
 *  conversation alike. The agent is told what changed (MODEL_PROFILE_CHANGED) and leaves the choice to the person. Null
 *  when the caller may. */
export function modelChangeAcceptRefusal(caller: RuleCaller): Reply | null {
  if (!agentCaller(caller)) return null
  return denied(withUnsaidNote(caller, "a changed model profile is a person's to accept: --accept-model-change is refused to an agent. Ask the person to reopen the session"))
}

/** The model profile store, or the reply that refuses: a caller with no store knows no profile (MODEL_PROFILE_UNKNOWN), and
 *  a store that cannot be read refuses and names the file, as the agent profiles' does. */
async function modelProfileStore(deps: OrchServerDeps, idOrName: string): Promise<{ ok: true; store: ModelProfileStore } | { ok: false; reply: Reply }> {
  if (!deps.modelProfiles) return { ok: false, reply: modelProfileRefused(404, `model profiles are not available to this caller, so ${idOrName} cannot be used here`, 'MODEL_PROFILE_UNKNOWN') }
  try {
    return { ok: true, store: await deps.modelProfiles.read() }
  } catch (e) {
    const refused = conflict(`the model profiles could not be read: ${e instanceof Error ? e.message : String(e)}`)
    return { ok: false, reply: e instanceof RepairNeeded ? { ...refused, body: { ...(refused.body as object), repair: e.file } } : refused }
  }
}

/** A model profile a Job, a Task or a Task's reviewer names (model profiles design 3.7, 3.10), by id or name: refused from
 *  a remote controller (this Host would run the work on its own computer's profile, MODEL_PROFILE_UNSUPPORTED `runtime`),
 *  then read (MODEL_PROFILE_UNKNOWN, MODEL_PROFILE_ARCHIVED). `flag` names it in the sentences. Whether its agent may run
 *  on one, and whether an agent may name it (collabProfileRefusal), are the caller's to ask after. */
async function namedModelProfile(
  deps: OrchServerDeps,
  caller: RuleCaller,
  named: string,
  flag: string
): Promise<{ ok: true; profile: ModelProfile } | { ok: false; reply: Reply }> {
  if (caller.role === 'controller')
    return {
      ok: false,
      reply: modelProfileRefused(400, `${flag} is not for work started on a remote Runtime: name it on the computer whose Astera keeps the profile`, 'MODEL_PROFILE_UNSUPPORTED', { reason: 'runtime' })
    }
  const read = await modelProfileStore(deps, named)
  if (!read.ok) return read
  const profile = findModelProfile(read.store, named)
  if (profile === null) return { ok: false, reply: modelProfileRefused(404, `no model profile is named ${named}: \`model-profiles list\` lists them`, 'MODEL_PROFILE_UNKNOWN') }
  if (profile.status === 'archived')
    return { ok: false, reply: modelProfileRefused(409, `model profile ${profile.name} is archived: restore it to name it`, 'MODEL_PROFILE_ARCHIVED') }
  return { ok: true, profile }
}

/** A model profile argument as given (`--model-profile`, `--reviewer-model-profile`): absent, a value, or the 400 that
 *  refuses one given with none. */
function modelProfileArg(v: unknown, flag: string): { ok: true; named?: string } | { ok: false; reply: Reply } {
  if (v === undefined) return { ok: true }
  const named = str(v)
  if (named === null || named.trim() === '') return { ok: false, reply: bad(`${flag} needs a value: a model profile id or name (from \`model-profiles list\`)`) }
  return { ok: true, named: named.trim() }
}

/** The refusal of a model profile for work that does not run on OpenCode (MODEL_PROFILE_UNSUPPORTED `agent`), `why` said. */
const notOpencodeRefusal = (flag: string, why: string): Reply =>
  modelProfileRefused(400, `${flag} is for an OpenCode external agent: ${why}`, 'MODEL_PROFILE_UNSUPPORTED', { reason: 'agent' })
/** Why an external agent that is not OpenCode takes no model profile. */
const onlyOpencode = (agentId: string): string => `${agentId} does not run on a model profile, only OpenCode does`

/** **A Task's reviewer on a model profile** (model profiles design 3.7): `--reviewer-model-profile` beside `--reviewer`
 *  of an OpenCode external agent, stored on the reviewer as its id; task-create's check, lent to tasks-delegate. Refused
 *  for a reviewer that is not an OpenCode external agent, or none, and as namedModelProfile and collabProfileRefusal
 *  refuse. Absent `named`: the reviewer as it is. */
async function reviewerOnModelProfile(
  deps: OrchServerDeps,
  caller: RuleCaller,
  reviewer: NonNullable<Task['reviewer']> | undefined,
  named: string | undefined
): Promise<{ ok: true; reviewer?: NonNullable<Task['reviewer']> } | { ok: false; reply: Reply }> {
  const flag = '--reviewer-model-profile'
  if (named === undefined) return { ok: true, ...(reviewer !== undefined ? { reviewer } : {}) }
  if (reviewer === undefined)
    return { ok: false, reply: notOpencodeRefusal(flag, 'name it with --reviewer <ext_id>; without --reviewer, Settings decides who reviews') }
  if (!('agentId' in reviewer)) return { ok: false, reply: notOpencodeRefusal(flag, 'a reviewer on accounts runs on their own models') }
  const found = await namedModelProfile(deps, caller, named, flag)
  if (!found.ok) return found
  const registration = await registrationOf(deps, reviewer.agentId)
  const unconfirmed = unconfirmedRefusal(registration, reviewer.agentId)
  if (unconfirmed) return { ok: false, reply: unconfirmed }
  if (registration !== 'opencode') return { ok: false, reply: notOpencodeRefusal(flag, onlyOpencode(reviewer.agentId)) }
  const notAllowed = collabProfileRefusal(caller, found.profile, true)
  if (notAllowed) return { ok: false, reply: notAllowed }
  return { ok: true, reviewer: { agentId: reviewer.agentId, modelProfileId: found.profile.id } }
}

/** What `agents list` says of the registration `agentId` names: OpenCode, another agent, or not confirmed, because the
 *  list could not be read (no agents here, or an answer that is not the list) or does not list it. */
type Registration = 'opencode' | 'other' | 'unread' | 'unlisted'

async function registrationOf(deps: OrchServerDeps, agentId: string): Promise<Registration> {
  if (!deps.agents) return 'unread'
  const rows = await agentRows(deps)
  if (!Array.isArray(rows)) return 'unread'
  for (const row of rows)
    for (const i of row.instances) if (i.kind === 'external' && i.id === agentId) return presetOf(i) === 'opencode' ? 'opencode' : 'other'
  return 'unlisted'
}

/** Whether the registration `agentId` names is OpenCode, as `agents list` answers it; undefined when this caller cannot
 *  tell (no agents, an answer that is not the list, an id it does not list), which the manager then decides. */
async function registrationIsOpencode(deps: OrchServerDeps, agentId: string): Promise<boolean | undefined> {
  const r = await registrationOf(deps, agentId)
  return r === 'opencode' ? true : r === 'other' ? false : undefined
}

/** The refusal of work that would run on a model profile for an agent whose registration is not confirmed (fix round 2):
 *  never made without the profile, and not refused as "not OpenCode" either, since that is not known. Null for a
 *  confirmed one. */
function unconfirmedRefusal(r: Registration, agentId: string): Reply | null {
  if (r === 'unread') return conflict(`the agent list could not be read, so whether ${agentId} is OpenCode is not known and the model profile cannot be applied: try again in a moment`)
  if (r === 'unlisted') return conflict(`the agent list does not list ${agentId}, so the model profile cannot be applied: name an agent registered in Settings, Agents`)
  return null
}

/** What most agents name a conversation by. */
const UUID_CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// OpenCode 1.x and 2.x name a session alike: `ses_` and 26 base62 characters (a range, so a longer one is not turned away)
const OPENCODE_CONVERSATION_ID = /^ses_[0-9A-Za-z]{20,40}$/
// Kimi's begins with `session_`, and Pi takes a name a person chose: never one that reads as an option or a path
const NAMED_CONVERSATION_ID = /^[0-9A-Za-z][0-9A-Za-z_-]{0,99}$/
/** What a conversation's id looks like in each store that does not name it by a UUID, and how that is said. */
const CONVERSATION_IDS: Partial<Record<AgentHistoryStore, { shape: RegExp; says: string }>> = {
  kimi: { shape: NAMED_CONVERSATION_ID, says: 'letters, digits, `-` and `_`' },
  pi: { shape: NAMED_CONVERSATION_ID, says: 'letters, digits, `-` and `_`' },
  // `local-` and 64 hex digits (measured on 1.0.7)
  hermes: { shape: NAMED_CONVERSATION_ID, says: 'letters, digits, `-` and `_`' },
  'opencode-v1': { shape: OPENCODE_CONVERSATION_ID, says: '`ses_` and its letters and digits' },
  'opencode-v2': { shape: OPENCODE_CONVERSATION_ID, says: '`ses_` and its letters and digits' }
}

/** The most a terminal agent's first prompt may hold (release step 7, Task 5): the continue memo's pointer is one line
 *  naming a file, far shorter. */
const FIRST_PROMPT_MAX = 1000
/** What a first prompt on a command line may not hold: a control character (C0, DEL, C1), whose line break would end the
 *  line, and the Unicode line and paragraph separators. */
// eslint-disable-next-line no-control-regex
const FIRST_PROMPT_UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

/** The longest prompt a limit-resume choice carries, in characters. */
const LIMIT_RESUME_PROMPT_MAX = 500

/** `sessions-create`'s app-only `limitResume` read: an object whose optional `prompt` is a string of at most 500
 *  characters, trimmed; a blank one is dropped. */
function limitChoiceOf(v: unknown): { value: AgentLimitChoice } | { error: string } {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return { error: 'limitResume is an object: { prompt? }' }
  const prompt = (v as { prompt?: unknown }).prompt
  if (prompt === undefined) return { value: {} }
  if (typeof prompt !== 'string') return { error: 'limitResume.prompt is text' }
  if (prompt.length > LIMIT_RESUME_PROMPT_MAX) return { error: `limitResume.prompt is at most ${LIMIT_RESUME_PROMPT_MAX} characters` }
  const trimmed = prompt.trim()
  return { value: trimmed === '' ? {} : { prompt: trimmed } }
}

/** `sessions-create`'s app-only `firstPrompt` (release step 7, Task 5) read: one line of 1 to FIRST_PROMPT_MAX characters,
 *  not blank, with no control character; else what is wrong with it. */
function firstPromptOf(v: unknown): string | { error: string } {
  if (typeof v !== 'string' || v.trim() === '') return { error: 'firstPrompt needs a value: one line, the first thing the session is asked' }
  if (v.length > FIRST_PROMPT_MAX) return { error: `firstPrompt is at most ${FIRST_PROMPT_MAX} characters: it is passed on the command line` }
  if (FIRST_PROMPT_UNSAFE.test(v)) return { error: 'firstPrompt is one line with no control characters: it is passed on the command line' }
  return v
}

/** `sessions create --conversation <id> --conversation-store <store>` read: null when none is asked, else the conversation
 *  with its id in its store's shape, or what is wrong with it. Both being given is checked by the caller. */
function conversationOf(args: Record<string, unknown>): { id: string; store: AgentHistoryStore } | { error: string } | null {
  if (args.conversation === undefined && args.conversationStore === undefined) return null
  const store = AGENT_HISTORY_STORES.find((x) => x === args.conversationStore)
  if (store === undefined) return { error: `--conversation-store is one of ${AGENT_HISTORY_STORES.join(', ')}` }
  const id = str(args.conversation)
  const other = CONVERSATION_IDS[store]
  if (id === null || !(other?.shape ?? UUID_CONVERSATION_ID).test(id)) return { error: `--conversation is not a conversation id of the ${store} store: ${other?.says ?? 'a UUID'}` }
  // An agent that names them by a UUID keeps it lower-case (its folders and files are named by them), so an upper-case one is
  // the same conversation; any other id is case-sensitive and passed as given
  return { id: other === undefined ? id.toLowerCase() : id, store }
}

/** What `sessions create --agent --kind terminal` answers when the Host's agent terminal manager refused or the agent did
 *  not start (S5b Task 7): an ACP start's answers (acpStartRefusal), and a registration whose preset opens no terminal is
 *  a 400 with its code, whose sentence names the presets that do. */
export function agentTerminalStartRefusal(e: unknown): Reply {
  const code = (e as { code?: unknown } | null)?.code
  const message = e instanceof Error ? e.message : String(e)
  if (code === 'UNSUPPORTED_AGENT') return { status: 400, body: { error: message, code } }
  if (code === 'LIMIT_RESUME_UNSUPPORTED') return coded(409, message, code)
  return conversationStartRefusal(e) ?? acpStartRefusal(e)
}

/** What a start on a past conversation answers for the conversation's own refusals, a terminal's (release step 6) and a
 *  chat's (round 3, R10) alike; null for any other. */
function conversationStartRefusal(e: unknown): Reply | null {
  const code = (e as { code?: unknown } | null)?.code
  const message = e instanceof Error ? e.message : String(e)
  // A conversation of another agent is a wrong request; one the agent's version cannot open (or whose version is unknown) is
  // a state the person can change
  if (code === 'CONVERSATION_AGENT_MISMATCH') return { status: 400, body: { error: message, code } }
  if (code === 'CONVERSATION_VERSION_UNKNOWN') return coded(409, message, code)
  // CONVERSATION_OPEN: a running session of the Host continues it, named in `details.sessionId`
  if (code === 'CONVERSATION_STORE_MISMATCH' || code === 'CONVERSATION_OPEN') {
    const details = (e as { details?: unknown }).details
    return coded(409, message, code, details !== null && typeof details === 'object' ? (details as Record<string, unknown>) : undefined)
  }
  return null
}

/** Whether a `sessions send` comes from an agent rather than a person: an agent session's shell, an MCP client (it calls
 *  with an empty session id, as a shell does) or a remote controller that is an agent (remote governance design §7.3). */
function sendFromAgent(caller: RuleCaller): boolean {
  const fromMcp = caller.role === 'mcp'
  const fromController = caller.role === 'controller' && agentCaller(caller)
  const fromAgentShell = caller.role === 'cli' && caller.agentShell === true
  return (caller.sessionId !== '' && caller.sessionId !== APP_CALLER && caller.sessionId !== HOST_CALLER) || fromMcp || fromController || fromAgentShell
}
/** A person's send (a shell, the app) is a person's prompt, written marked down to the pty or process: it ends what a
 *  finished Run's or an ended attempt's session still holds, and an agent's or the Host's does not (observe deferred fix
 *  round 2, Minor b). */
const personSendOf = (caller: RuleCaller): { person: true } | undefined =>
  !sendFromAgent(caller) && caller.sessionId !== HOST_CALLER ? { person: true } : undefined

/** The most attachments one send to an agent chat session carries. */
const ATTACHMENTS_MAX = 20
const ACP_IMAGE_MIMES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** `sessions send`'s app-only `attachments` read and checked, before any file is touched: links by location only, images
 *  only from the app's attachments folder, within the size cap, of a type an agent takes, and only for an agent whose
 *  prompt accepts images. Each failure is a reply; nothing is sent then. */
async function acpAttachmentsOf(
  v: unknown,
  acp: NonNullable<OrchServerDeps['acpSessions']>,
  id: string,
  attachmentsDir: string | undefined
): Promise<AcpAttachment[] | Reply> {
  if (!Array.isArray(v) || v.length === 0) return bad('attachments is a list of {kind, path} to attach, at least one')
  if (v.length > ATTACHMENTS_MAX) return bad(`at most ${ATTACHMENTS_MAX} attachments go with one message`)
  const out: AcpAttachment[] = []
  for (const raw of v as unknown[]) {
    const a = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    if (typeof a.path !== 'string' || !nodePath.isAbsolute(a.path)) return bad('every attachment names an absolute path')
    if (a.kind === 'link') out.push({ kind: 'link', path: a.path })
    else if (a.kind === 'image') {
      if (typeof a.mime !== 'string' || !ACP_IMAGE_MIMES.has(a.mime)) return bad('an image attachment is image/png, image/jpeg, image/gif or image/webp')
      out.push({ kind: 'image', path: a.path, mime: a.mime })
    } else return bad("an attachment's kind is link or image")
  }
  const images = out.filter((a) => a.kind === 'image')
  if (images.length === 0) return out
  const dir = attachmentsDir
  if (dir === undefined) return conflict('image attachments are not available here')
  for (const a of images) {
    const resolved = nodePath.resolve(a.path)
    if (!isUnder(dir, resolved)) return bad('an image attachment lies in the app’s attachments folder')
  }
  if (acp.promptCapabilities?.(id)?.image !== true)
    return { status: 409, body: { error: `session ${id}'s agent does not take images`, code: 'ATTACHMENT_UNSUPPORTED' } }
  let total = 0
  for (const a of images) {
    let size: number
    try {
      const st = await fsp.stat(a.path)
      if (!st.isFile()) return bad('an image attachment is a file')
      size = st.size
    } catch {
      return bad('an image attachment could not be found')
    }
    if (size > ACP_IMAGE_MAX_BYTES) return bad(`an image attachment is at most ${ACP_IMAGE_MAX_BYTES / 1024 / 1024} MiB`)
    total += size
    // Defence only: the app sends images past the budget as links, so a send never reaches it
    if (total > ACP_IMAGES_TOTAL_MAX_BYTES) return coded(400, `the images of one message are at most ${ACP_IMAGES_TOTAL_MAX_BYTES / 1024 / 1024} MiB in all`, 'ATTACHMENTS_TOO_LARGE')
  }
  return out
}

/** `sessions send` to an ACP agent session (S5 Task 9): one prompt through the Host's manager, which refuses it (BUSY,
 *  naming the lifecycle) unless the session is ready; nothing is queued. `--wait` reads the manager's turn as a chat's
 *  adapter is read: `idle` ends the wait once `working` was seen, a card (`waiting`) at once. An agent caller reaches
 *  only a session it started (ADR-UA-11); a sandboxed caller does not send to it (`inSandbox`: an ACP session is never
 *  sandboxed). */
async function sendToAcp(
  acp: NonNullable<OrchServerDeps['acpSessions']>,
  caller: RuleCaller,
  id: string,
  text: string,
  args: Record<string, unknown>,
  inSandbox: (() => boolean | Promise<boolean>) | null,
  attachmentsDir?: string
): Promise<Reply> {
  const refused = acpScopeRefusal(acp, caller, id)
  if (refused) return refused
  let attachments: AcpAttachment[] | undefined
  if (args.attachments !== undefined) {
    const checked = await acpAttachmentsOf(args.attachments, acp, id, attachmentsDir)
    if (!Array.isArray(checked)) return checked
    attachments = checked
  }
  if (args.noEnter !== undefined) return bad(`--no-enter is for terminal sessions; ${id} is a chat session, where a send is one turn`)
  if (inSandbox && !(await inSandbox())) return outsideSandbox(`session ${id}`)
  const wait = args.wait === true
  // An observed replay (host/orch.ts OBSERVED) waits again for the turn the first call sent; it sends nothing again
  const resuming = wait && args.resumeWait === true
  const timeoutMs = typeof args.timeoutMs === 'number' && args.timeoutMs >= 0 ? args.timeoutMs : DEFAULT_WAIT_TIMEOUT_MS
  let sawWorking = resuming
  const waitFor = async (): Promise<TurnEnding | null> => {
    const t = acp.turnOf(id)
    if (t === undefined || !t.alive) return { state: 'exited' }
    if (t.status === 'working') sawWorking = true
    if (t.status === 'waiting') {
      const p = t.prompt
      return { state: 'prompt', ...(p ? { promptId: p.id } : {}), prompt: p ? { kind: p.kind, tool: p.tool, summary: p.summary } : { kind: 'approval' } }
    }
    if (t.status === 'idle' && sawWorking) return t.error ? { state: 'ended', error: t.error } : { state: 'ended' }
    return null
  }
  if (resuming) return okBody({ id, sent: true, turn: await pollTurn(waitFor, timeoutMs) })
  try {
    await (attachments ? acp.send(id, text, personSendOf(caller), attachments) : acp.send(id, text, personSendOf(caller)))
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const code = (e as { code?: unknown } | null)?.code
    if (code === 'NOT_FOUND') return notFound(`unknown session: ${id}`)
    if (code === 'COMMAND_WITHHELD' || code === 'BUSY') return { status: 409, body: { error: message, code } }
    return conflict(`could not send to ${id}: ${message}`)
  }
  return okBody(wait ? { id, sent: true, turn: await pollTurn(waitFor, timeoutMs) } : { id, sent: true })
}

/** `sessions create`'s folder. An MCP client starts a session only in a registered project's root, never an arbitrary
 *  folder (MCP P1 design §2, Q5), and a remote controller only on the Runtime's own registered paths (remote runtime
 *  design §4.8); each gets the registered root, not its own spelling. */
function sessionCwdOf(s: OrchState, caller: RuleCaller, asked: string): { cwd: string } | { refused: Reply } {
  if (caller.role !== 'mcp' && caller.role !== 'controller') return { cwd: asked }
  const project = findProjectByPath(s, asked)
  if (!project) return { refused: denied(`${caller.role === 'mcp' ? 'MCP clients' : 'Remote controllers'} start sessions only in a registered project`) }
  return { cwd: project.path }
}

/** A worker's read of another Run's Task or Run (collaboration reads, ADR-UA-11): refused with a 403 that names the id
 *  and carries none of what it addressed. Null for every caller the rule does not bind (a person, a coordinator, a plain
 *  agent session, MCP) and for an id that names nothing, which keeps its own not-found answer. */
function taskScopeRefusal(s: OrchState, caller: RuleCaller, taskId: string): Reply | null {
  const scope = callerScopeOf(s, { sessionId: caller.sessionId, agent: agentCaller(caller) })
  if (!scopeBinds(scope) || !s.tasks.some((t) => t.id === taskId) || taskInScope(s, scope, taskId)) return null
  return denied(`task ${taskId} is not in a Run this session works on`)
}
function runScopeRefusal(s: OrchState, caller: RuleCaller, runId: string): Reply | null {
  const scope = callerScopeOf(s, { sessionId: caller.sessionId, agent: agentCaller(caller) })
  if (!scopeBinds(scope) || (!s.runs.some((r) => r.id === runId) && !s.jobs.some((j) => j.id === runId)) || runInScope(scope, runId)) return null
  return denied(`run ${runId} is not a Run this session works on`)
}

/** The Run `--run` names for the agents reads (agents-eligible, agents-matrix), or none without it. A Job id reads its
 *  latest Run, as the other run reads do, and a Job not run yet is read by its own sandbox (eligible.ts runJobSandboxed),
 *  so a Task of its plan can name its reviewer (universal agents Task 18). An unknown one is 404; a worker session may
 *  name only a Run it works on. */
function agentsRunOf(s: OrchState, caller: RuleCaller, args: Record<string, unknown>): { runId?: string } | { refused: Reply } {
  const asked = str(args.run) ?? str(args.runId)
  if (!asked) return {}
  const runId = resolveRunId(s, asked) ?? asked
  if (!s.runs.some((r) => r.id === runId) && !s.jobs.some((j) => j.id === runId)) return { refused: notFound(`unknown run: ${asked}`) }
  const outOfScope = runScopeRefusal(s, caller, runId)
  return outOfScope ? { refused: outOfScope } : { runId }
}

/** How a refusal of an agent names a remote controller (remote governance design §7.3). */
const REMOTE_AGENT = 'an agent on another computer (an MCP client or a CLI inside an agent session)'

/** A refusal's sentence, closed with UNSAID_CLI_NOTE when the caller is an Astera CLI on another computer that did not
 *  say whether it runs in an agent session: an older one cannot, and updating it is the way out. A client that named no
 *  surface is no Astera CLI, so it gets the sentence alone (the controller's ruling on the Task 5 review). */
export const withUnsaidNote = (caller: RuleCaller, msg: string): string =>
  caller.role === 'controller' && (caller.principal?.kind ?? 'unsaid') === 'unsaid' && caller.principal?.surface === 'cli'
    ? `${msg}.${UNSAID_CLI_NOTE}`
    : msg

/** **An answer to a permission prompt is for a person** (Task 8 fix round 1, the controller's ruling): `chats answer`,
 *  and a remote controller's `sessions-answer` (host/remoteSessions.ts; remote governance design §7.3). Letting a tool
 *  run is the decision the prompt exists to put to someone, so every caller inside an agent session is refused: a
 *  worker, a coordinator and a plain tab alike. The shell's CLI has no ASTERA_SESSION and calls with an empty session
 *  id. Null when the caller may. */
export function answerRefusal(caller: RuleCaller): Reply | null {
  if (caller.sessionId !== '') return denied('chats answer is for a person: run it from a shell, not from inside an agent session')
  // An MCP client calls with an empty session id, so it passed the check above. The MCP gate does
  // not list chats-answer; this refusal keeps the gate from being the only barrier (MCP P1 §2).
  if (caller.role === 'mcp') return denied('chats answer is for a person: run it from a shell, not from an MCP client')
  // An agent's shell with no session says so (Hermes)
  if (caller.role === 'cli' && caller.agentShell === true) return denied("chats answer is for a person: run it from your own shell, not from an agent's shell")
  // A controller has no session either (orch.ts drops it)
  if (caller.role === 'controller' && agentCaller(caller))
    return denied(withUnsaidNote(caller, `chats answer is for a person: answer it from your own Astera or shell, not from ${REMOTE_AGENT}`))
  return null
}

/** `sessions-cancel` of a Claude or Codex chat (Mobile M3b design §4.2): the turn is the person's, so an agent does not
 *  stop it, as it reaches only the agent sessions it started. Null when the caller may. */
export function chatStopRefusal(caller: RuleCaller, id: string): Reply | null {
  if (!agentCaller(caller)) return null
  return denied(withUnsaidNote(caller, `chat session ${id} is a person's to stop: an agent stops only the turns of the agent sessions it started`))
}

/** `sessions-model` of a Claude or Codex chat (mobile model design), by the same rule. Null when the caller may. */
export function chatModelRefusal(caller: RuleCaller, id: string): Reply | null {
  if (!agentCaller(caller)) return null
  return denied(withUnsaidNote(caller, `the model of chat session ${id} is a person's to pick: an agent picks only that of the agent sessions it started`))
}

/** **An agent does not answer another session's prompt** (security review 2026-09-28): `sessions send`'s check, and a
 *  remote controller's raw `sessions-input` (host/remoteSessions.ts; remote governance design §7.3). Text typed into a
 *  terminal session that holds a permission prompt or a question is the answer to it, so it is refused before anything
 *  is typed. A session whose state is not known is not refused: nothing says it is at a prompt. Asked only of an agent;
 *  null when nothing is waiting. */
export async function promptRefusal(
  sessionTurn: NonNullable<OrchServerDeps['sessionTurn']>,
  caller: RuleCaller,
  id: string
): Promise<Reply | null> {
  const now = await sessionTurn(id)
  if (now === null || !now.alive || now.state !== 'waiting' || now.prompt === null) return null
  const from = caller.role === 'mcp' ? 'an MCP client' : caller.role === 'controller' ? 'an agent on another computer' : 'an agent session'
  return conflict(
    withUnsaidNote(
      caller,
      `${id} is waiting on ${now.prompt === 'permission' ? 'a permission prompt' : 'a question'}, and text sent from ${from} would answer it; nothing was sent. Read it with \`astera sessions read --id ${id}\` and tell the person what it is waiting on`
    )
  )
}

/** Characters a terminal takes as keys: every control character but a tab and a line's end. */
const KEYS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/

/**
 * What a paired phone may type into a terminal session (Mobile M1 design §9), or why not. It is typed as keys, so what is not
 * a text is refused: Shift+Tab changes how the agent asks for permission, and an Enter in the middle would answer whatever
 * opens after the first line. A text that starts with `!` is a command the agent's CLI runs here at once with nobody asked,
 * and one with `/` a command of the CLI's own (`/logout`, `/permissions`), so both take the switch that lets a phone allow a
 * command.
 */
function phoneTextFor(text: string, grant: PhoneGrant): { text: string } | { refused: Reply } {
  const lines = text.replace(/\r\n/g, '\n')
  if (KEYS.test(lines)) return { refused: { status: 400, body: { error: 'a message is text: it holds a control character', code: 'INVALID_ARGUMENT' } } }
  if (/^\s*[!/]/.test(lines) && !grant.actions.includes('approve'))
    return { refused: { status: 403, body: { error: 'a message that starts with ! or / is a command on this computer, which this phone may not allow', code: 'PHONE_NOT_ALLOWED' } } }
  return { text: lines }
}

/** The text is in the session's input already, and only its Enter was held. It has a code of its own, for the message must
 *  not be sent again as if it had not been typed. */
const textLeft = (id: string, why: string, reason: string): Reply => ({
  status: 409,
  body: { error: `the message was typed into ${id} and left there without Enter: ${why}`, code: 'SESSION_TEXT_LEFT', reason }
})

/** Whether that turn shows a person something to answer now: a permission, a question, a menu the CLI opened by itself. */
export const asksPerson = (t: SessionTurn | null): boolean => t !== null && t.alive && t.state === 'waiting' && t.prompt !== null

/** What a `sessions send` of anyone but a phone is held by (Mobile M3b design §4.1): a prompt that opened after its text was
 *  typed would take the Enter for its first choice. What was asked before the text is the sender's to answer, and what an
 *  agent may not is refused by `promptRefusal`. */
export function menuGuard(sessionTurn: NonNullable<OrchServerDeps['sessionTurn']>, id: string): SendGuard {
  let asked = false
  return async (after) => {
    // By what the session says of itself, as it is asked after the text: keys typed since leave it unknown otherwise
    if (after === undefined) asked = asksPerson(await sessionTurn(id, undefined, true))
    else if (!asked && asksPerson(after)) return textLeft(id, 'a prompt opened in it meanwhile, which the Enter would answer', 'prompt')
  }
}

/** A phone's message goes to a terminal session only while it waits for its next one (the person's rule of 2026-12-29): with
 *  a prompt open the text would answer it, during a turn it would be queued unseen, and a state nobody can tell (a line
 *  half written at the desk, a Codex turn that failed) may be either. `typed`: the text is in the session's input already, and it is
 *  its Enter that would do so. */
export function phoneSendRefusal(turn: SessionTurn | null, id: string, typed = false): Reply | null {
  if (turn?.alive && turn.state === 'waiting' && turn.prompt === null) return null
  const reason = turn?.alive && turn.state === 'working' ? 'working' : turn?.alive && turn.state === 'waiting' ? 'prompt' : 'unknown'
  const why = { working: 'it is in a turn', prompt: 'it waits on a prompt', unknown: 'whether it waits for a message cannot be told' }[reason]
  if (typed) return textLeft(id, why, reason)
  return { status: 409, body: { error: `${id} takes no message from a phone now: ${why}; nothing was sent`, code: 'SESSION_NOT_WAITING', reason } }
}

/** The commands whose work starts in the sandbox when a sandboxed session asks (final fix pass, C3): a session, a Job
 *  (its coordinator and workers), a Task (its workers), a worker. `tasks add` is `task-create` under another name;
 *  `tasks delegate` makes a Task as task-create does, and Astera starts its worker (universal agents Task 10). */
const STARTS_WORK: ReadonlySet<string> = new Set(['sessions-create', 'run-create', 'task-create', 'tasks-delegate', 'worker-start'])

/** Whether a session the Host holds runs in its CLI's sandbox (OrchServerDeps.sessionSandboxed), answered in the same
 *  turn when the dep answers so; a session it does not hold, or a caller with no such dep, reads as outside it. */
function sessionInSandbox(deps: Pick<OrchServerDeps, 'sessionSandboxed'>, sessionId: string): boolean | Promise<boolean> {
  const r = deps.sessionSandboxed?.(sessionId)
  return r === undefined ? false : typeof r === 'boolean' ? r : r.then((v) => v === true)
}

/** The project a session works in (plugin agent tools design §2): a worker's or a coordinator's is its Run's Job's
 *  project, wherever its worktree is (the `sessions-list --project` rule); any other session's is the project holding its
 *  folder. Undefined when none does. */
export function projectOfSession(s: OrchState, session: Pick<HostSession, 'id' | 'cwd'>): Project | undefined {
  const dispatch = s.dispatches.find((d) => d.sessionId === session.id)
  const runId = dispatch !== undefined ? s.tasks.find((t) => t.id === dispatch.taskId)?.runId : s.runs.find((r) => r.coordinatorSessionId === session.id)?.id
  const run = runId !== undefined ? s.runs.find((r) => r.id === runId) : undefined
  const job = run !== undefined ? jobOf(s, run) : undefined
  if (job !== undefined) {
    const p = s.projects.find((x) => jobInProject(s, job, x))
    if (p !== undefined) return p
  }
  return session.cwd !== null ? findProjectContaining(s, session.cwd) : undefined
}

/** Whether the caller is a session running in its CLI's sandbox (OrchServerDeps.sessionSandboxed): what it starts, a
 *  session, a Job's coordinator, a worker, starts in the sandbox too (final fix pass, C3, the person's decision). The app
 *  and the Host's own loops are no session; a shell has none. */
export function sandboxedCaller(deps: Pick<OrchServerDeps, 'sessionSandboxed'>, caller: { sessionId: string }): boolean | Promise<boolean> {
  if (caller.sessionId === '' || caller.sessionId === APP_CALLER || caller.sessionId === HOST_CALLER) return false
  // Answered in the same turn when the answer is (the Host's is a read of its registries): a command that commits before
  // its first await keeps doing so
  return sessionInSandbox(deps, caller.sessionId)
}

/** **A server shell is for a person at a paired computer with full control** (server terminal design 1.1): nobody else's
 *  command reaches one. Not an agent, an MCP client or a controller that did not say it is a person (agentCaller), not a
 *  read-only pairing, and not this machine's app or CLI either, which open a local terminal instead. Each pairing reaches
 *  only the shells it opened: another's answers as not there. Nothing typed into one is logged. */
async function terminalsCommand(deps: OrchServerDeps, caller: RuleCaller, cmd: ServerShellCommand, args: Record<string, unknown>, s: OrchState): Promise<Reply> {
  const principal = caller.role === 'controller' ? caller.principal : undefined
  if (!principal || agentCaller(caller) || principal.permission !== 'full-control')
    return coded(403, 'a server terminal is for a person at a paired computer with full control', 'RUNTIME_PERMISSION_DENIED')
  const port = deps.serverShells
  if (!port) return coded(501, 'this Host offers no server terminals', 'NOT_OFFERED')
  const owner = principal.clientId
  const who = fileWriterOf(caller)
  const size = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 10_000
  const idOf = (): string | null => (typeof args.id === 'string' && args.id !== '' ? args.id : null)
  const notFound = (id: string): Reply => coded(404, `no terminal ${id} of this computer on this server`, 'SHELL_NOT_FOUND')
  const ended = (id: string): Reply => coded(409, `terminal ${id} has ended`, 'SHELL_ENDED')
  switch (cmd) {
    case 'terminals-open': {
      const key = str(args.root)
      if (!key) return bad('--root is required: a project id, or a name only one project has')
      if (!size(args.cols) || !size(args.rows)) return bad('terminals-open needs whole --cols and --rows from 1')
      const found = findProjectByKey(s, key)
      if ('error' in found)
        return found.error === 'AMBIGUOUS_ROOT'
          ? { status: 400, body: { error: `more than one project is called ${key}: name one by its id`, code: 'AMBIGUOUS_ROOT', ids: found.ids } }
          : coded(404, `no project has the id or name ${key}`, 'ROOT_NOT_FOUND')
      const project = found.project
      if (!isFolder(project.path)) return coded(404, 'the project folder is not there any more', 'ROOT_NOT_FOUND')
      const r = await port.open({ owner, projectId: project.id, root: project.path, title: project.name, cols: args.cols, rows: args.rows })
      if (!r.ok) return coded(r.code === 'RUNTIME_BUSY' ? 429 : 500, r.message, r.code)
      deps.log?.(`terminals-open ${who} ${project.id} ${r.row.id}`)
      return okBody({ id: r.row.id, ptyId: r.row.ptyId, projectId: r.row.projectId, title: r.row.title })
    }
    case 'terminals-list':
      return okBody({ shells: port.list(owner) })
    case 'terminals-input': {
      const id = idOf()
      if (!id) return bad('terminals-input needs --id')
      if (typeof args.data !== 'string' || args.data === '') return bad('terminals-input needs --data')
      if (args.data.length > SESSION_INPUT_MAX) return bad(`terminals-input takes at most ${SESSION_INPUT_MAX} characters at a time`)
      const r = port.input(owner, id, args.data)
      return r === 'ok' ? okBody({ written: args.data.length }) : r === 'ended' ? ended(id) : notFound(id)
    }
    case 'terminals-resize': {
      const id = idOf()
      if (!id) return bad('terminals-resize needs --id')
      if (!size(args.cols) || !size(args.rows)) return bad('terminals-resize needs whole --cols and --rows from 1')
      const r = port.resize(owner, id, args.cols, args.rows)
      return r === 'ok' ? okBody({ applied: true }) : r === 'ended' ? ended(id) : notFound(id)
    }
    case 'terminals-close': {
      const id = idOf()
      if (!id) return bad('terminals-close needs --id')
      const projectId = port.list(owner).find((row) => row.id === id)?.projectId
      if (!port.close(owner, id)) return notFound(id)
      deps.log?.(`terminals-close ${who} ${projectId ?? '?'} ${id}`)
      return okBody({ closed: true })
    }
  }
}

type FilesCommand =
  | 'files-list'
  | 'files-read'
  | 'files-write'
  | 'files-search'
  | 'files-find'
  | 'files-changes'
  | 'files-diff'
  | 'files-image'
  | 'files-mkdir'
  | 'files-rename'
  | 'files-rm'
  | 'files-history'
  | 'files-restore'
  | 'files-watch'
  | 'files-chunk'

/** Whether a file service answer is a refusal: `'refused' in r` does not narrow an answer that is `{}`. */
const isRefused = (r: object): r is Refused => 'refused' in r

/** A file service refusal as the reply: its status, its code, and a conflict's current revision. */
const filesRefused = (r: Refused): Reply => ({
  status: r.refused.status,
  body: { error: r.refused.message, code: r.refused.code, ...(r.refused.current !== undefined ? { current: r.refused.current } : {}) }
})

/** The piece of a file a `-chunk` command asks for; what it reads checks the numbers. */
export function pieceOf(args: Record<string, unknown>): PieceAsked | Reply {
  const since = args.since
  if (
    since !== undefined &&
    (typeof since !== 'object' || since === null || typeof (since as { identity?: unknown }).identity !== 'string' || typeof (since as { size?: unknown }).size !== 'number')
  )
    return bad('--since is the identity and size the first piece gave')
  if (args.bytes !== undefined && typeof args.bytes !== 'boolean') return bad('`bytes` is true or false')
  return {
    offset: args.offset as number,
    length: args.length as number,
    ...(since !== undefined ? { since: since as { identity: string; size: number } } : {}),
    ...(args.bytes === false ? { bytes: false } : {})
  }
}

/** Who a write record names (remote files design, Records and logs): a controller by its name and its declared kind, a
 *  session by its id, an agent's shell, an MCP client or a plugin by what it is, and anyone else as the person. */
function fileWriterOf(caller: RuleCaller): string {
  if (caller.role === 'controller') return `controller:${caller.principal?.name ?? '?'}:${caller.principal?.kind ?? 'unsaid'}`
  if (caller.role === 'mcp' || caller.role === 'plugin') return caller.role
  if (caller.agentShell === true) return 'agent-shell'
  if (caller.sessionId !== '' && caller.sessionId !== APP_CALLER && caller.sessionId !== HOST_CALLER) return `session:${caller.sessionId}`
  return 'person'
}

/** Whether a changed file is a credential file, by its place under the project's folder, so a project registered at `.aws`
 *  itself is closed whole (final review M6). */
const changedCredential = (root: string, f: ChangedFile): boolean =>
  isCredentialFile(nodePath.join(root, f.path)) || (f.oldPath !== undefined && isCredentialFile(nodePath.join(root, f.oldPath)))

/** At most this many paths in one `git-*` write, as the local Git panel takes (src/main/git/ipc.ts PATHS_MAX). */
const GIT_PATHS_MAX = 5000
/** At most this many characters of a commit message (src/main/git/ipc.ts MESSAGE_MAX). */
const GIT_MESSAGE_MAX = 64 * 1024
const GIT_WRITES: ReadonlySet<string> = new Set(SERVER_GIT_WRITES)
const GIT_REFUSED: Record<ServerGitRefusal['refused'], { status: number; code: string; error: string }> = {
  'too-large': { status: 413, code: 'TOO_LARGE', error: 'a file is too large to keep a copy of, so nothing was discarded: discard it in a terminal on the server' },
  'discard-outside': { status: 409, code: 'DISCARD_OUTSIDE_FOLDER', error: 'discarding this rename brings back its old name outside this project\'s folder: discard it in a terminal on the server' },
  'staged-outside': { status: 409, code: 'STAGED_OUTSIDE_FOLDER', error: 'files outside this project\'s folder are staged and a commit would take them: commit in a terminal on the server' },
  operation: { status: 409, code: 'OPERATION_IN_PROGRESS', error: 'a rebase, cherry-pick or revert is stopped part way: continue it in a terminal on the server' },
  'pull-subfolder': { status: 409, code: 'PULL_OUTSIDE_FOLDER', error: 'a pull would change files outside this project\'s folder: pull in a terminal on the server' },
  'no-upstream': { status: 409, code: 'NO_UPSTREAM', error: 'the branch has no upstream to take: set one in a terminal on the server' },
  detached: { status: 409, code: 'DETACHED_HEAD', error: 'HEAD is on no branch: use a terminal on the server' },
}

/**
 * **The `git` commands** (server terminal and Git writes design, Part 2): a project's Git on this machine for the app's
 * Git view on a paired computer. The reads (`git-status`, `git-diff`, `git-amend-info`) go to whoever `files-changes`
 * answers, credential files left out for an agent. A write goes only to a person at a paired computer with full control,
 * as a server terminal does: not an agent, an MCP client or a controller that did not say it is a person, not a
 * read-only pairing, and not this machine's app or CLI, whose Git panel writes locally. A sandboxed session gets none.
 * Paths are checked as the file commands check them; the port keeps every write inside the project's folder. A write
 * that ran leaves one log line naming who and the project, never a message or a path.
 */
async function gitCommand(deps: OrchServerDeps, caller: RuleCaller, cmd: ServerGitCommand, args: Record<string, unknown>, s: OrchState): Promise<Reply> {
  if (await sandboxedCaller(deps, caller)) return denied('a sandboxed session gets no git command: its sandbox decides what it reaches')
  const writes = GIT_WRITES.has(cmd)
  if (writes) {
    const principal = caller.role === 'controller' ? caller.principal : undefined
    if (!principal || agentCaller(caller) || principal.permission !== 'full-control')
      return coded(403, 'a Git write on a server is for a person at a paired computer with full control', 'RUNTIME_PERMISSION_DENIED')
  }
  const port = deps.serverGit
  if (!port) return coded(501, 'this Host offers no server Git', 'NOT_OFFERED')
  const key = str(args.root)
  if (!key) return bad('--root is required: a project id, or a name only one project has')
  const found = findProjectByKey(s, key)
  if ('error' in found)
    return found.error === 'AMBIGUOUS_ROOT'
      ? { status: 400, body: { error: `more than one project is called ${key}: name one by its id`, code: 'AMBIGUOUS_ROOT', ids: found.ids } }
      : coded(404, `no project has the id or name ${key}`, 'ROOT_NOT_FOUND')
  const project = found.project
  const credentials = !agentCaller(caller)
  const who = fileWriterOf(caller)
  const credentialPath = (rel: string): boolean => isCredentialFile(nodePath.join(project.path, rel))
  const pathsOf = (allowAll: boolean): { paths: string[] | 'all' } | Reply => {
    const v = args.paths
    if (allowAll && v === 'all') return { paths: 'all' }
    if (!Array.isArray(v) || v.length === 0 || v.length > GIT_PATHS_MAX || !v.every((p): p is string => typeof p === 'string'))
      return bad(`--paths is a JSON array of 1 to ${GIT_PATHS_MAX} paths relative to the project${allowAll ? ', or all' : ''}`)
    for (const p of v) {
      const r = relPathRefusal(p, { allowEmpty: false })
      if (r) return coded(r.status, r.message, 'PATH_REFUSED')
    }
    return { paths: v }
  }
  const noGit = (r: ServerNoGit): Reply =>
    r.reason === 'not-a-repository'
      ? coded(409, `project ${project.id} is not in a git repository`, 'NOT_A_REPOSITORY')
      : coded(409, `git could not answer for project ${project.id}`, 'GIT_FAILED')
  /** A write's answer: a refusal or no repository by its code, else git's reply as it came, logged. */
  const wrote = (r: GitWriteReply | ServerNoGit | ServerGitRefusal): Reply => {
    if ('git' in r) return noGit(r)
    if ('refused' in r) {
      const x = GIT_REFUSED[r.refused]
      return { status: x.status, body: { error: x.error, code: x.code, ...('path' in r ? { path: r.path } : {}) } }
    }
    deps.log?.(`${cmd} ${who} ${project.id}`)
    if (cmd === 'git-discard' || cmd === 'git-pull') deps.lspChanged?.({ root: project.path, paths: [], deleted: [], all: true })
    return okBody(r)
  }
  if (!isFolder(project.path)) return coded(404, 'the project folder is not there any more', 'ROOT_NOT_FOUND')
  switch (cmd) {
    case 'git-status': {
      const r = await port.status(project.path)
      if ('git' in r) return noGit(r)
      if (credentials) return okBody(r)
      const entries = r.status.entries.filter((e) => !credentialPath(e.path) && (e.oldPath === undefined || !credentialPath(e.oldPath)))
      return okBody({ status: { ...r.status, entries, total: r.status.total - (r.status.entries.length - entries.length) } })
    }
    case 'git-diff': {
      const rel = typeof args.path === 'string' ? args.path : ''
      const lex = relPathRefusal(rel, { allowEmpty: false })
      if (lex) return coded(lex.status, lex.message, 'PATH_REFUSED')
      const side = args.side
      if (side !== 'staged' && side !== 'working') return bad('--side is staged or working')
      if (!credentials && credentialPath(rel)) return coded(403, `${JSON.stringify(rel)} is a credential file: an agent does not read its diff`, 'CREDENTIAL_FILE')
      const r = await port.diff(project.path, rel, side, { credentials })
      return 'git' in r ? noGit(r) : okBody(r)
    }
    case 'git-amend-info': {
      const r = await port.amendInfo(project.path)
      return 'git' in r ? noGit(r) : okBody(r)
    }
    case 'git-stage':
    case 'git-unstage': {
      const p = pathsOf(true)
      if ('status' in p) return p
      return wrote(await (cmd === 'git-stage' ? port.stage(project.path, p.paths) : port.unstage(project.path, p.paths)))
    }
    case 'git-discard': {
      const p = pathsOf(false)
      if ('status' in p) return p
      return wrote(await port.discard(project.path, p.paths as string[]))
    }
    case 'git-commit': {
      const message = typeof args.message === 'string' ? args.message : ''
      if (message.trim() === '') return bad('--message is required: the commit message')
      if (message.length > GIT_MESSAGE_MAX) return bad(`--message takes at most ${GIT_MESSAGE_MAX} characters`)
      if (args.amend !== undefined && typeof args.amend !== 'boolean') return bad('--amend takes no value')
      return wrote(await port.commit(project.path, { message, amend: args.amend === true }))
    }
    case 'git-fetch':
      return wrote(await port.fetch(project.path))
    case 'git-pull':
      return wrote(await port.pull(project.path))
    case 'git-push':
      return wrote(await port.push(project.path))
  }
}

/**
 * **The `files` commands** (remote files design): a registered project's files listed, read, written on the revision the
 * caller read, searched, found by name, and its uncommitted changes with one file's diff, answered where the project lives. The rules,
 * in this order: no service here (409); a sandboxed session (403, its sandbox decides what it reaches); the project, by
 * id or a name only it has; the path's lexical rules; credential files closed to an agent (`agentCaller`). The service
 * checks the real path on every call. A write leaves one log line, with no content in it.
 *
 * Server file operations design: a folder made, an entry renamed, deleted (after a snapshot) or restored leaves one log
 * line too, naming the paths and nothing they hold; an agent removes, renames or restores no folder. A member the port
 * does not have is 409 NOT_OFFERED.
 */
async function filesCommand(deps: OrchServerDeps, caller: RuleCaller, cmd: FilesCommand, args: Record<string, unknown>, s: OrchState): Promise<Reply> {
  const port = deps.files
  if (!port) return conflict('files are read where the project lives, and this caller cannot read them there')
  if (await sandboxedCaller(deps, caller)) return denied('a sandboxed session gets no file command: its sandbox decides what it reaches')
  const key = str(args.root)
  if (!key) return bad('--root is required: a project id, or a name only one project has')
  const found = findProjectByKey(s, key)
  if ('error' in found)
    return found.error === 'AMBIGUOUS_ROOT'
      ? { status: 400, body: { error: `more than one project is called ${key}: name one by its id`, code: 'AMBIGUOUS_ROOT', ids: found.ids } }
      : coded(404, `no project has the id or name ${key}`, 'ROOT_NOT_FOUND')
  const project = found.project
  const pathOf = (allowEmpty: boolean): { rel: string } | Reply => {
    const rel = typeof args.path === 'string' ? args.path : ''
    const r = relPathRefusal(rel, { allowEmpty })
    return r ? coded(r.status, r.message, 'PATH_REFUSED') : { rel }
  }
  const credentials = !agentCaller(caller)
  const folders = credentials
  const notOffered = (): Reply => coded(409, `${cmd} is not offered where this project lives`, 'NOT_OFFERED')
  const who = fileWriterOf(caller)
  switch (cmd) {
    case 'files-mkdir': {
      if (!port.mkdir) return notOffered()
      const p = pathOf(false)
      if ('status' in p) return p
      const r = await port.mkdir(project.path, p.rel, { credentials, folders })
      if (isRefused(r)) return filesRefused(r)
      deps.log?.(`files-mkdir ${who} ${project.id} ${p.rel}`)
      return okBody(r)
    }
    case 'files-rename': {
      if (!port.rename) return notOffered()
      const p = pathOf(false)
      if ('status' in p) return p
      const to = typeof args.to === 'string' ? args.to : ''
      if (to === '') return bad('--to is required: the new path, relative to the project, written with /')
      const lex = relPathRefusal(to, { allowEmpty: false })
      if (lex) return coded(lex.status, lex.message, 'PATH_REFUSED')
      const r = await port.rename(project.path, p.rel, to, { credentials, folders })
      if (isRefused(r)) return filesRefused(r)
      deps.log?.(`files-rename ${who} ${project.id} ${p.rel} ${to}`)
      deps.lspChanged?.({ root: project.path, paths: [nodePath.join(project.path, to)], deleted: [nodePath.join(project.path, p.rel)], all: true })
      return okBody(r)
    }
    case 'files-rm': {
      if (!port.rm) return notOffered()
      const p = pathOf(false)
      if ('status' in p) return p
      const r = await port.rm(project.path, p.rel, { credentials, folders })
      if ('refused' in r) return filesRefused(r)
      deps.log?.(`files-rm ${who} ${project.id} ${p.rel}`)
      deps.lspChanged?.({ root: project.path, paths: [], deleted: [nodePath.join(project.path, p.rel)], all: true })
      return okBody(r)
    }
    case 'files-history': {
      if (!port.history) return notOffered()
      const r = await port.history(project.path, { credentials })
      return 'refused' in r ? filesRefused(r) : okBody(r)
    }
    case 'files-restore': {
      if (!port.restore) return notOffered()
      const id = str(args.id)
      if (!id) return bad('--id is required: an id from files history')
      const r = await port.restore(project.path, id, { credentials, folders })
      if ('refused' in r) return filesRefused(r)
      deps.log?.(`files-restore ${who} ${project.id} ${r.path}`)
      deps.lspChanged?.({ root: project.path, paths: [nodePath.join(project.path, r.path)], deleted: [], all: true })
      return okBody(r)
    }
    case 'files-watch': {
      if (!port.watch) return notOffered()
      const watch = str(args.watch)
      if (!watch) return bad('--watch is required: the id of the caller\'s watch loop')
      const dirs = args.dirs ?? []
      const files = args.files ?? []
      if (!Array.isArray(dirs) || !Array.isArray(files)) return bad('--dirs and --files are JSON arrays')
      const wait = typeof args.wait === 'number' ? args.wait : 25_000
      const r = await port.watch(project.path, { watch, dirs: dirs as never, files: files as never, wait }, { credentials })
      return 'refused' in r ? filesRefused(r) : okBody(r)
    }
    case 'files-chunk': {
      if (!port.chunk) return notOffered()
      const p = pathOf(false)
      if ('status' in p) return p
      const piece = pieceOf(args)
      if ('status' in piece) return piece
      const r = await port.chunk(project.path, p.rel, piece, { credentials })
      return 'refused' in r ? filesRefused(r) : okBody(r)
    }
    case 'files-list': {
      const p = pathOf(true)
      if ('status' in p) return p
      const r = await port.list(project.path, p.rel, { credentials })
      return 'refused' in r ? filesRefused(r) : okBody(r)
    }
    case 'files-read': {
      const p = pathOf(false)
      if ('status' in p) return p
      const r = await port.read(project.path, p.rel, { credentials })
      return 'refused' in r ? filesRefused(r) : okBody(r)
    }
    case 'files-image': {
      const p = pathOf(false)
      if ('status' in p) return p
      const r = await port.image(project.path, p.rel, { credentials })
      return 'refused' in r ? filesRefused(r) : okBody(r)
    }
    case 'files-write': {
      const p = pathOf(false)
      if ('status' in p) return p
      if (typeof args.text !== 'string') return bad('--text is required: the new content, or - to read it from stdin')
      const expect = str(args.expect)
      const create = args.create === true
      if ((expect === null) === !create) return bad('give exactly one of --expect <revision> (replace the file you read) and --create (a new file)')
      const r = await port.write(project.path, p.rel, args.text, { ...(expect !== null ? { expect } : { create: true as const }), credentials })
      if ('refused' in r) return filesRefused(r)
      deps.log?.(`files-write ${fileWriterOf(caller)} ${project.id} ${p.rel} ${r.revision}`)
      deps.lspChanged?.({ root: project.path, paths: [nodePath.join(project.path, p.rel)], deleted: [] })
      return okBody(r)
    }
    case 'files-search': {
      const dir = typeof args.path === 'string' ? args.path : ''
      const lex = relPathRefusal(dir, { allowEmpty: true })
      if (lex) return coded(lex.status, lex.message, 'PATH_REFUSED')
      const query = typeof args.query === 'string' ? args.query : ''
      const r = await port.search(project.path, query, dir !== '' ? { dir } : {})
      return 'refused' in r ? filesRefused(r) : okBody(r)
    }
    case 'files-find': {
      const query = typeof args.query === 'string' ? args.query : ''
      const r = await port.find(project.path, query, { refresh: args.refresh === true, credentials })
      return 'refused' in r ? filesRefused(r) : okBody(r)
    }
    case 'files-changes': {
      if (!isFolder(project.path)) return coded(404, 'the project folder is not there any more', 'ROOT_NOT_FOUND')
      const r = await port.changes(project.path)
      if (r.git === null || credentials) return okBody(r)
      const files = r.git.files.filter((f) => !changedCredential(project.path, f))
      return okBody({ git: { ...r.git, files, total: r.git.total - (r.git.files.length - files.length) } })
    }
    case 'files-diff': {
      const fileId = str(args.file)
      if (!fileId) return bad('--file is required: a file id from files changes')
      if (!isFolder(project.path)) return coded(404, 'the project folder is not there any more', 'ROOT_NOT_FOUND')
      const r = await port.diff(project.path, fileId)
      if ('notChanged' in r) return coded(404, `no changed file ${fileId} in project ${project.id}; read files changes again`, 'FILE_NOT_CHANGED')
      if ('git' in r)
        return r.reason === 'not-a-repository'
          ? coded(409, `project ${project.id} is not in a git repository`, 'NOT_A_REPOSITORY')
          : coded(409, `git could not read the changes of project ${project.id}`, 'GIT_FAILED')
      if (!credentials && changedCredential(project.path, r.file))
        return coded(403, `${JSON.stringify(r.file.path)} is a credential file: an agent does not read its diff`, 'CREDENTIAL_FILE')
      return okBody(r)
    }
  }
}

/** The commands that hand work on to something that may run outside the caller's sandbox, read before the state
 *  (outsideSandboxTarget): a Job's work started or set going again, a Task placed, re-armed or let go on by a question's
 *  answer, a worker started on a Task or typed into another session, a reply a worker reads, a message or a question a
 *  run's coordinator reads. `sessions send` asks in its own case, once its session is found (final fix pass, parts 2 and
 *  3). */
const HANDS_WORK: ReadonlySet<string> = new Set([
  'run-start',
  'jobs-run',
  'run-spawn',
  'run-resume',
  'runs-resume',
  'runs-reconverge',
  'tasks-dispatch',
  'task-update',
  'tasks-revise',
  'tasks-review',
  'gate-resolve',
  'worker-start',
  'reply',
  'send',
  'ask'
])

/** The statuses `task-update` may set on work outside the sandbox from inside it: the two that only stop the Task. Any
 *  other sets it going again (ready, pending), lets the Tasks after it go on (completed) or skips a verdict. */
const STOPS_TASK: ReadonlySet<string> = new Set(['failed', 'blocked'])

/** A sandboxed session's refusal for handing work outside its sandbox (final fix pass, part 2, A, the person's strict
 *  decision): 403 (exit 5), nothing sent, typed, placed or started. `target` is `session <id>`, `job <id>`,
 *  `task <id>` or, for a Host command that starts a program of its own, `command <name>`; the app's and the CLI's words
 *  for it are core/sandbox/unavailable.ts's. `why` is a sentence after it for the person reading the CLI's line. */
export const outsideSandbox = (target: string, why?: string): Reply =>
  denied(`${SANDBOX_UNAVAILABLE}: outside-sandbox ${target}${why === undefined ? '' : `. ${why}`}`)

/** What a command a sandboxed session sends (HANDS_WORK) would hand to something outside its sandbox, named for the
 *  refusal, or null when everything it sets going runs in the sandbox (final fix pass, part 2, A). Read from a state of
 *  its own before handleCommand reads the one it commits, as startingProfileIds is:
 *  - a Job's coordinator and plan (`run-start`, `jobs-run`, `run-spawn`, `run-resume`, `runs-resume`,
 *    `runs-reconverge`): the Job must be one a sandboxed session made (Job.sandboxed, part 1 §3);
 *  - one Task's worker, reviewer or repair (`tasks-dispatch`, `worker-start` with or without `--terminal`, a
 *    `task-update` that does more than stop it, a question's answer but mark-failed): the Task must run in the sandbox
 *    (workSandboxed: its own mark or its Job's). A worker-start on one does start in the sandbox (part 1 §3), but its
 *    reviewer, validation and repair follow the Task's own mark, so a Task without one is refused (part 3);
 *  - another session (`worker-start --terminal` types the Task into it, `reply` is read by the asking worker): it must run
 *    in the sandbox;
 *  - a message or a question in a run (`send`, `ask`, which its coordinator reads with `check`): open to a worker of
 *    that run (a session that holds one of its Dispatches) and to the coordinator Astera started for it, else the run's
 *    Job must be sandboxed (part 3). Driving a run from outside (`check --run`) makes no session its coordinator here.
 *  An id that names nothing is null here, and the command answers it as before. */
function outsideSandboxTarget(
  deps: OrchServerDeps,
  caller: { sessionId: string },
  cmd: string,
  args: Record<string, unknown>
): string | null | Promise<string | null> {
  const s = deps.getState()
  const ofJob = (job: Job | undefined): string | null => (job !== undefined && job.sandboxed !== true ? `job ${job.id}` : null)
  const ofTask = (task: Task | undefined): string | null => (task !== undefined && !workSandboxed(s, task) ? `task ${task.id}` : null)
  const ofSession = (id: string | null | undefined): string | null | Promise<string | null> => {
    if (id === null || id === undefined) return null
    const inside = sessionInSandbox(deps, id)
    return typeof inside === 'boolean' ? (inside ? null : `session ${id}`) : inside.then((v) => (v ? null : `session ${id}`))
  }
  const runOf = (id: string | null) => (id === null ? undefined : s.runs.find((r) => r.id === id))
  /** A run the caller posts into: its worker's, its coordinator's, or a sandboxed Job's */
  const ofRun = (run: JobRun | undefined): string | null => {
    if (!run || run.coordinatorSessionId === caller.sessionId) return null
    const worksHere = s.dispatches.some((d) => d.sessionId === caller.sessionId && s.tasks.find((t) => t.id === d.taskId)?.runId === run.id)
    return worksHere ? null : ofJob(jobOf(s, run))
  }
  const jobNamed = (id: string | null) => (id === null ? undefined : s.jobs.find((j) => j.id === id))
  switch (cmd) {
    case 'run-start': {
      // A Run id, its Job's coordinator again; any other id, the Job
      const run = runOf(str(args.run))
      return ofJob(run ? jobOf(s, run) : jobNamed(str(args.run)))
    }
    case 'jobs-run':
      return ofJob(jobNamed(str(args.id)))
    case 'run-spawn':
    case 'run-resume':
      return ofJob(jobNamed(str(args.run)))
    case 'runs-resume':
    case 'runs-reconverge': {
      const run = runOf(str(args.id))
      return ofJob(run ? jobOf(s, run) : undefined)
    }
    case 'tasks-dispatch':
      return ofTask(s.tasks.find((t) => t.id === str(args.id)))
    // Back to ready, where it is placed again; or before a reviewer, whose verdict may open a repair
    case 'tasks-revise':
    case 'tasks-review':
      return ofTask(s.tasks.find((t) => t.id === str(args.task ?? args.taskId ?? args.id)))
    case 'task-update': {
      // `--convergence off` stops the Task's repairs, and the two stopping statuses stop the Task
      const status = str(args.status)
      if (args.convergence !== undefined || status === null || STOPS_TASK.has(status)) return null
      return ofTask(s.tasks.find((t) => t.id === str(args.id)))
    }
    case 'gate-resolve': {
      // Every answer but mark-failed lets the Task go on: a fresh round, a repair, back to ready where it is placed again
      if (str(args.resolution) === 'mark-failed') return null
      const gate = s.gates.find((g) => g.id === str(args.id))
      return ofTask(gate === undefined ? undefined : s.tasks.find((t) => t.id === gate.taskId))
    }
    case 'worker-start':
      // The Task first: its worker, typed into a session or started afresh, is its work
      return ofTask(s.tasks.find((t) => t.id === str(args.taskId ?? args.task))) ?? ofSession(str(args.terminal))
    case 'reply': {
      // The worker that asked reads the answer: the session its Dispatch is on now (a roll moves it)
      const q = s.messages.find((m) => m.id === str(args.id))
      if (!q || q.type !== 'question' || q.answered) return null
      return ofSession(s.dispatches.find((d) => d.id === q.dispatchId)?.sessionId)
    }
    // The run the case posts into: its Task's, or the latest run
    case 'send':
      return ofRun(runOf(s.tasks.find((t) => t.id === str(args.taskId))?.runId ?? latestRun(s)?.id ?? null))
    // The run of the question waited on again, or of the Task a new one is about
    case 'ask': {
      const resumed = str(args.resume)
      const runId = resumed !== null ? s.messages.find((m) => m.id === resumed)?.runId : s.tasks.find((t) => t.id === str(args.taskId))?.runId
      return ofRun(runOf(runId ?? null))
    }
    default:
      return null
  }
}

/** The commands that resume or run a Job, or set a Run of it going again (remote governance design §8.2; the
 *  controller's ruling C3): `runs-resume` and `runs-reconverge` too, since a revoke's pause pauses every Run of the Job
 *  and either would set one going while the Job waits for a person. Then the ones that set one Task of it going again
 *  (R7-1): `worker-start`, and `gate-resolve` with any answer but mark-failed (it reopens the Task, opens a repair or
 *  starts its checks again, as outsideSandboxTarget reads it). And `run-delete` (R7-5): the person reviews the Job
 *  first. */
const RESUMES_JOB: ReadonlySet<string> = new Set([
  'run-resume',
  'run-start',
  'run-spawn',
  'jobs-run',
  'runs-resume',
  'runs-reconverge',
  'worker-start',
  'gate-resolve',
  'run-delete'
])

/** The Job a RESUMES_JOB command acts on, found as outsideSandboxTarget finds it: a Task names its Run, a Run its Job.
 *  Undefined when the id names nothing, or for a gate-resolve that only fails its Task. */
function jobActedOn(s: OrchState, cmd: string, args: Record<string, unknown>): Job | undefined {
  const ofTask = (id: string | null): Job | undefined => {
    const task = id === null ? undefined : s.tasks.find((t) => t.id === id)
    const run = task?.runId === undefined ? undefined : s.runs.find((r) => r.id === task.runId)
    return run ? jobOf(s, run) : undefined
  }
  if (cmd === 'worker-start') return ofTask(str(args.taskId ?? args.task))
  if (cmd === 'gate-resolve') {
    if (str(args.resolution) === 'mark-failed') return undefined
    const gate = s.gates.find((g) => g.id === str(args.id) && g.status === 'open')
    return gate ? ofTask(gate.taskId) : undefined
  }
  const id = str(cmd === 'run-resume' || cmd === 'run-start' || cmd === 'run-spawn' ? args.run : args.id)
  if (id === null) return undefined
  const run = s.runs.find((r) => r.id === id)
  return run ? jobOf(s, run) : s.jobs.find((j) => j.id === id)
}

/** A Job as a reply shows it to the caller: a remote controller is not shown which controller made it, whose revoke paused
 *  it (ruling R7-3) or who handed it over, as sanitizeForController leaves them out of the pushed state. Every other caller
 *  gets the view as it is; the CLI hides them itself (JOB_HIDDEN). */
function jobForCaller<T extends object>(caller: RuleCaller, view: T): T {
  return caller.role === 'controller' ? (jobForController(view) as T) : view
}

/** jobForCaller on the Job a state change answers with (final review F3): run-create, run-start and run-resume reply
 *  with the Job they changed. */
function jobResForCaller<T extends object>(caller: RuleCaller, r: Res<T>): Res<T> {
  return r.ok ? { ...r, value: jobForCaller(caller, r.value) } : r
}

/** The refusal of a controller or an agent that resumes, runs or deletes a Job a revoke paused, or sets a Task of it
 *  going again (Job.pausedBy; remote governance design §8.2, the person's decision P2), or null. Every controller is
 *  refused, a person's too: the pairing that made the Job is gone, and the decision to start it again is for a person on
 *  this computer, the app or their own shell. Keyed on pausedBy alone, so a person's own pause answers as before. An id
 *  that names nothing is null here, and the command answers it as before. */
function revokedPauseRefusal(s: OrchState, caller: RuleCaller, cmd: string, args: Record<string, unknown>): Reply | null {
  if (!RESUMES_JOB.has(cmd) || (caller.role !== 'controller' && !agentCaller(caller))) return null
  const job = jobActedOn(s, cmd, args)
  if (job?.pausedBy === undefined) return null
  return {
    status: 403,
    body: {
      // No pairing's name (ruling RF-3): one controller is not told another's (R7-3); the app's view names it
      error: `job ${job.id} was paused because the pairing that made it was unpaired; only a person on this computer can resume it`,
      reason: 'controller-revoked'
    }
  }
}

/** The person's decision on the final review (2026-10-22): an agent (`agentCaller`) may start work as a profile that
 *  runs without permission checks only while the app-wide mode already skips them, so a profile is never an agent's way
 *  around the app's own setting. A person is not asked, and neither is a profile that checks or follows the app. A
 *  settings file that cannot be read refuses and names the file, as the Host's spawn does: it may have said manual.
 *  Null when the caller may. */
async function profileBypassRefusal(deps: OrchServerDeps, caller: RuleCaller, profile: AgentProfile): Promise<Reply | null> {
  if (profile.permission !== 'bypass' || !agentCaller(caller)) return null
  const yolo = await appWideYoloOrRefusal(deps)
  if (yolo === true) return null
  if (yolo !== false) return yolo
  return {
    status: 403,
    body: {
      error: withUnsaidNote(
        caller,
        `agent profile ${profile.name} runs without permission checks, and ${caller.role === 'controller' ? REMOTE_AGENT : 'an agent, an MCP client or a plugin'} may start work as it ` +
          `only while Astera's own setting "Run agents without permission checks" is on. Turn that on in Settings, or start it yourself ` +
          `from the app or your own shell`
      ),
      reason: 'agent-profile-bypass-refused'
    }
  }
}

/** Whether the app-wide mode skips permission checks, for the refusals of an agent's start without them; absent (a caller
 *  that is not the Host), false. A settings file that cannot be read is the reply that refuses and names the file: it may
 *  have said manual. */
async function appWideYoloOrRefusal(deps: OrchServerDeps): Promise<boolean | Reply> {
  try {
    return (await deps.appWideYolo?.()) === true
  } catch (e) {
    const refused = conflict(`Astera's permission setting could not be read: ${e instanceof Error ? e.message : String(e)}`)
    return e instanceof RepairNeeded ? { ...refused, body: { ...(refused.body as object), repair: e.file } } : refused
  }
}

/** The same decision for an agent session's own choice (release step 5, Task 7a): an agent (`agentCaller`) may start an
 *  Antigravity, OpenCode or other external agent's session that runs without permission checks only while the app-wide
 *  mode already skips them, so the start form's box is never an agent's way around the app's own setting. A person is not
 *  asked, and neither is a start that keeps the checks. Null when the caller may. */
async function agentSessionBypassRefusal(deps: OrchServerDeps, caller: RuleCaller): Promise<Reply | null> {
  if (!agentCaller(caller)) return null
  const yolo = await appWideYoloOrRefusal(deps)
  if (yolo === true) return null
  if (yolo !== false) return yolo
  return {
    status: 403,
    body: {
      error: withUnsaidNote(
        caller,
        `${caller.role === 'controller' ? REMOTE_AGENT : 'an agent or a plugin'} may start an agent session that runs without permission checks ` +
          `only while Astera's own setting "Run agents without permission checks" is on. Turn that on in Settings, start the session ` +
          `with its checks, or start it yourself from the app or your own shell`
      ),
      reason: 'agent-session-bypass-refused'
    }
  }
}

/** The agent profile a Job or Task is made from, by its id or its name (Agent Profiles design §6), or the reply that
 *  refuses it: one not found or archived is `agent-profile-unavailable`, and a damaged store refuses and names the file
 *  as the GitHub defaults do (a guess would make the work run as the wrong profile). `held` is for a profile the Job
 *  already holds: work that holds one keeps resolving it after it is archived (design §4). One an agent may not use is
 *  refused here too (`profileBypassRefusal`), the one place the three creates resolve a profile, unless `bypassOk`: the
 *  Job's own profile asked for by the coordinator carrying out that Job (`drivesRun`). */
async function profileFor(
  deps: OrchServerDeps,
  caller: RuleCaller,
  idOrName: string,
  opts: { held?: boolean; bypassOk?: boolean } = {}
): Promise<{ ok: true; profile: AgentProfile } | { ok: false; reply: Reply }> {
  const read = await profileStore(deps)
  if (!read.ok) return read
  const profile = findProfile(read.store, idOrName)
  if (!profile) return { ok: false, reply: profileRefused('agent-profile-unavailable', `unknown agent profile: ${idOrName}`) }
  if (profile.status === 'archived' && opts.held !== true)
    return { ok: false, reply: profileRefused('agent-profile-unavailable', `agent profile ${profile.name} is archived; restore it to start new work as it`) }
  const refused = opts.bypassOk === true ? null : await profileBypassRefusal(deps, caller, profile)
  if (refused) return { ok: false, reply: refused }
  return { ok: true, profile }
}

/** Whether the caller is the coordinator Astera started for this Run, while the Run is still running —
 *  `isRunCoordinator`'s test in handleCommand, asked of one Run. The Tasks it adds inherit the profile a person chose for
 *  the Job, so the person's decision on the final review (people choosing are unaffected) reaches them: it is not asked
 *  about that profile (`profileBypassRefusal`), only about one it names itself. **Not a session that drives the Run from
 *  outside** (`externalCoordinatorSessionId`): an agent becomes that with `check --run` on any Run Astera started no
 *  coordinator for, which would hand it the person's bypass profile while the app asks; a Run an agent made itself went
 *  through the gate at run-create. */
function drivesRun(s: OrchState, caller: { sessionId: string }, runId: string): boolean {
  const run = s.runs.find((r) => r.id === runId)
  return run !== undefined && run.coordinatorSessionId === caller.sessionId && outcomeOf(s, run.id) === 'running'
}

/** Release step 2: the caller holds the coordinator slot of a Run whose Job has an Antigravity or OpenCode coordinator,
 *  whatever the Run's outcome (a finished Run's coordinator is still that agent: it may not use another account to bring
 *  the Run back). Not `drivesRun`, which asks the Run is running. */
function holdsAgentCoordinatorSlot(s: OrchState, caller: { sessionId: string }, runId: string): boolean {
  if (!caller.sessionId) return false
  const run = s.runs.find((r) => r.id === runId)
  if (!run || run.coordinatorSessionId !== caller.sessionId) return false
  return appCoordinatorOf(s.jobs.find((j) => j.id === run.jobId))?.kind === 'agent'
}

/** The Job whose agent coordinator this caller is: it holds the slot of a Run (`holdsAgentCoordinatorSlot`, any outcome) of a Job that has an Antigravity
 *  or OpenCode coordinator. The rule is the caller's, whatever Run or Job a command names (final review I1). */
function agentCoordinatorJobOfCaller(s: OrchState, caller: { sessionId: string }): Job | undefined {
  if (!caller.sessionId) return undefined
  for (const run of s.runs) {
    if (run.coordinatorSessionId !== caller.sessionId) continue
    const job = s.jobs.find((j) => j.id === run.jobId)
    if (appCoordinatorOf(job)?.kind === 'agent') return job
  }
  return undefined
}

/** Whether a Job with Tasks for other computers would have them placed by an app that does not know of those. */
const heldByOlderApp = (deps: OrchServerDeps, job: Job | undefined): boolean => job?.computers !== undefined && deps.computers?.keptByApp() === true

/** The same rule asked of the caller alone: any account it names (a reviewer, a session, a coordinator) is its Job's
 *  worker account. Null for anyone who is not an agent coordinator. */
function agentCoordinatorCallerRefusal(s: OrchState, caller: { sessionId: string }, accountIds: readonly string[]): Reply | null {
  return workerAccountRefusal(agentCoordinatorJobOfCaller(s, caller), accountIds, [])
}

function workerAccountRefusal(job: Job | undefined, accountIds: readonly string[], ownAccountIds: readonly string[]): Reply | null {
  if (appCoordinatorOf(job)?.kind !== 'agent') return null
  const worker = job?.workerAccountId || undefined
  if (accountIds.every((id) => id === worker || ownAccountIds.includes(id))) return null
  return conflict(
    worker !== undefined
      ? `this Run's coordinator may start Claude or Codex work only on its worker account ${worker}; hand other work to a registered agent with tasks delegate`
      : `this Run's coordinator has no worker account: hand the Task to a registered agent with tasks delegate`
  )
}

/** The agent profile store, or the reply that refuses: a caller with no reader, or a store that cannot be read, which
 *  names the file. */
async function profileStore(deps: OrchServerDeps): Promise<{ ok: true; store: AgentProfileStore } | { ok: false; reply: Reply }> {
  if (!deps.readAgentProfiles) return { ok: false, reply: conflict('this caller cannot read the agent profiles; start Astera and try again') }
  try {
    return { ok: true, store: await deps.readAgentProfiles() }
  } catch (e) {
    const refused = conflict(`the agent profiles could not be read: ${e instanceof Error ? e.message : String(e)}`)
    return { ok: false, reply: e instanceof RepairNeeded ? { ...refused, body: { ...(refused.body as object), repair: e.file } } : refused }
  }
}

/** A scheduled fire of a Job that uses an archived agent profile waits (lifecycle design §5): the whole fire, not only
 *  the Tasks that name the profile, since a Run with part of its plan left out is not the Run the person scheduled.
 *  Answered 409 with the archived profiles' names and `reason: 'agent-profile-archived'`, which the fire logs once
 *  (dispatchLoop.ts). The store is read only when the Job or a plan Task names a profile, so a fire of a Job that names
 *  none never waits on the store; one that names a profile and cannot read it is refused as profileStore refuses. */
async function archivedFireRefusal(deps: OrchServerDeps, s: OrchState, jobId: string): Promise<Reply | null> {
  if (profileIdsOfJob(s, jobId).length === 0) return null
  const read = await profileStore(deps)
  if (!read.ok) return read.reply
  const names = archivedProfilesOfJob(s, jobId, read.store.profiles).map((p) => p.name)
  if (names.length === 0) return null
  return {
    status: 409,
    body: {
      error: `job ${jobId} waits: agent profile ${names.join(', ')} is archived; this run was not made`,
      jobId,
      archivedProfiles: names,
      reason: 'agent-profile-archived'
    }
  }
}

/** `jobs list` and `jobs get` say why a scheduled Job that is not paused waits (lifecycle design §5): the names of the
 *  archived profiles it uses, by Job id. A hint, as the app's row is: the fire is the gate, so a caller with no reader
 *  or a store that cannot be read gives none, and the store is read only when such a Job names a profile. */
async function archivedNamesOf(deps: OrchServerDeps, s: OrchState, jobs: readonly Job[]): Promise<Map<string, string[]>> {
  const named = new Map<string, string[]>()
  const asked = jobs.filter((j) => j.schedule !== undefined && j.paused !== true && profileIdsOfJob(s, j.id).length > 0)
  if (asked.length === 0 || !deps.readAgentProfiles) return named
  let profiles: AgentProfile[]
  try {
    profiles = (await deps.readAgentProfiles()).profiles
  } catch {
    return named
  }
  for (const job of asked) {
    const names = archivedProfilesOfJob(s, job.id, profiles).map((p) => p.name)
    if (names.length > 0) named.set(job.id, names)
  }
  return named
}

/** A Task an agent gives its own accounts in a Job that holds a profile still runs as that profile, so it is asked the
 *  same question (`profileBypassRefusal`) about it. Only that: a profile gone since falls back at the spawn as it does for
 *  a person (design §5), so it is null here, while a store that cannot be read refuses, since it may hold one. */
async function inheritedBypassRefusal(deps: OrchServerDeps, caller: RuleCaller, id: string): Promise<Reply | null> {
  return startRefusal(deps, caller, [id])
}

/** Who works a new Task, and as which agent profile: task-create's checks of its worker, shared with tasks-delegate
 *  (universal agents Task 10) so the two cannot drift. `externalAgent` and `account` are the raw values; `flags` names
 *  them in the refusals (`--external-agent` and `--account` for task-create, `--agent` for tasks-delegate).
 *
 *  `hostPlaced`: Astera places the Task itself (Task.hostPlaced), so a Job its coordinator drives may take an external
 *  agent's Task; without it that is refused, since a coordinator places its own Tasks with worker-start and an external
 *  agent's never starts there. Every other rule holds for both: a sandboxed caller does not hand work to an external
 *  agent, a sandboxed Job's work never goes to one, accounts are checked as `run-create --coordinator-account`'s are, and
 *  the Job's agent profile is inherited and asked about as before. */
async function newTaskTarget(
  deps: OrchServerDeps,
  caller: RuleCaller,
  s: OrchState,
  a: {
    runId: string
    externalAgent: string | null
    account: string | null
    agentProfile: string | null
    /** `--model-profile` as given (modelProfileArg has refused an empty one), or null. */
    modelProfile?: string | null
    callerBoxed: boolean
    hostPlaced: boolean
    flags: { externalAgent: string; account: string }
  }
): Promise<{ ok: true; accountIds?: string[]; externalAgentId?: string; agentProfileId?: string; modelProfileId?: string } | { ok: false; reply: Reply }> {
  const no = (reply: Reply) => ({ ok: false as const, reply })
  const { runId, agentProfile: profileArg, callerBoxed } = a
  const modelProfileArg = a.modelProfile ?? null
  let accountArg = a.account
  // Phase 5 A1: an external agent (an ACP agent registered in Settings, Agents) works the Task instead of accounts.
  // Its id is checked here by shape; whether it is still registered is the run's to find out when it starts.
  const externalAgentArg = a.externalAgent
  if (externalAgentArg !== null) {
    if (accountArg !== null || profileArg !== null) return no(bad(`${a.flags.externalAgent} works the Task instead of accounts: give one or the other`))
    if (!EXTERNAL_AGENT_ID.test(externalAgentArg)) return no(bad(`${a.flags.externalAgent} must be an external agent id (ext_ and 8 hex, from Settings, Agents)`))
    // The agent runs outside any sandbox with the person's rights (final review C2): a sandboxed session does not
    // hand work to it
    if (callerBoxed) return no(denied('a sandboxed session cannot hand a Task to an external agent: the agent runs outside any sandbox'))
  }
  // A model profile is for an OpenCode external agent (model profiles design 3.7): accounts run on their own models
  if (modelProfileArg !== null && externalAgentArg === null)
    return no(notOpencodeRefusal('--model-profile', `the Task's worker is accounts, which run on their own models; name an OpenCode agent with ${a.flags.externalAgent}`))
  // The agent profile the Task runs as (Agent Profiles design §6), by id or name, else its Job's. Given one and no
  // `--account`, the Task's accounts are the profile's live ones, copied now and fixed from then on; given both,
  // the accounts are the ones given and the profile is still recorded. The Job's own is read only when its accounts
  // are needed, and may be archived since (the Job holds it); a profile the caller names now must be usable. An
  // agent's Task given accounts still runs as the Job's profile, so that one is asked about its permission alone
  // (inheritedBypassRefusal). The coordinator Astera started for this Run is not asked about the Job's profile, with
  // or without accounts (drivesRun); one it names itself is asked like any agent's, and so is an outside driver.
  const ownerJob = s.jobs.find((j) => j.id === runId) ?? s.jobs.find((j) => j.id === s.runs.find((r) => r.id === runId)?.jobId)
  // Only Astera's own placing starts an external agent (final review I3): a Job its coordinator drives places its own
  // Tasks with worker-start, which an external agent's Task refuses, so such a Task would never start there. A Task
  // Astera places itself (hostPlaced) is the exception that rule leaves room for.
  if (externalAgentArg !== null && ownerJob && !a.hostPlaced) {
    const ownerRun = s.runs.find((r) => r.id === runId)
    const coordinated = ownerRun
      ? ownerRun.coordinatorSessionId !== undefined || (appCoordinatorOf(ownerJob) !== undefined && !placedByApp(ownerJob, ownerRun))
      : appCoordinatorOf(ownerJob) !== undefined && ownerJob.autoDispatch !== true
    if (coordinated)
      return no(conflict('a coordinator places this Job’s tasks, and only Astera itself starts an external agent: put the Task in a Job without a coordinator'))
  }
  // An Antigravity or OpenCode coordinator starts Claude/Codex work only on its worker account (release step 2): with no
  // account, agent or profile it is that account; a profile brings accounts of its own, so it is refused
  // The rule is the caller's, whatever Run or Job id it names (final review I1)
  if (externalAgentArg === null && profileArg !== null) {
    const refused = agentCoordinatorCallerRefusal(s, caller, [''])
    if (refused) return no(refused)
  }
  if (externalAgentArg === null && accountArg === null && profileArg === null) {
    const worker = agentCoordinatorJobOfCaller(s, caller)?.workerAccountId || undefined
    if (worker) accountArg = worker
    else {
      const refused = agentCoordinatorCallerRefusal(s, caller, [''])
      if (refused) return no(refused)
    }
  }
  // Nor does a sandboxed Job's work go to one (final review C2)
  if (externalAgentArg !== null && ownerJob?.sandboxed === true)
    return no(conflict('this Job runs its work in a sandbox, and an external agent cannot be sandboxed: give the Task an account'))
  let agentProfileId = profileArg === null && externalAgentArg === null ? ownerJob?.agentProfileId : undefined
  if (externalAgentArg === null && accountArg === null && profileArg === null && agentProfileId === undefined) return no(bad(`${a.flags.account} is required`))
  const inheritsForItsCoordinator = profileArg === null && drivesRun(s, caller, runId)
  let profile: AgentProfile | undefined
  if (externalAgentArg === null && (profileArg !== null || accountArg === null)) {
    const found = await profileFor(deps, caller, profileArg ?? agentProfileId!, { held: profileArg === null, bypassOk: inheritsForItsCoordinator })
    if (!found.ok) return found
    profile = found.profile
    agentProfileId = found.profile.id
  } else if (agentProfileId !== undefined && agentCaller(caller) && !inheritsForItsCoordinator) {
    const refused = await inheritedBypassRefusal(deps, caller, agentProfileId)
    if (refused) return no(refused)
  }
  const known = await deps.listAccounts()
  if (externalAgentArg !== null) {
    // The model profile it runs on (model profiles design 3.7), after the cheap refusals above: one named, by id or name,
    // checked as sessions create checks it (namedModelProfile, collabProfileRefusal); none, and the agent is OpenCode,
    // its Job's, unchecked, since the person picked it for the Job. Stored as the id, read again at each attempt.
    // An agent whose registration is not confirmed (the list unread, here or on the Host, or not listing it) is refused
    // rather than given a Task without the profile (fix rounds 1 and 2); the app's own copy of the command layer has no
    // agents and sends such a Task to the Host (needsHostModelProfiles)
    const registration = modelProfileArg !== null || ownerJob?.modelProfileId !== undefined ? await registrationOf(deps, externalAgentArg) : undefined
    let modelProfileId: string | undefined
    if (modelProfileArg !== null) {
      const found = await namedModelProfile(deps, caller, modelProfileArg, '--model-profile')
      if (!found.ok) return found
      const unconfirmed = unconfirmedRefusal(registration!, externalAgentArg)
      if (unconfirmed) return no(unconfirmed)
      if (registration !== 'opencode') return no(notOpencodeRefusal('--model-profile', onlyOpencode(externalAgentArg)))
      const notAllowed = collabProfileRefusal(caller, found.profile, true)
      if (notAllowed) return no(notAllowed)
      modelProfileId = found.profile.id
    } else if (registration !== undefined) {
      const unconfirmed = unconfirmedRefusal(registration, externalAgentArg)
      if (unconfirmed) return no(unconfirmed)
      if (registration === 'opencode') modelProfileId = ownerJob?.modelProfileId
    }
    return {
      ok: true,
      externalAgentId: externalAgentArg,
      ...(agentProfileId !== undefined ? { agentProfileId } : {}),
      ...(modelProfileId !== undefined ? { modelProfileId } : {})
    }
  }
  let accountIds: string[]
  if (accountArg !== null) {
    // 검증은 parseAccountList 가 한다 — `run-create --coordinator-account` 와 **같은 규칙**이고,
    // 두 번 적으면 한쪽만 고쳐지는 날이 온다(그 함수의 주석).
    const parsedAccounts = parseAccountList(accountArg, known, a.flags.account)
    if (!parsedAccounts.ok) return no(parsedAccounts.missing ? notFound(parsedAccounts.reason) : bad(parsedAccounts.reason))
    accountIds = parsedAccounts.ids
    const refusedAccounts = agentCoordinatorCallerRefusal(s, caller, accountIds)
    if (refusedAccounts) return no(refusedAccounts)
  } else {
    accountIds = liveAccounts(profile!, known)
    if (accountIds.length === 0)
      return no(profileRefused('agent-profile-no-account', `agent profile ${profile!.name} has no account left; add one to it, or name one with --account`))
  }
  return { ok: true, accountIds, ...(agentProfileId !== undefined ? { agentProfileId } : {}) }
}

/** While its lifecycle Task is open the Run is being carried through GitHub, and the PR head is what the Tasks made:
 *  nothing is added but the integration Task the dispatch loop makes for the lifecycle Task (GitHub lifecycle L20).
 *  task-create's refusal, shared with tasks-delegate; `parent` is the Task the new one is split out of. */
function carriedRefusal(latest: OrchState, caller: { sessionId: string }, runId: string, parent: string | null): Reply | null {
  const carrying = openLifecycleTaskOf(latest, runId)
  const loopsOwn = caller.sessionId === APP_CALLER || caller.sessionId === HOST_CALLER
  if (carrying && !(loopsOwn && parent === carrying.id))
    return conflict('This Run is carried through GitHub now (its lifecycle Task is open): no Task can be added until it ends')
  return null
}

/** Whether a session runs, by the Host's session registry, for whether a Run's driver would place what `tasks revise` and
 *  `tasks review` set going (revise.ts placementOf; fix round 1, Important 1). Read before the state the command plans
 *  on, so nothing awaits between that read and its commit. A process without the Host's session registry, or one whose
 *  registry did not answer, guesses nobody gone: a stop is never taken as confirmed on a guess either
 *  (dispatchLoop.ts sessionGone). */
export async function sessionAliveOf(deps: OrchServerDeps, cmd: string): Promise<(sessionId: string) => boolean> {
  const sessions = deps.listSessions
    ? await deps.listSessions().catch((e: unknown) => {
        deps.log?.(`${cmd}: the session list could not be read, so no driver is taken to be gone: ${e instanceof Error ? e.message : String(e)}`)
        return null
      })
    : null
  const running = sessions === null ? null : new Set(sessions.filter((x) => x.alive).map((x) => x.id))
  return (id) => running === null || running.has(id)
}

/** Why `--validate`'s ids cannot be the checks of a Task of Job `owner`, or null when each can (tasks add, and tasks delegate
 *  through its port). A plugin's check (plugin Phase 5 C7): its plugin must be here, offer checks and be enabled; it is no
 *  run configuration, so the configuration list neither knows it nor is needed for it. Every other id is one of the run
 *  configurations of the Job's project folder. */
export async function checksRefusal(deps: OrchServerDeps, owner: Pick<Job, 'cwd' | 'id'>, ids: string[]): Promise<Reply | null> {
  const pluginRefusal = await pluginCheckRefusal(deps, ids)
  if (pluginRefusal) return pluginRefusal
  const configIds = ids.filter((x) => pluginIdOfCheck(x) === null)
  if (configIds.length > 0 && !deps.listRunConfigs) return conflict('run configurations cannot be listed here')
  const known = new Set(configIds.length > 0 ? (await deps.listRunConfigs!(owner.cwd)).map((c) => c.id) : [])
  const unknown = configIds.filter((x) => !known.has(x))
  if (unknown.length > 0)
    return {
      status: 404,
      body: { error: `unknown run configuration: ${unknown.join(', ')} (not one of job ${owner.id}'s)`, jobId: owner.id }
    }
  return null
}

/** The agents' rows as `agents list` answers them (universal agents Task 6), or the refusal when this caller has no
 *  agents: only the Host injects them. Read by `agents eligible`, `tasks delegate` and `tasks review`. */
async function agentRows(deps: OrchServerDeps): Promise<AgentRow[] | Reply> {
  if (!deps.agents) return conflict('the agents are answered by the Astera Host')
  const listed = await deps.agents.command({ cmd: 'agents-list', args: {}, accounts: async () => (await deps.listAccounts()).map((a) => ({ id: a.id, provider: a.provider })) })
  return listed.status === 200 ? (listed.body as AgentRow[]) : listed
}

/** What a chat coordinator is refused with when the MCP access setting is not "Read and control" (at Job creation and at Run start). */
const CHAT_COORDINATOR_NEEDS_MCP =
  'a chat coordinator uses the Astera tools, which need MCP access "Read and control" in Astera Settings (CLI tab)'

/** Whether the MCP access setting is "Read and control". A setting that cannot be read is not control: the caller answers
 *  the same refusal, so a Run start drops its start mark instead of throwing past it. */
async function mcpIsControl(deps: Pick<OrchServerDeps, 'mcpAccess'>): Promise<boolean> {
  try {
    return (await deps.mcpAccess?.()) === 'control'
  } catch {
    return false
  }
}

/** A Job-making command's agent coordinator (release step 2): `coordinatorAgent`, a registered Antigravity or OpenCode
 *  agent that coordinates the Job instead of an account, and `workerAccount`, the one Claude or Codex account the work it
 *  hands to Claude or Codex starts on. Both absent is `{}`. Nothing is started here: the Host starts the agent once the Job
 *  runs. An account coordinates through `--coordinator-account`, so only a registered agent's entry is looked at. */
async function coordinatorAgentArgs(
  deps: OrchServerDeps,
  s: OrchState,
  caller: RuleCaller,
  args: Record<string, unknown>
): Promise<{ coordinatorAgentId?: string; workerAccountId?: string; coordinatorLimitResume?: AgentLimitChoice; coordinatorAgentKind?: 'chat' } | Reply> {
  // Given with no value is refused, not read as absent: a Job made without the coordinator asked for runs another way
  if (args.coordinatorAgent !== undefined && str(args.coordinatorAgent) === null)
    return bad("--coordinator-agent needs a value: a registered agent's ext_ id (from `agents list`)")
  if (args.workerAccount !== undefined && str(args.workerAccount) === null)
    return bad('--worker-account needs a value: an account id (from `accounts list`)')
  const agentId = str(args.coordinatorAgent)
  const workerAccountId = str(args.workerAccount)
  // Chat coordinator: how the agent runs. Absent or `terminal` is the terminal, stored as nothing; a value given beside no agent
  // is refused, not dropped
  if (args.coordinatorKind !== undefined && args.coordinatorKind !== 'chat' && args.coordinatorKind !== 'terminal')
    return bad('--coordinator-kind is chat or terminal')
  if (args.coordinatorKind !== undefined && agentId === null) return bad('--coordinator-kind goes with --coordinator-agent')
  const chat = args.coordinatorKind === 'chat'
  // Release step 9: the app's limit-resume choice for an Antigravity coordinator, held to the app as sessions-create's is
  let limitResume: AgentLimitChoice | undefined
  if (args.coordinatorLimitResume !== undefined) {
    if (caller.role !== 'app' || caller.sessionId !== '')
      return denied('coordinatorLimitResume is the app’s own argument: a coordinator started elsewhere does not ask to go on when its limit lifts')
    if (agentId === null) return bad('coordinatorLimitResume goes with a coordinator agent')
    if (chat) return bad('coordinatorLimitResume is for an Antigravity terminal coordinator')
    const choice = limitChoiceOf(args.coordinatorLimitResume)
    if ('error' in choice) return bad(choice.error.replace('limitResume', 'coordinatorLimitResume'))
    limitResume = choice.value
  }
  if (agentId === null) return workerAccountId === null ? {} : bad('--worker-account goes with --coordinator-agent')
  // An agent coordinator makes no second agent coordinator on another account (final review I1)
  if (workerAccountId !== null) {
    const refusedWorker = agentCoordinatorCallerRefusal(s, caller, [workerAccountId])
    if (refusedWorker) return refusedWorker
  }
  if (args.coordinatorAccount !== undefined || args.coordinatorProvider !== undefined)
    return bad('--coordinator-agent cannot be combined with --coordinator-account or --coordinator-provider')
  // A profile brings its own accounts, which the worker-account rule would refuse (plan ruling)
  if (args.agentProfileId !== undefined) return bad('an agent coordinator takes --worker-account, not --agent-profile')
  if (chat) {
    // A chat coordinator is chosen on the computer that runs it, and works through the Astera tools (chat coordinator)
    if (caller.role === 'controller') return denied('a chat coordinator is chosen on the computer that runs it, not from a paired computer')
    if (!deps.acpSessions || deps.canStartChatCoordinator !== true) return conflict('a chat coordinator is started by the Astera Host')
    if (!(await mcpIsControl(deps))) return conflict(CHAT_COORDINATOR_NEEDS_MCP)
  } else if (!deps.agentTerminals || deps.canStartAgentCoordinator === false)
    return conflict('an agent coordinator is started by the Astera Host')
  // eligibleAgents keeps a sandboxed caller out of the worker role only, and the agent runs outside any sandbox (Ruling P1)
  const callerSandboxed = await sandboxedCaller(deps, caller)
  if (callerSandboxed) return conflict('a sandboxed session cannot start an agent coordinator')
  const rows = await agentRows(deps)
  if (!Array.isArray(rows)) return rows
  const entry = eligibleAgents(s, { role: 'coordinator', rows, callerSandboxed }).find((e) => e.ref === agentId && e.instance.kind === 'external' && e.kind === (chat ? 'chat' : 'terminal'))
  // A hidden registration is refused as an unknown one is: its start would be (host/agentTerminals.ts), so no Job is made
  // with an agent that could never start
  if (entry === undefined || (await deps.agents?.registrationHidden?.(agentId)) === true)
    return bad(`${agentId} is not a registered agent that can coordinate`)
  if (!entry.eligible) return conflict(`${agentId} cannot coordinate${chat ? ' from a chat' : ''}: ${entry.reason ?? 'not eligible'}`)
  if (workerAccountId !== null) {
    const account = (await deps.listAccounts()).find((a) => a.id === workerAccountId)
    if (account === undefined || (account.provider !== 'claude' && account.provider !== 'codex'))
      return bad(`${workerAccountId} is not a Claude or Codex account`)
  }
  return {
    coordinatorAgentId: agentId,
    ...(workerAccountId !== null ? { workerAccountId } : {}),
    ...(limitResume !== undefined ? { coordinatorLimitResume: limitResume } : {}),
    ...(chat ? { coordinatorAgentKind: 'chat' as const } : {})
  }
}

/** The person's decision on the third and fourth follow-ups: work an agent sets going is asked about every profile it
 *  runs as, wherever it starts, not only where a Job or Task is made. Each of `profileIds` that resolves is asked as
 *  task-create asks an inherited one (`profileBypassRefusal`): a profile gone since, or one that checks or follows the
 *  app, starts as before, and a store that cannot be read refuses. A person, and work that holds no profile, are not
 *  asked and nothing is read. */
async function startRefusal(deps: OrchServerDeps, caller: RuleCaller, profileIds: ReadonlyArray<string | undefined>): Promise<Reply | null> {
  if (!agentCaller(caller)) return null
  const ids = [...new Set(profileIds.filter((id): id is string => id !== undefined))]
  if (ids.length === 0) return null
  const read = await profileStore(deps)
  if (!read.ok) return read.reply
  for (const id of ids) {
    const held = findProfile(read.store, id)
    const refused = held ? await profileBypassRefusal(deps, caller, held) : null
    if (refused) return refused
  }
  return null
}

/** The profiles the work a start of a Job sets going runs as (startRefusal): the Job's own, which the coordinator Astera
 *  then starts plans with (`drivesRun`); with `plan`, those of the Tasks a new Run copies (tasksOfNextRun); with
 *  `runId`, those of that Run's Tasks not finished yet, or with `everyTask` every ordinary one (runs reconverge, whose
 *  repair borrows a finished Task's). Each Task's is the one its worker or repair runs as (workerProfileOf): an unfinished
 *  GitHub step holds none of its own and borrows a finished Task's (ninth follow-up). */
function startProfiles(s: OrchState, job: Job | undefined, o: { plan?: boolean; runId?: string; everyTask?: boolean }): Array<string | undefined> {
  if (!job) return []
  const ofRun =
    o.runId === undefined ? [] : s.tasks.filter((t) => t.runId === o.runId && (o.everyTask === true ? !isLifecycleTask(t) : !taskFinished(t)))
  return [job.agentProfileId, ...[...(o.plan === true ? tasksOfNextRun(s, job) : []), ...ofRun].map((t) => workerProfileOf(s, t))]
}

/** The commands that set work going, and what each asks of an agent (startRefusal), read from a state of their own:
 *  handleCommand asks before it reads the state it commits (the fifth follow-up; the plugin checks' reason), so a write
 *  that lands during the store read is never committed over. Empty when the command starts nothing that holds a profile,
 *  or when the coordinator Astera started for the Task's Run starts or re-arms it (`drivesRun`). `jobs-run` asks through
 *  the run-start or run-spawn it calls. */
function startingProfileIds(s: OrchState, caller: { sessionId: string }, cmd: string, args: Record<string, unknown>): string[] {
  const defined = (ids: Array<string | undefined>): string[] => ids.filter((id): id is string => id !== undefined)
  /** The profile one Task's worker or repair runs as, for starting or re-arming it: its own, or for a lifecycle Task,
   *  which holds none, the one its repairs borrow (workerProfileOf; eighth follow-up) */
  const ofTask = (id: string | null): string[] => {
    const task = id === null ? undefined : s.tasks.find((t) => t.id === id)
    if (!task || (task.runId !== undefined && drivesRun(s, caller, task.runId))) return []
    return defined([workerProfileOf(s, task)])
  }
  switch (cmd) {
    case 'run-start': {
      const id = str(args.run)
      const run = id === null ? undefined : s.runs.find((r) => r.id === id)
      // A Run id: its coordinator again, with the Tasks it has not finished
      if (run) return defined(startProfiles(s, jobOf(s, run), { runId: run.id }))
      const job = id === null ? undefined : s.jobs.find((j) => j.id === id)
      if (!job) return []
      // A Job id: a first Run, or a schedule's fires, copy the plan; a Job that ran already hands its latest Run to a
      // coordinator, with the Tasks that Run has not finished
      const latest = job.schedule === undefined ? s.runs.filter((r) => r.jobId === job.id).at(-1) : undefined
      return defined(startProfiles(s, job, { plan: job.schedule !== undefined || latest === undefined, ...(latest ? { runId: latest.id } : {}) }))
    }
    // A later Run, or a schedule's fires again: each copies the plan
    case 'run-spawn':
    case 'run-resume': {
      const id = str(args.run)
      return id === null ? [] : defined(startProfiles(s, s.jobs.find((j) => j.id === id), { plan: true }))
    }
    // Its work and its coordinator again, with the Tasks it has not finished
    case 'runs-resume':
    case 'runs-reconverge': {
      const id = str(args.id)
      const run = id === null ? undefined : s.runs.find((r) => r.id === id)
      return run ? defined(startProfiles(s, jobOf(s, run), { runId: run.id, everyTask: cmd === 'runs-reconverge' })) : []
    }
    case 'worker-start':
      return ofTask(str(args.taskId ?? args.task))
    case 'tasks-dispatch':
      return ofTask(str(args.id))
    // Back to ready or pending, its failures cleared: the loop then places it (slotsToFill), or starts a lifecycle Task's
    // fresh round (lifecycleToStart)
    case 'task-update':
      return args.status === 'ready' || args.status === 'pending' ? ofTask(str(args.id)) : []
    // A revision goes back to ready, its failures cleared, as task-update's re-arm does; a review's blocking finding opens
    // a repair, which runs as the Task's worker does
    case 'tasks-revise':
    case 'tasks-review':
      return ofTask(str(args.task ?? args.taskId ?? args.id))
    // An answer that opens a new attempt restarts the Task (the person's decisions, sixth to eighth follow-ups), asked
    // about the profile its worker or repair runs as (workerProfileOf): on the exhausted Gate any answer but mark-failed
    // (retry-once opens a repair Dispatch, repairOnce; any other text unblocks the Task to ready, where the loop places it
    // again), and a GitHub question's answer that starts the step afresh with its failures reset (answerGitHubGate:
    // continue, retry, or one going back to a wait that is gone, never mark-failed), which is task-update's re-arm. Any
    // other answer only lets the Task continue and is not asked; `questions-answer` comes here with its answer.
    case 'gate-resolve': {
      const gate = s.gates.find((g) => g.id === str(args.id))
      const task = gate?.status === 'open' ? s.tasks.find((t) => t.id === gate.taskId) : undefined
      if (!gate || !task || (task.runId !== undefined && drivesRun(s, caller, task.runId))) return []
      const answer = str(args.resolution)
      const restarts =
        (gate.kind === 'convergence-exhausted' && answer !== null && answer !== 'mark-failed') ||
        (isGitHubGateKind(gate.kind) &&
          task.status === 'blocked' &&
          answer !== null &&
          answer !== 'mark-failed' &&
          (gate.options ?? []).includes(answer) &&
          (answer === 'continue' || answer === 'retry' || task.ciWait === undefined))
      return restarts ? defined([workerProfileOf(s, task)]) : []
    }
    default:
      return []
  }
}

/** `--agent-profile <id|name>` of the public commands (`jobs create`, `tasks add`) as the `agentProfileId` run-create and
 *  task-create read, which resolve it (Agent Profiles design §6). A bare flag is refused rather than read as none. */
function publicProfileArgs(args: Record<string, unknown>): { args: Record<string, unknown> } | { error: string } {
  const { agentProfile, ...rest } = args
  if (agentProfile === undefined) return { args: rest }
  const named = str(agentProfile)
  if (named === null) return { error: PROFILE_NEEDS_VALUE }
  return { args: { ...rest, agentProfileId: named } }
}

const PROFILE_NEEDS_VALUE = '--agent-profile needs a value: a profile id or name (from `agent-profiles list`)'

/** The mark `jobs run` gives the `run-start` it calls: its plugin checks were looked at already (plugin Phase 5 C7). A
 *  symbol, so no JSON a caller sends can carry it. */
const PLUGIN_CHECKS_PASSED: unique symbol = Symbol('plugin-checks-passed')

/** Whether `run-start` of a Run id would start a coordinator for it: the one case it does anything. A finished Run, a
 *  paused one, one with a coordinator, or one whose Job names no coordinator Astera starts (an account or an agent,
 *  `appCoordinatorOf`) is answered as it is. */
function coordinatorWanted(deps: OrchServerDeps, s: OrchState, run: JobRun, job: Job): boolean {
  return (
    !run.coordinatorSessionId &&
    run.paused !== true &&
    appCoordinatorOf(job) !== undefined &&
    !!deps.startCoordinator &&
    outcomeOf(s, run.id) === 'running'
  )
}

/** The check ids of the Tasks `jobs run` or `run-start` is about to start (plugin Phase 5 C7), read from a state of
 *  their own: a Job's next Run's Tasks, or a Run's unfinished Tasks when a coordinator would be started for it. */
function startingCheckIds(deps: OrchServerDeps, cmd: string, args: Record<string, unknown>): string[] {
  const s = deps.getState()
  const id = cmd === 'jobs-run' ? str(args.id) : str(args.run)
  if (id === null) return []
  const run = cmd === 'run-start' ? s.runs.find((r) => r.id === id) : undefined
  if (run) {
    const job = jobOf(s, run)
    return job && coordinatorWanted(deps, s, run, job) ? checkIdsOf(s.tasks.filter((t) => t.runId === run.id && t.status !== 'completed')) : []
  }
  const job = s.jobs.find((j) => j.id === id)
  return job ? checkIdsOf(tasksOfNextRun(s, job)) : []
}

/** The source `args` carry under JOB_SOURCE, when they carry one whole. */
const jobSourceOf = (args: Record<string, unknown>): JobSourceRef | undefined => {
  const v = (args as Record<PropertyKey, unknown>)[JOB_SOURCE]
  if (typeof v !== 'object' || v === null) return undefined
  const r = v as Record<string, unknown>
  if (typeof r.id !== 'string' || typeof r.itemId !== 'string' || typeof r.label !== 'string') return undefined
  return {
    id: r.id,
    itemId: r.itemId,
    label: r.label,
    ...(typeof r.title === 'string' ? { title: r.title } : {}),
    ...(typeof r.url === 'string' ? { url: r.url } : {}),
    ...(typeof r.capturedBodyHash === 'string' ? { capturedBodyHash: r.capturedBodyHash } : {}),
    ...(typeof r.capturedUpdatedAt === 'string' ? { capturedUpdatedAt: r.capturedUpdatedAt } : {})
  }
}

/** `--github-checks a,b` from the CLI, or a list from MCP: the names trimmed, once each; [] when absent; null when
 *  malformed (an empty name, a bare flag, a value that is not text). */
const checkNamesOf = (v: unknown): string[] | null => {
  if (v === undefined) return []
  const raw: unknown[] | null = typeof v === 'string' ? v.split(',') : Array.isArray(v) ? v : null
  if (raw === null || raw.some((x) => typeof x !== 'string')) return null
  const names = (raw as string[]).map((x) => x.trim())
  return names.some((x) => x === '') ? null : [...new Set(names)]
}

/** The paths the Host's own git says the attempt `tasks result` reports changed over its recorded base..head, for that
 *  answer's `observed.changedPaths`: the same read `runs-changed-files --dispatch` makes, never what the worker said it changed.
 *  Undefined when there is no attempt to read; otherwise either the paths or why there are none. */
async function changedPathsOf(deps: OrchServerDeps, s: OrchState, task: Task, revision: number | undefined): Promise<ChangedPathsReading | undefined> {
  const last = reportedAttemptOf(s, task.id, revision)
  if (last === undefined || task.runId === undefined) return undefined
  // Its range is only read once it has ended: until then it is not that none was recorded
  if (last.endedAt === undefined) return { unavailable: 'changed paths are unknown: the attempt has not ended yet' }
  const range = rangeOf(last)
  if (range?.base === undefined || range.head === undefined) return { unavailable: 'changed paths are unknown: the attempt recorded no commit range' }
  const one = attemptRanges(s, task.runId, last.id)
  if (one === null || one.parts.length === 0) return { unavailable: 'changed paths are unknown: the attempt recorded no commit range' }
  if (!deps.changes) return { unavailable: 'changed paths could not be read: this caller cannot read git where the run lives' }
  try {
    const got = await collectChanges(one.parts, deps.changes.read)
    if (!got.read) return { unavailable: `changed paths could not be read: git could not read ${range.base}..${range.head}` }
    const paths = got.files.map((f) => f.file.path)
    return got.total > paths.length ? { paths, total: got.total } : { paths }
  } catch (e) {
    return { unavailable: `changed paths could not be read: ${e instanceof Error ? e.message : String(e)}` }
  }
}

/** Where the work Task `task`'s checks ran on is now, for `tasks result`'s `observed`; undefined when it cannot be said, or
 *  another revision than the one that was checked is asked for. */
async function sinceChecksOf(deps: OrchServerDeps, s: OrchState, task: Task, revision: number | undefined): Promise<{ head: string; changed: boolean } | undefined> {
  const since = revision === undefined || revision === revisionOf(task) ? sinceChecks(s, task) : null
  if (since === null) return undefined
  const now = 'head' in since.at ? since.at : await deps.changes?.state?.(since.at.folder).catch(() => null)
  return now ? { head: now.head, changed: changedSince(since.checked, now) } : undefined
}

/** The range a changed-files list or a diff is read over: a Run's, a Task's (`taskId`), or one attempt's own
 *  (`dispatchId`, Phase 3 Part 4), which must be the named Task's when both are given. An answer to send when the scope is
 *  unknown or contradicts itself. */
function changesScope(
  s: OrchState,
  runId: string,
  args: Record<string, unknown>
): { found: { parts: ChangesPart[]; reported: string[] }; taskId?: string; dispatchId?: string } | Reply {
  const taskArg = str(args.taskId) ?? str(args.task) ?? undefined
  const dispatchId = str(args.dispatchId) ?? str(args.dispatch) ?? undefined
  if (dispatchId !== undefined) {
    const one = attemptRanges(s, runId, dispatchId)
    if (!one) return notFound(`unknown attempt ${dispatchId} in run ${runId}`)
    if (taskArg !== undefined && taskArg !== one.dispatch.taskId) return bad(`attempt ${dispatchId} is not task ${taskArg}'s`)
    return { found: one, taskId: one.dispatch.taskId, dispatchId }
  }
  const found = rangesFor(s, runId, taskArg)
  if (!found) return notFound(taskArg ? `unknown task ${taskArg} in run ${runId}` : `unknown run: ${runId}`)
  return { found, ...(taskArg !== undefined ? { taskId: taskArg } : {}) }
}

export async function handleCommand(
  deps: OrchServerDeps,
  /** `role` is the Host connection's (OrchCaller.role); absent where no Host connection exists. Only
   *  `'mcp'` changes an answer: an MCP client calls with an empty session id, as a shell does. `principal` is a remote
   *  controller's (OrchCaller.principal): its kind decides whether the agent rules apply (agentCaller). `agentShell` is
   *  RuleCaller's. */
  caller: { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin'; principal?: ControllerPrincipal; byToken?: true; agentShell?: true },
  cmd: string,
  args: Record<string, unknown>
): Promise<Reply> {
  // A worker asking for a Job from a GitHub issue (jobs-create-from-issue's Job) or a lifecycle Job from any source is
  // refused before the source is read (GitHub lifecycle G3c2, §7.1; final review M4)
  if (
    cmd === 'jobs-create-from-source' &&
    (args.source === 'github' || args.githubLifecycle === true) &&
    caller.sessionId !== '' &&
    deps.getState().dispatches.some((d) => d.sessionId === caller.sessionId)
  )
    return denied(githubWriteRefusal(cmd))
  // The job-source commands (plugin Phase 4), in a module of their own; jobs-create-from-source comes back here
  if (SOURCE_COMMANDS.has(cmd)) return sourcesCommand(deps, caller, cmd, args, handleCommand)
  // The plugin agent tool commands (plugin agent tools design §2), in a module of their own
  if (PLUGIN_TOOL_COMMANDS.has(cmd)) return pluginToolsCommand(deps, caller, cmd, args, { sandboxed: sandboxedCaller, projectOfSession })
  if (cmd === 'browser-js') {
    // The browser has its own toggle and needs none of the orchestration state below.
    // **이 await 는 상태를 읽기 전이다.** 이 분기는 handleCommand 의 첫 문장이고, 위에는 읽은
    // 상태도 쓴 상태도 없다 — 여기서 멈춰도 뒤집힐 것이 없다(repairTargetFor 가 겪은 그 자리와
    // 대조적으로).
    if (!(await deps.browserEnabled?.()) || !deps.browserRun) return conflict('agent browser is off')
    const script = args.script
    if (typeof script !== 'string' || script.trim() === '') return bad('script is required')
    // A sandboxed session's page lives in a partition of its own, empty of the person's logins
    const outcome = await deps.browserRun(caller.sessionId, script, await sandboxedCaller(deps, caller))
    return outcome.ok ? okBody(outcome.result) : { status: outcome.status, body: { error: outcome.error } }
  }
  // 스케줄러와 Slack, 앱의 브라우저 보내기(release step 7, `person`)가 에이전트 세션(`agt_`·`acp_`)에 글을 넣는 하나뿐인 길 —
  // 내부 명령이다(앱과 Host 의 Slack 이 부르고, CLI 사용법에는 없다: 스키마 밖이라 아래 switch 가 아니라 여기서 답한다).
  // 에이전트가 일하는 중이거나 확인 창이 떠 있거나 상태를 모르면 치지 않는다: 확인 창의 Enter 는 승인이다. 막힌 이유는
  // `AGENT_BUSY` 의 details.reason 이다.
  if (cmd === 'agent-send') {
    const id = str(args.id)
    if (id === null) return bad('--id is required: an agent session id')
    if (typeof args.text === 'string' && args.text.trim() === '') return coded(400, 'there is no text to type', 'EMPTY_TEXT')
    const text = str(args.text)
    if (text === null) return bad('--text is required: what to type')
    if (args.by !== 'schedule' && args.by !== 'slack' && args.by !== 'person') return bad("--by must be 'schedule', 'slack' or 'person'")
    if (!deps.agentInput) return conflict('agent sessions are answered by the Astera Host, and this caller is not one')
    let r
    try {
      r = await deps.agentInput.deliver(id, text, args.by)
    } catch (e) {
      return conflict(`could not send to ${id}: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (r.ok) return okBody({ ok: true })
    if (r.code === 'BUSY')
      return coded(409, `session ${id} is not free (${r.reason})`, 'AGENT_BUSY', { reason: r.reason, ...(r.typed ? { typed: true } : {}) })
    if (r.code === 'NOT_FOUND') return coded(404, `unknown session: ${id}`, 'NOT_FOUND')
    if (r.code === 'ENDED') return coded(409, `session ${id} has ended`, 'SESSION_ENDED', r.typed ? { typed: true } : undefined)
    return coded(400, 'there is no text to type', 'EMPTY_TEXT')
  }
  // 앱이 에이전트 세션(`agt_`·`acp_`)에 사람이 붙인 이름을 주는 길 (release step 7) — agent-send 처럼 내부 명령이다(CLI 사용법에
  // 없고, 스키마 밖이라 아래 switch 가 아니라 여기서 답한다). 앱만 보낸다: Host 의 문(orch.ts)이 먼저 막고, 여기서도 막는다.
  // 이름은 agentSessionTitle 로 다듬어 기록에 남고, 빈 이름이나 null 은 지운다. 답은 다듬은 이름이다.
  if (cmd === 'agent-rename') {
    if (caller.role !== 'app') return denied('agent-rename is the app’s to send')
    const id = str(args.id)
    if (id === null) return bad('--id is required: an agent session id')
    if (args.title !== null && typeof args.title !== 'string') return bad('--title is required: the name, or null to clear it')
    const terminal = isAgentTerminalId(id)
    if (!terminal && !isAcpSessionId(id)) return coded(404, `unknown session: ${id}`, 'NOT_FOUND')
    const sessions = terminal ? deps.agentTerminals : deps.acpSessions
    if (!sessions) return conflict('agent sessions are named by the Astera Host, and this caller is not one')
    const title = agentSessionTitle(args.title)
    let held: boolean
    try {
      held = await sessions.rename(id, title)
    } catch (e) {
      return conflict(`could not rename ${id}: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (!held) return coded(404, `unknown session: ${id}`, 'NOT_FOUND')
    return okBody({ ok: true, title })
  }
  if (cmd === 'handoff') {
    // Its own toggle and none of the orchestration state below — the same footing as browser-js
    // and the session-task-* commands: a plain tab session that has never seen a Job must be able
    // to leave a memo, because that is the session Smart Resume is for.
    // browser-js 와 같다 — 이 await 앞에 읽은 상태도 쓴 상태도 없다.
    if (!(await deps.handoffEnabled?.()) || !deps.handoffs) return conflict('smart resume is off')
    const memo = args.memo
    if (typeof memo !== 'string' || memo.trim() === '')
      return bad('--memo is required: the JSON document, or - to read it from stdin')
    const parsed = parseHandoffBody(memo)
    if (!parsed.ok) return bad(parsed.error)
    const r = await deps.handoffs.save(caller.sessionId, parsed.value)
    return r.ok ? okBody({ savedAt: r.savedAt }) : { status: r.status, body: { error: r.error } }
  }
  if (SESSION_TASK_CMDS.has(cmd)) {
    // **이 await 도 상태 앞이다.** 바로 아래 `deps.getState()` 가 이 명령이 상태를 처음 읽는
    // 자리이고, 그 위에 커밋은 없다 — 여기서 멈춰도 읽고-쓰는 창이 열리지 않는다.
    if (!(await deps.trackingEnabled?.())) return conflict('work unit tracking is off')
  }
  // **A Job a revoke paused waits for a person here** (remote governance design §8.2), before every other check of a
  // start, so a controller is told why rather than about a plugin or a profile.
  const revoked = revokedPauseRefusal(deps.getState(), caller, cmd, args)
  if (revoked) return revoked
  // **The plugin checks of a Run about to start, before the state too** (plugin Phase 5 C7; 5a final review I2). The
  // plugin list is a disk read in the Host: a refusal read after `s` below would commit a state from before it, over
  // whatever landed meanwhile. The ids come from a read of their own; `jobs run` checks once for the `run-start` it
  // calls (PLUGIN_CHECKS_PASSED).
  if ((cmd === 'jobs-run' || cmd === 'run-start') && (args as Record<PropertyKey, unknown>)[PLUGIN_CHECKS_PASSED] !== true) {
    const refusal = await pluginCheckRefusal(deps, startingCheckIds(deps, cmd, args))
    if (refusal) return refusal
  }
  // **The agent profiles of the work an agent sets going, before the state too** (the person's decision; fifth
  // follow-up): the store is a disk read in the Host, and a command that took `s` before it committed that over whatever
  // landed meanwhile. Awaited only when an agent starts work that holds a profile, so a person, the loops and every
  // start without one read the state in the same turn as before.
  if (agentCaller(caller)) {
    const profileIds = startingProfileIds(deps.getState(), caller, cmd, args)
    if (profileIds.length > 0) {
      const refused = await startRefusal(deps, caller, profileIds)
      if (refused) return refused
    }
  }
  // **Whether the caller runs in the sandbox, before the state too** (final fix pass, C3): what it starts then starts in
  // the sandbox, and the Host answers it by a read of its registries. Asked only by the commands that start or add work.
  const boxed = STARTS_WORK.has(cmd) || HANDS_WORK.has(cmd) || cmd === 'sessions-send' ? sandboxedCaller(deps, caller) : false
  const callerBoxed = typeof boxed === 'boolean' ? boxed : await boxed
  // **What a sandboxed caller would hand outside its sandbox, before the state too** (final fix pass, part 2, A): a Job's
  // work, a Task's, another session that is not sandboxed. Refused before anything moves; answered in the same turn as
  // the Host's registries answer, so a command that commits before its first await still does.
  if (callerBoxed && HANDS_WORK.has(cmd)) {
    const outside = outsideSandboxTarget(deps, caller, cmd, args)
    const named = outside instanceof Promise ? await outside : outside
    if (named !== null) return outsideSandbox(named)
  }
  // **What this Runtime holds a Job's work agent back for, before the state too** (remote short resources design
  // §5.2): the figures are a disk and a memory read in the Host. Only they are read here. The decision is made further
  // down, in the turn that reads the state and opens the Dispatch, so a start that waited on the read decides over the
  // state as it then is. Awaited only by the three commands that start a work agent, and only where a Host gave the
  // read, so every other command reads the state in the same turn as before.
  // A read that fails holds nothing back (§5.2), and must not fail the start it was read for.
  let gateFigures: GateFigures | null = null
  if (HELD_AT_GATE.has(cmd) && deps.gateFigures) {
    try {
      gateFigures = await deps.gateFigures()
    } catch (err) {
      deps.log?.(`could not read what this Runtime holds work back for: ${String(err)}`)
    }
  }
  const now = deps.now?.() ?? new Date().toISOString()
  const s = deps.getState()

  // Role authorization (the third layer) — three things are kept distinct.
  // myDispatch: the dispatch that is open right now. Used only as the default when dispatchId was
  // omitted — that is the one case where the server has no way to guess which dispatch was meant.
  // myDispatchIds: every dispatch this session owns, regardless of state. Used for the ownership
  // question "is this my dispatch?". Whether it is still open or already terminal is a validity
  // question for the pure layer (applyWorkerDone, createQuestion) to decide — if the server narrowed
  // this to "only open ones are mine", then re-sending worker_done for one's own dispatch (a network
  // retry, say) would be blocked with a 403 before ever reaching applyWorkerDone, breaking the
  // guaranteed idempotent alreadyReported response (200). That was a regression from an earlier round.
  // isWorker: has this session ever held a dispatch — a permanent verdict. Deciding it by "is there
  // an open dispatch" would flip isWorker to false the moment applyWorkerDone sets outcome and
  // endedAt together (the session process itself stays alive), letting a worker that just finished
  // its own task go on to call run-create, task-create, worker-start, gate-create and reset from the
  // same session — the block on nested orchestration would collapse on every completion.
  const myDispatch = s.dispatches.find((d) => d.sessionId === caller.sessionId && !d.endedAt)
  const myDispatchIds = new Set(
    s.dispatches.filter((d) => d.sessionId === caller.sessionId).map((d) => d.id)
  )
  const isWorker = myDispatchIds.size > 0
  // Worker sessions do not write to GitHub through Astera (GitHub lifecycle §7.1, G3c2): a pull request, a CI rerun, a
  // Job from an issue and a Job's lifecycle are the coordinator's or the person's. The agent still has its own git and
  // gh: this keeps a well-meaning agent off Astera's write commands, and is no sandbox (design S8). Before
  // COORDINATOR_ONLY, so a lifecycle Job from a worker names the command it sent, not run-create.
  if (isWorker && (GITHUB_WRITES.has(cmd) || (cmd === 'jobs-create' && args.githubLifecycle === true))) return denied(githubWriteRefusal(cmd))
  if (isWorker && COORDINATOR_ONLY.has(cmd)) return denied(`worker sessions cannot call ${cmd}`)
  // An MCP client's coordinator commands (start_run and the rest): only the chat that coordinates the Run, proven by its token
  const mcpRefused = mcpCoordinatorRefusal(s, caller, cmd, args)
  if (mcpRefused) return mcpRefused
  // **The driving loop's own calls are not an agent's** (final review M3). `run-coordinator-stop --gone`
  // empties a slot with nothing stopped, and a coordinator sending it with its own id would orphan
  // itself; `run-start-marks-clear` is the loop's sweep. Refused from inside any agent session, as
  // `chats answer` is: taken from the app (APP_CALLER), the Host (HOST_CALLER) and a shell (no session).
  if (
    (cmd === 'run-start-marks-clear' || (cmd === 'run-coordinator-stop' && args.gone !== undefined)) &&
    ((caller.sessionId !== '' && caller.sessionId !== APP_CALLER && caller.sessionId !== HOST_CALLER) || (caller.role === 'cli' && caller.agentShell === true))
  )
    return denied(`${cmd === 'run-start-marks-clear' ? cmd : 'run-coordinator-stop --gone'} is sent by the app or the Host, not from inside an agent session`)
  // isRunCoordinator: this session is coordinating a Run that is **still running**. Kept separate
  // from isWorker rather than folded into one flag — they answer different questions (dispatch
  // ownership vs. Run coordination) for different reasons elsewhere in this file (isWorker also
  // feeds COORDINATOR_ONLY above), and are combined only at the session-task-* cases below, which
  // are the one place both answer the same question: is this session's work already going to be
  // recorded by a Run, at some level, when that Run finishes?
  //
  // **`outcomeOf` is what makes this narrow enough to be right.** `coordinatorSessionId` is cleared
  // only when the coordinator session itself disappears (detachCoordinator's one caller) — never
  // when its Run finishes, pauses or merges. Asking only whether the field points at this session
  // therefore denied a session its own /astera-task for as long as it lived, once it had coordinated
  // a single Run: shipped in v1.3.10 and fixed here. A Run with no tasks yet reads as 'running',
  // which is the answer we want while one is being set up.
  const isRunCoordinator = s.runs.some(
    (r) => r.coordinatorSessionId === caller.sessionId && outcomeOf(s, r.id) === 'running'
  )
  // A real agent session: not a shell or an MCP client (they call with an empty id), not the app or the Host. Only
  // such a caller can be a Run's external coordinator (JobRun.externalCoordinatorSessionId).
  const fromAgentSession = caller.sessionId !== '' && caller.sessionId !== APP_CALLER && caller.sessionId !== HOST_CALLER

  const commit = async <T>(r: Res<T>): Promise<Reply> => {
    // **404 is what state.ts marked `missing`, nothing else** (R4). This used to read the words: any
    // refusal starting `unknown ` was a 404. That made the status depend on how a message was phrased,
    // and it answered 404 to a refusal whose id was there all along (applyReply's "not a question").
    // Now the refusal says it (`gone` in state.ts), the same way `refused` reads every other one.
    if (!r.ok) return refused(r)
    await deps.setState(r.state)
    return okBody(r.value)
  }

  /**
   * Hands `target` to the coordinator `coord` names (U1): one started on a Claude or Codex account, or a registered
   * Antigravity or OpenCode agent the Host opens as an agent terminal session (release step 2). The Run worktree first,
   * then the session, then **one** commit of `base` with the worktree recorded, the Job's `autoDispatch` dropped and the
   * slot attached.
   *
   * **The one way a Run gets its coordinator.** `run-start` calls it for the sidebar's '실행' and for
   * the ▶ on a Run row; `run-spawn` calls it for a fire and a later `jobs run`. A fire used to start no
   * coordinator at all (F65) because that path had a copy of none of this; one body keeps the next
   * path from being the one that forgets.
   *
   * **A failure commits nothing of `base`**, removes the worktree it just made, and answers 400. What
   * `base` holds is the caller's: `run-start` passes its uncommitted release so a failure leaves
   * `pendingStart` in place; `run-spawn` passes the state its Run is already committed in.
   *
   * **`rebase` puts the hand-over on the state as it is once the coordinator is up**, not on `base`.
   * The start is a long await (a spawn deadline, the idle wait before the prompt), and the rest of the
   * state keeps moving under it: the loop places other Runs, workers report. Committing `base` then
   * would erase all of that. A caller whose `base` holds nothing uncommitted passes it: `run-spawn`,
   * which a fire calls every time a schedule is due, and the ▶ on a Run row, and a Job-id `run-start`
   * that has nothing to release. One that releases a gate or makes the first Run cannot claim the start
   * (below), since those exist only in `base`; they are put on the state as it is then (`withFirstStart`).
   *
   * **A rebased hand-over claims the start first** (fix round 1, I1): it commits the Run's
   * `coordinatorStartingAt` on the current state before it starts anything, unless the Run already
   * has a coordinator or a start in flight, which it then answers 200 and leaves alone. That mark is
   * what stops a ▶ in the app from starting a second coordinator beside a fire's in the Host: the two
   * run in two processes, and the state is the one thing both read. `marked` says the caller already
   * committed the mark (a fire does, in the commit that makes the Run). A failure drops the mark; the
   * attach drops it (attachCoordinator).
   *
   * Routing the app's ▶ to the driving process instead was considered and is not enough on its own:
   * within one process a fire's start and a ▶ still interleave across the start's awaits, so the mark
   * is needed there too, and with it the routing adds nothing.
   */
  const handToCoordinator = async (
    base: OrchState,
    job: Job,
    target: JobRun,
    coord: AppCoordinator,
    rebase = false,
    marked = false
  ): Promise<Reply> => {
    if (!rebase) return startAndAttach(base, job, target, coord, false)
    if (!marked) {
      const current = deps.getState()
      const run = current.runs.find((r) => r.id === target.id)
      if (!run) return notFound(`unknown run: ${target.id}`)
      if (run.coordinatorSessionId !== undefined || coordinatorStarting(run, Date.parse(now))) return okBody(run)
      await deps.setState({
        ...current,
        runs: current.runs.map((r) => (r.id === target.id ? { ...r, coordinatorStartingAt: now } : r))
      })
    }
    const reply = await startAndAttach(deps.getState(), job, target, coord, true)
    if (reply.status < 200 || reply.status >= 300) await dropStartMark(target.id, now)
    return reply
  }

  /** Drops a Run's `coordinatorStartingAt`, on the state as it is now (I1), **only when it is the
   *  mark this call wrote** (`stamp`, this command's `now`). A start that outlived the window may find
   *  a later ▶'s mark there, and erasing it would let a third start through beside that one. */
  const dropStartMark = async (runId: string, stamp: string): Promise<void> => {
    const current = deps.getState()
    const run = current.runs.find((r) => r.id === runId)
    if (!run || run.coordinatorStartingAt !== stamp) return
    const { coordinatorStartingAt: _mark, ...rest } = run
    await deps.setState({ ...current, runs: current.runs.map((r) => (r.id === runId ? rest : r)) })
  }

  /** Drops a Run's `coordinatorStopPending`, on the state as it is now (L1): its Run moves again, so the
   *  stop it held is no longer one to retry. Nothing is written when there is no mark. */
  const dropStopPending = async (runId: string, why = 'moves again'): Promise<void> => {
    const current = deps.getState()
    const run = current.runs.find((r) => r.id === runId)
    if (!run || run.coordinatorStopPending === undefined) return
    const { coordinatorStopPending: _mark, ...rest } = run
    await deps.setState({ ...current, runs: current.runs.map((r) => (r.id === runId ? rest : r)) })
    deps.log?.(`run ${runId} ${why}; the stop pending for its coordinator ${run.coordinatorSessionId ?? '(none)'} was dropped`)
  }

  /**
   * **Stops a Run's coordinator that has nothing left to do** (the user's U4 of 2026-09-25). Two
   * callers: `run-coordinator-stop`, which the driving process's loop sends once a Run has finished (a
   * scheduled Job's at once, any other after its grace) and again for a stop still pending, and a fire
   * that replaces an idle-only Run
   * (`run-spawn --unless-running`), which also passes `pause` to end that unfinished Run the way
   * `runs stop` does.
   *
   * **The slot is kept, marked `coordinatorStopPending`, until the session is gone** (limits pass L1).
   * A stop is confirmed only by the exit release (`coordinatorReleaseOf`), which empties the slot and
   * drops the mark (`detachCoordinator`). Emptying it here, after a stop that failed or went nowhere,
   * left a live coordinator looping on `check --wait` with nothing pointing at it, and nothing asked
   * again. The mark is what the driving loop finds to send the stop again after a backoff
   * (dispatchLoop.ts). **It never throws out of the command** (R3): a stop that throws is logged and
   * still marked, since it is exactly the stop that needs the retry.
   *
   * The Run is written on the state as it is after the stop (a long await). The mark is written only
   * when the slot still names the session this call stopped: a ▶ may have started another coordinator on
   * the Run meanwhile, and then nothing is written. When the exit release already emptied the slot
   * during the stop, there is nothing to mark. **`pause` holds either way** (final round 2, Minor 3): the
   * replaced Run must still end paused.
   *
   * `still` is asked on that fresh state before anything is written (Minor 4, `run-coordinator-stop`):
   * when it answers false, nothing is written and the answer is `'moved'`. A stop that did land ends the
   * session, and its exit release empties the slot the ordinary way; one that did not leaves a
   * coordinator whose Run has work again, which is not a stop to retry.
   */
  const retireCoordinator = async (
    runId: string,
    sessionId: string,
    why: string,
    pause: boolean,
    still: (current: OrchState) => boolean = () => true
  ): Promise<'retired' | 'moved' | 'gone'> => {
    try {
      if (deps.stopCoordinator) await deps.stopCoordinator(sessionId, why)
      else deps.log?.(`coordinator ${sessionId} of run ${runId} could not be stopped: nothing here can stop a session`)
    } catch (e) {
      deps.log?.(`coordinator ${sessionId} of run ${runId} could not be stopped: ${String(e)}`)
    }
    const current = deps.getState()
    const run = current.runs.find((r) => r.id === runId)
    if (!run) return 'gone'
    if (run.coordinatorSessionId !== undefined && run.coordinatorSessionId !== sessionId) return 'gone'
    if (!still(current)) {
      deps.log?.(`coordinator ${sessionId} of run ${runId} was asked to stop, but the run gained work meanwhile; its slot is left as it is`)
      return 'moved'
    }
    const pending = run.coordinatorSessionId === sessionId && run.coordinatorStopPending === undefined
    if (pending || (pause && run.paused !== true)) {
      await deps.setState({
        ...current,
        runs: current.runs.map((r) =>
          r.id === runId
            ? { ...r, ...(pending ? { coordinatorStopPending: now } : {}), ...(pause ? { paused: true } : {}) }
            : r
        )
      })
    }
    deps.log?.(
      run.coordinatorSessionId === sessionId
        ? `coordinator ${sessionId} of run ${runId} asked to stop: ${why}; its slot is kept until the session is gone`
        : `coordinator ${sessionId} of run ${runId} stopped: ${why}`
    )
    return 'retired'
  }

  /** `current` with what a Job's `run-start` holds in `base` and has not committed: the gate it released, and the first Run it
   *  made. Null when that Run is not to be made any more: the Job is gone, or another start made its first Run meanwhile. */
  const withFirstStart = (current: OrchState, base: OrchState, target: JobRun): OrchState | null => {
    const released = releaseJob(current, target.jobId)
    if (!released.ok) return null
    const made = !s.runs.some((r) => r.id === target.id)
    if (!made) return current.runs.some((r) => r.id === target.id) ? released.state : null
    if (current.runs.some((r) => r.jobId === target.jobId)) return null
    return {
      ...released.state,
      jobs: released.state.jobs.map((j) => (j.id === target.jobId ? { ...j, fireCount: target.ordinal } : j)),
      runs: [...current.runs, target],
      tasks: [...current.tasks, ...base.tasks.filter((t) => t.runId === target.id)]
    }
  }

  /** The body of `handToCoordinator`: the worktree, the session, the attach. */
  const startAndAttach = async (
    base: OrchState,
    job: Job,
    target: JobRun,
    coord: AppCoordinator,
    rebase: boolean
  ): Promise<Reply> => {
    // Both callers ask first and take their own no-coordinator path; this is for the compiler.
    if (!deps.startCoordinator) return bad('starting a coordinator is not available in this build')
    // An agent runs outside any sandbox, so a sandboxed Job never starts one (run-create refuses to make such a Job; only a
    // hand-edited file holds one). Refused before the worktree, so there is nothing to clean up.
    if (coord.kind === 'agent' && job.sandboxed === true)
      return conflict('a sandboxed Job cannot be coordinated by a registered agent')
    // A chat coordinator works through the Astera tools: refused before the worktree when the MCP access was lowered since the Job
    const chatCoordinator = coord.kind === 'agent' && job.coordinatorAgentKind === 'chat'
    if (chatCoordinator && !(await mcpIsControl(deps))) return conflict(CHAT_COORDINATOR_NEEDS_MCP)
    // **워크트리를 먼저 만든다.** 코디네이터를 띄운 뒤에 만들면 그 세션이 첫 명령을 부르는 사이에
    // 워크트리 없는 Run 을 보게 된다. 실패하면 아래 spawn 실패와 같은 처리다 — 아무것도 바꾸지
    // 않고 거절한다(run-start 라면 `pendingStart` 가 남는다).
    // **고아가 되지 않는다.** 아래에서 코디네이터가 못 뜨면 상태는 하나도 안 바뀌므로(주석대로),
    // 방금 여기서 만든 폴더만 실제로 남는다 — 그 회차는 그 폴더를 다시 볼 길이 없다. 그래서 기억해
    // 두었다가 코디네이터 실패에서 지운다(Host S3, risk 6).
    let freshWorktree: string | null = null
    if (!target.worktree && deps.makeRunWorktree) {
      try {
        const created = await deps.makeRunWorktree({
          repoPath: job.cwd,
          name: nameForRun({ id: job.id, objective: job.objective })
        })
        const recorded = setRunWorktree(base, target.id, created)
        if (!recorded.ok) return bad(recorded.error)
        freshWorktree = created
      } catch (e) {
        return bad(`could not create the run worktree: ${String(e)}`)
      }
    }
    let sessionId: string
    let afterAttach: (() => Promise<void>) | undefined
    try {
      const briefOf = chatCoordinator ? buildChatHandoverPrompt : buildHandoverPrompt
      // 같은 이유로 `s` 가 아니라 `base` 다 — '실행' 이 방금 베껴 넣은 Task 들과 방금 만든 회차가 그 스냅샷에는 없다
      // (Task 수도, policyOf 가 회차를 찾는 일도 그렇다). 입력은 coordinatorBriefInput 한 곳이 만든다.
      const brief = briefOf(coordinatorBriefInput(base, job, target.id, coord, await briefComputers(deps.computers, job)))
      const spawned = await deps.startCoordinator(
        coord.kind === 'account'
          ? {
              runId: target.id,
              cwd: job.cwd,
              accountId: coord.id,
              // A Job a sandboxed session made: its coordinator starts in the sandbox too (final fix pass, C3)
              ...(job.sandboxed === true ? { sandbox: true as const } : {}),
              brief
            }
          : chatCoordinator
            ? // The Host opens the agent's ACP chat (acp_) with the chat brief; no limit resume, which is a terminal's
              { runId: target.id, cwd: job.cwd, agentId: coord.id, brief, kind: 'chat' as const }
            : // The Host opens the agent as an agent terminal session (agt_), with no sandbox: a sandboxed Job was refused above
            { runId: target.id, cwd: job.cwd, agentId: coord.id, brief, ...(job.coordinatorLimitResume !== undefined ? { limitResume: job.coordinatorLimitResume } : {}) }
      )
      sessionId = spawned.sessionId
      afterAttach = spawned.afterAttach
    } catch (e) {
      // **`pendingStart` 를 그대로 둔다.** 걷어 버리면 실행 버튼이 사라져 사람이 다시 누를 수
      // 없고, 운전자도 없는 Run 이 남는다 — 아무것도 돌지 않는데 화면은 시작한 것처럼 보인다.
      // 그래서 이 실패는 상태를 하나도 바꾸지 않는다.
      //
      // **방금 만든 워크트리는 예외다 — 상태가 아니라 디스크에 남는다.** 상태를 안 바꾸므로 이
      // 회차는 그 경로를 다시 보지 못하고, 그러면 `run-delete removeWorktrees` 도 결코 이 폴더를
      // 겨누지 않는다: 아무도 지우지 않는 고아 워크트리다.
      //
      // **지우는 것 자체가 거절되거나 실패해도 이 400 은 절대 바뀌지 않는다**(fix round 1, I1).
      // `deps.discardRunWorktree` 가 있으면 그것만 쓴다 — Host 쪽 배선은 그 실패를 결코
      // `onAppRequired` 로 표시하지 않아, "코디네이터를 못 띄웠다"는 이 실패가 "앱이 필요하다"는
      // 409 로 둔갑하지 않는다. 없으면(예: 앱이 직접 도는 옛 배선) `removeWorktrees` 로 대신한다 —
      // 그쪽에는 그런 표시가 없으니 안전하다. 어느 쪽이든 실패는 로그만 남기고, 고아가 남았다는
      // 말은 이 400 자신의 문구에 싣는다 — 사람이 볼 자연스러운 자리가 그것뿐이다.
      let orphanNote = ''
      if (freshWorktree) {
        const orphan = freshWorktree
        if (deps.discardRunWorktree) {
          const { removed, inUse } = await deps.discardRunWorktree(orphan)
          if (!removed)
            orphanNote = inUse
              ? `; its fresh run worktree ${orphan} is still in use and was left behind`
              : `; its fresh run worktree ${orphan} could not be removed and was left behind`
        } else if (deps.removeWorktrees) {
          try {
            const r = await deps.removeWorktrees([orphan])
            const kept = keptBecause(r, orphan)
            if (kept !== null) {
              deps.log?.(`orphaned run worktree ${orphan} ${keptPhrase(kept)} — left in place`)
              orphanNote = `; its fresh run worktree ${orphan} could not be removed and was left behind`
            } else if (r.failed.length > 0) {
              deps.log?.(`orphaned run worktree ${orphan} is still in use — left in place`)
              orphanNote = `; its fresh run worktree ${orphan} is still in use and was left behind`
            }
          } catch (removeErr) {
            deps.log?.(`orphaned run worktree ${orphan} could not be removed: ${String(removeErr)}`)
            orphanNote = `; its fresh run worktree ${orphan} could not be removed and was left behind`
          }
        }
      }
      return bad(`could not start the coordinator: ${String(e)}${orphanNote}`)
    }
    // autoDispatch 는 **지운다** — false 로 두면 JSON 비교에서 "없음" 과 다른 값이 되고, 이
    // 코드베이스는 해당 없는 칸을 두지 않는다(startRun 이 pendingStart 를 지우는 것과 같다). 계획의
    // 칸이므로 Job 에서 지운다. 예약 Job 에는 처음부터 없다(run-create 가 주지 않는다).
    const latest = deps.getState()
    let onto = rebase ? latest : withFirstStart(latest, base, target)
    // **Another coordinator got the slot meanwhile** (fix round 1, I2): only a start that outlived its
    // mark's window, or a hand-edited file, gets here. The slot stays as it is, and the session this
    // call started is stopped, so the Run does not end up with two agents driving it. A first start whose
    // Job another start has run, or that is deleted, ends the same way.
    const current = onto ? onto.runs.find((r) => r.id === target.id) : latest.runs.filter((r) => r.jobId === target.jobId).at(-1)
    if (onto === null || (current?.coordinatorSessionId !== undefined && current.coordinatorSessionId !== sessionId)) {
      deps.log?.(
        current
          ? `run ${current.id} already has coordinator ${current.coordinatorSessionId ?? '(none)'}; stopping the one this start opened (${sessionId})`
          : `job ${target.jobId} was deleted while its coordinator came up; stopping ${sessionId}`
      )
      try {
        if (deps.stopCoordinator) await deps.stopCoordinator(sessionId, 'another coordinator already manages its Run')
        else deps.log?.(`coordinator ${sessionId} could not be stopped: nothing here can stop a session`)
      } catch (e) {
        deps.log?.(`coordinator ${sessionId} could not be stopped: ${String(e)}`)
      }
      if (freshWorktree && current?.worktree !== freshWorktree && deps.discardRunWorktree)
        await deps.discardRunWorktree(freshWorktree)
      await dropStartMark(target.id, now)
      if (!current) return notFound(`unknown job: ${target.jobId}`)
      return okBody(deps.getState().runs.find((r) => r.id === current.id) ?? current)
    }
    if (freshWorktree) {
      const recorded = setRunWorktree(onto, target.id, freshWorktree)
      if (recorded.ok) onto = recorded.state
      else deps.log?.(`run ${target.id}: its fresh run worktree ${freshWorktree} was not recorded: ${recorded.error}`)
    }
    const handed = onto.jobs.map((j) => {
      if (j.id !== job.id) return j
      const { autoDispatch: _drop, ...rest } = j
      return rest
    })
    const attached = attachCoordinator({ ...onto, jobs: handed }, { runId: target.id, sessionId })
    const reply = await commit(attached)
    // Only now does the chat own the Run: its brief goes out, so its first turn's calls are admitted. A failure is logged
    // (never the brief) and never changes the reply, the slot being committed.
    if (attached.ok && afterAttach) {
      try {
        await afterAttach()
      } catch (e) {
        deps.log?.(`coordinator ${sessionId}: its hand-over brief could not be sent: ${String(e)}`)
      }
    }
    return reply
  }

  // **이 캐스트가 아래 표를 `astera agent-context` 의 명령 목록에 못 박는다**(cliAgentContext.ts).
  // `cmd` 는 여전히 아무 문자열이나 될 수 있고 — 모르는 명령은 아래 `default` 가 501 로 답한다 —
  // 좁힌 이름으로 가르는 것은 **이 switch 가 무엇을 다루기로 했는가** 쪽이다. 그래서 두 방향이 다
  // 컴파일 오류가 된다: 스키마에 없는 `case` 는 "not comparable to SwitchedCommand" 이고, 스키마에만
  // 있고 `case` 가 없는 이름은 `default` 의 `never` 를 깨뜨린다. 명령을 하나 더할 때 스키마를
  // 잊는 것이 이 파일에서 가장 하기 쉬운 실수였고, 이제 그것이 빌드를 멈춘다.
  const routed = cmd as SwitchedCommand
  switch (routed) {
    case 'run-create': {
      const objective = str(args.objective)
      // .trim() here (unlike the plain str() presence check elsewhere) because resolveProjectRoot
      // below is a real async call now — a whitespace-only objective must not reach it.
      if (!objective?.trim()) return bad('--objective is required')
      // **provider 는 이제 Run 의 것이 아니다** — Task 의 계정이 정한다(Task.accountIds). 조용히
      // 무시하지 않고 거절하는 이유: 이 플래그를 보내는 호출자는 "이 Run 은 이 CLI 로 돈다"고
      // 믿고 있고, 무시하면 그 믿음이 틀렸다는 것을 알 방법이 없다. 한 Run 에 두 provider 의
      // Task 가 섞일 수 있게 된 것이 이 변경의 목적이므로 옮길 자리도 없다.
      if (args.provider !== undefined)
        return bad('--provider is no longer accepted: the provider comes from task-create --account')
      const concurrency = args.concurrency === undefined ? null : posInt(args.concurrency)
      if (args.concurrency !== undefined && concurrency === null)
        return bad('--concurrency must be an integer >= 1')
      // 완료 수렴(설계 D12). --convergence 만 주면 빈 정책(기본값). 숫자 셋은 --convergence 없이는
      // 거절한다 — 조용히 받으면 "정책을 줬는데 꺼져 있다" 가 된다.
      let convergence: ConvergencePolicy | undefined
      const wantsConvergence = args.convergence === true
      const hasKnob =
        args.maxFixAttempts !== undefined ||
        args.maxReviewRounds !== undefined ||
        args.blockingSeverity !== undefined ||
        args.maxTotalMinutes !== undefined
      if (hasKnob && !wantsConvergence)
        return bad(
          '--max-fix-attempts, --max-review-rounds, --max-total-minutes and --blocking-severity require --convergence'
        )
      if (wantsConvergence) {
        convergence = {}
        if (args.maxFixAttempts !== undefined) {
          const n = posInt(args.maxFixAttempts)
          if (n === null) return bad('--max-fix-attempts must be an integer >= 1')
          convergence.maxFixAttempts = n
        }
        if (args.maxReviewRounds !== undefined) {
          const n = posInt(args.maxReviewRounds)
          if (n === null) return bad('--max-review-rounds must be an integer >= 1')
          convergence.maxReviewRounds = n
        }
        if (args.blockingSeverity !== undefined) {
          if (args.blockingSeverity !== 'high' && args.blockingSeverity !== 'medium')
            return bad('--blocking-severity must be high|medium')
          convergence.blockingSeverity = args.blockingSeverity
        }
        // 시간 예산(명세 §40). 나머지 셋과 같은 모양으로 받는다 — 이 칸만 명령으로 줄 길이 없으면
        // 정책에 있어도 손으로 orchestration.json 을 고치는 것 말고는 켤 방법이 없다.
        if (args.maxTotalMinutes !== undefined) {
          const n = posInt(args.maxTotalMinutes)
          if (n === null) return bad('--max-total-minutes must be an integer >= 1')
          convergence.maxTotalMinutes = n
        }
      }
      // The GitHub lifecycle (design 2026-10-17 L2, L10): the Job's consent to push, open a PR and rerun CI on its Runs'
      // branches, its policy written once here. It rides on convergence, which it turns on with defaults when not given.
      // A worker session never gets here: run-create is in COORDINATOR_ONLY, and jobs-create and the from-source and
      // from-issue paths all come through run-create with the same caller (design §7.1 holds by that).
      let github: GitHubLifecyclePolicy | undefined
      const wantsGithub = args.githubLifecycle === true
      if (args.githubChecks !== undefined && !wantsGithub) return bad('--github-checks requires --github-lifecycle')
      if (wantsGithub) {
        const checks = checkNamesOf(args.githubChecks)
        if (checks === null) return bad('--github-checks takes check names, comma separated')
        if (checks.length > LIFECYCLE_CHECKS_MAX || checks.some((n) => n.length > LIFECYCLE_CHECK_NAME_MAX))
          return bad(`--github-checks takes at most ${LIFECYCLE_CHECKS_MAX} check names, each at most ${LIFECYCLE_CHECK_NAME_MAX} characters`)
        github = {
          ci: checks.length > 0 ? { mode: 'selected', selectedChecks: checks } : { mode: 'required' },
          ...GITHUB_LIFECYCLE_DEFAULTS
        }
        // Its repair budget written in as numbers, a snapshot like the rest of its policy (acceptance fixes Task 6)
        convergence = resolvedConvergence(convergence ?? {})
      }
      // An Antigravity or OpenCode agent coordinates instead of an account (release step 2), its work on one worker
      // account. Read before the account below: given, it refuses an account or a provider beside it, so none is read.
      const agentCoordinator = await coordinatorAgentArgs(deps, s, caller, args)
      if ('status' in agentCoordinator) return agentCoordinator
      const { coordinatorAgentId, workerAccountId, coordinatorLimitResume, coordinatorAgentKind } = agentCoordinator
      // 이 Run 을 관리할 코디네이터 세션의 계정. **하나다** — 목록이 아닌 이유는 Run.coordinatorAccountId
      // 의 주석에 있다(갈아타는 대신 같은 세션에서 기다린다). 없으면 코디네이터를 띄우지 않는다:
      // `--auto` 면 앱이 돌리고, 아니면 이 명령을 부른 세션이 몬다(아래 끝의 externalCoordinatorSessionId).
      const coordArg = str(args.coordinatorAccount)
      let coordinatorAccountId: string | undefined
      if (coordArg !== null) {
        // 쉼표를 **거절한다.** 조용히 첫 칸만 쓰면 사람이 적은 것과 도는 것이 달라지고, 그 사실을
        // 알 방법이 화면에 없다 — `--account` 가 빈 칸을 거절하는 것과 같은 이유다.
        if (coordArg.includes(','))
          return bad('--coordinator-account takes one account, not a list')
        // Awaited: the account list may be answered across a socket now (listAccounts' own note).
        // Nothing is committed from the entry snapshot on this path — the state this command writes
        // is built from the `deps.getState()` re-read further down, which the `resolveProjectRoot`
        // await below already made necessary.
        if (!(await deps.listAccounts()).some((k) => k.id === coordArg))
          return notFound(`unknown account: ${coordArg}`)
        coordinatorAccountId = coordArg
      }
      // `--coordinator-provider`: with no `--coordinator-account`, that provider's default account
      // (defaultAccountIdOf, which listAccounts marks when asked) coordinates. An explicit account wins.
      // An older app attached to a newer Host returns no default mark, so this fails with the no-account
      // 400 until the app is updated.
      const coordProvider = args.coordinatorProvider
      if (coordProvider !== undefined && coordProvider !== 'claude' && coordProvider !== 'codex')
        return bad('--coordinator-provider must be claude|codex')
      if (coordArg === null && coordProvider !== undefined) {
        const chosen = (await deps.listAccounts(coordProvider, { withDefault: true })).find((k) => k.default === true)
        if (!chosen)
          return bad(
            `no ${coordProvider} account is logged in to coordinate this Job; log one in, or name one from \`accounts list\` with --coordinator-account`
          )
        coordinatorAccountId = chosen.id
      }
      // An agent coordinator makes a Job coordinated on its worker account alone (an agent coordinator or none passes)
      if (coordinatorAccountId !== undefined) {
        const refused = agentCoordinatorCallerRefusal(s, caller, [coordinatorAccountId])
        if (refused) return refused
      }
      // The agent profile the Job runs as (Agent Profiles design §6), by id or name, stored as its real id: only its
      // Tasks' default. It never picks the coordinator: who drives the Job (a coordinator account, `--auto`, or the
      // calling session) is decided above and below exactly as without a profile, and a coordinator starts without
      // it, as Astera's own role. Read before the re-read below, since it awaits.
      const profileArg = str(args.agentProfileId)
      let agentProfileId: string | undefined
      if (profileArg !== null) {
        // A profile brings accounts of its own: an agent coordinator makes no Job with one (final review I1)
        const refusedProfile = agentCoordinatorCallerRefusal(s, caller, [''])
        if (refusedProfile) return refusedProfile
        const found = await profileFor(deps, caller, profileArg)
        if (!found.ok) return found.reply
        agentProfileId = found.profile.id
      }
      // The model profile its OpenCode Tasks default to (model profiles design 3.7), by id or name, stored as its id. It
      // runs nothing itself: a Task for an OpenCode agent that names none takes it when it is made (newTaskTarget). Checked
      // as a Task's is, an agent naming it included; before the re-read below, since it awaits.
      const modelArg = modelProfileArg(args.modelProfile, '--model-profile')
      if (!modelArg.ok) return modelArg.reply
      let modelProfileId: string | undefined
      if (modelArg.named !== undefined) {
        const found = await namedModelProfile(deps, caller, modelArg.named, '--model-profile')
        if (!found.ok) return found.reply
        const notAllowed = collabProfileRefusal(caller, found.profile, true)
        if (notAllowed) return notAllowed
        modelProfileId = found.profile.id
      }
      // 예약. **규칙만 받는다**(command 없는 반쪽) — Job 에는 타이핑할 명령이 없다(Run.schedule).
      // 지역 변수로 좁히는 이유는 타입이다: `if (a && !guard) return` 은 블록 밖에서 좁혀지지 않는다.
      let schedule: ScheduleRule | undefined
      if (args.schedule !== undefined) {
        if (!isValidRule(args.schedule)) return bad('--schedule must be a valid schedule rule')
        schedule = args.schedule
      }
      // process.cwd() is evaluated in the Electron main process — a different process from the CLI
      // (src/cli/run.ts), so this fallback has nothing to do with the CLI's actual working directory.
      // The CLI already fills in its own process.cwd() in buildRequest when --cwd is omitted, so in
      // practice this server-side fallback is unreachable unless a caller bypasses the CLI — it is
      // kept defensively anyway.
      const given = str(args.cwd) ?? process.cwd()
      // Normalised to the owning project root before it is stored, so that the sidebar's
      // exact-match ownership test (runsForProject) can stay exact. Skipped when the dependency is
      // not injected — the same optional-dependency convention as now?/log?/backup?.
      //
      // A rejection falls back to the path as given, for the same reason handleExit wraps
      // deps.probeLimit: the wiring reads files (knownProjectPaths walks every configured account)
      // and shells out to git (ipc.ts), and none of that may stop a Run from being created. The
      // normalisation only decides which project list the Run shows up in; failing it closed would
      // trade the whole feature for a display improvement.
      let cwd = given
      if (deps.resolveProjectRoot) {
        try {
          cwd = await deps.resolveProjectRoot(given)
        } catch (err) {
          deps.log?.(`project root resolution failed cwd=${given}: ${String(err)}`)
        }
      }
      // getState is read again here, not the snapshot s taken on entry — resolveProjectRoot above
      // is a real await (it reads files and shells out to git), so by the time this runs, s is
      // stale. createRun(s, ...) would commit against that stale snapshot and silently overwrite
      // whatever landed during the await — a Dispatch opened in that window would disappear from
      // the committed state while its session keeps running, orphaning the worker. Every other
      // command with an await between its entry read and its commit already re-reads (worker-start
      // below after deps.startWorker, handleExit after deps.probeLimit, send after deps.probeLimit,
      // reset's wipe() after deps.backup) — this is the same fix, just late: run-create used to be
      // the one place in this switch that awaited and then committed against the entry snapshot
      // anyway, because before this branch a second Run mid-await was rare enough not to matter.
      // The scheduler added in this branch runs after every setState, and the sidebar's "+ 새 작업"
      // button makes a person creating a second Run while workers are running ordinary, not rare —
      // so the window this await always had is now one this app hits in normal use.
      //
      // The GitHub lifecycle's preflight (design §7.2) is the Host's: it asks this machine's gh about this folder's
      // origin. Before the re-read below, since it awaits.
      if (github) {
        if (!deps.github?.originOf) return conflict('the GitHub lifecycle is answered by the Astera Host only')
        const pre = await lifecyclePreflight({ gh: deps.github.run, originOf: deps.github.originOf }, cwd)
        if (!pre.ok) return conflict(`the GitHub lifecycle cannot be turned on here: ${pre.reason}`)
        // Settings › GitHub's defaults, copied into the Job now and never read for it again (design §5.1). A file that
        // cannot be read refuses: it may have turned the reruns off, and a guess would rerun what the person did not want.
        if (deps.github.lifecycleDefaults) {
          let defaults: GitHubLifecycleDefaults
          try {
            defaults = await deps.github.lifecycleDefaults()
          } catch (e) {
            const refused = conflict(`the GitHub lifecycle defaults in Settings could not be read: ${e instanceof Error ? e.message : String(e)}`)
            // A file only the app repairs is named, as the Host names it for every such refusal (final review M5)
            return e instanceof RepairNeeded ? { ...refused, body: { ...(refused.body as object), repair: e.file } } : refused
          }
          github = { ...github, ...defaults }
        }
      }
      const onComputers = await computersOfNewJob(deps.computers, agentCaller(caller) ? 'agent' : caller.role === 'controller' ? 'paired' : 'person', cwd, args.computers)
      if (!onComputers.ok) return onComputers.reply
      const latest = deps.getState()
      // **등록되어 있으면 그 프로젝트에 매단다.** 등록은 여기서 하지 않는다 — 프로젝트 목록을
      // 채우는 것은 사람이 프로젝트를 여는 일이고(ipc.ts 의 orch.list), 이 명령은 CLI 로도
      // 불린다: 코디네이터가 워크트리 안에서 부른 run-create 가 그 워크트리를 프로젝트로
      // 등록해 버리면 목록이 작업 폴더로 오염된다. 위에서 cwd 는 이미 프로젝트 루트로
      // 정규화됐으므로(resolveProjectRoot), 앱이 아는 저장소라면 여기서 맞는다.
      // 못 맞으면 칸이 비고, 그 Run 은 옛 Run 과 같은 경로 유도로 목록에 든다.
      const project = findProjectByPath(latest, cwd)
      const created = createJob(
        latest,
          {
            objective,
            cwd,
            ...(project ? { projectId: project.id } : {}),
            ...(concurrency !== null ? { concurrency } : {}),
            ...(coordinatorAccountId ? { coordinatorAccountId } : {}),
            ...(coordinatorAgentId ? { coordinatorAgentId } : {}),
            ...(workerAccountId ? { workerAccountId } : {}),
            ...(coordinatorLimitResume !== undefined ? { coordinatorLimitResume } : {}),
            ...(coordinatorAgentKind !== undefined ? { coordinatorAgentKind } : {}),
            ...(agentProfileId ? { agentProfileId } : {}),
            ...(modelProfileId ? { modelProfileId } : {}),
            // Made by a sandboxed session: its coordinator and workers start in the sandbox (final fix pass, C3)
            ...(callerBoxed ? { sandboxed: true } : {}),
            // Made by a remote controller: a revoke of its pairing pauses it if it is scheduled (remote governance
            // design §8.1, §8.2). The name is the record's on this Host, as the principal carries it. Any other caller
            // is on this computer and says so (ruling R18-1), so only a Job from before this release has no maker.
            createdBy:
              caller.role === 'controller' && caller.principal
                ? { kind: 'controller' as const, clientId: caller.principal.clientId, name: caller.principal.name }
                : { here: true as const },
            // `--auto` 는 값이 없는 플래그다(task-create --review 와 같은 모양). **예약이면 켜지
            // 않는다** — 템플릿 자신은 돌지 않기 때문이다.
            //
            // **그래도 발화가 만든 회차는 돈다**(U1, F65). 누가 그 회차를 모는지는 여기가 아니라
            // 회차를 만드는 순간에 정한다: 코디네이터 계정이 있으면 run-spawn 이 그 회차의 코디네이터를
            // 띄우고, 없으면 startJobRun 이 그 회차에 `autoDispatch` 를 찍는다(JobRun.autoDispatch). 이
            // 칸을 계획에 주지 않는 것은 그대로다. 디스크에 있는 예약 Job 들에는 이 칸이 없으므로,
            // 계획의 칸에 기대는 규칙은 옮겨 적기 없이는 그 Job 들에 듣지 않는다(R2).
            ...(args.auto === true && schedule === undefined ? { autoDispatch: true } : {}),
            ...(schedule !== undefined ? { schedule } : {}),
            // `--auto` 는 "앱이 돌린다" 이고, 그 시작 시점은 사람이 정한다 — Task 를 하나 만드는
            // 순간 돌기 시작하던 것을 '실행' 버튼 뒤로 미룬다(Run.pendingStart).
            //
            // **예약도 이 게이트를 쓴다.** 템플릿 자신은 돌지 않지만 발화는 시작이고, Task 를 다 짜기
            // 전에 첫 회차가 도는 것은 보통 Run 에서 없앤 바로 그 문제다. 게이트가 걷히는 순간부터
            // 무장하므로(firesDue), '실행' 을 누른 뒤의 첫 예약 시각이 첫 회차가 된다.
            ...(args.auto === true ? { pendingStart: true } : {}),
            ...(convergence ? { convergence } : {}),
            ...(jobSourceOf(args) ? { source: jobSourceOf(args) } : {}),
            ...(github ? { github } : {}),
            ...(onComputers.computers ? { computers: onComputers.computers } : {})
          },
        now
      )
      if (!created.ok) return commit(created)
      // **코디네이터에게는 곧바로 회차를 준다.** 계획만 만들고 끝내면 `--run` 에 넣을 id 가 없고,
      // 코디네이터는 Task 를 만들어 가며 일하므로 붙일 자리가 그 자리에 있어야 한다.
      //
      // 회차를 만들지 않는 두 경우는 **아직 돌 때가 아닌 계획**이다. 사람이 화면에서 만든 Job 은
      // '실행' 을 누를 때까지 기다리고(`--auto` + pendingStart), 예약 Job 의 회차는 발화가 만든다 —
      // 여기서 하나 만들면 예약 시각이 되기도 전에 1회차가 도는 일이 된다.
      if (args.auto === true || schedule !== undefined) return commit(jobResForCaller(caller, created))
      const started = startJobRun(created.state, created.value.id, now)
      if (!started.ok || !fromAgentSession || coordinatorAccountId !== undefined || coordinatorAgentId !== undefined) return commit(started)
      // **부른 세션이 이 회차를 몬다**(spec E3) — 스킬의 `run-create` → `check --wait` 고리다. 적지 않으면
      // 받은편지함 그물이 이 회차를 답할 사람 없는 회차로 읽고, 그 세션보다 먼저 워커에게 답한다.
      // 코디네이터 계정이 있으면 적지 않는다(최종 리뷰 M3): 그 회차는 Astera 가 띄울 코디네이터가 몬다. An agent
      // coordinator the same: Astera starts it (release step 2).
      const driven = recordExternalCoordinator(started.state, { runId: started.value.id, sessionId: caller.sessionId })
      if (!driven.ok || driven.value === null) return commit(started)
      return commit(driven)
    }
    // **등록된 저장소들.** 만들지 않는다 — 프로젝트는 사람이 폴더를 여는 순간 등록되고
    // (ipc.ts 의 orch.list), CLI 가 그것을 흉내 내면 워커의 워크트리가 목록에 섞인다.
    case 'projects-list':
      return okBody(s.projects)
    case 'projects-get': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const project = findProject(s, id)
      return project ? okBody(project) : notFound(`unknown project: ${id}`)
    }
    // **경로로 찾는다.** 셸에서 치는 쪽은 id 를 모르고 자기가 선 폴더를 안다. 그 폴더가 프로젝트의
    // 뿌리이거나 그 아래이면 그 프로젝트이고, 중첩되어 있으면 가장 긴 뿌리다(findProjectContaining).
    // 비교는 comparablePath 다 — win32 은 대소문자를 가리지 않고 같은 저장소가 여러 철자로 들어온다.
    case 'projects-find': {
      const p = str(args.path)
      if (!p) return bad('--path is required')
      const project = findProjectContaining(s, p)
      return project ? okBody(project) : notFound(`no project registered for: ${p}`)
    }
    case 'files-list':
    case 'files-read':
    case 'files-write':
    case 'files-search':
    case 'files-find':
    case 'files-changes':
    case 'files-diff':
    case 'files-image':
    case 'files-mkdir':
    case 'files-rename':
    case 'files-rm':
    case 'files-history':
    case 'files-restore':
    case 'files-watch':
    case 'files-chunk':
      return filesCommand(deps, caller, routed, args, s)
    case 'terminals-open':
    case 'terminals-list':
    case 'terminals-input':
    case 'terminals-resize':
    case 'terminals-close':
      return terminalsCommand(deps, caller, routed, args, s)
    case 'git-status':
    case 'git-diff':
    case 'git-amend-info':
    case 'git-stage':
    case 'git-unstage':
    case 'git-discard':
    case 'git-commit':
    case 'git-fetch':
    case 'git-pull':
    case 'git-push':
      return gitCommand(deps, caller, routed, args, s)
    // **회차를 낸다, 계획이 아니라.** `--job` 은 한 계획의 회차만 추린다. 번호순으로 내보내는
    // 것은 배열에 들어간 순서가 곧 시간순이 아니기 때문이다 — 예약은 발화마다 뒤에 붙지만
    // 사람이 앞 회차를 지우면 그 자리가 메워지지 않는다.
    case 'runs-list': {
      const job = str(args.job)
      // Given with no value (`--job ""`, or a bare `--job`), it is not "no filter": a script whose id
      // came back empty would read every run as that Job's (review M1). The same 400 as tasks-add.
      if (args.job !== undefined && job === null) return bad('--job needs a value: the Job id')
      // A named Job that is not there is a 404, not an empty list, for the reason tasks-list gives
      // for its `--run`: the list would read as "that Job has no runs" (conformance audit #101).
      if (job && !s.jobs.some((j) => j.id === job)) return notFound(`unknown job: ${job}`)
      let runs = job ? s.runs.filter((r) => r.jobId === job) : s.runs
      // `--project` (CLI spec §24's global default lands here too): the runs of the project's Jobs.
      const inProject = projectFilter(s, args.project)
      if ('error' in inProject) return inProject.error
      if (inProject.project) {
        const project = inProject.project
        runs = runs.filter((r) => {
          const j = jobOf(s, r)
          return j !== undefined && jobInProject(s, j, project)
        })
      }
      // Which of each Run's sessions wait on their own screen for a person (headless runtime design §4): the status a
      // person reads in this list says BLOCKED
      const blocks = deps.blockedSessions?.() ?? NO_BLOCKS
      return okBody(
        [...runs]
          .sort((a, b) => a.ordinal - b.ordinal)
          .map((r) => {
            const blocked = blockedMarksOf(s, r.id, blocks)
            return { ...runView(s, r), ...(blocked.length > 0 ? { blocked } : {}) }
          })
      )
    }
    /**
     * 끝날 때까지 기다린다 — CI 가 부르는 자리(공개 CLI 설계 §5·§8).
     *
     * **언제나 200 으로 답하고, 무엇으로 끝났는지를 본문이 말한다.** 종료 코드로 바꾸는 것은
     * CLI 의 일이다(cliOutput 의 waitEnd) — "실패로 끝났다" 는 HTTP 상태로 말할 수 없고,
     * 억지로 골라 쓰면 4나 6 이 뜻하는 것이 명령마다 달라진다.
     *
     * `jobs wait` 은 **매 번 최신 회차를 다시 고른다.** 그래야 `jobs run` 으로 돌리고 이어서
     * 기다리는 것과, 예약이 발화해 만든 회차를 잡는 것이 둘 다 된다.
     */
    /**
     * 이 계획을 지금 돌린다 (공개 CLI 설계 §5 Phase B).
     *
     * **새 이름이지 새 동작이 아니다.** 사이드바의 '실행' 과 다시 돌리기가 하던 일 둘을
     * 한 명령으로 묶는다: 아직 무장하지 않았거나 회차가 하나도 없으면 `run-start`, 이미 돌았던
     * 계획이면 `run-spawn`. 셸에서 치는 사람은 그 둘을 가를 이유가 없다 — 둘 다 "돌려라" 다.
     *
     * **돌고 있는 것을 또 돌리지 않는다.** 그러면 한 계획에 동시에 두 회차가 도는데, 그것을
     * 원했다면 `--again` 같은 말을 츠을 것이다. 지금은 거절하고 무엇이 도는지 말해 준다.
     */
    case 'jobs-run': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const job = s.jobs.find((j) => j.id === id)
      if (!job) return notFound(`unknown job: ${id}`)
      const latest = latestRunOf(s, job)
      // Reading `limited` as "not running" let a cron `jobs run` during a usage wait start a second Run
      // of the same Job beside the first, the thing this refusal exists to prevent (runningRunOf).
      const running = runningRunOf(s, job, now)
      if (running)
        return conflict(`job ${id} is already running (run ${running.id}); wait for it or stop it first`)
      // **예약은 무장을 건드리지 않는다.** "지금 돌려라" 는 한 회차를 지금 만들라는 말이지
      // "이 예약을 켜라" 가 아니다 — 켜는 것은 발화 시각마다 도는 것을 뜻하고, 사람이 그것까지
      // 원했다면 사이드바의 '실행' 이 그 버튼이다.
      const first = job.schedule === undefined && (job.pendingStart === true || latest === undefined)
      // Its plugin checks were looked at before the state (above): the run-start this calls does not look again
      const reply = await handleCommand(deps, caller, first ? 'run-start' : 'run-spawn', { run: id, [PLUGIN_CHECKS_PASSED]: true })
      // **carry 4 (R18, 사용자의 Q2), 그리고 U1: 뒤 회차도 앞 회차와 같이 코디네이터를 띄운다.** 그
      // 일은 이제 `run-spawn` 자신이 한다(handToCoordinator) — 발화가 같은 명령을 부르므로, 예약의
      // 회차와 `jobs run` 의 회차가 같은 몸통으로 시작한다. 예전에는 이 자리가 `run-spawn` 뒤에
      // `run-start` 를 한 번 더 불렀고, 예약 Job 은 거기서 빠졌다.
      //
      // **N7 — 뒤 회차의 실패는 첫 회차의 실패가 아니다.** `run-spawn` 이 이미 그 회차를 커밋한
      // 뒤이므로, 코디네이터를 못 띄워도(세션이 거절되거나 워크트리를 못 만들어도) 그 회차는
      // 코디네이터 없이 그대로 남는다 — `run-start` 자신의 실패가 아무것도 커밋하지 않는 것과
      // 다르다. 그 답은 회차를 `runId` 로 싣고(run-spawn), 여기서 실패 문구에 재시도할 명령을 직접
      // 박아 둔다: CLI 의 `nextSteps` 표는 명령이 아니라 종료 코드로 갈라(cliOutput.ts) 이 명령만의
      // 다음 걸음을 싣지 못한다. 재시도는 **회차 id** 를 겨눈다 — `run-start` 가 회차 id 를 그 회차의
      // 관리자로 받고(▶ 와 같은 길), 예약 Job 의 id 로는 게이트만 걷어 이 회차에 닿지 않는다.
      if (reply.status < 200 || reply.status >= 300) {
        const failed = reply.body as { error?: string; runId?: unknown }
        if (first || typeof failed?.runId !== 'string') return reply
        const runId = failed.runId
        return {
          status: reply.status,
          body: {
            ...failed,
            error:
              // One instruction (final review M6): a refusal from a retiring Host also says "start
              // it again", and the CLI's own step for such a refusal is the same command. Here the
              // same command does not help: the new run has no coordinator slot and no start mark, so
              // nothing moves it (runMoves), and a second `jobs run` is not refused but makes a third
              // run beside it (final review I3). The message names the one that works.
              `${failed.error ?? ''}. The new run ${runId} has no coordinator. Running \`jobs run\` ` +
              `again would start another run beside this one; start this one with: astera run-start --run ${runId}`,
            jobId: id,
            runId
          }
        }
      }
      // **돌려주는 것은 언제나 회차다.** 이 명령이 있는 이유가 받은 id 를 `runs wait` 에 넘기는
      // 것인데, run-start 는 계획을 돌려준다(사이드바의 '실행' 이 그것을 쓴다). 실제로 그 id 를
      // `task-create --run` 에 넘겨 봤더니 Task 가 회차가 아니라 계획에 붙어 이번 회차에서는
      // 아무 일도 하지 않았다.
      const after = deps.getState()
      const jobAfter = after.jobs.find((j) => j.id === id)
      const started = jobAfter && latestRunOf(after, jobAfter)
      return started ? okBody(runView(after, started)) : reply
    }
    /**
     * 계획을 만든다 — 공개 이름(phase C). **언제나 계획부터다**: 사이드바의 '새 작업' 이 보내는 것과
     * 같이 `auto` 를 붙여 run-create 로 간다(NewRunModal). auto 없는 run-create 는 Task 가 하나도
     * 없는 회차를 곧바로 돌리는데, 셸에서 치는 사람이 원하는 일이 아니다. 회차는 `jobs run` 이 만든다.
     *
     * 돌려주는 것은 계획이고 `jobs get` 과 같은 파생값을 싣는다 — 회차가 없으므로 정의 Task 를 센다.
     *
     * **COORDINATOR_ONLY 에 따로 적지 않는다.** 같은 caller 로 run-create 를 부르므로 워커는 거기서
     * 403 을 받는다 — `jobs run` 이 run-start 로 가며 받는 것과 같은 경계다. tasks-add 도 같다.
     */
    case 'jobs-create': {
      const profiled = publicProfileArgs(args)
      if ('error' in profiled) return bad(profiled.error)
      const reply = await handleCommand(deps, caller, 'run-create', { ...profiled.args, auto: true })
      if (reply.status < 200 || reply.status >= 300) return reply
      const after = deps.getState()
      const created = after.jobs.find((j) => j.id === (reply.body as { id?: unknown }).id)
      return created ? okBody(jobForCaller(caller, jobView(after, created, undefined))) : reply
    }
    /**
     * Task 를 더한다 — task-create 의 공개 이름(phase C).
     *
     * **`--job` 과 `--run` 중 정확히 하나다.** task-create 의 기본값("가장 최근 회차")은 셸에서
     * 치는 사람에게 남의 회차일 수 있어서 내주지 않는다. 그리고 **플래그가 종류를 정한다** —
     * task-create 의 `--run` 은 Job id 를 받으면 조용히 정의 Task 를 만들지만, 여기서는 `--job` 에 준
     * 회차 id 도 `--run` 에 준 계획 id 도 그 종류로는 없는 것이므로 404 다.
     *
     * `--run-id` 는 task-create 가 `--run` 보다 먼저 읽는 옛 철자라, 받으면 이 규칙을 넘어선다 —
     * 거절한다.
     *
     * **`--validate` 는 그 계획의 구성 id 로 확인한다**(phase D). task-create 는 id 를 확인하지 않고
     * 싣는다 — 코디네이터는 run-configs 에서 막 읽은 id 를 넣기 때문이다. 셸에서 치는 사람은 오타를
     * 내고, 확인 없이 실린 id 는 워커가 일을 다 마친 뒤 검증 자리에서야 실패한다. 없는 id 는 404 이고
     * 답에 계획 id 를 싣는다: CLI 가 `run-configs list --job <jobId>` 를 채워 권한다(cliOutput).
     */
    case 'tasks-add': {
      if (args.runId !== undefined) return bad('tasks add takes --run, not --run-id')
      // **친 플래그로 센다, 값으로가 아니라.** `--job --run r1` 은 `job: true` 로 온다 — 값으로 세면
      // `--run` 하나만 준 것이 되어, 부른 사람이 적은 `--job` 이 조용히 사라진다.
      if ((args.job === undefined) === (args.run === undefined))
        return bad('exactly one of --job or --run is required')
      const job = str(args.job)
      const run = str(args.run)
      if (args.job !== undefined && job === null) return bad('--job needs a value: the Job id')
      if (args.run !== undefined && run === null) return bad('--run needs a value: the run id')
      if (job !== null && !s.jobs.some((j) => j.id === job)) return notFound(`unknown job: ${job}`)
      if (run !== null && !s.runs.some((r) => r.id === run)) return notFound(`unknown run: ${run}`)
      // The checks of a Task on another computer are that computer's, and task-create asks it
      if (args.validate !== undefined && (args.on === undefined || args.on === HERE)) {
        const parsed = parseCheckIds(args.validate)
        if (!parsed.ok) return bad(parsed.error)
        const ids = parsed.ids
        const owner = job !== null ? s.jobs.find((j) => j.id === job) : jobOf(s, s.runs.find((r) => r.id === run)!)
        if (!owner) return notFound(`unknown job for run: ${String(run)}`)
        const refused = await checksRefusal(deps, owner, ids)
        if (refused) return refused
      }
      const profiled = publicProfileArgs(args)
      if ('error' in profiled) return bad(profiled.error)
      const { job: _job, ...rest } = profiled.args
      return handleCommand(deps, caller, 'task-create', { ...rest, run: job ?? run })
    }
    case 'computers-list':
      return deps.computers ? listComputers(deps.computers, s, args) : conflict(NO_COMPUTERS)
    case 'jobs-computers':
      return deps.computers
        ? jobComputers({ state: () => deps.getState(), commit: (n) => deps.setState(n), computers: deps.computers, agent: agentCaller(caller) }, args)
        : conflict(NO_COMPUTERS)
    case 'jobs-wait':
    case 'runs-wait': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const byJob = cmd === 'jobs-wait'
      if (byJob) {
        if (!s.jobs.some((j) => j.id === id)) return notFound(`unknown job: ${id}`)
      } else if (!s.runs.some((r) => r.id === id)) {
        return notFound(`unknown run: ${id}`)
      }
      const probe = (): WaitEnding | null => {
        const cur = deps.getState()
        const now = deps.now?.() ?? new Date().toISOString()
        const blocks = deps.blockedSessions?.() ?? NO_BLOCKS
        if (!byJob) return waitEndingFor(cur, id, now, blocks)
        const job = cur.jobs.find((j) => j.id === id)
        const run = job && latestRunOf(cur, job)
        return run ? waitEndingFor(cur, run.id, now, blocks) : null
      }
      const timeoutMs =
        typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_WAIT_TIMEOUT_MS
      const waited = await pollUntil(probe, timeoutMs)
      if ('value' in waited) return okBody(waited.value)
      // 마감에 닿았을 때도 지금 어디까지 왔는지를 싣는다 — "안 끝났다" 만 들고 돌아가면
      // 사람이 그 다음에 무엇을 볼지 모른다.
      const cur = deps.getState()
      const run = byJob
        ? (() => {
            const job = cur.jobs.find((j) => j.id === id)
            return job && latestRunOf(cur, job)
          })()
        : cur.runs.find((r) => r.id === id)
      return okBody({
        state: 'timeout',
        jobId: byJob ? id : run?.jobId,
        runId: run?.id ?? null,
        progress: run ? progressOf(cur, run.id) : { done: 0, total: 0 }
      } satisfies WaitTimeout)
    }
    /**
     * 이 회차를 멈춘다 (공개 CLI 설계 §5·§15).
     *
     * **`cancel` 이 아니라 `stop` 인 이유.** 이 모델에는 "취소된 회차" 가 없고, 여기서 하는 일은
     * 되돌릴 수 있다 — 워커를 닫고 회차를 세우며, `run-resume` 이 푸는 것과 같은 상태다.
     * 되돌릴 수 있는 것을 취소라고 부르면 사람이 되돌릴 수 없다고 읽는다.
     *
     * **붙잡아 둔 세션은 죽이지 않는다.** worker-retain 은 사람이 "이 세션을 살려 두어라" 고 말한
     * 것이다. worker-stop·run-pause·run-delete 가 같은 이유로 같은 거절을 하고, 푸는 법도
     * 같다(worker-release).
     *
     * **세우는 것까지 해야 멈춘다.** Dispatch 만 닫으면 빈 자리에 그 회차의 다음 ready Task 가
     * 곧바로 뜨고(JobRun.paused 의 주석), 멈췄다고 말해 놓고 계속 도는 것이 된다.
     */
    case 'runs-stop': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const run = s.runs.find((r) => r.id === id)
      if (!run) return notFound(`unknown run: ${id}`)
      // **A finished Run is left as it is** (e2e 2026-10-01): pausing it turned a converged Run's outcome
      // into `paused`. Its coordinator and idle workers end on their own after the grace (the driving
      // loop, FINISHED_RUN_GRACE_MS), which the refusal says first, since an MCP client has no
      // `run-coordinator-stop`; that command is named for the CLI, to end the coordinator now. `runId`
      // in the body gives the CLI's nextSteps that Run (cliOutput.ts).
      const outcome = outcomeOf(s, id)
      if (outcome !== 'running')
        return {
          status: 409,
          body: {
            error:
              `run ${id} is not running: it has ${outcome}. Its coordinator and idle workers end on their own ` +
              `${FINISHED_RUN_GRACE_MS / 60_000} minutes after the run finished or after a person last typed into them ` +
              `(a scheduled run's at once); to end the coordinator now: astera run-coordinator-stop --run ${id}`,
            runId: id
          }
        }
      const mine = new Set(s.tasks.filter((t) => t.runId === id).map((t) => t.id))
      const open = s.dispatches.filter((d) => !d.outcome && !d.endedAt && mine.has(d.taskId))
      const retained = open.filter((d) => d.retained)
      // **Only the Host's own caller stops over a hold** (remote status design §7.9): stop-all on a Runtime ends
      // everything a person confirmed, which is wider than the hold, and nothing else clears one (`worker-release`
      // skips a held worker). From anyone else `force` is not heard, and the refusal stands.
      const overHold = args.force === true && caller.sessionId === HOST_CALLER
      if (retained.length > 0 && !overHold)
        return conflict(
          `refusing to stop while ${retained.length} dispatch(es) are held by worker-retain; release them first`
        )
      const starting = stillStarting(open, now)
      if (starting) return starting
      if (retained.length > 0) {
        // After the still-starting refusal, so a run that is left for it keeps its holds. The release below reads
        // the hold from the state, so it is written first.
        const held = new Set(retained.map((d) => d.id))
        const current = deps.getState()
        await deps.setState({ ...current, dispatches: current.dispatches.map((d) => (held.has(d.id) ? { ...d, retained: false } : d)) })
      }
      for (const d of open.filter(releases)) await deps.releaseWorker({ dispatchId: d.id })
      const stopped = new Set(open.map((d) => d.id))
      const latest = deps.getState()
      await deps.setState({
        ...latest,
        dispatches: latest.dispatches.map((d) =>
          stopped.has(d.id)
            ? { ...d, workerState: 'stopped' as const, endedAt: now, closedBy: 'stop' as const }
            : d
        ),
        runs: latest.runs.map((r) => (r.id === id ? { ...r, paused: true } : r))
      })
      // **The coordinator is stopped too** (the user's decision after the e2e of 2026-10-01): left
      // running, it kept a stopped Run's session, and with it the Host, alive with no way for an MCP
      // client to end it. The stop is `run-coordinator-stop`'s own (retireCoordinator): the slot is
      // kept, marked pending, until the exit release confirms it, and the driving loop resends it.
      const coordinator = deps.getState().runs.find((r) => r.id === id)?.coordinatorSessionId
      if (coordinator !== undefined) await retireCoordinator(id, coordinator, 'the run was stopped', true)
      return okBody({ runId: id, stopped: open.length, paused: true, coordinatorStopped: coordinator !== undefined } satisfies StopResult)
    }
    /** 세워 둔 회차를 다시 돌게 한다. **`runs stop` 이 만든 상태를 푸는 유일한 길이다** —
     *  기존 `run-resume` 은 예약(계획)의 것만 걷고 예약이 아닌 Job 을 거절한다. 되돌릴 수 있다는
     *  것이 `stop` 이라는 이름의 근거이므로, 푸는 길이 없으면 그 이름이 거짓이 된다. */
    case 'runs-resume': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      // **A stopped coordinator still in its slot is waited for** (review fix round 1, I2). For the exit
      // release's window after `runs stop`, the slot still names the stopped session; resuming then
      // dropped its pending mark and started nothing, and once that session went the Run ran with no
      // coordinator. So a paused Run of a coordinator Job whose stop is still pending waits, bounded, for
      // the slot to empty, and a slot still named after that is a 409 that changes nothing.
      let base = s
      const entry = base.runs.find((r) => r.id === id)
      if (
        entry?.paused === true &&
        entry.coordinatorStopPending !== undefined &&
        entry.coordinatorSessionId !== undefined &&
        appCoordinatorOf(jobOf(base, entry)) !== undefined &&
        deps.startCoordinator
      ) {
        const stopping = entry.coordinatorSessionId
        const waited = await pollUntil(
          () => (deps.getState().runs.find((r) => r.id === id)?.coordinatorSessionId === stopping ? null : true),
          deps.resumeStopWaitMs ?? RESUME_STOP_WAIT_MS
        )
        if (!('value' in waited))
          return coded(409, `run ${id}: the coordinator is still stopping; try again in a moment`, 'BUSY')
        base = deps.getState()
      }
      // Answered with the view `runs get` gives (derived fields included); refusals are commit's.
      const resumed = resumeRun(base, id, now)
      const reply = await commit(resumed)
      if (!resumed.ok || reply.status !== 200) return reply
      // **A Run `runs stop` paused gets its coordinator back** (the user's decision, 2026-10-01): the
      // stop ended it, and without one nothing drives a coordinator Job's Run. The same guard and the
      // same hand-over as the ▶ on a Run row (`run-start` given a run id); the new coordinator's TAKE
      // STOCK section covers joining part-way. A slot that still names a coordinator whose stop is not
      // pending (a hand-edited file) is left as it is. A Job with no coordinator Astera starts (an account
      // or an agent), or a Run that was not paused, resumes as it always did.
      const after = deps.getState()
      const run = after.runs.find((r) => r.id === id)
      const job = run && jobOf(after, run)
      const coord = appCoordinatorOf(job)
      if (
        base.runs.find((r) => r.id === id)?.paused === true &&
        run &&
        job &&
        coord &&
        deps.startCoordinator &&
        run.coordinatorSessionId === undefined &&
        run.paused !== true &&
        outcomeOf(after, id) === 'running'
      ) {
        const handed = await handToCoordinator(after, job, run, coord, true)
        if (handed.status < 200 || handed.status >= 300)
          return { status: handed.status, body: { ...(handed.body as object), runId: id } }
        const handedState = deps.getState()
        const withCoordinator = handedState.runs.find((r) => r.id === id)
        if (withCoordinator) return okBody(runView(handedState, withCoordinator))
      }
      return okBody(runView(resumed.state, resumed.value))
    }
    case 'runs-get': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const run = s.runs.find((r) => r.id === id)
      if (!run) return notFound(`unknown run: ${id}`)
      // How many of its Tasks wait on a person's approval (waitingForApprovalIn); left out at none.
      const tasks = new Set(s.tasks.filter((t) => t.runId === run.id).map((t) => t.id))
      const mine = s.dispatches.filter((d) => tasks.has(d.taskId))
      const waiting = await waitingForApprovalIn(deps, mine)
      const waitingTasks = new Set(mine.filter((d) => waiting.has(d.id)).map((d) => d.taskId)).size
      // The tokens its Tasks' sessions spent, and its coordinator's apart (observe mode design §10); left out when unknown
      const tokens = deps.spentTokens ? runTokensOf(s, run.id, deps.spentTokens()) : {}
      // What its external agents reported, apart from both (universal agents Task 21c); left out when none did
      const external = externalUsageOf(s, run.id)
      // Which of its sessions wait on their own screen for a person (headless runtime design §4); left out at none
      const blocked = blockedMarksOf(s, run.id, deps.blockedSessions?.() ?? NO_BLOCKS)
      return okBody({
        ...runView(s, run),
        ...(waitingTasks > 0 ? { waitingForApproval: waitingTasks } : {}),
        ...(blocked.length > 0 ? { blocked } : {}),
        ...tokens,
        ...(external ? { externalUsage: external } : {})
      })
    }
    // A finished Run's report, the Host's snapshot stored on the Run (run report design C9, C12). Null for one that
    // finished before reports. For a person in the app or at their own shell: an agent is refused, as it is for the other
    // person-only reads.
    case 'runs-report': {
      if (agentCaller(caller))
        return denied(
          caller.role === 'controller'
            ? withUnsaidNote(caller, `runs report is for a person: read it in your own Astera or shell, not from ${REMOTE_AGENT}`)
            : 'runs report is for a person: read it in the app or from your own shell, not from an agent session'
        )
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const run = s.runs.find((r) => r.id === id)
      if (!run) return notFound(`unknown run: ${id}`)
      const comment = run.githubState?.reportComment
      return okBody({ runId: run.id, report: run.report ?? null, ...(comment ? { comment } : {}) })
    }
    /**
     * One long poll of `astera runs follow` (CLI spec §22). **The client loops; this answers once.**
     *
     * It answers as soon as the run has more timeline events than the caller says it has seen
     * (`seen`), or has reached an ending of `runs wait` (`waitEndingFor`, the same body), or when its
     * window (`waitMs`) passes with neither. The events are the Jobs view's own (timeline.ts), counted
     * with `eventCountFor`, the count the sidebar push already uses to notice a new one; when there are
     * more, all of them come back, in order, and the client prints the ones it has not printed. So
     * nothing depends on the events' times being in the order they were written.
     *
     * **It never writes.** A client that goes away (Ctrl+C) leaves a poll that ends at its window and
     * an answer nobody reads; the run is not touched. A run deleted while followed is a 404.
     */
    case 'runs-follow': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      if (!s.runs.some((r) => r.id === id)) return notFound(`unknown run: ${id}`)
      const seen = typeof args.seen === 'number' && args.seen >= 0 ? args.seen : 0
      const waitMs =
        typeof args.waitMs === 'number' && args.waitMs >= 0 ? Math.min(args.waitMs, FOLLOW_WINDOW_MAX_MS) : FOLLOW_WINDOW_MS
      /** The journal's rows (J7). A read that throws costs them, never the follow (P10). */
      const journalRows = (cur: OrchState): JobEvent[] => {
        try {
          return deps.journalTimeline?.(id, cur) ?? []
        } catch (err) {
          deps.log?.(`runs-follow: the journal rows of ${id} could not be read: ${String(err)}`)
          return []
        }
      }
      type Seen = { gone: true } | { cur: OrchState; extra: JobEvent[]; count: number; ending: WaitEnding | null }
      // The Run's own events counted once per state object (audit OR-6): the probe runs every 50 ms and the state
      // changes only at a commit. The journal's rows and the ending (it reads the clock) are asked each time.
      const ownEvents = lastByState((cur: OrchState) => eventCountFor(cur, id))
      const look = (): Seen => {
        const cur = deps.getState()
        if (!cur.runs.some((r) => r.id === id)) return { gone: true }
        const extra = journalRows(cur)
        return { cur, extra, count: ownEvents(cur) + extra.length, ending: waitEndingFor(cur, id, deps.now?.() ?? new Date().toISOString(), deps.blockedSessions?.() ?? NO_BLOCKS) }
      }
      const waited = await pollUntil(() => {
        const l = look()
        return 'gone' in l || l.ending !== null || l.count > seen ? l : null
      }, waitMs)
      const at = 'value' in waited ? waited.value : look()
      if ('gone' in at) return notFound(`unknown run: ${id} (it was deleted)`)
      const run = at.cur.runs.find((r) => r.id === id)!
      return okBody({
        runId: id,
        jobId: run.jobId,
        count: at.count,
        progress: progressOf(at.cur, id),
        events: at.count > seen ? timelineWith(at.cur, id, () => false, at.extra) : [],
        ending: at.ending
      })
    }
    // **Each Task's completion checks, read and never run** (CLI spec §20: no new validation engine).
    // runChecks.ts reads `Task.checks`, the review Dispatches and `Task.reviewIssues`; publicFor
    // (packages/client/src/shape.ts) keeps the public fields of every layer of the answer.
    case 'runs-checks': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const checks = checksForRun(s, id)
      return checks ? okBody(checks) : notFound(`unknown run: ${id}`)
    }
    // **Where each Task stands in completion, read and never run** (MCP design §3). Not public: the
    // MCP get_completion tool reads it; the CLI's `runs checks` stays the public view of the same run.
    // **A Run's changed files from git, beside what its workers said** (remote runtime design Phase 10, D10.1): the
    // first of `rangesFor`'s ranges git answers. `unavailable` says why there is no git list: no range was recorded
    // (the work predates Phase 10), or git could not read any of them (the folder and the commits are gone).
    // Phase 3 Part 4: `dispatchId` reads one attempt's own range and is echoed, so a caller can tell a Host that did not
    // know it; `ranges` names the range each part was read over; `attribution: true` adds who changed each file.
    case 'runs-changed-files': {
      const asked = str(args.runId) ?? str(args.id)
      if (!asked) return bad('--id is required: the run whose changed files to read')
      // A Job id reads its latest Run, as runs-completion does: the Run detail names a Run by its Job.
      const runId = resolveRunId(s, asked) ?? asked
      const outOfScope = runScopeRefusal(s, caller, runId)
      if (outOfScope) return outOfScope
      const scoped = changesScope(s, runId, args)
      if ('status' in scoped) return scoped
      const { found, taskId, dispatchId } = scoped
      if (!deps.changes) return conflict('changed files are read where the run lives, and this caller cannot read git there')
      const head = { runId, ...(taskId ? { taskId } : {}), ...(dispatchId ? { dispatchId } : {}), reported: found.reported }
      if (found.parts.length === 0) return okBody({ ...head, git: null, unavailable: 'not-recorded' })
      const got = await collectChanges(found.parts, deps.changes.read)
      if (!got.read) return okBody({ ...head, git: null, unavailable: 'git-failed' })
      const files = got.files.map((f) => f.file)
      const ranges = got.used.map((u) => ({ ...(u.taskId !== undefined && dispatchId === undefined && taskId === undefined ? { taskId: u.taskId } : {}), base: u.range.base, head: u.range.head }))
      const isAncestor = deps.changes.isAncestor
      const attribution =
        args.attribution === true && isAncestor
          ? await attributeChangedFiles(s, { runId, ...(taskId ? { taskId } : {}), ...(dispatchId ? { dispatchId } : {}), files, now }, {
              read: deps.changes.read,
              isAncestor,
              ...(deps.auditWrites ? { auditWrites: deps.auditWrites } : {})
            })
          : undefined
      return okBody({ ...head, git: { files, live: got.live, total: got.total }, ranges, ...(attribution ? { attribution } : {}) })
    }
    // **One file's diff, by the id `runs-changed-files` gave it, never a path** (§4.8): the same list is read again and
    // the id looked up in it, so a caller can only ever see a file that range changed, read in the range it came from.
    case 'runs-diff': {
      const asked = str(args.runId) ?? str(args.id)
      if (!asked) return bad('--id is required: the run the file changed in')
      const runId = resolveRunId(s, asked) ?? asked
      const fileId = str(args.fileId) ?? str(args.file)
      if (!fileId) return bad('--file is required: a file id from runs-changed-files')
      const outOfScope = runScopeRefusal(s, caller, runId)
      if (outOfScope) return outOfScope
      const scoped = changesScope(s, runId, args)
      if ('status' in scoped) return scoped
      const { found, taskId: scopeTask } = scoped
      if (!deps.changes) return conflict('diffs are read where the run lives, and this caller cannot read git there')
      if (found.parts.length === 0) return notFound(`run ${runId} has no recorded git range`)
      const got = await collectChanges(found.parts, deps.changes.read)
      if (!got.read) return conflict(`git could not read the changes of run ${runId}`)
      const hit = got.files.find((f) => f.file.id === fileId)
      if (!hit) return notFound(`no changed file ${fileId} in run ${runId}; read runs-changed-files again`)
      const { taskId: _part, ...asGit } = hit.file
      const d = await deps.changes.diff(hit.range.repo, hit.range.base, hit.range.head, { ...asGit, id: hit.file.id.split('~')[0] })
      if (!d) return conflict(`git could not produce the diff of ${hit.file.path}`)
      // Phase 3 Part 4: the range the diff is of, and with `findings: true` the file's review findings placed on it
      const range = { base: hit.range.base, head: hit.range.head }
      if (args.findings !== true) return okBody({ file: hit.file, ...d, range })
      const taskIds = hit.file.taskId !== undefined ? [hit.file.taskId] : scopeTask !== undefined ? [scopeTask] : s.tasks.filter((t) => t.runId === runId).map((t) => t.id)
      const findings = diffFindings(s, { taskIds, path: hit.file.path, repo: hit.range.repo, head: hit.range.head, diff: d.diff, truncated: d.truncated })
      return okBody({ file: hit.file, ...d, range, findings })
    }
    case 'runs-completion': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const completion = completionForRun(s, id)
      return completion ? okBody(completion) : notFound(`unknown run: ${id}`)
    }
    // **계획을 낸다, 회차가 아니라.** 공개 표면의 `jobs list` 가 뜻하는 것이 계획이고, 회차는
    // `runs list` 의 것이다(공개 CLI 설계 §5). 옛 `run-list` 는 한 배열밖에 없어서 둘을 함께 냈다.
    //
    // **Two filters (CLI spec §16), both judged here and never in the parser.** `--status` is the state
    // word of the `--human` table (JOB_STATES). `--project` takes a folder and finds its project the way
    // `projects find` does, exactly and with `isSamePath`, so a folder no project is registered for is
    // that command's 404 rather than an empty list that reads as "that project has no Jobs".
    case 'jobs-list': {
      const status = enumFilter('status', args.status, JOB_STATES)
      if ('error' in status) return bad(status.error)
      let jobs = s.jobs
      const inProject = projectFilter(s, args.project)
      if ('error' in inProject) return inProject.error
      if (inProject.project) {
        const project = inProject.project
        jobs = jobs.filter((j) => jobInProject(s, j, project))
      }
      // A scheduled Job that waits on an archived profile says which (lifecycle design §5)
      const archived = await archivedNamesOf(deps, s, jobs)
      const views = jobs.map((j): Record<string, unknown> => jobForCaller(caller, { ...jobView(s, j, latestRunOf(s, j)), ...(archived.has(j.id) ? { archivedProfiles: archived.get(j.id) } : {}) }))
      return okBody(status.value === undefined ? views : views.filter((v) => jobStateOf(v) === status.value))
    }
    // 코디네이터가 --validate 에 넣을 id 를 알아야 한다. 상태를 바꾸지 않으므로 COORDINATOR_ONLY
    // 가 아니다 — 워커도 자기가 무엇으로 검증될지 볼 수 있어야 한다.
    case 'run-configs': {
      if (!deps.listRunConfigs) return okBody([])
      const run = latestRun(s)
      const job = run && jobOf(s, run)
      if (!job) return bad(`no run exists`)
      return okBody(await deps.listRunConfigs(job.cwd))
    }
    // **공개 이름은 계획을 지목한다**(phase D). 위의 `run-configs` 는 "가장 최근 회차" 의 것이라, 셸에서
    // 치는 사람에게는 남의 계획의 목록일 수 있다 — task-create 의 기본값을 tasks add 가 내주지 않은
    // 것과 같은 이유다. 회차 id 는 받지 않는다(tasks add --job 과 같은 규칙).
    case 'run-configs-list': {
      if (args.job === undefined) return bad('--job is required')
      const id = str(args.job)
      if (id === null) return bad('--job needs a value: the Job id')
      const job = s.jobs.find((j) => j.id === id)
      if (!job) return notFound(`unknown job: ${id}`)
      if (!deps.listRunConfigs) return okBody([])
      return okBody(await deps.listRunConfigs(job.cwd))
    }
    // **id 는 계획일 수도 회차일 수도 있다.** 사람은 목록에서 본 Job 의 id 를 주고, 코디네이터는
    // 자기가 받은 회차의 id 를 준다. 어느 쪽이든 돌려주는 것은 계획이다 — 코디네이터가 여기서
    // 읽는 것(동시 실행 한도, 수렴 정책)이 전부 계획의 칸이기 때문이다(가이드 4·8절).
    //
    // 회차를 지목했으면 그 회차를, 아니면 가장 최근 회차를 `run` 에 접어 싣는다. 두 단계를 평소에는
    // 안 보이게 한다는 설계 §5 의 접기가 이 자리다.
    case 'jobs-get': {
      const id = str(args.id)
      const named = s.runs.find((r) => r.id === id)
      const job = s.jobs.find((j) => j.id === id) ?? (named && jobOf(s, named))
      if (!job) return notFound(`unknown job or run: ${String(id)}`)
      const run = named ?? latestRunOf(s, job)
      // **파생값은 접어 실은 그 회차의 것이다.** 회차를 지목해 물었는데 계획의 숫자가 다른
      // 회차를 말하면 한 응답 안에서 두 가지를 말하는 셈이 된다.
      // A scheduled Job that waits on an archived profile says which, as `jobs list` does (lifecycle design §5)
      const archived = (await archivedNamesOf(deps, s, [job])).get(job.id)
      return okBody(jobForCaller(caller, { ...jobView(s, job, run), ...(archived ? { archivedProfiles: archived } : {}), ...(run ? { run: runView(s, run) } : {}) }))
    }
    // 사람이 사이드바에서 Run 을 물러나게 한다. **되돌릴 수 없다.**
    //
    // 자동 정리는 이미 있지만(store.ts 의 TTL: 모든 Task 가 terminal 인 Run 이 30일 지나면 버린다)
    // 그것이 손대지 못하는 것이 있다 — **끝나지 않은 Run 은 영원히 남는다.** 중단한 작업, 실패한
    // 실험, 워커가 죽어 dispatched 에 멈춘 Task 가 그렇다. 이 명령이 메우는 자리가 정확히 그것이다.
    //
    // 지우는 방법은 deleteRuns(core/orchestration/state.ts)가 안다 — TTL prune 과 **같은 함수**다.
    //
    // 워크트리 폴더는 `removeWorktrees` 로 고른 때만 지운다(앱의 삭제 창 체크, `runs delete` 의 기본값).
    // 커밋되지 않은 변경이 있거나 확인하지 못한 폴더는 남기고(worktreesKept), 머지되지 않은 커밋을 가진
    // 브랜치는 git 이 지우지 않으므로 남는다(branchesKept). 그 밖의 브랜치는 폴더와 함께 지워진다.
    case 'run-delete': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      // **id 는 Job 일 수도 회차일 수도 있다.** 사이드바의 Job 줄은 Job 의 id 를 보내고(계획째
      // 지운다), 펼쳐진 회차 줄은 그 회차의 id 를 보낸다(기록 하나를 버린다). 정의는 Job 에 있으므로
      // 회차 하나를 지워도 다음 회차가 베낄 것이 남는다.
      const job = s.jobs.find((j) => j.id === id)
      const run = s.runs.find((r) => r.id === id)
      if (!job && !run) return notFound(`unknown job or run: ${String(id)}`)
      const doomed = job
        ? new Set(s.runs.filter((r) => r.jobId === job.id).map((r) => r.id))
        : new Set([id])
      // 도는 워커가 있으면 거절한다 — reset 이 같은 판정을 한다. 삭제는 되돌릴 수 없으므로 도는
      // 상태에서 다룰 것을 하나 더 만들지 않는다. 세션을 죽이는 일까지 이 명령이 하게 하면, 커밋
      // 안 된 작업을 워크트리에 남긴 워커가 조용히 사라진다.
      const open = s.dispatches.filter((d) => {
        if (d.outcome || d.endedAt) return false
        const runId = s.tasks.find((t) => t.id === d.taskId)?.runId
        return runId !== undefined && doomed.has(runId)
      })
      if (open.length > 0) {
        // **예약 템플릿만 스스로 정리한다.** 평범한 Run 에서는 "먼저 워커를 멈춰라"가 지킬 수 있는
        // 요구다 — 멈추면 다시 뜨지 않는다. 템플릿에서는 그것이 **충족될 수 없는 요구**다: 멈춘
        // 자리에 다음 발화가 또 워커를 띄우므로, 사람은 예약을 영원히 지울 수 없다(실제로 그렇게
        // 보고됐다). 그 고리를 끊는 자리가 여기다. 비대칭에는 이 이유가 있고, 그래서 자식 회차를
        // 직접 지울 때는 아래 옛 거절이 그대로 남는다.
        // 예약 Job 만 스스로 정리한다(아래 주석). 회차 하나를 지우는 것은 옛 거절이 그대로다.
        if (!job?.schedule)
          return conflict(
            `refusing to delete while ${open.length} dispatch(es) are open; stop them first`
          )
        // **붙잡아 둔 세션은 죽이지 않는다.** worker-retain 은 사람이 "이 세션을 살려 둬라"고 말한
        // 것이고, coordinator.releaseWorker 는 그것을 건너뛴다 — 그러면 기록만 지워져 그 세션이
        // 고아가 된다(worker-stop 이 같은 이유로 409 를 낸다). 이 거절은 풀 수 있다: worker-release
        // 로 붙잡음을 놓으면 된다.
        const retained = open.filter((d) => d.retained)
        if (retained.length > 0)
          return conflict(
            `refusing to delete while ${retained.length} dispatch(es) are held by worker-retain; release them first`
          )
        const starting = stillStarting(open, now)
        if (starting) return starting
        // 순차로 닫는다. releaseWorker 는 세션을 죽이는 부수 효과이고 상태를 쓰지 않는다 — 상태에서
        // 사라지는 것은 아래 deleteRuns 가 한꺼번에 한다.
        for (const d of open.filter(releases)) await deps.releaseWorker({ dispatchId: d.id })
      }
      // **병합이 먼저다.** 사람이 병합을 골랐는데 실패한 뒤 지우면 워커의 일이 워크트리 브랜치에
      // 갇힌 채 그 브랜치까지 사라진다 — 그래서 실패하면 아무것도 지우지 않고 이유를 돌려준다.
      // 순서도 이래야 한다: 폴더를 먼저 지우면 합칠 대상이 없어진다.
      //
      // **doomed 전체를 본다, id 하나가 아니라.** 예약 템플릿을 지우면 회차까지 함께 사라지고
      // (doomed), 워크트리를 쓴 것은 **회차들**이다 — 템플릿 자신은 한 번도 돌지 않으므로 폴더가
      // 없다. id 만 보면 그 목록이 비어서 병합도 폴더 삭제도 조용히 건너뛰어지고, 회차마다 하나씩
      // 쌓인 폴더가 그대로 남는다(그렇게 보고됐다).
      const worktrees = [...doomed].flatMap((r) => runWorktrees(s, r))
      // **병합이 센 사실을 버리지 않는다.** 병합은 커밋만 옮기므로 커밋되지 않은 변경은 원본 폴더에만
      // 남는다. 그 폴더를 --force 로 지우면 그 변경도 조용히 사라진다. 그래서 변경이 남은 폴더와
      // 상태를 확인하지 못한 폴더는 지우지 않고(worktreesKept) 그 수와 경로를 응답에 싣는다.
      // 이 명령에는 그것을 넘어서 지우라는 force 플래그가 없다 — 지우려면 사람이 그 폴더를 보고
      // 워크트리 패널에서 지운다.
      const branches = [...doomed].flatMap((r) => resultBranches(s, r))
      const merging = [...doomed].flatMap((r) => mergedEnds(s, r))
      const redone = args.merge === true ? saidRedone(deps, id, [...branches, ...worktrees], merging) : {}
      const cwd = job?.cwd ?? (run && jobOf(s, run)?.cwd)
      let mergeFacts: { uncommitted: number; unchecked: string[]; dirty: string[]; notMerged: string[] } | null = null
      if (args.merge === true && merging.length > 0) {
        if (!deps.mergeWorktrees) return bad('merging is not available in this build')
        if (cwd === undefined) return bad(`no project folder for ${String(id)}`)
        const merged = await deps.mergeWorktrees(cwd, merging)
        if (!merged.ok) return mergeRefused(s, merged)
        mergeFacts = {
          uncommitted: merged.uncommitted ?? 0,
          unchecked: merged.unchecked ?? [],
          dirty: merged.dirty ?? [],
          notMerged: merged.notMerged ?? []
        }
      }
      // 합치지 못한 폴더(닿지 못했다)도 남긴다 — 그 폴더에 무엇이 있는지 아무도 보지 못했다.
      const keep = new Set([
        ...(mergeFacts?.dirty ?? []),
        ...(mergeFacts?.unchecked ?? []),
        ...(mergeFacts?.notMerged ?? [])
      ])
      const toRemove = worktrees.filter((p) => !keep.has(p))
      // 백업은 지우기 전에. reset 과 같은 관례이고 같은 이유다 — 되돌릴 수 없는 삭제에 .bak 하나는
      // 값이 싸다. 실패해도 삭제를 막지 않는다(deps.backup 이 스스로 접는다).
      if (deps.backup) await deps.backup()
      // 폴더 삭제는 상태를 지우기 전에 한다 — 지운 뒤에는 어느 워크트리였는지 상태에서 읽을 수 없다.
      // 실패한 경로는 응답에 실어 보낸다: 삭제 자체를 막을 이유는 없고(기록을 지우는 것과 폴더를
      // 지우는 것은 다른 일이다) 사람이 남은 것을 알아야 한다.
      //
      // **--merge 없이도 같은 규칙이다.** 지우는 쪽(removeWorktrees)이 폴더마다 status 를 읽어,
      // 커밋되지 않은 변경이 있거나 확인하지 못한 폴더는 남기고 그 사실을 돌려준다. 그 폴더는
      // `worktreesFailed` 가 아니라 `worktreesKept` 로 싣는다 — 실패가 아니라 이유가 있어 남긴 것이다.
      let worktreesFailed: string[] = []
      let removeFacts: { uncommitted?: number; dirty: string[]; unchecked: string[]; branchesKept: string[] } | null = null
      // **세 조건이 모두 참이어야 폴더가 지워진다.** 어느 하나가 거짓이면 조용히 아무 일도 일어나지
      // 않고, 사용자에게는 "체크했는데 폴더가 남았다"로 보인다 — 실제로 그렇게 보고됐고, 그때 로그에
      // 아무 흔적이 없어서 어느 조건이 걸렸는지 알 수 없었다. reapWorktree 는 자기 결과를 남기지만
      // 그것은 불린 뒤의 이야기다. 여기서 한 줄을 남기면 그 물음이 로그로 답해진다.
      const results = branches.length > 0 && cwd !== undefined ? { repo: cwd, branches } : undefined
      if (args.removeWorktrees === true && (toRemove.length > 0 || results) && deps.removeWorktrees) {
        const r = await (results ? deps.removeWorktrees(toRemove, results) : deps.removeWorktrees(toRemove))
        removeFacts = { uncommitted: r.uncommitted, dirty: r.dirty ?? [], unchecked: r.unchecked ?? [], branchesKept: r.branchesKept ?? [] }
        const keptHere = new Set([...removeFacts.dirty, ...removeFacts.unchecked])
        for (const p of keptHere) keep.add(p)
        worktreesFailed = r.failed.filter((p) => !keptHere.has(p))
      } else if (args.removeWorktrees === true && keep.size === 0)
        deps.log?.(
          `run-delete ${id}: asked to remove worktrees but did not — ` +
            `worktrees=${worktrees.length} wired=${deps.removeWorktrees !== undefined}`
        )
      const worktreesKept = worktrees.filter((p) => keep.has(p))
      if (args.removeWorktrees === true && worktreesKept.length > 0)
        deps.log?.(
          `run-delete ${id}: kept ${worktreesKept.length} worktree(s) with uncommitted or unchecked changes: ` +
            worktreesKept.join(', ')
        )
      // 센 사실. 병합이 셌거나 지우는 쪽이 셌을 때만 싣는다 — 아무도 세지 않았으면 0 이 아니라 모른다.
      const counted = mergeFacts !== null || removeFacts?.uncommitted !== undefined
      const uncommitted = (mergeFacts?.uncommitted ?? 0) + (removeFacts?.uncommitted ?? 0)
      const uncommittedUnchecked = [...(mergeFacts?.unchecked ?? []), ...(removeFacts?.unchecked ?? [])]
      const before = s.tasks.filter((t) => t.runId !== undefined && doomed.has(t.runId)).length
      // Job 을 지목했으면 계획째, 회차를 지목했으면 그 기록만.
      await deps.setState(
        job ? deleteJobs(deps.getState(), new Set([job.id])) : deleteRuns(deps.getState(), doomed)
      )
      return okBody({
        deleted: id,
        tasks: before,
        ...(worktreesFailed.length > 0 ? { worktreesFailed } : {}),
        // run-merge 와 같은 이름이다. 병합했거나 지우는 쪽이 셌을 때만 싣는다 — 아니면 센 적이 없다
        ...(counted ? { uncommitted } : {}),
        ...(uncommittedUnchecked.length > 0 ? { uncommittedUnchecked } : {}),
        ...(mergeFacts && mergeFacts.notMerged.length > 0 ? { notMerged: mergeFacts.notMerged } : {}),
        ...redone,
        ...(args.removeWorktrees === true && worktreesKept.length > 0 ? { worktreesKept } : {}),
        // Branches git kept with their folders gone, their commits never merged (headless runtime design §7)
        ...(removeFacts && removeFacts.branchesKept.length > 0 ? { branchesKept: removeFacts.branchesKept } : {})
      })
    }
    // What deleting a Job or Run takes besides its record: the renders kept when its work folders were removed (Mobile M3d
    // design §2.3). A question of its own and not a flag on the delete: an Astera without it would delete.
    case 'runs-kept': {
      if (agentCaller(caller)) return denied('what a Run keeps is told to the person who may delete it')
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const next = s.jobs.some((j) => j.id === id) ? deleteJobs(s, new Set([id])) : s.runs.some((r) => r.id === id) ? deleteRuns(s, new Set([id])) : null
      if (!next) return notFound(`unknown job or run: ${id}`)
      if (!deps.resultFiles) return conflict('kept files are counted where the run lives, and this caller cannot read files there')
      return okBody(await deps.resultFiles.kept(foldersLetGo(s, next)))
    }
    // `astera runs delete` (headless runtime design §7): a person's run-delete, from their shell or a paired machine. The
    // clean folders go unless --keep-folders; --merge merges first. An agent never deletes a Run this way.
    case 'runs-delete': {
      if (agentCaller(caller))
        return denied(
          caller.role === 'controller'
            ? withUnsaidNote(caller, `runs delete is for a person: run it in your own Astera or shell, not from ${REMOTE_AGENT}`)
            : 'runs delete is for a person: run it in the app or from your own shell, not from an agent session'
        )
      return handleCommand(deps, caller, 'run-delete', {
        id: args.id,
        ...(args.merge === true ? { merge: true } : {}),
        removeWorktrees: args.keepFolders !== true
      })
    }
    // 사람이 '실행' 을 눌렀거나, Run 줄의 ▶ 로 사라진 코디네이터를 다시 띄운다. 부르는 것은 UI 와
    // `jobs run` 이다.
    case 'run-start': {
      const id = str(args.run)
      if (!id) return bad('--run is required')
      // **회차 id 는 그 회차 줄의 ▶ 다**(App.tsx 의 restartCoordinator). 펼쳐진 줄은 회차의 id 를
      // 싣는다(view.ts 의 rowFor): 예약 Job 의 회차와, 회차가 둘 이상인 Job 의 회차가 그렇다. 뜻은
      // "이 회차에 관리자가 있게 하라" 하나이고, 계획의 게이트는 건드리지 않는다. 한때 이 명령은
      // Job id 만 받아 그 줄의 ▶ 가 언제나 404 로 끝났다.
      const namedRun = s.runs.find((r) => r.id === id)
      if (heldByOlderApp(deps, namedRun ? jobOf(s, namedRun) : s.jobs.find((j) => j.id === id))) return conflict(OLDER_APP)
      if (namedRun) {
        const runJob = jobOf(s, namedRun)
        if (!runJob) return notFound(`unknown job for run: ${id}`)
        // **A finished Run gets no coordinator** (fix round 1, I3): there is nothing left for one to
        // manage, and starting it spends an account on a session that only reads a closed Run. The view
        // shows no ▶ for it either (view.ts's rowFor). A start in flight is answered the same way, by
        // handToCoordinator (I1). **So does a paused Run**: `runs resume` takes it back, not ▶, and a Run
        // a fire replaced (U4) is paused with its coordinator stopped on purpose. The view shows no ▶ on it.
        if (!coordinatorWanted(deps, s, namedRun, runJob)) return okBody(namedRun)
        return handToCoordinator(s, runJob, namedRun, appCoordinatorOf(runJob)!, true)
      }
      // **그 밖의 id 는 Job 이다.** '실행' 은 계획을 푸는 일이고, 회차는 그 결과로 생긴다.
      const job = s.jobs.find((j) => j.id === id)
      if (!job) return notFound(`unknown job: ${id}`)
      // **Not reachable today.** releaseJob and startJobRun refuse only `unknown job: <id>` — the id
      // this command was given, which the guard above has just found in the same state. Were that
      // guard ever to drift from them, the answer is still "no such id", so they go through
      // `refused` like every other pure-layer refusal here.
      const released = releaseJob(s, id)
      if (!released.ok) return refused(released)
      // 예약 Job 은 여기서 회차를 만들지 않는다 — 발화가 만든다. 게이트만 걷힌다.
      let started = released
      let target = released.state.runs.filter((r) => r.jobId === id).at(-1)
      if (job.schedule === undefined && target === undefined) {
        const first = startJobRun(released.state, id, now)
        if (!first.ok) return refused(first)
        started = { ok: true, state: first.state, value: job }
        target = first.value
      }
      if (target === undefined) return commit(jobResForCaller(caller, started))
      // **코디네이터를 띄울 수 있으면 띄우고, 이 Run 의 운전자를 그에게 넘긴다.** 넘기는 방식이
      // `autoDispatch` 를 끄는 것이다 — 한 Run 에 운전자는 하나이고, 켜 둔 채로 코디네이터를
      // 붙이면 둘이 같은 ready Task 를 두고 경합한다(Run.autoDispatch 의 주석).
      //
      // 계정 지정이 없거나 배선이 이 기능을 주입하지 않으면 옛 동작이다: 앱이 돌리고, 워커의
      // 질문은 앱의 그물이 풀어 준다(core/orchestration/inbox.ts).
      // **예약 Job 을 지목하면 게이트만 걷는다.** 예약의 계획은 스스로 돌지 않는다 — 회차마다 제
      // 코디네이터를 발화가 띄운다(run-spawn 이 handToCoordinator 를 부른다, U1). 여기서 가장 최근
      // 회차에 붙이면 '실행' 한 번이 이미 끝났을 수도 있는 회차에 관리자를 띄운다. 한 회차의 관리자가
      // 사라졌다면 그 회차 줄의 ▶ 가 회차 id 로 이 명령을 부른다(위).
      // **이미 관리자가 있으면 아무것도 하지 않는다.** 이 명령은 사이드바의 '실행' 과 코디네이터를
      // 다시 띄우는 버튼이 함께 쓴다 — 뜻은 "이 Run 에 관리자가 있게 하라" 이고, 두 번 눌러도 두
      // 세션이 뜨지 않아야 한다.
      if (target.coordinatorSessionId) return commit(jobResForCaller(caller, started))
      // A Run that was already there and has finished: the same as its own row's ▶ (I3).
      if (s.runs.some((r) => r.id === target.id) && outcomeOf(s, target.id) !== 'running') return commit(jobResForCaller(caller, started))
      // An account or a registered agent (release step 2), the same way
      const coord = job.schedule ? undefined : appCoordinatorOf(job)
      if (!coord || !deps.startCoordinator) return commit(jobResForCaller(caller, started))
      // Rebased when this call changes nothing on its own (no gate to release, no first Run): the ▶
      // on a Job row restarting its latest Run's coordinator (handToCoordinator's `rebase`).
      return handToCoordinator(started.state, job, target, coord, started.state === s)
    }
    case 'run-pause': {
      const id = str(args.run)
      if (!id) return bad('--run is required')
      // A revoke's pause (remote governance design §8.2): the Host's own, after it revoked the pairing of the controller
      // that made this Job. Anyone else naming one could lock a Job away from every controller and agent.
      let pausedBy: Job['pausedBy']
      if (args.revokedBy !== undefined) {
        if (caller.sessionId !== HOST_CALLER) return bad('revokedBy is the Host’s own, sent when it revokes a pairing')
        const by = args.revokedBy as { clientId?: unknown; name?: unknown } | null
        if (typeof by !== 'object' || by === null || typeof by.clientId !== 'string' || typeof by.name !== 'string')
          return bad('revokedBy takes { clientId, name }')
        pausedBy = { reason: 'controller-revoked', clientId: by.clientId, name: by.name, at: now }
      }
      const target = s.jobs.find((j) => j.id === id)
      if (!target) return notFound(`unknown job: ${id}`)
      // 일시 중지는 예약에만 있다. 보통 Job 에는 멈출 발화가 없고, 그 Job 의 워커를 멈추는 것은
      // worker-stop 이 Dispatch 하나씩 하는 일이다 — 같은 일을 두 이름으로 두지 않는다.
      if (!target.schedule) return conflict(`job ${id} is not scheduled`)
      // 이 Job 의 회차 전부. run-delete 의 doomed 와 같은 집합이다.
      const family = new Set(s.runs.filter((r) => r.jobId === id).map((r) => r.id))
      const open = s.dispatches.filter((d) => {
        if (d.outcome || d.endedAt) return false
        const runId = s.tasks.find((t) => t.id === d.taskId)?.runId
        return runId !== undefined && family.has(runId)
      })
      // **붙잡아 둔 세션은 죽이지 않는다.** worker-retain 은 사람이 "이 세션을 살려 둬라" 고 말한
      // 것이고, worker-stop 과 run-delete 가 같은 이유로 같은 거절을 한다. 이 거절은 풀 수 있다:
      // worker-release 로 붙잡음을 놓으면 된다.
      const retained = open.filter((d) => d.retained)
      if (retained.length > 0)
        return conflict(
          `refusing to pause while ${retained.length} dispatch(es) are held by worker-retain; release them first`
        )
      const starting = stillStarting(open, now)
      if (starting) return starting
      // 세션을 닫는 것은 부수 효과이고 상태를 쓰지 않는다 — 상태에서 닫히는 것은 아래
      // pauseSchedule 이 한꺼번에 한다(run-delete 가 releaseWorker 를 쓰는 순서와 같다).
      const done = new Set<string>()
      for (const d of open.filter(releases)) {
        await deps.releaseWorker({ dispatchId: d.id })
        done.add(d.id)
      }
      // On the state as it is now (audit OR-3): each release waits up to 5 s, and what landed meanwhile (a worker's
      // report, a message, a rolling record) is kept, as runs-stop and run-delete keep it. A worker placed meanwhile
      // is released too, and one retained meanwhile refuses the pause (final review M5); a few rounds at most.
      let latest = deps.getState()
      for (let round = 0; round < 3; round++) {
        if (!latest.jobs.some((j) => j.id === id)) return notFound(`unknown job: ${id}`)
        const fam = new Set(latest.runs.filter((r) => r.jobId === id).map((r) => r.id))
        const nowOpen = latest.dispatches.filter((d) => {
          if (d.outcome || d.endedAt) return false
          const runId = latest.tasks.find((t) => t.id === d.taskId)?.runId
          return runId !== undefined && fam.has(runId)
        })
        if (nowOpen.some((d) => d.retained))
          return conflict(`refusing to pause while a dispatch is held by worker-retain; release it first`)
        const late = nowOpen.filter((d) => !done.has(d.id) && releases(d))
        if (late.length === 0) break
        for (const d of late) {
          await deps.releaseWorker({ dispatchId: d.id })
          done.add(d.id)
        }
        latest = deps.getState()
      }
      const held = pauseSchedule(latest, id, now, pausedBy)
      return commit(held.ok ? { ...held, value: jobForCaller(caller, held.value) } : held)
    }
    case 'run-resume': {
      const id = str(args.run)
      if (!id) return bad('--run is required')
      // **run-start 와 다른 명령이다.** 그쪽은 pendingStart("아직 시작하지 않았다")를 걷고, 이쪽은
      // paused("세워 뒀다")를 걷는다 — 사람에게 다른 버튼이고 다른 상황이다(Run.paused 의 주석).
      // 하나로 겸하게 했더니 세운 뒤에 '실행' 버튼과 '▶' 가 같은 일을 하는 둘로 나란히 떴다.
      return commit(jobResForCaller(caller, resumeSchedule(s, id)))
    }
    // The git range a Run or one attempt worked over (remote runtime design Phase 10), which `runs-changed-files` and
    // `runs-diff` read. **The Host's alone**: anyone else could point a Run's changed files at any commits.
    case 'runs-git-record': {
      if (caller.sessionId !== HOST_CALLER) return denied('runs-git-record is the Host’s own record')
      const runId = str(args.runId)
      const dispatchId = str(args.dispatchId)
      if ((runId === null) === (dispatchId === null)) return bad('runs-git-record takes exactly one of runId and dispatchId')
      const base = str(args.base) ?? undefined
      const head = str(args.head) ?? undefined
      if (base === undefined && head === undefined) return bad('runs-git-record needs a base or a head')
      // Handed to git as a revision later: a commit id and nothing else (Phase 10 review).
      if ([base, head].some((v) => v !== undefined && !/^[0-9a-f]{7,64}$/i.test(v)))
        return bad('runs-git-record takes commit ids: 7 to 64 hex characters')
      const patch = { ...(base !== undefined ? { base } : {}), ...(head !== undefined ? { head } : {}) }
      const r: Res<unknown> = runId !== null ? recordRunGit(s, runId, patch) : recordDispatchGit(s, dispatchId!, patch)
      // Nothing changed: no write, so a recorder that reads the same head twice costs no state version.
      if (r.ok && r.state === s) return okBody(r.value)
      return commit(r)
    }
    // Where each review finding was made (Phase 3 Part 4), which the diff and Problems read. **The Host's alone**: anyone
    // else could move a finding onto another line or call it current.
    case 'tasks-anchors-record': {
      if (caller.sessionId !== HOST_CALLER) return denied('tasks-anchors-record is the Host’s own record')
      const taskId = str(args.task)
      if (!taskId) return bad('tasks-anchors-record takes a task')
      const given = args.anchors
      if (typeof given !== 'object' || given === null || Array.isArray(given)) return bad('tasks-anchors-record takes anchors by finding reference')
      const anchors: Record<string, Omit<FindingAnchor, 'at'>> = {}
      for (const [ref, raw] of Object.entries(given as Record<string, unknown>)) {
        const a = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
        const review = str(a.review)
        const issue = str(a.issue)
        const head = str(a.head)
        const file = str(a.file)
        // Handed to git and compared later: a commit id, a fingerprint, a bounded name and a line number, nothing else
        if (!review || !issue || !head || !/^[0-9a-f]{7,64}$/i.test(head)) return bad(`tasks-anchors-record: ${ref} needs a review, an issue and a head commit id`)
        if (!file || file.length > 1024) return bad(`tasks-anchors-record: ${ref} needs a file name of at most 1024 characters`)
        if (a.line !== undefined && (typeof a.line !== 'number' || !Number.isInteger(a.line) || a.line < 1)) return bad(`tasks-anchors-record: ${ref}'s line is a positive integer`)
        if (a.hunk !== undefined && (typeof a.hunk !== 'string' || !/^[0-9a-f]{8}$/.test(a.hunk))) return bad(`tasks-anchors-record: ${ref}'s hunk is 8 hex characters`)
        anchors[ref] = { review, issue, head, file, ...(a.line !== undefined ? { line: a.line as number } : {}), ...(a.hunk !== undefined ? { hunk: a.hunk as string } : {}) }
      }
      return commit(recordFindingAnchors(s, taskId, anchors, now))
    }
    case 'runs-github-record': {
      if (caller.sessionId !== HOST_CALLER) return denied('runs-github-record is the Host’s own record')
      const runId = str(args.runId)
      if (runId === null) return bad('runs-github-record takes a runId')
      const patch = parseRunGitHubPatch(args.patch)
      if (typeof patch === 'string') return bad(`runs-github-record: ${patch}`)
      const r = recordRunGitHub(s, runId, patch, now)
      // Nothing changed: no write, as runs-git-record does for a head read twice.
      if (r.ok && r.state === s) return okBody(r.value)
      return commit(r)
    }
    case 'runs-reconverge': {
      // GitHub lifecycle §3.5 (G5c): a finished lifecycle Run carried through GitHub again — a new lifecycle Task on the
      // same Run, which the dispatch loop starts as it started the first. A worker never gets here (GITHUB_WRITES).
      const id = str(args.id)
      if (!id) return bad('--id is required')
      // What the record may not know, asked where the Host can (G5c final review M3, M11): the Run's branch still there
      // (a scheduled Run's is reaped when it ends), and the bound pull request still open now — the record can be older
      // than a merge while the Host was down, and carrying again would push the branch GitHub deleted on that merge.
      const known = deps.getState().runs.find((r) => r.id === id)
      let prState: 'open' | 'closed' | 'merged' | undefined
      let baseBranch: string | undefined
      if (known?.worktree !== undefined && deps.github) {
        if (deps.github.worktreeOf && !deps.github.worktreeOf(known.worktree))
          return conflict('This Run’s branch is gone (its worktree was removed), so it cannot be carried through GitHub again')
        const binding = known.githubState?.binding
        const bound = binding ? repoOfBinding(binding) : null
        if (binding && bound) {
          const live = await prByNumber(deps.github.run, known.worktree, bound, binding.number)
          if (!live.ok) return ghRefusal(live)
          if (live.pr && live.pr.state !== 'open') return conflict(`This Run’s pull request is ${live.pr.state}, so there is nothing left to carry`)
          // Open now: a PR reopened since the record said closed is carried again (G6, spec §30)
          if (live.pr) prState = live.pr.state
          baseBranch = live.base
        }
      }
      const r = reconvergeRun(deps.getState(), id, now, { ...(prState ? { prState } : {}), ...(baseBranch !== undefined ? { baseBranch } : {}) })
      if (!r.ok) return r.missing ? notFound(r.error) : conflict(r.error)
      await deps.setState(r.state)
      return okBody({ runId: id, taskId: r.value.id })
    }
    case 'external-work-start': {
      // Phase 5 A1: the dispatch loop's door for a Task an external agent works, as worker-start is for an account's. It
      // opens the Dispatch here and hands it to the external work driver after the commit, as worker-start opens before
      // the session starts. The agent runs in the Run's folder (its worktree, when it has one).
      if (caller.sessionId !== APP_CALLER && caller.sessionId !== HOST_CALLER)
        return denied('external-work-start is the dispatch loop’s own step')
      if (!deps.startExternalWork) return conflict('an external agent is run by the Astera Host or the app, and this caller runs none')
      const id = str(args.task)
      if (!id) return bad('--task is required')
      const latest = deps.getState()
      const task = latest.tasks.find((t) => t.id === id)
      if (!task) return notFound(`unknown task: ${id}`)
      if (task.externalAgentId === undefined) return conflict(`task ${id} is not worked by an external agent`)
      if (task.status !== 'ready') return conflict(`task ${id} is ${task.status}, not ready`)
      // Work that must run in a sandbox never reaches an agent that runs outside it (final review C2)
      if (workSandboxed(latest, task)) return conflict(`task ${id} must run in a sandbox, and an external agent cannot be sandboxed`)
      if (latest.dispatches.some((d) => d.taskId === id && !d.outcome && !d.endedAt)) return conflict(`task ${id} already has an open Dispatch`)
      const run = latest.runs.find((r) => r.id === task.runId)
      if (!run) return conflict(`task ${id} is not in a run`)
      if (pausedForTask(latest, task)) return conflict(`run ${run.id} is paused`)
      // An external agent's work is a Job's work agent like any other: it waits at the Runtime's gate
      const waits = heldBack(gateFigures, latest)
      if (waits) return waits
      const cwd = runRootOf(run, latest.jobs.find((j) => j.id === run.jobId))
      const sessionId = `${EXTERNAL_REVIEW_SESSION_PREFIX}work-${randomBytes(4).toString('hex')}`
      const opened = openDispatch(latest, { taskId: id, provider: 'claude', accountId: '', sessionId, cwd, specPath: '' }, now)
      if (!opened.ok) return refused(opened)
      const dispatchId = opened.value.id
      const externalAgent = { id: task.externalAgentId, name: '' }
      await deps.setState({ ...opened.state, dispatches: opened.state.dispatches.map((d) => (d.id === dispatchId ? { ...d, externalAgent } : d)) })
      deps.startExternalWork({ dispatchId })
      return okBody({ dispatchId, cwd })
    }
    case 'remote-work-start': {
      // several-remotes design §11: the dispatch loop's door for a Task another computer works. `base`: the commit it starts
      // from, which the loop had git make. The computer's own gate decides whether there is room for it, so this one's does not
      if (caller.sessionId !== APP_CALLER && caller.sessionId !== HOST_CALLER) return denied('remote-work-start is the dispatch loop’s own step')
      if (!deps.startRemoteWork) return conflict('the Astera Host starts work on another computer, and this process is not it')
      const id = str(args.task)
      const base = str(args.base)
      const computer = str(args.computer)
      if (!id || !base || !computer) return bad('--task, --base and --computer are required')
      const latest = deps.getState()
      const task = latest.tasks.find((t) => t.id === id)
      if (!task) return notFound(`unknown task: ${id}`)
      if (!task.placement) return conflict(`task ${id} is not for another computer`)
      if (task.status !== 'ready') return conflict(`task ${id} is ${task.status}, not ready`)
      if (workSandboxed(latest, task)) return conflict(`task ${id} must run in a sandbox, which another computer does not give it`)
      if (latest.dispatches.some((d) => d.taskId === id && !d.outcome && !d.endedAt)) return conflict(`task ${id} already has an open Dispatch`)
      const run = latest.runs.find((r) => r.id === task.runId)
      const job = run && jobOf(latest, run)
      if (!run || !job) return conflict(`task ${id} is not in a run`)
      // The commit was made after the loop chose this Task: a person may have stopped the Run since
      if (pausedForTask(latest, task)) return conflict(`run ${run.id} is paused`)
      const { runtimeId } = task.placement
      if (!job.computers?.remotes.some((c) => c.runtimeId === runtimeId)) return conflict(`${computer} is not one of the computers of job ${job.id}`)
      const cwd = runRootOf(run, job)
      const sessionId = `${REMOTE_SESSION_PREFIX}${randomBytes(4).toString('hex')}`
      const opened = openDispatch(latest, { taskId: id, provider: task.placement.provider ?? 'claude', accountId: '', sessionId, cwd, specPath: '' }, now)
      if (!opened.ok) return refused(opened)
      const dispatchId = opened.value.id
      const remote: RemoteWork = { key: `plc_${randomBytes(16).toString('hex')}`, runtimeId, computer, base, phase: 'sending' }
      await deps.setState({ ...opened.state, dispatches: opened.state.dispatches.map((d) => (d.id === dispatchId ? { ...d, remote } : d)) })
      deps.startRemoteWork({ dispatchId })
      return okBody({ dispatchId, computer })
    }
    case 'lifecycle-start': {
      // The dispatch loop's own step (GitHub lifecycle §3.3), after it folded every Task worktree into the Run root: a
      // caller that skipped the folding would check, push and review a branch missing some Task's work.
      if (caller.sessionId !== APP_CALLER && caller.sessionId !== HOST_CALLER)
        return denied('lifecycle-start is the dispatch loop’s own step')
      const id = str(args.task)
      if (!id) return bad('--task is required')
      const latest = deps.getState()
      const task = latest.tasks.find((t) => t.id === id)
      if (!task) return notFound(`unknown task: ${id}`)
      if (!isLifecycleTask(task) || task.status !== 'ready') return conflict(`task ${id} is not a ready lifecycle Task`)
      const cwd = latest.runs.find((r) => r.id === task.runId)?.worktree
      if (cwd === undefined) return conflict('This Run has no branch of its own, so it cannot be carried through GitHub')
      const r = beginLifecycleValidation(latest, { taskId: id }, now)
      if (!r.ok) return refused(r)
      await deps.setState(r.state)
      deps.startValidation?.({ taskId: id, cwd })
      return okBody({ taskId: id, cwd })
    }
    case 'lifecycle-ci-begin': {
      // The validators' own step (GitHub lifecycle §4): the Host's (its own caller) and the app's (its connection, no
      // session). Only the Host keeps the round, since only the Host goes on to GitHub (L13).
      if (caller.sessionId !== HOST_CALLER && !(caller.role === 'app' && caller.sessionId === ''))
        return denied('lifecycle-ci-begin is the validators’ own step')
      if (!deps.github?.originOf) return conflict('GitHub CI is checked by the Astera Host')
      const taskId = str(args.taskId)
      if (!taskId) return bad('--taskId is required')
      if (!checkResultsOk(args.done)) return bad("--done must be the round's check results so far")
      const r = beginLifecycleCi(deps.getState(), { taskId, done: args.done }, now)
      if (!r.ok) return refused(r)
      if (r.value === 'begun') await deps.setState(r.state)
      return okBody({ taskId, ciWait: r.value })
    }
    case 'lifecycle-ci-wait': {
      // The Host's own record (GitHub lifecycle G3b1): the pull request and the head it pushed for a handed-off round
      if (caller.sessionId !== HOST_CALLER) return denied('lifecycle-ci-wait is the Host’s own record')
      const taskId = str(args.taskId)
      const since = str(args.since)
      const sha = str(args.sha)
      if (!taskId) return bad('--taskId is required')
      if (!since) return bad('--since is required: the round the push was for')
      if (typeof args.pr !== 'number' || !Number.isInteger(args.pr) || args.pr <= 0) return bad('--pr must be a pull request number')
      if (!sha) return bad('--sha is required: the head the Host pushed')
      const r = recordLifecycleCiWait(deps.getState(), { taskId, since, pr: args.pr, sha }, now)
      if (!r.ok) return refused(r)
      if (r.value === 'recorded') await deps.setState(r.state)
      return okBody({ taskId, wait: r.value })
    }
    case 'lifecycle-gate': {
      // The Host's own question about a round it carries (GitHub lifecycle G3b2): the Task waits for the answer keeping
      // the round's wait, which the answer acts on (answerGitHubGate)
      if (caller.sessionId !== HOST_CALLER) return denied('lifecycle-gate is the Host’s own question')
      const taskId = str(args.task)
      const since = str(args.since)
      const kind = str(args.kind)
      const question = str(args.question)
      const options = args.options
      if (!taskId) return bad('--task is required')
      if (!since) return bad('--since is required: the round the question is about')
      if (!isGitHubGateKind(kind)) return bad(`--kind must be one of ${GITHUB_GATE_KINDS.join(', ')}`)
      if (!question || question.trim() === '') return bad('--question is required')
      if (!Array.isArray(options) || options.length === 0 || !options.every((o) => typeof o === 'string' && o !== ''))
        return bad('--options must name the answers')
      // Redacted once, here, where every GitHub question passes: git's and gh's own words ride in it (a token in a remote
      // URL among them), and the question goes on to the timeline, the journal and the public event (acceptance fixes
      // Task 2)
      const r = openGitHubGate(deps.getState(), { taskId, since, kind, question: sanitize(question), options }, now)
      if (!r.ok) return refused(r)
      await deps.setState(r.state)
      return okBody(r.value)
    }
    case 'run-worktree-set': {
      const id = str(args.run)
      if (!id) return bad('--run is required')
      const worktree = str(args.worktree)
      if (!worktree) return bad('--worktree is required')
      // **Only "already has one" is answered 409, on its own.** setRunWorktree refuses the same thing,
      // but that layer knows no HTTP, and `commit` (above) answers its `unknown run` (marked missing)
      // with 404 and every other refusal with 400 — so a second record would come out as a plain 400, not told
      // apart in the log from a malformed call. It means the wiring **made two worktrees**, one of
      // which stays on disk as a folder nobody remembers.
      //
      // 순수 층의 거절을 여기서 지우지 않는 이유: 이 명령이 유일한 호출자라는 보장이 없고, 그 함수가
      // 조용히 덮어쓰게 되면 이 코드가 지키는 불변식이 이 파일에만 있게 된다.
      const existing = s.runs.find((r) => r.id === id)?.worktree
      if (existing !== undefined)
        return conflict(`run ${id} already has a worktree: ${existing}`)
      return commit(setRunWorktree(s, id, worktree))
    }
    case 'run-merge': {
      const id = str(args.run)
      if (!id) return bad('--run is required')
      const run = s.runs.find((r) => r.id === id)
      if (!run) return notFound(`unknown run: ${id}`)
      // **run-delete 의 병합과 같은 호출이다.** 대상은 `run.cwd`(프로젝트 폴더)이고 재료는
      // mergedEnds — Run 워크트리와 아직 합쳐지지 않은 Task 워크트리들이 함께 온다. Task 가
      // 하나뿐인 병렬 Run(Run 워크트리는 비고 그 Task 워크트리에만 일이 있다)까지 이 한 호출로
      // 덮이는 것이 `run.worktree` 하나만 합치지 않는 이유다.
      const worktrees = mergedEnds(s, id)
      const redone = saidRedone(deps, id, [...resultBranches(s, id), ...runWorktrees(s, id)], worktrees)
      if (worktrees.length === 0) return okBody({ merged: [], ...redone })
      if (!deps.mergeWorktrees) return bad('merging is not available in this build')
      const mergeCwd = jobOf(s, run)?.cwd
      if (mergeCwd === undefined) return bad(`no project folder for ${id}`)
      const merged = await deps.mergeWorktrees(mergeCwd, worktrees)
      if (!merged.ok) return mergeRefused(s, merged)
      // Its work has moved on into the project folder: a completed Task of it is not revised (universal agents Task 12,
      // revise.ts). Stamped on the state as it is after the merge's await, and only when something was merged
      // **Best effort** (fix round 1, Minor 4): the merge is done in git whatever happens here, so a stamp that cannot
      // be committed is logged and the reply is the merge's, as it was before the stamp
      if (merged.merged.length > 0) {
        const latest = deps.getState()
        if (latest.runs.some((r) => r.id === id))
          await deps
            .setState({ ...latest, runs: latest.runs.map((r) => (r.id === id ? { ...r, mergedAt: now } : r)) })
            .catch((e: unknown) => deps.log?.(`run-merge: run ${id} was merged, but its merge could not be recorded: ${e instanceof Error ? e.message : String(e)}`))
      }
      // **워크트리를 걷지 않는다.** 사람이 결과를 보고 다시 합칠 수도 있고, 폴더 정리는 삭제
      // 모달의 체크박스가 이미 하는 일이다 — 이 명령이 그것까지 하면 "합치기" 가 "합치고 지우기" 가
      // 되고, 그 둘을 따로 고를 수 있게 만든 결정이 무의미해진다.
      // **`worktrees` 가 아니라 `merged.merged` 를 돌려준다.** `worktrees` 는 부르기 전의 요청
      // 목록이라 배선이 걸러 낸 뒤에도 그대로다 — 이걸 돌려주면 실제로는 아무것도 합치지 못했을
      // 때도(모든 폴더가 이미 사라졌을 때) 응답이 성공을 알리게 된다.
      // **커밋되지 않은 변경의 수를 함께 올린다.** git 은 커밋만 옮기므로 그 변경은 합쳐지지 않았고
      // 그 폴더에만 있다 — 폴더를 지우면 사라진다. 병합이 성공했다는 말만 돌려주면 사람은 그것을
      // "일이 다 옮겨졌다" 로 읽고 폴더를 지운다.
      // 상태를 읽지 못한 워크트리는 0 에 섞지 않고 따로 올린다 — "확인하지 못했다"는 "없다"가 아니다.
      return okBody({
        merged: merged.merged,
        uncommitted: merged.uncommitted,
        ...(merged.unchecked && merged.unchecked.length > 0 ? { uncommittedUnchecked: merged.unchecked } : {}),
        // 폴더에 닿지 못해 합치지 않은 워크트리. 그 일은 브랜치에 그대로 있다.
        ...(merged.notMerged && merged.notMerged.length > 0 ? { notMerged: merged.notMerged } : {}),
        ...redone
      })
    }
    // 계획의 회차를 하나 더 만들고 **`jobs run` 이 한 회차를 시작하는 그대로 시작한다**(U1, F65).
    // 부르는 것은 예약의 발화(core/orchestration/exec/dispatchLoop.ts 의 fireTick: 앱의 타이머와,
    // 운전하는 Host 의 tick)와 jobs-run 의 뒤 회차다. 코디네이터에게는 광고하지 않지만 명령으로 두는
    // 이유는 이 파일이 지키는 규율이다: 상태를 쓰는 문은 하나이고, 그 문이 검증·커밋·감사 로그를
    // 함께 지난다. 발화가 이 문을 지나므로 발화와 `jobs run` 이 다른 길로 갈라질 자리가 없다.
    //
    // **시작은 둘 중 하나다.** 계획에 코디네이터 계정이 있으면 이 회차의 코디네이터를 띄운다
    // (handToCoordinator, run-start 와 같은 몸통). 없으면 회차를 만드는 것으로 끝이고, 배치는 루프가
    // 한다: 예약 Job 의 회차라면 startJobRun 이 그 회차에 autoDispatch 를 찍고(R2), 아니면 계획의
    // autoDispatch 가 정한다.
    //
    // **N7 — 코디네이터의 실패는 회차의 실패가 아니다.** 회차는 먼저 커밋되고 그대로 남는다. 실패한
    // 답은 그 회차를 `runId` 로 싣는다: jobs-run 이 재시도 명령을 적고, 발화는 로그에 남기며, 사람은
    // 그 회차 줄의 ▶ 로 다시 띄운다.
    case 'run-spawn': {
      const id = str(args.run)
      if (!id) return bad('--run is required')
      if (heldByOlderApp(deps, s.jobs.find((j) => j.id === id))) return conflict(OLDER_APP)
      // **`--unless-running` is the fire's** (the user's ruling of 2026-09-25): a fire behaves like
      // `jobs run`, which refuses while the Job's latest Run still runs, so the fire is skipped then.
      // Answered 409 with `running`, the Run it was skipped for. The fire does not retry it: its arming
      // moved on to the next fire time before it asked (dispatchLoop.ts's orchFireTick).
      //
      // **A latest Run that is not running but still has a coordinator is replaced** (the user's U4 of
      // 2026-09-25), for a scheduled Job only. Either it finished and its coordinator was not stopped yet
      // (the loop stops it once the Run finishes, `run-coordinator-stop`), or the coordinator is all it
      // has left (idle only, runMoves). Its coordinator is stopped and its slot emptied; an unfinished Run
      // is also paused, the way `runs stop` ends a Run, so `runs resume` takes it back. Then the new Run is
      // made on the state as it is after that, not on `s`.
      let base = s
      if (args.unlessRunning === true) {
        // **A Job that uses an archived agent profile waits** (lifecycle design §5), before the running check: the fire
        // is skipped and consumed like the skip below, and a restore lets the next fire time through with nothing to put
        // back. Only the fire asks: a person's `jobs run` comes without the flag, and a held profile keeps resolving
        // (ruling 13, agent profiles design §4).
        const waits = await archivedFireRefusal(deps, s, id)
        if (waits) return waits
        // The store read may have waited: what follows reads the state as it is now
        base = deps.getState()
        const job = base.jobs.find((j) => j.id === id)
        // A pause that landed while the fire waited (a person's, or a revoke's, remote governance R7-4) wins: the fire
        // is skipped like the others
        const pausedSkip = (st: OrchState): Reply | null =>
          st.jobs.find((j) => j.id === id)?.paused === true
            ? { status: 409, body: { error: `job ${id} is paused; this run was not made`, jobId: id, paused: true } }
            : null
        const pausedNow = pausedSkip(base)
        if (pausedNow) return pausedNow
        const running = job && runningRunOf(base, job, now)
        if (running)
          return {
            status: 409,
            body: { error: `job ${id} is still running (run ${running.id}); this run was not made`, jobId: id, running: running.id }
          }
        const latest = job && latestRunOf(base, job)
        if (job?.schedule !== undefined && latest?.coordinatorSessionId !== undefined && latest.paused !== true) {
          const finished = outcomeOf(base, latest.id) !== 'running'
          // **An unfinished Run is replaced only while its coordinator is parked in `check --wait`**
          // (final round 2, I-A): state alone cannot tell that from a coordinator doing the work itself on
          // an objective-only Job. Busy or unknown (`false`, `null`, no dep), the plain U3 skip.
          if (!finished && (await deps.coordinatorIdle?.(latest.id, latest.coordinatorSessionId)) !== true) {
            deps.log?.(`scheduled fire of job ${id}: run ${latest.id} has only its coordinator left, coordinator busy or unknown, skipped`)
            return {
              status: 409,
              body: {
                error: `job ${id}'s run ${latest.id} has only its coordinator left, and it is busy or its state is unknown; this run was not made`,
                jobId: id,
                running: latest.id
              }
            }
          }
          await retireCoordinator(
            latest.id,
            latest.coordinatorSessionId,
            finished ? 'the run had finished' : `the run had nothing left but its coordinator; replaced by the fire of job ${id}`,
            !finished
          )
          base = deps.getState()
          const pausedAfter = pausedSkip(base)
          if (pausedAfter) return pausedAfter
        }
      }
      const made = startJobRun(base, id, now)
      // **The Run is committed already marked "coordinator starting"** when it will get one (I1): there
      // is no moment in which a ▶ sees it with neither a coordinator nor a start in flight.
      const willHandOver = made.ok && appCoordinatorOf(base.jobs.find((j) => j.id === id)) !== undefined && deps.startCoordinator !== undefined
      const spawned: typeof made =
        made.ok && willHandOver
          ? (() => {
              const marked: JobRun = { ...made.value, coordinatorStartingAt: now }
              return { ...made, state: { ...made.state, runs: made.state.runs.map((r) => (r.id === marked.id ? marked : r)) }, value: marked }
            })()
          : made
      const reply = await commit(spawned)
      if (!spawned.ok || reply.status >= 300) return reply
      const after = deps.getState()
      const job = after.jobs.find((j) => j.id === id)
      const run = after.runs.find((r) => r.id === spawned.value.id)
      const coord = appCoordinatorOf(job)
      if (!willHandOver || !job || !coord || !run) return reply
      const handed = await handToCoordinator(after, job, run, coord, true, true)
      if (handed.status >= 200 && handed.status < 300) {
        const withCoordinator = deps.getState().runs.find((r) => r.id === run.id)
        return withCoordinator ? okBody(withCoordinator) : reply
      }
      return { status: handed.status, body: { ...(handed.body as object), jobId: id, runId: run.id } }
    }
    /**
     * **Stops a Run's coordinator once nothing is left for it to do** (the user's U4 of 2026-09-25).
     * The loop of the process that drives sends it for each finished Run whose coordinator is still
     * attached (dispatchLoop.ts), so a schedule does not leave one coordinator looping on `check --wait`
     * per fire, and a finished manual Run does not keep its coordinator, and the Host, alive for good. A
     * scheduled Job's Run is sent at once; any other once FINISHED_RUN_GRACE_MS has passed with nobody
     * typing into that coordinator, since a person may be reading its tab (the user's decision of
     * 2026-10-02, which replaced the controller's ruling that such a Run is never sent).
     *
     * Refused, 409, while the Run still moves (runMoves, the rule `jobs run` and a fire use), so this
     * never stops a coordinator that has work. With no coordinator attached it answers 200 with
     * `stopped: null`, so a repeat does nothing.
     *
     * **A stop still pending is sent again as it was decided** (limits pass L1): the loop sends this
     * for a slot marked `coordinatorStopPending` after a backoff. The idle check is not asked again
     * while the decision still stands: the Run was replaced and is still paused (its coordinator is no
     * longer in `check --wait` once asked to stop), or its work is finished. Otherwise the idle check is
     * asked as for a fresh stop (final review I2), and a busy answer drops the mark: a Run neither paused
     * nor finished is one a person or its coordinator has taken back. `runs resume` drops the mark itself
     * (resumeRun), since a replaced Run with no Tasks does not move and so never reaches the next rule.
     * The Run moving again still refuses it, and then the mark is dropped too.
     */
    case 'run-coordinator-stop': {
      const id = str(args.run)
      if (!id) return bad('--run is required')
      const run = s.runs.find((r) => r.id === id)
      if (!run) return notFound(`unknown run: ${id}`)
      // **`--gone <sessionId>`: the driving process saw that session end for real** (L1), with no exit
      // release to empty the slot (its exit was never heard). The stop is confirmed as the exit release
      // would confirm it: `detachCoordinator` empties the slot and drops the pending mark; a replacement's
      // `paused` was written with the mark and stays. Only when the slot still names that session, so a
      // coordinator started meanwhile is never let go; otherwise `released: null`. Nothing is stopped.
      const gone = str(args.gone)
      if (gone) {
        if (run.coordinatorSessionId !== gone) return okBody({ runId: id, released: null })
        const detached = detachCoordinator(s, { runId: id })
        if (!detached.ok) return okBody({ runId: id, released: null })
        await deps.setState(detached.state)
        deps.log?.(`coordinator ${gone} of run ${id} is gone with no exit heard; its slot is emptied, the stop confirmed`)
        return okBody({ runId: id, released: gone })
      }
      const job = jobOf(s, run)
      if (job && runMoves(s, job, run, now)) {
        await dropStopPending(id)
        return conflict(`run ${id} still has work its coordinator can start; its coordinator was left running`)
      }
      const sessionId = run.coordinatorSessionId
      if (sessionId === undefined) return okBody({ runId: id, stopped: null })
      // **An unfinished Run's coordinator is stopped only while parked in `check --wait`** (final round 2,
      // I-A): a Run with no Tasks, whose coordinator may be doing the work itself. A finished Run (every
      // Task terminal) needs no such check: there is nothing left for it to do. Nor does a stop already
      // decided and pending on a replaced Run that is still paused (L1, final review I2).
      const decided = run.coordinatorStopPending !== undefined && run.paused === true
      if (!decided && outcomeOf(s, id) === 'running' && (await deps.coordinatorIdle?.(id, sessionId)) !== true) {
        await dropStopPending(id, 'is neither paused nor finished and its coordinator is not idle')
        return conflict(`run ${id}'s coordinator is busy or its state is unknown; it was left running`)
      }
      // **Asked again on the state after the stop** (Minor 4): the Run may have gained work meanwhile.
      const moved = (current: OrchState): boolean => {
        const r = current.runs.find((x) => x.id === id)
        const j = r && jobOf(current, r)
        return r !== undefined && j !== undefined && runMoves(current, j, r, now)
      }
      const retired = await retireCoordinator(id, sessionId, 'the run has nothing left for it to do', false, (c) => !moved(c))
      if (retired === 'moved') {
        await dropStopPending(id)
        return conflict(`run ${id} gained work while its coordinator was being stopped; its slot is left to the exit release`)
      }
      return okBody({ runId: id, stopped: sessionId })
    }
    /**
     * **Drops every `coordinatorStartingAt` past its window** (limits pass L2). Internal: the driving
     * loop sends it (dispatchLoop.ts) when it sees a stale mark, so the view gets a commit and the ▶
     * comes back. A stale mark already counts for nothing (`coordinatorStarting` ignores it), but a view
     * computed while it was fresh keeps showing no ▶ until some unrelated commit. A mark inside its
     * window is left alone: that start may still be under way. Answers the Runs it cleared.
     */
    case 'run-start-marks-clear': {
      const nowMs = Date.parse(now)
      const stale = new Set(
        s.runs.filter((r) => r.coordinatorStartingAt !== undefined && !coordinatorStarting(r, nowMs)).map((r) => r.id)
      )
      if (stale.size === 0) return okBody({ cleared: [] })
      await deps.setState({
        ...s,
        runs: s.runs.map((r) => {
          if (!stale.has(r.id)) return r
          const { coordinatorStartingAt: _mark, ...rest } = r
          return rest
        })
      })
      return okBody({ cleared: [...stale] })
    }
    case 'task-create': {
      // `--run` 이 없으면 "가장 최근 Run" 이다. **그 뜻을 latestOrdinaryRun 이 정한다** — 예약
      // 템플릿과 그 회차는 배열의 끝에 붙지만 사람이 만든 것이 아니고(회차는 ticker 가 만든다),
      // 여기서 그것을 집으면 Task 가 템플릿에 떨어져 그 뒤 모든 회차로 복사된다. 나머지 세 자리
      // (run-configs·send·check)도 같은 함수를 쓴다.
      // **두 이름을 함께 받는다.** 앱은 IPC 로 `runId` 를 직접 넣고(NewTaskModal), CLI 는 `--run` 을
      // 보내는데 파서가 그것을 `run` 으로 만든다(cliArgs 의 camel). 이 자리만 `runId` 를 읽고 있어서
      // — 다른 여덟 자리는 전부 `args.run` 이다 — CLI 의 `--run` 이 조용히 무시되고 언제나 아래
      // 기본값으로 흘렀다. 오류도 나지 않으므로, 코디네이터가 만든 Task 가 사람이 방금 만든 Job 에
      // 섞여도 알아챌 방법이 없었다.
      // **기본값은 진입 스냅숏에서 고른다 — 아래 재읽기와 다른 점이 여기 있다.** 재읽기는 커밋이
      // 덮지 않게 하는 것이고, 이 줄은 "가장 최근 Run" 이 무엇을 뜻하느냐다. `latest` 에서 고르면
      // 계정을 묻는 사이에 생긴 Run 이 그 뜻이 되어, 부르는 사람이 명령을 낸 순간에는 있지도 않던
      // 곳에 Task 가 붙는다. 그 사이에 지워진 Run 을 가리키게 되는 경우는 아래 createTask 가
      // `latest` 로 검증해 "unknown run" 으로 거절한다 — 매달린 참조가 남지 않는다.
      const runId = str(args.runId) ?? str(args.run) ?? latestRun(s)?.id
      const spec = str(args.spec)
      if (!runId) return bad('--run is required (no run exists)')
      if (!spec) return bad('--spec is required')
      // **Its own reviewer** (universal agents Task 18): one account id or one external agent id, read as `tasks review
      // --reviewer` reads it (reviewRequest.ts), and kept as Task.reviewer, which every review of the Task reads first
      // (exec/review.ts). Without it nothing below asks the agents, and the Task is made as it always was.
      // The model profiles the worker and the reviewer run on (model profiles design 3.7): given with no value, refused here
      const workerModel = modelProfileArg(args.modelProfile, '--model-profile')
      if (!workerModel.ok) return workerModel.reply
      const reviewerModel = modelProfileArg(args.reviewerModelProfile, '--reviewer-model-profile')
      if (!reviewerModel.ok) return reviewerModel.reply
      let reviewerArg: ReturnType<typeof reviewerNamed> | undefined
      if (args.reviewer !== undefined) {
        const raw = str(args.reviewer)
        if (raw === null) return bad('--reviewer needs a value: an account id or an external agent id, from `agents eligible --role reviewer`')
        reviewerArg = reviewerNamed(raw.trim())
        if (!reviewerArg.ok) return reviewerArg.reply
        if ('accountIds' in reviewerArg.stored) {
          const refused = agentCoordinatorCallerRefusal(s, caller, reviewerArg.stored.accountIds)
          if (refused) return refused
        }
      }
      // `--account` 는 이 Task 를 띄울 계정들이다 — **쉼표로 순서 있는 목록**을 받는다(`a,b,c`).
      // 첫 계정으로 띄우고 나머지는 한도에 걸렸을 때 갈아탈 순서다.
      // **필수다.** 이 목록이 provider 의 유일한 출처이므로(Task.accountIds), 없으면 어느 CLI 로
      // 띄울지 알 방법이 없다. 예전에는 Run 이 provider 를 들고 있어 비워 두면 그 provider 의 기본
      // 계정으로 갔다.
      // **여기서 거절하는 이유**: 목록의 한 칸이라도 잘못돼 있으면 dispatch 시점에 Gate 가 열리는데,
      // 그때는 사람이 이미 Task 를 만들어 둔 뒤라 왜 안 도는지 되짚어야 한다. 만들 때 목록 전체를
      // 거절하면 그 자리에서 알 수 있다.
      // 다만 **거절이 유일한 방어는 아니다** — orchestration.json 은 프로세스보다 오래 살고 손으로
      // 고쳐지므로 dispatch 시점 검사도 남는다. 단, 그 자리의 규칙은 다르다: 첫 칸을 못 쓰면 뒤 칸을
      // 올려세우지 않고 그 자체로 실패하고, 첫 칸을 쓸 수 있으면 뒤 칸 중 못 쓰는 것만 골라
      // 버린다(dispatchAccount.ts).
      // **쉼표인 이유**: parseArgs 는 같은 플래그를 두 번 주면 뒤가 앞을 덮고, 배열은 JSON_ARRAY 로만
      // 받는다. `ask --options` 가 이미 CSV 이므로 그 관례를 쓴다 — 계정 하나만 주는 기존 호출은
      // 쉼표가 없으므로 그대로 흐른다.
      // `--validate` 는 쉼표 목록이다(설계 D8) — `--account` 와 같은 규약. 옛 단일 값도 한 칸짜리
      // 목록으로 저장한다; validateConfigId 는 더 쓰지 않는다(읽기는 checkConfigIdsOf 가 합친다).
      const validateArg = str(args.validate)
      let validateIds: string[] | undefined
      if (validateArg !== null) {
        const parsed = parseCheckIds(validateArg)
        if (!parsed.ok) return bad(parsed.error)
        validateIds = parsed.ids
      }
      // A Task on another computer (several-remotes design §16): its accounts and checks are that computer's, so none of
      // what follows about this one's applies to it
      const placed = await placeNewTask(
        {
          state: () => deps.getState(),
          ...(deps.computers ? { computers: deps.computers } : {}),
          agent: agentCaller(caller),
          sandboxed: callerBoxed,
          drives: (id) => drivesRun(deps.getState(), caller, id)
        },
        runId,
        args,
        { accounts: (str(args.account) ?? '').split(',').map((x) => x.trim()).filter((x) => x !== ''), checks: validateIds ?? [] }
      )
      if (!placed.ok) return placed.reply
      if (placed.placement) {
        const latest = deps.getState()
        const carried = carriedRefusal(latest, caller, runId, str(args.parent))
        if (carried) return carried
        return commit(
          createTask(
            latest,
            {
              ...(latest.jobs.some((j) => j.id === runId) ? { jobId: runId } : { runId }),
              title: str(args.title) ?? spec.split('\n')[0].slice(0, DEFAULT_TITLE_MAX),
              spec,
              deps: Array.isArray(args.deps) ? (args.deps as string[]) : [],
              parentId: str(args.parent) ?? undefined,
              placement: placed.placement
            },
            now
          )
        )
      }
      const target = await newTaskTarget(deps, caller, s, {
        runId,
        externalAgent: str(args.externalAgent),
        account: str(args.account),
        agentProfile: str(args.agentProfileId),
        modelProfile: workerModel.named ?? null,
        callerBoxed,
        hostPlaced: false,
        flags: { externalAgent: '--external-agent', account: '--account' }
      })
      if (!target.ok) return target.reply
      const { accountIds, externalAgentId: externalAgentArg, agentProfileId, modelProfileId } = target
      // Checked as `tasks review` checks its reviewer: eligible for this Run by `agents eligible --role reviewer` (a Job
      // id is read by its Job's sandbox, a Task of its plan having no Run yet), and no external agent for work that runs
      // in a sandbox, which the review start would refuse (exec/externalReview.ts)
      let reviewer: NonNullable<Task['reviewer']> | undefined
      if (reviewerArg?.ok) {
        const rows = await agentRows(deps)
        if (!Array.isArray(rows)) return rows
        const chosen = eligibleReviewer(eligibleAgents(deps.getState(), { runId, role: 'reviewer', rows, callerSandboxed: callerBoxed }), reviewerArg.ref)
        if (!chosen.ok) return chosen.reply
        if (chosen.entry.instance.kind === 'external' && callerBoxed)
          return bad(`${reviewerArg.ref} cannot be the reviewer here: this task's work runs in a sandbox, and an external agent cannot be sandboxed`)
        reviewer = reviewerArg.stored
      }
      // An OpenCode reviewer on a model profile, checked as the worker's is
      const reviewerOn = await reviewerOnModelProfile(deps, caller, reviewer, reviewerModel.named)
      if (!reviewerOn.ok) return reviewerOn.reply
      reviewer = reviewerOn.reviewer
      // **getState is read again here, not the entry snapshot `s`.** `listAccounts` above is now
      // awaited (it may be answered across a socket), and this command commits after it — building
      // from `s` would overwrite whatever landed during that await. Exactly the inversion
      // `run-create`'s re-read documents at length a few hundred lines up, arriving here for the
      // same reason: a dependency that used to be a function call became a round trip.
      const latest = deps.getState()
      const carried = carriedRefusal(latest, caller, runId, str(args.parent))
      if (carried) return carried
      return commit(
        createTask(
          latest,
          {
            // **Job 을 지목하면 정의 Task 다.** 화면은 아직 돌지 않은 Job 에 Task 를 짜 넣고('실행'
            // 전), 코디네이터는 자기가 받은 회차에 붙인다. 두 id 는 접두사가 달라 섞이지 않는다.
            ...(latest.jobs.some((j) => j.id === runId) ? { jobId: runId } : { runId }),
            title: str(args.title) ?? spec.split('\n')[0].slice(0, DEFAULT_TITLE_MAX),
            spec,
            deps: Array.isArray(args.deps) ? (args.deps as string[]) : [],
            parentId: str(args.parent) ?? undefined,
            ...(accountIds ? { accountIds } : {}),
            ...(externalAgentArg !== undefined ? { externalAgentId: externalAgentArg } : {}),
            ...(agentProfileId !== undefined ? { agentProfileId } : {}),
            ...(modelProfileId !== undefined ? { modelProfileId } : {}),
            // Added by a sandboxed session: its workers start in the sandbox, in whichever Job (final fix pass, C3)
            ...(callerBoxed ? { sandboxed: true } : {}),
            ...(validateIds ? { validateConfigIds: validateIds } : {}),
            // `--review` 는 값이 없는 플래그다(task-list --ready 와 같은 모양). 어느 provider 가
            // 읽을지는 앱이 고른다 — 계정 풀을 아는 것은 앱이다.
            reviewRequested: args.review === true ? true : undefined,
            ...(reviewer !== undefined ? { reviewer } : {}),
            // `--require-different-model` (model profiles design 3.11), a bare flag as `--review` is: its reviews must
            // be by another model than its work, refused at each review's start otherwise
            ...(args.requireDifferentModel === true ? { requireDifferentModel: true as const } : {})
          },
          now
        )
      )
    }
    case 'tasks-delegate': {
      // Universal agents Task 10 (the plan's task-delegate): a Task for any eligible agent, with its criteria and a durable
      // key, that Astera places itself. delegate.ts has the command; this lends it task-create's own checks. The agents
      // are listed once for the worker and the reviewer both.
      let rows: Promise<AgentRow[] | Reply> | undefined
      return delegateTask(
        {
          state: () => deps.getState(),
          now,
          caller: { sessionId: caller.sessionId, agent: agentCaller(caller) },
          callerBoxed,
          target: async (runId, t, modelProfile) => {
            const away = await notHere(deps.computers, deps.getState(), runId)
            if (away) return { ok: false, reply: conflict(away.error) }
            return newTaskTarget(deps, caller, deps.getState(), {
              runId,
              externalAgent: 'externalAgentId' in t ? t.externalAgentId : null,
              account: 'accounts' in t ? t.accounts : null,
              agentProfile: null,
              modelProfile: modelProfile ?? null,
              callerBoxed,
              hostPlaced: true,
              flags: { externalAgent: '--agent', account: '--agent' }
            })
          },
          checks: async (runId, ids) => {
            const run = deps.getState().runs.find((r) => r.id === runId)
            const owner = run && jobOf(deps.getState(), run)
            return owner ? checksRefusal(deps, owner, ids) : notFound(`unknown job for run: ${runId}`)
          },
          accounts: async (raw, flag) => {
            const parsed = parseAccountList(raw, await deps.listAccounts(), flag)
            if (parsed.ok && flag === '--reviewer') {
              const refused = agentCoordinatorCallerRefusal(deps.getState(), caller, parsed.ids)
              if (refused) return { ok: false, reply: refused }
            }
            return parsed.ok ? parsed : { ok: false, reply: parsed.missing ? notFound(parsed.reason) : bad(parsed.reason) }
          },
          eligible: async (runId, role) => {
            rows ??= agentRows(deps)
            const listed = await rows
            return Array.isArray(listed) ? eligibleAgents(deps.getState(), { runId, role, rows: listed, callerSandboxed: callerBoxed }) : listed
          },
          carried: (latest, runId) => carriedRefusal(latest, caller, runId, null),
          reviewerModelProfile: (reviewer, named) => reviewerOnModelProfile(deps, caller, reviewer, named),
          modelProfileIdOf: async (named) => {
            if (!deps.modelProfiles) return null
            try {
              return findModelProfile(await deps.modelProfiles.read(), named)?.id ?? null
            } catch {
              return null
            }
          },
          commit
        },
        args
      )
    }
    /**
     * **One ready Task, placed now** (CLI spec §18). A person or a script asks; the driver places it
     * through the slot its loop fills (`dispatchTask`, the Host's dispatch loop), so the account, the
     * run worktree, the integration step and the placement are the loop's, and `worker-start` is the
     * one door, as it is for the loop and for a coordinator.
     *
     * **This layer judges whether it may be placed at all**, from the state, before anything is asked:
     * the Task is ready, its Run is running and not paused, and nobody else places that Run's Tasks.
     *
     * **A coordinator-driven Run is refused, and that is the safer of the two rules.** Letting a person
     * place into it would work mechanically, since `worker-start` is the coordinator's own door too. But
     * the coordinator plans that Run: it chooses which Task goes next, on which account, reusing which
     * session (`--terminal`), and it counts the concurrency slots it has left. A worker it did not start
     * takes one of those slots behind its back, and its report arrives in the coordinator's `check`
     * batch as the result of a start it never made; the coordinator then either repeats work or has to
     * reason about a worker it cannot account for. The person's intent is served better by telling that
     * coordinator (`sessions send` to its session) or by `runs stop` first. So the rule is the one the
     * app's loop already follows (`slotsToFill` places only app-driven Runs): a Run has one placer.
     */
    case 'tasks-dispatch': {
      const id = str(args.id)
      if (!id) return bad('--id is required: a task id from `tasks list`')
      const task = s.tasks.find((t) => t.id === id)
      if (!task) return notFound(`unknown task: ${id}`)
      if (isLifecycleTask(task)) return conflict(LIFECYCLE_NO_WORKER)
      const run = task.runId === undefined ? undefined : s.runs.find((r) => r.id === task.runId)
      if (!run)
        return conflict(
          `task ${id} belongs to a Job's plan, not to a run; \`jobs run\` copies it into a run, where it can be placed`
        )
      const job = jobOf(s, run)
      if (run.coordinatorSessionId !== undefined || coordinatorStarting(run, Date.parse(now)))
        return conflict(
          run.coordinatorSessionId !== undefined
            ? `run ${run.id} is driven by its coordinator (session ${run.coordinatorSessionId}), which places its tasks; ask it with \`sessions send --id ${run.coordinatorSessionId}\`, or \`runs stop\` the run first`
            : `run ${run.id} has a coordinator starting, which will place its tasks`
        )
      if (run.paused === true || job?.paused === true)
        return conflict(`run ${run.id} is paused; \`runs resume --id ${run.id}\` lets it go again, and then its tasks can be placed`)
      if (job?.pendingStart === true)
        return conflict(`run ${run.id} is not running: its Job has not been started; start it with \`jobs run --id ${job.id}\``)
      if (job?.schedule !== undefined && run.ordinal === 0)
        return conflict(`job ${job.id} is a schedule; it places nothing itself, its runs do`)
      if (outcomeOf(s, run.id) !== 'running') return conflict(`run ${run.id} is not running: it has ${outcomeOf(s, run.id)}`)
      if (task.status !== 'ready')
        return conflict(
          `task ${id} is ${task.status}, not ready${task.status === 'blocked' ? ': a question is open on it (`questions list --status open`)' : ''}`
        )
      if (task.consecutiveFailures >= FAILURE_LIMIT)
        return conflict(`task ${id} has failed ${task.consecutiveFailures} times in a row (circuit break); reset it with task-update first`)
      if ((task.accountIds?.length ?? 0) === 0 && task.externalAgentId === undefined && task.placement === undefined)
        return conflict(`task ${id} names no account to run on`)
      const limit = job?.concurrency ?? DEFAULT_CONCURRENCY
      const mine = new Set(s.tasks.filter((t) => t.runId === run.id).map((t) => t.id))
      const openHere = s.dispatches.filter((d) => mine.has(d.taskId) && !d.outcome && !d.endedAt).length
      if (openHere >= limit)
        return conflict(`run ${run.id} is at its concurrency limit: ${openHere} of ${limit} workers are open`)
      if (!deps.dispatchTask) return conflict('placing a task on request is done by the Astera Host, and this caller is not one')
      // Said here, with its code and reason, before the driver is asked: the driver would only answer "not placed"
      const waits = heldBack(gateFigures, s)
      if (waits) return waits
      return deps.dispatchTask(id)
    }
    // **One Task and its attempts** (MCP design §3b). Not public: the MCP get_task tool reads it.
    case 'tasks-get': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const outOfScope = taskScopeRefusal(s, caller, id)
      if (outOfScope) return outOfScope
      const detail = taskDetailOf(s, id, await waitingForApprovalIn(deps, s.dispatches.filter((d) => d.taskId === id)))
      if (!detail) return notFound(`unknown task: ${id}`)
      // The tokens its attempts' sessions spent (observe mode design §10); left out when unknown
      const tokens = deps.spentTokens ? taskTokensOf(s, id, deps.spentTokens()) : undefined
      return okBody({ ...detail, ...(tokens ? { tokens } : {}) })
    }
    case 'tasks-check-output': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const task = s.tasks.find((t) => t.id === id)
      if (!task) return notFound(`unknown task: ${id}`)
      const offset = boundedInt(args.offset, 'offset', 0, Number.MAX_SAFE_INTEGER, 0)
      const limit = boundedInt(args.limit, 'limit', 1, 4000, 4000)
      if (typeof offset === 'string') return bad(offset)
      if (typeof limit === 'string') return bad(limit)
      const slice = checkOutputSlice(task, str(args.check) ?? undefined, offset, limit)
      return 'error' in slice ? conflict(slice.error) : okBody(slice)
    }
    case 'tasks-output': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      if (!s.tasks.some((t) => t.id === id)) return notFound(`unknown task: ${id}`)
      const outOfScope = taskScopeRefusal(s, caller, id)
      if (outOfScope) return outOfScope
      const skipLines = boundedInt(args.skipLines, 'skip-lines', 0, Number.MAX_SAFE_INTEGER, 0)
      const lines = boundedInt(args.lines, 'lines', 1, 500, 200)
      if (typeof skipLines === 'string') return bad(skipLines)
      if (typeof lines === 'string') return bad(lines)
      // `tasks result --revision n` names this call with the same revision (universal agents Task 21c)
      const revision = boundedInt(args.revision, 'revision', 1, Number.MAX_SAFE_INTEGER, 0)
      if (typeof revision === 'string') return bad(revision)
      const latest = s.dispatches
        .filter((d) => d.taskId === id && !d.review && (revision === 0 || (d.revision ?? 1) === revision))
        .reduce<(typeof s.dispatches)[number] | undefined>((a, d) => (!a || d.startedAt > a.startedAt ? d : a), undefined)
      if (!latest) return conflict(revision === 0 ? 'no worker has run this task yet' : `no worker has run revision ${revision} of this task`)
      // An external agent has no terminal: what it said is its turn log, a file the Host wrote, read with no app (PoC-A finding 1).
      // The same window as a terminal tail's, so `refs.transcript` of `tasks result` names a call that answers.
      if (latest.externalAgent) {
        const log = (await deps.readExternalLog?.({ taskId: id, dispatchId: latest.id })) ?? null
        if (log === null) return okBody({ taskId: id, dispatchId: latest.id, recorded: false, totalLines: 0, more: false, lines: [] })
        return okBody({ taskId: id, dispatchId: latest.id, recorded: true, ...tailWindow(log, skipLines, lines) })
      }
      // What a Task another computer works printed is there
      const raw = latest.remote ? TAIL_UNTRACKED : await deps.readWorker({ dispatchId: latest.id, limit: 100000 })
      if (raw === TAIL_UNTRACKED)
        return okBody({ taskId: id, dispatchId: latest.id, recorded: false, totalLines: 0, more: false, lines: [] })
      const window = tailWindow(raw === TAIL_EMPTY ? '' : raw, skipLines, lines)
      return okBody({ taskId: id, dispatchId: latest.id, recorded: true, ...window })
    }
    case 'tasks-list': {
      let tasks = s.tasks
      // A named Run that is not there is a 404, not an empty list — the list would read as "that
      // Run has no Tasks", which is a different fact.
      const run = str(args.run)
      if (run && !s.runs.some((r) => r.id === run)) return notFound(`unknown run: ${run}`)
      if (run) tasks = tasks.filter((t) => t.runId === run)
      if (str(args.status)) tasks = tasks.filter((t) => t.status === args.status)
      if (args.ready === true) tasks = tasks.filter((t) => t.status === 'ready')
      const said = args.brief === true ? briefTask : (t: Task): object => t
      return okBody(
        tasks.map((t) => {
          const computer = placedOn(s, t)
          return computer === undefined ? said(t) : { ...said(t), computer }
        })
      )
    }
    case 'task-update': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      // --convergence off: 사람이 이 Task 의 자동 수정을 멈춘다(설계 §13.4 의 Stop Auto-Fix). **먼저
      // 처리하고 곧바로 돌아간다** — status 와는 독립인 칸이고, 도는 repair 는 끝까지 가고 그 판정이
      // Gate 로 간다(state.ts 의 routeFailure). 한 호출에 --status 와 함께 오면 거절한다: 둘을 한
      // 쓰기로 섞으면 "멈췄다" 와 "옮겼다" 중 어느 것이 실제로 커밋됐는지 응답만으로 알 수 없다 —
      // 두 호출로 나누면 각각의 결과가 뚜렷하다.
      if (args.convergence !== undefined) {
        if (args.convergence !== 'off')
          return bad('--convergence takes only off (there is no on: a Task follows its Run)')
        if (str(args.status))
          return bad('--convergence and --status cannot be combined; pass them as two calls')
        const target = s.tasks.find((t) => t.id === id)
        if (!target) return notFound(`unknown task: ${id}`)
        await deps.setState({
          ...s,
          tasks: s.tasks.map((t) => (t.id === id ? { ...t, convergenceOff: true as const, updatedAt: now } : t))
        })
        return okBody({ id, convergenceOff: true })
      }
      const status = str(args.status)
      if (!status) return bad('--status is required')
      if (!isTaskStatus(status))
        return bad(`--status must be one of ${TASK_STATUSES.join('|')}`)
      const task = s.tasks.find((t) => t.id === id)
      if (!task) return notFound(`unknown task: ${id}`)
      // Deliberately bypasses the transition table (canTransition): task-update --status is allowed
      // to bypass that table because the orchestrator needs a way to correct things by hand — but
      // the bypass is written to the log. state.ts (moveTask/canTransition) owns the normal
      // transition rules, and this command sidesteps them on purpose for recovery and manual
      // correction, so rather than adding a function to the pure layer the state is set directly
      // here — the same reason the failure rollback below lives in the server.
      const allowedByTable = task.status === status || canTransition(task.status, status)
      deps.log?.(
        `task-update: task=${id} ${task.status} -> ${status} (table-allowed=${allowedByTable})`
      )
      const result = str(args.result)
      // 설계 G4(명세 §30). 완료 정책을 만족하지 않은 채 완료로 옮기는 것이 이 앱의 "완료 강제" 다 —
      // 버튼을 따로 두지 않고 이 명령이 그 자리를 겸한다(백엔드 설계 §3). 비어 있던 것은 버튼이
      // 아니라 기록이었다: 명세는 "사용 시 반드시 reason 을 Journal 에 남긴다" 고 한다.
      //
      // **요구는 이 한 경우에만 건다.** 평범한 손보기(ready 로 되돌리기, 회로 차단 풀기)는 그대로다 —
      // 거기까지 이유를 받으면 이 명령이 쓰이던 모든 구조 경로가 한 번에 막힌다.
      const override = status === 'completed' && isOverrideCompletion(task, policyOf(s, task))
      const reason = str(args.reason)
      if (override && !reason)
        return bad(
          'this task has not satisfied its completion policy; pass --reason to record why it is being completed anyway'
        )
      // A lifecycle round handed to the Host is its validating stretch's alone, past the table too (G3a final review I1)
      const { ciWait: _handedOver, ...kept } = task
      const nextTask: Task = {
        // A Task set going again is no longer cancelled (universal agents Task 14, rulings round C5), nor rechecked
        ...leavingEnd(status === 'validating' ? task : kept, status),
        status,
        updatedAt: now,
        ...(override && reason ? { completionOverride: { reason, at: now } } : {}),
        // **The circuit counter is reset along with the status.** Section 8 of the orchestration
        // guide already advertises task-update as the way to rescue a Task stranded by a circuit
        // break (3 failures), but while the counter stayed put only the status changed and
        // worker-start still rejected the Task with a circuit break, so that rescue did not actually
        // work. The only other path back to a zero counter is applyWorkerDone(succeeded), which is
        // reachable only once the Task has been dispatched, so this human-driven command is the only
        // escape hatch. It happens as part of the same single state change as the status update (the
        // design that opens the circuit at 3 failures is unchanged).
        consecutiveFailures: 0,
        ...(result !== null ? { result } : {})
      }
      // Without recomputeReady, correcting this Task to completed would leave the pending Tasks that
      // depend on it unpromoted to ready, stranded indefinitely until the next trigger (task-create
      // or worker_done) — the whole point of task-update is to rescue a stranded Task so the
      // pipeline keeps moving, so the dependency chain has to be released along with it. Rather than
      // adding a new function this reuses recomputeReady, the existing pure-layer function that
      // createTask and applyWorkerDone already use. recomputeReady only promotes pending to ready
      // and never touches blocked — that property is unchanged.
      const tasks = recomputeReady(s.tasks.map((t) => (t.id === id ? nextTask : t)))
      // Completing a lifecycle Run's last ordinary Task adds its lifecycle Task in the same write (GitHub lifecycle §3.2)
      const next = nextTask.status === 'completed' ? withLifecycleTask({ ...s, tasks }, nextTask.runId, now) : { ...s, tasks }
      await deps.setState(next)
      return okBody(next.tasks.find((t) => t.id === id)!)
    }
    case 'session-task-start': {
      // A worker is executing a Jobs task, and a Run coordinator is running one — either way that
      // Run already writes its own record when it finishes (onRunFinished). Declaring a session
      // task on top would record the same work twice, once per level.
      if (isWorker || isRunCoordinator)
        return denied('a session already inside a Run cannot declare its own session task')
      if (!deps.sessionTasks) return conflict('work unit tracking is off')
      const objective = str(args.objective)
      if (!objective || objective.trim() === '') return bad('--objective is required')
      const r = await deps.sessionTasks.start(caller.sessionId, objective)
      if (!r.ok) return bad(r.reason)
      return okBody({ id: r.id, interruptedId: r.interruptedId })
    }
    case 'session-task-complete': {
      if (isWorker || isRunCoordinator)
        return denied('a session already inside a Run cannot declare its own session task')
      if (!deps.sessionTasks) return conflict('work unit tracking is off')
      const raw = args.check === undefined ? [] : (args.check as unknown[])
      if (!Array.isArray(raw)) return bad('--check must be <name>=<status>')
      const checks: SessionCheck[] = []
      for (const one of raw) {
        const parsed = parseCheckFlag(String(one))
        if ('error' in parsed) return bad(parsed.error)
        checks.push(parsed)
      }
      const r = await deps.sessionTasks.complete(caller.sessionId, {
        source: 'agent',
        checks,
        summary: str(args.summary) || undefined
      })
      // NO_ACTIVE_TASK is not a retry — it means nothing was started, and a completion must never
      // be able to bring a session task into being.
      if (!r.ok)
        return r.reason === 'NO_ACTIVE_TASK'
          ? conflict('no session task is open (one starts with /astera-task)')
          : bad(r.reason)
      return okBody({ id: r.id })
    }
    case 'session-task-cancel': {
      if (isWorker || isRunCoordinator)
        return denied('a session already inside a Run cannot declare its own session task')
      if (!deps.sessionTasks) return conflict('work unit tracking is off')
      const r = await deps.sessionTasks.cancel(caller.sessionId, str(args.reason) || undefined)
      if (!r.ok)
        return r.reason === 'NO_ACTIVE_TASK'
          ? conflict('no session task is open (one starts with /astera-task)')
          : bad(r.reason)
      return okBody({ id: r.id })
    }
    case 'dispatch-show': {
      const taskId = str(args.task)
      if (!taskId) return bad('--task is required')
      const outOfScope = taskScopeRefusal(s, caller, taskId)
      if (outOfScope) return outOfScope
      return okBody(s.dispatches.filter((d) => d.taskId === taskId).map(dispatchView))
    }
    case 'worker-start': {
      const taskId = str(args.taskId ?? args.task)
      const agent = str(args.agent)
      const account = str(args.account)
      if (!taskId) return bad('--task is required')
      if (agent !== 'claude' && agent !== 'codex') return bad('--agent must be claude|codex')
      if (!account) return bad('--account is required')
      const retryOf = str(args.retryOf) ?? undefined
      const name = str(args.name) ?? undefined
      const terminal = str(args.terminal) ?? undefined

      // Four up-front checks (task does not exist, blocked, circuit break, a dispatch already open
      // for the same task) — they duplicate what openDispatch checks again below, but that is
      // intentional: they give a clearer error at an earlier point. Since openDispatch is now
      // committed *before* the coordinator is called (below), the orphaned-session problem — "the
      // session came up but openDispatch rejected it and there is no way to clean up" — is now
      // structurally impossible: if openDispatch is rejected the coordinator is never called at all.
      const task = s.tasks.find((t) => t.id === taskId)
      if (!task) return notFound(`unknown task: ${taskId}`)
      // Its repairs are Astera's (G3c), through the repair path, never this command (G3a final review)
      if (isLifecycleTask(task)) return conflict(LIFECYCLE_NO_WORKER)
      // An external agent works it, and only Astera starts one (final review I3): an account worker would override the choice
      if (task.placement !== undefined)
        return conflict(`task ${taskId} is worked by another computer, which Astera hands it to itself; it takes no worker-start`)
      if (task.externalAgentId !== undefined)
        return conflict(`task ${taskId} is worked by the external agent ${task.externalAgentId}, which Astera starts itself; it takes no worker-start`)
      // A delegated Task is Astera's to place (`tasks delegate`, Task.hostPlaced): the dispatch loop starts its worker through
      // this command, as the app (its loop, and a person's manual Start) or the Host, and nobody else does, or a coordinator's start
      // would race the loop's for it
      if (task.hostPlaced === true && caller.sessionId !== APP_CALLER && caller.sessionId !== HOST_CALLER)
        return conflict(`task ${taskId} was delegated, and Astera starts its worker itself; it takes no worker-start`)
      if (task.status === 'blocked') return bad('task is blocked by an open gate')
      // openDispatch(state.ts) 도 이것을 거절한다 — 여기서 앞질러 보는 이유는 이 함수의 다른 앞선
      // 검사들과 같다: 코디네이터에게 더 뚜렷한 에러를 준다("전이 거절" 문구가 아니라). validating·
      // reviewing 인 Task 에 두 번째 워커를 얹지 못하게 하는 것이 이 자리다 — Run 이 convergence 를
      // 켰는지와 무관하다.
      if (task.status === 'validating' || task.status === 'reviewing')
        return bad(`task is awaiting a verdict: ${task.status}`)
      if (task.consecutiveFailures >= FAILURE_LIMIT)
        return bad(`circuit break: ${FAILURE_LIMIT} consecutive failures`)
      const openForTask = s.dispatches.find((d) => d.taskId === taskId && !d.outcome && !d.endedAt)
      if (openForTask) return bad(`dispatch already open: ${openForTask.id}`)

      const run = s.runs.find((r) => r.id === task.runId)
      const runJob = run && jobOf(s, run)
      // An Antigravity or OpenCode coordinator starts work only on its worker account, whatever Task it names; the one
      // exception is an account the person set on a Task of the Run whose slot it holds (final review I1)
      const callerJob = agentCoordinatorJobOfCaller(s, caller)
      if (callerJob) {
        const own = task.runId !== undefined && holdsAgentCoordinatorSlot(s, caller, task.runId) ? (task.accountIds ?? []) : []
        const refusedAccount = workerAccountRefusal(callerJob, [account], own)
        if (refusedAccount) return refusedAccount
      }
      // **400, not 404.** The id this command was given is the Task's, and the Task is there; what is
      // missing is the Run it points at (a definition Task has none). `send` answers the same fact 400
      // (applyWorkerDone's refusal carries no `missing`), and one fact must not exit 4 from one
      // command and 2 from the other.
      if (!run) return bad(`unknown run for task: ${taskId}`)
      // **템플릿은 자신의 Task 를 배치하지 않는다.** slotsToFill 이 이미 같은 판단을 하지만 그쪽은
      // 자동 배치 경로뿐이고, 이 명령은 사람과 코디네이터가 직접 부르는 두 번째 문이다. 여기를
      // 열어 두면 템플릿의 Task 가 completed 로 끝나고, 그러면 TTL 정리의 조건(`own.length > 0 &&
      // own.every(terminal)`, store.ts)이 템플릿에서 참이 되어 **30일 뒤 예약과 모든 회차가 조용히
      // 사라진다** — 설계 10절이 일어나지 않는다고 적어 둔 바로 그것이다.
      // 예약 Job 의 정의 Task 는 애초에 이 자리에 오지 않는다 — 정의는 runId 가 없어 Task 조회가
      // 회차를 찾지 못한다. 그래도 남겨 둔다: orchestration.json 은 손으로 고쳐진다.
      if (runJob?.schedule && run.ordinal === 0)
        return bad(`job ${run.jobId} is a schedule: it does not dispatch its own Tasks; its runs do`)

      // **동시 실행 한도.** 지금까지 이 값을 지키는 곳은 앱의 스케줄러뿐이었다(schedule.ts 의
      // slotsToFill) — 앱이 유일한 배치자였으므로 그것으로 충분했다. Run 을 코디네이터에게 넘기는
      // 순간 이것은 **LLM 이 어길 수 있는 규칙**이 되므로, 이 명령이 이미 거절하는 다른 규칙들과
      // 같은 대열에 들어간다(blocked Task, 회로 차단, 중복 Dispatch, 예약 템플릿).
      //
      // 인수 프롬프트도 같은 값을 말해 준다(handover.ts) — 문구가 1차이고 이 거절이 2차다. 문구만
      // 있으면 슬쩍 넘겨도 아무도 모르고, 거절만 있으면 코디네이터가 시행착오로 규칙을 알아내며
      // 턴을 쓴다. 그래서 지금 열린 수와 한도를 문구에 함께 적는다.
      //
      // **`--retry-of` 는 예외가 아니다.** 재시도도 새 Dispatch 를 열고 그 워커도 같은 폴더들에서
      // 돈다 — 한도를 넘겨도 되는 이유가 없다.
      const limit = runJob?.concurrency ?? DEFAULT_CONCURRENCY
      const openHere = s.dispatches.filter((d) => {
        if (d.outcome || d.endedAt) return false
        return s.tasks.find((x) => x.id === d.taskId)?.runId === run.id
      }).length
      if (openHere >= limit)
        return conflict(
          `run ${run.id} is at its concurrency limit: ${openHere} of ${limit} dispatches are open`
        )
      // The Runtime's own gate, after the Run's: a Run at its limit is told the nearer reason. This is the one place
      // every caller passes (the loop, a coordinator, a person's CLI), so it is the gate that counts; the loop's own
      // look before it only saves the worktree it would have made. A retry waits like a first start.
      const waits = heldBack(gateFigures, s)
      if (waits) return waits


      // **`--worktree` 를 생략한 호출은 "이 Run 이 일하는 자리" 를 뜻한다** — 그것은 Run 이
      // 워크트리를 가진 뒤에는 그 워크트리다. 기본값이 여기 있는 이유: 배치를 정하는 것은 부르는
      // 쪽이 아니라 Run 이다. 렌더러의 수동 띄우기 버튼이 `'current'` 를 명시하던 동안 이 기능이
      // 우회됐다 — 그 버튼이 나오는 조건이 하필 동시 실행 1 이하(= 이 기능이 존재하는 이유인 Run)
      // 여서, 사람이 누를 때마다 워커가 사용자의 프로젝트 폴더에서 돌고 그 Dispatch 가 Run
      // 워크트리를 향한 병합 재료로 세어졌다.
      //
      // 리터럴 `'current'` 는 **워크트리가 없는 Run** 에만 남는다 — 코디네이터가 끌고 가는 Run 이
      // 그것이다(앱이 워크트리를 만들어 준 적이 없다). 그 분기를 지우지 않는 이유는 설계 9절에
      // 있다: CLI 에서 사람이 `--worktree current` 를 직접 쓸 수 있다.
      //
      // **다만 앱이 스스로 돌리는 Run(`run.autoDispatch`) 은 그 분기를 타면 안 된다.** 그런 Run 은
      // 코디네이터가 없고, 앱이나 Host 가 언젠가 워크트리를 만들어 준다(exec/dispatchLoop.ts 의
      // runScheduler 가 첫 슬롯을 채우기 직전에) — `run.worktree` 가 아직 없다는 것은 "코디네이터가 원래부터 안 만든다"가 아니라
      // "아직 시작 전"이라는 뜻이다. 그 상태에서 `--worktree` 없이 이 명령이 들어오면 위 로직대로
      // `'current'` 로 떨어져 워커가 프로젝트 폴더에서 돌게 된다 — 설계 2절이 금지하는 바로 그것
      // 이다. 되돌아갈 자리가 없으니 거절한다: `--worktree` 를 **명시적으로** 준 호출(값이 무엇이든,
      // `'current'` 를 직접 써도)은 이 거절을 지나간다 — 그것은 사람이 자리를 골랐다는 뜻이고, 그
      // 선택을 막을 이유가 없다.
      //
      // **`autoDispatch` 만 보면 인계된 Run 이 이 거절에서 빠져나간다.** 사이드바 Run 을 코디네이터에게
      // 넘기는 방식이 그 깃발을 끄는 것이므로(run-start), 넘긴 뒤에는 "앱이 돌리는 Run" 검사가
      // 거짓이 된다 — 그런데 그 Run 의 워크트리를 만들어 주던 것도 앱이었다. 그래서 넘긴 Run 에서
      // `--worktree` 를 생략하면 조용히 `'current'` 로 떨어져 워커가 프로젝트 폴더에서 돈다. 사람이
      // 사이드바에서 짠 Run 임을 말하는 것은 앱이 띄우는 코디네이터(`appCoordinatorOf`: 계정이든 에이전트든)이므로 rootFromAstera 가 그것으로 함께 묻는다.
      //
      // **이것은 완전한 답이 아니다.** 넘긴 Run 에서는 앱이 첫 슬롯을 채우지 않으므로 Run 워크트리가
      // 아예 만들어지지 않고, 한도 1 인 Run 의 코디네이터는 "생략하라"는 배치 규칙을 따를 자리가
      // 없다(handover.ts 가 그렇게 말한다). 그때 이 거절이 그 사실을 **소리 내어** 말해 주므로
      // 코디네이터는 `--worktree new --name` 으로 갈 수 있다. 제대로 된 답은 인계 시점에 Run
      // 워크트리를 미리 만들어 두는 것이고, 그것은 별개 작업이다.
      if (str(args.worktree) === null && rootFromAstera(runJob, run) && !run.worktree)
        return conflict(
          `run ${run.id} has no worktree yet, so there is nowhere to run a worker without writing ` +
            `into the project folder; pass --worktree new --name <name>`
        )
      const worktree = str(args.worktree) ?? run.worktree ?? 'current'
      // **배치 규칙은 여기서 거절되지 않는다 — 문구로만 지켜진다**(handover.ts 의 인수 프롬프트).
      // 막고 싶은 것은 "병렬 워커가 한 폴더를 나눠 쓴다" 하나인데, 그것을 이 자리에서 확인할 수
      // 없다: 위 값은 **의도**('current'·'new'·경로)이고 실제 cwd 로 푸는 것은 배선이다
      // (startWorker). 이미 열린 Dispatch 의 `cwd` 와 비교하려면 그 풀이가 한 곳에 있어야 한다.
      //
      // 대신 쓸 수 있는 대용은 "한도 ≥2 인 Run 에서 --worktree 생략 금지" 였는데, 기본 한도가 3
      // 이므로 그것은 **모든 기본 Run** 에서 생략을 금지하는 셈이 되고, 생략은 오늘 문서화된
      // 정상 호출이다(이 주석 위의 기본값 단락). 대용을 넣어 보고 기존 테스트 21개가 거절당하는
      // 것으로 확인했다.
      //
      // 그래서 이 가드는 cwd 풀이를 한 곳으로 모으는 작업과 함께 와야 한다. 그때까지 병렬 Run 에
      // 잘못된 배치를 부를 수 있는 유일한 호출자는 코디네이터이고, 그에게는 규칙과 **이유**가
      // 프롬프트로 간다.

      // For a --terminal reuse the server looks up in advance which dispatch actually owned that
      // session (its cwd, provider and accountId) and passes them to the coordinator as arguments —
      // the coordinator does not read state.
      let terminalCwd: string | undefined
      let terminalProvider: Provider | undefined
      let terminalAccountId: string | undefined
      if (terminal) {
        const prev = s.dispatches.find((d) => d.sessionId === terminal)
        if (!prev) return notFound(`unknown terminal: ${terminal}`)
        // Only a session of this same Run may be reused. Finding *some* dispatch with that id was
        // the whole check before, so a coordinator that knew another run's worker session id could
        // type its Task into that run's session. Refused before openDispatch, so nothing is typed.
        const prevRunId = s.tasks.find((t) => t.id === prev.taskId)?.runId
        if (prevRunId !== run.id)
          return denied(
            `terminal ${terminal} is a session of ${prevRunId ? `run ${prevRunId}` : 'no known run'}, ` +
              `not of run ${run.id}. --terminal reuses only a session of the same run; start a fresh worker instead`
          )
        if (prev.remote) return conflict(`terminal ${terminal} is a session of ${prev.remote.computer}; start a fresh worker instead`)
        // An external agent's attempt (acp:...) has no terminal: said so here, not as the provider mismatch its placeholder would be
        if (prev.externalAgent !== undefined || prev.externalReviewer !== undefined || prev.sessionId.startsWith('acp:'))
          return conflict(
            `terminal ${terminal} is the session of the external agent ${(prev.externalAgent ?? prev.externalReviewer)?.name || (prev.externalAgent ?? prev.externalReviewer)?.id || 'an external agent'}, not a terminal; an external agent's attempt cannot be reused with --terminal, start a fresh worker instead`
          )
        terminalCwd = prev.cwd
        terminalProvider = prev.provider
        terminalAccountId = prev.accountId
      }

      // openDispatch is committed *before* the coordinator is called — the server owns OrchState and
      // the coordinator only produces side effects such as the session process and the spec file
      // (calling openDispatch from both sides killed the feature outright). sessionId is a
      // placeholder unique per call (for a reuse the already-known real sessionId is used as is) —
      // cwd and specPath are provisional and get patched to their real values once the coordinator
      // returns (below).
      const pendingSessionId = terminal ?? `pending:${randomBytes(4).toString('hex')}`
      const opened = openDispatch(
        s,
        {
          taskId,
          provider: agent,
          accountId: account,
          sessionId: pendingSessionId,
          // The folder it will work in, where that is known already: a second start in the same one has to see this one
          // there before it merges anything into it (workingInRunRoot)
          cwd: terminalCwd ?? (worktree === 'new' || worktree === 'current' ? (runJob?.cwd ?? '') : worktree),
          specPath: '',
          retryOf,
          ...(terminal ? { reusesSession: true } : {})
        },
        now
      )
      // A `--retry-of` that names nothing is the 404 that reaches here (its `unknown task` is the
      // up-front check's, already answered above from this same `s`).
      if (!opened.ok) return refused(opened)
      await deps.setState(opened.state)
      const dispatchId = opened.value.id
      const previousStatus = task.status // value to restore on rollback — the status before openDispatch moved it
      const revisionNow = revisionSectionOf(opened.state, task)

      let started: StartedWorker
      try {
        started = await deps.startWorker({
          dispatchId,
          taskId,
          title: task.title,
          spec: task.spec,
          provider: agent,
          accountId: account,
          runCwd: runJob?.cwd ?? '',
          worktree,
          name,
          terminal,
          terminalCwd,
          terminalProvider,
          terminalAccountId,
          // What the Task runs as, read off the Dispatch openDispatch just opened (workerProfileOf); not resolved here, so
          // a profile deleted since starts the worker implicit at the spawn, logged, rather than refusing it
          ...(opened.value.agentProfileId !== undefined ? { agentProfileId: opened.value.agentProfileId } : {}),
          // A sandboxed caller's worker starts in the sandbox (final fix pass, C3); the Task's or Job's own mark is the
          // wiring's (startWorkerWithChain)
          ...(callerBoxed ? { sandbox: true as const } : {}),
          // A revision past the first: its brief says what changes and quotes what the last one said (universal agents
          // Task 12)
          ...(revisionNow ? { revision: revisionNow } : {}),
          // A delegated Task's worker commits in the project folder too (a commit per revision for `tasks review`)
          ...(task.delegation !== undefined ? { delegated: true as const } : {}),
          ...(runJob?.placed ? { placed: true as const } : {}),
          // Read from `s`, before this start's own Dispatch was opened: it must not count as a worker in the root
          start: {
            root: runRootOf(run, runJob),
            ends: startEnds(s, taskId),
            merge: run.worktree !== undefined,
            busy: workingInRunRoot(s, run.id)
          }
        })
      } catch (e) {
        // Failure rollback — this is the server's transaction handling, not a pure-layer transition
        // rule. Calling closeDispatch alone would leave the Task at dispatched, and the --ready list
        // does not show those, so nothing would pick it up on its own. A Gate can reach it now:
        // recovery added the dispatched -> blocked edge to ALLOWED (core/orchestration/types.ts) and
        // core/recovery/execute.ts opens exactly that Gate when startWorker fails on it. But that is
        // for a lost worker with nobody waiting on an answer; here a caller is, so putting the Task
        // back where it was needs no question of anyone.
        // So this removes the dispatch from the array entirely and restores the Task directly to its
        // pre-openDispatch status. It also leaves no bogus status message (recording "ended without
        // reporting" when the session never even existed) — the cause of the failure is carried in
        // the bad(...) of this response.
        //
        // **Said to be a rollback only when the start says it left nothing** (`rollsBack`, A36):
        // `leftNothingBehind(e)` is true for either tag. `undoneBeforeFailing` is a `--worktree new`
        // fork the Host removed again after its spawn failed. `refusedBeforeActing` is a start the
        // Host refused before touching anything: a retiring Host, a fork a damaged worktrees.json
        // refused, or the permission setting refusing a start with no fork (follow-up round m6).
        // Then the Dispatch is gone, the Task is back where it was, and nothing on disk names this
        // call, so a keyed call keeps no receipt and the same id can really start once the cause is
        // fixed. Any other failure stays an ordinary commit and keeps its receipt, which is what the
        // receipts design pinned for a start refused for want of the app (host/orch.test.ts).
        const latest = deps.getState()
        const kept = latest.dispatches.filter((d) => d.id !== dispatchId)
        // A cancelled Task's record comes back with its status, since the start left nothing (universal agents Task 14),
        // confirmed as the stops it waits on read now: an end seen while the record was off still counts (fix round 1)
        const record =
          previousStatus === 'failed' && task.cancelled !== undefined
            ? { cancelled: { ...task.cancelled, confirmed: cancelSeen({ ...latest, dispatches: kept }, task) } }
            : {}
        const rolledBack: OrchState = {
          ...latest,
          dispatches: kept,
          tasks: latest.tasks.map((t) => (t.id === taskId ? { ...t, status: previousStatus, updatedAt: now, ...record } : t))
        }
        if (leftNothingBehind(e)) await deps.setState(rolledBack, { rollsBack: true })
        else await deps.setState(rolledBack)
        if (e instanceof StartRefused) return workNotBrought(rolledBack, run, task, e)
        return bad(`failed to start worker: ${e instanceof Error ? e.message : String(e)}`)
      }

      // Success — read the latest state again and patch this dispatch's placeholders to their real
      // values. The snapshot taken on entry (s) is deliberately not used: while waiting for the
      // coordinator a concurrent change such as another worker's worker_done may have landed on that
      // dispatch, and the patch must not overwrite those fields (outcome, endedAt, workerState) —
      // only the three fields sessionId, cwd and specPath are carried over.
      //
      // **The spec sweep reads this invariant** (host/driving.ts's tick, R22; final review M2). The
      // Host's tick sweeps `orch/specs` only while its spawner has no start in flight, and a spec
      // stays only while an open Dispatch names it. The spawner's in-flight count drops as its start
      // returns, before this patch names the spec, so the patch must land with nothing but microtask
      // hops after that: `startWorker`'s return, the `getState()` here, and `setState`, whose store
      // moves memory before its first await. An `await` of real I/O put between the start and this
      // patch (a log flush, a git probe) lets a tick land in the gap and delete the spec the worker was
      // just told to read. review.ts and repair.ts patch the same way and carry the same constraint.
      const latest = deps.getState()
      await deps.setState({
        ...latest,
        dispatches: latest.dispatches.map((d) =>
          d.id === dispatchId
            ? { ...d, sessionId: started.sessionId, cwd: started.cwd, specPath: started.specPath, ...startedSandboxKind(latest, started) }
            : d
        )
      })
      return okBody({ ...started, dispatchId })
    }
    case 'worker-show': {
      const id = str(args.dispatch)
      const d = s.dispatches.find((x) => x.id === id)
      return d ? okBody(dispatchView(d)) : notFound(`unknown dispatch: ${String(id)}`)
    }
    case 'worker-read': {
      const id = str(args.dispatch)
      if (!id) return bad('--dispatch is required')
      // An external review has no pty and no tail. Answered here, before the dep, so the app and the Host say the
      // same thing whether or not an app is attached (the Host would forward the read): an answer of the untracked
      // kind, saying where its transcript is instead (final fix wave E4).
      // An external agent's work (Phase 5 A1) the same
      const ext = s.dispatches.find((x) => x.id === id)
      const outOfScope = ext ? taskScopeRefusal(s, caller, ext.taskId) : null
      if (outOfScope) return outOfScope
      if (ext?.externalReviewer) return okBody({ output: EXTERNAL_REVIEW_NO_OUTPUT })
      if (ext?.externalAgent) return okBody({ output: EXTERNAL_WORK_NO_OUTPUT })
      if (ext?.remote) return okBody({ output: remoteWorkOutput(ext.remote) })
      return okBody({
        output: await deps.readWorker({
          dispatchId: id,
          limit: typeof args.limit === 'number' ? args.limit : undefined
        })
      })
    }
    case 'worker-release': {
      const id = str(args.dispatch)
      if (!id) return bad('--dispatch is required')
      // The only command that does not validate that the dispatch exists (the wiring logs an unknown
      // id instead) — that property is left as is, and only the retained flag is added to the
      // response. When retained, the coordinator skips killSession so **nothing actually happens**,
      // and if that is not reported the orchestrator reads the call as "cleaned up" — cleanup is
      // never skipped silently.
      const d = s.dispatches.find((x) => x.id === id)
      // 수렴 중인 Task 의 세션은 repair 를 받을 자리다(설계 §9). 지금 닫으면 same-session 이 fresh 로
      // 바뀌어 워커가 자기가 무엇을 했는지 잊는다 — 닫는 세션이 바로 그 세션이라 다음 워커는 다시
      // 처음부터다. **Dispatch 자신이 이미 끝났어도(outcome+endedAt) 세션은 살아 있을 수 있다** — 워커는
      // 보고 뒤에도 일부러 기다리는 것이 규칙이다(가이드 8절). 그래서 `d.outcome` 이 아니라 그
      // Dispatch 가 가리키는 **Task 의 지금 상태**로 판정한다. 수렴이 끝난 뒤(completed·failed·blocked)
      // 에는 지금처럼 닫는다.
      if (d) {
        const task = s.tasks.find((t) => t.id === d.taskId)
        const run = task && s.runs.find((r) => r.id === task.runId)
        const converging =
          !!(run && jobOf(s, run)?.convergence) &&
          !!task &&
          (task.status === 'validating' ||
            task.status === 'reviewing' ||
            s.dispatches.some((x) => x.taskId === task.id && x.repair !== undefined && !x.endedAt))
        if (converging) return conflict(`task ${task!.id} is still converging; release after it completes`)
      }
      await deps.releaseWorker({ dispatchId: id })
      return okBody(d?.retained === true ? { released: id, skipped: 'retained' } : { released: id })
    }
    case 'worker-retain': {
      const id = str(args.dispatch)
      const d = s.dispatches.find((x) => x.id === id)
      if (!d) return notFound(`unknown dispatch: ${String(id)}`)
      await deps.setState({
        ...s,
        dispatches: s.dispatches.map((x) => (x.id === d.id ? { ...x, retained: true } : x))
      })
      return okBody({ retained: d.id })
    }
    case 'worker-stop': {
      // Closes the session and marks it stopped. The Task is left alone —
      // the orchestrator looks at worker-show and decides for itself.
      const id = str(args.dispatch)
      const d = s.dispatches.find((x) => x.id === id)
      if (!d) return notFound(`unknown dispatch: ${String(id)}`)
      // A retained dispatch is rejected with 409. releaseWorker sees retained and skips killSession
      // (coordinator.releaseWorker), but this used to set workerState:'stopped' plus endedAt without
      // looking at that outcome — the session stays alive and keeps working while the orchestrator
      // believes it is dead, brings up a new worker in the same cwd with --retry-of, and **two
      // agents edit the same Task in the same worktree at once.** The user explicitly asked for this
      // session to be kept alive, so rejecting is the right answer.
      if (d.retained)
        return conflict(
          `dispatch is retained: ${d.id} (a session held by worker-retain is not stopped)`
        )
      // Only an open Dispatch: a closed one carrying a placeholder is a start that failed, and has
      // nothing still starting.
      const starting = !d.outcome && !d.endedAt ? stillStarting([d], now) : null
      if (starting) return starting
      if (releases(d)) await deps.releaseWorker({ dispatchId: d.id })
      await deps.setState({
        ...deps.getState(),
        dispatches: deps
          .getState()
          .dispatches.map((x) =>
            x.id === d.id
              ? { ...x, workerState: 'stopped' as const, endedAt: now, closedBy: 'stop' as const }
              : x
          )
      })
      return okBody({ stopped: d.id })
    }
    case 'worker-abandon': {
      // Does nothing remote, nothing to any process, nothing on the filesystem.
      // It accepts that the resources may still be live and only gives up tracking them.
      const id = str(args.dispatch)
      const d = s.dispatches.find((x) => x.id === id)
      if (!d) return notFound(`unknown dispatch: ${String(id)}`)
      await deps.setState({
        ...s,
        dispatches: s.dispatches.map((x) =>
          x.id === d.id
            ? { ...x, workerState: 'outcome_unknown' as const, endedAt: now, closedBy: 'abandon' as const }
            : x
        )
      })
      // 이 명령은 아무 프로세스도 건드리지 않으므로 그 세션은 살아 있을 수 있다 — Dispatch 는 닫혔고
      // 세션은 살아 있는, unregisterRolling 이 다루는 바로 그 조합이다. 추적을 포기한 일에 롤링이
      // 재개 프롬프트를 밀어 넣거나(claude) 그 세션을 죽이고 다시 띄우는(codex) 것은 이 명령이
      // 약속한 "아무것도 하지 않는다" 와 어긋난다. 이미 죽은 세션이면 무해한 no-op 이다.
      deps.unregisterRolling?.(d.sessionId)
      return okBody({ abandoned: d.id, note: 'resources may still be live' })
    }
    case 'run-use': {
      // Run binding. For now this assumes real use has exactly one Run and is left as a no-op
      // success — check falls back to latestRun(s) anyway, so for an ordinary Run the
      // result is the same.
      //
      // **That equivalence stopped being unconditional once schedules existed.** Bind a template
      // or one of its executions and check still resolves to the most recent *ordinary* Run, so
      // the two disagree. Not guarded here because this command already changes nothing; the note
      // is here so the next reader does not carry the old "the result is the same" any further
      // than it now reaches.
      const id = str(args.id)
      if (!s.runs.some((r) => r.id === id)) return notFound(`unknown run: ${String(id)}`)
      return okBody({ bound: id })
    }
    case 'send': {
      const type = str(args.type) as MessageType | null
      if (!type) return bad('--type is required')
      if (type === 'worker_done') {
        // The check lives in core (workerDoneFieldError) because the pending-reports queue has to
        // ask the same question with no server to ask — a report it queues that this would refuse
        // is a Task stalled rather than a command the worker could have fixed. Same function, so
        // the two cannot drift apart.
        const fieldError = workerDoneFieldError(args)
        if (fieldError) return bad(fieldError)
        const taskId = str(args.taskId) as string
        const dispatchId = str(args.dispatchId) as string
        const outcome = str(args.outcome) as 'succeeded' | 'failed'
        // Only ownership is checked, regardless of state — a re-send for one's own already-closed
        // dispatch is not blocked here but passed on to applyWorkerDone so it comes back as the
        // idempotent alreadyReported. Checking here whether it is still open would block that
        // idempotent response with a 403.
        if (isWorker && !myDispatchIds.has(dispatchId))
          return denied('cannot report for another dispatch')
        const reporting = s.dispatches.find((d) => d.id === dispatchId)
        // Limit probe — only when outcome is failed. handleExit alone is not enough: a claude TUI
        // that hit a limit does not die, it prints a notice and then stops, so there are sessions
        // that close only through this path, where the worker reports worker_done --outcome failed
        // itself.
        //
        // **검토 분기보다 위에 있다.** 아래에 두면 한도가 다 된 검토자의 보고는 이 탐침을 지나지
        // 못하고, 코디네이터는 "검토자가 일을 반려했다"만 읽는다 — 멀쩡한 작업에 구현자를 다시 띄워
        // 회로 차단에 한 걸음 다가가면서, 그 계정이 언제 풀리는지는 아무도 알지 못한다. 위 주석이
        // 말하는 "이 경로로만 닫히는 세션"은 검토자에게도 똑같이 있다.
        let limitResetsAt: number | null = null
        // An external agent (Phase 5 A1) runs on no account, so it has no limit to find. An account of another computer has
        // its own there, and what this one is short of has nothing to do with its failure either
        if (outcome === 'failed' && deps.probeLimit && reporting && !reporting.externalAgent && !reporting.remote) {
          // The probe reads files — a failure there must not block handling the worker's report.
          try {
            limitResetsAt = await deps.probeLimit(reporting)
          } catch (err) {
            deps.log?.(`limit probe failed dispatch=${reporting.id}: ${String(err)}`)
          }
        }
        // What the Runtime was short of as this report arrived (remote short resources design §5.7). Above the review
        // branch for the reason the limit probe is: a reviewer that failed on a full disk is no verdict on the work.
        let short: string | null = null
        if (outcome === 'failed' && deps.shortNote && reporting && !reporting.remote) {
          try {
            short = await deps.shortNote()
          } catch (err) {
            deps.log?.(`short-of-resources note failed dispatch=${reporting.id}: ${String(err)}`)
          }
        }
        /** The note as one more status message beside the worker's own report, which stays as sent. Only for a report
         *  that was taken: one sent again changed nothing, and would say it twice. */
        const withShort = (next: OrchState, taken: boolean): OrchState => {
          const task = next.tasks.find((t) => t.id === taskId)
          if (short === null || !taken || !task) return next
          return {
            ...next,
            messages: [
              ...next.messages,
              {
                id: `msg_${randomBytes(8).toString('hex')}`,
                runId: runIdOf(task),
                type: 'status' as MessageType,
                taskId,
                dispatchId,
                subject: 'failed while the Runtime was short',
                body: `The work agent reported failed; ${short}.`,
                answered: false,
                createdAt: now
              }
            ]
          }
        }
        /** limitResetsAt 을 그 Dispatch 에 싣고 같은 소식을 status 메시지로도 남긴다. 두 경로(검토
         *  보고와 구현 보고)가 같은 것을 해야 하므로 한 군데에 둔다 — 복사해 두면 한쪽만 고쳐진다.
         *
         *  Adds a status message in the same shape as closeDispatch (state.ts) — section 7 of
         *  the orchestration guide ("when limitResetsAt is set it also arrives in the inbox as a
         *  status message") applies to every path, not just the handleExit one. The worker's own
         *  worker_done message (subject, body) is left untouched — this is a separate message added
         *  alongside it. Not finding the task should be impossible (applyWorkerDone and
         *  applyReviewResult have already validated it) but is handled defensively. */
        const withLimit = (next: OrchState): OrchState => {
          if (limitResetsAt === null) return next
          const task = next.tasks.find((t) => t.id === taskId)
          return {
            ...next,
            dispatches: next.dispatches.map((d) =>
              d.id === dispatchId ? { ...d, limitResetsAt } : d
            ),
            messages: task
              ? [
                  ...next.messages,
                  {
                    // 16 hex — the same width as newId in the pure layer (types.ts). 8 hex has a
                    // collision probability of ≈1.2% over 10,000 messages, and on a collision reply
                    // answers the wrong question.
                    id: `msg_${randomBytes(8).toString('hex')}`,
                    runId: runIdOf(task),
                    type: 'status' as MessageType,
                    taskId,
                    dispatchId,
                    subject: 'session ended at a usage limit',
                    body: `limitResetsAt=${new Date(limitResetsAt).toISOString()}. After that time, a --retry-of on the same account can proceed.`,
                    answered: false,
                    createdAt: now
                  }
                ]
              : next.messages
          }
        }
        /** 방금 닫힌 Dispatch 의 세션에서 롤링 체인을 걷는다. **세션은 죽이지 않는다** — 워커는
         *  보고 뒤에도 프롬프트에서 기다리는 것이 규칙이고(가이드 8절), 체인만 남으면 롤링이 끝난
         *  일의 세션에 손을 댄다(unregisterRolling 의 JSDoc). 두 보고 경로(검토·구현)가 같은 일을
         *  해야 하므로 withLimit 과 같은 이유로 한 군데에 둔다.
         *
         *  **방금 커밋한 상태에서 sessionId 를 다시 읽는다.** 위 탐침의 await 동안 롤이 일어나
         *  Dispatch 가 새 세션으로 옮겨 갔을 수 있고(ipc.ts 의 OrchRollTap), 진입 스냅숏의 값은 그때
         *  이미 죽은 세션을 가리킨다 — 그러면 살아 있는 체인은 그대로 남는다. */
        const dropRollingChain = (): void => {
          const closed = deps.getState().dispatches.find((d) => d.id === dispatchId)
          if (closed) deps.unregisterRolling?.(closed.sessionId)
        }
        // 검토 Dispatch 의 보고는 다른 판정으로 간다. applyWorkerDone 으로 보내면 dispatched 에서만
        // 나가는 전이를 reviewing 인 Task 에 적용하려다 거절되고, 검토 결과가 어디에도 반영되지 않는다.
        if (reporting?.review) {
          // 구조화된 판정(설계 §8.2). 파일이 없으면 undefined(outcome 으로 해석), 깨졌거나 읽을 수
          // 없으면 'malformed'(Gate) — 조용히 "이슈 없음" 으로 읽지 않는다. **convergence 가 없는
          // Run 은 읽지 않는다** — applyReviewResult 는 issues 를 그 경로에서 무시하므로 읽어도
          // 헛돌고, 그 Run 의 동작은 오늘과 바이트 단위로 같아야 한다(이 파일의 다른 규율과 같다).
          //
          // **suffix(`.review.json`)를 붙이는 자리는 여기 하나뿐이다.** deps.readReviewFile 은
          // 완성된 경로를 받는다 — 배선이 또 붙이면 `….md.review.json.review.json` 을 찾다가
          // 조용히 못 찾고, 구조화된 판정 기능이 죽은 채로 아무 신호도 내지 않는다.
          const beforeReview = deps.getState()
          const reviewTask = beforeReview.tasks.find((t) => t.id === taskId)
          const reviewRun = reviewTask && beforeReview.runs.find((r) => r.id === reviewTask.runId)
          const reviewJob = reviewRun && jobOf(beforeReview, reviewRun)
          let issues: ReviewIssueInput[] | 'malformed' | undefined
          if (reviewJob?.convergence && deps.readReviewFile && reporting.specPath) {
            try {
              const text = await deps.readReviewFile(`${reporting.specPath}.review.json`)
              if (text !== null) {
                const parsed = parseReviewFile(text)
                if (parsed.ok) {
                  issues = parsed.issues
                } else {
                  issues = 'malformed'
                  deps.log?.(`review.json for dispatch=${dispatchId} is malformed: ${parsed.error}`)
                }
              }
            } catch (e) {
              issues = 'malformed'
              deps.log?.(`review.json for dispatch=${dispatchId} could not be read: ${String(e)}`)
            }
          }
          // **상태를 읽기 전에 기다린다.** repairTargetFor 도 이제 소켓을 건널 수 있고(그 선언),
          // 인자는 왼쪽부터 평가되므로 객체 리터럴 안에서 await 하면 그 await 는 위의
          // `deps.getState()` **뒤에** 일어난다 — 그 사이에 커밋된 것을 아래 setState 가 덮는다.
          // 먼저 받아 두면 그 창이 없다.
          const repairTarget = deps.repairTargetFor ? (await deps.repairTargetFor(taskId)) ?? undefined : undefined
          // **같은 이유로 여기서 받아 둔다.** `lang` 도 이제 소켓을 건널 수 있고(그 선언), 아래
          // 리터럴 안에서 await 하면 그 await 는 첫 인자인 `deps.getState()` 뒤에 일어난다 — 바로
          // 위 줄이 막 없앤 그 창을 도로 여는 셈이다.
          const gateLang = (await deps.lang?.()) ?? 'en'
          // 진입 스냅숏(s)이 아니라 지금 상태를 읽는다 — 위 탐침과 방금 파일 읽기의 await 동안 다른
          // 흐름이 커밋했을 수 있고, 낡은 스냅숏으로 부르면 setState 가 그것을 덮어 잃는다(아래 구현
          // 경로와 같은 이유).
          const r = applyReviewResult(
            deps.getState(),
            {
              taskId,
              dispatchId,
              outcome,
              subject: str(args.subject) ?? '',
              body: str(args.body) ?? '',
              ...(issues !== undefined ? { issues } : {}),
              ...(deps.repairTargetFor ? { repair: repairTarget } : {}),
              lang: gateLang
            },
            now
          )
          if (!r.ok) return refused(r)
          await deps.setState(withShort(withLimit(r.state), r.value === 'accepted'))
          // 'alreadyReported' 는 아무것도 닫지 않았다(재전송) — 그때 이미 걷혔다
          if (r.value === 'accepted') dropRollingChain()
          // 판정이 repair Dispatch 를 새로 열었으면 그 부수 효과를 시작한다(repair.ts). **커밋 뒤에만
          // 부른다** — worker-start 의 서버 분기와 같은 순서(Dispatch 먼저, 세션은 그다음)다.
          if (r.value === 'accepted') {
            const afterReview = deps.getState()
            const repairOpen = afterReview.dispatches.find(
              (x) => x.taskId === taskId && x.repair !== undefined && !x.endedAt && !x.specPath
            )
            if (repairOpen) deps.startRepair?.({ dispatchId: repairOpen.id })
          }
          return okBody(r.value)
        }
        // getState is read again here — the state may have changed during the probeLimit await
        // above, and calling applyWorkerDone with the pre-await snapshot (s) would overwrite and
        // lose that change (the same reason as in handleExit — the write inversion this has caused
        // before).
        // The language only for the one report that opens a question (a lifecycle repair reported failed, G3c1): every
        // other report must not wait on it, nor fail with it (on the Host it may be the app's answer). Read before the
        // state, so the state the report applies to is the one read last.
        const reported = s.dispatches.find((x) => x.id === dispatchId)
        const reportedTask = reported && s.tasks.find((x) => x.id === reported.taskId)
        const asks = outcome === 'failed' && reported?.repair !== undefined && reportedTask !== undefined && isLifecycleTask(reportedTask)
        const lang = asks && deps.lang ? await Promise.resolve(deps.lang()).catch(() => undefined) : undefined
        const result = applyWorkerDone(
          deps.getState(),
          {
            taskId,
            dispatchId,
            outcome,
            subject: str(args.subject) ?? '',
            body: str(args.body) ?? '',
            filesModified:
              typeof args.filesModified === 'string'
                ? args.filesModified.split(',').filter(Boolean)
                : undefined,
            // 검증기가 주입되지 않은 배선에서는 검증이 없는 것으로 동작한다. validating 으로
            // 보내면 결과를 가져다줄 것이 없어 Task 가 거기서 영원히 멈춘다(startValidation 참고).
            canValidate: !!deps.startValidation,
            // startValidation 과 같은 이유 — 주입되지 않은 배선에서는 검토가 없는 것으로 동작한다.
            canReview: !!deps.startReview,
            // A lifecycle repair reported failed asks a person, in the person's language (GitHub lifecycle G3c1)
            ...(lang ? { lang } : {})
          },
          now
        )
        if (!result.ok) return refused(result)
        await deps.setState(withShort(withLimit(result.state), result.value === 'accepted'))
        if (result.value === 'accepted') dropRollingChain() // 위 검토 경로와 같은 이유·같은 조건
        // 커밋 뒤에 부른다 — 검증이 먼저 끝나면 아직 validating 이 아닌 Task 에 결과를 쓰게 된다.
        // result.value가 'alreadyReported'인 재전송은 상태를 바꾸지 않았다(첫 호출의 커밋을 그대로
        // 다시 읽을 뿐이다) — 걸러내지 않으면 재전송마다 검증이 다시 큐에 들어가고, 그 사이 Task가
        // 재시도돼 validating으로 다시 들어왔다면 낡은 검증의 종료 코드가 새 시도를 정산해 버린다.
        const settled = deps.getState().tasks.find((t) => t.id === taskId)
        const dispatch = deps.getState().dispatches.find((d) => d.id === dispatchId)
        if (result.value === 'accepted' && settled?.status === 'validating' && dispatch)
          deps.startValidation?.({ taskId, cwd: dispatch.cwd })
        // 검증이 걸리지 않고 검토만 걸린 Task 는 여기서 곧바로 reviewing 이다. 검증이 걸린 Task 는
        // 검증이 통과한 뒤 배선의 onSettled 가 같은 일을 한다(core/orchestration/exec/validation.ts).
        else if (result.value === 'accepted' && settled?.status === 'reviewing')
          deps.startReview?.({ taskId })
        return okBody(result.value)
      }
      // status, escalation and heartbeat — recorded only, with no bearing on lifetime.
      // If a worker omits dispatchId it is filled in from that session's open dispatch (the only
      // case where the server has no way to guess which dispatch was meant, so the default is drawn
      // only from open ones). If dispatchId is given, only ownership is checked, regardless of state
      // — otherwise simply omitting dispatchId would bypass the whole "cannot send for another
      // dispatch" check. When taskId is given it must match the taskId of *the dispatch that
      // dispatchId points at* — comparing against myDispatch.taskId would make the comparison
      // impossible when sending for one's own closed dispatch, because there is no myDispatch then.
      let dispatchId = str(args.dispatchId)
      if (isWorker) {
        if (!dispatchId) {
          if (!myDispatch) return denied('no open dispatch for this session')
          dispatchId = myDispatch.id
        } else if (!myDispatchIds.has(dispatchId)) {
          return denied('cannot send for another dispatch')
        }
        const taskIdArg = str(args.taskId)
        const targetTaskId = s.dispatches.find((d) => d.id === dispatchId)?.taskId
        if (taskIdArg && targetTaskId && taskIdArg !== targetTaskId)
          return denied('cannot send for another task')
      }
      const task = s.tasks.find((t) => t.id === str(args.taskId))
      const runId = task?.runId ?? latestRun(s)?.id
      if (!runId) return bad('no run to post into')
      const next: OrchState = {
        ...s,
        messages: [
          ...s.messages,
          {
            // 16 hex — the same reason as the limit status message above
            id: `msg_${randomBytes(8).toString('hex')}`,
            runId,
            type,
            taskId: str(args.taskId) ?? undefined,
            dispatchId: dispatchId ?? undefined,
            subject: str(args.subject) ?? '',
            body: str(args.body) ?? '',
            answered: false,
            createdAt: now
          }
        ]
      }
      await deps.setState(next)
      return okBody({ sent: type })
    }
    case 'reply': {
      const id = str(args.id)
      const body = str(args.body)
      if (!id) return bad('--id is required')
      if (body === null) return bad('--body is required')
      // An external agent's permission request (Phase 5 A1) is the person's: the app, or `astera reply` from their shell.
      // An agent session (a coordinator, a worker) does not answer it for them.
      const asked = s.messages.find((m) => m.id === id)
      const askedOn = asked?.dispatchId === undefined ? undefined : s.dispatches.find((d) => d.id === asked.dispatchId)
      // A person: the app, the Host's own door, a shell with no session, or a paired computer's person (final review M9)
      const person =
        !agentCaller(caller) &&
        (caller.sessionId === '' || caller.sessionId === APP_CALLER || caller.sessionId === HOST_CALLER || caller.role === 'controller')
      if (askedOn?.externalAgent && !person)
        return denied('a person answers an external agent’s permission request, in the app or with astera reply from their own shell')
      return commit(applyReply(s, { messageId: id, body }, now))
    }
    case 'check': {
      const runId = str(args.run) ?? latestRun(s)?.id
      if (!runId) return bad('no run exists')
      // **A named Run that is not there is a 404, before anything is acked or waited on.**
      // nextDelivery does not look the Run up — it only filters by it — so a mistyped `--run`
      // answered an empty batch, and with `--wait` sat out the whole deadline, on the command a
      // coordinator calls in a loop.
      if (!s.runs.some((r) => r.id === runId)) return notFound(`unknown run: ${runId}`)
      if (str(args.ack)) {
        const acked = ackDelivery(s, { deliveryId: str(args.ack)! }, now)
        // **The 404 carries the Run it was checked against**, so the CLI's next step can be
        // `check --run <runId>` (cliOutput.ts, STEPS.NOT_FOUND), which hands back the batch still
        // unacknowledged and its deliveryId. The `--run` 404 above carries none: that Run is not there.
        if (!acked.ok) return acked.missing ? { status: 404, body: { error: acked.error, runId } } : bad(acked.error)
        await deps.setState(acked.state)
      }
      // **이 받은편지함을 읽는 세션이 이 회차를 몬다**(spec E3). handoff 로 새 세션이 이어받으면 그 세션이
      // 적힌다. ack 를 커밋한 **뒤의** 상태에 적는다 — `s` 는 ack 전의 것이라 그 위에 쓰면 ack 가 지워진다.
      // **`--run` 으로 회차를 지목했을 때만 적는다**(최종 리뷰 I1). 없으면 앱 전체의 마지막 회차를 읽는데,
      // 그것은 이 세션의 run-create 뒤에 사이드바에서 만든 남의 회차일 수 있다 — 적으면 그 회차의 그물이
      // 이 세션이 사는 동안 꺼진다.
      if (fromAgentSession && str(args.run) !== null) {
        const taken = recordExternalCoordinator(deps.getState(), { runId, sessionId: caller.sessionId })
        if (taken.ok && taken.value !== null) await deps.setState(taken.state)
      }
      const types =
        typeof args.types === 'string' ? (args.types.split(',') as MessageType[]) : undefined
      // The same logic is used whether or not wait was requested. pollUntil's probe has to be a
      // synchronous function, so take() does not commit — it only holds on to "the state to
      // commit", and deps.setState is awaited exactly once after leaving the polling loop.
      // Returning the response without awaiting setState would let the disk write of an overlapping
      // second setState land before this one, so this batch creation could be lost on disk. A
      // pure-layer error (r.ok === false) is kept distinct rather than folded into null —
      // otherwise the wait path would mistake the error for "no batch yet" and poll uselessly until
      // the deadline.
      type Taken =
        | { kind: 'batch'; state: OrchState; body: { deliveryId: string; count: number; messages: unknown[] } }
        | { kind: 'error'; error: string }
      // A state that had nothing to deliver has nothing on the next 50 ms probe either (audit OR-6): `now` only
      // stamps a delivery that is made, so the answer "none" is the state's alone.
      let emptyIn: OrchState | null = null
      const take = (): Taken | null => {
        const cur = deps.getState()
        if (cur === emptyIn) return null
        const r = nextDelivery(cur, { runId, types }, now)
        if (!r.ok) return { kind: 'error', error: r.error }
        if (r.value === null) {
          emptyIn = cur
          return null
        }
        return {
          kind: 'batch',
          state: r.state,
          body: {
            deliveryId: r.value.delivery.id,
            count: r.value.messages.length,
            messages: r.value.messages
          }
        }
      }
      const commitTaken = async (t: Taken): Promise<Reply> => {
        if (t.kind === 'error') return bad(t.error)
        await deps.setState(t.state)
        return okBody(t.body)
      }
      if (args.wait !== true) {
        const got = take()
        return got ? commitTaken(got) : okBody({ count: 0, messages: [] })
      }
      const timeoutMs =
        typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_CHECK_TIMEOUT_MS
      // **The wait is recorded while it is in flight** (final round 2, I-A): it is the one sure sign that
      // a coordinator is parked rather than thinking, which a fire asks before it replaces its Run.
      const leave = deps.enterCheckWait?.(runId, caller.sessionId)
      let waited: Awaited<ReturnType<typeof pollUntil<Taken>>>
      try {
        waited = await pollUntil(take, timeoutMs)
      } finally {
        leave?.()
      }
      if ('value' in waited) return commitTaken(waited.value)
      return okBody({ count: 0, messages: [], timedOut: true })
    }
    case 'inbox': {
      const limit = typeof args.limit === 'number' ? args.limit : 50
      return okBody(s.messages.slice(-limit))
    }
    case 'ask': {
      const timeoutMs =
        typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_ASK_TIMEOUT_MS
      // --resume: does not create a new question, it keeps waiting on an existing one.
      let questionId = str(args.resume)
      if (questionId) {
        // The resume target has to be validated three ways (without them a nonexistent id folds into
        // "an answer arrived (with no content)" and the worker moves on, leaving a genuinely
        // unanswered question behind): does it exist; is it of type question (passing the id of some
        // other message such as worker_done or status makes answered read as true/false by accident
        // and yields a wrong result); and does this session own that question's dispatch (the same
        // myDispatchIds boundary as the send and ask creation paths — otherwise a worker could peek
        // at the coordinator's answer to another worker's question).
        //
        // **For a worker, ownership comes first, and a missing id is answered the same** (R3): 403
        // whether the message is not there or belongs to another dispatch, before the type is
        // looked at. Otherwise the 404/400/403 split tells a worker which ids exist elsewhere and
        // what kind of message each one is. A worker's own dispatch still gets the 400 for a
        // message that is not a question. A non-worker (the coordinator, a shell) keeps 404 and 400.
        const q = s.messages.find((m) => m.id === questionId)
        if (isWorker && (!q || !myDispatchIds.has(q.dispatchId ?? '')))
          return denied('cannot resume a question for another dispatch')
        if (!q) return notFound(`unknown question: ${questionId}`)
        if (q.type !== 'question') return bad(`not a question: ${questionId}`)
      } else {
        const taskId = str(args.taskId)
        const dispatchId = str(args.dispatchId) ?? myDispatch?.id ?? null
        const question = str(args.question)
        if (!question) return bad('--question or --resume is required')
        if (!taskId || !dispatchId) return bad('--task-id and --dispatch-id are required')
        // Only ownership is checked, regardless of state (the same reason as worker_done in send) —
        // an ask for one's own closed dispatch is not blocked here but passed on to createQuestion.
        // createQuestion already rejects it more precisely with 'dispatch already settled'.
        if (isWorker && !myDispatchIds.has(dispatchId))
          return denied('cannot ask for another dispatch')
        const created = createQuestion(
          s,
          {
            taskId,
            dispatchId,
            question,
            options: typeof args.options === 'string' ? args.options.split(',') : undefined
          },
          now
        )
        if (!created.ok) return refused(created)
        await deps.setState(created.state)
        questionId = created.value.id
      }
      const probe = ():
        | { answered: true; answer: string }
        | { answered: false; abandoned: true }
        | null => {
        const st = deps.getState()
        const q = st.messages.find((m) => m.id === questionId)
        // The question is gone — reset, the only path that deletes messages past this point, is
        // rejected while even one dispatch is open (the reset guard), so this is unreachable while
        // this question's dispatch is open. It is still not folded into an answer but guarded as
        // abandoned.
        if (!q) return { answered: false, abandoned: true }
        // Invariant: a real answerBody can never be the empty string — reply turns '' into null via
        // str(args.body) and rejects it with 400 (the 'reply' branch above). The fake settlement
        // that settlePendingQuestions (state.ts) leaves on an unanswered question when a dispatch
        // goes terminal is always answerBody:''. Without that distinction, once a real answer has
        // arrived and the dispatch then goes terminal for an unrelated reason (a parallel
        // worker_done from the same worker, worker-stop, worker-abandon), the terminal check would
        // fire first and mask the real answer that already arrived as abandoned — a regression
        // introduced by an earlier fix. So the real answer has to be checked before the dispatch
        // state.
        if (q.answered && (q.answerBody ?? '') !== '') return { answered: true, answer: q.answerBody! }
        const dispatch = st.dispatches.find((d) => d.id === q.dispatchId)
        // The dispatch has gone terminal (outcome or endedAt) — worker-stop, worker-abandon and
        // restart cleanup do not call settlePendingQuestions, so the question is left unanswered;
        // applyWorkerDone does call it, but the answer it leaves is not a real answer, it is a
        // settlement with ''. In both cases there is nobody left to answer (and the check above has
        // already established this is not a real answer), so bail out early as abandoned.
        if (dispatch && (dispatch.outcome || dispatch.endedAt))
          return { answered: false, abandoned: true }
        // Reaching here with q.answered set can only be the empty answerBody left by
        // settlePendingQuestions (and even in the extremely narrow window where the dispatch goes
        // terminal between the terminal check and this one while it was still alive, the dispatch
        // terminal check above catches it as abandoned on the very next polling tick).
        return q.answered ? { answered: false, abandoned: true } : null
      }
      const waited = await pollUntil(probe, timeoutMs)
      if ('value' in waited) return okBody({ ...waited.value, questionId })
      return okBody({ answered: false, timedOut: true, questionId })
    }
    case 'gate-create': {
      const taskId = str(args.task)
      const question = str(args.question)
      if (!taskId) return bad('--task is required')
      if (!question) return bad('--question is required')
      return commit(
        createGate(
          s,
          {
            taskId,
            question,
            options: Array.isArray(args.options) ? (args.options as string[]) : undefined
          },
          now
        )
      )
    }
    case 'gate-resolve': {
      const gateId = str(args.id)
      const resolution = str(args.resolution)
      if (!gateId) return bad('--id is required')
      if (!resolution) return bad('--resolution is required')
      const gate = s.gates.find((g) => g.id === gateId)
      // **What a Task on another computer asks is only answered here** (several-remotes design §13): the driver takes the
      // answer there, and what it does to the Task is that computer's to do. A person's, as it is there
      const far = gate?.status === 'open' ? askedBy(s, gateId) : undefined
      if (gate && far) {
        if (agentCaller(caller))
          return denied(withUnsaidNote(caller, `a person answers what a task on another computer asks: in the app, or with \`astera questions answer\` from their own shell`))
        if (gate.kind === 'check-unavailable' && gate.options && !gate.options.includes(resolution)) return bad(`answer one of ${gate.options.join(', ')}`)
        const answered: Gate = { ...gate, status: 'resolved', resolution, resolvedAt: now }
        await deps.setState({ ...s, gates: s.gates.map((g) => (g.id === gateId ? answered : g)) })
        return okBody(answered satisfies AnsweredQuestion)
      }
      // **A GitHub question takes only the answers it offers, and acts on its round** (GitHub lifecycle G3b2): the plain
      // resolve below would start a fresh round and lose the wait a person chose to keep
      if (gate && isGitHubGateKind(gate.kind) && gate.status === 'open') {
        const offered = gate.options ?? []
        if (!offered.includes(resolution)) return bad(`answer one of ${offered.join(', ')}`)
        const task = s.tasks.find((t) => t.id === gate.taskId)
        // Refused before anything moves (G3b2 final review M1): another question still holds the Task
        const other = s.gates.find((g) => g.taskId === gate.taskId && g.status === 'open' && g.id !== gate.id)
        if (other) return conflict(`another question about this Task is still open: ${other.id}`)
        // continue brings the commits Astera did not push into the Run root before the fresh round's first check reads it
        if (resolution === 'continue' && task?.status === 'blocked') {
          const root = s.runs.find((r) => r.id === task.runId)?.worktree
          const info = root === undefined ? null : (deps.github?.worktreeOf?.(root) ?? null)
          if (!deps.github?.fastForward || root === undefined || !info) return conflict('The Run’s branch cannot be brought up to date here')
          const ff = await deps.github.fastForward(root, info.branch)
          if (!ff.ok) return conflict(`The Run’s branch could not be brought up to date with GitHub: ${ff.message}`)
        }
        // rerun reruns the failed Actions run of the waited head before the round waits again (G4, design §4.6); a run
        // already going again is waited on as it is (L16), and the rerun's record is written with the answer
        let rerun: RunGitHubPatch['rerun']
        if (resolution === 'rerun' && task?.status === 'blocked') {
          const target = rerunTargetOf(s, task)
          if (typeof target === 'string') return conflict(target)
          if (!deps.github) return conflict(NO_GITHUB_HERE)
          const r = await rerunFailed(deps.github.run, target.cwd, target.ciRunId, target.repo)
          if (!r.ok && !r.running) return ghRefusal(r)
          if (r.ok) rerun = { ciRunId: target.ciRunId, attempt: target.attempt, sha: target.sha, check: target.check, externalId: target.externalId, by: 'person' }
        }
        const answered = answerGitHubGate(deps.getState(), { gateId, resolution }, now)
        // A rerun GitHub already took is kept whatever the answer meets
        const kept = (base: OrchState): OrchState => {
          if (!rerun || task?.runId === undefined) return base
          const recorded = recordRunGitHub(base, task.runId, { rerun }, now)
          return recorded.ok ? recorded.state : base
        }
        // A refusal of the moment (the question answered meanwhile, another one open) is a conflict, as check-unavailable's
        if (!answered.ok) {
          if (rerun) await deps.setState(kept(deps.getState()))
          return answered.missing ? refused(answered) : conflict(answered.error)
        }
        deps.log?.(`gate-resolve: task=${gate.taskId} ${resolution} on a ${gate.kind} Gate`)
        await deps.setState(kept(answered.state))
        return okBody(answered.value.gate satisfies AnsweredQuestion)
      }
      // **A check that could not be made takes the answers it offers and no other** (plugin Phase 5 C9; GitHub CI is
      // never skipped, G3b2): the plain resolve below would move the Task to ready, and a worker would redo work that is done.
      if (gate?.kind === 'check-unavailable' && gate.status === 'open') {
        const offered: readonly string[] = gate.options ?? CHECK_UNAVAILABLE_OPTIONS
        if (!isCheckUnavailableAnswer(resolution) || !offered.includes(resolution)) return bad(`answer one of ${offered.join(', ')}`)
        if (resolution !== 'mark-failed' && !deps.startValidation) return conflict('the checks cannot be run here')
        const answered = answerCheckUnavailable(s, { gateId, resolution }, now)
        if (!answered.ok) return answered.missing ? refused(answered) : conflict(answered.error)
        deps.log?.(`gate-resolve: task=${gate.taskId} blocked -> ${resolution === 'mark-failed' ? 'failed' : 'validating'} (${resolution} on a check-unavailable Gate)`)
        await deps.setState(answered.state)
        // After the commit, as every start of checks is: the Task is validating before the runner reads it
        if (answered.value.revalidate) deps.startValidation?.(answered.value.revalidate)
        return okBody(answered.value.gate satisfies AnsweredQuestion)
      }
      const r = resolveGate(s, { gateId, resolution }, now)
      if (!r.ok) return refused(r)
      // 소진 Gate 의 두 답(설계 §5.2). **다른 모든 Gate·다른 모든 resolution 은 지금처럼 풀린다** —
      // 이 갈래는 kind 가 'convergence-exhausted' 이고 이번 호출이 실제로 그 Gate 를 닫았을 때만
      // 탄다(위 snapshot 의 `gate.status === 'open'`; resolveGate 는 이미 resolved 인 Gate 를 다시
      // 부르면 no-op 이다). gate 가 있으면 r.ok 이므로(resolveGate 도 같은 gateId 로 같은 s 를
      // 찾는다) 아래 `gate!` 는 안전하다.
      const exhaustedOpen = gate?.kind === 'convergence-exhausted' && gate.status === 'open'
      // mark-failed 는 task-update 와 같은 전이표 우회다(회로 카운터는 그대로 둔다 — 이것은 구제가
      // 아니라 포기다) — **resolveGate 의 커밋과 한 번에 묶는다.** resolveGate 는 이미 blocked ->
      // pending(그리고 recomputeReady 가 deps 없는 Task 를 ready 로) 을 정했다; 그 상태를 먼저
      // 커밋하고 나중에 failed 로 또 한 번 덮어쓰면, 그 사이 창에서 Task 가 ready 로 보인다 —
      // autoDispatch 를 켠 Run 의 스케줄러(slotsToFill)가 사람이 방금 포기한 Task 에 워커를 띄울 수
      // 있는 창이다.
      let finalState = r.state
      if (exhaustedOpen && resolution === 'mark-failed') {
        const before = r.state.tasks.find((t) => t.id === gate!.taskId)?.status
        const allowedByTable = before !== undefined && (before === 'failed' || canTransition(before, 'failed'))
        deps.log?.(
          `gate-resolve: task=${gate!.taskId} ${before ?? '?'} -> failed (mark-failed on an exhausted Gate, table-allowed=${allowedByTable})`
        )
        finalState = {
          ...finalState,
          tasks: finalState.tasks.map((t) =>
            t.id === gate!.taskId ? { ...t, status: 'failed' as const, updatedAt: now } : t
          )
        }
      }
      // retry-once opens its Dispatch on the answered state and commits both at once (G3c1 final review M4): committed
      // apart, the Task would show ready in between, and the loop could start a lifecycle Task's fresh round
      // (lifecycleToStart) or place an ordinary one (slotsToFill) instead of the repair a person asked for
      const retrying = exhaustedOpen && resolution === 'retry-once' && deps.repairOnce !== undefined
      const retried = retrying ? await deps.repairOnce!({ taskId: gate!.taskId, from: finalState }) : undefined
      // A retry-once that opened nothing committed nothing: the answer is recorded here
      if (!retried?.ok) await deps.setState(finalState)
      // retry-once 는 repair.ts 의 repairOnce — **그 Dispatch 커밋까지만 기다린다.** repairOnce 는
      // Dispatch 를 열어 커밋한 뒤에야 resolve 하고, 부수 효과(spec 파일 쓰기, 세션 띄우기)는
      // 백그라운드로 넘긴다(repair.ts 의 주석). 여기서 기다리지 않으면 이 응답이 먼저 나가고, 그
      // 사이 Task 는 ready 에 Dispatch 없이 있어 worker-release·worker-start 가 그 창으로 같은
      // 세션(same-session repair 가 노리는 바로 그 세션)에 슬쩍 들어올 수 있다.
      //
      // **실패를 응답에 싣는다(전체 브랜치 리뷰, Finding 5).** 이 Task 를 막는 다른 Gate 가 이미
      // 열려 있으면(openDispatch 의 "task is blocked by an open gate") repairOnce 는 아무것도 열지
      // 못한 채 그 사실을 로그만 하고 돌아온다 — 이 Gate 자체는 정상적으로 풀렸으니 200 이 맞지만,
      // 사람의 "한 번 더" 가 조용히 무효가 된 사실까지 감추면 안 된다.
      if (retried && !retried.ok)
        return okBody({ ...r.value, retryOnceFailed: retried.error } satisfies AnsweredQuestion)
      return okBody(r.value satisfies AnsweredQuestion)
    }
    /**
     * **A person asks a Task to fix the findings they chose** (Phase 3 design §5 Part 1 item 4). For this machine's app and a
     * person's own shell: an agent is refused, and MCP, controllers and plugins never get here (no gate lists it). The
     * findings come as references (core/problems/findingRef.ts); the app sends each one's words as the person saw them,
     * the CLI only the references, whose words come from the Task's own findings (taskFindings); with none named, every
     * finding the Task has. Which Tasks take it is taskRepair.ts's rule, refused with its reason (409) otherwise;
     * `--dry-run` answers that verdict and changes nothing. The Task goes back to ready (a failed or completed one, past
     * the transition table as mark-failed goes, or a blocked one through its exhausted repairs Gate's retry-once) in the
     * state handed to repairOnce, which opens the repair Dispatch on it and commits both at once, as retry-once does.
     */
    case 'tasks-repair': {
      if (agentCaller(caller))
        return denied(withUnsaidNote(caller, 'tasks repair is for a person: ask from the app or your own shell, not from inside an agent session'))
      const taskId = str(args.task)
      if (!taskId) return bad('--task is required')
      const task = s.tasks.find((t) => t.id === taskId)
      if (!task) return notFound(`unknown task: ${taskId}`)
      const named = args.finding === undefined ? [] : Array.isArray(args.finding) ? args.finding : [args.finding]
      if (!named.every((x): x is string => typeof x === 'string' && x !== '')) return bad('--finding needs a finding reference')
      const texts = args.texts !== null && typeof args.texts === 'object' && !Array.isArray(args.texts) ? (args.texts as Record<string, unknown>) : {}
      const own = taskFindings(task, taskFoldersOf(s, task))
      // With none named, every finding but the ones a person dismissed (Phase 3 Part 1b)
      const asked: AskedFinding[] = named.length === 0 ? own.filter((f) => task.findingStates?.[f.ref]?.state !== 'dismissed') : []
      const unknown: string[] = []
      for (const ref of named) {
        const given = texts[ref]
        const ownText = own.find((f) => f.ref === ref)?.text
        if (typeof given === 'string' && given.trim() !== '') asked.push({ ref, text: given })
        else if (ownText !== undefined) asked.push({ ref, text: ownText })
        else unknown.push(ref)
      }
      if (unknown.length > 0) return bad(`not a finding of task ${taskId}: ${unknown.join(', ')}`)
      if (asked.length === 0) return bad(`task ${taskId} has no findings to fix; name one with --finding`)
      // On another computer there is no session here to repair in and no folder to check: a next attempt there, sent back with
      // what is wrong, from the last one's commits
      if (task.placement) {
        const instruction = repairInstruction(capAsked(asked), task.checks ?? [])
        const plan = planRevision(s, taskId, instruction, 'person', now, { folderExists: isFolder })
        if (!plan.ok) return { status: plan.status, body: { error: plan.error } }
        const how = { taskId, via: 'revision', asked: capAsked(asked).length }
        if (args.dryRun === true) return okBody(how)
        await deps.setState(plan.next)
        return okBody({ ...how, revision: revisionOf(plan.next.tasks.find((t) => t.id === taskId)!) })
      }
      const verdict = repairEligibility(s, taskId, isFolder)
      // `reason`, the word the CLI's envelope carries in `details` (cliOutput.ts refusalDetailsOf)
      if (!verdict.ok) return { status: 409, body: { error: verdict.detail, reason: verdict.reason } }
      if (args.dryRun === true) return okBody({ taskId, via: verdict.via, asked: capAsked(asked).length })
      if (!deps.repairOnce) return conflict('a repair cannot be opened here')
      let from: OrchState
      if (verdict.via === 'exhausted-gate') {
        const r = resolveGate(s, { gateId: verdict.gateId as string, resolution: 'retry-once' }, now)
        if (!r.ok) return refused(r)
        from = r.state
      } else from = readyForRepair(s, taskId, now)
      const opened = await deps.repairOnce({ taskId, from, asked })
      // Nothing was committed: the Task and its Gate stay as they were
      if (!opened.ok) return conflict(`the repair could not be opened: ${opened.error}`)
      const d = deps
        .getState()
        .dispatches.filter((x) => x.taskId === taskId && x.askedFindings !== undefined)
        .at(-1)
      // How many findings rode, one per reference and at most ASKED_FINDINGS_MAX (final review M11)
      return okBody({ taskId, via: verdict.via, ...(d ? { repairDispatchId: d.id } : {}), asked: capAsked(asked).length })
    }
    /**
     * A finished Task's own checks once more (mobile results, design 4): their results replace the last ones, and nothing
     * else of the Task moves. Which Tasks take it is recheck.ts's rule, refused with its reason (409) otherwise.
     */
    case 'tasks-recheck': {
      if (agentCaller(caller))
        return denied(withUnsaidNote(caller, 'tasks recheck is for a person: ask from the app or your own shell, not from inside an agent session'))
      const taskId = str(args.task)
      if (!taskId) return bad('--task is required')
      const task = s.tasks.find((t) => t.id === taskId)
      if (!task) return notFound(`unknown task: ${taskId}`)
      const plan = planRecheck(s, taskId, now, { folderExists: isFolder })
      if (!plan.ok) return { status: 409, body: { error: plan.error, reason: plan.why } }
      if (!deps.recheck) return conflict('the checks cannot be run here')
      const begun = await deps.recheck({ taskId })
      if (!begun.ok) return { status: 409, body: { error: `the checks could not be run again: ${begun.error}`, ...(begun.why !== undefined ? { reason: begun.why } : {}) } }
      return okBody({ taskId, checks: recheckIdsOf(task).length })
    }
    /**
     * A Task's findings and where each stands (Phase 3 Part 1b): its findings now, as taskFindings lists them (open when
     * no person acted on them), then the ones a person acted on that it no longer has. A read, anyone's.
     */
    case 'tasks-findings': {
      const taskId = str(args.task)
      if (!taskId) return bad('--task is required')
      const task = s.tasks.find((t) => t.id === taskId)
      if (!task) return notFound(`unknown task: ${taskId}`)
      const recs = task.findingStates ?? {}
      const own = taskFindings(task, taskFoldersOf(s, task))
      const current = new Set(own.map((f) => f.ref))
      const row = (ref: string, text?: string) => {
        const r = recs[ref]
        return { ref, state: r?.state ?? 'open', ...(text !== undefined ? { text } : {}), ...(r?.note !== undefined ? { note: r.note } : {}), changes: r?.history.length ?? 0 }
      }
      return okBody({ taskId, findings: [...own.map((f) => row(f.ref, f.text)), ...Object.keys(recs).filter((ref) => !current.has(ref)).map((ref) => row(ref))] })
    }
    /**
     * A person setting findings aside, with a note, or taking that back (Phase 3 Part 1b). A dismissed finding stays on
     * the list, dimmed, no round moves it, and it changes no verdict: checks, Gates and the automatic repairs never read
     * it. An agent could hide a problem this way, so only a person's callers reach it. Undismissing puts each back where
     * it was before its dismissal.
     */
    case 'tasks-dismiss':
    case 'tasks-undismiss': {
      const dismiss = cmd === 'tasks-dismiss'
      const verb = dismiss ? 'dismiss' : 'undismiss'
      if (agentCaller(caller)) return denied(withUnsaidNote(caller, `tasks ${verb} is for a person: ask from the app or your own shell, not from inside an agent session`))
      const taskId = str(args.task)
      if (!taskId) return bad('--task is required')
      const task = s.tasks.find((t) => t.id === taskId)
      if (!task) return notFound(`unknown task: ${taskId}`)
      const named = args.finding === undefined ? [] : Array.isArray(args.finding) ? args.finding : [args.finding]
      if (named.length === 0) return bad('--finding is required')
      if (!named.every((x): x is string => typeof x === 'string' && x !== '')) return bad('--finding needs a finding reference')
      const refs = [...new Set(named)]
      const note = dismiss ? cleanNote(typeof args.note === 'string' ? args.note : '') : ''
      if (dismiss && note === '') return bad('--note is required')
      const recs = { ...(task.findingStates ?? {}) }
      const folders = taskFoldersOf(s, task)
      if (dismiss) {
        // What its Problems rows show now, the row for a check's unlisted findings included; not a finding it no longer
        // has (final review I4, I5)
        const known = taskRowRefs(task, folders)
        const unknown = refs.filter((ref) => !known.has(ref))
        if (unknown.length > 0) return bad(`not a finding of task ${taskId}: ${unknown.join(', ')}`)
      } else {
        const not = refs.filter((ref) => recs[ref]?.state !== 'dismissed')
        if (not.length > 0) return bad(`not dismissed: ${not.join(', ')}`)
      }
      const revision = findingRevision(s, taskId)
      for (const ref of refs) {
        const rec = recs[ref]
        // Back to what still holds (final review I4): a repair only while an attempt carries it, waiting for the checks
        // only while they run, else open, which the next round settles; never verified, which no person sets
        const before = [...(rec?.history ?? [])].reverse().find((c) => c.to === 'dismissed')?.from
        const repairing = s.dispatches.some((d) => d.taskId === taskId && d.endedAt === undefined && d.askedFindings?.some((f) => f.ref === ref) === true)
        const checking = before === 'resolved-pending-verification' && (task.status === 'validating' || task.status === 'reviewing')
        const to = dismiss ? 'dismissed' : repairing ? 'repair-requested' : checking ? 'resolved-pending-verification' : 'open'
        recs[ref] = moveFinding(rec, ref, to, { at: now, by: 'person', ...(revision !== undefined ? { revision } : {}), ...(dismiss ? { note } : {}) }, findingSourceOf(task, folders, ref))
      }
      await deps.setState({ ...s, tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, findingStates: recs } : t)) })
      return okBody(dismiss ? { taskId, dismissed: refs.length } : { taskId, undismissed: refs.length })
    }
    /** 질문에 답한다 — `gate-resolve` 의 공개 이름(공개 CLI 설계 §5 Phase B).
     *  답을 받는 플래그 이름도 사람의 말로 바뀐다(`--answer`). 서버 안에서는 한 자리로 간다 —
     *  같은 일을 두 번 적지 않는다. */
    case 'questions-answer': {
      const answer = str(args.answer) ?? str(args.resolution)
      if (!answer) return bad('--answer is required')
      // The permission an agent working on a Task asks for is a message, answered through `reply` and its rule of who may
      const asked = permissionQuestions(s).find((q) => q.question.id === args.id)
      if (asked) {
        const { question } = asked
        // The first answer stands. One closed with none was its attempt's, which is over
        if (question.resolution === undefined) {
          if (!asked.open) return { status: 409, body: { error: `question ${question.id} is not open: the agent that asked it has stopped`, reason: 'not-open' } }
          if (question.options && !question.options.includes(answer)) return bad(`answer one of ${question.options.join(', ')}`)
          const r = await handleCommand(deps, caller, 'reply', { id: question.id, body: answer })
          if (r.status !== 200) return r
        }
        return okBody(permissionQuestions(deps.getState()).find((q) => q.question.id === question.id)?.question ?? { ...question, status: 'resolved', resolution: answer })
      }
      return handleCommand(deps, caller, 'gate-resolve', { id: args.id, resolution: answer })
    }
    case 'questions-get': {
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const gate = s.gates.find((g) => g.id === id)
      return gate ? okBody(gate) : notFound(`unknown question: ${id}`)
    }
    case 'questions-list': {
      let gates = s.gates
      // `--run` (CLI spec §19): a named run that is not there is a 404, for the reason tasks-list gives.
      if (args.run !== undefined) {
        const run = str(args.run)
        if (run === null) return bad('--run needs a value: the run id')
        if (!s.runs.some((r) => r.id === run)) return notFound(`unknown run: ${run}`)
        gates = gates.filter((g) => g.runId === run)
      }
      if (str(args.task)) gates = gates.filter((g) => g.taskId === args.task)
      // An unknown value used to list nothing at exit 0, which reads as "no such questions".
      const status = enumFilter('status', args.status, ['open', 'resolved'] as const)
      if ('error' in status) return bad(status.error)
      if (status.value !== undefined) gates = gates.filter((g) => g.status === status.value)
      return okBody(gates)
    }
    // **오케스트레이터가 거기 있는가, 그리고 무엇이 돌고 있는가**(공개 CLI 설계 §5). 이 명령에
    // 닿았다는 것이 이미 "Host 가 있다" 의 답이다 — 없으면 CLI 가 접속에서 걸리거나(HOST_NOT_RUNNING)
    // 아무도 쓰지 않는 상태 파일로 대신 답한다(stateFile.ts).
    //
    // 세는 것은 사람이 한 화면에서 보고 싶은 넷이다. 질문을 따로 세는 이유는 그것만이 **사람을
    // 기다리는** 수이기 때문이다 — CI 가 분기하는 값이고(명세 §19), 그래서 `wait` 의 종료 코드
    // 8 과 같은 것을 센다.
    case 'status': {
      const openGates = s.gates.filter((g) => g.status === 'open')
      const waiting = new Set(openGates.map((g) => g.runId))
      return okBody({
        running: true,
        pid: process.pid,
        version: deps.appVersion?.() ?? null,
        protocol: CLI_PROTOCOL,
        projects: s.projects.length,
        jobs: s.jobs.length,
        // 일이 도는 회차 — `host stop` 의 거절과 Host 의 유휴 종료가 세는 것과 **같은 규칙**이다
        // (running.ts 의 runningRunCount, 감사 #100). 예전에는 끝나지 않은 회차(outcomeOf)를 세어,
        // 아직 시작하지 않은 계획도 도는 것으로 적으면서 Host 는 그 회차를 두고 떠났다.
        runsRunning: runningRunCount(s),
        runsWaitingForInput: waiting.size,
        questionsOpen: openGates.length,
        sessionsRunning: deps.runningSessions?.() ?? null
      })
    }
    // CLI 는 자기 버전을 빌드에서 받아 알고 있다(§4) — 여기서 답하는 것은 앱 쪽 값이다.
    case 'version':
      return okBody({ version: deps.appVersion?.() ?? null, protocol: CLI_PROTOCOL })
    /**
     * The agents Astera knows (universal agents Task 6), answered by the Host's agents (host/agents.ts). list and
     * inspect start nothing; doctor asks a program its version. `--probe` starts the agent and opens a session with it,
     * which is a person's to do, so it is refused to an agent's shell, an MCP client and a plugin by the same check
     * `tasks dismiss` makes, before anything is read or started.
     */
    case 'agents-list':
    case 'agents-inspect':
    case 'agents-doctor':
    case 'agents-check-record': {
      // The app's Test result, kept by the Host (no verb, no MCP tool): only the app, with no session, may send it
      if (routed === 'agents-check-record' && !(caller.role === 'app' && caller.sessionId === ''))
        return denied('agents-check-record is the Astera app’s own step')
      if (routed === 'agents-doctor' && args.probe !== undefined && agentCaller(caller))
        return denied(
          withUnsaidNote(caller, 'agents doctor --probe is for a person: it starts the agent and opens a session with it. Run it from the app or your own shell, not from inside an agent session')
        )
      if (!deps.agents) return conflict('the agents are answered by the Astera Host')
      // Only this public read carries each agent's state; the internal readers of `agents-list` ask for the plain rows
      return deps.agents.command({ cmd: routed, args, withState: routed === 'agents-list' || routed === 'agents-inspect', accounts: async () => (await deps.listAccounts()).map((a) => ({ id: a.id, provider: a.provider })) })
    }
    case 'tasks-revise':
      // A finished Task back to its agent with an instruction, as a bounded new revision (universal agents Task 12, the
      // plan's task-revise). revise.ts has the command; the state machine, the dispatch loop and the placement are the
      // ones every Task has.
      return reviseTask(
        {
          state: () => deps.getState(),
          now,
          caller: { sessionId: caller.sessionId, agent: agentCaller(caller) },
          folderExists: isFolder,
          sessionAlive: await sessionAliveOf(deps, routed),
          commit: (n) => deps.setState(n)
        },
        args
      )
    case 'tasks-move': {
      // A Task started over on another computer of its Job (several-remotes design §12). moveTask.ts has the command. A person's
      // alone: what a computer that was lost may have done outside the repository is theirs to weigh
      if (agentCaller(caller)) return denied(withUnsaidNote(caller, 'tasks move is for a person: ask from the app or your own shell, not from inside an agent session'))
      if (!deps.computers) return conflict(NO_COMPUTERS)
      return moveTask(
        {
          state: () => deps.getState(),
          now,
          computers: deps.computers,
          here: {
            accounts: async (raw) => {
              const r = parseAccountList(raw, await deps.listAccounts(), '--account')
              return r.ok ? r : { ok: false, reply: r.missing ? notFound(r.reason) : bad(r.reason) }
            },
            checks: async (job) => (await deps.listRunConfigs?.(job.cwd)) ?? [],
            refusal: (job, ids) => checksRefusal(deps, job, ids)
          },
          commit: (n) => deps.setState(n)
        },
        args
      )
    }
    case 'tasks-review': {
      // A Task's current revision before a reviewer the caller chose (universal agents Task 13, the plan's task-review).
      // reviewRequest.ts has the command; the review start, the verdict and the state machine are the ones every review
      // has. The agents are listed for the reviewer's eligibility, as tasks-delegate lists them for its --reviewer.
      const sessionAlive = await sessionAliveOf(deps, routed)
      // An agent coordinator's reviewer on a Claude/Codex account is its worker account alone; an ext_ agent passes
      const namedReviewer = str(args.reviewer) === null ? undefined : reviewerNamed(str(args.reviewer)!.trim())
      if (namedReviewer?.ok && 'accountIds' in namedReviewer.stored) {
        const refused = agentCoordinatorCallerRefusal(s, caller, namedReviewer.stored.accountIds)
        if (refused) return refused
      }
      return requestReview(
        {
          state: () => deps.getState(),
          now,
          caller: { sessionId: caller.sessionId, agent: agentCaller(caller) },
          folderExists: isFolder,
          sessionAlive,
          eligible: async (runId) => {
            const rows = await agentRows(deps)
            return Array.isArray(rows) ? eligibleAgents(deps.getState(), { runId, role: 'reviewer', rows, callerSandboxed: callerBoxed }) : rows
          },
          canReview: deps.startReview !== undefined,
          commit: (n) => deps.setState(n),
          startReview: (taskId) => deps.startReview?.({ taskId }),
          // The model a reviewer's model profile names, for the answer's model independence (model profiles design 3.11)
          ...(deps.modelProfiles
            ? {
                reviewerModel: async (profileId: string) => {
                  try {
                    // An archived profile starts no review (externalProfile.ts attemptProfile), so it names no model
                    const p = (await deps.modelProfiles!.read()).profiles.find((x) => x.id === profileId && x.status !== 'archived')
                    return p ? { modelProviderId: p.modelProviderId, modelId: p.modelId } : null
                  } catch {
                    return null
                  }
                }
              }
            : {}),
          // Whether Settings › 검토자 asks every review for a different model; one that cannot be read is not told
          ...(deps.reviewerSettings
            ? {
                settingsRequireDifferentModel: async () => {
                  try {
                    return (await deps.reviewerSettings!()).reviewRequireDifferentModel === true
                  } catch {
                    return false
                  }
                }
              }
            : {})
        },
        args
      )
    }
    case 'tasks-cancel':
      // A Task's work stopped, and whether the stop was seen (universal agents Task 14, the plan's task-cancel).
      // cancelTask.ts has the command; the close is worker-stop's, and so is the kill of an account worker's session
      // (an external agent's or reviewer's run ends on its own once it sees its Dispatch closed). Both refusals of
      // worker-stop hold: a retained session, and a start still in flight.
      return cancelTask(
        {
          state: () => deps.getState(),
          now,
          caller: { sessionId: caller.sessionId, agent: agentCaller(caller) },
          stillStarting: (open) => stillStarting(open, now),
          release: async (d) => {
            if (releases(d)) await deps.releaseWorker({ dispatchId: d.id })
          },
          commit: (n) => deps.setState(n),
          waitMs: deps.cancelWaitMs ?? CANCEL_SEEN_WAIT_MS
        },
        args
      )
    case 'tasks-result': {
      // What a Task came to, the worker's words apart from the Host's own evidence (universal agents Task 11). A read.
      const id = str(args.task) ?? str(args.taskId) ?? str(args.id)
      if (!id) return bad('--task is required')
      const task = s.tasks.find((t) => t.id === id)
      if (!task) return notFound(`unknown task: ${id}`)
      const outOfScope = taskScopeRefusal(s, caller, id)
      if (outOfScope) return outOfScope
      let revision: number | undefined
      if (args.revision !== undefined && args.revision !== null && args.revision !== '') {
        const n = typeof args.revision === 'number' ? args.revision : /^\d+$/.test(String(args.revision)) ? Number(args.revision) : NaN
        if (!Number.isInteger(n) || n < 1) return bad('--revision must be a whole number from 1')
        if (n > revisionOf(task)) return bad(`task ${id} is on revision ${revisionOf(task)}; there is no revision ${n}`)
        revision = n
      }
      // An external agent's catalog id comes from its registration, which the Host's agents hold: their rows carry it
      const registrations: ExternalReviewer[] = []
      if (deps.agents) {
        const listed = await deps.agents.command({ cmd: 'agents-list', args: {}, accounts: async () => (await deps.listAccounts()).map((a) => ({ id: a.id, provider: a.provider })) })
        if (listed.status === 200 && Array.isArray(listed.body))
          for (const row of listed.body as AgentRow[])
            for (const i of row.instances)
              if (i.kind === 'external') registrations.push({ id: i.id, name: i.name, command: i.command, args: i.args, ...(i.preset !== undefined ? { preset: i.preset } : {}) })
      }
      const [changed, now] = await Promise.all([changedPathsOf(deps, s, task, revision), sinceChecksOf(deps, s, task, revision)])
      const result = collaborationResultOf(s, id, revision, registrations, changed, now)
      if (!result) return notFound(`task ${id} has no attempt for revision ${revision ?? revisionOf(task)}`)
      // A paired machine reads which external agent did the work, not how this Runtime starts it (headless runtime design §6).
      // What is shown is chosen, so a field added later stays here; command and args read empty, as for a registration
      // this Runtime no longer has (collabResult.ts).
      const instance = result.instance
      if (caller.role === 'controller' && instance?.kind === 'external')
        return okBody({ ...result, instance: { kind: 'external', id: instance.id, name: instance.name, command: '', args: [], ...(instance.preset === undefined ? {} : { preset: instance.preset }) } })
      return okBody(result)
    }
    // The videos and images a Task made (Mobile M3d design §3), looked for in its folder now, and one of them by the piece
    case 'tasks-media':
    case 'tasks-media-chunk': {
      if (agentCaller(caller)) return denied('a Task’s videos and images are shown to a person: read them in your own folder')
      const id = str(args.id)
      if (!id) return bad('--id is required')
      const task = s.tasks.find((t) => t.id === id)
      if (!task) return notFound(`unknown task: ${id}`)
      const revision = args.revision
      if (revision !== undefined && !(typeof revision === 'number' && Number.isInteger(revision) && revision > 0)) return bad('--revision must be a whole number from 1')
      const file = str(args.file)
      if (routed === 'tasks-media-chunk' && !file) return bad('--file is required: a name from tasks-media')
      const span = outputSpan(task, s.dispatches, revision)
      const none: TaskMedia = { total: 0, cut: false, files: [] }
      const noFile = (): Reply => coded(404, `task ${id} has no attempt that made ${JSON.stringify(file)}`, 'FILE_NOT_FOUND')
      if (span && 'away' in span) {
        if (!deps.computers) return conflict(NO_COMPUTERS)
        const { id: _, revision: __, ...piece } = args
        const r = await (routed === 'tasks-media' ? deps.computers.media(span.away, 'placements-media', {}) : deps.computers.media(span.away, 'placements-media-chunk', piece))
        // Its record there was deleted, or it was never handed over whole
        if ((r.body as { code?: unknown } | null)?.code === 'PLACEMENT_UNKNOWN') return routed === 'tasks-media' ? okBody(none) : noFile()
        return r
      }
      if (!deps.resultFiles) return conflict('a Task’s files are read where it ran, and this caller cannot read files there')
      if (routed === 'tasks-media-chunk') {
        const piece = pieceOf(args)
        if ('status' in piece) return piece
        if (!span) return noFile()
        const r = await deps.resultFiles.chunk(span, file!, piece)
        return 'refused' in r ? filesRefused(r) : okBody(r)
      }
      const r = span ? await deps.resultFiles.list(span) : none
      if ('refused' in r) return filesRefused(r)
      return okBody(caller.role === 'controller' ? withoutFolders(r) : r)
    }
    case 'agents-eligible': {
      // Who may take which role in a Run (universal agents Task 9). A read like agents-list: nothing is started.
      const role = str(args.role)
      const collab = ['worker', 'reviewer', 'coordinator']
      if (role !== null && !collab.includes(role)) return bad(`--role must be one of ${collab.join(', ')}`)
      const run = agentsRunOf(s, caller, args)
      if ('refused' in run) return run.refused
      const { runId } = run
      const rows = await agentRows(deps)
      if (!Array.isArray(rows)) return rows
      // A sandboxed session's work stays in its sandbox (OrchServerDeps.sessionSandboxed, the source the refusals use)
      const callerSandboxed = await sandboxedCaller(deps, caller)
      return okBody(
        eligibleAgents(deps.getState(), {
          ...(runId !== undefined ? { runId } : {}),
          ...(role !== null ? { role: role as AgentRole } : {}),
          rows,
          callerSandboxed
        })
      )
    }
    case 'agents-matrix': {
      // Every agent as a coordinator against every agent as a worker, and every reviewer over each eligible pair, with the
      // records that show a pair ran (universal agents Task 19, matrix.ts). A read like agents-eligible, over the same
      // entries and the same Run: nothing is started.
      const run = agentsRunOf(s, caller, args)
      if ('refused' in run) return run.refused
      const rows = await agentRows(deps)
      if (!Array.isArray(rows)) return rows
      const callerSandboxed = await sandboxedCaller(deps, caller)
      const entries = matrixEntries(deps.getState(), { ...(run.runId !== undefined ? { runId: run.runId } : {}), rows, callerSandboxed })
      return okBody(collaborationMatrix(entries, EVIDENCE))
    }
    // 공개 이름(phase C). 같은 목록이고, 공개 표면의 칸은 publicFor(packages/client/src/shape.ts)가 가린다.
    case 'accounts':
    case 'accounts-list': {
      const agent = str(args.agent)
      return okBody(await deps.listAccounts(agent === 'claude' || agent === 'codex' ? agent : undefined, { withDefault: true }))
    }
    /**
     * 세션을 보고, 읽고, 친다 — 공개 이름(phase C). 답은 Host 의 레지스트리다(`listSessions` 셋).
     *
     * **COORDINATOR_ONLY 에 넣지 않는다 — 사용자 결정이다.** 워커 세션도 부를 수 있다. 경계는 이
     * CLI 의 나머지와 같은 OS 계정이고(docs/cli.md 의 Security), 그 안의 누구든 이미 이 세션들을 띄운
     * 프로그램을 돌릴 수 있다.
     *
     * **`sessions send` 가 영수증에 남는 것은 커밋이 아니라 `sendSession` 때문이다** — 상태는 그대로다.
     * host/orchDeps.ts 가 그 의존을 "움직인다" 로 적어 두었으므로 같은 `--request-id` 의 재시도는 한 번
     * 더 치지 않고 첫 답을 재생한다.
     */
    case 'sessions-list':
    case 'sessions-read': {
      if (!deps.listSessions || !deps.readSession || !deps.readChat)
        return conflict('sessions are answered by the Astera Host, and this caller is not one')
      // **Two filters (CLI spec §14).** `--status` names one field a script can see: `alive` or `ended`
      // read `alive`, and the rest read `state`. `--provider` is the provider of the session's account,
      // from `listAccounts`, the same list `accounts list` prints: a session carries its account and not
      // its provider. A session whose account is gone, or that names none, matches neither provider.
      if (routed === 'sessions-list') {
        const status = enumFilter('status', args.status, SESSION_STATUSES)
        if ('error' in status) return bad(status.error)
        const provider = enumFilter('provider', args.provider, ['claude', 'codex'] as const)
        if ('error' in provider) return bad(provider.error)
        const inProject = projectFilter(s, args.project)
        if ('error' in inProject) return inProject.error
        if (args.acp !== undefined && args.acp !== true) return bad('--acp takes no value')
        // The Host's ACP agent sessions are rows too (S5 Task 9), after the registries'; `--acp` lists only the agent
        // sessions started with --agent, those and the agent terminal sessions (S5b), which the registries' rows already
        // hold otherwise. An agent caller sees the ACP sessions it started (ADR-UA-11), and every terminal agent session,
        // as every terminal (S5b ruling R9).
        const acp = deps.acpSessions
        let rows = args.acp === true ? [...(deps.agentTerminals?.list() ?? [])] : await deps.listSessions()
        if (acp) rows = [...rows, ...(acp.listRows ? await acp.listRows() : acp.rows()).filter((x) => acpScopeRefusal(acp, caller, x.id) === null)]
        // `--project`: a session whose folder is inside the project, or one a Run of the project's Jobs
        // started, a worker (its Dispatch) or a coordinator (the Run's slot), wherever its worktree is.
        if (inProject.project) {
          const project = inProject.project
          const runIds = new Set(
            s.runs.filter((r) => {
              const j = jobOf(s, r)
              return j !== undefined && jobInProject(s, j, project)
            }).map((r) => r.id)
          )
          const taskRun = new Map(s.tasks.map((t) => [t.id, t.runId]))
          const theirs = new Set([
            ...s.dispatches.filter((d) => runIds.has(taskRun.get(d.taskId) ?? '')).map((d) => d.sessionId),
            ...s.runs.filter((r) => runIds.has(r.id) && r.coordinatorSessionId !== undefined).map((r) => r.coordinatorSessionId!)
          ])
          rows = rows.filter((x) => theirs.has(x.id) || (x.cwd !== null && isPathWithin(project.path, x.cwd)))
        }
        if (status.value === 'alive' || status.value === 'ended')
          rows = rows.filter((x) => x.alive === (status.value === 'alive'))
        else if (status.value !== undefined) rows = rows.filter((x) => x.state === status.value)
        if (provider.value !== undefined) {
          const theirs = new Set((await deps.listAccounts(provider.value)).map((a) => a.id))
          rows = rows.filter((x) => x.accountId !== null && theirs.has(x.accountId))
        }
        return okBody(rows)
      }
      const id = str(args.id)
      if (id === null) return bad('--id is required: a session id from `sessions list`')
      const lines = args.lines !== undefined ? posInt(args.lines) : 200
      if (lines === null) return bad('--lines must be a whole number, 1 or more')
      // The emulator holds that many rows, in the Host that holds every session: a million costs it
      // about half a gigabyte for one read. The Host keeps 256,000 characters of a session, so this
      // is more rows than a session can have.
      if (lines > 10_000) return bad('--lines is at most 10000')
      const turns = args.turns !== undefined ? posInt(args.turns) : CHAT_TURNS_DEFAULT
      if (turns === null) return bad('--turns must be a whole number, 1 or more')
      if (turns > CHAT_TURNS_MAX) return bad(`--turns is at most ${CHAT_TURNS_MAX}`)
      // An ACP agent session (S5 Task 9) reads as a chat does: its turns from the journal the Host keeps, and the card it
      // waits on from its permission gate, which always knows.
      const acp = deps.acpSessions
      if (acp?.has(id)) {
        const refused = acpScopeRefusal(acp, caller, id)
        if (refused) return refused
        if (args.lines !== undefined) return bad(`--lines is for terminal sessions; ${id} is a chat session, which reads in turns (--turns)`)
        const row = acp.rows().find((x) => x.id === id)
        const alive = row?.alive ?? false
        // The model profile it started on (model profiles design 3.10), when it has one, and what its turns reported, by
        // model (3.9), when they reported any
        const model = row?.model
        const modelUsage = modelUsageRowsOf(acp.record(id)?.usage)
        return okBody({
          id,
          kind: 'chat',
          alive,
          ...(model !== undefined ? { model } : {}),
          ...(modelUsage.length > 0 ? { modelUsage } : {}),
          turns: await acp.chatTurns(id, turns),
          pending: chatPendingOf(acp.gate.open(id)[0] ?? null)
        })
      }
      const session = (await deps.listSessions()).find((x) => x.id === id)
      if (!session) return notFound(`unknown session: ${id}`)
      // **한 명령에 두 모양이다.** 터미널은 화면의 줄(--lines), 대화는 턴(--turns)이다. 맞지 않는
      // 쪽의 플래그는 조용히 버리지 않고 400 으로 돌려보낸다 — 준 것이 안 먹은 줄 모르게 두지 않는다.
      if (session.kind === 'chat') {
        if (args.lines !== undefined)
          return bad(`--lines is for terminal sessions; ${id} is a chat session, which reads in turns (--turns)`)
      } else if (args.turns !== undefined)
        return bad(`--turns is for chat sessions; ${id} is a terminal session, which reads in rows (--lines)`)
      // 대화는 CLI 가 쓰는 transcript·rollout 파일에서 읽는다 — 대화 화면이 읽는 그 파일, 그 reducer 다.
      // 열린 카드는 앱만 안다. 앱이 답하지 못하면(`undefined`) 칸을 싣지 않는다 — "카드 없음" 이 아니다.
      if (session.kind === 'chat') {
        const read = await deps.readChat(id, turns)
        const pending = deps.chatPending ? await deps.chatPending(id) : undefined
        return okBody({ id, kind: 'chat', alive: session.alive, turns: read, ...(pending === undefined ? {} : { pending }) })
      }
      // 화면은 Host 가 그린다 — 흐름에서 escape 만 벗기면 ConPTY 가 커서로 옮긴 줄이 한 줄로 붙는다.
      // An OpenCode terminal started on a model profile names it (model profiles design 3.10), and its usage by model is read
      // fresh from OpenCode's own store (3.9); a store that cannot be read leaves it out and fails nothing
      const modelUsage = session.agent?.id === 'opencode' ? await terminalUsageOf(deps, id) : []
      return okBody({
        id,
        kind: 'terminal',
        alive: session.alive,
        ...(session.model !== undefined ? { model: session.model } : {}),
        ...(modelUsage.length > 0 ? { modelUsage } : {}),
        ...(await deps.readSession(id, lines))
      })
    }
    /**
     * 세션에 친다 — 공개 이름(phase C). 터미널은 글자와 Enter, 대화는 한 턴이다.
     *
     * **`--wait` (CLI spec §15) 는 보낸 뒤 그 턴이 끝날 때까지 기다린다.** 치는 것은 커밋이 아니라
     * 의존(`sendSession`·`chatSend`)의 움직임이고, 기다림은 `pollTurn` 이다. 그래서 이 명령은 영수증
     * 설계의 "움직이고 기다리는" 모양이고 host/orch.ts 의 OBSERVED 에 있다: 시한이 지난 답은 재생하지
     * 않고, 다시 치지 않은 채(`resumeWait`) 같은 턴을 다시 기다린다. 목록과 읽기와 한 case 였다가
     * 갈라진 것도 그 가드(orch.test.ts)가 case 하나를 한 명령으로 읽기 때문이다.
     */
    case 'sessions-send': {
      if (!deps.listSessions || !deps.sendSession || !deps.chatSend)
        return conflict('sessions are answered by the Astera Host, and this caller is not one')
      const id = str(args.id)
      if (id === null) return bad('--id is required: a session id from `sessions list`')
      const text = str(args.text)
      if (text === null) return bad('--text is required: what to type (a value of `-` reads it from stdin)')
      // `--wait` (CLI spec §15): the turn this send starts, waited for after the send is accepted.
      const wait = args.wait !== undefined
      if (wait && args.wait !== true) return bad('--wait takes no value')
      if (wait && args.noEnter !== undefined)
        return bad('--no-enter starts no turn, so there is nothing to --wait for; press Enter or leave out --wait')
      // An ACP agent session (S5 Task 9) takes one prompt at a time, through the Host's manager, never forwarded to an app
      // `attachments` are the app's own argument (release step 8), the test `firstPrompt` is held to: a shell or an agent
      // never hands the Host a path to read
      if (args.attachments !== undefined && (caller.role !== 'app' || caller.sessionId !== ''))
        return denied('attachments are the app’s own argument: a shell sends a message with `sessions send --text`')
      const acpSessions = deps.acpSessions
      if (acpSessions?.has(id))
        return sendToAcp(acpSessions, caller, id, text, args, callerBoxed ? () => sessionInSandbox(deps, id) : null, deps.attachmentsDir)
      if (args.attachments !== undefined) return bad('attachments are for an agent chat session (an ACP agent)')
      const session = (await deps.listSessions()).find((x) => x.id === id)
      if (!session) return notFound(`unknown session: ${id}`)
      if (session.kind === 'chat' && args.noEnter !== undefined)
        return bad(`--no-enter is for terminal sessions; ${id} is a chat session, where a send is one turn`)
      if (!session.alive) return conflict(`session ${id} has ended; there is nothing to type into`)
      // **A sandboxed session types only into a sandboxed one** (final fix pass, part 2, A, the person's strict decision):
      // text sent to a session outside the sandbox is work handed outside it. Before anything is typed or waited on
      if (callerBoxed && !(await sessionInSandbox(deps, id))) return outsideSandbox(`session ${id}`)
      /**
       * **The wait is judged before anything is typed.** A turn nobody can see the end of would only time
       * out after the text was delivered, so it is refused while refusing still costs nothing:
       * - a terminal session's end is its turn's (`sessionTurn`). A Codex terminal's is not followed: a turn that failed
       *   may leave a menu up, and reads as unknown;
       * - a chat session's end is the adapter that decodes it (`chatTurn`): the Host's own, or the app's.
       *   Nobody holding one is `undefined`, refused the same way.
       * A permission prompt that opens during the wait is an ending of its own (8 in the CLI).
       */
      const since = Date.now()
      const resuming = wait && args.resumeWait === true
      /**
       * **An agent does not answer another session's prompt** (security review 2026-09-28). Text typed
       * into a terminal session that holds a permission prompt or a question is the answer to it, and
       * the orchestration guide tells agents not to send there; this makes it a refusal instead of a
       * rule, before anything is typed, as a chat session's open card already refuses a send (R4.3).
       * **An accident guard, not a boundary**: the caller is who its environment says it is, and an
       * agent that clears ASTERA_SESSION reads as a shell, as with every role check in this CLI
       * (docs/cli.md). It keeps an agent — or text injected into one — from answering by accident.
       * The person in a shell, the app and the Host still answer. A session whose state is not known
       * (one typed into since its last event) is not refused: nothing says it is
       * at a prompt. An observed replay types nothing and is not checked.
       * **An MCP client is refused the same way** (MCP P1 design §2, Q4): it calls with an empty
       * session id, which reads as a shell, but its text comes from an agent all the same.
       */
      // **So is a remote controller that is an agent** (remote governance design §7.3): it has no session either.
      const fromAgent = sendFromAgent(caller)
      const by = personSendOf(caller)
      if (session.kind === 'terminal' && fromAgent && !resuming && deps.sessionTurn) {
        const refused = await promptRefusal(deps.sessionTurn, caller, id)
        if (refused) return refused
      }
      const phone = caller.principal?.phone
      if (session.kind === 'terminal' && phone) {
        const typed = phoneTextFor(text, phone)
        if ('refused' in typed) return typed.refused
        const look: SendGuard = async (after) => (after === undefined ? phoneSendRefusal((await deps.sessionTurn?.(id)) ?? null, id) : phoneSendRefusal(after, id, true))
        return (await look()) ?? (await deps.sendSession(id, typed.text, true, by, look)) ?? okBody({ id, sent: true, enter: true })
      }
      let waitFor: (() => Promise<TurnEnding | null>) | null = null
      if (wait) {
        const timeoutWord = 'send it without --wait and read the session instead'
        if (session.kind === 'terminal') {
          if (!deps.sessionTurn) return conflict('the end of a turn is read by the Astera Host, and this caller is not one')
          const provider = session.accountId === null ? undefined : (await deps.listAccounts()).find((a) => a.id === session.accountId)?.provider
          if (provider === 'codex')
            return conflict(`${id} is a Codex terminal session, whose turns --wait does not follow; ${timeoutWord}`)
          // An agent terminal session (S5b) whose launch could not wire its status (a person's own OpenCode config folder)
          // reports no state at all, so a wait on it could only run to its deadline
          if (session.agent?.adapter === 'pty' && session.sources?.status === 'none')
            return conflict(`${id} is a terminal session of ${session.agent.name} started with no status source, so the end of its turn cannot be seen; ${timeoutWord}`)
          const turnOf = deps.sessionTurn
          /**
           * **A session still in a turn is refused** (review 3, I2). Claude Code queues text typed during a
           * turn, and that turn's own `Stop` lands after the send, stamped after it, so it would end this
           * wait for a turn that never ran. The other fix, accepting `waiting` only after a
           * `UserPromptSubmit` stamped after the send, was rejected as the less safe one: a session
           * started by an older Astera has no `UserPromptSubmit` hook, and a local command such as
           * `/clear` fires none, so that rule would hang those waits to the deadline or, worse, be
           * tempted into fallbacks. A refusal is loud, costs nothing (nothing was typed), and the person
           * can wait for the turn to end and send again. An observed replay skips the check: its text was
           * typed by the first call.
           */
          if (!resuming) {
            const now = await turnOf(id)
            if (now !== null && now.alive && now.state === 'working')
              return conflict(`${id} is busy: the session is in a turn now; wait for its turn to end, then send with --wait`)
          }
          waitFor = async () => {
            const t = await turnOf(id, resuming ? undefined : since)
            if (t === null || !t.alive) return { state: 'exited' }
            if (t.state !== 'waiting') return null
            return t.prompt === null ? { state: 'ended' } : { state: 'prompt', prompt: { kind: t.prompt } }
          }
        } else {
          const chatTurnOf = deps.chatTurn
          if (!chatTurnOf || (await chatTurnOf(id)) === undefined)
            return conflict(`nothing that holds ${id} can say where its turn is (Astera may still be taking its sessions back); ${timeoutWord}`)
          /** `idle` is the end only once `working` was seen since the send (review 3, I1): an adapter
           *  that had not yet heard the turn reads `idle` too. A prompt (`waiting`) counts at once. An
           *  observed replay's turn was sent by the first call and may be seen at any stage, so it takes
           *  `idle` as it comes. */
          let sawWorking = resuming
          waitFor = async () => {
            const t = await chatTurnOf(id)
            if (t === undefined) return null
            if (!t.alive) return { state: 'exited' }
            if (t.status === 'working') sawWorking = true
            if (t.status === 'waiting') {
              const p = t.prompt
              return {
                state: 'prompt',
                ...(p ? { promptId: p.id } : {}),
                prompt: p ? { kind: p.kind, tool: p.tool, summary: p.summary } : { kind: 'approval' }
              }
            }
            if (t.status === 'idle' && sawWorking) return t.error ? { state: 'ended', error: t.error } : { state: 'ended' }
            return null
          }
        }
      }
      const timeoutMs = typeof args.timeoutMs === 'number' && args.timeoutMs >= 0 ? args.timeoutMs : DEFAULT_WAIT_TIMEOUT_MS
      // An observed replay (host/orch.ts OBSERVED) waits again for the turn the first call sent; it
      // types nothing a second time.
      if (resuming && waitFor) {
        const turn = await pollTurn(waitFor, timeoutMs)
        return okBody({ id, sent: true, ...(session.kind === 'terminal' ? { enter: true } : {}), turn })
      }
      // 앱이 붙어 있으면 앱의 세션 드라이버로, 없으면 Host 가 어댑터의 바이트를 직접 쓴다(orchDeps 의
      // chatSend). 카드가 열려 있으면 앱이 거절한다 — 그 답은 앱에서 사람이 한다(R4.3).
      if (session.kind === 'chat') {
        const r = await deps.chatSend(id, text as string, by)
        // Each with a code: a phone tells its person why, and that nothing was sent
        if (!r.sent && 'reason' in r)
          return { status: 409, body: { error: `Astera does not hold ${id} right now (it may still be taking its sessions back); nothing was sent, try again in a moment`, code: 'BUSY' } }
        if (!r.sent) {
          const error = `${id} is waiting on ${r.pending.kind === 'approval' ? 'an approval' : 'a question'}: ${r.pending.summary}. Answer it in Astera; a send does not answer it`
          return { status: 409, body: { error, code: 'SESSION_NOT_WAITING', reason: 'prompt' } }
        }
        if (waitFor) return okBody({ id, sent: true, turn: await pollTurn(waitFor, timeoutMs) })
        return okBody({ id, sent: true })
      }
      const enter = args.noEnter !== true
      // 붙여 넣고 Enter 를 치는 약속(ptyDriver)과 세션마다 한 번에 하나씩은 Host 가 지킨다.
      const held = await deps.sendSession(id, text as string, enter, by, enter && deps.sessionTurn ? menuGuard(deps.sessionTurn, id) : undefined)
      if (held) return held
      if (waitFor) return okBody({ id, sent: true, enter, turn: await pollTurn(waitFor, timeoutMs) })
      return okBody({ id, sent: true, enter })
    }
    /**
     * 세션 하나를 띄운다 — 공개 이름(CLI spec §14). **띄우는 것은 Host 다**(`createSession`): 터미널은
     * 워커가 뜨는 그 spawner 로(계정, 폴더 신뢰, statusLine, D4 의 환경, 설정의 권한 우회), 대화는
     * 롤링이 되띄우는 그 대화 관리자로. 이 층은 띄우기 전에 거절할 것을 거절한다: 빠진 플래그,
     * 모르는 값, 없는 계정, 섞인 체인. 앱이 열려 있으면 앱이 그 세션을 되찾아 탭으로 보인다.
     *
     * COORDINATOR_ONLY 가 아니다 — `sessions send` 와 같은 사용자 결정이다.
     */
    case 'sessions-create': {
      // Where it was asked from, kept beside the session for a Runtime's overview (remote status design §7.3.1): a
      // person's pairing, or this machine for a person at it; an agent's keeps nobody
      const askedFrom = <T extends { id: string }>(made: T): T => {
        const by = agentCaller(caller) ? SESSION_BY_NOBODY : caller.role === 'controller' && caller.principal ? caller.principal.clientId : SESSION_BY_HERE
        deps.noteSessionStarter?.(made.id, by)
        return made
      }
      // **Refused to a worker session** (the controller's ruling on review 3, I3): a caller with an open
      // Dispatch. A new session runs on any account, in any folder, and holds no Dispatch, so it would
      // be a process outside the worker's role, free to call every COORDINATOR_ONLY command. A
      // coordinator, a plain session, the shell and the app may create; `sessions send` stays open.
      if (myDispatch !== undefined)
        return denied('a worker session cannot start sessions; ask your coordinator, or run it from a shell')
      /**
       * **`--agent`: a conversation with a registered ACP agent** (S5 Task 9), held by the Host's ACP session manager, or
       * **with `--kind terminal`, the agent's own TUI in a Host terminal** (S5b: Antigravity and OpenCode), held by the
       * Host's agent terminal manager. Refused, in order: an id that is no `ext_` registration's, a flag of an account's
       * session beside it, a flag the kind does not take (a terminal starts without a prompt in this version, and asks in
       * its own screen), then whatever the manager refuses (Enforce, a sandboxed caller, an unknown registration, one that
       * opens no terminal, a start that failed: acpStartRefusal, agentTerminalStartRefusal). The folder rule is the one
       * below. From an agent the session is that agent's (ADR-UA-11): only it reaches an ACP one, and only it stops or
       * resumes a terminal one. `bypassPermissions` (release step 5, Task 7a: the start form's box) is the session's own
       * choice, true or false, for both kinds; from an agent, true only while the app-wide mode skips the checks.
       * `modelProfile` (model profiles design 3.3, `--model-profile <id|name>`) starts an OpenCode session of either kind on
       * that profile: refused from a remote controller (this Host would run it on its own computer's profile), then
       * resolved here, by id or name (unknown, archived, an agent that is not OpenCode, an agent naming one not allowed in
       * collaboration), and handed to the manager by its id, which reads it and checks its Ollama again.
       * `acceptModelChange` (model profiles design 3.5): a person accepted that the model profile the past conversation was
       * last open on changed or went, which the manager refuses as MODEL_PROFILE_CHANGED otherwise; refused from an agent.
       */
      if (args.agent !== undefined) {
        const agentId = str(args.agent)
        if (agentId === null || !EXTERNAL_AGENT_ID.test(agentId)) return bad("--agent takes a registered external agent's id (ext_ and 8 hex)")
        for (const [key, flag] of [
          ['account', '--account'],
          ['agentProfile', '--agent-profile'],
          ['rollAccounts', '--roll-accounts'],
          ['model', 'model'],
          ['effort', 'effort']
        ] as const)
          if (args[key] !== undefined)
            return bad(`${flag} is not for an agent session: --agent talks to a registered agent, which runs on no account of Astera's`)
        const agentKind = enumFilter('kind', args.kind, ['chat', 'terminal'] as const)
        if ('error' in agentKind) return bad(agentKind.error)
        const inTerminal = agentKind.value === 'terminal'
        if (inTerminal && args.prompt !== undefined)
          return bad('--prompt is not for a terminal agent session: it starts without a prompt in this version. Start it, then type the first one with `sessions send`')
        if (inTerminal && args.unattended !== undefined)
          return bad('--unattended is for a chat session: a terminal agent session asks in its own screen, where a person answers it')
        // Release step 7, Task 5 (ruling 8): the app's own first prompt for a new terminal agent session, the continue
        // memo's one-line pointer, on the agent's command line (agy -i, OpenCode --prompt). The app's argument, as the
        // conversation below is, and held to it: any other caller is refused, the CLI's --prompt above stays refused
        let firstPrompt: string | undefined
        if (args.firstPrompt !== undefined) {
          if (caller.role !== 'app' || caller.sessionId !== '')
            return denied('firstPrompt is the app’s own argument: a terminal agent session started elsewhere starts without a prompt. Start it, then type the first one with `sessions send`')
          if (!inTerminal) return bad('firstPrompt is for a terminal agent session (--kind terminal): a chat session takes --prompt')
          if (args.conversation !== undefined || args.conversationStore !== undefined)
            return bad('firstPrompt is for a new conversation: a session on a past conversation goes back into it')
          const line = firstPromptOf(args.firstPrompt)
          if (typeof line !== 'string') return bad(line.error)
          firstPrompt = line
        }
        // Release step 9: the app's limit-resume choice for an Antigravity terminal, held to the app as firstPrompt is
        let limitResume: AgentLimitChoice | undefined
        if (args.limitResume !== undefined) {
          if (caller.role !== 'app' || caller.sessionId !== '')
            return denied('limitResume is the app’s own argument: a session started elsewhere does not ask to go on when its limit lifts')
          if (!inTerminal) return bad('limitResume is for a terminal agent session (--kind terminal)')
          const choice = limitChoiceOf(args.limitResume)
          if ('error' in choice) return bad(choice.error)
          limitResume = choice.value
        }
        // The S5 ruling: MCP reaches no ACP session, so it starts none either; held here, not only by the tool's schema
        if (caller.role === 'mcp') return denied('MCP clients do not start agent sessions (--agent): start one with the astera CLI or in Astera')
        if (args.acceptModelChange !== undefined) {
          if (typeof args.acceptModelChange !== 'boolean') return bad("acceptModelChange is true or false: whether a person accepted that the conversation's model profile changed")
          if (args.acceptModelChange) {
            const refused = modelChangeAcceptRefusal(caller)
            if (refused) return refused
            if (args.conversation === undefined) return bad('acceptModelChange is for a session on a past conversation (--conversation): a new one has no model profile that could have changed')
          }
        }
        const namedProfile = args.modelProfile === undefined ? undefined : str(args.modelProfile)
        if (namedProfile === null) return bad('--model-profile needs a value: a model profile id or name (from `model-profiles list`)')
        // This Host serving another computer as its remote Runtime: a model profile is the person's on the computer whose
        // Astera keeps it, and this one would run the session on its own
        if (namedProfile !== undefined && caller.role === 'controller')
          return modelProfileRefused(400, 'a model profile is not for a session started on a remote Runtime: start it on the computer whose Astera keeps the profile', 'MODEL_PROFILE_UNSUPPORTED', { reason: 'runtime' })
        // A past conversation (release step 6, Task 3; a chat's too since round 3, R10): both flags or neither, in the shape
        // of its store. The app's arguments: the CLI has no such flags
        if (args.conversation !== undefined || args.conversationStore !== undefined) {
          if (args.conversation === undefined || args.conversationStore === undefined)
            return bad('--conversation and --conversation-store go together: the conversation to open and the store it was read from')
        }
        const conversation = conversationOf(args)
        if (conversation !== null && 'error' in conversation) return bad(conversation.error)
        const terminals = inTerminal ? deps.agentTerminals : undefined
        if (inTerminal ? !terminals : !deps.acpSessions) return conflict('agent sessions are started by the Astera Host, and this caller is not one')
        if (args.cwd === undefined) return bad('--cwd is required: the folder the session starts in')
        const askedCwd = str(args.cwd)
        if (askedCwd === null) return bad('--cwd needs a value: a folder')
        const where = sessionCwdOf(s, caller, askedCwd)
        if ('refused' in where) return where.refused
        const unattendedAcp = enumFilter('unattended', args.unattended, ['hold', 'deny-after-60s'] as const)
        if ('error' in unattendedAcp) return bad(unattendedAcp.error)
        if (args.title !== undefined && str(args.title) === null) return bad('--title needs a value')
        if (args.prompt !== undefined && str(args.prompt) === null) return bad('--prompt needs a value: the first thing the session is asked')
        if (args.slack !== undefined && typeof args.slack !== 'boolean') return bad('--slack is a flag: the session posts its progress to Slack')
        // Release step 5, Task 7a: the start form's "권한 확인 없이 실행", the session's own choice either way
        if (args.bypassPermissions !== undefined && typeof args.bypassPermissions !== 'boolean')
          return bad('bypassPermissions is true or false: whether the session runs without permission checks')
        if (args.bypassPermissions === true) {
          const refused = await agentSessionBypassRefusal(deps, caller)
          if (refused) return refused
        }
        // The model profile, as its id: refused before anything starts, and never a start without it
        let modelProfile: string | undefined
        if (namedProfile !== undefined) {
          const read = await modelProfileStore(deps, namedProfile)
          if (!read.ok) return read.reply
          const profile = findModelProfile(read.store, namedProfile)
          if (profile === null) return modelProfileRefused(404, `no model profile is named ${namedProfile}: \`model-profiles list\` lists them`, 'MODEL_PROFILE_UNKNOWN')
          if (profile.status === 'archived')
            return modelProfileRefused(409, `model profile ${profile.name} is archived: restore it to start a session on it`, 'MODEL_PROFILE_ARCHIVED')
          if ((await registrationIsOpencode(deps, agentId)) === false)
            return modelProfileRefused(400, `${agentId} does not start on a model profile: only OpenCode does`, 'MODEL_PROFILE_UNSUPPORTED', { reason: 'agent' })
          const notAllowed = collabProfileRefusal(caller, profile, true)
          if (notAllowed) return notAllowed
          modelProfile = profile.id
        }
        const fromAgent = agentCaller(caller)
        const creator = fromAgent ? acpCreatorOf(caller) : undefined
        const started = {
          agentId,
          cwd: where.cwd,
          ...(args.slack === true ? { slack: true as const } : {}),
          ...(typeof args.bypassPermissions === 'boolean' ? { bypassPermissions: args.bypassPermissions } : {}),
          ...(args.title !== undefined ? { title: str(args.title)! } : {}),
          ...(creator !== undefined ? { createdBy: creator } : {}),
          ...(fromAgent ? { startedBy: 'agent' as const } : {}),
          ...(conversation !== null ? { conversation } : {}),
          ...(modelProfile !== undefined ? { modelProfile } : {}),
          ...(args.acceptModelChange === true ? { acceptModelChange: true } : {}),
          // A chat session never has one: it is refused above
          ...(limitResume !== undefined ? { limitResume } : {})
        }
        if (terminals) {
          try {
            return okBody(askedFrom(await terminals.create(firstPrompt !== undefined ? { ...started, initialPrompt: firstPrompt } : started, { callerBoxed })))
          } catch (e) {
            return agentTerminalStartRefusal(e)
          }
        }
        try {
          return okBody(
            askedFrom(
              await deps.acpSessions!.create(
                {
                  ...started,
                  ...(args.prompt !== undefined ? { prompt: str(args.prompt)! } : {}),
                  ...(unattendedAcp.value !== undefined ? { unattended: unattendedAcp.value } : {})
                },
                { callerBoxed }
              )
            )
          )
        } catch (e) {
          return conversationStartRefusal(e) ?? acpStartRefusal(e)
        }
      }
      if (!deps.createSession) return conflict('sessions are started by the Astera Host, and this caller is not one')
      // A model profile is an OpenCode agent session's (--agent): an account's agent CLI runs on its account's own models
      if (args.modelProfile !== undefined)
        return bad("--model-profile is for an OpenCode agent session (--agent <ext_id>): a session on an account runs on that account's models")
      if (args.agentProfile !== undefined && str(args.agentProfile) === null) return bad(PROFILE_NEEDS_VALUE)
      if (args.account === undefined && args.agentProfile === undefined)
        return bad('--account is required: the account the session runs on (from `accounts list`)')
      const accountArg = args.account === undefined ? undefined : str(args.account)
      if (accountArg === null) return bad('--account needs a value: an account id (from `accounts list`)')
      // An agent coordinator starts sessions only on its worker account; a profile brings accounts of its own
      {
        const refused = agentCoordinatorCallerRefusal(s, caller, accountArg !== undefined ? [accountArg] : [''])
        if (refused && (accountArg !== undefined || args.agentProfile !== undefined)) return refused
      }
      if (args.cwd === undefined) return bad('--cwd is required: the folder the session starts in')
      const asked = str(args.cwd)
      if (asked === null) return bad('--cwd needs a value: a folder')
      // MCP P1 design §2 (Q5): an MCP client starts a session only in a registered project's root,
      // never an arbitrary folder (MCP spec §68). A root whose folder is gone is the starter's
      // CWD_MISSING refusal below, probed before anything spawns. **The starter gets the registered
      // root, not the caller's spelling**: the match resolves `..` as text, while on POSIX the kernel
      // follows a symlink before the `..` (`<root>/link/..` lands outside), and a relative spelling
      // resolves against the Host's own folder.
      // A remote controller is held to the same rule (remote runtime design §4.8): it spawns only on the Runtime's
      // own registered paths.
      const placed = sessionCwdOf(s, caller, asked)
      if ('refused' in placed) return placed.refused
      const cwd = placed.cwd
      const kind = enumFilter('kind', args.kind, ['terminal', 'chat'] as const)
      if ('error' in kind) return bad(kind.error)
      const sessionKind = kind.value ?? 'terminal'
      const unattended = enumFilter('unattended', args.unattended, ['hold', 'deny-after-60s'] as const)
      if ('error' in unattended) return bad(unattended.error)
      if (unattended.value !== undefined && sessionKind !== 'chat')
        return bad('--unattended is for chat sessions: what the Host does with a permission prompt nobody is there to answer')
      if (args.model !== undefined && str(args.model) === null) return bad('model needs a value: one from the account’s own list')
      if (args.effort !== undefined && str(args.effort) === null) return bad('effort needs a value: one the model takes')
      if (args.effort !== undefined && args.model === undefined) return bad('effort goes with a model: how hard that one thinks')
      if (args.model !== undefined && sessionKind !== 'chat') return bad('model is for chat sessions: a terminal session picks its own on its screen')
      if (args.title !== undefined && str(args.title) === null) return bad('--title needs a value')
      if (args.prompt !== undefined && str(args.prompt) === null) return bad('--prompt needs a value: the first thing the session is asked')
      // A terminal session's prompt is a command-line argument, and on win32 the launch goes through
      // cmd.exe, which reads & | < > ^ " as syntax: `--prompt "hi|calc.exe"` ran calc.exe from the
      // Host, with no session and no permission prompt anywhere (security review 2026-09-28). The
      // worker launch has refused these characters from the start (coordinator.ts); this call came
      // later and did not. A chat session's prompt goes over stdio and is not checked.
      if (args.prompt !== undefined && sessionKind === 'terminal' && LAUNCH_FORBIDDEN.test(str(args.prompt)!))
        return bad(
          '--prompt for a terminal session must not contain " & | < > ^ % or a line break: it is passed on the command line. Put the text in a file and ask the session to read it, or start a chat session'
        )
      const known = await deps.listAccounts()
      // The agent profile it is started from (Agent Profiles design §6), by id or name, as its real id. Without
      // --account it picks the account and the chain to roll onto, as the New Session dialog does: its live accounts in
      // order. With one, the account given wins and the profile still decides the MCP servers and the permission.
      let agentProfileId: string | undefined
      let profileChain: string[] = []
      if (args.agentProfile !== undefined) {
        const found = await profileFor(deps, caller, str(args.agentProfile)!)
        if (!found.ok) return found.reply
        agentProfileId = found.profile.id
        if (accountArg === undefined) {
          profileChain = liveAccounts(found.profile, known)
          if (profileChain.length === 0)
            return profileRefused('agent-profile-no-account', `agent profile ${found.profile.name} has no account left in Astera; give --account`)
        }
      }
      const account = accountArg ?? profileChain[0]!
      const mine = known.find((a) => a.id === account)
      if (!mine) return notFound(`unknown account: ${account}`)
      let chain: string[] = profileChain.length > 1 ? profileChain : []
      if (args.rollAccounts !== undefined) {
        const raw = str(args.rollAccounts)
        if (raw === null) return bad('--roll-accounts needs a value: account ids, comma-separated')
        const parsed = parseAccountList(raw, known, '--roll-accounts')
        if (!parsed.ok) return parsed.missing ? notFound(parsed.reason) : bad(parsed.reason)
        chain = parsed.ids.includes(account) ? parsed.ids : [account, ...parsed.ids]
        const odd = chain.find((id) => known.find((k) => k.id === id)!.provider !== mine.provider)
        if (odd !== undefined)
          return bad(`--roll-accounts must not mix providers: ${account} is ${mine.provider}, ${odd} is not`)
      }
      // An agent coordinator's roll chain is its worker account too: a session that rolls over leaves it otherwise
      {
        const refusedChain = agentCoordinatorCallerRefusal(s, caller, chain)
        if (refusedChain) return refusedChain
      }
      // A sandboxed caller's session starts in the sandbox, whatever its profile (final fix pass, C3)
      const sandbox = callerBoxed
      try {
        return okBody(
          askedFrom(await deps.createSession({
            kind: sessionKind,
            accountId: account,
            cwd,
            ...(sandbox ? { sandbox: true as const } : {}),
            ...(args.title !== undefined ? { title: str(args.title)! } : {}),
            ...(args.prompt !== undefined ? { prompt: str(args.prompt)! } : {}),
            rollAccountIds: chain,
            ...(sessionKind === 'chat' ? { unattended: unattended.value ?? 'hold' } : {}),
            ...(args.model !== undefined ? { model: str(args.model)! } : {}),
            ...(args.effort !== undefined ? { effort: str(args.effort)! } : {}),
            // Who started it, by who asked (2026-10-20, review M1): a remote controller's new-session dialog and the app
            // are a person; the CLI, MCP and a plugin are an agent, and its tab closes when it ends. A controller that is
            // an agent, or did not say, is an agent's (remote governance design §7.3)
            ...((caller.role === 'controller' && !agentCaller(caller)) || caller.role === 'app' ? {} : { startedBy: 'agent' as const }),
            ...(agentProfileId !== undefined ? { agentProfileId } : {})
          }))
        )
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        const error = `could not start the session: ${message}`
        // As an agent's session answers it: a phone says it in words of its own, and reads the code alone
        return message.startsWith('CWD_MISSING') ? { status: 400, body: { error, code: 'CWD_MISSING' } } : bad(error)
      }
    }
    /**
     * The permission prompts chat sessions wait on, and one answer to one of them (chat takeover §3.5).
     * Both are answered by the Host: it lists the sessions it writes to itself and asks an attached app
     * for the rest, and an answer goes to the session's writer (host/orchDeps.ts HOST_CHATS). Only an
     * approval can be answered here (plan ruling P6); a prompt id is per process, so an id open in two
     * sessions needs `--session` (P7).
     */
    case 'chats-pending':
    case 'chats-answer': {
      // **An answer is for a person** (answerRefusal). `chats pending` is a read and stays open to every caller.
      if (routed === 'chats-answer') {
        const refused = answerRefusal(caller)
        if (refused) return refused
      }
      if (!deps.chatPrompts || !deps.chatAnswer)
        return conflict('chat prompts are answered by the Astera Host, and this caller is not one')
      const session = args.session === undefined ? undefined : str(args.session)
      if (session === null) return bad('--session needs a session id (from `sessions list`)')
      // An ACP agent session's cards are its permission gate's (S5 Task 9): asked here, never forwarded to an app, and
      // an agent caller sees only the cards of the sessions it started (ADR-UA-11).
      const acp = deps.acpSessions
      let list: ChatPromptList
      if (session !== undefined && acp?.has(session)) {
        const refused = acpScopeRefusal(acp, caller, session)
        if (refused) return refused
        list = { prompts: acp.gate.prompts(session), complete: true }
      } else {
        const theirs = await deps.chatPrompts(session)
        list = acp && session === undefined ? { prompts: [...theirs.prompts.filter((p) => !acp.has(p.sessionId)), ...acp.gate.prompts()], complete: theirs.complete } : theirs
      }
      if (acp) list = { ...list, prompts: list.prompts.filter((p) => acpScopeRefusal(acp, caller, p.sessionId) === null) }
      if (routed === 'chats-pending') return okBody(list)
      const id = str(args.id)
      if (id === null) return bad('--id is required: a prompt id from `chats pending`')
      const allow = args.allow === true
      if (allow === (args.deny === true)) return bad('give exactly one of --allow and --deny')
      const matches = list.prompts.filter((x) => x.id === id)
      if (matches.length > 1)
        return bad(`prompt ${id} is open in ${matches.map((x) => x.sessionId).join(' and ')}; say which with --session`)
      const target = matches[0]
      if (!target)
        return conflict(
          list.complete
            ? `no open prompt ${id}${session ? ` in ${session}` : ''}; it may have been answered already (\`chats pending\` lists what is open)`
            : `no open prompt ${id} that the Host can see, and Astera could not be asked; try again in a moment`
        )
      if (target.kind === 'question') return conflict(`${id} is a question, not a permission prompt; answer it in Astera`)
      const decision = allow ? 'allow' : 'deny'
      // An ACP card is answered by its gate, the app as a person and a shell as the CLI (which allows once only)
      const r = acp?.has(target.sessionId)
        ? acp.gate.answer(target.sessionId, id, { kind: 'approval', decision: allow ? 'accept' : 'decline' }, caller.role === 'app' ? 'person' : 'cli')
        : await deps.chatAnswer(target.sessionId, id, decision)
      if (!r.answered)
        return conflict(
          r.detail !== undefined
            ? r.detail
            : r.reason === 'not-held'
              ? `nothing holds ${target.sessionId} right now (Astera may still be taking its sessions back); nothing was answered, try again in a moment`
              : r.reason === 'question'
                ? `${id} is a question, not a permission prompt; answer it in Astera`
                : `prompt ${id} is no longer open; nothing was answered`
        )
      return okBody({ sessionId: target.sessionId, id, decision, answered: true })
    }
    // The New Job window's inline check (GitHub lifecycle G7a, design §7.2): run-create's own preflight, asked before the
    // Job is made, so the window can say why this folder cannot carry it. Its result is the answer, refusal included;
    // only the Host has gh and the folder's origin.
    case 'github-preflight': {
      if (!deps.github?.originOf) return conflict('the GitHub lifecycle is answered by the Astera Host only')
      const cwd = str(args.cwd)
      if (!cwd) return bad('--cwd is required')
      // A paired device asks about the Runtime's own projects only (final review M2): any folder would tell it whose
      // origin and what push permission sit anywhere on this machine, and run git there
      if (caller.role === 'controller' && !findProjectContaining(s, cwd))
        return denied('github-preflight answers a controller only for a folder inside a project this Host knows')
      const pre = await lifecyclePreflight({ gh: deps.github.run, originOf: deps.github.originOf }, cwd)
      return okBody(pre.ok ? { ok: true, repo: ghRepoArg(pre.repo) } : { ok: false, reason: pre.reason })
    }
    /**
     * GitHub reads through the user's gh (MCP P2-B), answered by the Host only (`deps.github`). The
     * repository is the Run's worktree or the project's root (`githubTarget`). A failing or pending
     * check is an answer; a gh that failed is `ghRefusal`'s status.
     */
    case 'github-pr': {
      if (args.run !== undefined && args.branch !== undefined)
        return bad("--branch goes with --project; a Run's branch is its worktree's")
      const t = githubTarget(deps, s, args)
      if ('error' in t) return t.error
      let branch: string
      if ('branch' in t) branch = t.branch
      else {
        const given = str(args.branch)
        if (given === null) return bad('--branch is required with --project: the head branch to look up')
        branch = given
      }
      // A bound Run's pull request is the one it is bound to, read in the binding's repository — not the newest of its
      // branch, which can be a closed one (GitHub lifecycle G3c2, design §8 Actions)
      const binding = 'run' in t ? t.run.githubState?.binding : undefined
      const bound = binding ? repoOfBinding(binding) : null
      const found = binding && bound ? await prByNumber(t.gh, t.cwd, bound, binding.number) : await prForBranch(t.gh, t.cwd, branch)
      return found.ok ? okBody({ branch: binding && bound ? binding.headBranch : branch, pr: found.pr }) : ghRefusal(found)
    }
    case 'github-ci': {
      if (args.run !== undefined && args.pr !== undefined)
        return bad("--pr goes with --project; a Run's pull request is the one it is bound to, or its branch's")
      const log = args.log === undefined ? undefined : posInt(args.log)
      if (log === null) return bad('--log must be a CI run id (a positive integer, from a check\'s runId)')
      const t = githubTarget(deps, s, args)
      if ('error' in t) return t.error
      let pr: number
      // A GitHub lifecycle Run reads the pull request it is bound to: a lookup by branch picks open-else-newest and
      // can land on a closed PR of the same branch (G2, inventory I-§12.4). It reads it in the bound repository: in a
      // checkout with an `upstream` remote, gh would take another repository's PR of that number (G2 final review M10).
      const bound = 'run' in t ? t.run?.githubState?.binding : undefined
      const repo = bound ? (repoOfBinding(bound) ?? undefined) : undefined
      if (bound) pr = bound.number
      else if ('branch' in t) {
        const found = await prForBranch(t.gh, t.cwd, t.branch)
        if (!found.ok) return ghRefusal(found)
        if (!found.pr) return conflict("This Run's branch has no pull request")
        pr = found.pr.number
      } else {
        const given = posInt(args.pr)
        if (given === null) return bad('--pr is required with --project: a pull request number')
        pr = given
      }
      const checks = await readPrChecks(t.gh, t.cwd, pr, repo)
      if (!checks.ok) return ghRefusal(checks)
      if (log === undefined) return okBody({ pr, checks: checks.checks })
      // A bound Run reads the logs of its pull request's checks only (design §8, closes inventory I-§12.4).
      if (bound && !checks.checks.some((c) => c.runId === log))
        return conflict(`CI run ${log} ran no check of pull request #${pr}, the one this Run is bound to`)
      const tail = await failedLogTail(t.gh, t.cwd, log, repo)
      if (!tail.ok) return ghRefusal(tail)
      // Redacted here, in the Host, so the CLI and a Runtime's controller get what MCP gets (G2, design L22).
      return okBody({ pr, checks: checks.checks, log: { runId: log, text: sanitize(tail.text), cut: tail.cut } })
    }
    case 'github-issue': {
      if (args.run !== undefined) return bad('--run does not go with github-issue: give --project')
      const t = githubTarget(deps, s, args)
      if ('error' in t) return t.error
      const n = posInt(args.number)
      if (n === null) return bad('--number is required: the issue number')
      const read = await readIssue(t.gh, t.cwd, n)
      return read.ok ? okBody(read.issue) : ghRefusal(read)
    }
    /**
     * How It Works records (MCP P2-C), read only, answered by the Host only (`deps.readUnderstanding`).
     * `--project` is the project's id, as for `github-*`; its records are the understanding.json entry
     * whose key is the project's root (`recordsFor`). The file is read on every call, so a record the
     * app wrote a moment ago is there, and a file that cannot be read answers one fixed sentence:
     * nothing from the file, which holds the person's requests verbatim, goes into the refusal.
     */
    case 'understanding-list':
    case 'understanding-get': {
      if (!deps.readUnderstanding) return conflict('How It Works records are answered by the Astera Host')
      const projectId = str(args.project)
      if (projectId === null) return bad('--project is required: a project id (from `projects list`)')
      const id = cmd === 'understanding-get' ? str(args.id) : null
      if (cmd === 'understanding-get' && id === null) return bad('--id is required: a record id (from `understanding-list`)')
      const project = findProject(s, projectId)
      if (!project) return notFound(`unknown project: ${projectId}`)
      let file: StoreShape
      try {
        file = await deps.readUnderstanding()
      } catch {
        return { status: 500, body: { error: UNREADABLE } }
      }
      const records = recordsFor(file, project.path)
      if (cmd === 'understanding-list') return okBody(records.map(recordSummary))
      const found = records.find((r) => r.id === id)
      return found ? okBody(recordDetail(found)) : notFound(`unknown record: ${id}`)
    }
    /**
     * The GitHub writes (MCP P2-B), behind `mcpGithubWrite` at the gate. Only `jobs-create-from-issue`
     * commits a state of its own, so what keeps a keyed retry of the other two from acting twice is the
     * effect the Host's github dep marks (orchDeps).
     *
     * `github-pr-create` opens a pull request from a finished Run's branch: finished is the outcome
     * `runs-get` answers (`runView`) reading completed or failed; running and paused are not. A dirty
     * worktree is refused, and so is a branch that adds nothing. It always pushes first, never with
     * force (`createPullRequest`): an up-to-date branch is a no-op, a branch ahead of its upstream would
     * otherwise open the PR from the stale remote head, and a diverged one is rejected.
     */
    case 'github-pr-create': {
      const title = args.title === undefined ? undefined : str(args.title)
      if (title === null) return bad('--title needs a value')
      if (args.body !== undefined && typeof args.body !== 'string') return bad('--body must be text')
      const body = args.body as string | undefined
      // A boolean from MCP, or the string parseArgs makes of `--draft false` on the command line.
      if (args.draft !== undefined && ![true, false, 'true', 'false'].includes(args.draft as never))
        return bad('--draft must be true or false')
      const draft = args.draft !== false && args.draft !== 'false'
      const baseArg = args.base === undefined ? undefined : str(args.base)
      if (baseArg === null) return bad('--base needs a value: the branch to open the pull request against')
      const t = githubTarget(deps, s, args)
      if ('error' in t) return t.error
      if (!('branch' in t)) return bad("github-pr-create takes --run, not --project: a pull request is opened from a Run's branch")
      // githubTarget answered for a Run, so the dep is there.
      const g = deps.github!
      const outcome = runView(s, t.run).outcome
      if (outcome === 'paused') return conflict('This Run is paused; resume it first')
      if (outcome !== 'completed' && outcome !== 'failed') return conflict('This Run is still working')
      let changed: number
      try {
        changed = (await g.isClean(t.cwd)).changedCount
      } catch (err) {
        // isCleanWorktree's code prefix belongs to the worktree-remove path, and reads wrong here.
        const why = (err instanceof Error ? err.message : String(err)).replace(/^GIT_REMOVE_FAILED: /, '')
        return conflict(`Could not read the Run's worktree: ${why}`)
      }
      if (changed > 0) return conflict(`The Run's worktree has ${changed} uncommitted changes`)
      const base = baseArg ?? t.baseRef
      const commits = await g.readCommits(t.cwd, base)
      if (commits.length === 0) return conflict("The Run's branch adds no commits")
      const filled = fillFromCommits(t.branch, commits)
      const made = await g.createPr({
        worktreePath: t.cwd,
        repoPath: t.repoPath,
        branch: t.branch,
        base,
        title: title ?? filled.title,
        body: body ?? filled.body,
        draft,
        needsPush: true
      })
      if (made.ok) return okBody({ url: made.url, draft, pushed: true })
      // `pushed` rides on every failure: a create that failed after a push left the branch on the
      // remote. `exists` keeps gh's own words, which end with the existing pull request's URL.
      if (made.kind === 'exists') return { status: 409, body: { error: made.detail.trim(), pushed: made.pushed } }
      if (made.kind === 'rejected') return { status: 409, body: { error: 'The push was rejected', pushed: made.pushed } }
      const refused = ghRefusal({ ok: false, ...ghFailureSentence({ ok: false, stdout: '', stderr: made.detail, spawnError: made.spawnError }) })
      return { status: refused.status, body: { ...(refused.body as object), pushed: made.pushed } }
    }
    case 'github-ci-rerun': {
      const t = githubTarget(deps, s, args)
      if ('error' in t) return t.error
      const runId = posInt(args.runId)
      if (runId === null) return bad("--run-id is required: the CI run id (a positive integer, from a check's runId)")
      if (!('run' in t)) {
        const r = await rerunFailed(t.gh, t.cwd, runId)
        return r.ok ? okBody({ runId, rerun: true }) : ghRefusal(r)
      }
      // Through a Run, only a CI run of its pull request's head (GitHub lifecycle G4, design §8 Actions, closes inventory
      // I-§12.4): the pull request it is bound to, in the bound repository, or its branch's
      const binding = t.run.githubState?.binding
      const repo = binding ? (repoOfBinding(binding) ?? undefined) : undefined
      let pr: number
      if (binding) pr = binding.number
      else {
        const found = await prForBranch(t.gh, t.cwd, t.branch)
        if (!found.ok) return ghRefusal(found)
        if (!found.pr) return conflict(`no pull request for ${t.branch}`)
        pr = found.pr.number
      }
      const head = await prHead(t.gh, t.cwd, pr, repo)
      if (!head.ok) return ghRefusal(head)
      const ci = await ciRunHead(t.gh, t.cwd, runId, repo)
      if (!ci.ok) return ghRefusal(ci)
      if (ci.headSha !== head.headSha)
        return conflict(`CI run ${runId} ran on ${ci.headSha.slice(0, 7)}, not on the head of pull request #${pr} (${head.headSha.slice(0, 7)})`)
      // A run still going has nothing to rerun yet (G4 final review M4); gh saying so between the read and the rerun too
      const stillRunning = conflict(`CI run ${runId} is still running: rerun it once it has finished`)
      if (ci.status !== 'completed') return stillRunning
      const r = await rerunFailed(t.gh, t.cwd, runId, repo)
      if (!r.ok) return r.running ? stillRunning : ghRefusal(r)
      // A bound Run keeps the rerun, so a round waiting on that head waits for the new attempt (G4)
      if (binding) {
        const recorded = recordRunGitHub(deps.getState(), t.run.id, { rerun: { ciRunId: runId, attempt: ci.attempt, sha: ci.headSha, by: 'person' } }, now)
        if (recorded.ok) await deps.setState(recorded.state)
      }
      return okBody({ runId, rerun: true, pr })
    }
    /**
     * An issue becomes a Job, as the GitHub job source makes one (plugin Phase 4 J13): the objective the job sources'
     * writer makes of it, and the issue as the Job's source.
     * The checks are here, on the Host, so no client can skip them: a pull request, a closed issue and
     * an author the repository does not already trust with its code are refused. The objective and the
     * folder are the issue's and the project's, so a caller that gives either is refused.
     */
    case 'jobs-create-from-issue': {
      if (args.run !== undefined) return bad('--run does not go with jobs-create-from-issue: give --project')
      if (args.objective !== undefined)
        return bad("--objective does not go with jobs-create-from-issue: the issue is the Job's objective")
      if (args.cwd !== undefined) return bad("--cwd does not go with jobs-create-from-issue: the Job works in the project's folder")
      const t = githubTarget(deps, s, args)
      if ('error' in t) return t.error
      const n = posInt(args.number)
      if (n === null) return bad('--number is required: the issue number')
      const read = await readIssue(t.gh, t.cwd, n)
      if (!read.ok) return ghRefusal(read)
      const issue = read.issue
      if (issue.isPullRequest) return conflict(`#${n} is a pull request, not an issue`)
      if (issue.state === 'closed') return conflict(`Issue #${n} is closed`)
      if (!(ISSUE_JOB_ASSOCIATIONS as readonly string[]).includes(issue.authorAssociation))
        return denied(
          `Issue #${n} was written by a ${issue.authorAssociation} of the repository; only an owner, member or collaborator's issue becomes a Job`
        )
      const { project: _project, number: _number, ...rest } = args
      const reply = await createFromContext(deps, caller, handleCommand, {
        rest,
        cwd: t.cwd,
        ctx: issueContext(issue),
        sourceId: GITHUB_SOURCE_ID,
        sourceName: 'GitHub',
        itemId: String(issue.number),
        captured: capturedIssue(issue)
      })
      if (reply.status < 200 || reply.status >= 300) return reply
      return okBody({ ...(reply.body as object), issue: { number: issue.number, url: issue.url } })
    }
    case 'reset': {
      const open = s.dispatches.filter((d) => !d.endedAt)
      if (open.length > 0)
        return conflict(`refusing to reset while ${open.length} dispatch(es) are open`)
      // Rejected when none of the three flags is given — args.all used not to be read at all, so
      // --all was ignored (the else branch happened to do the same full reset, so only the result
      // was right) and a full reset ran silently with no flag at all. Defaulting a destructive
      // operation to "wipe everything" is dangerous — following this repo's principle of never
      // silently introducing dependencies or destructive operations, not saying what to wipe is
      // rejected with bad(...).
      // The flag check comes before the backup — a call that wipes nothing must not overwrite .bak
      // and destroy the backup from the previous reset.
      // **deps.getState() is read, not the snapshot s taken on entry.** backup() below is a new
      // yield point (write queue + copyFile), so overwriting with s any change that landed in the
      // meantime would lose it — if a worker's send disappears that way, the message an unacked
      // Delivery refers to is gone, an empty batch is replayed, the coordinator skips the ack and
      // everything after that goes undelivered (a livelock, seen in practice).
      // --all is emptyState, so there is nothing to capture.
      const wipe: (() => OrchState) | null =
        args.tasks === true
          ? () => ({ ...deps.getState(), tasks: [], dispatches: [] })
          : args.messages === true
            ? () => ({ ...deps.getState(), messages: [], deliveries: [] })
            : args.all === true
              ? emptyState
              : null
      if (!wipe) return bad('specify one of --tasks, --messages, --all')
      // The documented safety net for destructive operations — copies the current file **before** setState.
      await deps.backup?.()
      await deps.setState(wipe())
      return okBody({ reset: true })
    }
    default: {
      // **모르는 명령은 501 이지 404 가 아니다**(공개 CLI 설계 §8). 404 는 없는 id 의 자리다 — 둘을
      // 같은 것으로 두면 스크립트가 \"그 Job 이 없다\" 와 \"이 앱은 그 명령을 모른다\" 를 가르지
      // 못한다. 뒤의 것은 앱과 CLI 의 버전이 갈렸다는 뜻이고, 그것이 VERSION_MISMATCH(9) 의 뜻이다.
      //
      // **`never` 인 것이 빠짐 검사다.** 위의 `case` 들이 `SwitchedCommand` 를 다 덮으면 여기 남는
      // 타입이 `never` 이고, 하나라도 빠지면 그 이름이 남아 이 줄이 그 이름을 대며 깨진다. 값은
      // 런타임에 그냥 `cmd` 이므로 문구는 달라지지 않는다.
      const unhandled: never = routed
      return { status: 501, body: { error: `unknown command: ${String(unhandled)}` } }
    }
  }
}

/** Closes a Dispatch when its session goes away (exit). Moved here from coordinator.ts — because
 *  closeDispatch touches OrchState it has to live on the server side, which owns the state (the
 *  coordinator neither reads nor writes state at all). The wiring taps session exit events into
 *  here. Unlike handleCommand this is a session lifecycle event rather than a CLI command, so it is
 *  a separate function. */
export async function handleExit(
  deps: OrchServerDeps,
  e: { sessionId: string; exitCode: number }
): Promise<void> {
  // **An exit is not always an ending.** A Host-backed pty handle fabricates this code when the socket
  // to the Host goes away: no `pty-exit` can arrive for a pty whose channel is gone, so the handle ends
  // itself rather than leave the record waiting forever. The process on the other side is very probably
  // still running — the Host outlives the app, and a dropped connection is not the Host dying, so the
  // app re-attaches by id on the next handshake (slice 2 design §11).
  //
  // Closing the Dispatch on it is the one thing that must not happen. `candidates()` selects Tasks whose
  // latest Dispatch is closed, so a Dispatch closed here hands P1's reconciler a worker it reads as lost
  // and it starts a second agent in the worktree the first is still working in — spec §29 Scenario 2, the
  // failure this slice exists to prevent, reached through the app's own exit path rather than through the
  // boot cleanup that was hardened against it.
  //
  // Leaving it open costs a stall: if the pty really is gone (the reconnect reached a *different* Host),
  // nothing re-asks in this session and the Dispatch stays open until the next boot, whose cleanup reads
  // the Host's answer and closes it. That is the same asymmetry the rest of this slice chose, and the
  // same outcome `OrchRollTap.dispose` already accepts for an exit that arrives during a quit — a stalled
  // Job is a person noticing nothing moved, a duplicate agent is two agents writing one worktree.
  if (e.exitCode === PTY_LOST_SIGHT_EXIT_CODE) {
    deps.log?.(`session=${e.sessionId} was lost sight of rather than ended — its dispatch stays open`)
    return
  }
  const now = deps.now?.() ?? new Date().toISOString()
  // A session a cancel stopped (`tasks cancel`, universal agents Task 14): its end is seen now, which confirms the
  // cancel once it was the last of its stops. The Dispatch is closed already, so nothing below acts on it.
  const seen = observeStopEnd(deps.getState(), (d) => d.sessionId === e.sessionId)
  if (seen !== null) await deps.setState(seen)
  // The probe needs the provider and sessionId, and those are only on the Dispatch before it closes.
  const open = deps.getState().dispatches.find((d) => d.sessionId === e.sessionId && !d.endedAt)
  let limitResetsAt: number | null = null
  if (open && deps.probeLimit) {
    // The probe reads files — a failure there must not block the session cleanup path.
    try {
      limitResetsAt = await deps.probeLimit(open)
    } catch (err) {
      deps.log?.(`limit probe failed dispatch=${open.id}: ${String(err)}`)
    }
  }
  // What the Runtime was short of as the session ended (remote short resources design §5.7): asked only for a session
  // that was a work agent's, and before the state is read, as the probe above is
  let short: string | null = null
  if (open && deps.shortNote) {
    try {
      short = await deps.shortNote()
    } catch (err) {
      deps.log?.(`short-of-resources note failed dispatch=${open.id}: ${String(err)}`)
    }
  }
  // What a person is asked in, should the session be a reviewer's that leaves its Task to one: read before the state too.
  // A language that cannot be read costs the words alone
  const lang = open?.review && deps.lang ? await Promise.resolve(deps.lang()).catch(() => undefined) : undefined
  // getState is read again here — the state may have changed during the awaits above, and calling
  // setState with the pre-await snapshot would overwrite and lose that change (the write inversion
  // this has caused before). The same snapshot is kept in `before`: closeDispatch bumps
  // consecutiveFailures, and the review branch below needs the value it had before that bump.
  const before = deps.getState()
  const r = closeDispatch(
    before,
    { ...e, ...(limitResetsAt !== null ? { limitResetsAt } : {}), ...(short !== null ? { note: short } : {}) },
    now
  )
  if (!r.ok || r.value === null) return
  const closed = r.value
  const task = r.state.tasks.find((t) => t.id === closed.taskId)
  // 검토 Dispatch 가 보고 없이 닫혔으면 Gate 를 연다. closeDispatch 는 **Task 의 상태를 일부러
  // 건드리지 않는다** — 증명할 수 없는 결과를 주장하지 않는다는 규칙이고, 구현 Dispatch 에는 그것이
  // 맞다: Task 는 dispatched 에 남고 worker-start --retry-of 가 집어 간다. 검토 Dispatch 에는 그 길이
  // 없다. 검토자를 띄운 것은 앱이고 코디네이터에게는 그것을 다시 띄우는 명령이 없으며, worker-start
  // --retry-of 가 여는 openDispatch(state.ts) 는 reviewing 인 Task 를 명시적으로 거절한다("task is
  // awaiting a verdict") — ALLOWED.reviewing 이 dispatched 로 가는 칸을 열어 두는 것은
  // openRepairDispatch 하나만을 위해서지 이 문을 위해서가 아니다. 그대로 두면 Task 는 세션도 Gate 도
  // 없이 영원히 reviewing 이고, recomputeReady 는 completed 에서만 의존 Task 를 풀어 주므로 그 아래
  // 서브트리 전체가 pending 에 멈춘다. 가이드 2절의 표가 이 Gate 를 이미 약속하고 있다.
  if (!closed.review || task?.status !== 'reviewing') {
    await deps.setState(r.state)
    // `closedBy` is always absent here today: closeDispatch only matches a Dispatch with no
    // `endedAt`, and all three writers that set `closedBy` (worker-stop, worker-abandon,
    // run-pause) set `endedAt` in the same object — a person-closed Dispatch never reaches this
    // line. The branch stays as defence in depth, because it is the last place that can refuse:
    // a future writer that sets `closedBy` without `endedAt` would otherwise hand a deliberately
    // closed worker to recovery, which is the one thing recovery must never restart.
    if (!closed.closedBy) deps.onDispatchLost?.({ dispatchId: closed.id })
    return
  }
  const gated = blockForReview(
    r.state,
    { taskId: task.id, reason: t(lang ?? 'en', 'jobs.gate.reviewerGone', { dispatch: closed.id }), lang },
    now
  )
  if (!gated.ok) {
    // 여기까지 왔으면 Gate 를 열 수 없는 이유는 하나뿐이다(그 Task 에 또 다른 열린 Dispatch 가 있다).
    // Dispatch 를 닫은 것은 그대로 커밋한다 — 그것은 실제로 일어난 일이다.
    deps.log?.(`could not gate task=${task.id} after the reviewer session ended: ${gated.error}`)
    await deps.setState(r.state)
    return
  }
  // **consecutiveFailures 를 닫기 전 값으로 되돌린다.** closeDispatch 가 그것을 올리는 것은 회로
  // 차단이 무한 재시도를 막기 위한 것인데, 여기서는 그 재시도가 아예 불가능하고 되돌릴 사람은
  // Gate 를 받은 사람이다. 남겨 두면 검토자가 세 번 죽는 것만으로 멀쩡한 작업의 회로가 끊기고, 그것은
  // 이 Gate 가 막으려는 바로 그 일이다. store.ts 의 재시작 정리가 같은 상황에 같은 원칙을 적는다 —
  // "consecutiveFailures 는 건드리지 않는다: 작업이 틀렸다는 증거가 아니다". Gate 와 함께 한 번의
  // setState 로 커밋한다.
  const priorFailures = before.tasks.find((t) => t.id === task.id)?.consecutiveFailures
  await deps.setState({
    ...gated.state,
    tasks: gated.state.tasks.map((t) =>
      t.id === task.id && priorFailures !== undefined ? { ...t, consecutiveFailures: priorFailures } : t
    )
  })
}
