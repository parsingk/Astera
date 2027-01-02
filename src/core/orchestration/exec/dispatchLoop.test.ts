// createDispatchLoop(dispatchLoop.ts) — 앱(ipc.ts 의 bootOrch)과 Host 가 같은 것을 짓는 배치 루프.
//
// **진짜 handleCommand 위에서 돈다**(commitHook.test.ts 의 rig 와 같은 모양). 상태는 이 파일의 변수
// 하나이고, 가짜는 세션을 실제로 띄우는 startWorker 와 DispatchLoopContext 의 바깥 자리(계정·로그인·
// 워크트리·세션)뿐이다. **setState 는 상태를 갈아 끼운 뒤 `loop.run()` 을 다시 부른다** — 앱의 커밋
// 훅이 하는 일 그대로라(B4), 루프의 scheduleAgain 갈래가 운영에서처럼 돈다.
import { describe, it, expect, vi } from 'vitest'
import {
  COORDINATOR_STOP_RETRY_CAP_TRIES,
  COORDINATOR_STOP_RETRY_MAX_MS,
  COORDINATOR_STOP_RETRY_MS,
  FINISHED_RUN_BUSY_CAP_MS,
  FINISHED_RUN_GRACE_MS,
  REAP_GONE_CHECK_MS,
  createDispatchLoop, type DispatchLoop, type DispatchLoopContext,
  idleWorkersOf,
  saidBy
} from './dispatchLoop'
import type { End } from '../integrate'
import { coordinatorReleaseOf } from './releaseDefer'
import { handleCommand, type OrchServerDeps } from '../command'
import { APP_CALLER } from '../../host/driver'
import { COORDINATOR_START_WINDOW_MS, emptyState, type OrchState } from '../state'
import { stampResultMessages } from '../inbox'
import type { Dispatch, Job, Message, Task } from '../types'
import { refusedBeforeActing } from '../../host/orchProtocol'
import { StartRefused } from './startCommit'
import type { Account } from '../../types'
import type { AgentProfile } from '../../agentProfiles/types'
import { RepairNeeded } from '../../settings/repairNeeded'
import { ENTER_QUIET_MS } from '../../sessions/sessionDriver'
import { HOLDS_WORK, type Admission, type Hold } from '../../remote/limits'
import { askedFor, LEASE_MS } from '../remotePlacement'
import { holdRefusal } from '../../remote/holdText'

const NOW = '2026-09-24T00:00:00.000Z'
const NOW_MS = Date.parse(NOW)

const claudeAccount = (id: string): Account => ({
  id,
  label: id,
  configDir: `/cfg/${id}`,
  color: '#000',
  createdAt: NOW,
  provider: 'claude'
})

const task = (over: Partial<Task> & Pick<Task, 'id'>): Task => ({
  runId: 'run_1',
  jobId: 'job_1',
  title: over.id,
  spec: 's',
  deps: [],
  status: 'ready',
  accountIds: ['accA'],
  consecutiveFailures: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...over
})

const message = (over: Partial<Message> & Pick<Message, 'id' | 'type'>): Message => ({
  runId: 'run_1',
  subject: 's',
  body: 'b',
  answered: false,
  createdAt: NOW,
  ...over
})

interface RigOpts {
  concurrency?: number
  /** 몇 번째 startWorker 호출(0부터)이 던지는가. 'all' 이면 전부. */
  startFailsFor?: number | 'all'
  /** gate-create 가 거절된다(열린 Dispatch 가 있는 Task 의 Gate 처럼). */
  gateRefused?: boolean
  /** 답할 코디네이터가 없는 Run 에서 워커 하나가 질문을 두고 기다린다. */
  question?: boolean
  /** 계정이 없는 ready Task 하나가 더 있다. */
  noAccountTask?: boolean
  /** 예약 템플릿 Job 하나가 더 있다. */
  schedule?: { every: 'minute' }
  /** 그 템플릿에 계정이 있는 정의 Task 하나. 발화가 그것을 회차로 복사한다. */
  scheduleTask?: boolean
  /** 그 템플릿의 코디네이터 계정. */
  scheduleCoordinator?: string
  /** 코디네이터가 있는 Run 에, 오래전에 온 읽지 않은 상향 메일이 있다. */
  coordinatorMail?: boolean
  /** Run 워크트리가 아직 없다 — 루프가 게으르게 만든다. */
  runWithoutWorktree?: boolean
  /** 끝난 예약 회차 하나 — 워크트리를 걷을 대상이다(reapableChildRuns). */
  reapableChild?: boolean
  /** The reap fails, as a locked worktree on Windows does. */
  reapFails?: boolean
  /** Every session is gone (a month of finished Runs whose workers ended long ago). */
  deadSessions?: boolean
  /** The template runs as this agent profile (lifecycle design §5). */
  scheduleProfile?: string
  /** The agent profile store the command layer reads. */
  profiles?: AgentProfile[]
  /** The agent profile store cannot be read: it is damaged, and a copy was kept beside it. */
  profileStoreDamaged?: boolean
}

const TEMPLATE_ID = 'job_sched'

function fixture(o: RigOpts): OrchState {
  const jobs: Job[] = [
    {
      id: 'job_1',
      objective: 'two ready tasks',
      cwd: '/p',
      createdAt: NOW,
      concurrency: o.concurrency ?? 1,
      autoDispatch: true
    }
  ]
  // 발화 판정이 보는 것은 Job 의 schedule 이다(fire.ts). 1분 간격 — fire.test.ts 의 규칙 모양이다.
  // **디스크에서 읽은 옛 예약 Job 과 같은 모양이다** — autoDispatch 도 pendingStart 도 없다(R2).
  if (o.schedule)
    jobs.push({
      id: TEMPLATE_ID,
      objective: 'every minute',
      cwd: '/p',
      createdAt: NOW,
      schedule: { kind: 'interval', minutes: 1 },
      ...(o.scheduleCoordinator ? { coordinatorAccountId: o.scheduleCoordinator } : {}),
      ...(o.scheduleProfile ? { agentProfileId: o.scheduleProfile } : {})
    })
  const tasks = [task({ id: 'tsk_1' }), task({ id: 'tsk_2' })]
  // 정의 Task — runId 가 없고 jobId 만 있다(task-create 가 Job 을 지목받았을 때의 모양).
  if (o.scheduleTask) {
    const { runId: _none, ...def } = task({ id: 'tsk_def', jobId: TEMPLATE_ID, status: 'pending' })
    tasks.push(def as Task)
  }
  if (o.noAccountTask) tasks.push(task({ id: 'tsk_na', accountIds: [] }))
  const state: OrchState = {
    ...emptyState(),
    jobs,
    runs: [
      {
        id: 'run_1',
        jobId: 'job_1',
        ordinal: 1,
        createdAt: NOW,
        ...(o.runWithoutWorktree ? {} : { worktree: '/wt1' }),
        ...(o.coordinatorMail ? { coordinatorSessionId: 'coord-1' } : {})
      }
    ],
    tasks
  }
  if (o.question) {
    // 이미 도는 워커 하나(한도 1 을 채운다)와 그 워커의 질문.
    state.tasks = [task({ id: 'tsk_q', status: 'dispatched' }), ...state.tasks]
    state.dispatches = [
      {
        id: 'dsp_q',
        taskId: 'tsk_q',
        provider: 'claude',
        accountId: 'accA',
        sessionId: 'sess_q',
        cwd: '/wt1',
        specPath: '/specs/q.md',
        startedAt: NOW,
        workerState: 'ready',
        retained: false
      }
    ]
    state.messages = [message({ id: 'msg_q', type: 'question', taskId: 'tsk_q', dispatchId: 'dsp_q' })]
  }
  if (o.coordinatorMail) {
    // COORDINATOR_NUDGE_MS(90초)보다 오래전에 왔고 아직 ack 되지 않았다.
    state.messages = [
      ...state.messages,
      message({ id: 'msg_up', type: 'status', createdAt: new Date(NOW_MS - 120_000).toISOString() })
    ]
  }
  if (o.reapableChild) {
    // 예약 Job 의 회차 하나. Task 가 전부 completed 이고 열린 Dispatch 가 없으므로 outcomeOf 가 completed 다.
    state.jobs = [...state.jobs, { id: 'job_rc', objective: 'scheduled', cwd: '/p', createdAt: NOW, schedule: { kind: 'interval', minutes: 60 } }]
    state.runs = [...state.runs, { id: 'run_rc', jobId: 'job_rc', ordinal: 1, createdAt: NOW, worktree: '/wt-child' }]
    state.tasks = [...state.tasks, task({ id: 'tsk_rc', runId: 'run_rc', jobId: 'job_rc', status: 'completed' })]
  }
  return state
}

type StartArgs = Parameters<OrchServerDeps['startWorker']>[0]

function rig(o: RigOpts = {}) {
  let state = fixture(o)
  const cmds: string[] = []
  const logs: string[] = []
  const typed: string[] = []
  const reaped: string[] = []
  const forked: { repoPath: string; name: string }[] = []
  let calls = 0
  let inFlight = 0
  // 안전판: 회전하는 루프(attempted 를 지운 변이)가 이 파일을 멈춰 세우지 않고 횟수로 실패하게 한다.
  let commits = 0

  const startWorker = vi.fn(async (a: StartArgs) => {
    const n = calls++
    if (o.startFailsFor === 'all' || o.startFailsFor === n) throw new Error(`spawn ${n} failed`)
    return { sessionId: `s-${n}`, cwd: a.runCwd ?? 'x', specPath: 'x' }
  })
  const startCoordinator = vi.fn(async (a: { runId: string }) => ({ sessionId: `coord-${a.runId}` }))
  const stopCoordinator = vi.fn(async (_sessionId: string, _reason?: string): Promise<void> => {})
  const releaseWorker = vi.fn(async (_a: { dispatchId: string }): Promise<void> => {})

  const deps = {
    getState: () => state,
    // 앱의 커밋 훅처럼: 갈아 끼우고, 루프를 다시 부른다(B4). 종단 catch 는 앱의 schedule 과 같다.
    setState: async (next: OrchState) => {
      state = next
      if (++commits > 200) return
      inFlight++
      void loop
        .run()
        .catch(() => {})
        .finally(() => inFlight--)
    },
    now: () => new Date(h.clock).toISOString(),
    startWorker,
    startCoordinator,
    stopCoordinator,
    releaseWorker,
    startExternalWork: () => {},
    startRemoteWork: () => {},
    listAccounts: async () => [{ id: 'accA', label: 'accA', provider: 'claude' as const }],
    log: () => {},
    runningSessions: () => 0,
    appVersion: () => '1.0.0',
    ...(o.profiles ? { readAgentProfiles: async () => ({ version: 1 as const, profiles: o.profiles! }) } : {}),
    ...(o.profileStoreDamaged
      ? {
          readAgentProfiles: async () => {
            throw new RepairNeeded('agent-profiles.json is damaged; a copy was kept beside it', 'agent-profiles.json')
          }
        }
      : {})
  } as unknown as OrchServerDeps

  /** 진짜 command layer — 테스트가 ctx.handle 을 갈아 끼워도 그 안에서 부를 수 있게 따로 둔다. */
  const real = (cmd: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }> => {
    if (o.gateRefused && cmd === 'gate-create')
      return Promise.resolve({ status: 409, body: { error: 'task has an open dispatch' } })
    return handleCommand(deps, { sessionId: APP_CALLER }, cmd, args)
  }

  const ctx: DispatchLoopContext = {
    handle: real,
    getState: () => state,
    accounts: () => [claudeAccount('accA')],
    loginStatus: async () => true,
    lang: () => 'en',
    forkRunWorktree: async (a) => {
      forked.push(a)
      return '/wt-forked'
    },
    integrate: async () => ({ kind: 'clean' }) as never,
    reap: async (p) => {
      reaped.push(p)
      return !o.reapFails
    },
    isRegisteredWorktree: (p) => p === '/wt-child',
    sessionAlive: () => !o.deadSessions,
    sessionBusy: () => false,
    typeInto: (_id, text) => {
      typed.push(text)
    },
    mayStart: () => true,
    log: (m) => {
      logs.push(m)
    },
    nowMs: () => h.clock
  }

  // 모듈은 c.* 를 부를 때마다 읽는다(C5) — 그래서 테스트가 ctx 의 칸을 갈아 끼우면 곧바로 먹는다.
  // handle 만은 이 겹을 지나 기록된다: 갈아 끼운 handle 이 부른 명령도 h.handled() 에 남는다.
  const recorded = new Proxy(ctx, {
    get(target, key, receiver) {
      if (key === 'handle')
        return (cmd: string, args: Record<string, unknown>) => {
          cmds.push(cmd)
          return target.handle(cmd, args)
        }
      return Reflect.get(target, key, receiver)
    }
  })
  const loop: DispatchLoop = createDispatchLoop(recorded)

  const h = {
    clock: NOW_MS,
    ctx,
    loop,
    real,
    /** The real command layer, called by an agent session (the rig's own `real` is the app). */
    as: (sessionId: string, cmd: string, args: Record<string, unknown>) => handleCommand(deps, { sessionId }, cmd, args),
    startWorker,
    startCoordinator,
    stopCoordinator,
    releaseWorker,
    logs,
    typed,
    reaped,
    forked,
    templateRunId: TEMPLATE_ID,
    state: () => state,
    /** Replaces the state outside any command, as a change nobody commits through the loop would. */
    setState: (next: OrchState): void => {
      state = next
    },
    handled: () => [...cmds],
    /** 떠 있는 run() 이 없을 때까지 — 마지막 handle 이 풀린 뒤 두 macrotask. */
    settle: async (): Promise<void> => {
      for (;;) {
        await new Promise<void>((r) => setImmediate(r))
        await new Promise<void>((r) => setImmediate(r))
        if (inFlight === 0) return
      }
    }
  }
  return h
}

describe('createDispatchLoop', () => {
  it('fills the free slot through worker-start and nothing else', async () => {
    const h = rig()
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    expect(h.handled()).toEqual(['worker-start'])
  })

  // Agent Profiles Review Focus 5: the Task's accounts were copied from its profile when it was made, so a profile
  // deleted since does not stop it. The loop reads no profile; the spawn drops the unknown id with one log line and
  // starts implicit (host/spawner.test.ts).
  it('places a Task whose agent profile was deleted after it was made, on its copied accounts, carrying the id', async () => {
    const h = rig()
    h.setState({ ...h.state(), tasks: h.state().tasks.map((t) => (t.id === 'tsk_1' ? { ...t, accountIds: ['accA'], agentProfileId: 'ap_gone' } : t)) })
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    expect(h.startWorker.mock.calls[0][0]).toMatchObject({ taskId: 'tsk_1', accountId: 'accA', agentProfileId: 'ap_gone' })
    expect(h.state().dispatches[0]).toMatchObject({ taskId: 'tsk_1', agentProfileId: 'ap_gone' })
  })

  it('asks mayStart before every slot: a driver that changes mid-activation starts no further slot (§4.3)', async () => {
    const h = rig({ concurrency: 2 })
    let allowed = 2 // the entry check, then the first slot (B4)
    h.ctx.mayStart = () => allowed-- > 0
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(1)
  })

  it('does nothing at all when mayStart is false on entry', async () => {
    const h = rig()
    h.ctx.mayStart = () => false
    await h.loop.run()
    await h.settle()
    expect(h.handled()).toEqual([])
  })

  // Review Focus 1, R15.
  it('a retiring Host’s refusal stops the activation and gates nothing', async () => {
    const h = rig({ concurrency: 2 })
    h.ctx.handle = async (cmd) =>
      cmd === 'worker-start'
        ? { status: 409, body: { error: 'the Host is retiring', retry: 'the same command' } }
        : { status: 200, body: {} }
    await h.loop.run()
    await h.settle()
    expect(h.handled()).toEqual(['worker-start']) // not a second slot, and no gate-create
  })

  // R15 through the commit path: the refused start really opened a Dispatch and rolled it back, and
  // both commits re-ran the loop (scheduleAgain). The activation still stops — a `break` out of the
  // slot loop alone would let the next pass ask the leaving Host once more for the other Task.
  it('a retiring Host’s refusal stops the activation even when the refused start committed and rolled back', async () => {
    const h = rig({ concurrency: 2, startFailsFor: 'all' })
    h.ctx.handle = async (cmd, args) => {
      const reply = await h.real(cmd, args)
      return cmd === 'worker-start'
        ? { status: 409, body: { error: 'the Host is retiring', retry: 'the same command' } }
        : reply
    }
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    expect(h.handled()).toEqual(['worker-start'])
    expect(h.state().tasks.filter((t) => t.status === 'blocked')).toEqual([])
  })

  it('any other failed start gates that one Task and goes on with the next slot', async () => {
    const h = rig({ concurrency: 2, startFailsFor: 0 })
    await h.loop.run()
    await h.settle()
    expect(h.state().tasks.filter((t) => t.status === 'blocked')).toHaveLength(1)
    expect(h.startWorker).toHaveBeenCalledTimes(2)
    // The question is a sentence, not the reply it came in (remote verification design, RW-25)
    expect(h.state().gates.map((g) => g.question)).toEqual(['This Task could not be started: failed to start worker: spawn 0 failed'])
  })

  it('asks in the language the app is in as the Gate is opened', async () => {
    const h = rig({ startFailsFor: 0 })
    h.ctx.lang = () => 'ko'
    await h.loop.run()
    await h.settle()
    expect(h.state().gates.map((g) => g.question)).toEqual(['이 Task 를 시작하지 못했습니다: failed to start worker: spawn 0 failed'])
  })

  it('saidBy gives a refusal’s sentence, and the whole reply when it has none', () => {
    expect(saidBy({ error: 'no', code: 'X' })).toBe('no')
    expect(saidBy({ code: 'X' })).toBe('{"code":"X"}')
    expect(saidBy({ error: '' })).toBe('{"error":""}')
  })

  // B4: concurrency 1, both Tasks fail and their Gates are refused. The rollbacks commit, the commit
  // re-runs the loop (scheduleAgain), and the attempted set is what keeps each Task to one try.
  //
  // **One start, not two** (the brief said 2). slotsToFill cuts to the Run's room (1) *before* the
  // loop filters by `attempted`, so once tsk_1 is back at ready with its Gate refused it holds the only
  // slot, the filter leaves nothing, and tsk_2 waits for the next state change. That is the moved code
  // unchanged (ipc.ts did the same); what the test pins is that the pass ends instead of spinning —
  // without `attempted` it restarts tsk_1 on every rollback commit, forever.
  it('never retries the same Task twice in one activation (the attempted set)', async () => {
    const h = rig({ startFailsFor: 'all', gateRefused: true })
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(1) // once, not a spin
    expect(h.startWorker.mock.calls[0][0].taskId).toBe('tsk_1')
    expect(h.handled()).toEqual(['worker-start', 'gate-create'])
  })

  // R14.
  it('does nothing more with a Task once worker-start answered 2xx: a throwing log after it costs nothing', async () => {
    const h = rig()
    h.ctx.log = () => {
      throw new Error('log down')
    }
    await expect(h.loop.run()).resolves.toBeUndefined()
    await h.settle()
    expect(h.handled()).toEqual(['worker-start'])
  })

  // R14, the log itself: the question path logs after its reply, and a gate logs before its command. A
  // log that throws must reach neither the caller nor the Gate — `log` is a notice, not a step.
  it('a throwing log never breaks the loop: the reply and the gate still go out, and run() resolves', async () => {
    const h = rig({ question: true, noAccountTask: true })
    h.ctx.log = () => {
      throw new Error('log down')
    }
    await expect(h.loop.run()).resolves.toBeUndefined()
    await h.settle()
    expect(h.handled()).toEqual(['gate-create', 'reply'])
  })

  it('answers an unattended question with NO_COORDINATOR_ANSWER on a Run with no coordinator', async () => {
    const h = rig({ question: true })
    await h.loop.run()
    await h.settle()
    expect(h.handled()).toContain('reply')
  })

  // The incident of 2026-10-13: a session ran the orchestration skill (run-create, worker-start, check --wait), its
  // worker asked, and the loop answered NO_COORDINATOR_ANSWER 9 ms later, before that session could (spec §1).
  describe('a Run its creating session drives from the CLI (spec E3, E4)', () => {
    const driven = async (alive: (id: string) => boolean) => {
      const h = rig()
      h.ctx.sessionAlive = alive
      const made = await h.as('sess-drv', 'run-create', { objective: 'drive it', cwd: '/p' })
      await h.settle()
      const runId = (made.body as { id: string }).id
      const s = h.state()
      const jobId = s.runs.find((r) => r.id === runId)!.jobId
      h.setState({
        ...s,
        tasks: [...s.tasks, task({ id: 'tsk_w', runId, jobId, status: 'dispatched' })],
        dispatches: [
          ...s.dispatches,
          {
            id: 'dsp_w',
            taskId: 'tsk_w',
            provider: 'codex',
            accountId: 'accA',
            sessionId: 'sess-w',
            cwd: '/p',
            specPath: '/specs/w.md',
            startedAt: NOW,
            workerState: 'ready',
            retained: false
          }
        ],
        messages: [...s.messages, message({ id: 'msg_w', runId, type: 'question', taskId: 'tsk_w', dispatchId: 'dsp_w' })]
      })
      await h.loop.run()
      await h.settle()
      return h
    }

    it('leaves the worker’s question to that session while it lives', async () => {
      const h = await driven(() => true)
      expect(h.handled()).not.toContain('reply')
      expect(h.state().messages.find((m) => m.id === 'msg_w')!.answered).toBe(false)
    })

    it('answers it once that session is gone', async () => {
      const h = await driven((id) => id !== 'sess-drv')
      expect(h.handled()).toContain('reply')
    })
  })

  it('gates a ready Task with no account (tasksMissingAccounts)', async () => {
    const h = rig({ noAccountTask: true })
    await h.loop.run()
    await h.settle()
    expect(h.handled()).toContain('gate-create')
  })

  it('fires a due schedule only after one tick has armed it (D2)', async () => {
    const h = rig({ schedule: { every: 'minute' } })
    await h.loop.fireTick()
    expect(h.handled()).not.toContain('run-spawn')
    h.clock += 61_000
    await h.loop.fireTick()
    expect(h.handled()).toContain('run-spawn')
    h.loop.forgetArming()
    h.clock += 61_000
    await h.loop.fireTick()
    expect(h.handled().filter((c) => c === 'run-spawn')).toHaveLength(1)
  })

  // N3: the app arms without firing in front of a driving Host, and the sidebar reads the arming.
  it('armOnly arms a template without firing it, and nextFireOf reads that arming', async () => {
    const h = rig({ schedule: { every: 'minute' } })
    expect(h.loop.nextFireOf(h.templateRunId)).toBeNull()
    h.loop.armOnly()
    const armed = h.loop.nextFireOf(h.templateRunId)
    expect(typeof armed).toBe('number')
    h.clock += 61_000
    h.loop.armOnly()
    expect(h.handled()).not.toContain('run-spawn')
    expect(h.loop.nextFireOf(h.templateRunId)).toBeGreaterThan(armed!)
  })

  it('nudges an idle coordinator with unread upward mail, and never a busy one', async () => {
    const h = rig({ coordinatorMail: true })
    h.ctx.sessionBusy = () => true
    await h.loop.nudge()
    expect(h.typed).toEqual([])
    h.ctx.sessionBusy = () => false
    await h.loop.nudge()
    expect(h.typed[0]).toMatch(/unread message/)
    expect(h.typed[1]).toBe('\r')
  })

  // Universal agents Task 15: other mail keeps its nudge, word for word
  it('nudges about other mail with the words it always had', async () => {
    const h = rig({ coordinatorMail: true })
    await h.loop.nudge()
    expect(h.typed[0]).toBe(
      'Your Run has 1 unread message(s). Run `astera check --json`, handle them, ack the batch, then go back to `astera check --wait`.'
    )
  })

  // Universal agents Task 15: a delegated Task's result in the unread mail is said, with the command that reads it
  it('a nudge for a delegated Task’s result says a delegated task has a result and names tasks result', async () => {
    const h = rig({ coordinatorMail: true })
    const s = h.state()
    const at = new Date(NOW_MS - 120_000).toISOString()
    const delegated = (status: Task['status']): Task[] =>
      s.tasks.map((t) => (t.id === 'tsk_1' ? { ...t, status, delegation: { by: 'coord-1', at }, hostPlaced: true as const } : t))
    const attempt: Dispatch = {
      id: 'dsp_d',
      taskId: 'tsk_1',
      provider: 'claude',
      accountId: 'accA',
      sessionId: 'sess_d',
      cwd: '/wt1',
      specPath: '/specs/d.md',
      startedAt: at,
      workerState: 'ready',
      retained: false
    }
    const before: OrchState = { ...s, messages: [], tasks: delegated('dispatched'), dispatches: [attempt] }
    const after: OrchState = { ...before, tasks: delegated('completed'), dispatches: [{ ...attempt, outcome: 'succeeded', endedAt: at, workerState: 'stopped' }] }
    h.setState(stampResultMessages(before, after, at))
    await h.loop.nudge()
    expect(h.typed[0]).toContain('A delegated task has a result')
    expect(h.typed[0]).toContain('`astera tasks result`')
    expect(h.typed[1]).toBe('\r')
  })

  // Codex swallows an Enter that comes right after a long text (openai/codex#56982), and the nudge typed its Enter at
  // once: with the session's output to go by, the Enter waits until the session has drawn the nudge and gone quiet
  it('holds the nudge’s Enter until the coordinator has drawn it and gone quiet', async () => {
    const h = rig({ coordinatorMail: true })
    const at: Array<[number, string]> = []
    let typedAt: number | null = null
    h.ctx.typeInto = (_id, text) => {
      at.push([Date.now(), text])
      if (typedAt === null) typedAt = Date.now()
    }
    // The session draws the nudge for 300 ms after it was typed
    h.ctx.lastOutputAt = () => (typedAt === null ? null : Math.min(Date.now(), typedAt + 300))
    await h.loop.nudge()
    expect(at.map(([, t]) => t)).toEqual([expect.stringMatching(/unread message/), '\r'])
    expect(at[1][0] - typedAt!).toBeGreaterThanOrEqual(300 + ENTER_QUIET_MS)
  })

  // Mobile M3b design §4.1: the nudge's Enter would pick the first choice of a menu the coordinator shows
  it('types no nudge into a coordinator that asks a person something, and types it once it was answered', async () => {
    const h = rig({ coordinatorMail: true })
    let asks = true
    h.ctx.asks = async () => asks
    await h.loop.nudge()
    expect(h.typed).toEqual([])
    asks = false
    await h.loop.nudge()
    expect(h.typed).toEqual([expect.stringMatching(/unread message/), '\r'])
  })

  it('a menu that opened over the nudge gets no Enter, and the nudge is not typed again on the next tick', async () => {
    const h = rig({ coordinatorMail: true })
    h.ctx.asks = async () => h.typed.length > 0
    await h.loop.nudge()
    expect(h.typed).toEqual([expect.stringMatching(/unread message/)])
    h.ctx.asks = async () => false
    await h.loop.nudge()
    expect(h.typed).toHaveLength(1)
  })

  it('forks the Run worktree lazily and records it before the first worker', async () => {
    const h = rig({ runWithoutWorktree: true })
    await h.loop.run()
    await h.settle()
    expect(h.forked).toHaveLength(1)
    expect(h.handled().slice(0, 2)).toEqual(['run-worktree-set', 'worker-start'])
  })

  it('forks the Run worktree of work another computer handed over from the commit it named', async () => {
    const h = rig({ runWithoutWorktree: true })
    const base = 'b'.repeat(40)
    h.setState({ ...h.state(), jobs: h.state().jobs.map((j) => ({ ...j, placed: { key: 'plc_1', from: 'laptop', base } })) })
    await h.loop.run()
    await h.settle()
    expect(h.forked).toEqual([expect.objectContaining({ base })])
  })

  // Review m3: the re-read after run-worktree-set is what puts the first worker in the new Run worktree.
  // A stale `run` has no worktree, so runRootOf answers the project folder (/p).
  it('starts the first worker of a lazily forked Run in the Run worktree, not the project folder', async () => {
    const h = rig({ runWithoutWorktree: true })
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    expect(h.startWorker.mock.calls[0][0].worktree).toBe('/wt-forked')
  })

  // Review m2: the `finally` that clears the re-entrancy flag. A pass that throws must not leave the
  // loop believing it is still running, or no later pass would ever run.
  it('a pass that throws does not block every later pass (the finally)', async () => {
    const h = rig()
    const accounts = h.ctx.accounts
    h.ctx.accounts = () => {
      throw new Error('accounts unreadable')
    }
    await expect(h.loop.run()).rejects.toThrow('accounts unreadable')
    expect(h.startWorker).not.toHaveBeenCalled()
    h.ctx.accounts = accounts
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(1)
  })

  // Review m4: the arming is replaced before the run-spawn awaits. A second tick that starts while the
  // first tick's run-spawn is still open must see the new arming and fire nothing.
  it('two overlapping ticks fire a due template once (the arming is replaced before the awaits)', async () => {
    const h = rig({ schedule: { every: 'minute' } })
    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    h.ctx.handle = async (cmd, args) => {
      if (cmd !== 'run-spawn') return h.real(cmd, args)
      await held
      return { status: 200, body: {} }
    }
    await h.loop.fireTick() // arms only
    h.clock += 61_000
    const first = h.loop.fireTick() // fires, and waits on run-spawn
    const second = h.loop.fireTick() // overlaps it
    release()
    await Promise.all([first, second])
    expect(h.handled().filter((c) => c === 'run-spawn')).toHaveLength(1)
  })

  // Review m1: the same as the attempted-set test above, with room for both Tasks — once per Task.
  it('never retries the same Task twice in one activation, with room for both Tasks', async () => {
    const h = rig({ concurrency: 2, startFailsFor: 'all', gateRefused: true })
    await h.loop.run()
    await h.settle()
    expect(h.startWorker.mock.calls.map((c) => c[0].taskId)).toEqual(['tsk_1', 'tsk_2'])
  })

  // The fixture reaches the reap: a finished scheduled child Run's worktree is removed after the pass.
  it('removes a finished scheduled child Run’s worktree after the pass', async () => {
    const h = rig({ reapableChild: true })
    await h.loop.run()
    await h.settle()
    expect(h.reaped).toEqual(['/wt-child'])
  })

  // Audit OR-4: a worktree Windows keeps locked failed its reap on every pass (a kill, a 5 s poll, a failed git
  // remove), for as long as the app ran. It is tried again after a growing wait, and given up on in the end.
  it('a worktree that could not be removed is tried again after a growing wait, then given up', async () => {
    const h = rig({ reapableChild: true, reapFails: true })
    const pass = async (): Promise<void> => {
      await h.loop.run()
      await h.settle()
    }
    await pass()
    await pass()
    expect(h.reaped).toEqual(['/wt-child'])
    h.clock += COORDINATOR_STOP_RETRY_MS
    await pass()
    expect(h.reaped).toHaveLength(2)
    for (let i = 0; i < 40; i++) {
      h.clock += COORDINATOR_STOP_RETRY_MAX_MS
      await pass()
    }
    const tried = h.reaped.length
    h.clock += COORDINATOR_STOP_RETRY_MAX_MS
    await pass()
    expect(h.reaped).toHaveLength(tried)
    expect(h.logs.filter((l) => l.includes('gave up removing'))).toHaveLength(1)
    // Final review I2: giving up was for good, though a held worker released or a folder closed later lets it go. It is
    // tried again quietly every hour.
    h.clock += 60 * 60_000
    await pass()
    expect(h.reaped).toHaveLength(tried + 1)
    expect(h.logs.filter((l) => l.includes('gave up removing'))).toHaveLength(1)
  })

  // Remote short resources design §5.8: on a computer used as a remote nobody is there to close the window that keeps
  // a folder, and an hourly kill, poll and failed git remove would go on for as long as the Host lives. It is given up
  // for good, listed for the checks, and tried again only when the folder is gone from disk or a person asks
  describe('a worktree that will not be removed, on a Runtime', () => {
    const givenUp = async (): Promise<{ h: ReturnType<typeof rig>; pass: () => Promise<void>; tried: number }> => {
      const h = rig({ reapableChild: true, reapFails: true })
      h.ctx.reapGivesUp = () => true
      const pass = async (): Promise<void> => {
        await h.loop.run()
        await h.settle()
      }
      await pass()
      for (let i = 0; i < 40; i++) {
        h.clock += COORDINATOR_STOP_RETRY_MAX_MS
        await pass()
      }
      expect(h.logs.filter((l) => l.includes('gave up removing'))).toHaveLength(1)
      return { h, pass, tried: h.reaped.length }
    }

    it('is given up for good: no further try across five hours, and it is listed', async () => {
      const { h, pass, tried } = await givenUp()
      expect(h.logs.find((l) => l.includes('gave up removing'))).not.toMatch(/hourly/)
      for (let i = 0; i < 5 * 6; i++) {
        h.clock += 10 * 60_000
        await pass()
      }
      expect(h.reaped).toHaveLength(tried)
      expect(h.loop.leftover()).toEqual(['/wt-child'])
      expect(h.logs.filter((l) => l.includes('gave up removing'))).toHaveLength(1)
    })

    it('lists nothing before it gives up, and nothing where it tries again hourly', async () => {
      const h = rig({ reapableChild: true, reapFails: true })
      h.ctx.reapGivesUp = () => true
      await h.loop.run()
      await h.settle()
      expect(h.loop.leftover()).toEqual([])
      const given = await givenUp()
      given.h.ctx.reapGivesUp = () => false
      expect(given.h.loop.leftover()).toEqual([])
    })

    it('a folder gone from disk is reaped once and forgotten, looked for at most once a minute', async () => {
      const { h, pass, tried } = await givenUp()
      let there = true
      const looks: string[] = []
      h.ctx.gone = async (p) => (looks.push(p), !there)
      h.clock += REAP_GONE_CHECK_MS
      await pass()
      await pass()
      await pass()
      expect(looks).toEqual(['/wt-child'])
      expect(h.reaped).toHaveLength(tried)
      // Removed by hand: the next look finds it gone, and one reap clears what Git still holds of it
      there = false
      h.ctx.reap = async (p) => (h.reaped.push(p), true)
      await pass()
      expect(h.reaped).toHaveLength(tried)
      h.clock += REAP_GONE_CHECK_MS
      await pass()
      expect(looks).toEqual(['/wt-child', '/wt-child'])
      expect(h.reaped).toHaveLength(tried + 1)
      expect(h.loop.leftover()).toEqual([])
    })

    it('a look that fails, or no way to look, leaves it given up', async () => {
      const { h, pass, tried } = await givenUp()
      h.clock += REAP_GONE_CHECK_MS
      await pass()
      h.ctx.gone = async () => Promise.reject(new Error('EIO'))
      h.clock += REAP_GONE_CHECK_MS
      await pass()
      expect(h.reaped).toHaveLength(tried)
      expect(h.loop.leftover()).toEqual(['/wt-child'])
    })

    it('when a person asks, each is tried once more: kept when it fails, forgotten when it goes', async () => {
      const { h, tried } = await givenUp()
      await h.loop.retryLeftover()
      expect(h.reaped).toHaveLength(tried + 1)
      expect(h.loop.leftover()).toEqual(['/wt-child'])
      h.ctx.reap = async (p) => (h.reaped.push(p), true)
      await h.loop.retryLeftover()
      expect(h.reaped).toHaveLength(tried + 2)
      expect(h.loop.leftover()).toEqual([])
      await h.loop.retryLeftover()
      expect(h.reaped).toHaveLength(tried + 2)
    })

    it('asking tries nothing in a process that does not drive, and never beside a pass', async () => {
      const { h, tried } = await givenUp()
      h.ctx.mayStart = () => false
      await h.loop.retryLeftover()
      expect(h.reaped).toHaveLength(tried)
      h.ctx.mayStart = () => true
      // A pass in flight holds the reap: the retry waits for it to end
      let release!: () => void
      const held = new Promise<void>((resolve) => (release = resolve))
      const order: string[] = []
      h.clock += REAP_GONE_CHECK_MS
      h.ctx.gone = async () => (order.push('pass'), await held, false)
      const running = h.loop.run()
      await vi.waitFor(() => expect(order).toEqual(['pass']))
      h.ctx.reap = async (p) => (order.push('retry'), h.reaped.push(p), false)
      const asked = h.loop.retryLeftover()
      await Promise.resolve()
      expect(order).toEqual(['pass'])
      release()
      await Promise.all([running, asked])
      expect(order).toEqual(['pass', 'retry'])
    })
  })

  // Final review I1: each candidate was checked again on the current state before the cheap "is its session alive",
  // and that check swept the whole history again: a month of finished Runs cost Dispatches squared per commit.
  it('a month of finished Runs whose workers are gone is passed over quickly', async () => {
    const h = rig({ deadSessions: true })
    const s = h.state()
    const runs = Array.from({ length: 300 }, (_, i) => ({ id: `run_old${i}`, jobId: s.runs[0].jobId, ordinal: i + 2, createdAt: NOW }))
    const tasks = runs.flatMap((r) => Array.from({ length: 5 }, (_, j) => ({ ...s.tasks[0], id: `${r.id}_t${j}`, runId: r.id, status: 'completed' as const })))
    const dispatches = tasks.map((t, i) => ({ id: `dsp_old${i}`, taskId: t.id, sessionId: `sess_old${i}`, provider: 'claude' as const, accountId: 'accA', cwd: '/w', specPath: '/s', startedAt: NOW, endedAt: NOW, outcome: 'succeeded' as const, workerState: 'stopped' as const, retained: false }))
    h.setState({ ...s, runs: [...s.runs, ...runs], tasks: [...s.tasks, ...tasks], dispatches: [...s.dispatches, ...dispatches] } as OrchState)
    h.clock = NOW_MS + 60 * 60_000
    const t0 = performance.now()
    await h.loop.run()
    await h.settle()
    expect(performance.now() - t0).toBeLessThan(1500)
  })

  // Review m5: a process that stopped driving mid-pass does not go on to the reap — the new driver's
  // first pass reaps, and two processes must not remove the same worktree at once.
  it('a driver that changes mid-pass does not reap', async () => {
    const h = rig({ concurrency: 2, reapableChild: true })
    // The start answers 2xx without committing, so nothing sets scheduleAgain: the pass ends on the
    // per-slot break itself, not on the next pass's entry check — the case where the reap would still run.
    h.ctx.handle = async (cmd, args) => (cmd === 'worker-start' ? { status: 200, body: {} } : h.real(cmd, args))
    let allowed = 2 // the entry check, then the first slot
    h.ctx.mayStart = () => allowed-- > 0
    await h.loop.run()
    await h.settle()
    expect(h.handled()).toEqual(['worker-start'])
    expect(h.reaped).toEqual([])
  })
})

// F65 and U1: a schedule firing behaves exactly like `jobs run` of that Job. The template here has no
// `autoDispatch` and no `pendingStart`, the shape every scheduled Job on disk has (R2): nothing is
// migrated, the fire decides from `schedule` and `coordinatorAccountId`.
describe('a fired Run starts the way `jobs run` starts one (U1)', () => {
  /** Arms the template, then fires it once, and lets the commits it causes run their passes. */
  const fireOnce = async (h: ReturnType<typeof rig>): Promise<string> => {
    await h.loop.fireTick()
    h.clock += 61_000
    await h.loop.fireTick()
    await h.settle()
    await h.settle()
    const child = h.state().runs.find((r) => r.jobId === TEMPLATE_ID)
    if (!child) throw new Error('the fire made no run')
    return child.id
  }

  it('with no coordinator account, the fired Run is placed by the next pass', async () => {
    const h = rig({ schedule: { every: 'minute' }, scheduleTask: true })
    const childId = await fireOnce(h)
    const copied = h.state().tasks.find((t) => t.runId === childId)!
    expect(copied.status).toBe('dispatched')
    expect(h.startWorker.mock.calls.map((c) => c[0].taskId)).toContain(copied.id)
    expect(h.startCoordinator).not.toHaveBeenCalled()
  })

  it('with a coordinator account, the fire starts that Run’s own coordinator and the loop leaves it alone', async () => {
    const h = rig({ schedule: { every: 'minute' }, scheduleTask: true, scheduleCoordinator: 'accA' })
    const childId = await fireOnce(h)
    expect(h.startCoordinator).toHaveBeenCalledTimes(1)
    expect(h.startCoordinator.mock.calls[0][0]).toMatchObject({ runId: childId, accountId: 'accA' })
    expect(h.state().runs.find((r) => r.id === childId)?.coordinatorSessionId).toBe(`coord-${childId}`)
    // One driver per Run: the coordinator places this Run's Tasks, not the loop.
    const copied = h.state().tasks.find((t) => t.runId === childId)!
    expect(copied.status).toBe('ready')
    expect(h.startWorker.mock.calls.map((c) => c[0].taskId)).not.toContain(copied.id)
  })
})

// User ruling 2026-09-25 on Task 1's concern 2: a fire behaves like `jobs run` here too. While the
// latest Run of the Job still runs (`limited` counts), the fire is skipped and consumed.
describe('a fire while the Job’s latest Run still runs', () => {
  const runsOf = (h: ReturnType<typeof rig>) => h.state().runs.filter((r) => r.jobId === TEMPLATE_ID)
  const skips = (h: ReturnType<typeof rig>) => h.logs.filter((m) => /scheduled fire skipped/.test(m))

  it('is skipped: no Run, one log line, and not retried on a later tick of the same fire time', async () => {
    const h = rig({ schedule: { every: 'minute' }, scheduleTask: true })
    await h.loop.fireTick() // arms
    h.clock += 61_000
    await h.loop.fireTick() // fires the first Run, which the pass places: it runs
    await h.settle()
    expect(runsOf(h)).toHaveLength(1)
    h.clock += 61_000
    await h.loop.fireTick() // due again while the first still runs
    await h.settle()
    expect(runsOf(h)).toHaveLength(1)
    expect(skips(h)).toHaveLength(1)
    expect(skips(h)[0]).toContain(runsOf(h)[0].id)
    h.clock += 15_000 // the next tick, same fire time: consumed, nothing to retry
    await h.loop.fireTick()
    expect(skips(h)).toHaveLength(1)
    expect(h.handled().filter((c) => c === 'run-spawn')).toHaveLength(2)
  })

  it('fires again at the next fire time once that Run has ended', async () => {
    const h = rig({ schedule: { every: 'minute' }, scheduleTask: true })
    await h.loop.fireTick()
    h.clock += 61_000
    await h.loop.fireTick()
    await h.settle()
    h.clock += 61_000
    await h.loop.fireTick() // skipped
    await h.settle()
    // The first Run ends: its one Task completes and its worker is gone.
    const first = runsOf(h)[0]
    const s = h.state()
    const done = s.tasks.map((t) => (t.runId === first.id ? { ...t, status: 'completed' as const } : t))
    const closed = s.dispatches.map((d) =>
      done.some((t) => t.id === d.taskId && t.runId === first.id) ? { ...d, outcome: 'succeeded' as const, endedAt: new Date(h.clock).toISOString() } : d
    )
    h.setState({ ...s, tasks: done, dispatches: closed })
    h.clock += 61_000
    await h.loop.fireTick()
    await h.settle()
    expect(runsOf(h)).toHaveLength(2)
    expect(skips(h)).toHaveLength(1)
  })
})

// Lifecycle design §5: a fire of a Job that uses an archived agent profile waits. Its arming already moved on, so the
// skip is logged once per fire time and never retried; a restore lets the next fire time through.
describe('a fire of a Job whose agent profile is archived', () => {
  const profile = (status: AgentProfile['status']): AgentProfile => ({
    id: 'ap_1', name: 'p1', status, accountIds: ['accA'], mcpExclude: [], permission: 'inherit', sandbox: false, createdAt: NOW, updatedAt: NOW
  })
  const runsOf = (h: ReturnType<typeof rig>) => h.state().runs.filter((r) => r.jobId === TEMPLATE_ID)

  it('a fire skipped for an archived profile logs once and is not retried', async () => {
    const profiles = [profile('archived')]
    const h = rig({ schedule: { every: 'minute' }, scheduleTask: true, scheduleProfile: 'ap_1', profiles })
    await h.loop.fireTick() // arms
    h.clock += 61_000
    await h.loop.fireTick() // due: skipped
    await h.settle()
    expect(runsOf(h)).toHaveLength(0)
    expect(h.logs.filter((m) => m.startsWith('scheduled fire skipped'))).toEqual([`scheduled fire skipped job=${TEMPLATE_ID} — agent profile p1 is archived`])
    h.clock += 15_000 // the next tick, same fire time: consumed, nothing to retry
    await h.loop.fireTick()
    expect(h.handled().filter((c) => c === 'run-spawn')).toHaveLength(1)
    expect(h.logs.filter((m) => m.startsWith('scheduled fire skipped'))).toHaveLength(1)
    // Restored before the next fire time: it fires as usual, with nothing to put back
    profiles[0] = profile('active')
    h.clock += 61_000
    await h.loop.fireTick()
    await h.settle()
    expect(runsOf(h)).toHaveLength(1)
  })

  // Task 1 fix round 1: a profile store that cannot be read refuses the fire of a Job that names a profile, and the log
  // says why and which file to repair, in one line
  it('a fire refused because the store cannot be read logs the error and the file to repair', async () => {
    const h = rig({ schedule: { every: 'minute' }, scheduleTask: true, scheduleProfile: 'ap_1', profileStoreDamaged: true })
    await h.loop.fireTick() // arms
    h.clock += 61_000
    await h.loop.fireTick()
    await h.settle()
    expect(runsOf(h)).toHaveLength(0)
    expect(h.logs.filter((m) => m.startsWith('scheduled spawn failed'))).toEqual([
      `scheduled spawn failed run=${TEMPLATE_ID} status=409: the agent profiles could not be read: agent-profiles.json is damaged; a copy was kept beside it (repair agent-profiles.json)`
    ])
  })
})

// Task 1 fix round 1, M1: the drive can move between two fires of one tick.
describe('orchFireTick asks mayStart between fires', () => {
  it('fires no further template once the drive has moved', async () => {
    const h = rig({ schedule: { every: 'minute' } })
    const s = h.state()
    const second = { ...s.jobs.find((j) => j.id === TEMPLATE_ID)!, id: 'job_sched2' }
    h.setState({ ...s, jobs: [...s.jobs, second] })
    await h.loop.fireTick() // arms both
    h.clock += 61_000
    let allowed = true
    const handle = h.ctx.handle
    h.ctx.handle = async (cmd, args) => {
      const r = await handle(cmd, args)
      if (cmd === 'run-spawn') allowed = false // the drive moves after the first fire
      return r
    }
    h.ctx.mayStart = () => allowed
    await h.loop.fireTick()
    expect(h.handled().filter((c) => c === 'run-spawn')).toHaveLength(1)
  })
})

// The user's U4 (2026-09-25): a scheduled Job's Run that has finished gets its coordinator stopped, by
// the process that drives only. A manual `jobs run` Run keeps its coordinator (the controller's ruling
// on U4's scope): a person may be reading its tab.
describe('a finished scheduled Run’s coordinator is stopped (U4)', () => {
  const withCoordinator = (h: ReturnType<typeof rig>, runId: string, sessionId: string): void => {
    const s = h.state()
    h.setState({ ...s, runs: s.runs.map((r) => (r.id === runId ? { ...r, coordinatorSessionId: sessionId } : r)) })
  }
  const finish = (h: ReturnType<typeof rig>, runId: string): void => {
    const s = h.state()
    h.setState({ ...s, tasks: s.tasks.map((t) => (t.runId === runId ? { ...t, status: 'completed' as const } : t)) })
  }

  it('stops it through run-coordinator-stop, keeps the slot pending (L1), and does not ask again at once', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator.mock.calls).toEqual([['coord-rc', 'the run has nothing left for it to do']])
    expect(h.handled()).toContain('run-coordinator-stop')
    expect(h.state().runs.find((r) => r.id === 'run_rc')?.coordinatorStopPending).toBeDefined()
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator).toHaveBeenCalledTimes(1)
  })

  it('leaves a manual Run’s coordinator alone while its grace runs', async () => {
    const h = rig()
    withCoordinator(h, 'run_1', 'coord-1')
    finish(h, 'run_1')
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator).not.toHaveBeenCalled()
    expect(h.state().runs.find((r) => r.id === 'run_1')?.coordinatorSessionId).toBe('coord-1')
  })

  it('leaves a scheduled Run that has not finished alone', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    const s = h.state()
    h.setState({ ...s, tasks: s.tasks.map((t) => (t.id === 'tsk_rc' ? { ...t, status: 'ready' as const } : t)) })
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator).not.toHaveBeenCalled()
  })

  it('only the driving process stops it: the loop that may not start stops nothing', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    // The other process: same state, same command layer, but it does not drive.
    const other = createDispatchLoop({ ...h.ctx, mayStart: () => false })
    await other.run()
    expect(h.stopCoordinator).not.toHaveBeenCalled()
    await Promise.all([h.loop.run(), other.run()])
    await h.settle()
    expect(h.stopCoordinator).toHaveBeenCalledTimes(1)
  })

  it('a refused or failed stop is logged, never thrown, and not sent again before its backoff', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    h.ctx.handle = async (cmd, args) => {
      if (cmd === 'run-coordinator-stop') throw new Error('socket closed')
      return h.real(cmd, args)
    }
    await expect(h.loop.run()).resolves.toBeUndefined()
    await h.loop.run()
    expect(h.handled().filter((c) => c === 'run-coordinator-stop')).toHaveLength(1)
    expect(h.logs.join('\n')).toContain('socket closed')
  })
})

// Mutation M3a: the drive can move between two stops of one pass; the loop asks before each one.
describe('stopFinishedCoordinators asks mayStart before each stop', () => {
  it('stops no further coordinator once the drive has moved', async () => {
    const h = rig({ reapableChild: true })
    const s = h.state()
    h.setState({
      ...s,
      jobs: [...s.jobs, { id: 'job_rc2', objective: 'scheduled', cwd: '/p', createdAt: NOW, schedule: { kind: 'interval', minutes: 60 } }],
      runs: [
        ...s.runs.map((r) => (r.id === 'run_rc' ? { ...r, coordinatorSessionId: 'coord-rc' } : r)),
        { id: 'run_rc2', jobId: 'job_rc2', ordinal: 1, createdAt: NOW, coordinatorSessionId: 'coord-rc2' }
      ],
      tasks: [...s.tasks, { ...s.tasks.find((t) => t.id === 'tsk_rc')!, id: 'tsk_rc2', runId: 'run_rc2', jobId: 'job_rc2' }]
    })
    let allowed = true
    h.ctx.handle = async (cmd, args) => {
      const r = await h.real(cmd, args)
      if (cmd === 'run-coordinator-stop') allowed = false // the drive moves after the first stop
      return r
    }
    h.ctx.mayStart = () => allowed
    await h.loop.run()
    expect(h.handled().filter((c) => c === 'run-coordinator-stop')).toHaveLength(1)
    expect(h.stopCoordinator).toHaveBeenCalledTimes(1)
  })
})

// The user's decision of 2026-10-02 (e2e "Fourth run"): a manual Run that has finished kept its
// coordinator alive for good, so `host stop` refused and an MCP client had nothing to end it with. Its
// coordinator now stops once FINISHED_RUN_GRACE_MS has passed since the later of the Run finishing (its
// Tasks' last change) and the last time a person typed into that session.
describe('a finished manual Run’s coordinator stops after the grace', () => {
  const MIN = 60_000
  const finishedWithCoordinator = () => {
    const h = rig()
    const s = h.state()
    h.setState({
      ...s,
      runs: s.runs.map((r) => (r.id === 'run_1' ? { ...r, coordinatorSessionId: 'coord-1' } : r)),
      tasks: s.tasks.map((t) => (t.runId === 'run_1' ? { ...t, status: 'completed' as const } : t))
    })
    return h
  }
  const pass = async (h: ReturnType<typeof rig>): Promise<void> => {
    await h.loop.run()
    await h.settle()
  }
  const stops = (h: ReturnType<typeof rig>): number => h.handled().filter((c) => c === 'run-coordinator-stop').length

  it('is 10 minutes', () => {
    expect(FINISHED_RUN_GRACE_MS).toBe(10 * MIN)
  })

  it('leaves it alone 9 minutes after the finish, and sends the stop once at 10', async () => {
    const h = finishedWithCoordinator()
    h.clock = NOW_MS + 9 * MIN
    await pass(h)
    expect(stops(h)).toBe(0)
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    expect(stops(h)).toBe(1)
    expect(h.stopCoordinator.mock.calls).toEqual([['coord-1', 'the run has nothing left for it to do']])
    await pass(h)
    expect(stops(h)).toBe(1)
  })

  it('the timer tick sends it too, with nothing committed', async () => {
    const h = finishedWithCoordinator()
    h.clock = NOW_MS + 10 * MIN
    await h.loop.nudge()
    await h.settle()
    expect(h.stopCoordinator.mock.calls).toEqual([['coord-1', 'the run has nothing left for it to do']])
  })

  it('a person typing into it at minute 8 moves the stop to minute 18', async () => {
    const h = finishedWithCoordinator()
    h.ctx.lastPersonInputAt = (id) => (id === 'coord-1' ? NOW_MS + 8 * MIN : null)
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    h.clock = NOW_MS + 18 * MIN - 1
    await pass(h)
    expect(stops(h)).toBe(0)
    h.clock = NOW_MS + 18 * MIN
    await pass(h)
    expect(stops(h)).toBe(1)
  })

  it('input before the finish counts for nothing: the finish is the later of the two', async () => {
    const h = finishedWithCoordinator()
    h.ctx.lastPersonInputAt = () => NOW_MS - 5 * MIN
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    expect(stops(h)).toBe(1)
  })

  it('the loop’s own nudge into it is not a person’s input', async () => {
    const h = finishedWithCoordinator()
    // An unread report from long ago: the loop types a nudge into the coordinator on its tick.
    const s = h.state()
    h.setState({ ...s, messages: [message({ id: 'msg_up', type: 'status', createdAt: new Date(NOW_MS - 120_000).toISOString() })] })
    h.clock = NOW_MS + 5 * MIN
    await h.loop.nudge()
    await h.settle()
    expect(h.typed.length).toBeGreaterThan(0)
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    expect(stops(h)).toBe(1)
  })

  it('leaves the coordinator of a Run that has not finished alone, however long', async () => {
    const h = rig()
    const s = h.state()
    h.setState({ ...s, runs: s.runs.map((r) => (r.id === 'run_1' ? { ...r, coordinatorSessionId: 'coord-1' } : r)) })
    // No slot to fill: both Tasks wait, and the Run is still running.
    h.setState({ ...h.state(), tasks: h.state().tasks.map((t) => ({ ...t, status: 'pending' as const })) })
    h.clock = NOW_MS + 60 * MIN
    await pass(h)
    expect(stops(h)).toBe(0)
  })

  // Fix round 1: the grace counts from the last input, so a coordinator still answering a follow-up
  // past it was stopped mid-turn (run-coordinator-stop does not ask a finished Run's idle state).
  it('a coordinator busy at minute 11 is not stopped; once idle it is', async () => {
    const h = finishedWithCoordinator()
    let busy: boolean | null = true
    h.ctx.sessionBusy = (id) => (id === 'coord-1' ? busy : false)
    h.clock = NOW_MS + 11 * MIN
    await pass(h)
    expect(stops(h)).toBe(0)
    busy = false
    await pass(h)
    expect(stops(h)).toBe(1)
  })

  // Controller ruling: the busy veto is bounded. The busy state is a title spinner that never ages out,
  // so a session hung with it up was never cleaned.
  it('a coordinator busy at grace + 59 min is left alone; at grace + 60 min it is stopped', async () => {
    const h = finishedWithCoordinator()
    h.ctx.sessionBusy = () => true
    expect(FINISHED_RUN_BUSY_CAP_MS).toBe(60 * MIN)
    h.clock = NOW_MS + FINISHED_RUN_GRACE_MS + 59 * MIN
    await pass(h)
    expect(stops(h)).toBe(0)
    h.clock = NOW_MS + FINISHED_RUN_GRACE_MS + 60 * MIN
    await pass(h)
    expect(stops(h)).toBe(1)
  })

  it('a coordinator whose busy state is unknown falls back to the time rule', async () => {
    const h = finishedWithCoordinator()
    h.ctx.sessionBusy = () => null
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    expect(stops(h)).toBe(1)
  })

  it('a scheduled finished Run’s coordinator is stopped at once, busy or not', async () => {
    const h = rig({ reapableChild: true })
    const s = h.state()
    h.setState({ ...s, runs: s.runs.map((r) => (r.id === 'run_rc' ? { ...r, coordinatorSessionId: 'coord-rc' } : r)) })
    h.ctx.sessionBusy = () => true
    await pass(h)
    expect(h.stopCoordinator.mock.calls).toEqual([['coord-rc', 'the run has nothing left for it to do']])
  })

  // The re-check in run-coordinator-stop (runMoves): a stop still pending for a Run that has work again
  // is refused, its mark dropped, and the coordinator kept.
  it('a Run reopened while its coordinator stop is pending keeps its coordinator', async () => {
    const h = finishedWithCoordinator()
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    expect(stops(h)).toBe(1)
    const run1 = () => h.state().runs.find((r) => r.id === 'run_1')!
    expect(run1().coordinatorStopPending).toBeDefined()
    // A new Task the coordinator can start: the Run is running again.
    const s = h.state()
    h.setState({ ...s, tasks: [...s.tasks, task({ id: 'tsk_3', status: 'pending' })] })
    h.clock += COORDINATOR_STOP_RETRY_MS
    await pass(h)
    expect(stops(h)).toBe(2)
    expect(h.stopCoordinator).toHaveBeenCalledTimes(1)
    expect(run1().coordinatorSessionId).toBe('coord-1')
    expect(run1().coordinatorStopPending).toBeUndefined()
    h.clock += COORDINATOR_STOP_RETRY_MAX_MS
    await pass(h)
    expect(stops(h)).toBe(2)
  })

  it('only the driving process stops it', async () => {
    const h = finishedWithCoordinator()
    h.clock = NOW_MS + 10 * MIN
    const other = createDispatchLoop({ ...h.ctx, mayStart: () => false })
    await other.run()
    await other.nudge()
    expect(h.stopCoordinator).not.toHaveBeenCalled()
  })
})

// The same decision, for the workers (e2e "Fourth run": the converged Run's worker stayed alive too).
// A worker reports and then waits, by the guide's rule, and only `worker-release` ends its session;
// that is the coordinator's to send, and once the Run has finished nothing sent it. Now the driving loop
// sends it for an idle worker (its Dispatch closed, not retained) of a finished Run, under the same grace.
// Audit OR-1: the release pass walked every Dispatch for every finished Run, and for each pair filtered the Tasks and the
// Dispatches again — on every commit and every tick, over 30 days of Runs. It is one pass with its indexes built once.
describe('idleWorkersOf', () => {
  const task = (id: string, runId: string, status: Task['status']): Task => ({ id, runId, title: id, spec: '', deps: [], status, consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }) as Task
  const disp = (id: string, taskId: string, sessionId: string, over: Partial<Dispatch> = {}): Dispatch =>
    ({ id, taskId, sessionId, provider: 'claude', accountId: 'a', cwd: '/w', specPath: '/s', startedAt: NOW, endedAt: NOW, outcome: 'succeeded', workerState: 'stopped', retained: false, ...over }) as Dispatch
  const base = (runs: string[]): OrchState => ({ ...emptyState(), runs: runs.map((id) => ({ id, jobId: 'job_1', ordinal: 1, createdAt: NOW })) }) as OrchState
  it('names the closed, unretained, latest Dispatch of each session of a finished Run, and nothing else', () => {
    const s: OrchState = {
      ...base(['run_done', 'run_live']),
      tasks: [task('t1', 'run_done', 'completed'), task('t2', 'run_done', 'completed'), task('t3', 'run_live', 'dispatched')],
      dispatches: [
        disp('d_old', 't1', 'sess_reused'),
        disp('d_new', 't2', 'sess_reused'),
        disp('d_kept', 't1', 'sess_kept', { retained: true }),
        disp('d_open', 't2', 'sess_open', { outcome: undefined, endedAt: undefined }),
        disp('d_live', 't3', 'sess_live')
      ]
    }
    expect(idleWorkersOf(s).map((x) => `${x.runId}:${x.dispatch.id}`)).toEqual(['run_done:d_new'])
  })
  // PoC-A finding 8: a review session that outlives its Dispatch is the worker's rule, not a gap: neither is closed when its
  // Dispatch ends (the agent waits for a follow-up), and both are released once the Run has finished and the grace has passed
  it('treats a review Dispatch of a finished Run as an idle worker as it does an implementer’s', () => {
    const s: OrchState = {
      ...base(['run_done']),
      tasks: [task('t1', 'run_done', 'completed')],
      dispatches: [disp('d_work', 't1', 'sess_work'), disp('d_review', 't1', 'sess_review', { review: true })]
    }
    expect(idleWorkersOf(s).map((x) => x.dispatch.id)).toEqual(['d_work', 'd_review'])
  })
  it('is one pass: a month of history is read in well under a second', () => {
    const runs = Array.from({ length: 200 }, (_, i) => `run_${i}`)
    const tasks = runs.flatMap((r) => Array.from({ length: 5 }, (_, j) => task(`${r}_t${j}`, r, 'completed')))
    const dispatches = tasks.flatMap((t, i) => [disp(`d${i}a`, t.id, `sess_${i}`), disp(`d${i}b`, t.id, `sess_${i}`)])
    const s: OrchState = { ...base(runs), tasks, dispatches }
    const t0 = performance.now()
    expect(idleWorkersOf(s)).toHaveLength(tasks.length)
    expect(performance.now() - t0).toBeLessThan(500)
  })
})

describe('a finished Run’s idle workers are released after the grace', () => {
  const MIN = 60_000
  const dispatch = (over: Partial<Dispatch> & { id: string; taskId: string; sessionId: string }): Dispatch => ({
    provider: 'claude' as const,
    accountId: 'accA',
    cwd: '/wt1',
    specPath: '/specs/x.md',
    startedAt: NOW,
    endedAt: NOW,
    outcome: 'succeeded' as const,
    workerState: 'stopped' as const,
    retained: false,
    ...over
  })
  const finishedWithWorker = (over: Partial<OrchState['dispatches'][number]> = {}, o: RigOpts = {}) => {
    const h = rig(o)
    const s = h.state()
    h.setState({
      ...s,
      tasks: s.tasks.map((t) => (t.runId === 'run_1' ? { ...t, status: 'completed' as const } : t)),
      dispatches: [dispatch({ id: 'dsp_1', taskId: 'tsk_1', sessionId: 'sess_w1', ...over })]
    })
    return h
  }
  const pass = async (h: ReturnType<typeof rig>): Promise<void> => {
    await h.loop.run()
    await h.settle()
  }
  const releases = (h: ReturnType<typeof rig>): string[] => h.releaseWorker.mock.calls.map(([a]) => a.dispatchId)

  it('leaves it alone 9 minutes after the finish, and releases it once at 10', async () => {
    const h = finishedWithWorker()
    h.clock = NOW_MS + 9 * MIN
    await pass(h)
    expect(releases(h)).toEqual([])
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    expect(releases(h)).toEqual(['dsp_1'])
    expect(h.handled()).toContain('worker-release')
    await pass(h)
    expect(releases(h)).toEqual(['dsp_1'])
  })

  it('does not change the Dispatch: the release only ends the session', async () => {
    const h = finishedWithWorker()
    const before = h.state().dispatches
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    expect(h.state().dispatches).toEqual(before)
  })

  it('a release whose session lives on is sent again after the backoff', async () => {
    const h = finishedWithWorker()
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    h.clock += COORDINATOR_STOP_RETRY_MS - 1
    await pass(h)
    expect(releases(h)).toHaveLength(1)
    h.clock += 1
    await pass(h)
    expect(releases(h)).toHaveLength(2)
  })

  it('a person typing into it at minute 8 moves the release to minute 18', async () => {
    const h = finishedWithWorker()
    h.ctx.lastPersonInputAt = (id) => (id === 'sess_w1' ? NOW_MS + 8 * MIN : null)
    h.clock = NOW_MS + 18 * MIN - 1
    await pass(h)
    expect(releases(h)).toEqual([])
    h.clock = NOW_MS + 18 * MIN
    await pass(h)
    expect(releases(h)).toEqual(['dsp_1'])
  })

  it('never ends a retained worker', async () => {
    const h = finishedWithWorker({ retained: true })
    h.clock = NOW_MS + 60 * MIN
    await pass(h)
    expect(h.handled()).not.toContain('worker-release')
  })

  it('leaves a worker whose session has already ended', async () => {
    const h = finishedWithWorker()
    h.ctx.sessionAlive = () => false
    h.clock = NOW_MS + 60 * MIN
    await pass(h)
    expect(h.handled()).not.toContain('worker-release')
  })

  it('leaves a session a later Dispatch reuses: the release is the latest owner’s', async () => {
    const h = finishedWithWorker()
    const s = h.state()
    h.setState({
      ...s,
      jobs: [...s.jobs, { id: 'job_2', objective: 'o', cwd: '/p', createdAt: NOW }],
      runs: [...s.runs, { id: 'run_2', jobId: 'job_2', ordinal: 1, createdAt: NOW }],
      tasks: [...s.tasks, task({ id: 'tsk_9', runId: 'run_2', jobId: 'job_2', status: 'completed' })],
      dispatches: [...s.dispatches, dispatch({ id: 'dsp_9', taskId: 'tsk_9', sessionId: 'sess_w1', retained: true })]
    })
    h.clock = NOW_MS + 60 * MIN
    await pass(h)
    expect(h.handled()).not.toContain('worker-release')
  })

  it('leaves the workers of a Run that has not finished alone, however long', async () => {
    const h = finishedWithWorker()
    const s = h.state()
    h.setState({ ...s, tasks: s.tasks.map((t) => (t.id === 'tsk_2' ? { ...t, status: 'pending' as const } : t)) })
    h.clock = NOW_MS + 60 * MIN
    await pass(h)
    expect(h.handled()).not.toContain('worker-release')
  })

  it('releases a finished scheduled Run’s worker at once', async () => {
    const h = rig({ reapableChild: true })
    const s = h.state()
    h.setState({ ...s, dispatches: [dispatch({ id: 'dsp_rc', taskId: 'tsk_rc', sessionId: 'sess_rc', cwd: '/wt-child' })] })
    await pass(h)
    expect(releases(h)).toEqual(['dsp_rc'])
  })

  it('a worker busy at minute 11 is not released; once idle it is', async () => {
    const h = finishedWithWorker()
    let busy: boolean | null = true
    h.ctx.sessionBusy = (id) => (id === 'sess_w1' ? busy : false)
    h.clock = NOW_MS + 11 * MIN
    await pass(h)
    expect(releases(h)).toEqual([])
    busy = null // unknown: the time rule decides
    await pass(h)
    expect(releases(h)).toEqual(['dsp_1'])
  })

  it('a worker busy at grace + 59 min is left alone; at grace + 60 min it is released', async () => {
    const h = finishedWithWorker()
    h.ctx.sessionBusy = () => true
    h.clock = NOW_MS + FINISHED_RUN_GRACE_MS + 59 * MIN
    await pass(h)
    expect(releases(h)).toEqual([])
    h.clock = NOW_MS + FINISHED_RUN_GRACE_MS + 60 * MIN
    await pass(h)
    expect(releases(h)).toEqual(['dsp_1'])
  })

  it('a scheduled finished Run’s worker is released at once, busy or not', async () => {
    const h = rig({ reapableChild: true })
    const s = h.state()
    h.setState({ ...s, dispatches: [dispatch({ id: 'dsp_rc', taskId: 'tsk_rc', sessionId: 'sess_rc', cwd: '/wt-child' })] })
    h.ctx.sessionBusy = () => true
    await pass(h)
    expect(releases(h)).toEqual(['dsp_rc'])
  })

  // Fix round 1: the pass reads the state once, and each release awaits; a Run reopened meanwhile (or a
  // worker retained) must not lose its worker to the snapshot.
  it('re-reads the state before each release: a Run reopened after the first is left alone', async () => {
    const h = finishedWithWorker()
    const s = h.state()
    h.setState({ ...s, dispatches: [...s.dispatches, dispatch({ id: 'dsp_2', taskId: 'tsk_2', sessionId: 'sess_w2' })] })
    h.ctx.handle = async (cmd, args) => {
      const r = await h.real(cmd, args)
      if (cmd === 'worker-release') {
        const now = h.state()
        h.setState({ ...now, tasks: now.tasks.map((t) => (t.id === 'tsk_2' ? { ...t, status: 'pending' as const } : t)) })
      }
      return r
    }
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    expect(releases(h)).toEqual(['dsp_1'])
  })

  it('re-reads the state before each release: a worker retained after the snapshot is kept', async () => {
    const h = finishedWithWorker()
    const s = h.state()
    h.setState({ ...s, dispatches: [...s.dispatches, dispatch({ id: 'dsp_2', taskId: 'tsk_2', sessionId: 'sess_w2' })] })
    h.ctx.handle = async (cmd, args) => {
      const r = await h.real(cmd, args)
      if (cmd === 'worker-release') {
        const now = h.state()
        h.setState({ ...now, dispatches: now.dispatches.map((d) => (d.id === 'dsp_2' ? { ...d, retained: true } : d)) })
      }
      return r
    }
    h.clock = NOW_MS + 10 * MIN
    await pass(h)
    expect(releases(h)).toEqual(['dsp_1'])
  })

  it('only the driving process releases it', async () => {
    const h = finishedWithWorker()
    h.clock = NOW_MS + 10 * MIN
    const other = createDispatchLoop({ ...h.ctx, mayStart: () => false })
    await other.run()
    await other.nudge()
    expect(h.releaseWorker).not.toHaveBeenCalled()
  })
})

// Limits pass L1: a coordinator stop is confirmed only when the session is gone (the exit release empties
// the slot). Until then the Run keeps its slot, marked `coordinatorStopPending`, and the driving loop
// sends the stop again after a backoff, so a stop that failed or was refused is not remembered as done.
describe('a coordinator stop is retried until the session is gone (L1)', () => {
  const withCoordinator = (h: ReturnType<typeof rig>, runId: string, sessionId: string): void => {
    const s = h.state()
    h.setState({ ...s, runs: s.runs.map((r) => (r.id === runId ? { ...r, coordinatorSessionId: sessionId } : r)) })
  }
  const rc = (h: ReturnType<typeof rig>) => h.state().runs.find((r) => r.id === 'run_rc')!
  const stops = (h: ReturnType<typeof rig>): number => h.handled().filter((c) => c === 'run-coordinator-stop').length

  it('a failed stop is sent again after its backoff, and then succeeds', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    let fail = true
    h.ctx.handle = async (cmd, args) => {
      if (cmd === 'run-coordinator-stop' && fail) throw new Error('socket closed')
      return h.real(cmd, args)
    }
    await h.loop.run()
    await h.settle()
    expect(stops(h)).toBe(1)
    // Not on every pass: the backoff holds it.
    await h.loop.run()
    await h.settle()
    expect(stops(h)).toBe(1)
    fail = false
    h.clock += COORDINATOR_STOP_RETRY_MS
    await h.loop.run()
    await h.settle()
    expect(stops(h)).toBe(2)
    expect(h.stopCoordinator.mock.calls).toEqual([['coord-rc', 'the run has nothing left for it to do']])
    expect(rc(h).coordinatorStopPending).toBeDefined()
  })

  it('a refused stop is sent again after its backoff too', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    let refuse = true
    h.ctx.handle = async (cmd, args) => {
      if (cmd === 'run-coordinator-stop' && refuse) return { status: 409, body: { error: 'busy' } }
      return h.real(cmd, args)
    }
    await h.loop.run()
    await h.settle()
    refuse = false
    h.clock += COORDINATOR_STOP_RETRY_MS
    await h.loop.run()
    await h.settle()
    expect(stops(h)).toBe(2)
    expect(h.stopCoordinator).toHaveBeenCalledTimes(1)
  })

  it('keeps the slot, marked pending, while the session lives, and asks again after the backoff', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator).toHaveBeenCalledTimes(1)
    expect(rc(h).coordinatorSessionId).toBe('coord-rc')
    expect(rc(h).coordinatorStopPending).toBeDefined()
    h.clock += COORDINATOR_STOP_RETRY_MS
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator).toHaveBeenCalledTimes(2)
  })

  it('a stop refused at the 10 minute cap N times is logged once as given up and sent no more (LP-1/2)', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    h.ctx.handle = async (cmd, args) => {
      if (cmd === 'run-coordinator-stop' && args.gone === undefined) return { status: 409, body: { error: 'run moves' } }
      return h.real(cmd, args)
    }
    const pass = async (): Promise<void> => {
      await h.loop.run()
      await h.settle()
    }
    // Climb to the cap: 30 s, 60 s, ... until the wait reaches COORDINATOR_STOP_RETRY_MAX_MS.
    await pass()
    let wait = COORDINATOR_STOP_RETRY_MS
    let sent = 1
    while (wait < COORDINATOR_STOP_RETRY_MAX_MS) {
      h.clock += wait
      await pass()
      sent++
      wait = Math.min(wait * 2, COORDINATOR_STOP_RETRY_MAX_MS)
    }
    // `sent` stops have been sent and the last one waits the cap. N-1 more at the cap, then it gives up.
    for (let i = 1; i < COORDINATOR_STOP_RETRY_CAP_TRIES; i++) {
      h.clock += COORDINATOR_STOP_RETRY_MAX_MS
      await pass()
      sent++
    }
    expect(stops(h)).toBe(sent)
    const gaveUp = (): string[] => h.logs.filter((m) => /gave up/.test(m))
    expect(gaveUp()).toEqual([])
    for (let i = 0; i < 5; i++) {
      h.clock += COORDINATOR_STOP_RETRY_MAX_MS
      await pass()
    }
    expect(stops(h)).toBe(sent)
    expect(gaveUp()).toHaveLength(1)
    expect(gaveUp()[0]).toContain('coord-rc')
    // The slot stays: a new driver, or a restart, asks again.
    expect(rc(h).coordinatorSessionId).toBe('coord-rc')
  })

  it('a stop given up on still releases the slot once the session is known to be gone (LP-1/2)', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    let gone = false
    h.ctx.sessionGone = () => gone
    h.ctx.handle = async (cmd, args) => {
      if (cmd === 'run-coordinator-stop' && args.gone === undefined) return { status: 409, body: { error: 'run moves' } }
      return h.real(cmd, args)
    }
    for (let i = 0; i < 40; i++) {
      await h.loop.run()
      await h.settle()
      h.clock += COORDINATOR_STOP_RETRY_MAX_MS
    }
    expect(h.logs.filter((m) => /gave up/.test(m))).toHaveLength(1)
    gone = true
    await h.loop.run()
    await h.settle()
    expect(rc(h).coordinatorSessionId).toBeUndefined()
  })

  it('the exit release empties the slot and drops the pending mark, and nothing is sent after it', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    await h.loop.run()
    await h.settle()
    const released = coordinatorReleaseOf(h.state(), 'coord-rc', 0)
    expect(released).not.toBeNull()
    h.setState(released!.state)
    expect(rc(h)).not.toHaveProperty('coordinatorSessionId')
    expect(rc(h)).not.toHaveProperty('coordinatorStopPending')
    h.clock += COORDINATOR_STOP_RETRY_MS * 4
    await h.loop.run()
    await h.settle()
    expect(stops(h)).toBe(1)
  })

  it('a pending mark is retried on the timer as well (nudge), for the app that runs the pass only on commits', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    await h.loop.run()
    await h.settle()
    h.clock += COORDINATOR_STOP_RETRY_MS
    await h.loop.nudge()
    await h.settle()
    expect(h.stopCoordinator).toHaveBeenCalledTimes(2)
  })

  it('a session that ended with no exit release is taken as the stop confirmed: slot emptied, mark gone, pause kept', async () => {
    const h = rig({ reapableChild: true })
    const s = h.state()
    h.setState({
      ...s,
      runs: s.runs.map((r) => (r.id === 'run_rc' ? { ...r, coordinatorSessionId: 'coord-rc', coordinatorStopPending: NOW, paused: true } : r))
    })
    h.ctx.sessionGone = (id) => id === 'coord-rc'
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator).not.toHaveBeenCalled()
    expect(rc(h)).not.toHaveProperty('coordinatorSessionId')
    expect(rc(h)).not.toHaveProperty('coordinatorStopPending')
    expect(rc(h).paused).toBe(true)
    h.clock += COORDINATOR_STOP_RETRY_MS * 4
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator).not.toHaveBeenCalled()
  })

  it('a finished scheduled Run whose coordinator already ended is released without a stop', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    h.ctx.sessionGone = () => true
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator).not.toHaveBeenCalled()
    expect(rc(h)).not.toHaveProperty('coordinatorSessionId')
  })

  it('a session not known to be gone is asked to stop again, as before', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', 'coord-rc')
    h.ctx.sessionGone = () => false
    await h.loop.run()
    await h.settle()
    h.clock += COORDINATOR_STOP_RETRY_MS
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator).toHaveBeenCalledTimes(2)
    expect(rc(h).coordinatorSessionId).toBe('coord-rc')
  })

  // 2026-10-01: `runs stop` / `run-coordinator-stop` from a caller write the mark and stop the session
  // themselves, leaving this loop no backoff entry, so its next pass (the commit's own) resent the stop
  // 12 ms later. The mark's own time is the backoff then.
  const pendingAt = (h: ReturnType<typeof rig>, at: number): void => {
    const s = h.state()
    h.setState({
      ...s,
      runs: s.runs.map((r) =>
        r.id === 'run_rc' ? { ...r, coordinatorSessionId: 'coord-rc', coordinatorStopPending: new Date(at).toISOString(), paused: true } : r
      )
    })
  }
  it('a fresh pending mark a command wrote is not resent on the next pass, only once its interval is over', async () => {
    const h = rig({ reapableChild: true })
    pendingAt(h, h.clock)
    await h.loop.run()
    await h.settle()
    expect(stops(h)).toBe(0)
    h.clock += COORDINATOR_STOP_RETRY_MS - 1
    await h.loop.run()
    await h.settle()
    expect(stops(h)).toBe(0)
    h.clock += 1
    await h.loop.run()
    await h.settle()
    expect(stops(h)).toBe(1)
  })

  it('a pending mark older than the interval (a Host restart) goes out at once', async () => {
    const h = rig({ reapableChild: true })
    pendingAt(h, h.clock - COORDINATOR_STOP_RETRY_MS)
    await h.loop.run()
    await h.settle()
    expect(stops(h)).toBe(1)
  })

  it('a process that does not drive sends nothing, pending mark or not', async () => {
    const h = rig({ reapableChild: true })
    const s = h.state()
    h.setState({
      ...s,
      runs: s.runs.map((r) =>
        r.id === 'run_rc'
          ? { ...r, coordinatorSessionId: 'coord-rc', coordinatorStopPending: NOW }
          : { ...r, coordinatorStartingAt: new Date(NOW_MS - COORDINATOR_START_WINDOW_MS - 1).toISOString() }
      )
    })
    const before = h.state()
    const other = createDispatchLoop({ ...h.ctx, mayStart: () => false })
    await other.run()
    await other.nudge()
    expect(h.handled()).toEqual([])
    expect(h.stopCoordinator).not.toHaveBeenCalled()
    expect(h.state()).toBe(before)
  })
})

// Limits pass L2: a `coordinatorStartingAt` past its window (a start that died with its process) is
// dropped by the driving loop's own pass, so the ▶ comes back without waiting for an unrelated commit.
describe('a stale coordinator start mark is cleared by the pass (L2)', () => {
  const mark = (h: ReturnType<typeof rig>, at: number): void => {
    const s = h.state()
    h.setState({ ...s, runs: s.runs.map((r) => (r.id === 'run_1' ? { ...r, coordinatorStartingAt: new Date(at).toISOString() } : r)) })
  }
  const run1 = (h: ReturnType<typeof rig>) => h.state().runs.find((r) => r.id === 'run_1')!

  it('drops a mark past its window on the pass', async () => {
    const h = rig()
    mark(h, NOW_MS)
    h.clock += COORDINATOR_START_WINDOW_MS + 1
    await h.loop.run()
    await h.settle()
    expect(run1(h)).not.toHaveProperty('coordinatorStartingAt')
  })

  it('drops it on the timer (nudge) as well', async () => {
    const h = rig()
    mark(h, NOW_MS)
    h.clock += COORDINATOR_START_WINDOW_MS + 1
    await h.loop.nudge()
    await h.settle()
    expect(run1(h)).not.toHaveProperty('coordinatorStartingAt')
  })

  it('leaves a mark inside its window alone', async () => {
    const h = rig()
    mark(h, NOW_MS)
    h.clock += COORDINATOR_START_WINDOW_MS - 1
    await h.loop.run()
    await h.loop.nudge()
    await h.settle()
    expect(run1(h).coordinatorStartingAt).toBe(NOW)
  })
})

// Release step 2, Task 3b: an Antigravity or OpenCode coordinator is an agent terminal session (`agt_`) the Host holds.
// The app's loop can neither tell whether it is busy nor type into it nor stop it (its session list, its typing and its
// stop reach account sessions only), so while the app drives it leaves one alone and says so once. The Host's own loop
// gives no `coordinatorOutOfReach`, and nudges and stops it as before.
describe('a coordinator out of this process’s reach is left alone', () => {
  const AGT = 'agt_0123456789ab'
  const withCoordinator = (h: ReturnType<typeof rig>, runId: string, sessionId: string, over: Record<string, unknown> = {}): void => {
    const s = h.state()
    h.setState({ ...s, runs: s.runs.map((r) => (r.id === runId ? { ...r, coordinatorSessionId: sessionId, ...over } : r)) })
  }
  const said = (h: ReturnType<typeof rig>, sessionId: string): string[] => h.logs.filter((l) => l.includes(sessionId) && l.includes('this app does not nudge or stop'))

  it('is never nudged, and that is said once', async () => {
    const h = rig({ coordinatorMail: true })
    withCoordinator(h, 'run_1', AGT)
    h.ctx.coordinatorOutOfReach = (id) => id === AGT
    await h.loop.nudge()
    h.clock += 10 * 60_000
    await h.loop.nudge()
    expect(h.typed).toEqual([])
    expect(said(h, AGT)).toHaveLength(1)
    // The same Run, once its coordinator is one this process can reach, is nudged as before
    h.ctx.coordinatorOutOfReach = () => false
    h.clock += 10 * 60_000
    await h.loop.nudge()
    expect(h.typed[0]).toMatch(/unread message/)
  })

  it('a finished Run’s is never stopped, nor a pending one sent again, and that is said once', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', AGT)
    h.ctx.coordinatorOutOfReach = (id) => id === AGT
    await h.loop.run()
    await h.settle()
    h.clock += COORDINATOR_STOP_RETRY_MAX_MS
    await h.loop.run()
    await h.loop.nudge()
    await h.settle()
    // A stop another process decided (its pending mark) is not sent from here either
    withCoordinator(h, 'run_rc', AGT, { coordinatorStopPending: NOW, paused: true })
    h.clock += COORDINATOR_STOP_RETRY_MAX_MS
    await h.loop.run()
    await h.settle()
    expect(h.handled()).not.toContain('run-coordinator-stop')
    expect(h.stopCoordinator).not.toHaveBeenCalled()
    expect(h.state().runs.find((r) => r.id === 'run_rc')?.coordinatorSessionId).toBe(AGT)
    expect(said(h, AGT)).toHaveLength(1)
  })

  it('without it, the Host’s loop stops the same coordinator as before', async () => {
    const h = rig({ reapableChild: true })
    withCoordinator(h, 'run_rc', AGT)
    await h.loop.run()
    await h.settle()
    expect(h.stopCoordinator.mock.calls).toEqual([[AGT, 'the run has nothing left for it to do']])
    expect(said(h, AGT)).toEqual([])
  })
})

describe('dispatchOne — one ready Task placed on request (tasks dispatch)', () => {
  /** The Run is placed by nobody: its Job has no autoDispatch and the Run no coordinator, as a Run is
   *  once its coordinator has gone. The loop's own pass leaves it alone. */
  const unplaced = (o: RigOpts = {}) => {
    const h = rig(o)
    const s = h.state()
    h.setState({ ...s, jobs: s.jobs.map((j) => ({ ...j, autoDispatch: undefined })) })
    return h
  }

  it('places the Task through the slot the loop uses, on a Run the loop does not place', async () => {
    const h = unplaced()
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).not.toHaveBeenCalled()
    const r = await h.loop.dispatchOne('tsk_2')
    await h.settle()
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ taskId: 'tsk_2', runId: 'run_1', sessionId: 's-0', dispatchId: expect.any(String) })
    expect(h.handled()).toEqual(['worker-start'])
    // The loop's placement: concurrency 1 runs in the run worktree.
    expect(h.startWorker.mock.calls[0][0]).toMatchObject({ taskId: 'tsk_2', accountId: 'accA', worktree: '/wt1' })
  })

  it('forks the run worktree first when the run has none, as the loop does', async () => {
    const h = unplaced({ runWithoutWorktree: true })
    const r = await h.loop.dispatchOne('tsk_1')
    expect(r.status).toBe(200)
    expect(h.forked).toHaveLength(1)
    expect(h.handled()).toEqual(['run-worktree-set', 'worker-start'])
  })

  it('what the loop would gate is the answer instead: 409 with the reason, and no Gate', async () => {
    const h = unplaced()
    h.ctx.loginStatus = async () => false
    const r = await h.loop.dispatchOne('tsk_1')
    expect(r.status).toBe(409)
    expect((r.body as { error: string }).error).toContain('tsk_1 was not placed')
    expect(h.handled()).toEqual([])
    expect(h.state().tasks.find((t) => t.id === 'tsk_1')!.status).toBe('ready')
  })

  it('refuses a Task that is not ready, one with no account, and an unknown one', async () => {
    const h = unplaced({ noAccountTask: true })
    const s = h.state()
    h.setState({ ...s, tasks: s.tasks.map((t) => (t.id === 'tsk_1' ? { ...t, status: 'pending' as const } : t)) })
    expect((await h.loop.dispatchOne('tsk_1')).status).toBe(409)
    expect(((await h.loop.dispatchOne('tsk_na')).body as { error: string }).error).toContain('names no account')
    expect((await h.loop.dispatchOne('tsk_nope')).status).toBe(404)
    expect(h.handled()).toEqual([])
  })

  it('refuses when this process does not drive', async () => {
    const h = unplaced()
    h.ctx.mayStart = () => false
    expect((await h.loop.dispatchOne('tsk_1')).status).toBe(409)
    expect(h.handled()).toEqual([])
  })

  // exec/startCommit.ts: the folder the Task works in needs work merged into it, and a worker is in that folder
  it('a start that has to wait for the folder is a wait: no Gate, and the Task stays ready', async () => {
    const h = rig()
    h.startWorker.mockRejectedValue(refusedBeforeActing(new StartRefused('START_BUSY', 'a worker is still working there')))
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalled()
    expect(h.handled().filter((x) => x !== 'worker-start')).toEqual([])
    expect(h.state().gates).toEqual([])
    const r = await h.loop.dispatchOne('tsk_2')
    expect(r.status).toBe(409)
    expect((r.body as { error: string }).error).toContain('a worker is still working there')
  })

  it('a start whose folder takes no merge opens a Gate with the reason', async () => {
    const h = rig()
    h.startWorker.mockRejectedValue(new StartRefused('START_FOLDER', 'the folder has uncommitted changes'))
    await h.loop.run()
    await h.settle()
    expect(h.state().gates[0]?.question).toContain('the folder has uncommitted changes')
  })

  it('a worker-start refusal is handed back as it came', async () => {
    const h = unplaced({ startFailsFor: 'all' })
    const r = await h.loop.dispatchOne('tsk_1')
    expect(r.status).toBe(400)
    expect((r.body as { error: string }).error).toContain('failed to start worker')
    expect(h.handled()).toEqual(['worker-start'])
  })
})

// Review 3, I4 and M1: `dispatchOne` never runs beside a pass, and judges the run after it waited.
describe('dispatchOne — alone, after the pass', () => {
  it('waits for a pass blocked in its fork, and the Task gets exactly one worker-start', async () => {
    const h = rig({ runWithoutWorktree: true })
    let release: () => void = () => {}
    const forkHeld = new Promise<void>((r) => {
      release = r
    })
    let forks = 0
    h.ctx.forkRunWorktree = async () => {
      forks++
      await forkHeld
      return '/wt-forked'
    }
    const pass = h.loop.run()
    await new Promise((r) => setImmediate(r))
    expect(forks).toBe(1) // the pass is inside its fork for tsk_1
    let settled = false
    const asked = h.loop.dispatchOne('tsk_1').then((r) => {
      settled = true
      return r
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(settled).toBe(false) // it waits for the pass
    expect(forks).toBe(1) // and forks nothing beside it
    release()
    await pass
    const r = await asked
    await h.settle()
    // The pass placed tsk_1; the request then finds it placed and starts nothing.
    expect(r.status).toBe(409)
    expect(h.handled().filter((c) => c === 'worker-start')).toHaveLength(1)
    expect(forks).toBe(1)
  })

  const unplaced = () => {
    const h = rig()
    const s = h.state()
    h.setState({ ...s, jobs: s.jobs.map((j) => ({ ...j, autoDispatch: undefined })) })
    return h
  }

  it('a run paused, coordinator-driven or not running by the time it runs is refused, and nothing starts', async () => {
    const paused = unplaced()
    paused.setState({ ...paused.state(), runs: paused.state().runs.map((r) => ({ ...r, paused: true })) })
    expect(((await paused.loop.dispatchOne('tsk_1')).body as { error: string }).error).toContain('paused')
    const coordinated = unplaced()
    coordinated.setState({ ...coordinated.state(), runs: coordinated.state().runs.map((r) => ({ ...r, coordinatorSessionId: 'coord-1' })) })
    expect(((await coordinated.loop.dispatchOne('tsk_1')).body as { error: string }).error).toContain('coordinator')
    const pending = unplaced()
    pending.setState({ ...pending.state(), jobs: pending.state().jobs.map((j) => ({ ...j, pendingStart: true })) })
    expect(((await pending.loop.dispatchOne('tsk_1')).body as { error: string }).error).toContain('not running')
    for (const h of [paused, coordinated, pending]) expect(h.handled()).toEqual([])
  })
})

// P1 carry-over 5: a lost worker handed to a person (the reconciler's review Gate, or the Host's
// lost-worker Gate, R16) comes back through this loop once the Gate is answered. That new attempt is a
// retry of the lost one, exactly as the reconciler's own re-dispatch is (execute.ts's `retryOf`), so the
// Timeline shows it with the retry chip.
describe('a worker revived through a recovery Gate', () => {
  const lostThenGated = () => {
    const h = rig()
    const s = h.state()
    h.setState({
      ...s,
      tasks: s.tasks.map((x) => (x.id === 'tsk_1' ? { ...x, status: 'blocked' as const } : { ...x, status: 'completed' as const })),
      dispatches: [
        { id: 'dsp_lost', taskId: 'tsk_1', provider: 'claude', accountId: 'accA', sessionId: 'sess_gone', cwd: '/wt1', specPath: '/specs/1.md', startedAt: NOW, endedAt: NOW, workerState: 'outcome_unknown', retained: false }
      ],
      gates: [{ id: 'gate_lost', runId: 'run_1', taskId: 'tsk_1', question: 'the worker was lost', options: ['Restart with a new worker'], status: 'open', createdAt: NOW }]
    })
    return h
  }

  it('links the new Dispatch back to the lost one through retryOf once the Gate is answered', async () => {
    const h = lostThenGated()
    expect((await h.real('gate-resolve', { id: 'gate_lost', resolution: 'Restart with a new worker' })).status).toBe(200)
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    const fresh = h.state().dispatches.filter((d) => d.id !== 'dsp_lost')
    expect(fresh).toEqual([expect.objectContaining({ taskId: 'tsk_1', retryOf: 'dsp_lost' })])
  })
})

// GitHub lifecycle G3a (design §3.3): Astera folds every Task worktree into the Run root, then starts the lifecycle
// Task's checks there with no worker, in every Run, coordinator-driven ones included (Review Focus 3).
describe('the lifecycle Task is started by the loop', () => {
  const POLICY = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const lifecycleState = (o: { coordinator?: boolean; dispatchCwd?: string; paused?: boolean; worktree?: string | null } = {}): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'job_l', objective: 'ship it', cwd: '/p', createdAt: NOW, github: POLICY, convergence: {}, ...(o.coordinator ? { coordinatorAccountId: 'accA' } : { autoDispatch: true }) }],
    runs: [
      {
        id: 'run_l', jobId: 'job_l', ordinal: 1, createdAt: NOW,
        ...(o.worktree === null ? {} : { worktree: o.worktree ?? '/wt-run' }),
        ...(o.paused ? { paused: true } : {}),
        ...(o.coordinator ? { coordinatorSessionId: 'coord-1' } : {})
      }
    ],
    tasks: [
      task({ id: 'tsk_a', runId: 'run_l', jobId: undefined, status: 'completed', updatedAt: NOW }),
      task({ id: 'tsk_l', runId: 'run_l', jobId: undefined, kind: 'lifecycle', title: 'GitHub 전달', deps: ['tsk_a'], accountIds: undefined, validateConfigIds: ['github:ci'], reviewRequested: true })
    ],
    dispatches: [
      {
        id: 'dsp_a', taskId: 'tsk_a', provider: 'claude', accountId: 'accA', sessionId: 's-a', cwd: o.dispatchCwd ?? '/wt-run', specPath: 'x',
        startedAt: NOW, endedAt: NOW, outcome: 'succeeded', workerState: 'stopped', retained: false
      } as Dispatch
    ]
  })
  const lifecycleStatus = (h: ReturnType<typeof rig>): string => h.state().tasks.find((t) => t.id === 'tsk_l')!.status

  it('starts the checks in the Run root when nothing is left to fold in', async () => {
    const h = rig()
    h.setState(lifecycleState())
    await h.loop.run()
    await h.settle()
    expect(h.handled().filter((c) => c === 'lifecycle-start')).toHaveLength(1)
    expect(lifecycleStatus(h)).toBe('validating')
    expect(h.startWorker).not.toHaveBeenCalled()
  })

  it('folds a Task worktree into the Run root first', async () => {
    const h = rig()
    h.setState(lifecycleState({ dispatchCwd: '/wt-a' }))
    const integrated: [string, End[]][] = []
    h.ctx.integrate = async (root, merges) => (integrated.push([root, merges]), { kind: 'merged', uncommitted: [] } as never)
    await h.loop.run()
    await h.settle()
    expect(integrated).toEqual([['/wt-run', ['/wt-a']]])
    expect(lifecycleStatus(h)).toBe('validating')
  })

  it('a conflict makes an integration Task for the lifecycle Task, on the accounts of the Task it folds in, and waits', async () => {
    const h = rig()
    h.setState(lifecycleState({ dispatchCwd: '/wt-a' }))
    h.ctx.integrate = async () => ({ kind: 'agent', reason: 'conflict in a.ts', worktrees: [{ path: '/wt-a', branch: 'a' }] }) as never
    await h.loop.run()
    await h.settle()
    const made = h.state().tasks.find((t) => t.parentId === 'tsk_l')
    expect(made).toMatchObject({ runId: 'run_l', accountIds: ['accA'], deps: ['tsk_a'] })
    expect(h.handled()).not.toContain('lifecycle-start')
    expect(lifecycleStatus(h)).toBe('ready')
  })

  it('starts it in a coordinator-driven Run too, and never in a paused one', async () => {
    const h = rig()
    h.setState(lifecycleState({ coordinator: true }))
    await h.loop.run()
    await h.settle()
    expect(lifecycleStatus(h)).toBe('validating')
    const paused = rig()
    paused.setState(lifecycleState({ paused: true }))
    await paused.loop.run()
    await paused.settle()
    expect(paused.handled()).not.toContain('lifecycle-start')
  })

  // G3a final review M3: a throw in the lifecycle pass is that Task's Gate, not the end of the activation
  it('a folding that throws asks a person about the lifecycle Task, and the other Runs are still placed', async () => {
    const h = rig()
    const base = lifecycleState({ dispatchCwd: '/wt-a' })
    h.setState({
      ...base,
      jobs: [...base.jobs, { id: 'job_o', objective: 'other', cwd: '/p', createdAt: NOW, autoDispatch: true }],
      runs: [...base.runs, { id: 'run_o', jobId: 'job_o', ordinal: 1, createdAt: NOW, worktree: '/wt-o' }],
      tasks: [...base.tasks, task({ id: 'tsk_o', runId: 'run_o', jobId: undefined })]
    })
    h.ctx.integrate = async () => {
      throw new Error('git is not answering')
    }
    await h.loop.run()
    await h.settle()
    expect(h.state().gates.find((g) => g.taskId === 'tsk_l')?.question).toContain('git is not answering')
    expect(h.startWorker).toHaveBeenCalledTimes(1)
  })

  it('a Run with no branch of its own asks a person', async () => {
    const h = rig()
    h.setState(lifecycleState({ worktree: null }))
    await h.loop.run()
    await h.settle()
    expect(h.handled()).toContain('gate-create')
    expect(h.state().gates.find((g) => g.taskId === 'tsk_l')?.question).toContain('GitHub')
  })
})

// Phase 5 A1: a Task an external agent works is placed by the same loop, through its own door
describe('a Task an external agent works', () => {
  const external = (h: ReturnType<typeof rig>, id: string): void =>
    h.setState({ ...h.state(), tasks: h.state().tasks.map((t) => (t.id === id ? { ...t, accountIds: undefined, externalAgentId: 'ext_0a1b2c3d' } : t)) })

  it('is started through external-work-start in the Run worktree, made first, with no account picked', async () => {
    const h = rig({ runWithoutWorktree: true })
    external(h, 'tsk_1')
    await h.loop.run()
    await h.settle()
    expect(h.handled().slice(0, 2)).toEqual(['run-worktree-set', 'external-work-start'])
    expect(h.state().dispatches.find((x) => x.taskId === 'tsk_1')).toMatchObject({ cwd: '/wt-forked', accountId: '', externalAgent: { id: 'ext_0a1b2c3d' } })
    expect(h.state().gates).toEqual([])
    expect(h.startWorker).not.toHaveBeenCalled()
  })

  it('is not started in a Run that was stopped while the round was under way', async () => {
    const h = rig()
    external(h, 'tsk_1')
    const accounts = h.ctx.accounts
    h.ctx.accounts = async () => {
      h.setState({ ...h.state(), runs: h.state().runs.map((r) => ({ ...r, paused: true })) })
      return accounts()
    }
    await h.loop.run()
    await h.settle()
    expect(h.handled()).toEqual([])
    expect(h.state().gates).toEqual([])
  })

  // Final review I4: `tasks dispatch` places it the way the loop does
  it('is placed on request through external-work-start too', async () => {
    const h = rig()
    external(h, 'tsk_1')
    const r = await h.loop.dispatchOne('tsk_1')
    expect(r.status).toBe(200)
    expect(h.handled()).toContain('external-work-start')
    expect(h.startWorker).not.toHaveBeenCalled()
  })

  it('puts a Task whose work must run in a sandbox to a person instead of starting the agent', async () => {
    const h = rig()
    external(h, 'tsk_1')
    h.setState({ ...h.state(), tasks: h.state().tasks.map((t) => (t.id === 'tsk_1' ? { ...t, sandboxed: true } : t)) })
    await h.loop.run()
    await h.settle()
    expect(h.handled()).not.toContain('external-work-start')
    expect(h.state().gates.find((g) => g.taskId === 'tsk_1')?.question).toMatch(/sandbox/)
  })

  it('waits while another worker works in the Run root it would work in', async () => {
    const h = rig({ concurrency: 2 })
    external(h, 'tsk_1')
    const s = h.state()
    h.setState({
      ...s,
      tasks: s.tasks.map((t) => (t.id === 'tsk_2' ? { ...t, status: 'dispatched' as const } : t)),
      dispatches: [
        { id: 'dsp_2', taskId: 'tsk_2', provider: 'claude', accountId: 'accA', sessionId: 's-x', cwd: '/wt1', specPath: 'x', startedAt: NOW, workerState: 'ready', retained: false }
      ]
    })
    await h.loop.run()
    await h.settle()
    expect(h.handled()).not.toContain('external-work-start')
    expect(h.state().gates).toEqual([])
  })
})

// Phase 5 A1 final review M12: a merge conflict ahead of a Task an external agent works
describe('a conflict ahead of a Task an external agent works', () => {
  const conflicted = (depOnAccount: boolean): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'job_x', objective: 'o', cwd: '/p', createdAt: NOW, autoDispatch: true }],
    runs: [{ id: 'run_x', jobId: 'job_x', ordinal: 1, createdAt: NOW, worktree: '/wt-run' }],
    tasks: [
      task({ id: 'tsk_a', runId: 'run_x', jobId: undefined, status: 'completed', updatedAt: NOW, ...(depOnAccount ? {} : { accountIds: undefined, externalAgentId: 'ext_0a1b2c3d' }) }),
      task({ id: 'tsk_x', runId: 'run_x', jobId: undefined, deps: ['tsk_a'], accountIds: undefined, externalAgentId: 'ext_0a1b2c3d' })
    ],
    dispatches: [
      {
        id: 'dsp_a', taskId: 'tsk_a', provider: 'claude', accountId: depOnAccount ? 'accA' : '', sessionId: 's-a', cwd: '/wt-a', specPath: 'x',
        startedAt: NOW, endedAt: NOW, outcome: 'succeeded', workerState: 'stopped', retained: false,
        ...(depOnAccount ? {} : { externalAgent: { id: 'ext_0a1b2c3d', name: 'O' } })
      } as Dispatch
    ]
  })

  it('makes the integration Task on the accounts of the Task it folds in', async () => {
    const h = rig()
    h.setState(conflicted(true))
    h.ctx.integrate = async () => ({ kind: 'agent', reason: 'conflict in a.ts', worktrees: [{ path: '/wt-a', branch: 'a' }] }) as never
    await h.loop.run()
    await h.settle()
    const made = h.state().tasks.find((t) => t.parentId === 'tsk_x')
    expect(made).toMatchObject({ accountIds: ['accA'], deps: ['tsk_a'] })
    expect(made?.title).toMatch(/^Merge worktrees: /)
    expect(h.handled()).not.toContain('external-work-start')
  })

  it('puts the conflict to a person, saying why, when no Task it folds in ran on an account', async () => {
    const h = rig()
    h.setState(conflicted(false))
    h.ctx.integrate = async () => ({ kind: 'agent', reason: 'conflict in a.ts', worktrees: [{ path: '/wt-a', branch: 'a' }] }) as never
    await h.loop.run()
    await h.settle()
    expect(h.state().tasks.some((t) => t.parentId === 'tsk_x')).toBe(false)
    const q = h.state().gates.find((g) => g.taskId === 'tsk_x')?.question ?? ''
    expect(q).toContain('conflict in a.ts')
    expect(q).toContain('there is no account to run it')
  })
})

// task-delegate fix round 1, Important 1: a Run its coordinator made with run-create and drives from outside, with no
// worktree, works where that coordinator's own worker-start lands ('current', the project folder). A delegated Task on
// it is placed there too, through worker-start's own default, and the loop forks no Run worktree under the coordinator.
describe('a delegated Task on a Run driven from outside with no worktree', () => {
  const outside = (o: RigOpts = {}, job: Partial<Job> = {}) => {
    const h = rig({ runWithoutWorktree: true, ...o })
    const s = h.state()
    h.setState({
      ...s,
      jobs: s.jobs.map((j) => ({ ...j, autoDispatch: undefined, ...job })),
      runs: s.runs.map((r) => ({ ...r, externalCoordinatorSessionId: 'ext-coord' })),
      tasks: s.tasks.map((t) => ({ ...t, hostPlaced: true }))
    })
    return h
  }

  it('starts in the current root through worker-start’s default, forks nothing, and a second waits for that folder', async () => {
    const h = outside({ concurrency: 3 })
    await h.loop.run()
    await h.settle()
    expect(h.forked).toEqual([])
    expect(h.handled()).toEqual(['worker-start'])
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    expect(h.startWorker.mock.calls[0][0]).toMatchObject({ taskId: 'tsk_1', worktree: 'current', runCwd: '/p' })
    expect(h.state().runs[0].worktree).toBeUndefined()
    // Two workers in one folder overwrite each other: the second waits for the first, as an external agent's Task does
    expect(h.logs.some((l) => l.includes('task=tsk_2 waits') && l.includes('/p'))).toBe(true)
  })

  it('merges no dependency worktree into the project folder: the Run’s coordinator merges its own', async () => {
    const h = outside()
    const integrate = vi.fn(async () => ({ kind: 'clean' }) as never)
    h.ctx.integrate = integrate
    const s = h.state()
    h.setState({
      ...s,
      tasks: [
        task({ id: 'tsk_0', status: 'completed' }),
        ...s.tasks.filter((t) => t.id !== 'tsk_1').map((t) => ({ ...t, deps: ['tsk_0'] }))
      ],
      dispatches: [
        { id: 'dsp_0', taskId: 'tsk_0', provider: 'claude', accountId: 'accA', sessionId: 's-old', cwd: '/wt-coord', specPath: 'x', startedAt: NOW, endedAt: NOW, outcome: 'succeeded', workerState: 'ready', retained: false }
      ]
    })
    await h.loop.run()
    await h.settle()
    expect(integrate).not.toHaveBeenCalled()
    expect(h.forked).toEqual([])
    expect(h.startWorker.mock.calls[0][0]).toMatchObject({ taskId: 'tsk_2', worktree: 'current' })
  })

  it('a Run Astera hands a coordinator, or one the app drives, still gets its Run worktree first', async () => {
    const handed = outside({}, { coordinatorAccountId: 'accA' })
    await handed.loop.run()
    await handed.settle()
    expect(handed.forked).toHaveLength(1)
    expect(handed.handled().slice(0, 2)).toEqual(['run-worktree-set', 'worker-start'])
    const app = outside({}, { autoDispatch: true })
    await app.loop.run()
    await app.settle()
    expect(app.forked).toHaveLength(1)
    expect(app.startWorker.mock.calls[0][0].worktree).toBe('/wt-forked')
  })
})

// ACP chat coordinator Task 5: a chat coordinator is sent its Run's news as one turn while the chat is free
describe('news to a chat coordinator', () => {
  const CHAT = 'acp_00000000000a'
  const chatRig = (answers: ('sent' | 'busy' | 'ended' | 'gone')[] = [], carried = false) => {
    const h = rig({ coordinatorMail: true })
    const s = h.state()
    h.setState({ ...s, runs: s.runs.map((r) => ({ ...r, coordinatorSessionId: CHAT })) })
    const sends: string[] = []
    const queue = [...answers]
    h.ctx.chat = {
      isChat: (id) => id === CHAT,
      send: async (_id, text) => {
        sends.push(text)
        return queue.shift() ?? 'sent'
      },
      carried: async () => carried
    }
    return { h, sends }
  }

  it('sends the batch as one turn when the chat is ready, then acks it', async () => {
    const { h, sends } = chatRig()
    await h.loop.nudge()
    expect(sends).toHaveLength(1)
    expect(sends[0]).toMatch(/^Astera: 1 new message for Run run_1/)
    expect(h.state().deliveries[0].ackedAt).toBeDefined()
    await h.loop.nudge()
    expect(sends).toHaveLength(1)
    expect(h.typed).toEqual([])
  })

  it('sends nothing while the chat works or shows a permission card, and sends it once when it is free', async () => {
    const { h, sends } = chatRig()
    h.ctx.sessionBusy = () => true
    await h.loop.nudge()
    await h.loop.nudge()
    await h.loop.nudge()
    expect(sends).toEqual([])
    expect(h.state().deliveries).toEqual([])
    h.ctx.sessionBusy = () => false
    await h.loop.nudge()
    expect(sends).toHaveLength(1)
    expect(h.state().deliveries[0].ackedAt).toBeDefined()
  })

  it('a send refused because a person’s turn started first keeps the Delivery for the next pass', async () => {
    const { h, sends } = chatRig(['busy', 'sent'])
    await h.loop.nudge()
    expect(h.state().deliveries[0].ackedAt).toBeUndefined()
    await h.loop.nudge()
    expect(h.state().deliveries[0].ackedAt).toBeDefined()
    expect(sends).toHaveLength(2)
    expect(sends[1]).toBe(sends[0])
  })

  it('a disconnected or closed chat keeps its news', async () => {
    const { h } = chatRig(['ended'])
    await h.loop.nudge()
    const s = h.state()
    expect(s.deliveries[0].ackedAt).toBeUndefined()
    expect(s.messages.find((m) => m.id === 'msg_up')?.deliveryId).toBe(s.deliveries[0].id)
  })

  it('a batch already carried before a restart is acked without a second send', async () => {
    const { h, sends } = chatRig([], true)
    await h.loop.nudge()
    expect(sends).toEqual([])
    expect(h.state().deliveries[0].ackedAt).toBeDefined()
  })

  it('a terminal coordinator’s nudge is unchanged', async () => {
    const { h, sends } = chatRig()
    const s = h.state()
    h.setState({ ...s, runs: s.runs.map((r) => ({ ...r, coordinatorSessionId: 'agt_0123456789ab' })) })
    await h.loop.nudge()
    expect(sends).toEqual([])
    expect(h.typed[0]).toMatch(/unread message/)
  })
})

// Remote short resources design §5.2: on a computer used as a remote the loop fills only the room the Runtime's gate
// gives. What does not fit stays `ready`: no worktree, no Gate, no failure counted, and it starts by itself later.
describe('the Runtime’s gate', () => {
  const DISK: Hold = { why: 'disk', free: 3 * 1024 ** 3, keep: 5 * 1024 ** 3 }
  const held = async (): Promise<Admission> => ({ ok: false, hold: DISK })
  const room = (n: number) => async (): Promise<Admission> => ({ ok: true, room: n })
  const ready = (h: ReturnType<typeof rig>): string[] => h.state().tasks.filter((t) => t.status === 'ready').map((t) => t.id)

  it('starts nothing while the Runtime holds work back: no worker, no worktree, no Gate, no failure', async () => {
    const h = rig({ concurrency: 2, runWithoutWorktree: true })
    h.ctx.admission = held
    await h.loop.run()
    await h.settle()
    expect(h.handled()).toEqual([])
    expect(h.startWorker).not.toHaveBeenCalled()
    expect(h.forked).toEqual([])
    expect(h.state().gates).toEqual([])
    expect(h.state().tasks.map((t) => [t.status, t.consecutiveFailures])).toEqual([['ready', 0], ['ready', 0]])
  })

  it('fills only the room it is given, and the rest waits at the limit', async () => {
    const h = rig({ concurrency: 2 })
    // As the Host's gate answers: one work agent at once, counted over the state as it is
    h.ctx.admission = async () => {
      const open = h.state().dispatches.filter((d) => !d.outcome && !d.endedAt).length
      return open >= 1 ? { ok: false, hold: { why: 'limit', limit: 1, open } } : { ok: true, room: 1 - open }
    }
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    expect(ready(h)).toEqual(['tsk_2'])
    expect(h.state().gates).toEqual([])
    expect(h.logs.filter((m) => m.includes('waits for the Runtime'))).toHaveLength(1)
  })

  it('starts nothing of what another computer handed over and does not ask for any more, until it asks', async () => {
    const h = rig({ concurrency: 2 })
    const s = h.state()
    const placements = [{ key: 'plc_1', jobId: s.jobs[0].id, at: new Date(h.ctx.nowMs() - LEASE_MS - 1).toISOString() }]
    h.setState({ ...s, jobs: s.jobs.map((j) => ({ ...j, placed: { key: 'plc_1', from: 'laptop', base: 'c'.repeat(40) } })), placements })
    for (const admission of [undefined, room(6)]) {
      h.ctx.admission = admission
      await h.loop.run()
      await h.settle()
      expect(h.startWorker).not.toHaveBeenCalled()
    }
    h.setState(askedFor(h.state(), ['plc_1'], new Date(h.ctx.nowMs()).toISOString()))
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(2)
  })

  it('what waited starts by itself once there is room', async () => {
    const h = rig({ concurrency: 2 })
    h.ctx.admission = held
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).not.toHaveBeenCalled()
    h.ctx.admission = room(6)
    await h.loop.run()
    await h.settle()
    expect(h.startWorker).toHaveBeenCalledTimes(2)
    expect(ready(h)).toEqual([])
  })

  it('does not ask the gate on a round with nothing to start', async () => {
    const h = rig()
    const s = h.state()
    h.setState({ ...s, tasks: s.tasks.map((t) => ({ ...t, status: 'completed' as const })) })
    const admission = vi.fn(held)
    h.ctx.admission = admission
    await h.loop.run()
    await h.settle()
    expect(admission).not.toHaveBeenCalled()
  })

  // The command layer's own gate is the one that counts: a start it holds back after the loop's look is a wait
  it('a worker-start the Runtime holds back opens no Gate, and the round goes on to the next slot', async () => {
    const h = rig({ concurrency: 2 })
    let first = true
    h.ctx.handle = (cmd, args) => {
      if (cmd === 'worker-start' && first) {
        first = false
        return Promise.resolve(holdRefusal(DISK))
      }
      return h.real(cmd, args)
    }
    await h.loop.run()
    await h.settle()
    expect(h.handled().filter((c) => c === 'gate-create')).toEqual([])
    expect(h.state().gates).toEqual([])
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    expect(ready(h)).toEqual(['tsk_1'])
    expect(h.state().tasks.find((t) => t.id === 'tsk_1')?.consecutiveFailures).toBe(0)
  })

  it('says once that work waits, however many rounds it waits through, and once when it goes on', async () => {
    const h = rig({ concurrency: 2 })
    h.ctx.admission = held
    for (let i = 0; i < 3; i++) {
      await h.loop.run()
      await h.settle()
    }
    expect(h.logs.filter((m) => m.includes('waits for the Runtime'))).toHaveLength(1)
    expect(h.logs.find((m) => m.includes('waits for the Runtime'))).toContain('3 GB free')
    h.ctx.admission = room(6)
    await h.loop.run()
    await h.settle()
    expect(h.logs.filter((m) => m.includes('the Runtime has room again'))).toHaveLength(1)
  })

  it('a Task asked for by name is told why it waits, with the code a caller reads', async () => {
    const h = rig()
    h.ctx.admission = held
    const r = await h.loop.dispatchOne('tsk_1')
    expect(r).toEqual(holdRefusal(DISK))
    expect((r.body as { code: string }).code).toBe(HOLDS_WORK)
    expect(h.startWorker).not.toHaveBeenCalled()
    await h.settle()
  })

  it('a Task asked for by name that the command layer holds back answers that hold, not "not placed"', async () => {
    const h = rig()
    h.ctx.handle = (cmd, args) => (cmd === 'worker-start' ? Promise.resolve(holdRefusal(DISK)) : h.real(cmd, args))
    const r = await h.loop.dispatchOne('tsk_1')
    expect(r).toEqual(holdRefusal(DISK))
    await h.settle()
  })
})

// several-remotes design §11: a Task another computer works goes there through the same loop, by a door of its own
describe('a Task another computer works', () => {
  const COMMIT = 'c'.repeat(40)
  const REMOTE = { runtimeId: 'rt_box', accountIds: ['acc_box'], by: 'agent' as const }
  const placedRig = (o: RigOpts & { driven?: true } = {}) => {
    const h = rig(o)
    const s = h.state()
    h.setState({
      ...s,
      jobs: s.jobs.map((j) => ({ ...j, computers: { here: true, remotes: [{ runtimeId: 'rt_box', projectId: 'prj' }] }, ...(o.driven ? { autoDispatch: undefined } : {}) })),
      runs: s.runs.map((r) => ({ ...r, ...(o.driven ? { coordinatorSessionId: 'coord-1' } : {}) })),
      tasks: s.tasks.map((t) => (t.id === 'tsk_1' ? { ...t, accountIds: undefined, placement: REMOTE } : t))
    })
    const asked: { root: string; ends: unknown[] }[] = []
    const remote = { up: true, asked: [] as string[], started: asked, refuse: null as StartRefused | null }
    h.ctx.remotes = {
      answers: (id) => (remote.asked.push(id), remote.up),
      nameOf: async () => 'build-box',
      startCommit: async (root, ends) => {
        asked.push({ root, ends })
        if (remote.refuse) throw remote.refuse
        return COMMIT
      }
    }
    return { h, remote, run: async () => (await h.loop.run(), await h.settle()) }
  }

  it('is started through remote-work-start at the commit its Run stands on, the Run worktree made first', async () => {
    const { h, remote, run } = placedRig({ runWithoutWorktree: true })
    await run()
    expect(h.handled().slice(0, 2)).toEqual(['run-worktree-set', 'remote-work-start'])
    expect(remote.started).toEqual([{ root: '/wt-forked', ends: [] }])
    expect(h.state().dispatches.find((x) => x.taskId === 'tsk_1')).toMatchObject({
      cwd: '/wt-forked', accountId: '', remote: { runtimeId: 'rt_box', computer: 'build-box', base: COMMIT, phase: 'sending', key: expect.stringMatching(/^plc_[0-9a-f]{32}$/) }
    })
    expect(h.state().gates).toEqual([])
  })

  it('waits, and gives its place to another, while its computer does not answer', async () => {
    const { h, remote, run } = placedRig()
    remote.up = false
    await run()
    expect(h.handled()).toEqual(['worker-start'])
    expect(h.state().tasks.map((t) => [t.id, t.status])).toEqual([['tsk_1', 'ready'], ['tsk_2', 'dispatched']])
    expect(remote.asked).toContain('rt_box')
    expect(h.state().gates).toEqual([])
  })

  it('asks no computer for a Run that places nothing now, and waits where no remote is carried', async () => {
    const { h, remote, run } = placedRig()
    h.setState({ ...h.state(), runs: h.state().runs.map((r) => ({ ...r, paused: true })) })
    await run()
    expect(remote.asked).toEqual([])
    h.setState({ ...h.state(), runs: h.state().runs.map((r) => ({ ...r, paused: undefined })) })
    h.ctx.remotes = undefined
    await run()
    expect(h.handled()).toEqual(['worker-start'])
  })

  // A round takes a while: a commit is made, folders are, accounts are read. A person may press stop meanwhile
  it('starts nothing in a Run that was stopped while the round was under way, and asks a person nothing', async () => {
    const pause = (h: ReturnType<typeof placedRig>['h']): void => h.setState({ ...h.state(), runs: h.state().runs.map((r) => ({ ...r, paused: true })) })
    const there = placedRig({ concurrency: 2 })
    there.h.ctx.remotes!.startCommit = async () => (pause(there.h), COMMIT)
    await there.run()
    // The Task of this computer, whose turn came after it, no more than the one that was being prepared
    expect(there.h.handled()).toEqual([])
    expect(there.h.state().gates).toEqual([])
    expect(there.h.state().tasks.map((t) => t.status)).toEqual(['ready', 'ready'])
    const asked = placedRig()
    asked.h.ctx.remotes!.startCommit = async () => (pause(asked.h), COMMIT)
    expect(await asked.h.loop.dispatchOne('tsk_1')).toMatchObject({ status: 409, body: { error: expect.stringContaining('was stopped') } })
  })

  it('needs no room at this computer’s own gate', async () => {
    const { h, run } = placedRig({ concurrency: 2 })
    h.ctx.admission = async () => ({ ok: false, hold: { why: 'disk', freeGb: 1, needGb: 10 } as never })
    await run()
    expect(h.handled()).toEqual(['remote-work-start'])
  })

  it('is placed on request too, and not while its computer does not answer', async () => {
    const { h, remote } = placedRig()
    remote.up = false
    expect(await h.loop.dispatchOne('tsk_1')).toMatchObject({ status: 409, body: { error: expect.stringContaining('build-box does not answer') } })
    remote.up = true
    expect((await h.loop.dispatchOne('tsk_1')).status).toBe(200)
    expect(h.handled()).toContain('remote-work-start')
  })

  const clash = new StartRefused('START_CONFLICT', 'a.ts conflicts', [{ branch: 'a', commit: COMMIT }])
  it('has an agent here merge first what it builds on, on the accounts of the latest Task that ran here', async () => {
    const { h, remote, run } = placedRig()
    const s = h.state()
    h.setState({ ...s, tasks: s.tasks.map((t) => (t.id === 'tsk_2' ? { ...t, status: 'completed' as const } : t)) })
    remote.refuse = clash
    await run()
    const merge = h.state().tasks.find((t) => t.parentId === 'tsk_1')
    expect(merge).toMatchObject({ accountIds: ['accA'], spec: expect.stringContaining('a.ts conflicts') })
    expect(h.handled()).not.toContain('remote-work-start')
    // And waits for it, asking git nothing more
    remote.started.length = 0
    await run()
    expect(remote.started).toEqual([])
  })

  it('puts the conflict to a person when nothing ran on an account here, and a start that cannot be read', async () => {
    const { h, remote, run } = placedRig()
    h.setState({ ...h.state(), tasks: h.state().tasks.filter((t) => t.id === 'tsk_1') })
    remote.refuse = clash
    await run()
    expect(h.state().gates.map((g) => g.taskId)).toEqual(['tsk_1'])
    const other = placedRig()
    other.remote.refuse = new StartRefused('START_UNREADABLE', 'git did not say')
    await other.run()
    expect(other.h.state().gates.find((g) => g.taskId === 'tsk_1')?.question).toContain('git did not say')
  })

  it('waits while the folder it starts from is being merged into', async () => {
    const { h, remote, run } = placedRig()
    remote.refuse = new StartRefused('START_BUSY', 'a worker works there')
    await run()
    expect(h.handled()).not.toContain('remote-work-start')
    expect(h.state().gates).toEqual([])
  })

  it('in a Run its coordinator drives, tells the coordinator of a conflict once and stays ready', async () => {
    const { h, remote, run } = placedRig({ driven: true })
    remote.refuse = clash
    await run()
    await run()
    const said = h.state().messages.filter((m) => m.taskId === 'tsk_1')
    expect(said).toMatchObject([{ type: 'escalation', body: expect.stringContaining('task-create --parent tsk_1') }])
    expect(said[0].body).toContain('a.ts conflicts')
    expect(h.state().tasks.find((t) => t.id === 'tsk_1')?.status).toBe('ready')
    expect(h.state().tasks.some((t) => t.parentId === 'tsk_1')).toBe(false)
    expect(h.state().gates).toEqual([])
    remote.refuse = null
    await run()
    expect(h.handled()).toContain('remote-work-start')
  })
})
