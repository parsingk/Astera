import { describe, it, expect, vi } from 'vitest'
import { TaskValidator, type ValidatorRunner } from './validator'
import { absPath } from '../../testPaths'
import { PTY_LOST_SIGHT_EXIT_CODE } from '../../sessions/pty'
import { CHECK_TIMEOUT_MS, type CheckResult } from '../types'
import type { ReadReport } from '../../tests/read'
import type { Lang } from '../../i18n'

const settledCalls = (): {
  onSettled: (a: { taskId: string; results: CheckResult[] }) => Promise<void>
  calls: { taskId: string; results: CheckResult[] }[]
} => {
  const calls: { taskId: string; results: CheckResult[] }[] = []
  return { onSettled: async (a) => void calls.push(a), calls }
}

/** Records start requests and hands each a runId. Exits are made by the test through onRunExit. */
const fakeRunner = (): ValidatorRunner & {
  started: { cwd: string; taskId: string; configId: string; runId: string }[]
  stopped: string[]
} => {
  const started: { cwd: string; taskId: string; configId: string; runId: string }[] = []
  const stopped: string[] = []
  return {
    started,
    stopped,
    start: async (a) => {
      const runId = `run_${started.length + 1}`
      started.push({ ...a, runId })
      return { runId, name: a.configId.toUpperCase() }
    },
    output: () => '출력',
    stop: (runId) => void stopped.push(runId)
  }
}

describe('TaskValidator', () => {
  // Review I1 — 러너가 start 안에서 exit 를 마이크로태스크로 줄 세우면(앱의 Host pty 팩토리가 소켓이
  // 끊긴 채 spawn 할 때) 그 exit 는 startCheck 가 runId 를 적기 전에 onRunExit 에 닿는다. 예전에는
  // 버려져 onSettled 도 onCannotRun 도 불리지 않았고, 그 cwd 의 큐가 멈췄다.
  it('start 가 돌아오기 전에 마이크로태스크로 온 exit 도 잃지 않고 정산한다', async () => {
    const { onSettled, calls } = settledCalls()
    const cannot = vi.fn(async () => {})
    let v: TaskValidator | null = null
    const runner: ValidatorRunner = {
      start: async () => {
        queueMicrotask(() => v!.onRunExit({ runId: 'run_early', exitCode: 1 }))
        return { runId: 'run_early', name: 'CFG1' }
      },
      output: () => '',
      stop: () => {}
    }
    v = new TaskValidator({ runner, onSettled, onCannotRun: cannot })
    v.enqueue({ taskId: 'tsk_1', cwd: absPath('w1'), configIds: ['cfg1'] })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results[0]).toMatchObject({ configId: 'cfg1', status: 'failed', exitCode: 1 })
    expect(cannot).not.toHaveBeenCalled()
  })

  // Task 6 re-review m5 — 되돌려 준 exit 의 처리가 던져도 처리되지 않은 거절이 되지 않는다. Host 에서는
  // 그것이 프로세스를 끝낸다. 던진 것은 로그에 남는다.
  it('되돌려 준 exit 의 처리가 던지면 로그만 남기고 거절로 새지 않는다', async () => {
    const log = vi.fn()
    let v: TaskValidator | null = null
    const runner: ValidatorRunner = {
      start: async () => {
        queueMicrotask(() => v!.onRunExit({ runId: 'run_early', exitCode: 1 }))
        return { runId: 'run_early', name: 'CFG1' }
      },
      output: () => {
        throw new Error('output gone')
      },
      stop: () => {}
    }
    v = new TaskValidator({ runner, onSettled: async () => {}, onCannotRun: async () => {}, log })
    v.enqueue({ taskId: 'tsk_1', cwd: absPath('w1'), configIds: ['cfg1'] })
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining('early exit replay failed run=run_early')))
  })

  it('start 도중 온 남의 run 의 exit 는 이 check 의 결과가 되지 않는다', async () => {
    const { onSettled, calls } = settledCalls()
    let v: TaskValidator | null = null
    const runner: ValidatorRunner = {
      start: async () => {
        queueMicrotask(() => v!.onRunExit({ runId: 'someone_else', exitCode: 0 }))
        return { runId: 'run_mine', name: 'CFG1' }
      },
      output: () => '',
      stop: () => {}
    }
    v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: absPath('w1'), configIds: ['cfg1'] })
    await new Promise((r) => setTimeout(r, 0))
    expect(calls).toHaveLength(0)
    // 그 exit 는 버려졌다 — 같은 id 로 다시 와도 이 head 의 것이 아니다. 이 run 의 exit 만 정산한다.
    v.onRunExit({ runId: 'someone_else', exitCode: 0 })
    expect(calls).toHaveLength(0)
    v.onRunExit({ runId: 'run_mine', exitCode: 0 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results[0]).toMatchObject({ status: 'passed' })
  })

  it('큐에 넣으면 러너를 시작한다', async () => {
    const runner = fakeRunner()
    const { onSettled } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    expect(runner.started[0]).toEqual({ cwd: 'D:/w1', taskId: 'tsk_1', configId: 'cfg1', runId: 'run_1' })
  })

  it('종료 코드를 onSettled 로 넘긴다', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: runner.started[0].runId, exitCode: 0 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results).toEqual([
      { configId: 'cfg1', name: 'CFG1', status: 'passed', exitCode: 0, outputTail: '출력', startedAt: expect.any(String), endedAt: expect.any(String) }
    ])
  })

  // 검증 출력은 PTY 원문이라 이스케이프가 섞인다. 이 값은 Task.result 와 status 메시지 본문으로
  // 들어가고 코디네이터 LLM 이 그것을 읽어 재시도를 판단하므로, 화면이 아니라 여기서 지운다
  it('출력의 ANSI 이스케이프를 지운다', async () => {
    const runner: ValidatorRunner = {
      start: async () => ({ runId: 'run_x', name: 'CFG1' }),
      output: () => '\u001b[32mPASS\u001b[0m\r\n\u001b]0;title\u0007done\r\n',
      stop: () => {}
    }
    const { onSettled, calls } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(calls).toHaveLength(0))
    v.onRunExit({ runId: 'run_x', exitCode: 0 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results[0].outputTail).toBe('PASS\r\ndone\r\n')
  })

  // Same-cwd validations are serialised as a policy — two in one tree share a build directory and
  // ports — not because a seat has to free up
  it('같은 cwd 의 두 번째 검증은 첫 번째가 끝난 뒤에 시작한다', async () => {
    const runner = fakeRunner()
    const { onSettled } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: runner.started[0].runId, exitCode: 0 })
    await vi.waitFor(() => expect(runner.started).toHaveLength(2))
    expect(runner.started[1].taskId).toBe('tsk_2')
  })

  // A finished Task's checks run again (recheck.ts): the same queue, and its round named at every step
  it("a recheck waits in the folder's queue, and every step says which round it is", async () => {
    const runner = fakeRunner()
    const asked: unknown[] = []
    const settled: unknown[] = []
    const plugins = { run: async (a: unknown) => (asked.push(a), { name: 'D', status: 'passed' as const, summary: 'ok' }) }
    const v = new TaskValidator({ runner, plugins, onSettled: async (a) => void settled.push(a), onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: 'D:/w1', configIds: ['cfg1', 'plugin:d'], recheck: 'at-1' })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    expect(runner.started[0]).not.toHaveProperty('recheck')
    v.onRunExit({ runId: runner.started[0].runId, exitCode: 0 })
    await vi.waitFor(() => expect(runner.started).toHaveLength(2))
    expect(runner.started[1]).toMatchObject({ taskId: 'tsk_2', recheck: 'at-1' })
    v.onRunExit({ runId: runner.started[1].runId, exitCode: 0 })
    await vi.waitFor(() => expect(settled).toHaveLength(2))
    expect(asked).toEqual([expect.objectContaining({ taskId: 'tsk_2', recheck: 'at-1' })])
    expect(settled[0]).not.toHaveProperty('recheck')
    expect(settled[1]).toMatchObject({ taskId: 'tsk_2', recheck: 'at-1' })
  })

  it('a recheck that cannot be run says which round, and whether it was stopped or ran out of time', async () => {
    vi.useFakeTimers()
    try {
      const runner = fakeRunner()
      const cannot: unknown[] = []
      const v = new TaskValidator({ runner, onSettled: async () => {}, onCannotRun: async (a) => void cannot.push(a), timeoutMs: 1000 })
      v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'], recheck: 'at-1' })
      await vi.waitFor(() => expect(runner.started).toHaveLength(1))
      v.markStopped('run_1')
      v.onRunExit({ runId: 'run_1', exitCode: 1 })
      await vi.waitFor(() => expect(cannot).toHaveLength(1))
      v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'], recheck: 'at-2' })
      for (const id of ['run_2', 'run_3']) {
        await vi.waitFor(() => expect(runner.started.at(-1)?.runId).toBe(id))
        await vi.advanceTimersByTimeAsync(1000)
        v.onRunExit({ runId: id, exitCode: 1 })
      }
      await vi.waitFor(() => expect(cannot).toHaveLength(2))
      expect(cannot).toEqual([
        { taskId: 'tsk_1', reason: expect.any(String), recheck: 'at-1', cause: 'stopped' },
        { taskId: 'tsk_1', reason: expect.any(String), recheck: 'at-2', cause: { timedOut: 'CFG1' } }
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('says why in the app’s language, and in English without one', async () => {
    const why = async (lang?: () => Lang): Promise<string[]> => {
      const runner = fakeRunner()
      const said: string[] = []
      const v = new TaskValidator({ runner, onSettled: async () => {}, onCannotRun: async (a) => void said.push(a.reason), ...(lang ? { lang } : {}) })
      v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
      await vi.waitFor(() => expect(runner.started).toHaveLength(1))
      v.markStopped('run_1')
      v.onRunExit({ runId: 'run_1', exitCode: 1 })
      await vi.waitFor(() => expect(said).toHaveLength(1))
      v.enqueue({ taskId: 'tsk_2', cwd: 'D:/w1', configIds: [] })
      await vi.waitFor(() => expect(said).toHaveLength(2))
      return said
    }
    expect(await why()).toEqual(['a person stopped them', 'the list of checks is empty'])
    expect(await why(() => 'ko')).toEqual(['사용자가 검증 실행을 정지했습니다', '검증할 check 목록이 비어 있습니다'])
  })

  // 다른 cwd 는 서로 막지 않는다 — 워크트리 워커들이 동시에 검증될 수 있어야 한다
  it('다른 cwd 의 검증은 동시에 시작한다', async () => {
    const runner = fakeRunner()
    const { onSettled } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: 'D:/w2', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(2))
  })

  it('러너가 실패하면 onCannotRun 으로 이유를 넘긴다', async () => {
    const runner: ValidatorRunner = {
      start: async () => {
        throw new Error('NO_CONFIG: cfg1')
      },
      output: () => '',
      stop: () => {}
    }
    const reasons: { taskId: string; reason: string }[] = []
    const v = new TaskValidator({
      runner,
      onSettled: async () => {},
      onCannotRun: async (a) => void reasons.push(a)
    })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(reasons).toHaveLength(1))
    expect(reasons[0].reason).toContain('NO_CONFIG')
  })

  // 시작에 실패해도 큐가 막히면 안 된다
  it('시작 실패 뒤에도 같은 cwd 의 다음 검증이 돈다', async () => {
    let first = true
    const started: string[] = []
    const runner: ValidatorRunner = {
      start: async (a) => {
        if (first) {
          first = false
          throw new Error('NO_CONFIG')
        }
        started.push(a.taskId)
        return { runId: 'run_2', name: 'CFG1' }
      },
      output: () => '',
      stop: () => {}
    }
    const v = new TaskValidator({ runner, onSettled: async () => {}, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(started).toEqual(['tsk_2']))
  })

  // The user's own runs end too, and now nothing about them is a signal — an exit that names no queue
  // head is ignored
  it('헤드가 아닌 실행의 종료는 무시한다', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: 'somebody-elses', exitCode: 0 })
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toHaveLength(0)
  })

  // onSettled 는 실제 배선에서 상태를 커밋한다 — 실패할 수 있다. 그 실패가 advance 를 막으면
  // 그 cwd 의 다음 검증들이 영원히 돌지 않는다. 그래서 거부되어도 큐는 넘어가야 한다.
  it('onSettled 가 거부돼도 같은 cwd 의 다음 검증은 시작한다', async () => {
    const runner = fakeRunner()
    const v = new TaskValidator({
      runner,
      onSettled: async () => {
        throw new Error('commit failed')
      },
      onCannotRun: async () => {}
    })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: runner.started[0].runId, exitCode: 0 })
    await vi.waitFor(() => expect(runner.started).toHaveLength(2))
    expect(runner.started[1].taskId).toBe('tsk_2')
  })

  // onCannotRun 도 실제 배선에서 상태를 커밋한다 — 실패할 수 있다. startHead 의 catch 블록이
  // 이 거부에 걸려 advance 를 못 부르면 그 cwd 는 첫 실패 이후로 영원히 막힌다.
  it('onCannotRun 이 거부돼도 같은 cwd 의 다음 검증은 시작한다', async () => {
    let first = true
    const started: string[] = []
    const runner: ValidatorRunner = {
      start: async (a) => {
        if (first) {
          first = false
          throw new Error('NO_CONFIG')
        }
        started.push(a.taskId)
        return { runId: 'run_2', name: 'CFG1' }
      },
      output: () => '',
      stop: () => {}
    }
    const v = new TaskValidator({
      runner,
      onSettled: async () => {},
      onCannotRun: async () => {
        throw new Error('commit failed')
      }
    })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(started).toEqual(['tsk_2']))
  })
})

// ── A head's exit arriving twice — settling makes the second a no-op; advance's identity check is the layer beneath ──
// The result is exactly the failure this test guards against: an item that vanished from the queue
// without ever starting gets no exit, so its Task stays validating forever; recomputeReady promotes
// only completed tasks, so the whole dependent subtree sticks at pending. The only recovery is
// restarting the app.
describe('TaskValidator — 큐 항목 유실 방지', () => {
  const CWD = absPath('w1')

  // 같은 head 의 종료가 겹쳐 들어오면 advance 가 두 번 돌아 아직 시작하지 않은 다음 항목이
  // 큐에서 사라진다
  it('같은 head 의 종료가 두 번 와도 다음 항목을 건너뛰지 않는다', async () => {
    const runner = fakeRunner()
    let release: (() => void) | undefined
    const settled: string[] = []
    const v = new TaskValidator({
      runner,
      // 정산을 붙잡아 두어 두 번째 종료가 같은 창에 들어오게 만든다
      onSettled: async (a) => {
        settled.push(a.taskId)
        await new Promise<void>((r) => (release = r))
      },
      onCannotRun: async () => {}
    })
    v.enqueue({ taskId: 'tsk_1', cwd: CWD, configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: CWD, configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_3', cwd: CWD, configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: runner.started[0].runId, exitCode: 0 })
    await vi.waitFor(() => expect(settled).toEqual(['tsk_1']))
    v.onRunExit({ runId: runner.started[0].runId, exitCode: 0 }) // 겹쳐 들어온 두 번째 종료
    release?.()
    await vi.waitFor(() => expect(runner.started).toHaveLength(2))
    expect(runner.started[1].taskId).toBe('tsk_2') // tsk_2 가 건너뛰어지지 않았다
    expect(settled).toEqual(['tsk_1']) // 두 번 정산하지도 않았다
  })

  // settling 은 정산이 끝나기 전까지만 두 번째 exit 를 막는다. runId 를 지우지 않고 settling 만
  // 내리면, 다음 check 의 runner.start(실제 배선에서는 assertAllowedPath+prepareRun 의 파일시스템
  // I/O 다)가 끝나기 전에 도착한 옛 runId 의 중복 exit 가 headFor 를 다시 통과해, 아직 시작하지도
  // 않은 다음 check 의 결과로(틀린 configId·이름·exitCode 로) 기록된다
  it('다음 check 를 시작하는 동안 이전 runId 의 중복 종료가 들어오면 기록하지 않는다', async () => {
    let startCount = 0
    let releaseSecondStart: (() => void) | undefined
    const runner: ValidatorRunner = {
      start: async () => {
        startCount += 1
        if (startCount === 1) return { runId: 'run_1', name: 'A' }
        await new Promise<void>((r) => (releaseSecondStart = r))
        return { runId: 'run_2', name: 'B' }
      },
      output: () => '출력',
      stop: () => {}
    }
    const { onSettled, calls } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['a', 'b'] })
    await vi.waitFor(() => expect(startCount).toBe(1))
    v.onRunExit({ runId: 'run_1', exitCode: 0 }) // a 통과, b 의 시작이 걸린다
    await vi.waitFor(() => expect(startCount).toBe(2))
    // run_1 은 이미 한 번 정산됐다 — b 의 실제 시작이 끝나기 전에 온 이 중복은 b 의 결과가 아니다
    v.onRunExit({ runId: 'run_1', exitCode: 0 })
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toHaveLength(0)
    releaseSecondStart?.()
    // start() 의 resolve 뒤, startCheck 가 그 결과를 head.runId 에 앉히는 이어달림은 마이크로태스크
    // 하나 뒤다 — 매크로태스크 하나를 기다려 그것이 끝난 뒤에 run_2 의 exit 를 보낸다
    await new Promise((r) => setTimeout(r, 0))
    v.onRunExit({ runId: 'run_2', exitCode: 3 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results.map((r) => [r.configId, r.status, r.exitCode])).toEqual([
      ['a', 'passed', 0],
      ['b', 'failed', 3]
    ])
  })

  // 같은 창의 재시도 경로 버전 — 첫 timeout 뒤 재시도의 시작이 끝나기 전에 도착한 옛 runId 의
  // 중복 exit 가 코드 실패로 정산되면, timeout 이 명세가 금지하는 코드 실패로 워커에게 간다
  it('첫 timeout 뒤 재시도를 시작하는 동안 이전 runId 의 중복 종료가 들어오면 코드 실패로 기록하지 않는다', async () => {
    let startCount = 0
    let releaseRetryStart: (() => void) | undefined
    const stopped: string[] = []
    const runner: ValidatorRunner = {
      start: async () => {
        startCount += 1
        if (startCount === 1) return { runId: 'run_1', name: 'A' }
        await new Promise<void>((r) => (releaseRetryStart = r))
        return { runId: 'run_2', name: 'A' }
      },
      output: () => '출력',
      stop: (runId) => void stopped.push(runId)
    }
    const { onSettled, calls } = settledCalls()
    const cannot: string[] = []
    const v = new TaskValidator({
      runner, onSettled, onCannotRun: async (a) => void cannot.push(a.reason), timeoutMs: 50
    })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['a'] })
    await vi.waitFor(() => expect(stopped).toEqual(['run_1']))
    v.onRunExit({ runId: 'run_1', exitCode: 137 }) // stop 이 만든 exit — 재시도의 시작이 걸린다
    await vi.waitFor(() => expect(startCount).toBe(2))
    // 재시도의 실제 시작이 끝나기 전에 도착한, run_1 의 두 번째(중복) exit
    v.onRunExit({ runId: 'run_1', exitCode: 137 })
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toHaveLength(0)
    expect(cannot).toHaveLength(0)
    releaseRetryStart?.()
    // 같은 이유로 이어달림이 끝날 매크로태스크 하나를 기다린다
    await new Promise((r) => setTimeout(r, 0))
    v.onRunExit({ runId: 'run_2', exitCode: 0 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results).toEqual([
      { configId: 'a', name: 'A', status: 'passed', exitCode: 0, outputTail: '출력', startedAt: expect.any(String), endedAt: expect.any(String) }
    ])
  })
})

// ── 사용자가 정지시킨 검증 ────────────────────────────────────────────────────
// 정지된 PTY 는 0 이 아닌 종료 코드를 낸다. 그것을 실패로 정산하면 남의 빌드를 치우려던 사용자가
// 오케스트레이션 Task 를 실패시키고, 세 번이면 회로가 영구히 끊긴다. --worktree current 가
// 기본값이므로 검증은 보통 사용자가 열어 둔 프로젝트 루트에서 돈다 — 흔한 경우다.
describe('TaskValidator — markStopped', () => {
  const CWD = absPath('w1')

  it('정지 표시가 선 head 의 종료는 onSettled 가 아니라 onCannotRun 으로 간다', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const reasons: { taskId: string; reason: string }[] = []
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async (a) => void reasons.push(a) })
    v.enqueue({ taskId: 'tsk_1', cwd: CWD, configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.markStopped(runner.started[0].runId)
    v.onRunExit({ runId: runner.started[0].runId, exitCode: 1 })
    await vi.waitFor(() => expect(reasons).toHaveLength(1))
    expect(reasons[0].taskId).toBe('tsk_1')
    expect(reasons[0].reason).toContain('stopped')
    expect(calls).toHaveLength(0) // 실패로 정산되지 않았다 — consecutiveFailures 가 오르지 않는다
  })

  it('정지된 검증 뒤에도 같은 cwd 의 다음 검증은 시작한다', async () => {
    const runner = fakeRunner()
    const { onSettled } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: CWD, configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: CWD, configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.markStopped(runner.started[0].runId)
    v.onRunExit({ runId: runner.started[0].runId, exitCode: 1 })
    await vi.waitFor(() => expect(runner.started).toHaveLength(2))
    expect(runner.started[1].taskId).toBe('tsk_2')
  })

  // 표시는 한 번만 쓰인다 — 남아 있으면 다음 검증이 정상적으로 끝나도 Gate 가 된다
  it('표시는 소비 후 지워진다 — 다음 검증은 정상 정산된다', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: CWD, configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: CWD, configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.markStopped(runner.started[0].runId)
    v.onRunExit({ runId: runner.started[0].runId, exitCode: 1 })
    await vi.waitFor(() => expect(runner.started).toHaveLength(2))
    v.onRunExit({ runId: runner.started[1].runId, exitCode: 0 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].taskId).toBe('tsk_2')
  })

  // A runId that is no queue head belongs to a run that is not a validation — there is nothing to mark
  it('큐가 비어 있으면 아무 일도 하지 않는다', () => {
    const runner = fakeRunner()
    const { onSettled } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    expect(() => v.markStopped('run_none')).not.toThrow()
  })
})

// ── 더 이상 할 일이 아닌 항목 ────────────────────────────────────────────────
// 큐에서 기다리는 동안 Task 가 validating 을 떠날 수 있다 — task-update 로 사람이 손수 구해 낸
// 경우다. 그 검증은 실패가 아니라 없어진 할 일이므로 Gate 를 열어서는 안 된다:
// ready/failed -> blocked 는 전이표가 허용하므로, 열면 사람의 결정을 낡은 검증이 되돌린다.
describe('TaskValidator — 없어진 할 일', () => {
  const CWD = absPath('w1')

  it("러너가 'skip' 을 돌려주면 onCannotRun 도 정산도 없이 큐에서 빠진다", async () => {
    const attempts: string[] = []
    const runner: ValidatorRunner = {
      start: async (a) => {
        attempts.push(a.taskId)
        return 'skip'
      },
      output: () => '출력',
      stop: () => {}
    }
    const { onSettled, calls } = settledCalls()
    const reasons: string[] = []
    const v = new TaskValidator({
      runner,
      onSettled,
      onCannotRun: async (a) => void reasons.push(a.reason)
    })
    v.enqueue({ taskId: 'tsk_1', cwd: CWD, configIds: ['cfg1'] })
    await vi.waitFor(() => expect(attempts).toEqual(['tsk_1']))
    await new Promise((r) => setTimeout(r, 10))
    expect(reasons).toHaveLength(0) // Gate 가 열리지 않았다 — 사람의 결정을 되돌리지 않는다
    expect(calls).toHaveLength(0) // 실패로 정산되지도 않았다
    // 항목이 큐에서 빠졌다: 뒤늦게 온 종료가 그 항목을 되살려 정산하지 않는다 — 'skip' 은 runId 를
    // 남기지 않으므로 이 id 는 어떤 head 도 가리키지 않는다
    v.onRunExit({ runId: 'run_1', exitCode: 1 })
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toHaveLength(0)
    expect(attempts).toEqual(['tsk_1'])
  })

  // 큐는 계속 움직여야 한다. 건너뛴 항목에서 멈추면 그 cwd 의 나머지 검증이 영원히 돌지 않는다
  it('건너뛴 항목 뒤의 항목이 시작하고 정상으로 정산된다', async () => {
    const attempts: string[] = []
    const runner: ValidatorRunner = {
      start: async (a) => {
        attempts.push(a.taskId)
        if (a.taskId === 'tsk_1') return 'skip'
        return { runId: `run_${a.taskId}`, name: 'CFG1' }
      },
      output: () => '출력',
      stop: () => {}
    }
    const { onSettled, calls } = settledCalls()
    const reasons: string[] = []
    const v = new TaskValidator({
      runner,
      onSettled,
      onCannotRun: async (a) => void reasons.push(a.reason)
    })
    v.enqueue({ taskId: 'tsk_1', cwd: CWD, configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: CWD, configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_3', cwd: CWD, configIds: ['cfg1'] })
    await vi.waitFor(() => expect(attempts).toEqual(['tsk_1', 'tsk_2']))
    // tsk_2 actually started, so this exit is its own — the plain shift in advance already removed the
    // skipped entry (the identity check only permitted it), so this settlement must not also push out
    // tsk_3; that is pinned here too
    v.onRunExit({ runId: 'run_tsk_2', exitCode: 0 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].taskId).toBe('tsk_2')
    await vi.waitFor(() => expect(attempts).toEqual(['tsk_1', 'tsk_2', 'tsk_3']))
    expect(reasons).toHaveLength(0)
  })
})

// A validation Run's pty lives in the Host like any other. When the socket drops, its handle ends
// with PTY_LOST_SIGHT_EXIT_CODE while the build keeps running — the same condition the Dispatch and
// the coordinator slot already refuse to act on. Read as a result it is a failed validation, and three
// of those trip the Task's breaker.
describe('TaskValidator — an exit that only means the app lost sight of the run', () => {
  it('does not settle it, and does not hand the queue to the next entry', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const reasons: string[] = []
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async (a) => void reasons.push(a.reason) })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    v.enqueue({ taskId: 'tsk_2', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: 'run_1', exitCode: PTY_LOST_SIGHT_EXIT_CODE })
    await new Promise((r) => setTimeout(r, 20))
    expect(calls).toEqual([])
    expect(reasons).toEqual([])
    expect(runner.started).toHaveLength(1) // tsk_2 has not been started in tsk_1's place
  })

  // The head is still the head, so the real exit — which arrives through the handle the reconnect
  // re-adopted, under the same runId — settles it the ordinary way.
  it('leaves the head able to settle when the real exit arrives', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: 'run_1', exitCode: PTY_LOST_SIGHT_EXIT_CODE })
    v.onRunExit({ runId: 'run_1', exitCode: 0 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results[0]).toMatchObject({ configId: 'cfg1', name: 'CFG1', status: 'passed', exitCode: 0, outputTail: '출력' })
  })
})

// ── TaskValidator — 여러 check ────────────────────────────────────────────
describe('TaskValidator — 여러 check', () => {
  it('순서대로 돌리고 전부 통과하면 한 번 settle 한다', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['a', 'b'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    expect(runner.started[0].configId).toBe('a')
    v.onRunExit({ runId: 'run_1', exitCode: 0 })
    await vi.waitFor(() => expect(runner.started).toHaveLength(2))
    expect(runner.started[1].configId).toBe('b')
    v.onRunExit({ runId: 'run_2', exitCode: 0 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results.map((r) => [r.configId, r.status])).toEqual([['a', 'passed'], ['b', 'passed']])
  })

  it('첫 실패에서 멈추고 뒤는 not-run 이다', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['a', 'b', 'c'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: 'run_1', exitCode: 2 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(runner.started).toHaveLength(1)
    expect(calls[0].results.map((r) => [r.configId, r.status, r.exitCode])).toEqual([
      ['a', 'failed', 2], ['b', 'not-run', undefined], ['c', 'not-run', undefined]
    ])
    expect(calls[0].results[1].outputTail).toBeUndefined()
  })

  it('첫 timeout 은 그 check 를 한 번 다시 띄운다', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const cannot: string[] = []
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async (a) => void cannot.push(a.reason), timeoutMs: 50 })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['a'] })
    await vi.waitFor(() => expect(runner.stopped).toEqual(['run_1']))
    v.onRunExit({ runId: 'run_1', exitCode: 137 }) // stop 이 만든 exit
    await vi.waitFor(() => expect(runner.started).toHaveLength(2))
    expect(runner.started[1].configId).toBe('a')
    expect(calls).toHaveLength(0)
    expect(cannot).toHaveLength(0)
    v.onRunExit({ runId: 'run_2', exitCode: 0 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results[0].status).toBe('passed')
  })

  it('같은 check 가 두 번 timeout 이면 onCannotRun 이다 — 워커에게 코드 실패로 가지 않는다', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const cannot: string[] = []
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async (a) => void cannot.push(a.reason), timeoutMs: 50 })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['a'] })
    await vi.waitFor(() => expect(runner.stopped).toEqual(['run_1']))
    v.onRunExit({ runId: 'run_1', exitCode: 137 })
    await vi.waitFor(() => expect(runner.stopped).toEqual(['run_1', 'run_2']))
    v.onRunExit({ runId: 'run_2', exitCode: 137 })
    await vi.waitFor(() => expect(cannot).toHaveLength(1))
    expect(cannot[0]).toContain('timed out twice')
    expect(cannot[0]).toContain('A')
    expect(calls).toHaveLength(0)
  })

  // Task K fix round 4 (R3): a check that hangs, for a login or a token the Credentials list kept from it, times out twice.
  // That round is not committed (onCannotRun carries only the reason), so the question it opens is where a person meets it:
  // its words name what the check started without, as a failed result's line does
  it('a check that timed out twice names in its question the variables the Credentials list kept from it', async () => {
    const runner = fakeRunner()
    const start = runner.start
    runner.start = async (a) => {
      const r = await start(a)
      return typeof r === 'object' && 'runId' in r ? { ...r, hiddenEnv: ['NPM_TOKEN', 'KUBECONFIG'] } : r
    }
    const { onSettled } = settledCalls()
    const cannot: string[] = []
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async (a) => void cannot.push(a.reason), timeoutMs: 50 })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['a'] })
    await vi.waitFor(() => expect(runner.stopped).toEqual(['run_1']))
    v.onRunExit({ runId: 'run_1', exitCode: 137 })
    await vi.waitFor(() => expect(runner.stopped).toEqual(['run_1', 'run_2']))
    v.onRunExit({ runId: 'run_2', exitCode: 137 })
    await vi.waitFor(() => expect(cannot).toHaveLength(1))
    expect(cannot[0]).toContain('timed out twice')
    expect(cannot[0]).toContain('NPM_TOKEN, KUBECONFIG')
    // A check the list took nothing from says nothing of it
    const plain = fakeRunner()
    const said: string[] = []
    const w = new TaskValidator({ runner: plain, onSettled, onCannotRun: async (a) => void said.push(a.reason), timeoutMs: 50 })
    w.enqueue({ taskId: 'tsk_2', cwd: 'D:/w2', configIds: ['a'] })
    await vi.waitFor(() => expect(plain.stopped).toEqual(['run_1']))
    w.onRunExit({ runId: 'run_1', exitCode: 137 })
    await vi.waitFor(() => expect(plain.stopped).toEqual(['run_1', 'run_2']))
    w.onRunExit({ runId: 'run_2', exitCode: 137 })
    await vi.waitFor(() => expect(said).toHaveLength(1))
    expect(said[0]).not.toContain('Credentials')
  })

  it('timeout 뒤에는 그 cwd 의 다음 항목이 시작한다', async () => {
    const runner = fakeRunner()
    const { onSettled } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {}, timeoutMs: 50 })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['a'] })
    v.enqueue({ taskId: 'tsk_2', cwd: 'D:/w1', configIds: ['b'] })
    await vi.waitFor(() => expect(runner.stopped).toEqual(['run_1']))
    v.onRunExit({ runId: 'run_1', exitCode: 137 })
    await vi.waitFor(() => expect(runner.stopped).toEqual(['run_1', 'run_2']))
    v.onRunExit({ runId: 'run_2', exitCode: 137 })
    await vi.waitFor(() => expect(runner.started.map((s) => s.taskId)).toEqual(['tsk_1', 'tsk_1', 'tsk_2']))
  })

  it('사용자 정지는 timeout 보다 먼저다', async () => {
    const runner = fakeRunner()
    const { onSettled } = settledCalls()
    const cannot: string[] = []
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async (a) => void cannot.push(a.reason), timeoutMs: 50 })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['a'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.markStopped('run_1')
    v.onRunExit({ runId: 'run_1', exitCode: 1 })
    await vi.waitFor(() => expect(cannot).toHaveLength(1))
    expect(cannot[0]).toContain('stopped')
    expect(runner.started).toHaveLength(1)
  })

  it('기본 타임아웃은 CHECK_TIMEOUT_MS 다', () => {
    expect(CHECK_TIMEOUT_MS).toBe(30 * 60_000)
  })

  // 빈 목록은 "검증할 것이 없다"가 아니라 배선 결함이다 — results: [] 를 onSettled 로 보내면
  // 위쪽 판정([].every(...))이 그것을 통과로 읽는다. onCannotRun 으로 가야 사람이 보는 Gate 가 된다
  it('빈 configIds 는 onCannotRun 으로 간다 — onSettled 로 통과 처리되지 않는다', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const cannot: { taskId: string; reason: string }[] = []
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async (a) => void cannot.push(a) })
    expect(() => v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: [] })).not.toThrow()
    await vi.waitFor(() => expect(cannot).toHaveLength(1))
    expect(cannot[0].taskId).toBe('tsk_1')
    expect(runner.started).toHaveLength(0)
    expect(calls).toHaveLength(0) // 통과로 정산되지 않았다
  })

  // 큐가 막히지 않는지도 확인한다 — 빈 목록 뒤 같은 cwd 의 다음 항목은 정상적으로 돈다
  it('빈 configIds 뒤에도 같은 cwd 의 다음 검증은 시작한다', async () => {
    const runner = fakeRunner()
    const { onSettled } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: [] })
    v.enqueue({ taskId: 'tsk_2', cwd: 'D:/w1', configIds: ['cfg1'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    expect(runner.started[0].taskId).toBe('tsk_2')
  })

  // timedOutOnce 는 configId 로 키를 잡는다 — 같은 id 가 목록에 두 번 있으면 둘째 자리의 *첫*
  // timeout 이 이미 "두 번째"로 읽혀 곧장 onCannotRun 으로 간다. enqueue 에서 중복을 지운다
  it('같은 configId 가 목록에 두 번 있으면 한 번만 돈다', async () => {
    const runner = fakeRunner()
    const { onSettled, calls } = settledCalls()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: 'D:/w1', configIds: ['a', 'a', 'b'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    expect(runner.started[0].configId).toBe('a')
    v.onRunExit({ runId: 'run_1', exitCode: 0 })
    await vi.waitFor(() => expect(runner.started).toHaveLength(2))
    expect(runner.started[1].configId).toBe('b') // 'a' 가 두 번째로 다시 돌지 않았다
    v.onRunExit({ runId: 'run_2', exitCode: 0 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results.map((r) => r.configId)).toEqual(['a', 'b'])
  })
})

// GitHub lifecycle G3a (design §4): a round that reaches github:ci hands its results so far to the Host, settles nothing
// itself, and frees its folder
describe('TaskValidator — github:ci', () => {
  const W = absPath('wl')
  it('hands the passed local results to the Host once, never settles, and frees the folder', async () => {
    const { onSettled, calls } = settledCalls()
    const handed: { taskId: string; cwd: string; done: CheckResult[] }[] = []
    const runner = fakeRunner()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {}, onHandedOff: async (a) => void handed.push(a) })
    v.enqueue({ taskId: 'tsk_l', cwd: W, configIds: ['lint', 'github:ci'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: 'run_1', exitCode: 0 })
    await vi.waitFor(() => expect(handed).toHaveLength(1))
    expect(handed[0]).toMatchObject({ taskId: 'tsk_l', cwd: W, done: [{ configId: 'lint', status: 'passed' }] })
    expect(calls).toEqual([])
    expect(v.holds('tsk_l')).toBe(false)
    // the folder is free: the next round there starts at once
    v.enqueue({ taskId: 'tsk_next', cwd: W, configIds: ['test'] })
    await vi.waitFor(() => expect(runner.started.map((s) => s.taskId)).toEqual(['tsk_l', 'tsk_next']))
  })

  it('a local failure settles the round as today and never reaches the Host', async () => {
    const { onSettled, calls } = settledCalls()
    const handed = vi.fn(async () => {})
    const runner = fakeRunner()
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {}, onHandedOff: handed })
    v.enqueue({ taskId: 'tsk_l', cwd: W, configIds: ['lint', 'github:ci'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: 'run_1', exitCode: 1 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results.map((r) => [r.configId, r.status])).toEqual([['lint', 'failed'], ['github:ci', 'not-run']])
    expect(handed).not.toHaveBeenCalled()
  })

  it('without the Host to hand it to, or when the hand-off fails, it cannot be run', async () => {
    const cannot: string[] = []
    const alone = new TaskValidator({ runner: fakeRunner(), onSettled: async () => {}, onCannotRun: async (a) => void cannot.push(a.reason) })
    alone.enqueue({ taskId: 'tsk_l', cwd: W, configIds: ['github:ci'] })
    await vi.waitFor(() => expect(cannot).toEqual(['GitHub CI is checked by the Astera Host']))
    const failing = new TaskValidator({
      runner: fakeRunner(), onSettled: async () => {}, onCannotRun: async (a) => void cannot.push(a.reason),
      onHandedOff: async () => { throw new Error('the Host refused: 409') }
    })
    failing.enqueue({ taskId: 'tsk_l', cwd: absPath('wl2'), configIds: ['github:ci'] })
    await vi.waitFor(() => expect(cannot).toHaveLength(2))
    expect(cannot[1]).toContain('the Host refused: 409')
    expect(failing.holds('tsk_l')).toBe(false)
  })
})

// Task K: a check of a sandboxed Task that its sandbox cannot be put around is not run outside it, and is not the code's
// fault either (rule E5): the runner says so, and the round settles with that check as one that could not be made, which
// the verdict puts to a person (retry, skip, mark failed). A check that ran outside any sandbox although its workers were
// sandboxed (Claude Code on Windows, the person's Q1) says so in its result.
describe('TaskValidator — the sandbox of a sandboxed Task (Task K)', () => {
  it('a check that cannot be put in the sandbox settles the round as could-not-be-made, the rest not run, nothing started', async () => {
    const { onSettled, calls } = settledCalls()
    const cannot = vi.fn(async () => {})
    const runner: ValidatorRunner = {
      start: async (a) => ({ unavailable: 'the Windows sandbox of account acc1 is not set up', name: a.configId.toUpperCase() }),
      output: () => '',
      stop: () => {}
    }
    const v = new TaskValidator({ runner, onSettled, onCannotRun: cannot })
    v.enqueue({ taskId: 'tsk_1', cwd: absPath('w1'), configIds: ['cfg1', 'cfg2'] })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results).toEqual([
      expect.objectContaining({ configId: 'cfg1', name: 'CFG1', status: 'error', summary: 'the Windows sandbox of account acc1 is not set up' }),
      { configId: 'cfg2', name: 'cfg2', status: 'not-run' }
    ])
    expect(cannot).not.toHaveBeenCalled()
    expect(v.holds('tsk_1')).toBe(false)
  })

  it('a check that ran outside any sandbox for sandboxed workers says so in its result, and the next one only if it did too', async () => {
    const { onSettled, calls } = settledCalls()
    let n = 0
    const runner: ValidatorRunner = {
      start: async (a) => ({ runId: `run_${++n}`, name: a.configId, ...(n === 1 ? { outsideSandbox: true as const } : {}) }),
      output: () => '',
      stop: () => {}
    }
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {} })
    v.enqueue({ taskId: 'tsk_1', cwd: absPath('w1'), configIds: ['cfg1', 'cfg2'] })
    await vi.waitFor(() => expect(n).toBe(1))
    v.onRunExit({ runId: 'run_1', exitCode: 0 })
    await vi.waitFor(() => expect(n).toBe(2))
    v.onRunExit({ runId: 'run_2', exitCode: 1 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results[0]).toMatchObject({ configId: 'cfg1', status: 'passed', outsideSandbox: true })
    expect(calls[0].results[1]).toMatchObject({ configId: 'cfg2', status: 'failed' })
    expect(calls[0].results[1]).not.toHaveProperty('outsideSandbox')
  })
})

// Phase 3 Part 2: a check that runs a configuration with a test report lists the report's failures as its diagnostics
describe('TaskValidator, test reports', () => {
  const failing = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `c${i}`,
      file: 'src/a.test.ts',
      suite: ['math'],
      name: `case ${i}`,
      status: 'failed' as const,
      failure: { message: `expected ${i}\n\ndiff`, file: 'src/a.test.ts', line: 10 + i }
    }))
  const withReport = (): ValidatorRunner & { started: number } => {
    const r = { started: 0 } as ValidatorRunner & { started: number }
    r.start = async (a) => {
      r.started++
      return { runId: `run_${r.started}`, name: a.configId.toUpperCase(), testReport: { format: 'junit-xml', path: 'report.xml' } }
    }
    r.output = () => 'out'
    r.stop = () => {}
    return r
  }

  it('attaches a failed check’s report failures as its diagnostics, at most 20 with the count', async () => {
    const { onSettled, calls } = settledCalls()
    const asked: { cwd: string; sinceMs: number }[] = []
    const runner = withReport()
    const v = new TaskValidator({
      runner,
      onSettled,
      onCannotRun: async () => {},
      readTestReport: async (a) => {
        asked.push({ cwd: a.cwd, sinceMs: a.sinceMs })
        return { outcome: 'failed', report: { cases: failing(25) } }
      }
    })
    v.enqueue({ taskId: 'tsk_1', cwd: absPath('w1'), configIds: ['unit'] })
    await vi.waitFor(() => expect(runner.started).toBe(1))
    v.onRunExit({ runId: 'run_1', exitCode: 1 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    const r = calls[0].results[0]
    expect(r).toMatchObject({ configId: 'unit', status: 'failed', exitCode: 1, diagnosticsTotal: 25 })
    expect(r.diagnostics).toHaveLength(20)
    // Final review I6: the failing test is the finding, so its words ("expected 3 to be 4", then "expected 5 to be 4")
    // never make a still-failing test a new finding; the output tail carries them
    // What it failed with stands beside it, for a person to read
    expect(r.diagnostics?.[0]).toEqual({ file: 'src/a.test.ts', line: 10, message: 'math > case 0', detail: 'expected 0\n\ndiff', severity: 'error' })
    expect(r.tests).toEqual({ passed: 0, failed: 25, skipped: 0 })
    expect(asked[0].cwd).toBe(absPath('w1'))
    expect(Number.isFinite(asked[0].sinceMs)).toBe(true)
  })

  it('attaches nothing from a stale or unreadable report, and keeps the exit code’s status', async () => {
    for (const answer of [{ outcome: 'unknown' as const, stale: true as const, report: { cases: failing(2) } }, { outcome: 'unknown' as const, reason: 'missing' as const }]) {
      const { onSettled, calls } = settledCalls()
      const runner = withReport()
      const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {}, readTestReport: async () => answer })
      v.enqueue({ taskId: 'tsk_1', cwd: absPath('w1'), configIds: ['unit'] })
      await vi.waitFor(() => expect(runner.started).toBe(1))
      v.onRunExit({ runId: 'run_1', exitCode: 1 })
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      expect(calls[0].results[0].status).toBe('failed')
      expect(calls[0].results[0]).not.toHaveProperty('diagnostics')
      expect(calls[0].results[0]).not.toHaveProperty('tests')
    }
  })

  const passing = (n: number, skipped = 0) => [
    ...Array.from({ length: n }, (_, i) => ({ id: `p${i}`, suite: [], name: `ok ${i}`, status: 'passed' as const })),
    ...Array.from({ length: skipped }, (_, i) => ({ id: `s${i}`, suite: [], name: `later ${i}`, status: 'skipped' as const }))
  ]
  /** Two checks: the first passes and its report is `read`; the second fails, with no report to read. */
  const twoChecks = async (read: () => Promise<ReadReport>) => {
    const { onSettled, calls } = settledCalls()
    const runner = withReport()
    let reads = 0
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {}, readTestReport: () => (reads++ === 0 ? read() : Promise.resolve({ outcome: 'unknown', reason: 'missing' })) })
    v.enqueue({ taskId: 'tsk_1', cwd: absPath('w1'), configIds: ['unit', 'e2e'] })
    await vi.waitFor(() => expect(runner.started).toBe(1))
    v.onRunExit({ runId: 'run_1', exitCode: 0 })
    return { v, runner, calls }
  }

  it('says how many tests a check that passed ran, and starts the next check once that is read', async () => {
    let answer: (r: ReadReport) => void = () => {}
    const { v, runner, calls } = await twoChecks(() => new Promise((r) => (answer = r)))
    // The same run's exit again meanwhile is nobody's: neither this check's nor the next one's
    v.onRunExit({ runId: 'run_1', exitCode: 1 })
    await new Promise((r) => setTimeout(r, 5))
    expect(runner.started).toBe(1)
    expect(v.holds('tsk_1')).toBe(true)
    answer({ outcome: 'passed', report: { cases: passing(12, 1) } })
    await vi.waitFor(() => expect(runner.started).toBe(2))
    v.onRunExit({ runId: 'run_2', exitCode: 1 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results[0]).toMatchObject({ configId: 'unit', status: 'passed', tests: { passed: 12, failed: 0, skipped: 1 } })
    expect(calls[0].results[1]).toMatchObject({ configId: 'e2e', status: 'failed' })
    expect(calls[0].results[1]).not.toHaveProperty('tests')
  })

  it('gives no count of a report cut at its end, and goes on after one it cannot read', async () => {
    for (const read of [async (): Promise<ReadReport> => ({ outcome: 'passed', report: { cases: passing(3), truncated: true } }), async (): Promise<ReadReport> => Promise.reject(new Error('gone'))]) {
      const { v, runner, calls } = await twoChecks(read)
      await vi.waitFor(() => expect(runner.started).toBe(2))
      v.onRunExit({ runId: 'run_2', exitCode: 0 })
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      expect(calls[0].results[0].status).toBe('passed')
      expect(calls[0].results[0]).not.toHaveProperty('tests')
    }
  })

  it('keeps the start of what a test failed with: 400 characters, no colour codes, no half of a letter', async () => {
    const { onSettled, calls } = settledCalls()
    const runner = withReport()
    const esc = String.fromCharCode(27)
    const words = [`${esc}[31m${'a'.repeat(399)}${String.fromCodePoint(0x1f600)} and more${esc}[0m`, '  \n ']
    const cases = words.map((message, i) => ({ id: `c${i}`, suite: [], name: `case ${i}`, status: 'errored' as const, failure: { message } }))
    const v = new TaskValidator({ runner, onSettled, onCannotRun: async () => {}, readTestReport: async () => ({ outcome: 'failed', report: { cases } }) })
    v.enqueue({ taskId: 'tsk_1', cwd: absPath('w1'), configIds: ['unit'] })
    await vi.waitFor(() => expect(runner.started).toBe(1))
    v.onRunExit({ runId: 'run_1', exitCode: 1 })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].results[0].diagnostics).toEqual([
      { message: 'case 0', detail: `${'a'.repeat(399)}…`, severity: 'error' },
      { message: 'case 1', severity: 'error' }
    ])
    expect(calls[0].results[0].tests).toEqual({ passed: 0, failed: 2, skipped: 0 })
  })
})
