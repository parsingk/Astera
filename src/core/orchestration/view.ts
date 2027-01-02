// Read-only projections of OrchState for the Jobs sidebar. The renderer has no test environment
// (vitest runs environment: 'node', no jsdom), so every judgement the view needs lives here.
//
// This module is main-side, not renderer-side: it imports isSamePath and repoPathOf, both of which
// pull in node:path, so it must not be added to tsconfig.web.json's include. The renderer never
// calls these functions directly — it consumes the already-folded OrchSnapshot snapshotFor returns,
// which the 'orch.list' handler and the 'orch:state' push (src/main/ipc.ts) both hand across the
// bridge.
// Adding this file to the web tsconfig to make an import resolve is the wrong fix; it
// either fails (files/tree.ts's node:path import has no declarations there) or "succeeds" by adding
// "types": ["node"], which loosens the guard that keeps Node globals out of the renderer typecheck.
import { isSamePath } from '../files/tree'
import { findProjectByPath } from './projects'
import { mergedEndsFrom, runsWorkingIn, runWorktreesFrom } from './integrate'
import type { JobRow, JobTask, NeedsPersonKind, OrchSnapshot, WorktreeInfo } from '../types'
import { repoPathOf } from '../worktrees/repo'
import { coordinatorStarting, type OrchState, type SilentRemote } from './state'
import { eventCountsOf } from './timeline'
import { isTerminal, outcomeOf, outcomeOfTasks, tasksOwnedBy, withoutSupersededLifecycle } from './running'
import { checkConfigIdsOf, ofCurrentRevision, policyOfJob, repairCountIn, reviewRoundIn } from './convergence'
import { githubLifecycleOf } from '../github/view'
import { isLifecycleTask, lifecycleFactsIn } from './lifecycleTask'
import type { Dispatch, Gate, Job, JobRun, Message, Task } from './types'
import { appCoordinatorOf } from './appCoordinator'
import { computerOf } from './computerView'

/** 한 프로젝트에 속한 Run 들, 최신순.
 *
 *  끝난 Run 을 아래로 보내는 것은 여기가 아니라 snapshotFor 다 — 그 판정(outcomeOf)이 Task 를
 *  읽어야 하는데 이 함수는 Run 만 돌려준다.
 *
 *  Matching is isSamePath rather than ===: Run.cwd is the project root even when the Run works in
 *  its own worktree (Run.worktree holds that, and this comparison deliberately does not look at it —
 *  a Run belongs to the project it was created for), but the same path can arrive with a different drive
 *  letter or casing on win32, and a string compare would silently drop the Run from the list.
 *  isPathWithin (base-or-below) is the wrong shape here, not just a stricter one than needed:
 *  orchestration.json is a single app-wide store, not scoped per project, and nothing constrains
 *  what --cwd a Run is created with, so "at or below" would also match a Run whose cwd is a nested
 *  repository below this project root — a Run that belongs to that nested project, not this one.
 *
 *  r.cwd 는 비교 전에 repoPathOf 를 통과한다 — **양쪽을 같은 방식으로 정규화하는 것**이 요점이다.
 *  'orch.list' 는 렌더러가 보낸 경로에 이미 repoPathOf 를 걸어 저장소 경로로 만들어 두는데
 *  (src/main/ipc.ts), 워크트리 안에서 만들어진 Run 은 cwd 가 워크트리 그대로다. 워크트리는
 *  레지스트리 루트(기본 ~/astera-worktrees) 아래, 저장소 **밖**에 있어서 저장 시점의 정규화
 *  (projectRootOf)가 닿지 않으므로, 여기서 되돌리지 않으면 그 Run 은 저장소 탭에서도 워크트리
 *  탭에서도 보이지 않는다. repoPathOf 는 등록된 워크트리에 대한 정확 일치 조회이고 나머지 경로는
 *  그대로 통과시키므로, 이 정규화가 소유 판정을 넓히지는 않는다.
 *
 *  worktrees 를 주입받는 이유는 snapshotFor 의 isKnownSession 과 같다 — 레지스트리는 main 의
 *  것이고(core.worktrees) 이 층은 프레임워크에 의존하지 않는다. */
export function jobsForProject(
  state: OrchState,
  projectPath: string,
  worktrees: WorktreeInfo[]
): Job[] {
  const project = findProjectByPath(state, projectPath)
  // The registered ids, once, rather than a search of every project per Job (performance audit M1)
  const projectIds = new Set(state.projects.map((p) => p.id))
  return state.jobs
    .filter((r) => {
      // **`projectId` wins, but only when it resolves.** A Run made since projects were registered
      // names one, and an id compare is exactly right for it — no path shape can change the answer.
      // A dangling id (the project record is gone) falls through to the path instead of hiding the
      // Run: the derivation below is what every Run made before this field used, so it is the answer
      // that was already correct rather than a guess, and a Job that vanishes from the list is worse
      // than one listed by its folder.
      if (r.projectId !== undefined && projectIds.has(r.projectId))
        return r.projectId === project?.id
      return isSamePath(projectPath, repoPathOf(worktrees, r.cwd))
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Completed Tasks over total Tasks, unweighted.
 *
 *  'failed' does not count as done: a Task can still be retried until consecutiveFailures reaches
 *  FAILURE_LIMIT, and counting it would make the bar run ahead and then fall back on the next
 *  attempt. (The direction document's mock reads "5/7 … 78%"; 5/7 is 71% — the ratio here is the
 *  plain one, not that figure.) */
export function progressOf(state: OrchState, runId: string): { done: number; total: number } {
  return progressOfTasks(tasksOwnedBy(state, runId))
}

const progressOfTasks = (all: readonly Task[]): { done: number; total: number } => {
  // A lifecycle Task `runs reconverge` superseded is not part of the Run's work any more (G5c final review M1)
  const tasks = withoutSupersededLifecycle(all)
  return { done: tasks.filter((t) => t.status === 'completed').length, total: tasks.length }
}

// isTerminal and outcomeOf live in running.ts, which the renderer's build can include; view.ts
// does not. They are re-exported here for the callers that always took them from this file.
export { isTerminal, outcomeOf }

/** How much of a Job's objective a sidebar row carries (5d, from the performance review): the row shows a line of it and
 *  its tooltip a paragraph, and a ticket's objective is up to 60,000 characters, pushed on every change. */
export const OBJECTIVE_PREVIEW_MAX = 500

/** The first OBJECTIVE_PREVIEW_MAX characters, with `…` when there were more, never splitting a surrogate pair. */
const previewOf = (text: string): string => {
  if (text.length <= OBJECTIVE_PREVIEW_MAX) return text
  const high = text.charCodeAt(OBJECTIVE_PREVIEW_MAX - 1)
  const end = high >= 0xd800 && high <= 0xdbff ? OBJECTIVE_PREVIEW_MAX - 1 : OBJECTIVE_PREVIEW_MAX
  return `${text.slice(0, end)}…`
}

/** One Task row.
 *
 *  sessionId comes from the Task's most recent Dispatch, not from the open one: a retry opens a new
 *  Dispatch for the same Task, and a finished worker's session is still the session this row points
 *  at. It is dropped unless isKnownSession accepts it — that predicate asks whether **this process
 *  still has a session under that id**, which excludes exactly two things:
 *
 *  - the `pending:<hex>` placeholder worker-start commits before the coordinator has produced a real
 *    session id (server.ts) — that value names no session and would otherwise reach the renderer on
 *    every dispatch, for as long as the spawn and the worktree take;
 *  - a Dispatch left over from a previous app run — orchestration.json outlives the process, the
 *    session map does not.
 *
 *  It is **not** a liveness check and must not be read as one. A worker that exited keeps its entry
 *  in the session map (SessionManager only flips status to 'exited'; nothing is ever removed), so its
 *  tab is still there and its row stays clickable — which is what the user wants after a worker
 *  finishes. worker-release kills the PTY, and that lands in the same place: still listed, still
 *  clickable.
 *
 *  provider and startedAt are a separate lookup, and separate on purpose: they answer "is this
 *  running right now", so they come from the **open** Dispatch, while sessionId answers "what tab
 *  does this row open" and keeps pointing at the most recent Dispatch even once it has ended.
 *
 *  **The two lookups always land on the same record when either finds one**, and that is not a
 *  coincidence worth removing: openDispatch and openReviewDispatch both reject a Task that already
 *  has an open Dispatch (state.ts), so a retry can only start after the previous attempt ended and
 *  its startedAt is therefore always the largest. What actually differs is the *absence* — once
 *  nothing is running, provider and startedAt vanish while sessionId stays. That is the behaviour
 *  the sidebar needs: the badge and the clock must disappear the moment the work stops, well before
 *  the tab they sat next to stops being worth opening. Keeping the lookups apart is how each one
 *  says what it means rather than what it happens to equal. */
const needsPersonFor = (
  running: Dispatch | undefined,
  isKnownSession: (sessionId: string) => boolean,
  needsPersonOf: (sessionId: string) => NeedsPersonKind | null
): Pick<JobTask, 'needsPerson'> => {
  if (!running || !isKnownSession(running.sessionId)) return {}
  const kind = needsPersonOf(running.sessionId)
  return kind === null ? {} : { needsPerson: { kind } }
}

export function jobTaskOf(
  ix: FoldIndex,
  task: Task,
  isKnownSession: (sessionId: string) => boolean,
  needsPersonOf: (sessionId: string) => NeedsPersonKind | null
): JobTask {
  const own = ix.dispatchesByTask.get(task.id) ?? []
  const dispatches = [...own].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  const latest = dispatches[dispatches.length - 1]
  // 열린 Dispatch 만이 "지금 도는 중"을 말할 수 있다. 위 주석대로 이것은 latest 와 같은 레코드가
  // 되지만, 같아지는 것이 규칙(Task 당 열린 Dispatch 하나)의 결과일 뿐이므로 뜻이 다른 두 조회를
  // 하나로 합치지 않는다 — 합치면 그 규칙이 바뀌는 날 조용히 틀린다.
  const running = dispatches.find((d) => !d.outcome && !d.endedAt)
  const open = [...(ix.openGatesByTask.get(task.id) ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  // waiting 은 running 에서만 읽는다 — latest 를 쓰면 끝난 Dispatch 의 열린 항목(앱이 꺼져
  // outcome_unknown 으로 닫힌 경우)이 "아직 기다리는 중"으로 보인다. 그 Dispatch 는 이미 끝났으므로
  // 아무도 그 리셋을 기다리지 않는다.
  // A round a person let go on without a check (plugin Phase 5 C9 skip-check) is drawn as it runs: the results it
  // carries, the skipped check as skipped, and the old round's rest, of which the first runs now. Only while it is
  // live, as state.ts's liveCheckResume says: task-update can leave one behind a newer attempt, or a Task no longer
  // validating, and that round is not the one running (5c final review M3)
  const latestAttempt = dispatches.filter((d) => !d.review).at(-1)
  const resume = task.status === 'validating' && task.checkResume?.dispatchId === latestAttempt?.id ? task.checkResume : undefined
  const round = resume ? [...resume.done, ...(task.checks ?? []).slice(resume.done.length)] : task.checks
  const entries = running?.resumes ?? []
  const openEntry =
    entries.length > 0 && entries[entries.length - 1].resumedAt === undefined
      ? entries[entries.length - 1]
      : null
  const done = entries.filter((e) => e.resumedAt !== undefined).length
  // 수렴 판정은 policyOf 다 — `convergence !== undefined` 가 아니다(Plan 1 설계 §18): 손으로 null 을 적어 둔 Run 이
  // "켜진 것" 으로 읽히면 안 된다. 기본값이 채워진 정책이라 화면이 3/2 를 지어내지 않는다.
  const job = task.runId === undefined ? ix.jobById.get(task.jobId ?? '') : ix.jobOfRun(task.runId)
  const policy = policyOfJob(task.runId === undefined ? undefined : job)
  const silent = task.runId !== undefined && !ix.pausedRuns.has(task.runId) ? ix.silent.get(task.placement?.runtimeId ?? '') : undefined
  const computer = computerOf(job, task, latestAttempt, silent)
  return {
    // The lifecycle Task, and what its round waits on (G7b)
    ...(isLifecycleTask(task)
      ? {
          lifecycle: task.ciWait
            ? {
                ciWait: {
                  ...(task.ciWait.pr !== undefined ? { pr: task.ciWait.pr } : {}),
                  ...(task.ciWait.sha !== undefined ? { sha: task.ciWait.sha } : {}),
                  since: task.ciWait.waitingSince ?? task.ciWait.since
                }
              }
            : {}
        }
      : {}),
    id: task.id,
    title: task.title,
    status: task.status,
    ...(task.accountIds !== undefined ? { accountIds: task.accountIds } : {}),
    ...(task.agentProfileId !== undefined ? { agentProfileId: task.agentProfileId } : {}),
    sessionId: latest && isKnownSession(latest.sessionId) ? latest.sessionId : undefined,
    // Only the open attempt can wait on a person: an ended one has nobody at its prompt (R3 gap 1). One stopped by its
    // usage limit waits on the reset, which `waiting` below says (final review)
    // The screen of a worker on another computer waits there; its computer says that it does, not for what
    ...(running?.remote?.state?.at === 'working' && running.remote.state.blocked && !computer?.lost
      ? { needsPerson: { kind: 'input' as const } }
      : openEntry
        ? {}
        : needsPersonFor(running, isKnownSession, needsPersonOf)),
    // The oldest open Gate is the one the orchestrator has to answer first, so that is the one the
    // row shows and the one the answer form resolves. openGates carries the rest as a count rather
    // than a second question. id 가 함께 가는 이유는 gate-resolve 가 그것을 요구하기 때문이고,
    // options 는 코디네이터가 고를 것을 준 경우다 — 셋이 한 묶음인 이유는 JobTask.gate 의 주석에 있다.
    ...(open[0]
      ? {
          gate: {
            id: open[0].id,
            question: open[0].question,
            ...(open[0].options ? { options: open[0].options } : {}),
            // 사이드바 "소진" 칩의 유일한 근거 — JobTask.gate 의 주석
            ...(open[0].kind ? { kind: open[0].kind } : {})
          }
        }
      : {}),
    openGates: open.length,
    ...(running ? { provider: running.provider, startedAt: running.startedAt } : {}),
    ...(running?.externalReviewer ? { externalReviewer: running.externalReviewer } : {}),
    ...(running?.externalAgent ? { externalAgent: running.externalAgent } : {}),
    ...(task.externalAgentId !== undefined ? { externalAgentId: task.externalAgentId } : {}),
    ...(running && ix.permissionAskByDispatch.has(running.id)
      ? {
          permissionAsk: {
            id: ix.permissionAskByDispatch.get(running.id)!.id,
            question: ix.permissionAskByDispatch.get(running.id)!.body,
            ...(ix.permissionAskByDispatch.get(running.id)!.options ? { options: ix.permissionAskByDispatch.get(running.id)!.options } : {})
          }
        }
      : {}),
    ...(openEntry
      ? {
          waiting: {
            accountId: openEntry.fromAccountId,
            // 사유를 함께 보낸다 — 리셋을 기다리는 정지와 계정을 바꾸는 정지는 그리는 것이 다르고,
            // 화면에는 그것을 되살릴 다른 재료가 없다(JobTask.waiting 의 주석).
            reason: openEntry.reason,
            // 다시 시도할 시각일 뿐이면 내지 않는다 — 읽는 화면은 모두 이 값을 리셋 시각으로 말한다
            ...(openEntry.resetsAt !== undefined && !openEntry.retryOnly ? { resetsAt: openEntry.resetsAt } : {})
          }
        }
      : {}),
    ...(done > 0 ? { resumes: done } : {}),
    // 검사 결과는 **검사가 걸린 모든 Task** 에 — 자동 수정을 켠 Run 만이 아니다(UI 설계 U2). 칩이 그리는 것만
    // 싣는다: 출력 꼬리는 이 스냅숏이 사이드바 푸시마다 나가는 것이라 빼고(U4), 시간은 ISO 둘이 아니라 뺄셈
    // 결과 하나로 — 렌더러가 계산하면 테스트할 자리가 없다.
    ...(round?.length
      ? {
          checks: round.map((c) => ({
            configId: c.configId,
            name: c.name,
            status: c.status,
            ...(c.exitCode !== undefined ? { exitCode: c.exitCode } : {}),
            ...(c.startedAt && c.endedAt ? { durationMs: Date.parse(c.endedAt) - Date.parse(c.startedAt) } : {}),
            ...(c.unstable ? { unstable: true as const } : {}),
            ...(c.skipped ? { skipped: true as const } : {}),
            ...(c.unknown ? { unknown: true as const } : {}),
            ...(c.outsideSandbox ? { outsideSandbox: true as const } : {})
          }))
        }
      : {}),
    ...(resume ? { resumeAt: resume.rest[0] ?? null } : {}),
    ...(task.recheck !== undefined ? { recheckAt: task.recheck.at } : {}),
    // 예산과 진행은 정책 있는 Run 에만(U3)
    ...(policy
      ? {
          convergence: {
            // repairCountOf 는 실제로 연 repair Dispatch 수를 세는데, 그 수가 maxFixAttempts 를 넘을 수 있다 —
            // (1) 사람이 소진된 Gate 에 "한 번 더 수정"으로 답하면 예산 밖의 repair 가 열리고(Dispatch.grantedExtra),
            // (2) 크래시로 repair Dispatch 를 잃으면 그것과 복구가 새로 여는 replacement 가 둘 다 `.repair` 를 달고
            // 남는다(repair.ts 의 repairSpec 주석 — 유령이 영영 세어진다). 두 경우 다 Task 는 dispatched 에 repair
            // 가 열려 있어 칩이 그려지고, 클램프 없이는 "수정 4/3" 처럼 분모를 넘는 값을 그대로 보였다.
            // 분모는 예산이므로 여기서 맞춘다: 크래시 쪽은 유령이 부풀린 값이라 셀 것이 아니고, grantedExtra 쪽은
            // 예산을 실제로 다 썼으므로 3/3 이 진행을 속이는 거짓말이 아니다. grantedExtra 를 스냅숏에 실어
            // "3/3 (+1 허락)" 같은 별도 문구를 쓰는 것이 더 나은 답이지만 다음 조각의 Completion 블록 몫이다.
            // The current revision's alone (universal agents Task 12): a revision's budget starts afresh
            repairs: Math.min(repairCountIn(ofCurrentRevision(own, task)), policy.maxFixAttempts),
            maxFixAttempts: policy.maxFixAttempts,
            reviewRound: reviewRoundIn(ofCurrentRevision(own, task)),
            maxReviewRounds: policy.maxReviewRounds,
            repairing: running?.repair ?? null,
            stopped: task.convergenceOff === true
          }
        }
      : {}),
    ...(computer ? { computer } : {})
  }
}

/** The lists one fold reads, grouped once (performance audit M1). The fold runs after every commit on main's thread,
 *  and it used to filter every list once per row and once per Task. Every group keeps state order, which is the order
 *  each filter it replaces gave, so a sort with ties lands where it did. */
export interface FoldIndex {
  /** tasksOwnedBy: a Task under its Run's id and under its Job's id */
  owned: Map<string, Task[]>
  tasksByRun: Map<string, Task[]>
  tasksByJob: Map<string, Task[]>
  dispatchesByTask: Map<string, Dispatch[]>
  /** runWorktrees' Dispatches: those of every Task with that Run id */
  dispatchesByRun: Map<string, Dispatch[]>
  openGatesByTask: Map<string, Gate[]>
  /** The unanswered question on each open external agent work Dispatch (Phase 5 A1): its permission request */
  permissionAskByDispatch: Map<string, Message>
  runsByJob: Map<string, JobRun[]>
  /** jobOf: the first Job under that id */
  jobById: Map<string, Job>
  /** jobOfRunId: the first Run under that id, then its Job */
  jobOfRun: (runId: string) => Job | undefined
  pausedRuns: Set<string>
  /** The remotes that do not answer and that a Task waits for, by id */
  silent: Map<string, SilentRemote>
  eventCounts: Map<string, number>
}

export function foldIndex(state: OrchState): FoldIndex {
  const push = <K, V>(m: Map<K, V[]>, k: K, v: V): void => {
    const xs = m.get(k)
    if (xs === undefined) m.set(k, [v])
    else xs.push(v)
  }
  const owned = new Map<string, Task[]>()
  const tasksByRun = new Map<string, Task[]>()
  const tasksByJob = new Map<string, Task[]>()
  const runsOfTask = new Map<string, Set<string>>()
  for (const t of state.tasks) {
    if (t.runId !== undefined) {
      push(owned, t.runId, t)
      push(tasksByRun, t.runId, t)
      const runs = runsOfTask.get(t.id)
      if (runs === undefined) runsOfTask.set(t.id, new Set([t.runId]))
      else runs.add(t.runId)
    }
    if (t.jobId !== undefined) {
      if (t.jobId !== t.runId) push(owned, t.jobId, t)
      push(tasksByJob, t.jobId, t)
    }
  }
  const dispatchesByTask = new Map<string, Dispatch[]>()
  const dispatchesByRun = new Map<string, Dispatch[]>()
  for (const d of state.dispatches) {
    push(dispatchesByTask, d.taskId, d)
    for (const runId of runsOfTask.get(d.taskId) ?? []) push(dispatchesByRun, runId, d)
  }
  const openGatesByTask = new Map<string, Gate[]>()
  for (const g of state.gates) if (g.status === 'open') push(openGatesByTask, g.taskId, g)
  const askingDispatches = new Set(state.dispatches.filter((d) => d.externalAgent && !d.outcome && !d.endedAt).map((d) => d.id))
  const permissionAskByDispatch = new Map<string, Message>()
  if (askingDispatches.size > 0)
    for (const m of state.messages)
      if (m.type === 'question' && !m.answered && m.dispatchId !== undefined && askingDispatches.has(m.dispatchId)) permissionAskByDispatch.set(m.dispatchId, m)
  const runsByJob = new Map<string, JobRun[]>()
  const runById = new Map<string, JobRun>()
  for (const r of state.runs) {
    push(runsByJob, r.jobId, r)
    if (!runById.has(r.id)) runById.set(r.id, r)
  }
  const jobById = new Map<string, Job>()
  for (const j of state.jobs) if (!jobById.has(j.id)) jobById.set(j.id, j)
  return {
    owned,
    tasksByRun,
    tasksByJob,
    dispatchesByTask,
    dispatchesByRun,
    openGatesByTask,
    permissionAskByDispatch,
    runsByJob,
    jobById,
    jobOfRun: (runId) => {
      const run = runById.get(runId)
      return run ? jobById.get(run.jobId) : undefined
    },
    pausedRuns: new Set(state.runs.filter((r) => r.paused || jobById.get(r.jobId)?.paused).map((r) => r.id)),
    silent: new Map((state.silentRemotes ?? []).map((x) => [x.runtimeId, x])),
    eventCounts: eventCountsOf(state)
  }
}

/** The whole Jobs sidebar payload for one project — what both 'orch.list' and the 'orch:state' push
 *  send. Folding here rather than in the IPC layer is what makes these rules testable: src/main/ipc.ts
 *  imports electron at line 1 and exposes nothing but registerIpc(core, win, …), so a function defined
 *  inside it cannot be reached by a test at all. That is a property of **that file**, not of main —
 *  vitest.config.ts includes main's test files as well and 32 of them exist. The renderer is the
 *  layer with no test environment at all (vitest runs environment: 'node', no jsdom).
 *
 *  isKnownSession is injected because session ownership belongs to main (core.sessions.list()) and
 *  this layer is framework-free. worktrees is injected for the same reason — the registry is
 *  core.worktrees, and runsForProject needs it to map a worktree-rooted Run.cwd back to its
 *  repository (see there). nextFireOf is injected for the same reason again — a template's next
 *  fire time lives in the ticker's memory, not in OrchState. */
/** Ordinary Tasks there are, and none names a local check (design §7.2 S16): every repair goes to GitHub CI unchecked
 *  locally. The lifecycle Task is not one of them. */
const noLocalCheck = (tasks: readonly Task[]): boolean => {
  const ordinary = tasks.filter((t) => !isLifecycleTask(t))
  return ordinary.length > 0 && ordinary.every((t) => checkConfigIdsOf(t).length === 0)
}

export function snapshotFor(
  state: OrchState,
  projectPath: string,
  isKnownSession: (sessionId: string) => boolean,
  worktrees: WorktreeInfo[],
  /** 예약 템플릿의 다음 발화 시각(epoch ms), 없으면 null. **상태에 없는 값이라 주입된다** —
   *  무장은 ticker 의 메모리에 있다(src/main/ipc.ts). isKnownSession 과 같은 갈래다. */
  nextFireOf: (runId: string) => number | null,
  /** 그 폴더가 아직 있는가. **상태에 없는 값이라 주입된다** — Dispatch 의 cwd 는 워크트리를 지운 뒤에도
   *  상태에 남으므로 runWorktrees 는 이미 사라진 폴더를 계속 낸다. 걸러내지 않으면 삭제 확인 창이
   *  "워크트리 3개" 라고 말하면서 실제로는 두 개만 있는 일이 생긴다(그렇게 보고됐다).
   *
   *  레지스트리가 아니라 **존재**를 묻는다. 레지스트리는 앱이 만든 것만 알아서, 오케스트레이터가
   *  직접 만들어 워커를 넣은 워크트리를 빠뜨린다 — 그것도 사람이 지우고 합칠 수 있는 폴더다.
   *  isKnownSession·nextFireOf 와 같은 갈래로 주입받는다(이 층은 fs 를 만지지 않는다). */
  exists: (path: string) => boolean,
  /** Now, for the one time-bound fact a row reads: whether a coordinator start is still in flight
   *  (`coordinatorStarting`, Task 1 fix round 1 I1). Defaults to the clock; tests pass one. */
  nowMs: number = Date.now(),
  /** The names of the archived agent profiles a scheduled Job uses (lifecycle design §5), for its row's "waiting" line.
   *  Injected like nextFireOf: the profiles are not in the state. A hint only, so a caller with no store gives none. */
  archivedOf: (jobId: string) => string[] = () => [],
  /** Whether an open attempt's worker waits on a person (R3 gap 1). Injected like isKnownSession: the Host reads it from
   *  `sessionTurn`, main from the attention verdict; nothing stores it. */
  needsPersonOf: (sessionId: string) => NeedsPersonKind | null = () => null
): OrchSnapshot {
  // 폴더 사실을 **한 번만** 센다 — Run 마다 다시 세면 같은 순회가 Run 수만큼 돌고, 그보다 나쁜
  // 것은 두 값(폴더 수준과 Run 수준)이 다른 순간의 상태를 볼 수 있다는 것이다.
  const workingHere = runsWorkingIn(state, projectPath)
  const ix = foldIndex(state)

  /**
   * 한 줄을 만든다. **Job 줄과 회차 줄이 같은 함수에서 나온다** — 화면에서 둘은 같은 모양이고,
   * 다른 것은 어느 id 로 Task 를 세는가뿐이다.
   *
   * `ownerId` 가 Job 의 id 이면 정의 Task 를, 회차의 id 이면 그 회차의 Task 를 센다. 두 id 는
   * 접두사가 달라(`job_`·`run_`) 섞일 수 없다.
   */
  const rowFor = (job: Job, run: JobRun | undefined, asJob: boolean): JobRow => {
    // Task 를 어느 id 로 세는가. 회차가 있으면 그 회차의 것, 없으면 Job 의 정의다.
    const ownerId = run?.id ?? job.id
    // **줄의 id 는 다르다.** Job 줄은 언제나 Job 의 id 다 — 사람이 그 줄에서 여는 것도 지우는 것도
    // 계획이지 한 회차가 아니다. 회차 줄만 회차의 id 를 쓴다.
    const rowId = asJob ? job.id : (run?.id ?? job.id)
    const ownedTasks = ix.owned.get(ownerId) ?? []
    const { done, total } = progressOfTasks(ownedTasks)
    const runCwd = run ? ix.jobById.get(run.jobId)?.cwd : undefined
    const runDispatches = run ? (ix.dispatchesByRun.get(run.id) ?? []) : []
    const worktreesOf = (run ? runWorktreesFrom(run, runCwd, runDispatches) : []).filter(exists)
    const mergeCount = (run ? mergedEndsFrom(run, runCwd, runDispatches) : []).filter((e) => typeof e !== 'string' || exists(e)).length
    // The schedule's own row only, as nextFireAt: it is the plan that waits, not a Run a fire made
    const archived = run === undefined && job.schedule ? archivedOf(job.id) : []
    return {
      id: rowId,
      objective: previewOf(job.objective),
      // Run 이 그대로 들고 있는 값을 그대로 옮긴다 — 계산도 기본값도 여기서 넣지 않는다(JobRow
      // 의 주석과 같다). 워크트리 배치 규칙(동시 실행 한도가 1 이하일 때만 프로젝트 폴더)의
      // 판단은 이 값을 받은 렌더러가 한다. **provider 는 여기 없다** — Task 의 계정이 정하므로
      // 한 Run 에 하나의 값이 없다(JobRow 의 주석).
      // 빈 값은 싣지 않는다 — 거짓을 실으면 sameSnapshot 의 문자열을 이유 없이 늘린다(아래
      // worktrees·pendingStart 와 같은 관례)
      // Not while its start is in flight (I1: a second ▶ would start a second coordinator), and not on a
      // finished Run (I3: there is nothing left to manage), and not on a paused one (`runs resume` takes
      // it back; a Run a fire replaced is paused, U4). run-start answers all three the same way.
      ...(appCoordinatorOf(job) !== undefined &&
      run !== undefined &&
      run.coordinatorSessionId === undefined &&
      run.paused !== true &&
      !coordinatorStarting(run, nowMs) &&
      outcomeOfTasks(ix.owned.get(run.id) ?? []) === 'running'
        ? { coordinatorMissing: true }
        : {}),
      ...(run?.coordinatorNoToolsAt !== undefined ? { coordinatorNoTools: true as const } : {}),
      concurrency: job.concurrency,
      // The plan's, on every row of the Job, like `source`; the screen looks its name up (Agent Profiles design §8)
      ...(job.agentProfileId !== undefined ? { agentProfileId: job.agentProfileId } : {}),
      // The Job's model profile, which the New Task form follows by its name (model profiles design 3.7)
      ...(job.modelProfileId !== undefined ? { modelProfileId: job.modelProfileId } : {}),
      outcome: outcomeOfTasks(ownedTasks),
      done,
      total,
      eventCount: ix.eventCounts.get(ownerId) ?? 0,
      // 내가 그 폴더에 있고, 나 말고도 있는가. 크기만 보면 남의 얽힘까지 내 줄에 그리게 된다
      sharesProjectFolder: workingHere.has(ownerId) && workingHere.size > 1,
      ...(job.pendingStart ? { pendingStart: true } : {}),
      ...(job.paused || run?.paused ? { paused: true } : {}),
      // Why the schedule is paused, when a revoke paused it (remote governance design §8.2): on its own row, as `schedule`.
      // A controller's view never gets here with pausedBy, since jobs-view folds the sanitized state for it (ruling R8-2)
      ...(run === undefined && job.schedule && job.pausedBy ? { pausedRevokedFrom: job.pausedBy.name } : {}),
      // 빈 배열은 싣지 않는다 — sameSnapshot 의 문자열을 이유 없이 늘리고, "워크트리를 안 썼다" 와
      // "이 칸이 없다" 가 화면에서 같은 뜻이다(JobRow.children 과 같은 판단)
      ...(worktreesOf.length > 0 ? { worktrees: worktreesOf } : {}),
      ...(mergeCount > 0 ? { mergeCount } : {}),
      // A Job row folded onto its one Run: name the Run, for run-merge (JobRow.foldedRunId)
      ...(asJob && run !== undefined ? { foldedRunId: run.id } : {}),
      ...(!asJob ? { jobId: job.id } : {}),
      // 예약은 계획의 것이라 Job 줄에만 싣는다 — 회차 줄에 실으면 화면이 그 회차를 또 하나의
      // 예약으로 읽는다
      ...(run === undefined && job.schedule ? { schedule: job.schedule } : {}),
      ...(run === undefined && job.fireCount !== undefined ? { fireCount: job.fireCount } : {}),
      ...(run !== undefined ? { fireOrdinal: run.ordinal } : {}),
      // Where the Job came from (plugin Phase 4 J18), on every row of the Job: the chip opens the ticket
      ...(job.source ? { source: job.source } : {}),
      // A lifecycle Run's GitHub side, as runs get derives it (G7b)
      // From the fold's index, scanning nothing per row (final review M1)
      ...(run !== undefined && job.github
        ? {
            github: githubLifecycleOf(
              job.github,
              run.githubState,
              lifecycleFactsIn(
                ix.tasksByRun.get(run.id) ?? [],
                (id) => ix.openGatesByTask.get(id)?.[0],
                (id) => ix.dispatchesByTask.get(id) ?? [],
                policyOfJob(job)?.maxFixAttempts
              )
            )
          }
        : {}),
      ...(run !== undefined && job.github && noLocalCheck(ix.tasksByRun.get(run.id) ?? []) ? { githubNoLocalCheck: true } : {}),
      ...(run === undefined && job.schedule && nextFireOf(job.id) !== null
        ? { nextFireAt: nextFireOf(job.id) as number }
        : {}),
      ...(archived.length > 0 ? { archivedProfiles: archived } : {}),
      ...(job.computers ? { computers: job.computers.remotes.length + (job.computers.here ? 1 : 0) } : {}),
      ...(job.placed ? { placed: true as const } : {}),
      // createdAt ascending — the order the orchestrator declared the Tasks in, which is the order
      // the dependency chain reads in. Task.deps is not a total order, so it cannot sort this.
      tasks: [...((run ? ix.tasksByRun.get(run.id) : ix.tasksByJob.get(job.id)) ?? [])]
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((t) => jobTaskOf(ix, t, isKnownSession, needsPersonOf))
    }
  }

  // 최신 회차가 먼저. 번호가 같으면(옛 파일에서 온 회차는 번호가 없어 1 로 읽힌다) 만든 시각으로
  // 가른다 — 목록의 순서가 입력 순서에 기대면 안 된다.
  const runsOf = (job: Job): JobRun[] =>
    [...(ix.runsByJob.get(job.id) ?? [])]
      .sort((a, b) => b.ordinal - a.ordinal || b.createdAt.localeCompare(a.createdAt))

  const runs = jobsForProject(state, projectPath, worktrees).map((job): JobRow => {
    const mine = runsOf(job)
    // **회차를 언제 펼치는가.** 예약은 언제나 펼친다 — 계획과 발화는 사람에게 다른 것이고, 오늘도
    // 그렇게 보였다. 예약이 아닌 Job 은 회차가 둘 이상일 때만 펼친다: 한 번 돌린 Job 에 "1회차"
    // 한 줄을 매다는 것은 접는 것도 펴는 것도 아무 뜻이 없다(설계 §13.1).
    const nested = job.schedule !== undefined || mine.length > 1
    // 펼치지 않는 Job 의 줄은 **그 한 회차의 진행률**을 그대로 보여 준다 — 목표와 진행이 한 줄에
    // 같이 보여야 한다. 그래도 줄의 id 는 Job 의 것이다(rowFor 의 주석).
    const row = rowFor(job, nested ? undefined : mine[0], true)
    if (!nested) return row
    const children = mine.map((r) => rowFor(job, r, false))
    return children.length > 0 ? { ...row, children } : row
  })
  // **접는 단계가 없어졌다.** 예전에는 한 배열에 섞인 Run 들을 templateId 로 되짚어 부모를 찾고,
  // 부모가 이 프로젝트에 없는 고아 회차를 최상위에 남겨 두는 처리까지 해야 했다. 이제 회차는 Job 에
  // 매달려 있으므로 위에서 이미 제자리에 들어간다 — 고아가 생길 자리가 없다.
  const top = runs
  // 도는 Job 이 먼저. jobsForProject 가 이미 최신순으로 정렬해 두었고 Array.prototype.sort 는
  // 안정 정렬이라, 같은 그룹 안의 최신순은 이 단계에서 보존된다.
  //
  // 예약은 언제나 이 앞 묶음에 들어간다 — outcomeOf 가 배치되지 않는 정의 Task 를 terminal 로 보지
  // 않아 늘 'running' 을 준다. 우연이지만 원하는 자리다: 예약은 지금 도는 것과 함께 위에 있어야
  // 하고, 아래로 내려가면 회차가 쌓일수록 정의를 찾기 어려워진다.
  return {
    runs: top.sort((a, b) => {
      const ar = a.outcome === 'running'
      const br = b.outcome === 'running'
      return ar === br ? 0 : ar ? -1 : 1
    }),
    projectFolderBusy: workingHere.size > 0
  }
}

/** Whether two folds show the same thing — the guard that keeps a push from going out when nothing
 *  the view can see has changed.
 *
 *  Most orchestration writes still do not touch this projection: a heartbeat, a Delivery being taken
 *  or acknowledged. All of them commit state, and the push hangs off every commit (src/main/ipc.ts),
 *  so without this the sidebar is re-sent constantly with an identical payload. Comparing the result
 *  instead of debouncing the trigger kills the whole class and has nothing to tune.
 *
 *  **A status message is deliberately no longer in that list.** JobRow.eventCount counts the
 *  timeline's events, so any message that becomes an event changes this fold and lets the push
 *  through — that is the point of the field (see there), because a question or a progress report
 *  moves no Task status and would otherwise never reach the renderer. heartbeat is excluded from the
 *  count for exactly this reason (core/orchestration/timeline.ts's SKIP).
 *
 *  **This is a serialized compare, and it is only sound for values snapshotFor built.** JSON.stringify
 *  is key-order sensitive, and what makes that safe here is that both sides come out of the object
 *  literals above, so the key order is fixed by this file rather than by the caller. An absent
 *  optional (sessionId, gateQuestion) is dropped from the string entirely, which is still correct —
 *  it can only be dropped on both sides at once, and any change into or out of undefined changes the
 *  string. If this ever has to compare snapshots from another source, replace it with a structural
 *  compare rather than trying to normalise the input. */
export const sameSnapshot = (a: OrchSnapshot, b: OrchSnapshot): boolean =>
  JSON.stringify(a) === JSON.stringify(b)
