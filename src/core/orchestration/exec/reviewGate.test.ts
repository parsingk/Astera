import { describe, it, expect, vi } from 'vitest'
import { createReviewGate } from './reviewGate'
import { observeStopEnd } from '../cancelTask'
import { emptyState, type OrchState } from '../state'
import type { Dispatch, Task } from '../types'

const NOW = '2026-09-22T10:00:00.000Z'

const task = (over: Partial<Task> & Pick<Task, 'id' | 'status'>): Task => ({
  runId: 'run_1',
  jobId: 'job_1',
  title: 't',
  spec: 's',
  deps: [],
  consecutiveFailures: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...over
})

const dispatch = (over: Partial<Dispatch> & Pick<Dispatch, 'id' | 'taskId'>): Dispatch => ({
  provider: 'codex',
  accountId: 'acc1',
  sessionId: `sess_${over.id}`,
  cwd: 'D:/wt',
  specPath: 'D:/p/orch/specs/s.md',
  startedAt: NOW,
  workerState: 'ready',
  retained: false,
  ...over
})

/** 검토가 이미 돌고 있는 Task 하나 — reviewing 이고, 그 검토의 Dispatch 가 열려 있다. */
const reviewUnderWay = (): OrchState => ({
  ...emptyState(),
  jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW }],
  runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: NOW }],
  tasks: [task({ id: 'tsk_1', status: 'reviewing' })],
  dispatches: [
    dispatch({ id: 'dsp_impl', taskId: 'tsk_1', endedAt: NOW, outcome: 'succeeded' }),
    dispatch({ id: 'dsp_rev', taskId: 'tsk_1', review: true })
  ]
})

const rig = (
  initial: OrchState,
  externalLive?: (id: string) => boolean
): {
  gate: ReturnType<typeof createReviewGate>
  state: () => OrchState
  log: ReturnType<typeof vi.fn>
} => {
  let state = initial
  const log = vi.fn()
  const gate = createReviewGate({
    getState: () => state,
    setState: async (next) => {
      state = next
    },
    now: () => NOW,
    lang: () => 'en',
    log,
    ...(externalLive ? { externalLive } : {})
  })
  return { gate, state: () => state, log }
}

describe('createReviewGate', () => {
  // **이것이 F37 이 고치라고 한 결함이다.** 두 번째 시도가 받는 `dispatch already open` 은 실패가
  // 아니라 경합이고, 그것을 Gate 로 보내면 지금 돌고 있는 검토의 Dispatch 가 지워지고 Task 가
  // 막힌다 — 두 번째가 첫 번째를 무너뜨린다.
  it('이미 열린 검토 Dispatch 가 있다는 거절은 그 검토를 그대로 둔다', async () => {
    const r = rig(reviewUnderWay())
    await r.gate.onOpenRefused({ taskId: 'tsk_1', error: 'dispatch already open: dsp_rev' })
    const rev = r.state().dispatches.find((d) => d.id === 'dsp_rev')
    expect(rev, '돌고 있는 검토의 Dispatch 가 지워졌다').toBeDefined()
    expect(rev?.endedAt).toBeUndefined()
    expect(r.state().tasks[0].status).toBe('reviewing')
    expect(r.state().gates).toHaveLength(0)
  })

  // 나머지 거절은 그대로 사람에게 간다 — 아무것도 돌고 있지 않고, 다음에 무엇을 할지는 사람이 정한다.
  it('그 밖의 거절은 여전히 Gate 로 간다', async () => {
    const r = rig(reviewUnderWay())
    await r.gate.onOpenRefused({ taskId: 'tsk_1', error: 'task is not reviewing: blocked' })
    expect(r.state().tasks[0].status).toBe('blocked')
    expect(r.state().gates).toHaveLength(1)
    expect(r.state().gates[0].question).toContain('task is not reviewing')
  })

  // 같은 머리말을 흉내 낸 다른 문장에 걸리지 않는다 — 판정은 openReviewDispatch 가 내는 그 모양이다.
  it('머리말만 닮은 문장은 경합으로 읽지 않는다', async () => {
    const r = rig(reviewUnderWay())
    await r.gate.onOpenRefused({
      taskId: 'tsk_1',
      error: 'sessionId already in use by an open dispatch: dsp_rev'
    })
    expect(r.state().tasks[0].status).toBe('blocked')
  })

  it('Gate 는 이 Task 의 열린 검토 Dispatch 를 먼저 지운다', async () => {
    const r = rig(reviewUnderWay())
    await r.gate.gate({ taskId: 'tsk_1', reason: 'no logged-in account' })
    expect(r.state().dispatches.map((d) => d.id)).toEqual(['dsp_impl'])
    expect(r.state().tasks[0].status).toBe('blocked')
  })

  // 전이가 막히면 그 사실만 남기고 아무것도 바꾸지 않는다 — 옛 gate() 의 갈래 그대로다.
  it('막을 수 없는 Task 는 로그만 남긴다', async () => {
    const s = reviewUnderWay()
    const r = rig({ ...s, tasks: [task({ id: 'tsk_1', status: 'completed' })] })
    await r.gate.gate({ taskId: 'tsk_1', reason: 'no logged-in account' })
    expect(r.state().gates).toHaveLength(0)
    expect(r.log.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/could not block task=tsk_1/)
  })

  // ruling F63 — 검토자는 세션이므로, 세션을 띄우는 다른 두 자리와 같은 회차 게이트를 묻는다.
  describe('refuseIfRunGated', () => {
    const paused = (over: Partial<OrchState>): OrchState => ({ ...reviewUnderWay(), ...over })

    it('세워 둔 회차의 Task 는 거절하고 Gate 를 연다 — 사람이 볼 자리에 이유를 남긴다', async () => {
      const s = reviewUnderWay()
      const r = rig(paused({ runs: [{ ...s.runs[0], paused: true }] }))
      expect(await r.gate.refuseIfRunGated({ taskId: 'tsk_1' })).toBe(true)
      expect(r.state().tasks[0].status).toBe('blocked')
      expect(r.state().gates).toHaveLength(1)
      expect(r.state().gates[0].question).toMatch(/paused/)
      // Nothing about a schedule template: a Task with a Run is never one (R1).
      expect(r.state().gates[0].question).not.toMatch(/template/)
    })

    it('세운 것이 계획 쪽이어도 같다', async () => {
      const s = reviewUnderWay()
      const r = rig(paused({ jobs: [{ ...s.jobs[0], paused: true }] }))
      expect(await r.gate.refuseIfRunGated({ taskId: 'tsk_1' })).toBe(true)
      expect(r.state().tasks[0].status).toBe('blocked')
    })

    // R1 (F65): a Run of a scheduled Job is what a fire made, and it runs like any other Run. Only the
    // definition is held back, and its Tasks have no Run (the case below).
    it('예약 Job 의 회차(발화가 만든 회차)의 Task 는 거절하지 않는다', async () => {
      const s = reviewUnderWay()
      const before = paused({ jobs: [{ ...s.jobs[0], schedule: { kind: 'interval', minutes: 30 } }] })
      const r = rig(before)
      expect(await r.gate.refuseIfRunGated({ taskId: 'tsk_1' })).toBe(false)
      expect(r.state()).toBe(before)
    })

    it('아직 시작하지 않은 계획의 Task 도 거절한다', async () => {
      const s = reviewUnderWay()
      const r = rig(paused({ jobs: [{ ...s.jobs[0], pendingStart: true }] }))
      expect(await r.gate.refuseIfRunGated({ taskId: 'tsk_1' })).toBe(true)
    })

    // orchestration.json 은 프로세스보다 오래 살고 손으로 고쳐진다 — 주인을 모르는 Task 에 검토자를
    // 띄우는 것은 아무도 책임지지 않는 지출이다.
    it('회차를 찾을 수 없는 Task 도 거절한다', async () => {
      const r = rig(paused({ runs: [] }))
      expect(await r.gate.refuseIfRunGated({ taskId: 'tsk_1' })).toBe(true)
      expect(r.state().tasks[0].status).toBe('blocked')
    })

    // **거절하지 않을 때는 아무것도 건드리지 않는다** — 돌고 있는 검토의 Dispatch 를 포함해서다.
    it('멀쩡한 회차면 거짓을 답하고 상태를 그대로 둔다', async () => {
      const before = reviewUnderWay()
      const r = rig(before)
      expect(await r.gate.refuseIfRunGated({ taskId: 'tsk_1' })).toBe(false)
      expect(r.state()).toBe(before)
    })

    it('모르는 Task 는 거절하지 않는다 — 판정할 것이 없다', async () => {
      const before = reviewUnderWay()
      const r = rig(before)
      expect(await r.gate.refuseIfRunGated({ taskId: 'tsk_nope' })).toBe(false)
      expect(r.state()).toBe(before)
    })
  })
})

// An external review's failure is keyed by its Dispatch: a stale review's failure must not remove a newer one
describe('createReviewGate.gateDispatch', () => {
  it('gates and removes the open review Dispatch it names', async () => {
    const r = rig(reviewUnderWay())
    expect(await r.gate.gateDispatch({ taskId: 'tsk_1', dispatchId: 'dsp_rev', reason: 'the reviewer died' })).toBe(true)
    expect(r.state().dispatches.map((d) => d.id)).toEqual(['dsp_impl'])
    expect(r.state().tasks[0].status).toBe('blocked')
    expect(r.state().gates[0].question).toContain('the reviewer died')
  })

  it('does nothing and answers false when the Dispatch has ended or is not there', async () => {
    const s = reviewUnderWay()
    const ended = {
      ...s,
      dispatches: s.dispatches.map((d) => (d.id === 'dsp_rev' ? { ...d, endedAt: NOW, outcome: 'succeeded' as const } : d))
    }
    const r1 = rig(ended)
    expect(await r1.gate.gateDispatch({ taskId: 'tsk_1', dispatchId: 'dsp_rev', reason: 'x' })).toBe(false)
    expect(r1.state()).toBe(ended)
    const r2 = rig(s)
    expect(await r2.gate.gateDispatch({ taskId: 'tsk_1', dispatchId: 'dsp_nope', reason: 'x' })).toBe(false)
    expect(r2.state()).toBe(s)
  })

  it('leaves a newer open review Dispatch of the same Task alone when the named one is gone', async () => {
    const s = reviewUnderWay()
    const newer = {
      ...s,
      dispatches: [...s.dispatches.filter((d) => d.id !== 'dsp_rev'), dispatch({ id: 'dsp_rev2', taskId: 'tsk_1', review: true })]
    }
    const r = rig(newer)
    expect(await r.gate.gateDispatch({ taskId: 'tsk_1', dispatchId: 'dsp_rev', reason: 'stale' })).toBe(false)
    expect(r.state()).toBe(newer)
    expect(r.state().dispatches.some((d) => d.id === 'dsp_rev2')).toBe(true)
    expect(r.state().tasks[0].status).toBe('reviewing')
  })
})

// Universal agents Task 14, fix round 3: a review Dispatch is removed, not closed, so the end of a process that may still run
// behind it is kept on its Task (Task.reviewEndsUnseen) until it is seen; a cancel is not confirmed before that
describe('createReviewGate — the end of a removed review', () => {
  const withReview = (over: Partial<Dispatch>): OrchState => {
    const s = reviewUnderWay()
    return { ...s, dispatches: s.dispatches.map((d) => (d.id === 'dsp_rev' ? { ...d, ...over } : d)) }
  }

  it('gateDispatch keeps the end unseen unless the run saw it, and the end seen later drops it', async () => {
    const unseen = rig(reviewUnderWay())
    expect(await unseen.gate.gateDispatch({ taskId: 'tsk_1', dispatchId: 'dsp_rev', reason: 'the reviewer died', endSeen: false })).toBe(true)
    expect(unseen.state().tasks[0].reviewEndsUnseen).toEqual([{ dispatchId: 'dsp_rev' }])
    // What the run's endSeen commits once it sees the exit
    const seenLater = observeStopEnd(unseen.state(), (d) => d.id === 'dsp_rev')!
    expect(seenLater.tasks[0]).not.toHaveProperty('reviewEndsUnseen')
    expect(observeStopEnd(seenLater, (d) => d.id === 'dsp_rev')).toBeNull()
    const seen = rig(reviewUnderWay())
    expect(await seen.gate.gateDispatch({ taskId: 'tsk_1', dispatchId: 'dsp_rev', reason: 'the reviewer died', endSeen: true })).toBe(true)
    expect(seen.state().tasks[0]).not.toHaveProperty('reviewEndsUnseen')
    // The rest is as it was: the Dispatch gone, the Task blocked with the same question
    expect([unseen.state().dispatches, unseen.state().gates.map((g) => g.question)]).toEqual([seen.state().dispatches, seen.state().gates.map((g) => g.question)])
  })

  it('gate keeps the end of a started account review session, until handleExit sees that session end', async () => {
    const r = rig(reviewUnderWay())
    await r.gate.gate({ taskId: 'tsk_1', reason: 'x' })
    expect(r.state().dispatches.map((d) => d.id)).toEqual(['dsp_impl'])
    expect(r.state().tasks[0]).toMatchObject({ status: 'blocked', reviewEndsUnseen: [{ dispatchId: 'dsp_rev', sessionId: 'sess_dsp_rev' }] })
    // What handleExit commits for that session's exit
    expect(observeStopEnd(r.state(), (d) => d.sessionId === 'sess_dsp_rev')!.tasks[0]).not.toHaveProperty('reviewEndsUnseen')
  })

  it('gate keeps nothing for a start that returned no session, and the session it names when the start had one', async () => {
    const none = rig(withReview({ sessionId: 'pending:0a0b0c0d' }))
    await none.gate.gate({ taskId: 'tsk_1', reason: 'x' })
    expect(none.state().tasks[0]).not.toHaveProperty('reviewEndsUnseen')
    const named = rig(withReview({ sessionId: 'pending:0a0b0c0d' }))
    await named.gate.gate({ taskId: 'tsk_1', reason: 'x', started: { dispatchId: 'dsp_rev', sessionId: 's-review' } })
    expect(named.state().tasks[0].reviewEndsUnseen).toEqual([{ dispatchId: 'dsp_rev', sessionId: 's-review' }])
    // A session whose Dispatch another Gate removed first
    const s = reviewUnderWay()
    const gone = rig({ ...s, dispatches: s.dispatches.filter((d) => d.id !== 'dsp_rev') })
    await gone.gate.gate({ taskId: 'tsk_1', reason: 'x', started: { dispatchId: 'dsp_rev', sessionId: 's-review' } })
    expect(gone.state().tasks[0].reviewEndsUnseen).toEqual([{ dispatchId: 'dsp_rev', sessionId: 's-review' }])
  })

  it('gate keeps the end of an external review only while this process runs it', async () => {
    const ext = { externalReviewer: { id: 'ext_a', name: 'A' }, sessionId: 'acp:0a0b0c0d' }
    const running = rig(withReview(ext), (id) => id === 'dsp_rev')
    await running.gate.gate({ taskId: 'tsk_1', reason: 'x' })
    expect(running.state().tasks[0].reviewEndsUnseen).toEqual([{ dispatchId: 'dsp_rev' }])
    const none = rig(withReview(ext), () => false)
    await none.gate.gate({ taskId: 'tsk_1', reason: 'x' })
    expect(none.state().tasks[0]).not.toHaveProperty('reviewEndsUnseen')
  })
})
