import { DEFAULT_CONCURRENCY, FAILURE_LIMIT, type JobRun, type Task, type TaskPlacement } from './types'
import { jobOf, placedByApp, type OrchState } from './state'
import { isLifecycleTask, latestLifecycleTaskOf } from './lifecycleTask'

/** 지금 워커를 띄워야 할 자리 하나.
 *
 *  **provider 칸이 없다.** 예전에는 Run 이 provider 를 들고 있어서 이 자리에 실어 보낼 수 있었다.
 *  이제 provider 는 Task 의 계정에서 나오는데, 계정 id 를 provider 로 옮기려면 계정 목록을 봐야
 *  하고 그것은 core 가 아니라 앱이 아는 것이다(이 파일이 지키는 경계). 그래서 계정만 싣고, 배선이
 *  `accountIds[0]` 에서 provider 를 알아낸다. */
export interface Slot {
  runId: string
  taskId: string
  /** 사람이 이 Task 에 지정해 둔 계정들, 순서대로(Task.accountIds). **여기서 판정하지 않고 그대로
   *  실어 보낸다** — 쓸 수 있는지는 계정 목록과 로그인 여부를 봐야 알고, 그 둘은 앱이 아는
   *  것이다(위 주석). 배선이 accountToDispatchOn 에 넘긴다.
   *
   *  **비어 있지 않다.** slotsToFill 이 계정 없는 Task 를 아예 고르지 않으므로(그런 Task 는 어느
   *  CLI 로 띄울지 알 수 없다), 이 칸은 언제나 있고 언제나 하나 이상이다. */
  accountIds: string[]
  /** Phase 5 A1: an external agent works this Task; `accountIds` is then empty. */
  externalAgentId?: string
  /** It goes to a remote (Task.placement); `accountIds` is then empty, since the account is the remote's. */
  placement?: TaskPlacement
}

/**
 * 앱이 스스로 돌리는 회차인가.
 *
 * **아래 두 함수가 이 하나를 쓴다.** 예전에는 같은 네 줄이 두 곳에 복사되어 있었고 그 옆에
 * "하나라도 어긋나면 앱이 돌리지 않는 Run 의 Task 에 Gate 가 열린다" 는 경고가 적혀 있었다 —
 * 어긋날 수 없게 하는 편이 경고보다 낫다.
 *
 * `placedByApp` 은 "누가 이 회차를 운전하는가" 다: 계획의 `autoDispatch`, 또는 코디네이터 계정이
 * 없는 예약 Job 의 회차에 발화가 찍은 회차의 `autoDispatch`(U1, JobRun.autoDispatch). 나머지는
 * `pendingStart` 가 "아직 시작하지 않았다", `Job.paused` 가 "예약을 세워 뒀다", `run.paused` 가
 * "세울 때 함께 멈춘 회차" 다.
 */
export function appDriven(s: OrchState, run: JobRun): boolean {
  const job = jobOf(s, run)
  if (!job || !placedByApp(job, run)) return false
  if (job.pendingStart) return false
  if (job.paused) return false
  // **세워 둔 회차도 배치하지 않는다.** 일시 중지가 도는 워커를 닫아도, 그 자리에 그 회차의 다음
  // ready Task 가 곧바로 뜨면 "일시 중지" 가 "지금 도는 Task 하나만 멈춤" 이 된다.
  if (run.paused) return false
  return true
}

/** Whether Astera may carry the Run through GitHub now, whoever drives it (GitHub lifecycle §3.3): appDriven's three
 *  holds, without its "placed by the app". */
function mayCarry(s: OrchState, run: JobRun): boolean {
  const job = jobOf(s, run)
  return !!job && !job.pendingStart && !job.paused && !run.paused
}

/** The integration Task the dispatch loop made for a lifecycle Task (its `parentId`, integrate.ts). */
function isLifecycleIntegration(s: OrchState, t: Task): boolean {
  return t.parentId !== undefined && s.tasks.some((p) => p.id === t.parentId && isLifecycleTask(p))
}

/** 지금 띄워야 할 것들. **부수 효과가 없고 같은 입력에 같은 답을 준다** — 이 판정이 순수해야
 *  하는 이유는 이것이 이 슬라이스에서 기계가 검사할 수 있는 유일한 부분이기 때문이다(스케줄러를
 *  매다는 자리는 main 의 배선이라 테스트가 없다).
 *
 *  **앱이 운전하는 회차만 본다**(appDriven). 코디네이터가 만든 Job 을 앱이 함께 돌리면 둘이 같은
 *  ready Task 를 두고 경합한다(Job.autoDispatch 의 주석 참고).
 *
 *  **계정이 없는 Task 는 건너뛴다.** 계정이 provider 의 유일한 출처이므로(Task.accountIds), 계정이
 *  없으면 어느 CLI 로 띄울지 알 수 없다. 만드는 두 자리가 모두 계정을 요구하지만 입력은 명령이
 *  아니라 파일이다 — orchestration.json 은 프로세스보다 오래 살고, 이 규칙 전에 만들어진 Task 와
 *  손으로 고친 파일에는 그 칸이 없다. graph.ts 가 순환을 다루는 것과 같은 이유다.
 *
 *  건너뛴 Task 가 조용히 멈추지는 않는다 — 아래 tasksMissingAccounts 가 그것들을 따로 내고,
 *  배선이 그 목록에 Gate 를 연다(accountToDispatchOn 이 거절할 때와 같은 자리).
 *
 *  `silent`: Tasks whose computer does not answer now (several-remotes design §11). They are no candidates, so one waits
 *  without taking the place another could start in. */
export function slotsToFill(s: OrchState, silent?: ReadonlySet<string>): Slot[] {
  const slots: Slot[] = []
  for (const run of s.runs) {
    // 앱이 모는 회차가 아니어도 **lifecycle Task 의 통합 Task 는 낸다**(GitHub lifecycle §3.3) — lifecycle Task 를
    // Astera 가 띄우듯 그 앞의 병합도 Astera 의 일이고, 코디네이터는 그 회차에서 할 일이 없다고 들었다. A delegated
    // Task (hostPlaced) is put out the same way.
    const driven = appDriven(s, run)
    if (!driven && !mayCarry(s, run)) continue
    const open = s.dispatches.filter((d) => !d.outcome && !d.endedAt)
    const openHere = open.filter((d) => {
      const t = s.tasks.find((x) => x.id === d.taskId)
      return t?.runId === run.id
    }).length
    const room = (jobOf(s, run)?.concurrency ?? DEFAULT_CONCURRENCY) - openHere
    if (room <= 0) continue
    const candidates = s.tasks.filter(
      (t) =>
        t.runId === run.id &&
        t.status === 'ready' &&
        !silent?.has(t.id) &&
        // worker-start 가 어차피 회로 차단으로 거절한다. 여기서 걸러야 같은 실패가 매 저장마다
        // 로그를 채우지 않는다 — 그 로그는 진짜 문제를 덮는다
        t.consecutiveFailures < FAILURE_LIMIT &&
        // 계정이 없으면 provider 를 알 수 없다(이 함수 머리말) — 고르지 않는다. An external agent works a Task with
        // none (Phase 5 A1), and a remote's own account works a placed one
        ((t.accountIds?.length ?? 0) > 0 || t.externalAgentId !== undefined || t.placement !== undefined) &&
        // ready 인데 열린 Dispatch 가 있는 조합은 만들어질 수 없지만, 판정이 그 사실에 기대지
        // 않는다. 기대면 그 불변식이 깨지는 날 두 워커가 같은 Task 를 잡는다
        !open.some((d) => d.taskId === t.id) &&
        // A delegated Task (`tasks delegate`, universal agents Task 10) is Astera's to place whoever drives its Run, as
        // the lifecycle's integration Task is: the coordinator that delegated it was told Astera places it. So is one for a
        // remote, which no worker-start can place
        (driven || isLifecycleIntegration(s, t) || t.hostPlaced === true || t.placement !== undefined)
    )
    // A Task that waits for its integration Task (integrate.ts) comes last: it is the older of the two, so in the list's own
    // order it would take the one place the Task it waits for needs, and neither would start
    const waits = (t: Task): boolean => s.tasks.some((x) => x.parentId === t.id && x.status !== 'completed')
    const inTurn = [...candidates.filter((t) => !waits(t)), ...candidates.filter(waits)]
    for (const t of inTurn.slice(0, room)) {
      // accountIds 는 위 필터가 비어 있지 않음을 보장한다(Slot.accountIds 의 주석)
      slots.push(
        t.placement !== undefined
          ? { runId: run.id, taskId: t.id, accountIds: [], placement: t.placement }
          : t.externalAgentId !== undefined
            ? { runId: run.id, taskId: t.id, accountIds: [], externalAgentId: t.externalAgentId }
            : { runId: run.id, taskId: t.id, accountIds: t.accountIds as string[] }
      )
    }
  }
  return slots
}

/** How many more work agents this Run may have open: its Job's concurrency less its open Dispatches, never below zero;
 *  zero for a Run that is not in the state. The same count `slotsToFill` fills up to. */
export function roomIn(s: OrchState, runId: string): number {
  const run = s.runs.find((r) => r.id === runId)
  if (!run) return 0
  const openHere = s.dispatches.filter((d) => !d.outcome && !d.endedAt && s.tasks.find((t) => t.id === d.taskId)?.runId === runId).length
  return Math.max(0, (jobOf(s, run)?.concurrency ?? DEFAULT_CONCURRENCY) - openHere)
}

/** How many work agents are open on this computer across every Run: each Dispatch with no outcome and no end, a reviewer's
 *  and a repair's included, one on a remote not. What a Runtime's limit is counted against (remote short resources design
 *  §5.2). */
export function openWorkCount(s: OrchState): number {
  return s.dispatches.filter((d) => !d.outcome && !d.endedAt && d.remote === undefined).length
}

/** `slotsToFill`, within the room a computer used as a remote gives across all its Jobs (remote short resources design
 *  §5.2). `room`: how many more work agents may start now; `Infinity` where nothing is counted. `skip`: Tasks left out
 *  before choosing (the loop's "already tried this round"). `silent`: slotsToFill's.
 *
 *  One slot at a time goes to the Run with the fewest work agents open, counting what this call already gave it, and
 *  to the earlier Run on a tie: a Job with twenty ready Tasks does not take every place a Job with one is waiting for.
 *  Inside a Run, and in the result, the order is `slotsToFill`'s. A Task that goes to a remote takes none of this room: that
 *  computer's own is counted there.
 *
 *  `held`: per Run, the slots its own limit would have started and the Runtime's room did not. A Task that stays
 *  `ready` is all that "waiting" is; nothing is stored, and the next call decides afresh. */
export function slotsWithin(
  s: OrchState,
  room: number,
  skip?: ReadonlySet<string>,
  silent?: ReadonlySet<string>
): { slots: Slot[]; held: Record<string, number> } {
  const all = skip ? slotsToFill(s, silent).filter((x) => !skip.has(x.taskId)) : slotsToFill(s, silent)
  const here = all.filter((x) => x.placement === undefined)
  if (!(room < here.length)) return { slots: all, held: {} }
  const load = new Map<string, number>()
  for (const d of s.dispatches) {
    if (d.outcome || d.endedAt || d.remote !== undefined) continue
    const runId = s.tasks.find((t) => t.id === d.taskId)?.runId
    if (runId !== undefined) load.set(runId, (load.get(runId) ?? 0) + 1)
  }
  const waiting = new Map<string, Slot[]>()
  for (const slot of here) waiting.set(slot.runId, [...(waiting.get(slot.runId) ?? []), slot])
  const given = new Set<string>()
  for (let left = Math.max(0, Math.floor(room)); left > 0; left--) {
    let next: string | null = null
    // `waiting` keeps the Runs in s.runs' order (slotsToFill walks them so), and `<` leaves a tie with the earlier one
    for (const [runId, queue] of waiting)
      if (queue.length > 0 && (next === null || (load.get(runId) ?? 0) < (load.get(next) ?? 0))) next = runId
    const slot = next === null ? undefined : waiting.get(next)?.shift()
    if (next === null || !slot) break
    given.add(slot.taskId)
    load.set(next, (load.get(next) ?? 0) + 1)
  }
  const held: Record<string, number> = {}
  for (const [runId, queue] of waiting) if (queue.length > 0) held[runId] = queue.length
  return { slots: all.filter((x) => x.placement !== undefined || given.has(x.taskId)), held }
}

/** 계정이 없어서 **띄울 수 없는** ready Task 들. slotsToFill 이 건너뛴 것들 중, 사람이 그 사실을
 *  알아야 하는 것만 낸다.
 *
 *  **왜 따로 내는가.** slotsToFill 은 "지금 띄울 자리"를 내고, 계정 없는 Task 는 그 자리가 아니다.
 *  그런데 그것을 그냥 빼고 끝내면 Run 이 이유 없이 서 있는다 — 이 하위 시스템이 없애려는 증상
 *  그대로다(core/orchestration/exec/dispatchLoop.ts 의 gateSlot 주석). 그래서 같은 Run 필터를 지나되 답이 다른 두 함수로 가른다.
 *
 *  **한 번만 열린다.** Gate 가 열리면 Task 는 blocked 로 가고(state.ts 의 createGate) 이 판정은
 *  ready 만 보므로 다음 바퀴에는 나오지 않는다. 사람이 계정을 넣고 Gate 를 풀면 다시 ready 가 되고
 *  그때는 slotsToFill 이 집어 간다.
 *
 *  회로 차단(FAILURE_LIMIT)에 걸린 Task 는 내지 않는다 — slotsToFill 이 같은 이유로 걸러내고, 그
 *  Task 에 대해 사람이 할 일은 계정 지정이 아니다. */
export function tasksMissingAccounts(s: OrchState): { runId: string; taskId: string }[] {
  const out: { runId: string; taskId: string }[] = []
  const open = s.dispatches.filter((d) => !d.outcome && !d.endedAt)
  for (const run of s.runs) {
    // slotsToFill 과 **같은** 판정을 쓴다(appDriven). 어긋나면 앱이 돌리지 않는 회차의 Task 에
    // Gate 가 열린다 — 코디네이터가 계정 없이 만든 Task 는 그가 worker-start 로 직접 띄운다.
    if (!appDriven(s, run)) continue
    for (const t of s.tasks) {
      if (t.runId !== run.id) continue
      if (t.status !== 'ready') continue
      if (t.consecutiveFailures >= FAILURE_LIMIT) continue
      // A lifecycle Task has no account by design: it has no worker (lifecycleToStart below places it)
      if (isLifecycleTask(t)) continue
      if ((t.accountIds?.length ?? 0) > 0) continue
      // An external agent works it instead of an account (Phase 5 A1), or a remote's account does
      if (t.externalAgentId !== undefined || t.placement !== undefined) continue
      if (open.some((d) => d.taskId === t.id)) continue
      out.push({ runId: run.id, taskId: t.id })
    }
  }
  return out
}

/** The lifecycle Tasks to start now (GitHub lifecycle §3.3): ready, under the failure limit, with no open Dispatch, in a
 *  Run that is not paused and whose Job is neither paused nor waiting for its start. **Every Run, coordinator-driven
 *  ones included**: Astera carries the Run through GitHub whoever drove its Tasks, and a coordinator cannot start a
 *  Task that has no worker. Pure, like slotsToFill. */
export function lifecycleToStart(s: OrchState): { runId: string; taskId: string }[] {
  const out: { runId: string; taskId: string }[] = []
  const open = s.dispatches.filter((d) => !d.outcome && !d.endedAt)
  for (const run of s.runs) {
    if (!mayCarry(s, run)) continue
    // Only the latest: one `runs reconverge` superseded, put back to ready by hand, must not run beside it in the same
    // Run root (G5c final review M5)
    const latest = latestLifecycleTaskOf(s, run.id)
    for (const t of latest ? [latest] : []) {
      if (t.status !== 'ready') continue
      if (t.consecutiveFailures >= FAILURE_LIMIT) continue
      if (open.some((d) => d.taskId === t.id)) continue
      out.push({ runId: run.id, taskId: t.id })
    }
  }
  return out
}
