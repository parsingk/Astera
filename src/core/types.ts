import type { DiagnosticsReply, LogAsk, LogList, LogPage } from './diagnostics/types'
import type { PanelAnswer, PanelAsk } from './plugins/broker'
import type { Hold } from './remote/limits'
import type { PhoneGrant } from './remote/phoneGrant'
import type { PhoneOfferState, PhoneRow, PhonesStatus } from './remote/phoneStatus'
import type { ModelBillingKind } from './modelProfiles/types'
import type { RerunScope, RerunWhy, TestRunResult } from './tests/model'
import type { LanguageServerSettings, LspInstalled, LspOpenFile, LspServerStatus } from './lsp/model'
import type { GitHubLifecycleDefaults } from './github/lifecycleDefaults'
import type {
  KubeContexts,
  KubeFileKind,
  KubePreview,
  KubeReloadResult,
  KubeRenderResult,
  KubeRequest,
  KubeRunResult,
  KubeStatus,
  KubeTargetView,
  KubeVerb,
  Remembered
} from './kube/types'
import type { K8sObject } from './kube/objects'
import type { CountInfo, Dependents, EditBase, ForwardMessage, ForwardSpec, KindDef, LiveOp, LivePreview, LogMessage, LogSpec, ManifestMatch, ObjectRef, Read, SecretValue, ShellMessage, ShellSpec, WatchMessage, WatchSpec } from './kube/cluster/types'
import type { ReviewerSettings } from './settings/externalReviewers'
import type { AgentConfirmAnswer, AgentSecretWrite, AgentStates } from './agents/trustView'
import type { AccountPreset } from './agents/agentAccount'
import type { AgentDetection } from './agents/detect'
import type { AgentRow } from './agents/view'
import type { AgentUsageStore } from './agentTerminals/usage'
import type { AgentLimitChoice } from './agentTerminals/limitChoice'
import type { TextSearchAnswer } from './files/textMatch'
import type { Diagnostic } from './problems/diagnostic'
import type { PanelRefusalCode } from './plugins/pluginRows'
import type { PanelOpenMessage, PanelOpenRefusedMessage, PanelPlace, PanelUpdateMessage } from './plugins/panelTabs'
import type { Chord } from './keys/binding'
import type { ReviewerProbe } from './acp/probeTypes'
import type { CiFailureClass, GitHubInvalidatedReason } from './github/lifecycle'
import type { GitHubLifecycleView } from './github/view'
import type { RunConfig, RunStatus, SaveConfigsResult } from './run/config'
import type { EmulationMetrics } from './preview/viewports'
import type { CaptureResult, Rect } from './preview/pick/types'
export type { RunConfig, RunStatus, SaveConfigsResult } from './run/config'
import type { RunContext } from './run/build'
export type { RunContext } from './run/build'
import type { Jdk } from './run/jdk'
export type { Jdk } from './run/jdk'
import type { PythonInterpreter } from './run/python'
export type { PythonInterpreter } from './run/python'
// This file already has a HistoryEntry for session history, so the local-history one comes in under
// an alias. A deletion snapshot entry (originalPath, deletedAt, size, isDir) merely shares the name
// with that session history entry; the two types are unrelated.
import type { HistoryEntry as LocalHistoryEntry } from './files/localHistory'
import type { FileChangeBatch } from './files/changeBatch'
import type { AgentHistoryKind, AgentHistoryStore } from './agentHistory/types'
export type { HistoryEntry as LocalHistoryEntry } from './files/localHistory'
import type { Lang, LangPreference, Message } from './i18n'
import type { ScheduleRule, ScheduleConfig } from './scheduler/rule'
export type { ScheduleRule, ScheduleConfig } from './scheduler/rule'
import type { RollConfig } from './rolling/types'
export type { RollConfig } from './rolling/types'
import type { GitState } from './git/status'
import type { GitAmendInfo, GitBranchCreate, GitCheckoutRequest, GitCommitDetail, GitDiffReply, GitDiffTarget, GitLinesRequest, GitLogPage, GitOperation, GitOperationKind, GitOperationStop, GitPullRequest, GitPushRequest, GitRefTarget, GitRemoteAdd, GitRemoteRef, GitResetLoss, GitResetMode, GitSearchReply, GitSearchRequest, GitFileHistory, GitCompare, GitBlame, GitRebasePlan, GitRebaseRequest, GitSidebarRefs, GitStashDetail, GitStashSave, GitStashTarget, GitStatusSummary, GitSubmodule, GitFlowConfig, GitFlowFinish, GitFlowStart, GitFlowState, GitTagCreate, GitWorkTree, GitWriteEvent, GitWriteReply, OpenedRepo } from './git/panelTypes'
export type { GitState } from './git/status'
import type { GhProbe, RepoPrSnapshot } from './github/types'
export type { GhProbe, PrChecks, PrInfo, PrState, RepoPrSnapshot, GhStatusKind } from './github/types'
import type { ProjectUnderstanding } from './understanding/types'
import type { Provider } from './providers/meta'
import type { TerminalFont } from './terminal/font'
import type { GeneratorSettings } from './understanding/generatorSettings'
import type { DesktopNotifySettings } from './notify/settings'
import type { WorkspaceFeatures } from './settings/workspaceFeatures'
import type { PluginRail } from './settings/pluginRail'
import type { ModelDescriptor, ModelListResult } from './models/types'
import type { SlashRow } from './commands/slashFilter'
import type {
  ChatAnswer,
  ChatEvent,
  ChatState,
  PermissionMode,
  PermissionModeChoice,
  UnattendedPermission
} from './chat/types'
import type { ThemeId } from './theme/themes'
import type { ProfilePermission } from './agentProfiles/types'
import type { ModelProfileInput } from './modelProfiles/types'
import type { AuditDecision, AuditMode, AuditRule } from './audit/types'
import type { Hiding } from './credentials/types'
import type { RuntimeFacts, RuntimeSnapshot } from './controlPlane/report'
import type { ComparisonRow } from './controlPlane/compare'
import type { ConvTurn } from './history/convTypes'
import type { TaskFileTarget } from './panes/tabId'
export type { ConvTurn } from './history/convTypes'
// The Jobs sidebar shows a Task's status, so the orchestration domain's own enum comes in here. Only
// orchestration/types.ts is safe to reach for on its own: its single import is a type-only
// providers/meta.ts, already in tsconfig.web.json. view.ts never may — it imports isSamePath from
// files/tree.ts, which imports node:path. state.ts is node-free and, as of graph.ts's own type-only
// import of it (also in tsconfig.web.json's include list), already sits there too — not because
// anything here reaches for it, and that is still worth avoiding on purpose: it is main-side by role
// (the server owns OrchState), so importing it from here would make that reliance direct rather than
// incidental. Either way the wrong fix for a genuinely missing import is "types": ["node"] — it hands
// the renderer typecheck every Node global, which is the guard this note stands to protect.
import type { CheckResult, GateKind, JobSourceRef, MessageType, Outcome, RepairReason, TaskStatus } from './orchestration/types'
import type { CompletionView } from './orchestration/completion'
import type { McpHttpState, WorkspaceEvent, WorkspaceSummary } from './host/protocol'
export type { CompletionDetail, CompletionCheckDetail, CompletionView } from './orchestration/completion'
export type { MessageType, TaskStatus } from './orchestration/types'

// providers/meta.ts owns Provider. It is re-exported here so that the files which already imported
// Provider from types can stay as they are.
export type { Provider } from './providers/meta'

/** The new-session dialog's repository check (core/worktrees/git.ts probeRepoRoot). `unknown` is git
 *  not answering in time — a slow share, not a verdict — so Start stays open and only the worktree
 *  option, which needs the root, is held back. */
export type RepoProbe =
  | { kind: 'repo'; root: string }
  | { kind: 'none' }
  | { kind: 'unknown'; reason: RepoUnknownReason }
/** Why the repository check could not answer: git ran past its deadline (a slow share), git could not
 *  be started (not installed), the folder is not there, or something else failed (IPC, an odd spawn
 *  error). Each gets its own hint — blaming a slow share for a missing git sends people the wrong way. */
export type RepoUnknownReason = 'timeout' | 'no-git' | 'no-folder' | 'error'

/** A folder's remembered agent (an external registration), beside its account default. */
export interface DefaultAgent {
  id: string
  kind: 'terminal' | 'chat'
}

export interface Account {
  id: string
  label: string
  configDir: string
  color: string
  createdAt: string // ISO 8601
  // There is no isDefault field. Which account is the default is derived per provider from this list plus
  // the login state (accounts/defaultAccount.ts), so it cannot be decided one account at a time.
  provider?: Provider // which CLI — absent means 'claude' (kept for compatibility with existing accounts.json)
}

export interface DetectCandidate {
  configDir: string
  loggedIn: boolean // the verdict from accounts/loginStatus.ts (claude also checks Keychain on macOS)
  suggestedLabel: string // email, falling back to the folder name; ~/.claude is 'default account'
  provider: Provider // distinguishes the sources when detection results are merged
}

export interface CliStatus {
  ok: boolean
  version?: string
  // First non-empty line of stderr when the check failed, capped at 200 chars. Absent when the CLI
  // failed silently (no stderr at all) — distinct from `ok: false` alone, which only says "not this
  // folder" without saying why (design D3).
  error?: string
}

export type SessionStatus = 'running' | 'exited'

export type SessionKind = 'terminal' | 'chat'

export interface SessionInfo {
  id: string
  accountId: string
  cwd: string
  status: SessionStatus
  exitCode?: number
  title: string
  resumeSessionId?: string
  rollAccountIds?: string[] // rolling account order; [0] is the initial account. One element waits out the reset instead of switching (every Job worker is one)
  rollPrompt?: string // the carry-on prompt sent when rolling (empty means the default). It rides every roll, so the respawned session's note keeps the text the user typed rather than a default resolved in whatever language the app was in
  slackNotify?: boolean // Slack progress notifications — decides hook injection and notifier registration at spawn, and propagates through rolling respawns
  bypassPermissions?: boolean // start without permission prompts — passes --dangerously-skip-permissions at spawn, propagates through rolling and resume
  schedule?: ScheduleConfig // recurring command schedule — only meaningful on the initial spawn; the coordinator owns its lifetime afterwards
  /** How the CLI runs. Absent means 'terminal' — every session before chat sessions, every Host note
   *  already written, every fixture (chat-sessions design §5). Read it through sessionKindOf(). */
  kind?: SessionKind
  /** Chat only: the protocol's own thread id once known (Codex threadId). What resume needs. */
  threadId?: string
  /** `'agent'`: an agent or Astera itself started this session — a Job's worker, reviewer or coordinator, or a session
   *  an agent made with `astera sessions create` or MCP — not a person from the new-session dialog. Its tab closes when
   *  the session ends (2026-10-20). Written into the pty's note at spawn, so it survives a Host handing the session back;
   *  absent on every session a person started and on every note written before it. */
  startedBy?: 'agent'
  /** The agent profile the session was started from (Agent Profiles design §5): its MCP exclusions and permission.
   *  Written into the pty's note at spawn like startedBy, so it survives a Host handing the session back; absent on a
   *  session started without one and on every note written before profiles. */
  agentProfileId?: string
  /** The session runs in its CLI's own sandbox (sandbox design §6), because its agent profile's switch is on. Written
   *  into the pty's or chat proc's note at spawn like Enforce's `enforced`, so it survives a Host handing the session
   *  back and a roll's successor starts in the sandbox too; absent on every session started outside it. */
  sandboxed?: true
  /** What protection `sandboxed` gives, set beside it by the session manager that knows the OS and the CLI: `sandbox`, the
   *  CLI's own sandbox, or on Windows a Claude session whose shell runs in Codex's sandbox (claude shell sandbox design
   *  D9); `deny-only`, a Claude session on Windows without that route, which gets only deny rules for its file tools (its
   *  shell is not restricted). What that start really got. In the note too, so a session taken back says the same. Absent
   *  when not sandboxed. */
  sandboxKind?: SandboxKind
  /** What a sandboxed start warned about (Task E fix rounds 2 and 3, core/sandbox/startWarnings.ts decides it): the work
   *  folder holds the home folder, Claude's shell cannot run under Ubuntu's AppArmor bubblewrap profile, or (Codex on
   *  Linux, fix round 5) a named path goes through a link in the work folder, so Codex refuses every command, or (Codex
   *  on Windows, Task P) the account's config.toml makes the elevated sandbox its default, so its ordinary Codex sessions
   *  run in it too and cannot read the login folders, or (Claude on Windows, claude shell sandbox design D9) its shell
   *  could not be put in Codex's sandbox: no Codex account or codex, its sandbox not set up, or anything else. Beside
   *  `sandboxKind` in the info and the note, so a Host worker's tab and a tab taken back after a restart show it too; the
   *  tab shows it as a line above the terminal or the chat. Absent when there is nothing to say. */
  sandboxWarnings?: SandboxStartWarning[]
  /** The session must run in its CLI's sandbox (final fix pass, C3: a sandboxed session asked for it, or for the work it
   *  made), so a start that cannot have it is refused, not started with less: on Windows a Claude session whose shell has
   *  no route into Codex's sandbox (claude shell sandbox design D5). In the note too, so a roll's successor is held to it
   *  as its chain was. Absent on every other session and on every note written before it. */
  sandboxRequired?: true
}

/** SessionInfo.sandboxKind: what the start recorded. core/sandbox/coverage.ts sandboxKindOf decides it, except for Claude
 *  Code on Windows, whose start records `sandbox` when its shell has its route into Codex's sandbox and `deny-only`
 *  otherwise (claude shell sandbox design D9). */
export type SandboxKind = 'sandbox' | 'deny-only'

/** SessionInfo.sandboxWarnings, one each (core/sandbox/startWarnings.ts sandboxStartWarnings). */
export type SandboxStartWarning =
  | 'claudeUserns'
  | 'linkInWorkFolder'
  | 'elevatedDefault'
  | 'claudeShellNoCodex'
  | 'claudeShellNotSetUp'
  | 'claudeShellUnavailable'
  | 'homeInWorkFolder'

/** The stored settings the resume modal reads to seed its checkboxes.
 *  A read-only snapshot — what actually gets enabled is settled by the modal and passed down as
 *  spawn opts. */
export interface ResumeDefaults {
  roll: RollConfig | null
  schedule: ScheduleConfig | null
  /** The agent profile the conversation ran as, while it is still there; null when none was recorded or it is gone. */
  agentProfileId: string | null
}

/** 워크트리 항목의 상태. **'missing' 은 없다** — 폴더가 사라졌다고 확인된 항목은 listWithStatus 가
 *  목록을 만들면서 레지스트리에서 걷으므로(그쪽 주석) 화면까지 오지 않는다. 'unreachable' 은 폴더
 *  확인이 확답을 주지 못한 항목이다(멈춘 네트워크 드라이브, 빠진 드라이브, 권한 오류) — 잊지 않고
 *  그대로 보여 준다. 나머지 질문은 "git 이 이 폴더를 아는가" 하나다. 'git-unchecked' 는 그 질문에
 *  git 이 답하지 못한 항목이다(시간 초과, 출력 한도, 닿지 않는 저장소) — 'orphan-dir' 과 달리 지워도
 *  되는 잔해라는 뜻이 아니다. */
export type WorktreeStatus = 'ok' | 'orphan-dir' | 'unreachable' | 'git-unchecked'

/** A git worktree record the app created — persisted in worktrees.json */
export interface WorktreeInfo {
  id: string // randomUUID
  repoPath: string // the original repo root (normalised with path.resolve)
  path: string // absolute path of the worktree
  name: string // slug (the directory name)
  branch: string // <username>/<slug>[-N]
  baseRef: string // short form of the base at creation time (e.g. origin/main)
  createdAt: string // ISO 8601
}

/** The stage worktree creation is in (core/worktrees/create.ts): fetching the base, `worktree add`,
 *  then copying the .worktreeinclude entries (only when there is such a file). */
export type WorktreeCreateStage = 'fetch' | 'checkout' | 'copy-includes'

/** One progress report from createWorktree. The counts only appear during copy-includes, and only once
 *  the entries have been measured — before that the stage alone is known. */
export interface WorktreeCreateProgress {
  stage: WorktreeCreateStage
  bytesCopied?: number
  bytesTotal?: number
  filesCopied?: number
  filesTotal?: number
}

/** main → renderer, for a worktrees.create call that carried an opId. `progress: null` means the
 *  worktree is made — cancelling is no longer possible, the session is starting. */
export interface WorktreeCreateEvent {
  opId: string
  progress: WorktreeCreateProgress | null
}

/** What a long explorer operation is doing right now: copying the target into Local History before a
 *  delete, removing it, or copying (paste, duplicate, a move across drives). */
export type FileOpStage = 'snapshot' | 'delete' | 'copy'

/** One progress report for an explorer file operation. count is the entries done so far in this
 *  stage (files, folders and links alike) — it starts again from 1 when the stage changes. */
export interface FileOpProgress {
  stage: FileOpStage
  count: number
}

/** main → renderer, for a files.remove / copy / importExternal / move call that carried an opId. */
export interface FileOpEvent {
  opId: string
  progress: FileOpProgress
}

export interface WorktreeListItem extends WorktreeInfo {
  status: WorktreeStatus // result of cross-checking `git worktree list` against directory existence
}

/** One branch offered as a worktree base. Declared here rather than in worktrees/git.ts because the
 *  renderer needs the shape and that module imports node:child_process — tsconfig.web.json whitelists
 *  node-free core files, so git.ts can never be one of them. */
export interface BranchRef {
  name: string // short form — 'main' or 'origin/main'
  remote: boolean // came from refs/remotes/
  current: boolean // the local HEAD branch
  updatedAt: string // ISO 8601 committer date, for display
}

/** How a branch sits against its base and its upstream. Declared here rather than in
 *  worktrees/push.ts for the same reason as BranchRef above: the renderer needs the shape, and
 *  push.ts imports git.ts, which imports node:child_process — tsconfig.web.json whitelists
 *  node-free core files, so push.ts can never be one of them either. */
export interface BranchPushState {
  /** Commits on this branch that the base does not have. **null means unknown** — the base ref
   *  could not be resolved — and must never be treated as 0. A branch with work on it would
   *  otherwise render as having nothing to push. */
  ahead: number | null
  behind: number | null
  hasUpstream: boolean
  /** The upstream is configured but no longer exists on the remote (git prints `gone`). */
  upstreamGone: boolean
}

export interface WorktreeRemoveResult {
  removed: boolean
  branchDeleted: boolean
  branchPreserved?: { branch: string; head: string } // set when an unmerged branch was preserved
}

export interface HistoryEntry {
  id: string // `${accountId}:${sessionId}`
  accountId: string
  sessionId: string
  projectPath: string
  title: string // the last user message, falling back to the first real user message, then to sessionId
  updatedAt: string // ISO 8601 (the file's mtime)
  filePath: string
  awaitingReply: boolean // true when the last meaningful message was the assistant's — drives the unread-reply marker (green dot)
  rootUuid: string | null // the key that identifies a resume fork (the same conversation)
  /** A file of the project's history that is not a row of the list: a codex child thread (a sub-agent's
   *  rollout, which repeats its parent's session id). page() leaves it out; deletionTargets() keeps it. */
  hidden?: true
  /** Set on a row that is an Antigravity or OpenCode conversation (absent on Claude and Codex rows). `home`: the folder of
   *  the Antigravity account that holds it; absent on the PC login's. */
  agent?: { kind: AgentHistoryKind; store: AgentHistoryStore; steps?: number; home?: string }
}

export interface TranscriptMessage {
  role: 'user' | 'assistant'
  text: string
  timestamp?: string
}

/** The last Bash tool call in a transcript and its result — `tool_use`(name `Bash`)/`tool_result`
 *  pair. There is no exit code in either provider's record, only `is_error`, so `failed` is a
 *  boolean and nothing here claims a precision the transcript does not carry. */
export interface LastCommand {
  command: string
  failed: boolean
  excerpt: string
}

export interface TranscriptPreview {
  entryId: string
  messages: TranscriptMessage[]
  truncated: boolean
}

export interface HistoryFilter {
  accountId?: string
  projectPath?: string
}

export interface HistoryPageRequest extends HistoryFilter {
  offset?: number
  limit?: number
}

export interface HistoryPage {
  entries: HistoryEntry[]
  total: number
}

/** One row of the per-project history list (the session list is fetched separately when the row is
 *  expanded via page()).
 *  A lazy model: built cheaply from a folder listing, mtimes, and the cwd of the newest file. Session
 *  counts and unread tallies need transcript parsing, so a collapsed row does not offer them — expand
 *  the row and read them off the session list. */
export interface ProjectSummary {
  accountId: string
  projectPath: string
  name: string // the last path segment of projectPath (for display)
  updatedAt: string // ISO — mtime of that project's newest file
}

/** history.deleteProjects 의 결과. reason 은 SESSION:<제목> / RUN:<이름> / UNKNOWN / FAILED / AGENT_HISTORY(지우지 않는
 *  Antigravity·OpenCode 대화가 남아 숨긴 채로 둔다) 중 하나다 —
 *  문장이 아니라 태그로 오는 이유는 worktrees 쪽과 같다(번역은 렌더러의 몫). */
export interface HistoryDeletionResult {
  deleted: string[]
  skipped: { projectPath: string; reason: string }[]
}

export interface HistoryProjectsPageRequest {
  accountId?: string
  offset?: number
  limit?: number
  /** Project paths the renderer is hiding. Optional like accountId — absent filters nothing, so a
   *  caller that does not know about the field keeps the old behaviour. */
  hiddenPaths?: string[]
}

export interface HistoryProjectsPage {
  projects: ProjectSummary[]
  total: number
}

/** One rate-limit window (the 5-hour session window, or the weekly one) — usage % and reset time */
export interface RateLimitWindow {
  usedPercent: number // 0-100 (rounded to an integer)
  resetsAt: string | null // ISO 8601, null when unknown
}

/** The result of asking the account API for its usage directly. Unlike the statusLine snapshot
 *  (SessionUsage) this is fetched independently of session state, so it still answers with the current
 *  figure when a session halted by a limit has left that snapshot frozen at a stale value.
 *  status: 'ok' = at least one window was obtained, 'unavailable' = no credentials, 'error' = the
 *  request or the parse failed. */
/** The bucket that is fullest, and when it lets go.
 *
 *  Why this is carried alongside maxPercent rather than derived later: the reset time is only in the
 *  response, and the response is discarded once the percentage is read. Without it the only sources of
 *  a reset time are the screen phrase and the statusLine snapshot — and a session halted at a limit
 *  has neither (the phrase may never be printed, the snapshot is frozen). Measured 2026-08-30: a
 *  session waited ten hours with `five_hour.resets_at` sitting in an answer nobody kept. */
export interface RateLimitPeak {
  percent: number
  /** ISO 8601. null when the bucket carries no reset (an inactive scoped bucket, an older response). */
  resetsAt: string | null
  /** Is this a weekly bucket — what a block record needs to know about the wait it is recording. */
  weekly: boolean
}

export interface RateLimitUsage {
  session: RateLimitWindow | null // the 5-hour window
  weekly: RateLimitWindow | null // the weekly (7-day) window
  /** The highest usage % across every limit bucket (session, weekly_all, weekly_scoped and so on) —
   *  this is the value the limit verdict uses. The two windows alone are not enough; see the comment
   *  on maxPercentOf in core/usage/rateLimit.ts. */
  maxPercent: number | null
  /** The bucket maxPercent came from, with its reset time. null when no bucket was readable. */
  peak: RateLimitPeak | null
  status: 'ok' | 'unavailable' | 'error'
}

/** One account's usage as the account panel reads it (design doc §3.3/§4).
 *
 *  `readAt` is what the overlay's "updated N ago" is measured from. `remembered` says the most recent
 *  fetch for this account did not reach the API and this figure came out of AccountUsageStore — the
 *  row dims it at opacity .45, the same convention a stale PR badge uses.
 *
 *  RateLimitUsage's `peak` is deliberately absent: its only job is the discard arithmetic inside the
 *  store (§3.2), and nothing on the renderer side reads it. `maxPercent` is absent for the same
 *  reason — the meter draws the two named windows, not the fullest bucket.
 *  There is no `status`: an account with nothing to show is simply absent from the map, which is what
 *  the row reads as "draw nothing" (§5). */
export interface AccountUsage {
  session: RateLimitWindow | null // the 5-hour window
  weekly: RateLimitWindow | null // the weekly (7-day) window
  readAt: string // ISO 8601
  remembered: boolean
}

/** A usage snapshot for an active session, taken from the Claude Code statusLine payload
 *  (context_window, rate_limits). The values are Claude's own, so no context-window-size (200k/1M)
 *  heuristics and no credentials are needed. */
export interface SessionUsage {
  context: { usedPercent: number; usedTokens: number | null; windowSize: number | null } | null
  session: RateLimitWindow | null // the 5-hour window
  weekly: RateLimitWindow | null // the weekly (7-day) window
}

/** What one API response of a session spent, off the lines its provider writes (core/usage/claudeTokens.ts,
 *  core/usage/codex.ts): `input` counts every input token the model read, cached ones included, so a Claude figure
 *  and a Codex one mean the same thing. `at` is when the provider wrote it, null for a line that carries no time. */
export interface TokensSpent {
  at: string | null
  input: number
  output: number
}

/** The tokens a Task's or a Run's sessions used, as `runs get` and `tasks-get` give them (observe mode design §10), and
 *  through those MCP's get_run and get_task, the SDK's runs.get and tasks.get and Run detail in the app. `total` is
 *  `input + output`. Absent where nothing was read, never zeros: cost in money is not known. */
export interface TokenTotals {
  input: number
  output: number
  total: number
}

/** Rolling progress (main to renderer, for the banner both views wear — the terminal and the chat pane) */
export interface RollStateEvent {
  sessionId: string
  // 'nudged' and 'stalled' are momentary events, not lasting states — the renderer leaves them out
  // of the banner and only Slack is told (see SessionStateBanners.rollBannerVisible)
  // 'adopted' is a codex rolling chain that came back from the Host and could not be told whether
  // its account was already at its limit — asking is unsafe (see CodexRollingCoordinator.register),
  // so it will not roll until codex writes its next rate_limits record. It is a lasting state like
  // the first three, and it needs to be its own rather than a 'waiting': there is no retry armed and
  // no time to put in `nextRetryAt`, and a banner promising a resume that nothing has scheduled is
  // worse than the log line it replaces. Cleared by that next record.
  state: 'switching' | 'trust' | 'waiting' | 'nudged' | 'stalled' | 'adopted' | 'none'
  accountLabel?: string // the account being switched to, when state='switching'
  // A re-publish of state='switching' (reattaching the banner to the new sessionId after a respawn).
  // It is not a new switch, so the renderer treats it the same but Slack ignores it to avoid a
  // duplicate notification
  reattach?: boolean
  nextRetryAt?: string // ISO — the retry time, when state='waiting'
  // When state='waiting': nobody said when the limit resets, so `nextRetryAt` is only when it is tried again
  // (core/rolling/retry.ts) and no screen may call it the reset.
  retryOnly?: true
  scope?: 'session' | 'weekly' // which limit, when state='waiting' — selects the banner wording and time format
  // When state='waiting': the limit was inferred from a usage figure alone (the claude coordinator's
  // fallback trigger), so nothing is typed when it lifts — the person resumes. `nextRetryAt` is then when
  // the window resets, not a resume time; the banner and the notices word it so (2026-10-19).
  manual?: boolean
}

/** Schedule progress (main to renderer, for the banner both views wear — the terminal and the chat pane) */
export interface SchedStateEvent {
  sessionId: string
  state: 'active' | 'off' // off covers turning it off, the session ending, and clearing the old id when rolling re-keys it
  nextAt?: string // ISO — the next run time, when state='active'
  rule?: ScheduleRule // for the rule summary shown in the banner
  /** An agent terminal session's round typed its text and withheld the Enter (the agent started working, or a confirmation
   *  opened, while it was typed). Sent once for that round, with the entry's own state; the banner does not read it. */
  typedHeld?: true
}

/** Where a session stands right now (core/sessions/attention.ts's own type, restated here). This file cannot
 *  import that module directly: it is compiled by tsconfig.web.json for the renderer too, and every
 *  entry in that config's include list resolves under src/core or src/renderer — nothing there ever
 *  reaches into src/main, unlike the softer, core-internal "role" boundary this file's note on
 *  orchestration/state.ts describes (above). So this is the single declaration, and core/sessions/attention.ts
 *  re-exports it rather than carrying a copy that would have to be kept in step by hand. */
export type Attention = 'idle' | 'working' | 'waiting'

/** The tool call a session's Claude Code is waiting on, captured by the PreToolUse hook **before** the
 *  CLI draws its dialog (core/sessions/pendingPrompt.ts). `input` is the model's own tool input, untouched — for
 *  `AskUserQuestion` the questions the conversation view draws as a card. Gone once the matching
 *  PostToolUse, or the turn's Stop, arrives. Only Claude sessions produce this: codex has no hooks. */
export interface PendingToolPrompt {
  toolUseId: string
  tool: string
  input: unknown
  /** When the capture arrived, ms since epoch. */
  at: number
}

/** One project terminal. `label`: the name it was opened with (a DeepSeek account's sign-in tab names its account); absent
 *  for a plain shell. */
export interface TerminalInfo {
  id: string
  projectPath: string
  label?: string
  /** The agent whose account's sign-in tab it is (agentAccounts.signInTerminal): 'deepseek-harness' or 'hermes'. */
  badge?: string
}

/** The recent output replayed into xterm when the panel is re-entered */
export interface TerminalBuffer {
  id: string
  buffer: string
  label?: string
  badge?: string
}

/** An Antigravity or OpenCode session the Host started (S5b, note kind `agent`), as the app holds it: its pty is in the
 *  terminal manager under `id`, the session's `agt_` id, which is also the terminal id the tab types, sizes and reads
 *  output by (`terminal.write`, `terminal.resize`, `terminal:data`, `terminal:exit`). Read from the pty's note:
 *  `agentId` is the `ext_` registration it was started from, `title` the one it was given, `conversationId` the agent's
 *  own conversation when the Host knew it at the adoption. */
export interface AgentTerminalInfo {
  id: string
  agentId: string
  cwd: string
  title: string | null
  conversationId?: string
}

/** An agent terminal session's state as the Host last pushed it (`agent-terminal-state`). `state` is `working`,
 *  `waiting` (on a person, with `prompt` when that is a permission or a question) or `unknown`; `alive` is false once
 *  its pty ended, and true again after a resume. `title` is the agent's own, when its report carried one. `customTitle` is
 *  the name a person gave the session (release step 7, `agent-rename`), null once it is cleared; absent from an older
 *  Host, which has none. `model` is the provider and model of an OpenCode session's model profile as the Host says it now
 *  (Task 12 real run), and its billing when it is one the app knows (a local one's status bar shows no count of tokens),
 *  null for none; absent for another agent and from an older Host. Two in a row can be the same. */
export interface AgentTerminalState {
  id: string
  state: 'working' | 'waiting' | 'unknown'
  prompt: 'permission' | 'question' | null
  alive: boolean
  title?: string
  customTitle?: string | null
  model?: { modelProviderId: string; modelId: string; billingKind?: ModelBillingKind } | null
}

/** An agent terminal session main holds, with its replay buffer (what `terminal.list` is to a shell) and the state the
 *  Host last pushed for it, or null before any. */
export interface AgentTerminalHeld extends AgentTerminalInfo {
  buffer: string
  state: AgentTerminalState | null
}

/** JobTask.checks 의 한 칸 — CheckResult 에서 칩이 그릴 것만. outputTail·startedAt·endedAt 은 싣지 않는다
 *  (UI 설계 U4): 이 스냅숏은 사이드바가 바뀔 때마다 나가고, 칩이 그리는 것은 기호 하나다. */
export interface JobCheck {
  configId: string
  name: string
  status: CheckResult['status']
  /** 툴팁의 "실패 (exit N)". 값이 있으면 그대로 옮긴다 */
  exitCode?: number
  /** 밀리초. CheckResult 의 startedAt·endedAt 둘 다 있을 때만 — 툴팁의 "지난 라운드 실제 시간" */
  durationMs?: number
  unstable?: true
  /** A person let the round go on without it (plugin Phase 5 C9 skip-check); its status is not-run */
  skipped?: true
  /** It ran but could not tell whether the work passes (CheckResult.unknown, PE-B part 2); its status is error */
  unknown?: true
  /** It ran outside any sandbox though the Task's workers were sandboxed (CheckResult.outsideSandbox, Task K) */
  outsideSandbox?: true
}
/** JobTask.convergence — 자동 수정의 예산과 지금 자리. 정책 있는 Run 의 Task 만 갖는다(UI 설계 U3) */
export interface JobConvergence {
  repairs: number
  maxFixAttempts: number
  reviewRound: number
  maxReviewRounds: number
  /** 지금 열린 Dispatch 가 repair 면 그 사유. 아니면 null */
  repairing: RepairReason | null
  /** 사람이 자동 수정을 멈춰 뒀다(Task.convergenceOff) */
  stopped: boolean
}
/** One Task row of the Jobs sidebar. A projection of the orchestration Task, folded in main —
 *  OrchState itself never crosses the bridge (it carries messages, deliveries and dispatch records
 *  the view has no use for, and it would make the renderer re-derive what main already computed). */
/** What a worker waiting on a person waits for (R3 gap 1). */
export type NeedsPersonKind = 'permission' | 'question' | 'input'

/** One line of the list of what needs a person (IDE-04), folded in main from what each screen already shows: a session or
 *  a Job that waits for an answer, one that stands at a usage limit, a Job whose newest Run failed, and one whose newest
 *  Run is done. It says where to look; nothing is answered or approved from it. */
export interface NeedItem {
  /** The question, the session or the Run it is about: the same thing heard again is the same line. */
  key: string
  kind: 'waiting' | 'limit' | 'failed' | 'done'
  title: string
  project: { path: string; name: string }
  /** What it opens: a session's tab, or a Run in the Jobs view. */
  open: { sessionId: string } | { runId: string }
  /** The agent of a session: `id` for Claude and Codex (another agent's mark is its tab's). A Job's line has none. */
  agent?: { id?: Provider; name: string }
  /** `waiting`: what it asks. */
  ask?: NeedsPersonKind
  /** The question, the command it asks leave for, or the Task it is about. */
  detail?: string
  /** Since when it waits, or when its Run ended (epoch ms). Absent where nothing says so. */
  at?: number
  /** `limit`: when it goes on (epoch ms), only as the agent said it. */
  resetsAt?: number
  /** `limit`: nothing goes on by itself. */
  manual?: true
  /** `failed` and `done`: what its checks came to, without the ones a person skipped. Absent where it has none. */
  checks?: { passed: number; total: number; failed: string[] }
}

/** Where a Task of a Job with other computers runs (several-remotes design §17). No `name`: on this computer. */
export interface JobComputer {
  name?: string
  runtimeId?: string
  /** The agent there: its provider, and what that computer calls the accounts, in the order they are changed to. */
  provider?: Provider
  accounts?: string[]
  /** What that computer calls the run configurations its result is checked with. */
  checks?: string[]
  /** The session there that works on it, or did last, to open in a tab of that Runtime. */
  sessionId?: string
  /** What is done with it there, while its attempt is open and it is not simply being worked on. */
  step?:
    | { at: 'sending' | 'fetching' | 'reviewing' }
    /** No `hold`: a reason this version does not know. */
    | { at: 'held'; hold?: Hold }
    | { at: 'checking'; done: number; of: number }
    | { at: 'repairing'; n: number; of: number }
    | { at: 'limit'; until?: string }
  /** The computer has not answered since `at`. `unsent`: before the work ever reached it. `why`: one that does not mend
   *  itself, that it takes this computer's pairing no more, or that a person disconnected it. */
  lost?: { at: string; unsent?: true; why?: 'unpaired' | 'disconnected' }
  /** A person may start it over on another computer now: this one is lost, or nothing works on it there any more. */
  movable?: true
}

export interface JobTask {
  id: string
  title: string
  /** The Task Astera adds to carry a GitHub lifecycle Run through GitHub (G7b): `ciWait` while its round waits for
   *  CI on the head it pushed (`since` is when the current wait began). Its stored title is not translated. */
  lifecycle?: { ciWait?: { pr?: number; sha?: string; since: string } }
  status: TaskStatus
  /** The worker session this Task was dispatched to, when this app process still has that session —
   *  so it is present for a worker that has exited as well as a running one, because the tab is still
   *  there either way. Absent means there is no tab to open and the Jobs view draws the row as
   *  unclickable: the Task was never dispatched, or its Dispatch is from a previous app run, or the
   *  worker is mid-launch and its real session id does not exist yet. */
  sessionId?: string
  /** 사람이 이 Task 에 지정해 둔 계정들, 순서대로(Task.accountIds). 상세 창의 `띄우기` 가
   *  스케줄러와 **같은 계정**을 고르려면 이 값이 필요하다 — 없으면 그 버튼이 기본 계정으로 띄워,
   *  같은 Task 가 누가 띄웠는지에 따라 다른 계정에서 돌게 된다. */
  accountIds?: string[]
  /** The agent profile the Task runs as (Task.agentProfileId), its id; the screen shows its name from the profile list. */
  agentProfileId?: string
  /** 가장 이른 열린 Gate. 없으면 이 칸이 없다.
   *
   *  **셋을 한 묶음으로 싣는다.** 한때 질문만 따로 실었는데, 화면에서 답하려면 `gate-resolve` 가
   *  요구하는 **id** 가 있어야 하고 선택지(gate-create --options)도 있어야 한다. 따로 실으면 셋이
   *  같은 Gate 를 가리킨다는 것을 아무것도 강제하지 않아, 그중 하나만 고쳐지는 날 화면이 A 의
   *  질문을 보여 주고 B 를 푼다. 묶어 두면 "열린 Gate 가 있나"도 검사 하나가 된다.
   *
   *  나머지 열린 Gate 는 아래 openGates 가 개수로만 말한다 — 한 번에 하나씩 답하는 자리이고,
   *  답하면 그다음 것이 이 자리로 올라온다.
   *
   *  `kind` 는 앱이 특별히 다루는 Gate 의 종류(Gate.kind) — 사이드바가 "소진" 칩을 그릴 근거가 이것뿐이다.
   *  repairs >= maxFixAttempts 로 되짚으면 사람이 한 번 더 허락한 수정(grantedExtra)이 그 셈을 깨뜨린다. */
  gate?: { id: string; question: string; options?: string[]; kind?: GateKind }
  openGates: number
  /** The provider of the Dispatch that is **running this Task right now**. A Dispatch that has ended
   *  does not count — the sidebar's rows are the running ones, and this is the field that badge draws
   *  from. */
  provider?: Provider
  /** The open Dispatch is a review by an external reviewer. `provider` stays set (it is the implementer's, and the UI reads
   *  it as "a Dispatch is open"), so a surface that draws the provider draws this name instead. */
  externalReviewer?: { id: string; name: string }
  /** The open Dispatch is an external agent working this Task (Phase 5 A1): its `provider` is a placeholder, so a surface
   *  that draws the provider draws this name instead (its id until the run reads the registry). */
  externalAgent?: { id: string; name: string }
  /** The external agent this Task names to work it (Phase 5 A1), set whether or not it runs now. */
  externalAgentId?: string
  /** The permission request the external agent working this Task waits on (Phase 5 A1), for the person to answer with
   *  one of its options (`reply`). Only while it is unanswered and its Dispatch open. */
  permissionAsk?: { id: string; question: string; options?: string[] }
  /** That Dispatch's startedAt. The renderer counts elapsed time from this with formatElapsed. */
  startedAt?: string
  /** 지금 멈춰 있으면 그 계정과 정지 사유, 그리고 리셋 시각. **열린 Dispatch 의 마지막 이력 항목에
   *  `resumedAt` 이 없을 때만 있다** — 끝난 Dispatch 의 열린 항목은 아무도 기다리지 않는 것이다
   *  (앱이 꺼져 outcome_unknown 으로 닫힌 경우가 그 갈래다).
   *
   *  **`reason` 이 함께 오는 이유.** 이 칸이 있다는 것과 "리셋을 기다린다" 는 같은 말이 아니다 —
   *  계정을 바꾸는 정지(`'switching'`)도 이 칸을 채우지만 그쪽은 기다리는 것이 아니고 리셋 시각도
   *  없다. 사유 없이 그리면 계정 전환이 "리셋 대기" 로 읽히고, 전환이 실패해 그 항목이 끝내 닫히지
   *  않으면 그 거짓말이 영구히 남는다.
   *
   *  `resetsAt` 이 없는 대기도 있다 — `'waiting'` 이어도 provider 가 시각을 주지 않는 경우가 있다.
   *  화면은 시각 없이 "기다리는 중" 만 그린다. */
  waiting?: { accountId: string; reason: 'waiting' | 'switching'; resetsAt?: string }
  /** Its open attempt's worker waits on a person (R3 gap 1): a permission prompt, a question, or a turn that ended with
   *  the agent at its prompt. Injected by whoever folds the snapshot (the Host from `sessionTurn`, main from the attention
   *  verdict), never stored. Not `waiting`: that one is the usage-limit wait above. */
  needsPerson?: { kind: NeedsPersonKind }
  /** **지금 도는 Dispatch** 가 몇 번 이어졌는가 — 그 Dispatch 의 **닫힌** 이력 항목의 수다. 0 이면
   *  이 칸이 없다. Task 전체의 합이 아니다: 재시도는 새 Dispatch 를 열므로 이 숫자가 0 으로
   *  돌아가고, 그때도 앞선 Dispatch 의 정지·재개는 상세 창의 타임라인에 그대로 남는다
   *  (core/orchestration/timeline.ts 는 Dispatch 마다 이력을 편다). */
  resumes?: number
  /** 이 Task 의 마지막 검증 라운드. **검사가 걸린 모든 Task 가 갖는다** — 자동 수정을 켠 Run 만이 아니다
   *  (UI 설계 U2). 없으면 검사가 없는 Task 이고, 그때 노드는 칩 줄 자체를 그리지 않는다. */
  checks?: JobCheck[]
  /** A round a person let go on without a check (plugin Phase 5 C9 skip-check) runs the checks after it: the one it
   *  runs now, or null when the skipped check was the round's last. Absent when no such round is live. */
  resumeAt?: string | null
  /** Its checks run again since then though it is over (Task.recheck): the completion block reads them anew when that
   *  begins and when it ends. */
  recheckAt?: string
  /** 자동 수정 정책이 있는 Run 의 Task 만 갖는다(`policyOf !== null`). 검사가 없는 Task 도 Run 에 정책이 있으면
   *  갖는다 — 검토만 걸린 Task 의 라운드를 그리기 위해서다. 없는 Run 에 실으면 의미 없는 3/2 가 모든 카드를
   *  따라다닌다. */
  convergence?: JobConvergence
  /** Which computer it runs on, on every Task of a Job that has others. */
  computer?: JobComputer
}

/** A Run's timeline kinds; the `github-*` ones are a lifecycle Run's GitHub steps (GitHub lifecycle design §5.5, G7b),
 *  from its record's log. */
export type JobEventKind =
  | 'run-created'
  | 'task-created'
  | 'dispatch-started'
  | 'message'
  | 'gate-opened'
  | 'gate-resolved'
  | 'limit-hit'
  | 'resumed'
  /** Job Continuity: the app restarted and this worker's process was gone (journal ATTEMPT_LOST). */
  | 'runtime-lost'
  /** Job Continuity: recovery strategy decision (journal RECOVERY_STRATEGY_SELECTED). */
  | 'recovery'
  /** A Task on another computer (several-remotes design §17): that computer stopped answering, */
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

/** 타임라인 한 줄. 저장된 레코드가 아니라 core/orchestration/timeline.ts 가 파생한 값이다.
 *  Jobs 사이드바의 JobTask 와 같은 자리에 있는 이유도 같다 — 렌더러가 그리는 투영이다. */
export interface JobEvent {
  /** ISO 시각. 정렬 기준이고 화면에 그대로 쓰인다 */
  at: string
  kind: JobEventKind
  /** 이 이벤트를 만든 레코드의 id. **종류 안에서만 유일하다** — 한 Gate 가 열림과 해제 두
   *  이벤트를 만들므로, 렌더러의 key 는 kind 와 함께 써야 한다 */
  sourceId: string
  taskId?: string
  /** Task 제목. 렌더러가 Task 를 다시 찾지 않게 여기서 붙인다 */
  taskTitle?: string
  /** kind === 'message' 일 때만. 배지 문구를 이것으로 고른다 */
  messageType?: MessageType
  /** 한 줄 요약 */
  summary: string
  /** 펼쳤을 때 보이는 본문. 없을 수 있다 */
  body?: string
  outcome?: Outcome
  /** kind === 'dispatch-started' 일 때만. 외부 검토자의 검토 Dispatch 에는 없다 — 그 Dispatch 의 provider 는
   *  구현자의 것이라 이름이 아니다(externalReviewer) */
  provider?: Provider
  /** 외부 검토자가 한 검토의 dispatch-started 일 때만 — provider 자리에 그 이름이 선다 */
  externalReviewer?: { id: string; name: string }
  /** An external agent's work (Phase 5 A1): its name stands where the provider would */
  externalAgent?: { id: string; name: string }
  /** 재시도로 뜬 워커인가 (Dispatch.retryOf) */
  retry?: boolean
  /** Which other computer the line is about (`remote-*`, and `dispatch-started` of a worker there), and how many commits
   *  went there with it or came back. */
  computer?: string
  commits?: number
  /** `remote-moved`: from which computer to which; a side left out is this one. */
  moved?: { from?: string; to?: string }
  /** 검토 Dispatch 인가 (Dispatch.review). 한 Task 에 구현과 검토의 dispatch-started 가 둘 나오므로,
   *  구별하지 않으면 같은 Task 를 두 번 시작한 것처럼 보인다 */
  review?: boolean
  /** 수리 Dispatch 인가, 그리고 왜 (Dispatch.repair). `review` 와 배타적이다 — 같은 이유로 있다:
   *  자동 수정이 도는 Task 는 구현 하나에 수리 여럿의 dispatch-started 를 내는데, 구별하지 않으면
   *  타임라인이 "같은 Task 를 네 번 시작했다" 로만 읽힌다. 명세 §28 이 원하는 흐름의 절반이다.
   *
   *  나머지 절반(검사 회차마다 "2 tests failed", "Re-running checks")은 여기 없다. 그 시각이 상태에
   *  없기 때문이다 — `Task.checks` 는 **마지막 라운드**만 갖고 `checkHistory` 는 통과/실패 수열만
   *  가진다. 지어내지 않는다(설계 §3 의 W4, 그리고 그 대가를 §6 에 적어 두었다). */
  repair?: RepairReason
  /** `dispatch-started` of an external attempt or review on a model profile (model profiles design 3.7): the model it ran
   *  on, '<Provider> · <model>' (modelLineOf), from the binding its start recorded. Absent without one. */
  model?: string
  /** 이 앱이 아직 아는 세션이면 그 id — 클릭하면 그 탭으로 간다. view.ts 의 jobTaskOf 와 같은
   *  판정이고 같은 이유로 주입받는다 */
  sessionId?: string
  /** A `github-*` line's facts (G7b): the commit, the check, its failure class, the pull request, a withdrawal's reason. */
  github?: { sha?: string; check?: string; class?: CiFailureClass; pr?: number; reason?: GitHubInvalidatedReason }
}

/** 상세 창이 한 번에 받는 것. 이벤트만 오던 것을 그래프까지 함께 주도록 넓혔고, 그래서 이름이
 *  timeline 이 아니다 — 창이 열릴 때 한 번 부르므로 두 번 왕복할 이유가 없다. */
export interface RunDetail {
  events: JobEvent[]
  /** 의존 깊이별 Task id (core/orchestration/graph.ts) */
  layers: string[][]
  /** Task id → 이 Run 안의 의존 id. **선을 긋는 것은 이것이고 layers 가 아니다** — 층은 자리만
   *  정하고, 어느 노드가 어느 노드를 기다리는지는 층에서 되살릴 수 없다(층을 건너뛰는 의존이 있고,
   *  같은 층의 모든 노드가 아래 층의 모든 노드를 기다리는 것도 아니다). */
  deps: Record<string, string[]>
  /** 깊이를 정할 수 없는 Task — deps 에 순환이 있다 */
  cyclic: string[]
  /** 이벤트 가운데 Job Journal 에서 온 줄(잃은 시도, 복구 결정)에 대한 것. 저널이 꺼져 있거나 아직
   *  읽지 않았으면 없다. */
  journal?: RunDetailJournal
}

/** 상세 창이 저널 줄에 대해 알아야 하는 두 가지(stage 3 T1). 저널은 메인 스레드에서 읽으므로 한 번에
 *  가장 최근 한 쪽만 읽고, Host 가 파일을 잡고 있으면 기다리지 않고 마지막으로 읽은 줄을 준다. */
export interface RunDetailJournal {
  /** Host 가 파일을 잡고 있어 이번에는 읽지 못했다 — 줄은 마지막으로 읽은 것이다. 다음 갱신 때 다시 읽는다 */
  busy: boolean
  /** 더 오래된 저널 줄이 남아 있다 — "이전 기록 더 보기" 가 한 쪽을 더 읽는다 */
  older: boolean
  /** 더 오래된 줄이 남았지만 한 번에 읽을 수 있는 쪽 수의 끝에 닿았다 — 버튼 대신 그렇다고 적는다 */
  capped: boolean
}

/** Run 이 끝났는지 — Task 상태에서 계산된다. 저장되지 않는다.
 *
 *  여기(web 포함 파일)에 선언하는 이유: JobRow 이 이 타입을 필드로 갖고, 그것을 계산하는
 *  core/orchestration/view.ts 는 node:path 를 끌고 와서 tsconfig.web.json 에 넣을 수 없다.
 *  그래서 타입은 이쪽이 선언하고 view.ts 가 가져간다 — TaskStatus 와 같은 방향이다. */
export type RunOutcome = 'running' | 'completed' | 'failed'

/** Jobs 목록의 한 줄. **도메인 타입이 아니라 화면이 읽는 모양이다** — view.ts 가 OrchState 에서
 *  계산해 내려보내고 저장되지 않는다.
 *
 *  **이름이 JobRun 이 아닌 이유.** 그 이름은 도메인의 "한 Job 의 한 회차" 가 가져간다
 *  (docs/2026-09-21-job-run-split-and-projects-design.md §4.2). 그리고 `Run`,
 *  `RunConfig`, `RunStatus`, `runId` 는 실행 구성(core/run/)의 것이라 도메인이 쓸 수 없다. 한
 *  단어를 세 가지가 두고 부딪히므로, 화면의 것은 화면의 말로 부른다. */
export interface JobRow {
  id: string
  /** The Job's objective, its first 500 characters (OBJECTIVE_PREVIEW_MAX, 5d): the detail and `jobs get` read it whole */
  objective: string
  /** 관리자가 있어야 하는데 없다 — 코디네이터 계정이 지정돼 있지만 붙어 있는 세션이 없다.
   *  **사이드바가 다시 띄우는 버튼을 내보이는 근거다.** 계정 지정이 없는 Run(옛 Run·CLI Run)은
   *  애초에 관리자를 기대하지 않으므로 거짓이다.
   *
   *  앱이 스스로 다시 띄우지 않는 이유는 Run.coordinatorSessionId 의 주석에 있다 — 탭을 닫는 것은
   *  사람의 결정이다. */
  coordinatorMissing?: boolean
  /** The chat coordinator Astera started ended its first turn without one Astera tool call (Run.coordinatorNoToolsAt). */
  coordinatorNoTools?: true
  /** 이 Run 이 동시에 열어 둘 Dispatch 수 — Run 이 들고 있는 값을 그대로 옮긴 것이다. 없으면
   *  DEFAULT_CONCURRENCY(core/orchestration/types.ts) 인데, 그 기본값도 여기서 채우지 않는다 —
   *  계산도 기본값도 이 값을 쓰는 쪽(RunDetail.tsx)의 일이라는 이 타입의 관례다.
   *
   *  **provider 칸은 없다.** Run 은 더 이상 provider 를 정하지 않는다 — Task 의 계정이 정한다
   *  (orchestration/types.ts 의 Task.accountIds). 한 Run 이 claude Task 와 codex Task 를 함께
   *  가질 수 있으므로 Run 줄에 실을 하나의 값이 아예 없다. 지금 도는 것의 provider 는 Task 줄이
   *  보여 준다(JobTask.provider — 열린 Dispatch 에서 온다). */
  concurrency?: number
  /** The agent profile the Job runs as (Job.agentProfileId), its id; the screen shows its name from the profile list. */
  agentProfileId?: string
  /** The model profile the Job's OpenCode Tasks run on by default (Job.modelProfileId), its id; the New Task form names it
   *  from the model profile list (model profiles design 3.7). */
  modelProfileId?: string
  /** 저장된 값이 아니라 Task 에서 계산된다 — core/orchestration/view.ts 의 outcomeOf */
  outcome: RunOutcome
  done: number
  total: number
  /** 이 Run 의 타임라인 이벤트 수(core/orchestration/timeline.ts 의 eventCountFor).
   *
   *  **화면에 그리지 않는다.** 이 값의 일은 sameSnapshot 을 깨우는 것이다 — Task 상태도
   *  openGates 도 움직이지 않는 메시지(질문, 워커의 진행 보고)는 나머지 필드를 하나도 바꾸지
   *  않아서, 이 숫자가 없으면 그 이벤트가 도착해도 푸시가 나가지 않는다. 시각이 아니라 개수인
   *  이유: 한 번의 쓰기가 여러 레코드에 같은 now 를 찍으므로 시각은 바뀌지 않을 수 있다. */
  eventCount: number
  /** 이 Run 의 워커가 프로젝트 폴더에 있고 **다른 Run 의 워커도 거기 있는가.** 사이드바가 그 줄을
   *  경고 톤으로 그리는 근거다.
   *
   *  막지 않고 표시만 한다. 한 폴더의 워커 여럿이 늘 위험한 것은 아니다 — 파일을 안 건드리는
   *  세션이면 충돌할 것이 없고, 앱은 그것을 알 수 없다. 조용히 슬롯을 건너뛰면 "이유 없이 안 도는
   *  Task" 가 되는데, 그것이 이 기능 계열이 없애려는 증상이다.
   *
   *  **왜 이 값이 필요한가**: 상한이 1 이면 배치 규칙이 워커를 프로젝트 폴더에 두는데(2 이상이면
   *  전부 워크트리), 그 안전 논거는 "상한 1 이면 그 폴더에 한 번에 하나"였다. 그 보장이 **Run
   *  별이고 위험은 폴더별**이라, 같은 프로젝트에 상한 1 인 Run 을 둘 만들면 각자 1슬롯씩 받아
   *  워커 둘이 그 폴더에서 동시에 일한다. 그때 커밋 의무도(cwd 가 Run 의 cwd 와 같아 붙지 않는다)
   *  병합 단계도(deps 가 같은 폴더에서 돌아 pendingMerges 가 비었다) 지나지 않아 **앱의 어떤
   *  기계도 알아채지 못한다.** 이 화면 말고는 아무도 그것을 말해 주지 않는다. */
  sharesProjectFolder: boolean
  /** 이 Run 의 Dispatch 가 쓴 워크트리 경로들 — 삭제 모달이 개수를 적고, 감추기 체크박스가 이
   *  경로들을 히스토리 숨김 목록에 넣는다. 비어 있으면 그 Run 은 프로젝트 폴더에서만 일했다
   *  (동시 실행 1 의 배치 규칙). */
  worktrees?: string[]
  /** How many places run-merge takes this Run's work from (integrate.ts mergedEnds): the worktrees above that still hold
   *  its result, and the branches the results of other computers came back on. Absent for none, and in a row an older
   *  Host made (snapshot.ts mergeCountOf). */
  mergeCount?: number
  /** The Run id of a Job row that shows its one Run (not nested): the row's id is the Job's, but its
   *  progress and `worktrees` are that Run's. run-merge knows Run ids only, so the detail window's merge
   *  button sends this. Absent on a nested Job row and on a Run row (whose id is already the Run's). */
  foldedRunId?: string
  /** The Job of a Run's own row. Absent on a Job's, whose id it is. */
  jobId?: string
  /** 사용자가 아직 '실행' 을 누르지 않았다 — Run 이 들고 있는 값을 그대로 옮긴 것이다.
   *  상세 창의 실행 버튼과 사이드바의 표시가 이 값으로 판단한다. */
  pendingStart?: boolean
  /** 사람이 이 예약을 세워 뒀다. 사이드바가 '⏸' 를 '▶' 로 바꾸고 '다음 …' 대신 '일시 중지됨' 을
   *  적는 근거다 — 세우면 무장하지 않으므로(firesDue) 그 줄이 그냥 사라지고, 말이 없으면 세운 예약과
   *  도는 예약이 화면에서 같아 보인다. */
  paused?: boolean
  /** The name of the controller that made this schedule, when its unpairing paused it (Job.pausedBy; remote governance
   *  design §8.2): the card says why it is paused, as only a person here can resume it. The schedule's own row only.
   *  This Runtime's own app and CLI only: a controller's jobs-view is folded from the sanitized state, which has no
   *  pausedBy (ruling R8-2). */
  pausedRevokedFrom?: string
  /** 이 Run 이 예약 템플릿이면 그 규칙 — Run 이 들고 있는 값을 그대로 옮긴 것이다. 있으면 이
   *  줄은 정의이고 스스로 돌지 않는다. 사이드바가 "매일 09:00" 을 적는 근거다. */
  schedule?: ScheduleRule
  /** 다음 발화 시각(epoch ms). 템플릿만 갖는다.
   *
   *  **저장된 값이 아니다** — ticker 가 메모리에 들고 있는 값이라 주입으로 들어온다
   *  (snapshotFor 의 nextFireOf). 렌더러가 스스로 계산할 수 없는 이유는 interval 이다:
   *  "무장 시각 + N분" 이라 그 앵커를 렌더러가 모른다. */
  nextFireAt?: number
  /** The names of the archived agent profiles this schedule uses (lifecycle design §5): its fires wait until they are
   *  restored, and the card says so in place of the next fire. A template's only, and only when there is one. Injected
   *  like nextFireAt (snapshotFor's archivedOf). */
  archivedProfiles?: string[]
  /** 이 템플릿이 지금까지 발화한 횟수 — Run 이 들고 있는 값을 그대로 옮긴 것이다.
   *  **children.length 와 다른 질문이다**: 기록을 지우거나 TTL 이 정리해도 이 값은 줄지 않는다. */
  fireCount?: number
  /** 이 회차가 몇 번째 발화인가. 자식만 갖는다. */
  fireOrdinal?: number
  /** 이 템플릿의 회차들, 최신순. 접힌 회차는 OrchSnapshot.runs 의 최상위에서 빠진다.
   *
   *  **예약이 아닌 Run 에는 이 칸이 아예 없다.** 빈 배열을 달면 sameSnapshot 의 문자열이 이유
   *  없이 길어지고, 화면에서 "회차가 아직 없는 템플릿"과 "템플릿이 아님"이 같아 보인다. */
  children?: JobRow[]
  /** The job source's item the Job was made from (plugin Phase 4 J18): the chip on its card and in its detail. */
  source?: JobSourceRef
  /** A GitHub lifecycle Run's GitHub side (G7b, design §8): the view `runs get` gives, for the Run detail's block and
   *  the card's chip. Absent for a Job without the lifecycle, and on a Job row with no Run yet. */
  github?: GitHubLifecycleView
  /** A lifecycle Run with ordinary Tasks of which none names a local check (design §7.2 S16): every repair goes to
   *  GitHub CI unchecked locally, which the Run's GitHub block says. */
  githubNoLocalCheck?: true
  /** How many computers its Tasks may run on; absent for this one alone (several-remotes design §17). */
  computers?: number
  /** Another computer handed this Job over (Job.placed). */
  placed?: true
  tasks: JobTask[]
}
/** Why the Jobs view has nothing to draw, when the reason is the Host rather than the state.
 *
 *  **The app no longer owns `orchestration.json`** (host control plane design §6): with no Host
 *  reachable there is no state to read, so `bootOrch` does not start — and the four features that
 *  share that startup stop with it. Before this plan none of them needed a Host at all, so a person
 *  meeting this has no way to guess what is missing. The four are named on this one surface and in
 *  the log line beside it (`jobs.host.features`), rather than growing four separate surfaces of
 *  their own (ruling F35).
 *
 *  Absent once orchestration is up, which is the ordinary case — then the snapshot's own emptiness
 *  means what it always meant.
 *
 *  **Not part of `OrchSnapshot`, and that is the whole of ruling F41.** A snapshot is per project and
 *  is only ever asked for and pushed with one open; this is one fact about the app's Host. Carried in
 *  the snapshot it vanished in exactly the state that needs it — a fresh install, or any window that
 *  has not opened a session, where the renderer substitutes an empty snapshot of its own. It travels
 *  on `orch.hostGate` / `orch:host` instead, neither of which knows what a project is. */
export interface OrchHostGate {
  /** `waiting` — the app is still trying to reach the Host. `unreachable` — it has given up for now;
   *  a toggle change or an app restart tries again from the top. */
  state: 'waiting' | 'unreachable'
  /** What went wrong, verbatim from the failure. Only on `unreachable`. */
  reason?: string
  /** The log file that carries the whole story. Named on screen because the reason above is one
   *  line and the person who needs more has no way to find this file otherwise. */
  logPath: string
}

export interface OrchSnapshot {
  runs: JobRow[]
  /** 이 프로젝트 폴더에서 지금 일하는 워커가 하나라도 있는가. **새 Run 을 만드는 창이 읽는다.**
   *
   *  위의 Run 별 값으로는 이 질문에 답할 수 없다 — 만들 때 그 Run 은 아직 없고, 기존 Run 하나가
   *  **혼자** 일하고 있으면 그 Run 의 sharesProjectFolder 는 거짓인데 상한 1 짜리를 하나 더 만드는
   *  순간 둘이 얽힌다. 그 경우를 놓치지 않으려고 폴더 사실을 따로 싣는다. */
  projectFolderBusy: boolean
  /** Which paired Runtime this snapshot is from, on a remote one only (remote runtime design §2.7): its view marks a
   *  stale or offline state. Absent for the local Host, whose snapshot is unchanged. */
  runtime?: RuntimeView
  /** Why the Runtime starts no new Job work now, on a computer used as a remote (remote short resources design §5.3): a
   *  short disk or memory whether or not anything waits, the limit only while something waits for it. Absent: it holds
   *  nothing back, or cannot tell. */
  hold?: Hold
  /** How many work agents wait to start, by Run id, for the Runs this snapshot shows. A row's Run is its
   *  `foldedRunId`, else its own id. Absent when none waits. */
  held?: Record<string, number>
  /** Of those Runs, the ones another computer handed over that would go on, and wait for it: it has not asked for them
   *  for a day (several-remotes design §12). Absent when none does. */
  away?: string[]
}

/** A paired Runtime as Settings › Remote Runtimes lists it (remote runtime design Phase 6): never its token. */
export interface RemoteRuntimeInfo {
  runtimeId: string
  name: string
  address: string
  port: number
  permission: 'read-only' | 'full-control'
  lastSeenAt: string | null
  /** null until this app has asked it anything since it started. */
  offline: boolean | null
  /** Why the last call went unanswered, when the link said: `gateway-closed` is the server's Astera off (R3 gap 2). */
  offlineReason?: string | null
  /** From its last hello, by any surface (remote governance design §4.1); absent before the first. */
  asteraVersion?: string
  platform?: string
  /** Whether that version is older than this app's (§4.3); absent with it. */
  older?: boolean
  /** What its last hello said it serves (remote workspace screens design §2.1): `remote.files`, `remote.files-find`, …;
   *  absent with it. */
  capabilities?: string[]
  /** Paired over SSH (managed SSH design §4): the destination its links go through, and nothing else of the route. */
  ssh?: { destination: string }
  /** This computer disconnected from it on purpose (remote status design §7.8): nothing dials it until it is
   *  reconnected, and `offline` is null. Absent when connected. */
  disconnected?: boolean
}

/** Why a remote preview's forward stopped and will not start again by itself (remote preview design §7.6): the Runtime
 *  is no longer one a preview may be opened on (paired read-only, not reached over SSH, or gone), or ssh failed for a
 *  reason waiting does not cure. Every other ssh failure is a drop, which is retried. The ssh reasons are named here
 *  rather than taken from sshRoute.ts's SshReason: this file is the renderer's too, and that one is Node's. */
export type PreviewFailure =
  | 'read-only'
  | 'ssh-only'
  | 'gone'
  // This computer disconnected from the Runtime on purpose (remote status design §7.8): it starts again when reconnected
  | 'disconnected'
  | 'ssh-auth'
  | 'ssh-host-key-unknown'
  | 'ssh-host-key-changed'
  | 'ssh-missing'
  | 'ssh-network'
  // It kept dropping and its restarts did not hold (remote short resources design §5.8): a person's Retry starts it again
  | 'gave-up'

/** A remote preview's forward, as its tabs see it (remote preview design §7.4): `connecting` before ssh listens for the
 *  first time; `up` while it does, `blocked` once the server's sshd refused a connection through it; `dropped` while
 *  it is being started again; `failed` when it will not be started again by itself. */
export type PreviewForwardState =
  | { kind: 'connecting' }
  | { kind: 'up'; blocked: boolean }
  | { kind: 'dropped' }
  | { kind: 'failed'; reason: PreviewFailure }

/** Pushed on `remote:preview` whenever a forward's state or its local port changes. */
export interface PreviewForwardMessage {
  forwardId: string
  local: number
  state: PreviewForwardState
}

/** The answer to `remote.preview.open`: the forward the tab now uses and the port to load, or why none was opened. */
export type PreviewOpenAnswer =
  | { ok: true; forwardId: string; local: number; ipv6: boolean; state: PreviewForwardState }
  | { ok: false; code: 'RUNTIME_NOT_FOUND' | 'RUNTIME_SSH_ONLY' | 'RUNTIME_READ_ONLY' | 'RUNTIME_DISCONNECTED' | 'BAD_TARGET' | 'STOPPED' | 'NO_LOCAL_PORT'; message: string }

/** The answer to `remote.preview.join`: the forward a tab's page turned out to be on, which the tab now uses too, with
 *  what it leads to on the remote. `ok: false` when that local port is no forward of the Runtime: it is this
 *  computer's own, and nothing was started. */
export type PreviewJoinAnswer =
  | { ok: true; forwardId: string; target: string; port: number; local: number; ipv6: boolean; state: PreviewForwardState }
  | { ok: false }

/** What Settings › Remote's connect card asks (remote workspace screens design §1.1): a pairing string, or an SSH
 *  destination with what the card has a control for. `newHostKey` re-confirms a changed SSH host key and nothing else. */
export interface RemoteAddRequest {
  pair?: string
  name?: string
  ssh?: { destination: string; hostKey?: string; newHostKey?: boolean; start?: boolean; remoteCommand?: string; fullControl?: boolean }
}

/** The added Runtime as `runtimes add` prints it, or why not: of the refusal's details, the SSH reason, the host keys the
 *  server offers and the address saved there. */
export type RemoteAddAnswer =
  | { ok: true; runtime: Record<string, unknown> }
  | { ok: false; code: string; message: string; reason?: string; fingerprints?: Array<{ type: string; fingerprint: string }>; listen?: string }

/** A paired Runtime's detail (remote governance design §10.1, §10.2): its pairing, what its hello said, its last report
 *  and this computer's extensions against it. `astera runtimes get --json` prints it, and Settings shows it. */
export interface RuntimeDetail {
  runtimeId: string
  name: string
  fingerprint: string
  permission: 'read-only' | 'full-control'
  createdAt: string
  lastSeenAt: string | null
  facts: RuntimeFacts | null
  /** This app's version, and whether the Runtime's is older (§4.3). */
  here: string
  older: boolean
  /** Whether the last ask was answered now; null when this read did not ask. */
  answering: boolean | null
  snapshot: RuntimeSnapshot | null
  /** Why no fresh report: the Runtime's refusal or its missing capability. */
  refusal?: { code: string; message: string; reason?: string }
  /** This computer's extensions could not be read (ruling R16-1): `comparison` is empty, the snapshot still shows. */
  localError?: true
  comparison: ComparisonRow[]
}

/** What a remote reply says about its Runtime beside the data (remote runtime design §2.7, §3.6). */
export interface RuntimeView {
  runtimeId: string
  /** The Runtime could not be reached for this reply. */
  offline: boolean
  /** The data is the last state read, not the Runtime's current one. */
  stale: boolean
  version: number
  /** The Runtime answered and refused the read (its Host down, say): never an empty, healthy Runtime. */
  error?: { status: number; code?: string }
  /** When this app last had an answer from it (ISO), for the offline line; absent before the first. */
  lastSeenAt?: string
}

export interface CoreEvents {
  'kube:watch': WatchMessage
  'kube:log': LogMessage
  'kube:shell': ShellMessage
  'kube:forward': ForwardMessage
  'session:data': { sessionId: string; data: string }
  /** A remote session tab's checkpoint (Phase 9b, main/remote/remoteStreams.ts): the view resets, writes `state`, then
   *  `pending`. `sessionId` is the tab's key, `<runtimeId>:<sessionId>`. */
  'session:reset': { sessionId: string; state: string; pending: string; cols: number; rows: number; exitCode?: number }
  'session:remote-size': { sessionId: string; cols: number; rows: number }
  /** The size the Host gave a local session's pty (any side's resize, or the size it has when the app's resize was kept
   *  for later): the tab shows the pty whole when it does not own the size. */
  'session:pty-size': { sessionId: string; cols: number; rows: number; /** Whether this machine owns the size. */ owned: boolean }
  'session:remote-exit': { sessionId: string; code: number }
  'session:remote-gone': { sessionId: string; code: string; message: string; reason?: string }
  /** A remote tab's connection dropped (`down`, reconnecting) or is back (`up`) (Phase 9b review I1). */
  'session:remote-link': { sessionId: string; state: 'down' | 'up' }
  'session:exit': { sessionId: string; exitCode: number }
  // main created a session without the renderer asking — an orchestration worker. The whole
  // SessionInfo is carried so the renderer can build the tab (the same value sessions.spawn returns).
  // It is not emitted on the user path (sessions.spawn) — doing so would place the same session twice.
  'session:created': SessionInfo
  'session:rolled': { oldSessionId: string; info: SessionInfo } // tab swap on rolling
  'session:rollState': RollStateEvent
  'needs:changed': NeedItem[] // what of this computer needs a person, whole (IDE-04)
  'session:busy': { sessionId: string; busy: boolean } // session working/idle — the spinner dot on the tab
  'session:schedState': SchedStateEvent // schedule banner
  'history:updated': { total: number }
  /** Rollout heads the codex index does not know yet, being read (core/history/scanProgress.ts).
   *  `active: false` closes it. Only a scan of 20 files or more is reported. */
  'history:scan': { active: boolean; done: number; total: number }
  'accounts:changed': { accounts: Account[] }
  // The unregistered history sources were re-scanned (fires after an account is added or removed)
  'accounts:ghostsChanged': { accounts: Account[] }
  'files:changed': { path: string; kind: 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir' } // watcher, one event (the older shape — still accepted by the renderer's subscribeFileChanges)
  /** The watcher's events, one message per FILE_CHANGE_BATCH_MS window (core/files/changeBatch.ts). */
  'files:changedBatch': FileChangeBatch
  /** Stage and copy progress of one worktrees.create, throttled to about 4 a second (core/worktrees/progress.ts). */
  'worktree:createProgress': WorktreeCreateEvent
  /** Progress of one explorer delete or copy that carried an opId, about 4 a second (core/files/fileOpProgress.ts). */
  'files:opProgress': FileOpEvent
  'git:changed': void // index/HEAD changes in the git dir, e.g. a commit from a session terminal — triggers a tree state refresh
  /** The Git panel's work tree changed (its index, HEAD or refs): the panel, the status bar item and open diff tabs read again. */
  'gitPanel:changed': void
  /** A Git panel write started in a repository, or its writes ended (kind null). */
  'gitPanel:write': GitWriteEvent
  /** One repository's PR snapshot was refreshed (or marked stale by the rate-limit breaker).
   *  The whole snapshot rides along — the renderer replaces, never merges. */
  'github:prs-updated': { repoRoot: string; snapshot: RepoPrSnapshot }
  /** The gh connection probe changed (app start, re-check, or an auth failure mid-flight). */
  'github:status': GhProbe
  /** Every claude account's last-known usage, re-sent whole on each tick (design doc §4). The
   *  renderer replaces the map, never merges — an account that dropped out has no reading to show. */
  'usage:accounts-updated': Record<string, AccountUsage>
  /** A desktop notification was clicked. Main has already raised the window; the renderer activates
   *  that session's tab, through the path the tab bar already uses (design doc §7), or opens the place
   *  `open` names for a notice no session owns (PE-D part 2a: a revoked plugin opens Settings, Plugins). */
  'notify:activate': { sessionId: string; open?: 'plugins' }
  /** An install running on the screen shown when neither CLI is present. `start` carries the command
   *  as one line so the screen can show what it is about to run; `out` is a chunk of the installer's
   *  own output, stdout and stderr together, because an installer says most of what matters on the
   *  second; `done` ends it, with the exit code or null when it never started. */
  'cli:install':
    | { cli: 'claude' | 'codex'; kind: 'start' | 'out'; text: string }
    | { cli: 'claude' | 'codex'; kind: 'done'; code: number | null }
  'run:data': { runId: string; data: string; end?: number } // run output, per run; `end`: the run's output length after it
  'run:status': RunStatus // run state change (running/stopping/exited)
  /** The run the console should move to. A chain's first run is what run.start returns and what the
   *  panel opens on; this arrives later, when the configuration the user actually pressed ▶ on starts.
   *  `projectPath` rides along because the renderer applies it only for the project it is showing —
   *  the same guard run.start's own result needs, and for the same reason: a foreign project's run
   *  taking the selection leaves the panel pointing at a console it will never draw. */
  'run:focus': { runId: string; projectPath: string }
  /** A step of a chain refused to start. Rare, because prepareLaunch assembles every step first;
   *  without it the failure is a tab that silently never appears. Already translated in main.
   *  `projectPath` rides along for the same reason `run:focus`'s does: the renderer applies the guard
   *  only for the project it is showing, so a chain failing in project A does not toast over project B. */
  'run:launchFailed': { message: string; projectPath: string }
  /** A preview page tried to open a window (`target=_blank`, `window.open`). The guest is never
   *  allowed a window of its own (main/preview/guest.ts); the address comes here so the renderer's
   *  link rule can decide — a loopback URL becomes another preview tab, anything else opens outside.
   *  `remote`: the guest is a remote preview's, which the renderer cannot tell once that guest's tab closed. */
  'preview:popup': { url: string; guestId: number; remote: boolean }
  /** A remote preview tab's page tried to move the whole tab to a loopback port that is not one of its Runtime's own
   *  here (remote preview design §7.5). Main refused it: the renderer says so, and offers to open that port. */
  'preview:otherPort': { url: string; guestId: number }
  /** A remote preview's forward changed state or local port (remote preview design §7.4). */
  'remote:preview': PreviewForwardMessage
  /** Main asks the renderer to give a session its agent browser tab — sent on the session's first
   *  `open(url)`, with that URL as the tab's first address. A no-op when the tab already exists. */
  'preview:agentTab': { sessionId: string; cwd: string; url: string; partition: string }
  /** The agent's script called `close()`. */
  'preview:agentTabClose': { sessionId: string }
  /** A script is running (true) or has finished (false) in this session's tab — the chip's ring. */
  'preview:agentBusy': { sessionId: string; busy: boolean }
  /** The agent acted on a point of its page: a click, a fill or a key press, with the acted element's
   *  centre in the guest's viewport CSS px and the viewport size at that moment. The renderer draws
   *  the pointer there (BrowserPane). Fire-and-forget: one for a session with no tab, or after its run
   *  ended, is dropped. */
  'preview:agentPointer': { sessionId: string; x: number; y: number; w: number; h: number; kind: 'click' | 'fill' | 'press' }
  /** Escape was typed inside this session's agent page. The key never reaches the host DOM (the guest
   *  is another renderer), so main catches it before the page does (agentBrowser/buffers.ts) and the
   *  renderer applies the same rule it applies to Escape on the host (BrowserPane). */
  'preview:agentEscape': { sessionId: string }
  'terminal:data': { id: string; data: string } // project terminal output
  'terminal:exit': { id: string; exitCode: number } // shell exited — the renderer removes that tab
  /** Main took a terminal back from the Host without the renderer asking — the reattach sweep, at
   *  startup or after a reconnect. The counterpart of 'session:created', and it carries the whole
   *  TerminalInfo for the same reason: the panel builds the tab from it.
   *
   *  It is **not** emitted on the user path (terminal.open), which builds its tab from that call's
   *  return value — emitting there would place the same terminal twice. The panel drops one whose
   *  projectPath is not the project it is showing; those stay alive in main, unshown, exactly as the
   *  list query already leaves them (see `terminalsWithCreated`). */
  'terminal:created': TerminalInfo
  /** Main took one of the Host's agent terminal sessions (S5b) into its terminal manager: at a sweep after a start or a
   *  reconnect, or for the `pty-opened` of a session started or resumed. Sent before its replay is asked for, as
   *  `terminal:created` is, and again for the same id after a reconnect or a resume. Never `terminal:created`: an agent is
   *  not one of the bottom panel's shells. `agentTerminal.list` answers the same for a window that mounts later. */
  'agentTerminal:created': AgentTerminalInfo
  /** The Host pushed an agent terminal session's state (S5b): every change, and where each stands after a (re)connect.
   *  Can arrive before that session's `agentTerminal:created`, and for a session main does not hold (an ended one). */
  'agentTerminal:state': AgentTerminalState
  // The Jobs sidebar's whole snapshot, re-sent on every orchestration state change. Small enough to
  // send whole (one project's Runs and Tasks) and it removes any question of the renderer's copy
  // drifting from main's. Which project it is folded for is the last one orch.list asked about, after
  // main's worktree-to-repository resolution (see OrchApi) — that call is the only thing that tells
  // main what the renderer has open.
  'orch:state': OrchSnapshot
  /** The Host gate changed, or was cleared (null). **Not scoped to a project and not conditional on
   *  one** — see `OrchHostGate` for what carrying it in the snapshot cost. Sent whenever it moves;
   *  `orch.hostGate` answers the same value for a window that mounts after the change. */
  'orch:host': OrchHostGate | null
  /** Who drives Jobs, as the Host last said it (limits L3), or null when nothing is known: no Host, a
   *  connection that went, or a Host too old to say. The Jobs sidebar reads it with the Host status to
   *  say why nothing moves (jobsStall). `host.driver` answers the same value for a window that mounts later. */
  'host:driver': HostDriverReport | null
  /** An agent app workspace changed, as the Host said it (agent workspace design): a state, with
   *  `open: false` when its desktop is gone, or the latest frame. `workspace.list` answers the live ones
   *  for a window that mounts later. */
  'workspace:event': WorkspaceEvent
  /** The MCP HTTP entrance changed, as the Host pushed it, or the connection to that Host came or went.
   *  `mcpHttp.status` answers the same value for a window that mounts later. */
  'mcpHttp:state': McpHttpView

  /** How It Works 의 저장 파일이 바뀌었다. **실린 값은 프로젝트 키이고, 받는 쪽은 그것을 쓰지
   *  않는다** — main 은 그 키를 원 저장소로 접어 두는데(설계 D1) 렌더러는 그 접기를 모른다.
   *  "다시 읽어라"는 신호로만 쓴다. 배경 재생성이 화면에 닿는 유일한 길이다. */
  'understanding:changed': string
  /** The project's problems may differ: ask problems.list again (main/problems.ts createProblemsPing). */
  'problems:changed': null
  /** The Host's plugin list differs from the last one main read (Phase 2 remaining): ask plugins.list again. */
  'plugins:changed': null
  /** An agent's change waits for the person in a plugin's panel, or no longer does (plugin agent tools design §3). */
  /** A plugin's Host code changed one of its status bar items (batch C design §1a); an empty text is the manifest's. */
  'plugins:status-text': { plugin: string; item: string; text: string }
  /** A source plugin's panel asked for the window that makes a Job from one of its items (batch C design §1b). */
  'plugins:source-job': { projectPath: string; source: string; item: string }
  /** A plugin's panel asked for a tab of its own (`panels.open`), and what such a tab changed of itself (`panels.update`):
   *  core/plugins/panelTabs.ts. */
  'plugins:panel-open': PanelOpenMessage
  'plugins:panel-update': PanelUpdateMessage
  /** A file opened in a panel that the panel's tab, in another project, could not take. */
  'plugins:open-refused': PanelOpenRefusedMessage
  'plugins:attention': { t: 'plugin-attention'; plugin: string; displayName: string; panel: string | null; callId: string; project: string | null } | { t: 'plugin-attention-end'; plugin: string; callId: string }
  /** A plugin panel asks the person something (PE-B part 1, main/plugins/panelAsk.ts): answered with plugins.answer. */
  'plugins:ask': { id: string; ask: PanelAsk }
  /** Main stopped waiting for that ask: it leaves the screen. */
  'plugins:askGone': string
  /** One of the app's keys was pressed in a page shown in a <webview> (a plugin panel, a browser tab), which never passes
   *  it to this document: main kept it from the page (main/pageKeys.ts), and the renderer runs it as from a text field
   *  (test matrix T17, finding A1). */
  'keys:fromPage': Chord
  /** A project's test results changed (Phase 3 Part 2): the project path */
  'tests:changed': string
  /** Every language server's state, whole (Phase 3 Part 3) */
  'lsp:state': LspServerStatus[]
  /** The open-task section's redraw trigger. **Not folded**, unlike 'understanding:changed' above —
   *  workUnits.json (what this section reads) is keyed by the raw session cwd, a different key space
   *  from understanding.json's origin-repo fold (ipc.ts's sessionTasks.* handlers explain why). The
   *  receiving side still does not compare the payload against `currentProject`; it is only a
   *  "read again" signal, whichever project it names. */
  'sessionTasks:changed': string
  // A native /goal arrived while a unit was already open on that session, so it opened nothing.
  // Carries the blocking unit's project and id so the toast it drives (App.tsx) can offer a button
  // that closes that unit directly, through the same call the row's own [완료] button uses.
  'sessionTasks:goalIgnored': { projectPath: string; blockingUnitId: string }
  /** These turns are new **or updated** for an open conversation view (main/conversation.ts) — not
   *  only new. A tool call's result routinely lands in a later read than its call did (a build, a
   *  test run, any long `Bash`), and when that happens the turn carrying that call is sent again in
   *  full, with the same `id`, its outcome now filled in — the renderer must replace a turn it has
   *  already drawn when this event names an `id` it already has, not only append ids it does not.
   *  Fires only for a session with an open conversation: the poll starts on `conversation.open` and
   *  stops once the last one closes, so a session nobody is looking at never reaches the renderer this
   *  way. `restarted` is the follow's own flag — the transcript file was recreated (e.g. a resumed
   *  session reusing the path) since the last read, so the renderer should treat this as a fresh
   *  conversation rather than an addition to what it drew. */
  'conversation:append': { sessionId: string; turns: ConvTurn[]; restarted: boolean }
  /** A session's attention verdict changed (core/sessions/attention.ts's `subscribe`). Unlike
   *  'conversation:append' this is **not** gated on an open conversation — it is the same per-session
   *  verdict the desktop notifier already reads, so it fires for every session regardless of which
   *  tab, if any, is showing its conversation. */
  'conversation:attention': { sessionId: string; value: Attention }
  /** A session's waiting tool call changed (core/sessions/pendingPrompt.ts's `subscribe`): captured, replaced, or
   *  cleared (`prompt: null`). Not gated on an open conversation, like 'conversation:attention'. */
  'conversation:pendingPrompt': { sessionId: string; prompt: PendingToolPrompt | null }
  /** A chat session's adapter reported something (core/chat/manager.ts's `subscribe`). Not gated on an
   *  open conversation, like conversation:attention. */
  'chat:event': { sessionId: string; event: ChatEvent }
}
export type CoreEventChannel = keyof CoreEvents

/** 한도에 걸린 세션을 어떻게 이어갈지. 'smart' 는 대화를 물려받지 않고 브리핑만으로 새 세션을
 *  시작한다(브리핑을 만들 수 없으면 적용되지 않는다). 'original' 은 기존 동작: 대화 파일을 넘겨
 *  `--resume` 으로 이어간다. */
export type ResumeStrategy = 'smart' | 'original'

/** 에이전트를 권한 확인 없이 띄우는가. 'yolo' 는 CLI 마다의 우회 플래그를 붙이고
 *  ('--dangerously-skip-permissions', '--dangerously-bypass-approvals-and-sandbox'), 'manual' 은
 *  붙이지 않아 에이전트가 권한 프롬프트에서 멈춘다.
 *
 *  **기본값이 'yolo' 인 이유는 Job 워커가 어디서 도는가에 있다.** 워커는 언제나 방금 만들어진
 *  워크트리에서 뜨고, 그 폴더에는 승인 이력이 없다 — 사람이 그 프로젝트에서 쌓아 둔 허용 목록은
 *  `.claude/settings.local.json` 에 있는데 Claude Code 가 그 파일을 gitignore 하므로 체크아웃에
 *  따라오지 않는다. 그래서 manual 로 둔 워커는 본 저장소에서라면 한 번도 묻지 않았을 것까지 묻고,
 *  자율로 돌라고 띄운 세션이 첫 명령에서 선다.
 *
 *  Orca(stablyai/orca)가 같은 문제에 내린 결론이기도 하다 — 그쪽은 에이전트별 기본 실행 인수를
 *  두고 그 기본값이 곧 우회 플래그다(`DEFAULT_TUI_AGENT_ARGS = YOLO_TUI_AGENT_ARGS`). */
export type AgentPermissionMode = 'yolo' | 'manual'

/** What an MCP client may do through the Host (MCP design M5). Default 'control' (M6). */
export type McpAccess = 'off' | 'read' | 'control'

/** An MCP client Settings can register Astera with by its CLI (core/install/mcpClients.ts). */
export type McpClient = 'claude' | 'codex'
/** Whether Astera is registered with that client: with the command Settings would register, with
 *  another one (an older install path, other args), not at all, or the client's CLI is not found. */
export interface McpClientStatus {
  state: 'registered' | 'different' | 'absent' | 'not-installed'
  /** Why a client reads as absent when its config could not be read; shown on the button. */
  detail?: string
}
export type McpRegisterResult = { ok: true } | { ok: false; message: string }

/** The MCP over HTTP setting in app-settings.json (MCP HTTP design §2), narrowed by core/settings/mcpHttp.ts. */
export interface McpHttpSettings {
  enabled: boolean
  port: number
  /** Bind 0.0.0.0 instead of 127.0.0.1. */
  lan: boolean
  /** Extra host names the entrance accepts besides localhost. */
  hosts: string[]
}

/** The MCP HTTP entrance as the settings screen sees it (MCP HTTP design §4). `host: false` when no Host
 *  that runs it can be asked: `reason: 'none'` while no Host is connected or the one there is not answering,
 *  `'older'` when a connected Host did not announce `mcp-http`. `state: null` until that Host answered
 *  `mcp-http-status`. */
export type McpHttpView = { host: false; reason: 'none' | 'older' } | { host: true; state: McpHttpState | null }

/** Astera Host slice 1: the app's view of the channel to the Host. Declared here rather than in
 *  src/main/host/client.ts so the renderer can name it without importing from src/main. */
export interface HostStatus {
  connected: boolean
  protocol: number | null
  hostVersion: string | null
  startedAt: string | null
  pid: number | null
  /** One clause saying why there is no connection, or null when there is one. */
  problem: string | null
  /** The Host is running an older build than this app — it outlived an update and still runs the
   *  previous host.js. The app replaces it on its own the first moment it holds nothing, and the Info
   *  tab offers to do it now (docs/2026-09-22-host-unresponsive-recovery-design.md F5 — the original
   *  host-replacement design is not in this repository). False whenever the version cannot be
   *  compared, and false for a Host *newer* than the app. */
  outdated: boolean
  /** **A Host is there and it is not answering.** Not the same as `connected: false`, which also
   *  covers "there is no Host" and "the connection dropped" — both of which have a way forward on
   *  their own, and this one does not: nothing closes, so nothing retries, and the Host holds a
   *  person's sessions while answering none of them (measured 2026-09-22, when a pty spawn stuck
   *  inside node-pty took the Host's whole event loop with it).
   *
   *  Set when the heartbeat goes unanswered, when a peer accepts the connection and never says hello,
   *  or when a Host too old for the heartbeat runs a request's deadline out. Cleared by any message
   *  from the Host at all. While it is true new ptys go to the app's own factory so work can continue,
   *  and the Info tab offers to end that Host and start another
   *  (docs/2026-09-22-host-unresponsive-recovery-design.md F1). */
  unresponsive: boolean
  /** The runtime directory this Host was started from is missing files. It runs on what it already
   *  loaded and will stall at its next spawn, so it is replaced the first moment it holds nothing —
   *  the same rule `outdated` gets, for a different reason (design F6). */
  runtimeIncomplete: boolean
  /** What the Host announced it can do (protocol.ts HOST_FEATURE_*); empty until a hello, and for a
   *  Host that predates the field. */
  features: string[]
}

/** Putting the Host's own runtime in place (win32), as the window shows it (stage 3 task 2).
 *
 *  `preparing` only while something is actually being written: a runtime that is already whole is
 *  checked without ever leaving `idle`, so an ordinary launch shows nothing. `slow` turns true once the
 *  install has run past about a second — a first install copies an 87 MB `node.exe` that an antivirus
 *  then scans — so the status bar can say it is still working rather than sit on the same words.
 *  `failed` stays until a later install succeeds; the Host then runs from the app executable, as every
 *  version before the runtime did, and the next start tries again. */
export type HostRuntimeInstallState =
  | { phase: 'idle' }
  | { phase: 'preparing'; slow: boolean; startedAt: number }
  | {
      phase: 'failed'
      /** Which short, translated sentence the status bar shows: the files could not be copied, the
       *  install ran past its two-minute deadline, or something else threw. `detail` keeps the raw
       *  error for the log and the tooltip. */
      reason: 'copy' | 'timeout' | 'unknown'
      detail: string
    }

/** Who drives Jobs, as a Host that announced HOST_FEATURE_DRIVER says it (limits pass L3). The app
 *  keeps the last one it was told on this connection and forgets it when the connection drops; an
 *  older Host says nothing, and then nothing is known. Written out here rather than imported from
 *  core/host/driver.ts because the renderer compiles this file and not that one.
 *
 *  `gate` is what the Host last read from the profile's settings file: `not-migrated` and
 *  `unreadable` are the two things that park it (driverOf), and null means it has not read the file
 *  yet (a Host that has just started is parked until it has, N2). */
export interface HostDriverReport {
  driver: 'host' | 'app' | 'parked'
  gate: 'no-settings' | 'migrated' | 'not-migrated' | 'unreadable' | null
  /** What this computer's own Host holds back while other computers may connect to it (remote short resources design
   *  §5.9), as `OrchSnapshot.hold` and `held` say it of a paired Runtime; `held` here is of every Run. Absent: nothing. */
  hold?: Hold
  held?: Record<string, number>
  /** The Runs that would go on and wait for the computer that handed them over (several-remotes design §12). */
  away?: string[]
}

/** How much of this app's work the Host is holding right now — the fact that makes the Info tab's
 *  Host row mean something, because it answers "will my work survive if I close this?".
 *
 *  **The three kinds of pty, the chat sessions' line processes, and runs are not the afterthought
 *  they look like.** `RunManager`'s quit teardown (`stopAppOwned`) skips every pty that outlives the
 *  app, exactly as the session and terminal managers do, so a Host-held run survives the quit too.
 *  Leaving it out would tell someone whose held work is a long build or a dev server that nothing of
 *  theirs is protected. See `hostHoldings` for what is still left out and why.
 *
 *  Asked separately from `HostStatus` rather than folded into it: the connection facts are known in
 *  the app the moment they are asked for, while this is a round trip to the Host, and a row that
 *  waited on the second would be a Settings modal that waits on a process that may be slow or gone. */
export interface HostHoldings {
  sessions: number
  terminals: number
  runs: number
  /** Chat sessions' line processes, alive. */
  chats: number
}

/** A folder opened in the explorer without a session, with whether it is there now. */
export interface ExplorerFolder {
  path: string
  missing: boolean
  unreachable: boolean
}

/** A new account of an agent that is no Claude or Codex. `dir` absent: a folder of its own is made; null: the sign-in the
 *  agent has on this PC; else an account folder `candidates` listed. `copySettings`: with the PC login's settings, for a new
 *  folder. */
/** A built-in agent's account, or a declared agent's (`plugin`: its key; provider plugin SDK D2), which copies no settings. */
export type AgentAccountInput =
  | { preset: AccountPreset; label: string; dir?: string | null; copySettings?: boolean }
  | { plugin: string; label: string; dir?: string | null }
/** A sign-in on this PC no account has. `loggedIn` null: it is not known. `removed`: a person took it out of the list
 *  before. */
export type AgentCandidate = { dir: string | null; path: string; label: string; loggedIn: boolean | null; removed: boolean } & (
  | { preset: AccountPreset; plugin?: undefined }
  | { plugin: string; preset?: undefined }
)
/** `who`: an Antigravity account's email, a Copilot account's GitHub user. */
export interface AgentSignIn { loggedIn: boolean; who: string | null }

/** The contract the renderer sees as window.api. The IPC adapter implements it. */
export interface CoreApi {
  accounts: {
    list(): Promise<Account[]>
    create(input: { label: string; color?: string; provider?: Provider }): Promise<Account>
    import(input: { label: string; configDir: string; provider?: Provider }): Promise<Account>
    /** 등록만 해제한다 — 디스크는 건드리지 않는다. **돌아가는 세션이 그 계정을 쓰고 있으면 거부하고
     *  막고 있는 세션 제목들을 돌린다**(main 의 accountRemovalBlockers): 현재 계정인 세션뿐 아니라
     *  그 계정을 롤링 대기 순서에 담고 있는 세션도 막는다 — 대기 계정이 사라지면 한도에 걸리는 순간
     *  갈아탈 곳이 없어 롤이 중단된다. */
    remove(id: string): Promise<{ ok: boolean; titles: string[] }>
    loginStatus(id: string): Promise<boolean> // the verdict from accounts/loginStatus.ts (claude also checks Keychain on macOS)
    detect(): Promise<DetectCandidate[]> // detection candidates, excluding registered and unregistered-by-the-user config dirs
    /** Unregistered config dirs as account-shaped history sources — this one keeps the ones the user
     *  unregistered, since their transcripts should stay visible. Never registry accounts: they cannot
     *  authenticate, so they must not reach session spawning, rolling or the account management UI. */
    ghosts(): Promise<Account[]>
    email(id: string): Promise<string | null> // the login email of a registered account (for the list)
    emailOfDir(configDir: string, provider?: Provider): Promise<string | null> // the email of an unregistered folder (to prefill the import dialog)
    logout(id: string): Promise<{ ok: boolean; message?: Message }> // claude auth logout (removes the credentials)
    syncSettings(id: string): Promise<{ ok: boolean; message?: Message }> // import the default account's settings and MCP servers
  }
  sessions: {
    spawn(opts: {
      accountId: string
      cwd: string
      cols?: number
      rows?: number
      resumeSessionId?: string
      resumeTranscriptPath?: string // resuming under a different account — the source transcript to copy into the target configDir
      rollAccountIds?: string[]
      rollPrompt?: string
      slackNotify?: boolean
      bypassPermissions?: boolean // start without permission prompts
      schedule?: ScheduleConfig // recurring command schedule
      kind?: SessionKind // default 'terminal'
      resumeThreadId?: string // chat only: resume this protocol thread instead of starting one
      /** Stop the Claude background session holding the conversation, then resume it here — the
       *  answer to a `CLAUDE_IN_BACKGROUND` refusal (core/sessions/claudeBackground.ts). */
      takeOverBackground?: boolean
      /** chat takeover P8: the new chat session's unattended-permission policy (hold, the default, or
       *  deny after 60 s). Ignored for a terminal session, which has no such policy. */
      unattendedPermission?: UnattendedPermission
      /** The agent profile picked in the new-session dialog (Agent Profiles design §6). Sent without bypassPermissions,
       *  which would otherwise win over the profile's permission. */
      agentProfileId?: string
      /** Release step 7, Task 5: a new session briefed by the conversation of a history row of any agent (History's
       *  세션 이어하기 to another agent), by its entry id. Its first prompt is the continue memo: a terminal gets its
       *  one-line pointer (Codex's through the resume sanitizer), a chat its text. No resume id is used, whatever else
       *  is sent. Rejects `NO_CONVERSATION: …` when nothing of the conversation could be read and `NOT_FOUND: …` for a
       *  row the history no longer has, before anything is started. */
      continueFrom?: { entryId: string }
    }): Promise<SessionInfo>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    ack(id: string, bytes: number): void // backpressure driven by the xterm write callback
    kill(id: string): Promise<void>
    /** With `afterTakeBack`, answered once the Host's startup take back has settled (bounded), for the layout restore. */
    list(opts?: { afterTakeBack?: boolean }): Promise<SessionInfo[]>
    /** Renames a session's tab. Resolves with the stored title — normalised, so an empty name comes
     *  back as the project folder name — or null when the session is already gone. The same title is
     *  Slack's message prefix and the desktop notification's title, so all three follow. */
    rename(id: string, title: string): Promise<string | null>
    /** Reads the stored rolling and schedule settings — prefills the resume modal */
    resumeDefaults(sessionId: string): Promise<ResumeDefaults>
  }
  history: {
    page(req?: HistoryPageRequest): Promise<HistoryPage> // a page of sessions within a project
    projectsPage(req?: HistoryProjectsPageRequest): Promise<HistoryProjectsPage> // a page of projects
    preview(entryId: string): Promise<TranscriptPreview>
    /** Release step 7, Task 5: the continue memo of a history row, of any agent, for a new session of another agent in
     *  `cwd`: written to the tab-resume folder; `pointer` is the one line that points at it (a terminal agent's
     *  `firstPrompt` on `sessions-create`), `text` the memo itself (a chat's first prompt). A deleted account's row is
     *  read with its folder's provider. `NOT_FOUND`: a row the history does not have; `PROVIDER_UNKNOWN`: a Claude or
     *  Codex row whose account is neither registered nor left on disk, so its kind is not known; `NO_CONVERSATION`:
     *  nothing of its conversation could be read. Nothing is to be started for any of them. */
    continueBrief(entryId: string, cwd: string): Promise<{ pointer: string; text: string } | { error: 'NO_CONVERSATION' | 'NOT_FOUND' | 'PROVIDER_UNKNOWN' }>
    refresh(): Promise<void> // manual fallback when the watcher fails
    /** Deletes those projects transcripts (to the bin). Never touches the project folders themselves.
     *  skipped carries a reason tag per path — the renderer turns it into a sentence. */
    deleteProjects(projectPaths: string[]): Promise<HistoryDeletionResult>
  }
  projects: {
    getDefaultAccount(projectPath: string): Promise<string | null>
    setDefaultAccount(projectPath: string, accountId: string | null): Promise<void>
    getDefaultAgent(projectPath: string): Promise<DefaultAgent | null>
    setDefaultAgent(projectPath: string, v: DefaultAgent | null): Promise<void>
    /** The model profile an OpenCode start in this folder was last remembered with (its `mp_` id), or null. */
    getDefaultModelProfile(projectPath: string): Promise<string | null>
    setDefaultModelProfile(projectPath: string, id: string | null): Promise<void>
  }
  worktrees: {
    // Splitting a session off into a git worktree.
    list(): Promise<WorktreeListItem[]>
    create(opts: {
      repoPath: string
      name?: string
      baseRef?: string // the branch to fork from, short form. Absent falls back to automatic detection
      /** Set by a caller that shows progress and offers Cancel: progress arrives on
       *  'worktree:createProgress' under this id, and cancelCreate(opId) stops it. */
      opId?: string
    }): Promise<{ info: WorktreeInfo; warnings: Message[] }>
    /** Stops the creation started with this opId (WORKTREE_CANCELLED, after rolling back what it made).
     *  false when nothing by that id is running — it finished, or never started. */
    cancelCreate(opId: string): Promise<boolean>
    /** Base-branch candidates for the picker, newest commit first. `detected` is what the automatic path
     *  would have chosen, so the select can preselect it and leave behaviour unchanged when untouched.
     *  `branches` is null when git could not be asked (error, timeout, output limit) — "could not
     *  check", which the picker must not show as an empty list. */
    listBranches(repoPath: string): Promise<{ branches: BranchRef[] | null; detected: string | null }>
    remove(id: string, opts?: { force?: boolean }): Promise<WorktreeRemoveResult>
    /** The repository check behind the new-session dialog (probeRepoRoot: short deadline, `unknown` on timeout). */
    isGitRepo(dir: string): Promise<RepoProbe>
    getRoot(): Promise<string>
    setRoot(root: string | null): Promise<void>
    /** Branch push state for one repository, one git call per distinct base, keyed base then
     *  branch — a count only means anything paired with the base it was measured against. Empty
     *  when git is older than 2.41 — the count is unknown, which is not a reason to withhold
     *  Create PR. */
    pushState(
      repoPath: string,
      bases: string[]
    ): Promise<Record<string, Record<string, BranchPushState>>>
  }
  pr: {
    /** Everything the create dialog needs to open: the seeded title and body, and whether the
     *  worktree has uncommitted changes (which the dialog states but does not block on). */
    draftFor(opts: { worktreePath: string; branch: string; base: string }): Promise<{
      title: string
      body: string
      commitCount: number
      dirtyCount: number
      /** null is unknown — the base did not resolve — and must not be drawn as 0. */
      behindCount: number | null
    }>
    /** Mirrors PrCreateRequest (src/core/github/prCreate.ts) field-for-field, for the same reason as the
     *  kind union below, and with the same obligation: nothing type-checks the two declarations
     *  against each other, since preload's invoke returns Promise<any>. */
    create(req: {
      worktreePath: string
      repoPath: string
      branch: string
      base: string
      title: string
      body: string
      draft: boolean
      needsPush: boolean
    }): Promise<
      | { ok: true; url: string }
      | {
          ok: false
          stage: 'push' | 'create'
          /** Deliberately mirrors PrCreateFailureKind (src/core/github/prCreate.ts) member-for-member,
           *  rather than importing it. Unlike BranchPushState above, this type's home is not just a
           *  node-touching shape file — prCreate.ts is run logic (push + gh create), so
           *  moving the declaration to core/types.ts the way BranchRef/BranchPushState were moved
           *  would mean relocating logic, not a shape. If prCreate.ts's union ever changes, update
           *  this copy to match. */
          kind:
            | 'rejected'
            | 'exists'
            | 'rate-limit'
            | 'auth'
            | 'network'
            | 'not-found'
            | 'no-remote'
            | 'truncated'
            | 'other'
          detail: string
          pushed: boolean
        }
    >
  }
  higgsfield: {
    list(): Promise<{
      current: string | null
      accounts: {
        id: string; label: string; email?: string; credits: number | null; current: boolean; needsLogin: boolean
        /** Its login is running: left out of the status calls. */
        loggingIn: boolean
        /** Logged in, but no workspace selected; `workspaces` (only then) are the ones to pick from. */
        needsWorkspace: boolean
        workspaces?: { id: string; name: string | null; plan: string | null; credits: number | null }[]
      }[]
      cliFound: boolean
      /** The CLI's own program is gone (antivirus quarantine): no status call was made. */
      cliIssue: null | { kind: 'binaryMissing'; path: string }
    }>
    add(label: string): Promise<{ id: string }>
    /** Copies ~/.config/higgsfield (the login outside Astera); never moves it. */
    importCurrent(label: string): Promise<{ id: string }>
    /** Runs the real CLI's `auth login` under that account; the CLI opens the browser. Resolves when the
     *  login ends (ok, cancelled, failed, or after 3 minutes); the other handlers keep working meanwhile. */
    login(id: string): Promise<{ ok: boolean; message?: string; reason?: 'cancelled' | 'timeout' }>
    /** The login running now and the URL it printed (null until printed). Never runs the CLI. */
    loginState(): Promise<{ id: string; url: string | null } | null>
    /** Kills the running login; resolves after it exited. */
    cancelLogin(): Promise<void>
    remove(id: string): Promise<void>
    setCurrent(id: string): Promise<void>
    /** Runs `workspace set <workspaceId>` under that account. */
    setWorkspace(id: string, workspaceId: string): Promise<void>
  }
  kube: {
    /** Runs `kubectl version --client` with the binary in use; `path` is that binary. */
    recheck(): Promise<{ ok: true; path: string; version: string } | { ok: false; errorCode?: string; stderr: string }>
    /** Kinds of the YAML files among `paths` (other paths are left out of the answer). */
    classify(paths: string[]): Promise<Record<string, KubeFileKind>>
    contexts(): Promise<KubeContexts>
    target(filePath: string, projectRoot: string): Promise<KubeTargetView>
    setTarget(folder: string, value: Remembered | null): Promise<void>
    setOverlay(filePath: string, overlayDir: string): Promise<void>
    useContext(context: string): Promise<{ ok: boolean; stdout: string; stderr: string; errorCode?: string }>
    /** Plan, one-context check, namespace and server-side dry run; never writes. */
    preview(verb: KubeVerb, req: KubeRequest, opts: { keepServerFields: boolean }): Promise<KubePreview>
    /** The only write: re-plans, refuses unless it matches the confirmed preview's `fingerprint`, then runs the
     *  commands in order until one fails. Cancellable by `id`. */
    run(id: string, verb: KubeVerb, req: KubeRequest, fingerprint: string): Promise<KubeRunResult>
    cancel(id: string): Promise<void>
    /** `pill` is the namespace for a resource that names none (else the context's, else default). */
    reload(filePath: string, context: string, pill: string | null): Promise<KubeReloadResult>
    /** `kubectl kustomize <overlayDir>`. */
    render(overlayDir: string): Promise<KubeRenderResult>
    /** `context`: one chosen for the editor without remembering it (R11), which must be listed in kubeconfig. */
    status(filePath: string, projectRoot: string, context?: string): Promise<KubeStatus>
    /** Read-only cluster view. Secret objects arrive masked; only `reveal` returns values. */
    cluster: {
      namespaces(context: string): Promise<Read<{ names: string[] }>>
      /** `crds` carry only names, group, scope and each version's printer columns: no schemas. */
      crds(context: string): Promise<Read<{ kinds: KindDef[]; crds: K8sObject[] }>>
      counts(context: string, namespace: string | null, kinds: KindDef[]): Promise<Record<string, CountInfo>>
      get(ref: ObjectRef): Promise<Read<{ object: K8sObject | null }>>
      describe(ref: ObjectRef): Promise<Read<{ text: string }>>
      events(ref: ObjectRef, uid: string): Promise<Read<{ events: K8sObject[] }>>
      pods(context: string, namespace: string, selector: string): Promise<Read<{ objects: K8sObject[] }>>
      reveal(ref: ObjectRef): Promise<Read<{ values: SecretValue[] }>>
      /** What `watch(spec)` would list first, read once: for a watch refused with `limit`. */
      list(spec: WatchSpec): Promise<Read<{ objects: K8sObject[] }>>
      /** Events arrive on `'kube:watch'`. `limit`: MAX_WATCHES processes already run. */
      watch(watchId: string, spec: WatchSpec): Promise<{ ok: true } | { ok: false; reason: 'limit' }>
      unwatch(watchId: string): Promise<void>
      /** The object's text for editing (Secrets unmasked) and what it was read at, for `write.preview` of a replace. */
      editBase(ref: ObjectRef): Promise<Read<{ text: string; base: EditBase }>>
      /** What deleting the object would take with it. */
      dependents(ref: ObjectRef): Promise<Read<{ dependents: Dependents }>>
      /** The one plain manifest of the project that declares the object, and whether it targets the object's cluster. */
      manifestFor(projectRoot: string, ref: ObjectRef): Promise<ManifestMatch>
    }
    /** Writes to objects already in the cluster. */
    write: {
      /** A server dry run; never writes. */
      preview(op: LiveOp, opts: { keepServerFields: boolean; showValues: boolean }): Promise<LivePreview>
      /** The second write channel: refuses unless the op still matches the confirmed preview's `fingerprint`. Cancellable by `id`. */
      run(id: string, op: LiveOp, fingerprint: string): Promise<KubeRunResult>
      cancel(id: string): Promise<void>
    }
    /** Pod logs: lines arrive on `'kube:log'`, tagged with the logId. */
    logs: {
      start(logId: string, spec: LogSpec): Promise<void>
      stop(logId: string): Promise<void>
      /** `defaultName` is a bare file name; a cancelled dialog is `{ saved: false }`. */
      save(defaultName: string, text: string): Promise<{ saved: boolean; path?: string; error?: string }>
    }
    /** A shell in one container of a Pod: output arrives on `'kube:shell'`, tagged with the shellId. */
    shell: {
      start(shellId: string, spec: ShellSpec, cols: number, rows: number): Promise<void>
      write(shellId: string, data: string): void
      resize(shellId: string, cols: number, rows: number): void
      stop(shellId: string): Promise<void>
    }
    /** A kubectl port-forward: `'kube:forward'` carries the listening port or the exit, tagged with the forwardId. */
    forward: {
      start(forwardId: string, spec: ForwardSpec): Promise<void>
      stop(forwardId: string): Promise<void>
      /** The local port a forward would listen on for `port`: itself when free, else a free one. */
      localPort(port: number): Promise<number>
    }
  }
  github: {
    /** The cached probe from app start or the last re-check — never runs gh itself. */
    status(): Promise<GhProbe>
    /** Re-runs `gh auth status` and returns (and broadcasts) the fresh result. */
    recheck(): Promise<GhProbe>
    /** The current per-repository snapshot cache. */
    prs(): Promise<Record<string, RepoPrSnapshot>>
    /** Nudges the refresh loop; force queues every repository past its interval. */
    refresh(opts?: { force?: boolean }): Promise<void>
    subscribe(): void
    unsubscribe(): void
  }
  usage: {
    session(sessionId: string): Promise<SessionUsage | null> // context, 5-hour, and weekly % for an active session (claude: statusLine capture, codex: rollout tail)
    accounts(): Promise<Record<string, AccountUsage>> // last-known usage per account, for the account rows (design doc §4)
    subscribe(): void
    unsubscribe(): void
  }
  notify: {
    // The session on screen, pushed on every change so main can suppress a notification for it
    // (design doc §7). null covers a file tab being focused, no pane having a session, and the panes
    // being empty — main cannot work any of that out on its own.
    activeSession(req: { sessionId: string | null }): void
    /** A remote session tab began waiting (Phase 9b): `key` is `<runtimeId>:<sessionId>`, `title` the tab's. */
    remoteWaiting(req: { key: string; title: string | null }): void
  }
  localHistory: {
    // Browsing and restoring the snapshot taken just before a deletion. projectPath uses the same
    // allowed roots as files.*.
    list(projectPath: string): Promise<LocalHistoryEntry[]>
    restore(projectPath: string, id: string): Promise<string> // returns the path actually restored to (uniqueName avoids a name collision)
  }
  scheduler: {
    // An Antigravity or OpenCode session's schedule under its own id (`agt_` terminal, `acp_` chat). False for an invalid config or an id of the other kind.
    registerAgent(id: string, schedule: ScheduleConfig, kind: 'terminal' | 'chat'): Promise<boolean>
    disable(sessionId: string): Promise<void> // turn off the schedule of a running session — the banner button
    // What the banner would say for this session right now, or null when it has no live schedule. The
    // 'session:schedState' event is pushed on changes only, so a renderer that mounted after the
    // schedule was registered (a reload) reads this once as it adopts the session.
    state(sessionId: string): Promise<SchedStateEvent | null>
  }
  slack: {
    // Webhook, plus bot token and channel, plus app token, plus the allowed Member ID.
    // setConfig takes a partial update — fields that are not sent are merged with the stored values by
    // main and preserved (see slack.setConfig in ipc.ts). The settings modal sends all five, but the
    // partial-update contract is kept so that another caller touching one field leaves the rest alive.
    // appToken is for Socket Mode receiving only, so for now it is stored but unused.
    // memberId is the one Slack Member ID whose thread replies are injected into sessions. It is a
    // receiving-side permission, so it plays no part in choosing the transport — and a missing value
    // blocks every reply rather than allowing everyone (core/slack/inbound.ts).
    getConfig(): Promise<{
      webhookUrl: string | null
      botToken: string | null
      channelId: string | null
      appToken: string | null
      memberId: string | null
      runReports: boolean
    }>
    setConfig(cfg: {
      webhookUrl?: string | null
      botToken?: string | null
      channelId?: string | null
      appToken?: string | null
      memberId?: string | null
      runReports?: boolean
    }): Promise<void>
  }
  /** `astera` 명령을 사람의 PATH 에서 닿는 자리에 깔아 둔다(공개 CLI 설계 §10). */
  cli: {
    status(): Promise<CliInstallStatus>
    /** 셔틀 파일을 그 자리에 쓰고 바뀜 상태를 돌려준다. `addToPath` (win32): 그 폴더를 사용자 PATH 에도
     *  넣는다 — 사람이 체크박스로 동의했을 때만 (main/userPath.ts). */
    install(opts?: { addToPath?: boolean }): Promise<CliInstallStatus>
    /** 그 자리에서 앱이 쓴 셔틀 파일만 지우고 바뀐 상태를 돌려준다. 폴더와 이웃 파일은 남긴다. */
    uninstall(): Promise<CliInstallStatus>
    /** win32, installed app: whether this start took the folder off the user Path because it was what
     *  made that Path too long for new shells (main/userPath.ts takeOffUserPathIfItBreaks). Waits for
     *  that check, so the answer holds however early it is asked. */
    pathRepairedAtStart(): Promise<boolean>
  }
  /** Whether `astera mcp serve` is registered with Claude Code and Codex, and registering it through
   *  their CLIs (main/mcpClients.ts). `status` runs on opening the CLI tab in Settings and only reads
   *  (it finds the CLIs and asks `codex mcp get --json`); `register` runs only when the person presses
   *  Register. */
  mcpClients: {
    status(): Promise<Record<McpClient, McpClientStatus>>
    register(client: McpClient): Promise<McpRegisterResult>
  }
  /** The MCP HTTP entrance (MCP HTTP design §4): its state (with the URLs other devices use) and the token
   *  file. `token` only reads it (null while the Host has not made it yet), for a Show or a Copy; `tokenHint`
   *  is its last four characters for the masked display; `newToken` replaces it and answers the new one's hint. */
  mcpHttp: {
    status(): Promise<McpHttpView>
    token(): Promise<string | null>
    tokenHint(): Promise<string | null>
    newToken(): Promise<string>
  }
  settings: {
    /** The kubectl binary to use instead of the one on PATH; null = use PATH. Setting it re-reads the contexts. */
    getKubectlPath(): Promise<string | null>
    setKubectlPath(path: string | null): Promise<void>
    /** Extra kubeconfig files merged into the kube context list. Setting them re-reads the contexts. */
    getKubeconfigFiles(): Promise<string[]>
    setKubeconfigFiles(files: string[]): Promise<void>
    // App language. `stored: null` is System — the OS locale decides, and `resolved` is what it decided.
    getLang(): Promise<LangPreference>
    setLang(lang: Lang | null): Promise<void>
    // Work unit tracking: groups a session's activity into goal-sized units. Off by default, and reads
    // nothing from before the moment it is turned on.
    getWorkUnitTrackingEnabled(): Promise<boolean>
    setWorkUnitTrackingEnabled(enabled: boolean): Promise<void>
    // The agent browser (spec: docs/superpowers/specs/2026-09-06-agent-browser-design.md). Off by
    // default; on, the astera-browser skill is installed for every account and new sessions may run
    // `astera browser js`. Sessions already open do not see it until restarted.
    getAgentBrowserEnabled(): Promise<boolean>
    setAgentBrowserEnabled(enabled: boolean): Promise<void>
    // The agent app workspace (docs/superpowers/specs/2026-09-27-agent-workspace-isolation-design.md).
    // Off by default; on, the astera-app skill is installed for every account and sessions may run
    // `astera app js`, which the Host answers whether or not this app is open.
    getAgentAppEnabled(): Promise<boolean>
    setAgentAppEnabled(enabled: boolean): Promise<void>
    // Whether the worktree PR badges poll GitHub in the background. Off leaves the cache as-is —
    // refresh only happens on an explicit github.refresh call.
    getGithubPolling(): Promise<boolean>
    setGithubPolling(enabled: boolean): Promise<void>
    // The four desktop-notification switches (design doc §6/§8). Read by the settings screen and by
    // DesktopNotifier itself (main), which is why the type lives in core/notify/settings rather than here.
    getDesktopNotify(): Promise<DesktopNotifySettings>
    setDesktopNotify(next: DesktopNotifySettings): Promise<void>
    /** Which Phase 1 workspace features are on (core/settings/workspaceFeatures.ts). */
    getWorkspaceFeatures(): Promise<WorkspaceFeatures>
    setWorkspaceFeatures(next: WorkspaceFeatures): Promise<void>
    /** How the person arranged the left rail's plugin views, by key: their order and those left to its More menu
     *  (core/settings/pluginRail.ts). */
    getPluginRail(): Promise<PluginRail>
    setPluginRail(rail: PluginRail): Promise<void>
    /** Settings > language servers (Phase 3 Part 3): each language on or off, path overrides, pyright's interpreter, the
     *  projects whose venv the person allowed. A path that cannot replace the install is refused. */
    getLanguageServers(): Promise<LanguageServerSettings>
    setLanguageServers(next: LanguageServerSettings): Promise<void>
    // Which account (and model) writes the How It Works explanations. Empty means no account has been
    // chosen, and nothing is generated — the screen says so rather than staying silently blank.
    getGenerator(): Promise<GeneratorSettings>
    setGenerator(g: GeneratorSettings): Promise<void>
    // The models that account can use, asked of the CLI itself. Never rejects: a failure comes back as
    // { models: [], error } so the settings screen can fall back to a free-text field and say why.
    // Cached for the life of the app; pass refresh to ask again.
    listModels(accountId: string, refresh?: boolean): Promise<ModelListResult>
    // How a session that hits its limit gets continued. See ResumeStrategy.
    getResumeStrategy(): Promise<ResumeStrategy>
    setResumeStrategy(strategy: ResumeStrategy): Promise<void>
    // Job Continuity (docs/ASTERA_JOB_CONTINUITY_DURABLE_RECOVERY_SPEC.md §3). Off by default. Turning
    // it on while Smart Resume is off turns Smart Resume on as well — the result says so and the
    // settings screen shows the notice. Turning it off leaves Smart Resume alone.
    // 에이전트를 권한 확인 없이 띄우는가. See AgentPermissionMode — 기본은 'yolo' 다.
    getAgentPermissionMode(): Promise<AgentPermissionMode>
    setAgentPermissionMode(mode: AgentPermissionMode): Promise<void>
    // External reviewers registered and the one chosen (spec 3.1). The set returns the narrowed value it stored.
    getReviewerSettings(): Promise<ReviewerSettings>
    setReviewerSettings(next: ReviewerSettings): Promise<ReviewerSettings>
    // Initialize and session/new against the saved registration `id` names, in a temporary folder (spec section 4, Test):
    // first the launch gate (refused, nothing runs, when a person has not confirmed it or a secret is missing), then the
    // version gate of the preset it was added from.
    testExternalReviewer(reviewer: { id: string }): Promise<ReviewerProbe>
    // Registered agents (custom agents design): which are confirmed and which secret names are held (never a value); saving
    // the settings with secret values and the confirms the person gave (secret values never come back); confirming one
    // saved registration with what the confirm showed (`shown`, its canonicalOf): main signs it only when the saved one is
    // that content, and answers `changed` otherwise (ruling R11).
    agentStates(): Promise<AgentStates>
    saveAgentRegistrations(next: ReviewerSettings, o: { confirm: string[]; secrets: AgentSecretWrite[] }): Promise<{ settings: ReviewerSettings; states: AgentStates }>
    confirmAgent(id: string, shown: string): Promise<AgentConfirmAnswer>
    // Settings › Agents' Register of an agent a plugin declares, by its key (provider plugin SDK design §6): saved confirmed,
    // or refused in Settings' words when main's list has it asleep or not at all.
    registerDeclaredAgent(key: string): Promise<{ ok: true; id: string } | { ok: false; message: Message }>
    // What an MCP client may do through `astera mcp serve`. See McpAccess.
    getMcpAccess(): Promise<McpAccess>
    setMcpAccess(v: McpAccess): Promise<void>
    // Whether an MCP client may see and use sessions at all (off by default).
    getMcpSessions(): Promise<boolean>
    setMcpSessions(v: boolean): Promise<void>
    // Whether an MCP client may act on GitHub (off by default; needs access Read and control).
    getMcpGithubWrite(): Promise<boolean>
    setMcpGithubWrite(v: boolean): Promise<void>
    // The GitHub lifecycle's policy defaults a new lifecycle Job takes (G7a); a value out of bounds is refused.
    getGithubLifecycle(): Promise<GitHubLifecycleDefaults>
    setGithubLifecycle(v: GitHubLifecycleDefaults): Promise<void>
    // MCP over HTTP (off by default). Saving also asks the Host to apply it (mcp-http-reload).
    getMcpHttp(): Promise<McpHttpSettings>
    setMcpHttp(v: McpHttpSettings): Promise<void>
    getJobContinuityEnabled(): Promise<boolean>
    setJobContinuityEnabled(enabled: boolean): Promise<{ smartResumeTurnedOn: boolean }>
    // The terminal font pair. Either side may be null, meaning "not chosen" — the renderer then uses
    // the app's default chain for that half.
    getTerminalFont(): Promise<TerminalFont>
    setTerminalFont(font: TerminalFont): Promise<void>
    // The chosen theme id. isThemeId is the trust boundary on the main-process side, so whatever comes
    // back here is always one of the six known ids.
    /** A built-in theme id, or a plugin theme's `plugin:<id>:<theme>` (Phase 2 remaining). */
    getTheme(): Promise<string>
    setTheme(id: string): Promise<void>
    /** Whether the one first-run question has already been put to this person. False only on a
     *  machine with no settings file at all — an installation that predates the question has a file
     *  without the key, and reading that as "already asked" is what keeps a long-standing user from
     *  being interrupted by it (main/appSettingsStore.ts's own field says the rest). */
    getFirstRunAsked(): Promise<boolean>
    /** It has been put to them. Answering and dismissing are the same thing here: it asks once. */
    markFirstRunAsked(): Promise<void>
    /** Whether a session has ever been made here. False only on a new install (no settings file); the empty screen's
     *  first-session guide shows while it is false. */
    getFirstSessionMade(): Promise<boolean>
    /** The first session tab appeared. */
    markFirstSessionMade(): Promise<void>
    /** True once after main's load recovered app-settings.json from a damaged file (settings reset,
     *  permission prompts on); asking clears it. */
    takeRecoveryNotice(): Promise<boolean>
    /** Which kind the new-session and resume dialogs open on. Seeds the dialog's selection only —
     *  changing the kind inside the dialog is that session's business and is not written back. */
    getDefaultSessionKind(): Promise<SessionKind>
    setDefaultSessionKind(kind: SessionKind): Promise<void>
  }
  /** The project's problems (spec W5): what its Jobs' completion found, each file found where the work was done and
   *  marked stale when it changed since or is gone (main/problems.ts). `projectPath` must pass the files path guard. */
  problems: {
    list(projectPath: string): Promise<Diagnostic[]>
  }
  /** The last test result of each configuration of a project (Phase 3 Part 2, core/tests/results.ts) */
  /** Language servers (Phase 3 Part 3): the editor's open files and saves, and Settings > language servers */
  lsp: {
    setOpen(files: LspOpenFile[]): Promise<void>
    /** Saved or changed on disk, and deleted on disk */
    saved(paths: string[], deleted?: string[]): Promise<void>
    status(): Promise<{ servers: LspServerStatus[]; installed: LspInstalled[] }>
    install(server: string): Promise<unknown>
    remove(server: string): Promise<unknown>
    /** Starts a server for a root again: a failed one, or one stopped to make room */
    restart(server: string, root: string): Promise<unknown>
    log(server: string, root: string): Promise<{ lines: string[] }>
    venvFor(project: string): Promise<string | null>
  }
  tests: {
    list(projectPath: string): Promise<TestRunResult[]>
    /** Runs the configuration again, whole or only what failed; says how far it narrowed (core/tests/rerun.ts) */
    rerun(projectPath: string, configId: string, failuresOnly: boolean): Promise<{ runId: string; scope: RerunScope; why?: RerunWhy }>
  }
  files: {
    // The file explorer. Every files.* IPC call goes through assertAllowedPath, which permits only
    // paths under a session cwd, a history project or a folder opened in the explorer (explorer.openFolder).
    list(dirPath: string): Promise<{ name: string; path: string; isDir: boolean }[]>
    read(path: string): Promise<{ content: string; truncated: boolean; binary: boolean }>
    /** 마크다운 프리뷰의 이미지. 바이트를 data URL 로 돌려준다 — read 는 바이너리에 빈 문자열을
     *  주므로 이미지에 쓸 수 없다.
     *  read 와 상한이 다르다(1MB vs 5MB): 저 값은 편집기가 열 텍스트의 상한이고 이 값은 이미지의
     *  상한이라 같은 숫자를 쓸 이유가 없다. 확장자가 허용 목록에 없으면 거부한다 — 확장자에서
     *  MIME 을 만들어 내지 않는다. */
    readDataUrl(path: string): Promise<{ dataUrl: string }>
    write(path: string, content: string): Promise<void> // save a file
    watch(root: string): Promise<void> // start or replace the live-update watcher
    unwatch(): Promise<void>
    /** The current project, watched beside the explorer's root while that root does not hold it (a pinned folder
     *  elsewhere): its changes arrive on the same 'files:changedBatch'. Start or replace, as watch. */
    watchProject(root: string): Promise<void>
    unwatchProject(): Promise<void>
    create(parentDir: string, name: string, isDir: boolean): Promise<string> // returns the created path
    rename(from: string, newName: string): Promise<string> // returns the new path
    // opId (optional, here and on remove/copy/importExternal): the running entry count arrives on
    // 'files:opProgress' under this id while the call works — see FileOpEvent.
    move(from: string, destDir: string, opId?: string): Promise<string>
    // Delete. projectRoot is the project root the explorer is showing (useFileOps' root) — it is
    // required so the snapshot's key lines up with that root exactly. Using the matching root that
    // assertAllowedPath finds internally instead would, with nested cwds, differ from the explorer
    // root and the snapshot could then be missing from the restore list. A Local History snapshot is
    // attempted just before deleting — the deletion always completes even when that attempt is
    // skipped or fails. null means the snapshot was taken normally. snapshotId is that snapshot's id —
    // the journal points at it so Ctrl+Z can restore. With no snapshot (too-large or failed) it is
    // null, and since such a deletion cannot be undone it is not journalled
    // (see useFileOps.removeSelection).
    remove(
      path: string,
      projectRoot: string,
      opId?: string
    ): Promise<{ snapshotSkipped: 'too-large' | 'failed' | null; snapshotId: string | null }>
    copy(from: string, destDir: string, opId?: string): Promise<string> // duplicate — suffixes ' copy' on a collision
    /** Copy in something that was copied outside the app (the OS clipboard, via a paste event).
     *  Identical to copy but for the source check: these paths are outside every allowed root by
     *  definition, so requiring one would reject the whole feature. The destination is checked as
     *  always, so nothing lands outside a project. */
    importExternal(from: string, destDir: string, opId?: string): Promise<string>
    /** Where a File handed over by a paste lives on disk. Empty for a File that is not a file on disk
     *  (an image copied from a web page). Synchronous — Electron's webUtils, not an IPC call. */
    pathForFile(file: File): string
    reveal(path: string): Promise<void> // show in the OS file manager
    countEntries(path: string): Promise<number> // child count for the delete confirmation (stops at 9999)
    /** Quick Open: files under `root` matching `query`, best first, as absolute paths named the way `list` names them.
     *  `root` must pass the files path guard. `indexing` while the first walk of `root` runs (ask again to see more);
     *  `unavailable` when it could not be read (main/quickOpen.ts). `refresh` walks `root` again first: the box's
     *  first ask as it opens. */
    quickOpen(
      root: string,
      query: string,
      refresh?: boolean
    ): Promise<{ paths: string[]; indexing: boolean; unavailable?: true; refreshing?: true; truncated?: true }>
    /** Text search: the lines of the files under `root` that hold `query` (any case, taken literally), as rows streaming
     *  in: ask again while `searching`. One search per window; a different query stops the one under way, and an empty
     *  one stops it and answers nothing (the box closing). `root` must pass the files path guard. `refresh` walks `root`
     *  again first: the box's first ask (main/textSearch.ts). */
    searchText(root: string, query: string, refresh?: boolean): Promise<TextSearchAnswer>
    /** A session terminal's path link (or a SendUserFile row's path): `target` as it is when absolute,
     *  against `cwd` when relative; the absolute path only when a regular file is there. The one call
     *  here without the path guard — it reads nothing (main/run/resolveLink.ts resolveExistingFile).
     *  A media file it answers becomes loadable by the media viewer (media.* below).
     *  `sessionId`, when the link is in a session, makes a relative target try the agent's current
     *  directory (from that session's statusLine payload) before `cwd`. `opts.dirs` (a terminal that opens folders)
     *  answers a folder too, as `{ path, dir: true }`; never a root or a path of dots and separators alone. */
    resolveLink(cwd: string, target: string, sessionId?: string, opts?: { dirs?: boolean }): Promise<{ path: string; dir?: true } | null>
    /** A folder a terminal link named, opened in the system file manager: only a path that is a folder now. */
    openFolder(path: string): Promise<void>
    /** An image or a video in a project, admitted for the media viewer (main/media/admit.ts); null for anything else. */
    admitMedia(path: string): Promise<{ path: string } | null>
    /** Whether a file or a folder is there inside an opened project (main/projectFileExists.ts), for the layout restore. */
    exists(path: string, kind: 'file' | 'dir'): Promise<boolean>
  }
  /** The media viewer tab (components/MediaViewer.tsx). Every call accepts only a media file that
   *  files.resolveLink answered in this run of the app (main/media/allowlist.ts). */
  media: {
    /** null when the file is gone or was never resolved. mtimeMs busts the viewer's cache. */
    stat(path: string): Promise<{ mtimeMs: number; size: number } | null>
    /** `tasks-media-chunk` for a Task's file on another computer (mobile outputs design §6), asked of its Run's Runtime or,
     *  for `local`, through this computer's Host. */
    task(runtimeId: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }>
    /** Opens the file in the OS's default app. */
    openExternal(path: string): Promise<void>
    /** Shows the file in the OS file manager. */
    reveal(path: string): Promise<void>
  }
  git: {
    // Inline status in the tree. root is the root the explorer is showing (same casing as files.list) —
    // the keys of the returned map are absolute paths relative to that root, so they compare directly
    // against a file node's path. An empty map means either not a git repo, or a repo with no changes.
    // null means the lookup itself failed or timed out — the renderer then keeps the previous map
    // rather than overwriting it with an empty one.
    status(root: string): Promise<Record<string, GitState> | null>
    watch(root: string): Promise<void> // start or replace watching the git dir's index and HEAD — emits 'git:changed'
    unwatch(): Promise<void>
  }
  /** The folders the person opened in the explorer without a session. Only main's folder dialog adds one; the
   *  path guard allows the paths under a listed folder. */
  explorer: {
    /** The opened folders, most recently used first. */
    folders(): Promise<ExplorerFolder[]>
    /** main's folder dialog; the chosen folder, or null when cancelled. The only way to add an opened folder. */
    openFolder(): Promise<string | null>
    /** Refuses a path not on the list. */
    forgetFolder(path: string): Promise<void>
    useFolder(path: string): Promise<void>
  }
  /** The Git panel (git panel design §2). A root is a work tree top main answered (repoOf, workTrees, opened, openRepo);
   *  any other root is refused unless the path guard allows it. Reads answer null when git cannot. */
  gitPanel: {
    probe(): Promise<{ installed: boolean }>
    /** The repository holding a project folder the path guard allows. */
    repoOf(projectPath: string): Promise<{ root: string } | { notRepo: true }>
    workTrees(root: string): Promise<GitWorkTree[] | null>
    /** The opened repositories, most recently used first. */
    opened(): Promise<OpenedRepo[]>
    /** main's folder dialog; null when cancelled. The only way to add an opened repository. */
    openRepo(): Promise<{ root: string } | { notRepo: true } | null>
    forget(root: string): Promise<void>
    use(root: string): Promise<void>
    status(root: string): Promise<GitStatusSummary | null>
    /** `count`: rows wanted, a page at least and GIT_LOG_MAX_COUNT at most (a refresh reads back what was shown). */
    log(root: string, page: { skip: number; scope: 'all' | 'current'; count?: number }): Promise<GitLogPage | null>
    refs(root: string): Promise<GitSidebarRefs | null>
    detail(root: string, hash: string): Promise<GitCommitDetail | null>
    /** A stash by its commit hash (any commit with two or three parents reads as one); null for any other commit. */
    stashDetail(root: string, hash: string): Promise<GitStashDetail | null>
    diff(target: GitDiffTarget): Promise<GitDiffReply | null>
    /** Start or replace watching a work tree: emits 'gitPanel:changed'. */
    watch(root: string): Promise<void>
    unwatch(): Promise<void>
    // Writes (design §7): one at a time per repository; each emits 'gitPanel:write' as it starts and when the queue ends.
    stage(root: string, paths: string[] | 'all'): Promise<GitWriteReply>
    unstage(root: string, paths: string[] | 'all'): Promise<GitWriteReply>
    /** Tracked files restored, untracked ones to the system trash. Ask the person first. */
    discard(root: string, paths: string[]): Promise<GitWriteReply>
    /** Picked rows of the diff the person saw; `stale` when it changed since. */
    applyLines(root: string, req: GitLinesRequest): Promise<GitWriteReply>
    commit(root: string, req: { message: string; amend: boolean }): Promise<GitWriteReply>
    /** null before the first commit. */
    amendInfo(root: string): Promise<GitAmendInfo | null>
    // Remotes, branches and tags (design §8). A remote is one `git remote` lists; names are ones git takes.
    /** Every remote, or the one named; the only write that can be cancelled. */
    fetch(root: string, o: { prune: boolean; remote?: string }): Promise<GitWriteReply>
    /** Stops the root's running and waiting fetches; each answers `cancelled`. */
    cancelFetch(root: string): Promise<void>
    /** Whether Pull rebases by default (`pull.rebase`). */
    pullRebase(root: string): Promise<boolean>
    pull(root: string, req: GitPullRequest): Promise<GitWriteReply>
    /** `rejected` when the remote has commits this push lacks, or a lease went stale. */
    push(root: string, req: GitPushRequest): Promise<GitWriteReply>
    /** Ask the person first. */
    deleteRemoteRef(root: string, ref: GitRemoteRef): Promise<GitWriteReply>
    /** Adds a remote without fetching it (design §10). */
    addRemote(root: string, req: GitRemoteAdd): Promise<GitWriteReply>
    renameRemote(root: string, req: { from: string; to: string }): Promise<GitWriteReply>
    /** Ask the person first: its remote-tracking branches go with it. */
    removeRemote(root: string, name: string): Promise<GitWriteReply>
    /** `exists` when a local branch of that name tracks something else. */
    checkout(root: string, req: GitCheckoutRequest): Promise<GitWriteReply>
    /** start: HEAD or a commit hash. */
    createBranch(root: string, req: GitBranchCreate): Promise<GitWriteReply>
    renameBranch(root: string, req: { from: string; to: string }): Promise<GitWriteReply>
    /** force for a branch git calls not merged. Ask the person first. */
    deleteBranch(root: string, req: { name: string; force: boolean }): Promise<GitWriteReply>
    /** message '' makes a lightweight tag. */
    createTag(root: string, req: GitTagCreate): Promise<GitWriteReply>
    /** The local tag only. Ask the person first. */
    deleteTag(root: string, name: string): Promise<GitWriteReply>
    // Merge, rebase, cherry-pick, revert, reset and conflicts (design §9).
    /** The merge, rebase, cherry-pick or revert stopped part way; null when none is. */
    operation(root: string): Promise<GitOperation | null>
    /** What a hard reset to `hash` loses besides uncommitted changes: the commits it takes off the current branch, and
     *  the untracked files it writes over. */
    leaving(root: string, hash: string): Promise<GitResetLoss | null>
    /** The target into the current branch; `conflicts` when it stops on them. noFf: a merge commit even when it could fast-forward. */
    merge(root: string, req: { target: GitRefTarget; noFf: boolean }): Promise<GitWriteReply>
    /** The current branch replayed onto the target; `conflicts` when it stops on them. */
    rebase(root: string, target: GitRefTarget): Promise<GitWriteReply>
    cherryPick(root: string, hash: string): Promise<GitWriteReply>
    revert(root: string, hash: string): Promise<GitWriteReply>
    /** Hard throws away uncommitted changes: ask the person first. */
    reset(root: string, req: { hash: string; mode: GitResetMode }): Promise<GitWriteReply>
    /** `moved` when `kind` is not what is in progress. A merge commits with git's message. */
    continueOperation(root: string, kind: GitOperationKind): Promise<GitWriteReply>
    /** Ask the person first. */
    abortOperation(root: string, kind: GitOperationKind): Promise<GitWriteReply>
    /** Not for a merge. Ask the person first. `moved` when the repository stands elsewhere than `shown` (stopOf). */
    skipOperation(root: string, shown: GitOperationStop): Promise<GitWriteReply>
    /** The person's pick for what the panel shows in progress (`kind`, null for none; main maps it to git's side);
     *  `moved` when that changed or the file is no longer conflicted; `edited` when the file was changed by hand,
     *  unless force. */
    resolveSide(root: string, req: { path: string; pick: 'mine' | 'other'; kind: GitOperationKind | null; force: boolean }): Promise<GitWriteReply>
    /** `markers` when the file still holds conflict markers, unless force. */
    markResolved(root: string, req: { path: string; force: boolean }): Promise<GitWriteReply>
    /** `nothing` when git saved no stash (only untracked files changed and they were left out); `moved` when a merge,
     *  cherry-pick, revert or rebase is in progress. */
    stashSave(root: string, req: GitStashSave): Promise<GitWriteReply>
    /** Apply, or pop when `drop`, by the stash's hash. `moved` when the ref now names another stash; `stashConflicts`
     *  when it stopped on conflicts (the stash is kept then, even for a pop). */
    applyStash(root: string, req: GitStashTarget & { drop: boolean }): Promise<GitWriteReply>
    /** Ask the person first. `moved` when the ref now names another stash. */
    dropStash(root: string, req: GitStashTarget): Promise<GitWriteReply>
    /** Stash every change, untracked files too, then the checkout; a checkout that still fails puts everything back, or
     *  answers `stashKept` when it could not. `moved` when a merge, cherry-pick, revert or rebase is in progress. */
    stashSwitch(root: string, req: { checkout: GitCheckoutRequest; message: string }): Promise<GitWriteReply>
    /** Commits whose message or author holds the text or whose hash starts with it, and with content those that added
     *  or removed it (design §10); null when git gave no answer. */
    search(root: string, req: GitSearchRequest): Promise<GitSearchReply | null>
    /** One file's commits across renames, with the path it had in each. */
    fileHistory(root: string, req: { path: string; scope: 'all' | 'current' }): Promise<GitFileHistory | null>
    /** What changed from one commit (the older) to another. */
    compare(root: string, req: { from: string; to: string }): Promise<GitCompare | null>
    /** A file's blame at a commit or in the work tree (design §10); null when the revision has no such file. */
    blame(root: string, req: { rev: string | 'working'; path: string }): Promise<GitBlame | null>
    /** The commits above a base on the current branch, oldest first, or why none can be rebased (design §10). */
    rebasePlan(root: string, req: { base: string }): Promise<GitRebasePlan | null>
    /** The interactive rebase the dialog made; `moved` when HEAD, the branch or the commits changed since. */
    interactiveRebase(root: string, req: GitRebaseRequest): Promise<GitWriteReply>
    /** The submodules the index records, with each one's state (design §10); null when git gave no answer. */
    submodules(root: string): Promise<GitSubmodule[] | null>
    /** 초기화와 업데이트 of one submodule the list holds. */
    updateSubmodule(root: string, path: string): Promise<GitWriteReply>
    /** Adds a checked out submodule to the opened repositories; null when it has none. */
    openSubmodule(root: string, path: string): Promise<{ root: string } | null>
    /** The git-flow settings and a finish that stopped part way (design §10); null when git gave no answer. */
    flow(root: string): Promise<GitFlowState | null>
    setupFlow(root: string, cfg: GitFlowConfig): Promise<GitWriteReply>
    startFlow(root: string, req: GitFlowStart): Promise<GitWriteReply>
    /** Merges, tags and deletes; `moved` unless HEAD is on the branch or a stopped finish is the same one. */
    finishFlow(root: string, req: GitFlowFinish): Promise<GitWriteReply>
    /** Forgets a stopped finish. */
    forgetFlow(root: string): Promise<GitWriteReply>
  }
  run: {
    // Running a project's configurations and stopping its runs. start and list go through assertAllowedPath, which permits only
    // registered project paths.
    // isSpringBoot tells the configuration form whether to offer the Spring profile field
    // (optionalFieldsFor in core/run/types.ts, reached through RunConfigManager's isSpringBoot prop).
    // context is the assembly context (wrapper choice, package manager, platform) — the form's preview
    // calls buildCommand(config, context) so it shows exactly what run.start will actually run.
    list(projectPath: string): Promise<{
      configs: RunConfig[]
      // Every run of the project, finished ones included, in seat order (RunManager.listByProject).
      // Output is fetched per run with run.output — not shipped here.
      runs: RunStatus[]
      isSpringBoot: boolean
      // Whether RunTypePicker should show 'python'/'pytest' as detected (pyproject.toml, requirements.txt,
      // or a *.py file at the project root) — there is no seed config for either kind to key that off of.
      isPythonProject: boolean
      // Whether RunTypePicker should show 'dockerfile' as detected (a Dockerfile at the project root) —
      // same "no seed to key off of" situation as isPythonProject. Not part of RunContext like
      // composeFile is, because nothing in buildCommand's 'dockerfile' case reads context.
      hasDockerfile: boolean
      context: RunContext
    }>
    listActive(): Promise<RunStatus[]> // all active runs — for the count badge and the dropdown
    start(projectPath: string, configId: string): Promise<RunStatus>
    /** Runs a file from the explorer's context menu. Creates a temporary configuration for it, reusing
     *  an existing configuration of the same identity rather than making a second one.
     *
     *  Returns **both** facts, unlike start, which needs only one: `run` is what the panel opens on —
     *  the chain's first step — while `configId` is the configuration that was chosen. They differ
     *  whenever the chosen configuration has a before-launch task, and the caller needs the second to
     *  put the toolbar's pill on what the user actually asked to run. Only this side knows it: the
     *  renderer cannot tell whether a file's run reused something or created it.
     *
     *  Rejects when the file implies no runnable kind, when it is outside the project, or when the
     *  configuration cannot be stored. */
    runFile(projectPath: string, filePath: string): Promise<{ run: RunStatus; configId: string }>
    // Everything below addresses a run by its id (RunStatus.runId), never by project — a project holds
    // any number of runs.
    stop(runId: string): Promise<void>
    // Drops a finished run — the run list's ✕. Its exitCode and output go with it, so a re-read of
    // run.list does not bring the row back. Does nothing to a live run (RunManager.dismiss).
    dismiss(runId: string): Promise<void>
    // The run's buffered output (last 200 KB) — what RunPanel replays when it mounts after the start
    output(runId: string): Promise<string>
    // The same output with the run's whole output length at its end, which RunPanel joins with the live chunks' `end`
    // so nothing that raced the replay is written twice (second pass R2-7)
    replay(runId: string): Promise<{ text: string; end: number }>
    // Whether `target`, as printed in this run's output, names a file this app may open — resolved
    // against the run's working directory, guarded, stat-ed (main/run/resolveLink.ts). null is the
    // ordinary answer; the console's link provider underlines only what comes back non-null.
    resolveLink(runId: string, target: string): Promise<{ path: string } | null>
    write(runId: string, data: string): void
    resize(runId: string, cols: number, rows: number): void
    /** The manager's Apply: the stored list becomes `configs` wholesale, or nothing changes and every
     *  refused item is named (core/run/types.ts SaveConfigsResult). */
    saveConfigs(projectPath: string, configs: RunConfig[]): Promise<SaveConfigsResult>
    listJdks(): Promise<Jdk[]> // the detected JDKs — no path argument, so not subject to assertAllowedPath
    // The detected Python interpreters for this project (its venv plus whatever is on PATH). Takes a
    // path — unlike listJdks — because venv candidates live inside the project, so it is subject to
    // assertAllowedPath.
    listPythonInterpreters(projectPath: string): Promise<PythonInterpreter[]>
    // The service names found in this project's compose file (empty if none, or if it could not be
    // parsed) — feeds the compose form's services field hint. Subject to assertAllowedPath, same
    // reasoning as listPythonInterpreters: the compose file lives inside the project.
    listComposeServices(projectPath: string): Promise<string[]>
    // The .csproj/.fsproj/.sln files found in this project (empty if none, or if the scan failed),
    // project-relative — feeds the dotnet form's project Select, and a non-empty list is also what
    // RunTypePicker treats as "dotnet detected here". Subject to assertAllowedPath, same reasoning as
    // listComposeServices.
    listDotnetProjects(projectPath: string): Promise<string[]>
  }
  terminal: {
    // An interactive shell at a project path. open and list go through assertAllowedPath, which
    // permits only registered paths.
    open(projectPath: string, cols?: number, rows?: number): Promise<TerminalInfo>
    list(projectPath: string): Promise<TerminalBuffer[]>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    close(id: string): Promise<void>
  }
  /** The Host's agent terminal sessions main holds (S5b): typed into, sized and read on `terminal` above by their
   *  session id. */
  agentTerminal: {
    /** Every one main holds now, with its replay buffer and last state: for a window that mounts after their
     *  `agentTerminal:created` went out (a restart takes them back before the renderer listens). */
    list(): Promise<AgentTerminalHeld[]>
  }
  /** The Host's agent list with each agent's state (agents-list), for the agents tab; main asks, the renderer never sends
   *  the Host command. */
  agentList: {
    read(): Promise<{ ok: true; rows: AgentRow[] } | { ok: false; error: string }>
  }
  /** Where Antigravity, Copilot and OpenCode are, as main last searched (S5c). `state` starts no search; `refresh` runs one. */
  agentAccounts: {
    state(): Promise<AgentDetection>
    /** Main's memory as it stands, without waiting for a search under way as `state` does (ruling R17: the entry gate's
     *  question at once). An absolute command answers by its file, a bare preset name as not found until a search found it.
     *  Starts no search and runs nothing. */
    peek(): Promise<AgentDetection>
    refresh(): Promise<AgentDetection>
    /** Antigravity and Copilot accounts (main/agentAccounts.ts), as `accounts` is for Claude and Codex. An account's id is its
     *  registration's. */
    add(input: AgentAccountInput): Promise<{ ok: true; id: string; warning?: Message } | { ok: false; message: Message }>
    candidates(withRemoved: boolean): Promise<AgentCandidate[]>
    signIn(): Promise<{ states: Record<string, AgentSignIn>; renamed: boolean }>
    remove(id: string, logout: boolean): Promise<{ ok: boolean; titles: string[]; logoutFailed?: Message }>
    syncSettings(id: string): Promise<{ ok: boolean; message?: Message }>
    /** Opens a DeepSeek or Hermes account's sign-in tab among `projectPath`'s terminals: `dsh web` on that account's folder,
     *  which opens DeepSeek's own sign-in page in the browser, or `hermes model` on its profile, which asks for a provider
     *  and a model; the person closes the tab when done. Refused for another agent's account and for one not confirmed. */
    signInTerminal(id: string, projectPath: string, cols?: number, rows?: number): Promise<{ ok: true; terminal: TerminalInfo } | { ok: false; message: Message }>
    /** Antigravity's last quota per registration, as the Host kept it in the profile; empty when it kept none. */
    usage(): Promise<AgentUsageStore>
  }
}

/** Extras on the Electron side (not core — main handles these directly) */
/** The preview pane's one main-process call. Everything else the pane does (navigation, the address
 *  bar, the context menu) is on the <webview> element itself; DevTools is here because hosting it in a
 *  window this app owns needs `setDevToolsWebContents`, which only WebContents has. */
export interface PreviewApi {
  /** Opens DevTools for that guest in an app-owned window, or closes it if already open. `title` names
   *  the page being inspected. Resolves to whether DevTools is open afterwards. */
  toggleDevTools(webContentsId: number, title: string): Promise<boolean>
  /** Applies a viewport preset to that guest, or turns emulation off with `null`. Resolves to whether
   *  it was applied — false means the guest was gone, or the metrics were not ones Chromium can take
   *  (it wedges on a non-finite or non-positive number). Re-send it after every load: emulation does
   *  not survive a navigation, measured. */
  emulate(webContentsId: number, metrics: EmulationMetrics | null): Promise<boolean>
  /** Crops a screenshot of `rect` (in the *scaled view's* coordinates — multiply by the emulation scale
   *  first) out of that guest and saves it as a PNG. Resolves to the file, or null when the guest is
   *  gone, the rect is not one Chromium can take, or the capture failed. */
  captureElement(webContentsId: number, rect: Rect): Promise<CaptureResult | null>
  /** BrowserPane tells main which guest is a session's agent tab. Main cannot learn this on its
   *  own — did-attach-webview hands it a guest with no tab or session on it. */
  registerAgentGuest(sessionId: string, webContentsId: number): Promise<void>
  /** Takes the guest id as well as the session: a pane unmounting around a newer pane's registration
   *  must not drop the registration that replaced its own. */
  unregisterAgentGuest(sessionId: string, webContentsId: number): Promise<void>
  /** Stops the script running in this session's agent tab. False when none was running. */
  agentStop(sessionId: string): Promise<boolean>
}

export interface SystemApi {
  // defaultPath is only where the dialog opens, so it changes nothing about security — the result is
  // already validated by run.start and run.saveConfigs. Omitting it behaves exactly as the existing
  // caller (NewSessionDialog) does.
  pickFolder(defaultPath?: string): Promise<string | null>
  // Same contract as pickFolder, for a single file — the run configuration file-path fields (node's
  // file, python's file and interpreter, compose's file, dockerfile's path, dotnet's project file)
  // share this instead of each inventing its own.
  pickFile(defaultPath?: string): Promise<string | null>
  pathExists(p: string): Promise<boolean>
  // `cwd` lets the check run where the session actually will — the toolchain manager ahead of the
  // CLI on PATH reads that folder's own manifest, so checking from the app's own cwd (omitting this)
  // can pass while the same CLI refuses to run in the chosen project (design D3).
  checkCli(cwd?: string): Promise<{ claude: CliStatus; codex: CliStatus }>
  // "Is it installed at all" — asked directly of the machine (locateCommandFor), not inferred from a
  // `--version` run. That run goes through a shell, and a shell that cannot find the binary still
  // writes its own "not recognized"/"not found" to stderr — indistinguishable from the binary itself
  // complaining once installed, so it cannot answer this question (design D3). Cwd-independent, so
  // the renderer asks this once rather than per folder, unlike checkCli above.
  checkCliInstalled(): Promise<{ claude: boolean; codex: boolean }>
  /** Installs one CLI with the command its vendor documents for this platform. Reached only from the
   *  screen shown when neither is present. Output arrives as `cli:install` events while it runs; this
   *  resolves when the installer exits. `error` names why nothing ran at all — an unmeasured platform,
   *  or an install already in flight — as opposed to an installer that ran and failed, which is a
   *  non-zero `code`. */
  installCli(cli: 'claude' | 'codex'): Promise<{
    ok: boolean
    code: number | null
    error?: string
    /** Where the machine says it is now, once main has put that directory on its own PATH — so the
     *  app can carry on without a restart. Null after an install this app still cannot see, which is
     *  the only case the restart button is there for. */
    at?: string | null
  }>
  /** Starts the app again, for after an install: the CLI lands somewhere new on PATH and a running
   *  process cannot be told about it. The Host keeps the sessions. */
  relaunch(): Promise<void>
  appVersion(): Promise<string>
  /** 세션 출력을 받을 리스너가 걸렸다고 메인에 알린다 — `sessionBus.init()` 이 부른다.
   *
   *  메인의 `send` 는 `webContents.send` 라 들을 사람이 없으면 그대로 버린다. 평소에는 드러나지
   *  않지만 Host 에서 세션을 되찾을 때는 다르다: 재부착이 끝나면 Host 가 보관하던 스크롤백을
   *  단 한 번 돌려주는데, 그 일이 앱이 켜진 지 130ms 만에 끝나 렌더러가 아직 번들을 실행하기도
   *  전이다. 놓치면 되물을 길이 없어 탭만 남고 속은 빈 터미널이 된다. 이 신고가 올 때까지
   *  메인이 그 출력을 붙잡아 둔다(main/rendererGate.ts). */
  rendererReady(): void
  /** 프로젝트가 지정되지 않았을 때 아래쪽 패널의 터미널이 열릴 자리 — 셸을 직접 띄웠을 때와 같은 곳 */
  homeDir(): Promise<string>
  /** 기본 브라우저로 링크를 연다. http/https/mailto 만 통과한다 — 렌더러도 같은 검사를 하지만
   *  거기서의 판정은 UI 를 위한 것이고 실제 경계는 메인이다. */
  openExternal(url: string): Promise<void>
}

/** Clipboard reads (for pasting — the Electron clipboard module exposed synchronously from preload) */
export interface ClipboardApi {
  readText(): string
  writeText(text: string): void
  /** Whether the OS clipboard is holding files, put there by Explorer or Finder. Only their presence
   *  can be answered here: Chromium reports it as a 'text/uri-list' format but hands back nothing
   *  when that format is read, and readBuffer('FileNameW') carries the first name only. The list
   *  itself reaches the renderer through a paste event and nowhere else. */
  hasFiles(): boolean
  /** Asks main to send this window a paste, so the explorer's paste handler gets that list. The
   *  context menu's Paste needs it because a menu click raises no paste event of its own; Ctrl+V
   *  does not, its event comes from the browser. */
  requestFilePaste(): Promise<void>
  /** Puts real files on the OS clipboard, so pasting in Explorer produces the files themselves and
   *  not their paths as text. Electron cannot write that clipboard format, so main does it through a
   *  short-lived PowerShell (see main/clipboardFiles.ts) — win32 only, and 'unsupported-platform'
   *  elsewhere. The paths stay on the clipboard as text either way, so a failure costs the file
   *  references and nothing else. */
  writeFiles(paths: string[]): Promise<{ ok: boolean; reason?: string }>
}

/** Auto-update progress (main to renderer, for the title bar) */
export interface UpdateStatus {
  /**
   * `manual` is macOS-only and follows `downloaded`: the build arrived and passed its checksum, but
   * Squirrel.Mac refused to stage it, so restarting cannot install it and the person has to drag the
   * new app in themselves. See src/main/manualInstall.ts for why that refusal is permanent on an
   * ad-hoc-signed release rather than something a retry fixes.
   *
   * `installing` is macOS-only too: the app is about to quit for the install (src/main/installNotice.ts).
   */
  state:
    | 'init'
    | 'checking'
    | 'available'
    | 'uptodate'
    | 'downloading'
    | 'downloaded'
    | 'manual'
    | 'installing'
    | 'error'
  version?: string
  percent?: number
  message?: string
}

/**
 * What pressing the install button actually did.
 *
 * `auto` means the app is quitting to let the installer run — there is nothing more to say, because
 * the window is about to disappear. The other two exist because on macOS it may not: see
 * src/main/manualInstall.ts.
 */
export type InstallOutcome =
  | { mode: 'auto' }
  /** The new app was unpacked and revealed in Finder; the person drags it into /Applications. */
  | { mode: 'manual'; appPath: string }
  | { mode: 'failed'; message: string }
  /** The person kept their unsaved files when asked (main/quitGuard.ts): nothing was done, and there is nothing to say. */
  | { mode: 'cancelled' }

/**
 * An update campaign. A value is present only when this app falls inside the target version range
 * policy.json specifies — null means no campaign.
 *
 * `notify` is a dismissible notice; `block` is a screen that covers the app.
 */
export type UpdateCampaignMode = 'notify' | 'block'

export interface UpdateCampaignInfo {
  id: string
  mode: UpdateCampaignMode
}

export interface UpdateApi {
  onStatus(cb: (s: UpdateStatus) => void): () => void
  /** The campaign verdict comes after a network policy lookup, so it can arrive later than the
   *  renderer mounts — hence the push as well */
  onCampaign(cb: (c: UpdateCampaignInfo) => void): () => void
  /** And it can arrive earlier than the mount, so it is also queried once */
  campaignState(): Promise<UpdateCampaignInfo | null>
  /** The user dismissed the notice — the same campaign is not shown again */
  dismissCampaign(id: string): Promise<void>
  check(): Promise<void>
  /** autoDownload starts the download on its own — this is the manual fallback */
  download(): Promise<void>
  /** Resolves with what actually happened — on macOS the app does not always quit. See InstallOutcome. */
  install(): Promise<InstallOutcome>
  /** The manual-install copy in the update cache this app runs from, or null (src/main/manualInstall.ts). */
  copyLocation(): Promise<string | null>
  /** Installs that copy into /Applications and arranges the relaunch from there; the caller then quits. */
  /** `cancelled`: the person kept their unsaved files when asked, and nothing was arranged */
  installCopy(): Promise<{ ok: true } | { ok: false; message: string } | { ok: false; cancelled: true }>
}

/** The rolling coordinators' renderer surface. `forceRoll` is development only — packaged builds do not
 *  register its handler, so calls are rejected there (used for manual end-to-end checks). `state` is
 *  registered in every build: the roll banner's one-shot snapshot, read as the renderer adopts a session
 *  (`session:rollState` is pushed on changes only). */
export interface RollingApi {
  /** Whether a chain acted: false when it was rolling, waiting, settling or quiet (nothing happened). */
  forceRoll(sessionId?: string): Promise<boolean>
  state(sessionId: string): Promise<RollStateEvent | null>
}

/** Window controls (not core — the renderer/Electron layer, the same layer as system) */
export interface WindowApi {
  minimize(): void
  maximizeToggle(): void
  close(): void
  isMaximized(): Promise<boolean>
  onMaximizeChange(cb: (isMax: boolean) => void): () => void
}

/**
 * User keybinding overrides. The renderer knows the defaults from core/keys/binding.ts, and only the
 * overridden actions travel through here — so when a default changes, untouched actions follow it.
 */
export interface KeysApi {
  get(): Promise<Record<string, string[]>>
  set(actionId: string, keys: string[]): Promise<void>
  /** With an actionId, resets just that action; without one, resets everything to the defaults */
  reset(actionId?: string): Promise<void>
  /** The keys main takes for the app from a page shown in a <webview>, right now (lib/keyRouting.ts pageChords). Every
   *  other key stays the page's. */
  forPages(chords: Chord[]): void
}

/** App-level control. On win32/macOS win.close only minimises to the tray (on Linux it quits for
 *  real), so a quit path that works everywhere is needed separately */
export interface AppControlApi {
  quit(): void
  /** Quit and end what the Host is keeping alive, instead of leaving it running. The Host is retired
   *  first — `will-quit` skips its ptys by design, so this is the one path that reaches them. */
  quitEndingSessions(): void
  /** How many open files are not saved, this computer's and a server's. Main asks about them before the app quits
   *  (main/quitGuard.ts); 0 asks nothing. */
  setUnsaved(n: number): void
  /** Whether an editor still holds typed text back; main counts that as at least one unsaved file. */
  setEditing(busy: boolean): void
}

/**
 * The Jobs sidebar. Not core, for the same reason as system and win: nothing in src/main/core.ts
 * knows about orchestration — the store, the server and this fold all live in the ipc wiring.
 *
 * Not read-only anymore: `command` (see its doc below) is the one mutating door — the app reaches the
 * orchestration command surface (`task-create`, `worker-start`, gate-resolve, …) through
 * it exactly the way the CLI does, rather than through a channel of its own. That reversal is
 * knowledge/decisions/ADR-004's subject. It also was never a question of authorization: COORDINATOR_ONLY
 * (server.ts's set of commands a worker session may not call) only blocks *worker* sessions —
 * server.ts checks `isWorker && COORDINATOR_ONLY.has(cmd)`, and the app's caller id has never owned a
 * Dispatch, so isWorker is always false for it and every command is open to it. What used to be
 * missing was the IPC channel itself, not permission through it.
 *
 * list doubles as the subscription: the snapshot is per project and main is not otherwise told what
 * the renderer has open, so the path passed here also settles what 'orch:state' is folded for.
 * unwatch is the way out — the same pair as files.watch/unwatch and git.watch/unwatch, and without it
 * main keeps folding and sending a snapshot after the view is gone.
 *
 * The path is a *location*, not a project identity: main resolves a registered worktree back to the
 * repository it was created from (core/worktrees/repo.ts) and folds for that, so passing the cwd of a
 * worker running in a `--worktree new` tree returns its repository's Runs rather than nothing. Any
 * path that is not a registered worktree is used as given.
 *
 * **The value list resolves to is the initial payload, and the caller must render it.** 'orch:state'
 * carries subsequent changes only: main records what list handed over and drops a push whose fold is
 * identical to it, so a caller that arms the subscription and discards the result never receives that
 * first state — and nothing later heals it, because the next unchanged write is exactly what the
 * comparison suppresses.
 */
export interface OrchApi {
  /** `runtimeId` (remote runtime design §2.7, D1.1): a paired Runtime instead of this machine's Host, `'local'` or
   *  absent for this one. The same on `runDetail`, `completion` and `command`. */
  list(projectPath: string, runtimeId?: string): Promise<OrchSnapshot>
  /** A person opened this project of this machine, which registers it: with the Jobs view closed `list` is never called. */
  opened(projectPath: string): Promise<void>
  /** Why the Jobs sidebar has nothing to draw, when the Host is the reason — null in the ordinary
   *  case. **Its own call rather than a field on `list`** (ruling F41): `list` names a project and is
   *  only ever made with one open, while this is one fact about the app's Host — and the window with
   *  no project open is the one most likely to meet it. Read once per window; changes arrive on
   *  `'orch:host'`. */
  hostGate(): Promise<OrchHostGate | null>
  /** 한 Run 의 이벤트와 의존 그래프. 스냅샷과 달리 **요청할 때만** 온다 — Message.body 에는
   *  검증 출력 꼬리가 실리므로 매 쓰기마다 밀 수 있는 크기가 아니다. `journalPages` 는 저널 줄을
   *  가장 최근 몇 쪽까지 읽을지다(없으면 1, "이전 기록 더 보기" 가 하나씩 늘린다). */
  runDetail(projectPath: string, runId: string, opts?: { journalPages?: number }, runtimeId?: string): Promise<RunDetail>
  /** 한 Task 가 왜 완료 정책을 못 넘었는가 — 실패한 검사의 출력 꼬리, 막는 리뷰 이슈, 의심
   *  파일. 이것도 **펼칠 때만** 온다: 스냅숏이 이 셋을 싣지 않는 이유(변경마다 푸시된다)가
   *  한 번 가져가는 이 호출에는 걸리지 않는다(UI 2조각 설계 W1).
   *
   *  `null` 은 둘 중 하나다 — 보여 줄 것이 없거나, 이 프로젝트가 볼 수 없는 Run·Task 다.
   *  구분해 주지 않는 것이 의도다(ipc.ts 의 orch.completion). */
  completion(projectPath: string, runId: string, taskId: string, runtimeId?: string): Promise<CompletionView | null>
  /** UI 가 오케스트레이션 상태를 바꾸는 유일한 통로 — server.ts 의 명령 표면을 그대로 부른다.
   *  cmd 는 CLI 와 같은 이름이고(`task-create`, `worker-start`, …) args 도 같은 키를 쓴다.
   *
   *  반환 모양은 server.ts 의 `Reply` 와 같지만 그것을 import 하지 않는다 — 그 타입은 export 되지
   *  않고, core 가 main 을 import 하는 것은 층의 방향과 반대다. 둘이 갈라지면 타입체크가 아니라
   *  이 주석이 알려 준다. */
  command(
    projectPath: string,
    cmd: string,
    args: Record<string, unknown>,
    runtimeId?: string
  ): Promise<{ status: number; body: unknown }>
  unwatch(): Promise<void>
}

/** Settings › Remote Runtimes and the Jobs view's runtime and project selectors (remote runtime design Phase 6). */
/** An answer to one of Settings › Plugins' calls (main/host/pluginsRoute.ts): the Host's body, or why there is none.
 *  `code` is the Host's own when it sends one, else one for its status (INVALID_ARGUMENTS, FORBIDDEN, NOT_FOUND,
 *  CONFLICT, NOT_SUPPORTED, FAILED), or HOST_NOT_RUNNING (nothing was sent), TIMEOUT or HOST_LOST (it was, and the
 *  change may have been made). `cancelled` marks an install a person cancelled (PE-E part 1). */
/** What uses the agents a plugin declares (provider plugin SDK §8): its chats and terminals (`agent`: the session's
 *  catalog id), and the Tasks its agents work, which no one can end. */
export type PluginAgentsInUse = { sessions: { id: string; title: string; kind: 'chat' | 'terminal'; agent: string }[]; busy: string[] }
/** `inUse`: a change refused PLUGIN_AGENT_IN_USE, with what uses the plugin's agents. `taken`: an install refused
 *  PLUGIN_AGENT_TAKEN, with the program an agent of it runs and the installed plugin whose agent runs it already. */
export type PluginsCallAnswer =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; code: string; message: string; reason?: string; cancelled?: true; inUse?: PluginAgentsInUse; taken?: { program: string; plugin: string } }

/** Where a plugin is installed from: a folder on this machine, or a package on npm (plugins 2e). */
export type PluginSource = { path: string } | { npm: string }

/** What the Host answered a job-source command, as the plugins' answers are. */
export type SourcesCallAnswer = PluginsCallAnswer

/** Who coordinates a Job made from a source: a Claude or Codex account, or a registered Antigravity or OpenCode agent and
 *  the worker account the work it hands to Claude or Codex starts on (release step 2). The Host's run-create checks it. */
export type SourceJobCoordinator = { coordinatorAccount: string } | { coordinatorAgent: string; workerAccount?: string; coordinatorLimitResume?: AgentLimitChoice; coordinatorKind?: 'chat' }

/** The Jobs view's "+ From a source" (plugin Phase 4c): the Host's job-source commands, as the app, and no other. A
 *  project is named by its folder; main finds its id. */
export interface SourcesApi {
  list(): Promise<SourcesCallAnswer>
  items(a: { source: string; projectPath: string; query?: string; cursor?: string }): Promise<SourcesCallAnswer>
  show(a: { source: string; item: string; projectPath: string }): Promise<SourcesCallAnswer>
  create(a: { source: string; item: string; projectPath: string; convergence?: boolean; githubLifecycle?: boolean } & SourceJobCoordinator): Promise<SourcesCallAnswer>
}

/** Settings › Plugins (plugin runtime design slice 2d): the Host's `plugins-*` commands the tab uses, as the app, and
 *  no other (design P5). */
/** Plugin panels (ADR-008): main agrees to show a panel and answers the page and partition its guest must use. */
export interface PluginPanelsApi {
  preparePanel(
    pluginId: string,
    panelId: string,
    projectRoot: string | null,
    /** Where it is drawn, which its page may ask: the panel's own tab when left out. */
    place?: PanelPlace
  ): Promise<{ ok: true; url: string; partition: string } | { ok: false; code: PanelRefusalCode; reason: string }>
  /** The theme table the renderer applied (core/theme/panelTheme.ts panelThemeVars), for every open and later panel. */
  setPanelTheme(vars: Record<string, string>): Promise<void>
}

export interface PluginsApi {
  list(): Promise<PluginsCallAnswer>
  /** What a folder or an npm package holds, to show before it is installed. */
  inspect(source: PluginSource): Promise<PluginsCallAnswer>
  /** `grant` is what the person left checked; `expect` is what they were shown, which the Host checks the copy against
   *  (and, from npm, the version it fetches). */
  /** `data: 'restore'`: going back, the data backed up from that version is put back (PE-D part 2b). */
  /** `endSessions`: an update, a turn off or a removal ends the chats and terminals of the plugin's agents first (provider
   *  plugin SDK §8); without it, while they are in use, it is refused PLUGIN_AGENT_IN_USE. */
  install(a: PluginSource & { grant: string[]; expect: { name: string; version: string; trust?: string }; data?: 'restore'; endSessions?: true }): Promise<PluginsCallAnswer>
  setEnabled(id: string, enabled: boolean, o?: { endSessions?: true }): Promise<PluginsCallAnswer>
  /** `deleteData`: its settings, panel data and backups go too; otherwise they are kept (PE-D part 3). */
  /** `deleteData`: its settings and data go too (PE-D part 3); `keptOnly`: only the kept data of an id no longer installed,
   *  refused for one installed again (Settings' Delete, final review m9). */
  remove(id: string, o?: { deleteData?: boolean; keptOnly?: boolean; endSessions?: true }): Promise<PluginsCallAnswer>
  logs(id: string, lines: number): Promise<PluginsCallAnswer>
  /** The Plugin Inspector (Phase 2 remaining): one plugin with its call counts, its checks, its recent records. */
  get(id: string): Promise<PluginsCallAnswer>
  doctor(id: string): Promise<PluginsCallAnswer>
  audit(id: string, lines: number): Promise<PluginsCallAnswer>
  /** Phase 4: the catalog's plugins (fetched again first with `refresh`), what installing one would install, its source,
   *  an exact version installed from it, and Safe Mode. */
  catalog(refresh: boolean): Promise<PluginsCallAnswer>
  catalogInspect(a: { id: string; version?: string }): Promise<PluginsCallAnswer>
  catalogConfigure(a: { url: string; keys: { id: string; publicKey: string }[] } | { clear: true } | { autoCheck: boolean }): Promise<PluginsCallAnswer>
  catalogInstall(a: { id: string; version: string; grant: string[]; expect: { name: string; version: string; sha256: string; trust?: string }; data?: 'restore'; endSessions?: true }): Promise<PluginsCallAnswer>
  /** PE-D part 2b: lets an install from the catalog that is set update by itself, or no longer. */
  autoUpdate(id: string, on: boolean): Promise<PluginsCallAnswer>
  /** PE-E part 1: what each install and catalog download is doing (`{ changes }`). */
  progress(): Promise<PluginsCallAnswer>
  /** PE-E part 1: cancels the install or catalog download of `id` before it is placed. */
  cancel(id: string): Promise<PluginsCallAnswer>
  safeMode(on: boolean): Promise<PluginsCallAnswer>
  settings(id: string): Promise<PluginsCallAnswer>
  configure(id: string, set: Record<string, string | boolean>, unset: string[]): Promise<PluginsCallAnswer>
  /** PE-B part 1: what a plugin's panels were allowed (its origins, its panel secrets by name and their origins, the
   *  size of its stored state), and taking one of them back. */
  grants(id: string): Promise<PluginsCallAnswer>
  revoke(id: string, what: { origin: string } | { secret: string } | { storage: true }): Promise<PluginsCallAnswer>
  /** PE-B part 1: the window's answer to a plugin panel's ask, by its id. */
  answer(id: string, answer: PanelAnswer): Promise<void>
  /** The window put that ask on screen: the person's time starts now. */
  askShown(id: string): Promise<void>
  /** "Open in <panel>": the panel gets the file once it listens. */
  openFileIn(pluginId: string, panelId: string, path: string): Promise<{ ok: true } | { ok: false; code: string; reason: string }>
}

/** What main's Host route answers: PluginsApi without what main answers itself for the window (a panel's ask, Open in
 *  panel). */
export type PluginsHostApi = Omit<PluginsApi, 'answer' | 'askShown' | 'openFileIn'>

/** Settings › Extensions (Agent Control Plane release 1 design §4.10): the Host's `extensions-*` commands, as the app.
 *  Every answer carries names only; no environment value reaches the renderer. */
export interface ExtensionsApi {
  list(): Promise<PluginsCallAnswer>
  /** What an account (its provider's default) holds that could be shared. */
  discover(accountId: string): Promise<PluginsCallAnswer>
  import(accountId: string, picks: { kind: 'mcp' | 'skill' | 'command' | 'agent'; name: string; secretNames?: string[] }[]): Promise<PluginsCallAnswer>
  setEnabled(id: string, enabled: boolean): Promise<PluginsCallAnswer>
  remove(id: string): Promise<PluginsCallAnswer>
  /** "Replace with the shared copy" for an account that has its own different copy. */
  replace(accountId: string, id: string): Promise<PluginsCallAnswer>
  /** One process per project folder, or one per session, for a shared stdio server (Gateway design G8). */
  setIsolation(id: string, isolation: 'folder' | 'session'): Promise<PluginsCallAnswer>
  /** The shared Claude Code plugins, each with `missing`, `accountCopies` and `requiredBy`, the plugin jobs, and the last
   *  update check. Poll it while a job is queued or running (R4). */
  pluginList(): Promise<PluginsCallAnswer>
  /** The Claude Code plugins that are not shared yet: `{ plugins, unreadable }`, from the one account `accountId` names
   *  when given (the register menu's pick), else from every Claude account. */
  pluginDiscover(accountId?: string): Promise<PluginsCallAnswer>
  /** Each answers `{ jobId }` at once; the job's state is in `pluginList`. `acceptCommand` is the sha256 of the command
   *  a job that ended asking for confirmation showed the person. `accountId` takes the plugin and its source from that
   *  one account, as discovery of it offered them. */
  pluginShare(id: string, acceptCommand?: string, accountId?: string): Promise<PluginsCallAnswer>
  pluginUpdate(id: string, acceptCommand?: string): Promise<PluginsCallAnswer>
  pluginCheck(): Promise<PluginsCallAnswer>
  pluginRemove(id: string): Promise<PluginsCallAnswer>
  /** Not a job: answers once the store says it. */
  pluginSetEnabled(id: string, on: boolean): Promise<PluginsCallAnswer>
}

/** What a person sets on an agent profile in Settings › Agent profiles. */
export interface AgentProfileFields {
  name: string
  description?: string
  /** Ordered: the first is used first, the rest are the roll order. */
  accountIds: string[]
  /** Shared MCP entry ids the profile does not get. */
  mcpExclude?: string[]
  permission?: ProfilePermission
  /** Its sessions start in their CLI's own sandbox (sandbox design §6). Off when a new profile leaves it out. */
  sandbox?: boolean
}

/** Settings › Agent profiles and the profile pickers (Agent Profiles design §8): the Host's `agent-profiles-*` commands,
 *  as the app. A refusal carries the Host's `reason` (name-empty, name-taken, mixed-provider, in-use, ...). */
export interface AgentProfilesApi {
  list(): Promise<PluginsCallAnswer>
  create(fields: AgentProfileFields): Promise<PluginsCallAnswer>
  update(id: string, changes: Partial<AgentProfileFields>): Promise<PluginsCallAnswer>
  /** `reason` is the one line the person gave as why (lifecycle design §5); the Host records it with when. */
  archive(id: string, reason?: string): Promise<PluginsCallAnswer>
  restore(id: string): Promise<PluginsCallAnswer>
  /** Refused with reason `in-use` while unfinished work or a live session holds the profile. */
  remove(id: string): Promise<PluginsCallAnswer>
  /** 설정하기 (sandbox design §6): sets up the Windows sandbox of the one Codex account of the profile a sandboxed start
   *  was refused for (`SANDBOX_UNAVAILABLE: windows-setup codex <accountId>`), bringing up Windows' administrator
   *  prompt once. The body is `{ ok, out }`: whether Codex's setup succeeded, and what it said. */
  sandboxSetup(profileId: string, accountId: string): Promise<PluginsCallAnswer>
  /** Whether each Codex account of the profile has its Windows sandbox set up, for Settings › Agent profiles (Task 8):
   *  `{ accounts: [{ accountId, state, elevatedDefault? }] }`, `state` ready, not-set-up or check-failed, in the profile's
   *  order, and `elevatedDefault: true` where the account's config.toml still makes the elevated sandbox its default
   *  (Task P). Codex is
   *  asked the way a sandboxed start asks it, which never brings up the administrator prompt. 501 off Windows. */
  sandboxReadiness(profileId: string): Promise<PluginsCallAnswer>
  /** Remove beside a Codex account whose readiness says `elevatedDefault` (Task P): takes the `windows.sandbox =
   *  "elevated"` line and Codex's older `[features] elevated_windows_sandbox = true` out of that account's config.toml,
   *  the rest of the file as it was, on the person's press only. The body is `{ outcome, file }`: removed, absent,
   *  other-value, cannot-edit or failed, and the file. 501 off Windows. */
  sandboxDefaultRemove(profileId: string, accountId: string): Promise<PluginsCallAnswer>
}

/** Settings and the session forms' way to the model profiles (a named model an OpenCode session can run on): the Host's
 *  `model-profiles-*` commands, as the app. A refusal carries the Host's `reason` (name-taken, url-invalid, ...), and a
 *  failed `models` or `check` the code MODEL_PROFILE_CHECK_FAILED with its `reason`. Saving or listing makes no network
 *  call; only `models` and `check` reach an Ollama. */
export interface ModelProfilesApi {
  /** `{ profiles, allowedEndpoints }` */
  list(): Promise<PluginsCallAnswer>
  create(fields: ModelProfileInput): Promise<PluginsCallAnswer>
  update(id: string, changes: Partial<ModelProfileInput>): Promise<PluginsCallAnswer>
  archive(id: string): Promise<PluginsCallAnswer>
  restore(id: string): Promise<PluginsCallAnswer>
  /** The models an Ollama at `baseUrl` has: `{ models }`. */
  models(baseUrl: string): Promise<PluginsCallAnswer>
  /** Whether a stored profile (`id`), or a model not stored yet (`baseUrl` and `modelId`), can be used: `{ ok: true }`. */
  check(args: { id: string } | { baseUrl: string; modelId: string }): Promise<PluginsCallAnswer>
  /** The endpoints the person allowed beyond the local default. */
  setEndpoints(endpoints: string[]): Promise<PluginsCallAnswer>
}

/** What Audit Logs asks for (observe mode design §8, §11): audit-list's and audit-summary's filters, the period's start,
 *  and the next page's cursor as audit-list's `next` gives it. */
export interface AuditQuery {
  sessionId?: string
  agentProfileId?: string
  jobId?: string
  runId?: string
  decision?: AuditDecision
  /** An action, or the start of one ending in `*`. */
  action?: string
  since?: string
  until?: string
  beforeId?: string
}

/** Settings › Security & Access and Run detail (observe mode design §11): the Host's `policies-*` and `audit-*`
 *  commands, as the app, and its `runs-get` and `tasks-get` for the token totals, which only the Host's token store
 *  answers (main's own command layer has none). A damaged rules file answers every read and change with CONFLICT;
 *  `resetRules` is its repair. */
export interface AuditApi {
  policies(): Promise<PluginsCallAnswer>
  setMode(mode: AuditMode): Promise<PluginsCallAnswer>
  setOtherwise(otherwise: 'allow' | 'deny'): Promise<PluginsCallAnswer>
  addRule(rule: Omit<AuditRule, 'id'>): Promise<PluginsCallAnswer>
  /** `scope: null` clears it: the rule then applies wherever the call was. */
  editRule(id: string, changes: { effect?: AuditRule['effect']; action?: string; scope?: AuditRule['scope'] | null }): Promise<PluginsCallAnswer>
  removeRule(id: string): Promise<PluginsCallAnswer>
  /** `to` is the rule's new place, counted from 0. */
  moveRule(id: string, to: number): Promise<PluginsCallAnswer>
  resetRules(): Promise<PluginsCallAnswer>
  list(q: AuditQuery & { limit?: number }): Promise<PluginsCallAnswer>
  summary(q: AuditQuery): Promise<PluginsCallAnswer>
  runTokens(runId: string): Promise<PluginsCallAnswer>
  /** A finished Run's report as the Host stored it (run report design C9): `{ runId, report }`, report null before reports. */
  runReport(runId: string): Promise<PluginsCallAnswer>
  taskTokens(taskId: string): Promise<PluginsCallAnswer>
}

/** What Audit Logs' credential uses view asks for (credentials design §7): its filters and the next page's cursor, the
 *  last row's `at` and `id`. */
export interface CredentialUsesQuery {
  entryId?: string
  provider?: 'mcp' | 'github' | 'agent'
  sessionId?: string
  until?: string
  beforeId?: string
  limit?: number
}

/** A hide-only entry as the screen writes it: names and presets, never a value. */
export interface HideOnlyFields {
  alias: string
  envNames: string[]
  presets: string[]
  hide: Hiding
}

/** Settings › Security & Access › Credentials and Audit Logs' credential uses (credentials design §5, §7): the Host's
 *  `credentials-*` commands, as the app, the only caller allowed to change the list. A damaged list answers with
 *  CONFLICT and reason `damaged`; `reset` is its repair. */
export interface CredentialsApi {
  list(): Promise<PluginsCallAnswer>
  uses(q: CredentialUsesQuery): Promise<PluginsCallAnswer>
  addHideOnly(e: HideOnlyFields): Promise<PluginsCallAnswer>
  editHideOnly(id: string, changes: Partial<HideOnlyFields>): Promise<PluginsCallAnswer>
  deleteHideOnly(id: string): Promise<PluginsCallAnswer>
  setHiding(id: string, hide: Hiding): Promise<PluginsCallAnswer>
  reset(): Promise<PluginsCallAnswer>
}

/** Settings › Security & Access › Findings and the Agent profiles mark (lifecycle design §7): the Host's
 *  `agent-profiles-audit*` commands, as the app. `list` answers a FindingsReport (core/findings/types.ts), the ignored
 *  findings among them with `all`. An ignore names a key a current finding has, or answers NOT_FOUND. */
export interface FindingsApi {
  list(all?: boolean): Promise<PluginsCallAnswer>
  ignore(key: string, note?: string): Promise<PluginsCallAnswer>
  unignore(key: string): Promise<PluginsCallAnswer>
}

/** One server file download as the strip at the bottom of the server explorer shows it (server file operations design,
 *  Download). `reason` is why a stopped one stopped: changed, offline, failed or cancelled. */
export type DownloadRow = {
  id: string
  name: string
  done: number
  total: number
  state: 'running' | 'done' | 'failed' | 'cancelled'
  dest?: string
  reason?: string
  message?: string
  /** The remote whose diagnostic file this is (remote logs and diagnosis design §5.6): its Settings block shows the row, with
   *  no total while the remote is making it. Absent for a file downloaded from a project. */
  about?: string
}
/** Server file downloads: main asks where, downloads in checked pieces and tells the strip how each goes. */
export interface ServerFilesApi {
  /** A file of a remote project, or a Task's on another computer (mobile outputs design §6). */
  download(a: { runtimeId: string; projectId: string; rel: string } | TaskFileTarget): Promise<{ id: string } | { cancelled: true }>
  cancel(id: string): Promise<void>
  /** Shows a finished download in its folder. */
  reveal(id: string): Promise<void>
  onProgress(fn: (row: DownloadRow) => void): () => void
}

export interface RemoteApi {
  list(): Promise<RemoteRuntimeInfo[]>
  /** Pairs from the string `astera runtime pair` printed on the Runtime, or over SSH (`runtimes add --ssh`). The token
   *  is kept in main, never returned. */
  add(req: RemoteAddRequest): Promise<RemoteAddAnswer>
  /** Forgets a Runtime on this computer; it does not revoke the pairing there. */
  remove(runtimeId: string): Promise<{ ok: true } | { ok: false; code: string; message: string }>
  ping(runtimeId: string): Promise<{ ok: true; hello: { runtimeId: string; displayName: string; asteraVersion: string; platform: string; bootId: string } | null } | { ok: false; code: string; message: string; reason?: string }>
  /** Turns a paired server's Astera on over its SSH route, then asks it again (R3 gap 2). Refused, running nothing, for
   *  a pairing without SSH (`RUNTIME_SSH_ONLY`) or without full control (`RUNTIME_READ_ONLY`). */
  startServer(runtimeId: string): Promise<{ ok: true; ping: Awaited<ReturnType<RemoteApi['ping']>> } | { ok: false; code: string; message: string; recordsNewer?: { installed: string; writtenBy: string } }>
  /** Turns a paired Runtime's Astera off over its SSH route, then asks it again (remote status design §7.10): `ping`
   *  says what was found, which for a Runtime that left is that nothing listens. Everything running there ends, and
   *  nobody connects until it is turned on. Refused as `startServer` is, and by the Runtime itself while its own app is
   *  open (`CONFLICT`). */
  shutdownServer(runtimeId: string): Promise<{ ok: true; ping: Awaited<ReturnType<RemoteApi['ping']>> } | { ok: false; code: string; message: string }>
  /** The logs of a Runtime, and one page of one (remote logs and diagnosis design §5.3, §5.7): over the link, or by its own
   *  command line over SSH while its Astera is off (`over`). Full control only. */
  logs(runtimeId: string): Promise<DiagnosticsReply<LogList>>
  log(runtimeId: string, ask: LogAsk & { name: string }): Promise<DiagnosticsReply<LogPage>>
  /** Asks where with the system's save dialog, has the Runtime make its diagnostic file and writes it there. How it goes is
   *  a download row whose `about` is the Runtime. */
  saveDiagnostics(runtimeId: string, o: { allLogs: boolean }): Promise<{ id: string } | { cancelled: true }>
  /** Disconnects this computer from a Runtime on purpose (remote status design §7.8): nothing here dials it until
   *  `reconnect`, its preview forwards and downloads end, and its tabs are told. Nothing on the Runtime stops. */
  disconnect(runtimeId: string): Promise<{ ok: true } | { ok: false; code: string; message: string }>
  /** Connects again and asks the Runtime, as `startServer` answers. */
  reconnect(runtimeId: string): Promise<{ ok: true; ping: Awaited<ReturnType<RemoteApi['ping']>> } | { ok: false; code: string; message: string }>
  /** A web address on a Runtime's own loopback, shown through one ssh forward per port (remote preview design §7.3,
   *  §7.4). Only a full-control Runtime reached over SSH gets one. `tabId` is the tab that uses the forward: it lasts
   *  until its last tab releases it. */
  preview: {
    open(a: { runtimeId: string; target: string; port: number; tabId: string }): Promise<PreviewOpenAnswer>
    /** Gives a tab's use of one forward back; without `forwardId`, every use the tab has (it closed). */
    release(a: { forwardId?: string; tabId: string }): Promise<void>
    /** The tab's page is on local port `local`: the tab becomes a user of this Runtime's forward there. Never starts one. */
    join(a: { runtimeId: string; local: number; tabId: string }): Promise<PreviewJoinAnswer>
    /** A person's Retry on a forward that failed, is blocked, or waits to start again: it starts at once. */
    retry(a: { forwardId: string }): Promise<void>
  }
  /** The Runtime's projects, then `{ id: 'unregistered' }` for Jobs in folders that are no project. null when the
   *  Runtime cannot be asked now (never an empty list for an unreachable one). */
  projects(runtimeId: string): Promise<Array<{ id: string; name: string | null; path: string | null }> | null>
  /** A paired Runtime's detail (remote governance design §10.1): its report read anew when `refresh` asks or the kept
   *  one is five minutes old, else the kept one; offline or refused, the last snapshot with `refusal`. */
  detail(runtimeId: string, refresh?: boolean): Promise<RuntimeDetail | { code: string; message: string }>
  /** Every paired Runtime's report under the same rule, one at a time. Never rejects. */
  readReports(): Promise<void>
  /** Edits which of this computer's extensions the person expects on a Runtime (§6.1). */
  expect(runtimeId: string, add: string[], remove: string[]): Promise<{ ok: true; expected: string[] } | { ok: false; code: string; message: string }>
  /** This computer as a Runtime: whether Remote is on, the Gateway, the paired controllers. null when the Host cannot say. */
  thisMachine(): Promise<{
    gateway: { state: string; [k: string]: unknown }
    /** `surface` and `clientVersion`: what the controller last said of itself (remote governance design §7.1); absent
     *  until it says, and from an older Host. */
    clients: Array<{ clientId: string; name: string; permission: string; lastSeenAt: string | null; surface?: 'desktop' | 'cli' | 'mcp'; clientVersion?: string }>
    /** The ids of the pairing codes that can still be redeemed (absent from an older Host). */
    pairings?: string[]
  } | null>
  /** The addresses this computer can serve on: its private IPv4s, then 127.0.0.1 (`local`); never every interface. */
  addresses(): Promise<Array<{ address: string; iface: string | null; local: boolean }>>
  /** Remote Runtime on, on one of `addresses()`. */
  start(listen: string): Promise<RemoteControlAnswer>
  stop(): Promise<RemoteControlAnswer>
  /** A pairing string for a controller: read-only unless `fullControl`. The body carries `pairing` and `expiresAt`. */
  pair(o: { fullControl?: boolean; name?: string }): Promise<RemoteControlAnswer>
  /** Unpairs a controller paired with this computer (`thisMachine().clients[].clientId`). */
  revoke(clientId: string): Promise<RemoteControlAnswer>
}

/** An answer from This computer's controls (main/remote/thisMachineControl.ts). */
export type RemoteControlAnswer = { ok: true; body: Record<string, unknown> } | { ok: false; code: string; message: string }

/** An answer from Settings › Phones' controls (main/remote/phonesControl.ts). `gateway`: why it could not listen. */
export type PhonesAnswer<T = Record<string, unknown>> = { ok: true; body: T } | { ok: false; code: string; message: string; gateway?: string }

/** Settings › Phones (Mobile M1 design §11): letting phones connect to this computer, pairing one, and what each may do. */
export interface PhonesApi {
  /** Whether this Astera names phones at all (core/remote/phonesReleased.ts). */
  shown(): Promise<boolean>
  /** `listen`: where phones connect, none before they ever were let in. `addresses`: the ones a phone could reach. */
  status(): Promise<PhonesAnswer<PhonesStatus & { listen: string[]; addresses: Array<{ address: string; iface: string }> }>>
  /** Lets phones connect, at `listen` when it is given. */
  on(listen?: string[]): Promise<PhonesAnswer>
  off(): Promise<PhonesAnswer>
  /** A new QR code. `text` is what it holds: shown to the person and kept nowhere. */
  offer(): Promise<PhonesAnswer<{ id: string; text: string; expiresAt: string }>>
  /** What became of it, once that is another than `seen`, or after a while. */
  offerWait(id: string, seen: PhoneOfferState['state']): Promise<PhonesAnswer<PhoneOfferState>>
  cancel(id: string): Promise<PhonesAnswer>
  answer(a: { id: string; digits: string; accept: false } | { id: string; digits: string; accept: true; grant: PhoneGrant }): Promise<PhonesAnswer<{ phone?: PhoneRow }>>
  set(id: string, to: { name?: string; grant?: Partial<PhoneGrant> }): Promise<PhonesAnswer<{ phone: PhoneRow }>>
  revoke(id: string): Promise<PhonesAnswer>
}

/** A remote session tab's pty stream (Phase 9b): its output arrives on the session bus under the tab's key. */
export interface RemoteSessionsApi {
  /** false when the Runtime cannot be reached for it (a `session:remote-gone` says why). */
  attach(runtimeId: string, sessionId: string, ptyId: string): Promise<boolean>
  detach(key: string): Promise<void>
}

export interface UnderstandingApi {
  /** 저장된 이해. 한 번도 분석하지 않은 프로젝트는 null — 빈 상태가 그것을 그린다 */
  get(projectPath: string): Promise<ProjectUnderstanding | null>
  /** Regenerate one record's write-up. **Does not wait for the result** — that row's status becomes
   *  'generating' right away, and 'understanding:changed' pushes the screen once it finishes. */
  regenerate(projectPath: string, recordId: string): Promise<void>
}

/** One row of the How It Works screen's open-task section. A DTO, not the stored unit: the
 *  renderer has no business with git baselines, and `src/core/workUnit/**` is not in
 *  tsconfig.web.json's include list. */
export interface OpenSessionTask {
  id: string
  objective: string
  status: 'active' | 'interrupted'
  startedAt: string
  /** When it stopped. Only an interrupted row has one — the screen uses it as that row's date, the
   *  same way a finished record uses its own `at` (UnderstandingView.tsx). */
  endedAt?: string
  /** Why it was interrupted. One of the INTERRUPTED_BY_* codes; the screen translates them. */
  reason?: string
  sessionId: string
}

export interface SessionTaskApi {
  /** Session tasks still waiting on an ending — active and interrupted, newest first. */
  list(projectPath: string): Promise<OpenSessionTask[]>
  /** Close one as completed with `source: 'user'`. The write-up starts now, not before.
   *
   *  `recorded: false` means the button press was accepted but nothing was kept — the unit had no
   *  write evidence or no changed files (spec §12), so `finish` (collector.ts) dropped it instead of
   *  turning it into a record. That is correct behavior, not a failure, so it resolves rather than
   *  rejecting; the renderer tells the person with a distinct, non-error toast
   *  (`hiw.open.completeEmpty`). */
  complete(projectPath: string, id: string): Promise<{ recorded: boolean }>
  cancel(projectPath: string, id: string): Promise<void>
}

/** 명령줄 도구가 지금 어떤 상태인가 (공개 CLI 설계 §10). */
export interface CliInstallStatus {
  /** 셔틀을 둔 폴더. 화면이 사람에게 보여 준다 — 어디에 놓았는지 말하지 않는 설치는
   *  되돌릴 수 없는 설치다. */
  dir: string
  installed: boolean
  onPath: boolean
  /** PATH 에 없을 때 사람이 직접 실행할 한 줄. 앱은 셸 프로필을 고치지 않는다. */
  hint: string
  /** win32: the Install and Uninstall buttons can put the folder on the user Path themselves, with the
   *  person's consent (the checkbox beside Install; main/userPath.ts). Absent elsewhere. */
  canEditUserPath?: true
  /** win32: the user Path is too long for Windows to give it to new shells, so none of its entries,
   *  this folder's included, reach them (core/orchestration/cliInstall.ts userPathFits). onPath is then
   *  false whatever the registry holds. */
  userPathTooLong?: true
  /** Install or Uninstall only: what they did to the user Path, and why not when they could not. A
   *  change reaches shells opened after it, not one already open. 'tooLong': nothing was written. */
  userPath?: 'added' | 'present' | 'removed' | 'tooLong'
  userPathError?: string
  /** 설치 응답에만. `.cmd` 가 정션을 거쳐야 했는데 못 해서 진짜 경로를 적은 까닭들
   *  (core/orchestration/exec/shuttle.ts 의 ShuttleWarning). 있으면 cmd·PowerShell 의 astera 가
   *  돌지 않을 수 있다. */
  warnings?: ShuttleWarning[]
}

/**
 * Why the public `.cmd` shuttle was written with the raw path after all, which cmd.exe may not be able
 * to run (core/orchestration/exec/shuttle.ts, CmdLink). `junction-failed`: the junction could not be
 * made (a network drive, a FAT volume). `link-path-taken`: something that is not a junction already sits
 * where it goes, and is left alone. `junction-unsuitable`: the paths cannot go through one (the entry is
 * not below the executable's folder, or the part below it is not ASCII either). `detail` is for a log or
 * a person, in English. Declared here because the renderer reads it and cannot see shuttle.ts.
 */
export interface ShuttleWarning {
  code: 'junction-failed' | 'link-path-taken' | 'junction-unsuitable'
  detail: string
}

export type RendererApi = CoreApi & {
  system: SystemApi
  preview: PreviewApi
  clipboard: ClipboardApi
  update: UpdateApi
  rolling: RollingApi
  /** For the renderer's platform branching. It's a synchronous value so it's usable on the very first
   *  render — the titlebar's traffic-light margin and the default shortcuts both depend on it, and an
   *  async value would draw the first frame with the wrong layout.
   *
   *  Why the type is string rather than NodeJS.Platform: this file is registered in tsconfig.web.json
   *  and imported by the renderer too, which has no @types/node and so no global NodeJS namespace to
   *  reference. The only value ever compared against is 'darwin', so string is enough.
   *  (core/run/build.ts's RunContext.platform made the same choice for the same reason — this follows that
   *  convention. Do not fix it with `/// <reference types="node" />`: that drags the entire node
   *  global into the web compilation unit.) */
  platform: string
  /** This computer's CPU architecture (process.arch), a string for the reason `platform` is one: Settings › 에이전트 목록's
   *  이 PC line names it beside the OS. */
  arch: string
  win: WindowApi
  app: AppControlApi
  keys: KeysApi
  orch: OrchApi
  /** Remote Runtimes (remote runtime design Phase 6): Settings › Remote Runtimes and the Jobs view's selectors. */
  remote: RemoteApi
  phones: PhonesApi
  /** Server file downloads (server file operations design). */
  serverFiles: ServerFilesApi
  plugins: PluginsApi & PluginPanelsApi
  extensions: ExtensionsApi
  /** Settings › Agent profiles and the profile pickers: the Host's agent profiles, as the app. */
  agentProfiles: AgentProfilesApi
  modelProfiles: ModelProfilesApi
  /** Settings › Security & Access and Run detail's token totals: the Host's observe rules, records and tokens, as the app. */
  audit: AuditApi
  /** Settings › Security & Access › Credentials and Audit Logs' credential uses: the Host's Credentials list, as the app. */
  credentials: CredentialsApi
  /** Settings › Security & Access › Findings and the Agent profiles mark: the Host's findings and ignores, as the app. */
  findings: FindingsApi
  /** The Jobs view's "+ From a source" (plugin Phase 4c): the Host's job sources, as the app. */
  sources: SourcesApi
  remoteSessions: RemoteSessionsApi
  understanding: UnderstandingApi
  sessionTasks: SessionTaskApi
  /** Astera Host (slice 1). The Host owns nothing yet — this reports whether the channel to it is
   *  open, so the slice can be checked by a person rather than only by tests. */
  host: {
    status(): Promise<HostStatus>
    /** Every change of that status, pushed as it happens; returns an unsubscribe.
     *
     *  **The Info tab polls as well, and the poll is not enough on its own.** It runs every thirty
     *  seconds, which suits a Host that is merely outdated and does not suit one that has stopped
     *  answering: the person is looking at the screen at that exact moment, because a session did not
     *  open, and half a minute of a stale "connected" is the silence this exists to end
     *  (docs/2026-09-22-host-unresponsive-recovery-design.md F1). */
    onStatus(cb: (s: HostStatus) => void): () => void
    /** Where putting the Host's own runtime in place stands (stage 3 task 2) — read once at mount. */
    runtimeInstall(): Promise<HostRuntimeInstallState>
    /** Every change of that, pushed as it happens; returns an unsubscribe. */
    onRuntimeInstall(cb: (s: HostRuntimeInstallState) => void): () => void
    /** How many of the running sessions would keep running if the app quit — the ones whose ptys the
     *  Host owns. Asked at the moment the window-close confirmation is about to tell the person what
     *  quitting costs them, because the answer changes during a run (the Host connects some
     *  milliseconds after launch) and a stale one would be a false promise either way.
     *
     *  A count rather than a flag because the two kinds coexist: a session spawned before the Host
     *  answered is this app's own child and ends with it, whatever the Host owns by now. */
    sessionsOutlivingApp(): Promise<number>
    /** Whether the sessions `sessionsOutlivingApp` counts also survive an update being *installed* —
     *  a different question from surviving this app process ending.
     *
     *  True on macOS and Linux, which replace a running binary and leave the Host alone. On Windows
     *  it is true only once the Host runs from its own runtime outside the install directory
     *  (docs/superpowers/specs/2026-09-14-host-runtime-design.md): spawned from the app's executable
     *  it pins the very file being replaced, so the installer has to end it. Asked rather than
     *  derived from the platform, because the runtime has a supported fallback and the install
     *  confirmation must not promise what that fallback cannot keep. */
    survivesUpdate(): Promise<boolean>
    /** Retires the Host and starts one from this app's own build — the Info tab's *Restart now*.
     *  Ends everything the Host holds, so the caller has already shown what that is. Resolves with
     *  the status the new connection settled at (docs/superpowers/specs/2026-09-14-host-replacement-design.md). */
    replace(): Promise<HostStatus>
    /** Who drives Jobs, as the Host last said it (limits L3); null when nothing is known. Changes
     *  arrive on the 'host:driver' event. */
    driver(): Promise<HostDriverReport | null>
    /** What the Host says it is holding, or **null when it did not say** — there is no Host, the
     *  connection is down, or it did not answer in time. Null and `{ sessions: 0, terminals: 0 }` are
     *  opposite answers and the caller must not merge them: zero is the Host telling you nothing of
     *  yours would survive, and null is nobody telling you anything.
     *
     *  Never rejects, and never blocks the caller for longer than the one round trip's own deadline.
     *  The Info tab reads it beside `status()` and draws the row without waiting for it. */
    holdings(): Promise<HostHoldings | null>
  }
  /** The agent app workspaces the Host runs (agent workspace design). */
  workspace: {
    list(): Promise<WorkspaceSummary[]>
    /** The mirror's Stop: ends the running script, leaves the app running. */
    stop(sessionId: string): Promise<boolean>
    /** The mirror's Close: kills the app and closes its desktop. */
    close(sessionId: string): Promise<boolean>
    /** The mirror tab's size in CSS pixels, which the Host gives the app's window; null when the tab
     *  closed. False when the Host cannot size app windows (src/core/workspace/size.ts). */
    size(sessionId: string, size: { width: number; height: number } | null): Promise<boolean>
  }
  /** What of this computer needs a person now (IDE-04); `needs:changed` carries every change after. */
  needs: { list(): Promise<NeedItem[]> }
  /** The conversation view's IPC surface (main/conversation.ts). `open` and `more` fail soft: null
   *  means the session has no transcript path yet, or the file could not be read — never an error,
   *  and never a reason to treat a codex session (which never has a transcript path) differently from
   *  a claude one that simply has not written a status line yet. The renderer draws "not available"
   *  for both. New turns after `open` arrive as the 'conversation:append' event, not a return value. */
  conversation: {
    open(sessionId: string): Promise<{ turns: ConvTurn[]; from: number; more: boolean; follow: number } | null>
    /** One window further back than `before` — an earlier `open`/`more` call's own `from`. Never
     *  repeats a turn already returned. */
    more(sessionId: string, before: number): Promise<{ turns: ConvTurn[]; from: number; more: boolean } | null>
    close(sessionId: string): Promise<void>
    /** Stops reading this conversation while its tab is not showing, or reads it again (performance audit R4). What
     *  was written meanwhile arrives in one append on the resume. */
    pause(sessionId: string, paused: boolean): Promise<void>
    /** One session's attention verdict (core/sessions/attention.ts), read once rather than waited for — the
     *  'conversation:attention' event only fires on a change, so a session already `waiting` (or
     *  `working`) when its pane mounts needs this to know that before the first change arrives, if
     *  one ever does. Independent of `open`: a fresh session on a trust prompt is `waiting` while
     *  `open` still answers null. */
    attention(sessionId: string): Promise<Attention>
    /** The tool call this session's CLI is waiting on, read once on mount — the push above fires only on
     *  a change, so a question already up when the pane opens needs this. null when nothing is waiting. */
    pendingPrompt(sessionId: string): Promise<PendingToolPrompt | null>
    /** The model and effort the CLI last reported for this session, or nulls when it has reported
     *  nothing yet. Read rather than pushed: it changes only when a person changes it, which they do
     *  through the CLI's own screen, and there is no event for that. */
    model(sessionId: string): Promise<{
      model: string | null
      effort: string | null
      /** Which CLI this session runs, which decides what a model menu may offer: Claude takes
       *  `/model <alias>` outright, codex only ever opens a picker and reads an argument as a message
       *  to answer. Taken from the session's account, not from what has been read — a codex session
       *  that has not had a turn yet has no model to report, and reading that silence as Claude is how
       *  `/model opus` would get sent to codex, which answers it and charges for the answer.
       *
       *  null when the session's account is gone and neither can be told from the other. Then no menu
       *  is offered at all: a wrong guess here spends someone's tokens. */
      cli: 'claude' | 'codex' | null
    }>
    /** The models this session's CLI offers, as the CLI itself answers it (main/ipc.ts's
     *  `settings.listModels`, same per-account cache). Read here rather than kept as a list in this
     *  repository: the models an account can reach depend on its subscription and its organisation's
     *  policy, which nothing here can see. `error` is set and `models` empty when the CLI would not
     *  say — then the menu offers nothing and the CLI's own screen still does. */
    models(sessionId: string): Promise<ModelListResult>
    /** Save something dropped or pasted into the composer and answer with the path a CLI can read it
     *  at. The pty carries text only, so a path is what an image can be handed over as — and the
     *  composer types it into the message, where it can be seen and edited like any other word.
     *
     *  Saved under the app's own folder, not the project: a picture pasted into a sentence is not a
     *  file someone asked to add to their repository. Rejects an empty payload, one over the cap, and
     *  a session id that is not a uuid (it names the folder). */
    attach(sessionId: string, name: string, mime: string, base64: string): Promise<string>
    /** Project files matching what follows an `@`, best first, already capped. Root-relative with
     *  forward slashes. Empty for a session with no project, or one whose folder cannot be read.
     *  `indexing` is true while the project's first walk is still under way (main/fileIndex.ts
     *  lookup): `paths` is then what it has found so far, and the pane asks again shortly.
     *  `unavailable` (set only when true) means the walk failed or ran out of time, a dead share say:
     *  there is no list to wait for, and the pane stops asking and says so. */
    files(sessionId: string, query: string): Promise<{ paths: string[]; indexing: boolean; unavailable?: true }>
  }
  /** A chat session's own IPC surface, the counterpart of `conversation` above for sessions whose kind
   *  is 'chat'. Every method takes a session id and is a no-op (or null) for an id the chat manager
   *  does not hold, so the renderer never has to check the kind before asking. */
  chat: {
    send(sessionId: string, text: string): Promise<void>
    interrupt(sessionId: string): Promise<void>
    answer(sessionId: string, requestId: string, answer: ChatAnswer): Promise<void>
    setModel(sessionId: string, model: string, effort: string | null): Promise<void>
    setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void>
    /** chat takeover P8: what this session does with a permission prompt nobody answers while a Host
     *  holds it as the writer — hold (the default) or deny after 60 s. `false` for an id the chat
     *  manager does not hold. */
    setUnattendedPermission(sessionId: string, value: UnattendedPermission): Promise<boolean>
    /** The rows the composer's mode menu draws for this session. Empty for a session whose CLI never
     *  answered a list (codex, when `collaborationMode/list` was refused) — the control then has
     *  nothing to open. */
    listPermissionModes(sessionId: string): Promise<PermissionModeChoice[]>
    listModels(sessionId: string): Promise<ModelDescriptor[]>
    /** The `/` rows the session offers; [] when it has none (a Codex chat, an adopted session with no saved list). */
    listCommands(sessionId: string): Promise<SlashRow[]>
    /** The model this session's own settings choose, or null when they choose none.
     *
     *  What the composer names before the first turn. A chat session is launched without `--model`, so
     *  the CLI runs whatever its settings say, and nothing in the handshake reports which model that is
     *  — `system/init` is the first word on it and it arrives with the first turn. Read on mount, the
     *  same moment the model list is. Null for a session that is not a chat session, and for codex,
     *  whose model comes back from the thread instead. */
    configuredModel(sessionId: string): Promise<string | null>
    /** One-shot on mount; null for a session that is not a chat session. */
    state(sessionId: string): Promise<ChatState | null>
    /** design F5: the person confirmed, in the renderer's own dialog, that they want to skip this
     *  folder's toolchain and retry. `true` when the retry actually started (a fresh `SessionInfo`
     *  also arrives as `session:created`, the same way a Host reconnect delivers one); `false` for a
     *  session that is not currently offering the button — unknown id, or its own conditions no
     *  longer hold (a race with a second exit, or a second click). */
    retryWithBypass(sessionId: string): Promise<boolean>
  }
  on<C extends CoreEventChannel>(channel: C, cb: (payload: CoreEvents[C]) => void): () => void
}
