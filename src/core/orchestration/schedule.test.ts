import { describe, expect, it } from 'vitest'
import { pendingMerges } from './integrate'
import { lifecycleToStart, roomIn, slotsToFill, slotsWithin, tasksMissingAccounts } from './schedule'
import { emptyState, type OrchState } from './state'
import type { Task } from './types'
import { stateFromLegacy } from './legacyState'
import type { LegacyRun } from './legacy'

const run = (over: Partial<LegacyRun> = {}): LegacyRun => ({
  id: 'run_1',
  objective: 'o',
  cwd: '/p',
  createdAt: '2026-08-19T00:00:00.000Z',
  autoDispatch: true,
  ...over
})

// **계정 하나를 기본으로 갖는다** — 계정이 provider 의 출처이고 slotsToFill 은 계정 없는 Task 를
// 아예 고르지 않으므로, 없으면 이 파일의 거의 모든 테스트가 "고르지 않는다"를 확인하게 된다
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  runId: 'run_1',
  title: id,
  spec: 's',
  deps: [],
  status: 'ready',
  accountIds: ['acc_1'],
  consecutiveFailures: 0,
  createdAt: '2026-08-19T00:00:00.000Z',
  updatedAt: '2026-08-19T00:00:00.000Z',
  ...over
})

// **emptyState() 위에 얹는다** — OrchState 에는 여기서 안 쓰는 칸도 있고(messages, deliveries,
// gates) 손으로 세면 하나 빠뜨려 타입체크가 깨진다. 칸이 늘어도 이 헬퍼는 그대로 산다
const state = (over: Parameters<typeof stateFromLegacy>[0] = {}): OrchState =>
  stateFromLegacy({ runs: [run()], ...over })

describe('slotsToFill — 계정 지정', () => {
  // Slot 이 계정을 실어 보내는 이유: 고르는 판정은 core 의 accountToDispatchOn 이 하지만, 그것은
  // 계정 목록과 로그인 여부를 받아야 하고 그 둘은 앱이 아는 것이다(이 파일 머리말). 그래서 이 층은
  // "사람이 무엇을 지정했나"만 실어 보내고 배선이 그 값으로 판정한다
  it('Task 에 지정된 계정을 순서대로 Slot 에 싣는다', () => {
    const s = state({ tasks: [task('t1', { accountIds: ['acc_2', 'acc_1'] })] })
    expect(slotsToFill(s)).toEqual([
      { runId: 'run_1', taskId: 't1', accountIds: ['acc_2', 'acc_1'] }
    ])
  })

  // 계정이 provider 의 유일한 출처이므로, 지정이 없으면 어느 CLI 로 띄울지 알 수 없다 — 고르지
  // 않는다. 예전에는 Run 이 provider 를 들고 있어 이 경우 기본 계정으로 갔다
  it('지정이 없는 Task 는 고르지 않는다', () => {
    const s = state({ tasks: [task('t1', { accountIds: undefined })] })
    expect(slotsToFill(s)).toEqual([])
  })

  it('빈 목록도 지정 없음과 같다 — 손으로 고친 파일이 그 모양이다', () => {
    const s = state({ tasks: [task('t1', { accountIds: [] })] })
    expect(slotsToFill(s)).toEqual([])
  })
})

describe('slotsToFill', () => {
  it('autoDispatch 가 아닌 Run 은 보지 않는다 — 코디네이터가 돌리는 Run 이다', () => {
    const s = state({ runs: [run({ autoDispatch: undefined })], tasks: [task('t1')] })
    expect(slotsToFill(s)).toEqual([])
  })

  it('ready 만 고른다', () => {
    const s = state({
      tasks: [task('t1', { status: 'pending' }), task('t2'), task('t3', { status: 'blocked' })]
    })
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t2'])
  })

  it('상한만큼만 돌려준다 — 기본값은 DEFAULT_CONCURRENCY(3)', () => {
    const s = state({ tasks: [task('t1'), task('t2'), task('t3'), task('t4')] })
    expect(slotsToFill(s)).toHaveLength(3)
  })

  it('열린 Dispatch 가 상한을 먹는다', () => {
    const s = state({
      runs: [run({ concurrency: 2 })],
      tasks: [task('t1', { status: 'dispatched' }), task('t2'), task('t3')],
      dispatches: [
        {
          id: 'dsp_1',
          taskId: 't1',
          provider: 'claude',
          accountId: 'a',
          sessionId: 's',
          cwd: '/p',
          specPath: '/s',
          startedAt: '2026-08-19T00:00:00.000Z',
          workerState: 'ready',
          retained: false
        }
      ]
    })
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t2'])
  })

  it('끝난 Dispatch 는 자리를 먹지 않는다', () => {
    const s = state({
      runs: [run({ concurrency: 1 })],
      tasks: [task('t1', { status: 'completed' }), task('t2')],
      dispatches: [
        {
          id: 'dsp_1',
          taskId: 't1',
          provider: 'claude',
          accountId: 'a',
          sessionId: 's',
          cwd: '/p',
          specPath: '/s',
          startedAt: '2026-08-19T00:00:00.000Z',
          endedAt: '2026-08-19T00:01:00.000Z',
          outcome: 'succeeded',
          workerState: 'stopped',
          retained: false
        }
      ]
    })
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t2'])
  })

  it('회로가 차단된 Task 는 고르지 않는다 — worker-start 가 어차피 거절한다', () => {
    const s = state({ tasks: [task('t1', { consecutiveFailures: 3 }), task('t2')] })
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t2'])
  })

  it('순서는 tasks 배열의 순서(생성 순서)다', () => {
    const s = state({
      runs: [run({ concurrency: 2 })],
      tasks: [task('t3'), task('t1'), task('t2')]
    })
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t3', 't1'])
  })

  it('Run 이 여럿이면 각자 자기 상한을 갖는다', () => {
    const s = state({
      runs: [run({ id: 'run_1', concurrency: 1 }), run({ id: 'run_2', concurrency: 1 })],
      tasks: [task('a1'), task('a2'), task('b1', { runId: 'run_2' })]
    })
    expect(slotsToFill(s)).toEqual([
      { runId: 'run_1', taskId: 'a1', accountIds: ['acc_1'] },
      { runId: 'run_2', taskId: 'b1', accountIds: ['acc_1'] }
    ])
  })

  it('ready 이면서 열린 Dispatch 를 가진 Task 는 이중으로 고르지 않는다 — 불변식이 깨져도 두 워커가 같은 Task 를 잡지 않는다', () => {
    const s = state({
      tasks: [task('t1'), task('t2')],
      dispatches: [
        {
          id: 'dsp_1',
          taskId: 't1',
          provider: 'claude',
          accountId: 'a',
          sessionId: 's',
          cwd: '/p',
          specPath: '/s',
          startedAt: '2026-08-19T00:00:00.000Z',
          workerState: 'ready',
          retained: false
        }
      ]
    })
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t2'])
  })

  // 판정과 배선의 경계를 못박는다. slotsToFill 은 순수해야 하고 워크트리를 모른다 — 그래서 **아직
  // 합쳐지지 않은 Task 도 슬롯으로는 나온다.** 거르는 것은 배선이다(ipc.ts 가 pendingMerges 를 보고
  // 직접 합치거나 통합 Task 를 만든다). 이것을 적어 두지 않으면 나중에 누군가 이 함수 안에 통합
  // 검사를 넣고, 그러면 이 함수가 git 을 알아야 하므로 이 파일의 테스트 전부가 저장소를 요구하게 된다.
  it('의존이 워크트리에서 돌아 아직 합쳐지지 않은 Task 도 슬롯으로 나온다 — 거르는 것은 배선이다', () => {
    const s = state({
      tasks: [task('t1', { status: 'completed' }), task('t2', { deps: ['t1'] })],
      dispatches: [
        {
          id: 'dsp_1',
          taskId: 't1',
          provider: 'claude',
          accountId: 'a',
          sessionId: 's',
          cwd: '/p-worktrees/t1', // run.cwd('/p')가 아니다 — 워크트리에서 돌았다
          specPath: '/s',
          startedAt: '2026-08-19T00:00:00.000Z',
          endedAt: '2026-08-19T00:01:00.000Z',
          outcome: 'succeeded',
          workerState: 'stopped',
          retained: false
        }
      ]
    })
    expect(pendingMerges(s, 't2')).toEqual(['/p-worktrees/t1']) // 합칠 것이 있는데도
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t2']) // 슬롯으로는 나온다
  })

  // 템플릿은 정의를 담는 그릇이고, 도는 것은 발화가 만든 자식 Run 이다. 이 줄이 없으면 템플릿의
  // Task 가 직접 배치되어 예약이 곧바로 한 번 돈다
  it('schedule 을 가진 템플릿은 슬롯을 만들지 않는다', () => {
    const s = state({
      runs: [run({ schedule: { kind: 'daily', time: '09:00' } })],
      tasks: [task('t1')]
    })
    expect(slotsToFill(s)).toEqual([])
  })

  // autoDispatch 와 schedule 을 함께 가진 Run 은 명령으로는 만들 수 없다(run-create 가 예약이면
  // autoDispatch 를 켜지 않는다). 그래도 거르는 이유는 이 파일 머리말과 같다 — 입력은 명령이 아니라
  // 파일이고, orchestration.json 은 손으로 고쳐진다
  it('autoDispatch 와 schedule 을 함께 가진 Run 도 건너뛴다', () => {
    const s = state({
      runs: [run({ autoDispatch: true, schedule: { kind: 'interval', minutes: 30 } })],
      tasks: [task('t1')]
    })
    expect(slotsToFill(s)).toEqual([])
  })

  // 자식은 평범한 Run 이다 — templateId 는 어느 템플릿의 회차인지만 말하고 배치를 막지 않는다
  // 사용자가 Task 를 다 짜고 '실행' 을 누르기 전까지는 돌지 않는다. **autoDispatch 와 따로 두는
  // 이유**: 그것을 끄면 "아직 시작 안 한 UI Run" 과 "코디네이터가 돌리는 Run" 이 구별되지 않는다
  // (둘 다 autoDispatch 가 없다). 그러면 시작 버튼을 코디네이터 Run 에도 보이게 되고, 앱과
  // 코디네이터가 같은 ready Task 를 두고 경합한다 — Run.autoDispatch 의 주석이 경고하는 그것이다
  it('pendingStart 인 Run 은 슬롯을 만들지 않는다', () => {
    const s = state({ runs: [run({ pendingStart: true })], tasks: [task('t1')] })
    expect(slotsToFill(s)).toEqual([])
  })

  it('pendingStart 가 걷히면 평소처럼 돈다', () => {
    const s = state({ runs: [run({ pendingStart: undefined })], tasks: [task('t1')] })
    expect(slotsToFill(s)).toEqual([{ runId: 'run_1', taskId: 't1', accountIds: ['acc_1'] }])
  })

  it('자식 Run(templateId 만 있는) 은 평소처럼 돈다', () => {
    const s = state({ runs: [run({ templateId: 'run_tmpl' })], tasks: [task('t1')] })
    expect(slotsToFill(s)).toEqual([{ runId: 'run_1', taskId: 't1', accountIds: ['acc_1'] }])
  })
})

// slotsToFill 이 계정 없는 Task 를 건너뛰는 것만으로는 Run 이 이유 없이 서 있는다 — 이 판정이
// 그것들을 따로 내고 배선이 Gate 를 연다(ipc.ts 의 자동 디스패치 루프)
// GitHub lifecycle G3a (design §3.3, Review Focus 3): the lifecycle Task has no account and no worker; Astera places it
// in every Run, coordinator-driven ones included
describe('slotsToFill: a Task that waits for its integration Task', () => {
  const busy = { id: 'dsp_1', taskId: 't0', seq: 1, provider: 'claude' as const, accountId: 'acc_1', sessionId: 's', cwd: '/w', startedAt: 't', notified: false, interrupted: false, retained: false, specPath: '/s', workerState: 'ready' as const }

  // It comes first in the list, being the older of the two, and used to take the one place its integration Task needed
  it('leaves the last place to the one it waits for', () => {
    const s = state({
      runs: [run({ concurrency: 2 })],
      tasks: [task('t0', { status: 'dispatched' }), task('t1'), task('t2', { parentId: 't1' })],
      dispatches: [busy]
    })
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t2'])
  })

  it('comes after every other ready Task, and is still handed over when there is room', () => {
    const s = state({ runs: [run({ concurrency: 3 })], tasks: [task('t1'), task('t2', { parentId: 't1' }), task('t3')] })
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t2', 't3', 't1'])
  })

  it('keeps its place once that one is completed', () => {
    const s = state({ runs: [run({ concurrency: 1 })], tasks: [task('t1'), task('t2', { parentId: 't1', status: 'completed' }), task('t3')] })
    expect(slotsToFill(s).map((x) => x.taskId)).toEqual(['t1'])
  })
})

describe('lifecycleToStart', () => {
  const lifecycle = (over: Partial<Task> = {}): Task => task('tsk_l', { kind: 'lifecycle', accountIds: undefined, deps: ['t1'], ...over })
  const done = task('t1', { status: 'completed' })

  it('names a ready lifecycle Task, in an app-driven Run and in a coordinator-driven one', () => {
    expect(lifecycleToStart(state({ tasks: [done, lifecycle()] }))).toEqual([{ runId: 'run_1', taskId: 'tsk_l' }])
    expect(lifecycleToStart(state({ runs: [run({ autoDispatch: false })], tasks: [done, lifecycle()] }))).toEqual([{ runId: 'run_1', taskId: 'tsk_l' }])
  })

  // G5c final review M5: a lifecycle Task `runs reconverge` superseded, put back to ready by hand, does not run beside the
  // new one in the same Run root
  it('names only the Run’s latest lifecycle Task', () => {
    const old = lifecycle({ id: 'tsk_l0', createdAt: '2026-08-18T00:00:00.000Z' })
    const latest = lifecycle({ id: 'tsk_l1', createdAt: '2026-08-19T00:00:00.000Z' })
    expect(lifecycleToStart(state({ tasks: [done, old, latest] }))).toEqual([{ runId: 'run_1', taskId: 'tsk_l1' }])
  })

  it('names none that is not ready, has an open Dispatch, hit the failure limit, or whose Run is paused', () => {
    expect(lifecycleToStart(state({ tasks: [done, lifecycle({ status: 'validating' })] }))).toEqual([])
    expect(lifecycleToStart(state({ tasks: [done, lifecycle({ consecutiveFailures: 3 })] }))).toEqual([])
    expect(lifecycleToStart(state({ runs: [run({ paused: true })], tasks: [done, lifecycle()] }))).toEqual([])
    const open = state({ tasks: [done, lifecycle()] })
    open.dispatches = [
      { id: 'dsp_1', taskId: 'tsk_l', provider: 'codex', accountId: 'acc_1', sessionId: 's', cwd: '/p', specPath: '', startedAt: '2026-08-19T00:00:00.000Z', workerState: 'ready', retained: false }
    ]
    expect(lifecycleToStart(open)).toEqual([])
  })

  it('is never a slot and never asks for an account', () => {
    const s = state({ tasks: [done, lifecycle()] })
    expect(slotsToFill(s)).toEqual([])
    expect(tasksMissingAccounts(s)).toEqual([])
  })

  it('its integration Task is a slot in a coordinator-driven Run too, and no other Task of that Run is', () => {
    const merge = task('tsk_m', { parentId: 'tsk_l', deps: ['t1'] })
    const coordinatorRun = state({ runs: [run({ autoDispatch: false })], tasks: [done, lifecycle(), merge, task('t2')] })
    expect(slotsToFill(coordinatorRun)).toEqual([{ runId: 'run_1', taskId: 'tsk_m', accountIds: ['acc_1'] }])
    const paused = state({ runs: [run({ autoDispatch: false, paused: true })], tasks: [done, lifecycle(), merge] })
    expect(slotsToFill(paused)).toEqual([])
  })
})

// Universal agents Task 10: a delegated Task (hostPlaced) is Astera's to place whoever drives its Run, as a lifecycle
// integration Task is
describe('slotsToFill: a delegated Task', () => {
  const external = { accountIds: undefined, externalAgentId: 'ext_0a1b2c3d' }

  it('is a slot in a coordinator-driven Run, on accounts or with an external agent, and no other Task of that Run is', () => {
    const s = state({
      runs: [run({ autoDispatch: false })],
      tasks: [task('t1'), task('t2', { hostPlaced: true }), task('t3', { hostPlaced: true, ...external })]
    })
    expect(slotsToFill(s)).toEqual([
      { runId: 'run_1', taskId: 't2', accountIds: ['acc_1'] },
      { runId: 'run_1', taskId: 't3', accountIds: [], externalAgentId: 'ext_0a1b2c3d' }
    ])
  })

  it('waits while its Run is paused or its Job waits for its start, and is never put to the account gate there', () => {
    for (const over of [{ autoDispatch: false, paused: true }, { pendingStart: true }]) {
      const s = state({ runs: [run(over)], tasks: [task('t1', { hostPlaced: true, ...external })] })
      expect(slotsToFill(s), JSON.stringify(over)).toEqual([])
    }
    const coordinated = state({ runs: [run({ autoDispatch: false })], tasks: [task('t1', { hostPlaced: true, accountIds: undefined })] })
    expect(tasksMissingAccounts(coordinated)).toEqual([])
  })

  it('counts against its Run’s concurrency like any other Task', () => {
    const s = state({
      runs: [run({ autoDispatch: false, concurrency: 1 })],
      tasks: [task('t1', { status: 'dispatched' }), task('t2', { hostPlaced: true })]
    })
    s.dispatches = [
      { id: 'dsp_1', taskId: 't1', provider: 'codex', accountId: 'acc_1', sessionId: 's', cwd: '/p', specPath: '', startedAt: '2026-08-19T00:00:00.000Z', workerState: 'ready', retained: false }
    ]
    expect(slotsToFill(s)).toEqual([])
  })
})

describe('tasksMissingAccounts', () => {
  it('계정 없는 ready Task 를 낸다', () => {
    const s = state({ tasks: [task('t1', { accountIds: undefined }), task('t2')] })
    expect(tasksMissingAccounts(s)).toEqual([{ runId: 'run_1', taskId: 't1' }])
  })

  it('빈 목록도 같다 — 손으로 고친 파일이 그 모양이다', () => {
    const s = state({ tasks: [task('t1', { accountIds: [] })] })
    expect(tasksMissingAccounts(s)).toEqual([{ runId: 'run_1', taskId: 't1' }])
  })

  it('ready 가 아니면 내지 않는다 — 아직 그 Task 의 차례가 아니다', () => {
    const s = state({
      tasks: [
        task('t1', { accountIds: undefined, status: 'pending' }),
        task('t2', { accountIds: undefined, status: 'completed' }),
        task('t3', { accountIds: undefined, status: 'blocked' })
      ]
    })
    expect(tasksMissingAccounts(s)).toEqual([])
  })

  // 코디네이터가 계정 없이 만든 Task 는 그가 worker-start 로 직접 띄운다 — 앱이 Gate 를 열면
  // 그의 명령이 이유 없이 실패하기 시작한다
  it('앱이 돌리지 않는 Run 은 보지 않는다', () => {
    for (const over of [
      { autoDispatch: undefined },
      { schedule: { kind: 'daily' as const, time: '09:00' } },
      { pendingStart: true },
      { paused: true }
    ]) {
      const s = state({ runs: [run(over)], tasks: [task('t1', { accountIds: undefined })] })
      expect(tasksMissingAccounts(s)).toEqual([])
    }
  })

  it('회로 차단에 걸린 Task 는 내지 않는다 — 사람이 할 일이 계정 지정이 아니다', () => {
    const s = state({ tasks: [task('t1', { accountIds: undefined, consecutiveFailures: 3 })] })
    expect(tasksMissingAccounts(s)).toEqual([])
  })

  it('열린 Dispatch 가 있으면 내지 않는다 — gate-create 가 그것을 거절한다', () => {
    const s = state({
      tasks: [task('t1', { accountIds: undefined })],
      dispatches: [
        {
          id: 'd1',
          taskId: 't1',
          accountId: 'a',
          provider: 'claude',
          sessionId: 's',
          cwd: '/p',
          specPath: '/s',
          startedAt: '2026-08-19T00:00:00.000Z',
          workerState: 'ready',
          retained: false
        }
      ]
    })
    expect(tasksMissingAccounts(s)).toEqual([])
  })
})

// Phase 5 A1: a Task an external agent works has no account, and is still a slot to fill
describe('slotsToFill and tasksMissingAccounts with an external agent', () => {
  it('fills a slot for a Task an external agent works, with no account', () => {
    const s = state({ tasks: [task('t1', { accountIds: undefined, externalAgentId: 'ext_0a1b2c3d' })] })
    expect(slotsToFill(s)).toEqual([{ runId: 'run_1', taskId: 't1', accountIds: [], externalAgentId: 'ext_0a1b2c3d' }])
  })

  it('does not ask for an account for it', () => {
    const s = state({ tasks: [task('t1', { accountIds: undefined, externalAgentId: 'ext_0a1b2c3d' })] })
    expect(tasksMissingAccounts(s)).toEqual([])
  })
})

// several-remotes design §11: a Task whose computer does not answer waits, and takes no place another could start in
describe('slotsToFill and slotsWithin with Tasks whose computer is silent', () => {
  const placed = (id: string): Task => task(id, { accountIds: undefined, placement: { runtimeId: 'rt_box', accountIds: ['a'], by: 'agent' } })
  const s = (): OrchState => state({ runs: [run({ concurrency: 1 })], tasks: [placed('t1'), task('t2')] })
  const ids = (slots: { taskId: string }[]): string[] => slots.map((x) => x.taskId)

  it('leaves them out before it counts the places', () => {
    expect(ids(slotsToFill(s()))).toEqual(['t1'])
    expect(ids(slotsToFill(s(), new Set(['t1'])))).toEqual(['t2'])
  })

  it('and so does the share of a Runtime’s room', () => {
    expect(slotsWithin(s(), 1, undefined, new Set(['t1']))).toMatchObject({ slots: [{ taskId: 't2' }], held: {} })
  })
})

// Remote short resources design §5.2: a computer used as a remote lets only so many work agents run at once, across
// every Job. What does not fit stays `ready`; nothing here is stored.
describe('slotsWithin: the room a Runtime gives', () => {
  const open = (id: string, taskId: string): OrchState['dispatches'][number] => ({
    id,
    taskId,
    provider: 'claude',
    accountId: 'a',
    sessionId: `s_${id}`,
    cwd: '/p',
    specPath: '/s',
    startedAt: '2026-08-19T00:00:00.000Z',
    workerState: 'ready',
    retained: false
  })
  const three = (runId: string): Task[] => [1, 2, 3].map((n) => task(`${runId}_t${n}`, { runId }))
  const threeRuns = (): OrchState =>
    state({
      runs: [run({ id: 'run_1' }), run({ id: 'run_2' }), run({ id: 'run_3' })],
      tasks: [...three('run_1'), ...three('run_2'), ...three('run_3')]
    })
  const ids = (r: { slots: { taskId: string }[] }): string[] => r.slots.map((x) => x.taskId)

  it('with room for all, it is slotsToFill and nothing is held', () => {
    const s = threeRuns()
    expect(slotsWithin(s, Infinity)).toEqual({ slots: slotsToFill(s), held: {} })
    expect(slotsWithin(s, 9)).toEqual({ slots: slotsToFill(s), held: {} })
  })

  it('gives one at a time to the Run with the fewest open work agents, the earlier Run first on a tie', () => {
    const r = slotsWithin(threeRuns(), 4)
    expect(ids(r)).toEqual(['run_1_t1', 'run_1_t2', 'run_2_t1', 'run_3_t1'])
    expect(r.held).toEqual({ run_1: 1, run_2: 2, run_3: 2 })
  })

  it('a Run that already has work running waits behind one that has none', () => {
    const s = state({
      runs: [run({ id: 'run_1' }), run({ id: 'run_2' })],
      tasks: [task('busy', { runId: 'run_1', status: 'dispatched' }), task('a', { runId: 'run_1' }), task('b', { runId: 'run_2' })],
      dispatches: [open('dsp_1', 'busy')]
    })
    const r = slotsWithin(s, 1)
    expect(ids(r)).toEqual(['b'])
    expect(r.held).toEqual({ run_1: 1 })
  })

  it('no room holds every slot, and room below zero is no room', () => {
    for (const room of [0, -2]) {
      const r = slotsWithin(threeRuns(), room)
      expect(r.slots).toEqual([])
      expect(r.held).toEqual({ run_1: 3, run_2: 3, run_3: 3 })
    }
  })

  it('counts only what its Run would have started: a Task past its own Run’s limit is not held by the Runtime', () => {
    const s = state({ runs: [run({ concurrency: 1 })], tasks: [task('t1'), task('t2')] })
    expect(slotsWithin(s, 0).held).toEqual({ run_1: 1 })
  })

  it('a Task already tried this round is neither given a slot nor counted as held', () => {
    const r = slotsWithin(threeRuns(), 1, new Set(['run_1_t1']))
    expect(ids(r)).toEqual(['run_1_t2'])
    expect(r.held).toEqual({ run_1: 1, run_2: 3, run_3: 3 })
  })

  it('a delegated Task in a Run a coordinator drives is held like any other', () => {
    const s = state({ runs: [run({ autoDispatch: false })], tasks: [task('t1'), task('t2', { hostPlaced: true })] })
    expect(slotsWithin(s, 0)).toEqual({ slots: [], held: { run_1: 1 } })
    expect(ids(slotsWithin(s, 1))).toEqual(['t2'])
  })

  it('keeps slotsToFill’s order among what it gives', () => {
    const s = threeRuns()
    const order = slotsToFill(s).map((x) => x.taskId)
    const given = ids(slotsWithin(s, 5))
    expect(given).toEqual(order.filter((id) => given.includes(id)))
  })
})

// Remote short resources design §5.3: a held restart is counted within its Run's own room
describe('roomIn', () => {
  const openOn = (taskId: string): OrchState['dispatches'][number] => ({
    id: `d_${taskId}`,
    taskId,
    provider: 'claude',
    accountId: 'a',
    sessionId: `s_${taskId}`,
    cwd: '/p',
    specPath: '/s',
    startedAt: '2026-08-19T00:00:00.000Z',
    workerState: 'ready',
    retained: false
  })
  it('is the Run’s concurrency less its open Dispatches, never below zero, and zero for a Run that is not there', () => {
    const s = state({ runs: [run({ concurrency: 2 })], tasks: [task('t1'), task('t2'), task('t3')] })
    expect(roomIn(s, 'run_1')).toBe(2)
    expect(roomIn({ ...s, dispatches: [openOn('t1')] }, 'run_1')).toBe(1)
    expect(roomIn({ ...s, dispatches: [openOn('t1'), openOn('t2'), openOn('t3')] }, 'run_1')).toBe(0)
    expect(roomIn(s, 'run_none')).toBe(0)
  })
  it('an ended Dispatch takes no place', () => {
    const s = state({ runs: [run({ concurrency: 1 })], tasks: [task('t1')] })
    expect(roomIn({ ...s, dispatches: [{ ...openOn('t1'), endedAt: '2026-08-19T00:01:00.000Z' }] }, 'run_1')).toBe(1)
  })
})
