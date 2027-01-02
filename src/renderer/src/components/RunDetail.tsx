import { invalidatedReasonKey } from './githubText'
import { GitHubBlock } from './GitHubBlock'
import { useEffect, useRef, useState } from 'react'
import type {
  Account,
  JobEvent,
  JobRow,
  JobTask,
  MessageType,
  Provider,
  RunDetail as RunDetailData,
  TaskStatus,
  TokenTotals
} from '../../../core/types'
import type { MessageKey } from '../../../core/i18n'
import { accountToDispatchOn } from '../../../core/accounts/dispatchAccount'
import { providerOf } from '../../../core/providers/meta'
import { chainOf } from '../../../core/orchestration/graph'
import type { GraphBox } from '../../../core/orchestration/graphLayout'
import { edgePath, layoutRows, NODE_H, NODE_W } from '../../../core/orchestration/graphLayout'
import { canAnswerGate, canStopConvergence, nodeMetaOf, retryingCheckOf } from '../../../core/orchestration/nodeMeta'
import { DEFAULT_CONCURRENCY, isGitHubGateKind, type Dispatch } from '../../../core/orchestration/types'
import type { DiffFinding } from '../../../core/review/types'
import { runningCount } from '../../../core/orchestration/running'
import { mergeCountOf, runIdToMerge } from '../../../core/orchestration/snapshot'
import { useI18n } from '../i18n/I18nProvider'
import { mergeFailure, replyNote, type CheckPluginRow, type OrchDoor } from '../lib/orchDoor'
import { confirmModal } from '../lib/confirm'
import type { TaskFileTarget } from '../../../core/panes/tabId'
import { ChangedFilesBlock } from './ChangedFilesBlock'
import { TaskOutputs } from './TaskOutputs'
import { workingOn } from '../lib/changesView'
import { CompletionBlock } from './CompletionBlock'
import { GateAnswer } from './GateAnswer'
import { PermissionAsk } from './PermissionAsk'
import { GLYPH, checkChoicesOf, checkTooltip, nodeMetaText, taskTitleOf, eventTitleOf, type GlyphKind, type Translate } from './checkText'
import { computersText, movedText, withComputer } from './computerText'
import { LostTaskNotice, TaskComputerChips } from './LostTaskNotice'
import { JobComputersDialog } from './JobComputersDialog'
import { MoveTaskDialog } from './MoveTaskDialog'
import { toast } from '../lib/toast'
import { RunReportCard } from './RunReportCard'
import { runReportViewOf, type RunReportView } from '../lib/runReportView'
import { errText } from '../hooks/useFileOps'
import {
  LockIcon,
  RunIcon,
  STATE_KEY,
  STATUS_COLOR,
  TaskGlyph,
  TaskIcon,
  UnlockIcon
} from './JobIcons'
import { NewTaskModal } from './NewTaskModal'
import { useModelProfiles } from '../lib/modelProfiles'
import type { ModelProfile } from '../../../core/modelProfiles/types'
import { JournalBusy, JournalOlder } from './RunDetailJournal'
import { ArrowUpRight, Play, Square, WrenchOff, X } from 'lucide-react'
import { backdropProps } from '../lib/backdrop'
import { useDialogFocus } from '../lib/dialogFocus'
import { SourceChip } from './SourceChip'
import { AgentProfileChip } from './AgentProfileField'
import { jobName } from '../lib/jobName'
import { externalNameOf, reviewerChipName } from '../lib/reviewerSettingsView'
import {
  afterObserveRead,
  observeReadDue,
  observeReadIsCurrent,
  runDetailInstanceKey,
  startObserveRead,
  type ObserveRead,
  observeTargetOf,
  summaryOf,
  summarySince,
  tokensOf,
  wouldDenyLine,
  type AuditCounts,
  type AuditFocus
} from './securityText'

/** One of the Host's `runs-get` and `tasks-get`, whose bodies carry the token totals (observe mode design §10): this
 *  computer's through its Host, which alone keeps them (main's own command layer answers both without), a Runtime's
 *  through its door. Null when it did not answer. */
function readTokens(door: OrchDoor, runtimeId: string | undefined, cmd: 'runs-get' | 'tasks-get', id: string): Promise<unknown> {
  if (runtimeId !== undefined) return door.command(cmd, { id }).then((r) => (r.status === 200 ? r.body : null))
  return (cmd === 'runs-get' ? window.api.audit.runTokens(id) : window.api.audit.taskTokens(id)).then((r) => (r.ok ? r.body : null))
}

/** The Host's `runs-report` for a finished Run: this computer's through its Host (never main's mirror, which hears of a
 *  Host stamp only with the next push), a Runtime's through its door. Null when it did not answer. */
function readRunReport(door: OrchDoor, runtimeId: string | undefined, runId: string): Promise<{ status: number; body: unknown } | null> {
  if (runtimeId !== undefined) return door.command('runs-report', { id: runId })
  return window.api.audit.runReport(runId).then((r) => (r.ok ? { status: 200, body: r.body } : null))
}

/** A token total's numbers as the person's locale writes them. */
const tokenParams = (s: TokenTotals): { total: string; input: string; output: string } => ({
  total: s.total.toLocaleString(),
  input: s.input.toLocaleString(),
  output: s.output.toLocaleString()
})

/** 종류 배지의 문구. message 는 messageType 이 정한다.
 *  heartbeat 과 decision_gate 는 timeline.ts 의 SKIP 이 걸러 지금은 도달하지 않지만, 맵을
 *  온전하게 두면 그 규칙이 바뀌어도 문구가 없는 배지가 나오지 않는다. */
const MSG_LABEL: Record<MessageType, MessageKey> = {
  status: 'jobs.event.status',
  worker_done: 'jobs.event.workerDone',
  question: 'jobs.event.question',
  escalation: 'jobs.event.escalation',
  heartbeat: 'jobs.event.heartbeat',
  decision_gate: 'jobs.event.decisionGate'
}

const KIND_LABEL: Record<Exclude<JobEvent['kind'], 'message'>, MessageKey> = {
  'run-created': 'jobs.event.runCreated',
  'task-created': 'jobs.event.taskCreated',
  'dispatch-started': 'jobs.event.dispatchStarted',
  'gate-opened': 'jobs.event.gateOpened',
  'gate-resolved': 'jobs.event.gateResolved',
  'limit-hit': 'jobs.event.limitHit',
  resumed: 'jobs.event.resumed',
  'runtime-lost': 'jobs.event.runtimeLost',
  recovery: 'jobs.event.recovery',
  'remote-lost': 'jobs.event.remoteLost',
  'remote-back': 'jobs.event.remoteBack',
  'remote-fetched': 'jobs.event.remoteFetched',
  'remote-moved': 'jobs.event.remoteMoved',
  'github-pr-bound': 'jobs.event.github.prBound',
  'github-pr-created': 'jobs.event.github.prCreated',
  'github-pushed': 'jobs.event.github.pushed',
  'github-ci-started': 'jobs.event.github.ciStarted',
  'github-ci-failed': 'jobs.event.github.ciFailed',
  'github-ci-rerun': 'jobs.event.github.ciRerun',
  'github-ci-passed': 'jobs.event.github.ciPassed',
  'github-merge-ready': 'jobs.event.github.mergeReady',
  'github-invalidated': 'jobs.event.github.invalidated',
  'github-source-changed': 'jobs.event.github.sourceChanged'
}

/** A recovery line's summary is the strategy as the journal stored it (core/continuity/timelineRows.ts
 *  carries the row through verbatim) — the journal is the source of truth, so the data stays raw and
 *  the wording happens here. A strategy this map does not know falls back to the raw string: a new
 *  strategy showing as `resume-native` reads better than showing as nothing. */
const RECOVERY_LABEL: Record<string, MessageKey> = {
  'resume-native': 'jobs.recovery.resumeNative',
  redispatch: 'jobs.recovery.redispatch',
  recheck: 'jobs.recovery.recheck',
  'smart-resume': 'jobs.recovery.smartResume',
  review: 'jobs.recovery.review'
}

/** 사람을 부르는 메시지. 이 셋만 이벤트 표식으로 blocked 글리프(사람을 기다린다)를 빌린다 —
 *  나머지는 기록 한 줄일 뿐이다. */
const CALLS_FOR_A_PERSON: ReadonlySet<MessageType> = new Set<MessageType>([
  'question',
  'escalation',
  'decision_gate'
])

/** 헤더에서 따로 세는 다섯. 순서는 눈이 가야 하는 차례다 — 사람을 기다리는 것이 먼저다 */
const HEAD_STATES: readonly TaskStatus[] = ['blocked', 'completed', 'failed', 'ready', 'pending']

/** 노드 테두리의 색. 시작 전 둘과 끝난 것은 선을 세우지 않는다 — 안의 글리프가 이미 그 셋을 말하고
 *  있고, 그래프에서 눈이 가야 하는 것은 지금 도는 것과 손이 필요한 것이다. */
const borderOf = (status: TaskStatus): string =>
  status === 'pending' || status === 'ready' || status === 'completed'
    ? 'var(--line-soft)'
    : STATUS_COLOR[status]

/** 범례의 선 견본. **그래프에 그려지는 것과 같은 모양이어야 한다** — 화살촉을 빼면 방향이라는
 *  신호가 범례에만 없고, 굵기를 맞추지 않으면 두 선의 차이가 색 하나로만 남는다. 색은 CSS 가
 *  준다(그래프의 선과 같은 클래스다). */
function LegendLine({ kind }: { kind: 'wait' | 'done' }): React.JSX.Element {
  return (
    <svg className="detail-line" width="22" height="7" viewBox="0 0 22 7" aria-hidden="true">
      <path
        className={`detail-edge-${kind}`}
        d="M0 3.5h13"
        fill="none"
        strokeWidth={kind === 'done' ? 1.4 : 1.8}
      />
      <polygon className={`detail-arrow-${kind}`} points="13 0, 22 3.5, 13 7" />
    </svg>
  )
}

/** 시각의 표시 형태 — 날짜는 버리고 시:분:초만 남긴다. 한 Run 이 여러 날에 걸치는 경우가 드물고,
 *  좁은 칸에서 날짜는 전부 같은 값이라 자리만 먹는다.
 *
 *  **문자열을 자르지 않는다.** `JobEvent.at` 은 ISO-Z(UTC)이므로 `at.slice(11, 19)` 는 UTC 를
 *  그린다 — KST 사용자에게는 아홉 시간 이른 시각이고, 워커가 방금 한 일이 오늘 아침에 일어난 것처럼
 *  보인다. Date 로 파싱해 지역 시각으로 옮기는 것이 이 값의 유일한 올바른 표시다. 정렬은 core 의
 *  ISO 문자열이 하므로(timeline.ts) 표시를 바꾸는 것이 순서에 영향을 주지 않는다.
 *
 *  형식은 Intl 이 아니라 손으로 맞춘다 — 로케일마다 12시간제와 구분자가 달라지면 한 화면에서 눈으로
 *  순서를 따라가기 어렵고, 이 칸은 tabular-nums 로 자리를 맞춰 둔 고정폭 칸이다. */
const timeOf = (at: string): string => {
  const d = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 한 Run 의 상세 창 — 위가 의존 그래프, 아래가 이벤트다. **더 이상 읽기 전용이 아니다** — Task 8 이
 *  여기서 Task 를 짓게 했고(`task-create`), Task 9 가 노드에서 `띄우기`·`멈추기`·`물어보기`·
 *  `다시 띄우기`(`worker-start`·`worker-stop`·`gate-create`·`task-update`)를 열었다. 이 계획이
 *  초안될 때는 이 파일이 쓰는 쪽이 될 줄 몰랐고, 그 반전은 `knowledge/decisions/ADR-004`에 있다.
 *  **Gate 에 답하는 것도 이제 여기다**(`답하기` → `gate-resolve`). 한때 이 주석은 그것이 "아직
 *  Slack 제어면의 몫"이라고 적었는데, 그 절반이 참인 동안 앱은 Gate 를 **열고 보여 주기만 하고
 *  푸는 곳이 아무 데도 없었다** — 로드맵 5번이 그래서 "Slack 에 제어면을 만든다"에서 "Gate 를
 *  앱에서 푼다"로 좁아졌다. 사람이 앱에서 일을 만들게 해 놓고 그 일이 던지는 질문은 다른 데서
 *  답하라는 것은 앞뒤가 맞지 않고, `물어보기` 로 연 Gate 는 애초에 사람이 스스로 쓴 질문이다.
 *  Slack 은 알림으로 남는다.
 *
 *  **그래프는 장식이 아니라 필터다.** 노드를 누르면 아래가 그 Task 의 이벤트만 남는다 — "왜 저게
 *  안 도나"(위)와 "저기서 무슨 일이 있었나"(아래)가 한 화면에서 이어지고, 이벤트가 수십 줄이 되는
 *  문제도 같이 풀린다(가려진 개수는 맨 아래에 적는다).
 *
 *  두 칸을 옆이 아니라 위아래로 두는 이유는 자라는 방향이다: 그래프는 한 층에 Task 가 늘수록
 *  **가로로** 자라고, 이벤트는 세로로 자란다. 옆에 세우면 그래프가 창의 절반도 못 쓰고 넷만 나란히
 *  서도 잘린다. 스크롤은 둘 다 자기 칸 안에서만 돈다(styles.css 의 min-height: 0).
 *
 *  이 컴포넌트에는 테스트가 없다(렌더러에 jsdom 이 없다). 그래서 판정은 전부 core 에 있고 —
 *  이벤트는 orchestration/timeline.ts, 층은 graph.ts, 노드의 좌표는 graphLayout.ts — 여기는 건네받은
 *  것을 그리기만 한다. */
/** busy 가 담는 값은 노드 동작의 대상 Task id 인데, 실행 버튼에는 대상 Task 가 없다. Task id 와
 *  겹칠 수 없는 값을 하나 둔다 — id 는 `tsk_` 로 시작하므로(core/orchestration/types.ts 의 newId)
 *  이 문자열과 같아질 수 없다. UI_CALLER 가 세션 id 와 겹치지 않게 하는 것과 같은 방식이다. */
const RUN_START = 'run:start'

/** 병합 버튼의 busy 센티넬. RUN_START 와 같은 이유로 Task id 와 겹칠 수 없는 값이다 */
const RUN_MERGE = 'run:merge'

/** A `dispatch-started` line's summary: the model an external attempt ran on (model profiles design 3.7, JobEvent.model),
 *  or the other computer it runs on and the commits sent there with it (several-remotes design §17). Nothing else, since
 *  the chip names the agent or provider already. */
export function startedSummary(e: JobEvent, t: Translate): string {
  return [e.computer, e.commits ? t('jobs.event.commitsSent', { count: e.commits }) : undefined, e.model].filter((x) => x !== undefined).join(' · ')
}

/** What an event line is called. */
export const eventLabelOf = (e: JobEvent, t: Translate): string =>
  e.kind === 'message'
    ? t(MSG_LABEL[e.messageType ?? 'status'])
    : e.kind === 'remote-moved'
      ? movedText(e.moved ?? {}, t)
      : e.kind === 'remote-fetched'
        ? t(KIND_LABEL[e.kind], { count: e.commits ?? 0 })
        : t(KIND_LABEL[e.kind])

/** The name the New Task form follows for the Job's model profile (JobRow.modelProfileId, model profiles design 3.7): an
 *  archived profile's name too, since the Job still holds it, and its id when the list does not have it. */
export function jobModelProfileNameOf(profiles: readonly ModelProfile[], id: string | undefined): string | undefined {
  if (id === undefined) return undefined
  return profiles.find((p) => p.id === id)?.name ?? id
}

export function RunDetail({
  run,
  detail,
  projectPath,
  runId,
  canOpenSession,
  onOpenSession,
  onOpenRemote,
  onOpenMedia,
  onOpenTaskMedia,
  runtimeName,
  onShowOlderJournal,
  onClose,
  runtimeId,
  door,
  onOpenAuditLogs,
  onDraftRepair,
  reviewOn,
  onFixFinding,
  paired = false
}: {
  /** 스냅샷에 있는 그 Run. 노드의 제목·상태·세션은 전부 여기서 온다(detail 은 id 만 준다).
   *  스냅샷과 detail 은 서로 다른 호출이라 어긋날 수 있으므로, 한쪽에만 있는 Task 는 그리지 않는다. */
  run: JobRow | undefined
  /** null 은 아직 도착하지 않았다는 뜻 — 빈 상태와 구분한다(JobsView 의 snapshot === null 과 같다) */
  detail: RunDetailData | null
  /** Task 짓기(task-create)와 그 검증 구성 조회(run.list)가 쓴다. App.tsx 의 openRun 이 이미 이
   *  짝을 들고 있으므로 그대로 받는다 — run?.id 로 대신하면 run 이 undefined 인 순간(스냅샷이 아직
   *  없거나 Run 이 막 사라졌을 때)에는 Task 를 지을 수 없어야 할 이유가 없는데도 지을 수 없게 된다. */
  projectPath: string
  runId: string
  canOpenSession: (sessionId: string) => boolean
  onOpenSession: (sessionId: string) => void
  /** Opens a session of a worker on another computer, in a tab of that Runtime. Absent for a paired Runtime's Run: the
   *  computers it names are paired with it, not with this one. */
  onOpenRemote?: (runtimeId: string, sessionId: string) => void
  /** Opens a video or an image a Task made in the media viewer: one of this computer by its path, one of another through
   *  its Task (mobile outputs design §6). */
  onOpenMedia: (path: string) => void
  onOpenTaskMedia: (target: TaskFileTarget) => void
  /** What the paired Runtime of `runtimeId` is called here. */
  runtimeName?: string
  /** "이전 저널 기록 더 보기" — 저널 줄을 한 쪽 더 읽게 한다(stage 3 T1). 쪽 수는 App.tsx 가 든다 */
  onShowOlderJournal: () => void
  onClose: () => void
  /** A paired Runtime's Run (remote runtime design Phase 6): its completion is read from that Runtime. Absent for this
   *  computer's own. Its actions go through `door`, which says when they are off. */
  runtimeId?: string
  /** Where this Run's commands, accounts and run configurations go: this computer or its Runtime (Phase 7). */
  door: OrchDoor
  /** Settings › Security & Access › Audit Logs with this Run's calls only (observe mode design §11), or a Job row's with
   *  no Run of its own. This computer's Runs only: a Runtime's records stay on the Runtime, and no controller reads them. */
  onOpenAuditLogs?: (focus: AuditFocus) => void
  /** A hunk of this Run's diff to a repair Job draft (spec W4). This computer's Runs only, as the form it opens makes a
   *  Job in the explorer's project. */
  onDraftRepair?: (file: string, diff: string, rowIndex: number) => void
  /** The agent-aware review's switch (Phase 3 Part 4, workspaceFeatures.agentReview). */
  reviewOn: boolean
  /** A review finding's fix button on the diff (Phase 3 Part 4), with the Job and Task named for the confirmation. This
   *  computer's Runs only, with sending to an agent on. */
  onFixFinding?: (f: DiffFinding, path: string, names: { job: string; task: string }) => void
  /** A computer is paired with this one, so the Job can be given others to run on (several-remotes design §17). */
  paired?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  /** The name the New Task form follows for the Job's model profile (jobModelProfileNameOf) */
  const jobModelProfileName = jobModelProfileNameOf(useModelProfiles().profiles, run?.modelProfileId)
  /** Why the controls are off: a read-only pairing (Phase 7). They are drawn disabled with it as their title, and it
   *  is said under the head, so the reason is on screen rather than a button that does nothing. */
  const lockedReason = door.readOnlyReason ?? undefined
  /** 고른 노드 = 아래 이벤트의 필터. 같은 노드를 다시 누르면 풀린다 */
  const [selected, setSelected] = useState<string | null>(null)
  const [open, setOpen] = useState<Set<string>>(new Set())
  /** Task 를 짓는 중인가. **한때 string[] | null 이었다** — 그래프 노드를 눌러 의존을 골랐으므로
   *  이 상태가 "폼이 열렸다"와 "무엇을 골랐다"를 겸했다. 의존이 폼의 셀렉트로 가면서 고른 값은
   *  NewTaskModal 이 소유하고, 여기 남는 것은 열렸는가 하나다.
   *
   *  **필터(selected)는 건드리지 않는다.** 짓는 동안에도 그대로 남아 있다가 끝나면(성공이든 취소든)
   *  그대로 돌아온다 — 지우거나 감추면, 이미 한 Task 로 걸러서 그 사정을 보던 사람이 + Task 를
   *  누른 순간 그 맥락을 잃는다. 짓는 동안 아래 칸(.detail-events)이 폼으로 바뀌어 그 필터 줄
   *  자체는 잠깐 보이지 않지만, 상태는 그대로 있으므로 폼을 닫으면 원래 걸러 보던 화면이 다시
   *  나온다. */
  const [authoring, setAuthoring] = useState(false)
  /** The Job of this Run, when its Tasks may run on other computers and are given them here: not a paired Runtime's, whose
   *  computers are paired with it. The two windows over this one: the Job's computers, and one Task started over elsewhere. */
  const jobId = run?.jobId ?? run?.id ?? runId
  const spread = door.runtimeId === undefined && run?.computers !== undefined
  const [choosing, setChoosing] = useState(false)
  const [moving, setMoving] = useState<string | null>(null)
  /** A form that offers this computer's accounts and checks is open. */
  const offering = authoring || moving !== null
  /** Task 짓기 폼의 검증 구성 목록. null 은 아직 안 온 것 — NewTaskModal 의 prop 문서와 같은 뜻이다.
   *
   *  **run.list 로 받는다. orch.command(..., 'run-configs', ...) 가 아니다.** run-configs 명령은
   *  latestOrdinaryRun(s) — 템플릿도 예약 회차도 아닌 것 중 가장 최근 Run — 을 위해 답하고 어느 Run
   *  을 위한 것인지 받는 인자가 아예 없다(server.ts 의 'run-configs' case). 이 창은 프로젝트마다
   *  열릴 수 있고 그 Run 이 이 창의 프로젝트에 속한다는 보장이 없으므로, 그 명령을 쓰면 다른
   *  프로젝트의 실행 구성 목록이 뜰 수 있다. **예약이 생긴 뒤로는 더 그렇다** — 발화가 Run 을
   *  만들므로 그 "가장 최근"이 사람의 동작 없이도 움직인다. run.list(projectPath) 는 프로젝트로 직접 물어보고
   *  (assertAllowedPath 를 거친다) 오케스트레이션 상태를 바꾸지 않는 프로젝트 설정 조회이므로 "UI 는
   *  orch.command 만 부른다" 규칙과 부딪히지 않는다 — 그 규칙은 오케스트레이션 상태를 바꾸는
   *  통로에 대한 것이다. listRunConfigs(ipc.ts, run-configs 가 쓰는 것)와 run.list 핸들러는 똑같이
   *  loadRunConfigs({projectPath, stored, assertAllowedPath})를 부르므로 id 가 갈라지지 않는다 —
   *  여기서 고른 id 가 곧 validateConfigId 로 저장되고 TaskValidator 가 나중에 그 id 로 찾아낼 그
   *  설정이다. */
  const [runConfigs, setRunConfigs] = useState<{ id: string; name: string }[] | null>(null)
  /** 계정 목록. **두 곳이 쓴다** — Task 짓기 폼의 계정 칸(그 Run 의 provider 것만 걸러 넘긴다)과
   *  아래 필터 줄이 지정된 계정의 **이름**을 적는 자리다. 그래서 폼이 열릴 때만이 아니라 창이 열려
   *  있는 동안 들고 있고, 폼을 열 때마다 다시 받는다(그 사이 계정이 늘거나 지워졌을 수 있다).
   *
   *  **로그인 여부는 묻지 않는다**: 이 목록은 "고를 수 있는 것"이고, 고른 계정을 정말 쓸 수 있는지는
   *  띄우는 순간 accountToDispatchOn 이 본다 — 지금 로그아웃돼 있어도 나중에 로그인하면 되는
   *  것이라, 여기서 숨기면 고를 수 없는 이유가 화면에 남지 않는다. */
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  // 계정 목록은 창이 열려 있는 동안 들고 있고 폼을 열 때 다시 받는다(offering 이 의존성에 있는
  // 이유). 실행 구성과 **따로 둔 이유**: 그쪽은 폼이 닫히면 비우고 이쪽은 비우지 않는다 — 두
  // 수명을 한 effect 에 넣으면 정리 함수가 갈래마다 생겨 읽을 수 없게 된다.
  useEffect(() => {
    let cancelled = false
    // 거부 팔을 둔다 — 실패해도 폼은 쓸 수 있어야 하므로 빈 목록으로 접는다. 그러면 계정 칸이
    // 그려지지 않고(고를 것이 둘 미만) 지정 없이 Task 를 만드는 길이 남는다.
    void door.accounts().then(
      (list) => {
        if (!cancelled) setAccounts(list)
      },
      () => {
        if (!cancelled) setAccounts([])
      }
    )
    return () => {
      cancelled = true
    }
  }, [offering, door])
  useEffect(() => {
    if (!offering) {
      setRunConfigs(null) // 다음에 지을 때 다시 받도록 비운다 — 그 사이 설정이 바뀌었을 수 있다
      return
    }
    let cancelled = false
    // 거부 팔을 반드시 둔다 — main 이 프로젝트를 읽다 던질 수 있고, 그러면 DevTools 에
    // Uncaught (in promise) 가 뜬다. 실패해도 폼은 그대로 쓸 수 있어야 하므로(검증 없이 Task 를
    // 만드는 것도 유효한 선택이다) 빈 목록으로 접는다 — "검증 없음" 하나만 남는다.
    void door.runConfigs(runId).then(
      (configs) => {
        // A compound has no command and no exit code of its own — validation's contract is one
        // command, one exit code (see prepareRun's compoundNotRunnable refusal), so it is excluded
        // here rather than offered and then failed every time it runs.
        if (!cancelled)
          setRunConfigs(configs.filter((c) => c.type !== 'compound').map((c) => ({ id: c.id, name: c.name })))
      },
      () => {
        if (!cancelled) setRunConfigs([])
      }
    )
    return () => {
      cancelled = true
    }
  }, [offering, door, runId])
  /** This computer's completion check plugins for the form (plugin Phase 5 C6), read beside the run configurations and
   *  apart from them: the Host may be slow or down, and the run configurations are offered without waiting for it. A
   *  Runtime's door offers none (C14). null = not read yet. */
  const [checkPlugins, setCheckPlugins] = useState<CheckPluginRow[] | null>(null)
  useEffect(() => {
    if (!offering) {
      setCheckPlugins(null)
      return
    }
    let cancelled = false
    void door.checkPlugins().then(
      (list) => {
        if (!cancelled) setCheckPlugins(list)
      },
      () => {
        if (!cancelled) setCheckPlugins([])
      }
    )
    return () => {
      cancelled = true
    }
  }, [offering, door])
  /** The tokens the Run's Tasks and its coordinator spent (observe mode design §10), and how many of its calls the rules
   *  would deny. Read when the window opens on a Run, then only when its outcome or progress moved, and at most every
   *  30 seconds (observeReadDue): every event of a running Run re-reads the detail, and each count has the Host read the
   *  records. A Job row folded onto its one Run reads that Run (it was opened with the Job's id); a Job row with no Run
   *  of its own counts the Job's calls and shows no tokens. */
  const [spent, setSpent] = useState<{ tokens?: TokenTotals; coordinatorTokens?: TokenTotals }>({})
  const [denyCounts, setDenyCounts] = useState<AuditCounts | null>(null)
  const target = observeTargetOf(run?.foldedRunId, runId)
  const targetId = 'runId' in target ? target.runId : target.jobId
  const runState = run === undefined ? null : `${run.outcome}|${run.done}/${run.total}`
  const lastRead = useRef<ObserveRead | null>(null)
  /** The retry a failed read asked for, ended with the window. */
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** False once the window closed: a read still in flight then sets nothing and asks for no retry. Set true by the effect
   *  itself, since StrictMode runs its cleanup between two mounts. */
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (retryTimer.current !== null) clearTimeout(retryTimer.current)
    }
  }, [])
  /** Whose facts are on screen: an answer that arrives for another target is dropped. */
  const shownTarget = useRef(targetId)
  const [readAgain, setReadAgain] = useState(0)
  // Another Run's facts are never shown for this one
  useEffect(() => {
    shownTarget.current = targetId
    setSpent({})
    setDenyCounts(null)
  }, [targetId])
  useEffect(() => {
    // Not before the Run's row is there, so the first read is of its state
    if (runState === null) return
    const wait = observeReadDue(lastRead.current, { target: targetId, state: runState }, Date.now())
    if (wait === null) return
    if (wait > 0) {
      const timer = setTimeout(() => setReadAgain((n) => n + 1), wait)
      return () => clearTimeout(timer)
    }
    lastRead.current = startObserveRead(lastRead.current, { target: targetId, state: runState }, Date.now())
    const ids = observeTargetOf(undefined, targetId)
    const mine = (): boolean => observeReadIsCurrent(alive.current, shownTarget.current, targetId)
    const read = lastRead.current
    void (async () => {
      // A read that failed (a deadline, the Host away a moment) keeps what is shown rather than clearing it, and is
      // read again at the next trigger once the wait is over (afterObserveRead)
      const body = 'runId' in ids ? await readTokens(door, runtimeId, 'runs-get', ids.runId).catch(() => null) : null
      const tokens = body !== null ? tokensOf(body) : null
      if (tokens !== null && mine()) setSpent(tokens)
      let ok = 'jobId' in ids || body !== null
      let counts: AuditCounts | null = null
      // The records are this computer's: a Runtime's Run has none here
      if (runtimeId === undefined) {
        const createdAt = typeof body === 'object' && body !== null ? (body as { createdAt?: unknown }).createdAt : undefined
        const r = await window.api.audit.summary({ ...ids, since: summarySince(createdAt, new Date()) }).catch(() => null)
        if (r?.ok === true) counts = summaryOf(r.body)
        if (counts !== null && mine()) setDenyCounts(counts)
        if (r?.ok !== true) ok = false
      }
      if (mine() && lastRead.current === read) {
        // What this read showed: read again after the wait while it keeps changing (afterObserveRead)
        const out = afterObserveRead(read, ok, JSON.stringify([tokens, counts]))
        lastRead.current = out.last
        // Nothing else may come for a finished Run, so the retry is asked for here, after the wait
        if (retryTimer.current !== null) clearTimeout(retryTimer.current)
        retryTimer.current = out.retryIn === null ? null : setTimeout(() => setReadAgain((n) => n + 1), out.retryIn)
      }
    })()
  }, [targetId, runState, readAgain, runtimeId, door])
  // The report of a finished Run, read again when the Run's state changes (a reconverge finishes it again)
  const [reportView, setReportView] = useState<RunReportView>({ kind: 'none' })
  const finished = run?.outcome === 'completed' || run?.outcome === 'failed'
  const targetIsRun = 'runId' in target
  useEffect(() => {
    if (!finished || !targetIsRun) {
      setReportView({ kind: 'none' })
      return
    }
    let cancelled = false
    void readRunReport(door, runtimeId, targetId)
      .catch(() => null)
      .then((reply) => {
        if (!cancelled) setReportView(runReportViewOf(reply))
      })
    return () => {
      cancelled = true
    }
  }, [targetIsRun, targetId, runState, finished, runtimeId, door])
  const copyReport = (markdown: string): void => {
    window.api.clipboard.writeText(markdown)
    toast.success(t('runReport.card.copied'))
  }
  /** 물어보기(Gate)의 질문을 쓰는 중인 Task id. null 이면 안 쓰는 중이다 — authoring 과 같은 자리에
   *  서는 세 번째 모습이다(그래프는 그대로, .detail-events 만 바뀐다). authoring 처럼 selected(필터)는
   *  건드리지 않는다. */
  const [asking, setAsking] = useState<string | null>(null)
  const [question, setQuestion] = useState('')
  /** Gate 에 답을 쓰는 중인 Task id. asking 의 짝이다 — 저쪽은 질문을 만들고 이쪽은 그 질문을 푼다.
   *  **둘은 동시에 열리지 않는다**(아래 formOpen 이 둘 다 잠근다) 그래서 gateError 를 함께 쓴다. */
  const [answering, setAnswering] = useState<string | null>(null)
  const [answer, setAnswer] = useState('')
  /** 지금 도는 노드 동작(띄우기·멈추기·물어보기·다시 띄우기)의 대상 Task id, 없으면 null.
   *
   *  **하나뿐이고 Task 별로 나누지 않는다** — 그래서 무언가 도는 동안에는 그래프의 모든 노드
   *  버튼이 함께 숨는다. 이 창은 한 번에 하나만 다루는 것이 보통의 쓰임이고, Task 마다 따로 두면
   *  "다른 Task 의 명령이 도는 동안 이 버튼은 눌러도 되는가"를 버튼마다 다시 정해야 한다.
   *
   *  authoring·asking 과 따로 두는 이유: 그 둘은 "폼이 열려 있다"를 말하지만 띄우기·멈추기·다시
   *  띄우기에는 폼이 없다 — 버튼 하나가 곧 명령이라, 명령이 오가는 동안을 표시할 값이 그 셋에는
   *  따로 필요하다(물어보기는 asking 이 그 구간도 이미 덮는다 — 성공했을 때만 asking 을 null 로
   *  돌리므로). */
  const [busy, setBusy] = useState<string | null>(null)
  /** 물어보기(gate-create) 제출이 실패했을 때의 안내 — 이 폼(asking)과 함께 살고 죽는다.
   *  NewTaskModal 이 자기 에러를 자기 폼 안에 두는 것과 같은 자리다. **띄우기·멈추기·다시
   *  띄우기는 이 값을 쓰지 않는다** — 그 셋에는 폼이 없어서 실패를 인라인으로 보여 줄 자리가
   *  없고, 이 앱은 그런 폼 없는 단발 액션의 실패를 이미 toast.error 로 보낸다(App.tsx 의
   *  run.start.failed·files.save.failed 등과 같은 관례). 하나의 배너에 넷을 몰아넣는 것은 "폼이
   *  있으면 인라인, 없으면 토스트"라는 이 저장소의 규칙 옆에 같은 일을 하는 두 번째 장치를
   *  세우는 것이라 고르지 않았다. */
  const [gateError, setGateError] = useState<string | null>(null)
  /** 아래 칸이 폼에 내준 동안 — Task 를 짓거나, 질문을 쓰거나, 답을 쓰는 중이다.
   *
   *  **`busy` 와 갈라 두는 이유가 이 값의 존재 이유다.** 둘 다 formOpen 을 참으로 만들지만 버튼
   *  줄에게는 다른 상황이다: 폼이 열리면 그 줄이 자리를 내주는 것이 맞고(아래 `.detail-graph-head`
   *  의 주석), 명령이 도는 동안은 **남아서 무엇이 도는지 말해야 한다**. 한 값으로 겸하게 했더니
   *  실행을 누르는 순간 Task 추가·실행·병합이 통째로 사라졌다가 몇 초 뒤 다른 구성으로 돌아왔고,
   *  그 사이 화면에는 아무 표시가 없어 멈춘 것으로 보고됐다 — 그 몇 초는 대개 `git worktree add`
   *  의 체크아웃이다(server.ts 의 run-start 가 코디네이터보다 워크트리를 먼저 만든다). */
  const authoringOpen = authoring || asking !== null || answering !== null
  /** 그래프의 노드 버튼이 무언가를 조용히 버릴 수 있는 동안 — 위의 폼들에 더해 명령이 도는 중이다.
   *  이 동안은 노드 버튼(↗ 포함)을 전부 숨기고 배경 클릭으로 창을 닫지도 않는다: 다른 버튼을
   *  누르면 지금 쓰던 것을 잃고, 배경을 눌러 창을 닫으면 도는 명령의 결과를 아무도 보지 못한다
   *  (이 창을 새로 열지 않는 한 다시 알 길이 없다). */
  const formOpen = authoringOpen || busy !== null
  const box = useRef<HTMLDivElement | null>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('.detail-x'), onClose: () => !formOpen && onClose() })
  /** 띄우기 버튼을 보일 조건 — **넷 다** 참이어야 한다. 한 자리에 모아 두는 것은 하나만
   *  보고 고치면 나머지 조건을 깨뜨리기 쉬워서다.
   *
   *  1) 이 Run 의 동시 실행 한도(없으면 DEFAULT_CONCURRENCY, JobRow 의 주석과 같다)가 1 이하다.
   *     한도가 2 이상인 Run 은 모든 워커가 각자의 워크트리에서 돌고, 사람이 여기서 하나를 띄우면
   *     그것은 Run 워크트리로 간다(worker-start 의 기본값) — 통합 Task 가 도는 바로 그 폴더다.
   *     "병렬인데 한 폴더"라는 금지된 조합이 되고(coordinator/runScheduler 주석), 그 워커가 합칠
   *     자리에 커밋 안 된 변경을 남기면 나머지 워크트리를 합칠 자리가 없어진다. 렌더러는 Task
   *     워크트리의 이름을 지어 줄 수도 없다 — nameForTask(core/worktrees/naming.ts)가 node:path 를
   *     끌고 와 tsconfig.web.json 에 못 들어간다. 그래서 한도 2 이상인 Run 에서는 버튼 자체를 없앤다
   *     (스케줄러가 거기서 띄우는 것을 대신 맡는다). DEFAULT_CONCURRENCY 가 3 이므로 사이드바가
   *     기본값으로 만든 Run 에는 이 버튼이 나오지 않는다 — 대안(프로젝트 폴더로라도 억지로
   *     띄우기)을 만들지 않기로 한 결정이다.
   *
   *  2) **이 조건은 Task 로 내려갔다.** 예전에는 "이 Run 에 provider 가 있다" 였는데, provider 는
   *     이제 Run 이 아니라 Task 의 계정이 정한다. 그래서 같은 판단이 노드마다 필요하고, 아래
   *     showStart 가 그 Task 에 계정이 있는지 본다 — 계정이 없으면 worker-start 에 --agent 로
   *     지목할 provider 가 없어 눌려도 결코 되지 않는다. **schedule.ts 의 slotsToFill 이 이미 같은
   *     판단을 내려 두었다**(계정 없는 Task 는 고르지 않는다). 버튼을 그대로 두고 실패했을 때
   *     안내로 대신하는 것은 틀렸다 — "로그인된 계정이 없다"는 이 경우 거짓이고(계정은 있을 수
   *     있고, 없는 것은 이 Task 의 지정이다), 원인을 잘못 말하는 문구는 문구가 없는 것보다 나쁘다.
   *
   *  3) 이 Run 이 **예약 템플릿이 아니다.** 템플릿은 자신의 Task 를 돌리지 않는다 — 발화가 만든
   *     회차가 돈다. `worker-start` 가 이 조합을 거절하므로(server.ts) 버튼을 두면 서버가 반드시
   *     거절할 동작을 권하는 것이 되고, 무엇보다 그 거절이 없던 동안에는 눌리는 대로 템플릿의
   *     Task 가 terminal 이 되어 TTL 정리가 예약과 모든 회차를 30일 뒤에 지우는 경로가 열려
   *     있었다(store.ts). 이 창은 템플릿에서 **Task 를 짜는 자리**이고 돌리는 자리가 아니다.
   *     회차에서는 그대로 보인다 — 회차는 templateId 를 갖고 schedule 은 갖지 않는다.
   *
   *  4) 이 Run 이 **이미 시작했다** (`pendingStart` 가 없다). '실행' 버튼이 지키는 게이트가
   *     정확히 이것이다 — 사람이 Task 를 다 짜고 누르기 전까지는 아무것도 돌지 않아야 한다.
   *     pendingStart 인 Run 은 아직 워크트리도 없다(runScheduler 가 첫 슬롯을 채울 때 게으르게
   *     만든다) — 이 자리에서 버튼이 살아 있으면 `worker-start` 가 `--worktree` 없이 불려
   *     app-managed Run 을 워크트리 없이 세운 채 거절당하거나(server.ts 의 새 거절), 그 거절이
   *     없다면 프로젝트 폴더에서 돌았을 것이다 — 두 경우 다 '실행' 을 누르기 전에는 아무 노드
   *     버튼도 없어야 한다는 이 게이트의 존재 이유를 어긴다. */
  const canManualStart =
    (run?.concurrency ?? DEFAULT_CONCURRENCY) <= 1 &&
    run !== undefined &&
    run.schedule === undefined &&
    run.pendingStart !== true
  const keyOf = (e: JobEvent): string => `${e.kind}:${e.sourceId}`
  const toggle = (key: string): void =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const tasks = run?.tasks ?? []
  // 고른 Task 가 스냅샷에서 사라졌으면 필터도 없다 — 걸러 낸 목록이 영원히 비는 대신 전체를 그린다
  const selectedTask = tasks.find((tk) => tk.id === selected)
  const events = detail?.events ?? null
  const shown = selectedTask
    ? (events ?? []).filter((e) => e.taskId === selectedTask.id)
    : (events ?? [])
  const hidden = (events?.length ?? 0) - shown.length
  /** The selected Task's tokens, every attempt's (design §10): read when it is picked, then only when its status moved,
   *  at most every 30 seconds, as the Run's are. Kept with the Task it is for, so a newly picked Task never shows the
   *  last one's while its own is read; a read that failed keeps what is shown. */
  const [taskSpent, setTaskSpent] = useState<{ taskId: string; tokens?: TokenTotals } | null>(null)
  const selectedId = selectedTask?.id
  const selectedState = selectedTask?.status
  const lastTaskRead = useRef<ObserveRead | null>(null)
  /** The Task read again while its tokens keep changing (afterObserveRead), ended with the window. */
  const taskRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (taskRetryTimer.current !== null) clearTimeout(taskRetryTimer.current)
    },
    []
  )
  const [readTaskAgain, setReadTaskAgain] = useState(0)
  useEffect(() => {
    if (selectedId === undefined || selectedState === undefined) return
    const wait = observeReadDue(lastTaskRead.current, { target: selectedId, state: selectedState }, Date.now())
    if (wait === null) return
    if (wait > 0) {
      const timer = setTimeout(() => setReadTaskAgain((n) => n + 1), wait)
      return () => clearTimeout(timer)
    }
    const read = startObserveRead(lastTaskRead.current, { target: selectedId, state: selectedState }, Date.now())
    lastTaskRead.current = read
    void readTokens(door, runtimeId, 'tasks-get', selectedId)
      .catch(() => null)
      .then((body) => {
        if (!alive.current || lastTaskRead.current !== read) return
        const tokens = body === null ? undefined : tokensOf(body).tokens
        if (body !== null) setTaskSpent({ taskId: selectedId, ...(tokens ? { tokens } : {}) })
        // A Task's tokens go on after its status last moved too, as a Run's do (afterObserveRead)
        const out = afterObserveRead(read, body !== null, JSON.stringify(tokens ?? null))
        lastTaskRead.current = out.last
        if (taskRetryTimer.current !== null) clearTimeout(taskRetryTimer.current)
        taskRetryTimer.current = out.retryIn === null ? null : setTimeout(() => setReadTaskAgain((n) => n + 1), out.retryIn)
      })
  }, [selectedId, selectedState, readTaskAgain, runtimeId, door])
  const selectedTokens = taskSpent !== null && taskSpent.taskId === selectedId ? taskSpent.tokens : undefined
  const denyLine = denyCounts !== null ? wouldDenyLine(denyCounts, t) : null

  /** For what is said in minutes: how long the Run is under way, how long ago a computer was last heard of. */
  const [nowMs, setNowMs] = useState(() => Date.now())
  const counting = run?.computers !== undefined && run.outcome === 'running'
  useEffect(() => {
    if (!counting) return
    setNowMs(Date.now())
    const id = setInterval(() => setNowMs(Date.now()), 10_000)
    return () => clearInterval(id)
  }, [counting])
  const running = runningCount(tasks)
  const counts = HEAD_STATES.map(
    (status) => [status, tasks.filter((tk) => tk.status === status).length] as const
  ).filter(([, n]) => n > 0)

  /** 이벤트 앞의 표식. **Task 상태의 글리프를 빌려 쓴다** — 사람을 부르는 사건은 사이드바에서
   *  blocked 인 Task 가 쓰는 바로 그 모양이다. 나머지는 중립적인 점이고, 워커가 뜬 것만 열린 고리로
   *  구별한다: 그 줄에서만 세션 탭으로 갈 수 있다. */
  const markOf = (e: JobEvent): React.JSX.Element => {
    const callsForAPerson =
      e.kind === 'gate-opened' ||
      (e.kind === 'message' && CALLS_FOR_A_PERSON.has(e.messageType ?? 'status'))
    if (callsForAPerson) return <TaskIcon status="blocked" label={t(STATE_KEY.blocked)} />
    if (e.kind === 'dispatch-started') return <span className="detail-ring" />
    return <span className="detail-dot" />
  }

  /** 그래프 노드 클릭은 필터 하나만 뜻한다 — 같은 노드를 다시 누르면 풀린다.
   *
   *  **예전에는 뜻이 둘이었다**: 짓는 중이면 의존을 고르고, 아니면 필터였다. 의존이 폼의 셀렉트로
   *  가면서 그 분기가 없어졌고, 함께 없어진 것이 하나 더 있다 — 같은 노드가 "걸러 놓은 것"과
   *  "고른 의존" 두 표시를 동시에 달 수 있던 상태다(청록 링과 체크 글리프). 뜻이 하나면 표시도
   *  하나다.
   *
   *  **폼이 열려 있는 동안에는 클릭을 통째로 무시한다.** 노드 버튼들이 이 동안 전부 숨는 것
   *  (node() 의 `!formOpen &&`)과 같은 규칙이다 — 버튼만 숨기고 노드 자신의 onClick 을 그대로
   *  두면, 폼을 쓰는 중에 다른 노드를 눌러 필터 링을 조용히 옮길 수 있는 구멍이 남는다. 이 판단을
   *  Graph 안에 두지 않고 여기 두는 것은 Graph 는 그리기만 한다는 파일 머리말의 규칙이다. */
  const onNodeClick = (id: string): void => {
    if (formOpen) return
    setSelected((prev) => (prev === id ? null : id))
  }

  /** 계정을 고른다 — 스케줄러(src/core/orchestration/exec/dispatchLoop.ts 의 runScheduler)와 같은 방법이다: 계정 목록과
   *  로그인 여부를 병렬로 확인한 뒤 defaultAccountIdOf(그 규칙을 정하는 단 하나의 함수)에게
   *  넘긴다. 로그인 조회를 계정마다 차례로 기다리면 계정 수만큼 느려지므로 Promise.all 로 편다. */
  const accountFor = async (
    provider: Provider,
    assigned?: readonly string[]
  ): Promise<string | null> => {
    const list = await door.accounts()
    const loggedIn = await door.signedInIds(list)
    const picked = accountToDispatchOn({
      ...(assigned !== undefined ? { assigned } : {}),
      provider,
      accounts: list,
      loggedInIds: loggedIn
    })
    return picked.ok ? picked.accountId : null
  }

  /** 실행. **사이드바로 만든 Run 은 사람이 이것을 누를 때까지 돌지 않는다** — 예전에는 Task 를
   *  하나 만드는 순간 돌기 시작해서, 나머지를 짜는 동안 첫 Task 의 워커가 이미 일하고 있었다.
   *  게이트는 Run.pendingStart 이고 이 명령이 그것을 걷는다(server.ts 의 run-start).
   *
   *  **버튼은 pendingStart 일 때만 있다** — 코디네이터가 돌리는 Run 에는 그 칸이 없으므로 나타나지
   *  않는다. 앱이 그쪽 Run 을 함께 돌리면 같은 ready Task 를 두고 경합한다(Run.autoDispatch 주석).
   *
   *  실패는 toast 다 — 폼이 없는 단발 액션의 관례(startTask 와 같다). */
  const startRunNow = async (): Promise<void> => {
    setBusy(RUN_START)
    try {
      const reply = await door.command('run-start', { run: runId })
      if (reply.status >= 400) toast.error(replyNote(reply, t as never, t('jobs.run.startFailed')))
    } catch {
      toast.error(t('jobs.run.startFailed'))
    } finally {
      setBusy(null)
    }
  }

  /** 워커들이 워크트리에 남긴 일을 프로젝트 폴더로 합친다.
   *
   *  **자동으로 하지 않는 것이 이 버튼의 존재 이유다.** 병합은 사용자가 체크아웃해 둔 브랜치의
   *  작업 트리를 바꾸고, 사용자가 그 폴더에서 일하는 중일 수도 있다 — 충돌하면 그 트리가 반쯤
   *  병합된 상태로 남는다. 그래서 그 순간을 사람이 고른다.
   *
   *  성공해도 워크트리를 지우지 않는다(명령 쪽 주석). 폴더 정리는 삭제 모달의 체크박스다.
   *
   *  **`merged` 가 비면 다른 문구를 보인다.** 이 버튼은 `mergeCountOf`(발행 cwd 와 결과 브랜치를 센 값, 폴더가
   *  없어져도 줄지 않는다)로 나타나므로, 예약 회차가 걷혔거나 삭제 때 폴더가 이미 지워진 뒤에도
   *  눌릴 수 있다 — 그때 명령은 200 을 내지만 `merged: []` 다(server.ts 의 run-merge). 아무것도
   *  합치지 않았는데 "합쳤습니다" 토스트를 보이면 그 자체가 결함이다. */
  const mergeRunNow = async (): Promise<void> => {
    // **묻고 나서 합친다.** 이것은 사용자가 체크아웃해 둔 브랜치의 작업 트리를 바꾸는 유일한 버튼이고,
    // 되돌리려면 git 을 직접 써야 한다 — 버튼 하나 거리에 두기에는 너무 먼 결과다. 무엇이 일어나는지
    // (워크트리 몇 개가, 어느 자리로, 푸시는 하지 않는다는 것)를 그 자리에서 말한다.
    const count = mergeCountOf(run)
    if (
      !(await confirmModal({
        title: t('jobs.run.mergeConfirmTitle'),
        body: t('jobs.run.mergeConfirmBody', { count }),
        confirmLabel: t('jobs.run.merge')
      }))
    )
      return
    setBusy(RUN_MERGE)
    try {
      // A Job row's id is the Job's; run-merge needs the Run whose worktrees the button counted.
      const reply = await door.command('run-merge', { run: runIdToMerge(run, runId) })
      if (reply.status >= 400) {
        toast.error(mergeFailure(reply, t as never))
        return
      }
      const merged =
        typeof reply.body === 'object' && reply.body !== null && 'merged' in reply.body
          ? (reply.body as { merged: unknown }).merged
          : undefined
      // **몇 개를 합쳤는지 말한다.** 병합은 화면에 아무 변화를 남기지 않는다(워크트리도 Run 도 그대로
      // 다) — "합쳤습니다" 만으로는 눌린 것인지 확인할 수 없어 사람이 같은 버튼을 여러 번 누른다.
      // 실제로 그랬다. 수는 명령이 돌려준 것이다(사라진 폴더를 건너뛴 뒤의 수), 넘긴 수가 아니다.
      const mergedCount = Array.isArray(merged) ? merged.length : count
      toast.success(
        mergedCount === 0
          ? t('jobs.run.mergeNothing')
          : t('jobs.run.merged', { count: mergedCount })
      )
      // **커밋되지 않은 변경은 합쳐지지 않았다.** git 은 커밋만 옮긴다 — 워커가 파일을 고쳐 놓고
      // 커밋하지 않았으면 그 일은 워크트리에만 있고, 병합을 성공으로 읽은 사람이 폴더를 지우는
      // 순간 사라진다. 앱은 워커에게 커밋을 지시하지만 지켰는지 확인하지 않으므로, 이 자리가 그
      // 사실이 사람에게 닿는 유일한 곳이다.
      //
      // 성공 토스트와 **따로** 띄운다. toast 는 error 만 스스로 사라지지 않으므로(lib/toast) 놓쳐서는
      // 안 되는 쪽을 그것으로 보낸다 — 문구가 실패가 아니라 남은 것을 말한다.
      const uncommitted =
        typeof reply.body === 'object' && reply.body !== null && 'uncommitted' in reply.body
          ? (reply.body as { uncommitted: unknown }).uncommitted
          : 0
      if (typeof uncommitted === 'number' && uncommitted > 0)
        toast.error(t('jobs.run.mergeUncommitted', { count: uncommitted }))
      // git status did not answer for these worktrees — their uncommitted changes are unknown, not 0,
      // and the same folder-deletion risk applies, so this is said just as loudly.
      const unchecked =
        typeof reply.body === 'object' && reply.body !== null && 'uncommittedUnchecked' in reply.body
          ? (reply.body as { uncommittedUnchecked: unknown }).uncommittedUnchecked
          : undefined
      if (Array.isArray(unchecked) && unchecked.length > 0)
        toast.error(t('jobs.run.mergeUncommittedUnknown', { count: unchecked.length }))
    } catch {
      toast.error(t('jobs.run.mergeFailed', { reason: '' }))
    } finally {
      setBusy(null)
    }
  }

  /** 띄우기. ready·pending 에서만 보이고(Graph.node), canManualStart 가 아니면 버튼 자체가 없다.
   *  **worktree 를 보내지 않는다** — 이 버튼은 워커가 어디서 도는지를 정하지 않는다. 그 결정은
   *  Run 의 것이고 worker-start 안에 산다(server.ts 의 기본값: 이 Run 의 워크트리). */
  const startTask = async (taskId: string): Promise<void> => {
    setBusy(taskId)
    try {
      // **이 Task 에 지정된 계정을 지킨다.** 스케줄러와 같은 판정을 쓴다(accountToDispatchOn) —
      // 두 경로가 다른 계정을 고르면 같은 Task 가 누가 띄웠는지에 따라 다른 계정에서 돌게 된다.
      // 지정이 목록이면 그 첫 계정으로 띄운다(판정이 그렇게 답한다) — 갈아탈 순서는 이 명령이
      // 정하지 않는다: worker-start 를 받은 배선이 Task.accountIds 로 체인을 만든다(ipc.ts).
      //
      // **provider 도 그 첫 계정에서 나온다**(Task.accountIds). 계정 없는 Task 는 showStart 가
      // 이미 버튼을 지워 이 자리에 닿지 못한다 — 아래 확인은 그 상태가 불가능함을 다시 강제하는
      // 것이 아니라, 페인트와 클릭 사이에 스냅숏이 바뀌는 좁은 창에 대한 방어다.
      const assigned = tasks.find((tk) => tk.id === taskId)?.accountIds
      const first = assigned?.length ? (accounts ?? []).find((a) => a.id === assigned[0]) : undefined
      const provider = first ? providerOf(first) : null
      const accountId = provider ? await accountFor(provider, assigned) : null
      if (!provider || !accountId) {
        // 폼이 없는 단발 액션의 실패라 toast 로 보낸다(gateError 의 주석과 같은 규칙) —
        // 계정을 못 찾은 경우도 같은 안내다(worker-start 를 부를 수 없다는 결과가 같다).
        toast.error(t('session.resume.noLoggedInAccounts'))
        return
      }
      const reply = await door.command('worker-start', {
        taskId,
        agent: provider,
        account: accountId
      })
      if (reply.status >= 400) toast.error(replyNote(reply, t as never, t('jobs.node.failed')))
    } catch {
      toast.error(t('jobs.node.failed'))
    } finally {
      setBusy(null)
    }
  }

  /** 멈추기. **worker-stop 은 Task id 가 아니라 Dispatch id 를 요구한다**(server.ts 의
   *  `str(args.dispatch)`) — 그래서 dispatch-show 로 이 Task 의 열린 Dispatch 를 먼저 찾는다.
   *  dispatch-show 는 읽기만 하는 명령이지만 "UI 는 orch.command 만 부른다" 규칙과 부딪히지
   *  않는다 — 그 규칙은 오케스트레이션 상태를 바꾸는 통로에 대한 것이고, 이 조회는 CLI 도 쓰는
   *  같은 명령 표면을 그대로 쓸 뿐 새 통로를 열지 않는다. */
  const stopTask = async (taskId: string): Promise<void> => {
    setBusy(taskId)
    try {
      const shown = await door.command('dispatch-show', { task: taskId })
      if (shown.status >= 400) {
        toast.error(t('jobs.node.failed'))
        return
      }
      const open = (shown.body as Dispatch[]).find((d) => !d.outcome && !d.endedAt)
      // 멈추기 버튼은 열린 Dispatch 가 있을 때만 보이므로(provider 의 유무로 안다) 보통은
      // 반드시 찾는다 — 그 사이 워커가 스스로 끝났을 수는 있으니 방어적으로만 확인한다.
      if (!open) {
        toast.error(t('jobs.node.failed'))
        return
      }
      const reply = await door.command('worker-stop', { dispatch: open.id })
      // The refusal's own words, not only "could not": a stop refused because the worker is still
      // starting, or because the Host could not confirm the kill, says what to do next.
      if (reply.status >= 400) {
        const why = (reply.body as { error?: unknown } | null)?.error
        toast.error(replyNote(reply, t as never, typeof why === 'string' ? t('jobs.node.stopFailed', { detail: why }) : t('jobs.node.failed')))
      }
    } catch (err) {
      toast.error(t('jobs.node.stopFailed', { detail: errText(err) }))
    } finally {
      setBusy(null)
    }
  }

  /** 자동 수정 중지 (설계 §4.1 의 V3). 명세 §29 의 `Stop Auto-Fix` 다.
   *
   *  **묻고 나서 멈춘다.** 되돌릴 수 없다 — 서버에 `--convergence on` 이 없다("Task 는 Run 을
   *  따른다"). 되돌릴 수 없는 버튼을 클릭 한 번 거리에 두지 않는 것은 위 mergeRunNow 와 같은
   *  규칙이고, 확인 창이 그 사실을 말하는 것이 이 창이 있는 이유다. 함께 말하는 둘째: 지금 도는
   *  수리는 끝까지 가고 그 판정이 Gate 로 온다 — 누르는 순간 워커가 죽는 것이 아니다. */
  const stopConvergence = async (taskId: string): Promise<void> => {
    if (
      !(await confirmModal({
        title: t('jobs.convergence.stopConfirmTitle'),
        body: t('jobs.convergence.stopConfirmBody'),
        confirmLabel: t('jobs.convergence.stop')
      }))
    )
      return
    setBusy(taskId)
    try {
      const reply = await door.command('task-update', {
        id: taskId,
        convergence: 'off'
      })
      if (reply.status >= 400) toast.error(replyNote(reply, t as never, t('jobs.node.failed')))
    } catch {
      toast.error(t('jobs.node.failed'))
    } finally {
      setBusy(null)
    }
  }

  /** 다시 띄우기. task-update 로 상태를 ready 로 되돌린다 — 전이표(dispatched 에는 dispatched 가
   *  없다)를 일부러 우회하는 사람의 손보기 명령이다. **대가:** consecutiveFailures 도 함께 0 으로
   *  돌아간다 — task-update 가 회로 차단을 여는 유일한 길이라 그렇게 만들어져 있다. 실패 횟수를
   *  건드리지 않고 상태만 되돌리려면 명령 표면을 나눠야 하고, 이 슬라이스는 그것을 하지 않는다. */
  const restartTask = async (taskId: string): Promise<void> => {
    setBusy(taskId)
    try {
      const reply = await door.command('task-update', {
        id: taskId,
        status: 'ready'
      })
      if (reply.status >= 400) toast.error(replyNote(reply, t as never, t('jobs.node.failed')))
    } catch {
      toast.error(t('jobs.node.failed'))
    } finally {
      setBusy(null)
    }
  }

  /** 물어보기의 제출. asking 이 성공했을 때만 null 로 돌아간다 — NewTaskModal.onCreated 와 같은
   *  관례로, 실패하면 폼(과 이미 쓴 질문)이 그대로 남아야 사람이 다시 쓰지 않아도 된다. 이
   *  실패만 인라인(gateError)이다 — 이 액션에는 폼이 있고, 나머지 셋에는 없다. */
  const askQuestion = async (): Promise<void> => {
    const taskId = asking
    const trimmed = question.trim()
    if (taskId === null || !trimmed) return
    setBusy(taskId)
    setGateError(null)
    try {
      const reply = await door.command('gate-create', {
        task: taskId,
        question: trimmed
      })
      if (reply.status >= 400) {
        setGateError(replyNote(reply, t as never, t('jobs.node.failed')))
        return
      }
      setAsking(null)
      setQuestion('')
    } catch {
      setGateError(t('jobs.node.failed'))
    } finally {
      setBusy(null)
    }
  }

  /** 물어보기 폼을 닫는다(취소든 배경 클릭이든) — busy 인 동안은 막는다. NewTaskModal.tsx 의
   *  `!busy && onClose()` 와 같은 관례다: 제출이 도는 동안 닫으면 그 요청이 끝났을 때 아무도
   *  결과를 보지 못한다. */
  const cancelAsk = (): void => {
    if (busy !== null) return
    setAsking(null)
    setQuestion('')
  }

  /** Gate 에 답한다. **선택지 버튼도 이것을 부른다** — 그 버튼은 라벨이 아니라 선택지 값을 resolution 으로
   *  보낸다(GateAnswer: a check-unavailable or exhausted choice is shown in this app's words, and sent as its option).
   *
   *  풀린 뒤 Task 를 어디로 보낼지는 core 가 이미 정해 두었다(resolveGate) — blocked 에서 곧바로
   *  ready 로 올리지 않고 pending 으로 내린 뒤 recomputeReady 가 판단한다. 여기서 그 판단을
   *  다시 하지 않는다.
   *
   *  askQuestion 과 같은 관례: 성공했을 때만 폼을 닫는다. 실패하면 쓴 답이 남아야 다시 쓰지 않는다.
   *
   *  `github`: a GitHub question, whose answer goes to the Host; its refusal is said in its words (G7a final review I1). */
  const resolveGate = async (gateId: string, resolution: string, github = false): Promise<void> => {
    const taskId = answering
    const trimmed = resolution.trim()
    if (taskId === null || !trimmed) return
    setBusy(taskId)
    setGateError(null)
    try {
      const reply = await door.command('gate-resolve', {
        id: gateId,
        resolution: trimmed
      })
      if (reply.status >= 400) {
        setGateError(replyNote(reply, t as never, t('jobs.node.failed'), { reason: github }))
        return
      }
      // 설계 §5(V4): 소진 Gate 에 "한 번 더 수정" 으로 답했는데 그 수정을 열지 못하는 경우가 있다 —
      // 이 Task 를 막는 다른 Gate 가 이미 열려 있으면 repairOnce 는 아무것도 열지 못한다. 서버는 이
      // Gate 자체는 정상적으로 풀렸으므로 200 을 주고, 그 사실을 본문에만 싣는다(server.ts 의
      // gate-resolve). 그 본문을 여기서 버리던 동안, 사람이 누른 버튼은 아무 일도 하지 않은 채
      // 성공한 것처럼 보였다 — 이 화면이 지금 하는 유일한 거짓말이었다.
      //
      // Gate 는 실제로 풀렸으므로 answering 은 닫는다. 남기면 이미 없는 Gate 에 다시 답하라고
      // 내미는 꼴이 된다. 실패는 그 옆에 남는 줄로 말한다.
      const body = reply.body as { retryOnceFailed?: unknown } | null
      const retryFailed = typeof body?.retryOnceFailed === 'string' ? body.retryOnceFailed : null
      setAnswering(null)
      setAnswer('')
      if (retryFailed !== null) {
        setGateError(t('jobs.convergence.retryOnceFailed', { reason: retryFailed }))
        return
      }
    } catch {
      setGateError(t('jobs.node.failed'))
    } finally {
      setBusy(null)
    }
  }

  const cancelAnswer = (): void => {
    if (busy !== null) return
    setAnswering(null)
    setAnswer('')
  }

  const movingTask = tasks.find((tk) => tk.id === moving)
  return (
    <>
    <div className="modal-backdrop" {...backdropProps(() => !formOpen && onClose())}>
      <div ref={box} className="modal run-detail" role="dialog" aria-modal="true" aria-label={run ? jobName(run) : undefined} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        {/* 머리말이 없다 — Job 의 이름(jobName: 티켓에서 만든 Job 은 티켓 제목, 아니면 목표)이 제목이고, 그 옆의 아이콘과 숫자가 상태를 말한다 */}
        <div className="detail-head">
          <h2 title={run?.objective}>{run ? jobName(run) : ''}</h2>
          <SourceChip source={run?.source} />
          {run?.agentProfileId !== undefined && <AgentProfileChip id={run.agentProfileId} />}
          {running > 0 && (
            <span className="jobs-count">
              <RunIcon kind="running" label={t('jobs.run.running')} />
              <span>{running}</span>
            </span>
          )}
          {counts.map(([status, n]) => (
            <span key={status} className="jobs-count">
              <TaskIcon status={status} label={t(STATE_KEY[status])} />
              <span>{n}</span>
            </span>
          ))}
          {run?.computers !== undefined && <span className="detail-computers">{computersText(run, events, nowMs, t as Translate)}</span>}
          {/* 창을 닫는다. **폼이 열려 있는 동안은 숨는다** — 노드 버튼들과 같은 규칙이고(node() 의
              `!formOpen &&`) 이유가 하나 더 있다: 폼 자신도 오른쪽 위에 ✕ 를 갖고 있어서
              (NewTaskModal 의 .detail-clear) 둘이 함께 보이면 어느 ✕ 가 무엇을 닫는지 알 수 없다.
              폼이 열린 동안 나가는 길은 그 폼의 취소 하나다.
              한때 이 자리가 왼쪽 아래의 `닫기` 버튼이었고 formOpen 이면 disabled 였다. 죽은 버튼이
              폼의 취소·추가 옆에 서서 세 버튼처럼 읽혔고, 무엇에 쓰는 것이냐는 질문을 받았다 —
              같은 가드를 이 파일이 세 자리에서 이미 "숨긴다"로 쓰고 있었는데 이 자리만 달랐다. */}
          {!formOpen && (
            <button
              className="detail-x"
              title={t('jobs.timeline.close')}
              aria-label={t('jobs.timeline.close')}
              onClick={onClose}
            >
              <X size={13} />
            </button>
          )}
        </div>
        {/* What the Run spent and what its rules would have denied (observe mode design §10, §11). The tokens are the
            Tasks' sum, the coordinator's apart under its own name; that input counts cached input is said once, as text
            beside them so a screen reader reads it too. No money: cost is not known. */}
        {(spent.tokens !== undefined || spent.coordinatorTokens !== undefined || (denyLine !== null && onOpenAuditLogs !== undefined)) && (
          <div className="detail-observe">
            {(spent.tokens !== undefined || spent.coordinatorTokens !== undefined) && (
              <span className="detail-observe-tokens">
                {spent.tokens !== undefined && <span>{t('jobs.detail.tokens', tokenParams(spent.tokens))}</span>}
                {spent.coordinatorTokens !== undefined && <span>{t('jobs.detail.coordinatorTokens', tokenParams(spent.coordinatorTokens))}</span>}
                <span className="detail-observe-note">{t('jobs.detail.tokensCached')}</span>
              </span>
            )}
            {denyLine !== null && onOpenAuditLogs !== undefined && (
              <span className="detail-observe-deny">
                <span>{denyLine}</span>
                {/* Leaves this window, so not while a form here holds something unsent (formOpen) */}
                {!formOpen && (
                  <button className="detail-observe-link" onClick={() => onOpenAuditLogs({ ...target, name: run ? jobName(run) : targetId })}>
                    {t('jobs.detail.wouldDenyOpen')}
                  </button>
                )}
              </span>
            )}
          </div>
        )}
        {reportView.kind === 'ok' && (
          <RunReportCard report={reportView.report} comment={reportView.comment} accounts={accounts} onCopy={copyReport} />
        )}
        {/* flex: 1; min-height: 0 이 styles.css 에 있다 — 없으면 아래의 두 칸이 줄지 않아 모달 밖으로
            넘치고 닫기 버튼이 밀려난다. 이 저장소가 실제로 그 결함을 냈던 자리다 */}
        <div className="detail-body">
          <div className="detail-graph">
            {/* 짓는 동안(또는 질문을 쓰는 동안)에는 치운다 — 질문을 쓰는 중에 누르면 아래 칸이
                통째로 NewTaskModal 로 바뀌어 아직 안 보낸 질문을 잃고, Task 를 짓는 중에 누르면
                폼이 다시 그려져 채워 둔 것을 잃는다. 이 버튼이 여는 것은 새 창이 아니라 아래 칸
                (.detail-events)의 두 번째 모습이다: 그래프는 그대로 보이고 아래만 바뀐다. */}
            {lockedReason !== undefined && <p className="jobs-disabled-reason">{lockedReason}</p>}
            {run?.coordinatorNoTools === true && <p className="jobs-disabled-reason">{t('jobs.run.coordinatorNoTools')}</p>}
            {!authoringOpen && (
              <div className="detail-graph-head">
                {/* 명령이 도는 동안 이 줄은 남지만(authoringOpen 의 주석), 그 동안 Task 를 짓기
                    시작하면 폼이 열리며 줄이 사라지고 도는 명령의 결과를 아무도 보지 못한다 —
                    실행·병합이 busy 를 잠그는 것과 같은 이유다. */}
                <button
                  className="jobs-new"
                  disabled={lockedReason !== undefined || busy !== null}
                  title={lockedReason}
                  onClick={() => setAuthoring(true)}
                >
                  + {t('jobs.task.new')}
                </button>
                {/* Task 를 다 짜고 누르는 버튼. **Task 가 없으면 잠근다** — 빈 Run 을 시작하면
                    pendingStart 만 걷히고 아무 일도 일어나지 않아, 눌렀는데 아무 반응이 없는
                    자리가 된다. 누르면 게이트가 걷히고 이 버튼도 사라진다(run.pendingStart 가
                    조건이다). */}
                {run?.pendingStart && (
                  <button
                    className="jobs-new primary"
                    disabled={lockedReason !== undefined || busy === RUN_START || tasks.length === 0}
                    title={lockedReason ?? t('jobs.run.startHint')}
                    onClick={() => void startRunNow()}
                  >
                    {/* 도는 동안은 회전과 문구로 바뀐다. **이 버튼에만 둔다** — 여기서 기다리는
                        것은 워크트리 체크아웃이라 초 단위이고(authoringOpen 의 주석), 병합은
                        묻는 모달을 한 번 지나므로 누른 직후가 빈 화면이 아니다. */}
                    {busy === RUN_START ? (
                      <>
                        <span className="loading-spinner" aria-hidden="true" />
                        {t('jobs.run.starting')}
                      </>
                    ) : (
                      t('jobs.run.start')
                    )}
                  </button>
                )}
                {/* **예약에서는 아이콘 토글 하나가 그 자리를 대신한다.** 시작과 재생이 같은 동작이라
                    (둘 다 pendingStart 를 걷는다) 한 번도 돌리지 않은 템플릿에도 ▶ 가 맞다. 둘을
                    따로 두면 "시작" 과 "재생" 이 다른 일처럼 보이고, 실제로는 같은 명령이다. */}
                {/* 워커의 일을 프로젝트 폴더로 가져오는 자리. **예약 템플릿에는 없다** — 템플릿은
                    돌지 않으므로 합칠 것이 없다(회차의 워크트리는 완료되면 앱이 걷는다). 워크트리를
                    쓰지 않은 Run 에도 없다 — 삭제 모달의 병합 체크박스와 같은 근거를 쓴다. */}
                {run !== undefined &&
                  run.schedule === undefined &&
                  mergeCountOf(run) > 0 && (
                    <button
                      className="jobs-new"
                      disabled={lockedReason !== undefined || busy === RUN_MERGE}
                      title={lockedReason ?? t('jobs.run.mergeHint', { count: mergeCountOf(run) })}
                      onClick={() => void mergeRunNow()}
                    >
                      {t('jobs.run.merge')}
                    </button>
                  )}
                {door.runtimeId === undefined && run !== undefined && run.placed !== true && (paired || spread) && (
                  <button className="jobs-new" disabled={lockedReason !== undefined} title={lockedReason} onClick={() => setChoosing(true)}>
                    {t('jobs.computers.title')}
                  </button>
                )}
              </div>
            )}
            <Graph
              tasks={tasks}
              layers={detail?.layers ?? []}
              deps={detail?.deps ?? {}}
              cyclic={detail?.cyclic ?? []}
              selected={selectedTask?.id}
              onSelect={onNodeClick}
              canOpenSession={canOpenSession}
              onOpenSession={onOpenSession}
              onOpenRemote={onOpenRemote}
              canManualStart={canManualStart}
              formOpen={formOpen}
              lockedReason={lockedReason}
              onStart={(taskId) => void startTask(taskId)}
              onStop={(taskId) => void stopTask(taskId)}
              onGate={(taskId) => {
                setAsking(taskId)
                setQuestion('')
                setGateError(null)
              }}
              onAnswer={(taskId) => {
                setAnswering(taskId)
                setAnswer('')
                setGateError(null)
              }}
              onRestart={(taskId) => void restartTask(taskId)}
              onStopConvergence={(taskId) => void stopConvergence(taskId)}
            />
          </div>
          <div className="detail-events">
            {authoring ? (
              // **계정을 provider 로 걸러 보내지 않는다** — 이 폼에서 고른 첫 계정이 provider 를
              // 정하므로(Task.accountIds), 걸러 보낼 기준이 이 시점에 없다. 두 번째 칸부터 첫
              // 계정의 provider 로 좁히는 일은 폼 안에서 한다.
              <NewTaskModal
                door={door}
                runId={runId}
                tasks={tasks}
                accounts={accounts}
                runConfigs={runConfigs === null ? null : checkChoicesOf(runConfigs, checkPlugins, t)}
                {...(run?.agentProfileId !== undefined ? { jobAgentProfileId: run.agentProfileId } : {})}
                {...(jobModelProfileName !== undefined ? { jobModelProfileName } : {})}
                {...(spread ? { jobId } : {})}
                onClose={() => setAuthoring(false)}
                onCreated={() => setAuthoring(false)}
              />
            ) : answering !== null ? (
              (() => {
                // 답할 Gate 는 스냅숏에서 다시 찾는다 — 폼을 연 뒤에 그 Gate 가 풀렸을 수 있고
                // (코디네이터나 CLI 가 답할 수 있다), 그때 열어 둔 id 로 보내면 이미 끝난 것을
                // 다시 푼다. 사라졌으면 폼을 그리지 않고 원래 화면으로 돌아간다.
                const asked = tasks.find((tk) => tk.id === answering)
                const gate = asked?.gate
                if (!gate) return <></>
                return (
                  <GateAnswer
                    gate={gate}
                    {...(asked.computer?.name !== undefined ? { from: `${asked.title} · ${asked.computer.name}` } : {})}
                    answer={answer}
                    busy={busy !== null}
                    error={gateError}
                    onAnswer={setAnswer}
                    onResolve={(resolution) => void resolveGate(gate.id, resolution, isGitHubGateKind(gate.kind))}
                    onCancel={cancelAnswer}
                  />
                )
              })()
            ) : asking !== null ? (
              <>
                {/* .detail-filter/.detail-clear 를 NewTaskModal 과 같이 빌린다 — 무엇을 하고 있는지
                    보여 주던 자리를 그대로 쓴다 */}
                <div className="detail-filter">
                  <b>{t('jobs.node.gate')}</b>
                  <button
                    className="detail-clear"
                    title={t('common.cancel')}
                    aria-label={t('common.cancel')}
                    onClick={cancelAsk}
                  >
                    <X size={12} />
                  </button>
                </div>
                <div className="detail-task-fields">
                  <div className="field">
                    <label>{t('jobs.node.gateQuestion')}</label>
                    <textarea
                      rows={4}
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      autoFocus
                    />
                  </div>
                  {/* NewTaskModal 과 같은 자리 — 이 폼에만 있는 실패는 이 폼 안에서 죽는다 */}
                  {gateError && <p className="warn">{gateError}</p>}
                </div>
                <div className="row right">
                  <button onClick={cancelAsk} disabled={busy !== null}>
                    {t('common.cancel')}
                  </button>
                  <button
                    className="primary"
                    disabled={busy !== null || !question.trim()}
                    onClick={() => void askQuestion()}
                  >
                    {t('jobs.node.gate')}
                  </button>
                </div>
              </>
            ) : (
              <>
                {selectedTask && (
                  <div className="detail-filter">
                    <TaskGlyph task={selectedTask} />
                    <b>{taskTitleOf(selectedTask, t as never)}</b>
                    <TaskComputerChips task={selectedTask} />
                    {/* 지정된 계정. **지정이 있을 때만 그린다** — 없는 것이 보통이라 "기본 계정"을
                        늘 적으면 이 줄이 그 낱말로 채워지고, 정작 지정된 Task 가 눈에 안 띈다.
                        그래서 이 칩이 있다는 것 자체가 "이 Task 는 계정이 못박혀 있다"는 뜻이다.
                        이름을 못 찾으면 id 를 적는다 — 지워진 계정을 가리키는 지정이고, 그것을
                        감추면 왜 이 Task 가 Gate 로 가는지 화면에 남지 않는다.
                        여럿이면 적은 순서대로 ' → ' 로 잇는다 — 그것이 한도에 걸렸을 때 갈아탈
                        순서이고, 세션 탭의 롤링 툴팁이 같은 모양으로 그 순서를 적는다. */}
                    {selectedTask.accountIds !== undefined && (
                      <span
                        className="detail-chip"
                        title={t('jobs.task.accountHint')}
                      >
                        {selectedTask.accountIds
                          .map((id) => accounts?.find((a) => a.id === id)?.label ?? id)
                          .join(' → ')}
                      </span>
                    )}
                    {/* The Task's tokens, every attempt's (observe mode design §10) */}
                    {selectedTokens !== undefined && (
                      <span className="detail-chip" title={t('jobs.detail.taskTokensTitle', tokenParams(selectedTokens))}>
                        {t('jobs.detail.taskTokens', tokenParams(selectedTokens))}
                      </span>
                    )}
                    <button
                      className="detail-clear"
                      title={t('jobs.detail.clearFilter')}
                      aria-label={t('jobs.detail.clearFilter')}
                      onClick={() => setSelected(null)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
                {/* 고른 Task 의 완료 상세 — 왜 못 넘었는가(설계 §2). 필터 줄 바로 아래, 이벤트
                    목록 위다: 이벤트는 "무슨 일이 있었나" 이고 이것은 "지금 무엇이 막고 있나" 라,
                    찾는 사람이 스크롤하지 않고 만나야 하는 쪽이 이것이다. */}
                {/* A lifecycle Run's GitHub side (G7b, design §8): the pull request, its checks, where Astera stands */}
                {run?.github && (
                  <GitHubBlock github={run.github} noLocalCheck={run.githubNoLocalCheck === true} onOpen={(url) => void window.api.system.openExternal(url)} />
                )}
                {selectedTask && (
                  <LostTaskNotice
                    task={selectedTask}
                    nowMs={nowMs}
                    {...(spread && (run.computers ?? 0) > 1 ? { onMove: () => setMoving(selectedTask.id) } : {})}
                    disabledReason={lockedReason}
                  />
                )}
                {/* An external agent's permission request (Phase 5 A1), answered here by the person: every Task of the Run
                    that waits on one, so it is seen without choosing the Task first */}
                {tasks
                  .filter((tk) => tk.permissionAsk !== undefined)
                  .map((tk) => (
                    <PermissionAsk key={tk.permissionAsk!.id} task={tk} door={door} />
                  ))}
                {selectedTask && (
                  <CompletionBlock projectPath={projectPath} runId={runId} taskId={selectedTask.id} completed={selectedTask.status === 'completed'} recheckAt={selectedTask.recheckAt} runtimeId={runtimeId} />
                )}
                {/* The videos and images the Task made (mobile outputs design §6) */}
                {selectedTask && (
                  <TaskOutputs door={door} task={selectedTask} {...(runtimeName !== undefined ? { runtimeName } : {})} onOpenMedia={onOpenMedia} onOpenTaskMedia={onOpenTaskMedia} />
                )}
                {/* What the Task, or with none chosen the whole Run, changed (Phase 10): from git where the Run lives,
                    beside what its workers reported. */}
                <ChangedFilesBlock door={door} runId={runId} {...(selectedTask ? { taskId: selectedTask.id } : {})} away={workingOn(tasks, selectedTask?.id ?? null)} reviewOn={reviewOn} onDraftRepair={onDraftRepair} taskTitleOf={(id) => tasks.find((tk) => tk.id === id)?.title} onFixFinding={onFixFinding ? (f, path) => onFixFinding(f, path, { job: run ? jobName(run) : runId, task: tasks.find((tk) => tk.id === f.taskId)?.title ?? f.taskId }) : undefined} />
                <JournalBusy journal={detail?.journal} />
                <div className="detail-list">
                  {/* 목록은 오래된 것이 위다 — 더 오래된 저널 줄을 부르는 자리도 맨 위다 */}
                  <JournalOlder journal={detail?.journal} onShowOlder={onShowOlderJournal} />
                  {events !== null && shown.length === 0 && (
                    <p className="modal-hint">{t('jobs.timeline.empty')}</p>
                  )}
                  {shown.map((e) => {
                    const key = keyOf(e)
                    const expanded = open.has(key)
                    const sessionId =
                      e.sessionId && canOpenSession(e.sessionId) ? e.sessionId : undefined
                    // dispatch-started 의 요약은 provider 이름 그대로다(timeline.ts) — 배지가 이미
                    // 그것을 적고 있으므로 아래 줄에는 그 시도가 돈 모델만 적는다(startedSummary)
                    // limit-hit·resumed 의 요약은 원시 계정 id 다(timeline.ts — core 는 계정 라벨을
                    // 모르므로 id 만 실었다). 지워진 계정이면 accounts 에 없고, 그때 id 를 그대로
                    // 그리면 uuid 가 보인다 — 라벨을 못 찾으면 아무것도 그리지 않는다(uuid 보다 낫다).
                    // A recovery summary is a strategy name; RECOVERY_LABEL above turns it into words.
                    const recoveryKey = e.kind === 'recovery' ? RECOVERY_LABEL[e.summary] : undefined
                    const summary =
                      e.kind === 'dispatch-started'
                        ? startedSummary(e, t as Translate)
                        : // A Task added line's summary is the Task's title, the lifecycle Task's translated (final review I2)
                          e.kind === 'task-created'
                          ? eventTitleOf(e, run?.tasks ?? [], t as never)
                        : e.kind === 'limit-hit' || e.kind === 'resumed'
                          ? (accounts?.find((a) => a.id === e.summary)?.label ?? '')
                          : recoveryKey
                            ? t(recoveryKey)
                            : // A withdrawal says why in the app's language (G7b); the summary is the Host's code
                              e.kind === 'github-invalidated' && e.github?.reason
                              ? t(invalidatedReasonKey(e.github.reason))
                              : e.summary
                    return (
                      <div key={key} className="detail-event">
                        <div
                          className={`detail-ev${e.body ? ' has-body' : ''}`}
                          onClick={e.body ? () => toggle(key) : undefined}
                        >
                          <span className="detail-at">{timeOf(e.at)}</span>
                          <span className="detail-mark">{markOf(e)}</span>
                          <div className="detail-ev-main">
                            <div className="detail-eh">
                              <b className={e.kind === 'remote-lost' ? 'is-lost' : undefined}>{eventLabelOf(e, t as Translate)}</b>
                              {externalNameOf(e) !== undefined ? (
                                <span className="detail-chip" title={externalNameOf(e)}>
                                  {reviewerChipName(externalNameOf(e) ?? '')}
                                </span>
                              ) : (
                                e.provider && <span className="detail-chip provider">{e.provider}</span>
                              )}
                              {e.retry && (
                                <span className="detail-chip retry">{t('jobs.timeline.retry')}</span>
                              )}
                              {e.review && (
                                <span className="detail-chip review">{t('jobs.event.review')}</span>
                              )}
                              {/* 설계 §3(V2): 왜 다시 띄웠는지. 검사가 실패해서인지 검토가 지적해서인지를
                                  말하지 않으면 이 줄은 앞의 구현 줄과 구별되지 않는다 */}
                              {e.repair && (
                                <span className="detail-chip repair">
                                  {t(
                                    e.repair === 'check-failure'
                                      ? 'jobs.event.repairCheck'
                                      : 'jobs.event.repairReview'
                                  )}
                                </span>
                              )}
                              {/* 결과가 실린 메시지에만 나온다. **이 줄이 워커가 실패를 보고했다는
                                  사실의 유일한 기록이다** — applyWorkerDone 은 두 번째 메시지를
                                  만들지 않고, 타임라인에는 Task 상태 변화 이벤트가 없다 */}
                              {e.outcome && (
                                <span className={`detail-outcome o-${e.outcome}`}>
                                  {t(
                                    e.outcome === 'succeeded'
                                      ? 'jobs.event.succeeded'
                                      : 'jobs.event.outcomeFailed'
                                  )}
                                </span>
                              )}
                              {/* 어느 Task 의 일인가. 걸러 놓은 동안에는 위의 필터 줄이 이미 같은
                                  말을 하고 있어서 적지 않는다 */}
                              {!selectedTask && e.taskTitle && (
                                <span className="detail-ev-task" title={eventTitleOf(e, run?.tasks ?? [], t as never)}>
                                  {eventTitleOf(e, run?.tasks ?? [], t as never)}
                                </span>
                              )}
                              {sessionId && (
                                <button
                                  className="detail-jump"
                                  title={t('jobs.timeline.openSession')}
                                  aria-label={t('jobs.timeline.openSession')}
                                  onClick={(ev) => {
                                    ev.stopPropagation() // 펼치기와 겹치지 않게 한다
                                    onOpenSession(sessionId)
                                  }}
                                >
                                  <ArrowUpRight size={12} />
                                </button>
                              )}
                            </div>
                            {summary && (
                              <div className="detail-summary" title={summary}>
                                {summary}
                              </div>
                            )}
                          </div>
                        </div>
                        {expanded && e.body && <pre className="detail-ev-body">{e.body}</pre>}
                      </div>
                    )
                  })}
                </div>
                {/* 가려진 개수. 이것이 없으면 걸러 놓은 화면과 이벤트가 원래 적은 Run 이 같아
                    보인다 */}
                {selectedTask && hidden > 0 && (
                  <p className="detail-hidden">{t('jobs.detail.hidden', { count: hidden })}</p>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
    {choosing && <JobComputersDialog door={door} jobId={jobId} onClose={() => setChoosing(false)} />}
    {movingTask && (
      <MoveTaskDialog
        door={door}
        jobId={jobId}
        task={movingTask}
        accounts={accounts}
        runConfigs={runConfigs === null ? null : checkChoicesOf(runConfigs, checkPlugins, t)}
        onClose={() => setMoving(null)}
      />
    )}
    </>
  )
}

/** 의존 그래프. 층 하나가 줄 하나이고, 같은 층은 나란히 선다.
 *
 *  **선의 색이 대기의 이유다** — 의존이 이미 `completed` 면 회색(풀린 의존), 아니면 청록(지금
 *  기다리는 중인 의존)이다. 그래서 "청록 선 둘이 한 노드로 모인다"가 곧 "저것은 둘을 기다린다"이다.
 *
 *  선은 `layers` 가 아니라 `deps` 로 긋는다 — 층은 자리만 정한다. 층 사이를 전부 이으면 있지도 않은
 *  의존이 청록으로 그려지고(같은 층의 노드들은 서로 무관하다), 그러면 위 문장이 거짓이 된다. */
function Graph({
  tasks,
  layers,
  deps,
  cyclic,
  selected,
  onSelect,
  canOpenSession,
  onOpenSession,
  onOpenRemote,
  canManualStart,
  formOpen,
  onStart,
  onStop,
  onGate,
  onAnswer,
  onRestart,
  onStopConvergence,
  lockedReason
}: {
  tasks: JobTask[]
  layers: string[][]
  deps: Record<string, string[]>
  cyclic: string[]
  selected: string | undefined
  /** null 이면 평소(필터 모드) — 배열이면 그 배열에 든 것이 지금 고른 의존이다. onSelect 뒤에서
   *  RunDetail 이 이미 모드를 갈랐으므로(onNodeClick) 여기서는 어느 쪽 뜻인지 몰라도 그리기만 하면
   *  된다: 이 컴포넌트는 판단하지 않는다는 파일 머리말의 규칙과 같다. */
  onSelect: (taskId: string) => void
  canOpenSession: (sessionId: string) => boolean
  onOpenSession: (sessionId: string) => void
  onOpenRemote?: (runtimeId: string, sessionId: string) => void
  /** 띄우기 버튼을 보일지 — 이 Run 의 동시 실행 한도가 1 이하이고 **그리고** provider 가 있을
   *  때만이다(RunDetail.canManualStart 의 주석에 둘 다, 각각 왜인지 적혀 있다). 판단은
   *  RunDetail 이 하고 여기는 결과만 받는다 — 이 컴포넌트는 판단하지 않는다는 파일 머리말의
   *  규칙과 같다. */
  canManualStart: boolean
  /** Task 짓기 폼이 열려 있거나, 질문을 쓰는 중이거나, 명령이 도는 중이다(RunDetail.formOpen).
   *  참이면 노드의 버튼(↗ 포함)을 전부 숨긴다 — 다른 버튼을 눌러 지금 하는 일을 조용히 버리지
   *  못하게 한다. */
  formOpen: boolean
  onStart: (taskId: string) => void
  onStop: (taskId: string) => void
  /** 물어보기 버튼을 누른 결과 — 명령을 바로 보내지 않고 질문을 쓸 폼을 연다(RunDetail 이 asking
   *  을 세운다) */
  onGate: (taskId: string) => void
  /** 답하기 버튼을 누른 결과 — onGate 와 같은 관례로 명령을 보내지 않고 답을 쓸 폼을 연다 */
  onAnswer: (taskId: string) => void
  onRestart: (taskId: string) => void
  /** 자동 수정 중지 (설계 §4.1). 누르면 확인 창을 먼저 띄운다 — 이 컴포넌트는 그것을 모르고,
   *  onGate·onAnswer 와 같은 관례로 결과만 위로 올린다 */
  onStopConvergence: (taskId: string) => void
  /** Why the node actions are off (a read-only pairing, Phase 7): drawn disabled with this as their title. */
  lockedReason?: string
}): React.JSX.Element {
  const { t } = useI18n()
  const byId = new Map(tasks.map((tk) => [tk.id, tk]))
  // 스냅샷에 없는 id 는 버린다 — detail 과 스냅샷은 서로 다른 호출이라 한쪽이 한 박자 낡을 수 있고,
  // 그때 제목도 상태도 없는 빈 상자를 그리게 된다
  const pick = (ids: string[]): JobTask[] =>
    ids.map((id) => byId.get(id)).filter((tk): tk is JobTask => tk !== undefined)
  const rows = layers.map(pick).filter((r) => r.length > 0)
  const cycle = pick(cyclic)
  const layout = layoutRows(rows.map((r) => r.length))
  // 그려진 노드의 자리. 선은 이 표에 양쪽 끝이 다 있을 때만 그어진다 — 순환에 든 Task 를 가리키는
  // 의존은 끝점이 없고(그 묶음에는 자리가 없다), 그래서 저절로 빠진다
  const posOf = new Map<string, GraphBox>(
    rows.flatMap((row, i) => row.map((task, j) => [task.id, layout.rows[i][j]] as const))
  )
  // 고른 Task 의 의존 사슬. 고른 것이 없으면 undefined 이고, 그때는 아무것도 물러나지 않는다 —
  // "전부 사슬 밖"과 "고른 것이 없다"는 다른 상태다(빈 Set 으로 두면 그래프 전체가 흐려진다).
  const chain = selected === undefined ? undefined : chainOf(deps, selected)

  const node = (task: JobTask, pos?: GraphBox): React.JSX.Element => {
    const sessionId = task.sessionId && canOpenSession(task.sessionId) ? task.sessionId : undefined
    const { runtimeId, sessionId: there, lost } = task.computer ?? {}
    const openWorker = sessionId
      ? () => onOpenSession(sessionId)
      : onOpenRemote && runtimeId !== undefined && there !== undefined
        ? () => onOpenRemote(runtimeId, there)
        : undefined
    // 열린 Dispatch 가 있는지는 provider(그리고 startedAt)의 유무로만 안다 — 스냅샷에 Dispatch
    // 배열 자체가 없으므로 이것이 유일한 신호다(view.ts 의 jobTaskOf 주석과 brief 의 Step 2).
    const dispatchOpen = task.provider !== undefined
    // **계정이 없으면 띄울 수 없다** — provider 가 그 계정에서 나오므로 worker-start 에 --agent 로
    // 지목할 것이 없다(canManualStart 의 2번). 스케줄러가 같은 Task 를 건너뛰는 것과 같은 판단이다
    // (schedule.ts 의 slotsToFill).
    const showStart =
      canManualStart &&
      (task.accountIds?.length ?? 0) > 0 &&
      (task.status === 'ready' || task.status === 'pending')
    const showGate = task.status === 'ready' || task.status === 'pending'
    const showStop = task.status === 'dispatched' && dispatchOpen
    const showRestart = task.status === 'failed' || (task.status === 'dispatched' && !dispatchOpen)
    // 열린 Gate 가 있어야 답할 것이 있다. blocked 인데 gate 가 없는 조합은 만들어지지 않지만
    // (blocked 로 가는 길이 createGate 뿐이다) 판정이 그 사실에 기대지 않는다 — 기대면 그
    // 불변식이 깨지는 날 답할 것 없는 버튼이 뜬다
    const showAnswer = canAnswerGate(task)
    // 제목 아래 한 줄. **없으면 줄을 그리지 않는다** — 스냅숏이 이 값을 주지 않는 Task 가 더
    // 많고(끝난 것, 아직 안 뜬 것), 빈 줄을 두면 그 카드들의 제목이 가운데에서 위로 밀려 한
    // 그래프 안에서 제목의 높이가 두 가지가 된다. 무엇을 쓰는지는 core 의 nodeMetaOf 가 정한다 —
    // Gate 질문 → 막힌 검사 → 도는 검사 → 검토 라운드 → provider. 여기서는 kind 를 문장으로 바꾸기만
    // 한다(렌더러에는 테스트가 없다).
    // A Job with other computers has the computer first (several-remotes design §17)
    const meta = withComputer(task.computer, nodeMetaText(nodeMetaOf(task), t), t as Translate)
    // validating 이면 지금 다시 도는 검사 하나를 ● 로 그린다 — 지난 라운드에 막힌 것, 지난 라운드가 다 통과했으면
    // (검토 실패로 되돌아온 라운드) 첫 검사(checkTooltip 의 주석). nodeMetaOf 의 checking.retrying 과 같은 함수를
    // 써서 meta 문구와 이 칩이 서로 다른 검사를 가리키는 일이 없게 한다.
    const retrying = retryingCheckOf(task)
    // 고른 Task 와 의존으로 닿지 않는 것. 이 Task 를 멈춰도 저것은 멈추지 않는다는 뜻이다
    const away = chain !== undefined && !chain.has(task.id)
    const cls = ['detail-node', `detail-node--${task.status}`, away ? 'away' : '', lost ? 'is-lost' : '']
      .filter(Boolean)
      .join(' ')
    return (
      <div
        key={task.id}
        className={cls}
        style={{
          width: NODE_W,
          height: NODE_H,
          borderColor: lost ? 'var(--warn-line)' : borderOf(task.status),
          // 고른 표시. **borderOf 가 아니라 STATUS_COLOR 다** — 시작 전 둘과 끝난 것은 테두리를
          // 세우지 않으므로(borderOf 가 --line-soft 를 준다) 그 색으로 링을 그리면 그 셋은 골라도
          // 아무 일도 일어나지 않는다. 자기 상태색이라 어느 노드에서도 색이 겹쳐 싸우지 않는다.
          ...(selected === task.id
            ? { boxShadow: `inset 0 0 0 2px ${STATUS_COLOR[task.status]}` }
            : {}),
          ...(pos ? { left: pos.x, top: pos.y } : {})
        }}
        onClick={() => onSelect(task.id)}
        title={taskTitleOf(task, t as never)}
      >
        {/* 글리프는 왼쪽 칸에서 두 줄에 걸쳐 선다 — 제목 줄에만 붙이면 부제가 있는 카드에서
            글리프가 위로 딸려 올라가 카드마다 다른 높이에 놓인다(styles.css 의 grid-row: 1 / -1) */}
        <span className="detail-node-sig">
          <TaskGlyph task={task} />
        </span>
        <span className="detail-node-title">{taskTitleOf(task, t as never)}</span>
        {meta !== undefined && <span className="detail-node-meta">{meta}</span>}
        {/* 검사 칩 한 줄 — 검사가 걸린 Task 만(없으면 요소도 없다: NODE_H 안에서 제목·meta 두 줄이 가운데 서는
            지금 모양을 그대로 두려면 빈 줄을 세우면 안 된다). meta 줄과 따로인 이유는 Gate 질문이 meta 를 차지해도
            무엇이 깨졌는지 보여야 하기 때문이다(UI 설계 U5). 통과한 것까지 전부 그린다 — 몇 개 중 어디서 멈췼는지
            한눈에(U6). */}
        {task.checks && task.checks.length > 0 && (
          <span className="detail-checks">
            {task.checks.map((c) => {
              const glyph: GlyphKind = retrying !== null && c.configId === retrying.configId ? 'retrying' : c.status
              return (
                <span key={c.configId} className={`detail-check detail-check--${glyph}`} title={checkTooltip(c, glyph, t)}>
                  {GLYPH[glyph]}
                  {c.unstable && <sub>~</sub>}
                </span>
              )
            })}
          </span>
        )}
        {/* 세션 열기·띄우기·멈추기·물어보기·다시 띄우기 — 노드 안의 버튼들. formOpen 인 동안은
            전부 숨긴다: Task 짓기·질문 쓰기 폼이 열려 있거나 다른 명령이 도는 동안 이 버튼 중
            하나를 누르면 그 폼이나 그 명령의 결과를 조용히 버리게 된다(RunDetail.formOpen 의
            주석). 세션 열기(↗)는 원래 있던 버튼이지만 이 규칙은 새로 더한 네 버튼과 똑같이
            적용한다 — 노드 버튼이 하나든 다섯이든 "폼이 열려 있는 동안 무엇을 하는가"의 답은
            하나여야 한다.
            각 버튼은 onClick 에서 stopPropagation 을 부른다 — 노드 자신의 onClick(필터)으로
            새지 않게 한다. */}
        {!formOpen && (
          <span className="detail-node-acts">
            {openWorker && (
              <button
                className="detail-node-jump"
                title={t('jobs.timeline.openSession')}
                aria-label={t('jobs.timeline.openSession')}
                onClick={(ev) => {
                  ev.stopPropagation()
                  openWorker()
                }}
              >
                <ArrowUpRight size={12} />
              </button>
            )}
            {showStart && (
              <button
                className="detail-node-btn"
                disabled={lockedReason !== undefined}
                title={lockedReason ?? t('jobs.node.start')}
                aria-label={t('jobs.node.start')}
                onClick={(ev) => {
                  ev.stopPropagation()
                  onStart(task.id)
                }}
              >
                <Play size={12} fill="currentColor" strokeWidth={0} />
              </button>
            )}
            {showGate && (
              <button
                className="detail-node-btn"
                disabled={lockedReason !== undefined}
                title={lockedReason ?? t('jobs.node.gate')}
                aria-label={t('jobs.node.gate')}
                onClick={(ev) => {
                  ev.stopPropagation()
                  onGate(task.id)
                }}
              >
                <LockIcon />
              </button>
            )}
            {/* 답하기 — Gate 가 열려 있는 blocked 노드에만. 이 버튼이 이 슬라이스의 전부다: 앱은
                Gate 를 열고(위 `?`) 보여 주기만 하고 푸는 곳이 아무 데도 없었다. */}
            {showAnswer && (
              <button
                className="detail-node-btn"
                disabled={lockedReason !== undefined}
                title={lockedReason ?? t('jobs.node.answer')}
                aria-label={t('jobs.node.answer')}
                onClick={(ev) => {
                  ev.stopPropagation()
                  onAnswer(task.id)
                }}
              >
                <UnlockIcon />
              </button>
            )}
            {showStop && (
              <button
                className="detail-node-btn"
                disabled={lockedReason !== undefined}
                title={lockedReason ?? t('jobs.node.stop')}
                aria-label={t('jobs.node.stop')}
                onClick={(ev) => {
                  ev.stopPropagation()
                  onStop(task.id)
                }}
              >
                <Square size={12} fill="currentColor" strokeWidth={0} />
              </button>
            )}
            {showRestart && (
              <button
                className="detail-node-btn"
                disabled={lockedReason !== undefined}
                title={lockedReason ?? t('jobs.node.restart')}
                aria-label={t('jobs.node.restart')}
                onClick={(ev) => {
                  ev.stopPropagation()
                  onRestart(task.id)
                }}
              >
                <Play size={12} fill="currentColor" strokeWidth={0} />
              </button>
            )}
            {/* 자동 수정 중지 (설계 §4.1, 명세 §29 의 Stop Auto-Fix). 보일 조건은 core 가 정한다 —
                자동 수정이 걸려 있고, 아직 안 멈췄고, 끝나지 않은 Task 만. 되돌릴 수 없는 버튼이라
                확인 창이 먼저 뜬다(RunDetail 의 stopConvergence). */}
            {canStopConvergence(task) && (
              <button
                className="detail-node-btn"
                disabled={lockedReason !== undefined}
                title={lockedReason ?? t('jobs.convergence.stop')}
                aria-label={t('jobs.convergence.stop')}
                onClick={(ev) => {
                  ev.stopPropagation()
                  onStopConvergence(task.id)
                }}
              >
                <WrenchOff size={12} strokeWidth={2} />
              </button>
            )}
          </span>
        )}
      </div>
    )
  }

  return (
    <>
      {/* 스크롤은 **이 안에서만** 돈다 — 범례는 이 밖에 있어 무엇을 스크롤하든 칸의 왼쪽 아래에
          그대로 붙어 있다. 선의 색을 설명하는 글이 스크롤에 밀려 사라지면, 색을 물어볼 자리가
          화면에서 없어진다(선에는 툴팁을 달 곳이 없다). */}
      <div className="detail-scroll">
        <div className="detail-canvas" style={{ width: layout.width, height: layout.height }}>
          <svg className="detail-edges" width={layout.width} height={layout.height} aria-hidden="true">
            <defs>
              {/* 화살촉은 marker 라 참조한 path 의 stroke 를 물려받지 못한다 — 색마다 하나씩 둔다.
                  refX 를 markerWidth 와 같게 두면 촉의 끝이 path 의 끝점, 곧 상자의 위 가장자리에
                  정확히 선다. markerUnits 를 userSpaceOnUse 로 두는 것은 굵기가 다른 두 선의
                  화살촉 크기가 같아야 하기 때문이다(기본값은 stroke-width 를 곱한다). */}
              <marker
                id="detail-arrow-wait"
                markerWidth="9"
                markerHeight="7"
                refX="9"
                refY="3.5"
                orient="auto"
                markerUnits="userSpaceOnUse"
              >
                <polygon className="detail-arrow-wait" points="0 0, 9 3.5, 0 7" />
              </marker>
              <marker
                id="detail-arrow-done"
                markerWidth="9"
                markerHeight="7"
                refX="9"
                refY="3.5"
                orient="auto"
                markerUnits="userSpaceOnUse"
              >
                <polygon className="detail-arrow-done" points="0 0, 9 3.5, 0 7" />
              </marker>
            </defs>

            {/* 층의 띠. 무엇이 같은 층인지는 이것이 없으면 y 좌표로만 짐작해야 하고, 한 층에
                하나뿐인 층이 섞이면 그 짐작이 틀린다. 띠는 가장 넓은 층보다 좌우로 더 나가므로
                그림이 어디까지인지도 이것이 말한다. 자리는 graphLayout 이 준다 */}
            {layout.lanes.map((lane, i) => (
              <g key={`lane:${i}`}>
                <rect
                  className="detail-lane"
                  x={lane.x}
                  y={lane.y}
                  width={lane.width}
                  height={lane.height}
                  rx="10"
                  strokeWidth="1"
                  strokeDasharray="6 6"
                />
                <text className="detail-lane-label" x={lane.x + 20} y={lane.labelY}>
                  {t('jobs.detail.layer', { n: String(i + 1).padStart(2, '0') })}
                </text>
              </g>
            ))}

            {rows.flat().map((task) => {
              const to = posOf.get(task.id)
              if (to === undefined) return null
              // **그려지는 의존만 센다.** 순환에 든 Task 를 가리키는 의존은 끝점이 없어 빠지는데
              // (그 묶음에는 자리가 없다), 그것까지 세면 남은 화살표들이 상자 가운데를 비켜서서
              // 하나뿐인 의존조차 중앙에 꽂히지 않는다.
              const arrivals = (deps[task.id] ?? []).flatMap((depId) => {
                const from = posOf.get(depId)
                return from === undefined ? [] : [{ depId, from }]
              })
              return arrivals.map(({ depId, from }, index) => {
                const done = byId.get(depId)?.status === 'completed'
                // 선은 **양 끝이 다 사슬 안일 때만** 남는다 — 한쪽만 걸친 선을 남기면 물러난
                // 노드로 들어가는 밝은 선이 생겨, 흐려진 것이 정말 무관한지 다시 눈으로 따져야 한다
                const away = chain !== undefined && !(chain.has(depId) && chain.has(task.id))
                return (
                  <path
                    key={`${depId}:${task.id}`}
                    className={`detail-edge-${done ? 'done' : 'wait'}${away ? ' away' : ''}`}
                    d={edgePath(from, to, { index, count: arrivals.length })}
                    fill="none"
                    strokeWidth={done ? 1.4 : 1.8}
                    markerEnd={`url(#detail-arrow-${done ? 'done' : 'wait'})`}
                  />
                )
              })
            })}
          </svg>
          {rows.map((row, i) => row.map((task, j) => node(task, layout.rows[i][j])))}
        </div>
        {/* 순환. **서로 간 선을 긋지 않는다** — 그을 순서가 없다는 것이 바로 이 묶음이 여기 있는
            이유다. 명령으로는 만들 수 없고(createTask 가 없는 dep 을 거절하고 deps 를 바꾸는 명령이
            없다) 저장 파일이 손으로 고쳐졌을 때만 생기는데, 그래서 더더욱 이 화면 말고는 아무도
            말해 주지 않는다. 조용히 숨기지 않는 이유다 */}
        {cycle.length > 0 && (
          <div className="detail-cycle">
            <p className="detail-cycle-note">{t('jobs.detail.cycle')}</p>
            <div className="detail-cycle-nodes">{cycle.map((task) => node(task))}</div>
          </div>
        )}
      </div>
      {/* 선이 하나도 없는 그래프에는 설명할 색도 없다 */}
      {rows.flat().some((task) => (deps[task.id] ?? []).some((d) => posOf.has(d))) && (
        <div className="detail-legend">
          <span>
            <LegendLine kind="wait" />
            {t('jobs.detail.edgeWaiting')}
          </span>
          <span>
            <LegendLine kind="done" />
            {t('jobs.detail.edgeResolved')}
          </span>
        </div>
      )}
    </>
  )
}

/** Run detail for the Run `open` names, under a key of it (and its Runtime): another Run is a new component, so it never
 *  starts from the last one's tokens, not even for a frame. */
export function KeyedRunDetail({ open, ...props }: React.ComponentProps<typeof RunDetail> & { open: { runId: string; runtimeId?: string } }): React.JSX.Element {
  return <RunDetail key={runDetailInstanceKey(open)} {...props} />
}
