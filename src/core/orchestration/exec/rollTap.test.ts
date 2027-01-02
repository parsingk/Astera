import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { OrchRollTap, EXIT_DEFER_MS, ExitsBeforeTap, EXITS_BEFORE_TAP_MAX } from './rollTap'
import type { OrchServerDeps } from '../command'
import type { RollStateEvent } from '../../types'
import type { git } from '../../worktrees/git'
import { buildCheckpoint } from '../checkpoint'
import {
  attachCoordinator,
  recordExternalCoordinator,
  createJob,
  startJobRun,
  createTask,
  openDispatch,
  emptyState,
  type OrchState
} from '../state'

/** 예전의 createRun 한 번 — 이제 계획을 만들고 그 1회차를 시작하는 두 걸음이다. */
const seedRun = (over: Parameters<typeof createJob>[1], now: string) => {
  const planned = unwrap<{ id: string }>(createJob(emptyState(), over, now) as never)
  return unwrap<{ id: string }>(startJobRun(planned.state, planned.value.id, now) as never)
}


const NOW = '2026-08-25T00:00:00.000Z'

const unwrap = <T>(r: { ok: boolean } & Record<string, unknown>): { state: OrchState; value: T } => {
  if (!r.ok) throw new Error(`expected ok, got ${String(r.error)}`)
  return { state: r.state as OrchState, value: r.value as T }
}

/** run + task + 열린 Dispatch(sessionId 'sess1', accountId 'acc1') */
const seed = (): { s: OrchState; taskId: string; dispatchId: string } => {
  const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
  const t = unwrap<{ id: string }>(
    createTask(run.state, { runId: run.value.id, title: 't', spec: 'do it', deps: [] }, NOW) as never
  )
  const d = unwrap<{ id: string }>(
    openDispatch(
      t.state,
      {
        taskId: t.value.id,
        provider: 'claude',
        accountId: 'acc1',
        sessionId: 'sess1',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/x.md'
      },
      NOW
    ) as never
  )
  return { s: d.state, taskId: t.value.id, dispatchId: d.value.id }
}

/** run + 두 Task + 두 열린 Dispatch: dispatch1(sessionId 'sess1'), dispatch2(sessionId 'sess2').
 *  rekeyDispatch 의 "대상 세션 id 가 이미 다른 열린 Dispatch 의 것" 거절 경로를 만드는 데 쓴다. */
const seedTwoOpen = (): { s: OrchState; dispatchId: string } => {
  const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
  const t1 = unwrap<{ id: string }>(
    createTask(run.state, { runId: run.value.id, title: 't1', spec: 'do it', deps: [] }, NOW) as never
  )
  const d1 = unwrap<{ id: string }>(
    openDispatch(
      t1.state,
      {
        taskId: t1.value.id,
        provider: 'claude',
        accountId: 'acc1',
        sessionId: 'sess1',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/x.md'
      },
      NOW
    ) as never
  )
  const t2 = unwrap<{ id: string }>(
    createTask(d1.state, { runId: run.value.id, title: 't2', spec: 'do it too', deps: [] }, NOW) as never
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
  return { s: d2.state, dispatchId: d1.value.id }
}

const makeDeps = (initial: OrchState): OrchServerDeps & { state: () => OrchState } => {
  const box = { state: initial }
  return {
    state: () => box.state,
    getState: () => box.state,
    setState: async (next: OrchState) => {
      box.state = next
    },
    startWorker: async () => ({ sessionId: 'x', cwd: 'D:/p', specPath: 'D:/p/s.md' }),
    releaseWorker: async () => {},
    listAccounts: () => [{ id: 'acc1', label: '계정1', provider: 'claude' }],
    readWorker: async () => '',
    now: () => NOW
  } as OrchServerDeps & { state: () => OrchState }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('OrchRollTap', () => {
  it('exit 는 곧바로 처리하지 않는다 — EXIT_DEFER_MS 전에는 Dispatch 가 열린 채다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    new OrchRollTap(deps).onExit({ sessionId: 'sess1', exitCode: 1 })
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS - 1)
    expect(deps.state().dispatches.find((d) => d.id === dispatchId)?.endedAt).toBeUndefined()
  })

  it('롤이 오지 않으면 EXIT_DEFER_MS 뒤에 Dispatch 를 닫는다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    new OrchRollTap(deps).onExit({ sessionId: 'sess1', exitCode: 1 })
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    const d = deps.state().dispatches.find((x) => x.id === dispatchId)
    expect(d?.endedAt).toBeDefined()
    expect(d?.workerState).toBe('failed')
  })

  it('창 안에 롤이 오면 Dispatch 를 닫지 않고 새 세션으로 옮긴다', async () => {
    const { s, dispatchId, taskId } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps)
    tap.onExit({ sessionId: 'sess1', exitCode: 1 })
    await tap.onRolled('sess1', { id: 'sess2', accountId: 'acc2' })
    // 창을 넉넉히 넘겨도 닫히지 않아야 한다 — 취소됐기 때문이다
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS * 2)
    const d = deps.state().dispatches.find((x) => x.id === dispatchId)
    expect(d?.endedAt).toBeUndefined()
    expect(d?.sessionId).toBe('sess2')
    expect(d?.accountId).toBe('acc2')
    // 실패로 세지 않는다
    expect(deps.state().tasks.find((t) => t.id === taskId)?.consecutiveFailures).toBe(0)
  })

  it('exit 가 롤보다 늦게 도착해도 닫지 않는다 — 키가 이미 옮겨졌기 때문이다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps)
    await tap.onRolled('sess1', { id: 'sess2', accountId: 'acc2' })
    tap.onExit({ sessionId: 'sess1', exitCode: 1 }) // 죽은 옛 id 로 도착
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(deps.state().dispatches.find((x) => x.id === dispatchId)?.endedAt).toBeUndefined()
  })

  it('워커가 아닌 세션의 롤은 아무 상태도 바꾸지 않는다', async () => {
    const { s } = seed()
    const deps = makeDeps(s)
    await new OrchRollTap(deps).onRolled('other-session', { id: 'sess9', accountId: 'acc2' })
    expect(deps.state()).toBe(s)
  })

  it('같은 세션의 두 번째 exit 는 무시한다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps)
    tap.onExit({ sessionId: 'sess1', exitCode: 1 })
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS / 2)
    tap.onExit({ sessionId: 'sess1', exitCode: 137 }) // 두 번째 — 창을 다시 늘리면 안 된다
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS / 2)
    expect(deps.state().dispatches.find((x) => x.id === dispatchId)?.endedAt).toBeDefined()
  })

  it('dispose 는 미뤄 둔 exit 를 버린다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps)
    tap.onExit({ sessionId: 'sess1', exitCode: 1 })
    tap.dispose()
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS * 2)
    expect(deps.state().dispatches.find((x) => x.id === dispatchId)?.endedAt).toBeUndefined()
  })

  it('rekey 뒤에도 새 세션의 exit 는 평범한 종료 경로로 Dispatch 를 닫는다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps)
    const rekeyed = await tap.onRolled('sess1', { id: 'sess2', accountId: 'acc2' })
    expect(rekeyed?.id).toBe(dispatchId)
    // 새 세션(sess2)이 나중에 정말로 죽는다 — rekey 가 이 평범한 종료 경로를 망가뜨리지 않아야 한다
    tap.onExit({ sessionId: 'sess2', exitCode: 1 })
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    const d = deps.state().dispatches.find((x) => x.id === dispatchId)
    expect(d?.endedAt).toBeDefined()
    expect(d?.workerState).toBe('failed')
  })

  it('한 창 안에 두 번 롤이 와도 마지막 세션에서 열린 채로 남는다', async () => {
    const { s, dispatchId, taskId } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps)
    tap.onExit({ sessionId: 'sess1', exitCode: 1 }) // 타이머 대기 중
    await tap.onRolled('sess1', { id: 'sess2', accountId: 'acc2' })
    await tap.onRolled('sess2', { id: 'sess3', accountId: 'acc3' })
    // 창을 넉넉히 넘겨도 어느 쪽으로도 닫히지 않아야 한다
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS * 2)
    const d = deps.state().dispatches.find((x) => x.id === dispatchId)
    expect(d?.sessionId).toBe('sess3')
    expect(d?.endedAt).toBeUndefined()
    // 실패로 세지 않는다 — 계정만 두 번 갈렸을 뿐이다
    expect(deps.state().tasks.find((t) => t.id === taskId)?.consecutiveFailures).toBe(0)
  })

  it('rekey 가 거절되면(대상 세션을 다른 열린 Dispatch 가 이미 쓰고 있다) 미뤄 둔 exit 가 무장된 채로 남는다', async () => {
    const { s, dispatchId } = seedTwoOpen()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps)
    tap.onExit({ sessionId: 'sess1', exitCode: 1 })
    // sess2 는 이미 dispatch2 가 쓰고 있으므로 rekeyDispatch 가 거절한다
    const rekeyed = await tap.onRolled('sess1', { id: 'sess2', accountId: 'acc2' })
    expect(rekeyed).toBeNull()
    // 거절됐다고 곧바로 닫히지도 않는다 — 창이 아직 안 끝났다
    expect(deps.state().dispatches.find((x) => x.id === dispatchId)?.endedAt).toBeUndefined()
    // 창이 끝나면 미뤄 둔 exit 가 살아서 Dispatch 를 닫아 준다 — 거절이 유일한 닫는 길을 버리지 않았다
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    const d = deps.state().dispatches.find((x) => x.id === dispatchId)
    expect(d?.endedAt).toBeDefined()
    expect(d?.workerState).toBe('failed')
  })

  it('oldSessionId 와 newSessionId 가 같아도(계정만 바뀌는 롤) 자기 자신과 충돌한다고 거절하지 않는다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps)
    const rekeyed = await tap.onRolled('sess1', { id: 'sess1', accountId: 'acc2' })
    expect(rekeyed).not.toBeNull()
    expect(rekeyed?.id).toBe(dispatchId)
    const d = deps.state().dispatches.find((x) => x.id === dispatchId)
    expect(d?.sessionId).toBe('sess1')
    expect(d?.accountId).toBe('acc2')
  })
})

// fix round 2 — 이 describe 가 막는 사고: 스냅샷을 롤 상태 게시마다 남기면 기준점이 정지 시점에서
// 재개 직전으로 밀리고, 그러면 브리핑이 "네가 멈춘 뒤로 워크트리는 바뀌지 않았다" 를 **확인하지
// 않은 채** 사실로 단정한다. 한 번의 정지에 한 번만 남아야 한다.

/** 그 순간의 HEAD 를 돌려주는 git 이중체. 값을 테스트가 정하므로 실제 저장소가 필요 없다 —
 *  gitSummary.test.ts 의 fakeGit 과 같은 관례다(호출 목록도 함께 남긴다). */
function fakeGit(heads: string[]): { git: typeof git; calls: number } {
  const box = { calls: 0 }
  const fn = (async () => {
    const stdout = heads[Math.min(box.calls, heads.length - 1)]
    box.calls++
    return { ok: true, stdout, stderr: '' }
  }) as unknown as typeof git
  return {
    git: fn,
    get calls() {
      return box.calls
    }
  }
}

const rollState = (e: Partial<RollStateEvent> & { sessionId: string }): RollStateEvent => ({
  state: 'waiting',
  ...e
})

const snapshotOf = (deps: { state: () => OrchState }, dispatchId: string) =>
  deps.state().dispatches.find((d) => d.id === dispatchId)?.stopSnapshot

describe('OrchRollTap 정지 스냅샷', () => {
  it("'waiting' 은 HEAD·정지 사유·리셋 시각을 남긴다", async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['head-at-limit'])
    new OrchRollTap(deps, { git: g.git }).onRollState(
      rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: '2026-08-25T03:00:00.000Z' })
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshotOf(deps, dispatchId)).toEqual({
      headCommit: 'head-at-limit',
      reason: 'waiting',
      resetsAt: '2026-08-25T03:00:00.000Z'
    })
  })

  it("같은 정지의 kill 앞 'switching' 은 앞선 'waiting' 을 덮어쓰지 않는다", async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    // 두 번째 호출이 있었다면 HEAD 는 'head-now' 가 됐을 것이다 — 그 값이 나오면 덮어썼다는 뜻이다
    const g = fakeGit(['head-at-limit', 'head-now'])
    const tap = new OrchRollTap(deps, { git: g.git })
    tap.onRollState(
      rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: '2026-08-25T03:00:00.000Z' })
    )
    await vi.advanceTimersByTimeAsync(0)
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'switching', accountLabel: 'B' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshotOf(deps, dispatchId)).toEqual({
      headCommit: 'head-at-limit',
      reason: 'waiting',
      resetsAt: '2026-08-25T03:00:00.000Z'
    })
    expect(g.calls).toBe(1) // git 을 두 번 읽지도 않는다
  })

  it("respawn 뒤의 reattach 'switching' 은 스냅샷을 남기지 않는다", async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['head-now'])
    new OrchRollTap(deps, { git: g.git }).onRollState(
      rollState({ sessionId: 'sess1', state: 'switching', accountLabel: 'B', reattach: true })
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshotOf(deps, dispatchId)).toBeUndefined()
    expect(g.calls).toBe(0)
  })

  it('롤 뒤 새 세션 id 로 오는 게시도 같은 에피소드로 본다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['head-at-limit', 'head-now'])
    const tap = new OrchRollTap(deps, { git: g.git })
    // 계정을 바꾸는 롤의 실제 순서: switching(옛 id) → rolled → switching(reattach, 새 id) → none
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'switching', accountLabel: 'B' }))
    await vi.advanceTimersByTimeAsync(0)
    await tap.onRolled('sess1', { id: 'sess2', accountId: 'acc2' })
    tap.onRollState(
      rollState({ sessionId: 'sess2', state: 'switching', accountLabel: 'B', reattach: true })
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshotOf(deps, dispatchId)).toEqual({ headCommit: 'head-at-limit', reason: 'switching' })
    expect(g.calls).toBe(1)
  })

  it("에피소드가 'none' 으로 끝난 뒤의 다음 정지는 새로 남긴다", async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['first-stop', 'second-stop'])
    const tap = new OrchRollTap(deps, { git: g.git })
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting' }))
    await vi.advanceTimersByTimeAsync(0)
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'none' })) // 재개가 실제로 이뤄졌다
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting' })) // 다음 한도
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshotOf(deps, dispatchId)?.headCommit).toBe('second-stop')
    expect(g.calls).toBe(2)
  })

  // follow-up round — Fix B: 'stalled' 는 회복 시도가 실패했다는 판정이고 **뒤에 'none' 이 오지
  // 않는다**(게시하고 곧바로 return 한다). 그것을 끝으로 세지 않으면 표시가 영구히 남아 그 세션의
  // 다음 정지가 전부 건너뛰어지고, Checkpoint 는 몇 시간 전 기준점을 계속 재사용한다.
  it("'stalled' 로 끝난 에피소드 뒤의 다음 정지는 새로 남긴다", async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['first-stop', 'second-stop'])
    const tap = new OrchRollTap(deps, { git: g.git })
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting' }))
    await vi.advanceTimersByTimeAsync(0)
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'nudged' })) // 재개 프롬프트를 보낸다
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'stalled' })) // 듣지 않았다 — 'none' 은 오지 않는다
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting' })) // 다음 한도
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshotOf(deps, dispatchId)?.headCommit).toBe('second-stop')
    expect(g.calls).toBe(2)
  })

  it('워커가 아닌 세션의 정지는 상태를 바꾸지 않는다', async () => {
    const { s } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['x'])
    new OrchRollTap(deps, { git: g.git }).onRollState(
      rollState({ sessionId: 'plain-tab-session', state: 'waiting' })
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(deps.state()).toBe(s)
    expect(g.calls).toBe(0)
  })

  // 사용량으로만 판단한 한도(manual)는 아무것도 재개하지 않는다 — 정지로 적으면 그 항목을 닫을 재개가
  // 영영 오지 않아, 워커가 다시 일한 뒤에도 `runs wait` 가 limited 로 끝난다(limitedUntil). 적지 않는다.
  it('사용량으로만 판단한 한도는 정지로 적지 않는다 — 닫을 재개가 오지 않는다', async () => {
    const { s } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['x'])
    new OrchRollTap(deps, { git: g.git }).onRollState(
      rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: '2026-08-25T03:00:00.000Z', manual: true })
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(deps.state()).toBe(s)
    expect(g.calls).toBe(0)
  })

  it('기록한 리셋 시각이 Checkpoint 까지 도달한다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['head-at-limit'])
    new OrchRollTap(deps, { git: g.git }).onRollState(
      rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: '2026-08-25T03:00:00.000Z' })
    )
    await vi.advanceTimersByTimeAsync(0)
    const c = buildCheckpoint(deps.state(), { dispatchId, git: null, now: NOW })
    expect(c?.stop).toEqual({ reason: 'waiting', resetsAt: '2026-08-25T03:00:00.000Z' })
  })

  it('워크트리가 움직였는지를 정지 시점 HEAD 로 판정한다 — respawn 시점이 아니라', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['head-at-limit', 'head-at-respawn'])
    const tap = new OrchRollTap(deps, { git: g.git })
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting' }))
    await vi.advanceTimersByTimeAsync(0)
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'switching', accountLabel: 'B' }))
    await vi.advanceTimersByTimeAsync(0)
    // 재개 직전에 읽은 HEAD 는 respawn 시점의 것과 같다 — 정지 시점 값이 살아 있어야만 "움직였다"가 나온다
    const c = buildCheckpoint(deps.state(), {
      dispatchId,
      git: { branch: 'main', head: 'head-at-respawn', changed: [], diffstat: null },
      now: NOW
    })
    expect(c?.worktreeMoved).toBe(true)
  })
})

// task 2 — 재개의 두 경로: 계정을 유지하는 'nudged' 와 계정이 바뀌는 rekey. 둘 다 정지가 기록돼
// 있을 때만 이력의 마지막 항목을 닫는다(recordResume 자신의 no-op 규칙). 'nudged' 쪽은 추가로
// `stopped` 판별자가 필요하다 — 이미 닫힌 정지의 복원된 대기가 정지를 남기지 않은 채 그 이벤트를
// 보낸다(2026-10-19 까지는 idle stall nudge·reset anchor 도 그랬다).

const resumesOf = (deps: { state: () => OrchState }, dispatchId: string) =>
  deps.state().dispatches.find((d) => d.id === dispatchId)?.resumes

describe('OrchRollTap 재개 기록', () => {
  it("'nudged' 는 제자리 재개다 — 이력의 마지막 항목이 같은 계정으로 닫힌다", async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['head-at-limit'])
    const tap = new OrchRollTap(deps, { git: g.git })
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting' }))
    await vi.advanceTimersByTimeAsync(0)
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'nudged' }))
    await vi.advanceTimersByTimeAsync(0)
    const resumes = resumesOf(deps, dispatchId)
    expect(resumes).toHaveLength(1)
    expect(resumes?.[0].resumedAt).toBe(NOW)
    expect(resumes?.[0].toAccountId).toBe('acc1')
  })

  it('rekey 성공 뒤 새 계정으로 재개가 기록된다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['head-at-limit'])
    const tap = new OrchRollTap(deps, { git: g.git })
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting' }))
    await vi.advanceTimersByTimeAsync(0)
    const rekeyed = await tap.onRolled('sess1', { id: 'sess2', accountId: 'acc2' })
    expect(rekeyed?.id).toBe(dispatchId)
    const resumes = resumesOf(deps, dispatchId)
    expect(resumes).toHaveLength(1)
    expect(resumes?.[0].resumedAt).toBe(NOW)
    expect(resumes?.[0].toAccountId).toBe('acc2')
  })

  // Audit OR-7: a session closed while it waited at its limit kept its stop mark for the tap's whole life.
  it('a session that ends while stopped does not keep its stop mark', async () => {
    const { s } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps, { git: fakeGit(['head-at-limit']).git })
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting' }))
    await vi.advanceTimersByTimeAsync(0)
    expect((tap as unknown as { stopped: Set<string> }).stopped.has('sess1')).toBe(true)
    tap.onExit({ sessionId: 'sess1', exitCode: 1 })
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS + 1)
    expect((tap as unknown as { stopped: Set<string> }).stopped.size).toBe(0)
  })
  it("정지 기록이 없으면 'nudged' 는 아무것도 만들지 않는다", async () => {
    const { s } = seed()
    const deps = makeDeps(s)
    new OrchRollTap(deps).onRollState(rollState({ sessionId: 'sess1', state: 'nudged' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(deps.state()).toBe(s)
  })

  // 이 테스트가 판별자(stopped)를 고정한다 — 'nudged' 를 stopped 검사 없이 무조건 재개로 기록하면
  // 이 테스트는 깨진다(레포에서 직접 확인함: 표식 검사를 지우고 이 파일을 돌리면 아래
  // resumedAt 이 정의돼 실패한다).
  it("'nudged' 가 정지 표식 없이 오면 이력의 열린 항목을 건드리지 않는다", async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['head-at-limit'])
    const tap = new OrchRollTap(deps, { git: g.git })
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting' })) // 정지 기록 + 표식
    await vi.advanceTimersByTimeAsync(0)
    // 회복이 듣지 않았다는 판정 — 표식만 지운다, 이력의 항목은 열린 채 남는다(recordStopSnapshot 의
    // "'stalled' 로 끝난 에피소드" 규칙과 같다)
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'stalled' }))
    // 표식이 없는 'nudged' — 이 정지와 무관한 것으로 보고 이력을 지어내지 않는다
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'nudged' }))
    await vi.advanceTimersByTimeAsync(0)
    const resumes = resumesOf(deps, dispatchId)
    expect(resumes).toHaveLength(1)
    expect(resumes?.[0].resumedAt).toBeUndefined()
  })

  // S6 final review I1: a restored wait (the Host's takeover, or a new app instance) publishes
  // 'waiting' with reattach to a tap that never saw the stop. The in-place resume that follows must
  // still close the stop the first owner recorded, or `runs wait` reads it as live forever.
  it("a restored 'waiting' (reattach) lets the later 'nudged' close the stop already on record, adding none", async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    // The first owner records the stop, then goes away.
    const first = new OrchRollTap(deps, { git: fakeGit(['head-at-limit']).git })
    first.onRollState(rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: '2026-08-25T03:00:00.000Z' }))
    await vi.advanceTimersByTimeAsync(0)
    first.dispose()
    expect(resumesOf(deps, dispatchId)).toHaveLength(1)
    // The new owner's tap starts empty and hears the restored wait, then the in-place resume.
    const next = new OrchRollTap(deps, { git: fakeGit(['head-later']).git })
    next.onRollState(
      rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: '2026-08-25T03:00:00.000Z', reattach: true })
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(resumesOf(deps, dispatchId)).toHaveLength(1)
    next.onRollState(rollState({ sessionId: 'sess1', state: 'nudged' }))
    await vi.advanceTimersByTimeAsync(0)
    const resumes = resumesOf(deps, dispatchId)
    expect(resumes).toHaveLength(1)
    expect(resumes?.[0].resumedAt).toBe(NOW)
    expect(resumes?.[0].toAccountId).toBe('acc1')
  })

  it("a restored 'waiting' with no open stop on record does not make the later 'nudged' a resume", async () => {
    const { s } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps)
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting', reattach: true }))
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'nudged' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(deps.state()).toBe(s)
  })
})

// final round — C1: HEAD 읽기는 프로세스를 띄우는 일(Windows 에서 20~60ms)이고, 롤이 'switching'
// 게시와 session:rolled 사이에 갖는 유일한 await 는 원본과 목적지가 같으면 곧바로 돌아오는 전사
// 복사다. 그래서 재키잉이 먼저 커밋되고, git 을 기다린 뒤 **옛 세션 id** 로 Dispatch 를 찾던 동안은
// 이력도 스냅샷도 남지 않았다(계정 전환에서 대개, 같은 계정 respawn 에서는 항상).

/** 테스트가 풀어 줄 때까지 답하지 않는 git 이중체. fakeGit 과 같은 관례지만, 이것으로만 만들 수 있는
 *  순서가 있다: 재키잉이 git 보다 먼저 커밋되는 순서. */
function gatedGit(head: string): { git: typeof git; release: () => void } {
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const fn = (async () => {
    await gate
    return { ok: true, stdout: head, stderr: '' }
  }) as unknown as typeof git
  return { git: fn, release: () => release() }
}

describe('OrchRollTap 정지 기록과 재키잉의 경합', () => {
  it('재키잉이 git 보다 먼저 커밋돼도 이력과 스냅샷이 남고, 재개가 그 항목을 닫는다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = gatedGit('head-at-limit')
    const tap = new OrchRollTap(deps, { git: g.git })
    // 계정 전환의 실제 순서: switching(옛 id) → 전사 복사(no-op) → kill·spawn → 재키잉 → rolled
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'switching', accountLabel: 'B' }))
    await vi.advanceTimersByTimeAsync(0) // git 은 아직 잠겨 있다
    await tap.onRolled('sess1', { id: 'sess2', accountId: 'acc2' })
    const rekeyed = deps.state().dispatches.find((d) => d.id === dispatchId)
    expect(rekeyed?.sessionId).toBe('sess2') // 재키잉이 이겼다 — 옛 id 로는 이제 찾지 못한다
    // 그래도 항목은 정지 시점의 계정으로 열렸고, 뒤이은 재개가 그것을 닫았다
    expect(rekeyed?.resumes).toEqual([
      {
        stoppedAt: NOW,
        reason: 'switching',
        fromAccountId: 'acc1',
        resumedAt: NOW,
        toAccountId: 'acc2'
      }
    ])
    // 스냅샷의 정지 사유도 남았다 — 재개 브리핑의 "왜 여기 있는가" 가 이것을 읽는다
    expect(rekeyed?.stopSnapshot).toEqual({ headCommit: null, reason: 'switching' })
    // 늦게 답한 git 은 비워 둔 칸만 메운다 — 이력은 건드리지 않는다
    g.release()
    await vi.advanceTimersByTimeAsync(0)
    const after = deps.state().dispatches.find((d) => d.id === dispatchId)
    expect(after?.stopSnapshot).toEqual({ headCommit: 'head-at-limit', reason: 'switching' })
    expect(after?.resumes).toHaveLength(1)
    expect(after?.resumes?.[0].resumedAt).toBe(NOW)
  })

  it('리셋 시각도 재키잉보다 먼저 커밋된다 — 대기 뒤 계정을 바꾸는 갈래', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = gatedGit('head-at-limit')
    const tap = new OrchRollTap(deps, { git: g.git })
    tap.onRollState(
      rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: '2026-08-25T03:00:00.000Z' })
    )
    await vi.advanceTimersByTimeAsync(0)
    await tap.onRolled('sess1', { id: 'sess2', accountId: 'acc2' })
    const d = deps.state().dispatches.find((x) => x.id === dispatchId)
    expect(d?.resumes?.[0].resetsAt).toBe('2026-08-25T03:00:00.000Z')
    expect(d?.stopSnapshot?.resetsAt).toBe('2026-08-25T03:00:00.000Z')
    g.release()
  })
})

// final round — I2: 정지 표시는 'none'/'stalled' 로만 지워졌고, 롤 뒤 auto-prompt 의 'none' 은
// 150ms Enter 창 안에 다른 게시가 끼면 건너뛰어진다(전사 재생이 옛 한도 문구를 되울리는 것이 그
// 갈래다). 그러면 표시가 새 세션에 남아 그 뒤의 정지가 전부 건너뛰어졌다.

describe('OrchRollTap 정지 표시의 수명', () => {
  it("롤 뒤 'none' 이 오지 않아도 다음 정지는 기록된다", async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['first-stop', 'second-stop'])
    const tap = new OrchRollTap(deps, { git: g.git })
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'switching', accountLabel: 'B' }))
    await vi.advanceTimersByTimeAsync(0)
    await tap.onRolled('sess1', { id: 'sess2', accountId: 'acc2' })
    tap.onRollState(
      rollState({ sessionId: 'sess2', state: 'switching', accountLabel: 'B', reattach: true })
    )
    // 'none' 은 오지 않는다 — Enter 창 안에 다른 게시가 끼어 건너뛰어졌다. 그리고 새 계정에서
    // 진짜 한도에 걸린다
    tap.onRollState(
      rollState({ sessionId: 'sess2', state: 'waiting', nextRetryAt: '2026-08-25T05:00:00.000Z' })
    )
    await vi.advanceTimersByTimeAsync(0)
    const resumes = resumesOf(deps, dispatchId)
    expect(resumes).toHaveLength(2)
    expect(resumes?.[0].resumedAt).toBe(NOW) // 첫 정지는 롤로 닫혔다
    expect(resumes?.[1]).toEqual({
      stoppedAt: NOW,
      reason: 'waiting',
      resetsAt: '2026-08-25T05:00:00.000Z',
      fromAccountId: 'acc2'
    })
    // 리셋 시각이 스냅샷까지 갱신됐다 — 브리핑이 옛 에피소드의 시각을 재사용하지 않는다
    expect(snapshotOf(deps, dispatchId)).toEqual({
      headCommit: 'second-stop',
      reason: 'waiting',
      resetsAt: '2026-08-25T05:00:00.000Z'
    })
    expect(g.calls).toBe(2)
  })

  it('한 에피소드 안의 두 번째 게시는 여전히 한 번만 기록된다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['head-at-limit', 'head-now'])
    const tap = new OrchRollTap(deps, { git: g.git })
    // 리셋을 기다리다가 계정을 바꾸게 된 정지 — 한 에피소드가 'waiting' 뒤에 'switching' 을 낸다
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting' }))
    await vi.advanceTimersByTimeAsync(0)
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'switching', accountLabel: 'B' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(resumesOf(deps, dispatchId)).toHaveLength(1)
    expect(g.calls).toBe(1)
  })

  it('한 에피소드 안의 두 번째 waiting 게시는 이미 있는 항목의 리셋 시각을 갱신한다', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const g = fakeGit(['head-at-limit'])
    const tap = new OrchRollTap(deps, { git: g.git })
    tap.onRollState(
      rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: '2026-08-25T03:00:00.000Z' })
    )
    await vi.advanceTimersByTimeAsync(0)
    // 중단된 롤의 재시도 루프가 다음 회차의 새 리셋 시각으로 같은 에피소드에 다시 'waiting' 을 낸다
    tap.onRollState(
      rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: '2026-08-25T03:15:00.000Z' })
    )
    await vi.advanceTimersByTimeAsync(0)
    const resumes = resumesOf(deps, dispatchId)
    expect(resumes).toHaveLength(1) // 새 항목을 쌓지 않는다 — 에피소드는 여전히 하나다
    expect(resumes?.[0].resetsAt).toBe('2026-08-25T03:15:00.000Z') // 두 번째 시각으로 갱신됐다
    expect(resumes?.[0].resumedAt).toBeUndefined() // 재개 횟수는 그대로다 — 아직 기다리는 중이다
    expect(snapshotOf(deps, dispatchId)?.resetsAt).toBe('2026-08-25T03:15:00.000Z')
    expect(g.calls).toBe(1) // 리셋 시각 갱신은 HEAD 를 다시 읽지 않는다
  })

  it('keeps on the stop whether its time is a reset or only the next try, through a later one', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps, { git: fakeGit(['head-at-limit']).git })
    const wait = async (over: Partial<RollStateEvent>): Promise<boolean | undefined> => {
      tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: '2026-08-25T03:00:00.000Z', ...over }))
      await vi.advanceTimersByTimeAsync(0)
      return resumesOf(deps, dispatchId)?.[0].retryOnly
    }
    expect(await wait({ retryOnly: true })).toBe(true)
    expect(await wait({})).toBeUndefined()
    expect(resumesOf(deps, dispatchId)?.[0]).not.toHaveProperty('retryOnly')
    expect(await wait({ retryOnly: true })).toBe(true)
  })
})

// Review of Task 12, I2: the app's startup sweep sends pty-attach, so the Host leaves the adopted
// sessions' exits to the app, before bootOrch has built the tap. An exit in that gap used to be dropped.
describe('ExitsBeforeTap', () => {
  it('hands a worker exit that came before the tap to the tap once it exists, which closes the Dispatch', async () => {
    const { s, dispatchId } = seed()
    const deps = makeDeps(s)
    const before = new ExitsBeforeTap()
    expect(before.hold({ sessionId: 'sess1', exitCode: 1 })).toBe('queued')
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS * 2)
    expect(deps.state().dispatches.find((d) => d.id === dispatchId)?.endedAt).toBeUndefined()
    expect(before.drainInto(new OrchRollTap(deps))).toBe(1)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    const d = deps.state().dispatches.find((x) => x.id === dispatchId)
    expect(d?.endedAt).toBeDefined()
    expect(d?.workerState).toBe('failed')
  })

  it('is bounded, and drained once: after that an exit with no tap is a quit and is dropped', () => {
    const before = new ExitsBeforeTap()
    for (let i = 0; i < EXITS_BEFORE_TAP_MAX; i++) expect(before.hold({ sessionId: `s${i}`, exitCode: 0 })).toBe('queued')
    expect(before.hold({ sessionId: 'one-too-many', exitCode: 0 })).toBe('full')
    const heard: string[] = []
    const tap = { onExit: (e: { sessionId: string }) => heard.push(e.sessionId) }
    expect(before.drainInto(tap)).toBe(EXITS_BEFORE_TAP_MAX)
    expect(heard).toHaveLength(EXITS_BEFORE_TAP_MAX)
    expect(before.hold({ sessionId: 'after', exitCode: 0 })).toBe('closed')
    expect(before.drainInto(tap)).toBe(0)
    expect(heard).toHaveLength(EXITS_BEFORE_TAP_MAX)
  })
})

describe('a roll that respawns a coordinator (S6 R14, a pre-existing defect)', () => {
  it('moves the Run’s coordinator slot to the new session, so its exit does not detach it', async () => {
    const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const attached = unwrap<{ id: string }>(attachCoordinator(run.state, { runId: run.value.id, sessionId: 'coord-old' }) as never)
    const deps = makeDeps(attached.state)
    const tap = new OrchRollTap(deps)
    await tap.onRolled('coord-old', { id: 'coord-new', accountId: 'acc1' })
    expect(deps.state().runs[0].coordinatorSessionId).toBe('coord-new')
  })
})

// 2026-10-13 (spec E3): a session that drives Runs from the CLI is rolled like any other. Left on its old id, its Runs
// would read as having nobody alive to answer, and the net would answer its workers again.
describe('a roll of a session that drives Runs from outside', () => {
  it('moves every Run it drives to the new session (Review Focus 1)', async () => {
    const one = seedRun({ objective: 'one', cwd: 'D:/p' }, NOW)
    const planned = unwrap<{ id: string }>(createJob(one.state, { objective: 'two', cwd: 'D:/p' }, NOW) as never)
    const two = unwrap<{ id: string }>(startJobRun(planned.state, planned.value.id, NOW) as never)
    let s = unwrap<unknown>(recordExternalCoordinator(two.state, { runId: one.value.id, sessionId: 'drv-old' }) as never).state
    s = unwrap<unknown>(recordExternalCoordinator(s, { runId: two.value.id, sessionId: 'drv-old' }) as never).state
    const deps = makeDeps(s)
    await new OrchRollTap(deps).onRolled('drv-old', { id: 'drv-new', accountId: 'acc2' })
    expect(deps.state().runs.map((r) => r.externalCoordinatorSessionId)).toEqual(['drv-new', 'drv-new'])
  })
})

// S6 limits D1: a coordinator has no Dispatch, so its stop goes on its Run slot. Each path that ends a
// worker's stop ends the coordinator's too.
describe('a coordinator’s stop (S6 limits D1)', () => {
  const RESET = '2026-08-25T03:00:00.000Z'
  const coordinated = () => {
    const run = seedRun({ objective: 'o', cwd: 'D:/p' }, NOW)
    const attached = unwrap<{ id: string }>(attachCoordinator(run.state, { runId: run.value.id, sessionId: 'coord1' }) as never)
    return makeDeps(attached.state)
  }
  const stopOf = (deps: { state: () => OrchState }) => deps.state().runs[0].coordinatorStop

  it("records a 'waiting' on the Run slot, with its reset, and reads no git", async () => {
    const deps = coordinated()
    const g = fakeGit(['never'])
    new OrchRollTap(deps, { git: g.git }).onRollState(rollState({ sessionId: 'coord1', state: 'waiting', nextRetryAt: RESET }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toEqual({ since: NOW, resetsAt: RESET })
    expect(g.calls).toBe(0)
  })

  it("patches the reset of a repeat 'waiting' in the same episode, and a 'switching' then 'waiting' gains one", async () => {
    const deps = coordinated()
    const tap = new OrchRollTap(deps)
    tap.onRollState(rollState({ sessionId: 'coord1', state: 'switching' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toEqual({ since: NOW })
    tap.onRollState(rollState({ sessionId: 'coord1', state: 'waiting', nextRetryAt: RESET }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toEqual({ since: NOW, resetsAt: RESET })
    tap.onRollState(rollState({ sessionId: 'coord1', state: 'waiting', nextRetryAt: '2026-08-25T03:15:00.000Z' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toEqual({ since: NOW, resetsAt: '2026-08-25T03:15:00.000Z' })
  })

  for (const end of ['nudged', 'none', 'stalled'] as const) {
    it(`clears the stop on '${end}', and records the next stop afresh`, async () => {
      const deps = coordinated()
      const tap = new OrchRollTap(deps)
      tap.onRollState(rollState({ sessionId: 'coord1', state: 'waiting', nextRetryAt: RESET }))
      await vi.advanceTimersByTimeAsync(0)
      expect(stopOf(deps)).toBeDefined()
      tap.onRollState(rollState({ sessionId: 'coord1', state: end }))
      await vi.advanceTimersByTimeAsync(0)
      expect(stopOf(deps)).toBeUndefined()
      tap.onRollState(rollState({ sessionId: 'coord1', state: 'waiting', nextRetryAt: RESET }))
      await vi.advanceTimersByTimeAsync(0)
      expect(stopOf(deps)).toEqual({ since: NOW, resetsAt: RESET })
    })
  }

  it('clears the stop on a roll, with the slot on the new session, and the new session’s next stop is recorded', async () => {
    const deps = coordinated()
    const tap = new OrchRollTap(deps)
    tap.onRollState(rollState({ sessionId: 'coord1', state: 'switching' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toBeDefined()
    await tap.onRolled('coord1', { id: 'coord2', accountId: 'acc2' })
    expect(deps.state().runs[0].coordinatorSessionId).toBe('coord2')
    expect(stopOf(deps)).toBeUndefined()
    // No 'none' came (the auto-prompt window can skip it): the mark must not have moved onto coord2.
    tap.onRollState(rollState({ sessionId: 'coord2', state: 'waiting', nextRetryAt: RESET }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toEqual({ since: NOW, resetsAt: RESET })
  })

  it("a restored 'waiting' (reattach) lets the later 'nudged' clear the stop another owner recorded", async () => {
    const deps = coordinated()
    const first = new OrchRollTap(deps)
    first.onRollState(rollState({ sessionId: 'coord1', state: 'waiting', nextRetryAt: RESET }))
    await vi.advanceTimersByTimeAsync(0)
    first.dispose()
    const next = new OrchRollTap(deps)
    next.onRollState(rollState({ sessionId: 'coord1', state: 'waiting', nextRetryAt: RESET, reattach: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toEqual({ since: NOW, resetsAt: RESET }) // nothing new recorded
    next.onRollState(rollState({ sessionId: 'coord1', state: 'nudged' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toBeUndefined()
  })

  // Fix round 1, item 1: the upgrade case. An older app owned the waiting coordinator and never recorded
  // its stop; the Host took it over, and every post it makes from then on is a reattach.
  it("a restored 'waiting' with a reset and no stop on record records the coordinator's stop, and its 'nudged' clears it", async () => {
    const deps = coordinated()
    const tap = new OrchRollTap(deps)
    tap.onRollState(rollState({ sessionId: 'coord1', state: 'waiting', nextRetryAt: RESET, reattach: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toEqual({ since: NOW, resetsAt: RESET })
    // A second restored post is the same episode: no new stop, `since` unchanged.
    tap.onRollState(rollState({ sessionId: 'coord1', state: 'waiting', nextRetryAt: RESET, reattach: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toEqual({ since: NOW, resetsAt: RESET })
    tap.onRollState(rollState({ sessionId: 'coord1', state: 'nudged' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(stopOf(deps)).toBeUndefined()
  })

  it("a restored 'waiting' with no reset and no stop on record records none, and its 'nudged' commits nothing", async () => {
    const deps = coordinated()
    const before = deps.state()
    const tap = new OrchRollTap(deps)
    tap.onRollState(rollState({ sessionId: 'coord1', state: 'waiting', reattach: true }))
    tap.onRollState(rollState({ sessionId: 'coord1', state: 'nudged' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(deps.state()).toBe(before)
  })

  it("a restored 'waiting' of a worker with no open stop still records nothing (S6 final review I1)", async () => {
    const { s } = seed()
    const deps = makeDeps(s)
    const tap = new OrchRollTap(deps)
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'waiting', nextRetryAt: RESET, reattach: true }))
    tap.onRollState(rollState({ sessionId: 'sess1', state: 'nudged' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(deps.state()).toBe(s)
  })

  it('a user tab session’s stop and its end commit nothing', async () => {
    const deps = coordinated()
    const before = deps.state()
    const tap = new OrchRollTap(deps)
    tap.onRollState(rollState({ sessionId: 'tab1', state: 'waiting', nextRetryAt: RESET }))
    tap.onRollState(rollState({ sessionId: 'tab1', state: 'none' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(deps.state()).toBe(before)
  })
})
