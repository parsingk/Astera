import { taskTitleOf, type Translate } from './checkText'
import { lostFor, lostText, stepText, withComputer } from './computerText'
import { githubChipOf } from './githubText'
import { memo, useCallback, useEffect, useState } from 'react'
import { clockFor } from '../lib/runClock'
import type { JobRow, JobTask, OrchHostGate, OrchSnapshot, Provider, TaskStatus } from '../../../core/types'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { formatElapsed, formatRemaining } from '../../../core/orchestration/elapsed'
import { isStoppedWorker, runningCount } from '../../../core/orchestration/running'
import { jobsViewScreen, type JobsStall } from '../../../core/orchestration/jobsView'
import { schedRuleSummary } from '../../../core/scheduler/summary'
import { canAnswerGate, convergenceChipOf, type ConvergenceChip } from '../../../core/orchestration/nodeMeta'
import type { Hold } from '../../../core/remote/limits'
import { holdFigureText, holdIsShort, holdReason } from '../lib/remoteNow'
import { useI18n } from '../i18n/I18nProvider'
import { PauseIcon, PlayIcon, RunIcon, STATE_KEY, STATUS_COLOR, TaskGlyph, TaskIcon, TrashIcon } from './JobIcons'
import type { RunIconKind } from './JobIcons'
import { ArrowUpRight, ChevronDown, ChevronRight, CircleAlert, Clock } from 'lucide-react'
import { SourceChip } from './SourceChip'
import { AgentProfileChip } from './AgentProfileField'
import { jobName } from '../lib/jobName'
import { externalNameOf, reviewerChipName } from '../lib/reviewerSettingsView'

/** Run 헤더 글리프의 툴팁. 끝난·실패·막힘은 줄의 글리프와 같은 모양이고 같은 뜻이라 같은 문구를 쓴다.
 *
 *  **도는 중만 다르다.** 헤더의 채워진 점은 링이 아니고, 뜻도 "워커가 일하는 중"이 아니라 "이 Run 에
 *  도는 일이 있다"이다 — 그 안에서 도는 것은 워커일 수도, 검증일 수도, 검토일 수도 있다. 어느
 *  하나의 문구를 빌려 오면 검증만 도는 Run 이 "워커가 일하는 중"이라고 말한다. */
const RUN_KIND_KEY: Record<RunIconKind, MessageKey> = {
  running: 'jobs.run.running',
  blocked: 'jobs.state.blocked',
  done: 'jobs.state.completed',
  failed: 'jobs.state.failed'
}

/** 띠 한 칸의 색. **STATUS_COLOR 를 따르지 않는 셋**이 있다 — 띠는 "얼마나 갔나"를 말하는 자리라,
 *  아직 안 간 칸이 배경으로 남아야 채워진 칸이 읽힌다. 시작하지 않은 둘을 서로 구별하는 일은 아래
 *  한 줄의 글리프(빈 원과 점선 원)가 한다.
 *
 *  **멈춰 세워진 워커의 칸도 채우지 않는다.** 상태는 `dispatched` 로 남지만(멈추는 것이 Task 를
 *  건드리지 않는다) 그 색은 accent 이고, 그러면 예약을 세운 뒤에도 회차의 띠가 파랗게 남아 도는
 *  것처럼 읽힌다 — 실제로 그렇게 보고됐다. 이 띠가 묻는 것은 "이 일이 도착했는가" 이고 멈춘 일은
 *  도착하지 않았다. 글리프는 여전히 자기 색과 모양을 지킨다(TaskIcon 의 still 주석): 그쪽이 묻는
 *  것은 "지금 어떤 상태인가" 라는 다른 질문이다. */
const segColor = (task: JobTask): string =>
  task.status === 'pending' || task.status === 'ready' || isStoppedWorker(task)
    ? 'var(--line-soft)'
    : STATUS_COLOR[task.status]

/** provider 배지의 두 글자. 21px 칸에 이름은 들어가지 않고, 바로 아래 줄이 이미 전체 이름을 적는다 */
const PROVIDER_ABBR: Record<Provider, string> = { claude: 'CL', codex: 'CX' }

/** 아래 한 줄이 세는 상태와 그 순서. 도는 셋은 줄로 서 있고 blocked 는 Gate 줄이 펼쳐져 있으므로
 *  여기서 다시 세지 않는다 — 같은 Task 를 두 자리에 적으면 세로도 낭비하고 합도 맞지 않는다. */
const FOOT_STATES: readonly TaskStatus[] = ['completed', 'failed', 'ready', 'pending']

/** 도는 줄의 최대 개수. 워커 여섯이 동시에 돌면 한 Run 이 사이드바의 세로를 다 먹는다 —
 *  넷째부터는 개수로 접는다. */
const MAX_ROWS = 3

/** 한 번에 그리는 회차 개수. 2분마다 도는 예약은 하루에 720 회차를 만들고, 그것을 다 그리면 한
 *  템플릿이 사이드바를 통째로 먹는다 — 도는 줄이 MAX_ROWS 로 접는 것과 같은 이유다.
 *
 *  '더 보기' 는 이 수만큼씩 늘린다. 한 번에 전부 펼치지 않는 이유: 회차가 수백 개면 "전부" 는
 *  접기 전과 같은 상태이고, 사람이 찾는 것은 대개 최근 몇 개다(목록은 최신순이다). */
const ROUNDS_PAGE = 5

/** Run 헤더의 한 글리프가 말하는 것.
 *
 *  blocked 가 가장 세다: 사람을 부르는 것이고, 그것을 놓치면 Run 이 거기서 선다. 그 아래는 Run 자신의
 *  outcome 이 정한다 — outcomeOf(view.ts)가 이미 "failed 가 completed 를 이긴다"와 "끝나지 않은
 *  Task 가 하나라도 있으면 running" 을 답해 두었다.
 *
 *  "도는 Task 가 있으면 running" 을 startedAt 으로 여기서 다시 계산하지 않는 이유: 아직 아무것도
 *  뜨지 않은 Run(모든 Task 가 pending)에는 도는 것도 실패한 것도 없어서 done 으로 떨어지고, 시작도
 *  하지 않은 Run 에 체크 표시가 붙는다. */
function runKind(run: JobRow): RunIconKind {
  if (run.tasks.some((t) => t.status === 'blocked' || canAnswerGate(t))) return 'blocked'
  if (run.outcome === 'running') return 'running'
  return run.outcome === 'failed' ? 'failed' : 'done'
}

/** 지금 도는 Task — 열린 Dispatch 가 있는 것들(view.ts 의 jobTaskOf 가 그때만 이 둘을 넣는다).
 *  술어로 좁히는 이유는 타입이다: 둘은 항상 함께 오지만 JobTask 는 각각을 optional 로 적고 있어서,
 *  filter 만으로는 아래에서 startedAt 과 provider 를 다시 검사해야 한다. */
export type RunningTask = JobTask & { provider: Provider; startedAt: string }
const isRunning = (t: JobTask): t is RunningTask =>
  t.provider !== undefined && t.startedAt !== undefined

/** The running rows a Run card draws, at most `max`: those whose worker waits on a person first (R3 gap 1), so the row
 *  limit never hides the one a person has to answer. */
export function runRows(tasks: JobTask[], max: number): RunningTask[] {
  const running = tasks.filter(isRunning)
  return [...running.filter((t) => t.needsPerson), ...running.filter((t) => !t.needsPerson)].slice(0, max)
}

/** provider 뒤에 오는 문구. **리셋을 기다리는 중이면 경과 대신 이것을 적는다** — `startedAt` 이
 *  있어도 그 경과는 지금 벌어지는 일(한도에 걸려 멈춰 있다)을 말해 주지 않는다. `waiting`·`resumes`
 *  는 서로 다른 이력 항목에서 오므로(view.ts 의 jobTaskOf) 함께 올 수 있다 — 두 번 이어진 뒤에 다시
 *  대기 중일 수 있고, 그때는 재개 횟수를 뒤에 이어 붙인다.
 *
 *  **계정을 바꾸는 정지는 일부러 그리지 않는다.** `waiting` 은 그쪽에서도 채워지지만
 *  (JobTask.waiting 의 주석) 그것은 기다리는 것이 아니고 리셋 시각도 없어서, 사유를 보지 않으면 이
 *  줄이 "리셋 대기" 로 읽힌다 — 보통 1초도 안 되는 전환에. 그 대신 아무 말도 하지 않는다: 줄은 이미
 *  provider 와 경과 시간을 적고 있고, 전환에 걸려 멈춘 것을 알리는 것은 **새로운 표시 상태**여서
 *  이 물결에서 정할 일이 아니다(전환이 실패해 그 항목이 끝내 닫히지 않는 갈래가 실제로 있다 —
 *  SPEC §21 의 알려진 한계).
 *
 *  **리셋 시각이 있어도 이미 지났으면 시각 없는 문구로 떨어진다** — formatRemaining 이 그 경계를
 *  undefined 로 답한다(elapsed.ts). 지난 시각을 "앞으로 남았다"로 그리는 것이 시각을 안 그리는
 *  것보다 나쁘다는 판단은 재개 브리핑과 같다. */
function taskMeta(
  task: RunningTask,
  nowMs: number,
  t: (key: MessageKey, params?: MessageParams) => string
): string {
  const wait = task.waiting?.reason === 'waiting' ? task.waiting : undefined
  const left = wait?.resetsAt !== undefined ? formatRemaining(wait.resetsAt, nowMs) : undefined
  const base = wait
    ? left !== undefined
      ? t('jobs.task.waitingReset', { left })
      : t('jobs.task.waitingNoTime')
    : formatElapsed(task.startedAt, nowMs)
  return task.resumes ? `${base} · ${t('jobs.task.resumedCount', { n: task.resumes })}` : base
}

/** A running Task's second line. Of a Job with other computers its computer comes first, and what that computer does with it,
 *  or since when it does not answer, stands in place of the agent (several-remotes design §17). */
function rowMeta(task: RunningTask, nowMs: number, t: Translate, whole = false): string {
  const { lost, step } = task.computer ?? {}
  const external = externalNameOf(task)
  const rest = lost
    ? `${lostText(lost, t)} · ${lostFor(lost.at, nowMs, t)}`
    : step
      ? stepText(step, t, nowMs)
      : [
          ...(task.needsPerson && !whole ? [t(`jobs.needsPerson.${task.needsPerson.kind}`)] : []),
          external !== undefined ? (whole ? external : reviewerChipName(external)) : task.provider,
          taskMeta(task, nowMs, t)
        ].join(' · ')
  return withComputer(task.computer, rest, t) ?? rest
}

/** 도는 줄과 Gate 줄의 자동 수정 칩. 무엇을 그릴지는 core 의 convergenceChipOf 가 정한다 — 여기는 문장과 색만.
 *  .jobs-ordinal 의 모양(회차 번호 칩)을 빌리고 kind 별 색은 노드 배경과 같은 토큰이다(styles.css) */
function ConvergenceChipView({
  chip,
  t
}: {
  chip: ConvergenceChip
  t: (key: MessageKey, params?: MessageParams) => string
}): React.JSX.Element {
  const text =
    chip.kind === 'repairing'
      ? t('jobs.convergence.chip.repairing', { repairs: chip.repairs, max: chip.max })
      : chip.kind === 'reviewing'
        ? t('jobs.convergence.chip.reviewing', { round: chip.round, max: chip.max })
        : chip.kind === 'stopped'
          ? t('jobs.convergence.chip.stopped')
          : t('jobs.convergence.chip.exhausted')
  return <span className={`jobs-ordinal jobs-conv jobs-conv--${chip.kind}`}>{text}</span>
}

/** Run 하나의 카드 — 머리말·띠·도는 줄·Gate 줄·아래 한 줄. **JobsView 에서 뽑아낸 것이고 그리는
 *  것이 달라지지 않았다.** 뽑은 이유는 예약 템플릿의 회차를 같은 모양으로 그려야 해서다: 한 벌을
 *  두 자리에서 쓰지 않으면 두 벌이 갈라진다. */
function RunCardImpl({
  run,
  open,
  onToggle,
  ordinal,
  nowMs,
  canOpenSession,
  onOpenSession,
  onOpenRun,
  onDeleteRun,
  onRestartCoordinator,
  disabledReason,
  held = 0,
  heldWhy,
  heldShort = false,
  away = false,
  onOpenRemote
}: {
  run: JobRow
  open: boolean
  /** With the card's own id, so the parent can hand the same function to every card (audit UI-11). */
  onToggle: (runId: string) => void
  /** 예약 회차라면 그 번호. 평범한 Run 에는 없다 */
  ordinal?: number
  nowMs: number
  canOpenSession: (sessionId: string) => boolean
  onOpenSession: (sessionId: string) => void
  onOpenRun: (runId: string) => void
  /** Absent: the button is not drawn. */
  onDeleteRun?: (runId: string) => void
  /** 관리자가 사라진 Run 에 코디네이터를 다시 붙인다 — run-start 를 다시 부른다(그 명령의 뜻이
   *  "이 Run 에 관리자가 있게 하라" 이고, 이미 있으면 아무것도 하지 않는다). */
  onRestartCoordinator?: (runId: string) => void
  /** Why the controls are off (a read-only pairing, Phase 7): drawn disabled with this as their title. */
  disabledReason?: string
  /** How many of this Run's work agents wait to start because the Runtime holds new work back (short resources design
   *  §6), why in a few words, and whether that is a shortage of disk or memory. Plain values, so the card stays memoized. */
  held?: number
  heldWhy?: string
  heldShort?: boolean
  /** This Run waits for the computer that handed it over, which has not asked for it for a day. */
  away?: boolean
  onOpenRemote?: (runtimeId: string, sessionId: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const kind = runKind(run)
  // 줄은 열린 Dispatch 기반이다 — 줄에는 provider 배지와 경과 시간이 있고 둘 다 열린
  // Dispatch 에서만 온다. 숫자는 그것과 다른 질문이라 core 의 runningCount 가 답한다
  // (running.ts — 상태와 열린 Dispatch 중 어느 하나로도 답이 안 되는 이유가 거기 있다).
  const rows = runRows(run.tasks, MAX_ROWS)
  const needsPerson = run.tasks.filter((tk) => tk.needsPerson).length
  const running = runningCount(run.tasks)
  // 줄을 세우지 못한 것도 여기 접힌다 — 넷째부터 넘친 것뿐 아니라, validating 처럼 애초에 줄로
  // 세울 수 없는 것도 folded 로만 나타난다.
  const folded = running - rows.length
  const gates = run.tasks.filter(canAnswerGate)
  // The ready count is of what can start now: the ones the Runtime holds back are said by the chip in the head, so
  // they are not counted here a second time as if they were about to start.
  const counts = FOOT_STATES.map((status) => {
    const n = run.tasks.filter((tk) => tk.status === status).length
    return [status, status === 'ready' ? Math.max(0, n - held) : n] as const
  }).filter(([, n]) => n > 0)
  return (
    <div
      key={run.id}
      className={`jobs-run${open ? '' : ' collapsed'}${run.sharesProjectFolder ? ' shared-folder' : ''}`}
    >
      <div className="jobs-run-head" onClick={() => onToggle(run.id)}>
        <span className="jobs-caret">{open ? <ChevronDown size={10} /> : <ChevronRight size={10} />}</span>
        {/* 예약 회차의 번호. 한 템플릿의 회차들은 목표가 같아서(spawnScheduledRun 이 복사한다)
            제목만으로는 서로 구별되지 않는다 — 이 칩이 그것을 구별하는 유일한 표시다.
            평범한 Run 은 이 프롭을 받지 않으므로 그대로다. */}
        {ordinal !== undefined && (
          <span className="jobs-ordinal">{t('jobs.run.scheduleOrdinal', { n: ordinal })}</span>
        )}
        <span className={`jobs-objective${kind === 'done' ? ' done' : ''}`} title={run.objective}>
          {jobName(run)}
        </span>
        {/* The ticket the Job was made from (plugin Phase 4 J18): a click opens it, and does not fold the card */}
        <SourceChip source={run.source} />
        {/* The agent profile its Tasks run as (Agent Profiles design §8), by name from this computer's list */}
        {run.agentProfileId !== undefined && <AgentProfileChip id={run.agentProfileId} />}
        {/* A lifecycle Run's GitHub side in a word (G7b): merge-ready, waiting on CI, repairing CI */}
        {githubChipOf(run) && <span className="jobs-ordinal jobs-github">{t(githubChipOf(run)!)}</span>}
        {/* 이 Run 의 워커가 프로젝트 폴더를 다른 Run 과 나눠 쓰고 있다. **막힌 것이 아니라
            얽힌 것**이라 Gate 글리프(주황 `!`)를 빌리지 않는다 — 그것은 사람을 기다리는
            자리의 모양이고, 여기서는 기다리는 것이 없다. 경고 톤의 테두리(styles.css)와 이
            글자 하나로 말하고, 무엇이 위험한지는 툴팁이 적는다. */}
        {/* 아직 실행을 누르지 않은 Run. **이 표시가 없으면 조용히 안 도는 Run 이 된다** — 상세
            창을 닫고 실행을 잊으면 목록에서는 갓 만든 Run 과 구별되지 않고, "이유 없이 안 도는
            Task" 가 이 화면이 없애려는 바로 그 증상이다. 경고가 아니라 상태이므로 톤은 중립이다
            (.jobs-ordinal 과 같은 칩). */}
        {run.pendingStart && (
          <span className="jobs-ordinal" title={t('jobs.run.notStartedHint')}>
            {t('jobs.run.notStarted')}
          </span>
        )}
        {/* 세워 둔 회차. **이 표시가 없으면 멈춘 회차가 도는 회차처럼 읽힌다** — 상태는 dispatched 로
            남고(멈추는 것이 Task 를 건드리지 않는다) 글리프도 그 색을 지키므로, 말로 적어 주는 자리가
            여기뿐이다. 재개는 이 회차를 이어받지 않는다: 다음 예약 시각의 새 회차가 돈다. */}
        {run.paused && (
          <span className="jobs-ordinal" title={t('jobs.run.roundStoppedHint')}>
            {t('jobs.run.roundStopped')}
          </span>
        )}
        {run.placed && <span className="jobs-ordinal">{t('jobs.placed')}</span>}
        {away && <span className="jobs-ordinal">{t('jobs.held.why.away')}</span>}
        <HeldChip n={held} why={heldWhy} short={heldShort} />
        {run.sharesProjectFolder && (
          <span className="jobs-shared" title={t('jobs.run.sharedFolderHint')}>
            {t('jobs.run.sharedFolder')}
          </span>
        )}
        <span className="jobs-count">
          <RunIcon kind={kind} label={t(RUN_KIND_KEY[kind])} />
          {kind === 'running' && running > 0 ? <span>{running}</span> : null}
        </span>
        {/* **관리자가 없다 — 다시 띄우는 버튼.** 앱이 스스로 되띄우지 않는 이유는 사람이 탭을
            닫은 것을 결정으로 읽기 때문이다(Run.coordinatorSessionId 의 주석). 그러면 되돌릴 자리가
            필요하고, 그 자리가 여기다: 코디네이터가 사라졌다는 사실이 가장 먼저 보이는 줄이 이 줄
            이고(도는 것이 없어 보인다), 상세 창을 열어야 되돌릴 수 있다면 정확히 그 순간에 마찰이
            생긴다 — 일시 중지 버튼이 이 줄에 있는 것과 같은 판단이다.
            stopPropagation: 이 줄 자체가 접기·펴기다 */}
        {run.coordinatorMissing && onRestartCoordinator && (
          <button
            className="jobs-more"
            disabled={disabledReason !== undefined}
            title={disabledReason ?? t('jobs.run.coordinatorRestartHint')}
            aria-label={t('jobs.run.coordinatorRestart')}
            onClick={(e) => {
              e.stopPropagation()
              onRestartCoordinator(run.id)
            }}
          >
            <PlayIcon />
          </button>
        )}
        {/* 상세 창으로 가는 입구. **제목 줄에 있는 이유는 접기 때문이다** — 아래 한 줄은
            접으면 사라지는데, 접기는 세로를 아끼는 장치이지 유일한 문을 잠그는 장치가 아니다
            (같은 판단을 Gate 줄이 이미 하고 있다). 그리고 Run 이 쌓여 접어 두게 될 때가
            상세 창이 가장 필요한 때다.
            stopPropagation: 이 줄 자체가 접기·펴기라서, 없으면 창을 열면서 동시에 접는다 */}
        <button
          className="jobs-more"
          title={t('jobs.detail.open')}
          aria-label={t('jobs.detail.open')}
          onClick={(e) => {
            e.stopPropagation()
            onOpenRun(run.id)
          }}
        >
          ›
        </button>
      </div>
      {/* 띠 — Task 하나가 칸 하나다. **클릭 대상이 아니다**: 6px 은 정확히 누를 수 없고,
          누를 수 있어 보이면 누르고 아무 일도 없는 자리가 된다.
          **툴팁은 제목뿐이다.** 한때 상태 문구를 붙여 `제목 — 끝났다` 처럼 적었는데, 그
          문구들은 글리프를 처음 보는 사람에게 아이콘을 가르치려고 문장으로 쓴 것이라
          (`jobs.state.*`) 제목 뒤에 이어 붙으면 길고 어색하다. 이 칸이 답해야 하는 질문은
          "이게 어느 Task 인가" 하나이고, 어떤 일인지는 칸의 색이 말한다 — 이 화면의 규칙
          그대로다. 상태를 말로 읽어야 하는 자리에는 글리프가 자기 툴팁을 갖고 있다 */}
      <div className="jobs-bar">
        {run.tasks.map((task) => (
          <span
            key={task.id}
            className="jobs-seg"
            style={{ background: segColor(task) }}
            title={taskTitleOf(task, t as never)}
          />
        ))}
      </div>
      {open && (rows.length > 0 || folded > 0) && (
        <div className="jobs-rows">
          {rows.map((task) => {
            // Both conditions or neither — the row's appearance and its click have to be
            // decided by the same value, or it looks clickable and silently does nothing.
            const sessionId =
              task.sessionId && canOpenSession(task.sessionId) ? task.sessionId : undefined
            const { runtimeId, sessionId: there } = task.computer ?? {}
            const open = sessionId
              ? () => onOpenSession(sessionId)
              : onOpenRemote && runtimeId !== undefined && there !== undefined
                ? () => onOpenRemote(runtimeId, there)
                : undefined
            const chip = convergenceChipOf(task)
            return (
              <div
                key={task.id}
                className={`jobs-task jobs-task--${task.status}${open ? '' : ' no-session'}`}
                onClick={open}
              >
                <span className="jobs-av">{externalNameOf(task) !== undefined ? Array.from(externalNameOf(task) ?? '')[0]?.toUpperCase() : PROVIDER_ABBR[task.provider]}</span>
                <span className="jobs-task-body">
                  <span className="jobs-task-title" title={taskTitleOf(task, t as never)}>
                    {taskTitleOf(task, t as never)}
                  </span>
                  <span className={`jobs-task-meta${task.computer?.lost ? ' is-lost' : ''}`} title={rowMeta(task, nowMs, t as Translate, true)}>
                    {rowMeta(task, nowMs, t as Translate)}
                  </span>
                </span>
                {chip && <ConvergenceChipView chip={chip} t={t} />}
                <TaskGlyph task={task} />
                {open ? (
                  <span className="jobs-jump" aria-hidden="true">
                    <ArrowUpRight size={12} />
                  </span>
                ) : null}
              </div>
            )
          })}
          {/* 접힌 줄 — 넷째부터 넘친 것과, validating 처럼 열린 Dispatch 가 없어 애초에 줄을
              세울 수 없는 것이 함께 접힌다. 글리프가 회전이 아니라 채워진 점인 이유는 Run
              헤더와 같다 — 이 한 줄은 Task 여럿을 가리키고, 묶음은 돌지 않는다 */}
          {folded > 0 && (
            <div className="jobs-task jobs-fold">
              <RunIcon kind="running" />
              <span>+{folded}</span>
            </div>
          )}
        </div>
      )}
      {/* Gate 는 접힌 Run 에서도 남는다 — 사람을 기다리는 줄이고, 접혀서 안 보이면 그 Run 은
          아무도 모르는 채로 선다. 접기는 세로를 아끼는 장치이지 알림을 끄는 장치가 아니다 */}
      {gates.map((task) => {
        // 소진된 Task 는 blocked 라 도는 줄에 서지 않는다 — 소진 칩은 여기 Gate 줄에 붙는다(convergenceChipOf 는
        // gate.kind 로 그것을 안다)
        const chip = convergenceChipOf(task)
        return (
          <div key={task.id} className="jobs-gate">
            <TaskIcon status="blocked" label={t(STATE_KEY.blocked)} />
            {chip && <ConvergenceChipView chip={chip} t={t} />}
            <span>
              {withComputer(task.computer, task.gate?.question, t as Translate)}
              {task.openGates > 1
                ? ` ${t('jobs.gates.more', { count: task.openGates - 1 })}`
                : ''}
            </span>
          </div>
        )
      })}
      {open && (
        <div className="jobs-foot">
          {counts.map(([status, n]) => (
            <span key={status} className="jobs-count">
              <TaskIcon status={status} label={t(STATE_KEY[status])} />
              <span>{n}</span>
            </span>
          ))}
          {needsPerson > 0 && (
            <span className="jobs-count">
              <TaskIcon status="blocked" />
              <span>{t('jobs.needsPerson.count', { n: needsPerson })}</span>
            </span>
          )}
          {/* 물러나게 하기. **자동 정리가 손대지 못하는 것을 위해 있다** — store.ts 의 TTL 은
              모든 Task 가 끝난 Run 만, 그것도 30일 뒤에 버리므로 중단한 작업이나 워커가 죽어
              dispatched 에 멈춘 Task 를 가진 Run 은 영원히 남는다.
              **제목 줄이 아니라 이 줄에 있다.** 되돌릴 수 없는 동작을 상세 창으로 가는 `›`
              바로 옆에 두면 둘 다 작은 표적이라 오클릭이 값비싸진다. 그리고 이 줄은 펼쳤을
              때만 보이므로 그 Run 을 열어 본 사람만 지우게 된다 — Gate 줄이 접혀도 남는 규칙과
              어긋나지 않는다: 그것은 알림이고 이것은 알림이 아니다.
              누르면 App 이 확인 창을 먼저 띄운다(onDeleteRun). 도는 워커가 있으면 명령이
              409 로 거절하고 그것을 토스트로 말한다 — 버튼을 감추지 않는 것은 왜 못 지우는지가
              화면에 남아야 하기 때문이다. */}
          {onDeleteRun && (
            <button
              className="jobs-delete"
              disabled={disabledReason !== undefined}
              title={disabledReason ?? t('jobs.run.delete')}
              aria-label={t('jobs.run.delete')}
              onClick={() => onDeleteRun(run.id)}
            >
              <TrashIcon />
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** 다음 발화 시각. TerminalView 의 fmtDateTime 과 같은 형식이다 — 주는 값이 epoch ms 라
 *  (JobRow.nextFireAt) 그쪽처럼 ISO 를 받지 않는다. */
const fmtNext = (ms: number): string =>
  new Date(ms).toLocaleString([], {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })

/** 예약 템플릿의 카드 — 규칙과 다음 시각, 그리고 펼치면 회차 목록.
 *
 *  **RunCard 를 쓰지 않는다.** 템플릿은 돌지 않으므로 띠와 도는 줄과 진행률이 말할 것이 없고,
 *  무엇보다 outcome 을 빌릴 수 없다: outcomeOf 는 배치되지 않는 Task 를 terminal 로 보지 않아
 *  템플릿에 늘 'running' 을 준다 — 그것을 그리면 안 도는 것에 도는 점이 붙는다. 회차는 평범한
 *  Run 이므로 그 안에서 RunCard 를 그대로 쓴다. */
/** Drawn again only when what it shows changed (audit UI-11): the sidebar's once-a-second tick drew every card. */
const RunCard = memo(RunCardImpl)

/** Work agents that wait to start because the Runtime holds new work back: of a Run, or of every round of a Job that is
 *  folded. In the danger tone with its mark for a shortage of disk or memory; a plain chip when the Runtime runs as many
 *  as it is set to. The reason is the pointer's title, and the same words after the count for a screen reader: the chip
 *  is no stop for the keyboard. */
function HeldChip({ n, why, short }: { n: number; why?: string; short: boolean }): React.JSX.Element | null {
  const { t } = useI18n()
  if (n <= 0) return null
  return (
    <span className={short ? 'jobs-ordinal jobs-held is-short' : 'jobs-ordinal jobs-held'} title={why}>
      {short && <CircleAlert size={10} aria-hidden />}
      {t('jobs.held', { n })}
      {why !== undefined && <span className="sr-only"> {why}</span>}
    </span>
  )
}

export function ScheduleCard({
  run,
  open,
  onToggle,
  collapsed,
  onToggleChild,
  nowMs,
  canOpenSession,
  onOpenSession,
  onOpenRun,
  onPauseRun,
  onResumeRun,
  onDeleteRun,
  onRestartCoordinator,
  disabledReason,
  heldOf,
  heldWhy,
  heldShort,
  isAway,
  onOpenRemote
}: {
  run: JobRow
  open: boolean
  onToggle: () => void
  collapsed: Set<string>
  onToggleChild: (runId: string) => void
  nowMs: number
  canOpenSession: (sessionId: string) => boolean
  onOpenSession: (sessionId: string) => void
  onOpenRun: (runId: string) => void
  onPauseRun?: (runId: string) => void
  onResumeRun?: (runId: string) => void
  onDeleteRun?: (runId: string) => void
  onRestartCoordinator?: (runId: string) => void
  /** Why the controls are off (a read-only pairing, Phase 7): drawn disabled with this as their title. */
  disabledReason?: string
  /** How many work agents of a round wait to start, and why (as on a Run's own card). */
  heldOf: (row: JobRow) => number
  heldWhy?: string
  heldShort: boolean
  isAway: (row: JobRow) => boolean
  onOpenRemote?: (runtimeId: string, sessionId: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const children = run.children ?? []
  /** 지금까지 펼친 회차 수. **접었다 펴도 유지된다** — 이 컴포넌트는 접힘에 언마운트되지 않으므로,
   *  더 보기를 누른 사람이 접기 한 번에 그 자리를 잃지 않는다. */
  const [shown, setShown] = useState(ROUNDS_PAGE)
  const rest = children.length - shown
  return (
    <div className={`jobs-run jobs-tmpl${open ? '' : ' collapsed'}`}>
      <div className="jobs-run-head" onClick={onToggle}>
        <span className="jobs-caret">{open ? <ChevronDown size={10} /> : <ChevronRight size={10} />}</span>
        <span className="jobs-objective" title={run.objective}>
          {jobName(run)}
        </span>
        {/* A Job made from a ticket and run more than once is this card: its chip stands here too (4c final review M12) */}
        <SourceChip source={run.source} />
        {/* 예약에만 붙는다 — 손으로 다시 돌린 Job 도 이 카드를 쓰지만 예약은 아니다.
            그 Job 이 무엇인지는 아래 "N회 실행" 과 회차 목록이 이미 말한다. */}
        {run.schedule && (
          <span className="jobs-tmpl-badge" title={t('jobs.new.scheduleHint')}>
            {t('jobs.run.scheduled')}
          </span>
        )}
        {/* Folded, the rounds and their chips are away: this line says how many of their work agents wait. Open, the
            rounds say it themselves */}
        {!open && <HeldChip n={children.reduce((sum, kid) => sum + heldOf(kid), 0)} why={heldWhy} short={heldShort} />}
        {/* **멈추고 싶어지는 순간은 이 줄에서 온다** — 회차가 쌓이는 것도, 워커가 계정 한도를 먹는
            것도 여기서 보인다. 상세 창을 열어야 멈출 수 있다면 정확히 급한 순간에 마찰이 생긴다.
            휴지통이 이미 이 줄에 있으므로(그보다 파괴적이다) 밀도의 문제는 아니고, 오클릭은 확인
            창이 받는다. 회차 줄에는 두지 않는다: 회차는 읽기 전용 기록이고, 거기 두면 "이 회차만
            멈추나, 예약 전체가 멈추나" 가 모호해진다.
            stopPropagation: 이 줄 자체가 접기·펴기다

            **예약에만 둔다.** 멈출 것이 있는 쪽은 발화다 — 손으로 다시 돌린 Job 에는 멈출 다음
            회차가 없고, `run-pause` 가 "예약이 아니다" 로 거절한다(server.ts). 누를 수 있는데
            아무 일도 일어나지 않는 버튼을 두지 않는다. 그 Job 의 워커를 멈추는 것은 회차 안에서
            Dispatch 하나씩 하는 일이다. */}
        {run.schedule && onPauseRun && onResumeRun && (
          <button
            className="jobs-more"
            disabled={disabledReason !== undefined}
            title={disabledReason ?? (run.paused ? t('jobs.run.resumeHint') : t('jobs.run.pauseHint'))}
            aria-label={run.paused ? t('jobs.run.resume') : t('jobs.run.pause')}
            onClick={(e) => {
              e.stopPropagation()
              if (run.paused) onResumeRun(run.id)
              else onPauseRun(run.id)
            }}
          >
            {run.paused ? <PlayIcon /> : <PauseIcon />}
          </button>
        )}
        {/* 상세 창으로 가는 입구 — 템플릿에서는 **Task 를 짜는 자리**다. 정의를 고치는 곳이
            여기뿐이라(회차는 읽기 전용 기록) 이 버튼이 회차보다 더 중요하다.
            stopPropagation: 이 줄 자체가 접기·펴기라서, 없으면 창을 열면서 동시에 접는다 */}
        <button
          className="jobs-more"
          title={t('jobs.detail.open')}
          aria-label={t('jobs.detail.open')}
          onClick={(e) => {
            e.stopPropagation()
            onOpenRun(run.id)
          }}
        >
          ›
        </button>
      </div>
      {/* 규칙과 다음 발화 시각은 예약의 것이다 — 손으로 다시 돌린 Job 에는 그것이 없다.
          "N회 실행" 은 둘 다에 뜻이 있다(몇 번 돌았나). */}
      <div className="jobs-tmpl-meta">
        {run.schedule && <span>{schedRuleSummary(t, run.schedule)}</span>}
        {/* **멈춘 것이 보여야 한다.** 일시 중지하면 무장하지 않으므로(firesDue) '다음 …' 줄이 그냥
            사라진다 — 그러면 멈춘 예약과 도는 예약이 화면에서 거의 같아 보이고, 멈춘 것을 잊은
            사람이 "왜 안 도는지" 를 찾게 된다. 한 번도 돌리지 않은 것도 같은 자리에 선다: 둘 다
            버튼을 눌러야 도는 상태이고, 아래 회차 목록의 문구가 그 둘을 이미 구별해 준다. */}
        {run.paused ? (
          // Why, when an unpairing paused it (remote governance design §8.2): only a person here can resume it
          <span className="jobs-tmpl-paused">
            {run.pausedRevokedFrom !== undefined ? t('jobs.run.pausedRevoked', { name: run.pausedRevokedFrom }) : t('jobs.run.paused')}
          </span>
        ) : run.archivedProfiles !== undefined && run.archivedProfiles.length > 0 ? (
          // Lifecycle design §5: its fires wait while a profile it uses is archived, so the next fire would not run
          <span className="jobs-tmpl-paused">{t('jobs.run.waitingArchived', { names: run.archivedProfiles.join(', ') })}</span>
        ) : (
          run.nextFireAt !== undefined && (
            <span>{t('jobs.run.scheduleNext', { time: fmtNext(run.nextFireAt) })}</span>
          )
        )}
        {/* **children.length 가 아니라 fireCount 다.** 회차 기록은 사람이 지우고 30일 TTL 도
            지우므로, 개수로 적으면 이 숫자가 뒤로 간다 — 실제로 그렇게 보고됐다. 아래 회차 목록의
            길이는 "보관된 기록"이고 이 숫자는 "지금까지 몇 번 돌았나"로, 서로 다른 질문이다.
            fireCount 가 없는 것은 이 필드가 생기기 전의 템플릿이다 — 아직 한 번도 안 돈 것과 같이
            0 으로 읽는다(그 둘을 구별할 근거가 상태에 없다). */}
        <span>{t('jobs.run.scheduleRuns', { count: run.fireCount ?? 0 })}</span>
      </div>
      {open &&
        (children.length === 0 ? (
          <p className="jobs-tmpl-empty">
            {/* **아직 실행하지 않은 것과 시각을 기다리는 것을 가른다.** 둘 다 회차가 없지만 사람이
                할 일이 다르다 — 앞의 것은 버튼을 눌러야 하고, 뒤의 것은 기다리면 된다. 한 문구로
                덮으면 예약을 걸어 뒀다고 믿은 사람이 영원히 기다린다. */}
            {t(run.pendingStart ? 'jobs.run.schedulePending' : 'jobs.run.scheduleEmpty')}
          </p>
        ) : (
          <div className="jobs-tmpl-kids">
            {children.slice(0, shown).map((kid) => (
              <RunCard
                key={kid.id}
                run={kid}
                open={!collapsed.has(kid.id)}
                onToggle={onToggleChild}
                ordinal={kid.fireOrdinal}
                nowMs={clockFor(kid, nowMs)}
                canOpenSession={canOpenSession}
                onOpenSession={onOpenSession}
                onOpenRun={onOpenRun}
                onDeleteRun={onDeleteRun}
                onRestartCoordinator={onRestartCoordinator}
                disabledReason={disabledReason}
                held={heldOf(kid)}
                heldWhy={heldWhy}
                heldShort={heldShort}
                away={isAway(kid)}
                onOpenRemote={onOpenRemote}
              />
            ))}
            {/* **누르면 늘어나는 수를 그대로 적는다.** "+12개 더" 라고 쓰고 5개만 늘리면 그 줄이
                거짓말을 한다 — 남은 것이 5보다 적으면 그 수가 곧 늘어날 수다.
                stopPropagation: 이 줄은 템플릿 카드 안이고 그 카드는 클릭이 접기·펴기다 */}
            {rest > 0 && (
              <div
                className="jobs-tmpl-more"
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation()
                  setShown((n) => n + ROUNDS_PAGE)
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' && e.key !== ' ') return
                  e.stopPropagation()
                  setShown((n) => n + ROUNDS_PAGE)
                }}
              >
                + {t('jobs.run.scheduleMore', { count: Math.min(ROUNDS_PAGE, rest) })}
              </div>
            )}
          </div>
        ))}
      {open && (
        <div className="jobs-foot">
          {/* 예약을 물러나게 하는 **유일한 문이다.** schedule 을 나중에 고치는 UI 는 없으므로
              (`run-update` 계열 명령이 없다) 바꾸려면 템플릿을 지우고 다시 만든다 — 그 "지우고"
              가 여기다. 그리고 TTL 정리는 템플릿을 절대 건드리지 않으므로(store.ts 의 조건이
              Task 가 하나도 없는 Run 과 안 끝난 Run 을 둘 다 남긴다) 이 버튼이 없으면 예약은
              지울 방법이 아예 없다.
              **회차도 함께 지워진다** — `run-delete` 가 템플릿 id 와 그 회차를 한 집합으로
              지운다(server.ts). App 의 확인 창이 그 숫자를 합해서 보여 준다.
              자리와 모양은 RunCard 의 그것과 같고 이유도 같다: 되돌릴 수 없는 동작을 상세 창으로
              가는 `›` 옆에 두면 둘 다 작은 표적이라 오클릭이 값비싸고, 펼쳤을 때만 보이므로 그
              예약을 열어 본 사람만 지우게 된다. */}
          {onDeleteRun && (
            <button
              className="jobs-delete"
              disabled={disabledReason !== undefined}
              title={disabledReason ?? t('jobs.run.delete')}
              aria-label={t('jobs.run.delete')}
              onClick={() => onDeleteRun(run.id)}
            >
              <TrashIcon />
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** Read-only Jobs sidebar — the orchestration Runs and Tasks of the open project.
 *
 *  상태를 말로 적지 않는다: **움직임이 "일하는 중"을, 색이 "어떤 일"을** 말한다(JobIcons.tsx).
 *  Run 하나는 띠 하나로 다 말하고, 줄로 서는 것은 지금 도는 Task 뿐이다 — 끝난 것과 시작 전인 것은
 *  아래 한 줄의 아이콘·숫자로 접힌다. Gate 만 예외로 펼친다: 사람을 부르는 것이라 접으면 놓친다.
 *
 *  snapshot is the already-folded OrchSnapshot from window.api.orch.list / the 'orch:state' push
 *  (src/main/ipc.ts, src/core/orchestration/view.ts). Every judgement — which Runs belong to this
 *  project, task ordering, whether a sessionId still names a session this app process knows about,
 *  which open Gate's question to show — was made there. This component only draws what it is handed;
 *  it has no test of its own because the renderer has no jsdom (vitest runs environment: 'node'). */
export function JobsView({
  snapshot,
  hostGate,
  stall,
  hasProject,
  canOpenSession,
  onOpenSession,
  onOpenRun,
  onNewRun,
  onNewFromSource,
  onPauseRun,
  onResumeRun,
  onDeleteRun,
  onRestartCoordinator,
  remote = false,
  disabledReason,
  hold = null,
  held,
  awayRuns,
  onOpenRemote,
  holdName,
  onHoldDetails
}: {
  snapshot: OrchSnapshot | null
  /** Why there is nothing to draw, when the Host is the reason — null in the ordinary case.
   *
   *  **A prop of its own, not a field on the snapshot** (ruling F41). It is one fact about the app's
   *  Host, and a snapshot is per project: App substitutes a synthetic one whenever no project is open,
   *  so a gate carried inside it disappeared in exactly the state most likely to meet it. App reads it
   *  once (`orch.hostGate`) and listens on `orch:host` after that. */
  hostGate: OrchHostGate | null
  /** Why nothing moves, when the Host still answers the gate's question but will not or cannot start
   *  work (limits L3): a parked Host and its reason, or a Host that is not answering. Null when a Host
   *  or the app drives normally. Decided in core (jobsStall); this view only draws it. */
  stall: JobsStall | null
  /** Whether the caller currently has a project open. snapshot alone cannot answer that — with no
   *  project App.tsx deliberately still hands this component `{ runs: [] }` rather than null (its
   *  own comment: null would leave an unexplained blank sidebar for as long as the view stays open,
   *  where the empty state at least says something). That means the no-project case and a real
   *  project with zero Runs render the exact same snapshot shape, so the empty state's "+ 새 작업"
   *  button needs a signal snapshot cannot carry — this prop, from the one caller that knows
   *  (App's currentProject). Without it the button opens NewRunModal's flag with no project to hand
   *  it (App.tsx gates the modal itself on currentProject), and that leftover flag joins
   *  modalOpenRef and kills every global shortcut with no visible modal to explain why. */
  hasProject: boolean
  /** Whether this window still has a tab for that session — the second half of "is this row
   *  clickable", and the half main cannot answer. JobTask.sessionId means main's SessionManager still
   *  has the session record, which is deliberately not the same set as the open tabs (see App). A row
   *  that fails this draws exactly like a Task that was never dispatched. */
  canOpenSession: (sessionId: string) => boolean
  /** Focus the tab that owns this session. The Jobs view creates no surface of its own — the worker
   *  sessions already arrive as tabs and Dispatch carries the id that ties a Task to one. */
  onOpenSession: (sessionId: string) => void
  /** Open the Run detail window. Its graph and events are fetched on demand (orch.runDetail), so this
   *  view only names the Run — App owns both the request and the window. */
  onOpenRun: (runId: string) => void
  /** Opens NewRunModal. This view creates no Run itself — App owns the modal and the project path it
   *  needs, the same split as onOpenRun/onOpenSession above. */
  onNewRun: () => void
  /** Opens the "+ From a source" window (plugin Phase 4 J20): a Job made from a source's ticket. App passes it for this
   *  machine's projects only: a paired Runtime's sources are not listed (§3), so its view has no such button. */
  onNewFromSource?: () => void
  /** 예약을 세운다·다시 돌린다. **App 이 들고 있다** — 상세 창의 같은 아이콘과 확인 문구·409 의
   *  갈래를 공유해야 하므로 이 뷰가 자기 사본을 갖지 않는다(onDeleteRun 과 같은 갈래다). */
  onPauseRun: (runId: string) => void
  onResumeRun: (runId: string) => void
  /** 이 Run 을 물러나게 한다(`run-delete`). **되돌릴 수 없다** — 확인은 이 뷰가 받고(지워지는 것을
   *  세어 보여 준다) 명령은 App 이 보낸다, onOpenRun 과 같은 갈래다. */
  onDeleteRun: (runId: string) => void
  onRestartCoordinator: (runId: string) => void
  /** A paired Runtime's Jobs (remote runtime design Phase 6): its empty view says the Runtime has none here. */
  remote?: boolean
  /** Why the controls are off (a read-only pairing, Phase 7): every control is drawn disabled with this as its title.
   *  The sentence itself is said once, by the runtime selector above the list. Absent: the controls act. */
  disabledReason?: string
  /** Why the Runtime whose Jobs these are starts no new work now (short resources design §6), or null. A shortage of
   *  disk or memory is said in a line at the top; the count of work agents it runs at once is not, and shows on the
   *  chips alone. */
  hold?: Hold | null
  /** How many work agents wait to start, by Run id. A row's Run is its `foldedRunId`, else its own id. */
  held?: Readonly<Record<string, number>>
  /** The Runs that wait for the computer that handed them over, by Run id. */
  awayRuns?: readonly string[]
  /** Opens a session of a worker on another computer, in a tab of that Runtime. Absent for a paired Runtime's own Jobs:
   *  the computers they name are paired with it, not with this one. */
  onOpenRemote?: (runtimeId: string, sessionId: string) => void
  /** The paired Runtime's name, for the line at the top. Absent on the remote's own app, which says "this computer". */
  holdName?: string
  /** Opens that Runtime's detail in Settings. Absent: the line has no button (the remote's own app). */
  onHoldDetails?: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const acts = { onPauseRun, onResumeRun, onDeleteRun, onRestartCoordinator }
  const say = t as unknown as (key: MessageKey, params?: Record<string, string | number>) => string
  const heldShort = holdIsShort(hold)
  const heldWhy = hold ? holdReason(hold, say) : undefined
  const heldOf = (r: JobRow): number => {
    const n = held?.[r.foldedRunId ?? r.id]
    return typeof n === 'number' && n > 0 ? n : 0
  }
  const isAway = (r: JobRow): boolean => awayRuns?.includes(r.foldedRunId ?? r.id) ?? false
  // "+ From a source" (plugin Phase 4 J20) under "+ New job", in both places it stands: this machine's projects only
  const newFromSource =
    onNewFromSource !== undefined && !remote ? (
      <button className="jobs-new jobs-new-source" disabled={disabledReason !== undefined} title={disabledReason} onClick={onNewFromSource}>
        + {t('jobs.source.open')}
      </button>
    ) : null
  // Runs the user collapsed. Absence means expanded — a Run that just appeared, or one from before this
  // component ever rendered, opens by default rather than needing to be found and expanded by hand.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  // One function for every card (audit UI-11), so a memoized card is not drawn again for a new closure.
  const toggle = useCallback((runId: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(runId)) next.delete(runId)
      else next.add(runId)
      return next
    })
  }, [])

  // 도는 것이 없으면 타이머도 없다 — 아무것도 안 변하는 화면을 1초마다 다시 그릴 이유가 없다.
  // 조건을 스냅샷에서 뽑는 덕분에 마지막 워커가 끝나면 다음 푸시에서 저절로 꺼진다.
  // waiting 도 센다 — 지금은 열린 Dispatch 만 대기 중이 되므로 늘 startedAt 과 함께 오지만
  // (view.ts 의 jobTaskOf), 카운트다운이 그 우연에 기대면 안 된다: startedAt 없이 waiting 만
  // 오는 날 이 조건이 그대로면 시계가 멈춘 채 남은 시간이 굳는다.
  const anyRunning =
    snapshot?.runs.some(
      (r) =>
        r.tasks.some((tk) => tk.startedAt || tk.waiting) ||
        (r.children ?? []).some((kid) => kid.tasks.some((tk) => tk.startedAt || tk.waiting))
    ) ?? false
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    if (!anyRunning) return
    const id = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(id)
  }, [anyRunning])

  // 넷 중 어느 화면인가. **순서는 core 가 정한다**(jobsViewScreen) — 이 순서가 틀렸던 것을 어떤
  // 테스트도 보지 못했고, 사람이 화면을 보고서야 잡았다(ruling F41).
  const screen = jobsViewScreen({ hostGate, snapshot })

  // **The Host is why there is nothing, and saying so is the whole point of this state.** The app no
  // longer owns orchestration.json (host control plane design §6), so with no Host there is no state
  // — and the empty state below would tell a person with a dozen Jobs that they have none. The four
  // features that stop with it are named here rather than each growing a surface of its own (F35).
  //
  // **프로젝트가 열려 있든 아니든 그린다.** 열린 프로젝트가 없는 창이야말로 이 화면을 만날 가능성이
  // 가장 높은 쪽이다(갓 설치한 앱, 아직 세션을 안 연 창) — 그래서 이 값은 스냅샷을 타고 오지 않는다.
  if (screen === 'host' && hostGate) {
    const waiting = hostGate.state === 'waiting'
    return (
      <div className="jobs-empty">
        <p>{t(waiting ? 'jobs.host.waiting' : 'jobs.host.unreachable')}</p>
        <p className="jobs-empty-hint">{t('jobs.host.features')}</p>
        {/* 못 붙은 뒤에만 사유와 기록을 적는다 — 아직 시도 중일 때는 적을 사유가 없고, 있지도
            않은 실패를 화면에 두면 기다리는 중을 실패로 읽는다. */}
        {!waiting && hostGate.reason && (
          <p className="jobs-empty-hint">{t('jobs.host.reason', { reason: hostGate.reason })}</p>
        )}
        {!waiting && (
          <>
            <p className="jobs-empty-hint">{t('jobs.host.retry')}</p>
            <p className="jobs-empty-hint">{t('jobs.host.log', { path: hostGate.logPath })}</p>
          </>
        )}
      </div>
    )
  }

  // Before the first orch.list response — nothing is known yet, so nothing is drawn (not even the
  // empty state, which would otherwise flash "no jobs" for a frame on every project switch).
  if (screen === 'blank' || snapshot === null) return <></>

  // The Runtime is short of disk or memory and starts no new work (short resources design §6). At the top of the list
  // and of the empty view alike: a Job made now would wait too. The sentence is what a reader is told when it appears;
  // the button stands outside it.
  const holdLine = hold?.why === 'update' ? (
    // A paired Runtime about to change its version: news, in its own tone. Its own app never sees this, since a change
    // is refused while that is open
    holdName !== undefined && (
      <div className="jobs-hold is-info">
        <Clock size={14} aria-hidden />
        <span role="status">{t('jobs.hold.update', { name: holdName })}</span>
        {onHoldDetails && <button onClick={onHoldDetails}>{t('jobs.hold.details')}</button>}
      </div>
    )
  ) : hold && heldShort && (
    <div className="jobs-hold">
      <CircleAlert size={14} aria-hidden />
      <span role="status">
        {holdName !== undefined
          ? t(hold.why === 'disk' ? 'jobs.hold.disk' : 'jobs.hold.memory', { name: holdName })
          : t(hold.why === 'disk' ? 'jobs.hold.disk.here' : 'jobs.hold.memory.here')}
        <span className="jobs-hold-figure">{` · ${holdFigureText(hold, say) ?? ''}`}</span>
      </span>
      {onHoldDetails && <button onClick={onHoldDetails}>{t('jobs.hold.details')}</button>}
    </div>
  )

  // 아무것도 움직이지 않는 까닭(한도 L3). 목록과 빈 화면 둘 다의 맨 위에 한 줄로 선다 — Run 이 있든
  // 없든 새로 만든 Job 도 움직이지 않으니 두 화면 모두 이것을 알아야 한다.
  const stallLine = stall && (
    <p className="jobs-stall" role="status">
      {stall.kind === 'unresponsive'
        ? t('jobs.stall.unresponsive')
        : stall.kind === 'reading'
          ? t('jobs.stall.reading')
          : t('jobs.stall.parked', { reason: t(stall.gate === 'unreadable' ? 'jobs.stall.gate.unreadable' : 'jobs.stall.gate.notMigrated') })}
    </p>
  )

  if (screen === 'empty') {
    // **프로젝트가 없을 때와 있을 때가 다른 화면이다.** 이 빈 상태는 둘 다에서 그려진다(App.tsx 가
    // 프로젝트 없을 때 일부러 `{ runs: [] }` 를 넣는다 — 빈 사이드바보다 낫다는 판단). 그런데
    // '+ 새 작업' 버튼은 프로젝트가 없으면 그릴 수 없다(아래 가드): 그때 두 문구를 그대로 두면
    // "여기서 바로 만들 수 있습니다" 가 버튼 없이 남아 **화면이 거짓말을 한다.** 그래서 문구도
    // 함께 갈라, 무엇을 하면 되는지 그 자리에서 말한다.
    return (
      <div className="jobs-empty">
        {holdLine}
        {stallLine}
        {/* A paired Runtime's empty view says the Runtime has no Jobs here, not "create one here". */}
        <p>{remote ? t('jobs.runtime.empty') : hasProject ? t('jobs.empty') : t('jobs.noProject')}</p>
        {!remote && (
          <p className="jobs-empty-hint">
            {hasProject ? t('jobs.empty.hint') : t('jobs.noProject.hint')}
          </p>
        )}
        {/* 아무것도 없을 때가 만들고 싶을 때다 — 목록이 생긴 뒤의 자리(아래)와 같은 버튼.
            hasProject 로 가드하는 이유는 위 hasProject 의 주석대로다: 그때 이 버튼을 누르면
            만들 자리도 없는 newRunOpen 이 true 로 남아 전역 단축키를 죽인다. */}
        {hasProject && (
          <button className="jobs-new" disabled={disabledReason !== undefined} title={disabledReason} onClick={onNewRun}>
            + {t('jobs.new.open')}
          </button>
        )}
        {hasProject && newFromSource}
      </div>
    )
  }

  return (
    <section className="jobs-view">
      {holdLine}
      {stallLine}
      {/* 목록 위, 첫 자식 — 아이콘을 새로 만들지 않는다: '+' 글자로 충분하다 */}
      <button className="jobs-new" disabled={disabledReason !== undefined} title={disabledReason} onClick={onNewRun}>
        + {t('jobs.new.open')}
      </button>
      {newFromSource}
      {/* **회차가 여럿이면 예약이 아니어도 펼치는 카드다.** 접히는 카드를 예약에만 쓰던 것은 회차가
          예약에서만 생겼기 때문이고, 이제는 끝난 Job 을 다시 돌려도 생긴다 — 조건을 `schedule` 로
          두면 그 회차들이 화면에서 통째로 사라진다(상태에는 있는데 그리는 곳이 없다). */}
      {snapshot.runs.map((run) =>
        run.schedule || (run.children?.length ?? 0) > 0 ? (
          <ScheduleCard
            key={run.id}
            run={run}
            open={!collapsed.has(run.id)}
            onToggle={() => toggle(run.id)}
            collapsed={collapsed}
            onToggleChild={toggle}
            nowMs={nowMs}
            canOpenSession={canOpenSession}
            onOpenSession={onOpenSession}
            onOpenRun={onOpenRun}
            onPauseRun={acts.onPauseRun}
            onResumeRun={acts.onResumeRun}
            onDeleteRun={acts.onDeleteRun}
            onRestartCoordinator={acts.onRestartCoordinator}
            disabledReason={disabledReason}
            heldOf={heldOf}
            heldWhy={heldWhy}
            heldShort={heldShort}
            isAway={isAway}
            onOpenRemote={onOpenRemote}
          />
        ) : (
          <RunCard
            key={run.id}
            run={run}
            open={!collapsed.has(run.id)}
            onToggle={toggle}
            nowMs={clockFor(run, nowMs)}
            canOpenSession={canOpenSession}
            onOpenSession={onOpenSession}
            onOpenRun={onOpenRun}
            onDeleteRun={acts.onDeleteRun}
            onRestartCoordinator={acts.onRestartCoordinator}
            disabledReason={disabledReason}
            held={heldOf(run)}
            heldWhy={heldWhy}
            heldShort={heldShort}
            away={isAway(run)}
            onOpenRemote={onOpenRemote}
          />
        )
      )}
    </section>
  )
}
