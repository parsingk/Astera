import { describe, it, expect } from 'vitest'
import { runningCount, isStoppedWorker, runningRunCount, runIsRunning, outcomeOfTasks, holdsAgentProfile, runEndOf } from './running'
import { snapshotFor } from './view'
import { createJob, createTask, emptyState, openDispatch, startJobRun, applyWorkerDone } from './state'
import type { OrchState } from './state'
import type { Dispatch, JobRun, Task } from './types'
import { stateFromLegacy } from './legacyState'
import type { LegacyRun } from './legacy'
import { absPath } from '../testPaths'

// 이 테스트는 JobTask 를 손으로 짓지 않고 **실제 투영(snapshotFor)을 거쳐** 만든다. 세는 규칙이
// 틀렸던 원인이 바로 "상태와 열린 Dispatch 가 어긋난다"는 것이었으므로, 그 어긋남을 만드는 유일한
// 자리(OrchState)에서 출발해야 재현이 된다. JobTask 를 직접 지으면 그 어긋남 자체를 테스트가
// 가정해 버려서, 투영이 바뀌는 날 조용히 통과한다.
const PROJ = absPath('proj')
const run = (id: string): LegacyRun => ({
  id,
  objective: `objective ${id}`,
  cwd: PROJ,
  createdAt: '2026-08-20T00:00:00.000Z'
})
const task = (id: string, status: Task['status']): Task => ({
  id,
  runId: 'r1',
  title: `task ${id}`,
  spec: '',
  deps: [],
  status,
  consecutiveFailures: 0,
  createdAt: '2026-08-20T00:00:00.000Z',
  updatedAt: '2026-08-20T00:00:00.000Z'
})
// GitHub lifecycle G5c (design §3.5): `runs reconverge` adds a lifecycle Task beside a terminal one. The Run's outcome
// reads only the latest — an earlier failed one, superseded, must not fail a Run whose new carrying passed.
describe('outcomeOfTasks with a reconverged lifecycle Task', () => {
  // A failed Task is terminal only at the failure limit (isTerminal); these are, so the outcome is decided
  const done = (t: Task): Task => (t.status === 'failed' ? { ...t, consecutiveFailures: 3 } : t)
  const life = (id: string, status: Task['status'], createdAt: string): Task => done({ ...task(id, status), kind: 'lifecycle', createdAt })
  const T1 = '2026-08-20T01:00:00.000Z'
  const T2 = '2026-08-20T02:00:00.000Z'

  it('reads the latest lifecycle Task, not an earlier one', () => {
    expect(outcomeOfTasks([task('a', 'completed'), life('l1', 'failed', T1), life('l2', 'completed', T2)])).toBe('completed')
    expect(outcomeOfTasks([task('a', 'completed'), life('l1', 'completed', T1), life('l2', 'failed', T2)])).toBe('failed')
    expect(outcomeOfTasks([task('a', 'completed'), life('l1', 'completed', T1), life('l2', 'ready', T2)])).toBe('running')
  })

  it('still fails a Run on a failed ordinary Task', () => {
    expect(outcomeOfTasks([done(task('a', 'failed')), life('l1', 'failed', T1), life('l2', 'completed', T2)])).toBe('failed')
  })
})

/** 열린 Dispatch — outcome 도 endedAt 도 없다. 이것만이 "지금 워커가 붙어 있다"를 말한다 */
const open = (id: string, taskId: string): Dispatch => ({
  id,
  taskId,
  sessionId: `sess-${id}`,
  startedAt: '2026-08-20T01:00:00.000Z',
  provider: 'claude',
  accountId: 'acc',
  cwd: PROJ,
  specPath: '',
  workerState: 'ready',
  retained: false
})
/** worker-stop 이 남기는 모양 — 세션을 닫고 workerState·endedAt 만 적는다. **outcome 은 없다**:
 *  Task 를 일부러 건드리지 않으므로(server.ts 의 worker-stop) 결과도 정해지지 않았다 */
const stopped = (d: Dispatch): Dispatch => ({
  ...d,
  workerState: 'stopped',
  endedAt: '2026-08-20T02:00:00.000Z'
})

/** 상태를 투영까지 돌려 그 Run 의 JobTask 들을 얻는다 */
const countOf = (tasks: Task[], dispatches: Dispatch[]): number => {
  const s: OrchState = stateFromLegacy({ runs: [run('r1')], tasks, dispatches })
  return runningCount(snapshotFor(s, PROJ, () => true, [], () => null, () => true).runs[0].tasks)
}

/** 상태를 투영까지 돌려 그 Run 의 JobTask 하나를 얻는다 */
const taskOf = (tasks: Task[], dispatches: Dispatch[], id: string) => {
  const s: OrchState = stateFromLegacy({ runs: [run('r1')], tasks, dispatches })
  const t = snapshotFor(s, PROJ, () => true, [], () => null, () => true).runs[0].tasks.find((x) => x.id === id)
  if (!t) throw new Error(`no such task in snapshot: ${id}`)
  return t
}

describe('runningCount', () => {
  it('열린 Dispatch 가 붙은 dispatched Task 를 센다', () => {
    const ts = [task('t1', 'dispatched'), task('t2', 'dispatched')]
    expect(countOf(ts, [open('d1', 't1'), open('d2', 't2')])).toBe(2)
  })

  // 재현: F11 시나리오 A-1. 워커 넷을 띄우고 하나를 worker-stop 하면 셋이어야 한다.
  // worker-stop 은 Dispatch 만 닫고 Task 는 dispatched 로 남기므로, 상태로 세면 넷이 그대로 나온다
  it('worker-stop 으로 Dispatch 가 닫힌 Task 는 세지 않는다', () => {
    const ts = ['t1', 't2', 't3', 't4'].map((id) => task(id, 'dispatched'))
    const ds = ['t1', 't2', 't3', 't4'].map((id, i) => open(`d${i + 1}`, id))
    expect(countOf(ts, [...ds.slice(0, 3), stopped(ds[3])])).toBe(3)
  })

  // 재현: A-3. 넷을 다 끄면 0 이어야 한다 — 상태로 세면 줄 하나 없이 `+4` 가 선다
  it('워커를 다 끄면 0 이다 — 상태가 dispatched 로 남아 있어도', () => {
    const ts = ['t1', 't2', 't3', 't4'].map((id) => task(id, 'dispatched'))
    const ds = ['t1', 't2', 't3', 't4'].map((id, i) => stopped(open(`d${i + 1}`, id)))
    expect(countOf(ts, ds)).toBe(0)
  })

  // 검증은 앱이 돌린다(ipc.ts 의 validator) — 세션이 아예 없으므로 열린 Dispatch 로만 세면
  // 검증만 남은 Run 이 화면에서 사라진다. 이것이 이 규칙을 상태로 쓸 수밖에 없던 이유였다
  it('validating 은 열린 Dispatch 가 없어도 센다', () => {
    const ts = [task('t1', 'validating')]
    expect(countOf(ts, [{ ...open('d1', 't1'), outcome: 'succeeded', endedAt: '2026-08-20T02:00:00.000Z' }])).toBe(1)
  })

  // reviewing 은 상태가 먼저 바뀌고 검토 세션이 async 로 뒤따라 뜬다(ipc.ts 의 void startReview).
  // 그 틈에 0 으로 떨어지면 검토가 시작될 때마다 숫자가 깜빡인다
  it('reviewing 은 검토 세션이 아직 안 떴어도 센다', () => {
    const ts = [task('t1', 'reviewing')]
    expect(countOf(ts, [{ ...open('d1', 't1'), outcome: 'succeeded', endedAt: '2026-08-20T02:00:00.000Z' }])).toBe(1)
  })

  it('끝난 것·막힌 것·시작 전인 것은 세지 않는다', () => {
    const ts = [
      task('t1', 'completed'),
      task('t2', 'failed'),
      task('t3', 'blocked'),
      task('t4', 'ready'),
      task('t5', 'pending')
    ]
    expect(countOf(ts, [])).toBe(0)
  })
})


describe('isStoppedWorker', () => {
  // 글리프의 문구와 회전이 이것을 묻는다 — worker-stop 은 killSession 으로 세션을 정말 죽이므로
  // (coordinator.ts 의 releaseWorker) "워커가 일하는 중"도, 도는 모양도 그 뒤로는 거짓이다
  it('worker-stop 으로 Dispatch 가 닫힌 dispatched Task 가 그것이다', () => {
    const ts = [task('t1', 'dispatched')]
    expect(isStoppedWorker(taskOf(ts, [stopped(open('d1', 't1'))], 't1'))).toBe(true)
  })

  it('워커가 살아 있으면 아니다', () => {
    const ts = [task('t1', 'dispatched')]
    expect(isStoppedWorker(taskOf(ts, [open('d1', 't1')], 't1'))).toBe(false)
  })

  // 한 번도 뜬 적 없는 Task 도 dispatched 가 아니므로 여기 걸리지 않는다 — 걸리면 시작 전인 노드가
  // "워커가 멈췄다"를 달게 된다
  it('아직 뜬 적 없는 Task 는 아니다', () => {
    expect(isStoppedWorker(taskOf([task('t1', 'ready')], [], 't1'))).toBe(false)
  })

  // 끝난 Task 의 Dispatch 도 닫혀 있다. 상태로 먼저 걸러야 completed 노드가 멈춘 워커로 읽히지 않는다
  it('끝난 Task 는 Dispatch 가 닫혀 있어도 아니다', () => {
    const ts = [task('t1', 'completed')]
    const d = { ...open('d1', 't1'), outcome: 'succeeded' as const, endedAt: '2026-08-20T02:00:00.000Z' }
    expect(isStoppedWorker(taskOf(ts, [d], 't1'))).toBe(false)
  })
})


// === ruling F57 — `astera host stop` 이 거절할 때 세는 값 ===
//
// 같은 규칙을 상태 원본에서 답한다. 화면이 "도는 중" 이라고 적은 회차를 Host 가 멈춰도 되는 것으로
// 읽으면 안 되므로, 아래 셋은 위 runningCount 의 갈래를 그대로 따라간다.
describe('runningRunCount', () => {
  const stateOf = (tasks: Task[], dispatches: Dispatch[]): OrchState =>
    stateFromLegacy({ runs: [run('r1')], tasks, dispatches })

  it('워커가 붙어 있는 회차를 센다', () => {
    const d = open('d1', 't1')
    expect(runningRunCount(stateOf([task('t1', 'dispatched')], [d]))).toBe(1)
  })

  // worker-stop 은 세션을 죽이고 Task 는 그대로 둔다 — 상태만 보면 영원히 "도는 중" 이고, 그러면
  // 다 꺼 놓은 회차 하나가 host stop 을 영영 거절한다.
  it('워커를 멈춘 회차는 세지 않는다', () => {
    const d = stopped(open('d1', 't1'))
    expect(runningRunCount(stateOf([task('t1', 'dispatched')], [d]))).toBe(0)
  })

  // 검증·검토는 앱이 세션 없이 도는 일이다 — Dispatch 로만 세면 이 둘이 사라진다.
  it('검증·검토는 세션이 없어도 센다', () => {
    expect(runningRunCount(stateOf([task('t1', 'validating')], []))).toBe(1)
    expect(runningRunCount(stateOf([task('t1', 'reviewing')], []))).toBe(1)
  })

  it('아직 시작하지 않은 계획은 세지 않는다', () => {
    expect(runningRunCount(stateOf([task('t1', 'pending'), task('t2', 'ready')], []))).toBe(0)
  })

  it('끝난 회차는 세지 않는다', () => {
    expect(runningRunCount(stateOf([task('t1', 'completed'), task('t2', 'failed')], []))).toBe(0)
  })

  // 한 회차에 도는 Task 가 둘이어도 회차는 하나다 — 문장이 세는 것은 Job 이다.
  it('한 회차는 한 번만 센다', () => {
    const ds = [open('d1', 't1'), open('d2', 't2')]
    expect(runningRunCount(stateOf([task('t1', 'dispatched'), task('t2', 'dispatched')], ds))).toBe(1)
  })
})

// e2e 2026-10-01 second run: `astera status` said runsRunning: 0 while the Run's coordinator was at
// work and no worker had started yet. A Run whose coordinator is attached and has work left counts.
describe('runningRunCount with a coordinator', () => {
  const withCoordinator = (tasks: Task[], patch: Partial<OrchState['runs'][number]> = {}): OrchState => {
    const s = stateFromLegacy({ runs: [run('r1')], tasks, dispatches: [] })
    return { ...s, runs: s.runs.map((r) => ({ ...r, coordinatorSessionId: 'coord-1', ...patch })) }
  }

  it('counts a Run whose coordinator is attached, with no Task yet', () => {
    expect(runningRunCount(withCoordinator([]))).toBe(1)
  })

  it('counts a Run whose coordinator is attached and has Tasks still to start', () => {
    expect(runningRunCount(withCoordinator([task('t1', 'pending'), task('t2', 'ready')]))).toBe(1)
  })

  it('does not count a paused Run, nor a finished one, whose coordinator is still attached', () => {
    expect(runningRunCount(withCoordinator([], { paused: true }))).toBe(0)
    expect(runningRunCount(withCoordinator([task('t1', 'completed')]))).toBe(0)
  })
})

// Agent Profiles design §4: a profile is not deleted while unfinished work holds it
describe('holdsAgentProfile', () => {
  const T0 = '2026-10-22T00:00:00.000Z'
  const ok = <T>(r: { ok: true; state: OrchState; value: T } | { ok: false; error: string }): { state: OrchState; value: T } => {
    if (!r.ok) throw new Error(r.error)
    return r
  }

  it('a Job that has not run yet, a scheduled one, and a running one hold it; a finished one does not', () => {
    const job = ok(createJob(emptyState(), { objective: 'o', cwd: PROJ, agentProfileId: 'ap_1' }, T0))
    expect(holdsAgentProfile(job.state, 'ap_1')).toBe(true)
    expect(holdsAgentProfile(job.state, 'ap_2')).toBe(false)
    const sched = ok(createJob(emptyState(), { objective: 'o', cwd: PROJ, agentProfileId: 'ap_1', schedule: { kind: 'daily', time: '09:00' } }, T0))
    expect(holdsAgentProfile(sched.state, 'ap_1')).toBe(true)
    // Its one Run, with one Task of no profile, finished
    const run = ok(startJobRun(job.state, job.value.id, T0))
    const t = ok(createTask(run.state, { runId: run.value.id, title: 't', spec: 's', deps: [], accountIds: ['acc1'] }, T0))
    expect(holdsAgentProfile(t.state, 'ap_1')).toBe(true)
    const d = ok(openDispatch(t.state, { taskId: t.value.id, provider: 'claude', accountId: 'acc1', sessionId: 's1', cwd: PROJ, specPath: '' }, T0))
    const done = ok(applyWorkerDone(d.state, { taskId: t.value.id, dispatchId: d.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, T0))
    expect(holdsAgentProfile(done.state, 'ap_1')).toBe(false)
  })

  it('an unfinished Task holds it, and so does an open Dispatch; a finished Task and a closed Dispatch do not', () => {
    const job = ok(createJob(emptyState(), { objective: 'o', cwd: PROJ }, T0))
    const run = ok(startJobRun(job.state, job.value.id, T0))
    const t = ok(createTask(run.state, { runId: run.value.id, title: 't', spec: 's', deps: [], accountIds: ['acc1'], agentProfileId: 'ap_1' }, T0))
    expect(holdsAgentProfile(t.state, 'ap_1')).toBe(true)
    const d = ok(openDispatch(t.state, { taskId: t.value.id, provider: 'claude', accountId: 'acc1', sessionId: 's1', cwd: PROJ, specPath: '' }, T0))
    // The Task alone, with its profile taken off, still leaves the open Dispatch holding it
    const dispatchOnly: OrchState = { ...d.state, tasks: d.state.tasks.map((x) => ({ ...x, agentProfileId: undefined })) }
    expect(holdsAgentProfile(dispatchOnly, 'ap_1')).toBe(true)
    const done = ok(applyWorkerDone(d.state, { taskId: t.value.id, dispatchId: d.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, T0))
    expect(holdsAgentProfile(done.state, 'ap_1')).toBe(false)
  })
})

// Fix round 1, Minor 5: a Run's stamp is read only when it is a time; anything else a hand left there falls back to its
// Tasks' last change
describe('runEndOf', () => {
  const stateWith = (endedAt: unknown): { s: OrchState; run: JobRun } => {
    const run = { id: 'r1', jobId: 'j1', ordinal: 1, createdAt: '2026-10-23T00:00:00.000Z', ...(endedAt !== undefined ? { endedAt } : {}) } as JobRun
    const task = { id: 't1', runId: 'r1', status: 'completed', consecutiveFailures: 0, updatedAt: '2026-10-23T01:00:00.000Z' } as Task
    return { s: { ...emptyState(), runs: [run], tasks: [task] }, run }
  }
  it('takes the stamp when it is a time, and the Tasks’ last change for none or anything else', () => {
    const last = Date.parse('2026-10-23T01:00:00.000Z')
    const stamped = stateWith('2026-10-23T00:30:00.000Z')
    expect(runEndOf(stamped.s, stamped.run)).toBe(Date.parse('2026-10-23T00:30:00.000Z'))
    for (const v of [undefined, 'soon', 12345]) {
      const x = stateWith(v)
      expect(runEndOf(x.s, x.run)).toBe(last)
    }
  })
})

// A Runtime's overview lists the runs that `runningRunCount` counts, one row each, so the two must be one rule.
describe('runIsRunning', () => {
  const stateOf = (tasks: Task[], dispatches: Dispatch[], patch: Record<string, unknown> = {}): OrchState => {
    const s = stateFromLegacy({ runs: [run('r1')], tasks, dispatches })
    return { ...s, runs: s.runs.map((r) => ({ ...r, ...patch })) }
  }
  const only = (s: OrchState): boolean => runIsRunning(s, s.runs[0])

  it('a run with an open dispatch is running, and one whose worker was stopped is not', () => {
    expect(only(stateOf([task('t1', 'dispatched')], [open('d1', 't1')]))).toBe(true)
    expect(only(stateOf([task('t1', 'dispatched')], [stopped(open('d1', 't1'))]))).toBe(false)
  })

  it('a run with its coordinator attached and work left is running, and not once it is paused', () => {
    expect(only(stateOf([task('t1', 'pending')], [], { coordinatorSessionId: 'coord-1' }))).toBe(true)
    expect(only(stateOf([task('t1', 'pending')], [], { coordinatorSessionId: 'coord-1', paused: true }))).toBe(false)
  })

  it('a plan that has not started is not running', () => {
    expect(only(stateOf([task('t1', 'pending'), task('t2', 'ready')], []))).toBe(false)
  })

  it('the count is the number of runs it says are running', () => {
    for (const s of [
      stateOf([task('t1', 'dispatched')], [open('d1', 't1')]),
      stateOf([task('t1', 'validating')], []),
      stateOf([task('t1', 'completed')], []),
      stateOf([task('t1', 'pending')], [], { coordinatorSessionId: 'coord-1' })
    ])
      expect(runningRunCount(s)).toBe(s.runs.filter((r) => runIsRunning(s, r)).length)
  })
})
