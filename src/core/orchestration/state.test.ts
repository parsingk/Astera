import { describe, it, expect } from 'vitest'
import {
  emptyState,
  stampPolicySnapshot,
  createJob,
  startJobRun,
  createTask,
  openDispatch,
  applyWorkerDone,
  applyValidationResult,
  blockForValidation,
  openReviewDispatch,
  closeOrphanedExternalReviews,
  withoutWayOut,
  applyReviewResult,
  blockForReview,
  closeDispatch,
  rekeyDispatch,
  recordStopSnapshot,
  recordResume,
  nextDelivery,
  ackDelivery,
  createQuestion,
  applyReply,
  createGate,
  resolveGate,
  deleteRuns,
  pauseSchedule,
  resumeSchedule,
  resumeRun,
  latestRun,
  setRunWorktree,
  attachCoordinator,
  rekeyCoordinator,
  markCoordinatorNoTools,
  detachCoordinator,
  recordCoordinatorStop,
  clearCoordinatorStop,
  recordExternalCoordinator,
  rekeyExternalCoordinator,
  bindNativeSession,
  beginValidation,
  beginLifecycleValidation,
  beginLifecycleCi,
  settleLifecycleCi,
  recordLifecycleCiWait,
  openGitHubGate,
  answerGitHubGate,
  writeOffDispatch,
  openRepairDispatch,
  interruptStalledTask,
  runGatedForTask,
  answerCheckUnavailable,
  liveCheckResume,
  rootFromAstera,
  type OrchState
} from './state'
import { DELIVERY_MAX, FAILURE_LIMIT, canTransition, type Task, type Gate, type Dispatch, type CheckResult } from './types'
import { lifecycleToStart } from './schedule'
import type { RepairTarget } from './state'
import { withLifecycleTask } from './lifecycleTask'
import { outcomeOf } from './running'
import { derivePublicEvents } from './publicEvents'
import { LANGS, t, type Lang } from '../i18n'
import type { RunGitHubState } from '../github/lifecycle'

const NOW = '2026-08-04T00:00:00.000Z'
const LATER = '2026-08-04T01:00:00.000Z'
const EVEN_LATER = '2026-08-04T02:00:00.000Z'
const LATEST = '2026-08-04T03:00:00.000Z'
const unwrap = <T>(r: { ok: boolean } & Record<string, unknown>): { state: OrchState; value: T } => {
  if (!r.ok) throw new Error(`expected ok, got ${String(r.error)}`)
  return { state: r.state as OrchState, value: r.value as T }
}
/** 옛 단일 검증의 모양 — check 하나, exit code 하나 */
const one = (exitCode: number, output = ''): CheckResult[] => [
  { configId: 'cfg1', name: 'cfg1', status: exitCode === 0 ? 'passed' : 'failed', exitCode, outputTail: output }
]
/** 예전의 createRun 한 번 — 이제 계획을 만들고 그 1회차를 시작하는 두 걸음이다.
 *  이 파일의 테스트들은 대부분 "Task 가 달린 회차 하나" 만 있으면 되므로 그 둘을 여기서 묶는다. */
const seedRun = (
  over: Parameters<typeof createJob>[1],
  now: string
): { state: OrchState; value: { id: string } } => {
  const planned = unwrap<{ id: string }>(createJob(emptyState(), over, now) as never)
  return unwrap<{ id: string }>(startJobRun(planned.state, planned.value.id, now) as never)
}

const SAME: RepairTarget = { kind: 'same-session', sessionId: 'sess1', cwd: 'D:/p', provider: 'codex', accountId: 'acc1' }

/** run + task + dispatch가 준비된 상태를 만든다 */
const seed = (): { s: OrchState; runId: string; taskId: string; dispatchId: string } => {
  let { state: s, value: run } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
  const t = unwrap<{ id: string }>(
    createTask(s, { runId: run.id, title: 't', spec: 'do it', deps: [] }, NOW) as never
  )
  s = t.state
  const d = unwrap<{ id: string }>(
    openDispatch(
      s,
      {
        taskId: t.value.id,
        provider: 'codex',
        accountId: 'acc1',
        sessionId: 'sess1',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/x.md'
      },
      NOW
    ) as never
  )
  return { s: d.state, runId: run.id, taskId: t.value.id, dispatchId: d.value.id }
}

describe('Delivery 배치', () => {
  it('ack 전에는 같은 배치를 다시 돌려준다', () => {
    const { s, runId, taskId, dispatchId } = seed()
    const done = unwrap<'accepted'>(
      applyWorkerDone(
        s,
        { taskId, dispatchId, outcome: 'succeeded', subject: 'a', body: 'b' },
        NOW
      ) as never
    )
    const first = unwrap<{ delivery: { id: string }; messages: unknown[] }>(
      nextDelivery(done.state, { runId }, NOW) as never
    )
    const second = unwrap<{ delivery: { id: string } }>(
      nextDelivery(first.state, { runId }, NOW) as never
    )
    expect(second.value.delivery.id).toBe(first.value.delivery.id)
  })
  it('ack 후에는 빈 결과를 돌려준다', () => {
    const { s, runId, taskId, dispatchId } = seed()
    let cur = unwrap<'accepted'>(
      applyWorkerDone(
        s,
        { taskId, dispatchId, outcome: 'succeeded', subject: 'a', body: 'b' },
        NOW
      ) as never
    ).state
    const first = unwrap<{ delivery: { id: string } }>(nextDelivery(cur, { runId }, NOW) as never)
    cur = unwrap<unknown>(
      ackDelivery(first.state, { deliveryId: first.value.delivery.id }, NOW) as never
    ).state
    const after = nextDelivery(cur, { runId }, NOW)
    expect(after.ok && after.value).toBeNull()
  })
  it(`한 배치는 최대 ${DELIVERY_MAX}통이다`, () => {
    let { s, runId, taskId, dispatchId } = seed()
    for (let i = 0; i < DELIVERY_MAX + 5; i++) {
      s = unwrap<unknown>(
        createQuestion(s, { taskId, dispatchId, question: `q${i}` }, NOW) as never
      ).state
      // 다음 질문을 만들려면 앞 질문에 답이 있어야 한다 (Dispatch당 미응답 1개 규칙)
      const pending = s.messages.filter((m) => m.type === 'question' && !m.answered)
      s = unwrap<unknown>(applyReply(s, { messageId: pending[0].id, body: 'a' }, NOW) as never).state
    }
    const d = unwrap<{ messages: unknown[] }>(nextDelivery(s, { runId }, NOW) as never)
    expect(d.value.messages.length).toBe(DELIVERY_MAX)
  })
  it('types 필터는 깨어날 조건만 정하고 배치는 전체를 준다', () => {
    let { s, runId, taskId, dispatchId } = seed()
    s = unwrap<unknown>(
      createQuestion(s, { taskId, dispatchId, question: 'q' }, NOW) as never
    ).state
    s = unwrap<unknown>(applyReply(s, { messageId: s.messages[0].id, body: 'a' }, NOW) as never)
      .state
    s = unwrap<unknown>(
      applyWorkerDone(
        s,
        { taskId, dispatchId, outcome: 'succeeded', subject: 'a', body: 'b' },
        NOW
      ) as never
    ).state
    const d = unwrap<{ messages: { type: string }[] }>(
      nextDelivery(s, { runId, types: ['worker_done'] }, NOW) as never
    )
    // question·answer·worker_done 이 모두 들어 있다 — 필터는 깨어날 조건이었을 뿐
    expect(d.value.messages.map((m) => m.type)).toContain('question')
    expect(d.value.messages.map((m) => m.type)).toContain('worker_done')
  })
  it('미ack 배치 안의 질문이 종결돼도 재생 배치 크기가 줄지 않는다 — 메시지를 삭제하지 않는다', () => {
    const { s, runId, taskId, dispatchId } = seed()
    const q = unwrap<{ id: string }>(
      createQuestion(s, { taskId, dispatchId, question: 'q' }, NOW) as never
    )
    const first = unwrap<{ delivery: { id: string }; messages: { id: string }[] }>(
      nextDelivery(q.state, { runId }, NOW) as never
    )
    expect(first.value.messages.length).toBe(1)
    // 세션이 죽어 미응답 질문이 종결된다 — 이 메시지는 이미 미ack 배치에 들어가 있다
    const closed = unwrap<unknown>(
      closeDispatch(first.state, { sessionId: 'sess1', exitCode: 1 }, NOW) as never
    )
    const replay = unwrap<{ delivery: { id: string }; messages: unknown[] }>(
      nextDelivery(closed.state, { runId }, NOW) as never
    )
    expect(replay.value.delivery.id).toBe(first.value.delivery.id)
    expect(replay.value.messages.length).toBe(first.value.messages.length)
    const settled = closed.state.messages.find((m) => m.id === q.value.id)!
    expect(settled.answered).toBe(true)
    expect(settled.answerBody).toBe('')
  })
})

describe('worker_done', () => {
  it('Task와 Dispatch를 자동으로 종단 상태로 옮긴다', () => {
    const { s, taskId, dispatchId } = seed()
    const r = unwrap<'accepted'>(
      applyWorkerDone(
        s,
        { taskId, dispatchId, outcome: 'succeeded', subject: 'a', body: 'b' },
        NOW
      ) as never
    )
    expect(r.state.tasks.find((t) => t.id === taskId)!.status).toBe('completed')
    expect(r.state.dispatches.find((d) => d.id === dispatchId)!.outcome).toBe('succeeded')
  })
  it('두 번째 보고는 alreadyReported로 무시한다', () => {
    const { s, taskId, dispatchId } = seed()
    const once = unwrap<'accepted'>(
      applyWorkerDone(
        s,
        { taskId, dispatchId, outcome: 'succeeded', subject: 'a', body: 'b' },
        NOW
      ) as never
    )
    const twice = applyWorkerDone(
      once.state,
      { taskId, dispatchId, outcome: 'failed', subject: 'c', body: 'd' },
      NOW
    )
    expect(twice.ok && twice.value).toBe('alreadyReported')
    expect(twice.ok && twice.state.tasks[0].status).toBe('completed')
  })
  it('낡은 dispatch id로 온 보고는 거부한다', () => {
    const { s, taskId } = seed()
    const r = applyWorkerDone(
      s,
      { taskId, dispatchId: 'dsp_deadbeef', outcome: 'succeeded', subject: 'a', body: 'b' },
      NOW
    )
    expect(r.ok).toBe(false)
  })
  it('실패 보고는 consecutiveFailures를 올리고 3회면 재시도를 막는다', () => {
    let { s, taskId, dispatchId } = seed()
    for (let i = 0; i < 3; i++) {
      s = unwrap<unknown>(
        applyWorkerDone(
          s,
          { taskId, dispatchId, outcome: 'failed', subject: 'x', body: 'y' },
          NOW
        ) as never
      ).state
      if (i < 2) {
        const d = unwrap<{ id: string }>(
          openDispatch(
            s,
            {
              taskId,
              provider: 'codex',
              accountId: 'acc1',
              sessionId: `sess${i + 2}`,
              cwd: 'D:/p',
              specPath: 'D:/p/orch/specs/x.md',
              retryOf: dispatchId
            },
            NOW
          ) as never
        )
        s = d.state
        dispatchId = d.value.id
      }
    }
    expect(s.tasks[0].consecutiveFailures).toBe(3)
    const blocked = openDispatch(
      s,
      {
        taskId,
        provider: 'codex',
        accountId: 'acc1',
        sessionId: 'sessX',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/x.md',
        retryOf: dispatchId
      },
      NOW
    )
    expect(blocked.ok).toBe(false)
  })
  it('성공 보고는 consecutiveFailures를 0으로 되돌린다', () => {
    let { s, taskId, dispatchId } = seed()
    s = unwrap<unknown>(
      applyWorkerDone(s, { taskId, dispatchId, outcome: 'failed', subject: 'x', body: 'y' }, NOW) as never
    ).state
    const d = unwrap<{ id: string }>(
      openDispatch(
        s,
        {
          taskId,
          provider: 'claude',
          accountId: 'acc2',
          sessionId: 'sess2',
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/y.md',
          retryOf: dispatchId
        },
        NOW
      ) as never
    )
    const ok = unwrap<unknown>(
      applyWorkerDone(
        d.state,
        { taskId, dispatchId: d.value.id, outcome: 'succeeded', subject: 'a', body: 'b' },
        NOW
      ) as never
    )
    expect(ok.state.tasks[0].consecutiveFailures).toBe(0)
  })
  it('세션 종료로 닫힌 낡은 dispatch로 지연 도착한 worker_done은 alreadyReported로 무시되고 Task 종단 상태를 탈취하지 않는다', () => {
    const { s, taskId, dispatchId } = seed()
    // 세션이 보고 없이 죽는다 — dispatchId는 endedAt만 있고 outcome은 없다
    const closed = unwrap<unknown>(
      closeDispatch(s, { sessionId: 'sess1', exitCode: 137 }, NOW) as never
    )
    // 살아있는 retry를 새로 연다
    const retry = unwrap<{ id: string }>(
      openDispatch(
        closed.state,
        {
          taskId,
          provider: 'codex',
          accountId: 'acc1',
          sessionId: 'sess2',
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/x.md',
          retryOf: dispatchId
        },
        NOW
      ) as never
    )
    // 낡은 dispatchId(dispatch1)로 지연 도착한 worker_done — alreadyReported로 무시돼야 한다
    const stale = applyWorkerDone(
      retry.state,
      { taskId, dispatchId, outcome: 'succeeded', subject: 'stale', body: 'stale result' },
      NOW
    )
    expect(stale.ok && stale.value).toBe('alreadyReported')
    // retry(살아있는 dispatch)의 진짜 보고는 여전히 받아들여져야 한다 — 낡은 보고가 종단을
    // 선점하지 않았다
    const real = unwrap<'accepted'>(
      applyWorkerDone(
        stale.ok ? stale.state : retry.state,
        { taskId, dispatchId: retry.value.id, outcome: 'failed', subject: 'real', body: 'real result' },
        NOW
      ) as never
    )
    expect(real.state.tasks.find((t) => t.id === taskId)!.status).toBe('failed')
    expect(real.state.tasks.find((t) => t.id === taskId)!.result).toBe('real result')
  })
})

describe('ask / reply', () => {
  it('질문에 답하면 answered와 answerBody가 채워진다', () => {
    const { s, taskId, dispatchId } = seed()
    const q = unwrap<{ id: string }>(
      createQuestion(s, { taskId, dispatchId, question: '어느 쪽?', options: ['a', 'b'] }, NOW) as never
    )
    const r = unwrap<'accepted'>(
      applyReply(q.state, { messageId: q.value.id, body: 'a' }, NOW) as never
    )
    const msg = r.state.messages.find((m) => m.id === q.value.id)!
    expect(msg.answered).toBe(true)
    expect(msg.answerBody).toBe('a')
  })
  it('Dispatch당 미응답 질문은 1개만 허용한다', () => {
    const { s, taskId, dispatchId } = seed()
    const q = unwrap<unknown>(
      createQuestion(s, { taskId, dispatchId, question: 'q1' }, NOW) as never
    )
    const second = createQuestion(q.state, { taskId, dispatchId, question: 'q2' }, NOW)
    expect(second.ok).toBe(false)
  })
  it('이미 답한 질문에 또 답하면 alreadyAnswered로 무시한다', () => {
    const { s, taskId, dispatchId } = seed()
    const q = unwrap<{ id: string }>(
      createQuestion(s, { taskId, dispatchId, question: 'q' }, NOW) as never
    )
    const once = unwrap<'accepted'>(
      applyReply(q.state, { messageId: q.value.id, body: 'a' }, NOW) as never
    )
    const twice = applyReply(once.state, { messageId: q.value.id, body: 'b' }, NOW)
    expect(twice.ok && twice.value).toBe('alreadyAnswered')
    expect(twice.ok && twice.state.messages.find((m) => m.id === q.value.id)!.answerBody).toBe('a')
  })
  it('존재하지 않는 질문에 답하면 거부한다', () => {
    const { s } = seed()
    expect(applyReply(s, { messageId: 'msg_deadbeef', body: 'a' }, NOW).ok).toBe(false)
  })
  it('Dispatch가 닫히면 미응답 질문을 답변 없이 종결한다 — 메시지를 삭제하지 않는다', () => {
    // 원래는 "폐기한다"(삭제) 였으나, 미ack Delivery의 messageIds가 이 id를 참조하고 있으면
    // 삭제가 재생 배치를 비워버리는 결함으로 이어진다. 삭제 대신 답변 없이
    // 종결(answered:true, answerBody:'')하는 것이 이제 계약이다.
    const { s, taskId, dispatchId } = seed()
    const q = unwrap<{ id: string }>(
      createQuestion(s, { taskId, dispatchId, question: 'q' }, NOW) as never
    )
    const closed = unwrap<unknown>(
      closeDispatch(q.state, { sessionId: 'sess1', exitCode: 1 }, NOW) as never
    )
    const msg = closed.state.messages.find((m) => m.id === q.value.id)
    expect(msg).toBeDefined()
    expect(msg!.answered).toBe(true)
    expect(msg!.answerBody).toBe('')
  })
  it('세션 종료로 닫힌 dispatch에는 새 질문을 만들 수 없다', () => {
    const { s, taskId, dispatchId } = seed()
    const closed = unwrap<unknown>(
      closeDispatch(s, { sessionId: 'sess1', exitCode: 1 }, NOW) as never
    )
    const q = createQuestion(closed.state, { taskId, dispatchId, question: 'q' }, NOW)
    expect(q.ok).toBe(false)
  })
})

describe('closeDispatch — 세션 exit 반영', () => {
  it('종료 코드 0이면 stopped, 아니면 failed로 표시한다', () => {
    const a = seed()
    const zero = unwrap<unknown>(
      closeDispatch(a.s, { sessionId: 'sess1', exitCode: 0 }, NOW) as never
    )
    expect(zero.state.dispatches[0].workerState).toBe('stopped')

    const b = seed()
    const one = unwrap<unknown>(
      closeDispatch(b.s, { sessionId: 'sess1', exitCode: 1 }, NOW) as never
    )
    expect(one.state.dispatches[0].workerState).toBe('failed')
  })
  it('Task를 자동으로 failed로 옮기지 않는다 — 증명할 수 없는 결과는 단정하지 않는다', () => {
    const { s, taskId } = seed()
    const closed = unwrap<unknown>(
      closeDispatch(s, { sessionId: 'sess1', exitCode: 1 }, NOW) as never
    )
    expect(closed.state.tasks.find((t) => t.id === taskId)!.status).toBe('dispatched')
  })
  it('exit 사실을 status 메시지로 inbox에 남긴다', () => {
    const { s } = seed()
    const closed = unwrap<unknown>(
      closeDispatch(s, { sessionId: 'sess1', exitCode: 137 }, NOW) as never
    )
    const msg = closed.state.messages.find((m) => m.type === 'status')!
    expect(msg.body).toContain('137')
  })
  // Remote short resources design §5.7: what the Runtime was short of goes into the Task's own record
  describe('a note of what the Runtime was short of', () => {
    const NOTE = "the Runtime's disk was full (12 MB free)"
    const bodyOf = (a: { exitCode: number; note?: string; limitResetsAt?: number }): string => {
      const { s } = seed()
      const closed = unwrap<unknown>(closeDispatch(s, { sessionId: 'sess1', ...a }, NOW) as never)
      return closed.state.messages.find((m) => m.type === 'status')!.body
    }
    it('ends the record of an exit with no report', () => {
      expect(bodyOf({ exitCode: 1, note: NOTE })).toBe(`exitCode=1. No worker_done was received; ${NOTE}.`)
    })
    it('ends the record of an exit at a usage limit too', () => {
      const body = bodyOf({ exitCode: 1, note: NOTE, limitResetsAt: 1_700_000_000_000 })
      expect(body).toBe(`exitCode=1. limitResetsAt=2023-11-14T22:13:20.000Z. After that time, a --retry-of on the same account can proceed; ${NOTE}.`)
    })
    it('with no note, or an empty one, the record is the words it always was', () => {
      expect(bodyOf({ exitCode: 1 })).toBe('exitCode=1. No worker_done was received.')
      expect(bodyOf({ exitCode: 1, note: '' })).toBe('exitCode=1. No worker_done was received.')
      expect(bodyOf({ exitCode: 1, limitResetsAt: 1_700_000_000_000 })).toBe(
        'exitCode=1. limitResetsAt=2023-11-14T22:13:20.000Z. After that time, a --retry-of on the same account can proceed.'
      )
    })
  })

  it('이미 닫힌 Dispatch면 null을 돌려주고 상태를 바꾸지 않는다', () => {
    const { s, taskId, dispatchId } = seed()
    const done = unwrap<unknown>(
      applyWorkerDone(
        s,
        { taskId, dispatchId, outcome: 'succeeded', subject: 'a', body: 'b' },
        NOW
      ) as never
    )
    const r = closeDispatch(done.state, { sessionId: 'sess1', exitCode: 0 }, NOW)
    expect(r.ok && r.value).toBeNull()
  })

  describe('보고 없는 죽음도 서킷 브레이커에 센다', () => {
    it('consecutiveFailures를 올린다 — status는 그대로다', () => {
      const { s, taskId } = seed()
      const closed = unwrap<unknown>(
        closeDispatch(s, { sessionId: 'sess1', exitCode: 1 }, NOW) as never
      )
      const t = closed.state.tasks.find((x) => x.id === taskId)!
      expect(t.consecutiveFailures).toBe(1)
      expect(t.status).toBe('dispatched')
    })

    it('세션 종료로 닫힌 Dispatch 3개 뒤 --retry-of가 circuit break로 거부된다', () => {
      // 카운트하지 않으면 Task가 dispatched에 남고 moveTask의 `t.status === to` 통과 덕에
      // --retry-of가 몇 번이든 받아들여진다 — 막으려 한 무한 재시도다.
      let { s, taskId, dispatchId } = seed()
      for (let i = 1; i <= FAILURE_LIMIT; i++) {
        const closed = unwrap<unknown>(
          closeDispatch(s, { sessionId: `sess${i}`, exitCode: 1 }, NOW) as never
        )
        s = closed.state
        expect(s.tasks.find((t) => t.id === taskId)!.consecutiveFailures).toBe(i)
        if (i === FAILURE_LIMIT) break
        const retried = unwrap<{ id: string }>(
          openDispatch(
            s,
            {
              taskId,
              provider: 'codex',
              accountId: 'acc1',
              sessionId: `sess${i + 1}`,
              cwd: 'D:/p',
              specPath: 'D:/p/orch/specs/x.md',
              retryOf: dispatchId
            },
            NOW
          ) as never
        )
        s = retried.state
        dispatchId = retried.value.id
      }
      const blocked = openDispatch(
        s,
        {
          taskId,
          provider: 'codex',
          accountId: 'acc1',
          sessionId: 'sess_last',
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/x.md',
          retryOf: dispatchId
        },
        NOW
      )
      expect(blocked.ok).toBe(false)
      expect(!blocked.ok && blocked.error).toContain('circuit break')
    })
  })
})

describe('closeDispatch — limitResetsAt', () => {
  it('limitResetsAt을 넘기면 Dispatch에 실리고 status 메시지가 한도 문구로 바뀐다', () => {
    const { s } = seed()
    const limitResetsAt = 1_700_000_000_000
    const closed = unwrap<{ limitResetsAt?: number }>(
      closeDispatch(s, { sessionId: 'sess1', exitCode: 1, limitResetsAt }, NOW) as never
    )
    expect(closed.value.limitResetsAt).toBe(limitResetsAt)
    const msg = closed.state.messages.find((m) => m.type === 'status')!
    expect(msg.subject).toBe('session ended at a usage limit')
    expect(msg.body).toContain(new Date(limitResetsAt).toISOString())
  })
  it('넘기지 않으면 필드가 아예 없다', () => {
    const { s } = seed()
    const closed = unwrap<Record<string, unknown>>(
      closeDispatch(s, { sessionId: 'sess1', exitCode: 1 }, NOW) as never
    )
    expect('limitResetsAt' in closed.value).toBe(false)
  })
  it('넘기지 않을 때 기존 subject·body가 그대로다', () => {
    const { s } = seed()
    const closed = unwrap<unknown>(
      closeDispatch(s, { sessionId: 'sess1', exitCode: 1 }, NOW) as never
    )
    const msg = closed.state.messages.find((m) => m.type === 'status')!
    expect(msg.subject).toBe('session ended without reporting')
    expect(msg.body).toBe('exitCode=1. No worker_done was received.')
  })
  it('한도여도 Task의 status는 자동으로 바뀌지 않는다', () => {
    // **status 불변만 단정한다**. 이 테스트의 본질은 "Task를 자동 실패 처리하지
    // 않는다"이고 그것은 status 하나에 실려 있다. 원래는 updatedAt 불변도 함께 단정했는데,
    // closeDispatch가 consecutiveFailures를 올리게 되면서(§8 "한도도 3회에 센다" — 안 올리면
    // --retry-of가 무한히 통과한다) updatedAt도 함께 갱신된다: store의 TTL이 Run의 마지막 활동
    // 시각을 updatedAt에서 파생하므로 갱신하는 것이 맞다. 그 둘 외의 필드는 여전히 불변이다.
    const seeded = seed()
    // 이전 시도가 남긴 값을 심는다 — 비어 있으면 "불변" 단정이 undefined === undefined로 공허해진다
    const s: OrchState = {
      ...seeded.s,
      tasks: seeded.s.tasks.map((t) =>
        t.id === seeded.taskId
          ? { ...t, result: '이전 시도의 결과', filesModified: ['src/a.ts'] }
          : t
      )
    }
    const taskId = seeded.taskId
    const before = s.tasks.find((t) => t.id === taskId)!
    const closed = unwrap<unknown>(
      closeDispatch(
        s,
        { sessionId: 'sess1', exitCode: 1, limitResetsAt: 1_700_000_000_000 },
        NOW
      ) as never
    )
    const after = closed.state.tasks.find((t) => t.id === taskId)!
    expect(after.status).toBe(before.status)
    expect(after.result).toBe('이전 시도의 결과')
    expect(after.filesModified).toEqual(['src/a.ts'])
    expect(after.deps).toBe(before.deps)
  })
})

describe('Gate', () => {
  it('열린 dispatch가 있으면 Gate 생성을 거부한다 — Gate는 진행 중인 워커를 막는 장치가 아니다', () => {
    const { s, taskId } = seed() // seed()는 항상 열린 dispatch를 남긴다
    const g = createGate(s, { taskId, question: '진행할까?' }, NOW)
    expect(g.ok).toBe(false)
  })
  it('Gate를 만들면 Task가 blocked가 되고 dispatch를 막는다', () => {
    // 열린 dispatch가 있으면 Gate 자체가 거부되므로(위 테스트), 아직 dispatch되지 않은
    // (ready) Task로 준비한다 — seed()는 쓸 수 없다.
    const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const t = unwrap<{ id: string }>(
      createTask(run.state, { runId: run.value.id, title: 't', spec: 's', deps: [] }, NOW) as never
    )
    const g = unwrap<{ id: string }>(
      createGate(
        t.state,
        { taskId: t.value.id, question: '진행할까?', options: ['yes', 'no'] },
        NOW
      ) as never
    )
    expect(g.state.tasks.find((x) => x.id === t.value.id)!.status).toBe('blocked')
    const blocked = openDispatch(
      g.state,
      {
        taskId: t.value.id,
        provider: 'codex',
        accountId: 'acc1',
        sessionId: 'sessY',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/z.md'
      },
      NOW
    )
    expect(blocked.ok).toBe(false)
  })
  it('gate-resolve가 Task를 ready로 되돌린다', () => {
    const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const t = unwrap<{ id: string }>(
      createTask(run.state, { runId: run.value.id, title: 't', spec: 's', deps: [] }, NOW) as never
    )
    const g = unwrap<{ id: string }>(
      createGate(t.state, { taskId: t.value.id, question: 'q' }, NOW) as never
    )
    const r = unwrap<unknown>(
      resolveGate(g.state, { gateId: g.value.id, resolution: 'yes' }, NOW) as never
    )
    expect(r.state.gates[0].status).toBe('resolved')
    expect(r.state.tasks.find((x) => x.id === t.value.id)!.status).toBe('ready')
  })
  it('실패한 Task는 Gate로 감쌀 수 있다 — 재시도할지 포기할지 사람에게 묻고, 풀리면 재시도까지 간다 (2026-08-04 판정)', () => {
    const { s, taskId, dispatchId } = seed()
    const failed = unwrap<'accepted'>(
      applyWorkerDone(s, { taskId, dispatchId, outcome: 'failed', subject: 'x', body: 'y' }, NOW) as never
    )
    expect(failed.state.tasks.find((t) => t.id === taskId)!.status).toBe('failed')
    // failed에는 열린 dispatch가 없으므로 createGate가 열린-dispatch 가드에 걸리지 않고 성공한다
    const g = unwrap<{ id: string }>(
      createGate(
        failed.state,
        { taskId, question: '재시도할까 포기할까?', options: ['retry', 'abandon'] },
        NOW
      ) as never
    )
    expect(g.state.tasks.find((t) => t.id === taskId)!.status).toBe('blocked')
    const resolved = unwrap<unknown>(
      resolveGate(g.state, { gateId: g.value.id, resolution: 'retry' }, NOW) as never
    )
    expect(resolved.state.tasks.find((t) => t.id === taskId)!.status).toBe('ready')
    const retry = openDispatch(
      resolved.state,
      {
        taskId,
        provider: 'codex',
        accountId: 'acc1',
        sessionId: 'sess2',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/x.md',
        retryOf: dispatchId
      },
      NOW
    )
    expect(retry.ok).toBe(true)
  })

  describe('gate-resolve가 deps를 뛰어넘지 않는다', () => {
    /** A(pending) ← B(deps:[A]) 를 만들고 B에 Gate를 걸어 blocked로 둔다 */
    const blockedWithPendingDep = (): { s: OrchState; gateId: string; a: string; b: string } => {
      const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
      const a = unwrap<{ id: string }>(
        createTask(run.state, { runId: run.value.id, title: 'A', spec: 's', deps: [] }, NOW) as never
      )
      const b = unwrap<{ id: string }>(
        createTask(
          a.state,
          { runId: run.value.id, title: 'B', spec: 's', deps: [a.value.id] },
          NOW
        ) as never
      )
      // A는 deps가 없어 곧바로 ready다 — 아직 completed가 아니므로 B는 pending에 머문다
      expect(b.state.tasks.find((t) => t.id === b.value.id)!.status).toBe('pending')
      const g = unwrap<{ id: string }>(
        createGate(b.state, { taskId: b.value.id, question: '진행할까?' }, NOW) as never
      )
      return { s: g.state, gateId: g.value.id, a: a.value.id, b: b.value.id }
    }

    it('deps가 아직 completed가 아니면 pending으로 풀린다 — ready가 아니다', () => {
      // 무조건 ready로 옮기면 task-list --ready가 B를 보여주고 worker-start가 통과해
      // 워커가 A의 산출물 없이 작업한다(DAG 순서 강제가 사라진다).
      const { s, gateId, b } = blockedWithPendingDep()
      const r = unwrap<unknown>(resolveGate(s, { gateId, resolution: 'yes' }, NOW) as never)
      expect(r.state.tasks.find((t) => t.id === b)!.status).toBe('pending')
      expect(r.state.tasks.filter((t) => t.status === 'ready').map((t) => t.id)).not.toContain(b)
    })

    it('그 뒤 A가 완료되면 B가 ready로 올라온다', () => {
      const { s, gateId, a, b } = blockedWithPendingDep()
      const resolved = unwrap<unknown>(resolveGate(s, { gateId, resolution: 'yes' }, NOW) as never)
      const dispatched = unwrap<{ id: string }>(
        openDispatch(
          resolved.state,
          {
            taskId: a,
            provider: 'codex',
            accountId: 'acc1',
            sessionId: 'sessA',
            cwd: 'D:/p',
            specPath: 'D:/p/orch/specs/a.md'
          },
          NOW
        ) as never
      )
      const done = unwrap<'accepted'>(
        applyWorkerDone(
          dispatched.state,
          { taskId: a, dispatchId: dispatched.value.id, outcome: 'succeeded', subject: 'x', body: 'y' },
          NOW
        ) as never
      )
      expect(done.state.tasks.find((t) => t.id === b)!.status).toBe('ready')
    })
  })
})

describe('createTask — deps 검증', () => {
  it('존재하지 않는 dep을 거부한다', () => {
    const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const r = createTask(
      run.state,
      { runId: run.value.id, title: 't', spec: 's', deps: ['tsk_nope'] },
      NOW
    )
    expect(r.ok).toBe(false)
  })
  it('자기 자신을 dep으로 두는 순환을 거부한다', () => {
    const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const a = unwrap<{ id: string }>(
      createTask(run.state, { runId: run.value.id, title: 'a', spec: 's', deps: [] }, NOW) as never
    )
    // b -> a 는 정상
    const b = unwrap<{ id: string; deps: string[] }>(
      createTask(
        a.state,
        { runId: run.value.id, title: 'b', spec: 's', deps: [a.value.id] },
        NOW
      ) as never
    )
    // a 의 deps 를 b 로 만들려면 task-update 가 필요하고 그건 이 함수의 책임이 아니다.
    // 여기서는 생성 시점에 이미 있는 Task 만 참조할 수 있으므로 순환이 원리적으로 불가능하다.
    expect(b.value.deps).toEqual([a.value.id])
  })
  it('validateConfigId 를 그대로 저장한다', () => {
    const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const r = createTask(
      run.state,
      { runId: run.value.id, title: 't', spec: 's', deps: [], validateConfigId: 'cfg1' },
      NOW
    )
    expect(r.ok && r.value.validateConfigId).toBe('cfg1')
  })
  it('validateConfigId 가 없으면 필드 자체가 없다', () => {
    const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const r = createTask(run.state, { runId: run.value.id, title: 't', spec: 's', deps: [] }, NOW)
    expect(r.ok && 'validateConfigId' in r.value).toBe(false)
  })
})

describe('openDispatch — retryOf·sessionId 검증', () => {
  it('retryOf가 아직 열려 있는 dispatch를 가리키면 거부한다', () => {
    const { s, taskId, dispatchId } = seed() // seed()의 dispatch는 아직 열려 있다
    const r = openDispatch(
      s,
      {
        taskId,
        provider: 'codex',
        accountId: 'acc1',
        sessionId: 'sess2',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/x.md',
        retryOf: dispatchId
      },
      NOW
    )
    expect(r.ok).toBe(false)
  })
  it('retryOf가 존재하지 않는 dispatch를 가리키면 거부한다', () => {
    const { s, taskId } = seed()
    const closed = unwrap<unknown>(
      closeDispatch(s, { sessionId: 'sess1', exitCode: 1 }, NOW) as never
    )
    const r = openDispatch(
      closed.state,
      {
        taskId,
        provider: 'codex',
        accountId: 'acc1',
        sessionId: 'sess2',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/x.md',
        retryOf: 'dsp_deadbeef'
      },
      NOW
    )
    expect(r.ok).toBe(false)
  })
  it('retryOf가 다른 Task 소속 dispatch를 가리키면 거부한다', () => {
    const { s, dispatchId } = seed()
    const plan2 = unwrap<{ id: string }>(createJob(s, { objective: 'o2', cwd: 'D:/p' }, NOW) as never)
    const run2 = unwrap<{ id: string }>(startJobRun(plan2.state, plan2.value.id, NOW) as never)
    const t2 = unwrap<{ id: string }>(
      createTask(run2.state, { runId: run2.value.id, title: 't2', spec: 's', deps: [] }, NOW) as never
    )
    const r = openDispatch(
      t2.state,
      {
        taskId: t2.value.id,
        provider: 'codex',
        accountId: 'acc1',
        sessionId: 'sess2',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/y.md',
        retryOf: dispatchId // seed()의 Task 소속, t2 소속이 아니다
      },
      NOW
    )
    expect(r.ok).toBe(false)
  })
  it('sessionId가 이미 열린 dispatch에 쓰이고 있으면 거부한다', () => {
    const { s, taskId } = seed() // sessionId 'sess1'이 이미 열려 있다
    const plan2 = unwrap<{ id: string }>(createJob(s, { objective: 'o2', cwd: 'D:/p' }, NOW) as never)
    const run2 = unwrap<{ id: string }>(startJobRun(plan2.state, plan2.value.id, NOW) as never)
    const t2 = unwrap<{ id: string }>(
      createTask(run2.state, { runId: run2.value.id, title: 't2', spec: 's', deps: [] }, NOW) as never
    )
    // 다른 Task에 같은 sessionId로 dispatch를 열려는 시도 — 여전히 거부돼야 한다
    const r = openDispatch(
      t2.state,
      {
        taskId: t2.value.id,
        provider: 'codex',
        accountId: 'acc1',
        sessionId: 'sess1',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/y.md'
      },
      NOW
    )
    expect(r.ok).toBe(false)
    // taskId를 참조는 하지만 아무 상태도 바뀌지 않았음을 확인 (미사용 변수 경고 방지 겸 확인)
    expect(s.tasks.find((x) => x.id === taskId)!.status).toBe('dispatched')
  })
})

// 회귀: ALLOWED.validating·ALLOWED.reviewing 에 'dispatched' 가 더해진 뒤(openRepairDispatch 를
// 위해서다), moveTask/canTransition 만으로는 이 거절을 더 지키지 못한다 — validating·reviewing 인
// Task 에는 열린 Dispatch 가 없으므로 그 검사도 통과한다. openDispatch(worker-start 가 쓰는 문)가
// 이제 명시적으로 거절한다. openRepairDispatch 는 이 검사를 아예 갖지 않는다 — 그것이 바로 그 판정
// 도착 뒤의 유일한 문이다.
describe('openDispatch — validating·reviewing 은 거절한다(회귀)', () => {
  const asAwaitingVerdict = (status: 'validating' | 'reviewing') => {
    const { s, taskId, dispatchId } = seed()
    const state: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status } : t)),
      dispatches: s.dispatches.map((d) =>
        d.id === dispatchId ? { ...d, outcome: 'succeeded' as const, endedAt: NOW } : d
      )
    }
    return { state, taskId }
  }
  it('validating 인 Task 에는 새 Dispatch 를 열 수 없다', () => {
    const { state, taskId } = asAwaitingVerdict('validating')
    const r = openDispatch(
      state,
      { taskId, provider: 'codex', accountId: 'acc1', sessionId: 'sess2', cwd: 'D:/p', specPath: '' },
      LATER
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('awaiting a verdict')
  })
  it('reviewing 인 Task 도 같다', () => {
    const { state, taskId } = asAwaitingVerdict('reviewing')
    const r = openDispatch(
      state,
      { taskId, provider: 'codex', accountId: 'acc1', sessionId: 'sess2', cwd: 'D:/p', specPath: '' },
      LATER
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('awaiting a verdict')
  })
  // seed() 의 Run 은 convergence 를 켜지 않는다 — 이 거절이 지키는 것은 검증·검토 자체(D12 이전부터
  // 있었다)이지 완료 수렴이 아니다. 이 테스트가 바로 그 회귀를 막는다: convergence 없는 Run 에서도
  // 코디네이터가 검사 중인 Task 에 두 번째 워커를 얹지 못해야 한다.
  it('convergence 가 없는 Run 에서도 거절한다 — 이 문은 완료 수렴보다 먼저부터 있었다', () => {
    const { state, taskId } = asAwaitingVerdict('validating')
    expect(state.jobs[0].convergence).toBeUndefined()
    const r = openDispatch(
      state,
      { taskId, provider: 'codex', accountId: 'acc1', sessionId: 'sess2', cwd: 'D:/p', specPath: '' },
      LATER
    )
    expect(r.ok).toBe(false)
  })
  // repair.ts 의 repairOnce 가 이 openDispatch 를 부르는 것은 gate-resolve 가 이미 blocked ->
  // pending(또는 ready) 으로 풀어 둔 Task 에서다 — validating·reviewing 이 아니므로 이 거절과
  // 무관하다는 것을 확인한다(가정하지 않는다).
  it('pending·ready 인 Task 는 영향받지 않는다 — repairOnce 가 여는 자리', () => {
    const { s, taskId } = seed()
    const pending: OrchState = {
      ...s,
      dispatches: [],
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status: 'pending' as const } : t))
    }
    const r = openDispatch(
      pending,
      { taskId, provider: 'codex', accountId: 'acc1', sessionId: 'sess2', cwd: 'D:/p', specPath: '', ignoreCircuit: true },
      LATER
    )
    expect(r.ok).toBe(true)
  })
})

describe('검증을 거치는 전이', () => {
  /** seed() 가 만드는 Task 에 검증 구성을 달아 준다 — seed 자체는 건드리지 않는다 */
  const withValidate = (s: OrchState, taskId: string, extra: Partial<Task> = {}): OrchState => ({
    ...s,
    tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigId: 'cfg1', ...extra } : t))
  })
  const done = (taskId: string, dispatchId: string, outcome: 'succeeded' | 'failed') => ({
    taskId, dispatchId, outcome, subject: 's', body: 'b'
  })

  it('검증이 걸린 Task 는 worker_done(succeeded) 에 validating 으로 간다', () => {
    const { s, taskId, dispatchId } = seed()
    const r = unwrap(applyWorkerDone(withValidate(s, taskId), done(taskId, dispatchId, 'succeeded'), NOW) as never)
    expect(r.state.tasks[0].status).toBe('validating')
  })

  it('검증이 없으면 지금처럼 completed 로 간다', () => {
    const { s, taskId, dispatchId } = seed()
    const r = unwrap(applyWorkerDone(s, done(taskId, dispatchId, 'succeeded'), NOW) as never)
    expect(r.state.tasks[0].status).toBe('completed')
  })

  // 워커가 실패했다는데 검증할 이유가 없다
  it('worker_done(failed) 는 검증이 걸려 있어도 failed 로 간다', () => {
    const { s, taskId, dispatchId } = seed()
    const r = unwrap(applyWorkerDone(withValidate(s, taskId), done(taskId, dispatchId, 'failed'), NOW) as never)
    expect(r.state.tasks[0].status).toBe('failed')
  })

  // **회로 차단이 걸리려면 이것이 필요하다.** 성공 보고에 카운터를 0 으로 되돌리면, 이어진 검증
  // 실패가 1 을 만들고 다음 시도도 0 -> 1 이라 FAILURE_LIMIT 에 닿을 수 없다
  it('validating 으로 갈 때 consecutiveFailures 를 초기화하지 않는다', () => {
    const { s, taskId, dispatchId } = seed()
    const withCount = withValidate(s, taskId, { consecutiveFailures: 2 })
    const r = unwrap(applyWorkerDone(withCount, done(taskId, dispatchId, 'succeeded'), NOW) as never)
    expect(r.state.tasks[0].consecutiveFailures).toBe(2)
  })

  // **선택적 의존성은 무해하게 저하해야 한다.** 검증기가 없는 배선에서 validating 으로 보내면
  // 결과를 가져다줄 것이 아무것도 없어 Task 가 영원히 validating 이고, recomputeReady 는 completed
  // 만 승격시키므로 그 의존 서브트리 전체가 pending 에 멈춘다 — 앱 재시작 말고는 회복 수단이 없다.
  it('canValidate 가 false 면 검증이 걸려 있어도 곧바로 completed 로 간다', () => {
    const { s, taskId, dispatchId } = seed()
    const r = unwrap(
      applyWorkerDone(
        withValidate(s, taskId),
        { ...done(taskId, dispatchId, 'succeeded'), canValidate: false },
        NOW
      ) as never
    )
    expect(r.state.tasks[0].status).toBe('completed')
  })

  // 검증 없이 completed 에 도달한 것이므로 카운터도 그때와 똑같이 초기화된다
  it('canValidate 가 false 면 consecutiveFailures 도 초기화한다', () => {
    const { s, taskId, dispatchId } = seed()
    const withCount = withValidate(s, taskId, { consecutiveFailures: 2 })
    const r = unwrap(
      applyWorkerDone(
        withCount,
        { ...done(taskId, dispatchId, 'succeeded'), canValidate: false },
        NOW
      ) as never
    )
    expect(r.state.tasks[0].consecutiveFailures).toBe(0)
  })

  // 인자를 모르는 순수 계층의 호출자에게는 지금까지의 동작이 유지된다
  it('canValidate 를 주지 않으면 검증이 걸린 Task 는 validating 으로 간다', () => {
    const { s, taskId, dispatchId } = seed()
    const r = unwrap(
      applyWorkerDone(withValidate(s, taskId), { ...done(taskId, dispatchId, 'succeeded'), canValidate: true }, NOW) as never
    )
    expect(r.state.tasks[0].status).toBe('validating')
  })

  it('검증 없이 completed 로 갈 때는 초기화한다', () => {
    const { s, taskId, dispatchId } = seed()
    const withCount: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, consecutiveFailures: 2 } : t))
    }
    const r = unwrap(applyWorkerDone(withCount, done(taskId, dispatchId, 'succeeded'), NOW) as never)
    expect(r.state.tasks[0].consecutiveFailures).toBe(0)
  })
})

describe('applyValidationResult', () => {
  /** worker_done 까지 흘려 Task 를 validating 으로 만든 상태 */
  const validating = (extra: Partial<Task> = {}): { s: OrchState; taskId: string } => {
    const { s, taskId, dispatchId } = seed()
    const armed: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigId: 'cfg1', ...extra } : t))
    }
    const r = unwrap(
      applyWorkerDone(armed, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never
    )
    return { s: r.state, taskId }
  }

  it('종료 코드 0 이면 completed 이고 카운터를 초기화한다', () => {
    const { s, taskId } = validating({ consecutiveFailures: 2 })
    const r = unwrap(applyValidationResult(s, { taskId, results: one(0, 'ok') }, NOW) as never)
    expect(r.state.tasks[0].status).toBe('completed')
    expect(r.state.tasks[0].consecutiveFailures).toBe(0)
  })

  it('종료 코드가 0 이 아니면 failed 이고 카운터가 오른다', () => {
    const { s, taskId } = validating({ consecutiveFailures: 1 })
    const r = unwrap(applyValidationResult(s, { taskId, results: one(1, '실패 로그') }, NOW) as never)
    expect(r.state.tasks[0].status).toBe('failed')
    expect(r.state.tasks[0].consecutiveFailures).toBe(2)
  })

  // 재시도하는 워커가 무엇이 틀렸는지 읽을 수 있어야 한다
  it('실패하면 출력을 result 에 담는다', () => {
    const { s, taskId } = validating()
    const r = unwrap(applyValidationResult(s, { taskId, results: one(1, '실패 로그') }, NOW) as never)
    expect(r.state.tasks[0].result).toContain('실패 로그')
  })

  // 호환성 — 코디네이터가 읽는 status 메시지는 validator 가 잡은 출력을 그대로 싣는다. 출력 꼬리를 벗기는
  // 자리가 validator 가 아니라 **기록 직전**인 이유가 이것이다: validator 에서 빼면 이 문구가 바뀐다.
  it('통과해도 status 메시지 body 는 출력을 싣는다 — 벗기는 것은 기록에서만', () => {
    const { s, taskId } = validating()
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: one(0, '통과 로그') }, NOW) as never)
    expect(r.state.messages.at(-1)?.subject).toBe('validation passed')
    expect(r.state.messages.at(-1)?.body).toContain('통과 로그')
    expect(r.value.checks?.[0]).not.toHaveProperty('outputTail')
  })

  // **이것이 요점이다** — 검증되지 않은 결과 위에 다음 작업이 쌓이면 안 된다
  it('의존 Task 는 검증이 통과해야 ready 가 된다', () => {
    const { s, taskId } = validating()
    const next = unwrap<{ id: string }>(
      createTask(s, { runId: s.runs[0].id, title: 'next', spec: 'x', deps: [taskId] }, NOW) as never
    )
    expect(next.state.tasks[1].status).toBe('pending')
    const done = unwrap(applyValidationResult(next.state, { taskId, results: one(0, '') }, NOW) as never)
    expect(done.state.tasks[1].status).toBe('ready')
  })

  // **C1 — 코디네이터를 깨우는 수단은 메시지뿐이다.** check 는 nextDelivery 를 통해 s.messages 만
  // 읽으므로, 메시지가 없으면 검증이 Task 를 failed 로 보냈다는 사실이 코디네이터에게 영원히
  // 도착하지 않는다. 그 코디네이터가 받은 마지막 소식은 "워커가 성공했다"다.
  it('실패하면 종료 코드와 출력을 담은 status 메시지를 붙인다', () => {
    const { s, taskId } = validating()
    const r = unwrap(applyValidationResult(s, { taskId, results: one(2, '실패 로그') }, NOW) as never)
    const m = r.state.messages[r.state.messages.length - 1]
    expect(m.type).toBe('status')
    expect(m.taskId).toBe(taskId)
    expect(m.runId).toBe(s.runs[0].id)
    expect(m.subject).toBe('validation failed')
    expect(m.body).toContain('exitCode=2')
    expect(m.body).toContain('실패 로그')
  })

  // 통과도 알려야 한다 — 의존 Task 가 풀린 것을 모르면 코디네이터는 다음 Task 를 띄우지 않는다
  it('통과해도 status 메시지를 붙인다', () => {
    const { s, taskId } = validating()
    const r = unwrap(applyValidationResult(s, { taskId, results: one(0, 'ok') }, NOW) as never)
    const m = r.state.messages[r.state.messages.length - 1]
    expect(m.type).toBe('status')
    expect(m.subject).toBe('validation passed')
    expect(m.taskId).toBe(taskId)
  })

  // 메시지는 미배달 상태로 붙어야 nextDelivery 가 배치를 만든다 — deliveryId 가 이미 있으면
  // check 가 그것을 건너뛰고 코디네이터는 그대로 잠들어 있는다
  it('붙은 메시지는 nextDelivery 의 배치에 들어간다', () => {
    const { s, taskId } = validating()
    const r = unwrap(applyValidationResult(s, { taskId, results: one(1, 'x') }, NOW) as never)
    const d = unwrap<{ messages: { subject: string }[] }>(
      nextDelivery(r.state, { runId: s.runs[0].id, types: ['status'] }, NOW) as never
    )
    expect(d.value.messages.map((m) => m.subject)).toContain('validation failed')
  })

  it('validating 이 아닌 Task 는 거절한다', () => {
    const { s, taskId } = seed()
    const r = applyValidationResult(s, { taskId, results: one(0, '') }, NOW)
    expect(r.ok).toBe(false)
  })

  // 거절된 호출은 메시지도 남기지 않는다 — 거절인데 코디네이터를 깨우면 안 된다
  it('거절되면 메시지도 붙지 않는다', () => {
    const { s, taskId } = validating()
    const settled = unwrap(applyValidationResult(s, { taskId, results: one(0, '') }, NOW) as never)
    const before = settled.state.messages.length
    const again = applyValidationResult(settled.state, { taskId, results: one(1, '') }, NOW)
    expect(again.ok).toBe(false)
    expect(settled.state.messages).toHaveLength(before)
  })

  it('없는 Task 는 거절한다', () => {
    const { s } = validating()
    const r = applyValidationResult(s, { taskId: 'nope', results: one(0, '') }, NOW)
    expect(r.ok).toBe(false)
  })
})

describe('applyValidationResult — a plugin check (plugin Phase 5 C9, C10)', () => {
  /** A Task validating with [npm-test, plugin:d, lint], with or without a convergence policy */
  const armed = (convergence: boolean, extra: Partial<Task> = {}): { s: OrchState; taskId: string } => {
    const { s, taskId, dispatchId } = seed()
    const on: OrchState = {
      ...s,
      jobs: s.jobs.map((j) => (convergence ? { ...j, convergence: {} } : j)),
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigIds: ['npm-test', 'plugin:d', 'lint'], ...extra } : t))
    }
    const r = unwrap(applyWorkerDone(on, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    return { s: r.state, taskId }
  }
  const round = (plugin: CheckResult): CheckResult[] => [
    { configId: 'npm-test', name: 'Tests', status: 'passed', exitCode: 0, outputTail: 'ok' },
    plugin,
    { configId: 'lint', name: 'lint', status: 'not-run' }
  ]
  const unavailable: CheckResult = { configId: 'plugin:d', name: 'D', status: 'error', summary: 'service down' }

  for (const convergence of [false, true])
    it(`puts a check that could not be made to a person${convergence ? ' in a convergence Job' : ''}, spending nothing`, () => {
      const { s, taskId } = armed(convergence, { consecutiveFailures: 1 })
      const r = unwrap<Task>(applyValidationResult(s, { taskId, results: round(unavailable), repair: SAME }, NOW) as never)
      expect(r.value.status).toBe('blocked')
      expect(r.value.consecutiveFailures).toBe(1)
      expect(r.value.checks?.[1]).toEqual(unavailable)
      expect(r.value.checkHistory?.['plugin:d']).toBeUndefined()
      expect(r.state.dispatches.filter((d) => d.repair !== undefined)).toEqual([])
      const gate = r.state.gates.find((g) => g.taskId === taskId && g.status === 'open')!
      expect(gate.kind).toBe('check-unavailable')
      expect(gate.options).toEqual(['retry', 'skip-check', 'mark-failed'])
      expect(gate.question).toBe('The check could not be made: D: service down')
    })

  // PE-B part 2: a check that ran but could not tell asks the same question with the same answers, in its own words
  for (const convergence of [false, true])
    it(`puts a check that could not tell to a person in its own words${convergence ? ' in a convergence Job' : ''}, spending nothing`, () => {
      const { s, taskId } = armed(convergence, { consecutiveFailures: 1 })
      const unknown: CheckResult = { configId: 'plugin:d', name: 'Sonar', status: 'error', unknown: true, summary: 'still pending after 30 minutes (the plugin said: queued)' }
      const r = unwrap<Task>(applyValidationResult(s, { taskId, results: round(unknown), repair: SAME }, NOW) as never)
      expect(r.value.status).toBe('blocked')
      expect(r.value.consecutiveFailures).toBe(1)
      expect(r.value.checks?.[1]).toEqual(unknown)
      expect(r.state.dispatches.filter((d) => d.repair !== undefined)).toEqual([])
      const gate = r.state.gates.find((g) => g.taskId === taskId && g.status === 'open')!
      expect(gate.kind).toBe('check-unavailable')
      expect(gate.options).toEqual(['retry', 'skip-check', 'mark-failed'])
      expect(gate.question).toBe('The check could not tell whether this work passes: Sonar: still pending after 30 minutes (the plugin said: queued)')
      expect(unwrap<Task>(applyValidationResult(s, { taskId, results: round(unknown), lang: 'ko' }, NOW) as never).state.gates.find((g) => g.taskId === taskId)!.question).toBe(
        t('ko', 'jobs.checks.gate.unknown', { check: 'Sonar', reason: unknown.summary! })
      )
    })

  // 5b final review M8: a question is one line in every list it shows in, whatever line breaks the plugin's reason holds
  it('puts the reason on one line in the question', () => {
    const { s, taskId } = armed(false)
    const multi: CheckResult = { ...unavailable, summary: 'git diff failed:\n  fatal: not a git repository\r\n' }
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: round(multi) }, NOW) as never)
    expect(r.state.gates.find((g) => g.taskId === taskId)!.question).toBe('The check could not be made: D: git diff failed: fatal: not a git repository')
    expect(r.value.checks?.[1].summary).toBe(multi.summary)
  })

  it('asks in the app’s language', () => {
    const { s, taskId } = armed(false)
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: round(unavailable), lang: 'ko' }, NOW) as never)
    expect(r.state.gates.find((g) => g.taskId === taskId)!.question).toBe('검사를 할 수 없었습니다: D: service down')
  })

  for (const convergence of [false, true])
    it(`counts a check a person skipped as no failure${convergence ? ' in a convergence Job' : ''}`, () => {
      const { s, taskId } = armed(convergence)
      const results: CheckResult[] = [
        { configId: 'npm-test', name: 'Tests', status: 'passed', exitCode: 0 },
        { configId: 'plugin:d', name: 'D', status: 'not-run', skipped: true, summary: 'Skipped by a person: service down' },
        { configId: 'lint', name: 'lint', status: 'passed', exitCode: 0 }
      ]
      const r = unwrap<Task>(applyValidationResult(s, { taskId, results, repair: SAME }, NOW) as never)
      expect(r.value.status).toBe('completed')
      expect(r.value.checks?.[1]).toMatchObject({ skipped: true, status: 'not-run' })
    })

  // 5a final review M3: the coordinator reads this; a skipped check did not pass
  it('tells the coordinator how many checks passed and how many a person skipped', () => {
    const { s, taskId } = armed(true)
    const results: CheckResult[] = [
      { configId: 'npm-test', name: 'Tests', status: 'passed', exitCode: 0 },
      { configId: 'plugin:d', name: 'D', status: 'not-run', skipped: true, summary: 'Skipped by a person: service down' },
      { configId: 'lint', name: 'lint', status: 'passed', exitCode: 0 }
    ]
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results, repair: SAME }, NOW) as never)
    expect(r.state.messages.at(-1)?.subject).toBe('2 of 3 checks passed, 1 skipped by a person: D')
  })

  // 5a final review M4: the results a skipped round carried were recorded in its first verdict already
  it('records in the history only the checks the resumed round ran', () => {
    const armedState = armed(false, { checkHistory: { 'npm-test': ['passed'] } })
    const taskId = armedState.taskId
    const dispatchId = armedState.s.dispatches.find((d) => d.taskId === taskId)!.id
    const done: CheckResult[] = [
      { configId: 'npm-test', name: 'Tests', status: 'passed', exitCode: 0 },
      { configId: 'plugin:d', name: 'D', status: 'not-run', skipped: true, summary: 'Skipped by a person: service down' }
    ]
    const s: OrchState = {
      ...armedState.s,
      tasks: armedState.s.tasks.map((t) => (t.id === taskId ? { ...t, checkResume: { dispatchId, done, rest: ['lint'] } } : t))
    }
    const results: CheckResult[] = [...done, { configId: 'lint', name: 'lint', status: 'passed', exitCode: 0 }]
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results }, NOW) as never)
    expect(r.value.checkHistory).toEqual({ 'npm-test': ['passed'], lint: ['passed'] })
  })

  it('tells the coordinator what a failed plugin check found, without convergence', () => {
    const { s, taskId } = armed(false)
    const failed: CheckResult = { configId: 'plugin:d', name: 'D', status: 'failed', summary: '1 leftover', diagnostics: [{ file: 'src/a.js', line: 3, message: 'adds console.log' }] }
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: round(failed) }, NOW) as never)
    expect(r.value.status).toBe('failed')
    expect(r.value.result).toContain('1 leftover\nsrc/a.js:3 adds console.log')
    expect(r.state.messages.at(-1)?.body).toContain('src/a.js:3 adds console.log')
    expect(r.value.lastFailure).toBe('D failed: 1 leftover')
  })

  // 5d (performance review H1): a passed plugin check keeps no findings, as a passed command check keeps no output (U2)
  it('keeps no findings of a passed plugin check, and a failed one’s with their count', () => {
    const { s, taskId } = armed(false)
    const lint: CheckResult = { configId: 'lint', name: 'lint', status: 'passed', exitCode: 0 }
    const tests: CheckResult = { configId: 'npm-test', name: 'Tests', status: 'passed', exitCode: 0 }
    const passed: CheckResult = {
      configId: 'plugin:d',
      name: 'D',
      status: 'passed',
      summary: '30 warnings',
      externalUrl: 'https://x.example/r',
      diagnostics: [{ message: 'w', severity: 'warning' }],
      diagnosticsTotal: 30
    }
    const p = unwrap<Task>(applyValidationResult(s, { taskId, results: [tests, passed, lint] }, NOW) as never)
    expect(p.value.checks?.find((c) => c.configId === 'plugin:d')).toEqual({
      configId: 'plugin:d',
      name: 'D',
      status: 'passed',
      summary: '30 warnings',
      externalUrl: 'https://x.example/r'
    })
    const again = armed(false)
    const failed: CheckResult = { ...passed, status: 'failed', summary: '30 leftovers' }
    const f = unwrap<Task>(applyValidationResult(again.s, { taskId: again.taskId, results: round(failed) }, NOW) as never)
    expect(f.value.checks?.find((c) => c.configId === 'plugin:d')).toMatchObject({ diagnostics: [{ message: 'w' }], diagnosticsTotal: 30 })
  })

  it('clears the skipped round’s bookkeeping once the round is recorded', () => {
    const { s, taskId } = armed(false, { checkResume: { dispatchId: 'dsp_any', done: [], rest: ['lint'] } })
    const results: CheckResult[] = [{ configId: 'lint', name: 'lint', status: 'passed', exitCode: 0 }]
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results }, NOW) as never)
    expect(r.value).not.toHaveProperty('checkResume')
  })
})

describe('applyValidationResult — convergence', () => {
  /** convergence Run 에 check 둘이 걸린 Task 를 validating 까지 보낸 상태 */
  const armed = (
    extra: Partial<Task> = {},
    runExtra: Partial<import('./types').Job> = {}
  ): { s: OrchState; taskId: string; dispatchId: string } => {
    const { s, taskId, dispatchId } = seed()
    // 수렴 정책은 계획의 것이다 — 회차에 얹으면 policyOf 가 보지 못한다
    const on: OrchState = {
      ...s,
      jobs: s.jobs.map((j) => ({ ...j, convergence: {}, ...runExtra })),
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigIds: ['cfg1', 'cfg2'], ...extra } : t))
    }
    const r = unwrap(applyWorkerDone(on, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    return { s: r.state, taskId, dispatchId }
  }
  const two = (a: 0 | 1, b: 0 | 1 | null): CheckResult[] => [
    { configId: 'cfg1', name: 'Typecheck', status: a === 0 ? 'passed' : 'failed', exitCode: a, outputTail: a ? 'TS2322' : '' },
    b === null
      ? { configId: 'cfg2', name: 'Tests', status: 'not-run' }
      : { configId: 'cfg2', name: 'Tests', status: b === 0 ? 'passed' : 'failed', exitCode: b, outputTail: b ? '2 failed' : '' }
  ]

  it('전부 통과하면 completed 이고 checks 를 기록한다', () => {
    const { s, taskId } = armed()
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(0, 0), repair: SAME }, NOW) as never)
    expect(r.value.status).toBe('completed')
    expect(r.value.checks?.map((c) => c.status)).toEqual(['passed', 'passed'])
    expect(r.value.checkHistory).toEqual({ cfg1: ['passed'], cfg2: ['passed'] })
    expect(r.state.messages.at(-1)?.subject).toBe('All 2 checks passed')
  })

  it('says the one check passed, not "All 1 checks"', () => {
    const { s, taskId } = armed({ validateConfigIds: ['cfg1'] })
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: [two(0, 0)[0]], repair: SAME }, NOW) as never)
    expect(r.value.status).toBe('completed')
    expect(r.state.messages.at(-1)?.subject).toBe('The check passed')
  })

  it('하나가 실패하면 같은 세션에 repair Dispatch 를 열고 Task 는 dispatched 다 — failed 를 거치지 않는다', () => {
    const { s, taskId, dispatchId } = armed()
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(1, null), repair: SAME }, NOW) as never)
    expect(r.value.status).toBe('dispatched')
    expect(r.value.consecutiveFailures).toBe(1)
    const repair = r.state.dispatches.find((d) => d.repair)
    expect(repair).toMatchObject({ taskId, repair: 'check-failure', retryOf: dispatchId, sessionId: 'sess1', cwd: 'D:/p', provider: 'codex', accountId: 'acc1', workerState: 'ready' })
    expect(repair?.endedAt).toBeUndefined()
    const msg = r.state.messages.at(-1)!
    expect(msg.subject).toBe('Checks failed: Typecheck (1 of 2 ran)')
    expect(msg.body).toContain('repair 1 of 3')
    expect(msg.body).toContain('Do not start a worker for it')
    expect(msg.body).not.toContain('--retry-of')
  })

  it('a failed round is remembered as lastFailure, and a later pass does not forget it', () => {
    const { s, taskId } = armed()
    const failed = unwrap<Task>(applyValidationResult(s, { taskId, results: two(1, null), repair: SAME }, NOW) as never)
    expect(failed.value.lastFailure).toBe('Typecheck failed (exit 1): TS2322')
    const back: OrchState = {
      ...failed.state,
      tasks: failed.state.tasks.map((t) => (t.id === taskId ? { ...t, status: 'validating' as const } : t))
    }
    const passed = unwrap<Task>(applyValidationResult(back, { taskId, results: two(0, 0), repair: SAME }, NOW) as never)
    expect(passed.value.status).toBe('completed')
    expect(passed.value.lastFailure).toBe('Typecheck failed (exit 1): TS2322')
  })

  it('a Task copied into a new Run starts without lastFailure', () => {
    const { s, taskId } = seed()
    const marked: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, lastFailure: 'Typecheck failed (exit 1): TS2322' } : t))
    }
    const next = unwrap<{ id: string }>(startJobRun(marked, marked.jobs[0].id, NOW) as never)
    const copies = next.state.tasks.filter((t) => t.runId === next.value.id)
    expect(copies.length).toBeGreaterThan(0)
    for (const c of copies) expect(c).not.toHaveProperty('lastFailure')
  })

  it('fresh 대상이면 placeholder 세션으로 연다', () => {
    const { s, taskId } = armed()
    const r = unwrap<Task>(
      applyValidationResult(s, { taskId, results: two(1, null), repair: { kind: 'fresh', cwd: 'D:/p', provider: 'codex', accountId: 'acc1' } }, NOW) as never
    )
    expect(r.state.dispatches.find((d) => d.repair)?.sessionId).toMatch(/^pending:/)
  })

  // 설계 G2(명세 §40). 시간이 횟수보다 앞이다 — 넘었으면 횟수가 남아 있어도 새 수리를 열지 않는다
  it('시간 예산을 넘기면 횟수가 남아 있어도 소진 Gate 다', () => {
    const { s, taskId } = armed({}, { convergence: { maxTotalMinutes: 30 } })
    // 시계는 validating 이 된 NOW 에 찍혔다. 그로부터 31분 뒤의 판정.
    const late = new Date(Date.parse(NOW) + 31 * 60_000).toISOString()
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(0, 1), repair: SAME }, late) as never)
    expect(r.value.status).toBe('blocked')
    const gate = r.state.gates.at(-1)!
    expect(gate.kind).toBe('convergence-exhausted')
    expect(gate.options).toEqual(['retry-once', 'mark-failed'])
    expect(gate.question).toContain('30')
    // 예산이 남아 있는데도 수리를 열지 않았다
    expect(r.state.dispatches.filter((d) => d.repair)).toHaveLength(0)
  })

  it('시간 예산 안이면 평소대로 수리를 연다', () => {
    const { s, taskId } = armed({}, { convergence: { maxTotalMinutes: 30 } })
    const soon = new Date(Date.parse(NOW) + 5 * 60_000).toISOString()
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(0, 1), repair: SAME }, soon) as never)
    expect(r.value.status).toBe('dispatched')
    expect(r.state.dispatches.filter((d) => d.repair)).toHaveLength(1)
  })

  // 멈춤은 시간 소진보다도 앞이다 — 사람이 끈 것이 예산 이야기보다 먼저다
  it('사람이 멈췄으면 시간을 넘겼어도 멈춤 Gate 다', () => {
    const { s, taskId } = armed({ convergenceOff: true }, { convergence: { maxTotalMinutes: 1 } })
    const late = new Date(Date.parse(NOW) + 99 * 60_000).toISOString()
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(0, 1), repair: SAME }, late) as never)
    expect(r.state.gates.at(-1)!.kind).toBe('convergence-blocked')
  })

  it('시계는 처음 validating 이 될 때 한 번만 찍힌다', () => {
    const { s, taskId } = armed()
    const first = s.tasks.find((t) => t.id === taskId)!.convergenceStartedAt
    expect(first).toBe(NOW)
    // 한 라운드 실패 뒤 다시 validating 이 되어도 그대로여야 한다
    const later = new Date(Date.parse(NOW) + 10 * 60_000).toISOString()
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(0, 1), repair: SAME }, later) as never)
    expect(r.state.tasks.find((t) => t.id === taskId)!.convergenceStartedAt).toBe(first)
  })

  it('k 번째 실패가 maxFixAttempts 를 넘으면 소진 Gate 다 — 기본 3 이면 네 번째 실패', () => {
    const { s, taskId } = armed({ consecutiveFailures: 3 })
    // repairCountOf 가 세는 것은 실제로 연 repair Dispatch 다(Important 수정) — 이 테스트가 뜻있게
    // "예산까지 세 번 고쳤다" 를 확인하도록, consecutiveFailures=3 에 맞춰 실제로 repair Dispatch
    // 셋을 만들어 둔다.
    const withHistory: OrchState = {
      ...s,
      dispatches: [
        ...s.dispatches,
        ...[1, 2, 3].map((n) => ({ ...s.dispatches[0], id: `dsp_r${n}`, repair: 'check-failure' as const, outcome: 'failed' as const, endedAt: NOW }))
      ]
    }
    const r = unwrap<Task>(applyValidationResult(withHistory, { taskId, results: two(0, 1), repair: SAME }, NOW) as never)
    expect(r.value.status).toBe('blocked')
    expect(r.value.consecutiveFailures).toBe(4)
    const gate = r.state.gates.at(-1)!
    expect(gate.kind).toBe('convergence-exhausted')
    expect(gate.options).toEqual(['retry-once', 'mark-failed'])
    expect(gate.question).toContain('3')
    expect(gate.question).toContain('Tests')
    expect(r.state.dispatches.filter((d) => d.repair)).toHaveLength(3)
  })

  it('세 번째 실패까지는 repair 를 연다', () => {
    const { s, taskId } = armed({ consecutiveFailures: 2 })
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(0, 1), repair: SAME }, NOW) as never)
    expect(r.value.status).toBe('dispatched')
    expect(r.state.messages.at(-1)?.body).toContain('repair 3 of 3')
  })

  it('convergenceOff 인 Task 의 실패는 Gate(convergence-blocked)다', () => {
    const { s, taskId } = armed({ convergenceOff: true })
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(1, null), repair: SAME }, NOW) as never)
    expect(r.value.status).toBe('blocked')
    expect(r.state.gates.at(-1)?.kind).toBe('convergence-blocked')
    expect(r.state.dispatches.some((d) => d.repair)).toBe(false)
  })

  it('멈춘 Run 의 실패는 repair 를 열지 않고 Gate 다', () => {
    const { s, taskId } = armed({}, { paused: true })
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(1, null), repair: SAME }, NOW) as never)
    expect(r.value.status).toBe('blocked')
    expect(r.state.gates.at(-1)?.kind).toBe('convergence-blocked')
  })

  // 전체 브랜치 리뷰, Finding 4 — routeFailure 의 나머지 세 갈래(convergenceOff, paused, exhausted)와
  // openRepairDispatch 실패 갈래가 전부 Gate 를 여는데, repair 대상 자체가 없는 이 갈래만 err 로
  // 조용히 버렸었다. 그러면 부르는 쪽(server.ts)은 로그만 남기고 Task 는 validating 에 갇힌 채
  // 아무도 다시 보러 오지 않는다 — §18(4)가 닫으려 한 것과 같은 구멍이다. 오늘의 배선은 항상
  // `repair` 를 채워 넘기므로 이 갈래는 이제 닿지 않지만(순수 층은 배선을 믿지 않는다), 그래도
  // 나머지와 같은 모양으로 닫아 둔다.
  it('정책이 켜졌는데 repair 대상이 없으면 조용히 버리지 않고 Gate(repairFailed) 로 보낸다', () => {
    const { s, taskId } = armed()
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(1, null) }, NOW) as never)
    expect(r.value.status).toBe('blocked')
    const gate = r.state.gates.at(-1)!
    expect(gate.kind).toBe('convergence-blocked')
    expect(gate.question).toContain('no repair target was supplied')
    expect(r.state.dispatches.some((d) => d.repair)).toBe(false)
  })

  it('통과 뒤 검토가 걸려 있으면 reviewing 이고 카운터는 보존된다', () => {
    const { s, taskId } = armed({ reviewRequested: true, consecutiveFailures: 1 })
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(0, 0), repair: SAME }, NOW) as never)
    expect(r.value.status).toBe('reviewing')
    expect(r.value.consecutiveFailures).toBe(1)
  })

  it('fail→pass→fail 인 check 에 unstable 을 찍는다', () => {
    const { s, taskId } = armed({ checkHistory: { cfg2: ['failed', 'passed'] } })
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(0, 1), repair: SAME }, NOW) as never)
    expect(r.value.checks?.find((c) => c.configId === 'cfg2')?.unstable).toBe(true)
    expect(r.value.checks?.find((c) => c.configId === 'cfg1')?.unstable).toBeUndefined()
  })

  it('꺼진 Run 은 문구까지 지금과 같다', () => {
    const { s, taskId, dispatchId } = seed()
    const old: OrchState = { ...s, tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigIds: ['cfg1'] } : t)) }
    const v = unwrap(applyWorkerDone(old, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    const r = unwrap<Task>(applyValidationResult(v.state, { taskId, results: one(1, '실패 로그') }, NOW) as never)
    expect(r.value.status).toBe('failed')
    expect(r.value.result).toBe('validation failed (exit 1)\n실패 로그')
    expect(r.state.messages.at(-1)?.subject).toBe('validation failed')
    expect(r.state.messages.at(-1)?.body).toContain('Retry with worker-start --retry-of')
  })

  // **꺼진 Run 도 checks·checkHistory 를 기록한다**(UI 설계 U2, Plan 1 설계 §18-11) — `--validate` 만 쓰는
  // Run 의 Task 도 어느 검사가 깨졌는지 노드에 보여야 하고, 그 정보가 상태에 없으면 그릴 수 없다. 한때
  // "꺼진 Run 의 orchestration.json 은 커지지 않는다" 가 보장이었는데, 지금은 검사별 한 줄만큼 커지는 것을
  // 받아들이고 그 대신 통과한 검사의 출력 꼬리를 뺀다(아래 테스트).
  it('꺼진 Run 도 checks·checkHistory 를 기록한다', () => {
    const { s, taskId, dispatchId } = seed()
    const old: OrchState = { ...s, tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigIds: ['cfg1'] } : t)) }
    const v = unwrap(applyWorkerDone(old, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    const r = unwrap<Task>(applyValidationResult(v.state, { taskId, results: one(1, '실패 로그') }, NOW) as never)
    expect(r.value.status).toBe('failed')
    expect(r.value.checks?.map((c) => c.status)).toEqual(['failed'])
    expect(r.value.checks?.[0].outputTail).toBe('실패 로그')
    expect(r.value.checkHistory).toEqual({ cfg1: ['failed'] })
  })

  // 통과한 검사의 출력은 툴팁에 쓸모없고 상태 파일 용량의 대부분이다 — **키 자체를 뺀다**. `{ ...r, outputTail:
  // undefined }` 도 JSON 에는 안 남지만 메모리의 Task 와 toEqual 비교에 거짓 차이를 만든다. 실패한 검사의 것은
  // repair spec(coordinator.ts 의 repairSection)이 읽으므로 남는다.
  it('통과한 검사의 outputTail 은 키를 빼고, 실패한 검사의 것은 남긴다', () => {
    const { s, taskId } = armed()
    const results: CheckResult[] = [
      { configId: 'cfg1', name: 'Typecheck', status: 'passed', exitCode: 0, outputTail: '긴 통과 로그', tests: { passed: 12, failed: 0, skipped: 1 } },
      { configId: 'cfg2', name: 'Tests', status: 'failed', exitCode: 1, outputTail: '2 failed' }
    ]
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results, repair: SAME }, NOW) as never)
    expect(r.value.checks?.[0]).not.toHaveProperty('outputTail')
    expect(r.value.checks?.[0].tests).toEqual({ passed: 12, failed: 0, skipped: 1 })
    expect(r.value.checks?.[1].outputTail).toBe('2 failed')
  })

  // **Important #1 — repair Dispatch 를 열지 못해도 판정을 버리지 않는다.** 다른 Task 가 --terminal 로
  // 같은 sessionId 를 재사용하면 openRepairDispatch 의 sessionId 검사가 걸린다. 그때도 checks 와
  // consecutiveFailures+1 은 Task 에 남고, 판정은 조용히 사라지지 않고 Gate 가 된다.
  it('repair Dispatch 를 열 수 없으면 판정을 버리지 않고 Gate(repairFailed) 로 보낸다 — checks 는 남는다', () => {
    const { s, taskId } = armed()
    const runId = s.runs[0].id
    const other = unwrap<Task>(createTask(s, { runId, title: 'other', spec: 'x', deps: [] }, NOW) as never)
    // 다른 Task 가 같은 sessionId 로 이미 열린 Dispatch 를 쥐고 있다 — repair 가 재사용하려는 세션이다
    const elsewhere: Dispatch = {
      id: 'dsp_elsewhere',
      taskId: other.value.id,
      provider: 'codex',
      accountId: 'acc1',
      sessionId: 'sess1',
      cwd: 'D:/p',
      specPath: '',
      startedAt: NOW,
      workerState: 'ready',
      retained: false
    }
    const clashed: OrchState = { ...other.state, dispatches: [...other.state.dispatches, elsewhere] }
    const r = unwrap<Task>(applyValidationResult(clashed, { taskId, results: two(1, null), repair: SAME }, NOW) as never)
    expect(r.value.status).toBe('blocked')
    expect(r.value.consecutiveFailures).toBe(1)
    expect(r.value.checks?.map((c) => c.status)).toEqual(['failed', 'not-run'])
    const gate = r.state.gates.at(-1)!
    expect(gate.kind).toBe('convergence-blocked')
    expect(gate.question).toContain('sessionId already in use')
    expect(r.state.dispatches.some((d) => d.repair)).toBe(false)
  })

  // Minor — Gate 질문은 앱 언어로 그려진다
  // **문구가 아니라 언어를 고정한다.** 한때 이 테스트는 한국어 문장의 조각("완료 검사가", "수렴하지")을
  // 직접 적어 두었는데, 그 문구를 다듬은 커밋 하나에 그대로 깨졌다(1c63d9d — "수렴하지 않았습니다" 가
  // "통과하지 못했습니다" 가 된 자리다). 이 테스트가 지키려는 것은 특정 낱말이 아니라 lang 이 실제로
  // 카탈로그 선택에 쓰인다는 것이므로, 같은 키를 같은 인자로 렌더한 것과 비교하고 영어와 다름을 함께 본다.
  it('lang 을 주면 Gate 질문이 그 언어로 그려진다', () => {
    const { s, taskId } = armed({ consecutiveFailures: 3 })
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results: two(0, 1), repair: SAME, lang: 'ko' }, NOW) as never)
    const gate = r.state.gates.at(-1)!
    // 'Tests' 는 이 fixture 가 실패시킨 check 의 이름이다(two(0, 1) 의 cfg2), repairs 0 은 예산 밖이라
    // 이번 실패로는 repair 가 열리지 않았다는 뜻이다 — 둘 다 세 줄 위에서 읽히는 값이다.
    const rendered = (lang: 'ko' | 'en'): string =>
      t(lang, 'jobs.convergence.gate.exhausted', { repairs: 0, failures: 'Tests' })
    expect(gate.question).toBe(rendered('ko'))
    expect(gate.question).not.toBe(rendered('en'))
  })

  // Minor — failureSummary 의 나머지 두 갈래: timed-out check, blocking reviewIssue
  it('failureSummary 는 timed-out check 와 blocking reviewIssue 도 요약에 싣는다', () => {
    const { s, taskId } = armed({
      consecutiveFailures: 3,
      reviewIssues: [{ id: 'rvw1', severity: 'high', blocking: true, title: 'Session race', description: '' }]
    })
    const results: CheckResult[] = [
      { configId: 'cfg1', name: 'Typecheck', status: 'timed-out' },
      { configId: 'cfg2', name: 'Tests', status: 'not-run' }
    ]
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results, repair: SAME }, NOW) as never)
    const gate = r.state.gates.at(-1)!
    expect(gate.question).toContain('Typecheck')
    expect(gate.question).toContain('HIGH Session race')
  })

  // Minor — 요약할 것이 아무것도 없으면(failed·timed-out check 도, blocking 이슈도 없으면) '(no record)'
  it('요약할 실패가 없으면 (no record) 로 남는다', () => {
    const { s, taskId } = armed({ consecutiveFailures: 3 })
    const results: CheckResult[] = [
      { configId: 'cfg1', name: 'Typecheck', status: 'not-run' },
      { configId: 'cfg2', name: 'Tests', status: 'not-run' }
    ]
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results, repair: SAME }, NOW) as never)
    const gate = r.state.gates.at(-1)!
    expect(gate.question).toContain('(no record)')
  })

  // Minor — failedNames 가 비면(전부 not-run) 제목에 구멍이 남지 않는다
  it('실패한 check 이름이 없으면 제목이 콜론 구멍 없이 내려간다', () => {
    const { s, taskId } = armed({ consecutiveFailures: 0 })
    const results: CheckResult[] = [
      { configId: 'cfg1', name: 'Typecheck', status: 'not-run' },
      { configId: 'cfg2', name: 'Tests', status: 'not-run' }
    ]
    const r = unwrap<Task>(applyValidationResult(s, { taskId, results, repair: SAME }, NOW) as never)
    expect(r.state.messages.at(-1)?.subject).toBe('Checks failed (0 of 2 ran)')
  })
})

// **Important #2 — openRepairDispatch 는 지금까지 행복한 경로로만 간접 테스트됐다.** 다섯 개의 가드
// 조항을 각각 따로 고정한다. 예산·회로를 보지 않는다는 것이 그중 가장 중요하다 — 그것은 부르는
// 판정 함수의 일이고, 여기서 다시 보면 규칙이 두 곳에 있게 된다.
describe('openRepairDispatch', () => {
  /** seed() 의 Task 를 검증 대기로 보낸다. Dispatch 이력은 seed() 의 구현 Dispatch 하나뿐이고, 그것은
   *  applyWorkerDone 이 닫아 둔다 — retryOf 와 same-session 재사용의 근거다 */
  const toValidating = (): { s: OrchState; taskId: string; dispatchId: string } => {
    const { s, taskId, dispatchId } = seed()
    const armed: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigIds: ['cfg1'] } : t))
    }
    const r = unwrap(applyWorkerDone(armed, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    return { s: r.state, taskId, dispatchId }
  }

  it('validating·reviewing 이 아니면 거절한다', () => {
    const { s, taskId } = seed() // seed() 의 Task 는 아직 dispatched 다
    const r = openRepairDispatch(s, { taskId, reason: 'check-failure', target: SAME }, NOW)
    expect(r.ok).toBe(false)
  })

  it('이 Task 에 이미 열린 Dispatch 가 있으면 거절한다', () => {
    const { s, taskId } = toValidating()
    const extra: Dispatch = {
      id: 'dsp_extra',
      taskId,
      provider: 'codex',
      accountId: 'acc1',
      sessionId: 'sess2',
      cwd: 'D:/p',
      specPath: '',
      startedAt: NOW,
      workerState: 'ready',
      retained: false
    }
    const withOpen: OrchState = { ...s, dispatches: [...s.dispatches, extra] }
    const r = openRepairDispatch(withOpen, { taskId, reason: 'check-failure', target: SAME }, NOW)
    expect(r.ok).toBe(false)
  })

  it('대상 sessionId 를 다른 열린 Dispatch 가 쓰고 있으면 거절한다', () => {
    const { s, taskId } = toValidating()
    const elsewhere: Dispatch = {
      id: 'dsp_elsewhere',
      taskId: 'tsk_other',
      provider: 'codex',
      accountId: 'acc1',
      sessionId: 'sess1',
      cwd: 'D:/p',
      specPath: '',
      startedAt: NOW,
      workerState: 'ready',
      retained: false
    }
    const withTaken: OrchState = { ...s, dispatches: [...s.dispatches, elsewhere] }
    const r = openRepairDispatch(withTaken, { taskId, reason: 'check-failure', target: SAME }, NOW)
    expect(r.ok).toBe(false)
  })

  it('구현 Dispatch 가 아예 없으면 거절한다', () => {
    const { s, runId } = seed()
    const created = unwrap<Task>(createTask(s, { runId, title: 't2', spec: 's2', deps: [] }, NOW) as never)
    const forced: OrchState = {
      ...created.state,
      tasks: created.state.tasks.map((t) => (t.id === created.value.id ? { ...t, status: 'validating' as const } : t))
    }
    const r = openRepairDispatch(forced, { taskId: created.value.id, reason: 'check-failure', target: SAME }, NOW)
    expect(r.ok).toBe(false)
  })

  it('same-session 대상이면 그 세션을 그대로 재사용한다', () => {
    const { s, taskId, dispatchId } = toValidating()
    const r = unwrap<Dispatch>(openRepairDispatch(s, { taskId, reason: 'check-failure', target: SAME }, NOW) as never)
    expect(r.value.sessionId).toBe('sess1')
    expect(r.value.retryOf).toBe(dispatchId)
    expect(r.value.repair).toBe('check-failure')
    expect(r.value.workerState).toBe('ready')
  })

  it('fresh 대상이면 placeholder 세션을 새로 만든다', () => {
    const { s, taskId } = toValidating()
    const r = unwrap<Dispatch>(
      openRepairDispatch(
        s,
        { taskId, reason: 'check-failure', target: { kind: 'fresh', cwd: 'D:/p', provider: 'codex', accountId: 'acc1' } },
        NOW
      ) as never
    )
    expect(r.value.sessionId).toMatch(/^pending:/)
  })

  // 이것이 가장 중요하다 — 예산은 부르는 판정 함수가 이미 정했다. 여기서 다시 보면 규칙이 두 곳에
  // 있게 되고, 언젠가 갈라진다.
  it('consecutiveFailures 나 FAILURE_LIMIT 을 보지 않는다 — 예산은 부르는 쪽의 일이다', () => {
    const { s, taskId } = toValidating()
    const atLimit: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, consecutiveFailures: FAILURE_LIMIT + 5 } : t))
    }
    const r = unwrap<Dispatch>(openRepairDispatch(atLimit, { taskId, reason: 'check-failure', target: SAME }, NOW) as never)
    expect(r.value.taskId).toBe(taskId)
  })
})

describe('openDispatch — repair 와 ignoreCircuit', () => {
  it('repair 표시를 싣고, ignoreCircuit 이면 회로가 끊긴 Task 도 연다', () => {
    const { s, taskId, dispatchId } = seed()
    const done = unwrap(applyWorkerDone(s, { taskId, dispatchId, outcome: 'failed', subject: 's', body: 'b' }, NOW) as never)
    const tripped: OrchState = { ...done.state, tasks: done.state.tasks.map((t) => ({ ...t, consecutiveFailures: FAILURE_LIMIT })) }
    const refused = openDispatch(tripped, { taskId, provider: 'codex', accountId: 'acc1', sessionId: 'sess2', cwd: 'D:/p', specPath: '', retryOf: dispatchId, repair: 'check-failure' }, LATER)
    expect(refused.ok).toBe(false)
    const r = unwrap<Dispatch>(
      openDispatch(tripped, { taskId, provider: 'codex', accountId: 'acc1', sessionId: 'sess2', cwd: 'D:/p', specPath: '', retryOf: dispatchId, repair: 'check-failure', ignoreCircuit: true }, LATER) as never
    )
    expect(r.value.repair).toBe('check-failure')
  })
})

describe('createJob / createTask / startJobRun — convergence 칸', () => {
  it('createJob 은 convergence 를 싣고, 없으면 칸 자체가 없다', () => {
    const a = unwrap<import('./types').Job>(createJob(emptyState(), { objective: 'o', cwd: 'D:/p', convergence: { maxFixAttempts: 2 } }, NOW) as never)
    expect(a.value.convergence).toEqual({ maxFixAttempts: 2 })
    const b = unwrap<import('./types').Job>(createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW) as never)
    expect(b.value).not.toHaveProperty('convergence')
  })
  it('createTask 는 validateConfigIds 를 싣고 빈 배열은 싣지 않는다', () => {
    const { s, runId } = seed()
    const a = unwrap<Task>(createTask(s, { runId, title: 't', spec: 's', deps: [], validateConfigIds: ['x', 'y'] }, NOW) as never)
    expect(a.value.validateConfigIds).toEqual(['x', 'y'])
    const b = unwrap<Task>(createTask(s, { runId, title: 't', spec: 's', deps: [], validateConfigIds: [] }, NOW) as never)
    expect(b.value).not.toHaveProperty('validateConfigIds')
  })
  // 회차는 이제 정책을 복사하지 않는다 — 계획에 한 벌만 있고 policyOf 가 그것을 읽는다. 물려받는
  // 것은 Task 의 정의뿐이다.
  it('회차는 계획의 정의 Task 를 그대로 베낀다', () => {
    let { state: s } = unwrap<import('./types').Job>(
      createJob(emptyState(), { objective: 'o', cwd: 'D:/p', schedule: { kind: 'daily', time: '09:00' } as never, convergence: {} }, NOW) as never
    )
    const job = s.jobs[0]
    s = unwrap<Task>(createTask(s, { jobId: job.id, title: 't', spec: 's', deps: [], validateConfigIds: ['x'] }, NOW) as never).state
    const fired = unwrap<import('./types').JobRun>(startJobRun(s, job.id, LATER) as never)
    expect(fired.state.jobs[0].convergence).toEqual({})
    expect(fired.state.tasks.find((t) => t.runId === fired.value.id)?.validateConfigIds).toEqual(['x'])
  })
})

describe('reviewing', () => {
  /** seed() 가 만드는 Task 에 검토 요청을 달아 준다 — withValidate 와 같은 모양이다 */
  const withReview = (s: OrchState, taskId: string, extra: Partial<Task> = {}): OrchState => ({
    ...s,
    tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, reviewRequested: true, ...extra } : t))
  })
  const done = (taskId: string, dispatchId: string, outcome: 'succeeded' | 'failed') => ({
    taskId, dispatchId, outcome, subject: 's', body: 'b'
  })

  it('검토가 걸린 Task 는 성공 보고에 completed 가 아니라 reviewing 으로 간다', () => {
    const { s, taskId, dispatchId } = seed()
    const r = unwrap(
      applyWorkerDone(withReview(s, taskId), done(taskId, dispatchId, 'succeeded'), NOW) as never
    )
    expect(r.state.tasks[0].status).toBe('reviewing')
  })

  it('검토가 걸리지 않은 Task 는 지금과 똑같이 completed 로 간다', () => {
    const { s, taskId, dispatchId } = seed()
    const r = unwrap(applyWorkerDone(s, done(taskId, dispatchId, 'succeeded'), NOW) as never)
    expect(r.state.tasks[0].status).toBe('completed')
  })

  // 배선이 검토기를 주입하지 않은 경우 — reviewing 으로 보내면 꺼내 줄 것이 없어 그 자리에 멈춘다
  it('canReview: false 면 검토가 없는 Task 와 똑같이 동작한다', () => {
    const { s, taskId, dispatchId } = seed()
    const r = unwrap(
      applyWorkerDone(
        withReview(s, taskId),
        { ...done(taskId, dispatchId, 'succeeded'), canReview: false },
        NOW
      ) as never
    )
    expect(r.state.tasks[0].status).toBe('completed')
  })

  // 워커 자신이 안 됐다고 하는데 다른 에이전트에게 읽히는 것은 세션 낭비다
  it('워커가 실패를 보고하면 검토하지 않는다', () => {
    const { s, taskId, dispatchId } = seed()
    const r = unwrap(
      applyWorkerDone(withReview(s, taskId), done(taskId, dispatchId, 'failed'), NOW) as never
    )
    expect(r.state.tasks[0].status).toBe('failed')
  })

  // **검증이 먼저다.** 컴파일도 안 되는 코드를 읽으라고 세션을 태우지 않는다
  it('검증과 검토가 둘 다 걸리면 먼저 validating 으로 간다', () => {
    const { s, taskId, dispatchId } = seed()
    const armed = withReview(s, taskId, { validateConfigId: 'cfg1' })
    const r = unwrap(applyWorkerDone(armed, done(taskId, dispatchId, 'succeeded'), NOW) as never)
    expect(r.state.tasks[0].status).toBe('validating')
  })

  it('검증이 통과하면 completed 가 아니라 reviewing 으로 간다', () => {
    const { s, taskId, dispatchId } = seed()
    const armed = withReview(s, taskId, { validateConfigId: 'cfg1' })
    const toValidating = unwrap(
      applyWorkerDone(armed, done(taskId, dispatchId, 'succeeded'), NOW) as never
    )
    const r = unwrap(
      applyValidationResult(
        toValidating.state,
        { taskId, results: one(0, 'ok'), canReview: true },
        NOW
      ) as never
    )
    expect(r.state.tasks[0].status).toBe('reviewing')
  })

  // 이 셋이 이 슬라이스에서 가장 틀리기 쉬운 자리다
  it('reviewing 으로 갈 때 연속 실패 카운터를 초기화하지 않는다 (worker_done 경로)', () => {
    const { s, taskId, dispatchId } = seed()
    const armed = withReview(s, taskId, { consecutiveFailures: 2 })
    const r = unwrap(applyWorkerDone(armed, done(taskId, dispatchId, 'succeeded'), NOW) as never)
    expect(r.state.tasks[0].status).toBe('reviewing')
    expect(r.state.tasks[0].consecutiveFailures).toBe(2)
  })

  it('reviewing 으로 갈 때 연속 실패 카운터를 초기화하지 않는다 (검증 통과 경로)', () => {
    // applyValidationResult 는 지금 passed ? 0 : ... 로 초기화한다 — reviewing 으로 갈 때는 넘겨야
    // 한다. 안 그러면 검증은 통과하고 검토는 실패하는 Task 가 매 시도마다 0 -> 1 을 반복해
    // FAILURE_LIMIT 에 영원히 닿지 않는다
    const { s, taskId, dispatchId } = seed()
    const armed = withReview(s, taskId, { validateConfigId: 'cfg1', consecutiveFailures: 2 })
    const toValidating = unwrap(
      applyWorkerDone(armed, done(taskId, dispatchId, 'succeeded'), NOW) as never
    )
    const r = unwrap(
      applyValidationResult(toValidating.state, { taskId, results: one(0, 'ok') }, NOW) as never
    )
    expect(r.state.tasks[0].status).toBe('reviewing')
    expect(r.state.tasks[0].consecutiveFailures).toBe(2)
  })

  it('검증이 통과해 completed 로 갈 때는 카운터를 0 으로 되돌린다', () => {
    // 위 두 개의 반대 — 실제로 completed 에 도달할 때만 초기화한다
    const { s, taskId, dispatchId } = seed()
    const armed: OrchState = {
      ...s,
      tasks: s.tasks.map((t) =>
        t.id === taskId ? { ...t, validateConfigId: 'cfg1', consecutiveFailures: 2 } : t
      )
    }
    const toValidating = unwrap(
      applyWorkerDone(armed, done(taskId, dispatchId, 'succeeded'), NOW) as never
    )
    const r = unwrap(
      applyValidationResult(toValidating.state, { taskId, results: one(0, 'ok') }, NOW) as never
    )
    expect(r.state.tasks[0].status).toBe('completed')
    expect(r.state.tasks[0].consecutiveFailures).toBe(0)
  })
})

describe('blockForValidation', () => {
  it('Gate 를 열고 Task 를 blocked 로 보낸다', () => {
    const { s, taskId, dispatchId } = seed()
    const armed: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigId: 'cfg1' } : t))
    }
    const v = unwrap(
      applyWorkerDone(armed, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never
    )
    const r = unwrap<{ question: string }>(
      blockForValidation(v.state, { taskId, reason: '구성 cfg1 이 없습니다' }, NOW) as never
    )
    expect(r.state.tasks[0].status).toBe('blocked')
    expect(r.value.question).toBe('The checks could not be run: 구성 cfg1 이 없습니다')
    // Asked in the app's language where the caller has it
    const ko = unwrap<{ question: string }>(blockForValidation(v.state, { taskId, reason: 'cfg1', lang: 'ko' }, NOW) as never)
    expect(ko.value.question).toBe('검증을 실행할 수 없습니다: cfg1')
  })
})

describe('openReviewDispatch', () => {
  /** seed() 로 만든 Task 를 reviewing 까지 보낸 상태 — applyValidationResult 의 validating 헬퍼와
   *  같은 모양이다. worker_done 경로만 쓴다 — 검증을 거치는지는 이 describe 의 관심사가 아니다. */
  const reviewing = (extra: Partial<Task> = {}): { s: OrchState; taskId: string } => {
    const { s, taskId, dispatchId } = seed()
    const armed: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, reviewRequested: true, ...extra } : t))
    }
    const r = unwrap(
      applyWorkerDone(
        armed,
        { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' },
        NOW
      ) as never
    )
    return { s: r.state, taskId }
  }
  const review = (taskId: string, sessionId = 'sess2') => ({
    taskId,
    provider: 'claude' as const,
    accountId: 'acc2',
    sessionId,
    cwd: 'D:/p',
    specPath: 'D:/p/orch/specs/review.md'
  })

  it('reviewing 인 Task 에 review: true 인 Dispatch 를 연다', () => {
    const { s, taskId } = reviewing()
    const r = unwrap<{ id: string; taskId: string; review?: boolean }>(
      openReviewDispatch(s, review(taskId), NOW) as never
    )
    expect(r.value.taskId).toBe(taskId)
    expect(r.value.review).toBe(true)
  })

  // openDispatch 와 가장 크게 다른 점이다. 옮기면 의존 Task 를 막는 장치가 사라진다
  it('Task 를 dispatched 로 옮기지 않는다 — reviewing 그대로다', () => {
    const { s, taskId } = reviewing()
    const r = unwrap(openReviewDispatch(s, review(taskId), NOW) as never)
    expect(r.state.tasks.find((t) => t.id === taskId)!.status).toBe('reviewing')
  })

  it('stores the external reviewer snapshot, and no key at all when there is none', () => {
    const { s, taskId } = reviewing()
    const plain = unwrap<Dispatch>(openReviewDispatch(s, review(taskId), NOW) as never)
    expect('externalReviewer' in plain.value).toBe(false)
    const ext = unwrap<Dispatch>(
      openReviewDispatch(s, { ...review(taskId, 'acp:1a2b3c4d'), externalReviewer: { id: 'ext_1', name: 'Gemini' } }, NOW) as never
    )
    expect(ext.value.externalReviewer).toEqual({ id: 'ext_1', name: 'Gemini' })
  })

  it('reviewing 이 아닌 Task 에는 열 수 없다', () => {
    const { s, taskId } = seed() // seed() 직후는 dispatched 다
    const r = openReviewDispatch(s, review(taskId), NOW)
    expect(r.ok).toBe(false)
  })

  it('그 Task 에 열린 Dispatch 가 있으면 거절한다', () => {
    const { s, taskId } = reviewing()
    const first = unwrap(openReviewDispatch(s, review(taskId), NOW) as never)
    const second = openReviewDispatch(first.state, review(taskId, 'sess3'), NOW)
    expect(second.ok).toBe(false)
  })

  it('같은 sessionId 를 쓰는 열린 Dispatch 가 있으면 거절한다', () => {
    const { s, taskId } = reviewing()
    const t2 = unwrap<{ id: string }>(
      createTask(s, { runId: s.runs[0].id, title: 't2', spec: 's2', deps: [] }, NOW) as never
    )
    const d2 = unwrap(
      openDispatch(
        t2.state,
        {
          taskId: t2.value.id,
          provider: 'codex',
          accountId: 'acc1',
          sessionId: 'sess2',
          cwd: 'D:/p',
          specPath: 'x'
        },
        NOW
      ) as never
    )
    const r = openReviewDispatch(d2.state, review(taskId, 'sess2'), NOW)
    expect(r.ok).toBe(false)
  })
})

describe('applyReviewResult', () => {
  /** reviewing 인 Task 에 검토 Dispatch 까지 열어 둔 상태 */
  const reviewDispatched = (
    extra: Partial<Task> = {}
  ): { s: OrchState; taskId: string; reviewDispatchId: string } => {
    const { s, taskId, dispatchId } = seed()
    const armed: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, reviewRequested: true, ...extra } : t))
    }
    const toReviewing = unwrap(
      applyWorkerDone(
        armed,
        { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' },
        NOW
      ) as never
    )
    const opened = unwrap<{ id: string }>(
      openReviewDispatch(
        toReviewing.state,
        {
          taskId,
          provider: 'claude',
          accountId: 'acc2',
          sessionId: 'sess2',
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/review.md'
        },
        NOW
      ) as never
    )
    return { s: opened.state, taskId, reviewDispatchId: opened.value.id }
  }

  // Task K fix round 1: a reviewer of sandboxed work that ran as Claude Code on Windows had its file tools kept out of the
  // login folders and nothing more (E2): the Task's record says so, as a check's "validated outside the sandbox" does; a
  // later review that ran in a sandbox, or none at all, clears it
  it('records on the Task that its review ran with file-tool protection only, and a later review clears it', () => {
    for (const [kind, marked] of [['deny-only', true], ['sandbox', false], [undefined, false]] as const) {
      const { s, taskId, reviewDispatchId } = reviewDispatched({ reviewFileToolsOnly: true })
      const ran = { ...s, dispatches: s.dispatches.map((d) => (d.id === reviewDispatchId && kind ? { ...d, sandboxKind: kind } : d)) }
      const r = unwrap(applyReviewResult(ran, { taskId, dispatchId: reviewDispatchId, outcome: 'succeeded', subject: 's', body: 'ok' }, NOW) as never)
      const t = r.state.tasks.find((x) => x.id === taskId)!
      if (marked) expect(t.reviewFileToolsOnly, String(kind)).toBe(true)
      else expect(t, String(kind)).not.toHaveProperty('reviewFileToolsOnly')
    }
  })

  it('통과하면 completed 로 가고 카운터가 0 이 된다', () => {
    const { s, taskId, reviewDispatchId } = reviewDispatched({ consecutiveFailures: 2 })
    const r = unwrap(
      applyReviewResult(
        s,
        { taskId, dispatchId: reviewDispatchId, outcome: 'succeeded', subject: 's', body: 'ok' },
        NOW
      ) as never
    )
    expect(r.state.tasks.find((t) => t.id === taskId)!.status).toBe('completed')
    expect(r.state.tasks.find((t) => t.id === taskId)!.consecutiveFailures).toBe(0)
  })

  it('실패하면 failed 로 가고 카운터가 오른다', () => {
    const { s, taskId, reviewDispatchId } = reviewDispatched({ consecutiveFailures: 1 })
    const r = unwrap(
      applyReviewResult(
        s,
        { taskId, dispatchId: reviewDispatchId, outcome: 'failed', subject: 's', body: '부족합니다' },
        NOW
      ) as never
    )
    expect(r.state.tasks.find((t) => t.id === taskId)!.status).toBe('failed')
    expect(r.state.tasks.find((t) => t.id === taskId)!.consecutiveFailures).toBe(2)
  })

  it('실패의 이유를 Task.result 에 남긴다', () => {
    const { s, taskId, reviewDispatchId } = reviewDispatched()
    const r = unwrap(
      applyReviewResult(
        s,
        {
          taskId,
          dispatchId: reviewDispatchId,
          outcome: 'failed',
          subject: 's',
          body: '요구사항 미충족'
        },
        NOW
      ) as never
    )
    expect(r.state.tasks.find((t) => t.id === taskId)!.result).toContain('요구사항 미충족')
  })

  // **양쪽 다 메시지가 되어야 한다.** 메시지가 코디네이터의 유일한 깨우기 수단이다 —
  // 통과를 알리지 않으면 의존 Task 가 풀린 것을 모르고 다음 Task 를 띄우지 않는다
  it('통과와 실패 양쪽에서 status 메시지를 남긴다', () => {
    const pass = reviewDispatched()
    const passR = unwrap(
      applyReviewResult(
        pass.s,
        {
          taskId: pass.taskId,
          dispatchId: pass.reviewDispatchId,
          outcome: 'succeeded',
          subject: 's',
          body: 'ok'
        },
        NOW
      ) as never
    )
    const passMsg = passR.state.messages[passR.state.messages.length - 1]
    expect(passMsg.type).toBe('status')
    expect(passMsg.subject).toBe('review passed')

    const fail = reviewDispatched()
    const failR = unwrap(
      applyReviewResult(
        fail.s,
        {
          taskId: fail.taskId,
          dispatchId: fail.reviewDispatchId,
          outcome: 'failed',
          subject: 's',
          body: 'no'
        },
        NOW
      ) as never
    )
    const failMsg = failR.state.messages[failR.state.messages.length - 1]
    expect(failMsg.type).toBe('status')
    expect(failMsg.subject).toBe('review failed')
  })

  it('그 메시지 본문에 검토자가 쓴 이유가 담긴다', () => {
    const { s, taskId, reviewDispatchId } = reviewDispatched()
    const r = unwrap(
      applyReviewResult(
        s,
        {
          taskId,
          dispatchId: reviewDispatchId,
          outcome: 'failed',
          subject: 's',
          body: '에러 처리가 빠졌습니다'
        },
        NOW
      ) as never
    )
    const m = r.state.messages[r.state.messages.length - 1]
    expect(m.body).toContain('에러 처리가 빠졌습니다')
  })

  it('구현 Dispatch(review 가 없는)의 id 로 오면 거절한다', () => {
    const { s, taskId, dispatchId } = seed()
    const armed: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, reviewRequested: true } : t))
    }
    const toReviewing = unwrap(
      applyWorkerDone(
        armed,
        { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' },
        NOW
      ) as never
    )
    const r = applyReviewResult(
      toReviewing.state,
      { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'x' },
      NOW
    )
    expect(r.ok).toBe(false)
  })

  it('reviewing 이 아닌 Task 면 거절한다', () => {
    const { s, taskId, reviewDispatchId } = reviewDispatched()
    // 열린 검토 Dispatch 는 그대로 두고 Task 만 옮긴다 — API 로는 나올 수 없는 조합이지만,
    // applyReviewResult 의 가드가 Dispatch 가 아니라 Task 의 상태로 판정한다는 것을 확인한다
    const detached: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status: 'dispatched' } : t))
    }
    const r = applyReviewResult(
      detached,
      { taskId, dispatchId: reviewDispatchId, outcome: 'succeeded', subject: 's', body: 'x' },
      NOW
    )
    expect(r.ok).toBe(false)
  })

  // applyWorkerDone 과 같은 판정 — closeDispatch 가 닫아 둔 Dispatch 에 늦게 도착한 보고가
  // Task 의 종료 상태를 가로채는 것을 막는다
  it('이미 닫힌 Dispatch 의 보고는 alreadyReported 다', () => {
    const { s, taskId, reviewDispatchId } = reviewDispatched()
    const settled = unwrap(
      applyReviewResult(
        s,
        { taskId, dispatchId: reviewDispatchId, outcome: 'succeeded', subject: 's', body: 'ok' },
        NOW
      ) as never
    )
    const again = unwrap<'accepted' | 'alreadyReported'>(
      applyReviewResult(
        settled.state,
        { taskId, dispatchId: reviewDispatchId, outcome: 'succeeded', subject: 's', body: 'ok' },
        NOW
      ) as never
    )
    expect(again.value).toBe('alreadyReported')
  })

  // 위 테스트는 outcome 이 찍힌 Dispatch 만 본다 — 그것만으로는 가드의 절반(`|| dispatch.endedAt`)을
  // 지워도 통과한다. 그리고 지워지면 안 되는 쪽이 이 절반이다: closeDispatch 는 endedAt 만 찍고
  // outcome 은 남기지 않으므로(세션이 보고 없이 죽은 경우), 그 뒤에 늦게 도착한 보고가 Task 의
  // 종료 상태를 가로챈다. applyWorkerDone 에서 실제로 났던 결함이다.
  it('endedAt 만 찍힌 Dispatch(보고 없이 죽은 세션)의 지연 보고도 alreadyReported 다', () => {
    const { s, taskId, reviewDispatchId } = reviewDispatched()
    // closeDispatch 가 만드는 모양 — endedAt 은 있고 outcome 은 없다
    const closed: OrchState = {
      ...s,
      dispatches: s.dispatches.map((d) =>
        d.id === reviewDispatchId ? { ...d, endedAt: NOW, workerState: 'failed' as const } : d
      )
    }
    const late = unwrap<'accepted' | 'alreadyReported'>(
      applyReviewResult(
        closed,
        { taskId, dispatchId: reviewDispatchId, outcome: 'succeeded', subject: 's', body: 'ok' },
        NOW
      ) as never
    )
    expect(late.value).toBe('alreadyReported')
    // Task 는 건드려지지 않는다 — 그것이 이 가드가 막는 것이다
    expect(late.state.tasks.find((t) => t.id === taskId)!.status).toBe('reviewing')
  })

  it('검토 Dispatch 를 닫는다 (outcome, endedAt, workerState)', () => {
    const { s, taskId, reviewDispatchId } = reviewDispatched()
    const r = unwrap(
      applyReviewResult(
        s,
        { taskId, dispatchId: reviewDispatchId, outcome: 'failed', subject: 's', body: 'no' },
        NOW
      ) as never
    )
    const d = r.state.dispatches.find((x) => x.id === reviewDispatchId)!
    expect(d.outcome).toBe('failed')
    expect(d.endedAt).toBe(NOW)
    expect(d.workerState).toBe('failed')
  })
})

describe('blockForReview', () => {
  /** 검토를 아예 돌릴 수 없는 자리 — reviewing 이지만 (아직) 열린 Dispatch 가 없다. createGate 가
   *  열린 Dispatch 를 거절하므로, 이 describe 는 이 모양의 상태로만 blockForReview 를 부른다. */
  const reviewingNoDispatch = (): { s: OrchState; taskId: string } => {
    const { s, taskId, dispatchId } = seed()
    const armed: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, reviewRequested: true } : t))
    }
    const r = unwrap(
      applyWorkerDone(
        armed,
        { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' },
        NOW
      ) as never
    )
    return { s: r.state, taskId }
  }

  it('Task 를 blocked 로 옮기고 이유를 담은 Gate 를 만든다', () => {
    const { s, taskId } = reviewingNoDispatch()
    const r = unwrap<{ question: string }>(
      blockForReview(s, { taskId, reason: '검토자로 쓸 계정이 없습니다' }, NOW) as never
    )
    expect(r.state.tasks.find((t) => t.id === taskId)!.status).toBe('blocked')
    expect(r.value.question).toContain('검토자로 쓸 계정이 없습니다')
  })

  // 끝나고 검증까지 통과한 일을 버리지 않고 Task 를 닫는 길
  it('Gate 질문이 task-update 로 빠져나가는 길을 말한다', () => {
    const { s, taskId } = reviewingNoDispatch()
    const r = unwrap<{ question: string }>(
      blockForReview(s, { taskId, reason: '검토자로 쓸 계정이 없습니다' }, NOW) as never
    )
    expect(r.value.question).toContain('task-update')
    expect(r.value.question).toContain('completed')
  })

  it('asks in the app’s language, and every language’s way out can be taken off again', () => {
    const { s, taskId } = reviewingNoDispatch()
    const asked = (lang?: Lang): string =>
      unwrap<{ question: string }>(blockForReview(s, { taskId, reason: 'no reviewer', ...(lang ? { lang } : {}) }, NOW) as never).value.question
    expect(asked()).toBe('The review could not be run: no reviewer\nTo close this Task without throwing away the finished work, use task-update --status completed.')
    expect(asked('ko')).toBe('검토를 실행할 수 없습니다: no reviewer\n끝난 일을 버리지 않고 이 Task 를 닫으려면 task-update --status completed 를 쓰세요.')
    expect(LANGS.map((lang) => withoutWayOut(asked(lang)))).toEqual([
      '검토를 실행할 수 없습니다: no reviewer',
      'The review could not be run: no reviewer',
      'レビューを実行できません: no reviewer',
      'No se pudo ejecutar la revisión: no reviewer'
    ])
    expect(withoutWayOut('Which one?')).toBe('Which one?')
  })
})

// Run 하나를 사람이 물러나게 하는 것. **TTL prune 과 같은 규칙을 쓴다** — 그 규칙이 store.ts 안에만
// 있어 테스트가 닿지 않았고, 여기로 옮기면서 둘이 함께 이 테스트를 얻는다.
describe('deleteRuns', () => {
  it('그 Run 에 딸린 여섯 배열을 모두 지운다', () => {
    const { s, runId } = seed()
    // 메시지·전달·Gate 를 **실제로 채워 넣고** 본다 — 비어 있는 배열에 toEqual([]) 은 아무것도
    // 증명하지 않는다. 하나라도 남으면 그 Run 의 흔적이 화면 밖에서 산다
    const withQ = unwrap<{ id: string }>(
      createQuestion(s, { taskId: s.tasks[0].id, dispatchId: s.dispatches[0].id, question: 'q' }, NOW) as never
    ).state
    const withDelivery = unwrap<unknown>(nextDelivery(withQ, { runId }, NOW) as never).state
    // Gate 는 열린 Dispatch 가 있는 Task 에 걸 수 없다(createGate) — 그래서 Task 를 하나 더 만든다
    const t2 = unwrap<{ id: string }>(
      createTask(withDelivery, { runId, title: 't2', spec: 's2', deps: [] }, NOW) as never
    )
    const withGate = unwrap<unknown>(
      createGate(t2.state, { taskId: t2.value.id, question: 'why' }, NOW) as never
    ).state
    expect(withGate.messages.length).toBeGreaterThan(0)
    expect(withGate.deliveries.length).toBeGreaterThan(0)
    expect(withGate.gates.length).toBeGreaterThan(0)
    const next = deleteRuns(withGate, new Set([runId]))
    expect(next.runs).toEqual([])
    expect(next.tasks).toEqual([])
    expect(next.dispatches).toEqual([])
    expect(next.messages).toEqual([])
    expect(next.deliveries).toEqual([])
    expect(next.gates).toEqual([])
  })

  // Dispatch 는 runId 를 들고 있지 않다 — taskId 로만 그 Run 에 매인다. 이것이 이 함수에서 유일하게
  // 간접적인 자리이고, 놓치면 지워진 Task 를 가리키는 고아 Dispatch 가 남는다
  it('Dispatch 는 taskId 를 통해 함께 지워진다', () => {
    const { s, runId, dispatchId } = seed()
    expect(s.dispatches.some((d) => d.id === dispatchId)).toBe(true)
    expect(deleteRuns(s, new Set([runId])).dispatches).toEqual([])
  })

  it('다른 Run 은 건드리지 않는다', () => {
    const { s: s1, runId: keep } = seed()
    const plan2 = unwrap<{ id: string }>(createJob(s1, { objective: 'o2', cwd: 'D:/q' }, NOW) as never)
    const { state: s2, value: gone } = unwrap<{ id: string }>(
      startJobRun(plan2.state, plan2.value.id, NOW) as never
    )
    const withTask = unwrap<{ id: string }>(
      createTask(s2, { runId: gone.id, title: 't2', spec: 's2', deps: [] }, NOW) as never
    ).state
    const next = deleteRuns(withTask, new Set([gone.id]))
    expect(next.runs.map((r) => r.id)).toEqual([keep])
    expect(next.tasks.map((t) => t.runId)).toEqual([keep])
    expect(next.dispatches).toHaveLength(1)
  })

  it('없는 id 는 무해하다 — 상태가 그대로다', () => {
    const { s } = seed()
    expect(deleteRuns(s, new Set(['run_nope']))).toEqual(s)
  })

  it('빈 집합이면 상태가 그대로다', () => {
    const { s } = seed()
    expect(deleteRuns(s, new Set())).toEqual(s)
  })
})

const FIRE = '2026-08-21T09:00:00.000Z'

/** Task 둘(A, 그리고 A 에 의존하는 B)을 정의로 가진 예약 Job */
const template = (): { s: OrchState; templateId: string; aId: string; bId: string } => {
  const r = unwrap<{ id: string }>(
    createJob(
      emptyState(),
      {
        objective: '매일 점검',
        cwd: 'D:/p',
        concurrency: 2,
        schedule: { kind: 'daily', time: '09:00' }
      },
      NOW
    ) as never
  )
  const a = unwrap<{ id: string }>(
    createTask(r.state, { jobId: r.value.id, title: 'A', spec: 'do a', deps: [] }, NOW) as never
  )
  const b = unwrap<{ id: string }>(
    createTask(
      a.state,
      { jobId: r.value.id, title: 'B', spec: 'do b', deps: [a.value.id] },
      NOW
    ) as never
  )
  return { s: b.state, templateId: r.value.id, aId: a.value.id, bId: b.value.id }
}

describe('startJobRun', () => {
  // 회차는 계획의 값을 **복사하지 않는다** — 계획을 가리킬 뿐이다. 그것이 이 분리로 얻은 것이고,
  // 예전에는 목표·cwd·동시 실행 수가 회차마다 한 벌씩 더 있었다.
  it('계획을 가리키는 회차를 만든다', () => {
    const { s, templateId } = template()
    const { state, value: child } = unwrap<{ id: string }>(
      startJobRun(s, templateId, FIRE) as never
    )
    const saved = state.runs.find((r) => r.id === child.id)!
    expect(saved.jobId).toBe(templateId)
    expect(saved.ordinal).toBe(1)
    expect(saved.createdAt).toBe(FIRE)
    const job = state.jobs.find((j) => j.id === templateId)!
    expect(job.objective).toBe('매일 점검')
    expect(job.concurrency).toBe(2)
    expect(job.fireCount).toBe(1)
  })

  // 회차가 schedule 을 가지면 회차가 또 발화해 무한히 증식한다. 이제 타입이 그것을 막는다.
  it('회차에는 schedule 칸 자체가 없다', () => {
    const { s, templateId } = template()
    const { value: child } = unwrap<{ id: string; schedule?: unknown }>(
      startJobRun(s, templateId, FIRE) as never
    )
    expect(child.schedule).toBeUndefined()
  })

  // 이 파일에서 조용히 틀리기 가장 쉬운 곳이다. 옛 id 를 그대로 두면 자식의 의존이 템플릿의 Task 를
  // 가리키고, 그 Task 는 배치되지 않으니 영원히 completed 가 되지 않아 자식이 pending 에 갇힌다
  it('deps 를 자식의 새 id 로 다시 매핑한다', () => {
    const { s, templateId, aId } = template()
    const { state, value: child } = unwrap<{ id: string }>(
      startJobRun(s, templateId, FIRE) as never
    )
    const copies = state.tasks.filter((t) => t.runId === child.id)
    const copyA = copies.find((t) => t.title === 'A')!
    const copyB = copies.find((t) => t.title === 'B')!
    expect(copyB.deps).toEqual([copyA.id])
    expect(copyB.deps).not.toContain(aId)
  })

  it('deps 없는 사본은 ready, deps 있는 사본은 pending', () => {
    const { s, templateId } = template()
    const { state, value: child } = unwrap<{ id: string }>(
      startJobRun(s, templateId, FIRE) as never
    )
    const copies = state.tasks.filter((t) => t.runId === child.id)
    expect(copies.find((t) => t.title === 'A')!.status).toBe('ready')
    expect(copies.find((t) => t.title === 'B')!.status).toBe('pending')
  })

  // 지난 회차의 결과가 새 회차에 붙으면 진행률과 회로 차단이 거짓말을 한다
  it('결과 필드는 물려주지 않는다', () => {
    const { s, templateId, aId } = template()
    const dirty: OrchState = {
      ...s,
      tasks: s.tasks.map((t) =>
        t.id === aId
          ? { ...t, result: '지난 회차 결과', filesModified: ['a.ts'], consecutiveFailures: 2 }
          : t
      )
    }
    const { state, value: child } = unwrap<{ id: string }>(
      startJobRun(dirty, templateId, FIRE) as never
    )
    const copyA = state.tasks.find((t) => t.runId === child.id && t.title === 'A')!
    expect(copyA.result).toBeUndefined()
    expect(copyA.filesModified).toBeUndefined()
    expect(copyA.consecutiveFailures).toBe(0)
  })

  // 템플릿에서 **fireCount 하나만** 움직인다. 발화 횟수는 템플릿에 새기는 값이라 여기서 늘어나는
  // 것이 맞고, 나머지는 그대로여야 한다 — 특히 Task 는 정의이므로 손대면 다음 회차가 달라진다.
  it('계획은 fireCount 만 늘고 정의 Task 는 그대로다', () => {
    const { s, templateId } = template()
    const before = s.jobs.find((j) => j.id === templateId)!
    const { state } = unwrap<{ id: string }>(startJobRun(s, templateId, FIRE) as never)
    const after = state.jobs.find((j) => j.id === templateId)!
    expect(after).toEqual({ ...before, fireCount: 1 })
    expect(state.tasks.filter((t) => t.jobId === templateId)).toEqual(
      s.tasks.filter((t) => t.jobId === templateId)
    )
  })

  // 사이드바가 적는 "N회 실행" 이 이 값이다. **기록을 지워도 줄지 않는 것**이 이 필드가 있는 이유고,
  // 그것을 자식 개수로 세던 동안 회차를 지우면 숫자가 뒤로 갔다.
  it('발화마다 fireCount 가 1씩 늘고 자식이 그 서수를 갖는다', () => {
    const { s, templateId } = template()
    let st = s
    const ordinals: (number | undefined)[] = []
    for (let i = 0; i < 3; i++) {
      const r = unwrap<{ id: string; ordinal?: number }>(
        startJobRun(st, templateId, FIRE) as never
      )
      st = r.state
      ordinals.push(r.value.ordinal)
    }
    expect(ordinals).toEqual([1, 2, 3])
    expect(st.jobs.find((j) => j.id === templateId)!.fireCount).toBe(3)
  })

  // 이 필드가 생기기 전에 만들어진 템플릿 — fireCount 가 없다. 1 부터 세기 시작해야 한다
  it('fireCount 가 없는 템플릿은 1 부터 센다', () => {
    const { s, templateId } = template()
    const stripped: OrchState = {
      ...s,
      jobs: s.jobs.map((j) => {
        if (j.id !== templateId) return j
        const { fireCount: _drop, ...rest } = j
        return rest
      })
    }
    const { state, value: child } = unwrap<{ id: string; ordinal?: number }>(
      startJobRun(stripped, templateId, FIRE) as never
    )
    expect(child.ordinal).toBe(1)
    expect(state.jobs.find((j) => j.id === templateId)!.fireCount).toBe(1)
  })

  // 회차를 지워도 발화 횟수는 그대로여야 한다 — 이 결함의 재현이다
  it('회차를 지워도 fireCount 는 줄지 않는다', () => {
    const { s, templateId } = template()
    let st = s
    const kids: string[] = []
    for (let i = 0; i < 3; i++) {
      const r = unwrap<{ id: string }>(startJobRun(st, templateId, FIRE) as never)
      st = r.state
      kids.push(r.value.id)
    }
    const pruned = deleteRuns(st, new Set(kids.slice(0, 2)))
    expect(pruned.runs.filter((r) => r.jobId === templateId)).toHaveLength(1)
    expect(pruned.jobs.find((j) => j.id === templateId)!.fireCount).toBe(3)
  })

  it('예약이 아닌 Run 은 거절한다', () => {
    const r = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const res = startJobRun(r.state, r.value.id, FIRE)
    expect(res.ok).toBe(false)
  })

  it('없는 Run 은 거절한다', () => {
    expect(startJobRun(emptyState(), 'run_nope', FIRE).ok).toBe(false)
  })

  // deps 의 id 가 템플릿 밖을 가리키면(손으로 고친 값) 떨어뜨린다
  it('표에 없는 dep 은 떨어뜨린다', () => {
    const { s, templateId, bId } = template()
    const outsideId = 'tsk_outside'
    const dirty: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === bId ? { ...t, deps: [t.deps[0], outsideId] } : t))
    }
    const { state, value: child } = unwrap<{ id: string }>(
      startJobRun(dirty, templateId, FIRE) as never
    )
    const copyB = state.tasks.find((t) => t.runId === child.id && t.title === 'B')!
    expect(copyB.deps.length).toBe(1)
    expect(copyB.deps).not.toContain(outsideId)
  })

  // parentId 가 템플릿의 다른 Task 를 가리키면 자식의 id 로 매핑한다
  it('parentId 를 자식의 새 id 로 다시 매핑한다', () => {
    const { s, templateId, aId } = template()
    const bTask = s.tasks.find((t) => t.title === 'B')!
    const dirty: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === bTask.id ? { ...t, parentId: aId } : t))
    }
    const { state, value: child } = unwrap<{ id: string }>(
      startJobRun(dirty, templateId, FIRE) as never
    )
    const copies = state.tasks.filter((t) => t.runId === child.id)
    const copyA = copies.find((t) => t.title === 'A')!
    const copyB = copies.find((t) => t.title === 'B')!
    expect(copyB.parentId).toBe(copyA.id)
    expect(copyB.parentId).not.toBe(aId)
  })

  // parentId 가 템플릿 밖을 가리키면 떨어뜨린다
  it('표에 없는 parentId 는 떨어뜨린다', () => {
    const { s, templateId } = template()
    const bTask = s.tasks.find((t) => t.title === 'B')!
    const outsideParentId = 'tsk_parent_outside'
    const dirty: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === bTask.id ? { ...t, parentId: outsideParentId } : t))
    }
    const { state, value: child } = unwrap<{ id: string }>(
      startJobRun(dirty, templateId, FIRE) as never
    )
    const copyB = state.tasks.find((t) => t.runId === child.id && t.title === 'B')!
    expect('parentId' in copyB).toBe(false)
  })
})

describe('pauseSchedule', () => {
  it('pausing a schedule records that the person closed the dispatches', () => {
    const { s, templateId } = template()
    const fired = unwrap<{ id: string }>(startJobRun(s, templateId, FIRE) as never)
    const readyTask = fired.state.tasks.find((t) => t.runId === fired.value.id && t.status === 'ready')!
    const opened = unwrap<{ id: string }>(
      openDispatch(
        fired.state,
        {
          taskId: readyTask.id,
          provider: 'codex',
          accountId: 'acc1',
          sessionId: 'sess1',
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/x.md'
        },
        FIRE
      ) as never
    )
    const r = unwrap<unknown>(pauseSchedule(opened.state, templateId, NOW))
    for (const d of r.state.dispatches.filter((x) => x.endedAt === NOW)) expect(d.closedBy).toBe('pause')
  })

  // Remote governance design §8.2: a revoke's pause says whose pairing it was, on the Job, the one a resume reads
  it('pauseSchedule with pausedBy stamps it on the Job only', () => {
    const { s, templateId } = template()
    const fired = unwrap<{ id: string }>(startJobRun(s, templateId, FIRE) as never)
    const pausedBy = { reason: 'controller-revoked' as const, clientId: 'cli_1', name: 'laptop', at: NOW }
    const r = unwrap<{ pausedBy?: unknown }>(pauseSchedule(fired.state, templateId, NOW, pausedBy) as never)
    expect(r.value.pausedBy).toEqual(pausedBy)
    expect(r.state.jobs.find((j) => j.id === templateId)?.pausedBy).toEqual(pausedBy)
    const run = r.state.runs.find((x) => x.id === fired.value.id)!
    expect(run.paused).toBe(true)
    expect('pausedBy' in run).toBe(false)
  })

  it('resumeSchedule drops pausedBy', () => {
    const { s, templateId } = template()
    const pausedBy = { reason: 'controller-revoked' as const, clientId: 'cli_1', name: 'laptop', at: NOW }
    const held = unwrap<unknown>(pauseSchedule(s, templateId, NOW, pausedBy))
    const r = unwrap<Record<string, unknown>>(resumeSchedule(held.state, templateId) as never)
    expect('paused' in r.value).toBe(false)
    expect('pausedBy' in r.value).toBe(false)
    expect(r.state.jobs.find((j) => j.id === templateId)).not.toHaveProperty('pausedBy')
  })
})

describe('latestRun', () => {
  const plain = (state: OrchState, objective: string): { state: OrchState; id: string } => {
    const r = seedRun({ objective, cwd: 'D:/p' }, NOW)
    return { state: r.state, id: r.value.id }
  }

  it('가장 나중에 만든 회차를 준다', () => {
    const first = plain(emptyState(), 'A')
    const second = plain(first.state, 'B')
    expect(latestRun(second.state)?.id).toBe(second.id)
  })

  // 예전에는 이 함수가 한 배열에서 "템플릿도 회차도 아닌 것" 을 골라내야 했고, 그것을 놓치면
  // --run 없는 task-create 가 템플릿에 떨어져 그 뒤 모든 회차로 복사됐다. 이제 계획은 이 배열에
  // 오지 않으므로 고를 것이 없다 — 예약 Job 을 만들어도 회차 목록은 움직이지 않는다.
  it('예약 계획은 이 배열에 오지 않는다', () => {
    const first = plain(emptyState(), 'A')
    const tmpl = unwrap<{ id: string }>(
      createJob(
        first.state,
        { objective: '매일 점검', cwd: 'D:/p', schedule: { kind: 'daily', time: '09:00' } },
        NOW
      ) as never
    )
    expect(latestRun(tmpl.state)?.id).toBe(first.id)
  })

  it('예약이 발화하면 그 회차가 가장 최근이다', () => {
    const first = plain(emptyState(), 'A')
    const tmpl = unwrap<{ id: string }>(
      createJob(
        first.state,
        { objective: '매일 점검', cwd: 'D:/p', schedule: { kind: 'daily', time: '09:00' } },
        NOW
      ) as never
    )
    const fired = unwrap<{ id: string }>(startJobRun(tmpl.state, tmpl.value.id, FIRE) as never)
    expect(latestRun(fired.state)?.id).toBe(fired.value.id)
  })

})

describe('setRunWorktree', () => {
  const withRun = (): { s: OrchState; id: string } => {
    const { state, value } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    return { s: state, id: value.id }
  }

  it('워크트리를 기록한다', () => {
    const { s, id } = withRun()
    const { state } = unwrap<{ worktree?: string }>(
      setRunWorktree(s, id, 'D:/wt/a') as never
    )
    expect(state.runs.find((x) => x.id === id)?.worktree).toBe('D:/wt/a')
  })

  it('이미 있으면 거절한다 — 두 번째 워크트리가 조용히 버려지지 않게', () => {
    const { s, id } = withRun()
    const { state } = unwrap<{ worktree?: string }>(
      setRunWorktree(s, id, 'D:/wt/a') as never
    )
    const second = setRunWorktree(state, id, 'D:/wt/b')
    expect(second.ok).toBe(false)
    if (second.ok) return
    expect(second.error).toContain('already has a worktree')
  })

  it('없는 Run 은 거절한다', () => {
    expect(setRunWorktree(emptyState(), 'run_nope', 'D:/wt/a').ok).toBe(false)
  })
})

describe('rekeyDispatch — 롤링이 세션을 갈아탈 때', () => {
  it('열린 Dispatch 의 sessionId·accountId 를 옮긴다', () => {
    const { s, dispatchId } = seed()
    const r = unwrap<{ id: string; sessionId: string; accountId: string }>(
      rekeyDispatch(s, { oldSessionId: 'sess1', newSessionId: 'sess2', accountId: 'acc2' }, NOW) as never
    )
    expect(r.value.id).toBe(dispatchId)
    expect(r.value.sessionId).toBe('sess2')
    expect(r.value.accountId).toBe('acc2')
    // 상태에도 반영돼 있어야 한다 — 반환값만 고친 것이 아니다
    const inState = r.state.dispatches.find((d) => d.id === dispatchId)
    expect(inState?.sessionId).toBe('sess2')
    expect(inState?.accountId).toBe('acc2')
  })

  it('Task 의 상태와 실패 카운터를 건드리지 않는다', () => {
    const { s, taskId } = seed()
    const before = s.tasks.find((t) => t.id === taskId)
    const r = unwrap<unknown>(
      rekeyDispatch(s, { oldSessionId: 'sess1', newSessionId: 'sess2', accountId: 'acc2' }, LATER) as never
    )
    const after = r.state.tasks.find((t) => t.id === taskId)
    expect(after?.status).toBe(before?.status)
    expect(after?.consecutiveFailures).toBe(before?.consecutiveFailures)
    // updatedAt 만 새로 찍힌다 — store 의 TTL 이 이 값을 마지막 활동 시각으로 읽는다
    expect(after?.updatedAt).toBe(LATER)
  })

  it('Dispatch 를 닫지 않는다', () => {
    const { s, dispatchId } = seed()
    const r = unwrap<unknown>(
      rekeyDispatch(s, { oldSessionId: 'sess1', newSessionId: 'sess2', accountId: 'acc2' }, NOW) as never
    )
    const d = r.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.endedAt).toBeUndefined()
    expect(d?.outcome).toBeUndefined()
    expect(d?.workerState).toBe('ready')
  })

  it('그 세션에 열린 Dispatch 가 없으면 null 이고 상태는 그대로다', () => {
    const { s } = seed()
    const r = rekeyDispatch(s, { oldSessionId: 'nope', newSessionId: 'sess2', accountId: 'acc2' }, NOW)
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error('expected ok')
    expect(r.value).toBeNull()
    expect(r.state).toBe(s) // 같은 객체 — 아무것도 바꾸지 않았다
  })

  it('이미 닫힌 Dispatch 는 옮기지 않는다', () => {
    const { s } = seed()
    const closed = unwrap<unknown>(
      closeDispatch(s, { sessionId: 'sess1', exitCode: 1 }, NOW) as never
    )
    const r = rekeyDispatch(
      closed.state,
      { oldSessionId: 'sess1', newSessionId: 'sess2', accountId: 'acc2' },
      NOW
    )
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error('expected ok')
    expect(r.value).toBeNull()
  })

  it('새 sessionId 를 이미 다른 열린 Dispatch 가 쓰고 있으면 거절한다', () => {
    const { s, runId } = seed()
    // 같은 Run 에 두 번째 Task + Dispatch 를 열어 sessionId 'sess2' 를 선점시킨다
    const t2 = unwrap<{ id: string }>(
      createTask(s, { runId, title: 't2', spec: 'do it too', deps: [] }, NOW) as never
    )
    const d2 = unwrap<unknown>(
      openDispatch(
        t2.state,
        {
          taskId: t2.value.id,
          provider: 'codex',
          accountId: 'acc1',
          sessionId: 'sess2',
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/y.md'
        },
        NOW
      ) as never
    )
    const r = rekeyDispatch(
      d2.state,
      { oldSessionId: 'sess1', newSessionId: 'sess2', accountId: 'acc2' },
      NOW
    )
    expect(r.ok).toBe(false)
    if (r.ok) throw new Error('expected err')
    expect(r.error).toContain('already in use')
  })
})

describe('recordStopSnapshot — 정지 시점에만 잡을 수 있는 것', () => {
  it('HEAD 와 정지 사유를 열린 Dispatch 에 남긴다', () => {
    const { s, dispatchId } = seed()
    const r = unwrap<{ id: string }>(
      recordStopSnapshot(
        s,
        { sessionId: 'sess1', headCommit: 'abc1234', reason: 'waiting', resetsAt: LATER },
        NOW
      ) as never
    )
    const d = r.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.stopSnapshot).toEqual({ headCommit: 'abc1234', reason: 'waiting', resetsAt: LATER })
  })

  it('리셋 시각이 없는 정지(계정 전환)는 resetsAt 칸을 만들지 않는다', () => {
    const { s, dispatchId } = seed()
    const r = unwrap<unknown>(
      recordStopSnapshot(s, { sessionId: 'sess1', headCommit: 'abc1234', reason: 'switching' }, NOW) as never
    )
    const d = r.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.stopSnapshot).toEqual({ headCommit: 'abc1234', reason: 'switching' })
  })

  it('Task 를 건드리지 않는다 — 상태도 실패 카운터도', () => {
    const { s, taskId } = seed()
    const before = s.tasks.find((t) => t.id === taskId)
    const r = unwrap<unknown>(
      recordStopSnapshot(s, { sessionId: 'sess1', headCommit: 'abc1234', reason: 'waiting' }, NOW) as never
    )
    const after = r.state.tasks.find((t) => t.id === taskId)
    expect(after?.status).toBe(before?.status)
    expect(after?.consecutiveFailures).toBe(before?.consecutiveFailures)
  })

  it('Dispatch 를 닫지 않는다', () => {
    const { s, dispatchId } = seed()
    const r = unwrap<unknown>(
      recordStopSnapshot(s, { sessionId: 'sess1', headCommit: null, reason: 'switching' }, NOW) as never
    )
    const d = r.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.endedAt).toBeUndefined()
  })

  it('그 세션에 열린 Dispatch 가 없으면 null 이고 상태는 그대로다', () => {
    const { s } = seed()
    const r = recordStopSnapshot(s, { sessionId: 'nope', headCommit: 'x', reason: 'waiting' }, NOW)
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error('expected ok')
    expect(r.value).toBeNull()
    expect(r.state).toBe(s)
  })

  it('다음 정지는 스냅샷을 덮어쓴다 — 마지막 정지가 기준점이다', () => {
    const { s, dispatchId } = seed()
    const first = unwrap<unknown>(
      recordStopSnapshot(
        s,
        { sessionId: 'sess1', headCommit: 'aaa', reason: 'waiting', resetsAt: NOW },
        NOW
      ) as never
    )
    const second = unwrap<unknown>(
      recordStopSnapshot(
        first.state,
        { sessionId: 'sess1', headCommit: 'bbb', reason: 'switching' },
        LATER
      ) as never
    )
    const d = second.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.stopSnapshot).toEqual({ headCommit: 'bbb', reason: 'switching' })
  })

  it('정지가 이력에 항목을 하나 남긴다 (스냅샷과 함께)', () => {
    // 열린 Dispatch 하나가 있는 상태에서 시작한다 — 이력에 이미 닫힌 항목 하나를 미리 심어 둔다.
    // 빈 배열에서 시작하면 "새로 열었다" 와 "통째로 바꿔치기했다" 가 둘 다 [entry] 로 같아 보여서,
    // 이 테스트 혼자서는 append 인지 replace 인지 가릴 수 없다.
    const { s: seeded, dispatchId } = seed()
    const prior = unwrap<unknown>(
      recordStopSnapshot(
        seeded,
        { sessionId: 'sess1', headCommit: null, reason: 'waiting', resetsAt: LATER },
        NOW
      ) as never
    )
    const closed = unwrap<unknown>(
      recordResume(prior.state, { sessionId: 'sess1', accountId: 'acc1' }, LATER) as never
    )
    const r = unwrap<unknown>(
      recordStopSnapshot(
        closed.state,
        { sessionId: 'sess1', headCommit: 'abc', reason: 'waiting', resetsAt: LATEST },
        EVEN_LATER
      ) as never
    )
    const d = r.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.resumes).toEqual([
      {
        stoppedAt: NOW,
        reason: 'waiting',
        resetsAt: LATER,
        fromAccountId: 'acc1',
        resumedAt: LATER,
        toAccountId: 'acc1'
      },
      { stoppedAt: EVEN_LATER, reason: 'waiting', resetsAt: LATEST, fromAccountId: 'acc1' }
    ])
    // 기존 필드는 그대로다 — Phase 2 의 조립기가 이것을 읽는다
    expect(d?.stopSnapshot).toEqual({ headCommit: 'abc', reason: 'waiting', resetsAt: LATEST })
  })

  // 이 두 테스트가 막는 사고: 열린 항목이 있을 때 새로 쌓지 않으면, 재개 없이 끝난 에피소드 하나가
  // 그 뒤의 정지를 전부 삼킨다 — 리셋 시각이 화면까지 오지 못하고, 다음 재개가 몇 시간 전의 항목을
  // 닫아 타임라인이 그 사이의 실제 작업 시간을 통째로 한 번의 정지 구간으로 그린다.
  it('마지막 항목이 열린 채여도 다음 정지는 새 항목을 쌓는다', () => {
    const { s, dispatchId } = seed()
    const first = unwrap<unknown>(
      recordStopSnapshot(
        s,
        { sessionId: 'sess1', headCommit: null, reason: 'waiting', resetsAt: LATER },
        NOW
      ) as never
    )
    // 재개 없이 다음 정지가 온다 — 'stalled' 로 끝난 에피소드가 그 갈래다
    const second = unwrap<unknown>(
      recordStopSnapshot(
        first.state,
        { sessionId: 'sess1', headCommit: null, reason: 'waiting', resetsAt: LATEST },
        EVEN_LATER
      ) as never
    )
    const d = second.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.resumes).toHaveLength(2)
    expect(d?.resumes?.[0].resumedAt).toBeUndefined() // 끝내 이어지지 않은 정지로 남는다
    expect(d?.resumes?.[1]).toEqual({
      stoppedAt: EVEN_LATER,
      reason: 'waiting',
      resetsAt: LATEST,
      fromAccountId: 'acc1'
    })
  })

  it('그 뒤의 재개는 옛 항목이 아니라 마지막 항목을 닫는다', () => {
    const { s, dispatchId } = seed()
    const first = unwrap<unknown>(
      recordStopSnapshot(s, { sessionId: 'sess1', headCommit: null, reason: 'waiting' }, NOW) as never
    )
    const second = unwrap<unknown>(
      recordStopSnapshot(
        first.state,
        { sessionId: 'sess1', headCommit: null, reason: 'switching' },
        EVEN_LATER
      ) as never
    )
    const resumed = unwrap<unknown>(
      recordResume(second.state, { sessionId: 'sess1', accountId: 'acc2' }, LATEST) as never
    )
    const d = resumed.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.resumes?.[0].resumedAt).toBeUndefined()
    expect(d?.resumes?.[1].resumedAt).toBe(LATEST)
    expect(d?.resumes?.[1].toAccountId).toBe('acc2')
  })
})

describe('recordResume — 정지 이력의 마지막 항목을 닫는다', () => {
  it('재개가 그 항목을 닫는다 — 계정이 바뀌면 새 계정이 함께 적힌다', () => {
    const { s, dispatchId } = seed()
    const stopped = unwrap<unknown>(
      recordStopSnapshot(s, { sessionId: 'sess1', headCommit: null, reason: 'switching' }, NOW) as never
    )
    const r = unwrap<unknown>(
      recordResume(stopped.state, { sessionId: 'sess1', accountId: 'acc2' }, LATER) as never
    )
    const d = r.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.resumes?.at(-1)).toEqual({
      stoppedAt: NOW,
      reason: 'switching',
      fromAccountId: 'acc1',
      resumedAt: LATER,
      toAccountId: 'acc2'
    })
  })

  it('같은 계정으로 이어가도 재개다 (제자리 재개)', () => {
    const { s, dispatchId } = seed()
    const stopped = unwrap<unknown>(
      recordStopSnapshot(
        s,
        { sessionId: 'sess1', headCommit: null, reason: 'waiting', resetsAt: LATER },
        NOW
      ) as never
    )
    const r = unwrap<unknown>(
      recordResume(stopped.state, { sessionId: 'sess1', accountId: 'acc1' }, LATER) as never
    )
    const d = r.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.resumes?.at(-1)?.toAccountId).toBe('acc1')
  })

  it('열려 있는 항목이 없으면 재개는 아무것도 하지 않는다', () => {
    // 정지 없이 재개 신호만 온 경우 — 항목을 지어내면 "0번 멈추고 1번 이어졌다" 가 된다
    const { s, dispatchId } = seed()
    const r = recordResume(s, { sessionId: 'sess1', accountId: 'acc1' }, LATER)
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error('expected ok')
    const d = r.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.resumes).toBeUndefined()
  })

  it('두 번 정지하면 항목이 둘이다 (스냅샷은 덮어써도 이력은 남는다)', () => {
    const { s, dispatchId } = seed()
    const a = unwrap<unknown>(
      recordStopSnapshot(
        s,
        { sessionId: 'sess1', headCommit: null, reason: 'waiting', resetsAt: LATER },
        NOW
      ) as never
    )
    const b = unwrap<unknown>(
      recordResume(a.state, { sessionId: 'sess1', accountId: 'acc1' }, LATER) as never
    )
    const c = unwrap<unknown>(
      recordStopSnapshot(
        b.state,
        { sessionId: 'sess1', headCommit: null, reason: 'switching' },
        EVEN_LATER
      ) as never
    )
    const d = c.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.resumes).toHaveLength(2)
  })

  it('두 번째 재개는 두 번째 항목만 닫는다 — 첫 항목은 그대로 남는다', () => {
    // 이 배열이 존재하는 이유가 이 테스트다: 몇 번 이어졌는지 세려면 이전 항목이 남아 있어야 한다.
    const { s, dispatchId } = seed()
    const stop1 = unwrap<unknown>(
      recordStopSnapshot(
        s,
        { sessionId: 'sess1', headCommit: null, reason: 'waiting', resetsAt: LATER },
        NOW
      ) as never
    )
    const resume1 = unwrap<unknown>(
      recordResume(stop1.state, { sessionId: 'sess1', accountId: 'acc1' }, LATER) as never
    )
    const stop2 = unwrap<unknown>(
      recordStopSnapshot(
        resume1.state,
        { sessionId: 'sess1', headCommit: null, reason: 'switching' },
        EVEN_LATER
      ) as never
    )
    const resume2 = unwrap<unknown>(
      recordResume(stop2.state, { sessionId: 'sess1', accountId: 'acc2' }, LATEST) as never
    )
    const d = resume2.state.dispatches.find((x) => x.id === dispatchId)
    expect(d?.resumes).toHaveLength(2)
    expect(d?.resumes?.[0]).toEqual({
      stoppedAt: NOW,
      reason: 'waiting',
      resetsAt: LATER,
      fromAccountId: 'acc1',
      resumedAt: LATER,
      toAccountId: 'acc1'
    })
    expect(d?.resumes?.[1]).toEqual({
      stoppedAt: EVEN_LATER,
      reason: 'switching',
      fromAccountId: 'acc1',
      resumedAt: LATEST,
      toAccountId: 'acc2'
    })
  })

  it('알 수 없는 세션은 조용히 넘어간다 (사용자 탭 세션)', () => {
    const { s } = seed()
    const r = recordResume(s, { sessionId: 'nope', accountId: 'acc1' }, LATER)
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error('expected ok')
    expect(r.state).toBe(s) // 같은 객체 — 아무것도 바꾸지 않았다
  })
})

describe('코디네이터 세션 붙이기·떼기', () => {
  const withRun = (over: Record<string, unknown> = {}): { s: OrchState; runId: string } => {
    const r = seedRun({ objective: 'o', cwd: 'D:/p', ...over }, NOW)
    return { s: r.state, runId: r.value.id }
  }

  it('run-create 가 코디네이터 계정을 계획에 싣는다', () => {
    const { s } = withRun({ coordinatorAccountId: 'acc1' })
    expect(s.jobs[0]?.coordinatorAccountId).toBe('acc1')
  })

  // 빈 문자열이 "지정 없음" 과 갈라지면, 그 구분으로 코디네이터를 띄울지 정하는 자리가 흔들린다
  it('빈 문자열은 싣지 않는다 — 지정 없음과 같다', () => {
    const { s, runId } = withRun({ coordinatorAccountId: '' })
    expect(s.runs.find((r) => r.id === runId)).not.toHaveProperty('coordinatorAccountId')
  })

  it('붙이면 세션 id 가 실린다', () => {
    const { s, runId } = withRun()
    const r = unwrap<{ id: string }>(attachCoordinator(s, { runId, sessionId: 'sess1' }) as never)
    expect(r.state.runs[0].coordinatorSessionId).toBe('sess1')
  })

  it('사라지면 세션 id 가 지워진다', () => {
    const { s, runId } = withRun()
    let st = unwrap<{ id: string }>(attachCoordinator(s, { runId, sessionId: 'sess1' }) as never).state
    st = unwrap<{ id: string }>(detachCoordinator(st, { runId }) as never).state
    expect(st.runs[0]).not.toHaveProperty('coordinatorSessionId')
  })

  // **왜 사라졌는지 묻지 않는다.** 사람이 닫았는지 크래시인지 구별할 방법이 없고(kill 은 표시를
  // 남기지 않는다), 어느 쪽이든 앱이 하는 일은 같다 — 칸을 비우고 사람이 다시 띄울 버튼을 낸다.
  it('떼는 것은 두 번 불러도 같다 — 셀 것이 없다', () => {
    const { s, runId } = withRun()
    let st = unwrap<{ id: string }>(detachCoordinator(s, { runId }) as never).state
    st = unwrap<{ id: string }>(detachCoordinator(st, { runId }) as never).state
    expect(st.runs[0]).not.toHaveProperty('coordinatorSessionId')
    expect(st.runs[0]).not.toHaveProperty('coordinatorFailures')
  })

  it('다시 붙이면 그 세션이 실린다', () => {
    const { s, runId } = withRun()
    let st = unwrap<{ id: string }>(attachCoordinator(s, { runId, sessionId: 'sess1' }) as never).state
    st = unwrap<{ id: string }>(detachCoordinator(st, { runId }) as never).state
    st = unwrap<{ id: string }>(attachCoordinator(st, { runId, sessionId: 'sess2' }) as never).state
    expect(st.runs[0].coordinatorSessionId).toBe('sess2')
  })

  it('모르는 Run 이면 거절한다', () => {
    expect(attachCoordinator(emptyState(), { runId: 'nope', sessionId: 's' }).ok).toBe(false)
    expect(detachCoordinator(emptyState(), { runId: 'nope' }).ok).toBe(false)
  })

  // S6 limits D1: a coordinator's stop lives on its Run slot and follows the slot.
  describe('the coordinator stop', () => {
    const RESET = '2026-08-04T05:00:00.000Z'
    const attached = () => {
      const { s, runId } = withRun()
      return { s: unwrap<{ id: string }>(attachCoordinator(s, { runId, sessionId: 'coord1' }) as never).state, runId }
    }

    it('is set by session or by Run, and a repeat only patches the reset, keeping since', () => {
      const { s, runId } = attached()
      const bySession = recordCoordinatorStop(s, { sessionId: 'coord1' }, NOW)
      if (!bySession.ok) throw new Error(bySession.error)
      expect(bySession.state.runs[0].coordinatorStop).toEqual({ since: NOW })
      const patched = recordCoordinatorStop(bySession.state, { runId, resetsAt: RESET }, LATER)
      if (!patched.ok) throw new Error(patched.error)
      expect(patched.state.runs[0].coordinatorStop).toEqual({ since: NOW, resetsAt: RESET })
      // Nothing new to say: no commit.
      const again = recordCoordinatorStop(patched.state, { sessionId: 'coord1', resetsAt: RESET }, LATER)
      expect(again.ok && again.value).toBe(null)
      const bare = recordCoordinatorStop(patched.state, { sessionId: 'coord1' }, LATER)
      expect(bare.ok && bare.value).toBe(null)
    })

    it('is nobody’s for a session that is no Run’s coordinator, or a Run with none', () => {
      const { s, runId } = withRun()
      expect(recordCoordinatorStop(s, { sessionId: 'tab1' }, NOW)).toMatchObject({ ok: true, value: null })
      expect(recordCoordinatorStop(s, { runId }, NOW)).toMatchObject({ ok: true, value: null })
    })

    it('is cleared by its session, and clearing none commits nothing', () => {
      const { s } = attached()
      const set = recordCoordinatorStop(s, { sessionId: 'coord1', resetsAt: RESET }, NOW)
      if (!set.ok) throw new Error(set.error)
      const cleared = clearCoordinatorStop(set.state, { sessionId: 'coord1' })
      if (!cleared.ok) throw new Error(cleared.error)
      expect(cleared.state.runs[0]).not.toHaveProperty('coordinatorStop')
      expect(clearCoordinatorStop(cleared.state, { sessionId: 'coord1' })).toMatchObject({ ok: true, value: null })
    })

    it('goes with the slot on a rekey, is dropped on detach, and a new attach starts without it', () => {
      const { s, runId } = attached()
      const set = recordCoordinatorStop(s, { sessionId: 'coord1', resetsAt: RESET }, NOW)
      if (!set.ok) throw new Error(set.error)
      const moved = unwrap<{ id: string }>(rekeyCoordinator(set.state, { oldSessionId: 'coord1', newSessionId: 'coord2' }) as never).state
      expect(moved.runs[0].coordinatorStop).toEqual({ since: NOW, resetsAt: RESET })
      const reattached = unwrap<{ id: string }>(attachCoordinator(moved, { runId, sessionId: 'coord3' }) as never).state
      expect(reattached.runs[0]).not.toHaveProperty('coordinatorStop')
      const detached = unwrap<{ id: string }>(detachCoordinator(moved, { runId }) as never).state
      expect(detached.runs[0]).not.toHaveProperty('coordinatorStop')
    })
  })

  // 회차는 자신이 도는 Run 이므로 관리자가 필요하고, 누구로 할지는 템플릿을 만든 사람이 정했다.
  // 세션 id 와 실패 횟수는 정의가 아니라 지난 회차의 결과라 물려주지 않는다
  // 계정은 이제 계획에 한 벌만 있다 — 회차가 물려받을 것이 없고, 읽는 쪽이 계획을 본다.
  // 세션 id 는 회차의 것이라 새 회차에는 없다.
  it('회차는 계정을 복사하지 않고, 세션도 물려받지 않는다', () => {
    const t = unwrap<{ id: string }>(
      createJob(
        emptyState(),
        {
          objective: '매일',
          cwd: 'D:/p',
          coordinatorAccountId: 'acc1',
          schedule: { kind: 'daily', time: '09:00' }
        },
        NOW
      ) as never
    )
    // 1회차에 관리자를 붙였다가 뗀다 — 세션은 회차의 것이므로 계획에는 붙일 자리가 없다.
    const first = unwrap<{ id: string }>(startJobRun(t.state, t.value.id, FIRE) as never)
    let st = unwrap<{ id: string }>(
      attachCoordinator(first.state, { runId: first.value.id, sessionId: 'sess-1' }) as never
    ).state
    st = unwrap<{ id: string }>(detachCoordinator(st, { runId: first.value.id }) as never).state
    // 2회차는 1회차의 세션을 물려받지 않는다.
    const child = unwrap<{ id: string }>(startJobRun(st, t.value.id, LATER) as never)
    const saved = child.state.runs.find((r) => r.id === child.value.id)!
    expect(child.state.jobs[0].coordinatorAccountId).toBe('acc1')
    expect(saved).not.toHaveProperty('coordinatorAccountId')
    expect(saved).not.toHaveProperty('coordinatorSessionId')
  })
})

describe('bindNativeSession', () => {
  const opened = (): OrchState => {
    const r0 = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const r1 = unwrap<Task>(
      createTask(r0.state, { runId: r0.value.id, title: 't', spec: 's', deps: [] }, NOW)
    )
    const r2 = unwrap<{ id: string }>(
      openDispatch(
        r1.state,
        {
          taskId: r1.value.id,
          provider: 'claude',
          accountId: 'a1',
          sessionId: 'sess-1',
          cwd: 'D:/p',
          specPath: 'D:/spec.md'
        },
        NOW
      )
    )
    return r2.state
  }

  it('records the provider session id on an open dispatch', () => {
    const s = opened()
    const r = unwrap<{ nativeSessionId?: string }>(
      bindNativeSession(s, { dispatchId: s.dispatches[0].id, nativeSessionId: 'claude-uuid' })
    )
    expect(r.value.nativeSessionId).toBe('claude-uuid')
    expect(r.state.dispatches[0].nativeSessionId).toBe('claude-uuid')
  })

  it('the same value again returns the state untouched', () => {
    const open1 = opened()
    const dispatchId = open1.dispatches[0].id
    const s = unwrap<unknown>(
      bindNativeSession(open1, { dispatchId, nativeSessionId: 'x' })
    ).state
    const r = bindNativeSession(s, { dispatchId: s.dispatches[0].id, nativeSessionId: 'x' })
    expect(r.ok && r.state).toBe(s)
  })

  it('a different value replaces (a roll respawned the process)', () => {
    const open1 = opened()
    const dispatchId = open1.dispatches[0].id
    const s = unwrap<unknown>(
      bindNativeSession(open1, { dispatchId, nativeSessionId: 'x' })
    ).state
    const r = unwrap<{ nativeSessionId?: string }>(
      bindNativeSession(s, { dispatchId: s.dispatches[0].id, nativeSessionId: 'y' })
    )
    expect(r.value.nativeSessionId).toBe('y')
  })

  it('rejects an unknown dispatch and a closed one', () => {
    const s = opened()
    expect(bindNativeSession(s, { dispatchId: 'nope', nativeSessionId: 'x' })).toEqual({
      ok: false,
      error: 'unknown dispatch: nope'
    })
    const closed = unwrap<unknown>(
      closeDispatch(s, { sessionId: 'sess-1', exitCode: 0 }, LATER)
    ).state
    const r = bindNativeSession(closed, { dispatchId: s.dispatches[0].id, nativeSessionId: 'x' })
    expect(r.ok).toBe(false)
  })
})

describe('beginValidation', () => {
  const taskDispatchedFixture = (): OrchState => {
    const r0 = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const r1 = unwrap<Task>(
      createTask(r0.state, { runId: r0.value.id, title: 't', spec: 'do it', deps: [] }, NOW)
    )
    const r2 = unwrap<{ id: string }>(
      openDispatch(
        r1.state,
        {
          taskId: r1.value.id,
          provider: 'codex',
          accountId: 'acc1',
          sessionId: 'sess-1',
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/x.md'
        },
        NOW
      )
    )
    return r2.state
  }

  // G3a final review M2: ready → validating is the lifecycle Task's own move, not recovery's
  it('refuses a ready Task: a ready Task has no work to check', () => {
    const r0 = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const r1 = unwrap<Task>(createTask(r0.state, { runId: r0.value.id, title: 't', spec: 'do it', deps: [] }, NOW))
    expect(r1.value.status).toBe('ready')
    expect(beginValidation(r1.state, { taskId: r1.value.id }, NOW).ok).toBe(false)
  })

  it('moves a dispatched Task into validating so its check can run', () => {
    const s = taskDispatchedFixture()
    const before = s.tasks[0]
    const r = unwrap<Task>(beginValidation(s, { taskId: before.id }, LATER))
    expect(r.value.status).toBe('validating')
    expect(r.value.updatedAt).toBe(LATER)
  })

  it('refuses a Task that is not dispatched, and an unknown one', () => {
    const s = taskDispatchedFixture()
    const validating = unwrap<Task>(beginValidation(s, { taskId: s.tasks[0].id }, LATER)).state
    expect(beginValidation(validating, { taskId: s.tasks[0].id }, LATEST).ok).toBe(true) // already there: no-op
    expect(beginValidation(s, { taskId: 'nope' }, LATER)).toEqual({ ok: false, error: 'unknown task: nope' })
    // a Task that never reached dispatched cannot enter its check
    const pending = { ...s, tasks: [{ ...s.tasks[0], status: 'pending' as const }] }
    const refused = beginValidation(pending, { taskId: s.tasks[0].id }, LATER)
    expect(refused.ok).toBe(false)
  })
})

describe('a recovery Gate on a dispatched Task', () => {
  const taskDispatchedFixture = (): OrchState => {
    const r0 = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const r1 = unwrap<Task>(
      createTask(r0.state, { runId: r0.value.id, title: 't', spec: 'do it', deps: [] }, NOW)
    )
    const r2 = unwrap<{ id: string }>(
      openDispatch(
        r1.state,
        {
          taskId: r1.value.id,
          provider: 'codex',
          accountId: 'acc1',
          sessionId: 'sess-1',
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/x.md'
        },
        NOW
      )
    )
    return r2.state
  }

  it('is allowed once the dispatch is closed, and still refused while it is open', () => {
    const s = taskDispatchedFixture()
    const open = createGate(s, { taskId: s.tasks[0].id, question: 'q' }, LATER)
    expect(open.ok).toBe(false) // an open dispatch still wins

    const closed = unwrap<unknown>(closeDispatch(s, { sessionId: 'sess-1', exitCode: 1 }, LATER)).state
    const gated = unwrap<Gate>(createGate(closed, { taskId: s.tasks[0].id, question: 'q' }, LATEST))
    expect(gated.state.tasks[0].status).toBe('blocked')
  })
})

// The restart cleanup's rule for one Dispatch, so the pending-report drain can apply it to a
// Dispatch it could not deliver a report to instead of leaving the Task waiting for the next start.
describe('writeOffDispatch', () => {
  it('ends an open Dispatch with no outcome to assert', () => {
    const { s, dispatchId } = seed()
    const r = writeOffDispatch(s, { dispatchId }, LATER)
    expect(r.closed).toBe(true)
    expect(r.state.dispatches[0].endedAt).toBe(LATER)
    expect(r.state.dispatches[0].workerState).toBe('outcome_unknown')
    expect(r.state.dispatches[0].outcome).toBeUndefined()
  })

  // The Task is left exactly as the restart cleanup leaves it: an outcome nobody can prove is not
  // asserted, and consecutiveFailures is not a place to record that the app went down.
  it('does not touch a dispatched Task', () => {
    const { s, dispatchId, taskId } = seed()
    const r = writeOffDispatch(s, { dispatchId }, LATER)
    const t = r.state.tasks.find((x) => x.id === taskId)
    expect(t?.status).toBe('dispatched')
    expect(t?.consecutiveFailures).toBe(0)
    expect(r.interrupted).toBeNull()
    expect(r.stuck).toBe(false)
  })

  // The whole reason this is one function and not `endedAt = now`: a Task the app was in the middle
  // of validating owes a Gate, and the restart cleanup is where that rule is written.
  it('gates a validating Task, the way the restart cleanup does', () => {
    const { s, dispatchId, taskId } = seed()
    const validating: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status: 'validating' as const } : t))
    }
    const r = writeOffDispatch(validating, { dispatchId }, LATER)
    expect(r.interrupted).toBe('validation')
    expect(r.state.tasks[0].status).toBe('blocked')
    expect(r.state.gates.map((g) => g.question)).toEqual(['The app restarted and the checks were cut off. Run them again?'])
    expect(writeOffDispatch(validating, { dispatchId, lang: 'ko' }, LATER).state.gates[0].question).toBe('앱이 재시작되어 검증이 중단되었습니다. 다시 검증할까요?')
  })

  it('gates a reviewing Task through blockForReview', () => {
    const { s, dispatchId, taskId } = seed()
    const reviewing: OrchState = {
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status: 'reviewing' as const } : t))
    }
    const r = writeOffDispatch(reviewing, { dispatchId }, LATER)
    expect(r.interrupted).toBe('review')
    expect(r.state.gates[0].question).toContain('task-update --status completed')
  })

  // A second open Dispatch on the same Task is what createGate refuses to gate around. Nothing is
  // lost and nothing is asserted; the caller is told so it can say why the Task did not move.
  // openDispatch never makes this state -- orchestration.json outlives the process and is hand
  // edited, which is the same reason candidates() guards a `dispatched` Task with no Dispatch.
  it('reports a Task it could not interrupt rather than forcing it', () => {
    const { s, dispatchId, taskId } = seed()
    const validating: OrchState = {
      ...s,
      dispatches: [...s.dispatches, { ...s.dispatches[0], id: 'dsp_second', sessionId: 'sess2' }],
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status: 'validating' as const } : t))
    }
    const r = writeOffDispatch(validating, { dispatchId }, EVEN_LATER)
    expect(r.closed).toBe(true)
    expect(r.stuck).toBe(true)
    expect(r.interrupted).toBeNull()
    expect(r.state.tasks[0].status).toBe('validating')
    expect(r.state.gates).toHaveLength(0)
  })

  it('changes nothing for a Dispatch that is already closed, or one it has never heard of', () => {
    const { s, dispatchId } = seed()
    const once = writeOffDispatch(s, { dispatchId }, LATER)
    const twice = writeOffDispatch(once.state, { dispatchId }, LATEST)
    expect(twice.closed).toBe(false)
    expect(twice.state).toBe(once.state)
    const never = writeOffDispatch(s, { dispatchId: 'dsp_nope' }, LATER)
    expect(never.closed).toBe(false)
    expect(never.state).toBe(s)
  })
})

describe('applyReviewResult — convergence', () => {
  /** convergence Run, 검토 걸린 Task 를 reviewing 까지 보내고 검토 Dispatch 를 연 상태 */
  const reviewing = (extra: Partial<Task> = {}, runExtra: Partial<import('./types').Job> = {}) => {
    const { s, taskId, dispatchId } = seed()
    const on: OrchState = {
      ...s,
      jobs: s.jobs.map((j) => ({ ...j, convergence: {}, ...runExtra })),
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, reviewRequested: true, ...extra } : t))
    }
    const done = unwrap(applyWorkerDone(on, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    const opened = unwrap<Dispatch>(
      openReviewDispatch(done.state, { taskId, provider: 'claude', accountId: 'accC', sessionId: 'rev1', cwd: 'D:/p', specPath: '' }, NOW) as never
    )
    return { s: opened.state, taskId, implId: dispatchId, reviewId: opened.value.id }
  }
  const high = { severity: 'high' as const, title: 'Session race', file: 'src/a.ts', line: 3 }
  const low = { severity: 'low' as const, title: 'naming' }

  it('blocking 이슈가 없으면 completed 이고 이슈는 reviewIssues 에 남는다', () => {
    const { s, taskId, reviewId } = reviewing()
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'succeeded', subject: 'ok', body: 'fine', issues: [low], repair: SAME }, LATER) as never)
    const task = r.state.tasks.find((x) => x.id === taskId)!
    expect(task.status).toBe('completed')
    expect(task.consecutiveFailures).toBe(0)
    expect(task.reviewIssues?.map((i) => [i.severity, i.blocking])).toEqual([['low', false]])
    expect(r.state.messages.at(-1)?.subject).toBe('Review approved (1 non-blocking note)')
  })

  // Universal agents Task 17 (it was a Gate saying an automatic repair needs an account worker, Phase 5 A1 final review
  // I5): an external agent's failed review is repaired by that same agent, with no account
  it('repairs an external agent’s failed review on that same agent, with no account and no question', () => {
    const { s, taskId, implId, reviewId } = reviewing()
    const agent = { id: 'ext_0a1b2c3d', name: 'O' }
    const ext: OrchState = { ...s, dispatches: s.dispatches.map((d) => (d.id === implId ? { ...d, accountId: '', externalAgent: agent } : d)) }
    const target: RepairTarget = { kind: 'external', cwd: 'D:/p', provider: 'claude', agent }
    const r = unwrap(applyReviewResult(ext, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'b', issues: [high], repair: target }, LATER) as never)
    expect(r.state.tasks.find((x) => x.id === taskId)?.status).toBe('dispatched')
    expect(r.state.gates).toHaveLength(0)
    const repair = r.state.dispatches.find((d) => d.repair)!
    expect(repair).toMatchObject({ repair: 'review-failure', retryOf: implId, externalAgent: agent, accountId: '', cwd: 'D:/p' })
    expect(repair.sessionId).toMatch(/^acp:work-[0-9a-f]{8}$/)
  })

  // Without a target (a caller that cannot say, like a Host whose app answers for it), no account worker is assumed: a person
  // is asked, with no word about accounts
  it('puts an external agent’s failed review to a person when no repair target was supplied', () => {
    const { s, taskId, implId, reviewId } = reviewing()
    const ext: OrchState = { ...s, dispatches: s.dispatches.map((d) => (d.id === implId ? { ...d, accountId: '', externalAgent: { id: 'ext_1', name: 'O' } } : d)) }
    const r = unwrap(applyReviewResult(ext, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'b', issues: [high] }, LATER) as never)
    expect(r.state.tasks.find((x) => x.id === taskId)?.status).toBe('blocked')
    expect(r.state.dispatches.some((d) => d.repair)).toBe(false)
    expect(r.state.gates.find((g) => g.taskId === taskId)?.question).toContain('no repair target was supplied')
    expect(r.state.gates.find((g) => g.taskId === taskId)?.question).not.toContain('account')
  })

  it('names the external reviewer in the blocking-issues message, not the provider', () => {
    const { s, taskId, reviewId } = reviewing()
    const ext: OrchState = {
      ...s,
      dispatches: s.dispatches.map((d) => (d.id === reviewId ? { ...d, externalReviewer: { id: 'ext_1', name: 'Gemini' } } : d))
    }
    const r = unwrap(applyReviewResult(ext, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'see file', issues: [high, low], repair: SAME }, LATER) as never)
    expect(r.state.messages.at(-1)?.subject).toBe('Gemini review found 1 blocking issue')
  })

  it('blocking 이슈가 있으면 같은 구현 세션에 review-failure repair 를 연다', () => {
    const { s, taskId, implId, reviewId } = reviewing()
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'see file', issues: [high, low], repair: SAME }, LATER) as never)
    const task = r.state.tasks.find((x) => x.id === taskId)!
    expect(task.status).toBe('dispatched')
    expect(task.consecutiveFailures).toBe(1)
    const repair = r.state.dispatches.find((d) => d.repair)!
    expect(repair).toMatchObject({ repair: 'review-failure', retryOf: implId, sessionId: 'sess1' })
    expect(r.state.dispatches.find((d) => d.id === reviewId)?.outcome).toBe('failed')
    expect(r.state.messages.at(-1)?.subject).toBe('claude review found 1 blocking issue')
  })

  // repair 메시지 본문은 repair 하는 워커에게 전해지는 유일한 기록이다 — 그 모양을 아무도
  // 확인하지 않고 있었다. 하나는 file:line 이 있는 경우, 하나는 없는 경우다.
  it('repair 메시지 본문에 blocking 이슈를 번호를 매겨 나열한다', () => {
    const { s, taskId, reviewId } = reviewing()
    const high2 = { severity: 'high' as const, title: 'Missing null check' }
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'see file', issues: [high, high2], repair: SAME }, LATER) as never)
    const body = r.state.messages.at(-1)?.body ?? ''
    // 리터럴로 이어 붙이지 않는다 — "파일명.ts:숫자" 모양은 lineNumberCitations 테스트가 (이 코드
    // 자신을 줄 번호로 인용한 주석으로 오인해) 위반으로 잡는다. 여기서는 그런 주석이 아니라 리뷰
    // 이슈의 file:line 표시이므로, 조립해서 그 모양을 피한다.
    expect(body).toContain(`1. HIGH: ${high.title} (${high.file}:${high.line})`)
    expect(body).toContain('2. HIGH: Missing null check')
  })

  // normalizeIssues 의 규칙(파일 없음 -> outcome 만으로 정한다) 을 이 경로에서도 확인한다
  it('issues 가 undefined 면(판정 파일 없음) outcome 만으로 정한다 — failed 는 blocking 이슈 하나를 만든다', () => {
    const { s, taskId, implId, reviewId } = reviewing()
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'no good', body: 'missing tests', repair: SAME }, LATER) as never)
    const task = r.state.tasks.find((x) => x.id === taskId)!
    expect(task.status).toBe('dispatched')
    expect(task.reviewIssues).toHaveLength(1)
    expect(task.reviewIssues?.[0]).toMatchObject({ severity: 'high', blocking: true, title: 'no good', description: 'missing tests' })
    expect(r.state.dispatches.find((d) => d.repair)?.retryOf).toBe(implId)
  })

  // routeFailure 의 가드다 — convergence Run 은 repair 대상 없이 조용히 다른 경로로 떨어지지 않는다.
  // **err 가 아니라 Gate 다(전체 브랜치 리뷰, Finding 4)** — state.test.ts 의 같은 이름 테스트
  // (applyValidationResult 쪽)와 같은 이유.
  it('convergence Run 인데 repair 대상이 없으면 조용히 버리지 않고 Gate(repairFailed) 로 보낸다', () => {
    const { s, taskId, reviewId } = reviewing()
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'b', issues: [high] }, LATER) as never)
    const task = r.state.tasks.find((x) => x.id === taskId)!
    expect(task.status).toBe('blocked')
    const gate = r.state.gates.at(-1)!
    expect(gate.kind).toBe('convergence-blocked')
    expect(gate.question).toContain('no repair target was supplied')
  })

  it('succeeded 라고 해도 high 이슈가 있으면 repair 다 — 승인이 발견을 덮지 못한다', () => {
    const { s, taskId, reviewId } = reviewing()
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'succeeded', subject: 'ok', body: 'b', issues: [high], repair: SAME }, LATER) as never)
    expect(r.state.tasks.find((x) => x.id === taskId)?.status).toBe('dispatched')
  })

  it('medium 임계값이면 medium 도 막는다', () => {
    const { s, taskId, reviewId } = reviewing({}, { convergence: { blockingSeverity: 'medium' } })
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'succeeded', subject: 'ok', body: 'b', issues: [{ severity: 'medium', title: 'm' }], repair: SAME }, LATER) as never)
    expect(r.state.tasks.find((x) => x.id === taskId)?.status).toBe('dispatched')
  })

  it('깨진 파일은 검토 Dispatch 를 닫고 Gate 다', () => {
    const { s, taskId, reviewId } = reviewing()
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'succeeded', subject: 'ok', body: 'b', issues: 'malformed', repair: SAME }, LATER) as never)
    const task = r.state.tasks.find((x) => x.id === taskId)!
    expect(task.status).toBe('blocked')
    expect(r.state.dispatches.find((d) => d.id === reviewId)?.endedAt).toBe(LATER)
    expect(r.state.gates.at(-1)?.question).toContain('could not be parsed')
  })

  it('라운드 상한에 닿았는데 아직 blocking 이면 소진 Gate 다', () => {
    const { s, taskId, reviewId } = reviewing({}, { convergence: { maxReviewRounds: 1 } })
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'b', issues: [high], repair: SAME }, LATER) as never)
    const task = r.state.tasks.find((x) => x.id === taskId)!
    expect(task.status).toBe('blocked')
    expect(r.state.gates.at(-1)?.kind).toBe('convergence-exhausted')
    expect(r.state.gates.at(-1)?.options).toEqual(['retry-once', 'mark-failed'])
    expect(r.state.gates.at(-1)?.question).toContain('HIGH Session race')
  })

  // Important 수정: 소진 Gate 가 말하는 repair 수는 repairCountOf(실제로 연 repair Dispatch) 다 —
  // maxFixAttempts(기본 3) 가 아니다. 한 번만 고친 뒤 두 번째 라운드에서 다시 막히면 "1" 이어야
  // 한다, "3" 이 아니다.
  it('review 라운드 소진은 실제로 연 repair 수를 말한다 — 한 번 고친 뒤라면 1 이다, 3 이 아니다', () => {
    const { s, taskId, reviewId } = reviewing() // 기본 정책: maxReviewRounds 2, maxFixAttempts 3
    // 1라운드: blocking, repair 하나를 연다
    const r1 = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'r1', body: 'b', issues: [high], repair: SAME }, LATER) as never)
    const repair1 = r1.state.dispatches.find((d) => d.repair)!
    expect(repair1.repair).toBe('review-failure')
    // repair 가 보고하고(같은 세션) 다시 검토로 간다
    const backToReview = unwrap(
      applyWorkerDone(r1.state, { taskId, dispatchId: repair1.id, outcome: 'succeeded', subject: 's2', body: 'b2' }, LATER) as never
    )
    expect(backToReview.state.tasks.find((t) => t.id === taskId)?.status).toBe('reviewing')
    const opened2 = unwrap<Dispatch>(
      openReviewDispatch(backToReview.state, { taskId, provider: 'claude', accountId: 'accC', sessionId: 'rev2', cwd: 'D:/p', specPath: '' }, LATER) as never
    )
    // 2라운드: 다시 blocking — 기본 maxReviewRounds(2) 에 닿는다
    const r2 = unwrap(
      applyReviewResult(opened2.state, { taskId, dispatchId: opened2.value.id, outcome: 'failed', subject: 'r2', body: 'b', issues: [high], repair: SAME }, EVEN_LATER) as never
    )
    const task = r2.state.tasks.find((x) => x.id === taskId)!
    expect(task.status).toBe('blocked')
    const gate = r2.state.gates.at(-1)!
    expect(gate.kind).toBe('convergence-exhausted')
    expect(gate.options).toEqual(['retry-once', 'mark-failed'])
    expect(gate.question).toContain('after 1 repair(s)')
  })

  // Minor 수정: 표(설계 §5.1)에서 멈춤이 소진보다 위다 — 라운드 상한에 닿았어도 convergenceOff 면
  // 소진 Gate 가 아니라 멈춤 Gate 다. check 경로는 routeFailure 에 전부 맡겨 이미 이 순서를 지킨다;
  // 검토 경로는 라운드 상한을 자체로 보므로 여기서 같은 순서를 확인한다.
  it('convergenceOff 인 Task 는 라운드 상한에 닿았어도 소진이 아니라 멈춤 Gate 다', () => {
    const { s, taskId, reviewId } = reviewing({ convergenceOff: true }, { convergence: { maxReviewRounds: 1 } })
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'b', issues: [high], repair: SAME }, LATER) as never)
    const task = r.state.tasks.find((x) => x.id === taskId)!
    expect(task.status).toBe('blocked')
    expect(r.state.gates.at(-1)?.kind).toBe('convergence-blocked')
    expect(r.state.gates.at(-1)?.question).toContain('Auto-fix is stopped')
  })

  it('check 예산이 다했어도 소진 Gate 다', () => {
    const { s, taskId, reviewId } = reviewing({ consecutiveFailures: 3 })
    const r = unwrap(applyReviewResult(s, { taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'b', issues: [high], repair: SAME }, LATER) as never)
    expect(r.state.gates.at(-1)?.kind).toBe('convergence-exhausted')
  })

  it('꺼진 Run 은 이슈를 무시하고 지금과 같다', () => {
    const { s, taskId, dispatchId } = seed()
    const old: OrchState = { ...s, tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, reviewRequested: true } : t)) }
    const done = unwrap(applyWorkerDone(old, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    const opened = unwrap<Dispatch>(openReviewDispatch(done.state, { taskId, provider: 'claude', accountId: 'accC', sessionId: 'rev1', cwd: 'D:/p', specPath: '' }, NOW) as never)
    const r = unwrap(applyReviewResult(opened.state, { taskId, dispatchId: opened.value.id, outcome: 'failed', subject: 'nope', body: 'why', issues: [low] }, LATER) as never)
    const task = r.state.tasks.find((x) => x.id === taskId)!
    expect(task.status).toBe('failed')
    expect(task.reviewIssues).toBeUndefined()
    expect(r.state.messages.at(-1)?.subject).toBe('review failed')
    expect(r.state.messages.at(-1)?.body).toContain('Retry with worker-start --retry-of')
  })
})

describe('interruptStalledTask — convergence Run 은 다시 돌린다', () => {
  it('validating 이면 resume: validation 이고 Gate 를 열지 않는다', () => {
    const { s, taskId, dispatchId } = seed()
    const on: OrchState = {
      ...s,
      jobs: s.jobs.map((j) => ({ ...j, convergence: {} })),
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigIds: ['cfg1'] } : t))
    }
    const v = unwrap(applyWorkerDone(on, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    const r = interruptStalledTask(v.state, { taskId }, LATER)
    expect(r).toMatchObject({ interrupted: null, resume: 'validation', stuck: false })
    expect(r.state.gates).toHaveLength(0)
    expect(r.state.tasks.find((x) => x.id === taskId)?.status).toBe('validating')
  })
  it('reviewing 이면 resume: review 다', () => {
    const { s, taskId, dispatchId } = seed()
    const on: OrchState = {
      ...s,
      jobs: s.jobs.map((j) => ({ ...j, convergence: {} })),
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, reviewRequested: true } : t))
    }
    const v = unwrap(applyWorkerDone(on, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    expect(interruptStalledTask(v.state, { taskId }, LATER)).toMatchObject({ interrupted: null, resume: 'review' })
  })
  // Asked, whoever handed it over can only answer, and an answer does the finished work again from the start
  it('work another computer handed over is checked and reviewed again without a question, in no convergence Run too', () => {
    const asks: [Partial<Task>, string][] = [[{ validateConfigIds: ['cfg1'] }, 'validation'], [{ reviewRequested: true }, 'review']]
    for (const [ask, resume] of asks) {
      const { s, taskId, dispatchId } = seed()
      const on: OrchState = {
        ...s,
        jobs: s.jobs.map((j) => ({ ...j, placed: { key: 'k', from: 'laptop', base: 'b' } })),
        tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, ...ask } : t))
      }
      const v = unwrap(applyWorkerDone(on, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
      const r = interruptStalledTask(v.state, { taskId }, LATER)
      expect(r).toEqual({ state: v.state, interrupted: null, resume, stuck: false })
    }
  })
  it('꺼진 Run 은 지금처럼 Gate 를 연다', () => {
    const { s, taskId, dispatchId } = seed()
    const old: OrchState = { ...s, tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigIds: ['cfg1'] } : t)) }
    const v = unwrap(applyWorkerDone(old, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    const r = interruptStalledTask(v.state, { taskId }, LATER)
    expect(r).toMatchObject({ interrupted: 'validation', resume: null })
    expect(r.state.gates).toHaveLength(1)
  })
  // 위 테스트는 꺼진 Run 의 validating 쪽만 본다 — reviewing 쪽도 같은 resume: null 이어야 한다
  it('꺼진 Run 의 reviewing Task 도 Gate 를 열고 resume 은 null 이다', () => {
    const { s, taskId, dispatchId } = seed()
    const old: OrchState = { ...s, tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, reviewRequested: true } : t)) }
    const v = unwrap(applyWorkerDone(old, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    const r = interruptStalledTask(v.state, { taskId }, LATER)
    expect(r).toMatchObject({ interrupted: 'review', resume: null })
    expect(r.state.gates).toHaveLength(1)
  })
})

// Remote short resources, final review (Review Focus 4): a review held at a Runtime's gate opened nothing, and nothing
// of a hold is persisted. A restart finds its Task under review with the work ended and no reviewer ever started. No
// reviewer was lost, so there is nothing to ask a person: the review is owed, and the load and the sweep say so
describe('interruptStalledTask: a review that never started, outside a convergence Run', () => {
  const underReview = (): { state: OrchState; taskId: string } => {
    const { s, taskId, dispatchId } = seed()
    const old: OrchState = { ...s, tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, reviewRequested: true } : t)) }
    const v = unwrap(applyWorkerDone(old, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    return { state: v.state, taskId }
  }

  it('is owed the review when the asker resumes one: no Gate, and the Task stays under review', () => {
    const { state, taskId } = underReview()
    const r = interruptStalledTask(state, { taskId, unstartedReview: 'resume' }, LATER)
    expect(r).toEqual({ state, interrupted: null, resume: 'review', stuck: false })
    expect(r.state.tasks.find((x) => x.id === taskId)?.status).toBe('reviewing')
  })

  it('is asked about as before by an asker that does not say so (a live Host that finds nothing checking it)', () => {
    const { state, taskId } = underReview()
    expect(interruptStalledTask(state, { taskId }, LATER)).toMatchObject({ interrupted: 'review', resume: null })
    const asked = (lang: Lang): string => interruptStalledTask(state, { taskId, lang }, LATER).state.gates[0].question
    expect(asked('en')).toMatch(/^The review could not be run: the app restarted and the review was cut off\n/)
    expect(asked('ko')).toMatch(/^검토를 실행할 수 없습니다: 앱이 재시작되어 검토가 중단되었습니다\n/)
  })

  it('a review whose reviewer did start is still a question: that reviewer is gone', () => {
    const { state, taskId } = underReview()
    const opened = unwrap<Dispatch>(openReviewDispatch(state, { taskId, provider: 'claude', accountId: 'accC', sessionId: 'rev1', cwd: 'D:/p', specPath: '' }, NOW) as never)
    const ended: OrchState = { ...opened.state, dispatches: opened.state.dispatches.map((d) => (d.id === opened.value.id ? { ...d, endedAt: LATER } : d)) }
    const r = interruptStalledTask(ended, { taskId, unstartedReview: 'resume' }, LATER)
    expect(r).toMatchObject({ interrupted: 'review', resume: null })
    expect(r.state.gates).toHaveLength(1)
  })

  it('a Task under review with no work that ended succeeded is still a question: nothing says what to review', () => {
    const { state, taskId } = underReview()
    const none: OrchState = { ...state, dispatches: state.dispatches.filter((d) => d.taskId !== taskId) }
    expect(interruptStalledTask(none, { taskId, unstartedReview: 'resume' }, LATER)).toMatchObject({ interrupted: 'review', resume: null })
    const failed: OrchState = { ...state, dispatches: state.dispatches.map((d) => (d.taskId === taskId ? { ...d, outcome: 'failed' as const } : d)) }
    expect(interruptStalledTask(failed, { taskId, unstartedReview: 'resume' }, LATER)).toMatchObject({ interrupted: 'review', resume: null })
  })

  it('a check that was interrupted is asked about either way', () => {
    const { s, taskId, dispatchId } = seed()
    const old: OrchState = { ...s, tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, validateConfigIds: ['cfg1'] } : t)) }
    const v = unwrap(applyWorkerDone(old, { taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    expect(interruptStalledTask(v.state, { taskId, unstartedReview: 'resume' }, LATER)).toMatchObject({ interrupted: 'validation', resume: null })
  })
})

// 설계 G3(명세 §37·§36)
describe('stampPolicySnapshot', () => {
  /** seed() 는 부를 때마다 새 id 를 만든다 — 하나를 잡아 두고 쓴다 */
  const armed = (): { s: OrchState; id: string } => {
    const { s, taskId } = seed()
    return { s, id: taskId }
  }

  it('처음이면 지문을 찍는다', () => {
    const { s, id } = armed()
    const next = stampPolicySnapshot(s, { taskId: id, key: 'K1' }, NOW)
    const t = next.tasks.find((x) => x.id === id)!
    expect(t.policySnapshot).toEqual({ key: 'K1', capturedAt: NOW })
    expect(t.policyChanged).toBeUndefined()
  })

  it('같은 지문이면 아무것도 바뀌지 않는다', () => {
    const { s, id } = armed()
    const first = stampPolicySnapshot(s, { taskId: id, key: 'K1' }, NOW)
    const again = stampPolicySnapshot(first, { taskId: id, key: 'K1' }, '2026-09-20T00:00:00.000Z')
    const t = again.tasks.find((x) => x.id === id)!
    expect(t.policySnapshot!.capturedAt).toBe(NOW)
    expect(t.policyChanged).toBeUndefined()
  })

  // 막지 않는다 — 표시만 한다(설계 B7)
  it('지문이 달라지면 표시를 세운다. 스냅숏은 처음 것 그대로다', () => {
    const { s, id } = armed()
    const first = stampPolicySnapshot(s, { taskId: id, key: 'K1' }, NOW)
    const changed = stampPolicySnapshot(first, { taskId: id, key: 'K2' }, '2026-09-20T00:00:00.000Z')
    const t = changed.tasks.find((x) => x.id === id)!
    expect(t.policyChanged).toBe(true)
    expect(t.policySnapshot).toEqual({ key: 'K1', capturedAt: NOW })
  })

  // 되돌려 놓아도 "그 사이에 바뀌어 있었다" 는 사실은 남는다
  it('한 번 세운 표시는 원래 지문으로 돌아와도 내리지 않는다', () => {
    const { s, id } = armed()
    const first = stampPolicySnapshot(s, { taskId: id, key: 'K1' }, NOW)
    const changed = stampPolicySnapshot(first, { taskId: id, key: 'K2' }, NOW)
    const back = stampPolicySnapshot(changed, { taskId: id, key: 'K1' }, NOW)
    expect(back.tasks.find((x) => x.id === id)!.policyChanged).toBe(true)
  })

  it('없는 Task 면 그대로 돌려준다', () => {
    const { s } = armed()
    expect(stampPolicySnapshot(s, { taskId: 'nope', key: 'K1' }, NOW)).toBe(s)
  })
})

describe('rekeyCoordinator (S6 R14)', () => {
  it('moves the slot that names the old session, and nothing else', () => {
    const planned = createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW)
    if (!planned.ok) throw new Error(planned.error)
    const started = startJobRun(planned.state, planned.value.id, NOW)
    if (!started.ok) throw new Error(started.error)
    const withSlot = attachCoordinator(started.state, { runId: started.value.id, sessionId: 'old' })
    if (!withSlot.ok) throw new Error(withSlot.error)
    const r = rekeyCoordinator(withSlot.state, { oldSessionId: 'old', newSessionId: 'new' })
    expect(r.ok && r.value?.coordinatorSessionId).toBe('new')
    const none = rekeyCoordinator(withSlot.state, { oldSessionId: 'other', newSessionId: 'new' })
    expect(none.ok && none.value).toBeNull()
    expect(none.ok && none.state).toBe(withSlot.state)
  })
})

// F65, U1, R1, R2: a schedule firing behaves like `jobs run` of that Job.
describe('a fired Run of a scheduled Job', () => {
  it('runGatedForTask lets a fired Run’s Tasks through: only the definition is gated (R1)', () => {
    const { s, templateId, aId } = template()
    const { state, value: child } = unwrap<{ id: string }>(startJobRun(s, templateId, FIRE) as never)
    const copy = state.tasks.find((t) => t.runId === child.id && t.title === 'A')!
    expect(runGatedForTask(state, copy)).toBe(false)
    // The definition Task has no Run, and that alone gates it.
    expect(runGatedForTask(state, state.tasks.find((t) => t.id === aId)!)).toBe(true)
  })

  it('a Run of a scheduled Job with no coordinator account is placed by the app, decided when it starts (R2)', () => {
    const { s, templateId } = template()
    // The template carries no autoDispatch, as every scheduled Job on disk does.
    expect(s.jobs.find((j) => j.id === templateId)!.autoDispatch).toBeUndefined()
    const { state, value: child } = unwrap<{ id: string }>(startJobRun(s, templateId, FIRE) as never)
    expect(state.runs.find((r) => r.id === child.id)!.autoDispatch).toBe(true)
  })

  it('a Run of a scheduled Job with a coordinator account is left to its coordinator', () => {
    const { s, templateId } = template()
    const withCoordinator: OrchState = {
      ...s,
      jobs: s.jobs.map((j) => (j.id === templateId ? { ...j, coordinatorAccountId: 'acc1' } : j))
    }
    const { state, value: child } = unwrap<{ id: string }>(startJobRun(withCoordinator, templateId, FIRE) as never)
    expect(state.runs.find((r) => r.id === child.id)).not.toHaveProperty('autoDispatch')
  })

  it('a Run of a Job with no schedule carries nothing of its own: the Job says who drives it', () => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    expect(state.runs.find((r) => r.id === run.id)).not.toHaveProperty('autoDispatch')
  })
})

// Task 1 fix round 1, M4 and I1: the attach ends the start, and a Run has one driver.
describe('attachCoordinator — fix round 1', () => {
  it('drops the Run’s own autoDispatch and its start mark', () => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const s: OrchState = {
      ...state,
      runs: state.runs.map((r) => (r.id === run.id ? { ...r, autoDispatch: true, coordinatorStartingAt: NOW } : r))
    }
    const { state: after } = unwrap<{ id: string }>(attachCoordinator(s, { runId: run.id, sessionId: 'c1' }) as never)
    const attached = after.runs.find((r) => r.id === run.id)!
    expect(attached.coordinatorSessionId).toBe('c1')
    expect(attached).not.toHaveProperty('autoDispatch')
    expect(attached).not.toHaveProperty('coordinatorStartingAt')
  })
})

// R4 (2026-09-25): command.ts's commit() no longer reads an `unknown ` prefix; a refusal is a 404 only
// when it is marked `missing` here. Every not-found refusal commit() can reach must carry the mark, or
// that command drops silently from 404 (exit 4) to 400 (exit 2).
describe('없는 id 의 거절은 missing 을 싣는다 (R4)', () => {
  const refusal = (r: { ok: boolean }): { error: string; missing?: true } => {
    expect(r.ok).toBe(false)
    return r as unknown as { error: string; missing?: true }
  }
  const scheduled = (): { s: OrchState; jobId: string } => {
    const planned = unwrap<{ id: string }>(
      createJob(emptyState(), { objective: 'o', cwd: 'D:/p', schedule: { kind: 'daily', time: '09:00' } }, NOW) as never
    )
    return { s: planned.state, jobId: planned.value.id }
  }

  it('pauseSchedule·resumeSchedule: 없는 Job 은 missing, 예약이 아닌 Job 은 아니다', () => {
    const { s } = seed()
    expect(refusal(pauseSchedule(s, 'job_nope', NOW))).toEqual({ ok: false, error: 'unknown job: job_nope', missing: true })
    expect(refusal(resumeSchedule(s, 'job_nope'))).toEqual({ ok: false, error: 'unknown job: job_nope', missing: true })
    const plain = s.jobs[0].id
    expect(refusal(pauseSchedule(s, plain, NOW)).missing).toBeUndefined()
    expect(refusal(resumeSchedule(s, plain)).missing).toBeUndefined()
  })

  it('resumeRun·setRunWorktree: 없는 회차는 missing, 이미 있는 worktree 는 아니다', () => {
    const { s, runId } = seed()
    expect(refusal(resumeRun(s, 'run_nope', NOW))).toEqual({ ok: false, error: 'unknown run: run_nope', missing: true })
    expect(refusal(setRunWorktree(s, 'run_nope', 'D:/w'))).toEqual({ ok: false, error: 'unknown run: run_nope', missing: true })
    const once = unwrap(setRunWorktree(s, runId, 'D:/w') as never)
    expect(refusal(setRunWorktree(once.state, runId, 'D:/w2')).missing).toBeUndefined()
  })

  it('createTask: 없는 회차·Job·deps·parent 는 모두 missing, 빈 spec 은 아니다', () => {
    const { s, runId } = seed()
    const base = { title: 't', spec: 's', deps: [] as string[] }
    expect(refusal(createTask(s, { ...base, runId: 'run_nope' }, NOW))).toEqual({ ok: false, error: 'unknown run: run_nope', missing: true })
    expect(refusal(createTask(s, { ...base, jobId: 'job_nope' }, NOW))).toEqual({ ok: false, error: 'unknown job: job_nope', missing: true })
    expect(refusal(createTask(s, { ...base, runId, deps: ['tsk_nope'] }, NOW))).toEqual({ ok: false, error: 'unknown deps: tsk_nope', missing: true })
    expect(refusal(createTask(s, { ...base, runId, parentId: 'tsk_nope' }, NOW))).toEqual({ ok: false, error: 'unknown parent: tsk_nope', missing: true })
    expect(refusal(createTask(s, { ...base, runId, spec: ' ' }, NOW)).missing).toBeUndefined()
    // a scheduled Job's definition Task goes the same way
    const sch = scheduled()
    expect(refusal(createTask(sch.s, { ...base, jobId: 'job_nope' }, NOW)).missing).toBe(true)
  })

  it('applyReply: 없는 메시지는 missing, 있는데 질문이 아닌 메시지는 missing 이 아닌 400 감이다', () => {
    const { s, runId } = seed()
    expect(refusal(applyReply(s, { messageId: 'msg_nope', body: 'x' }, NOW))).toEqual({
      ok: false,
      error: 'unknown question: msg_nope',
      missing: true
    })
    const status = { id: 'msg_status', runId, type: 'status' as const, subject: 's', body: 'b', answered: false, createdAt: NOW }
    const withStatus: OrchState = { ...s, messages: [...s.messages, status] }
    const r = refusal(applyReply(withStatus, { messageId: 'msg_status', body: 'x' }, NOW))
    expect(r).toEqual({ ok: false, error: 'not a question: msg_status' })
    expect(r.missing).toBeUndefined()
  })

  it('createGate: 없는 Task 는 missing, 열린 Dispatch 가 있는 Task 는 아니다', () => {
    const { s, taskId } = seed()
    expect(refusal(createGate(s, { taskId: 'tsk_nope', question: 'q?' }, NOW))).toEqual({
      ok: false,
      error: 'unknown task: tsk_nope',
      missing: true
    })
    expect(refusal(createGate(s, { taskId, question: 'q?' }, NOW)).missing).toBeUndefined()
  })

  it('attachCoordinator·detachCoordinator: 없는 회차는 missing', () => {
    const { s } = seed()
    expect(refusal(attachCoordinator(s, { runId: 'run_nope', sessionId: 'sessC' }))).toEqual({
      ok: false,
      error: 'unknown run: run_nope',
      missing: true
    })
    expect(refusal(detachCoordinator(s, { runId: 'run_nope' }))).toEqual({ ok: false, error: 'unknown run: run_nope', missing: true })
  })
})

// 2026-10-13: a session that drives a Run from the CLI (run-create, then check --wait) is recorded apart from the
// coordinator Astera starts, because Astera acts on that one (stops it, types into it) and must not on this one.
describe('the external coordinator (spec E1, E3)', () => {
  it('records the session on a Run with no coordinator, and the same session again changes nothing', () => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const r = recordExternalCoordinator(state, { runId: run.id, sessionId: 'sess-a' })
    expect(r.ok && r.value?.externalCoordinatorSessionId).toBe('sess-a')
    const after = unwrap<unknown>(r as never).state
    expect(after.runs.find((x) => x.id === run.id)!.externalCoordinatorSessionId).toBe('sess-a')
    const again = recordExternalCoordinator(after, { runId: run.id, sessionId: 'sess-a' })
    expect(again.ok && again.value).toBeNull()
    expect(again.ok && again.state).toBe(after)
  })

  it('a takeover replaces the session', () => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const first = unwrap<unknown>(recordExternalCoordinator(state, { runId: run.id, sessionId: 'sess-a' }) as never).state
    const r = recordExternalCoordinator(first, { runId: run.id, sessionId: 'sess-b' })
    expect(r.ok && r.value?.externalCoordinatorSessionId).toBe('sess-b')
  })

  it('leaves a Run whose coordinator Astera started alone', () => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const owned = unwrap<unknown>(attachCoordinator(state, { runId: run.id, sessionId: 'coord1' }) as never).state
    const r = recordExternalCoordinator(owned, { runId: run.id, sessionId: 'sess-a' })
    expect(r.ok && r.value).toBeNull()
    expect(r.ok && r.state).toBe(owned)
  })

  it('an unknown Run is missing', () => {
    const r = recordExternalCoordinator(emptyState(), { runId: 'run_nope', sessionId: 'sess-a' })
    expect(r).toEqual({ ok: false, error: 'unknown run: run_nope', missing: true })
  })

  it('a roll moves every Run that session drives, and nothing else', () => {
    const one = seedRun({ objective: 'one', cwd: 'D:/p' }, NOW)
    const planned = unwrap<{ id: string }>(createJob(one.state, { objective: 'two', cwd: 'D:/p' }, NOW) as never)
    const two = unwrap<{ id: string }>(startJobRun(planned.state, planned.value.id, NOW) as never)
    let s = unwrap<unknown>(recordExternalCoordinator(two.state, { runId: one.value.id, sessionId: 'old' }) as never).state
    s = unwrap<unknown>(recordExternalCoordinator(s, { runId: two.value.id, sessionId: 'old' }) as never).state
    const r = rekeyExternalCoordinator(s, { oldSessionId: 'old', newSessionId: 'new' })
    expect(r.ok && r.value).toBe(2)
    const moved = unwrap<unknown>(r as never).state
    expect(moved.runs.map((x) => x.externalCoordinatorSessionId)).toEqual(['new', 'new'])
    const none = rekeyExternalCoordinator(moved, { oldSessionId: 'other', newSessionId: 'x' })
    expect(none.ok && none.value).toBe(0)
    expect(none.ok && none.state).toBe(moved)
  })
})

describe('createJob — GitHub lifecycle (G1)', () => {
  const policy = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }

  it('keeps the policy it is given, and gives none when it is not', () => {
    const made = unwrap<{ github?: unknown }>(createJob(emptyState(), { objective: 'o', cwd: 'D:/p', github: policy }, NOW) as never)
    expect(made.value.github).toEqual(policy)
    const plain = unwrap<Record<string, unknown>>(createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW) as never)
    expect(plain.value).not.toHaveProperty('github')
  })

  // G3a Review Focus 4: a Job without Task definitions copies the previous Run's Tasks into the next
  it('does not copy a lifecycle Task into the next Run', () => {
    const job = unwrap<{ id: string }>(createJob(emptyState(), { objective: 'o', cwd: 'D:/p', github: policy, convergence: {} }, NOW) as never)
    const run1 = unwrap<{ id: string }>(startJobRun(job.state, job.value.id, NOW) as never)
    const a = unwrap<{ id: string }>(createTask(run1.state, { runId: run1.value.id, title: 'a', spec: 's', deps: [] }, NOW) as never)
    const withLifecycle = withLifecycleTask(
      { ...a.state, tasks: a.state.tasks.map((t) => (t.id === a.value.id ? { ...t, status: 'completed' as const } : t)) },
      run1.value.id,
      NOW
    )
    expect(withLifecycle.tasks.filter((t) => t.runId === run1.value.id).map((t) => t.kind ?? 'ordinary')).toEqual(['ordinary', 'lifecycle'])
    // G3a final review I3: the integration Task the loop made for the lifecycle Task is not the next Run's either
    const lifecycleId = withLifecycle.tasks.find((t) => t.kind === 'lifecycle')!.id
    const merge = unwrap<{ id: string }>(
      createTask(withLifecycle, { runId: run1.value.id, title: '워크트리 병합: GitHub 전달', spec: 'merge /wt-a into D:/wt/run', deps: [a.value.id], parentId: lifecycleId }, NOW) as never
    )
    const finished = merge.state
    const run2 = unwrap<{ id: string }>(startJobRun(finished, job.value.id, LATER) as never)
    const copied = run2.state.tasks.filter((t) => t.runId === run2.value.id)
    expect(copied.map((t) => [t.title, t.kind ?? 'ordinary', t.deps])).toEqual([['a', 'ordinary', []]])
  })
})

// GitHub lifecycle G3a (design §3.3): the lifecycle Task starts its checks with no worker
describe('beginLifecycleValidation', () => {
  const policy = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const ready = (): { s: OrchState; lifecycleId: string; ordinaryId: string } => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p', github: policy, convergence: {} }, NOW)
    const a = unwrap<{ id: string }>(createTask(state, { runId: run.id, title: 'a', spec: 's', deps: [] }, NOW) as never)
    const s = withLifecycleTask({ ...a.state, tasks: a.state.tasks.map((t) => (t.id === a.value.id ? { ...t, status: 'completed' as const } : t)) }, run.id, NOW)
    return { s, lifecycleId: s.tasks.find((t) => t.kind === 'lifecycle')!.id, ordinaryId: a.value.id }
  }

  it('moves a ready lifecycle Task to validating and starts its time budget once', () => {
    const { s, lifecycleId } = ready()
    const r = unwrap<Task>(beginLifecycleValidation(s, { taskId: lifecycleId }, LATER) as never)
    expect(r.value).toMatchObject({ status: 'validating', convergenceStartedAt: LATER })
  })

  it('refuses an ordinary Task, a lifecycle Task that is not ready, and an unknown Task', () => {
    const { s, lifecycleId, ordinaryId } = ready()
    expect(beginLifecycleValidation(s, { taskId: ordinaryId }, LATER).ok).toBe(false)
    const started = unwrap<Task>(beginLifecycleValidation(s, { taskId: lifecycleId }, LATER) as never).state
    expect(beginLifecycleValidation(started, { taskId: lifecycleId }, LATER).ok).toBe(false)
    expect(beginLifecycleValidation(s, { taskId: 'tsk_nope' }, LATER)).toMatchObject({ ok: false, missing: true })
  })
})

// GitHub lifecycle G3a (design §4, Review Focus 5): the round handed over at github:ci is kept once
describe('beginLifecycleCi', () => {
  const policy = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const validating = (): { s: OrchState; lifecycleId: string; ordinaryId: string } => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p', github: policy, convergence: {} }, NOW)
    const a = unwrap<{ id: string }>(createTask(state, { runId: run.id, title: 'a', spec: 's', deps: [] }, NOW) as never)
    const ready = withLifecycleTask({ ...a.state, tasks: a.state.tasks.map((t) => (t.id === a.value.id ? { ...t, status: 'completed' as const } : t)) }, run.id, NOW)
    const lifecycleId = ready.tasks.find((t) => t.kind === 'lifecycle')!.id
    return { s: unwrap<Task>(beginLifecycleValidation(ready, { taskId: lifecycleId }, NOW) as never).state, lifecycleId, ordinaryId: a.value.id }
  }
  const lint: CheckResult = { configId: 'lint', name: 'lint', status: 'passed', exitCode: 0, outputTail: 'all good', startedAt: NOW, endedAt: NOW }

  it('keeps the round’s results, the passed ones without their output', () => {
    const { s, lifecycleId } = validating()
    const r = unwrap<string>(beginLifecycleCi(s, { taskId: lifecycleId, done: [lint] }, LATER) as never)
    expect(r.value).toBe('begun')
    expect(r.state.tasks.find((t) => t.id === lifecycleId)!.ciWait).toEqual({ since: LATER, done: [{ configId: 'lint', name: 'lint', status: 'passed', exitCode: 0, startedAt: NOW, endedAt: NOW }] })
  })

  it('a second hand-over changes nothing', () => {
    const { s, lifecycleId } = validating()
    const once = unwrap<string>(beginLifecycleCi(s, { taskId: lifecycleId, done: [lint] }, LATER) as never).state
    const again = beginLifecycleCi(once, { taskId: lifecycleId, done: [] }, EVEN_LATER)
    expect(again).toMatchObject({ ok: true, value: 'already' })
    expect(again.ok && again.state).toBe(once)
  })

  // G3a final review I1: a handed-over round belongs to that stretch of validating only
  it('drops a handed-over round when the Task leaves validating, so the next round is kept fresh', () => {
    const { s, lifecycleId } = validating()
    const once = unwrap<string>(beginLifecycleCi(s, { taskId: lifecycleId, done: [lint] }, LATER) as never).state
    const gated = unwrap<Gate>(createGate(once, { taskId: lifecycleId, question: 'q' }, LATER) as never).state
    expect(gated.tasks.find((t) => t.id === lifecycleId)!.ciWait).toBeUndefined()
    const gateId = gated.gates.find((g) => g.taskId === lifecycleId)!.id
    const back = unwrap(resolveGate(gated, { gateId, resolution: 'go on' }, LATER) as never).state
    const again = unwrap<Task>(beginLifecycleValidation(back, { taskId: lifecycleId }, EVEN_LATER) as never).state
    const fresh: CheckResult = { configId: 'lint', name: 'lint', status: 'passed', exitCode: 0, startedAt: EVEN_LATER }
    const r = unwrap<string>(beginLifecycleCi(again, { taskId: lifecycleId, done: [fresh] }, EVEN_LATER) as never)
    expect(r.value).toBe('begun')
    expect(r.state.tasks.find((t) => t.id === lifecycleId)!.ciWait).toEqual({ since: EVEN_LATER, done: [fresh] })
  })

  it('refuses an ordinary Task, a lifecycle Task not validating, and an unknown Task', () => {
    const { s, lifecycleId, ordinaryId } = validating()
    expect(beginLifecycleCi(s, { taskId: ordinaryId, done: [] }, LATER).ok).toBe(false)
    const blocked = { ...s, tasks: s.tasks.map((t) => (t.id === lifecycleId ? { ...t, status: 'blocked' as const } : t)) }
    expect(beginLifecycleCi(blocked, { taskId: lifecycleId, done: [] }, LATER).ok).toBe(false)
    expect(beginLifecycleCi(s, { taskId: 'tsk_nope', done: [] }, LATER)).toMatchObject({ ok: false, missing: true })
  })
})

// G3a final review I2: a lifecycle Task has no attempt of its own; its round runs in the Run root
describe('answerCheckUnavailable — the lifecycle Task', () => {
  const policy = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const unavailable = (): { s: OrchState; lifecycleId: string; gateId: string } => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p', github: policy, convergence: {} }, NOW)
    const a = unwrap<{ id: string }>(createTask(state, { runId: run.id, title: 'a', spec: 's', deps: [], validateConfigIds: ['plugin:x'] }, NOW) as never)
    const rooted = { ...a.state, runs: a.state.runs.map((r) => ({ ...r, worktree: 'D:/wt/run' })) }
    const ready = withLifecycleTask({ ...rooted, tasks: rooted.tasks.map((t) => (t.id === a.value.id ? { ...t, status: 'completed' as const } : t)) }, run.id, NOW)
    const lifecycleId = ready.tasks.find((t) => t.kind === 'lifecycle')!.id
    const validating = unwrap<Task>(beginLifecycleValidation(ready, { taskId: lifecycleId }, NOW) as never).state
    const results: CheckResult[] = [
      { configId: 'plugin:x', name: 'X', status: 'error', summary: 'the plugin did not answer' },
      { configId: 'github:ci', name: 'github:ci', status: 'not-run' }
    ]
    const gated = unwrap<Task>(applyValidationResult(validating, { taskId: lifecycleId, results, lang: 'en' }, NOW) as never).state
    return { s: gated, lifecycleId, gateId: gated.gates.find((g) => g.taskId === lifecycleId && g.kind === 'check-unavailable')!.id }
  }

  it('retry runs the checks again in the Run root', () => {
    const { s, lifecycleId, gateId } = unavailable()
    const r = unwrap<{ revalidate: { taskId: string; cwd: string } | null }>(answerCheckUnavailable(s, { gateId, resolution: 'retry' }, LATER) as never)
    expect(r.value.revalidate).toEqual({ taskId: lifecycleId, cwd: 'D:/wt/run' })
    expect(r.state.tasks.find((t) => t.id === lifecycleId)!.status).toBe('validating')
  })

  it('an ordinary check that could not be made offers all three answers', () => {
    const { s, gateId } = unavailable()
    expect(s.gates.find((g) => g.id === gateId)!.options).toEqual(['retry', 'skip-check', 'mark-failed'])
  })

  // G3b2 (design §4.6, S10): skipping GitHub CI would let the round pass with CI unproven
  it('GitHub CI that errored offers no skip-check, and refuses one', () => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p', github: policy, convergence: {} }, NOW)
    const a = unwrap<{ id: string }>(createTask(state, { runId: run.id, title: 'a', spec: 's', deps: [] }, NOW) as never)
    const rooted = { ...a.state, runs: a.state.runs.map((r) => ({ ...r, worktree: 'D:/wt/run' })) }
    const ready = withLifecycleTask({ ...rooted, tasks: rooted.tasks.map((t) => (t.id === a.value.id ? { ...t, status: 'completed' as const } : t)) }, run.id, NOW)
    const lifecycleId = ready.tasks.find((t) => t.kind === 'lifecycle')!.id
    const validating = unwrap<Task>(beginLifecycleValidation(ready, { taskId: lifecycleId }, NOW) as never).state
    const results: CheckResult[] = [{ configId: 'github:ci', name: 'GitHub CI', status: 'error', summary: 'GitHub could not be read' }]
    const gated = unwrap<Task>(applyValidationResult(validating, { taskId: lifecycleId, results, lang: 'en' }, NOW) as never).state
    const gate = gated.gates.find((g) => g.taskId === lifecycleId && g.kind === 'check-unavailable')!
    expect(gate.options).toEqual(['retry', 'mark-failed'])
    expect(answerCheckUnavailable(gated, { gateId: gate.id, resolution: 'skip-check' }, LATER).ok).toBe(false)
  })

  it('skip-check carries the round on, live although the Task has no attempt to name', () => {
    const { s, lifecycleId, gateId } = unavailable()
    const r = unwrap<{ revalidate: { taskId: string; cwd: string } | null }>(answerCheckUnavailable(s, { gateId, resolution: 'skip-check' }, LATER) as never)
    const task = r.state.tasks.find((t) => t.id === lifecycleId)!
    expect(liveCheckResume(r.state, task)).toMatchObject({ done: [{ configId: 'plugin:x', skipped: true }], rest: ['github:ci'] })
  })
})

// GitHub lifecycle G3a (design §4): the CI result and the handed-off local results make one verdict, once
// GitHub lifecycle G3b1 (design §4.4): the round waits on the pull request and the head the Host pushed
describe('recordLifecycleCiWait', () => {
  const policy = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const SHA = 'c'.repeat(40)
  const handedOver = (): { s: OrchState; lifecycleId: string; ordinaryId: string } => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p', github: policy, convergence: {} }, NOW)
    const a = unwrap<{ id: string }>(createTask(state, { runId: run.id, title: 'a', spec: 's', deps: [] }, NOW) as never)
    const ready = withLifecycleTask({ ...a.state, tasks: a.state.tasks.map((t) => (t.id === a.value.id ? { ...t, status: 'completed' as const } : t)) }, run.id, NOW)
    const lifecycleId = ready.tasks.find((t) => t.kind === 'lifecycle')!.id
    const validating = unwrap<Task>(beginLifecycleValidation(ready, { taskId: lifecycleId }, NOW) as never).state
    return { s: unwrap<string>(beginLifecycleCi(validating, { taskId: lifecycleId, done: [] }, NOW) as never).state, lifecycleId, ordinaryId: a.value.id }
  }

  it('keeps the pull request and the pushed head with the handed-over round, once', () => {
    const { s, lifecycleId } = handedOver()
    const r = unwrap<string>(recordLifecycleCiWait(s, { taskId: lifecycleId, since: NOW, pr: 12, sha: SHA }, LATER) as never)
    expect(r.value).toBe('recorded')
    expect(r.state.tasks.find((t) => t.id === lifecycleId)!.ciWait).toEqual({ since: NOW, done: [], pr: 12, sha: SHA, waitingSince: LATER })
    const again = recordLifecycleCiWait(r.state, { taskId: lifecycleId, since: NOW, pr: 12, sha: SHA }, LATER)
    expect(again).toMatchObject({ ok: true, value: 'same' })
    expect(again.ok && again.state).toBe(r.state)
  })

  it('refuses a Task with no round handed over, an ordinary Task and an unknown one', () => {
    const { s, lifecycleId, ordinaryId } = handedOver()
    const cleared = { ...s, tasks: s.tasks.map((t) => (t.id === lifecycleId ? { ...t, ciWait: undefined } : t)) }
    expect(recordLifecycleCiWait(cleared, { taskId: lifecycleId, since: NOW, pr: 12, sha: SHA }, LATER).ok).toBe(false)
    expect(recordLifecycleCiWait(s, { taskId: ordinaryId, since: NOW, pr: 12, sha: SHA }, LATER).ok).toBe(false)
    expect(recordLifecycleCiWait(s, { taskId: 'tsk_nope', since: NOW, pr: 12, sha: SHA }, LATER)).toMatchObject({ ok: false, missing: true })
  })

  // G3b1 final review I1: a carrier of an earlier round must not write into the round after it
  it('refuses a record for another round of the Task', () => {
    const { s, lifecycleId } = handedOver()
    expect(recordLifecycleCiWait(s, { taskId: lifecycleId, since: LATER, pr: 12, sha: SHA }, LATER).ok).toBe(false)
  })
})

// GitHub lifecycle G3b2 (design §4.2-4.4, §4.6): a GitHub Gate holds the round's wait while a person answers, and its
// answers act on that round instead of starting a fresh one
describe('GitHub Gates (G3b2)', () => {
  const policy = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const SHA = 'c'.repeat(40)
  const waiting = (): { s: OrchState; lifecycleId: string; ordinaryId: string } => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p', github: policy, convergence: {} }, NOW)
    const a = unwrap<{ id: string }>(createTask(state, { runId: run.id, title: 'a', spec: 's', deps: [] }, NOW) as never)
    const ready = withLifecycleTask({ ...a.state, tasks: a.state.tasks.map((t) => (t.id === a.value.id ? { ...t, status: 'completed' as const } : t)) }, run.id, NOW)
    const lifecycleId = ready.tasks.find((t) => t.kind === 'lifecycle')!.id
    const validating = unwrap<Task>(beginLifecycleValidation(ready, { taskId: lifecycleId }, NOW) as never).state
    const handed = unwrap<string>(beginLifecycleCi(validating, { taskId: lifecycleId, done: [] }, NOW) as never).state
    return { s: unwrap<string>(recordLifecycleCiWait(handed, { taskId: lifecycleId, since: NOW, pr: 12, sha: SHA }, NOW) as never).state, lifecycleId, ordinaryId: a.value.id }
  }
  const open = (s: OrchState, taskId: string, kind = 'github-no-ci', options = ['wait', 'no-ci', 'mark-failed']) =>
    unwrap<Gate>(openGitHubGate(s, { taskId, since: NOW, kind: kind as never, question: 'q', options }, LATER) as never)
  const taskOf = (s: OrchState, id: string): Task => s.tasks.find((t) => t.id === id)!

  it('blocks the round and keeps its wait, with the kind and the answers', () => {
    const { s, lifecycleId } = waiting()
    const before = taskOf(s, lifecycleId).ciWait
    const r = open(s, lifecycleId)
    expect(taskOf(r.state, lifecycleId)).toMatchObject({ status: 'blocked', ciWait: before })
    expect(r.value).toMatchObject({ taskId: lifecycleId, kind: 'github-no-ci', options: ['wait', 'no-ci', 'mark-failed'], status: 'open' })
    expect(r.state.messages.at(-1)).toMatchObject({ type: 'decision_gate', taskId: lifecycleId, options: ['wait', 'no-ci', 'mark-failed'] })
  })

  it('refuses a Task with no round waiting, another round, a kind that is not GitHub’s, and an unknown Task', () => {
    const { s, lifecycleId, ordinaryId } = waiting()
    const args = { taskId: lifecycleId, since: NOW, kind: 'github-no-ci' as const, question: 'q', options: ['wait'] }
    expect(openGitHubGate(s, { ...args, taskId: ordinaryId }, LATER).ok).toBe(false)
    expect(openGitHubGate(s, { ...args, since: LATER }, LATER).ok).toBe(false)
    expect(openGitHubGate(s, { ...args, kind: 'check-unavailable' as never }, LATER).ok).toBe(false)
    expect(openGitHubGate(open(s, lifecycleId).state, args, LATER).ok).toBe(false)
    expect(openGitHubGate(s, { ...args, taskId: 'tsk_nope' }, LATER)).toMatchObject({ ok: false, missing: true })
  })

  it('refuses an answer the Gate does not offer, and any answer while another question holds the Task', () => {
    const { s, lifecycleId } = waiting()
    const r = open(s, lifecycleId)
    expect(answerGitHubGate(r.state, { gateId: r.value.id, resolution: 'continue' }, EVEN_LATER).ok).toBe(false)
    const two = { ...r.state, gates: [...r.state.gates, { ...r.value, id: 'gat_other' }] }
    expect(answerGitHubGate(two, { gateId: r.value.id, resolution: 'wait' }, EVEN_LATER).ok).toBe(false)
  })

  it('wait goes back to the same wait, from now', () => {
    const { s, lifecycleId } = waiting()
    const before = taskOf(s, lifecycleId).ciWait!
    const r = open(s, lifecycleId)
    const a = unwrap<{ gate: Gate }>(answerGitHubGate(r.state, { gateId: r.value.id, resolution: 'wait' }, EVEN_LATER) as never)
    expect(a.value.gate).toMatchObject({ status: 'resolved', resolution: 'wait' })
    expect(taskOf(a.state, lifecycleId)).toMatchObject({ status: 'validating', ciWait: { ...before, waitingSince: EVEN_LATER } })
  })

  // G4: the command reruns the CI run first; the answer itself is a wait from now
  it('rerun goes back to the same wait, from now', () => {
    const { s, lifecycleId } = waiting()
    const before = taskOf(s, lifecycleId).ciWait!
    const r = open(s, lifecycleId, 'github-ci-outside', ['rerun', 'wait', 'mark-failed'])
    const a = unwrap<{ gate: Gate }>(answerGitHubGate(r.state, { gateId: r.value.id, resolution: 'rerun' }, EVEN_LATER) as never)
    expect(taskOf(a.state, lifecycleId)).toMatchObject({ status: 'validating', ciWait: { ...before, waitingSince: EVEN_LATER } })
  })

  it('no-ci goes back to the wait marked to go on without CI', () => {
    const { s, lifecycleId } = waiting()
    const r = open(s, lifecycleId)
    const a = unwrap<{ gate: Gate }>(answerGitHubGate(r.state, { gateId: r.value.id, resolution: 'no-ci' }, EVEN_LATER) as never)
    expect(taskOf(a.state, lifecycleId)).toMatchObject({ status: 'validating', ciWait: { sha: SHA, noCi: true, waitingSince: EVEN_LATER } })
  })

  it('pr-<n> goes back to the wait marked to bind that pull request', () => {
    const { s, lifecycleId } = waiting()
    const r = open(s, lifecycleId, 'github-pr-ambiguous', ['pr-12', 'pr-13', 'mark-failed'])
    const a = unwrap<{ gate: Gate }>(answerGitHubGate(r.state, { gateId: r.value.id, resolution: 'pr-13' }, EVEN_LATER) as never)
    expect(taskOf(a.state, lifecycleId)).toMatchObject({ status: 'validating', ciWait: { since: NOW, bindPr: 13 } })
  })

  it('mark-failed fails the Task and drops its wait', () => {
    const { s, lifecycleId } = waiting()
    const r = open(s, lifecycleId)
    const a = unwrap<{ gate: Gate }>(answerGitHubGate(r.state, { gateId: r.value.id, resolution: 'mark-failed' }, EVEN_LATER) as never)
    expect(taskOf(a.state, lifecycleId).status).toBe('failed')
    expect(taskOf(a.state, lifecycleId).ciWait).toBeUndefined()
  })

  it('continue starts a fresh round from the first check', () => {
    const { s, lifecycleId } = waiting()
    const r = open(s, lifecycleId, 'github-external-head', ['continue', 'mark-failed'])
    const a = unwrap<{ gate: Gate }>(answerGitHubGate(r.state, { gateId: r.value.id, resolution: 'continue' }, EVEN_LATER) as never)
    expect(taskOf(a.state, lifecycleId).status).toBe('ready')
    expect(taskOf(a.state, lifecycleId).ciWait).toBeUndefined()
  })

  // G3b2 final review M7: the carrier's own stops are answered with retry or mark-failed
  it('retry starts a fresh round from the first check', () => {
    const { s, lifecycleId } = waiting()
    const r = open(s, lifecycleId, 'github-carry', ['retry', 'mark-failed'])
    const a = unwrap<{ gate: Gate }>(answerGitHubGate(r.state, { gateId: r.value.id, resolution: 'retry' }, EVEN_LATER) as never)
    expect(taskOf(a.state, lifecycleId).status).toBe('ready')
    expect(taskOf(a.state, lifecycleId).ciWait).toBeUndefined()
  })

  // G3c1 fix pass (self-review): a fresh round a person asked for is not held by the failure circuit, which the
  // dispatch loop reads before it starts a lifecycle Task (lifecycleToStart)
  it('a fresh round a person asks for starts however many rounds failed before', () => {
    const { s, lifecycleId } = waiting()
    const r = open(s, lifecycleId, 'github-carry', ['retry', 'mark-failed'])
    const worn = { ...r.state, tasks: r.state.tasks.map((t) => (t.id === lifecycleId ? { ...t, consecutiveFailures: FAILURE_LIMIT } : t)) }
    const a = unwrap<{ gate: Gate }>(answerGitHubGate(worn, { gateId: r.value.id, resolution: 'retry' }, EVEN_LATER) as never)
    expect(taskOf(a.state, lifecycleId)).toMatchObject({ status: 'ready', consecutiveFailures: 0 })
    expect(lifecycleToStart(a.state)).toEqual([{ runId: a.state.runs[0].id, taskId: lifecycleId }])
  })

  it('wait on a Task whose wait is gone starts a fresh round', () => {
    const { s, lifecycleId } = waiting()
    const r = open(s, lifecycleId)
    const lost = { ...r.state, tasks: r.state.tasks.map((t) => (t.id === lifecycleId ? { ...t, ciWait: undefined } : t)) }
    const a = unwrap<{ gate: Gate }>(answerGitHubGate(lost, { gateId: r.value.id, resolution: 'wait' }, EVEN_LATER) as never)
    expect(taskOf(a.state, lifecycleId).status).toBe('ready')
  })

  // G3b2 final review I2: a question about an earlier round does not hold the next round's own
  it('a fresh round answers the earlier round’s GitHub questions as superseded, so the next one can be answered', () => {
    const { s, lifecycleId } = waiting()
    const g1 = open(s, lifecycleId, 'github-ci-cap', ['wait', 'mark-failed'])
    // task-update --status ready leaves the question open and drops the wait
    const moved = { ...g1.state, tasks: g1.state.tasks.map((t) => (t.id === lifecycleId ? { ...t, status: 'ready' as const, ciWait: undefined } : t)) }
    const again = unwrap<Task>(beginLifecycleValidation(moved, { taskId: lifecycleId }, EVEN_LATER) as never).state
    expect(again.gates.find((g) => g.id === g1.value.id)).toMatchObject({ status: 'resolved', resolution: 'superseded', resolvedAt: EVEN_LATER })
    const handed = unwrap<string>(beginLifecycleCi(again, { taskId: lifecycleId, done: [] }, EVEN_LATER) as never).state
    const recorded = unwrap<string>(recordLifecycleCiWait(handed, { taskId: lifecycleId, since: EVEN_LATER, pr: 12, sha: SHA }, EVEN_LATER) as never).state
    const g2 = unwrap<Gate>(openGitHubGate(recorded, { taskId: lifecycleId, since: EVEN_LATER, kind: 'github-no-ci', question: 'q', options: ['wait', 'mark-failed'] }, EVEN_LATER) as never)
    expect(answerGitHubGate(g2.state, { gateId: g2.value.id, resolution: 'wait' }, EVEN_LATER).ok).toBe(true)
  })

  it('a hand-over answers a GitHub question still open on the Task as superseded', () => {
    const { s, lifecycleId } = waiting()
    const g1 = open(s, lifecycleId)
    const back = { ...g1.state, tasks: g1.state.tasks.map((t) => (t.id === lifecycleId ? { ...t, status: 'validating' as const, ciWait: undefined } : t)) }
    const handed = unwrap<string>(beginLifecycleCi(back, { taskId: lifecycleId, done: [] }, EVEN_LATER) as never).state
    expect(handed.gates.find((g) => g.id === g1.value.id)).toMatchObject({ status: 'resolved', resolution: 'superseded' })
  })

  it('only answers the Gate when a person already moved the Task', () => {
    const { s, lifecycleId } = waiting()
    const r = open(s, lifecycleId)
    const moved = { ...r.state, tasks: r.state.tasks.map((t) => (t.id === lifecycleId ? { ...t, status: 'failed' as const, ciWait: undefined } : t)) }
    const a = unwrap<{ gate: Gate }>(answerGitHubGate(moved, { gateId: r.value.id, resolution: 'wait' }, EVEN_LATER) as never)
    expect(a.value.gate.status).toBe('resolved')
    expect(taskOf(a.state, lifecycleId).status).toBe('failed')
  })
})

describe('settleLifecycleCi', () => {
  const policy = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const lint: CheckResult = { configId: 'lint', name: 'lint', status: 'passed', exitCode: 0 }
  const handedOver = (): { s: OrchState; lifecycleId: string } => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p', github: policy, convergence: {} }, NOW)
    const a = unwrap<{ id: string }>(createTask(state, { runId: run.id, title: 'a', spec: 's', deps: [], validateConfigIds: ['lint'] }, NOW) as never)
    const ready = withLifecycleTask({ ...a.state, tasks: a.state.tasks.map((t) => (t.id === a.value.id ? { ...t, status: 'completed' as const } : t)) }, run.id, NOW)
    const lifecycleId = ready.tasks.find((t) => t.kind === 'lifecycle')!.id
    const validating = unwrap<Task>(beginLifecycleValidation(ready, { taskId: lifecycleId }, NOW) as never).state
    return { s: unwrap<string>(beginLifecycleCi(validating, { taskId: lifecycleId, done: [lint] }, NOW) as never).state, lifecycleId }
  }
  const ci = (status: CheckResult['status']): CheckResult => ({
    configId: 'github:ci', name: 'GitHub CI', status, ...(status === 'failed' ? { summary: 'test (test): not ok 1 - adds', externalUrl: 'https://github.com/o/r/actions/runs/1/job/2' } : {})
  })

  it('a passing CI after passing local checks goes to review, with both in the Task’s checks and history', () => {
    const { s, lifecycleId } = handedOver()
    const r = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('passed') }, LATER) as never)
    expect(r.value.status).toBe('reviewing')
    expect(r.value.checks?.map((c) => [c.configId, c.status])).toEqual([['lint', 'passed'], ['github:ci', 'passed']])
    expect(r.value.checkHistory).toEqual({ lint: ['passed'], 'github:ci': ['passed'] })
    expect(r.value.ciWait).toBeUndefined()
  })

  it('a failing CI is a check failure; with no repair target yet (G3c gives one) it asks a person', () => {
    const { s, lifecycleId } = handedOver()
    const r = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('failed') }, LATER) as never)
    expect(r.value.status).toBe('blocked')
    expect(r.value.checks?.at(-1)).toMatchObject({ configId: 'github:ci', status: 'failed', summary: 'test (test): not ok 1 - adds' })
    expect(r.value.ciWait).toBeUndefined()
    expect(r.state.gates.find((g) => g.taskId === lifecycleId && g.status === 'open')?.kind).toBe('convergence-blocked')
  })

  // G3c1 (design §3.4): the first repair of a lifecycle Task has no attempt to retry
  it('a failing CI with a repair target opens the first repair in the Run root, with no attempt before it', () => {
    const { s, lifecycleId } = handedOver()
    const target = { kind: 'fresh' as const, cwd: 'D:/wt/run', provider: 'claude' as const, accountId: 'acc1' }
    const r = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('failed'), repair: target }, LATER) as never)
    expect(r.value.status).toBe('dispatched')
    const d = r.state.dispatches.find((x) => x.taskId === lifecycleId)!
    expect(d).toMatchObject({ cwd: 'D:/wt/run', provider: 'claude', accountId: 'acc1', repair: 'check-failure' })
    expect(d.retryOf).toBeUndefined()
  })

  // G3c1 final review I2: a lifecycle repair that says it could not fix the failure asks a person, as a cause outside the
  // code does (design §4.6), instead of ending the Run
  it('a lifecycle repair reported failed asks a person whether to try again or fail, and does not end the Task', () => {
    const { s, lifecycleId } = handedOver()
    const target = { kind: 'fresh' as const, cwd: 'D:/wt/run', provider: 'claude' as const, accountId: 'acc1' }
    const repairing = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('failed'), repair: target }, LATER) as never).state
    const d = repairing.dispatches.find((x) => x.taskId === lifecycleId && x.repair)!
    const r = unwrap<string>(applyWorkerDone(repairing, { taskId: lifecycleId, dispatchId: d.id, outcome: 'failed', subject: 's', body: 'not this change: the runner lost its network', lang: 'en' }, LATER) as never)
    const task = r.state.tasks.find((t) => t.id === lifecycleId)!
    expect(task.status).toBe('blocked')
    const gate = r.state.gates.find((g) => g.taskId === lifecycleId && g.status === 'open')!
    expect(gate).toMatchObject({ kind: 'github-ci-outside', options: ['retry', 'mark-failed'] })
    expect(gate.question).toContain('the runner lost its network')
  })

  // G3c1 (design §4.6): a CI failure Astera could not classify is counted on the lifecycle Task
  it('counts a failed GitHub CI that Astera could not classify, and nothing else', () => {
    const target = { kind: 'fresh' as const, cwd: 'D:/wt/run', provider: 'claude' as const, accountId: 'acc1' }
    const count = (result: CheckResult, ciClass?: string) => {
      const { s, lifecycleId } = handedOver()
      return unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result, repair: target, ...(ciClass ? { ciClass } : {}) }, LATER) as never).value.ciUnknowns
    }
    expect(count(ci('failed'), 'unknown')).toBe(1)
    expect(count(ci('failed'), 'test')).toBeUndefined()
    expect(count(ci('failed'))).toBeUndefined()
    expect(count(ci('passed'), 'unknown')).toBeUndefined()
  })

  // G3b1 final review I1: a verdict read for an earlier round does not settle the round after it
  it('refuses a verdict for another round of the Task', () => {
    const { s, lifecycleId } = handedOver()
    expect(settleLifecycleCi(s, { taskId: lifecycleId, since: LATER, result: ci('passed') }, LATER).ok).toBe(false)
    expect(settleLifecycleCi(s, { taskId: lifecycleId, since: NOW, result: ci('passed') }, LATER).ok).toBe(true)
  })

  it('settles once: a Task with no round handed over is refused', () => {
    const { s, lifecycleId } = handedOver()
    const once = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('passed') }, LATER) as never).state
    expect(settleLifecycleCi(once, { taskId: lifecycleId, result: ci('passed') }, LATER).ok).toBe(false)
    expect(settleLifecycleCi(s, { taskId: 'tsk_nope', result: ci('passed') }, LATER)).toMatchObject({ ok: false, missing: true })
  })

  // GitHub lifecycle G5b (design §5.4): the review reads the head Astera pushed, and its Dispatch says which, since the
  // Host records a Dispatch's git head only after it ended
  it('a lifecycle review’s Dispatch records the head it reviews; one with nothing pushed has none', () => {
    const { s, lifecycleId } = handedOver()
    const inReview = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('passed') }, LATER) as never).state
    const H = 'e'.repeat(40)
    const pushed = { ...inReview, runs: inReview.runs.map((r) => ({ ...r, githubState: { lastPushedSha: H, log: [], seq: 0 } })) }
    const args = { taskId: lifecycleId, provider: 'codex' as const, accountId: 'accX', sessionId: 'rev1', cwd: 'D:/wt/run', specPath: '' }
    expect(unwrap<Dispatch>(openReviewDispatch(pushed, args, LATER) as never).value.reviewHead).toBe(H)
    expect(unwrap<Dispatch>(openReviewDispatch(inReview, args, LATER) as never).value).not.toHaveProperty('reviewHead')
  })

  // GitHub lifecycle G5a: the review of a lifecycle Task, pinned — a pass completes it (and its Run), a blocking issue
  // repairs it in the Run root, and past the round cap a person is asked
  describe('its review verdict', () => {
    const reviewed = (): { s: OrchState; lifecycleId: string; reviewId: string } => {
      const { s, lifecycleId } = handedOver()
      const inReview = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('passed') }, LATER) as never).state
      const opened = unwrap<Dispatch>(
        openReviewDispatch(inReview, { taskId: lifecycleId, provider: 'codex', accountId: 'accX', sessionId: 'rev1', cwd: 'D:/wt/run', specPath: '' }, LATER) as never
      )
      return { s: opened.state, lifecycleId, reviewId: opened.value.id }
    }
    const blocking = { severity: 'high' as const, title: 'CI weakened: a test skipped the objective does not need', file: 'src/a.test.ts', line: 3 }
    const target = { kind: 'fresh' as const, cwd: 'D:/wt/run', provider: 'claude' as const, accountId: 'acc1' }

    it('a pass completes the lifecycle Task, and with it the Run', () => {
      const { s, lifecycleId, reviewId } = reviewed()
      const r = unwrap(applyReviewResult(s, { taskId: lifecycleId, dispatchId: reviewId, outcome: 'succeeded', subject: 'ok', body: 'fine', issues: [], repair: target }, LATER) as never)
      expect(r.state.tasks.find((t) => t.id === lifecycleId)?.status).toBe('completed')
      expect(r.state.tasks.filter((t) => t.kind === 'lifecycle')).toHaveLength(1)
      expect(r.state.tasks.every((t) => t.status === 'completed')).toBe(true)
    })

    it('a blocking issue opens a review-failure repair in the Run root, with no attempt to retry', () => {
      const { s, lifecycleId, reviewId } = reviewed()
      const r = unwrap(applyReviewResult(s, { taskId: lifecycleId, dispatchId: reviewId, outcome: 'failed', subject: 'weakened', body: 'see', issues: [blocking], repair: target }, LATER) as never)
      expect(r.state.tasks.find((t) => t.id === lifecycleId)?.status).toBe('dispatched')
      const repair = r.state.dispatches.find((d) => d.taskId === lifecycleId && d.repair)!
      expect(repair).toMatchObject({ repair: 'review-failure', cwd: 'D:/wt/run', provider: 'claude' })
      expect(repair.retryOf).toBeUndefined()
    })

    // GitHub lifecycle G5b (design §3.5, §5.4): the verdict decides merge-ready from state, in the same write
    describe('merge-ready', () => {
      const H = 'e'.repeat(40)
      const G = 'f'.repeat(40)
      const BINDING = { repository: 'o/r', number: 12, url: 'https://github.com/o/r/pull/12', baseBranch: 'develop', headBranch: 'u/run', createdByAstera: true, boundAt: NOW }
      const good = (): RunGitHubState => ({
        binding: BINDING,
        headSha: H,
        lastPushedSha: H,
        pr: { state: 'open', isDraft: true, baseBranch: 'develop' },
        ci: { sha: H, basis: 'all-reported', verdict: 'passed', changedAt: NOW, checks: [{ externalId: 'run:1', name: 'build', status: 'completed', conclusion: 'success', required: false }] },
        log: [],
        seq: 0
      })
      /** The review opened on a Run whose record is `before`; the record is `after` when the verdict comes. */
      const verdict = (before: RunGitHubState, after: RunGitHubState = before) => {
        const { s, lifecycleId } = handedOver()
        const inReview = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('passed') }, LATER) as never).state
        const withRecord = (st: OrchState, gs: RunGitHubState): OrchState => ({ ...st, runs: st.runs.map((r) => ({ ...r, githubState: gs })) })
        const opened = unwrap<Dispatch>(
          openReviewDispatch(withRecord(inReview, before), { taskId: lifecycleId, provider: 'codex', accountId: 'accX', sessionId: 'rev1', cwd: 'D:/wt/run', specPath: '' }, LATER) as never
        )
        const r = unwrap(
          applyReviewResult(withRecord(opened.state, after), { taskId: lifecycleId, dispatchId: opened.value.id, outcome: 'succeeded', subject: 'ok', body: 'fine', issues: [], repair: target }, LATER) as never
        )
        return { task: r.state.tasks.find((t) => t.id === lifecycleId)!, gs: r.state.runs[0].githubState! }
      }

      it('records the evidence when the pull request is open on the pushed head, CI passed on it and the review read it', () => {
        const { task, gs } = verdict(good())
        expect(task.status).toBe('completed')
        expect(gs.mergeReady).toEqual({
          pullRequestNumber: 12, headSha: H, localChecksPassed: true, requiredCiPassed: true, reviewPassed: true, unresolvedQuestions: 0, ciChecks: ['build'], evaluatedAt: LATER
        })
        expect(gs.invalidated).toBeUndefined()
        expect(gs.log.at(-1)).toMatchObject({ kind: 'merge-ready', sha: H, pr: 12 })
      })

      it('records a person’s choice to go on without CI, never CI passed', () => {
        const noCi = { ...good(), ci: { ...good().ci!, verdict: 'none' as const, checks: [] }, ciOverride: { sha: H, at: NOW } }
        expect(verdict(noCi).gs.mergeReady).toMatchObject({ requiredCiPassed: false, ciOverride: 'no-ci', ciChecks: [] })
      })

      it.each([
        ['pr-not-open', { ...good(), pr: { state: 'closed' as const, isDraft: false, baseBranch: 'develop' } }],
        ['head-not-pushed', { ...good(), headSha: G }],
        ['ci-not-passed', { ...good(), ci: { ...good().ci!, verdict: 'failed' as const } }],
        ['ci-not-passed', { ...good(), ci: { ...good().ci!, sha: G } }],
        ['review-of-another-head', { ...good(), headSha: G, lastPushedSha: G, ci: { ...good().ci!, sha: G } }]
      ] as const)('completes the Task without merge-ready, saying why: %s', (reason, after) => {
        const { task, gs } = verdict(good(), after as RunGitHubState)
        expect(task.status).toBe('completed')
        expect(gs.mergeReady).toBeUndefined()
        expect(gs.invalidated).toEqual({ reason, at: LATER })
        expect(gs.log.at(-1)).toMatchObject({ kind: 'invalidated' })
      })

      // G5b final review M7
      it('withholds it when nothing is bound, and when a local check failed', () => {
        expect(verdict(good(), { ...good(), binding: undefined }).gs.invalidated?.reason).toBe('not-bound')
        const { s, lifecycleId } = handedOver()
        const inReview = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('passed') }, LATER) as never).state
        const recorded = { ...inReview, runs: inReview.runs.map((r) => ({ ...r, githubState: good() })) }
        const opened = unwrap<Dispatch>(openReviewDispatch(recorded, { taskId: lifecycleId, provider: 'codex', accountId: 'accX', sessionId: 'rev1', cwd: 'D:/wt/run', specPath: '' }, LATER) as never)
        const failedLocal = { ...opened.state, tasks: opened.state.tasks.map((t) => (t.id === lifecycleId ? { ...t, checks: [{ configId: 'lint', name: 'lint', status: 'failed' as const }, ci('passed')] } : t)) }
        const r = unwrap(applyReviewResult(failedLocal, { taskId: lifecycleId, dispatchId: opened.value.id, outcome: 'succeeded', subject: 'ok', body: 'fine', issues: [], repair: target }, LATER) as never)
        expect(r.state.runs[0].githubState?.invalidated?.reason).toBe('local-check-failed')
      })

      it('publishes merge-ready ahead of the Task and the Run completing', () => {
        const { s, lifecycleId } = handedOver()
        const inReview = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('passed') }, LATER) as never).state
        const recorded = { ...inReview, runs: inReview.runs.map((r) => ({ ...r, githubState: good() })) }
        const opened = unwrap<Dispatch>(openReviewDispatch(recorded, { taskId: lifecycleId, provider: 'codex', accountId: 'accX', sessionId: 'rev1', cwd: 'D:/wt/run', specPath: '' }, LATER) as never)
        const r = unwrap(applyReviewResult(opened.state, { taskId: lifecycleId, dispatchId: opened.value.id, outcome: 'succeeded', subject: 'ok', body: 'fine', issues: [], repair: target }, LATER) as never)
        const types = derivePublicEvents(opened.state, r.state).map((e) => e.type)
        expect(types.indexOf('github.merge_ready')).toBeGreaterThanOrEqual(0)
        expect(types.indexOf('github.merge_ready')).toBeLessThan(types.indexOf('task.completed'))
        expect(types.indexOf('task.completed')).toBeLessThan(types.indexOf('run.completed'))
      })

      // Focus 5: an ordinary Task's review records nothing on the Run, and its Dispatch names no head
      it('an ordinary Task’s review records no merge-ready and its Dispatch names no head', () => {
        const { s } = handedOver()
        const ordinary = s.tasks.find((t) => t.kind !== 'lifecycle')!.id
        const reviewingOrdinary = {
          ...s,
          tasks: s.tasks.filter((t) => t.kind !== 'lifecycle').map((t) => (t.id === ordinary ? { ...t, status: 'reviewing' as const } : t)),
          runs: s.runs.map((r) => ({ ...r, githubState: good() }))
        }
        const opened = unwrap<Dispatch>(openReviewDispatch(reviewingOrdinary, { taskId: ordinary, provider: 'codex', accountId: 'accX', sessionId: 'rev1', cwd: 'D:/wt/a', specPath: '' }, LATER) as never)
        expect(opened.value).not.toHaveProperty('reviewHead')
        const r = unwrap(applyReviewResult(opened.state, { taskId: ordinary, dispatchId: opened.value.id, outcome: 'succeeded', subject: 'ok', body: 'fine', issues: [], repair: target }, LATER) as never)
        expect(r.state.runs[0].githubState?.mergeReady).toBeUndefined()
        expect(r.state.runs[0].githubState?.invalidated).toBeUndefined()
      })

      it('withholds it while a question is open on the Run', () => {
        const { s, lifecycleId } = handedOver()
        const inReview = unwrap<Task>(settleLifecycleCi(s, { taskId: lifecycleId, result: ci('passed') }, LATER) as never).state
        const recorded = { ...inReview, runs: inReview.runs.map((r) => ({ ...r, githubState: good() })) }
        const opened = unwrap<Dispatch>(openReviewDispatch(recorded, { taskId: lifecycleId, provider: 'codex', accountId: 'accX', sessionId: 'rev1', cwd: 'D:/wt/run', specPath: '' }, LATER) as never)
        const ordinary = opened.state.tasks.find((t) => t.kind !== 'lifecycle')!.id
        const asked = { ...opened.state, gates: [{ id: 'gat_x', runId: opened.state.runs[0].id, taskId: ordinary, question: 'q', status: 'open' as const, createdAt: NOW }] }
        const r = unwrap(applyReviewResult(asked, { taskId: lifecycleId, dispatchId: opened.value.id, outcome: 'succeeded', subject: 'ok', body: 'fine', issues: [], repair: target }, LATER) as never)
        expect(r.state.runs[0].githubState?.invalidated?.reason).toBe('question-open')
      })
    })

    it('a blocking issue past the round cap asks a person', () => {
      const { s, lifecycleId, reviewId } = reviewed()
      // The cap is the Job's review rounds (reviewRoundOf ≥ maxReviewRounds); one round on a Job that allows one
      const capped = { ...s, jobs: s.jobs.map((j) => ({ ...j, convergence: { ...j.convergence, maxReviewRounds: 1 } })) }
      const r = unwrap(applyReviewResult(capped, { taskId: lifecycleId, dispatchId: reviewId, outcome: 'failed', subject: 'weakened', body: 'see', issues: [blocking], repair: target }, LATER) as never)
      expect(r.state.tasks.find((t) => t.id === lifecycleId)?.status).toBe('blocked')
      expect(r.state.gates.find((g) => g.taskId === lifecycleId && g.status === 'open')?.kind).toBe('convergence-exhausted')
    })
  })
})

// GitHub lifecycle G3a (design §3.2): every pure transition that completes a lifecycle Run's last ordinary Task adds the
// lifecycle Task in the same write. A new path to completed that skips withLifecycleTask fails here.
describe('GitHub lifecycle G3a: every transition to completed adds the lifecycle Task in the same write', () => {
  const policy = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  type Armed = { s: OrchState; runId: string; taskId: string; dispatchId: string }
  /** A lifecycle Job's Run with one ordinary Task and its open Dispatch. */
  const armed = (o: { convergence?: boolean; validate?: boolean; review?: boolean }): Armed => {
    const { state: s, value: run } = seedRun({ objective: 'o', cwd: 'D:/p', github: policy, ...(o.convergence ? { convergence: {} } : {}) }, NOW)
    const t = unwrap<{ id: string }>(
      createTask(s, { runId: run.id, title: 't', spec: 'do it', deps: [], ...(o.validate ? { validateConfigIds: ['cfg1'] } : {}), ...(o.review ? { reviewRequested: true } : {}) }, NOW) as never
    )
    const d = unwrap<{ id: string }>(
      openDispatch(t.state, { taskId: t.value.id, provider: 'codex', accountId: 'acc1', sessionId: 'sess1', cwd: 'D:/p', specPath: 'D:/p/orch/specs/x.md' }, NOW) as never
    )
    return { s: d.state, runId: run.id, taskId: t.value.id, dispatchId: d.value.id }
  }
  const workerDone = (a: Armed): OrchState =>
    unwrap(applyWorkerDone(a.s, { taskId: a.taskId, dispatchId: a.dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never).state
  const validated = (a: Armed): OrchState =>
    unwrap(applyValidationResult(workerDone(a), { taskId: a.taskId, results: one(0), repair: SAME }, NOW) as never).state
  const reviewed = (a: Armed): OrchState => {
    const opened = unwrap<{ id: string }>(
      openReviewDispatch(workerDone(a), { taskId: a.taskId, provider: 'claude', accountId: 'acc2', sessionId: 'sess2', cwd: 'D:/p', specPath: 'D:/p/orch/specs/review.md' }, NOW) as never
    )
    return unwrap(applyReviewResult(opened.state, { taskId: a.taskId, dispatchId: opened.value.id, outcome: 'succeeded', subject: 's', body: 'ok', repair: SAME }, NOW) as never).state
  }

  it.each([
    ['worker_done', {}, workerDone],
    ['a validation verdict with no policy', { validate: true }, validated],
    ['a validation verdict under convergence', { convergence: true, validate: true }, validated],
    ['a review verdict with no policy', { review: true }, reviewed],
    ['a review verdict under convergence', { convergence: true, review: true }, reviewed]
  ] as const)('%s', (_, o, complete) => {
    const a = armed(o)
    const s = complete(a)
    expect(s.tasks.find((t) => t.id === a.taskId)!.status).toBe('completed')
    expect(s.tasks.filter((t) => t.runId === a.runId && t.kind === 'lifecycle').map((t) => [t.status, t.deps])).toEqual([['ready', [a.taskId]]])
    // In the same write: no reader sees the Run all-terminal, so it neither completes nor announces it
    expect(outcomeOf(s, a.runId)).toBe('running')
    expect(derivePublicEvents(a.s, s).map((e) => e.type)).not.toContain('run.completed')
  })
})

// Agent Profiles design §6: a Job's and a Task's profile, copied into each Run, carried by the worker's Dispatch
describe('agent profiles', () => {
  it('a Job and a Task keep the profile they are made with, and nothing without one', () => {
    const job = unwrap<{ id: string; agentProfileId?: string }>(createJob(emptyState(), { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_1' }, NOW) as never)
    expect(job.value.agentProfileId).toBe('ap_1')
    const plain = unwrap<object>(createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW) as never)
    expect(plain.value).not.toHaveProperty('agentProfileId')
    const t = unwrap<object>(createTask(job.state, { jobId: job.value.id, title: 't', spec: 's', deps: [], accountIds: ['acc1'], agentProfileId: 'ap_1' }, NOW) as never)
    expect(t.value).toMatchObject({ accountIds: ['acc1'], agentProfileId: 'ap_1' })
    const bare = unwrap<object>(createTask(t.state, { jobId: job.value.id, title: 't', spec: 's', deps: [] }, NOW) as never)
    expect(bare.value).not.toHaveProperty('agentProfileId')
  })

  it("a scheduled Job's definition Tasks copy their profile into each Run", () => {
    const job = unwrap<{ id: string }>(createJob(emptyState(), { objective: 'o', cwd: 'D:/p', schedule: { kind: 'daily', time: '09:00' } }, NOW) as never)
    let s = unwrap<object>(createTask(job.state, { jobId: job.value.id, title: 'a', spec: 's', deps: [], accountIds: ['acc1'], agentProfileId: 'ap_1' }, NOW) as never).state
    s = unwrap<object>(createTask(s, { jobId: job.value.id, title: 'b', spec: 's', deps: [], accountIds: ['acc1'] }, NOW) as never).state
    for (const at of [LATER, EVEN_LATER]) {
      const run = unwrap<{ id: string }>(startJobRun(s, job.value.id, at) as never)
      s = run.state
      const copies = s.tasks.filter((t) => t.runId === run.value.id)
      expect(copies.find((t) => t.title === 'a')!.agentProfileId).toBe('ap_1')
      expect(copies.find((t) => t.title === 'b')).not.toHaveProperty('agentProfileId')
    }
  })

  it("a worker's Dispatch carries its Task's profile; a reviewer's does not", () => {
    let { state: s, value: run } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const t = unwrap<{ id: string }>(createTask(s, { runId: run.id, title: 't', spec: 's', deps: [], accountIds: ['acc1'], agentProfileId: 'ap_1', reviewRequested: true }, NOW) as never)
    const d = unwrap<Dispatch>(openDispatch(t.state, { taskId: t.value.id, provider: 'codex', accountId: 'acc1', sessionId: 'sess1', cwd: 'D:/p', specPath: '' }, NOW) as never)
    expect(d.value.agentProfileId).toBe('ap_1')
    s = unwrap(applyWorkerDone(d.state, { taskId: t.value.id, dispatchId: d.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never).state
    const r = unwrap<Dispatch>(openReviewDispatch(s, { taskId: t.value.id, provider: 'claude', accountId: 'acc2', sessionId: 'sess2', cwd: 'D:/p', specPath: '' }, NOW) as never)
    expect(r.value).not.toHaveProperty('agentProfileId')
    // And none without a profile
    const { s: plain, dispatchId } = seed()
    expect(plain.dispatches.find((x) => x.id === dispatchId)).not.toHaveProperty('agentProfileId')
  })

  it("a repair Dispatch carries the Task's profile", () => {
    let { state: s, value: run } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const t = unwrap<{ id: string }>(createTask(s, { runId: run.id, title: 't', spec: 's', deps: [], accountIds: ['acc1'], agentProfileId: 'ap_1', validateConfigIds: ['cfg1'] }, NOW) as never)
    const d = unwrap<Dispatch>(openDispatch(t.state, { taskId: t.value.id, provider: 'codex', accountId: 'acc1', sessionId: 'sess1', cwd: 'D:/p', specPath: '' }, NOW) as never)
    s = unwrap(applyWorkerDone(d.state, { taskId: t.value.id, dispatchId: d.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never).state
    const r = unwrap<Dispatch>(openRepairDispatch(s, { taskId: t.value.id, reason: 'check-failure', target: { kind: 'fresh', cwd: 'D:/p', provider: 'codex', accountId: 'acc1' } }, NOW) as never)
    expect(r.value.agentProfileId).toBe('ap_1')
  })
})

// Task 6 fix round 1 (minor): a Dispatch that types into a session already running records no profile
describe('agent profiles: a reused session', () => {
  it('a same-session repair and a reusing openDispatch record none', () => {
    let { state: s, value: run } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const t = unwrap<{ id: string }>(createTask(s, { runId: run.id, title: 't', spec: 's', deps: [], accountIds: ['acc1'], agentProfileId: 'ap_1', validateConfigIds: ['cfg1'] }, NOW) as never)
    const d = unwrap<Dispatch>(openDispatch(t.state, { taskId: t.value.id, provider: 'codex', accountId: 'acc1', sessionId: 'sess1', cwd: 'D:/p', specPath: '', reusesSession: true }, NOW) as never)
    expect(d.value).not.toHaveProperty('agentProfileId')
    s = unwrap(applyWorkerDone(d.state, { taskId: t.value.id, dispatchId: d.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never).state
    const r = unwrap<Dispatch>(openRepairDispatch(s, { taskId: t.value.id, reason: 'check-failure', target: SAME }, NOW) as never)
    expect(r.value).not.toHaveProperty('agentProfileId')
  })
})

describe('closeOrphanedExternalReviews', () => {
  const mk = (id: string, over: Partial<Dispatch>): Dispatch => ({
    id, taskId: 't1', provider: 'claude', accountId: '', sessionId: `acp:${id}`, cwd: 'D:/p', specPath: '',
    review: true, externalReviewer: { id: 'ext_1', name: 'G' }, startedAt: '2026-01-01T00:00:00.000Z',
    workerState: 'ready', retained: false, ...over
  })
  const world = (ds: Dispatch[]): OrchState => ({ ...emptyState(), dispatches: ds })

  it('keeps an owned one and closes a foreign one as outcome_unknown with endedAt', () => {
    const r = closeOrphanedExternalReviews(world([mk('a', {}), mk('b', {})]), { owned: new Set(['a']) }, NOW)
    expect(r.closed).toEqual(['b'])
    expect(r.state.dispatches[0].endedAt).toBeUndefined()
    expect(r.state.dispatches[1]).toMatchObject({ workerState: 'outcome_unknown', endedAt: NOW })
    expect(r.state.dispatches[1].outcome).toBeUndefined()
  })

  it('leaves a non-external and an already-ended Dispatch alone', () => {
    const plain = mk('p', { externalReviewer: undefined })
    const ended = mk('e', { endedAt: '2026-01-01T01:00:00.000Z', workerState: 'stopped' })
    const s = world([plain, ended])
    const r = closeOrphanedExternalReviews(s, { owned: new Set() }, NOW)
    expect(r.closed).toEqual([])
    expect(r.state).toBe(s)
  })

  it('startedBefore closes only the ones that began before it', () => {
    const s = world([mk('old', { startedAt: '2026-01-01T00:00:00.000Z' }), mk('new', { startedAt: '2026-01-01T02:00:00.000Z' })])
    const r = closeOrphanedExternalReviews(s, { owned: new Set(), startedBefore: Date.parse('2026-01-01T01:00:00.000Z') }, NOW)
    expect(r.closed).toEqual(['old'])
  })
})

// Phase 5 A1: an external agent's work is an orphan as an external review is, once no run owns it
describe('closeOrphanedExternalReviews and external work', () => {
  it('closes an external work Dispatch no run owns, and keeps an owned one', () => {
    const d = (id: string): Dispatch => ({
      id, taskId: 't1', provider: 'claude', accountId: '', sessionId: `acp:work-${id}`, cwd: 'D:/p', specPath: '',
      externalAgent: { id: 'ext_1', name: 'OpenCode' }, startedAt: '2026-01-01T00:00:00.000Z', workerState: 'ready', retained: false
    })
    const r = closeOrphanedExternalReviews({ ...emptyState(), dispatches: [d('a'), d('b')] }, { owned: new Set(['a']) }, NOW)
    expect(r.closed).toEqual(['b'])
  })

  it('asks a person about the cut-off work in the app’s language', () => {
    const job = createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW)
    if (!job.ok) throw new Error(job.error)
    const run = startJobRun(job.state, job.value.id, NOW)
    if (!run.ok) throw new Error(run.error)
    const t = createTask(run.state, { runId: run.value.id, title: 'T', spec: 's', deps: [], externalAgentId: 'ext_0a1b2c3d' }, NOW)
    if (!t.ok) throw new Error(t.error)
    const o = openDispatch(t.state, { taskId: t.value.id, provider: 'claude', accountId: '', sessionId: 'acp:work-0a0b0c0d', cwd: 'D:/p', specPath: '' }, NOW)
    if (!o.ok) throw new Error(o.error)
    const s = { ...o.state, dispatches: o.state.dispatches.map((x) => ({ ...x, externalAgent: { id: 'ext_0a1b2c3d', name: 'Goose' } })) }
    const asked = (lang?: Lang): string[] => closeOrphanedExternalReviews(s, { owned: new Set(), ...(lang ? { lang } : {}) }, NOW).state.gates.map((g) => g.question)
    expect(asked()).toEqual([
      'The work of the external agent Goose was cut off: the Astera that ran it restarted, so its result cannot be received.\nAnswer this question and the Task is ready to start again, with the same agent. To close it with the work as it is, use task-update --status completed.'
    ])
    expect(asked('ko')).toEqual([
      '외부 에이전트 Goose의 작업이 끊겼습니다: 그 에이전트를 돌리던 Astera 가 다시 시작되어 결과를 받을 수 없습니다.\n이 질문에 답하면 Task 가 다시 준비 상태가 되고 같은 에이전트가 다시 맡습니다. 끝난 일을 그대로 닫으려면 task-update --status completed 를 쓰세요.'
    ])
  })

  // Final review M7: a Gate that cannot be opened does not strand the Task, since recovery skips external agents' work
  it('marks the Task failed when the Gate for its cut-off work cannot be opened', () => {
    const job = createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW)
    if (!job.ok) throw new Error(job.error)
    const run = startJobRun(job.state, job.value.id, NOW)
    if (!run.ok) throw new Error(run.error)
    const t = createTask(run.state, { runId: run.value.id, title: 'T', spec: 's', deps: [], externalAgentId: 'ext_0a1b2c3d' }, NOW)
    if (!t.ok) throw new Error(t.error)
    const o = openDispatch(t.state, { taskId: t.value.id, provider: 'claude', accountId: '', sessionId: 'acp:work-0a0b0c0d', cwd: 'D:/p', specPath: '' }, NOW)
    if (!o.ok) throw new Error(o.error)
    const other: Dispatch = { ...o.value, id: 'dsp_other', sessionId: 'sess-other' }
    const s = { ...o.state, dispatches: [...o.state.dispatches.map((x) => ({ ...x, externalAgent: { id: 'ext_0a1b2c3d', name: 'O' } })), other] }
    const r = closeOrphanedExternalReviews(s, { owned: new Set() }, NOW)
    expect(r.closed).toEqual([o.value.id])
    expect(r.state.gates).toEqual([])
    expect(r.state.tasks.find((x) => x.id === t.value.id)?.status).toBe('failed')
  })

  it('a Run started from a Job copies the external agent of each planned Task', () => {
    const job = createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW)
    if (!job.ok) throw new Error(job.error)
    const planned = createTask(job.state, { jobId: job.value.id, title: 'T', spec: 's', deps: [], externalAgentId: 'ext_0a1b2c3d' } as never, NOW)
    if (!planned.ok) throw new Error(planned.error)
    const run = startJobRun(planned.state, job.value.id, NOW)
    if (!run.ok) throw new Error(run.error)
    expect(run.state.tasks.find((t) => t.runId === run.value.id)?.externalAgentId).toBe('ext_0a1b2c3d')
  })

  // Universal agents Task 18: the reviewer a planned Task names reviews every Run's copy of it; a Task with none gets none
  it('a Run started from a Job copies the reviewer of each planned Task, and none for a Task without one', () => {
    const job = createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW)
    if (!job.ok) throw new Error(job.error)
    const chosen = createTask(job.state, { jobId: job.value.id, title: 'A', spec: 'a', deps: [], reviewRequested: true, reviewer: { agentId: 'ext_0a1b2c3d' } } as never, NOW)
    if (!chosen.ok) throw new Error(chosen.error)
    const plain = createTask(chosen.state, { jobId: job.value.id, title: 'B', spec: 'b', deps: [] } as never, NOW)
    if (!plain.ok) throw new Error(plain.error)
    const run = startJobRun(plain.state, job.value.id, NOW)
    if (!run.ok) throw new Error(run.error)
    const copies = run.state.tasks.filter((t) => t.runId === run.value.id)
    expect(copies.find((t) => t.title === 'A')).toMatchObject({ reviewRequested: true, reviewer: { agentId: 'ext_0a1b2c3d' } })
    expect(Object.keys(copies.find((t) => t.title === 'B')!)).not.toContain('reviewer')
  })

  it('puts the Task of a closed external work to a person, who answers to have it worked again', () => {
    const job = createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW)
    if (!job.ok) throw new Error(job.error)
    const run = startJobRun(job.state, job.value.id, NOW)
    if (!run.ok) throw new Error(run.error)
    const t = createTask(run.state, { runId: run.value.id, title: 'T', spec: 's', deps: [], externalAgentId: 'ext_0a1b2c3d' }, NOW)
    if (!t.ok) throw new Error(t.error)
    const o = openDispatch(t.state, { taskId: t.value.id, provider: 'claude', accountId: '', sessionId: 'acp:work-0a0b0c0d', cwd: 'D:/p', specPath: '' }, NOW)
    if (!o.ok) throw new Error(o.error)
    const s = { ...o.state, dispatches: o.state.dispatches.map((x) => ({ ...x, externalAgent: { id: 'ext_0a1b2c3d', name: 'OpenCode' } })) }
    const r = closeOrphanedExternalReviews(s, { owned: new Set() }, NOW)
    expect(r.closed).toEqual([o.value.id])
    expect(r.state.tasks.find((x) => x.id === t.value.id)?.status).toBe('blocked')
    const gate = r.state.gates.find((g) => g.taskId === t.value.id)!
    expect(gate.status).toBe('open')
    expect(gate.question).toContain('OpenCode')
    expect(resolveGate(r.state, { gateId: gate.id, resolution: 'retry' }, NOW).ok).toBe(true)
  })
})

// Universal agents Task 11: a Dispatch carries the revision its Task is on when it opens, and the worker's report
describe('Dispatch revision and report (task-result)', () => {
  const ARGS = { provider: 'codex' as const, accountId: 'acc1', sessionId: 'sessR', cwd: 'D:/p', specPath: 'D:/p/orch/specs/x.md' }
  /** A ready Task of a Run, on `revision` when given, with `extra` set. */
  const fresh = (revision?: number, extra: Partial<Task> = {}): { s: OrchState; taskId: string } => {
    const { state, value: run } = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const made = unwrap<{ id: string }>(createTask(state, { runId: run.id, title: 't', spec: 's', deps: [] }, NOW) as never)
    const s = { ...made.state, tasks: made.state.tasks.map((t) => (t.id === made.value.id ? { ...t, ...(revision !== undefined ? { revision } : {}), ...extra } : t)) }
    return { s, taskId: made.value.id }
  }
  const opened = (s: OrchState, taskId: string, sessionId = 'sessR') => unwrap<Dispatch>(openDispatch(s, { ...ARGS, sessionId, taskId }, NOW) as never)

  it('openDispatch stamps the revision the Task is on, and leaves it unset on a first-revision Task', () => {
    const { s, taskId } = fresh(2)
    expect(opened(s, taskId).value.revision).toBe(2)
    const plain = fresh()
    expect(opened(plain.s, plain.taskId).value).not.toHaveProperty('revision')
  })

  it('a repair Dispatch and a review Dispatch carry the revision of their Task too', () => {
    const { s, taskId } = fresh(2, { validateConfigIds: ['cfg1'] })
    const first = opened(s, taskId)
    const done = unwrap(applyWorkerDone(first.state, { taskId, dispatchId: first.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    const repair = unwrap<Dispatch>(openRepairDispatch(done.state, { taskId, reason: 'check-failure', target: SAME }, NOW) as never)
    expect(repair.value.revision).toBe(2)

    const r = fresh(2, { reviewRequested: true })
    const w = opened(r.s, r.taskId)
    const reviewing = unwrap(applyWorkerDone(w.state, { taskId: r.taskId, dispatchId: w.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    const rev = unwrap<Dispatch>(openReviewDispatch(reviewing.state, { taskId: r.taskId, provider: 'claude', accountId: 'acc2', sessionId: 'rev', cwd: 'D:/p', specPath: '' }, NOW) as never)
    expect(rev.value.revision).toBe(2)

    const p = fresh(undefined, { reviewRequested: true })
    const pw = opened(p.s, p.taskId)
    const pr = unwrap(applyWorkerDone(pw.state, { taskId: p.taskId, dispatchId: pw.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    expect(unwrap<Dispatch>(openReviewDispatch(pr.state, { taskId: p.taskId, provider: 'claude', accountId: 'acc2', sessionId: 'rev', cwd: 'D:/p', specPath: '' }, NOW) as never).value).not.toHaveProperty('revision')
  })

  it('worker_done records the body as the Dispatch report, a failed outcome included, and changes nothing else', () => {
    for (const outcome of ['succeeded', 'failed'] as const) {
      const { s, taskId } = fresh()
      const o = opened(s, taskId)
      const done = unwrap(applyWorkerDone(o.state, { taskId, dispatchId: o.value.id, outcome, subject: 's', body: 'the words' }, NOW) as never)
      const d = done.state.dispatches.find((x) => x.id === o.value.id)!
      expect(d.report).toBe('the words')
      // Everything but the report is what it was before this change
      const { report, ...rest } = d
      expect(report).toBe('the words')
      expect(rest).toEqual({ ...o.value, outcome, endedAt: NOW, workerState: outcome === 'succeeded' ? 'stopped' : 'failed' })
      expect(done.state.tasks.find((t) => t.id === taskId)!.result).toBe('the words')
    }
  })

  it('a review Dispatch records no report', () => {
    const { s, taskId } = fresh(undefined, { reviewRequested: true })
    const w = opened(s, taskId)
    const reviewing = unwrap(applyWorkerDone(w.state, { taskId, dispatchId: w.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never)
    const rev = unwrap<Dispatch>(openReviewDispatch(reviewing.state, { taskId, provider: 'claude', accountId: 'acc2', sessionId: 'rev', cwd: 'D:/p', specPath: '' }, NOW) as never)
    const done = unwrap(applyWorkerDone(rev.state, { taskId, dispatchId: rev.value.id, outcome: 'succeeded', subject: 's', body: 'review verdict text' }, NOW) as never)
    expect(done.state.dispatches.find((x) => x.id === rev.value.id)).not.toHaveProperty('report')
  })
})

describe('a Job with a coordinator agent', () => {
  const made = (over: Record<string, unknown>) => createJob(emptyState(), { objective: 'o', cwd: 'D:/p', ...over }, NOW)

  it('createJob keeps a coordinator agent and its worker account', () => {
    const r = made({ coordinatorAgentId: 'ext_1', workerAccountId: 'acc_w' })
    expect(r.ok && r.value.coordinatorAgentId).toBe('ext_1')
    expect(r.ok && r.value.workerAccountId).toBe('acc_w')
  })

  it('createJob keeps coordinatorLimitResume with a coordinator agent and refuses it without one', () => {
    const r = made({ coordinatorAgentId: 'ext_1', coordinatorLimitResume: { prompt: 'go on' } })
    expect(r.ok && r.value.coordinatorLimitResume).toEqual({ prompt: 'go on' })
    const bare = made({ coordinatorAgentId: 'ext_1' })
    expect(bare.ok && bare.value).not.toHaveProperty('coordinatorLimitResume')
    const refused = made({ coordinatorAccountId: 'acc_1', coordinatorLimitResume: {} })
    expect(refused.ok).toBe(false)
    expect(!refused.ok && refused.error).toBe('a limit resume goes with a coordinator agent')
    expect(made({ coordinatorLimitResume: {} }).ok).toBe(false)
  })

  it('createJob refuses a coordinator account and a coordinator agent together', () => {
    const r = made({ coordinatorAccountId: 'acc_1', coordinatorAgentId: 'ext_1' })
    expect(!r.ok && r.error).toBe('a Job takes a coordinator account or a coordinator agent, not both')
  })

  it('createJob refuses a worker account without a coordinator agent', () => {
    const r = made({ workerAccountId: 'acc_w' })
    expect(!r.ok && r.error).toBe('a worker account goes with a coordinator agent')
    const r2 = made({ coordinatorAccountId: 'acc_1', workerAccountId: 'acc_w' })
    expect(!r2.ok && r2.error).toBe('a worker account goes with a coordinator agent')
  })

  it('a scheduled Job with a coordinator agent gets no autoDispatch on its Run', () => {
    const { s, templateId } = template()
    const withAgent: OrchState = {
      ...s,
      jobs: s.jobs.map((j) => (j.id === templateId ? { ...j, coordinatorAgentId: 'ext_1' } : j))
    }
    const { state, value: child } = unwrap<{ id: string }>(startJobRun(withAgent, templateId, FIRE) as never)
    expect(state.runs.find((r) => r.id === child.id)).not.toHaveProperty('autoDispatch')
  })

  it('rootFromAstera is true for a Run of a Job with a coordinator agent', () => {
    const job = { id: 'job_1', objective: 'o', cwd: '/w', createdAt: NOW, coordinatorAgentId: 'ext_1' } as never
    expect(rootFromAstera(job, { id: 'run_1', jobId: 'job_1' } as never)).toBe(true)
  })
})

describe('markCoordinatorNoTools', () => {
  it('stamps the Runs that chat coordinates, once', () => {
    const planned = createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW)
    if (!planned.ok) throw new Error(planned.error)
    const started = startJobRun(planned.state, planned.value.id, NOW)
    if (!started.ok) throw new Error(started.error)
    const withSlot = attachCoordinator(started.state, { runId: started.value.id, sessionId: 'acp_00000000000a' })
    if (!withSlot.ok) throw new Error(withSlot.error)
    const first = markCoordinatorNoTools(withSlot.state, { sessionId: 'acp_00000000000a' }, NOW)
    expect(first.ok && first.value).toEqual([started.value.id])
    expect(first.ok && first.state.runs[0].coordinatorNoToolsAt).toBe(NOW)
    const again = markCoordinatorNoTools(first.ok ? first.state : withSlot.state, { sessionId: 'acp_00000000000a' }, '2030-01-01T00:00:00.000Z')
    expect(again.ok && again.value).toEqual([])
    expect(again.ok && again.state.runs[0].coordinatorNoToolsAt).toBe(NOW)
    const other = markCoordinatorNoTools(withSlot.state, { sessionId: 'acp_00000000000b' }, NOW)
    expect(other.ok && other.value).toEqual([])
  })

  it('does not stamp an external coordinator slot, and a new coordinator starts without the stamp', () => {
    const planned = createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW)
    if (!planned.ok) throw new Error(planned.error)
    const started = startJobRun(planned.state, planned.value.id, NOW)
    if (!started.ok) throw new Error(started.error)
    const external = { ...started.state, runs: started.state.runs.map((r) => ({ ...r, externalCoordinatorSessionId: 'acp_00000000000a' })) }
    const none = markCoordinatorNoTools(external, { sessionId: 'acp_00000000000a' }, NOW)
    expect(none.ok && none.value).toEqual([])
    const stamped = { ...started.state, runs: started.state.runs.map((r) => ({ ...r, coordinatorSessionId: 'acp_1', coordinatorNoToolsAt: NOW })) }
    const re = attachCoordinator(stamped, { runId: started.value.id, sessionId: 'acp_2' })
    expect(re.ok && re.state.runs[0]).not.toHaveProperty('coordinatorNoToolsAt')
    const gone = detachCoordinator(stamped, { runId: started.value.id })
    expect(gone.ok && gone.state.runs[0]).not.toHaveProperty('coordinatorNoToolsAt')
  })
})
