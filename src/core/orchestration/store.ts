// orchestration.json persistence. **In core rather than main because the Host reads and writes this
// file too** (host control plane design §6) — it uses only `node:fs`/`node:path`/`node:crypto` and the
// pure state layer, so nothing about it ever needed Electron. The RunConfigStore pattern —
// type guard → atomic tmp+rename write → on a parse failure, back up to .bak and start empty.
//
// Why the corruption policy is whole-file recovery: entries reference each other
// (Task→Run, Dispatch→Task, Message→Delivery, Gate→Task). Dropping a single entry leaves
// dangling references behind, which is a worse state than starting over. That is why this policy
// differs from SchedulerConfigStore, which recovers per entry.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { renameRetrying } from '../renameRetry'
import {
  deleteJobs,
  deleteRuns,
  detachCoordinator,
  emptyState,
  endedUnproven,
  gateCutOffExternalWork,
  interruptStalledTask,
  runGatedForTask,
  type OrchState
} from './state'
import { MODEL_PROFILE_ID } from '../modelProfiles/types'
import type { Lang } from '../i18n'
import { modelBindingOf } from '../modelProfiles/store'
import { latestImplDispatch } from './convergence'
import { stampResultMessages } from './inbox'
import { isLifecycleTask } from './lifecycleTask'
import { withoutRechecks } from './recheck'
import { placedRunSettledAt, pruneOrders } from './remotePlacement'
import { ACCEPTANCE_ITEM_MAX, ACCEPTANCE_MAX, DELEGATION_KEY_MAX, MODEL_INDEPENDENCE, REVIEW_INDEPENDENCE, capReport, isResultKey } from './types'
import { splitLegacyRuns, type LegacyRun } from './legacy'

/** Cutoff for discarding a finished Run. The same 30 days as SchedulerConfigStore's ENTRY_TTL_MS */
export const RUN_TTL_MS = 30 * 24 * 60 * 60 * 1000

const isArr = (v: unknown): v is unknown[] => Array.isArray(v)

/** Exported because the Host is asked to accept a whole state over the wire (`state-put`), and what
 *  arrives there is written to this same file — the question "is this a state at all" is the one this
 *  answers about the file, so it is asked of the message with the same function rather than a second
 *  one that can drift from it. */
export function isValidState(v: unknown): v is OrchState {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  return (
    isArr(o.runs) &&
    isArr(o.tasks) &&
    isArr(o.dispatches) &&
    isArr(o.messages) &&
    isArr(o.deliveries) &&
    isArr(o.gates)
  )
}

/** What one `load()` found and what it did about it.
 *
 *  **Named rather than inline because it now travels.** The Host is the process that loads, and the
 *  app is the process that has to finish the job — journal the workers the restart lost, restart the
 *  validations and reviews it interrupted, say in the log what was cleaned up. So the Host answers
 *  `state-get` with this alongside the state, once (`src/host/orch.ts`). */
export interface OrchLoadResult {
  recovered: boolean
  unknownOutcomes: number
  pruned: number
  staleValidations: number
  /** 재시작에 끊긴 검토. staleValidations 와 따로 센다 — 배선이 이 숫자를 시작 로그에 적으므로
   *  한데 묶으면 검토가 끊긴 재시작이 "검증이 끊겼다"고 기록된다. */
  staleReviews: number
  /** Tasks the cleanup wanted to interrupt and could not, because the Dispatch under them stayed
   *  open — `createGate` refuses to gate a Task with an open Dispatch, and `blockForReview` refuses
   *  for its own reasons. They are left exactly as they were, which for a validating or reviewing
   *  Task means it stays that way until something else moves it. Counted so the wiring can say so:
   *  a person looking at a Task stuck in validating has no other way to find out why. */
  stuckInterruptions: number
  /** Runs whose coordinator did not outlive the restart, and whose slot this sweep emptied.
   *
   *  **Counted because emptying it is what turns two things back on**, and a person needs to know
   *  which Job they happened to: `inbox.ts` only nets Runs with no coordinator, and the Jobs list
   *  only offers the restart button then (`view.ts`). A slot left naming a dead session is a Job
   *  with nobody to answer its workers and no button to fix it — measured: a worker asked a
   *  question and nothing answered until a person ran the CLI by hand. */
  coordinatorsLost: number
  /** The file as read — after the field migrations, before the restart cleanup — or null when
   *  there was nothing to read. Job Continuity diffs this against get() so every worker the
   *  restart lost is journaled (P0 design §5). */
  before: OrchState | null
  /** convergence Run 의 validating Task 들 — Gate 대신 여기 실려, caller 가 다시 check 를 돌린다
   *  (interruptStalledTask 의 resume, 설계 §10). `load` 는 아무것도 시작하지 않는다 — 그 일은
   *  이 목록을 받는 배선의 것이다.
   *
   *  **앱은 이제 이 칸에서 다시 돌리지 않는다**(Task 7b). `boot` 는 Host 수명마다 한 번만 나가는데
   *  Host 는 앱보다 오래 살아서, 살아남은 Host 에 다시 붙는 앱은 언제나 `boot: null` 을 받는다 —
   *  그 목록에만 기대면 그 재시작이 끊어 놓은 검증은 영원히 되살아나지 않는다. 앱은 같은 판정을
   *  자기 거울에 직접 돌린다(interruptedResumes, main/orchestration/resumeSweep.ts). 이 칸이 남아
   *  있는 것은 `load` 의 답이 무엇인지가 그 자체로 이 함수의 계약이고 그 테스트가 그것을 본다. */
  revalidate: { taskId: string; cwd: string }[]
  /** 같은 자리의 reviewing Task 들 — 다시 검토를 돌릴 Task id 만으로 충분하다(검토는 checkpoint
   *  가 아니라 마지막 구현 Dispatch 의 세션을 잇는다). 앱이 읽지 않는 것은 `revalidate` 와 같다. */
  rereview: string[]
}

/**
 * The Tasks a restart left mid-validation or mid-review, and what re-running each one needs. Pure,
 * and it starts nothing — the same contract `load` has always had about these two lists.
 *
 * **Extracted from `load` because two processes need the same answer now.** The Host is the process
 * that loads, and it hands these findings to one app — once per Host lifetime, deliberately
 * (`bootHandedOut` in src/host/orch.ts). But the Host outlives the app: the first app start after a
 * Host boots is handed them and every restart after that is handed `boot: null`. Before this plan
 * every app boot's `load` re-found these Tasks, so a Task left `validating` by a killed app was
 * re-driven at the next start. Nothing else re-finds them — validations are app-local and the
 * recovery reconciler only looks at lost Dispatches — so without this the Task stays `validating`
 * forever. The app sweeps its own mirror with this function instead, on every Host attachment.
 *
 * Two copies of the predicate would drift, and the copy that drifted would leave a Task stuck with
 * nothing on screen to say why. That is why this is one function and both callers take it.
 *
 * `now` is only handed to `interruptStalledTask`. The branch read here never uses it: a Task that
 * gets a `resume` is one that returns before `createGate` is ever reached.
 */
export function interruptedResumes(
  s: OrchState,
  now: string
): {
  revalidate: { taskId: string; cwd: string }[]
  rereview: string[]
  /** resume 이 validation 인데 다시 검증할 구현 Dispatch 가 없는 Task 의 수. `load` 는 이것을
   *  stuckInterruptions 에 더한다 — 그 칸의 뜻이 "묻지도 못하고 세지도 못한 채 멈췄다" 이다. */
  stuck: number
} {
  const revalidate: { taskId: string; cwd: string }[] = []
  const rereview: string[] = []
  let stuck = 0
  for (const t of s.tasks) {
    // A review that never started is started here outside a convergence Run too (`unstartedReview`)
    const r = interruptStalledTask(s, { taskId: t.id, unstartedReview: 'resume' }, now)
    if (r.resume !== 'validation' && r.resume !== 'review') continue
    // 회차 게이트는 세 소비자가 나눠 쓰는 하나다(state.ts 의 runGatedForTask) — 이 목록에는
    // runId 가 없어 받는 쪽이 다시 판정할 길이 없으므로, 원천에서 거른다.
    const runGated = runGatedForTask(s, t)
    // Host 가 이 Task 의 세션을 되돌려 받았으면(reattach) 그 워커는 지금도 돌고 있다 — 다시
    // 돌리라고 이 목록에 실으면 받는 쪽(재검증 큐·openReviewDispatch)이 "dispatch already open"
    // 으로 거절한다. interruptStalledTask 는 convergence Run 에서 이것을 보지 않는다(Dispatch 를
    // 전혀 읽지 않는다) — 그래서 여기서 본다.
    //
    // **이 한 줄이 앱 쪽 sweep 의 멱등성이기도 하다**: 다시 돌린 검토가 Dispatch 를 열고 나면 그
    // Task 는 여기서 빠진다.
    const openHere = s.dispatches.some((d) => d.taskId === t.id && !d.outcome && !d.endedAt)
    if (runGated || openHere) continue
    if (r.resume === 'review') {
      rereview.push(t.id)
      continue
    }
    // A lifecycle Task has no implementation Dispatch (GitHub lifecycle §6.3): its round runs in the Run root, and once it
    // was handed to the Host at github:ci (`ciWait`) the wait is the Host's, so it is neither re-run nor stuck.
    if (isLifecycleTask(t)) {
      const root = s.runs.find((run) => run.id === t.runId)?.worktree
      if (t.ciWait) continue
      if (root !== undefined) revalidate.push({ taskId: t.id, cwd: root })
      else stuck++
      continue
    }
    const impl = latestImplDispatch(s, t.id)
    if (impl) revalidate.push({ taskId: t.id, cwd: impl.cwd })
    // impl 이 없으면 이 Task 를 다시 검증할 길이 없다 — Gate 도 안 열리고 목록에도 안 실리면
    // 아무도 모르게 멈춘다. stuck 이 정확히 이 "묻지도 못하고 세지도 못한 채 멈췄다"를 들리게
    // 하려고 있다.
    else stuck++
  }
  return { revalidate, rereview, stuck }
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v !== ''
const isRev = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min

/** Narrows the delegation, revision, reviewer, cancel and told-result fields of one Task record in place. **Only the bad
 *  field is dropped, never the Task**: an old or damaged file must still load. */
function narrowTaskExtras(t: Record<string, unknown>): void {
  const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
  const c = t.acceptanceCriteria
  if (c !== undefined && !(Array.isArray(c) && c.length >= 1 && c.length <= ACCEPTANCE_MAX && c.every((x) => isStr(x) && x.length <= ACCEPTANCE_ITEM_MAX))) delete t.acceptanceCriteria
  if (t.delegation !== undefined) {
    const d = obj(t.delegation)
    if (!d || !isStr(d.by) || !isStr(d.at) || (d.key !== undefined && !isStr(d.key))) delete t.delegation
  }
  if (t.revision !== undefined && !isRev(t.revision, 1)) delete t.revision
  if (t.revisionRequests !== undefined) {
    const kept = Array.isArray(t.revisionRequests)
      ? t.revisionRequests.filter((r) => {
          const o = obj(r)
          if (!o || !isRev(o.revision, 2) || !isStr(o.instruction) || !isStr(o.by) || !isStr(o.at)) return false
          // A bad key loses only the key: the request is still the revision it asked for
          if (o.key !== undefined && !(isStr(o.key) && o.key.length <= DELEGATION_KEY_MAX)) delete o.key
          return true
        })
      : []
    if (kept.length > 0) t.revisionRequests = kept
    else delete t.revisionRequests
  }
  if (t.hostPlaced !== undefined && t.hostPlaced !== true) delete t.hostPlaced
  // A different model required of its reviews (model profiles design 3.11): true or nothing
  if (t.requireDifferentModel !== undefined && t.requireDifferentModel !== true) delete t.requireDifferentModel
  // The model profile its OpenCode agent runs on (model profiles design 3.7): a profile id or nothing (final review M2)
  if (t.modelProfileId !== undefined && !(typeof t.modelProfileId === 'string' && MODEL_PROFILE_ID.test(t.modelProfileId))) delete t.modelProfileId
  if (t.reviewer !== undefined) {
    const r = obj(t.reviewer)
    // An external reviewer keeps the model profile it reviews on (model profiles design 3.7), a profile id only
    if (r && isStr(r.agentId))
      t.reviewer = { agentId: r.agentId, ...(typeof r.modelProfileId === 'string' && MODEL_PROFILE_ID.test(r.modelProfileId) ? { modelProfileId: r.modelProfileId } : {}) }
    else if (r && Array.isArray(r.accountIds) && r.accountIds.length > 0 && r.accountIds.every(isStr)) t.reviewer = { accountIds: r.accountIds }
    else delete t.reviewer
  }
  if (t.cancelled !== undefined) {
    const x = obj(t.cancelled)
    if (!x || typeof x.by !== 'string' || typeof x.at !== 'string' || typeof x.confirmed !== 'boolean' || (x.reason !== undefined && typeof x.reason !== 'string')) delete t.cancelled
  }
  // Removed review Dispatches whose process end was not seen (universal agents Task 14, fix round 3): a bad entry is lost
  if (t.reviewEndsUnseen !== undefined) {
    const kept = Array.isArray(t.reviewEndsUnseen)
      ? t.reviewEndsUnseen.flatMap((e) => {
          const o = obj(e)
          if (!o || !isStr(o.dispatchId) || (o.sessionId !== undefined && !isStr(o.sessionId))) return []
          return [{ dispatchId: o.dispatchId, ...(o.sessionId !== undefined ? { sessionId: o.sessionId } : {}) }]
        })
      : []
    if (kept.length > 0) t.reviewEndsUnseen = kept
    else delete t.reviewEndsUnseen
  }
  // The outcomes already told to a delegated Task's coordinator (universal agents Task 15): a bad key is lost alone
  if (t.resultsDelivered !== undefined) {
    const kept = Array.isArray(t.resultsDelivered) ? [...new Set(t.resultsDelivered.filter(isResultKey))] : []
    if (kept.length > 0) t.resultsDelivered = kept
    else delete t.resultsDelivered
  }
}

/** Narrows a Dispatch record's `revision`, `report`, `independence`, `modelIndependence` and `modelBinding` in place. */
function narrowDispatchExtras(d: Record<string, unknown>): void {
  if (d.revision !== undefined && !isRev(d.revision, 1)) delete d.revision
  // The model profile its attempt ran on (model profiles design 3.10): a whole binding, its own fields only (modelBindingOf),
  // or nothing (final review M2), so the timeline never says "undefined · undefined"
  if (d.modelBinding !== undefined) {
    const binding = modelBindingOf(d.modelBinding)
    if (binding !== undefined) d.modelBinding = binding
    else delete d.modelBinding
  }
  if (d.independence !== undefined && !(REVIEW_INDEPENDENCE as readonly unknown[]).includes(d.independence)) delete d.independence
  if (d.modelIndependence !== undefined && !(MODEL_INDEPENDENCE as readonly unknown[]).includes(d.modelIndependence)) delete d.modelIndependence
  // Whether a cancel's stop was seen (universal agents Task 14): a boolean or nothing
  if (d.exitObserved !== undefined && typeof d.exitObserved !== 'boolean') delete d.exitObserved
  if (d.report !== undefined) {
    if (typeof d.report === 'string') d.report = capReport(d.report)
    else delete d.report
  }
}

/**
 * 파일에서 읽은 상태에 필드 이행을 적용한다 — `load()` 가 재시작 정리에 들어가기 전에 하던 일
 * 그대로다. 제자리에서 고쳐 같은 객체를 돌려준다(`load` 는 그 객체를 그대로 `before` 로 잡는다).
 *
 * **함수로 꺼낸 이유는 두 번째 독자다.** Host 가 없으면 CLI 가 이 파일을 직접 읽어 읽기 명령에
 * 답한다(core/orchestration/stateFile.ts). 거기서 맨 `JSON.parse` 를 하면 같은 파일이 두 프로세스에
 * 다르게 보인다 — Job 과 회차가 갈리기 전에 쓰인 파일에는 `jobs` 칸이 아예 없으므로 CLI 만 빈 Job
 * 목록을 내고, 사람은 그것을 믿는다. 이행이 한 벌이어야 Host 의 답과 파일에서 꺼낸 답이 같다.
 */
export function migrateLoadedState(st: OrchState): OrchState {
  // **이 칸이 목록이 되기 전에 만든 Task 를 옮긴다.** 이 파일은 프로세스보다 오래 살고, Run 은
  // 30일(RUN_TTL_MS)까지 남는다 — 옮기지 않으면 앱을 올리는 순간 그 Task 들의 계정 지정이 조용히
  // 사라지고, 사람이 아끼려던 계정에 일이 간다(dispatchAccount.ts 가 막으려는 바로 그것이다).
  // 옛 칸은 지운다: 두 칸을 함께 두면 어느 쪽이 정본인지 코드마다 달라진다.
  for (const t of st.tasks as unknown as Record<string, unknown>[]) {
    const legacy = t.accountId
    // **조건은 "새 칸이 없다"가 아니라 "새 칸이 비어 있다"다.** 손으로 고치다 만 파일에는 두 칸이
    // 함께 있다(`{"accountId":"a","accountIds":[]}`) — 이 이행이 있는 이유가 바로 그런 편집이다.
    // `undefined` 만 보면 그 파일은 빈 목록 그대로 돌아오고 옛 칸은 아래에서 지워져 지정이 통째로
    // 사라진다. 빈 배열이 "지정 없음"이라는 것은 이 브랜치가 곳곳에서 못박은 규칙이므로
    // (Task.accountIds 의 JSDoc, createTask, rollChainFor) 여기서도 그 규칙으로 읽는다.
    if (!(t.accountIds as unknown[] | undefined)?.length) {
      if (typeof legacy === 'string' && legacy !== '') t.accountIds = [legacy]
      // **옛 이름 아래 목록이 들어 있으면 그것도 받는다** — 값은 맞고 이름만 옛것인, 있을 수 있는
      // 손질이다(이 파일은 손으로 고쳐진다). 버리면 사람이 적어 둔 순서가 조용히 사라진다.
      // **읽을 수 없는 원소는 그 원소만 버린다.** 전부 아니면 전무로 보면 `["a", 3]` 이 읽히는 "a"
      // 까지 함께 버리는데, 그것도 사람이 아끼려던 계정을 지우는 일이다. 남는 것이 하나도 없으면
      // (빈 배열, 숫자만, 빈 문자열만) 지정으로 읽을 수 없으므로 칸을 만들지 않는다 — 빈 배열을
      // 실으면 "지정 없음"과 값이 갈라지고, 그것을 체인으로 넘기면 롤링이 계정 아닌 것으로
      // 갈아타려 한다.
      else if (Array.isArray(legacy)) {
        const ids = legacy.filter((x): x is string => typeof x === 'string' && x !== '')
        if (ids.length > 0) t.accountIds = ids
      }
    }
    delete t.accountId
    narrowTaskExtras(t)
  }
  for (const d of (Array.isArray(st.dispatches) ? st.dispatches : []) as unknown as Record<string, unknown>[]) narrowDispatchExtras(d)
  // A Gate's chosen reviewer (Gate.chosenReviewer) is a reviewer's id or nothing: a hand-edited other value is dropped
  for (const g of (Array.isArray(st.gates) ? st.gates : []) as unknown as Record<string, unknown>[])
    if (g.chosenReviewer !== undefined && (typeof g.chosenReviewer !== 'string' || g.chosenReviewer === '')) delete g.chosenReviewer

  // **provider 가 Run 에서 Task 로 내려간 뒤 남는 칸을 지운다.** 이제 provider 는 Task 의 계정이
  // 정하고(orchestration/types.ts 의 Task.accountIds), 한 Run 에 두 provider 의 Task 가 섞일 수
  // 있다 — Run 에 그 값이 남아 있으면 어느 쪽이 정본인지 코드마다 달라진다. 위 accountId 이행이
  // 옛 칸을 지우는 것과 같은 이유다.
  //
  // **계정을 대신 채워 넣지는 않는다.** 옛 Run 의 provider 로 기본 계정을 찾아 넣을 수도 있지만,
  // 그 기본 계정은 지금 무엇인지 이 자리에서 알 수 없고(계정 목록은 core 도 store 도 보지 않는다)
  // 사람이 아끼려던 계정에 일을 보내는 쪽으로 틀릴 수 있다. 계정 없는 Task 는 자동 배치에서
  // 빠지고 디스패치 시점에 Gate 를 연다 — 조용히 멈추지 않으므로 사람이 계정을 넣으면 곧바로 돈다.
  for (const r of st.runs as unknown as Record<string, unknown>[]) {
    delete r.provider
    // A merge's stamp (universal agents Task 12) is a time or nothing
    if (r.mergedAt !== undefined && !isStr(r.mergedAt)) delete r.mergedAt
  }

  // **Job 과 회차를 가른다** (docs/2026-09-21-job-run-split-and-projects-design.md §5).
  //
  // 이 칸이 없으면 분리 이전의 파일이다. 판정 자체는 순수 층에 있다(core/orchestration/legacy.ts) —
  // 배열을 받아 배열을 내는 일이라 파일 읽기와 섞을 이유가 없고, 그래야 fs 없이 테스트된다.
  if (!Array.isArray((st as unknown as Record<string, unknown>).jobs)) {
    const split = splitLegacyRuns(st.runs as unknown as LegacyRun[], st.tasks)
    st.jobs = split.jobs
    st.runs = split.runs
    st.tasks = split.tasks
  }

  // **프로젝트 배열이 없는 파일을 받는다.** 이 칸이 생기기 전의 파일에는 없고, isValidState 에
  // 넣지 않은 것도 그 때문이다 — 넣었으면 기존 파일이 전부 손상으로 읽혀 통째로 버려진다.
  // 채워 넣지는 않는다: 어느 Run 이 어느 저장소의 것인지는 워크트리 레지스트리를 봐야 알 수 있고
  // (view.ts 의 repoPathOf) 그것은 이 층이 모르는 것이다. 빈 채로 두면 옛 Run 은 경로 유도로
  // 그대로 보이고(Run.projectId 의 주석), 목록은 사람이 프로젝트를 열 때 ipc.ts 가 채운다.
  if (!Array.isArray((st as unknown as Record<string, unknown>).projects)) st.projects = []
  if (st.placements !== undefined && !Array.isArray(st.placements)) delete st.placements
  if (st.owedStops !== undefined && !Array.isArray(st.owedStops)) delete st.owedStops
  if (st.silentRemotes !== undefined && !Array.isArray(st.silentRemotes)) delete st.silentRemotes
  return st
}

export class OrchestrationStore {
  private state: OrchState = emptyState()
  /** Serialization queue for disk writes (see save) */
  private queue: Promise<void> = Promise.resolve()

  /** `nowMs` is the clock the TTL cleanup in `load` reads: the Host hands its own, so a profile written
   *  at a fixed time is pruned against that time and not against the wall clock. */
  constructor(
    private filePath: string,
    private nowMs: () => number = Date.now
  ) {}

  async load(a?: {
    /** What the caller could learn about the sessions that outlived the app, in three answers — and
     *  they are three answers, not two, because reading the third as the first is what starts a
     *  second agent in a worktree the first is still working in.
     *
     *  - **A set**: the Host answered, and these are the sessions it is still running. A Dispatch
     *    whose session is among them did not die with the app, so closing it as outcome_unknown would
     *    be a lie — and P1's reconciler reads a closed Dispatch with no outcome as a lost worker and
     *    starts another agent for that Task. An empty set is a real answer: the Host had nothing.
     *  - **`'unknown'`**: there is a Host, and it could not be asked — it never answered the list, or
     *    never finished the handshake, or the sweep that reads it failed. Nothing here is evidence
     *    that any worker died, so no open Dispatch is closed. The cost is a Job that stalls until a
     *    person or the next restart looks; the alternative costs two agents in one worktree.
     *  - **Absent**: there is no Host, so nothing could have survived. This is what was always true
     *    before the Host owned the terminals, and it is what this does with no argument at all.
     *
     *  **This is a deliberate departure from slice 2 design §8**, whose risk table has the cleanup
     *  close every Dispatch it cannot prove alive. That table was written before the app could tell
     *  "no Host" from "no answer"; now that it can, the two are not the same evidence. */
    aliveSessionIds?: ReadonlySet<string> | 'unknown'
    /** What the questions of the cleanup are asked in; English when it is not given */
    lang?: Lang
    /** Dispatches an undelivered `worker_done` in the pending-reports queue already speaks for
     *  (`reportedDispatchIdsOf` in core/orchestration/pendingReports.ts).
     *
     *  **A third reason to leave a Dispatch open, and the queue would be inert without it.** A
     *  worker that finished while the app was closed wrote its report to a file; that report is
     *  applied a moment later in the same boot. Closing the Dispatch here first would throw it away
     *  — `applyWorkerDone` answers the idempotent `alreadyReported` for a Dispatch that already has
     *  `endedAt` — and would hand P1's reconciler a Dispatch its `isLost` reads as a lost worker, so
     *  a second agent would start in the worktree the first one just committed in. That is the whole
     *  failure the queue exists to prevent, and it is not covered by `aliveSessionIds`: the case
     *  that matters most is precisely the one where nothing survived to be alive — the machine
     *  rebooted, or the Host was killed, after the worker had already finished and reported.
     *
     *  Only a completion report is evidence; an escalation is a worker saying it is stuck and still
     *  there, which is why the pure helper leaves those out. */
    reportedDispatchIds?: ReadonlySet<string>
  }): Promise<OrchLoadResult> {
    let parsed: unknown
    try {
      parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        this.state = emptyState()
        return { recovered: false, unknownOutcomes: 0, pruned: 0, staleValidations: 0, staleReviews: 0, stuckInterruptions: 0, coordinatorsLost: 0, before: null, revalidate: [], rereview: [] }
      }
      await fs.copyFile(this.filePath, this.filePath + '.bak').catch(() => {})
      this.state = emptyState()
      return { recovered: true, unknownOutcomes: 0, pruned: 0, staleValidations: 0, staleReviews: 0, stuckInterruptions: 0, coordinatorsLost: 0, before: null, revalidate: [], rereview: [] }
    }
    if (!isValidState(parsed)) {
      await fs.copyFile(this.filePath, this.filePath + '.bak').catch(() => {})
      this.state = emptyState()
      return { recovered: true, unknownOutcomes: 0, pruned: 0, staleValidations: 0, staleReviews: 0, stuckInterruptions: 0, coordinatorsLost: 0, before: null, revalidate: [], rereview: [] }
    }

    // isValidState only checks that the arrays exist, so the elements of parsed's arrays are
    // unknown. Why there is no per-element schema validation: this is log-like data the app writes
    // itself, and if the shape is off, whole-file recovery is the right answer. The policy differs
    // from files such as accounts.json, where a bad shape risks corrupting an account.
    const st = migrateLoadedState(parsed as OrchState)

    // Captured here: the migrations above are in place, the cleanup below builds new objects
    const before: OrchState = st

    const now = new Date().toISOString()
    // Restart cleanup: for an open Dispatch, the session died along with the app. The outcome
    // cannot be proven, so leave it as outcome_unknown and do not touch the Task (section 7 of the
    // orchestration guide).
    //
    // That sentence is still true for every Dispatch the Host does not have — but the Host now keeps
    // ptys running across an app restart, so it is no longer true for all of them. A session the
    // caller names in `aliveSessionIds` was taken back by reattachSessions and is still working, so
    // its Dispatch stays open: closing it would be read by the recovery reconciler as a lost worker
    // (its `isLost`), and a second agent would start on the same Task in the same worktree while the
    // first is still in it. `'unknown'` says the caller could not find out, which is not evidence
    // that anything died — see the argument's own doc for why that is its own answer.
    const alive = a?.aliveSessionIds
    const reported = a?.reportedDispatchIds
    let unknownOutcomes = 0
    const dispatches = st.dispatches.map((d) => {
      if (d.endedAt) return d
      // Works on another computer, whose own Host kept it: nothing of it died with this one (exec/remoteWork.ts goes on)
      if (d.remote) return d
      if (alive === 'unknown') return d
      if (alive?.has(d.sessionId)) return d
      // A report for this Dispatch is waiting on disk, so its worker did not die unreported — see
      // the `reportedDispatchIds` argument's own note for what closing it here would cost.
      if (reported?.has(d.id)) return d
      unknownOutcomes++
      return endedUnproven(d, now)
    })

    // 같은 이유로 Task 도 정리한다. validating 은 어딘가에서 검증 프로세스가 돌고 있다는 뜻인데,
    // 앱이 죽으면 그것도 죽었다 — 아무도 결과를 가져다주지 않으므로 그대로 두면 영원히 validating 이다.
    // failed 로 보내지 않는 이유: 재시도 흐름이 워커를 다시 띄우는데 그 작업은 이미 끝났고 잃어버린
    // 것은 검증뿐이다. 다시 검증할지 손으로 통과시킬지는 사람이 정한다.
    // 이 시점에서 Dispatch 는 위에서 endedAt 이 채워졌으므로 createGate 의 "열린 dispatch" 검사에
    // 걸리지 않는다. consecutiveFailures 는 건드리지 않는다 — 작업이 틀렸다는 증거가 아니다.
    //
    // **reviewing 도 같이 본다.** 검토자는 별도의 세션이므로 앱과 함께 죽었고, 사정은 validating 보다
    // 나쁘다: 검증에는 앱 쪽 큐가 있어 사람이 다시 돌릴 수 있지만, 검토를 다시 띄우는 명령은
    // 코디네이터에게 없고 reviewing -> dispatched 전이가 없어 --retry-of 도 거절된다. 그대로 두면
    // Task 는 영원히 reviewing 이고 그 아래 의존 서브트리 전체가 pending 에 멈춘다.
    //
    // **The paragraph above no longer holds for every Dispatch, so the outcome here is no longer the
    // same for every Task.** A Dispatch the map above kept open — its session survived in the Host,
    // or the caller could not find out — is exactly what `createGate` refuses to gate ("cannot gate a
    // task with an open dispatch"), so `r.ok` is false and the `continue` below leaves that Task
    // validating or reviewing. That is the right outcome: its worker may well still be running, and
    // gating it would move a Task out from under a live agent. But it is silent, which is why those
    // Tasks are counted into `stuckInterruptions` and the wiring logs the number.
    let staleValidations = 0
    let staleReviews = 0
    // An external agent's work (Phase 5 A1) that was closed above is put to a person: its agent was this app's child
    const cutOff = dispatches.filter((d, i) => d.externalAgent && d !== st.dispatches[i]).map((d) => d.id)
    let withGates: OrchState = gateCutOffExternalWork(withoutRechecks({ ...st, dispatches }), cutOff, now, a?.lang)
    // convergence Run 의 validating·reviewing Task 들. **판정은 이 파일 밖이 아니라 이 파일 안의
    // 한 함수에 있다**(interruptedResumes, 위) — 앱도 같은 판정을 해야 하기 때문이고, 왜 그런지는
    // 그 함수의 주석에 있다. load() 는 여전히 아무것도 시작하지 않는다: 목록을 그대로 돌려주면,
    // 시작하는 일은 이 목록을 받는 배선의 것이다.
    //
    // **판정이 이 아래 게이트 루프보다 먼저 돌아도 답은 같다.** 아래 루프가 바꾸는 것은
    // createGate·blockForReview 를 통과한 *그* Task 하나뿐이고(상태·Gate·메시지), resume 판정이
    // 읽는 것은 Task 자신의 status 와 그 Run·Job(policyOf·runGated)과 Dispatch 뿐이다 — 어느
    // Task 를 게이트해도 다른 Task 의 판정은 움직이지 않는다.
    const resumes = interruptedResumes(withGates, now)
    const revalidate = resumes.revalidate
    const rereview = resumes.rereview
    let stuckInterruptions = resumes.stuck
    // **What is owed to one such Task lives in `interruptStalledTask`.** The pending-report drain
    // writes off a Dispatch of its own when it could not deliver the report that was holding it
    // open, and the Task under it is owed exactly this — the same Gate, with the same question,
    // and the same silence when the transition refuses. Two copies of that rule would be two
    // things to change the next time either half moves. What stays here is which Tasks to ask
    // about and what to count, which is this boot's business and not the rule's.
    for (const t of st.tasks) {
      const r = interruptStalledTask(withGates, { taskId: t.id, unstartedReview: 'resume', lang: a?.lang }, now)
      // resume 은 위 interruptedResumes 가 이미 판정하고 세었다 — 여기서 다시 보면 두 벌이 된다.
      if (r.resume !== null) continue
      if (r.stuck) {
        stuckInterruptions++
        continue
      }
      if (!r.interrupted) continue
      withGates = r.state
      if (r.interrupted === 'validation') staleValidations++
      else staleReviews++
    }

    // TTL cleanup: once a finished Run (every Task terminal) is 30 days old, every entry belonging
    // to that Run is discarded.
    const cutoff = this.nowMs() - RUN_TTL_MS
    const terminal = new Set(['completed', 'failed'])
    const doomed = new Set(
      st.runs
        .filter((r) => {
          const own = st.tasks.filter((t) => t.runId === r.id)
          // Compute the Run's effective end time. Use the most recent of the Tasks' updatedAt and
          // the Messages' createdAt, and fall back to Run.createdAt when there is neither.
          // Why: it keeps a Run that took more than 30 days from being deleted right after it ends.
          const ownMessages = st.messages.filter((m) => m.runId === r.id)
          // Another computer's work waits for that computer to take its result, however long it was off, and the days count
          // from there. Stopped by it, the Task is in no terminal status and will reach none.
          const settled = placedRunSettledAt(st, r)
          if (settled === null) return false
          const terminalTimes = [
            Date.parse(r.createdAt),
            ...(settled !== undefined ? [Date.parse(settled)] : []),
            ...own.map((t) => Date.parse(t.updatedAt)),
            ...ownMessages.map((m) => Date.parse(m.createdAt))
          ]
          const endTime = Math.max(...terminalTimes)
          if (endTime > cutoff) return false
          if (settled !== undefined) return !dispatches.some((d) => !d.endedAt && own.some((t) => t.id === d.taskId))
          return own.length > 0 && own.every((t) => terminal.has(t.status))
        })
        .map((r) => r.id)
    )
    // **지우는 방법은 deleteRuns(core/orchestration/state.ts)가 안다.** 여기가 정하는 것은 어느 Run
    // 인가뿐이다 — 사람이 사이드바에서 물러나게 하는 run-delete 가 같은 함수를 쓰고, 규칙이 두 벌로
    // 자라면 한쪽만 고쳐지는 날 한쪽 경로가 잔해를 남긴다. 이 로직이 이 파일 안에만 있던 동안은
    // 테스트도 닿지 않았다.
    // **withGates 를 바탕으로 쓴다, st 가 아니다.** 위 복구 단계가 validating·reviewing 이던 Task 를
    // blocked 로 옮기고 Gate 를 열어 둔 결과가 그쪽에 있다 — st 를 펼치면 그 복구가 조용히 덮인다
    // (실제로 그렇게 썼다가 store.test.ts 의 복구 테스트 셋이 잡았다). dispatches 만 따로 넘기는
    // 것은 그것이 outcome 정규화를 거친 별도 배열이기 때문이다.
    // **The coordinator slot gets the same three answers the Dispatches above got, and for the same
    // reason.** `Run.coordinatorSessionId` is the record of a coordinator Astera started, and two
    // recoveries read it as *absent*: `inbox.ts` nets the Runs without one (and with no live external coordinator), and the Jobs list
    // offers the restart button for exactly those (`view.ts`). Left naming a session that died with its
    // Host, one stale field silences both — the Job has nobody to answer its workers and no button to
    // fix it, which is what a worker asking a question and waiting until a person ran the CLI by hand
    // actually was.
    //
    // `'unknown'` changes nothing here for the same reason it changes nothing above: emptying a slot
    // whose coordinator is in fact alive puts "restart the coordinator" on that Run's line, and one
    // click is a second coordinator in the worktree the first is still working in — the accident
    // `releaseCoordinator` (src/main/ipc.ts) refuses to risk. No Host at all is a real answer: nothing
    // could have outlived the app, so nothing did.
    //
    // **detachCoordinator does the emptying**, not a `delete` written here — the same discipline the
    // `deleteRuns` note below states. The rule for what leaving a coordinator means belongs in one
    // place, and `releaseCoordinator` already goes through it.
    //
    // **That includes a coordinator's stop** (S6 limits D2): `detachCoordinator` drops
    // `coordinatorStop` with the slot, so a stop recorded for a session that did not survive cannot
    // make `runs wait` end `limited` on a Run with nobody left to wait. A slot kept here keeps its stop:
    // the session lives, and its chain's restored wait picks the stop up (OrchRollTap.lastStopOpen).
    let coordinatorsLost = 0
    let swept: OrchState = withGates
    for (const r of withGates.runs) {
      if (!r.coordinatorSessionId) continue
      if (alive === 'unknown') continue
      if (alive?.has(r.coordinatorSessionId)) continue
      const detached = detachCoordinator(swept, { runId: r.id })
      if (!detached.ok) continue
      swept = detached.state
      coordinatorsLost++
    }
    // A placed Job is its one Run: with that gone, its plan is nobody's, and then its order can be forgotten too. A person there
    // may have run it again, and then it stays as long as that Run does
    const runsOf = (jobId: string): OrchState['runs'] => st.runs.filter((r) => r.jobId === jobId)
    const doneOrders = new Set(st.jobs.filter((j) => j.placed && runsOf(j.id).length > 0 && runsOf(j.id).every((r) => doomed.has(r.id))).map((j) => j.id))
    const kept = deleteJobs(deleteRuns({ ...swept, dispatches }, doomed), doneOrders)
    const cleaned = pruneOrders(kept, cutoff)
    // **A delegated Task's outcome the cleanup made is told here, as a commit tells one** (universal agents Task 15, fix
    // round 1): the same stamp the Host runs on every commit (inbox.ts stampResultMessages), from the file to what the
    // cleanup made of it, so a coordinator does not wait for the next commit to hear that its Task was blocked here (an
    // external agent's work cut off, a check or review the restart interrupted). It also tells an outcome the file held
    // untold. What it tells is written below with the rest: told only in memory, a message read before a crash would be
    // told again after it, with another id.
    this.state = stampResultMessages(before, cleaned, now)
    const told = this.state !== cleaned

    if (
      unknownOutcomes > 0 ||
      doomed.size > 0 ||
      staleValidations > 0 ||
      staleReviews > 0 ||
      coordinatorsLost > 0 ||
      cleaned !== kept ||
      told
    ) {
      if (doomed.size > 0) await fs.copyFile(this.filePath, this.filePath + '.bak').catch(() => {})
      // Unguarded save — the same rewrite convention as RunConfigStore and SchedulerConfigStore
      await this.save(this.state).catch(() => {})
    }
    // stuckInterruptions is deliberately not in the save condition above: a stuck Task is one nothing
    // changed, so there is nothing new to write for it.
    return {
      recovered: false,
      unknownOutcomes,
      pruned: doomed.size,
      staleValidations,
      staleReviews,
      stuckInterruptions,
      coordinatorsLost,
      before,
      revalidate,
      rereview
    }
  }

  get(): OrchState {
    return this.state
  }

  /**
   * Save the state. Memory is updated immediately and the disk write is **serialized**.
   *
   * Why the queue is needed: even when every call site honours "re-read, then await", that only
   * prevents inversion within a single flow. With two flows it still happens — if the worker's
   * `send` arrives while worker-start has yielded to the `fs.mkdir` inside `await deps.setState`,
   * two save() calls are in flight at once, and the libuv thread pool does not guarantee the order
   * in which the two renames land. Then disk=S1 and memory=S2, and because memory is always
   * correct there is no symptom during real use — it only shows up on the next app restart.
   */
  async save(next: OrchState): Promise<void> {
    this.state = next
    // **Coalesced: a write queued and not yet started takes the newest state instead of a second write
    // being queued behind it.** While one write is on its way to the disk, every commit that lands has
    // to wait for it anyway; writing each of them in turn rewrote the whole file once per commit, so a
    // burst of N commits cost N whole-file writes where the last one alone is what the file ends up
    // holding. Now it costs two: the one in flight, and one with the newest state.
    //
    // **No time window, and no answer before the disk.** Every caller merged into a write gets that
    // write's promise, so its `await` still resolves only once a state at least as new as its own is
    // on disk — the "this is on disk" that a command's reply and its request receipt stand on
    // (request receipts design §4). A crash before that write lands leaves the previous file and no
    // caller told otherwise. A timer would have added its whole length to every reply, burst or not.
    const pending = this.pendingWrite
    if (pending) {
      pending.state = next
      return pending.done
    }
    const slot: { state: OrchState; done: Promise<void> } = { state: next, done: Promise.resolve() }
    // Taken off the tail the moment it starts: a save that lands while this write is running must
    // queue a new one behind it, not change what this one is already writing.
    const run = (): Promise<void> => {
      if (this.pendingWrite === slot) this.pendingWrite = null
      return this.writeNow(slot.state)
    }
    // The two arguments to then(run, run) are the same — a later write has to proceed even if an
    // earlier one failed. Without onRejected, a failed queue passes every subsequent save through
    // as rejected and the disk freezes from that point on.
    slot.done = this.queue.then(run, run)
    this.pendingWrite = slot
    this.queue = slot.done
    return slot.done
  }

  /** The write at the tail of the queue that has not started yet, which a new save joins (see save). */
  private pendingWrite: { state: OrchState; done: Promise<void> } | null = null

  /**
   * Copy the current file to `.bak`. `reset` calls this right before its destructive operation
   * (section 4.5 of the orchestration guide documents this as the only safety net; it was
   * unimplemented). The path convention is the single `.bak` that load's corruption recovery and
   * the TTL prune also use.
   *
   * It goes through the write queue — overtaking a save that has not landed yet would put the old
   * state in the backup.
   * Why it does not throw on failure: it follows the same best-effort convention as load's `.bak`
   * copy, and blocking the recovery command itself because the backup failed would leave the user
   * no way to discard the state. If the file does not exist yet (first run) there is nothing to
   * copy, so it passes straight through.
   */
  async backup(): Promise<void> {
    const run = (): Promise<void> =>
      fs.copyFile(this.filePath, this.filePath + '.bak').catch(() => {})
    // A save after this must be written after the copy, so it may not join a write queued before it.
    this.pendingWrite = null
    this.queue = this.queue.then(run, run)
    return this.queue
  }

  /** The queue means no concurrency inside here — this is the atomic tmp+rename write itself.
   *
   *  **Compact, one line.** The file is rewritten whole on every commit and grows with every Run it
   *  keeps (30 days, and unfinished Runs for good), and indentation made each rewrite a good third
   *  larger for no reader: every reader is a plain `JSON.parse` (load, `readStateFile`, `host status`),
   *  which reads the indented files earlier versions wrote just the same. A person who hand-edits the
   *  file formats it in the editor first; the loader does not care which shape comes back. */
  private async writeNow(next: OrchState): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${randomUUID()}.tmp`
    await fs.writeFile(tmp, JSON.stringify(next), 'utf8')
    // Retried, and the temp file removed when it still fails (second pass C2-4): on Windows a rename over a file another
    // process holds open for a moment is refused, and each failure left the whole state behind in a temp file.
    try {
      await renameRetrying(tmp, this.filePath)
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {})
      throw err
    }
  }
}
