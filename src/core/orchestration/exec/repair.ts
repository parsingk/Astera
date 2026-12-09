// repair Dispatch 의 부수 효과(설계 §6.2). 순수 층(state.ts)이 "판정과 repair Dispatch 열기" 를 한 번의 쓰기로
// 끝내면, 여기가 spec 파일을 쓰고 세션에 넣거나 새 워커를 띄우고 자리표시자를 채운다 — worker-start 의
// 서버 분기가 하는 것과 같은 순서(커밋 → 부수 효과 → 패치 → 실패면 롤백)다. ipc.ts 에는 테스트가 닿지
// 않으므로 그 순서가 여기 있다.
import { isSamePath } from '../../files/tree'
import { t, type Lang } from '../../i18n'
import { latestImplDispatch, policyOf, repairCountOf } from '../convergence'
import { createGate, jobOf, openDispatch, repairSeatOf, type OrchState, type RepairTarget } from '../state'
import { isLifecycleTask, latestOrdinaryWork, lifecycleBriefOf, lifecycleRepairFacts } from '../lifecycleTask'
import {
  canTransition,
  FAILURE_LIMIT,
  isPlaceholderSessionId,
  type AskedFinding,
  type Dispatch,
  type Task
} from '../types'
import { capAsked } from '../taskRepair'
import { revisionSectionOf } from '../revise'
import type { KnowledgeFiles } from '../../knowledge/detect'
import { buildSpecFile, lifecycleRepairPrompt, repairWorkerPrompt, type RepairSection } from './coordinator'
import type { OrchServerDeps } from '../command'
import { startedSandboxKind } from './checkSandbox'

export interface RepairDeps {
  getState(): OrchState
  setState(next: OrchState): Promise<void>
  /** ipc.ts 의 래퍼 — 롤링 체인과 출력 tail 을 붙인다. coordinator.startWorker 를 직접 부르지 않는다
   *  (startReview 의 주석과 같은 이유) */
  startWorker: OrchServerDeps['startWorker']
  /** The external work driver's start (externalWork.ts), which runs an external agent's repair as it runs that agent's
   *  every attempt (universal agents Task 17). Absent where no external agent can be run: such a repair is put to a
   *  person, and never handed to an account worker. */
  startExternalWork?(a: { dispatchId: string }): void
  isAlive(sessionId: string): boolean
  knowledge(cwd: string): Promise<KnowledgeFiles | undefined>
  lang(): Lang
  log(m: string): void
  now(): string
}

/** A lifecycle Task's repair works in the Run root, the branch Astera pushes (GitHub lifecycle §3.4): typed into the live
 *  session that last worked there — the latest non-review Dispatch of the Run's Tasks in that folder, held by no other
 *  open Dispatch — else a fresh worker with the provider and account of the Run's latest ordinary work. */
function lifecycleRepairTarget(s: OrchState, task: Task, isAlive: (id: string) => boolean): RepairTarget | null {
  const run = s.runs.find((r) => r.id === task.runId)
  const root = run?.worktree
  if (!run || root === undefined) return null
  const own = new Set(s.tasks.filter((t) => t.runId === run.id).map((t) => t.id))
  const last = s.dispatches
    .filter((d) => own.has(d.taskId) && !d.review && isSamePath(d.cwd, root))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
  const held = (id: string): boolean => s.dispatches.some((d) => d.sessionId === id && !d.outcome && !d.endedAt)
  if (last && !isPlaceholderSessionId(last.sessionId) && isAlive(last.sessionId)) {
    // A session another open Dispatch holds is at work, in the Run root: a second agent there would collide, so a person
    // is asked (no target, G3c1 final review M6)
    if (held(last.sessionId)) return null
    return { kind: 'same-session', sessionId: last.sessionId, cwd: root, provider: last.provider, accountId: last.accountId }
  }
  const work = latestOrdinaryWork(s, run.id)
  // An external agent's provider and account are placeholders (Phase 5 A1 final review I5)
  return work && !work.dispatch.externalAgent ? { kind: 'fresh', cwd: root, provider: work.dispatch.provider, accountId: work.dispatch.accountId } : null
}

/** 판정 직전에 배선이 부른다: 마지막 구현·수리 세션이 살아 있으면 그 세션, 아니면 새 워커(설계 D3). */
export function repairTargetFor(s: OrchState, taskId: string, isAlive: (id: string) => boolean): RepairTarget | null {
  const task = s.tasks.find((t) => t.id === taskId)
  if (task && isLifecycleTask(task)) return lifecycleRepairTarget(s, task, isAlive)
  const prior = latestImplDispatch(s, taskId)
  if (!prior) return null
  // An external agent's Task is repaired by that same agent, in the folder it worked in (universal agents Task 17): never
  // by an account worker, since its provider and account are placeholders (Phase 5 A1 final review I5)
  if (prior.externalAgent) return { kind: 'external', cwd: prior.cwd, provider: prior.provider, agent: { id: prior.externalAgent.id, name: prior.externalAgent.name } }
  const base = { cwd: prior.cwd, provider: prior.provider, accountId: prior.accountId }
  return !isPlaceholderSessionId(prior.sessionId) && isAlive(prior.sessionId)
    ? { kind: 'same-session', sessionId: prior.sessionId, ...base }
    : { kind: 'fresh', ...base }
}

/** spec 의 "## Repair request" 절 재료 — an account worker's spec (repairSpec) and an external agent's repair brief
 *  (externalWork.ts, universal agents Task 17) read it alike. **인자 셋 모두 같은 state 조각에서 읽어야 한다** —
 *  repairCountOf 와 policyOf 가 그 state 기준으로 세고, task.checks·task.reviewIssues 가 다른 스냅샷의 것이면 숫자와
 *  본문이 서로 다른 시점을 말하게 된다(리뷰 fix 1차, Important 3 인접). `d` is the repair Dispatch (`d.repair` set). */
export function repairSectionOf(s: OrchState, task: Task, d: Dispatch): RepairSection {
  const policy = policyOf(s, task)
  const maxFixAttempts = policy?.maxFixAttempts ?? FAILURE_LIMIT
  const repairs = repairCountOf(s, task.id)
  return {
    reason: d.repair!,
    repair: repairs,
    maxFixAttempts,
    checks: task.checks,
    issues: task.reviewIssues,
    ...(d.askedFindings ? { asked: d.askedFindings } : {}),
    // **repairs > maxFixAttempts 로 판정하지 않는다(전체 브랜치 리뷰, Finding 3 — 두 번째 자리).**
    // repairCountOf 는 크래시로 잃은 repair Dispatch 와 그것을 잇는 recovery 의 replacement 를
    // 둘 다 센다(둘 다 `.repair` 가 있다) — 그 유령들은 이전 라운드에서 와서 영영 남으므로, 세
    // 번 중 두 번만 실제로 열렸어도 네 번째 Dispatch 를 열 때는 count 가 4 로, 진짜 예산
    // 소진(§5.1의 exhausted Gate) 없이도 우연히 maxFixAttempts 를 넘을 수 있다 — 아무도 허락하지
    // 않았는데 "사람이 허락했다" 고 말하게 된다(execute.ts 에서 고친 것과 같은 거짓말). 대신 이
    // Dispatch 자신이 열릴 때 이미 적어 둔 사실(Dispatch.grantedExtra — repairOnce 가 ignoreCircuit
    // 으로 열 때만 참이다)을 읽는다.
    ...(d.grantedExtra ? { extra: true } : {}),
    // What GitHub said, for a lifecycle Task's repair (GitHub lifecycle G3c1, design §4.8)
    ...(isLifecycleTask(task) ? { github: lifecycleRepairFacts(s, task) } : {})
  }
}

/** An account worker's repair spec: the Task, a revision's request, the knowledge, the commit obligation and the repair
 *  section (repairSectionOf), all from the one state slice `s`. */
function repairSpec(s: OrchState, task: Task, d: Dispatch, run: { cwd: string }, knowledge: KnowledgeFiles | undefined): string {
  // A lifecycle Task's own words describe Astera's carrying: its repair is asked to satisfy the Run's (G3c1 final review I1)
  const brief = isLifecycleTask(task) ? lifecycleBriefOf(s, task) : { title: task.title, spec: task.spec }
  // A repair of a revision past the first is still asked to make that revision's change (universal agents Task 12)
  const revision = revisionSectionOf(s, task)
  return buildSpecFile({
    title: brief.title,
    spec: brief.spec,
    taskId: task.id,
    dispatchId: d.id,
    // startWorker 가 cwd !== runCwd 로 같은 판정을 한다 — 여기서는 파일을 통째로 넘기므로 직접 정한다
    committing: !isSamePath(d.cwd, run.cwd),
    knowledge,
    ...(revision ? { revision } : {}),
    repair: repairSectionOf(s, task, d)
  })
}

const rollFromOf = (s: OrchState, task: Task): { rollFrom?: string[] } => {
  const ids = latestOrdinaryWork(s, task.runId!)?.task.accountIds
  return ids?.length ? { rollFrom: [...ids] } : {}
}

/** 주어진 state 조각에서 이 repair Dispatch 를 다시 찾는다. **부수 효과 앞뒤로 두 번 부른다** — 한 번은
 *  knowledge 스캔이 끝난 뒤(그 사이 값이 바뀌었을 수 있다), 한 번은 이미 수행됐는지 보려고. 두 자리 모두
 *  같은 조건이라 함수로 뽑았다: Dispatch 가 없거나, repair 가 아니거나, 이미 끝났거나, specPath 가 이미
 *  채워져 있으면(=이미 한 번 수행됐다, Important 3) 더 할 일이 없다. */
function liveRepairDispatch(s: OrchState, dispatchId: string): { task: Task; d: Dispatch; run: { cwd: string } } | null {
  const d = s.dispatches.find((x) => x.id === dispatchId)
  if (!d || !d.repair || d.endedAt || d.specPath) return null
  const task = s.tasks.find((x) => x.id === d.taskId)
  // 프로젝트 폴더는 계획의 것이다 — 회차에서 Job 으로 한 번 더 건너간다
  const run = task && s.runs.find((r) => r.id === task.runId)
  const job = run && jobOf(s, run)
  if (!task || !job) return null
  return { task, d, run: job }
}

/** 이미 열린 repair Dispatch 의 부수 효과. 실패하면 Dispatch 를 지우고 Gate 를 연다 — 판정은 끝났고 워커만
 *  못 띄운 것이므로 되돌릴 상태가 없다: 사람에게 간다.
 *
 *  **결과를 돌려준다.** void 였을 때는 startWorker 도 createGate 도 실패한 자리를 아무도 알 방법이
 *  없었다 — 부르는 쪽(repairOnce, 그리고 앞으로의 배선)이 실패를 보고 에스컬레이션할 수 있어야 한다. */
export async function performRepair(deps: RepairDeps, a: { dispatchId: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const s0 = deps.getState()
  const live0 = liveRepairDispatch(s0, a.dispatchId)
  if (!live0) return { ok: true } // 이미 수행됐거나, repair 가 아니거나, 이미 끝났다 — 할 일이 없다
  // An external agent's repair (universal agents Task 17) is its driver's
  if (live0.d.externalAgent) return startExternalRepair(deps, s0, live0)
  const knowledge = await deps.knowledge(live0.d.cwd).catch(() => undefined)

  // knowledge 스캔은 fs 를 훑는 await 하나다 — 그 사이 다른 흐름이 이 Dispatch 를 건드렸을 수
  // 있으므로(다른 요청의 performRepair 재호출, 혹은 이 Dispatch 를 닫은 무언가) 다시 읽는다.
  // task·d·run 을 이 최신 조각 하나에서 다시 뽑는다 — 이전 읽기에서 잡은 task·d 를 이 시점의 s 와
  // 섞어 쓰면 서로 다른 시점의 값이 한 spec 에 들어간다(리뷰 fix 1차, Important 3 인접 이슈).
  const s = deps.getState()
  const live = liveRepairDispatch(s, a.dispatchId)
  if (!live) return { ok: true }
  const { task, d, run } = live

  const specFileContent = repairSpec(s, task, d, run, knowledge)
  // 세션이 살아 있는지는 **지금** 본다, 판정 시점의 sessionId 만으로 정하지 않는다 — 판정과 이
  // 부수 효과 사이에 재시도·재시작·복구 스윕처럼 시간이 벌어질 수 있고, 그 사이 세션이 죽었으면
  // --terminal 주입이 코디네이터의 "terminal session is not alive" 로 실패해 Gate 로 가버린다.
  // 설계가 말하는 낙방(fresh 로 내려가는 것)은 여기서, 이 시점의 값으로 정해야 한다.
  const same = !isPlaceholderSessionId(d.sessionId) && deps.isAlive(d.sessionId)
  try {
    const started = await deps.startWorker({
      dispatchId: d.id,
      taskId: task.id,
      title: task.title,
      spec: task.spec,
      specFileContent,
      provider: d.provider,
      accountId: d.accountId,
      runCwd: run.cwd,
      worktree: d.cwd,
      // A lifecycle Task names no account; a fresh repair rolls through the Run's latest ordinary Task's, a live session
      // keeps its own chain (G3c1, final review M7)
      ...(isLifecycleTask(task) && !same ? rollFromOf(s, task) : {}),
      // What the repair runs as, recorded on the Dispatch when it opened: the Task's, or for a lifecycle Task the one
      // borrowed with those accounts (workerProfileOf). The profile is read at open and `rollFrom` here, both from
      // latestOrdinaryWork; they differ only if another ordinary Task completes in between
      ...(d.agentProfileId !== undefined ? { agentProfileId: d.agentProfileId } : {}),
      ...(same
        ? {
            terminal: d.sessionId,
            terminalCwd: d.cwd,
            terminalProvider: d.provider,
            terminalAccountId: d.accountId,
            launchPhrase: isLifecycleTask(task) ? lifecycleRepairPrompt('{specPath}', d.repair) : repairWorkerPrompt('{specPath}')
          }
        : {})
    })
    // 다시 읽고, 세 자리(sessionId·cwd·specPath)만 patch 한다 — startWorker 를 기다리는 동안 다른
    // 흐름(예: 이례적으로 빨리 도착한 worker_done)이 이 Dispatch 를 이미 닫았을 수 있고, 그 결과를
    // 덮어써서는 안 된다. worker-start 의 서버 분기와 같은 규율이다.
    const latest = deps.getState()
    await deps.setState({
      ...latest,
      dispatches: latest.dispatches.map((x) =>
        x.id === d.id ? { ...x, sessionId: started.sessionId, cwd: started.cwd, specPath: started.specPath, ...startedSandboxKind(latest, started) } : x
      )
    })
    return { ok: true }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    deps.log(`repair: could not start worker for task=${task.id} dispatch=${d.id}: ${reason}`)
    return repairNotStarted(deps, task, d, reason)
  }
}

/** An external agent's repair (universal agents Task 17): the external work driver writes its brief, the repair section
 *  included (externalWork.ts), runs that same agent in the folder its last attempt worked in, and reports it as it reports
 *  every attempt of it; the agent failing to run there is that driver's own Gate naming it. No knowledge scan: that brief
 *  carries none. Two things keep it from starting at all, each put to a person as an account worker that cannot start is:
 *  another Task's attempt working in that folder, which an external agent works in itself (a second agent never starts
 *  beside another, taskRepair.ts's rule), and no driver here. Never an account worker. */
async function startExternalRepair(deps: RepairDeps, s: OrchState, live: { task: Task; d: Dispatch }): Promise<{ ok: true } | { ok: false; error: string }> {
  const { task, d } = live
  const agent = d.externalAgent!
  const neighbour = s.dispatches.find((x) => x.taskId !== task.id && !x.outcome && !x.endedAt && isSamePath(x.cwd, d.cwd))
  if (!neighbour && deps.startExternalWork) {
    deps.startExternalWork({ dispatchId: d.id })
    return { ok: true }
  }
  const name = agent.name || agent.id
  const reason = neighbour
    ? `task ${neighbour.taskId} is working in ${d.cwd}, and the external agent ${name} works in that folder itself: it does not start beside another agent`
    : `the external agent ${name} cannot be run here: nothing runs external agents in this process`
  deps.log(`repair: could not start the external agent ${agent.id} for task=${task.id} dispatch=${d.id}: ${reason}`)
  return repairNotStarted(deps, task, d, reason)
}

/** A repair Dispatch whose work could not start: it is removed and the Task put to a person (convergence-blocked) with
 *  `reason`; the judgement stands and only the start failed, so there is nothing to undo. Reads the state afresh. */
async function repairNotStarted(deps: RepairDeps, task: Task, d: Dispatch, reason: string): Promise<{ ok: false; error: string }> {
  const latest = deps.getState()
  const without: OrchState = { ...latest, dispatches: latest.dispatches.filter((x) => x.id !== d.id) }
  const g = createGate(
    without,
    { taskId: task.id, question: t(deps.lang(), 'jobs.convergence.gate.repairFailed', { reason }), kind: 'convergence-blocked' },
    deps.now()
  )
  if (g.ok) {
    await deps.setState(g.state)
    return { ok: false, error: reason }
  }
  // createGate 마저 거절했다(다른 Dispatch 가 이미 열려 있는 등) — Dispatch 는 지웠지만 Task 는
  // 아직 openRepairDispatch 가 남긴 dispatched 다. task-list --ready 는 dispatched 를 보여주지
  // 않으므로, 여기서 멈추면 아무도 이 Task 를 다시 보러 오지 않는다 — worker-start(server.ts)가
  // previousStatus 로 되돌려 피하는 것과 같은 모양의 함정이다. dispatched -> failed 는 허용된
  // 전이이고(types.ts 의 ALLOWED) 사람이 보고 재시도할 수 있는 상태다 — 안 보이는 것보다는 낫다.
  // 제거와 이 전이를 한 번의 setState 로 묶는다 — Gate 가 성공했을 때와 같은 단일 쓰기 규율이다.
  deps.log(`repair: could not gate task=${task.id} (${g.error}) — marking it failed instead of leaving it stuck`)
  const failedTask = without.tasks.find((x) => x.id === task.id)
  const forced: OrchState =
    failedTask && canTransition(failedTask.status, 'failed')
      ? {
          ...without,
          tasks: without.tasks.map((x) =>
            x.id === task.id
              ? { ...x, status: 'failed', result: `repair could not be started: ${reason}`, updatedAt: deps.now() }
              : x
          )
        }
      : without
  await deps.setState(forced)
  return { ok: false, error: reason }
}

/** 소진 Gate 의 retry-once(설계 §5.2): ready 로 풀린 Task 에 예산 밖의 repair 를 **정확히 하나** 연다.
 *
 *  **결과를 돌려준다(전체 브랜치 리뷰, Finding 5).** 사람이 이 Gate 를 "한 번 더" 로 풀었는데, 이
 *  Task 를 다시 막는 두 번째 Gate 가 이미 열려 있으면(예: 다른 이슈로 동시에 blocked 됐다면)
 *  openDispatch 가 "task is blocked by an open gate" 로 거절한다 — 그 답은 조용히 사라지고 서버는
 *  그래도 200 을 돌려준다. void 로는 부르는 쪽이 이것을 알 방법이 없었다. 지금은 코디네이터 재시도로
 *  자연히 저하하므로 급하지 않지만, 사람의 답이 말없이 사라지는 것은 이 브랜치가 스무 번 고쳐 없앤
 *  바로 그 실패 종류다. */
export async function repairOnce(
  deps: RepairDeps,
  /** `from`: the state with the person's answer, not yet committed — the Dispatch opens on it and both are written at
   *  once, so no loop sees the Task ready in between (G3c1 final review M4). Absent: the committed state. */
  a: {
    taskId: string
    from?: OrchState
    /** A person's repair request (`tasks-repair`, Phase 3 Part 1): the findings they chose, which ride on the Dispatch,
     *  bounded, are read first by the worker, and keep this repair outside the automatic budget. */
    asked?: readonly AskedFinding[]
  }
): Promise<{ ok: true } | { ok: false; error: string }> {
  const s = a.from ?? deps.getState()
  const task = s.tasks.find((x) => x.id === a.taskId)
  if (!task) return { ok: false, error: `unknown task: ${a.taskId}` }
  const prior = latestImplDispatch(s, a.taskId)
  const target = repairTargetFor(s, a.taskId, deps.isAlive)
  // target 이 null 인 것은 prior 가 없을 때(lifecycle Task 는 Run 루트도 마지막 일반 작업도 없을 때)뿐이다
  if (!target) {
    const error = `no implementation dispatch to repair for task=${a.taskId}`
    deps.log(`repair: retry-once has ${error}`)
    return { ok: false, error }
  }
  const reason = prior?.repair ?? (task.reviewIssues?.some((i) => i.blocking) ? 'review-failure' : 'check-failure')
  // Who works it, as openRepairDispatch decides: an external agent's Task's is that same agent (universal agents Task 17)
  const seat = repairSeatOf(target)
  const opened = openDispatch(
    s,
    {
      taskId: a.taskId,
      provider: seat.provider,
      accountId: seat.accountId,
      sessionId: seat.sessionId,
      ...(seat.externalAgent ? { externalAgent: seat.externalAgent } : {}),
      cwd: target.cwd,
      specPath: '',
      // A lifecycle Task's first repair has no attempt before it (GitHub lifecycle G3c1)
      ...(prior ? { retryOf: prior.id } : {}),
      repair: reason,
      ignoreCircuit: true,
      ...(a.asked && a.asked.length > 0 ? { askedFindings: capAsked(a.asked) } : {})
    },
    deps.now()
  )
  if (!opened.ok) {
    deps.log(`repair: retry-once could not open a dispatch for task=${a.taskId}: ${opened.error}`)
    return { ok: false, error: opened.error }
  }
  await deps.setState(opened.state)
  // **여기서 resolve 한다 — performRepair 를 기다리지 않는다.** Dispatch 는 이미 커밋됐고(Task 는
  // 이미 dispatched 다), 그것으로 이 함수의 호출자(server.ts 의 gate-resolve)가 필요로 하는 창은
  // 닫힌다: worker-release·worker-start 의 "수렴 중" 가드가 이제 이 Dispatch 를 본다. 실제 부수
  // 효과(spec 파일 쓰기, 세션 띄우기)는 startRepair 의 다른 모든 호출자(server.ts 의 검토 분기)와
  // 같은 자격으로 백그라운드에서 돈다 — performRepair 자신이 실패를 Gate 나 failed 로 이미 다
  // 처리하므로(그 함수의 주석) 여기서 기다려서 얻을 것이 없다. `.catch` 는 안전망이다: 두 함수 다
  // 오늘은 던지지 않지만, 던지는 코드로 바뀌어도 이 fire-and-forget 호출이 처리되지 않은 거부로
  // Electron 메인 프로세스를 죽이지는 않게 한다.
  void performRepair(deps, { dispatchId: opened.value.id }).catch((e) =>
    deps.log(`repair: retry-once's performRepair failed for task=${a.taskId}: ${String(e)}`)
  )
  return { ok: true }
}
