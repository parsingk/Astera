// 워크트리에서 끝난 일을 **이 Run 이 일하는 뿌리**(runRootOf — 워크트리가 있으면 그것, 없으면
// 프로젝트 폴더)로 합쳐야 하는가에 대한 **순수 판정**. git 을 부르지 않고
// fs 도 만지지 않는다 — 상태만 보고 답하므로 테스트가 되고, 실제 병합(그리고 그 실패의 되돌리기)은
// 배선(src/core/orchestration/exec/integrateGit.ts, 앱은 src/main/ipc.ts 에서 Host 는
// src/host/worktrees.ts 에서 부른다)이 한다. slotsToFill 이 지키는 것과 같은 경계다.
//
// **판정이 먼저이고 git 이 나중인 이유는 값이다.** runScheduler 는 모든 setState 뒤에 돌고 그 대부분은
// 띄울 것이 없는 저장이다. pendingMerges 가 비면 git 프로세스가 하나도 뜨지 않는다 — 저장마다 git 을
// 두세 번 부르면 상태를 쓰는 모든 명령이 그만큼 느려진다(같은 이유로 그 루프는 슬롯이 없을 때 계정
// 조회 앞에서 빠진다).
import { isSamePath } from '../files/tree'
import { jobOf, rootFromAstera, type OrchState } from './state'
import { revisionOf, type Dispatch, type Job, type JobRun, type Task } from './types'

/** Where finished work is: the folder an attempt worked in, or a branch of this repository that no folder has, which is how a
 *  result comes back from another computer (RemoteWork.branch). `commit` is what that result ended on, and stands for the
 *  branch once a person deleted it, as people do with one that was merged. */
export type End = string | BranchEnd
export interface BranchEnd {
  branch: string
  commit?: string
}
export const endName = (e: End): string => (typeof e === 'string' ? e : e.branch)
const sameEnd = (a: End, b: End): boolean =>
  typeof a === 'string' ? typeof b === 'string' && isSamePath(a, b) : typeof b !== 'string' && a.branch === b.branch
/** Null while nothing of the attempt is here: one on another computer whose result has not been taken, or that left none. */
const endOf = (d: Dispatch): End | null => {
  if (d.remote === undefined) return d.cwd
  const { branch, result } = d.remote
  return branch === undefined ? null : { branch, ...(result ? { commit: result.head } : {}) }
}

/** 의존 하나가 남긴 일 — 그 의존 Task 의 id 와 그 일이 있는 자리 */
interface WorktreeDep {
  taskId: string
  end: End
}

/** Whether the Task was done again after attempt `d`, and that went well: `d` did not succeed, or a retry named it (its
 *  report was good and its checks or its review were not), and a later attempt at the same revision succeeded. What the
 *  Task made is that later one's. The commits `d` left are another go at the same thing, so merging both is a conflict
 *  nobody needs to settle; they stay on its branch. A review is no attempt at the work, and says nothing about one. */
export function overtaken(s: Pick<OrchState, 'dispatches'>, d: Dispatch): boolean {
  // Moved to another computer: what it did is not taken, whether or not the one after it succeeded
  if (d.superseded === true) return true
  const again = new Set([d.id])
  for (const x of s.dispatches.slice(s.dispatches.indexOf(d) + 1)) {
    if (x.taskId !== d.taskId || x.review === true || (x.revision ?? 1) !== (d.revision ?? 1)) continue
    if (d.outcome === 'succeeded' && (x.retryOf === undefined || !again.has(x.retryOf))) continue
    if (x.outcome === 'succeeded') return true
    again.add(x.id)
  }
  return false
}

/** 이 Task 의 의존들이 이 Run 의 뿌리 밖에 남긴, **끝난** 작업들.
 *
 *  "합쳐야 한다"의 신호는 `dispatch.cwd` 가 **이 Run 이 일하는 뿌리**(runRootOf)가 아니라는
 *  것이다. `run.cwd` 가 아니다 — Run 이 자기 워크트리를 가지면 그 워크트리에서 돈 의존은
 *  `run.cwd` 와 다르지만 합칠 것이 없다(합칠 자리가 곧 그 폴더다). 기준을 `run.cwd` 로 두면
 *  순차 Run 의 모든 Task 가 자기 직전 Task 를 병합 대상으로 보고 통합 Task 가 Task 마다 생긴다.
 *
 *  비교는 `!==` 가 아니라 `isSamePath` 다. 두 값은 따로 기록된다 — `Run.cwd` 는 run-create 가, 그
 *  Dispatch 의 cwd 는 createWorktree 나 worker-start 가 넣는다 — 그래서 같은 폴더를 대소문자나
 *  구분자만 다르게 적을 수 있다(Windows 드라이브 문자가 `d:` 와 `D:` 로 갈리는 경우가 그것이다).
 *  `!==` 로 비교하면 그때마다 있지도 않은 병합 대상이 생겨 통합 Task 가 헛으로 만들어진다.
 *  두 값이 모두 절대경로이므로 이 정규화는 결정적이다(path.resolve 가 cwd 를 끌어오지 않는다).
 *
 *  **끝나지 않은 Dispatch 는 세지 않는다** — 커밋 의무는 일이 끝날 때 이행되므로 아직 합칠 것이 없고,
 *  합칠 것이 없는데 통합 Task 를 만들면 그 Task 는 빈 병합을 하게 된다.
 *
 *  **끝난 것은 outcome 을 가리지 않는다.** 실패를 보고한 Dispatch 도 그 워크트리 브랜치에 커밋을 남길
 *  수 있고(에이전트가 커밋한 뒤 실패를 보고하는 순서다), 그 커밋을 두고 다음 Task 를 띄우면 그래프가
 *  "완료"라고 말하는 일이 프로젝트 폴더에 없다. `outcome === 'succeeded'` 로 좁히면 사람이
 *  `task-update --status completed` 로 손수 완료시킨 Task(성공한 Dispatch 가 하나도 없다)의
 *  워크트리를 통째로 빠뜨린다. 다만 다시 해서 성공한 Task 의 앞 시도는 뺀다(overtaken). */
function worktreeDeps(s: OrchState, taskId: string): WorktreeDep[] {
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task) return []
  // Run 이 없으면 무엇과 비교해야 할지 알 수 없다. 명령으로는 만들 수 없는 조합이지만 입력은 명령이
  // 아니라 파일이다 — orchestration.json 은 프로세스보다 오래 살고 손으로 고쳐진다(schedule.ts 가
  // provider 없는 Run 을 건너뛰는 것과 같은 이유다).
  const run = s.runs.find((r) => r.id === task.runId)
  if (!run) return []
  const found: WorktreeDep[] = []
  // deps 순서로 걷는다 — 병합 순서가 되고, 같은 입력에 같은 순서여야 한다
  for (const depId of task.deps) {
    for (const d of s.dispatches) {
      if (d.taskId !== depId) continue
      // "아직 열려 있다"의 판정은 이 저장소의 것을 그대로 쓴다(schedule.ts 의 slotsToFill,
      // server.ts 의 worker-start). 두 번째 정의를 만들면 둘이 갈라진다.
      if (!d.outcome && !d.endedAt) continue
      const end = endOf(d)
      if (end === null || overtaken(s, d)) continue
      if (typeof end === 'string' && isSamePath(end, runRootOf(run, jobOf(s, run)))) continue
      found.push({ taskId: depId, end })
    }
  }
  return found
}

/** 이 Run 의 워커들이 일하는 뿌리. 워크트리가 있으면 그것, 없으면 프로젝트 폴더다.
 *
 *  **이 파일의 판정들이 `run.cwd` 대신 이것을 본다.** `run.cwd` 는 두 가지를 겸하고 있었다 —
 *  "이 Run 이 속한 프로젝트"와 "워커가 일하는 자리". Run 이 자기 워크트리를 갖게 되면서 그 둘이
 *  갈라졌고, 앞의 뜻만 `cwd` 에 남는다. 뒤의 뜻을 묻는 자리가 이것을 부른다.
 *
 *  한 줄짜리 함수를 두는 이유는 부르는 곳이 넷이라서다(병합 판정·병합 가능 판정·배치·통합 대상).
 *  `run.worktree ?? run.cwd` 를 네 번 적으면 다섯 번째 자리가 생겼을 때 그것만 빠질 수 있고,
 *  그 실패는 "워커가 프로젝트 폴더에서 돈다"로 나타나 이 변경 전과 똑같이 보인다. */
export function runRootOf(run: JobRun, job: Pick<Job, 'cwd'> | undefined): string {
  return run.worktree ?? job?.cwd ?? ''
}

/** Whether the dispatch loop places this Task in its Run's current root as it stands, forking no Run worktree for it
 *  (task-delegate fix round 1): a delegated Task (`hostPlaced`), or one another computer works, on a Run Astera gives no worktree (rootFromAstera: run-create's
 *  Run, driven from outside) that has none. That Run's coordinator works there, as its own worker-start lands there by
 *  default ('current'), so a Run worktree forked for the delegated Task would move the Run's root (runRootOf) under a
 *  coordinator that is still going. The loop then mirrors that worker-start: no fork and no merge, which are that
 *  coordinator's. A Run with a worktree keeps it, and a Run Astera gives one still gets it first. */
export function worksInCurrentRoot(s: OrchState, taskId: string): boolean {
  const task = s.tasks.find((t) => t.id === taskId)
  if (task?.hostPlaced !== true && task?.placement === undefined) return false
  const run = s.runs.find((r) => r.id === task.runId)
  return run !== undefined && run.worktree === undefined && !rootFromAstera(jobOf(s, run), run)
}

/** 이 Run 의 Dispatch 가 쓴 워크트리 경로들, 중복 없이 — 만난 순서 그대로.
 *
 *  삭제 모달이 "워크트리 N 개" 를 적고, 감추기 체크박스가 이 경로들을 렌더러의 숨김 목록에 넣고,
 *  폴더 삭제가 이것들을 지운다. 그래서 이 값이 **모달이 세는 것과 앱이 실제로 다루는 것을 같게**
 *  만드는 자리다.
 *
 *  판정은 pendingMerges 와 같은 규칙이다 — `dispatch.cwd` 가 `run.cwd` 가 아니면 워크트리이고,
 *  비교는 `!==` 가 아니라 isSamePath 다(그 이유는 worktreeDeps 의 주석에 있다: 두 값이 따로 기록되어
 *  대소문자나 구분자가 다를 수 있다).
 *
 *  **끝난 Dispatch 만 보지 않는다.** worktreeDeps 는 "합칠 것이 있는가" 를 묻기 때문에 끝난 것만
 *  세지만, 여기서 묻는 것은 "이 Run 이 어느 폴더를 썼는가" 이고 그 답은 열려 있는 것도 포함한다 —
 *  지우려는 사람에게는 그 폴더도 지울 대상이다. */
export function runWorktrees(s: OrchState, runId: string): string[] {
  const taskIds = new Set(s.tasks.filter((t) => t.runId === runId).map((t) => t.id))
  const run = s.runs.find((r) => r.id === runId)
  if (!run) return []
  return runWorktreesFrom(run, jobOf(s, run)?.cwd, s.dispatches.filter((d) => taskIds.has(d.taskId)))
}

/** What goes into the project when the Run is merged: the branches its results came back on, and the worktrees of runWorktrees.
 *  A place where every attempt was overtaken is left out, and with it work the Run did again elsewhere. Deleting the Run
 *  still removes it. */
export function mergedEnds(s: OrchState, runId: string): End[] {
  const run = s.runs.find((r) => r.id === runId)
  if (!run) return []
  const own = new Set(s.tasks.filter((t) => t.runId === runId).map((t) => t.id))
  return mergedEndsFrom(run, jobOf(s, run)?.cwd, s.dispatches.filter((d) => own.has(d.taskId)))
}

/** mergedEnds with the Run's Job folder and its Tasks' Dispatches (in state order) already gathered, as
 *  runWorktreesFrom: the Run's row counts them for the merge window. */
export function mergedEndsFrom(run: JobRun, jobCwd: string | undefined, dispatches: readonly Dispatch[]): End[] {
  const byTask = new Map<string, Dispatch[]>()
  for (const d of dispatches) {
    const of = byTask.get(d.taskId)
    if (of) of.push(d)
    else byTask.set(d.taskId, [d])
  }
  const kept = uniqueEnds(dispatches.filter((d) => !overtaken({ dispatches: byTask.get(d.taskId) ?? [] }, d)).map(endOf))
  const root = run.worktree
  return [
    ...kept.filter((e) => typeof e !== 'string'),
    ...runWorktreesFrom(run, jobCwd, dispatches).filter((p) => (root !== undefined && isSamePath(p, root)) || kept.some((e) => sameEnd(e, p)))
  ]
}

/** Every branch a result of this Run came back on, whatever became of the attempt: they go with the Run, as its worktrees
 *  and their branches do. */
export function resultBranches(s: OrchState, runId: string): string[] {
  const own = new Set(s.tasks.filter((t) => t.runId === runId).map((t) => t.id))
  return [...new Set(s.dispatches.flatMap((d) => (own.has(d.taskId) && d.remote?.branch !== undefined ? [d.remote.branch] : [])))]
}

const uniqueEnds = (ends: readonly (End | null)[]): End[] => {
  const out: End[] = []
  for (const e of ends) if (e !== null && !out.some((x) => sameEnd(x, e))) out.push(e)
  return out
}

/** runWorktrees with the Run's Job folder and its Tasks' Dispatches (in state order) already gathered — the Jobs
 *  sidebar fold indexes them once (performance audit M1). */
export function runWorktreesFrom(run: JobRun, jobCwd: string | undefined, dispatches: readonly Dispatch[]): string[] {
  // 프로젝트 폴더는 계획의 것이다. **없을 수도 있는 값으로 다룬다** — 고아 회차(Job 기록이 사라진
  // 것)에 빈 문자열을 쓰면 isSamePath 가 path.resolve('') 로 프로세스의 cwd 를 집어, 엉뚱한 폴더가
  // 이 목록에서 빠진다.
  const out: string[] = []
  for (const d of dispatches) {
    if (d.remote !== undefined) continue
    if (jobCwd !== undefined && isSamePath(d.cwd, jobCwd)) continue
    if (!out.some((p) => isSamePath(p, d.cwd))) out.push(d.cwd)
  }
  // **Run 워크트리는 Dispatch 가 아니라 Run 이 들고 있다.** Dispatch 의 cwd 만 보면 그 폴더가 목록에서
  // 통째로 빠지는 경우가 있다: 동시 실행 2 이상이면 Task 들은 각자 워크트리로 가고, 접합점이 없으면
  // 통합 Task 도 만들어지지 않아 **Run 워크트리에서 도는 워커가 하나도 없다.** 그러면 삭제가 Task
  // 워크트리만 지우고 Run 워크트리를 남기고, 병합도 그 폴더를 보지 못한다 — 사용자가 폴더 삭제를
  // 체크했는데도 목록에 그것이 그대로 남는 것으로 나타난다(그렇게 보고됐고, 로그에서 "만든 것과 지운
  // 것이 매번 어긋난다"로 보였다).
  //
  // 맨 뒤에 붙인다 — 병합은 이 순서로 일어나고, Run 워크트리는 통합 Task 가 Task 브랜치들을 이미
  // 접어 넣은 자리일 수 있어서 마지막에 합치는 것이 가장 싸다(앞의 것들이 그 안에 있으면 "Already up
  // to date" 가 된다).
  //
  // `run.cwd` 와 같으면 넣지 않는다. 명령으로는 만들 수 없는 조합이지만 orchestration.json 은
  // 프로세스보다 오래 살고 손으로 고쳐진다 — 그 값이 프로젝트 폴더면 이 목록이 곧 "지울 폴더" 이므로
  // 사용자의 프로젝트를 지우라는 뜻이 된다(removeWorktree 의 위험 경로 검사가 막기는 하지만, 막히는
  // 것에 기대는 것과 애초에 넘기지 않는 것은 다르다).
  if (run.worktree !== undefined && (jobCwd === undefined || !isSamePath(run.worktree, jobCwd))) {
    if (!out.some((p) => isSamePath(p, run.worktree as string))) out.push(run.worktree)
  }
  return out
}

/** Every folder a Run or an attempt is remembered by, of every Job. An attempt is tied to its work by the folder's path
 *  alone, long after the folder was merged and removed, so a new worktree never takes one of these names
 *  (worktrees/create.ts `taken`): the work in it would be merged, started from and deleted as that attempt's. */
export function rememberedFolders(s: OrchState): string[] {
  return [
    ...s.runs.flatMap((r) => (r.worktree !== undefined ? [r.worktree] : [])),
    ...s.dispatches.flatMap((d) => (d.remote === undefined ? [d.cwd] : []))
  ]
}

/** 이 Task 를 띄우기 전에 이 Run 의 뿌리로 합쳐야 하는 워크트리들. 비어 있으면 그대로 띄운다.
 *
 *  **같은 워크트리는 하나로 합친다.** 한 Task 에 Dispatch 가 둘일 수 있다(재시도, 그리고 구현자가
 *  일한 트리에서 도는 검토 Dispatch) — 같은 폴더를 두 번 병합하는 것은 두 번째가 "Already up to
 *  date" 로 끝나므로 해롭지는 않지만, 통합 Task 의 spec 에 같은 줄이 두 번 실리면 그것을 읽는
 *  에이전트가 무엇이 다른지 찾느라 시간을 쓴다. 중복 판정은 Set 이 아니라 isSamePath 로 한다 —
 *  대소문자만 다른 두 값이 다른 것으로 남으면 애초에 이 함수가 막으려던 헛 병합이 그대로 생긴다.
 *  돌려주는 문자열은 처음 만난 쪽의 원래 값이다(정규화한 값을 주면 실제로 존재하지 않는 대소문자의
 *  경로를 git 에 넘기게 된다). */
export function pendingMerges(s: OrchState, taskId: string): End[] {
  return uniqueEnds(worktreeDeps(s, taskId).map((w) => w.end))
}

/** What holds the work Task `taskId` is built on, for the start that has to have it (exec/startCommit.ts): those of
 *  every Task it depends on, near and far, of the integration Task that merged them once it is completed, and of its own
 *  earlier revisions. An attempt counts once it ended, whatever its outcome, as for a merge (worktreeDeps above says why).
 *
 *  Near and far, unlike pendingMerges: a Task that depends on B, which depends on A, starts without A's work wherever B did.
 *  What the start's folder already holds costs nothing here, since git drops it, and so the Run's root is one of them when
 *  work was done in it: a Task placed in another folder starts without that. An integration Task is given none: merging
 *  them is its work. */
export function startEnds(s: OrchState, taskId: string): End[] {
  const task = s.tasks.find((t) => t.id === taskId)
  const run = task && s.runs.find((r) => r.id === task.runId)
  if (!task || !run || isIntegrationTask(task)) return []
  const out: (End | null)[] = []
  const take = (id: string, before = Infinity): void => {
    for (const d of s.dispatches) {
      if (d.taskId !== id || (!d.outcome && !d.endedAt) || (d.revision ?? 1) >= before || overtaken(s, d)) continue
      out.push(endOf(d))
    }
  }
  const walked = new Set([taskId])
  const walk = (t: Task): void => {
    for (const id of t.deps) {
      if (walked.has(id)) continue
      walked.add(id)
      const dep = s.tasks.find((x) => x.id === id)
      if (!dep) continue
      walk(dep)
      take(id)
    }
  }
  walk(task)
  for (const t of s.tasks) if (t.parentId === taskId && t.status === 'completed') take(t.id)
  take(taskId, revisionOf(task))
  return uniqueEnds(out)
}

/** 그 워크트리들을 남긴 의존 Task 들의 id. 통합 Task 의 `deps` 가 된다 — 그래프에서 통합 Task 가
 *  무엇을 합치는지 보이게 하는 것이 그 deps 의 유일한 일이다(모두 이미 completed 이므로 준비 판정을
 *  바꾸지는 않는다).
 *
 *  pendingMerges 와 같은 걸음을 두 번 걷지 않고 worktreeDeps 를 함께 쓴다 — 둘이 갈라지면 통합 Task 의
 *  deps 가 그 Task 가 실제로 합칠 워크트리와 어긋나고, 그것은 그래프가 거짓말을 하는 것이다. */
export function worktreeDepsOf(s: OrchState, taskId: string): string[] {
  return [...new Set(worktreeDeps(s, taskId).map((w) => w.taskId))]
}

/** 이 Task 를 기다리게 만든, 이미 있는 통합 Task. 있으면 **새로 만들지 않는다.**
 *
 *  표식은 `parentId` 다. 이것이 없으면 통합 Task 가 무한히 늘어난다: 병합을 기다리는 Task 는 통합
 *  Task 가 생긴 뒤에도 `ready` 로 남고(이미 있는 Task 의 deps 를 고치는 명령은 일부러 없다 — 그
 *  부재가 순환을 구조적으로 불가능하게 만든다), 스케줄러의 `attempted` 는 한 활성화 안에서만
 *  막으므로, 규칙이 없으면 **상태가 바뀔 때마다 통합 Task 가 하나씩 새로 생긴다.**
 *
 *  `deps` 집합을 비교해서 알아내지 않는다 — 기다리는 Task 와 그 형제들은 같은 deps 를 가질 수 있고,
 *  거기서 나온 거짓 양성은 통합 Task 가 **영원히 만들어지지 않는다**는 뜻이 된다(조용한 정지).
 *
 *  `parentId` 는 **이 뜻 하나로만 쓴다.** 앱이 모는 Run 에서는 스케줄러가 통합 Task 를 만들며 적고, 코디네이터가
 *  모는 Run 에서는 `worker-start` 가 START_CONFLICT 로 답할 때 코디네이터가 `task-create --parent` 로 적는다
 *  (command.ts workNotBrought, 오케스트레이션 가이드 §4.2). 다른 뜻으로 쓴 Task 도 여기서는 통합 Task 로 읽힌다 —
 *  그 대가를 받는 이유는 반대 방향의 실패가 훨씬 나쁘기 때문이다: 표식이 없으면 저장 한 번마다 Task 가 하나씩
 *  늘어난다. */
export function integrationTaskFor(s: OrchState, taskId: string): Task | undefined {
  return s.tasks.find((t) => t.parentId === taskId)
}

/** 통합 Task 인가. 통합 Task 자신은 통합 단계를 지나지 않는다.
 *
 *  **이것이 없으면 스케줄러가 통합 Task 를 끝없이 만든다.** 통합 Task 의 deps 는 그 워크트리 Task
 *  들이므로 통합 Task 자신에 대한 `pendingMerges` 도 비어 있지 않다 — 그것을 슬롯으로 집으면 그
 *  Task 를 위한 통합 Task 를 또 만들고, 그 Task 를 위한 것을 또 만든다. `attempted` 는 매번 새로
 *  생기는 id 를 막지 못하므로 한 활성화 안에서 do-while 이 영원히 돈다.
 *
 *  판정은 `integrationTaskFor` 의 뒤집은 짝이다(같은 필드를 본다) — 두 방향이 다른 표식을 보면
 *  갈라진다. */
export function isIntegrationTask(t: Task): boolean {
  return !!t.parentId
}

/** The open Dispatches in folder `cwd`, of any Task and any Run: the one reading of "who works in this folder". An attempt on
 *  another computer works in no folder of this one. Used by
 *  runsWorkingIn below, by taskRepair.ts's folder-in-use refusal, and by an external agent's repair, which waits for its
 *  folder (exec/externalWork.ts folderTakenFor). Each caller asks its own question of this list; none keeps its own copy
 *  of the test. */
export function dispatchesWorkingIn(s: OrchState, cwd: string): Dispatch[] {
  return s.dispatches.filter((d) => !d.outcome && !d.endedAt && d.remote === undefined && isSamePath(d.cwd, cwd))
}

/** 지금 그 폴더에서 일하고 있는 워커들의 Run id.
 *
 *  **이 파일의 폴더 판정은 전부 여기서 나온다.** 부르는 쪽의 질문이 셋인데 답의 재료는 하나다:
 *  - 앱이 병합해도 되는가 → 비었는가 (workingInRunRoot, 아래)
 *  - 이 폴더에 이미 누가 있는가 → 비었는가 (새 Run 을 만들 때 — 그 Run 은 아직 없으므로 Run 별로
 *    물을 수 없다)
 *  - 이 Run 이 남과 나눠 쓰는가 → 내가 들어 있고 크기가 2 이상인가
 *  셋을 각각 순회로 쓰면 "무엇을 세는가"가 세 벌이 되고, 그중 하나만 고쳐지는 날 화면과 병합
 *  판정이 서로 다른 말을 한다.
 *
 *  **Run 이 아니라 폴더로 센다.** 두 Run 이 같은 cwd 를 가질 수 있고(사이드바로 만든 Run 은 cwd 가
 *  프로젝트 루트로 정규화된다), 그때 위험한 것은 같은 폴더에서 도는 워커이지 같은 Run 에 속한
 *  워커가 아니다.
 *
 *  Task 를 찾지 못한 Dispatch 는 세지 않는다 — 어느 Run 것인지 말할 수 없는 것을 어느 Run 의
 *  것으로도 세면 안 된다. */
export function runsWorkingIn(s: OrchState, cwd: string): Set<string> {
  const runIds = new Set<string>()
  // The first Task under each id, as a search would find it, built once rather than searched per Dispatch (M1)
  let runOfTask: Map<string, string | undefined> | null = null
  for (const d of dispatchesWorkingIn(s, cwd)) {
    if (runOfTask === null) {
      runOfTask = new Map()
      for (const t of s.tasks) if (!runOfTask.has(t.id)) runOfTask.set(t.id, t.runId)
    }
    const runId = runOfTask.get(d.taskId)
    if (runId !== undefined) runIds.add(runId)
  }
  return runIds
}

/** 지금 이 Run 이 일하는 뿌리에서 일하고 있는 워커가 있는가. 있으면 **앱은 병합하지 않는다.**
 *
 *  병합은 작업 트리를 바꾼다. 워커가 그 폴더에서 파일을 읽고 고치는 중에 앱이 그 아래에서 파일을
 *  갈아치우면, 그 워커는 자기가 읽은 것과 다른 트리에 편집을 얹는다 — 그 실패는 조용하고 되짚기
 *  어렵다. 합치는 자리가 곧 그 뿌리이므로(core/orchestration/exec/dispatchLoop.ts 의 배치), 이것이 막는 것은 "통합 에이전트가
 *  합치는 중에 앱이 다른 접합점을 합치는" 경우이고 순차 Run 에서는 "앞 Task 가 아직 그 폴더에서
 *  도는데 다음 Task 를 위한 병합을 시작하는" 경우다.
 *
 *  **이름이 `workingInProjectFolder` 였다.** 묻는 자리가 프로젝트 폴더에서 Run 뿌리로 옮겨갔고,
 *  Run 이 워크트리를 갖게 된 뒤 프로젝트 폴더를 묻는 물음은 언제나 false 다 — 이름을 그대로 두면
 *  다음에 읽는 사람이 항상 false 인 판정으로 읽는다. */
export function workingInRunRoot(s: OrchState, runId: string): boolean {
  const run = s.runs.find((r) => r.id === runId)
  if (!run) return false
  return runsWorkingIn(s, runRootOf(run, jobOf(s, run))).size > 0
}

/** 통합 Task 의 spec 본문. **영어다** — 이것을 읽는 것은 사람이 아니라 에이전트이고, 같은 이유로
 *  buildSpecFile 의 보고·커밋 의무도 영어다. (제목은 그래프에 뜨는 사람의 것이라 한국어이고, 둘 다
 *  i18n 카탈로그에 넣지 않는다 — 그 카탈로그는 렌더러의 문구를 위한 것이고 이 글은 main 에서
 *  조립된다.)
 *
 *  판정과 같은 파일에 두는 이유: 이 글이 나열하는 워크트리는 정확히 `pendingMerges` 가 돌려준 것들
 *  이어야 한다. 두 곳에 나누어 두면 한쪽만 고쳐졌을 때 에이전트가 합치라고 받은 목록과 앱이 합쳤다고
 *  믿는 목록이 갈라진다. 순수 함수이므로 이 파일의 경계(git 도 fs 도 만지지 않는다)는 그대로다. */
export function buildIntegrationSpec(a: {
  /** 병합이 일어나야 하는 폴더 — Run 이 일하는 뿌리다. 통합 Task 는 여기서 돈다.
   *
   *  **프로젝트 폴더가 아니다.** Run 이 자기 워크트리를 가지면 합칠 자리도 그 워크트리이고, 이 문장이
   *  프로젝트 폴더를 가리키면 에이전트는 자기가 서 있지도 않은 폴더에서 합치라는 말을 듣는다 — 그리고
   *  buildSpecFile 이 붙이는 커밋 의무("이 워크트리에 커밋하라")와 정면으로 부딪힌다. */
  mergeInto: string
  /** 앱이 스스로 합치지 않고 멈춘 이유. 영어로 온다(git 의 말이 그대로 실릴 수 있다) */
  reason: string
  /** 합칠 워크트리들. branch 가 null 이면 앱이 그 폴더의 브랜치를 알아내지 못했다는 뜻이다. path 가 없으면 폴더 없이
   *  브랜치만 있는 일이다(다른 컴퓨터에서 돌아온 결과): 사람이 그 브랜치를 지웠을 수도 있어 커밋으로 합친다. */
  worktrees: { path?: string; branch: string | null; commit?: string }[]
}): string {
  const steps = a.worktrees
    .map((w, i) =>
      w.path === undefined
        ? `${i + 1}. git merge --no-edit ${w.commit}\n` +
          `   (the work of the branch ${w.branch}; no worktree has it checked out)`
        : w.branch
        ? `${i + 1}. git merge --no-edit refs/heads/${w.branch}\n` +
          `   (that branch is checked out in the worktree at ${w.path})`
        : `${i + 1}. The app could not work out which branch belongs to the worktree at ${w.path}.\n` +
          '   Find it with `git worktree list` and merge it the same way.'
    )
    .join('\n')

  return `Several tasks in this run finished their work in separate git worktrees, each on its own
branch. Their commits have to come back into one folder before the next task can start — the folder
named below. The app does that merge itself when it can — this time it stopped and handed it to you.

Why the app stopped: ${a.reason}

The repository is at ${a.mergeInto} and that is your working directory. The branch it is on right now is
the merge target: do not switch branches and do not create a new one.

Merge these, in this order:

${steps}

When a merge conflicts, resolve it so that **both sides' work survives** — every one of these
branches is a finished task, so dropping one silently throws that task's result away. Then finish the
merge:

  git add <the files you resolved>
  git commit --no-edit

Four rules make the rest of the run work:

- Never leave a merge undone. Do not \`git merge --abort\` and move on, and never \`git reset --hard\`.
  The app cannot tell "merged" from "gave up": the next task runs against whatever this folder
  contains, so an abandoned merge silently ships the wrong tree. If a branch truly cannot be merged,
  report a failure naming it instead.
- Leave the working tree clean. \`git status --porcelain\` must print nothing when you are done — the
  app refuses to merge on top of uncommitted changes, so anything left behind stops the whole run
  and calls a human.
- Do not delete or move the worktrees or their branches. The app owns their lifecycle.
- Do not redo any of the tasks' work, and do not improve the code you are merging. This task is the
  merge and nothing else.
`
}
