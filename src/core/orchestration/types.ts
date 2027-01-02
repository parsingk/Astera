// Pure data for cross-vendor orchestration. This file imports no values — it can end up in the
// renderer compilation target, so no fs/path dependency may leak in (the same rule as
// providers/meta.ts).
import type { AcpUsage } from '../acp/usage'
import type { Provider } from '../providers/meta'
import type { ScheduleRule } from '../scheduler/rule'
import type { GitHubLifecyclePolicy, RunGitHubState } from '../github/lifecycle'
import type { SandboxKind } from '../types'
import type { AgentLimitChoice } from '../agentTerminals/limitChoice'
import type { RunReport } from '../runReport/types'
import type { ModelBinding } from '../modelProfiles/types'
import type { ModelUsageTotal } from '../modelProfiles/usage'
import type { Hold } from '../remote/limits'

export type TaskStatus = 'pending' | 'ready' | 'dispatched' | 'validating' | 'reviewing' | 'completed' | 'failed' | 'blocked'
export type Outcome = 'succeeded' | 'failed'
/** Observed state of the session a Dispatch owns. outcome_unknown = cannot be proven (section 7 of
 *  the orchestration guide) */
export type WorkerState = 'ready' | 'failed' | 'stopped' | 'outcome_unknown'
export type MessageType =
  | 'status'
  | 'worker_done'
  | 'question'
  | 'escalation'
  | 'heartbeat'
  | 'decision_gate'

/** 한 Run 이 동시에 열어 둘 Dispatch 수의 기본값. 사람이 Run 을 만들 때 바꾼다. */
export const DEFAULT_CONCURRENCY = 3

/** Run 수준 완료 수렴 정책. **있으면 켜진 것이다** — 빈 객체도 켜진 것이고, 비운 칸은 아래 상수를 쓴다
 *  (core/orchestration/convergence.ts 의 policyOf). 없는 Run 은 지금까지의 동작이다: 검증·검토 실패가
 *  failed 가 되고 코디네이터가 --retry-of 로 다시 띄운다. 설계 D12. */
export interface ConvergencePolicy {
  /** repair 를 몇 번까지 여는가. 기본 FAILURE_LIMIT. k 번째 연속 실패가 k ≤ 이 값이면 k 번째 repair 를 열고,
   *  이 값+1 번째 실패가 소진이다(설계 §5.1) */
  maxFixAttempts?: number
  /** 검토 라운드 상한. 기본 MAX_REVIEW_ROUNDS */
  maxReviewRounds?: number
  /** 이 severity 이상이 blocking. 기본 'high' — critical·high 가 막고, 'medium' 으로 낮추면 medium 도 막는다 */
  blockingSeverity?: 'high' | 'medium'
  /** 시간 예산, 분 (명세 §40). 없으면 시간 예산이 없다 — 시도 횟수만이 상한이다.
   *
   *  시계는 이 Task 가 **처음 validating 이 된 때**부터 돈다(`Task.convergenceStartedAt`). Task 를
   *  만든 때가 아닌 이유: 의존 Task 를 기다린 시간이 수렴 예산에 들어가면 안 된다.
   *
   *  넘겨도 **도는 수리를 죽이지 않는다** — 명세 §13 의 "자동 무한 재실행 금지" 는 새로 띄우지
   *  말라는 것이고, 돌고 있는 워커를 끊으면 그 시도의 결과를 잃는다. */
  maxTotalMinutes?: number
}
export const MAX_REVIEW_ROUNDS = 2
/** check 하나의 타임아웃. RunConfig 에 타임아웃 칸이 없어 P0 는 상수다 (설계 §7). 이름이 비슷한
 *  DEFAULT_CHECK_TIMEOUT_MS(아래) 와는 다른 값이다 — 그것은 `check --wait` 롱폴의 5분 마감이고,
 *  이것은 완료 수렴 check 하나가 돌 수 있는 30분 상한이다. */
export const CHECK_TIMEOUT_MS = 30 * 60_000
/** A plugin check that answered `pending` is asked again after this, then twice as long each time up to the next, unless
 *  it said when (PE-B part 2). All its asks in a round share CHECK_TIMEOUT_MS from the first. */
export const CHECK_PENDING_FIRST_WAIT_MS = 10_000
export const CHECK_PENDING_MAX_WAIT_MS = 60_000
/** checkHistory 가 configId 마다 들고 있는 라운드 수의 상한 */
export const HISTORY_MAX = 8

/** One finding of a plugin check (plugin Phase 5 C4), as the Host kept it after its checks and cuts (C5). */
export interface CheckDiagnostic {
  file?: string
  line?: number
  message: string
  /** What the test failed with, as its report has it, at most CHECK_DETAIL_MAX characters. Not part of `message`, which is
   *  what makes a finding the same one in the next round. */
  detail?: string
  severity?: 'error' | 'warning'
}

export const CHECK_DETAIL_MAX = 400

/** How many tests of a check's report came to what; one that broke before it could fail is `failed`. */
export interface CheckTests {
  passed: number
  failed: number
  skipped: number
}

export interface CheckResult {
  /** A run configuration's id, or `plugin:<pluginId>` for a plugin's check (plugin Phase 5 C6) */
  configId: string
  /** RunConfig.name 을 찍어 둔다 — 구성이 뒤에 지워져도 화면과 fix 요청이 이름을 부를 수 있게. A plugin check's is
   *  the plugin's display name */
  name: string
  /** not-run: 앞의 check 가 실패해 돌지 않았다(설계 D9). timed-out: validator 가 두 번 타임아웃을 내면
   *  Gate 로 가므로 판정 함수에는 도달하지 않지만, 화면과 Journal 을 위해 값이 있다. error: a plugin check that
   *  could not be made, twice (plugin Phase 5 C9): no code failure, a question to a person */
  status: 'passed' | 'failed' | 'timed-out' | 'not-run' | 'error'
  exitCode?: number
  /** ANSI 를 벗긴 마지막 4000자. not-run 에는 없다 */
  outputTail?: string
  /** From the test report its configuration names, whether it passed or not. Absent without one this run wrote whole. */
  tests?: CheckTests
  startedAt?: string
  endedAt?: string
  /** 라운드 사이에서 fail→pass→fail 로 흔들렸다(설계 §7). 자동으로 무시되지 않는다 — 표시만이다 */
  unstable?: true
  /** A plugin check's own words (C4): what it found, or why it could not be made */
  summary?: string
  /** A plugin check's findings, at most 20 (C5, 5d); a passed check keeps none */
  diagnostics?: CheckDiagnostic[]
  /** How many findings it gave, when more than `diagnostics` holds (the Host kept 20, or an event left them out) */
  diagnosticsTotal?: number
  /** Where a plugin check's whole report is, http or https (C5) */
  externalUrl?: string
  /** A person let this round go on without this check (C9 `skip-check`); its status is `not-run` */
  skipped?: true
  /** The check ran but could not tell whether this work passes (PE-B part 2): it said so, its result was for another
   *  commit or for a folder holding changes in no commit, or it was still pending when its 30 minutes ran out. Its
   *  status is `error`, so it is put to a person as one that could not be made is, in its own words */
  unknown?: true
  /** The commit a plugin check's result named, as Astera judged it (batch C design §1c), and whether that was another
   *  commit than the Task's folder's, which made the result `unknown` */
  revision?: string
  revisionNotHead?: true
  /** The check ran outside any sandbox although the Task's workers were sandboxed: they were Claude Code on Windows
   *  without its shell route into Codex's sandbox (claude shell sandbox design D5), with only deny rules for its file
   *  tools, so its workers' shells, and with them this check, run as the person (Task K, the person's Q1). Shown beside
   *  the verdict. */
  outsideSandbox?: true
  /** The variables the Credentials list kept from the check's environment, by name, never a value (Task K fix round 2):
   *  the names it took from the environment the check started from, and those it pointed at an empty location. A
   *  failure for one of them (a registry token, a login) reads as that. Absent when it took none. */
  hiddenEnv?: string[]
}

export type ReviewSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info'
export interface ReviewIssue {
  id: string
  severity: ReviewSeverity
  /** 앱이 정책으로 계산한다(convergence.ts 의 isBlocking). 리뷰어가 쓴 값이 아니다 */
  blocking: boolean
  title: string
  description: string
  file?: string
  line?: number
  suggestedFix?: string
}

/** 왜 이 Dispatch 가 열렸는가 — check 가 실패했거나 검토가 blocking 이슈를 냈다 */
export type RepairReason = 'check-failure' | 'review-failure'

/** A finding a person chose for a repair (Phase 3 Part 1): its reference (core/problems/findingRef.ts) and what it says,
 *  as one line; bounded by taskRepair.ts capAsked. */
export interface AskedFinding {
  ref: string
  text: string
}
/** Where a finding a person acted on stands (Phase 3 Part 1b, design §5 Part 1 item 5). A person's repair asks it
 *  (`repair-requested`), the repair ending well waits on the next round (`resolved-pending-verification`), a round that
 *  ran over it without it proves it gone (`verified`, never a person's), one that still has it opens it again (`open`).
 *  `dismissed` is a person's, with a note, and no round moves it. Whether its file changed since is the row's `stale`,
 *  a separate flag. */
export type FindingState = 'open' | 'repair-requested' | 'resolved-pending-verification' | 'verified' | 'dismissed'
/** One change of a finding's state: when, who (a person's act, or `astera` for a change a round or an attempt's end
 *  made), from what (null for the first), to what, the attempt's head then, and a dismissal's note. */
export interface FindingChange {
  at: string
  by: ActorGroup
  from: FindingState | null
  to: FindingState
  revision?: string
  note?: string
}
/** A finding a person acted on, by its reference (core/problems/findingRef.ts) on its Task. `source` is a check's
 *  configuration, the round that can prove it gone; `note` the current dismissal's. */
export interface FindingRecord {
  kind: 'check' | 'review'
  source?: string
  state: FindingState
  note?: string
  history: FindingChange[]
}
/** Where a review finding was made (Phase 3 Part 4): the diff shows it on its line only when the diff is of this head and
 *  the hunk holding its line has this fingerprint; once a later attempt of its Task records another head, it is stale by
 *  revision. */
export interface FindingAnchor {
  /** The review attempt it came from. */
  review: string
  /** The issue that made it (ReviewIssue.id, new every round): a finding is anchored again only when a new round reissued
   *  it (final review I2). */
  issue: string
  /** The head the review began at: that attempt's recorded git.base. */
  head: string
  /** As the issue named it. */
  file: string
  line?: number
  /** core/git/hunks.ts DiffHunk.fingerprint of the hunk holding `line` in the Task's base..head; absent when no
   *  committed hunk holds it. */
  hunk?: string
  at: string
}
/** The anchors a Task keeps, the newest. */
export const TASK_FINDING_ANCHORS_MAX = 100

/** The newest changes a finding keeps, the records a Task keeps (verified ones go first), and a note's length. */
export const FINDING_HISTORY_MAX = 20
export const TASK_FINDING_STATES_MAX = 100
export const FINDING_NOTE_MAX = 300
/** Why a Task does not take a person's repair (taskRepair.ts repairEligibility): `tasks-repair` answers 409 with it as
 *  `reason`, the CLI carries it in `details.reason`, and the app says each in a sentence of its own. */
export type RepairRefusal =
  | 'unknown-task'
  | 'busy'
  | 'run-ended'
  | 'dependents-started'
  | 'folder-gone'
  | 'folder-in-use'
  | 'blocked-by-gate'
  | 'not-repairable'
/** 앱이 특별히 다루는 Gate. exhausted 의 해소는 retry-once / mark-failed 로 갈라지고(server.ts 의
 *  gate-resolve), blocked 는 보통 Gate 처럼 풀린다 — 질문이 왜 막혔는지 말한다 */
export type GateKind = 'convergence-exhausted' | 'convergence-blocked' | 'check-unavailable' | GitHubGateKind

/** The Gates the Host opens for a GitHub lifecycle round (G3b2, design §4.2-4.4, §4.6): each holds the round's wait
 *  (`ciWait`) while a person answers, and its answers act on that round (state.ts answerGitHubGate). */
export const GITHUB_GATE_KINDS = [
  'github-no-ci',
  'github-ci-cap',
  'github-external-head',
  'github-pr-ambiguous',
  'github-pr-closed',
  'github-ci-outside',
  /** The carrier could not take the round to GitHub (no origin, HEAD, a lookup, a record…): retry or mark-failed. */
  'github-carry'
] as const
export type GitHubGateKind = (typeof GITHUB_GATE_KINDS)[number]
export const isGitHubGateKind = (k: string | null | undefined): k is GitHubGateKind =>
  typeof k === 'string' && (GITHUB_GATE_KINDS as readonly string[]).includes(k)

/** worker-start 가 세션을 띄우기 전에 Dispatch 에 적어 두는 자리표시자와 같은 모양(server.ts 의
 *  pendingSessionId). 순수 층은 node:crypto 를 못 쓰므로 newId 의 hex 를 빌린다 — 어떤 세션도 가리키지
 *  않으면 되는 값이다. continuity/events.ts 의 isPlaceholder 가 같은 접두사를 본다. */
export const placeholderSessionId = (): string => `pending:${newId('p').slice(2, 10)}`
export const isPlaceholderSessionId = (id: string): boolean => id.startsWith('pending:')

/** An external review (a third-party agent over ACP) has no terminal session. Its Dispatch carries a made-up
 *  `acp:<8 hex>` sessionId so the one-open-Dispatch-per-session rule still holds. Not a `pending:` placeholder:
 *  `isPlaceholderSessionId` keeps meaning only that. */
export const EXTERNAL_REVIEW_SESSION_PREFIX = 'acp:'
export const isExternalReviewSessionId = (id: string): boolean => id.startsWith(EXTERNAL_REVIEW_SESSION_PREFIX)
/** An external agent's work Dispatch's made-up session id, `acp:work-<8 hex>`, as `external-work-start` makes one. A repair
 *  opened in the pure layer (universal agents Task 17) borrows newId's hex, as placeholderSessionId does. */
export const externalWorkSessionId = (): string => `${EXTERNAL_REVIEW_SESSION_PREFIX}work-${newId('w').slice(2, 10)}`

/** A repository this app has been used in. **The project is a registered thing now, not a path the
 *  app infers every time** (docs/2026-09-21-job-run-split-and-projects-design.md §6): the public CLI
 *  has to name one in a way that survives being typed into a script, and a path is not that.
 *
 *  Registered where the app already decides what the project is — `orch.list` maps the active tab's
 *  folder back to its repository — so the list is the repositories a person has actually opened Jobs
 *  for, and it fills without anyone being asked to add anything. */
export interface Project {
  id: string
  /** The repository root, in the spelling it was registered with. Compared with `isSamePath`, never
   *  with `===`: win32 ignores case and the same root arrives spelled several ways. */
  path: string
  /** What to show. Defaults to the last segment of `path`; kept as a field rather than derived so a
   *  person can change it later without the name moving when a folder does. */
  name: string
  addedAt: string
}

/** The computers a Job's Tasks may run on (several-remotes design §7): this one, and paired remotes with the project each has
 *  for the same repository. Absent on a Job: this computer alone. A person chooses them; the coordinator places within. */
export interface JobComputers {
  here: boolean
  remotes: { runtimeId: string; projectId: string }[]
}

/** Where a Task runs when it is not here: a remote, with that remote's own accounts and run configurations. A kind of
 *  placing of its own, as `externalAgentId` is, so that nothing here looks up an id only the remote knows. */
export interface TaskPlacement {
  runtimeId: string
  accountIds: string[]
  checkIds?: string[]
  review?: true
  /** The accounts' provider, and what the remote, its accounts and its checks are called, by id: shown while it does not answer. */
  provider?: 'claude' | 'codex'
  names?: Record<string, string>
  by: 'person' | 'agent'
}

/** On the small Job another computer had made here: its work order's key, that computer's name, the commit it starts from. */
export interface PlacedMark {
  key: string
  from: string
  base: string
}

/** What a remote says of one work order. `blocked`: its worker's screen waits for a person. */
export type PlacementState =
  | { at: 'held'; hold: Hold }
  | { at: 'working'; blocked?: true }
  | { at: 'checking'; done: number; of: number }
  | { at: 'repairing'; n: number; of: number }
  | { at: 'reviewing' }
  | { at: 'limit'; until?: string }
  | { at: 'question'; questionId: string; text: string; options?: string[]; kind?: GateKind; who: 'person' | 'coordinator' }
  | { at: 'done'; outcome: Outcome; evidence: PlacementEvidence }
  | { at: 'stopped'; by: string }
  | { at: 'gone' }

export const EVIDENCE_ISSUES_MAX = 20
/** What a remote answers of finished work, kept with the attempt here (RemoteWork has the computer's name). The ids are the
 *  remote's. `sharedCommit`: one both repositories had before anything was sent, which is what makes them the same one. */
export interface PlacementEvidence {
  runtimeId: string
  projectId: string
  jobId: string
  runId: string
  taskId: string
  revision: number
  sharedCommit?: string
  base: string
  head: string
  /** Of the bundle its new commits came in, and how many they were, counted here; absent when it made none. */
  bundleSha256?: string
  commits?: number
  /** The worker's own words. */
  report?: string
  changedPaths: string[]
  checks: Pick<CheckResult, 'configId' | 'name' | 'status' | 'exitCode' | 'outputTail' | 'unstable' | 'tests' | 'diagnostics' | 'diagnosticsTotal'>[]
  /** `issues`: what the last review found, at most EVIDENCE_ISSUES_MAX. `rounds`: how many reviews it took. */
  review?: {
    reviewer: string
    verdict: 'accepted' | 'rejected'
    blocking: number
    rounds?: number
    issues?: ReviewIssue[]
    /** As the review Dispatch there has them: whether the reviewer was the worker's own agent, and how independent it was. */
    sameAgent?: boolean
    independence?: ReviewIndependence
  }
  /** How often the work was repaired there, by what asked for it; absent when it never was. */
  repairs?: { check: number; review: number }
  startedAt: string
  finishedAt: string
  limitations: string[]
}

/** On a Dispatch: this attempt runs on a remote. Its `cwd` is the Run's root and nobody works there for it; its `sessionId` is
 *  `remote:` and random digits, not the key. The phase is written before the first call it needs, so a Host that comes back goes
 *  on from it. */
export interface RemoteWork {
  /** `plc_` and 32 hex: the remote's name for this work, and what makes a result this attempt's and no other's. */
  key: string
  runtimeId: string
  /** The remote's name when it was placed, for a record that outlives the pairing. */
  computer: string
  base: string
  phase: 'sending' | 'placed' | 'fetching'
  jobId?: string
  runId?: string
  taskId?: string
  /** The remote session that works on it, to open. Not this Dispatch's own `sessionId`. */
  sessionId?: string
  state?: PlacementState
  /** Set while the remote does not answer: when it last did. `lostWhy` for a cause that will not mend itself. */
  lostAt?: string
  lostWhy?: string
  /** One commit the remote had before anything was sent, for the evidence. */
  sharedCommit?: string
  /** How many commits were sent; absent when it had them all. */
  sentCommits?: number
  /** Each time it stopped answering and when it did again, the last BREAKS_KEPT, for the timeline. */
  breaks?: { at: string; backAt?: string }[]
  /** How many older ones it no longer keeps. */
  breaksDropped?: number
  result?: PlacementEvidence
  /** What the remote said came of it, kept with `result` until the attempt's own outcome says it. */
  outcome?: Outcome
  /** The branch of this repository its result is on. */
  branch?: string
}
export const BREAKS_KEPT = 20
export const REMOTE_SESSION_PREFIX = 'remote:'

/** 계획. **무엇을 시킬 것인가이고, 그것이 실제로 돈 기록은 JobRun 이다**
 *  (docs/2026-09-21-job-run-split-and-projects-design.md §4).
 *
 *  두 층은 예약 Job 에 이미 있었다 — 예약이 걸린 Run 이 템플릿이고 발화마다 자식 Run 이 생겼다.
 *  이름이 없어서 셋(템플릿·회차·보통 Run)이 한 배열에 섞였고, `--run` 없는 task-create 가 템플릿에
 *  떨어져 모든 회차로 복사되는 일이 실제로 있었다. 이제 배열이 둘이라 그 코드를 쓸 수 없다. */
export interface Job {
  id: string
  objective: string
  cwd: string
  /** The project this Job belongs to. **Authoritative when present**; `runsForProject` falls back to
   *  deriving it from `cwd` for every Job made before this field existed. That fallback is a read
   *  path for old rows only — nothing is created without this field, so the two never compete as
   *  sources of truth (the `accountId` migration in store.ts records what happens when they do). */
  projectId?: string
  createdAt: string
  /** 동시에 열어 둘 Dispatch 수. 없으면 DEFAULT_CONCURRENCY. */
  concurrency?: number
  /** 이 Run 을 관리할 **코디네이터 세션**을 띄울 계정. 하나다.
   *
   *  **워커 계정과 층이 다르다.** 워커 계정은 Task 가 정하고(`Task.accountIds`), 이것은 그
   *  Task 들을 돌리는 세션의 것이다.
   *
   *  **Task 처럼 목록이 아닌 이유.** 목록은 "한도에 걸렸을 때 갈아탈 순서" 를 뜻하고, 그 값이
   *  있으면 롤링이 계정을 갈아타며 세션을 새로 띄운다. 관리자에게 그것을 주지 않기로 했다 —
   *  계정이 하나면 롤링은 갈아타지 않고 리셋까지 기다린 뒤 **같은 세션에서** 이어간다
   *  (RollCycle.onLimit 은 계정 수가 1이면 언제나 대기를 낸다). 관리 중이던 Run 의 맥락을 잃지
   *  않는 쪽이 이 자리에서는 더 중요하다.
   *
   *  **없으면 코디네이터 없이 앱이 돌린다.** 사이드바는 더 이상 그 상태를 만들지 않지만, 이 칸이
   *  생기기 전에 만든 Run 과 CLI 로 만든 Run 이 그 갈래다 — UI 가 만들지 못하는 것과 코드가 다루지
   *  못하는 것은 다르다. 그때 워커의 질문을 풀어 주는 것은 앱의 그물이다(inbox.ts). */
  coordinatorAccountId?: string
  /** A registered agent's `ext_` id that Astera starts as this Job's coordinator, in a terminal session (Antigravity,
   *  OpenCode). Exclusive with `coordinatorAccountId` (createJob refuses both). Ask it through `appCoordinatorOf`. */
  coordinatorAgentId?: string
  /** The one Claude/Codex account an agent coordinator may start work on. Only with `coordinatorAgentId`. */
  workerAccountId?: string
  /** The registered agent coordinates from a chat session (an ACP chat the Host opens with the chat brief), not a terminal
   *  (absent: a terminal, as before). Only with `coordinatorAgentId`. */
  coordinatorAgentKind?: 'chat'
  /** The person's limit auto-resume choice for an Antigravity coordinator: its terminal is started with it, on every Run.
   *  Only with `coordinatorAgentId`. */
  coordinatorLimitResume?: AgentLimitChoice
  /** The agent profile this Job runs as (Agent Profiles design §6), its real id: only the default of its Tasks. It never
   *  picks the coordinator account, and the coordinator starts without it (Astera's own role). */
  agentProfileId?: string
  /** The model profile its OpenCode Tasks run on by default (model profiles design 3.7), its id: a Task made for an
   *  OpenCode external agent with no profile of its own takes it when it is made (command.ts newTaskTarget). */
  modelProfileId?: string
  /** Made by a session that runs in its CLI's sandbox (final fix pass, C3): its coordinator and every worker of its
   *  Tasks start in the sandbox too, whatever profile they name (state.ts workSandboxed). */
  sandboxed?: true
  /** 앱이 이 Job 을 스스로 돌리는가. **UI 가 만든 Job 에만 참이다** — 코디네이터가 만든 Job 을
   *  앱이 함께 돌리면 둘이 같은 ready Task 를 두고 경합하고, 진 쪽(대개 코디네이터)의
   *  worker-start 가 `dispatch already open` 을 받는다. 코디네이터 LLM 에게는 자기 명령이 이유
   *  없이 실패하기 시작하는 일이고, 그것을 어떻게 다룰지는 우리가 통제할 수 없다.
   *
   *  **회차가 아니라 계획의 칸이다** — "누가 이 계획을 운전하는가" 는 회차마다 달라지지 않는다.
   *  예전에는 회차마다 복사됐다(spawnScheduledRun 이 `autoDispatch: true` 를 찍었다). */
  autoDispatch?: boolean
  /** 발화 시각마다 이 Job 의 한 회차를 돌리는 규칙. **있으면 이 Job 은 예약이다** — 계획 자체는
   *  한 번도 돌지 않고 발화마다 회차를 하나 만든다. 세션 예약의 ScheduleConfig 가 아니라 그 규칙
   *  부분만인 이유: ScheduleConfig 는 command 를 필수로 요구하는데(isValidScheduleConfig) Job 에는
   *  타이핑할 명령이 없다 — Task 가 곧 일이다. */
  schedule?: ScheduleRule
  /** 이 Job 이 지금까지 만든 회차의 수. **번호를 여기서 뽑는다.**
   *
   *  회차 개수로 세지 않는 이유가 이 필드의 존재 이유다 — 회차 기록은 사람이 지우고 30일 TTL 도
   *  지우므로(store.ts), 개수로 세면 "N회차"가 뒤로 간다. 실제로 그렇게 보고됐다.
   *  없으면 0 으로 읽는다(이 필드가 생기기 전에 만들어진 Job). */
  fireCount?: number
  /** 사람이 아직 '실행' 을 누르지 않았다. **있으면 이 Job 은 아무것도 시작하지 않는다.**
   *
   *  **회차가 0개인 것으로는 대신할 수 없다.** 보통 Job 이라면 그것으로 충분하지만, 예약 Job 의
   *  회차는 발화가 만드는 것이라 "아직 회차가 없다" 와 "아직 무장하지 않았다" 가 같은 말이 아니다.
   *  무장하지 않은 채로 두는 것이 요점이다 — 여기서 무장해 두면 사람이 Task 를 짜는 동안 지나간
   *  시각이 그대로 첫 발화가 되어, 버튼을 누르는 순간 이미 밀린 회차가 돈다.
   *
   *  **paused 와 다른 칸인 이유.** 둘 다 "돌지 않는다" 를 만들지만 사람에게는 다른 상황이고 다른
   *  버튼이다: 이것은 "아직 시작하지 않았다"(초안이고 '실행' 이 한 번 걷는다), paused 는 "돌던 것을
   *  세워 뒀다"('⏸' 와 '▶' 가 오간다). 한 칸으로 겸하게 했더니 세운 뒤에 '실행' 버튼과 '▶' 가
   *  **같은 일을 하는 두 버튼**으로 나란히 떴다. */
  pendingStart?: boolean
  /** 사람이 이 예약을 세워 뒀다. **있으면 발화하지 않는다.**
   *
   *  돌던 회차를 함께 세우는 것은 JobRun.paused 다 — 세우는 순간 그 Job 의 회차 전부에 붙는다.
   *  이 칸 하나로 겸할 수 없는 이유는 그쪽 주석에 있다. */
  paused?: boolean
  /** Who made this Job (remote governance design §8.1), stamped by run-create: a remote controller from the caller's
   *  principal, or `{ here: true }` for any caller on this computer (the app, a shell, an agent session, the Host;
   *  ruling R18-1). Absent only on a Job made before this field existed: nothing guesses one afterwards (§8.4), and the
   *  revoke counts those as having no maker on record. The `?: undefined` keys let a reader ask `createdBy?.clientId`
   *  without narrowing first. */
  createdBy?:
    | { kind: 'controller'; clientId: string; name: string; here?: undefined }
    | { here: true; kind?: undefined; clientId?: undefined; name?: undefined }
  /** Why `paused` is set when it was not a person (§8.2): the pairing of the controller that made it was revoked. A
   *  controller or an agent may not resume or run it while this stands; a person on this computer may, and the resume
   *  drops it with `paused` (resumeSchedule). */
  pausedBy?: { reason: 'controller-revoked'; clientId: string; name: string; at: string }
  /** 완료 수렴 정책. 있으면 이 Job 의 검증·검토 실패는 앱이 repair 로 되돌린다(설계 D2·D12) */
  convergence?: ConvergencePolicy
  /** Where the Job came from: a job source and its item (plugin Phase 4 J15). Set only by the Host, when it makes the
   *  Job from that item (`jobs-create-from-source`); no caller of `jobs-create` can give it. */
  source?: JobSourceRef
  /** The GitHub lifecycle (design 2026-10-17 L2, L10): present = the Job's consent to push, open a PR and rerun CI on
   *  its Runs' branches, with the policy written once when the Job was made. */
  github?: GitHubLifecyclePolicy
  /** Where its Tasks may run; absent: on this computer alone. */
  computers?: JobComputers
  /** Another computer handed it here, as the one Task it is made of. */
  placed?: PlacedMark
}

/** A job source's item a Job was made from: the source (a plugin's id, or `github`), the item's id there, how a person
 *  names it (`Linear ENG-123`), and where to open it. */
export interface JobSourceRef {
  id: string
  itemId: string
  label: string
  /** The ticket's title, to name the Job by where it is shown (plugin 4d): the first line of the context's objective,
   *  at most 300 characters. Someone else's text, so it never goes into the objective's own first line (J14). Absent on
   *  a Job made before 4d. */
  title?: string
  url?: string
  /** A GitHub issue's body hash and update time when the Job was made (GitHub lifecycle §6): the watch compares them,
   *  and an edit after the Job started is shown, never folded into the objective. */
  capturedBodyHash?: string
  capturedUpdatedAt?: string
}

/** 한 번의 실행. **계획이 실제로 돈 기록이고, 계획 자체는 Job 이다.**
 *
 *  **id 는 옛 Run 의 것을 그대로 물려받는다** — Task.runId, 그 아래 Dispatch, 저널에 이미 적힌
 *  runId 가 전부 이것을 가리키고 있었다. 새 id 를 받는 것은 Job 쪽이다(설계 §5). */
/** A commit range: `base` is where the work started (set once), `head` where it stands (moves with it). Absent fields
 *  were not recorded yet, or the work predates Phase 10. */
export interface GitRange {
  base?: string
  head?: string
}

/** One external agent's usage over a Run (universal agents Task 21c), on one model (model profiles design 3.9): one row per
 *  agent, model provider, model, model profile and runtime. `attempts` is how many of its attempts reported any, `tokens`
 *  the sum of the token counts it sent and `costs` the sum of its cost, one entry per currency it named. An attempt with no
 *  binding is the `unknown` provider's row. A row stored before model profiles has only the old fields, and reads as that
 *  key (modelProfiles/usage.ts modelUsageRowsOf). */
export type ExternalUsageTotal = ModelUsageTotal

export interface JobRun {
  id: string
  jobId: string
  /** 몇 번째 회차인가. **1 부터.** 만드는 순간 Job.fireCount 에서 찍어 두므로 앞 회차를 지워도
   *  남은 번호가 바뀌지 않는다. */
  ordinal: number
  createdAt: string
  /** The usage of external agents' attempts whose Dispatch was removed (a review that failed into a question): folded in here
   *  so `runs get` still counts them (`carryExternalUsage`). Hidden from every public view but `externalUsage`; never account tokens. */
  externalUsageCarried?: ExternalUsageTotal[]
  /** 지금 이 회차를 관리하고 있는 세션 — **Astera 가 띄운 코디네이터다.** 깨우기와 안전망이 이 칸의
   *  유무로 판단하고, 안전망은 밖에서 모는 세션(`externalCoordinatorSessionId`)도 함께 본다.
   *  세션이 사라지면 배선이 이 칸을 지운다.
   *
   *  **사라진 코디네이터를 앱이 다시 띄우지는 않는다.** 탭을 닫는 것은 사람의 결정이고, 곧바로
   *  다시 열면 그 결정을 무시하는 것이다 — 크래시와 구별할 방법도 없다(`kill` 은 표시를 남기지
   *  않는다). 대신 사이드바의 Job 줄에 다시 띄우는 버튼이 나온다(JobRow.coordinatorMissing).
   *  그동안 워커의 질문은 앱의 그물이 풀어 준다(inbox.ts). */
  coordinatorSessionId?: string
  /** The coordinator named by `coordinatorSessionId` is stopped at a usage limit (S6 limits D1).
   *  `since` is when the roll tap first heard the stop; `resetsAt` is the reset it waits for, absent
   *  while the stop is a switch to another account (no reset to wait for).
   *
   *  **It lives on the slot because a coordinator has no Dispatch**, which is where a worker's stop is
   *  recorded (`Dispatch.resumes`). It follows the slot: `rekeyCoordinator` carries it, `attachCoordinator`
   *  starts without it and `detachCoordinator` drops it. The roll tap clears it on every resume or leave
   *  path (exec/rollTap.ts), and `runs wait` reads it (command.ts, limitedUntil). */
  coordinatorStop?: { since: string; resetsAt?: string }
  /** The chat coordinator Astera started ended its first turn without one Astera tool call (ISO time). A warning only: the
   *  chat goes on and the Run is not failed. Dropped with the slot (`attachCoordinator`, `detachCoordinator`). */
  coordinatorNoToolsAt?: string
  /** A coordinator start for this Run is in flight since this time (Task 1 fix round 1, I1). **In the
   *  state, not in a process's memory**, because the two starters are two processes: a fire in the
   *  driving Host, and the ▶ on a Run row in the app, which runs the app's own `run-start`. Committed
   *  before the start (in the very commit that makes the Run, for a fire) and dropped by the attach or
   *  by the failure. While it holds, `run-start --run` does nothing, the view shows no ▶, and the Run
   *  counts as running. **Read through `coordinatorStarting`**, which ignores a mark older than
   *  `COORDINATOR_START_WINDOW_MS`: a process that died mid-start must not pin it. */
  coordinatorStartingAt?: string
  /** A stop of the coordinator this slot names was decided at this time and is not confirmed yet
   *  (limits pass L1). `retireCoordinator` (command.ts) writes it after it asks the session to stop,
   *  whether the stop went through, failed or threw, and **keeps the slot**: only the exit release
   *  (`coordinatorReleaseOf`, and the boot sweep) empties it, once the session is really gone, and
   *  `detachCoordinator` drops this mark with it. While it holds, the driving loop sends
   *  `run-coordinator-stop` again after a backoff (dispatchLoop.ts), so a stop that did not land is
   *  retried rather than remembered as done. A new coordinator (`attachCoordinator`) starts without it;
   *  a roll's rekey carries it, since the stop is meant for whatever session the slot follows. */
  coordinatorStopPending?: string
  /** The session that drives this Run from outside: it made the Run with `run-create` (with no coordinator account),
   *  or took it over with `check --run`, and Astera neither started nor owns it (2026-10-13, spec E1). **Only the inbox net reads it**
   *  (`unattendedQuestions`, inbox.ts): while that session is alive, a worker's question is left to it. Nothing stops,
   *  nudges or types into the session through this field, and nothing empties it when the session ends: whether it
   *  lives is asked when a question is judged, because a chat session's end never reaches the orchestration (E4). A
   *  roll moves it (`rekeyExternalCoordinator`). */
  externalCoordinatorSessionId?: string
  /** When this Run's outcome became final, as the Host committed it (observe deferred minor b). **Stamped, not derived**:
   *  the outcome is derived from the Tasks (`outcomeOf`) and no Task keeps when its status changed, so the last Task's
   *  `updatedAt` stood in for it, and any later edit of a Task (its title) moved it. The Host stamps it at both of its
   *  commit points, on the commit that finishes the Run, keeps it through later commits and drops it on one that sets
   *  the Run running again (`stampRunEnds`, runRecord.ts). What a coordinator spent and did for a finished Run is
   *  bounded by it (`runEndOf`, running.ts). Absent on a Run that runs, and on one that finished before it was kept.
   *  Kept back from the public surface. */
  endedAt?: string
  /** The Host's snapshot of how this Run got to its outcome, built inside the commit that finished it (run report design
   *  C9, `stampRunReports`), kept through later commits and dropped on the commit that sets the Run running again. Absent
   *  on a Run that runs and on one that finished before reports. Kept back from the public surface. */
  report?: RunReport
  /** When `run-merge` last merged this Run's worktrees into its project folder (universal agents Task 12): its work has
   *  moved on, so a completed Task of it is not revised (`tasks revise`). Stamped only when something was merged. Kept
   *  back from the public surface. */
  mergedAt?: string
  /** 이 회차의 워커들이 일하는 워크트리. **없으면 아직 만들어지지 않았다** — 첫 워커를 띄우기
   *  직전에 만들고 기록한다: 예약의 게으른 포크는 배선이 `run-worktree-set` 으로(src/main/ipc.ts),
   *  코디네이터가 있는 Job 의 첫 실행은 command.ts 가 직접(Host 도 만든다, Host S3).
   *
   *  **Job.cwd 를 덮어쓰지 않고 따로 두는 이유가 이 칸의 존재 이유다.** `cwd` 는 어느 프로젝트의
   *  것인가를 정하고(runsForProject → repoPathOf, view.ts), 그 판정은 워크트리 레지스트리 항목이
   *  살아 있을 때만 워크트리를 저장소로 되돌린다. 회차의 워크트리를 걷으면 그 항목이 사라지므로,
   *  `cwd` 가 워크트리였다면 그 회차가 프로젝트 목록에서 사라진다 — 지울 문까지 함께. 그래서
   *  `cwd` 는 "속한 프로젝트이자 최종 병합 대상", 이 칸은 "일하는 자리" 다.
   *  둘을 함께 읽는 자리는 runRootOf(integrate.ts) 하나다. */
  worktree?: string
  /** The git range this Run worked over (remote runtime design Phase 10): its base when it began and its head as it
   *  moved, recorded by the Host, so its changed files and diffs outlive a reaped worktree. */
  git?: GitRange
  /** What the Host last read of this Run's pull request and CI (GitHub lifecycle). Written by the Host's
   *  `runs-github-record` and, for merge-ready, by the lifecycle review's verdict (G5b); kept back from the public
   *  surface, whose `github` field is derived from it (runView). */
  githubState?: RunGitHubState
  /** 예약을 세울 때 이 회차도 함께 멈췄다.
   *
   *  **Job.paused 하나로 겸할 수 없다.** Dispatch 를 닫는 것만으로는 회차가 멈추지 않는다 — 닫힌
   *  자리에 그 회차의 다음 ready Task 가 곧바로 뜬다. 재개는 Job 의 것만 걷으므로 멈춘 회차는
   *  이어지지 않는다. */
  paused?: boolean
  /** The app (or the Host) places this Run's Tasks itself, although its Job has no `autoDispatch`.
   *  **Only a Run of a scheduled Job with no coordinator account has it**, stamped by `startJobRun`
   *  as the Run is made (U1: a fire behaves like `jobs run`, which a Job without a coordinator account
   *  has placed automatically). Read through `placedByApp` (state.ts), never on its own.
   *
   *  **Why the Run, when `Job.autoDispatch` says the plan's field is the Job's.** Two reasons, both
   *  about what is already on disk (R2). A scheduled Job never carried `autoDispatch` (run-create
   *  withheld it), so a rule that needs the Job's field needs a migration. And a rule derived from
   *  the Job alone (`schedule` and no coordinator account) would reach back to every Run those Jobs
   *  fired before this field existed: their Tasks sat `ready` with nobody placing them, and they would
   *  all start at once on the first pass after an upgrade. Deciding at the fire and stamping the Run
   *  places only what fires from now on. Before the Job/Run split every fired Run carried the same
   *  flag (`spawnScheduledRun`), so this is the old shape back, for this one case. */
  autoDispatch?: boolean
}

/** The commit a folder is at, and whether it holds nothing outside it; null when git could not say. */
export interface FolderState {
  head: string
  clean: boolean | null
}

export interface Task {
  id: string
  /** 이 Task 가 어느 회차의 것인가. **정의 Task 에는 없다** — 그쪽은 jobId 를 든다. 둘 중 하나만
   *  있다(설계 §4.1). */
  runId?: string
  /** 이 Task 가 어느 Job 의 정의인가. **회차에 속한 Task 에는 없다.** 정의는 배치되지 않는다 —
   *  회차가 시작될 때 베껴질 뿐이다. */
  jobId?: string
  title: string
  spec: string
  deps: string[]
  parentId?: string
  status: TaskStatus
  result?: string
  filesModified?: string[]
  /** 이 Task 의 워커를 띄울 계정들, **순서대로**.
   *
   *  **이 목록이 provider 의 유일한 출처다.** 예전에는 Run 이 provider 를 들고 있었고(`Run.provider`)
   *  이 칸은 비워 둘 수 있었다 — 비면 그 provider 의 기본 계정으로 갔다. 이제 Run 은 provider 를
   *  모르므로, 계정이 없으면 **어느 CLI 로 띄울지 알 방법이 없다.** 그래서 자동 디스패치는 계정 없는
   *  Task 를 고르지 않고(schedule.ts 의 slotsToFill), 만드는 두 자리가 모두 계정을 요구한다
   *  (server.ts 의 task-create, NewTaskModal).
   *
   *  **그래도 optional 인 이유:** orchestration.json 은 프로세스보다 오래 살고 Run 은 30일 남는다.
   *  이 규칙 전에 만들어진 Task 와 손으로 고친 파일에는 이 칸이 없다. 그런 Task 는 조용히 멈추는
   *  대신 디스패치 시점에 Gate 를 연다 — 사람이 계정을 넣으면 곧바로 돈다.
   *
   *  **목록 안의 계정은 서로 같은 provider 여야 한다.** 섞이면 첫 계정으로 띄운 CLI 가 한도에 걸렸을
   *  때 다른 CLI 계정으로 갈아타려 하고, 그것은 갈아타기가 아니라 다른 프로그램을 띄우는 일이다.
   *  task-create 가 그 목록을 거절하고, UI 는 첫 계정이 고른 provider 로 이후 칸을 좁힌다.
   *
   *  첫 계정으로 띄우고, 나머지는 **한도에 걸렸을 때 갈아탈 순서**다 — 배선이 이 목록을 그대로
   *  세션의 롤링 체인(rollAccountIds)으로 넘긴다. 계정이 하나면 갈아탈 곳이 없어 리셋까지 기다린다
   *  (RollCycle.onLimit 은 계정 수가 1이면 언제나 대기를 낸다).
   *
   *  못 쓰는 지정이 실제로 도달했을 때 무엇을 하는지는 accountToDispatchOn
   *  (core/accounts/dispatchAccount.ts)이 정한다 — **첫 계정**을 못 쓰면 뒤 계정을 올려세우지 않고
   *  그대로 실패해 Gate 를 열고, 첫 계정을 쓸 수 있으면 **뒤 계정** 중 못 쓰는 것만 순서를 지키며
   *  제자리에서 빠진다. */
  accountIds?: string[]
  /** Phase 5 A1: the external agent (an ACP agent registered in Settings, Agents, `ext_<8 hex>`) that works this Task
   *  instead of accounts. A Task names one or the other; it is placed by the dispatch loop like any Task. */
  externalAgentId?: string
  /** It runs on a remote; `accountIds`, `externalAgentId`, the checks and `reviewRequested` are then absent. */
  placement?: TaskPlacement
  /** What a person or agent asked this Task to satisfy: at most 20 criteria of at most 500 characters. */
  acceptanceCriteria?: string[]
  /** Who handed this Task to its agent: `by` is the caller's session id or `'person'`; `key` is the caller's
   *  idempotency key, kept back from the public DTO. */
  delegation?: { by: string; key?: string; at: string }
  /** The revision the Task is on; absent means 1 (`revisionOf`). */
  revision?: number
  /** Each ask for a revision (revision 2 and up), with who asked and when. `key` is the caller's idempotency key
   *  (universal agents Task 12, `tasks revise --key`), kept back from the public DTO as delegation's is. */
  revisionRequests?: { revision: number; instruction: string; by: string; at: string; key?: string }[]
  /** The Host placed this Task itself (not the app); kept back from the public DTO (TASK_HIDDEN). */
  hostPlaced?: true
  /** Who reviews this Task: one agent, or the accounts to pick from. An OpenCode agent may review on a model profile
   *  (model profiles design 3.7), its id, read at each review's start (exec/externalReview.ts). */
  reviewer?: { agentId: string; modelProfileId?: string } | { accountIds: string[] }
  /** The Task was cancelled (`tasks cancel`, universal agents Task 14): by whom (a session id or `'person'`), when, why,
   *  and whether its stop was confirmed: true only once the end of every process the cancel stopped was seen
   *  (Dispatch.exitObserved), or at once when nothing of it was running. Dropped when the Task leaves `failed` in any way
   *  (state.ts leavingEnd): a Task set going again is no longer cancelled. */
  cancelled?: { by: string; at: string; reason?: string; confirmed: boolean }
  /** Review Dispatches of this Task removed while the process behind each may still be running (universal agents Task 14,
   *  fix round 3): a failed external review's, removed as its Gate opens before its end was seen (reviewGate.gateDispatch),
   *  and an open review a review start's Gate removed with a session or an external run behind it (reviewGate.gate). Each
   *  is dropped once that process is seen to end, as Dispatch.exitObserved is marked (cancelTask.ts observeStopEnd):
   *  handleExit for `sessionId`, the external review's run for `dispatchId`. A cancel of the Task is not confirmed while
   *  any is listed. The Host's own record: kept back from the public DTO (TASK_HIDDEN). */
  reviewEndsUnseen?: { dispatchId: string; sessionId?: string }[]
  /** The outcomes of this delegated Task its Run's inbox was told (universal agents Task 15, inbox.ts
   *  stampResultMessages), each `<revision>:<outcome>` (resultKeyOf): kept so a repeated save, a reload or a Host restart
   *  never tells one twice. The Host's own record: kept back from the public DTO (TASK_HIDDEN). */
  resultsDelivered?: string[]
  /** The agent profile this Task's workers run as (Agent Profiles design §6), its real id. When the Task was made from
   *  it alone, `accountIds` were copied from it then and stay fixed; the profile decides MCP and permission at each
   *  spawn, and one deleted since falls back to implicit there. */
  agentProfileId?: string
  /** The model profile its OpenCode external agent runs on (model profiles design 3.7), its id: named when it was made,
   *  or its Job's then. Read at each attempt's start (exec/externalWork.ts), so an attempt after the profile changed runs
   *  on it as it is then; one archived or deleted since fails the attempt, never runs it without the profile. */
  modelProfileId?: string
  /** Added by a session that runs in its CLI's sandbox (final fix pass, C3): its workers start in the sandbox too,
   *  whatever profile they name, in whichever Job it is (state.ts workSandboxed). Kept by a run's copy. */
  sandboxed?: true
  /** 이 Task 를 완료로 판정할 실행 구성의 id. 없으면 worker_done 을 그대로 믿는다 —
   *  "문서를 고친다" 같은 Task 에 빌드를 거는 것은 틀린 판정이므로 검증 없음이 기본이다. */
  validateConfigId?: string
  /** 순서대로 도는 check 들 — 각각 RunConfig id 다. **validateConfigId 는 이 칸이 생기기 전의 Task 를
   *  읽을 때만 쓴다**(convergence.ts 의 checkConfigIdsOf 가 둘을 합친다); 새 Task 는 이 칸에 쓴다 */
  validateConfigIds?: string[]
  /** 마지막 검증 라운드의 check 별 결과. 라운드마다 덮어쓴다 — 이력은 Journal 과 status 메시지에 */
  checks?: CheckResult[]
  /** What the folder was at when `checks` were judged; absent when git could not say. Kept back from the public DTO
   *  (TASK_HIDDEN): `tasks result` says the commit, and whether the code went on since (checkedCommit.ts). */
  checked?: FolderState
  /** Its checks run once more, at a person's word (`tasks recheck`, recheck.ts), since `at`, which names the round. The
   *  status and the results stay as they are until it ends; whatever sets the Task going takes this off (leavingEnd). */
  recheck?: { at: string }
  /** Why the last recheck could not be made, one line; the results are still the ones before it. Until the next one. */
  recheckFailed?: string
  /** configId → 라운드별 판정. unstable 판정의 근거(convergence.ts 의 unstableChecks) */
  checkHistory?: Record<string, ('passed' | 'failed')[]>
  /** A round a person let go on past a check that could not be made (plugin Phase 5 C9 `skip-check`): the attempt whose
   *  work it checks, the results it had, the skipped one last, and the checks still to run. startValidation reads it
   *  through `liveCheckResume`, which holds it to that attempt; the round's verdict clears it, and so does any move out
   *  of `validating` (5a final review C1): the skip is for that round of that work, never for new work. */
  checkResume?: { dispatchId: string; done: CheckResult[]; rest: string[] }
  /** The failed checks of the last round that failed, as `failureSummary` words them. `checks` is
   *  overwritten each round, so this is what still says why a repair ran after the recheck passed. */
  lastFailure?: string
  /** 마지막 검토의 이슈 전부, blocking 여부 포함 */
  reviewIssues?: ReviewIssue[]
  /** 사람이 손댄 발견(수리 요청·무시)의 상태와 기록, 발견 참조별(Phase 3 Part 1b). 자동 변화는 Host 커밋 스탬프
   *  (core/problems/findingStates.ts stampFindings) 가 만든다. 앱이 몰아가는 장부라 공개 DTO 에는 없다(TASK_HIDDEN) */
  findingStates?: Record<string, FindingRecord>
  /** Where each review finding was made (Phase 3 Part 4), by finding reference: the head its review began at and the
   *  hunk holding its line. Recorded by the Host alone (`tasks-anchors-record`, host/findingAnchors.ts); kept back from
   *  the public DTO (TASK_HIDDEN). */
  findingAnchors?: Record<string, FindingAnchor>
  /** The last review that gave a verdict ran with Claude Code's file-tool protection only (Task K fix round 1): its work was
   *  sandboxed, and Claude Code on Windows without its shell route into Codex's sandbox has none, so its reviewer started
   *  with the deny rules only (E2), its shell unrestricted. Shown beside the review, as a check's `outsideSandbox` is. */
  reviewFileToolsOnly?: true
  /** 이 Task 가 처음 validating 이 될 때 찍은 완료 정책의 지문(설계 G3, 명세 §37).
   *  `completionPolicyHash` 의 값이다 — 해시가 아니라 읽을 수 있는 정규 문자열이다. */
  policySnapshot?: { key: string; capturedAt: string }
  /** 그 지문이 라운드 사이에 달라졌다(명세 §36). **막지 않고 표시한다** — 사람이 검사를 정당하게
   *  고쳤을 수 있고, 판정은 리뷰어와 사람의 몫이다(§38 이 의심 파일에 대해 하는 것과 같다).
   *  한 번 참이면 그 Task 가 끝날 때까지 참이다: 되돌려 놓아도 "그 사이에 바뀌어 있었다" 는 사실은
   *  남는다. */
  policyChanged?: true
  /** 완료 정책을 만족하지 않은 채 사람이 완료로 옮겼다 (설계 G4, 명세 §30). 이유는 사람이 적은 것
   *  그대로다 — 저널의 TASK_COMPLETED_WITH_OVERRIDE 가 이 칸을 읽는다. */
  completionOverride?: { reason: string; at: string }
  /** Who forced it (`completionOverride`): a person, the coordinator, Astera itself, or a caller the Host cannot tell.
   *  Stamped by the Host's commit path (`stampActedBy`); the journal holds the full actor. */
  completionOverrideBy?: ActorGroup
  /** 이 Task 가 **처음 validating 이 된** 때 — 시간 예산의 시계(ConvergencePolicy.maxTotalMinutes).
   *  한 번만 찍고 덮지 않는다: 라운드마다 다시 찍으면 예산이 영원히 리셋된다. */
  convergenceStartedAt?: string
  /** 사람이 이 Task 의 자동 수정을 멈췼다(task-update --convergence off). 도는 repair 는 끝까지 가고 그
   *  판정은 Gate 다(설계 §5.1) */
  convergenceOff?: true
  /** 이 attempt 가 check 의 동작을 바꾸는 파일을 건드렸다(설계 §8.3). 실패 사유가 아니라 표시다 */
  suspiciousFiles?: string[]
  /** 이 Task 를 **다른 provider** 가 읽어 "요구가 충족됐는가"를 판정할지. task-create --review 가
   *  켠다. 검증(validateConfigId)과 독립이고, 둘 다 걸리면 검증이 먼저다 — 컴파일도 안 되는 코드를
   *  읽으라고 에이전트 세션을 태우는 것은 낭비다. */
  reviewRequested?: boolean
  /** Each review of this Task must be by a different model than the work it reviews (model profiles design 3.11):
   *  `--require-different-model` on task-create, tasks add and tasks delegate, MCP's requireDifferentModel. A reviewer
   *  whose model is the same or unknown is refused at the review's start (exec/review.ts, exec/externalReview.ts), as it
   *  is when Settings › 검토자 asks the same (ReviewerSettings.reviewRequireDifferentModel). Absent means not asked. */
  requireDifferentModel?: true
  /** `'lifecycle'`: the Run-level Task Astera adds when the last ordinary Task of a GitHub lifecycle Run completes
   *  (GitHub lifecycle design §3). It has no worker of its own. Absent on every other Task. */
  kind?: 'lifecycle'
  /** A lifecycle Task's round handed to the Host at `github:ci` (design §4): the round's results so far, applied with
   *  the CI result in one verdict. Kept back from the public surface. */
  ciWait?: {
    since: string
    done: CheckResult[]
    /** The bound pull request and the head the Host pushed, once it did (G3b1): CI is read on this head only. */
    pr?: number
    sha?: string
    /** When the current wait began (G3b2): the recorded push, or a person's "wait again". The no-CI grace and the cap
     *  count from it, and the watch decides each wait once. */
    waitingSince?: string
    /** A person chose to go on without CI (`github-no-ci`): the watch settles the round passed, saying so. */
    noCi?: true
    /** A person chose this pull request among several (`github-pr-ambiguous`): the carrier binds it. */
    bindPr?: number
  }
  /** How many of a lifecycle Task's GitHub CI failures Astera could not classify (G3c1, design §4.6): the first gets a
   *  repair that diagnoses first, a second asks a person. Kept back from the public surface. */
  ciUnknowns?: number
  /** Consecutive failure count. 3 means circuit break */
  consecutiveFailures: number
  createdAt: string
  updatedAt: string
}

/** 한 번의 정지와 그 재개. **이 배열이 없으면 "몇 번 이어졌는가" 를 되살릴 방법이 아예 없다** —
 *  롤은 Dispatch 를 닫지 않고 `sessionId`·`accountId` 만 고쳐 쓰고(rollTap 의 rekeyDispatch),
 *  `stopSnapshot` 은 정지마다 덮어써서 직전 하나만 남는다.
 *
 *  **정지와 재개를 한 항목에 담는다.** 둘을 따로 두면 짝을 맞추는 규칙이 하나 더 생기고, 그 규칙이
 *  어긋나는 날 화면이 "세 번 멈추고 두 번 이어졌다" 를 그린다. **마지막** 항목의 `resumedAt` 부재가
 *  곧 "지금 기다리는 중" 이다 — 화면이 그것으로 판정한다. 앞쪽에 열린 채 남은 항목은 지금이 아니라
 *  **끝내 이어지지 않은 정지**를 말한다('stalled' 로 끝난 에피소드가 그 갈래다). */
export interface ResumeEntry {
  /** ISO. 정지가 감지된 시각 */
  stoppedAt: string
  /** 정지를 일으킨 롤 상태 그대로 — `stopSnapshot.reason` 과 같은 값이다 */
  reason: 'waiting' | 'switching'
  /** ISO. `'waiting'` 일 때만(`RollStateEvent.nextRetryAt`). 계정을 바꾸는 쪽은 기다리지 않는다 */
  resetsAt?: string
  /** `resetsAt` 이 리셋 시각이 아니라 다시 시도할 시각일 뿐이다(`RollStateEvent.retryOnly`). 화면에는 시각을 내지 않는다 */
  retryOnly?: true
  /** 정지 시점의 계정 */
  fromAccountId: string
  /** ISO. 재개가 실제로 일어난 시각. **없으면 아직 기다리는 중이다** */
  resumedAt?: string
  /** 재개 후의 계정. 같은 계정에서 이어갔으면 `fromAccountId` 와 같다 — 제자리 재개가 그 갈래다 */
  toAccountId?: string
}

export interface Dispatch {
  id: string
  taskId: string
  provider: Provider
  accountId: string
  /** App session id. The key that ties this to a tab, and the basis for the caller's identity */
  sessionId: string
  /** The provider's own id for this worker's conversation: Claude's statusLine `session_id`, Codex's
   *  rollout `session_id`. Learned after the process is up (the rolling coordinators read it), so
   *  absent until then, and replaced when a roll respawns the process. This is what a native resume
   *  (`claude --resume`, `codex resume`) needs and what the app forgot at every restart before Job
   *  Continuity (P0 design §8). */
  nativeSessionId?: string
  cwd: string
  specPath: string
  retryOf?: string
  startedAt: string
  workerState: WorkerState
  outcome?: Outcome
  endedAt?: string
  /** The git range this attempt worked over in its `cwd`, recorded by the Host (remote runtime design Phase 10). */
  git?: GitRange
  /** Who closed this Dispatch, when a person did. Absent means the worker ended on its own — it
   *  exited, it crashed, or the app went down under it.
   *
   *  **Recovery reads exactly this.** `workerState` cannot tell the two apart: a clean exit and a
   *  `worker-stop` both land on `stopped`. Without the distinction the boot sweep would restart work
   *  a person deliberately stopped — and for `abandon`, whose whole promise is that the resources may
   *  still be live, it would put a second worker in the same worktree. `pause` is here for the same
   *  reason: a paused schedule fire is documented not to continue (docs/jobs.md), so resuming the
   *  schedule must not resurrect its Tasks. */
  closedBy?: 'stop' | 'abandon' | 'pause'
  /** Whether the end of the process behind this Dispatch was seen (universal agents Task 14, cancelTask.ts): false until
   *  it is (an account worker's session exit reaching handleExit, an external agent's or reviewer's process exit seen by
   *  its run), then true. Set by `tasks cancel` on each attempt it stops and on a latest attempt closed with its end
   *  unseen (abandoned or lost); and by an external agent's or reviewer's run on the Dispatch it closes itself as
   *  unproven: true when it saw the process end or started none, false otherwise. Never from a kill sent or a timeout. A
   *  Task's cancel is confirmed when every one of its Dispatches that carries it reads true. Absent otherwise. */
  exitObserved?: boolean
  /** The agent profile this worker was started as (Agent Profiles design §6): its Task's, or for a lifecycle Task the
   *  one borrowed with the accounts (`workerProfileOf`). A reviewer's Dispatch has none. */
  agentProfileId?: string
  /** The protection the session this Dispatch started actually ran in (SessionInfo.sandboxKind), recorded when it
   *  starts: `sandbox` its CLI's own (or, for Claude Code on Windows, Codex's around its shell), `deny-only` Claude Code
   *  on Windows without its shell route into Codex's sandbox. Absent when it ran unsandboxed, or for a
   *  Dispatch from before Task K. A Task's checks run in the same kind (exec/checkSandbox.ts checkSandboxOf). */
  sandboxKind?: SandboxKind
  /**
   * The reset time (epoch ms) for when this Dispatch was judged to have ended at a usage limit.
   * The app derives it from transcript/rollout signals and fills it in — the orchestrator does not
   * write it (read-only). Absent means "either it was not a limit, or it could not be determined",
   * and the two are not distinguished (section 7 of the orchestration guide).
   */
  limitResetsAt?: number
  /** 정지 시점에만 잡을 수 있는 값들. **나머지 Checkpoint 재료는 여기 담지 않는다** — Job 상태·git·
   *  검증 결과는 대기가 몇 시간이어도 디스크에 그대로 있고, 재개 직전에 읽는 것이 더 정확하다
   *  (그 사이 브랜치와 파일이 움직인다). 여기 있는 것은 그때 읽으면 **이미 늦은** 것뿐이다:
   *  - headCommit: 기다리는 동안 워크트리가 바뀌었는지 판정할 기준점. 비교 대상이 없으면 판정 자체가
   *    불가능하다(spec §13).
   *  - reason·resetsAt: 이 정지를 일으킨 `RollStateEvent` 가 들고 있던 값. **`workerState` 와
   *    `limitResetsAt` 이 이것을 대신하지 못한다** — 롤된 Dispatch 는 닫히지 않으므로
   *    (rollTap.ts 의 `rekeyDispatch`) `workerState` 는 'ready' 로 남고, `limitResetsAt` 은
   *    `closeDispatch` 와 실패 보고 probe 만 쓴다. 즉 롤 경로에서는 둘 다 비어 있고, 그 상태로
   *    조립한 브리핑은 "왜 여기 있는가" 를 말해야 하는 절에서 "아직 기록된 정지가 없다" 를 낸다.
   *    리셋 시각은 그 이벤트(`RollStateEvent.nextRetryAt`)에만 있어서, 여기 옮겨 두지 않으면
   *    그대로 사라진다.
   *
   *  transcript 끝 위치는 **한동안 여기 있었고 지웠다** — 조립기(checkpoint.ts)가 순수 모듈이라
   *  transcript 파일을 열 방법이 없어 그 값을 읽는 코드가 아예 없었다(SPEC §8, DESIGN §22). */
  stopSnapshot?: {
    headCommit: string | null
    /** 정지를 일으킨 롤 상태 그대로 — 'waiting'(같은 계정의 리셋을 기다린다) 또는
     *  'switching'(다른 계정으로 넘어간다). */
    reason: 'waiting' | 'switching'
    /** ISO. 'waiting' 일 때만 있다(`RollStateEvent.nextRetryAt`) — 계정을 바꾸는 쪽은 기다리지
     *  않으므로 리셋 시각이라는 값 자체가 없다. */
    resetsAt?: string
  }
  /** 이 Dispatch 가 멈추고 이어진 이력. 화면의 "기다리는 중" 과 "N 번 이어졌다" 가 이것을 읽는다
   *  (`core/orchestration/view.ts`). 항목이 없으면 이 칸 자체가 없다. */
  resumes?: ResumeEntry[]
  /** Cleanup held back at the user's request (worker-retain) */
  retained: boolean
  /** 이 Dispatch 가 구현이 아니라 검토인가. 한 Task 에 구현 Dispatch 와 검토 Dispatch 가 함께
   *  붙으므로, worker_done 이 도착했을 때 어느 쪽인지 아는 유일한 방법이다. */
  review?: boolean
  /** The head a lifecycle Task's review reads: the Run's pushed head when the review opened, the one its spec's diff
   *  names (GitHub lifecycle G5b). Merge-ready needs it to be the PR's head; the Host records `git.head` only after the
   *  Dispatch ended, too late for the verdict. For another Task (universal agents Task 13, fix round 1), the head its
   *  current revision's last attempt recorded, when the Host had recorded one and the review judges it: always when the
   *  Task's own reviewer (Task.reviewer) took the review, and for the automatic one once the folder moved past it. The
   *  reviewer is shown the range from the Task's own base to it (exec/review.ts `judged`). */
  reviewHead?: string
  /** Who really reviewed, when this review Dispatch was an external reviewer's (a third-party agent over ACP) and
   *  not the built-in Claude/Codex cross-review: a snapshot of the registered reviewer's id and name when it opened,
   *  so a later rename or removal does not change the record. Such a Dispatch has no terminal session: `sessionId`
   *  is `acp:<8 hex>`, `provider` is the implementer's and `accountId` is `''`, and nothing shows them. Absent for
   *  every other Dispatch. */
  externalReviewer?: { id: string; name: string }
  /** Phase 5 A1: the external agent working this Dispatch's Task over ACP (its session id starts `acp:`, its account is
   *  empty, its provider a placeholder). Its name is filled when the run reads the registry. */
  externalAgent?: { id: string; name: string }
  /** What the external agent of this Dispatch (`externalAgent` or `externalReviewer`) reported about its own usage over
   *  ACP, in the units it reported (universal agents Task 21c): kept apart from every account's tokens and never priced
   *  by Astera. Absent when the agent reported none; never zeros. */
  externalUsage?: { agentId: string } & AcpUsage
  /** The model profile this external attempt or review ran on, as it was when the attempt started (model profiles design
   *  3.4, 3.7): written before the agent is spawned. Absent for one on OpenCode's own settings and every other Dispatch. */
  modelBinding?: ModelBinding
  /** How far the reviewer of this review Dispatch stands from the agent that did the work (universal agents Task 13,
   *  reviewer.ts independenceOf): recorded when the Task's own reviewer (Task.reviewer) took the review, absent for the
   *  automatic choice. It says nothing of the models behind either. */
  independence?: ReviewIndependence
  /** Whether the reviewer of this review Dispatch ran another model than the work it reviewed (model profiles design
   *  3.11, reviewer.ts modelIndependenceOf): decided at the review's start from the work's Dispatch's modelBinding and the
   *  reviewer's account or own binding, for every review. Absent on a review from before it was recorded. */
  modelIndependence?: ModelIndependence
  /** The revision of the Task this attempt worked on; absent means 1. */
  revision?: number
  /** The worker_done body of this attempt, at most REPORT_MAX characters, the tail kept (`capReport`). */
  report?: string
  /** 이 Dispatch 가 구현이 아니라 수리인가, 그리고 왜. review 와 배타적이다. 직전 시도는 retryOf 가
   *  가리킨다 — attempt = Dispatch 라는 기존 모델 그대로다(설계 D4) */
  repair?: RepairReason
  /** 이 Dispatch 가 소진 Gate 의 retry-once(설계 §5.2)로, 사람이 예산 밖에 열어 준 것인가
   *  (`openDispatch` 의 `ignoreCircuit`). **연 시점에 한 번 적어 두는 사실**이다 — repairCountOf 로
   *  "지금 몇 번째인가" 를 나중에 되짚어 판정하지 않는다: 이 Dispatch 를 잃고 recovery 가 재시작하면
   *  잃은 것과 새로 연 것 둘 다 repairCountOf 에 잡혀 그 되짚기가 예산을 넘겼다고 잘못 말한다(전체
   *  브랜치 리뷰, Finding 3). 여기 적어 두면 recovery 가 재시작한 Dispatch 로 이 값을 그대로 옮겨
   *  적을 수 있어(`LostAttempt.grantedExtra`), "사람이 허락했다" 는 문구가 재시작을 거쳐도 참으로
   *  남는다. */
  grantedExtra?: true
  /** A repair a person asked for (`tasks-repair`, Phase 3 Part 1), with the findings they chose: the worker reads them
   *  first, and the repair is outside the automatic budget (repairCountIn skips it). */
  askedFindings?: AskedFinding[]
  /** The remote this attempt runs on. */
  remote?: RemoteWork
  /** The Task was moved to another computer after this attempt: what it did, or still does there, is not taken. */
  superseded?: true
}

export interface Message {
  id: string
  runId: string
  type: MessageType
  taskId?: string
  dispatchId?: string
  subject: string
  body: string
  outcome?: Outcome
  filesModified?: string[]
  options?: string[]
  answered: boolean
  answerBody?: string
  replyTo?: string
  createdAt: string
  deliveryId?: string
  ackedAt?: string
}

/** The batch check returns. The same batch replays until --ack (section 5 of the orchestration guide) */
export interface Delivery {
  id: string
  runId: string
  messageIds: string[]
  createdAt: string
  ackedAt?: string
}

export interface Gate {
  id: string
  runId: string
  taskId: string
  question: string
  options?: string[]
  kind?: GateKind
  status: 'open' | 'resolved'
  resolution?: string
  createdAt: string
  resolvedAt?: string
  /** Who answered it: a person, the coordinator, Astera itself, or a caller the Host cannot tell. Stamped by the Host's
   *  commit path (`stampActedBy`); the journal holds the full actor. */
  resolvedBy?: ActorGroup
  /** The review could not start because the Task's own reviewer (Task.reviewer) cannot run: this names it, as `tasks
   *  review` took it (universal agents Task 13, fix round 1). `tasks review` may choose a reviewer again over such a
   *  Gate, which it closes as superseded. Absent on every other Gate. Not public. */
  chosenReviewer?: string
}

/** Who acted on a Gate or forced a completion, as a group. No session id, address or pairing name rides on it. */
export type ActorGroup = 'person' | 'coordinator' | 'astera' | 'unknown'

/** Maximum messages in one Delivery batch */
export const DELIVERY_MAX = 50
/** A Task's acceptance criteria (Task.acceptanceCriteria): at most this many, each at most ACCEPTANCE_ITEM_MAX characters.
 *  `tasks delegate`, its MCP tool and a load of orchestration.json hold them to it. */
export const ACCEPTANCE_MAX = 20
export const ACCEPTANCE_ITEM_MAX = 500
/** A title made from the first line of a Task's spec, when none is given, is cut to this (task-create, tasks delegate). */
export const DEFAULT_TITLE_MAX = 80
/** A delegation key (Task.delegation.key) is at most this long, from the CLI, the SDK or MCP. A revision's key
 *  (`tasks revise --key`) is held to the same bound. */
export const DELEGATION_KEY_MAX = 200
/** `tasks revise` (universal agents Task 12, revise.ts): a Task is revised at most MAX_REVISIONS times (revisions 2 to
 *  6), with an instruction of at most REVISION_INSTRUCTION_MAX characters, and its brief quotes the previous attempt's
 *  report to its last REVISION_REPORT_MAX characters. Here rather than in revise.ts so MCP's tool bounds read them
 *  without the state machine. */
export const MAX_REVISIONS = 5
export const REVISION_INSTRUCTION_MAX = 20_000
export const REVISION_REPORT_MAX = 4_000
/** `tasks cancel --reason` (universal agents Task 14) is at most this long. Here for MCP's tool bounds, as the above. */
export const CANCEL_REASON_MAX = 2_000
/** How a reviewer stands to the agent that did the work (universal agents Task 13): another agent, or the same agent in
 *  a separate session. Neither claims the models behind them differ. */
export const REVIEW_INDEPENDENCE = ['cross-agent', 'same-agent-separate-session'] as const
export type ReviewIndependence = (typeof REVIEW_INDEPENDENCE)[number]
/** Whether a reviewer ran another model than the work it reviewed (model profiles design 3.11): only a model provider
 *  and model id both sides name says the same or a different model; a side with no model id is unknown, unless the
 *  providers already differ. */
export const MODEL_INDEPENDENCE = ['same-model', 'different-model', 'model-unknown'] as const
export type ModelIndependence = (typeof MODEL_INDEPENDENCE)[number]
/** Consecutive failure ceiling. On reaching it, the Task is left in the failed terminal state */
export const FAILURE_LIMIT = 3

/** Default long-poll deadline for ask --wait. server.ts and the CLI (src/cli/run.ts) both take it
 *  from here — split into two copies, the client hangs up before the server does and the contract
 *  that a timeout is information rather than an error (section 4.7 of the orchestration guide)
 *  breaks. */
/**
 * `jobs wait` · `runs wait` 의 기본 마감.
 *
 * **다른 둘보다 훨씬 길다.** check 와 ask 는 코디네이터가 되풀이하는 루프의 한 바퀴이지만,
 * 이것은 "끝날 때까지" 를 뜻한다 — 가이드가 말하는 실제 코딩 작업은 15~60분이라 분 단위 기본값은
 * 쓸 때마다 타임아웃이 된다.
 *
 * Node 의 `server.requestTimeout`(기본 5분)은 **요청을 받는 시간**만 재고 응답을 붙잡아 두는
 * 시간은 재지 않는다(2초 requestTimeout 으로 5초 응답을 돌려 확인했고, 이미 10분을 기다리는
 * ask 가 그 증거다). 그래서 한 시간을 붙잡아도 끊기지 않는다.
 */
// The three deadlines are the SDK package's (packages/client/src/deadlines.ts): the Host waits by them, and the CLI
// and @astera-app/client wait past them. The renderer-safe door, since this file is in the renderer's program too.
export { DEFAULT_ASK_TIMEOUT_MS, DEFAULT_CHECK_TIMEOUT_MS, DEFAULT_WAIT_TIMEOUT_MS } from '../publicProtocol'

const ALLOWED: Record<TaskStatus, TaskStatus[]> = {
  pending: ['ready', 'dispatched', 'blocked'],
  // validating: a lifecycle Task has no worker and starts its checks straight away (GitHub lifecycle §3.3)
  ready: ['dispatched', 'blocked', 'validating'],
  // A Task with a live worker is not gated: a Gate decides the task DAG the coordinator manages, and
  // halting a running worker is worker-stop's job, not a Gate's. `blocked` is nevertheless reachable
  // from `dispatched` because recovery needs it — when a worker is lost and the app cannot prove it is
  // safe to continue, the question goes to a person, and `blocked` plus a Gate is how this app asks.
  // The rule above still holds regardless: createGate refuses while a Dispatch is open, so the only
  // Tasks that can take this edge are ones whose worker is already gone.
  // dispatched -> validating: 워커가 성공을 보고했지만 그 Task 에 검증이 걸려 있는 경우.
  // 검증이 없으면 지금처럼 곧바로 completed 로 간다.
  // dispatched -> reviewing: 검증이 걸리지 않고 검토만 걸린 Task 의 성공 보고.
  dispatched: ['completed', 'failed', 'validating', 'reviewing', 'blocked'],
  // validating -> blocked 는 검증을 아예 돌릴 수 없을 때다(구성이 없다, cwd 가 사라졌다). 그 판단은
  // 사람의 것이므로 Gate 를 연다. validating -> dispatched 는 검증이 도는 동안에는 없다 — 그 사이에는
  // 판정이 도착할 자리가 없기 때문이다. 그 금지는 판정이 도착하기 전까지다: 판정이 도착한 뒤에는 앱이
  // repair Dispatch 를 여는 전이로 이 칸에 들어오고, 그 유일한 문은 state.ts 의 openRepairDispatch 다
  // (설계 §5).
  // validating -> reviewing: 검증이 통과했고 검토가 걸려 있다. 순서는 검증 -> 검토다.
  validating: ['completed', 'failed', 'blocked', 'reviewing', 'dispatched'],
  // reviewing -> blocked 는 검토를 아예 돌릴 수 없을 때다(쓸 수 있는 다른 provider 계정이 없다,
  // 검토자가 보고 없이 죽었다). 그 판단은 사람의 것이므로 Gate 를 연다. reviewing -> dispatched 는
  // 검토가 도는 동안에는 없다 — validating 과 같은 이유로 판정이 도착할 자리가 없다. 그 금지도 판정이
  // 도착하기 전까지다: 판정이 도착한 뒤에는 앱이 repair Dispatch 를 여는 전이로 이 칸에 들어오고, 그
  // 유일한 문은 state.ts 의 openRepairDispatch 다(설계 §5).
  reviewing: ['completed', 'failed', 'blocked', 'dispatched'],
  completed: [],
  // failed -> blocked is allowed: failed is by definition a state with no open dispatch
  // (applyWorkerDone sets outcome and endedAt together) — so there is no reason to block the flow
  // of "put a Gate on a failed Task to ask a human whether to retry or give up".
  failed: ['dispatched', 'blocked'],
  blocked: ['ready', 'pending']
}

export const canTransition = (from: TaskStatus, to: TaskStatus): boolean =>
  ALLOWED[from].includes(to)

/** Promote pending Tasks whose deps are all completed to ready. blocked is left alone —
 *  that state is owned by a Gate and only gate-resolve can release it. */
export function recomputeReady(tasks: Task[]): Task[] {
  const done = new Set(tasks.filter((t) => t.status === 'completed').map((t) => t.id))
  return tasks.map((t) =>
    t.status === 'pending' && t.deps.every((d) => done.has(d)) ? { ...t, status: 'ready' } : t
  )
}

/** The 'tsk_1a2b3c4d5e6f7a8b' shape (16 hex). Why not the leading digits of crypto.randomUUID: this
 *  file is committed to importing no values, so node:crypto cannot be pulled in. Four Math.random
 *  calls make the 16 characters — an id is an identifier inside a single local process and
 *  unguessability is not required.
 *
 *  Widened from 8 hex (32 bits): at 10,000 messages the birthday problem puts the collision
 *  probability at ≈1.2%, and on a collision `s.messages.find(m => m.id === id)` returns a different
 *  message so a reply answers the wrong question — silently wrong. The prefixes (`msg_`, `dsp_`,
 *  `tsk_`, …) and the format are unchanged (only the length grew). */
export function newId(prefix: string): string {
  const quarter = (): string =>
    Math.floor(Math.random() * 0x10000)
      .toString(16)
      .padStart(4, '0')
  return `${prefix}_${quarter()}${quarter()}${quarter()}${quarter()}`
}

/** The revision a Task is on: absent means 1. */
export const revisionOf = (t: Pick<Task, 'revision'>): number => t.revision ?? 1

/** What a delegated Task's revision came to, as its result message names it (universal agents Task 15): the statuses
 *  `tasks result` ends on, and `unknown` for a cancel not confirmed yet. */
export const RESULT_OUTCOMES = ['succeeded', 'failed', 'blocked', 'cancelled', 'unknown'] as const
export type ResultOutcome = (typeof RESULT_OUTCOMES)[number]
/** One told outcome as Task.resultsDelivered keeps it. */
export const resultKeyOf = (revision: number, outcome: ResultOutcome): string => `${revision}:${outcome}`
const RESULT_KEY = new RegExp(`^[1-9]\\d*:(${RESULT_OUTCOMES.join('|')})$`)
export const isResultKey = (v: unknown): v is string => typeof v === 'string' && RESULT_KEY.test(v)

export const REPORT_MAX = 20_000
/** A Dispatch's `report` is held to its last REPORT_MAX characters: the end of a report is where its verdict is. */
export const capReport = (text: string): string => (text.length > REPORT_MAX ? text.slice(-REPORT_MAX) : text)
