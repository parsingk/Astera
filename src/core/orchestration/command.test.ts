import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acpStartRefusal, handleCommand, handleExit, PENDING_START_WINDOW_MS, type HostSession, type OrchServerDeps, type SessionScreen } from './command'
import type { McpAccess } from '../types'
import { launchRefusalError, type LaunchRefusal, type LaunchRefusalCode } from '../agents/launchGate'
import { observeStopEnd } from './cancelTask'
import type { ChangedFile } from '../git/changes'
import { SPAWN_DEADLINE_MS } from '../host/unresponsive'
import { APP_CALLER, HOST_CALLER } from '../host/driver'
import { ensureProject } from './projects'
import { RepairNeeded } from '../settings/repairNeeded'
import type { BlockedReason } from '../publicContract'
import { absPath } from '../testPaths'
import { PTY_LOST_SIGHT_EXIT_CODE } from '../sessions/pty'
import { DEFAULT_IDLE_WAIT_TIMEOUT_MS, OrchCoordinator, type CoordinatorDeps } from './exec/coordinator'
import { StartRefused } from './exec/startCommit'
import { refusedBeforeActing } from '../host/orchProtocol'
import { OrchestrationStore } from './store'
import {
  applyValidationResult,
  attachCoordinator,
  blockForValidation,
  createGate,
  emptyState,
  openDispatch,
  openReviewDispatch,
  rekeyDispatch,
  type OrchState
} from './state'
import { TaskValidator } from './exec/validator'
import { TAIL_EMPTY, TAIL_UNTRACKED } from './exec/tail'
import { FAILURE_LIMIT, MAX_REVIEW_ROUNDS, type CheckResult, type Dispatch, type Job, type JobRun, type Project, type Task } from './types'
import { parseArgs } from './cliArgs'
import { publicFor } from './cliPublic'
import { startEnds } from './integrate'
import { withEvidence } from './remotePlacement'
import { lifecycleToStart, slotsToFill } from './schedule'
import { humanFor, stateWord } from './cliHuman'
import { DIFFERENT_MODEL_REFUSAL } from './reviewer'
import { outcomeOf, runningRunCount } from './running'
import { isQueueableReport } from './pendingReports'
import { DEFAULT_BLOCKING_SEVERITY, checkConfigIdsOf } from './convergence'
import { createCheckWaits } from './checkWaits'
import { coordinatorReleaseOf } from './exec/releaseDefer'
import { deriveEvents } from '../continuity/events'
import type { ChatAnswerResult, ChatPrompt, ChatPromptList } from '../sessions/chatRead'
import type { GhResult } from '../github/gh'
import type { CommitSummary } from '../github/fill'
import type { RunGitHubState } from '../github/lifecycle'
import type { PrCreateRequest, PrCreateResult } from '../github/prCreate'
import { parseIssue } from '../github/issue'
import { issueContext } from '../github/issueSource'
import { sourcedObjective } from '../sources/objective'
import type { AgentProfile } from '../agentProfiles/types'
import { readAgentProfiles, writeAgentProfiles } from '../agentProfiles/store'
import { createHostAgents } from '../../host/agents'
import type { ExternalReviewer } from '../settings/externalReviewers'
import type { ProcFactory } from '../sessions/proc'
import type { checkAgentVersion } from '../acp/version'
import type { probeReviewer } from '../acp/probe'
import { createReviewStarter } from './exec/review'
import type { LaunchGate } from '../agents/launchGate'

/** The launch gate these tests start through: each registration confirmed, nothing to add to its environment. */
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }

const NOW = '2026-08-04T00:00:00.000Z'

// 실제 파일시스템을 쓰는 통합 테스트(아래 'worker-start × OrchCoordinator' 블록)를 위한
// 임시 디렉토리 — RunConfigStore.test.ts 선례와 같은 패턴. 다른 describe들은 이 dir을 쓰지
// 않고 기존처럼 하드코딩된 'D:/p' 문자열을 그대로 쓴다(실제 fs를 건드리지 않는 mock이라 안전).
let dir: string
/** 배선이 주입하는 spec 디렉토리 — **워커 cwd 밖**이다 */
let specsDir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-orchsrv-'))
  specsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-orchsrvspec-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
  await fs.rm(specsDir, { recursive: true, force: true })
})

const makeDeps = (initial: OrchState = emptyState()): OrchServerDeps & { state: OrchState } => {
  const box = { state: initial }
  return {
    state: box.state,
    getState: () => box.state,
    setState: async (next) => {
      box.state = next
    },
    startWorker: async () => ({ sessionId: 'sess1', cwd: 'D:/p', specPath: 'D:/p/orch/specs/a.md' }),
    releaseWorker: async () => {},
    listAccounts: () => [{ id: 'acc1', label: '계정1', provider: 'codex' }],
    readWorker: async () => 'output',
    now: () => NOW
  } as OrchServerDeps & { state: OrchState }
}

const call = (
  deps: OrchServerDeps,
  cmd: string,
  args: Record<string, unknown> = {},
  sessionId = 'coordinator'
): Promise<{ status: number; body: unknown }> => handleCommand(deps, { sessionId }, cmd, args)

describe('handleCommand — 기본', () => {
  // **오케스트레이션에는 켜고 끄는 값이 없다.** Astera 가 늘 갖고 있는 기능이므로, 이 층에는
  // 그것을 묻는 dep 자체가 없다 — makeDeps 에도 없고, 그래서 이 호출은 거절되지 않는다.
  it('꺼져 있음을 물어볼 자리가 없다 — 명령은 그냥 돈다', async () => {
    const r = await call(makeDeps(), 'run-create', { objective: 'o', cwd: 'D:/p' })
    expect(r.status).toBe(200)
  })
  // **없는 명령과 없는 id 는 다른 일이다**(공개 CLI 설계 §8). 501 은 CLI 쪽에서
  // VERSION_MISMATCH(9) 로 떨어지고, 404 는 NOT_FOUND(4) 로 떨어진다.
  it('알 수 없는 명령은 501 이다 — 없는 id 의 404 와 가른다', async () => {
    const r = await call(makeDeps(), 'no-such-command')
    expect(r.status).toBe(501)
    expect((await call(makeDeps(), 'jobs-get', { id: 'nope' })).status).toBe(404)
  })
  it('run-create가 Run을 만들고 id를 돌려준다', async () => {
    const deps = makeDeps()
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    expect(r.status).toBe(200)
    expect(deps.getState().runs).toHaveLength(1)
  })
  it('필수 인자가 없으면 400을 낸다', async () => {
    const r = await call(makeDeps(), 'run-create', {})
    expect(r.status).toBe(400)
  })
  it('run-create 가 등록된 프로젝트에 Run 을 매단다', async () => {
    const reg = ensureProject(emptyState(), { path: absPath('proj'), now: NOW })
    const deps = makeDeps(reg.state)
    const r = await call(deps, 'run-create', { objective: 'o', cwd: absPath('proj') })
    expect(r.status).toBe(200)
    expect(deps.getState().jobs[0].projectId).toBe(reg.project.id)
  })
  // **등록은 여기서 하지 않는다.** 이 명령은 CLI 로도 불리고, 코디네이터가 워크트리 안에서 부른
  // run-create 가 그 워크트리를 프로젝트로 등록해 버리면 목록이 작업 폴더로 오염된다
  it('run-create 는 모르는 경로를 프로젝트로 등록하지 않는다', async () => {
    const deps = makeDeps()
    const r = await call(deps, 'run-create', { objective: 'o', cwd: absPath('nowhere') })
    expect(r.status).toBe(200)
    expect(deps.getState().projects).toEqual([])
    expect(deps.getState().jobs[0].projectId).toBeUndefined()
  })
  it('run-create 가 concurrency·auto 를 Run 에 싣는다', async () => {
    const r = await call(makeDeps(), 'run-create', {
      objective: '무언가',
      cwd: '/p',
      concurrency: 5,
      auto: true
    })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ concurrency: 5, autoDispatch: true })
    // provider 는 이제 Run 의 것이 아니다 — Task 의 계정이 정한다(Task.accountIds)
    expect(r.body).not.toHaveProperty('provider')
  })
  it('run-create 에 셋이 없으면 Run 에도 없다 — 옛 동작이 그대로다', async () => {
    const r = await call(makeDeps(), 'run-create', { objective: '무언가', cwd: '/p' })
    expect(r.body).not.toHaveProperty('provider')
    expect(r.body).not.toHaveProperty('concurrency')
    expect(r.body).not.toHaveProperty('autoDispatch')
  })
  it('concurrency 가 1 미만이거나 정수가 아니면 거절한다', async () => {
    const r = await call(makeDeps(), 'run-create', { objective: 'x', cwd: '/p', concurrency: 0 })
    expect(r.status).toBe(400)
  })
  // 조용히 무시하지 않는 이유: 이 플래그를 보내는 호출자는 "이 Run 은 이 CLI 로 돈다"고 믿고
  // 있고, 무시하면 그 믿음이 틀렸다는 것을 알 방법이 없다. 값이 맞는 provider 여도 거절한다 —
  // 옮길 자리가 없기 때문이다(한 Run 에 두 provider 의 Task 가 섞일 수 있다).
  it('run-create 는 provider 를 더 받지 않는다 — 값이 맞아도 거절한다', async () => {
    for (const provider of ['claude', 'codex', 'gpt']) {
      const r = await call(makeDeps(), 'run-create', { objective: 'x', cwd: '/p', provider })
      expect(r.status).toBe(400)
      expect(String((r.body as { error?: string }).error)).toContain('--provider is no longer accepted')
    }
  })
  it('run-create 가 schedule 을 담아 템플릿을 만든다', async () => {
    const deps = makeDeps()
    const r = await call(deps, 'run-create', {
      objective: '매일 점검',
      cwd: 'D:/p',
      schedule: { kind: 'daily', time: '09:00' }
    })
    expect(r.status).toBe(200)
    expect(deps.getState().jobs[0].schedule).toEqual({ kind: 'daily', time: '09:00' })
  })

  // 예약은 자신이 돌지 않는다. auto 를 함께 받았더라도 템플릿에는 켜지 않는다 — 켜면
  // slotsToFill 의 방어에 기대게 되고, 그 방어는 손으로 고친 파일을 위한 것이다
  it('예약 Run 에는 autoDispatch 를 켜지 않는다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      schedule: { kind: 'daily', time: '09:00' }
    })
    expect(deps.getState().jobs[0].autoDispatch).toBeUndefined()
  })

  it('잘못된 schedule 은 400 으로 거절한다', async () => {
    const r = await call(makeDeps(), 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      schedule: { kind: 'daily', time: '25:00' }
    })
    expect(r.status).toBe(400)
  })

  it('schedule 이 없으면 평범한 Run 이다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true })
    expect(deps.getState().jobs[0].schedule).toBeUndefined()
    expect(deps.getState().jobs[0].autoDispatch).toBe(true)
  })
})

describe('handleCommand — 역할 인가', () => {
  /** worker-start까지 진행해 sess1이 워커인 상태를 만든다 */
  const seedWorker = async (): Promise<OrchServerDeps> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    return deps
  }

  it('워커 세션은 worker-start를 부를 수 없다 — 중첩 오케스트레이션 차단', async () => {
    const deps = await seedWorker()
    const r = await call(deps, 'worker-start', { taskId: 'x' }, 'sess1')
    expect(r.status).toBe(403)
  })
  it('워커 세션은 task-create·run-create·reset·gate-create를 부를 수 없다', async () => {
    const deps = await seedWorker()
    for (const cmd of ['task-create', 'run-create', 'reset', 'gate-create']) {
      expect((await call(deps, cmd, {}, 'sess1')).status).toBe(403)
    }
  })
  // GitHub lifecycle G3c2 (design §7.1): a worker session does not write to GitHub through Astera
  it('a worker session cannot write to GitHub through Astera, before any gh call', async () => {
    const deps = await seedWorker()
    const gh = vi.fn(async () => ({ ok: true, stdout: '', stderr: '' }))
    deps.github = { run: gh } as never
    const cases: [string, Record<string, unknown>][] = [
      ['github-pr-create', { run: 'run_x' }],
      ['github-ci-rerun', { project: 'p', runId: 1 }],
      ['jobs-create-from-issue', { project: 'p', issue: 3 }],
      ['jobs-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true }],
      ['jobs-create-from-source', { source: 'github', item: '3', project: 'p', githubLifecycle: true }],
      // Final review M4: the same Job as jobs-create-from-issue, refused the same way and as early
      ['jobs-create-from-source', { source: 'github', item: '3', project: 'p' }],
      // G5c: carrying a Run through GitHub again is a GitHub write too
      ['runs-reconverge', { id: 'run_x' }]
    ]
    for (const [cmd, args] of cases) {
      const r = await call(deps, cmd, args, 'sess1')
      expect(r.status, cmd).toBe(403)
      expect((r.body as { error: string }).error, cmd).toBe(`worker sessions cannot write to GitHub: ${cmd} is the coordinator's or the person's`)
    }
    expect(gh).not.toHaveBeenCalled()
  })

  it('the coordinator, the app and a shell are not refused GitHub writes by that check', async () => {
    const deps = await seedWorker()
    for (const sessionId of ['coordinator', APP_CALLER, ''])
      expect((await call(deps, 'github-ci-rerun', { project: 'p', runId: 1 }, sessionId)).body).not.toMatchObject({ error: expect.stringContaining('worker sessions cannot write to GitHub') })
  })

  it('워커 세션은 자기 send·ask를 부를 수 있다', async () => {
    const deps = await seedWorker()
    const d = deps.getState().dispatches[0]
    const r = await call(
      deps,
      'send',
      {
        type: 'worker_done',
        taskId: d.taskId,
        dispatchId: d.id,
        outcome: 'succeeded',
        subject: 'a',
        body: 'b'
      },
      'sess1'
    )
    expect(r.status).toBe(200)
  })
  it('워커 세션은 다른 dispatch로 보고할 수 없다', async () => {
    const deps = await seedWorker()
    const r = await call(
      deps,
      'send',
      {
        type: 'worker_done',
        taskId: 'tsk_other',
        dispatchId: 'dsp_other',
        outcome: 'succeeded',
        subject: 'a',
        body: 'b'
      },
      'sess1'
    )
    expect(r.status).toBe(403)
  })
  it('오케스트레이터 세션은 모든 명령을 부를 수 있다', async () => {
    const deps = await seedWorker()
    expect((await call(deps, 'tasks-list', {})).status).toBe(200)
    expect((await call(deps, 'accounts', {})).status).toBe(200)
  })
})

describe('handleCommand — 롤링이 세션을 rekey 한 뒤 (worker-rolling-phase-1a)', () => {
  /** worker-start까지 진행해 sess1이 워커인 상태를 만든다 (위 seedWorker와 동일한 절차) */
  const seedWorker = async (): Promise<OrchServerDeps> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    return deps
  }

  it('rekey 된 세션의 worker_done 이 Task 를 정상적으로 마무리한다 — 이 브랜치의 존재 이유', async () => {
    const deps = await seedWorker()
    const d = deps.getState().dispatches[0]
    // sess1 -> sess2 로 롤 — OrchRollTap.onRolled 가 실제로 하는 일을 여기서는 직접 부른다
    // (rollTap.test.ts 가 그 함수 자체를 이미 pin 한다. 여기서는 그 결과가 handleCommand 의
    // send/worker_done 경로와 맞물리는지를 본다).
    const rekeyed = rekeyDispatch(
      deps.getState(),
      { oldSessionId: 'sess1', newSessionId: 'sess2', accountId: 'acc2' },
      NOW
    )
    if (!rekeyed.ok) throw new Error(`expected ok, got ${rekeyed.error}`)
    await deps.setState(rekeyed.state)

    const r = await call(
      deps,
      'send',
      {
        type: 'worker_done',
        taskId: d.taskId,
        dispatchId: d.id,
        outcome: 'succeeded',
        subject: 'a',
        body: 'b'
      },
      'sess2' // 옛 sessionId(sess1)가 아니라 rekey 된 새 세션으로 보고한다
    )
    expect(r.status).toBe(200)
    const closed = deps.getState().dispatches.find((x) => x.id === d.id)
    expect(closed?.outcome).toBe('succeeded')
    expect(closed?.endedAt).toBeDefined()
    const task = deps.getState().tasks.find((t) => t.id === d.taskId)
    expect(task?.status).toBe('completed')
  })

  it('rekey 되지 않은 새 세션 id는 워커로 인식되지 않는다 — COORDINATOR_ONLY 를 부를 수 있다(해저드)', async () => {
    const deps = await seedWorker()
    // handleCommand 는 caller.sessionId 가 dispatches.find(d => d.sessionId === caller.sessionId) 로
    // 걸리는지로 워커 여부를 정한다. 'sess2'는 롤이 만든 새 세션 id 라고 해도, rekeyDispatch 가 아직
    // 부르지 않았으면 어떤 Dispatch 도 그 값을 sessionId 로 갖지 않는다 — 즉 워커로 인식되지 않고
    // COORDINATOR_ONLY 가드가 적용되지 않는다.
    const before = await call(deps, 'run-create', { objective: 'o2', cwd: 'D:/p' }, 'sess2')
    expect(before.status).toBe(200) // 거부되지 않는다 — 이것이 이 브랜치가 막으려는 결함이다

    const rekeyed = rekeyDispatch(
      deps.getState(),
      { oldSessionId: 'sess1', newSessionId: 'sess2', accountId: 'acc2' },
      NOW
    )
    if (!rekeyed.ok) throw new Error(`expected ok, got ${rekeyed.error}`)
    await deps.setState(rekeyed.state)

    // rekey 된 뒤에는 'sess2'가 그 Dispatch의 sessionId이므로 워커로 인식되어 같은 명령이 막힌다
    const after = await call(deps, 'run-create', { objective: 'o3', cwd: 'D:/p' }, 'sess2')
    expect(after.status).toBe(403)
  })
})

describe('handleCommand — 역할 인가 (완료 후에도 워커)', () => {
  /** worker-start까지 진행해 sess1이 워커인 상태를 만든다 (위 seedWorker와 동일한 절차) */
  const seedWorker = async (): Promise<OrchServerDeps> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    return deps
  }

  it('worker_done을 보낸 직후에도 같은 세션은 계속 워커다 — 코디네이터 명령이 거부된다', async () => {
    const deps = await seedWorker()
    const d = deps.getState().dispatches[0]
    const done = await call(
      deps,
      'send',
      {
        type: 'worker_done',
        taskId: d.taskId,
        dispatchId: d.id,
        outcome: 'succeeded',
        subject: 'a',
        body: 'b'
      },
      'sess1'
    )
    expect(done.status).toBe(200)
    for (const cmd of ['task-create', 'run-create', 'worker-start', 'gate-create', 'reset']) {
      expect((await call(deps, cmd, {}, 'sess1')).status).toBe(403)
    }
  })
})

describe('session-task-*', () => {
  type SessionTasks = NonNullable<OrchServerDeps['sessionTasks']>

  // A stand-in for WorkUnitCollector.startTask/completeTask/cancelTask — records nothing on its
  // own, just answers whatever the test asks it to.
  const makeSessionTasks = (overrides: Partial<SessionTasks> = {}): SessionTasks => ({
    start: overrides.start ?? (async () => ({ ok: true, id: 'wu_1' })),
    complete: overrides.complete ?? (async () => ({ ok: true, id: 'wu_1' })),
    cancel: overrides.cancel ?? (async () => ({ ok: true, id: 'wu_1' }))
  })

  /** Runs through worker-start so sess1 becomes a worker (same procedure as seedWorker above) */
  const seedWorker = async (deps: OrchServerDeps): Promise<void> => {
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
  }

  it('추적이 켜져 있으면 받는다', async () => {
    const deps = {
      ...makeDeps(),
      trackingEnabled: () => true,
      sessionTasks: makeSessionTasks()
    }
    const r = await call(deps, 'session-task-start', { objective: '인증 리팩터' })
    expect(r.status).toBe(200)
  })

  it('추적이 꺼져 있으면 거절한다', async () => {
    const deps = { ...makeDeps(), trackingEnabled: () => false }
    const r = await call(deps, 'session-task-start', { objective: '인증 리팩터' })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('tracking')
  })

  it('워커 세션은 세 명령을 다 못 부른다 — Run 이 이미 그 일을 기록한다', async () => {
    const deps = { ...makeDeps(), trackingEnabled: () => true, sessionTasks: makeSessionTasks() }
    await seedWorker(deps)
    for (const cmd of ['session-task-start', 'session-task-complete', 'session-task-cancel']) {
      const r = await call(deps, cmd, { objective: 'x' }, 'sess1')
      expect(r.status).toBe(403)
    }
  })

  // isWorker alone misses this: a Run's coordinator session never holds a dispatch, so it passed
  // the worker check and could declare a session task on top of the record its own Run already
  // writes when it finishes (onRunFinished) — the same double-recording the worker check exists to
  // block, one level up. trackingEnabled and sessionTasks are both truthy here on purpose: a missing
  // isRunCoordinator check must be the only way this test can fail, not some unrelated 409/409.
  it('Run 코디네이터 세션도 세 명령을 다 못 부른다 — 그 Run 이 이미 그 일을 기록한다', async () => {
    const deps = { ...makeDeps(), trackingEnabled: () => true, sessionTasks: makeSessionTasks() }
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const attached = attachCoordinator(deps.getState(), { runId, sessionId: 'sess1' })
    if (!attached.ok) throw new Error(attached.error)
    await deps.setState(attached.state)
    for (const cmd of ['session-task-start', 'session-task-complete', 'session-task-cancel']) {
      const r = await call(deps, cmd, { objective: 'x' }, 'sess1')
      expect(r.status).toBe(403)
    }
  })

  // v1.3.10 denied a session its own /astera-task for as long as it lived, once it had coordinated a
  // single Run: coordinatorSessionId is cleared only when the session itself disappears, never when
  // its Run finishes. The rule is meant to stop one piece of work being recorded twice while a Run is
  // in flight — after it lands, whatever that session does next is different work.
  it('Run 이 끝난 뒤에는 같은 세션이 자기 작업을 다시 선언할 수 있다', async () => {
    const deps = { ...makeDeps(), trackingEnabled: () => true, sessionTasks: makeSessionTasks() }
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    const attached = attachCoordinator(deps.getState(), { runId, sessionId: 'sess1' })
    if (!attached.ok) throw new Error(attached.error)
    await deps.setState(attached.state)

    // While the Run is running, denied — the Run will record this work itself
    expect((await call(deps, 'session-task-start', { objective: 'x' }, 'sess1')).status).toBe(403)

    // The Run lands. coordinatorSessionId still points at sess1, and that must stop mattering
    await call(deps, 'task-update', { id: taskId, status: 'completed' })
    expect(deps.getState().runs.find((r) => r.id === runId)!.coordinatorSessionId).toBe('sess1')
    for (const cmd of ['session-task-start', 'session-task-complete', 'session-task-cancel']) {
      expect((await call(deps, cmd, { objective: 'x' }, 'sess1')).status).toBe(200)
    }
  })

  it('session-task-start 가 목표를 넘기고 중단된 앞 작업의 id 를 돌려준다', async () => {
    const start = vi.fn<SessionTasks['start']>(async () => ({
      ok: true,
      id: 'wu_new',
      interruptedId: 'wu_old'
    }))
    const deps = {
      ...makeDeps(),
      trackingEnabled: () => true,
      sessionTasks: makeSessionTasks({ start })
    }
    const r = await call(deps, 'session-task-start', { objective: '인증 리팩터' }, 'sess9')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ id: 'wu_new', interruptedId: 'wu_old' })
    expect(start).toHaveBeenCalledWith('sess9', '인증 리팩터')
  })

  it('목표가 비면 거절한다', async () => {
    const deps = { ...makeDeps(), trackingEnabled: () => true, sessionTasks: makeSessionTasks() }
    expect((await call(deps, 'session-task-start', {})).status).toBe(400)
    expect((await call(deps, 'session-task-start', { objective: '   ' })).status).toBe(400)
  })

  it('session-task-complete 가 --check 를 구조화된 값으로 넘긴다', async () => {
    const complete = vi.fn<SessionTasks['complete']>(async () => ({ ok: true, id: 'wu_1' }))
    const deps = {
      ...makeDeps(),
      trackingEnabled: () => true,
      sessionTasks: makeSessionTasks({ complete })
    }
    const r = await call(
      deps,
      'session-task-complete',
      { check: ['tests=passed', 'build=skipped'], summary: '요약' },
      'sess9'
    )
    expect(r.status).toBe(200)
    expect(complete).toHaveBeenCalledWith('sess9', {
      source: 'agent',
      checks: [
        { name: 'tests', status: 'passed' },
        { name: 'build', status: 'skipped' }
      ],
      summary: '요약'
    })
  })

  it('닫힌 집합 밖의 검사 상태는 거절한다', async () => {
    const complete = vi.fn<SessionTasks['complete']>(async () => ({ ok: true, id: 'wu_1' }))
    const deps = {
      ...makeDeps(),
      trackingEnabled: () => true,
      sessionTasks: makeSessionTasks({ complete })
    }
    const r = await call(deps, 'session-task-complete', { check: ['tests=maybe'] })
    expect(r.status).toBe(400)
    expect(complete).not.toHaveBeenCalled()
  })

  it('열린 작업이 없으면 session-task-complete 는 아무것도 만들지 않는다', async () => {
    const complete = vi.fn<SessionTasks['complete']>(async () => ({
      ok: false,
      reason: 'NO_ACTIVE_TASK'
    }))
    const deps = {
      ...makeDeps(),
      trackingEnabled: () => true,
      sessionTasks: makeSessionTasks({ complete })
    }
    const before = deps.getState()
    const r = await call(deps, 'session-task-complete', {})
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('/astera-task')
    expect(deps.getState()).toBe(before)
  })

  it('session-task-cancel 이 사유를 넘긴다', async () => {
    const cancel = vi.fn<SessionTasks['cancel']>(async () => ({ ok: true, id: 'wu_1' }))
    const deps = {
      ...makeDeps(),
      trackingEnabled: () => true,
      sessionTasks: makeSessionTasks({ cancel })
    }
    const r = await call(deps, 'session-task-cancel', { reason: '더 이상 필요 없음' }, 'sess9')
    expect(r.status).toBe(200)
    expect(cancel).toHaveBeenCalledWith('sess9', '더 이상 필요 없음')
  })
})

describe('handleCommand — worker_done 재전송 멱등성 (§8) — 소유권과 유효성 분리', () => {
  /** worker-start까지 진행해 sess1이 워커인 상태를 만든다 */
  const seedWorker = async (): Promise<OrchServerDeps> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    return deps
  }

  it('자기 dispatchId로 worker_done을 두 번 보내면 두 번째는 alreadyReported다(403이 아니다)', async () => {
    const deps = await seedWorker()
    const d = deps.getState().dispatches[0]
    const resend = {
      type: 'worker_done',
      taskId: d.taskId,
      dispatchId: d.id,
      outcome: 'succeeded',
      subject: 'a',
      body: 'b'
    }
    const first = await call(deps, 'send', resend, 'sess1')
    expect(first.status).toBe(200)
    expect(first.body).toBe('accepted')
    const second = await call(deps, 'send', resend, 'sess1')
    expect(second.status).toBe(200)
    expect(second.body).toBe('alreadyReported')
  })

  it('dispatch가 닫힌 워커 세션의 send --type worker_done 재전송은 크래시 없이 응답한다', async () => {
    const deps = await seedWorker()
    const d = deps.getState().dispatches[0]
    const resend = {
      type: 'worker_done',
      taskId: d.taskId,
      dispatchId: d.id,
      outcome: 'succeeded',
      subject: 'a',
      body: 'b'
    }
    await call(deps, 'send', resend, 'sess1') // 첫 번째 — 이 dispatch를 닫는다
    let thrown: unknown = null
    let r: { status: number; body: unknown } | undefined
    try {
      r = await call(deps, 'send', resend, 'sess1') // 두 번째 — 이미 닫힌 자기 dispatch로 재전송
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeNull()
    expect(r?.status).toBe(200)
  })

  it('dispatch가 닫힌 워커 세션이 ask를 불러도 크래시 없이 거부 응답한다', async () => {
    const deps = await seedWorker()
    const d = deps.getState().dispatches[0]
    await call(
      deps,
      'send',
      {
        type: 'worker_done',
        taskId: d.taskId,
        dispatchId: d.id,
        outcome: 'succeeded',
        subject: 'a',
        body: 'b'
      },
      'sess1'
    )
    let thrown: unknown = null
    let r: { status: number; body: unknown } | undefined
    try {
      r = await call(deps, 'ask', { taskId: d.taskId, dispatchId: d.id, question: 'q?' }, 'sess1')
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeNull()
    // 서버가 미리 403을 내지 않는다 — createQuestion까지 보내 'dispatch already settled'로
    // 거부되는 것이 더 정확한 에러다(닫힌 자기 dispatch이므로 소유권은 있다).
    expect(r?.status).toBe(400)
    expect(JSON.stringify(r?.body)).toContain('settled')
  })
})

describe('handleCommand — send 소유권 (워커)', () => {
  const seedWorker = async (): Promise<OrchServerDeps> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    return deps
  }

  it('워커가 dispatchId 없이 남의 taskId로 escalation을 보내면 거부된다', async () => {
    const deps = await seedWorker()
    const r = await call(
      deps,
      'send',
      { type: 'escalation', taskId: 'tsk_other', subject: 's', body: 'b' },
      'sess1'
    )
    expect(r.status).toBe(403)
  })
  it('워커의 send는 dispatchId 생략 시 자기 열린 dispatch로 채운다', async () => {
    const deps = await seedWorker()
    const d = deps.getState().dispatches[0]
    const r = await call(deps, 'send', { type: 'status', subject: 's', body: 'b' }, 'sess1')
    expect(r.status).toBe(200)
    const msg = deps.getState().messages[deps.getState().messages.length - 1]
    expect(msg.dispatchId).toBe(d.id)
  })
  it('워커가 명시적으로 다른(남의) dispatchId를 주면 거부된다', async () => {
    const deps = await seedWorker()
    const run2 = await call(deps, 'run-create', { objective: 'o2', cwd: 'D:/p' })
    const task2 = await call(deps, 'task-create', {
      account: 'acc1',
      runId: (run2.body as { id: string }).id,
      title: 't2',
      spec: 's2'
    })
    // sess1이 아닌 다른 세션(sess2)이 소유한 dispatch를 직접 주입한다 —
    // makeDeps의 startWorker mock은 항상 sess1을 돌려주므로 worker-start로는 두 번째
    // 세션을 만들 수 없다.
    const otherDispatch = {
      id: 'dsp_other',
      taskId: (task2.body as { id: string }).id,
      provider: 'codex' as const,
      accountId: 'acc1',
      sessionId: 'sess2',
      cwd: 'D:/p2',
      specPath: 'D:/p2/orch/specs/a.md',
      startedAt: NOW,
      workerState: 'ready' as const,
      retained: false
    }
    await deps.setState({
      ...deps.getState(),
      dispatches: [...deps.getState().dispatches, otherDispatch]
    })
    const r = await call(
      deps,
      'send',
      { type: 'status', dispatchId: otherDispatch.id, subject: 's', body: 'b' },
      'sess1'
    )
    expect(r.status).toBe(403)
  })
})

describe('handleCommand — worker-start 사전 검증 (고아 세션 방지)', () => {
  it('서킷 브레이크된 Task로 worker-start를 부르면 startWorker를 부르지 않고 거부한다', async () => {
    let startWorkerCalls = 0
    const deps = {
      ...makeDeps(),
      startWorker: async () => {
        startWorkerCalls++
        return { sessionId: 'sessX', cwd: 'D:/p', specPath: 'D:/p/orch/specs/a.md' }
      }
    }
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await deps.setState({
      ...deps.getState(),
      tasks: deps
        .getState()
        .tasks.map((t) => (t.id === taskId ? { ...t, consecutiveFailures: FAILURE_LIMIT } : t))
    })
    const r = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    expect(r.status).toBe(400)
    expect(startWorkerCalls).toBe(0)
  })

  it('존재하지 않는 task로 worker-start를 부르면 startWorker를 부르지 않고 거부한다', async () => {
    let startWorkerCalls = 0
    const deps = {
      ...makeDeps(),
      startWorker: async () => {
        startWorkerCalls++
        return { sessionId: 'sessX', cwd: 'D:/p', specPath: 'D:/p/orch/specs/a.md' }
      }
    }
    const r = await call(deps, 'worker-start', {
      taskId: 'tsk_missing',
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    expect(r.status).toBe(404)
    expect(startWorkerCalls).toBe(0)
  })

  it('blocked 상태인 task로 worker-start를 부르면 startWorker를 부르지 않고 거부한다', async () => {
    let startWorkerCalls = 0
    const deps = {
      ...makeDeps(),
      startWorker: async () => {
        startWorkerCalls++
        return { sessionId: 'sessX', cwd: 'D:/p', specPath: 'D:/p/orch/specs/a.md' }
      }
    }
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    const gate = await call(deps, 'gate-create', { task: taskId, question: 'q?' })
    expect(gate.status).toBe(200) // 사전조건: task가 blocked로 전이됐다
    const r = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    expect(r.status).toBe(400)
    expect(startWorkerCalls).toBe(0)
  })

  it('같은 task에 이미 열린 dispatch가 있으면 두 번째 worker-start는 startWorker를 부르지 않고 거부한다', async () => {
    let startWorkerCalls = 0
    const deps = {
      ...makeDeps(),
      startWorker: async () => {
        startWorkerCalls++
        return { sessionId: `sess${startWorkerCalls}`, cwd: 'D:/p', specPath: 'D:/p/orch/specs/a.md' }
      }
    }
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    const first = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    expect(first.status).toBe(200)
    expect(startWorkerCalls).toBe(1)
    const second = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    expect(second.status).toBe(400)
    expect(startWorkerCalls).toBe(1) // 두 번째 시도에서 startWorker가 불리지 않았다
  })

  // 템플릿의 Task 를 배치하면 그것이 terminal 이 되고, 그러면 store.ts 의 TTL 조건이 템플릿에서
  // 참이 되어 30일 뒤 예약과 모든 회차가 조용히 사라진다. slotsToFill 은 자동 배치만 막는다 —
  // 이 명령이 사람과 코디네이터가 쓰는 두 번째 문이다.
  it('예약 템플릿의 Task 로 worker-start 를 부르면 startWorker 를 부르지 않고 거부한다', async () => {
    let startWorkerCalls = 0
    const deps = {
      ...makeDeps(),
      startWorker: async () => {
        startWorkerCalls++
        return { sessionId: 'sessX', cwd: 'D:/p', specPath: 'D:/p/orch/specs/a.md' }
      }
    }
    const run = await call(deps, 'run-create', {
      objective: '매일 점검',
      cwd: 'D:/p',
      schedule: { kind: 'daily', time: '09:00' }
    })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    expect(task.status).toBe(200)
    // 계획에 붙인 Task 는 **정의**다 — 회차가 없으므로 배치할 자리가 없다
    expect(deps.getState().tasks[0].jobId).toBe(runId)
    expect(deps.getState().tasks[0].runId).toBeUndefined()
    const taskId = (task.body as { id: string }).id
    const r = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    // 400, not 404: the Task named is there, only its Run is not (the same answer `send` gives)
    expect(r.status).toBe(400)
    expect(JSON.stringify(r.body)).toContain('unknown run')
    expect(startWorkerCalls).toBe(0)
  })

  // The Task is there, the Run it points at is not (orchestration.json is edited by hand). `send`
  // answers this with 400 (applyWorkerDone's refusal is not marked missing); worker-start answered 404
  // until 2026-09-25, so the same fact exited 4 from one command and 2 from the other.
  it('Task 가 가리키는 회차가 없으면 worker-start 는 400 으로 거절하고 startWorker 를 부르지 않는다', async () => {
    let startWorkerCalls = 0
    const deps = {
      ...makeDeps(),
      startWorker: async () => {
        startWorkerCalls++
        return { sessionId: 'sessX', cwd: 'D:/p', specPath: 'D:/p/orch/specs/a.md' }
      }
    }
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await deps.setState({
      ...deps.getState(),
      tasks: deps.getState().tasks.map((t) => (t.id === taskId ? { ...t, runId: 'run_gone' } : t))
    })
    const before = deps.getState()
    const r = await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    expect(r).toEqual({ status: 400, body: { error: `unknown run for task: ${taskId}` } })
    expect(startWorkerCalls).toBe(0)
    expect(deps.getState()).toBe(before)
  })

  // 회차는 운영이 되어야 한다(설계 2절) — 위의 거절이 회차까지 막으면 예약은 아무것도 돌리지 못한다
  it('예약 회차의 Task 는 그대로 배치된다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', {
      objective: '매일 점검',
      cwd: 'D:/p',
      schedule: { kind: 'daily', time: '09:00' }
    })
    const templateId = (run.body as { id: string }).id
    await call(deps, 'task-create', { account: 'acc1', runId: templateId, title: 't', spec: 's' })
    const child = (await call(deps, 'run-spawn', { run: templateId })).body as { id: string }
    const copy = deps.getState().tasks.find((t) => t.runId === child.id)!
    const r = await call(deps, 'worker-start', {
      taskId: copy.id,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    expect(r.status).toBe(200)
  })

  // 설계 2절: 프로젝트 폴더에서는 워커가 돌지 않는다. app-managed Run(autoDispatch)이 아직
  // 워크트리를 갖지 못한 동안 --worktree 없이 worker-start 가 들어오면 기본값이 'current' 로
  // 떨어져 그 금지를 어겼다 — 그래서 이 조합만 거절한다(server.ts 의 새 조건).
  it('워크트리가 없는 app-managed Run 에 --worktree 없이 worker-start 를 부르면 거부한다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true
    })
    const jobId = (run.body as { id: string }).id
    // `--auto` 인 Job 은 '실행' 을 눌러야 회차가 생긴다 — Task 를 배치하려면 그 회차가 있어야 한다
    await call(deps, 'run-start', { run: jobId })
    const runId = deps.getState().runs.find((r) => r.jobId === jobId)!.id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    const r = await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1' })
    expect(r.status).toBe(409)
  })

  // 위 거절이 이 조합에만 닿는다는 증거 — --worktree 를 명시하면(사람이 자리를 골랐다는 뜻) 같은
  // Run·같은 Task 로도 그대로 된다.
  it('같은 Run 이라도 --worktree 를 명시하면 그대로 된다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true
    })
    const jobId = (run.body as { id: string }).id
    await call(deps, 'run-start', { run: jobId })
    const runId = deps.getState().runs.find((r) => r.jobId === jobId)!.id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    const r = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'D:/wt'
    })
    expect(r.status).toBe(200)
  })
})

describe('handleCommand — check', () => {
  it('워커 세션은 check를 부를 수 없다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    await call(deps, 'worker-start', {
      taskId: (task.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    const r = await call(deps, 'check', {}, 'sess1')
    expect(r.status).toBe(403)
  })
})

describe('handleCommand — reset', () => {
  it('열린 Dispatch가 있으면 거부한다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    await call(deps, 'worker-start', {
      taskId: (task.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    const r = await call(deps, 'reset', { all: true })
    expect(r.status).toBe(409)
  })
  it('열린 Dispatch가 없으면 상태를 비운다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const r = await call(deps, 'reset', { all: true })
    expect(r.status).toBe(200)
    expect(deps.getState().runs).toHaveLength(0)
  })
  // task-13a: args.all을 서버가 아예 읽지 않던 결함 — else 분기가 우연히 같은 전체 리셋을
  // 해서 결과는 맞았지만 플래그가 무시되고 있었다. 지금은 --all을 명시적으로 읽고, 세 플래그
  // 중 아무것도 안 주면(파괴적 연산 기본값을 "전부 지움"으로 두지 않는다) 거부한다.
  it('플래그를 하나도 주지 않으면 거부하고 상태를 건드리지 않는다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const r = await call(deps, 'reset', {})
    expect(r.status).toBe(400)
    expect(deps.getState().runs).toHaveLength(1)
  })

  // 세 곳이 다 요구하는데 미구현이었다 — 파괴적 연산의 문서화된
  // 유일한 안전망이다. 실제 스토어를 붙여 파일이 남는 것까지 확인한다.
  describe('.bak', () => {
    const withStore = async (): Promise<{ deps: OrchServerDeps; file: string }> => {
      const file = path.join(dir, 'orchestration.json')
      const store = new OrchestrationStore(file)
      await store.load()
      const deps: OrchServerDeps = {
        ...makeDeps(),
        getState: () => store.get(),
        setState: (next) => store.save(next),
        backup: () => store.backup()
      }
      return { deps, file }
    }

    it('reset --all 뒤 .bak이 존재하고 그 내용이 리셋 전 상태다', async () => {
      const { deps, file } = await withStore()
      await call(deps, 'run-create', { objective: '지워질 Run', cwd: 'D:/p' })
      expect((await call(deps, 'reset', { all: true })).status).toBe(200)
      const bak = JSON.parse(await fs.readFile(file + '.bak', 'utf8')) as OrchState
      expect(bak.runs).toHaveLength(1)
      expect(bak.jobs[0].objective).toBe('지워질 Run')
      expect((JSON.parse(await fs.readFile(file, 'utf8')) as OrchState).runs).toHaveLength(0)
    })

    it('reset --tasks도 백업한다', async () => {
      const { deps, file } = await withStore()
      const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
      await call(deps, 'task-create', { account: 'acc1', runId: (run.body as { id: string }).id, spec: 's' })
      expect((await call(deps, 'reset', { tasks: true })).status).toBe(200)
      const bak = JSON.parse(await fs.readFile(file + '.bak', 'utf8')) as OrchState
      expect(bak.tasks).toHaveLength(1)
      expect(deps.getState().tasks).toHaveLength(0)
      expect(deps.getState().runs).toHaveLength(1) // --tasks는 Run을 남긴다
    })

    it('플래그가 없어 거부되는 호출은 .bak을 만들지 않는다 — 직전 백업을 갈아치우지 않는다', async () => {
      const { deps, file } = await withStore()
      await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
      expect((await call(deps, 'reset', {})).status).toBe(400)
      await expect(fs.stat(file + '.bak')).rejects.toThrow()
    })

    it('backup의 await 동안 착륙한 변경을 덮지 않는다 — 쓰기 역전 회귀', async () => {
      // backup(쓰기 큐 + copyFile)이 새 양보 지점이다. wipe가 진입 스냅샷 s를 캡처하면 그 사이
      // 착륙한 변경이 옛 배열로 되돌려진다 — 워커의 send가 그렇게 사라지면 미ack Delivery가
      // 참조하는 메시지가 없어져 이 브랜치가 두 번 못박은 Delivery 무결성이 깨진다.
      const deps = makeDeps()
      const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
      const runId = (run.body as { id: string }).id
      await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
      deps.backup = async (): Promise<void> => {
        const before = deps.getState()
        await deps.setState({
          ...before,
          messages: [
            ...before.messages,
            {
              id: 'msg_concurrent',
              runId,
              type: 'status',
              subject: 'backup await 동안 도착한 워커 메시지',
              body: 'b',
              answered: false,
              createdAt: NOW
            }
          ]
        })
      }
      const r = await call(deps, 'reset', { tasks: true })
      expect(r.status).toBe(200)
      expect(deps.getState().messages.some((m) => m.id === 'msg_concurrent')).toBe(true)
      expect(deps.getState().tasks).toHaveLength(0) // 지울 것은 지웠다
    })

    it('backup 미주입이면 백업을 건너뛰고 reset은 그대로 동작한다', async () => {
      const deps = makeDeps() // backup을 주입하지 않는다
      await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
      expect((await call(deps, 'reset', { all: true })).status).toBe(200)
      expect(deps.getState().runs).toHaveLength(0)
    })
  })
})

describe('handleCommand — inbox는 코디네이터 전용', () => {
  const seedTwoWorkers = async (): Promise<OrchServerDeps & { state: OrchState }> => {
    const deps = makeDeps()
    let n = 0
    deps.startWorker = async () => {
      n++
      return { sessionId: `sess${n}`, cwd: 'D:/p', specPath: `D:/p/orch/specs/${n}.md` }
    }
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    for (const title of ['A', 'B']) {
      const task = await call(deps, 'task-create', { account: 'acc1', runId, title, spec: `spec ${title}` })
      await call(deps, 'worker-start', {
        taskId: (task.body as { id: string }).id,
        agent: 'codex',
        account: 'acc1',
        worktree: 'current'
      })
    }
    return deps
  }

  it('워커 세션의 inbox는 403이다 — ask --resume의 소유권 가드를 우회하는 구멍이었다', async () => {
    const deps = await seedTwoWorkers()
    expect((await call(deps, 'inbox', { limit: 200 }, 'sess1')).status).toBe(403)
  })

  it('코디네이터의 inbox는 여전히 200이다', async () => {
    const deps = await seedTwoWorkers()
    const r = await call(deps, 'inbox', {})
    expect(r.status).toBe(200)
    expect(Array.isArray(r.body)).toBe(true)
  })

  it('워커는 자기 dispatch의 send·ask는 계속 쓸 수 있다 — 막은 것은 inbox뿐이다', async () => {
    const deps = await seedTwoWorkers()
    const d = deps.getState().dispatches.find((x) => x.sessionId === 'sess1')!
    const r = await call(
      deps,
      'send',
      { type: 'status', taskId: d.taskId, dispatchId: d.id, subject: 's', body: 'b' },
      'sess1'
    )
    expect(r.status).toBe(200)
  })
})

describe('handleCommand — retained dispatch', () => {
  const seedRetained = async (
    retain: boolean
  ): Promise<{ deps: OrchServerDeps & { state: OrchState }; released: string[]; dispatchId: string }> => {
    const released: string[] = []
    const deps = makeDeps()
    deps.releaseWorker = async ({ dispatchId }): Promise<void> => {
      released.push(dispatchId)
    }
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const task = await call(deps, 'task-create', { account: 'acc1', runId: (run.body as { id: string }).id,
      title: 't',
      spec: 's' })
    const started = await call(deps, 'worker-start', {
      taskId: (task.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    const dispatchId = (started.body as { dispatchId: string }).dispatchId
    if (retain) await call(deps, 'worker-retain', { dispatch: dispatchId })
    return { deps, released, dispatchId }
  }

  it('retained에 worker-stop은 409이고 상태가 불변이다', async () => {
    // 예전에는 releaseWorker 결과를 보지 않고 stopped+endedAt을 세웠다 — 세션은 살아 있는데
    // 오케스트레이터는 죽은 줄 알고 --retry-of로 같은 cwd에 새 워커를 띄웠다.
    const { deps, released, dispatchId } = await seedRetained(true)
    const r = await call(deps, 'worker-stop', { dispatch: dispatchId })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('retained')
    const d = deps.getState().dispatches[0]
    expect(d.workerState).toBe('ready')
    expect(d.endedAt).toBeUndefined()
    expect(released).toEqual([]) // 세션을 닫으려는 시도조차 하지 않는다
  })

  it('retained가 아니면 worker-stop은 그대로 stopped로 닫는다', async () => {
    const { deps, released, dispatchId } = await seedRetained(false)
    const r = await call(deps, 'worker-stop', { dispatch: dispatchId })
    expect(r.status).toBe(200)
    const d = deps.getState().dispatches[0]
    expect(d.workerState).toBe('stopped')
    expect(d.endedAt).toBeDefined()
    expect(released).toEqual([dispatchId])
  })

  // Recovery reads this to tell a deliberate close from a crash (Dispatch.closedBy)
  it('worker-stop and worker-abandon record who closed the dispatch', async () => {
    const stop = await seedRetained(false)
    const stopped = await call(stop.deps, 'worker-stop', { dispatch: stop.dispatchId })
    expect(stopped.status).toBe(200)
    expect(stop.deps.getState().dispatches.find((d) => d.id === stop.dispatchId)?.closedBy).toBe('stop')

    const abandon = await seedRetained(false)
    await call(abandon.deps, 'worker-abandon', { dispatch: abandon.dispatchId })
    expect(abandon.deps.getState().dispatches.find((d) => d.id === abandon.dispatchId)?.closedBy).toBe('abandon')
  })

  it('retained에 worker-release는 200이지만 skipped를 싣는다 — 조용히 건너뛰지 않는다', async () => {
    const { deps, dispatchId } = await seedRetained(true)
    const r = await call(deps, 'worker-release', { dispatch: dispatchId })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ released: dispatchId, skipped: 'retained' })
  })

  it('retained가 아니면 worker-release 응답에 skipped가 없다', async () => {
    const { deps, dispatchId } = await seedRetained(false)
    const r = await call(deps, 'worker-release', { dispatch: dispatchId })
    expect(r.body).toEqual({ released: dispatchId })
  })

  it('알 수 없는 dispatch의 worker-release는 종전처럼 통과한다 — 존재를 검증하지 않는다', async () => {
    const { deps } = await seedRetained(false)
    const r = await call(deps, 'worker-release', { dispatch: 'dsp_nope' })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ released: 'dsp_nope' })
  })
})

// task-13a: COORDINATOR_ONLY에는 'task-update'가 있었는데 handleCommand의 switch에 케이스가
// 없어 인가는 통과하고 라우팅에서 404로 죽던 공백. task-update는 canTransition을 우회해
// 코디네이터가 좌초한 Task를 수동으로 정정하는 유일한 경로다.
// GitHub lifecycle G3a (design §3.2): task-update is the one path to completed outside the pure layer
describe('handleCommand — task-update completes a lifecycle Run’s last Task', () => {
  it('adds the lifecycle Task in the same write', async () => {
    const github = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
    const deps = makeDeps({
      ...emptyState(),
      jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW, github }],
      runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: NOW, worktree: 'D:/wt/run' }],
      tasks: [{ id: 'tsk_a', runId: 'run_1', title: 'a', spec: 's', deps: [], status: 'blocked', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }]
    })
    const r = await call(deps, 'task-update', { id: 'tsk_a', status: 'completed', reason: 'done by hand' }, '')
    expect(r.status).toBe(200)
    const tasks = deps.getState().tasks
    expect(tasks.filter((t) => t.kind === 'lifecycle').map((t) => [t.runId, t.status, t.deps])).toEqual([['run_1', 'ready', ['tsk_a']]])
    expect(outcomeOf(deps.getState(), 'run_1')).toBe('running')
  })
})

// GitHub lifecycle G3a (design L20, §3.2): while the lifecycle Task is open only Astera's integration Task for it is added
describe('handleCommand — task-create on a Run carried through GitHub', () => {
  const github = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const seeded = (lifecycle: Task['status']) =>
    makeDeps({
      ...emptyState(),
      jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW, github, convergence: {} }],
      runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: NOW, worktree: 'D:/wt/run' }],
      tasks: [
        { id: 'tsk_a', runId: 'run_1', title: 'a', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW },
        { id: 'tsk_l', runId: 'run_1', kind: 'lifecycle', title: 'GitHub 전달', spec: 's', deps: ['tsk_a'], status: lifecycle, consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
      ]
    })
  const create = (deps: OrchServerDeps, extra: Record<string, unknown> = {}) => call(deps, 'task-create', { runId: 'run_1', spec: 'more', account: 'acc1', ...extra })

  it('refuses a new Task while the lifecycle Task is open', async () => {
    expect(await create(seeded('validating'))).toEqual({
      status: 409,
      body: { error: 'This Run is carried through GitHub now (its lifecycle Task is open): no Task can be added until it ends' }
    })
    expect((await create(seeded('validating'), { parent: 'tsk_a' })).status).toBe(409)
  })

  it('takes the integration Task the dispatch loop makes for the lifecycle Task, and any Task once the lifecycle Task ended', async () => {
    const loop = (deps: OrchServerDeps) => call(deps, 'task-create', { runId: 'run_1', spec: 'merge', account: 'acc1', parent: 'tsk_l', deps: ['tsk_a'] }, APP_CALLER)
    expect((await loop(seeded('ready'))).status).toBe(200)
    expect((await create(seeded('completed'))).status).toBe(200)
  })

  // G3a final review M4: the exemption is the dispatch loop's, not a door for a coordinator
  it('a coordinator naming the lifecycle Task as parent is refused like any other Task', async () => {
    expect((await create(seeded('ready'), { parent: 'tsk_l', deps: ['tsk_a'] })).status).toBe(409)
  })

  // G3a final review M5: tasks add checks run configurations first; the reserved id is refused before that
  it('tasks add keeps github:ci for the lifecycle Task too', async () => {
    const r = await call(seeded('completed'), 'tasks-add', { run: 'run_1', spec: 's', account: 'acc1', validate: 'github:ci' })
    expect(r).toEqual({ status: 400, body: { error: "github:ci is the GitHub lifecycle's own check; Astera adds it" } })
  })

  // G3a final review M6, and a worker on it: the lifecycle Task has no worker
  it('no worker is started on the lifecycle Task, by worker-start or tasks dispatch', async () => {
    const said = 'Astera carries this Task through GitHub itself; it has no worker'
    expect(await call(seeded('ready'), 'worker-start', { task: 'tsk_l', agent: 'claude', account: 'acc1' })).toEqual({ status: 409, body: { error: said } })
    expect(await call(seeded('ready'), 'tasks-dispatch', { id: 'tsk_l' }, '')).toEqual({ status: 409, body: { error: said } })
  })

  it('keeps github:ci for the lifecycle Task', async () => {
    const plain = makeDeps()
    const run = await call(plain, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const r = await call(plain, 'task-create', { runId: (run.body as { id: string }).id, spec: 's', account: 'acc1', validate: 'lint,github:ci' })
    expect(r).toEqual({ status: 400, body: { error: "github:ci is the GitHub lifecycle's own check; Astera adds it" } })
  })
})

// GitHub lifecycle G3a (design §3.3): the dispatch loop starts the lifecycle Task's checks in the Run root, no worker
// GitHub lifecycle G5c (design §3.5): a finished lifecycle Run is carried through GitHub again on request
describe('handleCommand — runs-reconverge', () => {
  const github = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const seeded = (o: { lifecycle?: Task['status']; pr?: 'open' | 'closed' | 'merged' } = {}) =>
    makeDeps({
      ...emptyState(),
      jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW, github, convergence: {} }],
      runs: [{
        id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: NOW, worktree: 'D:/wt/run',
        ...(o.pr ? { githubState: { log: [], seq: 0, pr: { state: o.pr, isDraft: true, baseBranch: 'main' } } } : {})
      }],
      tasks: [
        { id: 'tsk_a', runId: 'run_1', title: 'a', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW },
        { id: 'tsk_l', runId: 'run_1', kind: 'lifecycle', title: 'GitHub 전달', spec: 's', deps: ['tsk_a'], status: o.lifecycle ?? 'completed', validateConfigIds: ['github:ci'], reviewRequested: true, consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
      ]
    })

  it('adds a ready lifecycle Task to the Run and names it', async () => {
    const deps = seeded()
    const r = await call(deps, 'runs-reconverge', { id: 'run_1' })
    expect(r.status).toBe(200)
    const { runId, taskId } = r.body as { runId: string; taskId: string }
    expect(runId).toBe('run_1')
    expect(deps.getState().tasks.find((t) => t.id === taskId)).toMatchObject({ kind: 'lifecycle', status: 'ready', deps: ['tsk_a'] })
    expect(deps.getState().tasks.find((t) => t.id === 'tsk_l')?.status).toBe('completed')
  })

  it('answers --id missing with 400, an unknown Run with 404, and a Run it cannot carry again with 409, writing nothing', async () => {
    expect((await call(seeded(), 'runs-reconverge', {})).status).toBe(400)
    expect((await call(seeded(), 'runs-reconverge', { id: 'run_x' })).status).toBe(404)
    for (const o of [{ lifecycle: 'validating' as const }, { pr: 'merged' as const }, { pr: 'closed' as const }]) {
      const deps = seeded(o)
      const before = deps.getState()
      expect((await call(deps, 'runs-reconverge', { id: 'run_1' })).status, JSON.stringify(o)).toBe(409)
      expect(deps.getState()).toBe(before)
    }
  })

  // G5c final review M9: the other three refusals, through the command
  it('refuses with 409 a Run never carried, a Job without lifecycle and a Run without a branch', async () => {
    type S = ReturnType<ReturnType<typeof seeded>['getState']>
    const variant = async (f: (s: S) => S) => { const d = seeded(); await d.setState(f(d.getState())); return d }
    const never = await variant((s) => ({ ...s, tasks: s.tasks.filter((t) => t.kind !== 'lifecycle') }))
    const plain = await variant((s) => ({ ...s, jobs: s.jobs.map(({ github: _g, ...j }) => j) }))
    const branchless = await variant((s) => ({ ...s, runs: s.runs.map(({ worktree: _w, ...r }) => r) }))
    for (const deps of [never, plain, branchless]) {
      const before = deps.getState()
      expect((await call(deps, 'runs-reconverge', { id: 'run_1' })).status).toBe(409)
      expect(deps.getState()).toBe(before)
    }
  })

  // G5c final review M3, M11: what the record may not know, asked where the Host can — the bound pull request now, and
  // whether the Run's branch is still there
  describe('on the Host, with gh', () => {
    const WT = 'D:/wt/run'
    const binding = { repository: 'o/r', number: 12, url: 'https://github.com/o/r/pull/12', baseBranch: 'main', headBranch: 'u/a', createdByAstera: true, boundAt: NOW }
    const VIEW = 'pr view 12 --repo o/r --json number,title,state,isDraft,url,headRefName,statusCheckRollup,baseRefName'
    const prJson = (state: string, base = 'main') => JSON.stringify({ number: 12, title: 'x', state, isDraft: false, url: binding.url, headRefName: 'u/a', baseRefName: base, statusCheckRollup: [] })
    const onHost = (o: { view?: { ok: boolean; stdout?: string; stderr?: string }; branch?: boolean; recorded?: 'open' | 'closed' } = {}) => {
      const deps = seeded()
      const s = deps.getState()
      void deps.setState({ ...s, runs: s.runs.map((r) => ({ ...r, githubState: { log: [], seq: 0, binding, pr: { state: o.recorded ?? ('open' as const), isDraft: true, baseBranch: 'main' } } })) })
      const calls: string[] = []
      deps.github = {
        run: async (args: string[]) => {
          calls.push(args.join(' '))
          const v = o.view ?? { ok: true, stdout: prJson('OPEN') }
          return args.join(' ') === VIEW ? { stdout: '', stderr: '', ...v } : { ok: false, stdout: '', stderr: 'unexpected', exitCode: 1 }
        },
        worktreeOf: (p: string) => (o.branch === false || p !== WT ? null : ({ path: WT, repoPath: 'D:/p', branch: 'u/a', baseRef: 'main' } as never)),
        createPr: async () => { throw new Error('no') },
        readCommits: async () => { throw new Error('no') },
        isClean: async () => { throw new Error('no') }
      } as never
      return { deps, calls }
    }

    it('reads the bound pull request now and carries the Run again while it is open', async () => {
      const { deps, calls } = onHost()
      expect((await call(deps, 'runs-reconverge', { id: 'run_1' })).status).toBe(200)
      expect(calls).toEqual([VIEW])
    })

    // G6 (spec §30): reopened on GitHub after the Run completed — the record still says closed
    it('carries again a pull request reopened since the record said closed', async () => {
      const { deps } = onHost({ recorded: 'closed', view: { ok: true, stdout: prJson('OPEN') } })
      expect((await call(deps, 'runs-reconverge', { id: 'run_1' })).status).toBe(200)
    })

    // G6 final review M1: retargeted on GitHub since the watch last read it — the base the PR has now is bound
    it('binds the base the pull request has now, not the one the record last read', async () => {
      const { deps } = onHost({ view: { ok: true, stdout: prJson('OPEN', 'release') } })
      expect((await call(deps, 'runs-reconverge', { id: 'run_1' })).status).toBe(200)
      expect(deps.getState().runs[0].githubState?.binding?.baseBranch).toBe('release')
    })

    it('refuses a pull request merged since the record was written, writing nothing', async () => {
      const { deps } = onHost({ view: { ok: true, stdout: prJson('MERGED') } })
      const before = deps.getState()
      const r = await call(deps, 'runs-reconverge', { id: 'run_1' })
      expect(r.status).toBe(409)
      expect(JSON.stringify(r.body)).toContain('merged')
      expect(deps.getState()).toBe(before)
    })

    it('refuses when gh cannot read the pull request, writing nothing', async () => {
      const { deps } = onHost({ view: { ok: false, stderr: 'HTTP 502' } })
      const before = deps.getState()
      expect((await call(deps, 'runs-reconverge', { id: 'run_1' })).status).toBeGreaterThanOrEqual(400)
      expect(deps.getState()).toBe(before)
    })

    it('refuses a Run whose branch is gone (its worktree was removed), writing nothing', async () => {
      const { deps } = onHost({ branch: false })
      const before = deps.getState()
      const r = await call(deps, 'runs-reconverge', { id: 'run_1' })
      expect(r.status).toBe(409)
      expect(deps.getState()).toBe(before)
    })
  })
})

describe('handleCommand — lifecycle-start', () => {
  const github = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const seeded = (o: { lifecycle?: Task['status']; worktree?: string | null } = {}) => {
    const deps = makeDeps({
      ...emptyState(),
      jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW, github, convergence: {} }],
      runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: NOW, ...(o.worktree === null ? {} : { worktree: o.worktree ?? 'D:/wt/run' }) }],
      tasks: [
        { id: 'tsk_a', runId: 'run_1', title: 'a', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW },
        { id: 'tsk_l', runId: 'run_1', kind: 'lifecycle', title: 'GitHub 전달', spec: 's', deps: ['tsk_a'], status: o.lifecycle ?? 'ready', validateConfigIds: ['github:ci'], reviewRequested: true, consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
      ]
    })
    const started: { taskId: string; cwd: string }[] = []
    deps.startValidation = (a) => void started.push(a)
    return { deps, started }
  }

  it('moves the lifecycle Task to validating, then starts its checks in the Run root', async () => {
    const { deps, started } = seeded()
    expect(await call(deps, 'lifecycle-start', { task: 'tsk_l' }, APP_CALLER)).toEqual({ status: 200, body: { taskId: 'tsk_l', cwd: 'D:/wt/run' } })
    expect(deps.getState().tasks.find((t) => t.id === 'tsk_l')!.status).toBe('validating')
    expect(started).toEqual([{ taskId: 'tsk_l', cwd: 'D:/wt/run' }])
    expect((await call(seeded().deps, 'lifecycle-start', { task: 'tsk_l' }, HOST_CALLER)).status).toBe(200)
  })

  it('refuses an unknown Task, one that is not a ready lifecycle Task, and a Run with no branch of its own', async () => {
    expect((await call(seeded().deps, 'lifecycle-start', { task: 'tsk_x' }, APP_CALLER)).status).toBe(404)
    expect((await call(seeded().deps, 'lifecycle-start', { task: 'tsk_a' }, APP_CALLER)).status).toBe(409)
    expect((await call(seeded({ lifecycle: 'validating' }).deps, 'lifecycle-start', { task: 'tsk_l' }, APP_CALLER)).status).toBe(409)
    const noBranch = seeded({ worktree: null })
    expect(await call(noBranch.deps, 'lifecycle-start', { task: 'tsk_l' }, APP_CALLER)).toEqual({ status: 409, body: { error: 'This Run has no branch of its own, so it cannot be carried through GitHub' } })
    expect(noBranch.started).toEqual([])
  })

  it('is the dispatch loop’s own: a coordinator, a worker or a shell is refused', async () => {
    for (const sessionId of ['coordinator', '']) {
      const { deps, started } = seeded()
      expect((await call(deps, 'lifecycle-start', { task: 'tsk_l' }, sessionId)).status).toBe(403)
      expect(started).toEqual([])
    }
  })
})

// GitHub lifecycle G3a (design §4, Review Focus 5): the Host keeps a handed-off round, once, for its own validators only
describe('handleCommand — lifecycle-ci-begin', () => {
  const github = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const lint = { configId: 'lint', name: 'lint', status: 'passed', exitCode: 0 }
  const seeded = (host = true) => {
    const deps = makeDeps({
      ...emptyState(),
      jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW, github, convergence: {} }],
      runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: NOW, worktree: 'D:/wt/run' }],
      tasks: [
        { id: 'tsk_a', runId: 'run_1', title: 'a', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW },
        { id: 'tsk_l', runId: 'run_1', kind: 'lifecycle', title: 'GitHub 전달', spec: 's', deps: ['tsk_a'], status: 'validating', validateConfigIds: ['lint', 'github:ci'], reviewRequested: true, consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
      ]
    })
    // The Host's GitHub deps: what tells this command it runs in the Host
    if (host) deps.github = { run: async () => ({ ok: true, stdout: '', stderr: '' }), originOf: async () => 'git@github.com:o/r.git' } as never
    return deps
  }
  const begin = (deps: OrchServerDeps, caller: { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin' }, args: Record<string, unknown> = { taskId: 'tsk_l', done: [lint] }) =>
    handleCommand(deps, caller, 'lifecycle-ci-begin', args)

  it('keeps the round for the Host’s own validator and for the app’s, once', async () => {
    const deps = seeded()
    expect(await begin(deps, { sessionId: HOST_CALLER })).toEqual({ status: 200, body: { taskId: 'tsk_l', ciWait: 'begun' } })
    expect(deps.getState().tasks.find((t) => t.id === 'tsk_l')!.ciWait?.done).toEqual([lint])
    const before = deps.getState()
    expect(await begin(deps, { sessionId: '', role: 'app' })).toEqual({ status: 200, body: { taskId: 'tsk_l', ciWait: 'already' } })
    expect(deps.getState()).toBe(before)
  })

  it('refuses anyone else, and anywhere but the Host', async () => {
    for (const caller of [{ sessionId: 'coordinator' }, { sessionId: '', role: 'cli' as const }, { sessionId: '', role: 'mcp' as const }, { sessionId: '', role: 'controller' as const }, { sessionId: APP_CALLER }])
      expect((await begin(seeded(), caller)).status).toBe(403)
    expect(await begin(seeded(false), { sessionId: HOST_CALLER })).toEqual({ status: 409, body: { error: 'GitHub CI is checked by the Astera Host' } })
  })

  // G3a final review I1: task-update moves past the transition table, and the handed-over round goes all the same
  it('task-update moving the lifecycle Task out of validating drops its handed-over round', async () => {
    const deps = seeded()
    await begin(deps, { sessionId: HOST_CALLER })
    expect((await call(deps, 'task-update', { id: 'tsk_l', status: 'ready' })).status).toBe(200)
    expect(deps.getState().tasks.find((t) => t.id === 'tsk_l')!.ciWait).toBeUndefined()
  })

  // G3b1: the Host records what the round waits on, and only the Host does
  it('lifecycle-ci-wait records the pull request and pushed head for the Host alone', async () => {
    const deps = seeded()
    await begin(deps, { sessionId: HOST_CALLER })
    const sha = 'c'.repeat(40)
    const since = deps.getState().tasks.find((t) => t.id === 'tsk_l')!.ciWait!.since
    for (const caller of [{ sessionId: 'coordinator' }, { sessionId: '', role: 'app' as const }, { sessionId: APP_CALLER }])
      expect((await handleCommand(deps, caller, 'lifecycle-ci-wait', { taskId: 'tsk_l', since, pr: 12, sha })).status).toBe(403)
    expect(await handleCommand(deps, { sessionId: HOST_CALLER }, 'lifecycle-ci-wait', { taskId: 'tsk_l', since, pr: 12, sha })).toEqual({ status: 200, body: { taskId: 'tsk_l', wait: 'recorded' } })
    expect(deps.getState().tasks.find((t) => t.id === 'tsk_l')!.ciWait).toMatchObject({ pr: 12, sha })
    expect((await handleCommand(deps, { sessionId: HOST_CALLER }, 'lifecycle-ci-wait', { taskId: 'tsk_l', since, pr: 'x', sha })).status).toBe(400)
    expect((await handleCommand(deps, { sessionId: HOST_CALLER }, 'lifecycle-ci-wait', { taskId: 'tsk_l', pr: 12, sha })).status).toBe(400)
  })

  it('refuses a malformed round, an ordinary Task and an unknown one', async () => {
    expect((await begin(seeded(), { sessionId: HOST_CALLER }, { taskId: 'tsk_l', done: [{ configId: 3 }] })).status).toBe(400)
    expect((await begin(seeded(), { sessionId: HOST_CALLER }, { taskId: 'tsk_a', done: [] })).status).toBe(400)
    expect((await begin(seeded(), { sessionId: HOST_CALLER }, { taskId: 'tsk_x', done: [] })).status).toBe(404)
  })
})

// GitHub lifecycle G3b2 (design §4.2-4.4): the Host opens GitHub Gates for a round, and answering one acts on that round
describe('handleCommand — GitHub Gates', () => {
  const github = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const SHA = 'c'.repeat(40)
  type FastForward = (cwd: string, branch: string) => Promise<{ ok: true } | { ok: false; message: string }>
  const seeded = (fastForward?: FastForward) => {
    const deps = makeDeps({
      ...emptyState(),
      jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW, github, convergence: {} }],
      runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: NOW, worktree: 'D:/wt/run' }],
      tasks: [
        { id: 'tsk_a', runId: 'run_1', title: 'a', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW },
        {
          id: 'tsk_l', runId: 'run_1', kind: 'lifecycle', title: 'GitHub 전달', spec: 's', deps: ['tsk_a'], status: 'validating', validateConfigIds: ['github:ci'],
          reviewRequested: true, consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW, ciWait: { since: NOW, done: [], pr: 12, sha: SHA, waitingSince: NOW }
        }
      ]
    })
    const worktreeOf = (p: string) => (p === 'D:/wt/run' ? { id: 'w', repoPath: 'D:/p', path: p, name: 'run', branch: 'u/run', baseRef: 'develop', createdAt: NOW } : null)
    deps.github = { run: async () => ({ ok: true, stdout: '', stderr: '' }), worktreeOf, ...(fastForward ? { fastForward } : {}) } as never
    return deps
  }
  const open = async (deps: OrchServerDeps, kind = 'github-external-head', options = ['continue', 'mark-failed']): Promise<string> => {
    const r = await handleCommand(deps, { sessionId: HOST_CALLER }, 'lifecycle-gate', { task: 'tsk_l', since: NOW, kind, question: 'q', options })
    expect(r.status).toBe(200)
    return (r.body as { id: string }).id
  }
  const taskOf = (deps: OrchServerDeps) => deps.getState().tasks.find((t) => t.id === 'tsk_l')!

  it('lifecycle-gate opens a GitHub Gate that keeps the round’s wait, for the Host alone', async () => {
    const deps = seeded()
    for (const caller of [{ sessionId: 'coordinator' }, { sessionId: '', role: 'app' as const }, { sessionId: APP_CALLER }])
      expect((await handleCommand(deps, caller, 'lifecycle-gate', { task: 'tsk_l', since: NOW, kind: 'github-no-ci', question: 'q', options: ['wait'] })).status).toBe(403)
    const id = await open(deps, 'github-no-ci', ['wait', 'no-ci', 'mark-failed'])
    expect(deps.getState().gates.find((g) => g.id === id)).toMatchObject({ kind: 'github-no-ci', options: ['wait', 'no-ci', 'mark-failed'], status: 'open' })
    expect(taskOf(deps)).toMatchObject({ status: 'blocked', ciWait: { sha: SHA } })
  })

  // Acceptance fixes Task 2: every GitHub question passes here, and its text is carried to the timeline, the journal and
  // the public event, so a secret in it is redacted here once
  it('lifecycle-gate redacts a secret in the question', async () => {
    const deps = seeded()
    const r = await handleCommand(deps, { sessionId: HOST_CALLER }, 'lifecycle-gate', {
      task: 'tsk_l', since: NOW, kind: 'github-carry', question: 'push refused: ghp_abcdefghijklmnopqrstuvwxyz0123456789', options: ['retry', 'mark-failed']
    })
    expect(r.status).toBe(200)
    const gate = deps.getState().gates.find((g) => g.id === (r.body as { id: string }).id)!
    expect(gate.question).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
    expect(gate.question).toContain('[REDACTED]')
  })

  it('lifecycle-gate refuses a missing round, a kind that is not GitHub’s and malformed answers', async () => {
    const host = { sessionId: HOST_CALLER }
    const base = { task: 'tsk_l', since: NOW, kind: 'github-no-ci', question: 'q', options: ['wait'] }
    expect((await handleCommand(seeded(), host, 'lifecycle-gate', { ...base, since: undefined })).status).toBe(400)
    expect((await handleCommand(seeded(), host, 'lifecycle-gate', { ...base, kind: 'convergence-blocked' })).status).toBe(400)
    expect((await handleCommand(seeded(), host, 'lifecycle-gate', { ...base, options: [] })).status).toBe(400)
    expect((await handleCommand(seeded(), host, 'lifecycle-gate', { ...base, options: [3] })).status).toBe(400)
    expect((await handleCommand(seeded(), host, 'lifecycle-gate', { ...base, question: '' })).status).toBe(400)
    expect((await handleCommand(seeded(), host, 'lifecycle-gate', { ...base, since: 'another' })).status).toBe(400)
  })

  it('gate-resolve takes only the answers the Gate offers, and wait goes back to the round’s wait', async () => {
    const deps = seeded()
    const id = await open(deps, 'github-ci-cap', ['wait', 'mark-failed'])
    expect((await call(deps, 'gate-resolve', { id, resolution: 'continue' })).status).toBe(400)
    expect((await call(deps, 'gate-resolve', { id, resolution: 'wait' })).status).toBe(200)
    expect(taskOf(deps)).toMatchObject({ status: 'validating', ciWait: { sha: SHA } })
  })

  it('continue brings the outside commits into the Run root first, then starts a fresh round', async () => {
    const ran: string[] = []
    const deps = seeded(async (cwd, branch) => (ran.push(`${cwd} ${branch} ${taskOf(deps).status}`), { ok: true }))
    const id = await open(deps)
    expect((await call(deps, 'gate-resolve', { id, resolution: 'continue' })).status).toBe(200)
    expect(ran).toEqual(['D:/wt/run u/run blocked'])
    expect(taskOf(deps).status).toBe('ready')
    expect(taskOf(deps).ciWait).toBeUndefined()
  })

  it('continue that cannot fast-forward is refused with git’s reason, and the question stays open', async () => {
    const deps = seeded(async () => ({ ok: false, message: 'fatal: Not possible to fast-forward, aborting.' }))
    const id = await open(deps)
    expect(await call(deps, 'gate-resolve', { id, resolution: 'continue' })).toEqual({
      status: 409,
      body: { error: 'The Run’s branch could not be brought up to date with GitHub: fatal: Not possible to fast-forward, aborting.' }
    })
    expect(deps.getState().gates.find((g) => g.id === id)!.status).toBe('open')
    expect(taskOf(deps).status).toBe('blocked')
    const nowhere = seeded()
    const other = await open(nowhere)
    expect((await call(nowhere, 'gate-resolve', { id: other, resolution: 'continue' })).status).toBe(409)
    expect((await call(nowhere, 'gate-resolve', { id: other, resolution: 'mark-failed' })).status).toBe(200)
  })

  // G3b2 final review M1, M5: a refusal says so before anything moves, as a conflict
  it('an answer while another question holds the Task is a conflict, and continue does not fast-forward first', async () => {
    const ran: string[] = []
    const deps = seeded(async () => (ran.push('ff'), { ok: true }))
    const id = await open(deps)
    const state = deps.getState()
    await deps.setState({ ...state, gates: [...state.gates, { id: 'gat_plain', runId: 'run_1', taskId: 'tsk_l', question: 'q', status: 'open' as const, createdAt: NOW }] })
    expect((await call(deps, 'gate-resolve', { id, resolution: 'continue' })).status).toBe(409)
    expect(ran).toEqual([])
    expect((await call(deps, 'gate-resolve', { id, resolution: 'mark-failed' })).status).toBe(409)
    expect(deps.getState().gates.find((g) => g.id === id)!.status).toBe('open')
  })

  // GitHub lifecycle G4 (design §4.6): answering rerun reruns the failed Actions run of the waited head first, and the
  // record of that rerun is written with the answer
  describe('rerun (G4)', () => {
    const BOUND = { repository: 'o/r', number: 12, url: 'https://github.com/o/r/pull/12', baseBranch: 'develop', headBranch: 'u/run', createdByAstera: true, boundAt: NOW }
    const failedCi = {
      sha: SHA, basis: 'all-reported' as const, verdict: 'failed' as const, failing: 'npm-network', changedAt: NOW,
      checks: [
        { externalId: 'run:50', name: 'build', status: 'completed' as const, conclusion: 'success' as const, required: false, jobId: 50, ciRunId: 8, ciRunAttempt: 1 },
        { externalId: 'run:70', name: 'npm-network', status: 'completed' as const, conclusion: 'startup-failure' as const, required: false, jobId: 70, ciRunId: 9, ciRunAttempt: 2 }
      ],
      failure: { check: 'npm-network', externalId: 'run:70', class: 'infrastructure' as const, summary: 'npm-network (infrastructure): startup failure', diagnostics: [] }
    }
    const rerunRig = (answer: { ok: boolean; stderr?: string }, githubState: RunGitHubState = { binding: BOUND, headSha: SHA, ci: failedCi, log: [], seq: 0 }) => {
      const deps = seeded()
      const ran: { args: string[]; cwd: string }[] = []
      const s = deps.getState()
      void deps.setState({ ...s, runs: s.runs.map((r) => ({ ...r, githubState })) })
      const github = deps.github as unknown as Record<string, unknown>
      deps.github = { ...github, run: async (args: string[], cwd: string) => (ran.push({ args, cwd }), { ok: answer.ok, stdout: '', stderr: answer.stderr ?? '' }) } as never
      return { deps, ran }
    }
    const OPTIONS = ['rerun', 'wait', 'mark-failed']

    it('reruns the failed Actions run in the Run’s repository, records it by a person, and the round waits again', async () => {
      const { deps, ran } = rerunRig({ ok: true })
      const id = await open(deps, 'github-ci-outside', OPTIONS)
      expect((await call(deps, 'gate-resolve', { id, resolution: 'rerun' })).status).toBe(200)
      expect(ran).toEqual([{ args: ['run', 'rerun', '9', '--failed', '--repo', 'o/r'], cwd: 'D:/wt/run' }])
      expect(deps.getState().runs[0].githubState?.reruns).toEqual([{ ciRunId: 9, attempt: 2, sha: SHA, check: 'npm-network', externalId: 'run:70', by: 'person', at: NOW }])
      expect(deps.getState().runs[0].githubState?.log.at(-1)).toMatchObject({ kind: 'ci-rerun', sha: SHA, check: 'npm-network' })
      expect(taskOf(deps)).toMatchObject({ status: 'validating', ciWait: { sha: SHA } })
      expect(deps.getState().gates.find((g) => g.id === id)).toMatchObject({ status: 'resolved', resolution: 'rerun' })
    })

    // G4 final review M2: the snapshot keeps 50 checks; the failure itself names its run
    it('reruns the run the failure names when the snapshot no longer holds its check, and never another of the same name', async () => {
      const beyond = { ...failedCi, checks: [failedCi.checks[0]], failure: { ...failedCi.failure, ciRunId: 9, ciRunAttempt: 2 } }
      const { deps, ran } = rerunRig({ ok: true }, { binding: BOUND, headSha: SHA, ci: beyond, log: [], seq: 0 })
      const id = await open(deps, 'github-ci-outside', OPTIONS)
      expect((await call(deps, 'gate-resolve', { id, resolution: 'rerun' })).status).toBe(200)
      expect(ran.map((r) => r.args.join(' '))).toEqual(['run rerun 9 --failed --repo o/r'])
      const sameName = { ...failedCi, checks: [{ ...failedCi.checks[1], externalId: 'run:99', ciRunId: 77 }] }
      const other = rerunRig({ ok: true }, { binding: BOUND, headSha: SHA, ci: sameName, log: [], seq: 0 })
      const otherId = await open(other.deps, 'github-ci-outside', OPTIONS)
      expect((await call(other.deps, 'gate-resolve', { id: otherId, resolution: 'rerun' })).status).toBe(409)
      expect(other.ran).toEqual([])
    })

    it('a run already going again is waited on, with nothing recorded', async () => {
      const { deps } = rerunRig({ ok: false, stderr: 'run 9 cannot be rerun; This workflow is already running' })
      const id = await open(deps, 'github-ci-outside', OPTIONS)
      expect((await call(deps, 'gate-resolve', { id, resolution: 'rerun' })).status).toBe(200)
      expect(deps.getState().runs[0].githubState?.reruns).toBeUndefined()
      expect(taskOf(deps).status).toBe('validating')
    })

    it('a rerun GitHub refuses is refused with its reason, and the question stays open', async () => {
      const { deps } = rerunRig({ ok: false, stderr: 'run 9 cannot be rerun; This workflow run cannot be retried' })
      const id = await open(deps, 'github-ci-outside', OPTIONS)
      const r = await call(deps, 'gate-resolve', { id, resolution: 'rerun' })
      expect(r.status).toBe(502)
      expect((r.body as { error: string }).error).toContain('This workflow run cannot be retried')
      expect(deps.getState().gates.find((g) => g.id === id)!.status).toBe('open')
      expect(taskOf(deps).status).toBe('blocked')
    })

    it('nothing to rerun on the waited head is a conflict, before GitHub is asked', async () => {
      const passed = { ...failedCi, verdict: 'passed' as const, failure: undefined, failing: undefined }
      for (const githubState of [{ binding: BOUND, headSha: SHA, ci: passed, log: [], seq: 0 }, { binding: BOUND, headSha: SHA, ci: { ...failedCi, sha: 'd'.repeat(40) }, log: [], seq: 0 }, { log: [], seq: 0 }]) {
        const { deps, ran } = rerunRig({ ok: true }, githubState)
        const id = await open(deps, 'github-ci-outside', OPTIONS)
        expect((await call(deps, 'gate-resolve', { id, resolution: 'rerun' })).status).toBe(409)
        expect(ran).toEqual([])
      }
    })
  })

  // G3b2 (S10): a check-unavailable question answers only what it offers
  it('check-unavailable refuses skip-check where the question does not offer it', async () => {
    const deps = seeded()
    const state = deps.getState()
    const gate = { id: 'gat_u', runId: 'run_1', taskId: 'tsk_l', question: 'q', options: ['retry', 'mark-failed'], kind: 'check-unavailable' as const, status: 'open' as const, createdAt: NOW }
    await deps.setState({ ...state, gates: [gate], tasks: state.tasks.map((t) => (t.id === 'tsk_l' ? { ...t, status: 'blocked' as const, ciWait: undefined } : t)) })
    deps.startValidation = () => {}
    expect((await call(deps, 'gate-resolve', { id: 'gat_u', resolution: 'skip-check' })).status).toBe(400)
  })
})

describe('handleCommand — task-update (전이 표 우회, task-13a)', () => {
  const seedTask = async (deps: OrchServerDeps): Promise<string> => {
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    return (task.body as { id: string }).id
  }

  /** taskId를 completed까지 실제로 진행시킨다(worker-start → send worker_done) —
   *  completed는 ALLOWED 표에서 전이가 전혀 없는 종단이라 이후 --status ready는
   *  canTransition으로는 절대 금지되는 전이다(우회 검증에 쓴다) */
  const seedCompletedTask = async (deps: OrchServerDeps): Promise<string> => {
    const taskId = await seedTask(deps)
    await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    const d = deps.getState().dispatches[0]
    await call(deps, 'send', {
      type: 'worker_done',
      taskId,
      dispatchId: d.id,
      outcome: 'succeeded',
      subject: 'a',
      body: 'b'
    })
    return taskId
  }

  // 설계 G4(명세 §30). 완료 강제는 그 사실과 이유가 남아야 한다 — 이 앱은 버튼을 따로 두지 않고
  // task-update 가 그 자리를 겸하므로, 요구도 기록도 여기 붙는다.
  const seedConvergingTask = async (deps: OrchServerDeps): Promise<string> => {
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', {
      account: 'acc1',
      runId,
      title: 't',
      spec: 's',
      validate: 'cfg1'
    })
    return (task.body as { id: string }).id
  }

  it('--max-total-minutes 가 정책에 실린다', async () => {
    const deps = makeDeps()
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true, maxTotalMinutes: 45 })
    expect(r.status).toBe(200)
    expect(deps.getState().jobs[0].convergence).toEqual({ maxTotalMinutes: 45 })
  })

  it('--max-total-minutes 는 --convergence 없이는 거절된다 — 나머지 셋과 같은 규칙', async () => {
    const deps = makeDeps()
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', maxTotalMinutes: 45 })
    expect(r.status).toBe(400)
    expect(String((r.body as { error: string }).error)).toContain('--max-total-minutes')
  })

  it('수렴하지 않은 Task 를 완료로 옮기려면 --reason 이 필요하다', async () => {
    const deps = makeDeps()
    const taskId = await seedConvergingTask(deps)
    const r = await call(deps, 'task-update', { id: taskId, status: 'completed' })
    expect(r.status).toBe(400)
    expect(String((r.body as { error: string }).error)).toContain('--reason')
    expect(deps.getState().tasks.find((t) => t.id === taskId)!.status).not.toBe('completed')
  })

  it('--reason 을 주면 완료되고 그 이유가 Task 에 남는다', async () => {
    const deps = makeDeps()
    const taskId = await seedConvergingTask(deps)
    const r = await call(deps, 'task-update', {
      id: taskId,
      status: 'completed',
      reason: '검사 환경이 이 기계에 없어 손으로 확인했다'
    })
    expect(r.status).toBe(200)
    const t = deps.getState().tasks.find((x) => x.id === taskId)!
    expect(t.status).toBe('completed')
    expect(t.completionOverride?.reason).toBe('검사 환경이 이 기계에 없어 손으로 확인했다')
  })

  // 요구는 강제인 경우에만 — 평범한 손보기까지 막으면 이 명령을 쓰던 구조 경로가 한 번에 막힌다
  it('자동 수정 없는 Run 의 완료는 이유를 묻지 않는다', async () => {
    const deps = makeDeps()
    const taskId = await seedTask(deps)
    const r = await call(deps, 'task-update', { id: taskId, status: 'completed' })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks.find((t) => t.id === taskId)!.completionOverride).toBeUndefined()
  })

  it('200이고 Task 상태가 바뀐다', async () => {
    const deps = makeDeps()
    const taskId = await seedTask(deps)
    const r = await call(deps, 'task-update', { id: taskId, status: 'blocked' })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks.find((t) => t.id === taskId)!.status).toBe('blocked')
  })

  // 사용자 판정: 가이드 8절이 "서킷 브레이크로 갇힌 Task를 task-update로
  // 구제한다"고 광고하는데 카운터가 남아 있으면 재디스패치가 여전히 막혀 그 구제가 성립하지
  // 않는다. D5로 세션 종료도 카운트하게 되면서 "워커 탭을 3번 닫으면 Task가 영구 불가"가
  // 실제 경로가 됐다.
  describe('서킷 카운터를 되돌린다', () => {
    /** 세션 종료로 닫힌 Dispatch를 FAILURE_LIMIT회 만들어 서킷을 연다 */
    const openCircuit = async (deps: OrchServerDeps, taskId: string): Promise<string> => {
      let dispatchId = ''
      for (let i = 1; i <= FAILURE_LIMIT; i++) {
        deps.startWorker = async () => ({
          sessionId: `sess${i}`,
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/a.md'
        })
        const started = await call(deps, 'worker-start', {
          taskId,
          agent: 'codex',
          account: 'acc1',
          worktree: 'current',
          ...(dispatchId ? { retryOf: dispatchId } : {})
        })
        dispatchId = (started.body as { dispatchId: string }).dispatchId
        await handleExit(deps, { sessionId: `sess${i}`, exitCode: 1 })
      }
      return dispatchId
    }

    it('서킷이 열린 Task에 task-update 후 worker-start --retry-of가 통과한다', async () => {
      const deps = makeDeps()
      const taskId = await seedTask(deps)
      const dispatchId = await openCircuit(deps, taskId)
      expect(deps.getState().tasks.find((t) => t.id === taskId)!.consecutiveFailures).toBe(
        FAILURE_LIMIT
      )
      // 카운터가 남아 있으면 상태만 바뀌고 이 재시도가 circuit break로 거부된다
      const blocked = await call(deps, 'worker-start', {
        taskId,
        agent: 'codex',
        account: 'acc1',
        worktree: 'current',
        retryOf: dispatchId
      })
      expect(blocked.status).toBe(400)
      expect(JSON.stringify(blocked.body)).toContain('circuit break')

      const updated = await call(deps, 'task-update', { id: taskId, status: 'ready' })
      expect(updated.status).toBe(200)
      expect(deps.getState().tasks.find((t) => t.id === taskId)!.consecutiveFailures).toBe(0)

      deps.startWorker = async () => ({
        sessionId: 'sess-after',
        cwd: 'D:/p',
        specPath: 'D:/p/orch/specs/a.md'
      })
      const retried = await call(deps, 'worker-start', {
        taskId,
        agent: 'codex',
        account: 'acc1',
        worktree: 'current',
        retryOf: dispatchId
      })
      expect(retried.status).toBe(200)
    })

    it('실패가 없던 Task의 카운터도 0으로 유지된다 — 다른 필드는 그대로다', async () => {
      const deps = makeDeps()
      const taskId = await seedTask(deps)
      const before = deps.getState().tasks.find((t) => t.id === taskId)!
      await call(deps, 'task-update', { id: taskId, status: 'blocked' })
      const after = deps.getState().tasks.find((t) => t.id === taskId)!
      expect(after.consecutiveFailures).toBe(0)
      expect(after.spec).toBe(before.spec)
      expect(after.deps).toBe(before.deps)
    })
  })

  it('전이 표가 금지하는 전이도 통과한다 — completed에서 ready로(우회 확인)', async () => {
    const deps = makeDeps()
    const taskId = await seedCompletedTask(deps)
    expect(deps.getState().tasks.find((t) => t.id === taskId)!.status).toBe('completed')
    const r = await call(deps, 'task-update', { id: taskId, status: 'ready' })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks.find((t) => t.id === taskId)!.status).toBe('ready')
  })

  it('우회 여부를 로그에 남긴다 — task id·이전 상태·새 상태·table-allowed=false', async () => {
    const logs: string[] = []
    const deps = { ...makeDeps(), log: (m: string) => logs.push(m) }
    const taskId = await seedCompletedTask(deps)
    await call(deps, 'task-update', { id: taskId, status: 'ready' })
    expect(
      logs.some(
        (l) =>
          l.includes(taskId) &&
          l.includes('completed') &&
          l.includes('ready') &&
          l.includes('table-allowed=false')
      )
    ).toBe(true)
  })

  it('허용되는 전이는 table-allowed=true로 로그에 남는다', async () => {
    const logs: string[] = []
    const deps = { ...makeDeps(), log: (m: string) => logs.push(m) }
    const taskId = await seedTask(deps)
    await call(deps, 'task-update', { id: taskId, status: 'blocked' })
    expect(logs.some((l) => l.includes('table-allowed=true'))).toBe(true)
  })

  it('--result를 주면 Task.result에 반영한다', async () => {
    const deps = makeDeps()
    const taskId = await seedTask(deps)
    const r = await call(deps, 'task-update', {
      id: taskId,
      status: 'failed',
      result: '수동 정정: 세션이 죽어 강제로 failed 처리'
    })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks.find((t) => t.id === taskId)!.result).toBe(
      '수동 정정: 세션이 죽어 강제로 failed 처리'
    )
  })

  it('A를 completed로 정정하면 A에 의존하던 pending Task B가 ready로 승격된다(recomputeReady)', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const a = await call(deps, 'task-create', { account: 'acc1', runId, title: 'a', spec: 's' })
    const aId = (a.body as { id: string }).id
    const b = await call(deps, 'task-create', { account: 'acc1', runId, title: 'b', spec: 's', deps: [aId] })
    const bId = (b.body as { id: string }).id
    expect(deps.getState().tasks.find((t) => t.id === bId)!.status).toBe('pending')
    const r = await call(deps, 'task-update', { id: aId, status: 'completed' })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks.find((t) => t.id === bId)!.status).toBe('ready')
  })

  it('B가 blocked(Gate)면 A를 완료시켜도 B는 blocked에 머문다 — recomputeReady는 blocked를 건드리지 않는다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const a = await call(deps, 'task-create', { account: 'acc1', runId, title: 'a', spec: 's' })
    const aId = (a.body as { id: string }).id
    const b = await call(deps, 'task-create', { account: 'acc1', runId, title: 'b', spec: 's', deps: [aId] })
    const bId = (b.body as { id: string }).id
    const gate = await call(deps, 'gate-create', { task: bId, question: 'q?' })
    expect(gate.status).toBe(200) // 사전조건: B가 blocked로 전이됐다
    expect(deps.getState().tasks.find((t) => t.id === bId)!.status).toBe('blocked')
    const r = await call(deps, 'task-update', { id: aId, status: 'completed' })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks.find((t) => t.id === bId)!.status).toBe('blocked')
  })

  it('유효하지 않은 --status는 400을 낸다', async () => {
    const deps = makeDeps()
    const taskId = await seedTask(deps)
    const before = deps.getState().tasks.find((t) => t.id === taskId)!.status
    const r = await call(deps, 'task-update', { id: taskId, status: 'bogus' })
    expect(r.status).toBe(400)
    expect(deps.getState().tasks.find((t) => t.id === taskId)!.status).toBe(before)
  })

  it('존재하지 않는 --id는 400을 낸다', async () => {
    const r = await call(makeDeps(), 'task-update', { id: 'tsk_missing', status: 'ready' })
    expect(r.status).toBe(404)
  })

  it('워커 세션이 부르면 403이다', async () => {
    const deps = makeDeps()
    const taskId = await seedTask(deps)
    await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    const r = await call(deps, 'task-update', { id: taskId, status: 'ready' }, 'sess1')
    expect(r.status).toBe(403)
  })
})

describe('handleCommand — tasks list --ready', () => {
  it('ready 상태만 걸러 준다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const a = await call(deps, 'task-create', { account: 'acc1', runId, title: 'a', spec: 's' })
    await call(deps, 'task-create', {
      account: 'acc1',
      runId,
      title: 'b',
      spec: 's',
      deps: [(a.body as { id: string }).id]
    })
    const r = await call(deps, 'tasks-list', { ready: true })
    const list = r.body as { id: string; title: string }[]
    expect(list.map((t) => t.title)).toEqual(['a'])
  })
  it('brief는 spec을 160자에서 자르고 표시를 남긴다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', runId: (run.body as { id: string }).id,
      title: 't',
      spec: 'x'.repeat(300) })
    const r = await call(deps, 'tasks-list', { brief: true })
    const list = r.body as { spec: string; spec_truncated: boolean }[]
    expect(list[0].spec.length).toBe(160)
    expect(list[0].spec_truncated).toBe(true)
  })
})

// 그 결함들의 뿌리는 server.ts와 coordinator.ts가 각각 openDispatch를 부르는
// 이중 호출이었다 — 한쪽만(Mock startWorker로) 테스트하면 이 회귀를 잡을 수 없다. 그래서
// 이 블록은 실제 OrchCoordinator를 OrchServerDeps.startWorker/releaseWorker의 구현으로
// 배선해 둘을 함께 검증한다(리뷰가 명시적으로 요구한 유일한 방법).
describe('handleCommand — worker-start × OrchCoordinator 통합 배선', () => {
  const makeWiredDeps = (
    coordOverrides: Partial<CoordinatorDeps> = {}
  ): OrchServerDeps & { state: OrchState } => {
    const box = { state: emptyState() as OrchState }
    const coordDeps: CoordinatorDeps = {
      spawnSession: async () => ({ id: 'sess1' }),
      writeToSession: () => {},
      isBusy: () => null,
      isAlive: () => true,
      killSession: () => {},
      createWorktree: async (a) => ({ path: path.join(dir, 'wt-' + a.name) }),
      mergeInto: async () => {
        throw new Error('nothing is merged here')
      },
      accountProvider: () => 'codex',
      specsDir,
      log: () => {},
      ...coordOverrides
    }
    const coordinator = new OrchCoordinator(coordDeps)
    return {
      state: box.state,
      getState: () => box.state,
      setState: async (next) => {
        box.state = next
      },
      // 실제 배선은 여기서 Task.accountIds 를 읽어 롤링 체인을 만든다(ipc.ts의 deps.startWorker) —
      // 이 테스트 배선은 그 계정 하나짜리 체인으로 충분하다(서버는 체인을 보지 않는다).
      startWorker: (a) => coordinator.startWorker({ ...a, rollAccountIds: [a.accountId] }),
      releaseWorker: async () => {},
      listAccounts: () => [{ id: 'acc1', label: '계정1', provider: 'codex' }],
      readWorker: async () => 'output',
      now: () => NOW
    } as OrchServerDeps & { state: OrchState }
  }

  const seedTask = async (deps: OrchServerDeps): Promise<string> => {
    const run = await call(deps, 'run-create', { objective: 'o', cwd: dir })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    return (task.body as { id: string }).id
  }
  /** taskId 와 같은 회차에 Task 하나를 더 만든다 — --terminal 재사용 후보 Dispatch 의 주인이다. */
  const seedSibling = async (deps: OrchServerDeps, taskId: string): Promise<string> => {
    const runId = deps.getState().tasks.find((t) => t.id === taskId)!.runId
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 'o', spec: 's' })
    return (task.body as { id: string }).id
  }

  it('worker-start 왕복이 200이고 dispatchId를 돌려준다 — openDispatch 이중 호출 회귀 방지', async () => {
    const deps = makeWiredDeps()
    const taskId = await seedTask(deps)
    const r = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    expect(r.status).toBe(200)
    const body = r.body as { dispatchId: string; sessionId: string }
    expect(body.dispatchId).toBeTruthy()
    expect(body.sessionId).toBe('sess1')
    // 이중으로 openDispatch가 불렸다면 두 번째 호출이 'dispatch already open'으로 400을
    // 내거나 dispatch가 2개 생겼을 것이다 — 회귀 방지의 핵심 단정.
    expect(deps.getState().dispatches).toHaveLength(1)
    expect(deps.getState().dispatches[0].id).toBe(body.dispatchId)
    expect(deps.getState().dispatches[0].sessionId).toBe('sess1')
  })

  it('스폰 실패 후 상태가 무결하다 — dispatch 0개·Task 원상태·거짓 status 없음, 같은 Task로 재시도하면 성공한다', async () => {
    let fail = true
    const deps = makeWiredDeps({
      spawnSession: async () => {
        if (fail) throw new Error('spawn failed')
        return { id: 'sess1' }
      }
    })
    const taskId = await seedTask(deps)
    const before = deps.getState().tasks.find((t) => t.id === taskId)!.status

    const r1 = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    expect(r1.status).toBe(400)
    expect(deps.getState().dispatches).toHaveLength(0)
    expect(deps.getState().tasks.find((t) => t.id === taskId)!.status).toBe(before)
    expect(deps.getState().messages.some((m) => m.type === 'status')).toBe(false)

    fail = false
    const r2 = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    expect(r2.status).toBe(200)
    expect(deps.getState().dispatches).toHaveLength(1)
  })

  it('스폰 대기 중 다른 워커의 worker_done이 착륙해도 patch가 그 결과를 덮어쓰지 않는다 (C3)', async () => {
    let releaseSpawn: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseSpawn = resolve
    })
    const deps = makeWiredDeps({
      spawnSession: async () => {
        await gate
        return { id: 'sess1' }
      }
    })
    const taskId = await seedTask(deps)
    const startPromise = call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    // handleCommand는 openDispatch를 커밋(await deps.setState)한 뒤에야 코디네이터의
    // startWorker(스폰 대기)로 들어간다 — setState mock에 내부 await가 없어 그 커밋은
    // call()이 반환을 완료한 시점에 이미 동기적으로 반영돼 있다.
    const dispatchId = deps.getState().dispatches[0].id
    const done = await call(deps, 'send', {
      type: 'worker_done',
      taskId,
      dispatchId,
      outcome: 'succeeded',
      subject: 's',
      body: 'b'
    })
    expect(done.status).toBe(200)
    releaseSpawn()
    const r = await startPromise
    expect(r.status).toBe(200)
    const d = deps.getState().dispatches.find((x) => x.id === dispatchId)!
    expect(d.outcome).toBe('succeeded') // patch가 이 값을 덮어쓰지 않았다
    expect(d.sessionId).toBe('sess1') // 그런데도 sessionId는 patch됐다
  })

  it('죽은 --terminal로 재사용을 시도하면 거부되고 dispatch가 남지 않는다', async () => {
    const deps = makeWiredDeps({ isAlive: () => false })
    const taskId = await seedTask(deps)
    const other = await seedSibling(deps, taskId)
    // 재사용 후보 dispatch를 직접 심는다(이미 종단된, 재사용 가능한 것처럼 보이는 상태) —
    // 실제로 살아 있는지는 isAlive만이 판정한다.
    await deps.setState({
      ...deps.getState(),
      dispatches: [
        {
          id: 'dsp_prev',
          taskId: other,
          provider: 'codex',
          accountId: 'acc1',
          sessionId: 'sessDead',
          cwd: dir,
          specPath: path.join(specsDir, 'x.md'),
          startedAt: NOW,
          workerState: 'stopped',
          outcome: 'succeeded',
          endedAt: NOW,
          retained: false
        }
      ]
    })
    const r = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current',
      terminal: 'sessDead'
    })
    expect(r.status).toBe(400)
    expect(JSON.stringify(r.body)).toContain('not alive')
    expect(deps.getState().dispatches.filter((x) => x.taskId === taskId)).toHaveLength(0)
  })

  it('아직 열린 dispatch가 쓰고 있는 세션은 --terminal로 재사용할 수 없다', async () => {
    // worker-start의 사전 검증(server.ts)은 "같은 taskId에 열린 dispatch"만 본다 — 다른 Task의
    // 열린 dispatch가 그 세션을 쓰고 있는 경우는 openDispatch의 sessionId 가드(state.ts)가
    // 잡는다. 이 조합이 통과하면 한 세션에 열린 dispatch가 둘이 되어, closeDispatch(첫 번째
    // 열린 것을 닫는다)와 releaseArgsFor(마지막에 열린 것이 소유자다)가 서로 다른 dispatch를
    // 가리킨다. 그 두 규칙이 만나는 경우 자체를 없애는 것이 이 거부다.
    const deps = makeWiredDeps({ isAlive: () => true })
    const taskId = await seedTask(deps)
    const other = await seedSibling(deps, taskId)
    await deps.setState({
      ...deps.getState(),
      dispatches: [
        {
          id: 'dsp_live',
          taskId: other,
          provider: 'codex',
          accountId: 'acc1',
          sessionId: 'sessLive',
          cwd: dir,
          specPath: path.join(specsDir, 'x.md'),
          startedAt: NOW,
          workerState: 'ready', // 열려 있다 — endedAt·outcome이 없다
          retained: false
        }
      ]
    })
    const r = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current',
      terminal: 'sessLive'
    })
    expect(r.status).toBe(400)
    expect(JSON.stringify(r.body)).toContain('sessionId already in use')
    expect(deps.getState().dispatches.filter((x) => x.taskId === taskId)).toHaveLength(0)
  })

  // **--terminal 은 같은 회차의 세션만 다시 쓴다.** 이전에는 "그 sessionId 를 가진 Dispatch 가
  // 어딘가 있다" 만 봤으므로, 다른 회차 워커의 세션 id 를 아는 코디네이터가 그 세션에 타이핑할 수
  // 있었다.
  /** taskId 를 한 번 돌려 끝낸다(worker-start → worker_done). 그 세션(sess1)은 살아 있고 열린
   *  Dispatch 가 없으니 --terminal 로 다시 쓸 수 있는 상태다. */
  const finishOnce = async (deps: OrchServerDeps, taskId: string): Promise<string> => {
    const r = await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    const { dispatchId, sessionId } = r.body as { dispatchId: string; sessionId: string }
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' })
    return sessionId
  }
  const runOf = (deps: OrchServerDeps, taskId: string): string =>
    deps.getState().tasks.find((t) => t.id === taskId)!.runId!

  it('같은 회차의 끝난 세션은 --terminal 로 다시 쓸 수 있다', async () => {
    const writes: string[] = []
    const deps = makeWiredDeps({ writeToSession: (id) => void writes.push(id) })
    const first = await seedTask(deps)
    const sessionId = await finishOnce(deps, first)
    const next = await call(deps, 'task-create', { account: 'acc1', runId: runOf(deps, first), title: 'n', spec: 's' })
    const nextId = (next.body as { id: string }).id
    writes.length = 0
    const r = await call(deps, 'worker-start', {
      taskId: nextId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current',
      terminal: sessionId
    })
    expect(r.status).toBe(200)
    expect((r.body as { sessionId: string }).sessionId).toBe(sessionId)
    expect(writes).toContain(sessionId)
  })

  // Task K: the protection the worker's session started in is on its Dispatch, and a reuse of that session (--terminal)
  // records the same; a Task's checks follow it (exec/checkSandbox.ts)
  it('records on the Dispatch the protection its session started in, and a reused session keeps it', async () => {
    const deps = makeWiredDeps({ spawnSession: async () => ({ id: 'sess1', sandboxKind: 'sandbox' as const }) })
    const first = await seedTask(deps)
    const sessionId = await finishOnce(deps, first)
    expect(deps.getState().dispatches[0]).toMatchObject({ sessionId, sandboxKind: 'sandbox' })
    const next = await call(deps, 'task-create', { account: 'acc1', runId: runOf(deps, first), title: 'n', spec: 's' })
    const r = await call(deps, 'worker-start', { taskId: (next.body as { id: string }).id, agent: 'codex', account: 'acc1', worktree: 'current', terminal: sessionId })
    expect(r.status).toBe(200)
    expect(deps.getState().dispatches[1]).toMatchObject({ sessionId, sandboxKind: 'sandbox' })
    // An unsandboxed start records nothing
    const plain = makeWiredDeps()
    await finishOnce(plain, await seedTask(plain))
    expect(plain.getState().dispatches[0]).not.toHaveProperty('sandboxKind')
  })

  it('다른 회차의 세션은 --terminal 로 다시 쓸 수 없다 — 403, 아무것도 타이핑하지 않는다', async () => {
    const writes: string[] = []
    const deps = makeWiredDeps({ writeToSession: (id) => void writes.push(id) })
    const other = await seedTask(deps)
    const sessionId = await finishOnce(deps, other)
    const mine = await seedTask(deps) // 새 run-create 이므로 다른 회차다
    expect(runOf(deps, mine)).not.toBe(runOf(deps, other))
    writes.length = 0
    const before = deps.getState().tasks.find((t) => t.id === mine)!.status
    const r = await call(deps, 'worker-start', {
      taskId: mine,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current',
      terminal: sessionId
    })
    expect(r.status).toBe(403)
    const msg = JSON.stringify(r.body)
    expect(msg).toContain(runOf(deps, other))
    expect(msg).toContain(runOf(deps, mine))
    expect(writes).toHaveLength(0)
    expect(deps.getState().dispatches.filter((x) => x.taskId === mine)).toHaveLength(0)
    expect(deps.getState().tasks.find((t) => t.id === mine)!.status).toBe(before)
  })

  // Universal agents Task 21c: an external agent's attempt has no terminal to type into
  it('--terminal naming an external agent’s session is refused early, saying so, and types nothing', async () => {
    const writes: string[] = []
    const deps = makeWiredDeps({ writeToSession: (id) => void writes.push(id) })
    const first = await seedTask(deps)
    await finishOnce(deps, first)
    const s2 = deps.getState()
    const template = s2.dispatches.find((d) => d.taskId === first)!
    await deps.setState({ ...s2, dispatches: [...s2.dispatches, { ...template, id: 'dsp_ext1', sessionId: 'acp:work-1', provider: 'claude', accountId: '', externalAgent: { id: 'ext_0a1b2c3d', name: 'Antigravity' } }] })
    const next = await call(deps, 'task-create', { account: 'acc1', runId: runOf(deps, first), title: 'n', spec: 's' })
    writes.length = 0
    const r = await call(deps, 'worker-start', { taskId: (next.body as { id: string }).id, agent: 'codex', account: 'acc1', worktree: 'current', terminal: 'acp:work-1' })
    expect(r.status).toBe(409)
    const msg = JSON.stringify(r.body)
    expect(msg).toContain('external agent')
    expect(msg).toContain('Antigravity')
    expect(msg).not.toContain('terminal is claude')
    expect(writes).toHaveLength(0)
  })

  it('어느 Dispatch 도 쓰지 않은 세션은 지금처럼 404 다', async () => {
    const deps = makeWiredDeps()
    const taskId = await seedTask(deps)
    const r = await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current',
      terminal: 'sessNobody'
    })
    expect(r.status).toBe(404)
    expect(JSON.stringify(r.body)).toContain('unknown terminal: sessNobody')
  })
})

describe('handleExit — probeLimit 배선과 쓰기 역전 회귀', () => {
  /** run + task + 열린 dispatch(sessionId='sess1')를 만든다. makeDeps().startWorker가 항상
   *  sess1을 돌려주는 스텁이라 'handleCommand — 역할 인가'의 seedWorker와 같은 모양이다. */
  const seedOpenDispatch = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    runId: string
  }> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    return { deps, runId }
  }

  it('probeLimit이 값을 주면 Dispatch에 실린다', async () => {
    const { deps } = await seedOpenDispatch()
    deps.probeLimit = async () => 1_700_000_000_000
    await handleExit(deps, { sessionId: 'sess1', exitCode: 1 })
    const d = deps.getState().dispatches[0]
    expect(d.limitResetsAt).toBe(1_700_000_000_000)
    expect(d.endedAt).toBeDefined()
  })

  it('probeLimit이 null이면 필드가 없다', async () => {
    const { deps } = await seedOpenDispatch()
    deps.probeLimit = async () => null
    await handleExit(deps, { sessionId: 'sess1', exitCode: 1 })
    const d = deps.getState().dispatches[0]
    expect('limitResetsAt' in d).toBe(false)
  })

  it('probeLimit이 던지면 handleExit은 던지지 않고 세션은 그대로 닫히며 log가 한 번 불린다', async () => {
    const { deps } = await seedOpenDispatch()
    const logs: string[] = []
    deps.probeLimit = async () => {
      throw new Error('probe boom')
    }
    deps.log = (m: string): void => {
      logs.push(m)
    }
    await expect(handleExit(deps, { sessionId: 'sess1', exitCode: 1 })).resolves.toBeUndefined()
    const d = deps.getState().dispatches[0]
    expect(d.endedAt).toBeDefined()
    expect(d.workerState).toBe('failed')
    expect('limitResetsAt' in d).toBe(false)
    expect(logs).toHaveLength(1)
  })

  it('probeLimit이 미주입이면 부르지 않고 기존 동작 그대로다', async () => {
    const { deps } = await seedOpenDispatch()
    await handleExit(deps, { sessionId: 'sess1', exitCode: 0 })
    const d = deps.getState().dispatches[0]
    expect(d.workerState).toBe('stopped')
    expect('limitResetsAt' in d).toBe(false)
    const msg = deps.getState().messages.find((m) => m.type === 'status')!
    expect(msg.subject).toBe('session ended without reporting')
  })

  it('무관한 세션의 exit은 상태를 한 글자도 바꾸지 않는다 (과거에 소실된 회귀)', async () => {
    // server.ts의 `r.value === null` 조기 반환이 그 가드다. 없으면 앱의 **모든** 세션 종료가
    // orchestration.json을 재기록한다 — 오케스트레이션과 무관한 사용자 탭을 닫을 때마다.
    const { deps } = await seedOpenDispatch()
    const before = deps.getState()
    let writes = 0
    const inner = deps.setState.bind(deps)
    deps.setState = async (next): Promise<void> => {
      writes++
      await inner(next)
    }
    await handleExit(deps, { sessionId: 'sess-of-a-user-tab', exitCode: 0 })
    expect(writes).toBe(0)
    expect(deps.getState()).toBe(before) // 같은 객체다 — 새 상태를 만들지도 않았다
    expect(deps.getState().dispatches[0].endedAt).toBeUndefined()
  })

  it('probeLimit의 await 동안 다른 상태 변경이 일어나도 잃지 않는다 — 쓰기 역전 회귀', async () => {
    const { deps, runId } = await seedOpenDispatch()
    // probeLimit 안에서 직접 deps.setState를 불러 상태를 바꾼다 — Run에 무관한 메시지 하나를
    // 추가한다. handleExit이 await 이전 스냅샷으로 closeDispatch를 부르면 이 변경이
    // setState(r.state)에 덮여 사라진다 (T7에서 실증된 것과 같은 쓰기 역전).
    deps.probeLimit = async () => {
      const before = deps.getState()
      await deps.setState({
        ...before,
        messages: [
          ...before.messages,
          {
            id: 'msg_concurrent',
            runId,
            type: 'status',
            subject: 'concurrent write',
            body: 'probeLimit await 동안의 다른 변경',
            answered: false,
            createdAt: NOW
          }
        ]
      })
      return null
    }
    await handleExit(deps, { sessionId: 'sess1', exitCode: 1 })
    expect(deps.getState().messages.some((m) => m.id === 'msg_concurrent')).toBe(true)
  })
})

// Remote short resources design §5.7: a work agent that ends while the Runtime is short has that in its record
describe('a work agent that ends while the Runtime is short', () => {
  const NOTE = "the Runtime's disk was full (12 MB free)"
  const seed = async (): Promise<{ deps: OrchServerDeps & { state: OrchState }; runId: string; taskId: string; dispatchId: string }> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    return { deps, runId, taskId, dispatchId: deps.getState().dispatches[0].id }
  }
  const statusOf = (deps: { getState(): OrchState }): Array<{ subject: string; body: string }> =>
    deps.getState().messages.filter((m) => m.type === 'status').map((m) => ({ subject: m.subject, body: m.body }))
  const failed = (taskId: string, dispatchId: string, outcome = 'failed'): Record<string, unknown> => ({
    type: 'worker_done',
    taskId,
    dispatchId,
    outcome,
    subject: 'the worker’s own words',
    body: 'npm ERR! ENOSPC'
  })

  it('an exit with no report carries the note at the end of its record', async () => {
    const { deps } = await seed()
    deps.shortNote = async () => NOTE
    await handleExit(deps, { sessionId: 'sess1', exitCode: 1 })
    expect(statusOf(deps)).toEqual([{ subject: 'session ended without reporting', body: `exitCode=1. No worker_done was received; ${NOTE}.` }])
  })

  it('an exit with nothing short, or with no such dep, is recorded as it always was', async () => {
    const plain = [{ subject: 'session ended without reporting', body: 'exitCode=1. No worker_done was received.' }]
    const a = await seed()
    a.deps.shortNote = async () => null
    await handleExit(a.deps, { sessionId: 'sess1', exitCode: 1 })
    expect(statusOf(a.deps)).toEqual(plain)
    const b = await seed()
    await handleExit(b.deps, { sessionId: 'sess1', exitCode: 1 })
    expect(statusOf(b.deps)).toEqual(plain)
  })

  it('a note that cannot be read costs the exit nothing: the session is closed, and the failure is logged once', async () => {
    const { deps } = await seed()
    const logs: string[] = []
    deps.log = (m: string): void => void logs.push(m)
    deps.shortNote = async () => {
      throw new Error('statfs failed')
    }
    await expect(handleExit(deps, { sessionId: 'sess1', exitCode: 1 })).resolves.toBeUndefined()
    expect(deps.getState().dispatches[0].endedAt).toBeDefined()
    expect(statusOf(deps)).toEqual([{ subject: 'session ended without reporting', body: 'exitCode=1. No worker_done was received.' }])
    expect(logs.filter((l) => l.includes('statfs failed'))).toHaveLength(1)
  })

  it('the exit of a session that is no work agent asks nothing', async () => {
    const { deps } = await seed()
    const shortNote = vi.fn(async () => NOTE)
    deps.shortNote = shortNote
    await handleExit(deps, { sessionId: 'sess-of-a-user-tab', exitCode: 1 })
    expect(shortNote).not.toHaveBeenCalled()
  })

  it('a change made while the note is read is not lost', async () => {
    const { deps, runId } = await seed()
    deps.shortNote = async () => {
      const before = deps.getState()
      await deps.setState({
        ...before,
        messages: [...before.messages, { id: 'msg_meanwhile', runId, type: 'status', subject: 'meanwhile', body: 'another write', answered: false, createdAt: NOW }]
      })
      return NOTE
    }
    await handleExit(deps, { sessionId: 'sess1', exitCode: 1 })
    expect(deps.getState().messages.some((m) => m.id === 'msg_meanwhile')).toBe(true)
    expect(deps.getState().dispatches[0].endedAt).toBeDefined()
  })

  it('a failed report gets one more message with the note, and the worker’s own words stay as sent', async () => {
    const { deps, taskId, dispatchId } = await seed()
    deps.shortNote = async () => NOTE
    expect((await call(deps, 'send', failed(taskId, dispatchId))).status).toBe(200)
    expect(statusOf(deps)).toEqual([{ subject: 'failed while the Runtime was short', body: `The work agent reported failed; ${NOTE}.` }])
    const note = deps.getState().messages.find((m) => m.subject === 'failed while the Runtime was short')!
    expect(note).toMatchObject({ taskId, dispatchId, type: 'status', answered: false })
    const own = deps.getState().messages.find((m) => m.type === 'worker_done')!
    expect(own).toMatchObject({ subject: 'the worker’s own words', body: 'npm ERR! ENOSPC' })
    expect(deps.getState().dispatches[0].outcome).toBe('failed')
  })

  it('the same report sent again adds no second message', async () => {
    const { deps, taskId, dispatchId } = await seed()
    deps.shortNote = async () => NOTE
    await call(deps, 'send', failed(taskId, dispatchId))
    expect((await call(deps, 'send', failed(taskId, dispatchId))).status).toBe(200)
    expect(statusOf(deps)).toHaveLength(1)
  })

  it('a report of success asks nothing and adds nothing', async () => {
    const { deps, taskId, dispatchId } = await seed()
    const shortNote = vi.fn(async () => NOTE)
    deps.shortNote = shortNote
    expect((await call(deps, 'send', failed(taskId, dispatchId, 'succeeded'))).status).toBe(200)
    expect(shortNote).not.toHaveBeenCalled()
    expect(statusOf(deps)).toEqual([])
  })

  it('a failed report with nothing short, with no such dep, or with a note that cannot be read, adds nothing', async () => {
    const a = await seed()
    a.deps.shortNote = async () => null
    await call(a.deps, 'send', failed(a.taskId, a.dispatchId))
    expect(statusOf(a.deps)).toEqual([])
    const b = await seed()
    await call(b.deps, 'send', failed(b.taskId, b.dispatchId))
    expect(statusOf(b.deps)).toEqual([])
    const c = await seed()
    const logs: string[] = []
    c.deps.log = (m: string): void => void logs.push(m)
    c.deps.shortNote = async () => {
      throw new Error('statfs failed')
    }
    expect((await call(c.deps, 'send', failed(c.taskId, c.dispatchId))).status).toBe(200)
    expect(statusOf(c.deps)).toEqual([])
    expect(c.deps.getState().dispatches[0].outcome).toBe('failed')
    expect(logs.filter((l) => l.includes('statfs failed'))).toHaveLength(1)
  })

  it('a usage limit and a short Runtime are both said, each in its own message', async () => {
    const { deps, taskId, dispatchId } = await seed()
    deps.probeLimit = async () => 1_700_000_000_000
    deps.shortNote = async () => NOTE
    await call(deps, 'send', failed(taskId, dispatchId))
    expect(statusOf(deps).map((m) => m.subject)).toEqual(['session ended at a usage limit', 'failed while the Runtime was short'])
  })
})

describe("send --type worker_done --outcome failed: 한도 탐침", () => {
  /** run + task + 열린 dispatch(sessionId='sess1')를 만든다 — handleExit 블록의 seedOpenDispatch와
   *  같은 모양이다. */
  const seedOpenDispatch = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    runId: string
    taskId: string
    dispatchId: string
  }> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', {
      taskId,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    const dispatchId = deps.getState().dispatches[0].id
    return { deps, runId, taskId, dispatchId }
  }

  it('worker_done --outcome failed에서 탐침이 불리고 값이 Dispatch에 실린다', async () => {
    const { deps, taskId, dispatchId } = await seedOpenDispatch()
    let probeCalls = 0
    deps.probeLimit = async () => {
      probeCalls++
      return 1_700_000_000_000
    }
    const r = await call(deps, 'send', {
      type: 'worker_done',
      taskId,
      dispatchId,
      outcome: 'failed',
      subject: 'a',
      body: 'b'
    })
    expect(r.status).toBe(200)
    expect(probeCalls).toBe(1)
    const d = deps.getState().dispatches.find((x) => x.id === dispatchId)!
    expect(d.limitResetsAt).toBe(1_700_000_000_000)
    expect(d.outcome).toBe('failed')
  })

  it("outcome: 'completed'(succeeded)에서는 탐침을 부르지 않는다", async () => {
    const { deps, taskId, dispatchId } = await seedOpenDispatch()
    let probeCalls = 0
    deps.probeLimit = async () => {
      probeCalls++
      return 1_700_000_000_000
    }
    const r = await call(deps, 'send', {
      type: 'worker_done',
      taskId,
      dispatchId,
      outcome: 'succeeded',
      subject: 'a',
      body: 'b'
    })
    expect(r.status).toBe(200)
    expect(probeCalls).toBe(0)
    const d = deps.getState().dispatches.find((x) => x.id === dispatchId)!
    expect('limitResetsAt' in d).toBe(false)
  })

  it('탐침이 던져도 worker_done은 200을 반환한다', async () => {
    const { deps, taskId, dispatchId } = await seedOpenDispatch()
    const logs: string[] = []
    deps.probeLimit = async () => {
      throw new Error('probe boom')
    }
    deps.log = (m: string): void => {
      logs.push(m)
    }
    const r = await call(deps, 'send', {
      type: 'worker_done',
      taskId,
      dispatchId,
      outcome: 'failed',
      subject: 'a',
      body: 'b'
    })
    expect(r.status).toBe(200)
    const d = deps.getState().dispatches.find((x) => x.id === dispatchId)!
    expect(d.outcome).toBe('failed')
    expect('limitResetsAt' in d).toBe(false)
    expect(logs).toHaveLength(1)
  })

  it('한도로 실패한 worker_done도 inbox에 status 메시지를 남긴다 (오케스트레이터 가이드 §7, 리뷰 I3)', async () => {
    const { deps, taskId, dispatchId } = await seedOpenDispatch()
    deps.probeLimit = async () => 1_700_000_000_000
    const r = await call(deps, 'send', {
      type: 'worker_done',
      taskId,
      dispatchId,
      outcome: 'failed',
      subject: '워커 자체 보고',
      body: '문구가 나오고 멈췄다'
    })
    expect(r.status).toBe(200)
    const messages = deps.getState().messages
    // 워커가 직접 보낸 worker_done 메시지(subject·body)는 그대로 남는다 — 탐침이 덮어쓰지 않는다.
    expect(
      messages.some((m) => m.type === 'worker_done' && m.subject === '워커 자체 보고')
    ).toBe(true)
    // closeDispatch(handleExit 경로, state.ts)와 같은 형식의 별도 status 메시지가 추가된다.
    const status = messages.find((m) => m.type === 'status' && m.dispatchId === dispatchId)
    expect(status?.subject).toBe('session ended at a usage limit')
    expect(status?.body).toContain(new Date(1_700_000_000_000).toISOString())
    expect(status?.body).toContain('--retry-of')
  })

  it('probeLimit의 await 동안 다른 상태 변경이 일어나도 잃지 않는다 — 쓰기 역전 회귀 (리뷰 I4)', async () => {
    const { deps, runId, taskId, dispatchId } = await seedOpenDispatch()
    // probeLimit 안에서 직접 deps.setState를 불러 상태를 바꾼다 — handleExit 블록의 "쓰기 역전
    // 회귀" 테스트와 같은 형태다. server.ts가 probeLimit의 await 이후 deps.getState()를 다시
    // 읽지 않고 진입 시점 스냅샷(s)으로 applyWorkerDone을 부르면 이 변경이 setState(nextState)에
    // 덮여 사라진다 — 이 테스트를 그 되돌린 코드로 실제로 돌려 실패를 확인했다(리뷰 I4, 보고서
    // 참고).
    deps.probeLimit = async () => {
      const before = deps.getState()
      await deps.setState({
        ...before,
        messages: [
          ...before.messages,
          {
            id: 'msg_concurrent',
            runId,
            type: 'status',
            subject: 'concurrent write',
            body: 'probeLimit await 동안의 다른 변경',
            answered: false,
            createdAt: NOW
          }
        ]
      })
      return null
    }
    await call(deps, 'send', {
      type: 'worker_done',
      taskId,
      dispatchId,
      outcome: 'failed',
      subject: 'a',
      body: 'b'
    })
    expect(deps.getState().messages.some((m) => m.id === 'msg_concurrent')).toBe(true)
  })
})

describe('unregisterRolling — Dispatch 가 닫히는데 세션은 살아 있는 자리', () => {
  /** run + task + 열린 dispatch(sessionId='sess1') + unregisterRolling 기록 */
  const seed = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    taskId: string
    dispatchId: string
    dropped: string[]
  }> => {
    const deps = makeDeps()
    const dropped: string[] = []
    deps.unregisterRolling = (sessionId) => dropped.push(sessionId)
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    return { deps, taskId, dispatchId: deps.getState().dispatches[0].id, dropped }
  }

  it('worker_done 이 그 세션의 롤링 체인을 걷는다', async () => {
    const { deps, taskId, dispatchId, dropped } = await seed()
    const r = await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' },
      'sess1'
    )
    expect(r.status).toBe(200)
    expect(dropped).toEqual(['sess1'])
  })

  // 재전송은 아무것도 닫지 않는다(alreadyReported) — 그때 걷는 것은 이미 걷힌 것을 또 부르는 일이다
  it('worker_done 재전송에서는 다시 걷지 않는다', async () => {
    const { deps, taskId, dispatchId, dropped } = await seed()
    const done = { type: 'worker_done', taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }
    await call(deps, 'send', done, 'sess1')
    const again = await call(deps, 'send', done, 'sess1')
    expect(again.body).toBe('alreadyReported')
    expect(dropped).toEqual(['sess1'])
  })

  // 이 명령은 어떤 프로세스도 건드리지 않는다 — Dispatch 만 닫히고 세션은 살아 있을 수 있다
  it('worker-abandon 도 걷는다', async () => {
    const { deps, dispatchId, dropped } = await seed()
    const r = await call(deps, 'worker-abandon', { dispatch: dispatchId })
    expect(r.status).toBe(200)
    expect(dropped).toEqual(['sess1'])
  })

  // 세션을 죽이는 경로에서는 부르지 않는다 — 종료가 스스로 체인을 버린다(handleExit → disposeChain)
  it('worker-stop 은 걷지 않는다 — 세션을 죽이는 경로다', async () => {
    const { deps, dispatchId, dropped } = await seed()
    const r = await call(deps, 'worker-stop', { dispatch: dispatchId })
    expect(r.status).toBe(200)
    expect(dropped).toEqual([])
  })

  it('세션 종료(handleExit)도 걷지 않는다 — 롤링이 이미 버렸다', async () => {
    const { deps, dropped } = await seed()
    await handleExit(deps, { sessionId: 'sess1', exitCode: 0 })
    expect(deps.getState().dispatches[0].endedAt).toBeDefined()
    expect(dropped).toEqual([])
  })

  // 주입되지 않은 배선(기존 테스트 포함)에서 보고 경로가 그대로 도는지 — 선택적 dep 관례
  it('주입되지 않아도 worker_done 은 그대로 200 이다', async () => {
    const { deps, taskId, dispatchId } = await seed()
    deps.unregisterRolling = undefined
    const r = await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' },
      'sess1'
    )
    expect(r.status).toBe(200)
  })
})

describe('run-create — cwd 정규화', () => {
  it('해석기가 주입되면 그것이 돌려준 값을 cwd로 저장한다', async () => {
    const deps = makeDeps()
    deps.resolveProjectRoot = async () => 'D:/proj'
    const r = await call(deps, 'run-create', { objective: '목표', cwd: 'D:/proj/src/main' })
    expect(r.status).toBe(200)
    expect(deps.getState().jobs[0].cwd).toBe('D:/proj')
  })

  it('해석기에 주어진 --cwd 를 그대로 넘긴다', async () => {
    const deps = makeDeps()
    const seen: string[] = []
    deps.resolveProjectRoot = async (cwd) => {
      seen.push(cwd)
      return 'D:/proj'
    }
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/proj/src/main' })
    expect(seen).toEqual(['D:/proj/src/main'])
  })

  // 선택적 의존성 관례 — 주입하지 않는 기존 호출자(테스트 포함)는 그대로 동작해야 한다
  it('해석기가 없으면 주어진 --cwd 를 그대로 저장한다', async () => {
    const deps = makeDeps()
    const r = await call(deps, 'run-create', { objective: '목표', cwd: 'D:/proj/src/main' })
    expect(r.status).toBe(200)
    expect(deps.getState().jobs[0].cwd).toBe('D:/proj/src/main')
  })

  // 배선(ipc.ts)은 계정마다 파일시스템을 훑고 git 까지 부른다. 거기서 난 실패가 Run 생성을
  // 막으면 코디네이터가 아무 작업도 시작하지 못한다 — handleExit 이 probeLimit 을 감싼 것과 같다
  it('해석기가 실패하면 주어진 --cwd 를 그대로 저장한다', async () => {
    const deps = makeDeps()
    const logged: string[] = []
    deps.log = (m) => logged.push(m)
    deps.resolveProjectRoot = async () => {
      throw new Error('EACCES')
    }
    const r = await call(deps, 'run-create', { objective: '목표', cwd: 'D:/proj/src/main' })
    expect(r.status).toBe(200)
    expect(deps.getState().jobs[0].cwd).toBe('D:/proj/src/main')
    expect(logged.some((m) => m.includes('EACCES'))).toBe(true)
  })

  it('objective 가 비면 정규화 이전에 거절한다', async () => {
    const deps = makeDeps()
    let called = false
    deps.resolveProjectRoot = async (cwd) => {
      called = true
      return cwd
    }
    const r = await call(deps, 'run-create', { objective: '  ', cwd: 'D:/proj' })
    expect(r.status).toBe(400)
    expect(called).toBe(false)
  })
})

describe('task-create --validate 와 run-configs', () => {
  it('--validate 를 Task 에 저장한다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    const r = await call(deps, 'task-create', { account: 'acc1', spec: '작업', validate: 'cfg1' })
    expect(r.status).toBe(200)
    // validateConfigId(단수)는 더 쓰지 않는다 — 옛 단일 값도 한 칸짜리 목록으로 저장한다
    // (server.ts task-create, 설계 D8).
    expect(deps.getState().tasks[0].validateConfigIds).toEqual(['cfg1'])
    expect(deps.getState().tasks[0]).not.toHaveProperty('validateConfigId')
  })

  it('--validate 없이 만든 Task 에는 그 필드가 없다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업' })
    expect(deps.getState().tasks[0].validateConfigIds).toBeUndefined()
  })

  it('run-configs 는 주입된 목록을 그대로 돌려준다', async () => {
    const deps = makeDeps()
    deps.listRunConfigs = async () => [{ id: 'cfg1', name: '테스트', type: 'npm' }]
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    const r = await call(deps, 'run-configs', {})
    expect(r.status).toBe(200)
    expect(r.body).toEqual([{ id: 'cfg1', name: '테스트', type: 'npm' }])
  })

  // 주입되지 않는 기존 호출자(테스트 포함)가 깨지면 안 된다 — now?/log?/backup? 와 같은 관례다
  it('listRunConfigs 가 주입되지 않으면 빈 목록이다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    const r = await call(deps, 'run-configs', {})
    expect(r.status).toBe(200)
    expect(r.body).toEqual([])
  })

  // 워커도 자기가 무엇으로 검증될지 볼 수 있어야 한다 — 상태를 바꾸지 않는 읽기 명령이다
  it('워커 세션도 run-configs 를 부를 수 있다', async () => {
    const deps = makeDeps()
    deps.listRunConfigs = async () => [{ id: 'cfg1', name: '테스트', type: 'npm' }]
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업' })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const workerSession = deps.getState().dispatches[0].sessionId
    const r = await call(deps, 'run-configs', {}, workerSession)
    expect(r.status).toBe(200)
  })
})

describe('task-create --account', () => {
  // 기본 makeDeps 는 계정을 하나만 준다 — 목록 문법을 보려면 같은 provider 의 계정이 둘 있어야 한다
  const accountDeps = () => ({
    ...makeDeps(),
    listAccounts: () => [
      { id: 'acc1', label: '계정1', provider: 'codex' as const },
      { id: 'acc2', label: '계정2', provider: 'codex' as const }
    ]
  })

  /** claude 와 codex 를 함께 가진 목록 — 섞인 지정을 거절하는지 보려면 두 provider 가 필요하다 */
  const mixedDeps = (): OrchServerDeps & { state: OrchState } =>
    Object.assign(makeDeps(), {
      listAccounts: () => [
        { id: 'cl1', label: 'claude1', provider: 'claude' as const },
        { id: 'cl2', label: 'claude2', provider: 'claude' as const },
        { id: 'cx1', label: 'codex1', provider: 'codex' as const }
      ]
    })

  // 이 목록이 provider 의 유일한 출처이므로(Task.accountIds), 없으면 어느 CLI 로 띄울지 알 방법이
  // 없다. 예전에는 Run 이 provider 를 들고 있어 비워 두면 그 provider 의 기본 계정으로 갔다.
  it('--account 가 없으면 거절한다 — provider 의 출처가 이 목록뿐이다', async () => {
    const deps = accountDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const r = await call(deps, 'task-create', { runId, spec: 's' })
    expect(r.status).toBe(400)
    expect(String((r.body as { error?: string }).error)).toContain('--account is required')
    expect(deps.getState().tasks).toHaveLength(0)
  })

  // Phase 5 A1: an external agent works a Task instead of accounts
  it('takes --external-agent in place of --account, and refuses both, or an id that is not one', async () => {
    const deps = accountDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const r = await call(deps, 'task-create', { runId, spec: 's', externalAgent: 'ext_0a1b2c3d' })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks[0]).toMatchObject({ externalAgentId: 'ext_0a1b2c3d' })
    expect(deps.getState().tasks[0].accountIds).toBeUndefined()
    const both = await call(deps, 'task-create', { runId, spec: 's', externalAgent: 'ext_0a1b2c3d', account: 'a1' })
    expect(both).toMatchObject({ status: 400, body: { error: '--external-agent works the Task instead of accounts: give one or the other' } })
    const bad = await call(deps, 'task-create', { runId, spec: 's', externalAgent: 'gemini' })
    expect(bad).toMatchObject({ status: 400, body: { error: '--external-agent must be an external agent id (ext_ and 8 hex, from Settings, Agents)' } })
  })

  // 섞이면 첫 계정으로 띄운 CLI 가 한도에 걸렸을 때 다른 CLI 의 계정으로 갈아타려 한다 — 그것은
  // 갈아타기가 아니라 다른 프로그램을 띄우는 일이다
  it('서로 다른 provider 가 섞인 목록을 거절한다', async () => {
    const deps = mixedDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const r = await call(deps, 'task-create', { runId, spec: 's', account: 'cl1,cx1' })
    expect(r.status).toBe(400)
    const err = String((r.body as { error?: string }).error)
    // 어느 칸이 어긋났는지 말한다 — 목록이 셋 넷이면 "섞였다"만으로는 어디를 고칠지 알 수 없다
    expect(err).toContain('must not mix providers')
    expect(err).toContain('cl1 is claude')
    expect(err).toContain('cx1 is codex')
    expect(deps.getState().tasks).toHaveLength(0)
  })

  it('같은 provider 끼리면 그대로 받는다 — 순서도 그대로다', async () => {
    const deps = mixedDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const r = await call(deps, 'task-create', { runId, spec: 's', account: 'cl2,cl1' })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks.at(-1)?.accountIds).toEqual(['cl2', 'cl1'])
  })

  // 한 Run 에 두 provider 의 Task 가 섞이는 것은 **막지 않는다** — provider 를 Run 에서 Task 로
  // 내린 이유가 그것이다. 거절은 한 Task 안의 목록에만 적용된다.
  it('같은 Run 에 claude Task 와 codex Task 가 함께 있을 수 있다', async () => {
    const deps = mixedDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    expect((await call(deps, 'task-create', { runId, spec: 'a', account: 'cl1' })).status).toBe(200)
    expect((await call(deps, 'task-create', { runId, spec: 'b', account: 'cx1' })).status).toBe(200)
    expect(deps.getState().tasks.map((t) => t.accountIds)).toEqual([['cl1'], ['cx1']])
  })

  it('--account 는 쉼표로 순서 있는 목록을 받는다', async () => {
    const deps = accountDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const r = await call(deps, 'task-create', { runId, spec: 's', account: 'acc2,acc1' })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks.at(-1)?.accountIds).toEqual(['acc2', 'acc1'])
  })

  it('--account 하나는 원소 하나인 목록이다 (기존 호출)', async () => {
    const deps = accountDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const r = await call(deps, 'task-create', { runId, spec: 's', account: 'acc1' })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks.at(-1)?.accountIds).toEqual(['acc1'])
  })

  // **없는 계정은 404 다** — 적은 id 가 없다는 것이고, `run-create --coordinator-account` 가
  // 같은 사실을 이미 404 로 말한다. 빈 칸·중복·provider 섞임은 인자가 틀린 것이라 400 그대로다.
  it('목록의 어느 한 칸이라도 모르는 계정이면 404 로 거절한다', async () => {
    const deps = accountDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const r = await call(deps, 'task-create', { runId, spec: 's', account: 'acc1,nope' })
    expect(r.status).toBe(404)
    expect((r.body as { error: string }).error).toBe('unknown account: nope')
  })

  it('같은 계정을 두 번 적으면 거절한다', async () => {
    const deps = accountDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const r = await call(deps, 'task-create', { runId, spec: 's', account: 'acc1,acc1' })
    expect(r.status).toBe(400)
    expect((r.body as { error: string }).error).toMatch(/acc1/)
  })

  it('쉼표만 있거나 빈 칸이 섞이면 거절한다', async () => {
    const deps = accountDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    // 상태 코드만으로는 이 검사를 못 박지 못한다 — 빈 칸은 언제나 동시에 "모르는 계정"이거나
    // (트림하면 빈 문자열은 목록에 없다) 중복(빈 문자열끼리는 서로 같다)이기도 해서, 이 검사를
    // 지워도 다른 두 검사 중 하나가 대신 400 을 낸다. 메시지까지 맞춰야 이 검사 자체를 본다.
    const commaOnly = await call(deps, 'task-create', { runId, spec: 's', account: ',' })
    expect(commaOnly.status).toBe(400)
    expect((commaOnly.body as { error: string }).error).toBe(
      '--account must not contain an empty entry'
    )
    const mixedEmpty = await call(deps, 'task-create', { runId, spec: 's', account: 'acc1,,acc2' })
    expect(mixedEmpty.status).toBe(400)
    expect((mixedEmpty.body as { error: string }).error).toBe(
      '--account must not contain an empty entry'
    )
  })
})

describe('worker_done 이 검증을 시작한다', () => {
  it('검증이 걸린 Task 가 끝나면 startValidation 을 부른다', async () => {
    const deps = makeDeps()
    const started: { taskId: string; cwd: string }[] = []
    deps.startValidation = (a) => void started.push(a)
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', validate: 'cfg1' })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const d = deps.getState().dispatches[0]
    await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: d.id, outcome: 'succeeded', subject: 's', body: 'b' },
      d.sessionId
    )
    expect(deps.getState().tasks[0].status).toBe('validating')
    expect(started).toEqual([{ taskId, cwd: d.cwd }])
  })

  it('검증이 없는 Task 는 startValidation 을 부르지 않는다', async () => {
    const deps = makeDeps()
    const started: { taskId: string; cwd: string }[] = []
    deps.startValidation = (a) => void started.push(a)
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업' })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const d = deps.getState().dispatches[0]
    await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: d.id, outcome: 'succeeded', subject: 's', body: 'b' },
      d.sessionId
    )
    expect(deps.getState().tasks[0].status).toBe('completed')
    expect(started).toEqual([])
  })

  // **주입되지 않으면 검증이 없는 것으로 동작한다**(스펙 5절). validating 으로 보내면 결과를
  // 가져다줄 것이 아무것도 없어 Task 가 영원히 그 상태이고, recomputeReady 는 completed 만
  // 승격시키므로 의존 Task 는 전부 pending 에 멈춘다 — 선택적 의존성이 저하하는 대신 Task 를
  // 고립시키는 것이다. 같은 자루의 listRunConfigs 는 빈 목록으로 올바르게 저하한다.
  it('startValidation 이 주입되지 않으면 검증 없이 completed 로 간다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', validate: 'cfg1' })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const d = deps.getState().dispatches[0]
    const r = await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: d.id, outcome: 'succeeded', subject: 's', body: 'b' },
      d.sessionId
    )
    expect(r.status).toBe(200)
    expect(deps.getState().tasks[0].status).toBe('completed')
  })

  // 재전송(재시도 네트워크 요청 등)은 applyWorkerDone 이 상태를 바꾸지 않고 'alreadyReported' 를
  // 돌려주는 문서화된 idempotent 경로다 — 이 경우 startValidation 을 다시 부르면 같은 cwd 에
  // 검증이 중복으로 큐잉되고, 그 사이 Task 가 재시도돼 validating 으로 다시 들어왔다면 낡은
  // 검증의 종료 코드가 새 시도를 정산해 버린다.
  it('재전송된 worker_done 은 startValidation 을 다시 부르지 않는다', async () => {
    const deps = makeDeps()
    const started: { taskId: string; cwd: string }[] = []
    deps.startValidation = (a) => void started.push(a)
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', validate: 'cfg1' })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const d = deps.getState().dispatches[0]
    const args = {
      type: 'worker_done',
      taskId,
      dispatchId: d.id,
      outcome: 'succeeded',
      subject: 's',
      body: 'b'
    }
    await call(deps, 'send', args, d.sessionId)
    expect(started).toHaveLength(1)
    const r2 = await call(deps, 'send', args, d.sessionId)
    expect(r2.body).toBe('alreadyReported')
    expect(started).toHaveLength(1) // 재전송으로 다시 큐잉되지 않는다
  })
})

describe('task-create --review 와 검토 라우팅', () => {
  it('task-create --review 가 reviewRequested 를 켠다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', review: true })
    expect(deps.getState().tasks[0].reviewRequested).toBe(true)
  })

  it('--review 없이 만든 Task 는 reviewRequested 가 없다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업' })
    expect(deps.getState().tasks[0].reviewRequested).toBeUndefined()
  })

  // 이것이 이 Task 의 핵심이다 — 검토 Dispatch 의 보고가 구현 보고로 처리되면 Task 가 두 번 끝난다
  it('검토 Dispatch 로 온 worker_done 은 applyReviewResult 로 간다', async () => {
    // review: true 인 Dispatch, reviewing 인 Task → worker_done succeeded → completed
    // 그리고 'review passed' status 메시지가 남는다
    const deps = makeDeps()
    deps.startReview = () => {}
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', review: true })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const impl = deps.getState().dispatches[0]
    await call(
      deps,
      'send',
      {
        type: 'worker_done',
        taskId,
        dispatchId: impl.id,
        outcome: 'succeeded',
        subject: 's',
        body: 'b'
      },
      impl.sessionId
    )
    expect(deps.getState().tasks[0].status).toBe('reviewing')
    // 검토 Dispatch를 직접 주입한다 — 그것을 여는 배선(startReview 구현)은 이 Task의 몫이 아니다.
    // 다른 provider(codex)를 쓴다 — 구현은 claude였다.
    const reviewDispatch = {
      id: 'dsp_review',
      taskId,
      provider: 'codex' as const,
      accountId: 'acc1',
      sessionId: 'sess_review',
      cwd: 'D:/p',
      specPath: 'D:/p/orch/specs/review.md',
      review: true,
      startedAt: NOW,
      workerState: 'ready' as const,
      retained: false
    }
    await deps.setState({
      ...deps.getState(),
      dispatches: [...deps.getState().dispatches, reviewDispatch]
    })
    const r = await call(
      deps,
      'send',
      {
        type: 'worker_done',
        taskId,
        dispatchId: reviewDispatch.id,
        outcome: 'succeeded',
        subject: 's',
        body: '리뷰 통과'
      },
      reviewDispatch.sessionId
    )
    expect(r.status).toBe(200)
    expect(deps.getState().tasks[0].status).toBe('completed')
    expect(
      deps.getState().messages.some((m) => m.subject === 'review passed')
    ).toBe(true)
  })

  it('구현 Dispatch 로 온 worker_done 은 지금과 똑같이 처리된다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업' })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const d = deps.getState().dispatches[0]
    const r = await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: d.id, outcome: 'succeeded', subject: 's', body: 'b' },
      d.sessionId
    )
    expect(r.status).toBe(200)
    expect(r.body).toBe('accepted')
    expect(deps.getState().tasks[0].status).toBe('completed')
  })

  it('startReview 가 주입되지 않으면 canReview: false 가 넘어간다', async () => {
    // reviewRequested 가 걸린 Task 도 성공 보고에 곧바로 completed 로 간다
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', review: true })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const d = deps.getState().dispatches[0]
    const r = await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: d.id, outcome: 'succeeded', subject: 's', body: 'b' },
      d.sessionId
    )
    expect(r.status).toBe(200)
    expect(deps.getState().tasks[0].status).toBe('completed')
  })

  it('Task 가 reviewing 이 되면 startReview 를 taskId 로 부른다', async () => {
    // cwd 는 넘기지 않는다 — 배선이 구현 Dispatch 에서 얻는다(그 Dispatch 를 어차피 찾아야 한다)
    const deps = makeDeps()
    const started: { taskId: string }[] = []
    deps.startReview = (a) => void started.push(a)
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', review: true })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const d = deps.getState().dispatches[0]
    await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: d.id, outcome: 'succeeded', subject: 's', body: 'b' },
      d.sessionId
    )
    expect(deps.getState().tasks[0].status).toBe('reviewing')
    expect(started).toEqual([{ taskId }])
  })

  it('재전송(alreadyReported)에는 startReview 를 부르지 않는다', async () => {
    // startValidation 이 같은 이유로 result.value === 'accepted' 를 본다
    const deps = makeDeps()
    const started: { taskId: string }[] = []
    deps.startReview = (a) => void started.push(a)
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', review: true })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const d = deps.getState().dispatches[0]
    const args = {
      type: 'worker_done',
      taskId,
      dispatchId: d.id,
      outcome: 'succeeded',
      subject: 's',
      body: 'b'
    }
    await call(deps, 'send', args, d.sessionId)
    expect(started).toHaveLength(1)
    const r2 = await call(deps, 'send', args, d.sessionId)
    expect(r2.body).toBe('alreadyReported')
    expect(started).toHaveLength(1)
  })

  // TASK_STATUSES 는 손수 쓴 목록이라 빠뜨려도 컴파일은 통과한다 — task-update가 그 목록으로
  // --status 를 검증하는 실제 지점이다(task-list는 필터일 뿐 검증하지 않는다).
  it('task-update --status reviewing 이 거절되지 않는다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    const task = await call(deps, 'task-create', { account: 'acc1', spec: '작업' })
    const taskId = (task.body as { id: string }).id
    const r = await call(deps, 'task-update', { id: taskId, status: 'reviewing' })
    expect(r.status).toBe(200)
  })
})

// 검토 Dispatch 는 앱이 띄운 것이고, 코디네이터에게는 그것을 다시 띄우는 명령이 없다 — 그래서 그것이
// 스스로 끝나지 못한 두 경우(세션이 죽는다 / 한도에 걸려 실패를 보고한다)를 서버가 각각 받아 준다.
describe('검토 Dispatch 가 스스로 끝나지 못했을 때 — handleExit 의 Gate 와 한도 탐침', () => {
  /** Task 를 reviewing 까지 보내고 열린 검토 Dispatch(sessionId='sess_review')를 넣는다 — '검토
   *  라우팅' 블록과 같은 주입 방식이다(검토 Dispatch 를 여는 배선은 ipc.ts 의 몫이라 서버에 없다).
   *  consecutiveFailures 는 2 로 둔다: FAILURE_LIMIT 이 3 이므로, 여기서 한 번 더 오르면 회로가
   *  끊긴다 — 검토자가 죽은 것만으로 그렇게 되어서는 안 된다는 것이 이 블록의 요점이다. */
  const seedReviewing = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    taskId: string
    reviewId: string
  }> => {
    const deps = makeDeps()
    deps.startReview = () => {}
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', review: true })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const impl = deps.getState().dispatches[0]
    await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: impl.id, outcome: 'succeeded', subject: 's', body: 'b' },
      impl.sessionId
    )
    const reviewId = 'dsp_review'
    await deps.setState({
      ...deps.getState(),
      tasks: deps.getState().tasks.map((t) => (t.id === taskId ? { ...t, consecutiveFailures: 2 } : t)),
      dispatches: [
        ...deps.getState().dispatches,
        {
          id: reviewId,
          taskId,
          provider: 'codex' as const,
          accountId: 'acc1',
          sessionId: 'sess_review',
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/review.md',
          review: true,
          startedAt: NOW,
          workerState: 'ready' as const,
          retained: false
        }
      ]
    })
    return { deps, taskId, reviewId }
  }

  it('검토자 세션이 보고 없이 죽으면 Gate 가 열리고 Task 가 blocked 로 간다', async () => {
    const { deps, taskId, reviewId } = await seedReviewing()
    await handleExit(deps, { sessionId: 'sess_review', exitCode: 1 })
    const st = deps.getState()
    expect(st.dispatches.find((d) => d.id === reviewId)!.endedAt).toBeDefined()
    expect(st.tasks[0].status).toBe('blocked')
    expect(st.gates).toHaveLength(1)
    expect(st.gates[0].taskId).toBe(taskId)
    // 끝난 일을 버리지 않는 탈출구가 질문에 실린다(blockForReview)
    expect(st.gates[0].question).toContain('task-update --status completed')
    // 코디네이터를 깨우는 수단은 메시지뿐이다 — Gate 만 만들고 알리지 않으면 아무도 오지 않는다
    expect(st.messages.some((m) => m.type === 'decision_gate' && m.taskId === taskId)).toBe(true)
  })

  // closeDispatch 가 올린 값을 되돌린다. 남겨 두면 검토자가 세 번 죽는 것만으로 멀쩡한 작업의 회로가
  // 끊기고, 그것은 이 Gate 가 막으려는 바로 그 일이다.
  it('검토자가 죽어 열린 Gate 는 consecutiveFailures 를 올리지 않는다', async () => {
    const { deps } = await seedReviewing()
    await handleExit(deps, { sessionId: 'sess_review', exitCode: 1 })
    expect(deps.getState().tasks[0].consecutiveFailures).toBe(2)
    expect(deps.getState().tasks[0].consecutiveFailures).toBeLessThan(FAILURE_LIMIT)
  })

  it('asks in the app’s language, and in English when that cannot be read', async () => {
    const asked = async (lang?: OrchServerDeps['lang']): Promise<string> => {
      const { deps, reviewId } = await seedReviewing()
      if (lang) deps.lang = lang
      await handleExit(deps, { sessionId: 'sess_review', exitCode: 1 })
      return deps.getState().gates[0].question.replace(reviewId, 'dsp')
    }
    const en = /^The review could not be run: the reviewer's session ended without a report \(dispatch=dsp\)\n/
    expect(await asked()).toMatch(en)
    expect(await asked(async () => { throw new Error('the app is gone') })).toMatch(en)
    expect(await asked(() => 'ko')).toMatch(/^검토를 실행할 수 없습니다: 검토자의 세션이 보고 없이 끝났습니다\(dispatch=dsp\)\n/)
  })

  // 구현 Dispatch 의 종료는 한 글자도 달라지지 않는다 — Task 는 dispatched 에 남고(--retry-of 가
  // 집어 간다) 카운터는 올라간다.
  it('구현 Dispatch 가 죽으면 Gate 를 열지 않고 기존 동작 그대로다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업' })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'codex', account: 'acc1' })
    await handleExit(deps, { sessionId: 'sess1', exitCode: 1 })
    expect(deps.getState().gates).toHaveLength(0)
    expect(deps.getState().tasks[0].status).toBe('dispatched')
    expect(deps.getState().tasks[0].consecutiveFailures).toBe(1)
  })

  // 탐침이 검토 분기보다 위에 있어야 한다. 아래에 있으면 이 보고는 탐침을 지나지 못하고 코디네이터는
  // "검토자가 반려했다"만 읽는다 — 멀쩡한 작업에 구현자를 다시 띄우고, 계정이 언제 풀리는지는 아무도
  // 모른다. 가이드 7절의 "limitResetsAt 이 붙으면 받은편지함에도 status 메시지로 온다"가 이 경로에도
  // 적용된다.
  it('한도에 걸린 검토자의 failed 보고도 limitResetsAt 과 status 메시지를 남긴다', async () => {
    const { deps, taskId, reviewId } = await seedReviewing()
    const probed: string[] = []
    deps.probeLimit = async (d) => {
      probed.push(d.id)
      return 1_700_000_000_000
    }
    const r = await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: reviewId, outcome: 'failed', subject: '반려', body: '부족하다' },
      'sess_review'
    )
    expect(r.status).toBe(200)
    expect(probed).toEqual([reviewId])
    const st = deps.getState()
    expect(st.dispatches.find((d) => d.id === reviewId)!.limitResetsAt).toBe(1_700_000_000_000)
    const status = st.messages.find(
      (m) => m.dispatchId === reviewId && m.subject === 'session ended at a usage limit'
    )
    expect(status?.body).toContain(new Date(1_700_000_000_000).toISOString())
    // 검토 판정 자체는 그대로 반영된다 — 탐침이 그것을 덮지 않는다
    expect(st.tasks[0].status).toBe('failed')
    expect(st.messages.some((m) => m.subject === 'review failed')).toBe(true)
  })

  // Remote short resources design §5.7: a reviewer that fails on a full disk has that in the Task's record as well
  it('a reviewer’s failed report while the Runtime is short gets the note too, and the verdict stands', async () => {
    const { deps, taskId, reviewId } = await seedReviewing()
    deps.shortNote = async () => "the Runtime's disk was full (12 MB free)"
    const r = await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: reviewId, outcome: 'failed', subject: '반려', body: '부족하다' },
      'sess_review'
    )
    expect(r.status).toBe(200)
    const st = deps.getState()
    const note = st.messages.find((m) => m.dispatchId === reviewId && m.subject === 'failed while the Runtime was short')
    expect(note?.body).toBe("The work agent reported failed; the Runtime's disk was full (12 MB free).")
    expect(st.tasks[0].status).toBe('failed')
  })

  it('검토자가 succeeded 로 보고하면 탐침을 부르지 않는다', async () => {
    const { deps, taskId, reviewId } = await seedReviewing()
    let calls = 0
    deps.probeLimit = async () => {
      calls++
      return 1_700_000_000_000
    }
    await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: reviewId, outcome: 'succeeded', subject: 's', body: 'b' },
      'sess_review'
    )
    expect(calls).toBe(0)
    expect(deps.getState().tasks[0].status).toBe('completed')
    expect('limitResetsAt' in deps.getState().dispatches.find((d) => d.id === reviewId)!).toBe(false)
  })
})

// Job Continuity P1: a worker Dispatch that closes on its own, with no reported outcome, is a
// stranded Task. handleExit is the only place that observes that moment, so it is also the only
// place that can hand the dispatch id to recovery.
describe('handleExit — onDispatchLost hands a stranded implementer to recovery', () => {
  /** run + task + open implementer dispatch (sessionId='sess1') — same shape as the probeLimit
   *  block's seedOpenDispatch, plus the dispatchId onDispatchLost is expected to report. */
  const seedOpenDispatch = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    dispatchId: string
  }> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    const dispatchId = deps.getState().dispatches[0].id
    return { deps, dispatchId }
  }

  /** Task in `reviewing` with an open review Dispatch (sessionId='sess_review') — same injection
   *  shape as the 'task-create --review 와 검토 라우팅' and '검토 Dispatch 가 스스로 끝나지 못했을 때'
   *  blocks build: the review Dispatch is appended straight onto state (the wiring that opens it is
   *  not the server's job), not routed through worker-start. */
  const seedReviewing = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    reviewDispatchId: string
  }> => {
    const deps = makeDeps()
    deps.startReview = () => {}
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', review: true })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const impl = deps.getState().dispatches[0]
    await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: impl.id, outcome: 'succeeded', subject: 's', body: 'b' },
      impl.sessionId
    )
    const reviewDispatchId = 'dsp_review'
    await deps.setState({
      ...deps.getState(),
      dispatches: [
        ...deps.getState().dispatches,
        {
          id: reviewDispatchId,
          taskId,
          provider: 'codex' as const,
          accountId: 'acc1',
          sessionId: 'sess_review',
          cwd: 'D:/p',
          specPath: 'D:/p/orch/specs/review.md',
          review: true,
          startedAt: NOW,
          workerState: 'ready' as const,
          retained: false
        }
      ]
    })
    return { deps, reviewDispatchId }
  }

  it('an implementer dispatch that ends without reporting reaches onDispatchLost with its own dispatch id', async () => {
    const lost: string[] = []
    const { deps, dispatchId } = await seedOpenDispatch()
    deps.onDispatchLost = (a) => lost.push(a.dispatchId)
    await handleExit(deps, { sessionId: 'sess1', exitCode: 1 })
    expect(lost).toEqual([dispatchId])
  })

  // The failure this whole slice exists to prevent, arriving through the one path nobody traced. The
  // socket to the Host drops while the Host is alive and still running the ptys; every handle ends
  // with PTY_LOST_SIGHT_EXIT_CODE, SessionManager records the session exited, and if that reached
  // closeDispatch the reconciler would read the worker as lost and start a second agent in the same
  // worktree as the one still running.
  it('an exit that only says the app lost sight of the pty leaves the Dispatch open and writes nothing', async () => {
    const { deps } = await seedOpenDispatch()
    const before = deps.getState()
    let writes = 0
    const inner = deps.setState.bind(deps)
    deps.setState = async (next): Promise<void> => {
      writes++
      await inner(next)
    }
    await handleExit(deps, { sessionId: 'sess1', exitCode: PTY_LOST_SIGHT_EXIT_CODE })
    expect(writes).toBe(0)
    expect(deps.getState()).toBe(before) // the same object — no new state was even built
    expect(deps.getState().dispatches[0].endedAt).toBeUndefined()
    expect(deps.getState().dispatches[0].workerState).toBe('ready')
  })

  it('a lost-sight exit is not reported to recovery either', async () => {
    const lost: string[] = []
    const { deps } = await seedOpenDispatch()
    deps.onDispatchLost = (a) => lost.push(a.dispatchId)
    await handleExit(deps, { sessionId: 'sess1', exitCode: PTY_LOST_SIGHT_EXIT_CODE })
    expect(lost).toEqual([])
  })

  it("a reviewer's exit does not reach onDispatchLost — its Gate is the recovery path", async () => {
    const lost: string[] = []
    const { deps } = await seedReviewing()
    deps.onDispatchLost = (a) => lost.push(a.dispatchId)
    await handleExit(deps, { sessionId: 'sess_review', exitCode: 1 })
    expect(lost).toEqual([])
    // Proof the reviewer branch was actually taken, not that the fixture failed to open a review
    // dispatch: the Gate is the recovery path for a reviewer that ends without reporting.
    const st = deps.getState()
    expect(st.tasks[0].status).toBe('blocked')
    expect(st.gates).toHaveLength(1)
  })
})

// ── 이음매를 통과하는 통합 테스트 ──────────────────────────────────────────────
// 층마다 테스트가 있었는데 리뷰가 낸 Critical 은 그 사이에 살아 있었다: 검증 결과가 Message 를
// 만들지 않아 코디네이터가 영원히 알지 못한다는 것. handleCommand('send', worker_done) 에서
// 시작해 가짜 ValidatorRunner 와 TaskValidator 를 지나, **Task 상태와 결과 받은편지함(check)을
// 함께** 단언한다 — 코디네이터를 깨우는 수단은 메시지뿐이므로 상태만 보는 단언으로는 이 결함이
// 잡히지 않는다.
describe('worker_done → 검증 실행 → 결과 (배선 통합)', () => {
  /** ipc.ts 가 하는 배선과 같은 모양으로 서버·검증기·순수 계층을 잇는다 */
  const wire = async (): Promise<{
    deps: OrchServerDeps
    validator: TaskValidator
    started: { cwd: string; taskId: string; configId: string; runId: string }[]
    taskId: string
    cwd: string
  }> => {
    const deps = makeDeps()
    const started: { cwd: string; taskId: string; configId: string; runId: string }[] = []
    const validator = new TaskValidator({
      runner: {
        start: async (a) => {
          const runId = `run_${started.length + 1}`
          started.push({ ...a, runId })
          return { runId, name: a.configId }
        },
        output: () => '빌드 로그 꼬리',
        stop: () => {}
      },
      onSettled: async ({ taskId, results }) => {
        const r = applyValidationResult(deps.getState(), { taskId, results }, NOW)
        if (r.ok) await deps.setState(r.state)
      },
      onCannotRun: async ({ taskId, reason }) => {
        const r = blockForValidation(deps.getState(), { taskId, reason }, NOW)
        if (r.ok) await deps.setState(r.state)
      }
    })
    deps.startValidation = ({ taskId, cwd }) => {
      // ipc.ts 의 실제 배선과 같은 모양 — checkConfigIdsOf 가 옛 단일 값(validateConfigId)과 새
      // 목록(validateConfigIds)을 함께 본다(convergence.ts). 이 shim 이 단수만 읽던 채로 남아 있으면
      // task-create 가 목록만 싣는 지금 배선과 갈라진 채 계속 통과한다.
      const task = deps.getState().tasks.find((t) => t.id === taskId)
      validator.enqueue({ taskId, cwd, configIds: task ? checkConfigIdsOf(task) : [] })
    }
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', validate: 'cfg1' })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const d = deps.getState().dispatches[0]
    await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: d.id, outcome: 'succeeded', subject: 's', body: 'b' },
      d.sessionId
    )
    // 코디네이터가 실제로 하는 일: worker_done 배치를 받아 ack 한다. 이 ack 뒤에는 새 메시지가
    // 붙지 않는 한 check 가 아무것도 돌려주지 않는다 — 그것이 이 결함의 증상이었다.
    const first = (await call(deps, 'check', {})).body as { deliveryId: string }
    await call(deps, 'check', { ack: first.deliveryId })
    await vi.waitFor(() => expect(started).toHaveLength(1))
    return { deps, validator, started, taskId, cwd: d.cwd }
  }

  it('worker_done 성공은 Task 를 validating 으로 보내고 그 cwd 에서 검증을 시작한다', async () => {
    const { deps, started, taskId, cwd } = await wire()
    expect(deps.getState().tasks[0].status).toBe('validating')
    expect(started).toEqual([{ taskId, cwd, configId: 'cfg1', runId: 'run_1' }])
  })

  it('검증 실패는 Task 를 failed 로 보내고 status 메시지를 코디네이터에게 배달한다', async () => {
    const { deps, validator, started, taskId } = await wire()
    validator.onRunExit({ runId: started[0].runId, exitCode: 2 })
    await vi.waitFor(() => expect(deps.getState().tasks[0].status).toBe('failed'))
    const r = await call(deps, 'check', {})
    const body = r.body as { count: number; messages: { type: string; subject: string; body: string; taskId?: string }[] }
    expect(body.count).toBe(1)
    expect(body.messages[0].type).toBe('status')
    expect(body.messages[0].subject).toBe('validation failed')
    expect(body.messages[0].taskId).toBe(taskId)
    expect(body.messages[0].body).toContain('exitCode=2')
    expect(body.messages[0].body).toContain('빌드 로그 꼬리')
  })

  // 통과도 배달돼야 한다 — 의존 Task 가 풀린 것을 모르면 코디네이터는 다음 Task 를 띄우지 않는다
  it('검증 통과는 Task 를 completed 로 보내고 그것도 배달된다', async () => {
    const { deps, validator, started } = await wire()
    validator.onRunExit({ runId: started[0].runId, exitCode: 0 })
    await vi.waitFor(() => expect(deps.getState().tasks[0].status).toBe('completed'))
    const r = await call(deps, 'check', {})
    const body = r.body as { messages: { subject: string }[] }
    expect(body.messages.map((m) => m.subject)).toEqual(['validation passed'])
  })

  // 검증을 아예 돌릴 수 없으면 Gate 다. 이쪽은 createGate 가 decision_gate 메시지를 붙여 원래부터
  // 통보되고 있었다 — 그 비대칭이 위의 두 경로에 메시지가 없다는 것을 확정해 준 근거다.
  it('검증을 돌릴 수 없으면 Gate 가 열리고 decision_gate 가 배달된다', async () => {
    const deps = makeDeps()
    const validator = new TaskValidator({
      runner: {
        start: async () => {
          throw new Error('NO_CONFIG: cfg1')
        },
        output: () => '',
        stop: () => {}
      },
      onSettled: async () => {},
      onCannotRun: async ({ taskId, reason }) => {
        const r = blockForValidation(deps.getState(), { taskId, reason }, NOW)
        if (r.ok) await deps.setState(r.state)
      }
    })
    deps.startValidation = ({ taskId, cwd }) => {
      // ipc.ts 의 실제 배선과 같은 모양 — checkConfigIdsOf 가 옛 단일 값(validateConfigId)과 새
      // 목록(validateConfigIds)을 함께 본다(convergence.ts). 이 shim 이 단수만 읽던 채로 남아 있으면
      // task-create 가 목록만 싣는 지금 배선과 갈라진 채 계속 통과한다.
      const task = deps.getState().tasks.find((t) => t.id === taskId)
      validator.enqueue({ taskId, cwd, configIds: task ? checkConfigIdsOf(task) : [] })
    }
    await call(deps, 'run-create', { objective: '목표', cwd: 'D:/p' })
    await call(deps, 'task-create', { account: 'acc1', spec: '작업', validate: 'cfg1' })
    const taskId = deps.getState().tasks[0].id
    await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' })
    const d = deps.getState().dispatches[0]
    await call(
      deps,
      'send',
      { type: 'worker_done', taskId, dispatchId: d.id, outcome: 'succeeded', subject: 's', body: 'b' },
      d.sessionId
    )
    await vi.waitFor(() => expect(deps.getState().tasks[0].status).toBe('blocked'))
    const r = await call(deps, 'check', { types: 'decision_gate' })
    const body = r.body as { messages: { type: string; body: string }[] }
    expect(body.messages.some((m) => m.type === 'decision_gate' && m.body.includes('NO_CONFIG'))).toBe(true)
  })
})

// 자동 정리(store.ts 의 TTL)는 **끝난** Run 만, 그것도 30일 뒤에 버린다. 끝나지 않은 Run 은 영원히
// 남으므로 사람이 물러나게 할 길이 있어야 한다 — 이 명령이 그 자리다.
describe('tasks-media and tasks-media-chunk', () => {
  const seeded = (): ReturnType<typeof makeDeps> & { asked: unknown[] } => {
    const tried = { id: 'd1', taskId: 't1', sessionId: 's', accountId: 'acc1', provider: 'codex', cwd: 'D:/wt/a', startedAt: NOW, endedAt: NOW, outcome: 'succeeded' }
    const deps = makeDeps({
      ...emptyState(),
      tasks: [{ id: 't1', title: 't', spec: 's', status: 'completed', deps: [], createdAt: NOW, updatedAt: NOW }, { id: 't2', title: 'u', spec: 's', status: 'ready', deps: [], createdAt: NOW, updatedAt: NOW }] as never,
      dispatches: [tried] as never
    })
    const asked: unknown[] = []
    deps.resultFiles = {
      kept: async () => ({ files: 0, bytes: 0 }),
      list: async (span) => (asked.push(span), { total: 1, cut: false, files: [{ rel: 'a.mp4', kind: 'video', size: 6, mtimeMs: 1, dir: 'D:/wt/a' }] }),
      chunk: async (span, file, a) => (asked.push([span, file, a]), { refused: { status: 409, code: 'FILE_REPLACED', message: 'again' } })
    }
    return Object.assign(deps, { asked })
  }
  const span = { folder: 'D:/wt/a', since: Date.parse(NOW), until: Date.parse(NOW) }
  const person = { role: 'controller', sessionId: '', principal: { clientId: 'c', name: 'laptop', permission: 'read-only', kind: 'person' } } as never
  it('lists what the Task made, with its folder for this computer’s own window only', async () => {
    const deps = seeded()
    expect((await call(deps, 'tasks-media', { id: 't1' })).body).toMatchObject({ files: [{ rel: 'a.mp4', dir: 'D:/wt/a' }] })
    const afar = await handleCommand(deps, person, 'tasks-media', { id: 't1' })
    expect(afar.body).toEqual({ total: 1, cut: false, files: [{ rel: 'a.mp4', kind: 'video', size: 6, mtimeMs: 1 }] })
    expect(deps.asked).toEqual([span, span])
    expect((await call(deps, 'tasks-media', { id: 't2' })).body).toEqual({ total: 0, cut: false, files: [] })
  })
  it('reads a piece, and says why not in the port’s own code', async () => {
    const deps = seeded()
    const since = { identity: '1:2', size: 6 }
    const r = await call(deps, 'tasks-media-chunk', { id: 't1', file: 'a.mp4', offset: 2, length: 4, since })
    expect(deps.asked).toEqual([[span, 'a.mp4', { offset: 2, length: 4, since }]])
    expect(r).toMatchObject({ status: 409, body: { code: 'FILE_REPLACED' } })
    expect((await call(deps, 'tasks-media-chunk', { id: 't1', offset: 0, length: 1 })).status).toBe(400)
    expect((await call(deps, 'tasks-media-chunk', { id: 't1', file: 'a.mp4', offset: 0, length: 1, since: 3 })).status).toBe(400)
    expect((await call(deps, 'tasks-media-chunk', { id: 't2', file: 'a.mp4', offset: 0, length: 1 })).status).toBe(404)
  })
  it('asks the computer the Task ran on, and says which one could not answer', async () => {
    const deps = seeded()
    const remote = { key: 'plc_1', runtimeId: 'rt_box', computer: 'build-box', base: 'b0', phase: 'placed' }
    const s = deps.getState()
    await deps.setState({ ...s, dispatches: s.dispatches.map((d) => ({ ...d, remote })) as never })
    expect((await call(deps, 'tasks-media', { id: 't1' })).status).toBe(409)
    const sent: unknown[] = []
    let answer: { status: number; body: unknown } = { status: 200, body: { total: 0, cut: false, files: [] } }
    deps.computers = { media: async (...a: unknown[]) => (sent.push(a), answer) } as never
    expect(await call(deps, 'tasks-media', { id: 't1' })).toEqual(answer)
    const piece = { file: 'a.mp4', offset: 2, length: 4 }
    answer = { status: 503, body: { error: 'off', code: 'RUNTIME_OFFLINE', on: 'build-box' } }
    expect(await call(deps, 'tasks-media-chunk', { id: 't1', ...piece })).toEqual(answer)
    expect(sent).toEqual([[remote, 'placements-media', {}], [remote, 'placements-media-chunk', piece]])
    expect(deps.asked).toEqual([])
    // Its record there was deleted, or it was never handed over whole
    answer = { status: 404, body: { error: 'no', code: 'PLACEMENT_UNKNOWN' } }
    expect((await call(deps, 'tasks-media', { id: 't1' })).body).toEqual({ total: 0, cut: false, files: [] })
    expect(await call(deps, 'tasks-media-chunk', { id: 't1', ...piece })).toMatchObject({ status: 404, body: { code: 'FILE_NOT_FOUND' } })
  })
  it('is for a person, of a Task that exists and a revision it had, where its files are', async () => {
    const deps = seeded()
    for (const cmd of ['tasks-media', 'tasks-media-chunk']) {
      expect((await handleCommand(deps, { role: 'cli', sessionId: 'sess1' }, cmd, { id: 't1', file: 'a.mp4' })).status, cmd).toBe(403)
      expect((await call(deps, cmd, { id: 'nope', file: 'a.mp4' })).status, cmd).toBe(404)
      expect((await call(deps, cmd, { file: 'a.mp4' })).status, cmd).toBe(400)
      expect((await call(deps, cmd, { id: 't1', file: 'a.mp4', revision: 0 })).status, cmd).toBe(400)
    }
    delete deps.resultFiles
    expect((await call(deps, 'tasks-media', { id: 't1' })).status).toBe(409)
  })
})

describe('runs-kept', () => {
  const at = (runId: string, cwd: string): OrchState['dispatches'][number] =>
    ({ id: `d_${runId}_${cwd}`, taskId: `t_${runId}`, sessionId: 's', accountId: 'acc1', provider: 'codex', attempt: 1, startedAt: NOW, endedAt: NOW, cwd }) as never
  const two = async (): Promise<ReturnType<typeof makeDeps> & { asked: string[][]; ids: string[] }> => {
    const deps = makeDeps()
    const ids: string[] = []
    for (const objective of ['a', 'b']) ids.push(((await call(deps, 'run-create', { objective, cwd: 'D:/p' })).body as { id: string }).id)
    const s = deps.getState()
    await deps.setState({
      ...s,
      tasks: ids.map((runId) => ({ id: `t_${runId}`, runId, title: 't', spec: 's', status: 'completed', deps: [], createdAt: NOW, updatedAt: NOW }) as never),
      dispatches: [at(ids[0], 'D:/wt/a'), at(ids[0], 'D:/wt/a'), at(ids[0], 'D:/wt/shared'), at(ids[1], 'D:/wt/shared')]
    })
    const asked: string[][] = []
    deps.resultFiles = { kept: async (folders: readonly string[]) => (asked.push([...folders]), { files: 3, bytes: 70 }) } as never
    return Object.assign(deps, { asked, ids })
  }
  it('says what goes with a Run, of the folders no other Run names, and deletes nothing', async () => {
    const deps = await two()
    expect(await call(deps, 'runs-kept', { id: deps.ids[0] })).toEqual({ status: 200, body: { files: 3, bytes: 70 } })
    expect(deps.asked).toEqual([['D:/wt/a']])
    expect(deps.getState().runs).toHaveLength(2)
  })
  it('is for a person, of a Run that exists, where the files are', async () => {
    const deps = await two()
    expect((await handleCommand(deps, { role: 'cli', sessionId: 'sess1' }, 'runs-kept', { id: deps.ids[0] })).status).toBe(403)
    expect((await call(deps, 'runs-kept', { id: 'run_nope' })).status).toBe(404)
    expect((await call(deps, 'runs-kept', {})).status).toBe(400)
    delete deps.resultFiles
    expect((await call(deps, 'runs-kept', { id: deps.ids[0] })).status).toBe(409)
  })
})

describe('run-delete', () => {
  it('없는 Run 은 거절한다', async () => {
    const deps = makeDeps()
    const r = await call(deps, 'run-delete', { id: 'run_nope' })
    expect(r.status).toBe(404)
  })

  it('--id 가 없으면 거절한다', async () => {
    const deps = makeDeps()
    expect((await call(deps, 'run-delete', {})).status).toBe(400)
  })

  // reset 과 같은 판정이고 같은 이유다: 삭제는 되돌릴 수 없으므로 도는 상태에서 다룰 것을 하나 더
  // 만들지 않는다. 세션까지 죽이게 하면 커밋 안 된 작업이 조용히 사라진다
  it('그 Run 에 열린 Dispatch 가 있으면 409 로 거절한다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    await call(deps, 'worker-start', {
      taskId: (task.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    const r = await call(deps, 'run-delete', { id: runId })
    expect(r.status).toBe(409)
    expect(deps.getState().runs).toHaveLength(1)
  })

  it('도는 워커가 없으면 그 Run 과 딸린 것을 지운다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const r = await call(deps, 'run-delete', { id: runId })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ deleted: runId, tasks: 1 })
    expect(deps.getState().runs).toHaveLength(0)
    expect(deps.getState().tasks).toHaveLength(0)
  })

  // 다른 Run 의 열린 Dispatch 는 이 Run 의 삭제를 막지 않는다 — 판정이 폴더나 앱 전체가 아니라
  // **그 Run** 을 봐야 한다. reset 과 다른 점이 이것이다
  it('다른 Run 이 돌고 있어도 이 Run 은 지운다', async () => {
    const deps = makeDeps()
    const busy = await call(deps, 'run-create', { objective: 'busy', cwd: 'D:/p' })
    const busyId = (busy.body as { id: string }).id
    const bt = await call(deps, 'task-create', { account: 'acc1', runId: busyId, title: 'bt', spec: 's' })
    await call(deps, 'worker-start', {
      taskId: (bt.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    const idle = await call(deps, 'run-create', { objective: 'idle', cwd: 'D:/p' })
    const idleId = (idle.body as { id: string }).id
    expect((await call(deps, 'run-delete', { id: idleId })).status).toBe(200)
    expect(deps.getState().runs.map((r) => r.id)).toEqual([busyId])
  })

  // 되돌릴 수 없는 삭제이므로 지우기 전에 .bak 을 남긴다 — reset 과 같은 관례다
  it('지우기 전에 백업을 부른다', async () => {
    let backups = 0
    const deps = { ...makeDeps(), backup: async () => void backups++ }
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    await call(deps, 'run-delete', { id: (run.body as { id: string }).id })
    expect(backups).toBe(1)
  })

  // 워커는 Run 을 지울 이유가 없다 — COORDINATOR_ONLY 에 들어 있어야 한다
  it('워커 세션은 부를 수 없다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    await call(deps, 'worker-start', {
      taskId: (task.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    // 그 워커의 세션 id 로 부른다 — handleCommand 가 Dispatch 를 가진 세션을 워커로 본다
    const r = await call(deps, 'run-delete', { id: runId }, 'sess1')
    expect(r.status).toBe(403)
  })
})

describe('run-spawn — 예약 회차', () => {
  const withTemplate = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    templateId: string
  }> => {
    const deps = makeDeps()
    const r = await call(deps, 'run-create', {
      objective: '매일 점검',
      cwd: 'D:/p',
      schedule: { kind: 'daily', time: '09:00' }
    })
    return { deps, templateId: (r.body as { id: string }).id }
  }

  it('예약의 회차를 만들고 그 회차를 돌려준다', async () => {
    const { deps, templateId } = await withTemplate()
    const r = await call(deps, 'run-spawn', { run: templateId })
    expect(r.status).toBe(200)
    const child = r.body as { id: string; jobId?: string; ordinal?: number }
    expect(child.jobId).toBe(templateId)
    expect(child.ordinal).toBe(1)
    // 계획은 jobs 에 있으므로 이 배열에는 회차 하나뿐이다
    expect(deps.getState().runs).toHaveLength(1)
  })

  it('--run 이 없으면 400', async () => {
    const { deps } = await withTemplate()
    expect((await call(deps, 'run-spawn', {})).status).toBe(400)
  })

  // run-spawn 은 **계획**을 받는다 — 회차 id 를 주면 그런 Job 이 없다(404). 계획을 주면 회차가
  // 하나 더 생기는 것이 이제 정상이다(다시 돌리기).
  it('회차 id 를 주면 404 다 — run-spawn 은 계획을 받는다', async () => {
    const deps = makeDeps()
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const plain = (r.body as { id: string }).id
    expect((await call(deps, 'run-spawn', { run: plain })).status).toBe(404)
  })

  // 워커가 회차를 만들 수 있으면 워커가 자기 일을 무한히 복제할 수 있다
  it('워커 세션은 부를 수 없다', async () => {
    const { deps, templateId } = await withTemplate()
    const withDispatch: OrchState = {
      ...deps.getState(),
      dispatches: [
        {
          id: 'dsp1',
          taskId: 'tsk1',
          provider: 'claude',
          accountId: 'acc1',
          sessionId: 'worker1',
          cwd: 'D:/p',
          specPath: 'D:/p/spec.md',
          startedAt: NOW,
          workerState: 'ready',
          retained: false
        }
      ]
    }
    await deps.setState(withDispatch)
    const r = await call(deps, 'run-spawn', { run: templateId }, 'worker1')
    expect(r.status).toBe(403)
  })

  it('템플릿을 지우면 그 회차도 함께 지운다', async () => {
    const { deps, templateId } = await withTemplate()
    await call(deps, 'run-spawn', { run: templateId })
    await call(deps, 'run-spawn', { run: templateId })
    expect(deps.getState().runs).toHaveLength(2)
    const r = await call(deps, 'run-delete', { id: templateId })
    expect(r.status).toBe(200)
    expect(deps.getState().runs).toHaveLength(0)
    expect(deps.getState().jobs).toHaveLength(0)
  })

  // 정의는 템플릿에 있으므로 회차 하나를 버리는 것은 기록 하나를 버리는 일이다
  it('회차 하나만 지우면 템플릿과 다른 회차는 남는다', async () => {
    const { deps, templateId } = await withTemplate()
    const child = (await call(deps, 'run-spawn', { run: templateId })).body as { id: string }
    await call(deps, 'run-spawn', { run: templateId })
    await call(deps, 'run-delete', { id: child.id })
    const ids = deps.getState().runs.map((x) => x.id)
    expect(deps.getState().jobs.map((j) => j.id)).toContain(templateId)
    expect(ids).not.toContain(child.id)
    expect(ids).toHaveLength(1)
  })

  /** 회차 하나에 열린 Dispatch 를 심는다. retained 를 바꿔 붙잡아 둔 세션도 만든다 */
  const withRunningChild = async (
    retained = false
  ): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    templateId: string
    childId: string
    released: string[]
  }> => {
    const released: string[] = []
    const base = await withTemplate()
    const deps = Object.assign(base.deps, {
      releaseWorker: async ({ dispatchId }: { dispatchId: string }) => {
        released.push(dispatchId)
      }
    })
    const child = (await call(deps, 'run-spawn', { run: base.templateId })).body as { id: string }
    await deps.setState({
      ...deps.getState(),
      tasks: [
        ...deps.getState().tasks,
        {
          id: 'tsk_live',
          runId: child.id,
          title: 't',
          spec: 's',
          deps: [],
          status: 'dispatched',
          consecutiveFailures: 0,
          createdAt: NOW,
          updatedAt: NOW
        }
      ],
      dispatches: [
        {
          id: 'dsp_live',
          taskId: 'tsk_live',
          provider: 'claude',
          accountId: 'acc1',
          sessionId: 'worker1',
          cwd: 'D:/p',
          specPath: 'D:/p/spec.md',
          startedAt: NOW,
          workerState: 'ready',
          retained
        }
      ]
    })
    return { deps, templateId: base.templateId, childId: child.id, released }
  }

  // **예약에서는 "먼저 워커를 멈춰라"가 충족될 수 없다** — 템플릿이 계속 새 회차를 띄우므로 멈춘
  // 자리에 다음 발화가 또 띄운다. 그래서 템플릿 삭제만은 도는 워커를 스스로 정리한다.
  it('템플릿 삭제는 도는 워커를 정지시키고 전부 지운다', async () => {
    const { deps, templateId, released } = await withRunningChild()
    const r = await call(deps, 'run-delete', { id: templateId })
    expect(r.status).toBe(200)
    expect(released).toEqual(['dsp_live'])
    expect(deps.getState().runs).toHaveLength(0)
  })

  // 붙잡아 둔 세션은 죽이지 않는다 — 사람이 일부러 살려 둔 것이고, 기록만 지우면 그 세션이 고아가
  // 된다(coordinator.releaseWorker 가 retained 를 건너뛴다). 이것은 풀 수 있는 거절이다
  it('붙잡아 둔(retained) 워커가 있으면 거절하고 아무것도 지우지 않는다', async () => {
    const { deps, templateId, released } = await withRunningChild(true)
    const r = await call(deps, 'run-delete', { id: templateId })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('retain')
    expect(released).toEqual([])
    expect(deps.getState().runs).toHaveLength(1)
  })

  it('회차 하나를 지우는 것은 여전히 거절한다 — 그쪽은 멈추면 다시 뜨지 않는다', async () => {
    const { deps, childId, released } = await withRunningChild()
    const r = await call(deps, 'run-delete', { id: childId })
    expect(r.status).toBe(409)
    expect(released).toEqual([])
    expect(deps.getState().runs).toHaveLength(1)
  })

})

describe('worker-start — 인계된 Run 의 워크트리', () => {
  // 사이드바 Run 을 넘기는 방식이 autoDispatch 를 끄는 것이라, `autoDispatch` 만 보면 넘긴 Run 이
  // 이 거절에서 빠져나가고 워커가 조용히 프로젝트 폴더에서 돈다 — 설계가 금지하는 조합이다
  it('코디네이터에게 넘긴 Run 도 워크트리 없이 --worktree 생략을 거절한다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      coordinatorAccount: 'acc1'
    })
    const jobId = (run.body as { id: string }).id
    await call(deps, 'run-start', { run: jobId })
    const runId = deps.getState().runs.find((r) => r.jobId === jobId)!.id
    const t = await call(deps, 'task-create', { account: 'acc1', runId, spec: 's' })
    const taskId = (t.body as { id: string }).id
    // 넘긴 상태를 흉내 낸다 — run-start 가 하는 그대로(autoDispatch 를 지운다)
    await deps.setState({
      ...deps.getState(),
      jobs: deps.getState().jobs.map((j) => {
        const { autoDispatch: _drop, pendingStart: _drop2, ...rest } = j
        return rest
      }),
      runs: deps.getState().runs.map((r) =>
        r.id === runId ? { ...r, coordinatorSessionId: 'coord1' } : r
      )
    })
    const r = await call(deps, 'worker-start', { task: taskId, agent: 'codex', account: 'acc1' })
    expect(r.status).toBe(409)
    expect(String((r.body as { error?: string }).error)).toContain('no worktree yet')
  })

  it('--worktree 를 명시하면 지나간다 — 사람이 자리를 골랐다는 뜻이다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      coordinatorAccount: 'acc1'
    })
    const runId = (run.body as { id: string }).id
    const t = await call(deps, 'task-create', { account: 'acc1', runId, spec: 's' })
    const r = await call(deps, 'worker-start', {
      task: (t.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1',
      worktree: 'new',
      name: 'w1'
    })
    expect(r.status).toBe(200)
  })
})

// Several-remotes design §9: the start is told what the Task builds on, and a refusal says the way out
describe('worker-start, the work a Task builds on', () => {
  type Asked = Parameters<OrchServerDeps['startWorker']>[0]
  const ROOT = absPath('run-wt')

  /** A Run of concurrency 2 whose first Task is done in a folder of its own, and a second Task built on it. */
  const built = async (o: { worktree?: string } = {}) => {
    const deps = makeDeps()
    const asked: Asked[] = []
    const box: { fail: Error | null; cwd: string | null } = { fail: null, cwd: null }
    deps.startWorker = async (a) => {
      asked.push(a)
      if (box.fail) throw box.fail
      return { sessionId: `w${asked.length}`, cwd: box.cwd ?? absPath(`wt-${asked.length}`), specPath: absPath('spec.md') }
    }
    const run = await call(deps, 'run-create', { objective: 'o', cwd: absPath('proj'), concurrency: 2 })
    const runId = (run.body as { id: string }).id
    if (o.worktree) await deps.setState({ ...deps.getState(), runs: deps.getState().runs.map((r) => ({ ...r, worktree: o.worktree })) })
    const add = async (more: Record<string, unknown> = {}): Promise<string> =>
      ((await call(deps, 'task-create', { account: 'acc1', runId, spec: 's', ...more })).body as { id: string }).id
    const start = (task: string, more: Record<string, unknown> = {}) => call(deps, 'worker-start', { task, agent: 'codex', account: 'acc1', ...more })
    const first = await add()
    const second = await add({ deps: [first] })
    const began = await start(first, { worktree: 'new', name: 'one' })
    await call(
      deps,
      'send',
      { type: 'worker_done', taskId: first, dispatchId: (began.body as { dispatchId: string }).dispatchId, outcome: 'succeeded', subject: 'd', body: 'd' },
      'w1'
    )
    return { deps, asked, box, add, start, first, second }
  }

  it("hands the start the Run's root and the folders that hold the work", async () => {
    const h = await built({ worktree: ROOT })
    expect((await h.start(h.second, { worktree: 'new', name: 'two' })).status).toBe(200)
    expect(h.asked.map((a) => a.start)).toEqual([
      { root: ROOT, ends: [], merge: true, busy: false },
      { root: ROOT, ends: [absPath('wt-1')], merge: true, busy: false }
    ])
  })

  it("answers what the worker's folder lacks, as the start found it", async () => {
    const h = await built()
    const lacking = [{ path: absPath('wt-1'), branch: 'one', commit: 'c'.repeat(40) }]
    h.deps.startWorker = async () => ({ sessionId: 'w9', cwd: absPath('proj'), specPath: absPath('spec.md'), lacking })
    expect((await h.start(h.second)).body).toMatchObject({ sessionId: 'w9', lacking })
  })

  it("lets nothing be merged into the project folder, the root of a Run without a worktree", async () => {
    const h = await built()
    await h.start(h.second)
    expect(h.asked[1].start).toEqual({ root: absPath('proj'), ends: [absPath('wt-1')], merge: false, busy: false })
  })

  it('says when a worker is in the root', async () => {
    const h = await built({ worktree: ROOT })
    h.box.cwd = ROOT
    await h.start(await h.add())
    await h.start(h.second, { worktree: 'new', name: 'two' })
    expect(h.asked[2].start).toMatchObject({ busy: true })
  })

  it('is opened in the folder it will work in, so that another start there sees it', async () => {
    const h = await built({ worktree: ROOT })
    const opened: string[] = []
    const real = h.deps.startWorker
    h.deps.startWorker = async (a) => {
      opened.push(h.deps.getState().dispatches.find((d) => d.id === a.dispatchId)!.cwd)
      return real(a)
    }
    await h.start(h.second)
    await h.start(await h.add(), { worktree: absPath('elsewhere') })
    expect(opened).toEqual([ROOT, absPath('elsewhere')])
  })

  it('answers a conflict 409 with the way out, and leaves no dispatch and the Task as it was', async () => {
    const h = await built({ worktree: ROOT })
    const before = h.deps.getState()
    const ends = [{ path: absPath('wt-1'), branch: 'one', commit: 'c1' }]
    h.box.fail = refusedBeforeActing(new StartRefused('START_CONFLICT', 'main and one, which it builds on, conflict in same.txt', ends))
    const r = await h.start(h.second, { worktree: 'new', name: 'two' })
    expect(r).toMatchObject({ status: 409, body: { code: 'START_CONFLICT', details: { lacking: ends } } })
    const said = (r.body as { error: string }).error
    expect(said).toContain('conflict in same.txt')
    expect(said).toContain(`task-create --parent ${h.second} --deps '${JSON.stringify([h.first])}'`)
    expect(said).toContain('without --worktree')
    expect(h.deps.getState().dispatches).toEqual(before.dispatches)
    expect(h.deps.getState().tasks.map((t) => t.status)).toEqual(before.tasks.map((t) => t.status))
  })

  it('names the integration Task that is there already instead of asking for another', async () => {
    const h = await built({ worktree: ROOT })
    const integration = await h.add({ parent: h.second, deps: [h.first] })
    h.box.fail = new StartRefused('START_CONFLICT', 'they conflict')
    const said = ((await h.start(h.second, { worktree: 'new', name: 'two' })).body as { error: string }).error
    expect(said).toContain(integration)
    expect(said).not.toContain('task-create')
    expect(said).not.toContain('--retry-of')
  })

  it('says how to run that integration Task again when it failed, and what it waits for when it asks something', async () => {
    const h = await built({ worktree: ROOT })
    const integration = await h.add({ parent: h.second, deps: [h.first] })
    const began = (await h.start(integration)).body as { dispatchId: string; sessionId: string }
    await call(h.deps, 'send', { type: 'worker_done', taskId: integration, dispatchId: began.dispatchId, outcome: 'failed', subject: 'd', body: 'd' }, began.sessionId)
    h.box.fail = new StartRefused('START_CONFLICT', 'they conflict')
    const said = async (): Promise<string> => ((await h.start(h.second, { worktree: 'new', name: 'two' })).body as { error: string }).error
    expect(await said()).toContain(`worker-start --task ${integration} --retry-of ${began.dispatchId}`)
    const asked = await call(h.deps, 'gate-create', { task: integration, question: 'which one?' })
    expect(asked.status, JSON.stringify(asked.body)).toBe(200)
    expect(await said()).toContain((asked.body as { id: string }).id)
  })

  it('sends the merge of a Run without a worktree to a folder of its own, not to the project folder', async () => {
    const h = await built()
    h.box.fail = new StartRefused('START_CONFLICT', 'they conflict')
    expect(((await h.start(h.second, { worktree: 'new', name: 'two' })).body as { error: string }).error).toContain('--worktree new --name')
  })

  it('answers the other refusals 409 with their own reason, and any other failure as before', async () => {
    const h = await built({ worktree: ROOT })
    for (const code of ['START_BUSY', 'START_FOLDER', 'START_UNREADABLE'] as const) {
      h.box.fail = new StartRefused(code, `because of ${code}`)
      const r = await h.start(h.second, { worktree: 'new', name: 'two' })
      expect(r).toMatchObject({ status: 409, body: { code } })
      expect((r.body as { error: string }).error).toContain(`because of ${code}`)
      expect((r.body as { error: string }).error).not.toContain('task-create')
    }
    h.box.fail = new Error('spawn failed')
    expect((await h.start(h.second, { worktree: 'new', name: 'two' })).status).toBe(400)
  })
})

describe('worker-start — 동시 실행 한도', () => {
  const twoTasks = async (
    concurrency?: number
  ): Promise<{ deps: OrchServerDeps & { state: OrchState }; ids: string[] }> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      ...(concurrency === undefined ? {} : { concurrency })
    })
    const runId = (run.body as { id: string }).id
    const ids: string[] = []
    for (const spec of ['a', 'b', 'c', 'd']) {
      const t = await call(deps, 'task-create', { account: 'acc1', runId, spec })
      ids.push((t.body as { id: string }).id)
    }
    return { deps, ids }
  }

  // 이 값을 지키는 곳은 앱의 스케줄러뿐이었다(slotsToFill) — 앱이 유일한 배치자였으므로 충분했다.
  // 코디네이터에게 넘기는 순간 LLM 이 어길 수 있는 규칙이 되므로 서버가 같이 지킨다.
  it('한도에 닿으면 다음 worker-start 를 거절한다', async () => {
    const { deps, ids } = await twoTasks(2)
    expect((await call(deps, 'worker-start', { task: ids[0], agent: 'codex', account: 'acc1', worktree: 'current' })).status).toBe(200)
    expect((await call(deps, 'worker-start', { task: ids[1], agent: 'codex', account: 'acc1', worktree: 'current' })).status).toBe(200)
    const third = await call(deps, 'worker-start', { task: ids[2], agent: 'codex', account: 'acc1', worktree: 'current' })
    expect(third.status).toBe(409)
    // 지금 열린 수와 한도를 함께 말한다 — 코디네이터가 시행착오로 규칙을 알아내며 턴을 쓰지 않게
    const err = String((third.body as { error?: string }).error)
    expect(err).toContain('concurrency limit')
    expect(err).toContain('2 of 2')
  })

  it('한도 안이면 그대로 통과한다', async () => {
    const { deps, ids } = await twoTasks(3)
    for (const id of ids.slice(0, 3))
      expect((await call(deps, 'worker-start', { task: id, agent: 'codex', account: 'acc1', worktree: 'current' })).status).toBe(200)
  })

  it('한도를 정하지 않은 Run 은 기본값을 쓴다', async () => {
    const { deps, ids } = await twoTasks()
    for (const id of ids.slice(0, 3))
      expect((await call(deps, 'worker-start', { task: id, agent: 'codex', account: 'acc1', worktree: 'current' })).status).toBe(200)
    expect(
      (await call(deps, 'worker-start', { task: ids[3], agent: 'codex', account: 'acc1', worktree: 'current' })).status
    ).toBe(409)
  })

  // 끝난 Dispatch 는 자리를 비운다 — 아니면 Run 이 한 번 한도에 닿은 뒤로 영원히 막힌다
  it('끝난 Dispatch 는 세지 않는다', async () => {
    const { deps, ids } = await twoTasks(1)
    const first = await call(deps, 'worker-start', { task: ids[0], agent: 'codex', account: 'acc1', worktree: 'current' })
    expect(first.status).toBe(200)
    expect(
      (await call(deps, 'worker-start', { task: ids[1], agent: 'codex', account: 'acc1', worktree: 'current' })).status
    ).toBe(409)
    const dispatchId = (first.body as { dispatchId?: string; id?: string }).dispatchId
      ?? deps.getState().dispatches[0].id
    await call(deps, 'worker-stop', { dispatch: dispatchId })
    expect(
      (await call(deps, 'worker-start', { task: ids[1], agent: 'codex', account: 'acc1', worktree: 'current' })).status
    ).toBe(200)
  })
})

describe('run-start — 코디네이터 인계', () => {
  /** startCoordinator 를 기록하는 deps. 계정은 claude 둘 + codex 하나. */
  const coordDeps = (
    over: Partial<OrchServerDeps> = {}
  ): OrchServerDeps & {
    state: OrchState
    spawned: { runId: string; brief: string }[]
    made: string[]
  } => {
    const spawned: { runId: string; brief: string }[] = []
    const made: string[] = []
    const base = Object.assign(makeDeps(), {
      makeRunWorktree: async (a: { repoPath: string; name: string }) => {
        made.push(a.name)
        return `D:/wt/${a.name}`
      },
      listAccounts: () => [
        { id: 'cl1', label: 'claude1', provider: 'claude' as const },
        { id: 'cl2', label: 'claude2', provider: 'claude' as const },
        { id: 'cx1', label: 'codex1', provider: 'codex' as const }
      ],
      startCoordinator: async (a: { runId: string; brief: string }) => {
        spawned.push({ runId: a.runId, brief: a.brief })
        return { sessionId: 'coord-sess' }
      },
      ...over
    })
    return Object.assign(base, { spawned, made }) as never
  }

  const mkRun = async (
    deps: OrchServerDeps,
    args: Record<string, unknown> = {}
  ): Promise<string> => {
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, ...args })
    return (r.body as { id: string }).id
  }
  /** '실행' 이 만든 회차. 계획의 id 로 만들고, 코디네이터는 그 회차에 붙는다. */
  const runOf = (deps: OrchServerDeps, jobId: string) =>
    deps.getState().runs.find((r) => r.jobId === jobId)!

  it('코디네이터 계정이 있으면 실행이 코디네이터를 띄우고 운전자를 넘긴다', async () => {
    const deps = coordDeps()
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    const r = await call(deps, 'run-start', { run: runId })
    expect(r.status).toBe(200)
    const run = runOf(deps, runId)
    // 코디네이터는 **회차**에 붙는다 — 운전할 것이 계획이 아니라 그 실행이다
    expect(deps.spawned.map((x) => x.runId)).toEqual([run.id])
    expect(run.coordinatorSessionId).toBe('coord-sess')
    // **운전자를 넘기는 방식이 autoDispatch 를 지우는 것이다** — 켜 둔 채로 코디네이터를 붙이면
    // 둘이 같은 ready Task 를 두고 경합한다(Job.autoDispatch 의 주석). 계획의 칸이므로 계획에서 빠진다
    const job = deps.getState().jobs.find((j) => j.id === runId)!
    expect(job).not.toHaveProperty('autoDispatch')
    expect(job).not.toHaveProperty('pendingStart')
  })

  // The first start holds the released gate and the Run it makes uncommitted while the coordinator comes up, which waits for
  // the Job's other computers and for the session: what others write meanwhile stays
  it('a first start keeps what was written while its coordinator came up', async () => {
    let meanwhile = async (): Promise<void> => {}
    const deps = coordDeps({ startCoordinator: async () => (await meanwhile(), { sessionId: 'coord-sess' }) })
    const other = await mkRun(deps)
    const jobId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    await call(deps, 'task-create', { account: 'cl1', runId: jobId, spec: 'planned' })
    meanwhile = async () => void (await call(deps, 'task-create', { account: 'cl1', runId: other, spec: 'meanwhile' }))
    expect((await call(deps, 'run-start', { run: jobId })).status).toBe(200)
    const s = deps.getState()
    expect(s.tasks.filter((t) => t.jobId === other).map((t) => t.spec)).toEqual(['meanwhile'])
    const run = runOf(deps, jobId)
    expect(run).toMatchObject({ ordinal: 1, coordinatorSessionId: 'coord-sess', worktree: `D:/wt/${deps.made[0]}` })
    expect(s.tasks.filter((t) => t.runId === run.id).map((t) => [t.spec, t.status])).toEqual([['planned', 'ready']])
    expect(s.jobs.find((j) => j.id === jobId)).toMatchObject({ fireCount: 1 })
    expect(s.jobs.find((j) => j.id === jobId)).not.toHaveProperty('pendingStart')
  })

  it('a first start whose Job was started, or deleted, meanwhile stops the session it opened and adds no Run', async () => {
    const stopped: string[] = []
    const discarded: string[] = []
    let n = 0
    let meanwhile: (() => Promise<unknown>) | null = null
    const deps = coordDeps({
      startCoordinator: async () => {
        const id = `coord-${++n}`
        const then = meanwhile
        meanwhile = null
        await then?.()
        return { sessionId: id }
      },
      makeRunWorktree: async () => `D:/wt/${n}`,
      stopCoordinator: async (id: string) => void stopped.push(id),
      discardRunWorktree: async (p: string) => (discarded.push(p), { removed: true, inUse: false })
    } as Partial<OrchServerDeps>)
    const jobId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    meanwhile = () => call(deps, 'run-start', { run: jobId })
    expect((await call(deps, 'run-start', { run: jobId })).status).toBe(200)
    expect(deps.getState().runs.map((r) => r.coordinatorSessionId)).toEqual(['coord-2'])
    expect([stopped, discarded]).toEqual([['coord-1'], ['D:/wt/0']])

    const gone = await mkRun(deps, { coordinatorAccount: 'cl1' })
    meanwhile = () => call(deps, 'run-delete', { id: gone })
    expect((await call(deps, 'run-start', { run: gone })).status).toBe(404)
    expect(deps.getState().jobs.map((j) => j.id)).toEqual([jobId])
    expect(deps.getState().runs).toHaveLength(1)
    expect(stopped).toEqual(['coord-1', 'coord-3'])
  })

  it('인수 프롬프트에 그 Run 의 한도와 Task 수가 실린다', async () => {
    const deps = coordDeps()
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1', concurrency: 2 })
    await call(deps, 'task-create', { account: 'cl1', runId, spec: 'a' })
    await call(deps, 'run-start', { run: runId })
    const brief = deps.spawned[0].brief
    // 브리핑이 가리키는 것은 회차다 — 코디네이터가 `--run` 에 넣을 값이 그것이다
    expect(brief).toContain(runOf(deps, runId).id)
    expect(brief).toContain('CONCURRENCY IS 2')
    expect(brief).toContain('tasks already defined: 1')
  })

  // e2e 2026-10-01 second run: a Job from MCP create_job reaches run-start with no Tasks, and the
  // brief told its coordinator not to create any, so it stalled at a question in its own terminal.
  it('a Run with no Tasks hands the coordinator the planning brief, with its account and Job', async () => {
    const deps = coordDeps()
    const jobId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    expect((await call(deps, 'run-start', { run: jobId })).status).toBe(200)
    const brief = deps.spawned[0].brief
    expect(brief).toContain('PLAN THIS JOB FIRST')
    expect(brief).not.toContain('Do not create Tasks')
    expect(brief).toContain(`task-create --run ${runOf(deps, jobId).id}`)
    expect(brief).toContain('--account cl1')
    expect(brief).toContain(`run-configs list --job ${jobId}`)
  })

  // 전체 브랜치 리뷰, Finding 2 — target.convergence !== undefined 는 손으로 고친 "convergence": null
  // 을 "정책이 있다" 로 잘못 읽는다. 이 자리는 이 브랜치가 reconciler.ts·ipc.ts 에서 이미 고친 것과
  // 똑같은 실수였다 — policyOf 로 판정해야 손으로 고친 orchestration.json 에도 다른 모든 관문과 같은
  // 답을 낸다.
  it('run.convergence 를 손으로 null 로 고쳐도 인계문에 수렴 절이 붙지 않는다 — policyOf 로 판정한다', async () => {
    const deps = coordDeps()
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    const s = deps.getState()
    await deps.setState({
      ...s,
      jobs: s.jobs.map((j) => (j.id === runId ? { ...j, convergence: null as never } : j))
    })
    const r = await call(deps, 'run-start', { run: runId })
    expect(r.status).toBe(200)
    expect(deps.spawned[0].brief).not.toContain('COMPLETION CONVERGENCE IS ON')
  })

  it('실제로 정책이 걸린 Run 은 인계문에 수렴 절이 붙는다', async () => {
    const deps = coordDeps()
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1', convergence: true })
    const r = await call(deps, 'run-start', { run: runId })
    expect(r.status).toBe(200)
    expect(deps.spawned[0].brief).toContain('COMPLETION CONVERGENCE IS ON')
  })

  // 인계하면 앱이 그 Run 의 슬롯을 더 채우지 않으므로, 게으르게 만들던 워크트리를 만들어 줄
  // 사람이 없어진다 — 한도 1 인 Run 의 코디네이터는 "생략하라"는 배치 규칙을 따를 자리가 없다
  it('인계 시점에 Run 워크트리를 만들어 기록한다', async () => {
    const deps = coordDeps()
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    expect((await call(deps, 'run-start', { run: runId })).status).toBe(200)
    expect(deps.made).toHaveLength(1)
    expect(runOf(deps, runId).worktree).toBe(`D:/wt/${deps.made[0]}`)
  })

  it('이미 워크트리가 있으면 다시 만들지 않는다', async () => {
    const deps = coordDeps()
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    // 회차가 있어야 워크트리를 기록할 자리가 있다 — '실행' 이 그것을 만든다
    await call(deps, 'run-start', { run: runId })
    const made = deps.made.length
    await call(deps, 'run-worktree-set', { run: runOf(deps, runId).id, worktree: 'D:/existing' })
    await call(deps, 'run-start', { run: runId })
    expect(deps.made).toHaveLength(made)
    expect(runOf(deps, runId).worktree).toBe(`D:/wt/${deps.made[0]}`)
  })

  // 코디네이터를 띄운 뒤에 만들면 그 세션이 첫 명령을 부르는 사이 워크트리 없는 Run 을 본다
  it('워크트리 만들기가 실패하면 코디네이터를 띄우지 않고 아무것도 바뀌지 않는다', async () => {
    const deps = coordDeps({
      makeRunWorktree: async () => {
        throw new Error('disk full')
      }
    })
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    const r = await call(deps, 'run-start', { run: runId })
    expect(r.status).toBe(400)
    expect(deps.spawned).toEqual([])
    const job = deps.getState().jobs[0]
    expect(job.pendingStart).toBe(true)
    // 회차도 만들어지지 않았다 — 실패는 아무것도 바꾸지 않는다
    expect(deps.getState().runs).toEqual([])
  })

  // The e2e check of 2026-10-01: after a refused run_job the Job read `outcome: "running"` with no Run
  it('a Job whose jobs run failed reads pending, not running, in jobs get and jobs list', async () => {
    const deps = coordDeps({
      makeRunWorktree: async () => {
        throw new Error('GIT_ADD_FAILED: Filename too long')
      }
    })
    const created = await call(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', coordinatorAccount: 'cl1' })
    const jobId = (created.body as { id: string }).id
    expect(created.body).toMatchObject({ pendingStart: true, outcome: 'pending' })
    expect((await call(deps, 'jobs-run', { id: jobId })).status).toBe(400)
    expect(deps.getState().runs).toEqual([])

    const got = (await call(deps, 'jobs-get', { id: jobId })).body as Record<string, unknown>
    expect(got).toMatchObject({ pendingStart: true, outcome: 'pending' })
    expect(stateWord(got)).toBe('PENDING')
    const listed = (await call(deps, 'jobs-list')).body as Record<string, unknown>[]
    expect(listed.map((j) => j.outcome)).toEqual(['pending'])
    expect(((await call(deps, 'jobs-list', { status: 'pending' })).body as unknown[]).length).toBe(1)
    expect(((await call(deps, 'jobs-list', { status: 'running' })).body as unknown[]).length).toBe(0)
  })

  // Host S3 risk 6 — 워크트리는 만들었는데 코디네이터가 못 뜨면, 상태는 위 테스트처럼 하나도 안
  // 바뀐다. 그러면 이 회차는 그 폴더를 다시 볼 길이 없고, 아무도 지우지 않는 고아 워크트리로 남는다.
  it('코디네이터 기동이 실패하면 방금 만든 워크트리를 고아로 남기지 않고 지운다', async () => {
    const removed: string[][] = []
    const deps = coordDeps({
      startCoordinator: async () => {
        throw new Error('spawn failed')
      },
      removeWorktrees: async (paths: string[]) => {
        removed.push(paths)
        return { failed: [] }
      }
    })
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    const r = await call(deps, 'run-start', { run: runId })
    expect(r.status).toBe(400)
    expect(deps.made).toHaveLength(1)
    expect(removed).toEqual([[`D:/wt/${deps.made[0]}`]])
    // 코디네이터 실패는 여전히 상태를 하나도 바꾸지 않는다 — 지우는 것은 디스크 쪽 뒷정리일 뿐이다.
    expect(deps.getState().runs).toEqual([])
  })

  it('배선이 그 기능을 주입하지 않으면 워크트리 없이 넘긴다 — worker-start 가 소리 내어 거절한다', async () => {
    const deps = coordDeps({ makeRunWorktree: undefined })
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    expect((await call(deps, 'run-start', { run: runId })).status).toBe(200)
    expect(runOf(deps, runId)).not.toHaveProperty('worktree')
    expect(deps.spawned).toHaveLength(1)
  })

  // 템플릿은 자신이 돌지 않는다 — 붙이면 Task 없는 Run 을 관리하는 세션이 할당량만 쓴다
  it('예약 템플릿에는 코디네이터를 붙이지 않는다', async () => {
    const deps = coordDeps()
    const r = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      coordinatorAccount: 'cl1',
      schedule: { kind: 'daily', time: '09:00' }
    })
    const runId = (r.body as { id: string }).id
    expect((await call(deps, 'run-start', { run: runId })).status).toBe(200)
    expect(deps.spawned).toEqual([])
    expect(deps.made).toEqual([])
  })

  it('코디네이터 계정이 없으면 띄우지 않고 앱이 계속 돌린다 — 옛 동작', async () => {
    const deps = coordDeps()
    const runId = await mkRun(deps)
    expect((await call(deps, 'run-start', { run: runId })).status).toBe(200)
    expect(deps.spawned).toEqual([])
    expect(deps.getState().jobs[0].autoDispatch).toBe(true)
    expect(runOf(deps, runId)).not.toHaveProperty('coordinatorSessionId')
  })

  it('배선이 그 기능을 주입하지 않으면 띄우지 않는다', async () => {
    const deps = coordDeps({ startCoordinator: undefined })
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    expect((await call(deps, 'run-start', { run: runId })).status).toBe(200)
    expect(deps.getState().jobs[0].autoDispatch).toBe(true)
  })

  // 걷어 버리면 실행 버튼이 사라져 사람이 다시 누를 수 없고, 운전자도 없는 Run 이 남는다
  it('코디네이터 띄우기가 실패하면 아무것도 바뀌지 않는다 — pendingStart 가 남는다', async () => {
    const deps = coordDeps({
      startCoordinator: async () => {
        throw new Error('no session')
      }
    })
    const runId = await mkRun(deps, { coordinatorAccount: 'cl1' })
    const r = await call(deps, 'run-start', { run: runId })
    expect(r.status).toBe(400)
    const job = deps.getState().jobs[0]
    const run = deps.getState().runs.find((x) => x.id === runId)
    expect(job.pendingStart).toBe(true)
    expect(job.autoDispatch).toBe(true)
    expect(run).toBeUndefined()
  })

  // 조용히 첫 칸만 쓰면 사람이 적은 것과 도는 것이 달라지고, 그 사실을 알 방법이 화면에 없다
  it('--coordinator-account 는 목록을 거절한다 — 계정은 하나다', async () => {
    const deps = coordDeps()
    const r = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      coordinatorAccount: 'cl1,cl2'
    })
    expect(r.status).toBe(400)
    expect(String((r.body as { error?: string }).error)).toContain('takes one account')
  })

  it('--coordinator-account 는 모르는 계정을 거절한다', async () => {
    const deps = coordDeps()
    const r = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      coordinatorAccount: 'nope'
    })
    expect(r.status).toBe(404)
  })
})

describe('run-start — 사람이 실행을 누를 때까지 기다린다', () => {
  it('run-create --auto 는 pendingStart 를 함께 켠다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true })
    const job = deps.getState().jobs[0]
    expect(job.autoDispatch).toBe(true)
    expect(job.pendingStart).toBe(true)
    // 회차는 '실행' 을 누를 때 생긴다
    expect(deps.getState().runs).toEqual([])
  })

  // **예약도 이 게이트를 쓴다.** 템플릿 자신은 돌지 않지만 발화는 시작이고, Task 를 다 짜기 전에
  // 첫 회차가 도는 것은 보통 Run 에서 없앤 바로 그 문제다. 게이트가 걷히는 순간부터 무장한다
  // (firesDue) — 그래서 '실행' 뒤의 첫 예약 시각이 첫 회차가 된다.
  it('예약 Run 에도 pendingStart 를 켠다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      schedule: { kind: 'daily', time: '09:00' }
    })
    expect(deps.getState().jobs[0].pendingStart).toBe(true)
  })

  // autoDispatch 는 여전히 켜지 않는다 — 템플릿이 스스로 배치되면 자기 Task 를 자기가 돌린다.
  // 두 칸은 다른 질문에 답한다: autoDispatch 는 "누가 돌리는가", pendingStart 는 "시작했는가"
  it('예약 Run 에는 autoDispatch 를 켜지 않는다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      schedule: { kind: 'daily', time: '09:00' }
    })
    expect(deps.getState().jobs[0].autoDispatch).toBeUndefined()
  })

  // 게이트를 걷는 명령은 템플릿에도 그대로 듣는다 — startRun 은 Run 종류를 가리지 않는다
  it('run-start 가 예약 템플릿의 게이트도 걷는다', async () => {
    const deps = makeDeps()
    const c = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      schedule: { kind: 'daily', time: '09:00' }
    })
    const id = (c.body as { id: string }).id
    expect((await call(deps, 'run-start', { run: id })).status).toBe(200)
    expect(deps.getState().jobs[0].pendingStart).toBeUndefined()
  })

  it('run-spawn 이 만든 회차에는 pendingStart 가 없다', async () => {
    const deps = makeDeps()
    const t = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      schedule: { kind: 'daily', time: '09:00' }
    })
    const r = await call(deps, 'run-spawn', { run: (t.body as { id: string }).id })
    expect((r.body as { pendingStart?: boolean }).pendingStart).toBeUndefined()
  })

  it('run-start 가 pendingStart 를 걷는다', async () => {
    const deps = makeDeps()
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true })
    const id = (c.body as { id: string }).id
    const r = await call(deps, 'run-start', { run: id })
    expect(r.status).toBe(200)
    expect(deps.getState().jobs[0].pendingStart).toBeUndefined()
  })

  // 두 번 눌리는 것을 오류로 만들지 않는다 — 버튼이 사라지기 전에 두 번 눌릴 수 있고, 그때
  // 사람이 손쓸 수 없는 실패 문구를 띄우는 것은 이 명령이 하려는 일과 무관하다
  it('이미 시작한 Run 에 다시 불러도 200 이다', async () => {
    const deps = makeDeps()
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true })
    const id = (c.body as { id: string }).id
    await call(deps, 'run-start', { run: id })
    expect((await call(deps, 'run-start', { run: id })).status).toBe(200)
  })

  it('없는 Run 은 400, --run 이 없으면 400', async () => {
    const deps = makeDeps()
    // 없는 id 는 404, 인자를 안 준 것은 400 — 스크립트가 둘을 가를 수 있어야 한다(설계 §8)
    expect((await call(deps, 'run-start', { run: 'run_nope' })).status).toBe(404)
    expect((await call(deps, 'run-start', {})).status).toBe(400)
  })

  it('워커 세션은 부를 수 없다', async () => {
    const deps = makeDeps()
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true })
    const id = (c.body as { id: string }).id
    await deps.setState({
      ...deps.getState(),
      dispatches: [
        {
          id: 'dsp1',
          taskId: 'tsk1',
          provider: 'claude',
          accountId: 'acc1',
          sessionId: 'worker1',
          cwd: 'D:/p',
          specPath: 'D:/p/spec.md',
          startedAt: NOW,
          workerState: 'ready',
          retained: false
        }
      ]
    })
    expect((await call(deps, 'run-start', { run: id }, 'worker1')).status).toBe(403)
  })
})

/** 워크트리에서 끝난 Dispatch 하나를 가진 평범한 Run. 지우기가 거절되지 않도록 Dispatch 는 끝난
 *  상태로 둔다(열려 있으면 409 다 — 그 규칙은 다른 테스트가 지킨다) */
const withFinishedWorktree = async (): Promise<{
  deps: OrchServerDeps & { state: OrchState }
  runId: string
  merged: string[][]
  removed: string[][]
  mergeOk: { value: boolean }
}> => {
  const merged: string[][] = []
  const removed: string[][] = []
  const mergeOk = { value: true }
  const base = makeDeps()
  const deps = Object.assign(base, {
    mergeWorktrees: async (_cwd: string, paths: string[]) => {
      merged.push(paths)
      return mergeOk.value
        ? { ok: true as const, merged: paths }
        : { ok: false as const, reason: '프로젝트 폴더가 지저분합니다' }
    },
    removeWorktrees: async (paths: string[]) => {
      removed.push(paths)
      return { failed: [] as string[] }
    }
  })
  const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
  const runId = (c.body as { id: string }).id
  await deps.setState({
    ...deps.getState(),
    tasks: [
      {
        id: 'tsk_w',
        runId,
        title: 't',
        spec: 's',
        deps: [],
        status: 'completed',
        consecutiveFailures: 0,
        createdAt: NOW,
        updatedAt: NOW
      }
    ],
    dispatches: [
      {
        id: 'dsp_w',
        taskId: 'tsk_w',
        provider: 'claude',
        accountId: 'acc1',
        sessionId: 'sess_w',
        cwd: 'D:/wt/a',
        specPath: 'D:/wt/a/spec.md',
        startedAt: NOW,
        endedAt: NOW,
        outcome: 'succeeded',
        workerState: 'ready',
        retained: false
      }
    ]
  })
  return { deps, runId, merged, removed, mergeOk }
}

// Headless runtime design §7: `astera runs delete`, the person's public form of run-delete. It removes the clean folders
// unless told to keep them, merges first when asked, and is refused to an agent.
describe('runs-delete', () => {
  const person = { sessionId: '', role: 'cli' as const }
  const as = (deps: OrchServerDeps, args: Record<string, unknown>, caller: Parameters<typeof handleCommand>[1] = person) => handleCommand(deps, caller, 'runs-delete', args)

  it('removes the run and its clean folders', async () => {
    const { deps, runId, removed } = await withFinishedWorktree()
    const r = await as(deps, { id: runId })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ deleted: runId, tasks: 1 })
    expect(removed).toEqual([['D:/wt/a']])
    expect(deps.getState().runs).toHaveLength(0)
  })

  it('--keep-folders removes the record only', async () => {
    const { deps, runId, removed } = await withFinishedWorktree()
    expect((await as(deps, { id: runId, keepFolders: true })).status).toBe(200)
    expect(removed).toEqual([])
    expect(deps.getState().runs).toHaveLength(0)
  })

  it('--merge merges first and stops on a failed merge', async () => {
    const ok = await withFinishedWorktree()
    expect((await as(ok.deps, { id: ok.runId, merge: true })).status).toBe(200)
    expect(ok.merged).toEqual([['D:/wt/a']])
    const bad = await withFinishedWorktree()
    bad.mergeOk.value = false
    expect((await as(bad.deps, { id: bad.runId, merge: true })).status).toBe(409)
    expect(bad.removed).toEqual([])
    expect(bad.deps.getState().runs).toHaveLength(1)
  })

  it('refuses while a dispatch is open (409)', async () => {
    const { deps, runId, removed } = await withFinishedWorktree()
    await deps.setState({ ...deps.getState(), dispatches: deps.getState().dispatches.map((d) => ({ ...d, endedAt: undefined, outcome: undefined })) })
    expect((await as(deps, { id: runId })).status).toBe(409)
    expect(removed).toEqual([])
    expect(deps.getState().runs).toHaveLength(1)
  })

  it('refuses an agent caller', async () => {
    const { deps, runId } = await withFinishedWorktree()
    for (const caller of [
      { sessionId: 'sess_agent', role: 'cli' as const },
      { sessionId: '', role: 'mcp' as const },
      { sessionId: '', role: 'controller' as const, principal: { clientId: 'cli_ab12', name: 'laptop', permission: 'full-control', kind: 'agent' } }
    ]) {
      const r = await as(deps, { id: runId }, caller as never)
      expect(r.status, caller.role).toBe(403)
      expect(JSON.stringify(r.body), caller.role).toMatch(/runs delete is for a person/)
    }
    expect(deps.getState().runs).toHaveLength(1)
  })

  it('a paired person deletes it', async () => {
    const { deps, runId } = await withFinishedWorktree()
    const controller = { sessionId: '', role: 'controller' as const, principal: { clientId: 'cli_ab12', name: 'laptop', permission: 'full-control', kind: 'person' } }
    expect((await as(deps, { id: runId }, controller as never)).status).toBe(200)
  })

  it('reports branches kept', async () => {
    const { deps, runId } = await withFinishedWorktree()
    Object.assign(deps, { removeWorktrees: async () => ({ failed: [] as string[], uncommitted: 0, branchesKept: ['astera/t1'] }) })
    expect((await as(deps, { id: runId })).body).toMatchObject({ deleted: runId, branchesKept: ['astera/t1'] })
  })
})

describe('run-delete — 병합·워크트리 선택', () => {
  it('아무것도 고르지 않으면 오늘과 같다 — 병합도 폴더 삭제도 없다', async () => {
    const { deps, runId, merged, removed } = await withFinishedWorktree()
    expect((await call(deps, 'run-delete', { id: runId })).status).toBe(200)
    expect(merged).toEqual([])
    expect(removed).toEqual([])
    expect(deps.getState().runs).toHaveLength(0)
  })

  it('merge 를 고르면 그 Run 의 워크트리를 합친 뒤 지운다', async () => {
    const { deps, runId, merged } = await withFinishedWorktree()
    expect((await call(deps, 'run-delete', { id: runId, merge: true })).status).toBe(200)
    expect(merged).toEqual([['D:/wt/a']])
    expect(deps.getState().runs).toHaveLength(0)
  })

  // 이 테스트가 이 기능의 급소다. 병합을 원했는데 실패한 뒤 지우면 워커의 일이 브랜치째 사라진다
  it('병합이 실패하면 아무것도 지우지 않고 이유를 돌려준다', async () => {
    const { deps, runId, mergeOk, removed } = await withFinishedWorktree()
    mergeOk.value = false
    const r = await call(deps, 'run-delete', { id: runId, merge: true, removeWorktrees: true })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('지저분')
    expect(removed).toEqual([])
    expect(deps.getState().runs).toHaveLength(1)
  })

  it('removeWorktrees 를 고르면 폴더를 지운다', async () => {
    const { deps, runId, removed } = await withFinishedWorktree()
    expect((await call(deps, 'run-delete', { id: runId, removeWorktrees: true })).status).toBe(200)
    expect(removed).toEqual([['D:/wt/a']])
  })

  it('폴더 삭제가 실패한 경로는 응답에 실어 보낸다 — 삭제 자체는 막지 않는다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    const withFailure = Object.assign(deps, {
      removeWorktrees: async () => ({ failed: ['D:/wt/a'] })
    })
    const r = await call(withFailure, 'run-delete', { id: runId, removeWorktrees: true })
    expect(r.status).toBe(200)
    expect((r.body as { worktreesFailed?: string[] }).worktreesFailed).toEqual(['D:/wt/a'])
    expect(withFailure.getState().runs).toHaveLength(0)
  })

  // 병합은 커밋만 옮긴다. 커밋되지 않은 변경은 그 폴더에만 있으므로 폴더를 지우면 사라진다 —
  // 그런 폴더는 지우지 않고 남기며, 응답에 수와 경로를 싣는다.
  it('merge 와 removeWorktrees 를 함께 골라도 커밋되지 않은 변경이 남은 폴더는 지우지 않고 알린다', async () => {
    const { deps, runId, removed } = await withFinishedWorktree()
    Object.assign(deps, {
      mergeWorktrees: async (_cwd: string, paths: string[]) => ({ ok: true as const, merged: paths, uncommitted: 2, dirty: ['D:/wt/a'] })
    })
    const r = await call(deps, 'run-delete', { id: runId, merge: true, removeWorktrees: true })
    expect(r.status).toBe(200)
    expect(removed).toEqual([])
    expect(r.body).toMatchObject({ uncommitted: 2, worktreesKept: ['D:/wt/a'] })
    expect(deps.getState().runs).toHaveLength(0)
  })

  it('merge 와 removeWorktrees 를 함께 골라도 상태를 확인하지 못한 폴더는 지우지 않고 알린다', async () => {
    const { deps, runId, removed } = await withFinishedWorktree()
    Object.assign(deps, {
      mergeWorktrees: async (_cwd: string, paths: string[]) => ({ ok: true as const, merged: paths, uncommitted: 0, unchecked: ['D:/wt/a'] })
    })
    const r = await call(deps, 'run-delete', { id: runId, merge: true, removeWorktrees: true })
    expect(r.status).toBe(200)
    expect(removed).toEqual([])
    expect(r.body).toMatchObject({ uncommitted: 0, uncommittedUnchecked: ['D:/wt/a'], worktreesKept: ['D:/wt/a'] })
  })

  it('merge 와 removeWorktrees 를 함께 골랐고 깨끗하면 폴더를 지우고, 남긴 것이 없으면 worktreesKept 를 싣지 않는다', async () => {
    const { deps, runId, removed } = await withFinishedWorktree()
    Object.assign(deps, {
      mergeWorktrees: async (_cwd: string, paths: string[]) => ({ ok: true as const, merged: paths, uncommitted: 0 })
    })
    const r = await call(deps, 'run-delete', { id: runId, merge: true, removeWorktrees: true })
    expect(r.status).toBe(200)
    expect(removed).toEqual([['D:/wt/a']])
    expect(r.body).toMatchObject({ uncommitted: 0 })
    expect(r.body).not.toHaveProperty('worktreesKept')
    expect(r.body).not.toHaveProperty('uncommittedUnchecked')
  })

  // --merge 없이도 같은 규칙이다. 폴더를 지우는 쪽(removeWorktrees)이 폴더마다 status 를 읽고,
  // 커밋되지 않은 변경이 있거나 확인하지 못한 폴더는 남긴다. 응답은 --merge 때와 같은 이름으로 싣는다.
  it('merge 없이 removeWorktrees 만 골라도 커밋되지 않은 변경이나 확인하지 못한 폴더는 남긴 것으로 알린다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    Object.assign(deps, {
      removeWorktrees: async () => ({
        failed: ['D:/wt/a'],
        uncommitted: 3,
        dirty: ['D:/wt/a']
      })
    })
    const r = await call(deps, 'run-delete', { id: runId, removeWorktrees: true })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ uncommitted: 3, worktreesKept: ['D:/wt/a'] })
    // 남긴 폴더는 실패가 아니다 — 이유가 있어 남긴 것이다
    expect(r.body).not.toHaveProperty('worktreesFailed')
    expect(r.body).not.toHaveProperty('uncommittedUnchecked')
    expect(deps.getState().runs).toHaveLength(0)
  })

  it('merge 없이 removeWorktrees 만 골랐고 상태를 확인하지 못한 폴더는 uncommittedUnchecked 와 worktreesKept 에 싣는다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    Object.assign(deps, {
      removeWorktrees: async () => ({ failed: ['D:/wt/a'], uncommitted: 0, unchecked: ['D:/wt/a'] })
    })
    const r = await call(deps, 'run-delete', { id: runId, removeWorktrees: true })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ uncommitted: 0, uncommittedUnchecked: ['D:/wt/a'], worktreesKept: ['D:/wt/a'] })
    expect(r.body).not.toHaveProperty('worktreesFailed')
  })

  it('merge 없이 removeWorktrees 만 골랐고 모두 지웠으면 센 수만 싣고 worktreesKept 는 싣지 않는다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    Object.assign(deps, { removeWorktrees: async () => ({ failed: [] as string[], uncommitted: 0 }) })
    const r = await call(deps, 'run-delete', { id: runId, removeWorktrees: true })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ uncommitted: 0 })
    expect(r.body).not.toHaveProperty('worktreesKept')
  })

  it('merge 와 함께일 때 지우는 쪽이 새로 남긴 폴더도 worktreesKept 에 더한다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    Object.assign(deps, {
      mergeWorktrees: async (_cwd: string, paths: string[]) => ({ ok: true as const, merged: paths, uncommitted: 0 }),
      removeWorktrees: async () => ({ failed: ['D:/wt/a'], uncommitted: 1, dirty: ['D:/wt/a'] })
    })
    const r = await call(deps, 'run-delete', { id: runId, merge: true, removeWorktrees: true })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ uncommitted: 1, worktreesKept: ['D:/wt/a'] })
    expect(r.body).not.toHaveProperty('worktreesFailed')
  })

  it('merge 가 닿지 못해 합치지 않은 폴더는 지우지 않고 worktreesKept 와 notMerged 로 알린다', async () => {
    const { deps, runId, removed } = await withFinishedWorktree()
    Object.assign(deps, {
      mergeWorktrees: async () => ({ ok: true as const, merged: [] as string[], uncommitted: 0, notMerged: ['D:/wt/a'] })
    })
    const r = await call(deps, 'run-delete', { id: runId, merge: true, removeWorktrees: true })
    expect(r.status).toBe(200)
    expect(removed).toEqual([])
    expect(r.body).toMatchObject({ notMerged: ['D:/wt/a'], worktreesKept: ['D:/wt/a'] })
  })

  it('워크트리를 쓰지 않은 Run 은 merge 를 골라도 병합을 부르지 않는다', async () => {
    const merged: string[][] = []
    const deps = Object.assign(makeDeps(), {
      mergeWorktrees: async (_c: string, p: string[]) => {
        merged.push(p)
        return { ok: true as const, merged: p }
      }
    })
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const id = (c.body as { id: string }).id
    expect((await call(deps, 'run-delete', { id, merge: true })).status).toBe(200)
    expect(merged).toEqual([])
  })
})

// **예약 템플릿을 지울 때 회차들의 워크트리가 대상이다.** 템플릿 자신은 한 번도 돌지 않아 폴더가
// 없고, id 하나만 보면 그 목록이 비어서 병합도 폴더 삭제도 조용히 건너뛰어진다
describe('run-delete — 예약 템플릿의 회차 워크트리', () => {
  /** 템플릿 + 회차 하나. 그 회차만 워크트리에서 끝난 Dispatch 를 갖는다 */
  const templateWithRound = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    templateId: string
    merged: string[][]
    removed: string[][]
  }> => {
    const merged: string[][] = []
    const removed: string[][] = []
    const deps = Object.assign(makeDeps(), {
      mergeWorktrees: async (_c: string, paths: string[]) => {
        merged.push(paths)
        return { ok: true as const, merged: paths, uncommitted: 0 }
      },
      removeWorktrees: async (paths: string[]) => {
        removed.push(paths)
        return { failed: [] as string[] }
      }
    })
    const c = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      schedule: { kind: 'daily', time: '09:00' }
    })
    const templateId = (c.body as { id: string }).id
    // 회차와 그 회차의 Task·Dispatch 를 직접 얹는다 — run-spawn 은 템플릿의 Task 를 복사하므로
    // 여기서는 Task 를 템플릿에 두지 않고 회차에만 둔다(그것이 이 테스트가 보는 모양이다)
    await deps.setState({
      ...deps.getState(),
      runs: [
        ...deps.getState().runs,
        {
          id: 'run_kid',
          jobId: templateId,
          ordinal: 1,
          createdAt: NOW
        }
      ],
      tasks: [
        {
          id: 'tsk_kid',
          runId: 'run_kid',
          title: 't',
          spec: 's',
          deps: [],
          status: 'completed',
          consecutiveFailures: 0,
          createdAt: NOW,
          updatedAt: NOW
        }
      ],
      dispatches: [
        {
          id: 'dsp_kid',
          taskId: 'tsk_kid',
          provider: 'claude',
          accountId: 'acc1',
          sessionId: 'sess_kid',
          cwd: 'D:/wt/kid',
          specPath: 'D:/wt/kid/spec.md',
          startedAt: NOW,
          endedAt: NOW,
          outcome: 'succeeded',
          workerState: 'ready',
          retained: false
        }
      ]
    })
    return { deps, templateId, merged, removed }
  }

  it('회차의 폴더를 지운다 — 템플릿 자신에는 폴더가 없다', async () => {
    const { deps, templateId, removed } = await templateWithRound()
    const r = await call(deps, 'run-delete', { id: templateId, removeWorktrees: true })
    expect(r.status).toBe(200)
    expect(removed).toEqual([['D:/wt/kid']])
  })

  it('회차의 일을 합친다', async () => {
    const { deps, templateId, merged } = await templateWithRound()
    expect((await call(deps, 'run-delete', { id: templateId, merge: true })).status).toBe(200)
    expect(merged).toEqual([['D:/wt/kid']])
  })

  it('템플릿과 회차가 함께 사라진다', async () => {
    const { deps, templateId } = await templateWithRound()
    await call(deps, 'run-delete', { id: templateId, removeWorktrees: true })
    expect(deps.getState().runs).toHaveLength(0)
  })
})

describe('run-pause', () => {
  /** 예약 템플릿 + 회차 하나. 그 회차에 열린 Dispatch 가 하나 있다 */
  const runningSchedule = async (
    over: Record<string, unknown> = {}
  ): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    templateId: string
    released: string[]
  }> => {
    const released: string[] = []
    const deps = Object.assign(makeDeps(), {
      releaseWorker: async (a: { dispatchId: string }) => {
        released.push(a.dispatchId)
      }
    })
    const c = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      schedule: { kind: 'daily', time: '09:00' }
    })
    const templateId = (c.body as { id: string }).id
    // 템플릿의 게이트는 걷어 둔다 — 도는 예약을 멈추는 것이 이 명령의 자리다
    await call(deps, 'run-start', { run: templateId })
    await deps.setState({
      ...deps.getState(),
      runs: [
        ...deps.getState().runs,
        {
          id: 'run_kid',
          jobId: templateId,
          ordinal: 1,
          createdAt: NOW
        }
      ],
      tasks: [
        {
          id: 'tsk_running',
          runId: 'run_kid',
          title: 't',
          spec: 's',
          deps: [],
          status: 'dispatched',
          consecutiveFailures: 0,
          createdAt: NOW,
          updatedAt: NOW
        }
      ],
      dispatches: [
        {
          id: 'dsp_running',
          taskId: 'tsk_running',
          provider: 'claude',
          accountId: 'acc1',
          sessionId: 'sess_running',
          cwd: 'D:/wt/kid',
          specPath: 'D:/wt/kid/spec.md',
          startedAt: NOW,
          workerState: 'ready',
          retained: false,
          ...over
        }
      ]
    })
    return { deps, templateId, released }
  }

  // Audit OR-3: releasing each worker waits up to 5 s, and the pause then committed the state it read before those
  // waits: a worker report, a message or a rolling record that landed meanwhile was erased.
  it('keeps a commit made while the workers were being released', async () => {
    const { deps, templateId } = await runningSchedule()
    deps.releaseWorker = async () => {
      await deps.setState({ ...deps.getState(), messages: [...deps.getState().messages, { id: 'msg_late', runId: 'run_kid', from: 'worker', body: 'late', at: NOW } as never] })
    }
    expect((await call(deps, 'run-pause', { run: templateId })).status).toBe(200)
    expect(deps.getState().messages.map((m) => m.id)).toContain('msg_late')
    expect(deps.getState().dispatches[0].workerState).toBe('stopped')
  })
  // Final review M5: a worker placed while the others were being released was closed as stopped with its session
  // still running. What opened meanwhile is released too, and a worker retained meanwhile refuses the pause.
  it('releases a worker placed while the others were being released', async () => {
    const { deps, templateId, released } = await runningSchedule()
    let placed = false
    deps.releaseWorker = async (a: { dispatchId: string }) => {
      released.push(a.dispatchId)
      if (placed) return
      placed = true
      const cur = deps.getState()
      await deps.setState({ ...cur, dispatches: [...cur.dispatches, { ...cur.dispatches[0], id: 'dsp_late', sessionId: 'sess_late', startedAt: NOW, endedAt: undefined, outcome: undefined, workerState: 'ready' }] })
    }
    expect((await call(deps, 'run-pause', { run: templateId })).status).toBe(200)
    expect(released).toEqual(['dsp_running', 'dsp_late'])
  })
  it('도는 세션을 닫고 Dispatch 를 stopped 로 남긴다', async () => {
    const { deps, templateId, released } = await runningSchedule()
    expect((await call(deps, 'run-pause', { run: templateId })).status).toBe(200)
    expect(released).toEqual(['dsp_running'])
    const d = deps.getState().dispatches[0]
    expect(d.workerState).toBe('stopped')
    expect(d.endedAt).toBe(NOW)
    // 보고하지 않은 워커에 결과를 적지 않는다 — 그래프가 거짓말을 하게 된다
    expect(d.outcome).toBeUndefined()
  })

  // **회차까지 세우는 것이 요점이다.** Dispatch 만 닫으면 그 회차의 다음 ready Task 가 곧바로 뜬다
  it('템플릿과 회차 모두에 paused 를 세운다', async () => {
    const { deps, templateId } = await runningSchedule()
    await call(deps, 'run-pause', { run: templateId })
    // 계획이 세워지고, 그 회차도 함께 멈춘다
    expect(deps.getState().jobs.find((j) => j.id === templateId)!.paused).toBe(true)
    expect(deps.getState().runs.find((r) => r.id === 'run_kid')!.paused).toBe(true)
  })

  // **pendingStart 를 건드리지 않는다.** 그 칸은 '실행' 의 것이다 — 일시 중지가 그것을 다시 세우면
  // 세운 뒤에 '실행' 버튼과 '▶' 가 같은 일을 하는 둘로 나란히 뜬다
  it('pendingStart 는 건드리지 않는다', async () => {
    const { deps, templateId } = await runningSchedule()
    await call(deps, 'run-pause', { run: templateId })
    expect(deps.getState().jobs.find((j) => j.id === templateId)!.pendingStart).toBeUndefined()
  })

  // 재개는 템플릿의 것만 걷는다 — 멈춘 회차는 이어지지 않는다
  it('run-resume 이 템플릿만 재개하고 멈춘 회차는 그대로 둔다', async () => {
    const { deps, templateId } = await runningSchedule()
    await call(deps, 'run-pause', { run: templateId })
    expect((await call(deps, 'run-resume', { run: templateId })).status).toBe(200)
    expect(deps.getState().jobs.find((j) => j.id === templateId)!.paused).toBeUndefined()
    expect(deps.getState().runs.find((r) => r.id === 'run_kid')!.paused).toBe(true)
  })

  // 버튼이 사라지기 전에 두 번 눌릴 수 있다 — 요청한 끝 상태는 이미 그것이다
  it('세워 두지 않은 예약에 run-resume 을 불러도 성공이다', async () => {
    const { deps, templateId } = await runningSchedule()
    expect((await call(deps, 'run-resume', { run: templateId })).status).toBe(200)
  })

  it('예약이 아닌 Run 은 run-resume 도 거절한다', async () => {
    const deps = makeDeps()
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true })
    expect((await call(deps, 'run-resume', { run: (c.body as { id: string }).id })).status).toBe(400)
  })

  it('붙잡아 둔 세션이 있으면 409 다 — 아무것도 멈추지 않는다', async () => {
    const { deps, templateId, released } = await runningSchedule({ retained: true })
    const r = await call(deps, 'run-pause', { run: templateId })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('worker-retain')
    expect(released).toEqual([])
    expect(deps.getState().jobs.find((x) => x.id === templateId)!.pendingStart).toBeUndefined()
  })

  it('예약이 아닌 Run 은 409 다', async () => {
    const deps = makeDeps()
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true })
    const r = await call(deps, 'run-pause', { run: (c.body as { id: string }).id })
    expect(r.status).toBe(409)
  })

  it('없는 Run 은 400, --run 이 없으면 400', async () => {
    const deps = makeDeps()
    expect((await call(deps, 'run-pause', { run: 'run_nope' })).status).toBe(404)
    expect((await call(deps, 'run-pause', {})).status).toBe(400)
  })

  it('워커 세션은 부를 수 없다', async () => {
    const { deps, templateId } = await runningSchedule()
    const r = await call(deps, 'run-pause', { run: templateId }, 'sess_running')
    expect(r.status).toBe(403)
  })
})

describe('run-merge', () => {
  it('워크트리들을 프로젝트 폴더로 합친다', async () => {
    const { deps, runId, merged } = await withFinishedWorktree()
    const r = await call(deps, 'run-merge', { run: runId })
    expect(r.status).toBe(200)
    expect(merged).toEqual([['D:/wt/a']])
    expect((r.body as { merged: string[] }).merged).toEqual(['D:/wt/a'])
  })

  // 커밋되지 않은 변경의 수는 배선이 세고 이 명령은 그대로 올린다 — 그 수가 렌더러까지 닿아야
  // "합쳤습니다" 를 "일이 다 옮겨졌다" 로 읽고 폴더를 지우는 경로가 막힌다
  it('커밋되지 않은 변경의 수를 그대로 올린다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    const withDirty = Object.assign(deps, {
      mergeWorktrees: async (_c: string, p: string[]) => ({
        ok: true as const,
        merged: p,
        uncommitted: 3
      })
    })
    const r = await call(withDirty, 'run-merge', { run: runId })
    expect(r.status).toBe(200)
    expect((r.body as { uncommitted?: number }).uncommitted).toBe(3)
  })

  // 상태를 읽지 못한 워크트리는 "0개"가 아니다 — 경로를 그대로 올려 화면이 "확인하지 못했다"고 말하게 한다
  it('커밋되지 않은 변경을 확인하지 못한 워크트리를 그대로 올린다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    const blind = Object.assign(deps, {
      mergeWorktrees: async (_c: string, p: string[]) => ({
        ok: true as const,
        merged: p,
        uncommitted: 0,
        unchecked: p
      })
    })
    const r = await call(blind, 'run-merge', { run: runId })
    expect(r.status).toBe(200)
    expect((r.body as { uncommittedUnchecked?: string[] }).uncommittedUnchecked).toEqual(['D:/wt/a'])
  })

  // 폴더에 닿지 못해 합치지 않은 워크트리는 "확인하지 못한 변경"이 아니라 "합치지 않았다"다 — 따로 싣는다
  it('닿지 못해 합치지 않은 워크트리는 notMerged 로 싣는다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    Object.assign(deps, {
      mergeWorktrees: async () => ({ ok: true as const, merged: [] as string[], uncommitted: 0, notMerged: ['D:/wt/a'] })
    })
    const r = await call(deps, 'run-merge', { run: runId })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ merged: [], notMerged: ['D:/wt/a'] })
    expect(r.body).not.toHaveProperty('uncommittedUnchecked')
  })

  // Several-remotes design §17: whose work it is that conflicts, and where, for the windows to say
  it('names the files that conflict, and the computer whose result they came with', async () => {
    const REMOTE = { key: `plc_${'a'.repeat(32)}`, runtimeId: 'rt_1', computer: 'build-box', base: 'c'.repeat(40), phase: 'fetching' as const, branch: 'me/part' }
    for (const [cmd, more] of [['run-merge', {}], ['run-delete', { merge: true }]] as const) {
      const { deps, runId } = await withFinishedWorktree()
      await deps.setState({ ...deps.getState(), dispatches: [...deps.getState().dispatches, { ...deps.getState().dispatches[0], id: 'dsp_r', remote: REMOTE }] })
      let branch = 'me/part'
      Object.assign(deps, { mergeWorktrees: async () => ({ ok: false as const, reason: 'no', conflict: { branch, files: ['a.ts'] } }) })
      const ask = () => call(deps, cmd, { ...(cmd === 'run-merge' ? { run: runId } : { id: runId }), ...more })
      expect(await ask()).toEqual({ status: 409, body: { error: 'no', code: 'MERGE_FAILED', details: { files: ['a.ts'], computer: 'build-box' } } })
      branch = 'me/local'
      expect((await ask()).body).toEqual({ error: 'no', code: 'MERGE_FAILED', details: { files: ['a.ts'] } })
      Object.assign(deps, { mergeWorktrees: async () => ({ ok: false as const, reason: 'dirty' }) })
      expect((await ask()).body).toEqual({ error: 'dirty', code: 'MERGE_FAILED' })
    }
  })

  // Several-remotes design §9: what a failed attempt left is not the Task's work once another attempt did it
  it('leaves out the worktree of an attempt that was done again elsewhere, and says so', async () => {
    for (const [cmd, more] of [['run-merge', {}], ['run-delete', { merge: true, removeWorktrees: true }]] as const) {
      const { deps, runId, merged, removed } = await withFinishedWorktree()
      const [done] = deps.getState().dispatches
      await deps.setState({ ...deps.getState(), dispatches: [{ ...done, id: 'dsp_v', cwd: 'D:/wt/failed', outcome: 'failed' }, done] })
      const r = await call(deps, cmd, { ...(cmd === 'run-merge' ? { run: runId } : { id: runId }), ...more })
      expect(r).toMatchObject({ status: 200, body: { redone: ['D:/wt/failed'] } })
      expect(merged).toEqual([['D:/wt/a']])
      if (cmd === 'run-delete') expect(removed).toEqual([['D:/wt/failed', 'D:/wt/a']])
    }
  })

  // Several-remotes design §10: a result taken from another computer is on a branch with no folder here
  it('merges the branch of a result from another computer, and has it removed with the Run', async () => {
    const REMOTE = { key: `plc_${'a'.repeat(32)}`, runtimeId: 'rt_1', computer: 'build-box', base: 'c'.repeat(40), phase: 'fetching' as const, branch: 'me/part' }
    for (const [cmd, more] of [['run-merge', {}], ['run-delete', { merge: true, removeWorktrees: true }]] as const) {
      const { deps, runId, merged } = await withFinishedWorktree()
      const [done] = deps.getState().dispatches
      await deps.setState({ ...deps.getState(), dispatches: [{ ...done, id: 'dsp_v', accountId: '', remote: { ...REMOTE, branch: 'me/first' }, outcome: 'failed' }, { ...done, id: 'dsp_r', accountId: '', remote: REMOTE }] })
      const asked: unknown[][] = []
      Object.assign(deps, { removeWorktrees: async (...a: unknown[]) => { asked.push(a); return { failed: [] as string[], uncommitted: 0, branchesKept: ['me/first'] } } })
      const r = await call(deps, cmd, { ...(cmd === 'run-merge' ? { run: runId } : { id: runId }), ...more })
      expect(r).toMatchObject({ status: 200, body: { redone: ['me/first'] } })
      expect(merged).toEqual([[{ branch: 'me/part' }]])
      if (cmd === 'run-delete') {
        expect(asked).toEqual([[[], { repo: 'D:/p', branches: ['me/first', 'me/part'] }]])
        expect(r.body).toMatchObject({ branchesKept: ['me/first'] })
      }
    }
  })

  it('모두 확인했으면 uncommittedUnchecked 는 없다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    const r = await call(deps, 'run-merge', { run: runId })
    expect((r.body as { uncommittedUnchecked?: string[] }).uncommittedUnchecked).toBeUndefined()
  })

  // Universal agents Task 12 (the controller's rulings round, C3): a merge is what a revision cannot undo
  it('stamps the Run merged, so a completed Task of it is not revised; a merge that merged nothing stamps nothing', async () => {
    const { deps, runId } = await withFinishedWorktree()
    const r = await call(deps, 'run-merge', { run: runId })
    expect(r.body).toMatchObject({ merged: ['D:/wt/a'] })
    expect(deps.getState().runs[0].mergedAt).toBe(NOW)
    expect(await handleCommand(deps, { sessionId: '', role: 'cli' }, 'tasks-revise', { task: 'tsk_w', instruction: 'x' })).toEqual({
      status: 409,
      body: { error: `run ${runId} was merged into its project folder at ${NOW}: its work has moved on, so a completed Task of it is not revised`, reason: 'merged' }
    })
    const none = await withFinishedWorktree()
    Object.assign(none.deps, { mergeWorktrees: async () => ({ ok: true as const, merged: [] as string[], uncommitted: 0, notMerged: ['D:/wt/a'] }) })
    expect((await call(none.deps, 'run-merge', { run: none.runId })).status).toBe(200)
    expect(none.deps.getState().runs[0]).not.toHaveProperty('mergedAt')
  })

  // Fix round 1, Minor 4: the merge is done in git, so a stamp that cannot be committed does not turn it into an error
  it('answers the merge when its stamp cannot be committed, and logs it', async () => {
    const { deps, runId } = await withFinishedWorktree()
    const before = await call(deps, 'run-merge', { run: runId })
    const again = await withFinishedWorktree()
    const logs: string[] = []
    Object.assign(again.deps, {
      setState: async () => {
        throw new Error('disk full')
      },
      log: (m: string) => logs.push(m)
    })
    const r = await call(again.deps, 'run-merge', { run: again.runId })
    expect(r).toEqual(before)
    expect(again.deps.getState().runs[0]).not.toHaveProperty('mergedAt')
    expect(logs).toContainEqual(`run-merge: run ${again.runId} was merged, but its merge could not be recorded: disk full`)
  })

  it('합쳐도 Run 은 남는다 — 이 명령은 지우지 않는다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    await call(deps, 'run-merge', { run: runId })
    expect(deps.getState().runs).toHaveLength(1)
  })

  // **합친 뒤에도 그 Run 은 계속 돌 수 있어야 한다.** 성공한 병합이 워크트리를 걷어 가면
  // `run.worktree` 는 사라진 폴더를 가리킨 채 남고(run-worktree-set 은 두 번째 쓰기를 거절한다)
  // 배치는 그 경로를 fs.stat 하므로, 그 Run 은 다시는 Task 를 띄울 수 없게 된다.
  //
  // **이 층이 볼 수 있는 것까지만 본다.** 실제 폴더 삭제는 배선의 integrateWorktrees 안에 있고
  // (src/main/ipc.ts, 사람이 누른 병합에는 reap 을 끈다) 여기서 mergeWorktrees 는 스텁이므로, 그
  // 삭제 자체는 이 테스트가 볼 수 없다. 이 자리에서 정직하게 물을 수 있는 것은 둘이다: run-merge 가
  // 폴더 삭제를 **요청하지 않는다**, 그리고 병합 뒤에도 기록된 Run 워크트리가 그대로 남아 다음
  // 워커가 거기서 뜬다.
  it('폴더 삭제를 요청하지 않고, 합친 뒤에도 Run 워크트리가 그대로 쓰인다', async () => {
    const { deps, runId, removed } = await withFinishedWorktree()
    const set = await call(deps, 'run-worktree-set', { run: runId, worktree: 'D:/wt/run' })
    expect(set.status).toBe(200)
    const placements: string[] = []
    deps.startWorker = async (a) => {
      placements.push(a.worktree)
      return { sessionId: 'sess_after', cwd: a.worktree, specPath: 'D:/wt/run/spec.md' }
    }

    expect((await call(deps, 'run-merge', { run: runId })).status).toBe(200)

    expect(removed).toEqual([])
    expect(deps.getState().runs.find((r) => r.id === runId)?.worktree).toBe('D:/wt/run')
    const t = await call(deps, 'task-create', { account: 'acc1', runId, title: '다음', spec: 's' })
    const r = await call(deps, 'worker-start', {
      taskId: (t.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1'
    })
    expect(r.status).toBe(200)
    expect(placements).toEqual(['D:/wt/run'])
  })

  it('합칠 것이 없으면 병합을 부르지 않는다', async () => {
    const merged: string[][] = []
    const deps = Object.assign(makeDeps(), {
      mergeWorktrees: async (_c: string, p: string[]) => {
        merged.push(p)
        return { ok: true as const, merged: p }
      }
    })
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const r = await call(deps, 'run-merge', { run: (c.body as { id: string }).id })
    expect(r.status).toBe(200)
    expect(merged).toEqual([])
  })

  it('병합이 실패하면 409 와 그 이유다', async () => {
    const { deps, runId, mergeOk } = await withFinishedWorktree()
    mergeOk.value = false
    const r = await call(deps, 'run-merge', { run: runId })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('지저분')
  })

  it('없는 Run 은 400 이다', async () => {
    expect((await call(makeDeps(), 'run-merge', { run: 'run_nope' })).status).toBe(404)
  })

  it('병합이 이 빌드에 없으면 400 이다', async () => {
    const { deps, runId } = await withFinishedWorktree()
    const noMerge = { ...deps, mergeWorktrees: undefined }
    expect((await call(noMerge, 'run-merge', { run: runId })).status).toBe(400)
  })
})

describe('run-worktree-set', () => {
  const withRun = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    runId: string
  }> => {
    const deps = makeDeps()
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    return { deps, runId: (c.body as { id: string }).id }
  }

  it('워크트리를 기록한다', async () => {
    const { deps, runId } = await withRun()
    const r = await call(deps, 'run-worktree-set', { run: runId, worktree: 'D:/wt/a' })
    expect(r.status).toBe(200)
    expect(deps.getState().runs.find((x) => x.id === runId)?.worktree).toBe('D:/wt/a')
  })

  it('이미 있으면 409 다 — 배선이 워크트리를 두 개 만들었다는 뜻이다', async () => {
    const { deps, runId } = await withRun()
    await call(deps, 'run-worktree-set', { run: runId, worktree: 'D:/wt/a' })
    const again = await call(deps, 'run-worktree-set', { run: runId, worktree: 'D:/wt/b' })
    expect(again.status).toBe(409)
    // 첫 값이 그대로여야 한다 — 거절이 곧 덮어쓰지 않았다는 뜻이다
    expect(deps.getState().runs.find((x) => x.id === runId)?.worktree).toBe('D:/wt/a')
  })

  it('없는 Run 은 400 이다 — commit 이 err 를 그렇게 낸다(run-start 와 같다)', async () => {
    const r = await call(makeDeps(), 'run-worktree-set', {
      run: 'run_nope',
      worktree: 'D:/wt/a'
    })
    expect(r.status).toBe(404)
  })

  it('--worktree 가 없으면 400 이다', async () => {
    const { deps, runId } = await withRun()
    expect((await call(deps, 'run-worktree-set', { run: runId })).status).toBe(400)
  })

  it('워커 세션은 부를 수 없다 — Run 수준 변경은 워커의 것이 아니다', async () => {
    const { deps, runId } = await withRun()
    await deps.setState({
      ...deps.getState(),
      dispatches: [
        {
          id: 'dsp1',
          taskId: 'tsk1',
          provider: 'claude',
          accountId: 'acc1',
          sessionId: 'worker1',
          cwd: 'D:/p',
          specPath: 'D:/p/spec.md',
          startedAt: NOW,
          workerState: 'ready',
          retained: false
        }
      ]
    })
    const r = await call(deps, 'run-worktree-set', { run: runId, worktree: 'D:/wt/a' }, 'worker1')
    expect(r.status).toBe(403)
  })
})

// CLI 로 들어오는 길을 **파서를 거쳐** 확인한다. 여기가 비어 있던 것이 이 결함의 원인이었다 —
// 앱은 IPC 로 객체를 직접 보내고(NewTaskModal), 다른 테스트도 서버를 직접 부르므로, 파서가 만드는
// 키와 서버가 읽는 키가 어긋나도 아무 데서도 드러나지 않았다.
describe('handleCommand — CLI 인자 경로', () => {
  /** astera <cmd> ... 한 줄을 파서에 통과시켜 서버가 실제로 받는 args 로 만든다 */
  const cliArgs = (argv: string[]): Record<string, unknown> => {
    const parsed = parseArgs(argv)
    if ('error' in parsed) throw new Error(parsed.error)
    return parsed.args
  }

  const twoRuns = async (): Promise<{ deps: OrchServerDeps; older: string; newer: string }> => {
    const deps = makeDeps()
    const a = await call(deps, 'run-create', { objective: 'first', cwd: 'D:/p' })
    const b = await call(deps, 'run-create', { objective: 'second', cwd: 'D:/p' })
    return { deps, older: (a.body as { id: string }).id, newer: (b.body as { id: string }).id }
  }

  /**
   * **listAccounts 의 await 동안 착륙한 변경을 덮지 않는다 — 쓰기 역전 회귀.**
   *
   * 이 의존은 이제 배열이거나 그 약속이다(Host 에서는 소켓을 건넌다). 약속이면 그것이 이 명령의
   * 첫 양보 지점이고, 진입 스냅숏으로 커밋하면 그 사이 착륙한 것이 옛 배열로 되돌려진다 —
   * run-create 가 resolveProjectRoot 뒤에 다시 읽는 것과 같은 자리, 같은 이유다. 그때 사라지는 것이
   * 도는 Dispatch 라면 세션은 계속 도는데 기록만 없어진다.
   */
  it('listAccounts 의 await 동안 착륙한 변경을 덮지 않는다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    deps.listAccounts = async () => {
      const before = deps.getState()
      await deps.setState({
        ...before,
        messages: [
          ...before.messages,
          {
            id: 'msg_concurrent',
            runId,
            type: 'status',
            subject: 'listAccounts await 동안 도착한 워커 메시지',
            body: 'b',
            answered: false,
            createdAt: NOW
          }
        ]
      })
      return [{ id: 'acc1', label: '계정1', provider: 'codex' }]
    }
    const r = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    expect(r.status).toBe(200)
    expect(deps.getState().messages.some((m) => m.id === 'msg_concurrent')).toBe(true)
    expect(deps.getState().tasks).toHaveLength(1) // 만들 것은 만들었다
  })

  it('task-create 는 --run 이 가리키는 Run 에 붙는다', async () => {
    const { deps, older } = await twoRuns()
    const r = await call(
      deps,
      'task-create',
      cliArgs(['task-create', '--account', 'acc1', '--run', older, '--title', 't', '--spec', 's'])
    )
    expect((r.body as { runId: string }).runId).toBe(older)
  })

  // 이 결함의 본체. --run 이 무시되면 가장 최근 Run 으로 조용히 흘러가고, 코디네이터가 만든 Task 가
  // 사람이 방금 만든 Job 에 섞인다 — 오류도 나지 않아 알아챌 방법이 없다.
  it('--run 이 최신이 아닌 Run 을 가리켜도 그쪽에 붙는다', async () => {
    const { deps, older, newer } = await twoRuns()
    await call(
      deps,
      'task-create',
      cliArgs(['task-create', '--account', 'acc1', '--run', older, '--title', 't', '--spec', 's'])
    )
    const tasks = deps.getState().tasks
    expect(tasks).toHaveLength(1)
    expect(tasks[0].runId).toBe(older)
    expect(tasks[0].runId).not.toBe(newer)
  })

  it('--run 이 없으면 가장 최근 Run 에 붙는다', async () => {
    const { deps, newer } = await twoRuns()
    const r = await call(deps, 'task-create', cliArgs(['task-create', '--account', 'acc1', '--title', 't', '--spec', 's']))
    expect((r.body as { runId: string }).runId).toBe(newer)
  })

  // 앱은 IPC 로 runId 를 직접 보낸다(NewTaskModal). 그 길이 계속 살아 있어야 한다
  it('앱이 보내는 runId 도 그대로 받는다', async () => {
    const { deps, older } = await twoRuns()
    const r = await call(deps, 'task-create', { account: 'acc1', runId: older, title: 't', spec: 's' })
    expect((r.body as { runId: string }).runId).toBe(older)
  })

  it('없는 Run 을 --run 으로 주면 거절한다', async () => {
    const { deps } = await twoRuns()
    const r = await call(
      deps,
      'task-create',
      cliArgs(['task-create', '--account', 'acc1', '--run', 'run_nope', '--title', 't', '--spec', 's'])
    )
    expect(r.status).toBeGreaterThanOrEqual(400)
  })
})

describe('browser-js', () => {
  it('409 when the agent browser is off', async () => {
    const deps = { ...makeDeps(), browserEnabled: () => false }
    expect(await call(deps, 'browser-js', { script: 'log(1)' }, 's1')).toEqual({ status: 409, body: { error: 'agent browser is off' } })
  })
  it('409 when nothing is wired to run it', async () => {
    const deps = { ...makeDeps(), browserEnabled: () => true }
    expect(await call(deps, 'browser-js', { script: 'log(1)' }, 's1')).toEqual({ status: 409, body: { error: 'agent browser is off' } })
  })
  it('400 without a script', async () => {
    const deps = { ...makeDeps(), browserEnabled: () => true, browserRun: async () => ({ ok: true as const, result: { log: [] } }) }
    expect(await call(deps, 'browser-js', {}, 's1')).toEqual({ status: 400, body: { error: 'script is required' } })
    expect(await call(deps, 'browser-js', { script: '   ' }, 's1')).toEqual({ status: 400, body: { error: 'script is required' } })
  })
  it('200 with the run result, for the calling session', async () => {
    const seen: string[] = []
    const deps = {
      ...makeDeps(),
      browserEnabled: () => true,
      browserRun: async (sessionId: string, script: string) => { seen.push(sessionId, script); return { ok: true as const, result: { log: ['hi'] } } }
    }
    expect(await call(deps, 'browser-js', { script: "log('hi')" }, 'sess-9')).toEqual({ status: 200, body: { log: ['hi'] } })
    expect(seen).toEqual(['sess-9', "log('hi')"])
  })
  it('tells the run whether the calling session is sandboxed, so its page gets a partition of its own', async () => {
    const seen: boolean[] = []
    const deps = {
      ...makeDeps(),
      browserEnabled: () => true,
      sessionSandboxed: (id: string) => id === 'boxed',
      browserRun: async (_s: string, _script: string, sandboxed: boolean) => { seen.push(sandboxed); return { ok: true as const, result: { log: [] } } }
    }
    await call(deps, 'browser-js', { script: 'log(1)' }, 'boxed')
    await call(deps, 'browser-js', { script: 'log(1)' }, 'plain')
    expect(seen).toEqual([true, false])
  })
  it('passes a failed outcome through with its status', async () => {
    const deps = { ...makeDeps(), browserEnabled: () => true, browserRun: async () => ({ ok: false as const, status: 409 as const, error: 'a script is already running' }) }
    expect(await call(deps, 'browser-js', { script: 'log(1)' }, 's1')).toEqual({ status: 409, body: { error: 'a script is already running' } })
  })
})

describe('handoff', () => {
  // Typed the same way session-task's SessionTasks is above — vi.fn() with no type argument widens
  // to a generic Mock that a union-returning method signature (handoffs.save) rejects on assignment.
  type Handoffs = NonNullable<OrchServerDeps['handoffs']>
  const doc = JSON.stringify({
    nextActions: ['finish invalidation'],
    constraints: ['no Redis'],
    verification: [{ type: 'test', status: 'failed', summary: '2 failing' }]
  })
  const saved = () => ({
    save: vi.fn<Handoffs['save']>().mockResolvedValue({ ok: true, savedAt: NOW })
  })

  it('smart resume off, or no store wired: 409 and nothing saved', async () => {
    const a = await call({ ...makeDeps(), handoffEnabled: () => false, handoffs: saved() }, 'handoff', { memo: doc }, 'tab-1')
    expect(a.status).toBe(409)
    expect(JSON.stringify(a.body)).toContain('smart resume is off')
    const b = await call({ ...makeDeps(), handoffEnabled: () => true }, 'handoff', { memo: doc }, 'tab-1')
    expect(b.status).toBe(409)
    const c = await call(makeDeps(), 'handoff', { memo: doc }, 'tab-1')
    expect(c.status).toBe(409)
  })

  it('saves the document it was handed, for the calling session', async () => {
    const store = saved()
    const deps = { ...makeDeps(), handoffEnabled: () => true, handoffs: store }
    const r = await call(deps, 'handoff', { memo: doc }, 'tab-1')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ savedAt: NOW })
    expect(store.save).toHaveBeenCalledTimes(1)
    const [sessionId, body] = store.save.mock.calls[0]
    expect(sessionId).toBe('tab-1')
    expect(body.constraints).toEqual(['no Redis'])
    expect(body.verification).toEqual([{ type: 'test', status: 'failed', summary: '2 failing' }])
  })

  it('a missing or malformed document is 400 and nothing is saved', async () => {
    const store = saved()
    const deps = { ...makeDeps(), handoffEnabled: () => true, handoffs: store }
    const none = await call(deps, 'handoff', {}, 'tab-1')
    expect(none.status).toBe(400)
    expect(JSON.stringify(none.body)).toContain('--memo')
    const bad = await call(deps, 'handoff', { memo: '{ nope' }, 'tab-1')
    expect(bad.status).toBe(400)
    expect(JSON.stringify(bad.body)).toContain('not valid JSON')
    const empty = await call(deps, 'handoff', { memo: '{}' }, 'tab-1')
    expect(empty.status).toBe(400)
    expect(store.save).not.toHaveBeenCalled()
  })

  it('the store answer is passed through: unknown session and write failure', async () => {
    const unknown = {
      ...makeDeps(),
      handoffEnabled: () => true,
      handoffs: { save: vi.fn<Handoffs['save']>().mockResolvedValue({ ok: false, status: 409, error: 'unknown session: tab-9' }) }
    }
    const a = await call(unknown, 'handoff', { memo: doc }, 'tab-9')
    expect(a.status).toBe(409)
    expect(JSON.stringify(a.body)).toContain('unknown session')
    const failing = {
      ...makeDeps(),
      handoffEnabled: () => true,
      handoffs: { save: vi.fn<Handoffs['save']>().mockResolvedValue({ ok: false, status: 500, error: 'the memo could not be written' }) }
    }
    const b = await call(failing, 'handoff', { memo: doc }, 'tab-1')
    expect(b.status).toBe(500)
  })

  it('a worker session may leave a memo too', async () => {
    // Seed one worker the way the role-authorization tests in this file do: a Run, a Task, a
    // worker-start — makeDeps().startWorker answers with sessionId 'sess1'.
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    const store = saved()
    const r = await call({ ...deps, handoffEnabled: () => true, handoffs: store }, 'handoff', { memo: doc }, 'sess1')
    expect(r.status).toBe(200)
    expect(store.save.mock.calls[0][0]).toBe('sess1')
  })

  it('the CLI parser hands --memo - to stdin filling', () => {
    const parsed = parseArgs(['handoff', '--memo', '-'])
    expect('error' in parsed).toBe(false)
    if ('error' in parsed) return
    expect(parsed.cmd).toBe('handoff')
    expect(parsed.wantsStdin).toEqual(['memo'])
  })
})

// The pending-reports queue has to decide, with no server to ask, whether a report would be
// accepted -- one it queues that the server would refuse holds a Dispatch open through the restart
// cleanup and then stalls the Task, which is worse than the command simply failing. Both sides call
// workerDoneFieldError, and this is what says so out loud: if the server ever grows a required
// field the queue does not know about, this goes red.
describe('the queue and the server ask for the same fields of a worker_done', () => {
  const seed = async (): Promise<OrchServerDeps> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    return deps
  }

  it('queues exactly what the server does not refuse for a missing field', async () => {
    const seeded = await seed()
    const d = seeded.getState().dispatches[0]
    const shapes: Record<string, unknown>[] = [
      { type: 'worker_done', taskId: d.taskId, dispatchId: d.id, outcome: 'succeeded' },
      { type: 'worker_done', taskId: d.taskId, dispatchId: d.id, outcome: 'failed' },
      { type: 'worker_done', taskId: d.taskId, dispatchId: d.id },
      { type: 'worker_done', taskId: d.taskId, dispatchId: d.id, outcome: true },
      { type: 'worker_done', taskId: d.taskId, dispatchId: d.id, outcome: 'maybe' },
      { type: 'worker_done', taskId: d.taskId, outcome: 'succeeded' },
      { type: 'worker_done', dispatchId: d.id, outcome: 'succeeded' }
    ]
    for (const args of shapes) {
      // A fresh seed per shape: the first accepted report closes the Dispatch, and every one after
      // it would come back alreadyReported instead of being judged on its fields.
      const deps = await seed()
      const r = await call(deps, 'send', args, 'sess1')
      const refusedForFields =
        r.status === 400 &&
        /--task-id and --dispatch-id are required|--outcome must be/.test(
          String((r.body as { error?: string }).error)
        )
      expect({ args, queued: isQueueableReport({ cmd: 'send', args }) }).toEqual({
        args,
        queued: !refusedForFields
      })
    }
  })
})

describe('handleCommand — convergence', () => {
  const accounts = [
    { id: 'accA', label: 'A', provider: 'claude' as const },
    { id: 'accC', label: 'C', provider: 'codex' as const }
  ]
  const convDeps = (): ReturnType<typeof makeDeps> & {
    repairs: string[]
    onces: string[]
    reviewFile: string | null | Error
    onceResult: { ok: true } | { ok: false; error: string }
  } => {
    const base = makeDeps()
    const box = {
      repairs: [] as string[],
      onces: [] as string[],
      reviewFile: null as string | null | Error,
      // Finding 5 의 repairOnce 반환값 — 기본은 성공. 두 번째 열린 Gate 가 여전히 막는 경우를
      // 흉내 내려는 테스트가 { ok: false, error } 로 갈아 끼운다.
      onceResult: { ok: true } as { ok: true } | { ok: false; error: string }
    }
    const deps = Object.assign(base, {
      listAccounts: () => accounts,
      repairTargetFor: () => ({ kind: 'same-session' as const, sessionId: 'sess1', cwd: 'D:/p', provider: 'claude' as const, accountId: 'accA' }),
      startRepair: (a: { dispatchId: string }) => void box.repairs.push(a.dispatchId),
      repairOnce: async (a: { taskId: string; from?: OrchState }) => {
        box.onces.push(a.taskId)
        // The real repairOnce commits the answered state with its Dispatch (G3c1 final review M4)
        if (box.onceResult.ok && a.from) await base.setState(a.from)
        return box.onceResult
      },
      readReviewFile: async () => {
        if (box.reviewFile instanceof Error) throw box.reviewFile
        return box.reviewFile
      },
      startValidation: () => {},
      startReview: () => {},
      lang: () => 'en' as const
    })
    // Object.assign 은 접근자를 값으로 굳혀 버린다 — get/set 을 그 안에 나란히 넣으면 대상에
    // "지금 값"만 복사되는 평범한 데이터 속성이 되고, 그 뒤 `deps.reviewFile = x` 는 box 를 건드리지
    // 못한 채 그 복사본만 바꾼다. 그러면 readReviewFile 은 항상 최초값(null)을 읽어 malformed 검증이
    // 조용히 outcome 만으로 판정된 것처럼 통과해 버린다 — defineProperties 로 실제 접근자를 심는다.
    Object.defineProperties(deps, {
      repairs: { get: () => box.repairs, enumerable: true },
      onces: { get: () => box.onces, enumerable: true },
      reviewFile: {
        get: () => box.reviewFile,
        set: (v: string | null | Error) => {
          box.reviewFile = v
        },
        enumerable: true
      },
      onceResult: {
        get: () => box.onceResult,
        set: (v: { ok: true } | { ok: false; error: string }) => {
          box.onceResult = v
        },
        enumerable: true
      }
    })
    return deps as unknown as ReturnType<typeof makeDeps> & {
      repairs: string[]
      onces: string[]
      reviewFile: string | null | Error
      onceResult: { ok: true } | { ok: false; error: string }
    }
  }

  it('run-create --convergence 가 정책을 싣는다 — 값 없이는 빈 객체', async () => {
    const deps = convDeps()
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    expect(r.status).toBe(200)
    expect(deps.getState().jobs[0].convergence).toEqual({})
    const r2 = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true, maxFixAttempts: 2, maxReviewRounds: 1, blockingSeverity: 'medium' })
    expect(r2.status).toBe(200)
    expect(deps.getState().jobs[1].convergence).toEqual({ maxFixAttempts: 2, maxReviewRounds: 1, blockingSeverity: 'medium' })
  })
  it('run-create 없이 숫자만 주면, 또는 값이 틀리면 거절한다', async () => {
    const deps = convDeps()
    expect((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', maxFixAttempts: 2 })).status).toBe(400)
    expect((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true, maxFixAttempts: 0 })).status).toBe(400)
    expect((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true, blockingSeverity: 'low' })).status).toBe(400)
  })
  it('task-create --validate 는 쉼표 목록을 validateConfigIds 로 싣는다', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const r = await call(deps, 'task-create', { spec: 's', account: 'accA', validate: 'c1, c2' })
    expect(r.status).toBe(200)
    const task = deps.getState().tasks[0]
    expect(task.validateConfigIds).toEqual(['c1', 'c2'])
    expect(task).not.toHaveProperty('validateConfigId')
    expect((await call(deps, 'task-create', { spec: 's', account: 'accA', validate: 'c1,,c2' })).status).toBe(400)
  })
  it('task-update --convergence off 는 convergenceOff 를 찍고 status 를 요구하지 않는다', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps, 'task-create', { spec: 's', account: 'accA' })
    const id = deps.getState().tasks[0].id
    const r = await call(deps, 'task-update', { id, convergence: 'off' })
    expect(r.status).toBe(200)
    expect(deps.getState().tasks[0].convergenceOff).toBe(true)
    expect(deps.getState().tasks[0].status).toBe('ready')
    expect((await call(deps, 'task-update', { id, convergence: 'on' })).status).toBe(400)
  })

  /** convergence Run 에서 검토 걸린 Task 를 reviewing + 검토 Dispatch 열림까지 */
  const reviewingRun = async (deps: ReturnType<typeof convDeps>, runExtra: Record<string, unknown> = {}) => {
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true, ...runExtra })
    await call(deps, 'task-create', { spec: 's', account: 'accA', review: true })
    const taskId = deps.getState().tasks[0].id
    const ws = await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'accA', worktree: 'current' })
    const dispatchId = (ws.body as { dispatchId: string }).dispatchId
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, 'sess1')
    expect(deps.getState().tasks[0].status).toBe('reviewing')
    const opened = openReviewDispatch(deps.getState(), { taskId, provider: 'codex', accountId: 'accC', sessionId: 'rev1', cwd: 'D:/p', specPath: 'C:/specs/r.md' }, NOW)
    if (!opened.ok) throw new Error(opened.error)
    await deps.setState(opened.state)
    return { taskId, implId: dispatchId, reviewId: opened.value.id }
  }

  it('검토 보고가 오면 review.json 을 읽어 blocking 이면 repair 를 시작한다', async () => {
    const deps = convDeps()
    const { taskId, reviewId } = await reviewingRun(deps)
    deps.reviewFile = '{"issues":[{"severity":"high","title":"race"}]}'
    const r = await call(deps, 'send', { type: 'worker_done', taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'b' }, 'rev1')
    expect(r.status).toBe(200)
    const task = deps.getState().tasks[0]
    expect(task.status).toBe('dispatched')
    expect(task.reviewIssues?.[0]).toMatchObject({ severity: 'high', blocking: true })
    const repair = deps.getState().dispatches.find((d) => d.repair)!
    expect(deps.repairs).toEqual([repair.id])
  })
  it('review.json 이 없으면 outcome 으로 해석한다', async () => {
    const deps = convDeps()
    const { taskId, reviewId } = await reviewingRun(deps)
    deps.reviewFile = null
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId: reviewId, outcome: 'succeeded', subject: 'ok', body: 'b' }, 'rev1')
    expect(deps.getState().tasks[0].status).toBe('completed')
  })
  it('review.json 이 깨졌거나 읽을 수 없으면 Gate 다', async () => {
    for (const file of ['{oops', new Error('EACCES')]) {
      const deps = convDeps()
      const { taskId, reviewId } = await reviewingRun(deps)
      deps.reviewFile = file
      await call(deps, 'send', { type: 'worker_done', taskId, dispatchId: reviewId, outcome: 'succeeded', subject: 'ok', body: 'b' }, 'rev1')
      expect(deps.getState().tasks[0].status).toBe('blocked')
      expect(deps.repairs).toEqual([])
    }
  })
  it('worker-release 는 수렴 중인 Task 의 Dispatch 를 거절한다', async () => {
    const deps = convDeps()
    const { implId } = await reviewingRun(deps)
    const r = await call(deps, 'worker-release', { dispatch: implId })
    expect(r.status).toBe(409)
    expect(String((r.body as { error: string }).error)).toContain('still converging')
  })
  it('worker-release 는 꺼진 Run 에서는 지금처럼 통과한다', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    await call(deps, 'task-create', { spec: 's', account: 'accA', review: true })
    const taskId = deps.getState().tasks[0].id
    const ws = await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'accA', worktree: 'current' })
    const dispatchId = (ws.body as { dispatchId: string }).dispatchId
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, 'sess1')
    expect((await call(deps, 'worker-release', { dispatch: dispatchId })).status).toBe(200)
  })
  it('worker-release 는 validating 인 Task 의 Dispatch 도 거절한다', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps, 'task-create', { spec: 's', account: 'accA', validate: 'c1' })
    const taskId = deps.getState().tasks[0].id
    const ws = await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'accA', worktree: 'current' })
    const dispatchId = (ws.body as { dispatchId: string }).dispatchId
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, 'sess1')
    expect(deps.getState().tasks[0].status).toBe('validating')
    const r = await call(deps, 'worker-release', { dispatch: dispatchId })
    expect(r.status).toBe(409)
    expect(String((r.body as { error: string }).error)).toContain('still converging')
  })
  it('worker-release 는 열린 repair Dispatch 가 있는 Task 도 거절한다 — Task 상태가 이미 dispatched 로 넘어갔어도', async () => {
    const deps = convDeps()
    const { taskId, implId, reviewId } = await reviewingRun(deps)
    deps.reviewFile = '{"issues":[{"severity":"high","title":"race"}]}'
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId: reviewId, outcome: 'failed', subject: 'race', body: 'b' }, 'rev1')
    // repair Dispatch 가 열렸다 — Task 는 이미 validating/reviewing 이 아니라 dispatched 다. 그래도
    // 수렴 중이다: repair Dispatch 가 열려 있는 동안은 원래 구현 세션(implId, 이미 닫혔다)을 놓아 줄
    // 수 없다.
    expect(deps.getState().tasks[0].status).toBe('dispatched')
    const r = await call(deps, 'worker-release', { dispatch: implId })
    expect(r.status).toBe(409)
    expect(String((r.body as { error: string }).error)).toContain('still converging')
  })
  it('worker-start 는 validating·reviewing 인 Task 를 거절한다 — convergence 와 무관 (회귀)', async () => {
    // 회귀: ALLOWED.validating/.reviewing 에 'dispatched' 가 더해진 뒤(openRepairDispatch 를
    // 위해서다), openDispatch 의 상태 검사가 moveTask/canTransition 뿐이면 이 거절이 조용히
    // 사라진다 — convergence 를 켜지 않은 Run 에서도. 여기서는 그 Run 으로 확인한다.
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    await call(deps, 'task-create', { spec: 's', account: 'accA', validate: 'c1' })
    const taskId = deps.getState().tasks[0].id
    const ws = await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'accA', worktree: 'current' })
    const dispatchId = (ws.body as { dispatchId: string }).dispatchId
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, 'sess1')
    expect(deps.getState().tasks[0].status).toBe('validating')
    const r = await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'accA', worktree: 'current' })
    expect(r.status).toBe(400)
    expect(String((r.body as { error: string }).error)).toContain('awaiting a verdict')

    const deps2 = convDeps()
    await call(deps2, 'run-create', { objective: 'o', cwd: 'D:/p' })
    await call(deps2, 'task-create', { spec: 's', account: 'accA', review: true })
    const taskId2 = deps2.getState().tasks[0].id
    const ws2 = await call(deps2, 'worker-start', { task: taskId2, agent: 'claude', account: 'accA', worktree: 'current' })
    const dispatchId2 = (ws2.body as { dispatchId: string }).dispatchId
    await call(deps2, 'send', { type: 'worker_done', taskId: taskId2, dispatchId: dispatchId2, outcome: 'succeeded', subject: 's', body: 'b' }, 'sess1')
    expect(deps2.getState().tasks[0].status).toBe('reviewing')
    const r2 = await call(deps2, 'worker-start', { task: taskId2, agent: 'claude', account: 'accA', worktree: 'current' })
    expect(r2.status).toBe(400)
    expect(String((r2.body as { error: string }).error)).toContain('awaiting a verdict')
  })
  it('convergence 가 없는 Run 은 review.json 을 읽지 않는다 — 이 경로는 오늘과 바이트 단위로 같아야 한다', async () => {
    const deps = convDeps()
    const calls: string[] = []
    deps.readReviewFile = async (path: string) => {
      calls.push(path)
      return null
    }
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    await call(deps, 'task-create', { spec: 's', account: 'accA', review: true })
    const taskId = deps.getState().tasks[0].id
    const ws = await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'accA', worktree: 'current' })
    const dispatchId = (ws.body as { dispatchId: string }).dispatchId
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, 'sess1')
    expect(deps.getState().tasks[0].status).toBe('reviewing')
    const opened = openReviewDispatch(
      deps.getState(),
      { taskId, provider: 'codex', accountId: 'accC', sessionId: 'rev1', cwd: 'D:/p', specPath: 'C:/specs/r.md' },
      NOW
    )
    if (!opened.ok) throw new Error(opened.error)
    await deps.setState(opened.state)
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId: opened.value.id, outcome: 'succeeded', subject: 'ok', body: 'b' }, 'rev1')
    expect(deps.getState().tasks[0].status).toBe('completed')
    // 이 assertion 이 없으면 guard(`reviewRun?.convergence &&`)를 지워도 248 개 테스트가 그대로
    // 통과한다 — 옛 deps 들이 readReviewFile 을 주입하지 않아 optional chaining 이 알아서 걸러
    // 주기 때문이다. 이 테스트만이 그 guard 가 실제로 하는 일을 pin 한다.
    expect(calls).toEqual([])
  })
  it('--convergence off 와 --status 를 함께 주면 두 호출로 나누라며 거절한다', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps, 'task-create', { spec: 's', account: 'accA' })
    const id = deps.getState().tasks[0].id
    const r = await call(deps, 'task-update', { id, convergence: 'off', status: 'ready' })
    expect(r.status).toBe(400)
    expect(String((r.body as { error: string }).error)).toContain('two calls')
    expect(deps.getState().tasks[0].convergenceOff).toBeUndefined()
  })
  it('일반 Gate 에서는 retry-once 가 그냥 문자열 resolution 이다 — repairOnce 를 부르지 않는다', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const created = await call(deps, 'task-create', { spec: 's', account: 'accA' })
    const taskId = (created.body as { id: string }).id
    const g = await call(deps, 'gate-create', { task: taskId, question: 'q?' })
    const gateId = (g.body as { id: string }).id
    const r = await call(deps, 'gate-resolve', { id: gateId, resolution: 'retry-once' })
    expect(r.status).toBe(200)
    expect(deps.onces).toEqual([])
  })
  it('소진 Gate 에 임의의 resolution 을 주면 Gate 만 풀리고 retry-once·mark-failed 어느 쪽도 타지 않는다', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps, 'task-create', { spec: 's', account: 'accA', validate: 'c1' })
    const taskId = deps.getState().tasks[0].id
    const s = deps.getState()
    const g = createGate(
      { ...s, tasks: s.tasks.map((t) => ({ ...t, status: 'validating' as const })) },
      { taskId, question: 'q', kind: 'convergence-exhausted', options: ['retry-once', 'mark-failed'] },
      NOW
    )
    if (!g.ok) throw new Error(g.error)
    await deps.setState(g.state)
    const r = await call(deps, 'gate-resolve', { id: g.value.id, resolution: 'give-up-for-now' })
    expect(r.status).toBe(200)
    expect(deps.onces).toEqual([])
    expect(deps.getState().tasks[0].status).toBe('ready')
  })
  it('convergence Run 의 검증 실패 메시지는 --retry-of 를 말하지 않는다 (status 문구는 순수 층이 정한다)', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps, 'task-create', { spec: 's', account: 'accA', validate: 'c1' })
    const taskId = deps.getState().tasks[0].id
    const ws = await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'accA', worktree: 'current' })
    const dispatchId = (ws.body as { dispatchId: string }).dispatchId
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId, outcome: 'succeeded', subject: 's', body: 'b' }, 'sess1')
    expect(deps.getState().tasks[0].status).toBe('validating')
    // 검증 결과를 적용하는 것은 배선(ipc.ts 의 TaskValidator.onSettled)의 일이지 server.ts 의
    // send 가 아니다 — 그 배선이 하는 것과 같은 단일 커밋(applyValidationResult -> setState)을
    // 여기서 흉내내어, 실패가 실제로 메시지를 낸다는 것과 그 문구가 --retry-of 를 말하지 않는다는
    // 것을 읽는다(순수 층 routeFailure 의 문구는 state.test.ts 가 다시 본다 — 이 테스트가 없으면
    // "validating 에 도달했다" 만 확인하고 아무 메시지도 읽지 않은 채 통과해, 그 확인이 실제로는
    // 아무것도 pin 하지 않았다).
    const failing: CheckResult[] = [{ configId: 'c1', name: 'cfg', status: 'failed', exitCode: 1, outputTail: 'boom' }]
    const repair = (await deps.repairTargetFor?.(taskId)) ?? undefined
    const applied = applyValidationResult(deps.getState(), { taskId, results: failing, repair }, NOW)
    if (!applied.ok) throw new Error(applied.error)
    await deps.setState(applied.state)
    const checked = await call(deps, 'check', {})
    const body = checked.body as { messages: { subject: string; body: string }[] }
    const msg = body.messages.find((m) => m.subject.startsWith('Checks failed'))
    expect(msg).toBeDefined()
    expect(msg!.body).not.toContain('--retry-of')
    expect(msg!.body).toContain('The app is repairing this Task')
  })
  it('gate-resolve retry-once 는 repairOnce 를 부르고 mark-failed 는 failed 로 보낸다', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps, 'task-create', { spec: 's', account: 'accA', validate: 'c1' })
    const taskId = deps.getState().tasks[0].id
    // 소진 Gate 를 손으로 만든다 — 순수 층의 판정은 state.test.ts 가 본다
    const s = deps.getState()
    const g = createGate({ ...s, tasks: s.tasks.map((t) => ({ ...t, status: 'validating' as const, consecutiveFailures: 4 })) }, { taskId, question: 'q', kind: 'convergence-exhausted', options: ['retry-once', 'mark-failed'] }, NOW)
    if (!g.ok) throw new Error(g.error)
    await deps.setState(g.state)
    const r = await call(deps, 'gate-resolve', { id: g.value.id, resolution: 'retry-once' })
    expect(r.status).toBe(200)
    expect(deps.onces).toEqual([taskId])

    const deps2 = convDeps()
    await call(deps2, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps2, 'task-create', { spec: 's', account: 'accA', validate: 'c1' })
    const taskId2 = deps2.getState().tasks[0].id
    const s2 = deps2.getState()
    const g2 = createGate({ ...s2, tasks: s2.tasks.map((t) => ({ ...t, status: 'validating' as const })) }, { taskId: taskId2, question: 'q', kind: 'convergence-exhausted', options: ['retry-once', 'mark-failed'] }, NOW)
    if (!g2.ok) throw new Error(g2.error)
    await deps2.setState(g2.state)
    await call(deps2, 'gate-resolve', { id: g2.value.id, resolution: 'mark-failed' })
    expect(deps2.getState().tasks[0].status).toBe('failed')
    expect(deps2.onces).toEqual([])
  })
  // GitHub lifecycle G3c1 final review M4: the extra repair opens in the same write as the answer, so no loop sees the
  // Task ready in between (a lifecycle Task would get a fresh round instead of the repair a person asked for)
  it('gate-resolve retry-once hands the answered state to repairOnce and commits nothing before it', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps, 'task-create', { spec: 's', account: 'accA', validate: 'c1' })
    const taskId = deps.getState().tasks[0].id
    const s = deps.getState()
    const g = createGate({ ...s, tasks: s.tasks.map((t) => ({ ...t, status: 'validating' as const })) }, { taskId, question: 'q', kind: 'convergence-exhausted', options: ['retry-once', 'mark-failed'] }, NOW)
    if (!g.ok) throw new Error(g.error)
    await deps.setState(g.state)
    const seen: { committed: string | undefined; handed: string | undefined }[] = []
    deps.repairOnce = async (a: { taskId: string; from?: OrchState }) => {
      seen.push({ committed: deps.getState().gates.find((x) => x.id === g.value.id)?.status, handed: a.from?.gates.find((x) => x.id === g.value.id)?.status })
      if (a.from) await deps.setState(a.from)
      return { ok: true }
    }
    expect((await call(deps, 'gate-resolve', { id: g.value.id, resolution: 'retry-once' })).status).toBe(200)
    expect(seen).toEqual([{ committed: 'open', handed: 'resolved' }])
    // A retry-once that opens nothing still has the answer recorded
    const deps2 = convDeps()
    await call(deps2, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps2, 'task-create', { spec: 's', account: 'accA', validate: 'c1' })
    const s2 = deps2.getState()
    const g2 = createGate({ ...s2, tasks: s2.tasks.map((t) => ({ ...t, status: 'validating' as const })) }, { taskId: s2.tasks[0].id, question: 'q', kind: 'convergence-exhausted', options: ['retry-once', 'mark-failed'] }, NOW)
    if (!g2.ok) throw new Error(g2.error)
    await deps2.setState(g2.state)
    deps2.repairOnce = async () => ({ ok: false, error: 'task is blocked by an open gate' })
    const r2 = await call(deps2, 'gate-resolve', { id: g2.value.id, resolution: 'retry-once' })
    expect((r2.body as { retryOnceFailed?: string }).retryOnceFailed).toBe('task is blocked by an open gate')
    expect(deps2.getState().gates.find((x) => x.id === g2.value.id)?.status).toBe('resolved')
  })

  // 전체 브랜치 리뷰, Finding 5 — 이 Gate 를 retry-once 로 풀어도, 같은 Task 를 막는 두 번째 Gate가
  // 여전히 열려 있으면(resolveGate 의 stillBlocked) repairOnce 의 openDispatch 는 "task is blocked
  // by an open gate" 로 거절된다. 그 답이 조용히 사라지지 않고 200 응답에 남는다.
  it('gate-resolve retry-once 는 두 번째 열린 Gate 가 여전히 막으면 그 사실을 응답에 남긴다', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps, 'task-create', { spec: 's', account: 'accA', validate: 'c1' })
    const taskId = deps.getState().tasks[0].id
    const s = deps.getState()
    const exhausted = createGate(
      { ...s, tasks: s.tasks.map((t) => ({ ...t, status: 'validating' as const })) },
      { taskId, question: 'q1', kind: 'convergence-exhausted', options: ['retry-once', 'mark-failed'] },
      NOW
    )
    if (!exhausted.ok) throw new Error(exhausted.error)
    // 같은 Task 에 또 다른 Gate 를 하나 더 연다 — createGate 는 Task 가 이미 blocked 여도 이 자리에서
    // 거절하지 않는다(Gate 는 taskId 로만 매인다); resolveGate 가 stillBlocked 로 두 번째 것을 본다.
    const second = createGate(exhausted.state, { taskId, question: 'q2', kind: 'convergence-blocked' }, NOW)
    if (!second.ok) throw new Error(second.error)
    await deps.setState(second.state)
    // repairOnce 자신은 real production 코드가 아니라 mock 이지만, 이 상황에서 실제 repairOnce 가
    // 내는 답과 같은 모양(ok:false, error 포함)을 흉내 낸다 — server.ts 가 그 답을 어떻게 다루는지가
    // 이 테스트의 관심사다.
    deps.onceResult = { ok: false, error: 'task is blocked by an open gate: dsp_x' }
    const r = await call(deps, 'gate-resolve', { id: exhausted.value.id, resolution: 'retry-once' })
    expect(r.status).toBe(200)
    expect(deps.onces).toEqual([taskId])
    expect((r.body as { retryOnceFailed?: string }).retryOnceFailed).toContain('blocked by an open gate')
  })
  it('gate-resolve mark-failed 는 한 번의 커밋으로 끝난다 — resolveGate 가 남긴 ready 가 별도 커밋으로 보이지 않는다', async () => {
    const deps = convDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    await call(deps, 'task-create', { spec: 's', account: 'accA', validate: 'c1' })
    const taskId = deps.getState().tasks[0].id
    const s = deps.getState()
    const g = createGate(
      { ...s, tasks: s.tasks.map((t) => ({ ...t, status: 'validating' as const })) },
      { taskId, question: 'q', kind: 'convergence-exhausted', options: ['retry-once', 'mark-failed'] },
      NOW
    )
    if (!g.ok) throw new Error(g.error)
    await deps.setState(g.state)
    // resolveGate 는 blocked -> pending(그리고 deps 가 없으니 recomputeReady 가 ready 로) 을 이미
    // 정한다 — mark-failed 가 그것을 별도의 setState 로 다시 덮으면, 그 사이 창에서 이 Task 가
    // ready 로 한 번 보인다(autoDispatch Run 의 스케줄러가 집어 갈 수 있는 창). 이 테스트는 그
    // 창이 실제로 없다는 것을 setState 호출을 가로채 확인한다.
    const seen: string[] = []
    const commit = deps.setState.bind(deps)
    deps.setState = async (next) => {
      const t = next.tasks.find((x) => x.id === taskId)
      if (t) seen.push(t.status)
      await commit(next)
    }
    await call(deps, 'gate-resolve', { id: g.value.id, resolution: 'mark-failed' })
    expect(seen).toEqual(['failed'])
  })
})

describe('jobs list / jobs get — 공개 표면이 내는 것', () => {
  /** 계획 하나와 그 회차 둘 */
  const twoRuns = async (): Promise<{ deps: OrchServerDeps & { state: OrchState }; jobId: string }> => {
    const deps = makeDeps()
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true })
    const jobId = (r.body as { id: string }).id
    await call(deps, 'run-start', { run: jobId })
    await call(deps, 'run-spawn', { run: jobId })
    return { deps, jobId }
  }

  // **실제 CLI 로 돌려 보고서야 나온 것이다.** 옛 run-list 의 본문을 그대로 두고 이름만 바꾸면
  // `jobs list` 가 회차를 낸다 — 공개 계약이 말하는 것과 다른 것이 나간다.
  it('jobs list 는 계획을 낸다, 회차가 아니라', async () => {
    const { deps, jobId } = await twoRuns()
    const r = await call(deps, 'jobs-list')
    expect(r.status).toBe(200)
    expect((r.body as { id: string }[]).map((x) => x.id)).toEqual([jobId])
  })

  it('jobs get 은 계획을 내고 가장 최근 회차를 접어 싣는다', async () => {
    const { deps, jobId } = await twoRuns()
    const r = await call(deps, 'jobs-get', { id: jobId })
    expect(r.status).toBe(200)
    const body = r.body as { id: string; objective: string; run?: { ordinal: number } }
    expect(body.id).toBe(jobId)
    expect(body.objective).toBe('o')
    expect(body.run?.ordinal).toBe(2)
  })

  // 코디네이터는 자기가 받은 회차의 id 를 준다 — 그때도 읽고 싶은 값(한도·수렴 정책)은 계획의 것이다
  it('회차 id 를 줘도 그 계획을 내고, 지목한 회차를 싣는다', async () => {
    const { deps, jobId } = await twoRuns()
    const first = deps.getState().runs.find((x) => x.ordinal === 1)!
    const r = await call(deps, 'jobs-get', { id: first.id })
    expect(r.status).toBe(200)
    const body = r.body as { id: string; run?: { id: string; ordinal: number } }
    expect(body.id).toBe(jobId)
    expect(body.run?.id).toBe(first.id)
    expect(body.run?.ordinal).toBe(1)
  })

  it('없는 id 는 404 다', async () => {
    const { deps } = await twoRuns()
    expect((await call(deps, 'jobs-get', { id: 'nope' })).status).toBe(404)
  })
})

describe('projects / runs / questions — 공개 읽기 표면', () => {
  const withProject = (): OrchServerDeps & { state: OrchState } => {
    const { state, project } = ensureProject(emptyState(), { path: 'D:/work/proj', now: NOW })
    return { ...makeDeps(state), project } as OrchServerDeps & { state: OrchState; project: Project }
  }

  it('projects list 는 등록된 저장소를 낸다', async () => {
    const deps = withProject()
    const r = await call(deps, 'projects-list')
    expect(r.status).toBe(200)
    expect((r.body as Project[]).map((p) => p.name)).toEqual(['proj'])
  })

  it('projects get 은 id 로 하나를 낸다', async () => {
    const deps = withProject()
    const id = deps.getState().projects[0].id
    expect(((await call(deps, 'projects-get', { id })).body as Project).path).toBe('D:/work/proj')
    expect((await call(deps, 'projects-get', { id: 'nope' })).status).toBe(404)
    expect((await call(deps, 'projects-get')).status).toBe(400)
  })

  // **셸에서 치는 쪽은 id 를 모르고 자기가 선 폴더를 안다.** win32 은 대소문자를 가리지 않고,
  // 같은 저장소가 여러 철자로 들어온다 — 그래서 비교가 isSamePath 여야 한다.
  //
  // **철자는 이 플랫폼의 것으로 짓는다.** posix 에서 'd:\\work\\proj' 는 경로가 아니라 이름 하나이고
  // 'D:/work/proj' 는 상대 경로라, 둘은 처음부터 다른 폴더다. 여기서 재는 것은 "같은 폴더의 다른
  // 철자" 이지 win32 의 철자가 아니다 — posix 에서는 겹 구분자와 끝 구분자로 쓴다.
  it('projects find 는 경로로 찾고, 철자가 달라도 같은 것으로 본다', async () => {
    const win = process.platform === 'win32'
    const { state } = ensureProject(emptyState(), { path: win ? 'D:/work/proj' : '/work/proj', now: NOW })
    const deps = makeDeps(state)
    const r = await call(deps, 'projects-find', { path: win ? 'd:\\work\\proj' : '/work//proj/' })
    expect(r.status).toBe(200)
    expect((r.body as Project).name).toBe('proj')
    expect((await call(deps, 'projects-find', { path: win ? 'D:/other' : '/other' })).status).toBe(404)
    expect((await call(deps, 'projects-find')).status).toBe(400)
  })

  const twoRuns = async (): Promise<{ deps: OrchServerDeps & { state: OrchState }; jobId: string }> => {
    const deps = makeDeps()
    // **run-create 는 예약이 아닐 때 회차를 돌려준다** — 옛 이름이 그랬고 코디네이터가 그 id 로
    // 이어서 일한다. 계획의 id 는 상태에서 집는다.
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const jobId = deps.getState().jobs[0].id
    await call(deps, 'run-spawn', { run: jobId })
    return { deps, jobId }
  }

  // jobs list 가 계획을 내므로 회차를 볼 자리가 따로 있어야 한다 — 그 둘을 한 배열로 내던 것이
  // 옛 run-list 다(공개 CLI 설계 §5).
  it('runs list 는 회차를 번호순으로 낸다', async () => {
    const { deps, jobId } = await twoRuns()
    const r = await call(deps, 'runs-list')
    expect(r.status).toBe(200)
    expect((r.body as JobRun[]).map((x) => x.ordinal)).toEqual([1, 2])
    expect((r.body as JobRun[]).every((x) => x.jobId === jobId)).toBe(true)
  })

  it('runs list --job 은 그 계획의 회차만 낸다', async () => {
    const { deps } = await twoRuns()
    await call(deps, 'run-create', { objective: 'other', cwd: 'D:/p' })
    const otherId = deps.getState().jobs[1].id
    const r = await call(deps, 'runs-list', { job: otherId })
    expect((r.body as JobRun[]).map((x) => x.jobId)).toEqual([otherId])
  })

  it('runs get 은 id 로 회차 하나를 낸다', async () => {
    const { deps } = await twoRuns()
    const first = deps.getState().runs.find((x) => x.ordinal === 1)!
    expect(((await call(deps, 'runs-get', { id: first.id })).body as JobRun).id).toBe(first.id)
    expect((await call(deps, 'runs-get', { id: 'nope' })).status).toBe(404)
    expect((await call(deps, 'runs-get')).status).toBe(400)
  })

  // **상태는 저장된 칸이 아니다** — Job 에도 JobRun 에도 없고, 그것이 거느린 Task 에 있다.
  // 화면이 쓰는 함수를 그대로 쓴다 — 앱에서 보는 것과 셸에서 보는 것이 다르면 둘 중 하나는 거짓이다.
  it('jobs list 와 runs list 는 상태와 진행을 싣는다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const a = await call(deps, 'task-create', { run: runId, title: 'a', spec: 's', account: 'acc1' })
    await call(deps, 'task-create', { run: runId, title: 'b', spec: 's', account: 'acc1' })
    await call(deps, 'task-update', { id: (a.body as { id: string }).id, status: 'completed' })

    const jobs = (await call(deps, 'jobs-list')).body as Record<string, unknown>[]
    expect(jobs[0]).toMatchObject({ outcome: 'running', progress: { done: 1, total: 2 }, questionsOpen: 0 })
    const runs = (await call(deps, 'runs-list')).body as Record<string, unknown>[]
    expect(runs[0]).toMatchObject({ outcome: 'running', progress: { done: 1, total: 2 } })
  })

  // 그것만이 사람을 기다리는 수이다 — 나머지 상태와 달리 사람이 답해야 움직인다
  it('열린 질문을 그 회차의 것으로 센다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'acc1' })
    await call(deps, 'gate-create', { task: (t.body as { id: string }).id, question: 'q' })
    const jobs = (await call(deps, 'jobs-list')).body as Record<string, unknown>[]
    expect(jobs[0].questionsOpen).toBe(1)
    const runs = (await call(deps, 'runs-list')).body as Record<string, unknown>[]
    expect(runs[0].questionsOpen).toBe(1)
  })

  // 한 응답 안에서 계획의 숫자와 접어 실은 회차가 다른 것을 말하면 안 된다
  it('jobs get 은 접어 실은 그 회차의 숫자를 말한다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const jobId = deps.getState().jobs[0].id
    const first = deps.getState().runs[0].id
    await call(deps, 'task-create', { run: first, title: 'a', spec: 's', account: 'acc1' })
    await call(deps, 'run-spawn', { run: jobId })

    const r = await call(deps, 'jobs-get', { id: first })
    const body = r.body as { progress: { total: number }; run: { id: string; progress: { total: number } } }
    expect(body.run.id).toBe(first)
    expect(body.progress.total).toBe(1)
    expect(body.run.progress.total).toBe(1)
  })

  it('questions get 은 id 로 질문 하나를 낸다', async () => {
    const deps = makeDeps()
    const created = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    expect(created.status).toBe(200)
    const task = await call(deps, 'task-create', {
      run: runId,
      title: 't',
      spec: 's',
      account: 'acc1'
    })
    const taskId = (task.body as { id: string }).id
    const gate = await call(deps, 'gate-create', { task: taskId, question: '어느 쪽인가' })
    const gateId = (gate.body as { id: string }).id
    const r = await call(deps, 'questions-get', { id: gateId })
    expect(r.status).toBe(200)
    expect((r.body as { question: string }).question).toBe('어느 쪽인가')
    expect((await call(deps, 'questions-get', { id: 'nope' })).status).toBe(404)
    expect((await call(deps, 'questions-get')).status).toBe(400)
  })
})

describe('jobs wait / runs wait', () => {
  const seeded = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    jobId: string
    runId: string
    taskId: string
  }> => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const jobId = deps.getState().jobs[0].id
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'acc1' })
    return { deps, jobId, runId, taskId: (t.body as { id: string }).id }
  }

  it('일이 끝나면 completed 를 낸다', async () => {
    const { deps, runId, taskId } = await seeded()
    await call(deps, 'task-update', { id: taskId, status: 'completed' })
    const r = await call(deps, 'runs-wait', { id: runId, timeoutMs: 500 })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'completed', runId, progress: { done: 1, total: 1 } })
  })

  // 열린 질문은 Task 가 전부 terminal 이어도 먼저다 — 스크립트가 먼저 알아야 하는 사실이다
  it('열린 질문이 있으면 waiting 이고 그 id 를 싣는다', async () => {
    const { deps, runId, taskId } = await seeded()
    const g = await call(deps, 'gate-create', { task: taskId, question: 'q' })
    const r = await call(deps, 'runs-wait', { id: runId, timeoutMs: 500 })
    expect(r.body).toMatchObject({
      state: 'waiting',
      questionId: (g.body as { id: string }).id,
      taskId
    })
  })

  // 세워 둔 회차를 계속 기다리면 CI 가 한 시간을 조용히 매달린다.
  // 멈춤은 예약에만 있다 — 보통 Job 은 멈출 발화가 없고, 그 워커를 멈추는 것은 worker-stop 의 일이다.
  it('멈춰 둔 것도 끝이다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      schedule: { kind: 'daily', time: '09:00' }
    })
    const jobId = deps.getState().jobs[0].id
    await call(deps, 'run-spawn', { run: jobId })
    const runId = deps.getState().runs[0].id
    await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'acc1' })
    expect((await call(deps, 'run-pause', { run: jobId })).status).toBe(200)
    const r = await call(deps, 'runs-wait', { id: runId, timeoutMs: 500 })
    expect(r.body).toMatchObject({ state: 'paused' })
  })

  // **손으로는 만들 수 없는 갈래다.** `task-update` 는 회로 카운터를 0 으로 되돌리므로
  // (가이드 8절), 재시도가 소진된 failed 는 진짜 워커가 세 번 죽어야 나온다 — 그래서 상태를
  // 직접 세워 덤는다. 재시도가 남은 failed 는 아직 끝이 아니다 — 그것까지 함께 재는다.
  it('재시도가 소진된 실패만 failed 로 끝난다', async () => {
    const { deps, runId } = await seeded()
    const failWith = async (n: number): Promise<void> => {
      const cur = deps.getState()
      await deps.setState({
        ...cur,
        tasks: cur.tasks.map((t) =>
          t.runId === runId ? { ...t, status: 'failed' as const, consecutiveFailures: n } : t
        )
      })
    }
    await failWith(FAILURE_LIMIT - 1)
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 120 })).body).toMatchObject({
      state: 'timeout'
    })
    await failWith(FAILURE_LIMIT)
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 120 })).body).toMatchObject({
      state: 'failed',
      runId
    })
  })

  it('마감에 닿으면 timeout 이고, 어디까지 왔는지를 싣는다', async () => {
    const { deps, runId } = await seeded()
    const r = await call(deps, 'runs-wait', { id: runId, timeoutMs: 120 })
    expect(r.body).toMatchObject({ state: 'timeout', runId, progress: { done: 0, total: 1 } })
  })

  // `jobs run` 으로 돌리고 이어서 기다리는 것과 예약이 만든 회차를 잡는 것이 둘 다 되어야 한다
  it('jobs wait 은 매 번 최신 회차를 다시 고른다', async () => {
    const { deps, jobId, runId, taskId } = await seeded()
    await call(deps, 'task-update', { id: taskId, status: 'completed' })
    // 두 번째 회차를 만들면 그쪽이 최신이다 — 끝난 첫 회차를 들고 돌아오면 안 된다
    await call(deps, 'run-spawn', { run: jobId })
    const second = deps.getState().runs.find((r) => r.id !== runId)!
    const r = await call(deps, 'jobs-wait', { id: jobId, timeoutMs: 120 })
    expect(r.body).toMatchObject({ state: 'timeout', runId: second.id })
  })

  it('없는 id 는 404 이고, id 가 없으면 400 이다', async () => {
    const { deps } = await seeded()
    expect((await call(deps, 'runs-wait', { id: 'nope' })).status).toBe(404)
    expect((await call(deps, 'jobs-wait', { id: 'nope' })).status).toBe(404)
    expect((await call(deps, 'runs-wait')).status).toBe(400)
  })

  const waitingOnReset = async (resetsAt: string | undefined, resumed = false) => {
    const { deps, runId, taskId } = await seeded()
    const cur = deps.getState()
    await deps.setState({
      ...cur,
      tasks: cur.tasks.map((t) => (t.id === taskId ? { ...t, status: 'dispatched' as const } : t)),
      dispatches: [
        ...cur.dispatches,
        {
          id: 'dsp_w', taskId, provider: 'claude' as const, accountId: 'acc1', sessionId: 's1', cwd: 'D:/p', specPath: 'D:/p/s.md',
          startedAt: NOW, workerState: 'ready' as const, retained: false,
          resumes: [{ stoppedAt: NOW, reason: 'waiting' as const, fromAccountId: 'acc1', ...(resetsAt ? { resetsAt } : {}), ...(resumed ? { resumedAt: NOW, toAccountId: 'acc1' } : {}) }]
        }
      ]
    })
    return { deps, runId }
  }
  it('ends limited, naming the reset, when every open worker waits for one (Q3)', async () => {
    const { deps, runId } = await waitingOnReset('2026-09-25T15:00:00.000Z')
    const r = await call(deps, 'runs-wait', { id: runId, timeoutMs: 500 })
    expect(r.body).toMatchObject({ state: 'limited', runId, resetsAt: '2026-09-25T15:00:00.000Z' })
  })
  it('keeps waiting when the reset is unknown, or the stop already resumed', async () => {
    const unknown = await waitingOnReset(undefined)
    expect((await call(unknown.deps, 'runs-wait', { id: unknown.runId, timeoutMs: 120 })).body).toMatchObject({ state: 'timeout' })
    const resumed = await waitingOnReset('2026-09-25T15:00:00.000Z', true)
    expect((await call(resumed.deps, 'runs-wait', { id: resumed.runId, timeoutMs: 120 })).body).toMatchObject({ state: 'timeout' })
  })
  it('keeps waiting while another Task of the Run is ready to start', async () => {
    const { deps, runId } = await waitingOnReset('2026-09-25T15:00:00.000Z')
    await call(deps, 'task-create', { run: runId, title: 't2', spec: 's', account: 'acc1' })
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 120 })).body).toMatchObject({ state: 'timeout' })
  })
  // S6 limits D2: the coordinator's own wait counts. NOW here is 2026-08-04T00:00Z.
  const coordinatorStops = async (
    deps: OrchServerDeps & { state: OrchState },
    runId: string,
    resetsAt: string | undefined
  ): Promise<void> => {
    const cur = deps.getState()
    await deps.setState({
      ...cur,
      runs: cur.runs.map((r) =>
        r.id === runId
          ? { ...r, coordinatorSessionId: 'coord1', coordinatorStop: { since: NOW, ...(resetsAt ? { resetsAt } : {}) } }
          : r
      )
    })
  }
  it('ends limited when the coordinator waits for a reset and the Run has no worker (S6 limits D2)', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    await coordinatorStops(deps, runId, '2026-08-04T03:00:00.000Z')
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 500 })).body).toMatchObject({
      state: 'limited',
      runId,
      resetsAt: '2026-08-04T03:00:00.000Z'
    })
    const jobId = deps.getState().jobs[0].id
    expect((await call(deps, 'jobs-wait', { id: jobId, timeoutMs: 500 })).body).toMatchObject({ state: 'limited' })
  })
  it('keeps waiting on a coordinator stop with no known reset (a switch to another account)', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    await coordinatorStops(deps, runId, undefined)
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 120 })).body).toMatchObject({ state: 'timeout' })
  })
  it('with a coordinator and a worker both waiting, names the earliest reset', async () => {
    const workerFirst = await waitingOnReset('2026-08-04T02:00:00.000Z')
    await coordinatorStops(workerFirst.deps, workerFirst.runId, '2026-08-04T03:00:00.000Z')
    expect((await call(workerFirst.deps, 'runs-wait', { id: workerFirst.runId, timeoutMs: 500 })).body).toMatchObject({
      state: 'limited',
      resetsAt: '2026-08-04T02:00:00.000Z'
    })
    const coordinatorFirst = await waitingOnReset('2026-08-04T04:00:00.000Z')
    await coordinatorStops(coordinatorFirst.deps, coordinatorFirst.runId, '2026-08-04T03:00:00.000Z')
    expect((await call(coordinatorFirst.deps, 'runs-wait', { id: coordinatorFirst.runId, timeoutMs: 500 })).body).toMatchObject({
      state: 'limited',
      resetsAt: '2026-08-04T03:00:00.000Z'
    })
  })
  it('keeps waiting while a worker works, however long the coordinator waits', async () => {
    const working = await waitingOnReset('2026-08-04T02:00:00.000Z', true)
    await coordinatorStops(working.deps, working.runId, '2026-08-04T03:00:00.000Z')
    expect((await call(working.deps, 'runs-wait', { id: working.runId, timeoutMs: 120 })).body).toMatchObject({ state: 'timeout' })
  })
  // Only the stopped coordinator starts a ready Task of a Run the app does not drive: nothing moves.
  it('a ready Task does not hold off limited when only the coordinator starts it, and does when the app drives the Run', async () => {
    const { deps, runId, jobId } = await seeded()
    expect(deps.getState().tasks[0].status).toBe('ready')
    await coordinatorStops(deps, runId, '2026-08-04T03:00:00.000Z')
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 500 })).body).toMatchObject({
      state: 'limited',
      resetsAt: '2026-08-04T03:00:00.000Z'
    })
    const cur = deps.getState()
    await deps.setState({ ...cur, jobs: cur.jobs.map((j) => (j.id === jobId ? { ...j, autoDispatch: true } : j)) })
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 120 })).body).toMatchObject({ state: 'timeout' })
  })
  // A clear that never came must not end every wait at once, forever.
  it('ignores a coordinator stop whose reset is more than ten minutes past', async () => {
    const stale = await seeded()
    await coordinatorStops(stale.deps, stale.runId, '2026-08-03T23:49:00.000Z')
    expect((await call(stale.deps, 'runs-wait', { id: stale.runId, timeoutMs: 120 })).body).toMatchObject({ state: 'timeout' })
    const recent = await seeded()
    await coordinatorStops(recent.deps, recent.runId, '2026-08-03T23:55:00.000Z')
    expect((await call(recent.deps, 'runs-wait', { id: recent.runId, timeoutMs: 500 })).body).toMatchObject({ state: 'limited' })
  })
  // Final review I1: a finished Run keeps its coordinatorSessionId, so a coordinator that hits a limit
  // after its closing summary must not turn the Run's real outcome into `limited`.
  it('a finished Run ends with its outcome even while its coordinator waits for a reset', async () => {
    const { deps, runId, jobId, taskId } = await seeded()
    await call(deps, 'task-update', { id: taskId, status: 'completed' })
    await coordinatorStops(deps, runId, '2026-08-04T03:00:00.000Z')
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 500 })).body).toMatchObject({ state: 'completed', runId })
    expect((await call(deps, 'jobs-wait', { id: jobId, timeoutMs: 500 })).body).toMatchObject({ state: 'completed' })
  })
  it('an open question still comes first', async () => {
    const { deps, runId } = await waitingOnReset('2026-09-25T15:00:00.000Z')
    // createGate refuses a Task with an open Dispatch (state.ts, A58), so the question is on a second Task.
    const second = await call(deps, 'task-create', { run: runId, title: 't2', spec: 's', account: 'acc1' })
    await call(deps, 'gate-create', { task: (second.body as { id: string }).id, question: 'q' })
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 500 })).body).toMatchObject({ state: 'waiting' })
  })
})

describe('runs stop', () => {
  const withWorker = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    runId: string
    dispatchId: string
  }> => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'acc1' })
    const w = await call(deps, 'worker-start', {
      task: (t.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1'
    })
    return { deps, runId, dispatchId: (w.body as { dispatchId: string }).dispatchId }
  }

  // Dispatch 만 닫으면 빈 자리에 다음 ready Task 가 곧바로 뜬다 — 멈췄다고 말해 놓고 계속 돈다
  it('열린 워커를 닫고 회차를 세운다', async () => {
    const { deps, runId, dispatchId } = await withWorker()
    const r = await call(deps, 'runs-stop', { id: runId })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ runId, stopped: 1, paused: true })
    const after = deps.getState()
    expect(after.dispatches.find((d) => d.id === dispatchId)?.workerState).toBe('stopped')
    expect(after.runs.find((x) => x.id === runId)?.paused).toBe(true)
  })

  // 되돌릴 수 있는 것이 이 명령이 stop 인 이유다 — run-resume 이 같은 칸을 푼다
  it('멈춘 회차는 wait 에서 끝으로 나온다', async () => {
    const { deps, runId } = await withWorker()
    await call(deps, 'runs-stop', { id: runId })
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 120 })).body).toMatchObject({
      state: 'paused'
    })
  })

  // 사람이 "이 세션을 살려 두어라" 고 말한 것이다. worker-stop 과 run-delete 가 같은 거절을 한다
  it('붙잡아 둔 세션이 있으면 거절하고 푸는 법을 말한다', async () => {
    const { deps, runId, dispatchId } = await withWorker()
    await call(deps, 'worker-retain', { dispatch: dispatchId })
    const r = await call(deps, 'runs-stop', { id: runId })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('worker-retain')
    expect(deps.getState().runs.find((x) => x.id === runId)?.paused).toBeUndefined()
  })

  // Remote status design §7.9: stop-all on a Runtime ends everything a person confirmed, which is wider than a hold.
  // Nothing else clears a hold, so only the Host's own caller may say so
  it('the Host itself may stop over a hold: the hold is cleared, the worker is released and the run is paused', async () => {
    const { deps, runId, dispatchId } = await withWorker()
    await call(deps, 'worker-retain', { dispatch: dispatchId })
    const released: string[] = []
    const release = deps.releaseWorker
    deps.releaseWorker = async (a) => {
      // The hold is gone by the time the worker is released: a release skips a session that is still held
      released.push(`${a.dispatchId}:${String(deps.getState().dispatches.find((d) => d.id === a.dispatchId)?.retained)}`)
      return release(a)
    }
    const r = await call(deps, 'runs-stop', { id: runId, force: true }, HOST_CALLER)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ runId, stopped: 1, paused: true })
    expect(released).toEqual([`${dispatchId}:false`])
    expect(deps.getState().dispatches.find((d) => d.id === dispatchId)).toMatchObject({ retained: false, workerState: 'stopped', closedBy: 'stop' })
    expect(deps.getState().runs.find((x) => x.id === runId)?.paused).toBe(true)
  })

  it('force from anyone but the Host is not heard', async () => {
    for (const who of ['coordinator', APP_CALLER, '']) {
      const { deps, runId, dispatchId } = await withWorker()
      await call(deps, 'worker-retain', { dispatch: dispatchId })
      const r = await call(deps, 'runs-stop', { id: runId, force: true }, who)
      expect(r.status, who).toBe(409)
      expect(JSON.stringify(r.body)).toContain('worker-retain')
      expect(deps.getState().dispatches.find((d) => d.id === dispatchId)?.retained).toBe(true)
    }
  })

  it('the Host without force is refused as anyone is', async () => {
    const { deps, runId, dispatchId } = await withWorker()
    await call(deps, 'worker-retain', { dispatch: dispatchId })
    expect((await call(deps, 'runs-stop', { id: runId }, HOST_CALLER)).status).toBe(409)
    expect(deps.getState().dispatches.find((d) => d.id === dispatchId)?.retained).toBe(true)
  })

  // **되돌릴 수 있다는 것이 stop 이라는 이름의 근거다.** 푸는 길이 없으면 그 이름이 거짓이 된다 —
  // 기존 run-resume 은 예약(계획)의 것만 걷고 예약이 아닌 Job 을 거절한다.
  it('runs resume 이 그것을 푸는 유일한 길이다', async () => {
    const { deps, runId } = await withWorker()
    await call(deps, 'runs-stop', { id: runId })
    // 예약이 아니므로 계획 쪽 명령은 이것을 풀지 못한다
    const jobId = deps.getState().runs.find((r) => r.id === runId)!.jobId
    expect((await call(deps, 'run-resume', { run: jobId })).status).toBe(400)
    expect(deps.getState().runs.find((r) => r.id === runId)?.paused).toBe(true)

    expect((await call(deps, 'runs-resume', { id: runId })).status).toBe(200)
    expect(deps.getState().runs.find((r) => r.id === runId)?.paused).toBeUndefined()
    expect((await call(deps, 'runs-wait', { id: runId, timeoutMs: 120 })).body).toMatchObject({
      state: 'timeout'
    })
  })

  it('세우지 않은 것을 풀어도 말이 없다', async () => {
    const { deps, runId } = await withWorker()
    expect((await call(deps, 'runs-resume', { id: runId })).status).toBe(200)
    // 순수 층의 `unknown …` 은 commit 이 404 로 가른다 — 없는 id 와 잘못된 인자는 다른 일이다
    expect((await call(deps, 'runs-resume', { id: 'nope' })).status).toBe(404)
    expect((await call(deps, 'runs-resume')).status).toBe(400)
  })

  // 반복문이 띄운 워커를 멈춘 회차. Task 를 Job 의 계획에 넣으면 회차마다 사본이 생기므로, 회차에 바로 넣는다.
  const withLoopWorker = async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true })
    const jobId = deps.getState().jobs[0].id
    await call(deps, 'run-start', { run: jobId })
    const runId = deps.getState().runs.find((r) => r.jobId === jobId)!.id
    const t = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (t.body as { id: string }).id
    await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    expect((await call(deps, 'runs-stop', { id: runId })).status).toBe(200)
    return { deps, jobId, runId, taskId }
  }

  // Remote PoC 2026-12-20: a Run the loop places sat `running` after `runs resume` with its stopped Task
  // `dispatched` and no worker, for ever. Only a coordinator retries a closed Dispatch (`startable`), and
  // such a Run has none, so `jobs run` took it for idle and made a second Run beside it.
  it('runs resume puts the Task a stop left back to ready on a Run the loop places', async () => {
    const { deps, jobId, runId, taskId } = await withLoopWorker()
    expect(deps.getState().tasks.find((t) => t.id === taskId)?.status).toBe('dispatched')
    expect((await call(deps, 'runs-resume', { id: runId })).status).toBe(200)
    expect(deps.getState().tasks.find((t) => t.id === taskId)?.status).toBe('ready')
    // The loop can place it again, so the Run is still going and a second Run is refused
    expect((await call(deps, 'jobs-run', { id: jobId })).status).toBe(409)
    expect(deps.getState().runs.filter((r) => r.jobId === jobId)).toHaveLength(1)
  })

  // A coordinator retries a closed Dispatch itself (`worker-start --retry-of`), with the attempt it retries;
  // the Run its session drives keeps the Task as the stop left it.
  it('runs resume leaves the stopped Task of a Run its session drives to that session', async () => {
    const { deps, runId } = await withWorker()
    const taskId = deps.getState().tasks.find((t) => t.runId === runId)!.id
    await call(deps, 'runs-stop', { id: runId })
    expect((await call(deps, 'runs-resume', { id: runId })).status).toBe(200)
    expect(deps.getState().tasks.find((t) => t.id === taskId)?.status).toBe('dispatched')
  })

  // A Task that finished before the stop, or one whose attempt ended another way, is not the stop's to undo.
  it('runs resume readies only Tasks whose latest attempt the stop closed', async () => {
    const { deps, runId, taskId } = await withLoopWorker()
    const other = await call(deps, 'task-create', { account: 'acc1', runId, title: 'u', spec: 's' })
    const otherId = (other.body as { id: string }).id
    await call(deps, 'task-update', { id: otherId, status: 'completed' })
    expect((await call(deps, 'runs-resume', { id: runId })).status).toBe(200)
    expect(deps.getState().tasks.find((t) => t.id === taskId)?.status).toBe('ready')
    expect(deps.getState().tasks.find((t) => t.id === otherId)?.status).toBe('completed')
  })

  // The same view `runs get` answers with, derived fields included, so a caller needs no second read.
  it('runs resume answers with the Run as runs get shows it', async () => {
    const { deps, runId } = await withWorker()
    await call(deps, 'runs-stop', { id: runId })
    const resumed = await call(deps, 'runs-resume', { id: runId })
    expect(resumed.status).toBe(200)
    const got = await call(deps, 'runs-get', { id: runId })
    expect(resumed.body).toEqual(got.body)
    expect(resumed.body).toHaveProperty('outcome')
    expect((resumed.body as { paused?: boolean }).paused).toBeUndefined()
  })

  it('열린 워커가 없어도 세운다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const r = await call(deps, 'runs-stop', { id: runId })
    expect(r.body).toMatchObject({ runId, stopped: 0, paused: true })
  })

  // e2e 2026-10-01: a stop on a Run that had converged turned its outcome into `paused`.
  it('refuses a Run that has already finished, and changes nothing', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'acc1' })
    await call(deps, 'task-update', { id: (t.body as { id: string }).id, status: 'completed' })
    const before = deps.getState()
    const r = await call(deps, 'runs-stop', { id: runId })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain(`run ${runId} is not running: it has completed`)
    // 2026-10-02: an MCP client has no `run-coordinator-stop`, so the refusal says what happens on its own.
    const error = (r.body as { error: string }).error
    expect(error).toContain('end on their own 10 minutes after')
    expect(error).toContain(`to end the coordinator now: astera run-coordinator-stop --run ${runId}`)
    expect(r.body).toMatchObject({ runId })
    expect(deps.getState()).toEqual(before)
    expect((await call(deps, 'runs-get', { id: runId })).body).toMatchObject({ outcome: 'completed' })
  })

  it('없는 회차는 404, id 가 없으면 400 이다', async () => {
    const deps = makeDeps()
    expect((await call(deps, 'runs-stop', { id: 'nope' })).status).toBe(404)
    expect((await call(deps, 'runs-stop')).status).toBe(400)
  })
})

describe('jobs run / questions answer', () => {
  // 새 이름이지 새 동작이 아니다 — 사이드바의 '실행' 과 다시 돌리기를 한 명령으로 묶는다
  it('무장하지 않은 계획은 첫 회차를 만들며 시작한다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true })
    const jobId = deps.getState().jobs[0].id
    expect(deps.getState().jobs[0].pendingStart).toBe(true)
    expect(deps.getState().runs.length).toBe(0)
    const r = await call(deps, 'jobs-run', { id: jobId })
    expect(r.status).toBe(200)
    expect(deps.getState().jobs[0].pendingStart).toBeUndefined()
    expect(deps.getState().runs.length).toBe(1)
    // **돌려주는 것은 언제나 회차다.** 실제로 계획 id 를 받아 `task-create --run` 에 넘겼더니
    // Task 가 회차가 아니라 계획에 붙어 이번 회차에서는 아무 일도 하지 않았다.
    expect((r.body as { id: string }).id).toBe(deps.getState().runs[0].id)
    expect((r.body as { ordinal: number }).ordinal).toBe(1)
  })

  it('끝난 계획을 다시 돌리면 회차가 하나 늘어난다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const jobId = deps.getState().jobs[0].id
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'acc1' })
    await call(deps, 'task-update', { id: (t.body as { id: string }).id, status: 'completed' })
    const again = await call(deps, 'jobs-run', { id: jobId })
    expect(again.status).toBe(200)
    expect(deps.getState().runs.filter((r) => r.jobId === jobId).length).toBe(2)
    expect((again.body as { ordinal: number }).ordinal).toBe(2)
  })

  // Task 15 (carry 4, R18, N7). **계정은 하나, 'accA' 뿐** — 두 테스트가 함께 쓴다.
  const coordJobDeps = (): OrchServerDeps & {
    state: OrchState
    startCoordinator: ReturnType<typeof vi.fn>
  } => {
    const startCoordinator = vi.fn(async (a: { runId: string; brief: string }) => ({
      sessionId: `coord-${a.runId}`
    }))
    return Object.assign(makeDeps(), {
      listAccounts: () => [{ id: 'accA', label: 'A', provider: 'claude' as const }],
      makeRunWorktree: async (a: { repoPath: string; name: string }) => `D:/wt/${a.name}`,
      startCoordinator
    }) as never
  }
  // Task 가 없는 회차는 outcomeOf 가 'running' 으로 읽는다(view.ts) — 하나 만들어 곧바로
  // 끝내야 다음 `jobs run` 이 "이미 도는 중" 을 답하지 않는다.
  const finishRun = async (deps: OrchServerDeps, runId: string): Promise<void> => {
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'accA' })
    await call(deps, 'task-update', { id: (t.body as { id: string }).id, status: 'completed' })
  }

  it('코디네이터 계정이 있는 계획의 두 번째 jobs run 도 새 회차에 코디네이터를 띄운다 (carry 4)', async () => {
    const deps = coordJobDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAccount: 'accA' })
    const jobId = deps.getState().jobs[0].id
    const first = await call(deps, 'jobs-run', { id: jobId })
    expect(first.status).toBe(200)
    const firstRunId = (first.body as { id: string }).id
    await finishRun(deps, firstRunId)
    const second = await call(deps, 'jobs-run', { id: jobId })
    expect(second.status).toBe(200)
    const secondRunId = (second.body as { id: string }).id
    expect(secondRunId).not.toBe(firstRunId)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(2)
    expect(deps.startCoordinator.mock.calls[1][0]).toMatchObject({ runId: secondRunId })
    expect(deps.getState().runs.find((r) => r.id === secondRunId)?.coordinatorSessionId).toBe(
      `coord-${secondRunId}`
    )
  })

  // N7.
  it('뒤 회차의 코디네이터가 못 뜨면 그 회차는 그대로 남고, 오류가 재시도 명령을 말한다', async () => {
    const deps = coordJobDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAccount: 'accA' })
    const jobId = deps.getState().jobs[0].id
    const first = await call(deps, 'jobs-run', { id: jobId })
    const firstRunId = (first.body as { id: string }).id
    await finishRun(deps, firstRunId)

    deps.startCoordinator.mockRejectedValueOnce(new Error('spawn refused'))
    const r = await call(deps, 'jobs-run', { id: jobId })
    expect(r.status).toBe(400)
    const runs = deps.getState().runs.filter((x) => x.jobId === jobId)
    expect(runs).toHaveLength(2)
    expect(runs[1].coordinatorSessionId).toBeUndefined()
    // The Run's own id (U1): `run-start` takes it as that Run's ▶, and a scheduled Job's id would only
    // release its gate.
    expect((r.body as { error: string }).error).toContain(`astera run-start --run ${runs[1].id}`)
    // M6 (final review): one instruction. The reason given is the true one (final review I3): a run
    // whose coordinator failed does not count as running, so `jobs run` again is not refused, and it
    // would start another run beside this one.
    expect((r.body as { error: string }).error).toContain('`jobs run` again would start another run beside this one')
    expect((r.body as { error: string }).error).not.toMatch(/refused while/)
    expect(r.body).toMatchObject({ jobId, runId: runs[1].id })
    const beside = await call(deps, 'jobs-run', { id: jobId })
    expect(beside.status).toBe(200)
    expect(deps.getState().runs.filter((x) => x.jobId === jobId)).toHaveLength(3)

    // 그 오류가 말하는 재시도가 실제로 이 회차를 다시 겨눈다
    const again = await call(deps, 'run-start', { run: runs[1].id })
    expect(again.status).toBe(200)
    expect(deps.getState().runs.find((x) => x.id === runs[1].id)?.coordinatorSessionId).toBeDefined()
  })

  // "지금 돌려라" 는 한 회차를 지금 만들라는 말이지 "이 예약을 켜라" 가 아니다
  it('예약은 무장을 건드리지 않고 한 회차만 만든다', async () => {
    const deps = makeDeps()
    // `--auto` 가 무장 게이트를 세운다(pendingStart) — 그것이 그대로 남는지를 보는 테스트다
    await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      schedule: { kind: 'daily', time: '09:00' }
    })
    const jobId = deps.getState().jobs[0].id
    expect(deps.getState().jobs[0].pendingStart).toBe(true)
    const r = await call(deps, 'jobs-run', { id: jobId })
    expect(r.status).toBe(200)
    expect((r.body as { ordinal: number }).ordinal).toBe(1)
    expect(deps.getState().jobs[0].pendingStart).toBe(true)
  })

  // 한 계획에 두 회차가 동시에 도는 것을 손이 미끄러져 만들지 않게 한다. **무언가가 그 회차를 움직이고
  // 있어야 도는 것이다**(fix round 1, C1): 여기서는 워커 하나가 그 Task 에서 일하는 중이다.
  it('돌고 있는 것은 거절하고 무엇이 도는지 말한다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const jobId = deps.getState().jobs[0].id
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'acc1' })
    await call(deps, 'worker-start', { task: (t.body as { id: string }).id, agent: 'codex', account: 'acc1', worktree: 'current' })
    const r = await call(deps, 'jobs-run', { id: jobId })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain(runId)
  })

  // Task 1 review Minor 3: `limited` ends `runs wait`, but the Run still runs. It resumes by itself at
  // the reset, so a cron `jobs run` in between must not start a second Run beside it.
  it('a Run limited by its coordinator or its workers still counts as running', async () => {
    const byCoordinator = makeDeps()
    await call(byCoordinator, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const jobId = byCoordinator.getState().jobs[0].id
    const runId = byCoordinator.getState().runs[0].id
    const cur = byCoordinator.getState()
    await byCoordinator.setState({
      ...cur,
      runs: cur.runs.map((r) => ({ ...r, coordinatorSessionId: 'coord1', coordinatorStop: { since: NOW, resetsAt: '2026-08-04T03:00:00.000Z' } }))
    })
    expect((await call(byCoordinator, 'runs-wait', { id: runId, timeoutMs: 500 })).body).toMatchObject({ state: 'limited' })
    const r = await call(byCoordinator, 'jobs-run', { id: jobId })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain(runId)
    expect(byCoordinator.getState().runs).toHaveLength(1)
    // A fire asks the same question (run-spawn --unless-running, the user's ruling of 2026-09-25).
    const skipped = await call(byCoordinator, 'run-spawn', { run: jobId, unlessRunning: true })
    expect(skipped.status).toBe(409)
    expect(skipped.body).toMatchObject({ jobId, running: runId })
    expect(byCoordinator.getState().runs).toHaveLength(1)

    const byWorkers = makeDeps()
    await call(byWorkers, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const wJob = byWorkers.getState().jobs[0].id
    const wRun = byWorkers.getState().runs[0].id
    const t = await call(byWorkers, 'task-create', { run: wRun, title: 't', spec: 's', account: 'acc1' })
    const taskId = (t.body as { id: string }).id
    const w = byWorkers.getState()
    await byWorkers.setState({
      ...w,
      tasks: w.tasks.map((x) => (x.id === taskId ? { ...x, status: 'dispatched' as const } : x)),
      dispatches: [
        ...w.dispatches,
        {
          id: 'dsp_w', taskId, provider: 'claude' as const, accountId: 'acc1', sessionId: 's1', cwd: 'D:/p', specPath: 'D:/p/s.md',
          startedAt: NOW, workerState: 'ready' as const, retained: false,
          resumes: [{ stoppedAt: NOW, reason: 'waiting' as const, fromAccountId: 'acc1', resetsAt: '2026-08-04T03:00:00.000Z' }]
        }
      ]
    })
    expect((await call(byWorkers, 'runs-wait', { id: wRun, timeoutMs: 500 })).body).toMatchObject({ state: 'limited' })
    expect((await call(byWorkers, 'jobs-run', { id: wJob })).status).toBe(409)
    expect((await call(byWorkers, 'run-spawn', { run: wJob, unlessRunning: true })).status).toBe(409)
    expect(byWorkers.getState().runs).toHaveLength(1)
    // Without the flag run-spawn makes the run as before (jobs run's own later-run path checks first).
    expect((await call(byWorkers, 'run-spawn', { run: wJob })).status).toBe(200)
  })

  // Final review I1: once every Task is terminal the Run is over, whatever its coordinator waits for.
  it('a finished Run whose coordinator waits for a reset does not block the next run', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const jobId = deps.getState().jobs[0].id
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'acc1' })
    await call(deps, 'task-update', { id: (t.body as { id: string }).id, status: 'completed' })
    const cur = deps.getState()
    await deps.setState({
      ...cur,
      runs: cur.runs.map((r) => ({ ...r, coordinatorSessionId: 'coord1', coordinatorStop: { since: NOW, resetsAt: '2026-08-04T03:00:00.000Z' } }))
    })
    const r = await call(deps, 'jobs-run', { id: jobId })
    expect(r.status).toBe(200)
    expect(deps.getState().runs).toHaveLength(2)
  })

  it('없는 계획은 404, id 가 없으면 400 이다', async () => {
    const deps = makeDeps()
    expect((await call(deps, 'jobs-run', { id: 'nope' })).status).toBe(404)
    expect((await call(deps, 'jobs-run')).status).toBe(400)
  })

  it('questions answer 는 gate-resolve 와 같은 일을 한다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'acc1' })
    const g = await call(deps, 'gate-create', {
      task: (t.body as { id: string }).id,
      question: 'q'
    })
    const gateId = (g.body as { id: string }).id
    const r = await call(deps, 'questions-answer', { id: gateId, answer: 'A 로' })
    expect(r.status).toBe(200)
    expect((r.body as { status: string; resolution: string }).status).toBe('resolved')
    expect((r.body as { resolution: string }).resolution).toBe('A 로')
  })

  it('답이 없으면 거절한다', async () => {
    expect((await call(makeDeps(), 'questions-answer', { id: 'gat_x' })).status).toBe(400)
  })
})

/**
 * 공개 쓰기 표면 phase C — `jobs create`, `tasks add`, `accounts list`.
 *
 * 셸이 부르는 모양이다: 세션 id 가 비어 있고 워커가 아니다(run.ts 의 ASTERA_SESSION ?? '').
 */
describe('jobs create / tasks add / accounts list', () => {
  const shell = (
    deps: OrchServerDeps,
    cmd: string,
    args: Record<string, unknown> = {}
  ): Promise<{ status: number; body: unknown }> => call(deps, cmd, args, '')

  const jobOf = async (deps: ReturnType<typeof makeDeps>): Promise<string> => {
    const r = await shell(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p' })
    return (r.body as { id: string }).id
  }

  // **언제나 계획부터다.** auto 없는 run-create 는 Task 가 하나도 없는 회차를 곧바로 돌린다 —
  // 셸에서 치는 사람이 원하는 일이 아니다. 사이드바의 '새 작업' 이 보내는 것과 같은 모양이다.
  it('jobs create 는 회차 없이 계획을 만들고 그 계획을 돌려준다', async () => {
    const deps = makeDeps()
    const r = await shell(deps, 'jobs-create', { objective: '무언가', cwd: 'D:/p', concurrency: 2 })
    expect(r.status).toBe(200)
    expect(deps.getState().jobs).toHaveLength(1)
    expect(deps.getState().runs).toHaveLength(0)
    const job = deps.getState().jobs[0]
    expect(job).toMatchObject({ pendingStart: true, autoDispatch: true, concurrency: 2 })
    // 계획이다, 회차가 아니라 — 그리고 jobs get 처럼 파생값을 싣는다
    expect(r.body).toMatchObject({ id: job.id, objective: '무언가', pendingStart: true })
    expect(r.body).toHaveProperty('outcome')
    expect(r.body).toHaveProperty('progress')
    expect(r.body).toHaveProperty('questionsOpen', 0)
    expect(r.body).not.toHaveProperty('ordinal')
  })

  it('jobs create 는 run-create 의 검증을 그대로 쓴다', async () => {
    const deps = makeDeps()
    expect((await shell(deps, 'jobs-create', { cwd: 'D:/p' })).status).toBe(400)
    expect(
      (await shell(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', coordinatorAccount: 'nope' })).status
    ).toBe(404)
    expect(
      (await shell(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', maxFixAttempts: '2' })).status
    ).toBe(400)
    const ok = await shell(deps, 'jobs-create', {
      objective: 'o',
      cwd: 'D:/p',
      coordinatorAccount: 'acc1',
      convergence: true,
      maxFixAttempts: '2'
    })
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ coordinatorAccountId: 'acc1', convergence: { maxFixAttempts: 2 } })
    expect(deps.getState().runs).toHaveLength(0)
  })

  it('tasks add --job 은 정의 Task 를 만든다', async () => {
    const deps = makeDeps()
    const jobId = await jobOf(deps)
    const r = await shell(deps, 'tasks-add', { job: jobId, spec: 's', account: 'acc1' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ jobId, title: 's' })
    expect(r.body).not.toHaveProperty('runId')
  })

  it('tasks add --run 은 그 회차에 붙인다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const r = await shell(deps, 'tasks-add', { run: runId, spec: 's', account: 'acc1', review: true })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ runId, reviewRequested: true })
    expect(r.body).not.toHaveProperty('jobId')
  })

  // **최신 회차로 기본값을 두지 않는다** — task-create 의 기본값은 남의 회차에 떨어질 수 있다.
  it('--job 과 --run 은 정확히 하나다', async () => {
    const deps = makeDeps()
    const jobId = await jobOf(deps)
    await call(deps, 'run-create', { objective: 'o2', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const neither = await shell(deps, 'tasks-add', { spec: 's', account: 'acc1' })
    expect(neither.status).toBe(400)
    const both = await shell(deps, 'tasks-add', { job: jobId, run: runId, spec: 's', account: 'acc1' })
    expect(both.status).toBe(400)
    expect(deps.getState().tasks).toHaveLength(0)
  })

  // **친 플래그로 센다, 값으로가 아니라.** `--job --run r1` 은 `job: true` 로 오는데 값으로 세면
  // `--run` 하나만 준 것이 되어 부른 사람이 적은 `--job` 이 조용히 사라진다.
  it('값 없이 친 --job·--run 도 친 것이다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const both = await shell(deps, 'tasks-add', { job: true, run: runId, spec: 's', account: 'acc1' })
    expect(both.status).toBe(400)
    const empty = await shell(deps, 'tasks-add', { job: '', spec: 's', account: 'acc1' })
    expect(empty.status).toBe(400)
    expect(JSON.stringify(empty.body)).toContain('--job needs a value')
    const bare = await shell(deps, 'tasks-add', { run: true, spec: 's', account: 'acc1' })
    expect(bare.status).toBe(400)
    expect(JSON.stringify(bare.body)).toContain('--run needs a value')
    expect(deps.getState().tasks).toHaveLength(0)
  })

  // **다른 종류의 id 는 그 플래그의 종류로 없는 것이다** — 조용히 다른 일을 하지 않는다.
  it('--job 에 회차 id, --run 에 계획 id 는 404 다', async () => {
    const deps = makeDeps()
    const jobId = await jobOf(deps)
    await call(deps, 'run-create', { objective: 'o2', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const wrongJob = await shell(deps, 'tasks-add', { job: runId, spec: 's', account: 'acc1' })
    expect(wrongJob.status).toBe(404)
    expect(JSON.stringify(wrongJob.body)).toContain(`unknown job: ${runId}`)
    const wrongRun = await shell(deps, 'tasks-add', { run: jobId, spec: 's', account: 'acc1' })
    expect(wrongRun.status).toBe(404)
    expect(JSON.stringify(wrongRun.body)).toContain(`unknown run: ${jobId}`)
    expect(deps.getState().tasks).toHaveLength(0)
  })

  // `--run-id` 는 task-create 가 받는 옛 철자다. 그것이 `--job` 을 이기면 정확히 하나의 규칙이 샌다.
  it('--run-id 가 --job 을 넘어 회차로 새지 않는다', async () => {
    const deps = makeDeps()
    const jobId = await jobOf(deps)
    await call(deps, 'run-create', { objective: 'o2', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const r = await shell(deps, 'tasks-add', { job: jobId, runId, spec: 's', account: 'acc1' })
    expect(r.status).toBe(400)
    expect(deps.getState().tasks).toHaveLength(0)
  })

  it('없는 계정·deps·parent 는 404, 없는 spec·account 는 400 이다', async () => {
    const deps = makeDeps()
    const jobId = await jobOf(deps)
    expect((await shell(deps, 'tasks-add', { job: jobId, spec: 's', account: 'nope' })).status).toBe(404)
    expect(
      (await shell(deps, 'tasks-add', { job: jobId, spec: 's', account: 'acc1', deps: ['tsk_x'] })).status
    ).toBe(404)
    expect(
      (await shell(deps, 'tasks-add', { job: jobId, spec: 's', account: 'acc1', parent: 'tsk_x' })).status
    ).toBe(404)
    expect((await shell(deps, 'tasks-add', { job: jobId, account: 'acc1' })).status).toBe(400)
    expect((await shell(deps, 'tasks-add', { job: jobId, spec: 's' })).status).toBe(400)
  })

  // phase D: 검사 구성 id 는 `run-configs list --job` 이 준다. 그 목록은 계획의 폴더의 것이다 —
  // 코디네이터용 `run-configs` 처럼 "가장 최근 회차" 의 것이 아니다.
  const withConfigs = (): { deps: ReturnType<typeof makeDeps>; asked: string[] } => {
    const asked: string[] = []
    const deps = makeDeps()
    deps.listRunConfigs = async (p) => {
      asked.push(p)
      return p === 'D:/p'
        ? [
            { id: 'cfg1', name: 'test', type: 'npm' },
            { id: 'cfg2', name: 'lint', type: 'npm' }
          ]
        : [{ id: 'other', name: 'other', type: 'npm' }]
    }
    return { deps, asked }
  }

  it('run-configs list --job 은 그 계획의 폴더의 구성이다, 가장 최근 회차의 것이 아니라', async () => {
    const { deps, asked } = withConfigs()
    const jobId = await jobOf(deps)
    await call(deps, 'run-create', { objective: 'later', cwd: 'D:/q' }) // 더 최근 회차, 다른 폴더
    const r = await shell(deps, 'run-configs-list', { job: jobId })
    expect(r.status).toBe(200)
    expect(r.body).toEqual([
      { id: 'cfg1', name: 'test', type: 'npm' },
      { id: 'cfg2', name: 'lint', type: 'npm' }
    ])
    expect(asked).toEqual(['D:/p'])
  })

  it('run-configs list 는 없는 계획에 404, --job 이 없으면 400 이다', async () => {
    const { deps, asked } = withConfigs()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const missing = await shell(deps, 'run-configs-list', { job: 'job_nope' })
    expect(missing.status).toBe(404)
    expect(JSON.stringify(missing.body)).toContain('unknown job: job_nope')
    // 회차 id 는 계획 id 가 아니다 — tasks add 의 --job 과 같은 규칙이다
    expect((await shell(deps, 'run-configs-list', { job: runId })).status).toBe(404)
    expect((await shell(deps, 'run-configs-list', {})).status).toBe(400)
    expect((await shell(deps, 'run-configs-list', { job: true })).status).toBe(400)
    expect(asked).toEqual([])
  })

  it('tasks add --validate 는 그 계획의 구성 id 를 받아 Task 에 싣는다 — --job 과 --run 둘 다', async () => {
    const { deps, asked } = withConfigs()
    const jobId = await jobOf(deps)
    const byJob = await shell(deps, 'tasks-add', { job: jobId, spec: 's', account: 'acc1', validate: 'cfg1,cfg2' })
    expect(byJob.status).toBe(200)
    expect(byJob.body).toMatchObject({ jobId, validateConfigIds: ['cfg1', 'cfg2'] })
    const ran = await shell(deps, 'jobs-run', { id: jobId })
    const runId = (ran.body as { id: string }).id
    const byRun = await shell(deps, 'tasks-add', { run: runId, spec: 's2', account: 'acc1', validate: 'cfg2' })
    expect(byRun.status).toBe(200)
    expect(byRun.body).toMatchObject({ runId, validateConfigIds: ['cfg2'] })
    expect(asked).toEqual(['D:/p', 'D:/p'])
  })

  it('tasks add --validate 에 없는 구성 id 는 404 이고 계획 id 를 싣는다 — Task 는 생기지 않는다', async () => {
    const { deps } = withConfigs()
    const jobId = await jobOf(deps)
    const r = await shell(deps, 'tasks-add', { job: jobId, spec: 's', account: 'acc1', validate: 'cfg1,other' })
    expect(r.status).toBe(404)
    expect(JSON.stringify(r.body)).toContain('unknown run configuration: other')
    // nextSteps 의 `run-configs list --job <jobId>` 를 채우는 값이다(cliOutput)
    expect(r.body).toMatchObject({ jobId })
    expect(deps.getState().tasks).toHaveLength(0)
    // 빈 칸은 task-create 와 같은 400 이다 — 목록을 묻기 전에
    const empty = await shell(deps, 'tasks-add', { job: jobId, spec: 's', account: 'acc1', validate: 'cfg1,,cfg2' })
    expect(empty.status).toBe(400)
    expect((await shell(deps, 'tasks-add', { job: jobId, spec: 's', account: 'acc1', validate: true })).status).toBe(400)
    expect(deps.getState().tasks).toHaveLength(0)
  })

  // 정의 Task 는 jobs run 이 회차로 베낀다 — deps 도 새 id 로 다시 이어진다(startJobRun).
  it('tasks add --job 두 개 뒤의 jobs run 은 둘을 회차로 베낀다', async () => {
    const deps = makeDeps()
    const jobId = await jobOf(deps)
    const a = await shell(deps, 'tasks-add', { job: jobId, spec: 'first', account: 'acc1' })
    const aId = (a.body as { id: string }).id
    const b = await shell(deps, 'tasks-add', { job: jobId, spec: 'second', account: 'acc1', deps: [aId] })
    expect(b.status).toBe(200)
    expect(deps.getState().runs).toHaveLength(0)
    const ran = await shell(deps, 'jobs-run', { id: jobId })
    expect(ran.status).toBe(200)
    const runId = (ran.body as { id: string }).id
    const copies = deps.getState().tasks.filter((t) => t.runId === runId)
    expect(copies.map((t) => t.spec).sort()).toEqual(['first', 'second'])
    const first = copies.find((t) => t.spec === 'first')!
    const second = copies.find((t) => t.spec === 'second')!
    expect(second.deps).toEqual([first.id])
  })

  it('accounts list 는 accounts 와 같은 목록이고 --agent 로 거른다', async () => {
    const seen: (string | undefined)[] = []
    const deps = {
      ...makeDeps(),
      listAccounts: (p?: string) => {
        seen.push(p)
        return [{ id: 'acc1', label: '계정1', provider: 'codex' as const }]
      }
    }
    const r = await shell(deps, 'accounts-list', {})
    expect(r.status).toBe(200)
    expect(r.body).toEqual([{ id: 'acc1', label: '계정1', provider: 'codex' }])
    await shell(deps, 'accounts-list', { agent: 'claude' })
    expect(seen).toEqual([undefined, 'claude'])
  })

  /** Accounts whose `default` marks are given only when the caller asks for them (`withDefault`). */
  const withDefaults = (rows: Array<{ id: string; provider: 'claude' | 'codex'; default?: true }>) => {
    const asked: Array<{ provider?: string; withDefault?: boolean }> = []
    return {
      asked,
      listAccounts: (provider?: 'claude' | 'codex', opts?: { withDefault?: boolean }) => {
        asked.push({ provider, withDefault: opts?.withDefault })
        return rows
          .filter((a) => provider === undefined || a.provider === provider)
          .map(({ default: d, ...a }) => ({ ...a, label: a.id, ...(opts?.withDefault && d ? { default: d } : {}) }))
      }
    }
  }

  it('accounts list marks each provider\'s default account', async () => {
    const accounts = withDefaults([
      { id: 'cl1', provider: 'claude', default: true },
      { id: 'cl2', provider: 'claude' },
      { id: 'cx1', provider: 'codex', default: true }
    ])
    const r = await shell({ ...makeDeps(), listAccounts: accounts.listAccounts }, 'accounts-list', {})
    expect(r.body).toEqual([
      { id: 'cl1', label: 'cl1', provider: 'claude', default: true },
      { id: 'cl2', label: 'cl2', provider: 'claude' },
      { id: 'cx1', label: 'cx1', provider: 'codex', default: true }
    ])
  })

  it('jobs create --coordinator-provider takes that provider\'s default account', async () => {
    const accounts = withDefaults([
      { id: 'cl1', provider: 'claude' },
      { id: 'cl2', provider: 'claude', default: true },
      { id: 'cx1', provider: 'codex', default: true }
    ])
    const deps = { ...makeDeps(), listAccounts: accounts.listAccounts }
    const r = await shell(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', coordinatorProvider: 'claude' })
    expect(r.status).toBe(200)
    expect((r.body as { coordinatorAccountId?: string }).coordinatorAccountId).toBe('cl2')
    expect(accounts.asked).toContainEqual({ provider: 'claude', withDefault: true })
  })

  it('an explicit --coordinator-account wins over --coordinator-provider', async () => {
    const accounts = withDefaults([
      { id: 'cl1', provider: 'claude', default: true },
      { id: 'cx1', provider: 'codex', default: true }
    ])
    const deps = { ...makeDeps(), listAccounts: accounts.listAccounts }
    const r = await shell(deps, 'jobs-create', {
      objective: 'o',
      cwd: 'D:/p',
      coordinatorAccount: 'cx1',
      coordinatorProvider: 'claude'
    })
    expect(r.status).toBe(200)
    expect((r.body as { coordinatorAccountId?: string }).coordinatorAccountId).toBe('cx1')
  })

  it('--coordinator-provider with no logged-in account of it is 400, naming the provider and accounts list', async () => {
    const accounts = withDefaults([{ id: 'cl1', provider: 'claude', default: true }, { id: 'cx1', provider: 'codex' }])
    const deps = { ...makeDeps(), listAccounts: accounts.listAccounts }
    const r = await shell(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', coordinatorProvider: 'codex' })
    expect(r.status).toBe(400)
    const error = String((r.body as { error?: string }).error)
    expect(error).toContain('codex')
    expect(error).toContain('accounts list')
    expect(deps.getState().jobs).toEqual([])
  })

  it('--coordinator-provider outside claude and codex is 400', async () => {
    const r = await shell(makeDeps(), 'jobs-create', { objective: 'o', cwd: 'D:/p', coordinatorProvider: 'gemini' })
    expect(r.status).toBe(400)
  })

  it('without either flag jobs create makes a Job with no coordinator, as before', async () => {
    const accounts = withDefaults([{ id: 'cl1', provider: 'claude', default: true }])
    const r = await shell({ ...makeDeps(), listAccounts: accounts.listAccounts }, 'jobs-create', { objective: 'o', cwd: 'D:/p' })
    expect(r.status).toBe(200)
    expect('coordinatorAccountId' in (r.body as object)).toBe(false)
    expect(accounts.asked).toEqual([])
  })

  // 워커는 계획도 Task 도 만들 수 없다 — 안에서 부르는 run-create·task-create 의 경계가 그대로 선다.
  it('워커 세션은 jobs create 와 tasks add 를 부를 수 없다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, spec: 's', account: 'acc1' })
    await call(deps, 'worker-start', {
      task: (t.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    const job = await call(deps, 'jobs-create', { objective: 'x', cwd: 'D:/p' }, 'sess1')
    expect(job.status).toBe(403)
    const add = await call(deps, 'tasks-add', { run: runId, spec: 's', account: 'acc1' }, 'sess1')
    expect(add.status).toBe(403)
  })
})

/**
 * `sessions list / read / send` (CLI phase C). 답은 Host 의 레지스트리가 준다 — 여기서는 그 셋을
 * 가짜로 주입한다. id 는 앱의 세션 id(`ASTERA_SESSION`)이고, 어느 pty 인지, 화면을 어떻게 그리는지,
 * Enter 를 언제 치는지는 Host 쪽 일이다(host/sessions.ts 와 그 테스트).
 */
describe('sessions list / read / send', () => {
  const withSessions = (
    listed: HostSession[],
    screen: SessionScreen = { cols: 80, rows: 24, screen: ['D:\\p>echo hi', 'hi'], scrollback: ['older'] }
  ): {
    deps: OrchServerDeps
    reads: Array<[string, number]>
    sent: Array<[string, string, boolean]>
    chatReads: Array<[string, number]>
    chatSent: Array<[string, string]>
  } => {
    const reads: Array<[string, number]> = []
    const sent: Array<[string, string, boolean]> = []
    const chatReads: Array<[string, number]> = []
    const chatSent: Array<[string, string]> = []
    return {
      reads,
      sent,
      chatReads,
      chatSent,
      deps: {
        ...makeDeps(),
        listSessions: async () => listed,
        readSession: async (id, lines) => {
          reads.push([id, lines])
          return screen
        },
        sendSession: async (id, text, enter) => {
          sent.push([id, text, enter])
        },
        readChat: async (id, turns) => {
          chatReads.push([id, turns])
          return [{ role: 'user', text: '안녕', tools: [] }]
        },
        chatSend: async (id, text) => {
          chatSent.push([id, text])
          return { sent: true }
        }
      }
    }
  }
  const term: HostSession = { id: 'ses-1', kind: 'terminal', title: 'repo', accountId: 'acc1', cwd: 'D:/p', alive: true, state: 'waiting' }
  const chat: HostSession = { id: 'chat-1', kind: 'chat', title: '대화', accountId: 'acc1', cwd: 'D:/p', alive: true, state: 'unknown' }

  it('sessions list 는 Host 가 준 목록 그대로다', async () => {
    const { deps } = withSessions([term, chat])
    const r = await call(deps, 'sessions-list', {}, '')
    expect(r).toEqual({ status: 200, body: [term, chat] })
  })

  // 앱 안의 명령 층은 레지스트리를 쥐고 있지 않다 — 거기서 닿으면 없는 것이 아니라 "여기서는 못 한다".
  it('레지스트리가 주입되지 않은 층에서는 409 다', async () => {
    for (const cmd of ['sessions-list', 'sessions-read', 'sessions-send'])
      expect((await call(makeDeps(), cmd, { id: 'ses-1', text: 'x' }, '')).status, cmd).toBe(409)
  })

  it('sessions read 는 Host 가 그린 화면과 그 위의 줄들을 싣는다', async () => {
    const { deps, reads } = withSessions([term])
    const r = await call(deps, 'sessions-read', { id: 'ses-1', lines: '5' }, '')
    expect(r).toEqual({
      status: 200,
      body: { id: 'ses-1', kind: 'terminal', alive: true, cols: 80, rows: 24, screen: ['D:\\p>echo hi', 'hi'], scrollback: ['older'] }
    })
    expect(reads).toEqual([['ses-1', 5]])
  })

  it('--lines 의 기본은 200 이고, 숫자로 와도 같다', async () => {
    const { deps, reads } = withSessions([term])
    await call(deps, 'sessions-read', { id: 'ses-1' }, '')
    await call(deps, 'sessions-read', { id: 'ses-1', lines: 7 }, '')
    expect(reads).toEqual([
      ['ses-1', 200],
      ['ses-1', 7]
    ])
  })

  it('--lines 가 1 이상의 정수가 아니면 400 이다', async () => {
    const { deps, reads } = withSessions([term])
    for (const lines of ['0', '-1', 'x', '1.5', true])
      expect((await call(deps, 'sessions-read', { id: 'ses-1', lines }, '')).status, String(lines)).toBe(400)
    expect(reads).toEqual([])
  })

  // 에뮬레이터는 --lines 만큼 줄을 잡아 둔다. 상한이 없으면 한 번의 read 가 모든 세션을 쥔 Host 를
  // 수백 MB 부풀린다(검토에서 1,000,000 으로 약 512 MB 를 쟀다). Host 가 세션마다 쥐는 출력이
  // 256,000 자라 10,000 줄이면 남는다.
  it('--lines 는 10000 까지다 — 넘으면 400 이고 Host 에 닿지 않는다', async () => {
    const { deps, reads } = withSessions([term])
    expect((await call(deps, 'sessions-read', { id: 'ses-1', lines: '10001' }, '')).status).toBe(400)
    expect(reads).toEqual([])
    expect((await call(deps, 'sessions-read', { id: 'ses-1', lines: '10000' }, '')).status).toBe(200)
  })

  it('없는 id 는 404, 없는 --id 는 400 이다', async () => {
    const { deps, reads, sent } = withSessions([term])
    const missing = await call(deps, 'sessions-read', { id: 'nope' }, '')
    expect(missing.status).toBe(404)
    expect(JSON.stringify(missing.body)).toContain('unknown session: nope')
    expect((await call(deps, 'sessions-send', { id: 'nope', text: 'x' }, '')).status).toBe(404)
    expect((await call(deps, 'sessions-read', {}, '')).status).toBe(400)
    expect((await call(deps, 'sessions-send', { text: 'x' }, '')).status).toBe(400)
    expect([reads, sent]).toEqual([[], []])
  })

  // 대화 세션은 화면이 아니라 턴이다(CLI phase D4). 읽는 것은 Host 가 대화 화면의 그 파일에서 한다.
  it('대화 세션의 read 는 턴을 싣는다 — --turns 의 기본은 20 이다', async () => {
    const { deps, chatReads, reads } = withSessions([chat])
    expect(await call(deps, 'sessions-read', { id: 'chat-1' }, '')).toEqual({
      status: 200,
      body: { id: 'chat-1', kind: 'chat', alive: true, turns: [{ role: 'user', text: '안녕', tools: [] }] }
    })
    await call(deps, 'sessions-read', { id: 'chat-1', turns: '5' }, '')
    await call(deps, 'sessions-read', { id: 'chat-1', turns: 200 }, '')
    expect(chatReads).toEqual([
      ['chat-1', 20],
      ['chat-1', 5],
      ['chat-1', 200]
    ])
    expect(reads).toEqual([])
  })

  it('--turns 는 1 이상 200 이하의 정수다 — 아니면 400 이고 Host 에 닿지 않는다', async () => {
    const { deps, chatReads } = withSessions([chat])
    for (const turns of ['0', '-1', 'x', '1.5', true, '201'])
      expect((await call(deps, 'sessions-read', { id: 'chat-1', turns }, '')).status, String(turns)).toBe(400)
    expect(chatReads).toEqual([])
  })

  // 한 명령에 두 모양이 있고, 각 플래그는 한쪽에만 뜻이 있다. 조용히 무시하면 사람이 준 것이 안
  // 먹은 줄 모른다.
  it('맞지 않는 쪽의 플래그는 400 이다 — 대화에 --lines, 터미널에 --turns, 대화에 --no-enter', async () => {
    const { deps, reads, chatReads, sent, chatSent } = withSessions([term, chat])
    const lines = await call(deps, 'sessions-read', { id: 'chat-1', lines: '5' }, '')
    expect(lines.status).toBe(400)
    expect(JSON.stringify(lines.body)).toMatch(/--lines .*terminal/)
    const turns = await call(deps, 'sessions-read', { id: 'ses-1', turns: '5' }, '')
    expect(turns.status).toBe(400)
    expect(JSON.stringify(turns.body)).toMatch(/--turns .*chat/)
    const noEnter = await call(deps, 'sessions-send', { id: 'chat-1', text: 'x', noEnter: true }, '')
    expect(noEnter.status).toBe(400)
    expect(JSON.stringify(noEnter.body)).toMatch(/--no-enter .*terminal/)
    expect([reads, chatReads, sent, chatSent]).toEqual([[], [], [], []])
  })

  // 카드는 앱만 본다. 앱이 답했을 때만 칸이 있다 — 없음(null)과 볼 수 없음(칸 없음)은 다른 말이다.
  it('pending 은 앱이 답했을 때만 있다', async () => {
    const { deps } = withSessions([chat])
    const read = async (chatPending: OrchServerDeps['chatPending']) =>
      (await call({ ...deps, chatPending }, 'sessions-read', { id: 'chat-1' }, '')).body as Record<string, unknown>
    expect(await read(async () => ({ kind: 'approval', summary: 'Bash: npm test' }))).toMatchObject({
      pending: { kind: 'approval', summary: 'Bash: npm test' }
    })
    expect(await read(async () => null)).toMatchObject({ pending: null })
    // Host 가 앱에 묻지 못했다(orchDeps 의 DEGRADES) — 칸을 싣지 않는다.
    expect('pending' in (await read(async () => undefined))).toBe(false)
    expect('pending' in (await read(undefined))).toBe(false)
  })

  it('대화 세션의 send 는 chatSend 로 넘긴다 — Enter 는 없다', async () => {
    const { deps, chatSent, sent } = withSessions([chat])
    expect(await call(deps, 'sessions-send', { id: 'chat-1', text: '다음' }, '')).toEqual({
      status: 200,
      body: { id: 'chat-1', sent: true }
    })
    expect(chatSent).toEqual([['chat-1', '다음']])
    expect(sent).toEqual([])
  })

  // 카드에 답하는 것은 앱에서 사람이 할 일이다. send 로 답하지 않고 무엇이 열렸는지 말한다(R4.3).
  it('앱이 카드가 열렸다고 하면 409 이고, 그 카드를 이름으로 말한다', async () => {
    const { deps } = withSessions([chat])
    const r = await call(
      { ...deps, chatSend: async () => ({ sent: false, pending: { kind: 'approval', summary: 'Bash: rm -rf out' } }) },
      'sessions-send',
      { id: 'chat-1', text: 'x' },
      ''
    )
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toMatch(/waiting on an approval: Bash: rm -rf out.*Astera/)
    // What a phone says of it: nothing was sent
    expect(r.body).toMatchObject({ code: 'SESSION_NOT_WAITING', reason: 'prompt' })
    const q = await call(
      { ...deps, chatSend: async () => ({ sent: false, pending: { kind: 'question', summary: '어느 쪽?' } }) },
      'sessions-send',
      { id: 'chat-1', text: 'x' },
      ''
    )
    expect(JSON.stringify(q.body)).toMatch(/waiting on a question: 어느 쪽\?/)
  })

  // 앱이 붙어 있지만 그 세션을 아직 되찾지 않았다(재접속 중) — 지금 상태 때문이니 6 이다(M2).
  it('앱이 세션을 아직 쥐지 않았다고 하면 409 이고 잠시 뒤 다시 하라고 말한다', async () => {
    const { deps } = withSessions([chat])
    const r = await call({ ...deps, chatSend: async () => ({ sent: false, reason: 'not-held' }) }, 'sessions-send', { id: 'chat-1', text: 'x' }, '')
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toMatch(/Astera .*chat-1.*try again in a moment/)
    expect(r.body).toMatchObject({ code: 'BUSY' })
  })

  it('끝난 대화 세션에는 치지 않는다 — 409 다', async () => {
    const { deps, chatSent } = withSessions([{ ...chat, alive: false }])
    const r = await call(deps, 'sessions-send', { id: 'chat-1', text: 'x' }, '')
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toMatch(/has ended/)
    expect(chatSent).toEqual([])
  })

  // 붙여 넣고 Enter 를 치는 약속과 그 150ms 는 Host 가 지킨다(host/sessions.ts 의 sendSession).
  it('sessions send 는 Enter 와 함께, --no-enter 는 Enter 없이 넘긴다', async () => {
    const { deps, sent } = withSessions([term])
    expect(await call(deps, 'sessions-send', { id: 'ses-1', text: 'echo hi' }, '')).toEqual({
      status: 200,
      body: { id: 'ses-1', sent: true, enter: true }
    })
    expect(await call(deps, 'sessions-send', { id: 'ses-1', text: 'draft', noEnter: true }, '')).toEqual({
      status: 200,
      body: { id: 'ses-1', sent: true, enter: false }
    })
    expect(sent).toEqual([
      ['ses-1', 'echo hi', true],
      ['ses-1', 'draft', false]
    ])
  })

  it('끝난 세션에는 치지 않는다 — 409 다', async () => {
    const { deps, sent } = withSessions([{ ...term, alive: false }])
    const r = await call(deps, 'sessions-send', { id: 'ses-1', text: 'x' }, '')
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toMatch(/has ended/)
    expect(sent).toEqual([])
  })

  it('--text 가 없거나 비었으면 400 이다', async () => {
    const { deps, sent } = withSessions([term])
    for (const text of [undefined, '', true])
      expect((await call(deps, 'sessions-send', { id: 'ses-1', text }, '')).status, String(text)).toBe(400)
    expect(sent).toEqual([])
  })

  // **사용자 결정: 누구든 부를 수 있다** — 워커 세션도. COORDINATOR_ONLY 에 넣지 않았다.
  it('워커 세션도 세 명령을 다 부를 수 있다', async () => {
    const { deps, sent } = withSessions([term])
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, spec: 's', account: 'acc1' })
    await call(deps, 'worker-start', {
      task: (t.body as { id: string }).id,
      agent: 'codex',
      account: 'acc1',
      worktree: 'current'
    })
    expect((await call(deps, 'sessions-list', {}, 'sess1')).status).toBe(200)
    expect((await call(deps, 'sessions-read', { id: 'ses-1' }, 'sess1')).status).toBe(200)
    expect((await call(deps, 'sessions-send', { id: 'ses-1', text: 'x', noEnter: true }, 'sess1')).status).toBe(200)
    expect(sent).toEqual([['ses-1', 'x', false]])
  })
})

/**
 * **적은 id 가 없으면 어느 명령에서든 404(4) 다.** 없는 id 가 호출자에게 가는 길이 셋이었다 — 직접
 * `notFound`, `commit()` 의 옮김, 그리고 순수 층의 거절을 `bad()` 로 내보내는 자리들. 마지막 길에서만
 * 같은 사실이 400(2) 으로 끝나, 4 를 보는 스크립트가 그것을 영영 못 봤다. 반대쪽도 여기서 고정한다:
 * **있는 것을 적었는데 그 뒤가 어긋난 것은 400 그대로다.**
 */
describe('없는 id 는 404 — 순수 층의 거절을 내보내던 자리들', () => {
  const seedDispatch = async (): Promise<{
    deps: ReturnType<typeof makeDeps>
    taskId: string
    dispatchId: string
  }> => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, spec: 's', account: 'acc1' })
    const taskId = (t.body as { id: string }).id
    const ws = await call(deps, 'worker-start', { task: taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    const dispatchId = (ws.body as { dispatchId: string }).dispatchId
    return { deps, taskId, dispatchId }
  }
  const dropTask = async (deps: ReturnType<typeof makeDeps>, taskId: string): Promise<void> => {
    const s = deps.getState()
    await deps.setState({ ...s, tasks: s.tasks.filter((t) => t.id !== taskId) })
  }
  const done = (taskId: string, dispatchId: string): Record<string, unknown> => ({
    type: 'worker_done',
    taskId,
    dispatchId,
    outcome: 'succeeded',
    subject: 's',
    body: 'b'
  })

  // 공개 증상 그 자체다: `astera questions answer --id <없는 id>` 가 2 로 끝났다
  it('없는 질문에 답하면 404 다 — questions answer 와 gate-resolve 둘 다', async () => {
    const deps = makeDeps()
    const a = await call(deps, 'questions-answer', { id: 'gat_nope', answer: 'x' })
    expect(a).toEqual({ status: 404, body: { error: 'unknown gate: gat_nope' } })
    const r = await call(deps, 'gate-resolve', { id: 'gat_nope', resolution: 'x' })
    expect(r).toEqual({ status: 404, body: { error: 'unknown gate: gat_nope' } })
  })

  // Gate 는 있고 그것이 가리키는 Task 가 없다 — 적은 id 가 없는 것이 아니다
  it('있는 Gate 의 Task 가 사라진 것은 400 그대로다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const t = await call(deps, 'task-create', { run: deps.getState().runs[0].id, spec: 's', account: 'acc1' })
    const taskId = (t.body as { id: string }).id
    const g = await call(deps, 'gate-create', { task: taskId, question: 'q' })
    expect(g.status).toBe(200)
    await dropTask(deps, taskId)
    const gateId = (g.body as { id: string }).id
    const r = await call(deps, 'gate-resolve', { id: gateId, resolution: 'x' })
    expect(r).toEqual({ status: 400, body: { error: `unknown task for gate: ${gateId}` } })
  })

  it('없는 배치를 ack 하면 404 이고 아무것도 쓰지 않는다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const before = deps.getState()
    const r = await call(deps, 'check', { ack: 'dlv_nope' })
    // The Run it was checked against rides along, for the CLI's `check --run <runId>` next step
    expect(r).toEqual({ status: 404, body: { error: 'unknown delivery: dlv_nope', runId: before.runs[0].id } })
    expect(deps.getState()).toBe(before)
  })

  it('없는 Dispatch 의 worker_done 은 404 다', async () => {
    const { deps, taskId } = await seedDispatch()
    const r = await call(deps, 'send', done(taskId, 'dsp_nope'))
    expect(r).toEqual({ status: 404, body: { error: 'unknown dispatch: dsp_nope' } })
  })

  // 적은 --task-id 가 그 Dispatch 의 Task 와 같은데 그 Task 가 없다 — 적은 id 가 없는 것이다
  it('Dispatch 는 있고 적은 Task 가 없으면 404 다', async () => {
    const { deps, taskId, dispatchId } = await seedDispatch()
    await dropTask(deps, taskId)
    const r = await call(deps, 'send', done(taskId, dispatchId))
    expect(r).toEqual({ status: 404, body: { error: `unknown task: ${taskId}` } })
  })

  // 둘 다 있다 — 짝이 틀린 것은 인자가 틀린 것이다. 적은 Task 가 마침 없어도 거절 문구는 짝을
  // 말하므로, 그 문구를 404 로 내면 문구와 코드가 서로 다른 것을 말한다.
  it('Task 와 Dispatch 의 짝이 틀린 것은 400 그대로다', async () => {
    const { deps, dispatchId } = await seedDispatch()
    const runId = deps.getState().runs[0].id
    const other = await call(deps, 'task-create', { run: runId, spec: 's2', account: 'acc1' })
    for (const taskId of [(other.body as { id: string }).id, 'tsk_nope']) {
      const r = await call(deps, 'send', done(taskId, dispatchId))
      expect(r, taskId).toEqual({ status: 400, body: { error: 'taskId does not match dispatch' } })
    }
  })

  // 검토 Dispatch 의 보고는 applyReviewResult 로 간다 — 같은 규칙이 그 갈래에도 선다
  it('검토 보고도 적은 Task 가 없으면 404, 짝이 틀리면 400 이다', async () => {
    const { deps, taskId, dispatchId } = await seedDispatch()
    const s = deps.getState()
    await deps.setState({
      ...s,
      dispatches: s.dispatches.map((d) => (d.id === dispatchId ? { ...d, review: true } : d))
    })
    expect((await call(deps, 'send', done('tsk_other', dispatchId))).status).toBe(400)
    await dropTask(deps, taskId)
    const r = await call(deps, 'send', done(taskId, dispatchId))
    expect(r).toEqual({ status: 404, body: { error: `unknown task: ${taskId}` } })
  })

  it('없는 --retry-of 는 404, 다른 Task 의 Dispatch 는 400 이다', async () => {
    const { deps, taskId, dispatchId } = await seedDispatch()
    await call(deps, 'send', { ...done(taskId, dispatchId), outcome: 'failed' }, 'sess1')
    const runId = deps.getState().runs[0].id
    const other = await call(deps, 'task-create', { run: runId, spec: 's2', account: 'acc1' })
    const otherId = (other.body as { id: string }).id
    const start = { task: otherId, agent: 'codex', account: 'acc1', worktree: 'current' }
    const missing = await call(deps, 'worker-start', { ...start, retryOf: 'dsp_nope' })
    expect(missing).toEqual({ status: 404, body: { error: 'unknown retryOf dispatch: dsp_nope' } })
    const wrong = await call(deps, 'worker-start', { ...start, retryOf: dispatchId })
    expect(wrong).toEqual({
      status: 400,
      body: { error: `retryOf dispatch belongs to a different task: ${dispatchId}` }
    })
    // 거절은 아무것도 열지 않았다
    expect(deps.getState().dispatches.filter((d) => d.taskId === otherId)).toEqual([])
  })

  // **조용한 성공이 가장 나쁘다.** 오타 난 회차 id 로 check --wait 를 부르면 200 빈 배치를 받거나
  // 기한까지 기다렸다 — 코디네이터가 되풀이해 부르는 명령에서 한 시간을 잃는다. 기다리기 전에 404 다.
  it('check --run 이 없는 회차면 기다리기 전에 404 다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const before = deps.getState()
    const started = Date.now()
    const r = await call(deps, 'check', { run: 'run_nope', wait: true, timeoutMs: 5000 })
    expect(r).toEqual({ status: 404, body: { error: 'unknown run: run_nope' } })
    expect(Date.now() - started).toBeLessThan(1000)
    // --ack 가 함께 와도 아무것도 ack 하지 않는다
    expect((await call(deps, 'check', { run: 'run_nope', ack: 'dlv_x' })).status).toBe(404)
    expect(deps.getState()).toBe(before)
    // 있는 회차는 예전 그대로 빈 배치다
    const runId = deps.getState().runs[0].id
    expect(await call(deps, 'check', { run: runId })).toEqual({ status: 200, body: { count: 0, messages: [] } })
  })

  // 감사 #101. 이름 댄 id 가 없으면 404 라는 규칙이 여기만 빠져 있었다 — 빈 목록은 "그 Job 에 회차가
  // 없다" 로 읽힌다. 회차 id 를 --job 에 준 것도 없는 Job 이다.
  it('runs list --job 이 없는 Job 이면 404 다 — 빈 목록이 아니라', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const jobId = deps.getState().runs[0].jobId
    expect(await call(deps, 'runs-list', { job: 'job_nope' })).toEqual({
      status: 404,
      body: { error: 'unknown job: job_nope' }
    })
    expect((await call(deps, 'runs-list', { job: runId })).status).toBe(404)
    const listed = await call(deps, 'runs-list', { job: jobId })
    expect(listed.status).toBe(200)
    expect((listed.body as { id: string }[]).map((r) => r.id)).toEqual([runId])
  })

  // 리뷰 M1. 빈 값(`--job ""`, 또는 값 없는 `--job`)은 걸러지지 않은 전체 목록이 아니다 — 비어 있는 id 를
  // 받은 스크립트가 모든 회차를 그 Job 의 것으로 읽는다. tasks add 의 --job 과 같은 400 이다.
  it('runs list --job 에 값이 없으면 400 이다 — 전부를 돌려주지 않는다', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    for (const job of ['', true]) {
      const r = await call(deps, 'runs-list', { job })
      expect(r, String(job)).toEqual({ status: 400, body: { error: '--job needs a value: the Job id' } })
    }
    expect((await call(deps, 'runs-list', {})).status).toBe(200)
  })

  it('tasks list --run 이 없는 회차면 404 다 — 빈 목록이 아니라', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const r = await call(deps, 'tasks-list', { run: 'run_nope' })
    expect(r).toEqual({ status: 404, body: { error: 'unknown run: run_nope' } })
    const runId = deps.getState().runs[0].id
    expect(await call(deps, 'tasks-list', { run: runId })).toEqual({ status: 200, body: [] })
  })

  // ask 는 워커의 명령이라 워커가 남의 Dispatch 를 적으면 403 이 먼저다. 404 는 Dispatch 를 가진
  // 적이 없는 세션이 적은 id 가 없을 때, 그리고 그 Dispatch 의 Task 가 사라졌을 때다.
  it('ask 가 적은 Dispatch 나 Task 가 없으면 404 다', async () => {
    const { deps, taskId, dispatchId } = await seedDispatch()
    const q = { taskId, question: 'q?', timeoutMs: 50 }
    const missing = await call(deps, 'ask', { ...q, dispatchId: 'dsp_nope' })
    expect(missing).toEqual({ status: 404, body: { error: 'unknown dispatch: dsp_nope' } })
    await dropTask(deps, taskId)
    const gone = await call(deps, 'ask', { ...q, dispatchId })
    expect(gone).toEqual({ status: 404, body: { error: `unknown task: ${taskId}` } })
  })
})

describe('version / status — 공개 표면의 두 읽기', () => {
  it('version 은 앱 버전과 프로토콜을 낸다', async () => {
    const deps = { ...makeDeps(), appVersion: () => '1.2.3' }
    const r = await call(deps, 'version')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ version: '1.2.3', protocol: 1 })
  })

  // 앱 쪽 값이 없다고 명령이 실패할 이유는 없다 — CLI 는 자기 버전을 빌드에서 받는다
  it('앱 버전을 주입하지 않으면 그 칸만 비운다', async () => {
    expect((await call(makeDeps(), 'version')).body).toEqual({ version: null, protocol: 1 })
  })

  it('status 는 지금 무엇이 있는지 센다', async () => {
    const deps = { ...makeDeps(), runningSessions: () => 2, appVersion: () => '1.2.3' }
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    expect(r.status).toBe(200)
    const s = await call(deps, 'status')
    expect(s.status).toBe(200)
    expect(s.body).toMatchObject({
      running: true,
      version: '1.2.3',
      protocol: 1,
      jobs: 1,
      // 태스크 없는 회차는 일이 돌지 않는다 — 아래 테스트가 규칙을 본다
      runsRunning: 0,
      runsWaitingForInput: 0,
      questionsOpen: 0,
      sessionsRunning: 2
    })
  })

  // **질문만 따로 센다.** 그것만이 사람을 기다리는 수이고, CI 가 분기하는 값이다(명세 §19).
  it('열린 질문이 있으면 그 회차를 기다리는 것으로 센다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'gate-create', { task: taskId, question: '어느 DB 를 쓸까요' })
    const s = await call(deps, 'status')
    expect(s.body).toMatchObject({ runsWaitingForInput: 1, questionsOpen: 1 })
  })

  // 감사 #100. `runsRunning` 은 `host stop` 의 거절과 Host 의 유휴 종료가 세는 것과 같은 규칙이다
  // (running.ts 의 runningRunCount) — 일이 도는 회차. 아직 시작하지 않은 계획은 세지 않는다.
  it('runsRunning 은 host stop 이 세는 규칙과 같다 — 일이 도는 회차만', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const empty = await call(deps, 'status')
    expect(empty.body).toMatchObject({ runsRunning: 0 })
    expect((empty.body as { runsRunning: number }).runsRunning).toBe(runningRunCount(deps.getState()))
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    const s = deps.getState()
    await deps.setState({
      ...s,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status: 'validating' as const } : t))
    })
    const busy = await call(deps, 'status')
    expect(busy.body).toMatchObject({ runsRunning: 1 })
    expect((busy.body as { runsRunning: number }).runsRunning).toBe(runningRunCount(deps.getState()))
  })

  it('세션 수를 주입하지 않으면 그 칸만 비운다', async () => {
    expect((await call(makeDeps(), 'status')).body).toMatchObject({ sessionsRunning: null })
  })
})

// Host S2 fix round, I1: a Dispatch whose worker-start has not answered yet still carries the
// `pending:` placeholder. There is no session to kill, and the spawn may still complete and write the
// real id onto the Dispatch. Recording it stopped would leave a live agent on a closed Dispatch, so the
// four commands that stop workers refuse, and write nothing.
describe('stopping a worker that is still starting', () => {
  /** `startedAt` minus this many ms: 0 is a start still in its window, STALE one long past it. */
  const STALE = PENDING_START_WINDOW_MS + 60_000
  const ago = (ms: number): string => new Date(Date.parse(NOW) - ms).toISOString()
  const pendingPatch = (s: OrchState, dispatchId: string, age = 0): OrchState => ({
    ...s,
    dispatches: s.dispatches.map((d) => (d.id === dispatchId ? { ...d, sessionId: 'pending:abc', startedAt: ago(age) } : d))
  })
  const tracked = (deps: OrchServerDeps & { state: OrchState }): string[] => {
    const released: string[] = []
    deps.releaseWorker = async ({ dispatchId }) => {
      released.push(dispatchId)
    }
    return released
  }
  const withPendingWorker = async (age = 0) => {
    const deps = makeDeps()
    const released = tracked(deps)
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'acc1' })
    const w = await call(deps, 'worker-start', { task: (t.body as { id: string }).id, agent: 'codex', account: 'acc1' })
    const dispatchId = (w.body as { dispatchId: string }).dispatchId
    await deps.setState(pendingPatch(deps.getState(), dispatchId, age))
    return { deps, released, runId, dispatchId }
  }
  const withPendingScheduledWorker = async (age = 0) => {
    const deps = makeDeps()
    const released = tracked(deps)
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, schedule: { kind: 'daily', time: '09:00' } })
    const templateId = (c.body as { id: string }).id
    await call(deps, 'run-start', { run: templateId })
    await deps.setState({
      ...deps.getState(),
      runs: [...deps.getState().runs, { id: 'run_kid', jobId: templateId, ordinal: 1, createdAt: NOW }],
      tasks: [{ id: 'tsk_kid', runId: 'run_kid', title: 't', spec: 's', deps: [], status: 'dispatched', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }],
      dispatches: [{ id: 'dsp_kid', taskId: 'tsk_kid', provider: 'claude', accountId: 'acc1', sessionId: 'pending:abc', cwd: 'D:/p', specPath: '', startedAt: ago(age), workerState: 'ready', retained: false }]
    })
    return { deps, released, templateId }
  }
  const refusedAsStarting = (r: { status: number; body: unknown }): void => {
    expect(r.status).toBe(409)
    expect((r.body as { error: string }).error).toContain('the worker is still starting; try again in a moment')
    // What a caller with words of its own goes by
    expect(r.body).toMatchObject({ code: 'BUSY' })
  }

  it('worker-stop refuses and writes nothing', async () => {
    const { deps, released, dispatchId } = await withPendingWorker()
    const before = deps.getState()
    refusedAsStarting(await call(deps, 'worker-stop', { dispatch: dispatchId }))
    expect(released).toEqual([])
    expect(deps.getState()).toBe(before)
  })
  it('runs-stop refuses and writes nothing', async () => {
    const { deps, released, runId } = await withPendingWorker()
    const before = deps.getState()
    refusedAsStarting(await call(deps, 'runs-stop', { id: runId }))
    expect(released).toEqual([])
    expect(deps.getState()).toBe(before)
  })
  it('run-delete of a scheduled Job refuses and writes nothing', async () => {
    const { deps, released, templateId } = await withPendingScheduledWorker()
    const before = deps.getState()
    refusedAsStarting(await call(deps, 'run-delete', { id: templateId }))
    expect(released).toEqual([])
    expect(deps.getState()).toBe(before)
  })
  it('run-pause refuses and writes nothing', async () => {
    const { deps, released, templateId } = await withPendingScheduledWorker()
    const before = deps.getState()
    refusedAsStarting(await call(deps, 'run-pause', { run: templateId }))
    expect(released).toEqual([])
    expect(deps.getState()).toBe(before)
  })

  // Fix round 2, N1: past the start window a placeholder is a start that died (an app that quit inside
  // worker-start leaves one, and nothing rolls it back). There is no pty to kill, so the stop goes
  // ahead without a release and closes it as a Stop did before the refusal existed.
  it('the start window is longer than a spawn deadline plus the idle wait, with room to spare', () => {
    expect(PENDING_START_WINDOW_MS).toBeGreaterThan(SPAWN_DEADLINE_MS + DEFAULT_IDLE_WAIT_TIMEOUT_MS + 30_000)
  })
  it('worker-stop closes a stale placeholder as stopped, and kills nothing', async () => {
    const { deps, released, dispatchId } = await withPendingWorker(STALE)
    expect((await call(deps, 'worker-stop', { dispatch: dispatchId })).status).toBe(200)
    expect(released).toEqual([])
    expect(deps.getState().dispatches.find((d) => d.id === dispatchId)).toMatchObject({ workerState: 'stopped', closedBy: 'stop', endedAt: NOW })
  })
  it('runs-stop closes a stale placeholder and pauses the run, and kills nothing', async () => {
    const { deps, released, runId, dispatchId } = await withPendingWorker(STALE)
    expect((await call(deps, 'runs-stop', { id: runId })).status).toBe(200)
    expect(released).toEqual([])
    expect(deps.getState().dispatches.find((d) => d.id === dispatchId)?.workerState).toBe('stopped')
    expect(deps.getState().runs.find((r) => r.id === runId)?.paused).toBe(true)
  })
  it('run-delete of a scheduled Job goes ahead over a stale placeholder, and kills nothing', async () => {
    const { deps, released, templateId } = await withPendingScheduledWorker(STALE)
    expect((await call(deps, 'run-delete', { id: templateId })).status).toBe(200)
    expect(released).toEqual([])
    expect(deps.getState().jobs).toHaveLength(0)
  })
  it('run-pause goes ahead over a stale placeholder and closes it, and kills nothing', async () => {
    const { deps, released, templateId } = await withPendingScheduledWorker(STALE)
    expect((await call(deps, 'run-pause', { run: templateId })).status).toBe(200)
    expect(released).toEqual([])
    expect(deps.getState().dispatches[0].endedAt).toBeDefined()
  })
})

// F65 and U1: a schedule firing behaves exactly like `jobs run` of that Job, and the ▶ on a Run row
// (App.tsx's restartCoordinator) sends that Run's id to `run-start`.
describe('a fired Run and the ▶ on a Run row (U1)', () => {
  const coordDeps = (): OrchServerDeps & { state: OrchState; startCoordinator: ReturnType<typeof vi.fn> } => {
    const startCoordinator = vi.fn(async (a: { runId: string }) => ({ sessionId: `coord-${a.runId}` }))
    return Object.assign(makeDeps(), {
      listAccounts: () => [{ id: 'accA', label: 'A', provider: 'claude' as const }],
      startCoordinator
    }) as never
  }
  /** A scheduled Job as the sidebar makes it (a coordinator account, `auto`), started once. */
  const scheduled = async (deps: OrchServerDeps, coordinatorAccount?: string): Promise<string> => {
    const r = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      schedule: { kind: 'daily', time: '09:00' },
      ...(coordinatorAccount ? { coordinatorAccount } : {})
    })
    const jobId = (r.body as { id: string }).id
    await call(deps, 'run-start', { run: jobId })
    return jobId
  }
  const coordinatorOf = (deps: OrchServerDeps, runId: string): string | undefined =>
    deps.getState().runs.find((r) => r.id === runId)?.coordinatorSessionId

  it('run-spawn of a scheduled Job with a coordinator account starts that Run’s coordinator', async () => {
    const deps = coordDeps()
    const jobId = await scheduled(deps, 'accA')
    expect(deps.startCoordinator).not.toHaveBeenCalled() // '실행' only releases the gate
    const r = await call(deps, 'run-spawn', { run: jobId })
    expect(r.status).toBe(200)
    const runId = (r.body as { id: string }).id
    expect(deps.startCoordinator).toHaveBeenCalledTimes(1)
    expect(coordinatorOf(deps, runId)).toBe(`coord-${runId}`)
  })

  it('jobs run of a scheduled Job with a coordinator account does the same', async () => {
    const deps = coordDeps()
    const jobId = await scheduled(deps, 'accA')
    const r = await call(deps, 'jobs-run', { id: jobId })
    expect(r.status).toBe(200)
    const runId = (r.body as { id: string }).id
    expect(coordinatorOf(deps, runId)).toBe(`coord-${runId}`)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(1)
  })

  it('a fired Run whose coordinator cannot start stays, and the answer names it', async () => {
    const deps = coordDeps()
    const jobId = await scheduled(deps, 'accA')
    deps.startCoordinator.mockRejectedValueOnce(new Error('spawn refused'))
    const r = await call(deps, 'run-spawn', { run: jobId })
    expect(r.status).toBe(400)
    const runs = deps.getState().runs.filter((x) => x.jobId === jobId)
    expect(runs).toHaveLength(1)
    expect(runs[0].coordinatorSessionId).toBeUndefined()
    expect(r.body).toMatchObject({ jobId, runId: runs[0].id })
    expect((r.body as { error: string }).error).toMatch(/spawn refused/)
  })

  it('▶ on a fired Run’s row starts that Run’s coordinator (run-start takes a Run id)', async () => {
    const deps = coordDeps()
    const jobId = await scheduled(deps, 'accA')
    deps.startCoordinator.mockRejectedValueOnce(new Error('spawn refused'))
    await call(deps, 'run-spawn', { run: jobId })
    const runId = deps.getState().runs.find((x) => x.jobId === jobId)!.id
    const r = await call(deps, 'run-start', { run: runId })
    expect(r.status).toBe(200)
    expect(coordinatorOf(deps, runId)).toBe(`coord-${runId}`)
    // Pressed twice, it starts no second coordinator.
    expect((await call(deps, 'run-start', { run: runId })).status).toBe(200)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(2)
  })

  it('▶ on an older Run’s row of a Job with several Runs starts that Run’s coordinator, not the latest’s', async () => {
    const deps = coordDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAccount: 'accA' })
    const jobId = deps.getState().jobs[0].id
    await call(deps, 'run-start', { run: jobId })
    await call(deps, 'run-spawn', { run: jobId })
    const [older, latest] = deps.getState().runs.filter((x) => x.jobId === jobId)
    // Both coordinators gone (their tabs closed).
    const s = deps.getState()
    await deps.setState({ ...s, runs: s.runs.map(({ coordinatorSessionId: _gone, ...r }) => r) })
    deps.startCoordinator.mockClear()
    const r = await call(deps, 'run-start', { run: older.id })
    expect(r.status).toBe(200)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(1)
    expect(deps.startCoordinator.mock.calls[0][0]).toMatchObject({ runId: older.id })
    expect(coordinatorOf(deps, older.id)).toBe(`coord-${older.id}`)
    expect(coordinatorOf(deps, latest.id)).toBeUndefined()
  })

  it('run-start with a Run id of a Job that has no coordinator account starts nothing and answers 200', async () => {
    const deps = coordDeps()
    const jobId = await scheduled(deps)
    const r = await call(deps, 'run-spawn', { run: jobId })
    const runId = (r.body as { id: string }).id
    expect((await call(deps, 'run-start', { run: runId })).status).toBe(200)
    expect(deps.startCoordinator).not.toHaveBeenCalled()
  })
})

// A fire hands its Run to a coordinator while the rest of the state keeps moving: the loop places other
// Runs, workers report. The coordinator's start is a long await, so the hand-over must land on the
// state as it is by then, not on the one it read before.
describe('the hand-over of a fired Run lands on the current state', () => {
  it('a commit made while the coordinator starts is kept', async () => {
    const deps = makeDeps()
    const startCoordinator = vi.fn(async (a: { runId: string }) => {
      // Something else commits in the meantime.
      const s = deps.getState()
      await deps.setState({ ...s, jobs: s.jobs.map((j) => ({ ...j, objective: 'changed meanwhile' })) })
      return { sessionId: `coord-${a.runId}` }
    })
    Object.assign(deps, {
      listAccounts: () => [{ id: 'accA', label: 'A', provider: 'claude' as const }],
      startCoordinator
    })
    const c = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      coordinatorAccount: 'accA',
      schedule: { kind: 'daily', time: '09:00' }
    })
    const jobId = (c.body as { id: string }).id
    await call(deps, 'run-start', { run: jobId })
    const r = await call(deps, 'run-spawn', { run: jobId })
    expect(r.status).toBe(200)
    const runId = (r.body as { id: string }).id
    expect(deps.getState().runs.find((x) => x.id === runId)?.coordinatorSessionId).toBe(`coord-${runId}`)
    expect(deps.getState().jobs.find((j) => j.id === jobId)?.objective).toBe('changed meanwhile')
  })
})

// Task 1 fix round 1. C1: a Run counts as running only while something can still move it (one rule
// for `jobs run` and for a fire's --unless-running). I1: a coordinator start in flight is marked on the
// Run, so a ▶ does not start a second one. I2: a hand-over that finds another slot stops its own
// session. I3: ▶ on a finished Run does nothing.
describe('fix round 1: what counts as running, and one coordinator per Run', () => {
  const coordDeps = () => {
    const stopped: string[] = []
    const reasons: Array<string | undefined> = []
    const logs: string[] = []
    const deps = makeDeps()
    const startCoordinator = vi.fn(async (a: { runId: string }) => ({ sessionId: `coord-${a.runId}` }))
    // Final round 2, I-A: the check waits this process serves, as the Host's command server holds them.
    const waits = createCheckWaits()
    Object.assign(deps, {
      listAccounts: () => [{ id: 'accA', label: 'A', provider: 'claude' as const }],
      startCoordinator,
      enterCheckWait: (runId: string, sessionId: string) => waits.enter(runId, sessionId),
      coordinatorIdle: (runId: string, sessionId: string) => waits.parked(runId, sessionId),
      stopCoordinator: async (sessionId: string, reason?: string) => {
        stopped.push(sessionId)
        reasons.push(reason)
      },
      log: (m: string) => {
        logs.push(m)
      }
    })
    return Object.assign(deps, { startCoordinator, stopped, reasons, logs })
  }
  const scheduledJob = async (deps: OrchServerDeps): Promise<string> => {
    const r = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      coordinatorAccount: 'accA',
      schedule: { kind: 'daily', time: '09:00' }
    })
    const jobId = (r.body as { id: string }).id
    await call(deps, 'run-start', { run: jobId })
    return jobId
  }
  const fire = (deps: OrchServerDeps, jobId: string) => call(deps, 'run-spawn', { run: jobId, unlessRunning: true })
  const patchRun = async (deps: OrchServerDeps, runId: string, f: (r: JobRun) => JobRun): Promise<void> => {
    const s = deps.getState()
    await deps.setState({ ...s, runs: s.runs.map((r) => (r.id === runId ? f(r) : r)) })
  }
  const detach = ({ coordinatorSessionId: _gone, ...r }: JobRun): JobRun => r
  /** The coordinator session ends: the exit release empties its slot (L1: that is the stop confirmed). */
  const exited = async (deps: OrchServerDeps, sessionId: string): Promise<void> => {
    const released = coordinatorReleaseOf(deps.getState(), sessionId, 0)
    if (released) await deps.setState(released.state)
  }
  /** The Run's coordinator parks in `check --wait` (I-A). Resolves once the wait is in flight; the
   *  returned promise is the wait itself, which ends on its short deadline. */
  const park = async (deps: OrchServerDeps, runId: string): Promise<{ done: Promise<unknown> }> => {
    const waiting = call(deps, 'check', { run: runId, wait: true, timeoutMs: 300 }, `coord-${runId}`)
    await new Promise((r) => setTimeout(r, 20))
    // Wrapped: an async function returning a promise would adopt it, and so wait out the check.
    return { done: waiting }
  }

  it('C1(a): a fire after the coordinator failed to start still makes the next Run', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    deps.startCoordinator.mockRejectedValueOnce(new Error('spawn refused'))
    expect((await fire(deps, jobId)).status).toBe(400)
    const r = await fire(deps, jobId)
    expect(r.status).toBe(200)
    expect(deps.getState().runs.filter((x) => x.jobId === jobId)).toHaveLength(2)
  })

  it('C1(b): a fire after the coordinator was released with no Tasks makes one', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    await patchRun(deps, first.id, detach)
    expect((await fire(deps, jobId)).status).toBe(200)
  })

  it('C1(c): a fire after the coordinator died leaving ready Tasks nothing places makes one', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    await call(deps, 'task-create', { run: first.id, title: 't', spec: 's', account: 'accA' })
    await patchRun(deps, first.id, detach)
    expect(deps.getState().tasks.find((t) => t.runId === first.id)?.status).toBe('ready')
    expect((await fire(deps, jobId)).status).toBe(200)
  })

  it('C1: jobs run is allowed in the same cases, and blocked while the coordinator is alive', async () => {
    const deps = coordDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAccount: 'accA' })
    const jobId = deps.getState().jobs[0].id
    const first = (await call(deps, 'jobs-run', { id: jobId })).body as { id: string }
    await call(deps, 'task-create', { run: first.id, title: 't', spec: 's', account: 'accA' })
    expect((await call(deps, 'jobs-run', { id: jobId })).status).toBe(409)
    await patchRun(deps, first.id, detach)
    // Gone, with a ready Task nothing places: nothing moves it.
    expect((await call(deps, 'jobs-run', { id: jobId })).status).toBe(200)
  })

  // Inverted by U4 (the user, 2026-09-25): a live coordinator on a Run with no Task it can start is the
  // only thing left, so the fire replaces that Run instead of being skipped for good.
  it('U4: a Run with no Tasks and only a live coordinator is replaced at the fire', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    expect(deps.getState().runs.find((r) => r.id === first.id)?.coordinatorSessionId).toBe(`coord-${first.id}`)
    // I-A: replaced only because its coordinator is parked in `check --wait`.
    const waiting = await park(deps, first.id)
    const r = await fire(deps, jobId)
    await waiting.done
    expect(r.status).toBe(200)
    const second = (r.body as { id: string }).id
    expect(second).not.toBe(first.id)
    expect(deps.stopped).toEqual([`coord-${first.id}`])
    const old = deps.getState().runs.find((x) => x.id === first.id)!
    // L1: the slot is kept, marked pending, until the session is gone.
    expect(old.coordinatorSessionId).toBe(`coord-${first.id}`)
    expect(old.coordinatorStopPending).toBe(NOW)
    // Ended the way `runs stop` ends a Run: paused, so `runs resume` can take it back.
    expect(old.paused).toBe(true)
    await exited(deps, `coord-${first.id}`)
    expect(deps.getState().runs.find((x) => x.id === first.id)).not.toHaveProperty('coordinatorSessionId')
    expect(deps.getState().runs.find((x) => x.id === second)?.coordinatorSessionId).toBe(`coord-${second}`)
    expect(deps.logs.join('\n')).toContain(`coord-${first.id}`)
  })

  it('U4: a Run whose live coordinator can still start a Task is skipped, and its coordinator is left alone', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    await call(deps, 'task-create', { run: first.id, title: 't', spec: 's', account: 'accA' })
    const r = await fire(deps, jobId)
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ running: first.id })
    expect(deps.stopped).toEqual([])
    expect(deps.getState().runs.find((x) => x.id === first.id)?.coordinatorSessionId).toBe(`coord-${first.id}`)
  })

  it('U4: a finished Run whose coordinator is still attached has it stopped at the fire, and is not paused', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    const t = await call(deps, 'task-create', { run: first.id, title: 't', spec: 's', account: 'accA' })
    await call(deps, 'task-update', { id: (t.body as { id: string }).id, status: 'completed' })
    expect((await fire(deps, jobId)).status).toBe(200)
    expect(deps.stopped).toEqual([`coord-${first.id}`])
    const old = deps.getState().runs.find((x) => x.id === first.id)!
    expect(old.coordinatorStopPending).toBe(NOW)
    expect(old.paused).toBeUndefined()
    await exited(deps, `coord-${first.id}`)
    expect(deps.getState().runs.find((x) => x.id === first.id)).not.toHaveProperty('coordinatorSessionId')
  })

  it('U4: jobs run agrees: an idle-only Run does not count as running, and a manual Run keeps its coordinator', async () => {
    const deps = coordDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAccount: 'accA' })
    const jobId = deps.getState().jobs[0].id
    const first = (await call(deps, 'jobs-run', { id: jobId })).body as { id: string }
    expect(deps.getState().runs.find((r) => r.id === first.id)?.coordinatorSessionId).toBe(`coord-${first.id}`)
    const r = await call(deps, 'jobs-run', { id: jobId })
    expect(r.status).toBe(200)
    expect(deps.stopped).toEqual([])
    expect(deps.getState().runs.find((x) => x.id === first.id)?.coordinatorSessionId).toBe(`coord-${first.id}`)
  })

  it('U4: a stop that throws is logged, and the Run is still replaced, its slot kept pending (L1)', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    Object.assign(deps, {
      stopCoordinator: async () => {
        throw new Error('pty gone')
      }
    })
    const waiting = await park(deps, first.id)
    const r = await fire(deps, jobId)
    expect(r.status).toBe(200)
    await waiting.done
    expect((r.body as { id: string }).id).not.toBe(first.id)
    const old = deps.getState().runs.find((x) => x.id === first.id)!
    expect(old.coordinatorSessionId).toBe(`coord-${first.id}`)
    expect(old.coordinatorStopPending).toBe(NOW)
    expect(deps.logs.join('\n')).toContain('pty gone')
  })

  it('U4: run-coordinator-stop stops a finished Run’s coordinator, and refuses while the Run still moves', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    const t = await call(deps, 'task-create', { run: first.id, title: 't', spec: 's', account: 'accA' })
    const refused = await call(deps, 'run-coordinator-stop', { run: first.id })
    expect(refused.status).toBe(409)
    expect(deps.stopped).toEqual([])
    await call(deps, 'task-update', { id: (t.body as { id: string }).id, status: 'completed' })
    const r = await call(deps, 'run-coordinator-stop', { run: first.id })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ runId: first.id, stopped: `coord-${first.id}` })
    expect(deps.stopped).toEqual([`coord-${first.id}`])
    expect(deps.getState().runs.find((x) => x.id === first.id)?.coordinatorStopPending).toBe(NOW)
    await exited(deps, `coord-${first.id}`)
    expect(deps.getState().runs.find((x) => x.id === first.id)).not.toHaveProperty('coordinatorSessionId')
    // Nothing left to stop: 200, and nothing is stopped twice.
    expect((await call(deps, 'run-coordinator-stop', { run: first.id })).body).toMatchObject({ stopped: null })
    expect(deps.stopped).toHaveLength(1)
    expect((await call(deps, 'run-coordinator-stop', { run: 'run_nope' })).status).toBe(404)
  })

  it('I-A: a coordinator with no check wait in flight is not replaced, and the fire is skipped', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    const r = await fire(deps, jobId)
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ jobId, running: first.id })
    expect(deps.stopped).toEqual([])
    expect(deps.getState().runs.filter((x) => x.jobId === jobId)).toHaveLength(1)
    expect(deps.getState().runs.find((x) => x.id === first.id)?.coordinatorSessionId).toBe(`coord-${first.id}`)
    expect(deps.logs.join('\n')).toContain('coordinator busy or unknown, skipped')
  })

  it('I-A: with no coordinatorIdle dep the answer is unknown, and the fire is skipped', async () => {
    const deps = coordDeps()
    Object.assign(deps, { coordinatorIdle: undefined })
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    const waiting = await park(deps, first.id)
    const r = await fire(deps, jobId)
    await waiting.done
    expect(r.status).toBe(409)
    expect(deps.stopped).toEqual([])
  })

  it('I-A: run-coordinator-stop on a Run with no Tasks needs its coordinator parked in check --wait', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    expect((await call(deps, 'run-coordinator-stop', { run: first.id })).status).toBe(409)
    expect(deps.stopped).toEqual([])
    const waiting = await park(deps, first.id)
    const r = await call(deps, 'run-coordinator-stop', { run: first.id })
    await waiting.done
    expect(r.status).toBe(200)
    expect(deps.stopped).toEqual([`coord-${first.id}`])
  })

  // Mutation M1a: the replacement is for a scheduled Job's fire only.
  it('U4: run-spawn --unless-running on a Job with no schedule replaces nothing, even with its coordinator parked', async () => {
    const deps = coordDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAccount: 'accA' })
    const jobId = deps.getState().jobs[0].id
    const first = (await call(deps, 'jobs-run', { id: jobId })).body as { id: string }
    const waiting = await park(deps, first.id)
    const r = await fire(deps, jobId)
    await waiting.done
    expect(r.status).toBe(200)
    expect(deps.stopped).toEqual([])
    const old = deps.getState().runs.find((x) => x.id === first.id)!
    expect(old.coordinatorSessionId).toBe(`coord-${first.id}`)
    expect(old.paused).toBeUndefined()
  })

  // Minor 3: the exit release may empty the slot during the stop; the replaced Run is still paused.
  it('U4: a replaced Run is paused even when the exit release emptied its slot during the stop', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    Object.assign(deps, {
      stopCoordinator: async () => {
        await patchRun(deps, first.id, detach)
      }
    })
    const waiting = await park(deps, first.id)
    expect((await fire(deps, jobId)).status).toBe(200)
    await waiting.done
    expect(deps.getState().runs.find((x) => x.id === first.id)?.paused).toBe(true)
  })

  // Minor 4: the Run gained work while its coordinator was being stopped; nothing is detached.
  it('run-coordinator-stop re-checks the Run after the stop, and leaves the slot when the Run now moves', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    Object.assign(deps, {
      stopCoordinator: async () => {
        await call(deps, 'task-create', { run: first.id, title: 't', spec: 's', account: 'accA' })
      }
    })
    const waiting = await park(deps, first.id)
    const r = await call(deps, 'run-coordinator-stop', { run: first.id })
    await waiting.done
    expect(r.status).toBe(409)
    expect(deps.getState().runs.find((x) => x.id === first.id)?.coordinatorSessionId).toBe(`coord-${first.id}`)
  })

  // Limits pass L1: the slot is kept, marked pending, until the exit release confirms the session gone.
  it('L1: run-coordinator-stop keeps the slot marked pending, even when the stop throws', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    const t = await call(deps, 'task-create', { run: first.id, title: 't', spec: 's', account: 'accA' })
    await call(deps, 'task-update', { id: (t.body as { id: string }).id, status: 'completed' })
    Object.assign(deps, {
      stopCoordinator: async () => {
        throw new Error('pty gone')
      }
    })
    const r = await call(deps, 'run-coordinator-stop', { run: first.id })
    expect(r.status).toBe(200)
    const run = deps.getState().runs.find((x) => x.id === first.id)!
    expect(run.coordinatorSessionId).toBe(`coord-${first.id}`)
    expect(run.coordinatorStopPending).toBe(NOW)
    expect(deps.logs.join('\n')).toContain('pty gone')
  })

  it('L1: a pending stop of a replaced (paused) Run is sent again without the idle check', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    const waiting = await park(deps, first.id)
    expect((await fire(deps, jobId)).status).toBe(200)
    await waiting.done
    const old = deps.getState().runs.find((x) => x.id === first.id)!
    expect(old.paused).toBe(true)
    expect(old.coordinatorStopPending).toBeDefined()
    // Not parked any more: the decision was made already, so the retry does not ask again.
    const r = await call(deps, 'run-coordinator-stop', { run: first.id })
    expect(r.status).toBe(200)
    expect(deps.stopped).toEqual([`coord-${first.id}`, `coord-${first.id}`])
  })

  it('L1: a pending stop on a Run that moves again is refused, and its mark dropped', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    await patchRun(deps, first.id, (r) => ({ ...r, coordinatorStopPending: NOW }))
    await call(deps, 'task-create', { run: first.id, title: 't', spec: 's', account: 'accA' })
    const r = await call(deps, 'run-coordinator-stop', { run: first.id })
    expect(r.status).toBe(409)
    expect(deps.stopped).toEqual([])
    const run = deps.getState().runs.find((x) => x.id === first.id)!
    expect(run.coordinatorSessionId).toBe(`coord-${first.id}`)
    expect(run).not.toHaveProperty('coordinatorStopPending')
  })

  // Final review I2. A replaced Run with no Tasks does not move after `runs resume` (nothing to start),
  // so "moves again" never dropped the mark and the retry stopped the coordinator the person took back.
  // Changed in review fix round 1 (I2): taking the stopped coordinator back was the race that left a
  // resumed Run with no coordinator once that session exited. A resume now waits for the stop to land
  // (409 while it has not, nothing changed), and then the Run gets a new coordinator, which no pending
  // stop is left to stop.
  it('L1: runs resume on a replaced Run waits for its stopped coordinator, then starts a new one that no retry stops', async () => {
    const deps = Object.assign(coordDeps(), { resumeStopWaitMs: 100 })
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    const waiting = await park(deps, first.id)
    expect((await fire(deps, jobId)).status).toBe(200)
    await waiting.done
    expect(deps.getState().runs.find((x) => x.id === first.id)?.coordinatorStopPending).toBeDefined()
    expect((await call(deps, 'runs-resume', { id: first.id })).status).toBe(409)
    expect(deps.getState().runs.find((x) => x.id === first.id)?.paused).toBe(true)
    await exited(deps, `coord-${first.id}`)
    const starts = deps.startCoordinator.mock.calls.length
    expect((await call(deps, 'runs-resume', { id: first.id })).status).toBe(200)
    expect(deps.startCoordinator.mock.calls.length).toBe(starts + 1)
    const resumed = deps.getState().runs.find((x) => x.id === first.id)!
    expect(resumed).not.toHaveProperty('paused')
    expect(resumed).not.toHaveProperty('coordinatorStopPending')
    expect(resumed.coordinatorSessionId).toBe(`coord-${first.id}`)
    // The new coordinator is at work (not parked): a stop now is a fresh one and asks the idle check.
    const r = await call(deps, 'run-coordinator-stop', { run: first.id })
    expect(r.status).toBe(409)
    expect(deps.stopped).toEqual([`coord-${first.id}`])
  })

  it('L1: a pending stop on a Run neither paused nor finished asks the idle check again', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    await patchRun(deps, first.id, (r) => ({ ...r, coordinatorStopPending: NOW }))
    // Busy (not parked in check --wait): refused, and the mark dropped so the loop stops asking.
    const busy = await call(deps, 'run-coordinator-stop', { run: first.id })
    expect(busy.status).toBe(409)
    expect(deps.stopped).toEqual([])
    expect(deps.getState().runs.find((x) => x.id === first.id)).not.toHaveProperty('coordinatorStopPending')
    // Parked: the idle check answers yes, and the stop goes out.
    await patchRun(deps, first.id, (r) => ({ ...r, coordinatorStopPending: NOW }))
    const waiting = await park(deps, first.id)
    const idle = await call(deps, 'run-coordinator-stop', { run: first.id })
    await waiting.done
    expect(idle.status).toBe(200)
    expect(deps.stopped).toEqual([`coord-${first.id}`])
  })

  // Final review M3. `--gone` and the start-mark sweep are the driving loop's own calls. A coordinator
  // could otherwise empty its own slot while alive (`--gone <own id>`) and orphan itself.
  it('M3: --gone and run-start-marks-clear are refused from inside an agent session, and taken from the app, the Host and a shell', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    const own = `coord-${first.id}`
    const gone = await call(deps, 'run-coordinator-stop', { run: first.id, gone: own }, own)
    expect(gone.status).toBe(403)
    expect(deps.getState().runs.find((x) => x.id === first.id)?.coordinatorSessionId).toBe(own)
    expect((await call(deps, 'run-start-marks-clear', {}, own)).status).toBe(403)
    expect((await call(deps, 'run-start-marks-clear', {}, 'some-tab')).status).toBe(403)
    for (const caller of [APP_CALLER, HOST_CALLER, '']) {
      expect((await call(deps, 'run-start-marks-clear', {}, caller)).status).toBe(200)
      expect((await call(deps, 'run-coordinator-stop', { run: first.id, gone: 'coord-someone-else' }, caller)).status).toBe(200)
    }
  })

  it('L1: run-coordinator-stop --gone empties the slot the way the exit release does, and only for that session', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    await patchRun(deps, first.id, (r) => ({ ...r, coordinatorStopPending: NOW, paused: true }))
    const other = await call(deps, 'run-coordinator-stop', { run: first.id, gone: 'coord-someone-else' }, HOST_CALLER)
    expect(other.status).toBe(200)
    expect(other.body).toMatchObject({ released: null })
    expect(deps.getState().runs.find((x) => x.id === first.id)?.coordinatorSessionId).toBe(`coord-${first.id}`)
    const r = await call(deps, 'run-coordinator-stop', { run: first.id, gone: `coord-${first.id}` }, HOST_CALLER)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ runId: first.id, released: `coord-${first.id}` })
    expect(deps.stopped).toEqual([])
    const run = deps.getState().runs.find((x) => x.id === first.id)!
    expect(run).not.toHaveProperty('coordinatorSessionId')
    expect(run).not.toHaveProperty('coordinatorStopPending')
    expect(run.paused).toBe(true)
  })

  it('I1: the Run is committed marked as starting its coordinator, and the attach clears the mark', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    let seen: string | undefined
    deps.startCoordinator.mockImplementationOnce(async (a: { runId: string }) => {
      seen = deps.getState().runs.find((r) => r.id === a.runId)?.coordinatorStartingAt
      return { sessionId: `coord-${a.runId}` }
    })
    const run = (await fire(deps, jobId)).body as JobRun
    expect(seen).toBe(NOW)
    expect(run).not.toHaveProperty('coordinatorStartingAt')
    expect(deps.getState().runs.find((r) => r.id === run.id)).not.toHaveProperty('coordinatorStartingAt')
  })

  it('I1: a failed start clears the mark, so the ▶ can start it', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    deps.startCoordinator.mockRejectedValueOnce(new Error('spawn refused'))
    await fire(deps, jobId)
    const run = deps.getState().runs.find((r) => r.jobId === jobId)!
    expect(run).not.toHaveProperty('coordinatorStartingAt')
    expect((await call(deps, 'run-start', { run: run.id })).status).toBe(200)
    expect(deps.getState().runs.find((r) => r.id === run.id)?.coordinatorSessionId).toBe(`coord-${run.id}`)
  })

  it('I1: ▶ while a start is in flight answers 200 and starts nothing; a mark past the window is ignored', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    deps.startCoordinator.mockRejectedValueOnce(new Error('spawn refused'))
    await fire(deps, jobId)
    const run = deps.getState().runs.find((r) => r.jobId === jobId)!
    deps.startCoordinator.mockClear()
    await patchRun(deps, run.id, (r) => ({ ...r, coordinatorStartingAt: NOW }))
    expect((await call(deps, 'run-start', { run: run.id })).status).toBe(200)
    expect(deps.startCoordinator).not.toHaveBeenCalled()
    // A crash left the mark: past the window it no longer holds anything.
    await patchRun(deps, run.id, (r) => ({ ...r, coordinatorStartingAt: '2026-08-03T00:00:00.000Z' }))
    expect((await call(deps, 'run-start', { run: run.id })).status).toBe(200)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(1)
  })

  it('I1: a fire while the latest Run is still starting its coordinator is skipped', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    deps.startCoordinator.mockRejectedValueOnce(new Error('spawn refused'))
    await fire(deps, jobId)
    const run = deps.getState().runs.find((r) => r.jobId === jobId)!
    await patchRun(deps, run.id, (r) => ({ ...r, coordinatorStartingAt: NOW }))
    expect((await fire(deps, jobId)).status).toBe(409)
  })

  it('I2: a hand-over that finds another coordinator in the slot stops its own session and keeps the slot', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    deps.startCoordinator.mockImplementationOnce(async (a: { runId: string }) => {
      await patchRun(deps, a.runId, (r) => ({ ...r, coordinatorSessionId: 'coord-other' }))
      return { sessionId: 'coord-mine' }
    })
    const r = await fire(deps, jobId)
    expect(r.status).toBe(200)
    const run = deps.getState().runs.find((x) => x.jobId === jobId)!
    expect(run.coordinatorSessionId).toBe('coord-other')
    expect(run).not.toHaveProperty('coordinatorStartingAt')
    expect(deps.stopped).toEqual(['coord-mine'])
    expect(deps.reasons).toEqual(['another coordinator already manages its Run'])
    expect(deps.logs.join('\n')).toMatch(/coord-mine/)
  })

  it('a start that hands back afterAttach runs it once the slot holds its session, and only then', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const seen: Array<string | undefined> = []
    const afterAttach = vi.fn(async () => {
      seen.push(deps.getState().runs.find((r) => r.jobId === jobId)?.coordinatorSessionId)
    })
    deps.startCoordinator.mockImplementationOnce(async (a: { runId: string }) => {
      expect(afterAttach).not.toHaveBeenCalled()
      return { sessionId: `coord-${a.runId}`, afterAttach }
    })
    const run = (await fire(deps, jobId)).body as JobRun
    expect(afterAttach).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([`coord-${run.id}`])
  })

  it('a start with no afterAttach (the terminal and account path) is committed as before', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const r = await fire(deps, jobId)
    expect(r.status).toBe(200)
    expect(deps.getState().runs.find((x) => x.jobId === jobId)?.coordinatorSessionId).toBeDefined()
  })

  it('afterAttach is not run when another coordinator already holds the slot', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const afterAttach = vi.fn(async () => {})
    deps.startCoordinator.mockImplementationOnce(async (a: { runId: string }) => {
      await patchRun(deps, a.runId, (r) => ({ ...r, coordinatorSessionId: 'coord-other' }))
      return { sessionId: 'coord-mine', afterAttach }
    })
    expect((await fire(deps, jobId)).status).toBe(200)
    expect(deps.stopped).toEqual(['coord-mine'])
    expect(afterAttach).not.toHaveBeenCalled()
  })

  it('an afterAttach that fails is logged and leaves the committed slot and the 200', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    deps.startCoordinator.mockImplementationOnce(async (a: { runId: string }) => ({
      sessionId: `coord-${a.runId}`,
      afterAttach: async () => {
        throw new Error('brief refused')
      }
    }))
    const r = await fire(deps, jobId)
    expect(r.status).toBe(200)
    const run = deps.getState().runs.find((x) => x.jobId === jobId)!
    expect(run.coordinatorSessionId).toBe(`coord-${run.id}`)
    expect(deps.logs.join('\n')).toContain('brief refused')
  })

  it('I3: ▶ on a finished Run answers 200 and starts nothing', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    deps.startCoordinator.mockRejectedValueOnce(new Error('spawn refused'))
    await fire(deps, jobId)
    const run = deps.getState().runs.find((r) => r.jobId === jobId)!
    const t = await call(deps, 'task-create', { run: run.id, title: 't', spec: 's', account: 'accA' })
    await call(deps, 'task-update', { id: (t.body as { id: string }).id, status: 'completed' })
    deps.startCoordinator.mockClear()
    expect((await call(deps, 'run-start', { run: run.id })).status).toBe(200)
    expect(deps.startCoordinator).not.toHaveBeenCalled()
  })

  // A paused Run is taken back with `runs resume`, not ▶. The view shows no ▶ on it (view.ts), and the
  // CLI path matches: a fire's replaced Run is paused and must not get a coordinator nobody wants.
  it('▶ on a paused Run answers 200 and starts nothing', async () => {
    const deps = coordDeps()
    const jobId = await scheduledJob(deps)
    const first = (await fire(deps, jobId)).body as { id: string }
    // The next fire replaces it: coordinator stopped, Run paused (U4).
    const waiting = await park(deps, first.id)
    expect((await fire(deps, jobId)).status).toBe(200)
    await waiting.done
    expect(deps.getState().runs.find((r) => r.id === first.id)?.paused).toBe(true)
    await exited(deps, `coord-${first.id}`)
    deps.startCoordinator.mockClear()
    const r = await call(deps, 'run-start', { run: first.id })
    expect(r.status).toBe(200)
    expect(deps.startCoordinator).not.toHaveBeenCalled()
    expect(deps.getState().runs.find((x) => x.id === first.id)).not.toHaveProperty('coordinatorSessionId')
  })
})

// G5c final review I1: a lifecycle Task is never a coordinator's to start (worker-start refuses it), and one superseded
// by `runs reconverge` is not part of the Run's work any more. Counting either kept a finished coordinator Run moving.
describe('a Run with lifecycle Tasks: what counts as moving', () => {
  const life = (id: string, status: Task['status'], createdAt: string): Task => ({
    id, runId: 'run_1', kind: 'lifecycle', title: 'GitHub 전달', spec: 's', deps: ['tsk_a'], status, validateConfigIds: ['github:ci'],
    reviewRequested: true, consecutiveFailures: 0, createdAt, updatedAt: createdAt
  })
  const seeded = (lifecycle: Task[]) =>
    Object.assign(
      makeDeps({
        ...emptyState(),
        jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW, convergence: {} }],
        runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: NOW, coordinatorSessionId: 'coord' }],
        tasks: [{ id: 'tsk_a', runId: 'run_1', title: 'a', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }, ...lifecycle]
      }),
      { listAccounts: () => [{ id: 'accA', label: 'A', provider: 'claude' as const }] }
    )
  const running = async (deps: ReturnType<typeof seeded>): Promise<boolean> => {
    const r = await call(deps, 'jobs-run', { id: 'job_1' })
    return r.status === 409 && JSON.stringify(r.body).includes('run_1')
  }

  it('a reconverged Run whose new lifecycle Task completed is not running, beside a superseded failed one', async () => {
    expect(await running(seeded([life('tsk_l1', 'failed', '2026-08-04T01:00:00.000Z'), life('tsk_l2', 'completed', '2026-08-04T02:00:00.000Z')]))).toBe(false)
  })

  it('a failed lifecycle Task under the failure limit is not something its coordinator can start', async () => {
    expect(await running(seeded([life('tsk_l1', 'failed', '2026-08-04T01:00:00.000Z')]))).toBe(false)
  })
})

// Task 1 small round 2: the clauses of runMoves each pinned, and a start drops only its own mark.
describe('fix round 2: each clause of what counts as running', () => {
  const noCoordDeps = () =>
    Object.assign(makeDeps(), { listAccounts: () => [{ id: 'accA', label: 'A', provider: 'claude' as const }] })

  it('an app-placed Run with a ready Task and no worker open counts as running: the fire skips', async () => {
    const deps = noCoordDeps()
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, schedule: { kind: 'daily', time: '09:00' } })
    const jobId = (c.body as { id: string }).id
    await call(deps, 'task-create', { run: jobId, title: 't', spec: 's', account: 'accA' })
    await call(deps, 'run-start', { run: jobId })
    const first = await call(deps, 'run-spawn', { run: jobId, unlessRunning: true })
    expect(first.status).toBe(200)
    const runId = (first.body as { id: string; autoDispatch?: boolean }).id
    expect((first.body as { autoDispatch?: boolean }).autoDispatch).toBe(true)
    expect(deps.getState().tasks.find((t) => t.runId === runId)?.status).toBe('ready')
    expect(deps.getState().dispatches).toHaveLength(0)
    const r = await call(deps, 'run-spawn', { run: jobId, unlessRunning: true })
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ running: runId })
  })

  it('a Run waiting on a Gate counts as running', async () => {
    const deps = noCoordDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const jobId = deps.getState().jobs[0].id
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'accA' })
    expect((await call(deps, 'gate-create', { task: (t.body as { id: string }).id, question: 'which one?' })).status).toBe(200)
    const r = await call(deps, 'jobs-run', { id: jobId })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain(runId)
  })

  it.each(['validating', 'reviewing'] as const)('a Run with a Task %s counts as running: a check is under way', async (status) => {
    const deps = noCoordDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const jobId = deps.getState().jobs[0].id
    const runId = deps.getState().runs[0].id
    const t = await call(deps, 'task-create', { run: runId, title: 't', spec: 's', account: 'accA' })
    const s = deps.getState()
    await deps.setState({ ...s, tasks: s.tasks.map((x) => (x.id === (t.body as { id: string }).id ? { ...x, status } : x)) })
    expect((await call(deps, 'jobs-run', { id: jobId })).status).toBe(409)
  })

  it('a failed start drops only the mark it wrote, not a later one', async () => {
    const deps = noCoordDeps()
    const later = '2026-08-04T00:05:00.000Z'
    const startCoordinator = vi.fn(async (a: { runId: string }) => {
      // The start outlived its window, and a ▶ has marked the Run since.
      const s = deps.getState()
      await deps.setState({ ...s, runs: s.runs.map((r) => (r.id === a.runId ? { ...r, coordinatorStartingAt: later } : r)) })
      throw new Error('spawn refused')
    })
    Object.assign(deps, { startCoordinator })
    const c = await call(deps, 'run-create', {
      objective: 'o',
      cwd: 'D:/p',
      auto: true,
      coordinatorAccount: 'accA',
      schedule: { kind: 'daily', time: '09:00' }
    })
    const jobId = (c.body as { id: string }).id
    await call(deps, 'run-start', { run: jobId })
    expect((await call(deps, 'run-spawn', { run: jobId })).status).toBe(400)
    expect(deps.getState().runs.find((r) => r.jobId === jobId)?.coordinatorStartingAt).toBe(later)
  })
})

// Final review I1 (2026-09-25): an app-placed Run counts as running only while the loop can still place
// or start something. Nothing retries a failed Task in a Run the app places (slotsToFill takes `ready`
// only, and recovery acts on open Dispatches), and recomputeReady never frees a Task behind a
// dependency that failed for good. A coordinator retries a failed Task (`worker-start --retry-of`).
describe('final review I1: an app-placed Run that nothing can move does not block the fire', () => {
  const noCoordDeps = () =>
    Object.assign(makeDeps(), { listAccounts: () => [{ id: 'accA', label: 'A', provider: 'claude' as const }] })
  const firedRun = async (deps: OrchServerDeps, titles: string[]): Promise<{ jobId: string; runId: string }> => {
    const c = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, schedule: { kind: 'daily', time: '09:00' } })
    const jobId = (c.body as { id: string }).id
    for (const title of titles) await call(deps, 'task-create', { run: jobId, title, spec: 's', account: 'accA' })
    await call(deps, 'run-start', { run: jobId })
    const first = await call(deps, 'run-spawn', { run: jobId, unlessRunning: true })
    expect(first.status).toBe(200)
    return { jobId, runId: (first.body as { id: string }).id }
  }
  const setTasks = async (deps: OrchServerDeps, runId: string, f: (t: OrchState['tasks'][number], i: number) => OrchState['tasks'][number]): Promise<void> => {
    const s = deps.getState()
    let i = 0
    await deps.setState({ ...s, tasks: s.tasks.map((t) => (t.runId === runId ? f(t, i++) : t)) })
  }

  it('a Task that failed once and that nothing retries no longer blocks the fire', async () => {
    const deps = noCoordDeps()
    const { jobId, runId } = await firedRun(deps, ['t'])
    await setTasks(deps, runId, (t) => ({ ...t, status: 'failed', consecutiveFailures: 1 }))
    const r = await call(deps, 'run-spawn', { run: jobId, unlessRunning: true })
    expect(r.status).toBe(200)
    expect(deps.getState().runs.filter((x) => x.jobId === jobId)).toHaveLength(2)
  })

  it('a pending Task behind a dependency that failed for good no longer blocks the fire', async () => {
    const deps = noCoordDeps()
    const { jobId, runId } = await firedRun(deps, ['a', 'b'])
    const [a] = deps.getState().tasks.filter((t) => t.runId === runId)
    await setTasks(deps, runId, (t, i) =>
      i === 0 ? { ...t, status: 'failed', consecutiveFailures: FAILURE_LIMIT } : { ...t, status: 'pending', deps: [a.id] }
    )
    const r = await call(deps, 'run-spawn', { run: jobId, unlessRunning: true })
    expect(r.status).toBe(200)
  })

  it('a pending Task behind a ready one still blocks the fire: the loop places the ready one', async () => {
    const deps = noCoordDeps()
    const { jobId, runId } = await firedRun(deps, ['a', 'b'])
    const [a] = deps.getState().tasks.filter((t) => t.runId === runId)
    await setTasks(deps, runId, (t, i) => (i === 0 ? t : { ...t, status: 'pending', deps: [a.id] }))
    expect((await call(deps, 'run-spawn', { run: jobId, unlessRunning: true })).status).toBe(409)
  })

  it('a coordinator Run with a Task that failed once still counts as running: the coordinator retries it', async () => {
    const deps = noCoordDeps()
    Object.assign(deps, { startCoordinator: vi.fn(async (a: { runId: string }) => ({ sessionId: `coord-${a.runId}` })) })
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAccount: 'accA' })
    const jobId = deps.getState().jobs[0].id
    const first = (await call(deps, 'jobs-run', { id: jobId })).body as { id: string }
    await call(deps, 'task-create', { run: first.id, title: 't', spec: 's', account: 'accA' })
    await setTasks(deps, first.id, (t) => ({ ...t, status: 'failed', consecutiveFailures: 1 }))
    expect((await call(deps, 'jobs-run', { id: jobId })).status).toBe(409)
  })
})

// R4 (2026-09-25): a pure-layer refusal is a 404 only when state.ts marks it `missing`. commit() used
// to answer 404 to any refusal whose words began `unknown `.
describe('handleCommand — 404 는 missing 표시로만 난다 (R4)', () => {
  const seedWorker = async (): Promise<OrchServerDeps & { state: OrchState }> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    return deps
  }

  it('reply: 없는 메시지는 404, 있는데 질문이 아닌 메시지는 400 이다 (applyReply 의 두 갈래)', async () => {
    const deps = await seedWorker()
    const d = deps.getState().dispatches[0]
    const sent = await call(deps, 'send', { type: 'status', taskId: d.taskId, dispatchId: d.id, subject: 's', body: 'b' }, 'sess1')
    expect(sent.status).toBe(200)
    const status = deps.getState().messages.find((m) => m.type === 'status')!
    expect(await call(deps, 'reply', { id: 'msg_nope', body: 'x' })).toEqual({
      status: 404,
      body: { error: 'unknown question: msg_nope' }
    })
    const before = deps.getState()
    expect(await call(deps, 'reply', { id: status.id, body: 'x' })).toEqual({
      status: 400,
      body: { error: `not a question: ${status.id}` }
    })
    expect(deps.getState()).toBe(before)
  })

  // The words do not decide: applyWorkerDone's `unknown run for task` (a Task whose Run is gone) is not
  // marked missing, so it is a 400 even though it starts `unknown `.
  it('"unknown " 으로 시작해도 missing 이 아닌 거절은 400 이다', async () => {
    const deps = await seedWorker()
    const d = deps.getState().dispatches[0]
    await deps.setState({
      ...deps.getState(),
      tasks: deps.getState().tasks.map((t) => (t.id === d.taskId ? { ...t, runId: 'run_gone' } : t))
    })
    const before = deps.getState()
    const r = await call(
      deps,
      'send',
      { type: 'worker_done', taskId: d.taskId, dispatchId: d.id, outcome: 'succeeded', subject: 'a', body: 'b' },
      'sess1'
    )
    expect(r).toEqual({ status: 400, body: { error: `unknown run for task: ${d.taskId}` } })
    expect(deps.getState()).toBe(before)
  })

  it('commit 을 지나는 없는 id 는 여전히 404 다', async () => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    expect((await call(deps, 'task-create', { account: 'acc1', runId: 'run_nope', title: 't', spec: 's' })).status).toBe(404)
    expect((await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's', deps: ['tsk_nope'] })).status).toBe(404)
    expect((await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's', parent: 'tsk_nope' })).status).toBe(404)
    expect((await call(deps, 'gate-create', { task: 'tsk_nope', question: 'q?' })).status).toBe(404)
    expect((await call(deps, 'runs-resume', { id: 'run_nope' })).status).toBe(404)
    expect((await call(deps, 'run-worktree-set', { run: 'run_nope', worktree: 'D:/w' })).status).toBe(404)
  })
})

// A worker names only its own dispatches. A dispatch that is not there and one that belongs to another
// session get the same 403, before anything else is looked at: the answer must not tell a worker which
// dispatch ids exist, and nothing may be written either way.
describe('handleCommand — 워커가 남의 dispatch 나 없는 dispatch 를 지목하면 403 이고 아무것도 쓰지 않는다', () => {
  const seedWorkerWithForeign = async (): Promise<{
    deps: OrchServerDeps & { state: OrchState }
    taskId: string
    foreignTaskId: string
  }> => {
    const deps = makeDeps()
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = (run.body as { id: string }).id
    const task = await call(deps, 'task-create', { account: 'acc1', runId, title: 't', spec: 's' })
    const taskId = (task.body as { id: string }).id
    const other = await call(deps, 'task-create', { account: 'acc1', runId, title: 't2', spec: 's2' })
    const foreignTaskId = (other.body as { id: string }).id
    await call(deps, 'worker-start', { taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    expect(deps.getState().dispatches.map((d) => d.sessionId)).toEqual(['sess1']) // sess1 is a worker
    await deps.setState({
      ...deps.getState(),
      dispatches: [
        ...deps.getState().dispatches,
        {
          id: 'dsp_foreign',
          taskId: foreignTaskId,
          provider: 'codex' as const,
          accountId: 'acc1',
          sessionId: 'sess2',
          cwd: 'D:/p2',
          specPath: 'D:/p2/orch/specs/a.md',
          startedAt: NOW,
          workerState: 'ready' as const,
          retained: false
        }
      ]
    })
    return { deps, taskId, foreignTaskId }
  }

  for (const target of ['dsp_nope', 'dsp_foreign'] as const) {
    it(`send worker_done 이 ${target} 를 지목하면 403`, async () => {
      const { deps, taskId, foreignTaskId } = await seedWorkerWithForeign()
      const before = deps.getState()
      const r = await call(
        deps,
        'send',
        {
          type: 'worker_done',
          taskId: target === 'dsp_foreign' ? foreignTaskId : taskId,
          dispatchId: target,
          outcome: 'succeeded',
          subject: 'a',
          body: 'b'
        },
        'sess1'
      )
      expect(r).toEqual({ status: 403, body: { error: 'cannot report for another dispatch' } })
      expect(deps.getState()).toBe(before)
    })

    it(`send status 가 ${target} 를 지목하면 403`, async () => {
      const { deps, taskId, foreignTaskId } = await seedWorkerWithForeign()
      const before = deps.getState()
      const r = await call(
        deps,
        'send',
        { type: 'status', taskId: target === 'dsp_foreign' ? foreignTaskId : taskId, dispatchId: target, subject: 's', body: 'b' },
        'sess1'
      )
      expect(r).toEqual({ status: 403, body: { error: 'cannot send for another dispatch' } })
      expect(deps.getState()).toBe(before)
    })

    it(`ask 가 ${target} 를 지목하면 403`, async () => {
      const { deps, taskId, foreignTaskId } = await seedWorkerWithForeign()
      const before = deps.getState()
      const r = await call(
        deps,
        'ask',
        { taskId: target === 'dsp_foreign' ? foreignTaskId : taskId, dispatchId: target, question: 'q?', timeoutMs: 50 },
        'sess1'
      )
      expect(r).toEqual({ status: 403, body: { error: 'cannot ask for another dispatch' } })
      expect(deps.getState()).toBe(before)
    })
  }
})

describe('handleCommand — chats pending and chats answer (chat takeover §3.5)', () => {
  const p = (sessionId: string, id: string, kind: 'approval' | 'question' = 'approval'): ChatPrompt => ({ sessionId, id, kind, tool: kind === 'approval' ? 'Bash' : null, summary: 's' })
  const withChats = (prompts: ChatPrompt[], answer: ChatAnswerResult = { answered: true }, complete = true, initial?: OrchState) => {
    const answered: Array<[string, string, string]> = []
    return {
      answered,
      deps: { ...makeDeps(initial), chatPrompts: async (sid?: string) => ({ prompts: prompts.filter((x) => !sid || x.sessionId === sid), complete }), chatAnswer: async (s: string, id: string, d: 'allow' | 'deny') => { answered.push([s, id, d]); return answer } } as OrchServerDeps
    }
  }
  it('lists the open prompts, filtered by --session', async () => {
    const { deps } = withChats([p('c1', 'r1'), p('c2', 'r2')])
    expect(await call(deps, 'chats-pending', {}, '')).toEqual({ status: 200, body: { prompts: [p('c1', 'r1'), p('c2', 'r2')], complete: true } })
    expect(((await call(deps, 'chats-pending', { session: 'c2' }, '')).body as ChatPromptList).prompts).toEqual([p('c2', 'r2')])
  })
  it('answers one prompt by its session’s writer', async () => {
    const { deps, answered } = withChats([p('c1', 'r1')])
    expect(await call(deps, 'chats-answer', { id: 'r1', deny: true }, '')).toEqual({ status: 200, body: { sessionId: 'c1', id: 'r1', decision: 'deny', answered: true } })
    expect(answered).toEqual([['c1', 'r1', 'deny']])
  })
  it('is 409 for a prompt that is no longer open, before and after asking', async () => {
    expect((await call(withChats([]).deps, 'chats-answer', { id: 'r1', allow: true }, '')).status).toBe(409)
    expect((await call(withChats([p('c1', 'r1')], { answered: false, reason: 'not-open' }).deps, 'chats-answer', { id: 'r1', allow: true }, '')).status).toBe(409)
  })
  it('is 409 for a question (P6)', async () => {
    const { deps, answered } = withChats([p('c1', 'q1', 'question')])
    expect((await call(deps, 'chats-answer', { id: 'q1', deny: true }, '')).status).toBe(409)
    expect(answered).toEqual([])
  })
  it('is 400 for an id open in two sessions without --session, and answers with it (P7)', async () => {
    const { deps, answered } = withChats([p('c1', '0'), p('c2', '0')])
    const r = await call(deps, 'chats-answer', { id: '0', allow: true }, '')
    expect(r.status).toBe(400)
    expect(JSON.stringify(r.body)).toMatch(/c1.*c2|--session/)
    expect((await call(deps, 'chats-answer', { id: '0', allow: true, session: 'c2' }, '')).status).toBe(200)
    expect(answered).toEqual([['c2', '0', 'allow']])
  })
  it('is 400 for neither or both of --allow and --deny, and for no --id', async () => {
    const { deps } = withChats([p('c1', 'r1')])
    expect((await call(deps, 'chats-answer', { id: 'r1' }, '')).status).toBe(400)
    expect((await call(deps, 'chats-answer', { id: 'r1', allow: true, deny: true }, '')).status).toBe(400)
    expect((await call(deps, 'chats-answer', { allow: true }, '')).status).toBe(400)
  })
  it('is 409 where no Host answers', async () => {
    expect((await call(makeDeps(), 'chats-pending', {}, '')).status).toBe(409)
  })
  // Task 8 fix round 1, the controller's ruling: an answer is for a person. Every caller inside an agent
  // session is refused (a worker, a coordinator, a plain tab); the shell calls with an empty session id.
  it('refuses chats answer from inside any agent session with 403, and answers the shell', async () => {
    const state = { ...emptyState(), dispatches: [{ id: 'd1', sessionId: 'w1', taskId: 't1', runId: 'r1', startedAt: NOW }] } as unknown as OrchState
    const { deps, answered } = withChats([p('c1', 'r1')], { answered: true }, true, state)
    for (const caller of ['w1', 'coordinator', 'plain-tab']) {
      const r = await call(deps, 'chats-answer', { id: 'r1', allow: true }, caller)
      expect(r.status, caller).toBe(403)
      expect(JSON.stringify(r.body)).toMatch(/for a person/)
      expect((await call(deps, 'chats-pending', {}, caller)).status, caller).toBe(200)
    }
    expect(answered).toEqual([])
    expect((await call(deps, 'chats-answer', { id: 'r1', allow: true }, '')).status).toBe(200)
    expect(answered).toEqual([['c1', 'r1', 'allow']])
  })
  it('answers 409 with the Host detail when the answer carries one', async () => {
    const detail = 'c1 is written by an Astera too old to be asked; answer it in Astera'
    const r = await call(withChats([p('c1', 'r1')], { answered: false, reason: 'not-held', detail }).deps, 'chats-answer', { id: 'r1', allow: true }, '')
    expect(r).toEqual({ status: 409, body: { error: detail } })
  })
})

describe('handleCommand — runs-completion', () => {
  const seeded = (): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW }],
    runs: [{ id: 'r1', jobId: 'job_1', ordinal: 1, createdAt: NOW }],
    tasks: [
      { id: 't1', runId: 'r1', title: 'T', spec: 's', deps: [], status: 'validating', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
    ]
  })
  it('answers where each Task of the run stands', async () => {
    const r = await call(makeDeps(seeded()), 'runs-completion', { id: 'r1' }, '')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ runId: 'r1', jobId: 'job_1', state: 'checking', tasks: [{ taskId: 't1', state: 'checking' }] })
  })
  it('is 404 for an unknown run and 400 for no id', async () => {
    const deps = makeDeps(seeded())
    expect((await call(deps, 'runs-completion', { id: 'nope' }, '')).status).toBe(404)
    expect((await call(deps, 'runs-completion', {}, '')).status).toBe(400)
  })
})

describe('handleCommand — tasks-get', () => {
  const seeded = (): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW }],
    runs: [{ id: 'r1', jobId: 'job_1', ordinal: 1, createdAt: NOW }],
    tasks: [
      { id: 't1', runId: 'r1', title: 'T', spec: 's', deps: [], status: 'validating', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
    ]
  })
  it('answers one Task with its attempts', async () => {
    const r = await call(makeDeps(seeded()), 'tasks-get', { id: 't1' }, '')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ id: 't1', title: 'T', attempts: [] })
  })
  it('is 404 for an unknown id and 400 for no id', async () => {
    const deps = makeDeps(seeded())
    expect((await call(deps, 'tasks-get', { id: 'nope' }, '')).status).toBe(404)
    expect((await call(deps, 'tasks-get', {}, '')).status).toBe(400)
  })
})

// Observe mode design §10: `runs get` and `tasks-get` carry the tokens the Host kept for their sessions, and say nothing
// when it kept none or the caller keeps no tokens (the app's own command layer)
describe('handleCommand — tokens on runs-get and tasks-get', () => {
  const dispatch = (id: string, taskId: string, sessionId: string): Dispatch => ({
    id,
    taskId,
    provider: 'codex',
    accountId: 'acc1',
    sessionId,
    cwd: 'D:/p',
    specPath: 'D:/p/s.md',
    startedAt: NOW,
    workerState: 'ready',
    retained: false
  })
  const seeded = (): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW }],
    runs: [{ id: 'r1', jobId: 'job_1', ordinal: 1, createdAt: NOW, coordinatorSessionId: 'sess_k' }],
    tasks: [
      { id: 't1', runId: 'r1', title: 'T', spec: 's', deps: [], status: 'dispatched', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW },
      { id: 't2', runId: 'r1', title: 'U', spec: 's', deps: [], status: 'ready', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
    ],
    dispatches: [dispatch('d1', 't1', 'sess_b')]
  })
  const withTokens = () =>
    Object.assign(makeDeps(seeded()), {
      spentTokens: () => [
        { sessionId: 'sess_a', dispatchId: 'd1', input: 100, output: 10 },
        { sessionId: 'sess_b', dispatchId: 'd1', input: 20, output: 2 },
        { sessionId: 'sess_k', coordinatorOf: 'r1', input: 5, output: 1 }
      ]
    })

  it('runs get totals the Run’s Tasks, with its coordinator’s apart', async () => {
    const r = await call(withTokens(), 'runs-get', { id: 'r1' })
    expect(r.body).toMatchObject({ id: 'r1', tokens: { input: 120, output: 12, total: 132 }, coordinatorTokens: { input: 5, output: 1, total: 6 } })
  })

  it('runs get and dispatch-show carry what an external agent reported, apart from every account’s tokens (Task 21c)', async () => {
    const st = seeded()
    st.dispatches.push({ ...dispatch('d2', 't2', 'acp:aaaa1111'), provider: 'claude', accountId: '', externalAgent: { id: 'ext_a', name: 'A' }, externalUsage: { agentId: 'ext_a', tokens: { input: 7, output: 3 }, cost: { amount: 0.5, currency: 'USD' } } })
    const deps = Object.assign(makeDeps(st), { spentTokens: () => [{ sessionId: 'sess_b', dispatchId: 'd1', input: 20, output: 2 }] })
    const run = (await call(deps, 'runs-get', { id: 'r1' })).body as Record<string, unknown>
    expect(run.tokens).toEqual({ input: 20, output: 2, total: 22 })
    expect(run.externalUsage).toEqual([{ agentId: 'ext_a', modelProviderId: 'unknown', modelId: null, modelProfileId: null, runtimeId: 'local', billingKind: 'unknown', attempts: 1, tokens: { input: 7, output: 3 }, costs: [{ currency: 'USD', amount: 0.5 }] }])
    expect((await call(deps, 'worker-show', { dispatch: 'd2' })).body).toMatchObject({ externalUsage: { agentId: 'ext_a', tokens: { input: 7, output: 3 } } })
    expect((await call(makeDeps(seeded()), 'runs-get', { id: 'r1' })).body).not.toHaveProperty('externalUsage')
  })

  it('tasks-get totals the Task’s attempts, and leaves the field out for a Task nothing was read for', async () => {
    expect((await call(withTokens(), 'tasks-get', { id: 't1' }, '')).body).toMatchObject({ id: 't1', tokens: { input: 120, output: 12, total: 132 } })
    expect((await call(withTokens(), 'tasks-get', { id: 't2' }, '')).body).not.toHaveProperty('tokens')
  })

  it('says nothing of tokens when none are kept', async () => {
    const run = (await call(makeDeps(seeded()), 'runs-get', { id: 'r1' })).body
    expect(run).not.toHaveProperty('tokens')
    expect(run).not.toHaveProperty('coordinatorTokens')
    expect((await call(makeDeps(seeded()), 'tasks-get', { id: 't1' }, '')).body).not.toHaveProperty('tokens')
  })
})

describe('handleCommand — runs-report', () => {
  const REPORT = { version: 1, runId: 'r1', outcome: 'completed' }
  const world = (withReport: boolean): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW }],
    runs: [{ id: 'r1', jobId: 'job_1', ordinal: 1, createdAt: NOW, ...(withReport ? { report: REPORT } : {}) } as never],
    tasks: [{ id: 't1', runId: 'r1', title: 'T', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }]
  })

  it('runs-report answers the stored report, null for a Run finished before reports', async () => {
    expect((await call(makeDeps(world(true)), 'runs-report', { id: 'r1' }, '')).body).toEqual({ runId: 'r1', report: REPORT })
    expect((await call(makeDeps(world(false)), 'runs-report', { id: 'r1' }, '')).body).toEqual({ runId: 'r1', report: null })
  })

  it("runs-report carries the comment's record", async () => {
    const s = world(true)
    const comment = { id: 123, url: 'https://github.com/o/r/pull/7#issuecomment-123', at: NOW }
    const withComment: OrchState = { ...s, runs: [{ ...s.runs[0], githubState: { log: [], seq: 0, reportComment: comment } }] }
    expect((await call(makeDeps(withComment), 'runs-report', { id: 'r1' }, '')).body).toEqual({ runId: 'r1', report: REPORT, comment })
    expect((await call(makeDeps(world(true)), 'runs-report', { id: 'r1' }, '')).body).not.toHaveProperty('comment')
  })

  it('runs get carries no report', async () => {
    expect((await call(makeDeps(world(true)), 'runs-get', { id: 'r1' }, '')).body).not.toHaveProperty('report')
  })

  it('runs-report refuses an agent caller', async () => {
    const deps = makeDeps(world(true))
    const as = (c: { sessionId: string; role?: string; principal?: unknown }) => handleCommand(deps, c as never, 'runs-report', { id: 'r1' })
    expect((await as({ sessionId: 'sess_agent', role: 'cli' })).status).toBe(403)
    expect((await as({ sessionId: '', role: 'mcp' })).status).toBe(403)
    expect((await as({ sessionId: '', role: 'controller', principal: { clientId: 'c', name: 'n', permission: 'control', kind: 'agent' } })).status).toBe(403)
    expect((await as({ sessionId: '', role: 'controller', principal: { clientId: 'c', name: 'n', permission: 'control', kind: 'person' } })).status).toBe(200)
    expect((await as({ sessionId: APP_CALLER, role: 'app' })).status).toBe(200)
    expect((await as({ sessionId: '', role: 'cli' })).status).toBe(200)
  })

  it('runs-report names an unknown Run', async () => {
    expect((await call(makeDeps(world(true)), 'runs-report', { id: 'nope' }, '')).status).toBe(404)
    expect((await call(makeDeps(world(true)), 'runs-report', {}, '')).status).toBe(400)
  })
})

describe('handleCommand — tasks-check-output and tasks-output', () => {
  const dispatch = (id: string, startedAt: string): OrchState['dispatches'][number] =>
    ({ id, taskId: 't1', accountId: 'acc1', sessionId: 's', cwd: 'D:/p', specPath: 'x', startedAt, workerState: 'running' }) as unknown as OrchState['dispatches'][number]
  const seeded = (over: Partial<OrchState> = {}, task: Record<string, unknown> = {}): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW }],
    runs: [{ id: 'r1', jobId: 'job_1', ordinal: 1, createdAt: NOW }],
    tasks: [
      { id: 't1', runId: 'r1', title: 'T', spec: 's', deps: [], status: 'failed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW, ...task }
    ],
    ...over
  })
  const failed = { checks: [{ configId: 'c1', name: 'build', status: 'failed', outputTail: 'abcdefghij' }] }

  it('tasks-check-output: 404 unknown task, 409 no output, 200 slice, 400 out of bounds', async () => {
    expect((await call(makeDeps(seeded()), 'tasks-check-output', { id: 'nope' }, '')).status).toBe(404)
    expect((await call(makeDeps(seeded()), 'tasks-check-output', { id: 't1' }, '')).status).toBe(409)
    const deps = makeDeps(seeded({}, failed))
    const r = await call(deps, 'tasks-check-output', { id: 't1', offset: 2, limit: 3 }, '')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ check: 'c1', total: 10, offset: 2, text: 'cde' })
    expect((await call(deps, 'tasks-check-output', { id: 't1', limit: 4001 }, '')).status).toBe(400)
    expect((await call(deps, 'tasks-check-output', { id: 't1', limit: 0 }, '')).status).toBe(400)
    expect((await call(deps, 'tasks-check-output', { id: 't1', offset: -1 }, '')).status).toBe(400)
  })

  it('tasks-output: reads the latest Dispatch by startedAt, paged from the end', async () => {
    const deps = makeDeps(seeded({ dispatches: [dispatch('d2', '2026-01-02'), dispatch('d1', '2026-01-01')] }))
    const asked: unknown[] = []
    deps.readWorker = async (a) => {
      asked.push(a)
      return ['l1','l2','l3','l4'].join(String.fromCharCode(10))
    }
    const r = await call(deps, 'tasks-output', { id: 't1', lines: 2 }, '')
    expect(asked).toEqual([{ dispatchId: 'd2', limit: 100000 }])
    expect(r).toEqual({
      status: 200,
      body: { taskId: 't1', dispatchId: 'd2', recorded: true, totalLines: 4, more: true, lines: ['l3', 'l4'] }
    })
    const older = await call(deps, 'tasks-output', { id: 't1', lines: 2, skipLines: 2 }, '')
    expect(older.body).toMatchObject({ lines: ['l1', 'l2'], more: false })
  })

  // PoC-A finding 4: the raw Dispatch an external attempt left must not read as a Claude account's
  it('dispatch-show and worker-show give an external attempt its agent and no provider or account, an account worker\'s as before', async () => {
    const ext = { ...dispatch('d2', '2026-01-02'), provider: 'claude' as const, accountId: '', sessionId: 'acp:work-1', externalAgent: { id: 'ext_0a1b2c3d', name: 'Antigravity' } }
    const mine = { ...dispatch('d1', '2026-01-01'), provider: 'codex' as const }
    const deps = makeDeps(seeded({ dispatches: [mine, ext] }))
    const shown = (await call(deps, 'dispatch-show', { task: 't1' }, '')).body as Array<Record<string, unknown>>
    expect(shown.find((d) => d.id === 'd2')).toMatchObject({ id: 'd2', externalAgent: { id: 'ext_0a1b2c3d', name: 'Antigravity' } })
    expect(shown.find((d) => d.id === 'd2')).not.toHaveProperty('provider')
    expect(shown.find((d) => d.id === 'd2')).not.toHaveProperty('accountId')
    expect(shown.find((d) => d.id === 'd1')).toMatchObject({ provider: 'codex', accountId: 'acc1' })
    const one = (await call(deps, 'worker-show', { dispatch: 'd2' }, '')).body as Record<string, unknown>
    expect(one).toMatchObject({ id: 'd2', externalAgent: { id: 'ext_0a1b2c3d' } })
    expect(one).not.toHaveProperty('provider')
    expect(one).not.toHaveProperty('accountId')
    expect(((await call(deps, 'worker-show', { dispatch: 'd1' }, '')).body as Record<string, unknown>).provider).toBe('codex')
  })

  // Universal agents Task 21c: `tasks result --revision n` names this call, so it answers for revision n's attempt
  it('tasks-output --revision reads the latest attempt of that revision, not the Task’s latest', async () => {
    const r2 = { ...dispatch('d3', '2026-01-03'), revision: 2 }
    const deps = makeDeps(seeded({ dispatches: [dispatch('d1', '2026-01-01'), dispatch('d2', '2026-01-02'), r2] }, { revision: 2 }))
    const asked: unknown[] = []
    deps.readWorker = async (a) => {
      asked.push(a)
      return 'x'
    }
    expect(((await call(deps, 'tasks-output', { id: 't1', revision: 1 }, '')).body as { dispatchId: string }).dispatchId).toBe('d2')
    expect(((await call(deps, 'tasks-output', { id: 't1', revision: 2 }, '')).body as { dispatchId: string }).dispatchId).toBe('d3')
    expect(((await call(deps, 'tasks-output', { id: 't1' }, '')).body as { dispatchId: string }).dispatchId).toBe('d3')
    expect((await call(deps, 'tasks-output', { id: 't1', revision: 3 }, '')).status).toBe(409)
    expect((await call(deps, 'tasks-output', { id: 't1', revision: 0 }, '')).status).toBe(400)
  })

  it('worker-show gives an external reviewer’s attempt its reviewer and no provider or account (Task 21c)', async () => {
    const rev = { ...dispatch('d3', '2026-01-03'), provider: 'codex' as const, accountId: '', review: true, sessionId: 'acp:review-1', externalReviewer: { id: 'ext_0a1b2c3d', name: 'Antigravity' } }
    const deps = makeDeps(seeded({ dispatches: [rev] }))
    const one = (await call(deps, 'worker-show', { dispatch: 'd3' }, '')).body as Record<string, unknown>
    expect(one).toMatchObject({ id: 'd3', externalReviewer: { id: 'ext_0a1b2c3d' } })
    expect(one).not.toHaveProperty('provider')
    expect(one).not.toHaveProperty('accountId')
  })

  it('tasks-output: a later review Dispatch is not the worker', async () => {
    const rev = { ...dispatch('d3', '2026-01-03'), review: true }
    const deps = makeDeps(seeded({ dispatches: [dispatch('d1', '2026-01-01'), rev] }))
    const asked: unknown[] = []
    deps.readWorker = async (a) => {
      asked.push(a)
      return 'x'
    }
    await call(deps, 'tasks-output', { id: 't1' }, '')
    expect(asked).toEqual([{ dispatchId: 'd1', limit: 100000 }])
    const onlyReview = makeDeps(seeded({ dispatches: [rev] }))
    expect((await call(onlyReview, 'tasks-output', { id: 't1' }, '')).status).toBe(409)
  })

  // PoC-A finding 1: an external agent's turn log is a file the Host writes itself, so it is read with no app and no tail
  it('tasks-output: an external attempt is read from its log, paged as a terminal tail is, and never asks the app', async () => {
    const ext = { ...dispatch('d2', '2026-01-02'), provider: 'claude' as const, accountId: '', sessionId: 'acp:work-1', externalAgent: { id: 'ext_0a1b2c3d', name: 'Antigravity' } }
    const deps = makeDeps(seeded({ dispatches: [dispatch('d1', '2026-01-01'), ext] }))
    const readWorker = vi.fn(async () => {
      throw new Error('APP_REQUIRED: readWorker needs the Astera app running')
    })
    deps.readWorker = readWorker
    const asked: unknown[] = []
    deps.readExternalLog = async (a) => {
      asked.push(a)
      return ['t1 start', 't2 agent message', 't3 turn ended', 't4 reported'].join('\n') + '\n'
    }
    const r = await call(deps, 'tasks-output', { id: 't1', lines: 2 }, '')
    expect(asked).toEqual([{ taskId: 't1', dispatchId: 'd2' }])
    expect(readWorker).not.toHaveBeenCalled()
    expect(r).toEqual({ status: 200, body: { taskId: 't1', dispatchId: 'd2', recorded: true, totalLines: 4, more: true, lines: ['t3 turn ended', 't4 reported'] } })
    expect((await call(deps, 'tasks-output', { id: 't1', lines: 2, skipLines: 2 }, '')).body).toMatchObject({ lines: ['t1 start', 't2 agent message'], more: false })
  })

  it('tasks-output: an external attempt whose log is not there says it recorded nothing, and an empty one says it is empty', async () => {
    const ext = { ...dispatch('d2', '2026-01-02'), externalAgent: { id: 'ext_0a1b2c3d', name: '' } }
    const deps = makeDeps(seeded({ dispatches: [ext] }))
    deps.readExternalLog = async () => null
    expect((await call(deps, 'tasks-output', { id: 't1' }, '')).body).toEqual({ taskId: 't1', dispatchId: 'd2', recorded: false, totalLines: 0, more: false, lines: [] })
    deps.readExternalLog = async () => ''
    expect((await call(deps, 'tasks-output', { id: 't1' }, '')).body).toMatchObject({ recorded: true, totalLines: 0, lines: [] })
  })

  it('tasks-output: an account worker still reads its tail, with the external log reader there', async () => {
    const deps = makeDeps(seeded({ dispatches: [dispatch('d1', '2026-01-01')] }))
    deps.readExternalLog = async () => {
      throw new Error('an account worker has no such log')
    }
    deps.readWorker = async () => 'a\nb'
    expect((await call(deps, 'tasks-output', { id: 't1' }, '')).body).toMatchObject({ recorded: true, lines: ['a', 'b'] })
  })

  it('tasks-check-output: a named check that is unknown or has no output is 409', async () => {
    const deps = makeDeps(seeded({}, { checks: [...failed.checks, { configId: 'c0', name: 'lint', status: 'passed' }] }))
    expect((await call(deps, 'tasks-check-output', { id: 't1', check: 'nope' }, '')).status).toBe(409)
    expect((await call(deps, 'tasks-check-output', { id: 't1', check: 'c0' }, '')).status).toBe(409)
  })

  it('tasks-output: untracked is recorded false, empty is recorded true, no Dispatch is 409', async () => {
    const withD = makeDeps(seeded({ dispatches: [dispatch('d1', '2026-01-01')] }))
    withD.readWorker = async () => TAIL_UNTRACKED
    expect((await call(withD, 'tasks-output', { id: 't1' }, '')).body).toMatchObject({ recorded: false, lines: [] })
    withD.readWorker = async () => TAIL_EMPTY
    expect((await call(withD, 'tasks-output', { id: 't1' }, '')).body).toMatchObject({ recorded: true, totalLines: 0, lines: [] })
    const none = makeDeps(seeded())
    const r = await call(none, 'tasks-output', { id: 't1' }, '')
    expect(r.status).toBe(409)
    expect(r.body).toEqual({ error: 'no worker has run this task yet' })
    expect((await call(none, 'tasks-output', { id: 'nope' }, '')).status).toBe(404)
  })

  it('tasks-output: lines 1..500', async () => {
    const deps = makeDeps(seeded({ dispatches: [dispatch('d1', '2026-01-01')] }))
    expect((await call(deps, 'tasks-output', { id: 't1', lines: 501 }, '')).status).toBe(400)
    expect((await call(deps, 'tasks-output', { id: 't1', lines: 0 }, '')).status).toBe(400)
    expect((await call(deps, 'tasks-output', { id: 't1', skipLines: -1 }, '')).status).toBe(400)
  })
})

// A worker showing a permission prompt, read off the hook events the Host already reads for `sessions
// list` (sessionTurn). Read only: nothing here answers it.
// Headless runtime design §4: a session of the Run that waits on its own screen for a person (the Host's marks,
// host/blockedSessions.ts) shows in `runs get` and ends `runs wait` and `runs follow`, the way an open question does.
describe('handleCommand — blocked marks', () => {
  const SINCE = '2026-08-03T23:59:00.000Z'
  const task = (id: string, status: 'dispatched' | 'completed' = 'dispatched') => ({
    id, runId: 'r1', title: id, spec: 's', deps: [], status, consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW
  })
  const dispatch = (id: string, taskId: string, sessionId: string, ended = false) => ({
    id, taskId, provider: 'claude' as const, accountId: 'a1', sessionId, cwd: 'D:/p', specPath: 'D:/p/spec.md',
    startedAt: NOW, workerState: 'ready' as const, retained: false,
    ...(ended ? { outcome: 'succeeded' as const, endedAt: NOW } : {})
  })
  const seeded = (o: { paused?: boolean } = {}): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW }],
    runs: [{ id: 'r1', jobId: 'job_1', ordinal: 1, createdAt: NOW, coordinatorSessionId: 's-coord', ...(o.paused ? { paused: true } : {}) }],
    tasks: [task('t1'), task('t2', 'completed')],
    dispatches: [dispatch('d1', 't1', 's-w1'), dispatch('d2', 't2', 's-old', true)]
  })
  const withBlocks = (blocks: Record<string, { reason: BlockedReason; since: string }>, state = seeded()) => {
    const deps = makeDeps(state)
    return { ...deps, blockedSessions: () => new Map(Object.entries(blocks)) } as typeof deps
  }

  it('runs get lists a blocked worker with its task, and a blocked coordinator', async () => {
    const deps = withBlocks({ 's-w1': { reason: 'consent', since: SINCE }, 's-coord': { reason: 'sign-in', since: SINCE } })
    expect((await call(deps, 'runs-get', { id: 'r1' }, '')).body).toMatchObject({
      id: 'r1',
      blocked: [
        { who: 'worker', taskId: 't1', sessionId: 's-w1', reason: 'consent', since: SINCE },
        { who: 'coordinator', sessionId: 's-coord', reason: 'sign-in', since: SINCE }
      ]
    })
  })

  // Design call 3: the Run's human status reads BLOCKED, and `runs list` is where a status is read
  it('runs list carries the marks too, and leaves them out at none', async () => {
    const deps = withBlocks({ 's-w1': { reason: 'consent', since: SINCE } })
    expect((await call(deps, 'runs-list', {}, '')).body).toMatchObject([{ id: 'r1', blocked: [{ who: 'worker', taskId: 't1', reason: 'consent' }] }])
    expect(((await call(withBlocks({}), 'runs-list', {}, '')).body as object[])[0]).not.toHaveProperty('blocked')
  })

  it('runs get leaves the field out when nothing is blocked, or the Host keeps no marks', async () => {
    expect((await call(withBlocks({}), 'runs-get', { id: 'r1' }, '')).body).not.toHaveProperty('blocked')
    expect((await call(makeDeps(seeded()), 'runs-get', { id: 'r1' }, '')).body).not.toHaveProperty('blocked')
  })

  // Review Focus 5: a mark on a session that is no longer the Run's worker, or on a Run that finished, is not the Run's.
  it('a mark on an ended Dispatch, another Run’s session or a finished Run is not shown', async () => {
    const stale = withBlocks({ 's-old': { reason: 'consent', since: SINCE }, 's-elsewhere': { reason: 'approval', since: SINCE } })
    expect((await call(stale, 'runs-get', { id: 'r1' }, '')).body).not.toHaveProperty('blocked')
    const done: OrchState = { ...seeded(), tasks: [task('t1', 'completed'), task('t2', 'completed')], dispatches: [dispatch('d1', 't1', 's-w1', true), dispatch('d2', 't2', 's-old', true)] }
    const finished = withBlocks({ 's-w1': { reason: 'consent', since: SINCE }, 's-coord': { reason: 'sign-in', since: SINCE } }, done)
    expect((await call(finished, 'runs-get', { id: 'r1' }, '')).body).not.toHaveProperty('blocked')
  })

  it('runs wait ends blocked, with the marks', async () => {
    const deps = withBlocks({ 's-w1': { reason: 'consent', since: SINCE } })
    expect((await call(deps, 'runs-wait', { id: 'r1', timeoutMs: 1000 }, '')).body).toEqual({
      runId: 'r1',
      jobId: 'job_1',
      progress: expect.anything(),
      state: 'blocked',
      blocked: [{ who: 'worker', taskId: 't1', sessionId: 's-w1', reason: 'consent', since: SINCE }]
    })
  })

  // Final review: rolling presses Enter on a rolled session's trust question 400 ms after it sees it. A mark read in that
  // window is gone a second later, and a wait that ended on it would send a script to a person for nothing. A wait ends
  // only on a mark held for BLOCKED_SETTLE_MS; runs get still shows the screen as it is now.
  it('a mark younger than a few seconds shows in runs get but does not end a wait', async () => {
    const fresh = new Date(Date.parse(NOW) - 1000).toISOString()
    const deps = withBlocks({ 's-w1': { reason: 'folder-trust', since: fresh } })
    expect((await call(deps, 'runs-wait', { id: 'r1', timeoutMs: 150 }, '')).body).toMatchObject({ state: 'timeout' })
    expect((await call(deps, 'runs-get', { id: 'r1' }, '')).body).toMatchObject({ blocked: [{ reason: 'folder-trust', since: fresh }] })
  })

  it('an open question and a pause still come first', async () => {
    const asked: OrchState = { ...seeded(), gates: [{ id: 'gat_1', runId: 'r1', taskId: 't1', question: 'q', status: 'open' as const, createdAt: NOW }] }
    const q = withBlocks({ 's-w1': { reason: 'consent', since: SINCE } }, asked)
    expect((await call(q, 'runs-wait', { id: 'r1', timeoutMs: 1000 }, '')).body).toMatchObject({ state: 'waiting' })
    const p = withBlocks({ 's-w1': { reason: 'consent', since: SINCE } }, seeded({ paused: true }))
    expect((await call(p, 'runs-wait', { id: 'r1', timeoutMs: 1000 }, '')).body).toMatchObject({ state: 'paused' })
  })

  it('runs follow ends on a blocked mark with the same ending', async () => {
    const deps = withBlocks({ 's-w1': { reason: 'approval', since: SINCE } })
    const r = (await call(deps, 'runs-follow', { id: 'r1', seen: 999, waitMs: 1000 }, '')).body as { ending: unknown }
    expect(r.ending).toMatchObject({ state: 'blocked', blocked: [{ who: 'worker', taskId: 't1', reason: 'approval' }] })
  })
})

describe('handleCommand — waitingForApproval', () => {
  const task = (id: string) => ({
    id,
    runId: 'r1',
    title: id,
    spec: 's',
    deps: [],
    status: 'dispatched' as const,
    consecutiveFailures: 0,
    createdAt: NOW,
    updatedAt: NOW
  })
  const dispatch = (id: string, taskId: string, sessionId: string, ended = false) => ({
    id,
    taskId,
    provider: 'claude' as const,
    accountId: 'a1',
    sessionId,
    cwd: 'D:/p',
    specPath: 'D:/p/spec.md',
    startedAt: `2026-10-01T00:00:0${id.slice(-1)}.000Z`,
    workerState: 'ready' as const,
    retained: false,
    ...(ended ? { outcome: 'failed' as const, endedAt: NOW } : {})
  })
  const seeded = (): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW }],
    runs: [{ id: 'r1', jobId: 'job_1', ordinal: 1, createdAt: NOW }],
    tasks: [task('t1'), task('t2'), task('t3')],
    dispatches: [
      dispatch('d1', 't1', 's-closed', true),
      dispatch('d2', 't1', 's-perm'),
      dispatch('d3', 't2', 's-question'),
      dispatch('d4', 't3', 's-perm2')
    ]
  })
  type Turn = { alive: boolean; state: 'working' | 'waiting' | 'unknown'; prompt: 'permission' | 'question' | null }
  const withTurns = (turns: Record<string, Turn | null>, state = seeded()) => {
    const deps = makeDeps(state)
    const sessionTurn = vi.fn(async (id: string) => turns[id] ?? null)
    return { deps: { ...deps, sessionTurn } as typeof deps, sessionTurn }
  }
  const perm: Turn = { alive: true, state: 'waiting', prompt: 'permission' }

  it('marks the open attempt whose session shows a permission prompt, and only that one', async () => {
    const { deps, sessionTurn } = withTurns({ 's-closed': perm, 's-perm': perm })
    const r = await call(deps, 'tasks-get', { id: 't1' }, '')
    const attempts = (r.body as { attempts: Array<Record<string, unknown>> }).attempts
    expect(attempts.map((a) => [a.id, a.waitingForApproval])).toEqual([
      ['d1', undefined],
      ['d2', true]
    ])
    // The closed attempt's session is not asked: it is not this Task's worker any more.
    expect(sessionTurn).not.toHaveBeenCalledWith('s-closed')
  })

  it('does not mark a question or a turn that ended', async () => {
    const { deps } = withTurns({
      's-question': { alive: true, state: 'waiting', prompt: 'question' },
      's-perm': { alive: true, state: 'waiting', prompt: null }
    })
    for (const id of ['t1', 't2']) {
      const attempts = ((await call(deps, 'tasks-get', { id }, '')).body as { attempts: Array<Record<string, unknown>> }).attempts
      expect(attempts.some((a) => 'waitingForApproval' in a), id).toBe(false)
    }
  })

  it('runs get counts the Tasks waiting on an approval, and leaves the field out at none', async () => {
    const both = withTurns({ 's-perm': perm, 's-perm2': perm, 's-question': { alive: true, state: 'waiting', prompt: 'question' } })
    expect((await call(both.deps, 'runs-get', { id: 'r1' }, '')).body).toMatchObject({ id: 'r1', waitingForApproval: 2 })
    const none = withTurns({})
    expect((await call(none.deps, 'runs-get', { id: 'r1' }, '')).body).not.toHaveProperty('waitingForApproval')
  })

  it('says nothing where the caller cannot read sessions (not the Host)', async () => {
    const deps = makeDeps(seeded())
    expect((await call(deps, 'runs-get', { id: 'r1' }, '')).body).not.toHaveProperty('waitingForApproval')
    const attempts = ((await call(deps, 'tasks-get', { id: 't1' }, '')).body as { attempts: Array<Record<string, unknown>> }).attempts
    expect(attempts.some((a) => 'waitingForApproval' in a)).toBe(false)
  })

  it('a session that cannot be read is not waiting, and the read still answers', async () => {
    const deps = makeDeps(seeded())
    const failing = { ...deps, sessionTurn: vi.fn(async () => Promise.reject(new Error('gone'))) } as typeof deps
    expect((await call(failing, 'runs-get', { id: 'r1' }, '')).status).toBe(200)
    expect((await call(failing, 'tasks-get', { id: 't1' }, '')).status).toBe(200)
  })
})

// e2e 2026-10-01 second run: `runs stop` answered `stopped: 0` and left the coordinator session
// running, so `host stop` refused and an MCP client had no way to end it. The user's decision: a stop
// stops the coordinator too, and a resume brings one back for a Job that has a coordinator account.
describe('runs stop and runs resume with a coordinator', () => {
  const coordDeps = () => {
    const stopped: string[] = []
    const reasons: Array<string | undefined> = []
    const deps = makeDeps()
    const startCoordinator = vi.fn(async (a: { runId: string; brief: string }) => ({ sessionId: `coord-${a.runId}` }))
    Object.assign(deps, {
      listAccounts: () => [{ id: 'accA', label: 'A', provider: 'claude' as const }],
      startCoordinator,
      stopCoordinator: async (sessionId: string, reason?: string) => {
        stopped.push(sessionId)
        reasons.push(reason)
      }
    })
    return Object.assign(deps, { startCoordinator, stopped, reasons })
  }
  /** A Job with a coordinator account, run once: its Run has coordinator `coord-<runId>`. */
  const coordinatedRun = async (deps: OrchServerDeps): Promise<string> => {
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAccount: 'accA' })
    const jobId = (r.body as { id: string }).id
    expect((await call(deps, 'run-start', { run: jobId })).status).toBe(200)
    return deps.getState().runs.find((x) => x.jobId === jobId)!.id
  }
  const exited = async (deps: OrchServerDeps, sessionId: string): Promise<void> => {
    const released = coordinatorReleaseOf(deps.getState(), sessionId, 0)
    if (released) await deps.setState(released.state)
  }

  it('runs stop stops the Run coordinator and says so', async () => {
    const deps = coordDeps()
    const runId = await coordinatedRun(deps)
    const r = await call(deps, 'runs-stop', { id: runId })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ runId, stopped: 0, paused: true, coordinatorStopped: true })
    expect(deps.stopped).toEqual([`coord-${runId}`])
    expect(deps.reasons).toEqual(['the run was stopped'])
    // The slot is kept, marked, until the exit release confirms the stop (retireCoordinator, L1).
    const run = deps.getState().runs.find((x) => x.id === runId)!
    expect(run.paused).toBe(true)
    expect(run.coordinatorStopPending).toBeDefined()
  })

  it('runs stop of a Run with no coordinator says coordinatorStopped: false', async () => {
    const deps = coordDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    const r = await call(deps, 'runs-stop', { id: runId })
    expect(r.body).toMatchObject({ runId, paused: true, coordinatorStopped: false })
    expect(deps.stopped).toEqual([])
  })

  it('runs resume brings the coordinator back once the stopped one is gone', async () => {
    const deps = coordDeps()
    const runId = await coordinatedRun(deps)
    await call(deps, 'runs-stop', { id: runId })
    await exited(deps, `coord-${runId}`)
    expect(deps.getState().runs.find((x) => x.id === runId)?.coordinatorSessionId).toBeUndefined()
    const r = await call(deps, 'runs-resume', { id: runId })
    expect(r.status).toBe(200)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(2)
    expect(deps.startCoordinator.mock.calls[1][0]).toMatchObject({ runId, accountId: 'accA' })
    // The new coordinator joins part-way, which its TAKE STOCK section covers.
    expect(deps.startCoordinator.mock.calls[1][0].brief).toContain('TAKE STOCK BEFORE YOU START ANYTHING')
    const run = deps.getState().runs.find((x) => x.id === runId)!
    expect(run.paused).toBeUndefined()
    expect(run.coordinatorSessionId).toBe(`coord-${runId}`)
    expect(r.body).toMatchObject({ id: runId, coordinatorSessionId: `coord-${runId}` })
  })

  // Review fix round 1, I2: for EXIT_DEFER_MS and the process exit after `runs stop`, the slot still
  // names the stopped session. A resume then dropped the mark, started nothing, and left the Run
  // running with no coordinator once that session went.
  it('runs resume while the stopped coordinator has not exited is a 409 and changes nothing', async () => {
    const deps = Object.assign(coordDeps(), { resumeStopWaitMs: 120 })
    const runId = await coordinatedRun(deps)
    await call(deps, 'runs-stop', { id: runId })
    const before = deps.getState().runs.find((x) => x.id === runId)!
    const r = await call(deps, 'runs-resume', { id: runId })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('the coordinator is still stopping; try again in a moment')
    expect(r.body).toMatchObject({ code: 'BUSY' })
    expect(deps.getState().runs.find((x) => x.id === runId)).toEqual(before)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(1)
  })

  it('runs resume waits for the stopped coordinator to exit, then starts a new one', async () => {
    const deps = Object.assign(coordDeps(), { resumeStopWaitMs: 5_000 })
    const runId = await coordinatedRun(deps)
    await call(deps, 'runs-stop', { id: runId })
    setTimeout(() => void exited(deps, `coord-${runId}`), 100)
    const r = await call(deps, 'runs-resume', { id: runId })
    expect(r.status).toBe(200)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(2)
    const run = deps.getState().runs.find((x) => x.id === runId)!
    expect(run.paused).toBeUndefined()
    expect(run.coordinatorSessionId).toBe(`coord-${runId}`)
  })

  it('runs resume of a Job without a coordinator account starts no coordinator', async () => {
    const deps = coordDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const runId = deps.getState().runs[0].id
    await call(deps, 'runs-stop', { id: runId })
    expect((await call(deps, 'runs-resume', { id: runId })).status).toBe(200)
    expect(deps.startCoordinator).not.toHaveBeenCalled()
  })

  it('runs resume of a Run that is not paused starts nothing', async () => {
    const deps = coordDeps()
    const runId = await coordinatedRun(deps)
    await exited(deps, `coord-${runId}`)
    expect((await call(deps, 'runs-resume', { id: runId })).status).toBe(200)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(1)
  })
})

// e2e 2026-10-01 second run: after stop_run, get_run read `paused: true` beside `outcome: "running"`.
// A paused Run reads `paused` as its outcome, the JOB_STATES word stateWord already gives it.
describe('a paused Run reads paused', () => {
  const stoppedRun = async (): Promise<{ deps: OrchServerDeps; runId: string; jobId: string }> => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    const run = deps.getState().runs[0]
    expect((await call(deps, 'runs-stop', { id: run.id })).status).toBe(200)
    return { deps, runId: run.id, jobId: run.jobId }
  }

  it('runs get, runs list and jobs get say outcome: paused', async () => {
    const { deps, runId, jobId } = await stoppedRun()
    expect((await call(deps, 'runs-get', { id: runId })).body).toMatchObject({ paused: true, outcome: 'paused' })
    expect((await call(deps, 'runs-list', {})).body).toEqual([expect.objectContaining({ id: runId, outcome: 'paused' })])
    expect((await call(deps, 'jobs-get', { id: jobId })).body).toMatchObject({ outcome: 'paused', run: { outcome: 'paused' } })
  })

  it('jobs list --status paused finds it, and --status running does not', async () => {
    const { deps, jobId } = await stoppedRun()
    expect(((await call(deps, 'jobs-list', { status: 'paused' })).body as Array<{ id: string }>).map((j) => j.id)).toEqual([jobId])
    expect((await call(deps, 'jobs-list', { status: 'running' })).body).toEqual([])
  })

  it('resumed, it reads running again', async () => {
    const { deps, runId } = await stoppedRun()
    expect((await call(deps, 'runs-resume', { id: runId })).body).toMatchObject({ outcome: 'running' })
  })
})

// MCP P2-B: the three GitHub reads, answered by the Host over the user's gh. The runner here is a
// fake keyed by argv; nothing in these tests runs a real gh.
describe('handleCommand — github-pr, github-ci and github-issue', () => {
  const WT = 'D:/wt/a'
  const info = { id: 'w1', repoPath: 'D:/repo', path: WT, name: 'a', branch: 'u/a', baseRef: 'origin/main', createdAt: NOW }
  const prRow = (over: Record<string, unknown> = {}) => ({
    number: 12, title: 'Add a', state: 'OPEN', isDraft: true, url: 'https://github.com/o/r/pull/12', headRefName: 'u/a', statusCheckRollup: [], ...over
  })
  const PR_LIST = 'pr list --head u/a --state all --limit 5 --json number,title,state,isDraft,url,headRefName,statusCheckRollup'
  const CHECKS = (n: number) => `pr checks ${n} --json name,state,bucket,link,workflow,startedAt,completedAt`
  const checkRow = {
    name: 'build', state: 'FAILURE', bucket: 'fail', link: 'https://github.com/o/r/actions/runs/77/job/1',
    workflow: 'CI', startedAt: '2026-10-01T00:00:00Z', completedAt: '2026-10-01T00:05:00Z'
  }
  const issueJson = {
    number: 5, title: 'Broken', body: 'It breaks', state: 'open', labels: [{ name: 'bug' }], user: { login: 'pk' },
    author_association: 'OWNER', html_url: 'https://github.com/o/r/issues/5'
  }
  /** A gh that answers by argv and records every call; an argv it was not given fails as gh would. */
  const fakeGh = (answers: Record<string, Partial<GhResult>>) => {
    const calls: { args: string[]; cwd: string }[] = []
    const run = async (args: string[], cwd: string): Promise<GhResult> => {
      calls.push({ args, cwd })
      const a = answers[args.join(' ')]
      return a
        ? { ok: true, stdout: '', stderr: '', ...a }
        : { ok: false, stdout: '', stderr: `unexpected gh call: ${args.join(' ')}`, exitCode: 1 }
    }
    return { run, calls }
  }
  const setup = (answers: Record<string, Partial<GhResult>>, run: Partial<JobRun> = { worktree: WT }) => {
    const reg = ensureProject(emptyState(), { path: 'D:/repo', now: NOW })
    const state: OrchState = {
      ...reg.state,
      jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/repo', createdAt: NOW }],
      runs: [{ id: 'r1', jobId: 'job_1', ordinal: 1, createdAt: NOW, ...run } as JobRun]
    }
    const deps = makeDeps(state)
    const gh = fakeGh(answers)
    const unexpected = (name: string) => async (): Promise<never> => {
      throw new Error(`${name} was not expected`)
    }
    deps.github = {
      run: gh.run,
      worktreeOf: (p) => (p === WT ? info : null),
      createPr: unexpected('createPr'),
      readCommits: unexpected('readCommits'),
      isClean: unexpected('isClean')
    }
    return { deps, gh, projectId: reg.project.id, projectPath: reg.project.path }
  }

  it('github-pr with a run reads the PR of its worktree branch, in the worktree', async () => {
    const { deps, gh } = setup({ [PR_LIST]: { stdout: JSON.stringify([prRow()]) } })
    const r = await call(deps, 'github-pr', { run: 'r1' }, '')
    expect(r).toEqual({
      status: 200,
      body: { branch: 'u/a', pr: { number: 12, title: 'Add a', state: 'open', isDraft: true, url: 'https://github.com/o/r/pull/12', checks: null } }
    })
    expect(gh.calls.map((c) => c.cwd)).toEqual([WT])
  })

  // GitHub lifecycle G3c2 (design §8 Actions): a bound Run's PR is the one it is bound to, not the newest of its branch
  it('github-pr with a bound run reads the pull request it is bound to, in its repository', async () => {
    const binding = { repository: 'o/r', number: 12, url: 'https://github.com/o/r/pull/12', baseBranch: 'main', headBranch: 'u/a', createdByAstera: true, boundAt: NOW }
    const VIEW = 'pr view 12 --repo o/r --json number,title,state,isDraft,url,headRefName,statusCheckRollup,baseRefName'
    const { deps, gh } = setup({ [VIEW]: { stdout: JSON.stringify(prRow()) } }, { worktree: WT, githubState: { binding, log: [], seq: 0 } })
    const r = await call(deps, 'github-pr', { run: 'r1' }, '')
    expect(r).toEqual({
      status: 200,
      body: { branch: 'u/a', pr: { number: 12, title: 'Add a', state: 'open', isDraft: true, url: 'https://github.com/o/r/pull/12', checks: null } }
    })
    expect(gh.calls.map((c) => c.args.slice(0, 3).join(' '))).toEqual(['pr view 12'])
  })

  it('github-pr with a project and a branch reads in the project root; no PR is pr: null', async () => {
    const { deps, gh, projectId, projectPath } = setup({ [PR_LIST]: { stdout: '[]' } })
    const r = await call(deps, 'github-pr', { project: projectId, branch: 'u/a' }, '')
    expect(r).toEqual({ status: 200, body: { branch: 'u/a', pr: null } })
    expect(gh.calls.map((c) => c.cwd)).toEqual([projectPath])
    expect((await call(deps, 'github-pr', { project: projectId }, '')).status).toBe(400)
  })

  it('run and project: exactly one of the two (400); an unknown one is 404; gh is not run', async () => {
    const { deps, gh, projectId } = setup({})
    expect((await call(deps, 'github-pr', {}, '')).status).toBe(400)
    expect((await call(deps, 'github-pr', { run: 'r1', project: projectId, branch: 'b' }, '')).status).toBe(400)
    expect((await call(deps, 'github-pr', { run: 'nope' }, '')).status).toBe(404)
    expect((await call(deps, 'github-pr', { project: 'nope', branch: 'b' }, '')).status).toBe(404)
    expect((await call(deps, 'github-issue', { project: 'nope', number: 5 }, '')).status).toBe(404)
    expect(gh.calls).toEqual([])
  })

  it('a Run with no worktree, or one the registry no longer knows, has no branch of its own (409); gh is not run', async () => {
    for (const run of [{}, { worktree: 'D:/wt/gone' }]) {
      const { deps, gh } = setup({}, run)
      for (const cmd of ['github-pr', 'github-ci']) {
        const r = await call(deps, cmd, { run: 'r1' }, '')
        expect(r).toEqual({ status: 409, body: { error: 'This Run has no branch of its own' } })
      }
      expect(gh.calls).toEqual([])
    }
  })

  // The github-pr form of this test stops at github-pr's own --branch 400; github-ci with no --pr
  // reaches githubTarget, so these are its 400s.
  it('githubTarget: run and project both given, or either one empty, is 400; gh is not run', async () => {
    const { deps, gh, projectId } = setup({})
    expect(await call(deps, 'github-ci', { run: 'r1', project: projectId }, '')).toEqual({
      status: 400,
      body: { error: 'give exactly one of --run (a Run id) or --project (a project id)' }
    })
    expect(await call(deps, 'github-ci', { run: '' }, '')).toEqual({
      status: 400,
      body: { error: '--run needs a value: a Run id' }
    })
    expect(await call(deps, 'github-ci', { project: '' }, '')).toEqual({
      status: 400,
      body: { error: '--project needs a value: a project id (from `projects list`)' }
    })
    expect(gh.calls).toEqual([])
  })

  it('a Host that has not loaded its worktree registry says so for a Run, rather than "no branch of its own"', async () => {
    const { deps, gh, projectId } = setup({ 'api repos/{owner}/{repo}/issues/5': { stdout: JSON.stringify(issueJson) } })
    deps.github = { ...deps.github!, worktreeOf: undefined }
    for (const cmd of ['github-pr', 'github-ci']) {
      expect(await call(deps, cmd, { run: 'r1' }, '')).toEqual({
        status: 409,
        body: { error: "This Host has not loaded its worktree registry (it starts no sessions), so it cannot find a Run's branch" }
      })
    }
    expect(gh.calls).toEqual([])
    // Project-scoped commands need no registry.
    expect((await call(deps, 'github-issue', { project: projectId, number: 5 }, '')).status).toBe(200)
  })

  it("github-ci with a run whose PR lookup fails answers ghRefusal's status, and the checks are not read", async () => {
    const { deps, gh } = setup({ [PR_LIST]: { ok: false, stderr: 'dial tcp: lookup api.github.com: no such host' } })
    expect(await call(deps, 'github-ci', { run: 'r1' }, '')).toEqual({
      status: 502,
      body: { error: 'Could not reach GitHub: dial tcp: lookup api.github.com: no such host' }
    })
    expect(gh.calls).toHaveLength(1)
  })

  it("without the github dep the three answer 409: they are the Host's", async () => {
    const deps = makeDeps()
    const asked: [string, Record<string, unknown>][] = [
      ['github-pr', { run: 'r1' }],
      ['github-ci', { run: 'r1' }],
      ['github-issue', { project: 'p1', number: 5 }]
    ]
    for (const [cmd, args] of asked) {
      const r = await call(deps, cmd, args, '')
      expect(r.status).toBe(409)
      expect((r.body as { error: string }).error).toMatch(/answered by the Astera Host/)
    }
  })

  it('github-ci with a run finds its PR, then reads the checks; a failing check is a result', async () => {
    const { deps, gh } = setup({
      [PR_LIST]: { stdout: JSON.stringify([prRow()]) },
      [CHECKS(12)]: { ok: false, exitCode: 1, stdout: JSON.stringify([checkRow]) }
    })
    const r = await call(deps, 'github-ci', { run: 'r1' }, '')
    expect(r).toEqual({ status: 200, body: { pr: 12, checks: [{ ...checkRow, runId: 77 }] } })
    expect(gh.calls.map((c) => c.cwd)).toEqual([WT, WT])
  })

  // GitHub lifecycle G2 (inventory I-§12.4): a lifecycle Run reads the PR it is bound to, never a branch lookup that can
  // land on a closed PR of the same branch
  it('github-ci with a lifecycle Run reads the pull request it is bound to, without looking the branch up', async () => {
    const binding = { repository: 'o/r', number: 34, url: 'https://github.com/o/r/pull/34', baseBranch: 'develop', headBranch: 'u/a', createdByAstera: false, boundAt: NOW }
    const { deps, gh } = setup({ [`${CHECKS(34)} --repo o/r`]: { stdout: JSON.stringify([checkRow]) } }, { worktree: WT, githubState: { binding, log: [], seq: 0 } })
    const r = await call(deps, 'github-ci', { run: 'r1' }, '')
    expect(r).toMatchObject({ status: 200, body: { pr: 34 } })
    expect(gh.calls.map((c) => c.args.join(' '))).toEqual([`${CHECKS(34)} --repo o/r`])
  })

  // design §8 (closes inventory I-§12.4): a bound Run reads the logs of its pull request's checks only
  it('github-ci refuses a bound Run the log of a CI run that no check of its pull request ran', async () => {
    const binding = { repository: 'o/r', number: 34, url: 'https://github.com/o/r/pull/34', baseBranch: 'develop', headBranch: 'u/a', createdByAstera: false, boundAt: NOW }
    const { deps, gh } = setup({ [`${CHECKS(34)} --repo o/r`]: { stdout: JSON.stringify([checkRow]) } }, { worktree: WT, githubState: { binding, log: [], seq: 0 } })
    const r = await call(deps, 'github-ci', { run: 'r1', log: 78 }, '')
    expect(r).toEqual({ status: 409, body: { error: 'CI run 78 ran no check of pull request #34, the one this Run is bound to' } })
    expect(gh.calls).toHaveLength(1)
  })

  // G2 final review M10: a checkout with an `upstream` remote makes gh pick another repository's PR of that number
  it('github-ci reads a bound Run’s checks and log in the bound repository, on any host', async () => {
    const binding = { repository: 'o/r', host: 'ghe.example', number: 34, url: 'https://ghe.example/o/r/pull/34', baseBranch: 'develop', headBranch: 'u/a', createdByAstera: false, boundAt: NOW }
    const { deps, gh } = setup(
      {
        [`${CHECKS(34)} --repo ghe.example/o/r`]: { stdout: JSON.stringify([checkRow]) },
        'run view 77 --log-failed --repo ghe.example/o/r': { stdout: 'not ok 1' }
      },
      { worktree: WT, githubState: { binding, log: [], seq: 0 } }
    )
    const r = await call(deps, 'github-ci', { run: 'r1', log: 77 }, '')
    expect(r).toMatchObject({ status: 200, body: { pr: 34, log: { runId: 77, text: 'not ok 1' } } })
    expect(gh.calls.map((c) => c.args.join(' '))).toEqual([`${CHECKS(34)} --repo ghe.example/o/r`, 'run view 77 --log-failed --repo ghe.example/o/r'])
  })

  // G2 Review Focus 2: the log answer is redacted in the Host, whatever surface asked
  it('github-ci redacts a secret in the failed log it answers', async () => {
    const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
    const { deps, projectId } = setup({
      [CHECKS(12)]: { stdout: JSON.stringify([checkRow]) },
      'run view 77 --log-failed': { stdout: `export TOKEN=${token}\nnot ok 1` }
    })
    const r = await call(deps, 'github-ci', { project: projectId, pr: 12, log: 77 }, '')
    expect(JSON.stringify(r.body)).not.toContain(token)
  })

  it("github-ci with a run whose branch has no PR is 409, and the checks are not read", async () => {
    const { deps, gh } = setup({ [PR_LIST]: { stdout: '[]' } })
    const r = await call(deps, 'github-ci', { run: 'r1' }, '')
    expect(r).toEqual({ status: 409, body: { error: "This Run's branch has no pull request" } })
    expect(gh.calls).toHaveLength(1)
  })

  it('github-ci with a project, a pr and log returns the failed log tail', async () => {
    const long = 'x'.repeat(9000) + '\nlast line'
    const { deps, gh, projectId, projectPath } = setup({
      [CHECKS(12)]: { stdout: JSON.stringify([checkRow]) },
      'run view 77 --log-failed': { stdout: long }
    })
    const r = await call(deps, 'github-ci', { project: projectId, pr: 12, log: 77 }, '')
    expect(r.status).toBe(200)
    const body = r.body as { pr: number; checks: unknown[]; log: { runId: number; text: string; cut: boolean } }
    expect(body.pr).toBe(12)
    expect(body.checks).toHaveLength(1)
    expect(body.log.runId).toBe(77)
    expect(body.log.cut).toBe(true)
    expect(body.log.text.endsWith('last line')).toBe(true)
    expect(body.log.text.length).toBeLessThanOrEqual(8000)
    expect(gh.calls.every((c) => c.cwd === projectPath)).toBe(true)
    expect((await call(deps, 'github-ci', { project: projectId }, '')).status).toBe(400)
    expect((await call(deps, 'github-ci', { project: projectId, pr: 12, log: 0 }, '')).status).toBe(400)
  })

  it('github-issue reads one issue of the project', async () => {
    const { deps, gh, projectId, projectPath } = setup({ 'api repos/{owner}/{repo}/issues/5': { stdout: JSON.stringify(issueJson) } })
    const r = await call(deps, 'github-issue', { project: projectId, number: 5 }, '')
    expect(r).toEqual({
      status: 200,
      body: {
        number: 5, title: 'Broken', body: 'It breaks', state: 'open', labels: ['bug'], author: 'pk',
        authorAssociation: 'OWNER', url: 'https://github.com/o/r/issues/5', isPullRequest: false
      }
    })
    expect(gh.calls.map((c) => c.cwd)).toEqual([projectPath])
    expect((await call(deps, 'github-issue', { project: projectId }, '')).status).toBe(400)
    expect((await call(deps, 'github-issue', { number: 5 }, '')).status).toBe(400)
  })

  it('gh failures: not installed and not logged in are 409, not found is 404, the rest 502', async () => {
    const ask = async (a: Partial<GhResult>) => {
      const { deps, projectId } = setup({ 'api repos/{owner}/{repo}/issues/5': { ok: false, ...a } })
      return call(deps, 'github-issue', { project: projectId, number: 5 }, '')
    }
    expect(await ask({ spawnError: 'ENOENT' })).toEqual({
      status: 409,
      body: { error: "GitHub CLI (gh) is not installed or not on the Astera Host's PATH" }
    })
    expect(await ask({ stderr: 'To get started with GitHub CLI, please run:  gh auth login' })).toEqual({
      status: 409,
      body: { error: 'gh is not logged in: run `gh auth login`' }
    })
    expect((await ask({ stderr: 'gh: Not Found (HTTP 404)' })).status).toBe(404)
    expect(await ask({ stderr: 'dial tcp: lookup api.github.com: no such host' })).toEqual({
      status: 502,
      body: { error: 'Could not reach GitHub: dial tcp: lookup api.github.com: no such host' }
    })
  })

  // Ruling 2: gh's GraphQL wording for a missing pull request or issue is a 404 from these commands too.
  it('GraphQL "Could not resolve to a PullRequest" is 404', async () => {
    const { deps, projectId } = setup({
      [CHECKS(999)]: { ok: false, exitCode: 1, stderr: 'GraphQL: Could not resolve to a PullRequest with the number of 999. (repository.pullRequest)' }
    })
    const r = await call(deps, 'github-ci', { project: projectId, pr: 999 }, '')
    expect(r.status).toBe(404)
    expect((r.body as { error: string }).error).toMatch(/Could not resolve to a PullRequest/)
  })

  describe('the writes: github-pr-create, github-ci-rerun and jobs-create-from-issue', () => {
    const PR_URL = 'https://github.com/o/r/pull/13'
    const task = (status: Task['status'], over: Partial<Task> = {}): Task =>
      ({ id: `t_${status}_${Math.random()}`, runId: 'r1', title: 't', spec: 's', deps: [], status, consecutiveFailures: 0, ...over }) as Task
    /** The three write-side members of the github dep, each recording what it was asked. */
    const writes = (o: {
      commits?: CommitSummary[]
      changed?: number | Error
      created?: PrCreateResult
    } = {}) => {
      const asked = { createPr: [] as PrCreateRequest[], readCommits: [] as [string, string][], isClean: [] as string[] }
      return {
        asked,
        dep: {
          createPr: async (req: PrCreateRequest) => {
            asked.createPr.push(req)
            return o.created ?? { ok: true as const, url: PR_URL }
          },
          readCommits: async (wt: string, base: string) => {
            asked.readCommits.push([wt, base])
            return o.commits ?? [{ subject: 'Add a', body: 'Because a was missing' }]
          },
          isClean: async (wt: string) => {
            asked.isClean.push(wt)
            if (o.changed instanceof Error) throw o.changed
            return { changedCount: o.changed ?? 0 }
          }
        }
      }
    }
    /** A Run with a worktree, its Tasks in `tasks`, and the write fakes over `setup`'s gh. */
    const prSetup = async (
      w: Parameters<typeof writes>[0] = {},
      tasks: Task[] = [task('completed')],
      run: Partial<JobRun> = { worktree: WT }
    ) => {
      const base = setup({}, run)
      await base.deps.setState({ ...base.deps.getState(), tasks })
      const fakes = writes(w)
      base.deps.github = { ...base.deps.github!, ...fakes.dep }
      return { ...base, asked: fakes.asked }
    }

    it('github-pr-create with defaults opens a draft PR titled by the one commit, pushing a branch with no upstream', async () => {
      const { deps, asked, gh } = await prSetup()
      expect(await call(deps, 'github-pr-create', { run: 'r1' }, '')).toEqual({
        status: 200,
        body: { url: PR_URL, draft: true, pushed: true }
      })
      expect(asked.isClean).toEqual([WT])
      expect(asked.readCommits).toEqual([[WT, 'origin/main']])
      expect(asked.createPr).toEqual([
        {
          worktreePath: WT, repoPath: 'D:/repo', branch: 'u/a', base: 'origin/main',
          title: 'Add a', body: 'Because a was missing', draft: true, needsPush: true
        }
      ])
      expect(gh.calls).toEqual([])
    })

    // Ruling 12: a branch ahead of a live upstream would otherwise open its PR from the stale remote
    // head. The push is never forced, so an up-to-date branch is a no-op and a diverged one is rejected.
    it('github-pr-create asks for the push whatever the branch upstream is', async () => {
      const { deps, asked } = await prSetup()
      expect((await call(deps, 'github-pr-create', { run: 'r1' }, '')).body).toEqual({ url: PR_URL, draft: true, pushed: true })
      expect(asked.createPr[0].needsPush).toBe(true)
    })

    it('github-pr-create takes the title, body, draft and base it is given; several commits default to the branch name', async () => {
      const commits = [{ subject: 'two', body: '' }, { subject: 'one', body: '' }]
      const given = await prSetup({ commits })
      const r = await call(given.deps, 'github-pr-create', { run: 'r1', title: 'T', body: 'B', draft: false, base: 'dev' }, '')
      expect(r).toEqual({ status: 200, body: { url: PR_URL, draft: false, pushed: true } })
      expect(given.asked.readCommits).toEqual([[WT, 'dev']])
      expect(given.asked.createPr[0]).toMatchObject({ title: 'T', body: 'B', draft: false, base: 'dev' })
      const filled = await prSetup({ commits })
      await call(filled.deps, 'github-pr-create', { run: 'r1' }, '')
      expect(filled.asked.createPr[0]).toMatchObject({ title: 'u/a', body: '- two\n- one' })
    })

    // Ruling 1: "finished" is the outcome `runs-get` answers (runView). completed and failed are
    // terminal; running (no Tasks yet, a Task still open, a failed Task with retries left) and paused
    // are not.
    it("github-pr-create refuses a Run runs-get does not call finished (409), and touches nothing", async () => {
      const working: [string, Task[], Partial<JobRun>][] = [
        ['no Tasks yet', [], { worktree: WT }],
        ['a Task still dispatched', [task('completed'), task('dispatched')], { worktree: WT }],
        ['a failed Task with retries left', [task('failed', { consecutiveFailures: 1 })], { worktree: WT }]
      ]
      for (const [why, tasks, run] of working) {
        const { deps, asked, gh } = await prSetup({}, tasks, run)
        expect(await call(deps, 'github-pr-create', { run: 'r1' }, ''), why).toEqual({
          status: 409,
          body: { error: 'This Run is still working' }
        })
        expect(asked, why).toEqual({ createPr: [], readCommits: [], isClean: [] })
        expect(gh.calls, why).toEqual([])
      }
      const finished: [string, Task[]][] = [
        ['completed', [task('completed')]],
        ['failed for good', [task('completed'), task('failed', { consecutiveFailures: FAILURE_LIMIT })]]
      ]
      for (const [why, tasks] of finished) {
        const { deps } = await prSetup({}, tasks)
        expect((await call(deps, 'runs-get', { id: 'r1' }, '')).body, why).toMatchObject({ outcome: why === 'completed' ? 'completed' : 'failed' })
        expect((await call(deps, 'github-pr-create', { run: 'r1' }, '')).status, why).toBe(200)
      }
    })

    // runs-get answers `paused` for it whatever its Tasks say, and "still working" would be wrong when they
    // are all finished.
    it('github-pr-create refuses a paused Run with its own 409, even when its Tasks are all finished', async () => {
      const { deps, asked, gh } = await prSetup({}, [task('completed')], { worktree: WT, paused: true })
      expect(await call(deps, 'github-pr-create', { run: 'r1' }, '')).toEqual({
        status: 409,
        body: { error: 'This Run is paused; resume it first' }
      })
      expect(asked.createPr).toEqual([])
      expect(asked.isClean).toEqual([])
      expect(gh.calls).toEqual([])
    })

    it('github-pr-create refuses a dirty worktree, naming the count (409), and a branch with no commits (409)', async () => {
      const dirty = await prSetup({ changed: 3 })
      expect(await call(dirty.deps, 'github-pr-create', { run: 'r1' }, '')).toEqual({
        status: 409,
        body: { error: "The Run's worktree has 3 uncommitted changes" }
      })
      expect(dirty.asked.createPr).toEqual([])
      const empty = await prSetup({ commits: [] })
      expect(await call(empty.deps, 'github-pr-create', { run: 'r1', title: 'T', body: 'B' }, '')).toEqual({
        status: 409,
        body: { error: "The Run's branch adds no commits" }
      })
      expect(empty.asked.createPr).toEqual([])
    })

    it("github-pr-create: a worktree git cannot read is 409 with git's words; nothing is created", async () => {
      const { deps, asked } = await prSetup({ changed: new Error('GIT_REMOVE_FAILED: status check failed (not a git repository)') })
      expect(await call(deps, 'github-pr-create', { run: 'r1' }, '')).toEqual({
        status: 409,
        body: { error: "Could not read the Run's worktree: status check failed (not a git repository)" }
      })
      expect(asked.createPr).toEqual([])
    })

    it("github-pr-create failures: exists keeps gh's message with the URL, rejected says so, the rest map as the reads do", async () => {
      const failed = async (kind: string, detail: string, stage: 'push' | 'create' = 'create') => {
        const { deps } = await prSetup({ created: { ok: false, stage, kind, detail, pushed: stage === 'create' } as PrCreateResult })
        return call(deps, 'github-pr-create', { run: 'r1' }, '')
      }
      const exists = 'a pull request for branch "u/a" into branch "main" already exists:\nhttps://github.com/o/r/pull/9'
      expect(await failed('exists', exists)).toEqual({ status: 409, body: { error: exists, pushed: true } })
      expect(await failed('rejected', '! [rejected] u/a -> u/a (fetch first)', 'push')).toEqual({
        status: 409,
        body: { error: 'The push was rejected', pushed: false }
      })
      expect(await failed('auth', 'To get started with GitHub CLI, please run:  gh auth login')).toEqual({
        status: 409,
        body: { error: 'gh is not logged in: run `gh auth login`', pushed: true }
      })
      expect(await failed('network', 'dial tcp: lookup api.github.com: no such host')).toEqual({
        status: 502,
        body: { error: 'Could not reach GitHub: dial tcp: lookup api.github.com: no such host', pushed: true }
      })
    })

    it('github-pr-create with gh not installed answers the not-installed sentence (409)', async () => {
      const { deps } = await prSetup({
        created: { ok: false, stage: 'create', kind: 'other', detail: '', pushed: true, spawnError: 'ENOENT' }
      })
      expect(await call(deps, 'github-pr-create', { run: 'r1' }, '')).toEqual({
        status: 409,
        body: { error: "GitHub CLI (gh) is not installed or not on the Astera Host's PATH", pushed: true }
      })
    })

    // parseArgs keeps flag values as strings, so `--draft false` typed on the command line is 'false'.
    it('github-pr-create takes draft as a boolean or the strings true and false; anything else is 400', async () => {
      for (const [given, draft] of [[false, false], ['false', false], ['true', true], [true, true]] as const) {
        const { deps, asked } = await prSetup()
        const r = await call(deps, 'github-pr-create', { run: 'r1', draft: given }, '')
        expect(r, String(given)).toEqual({ status: 200, body: { url: PR_URL, draft, pushed: true } })
        expect(asked.createPr[0].draft, String(given)).toBe(draft)
      }
      const { deps } = await prSetup()
      expect((await call(deps, 'github-pr-create', { run: 'r1', draft: 'no' }, '')).status).toBe(400)
    })

    it('github-pr-create argument refusals (400): a project, an empty title or base, a draft that is not true or false', async () => {
      const { deps, asked, projectId } = await prSetup()
      for (const args of [
        { project: projectId },
        { run: 'r1', title: '' },
        { run: 'r1', base: '' },
        { run: 'r1', body: 5 },
        { run: 'r1', draft: 'yes' }
      ]) {
        expect((await call(deps, 'github-pr-create', args, '')).status, JSON.stringify(args)).toBe(400)
      }
      expect(asked.createPr).toEqual([])
    })

    it('github-ci-rerun reruns the failed jobs of a CI run in the project root', async () => {
      const { deps, gh, projectId, projectPath } = setup({ 'run rerun 77 --failed': {} })
      expect(await call(deps, 'github-ci-rerun', { project: projectId, runId: 77 }, '')).toEqual({
        status: 200,
        body: { runId: 77, rerun: true }
      })
      expect(gh.calls).toEqual([{ args: ['run', 'rerun', '77', '--failed'], cwd: projectPath }])
    })

    it('github-ci-rerun: a gh failure is ghRefusal; a missing or bad runId, or both targets, is 400', async () => {
      const { deps, gh, projectId } = setup({ 'run rerun 77 --failed': { ok: false, stderr: 'HTTP 404: Not Found (https://api.github.com/repos/o/r/actions/runs/77/rerun-failed-jobs)' } })
      expect((await call(deps, 'github-ci-rerun', { project: projectId, runId: 77 }, '')).status).toBe(404)
      for (const args of [{ project: projectId }, { project: projectId, runId: 0 }, { run: 'r1' }, { run: 'r1', project: projectId, runId: 77 }])
        expect((await call(deps, 'github-ci-rerun', args, '')).status, JSON.stringify(args)).toBe(400)
      expect(gh.calls).toHaveLength(1)
    })

    // GitHub lifecycle G4 (design §8 Actions, closes inventory I-§12.4): through a Run, only a CI run of its pull request's
    // head is rerun, in the bound repository, and the Run keeps the rerun so its wait holds for the new attempt
    describe('github-ci-rerun --run (G4)', () => {
      const HEAD = '9ecb7effb52d478506d719037f79892b714e8cbb'
      const OLD = '1'.repeat(40)
      const binding = { repository: 'o/r', number: 34, url: 'https://github.com/o/r/pull/34', baseBranch: 'develop', headBranch: 'u/a', createdByAstera: true, boundAt: NOW }
      const PR_HEAD = 'pr view 34 --json headRefOid,state'
      const RUN_HEAD = (id: number) => `run view ${id} --json headSha,attempt,status`
      const runOn = (sha: string, attempt = 1) => ({ stdout: JSON.stringify({ headSha: sha, attempt, status: 'completed' }) })

      it('reruns a CI run of the bound pull request’s head in the bound repository, and the Run keeps it', async () => {
        const { deps, gh } = setup(
          {
            [`${PR_HEAD} --repo o/r`]: { stdout: JSON.stringify({ headRefOid: HEAD, state: 'OPEN' }) },
            [`${RUN_HEAD(77)} --repo o/r`]: runOn(HEAD, 2),
            'run rerun 77 --failed --repo o/r': {}
          },
          { worktree: WT, githubState: { binding, log: [], seq: 0 } }
        )
        expect(await call(deps, 'github-ci-rerun', { run: 'r1', runId: 77 }, '')).toEqual({ status: 200, body: { runId: 77, rerun: true, pr: 34 } })
        expect(gh.calls.map((c) => c.args.join(' '))).toEqual([`${PR_HEAD} --repo o/r`, `${RUN_HEAD(77)} --repo o/r`, 'run rerun 77 --failed --repo o/r'])
        expect(deps.getState().runs[0].githubState?.reruns).toEqual([{ ciRunId: 77, attempt: 2, sha: HEAD, by: 'person', at: NOW }])
      })

      // G4 final review M4: a CI run still going is not rerun, and says so as a conflict
      it('a CI run still going is a conflict before any rerun', async () => {
        const { deps, gh } = setup(
          {
            [`${PR_HEAD} --repo o/r`]: { stdout: JSON.stringify({ headRefOid: HEAD, state: 'OPEN' }) },
            [`${RUN_HEAD(77)} --repo o/r`]: { stdout: JSON.stringify({ headSha: HEAD, attempt: 2, status: 'in_progress' }) }
          },
          { worktree: WT, githubState: { binding, log: [], seq: 0 } }
        )
        expect(await call(deps, 'github-ci-rerun', { run: 'r1', runId: 77 }, '')).toEqual({ status: 409, body: { error: 'CI run 77 is still running: rerun it once it has finished' } })
        expect(gh.calls.some((c) => c.args[1] === 'rerun')).toBe(false)
      })

      it('refuses a CI run of another commit before any rerun, naming both', async () => {
        const { deps, gh } = setup(
          { [`${PR_HEAD} --repo o/r`]: { stdout: JSON.stringify({ headRefOid: HEAD, state: 'OPEN' }) }, [`${RUN_HEAD(78)} --repo o/r`]: runOn(OLD) },
          { worktree: WT, githubState: { binding, log: [], seq: 0 } }
        )
        expect(await call(deps, 'github-ci-rerun', { run: 'r1', runId: 78 }, '')).toEqual({
          status: 409,
          body: { error: 'CI run 78 ran on 1111111, not on the head of pull request #34 (9ecb7ef)' }
        })
        expect(gh.calls.some((c) => c.args[1] === 'rerun')).toBe(false)
        expect(deps.getState().runs[0].githubState?.reruns).toBeUndefined()
      })

      it('a Run not bound yet uses its branch’s pull request; a branch with none is a conflict', async () => {
        const list = (rows: unknown[]) => ({ stdout: JSON.stringify(rows) })
        const row = { number: 35, title: 't', state: 'OPEN', isDraft: true, url: 'https://github.com/o/r/pull/35', headRefName: 'u/a', statusCheckRollup: [] }
        const { deps, gh } = setup({
          [PR_LIST]: list([row]),
          'pr view 35 --json headRefOid,state': { stdout: JSON.stringify({ headRefOid: HEAD, state: 'OPEN' }) },
          [RUN_HEAD(77)]: runOn(HEAD),
          'run rerun 77 --failed': {}
        })
        expect(await call(deps, 'github-ci-rerun', { run: 'r1', runId: 77 }, '')).toEqual({ status: 200, body: { runId: 77, rerun: true, pr: 35 } })
        expect(gh.calls.at(-1)?.args).toEqual(['run', 'rerun', '77', '--failed'])
        const none = setup({ [PR_LIST]: list([]) })
        expect((await call(none.deps, 'github-ci-rerun', { run: 'r1', runId: 77 }, '')).status).toBe(409)
      })
    })

    const ISSUE_API = 'api repos/{owner}/{repo}/issues/5'
    const issueSetup = (over: Record<string, unknown> = {}) => setup({ [ISSUE_API]: { stdout: JSON.stringify({ ...issueJson, ...over }) } })

    // Plugin Phase 4 J13: the issue command makes its Job through the GitHub source, so the Job keeps where it came from
    it("jobs-create-from-issue makes an OWNER's issue a Job in the project, its objective the source's, its source the issue", async () => {
      const { deps, projectId, projectPath } = issueSetup()
      const r = await call(deps, 'jobs-create-from-issue', { project: projectId, number: 5, concurrency: 2 }, '')
      expect(r.status).toBe(200)
      const body = r.body as { id: string; objective: string; cwd: string; concurrency?: number; issue: unknown }
      expect(body.issue).toEqual({ number: 5, url: 'https://github.com/o/r/issues/5' })
      const job = deps.getState().jobs.find((j) => j.id === body.id)
      expect(job?.objective).toBe(sourcedObjective(issueContext(parseIssue(JSON.stringify(issueJson))!), 'GitHub'))
      expect(job?.source).toEqual({
        id: 'github', itemId: '5', label: 'GitHub issue #5 in o/r', title: 'Broken', url: 'https://github.com/o/r/issues/5',
        capturedBodyHash: createHash('sha256').update('It breaks', 'utf8').digest('hex')
      })
      expect(job?.cwd).toBe(projectPath)
      expect(job?.concurrency).toBe(2)
      expect(body.objective).toBe(job?.objective)
    })

    // GitHub lifecycle §6: the issue as it was when the Job was made, so a later edit can be noticed
    it('a Job made from an issue keeps a hash of its body and when it was last updated', async () => {
      const { deps, projectId } = issueSetup({ updated_at: '2026-10-01T00:00:00Z' })
      const r = await call(deps, 'jobs-create-from-issue', { project: projectId, number: 5 }, '')
      expect(r.status).toBe(200)
      expect(deps.getState().jobs.at(-1)?.source).toMatchObject({
        id: 'github',
        itemId: '5',
        capturedBodyHash: createHash('sha256').update('It breaks', 'utf8').digest('hex'),
        capturedUpdatedAt: '2026-10-01T00:00:00Z'
      })
    })

    it('jobs-create-from-issue refuses an author outside OWNER, MEMBER and COLLABORATOR (403), and makes no Job', async () => {
      for (const association of ['CONTRIBUTOR', 'NONE']) {
        const { deps, projectId } = issueSetup({ author_association: association })
        const before = deps.getState().jobs.length
        expect(await call(deps, 'jobs-create-from-issue', { project: projectId, number: 5 }, '')).toEqual({
          status: 403,
          body: { error: `Issue #5 was written by a ${association} of the repository; only an owner, member or collaborator's issue becomes a Job` }
        })
        expect(deps.getState().jobs).toHaveLength(before)
      }
      for (const association of ['MEMBER', 'COLLABORATOR']) {
        const { deps, projectId } = issueSetup({ author_association: association })
        expect((await call(deps, 'jobs-create-from-issue', { project: projectId, number: 5 }, '')).status, association).toBe(200)
      }
    })

    it('jobs-create-from-issue refuses a closed issue and a pull request (409), and makes no Job', async () => {
      const closed = issueSetup({ state: 'closed' })
      expect(await call(closed.deps, 'jobs-create-from-issue', { project: closed.projectId, number: 5 }, '')).toEqual({
        status: 409,
        body: { error: 'Issue #5 is closed' }
      })
      const pr = issueSetup({ state: 'closed', pull_request: { url: 'https://api.github.com/repos/o/r/pulls/5' } })
      expect(await call(pr.deps, 'jobs-create-from-issue', { project: pr.projectId, number: 5 }, '')).toEqual({
        status: 409,
        body: { error: '#5 is a pull request, not an issue' }
      })
      expect(closed.deps.getState().jobs).toHaveLength(1)
      expect(pr.deps.getState().jobs).toHaveLength(1)
    })

    it('jobs-create-from-issue refuses an objective or a cwd of its own, a missing number and a --run (400); gh is not run', async () => {
      const { deps, gh, projectId } = issueSetup()
      for (const args of [
        { project: projectId, number: 5, objective: 'do something else' },
        { project: projectId, number: 5, cwd: 'D:/elsewhere' },
        { project: projectId },
        { run: 'r1', number: 5 }
      ])
        expect((await call(deps, 'jobs-create-from-issue', args, '')).status, JSON.stringify(args)).toBe(400)
      expect(gh.calls).toEqual([])
    })

    it('jobs-create-from-issue: a gh failure is ghRefusal, and no Job', async () => {
      const { deps, projectId } = setup({ [ISSUE_API]: { ok: false, stderr: 'gh: Not Found (HTTP 404)' } })
      expect((await call(deps, 'jobs-create-from-issue', { project: projectId, number: 5 }, '')).status).toBe(404)
      expect(deps.getState().jobs).toHaveLength(1)
    })

    it("without the github dep the three writes answer 409: they are the Host's", async () => {
      const deps = makeDeps()
      for (const [cmd, args] of [
        ['github-pr-create', { run: 'r1' }],
        ['github-ci-rerun', { project: 'p1', runId: 1 }],
        ['jobs-create-from-issue', { project: 'p1', number: 5 }]
      ] as const) {
        const r = await call(deps, cmd, { ...args }, '')
        expect(r.status, cmd).toBe(409)
        expect((r.body as { error: string }).error).toMatch(/answered by the Astera Host/)
      }
    })
  })
})

describe('handleCommand — understanding-list and understanding-get', () => {
  const rec = (id: string, at: string, over: Record<string, unknown> = {}) => ({
    id,
    at,
    source: { kind: 'session', sessionId: 's1', label: 'Terminal 1' },
    request: `request ${id}`,
    changedFiles: ['a.ts'],
    git: { startHead: null, endHead: null },
    status: 'ready',
    ...over
  })
  const setup = (read: () => Promise<unknown>) => {
    const reg = ensureProject(emptyState(), { path: 'D:/repo', now: NOW })
    const deps = makeDeps(reg.state)
    let reads = 0
    deps.readUnderstanding = async () => {
      reads++
      return (await read()) as never
    }
    return { deps, projectId: reg.project.id, reads: () => reads }
  }
  const file = {
    projects: {
      'D:/repo': {
        records: [
          rec('old', '2026-09-01T00:00:00.000Z', { validation: { status: 'passed' } }),
          rec('new', '2026-10-01T00:00:00.000Z', { explanation: { title: 'New thing', overview: 'o' } })
        ]
      },
      'D:/other': { records: [rec('elsewhere', '2026-10-02T00:00:00.000Z')] }
    }
  }

  it("understanding-list gives the project's record summaries, newest first", async () => {
    const { deps, projectId } = setup(async () => file)
    const r = await call(deps, 'understanding-list', { project: projectId }, '')
    expect(r.status).toBe(200)
    expect(r.body).toEqual([
      {
        id: 'new',
        at: '2026-10-01T00:00:00.000Z',
        title: 'New thing',
        request: 'request new',
        status: 'ready',
        source: { kind: 'session', sessionId: 's1', label: 'Terminal 1' },
        changedFiles: 1,
        verification: null
      },
      expect.objectContaining({ id: 'old', title: null, verification: { status: 'passed' } })
    ])
  })

  it('understanding-list of a project with no records is an empty list', async () => {
    const { deps, projectId } = setup(async () => ({ projects: {} }))
    expect(await call(deps, 'understanding-list', { project: projectId }, '')).toEqual({ status: 200, body: [] })
  })

  it('understanding-get gives the whole record', async () => {
    const { deps, projectId } = setup(async () => file)
    const r = await call(deps, 'understanding-get', { project: projectId, id: 'old' }, '')
    expect(r).toEqual({ status: 200, body: file.projects['D:/repo'].records[0] })
  })

  it("an unknown project is 404, and a record of another project or none is 404", async () => {
    const { deps, projectId } = setup(async () => file)
    expect((await call(deps, 'understanding-list', { project: 'nope' }, '')).status).toBe(404)
    expect((await call(deps, 'understanding-get', { project: 'nope', id: 'old' }, '')).status).toBe(404)
    expect((await call(deps, 'understanding-get', { project: projectId, id: 'elsewhere' }, '')).status).toBe(404)
    expect((await call(deps, 'understanding-get', { project: projectId, id: 'missing' }, '')).status).toBe(404)
  })

  it('a missing project or id is 400', async () => {
    const { deps, projectId } = setup(async () => file)
    expect((await call(deps, 'understanding-list', {}, '')).status).toBe(400)
    expect((await call(deps, 'understanding-get', { project: projectId }, '')).status).toBe(400)
    expect((await call(deps, 'understanding-get', { id: 'old' }, '')).status).toBe(400)
  })

  it('reads the file on every call', async () => {
    let current: unknown = { projects: {} }
    const { deps, projectId, reads } = setup(async () => current)
    expect((await call(deps, 'understanding-list', { project: projectId }, '')).body).toEqual([])
    current = file
    expect((await call(deps, 'understanding-list', { project: projectId }, '')).body).toHaveLength(2)
    expect(reads()).toBe(2)
  })

  it('a file that cannot be read is a fixed sentence with nothing from the file', async () => {
    const { deps, projectId } = setup(async () => {
      throw new Error('Unexpected token s in JSON at position 3: sk-ant-secret-from-the-file')
    })
    for (const [cmd, args] of [
      ['understanding-list', { project: projectId }],
      ['understanding-get', { project: projectId, id: 'old' }]
    ] as const) {
      const r = await call(deps, cmd, args, '')
      expect(r).toEqual({ status: 500, body: { error: 'understanding.json could not be read' } })
    }
  })

  it('malformed records are skipped, not a generic failure', async () => {
    const { deps, projectId } = setup(async () => ({
      projects: { 'D:/repo': { records: [null, { id: 'x', at: 5 }, { id: 'nofiles', at: '2026-10-01T00:00:00.000Z', status: 'ready' }] } }
    }))
    const list = await call(deps, 'understanding-list', { project: projectId }, '')
    expect(list.status).toBe(200)
    expect(list.body).toEqual([expect.objectContaining({ id: 'nofiles', changedFiles: 0 })])
    const got = await call(deps, 'understanding-get', { project: projectId, id: 'nofiles' }, '')
    expect(got).toMatchObject({ status: 200, body: { id: 'nofiles', changedFiles: [] } })
    expect((await call(deps, 'understanding-get', { project: projectId, id: 'x' }, '')).status).toBe(404)
  })

  it("without the readUnderstanding dep both answer 409: they are the Host's", async () => {
    const deps = makeDeps()
    for (const [cmd, args] of [
      ['understanding-list', { project: 'p1' }],
      ['understanding-get', { project: 'p1', id: 'r1' }]
    ] as const) {
      const r = await call(deps, cmd, args, '')
      expect(r).toEqual({ status: 409, body: { error: 'How It Works records are answered by the Astera Host' } })
    }
  })
})

// 2026-10-13: the session that ran run-create and loops on check --wait was recorded nowhere, so the net read its Run
// as having nobody to answer and answered a worker 9 ms after the question (spec E3).
describe('the external coordinator: run-create and check record the driving session', () => {
  it('run-create from an agent session records it on the Run, and says so', async () => {
    const deps = makeDeps()
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, 'sess-drv')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ externalCoordinatorSessionId: 'sess-drv' })
    expect(deps.getState().runs[0].externalCoordinatorSessionId).toBe('sess-drv')
  })

  it('records nothing for the app, the Host or a plain shell', async () => {
    for (const sessionId of ['', APP_CALLER, HOST_CALLER]) {
      const deps = makeDeps()
      await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, sessionId)
      expect(deps.getState().runs[0]).not.toHaveProperty('externalCoordinatorSessionId')
    }
  })

  it('a run-create that makes no Run records nothing (--auto waits for the person, a schedule for its fire)', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true }, 'sess-drv')
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', schedule: { kind: 'daily', time: '09:00' } }, 'sess-drv')
    expect(deps.getState().runs).toEqual([])
  })

  it('check from another session takes the Run over; the same session writes nothing', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, 'sess-a')
    const run = deps.getState().runs[0].id
    const writes = vi.fn(deps.setState)
    deps.setState = writes
    await call(deps, 'check', { run }, 'sess-a')
    expect(writes).not.toHaveBeenCalled()
    await call(deps, 'check', { run }, 'sess-b')
    expect(deps.getState().runs[0].externalCoordinatorSessionId).toBe('sess-b')
  })

  it('a plain shell’s check replaces nothing (Review Focus 3)', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, 'sess-a')
    await call(deps, 'check', { run: deps.getState().runs[0].id }, '')
    expect(deps.getState().runs[0].externalCoordinatorSessionId).toBe('sess-a')
  })

  // Final review I1: a `check` with no `--run` reads whichever Run was made last app-wide, and the guide's own loop
  // used to call it that way. Taking that Run over would silence the net on somebody else's Run, a sidebar Job made
  // after this session's run-create, for as long as this session lives.
  it('check without --run takes nothing over: the latest Run may be someone else’s', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'mine', cwd: 'D:/p' }, 'sess-a')
    await call(deps, 'run-create', { objective: 'theirs', cwd: 'D:/p' }, APP_CALLER)
    await call(deps, 'check', {}, 'sess-a')
    expect(deps.getState().runs.map((r) => r.externalCoordinatorSessionId)).toEqual(['sess-a', undefined])
  })

  // Final review M3: with a coordinator account Astera starts the Run's coordinator; the session that made it is not
  // the one meant to read its inbox, and naming it would silence the net once that coordinator is closed.
  it('run-create with a coordinator account records no session', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', coordinatorAccount: 'acc1' }, 'sess-drv')
    expect(deps.getState().runs[0]).not.toHaveProperty('externalCoordinatorSessionId')
  })

  it('check on a Run whose coordinator Astera started records nothing', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, '')
    const s = deps.getState()
    const owned = attachCoordinator(s, { runId: s.runs[0].id, sessionId: 'coord1' })
    if (!owned.ok) throw new Error(owned.error)
    await deps.setState(owned.state)
    await call(deps, 'check', { run: s.runs[0].id }, 'sess-b')
    expect(deps.getState().runs[0]).not.toHaveProperty('externalCoordinatorSessionId')
  })

  it('check --ack from a session taking over keeps the ack (Review Focus 2)', async () => {
    const deps = makeDeps()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, 'sess-a')
    const s = deps.getState()
    await deps.setState({
      ...s,
      messages: [{ id: 'msg_1', runId: s.runs[0].id, type: 'status', subject: 's', body: 'b', answered: false, createdAt: NOW }]
    })
    const run = s.runs[0].id
    const first = (await call(deps, 'check', { run }, 'sess-a')).body as { deliveryId: string }
    expect(first.deliveryId).toBeDefined()
    await call(deps, 'check', { run, ack: first.deliveryId }, 'sess-b')
    expect(deps.getState().deliveries[0].ackedAt).toBeDefined()
    expect(deps.getState().runs[0].externalCoordinatorSessionId).toBe('sess-b')
  })
})

describe('run-create — the GitHub lifecycle (G1)', () => {
  const VIEW = 'repo view o/r --json nameWithOwner,viewerPermission'
  const POLICY = { ci: { mode: 'required' }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90, postRunReport: true }
  const withGithub = (o: { permission?: string; origin?: string | null; initial?: OrchState } = {}) => {
    const deps = makeDeps(o.initial)
    const calls: string[] = []
    const unexpected = (name: string) => async (): Promise<never> => {
      throw new Error(`${name} was not expected`)
    }
    deps.github = {
      run: async (args) => {
        calls.push(args.join(' '))
        return args.join(' ') === VIEW
          ? { ok: true, stdout: JSON.stringify({ nameWithOwner: 'o/r', viewerPermission: o.permission ?? 'WRITE' }), stderr: '' }
          : { ok: false, stdout: '', stderr: `unexpected gh call: ${args.join(' ')}`, exitCode: 1 }
      },
      originOf: async () => (o.origin === undefined ? 'git@github.com:o/r.git' : o.origin),
      createPr: unexpected('createPr'),
      readCommits: unexpected('readCommits'),
      isClean: unexpected('isClean')
    }
    return { deps, calls }
  }

  it('stores the policy with its defaults and turns convergence on', async () => {
    const { deps, calls } = withGithub()
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true })
    expect(r.status).toBe(200)
    const job = deps.getState().jobs[0]
    expect(job.github).toEqual(POLICY)
    // Acceptance fixes Task 6 (spec: policy snapshot durable): the repair budget is written into the Job as numbers, so an
    // app update that changes a default does not change a running Job's budget
    expect(job.convergence).toEqual({ maxFixAttempts: FAILURE_LIMIT, maxReviewRounds: MAX_REVIEW_ROUNDS, blockingSeverity: DEFAULT_BLOCKING_SEVERITY })
    expect(calls).toEqual([VIEW])
  })

  it('keeps the convergence policy the caller gave, the rest written as numbers', async () => {
    const { deps } = withGithub()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true, convergence: true, maxFixAttempts: 5, maxTotalMinutes: 30 })
    expect(deps.getState().jobs[0].convergence).toEqual({ maxFixAttempts: 5, maxReviewRounds: MAX_REVIEW_ROUNDS, blockingSeverity: DEFAULT_BLOCKING_SEVERITY, maxTotalMinutes: 30 })
  })

  it('leaves a Job without the lifecycle as it was made', async () => {
    const { deps } = withGithub()
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', convergence: true })
    expect(deps.getState().jobs[0].convergence).toEqual({})
  })

  // G7a: Settings › GitHub's defaults, read by the Host when the Job is made and copied into it (design §5.1)
  it('takes the rerun and CI-wait policy from the defaults the Host reads, and the checks from the call', async () => {
    const { deps } = withGithub()
    deps.github!.lifecycleDefaults = async () => ({ autoRerunInfrastructureFailures: false, maxInfrastructureReruns: 5, ciWaitMinutes: 30 })
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true, githubChecks: 'build' })
    expect(deps.getState().jobs[0].github).toEqual({
      ci: { mode: 'selected', selectedChecks: ['build'] },
      autoRerunInfrastructureFailures: false,
      maxInfrastructureReruns: 5,
      ciWaitMinutes: 30,
      postRunReport: true
    })
  })

  it('refuses when the defaults cannot be read, rather than guess what the person set, and makes no Job', async () => {
    const { deps } = withGithub()
    deps.github!.lifecycleDefaults = async () => {
      throw new Error('app-settings.json could not be read')
    }
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true })
    expect(r.status).toBe(409)
    expect((r.body as { error: string }).error).toBe('the GitHub lifecycle defaults in Settings could not be read: app-settings.json could not be read')
    expect(deps.getState().jobs).toEqual([])
  })

  // G7a final review M5: a file only the app repairs is named, as every other such refusal names it, so the CLI offers
  // no command to run (opening Astera is the step)
  it('names the settings file to repair when it is the app’s to repair', async () => {
    const { deps } = withGithub()
    deps.github!.lifecycleDefaults = async () => {
      throw new RepairNeeded('app-settings.json cannot be read; open Astera to repair it', 'app-settings.json')
    }
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true })
    expect(r).toEqual({
      status: 409,
      body: { error: 'the GitHub lifecycle defaults in Settings could not be read: app-settings.json cannot be read; open Astera to repair it', repair: 'app-settings.json' }
    })
  })

  it('selects checks by name, from a comma list or a list, once each', async () => {
    const a = withGithub()
    await call(a.deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true, githubChecks: 'build, test,build' })
    expect(a.deps.getState().jobs[0].github?.ci).toEqual({ mode: 'selected', selectedChecks: ['build', 'test'] })
    const b = withGithub()
    await call(b.deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true, githubChecks: ['lint'] })
    expect(b.deps.getState().jobs[0].github?.ci).toEqual({ mode: 'selected', selectedChecks: ['lint'] })
  })

  it('refuses --github-checks without --github-lifecycle, and an empty or missing name', async () => {
    const { deps } = withGithub()
    expect((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubChecks: 'build' })).status).toBe(400)
    expect((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true, githubChecks: 'build,' })).status).toBe(400)
    expect((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true, githubChecks: true })).status).toBe(400)
    expect(deps.getState().jobs).toEqual([])
  })

  // G7a: the app's inline check, before a Job is made: the same preflight run-create holds, answered as a result
  it('github-preflight answers whether this folder can carry a Job through GitHub, and why not', async () => {
    const ok = withGithub()
    expect(await call(ok.deps, 'github-preflight', { cwd: 'D:/p' })).toEqual({ status: 200, body: { ok: true, repo: 'o/r' } })
    const none = withGithub({ origin: null })
    expect(await call(none.deps, 'github-preflight', { cwd: 'D:/p' })).toEqual({ status: 200, body: { ok: false, reason: 'this folder has no git remote named origin' } })
    const reader = withGithub({ permission: 'READ' })
    const r = await call(reader.deps, 'github-preflight', { cwd: 'D:/p' })
    expect(r.body).toMatchObject({ ok: false, reason: expect.stringContaining('your permission on o/r is READ') })
    expect((await call(ok.deps, 'github-preflight', {})).status).toBe(400)
    expect((await call(makeDeps(), 'github-preflight', { cwd: 'D:/p' })).status).toBe(409)
    expect(ok.deps.getState().jobs).toEqual([])
  })

  // G7a final review M2: a paired device asks only about the Runtime's own projects; any folder would tell it whose
  // origin and what push permission sit anywhere on the Runtime, and run git there
  it('github-preflight from a controller answers only for a folder inside a registered project', async () => {
    const proj = absPath('proj')
    const { deps } = withGithub({ initial: ensureProject(emptyState(), { path: proj, now: NOW }).state })
    const controller = { sessionId: '', role: 'controller' as const }
    const outside = await handleCommand(deps, controller, 'github-preflight', { cwd: absPath('elsewhere') })
    expect(outside.status).toBe(403)
    expect((outside.body as { error: string }).error).toBe('github-preflight answers a controller only for a folder inside a project this Host knows')
    expect(await handleCommand(deps, controller, 'github-preflight', { cwd: path.join(proj, 'sub') })).toEqual({ status: 200, body: { ok: true, repo: 'o/r' } })
    // The app on this computer asks about the folder its window shows
    expect((await handleCommand(deps, { sessionId: '', role: 'app' }, 'github-preflight', { cwd: absPath('elsewhere') })).status).toBe(200)
  })

  // G7a: a Run keeps at most 50 checks of a read, and a name is a check's name, not a document
  it('refuses more than 20 check names, or a name over 100 characters, and makes no Job', async () => {
    const { deps } = withGithub()
    const many = Array.from({ length: 21 }, (_, i) => `check-${i}`)
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true, githubChecks: many })
    expect(r.status).toBe(400)
    expect((r.body as { error: string }).error).toBe('--github-checks takes at most 20 check names, each at most 100 characters')
    expect((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true, githubChecks: 'x'.repeat(101) })).status).toBe(400)
    expect((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true, githubChecks: many.slice(0, 20) })).status).toBe(200)
    expect(deps.getState().jobs).toHaveLength(1)
  })

  it('refuses a permission that cannot push, says why, and makes no Job', async () => {
    const { deps } = withGithub({ permission: 'READ' })
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true })
    expect(r.status).toBe(409)
    expect((r.body as { error: string }).error).toContain('READ')
    expect(deps.getState().jobs).toEqual([])
  })

  it('refuses a folder with no origin', async () => {
    const { deps } = withGithub({ origin: null })
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true })
    expect(r.status).toBe(409)
    expect((r.body as { error: string }).error).toContain('no git remote named origin')
  })

  it('is answered by the Host only: without deps.github it is 409', async () => {
    const r = await call(makeDeps(), 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true })
    expect(r.status).toBe(409)
  })

  // Already true before this slice (run-create is COORDINATOR_ONLY); pinned so a later change cannot open it.
  it('refuses a worker session (design §7.1), through jobs-create too', async () => {
    const worker: Dispatch = {
      id: 'd1', taskId: 't1', provider: 'codex', accountId: 'acc1', sessionId: 'w1', cwd: 'D:/p',
      specPath: 'D:/p/spec.md', startedAt: NOW, workerState: 'ready', retained: false
    }
    const { deps } = withGithub({ initial: { ...emptyState(), dispatches: [worker] } })
    expect((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true }, 'w1')).status).toBe(403)
    expect((await call(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true }, 'w1')).status).toBe(403)
    expect(deps.getState().jobs).toEqual([])
  })

  it('jobs-create passes it through', async () => {
    const { deps } = withGithub()
    const r = await call(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', githubLifecycle: true })
    expect(r.status).toBe(200)
    expect((r.body as { github?: unknown }).github).toEqual(POLICY)
  })
})

describe('runs-github-record (GitHub lifecycle G1)', () => {
  const seeded = async () => {
    const deps = makeDeps()
    const runId = ((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })).body as { id: string }).id
    return { deps, runId }
  }
  const patch = { lastReadError: { kind: 'network' } }

  it('is the Host’s own record: anyone else is refused', async () => {
    const { deps, runId } = await seeded()
    expect((await call(deps, 'runs-github-record', { runId, patch }, '')).status).toBe(403)
    expect((await call(deps, 'runs-github-record', { runId, patch }, 'coordinator')).status).toBe(403)
  })

  it('records on the Run, and a read with nothing new commits nothing', async () => {
    const { deps, runId } = await seeded()
    expect((await call(deps, 'runs-github-record', { runId, patch }, HOST_CALLER)).status).toBe(200)
    const after = deps.getState()
    expect(after.runs.find((r) => r.id === runId)?.githubState?.lastReadError?.kind).toBe('network')
    await call(deps, 'runs-github-record', { runId, patch }, HOST_CALLER)
    expect(deps.getState()).toBe(after)
  })

  it('refuses a malformed patch and an unknown run', async () => {
    const { deps, runId } = await seeded()
    expect((await call(deps, 'runs-github-record', { runId, patch: { binding: 1 } }, HOST_CALLER)).status).toBe(400)
    expect((await call(deps, 'runs-github-record', { runId: 'run_nope', patch }, HOST_CALLER)).status).toBe(404)
  })
})

// Agent Profiles design §6: a Job and a Task can be made to run as an agent profile, by its id or its name; the profile
// is read once, when they are made, and the Task's accounts are copied from it then
describe('agent profiles: run-create, task-create, worker-start', () => {
  const P = (over: Partial<AgentProfile>): AgentProfile => ({
    id: 'ap_1', name: 'Night shift', status: 'active', accountIds: ['acc_b', 'acc_a'], mcpExclude: [], permission: 'inherit', sandbox: false,
    createdAt: NOW, updatedAt: NOW, ...over
  })
  const profiled = (profiles: AgentProfile[]) => {
    const deps = makeDeps()
    deps.listAccounts = () => [
      { id: 'acc_a', label: 'a', provider: 'claude' },
      { id: 'acc_b', label: 'b', provider: 'claude' },
      { id: 'acc_x', label: 'x', provider: 'codex' }
    ]
    const reads = { n: 0 }
    deps.readAgentProfiles = async () => {
      reads.n += 1
      return { version: 1, profiles }
    }
    const started: Array<Parameters<OrchServerDeps['startWorker']>[0]> = []
    deps.startWorker = async (a) => {
      started.push(a)
      return { sessionId: `sess_${started.length}`, cwd: 'D:/p', specPath: 'D:/p/orch/specs/a.md' }
    }
    return { deps, reads, started }
  }
  const reasonOf = (r: { body: unknown }): unknown => (r.body as { reason?: unknown }).reason
  const idOf = (r: { body: unknown }): string => (r.body as { id: string }).id

  // Fix round 1, I1: the profile is only the Tasks' default; it never picks who drives the Job
  it('run-create keeps the profile, named, as its real id, and leaves the coordinator as it is without one', async () => {
    const { deps } = profiled([P({})])
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'night SHIFT' }, APP_CALLER)
    expect(r.status).toBe(200)
    expect(deps.getState().jobs[0].agentProfileId).toBe('ap_1')
    expect(deps.getState().jobs[0]).not.toHaveProperty('coordinatorAccountId')
    const auto = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_1', auto: true }, APP_CALLER)
    expect(auto.body).toMatchObject({ agentProfileId: 'ap_1', autoDispatch: true, pendingStart: true })
    expect(auto.body).not.toHaveProperty('coordinatorAccountId')
  })

  it("run-create from an agent session with a profile still records that session as the Run's coordinator", async () => {
    const { deps } = profiled([P({})])
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_1' }, 'sess-drv')
    expect(r.body).toMatchObject({ externalCoordinatorSessionId: 'sess-drv' })
    expect(deps.getState().runs[0].externalCoordinatorSessionId).toBe('sess-drv')
    expect(deps.getState().jobs[0]).not.toHaveProperty('coordinatorAccountId')
  })

  it("run-create: a coordinator account given wins over the profile's", async () => {
    const { deps } = profiled([P({})])
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_1', coordinatorAccount: 'acc_a' })
    expect(deps.getState().jobs[0]).toMatchObject({ agentProfileId: 'ap_1', coordinatorAccountId: 'acc_a' })
  })

  it('run-create refuses an unknown or archived profile; one with no live account is kept, its Tasks name accounts', async () => {
    const { deps } = profiled([P({ id: 'ap_old', name: 'Old', status: 'archived' }), P({ id: 'ap_empty', name: 'Empty', accountIds: ['acc_gone'] })])
    for (const id of ['ap_nope', 'Old']) {
      const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: id })
      expect([r.status, reasonOf(r)]).toEqual([400, 'agent-profile-unavailable'])
    }
    expect(deps.getState().jobs).toHaveLength(0)
    expect((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_empty' })).status).toBe(200)
    expect(deps.getState().jobs[0].agentProfileId).toBe('ap_empty')
  })

  it('run-create with no profile reads no profile and makes the Job as before', async () => {
    const { deps, reads } = profiled([P({})])
    await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })
    expect(reads.n).toBe(0)
    expect(deps.getState().jobs[0]).not.toHaveProperty('agentProfileId')
    expect(deps.getState().jobs[0]).not.toHaveProperty('coordinatorAccountId')
  })

  it('a damaged profile store refuses and names the file; a caller with no reader answers 409', async () => {
    const { deps } = profiled([])
    deps.readAgentProfiles = async () => {
      throw new RepairNeeded('agent-profiles.json is damaged; a copy was kept beside it', 'agent-profiles.json')
    }
    const r = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_1' })
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ repair: 'agent-profiles.json' })
    // A caller that cannot read the store at all (the CLI's state-file reader, with no Host) refuses rather than guess
    const bare = makeDeps()
    expect((await call(bare, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_1' })).status).toBe(409)
    expect(bare.getState().jobs).toHaveLength(0)
  })

  it("task-create from a profile only gets the profile's live accounts, in its order", async () => {
    const { deps } = profiled([P({ accountIds: ['acc_b', 'acc_gone', 'acc_a'] })])
    const runId = idOf(await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }))
    const r = await call(deps, 'task-create', { run: runId, spec: 's', agentProfileId: 'Night shift' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ accountIds: ['acc_b', 'acc_a'], agentProfileId: 'ap_1' })
  })

  it('task-create with accounts and a profile keeps the accounts given and still records the profile', async () => {
    const { deps } = profiled([P({})])
    const runId = idOf(await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }))
    const r = await call(deps, 'task-create', { run: runId, spec: 's', account: 'acc_a', agentProfileId: 'ap_1' })
    expect(r.body).toMatchObject({ accountIds: ['acc_a'], agentProfileId: 'ap_1' })
  })

  it('task-create refuses an unknown or archived profile, one with no live account, and neither account nor profile', async () => {
    const { deps } = profiled([P({ id: 'ap_old', name: 'Old', status: 'archived' }), P({ id: 'ap_empty', name: 'Empty', accountIds: ['acc_gone'] })])
    const runId = idOf(await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }))
    for (const id of ['ap_nope', 'ap_old']) {
      const r = await call(deps, 'task-create', { run: runId, spec: 's', agentProfileId: id, account: 'acc_a' })
      expect([r.status, reasonOf(r)]).toEqual([400, 'agent-profile-unavailable'])
    }
    const empty = await call(deps, 'task-create', { run: runId, spec: 's', agentProfileId: 'ap_empty' })
    expect([empty.status, reasonOf(empty)]).toEqual([400, 'agent-profile-no-account'])
    expect((await call(deps, 'task-create', { run: runId, spec: 's' })).body).toMatchObject({ error: '--account is required' })
    expect(deps.getState().tasks).toHaveLength(0)
  })

  it("a Job's profile is its Tasks' default, for a Task of its plan and a Task of its Run", async () => {
    const { deps } = profiled([P({})])
    const jobId = idOf(await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_1', auto: true }))
    const def = await call(deps, 'task-create', { run: jobId, spec: 's' })
    expect(def.body).toMatchObject({ jobId, accountIds: ['acc_b', 'acc_a'], agentProfileId: 'ap_1' })
    const runId = idOf(await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_1' }))
    const inRun = await call(deps, 'task-create', { run: runId, spec: 's', account: 'acc_a' })
    expect(inRun.body).toMatchObject({ accountIds: ['acc_a'], agentProfileId: 'ap_1' })
  })

  it("a Job's profile deleted since: a Task given accounts still records it, unread; one that needs its accounts is refused", async () => {
    const { deps, reads } = profiled([P({})])
    const runId = idOf(await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_1' }))
    deps.readAgentProfiles = async () => {
      reads.n += 1
      return { version: 1, profiles: [] }
    }
    const before = reads.n
    const given = await call(deps, 'task-create', { run: runId, spec: 's', account: 'acc_a' })
    expect(given.body).toMatchObject({ accountIds: ['acc_a'], agentProfileId: 'ap_1' })
    expect(reads.n).toBe(before)
    const needs = await call(deps, 'task-create', { run: runId, spec: 's' })
    expect([needs.status, reasonOf(needs)]).toEqual([400, 'agent-profile-unavailable'])
  })

  it("a Job's archived profile still gives a new Task its accounts: work holding it keeps resolving it", async () => {
    const { deps } = profiled([P({})])
    const runId = idOf(await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_1' }))
    deps.readAgentProfiles = async () => ({ version: 1, profiles: [P({ status: 'archived' })] })
    const r = await call(deps, 'task-create', { run: runId, spec: 's' })
    expect(r.body).toMatchObject({ accountIds: ['acc_b', 'acc_a'], agentProfileId: 'ap_1' })
  })

  it("worker-start carries the Task's profile to its Dispatch and its spawn, unread, even once the profile is gone", async () => {
    const { deps, reads, started } = profiled([P({})])
    const runId = idOf(await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }))
    const taskId = idOf(await call(deps, 'task-create', { run: runId, spec: 's', agentProfileId: 'ap_1' }))
    deps.readAgentProfiles = async () => ({ version: 1, profiles: [] })
    const before = reads.n
    const r = await call(deps, 'worker-start', { taskId, agent: 'claude', account: 'acc_b', worktree: 'current' })
    expect(r.status).toBe(200)
    expect(started[0].agentProfileId).toBe('ap_1')
    expect(deps.getState().dispatches[0].agentProfileId).toBe('ap_1')
    expect(reads.n).toBe(before)
  })

  it('worker-start with no profile hands the spawn exactly what it did before', async () => {
    const { deps, started } = profiled([])
    const runId = idOf(await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }))
    const taskId = idOf(await call(deps, 'task-create', { run: runId, spec: 's', account: 'acc_a' }))
    await call(deps, 'worker-start', { taskId, agent: 'claude', account: 'acc_a', worktree: 'current' })
    expect(started[0]).not.toHaveProperty('agentProfileId')
    expect(deps.getState().dispatches[0]).not.toHaveProperty('agentProfileId')
  })
})

// Fix round 1 (minor): a `--terminal` reuse types into a session already running as whatever it started as
describe('agent profiles: a reused session records no profile', () => {
  it("worker-start --terminal opens its Dispatch without the Task's profile, and hands none to the start", async () => {
    const deps = makeDeps()
    const started: Array<Parameters<OrchServerDeps['startWorker']>[0]> = []
    deps.startWorker = async (a) => {
      started.push(a)
      return { sessionId: a.terminal ?? 'sess1', cwd: 'D:/p', specPath: 'D:/p/orch/specs/a.md' }
    }
    const runId = ((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' })).body as { id: string }).id
    const first = ((await call(deps, 'task-create', { run: runId, spec: 's', account: 'acc1' })).body as { id: string }).id
    await call(deps, 'worker-start', { taskId: first, agent: 'codex', account: 'acc1', worktree: 'current' })
    // The first worker reported and stays alive for reuse (guide §8)
    await deps.setState({ ...deps.getState(), dispatches: deps.getState().dispatches.map((d) => ({ ...d, outcome: 'succeeded' as const, endedAt: NOW })) })
    const t2 = await call(deps, 'task-create', { run: runId, spec: 's2', account: 'acc1' })
    const second = (t2.body as { id: string }).id
    await deps.setState({ ...deps.getState(), tasks: deps.getState().tasks.map((t) => (t.id === second ? { ...t, agentProfileId: 'ap_1' } : t)) })
    const r = await call(deps, 'worker-start', { taskId: second, agent: 'codex', account: 'acc1', terminal: 'sess1', worktree: 'current' })
    expect(r.status).toBe(200)
    expect(started[1]).not.toHaveProperty('agentProfileId')
    expect(deps.getState().dispatches.find((d) => d.taskId === second)).not.toHaveProperty('agentProfileId')
  })
})

// Task 6 fix round 1 (I2): the app's deps read the store with readAgentProfiles over its own profile folder
// (src/main/agentProfiles.wiring.test.ts pins that wiring); task-create from the UI resolves a profile through it
describe('agent profiles: the app answers task-create from the store on disk', () => {
  it('resolves a profile by name from agent-profiles.json and copies its accounts', async () => {
    await writeAgentProfiles(dir, { version: 1, profiles: [{ id: 'ap_1', name: 'Night shift', status: 'active', accountIds: ['acc1'], mcpExclude: [], permission: 'inherit', sandbox: false, createdAt: NOW, updatedAt: NOW }] })
    const deps = makeDeps()
    deps.readAgentProfiles = () => readAgentProfiles(dir)
    const runId = ((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, APP_CALLER)).body as { id: string }).id
    const r = await call(deps, 'task-create', { runId, spec: 's', agentProfileId: 'night shift' }, APP_CALLER)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ accountIds: ['acc1'], agentProfileId: 'ap_1' })
  })
})

// Task 7 (Agent Profiles design §6): the public names take `--agent-profile <id|name>`, which reaches run-create and
// task-create as their agentProfileId; the Job and the Task hold the real id
describe('agent profiles: jobs create and tasks add', () => {
  const profiled = () => {
    const deps = makeDeps()
    deps.readAgentProfiles = async () => ({
      version: 1,
      profiles: [{ id: 'ap_1', name: 'Reviewer', status: 'active', accountIds: ['acc1'], mcpExclude: [], permission: 'inherit', sandbox: false, createdAt: NOW, updatedAt: NOW }]
    })
    return deps
  }

  it('jobs create --agent-profile <name> makes a Job that holds the id, and answers it', async () => {
    const deps = profiled()
    const r = await call(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', agentProfile: 'Reviewer' }, APP_CALLER)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ agentProfileId: 'ap_1' })
    expect(deps.getState().jobs[0].agentProfileId).toBe('ap_1')
  })

  it('tasks add --agent-profile with no --account gets the profile’s accounts; a Task of a profiled Job inherits it', async () => {
    const deps = profiled()
    const jobId = ((await call(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p' }, APP_CALLER)).body as { id: string }).id
    const r = await call(deps, 'tasks-add', { job: jobId, spec: 's', agentProfile: 'reviewer' }, APP_CALLER)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ accountIds: ['acc1'], agentProfileId: 'ap_1' })
    const profiledJob = ((await call(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', agentProfile: 'ap_1' }, APP_CALLER)).body as { id: string }).id
    expect((await call(deps, 'tasks-add', { job: profiledJob, spec: 's' }, APP_CALLER)).body).toMatchObject({ accountIds: ['acc1'], agentProfileId: 'ap_1' })
  })

  it('refuses --agent-profile with no value, and an unknown profile, making nothing', async () => {
    const deps = profiled()
    const bare = await call(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', agentProfile: true }, APP_CALLER)
    expect([bare.status, (bare.body as { error: string }).error]).toEqual([400, '--agent-profile needs a value: a profile id or name (from `agent-profiles list`)'])
    const unknown = await call(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p', agentProfile: 'nope' }, APP_CALLER)
    expect([unknown.status, (unknown.body as { reason?: string }).reason]).toEqual([400, 'agent-profile-unavailable'])
    expect(deps.getState().jobs).toHaveLength(0)
    const jobId = ((await call(deps, 'jobs-create', { objective: 'o', cwd: 'D:/p' }, APP_CALLER)).body as { id: string }).id
    const task = await call(deps, 'tasks-add', { job: jobId, spec: 's', agentProfile: true }, APP_CALLER)
    expect(task.status).toBe(400)
    expect(deps.getState().tasks).toHaveLength(0)
  })
})

// The person's decision on the final review (2026-10-22): an agent session's shell, an MCP client or a plugin may make a
// Job or a Task as a profile that runs without permission checks only while the app-wide mode already skips them; a Task
// that inherits such a profile from its Job counts the same. A person in the app or at their own shell is not asked
describe('agent profiles: a profile that runs without permission checks, by who asks', () => {
  type Caller = { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin' }
  const AGENTS: Caller[] = [{ sessionId: 'sess_agent', role: 'cli' }, { sessionId: '', role: 'mcp' }, { sessionId: '', role: 'plugin' }]
  const PEOPLE: Caller[] = [{ sessionId: '', role: 'cli' }, { sessionId: '', role: 'app' }, { sessionId: APP_CALLER }]
  const P = (over: Partial<AgentProfile>): AgentProfile => ({
    id: 'ap_b', name: 'Unattended', status: 'active', accountIds: ['acc1'], mcpExclude: [], permission: 'bypass', sandbox: false, createdAt: NOW, updatedAt: NOW, ...over
  })
  const setup = (yolo: boolean | null) => {
    const deps = makeDeps()
    deps.readAgentProfiles = async () => ({ version: 1, profiles: [P({}), P({ id: 'ap_ask', name: 'Asks', permission: 'ask' })] })
    const appWideYolo = vi.fn(async () => yolo === true)
    if (yolo !== null) deps.appWideYolo = appWideYolo
    const as = (caller: Caller, cmd: string, args: Record<string, unknown>) => handleCommand(deps, caller, cmd, args)
    return { deps, appWideYolo, as }
  }
  const reasonOf = (r: { body: unknown }): unknown => (r.body as { reason?: unknown }).reason
  const idOf = (r: { body: unknown }): string => (r.body as { id: string }).id

  it('refuses an agent’s Job and Task made as such a profile while the app-wide mode asks, making nothing', async () => {
    for (const caller of AGENTS) {
      const { deps, as } = setup(false)
      const job = await as(caller, 'jobs-create', { objective: 'o', cwd: 'D:/p', agentProfile: 'Unattended' })
      expect([job.status, reasonOf(job)], JSON.stringify(caller)).toEqual([403, 'agent-profile-bypass-refused'])
      expect((job.body as { error: string }).error).toContain('Run agents without permission checks')
      expect(deps.getState().jobs).toHaveLength(0)
      const jobId = idOf(await as(caller, 'jobs-create', { objective: 'o', cwd: 'D:/p' }))
      const task = await as(caller, 'tasks-add', { job: jobId, spec: 's', agentProfile: 'ap_b' })
      expect([task.status, reasonOf(task)], JSON.stringify(caller)).toEqual([403, 'agent-profile-bypass-refused'])
      expect(deps.getState().tasks).toHaveLength(0)
    }
  })

  /** A person's Job made as the bypass profile and run: its Run, given the coordinator Astera started when `coordinator`
   *  names one */
  const personsRun = async (deps: ReturnType<typeof setup>['deps'], coordinator?: string): Promise<string> => {
    await handleCommand(deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_b' })
    const runId = deps.getState().runs[0].id
    if (coordinator !== undefined)
      await deps.setState({ ...deps.getState(), runs: deps.getState().runs.map((r) => (r.id === runId ? { ...r, coordinatorSessionId: coordinator } : r)) })
    return runId
  }

  it("refuses an agent's Task that would inherit it from its Job, with or without accounts of its own, unless Astera started it as that Run's coordinator", async () => {
    for (const caller of AGENTS) {
      const { deps, as } = setup(false)
      const jobId = idOf(await as({ sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_b', auto: true }))
      for (const args of [{ run: jobId, spec: 's' }, { run: jobId, spec: 's', account: 'acc1' }]) {
        const r = await as(caller, 'task-create', args)
        expect([r.status, reasonOf(r)], `${JSON.stringify(caller)} ${JSON.stringify(args)}`).toEqual([403, 'agent-profile-bypass-refused'])
      }
      expect(deps.getState().tasks).toHaveLength(0)
    }
    // An agent session that coordinates some other Run is no coordinator of this one
    const { deps, as } = setup(false)
    const runId = await personsRun(deps)
    await handleCommand(deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'other', cwd: 'D:/p' })
    const other = deps.getState().runs.find((r) => r.id !== runId)!.id
    await deps.setState({ ...deps.getState(), runs: deps.getState().runs.map((r) => (r.id === other ? { ...r, coordinatorSessionId: 'sess_agent' } : r)) })
    for (const args of [{ run: runId, spec: 's' }, { run: runId, spec: 's', account: 'acc1' }]) {
      const r = await as({ sessionId: 'sess_agent', role: 'cli' }, 'task-create', args)
      expect([r.status, reasonOf(r)], JSON.stringify(args)).toEqual([403, 'agent-profile-bypass-refused'])
    }
    expect(deps.getState().tasks).toHaveLength(0)
  })

  // Follow-up F1: the coordinator Astera started to carry out a Job a person made as such a profile is not asked about
  // the profile its Tasks inherit from that Job: the person chose it
  it("lets the coordinator Astera started for the Run add Tasks that inherit the person's profile, with or without accounts", async () => {
    const { deps, appWideYolo, as } = setup(false)
    const runId = await personsRun(deps, 'sess_coord')
    const coordinator: Caller = { sessionId: 'sess_coord', role: 'cli' }
    for (const args of [{ run: runId, spec: 's' }, { run: runId, spec: 's', account: 'acc1' }]) {
      const r = await as(coordinator, 'task-create', args)
      expect(r.status, `${JSON.stringify(args)} ${JSON.stringify(r.body)}`).toBe(200)
      expect(r.body).toMatchObject({ accountIds: ['acc1'], agentProfileId: 'ap_b' })
    }
    expect((await as(coordinator, 'tasks-add', { run: runId, spec: 's' })).status).toBe(200)
    expect(deps.getState().tasks).toHaveLength(3)
    expect(appWideYolo).not.toHaveBeenCalled()
  })

  // Second follow-up: an agent can make itself a Run's outside driver with `check --run` while Astera started no
  // coordinator for it, so driving from outside earns nothing: its Tasks are asked about the Job's profile like any agent's
  it("refuses an outside driver attached with check --run a Task that inherits the person's bypass profile, while the app asks", async () => {
    const { deps, as } = setup(false)
    const runId = await personsRun(deps)
    const driver: Caller = { sessionId: 'sess_driver', role: 'cli' }
    expect((await as(driver, 'check', { run: runId })).status).toBe(200)
    expect(deps.getState().runs[0].externalCoordinatorSessionId).toBe('sess_driver')
    for (const args of [{ run: runId, spec: 's' }, { run: runId, spec: 's', account: 'acc1' }]) {
      const r = await as(driver, 'task-create', args)
      expect([r.status, reasonOf(r)], JSON.stringify(args)).toEqual([403, 'agent-profile-bypass-refused'])
    }
    expect([(await as(driver, 'tasks-add', { run: runId, spec: 's' })).status]).toEqual([403])
    expect(deps.getState().tasks).toHaveLength(0)
  })

  it('still refuses that coordinator a bypass profile it names itself, the Job’s own included', async () => {
    const { deps, as } = setup(false)
    const runId = await personsRun(deps, 'sess_coord')
    const coordinator: Caller = { sessionId: 'sess_coord', role: 'cli' }
    for (const args of [
      { run: runId, spec: 's', agentProfileId: 'ap_b' },
      { run: runId, spec: 's', agentProfileId: 'Unattended', account: 'acc1' }
    ]) {
      const r = await as(coordinator, 'task-create', args)
      expect([r.status, reasonOf(r)], JSON.stringify(args)).toEqual([403, 'agent-profile-bypass-refused'])
    }
    const pub = await as(coordinator, 'tasks-add', { run: runId, spec: 's', agentProfile: 'ap_b' })
    expect([pub.status, reasonOf(pub)]).toEqual([403, 'agent-profile-bypass-refused'])
    expect(deps.getState().tasks).toHaveLength(0)
  })

  // Follow-up to the fix wave: only a profile that resolves to bypass is refused. One deleted since falls back at the
  // spawn as for a person (design §5), so an agent's Task with its own accounts is made as before, holding the Job's id;
  // a store that cannot be read refuses an agent, since it may hold a bypass profile
  it("an agent's Task with its own accounts in a Job whose profile is gone is made as before; an unreadable store refuses", async () => {
    for (const caller of AGENTS) {
      const { deps, as } = setup(false)
      const jobId = idOf(await as({ sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_b', auto: true }))
      deps.readAgentProfiles = async () => ({ version: 1, profiles: [] })
      const r = await as(caller, 'task-create', { run: jobId, spec: 's', account: 'acc1' })
      expect(r.status, `${JSON.stringify(caller)} ${JSON.stringify(r.body)}`).toBe(200)
      expect(r.body).toMatchObject({ accountIds: ['acc1'], agentProfileId: 'ap_b' })
      deps.readAgentProfiles = async () => {
        throw new RepairNeeded('agent-profiles.json is damaged; a copy was kept beside it', 'agent-profiles.json')
      }
      const damaged = await as(caller, 'task-create', { run: jobId, spec: 's', account: 'acc1' })
      expect(damaged, JSON.stringify(caller)).toMatchObject({ status: 409, body: { repair: 'agent-profiles.json' } })
      expect(deps.getState().tasks).toHaveLength(1)
      // A person's is made unread, as before
      expect((await as({ sessionId: '', role: 'cli' }, 'task-create', { run: jobId, spec: 's', account: 'acc1' })).status).toBe(200)
    }
  })

  it('lets an agent once the app-wide mode already skips the checks', async () => {
    for (const caller of AGENTS) {
      const { deps, as } = setup(true)
      const job = await as(caller, 'jobs-create', { objective: 'o', cwd: 'D:/p', agentProfile: 'ap_b' })
      expect(job.status, JSON.stringify(caller)).toBe(200)
      const inherited = await as(caller, 'tasks-add', { job: idOf(job), spec: 's', account: 'acc1' })
      expect(inherited.body, JSON.stringify(caller)).toMatchObject({ accountIds: ['acc1'], agentProfileId: 'ap_b' })
      expect(deps.getState().tasks).toHaveLength(1)
    }
  })

  it('a person in the app or at their own shell is not asked', async () => {
    for (const caller of PEOPLE) {
      const { appWideYolo, as } = setup(false)
      const job = await as(caller, 'jobs-create', { objective: 'o', cwd: 'D:/p', agentProfile: 'Unattended' })
      expect(job.status, JSON.stringify(caller)).toBe(200)
      expect((await as(caller, 'tasks-add', { job: idOf(job), spec: 's' })).status, JSON.stringify(caller)).toBe(200)
      expect(appWideYolo).not.toHaveBeenCalled()
    }
  })

  it('a profile that checks permissions is not asked about, and a caller with no reader of the setting is refused', async () => {
    const { appWideYolo, as } = setup(false)
    expect((await as({ sessionId: '', role: 'mcp' }, 'jobs-create', { objective: 'o', cwd: 'D:/p', agentProfile: 'Asks' })).status).toBe(200)
    expect(appWideYolo).not.toHaveBeenCalled()
    const bare = setup(null)
    const r = await bare.as({ sessionId: '', role: 'plugin' }, 'jobs-create', { objective: 'o', cwd: 'D:/p', agentProfile: 'Unattended' })
    expect([r.status, reasonOf(r)]).toEqual([403, 'agent-profile-bypass-refused'])
  })

  // Third follow-up, the person's decision: starting, running or resuming a Run of a Job whose profile runs without
  // permission checks starts work as it (Astera's coordinator would then plan its Tasks), so an agent is asked the same
  // question: jobs run (MCP run_job, the SDK's jobs.run), run-start, run-spawn, runs resume (resume_run), run-resume and
  // runs reconverge (reconverge_run). A person in the app or at their own shell is not asked
  describe('starting a Run of a person’s Job made as such a profile', () => {
    /** A person's Job made as the bypass profile: with `auto` not run yet, with a schedule waiting for its fire, else
     *  with its first Run (run-create then answers the Run, so the Job's id is read from the state) */
    const personsJob = async (deps: ReturnType<typeof setup>['deps'], extra: Record<string, unknown> = {}): Promise<string> => {
      await handleCommand(deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_b', ...extra })
      return deps.getState().jobs.at(-1)!.id
    }
    const runOf = (deps: ReturnType<typeof setup>['deps'], jobId: string): string => deps.getState().runs.find((r) => r.jobId === jobId)!.id
    const paused = async (deps: ReturnType<typeof setup>['deps'], runId: string): Promise<void> =>
      deps.setState({ ...deps.getState(), runs: deps.getState().runs.map((r) => (r.id === runId ? { ...r, paused: true } : r)) })
    const pausedSchedule = async (deps: ReturnType<typeof setup>['deps'], jobId: string): Promise<void> =>
      deps.setState({ ...deps.getState(), jobs: deps.getState().jobs.map((j) => (j.id === jobId ? { ...j, paused: true } : j)) })

    /** Each entry point: the call an agent makes, and what must not have changed when it is refused */
    const ENTRIES: Array<{ name: string; prepare: (deps: ReturnType<typeof setup>['deps']) => Promise<{ cmd: string; args: Record<string, unknown>; unchanged: () => unknown }> }> = [
      {
        name: 'jobs run (MCP run_job), a first run',
        prepare: async (deps) => {
          const jobId = await personsJob(deps, { auto: true })
          return { cmd: 'jobs-run', args: { id: jobId }, unchanged: () => [deps.getState().runs.length, deps.getState().jobs[0].pendingStart] }
        }
      },
      {
        name: 'run-start of the Job',
        prepare: async (deps) => {
          const jobId = await personsJob(deps, { auto: true })
          return { cmd: 'run-start', args: { run: jobId }, unchanged: () => [deps.getState().runs.length, deps.getState().jobs[0].pendingStart] }
        }
      },
      {
        name: 'run-start of a Run (its coordinator again)',
        prepare: async (deps) => {
          const runId = runOf(deps, await personsJob(deps))
          return { cmd: 'run-start', args: { run: runId }, unchanged: () => deps.getState().runs.find((r) => r.id === runId)!.coordinatorSessionId }
        }
      },
      {
        name: 'run-spawn (a later run)',
        prepare: async (deps) => {
          const jobId = await personsJob(deps)
          return { cmd: 'run-spawn', args: { run: jobId }, unchanged: () => deps.getState().runs.length }
        }
      },
      {
        name: 'runs resume (MCP resume_run)',
        prepare: async (deps) => {
          const runId = runOf(deps, await personsJob(deps))
          await paused(deps, runId)
          return { cmd: 'runs-resume', args: { id: runId }, unchanged: () => deps.getState().runs.find((r) => r.id === runId)!.paused }
        }
      },
      {
        name: 'run-resume of a paused schedule',
        prepare: async (deps) => {
          const jobId = await personsJob(deps, { schedule: { kind: 'daily', time: '09:00' } })
          await pausedSchedule(deps, jobId)
          return { cmd: 'run-resume', args: { run: jobId }, unchanged: () => deps.getState().jobs[0].paused }
        }
      },
      {
        name: 'runs reconverge (MCP reconverge_run)',
        prepare: async (deps) => {
          const runId = runOf(deps, await personsJob(deps))
          return { cmd: 'runs-reconverge', args: { id: runId }, unchanged: () => deps.getState().tasks.length }
        }
      }
    ]

    it('refuses an agent’s shell, an MCP client and a plugin at every entry point while the app-wide mode asks, changing nothing', async () => {
      for (const entry of ENTRIES)
        for (const caller of AGENTS) {
          const { deps, as } = setup(false)
          const { cmd, args, unchanged } = await entry.prepare(deps)
          const before = JSON.stringify(unchanged())
          const r = await as(caller, cmd, args)
          expect([r.status, reasonOf(r)], `${entry.name} ${JSON.stringify(caller)}`).toEqual([403, 'agent-profile-bypass-refused'])
          expect(JSON.stringify(unchanged()), `${entry.name} ${JSON.stringify(caller)}`).toBe(before)
        }
    })

    it('a person in the app or at their own shell is not asked, and an agent is let once the app-wide mode skips the checks', async () => {
      for (const entry of ENTRIES) {
        for (const caller of PEOPLE) {
          const { deps, appWideYolo, as } = setup(false)
          const { cmd, args } = await entry.prepare(deps)
          const r = await as(caller, cmd, args)
          expect(reasonOf(r), `${entry.name} ${JSON.stringify(caller)} ${JSON.stringify(r.body)}`).toBeUndefined()
          expect(appWideYolo, entry.name).not.toHaveBeenCalled()
        }
        for (const caller of AGENTS) {
          const { deps, as } = setup(true)
          const { cmd, args } = await entry.prepare(deps)
          const r = await as(caller, cmd, args)
          expect(reasonOf(r), `${entry.name} ${JSON.stringify(caller)} ${JSON.stringify(r.body)}`).toBeUndefined()
        }
      }
      // The run itself goes through for both
      const person = setup(false)
      expect((await person.as({ sessionId: '', role: 'cli' }, 'jobs-run', { id: await personsJob(person.deps, { auto: true }) })).status).toBe(200)
      const yolo = setup(true)
      expect((await yolo.as({ sessionId: '', role: 'mcp' }, 'jobs-run', { id: await personsJob(yolo.deps, { auto: true }) })).status).toBe(200)
    })

    // As task-create's inherited profile: a profile gone since, or one that checks permissions, starts as before; a store
    // that cannot be read refuses an agent (it may hold a bypass profile) and names the file
    it('a Job whose profile is gone or checks permissions runs for an agent; an unreadable store refuses it', async () => {
      const gone = setup(false)
      const goneJob = await personsJob(gone.deps, { auto: true })
      gone.deps.readAgentProfiles = async () => ({ version: 1, profiles: [] })
      expect((await gone.as({ sessionId: 'sess_agent', role: 'cli' }, 'jobs-run', { id: goneJob })).status).toBe(200)
      const asks = setup(false)
      const asksJob = idOf(await handleCommand(asks.deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_ask', auto: true }))
      expect((await asks.as({ sessionId: '', role: 'mcp' }, 'jobs-run', { id: asksJob })).status).toBe(200)
      expect(asks.appWideYolo).not.toHaveBeenCalled()
      const damaged = setup(false)
      const damagedJob = await personsJob(damaged.deps, { auto: true })
      damaged.deps.readAgentProfiles = async () => {
        throw new RepairNeeded('agent-profiles.json is damaged; a copy was kept beside it', 'agent-profiles.json')
      }
      expect(await damaged.as({ sessionId: '', role: 'mcp' }, 'jobs-run', { id: damagedJob })).toMatchObject({ status: 409, body: { repair: 'agent-profiles.json' } })
      expect(damaged.deps.getState().runs).toHaveLength(0)
      expect((await damaged.as({ sessionId: APP_CALLER }, 'jobs-run', { id: damagedJob })).status).toBe(200)
    })
  })

  // Fourth follow-up, the same decision: the work a start sets going may run as a profile its own Tasks hold, in a Job
  // with none. The run-start family also asks the profiles of the Run's Tasks not finished yet (for runs reconverge,
  // whose repair borrows a finished Task's, every ordinary Task's) or of the Job's plan a new Run copies; and starting
  // one Task's worker (worker-start, tasks dispatch) asks that Task's. Astera's coordinator of its own Run and the
  // automatic placing (the app's and the Host's own callers) are not asked; a person is not asked
  describe('work whose own Task holds such a profile, in a Job with none', () => {
    type Deps = ReturnType<typeof setup>['deps']
    const plainJob = async (deps: Deps, extra: Record<string, unknown> = {}): Promise<string> => {
      await handleCommand(deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p', ...extra })
      return deps.getState().jobs.at(-1)!.id
    }
    const runOf = (deps: Deps, jobId: string): string => deps.getState().runs.find((r) => r.jobId === jobId)!.id
    /** A Task a person made as the bypass profile, in a Job's plan or a Run */
    const personsTask = async (deps: Deps, target: string): Promise<string> =>
      idOf(await handleCommand(deps, { sessionId: APP_CALLER }, 'task-create', { run: target, spec: 's', account: 'acc1', agentProfileId: 'ap_b' }))
    const patch = async (deps: Deps, f: (s: ReturnType<Deps['getState']>) => ReturnType<Deps['getState']>): Promise<void> => deps.setState(f(deps.getState()))
    const taskStatus = (deps: Deps, id: string, status: 'completed'): Promise<void> =>
      patch(deps, (s) => ({ ...s, tasks: s.tasks.map((t) => (t.id === id ? { ...t, status } : t)) }))

    const ENTRIES: Array<{ name: string; prepare: (deps: Deps) => Promise<{ cmd: string; args: Record<string, unknown>; unchanged: () => unknown }> }> = [
      {
        name: 'jobs run, a plan Task',
        prepare: async (deps) => {
          const jobId = await plainJob(deps, { auto: true })
          await personsTask(deps, jobId)
          return { cmd: 'jobs-run', args: { id: jobId }, unchanged: () => deps.getState().runs.length }
        }
      },
      {
        name: 'run-spawn, a plan Task',
        prepare: async (deps) => {
          const jobId = await plainJob(deps)
          await personsTask(deps, jobId)
          return { cmd: 'run-spawn', args: { run: jobId }, unchanged: () => deps.getState().runs.length }
        }
      },
      {
        name: 'run-resume of a schedule, a plan Task',
        prepare: async (deps) => {
          const jobId = await plainJob(deps, { schedule: { kind: 'daily', time: '09:00' } })
          await personsTask(deps, jobId)
          await patch(deps, (s) => ({ ...s, jobs: s.jobs.map((j) => (j.id === jobId ? { ...j, paused: true } : j)) }))
          return { cmd: 'run-resume', args: { run: jobId }, unchanged: () => deps.getState().jobs[0].paused }
        }
      },
      {
        name: 'run-start of a Run, a Task not finished',
        prepare: async (deps) => {
          const runId = runOf(deps, await plainJob(deps))
          await personsTask(deps, runId)
          return { cmd: 'run-start', args: { run: runId }, unchanged: () => deps.getState().runs.find((r) => r.id === runId)!.coordinatorSessionId }
        }
      },
      {
        name: 'runs resume, a Task not finished',
        prepare: async (deps) => {
          const runId = runOf(deps, await plainJob(deps))
          await personsTask(deps, runId)
          await patch(deps, (s) => ({ ...s, runs: s.runs.map((r) => (r.id === runId ? { ...r, paused: true } : r)) }))
          return { cmd: 'runs-resume', args: { id: runId }, unchanged: () => deps.getState().runs.find((r) => r.id === runId)!.paused }
        }
      },
      {
        name: 'runs reconverge, a finished Task its repair would borrow',
        prepare: async (deps) => {
          const runId = runOf(deps, await plainJob(deps))
          await taskStatus(deps, await personsTask(deps, runId), 'completed')
          return { cmd: 'runs-reconverge', args: { id: runId }, unchanged: () => deps.getState().tasks.length }
        }
      }
    ]

    it('the run-start family refuses an agent while the app-wide mode asks, changing nothing', async () => {
      for (const entry of ENTRIES)
        for (const caller of AGENTS) {
          const { deps, as } = setup(false)
          const { cmd, args, unchanged } = await entry.prepare(deps)
          const before = JSON.stringify(unchanged())
          const r = await as(caller, cmd, args)
          expect([r.status, reasonOf(r)], `${entry.name} ${JSON.stringify(caller)}`).toEqual([403, 'agent-profile-bypass-refused'])
          expect(JSON.stringify(unchanged()), `${entry.name} ${JSON.stringify(caller)}`).toBe(before)
        }
    })

    it('the run-start family lets a person, and an agent once the app-wide mode skips the checks', async () => {
      for (const entry of ENTRIES) {
        for (const caller of PEOPLE) {
          const { deps, appWideYolo, as } = setup(false)
          const { cmd, args } = await entry.prepare(deps)
          const r = await as(caller, cmd, args)
          expect(reasonOf(r), `${entry.name} ${JSON.stringify(caller)} ${JSON.stringify(r.body)}`).toBeUndefined()
          expect(appWideYolo, entry.name).not.toHaveBeenCalled()
        }
        for (const caller of AGENTS) {
          const { deps, as } = setup(true)
          const { cmd, args } = await entry.prepare(deps)
          expect(reasonOf(await as(caller, cmd, args)), `${entry.name} ${JSON.stringify(caller)}`).toBeUndefined()
        }
      }
    })

    it('a Task finished already is not asked about when its Run resumes; an unreadable store refuses an agent', async () => {
      const { deps, as } = setup(false)
      const runId = runOf(deps, await plainJob(deps))
      await taskStatus(deps, await personsTask(deps, runId), 'completed')
      await patch(deps, (s) => ({ ...s, runs: s.runs.map((r) => (r.id === runId ? { ...r, paused: true } : r)) }))
      expect(reasonOf(await as({ sessionId: 'sess_agent', role: 'cli' }, 'runs-resume', { id: runId }))).toBeUndefined()
      const damaged = setup(false)
      const jobId = await plainJob(damaged.deps, { auto: true })
      await personsTask(damaged.deps, jobId)
      damaged.deps.readAgentProfiles = async () => {
        throw new RepairNeeded('agent-profiles.json is damaged; a copy was kept beside it', 'agent-profiles.json')
      }
      expect(await damaged.as({ sessionId: '', role: 'mcp' }, 'jobs-run', { id: jobId })).toMatchObject({ status: 409, body: { repair: 'agent-profiles.json' } })
      expect(damaged.deps.getState().runs).toHaveLength(0)
    })

    /** A ready Task a person made as the bypass profile, in a Run of a Job with none */
    const readyTask = async (deps: Deps): Promise<{ runId: string; taskId: string }> => {
      const runId = runOf(deps, await plainJob(deps))
      return { runId, taskId: await personsTask(deps, runId) }
    }
    const start = (taskId: string) => ({ task: taskId, agent: 'codex', account: 'acc1', worktree: 'current' })
    const opened = (deps: Deps): number => deps.getState().dispatches.length

    it('worker-start refuses an agent a Task held by such a profile while the app-wide mode asks, opening nothing', async () => {
      for (const caller of AGENTS) {
        const { deps, as } = setup(false)
        const { taskId } = await readyTask(deps)
        const r = await as(caller, 'worker-start', start(taskId))
        expect([r.status, reasonOf(r)], JSON.stringify(caller)).toEqual([403, 'agent-profile-bypass-refused'])
        expect(opened(deps), JSON.stringify(caller)).toBe(0)
      }
      // The coordinator of another Run is no coordinator of this one
      const { deps, as } = setup(false)
      const { taskId } = await readyTask(deps)
      await handleCommand(deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'other', cwd: 'D:/p' })
      await patch(deps, (s) => ({ ...s, runs: s.runs.map((r, i) => (i === 1 ? { ...r, coordinatorSessionId: 'sess_coord' } : r)) }))
      expect(reasonOf(await as({ sessionId: 'sess_coord', role: 'cli' }, 'worker-start', start(taskId)))).toBe('agent-profile-bypass-refused')
    })

    it('worker-start lets a person, the automatic placing, its Run’s own coordinator, and an agent under yolo', async () => {
      const LOOPS: Caller[] = [{ sessionId: APP_CALLER }, { sessionId: HOST_CALLER }]
      for (const caller of [...PEOPLE, ...LOOPS]) {
        const { deps, appWideYolo, as } = setup(false)
        const { taskId } = await readyTask(deps)
        const r = await as(caller, 'worker-start', start(taskId))
        expect(r.status, `${JSON.stringify(caller)} ${JSON.stringify(r.body)}`).toBe(200)
        expect(appWideYolo).not.toHaveBeenCalled()
      }
      const own = setup(false)
      const mine = await readyTask(own.deps)
      await patch(own.deps, (s) => ({ ...s, runs: s.runs.map((r) => (r.id === mine.runId ? { ...r, coordinatorSessionId: 'sess_coord' } : r)) }))
      const coordinated = await own.as({ sessionId: 'sess_coord', role: 'cli' }, 'worker-start', start(mine.taskId))
      expect(coordinated.status, JSON.stringify(coordinated.body)).toBe(200)
      for (const caller of AGENTS.filter((c) => c.role !== 'mcp')) {
        const { deps, as } = setup(true)
        const { taskId } = await readyTask(deps)
        expect((await as(caller, 'worker-start', start(taskId))).status, JSON.stringify(caller)).toBe(200)
      }
      // A Task with no profile is placed by an agent as before, nothing read
      const plain = setup(false)
      const runId = runOf(plain.deps, await plainJob(plain.deps))
      const plainTask = idOf(await handleCommand(plain.deps, { sessionId: APP_CALLER }, 'task-create', { run: runId, spec: 's', account: 'acc1' }))
      plain.deps.readAgentProfiles = async () => {
        throw new Error('not read')
      }
      expect((await plain.as({ sessionId: 'sess_agent', role: 'cli' }, 'worker-start', start(plainTask))).status).toBe(200)
    })

    it('tasks dispatch refuses an agent such a Task while the app-wide mode asks, and places it for a person or under yolo', async () => {
      const placed = (deps: Deps) => {
        const dispatchTask = vi.fn(async () => ({ status: 200, body: {} }))
        deps.dispatchTask = dispatchTask
        return dispatchTask
      }
      for (const caller of AGENTS) {
        const { deps, as } = setup(false)
        const { taskId } = await readyTask(deps)
        const dispatchTask = placed(deps)
        const r = await as(caller, 'tasks-dispatch', { id: taskId })
        expect([r.status, reasonOf(r)], JSON.stringify(caller)).toEqual([403, 'agent-profile-bypass-refused'])
        expect(dispatchTask).not.toHaveBeenCalled()
      }
      for (const caller of PEOPLE) {
        const { deps, as } = setup(false)
        const { taskId } = await readyTask(deps)
        const dispatchTask = placed(deps)
        expect((await as(caller, 'tasks-dispatch', { id: taskId })).status, JSON.stringify(caller)).toBe(200)
        expect(dispatchTask).toHaveBeenCalledWith(taskId)
      }
      for (const caller of AGENTS) {
        const { deps, as } = setup(true)
        const { taskId } = await readyTask(deps)
        const dispatchTask = placed(deps)
        expect((await as(caller, 'tasks-dispatch', { id: taskId })).status, JSON.stringify(caller)).toBe(200)
        expect(dispatchTask).toHaveBeenCalledWith(taskId)
      }
    })
  })

  // Fifth follow-up (the review's reproduction): the gate reads agent-profiles.json, a disk read in the Host, and a command
  // that took its state before that read committed it over whatever landed meanwhile; two worker-starts at once kept one
  // Dispatch of two. The gate is asked before the command reads its state, as the plugin checks are
  describe('the gate is asked before the command reads its state', () => {
    type Deps = ReturnType<typeof setup>['deps']
    const AGENT: Caller = { sessionId: 'sess_agent', role: 'cli' }
    const MCP: Caller = { sessionId: '', role: 'mcp' }
    /** Holds the profile read open until the returned call, as a slow disk would */
    const holding = (deps: Deps): (() => void) => {
      const read = deps.readAgentProfiles!
      let open: () => void = () => {}
      const held = new Promise<void>((r) => (open = r))
      deps.readAgentProfiles = async () => {
        await held
        return read()
      }
      return open
    }
    const mark = async (deps: Deps): Promise<void> => {
      const s = deps.getState()
      await deps.setState({ ...s, projects: [...s.projects, { id: 'prj_marker', path: 'D:/marker', name: 'marker', createdAt: NOW } as never] })
    }
    const marked = (deps: Deps): boolean => deps.getState().projects.some((p) => p.id === 'prj_marker')
    /** A person's Job made as the `ask` profile (the gate reads the store and lets the start go) */
    const asksJob = async (deps: Deps, extra: Record<string, unknown> = {}): Promise<string> => {
      await handleCommand(deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'ap_ask', ...extra })
      return deps.getState().jobs.at(-1)!.id
    }
    const asksTask = async (deps: Deps, extra: Record<string, unknown> = {}): Promise<{ runId: string; taskId: string }> => {
      await handleCommand(deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p', ...extra })
      const runId = deps.getState().runs.at(-1)!.id
      return { runId, taskId: idOf(await handleCommand(deps, { sessionId: APP_CALLER }, 'task-create', { run: runId, spec: 's', account: 'acc1', agentProfileId: 'ap_ask' })) }
    }
    const ENTRIES: Array<{ name: string; prepare: (deps: Deps) => Promise<{ caller: Caller; cmd: string; args: Record<string, unknown> }> }> = [
      {
        name: 'runs resume (MCP resume_run)',
        prepare: async (deps) => {
          const jobId = await asksJob(deps)
          const runId = deps.getState().runs.find((r) => r.jobId === jobId)!.id
          await deps.setState({ ...deps.getState(), runs: deps.getState().runs.map((r) => (r.id === runId ? { ...r, paused: true } : r)) })
          return { caller: MCP, cmd: 'runs-resume', args: { id: runId } }
        }
      },
      { name: 'jobs run (MCP run_job)', prepare: async (deps) => ({ caller: MCP, cmd: 'jobs-run', args: { id: await asksJob(deps, { auto: true }) } }) },
      { name: 'run-start of a Job', prepare: async (deps) => ({ caller: AGENT, cmd: 'run-start', args: { run: await asksJob(deps, { auto: true }) } }) },
      { name: 'run-spawn', prepare: async (deps) => ({ caller: AGENT, cmd: 'run-spawn', args: { run: await asksJob(deps) } }) },
      {
        name: 'run-resume of a schedule',
        prepare: async (deps) => {
          const jobId = await asksJob(deps, { schedule: { kind: 'daily', time: '09:00' } })
          await deps.setState({ ...deps.getState(), jobs: deps.getState().jobs.map((j) => (j.id === jobId ? { ...j, paused: true } : j)) })
          return { caller: AGENT, cmd: 'run-resume', args: { run: jobId } }
        }
      },
      {
        name: 'worker-start',
        prepare: async (deps) => ({ caller: AGENT, cmd: 'worker-start', args: { task: (await asksTask(deps)).taskId, agent: 'codex', account: 'acc1', worktree: 'current' } })
      },
      {
        name: 'task-update back to ready',
        prepare: async (deps) => {
          const { taskId } = await asksTask(deps)
          await deps.setState({ ...deps.getState(), tasks: deps.getState().tasks.map((t) => (t.id === taskId ? { ...t, status: 'failed' as const, consecutiveFailures: FAILURE_LIMIT } : t)) })
          return { caller: AGENT, cmd: 'task-update', args: { id: taskId, status: 'ready' } }
        }
      }
    ]

    it('keeps a write that lands while the gate reads the profiles', async () => {
      for (const entry of ENTRIES) {
        const { deps, as } = setup(false)
        const { caller, cmd, args } = await entry.prepare(deps)
        const release = holding(deps)
        const pending = as(caller, cmd, args)
        await new Promise((r) => setTimeout(r, 5))
        await mark(deps)
        release()
        const r = await pending
        expect(r.status, `${entry.name} ${JSON.stringify(r.body)}`).toBe(200)
        expect(marked(deps), `${entry.name}: the write during the read survives`).toBe(true)
      }
    })

    it('two worker-starts at once by an agent each keep their Dispatch, profiled or not', async () => {
      for (const profiled of [true, false]) {
        const { deps, as } = setup(false)
        let n = 0
        deps.startWorker = async () => ({ sessionId: `sess${++n}`, cwd: 'D:/p', specPath: `D:/p/orch/specs/${n}.md` })
        await handleCommand(deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p', concurrency: 3 })
        const runId = deps.getState().runs[0].id
        const ids: string[] = []
        for (const spec of ['a', 'b'])
          ids.push(idOf(await handleCommand(deps, { sessionId: APP_CALLER }, 'task-create', { run: runId, spec, account: 'acc1', ...(profiled ? { agentProfileId: 'ap_ask' } : {}) })))
        const replies = await Promise.all(ids.map((task) => as(AGENT, 'worker-start', { task, agent: 'codex', account: 'acc1', worktree: 'current' })))
        expect(replies.map((r) => r.status), `${profiled} ${JSON.stringify(replies.map((r) => r.body))}`).toEqual([200, 200])
        expect(deps.getState().dispatches.map((d) => d.taskId).sort(), `${profiled}: both Dispatches are in the state`).toEqual([...ids].sort())
      }
    })
  })

  // Fifth follow-up, the same decision: task-update moving a failed, circuit-broken or finished Task back to ready (or
  // pending) re-arms it, and the loop then places it (slotsToFill). For a Task held by a bypass profile that is a restart:
  // an agent is refused while the app asks; the coordinator Astera started for its Run and a person are not asked
  describe('task-update re-arming a Task held by such a profile', () => {
    type Deps = ReturnType<typeof setup>['deps']
    /** A person's app-placed Run of a Job with none: a Task made as `profile` (none for null) and circuit-broken, and
     *  `another` Task not started yet, which keeps the Run running */
    const broken = async (deps: Deps, profile: string | null = 'ap_b', another = false): Promise<{ runId: string; taskId: string }> => {
      const jobId = idOf(await handleCommand(deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true }))
      await handleCommand(deps, { sessionId: APP_CALLER }, 'task-create', { run: jobId, spec: 's', account: 'acc1', ...(profile !== null ? { agentProfileId: profile } : {}) })
      if (another) await handleCommand(deps, { sessionId: APP_CALLER }, 'task-create', { run: jobId, spec: 'later', account: 'acc1' })
      await handleCommand(deps, { sessionId: APP_CALLER }, 'run-start', { run: jobId })
      const s = deps.getState()
      const runId = s.runs[0].id
      const taskId = s.tasks.find((t) => t.runId === runId && t.spec === 's')!.id
      await deps.setState({ ...s, tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status: 'failed' as const, consecutiveFailures: FAILURE_LIMIT } : t)) })
      return { runId, taskId }
    }
    const offered = (deps: Deps, taskId: string): boolean => slotsToFill(deps.getState()).some((x) => x.taskId === taskId)
    const rearm = (taskId: string, status = 'ready') => ({ id: taskId, status })

    it('refuses an agent while the app-wide mode asks, leaving the Task as it was and unplaced', async () => {
      for (const caller of AGENTS)
        for (const status of ['ready', 'pending']) {
          const { deps, as } = setup(false)
          const { taskId } = await broken(deps)
          const r = await as(caller, 'task-update', rearm(taskId, status))
          expect([r.status, reasonOf(r)], `${JSON.stringify(caller)} ${status}`).toEqual([403, 'agent-profile-bypass-refused'])
          expect(deps.getState().tasks.find((t) => t.id === taskId)).toMatchObject({ status: 'failed', consecutiveFailures: FAILURE_LIMIT })
          expect(offered(deps, taskId)).toBe(false)
        }
    })

    it('lets a person, the coordinator Astera started for the Run, and an agent under yolo, and the loop places it', async () => {
      for (const caller of PEOPLE) {
        const { deps, appWideYolo, as } = setup(false)
        const { taskId } = await broken(deps)
        expect((await as(caller, 'task-update', rearm(taskId))).status, JSON.stringify(caller)).toBe(200)
        expect(offered(deps, taskId), JSON.stringify(caller)).toBe(true)
        expect(appWideYolo).not.toHaveBeenCalled()
      }
      // drivesRun's coordinator carries out a Run still running: here its other Task is not started yet
      const own = setup(false)
      const mine = await broken(own.deps, 'ap_b', true)
      await own.deps.setState({ ...own.deps.getState(), runs: own.deps.getState().runs.map((r) => (r.id === mine.runId ? { ...r, coordinatorSessionId: 'sess_coord' } : r)) })
      expect((await own.as({ sessionId: 'sess_coord', role: 'cli' }, 'task-update', rearm(mine.taskId))).status).toBe(200)
      for (const caller of AGENTS) {
        const { deps, as } = setup(true)
        const { taskId } = await broken(deps)
        expect((await as(caller, 'task-update', rearm(taskId))).status, JSON.stringify(caller)).toBe(200)
      }
    })

    it('asks nothing for a Task with no profile or a move that re-arms nothing; an unreadable store refuses an agent', async () => {
      const plain = setup(false)
      const p = await broken(plain.deps, null)
      plain.deps.readAgentProfiles = async () => {
        throw new Error('not read')
      }
      expect((await plain.as({ sessionId: 'sess_agent', role: 'cli' }, 'task-update', rearm(p.taskId))).status).toBe(200)
      const done = setup(false)
      const d = await broken(done.deps)
      expect((await done.as({ sessionId: '', role: 'mcp' }, 'task-update', rearm(d.taskId, 'completed'))).status).toBe(200)
      const damaged = setup(false)
      const x = await broken(damaged.deps)
      damaged.deps.readAgentProfiles = async () => {
        throw new RepairNeeded('agent-profiles.json is damaged; a copy was kept beside it', 'agent-profiles.json')
      }
      expect(await damaged.as({ sessionId: 'sess_agent', role: 'cli' }, 'task-update', rearm(x.taskId))).toMatchObject({ status: 409, body: { repair: 'agent-profiles.json' } })
      expect(offered(damaged.deps, x.taskId)).toBe(false)
    })
  })

  // Sixth follow-up, the person's decision: answering a stopped Task's question only lets it continue and is not asked;
  // an answer that opens a new attempt is a restart. The exhausted Gate's retry-once opens a repair Dispatch (repairOnce),
  // so for a Task held by such a profile an agent is refused while the app asks; mark-failed and a plain answer are not
  describe('answering a question of a Task held by such a profile', () => {
    type Deps = ReturnType<typeof setup>['deps']
    /** A person's Run with a Task made as `profile`, stopped on an open Gate of `kind` (the exhausted one offers
     *  retry-once and mark-failed); `repairOnce` records the Tasks it opened a repair for */
    const stopped = async (deps: Deps, kind?: 'convergence-exhausted', profile: string | null = 'ap_b') => {
      const repairs: string[] = []
      deps.repairOnce = async (a) => {
        repairs.push(a.taskId)
        if (a.from) await deps.setState(a.from)
        return { ok: true }
      }
      await handleCommand(deps, { sessionId: APP_CALLER }, 'run-create', { objective: 'o', cwd: 'D:/p' })
      const runId = deps.getState().runs[0].id
      const taskId = idOf(await handleCommand(deps, { sessionId: APP_CALLER }, 'task-create', { run: runId, spec: 's', account: 'acc1', ...(profile !== null ? { agentProfileId: profile } : {}) }))
      const s = deps.getState()
      await deps.setState({
        ...s,
        tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, status: 'blocked' as const } : t)),
        gates: [...s.gates, { id: 'gate_q', runId, taskId, question: 'q?', status: 'open', createdAt: NOW, ...(kind ? { kind, options: ['retry-once', 'mark-failed'] } : {}) }]
      })
      return { runId, taskId, repairs, gate: () => deps.getState().gates.find((g) => g.id === 'gate_q')! }
    }
    const retryOnce = { id: 'gate_q', resolution: 'retry-once' }

    it('refuses an agent’s retry-once while the app-wide mode asks, opening nothing and leaving the question open', async () => {
      for (const caller of AGENTS) {
        const { deps, as } = setup(false)
        const q = await stopped(deps, 'convergence-exhausted')
        const r = await as(caller, 'gate-resolve', retryOnce)
        expect([r.status, reasonOf(r)], JSON.stringify(caller)).toEqual([403, 'agent-profile-bypass-refused'])
        expect(q.repairs).toEqual([])
        expect(q.gate().status).toBe('open')
      }
      // The public name (questions answer, MCP answer_question) goes through the same door
      const { deps, as } = setup(false)
      const q = await stopped(deps, 'convergence-exhausted')
      const r = await as({ sessionId: '', role: 'mcp' }, 'questions-answer', { id: 'gate_q', answer: 'retry-once' })
      expect([r.status, reasonOf(r)]).toEqual([403, 'agent-profile-bypass-refused'])
      expect(q.repairs).toEqual([])
    })

    it('lets an agent answer a question or mark the Task failed, and lets a person, its Run’s coordinator and yolo retry once', async () => {
      for (const caller of AGENTS) {
        const plain = setup(false)
        const q = await stopped(plain.deps)
        expect((await plain.as(caller, 'questions-answer', { id: 'gate_q', answer: 'go on' })).status, JSON.stringify(caller)).toBe(200)
        expect(q.gate().status).toBe('resolved')
        expect(plain.appWideYolo).not.toHaveBeenCalled()
        const giving = setup(false)
        await stopped(giving.deps, 'convergence-exhausted')
        expect((await giving.as(caller, 'gate-resolve', { id: 'gate_q', resolution: 'mark-failed' })).status, JSON.stringify(caller)).toBe(200)
      }
      for (const caller of PEOPLE) {
        const { deps, appWideYolo, as } = setup(false)
        const q = await stopped(deps, 'convergence-exhausted')
        expect((await as(caller, 'gate-resolve', retryOnce)).status, JSON.stringify(caller)).toBe(200)
        expect(q.repairs).toEqual([q.taskId])
        expect(appWideYolo).not.toHaveBeenCalled()
      }
      const own = setup(false)
      const mine = await stopped(own.deps, 'convergence-exhausted')
      await own.deps.setState({ ...own.deps.getState(), runs: own.deps.getState().runs.map((r) => (r.id === mine.runId ? { ...r, coordinatorSessionId: 'sess_coord' } : r)) })
      expect((await own.as({ sessionId: 'sess_coord', role: 'cli' }, 'gate-resolve', retryOnce)).status).toBe(200)
      expect(mine.repairs).toEqual([mine.taskId])
      for (const caller of AGENTS) {
        const { deps, as } = setup(true)
        const q = await stopped(deps, 'convergence-exhausted')
        expect((await as(caller, 'gate-resolve', retryOnce)).status, JSON.stringify(caller)).toBe(200)
        expect(q.repairs).toEqual([q.taskId])
      }
    })

    // Eighth follow-up, the ruling (the final review's reproduction): gate-resolve takes any text, and on the exhausted
    // question any answer but mark-failed unblocks the Task to ready, where the loop places it again. For an agent that is
    // a restart; a person's free answer is not asked
    it('refuses an agent any answer but mark-failed on the exhausted question; a person and yolo answer freely', async () => {
      for (const caller of AGENTS)
        for (const answer of ['go on', 'retry-once']) {
          const { deps, as } = setup(false)
          const q = await stopped(deps, 'convergence-exhausted')
          const r = await as(caller, 'questions-answer', { id: 'gate_q', answer })
          expect([r.status, reasonOf(r)], `${answer} ${JSON.stringify(caller)}`).toEqual([403, 'agent-profile-bypass-refused'])
          expect(q.gate().status).toBe('open')
          expect(deps.getState().tasks.find((t) => t.id === q.taskId)!.status).toBe('blocked')
        }
      for (const caller of PEOPLE) {
        const { deps, appWideYolo, as } = setup(false)
        const q = await stopped(deps, 'convergence-exhausted')
        expect((await as(caller, 'questions-answer', { id: 'gate_q', answer: 'go on' })).status, JSON.stringify(caller)).toBe(200)
        expect(q.gate().status).toBe('resolved')
        expect(appWideYolo).not.toHaveBeenCalled()
      }
      for (const caller of AGENTS) {
        const { deps, as } = setup(true)
        const q = await stopped(deps, 'convergence-exhausted')
        expect((await as(caller, 'questions-answer', { id: 'gate_q', answer: 'go on' })).status, JSON.stringify(caller)).toBe(200)
        expect(q.gate().status).toBe('resolved')
      }
    })

    it('asks nothing for a Task with no profile; an unreadable store refuses an agent’s retry-once', async () => {
      const plain = setup(false)
      const p = await stopped(plain.deps, 'convergence-exhausted', null)
      plain.deps.readAgentProfiles = async () => {
        throw new Error('not read')
      }
      expect((await plain.as({ sessionId: 'sess_agent', role: 'cli' }, 'gate-resolve', retryOnce)).status).toBe(200)
      expect(p.repairs).toEqual([p.taskId])
      const damaged = setup(false)
      const d = await stopped(damaged.deps, 'convergence-exhausted')
      damaged.deps.readAgentProfiles = async () => {
        throw new RepairNeeded('agent-profiles.json is damaged; a copy was kept beside it', 'agent-profiles.json')
      }
      expect(await damaged.as({ sessionId: '', role: 'plugin' }, 'gate-resolve', retryOnce)).toMatchObject({ status: 409, body: { repair: 'agent-profiles.json' } })
      expect(d.repairs).toEqual([])
      expect(d.gate().status).toBe('open')
    })
  })

  // Seventh follow-up, the ruling: a GitHub question's continue and retry start the GitHub step afresh with its failures
  // reset (answerGitHubGate), the same effect as task-update's re-arm. The step's repairs run as the profile of the
  // latest finished ordinary Task (workerProfileOf), so that profile is asked; other answers are not
  describe('answering a GitHub question whose step repairs as such a profile', () => {
    type Deps = ReturnType<typeof setup>['deps']
    const GITHUB = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
    /** A person's lifecycle Run: its finished Task made as `profile`, with its attempt, and the GitHub step stopped on an
     *  open question of `kind` offering `options`, two failures in */
    const stoppedStep = async (deps: Deps, kind = 'github-carry', options = ['retry', 'mark-failed'], profile: string | null = 'ap_b'): Promise<void> => {
      await deps.setState({
        ...emptyState(),
        jobs: [{ id: 'job_g', objective: 'o', cwd: 'D:/p', createdAt: NOW, github: GITHUB, convergence: {} }],
        runs: [{ id: 'run_g', jobId: 'job_g', ordinal: 1, createdAt: NOW, worktree: 'D:/wt/run' }],
        tasks: [
          { id: 'tsk_a', runId: 'run_g', title: 'a', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW, ...(profile !== null ? { agentProfileId: profile } : {}) },
          {
            id: 'tsk_l', runId: 'run_g', kind: 'lifecycle', title: 'GitHub', spec: 's', deps: ['tsk_a'], status: 'blocked', validateConfigIds: ['github:ci'],
            consecutiveFailures: 2, createdAt: NOW, updatedAt: NOW, ciWait: { since: NOW, done: [], pr: 12, sha: 'c'.repeat(40), waitingSince: NOW }
          }
        ],
        dispatches: [{ id: 'dsp_a', taskId: 'tsk_a', provider: 'codex', accountId: 'acc1', sessionId: 'sess_w', cwd: 'D:/p', specPath: '', startedAt: NOW, workerState: 'ready', retained: false, outcome: 'succeeded', endedAt: NOW }],
        gates: [{ id: 'gate_g', runId: 'run_g', taskId: 'tsk_l', question: 'q', kind: kind as never, options, status: 'open', createdAt: NOW }]
      })
    }
    const step = (deps: Deps) => deps.getState().tasks.find((t) => t.id === 'tsk_l')!
    const gateOf = (deps: Deps) => deps.getState().gates.find((g) => g.id === 'gate_g')!

    it('refuses an agent’s continue or retry while the app-wide mode asks, leaving the step stopped', async () => {
      for (const [kind, answer] of [['github-carry', 'retry'], ['github-external-head', 'continue']] as const)
        for (const caller of AGENTS) {
          const { deps, as } = setup(false)
          await stoppedStep(deps, kind, [answer, 'mark-failed'])
          const r = await as(caller, 'gate-resolve', { id: 'gate_g', resolution: answer })
          expect([r.status, reasonOf(r)], `${answer} ${JSON.stringify(caller)}`).toEqual([403, 'agent-profile-bypass-refused'])
          expect(gateOf(deps).status).toBe('open')
          expect(step(deps)).toMatchObject({ status: 'blocked', consecutiveFailures: 2 })
        }
    })

    it('lets a person, the Run’s own coordinator and an agent under yolo retry it; another answer is not asked', async () => {
      for (const caller of PEOPLE) {
        const { deps, appWideYolo, as } = setup(false)
        await stoppedStep(deps)
        expect((await as(caller, 'gate-resolve', { id: 'gate_g', resolution: 'retry' })).status, JSON.stringify(caller)).toBe(200)
        expect(step(deps).consecutiveFailures, JSON.stringify(caller)).toBe(0)
        expect(appWideYolo).not.toHaveBeenCalled()
      }
      const own = setup(false)
      await stoppedStep(own.deps)
      await own.deps.setState({ ...own.deps.getState(), runs: own.deps.getState().runs.map((r) => ({ ...r, coordinatorSessionId: 'sess_coord' })) })
      expect((await own.as({ sessionId: 'sess_coord', role: 'cli' }, 'gate-resolve', { id: 'gate_g', resolution: 'retry' })).status).toBe(200)
      for (const caller of AGENTS) {
        const { deps, as } = setup(true)
        await stoppedStep(deps)
        expect((await as(caller, 'gate-resolve', { id: 'gate_g', resolution: 'retry' })).status, JSON.stringify(caller)).toBe(200)
        expect(step(deps).consecutiveFailures).toBe(0)
      }
      // Back to the same wait, or giving up, starts nothing afresh
      for (const [kind, options, answer] of [['github-no-ci', ['wait', 'mark-failed'], 'wait'], ['github-carry', ['retry', 'mark-failed'], 'mark-failed']] as const) {
        const { deps, appWideYolo, as } = setup(false)
        await stoppedStep(deps, kind, [...options])
        expect((await as({ sessionId: '', role: 'mcp' }, 'gate-resolve', { id: 'gate_g', resolution: answer })).status, answer).toBe(200)
        expect(appWideYolo).not.toHaveBeenCalled()
      }
    })

    // Eighth follow-up (the final review's reproduction): a lifecycle Task holds no profile of its own, its repairs borrow
    // one (workerProfileOf), so task-update's re-arm of a failed step, or of one stopped on a GitHub question, asks that
    // one; otherwise it sidesteps the gated retry
    it('task-update re-arming the step, failed or stopped on a question, asks the profile its repairs borrow', async () => {
      const failed = async (deps: Deps): Promise<void> => {
        await stoppedStep(deps)
        await deps.setState({
          ...deps.getState(),
          gates: [],
          tasks: deps.getState().tasks.map((t) => (t.id === 'tsk_l' ? { ...t, status: 'failed' as const, consecutiveFailures: FAILURE_LIMIT } : t))
        })
      }
      for (const prepare of [failed, (deps: Deps) => stoppedStep(deps)])
        for (const caller of AGENTS) {
          const { deps, as } = setup(false)
          await prepare(deps)
          const before = step(deps)
          const r = await as(caller, 'task-update', { id: 'tsk_l', status: 'ready' })
          expect([r.status, reasonOf(r)], JSON.stringify(caller)).toEqual([403, 'agent-profile-bypass-refused'])
          expect(step(deps)).toMatchObject({ status: before.status, consecutiveFailures: before.consecutiveFailures })
          expect(lifecycleToStart(deps.getState()).some((x) => x.taskId === 'tsk_l')).toBe(false)
        }
      for (const caller of PEOPLE) {
        const { deps, as } = setup(false)
        await failed(deps)
        expect((await as(caller, 'task-update', { id: 'tsk_l', status: 'ready' })).status, JSON.stringify(caller)).toBe(200)
        expect(lifecycleToStart(deps.getState()).some((x) => x.taskId === 'tsk_l'), JSON.stringify(caller)).toBe(true)
      }
      const yolo = setup(true)
      await failed(yolo.deps)
      expect((await yolo.as({ sessionId: '', role: 'mcp' }, 'task-update', { id: 'tsk_l', status: 'ready' })).status).toBe(200)
    })

    // Ninth follow-up (the review): starting or resuming the Run asks its unfinished Tasks' profiles, and the GitHub step,
    // unfinished, holds none of its own; the one its repairs borrow (workerProfileOf) is asked, in a Job with none
    it('runs resume and run-start of the Run ask the profile its unfinished GitHub step borrows', async () => {
      const entries = [
        {
          cmd: 'runs-resume',
          args: { id: 'run_g' },
          prepare: async (deps: Deps) => {
            await stoppedStep(deps)
            await deps.setState({ ...deps.getState(), runs: deps.getState().runs.map((r) => ({ ...r, paused: true })) })
          }
        },
        { cmd: 'run-start', args: { run: 'run_g' }, prepare: (deps: Deps) => stoppedStep(deps) }
      ]
      for (const { cmd, args, prepare } of entries) {
        for (const caller of AGENTS) {
          const { deps, as } = setup(false)
          await prepare(deps)
          const before = JSON.stringify(deps.getState().runs)
          const r = await as(caller, cmd, args)
          expect([r.status, reasonOf(r)], `${cmd} ${JSON.stringify(caller)}`).toEqual([403, 'agent-profile-bypass-refused'])
          expect(JSON.stringify(deps.getState().runs), cmd).toBe(before)
        }
        for (const caller of PEOPLE) {
          const { deps, appWideYolo, as } = setup(false)
          await prepare(deps)
          const r = await as(caller, cmd, args)
          expect(reasonOf(r), `${cmd} ${JSON.stringify(caller)} ${JSON.stringify(r.body)}`).toBeUndefined()
          expect(appWideYolo).not.toHaveBeenCalled()
        }
        const yolo = setup(true)
        await prepare(yolo.deps)
        expect(reasonOf(await yolo.as({ sessionId: '', role: 'mcp' }, cmd, args)), cmd).toBeUndefined()
      }
    })

    it('asks nothing when the step borrows no profile; an unreadable store refuses an agent', async () => {
      const plain = setup(false)
      await stoppedStep(plain.deps, 'github-carry', ['retry', 'mark-failed'], null)
      plain.deps.readAgentProfiles = async () => {
        throw new Error('not read')
      }
      expect((await plain.as({ sessionId: 'sess_agent', role: 'cli' }, 'gate-resolve', { id: 'gate_g', resolution: 'retry' })).status).toBe(200)
      const damaged = setup(false)
      await stoppedStep(damaged.deps)
      damaged.deps.readAgentProfiles = async () => {
        throw new RepairNeeded('agent-profiles.json is damaged; a copy was kept beside it', 'agent-profiles.json')
      }
      expect(await damaged.as({ sessionId: '', role: 'mcp' }, 'gate-resolve', { id: 'gate_g', resolution: 'retry' })).toMatchObject({ status: 409, body: { repair: 'agent-profiles.json' } })
      expect(gateOf(damaged.deps).status).toBe('open')
    })
  })
})

describe('handleCommand — an external review Dispatch', () => {
  const external = { id: 'ext_1a2b3c4d', name: 'Gemini' }
  const world = (): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: NOW }],
    runs: [{ id: 'r1', jobId: 'job_1', ordinal: 1, createdAt: NOW }],
    tasks: [{ id: 't1', runId: 'r1', title: 'T', spec: 's', deps: [], status: 'reviewing', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }],
    dispatches: [
      {
        id: 'dsp_ext', taskId: 't1', provider: 'claude', accountId: '', sessionId: 'acp:1a2b3c4d', cwd: 'D:/p', specPath: '',
        review: true, externalReviewer: external, startedAt: NOW, workerState: 'ready', retained: false
      }
    ]
  })

  it('worker-stop closes it and releases no session', async () => {
    const released: string[] = []
    const deps = makeDeps(world())
    deps.releaseWorker = async ({ dispatchId }): Promise<void> => {
      released.push(dispatchId)
    }
    const r = await call(deps, 'worker-stop', { dispatch: 'dsp_ext' })
    expect(r.status).toBe(200)
    expect(deps.getState().dispatches[0].endedAt).toBeDefined()
    expect(released).toEqual([])
  })

  // Final fix wave E4: an answer of its own, of the same kind as the untracked one, saying where the transcript is
  it('worker-read answers where the transcript is, without asking the dep', async () => {
    const deps = makeDeps(world())
    let asked = 0
    deps.readWorker = async (): Promise<string> => {
      asked += 1
      throw new Error('no app attached')
    }
    const r = await call(deps, 'worker-read', { dispatch: 'dsp_ext' })
    expect(r).toEqual({
      status: 200,
      body: { output: 'an external reviewer has no terminal output; its transcript is in the review-logs folder of the profile' }
    })
    expect(r.body).not.toEqual({ output: TAIL_UNTRACKED })
    expect(asked).toBe(0)
  })
})

// Phase 5 A1: the dispatch loop's door for a Task an external agent works
// several-remotes design §11: the loop's door for a Task another computer works
describe('remote-work-start', () => {
  const BASE = 'c'.repeat(40)
  const setup = async (over: Partial<Task> = {}) => {
    const started: string[] = []
    const released: string[] = []
    const deps = Object.assign(makeDeps(), {
      startRemoteWork: (a: { dispatchId: string }) => void started.push(a.dispatchId),
      releaseWorker: async (sessionId: string) => void released.push(sessionId)
    })
    const runId = ((await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, APP_CALLER)).body as { id: string }).id
    const taskId = ((await call(deps, 'task-create', { runId, spec: 'do it', account: 'acc1' }, APP_CALLER)).body as { id: string }).id
    const s = deps.getState()
    await deps.setState({
      ...s,
      jobs: s.jobs.map((j) => ({ ...j, computers: { here: true, remotes: [{ runtimeId: 'rt_box', projectId: 'prj' }] } })),
      tasks: s.tasks.map((t) => ({ ...t, accountIds: undefined, placement: { runtimeId: 'rt_box', provider: 'codex' as const, accountIds: ['acc_box'], by: 'agent' as const }, ...over }))
    })
    const start = (args: Record<string, unknown> = {}, caller = HOST_CALLER) => call(deps, 'remote-work-start', { task: taskId, base: BASE, computer: 'build-box', ...args }, caller)
    return { deps, taskId, runId, started, released, start }
  }

  it('opens a Dispatch that says where the work goes and from which commit, then hands it to the driver', async () => {
    const { deps, taskId, started, start } = await setup()
    const r = await start()
    expect(r.status).toBe(200)
    const { dispatchId } = r.body as { dispatchId: string }
    const d = deps.getState().dispatches.find((x) => x.id === dispatchId)!
    expect(d).toMatchObject({ taskId, accountId: '', cwd: 'D:/p', remote: { runtimeId: 'rt_box', computer: 'build-box', base: BASE, phase: 'sending' } })
    // The accounts there are of this provider, which is all the screen here says of the agent
    expect(d.provider).toBe('codex')
    expect(d.remote!.key).toMatch(/^plc_[0-9a-f]{32}$/)
    expect(d.sessionId).toMatch(/^remote:[0-9a-f]{8}$/)
    expect(d.remote!.key).not.toContain(d.sessionId.slice('remote:'.length))
    expect(deps.getState().tasks.find((x) => x.id === taskId)?.status).toBe('dispatched')
    expect(started).toEqual([dispatchId])
  })

  it('is told of by the computer’s name in the lists', async () => {
    const { deps, taskId, start } = await setup()
    const listed = async (args = {}): Promise<unknown> => ((await call(deps, 'tasks-list', args, 'coordinator')).body as { computer?: string }[])[0].computer
    // Never named and never started: only its id is known
    expect(await listed()).toBe('rt_box')
    await start()
    expect([await listed(), await listed({ brief: true })]).toEqual(['build-box', 'build-box'])
    expect((await call(deps, 'tasks-get', { id: taskId }, 'coordinator')).body).toMatchObject({ computer: 'build-box', attempts: [{ computer: 'build-box' }] })
    expect(publicFor('tasks-list', (await call(deps, 'tasks-list', {}, 'coordinator')).body)).toMatchObject([{ computer: 'build-box' }])
  })

  it.each([
    ['a session', {}, {}, 'coordinator', 403],
    ['a Task for this computer', { placement: undefined }, {}, HOST_CALLER, 409],
    ['a Task that is not ready', { status: 'pending' as const }, {}, HOST_CALLER, 409],
    ['a computer the Job no longer has', { placement: { runtimeId: 'rt_gone', accountIds: ['a'], by: 'agent' as const } }, {}, HOST_CALLER, 409],
    ['no commit to start from', {}, { base: undefined }, HOST_CALLER, 400],
    ['a Task that is not there', {}, { task: 'tsk_none' }, HOST_CALLER, 404]
  ])('is refused for %s', async (_what, over, args, caller, status) => {
    const { deps, started, start } = await setup(over)
    expect((await start(args, caller)).status).toBe(status)
    expect([started, deps.getState().dispatches]).toEqual([[], []])
  })

  it('is refused in a Run a person stopped while the commit was being made', async () => {
    const { deps, runId, started, start } = await setup()
    const s = deps.getState()
    await deps.setState({ ...s, runs: s.runs.map((r) => ({ ...r, paused: true })) })
    const r = await start()
    expect([r.status, r.body]).toEqual([409, { error: `run ${runId} is paused` }])
    expect([started, deps.getState().dispatches]).toEqual([[], []])
  })

  it('is refused twice, and by a process that carries no work to other computers', async () => {
    const { deps, start } = await setup()
    expect((await start()).status).toBe(200)
    expect((await start()).status).toBe(409)
    Object.assign(deps, { startRemoteWork: undefined })
    expect((await start()).body).toMatchObject({ error: expect.stringContaining('the Astera Host starts work on another computer') })
  })

  it('leaves a sandboxed Job here', async () => {
    const { deps, start } = await setup()
    const s = deps.getState()
    await deps.setState({ ...s, jobs: s.jobs.map((j) => ({ ...j, sandboxed: true })) })
    expect(await start()).toMatchObject({ status: 409, body: { error: expect.stringContaining('sandbox') } })
  })

  it('has no worker here: no start, no output, no session to end, no limit to find', async () => {
    const { deps, taskId, runId, released, start } = await setup()
    expect(await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'acc1' }, APP_CALLER)).toMatchObject({ status: 409, body: { error: expect.stringContaining('another computer') } })
    const { dispatchId } = (await start()).body as { dispatchId: string }
    expect((await call(deps, 'worker-read', { dispatch: dispatchId }, APP_CALLER)).body).toEqual({ output: 'this task runs on build-box, and its terminal output is there' })
    const sessionId = deps.getState().dispatches[0].sessionId
    const next = ((await call(deps, 'task-create', { runId, spec: 'another', account: 'acc1' }, APP_CALLER)).body as { id: string }).id
    expect(await call(deps, 'worker-start', { task: next, agent: 'claude', account: 'acc1', terminal: sessionId }, APP_CALLER)).toMatchObject({ status: 409, body: { error: expect.stringContaining('build-box') } })
    const probed: string[] = []
    Object.assign(deps, { probeLimit: async (d: { id: string }) => (probed.push(d.id), 1), shortNote: async () => (probed.push('short'), 'the disk is full') })
    const done = await call(deps, 'send', { type: 'worker_done', taskId, dispatchId, outcome: 'failed', subject: 'FAILED: no', body: 'b' }, HOST_CALLER)
    expect(done.status).toBe(200)
    expect([probed, released]).toEqual([[], []])
  })

  it('is stopped with nothing to end here', async () => {
    const { deps, released, start } = await setup()
    const { dispatchId } = (await start()).body as { dispatchId: string }
    expect((await call(deps, 'worker-stop', { dispatch: dispatchId }, APP_CALLER)).status).toBe(200)
    expect(deps.getState().dispatches[0]).toMatchObject({ closedBy: 'stop' })
    expect(released).toEqual([])
  })

  it('is shown to an agent with its computer, and without the key of its order or an account it never had', async () => {
    const { deps, taskId, start } = await setup()
    await start()
    const shown = (await call(deps, 'worker-show', { dispatch: deps.getState().dispatches[0].id }, 'coordinator')).body
    expect(shown).toMatchObject({ remote: { computer: 'build-box', phase: 'sending' } })
    expect(shown).not.toHaveProperty('accountId')
    for (const said of [shown, (await call(deps, 'tasks-get', { id: taskId }, 'coordinator')).body, (await call(deps, 'tasks-list', {}, 'coordinator')).body])
      expect(JSON.stringify(said)).not.toContain('plc_')
    expect((await call(deps, 'tasks-output', { id: taskId }, 'coordinator')).body).toMatchObject({ recorded: false, lines: [] })
  })
})

describe('a Task that ran on another computer, afterwards', () => {
  const issue = { id: 'i1', severity: 'high' as const, blocking: true, title: 'the flag is lost', description: 'd', file: 'a.ts', line: 3 }
  const result = {
    runtimeId: 'rt_box', projectId: 'prj', jobId: 'job_b', runId: 'run_b', taskId: 'tsk_b', revision: 1, base: 'b'.repeat(40), head: 'c'.repeat(40), changedPaths: ['a.ts'], startedAt: NOW, finishedAt: NOW, limitations: [],
    checks: [{ configId: 'c1', name: 'npm test', status: 'failed' as const, exitCode: 1, outputTail: 'expected 1 to be 2' }],
    review: { reviewer: 'codex', verdict: 'rejected' as const, blocking: 1, issues: [issue] }
  }
  const asker: { id: string; name: string }[] = [{ id: 'm1', name: 'npm test' }]
  const setup = async () => {
    const deps = Object.assign(makeDeps(), {
      computers: {
        paired: async () => [{ runtimeId: 'rt_box', name: 'build-box' }, { runtimeId: 'rt_mac', name: 'mac' }],
        read: async (_root: string, runtimeId: string) => ({ runtimeId, name: 'mac', state: 'ready' as const, accounts: [{ id: 'acc_mac', label: 'm', provider: 'claude' as const, signedIn: true }], checks: asker.map((c) => ({ ...c, type: 'npm' })) })
      }
    })
    const runId = ((await call(deps, 'run-create', { objective: 'o', cwd: dir }, APP_CALLER)).body as { id: string }).id
    const taskId = ((await call(deps, 'task-create', { runId, spec: 'do it', account: 'acc1' }, APP_CALLER)).body as { id: string }).id
    const s = deps.getState()
    await deps.setState({
      ...s,
      jobs: s.jobs.map((j) => ({ ...j, computers: { here: true, remotes: [{ runtimeId: 'rt_box', projectId: 'prj' }, { runtimeId: 'rt_mac', projectId: 'pm' }] } })),
      tasks: s.tasks.map((t) => withEvidence({ ...t, status: 'failed' as const, consecutiveFailures: 1, accountIds: undefined, placement: { runtimeId: 'rt_box', accountIds: ['acc_box'], checkIds: ['c1'], names: { c1: 'npm test' }, by: 'agent' as const } }, result)),
      dispatches: [{ id: 'dsp_r', taskId, provider: 'claude', accountId: '', sessionId: 'remote:1', cwd: dir, specPath: '', startedAt: NOW, endedAt: NOW, workerState: 'stopped', retained: false, outcome: 'failed', report: 'I could not.',
        remote: { key: `plc_${'a'.repeat(32)}`, runtimeId: 'rt_box', computer: 'build-box', base: result.base, phase: 'fetching', branch: 'user/do-it', result } }]
    } as OrchState)
    const task = () => deps.getState().tasks.find((t) => t.id === taskId)!
    return { deps, taskId, task, as: (cmd: string, args: Record<string, unknown> = {}, sessionId = '') => call(deps, cmd, { task: taskId, ...args }, sessionId) }
  }

  it('has the findings of the checks and the review it had there', async () => {
    const { as } = await setup()
    expect((await as('tasks-findings')).body).toMatchObject({ findings: [{ text: 'error npm test: expected 1 to be 2' }, { text: expect.stringContaining('a.ts:3 Review: the flag is lost') }] })
  })

  it('has the files it changed there, read here from the branch it came back as', async () => {
    const { deps, taskId } = await setup()
    const asked: unknown[] = []
    Object.assign(deps, {
      changes: {
        read: async (repo: string, base: string, head: string | null) => {
          asked.push([repo, base, head])
          return [{ id: 'f1', path: 'a.ts', status: 'modified', additions: 2, deletions: 1 }]
        },
        isAncestor: async () => true
      }
    })
    const run = deps.getState().runs[0].id
    const range = { base: result.base, head: result.head }
    expect((await call(deps, 'runs-changed-files', { id: run, taskId, attribution: true }, APP_CALLER)).body).toMatchObject({
      git: { files: [{ path: 'a.ts', additions: 2 }], live: false, total: 1 },
      ranges: [range],
      attribution: { [`f1~${taskId}`]: { kind: 'agent', evidence: [{ dispatchId: 'dsp_r', computer: 'build-box', ...range }] } }
    })
    expect(asked[0]).toEqual([dir, result.base, result.head])
    const told = (await call(deps, 'tasks-result', { id: taskId }, APP_CALLER)).body as { observed: object; limitations: string[] }
    // It was checked there, at the commit it came back with, and the branch here is nobody's to move
    expect(told.observed).toMatchObject({ baseCommit: result.base, resultCommit: result.head, changedPaths: ['a.ts'], checkedCommit: result.head })
    expect(told.observed).not.toHaveProperty('currentCommit')
    expect(told.limitations.join()).not.toContain('changed paths')
  })

  it('is repaired by another attempt there, on its own commits, that is told what is wrong', async () => {
    const { deps, as, task, taskId } = await setup()
    expect((await as('tasks-repair', { dryRun: true })).body).toEqual({ taskId, via: 'revision', asked: 2 })
    expect(task().status).toBe('failed')
    expect((await as('tasks-repair')).body).toEqual({ taskId, via: 'revision', asked: 2, revision: 2 })
    expect(task()).toMatchObject({ status: 'ready', revision: 2, consecutiveFailures: 0, placement: { runtimeId: 'rt_box' } })
    const { instruction } = task().revisionRequests![0]
    expect(instruction).toContain('- error npm test: expected 1 to be 2')
    expect(instruction).toContain('The end of what npm test printed:\n\n    expected 1 to be 2')
    // Astera starts it, whoever drives the Run, and from what the first attempt made
    expect(slotsToFill(deps.getState())).toMatchObject([{ taskId, placement: { runtimeId: 'rt_box' } }])
    expect(startEnds(deps.getState(), taskId)).toEqual([{ branch: 'user/do-it', commit: result.head }])
  })

  it('is sent back with an instruction the same way, and is not reviewed from here', async () => {
    const { as, task } = await setup()
    const r = await as('tasks-revise', { instruction: 'Keep the flag.' })
    expect(r).toMatchObject({ status: 200, body: { revision: 2 } })
    expect(r.body).not.toHaveProperty('placedBy')
    expect(task().status).toBe('ready')
    const other = await setup()
    expect(await other.as('tasks-review', { reviewer: 'acc1' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('reviewed on another computer') } })
  })

  it('is moved by a person only, and by the Host only', async () => {
    const { deps, as, task } = await setup()
    const args = { on: 'mac', account: 'acc_mac' }
    await deps.setState({ ...deps.getState(), runs: deps.getState().runs.map((r) => ({ ...r, coordinatorSessionId: 'coord' })) })
    expect((await handleCommand(deps, { sessionId: 'coord', role: 'cli' }, 'tasks-move', { task: task().id, ...args })).status).toBe(403)
    expect(await as('tasks-move', args)).toMatchObject({ status: 200, body: { computer: 'mac' } })
    expect(task()).toMatchObject({ status: 'ready', placement: { runtimeId: 'rt_mac', checkIds: ['m1'], by: 'person' } })
    // What it made there is not built on any more
    expect(startEnds(deps.getState(), task().id)).toEqual([])
    delete (deps as { computers?: unknown }).computers
    expect((await as('tasks-move', args)).status).toBe(409)
  })
})

describe('external-work-start', () => {
  const setup = async (over: Record<string, unknown> = {}) => {
    const started: string[] = []
    const released: string[] = []
    const deps = Object.assign(makeDeps(), {
      startExternalWork: (a: { dispatchId: string }) => void started.push(a.dispatchId),
      releaseWorker: async (sessionId: string) => void released.push(sessionId)
    })
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, APP_CALLER)
    const runId = (run.body as { id: string }).id
    const t = await call(deps, 'task-create', { runId, spec: 'do it', externalAgent: 'ext_0a1b2c3d', ...over }, APP_CALLER)
    return { deps, taskId: (t.body as { id: string }).id, started, released, runId }
  }

  it('opens a Dispatch for the external agent in the Run folder and starts its run after the commit', async () => {
    const { deps, taskId, started } = await setup()
    const r = await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)
    expect(r.status).toBe(200)
    const dispatchId = (r.body as { dispatchId: string }).dispatchId
    const d = deps.getState().dispatches.find((x) => x.id === dispatchId)!
    expect(d).toMatchObject({ taskId, accountId: '', cwd: 'D:/p', externalAgent: { id: 'ext_0a1b2c3d', name: '' } })
    expect(d.sessionId).toMatch(/^acp:work-[0-9a-f]{8}$/)
    expect(deps.getState().tasks.find((x) => x.id === taskId)?.status).toBe('dispatched')
    expect(started).toEqual([dispatchId])
  })

  it('is refused in a Run a person stopped', async () => {
    const { deps, taskId, started, runId } = await setup()
    const s = deps.getState()
    await deps.setState({ ...s, runs: s.runs.map((r) => ({ ...r, paused: true })) })
    const r = await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)
    expect([r.status, r.body]).toEqual([409, { error: `run ${runId} is paused` }])
    expect([started, deps.getState().dispatches]).toEqual([[], []])
  })

  it('is the loop’s alone, and only for a ready Task an external agent works', async () => {
    const { deps, taskId } = await setup()
    expect((await call(deps, 'external-work-start', { task: taskId }, 'coordinator')).status).toBe(403)
    const other = await call(deps, 'task-create', { runId: deps.getState().runs[0].id, spec: 's', externalAgent: 'ext_0a1b2c3d' }, APP_CALLER)
    const otherId = (other.body as { id: string }).id
    const s0 = deps.getState()
    await deps.setState({ ...s0, tasks: s0.tasks.map((t) => (t.id === otherId ? { ...t, externalAgentId: undefined, accountIds: ['a1'] } : t)) })
    expect((await call(deps, 'external-work-start', { task: otherId }, HOST_CALLER)).status).toBe(409)
    await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)
    expect((await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)).status).toBe(409)
  })

  it('a failed report of the external agent does not probe an account’s usage limit: it has none', async () => {
    const { deps, taskId } = await setup()
    const probed: string[] = []
    Object.assign(deps, { probeLimit: async (d: { id: string }) => (probed.push(d.id), 1_700_000_000_000) })
    const r = await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)
    const dispatchId = (r.body as { dispatchId: string }).dispatchId
    const done = await call(deps, 'send', { type: 'worker_done', taskId, dispatchId, outcome: 'failed', subject: 'FAILED: no', body: 'b' }, HOST_CALLER)
    expect(done.status).toBe(200)
    expect(probed).toEqual([])
    expect(deps.getState().dispatches.find((d) => d.id === dispatchId)?.limitResetsAt).toBeUndefined()
  })

  it('its permission question is answered by a person, never by an agent session such as the coordinator', async () => {
    const { deps, taskId } = await setup()
    const r = await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)
    const dispatchId = (r.body as { dispatchId: string }).dispatchId
    const asked = call(deps, 'ask', { taskId, dispatchId, question: 'Edit a?', options: 'Yes,No', timeoutMs: 2_000 }, HOST_CALLER)
    await vi.waitFor(() => expect(deps.getState().messages.some((m) => m.type === 'question')).toBe(true))
    const q = deps.getState().messages.find((m) => m.type === 'question')!
    expect((await call(deps, 'reply', { id: q.id, body: 'Yes' }, 'coord-session')).status).toBe(403)
    // An MCP client and a controller that is an agent are agents too (final review M9)
    expect((await handleCommand(deps, { sessionId: '', role: 'mcp' }, 'reply', { id: q.id, body: 'Yes' })).status).toBe(403)
    const controller = (kind: 'agent' | 'person') => ({ sessionId: '', role: 'controller' as const, principal: { clientId: 'c', name: 'n', permission: 'full-control' as const, kind } })
    expect((await handleCommand(deps, controller('agent'), 'reply', { id: q.id, body: 'Yes' })).status).toBe(403)
    // A person on a paired computer answers it as a person here does
    expect((await handleCommand(deps, controller('person'), 'reply', { id: q.id, body: 'Yes' })).status).toBe(200)
    expect((await asked).body).toMatchObject({ answered: true, answer: 'Yes' })
  })

  // Mobile M3b: a phone answers what a Task asks with one command, whoever asks it
  it('its permission question is answered as any question is: by a person, with an option it offers, once', async () => {
    const { deps, taskId } = await setup()
    const r = await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)
    const dispatchId = (r.body as { dispatchId: string }).dispatchId
    const asked = call(deps, 'ask', { taskId, dispatchId, question: 'Edit a?', options: 'Yes,No', timeoutMs: 2_000 }, HOST_CALLER)
    await vi.waitFor(() => expect(deps.getState().messages.some((m) => m.type === 'question')).toBe(true))
    const { id } = deps.getState().messages.find((m) => m.type === 'question')!
    expect((await call(deps, 'questions-answer', { id, answer: 'Yes' }, 'coord-session')).status).toBe(403)
    expect(await call(deps, 'questions-answer', { id, answer: 'Maybe' }, '')).toMatchObject({ status: 400, body: { error: 'answer one of Yes, No' } })
    expect(await call(deps, 'questions-answer', { id, answer: 'No' }, '')).toMatchObject({ status: 200, body: { id, taskId, question: 'Edit a?', status: 'resolved', resolution: 'No' } })
    expect((await asked).body).toMatchObject({ answered: true, answer: 'No' })
    // The first answer stands, and a second is told it
    expect(await call(deps, 'questions-answer', { id, answer: 'Yes' }, '')).toMatchObject({ status: 200, body: { resolution: 'No' } })
  })
  it('its permission question is not open once its attempt is over', async () => {
    const { deps, taskId } = await setup()
    const r = await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)
    const dispatchId = (r.body as { dispatchId: string }).dispatchId
    void call(deps, 'ask', { taskId, dispatchId, question: 'Edit a?', options: 'Yes,No', timeoutMs: 100 }, HOST_CALLER)
    await vi.waitFor(() => expect(deps.getState().messages.some((m) => m.type === 'question')).toBe(true))
    const { id } = deps.getState().messages.find((m) => m.type === 'question')!
    await call(deps, 'send', { type: 'worker_done', taskId, dispatchId, outcome: 'failed', subject: 'FAILED: no', body: 'b' }, HOST_CALLER)
    expect(await call(deps, 'questions-answer', { id, answer: 'Yes' }, '')).toMatchObject({ status: 409, body: { reason: 'not-open' } })
  })

  // Final review C2: an external agent runs outside any sandbox, so sandboxed work never reaches one
  it('a sandboxed session cannot hand a Task to an external agent, nor can a sandboxed Job have one', async () => {
    const deps = Object.assign(makeDeps(), { sessionSandboxed: (id: string) => id === 'boxed', startExternalWork: () => {} })
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, APP_CALLER)
    const runId = (run.body as { id: string }).id
    const boxed = await call(deps, 'task-create', { runId, spec: 's', externalAgent: 'ext_0a1b2c3d' }, 'boxed')
    expect(boxed.status).toBe(403)
    const s0 = deps.getState()
    await deps.setState({ ...s0, jobs: s0.jobs.map((j) => ({ ...j, sandboxed: true })) })
    expect((await call(deps, 'task-create', { runId, spec: 's', externalAgent: 'ext_0a1b2c3d' }, APP_CALLER)).status).toBe(409)
  })

  it('external-work-start refuses a Task whose work must run in a sandbox', async () => {
    const { deps, taskId, started } = await setup()
    const s0 = deps.getState()
    await deps.setState({ ...s0, tasks: s0.tasks.map((t) => (t.id === taskId ? { ...t, sandboxed: true } : t)) })
    expect((await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)).status).toBe(409)
    expect(started).toEqual([])
  })

  // Final review I3: only Astera starts an external agent, so a coordinator's worker-start does not override the choice
  it('worker-start refuses a Task an external agent works', async () => {
    const { deps, taskId } = await setup()
    const r = await call(deps, 'worker-start', { task: taskId, agent: 'claude', account: 'a1' }, APP_CALLER)
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toMatch(/external agent/)
  })

  it('task-create refuses an external agent in a Job its coordinator drives', async () => {
    const deps = Object.assign(makeDeps(), { startExternalWork: () => {} })
    const run = await call(deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, APP_CALLER)
    const runId = (run.body as { id: string }).id
    const s0 = deps.getState()
    await deps.setState({ ...s0, jobs: s0.jobs.map((j) => ({ ...j, coordinatorAccountId: 'a1', autoDispatch: undefined })) })
    const r = await call(deps, 'task-create', { runId, spec: 's', externalAgent: 'ext_0a1b2c3d' }, APP_CALLER)
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toMatch(/coordinator/)
  })

  it('a stopped Run ends the Dispatch without asking for a worker session to be released', async () => {
    const { deps, taskId, released, runId } = await setup()
    await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)
    await call(deps, 'runs-stop', { id: runId }, APP_CALLER)
    expect(released).toEqual([])
    expect(deps.getState().dispatches.every((d) => d.endedAt !== undefined)).toBe(true)
  })
})

// Universal agents Task 6: `agents list`, `agents inspect` and `agents doctor`, answered by the Host's agents
// (host/agents.ts) over the catalog. list and inspect start nothing; doctor asks a version; --probe is a person's.
describe('agents-list, agents-inspect and agents-doctor (universal agents Task 6)', () => {
  type Caller = { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin' }
  const AGY: ExternalReviewer = { id: 'ext_0a1b2c3d', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
  const CUSTOM: ExternalReviewer = { id: 'ext_00c0ffee', name: 'My agent', command: '/opt/x', args: ['--acp'] }
  const setup = (o: { registrations?: ExternalReviewer[]; installed?: boolean; settings?: () => Promise<ExternalReviewer[]> } = {}) => {
    const spawn = vi.fn<ProcFactory>(() => {
      throw new Error('nothing may be started')
    })
    const version = vi.fn(async (_a: { command: string; args: string[] }, _o: { fresh?: boolean }) => ({ version: '1.5.27', min: null, refusal: null }))
    const locate = vi.fn(async () => o.installed ?? true)
    const probe = vi.fn(async (_a: { reviewer: { command: string } }) => ({ ok: true as const, agent: { name: 'agy' }, cliVersion: '1.5.27' }))
    const agents = createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: o.settings ?? (async () => o.registrations ?? []),
      platform: 'win32',
      env: () => ({}),
      spawn,
      clientVersion: 'test',
      launch: OPEN_GATE,
      trusted: async (all) => new Set(all.map((r) => r.id)),
      locate,
      version: version as unknown as typeof checkAgentVersion,
      probe: probe as unknown as typeof probeReviewer,
      tempDir: async () => ({ path: 'D:/tmp/probe', remove: async () => {} })
    })
    const deps = Object.assign(makeDeps(), { agents })
    const as = (caller: Caller, cmd: string, args: Record<string, unknown> = {}) => handleCommand(deps, caller, cmd, args)
    const person: Caller = { sessionId: '', role: 'cli' }
    return { deps, spawn, version, locate, probe, as, person }
  }
  // `locates`: the list and inspect only look for each registration's program (it runs nothing), so the lookup is allowed there
  const noneStarted = (s: ReturnType<typeof setup>, o: { locates?: boolean } = {}): void => {
    expect(s.spawn).not.toHaveBeenCalled()
    expect(s.version).not.toHaveBeenCalled()
    expect(s.probe).not.toHaveBeenCalled()
    if (o.locates !== true) expect(s.locate).not.toHaveBeenCalled()
  }

  it('agents-list answers every row and starts no process, for an agent session too', async () => {
    const s = setup({ registrations: [AGY, CUSTOM] })
    for (const caller of [s.person, { sessionId: 'sess_agent', role: 'cli' as const }, { sessionId: '', role: 'mcp' as const }]) {
      const r = await s.as(caller, 'agents-list')
      expect(r.status).toBe(200)
      const rows = r.body as Array<{ agentId: string; instances: unknown[] }>
      expect(rows.map((x) => x.agentId)).toEqual([
        'claude', 'codex', 'google-antigravity', 'deepseek-harness', 'hermes-agent', 'opencode', 'gemini-cli', 'github-copilot-cli', 'grok-build', 'kimi-code', 'qwen-code', 'pi', 'custom.ext_00c0ffee'
      ])
      // makeDeps' one account is a Codex account
      expect(rows[1].instances).toEqual([{ kind: 'account', provider: 'codex', accountIds: ['acc1'] }])
      expect(rows[0].instances).toEqual([])
    }
    noneStarted(s, { locates: true })
  })

  it('agents-inspect answers one row with its capabilities and evidence, starting nothing', async () => {
    const s = setup({ registrations: [AGY] })
    const r = await s.as(s.person, 'agents-inspect', { agent: 'google-antigravity' })
    expect(r.status).toBe(200)
    const body = r.body as { agentId: string; instances: unknown[]; capabilities: { roles: { worker: { status: string } } }; evidence: unknown[] }
    expect(body.agentId).toBe('google-antigravity')
    expect(body.instances).toHaveLength(1)
    expect(body.capabilities.roles.worker.status).toBe('supported')
    expect(body.evidence.length).toBeGreaterThan(0)
    expect((await s.as(s.person, 'agents-inspect', { agent: 'ext_0a1b2c3d' })).body).toMatchObject({ agentId: 'google-antigravity' })
    noneStarted(s, { locates: true })
  })

  it('agents-inspect without --agent is 400, and an id nothing has is 404', async () => {
    const s = setup()
    expect((await s.as(s.person, 'agents-inspect')).status).toBe(400)
    expect((await s.as(s.person, 'agents-inspect', { agent: 'nope' })).status).toBe(404)
    expect((await s.as(s.person, 'agents-inspect', { agent: 'custom.ext_00c0ffee' })).status).toBe(404)
    noneStarted(s)
  })

  it('agents-doctor of a native agent is 400 and says it is checked in Settings › Accounts', async () => {
    const s = setup()
    for (const agent of ['claude', 'codex']) {
      const r = await s.as(s.person, 'agents-doctor', { agent })
      expect(r.status).toBe(400)
      expect(JSON.stringify(r.body)).toContain('Settings › Accounts')
    }
    noneStarted(s)
  })

  it("agents-doctor checks each registration's command afresh and starts no session", async () => {
    const second = { ...AGY, id: 'ext_11111111', command: 'C:/tools/agy.exe' }
    const s = setup({ registrations: [AGY, second, CUSTOM] })
    const r = await s.as({ sessionId: 'sess_agent', role: 'cli' }, 'agents-doctor', { agent: 'google-antigravity' })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({
      agentId: 'google-antigravity',
      checks: [
        { registrationId: 'ext_0a1b2c3d', command: 'agy', installed: true, version: '1.5.27', min: null, refusal: null },
        { registrationId: 'ext_11111111', command: 'C:/tools/agy.exe', installed: true, version: '1.5.27', min: null, refusal: null }
      ]
    })
    expect(s.version).toHaveBeenCalledTimes(2)
    for (const c of s.version.mock.calls) expect(c[1]).toMatchObject({ fresh: true, platform: 'win32' })
    expect(s.spawn).not.toHaveBeenCalled()
    expect(s.probe).not.toHaveBeenCalled()
  })

  it("agents-doctor with nothing registered checks the catalog's launch command, and takes a bare ext id", async () => {
    const s = setup({ registrations: [CUSTOM] })
    const r = await s.as(s.person, 'agents-doctor', { agent: 'opencode' })
    expect(r.body).toEqual({ agentId: 'opencode', checks: [{ command: 'opencode', installed: true, version: '1.5.27', min: null, refusal: null }] })
    expect(s.version.mock.calls[0][0]).toMatchObject({ command: 'opencode', args: ['acp'] })
    const custom = await s.as(s.person, 'agents-doctor', { agent: 'ext_00c0ffee' })
    expect(custom.body).toMatchObject({ agentId: 'custom.ext_00c0ffee', checks: [{ registrationId: 'ext_00c0ffee', command: '/opt/x', installed: true }] })
    expect((await s.as(s.person, 'agents-doctor', { agent: 'ext_99999999' })).status).toBe(404)
  })

  it('agents-doctor of a program not found says NOT_INSTALLED and asks it nothing', async () => {
    const s = setup({ registrations: [AGY], installed: false })
    const r = await s.as(s.person, 'agents-doctor', { agent: 'google-antigravity' })
    const check = (r.body as { checks: Array<Record<string, unknown>> }).checks[0]
    expect(check).toMatchObject({ registrationId: 'ext_0a1b2c3d', command: 'agy', installed: false, version: null, min: null })
    expect(String(check.refusal)).toContain('NOT_INSTALLED')
    expect(s.version).not.toHaveBeenCalled()
  })

  it('agents-doctor --probe from an agent session, an MCP client or a plugin is 403, and nothing is started', async () => {
    const s = setup({ registrations: [AGY] })
    for (const caller of [{ sessionId: 'sess_agent', role: 'cli' as const }, { sessionId: '', role: 'mcp' as const }, { sessionId: '', role: 'plugin' as const }]) {
      const r = await s.as(caller, 'agents-doctor', { agent: 'google-antigravity', probe: true })
      expect(r.status, JSON.stringify(caller)).toBe(403)
      expect(JSON.stringify(r.body)).toContain('is for a person')
    }
    noneStarted(s)
  })

  it("agents-doctor --probe from a person's shell or the app probes each registration in a folder of its own", async () => {
    const s = setup({ registrations: [AGY] })
    for (const caller of [s.person, { sessionId: APP_CALLER }]) {
      const r = await s.as(caller, 'agents-doctor', { agent: 'google-antigravity', probe: true })
      expect(r.status).toBe(200)
      expect((r.body as { checks: Array<Record<string, unknown>> }).checks[0]).toMatchObject({
        registrationId: 'ext_0a1b2c3d',
        probe: { ok: true, agent: { name: 'agy' }, cliVersion: '1.5.27' }
      })
    }
    expect(s.probe).toHaveBeenCalledTimes(2)
    expect(s.probe.mock.calls[0][0]).toMatchObject({ reviewer: { command: 'agy', args: ['acp'], preset: 'antigravity' }, cwd: 'D:/tmp/probe', platform: 'win32' })
  })

  it('agents-check-record is the app’s own step: a shell, an agent session, an MCP client, a plugin and an app session are all 403', async () => {
    const s = setup({ registrations: [AGY] })
    const args = { id: 'ext_0a1b2c3d', clear: true }
    for (const caller of [s.person, { sessionId: 'sess_agent', role: 'cli' as const }, { sessionId: '', role: 'mcp' as const }, { sessionId: '', role: 'plugin' as const }, { sessionId: 'sess_app', role: 'app' as const }]) {
      expect((await s.as(caller, 'agents-check-record', args)).status, JSON.stringify(caller)).toBe(403)
    }
    expect((await s.as({ sessionId: '', role: 'app' }, 'agents-check-record', args)).status).toBe(200)
    noneStarted(s)
  })

  it('a registration list that cannot be read answers 409 naming the file', async () => {
    const s = setup({
      settings: async () => {
        throw new RepairNeeded('app-settings.json is not a valid settings file; open Astera to repair it', 'app-settings.json')
      }
    })
    const r = await s.as(s.person, 'agents-list')
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ repair: 'app-settings.json' })
  })

  it('without the Host’s agents, the three answer 409', async () => {
    const deps = makeDeps()
    for (const cmd of ['agents-list', 'agents-inspect', 'agents-doctor', 'agents-eligible', 'agents-matrix']) expect((await handleCommand(deps, { sessionId: '', role: 'cli' }, cmd, { agent: 'opencode' })).status, cmd).toBe(409)
  })

  // A Job and two Runs of it, the first one coordinated by coordE (agents-eligible and agents-matrix)
  const withRuns = (s: ReturnType<typeof setup>, boxed: boolean, extra: Partial<OrchState> = {}) =>
    s.deps.setState({
      ...s.deps.getState(),
      jobs: [{ id: 'jE', objective: 'o', cwd: 'D:/p', createdAt: NOW, ...(boxed ? { sandboxed: true } : {}) } as never],
      runs: [
        { id: 'rE', jobId: 'jE', ordinal: 1, createdAt: NOW, coordinatorSessionId: 'coordE' } as never,
        { id: 'rOther', jobId: 'jE', ordinal: 2, createdAt: NOW } as never
      ],
      ...extra
    })

  // Universal agents Task 9: agents-eligible, who may take which role in a Run
  describe('agents-eligible', () => {
    type Row = { agentId: string; role: string; ref: string; eligible: boolean; status: string; reason?: string; kind?: string }

    it('lists worker, reviewer and coordinator per account and registration, starting nothing, for any reader', async () => {
      const s = setup({ registrations: [AGY, CUSTOM] })
      for (const caller of [s.person, { sessionId: 'sess_agent', role: 'cli' as const }, { sessionId: '', role: 'mcp' as const }]) {
        const r = await s.as(caller, 'agents-eligible')
        expect(r.status).toBe(200)
        const rows = r.body as Row[]
        expect(new Set(rows.map((x) => x.role))).toEqual(new Set(['worker', 'reviewer', 'coordinator']))
        expect(rows.find((x) => x.agentId === 'codex' && x.role === 'worker')).toMatchObject({ ref: 'acc1', eligible: true, status: 'supported' })
        expect(rows.find((x) => x.ref === 'ext_00c0ffee' && x.role === 'reviewer')).toMatchObject({ agentId: 'custom.ext_00c0ffee', eligible: true, status: 'unverified' })
        // An internal reader of agents-list gets the plain rows: no state, found or lastCheck rides into the entries
        expect(JSON.stringify(rows)).not.toMatch(/"(state|found|foundAt|lastCheck)"/)
      }
      noneStarted(s)
    })

    // Universal agents Task 18 ruling: the answer says why a status is short of supported
    it('an unverified reviewer carries the catalog reason for its status, a supported one none', async () => {
      const s = setup({ registrations: [CUSTOM] })
      const rows = (await s.as(s.person, 'agents-eligible', { role: 'reviewer' })).body as (Row & { statusReason?: string })[]
      const custom = rows.find((x) => x.ref === 'ext_00c0ffee')!
      expect(custom).toMatchObject({ eligible: true, status: 'unverified', statusReason: 'contract tests only' })
      expect(custom.reason).toBeUndefined()
      const codex = rows.find((x) => x.ref === 'acc1')!
      expect(codex).toMatchObject({ eligible: true, status: 'supported' })
      expect('statusReason' in codex).toBe(false)
    })

    it('--role narrows to one role and an unknown or interactive role is 400', async () => {
      const s = setup({ registrations: [AGY] })
      const r = await s.as(s.person, 'agents-eligible', { role: 'coordinator' })
      expect((r.body as Row[]).every((x) => x.role === 'coordinator')).toBe(true)
      expect((r.body as Row[]).filter((x) => x.eligible && x.kind !== 'chat').map((x) => x.agentId)).toEqual(['codex', 'google-antigravity'])
      for (const role of ['interactive', 'nope']) expect((await s.as(s.person, 'agents-eligible', { role })).status, role).toBe(400)
    })

    it('a Run of a sandboxed Job rules every external instance out with the sandbox reason, and an unknown Run is 404', async () => {
      const s = setup({ registrations: [AGY, CUSTOM] })
      await withRuns(s, true)
      const r = await s.as(s.person, 'agents-eligible', { run: 'rE', role: 'worker' })
      const rows = r.body as Row[]
      const ext = rows.filter((x) => x.ref.startsWith('ext_'))
      expect(ext).toHaveLength(2)
      for (const x of ext) expect(x).toMatchObject({ eligible: false, reason: expect.stringMatching(/sandbox/) })
      expect(rows[0].eligible).toBe(true)
      expect((await s.as(s.person, 'agents-eligible', { run: 'rNope' })).status).toBe(404)
      // Without --run the Job's sandbox is not in question
      expect((await s.as(s.person, 'agents-eligible', { role: 'worker' })).body as Row[]).toEqual(
        expect.arrayContaining([expect.objectContaining({ ref: 'ext_00c0ffee', eligible: true })])
      )
    })

    it('a sandboxed caller session cannot delegate work to an external agent', async () => {
      const s = setup({ registrations: [CUSTOM] })
      Object.assign(s.deps, { sessionSandboxed: (id: string) => id === 'boxed' })
      const worker = async (sessionId: string) =>
        ((await s.as({ sessionId, role: 'cli' }, 'agents-eligible', { role: 'worker' })).body as Row[]).find((x) => x.ref === 'ext_00c0ffee')
      expect(await worker('boxed')).toMatchObject({ eligible: false, reason: expect.stringMatching(/sandbox/) })
      expect(await worker('free')).toMatchObject({ eligible: true })
    })

    it("a worker session reads only a Run it works on; its own Run, a coordinator and a person are not refused", async () => {
      const s = setup({ registrations: [CUSTOM] })
      await withRuns(s, false, {
        tasks: [{ id: 'tE', runId: 'rE', title: 't', spec: 's', deps: [], status: 'running', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW } as never],
        dispatches: [{ id: 'dE', taskId: 'tE', sessionId: 'workE', cwd: 'D:/p', startedAt: NOW } as never]
      })
      const refused = await s.as({ sessionId: 'workE', role: 'cli' }, 'agents-eligible', { run: 'rOther' })
      expect(refused.status).toBe(403)
      expect(JSON.stringify(refused.body)).toContain('run rOther is not a Run this session works on')
      expect((await s.as({ sessionId: 'workE', role: 'cli' }, 'agents-eligible', { run: 'rE' })).status).toBe(200)
      expect((await s.as({ sessionId: 'coordE', role: 'cli' }, 'agents-eligible', { run: 'rOther' })).status).toBe(200)
      expect((await s.as(s.person, 'agents-eligible', { run: 'rOther' })).status).toBe(200)
    })

    // A Job with no Run yet is no Run id: a worker naming it is out of scope, as for a Run it does not work on
    it('a worker session naming a Job with no Run yet is refused PERMISSION_DENIED', async () => {
      const s = setup({ registrations: [CUSTOM] })
      await withRuns(s, false, {
        jobs: [
          { id: 'jE', objective: 'o', cwd: 'D:/p', createdAt: NOW } as never,
          { id: 'jUnrun', objective: 'o', cwd: 'D:/p', createdAt: NOW } as never
        ],
        tasks: [{ id: 'tE', runId: 'rE', title: 't', spec: 's', deps: [], status: 'running', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW } as never],
        dispatches: [{ id: 'dE', taskId: 'tE', sessionId: 'workE', cwd: 'D:/p', startedAt: NOW } as never]
      })
      const refused = await s.as({ sessionId: 'workE', role: 'cli' }, 'agents-eligible', { run: 'jUnrun' })
      expect(refused.status).toBe(403)
      expect(JSON.stringify(refused.body)).toContain('run jUnrun is not a Run this session works on')
      expect((await s.as(s.person, 'agents-eligible', { run: 'jUnrun' })).status).toBe(200)
    })
  })

  // Universal agents Task 19: agents-matrix, every coordinator and worker as a directed pair, with what shows each ran
  describe('agents-matrix', () => {
    type Pair = { coordinator: string; worker: string; status: string; reason?: string; verified: string }
    type Matrix = { pairs: Pair[]; triples: Array<{ reviewer: string }>; counts: Record<string, number>; roles: Record<string, Record<string, number>> }
    const pair = (m: Matrix, c: string, w: string) => m.pairs.find((p) => p.coordinator === c && p.worker === w)

    it('answers every pair of the agents, starting nothing, for any reader', async () => {
      const s = setup({ registrations: [AGY, CUSTOM] })
      for (const caller of [s.person, { sessionId: 'sess_agent', role: 'cli' as const }, { sessionId: '', role: 'mcp' as const }]) {
        const r = await s.as(caller, 'agents-matrix')
        expect(r.status).toBe(200)
        const m = r.body as Matrix
        // Every row of agents-list is a coordinator and a worker, none left out
        expect(m.pairs).toHaveLength(13 * 13)
        // makeDeps' one account is a Codex account: claude has none, and its pairs say so
        expect(pair(m, 'claude', 'codex')).toMatchObject({ status: 'blocked', reason: expect.stringMatching(/^coordinator: AUTH_REQUIRED/) })
        // Antigravity coordinates from its terminal session: its pair follows the worker side, and release step 3's real
        // run run_b1bad5c82ad2c7ef (Antigravity coordinating, Codex working, OpenCode reviewing) is recorded for it
        expect(pair(m, 'google-antigravity', 'codex')).toMatchObject({ status: 'eligible', verified: 'real-account' })
        expect(pair(m, 'custom.ext_00c0ffee', 'codex')).toMatchObject({ status: 'blocked', reason: expect.stringMatching(/^coordinator: /) })
        expect(pair(m, 'codex', 'custom.ext_00c0ffee')).toMatchObject({ status: 'eligible', verified: 'contract' })
        // codex coordinates codex, google-antigravity and the custom agent; the contract suite drove all three (the ACP
        // ones with the fake ACP agent, recorded as the class `acp`); the claude-coordinated real-account runs (PoC-A and
        // release step 3's) need a claude account this setup has none of. Antigravity coordinates the same three: its run
        // with Codex is recorded, the other two are not
        expect(m.counts).toEqual({ eligiblePairs: 6, contractPassed: 3, realPassed: 1, unverified: 2 })
        expect(m.triples).toHaveLength(6 * 3)
        // Each role over the eligible agents, from their role evidence
        expect(m.roles).toEqual({
          coordinator: { eligible: 2, realAccount: 1, contract: 1, unverified: 0 },
          worker: { eligible: 3, realAccount: 2, contract: 2, unverified: 0 },
          reviewer: { eligible: 3, realAccount: 1, contract: 2, unverified: 0 }
        })
      }
      noneStarted(s)
    })

    it('--run reads the Run’s sandbox, an unknown Run is 404, and a worker session reads only a Run it works on', async () => {
      const s = setup({ registrations: [AGY] })
      await withRuns(s, true, {
        tasks: [{ id: 'tE', runId: 'rE', title: 't', spec: 's', deps: [], status: 'running', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW } as never],
        dispatches: [{ id: 'dE', taskId: 'tE', sessionId: 'workE', cwd: 'D:/p', startedAt: NOW } as never]
      })
      const m = (await s.as(s.person, 'agents-matrix', { run: 'rE' })).body as Matrix
      expect(pair(m, 'codex', 'google-antigravity')).toMatchObject({ status: 'blocked', reason: expect.stringMatching(/^worker: .*sandbox/) })
      // codex and Antigravity (a terminal coordinator) each coordinate codex
      expect(m.counts.eligiblePairs).toBe(2)
      expect(pair((await s.as(s.person, 'agents-matrix')).body as Matrix, 'codex', 'google-antigravity')).toMatchObject({ status: 'eligible' })
      expect((await s.as(s.person, 'agents-matrix', { run: 'rNope' })).status).toBe(404)
      const refused = await s.as({ sessionId: 'workE', role: 'cli' }, 'agents-matrix', { run: 'rOther' })
      expect(refused.status).toBe(403)
      expect((await s.as({ sessionId: 'workE', role: 'cli' }, 'agents-matrix', { run: 'rE' })).status).toBe(200)
      noneStarted(s)
    })
  })
})

describe('handleCommand — caller scope on collaboration reads', () => {
  const seeded = (): OrchState =>
    ({
      ...emptyState(),
      jobs: [
        { id: 'jA', objective: 'o', cwd: 'D:/p', createdAt: NOW },
        { id: 'jB', objective: 'o', cwd: 'D:/p', createdAt: NOW }
      ],
      runs: [
        { id: 'rA', jobId: 'jA', ordinal: 1, createdAt: NOW, coordinatorSessionId: 'coordA' },
        { id: 'rB', jobId: 'jB', ordinal: 1, createdAt: NOW }
      ],
      tasks: [
        { id: 'tA', runId: 'rA', title: 'Task A', spec: 's', deps: [], status: 'running', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW },
        { id: 'tB', runId: 'rB', title: 'Secret B', spec: 's', deps: [], status: 'running', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
      ],
      dispatches: [
        { id: 'dA', taskId: 'tA', sessionId: 'workA', cwd: 'D:/p', startedAt: NOW },
        { id: 'dB', taskId: 'tB', sessionId: 'workB', cwd: 'D:/p', startedAt: NOW }
      ]
    }) as unknown as OrchState
  const as = (sessionId: string, role: 'cli' | 'mcp' | 'app' | undefined, cmd: string, args: Record<string, unknown>) =>
    handleCommand(makeDeps(seeded()), role ? { sessionId, role } : { sessionId }, cmd, args)
  const taskMsg = (id: string) => `task ${id} is not in a Run this session works on`
  const runMsg = (id: string) => `run ${id} is not a Run this session works on`

  it('a coordinator of run A reads its own Task', async () => {
    expect((await as('coordA', 'cli', 'tasks-get', { id: 'tA' })).status).toBe(200)
  })
  it("a worker of run A asking for run B's Task is refused 403 with no Task fields", async () => {
    for (const [cmd, args] of [['tasks-get', { id: 'tB' }], ['tasks-output', { id: 'tB' }], ['dispatch-show', { task: 'tB' }], ['worker-read', { dispatch: 'dB' }]] as const) {
      const r = await as('workA', 'cli', cmd, args)
      expect(r.status, cmd).toBe(403)
      expect(r.body, cmd).toEqual({ error: taskMsg('tB') })
    }
  })
  it("a worker is refused another Run's changed files and diff", async () => {
    for (const [cmd, args] of [['runs-changed-files', { id: 'rB' }], ['runs-diff', { id: 'rB', file: 'x' }]] as const) {
      const r = await as('workA', 'cli', cmd, args)
      expect(r.status, cmd).toBe(403)
      expect(r.body, cmd).toEqual({ error: runMsg('rB') })
    }
  })
  it('a worker still reads its own Run, and an unknown id keeps its not-found answer', async () => {
    expect((await as('workA', 'cli', 'tasks-get', { id: 'tA' })).status).toBe(200)
    expect((await as('workA', 'cli', 'dispatch-show', { task: 'tA' })).status).toBe(200)
    expect((await as('workA', 'cli', 'tasks-get', { id: 'nope' })).status).toBe(404)
    expect((await as('workA', 'cli', 'tasks-output', { id: 'nope' })).status).toBe(404)
    expect((await as('workA', 'cli', 'runs-changed-files', { id: 'nope' })).status).not.toBe(403)
  })
  it('a person, a coordinator, a plain agent session and MCP read any Run as before (ADR-UA-11)', async () => {
    for (const [sid, role] of [['', 'cli'], ['', 'app'], ['coordA', 'cli'], ['plain', 'cli'], ['', 'mcp'], ['plain', undefined]] as const) {
      expect((await as(sid, role, 'tasks-get', { id: 'tB' })).status, `${sid}/${role}`).toBe(200)
      expect((await as(sid, role, 'dispatch-show', { task: 'tB' })).status, `${sid}/${role}`).toBe(200)
      expect((await as(sid, role, 'runs-changed-files', { id: 'rB' })).status, `${sid}/${role}`).not.toBe(403)
    }
  })
})

// Release step 2, Task 2: a Job coordinated by a registered Antigravity or OpenCode agent instead of an account, its Claude
// or Codex work on one worker account. Nothing is started here: the start is the Host's, once the Job runs.
describe('run-create --coordinator-agent and --worker-account', () => {
  type Caller = { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin' }
  const AGY: ExternalReviewer = { id: 'ext_agy', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
  const ACP: ExternalReviewer = { id: 'ext_acp', name: 'My agent', command: '/opt/x', args: ['--acp'] }
  const person: Caller = { sessionId: '', role: 'cli' }
  const base = { objective: 'o', cwd: 'D:/p' }
  const setup = (o: { agents?: false; terminals?: false; cannotStart?: true; sandboxed?: string; chat?: { mcp?: McpAccess; canStart?: boolean }; chatIneligible?: true } = {}) => {
    const create = vi.fn(async () => {
      throw new Error('nothing may be started')
    })
    const deps = Object.assign(makeDeps(), {
      // Task 8: the Host's chat sessions, a Host that can start a chat coordinator, and the MCP access setting
      acpSessions: { create, rows: () => [], has: () => false, record: () => undefined, gate: {} },
      canStartChatCoordinator: o.chat?.canStart ?? true,
      mcpAccess: async () => o.chat?.mcp ?? ('control' as McpAccess),
      listAccounts: () => [
        { id: 'acc_c', label: 'c', provider: 'claude' as const },
        { id: 'acc_x', label: 'x', provider: 'codex' as const }
      ],
      ...(o.agents === false
        ? {}
        : {
            agents: ((real) =>
              o.chatIneligible !== true
                ? real
                : {
                    ...real,
                    // The list reads ext_acp as an agent with no chat coordinator path (a catalog row whose entry says so)
                    command: async (c: Parameters<typeof real.command>[0]) => {
                      const r = await real.command(c)
                      if (c.cmd !== 'agents-list' || r.status !== 200) return r
                      const rows = (r.body as { agentId: string; instances: { kind: string; id?: string }[] }[]).map((row) =>
                        row.instances.some((i) => i.kind === 'external' && i.id === 'ext_acp') ? { ...row, agentId: 'claude' } : row
                      )
                      return { ...r, body: rows }
                    }
                  })(createHostAgents({
              checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
              registrations: async () => [AGY, ACP],
              platform: 'win32',
              env: () => ({}),
              spawn: () => {
                throw new Error('nothing may be started')
              },
              clientVersion: 'test',
              launch: OPEN_GATE,
              trusted: async (all) => new Set(all.map((r) => r.id))
            }))
          }),
      ...(o.terminals === false ? {} : { agentTerminals: { create, list: () => [] } }),
      ...(o.cannotStart === true ? { canStartAgentCoordinator: false } : {}),
      ...(o.sandboxed !== undefined ? { sessionSandboxed: (id: string) => id === o.sandboxed } : {})
    })
    const as = (caller: Caller, args: Record<string, unknown>, cmd = 'run-create') => handleCommand(deps, caller, cmd, args)
    return { deps, as, create }
  }
  const said = (r: { status: number; body: unknown }) => [r.status, (r.body as { error?: string }).error]

  it('run-create with --coordinator-agent makes a Job with that agent and worker account', async () => {
    const { deps, as, create } = setup()
    const r = await as(person, { ...base, coordinatorAgent: 'ext_agy', workerAccount: 'acc_c' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const job = deps.getState().jobs[0]
    expect(job).toMatchObject({ coordinatorAgentId: 'ext_agy', workerAccountId: 'acc_c' })
    expect(job.coordinatorAccountId).toBeUndefined()
    // A Codex worker account, and none at all (the agent then hands work only to registered agents)
    expect((await as(person, { ...base, coordinatorAgent: 'ext_agy', workerAccount: 'acc_x' })).status).toBe(200)
    expect((await as(person, { ...base, coordinatorAgent: 'ext_agy' })).status).toBe(200)
    expect(deps.getState().jobs.slice(1).map((j) => [j.coordinatorAgentId, j.workerAccountId])).toEqual([
      ['ext_agy', 'acc_x'],
      ['ext_agy', undefined]
    ])
    expect(create).not.toHaveBeenCalled()
  })

  // R2-a: the two fields are public, so `jobs create` answers them and a script reads them through jobs-get
  it('jobs create takes the two flags and answers them in the public Job', async () => {
    const { as } = setup()
    const r = await as(person, { ...base, coordinatorAgent: 'ext_agy', workerAccount: 'acc_c' }, 'jobs-create')
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(publicFor('jobs-create', r.body)).toMatchObject({ coordinatorAgentId: 'ext_agy', workerAccountId: 'acc_c', pendingStart: true })
    expect(publicFor('jobs-get', r.body)).toMatchObject({ coordinatorAgentId: 'ext_agy', workerAccountId: 'acc_c' })
  })

  // Fix round 1: jobs create reaches the same checks as run-create (it is run-create with --auto), so it refuses alike
  it('jobs create with an agent coordinator refuses as run-create does, and makes no Job', async () => {
    const { deps, as } = setup()
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy', coordinatorAccount: 'acc_c' }, 'jobs-create'))).toEqual([
      400,
      '--coordinator-agent cannot be combined with --coordinator-account or --coordinator-provider'
    ])
    expect(said(await as(person, { ...base, workerAccount: 'acc_c' }, 'jobs-create'))).toEqual([400, '--worker-account goes with --coordinator-agent'])
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_acp' }, 'jobs-create'))).toEqual([
      409,
      'ext_acp cannot coordinate: no terminal session: this agent coordinates from a chat session'
    ])
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy', workerAccount: 'acc_nope' }, 'jobs-create'))).toEqual([
      400,
      'acc_nope is not a Claude or Codex account'
    ])
    expect(deps.getState().jobs).toEqual([])
  })

  it('jobs-create from the app carries coordinatorLimitResume to the Job, hides it from the public Job, and refuses any other caller', async () => {
    const { deps, as } = setup()
    const app = { sessionId: '', role: 'app' as const }
    const r = await as(app, { ...base, coordinatorAgent: 'ext_agy', coordinatorLimitResume: { prompt: 'go on' } }, 'jobs-create')
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(deps.getState().jobs[0].coordinatorLimitResume).toEqual({ prompt: 'go on' })
    // The Job as a script reads it (jobs create, jobs get, run-create) does not carry the app's own choice
    expect(publicFor('jobs-create', r.body)).not.toHaveProperty('coordinatorLimitResume')
    expect(publicFor('jobs-get', deps.getState().jobs[0])).not.toHaveProperty('coordinatorLimitResume')
    expect(publicFor('jobs-get', deps.getState().jobs[0])).toMatchObject({ coordinatorAgentId: 'ext_agy' })
    for (const caller of [person, { sessionId: 'sess_agent', role: 'cli' as const }, { sessionId: '', role: 'controller' as const }]) {
      const refused = await as(caller, { ...base, coordinatorAgent: 'ext_agy', coordinatorLimitResume: {} }, 'jobs-create')
      expect(refused.status).toBe(403)
    }
    expect(deps.getState().jobs).toHaveLength(1)
  })

  it('refuses --worker-account without --coordinator-agent (1)', async () => {
    const { deps, as } = setup()
    expect(said(await as(person, { ...base, workerAccount: 'acc_c' }))).toEqual([400, '--worker-account goes with --coordinator-agent'])
    expect(said(await as(person, { ...base, coordinatorAccount: 'acc_c', workerAccount: 'acc_c' }))).toEqual([400, '--worker-account goes with --coordinator-agent'])
    expect(deps.getState().jobs).toEqual([])
  })

  it('refuses --coordinator-agent beside --coordinator-account or --coordinator-provider (2)', async () => {
    const { deps, as } = setup()
    const message = '--coordinator-agent cannot be combined with --coordinator-account or --coordinator-provider'
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy', coordinatorAccount: 'acc_c' }))).toEqual([400, message])
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy', coordinatorProvider: 'claude' }))).toEqual([400, message])
    expect(deps.getState().jobs).toEqual([])
  })

  it('refuses --coordinator-agent beside --agent-profile (3)', async () => {
    const { deps, as } = setup()
    const message = 'an agent coordinator takes --worker-account, not --agent-profile'
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy', agentProfileId: 'Reviewer' }))).toEqual([400, message])
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy', agentProfile: 'Reviewer' }, 'jobs-create'))).toEqual([400, message])
    expect(deps.getState().jobs).toEqual([])
  })

  it('refuses --coordinator-agent where no Host starts agent terminals (4)', async () => {
    const { deps, as } = setup({ terminals: false })
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy' }))).toEqual([409, 'an agent coordinator is started by the Astera Host'])
    expect(deps.getState().jobs).toEqual([])
  })

  it('refuses --coordinator-agent where the Host has terminals but cannot start an agent coordinator (final review M2)', async () => {
    const { deps, as } = setup({ cannotStart: true })
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy' }))).toEqual([409, 'an agent coordinator is started by the Astera Host'])
    expect(deps.getState().jobs).toEqual([])
  })

  it('refuses an id that is no registered agent able to coordinate, and one that cannot coordinate (5)', async () => {
    const { deps, as } = setup()
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_nope' }))).toEqual([400, 'ext_nope is not a registered agent that can coordinate'])
    // An account coordinates as --coordinator-account, not as an agent
    expect(said(await as(person, { ...base, coordinatorAgent: 'acc_c' }))).toEqual([400, 'acc_c is not a registered agent that can coordinate'])
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_acp' }))).toEqual([
      409,
      'ext_acp cannot coordinate: no terminal session: this agent coordinates from a chat session'
    ])
    expect(deps.getState().jobs).toEqual([])
    // Without the Host's agents, nothing can be checked
    const bare = setup({ agents: false })
    expect(said(await bare.as(person, { ...base, coordinatorAgent: 'ext_agy' }))).toEqual([409, 'the agents are answered by the Astera Host'])
  })

  it('makes a Job whose agent coordinates from a chat (chat kind)', async () => {
    const { deps, as, create } = setup()
    const r = await as(person, { ...base, coordinatorAgent: 'ext_acp', coordinatorKind: 'chat', workerAccount: 'acc_c' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(deps.getState().jobs[0]).toMatchObject({ coordinatorAgentId: 'ext_acp', coordinatorAgentKind: 'chat', workerAccountId: 'acc_c' })
    // Antigravity too
    expect((await as(person, { ...base, coordinatorAgent: 'ext_agy', coordinatorKind: 'chat' })).status).toBe(200)
    expect(deps.getState().jobs[1]).toMatchObject({ coordinatorAgentId: 'ext_agy', coordinatorAgentKind: 'chat' })
    expect(create).not.toHaveBeenCalled()
  })

  it('a chat coordinator that is not eligible is refused with the chat wording', async () => {
    const { deps, as } = setup({ chatIneligible: true })
    const chat = { ...base, coordinatorAgent: 'ext_acp', coordinatorKind: 'chat' }
    expect(said(await as(person, chat))).toEqual([409, 'ext_acp cannot coordinate from a chat: Claude and Codex coordinate from their own sessions'])
    expect(deps.getState().jobs).toEqual([])
  })

  it('a chat Job is refused as MCP access not control when the setting cannot be read', async () => {
    const { deps, as } = setup()
    deps.mcpAccess = async () => {
      throw new Error('app-settings.json is unreadable')
    }
    const r = await as(person, { ...base, coordinatorAgent: 'ext_acp', coordinatorKind: 'chat' })
    expect([r.status, (r.body as { error: string }).error]).toEqual([
      409,
      'a chat coordinator uses the Astera tools, which need MCP access "Read and control" in Astera Settings (CLI tab)'
    ])
    expect(deps.getState().jobs).toEqual([])
  })

  it('terminal kind is the default and is stored as nothing', async () => {
    const { deps, as } = setup()
    const r = await as(person, { ...base, coordinatorAgent: 'ext_agy', coordinatorKind: 'terminal' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(deps.getState().jobs[0].coordinatorAgentId).toBe('ext_agy')
    expect(deps.getState().jobs[0]).not.toHaveProperty('coordinatorAgentKind')
  })

  it('refuses chat kind without MCP control, from a paired computer, on a Host that cannot start it, and for a bad value', async () => {
    const chat = { ...base, coordinatorAgent: 'ext_acp', coordinatorKind: 'chat' }
    const mcp = 'a chat coordinator uses the Astera tools, which need MCP access "Read and control" in Astera Settings (CLI tab)'
    const read = setup({ chat: { mcp: 'read' } })
    expect(said(await read.as(person, chat))).toEqual([409, mcp])
    expect(said(await setup({ chat: { mcp: 'off' } }).as(person, chat))).toEqual([409, mcp])
    expect(read.deps.getState().jobs).toEqual([])
    const ok = setup()
    expect(said(await ok.as({ sessionId: '', role: 'controller' }, chat))).toEqual([
      403,
      'a chat coordinator is chosen on the computer that runs it, not from a paired computer'
    ])
    const cannot = setup({ chat: { canStart: false } })
    expect(said(await cannot.as(person, chat))).toEqual([409, 'a chat coordinator is started by the Astera Host'])
    expect(said(await ok.as(person, { ...chat, coordinatorKind: 'x' }))).toEqual([400, '--coordinator-kind is chat or terminal'])
    expect(said(await ok.as(person, { ...base, coordinatorKind: 'chat' }))).toEqual([400, '--coordinator-kind goes with --coordinator-agent'])
    expect(
      said(await ok.as({ sessionId: '', role: 'app' }, { ...chat, coordinatorLimitResume: {} }))
    ).toEqual([400, 'coordinatorLimitResume is for an Antigravity terminal coordinator'])
    for (const t of [read, cannot, ok]) expect(t.deps.getState().jobs).toEqual([])
  })

  it('refuses a worker account that is not a Claude or Codex account (6)', async () => {
    const { deps, as } = setup()
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy', workerAccount: 'acc_nope' }))).toEqual([400, 'acc_nope is not a Claude or Codex account'])
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy', workerAccount: 'acc_c,acc_x' }))).toEqual([400, 'acc_c,acc_x is not a Claude or Codex account'])
    expect(deps.getState().jobs).toEqual([])
  })

  it('refuses either flag given with no value, rather than making a Job without it', async () => {
    const { deps, as } = setup()
    expect(said(await as(person, { ...base, coordinatorAgent: true }))).toEqual([400, "--coordinator-agent needs a value: a registered agent's ext_ id (from `agents list`)"])
    expect(said(await as(person, { ...base, coordinatorAgent: 'ext_agy', workerAccount: '' }))).toEqual([400, '--worker-account needs a value: an account id (from `accounts list`)'])
    expect(deps.getState().jobs).toEqual([])
  })

  it('run-create with --coordinator-agent from an agent session records no external coordinator', async () => {
    const { deps, as } = setup()
    const agent: Caller = { sessionId: 'sess_agent', role: 'cli' }
    const r = await as(agent, { ...base, coordinatorAgent: 'ext_agy', workerAccount: 'acc_c' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const run = deps.getState().runs[0]
    expect(run).toBeDefined()
    expect(run.externalCoordinatorSessionId).toBeUndefined()
    // Without one, the calling session drives its Run, as before
    await as(agent, base)
    expect(deps.getState().runs[1].externalCoordinatorSessionId).toBe('sess_agent')
  })

  it('run-create from a sandboxed caller refuses --coordinator-agent', async () => {
    const { deps, as } = setup({ sandboxed: 'boxed' })
    const r = await as({ sessionId: 'boxed', role: 'cli' }, { ...base, coordinatorAgent: 'ext_agy', workerAccount: 'acc_c' })
    expect(said(r)).toEqual([409, 'a sandboxed session cannot start an agent coordinator'])
    expect(deps.getState().jobs).toEqual([])
    // A session outside the sandbox is not refused
    expect((await as({ sessionId: 'free', role: 'cli' }, { ...base, coordinatorAgent: 'ext_agy' })).status).toBe(200)
  })
})

// Release step 2, Task 3: a Job coordinated by an Antigravity or OpenCode agent hands each Run to that agent wherever an
// account coordinator's Job hands it to the account: '실행' and the ▶ (run-start), a fire (run-spawn) and runs resume.
// The Host opens it as an agent terminal session, so the slot holds an agt_ id; the command layer only sends `agentId`.
describe('an agent coordinator is started where an account coordinator is', () => {
  const AGY: ExternalReviewer = { id: 'ext_agy', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
  const ACP: ExternalReviewer = { id: 'ext_acp', name: 'My agent', command: '/opt/x', args: ['--acp'] }
  const AGT = 'agt_0123456789ab'
  const person = { sessionId: '', role: 'cli' as const }
  const setup = () => {
    const made: string[] = []
    const discarded: string[] = []
    const stopped: string[] = []
    const startCoordinator = vi.fn(async (_a: Parameters<NonNullable<OrchServerDeps['startCoordinator']>>[0]) => ({ sessionId: AGT }))
    const mcp = { access: 'control' as McpAccess }
    const deps = Object.assign(makeDeps(), {
      listAccounts: () => [{ id: 'acc_c', label: 'c', provider: 'claude' as const }],
      acpSessions: { create: vi.fn(), rows: () => [], has: () => false, record: () => undefined, gate: {} },
      canStartChatCoordinator: true,
      mcpAccess: async () => mcp.access,
      agents: createHostAgents({
        checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
        registrations: async () => [AGY, ACP],
        platform: 'win32',
        env: () => ({}),
        spawn: () => {
          throw new Error('nothing may be started')
        },
        clientVersion: 'test',
        launch: OPEN_GATE,
        trusted: async (all) => new Set(all.map((r) => r.id))
      }),
      // The Host's agent terminals: the command layer reaches them only through startCoordinator and stopCoordinator
      agentTerminals: {
        create: vi.fn(async (): Promise<HostSession> => {
          throw new Error('the command layer opens no terminal itself')
        }),
        list: () => [],
        stop: vi.fn(async () => ({ via: 'killed' as const }))
      },
      makeRunWorktree: async (a: { repoPath: string; name: string }) => {
        made.push(a.name)
        return `D:/wt/${a.name}`
      },
      discardRunWorktree: async (p: string) => {
        discarded.push(p)
        return { removed: true, inUse: false }
      },
      startCoordinator,
      stopCoordinator: async (sessionId: string) => {
        stopped.push(sessionId)
      }
    })
    return Object.assign(deps, { startCoordinator, made, discarded, stopped, mcp })
  }
  const as = (deps: OrchServerDeps, cmd: string, args: Record<string, unknown>) => handleCommand(deps, person, cmd, args)
  /** A Job as New Run makes one for an agent: `auto`, waiting for '실행'. */
  const agentJob = async (deps: OrchServerDeps, extra: Record<string, unknown> = {}): Promise<string> => {
    const r = await as(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAgent: 'ext_agy', workerAccount: 'acc_c', ...extra })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    return (r.body as { id: string }).id
  }
  const exited = async (deps: OrchServerDeps, sessionId: string): Promise<void> => {
    const released = coordinatorReleaseOf(deps.getState(), sessionId, 0)
    if (released) await deps.setState(released.state)
  }
  const app = { sessionId: '', role: 'app' as const }
  /** A Job as the app's New Run makes one: the person's own caller, the only one that may send coordinatorLimitResume. */
  const appJob = async (deps: OrchServerDeps, extra: Record<string, unknown> = {}): Promise<string> => {
    const r = await handleCommand(deps, app, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAgent: 'ext_agy', workerAccount: 'acc_c', ...extra })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    return (r.body as { id: string }).id
  }
  /** What the n-th start sent, and that it sent no account and no sandbox. */
  const sent = (deps: ReturnType<typeof setup>, n = 0) => {
    const a = deps.startCoordinator.mock.calls[n][0] as Record<string, unknown>
    expect(a).not.toHaveProperty('accountId')
    expect(a).not.toHaveProperty('sandbox')
    return a
  }

  it('run-create with coordinatorAgent and auto, as New Run sends it, starts the agent coordinator', async () => {
    const deps = setup()
    const jobId = await agentJob(deps)
    // Nothing runs until '실행', as for an account
    expect(deps.startCoordinator).not.toHaveBeenCalled()
    expect((await as(deps, 'run-start', { run: jobId })).status).toBe(200)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(1)
    const a = sent(deps)
    expect(a).toMatchObject({ runId: deps.getState().runs[0].id, cwd: 'D:/p', agentId: 'ext_agy' })
    // The planning brief names the worker account as the only one
    expect(a.brief).toContain('- Account: `--account acc_c`, the only Claude or Codex account you may use;')
    expect(a.brief).not.toContain('accounts list --json')
  })

  it('starts a chat Job\'s coordinator with the chat brief and kind chat', async () => {
    const deps = setup()
    const jobId = await agentJob(deps, { coordinatorAgent: 'ext_acp', coordinatorKind: 'chat' })
    expect((await as(deps, 'run-start', { run: jobId })).status).toBe(200)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(1)
    const a = sent(deps)
    expect(a).toMatchObject({ runId: deps.getState().runs[0].id, cwd: 'D:/p', agentId: 'ext_acp', kind: 'chat' })
    expect(a).not.toHaveProperty('limitResume')
    expect(a.brief).toContain('delegate_task')
    expect(a.brief).not.toContain('astera check')
    expect(deps.getState().runs[0].coordinatorSessionId).toBe(AGT)
  })

  it('a chat Job\'s Run start is refused when MCP control was turned off since', async () => {
    const deps = setup()
    const jobId = await agentJob(deps, { coordinatorAgent: 'ext_acp', coordinatorKind: 'chat' })
    deps.mcp.access = 'read'
    const r = await as(deps, 'run-start', { run: jobId })
    expect([r.status, (r.body as { error: string }).error]).toEqual([
      409,
      'a chat coordinator uses the Astera tools, which need MCP access "Read and control" in Astera Settings (CLI tab)'
    ])
    expect(deps.startCoordinator).not.toHaveBeenCalled()
    expect(deps.made).toEqual([])
    expect(deps.getState().jobs[0].pendingStart).toBe(true)
  })

  it('a chat Job\'s Run start with an unreadable MCP access setting is refused and drops its start mark', async () => {
    const deps = setup()
    const jobId = await agentJob(deps, { coordinatorAgent: 'ext_acp', coordinatorKind: 'chat' })
    const ok = deps.mcpAccess
    deps.mcpAccess = async () => {
      throw new Error('app-settings.json is unreadable')
    }
    const r = await as(deps, 'run-start', { run: jobId })
    expect(r.status).toBe(409)
    expect(deps.startCoordinator).not.toHaveBeenCalled()
    expect(deps.getState().runs[0]?.coordinatorStartingAt).toBeUndefined()
    // The ▶ is not blocked: once the setting reads again the start goes through
    deps.mcpAccess = ok
    expect((await as(deps, 'run-start', { run: deps.getState().runs[0]?.id ?? jobId })).status).toBe(200)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(1)
  })

  it('run-create from the app passes the choice to the agent coordinator start, and a scheduled Job\'s Run starts with it too', async () => {
    const deps = setup()
    const jobId = await appJob(deps, { coordinatorLimitResume: { prompt: '  go on  ' } })
    expect(deps.getState().jobs[0].coordinatorLimitResume).toEqual({ prompt: 'go on' })
    expect((await handleCommand(deps, app, 'run-start', { run: jobId })).status).toBe(200)
    expect(sent(deps)).toMatchObject({ agentId: 'ext_agy', limitResume: { prompt: 'go on' } })
    // Without a choice nothing is sent
    const plain = setup()
    await as(plain, 'run-start', { run: await agentJob(plain) })
    expect(sent(plain)).not.toHaveProperty('limitResume')
    // A scheduled Job's fire
    const fired = setup()
    const scheduled = await appJob(fired, { schedule: { kind: 'daily', time: '09:00' }, coordinatorLimitResume: {} })
    await as(fired, 'run-start', { run: scheduled })
    const f = await as(fired, 'run-spawn', { run: scheduled, unlessRunning: true })
    expect(f.status, JSON.stringify(f.body)).toBe(200)
    expect(fired.startCoordinator.mock.calls.length).toBeGreaterThan(0)
    for (const [call] of fired.startCoordinator.mock.calls) expect(call).toMatchObject({ agentId: 'ext_agy', limitResume: {} })
  })

  it('run-create from an agent caller, or without a coordinator agent, with coordinatorLimitResume is refused', async () => {
    const deps = setup()
    for (const caller of [{ sessionId: 'sess_agent', role: 'cli' as const }, { sessionId: 'sess_x', role: 'app' as const }, { sessionId: '', role: 'controller' as const }, person]) {
      const r = await handleCommand(deps, caller, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAgent: 'ext_agy', coordinatorLimitResume: {} })
      expect(r.status).toBe(403)
    }
    expect(deps.getState().jobs).toEqual([])
    const noAgent = await handleCommand(deps, app, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorLimitResume: {} })
    expect([noAgent.status, (noAgent.body as { error: string }).error]).toEqual([400, 'coordinatorLimitResume goes with a coordinator agent'])
    const text = await handleCommand(deps, app, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAgent: 'ext_agy', coordinatorLimitResume: { prompt: 5 } })
    expect([text.status, (text.body as { error: string }).error]).toEqual([400, 'coordinatorLimitResume.prompt is text'])
  })

  it('run-start of a coordinator-agent Job starts the agent and attaches its agt_ session', async () => {
    const deps = setup()
    const jobId = await agentJob(deps)
    expect((await as(deps, 'run-start', { run: jobId })).status).toBe(200)
    const run = deps.getState().runs[0]
    expect(run.coordinatorSessionId).toBe(AGT)
    expect(run.coordinatorStartingAt).toBeUndefined()
    expect(run.worktree).toBe(`D:/wt/${deps.made[0]}`)
    const job = deps.getState().jobs[0]
    expect(job).not.toHaveProperty('autoDispatch')
    expect(job).not.toHaveProperty('pendingStart')
    expect(sent(deps)).toMatchObject({ agentId: 'ext_agy' })
    // The ▶ on the Run row once that session has gone: the agent again, on the same Run
    await exited(deps, AGT)
    deps.startCoordinator.mockResolvedValueOnce({ sessionId: 'agt_00000000000b' })
    expect((await as(deps, 'run-start', { run: run.id })).status).toBe(200)
    expect(sent(deps, 1)).toMatchObject({ runId: run.id, agentId: 'ext_agy' })
    expect(deps.getState().runs[0].coordinatorSessionId).toBe('agt_00000000000b')
    // A worker account Job without one: the brief says to delegate only
    const bare = setup()
    const bareJob = await agentJob(bare, { workerAccount: undefined })
    await as(bare, 'run-start', { run: bareJob })
    const bareRun = bare.getState().runs[0].id
    expect(sent(bare).brief).toContain(`- Create each one with \`astera tasks delegate --run ${bareRun} --objective - --agent <ext_id>\``)
    expect(sent(bare).brief).toContain('- Agent: a registered agent, never an account (accounts are refused).')
    expect(sent(bare).brief).not.toContain('task-create')
    // A hand-edited empty worker account is none, as an empty coordinator id is
    const empty = setup()
    const emptyJob = await agentJob(empty)
    const es = empty.getState()
    await empty.setState({ ...es, jobs: es.jobs.map((j) => ({ ...j, workerAccountId: '' })) })
    await as(empty, 'run-start', { run: emptyJob })
    expect(sent(empty).brief).toContain('- Agent: a registered agent, never an account (accounts are refused).')
    expect(sent(empty).brief).not.toContain('--account')
  })

  it('a scheduled fire of a coordinator-agent Job hands the Run to the agent', async () => {
    const deps = setup()
    const jobId = await agentJob(deps, { schedule: { kind: 'daily', time: '09:00' } })
    // '실행' on a schedule only arms it
    expect((await as(deps, 'run-start', { run: jobId })).status).toBe(200)
    expect(deps.startCoordinator).not.toHaveBeenCalled()
    const r = await as(deps, 'run-spawn', { run: jobId, unlessRunning: true })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const run = deps.getState().runs.find((x) => x.jobId === jobId)!
    expect(sent(deps)).toMatchObject({ runId: run.id, agentId: 'ext_agy' })
    expect(run.coordinatorSessionId).toBe(AGT)
    expect(run.coordinatorStartingAt).toBeUndefined()
    // Driven by the agent, not by the app's placing
    expect(run.autoDispatch).toBeUndefined()
  })

  it('runs resume of a paused coordinator-agent Run starts the agent again', async () => {
    const deps = Object.assign(setup(), { resumeStopWaitMs: 60 })
    const jobId = await agentJob(deps)
    await as(deps, 'run-start', { run: jobId })
    const runId = deps.getState().runs[0].id
    expect((await as(deps, 'runs-stop', { id: runId })).body).toMatchObject({ paused: true, coordinatorStopped: true })
    expect(deps.stopped).toEqual([AGT])
    // While the stopped agent is still in its slot, a resume waits for it, then refuses and changes nothing
    const before = deps.getState().runs[0]
    expect((await as(deps, 'runs-resume', { id: runId })).status).toBe(409)
    expect(deps.getState().runs[0]).toEqual(before)
    await exited(deps, AGT)
    deps.startCoordinator.mockResolvedValueOnce({ sessionId: 'agt_00000000000b' })
    const r = await as(deps, 'runs-resume', { id: runId })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(deps.startCoordinator).toHaveBeenCalledTimes(2)
    expect(sent(deps, 1)).toMatchObject({ runId, agentId: 'ext_agy' })
    expect(sent(deps, 1).brief).toContain('TAKE STOCK BEFORE YOU START ANYTHING')
    const run = deps.getState().runs[0]
    expect(run.paused).toBeUndefined()
    expect(run.coordinatorSessionId).toBe('agt_00000000000b')
  })

  // Review Focus 2: the registration was deleted, hidden or made a non-terminal one after the Job was made. The Host's
  // agent terminals refuse the start (NOT_FOUND, UNSUPPORTED_AGENT), and the start fails as an account's does.
  it('a coordinator-agent Job whose registration is gone refuses the start, says why and removes the fresh Run worktree', async () => {
    const deps = setup()
    const jobId = await agentJob(deps)
    deps.startCoordinator.mockRejectedValueOnce(Object.assign(new Error('no agent is registered as ext_agy'), { code: 'NOT_FOUND' }))
    const r = await as(deps, 'run-start', { run: jobId })
    expect(r.status).toBe(400)
    expect((r.body as { error: string }).error).toBe('could not start the coordinator: Error: no agent is registered as ext_agy')
    expect(deps.made).toHaveLength(1)
    expect(deps.discarded).toEqual([`D:/wt/${deps.made[0]}`])
    // Nothing else changed: no Run, and '실행' is still there to press
    expect(deps.getState().runs).toEqual([])
    expect(deps.getState().jobs[0].pendingStart).toBe(true)

    // A fire: its Run stays, with no coordinator and no start mark, and the reply names it with the reason
    const fired = setup()
    const scheduled = await agentJob(fired, { schedule: { kind: 'daily', time: '09:00' } })
    await as(fired, 'run-start', { run: scheduled })
    const why = 'Antigravity does not open in a terminal: only Antigravity and OpenCode do'
    fired.startCoordinator.mockRejectedValueOnce(Object.assign(new Error(why), { code: 'UNSUPPORTED_AGENT' }))
    const f = await as(fired, 'run-spawn', { run: scheduled, unlessRunning: true })
    expect(f.status).toBe(400)
    const run = fired.getState().runs.find((x) => x.jobId === scheduled)!
    expect(f.body).toMatchObject({ error: `could not start the coordinator: Error: ${why}`, jobId: scheduled, runId: run.id })
    expect(fired.discarded).toEqual([`D:/wt/${fired.made[0]}`])
    expect(run.coordinatorSessionId).toBeUndefined()
    expect(run.coordinatorStartingAt).toBeUndefined()
    expect(run.worktree).toBeUndefined()
  })

  // Review Focus 2: hidden after the Job was made is refused as deleted is, by the Host's agent terminals (NOT_FOUND)
  it('a coordinator-agent Job whose registration was hidden refuses a fire and a ▶ the same way, starting nothing', async () => {
    const deps = setup()
    const scheduled = await agentJob(deps, { schedule: { kind: 'daily', time: '09:00' } })
    await as(deps, 'run-start', { run: scheduled })
    const why = 'Antigravity is hidden, so it cannot coordinate a Run'
    const hidden = () => Object.assign(new Error(why), { code: 'NOT_FOUND' })
    deps.startCoordinator.mockRejectedValueOnce(hidden())
    const f = await as(deps, 'run-spawn', { run: scheduled, unlessRunning: true })
    expect(f.status).toBe(400)
    const run = deps.getState().runs.find((x) => x.jobId === scheduled)!
    expect(f.body).toMatchObject({ error: `could not start the coordinator: Error: ${why}`, jobId: scheduled, runId: run.id })
    expect(deps.discarded).toEqual([`D:/wt/${deps.made[0]}`])
    // The ▶ on that Run row asks again, and is refused the same way: its fresh worktree goes too
    deps.startCoordinator.mockRejectedValueOnce(hidden())
    const again = await as(deps, 'run-start', { run: run.id })
    expect(again.status).toBe(400)
    expect((again.body as { error: string }).error).toBe(`could not start the coordinator: Error: ${why}`)
    expect(deps.made).toHaveLength(2)
    expect(deps.discarded).toEqual(deps.made.map((n) => `D:/wt/${n}`))
    const after = deps.getState().runs.find((x) => x.id === run.id)!
    expect(after.coordinatorSessionId).toBeUndefined()
    expect(after.coordinatorStartingAt).toBeUndefined()
    expect(after.worktree).toBeUndefined()
  })

  // Review fix round 1: a hidden registration is refused when the Job is made too, as an unknown id is, so no Job is made
  // with an agent that could never start
  it('run-create refuses a hidden registration as the coordinator agent, as it refuses an unknown one', async () => {
    const deps = setup()
    deps.agents = createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: async () => [{ ...AGY, hidden: true }],
      platform: 'win32',
      env: () => ({}),
      spawn: () => {
        throw new Error('nothing may be started')
      },
      clientVersion: 'test',
      launch: OPEN_GATE,
      trusted: async (all) => new Set(all.map((r) => r.id))
    })
    const r = await as(deps, 'run-create', { objective: 'o', cwd: 'D:/p', auto: true, coordinatorAgent: 'ext_agy', workerAccount: 'acc_c' })
    expect(r.status).toBe(400)
    expect((r.body as { error: string }).error).toBe('ext_agy is not a registered agent that can coordinate')
    expect(deps.getState().jobs).toEqual([])
    expect(deps.getState().runs).toEqual([])
  })

  // A hand-edited "" names no coordinator, as it did before an agent could coordinate (truthy checks at the start sites)
  it('a hand-edited empty coordinator id starts no coordinator', async () => {
    const deps = setup()
    const jobId = await agentJob(deps)
    const s = deps.getState()
    await deps.setState({ ...s, jobs: s.jobs.map(({ workerAccountId: _w, ...j }) => ({ ...j, coordinatorAgentId: '', coordinatorAccountId: '' })) })
    const r = await as(deps, 'run-start', { run: jobId })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(deps.startCoordinator).not.toHaveBeenCalled()
    expect(deps.getState().runs.every((x) => x.coordinatorSessionId === undefined)).toBe(true)
  })

  // Global constraint: an agent coordinator is never started for a sandboxed Job (only a hand-edited file holds one)
  it('a sandboxed Job never starts its agent coordinator', async () => {
    const deps = setup()
    const jobId = await agentJob(deps)
    const s = deps.getState()
    await deps.setState({ ...s, jobs: s.jobs.map((j) => ({ ...j, sandboxed: true as const })) })
    const r = await as(deps, 'run-start', { run: jobId })
    expect(r.status).toBe(409)
    expect((r.body as { error: string }).error).toBe('a sandboxed Job cannot be coordinated by a registered agent')
    expect(deps.startCoordinator).not.toHaveBeenCalled()
    expect(deps.made).toEqual([])
    expect(deps.getState().runs).toEqual([])
  })
})

// Universal agents Task 10: `tasks delegate` (the plan's task-delegate) hands a Task to any eligible agent with acceptance
// criteria and a durable key, and Astera places it (hostPlaced), whoever drives the Run.
describe('tasks-delegate (task-delegate)', () => {
  type Caller = { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin' }
  const EXT: ExternalReviewer = { id: 'ext_0a1b2c3d', name: 'My agent', command: '/opt/x', args: ['--acp'] }
  const person: Caller = { sessionId: '', role: 'cli' }
  const agentsFor = () =>
    createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: async () => [EXT],
      platform: 'win32',
      env: () => ({}),
      spawn: () => {
        throw new Error('nothing may be started')
      },
      clientVersion: 'test',
      launch: OPEN_GATE,
      trusted: async (all) => new Set(all.map((r) => r.id))
    })
  /** A Job and its Run: driven by `drive` (an Astera-started coordinator, a session from outside, or the app). */
  const runState = (drive: { coordinator?: string; external?: string; app?: true }, job: Partial<Job> = {}): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'jD', objective: 'o', cwd: 'D:/p', createdAt: NOW, ...(drive.coordinator ? { coordinatorAccountId: 'acc1' } : {}), ...(drive.app ? { autoDispatch: true } : {}), ...job }],
    runs: [
      {
        id: 'rD',
        jobId: 'jD',
        ordinal: 1,
        createdAt: NOW,
        ...(drive.coordinator ? { coordinatorSessionId: drive.coordinator } : {}),
        ...(drive.external ? { externalCoordinatorSessionId: drive.external } : {})
      },
      { id: 'rOther', jobId: 'jD', ordinal: 2, createdAt: NOW }
    ]
  })
  const setup = (initial: OrchState = emptyState()) => {
    const deps = Object.assign(makeDeps(initial), { agents: agentsFor() })
    const as = (caller: Caller, args: Record<string, unknown>, cmd = 'tasks-delegate') => handleCommand(deps, caller, cmd, args)
    return { deps, as }
  }
  const body = (r: { body: unknown }) => r.body as { task: Task; placedBy?: string; deduplicated?: boolean }

  it('(a) the session that made its Run with run-create delegates to an external agent, and the next slots hold it', async () => {
    const { deps, as } = setup()
    const made = await as({ sessionId: 'sess-drv', role: 'cli' }, { objective: 'o', cwd: 'D:/p' }, 'run-create')
    const runId = (made.body as { id: string }).id
    expect(deps.getState().runs[0].externalCoordinatorSessionId).toBe('sess-drv')
    const r = await as({ sessionId: 'sess-drv', role: 'cli' }, {
      run: runId,
      objective: 'Fix the parser\nIt drops the last line.',
      acceptance: ['the parser test passes', 'no new lint error'],
      agent: EXT.id,
      key: 'k-1'
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(body(r).placedBy).toBe('astera')
    const task = body(r).task
    expect(task).toMatchObject({
      runId,
      title: 'Fix the parser',
      spec: 'Fix the parser\nIt drops the last line.\n\n## Acceptance criteria\n- the parser test passes\n- no new lint error',
      acceptanceCriteria: ['the parser test passes', 'no new lint error'],
      externalAgentId: EXT.id,
      hostPlaced: true,
      delegation: { by: 'sess-drv', key: 'k-1', at: NOW },
      status: 'ready'
    })
    expect(task.accountIds).toBeUndefined()
    expect(slotsToFill(deps.getState())).toEqual([{ runId, taskId: task.id, accountIds: [], externalAgentId: EXT.id }])
  })

  it('(b) a Run with an Astera-started coordinator takes the delegated Task and Astera places it; a plain task-create is still refused', async () => {
    const { deps, as } = setup(runState({ coordinator: 'coordC' }))
    const coordinator: Caller = { sessionId: 'coordC', role: 'cli' }
    const plain = await as(coordinator, { runId: 'rD', spec: 's', externalAgent: EXT.id }, 'task-create')
    expect(plain.status).toBe(409)
    expect(JSON.stringify(plain.body)).toContain('only Astera itself starts an external agent')
    const r = await as(coordinator, { run: 'rD', objective: 'Do the thing', agent: EXT.id })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    const task = body(r).task
    // No acceptance criteria: no section, and none stored
    expect(task.spec).toBe('Do the thing')
    expect(task.acceptanceCriteria).toBeUndefined()
    expect(task.delegation).toEqual({ by: 'coordC', at: NOW })
    expect(slotsToFill(deps.getState())).toEqual([{ runId: 'rD', taskId: task.id, accountIds: [], externalAgentId: EXT.id }])
  })

  it('delegates to accounts too, validated as task-create validates them, and stores the reviewer it names', async () => {
    const { deps, as } = setup(runState({ coordinator: 'coordC' }))
    const coordinator: Caller = { sessionId: 'coordC', role: 'cli' }
    const r = await as(coordinator, { run: 'rD', objective: 'o', agent: 'acc1', reviewer: EXT.id, review: true, title: 'Mine' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(body(r).task).toMatchObject({ title: 'Mine', accountIds: ['acc1'], reviewer: { agentId: EXT.id }, reviewRequested: true, hostPlaced: true })
    expect(slotsToFill(deps.getState())).toEqual([{ runId: 'rD', taskId: body(r).task.id, accountIds: ['acc1'] }])
    const byAccount = await as(coordinator, { run: 'rD', objective: 'o2', agent: EXT.id, reviewer: 'acc1' })
    expect(body(byAccount).task.reviewer).toEqual({ accountIds: ['acc1'] })
    // An unknown account is task-create's 404, an unknown external agent a 404 too, and a bad shape a 400
    const unknownAccount = await as(coordinator, { run: 'rD', objective: 'o', agent: 'nope' })
    expect(unknownAccount).toEqual({ status: 404, body: { error: 'unknown account: nope' } })
    expect(await as(coordinator, { run: 'rD', objective: 'o', agent: 'ext_99999999' })).toEqual({ status: 404, body: { error: 'unknown agent: ext_99999999' } })
    expect((await as(coordinator, { run: 'rD', objective: 'o', agent: 'ext_nothex!' })).status).toBe(400)
    expect((await as(coordinator, { run: 'rD', objective: 'o', agent: EXT.id, reviewer: 'nope' })).status).toBe(404)
    expect(deps.getState().tasks).toHaveLength(2)
  })

  it('(c) the same key and arguments answer the first Task and start nothing, before and after the state is read from disk', async () => {
    const file = path.join(dir, 'orchestration.json')
    const first = new OrchestrationStore(file)
    await first.load()
    await first.save(runState({ external: 'sess-drv' }))
    const agents = agentsFor()
    const over = (store: OrchestrationStore) => Object.assign(makeDeps(), { agents, getState: () => store.get(), setState: (n: OrchState) => store.save(n) })
    const caller: Caller = { sessionId: 'sess-drv', role: 'cli' }
    const args = { run: 'rD', objective: 'Fix it', acceptance: ['tests pass'], agent: EXT.id, deps: [], key: 'k-same' }
    const made = await handleCommand(over(first), caller, 'tasks-delegate', args)
    expect(made.status).toBe(201)
    const id = body(made).task.id
    const again = await handleCommand(over(first), caller, 'tasks-delegate', { ...args, title: 'Fix it' })
    expect(again.status).toBe(200)
    expect(body(again)).toMatchObject({ deduplicated: true, task: { id } })
    expect(first.get().tasks).toHaveLength(1)
    const reread = new OrchestrationStore(file)
    await reread.load()
    expect(reread.get().tasks[0]).toMatchObject({ id, hostPlaced: true, delegation: { key: 'k-same' }, acceptanceCriteria: ['tests pass'] })
    const afterRestart = await handleCommand(over(reread), caller, 'tasks-delegate', args)
    expect(afterRestart.status).toBe(200)
    expect(body(afterRestart)).toMatchObject({ deduplicated: true, task: { id } })
    expect(reread.get().tasks).toHaveLength(1)
    // The same key in another Run is another delegation
    expect((await handleCommand(over(reread), person, 'tasks-delegate', { ...args, run: 'rOther' })).status).toBe(201)
  })

  it('(d) the same key with different arguments is 409, and nothing is made', async () => {
    const { deps, as } = setup(runState({ external: 'sess-drv' }))
    const caller: Caller = { sessionId: 'sess-drv', role: 'cli' }
    const args = { run: 'rD', objective: 'Fix it', agent: EXT.id, key: 'k-9' }
    expect((await as(caller, args)).status).toBe(201)
    for (const changed of [{ objective: 'Fix it differently' }, { agent: 'acc1' }, { acceptance: ['more'] }, { review: true }, { reviewer: 'acc1' }, { title: 'Other' }]) {
      const r = await as(caller, { ...args, ...changed })
      expect(r, JSON.stringify(changed)).toEqual({ status: 409, body: { error: 'the key k-9 was used for a different delegation in this Run' } })
    }
    expect(deps.getState().tasks).toHaveLength(1)
  })

  it('(e) a worker session is refused 403, and so is an agent session that does not coordinate the Run; a person may delegate anywhere', async () => {
    const s0 = runState({ coordinator: 'coordC' })
    const { deps, as } = setup({
      ...s0,
      tasks: [{ id: 'tW', runId: 'rD', title: 't', spec: 's', deps: [], status: 'dispatched', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }],
      dispatches: [{ id: 'dW', taskId: 'tW', provider: 'codex', accountId: 'acc1', sessionId: 'workW', cwd: 'D:/p', specPath: 'x', startedAt: NOW, workerState: 'ready', retained: false }]
    })
    const args = { run: 'rD', objective: 'nested', agent: EXT.id }
    const worker = await as({ sessionId: 'workW', role: 'cli' }, args)
    expect(worker).toEqual({ status: 403, body: { error: 'worker sessions cannot call tasks-delegate' } })
    const stranger = await as({ sessionId: 'sess-other', role: 'cli' }, args)
    expect(stranger).toEqual({ status: 403, body: { error: 'run rD is not a Run this session coordinates' } })
    // The Astera coordinator of one Run does not coordinate its other Run, and an MCP client that passed no session
    // coordinates none
    expect((await as({ sessionId: 'coordC', role: 'cli' }, { ...args, run: 'rOther' })).status).toBe(403)
    expect((await as({ sessionId: '', role: 'mcp' }, args)).status).toBe(403)
    expect((await as({ sessionId: 'coordC', role: 'mcp' }, args)).status).toBe(201)
    expect(deps.getState().tasks).toHaveLength(2)
    for (const caller of [person, { sessionId: APP_CALLER }]) expect((await as(caller, { ...args, run: 'rOther' })).status).toBe(201)
    expect((await as(person, { ...args, run: 'rNope' })).status).toBe(404)
  })

  // Universal agents Task 20 (a gap the contract suite found): a delegated Task names the checks its result must pass, as
  // tasks add does, so its success is the Host's own check and not its worker's word alone
  it('--validate names the checks the result must pass, refused as tasks add refuses them, and is part of the keyed request', async () => {
    const { deps, as } = setup(runState({ coordinator: 'coordC' }))
    const asked: string[] = []
    deps.listRunConfigs = async (p) => {
      asked.push(p)
      return [{ id: 'unit', name: 'unit tests', type: 'npm' }, { id: 'lint', name: 'lint', type: 'npm' }]
    }
    const coordinator: Caller = { sessionId: 'coordC', role: 'cli' }
    const args = { run: 'rD', objective: 'o', agent: EXT.id, key: 'k-v' }
    const r = await as(coordinator, { ...args, validate: 'unit, lint' })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(body(r).task.validateConfigIds).toEqual(['unit', 'lint'])
    // The Run's Job's project folder is where the configurations are read
    expect(asked).toEqual(['D:/p'])
    // The same key and checks answer it again; other checks, or none, are another request
    expect(body(await as(coordinator, { ...args, validate: 'unit,lint' }))).toMatchObject({ deduplicated: true })
    for (const validate of ['unit', 'lint,unit', undefined])
      expect((await as(coordinator, { ...args, validate })).status, String(validate)).toBe(409)
    // Refused as tasks add refuses them: an unknown configuration is 404 naming the Job, a bad list or github:ci 400
    expect(await as(coordinator, { ...args, key: 'k-x', validate: 'unit,nope' })).toEqual({
      status: 404,
      body: { error: "unknown run configuration: nope (not one of job jD's)", jobId: 'jD' }
    })
    for (const validate of ['unit,', '', 'github:ci', 'unit,github:ci']) expect((await as(coordinator, { ...args, key: 'k-x', validate })).status, validate).toBe(400)
    expect(deps.getState().tasks).toHaveLength(1)
    // Without it the Task has no checks, as before
    expect(body(await as(coordinator, { run: 'rD', objective: 'o2', agent: EXT.id })).task.validateConfigIds).toBeUndefined()
    expect(parseArgs(['tasks', 'delegate', '--run', 'rD', '--objective', 'o', '--agent', EXT.id, '--validate', 'unit,lint'])).toMatchObject({
      cmd: 'tasks-delegate',
      args: { validate: 'unit,lint' }
    })
  })

  it('(f) acceptance criteria are 1 to 20, each non-empty and at most 500 characters', async () => {
    const { deps, as } = setup(runState({ app: true }))
    const args = { run: 'rD', objective: 'o', agent: EXT.id }
    const many = Array.from({ length: 21 }, (_, i) => `criterion ${i}`)
    for (const acceptance of [many, [], ['ok', ' '], ['x'.repeat(501)], [3]]) {
      const r = await as(person, { ...args, acceptance })
      expect(r.status, JSON.stringify(acceptance).slice(0, 60)).toBe(400)
    }
    expect((await as(person, { ...args, acceptance: many.slice(0, 20) })).status).toBe(201)
    expect(deps.getState().tasks).toHaveLength(1)
    // The other required arguments
    for (const missing of [{ run: undefined }, { objective: ' ' }, { agent: undefined }, { key: '' }]) expect((await as(person, { ...args, ...missing })).status, JSON.stringify(missing)).toBe(400)
  })

  it('(g) a sandboxed Job refuses an external agent with task-create’s words, and a sandboxed session cannot hand one work', async () => {
    const { as } = setup(runState({ external: 'boxed' }, { sandboxed: true }))
    const r = await as(person, { run: 'rD', objective: 'o', agent: EXT.id })
    expect(r).toEqual({ status: 409, body: { error: 'this Job runs its work in a sandbox, and an external agent cannot be sandboxed: give the Task an account' } })
    // An external reviewer is ruled out there too, by the eligibility's reason
    const reviewer = await as(person, { run: 'rD', objective: 'o', agent: 'acc1', reviewer: EXT.id })
    expect(reviewer.status).toBe(400)
    expect(JSON.stringify(reviewer.body)).toContain('this Job runs in a sandbox, and an external agent cannot be sandboxed')
    const boxed = setup(runState({ external: 'boxed' }))
    Object.assign(boxed.deps, { sessionSandboxed: (id: string) => id === 'boxed' })
    const fromBox = await boxed.as({ sessionId: 'boxed', role: 'cli' }, { run: 'rD', objective: 'o', agent: EXT.id })
    expect(fromBox).toEqual({ status: 403, body: { error: 'a sandboxed session cannot hand a Task to an external agent: the agent runs outside any sandbox' } })
    // Work on an account it may hand on, and it starts in the sandbox
    const onAccount = await boxed.as({ sessionId: 'boxed', role: 'cli' }, { run: 'rD', objective: 'o', agent: 'acc1' })
    expect(onAccount.status).toBe(201)
    expect(body(onAccount).task.sandboxed).toBe(true)
  })

  it('answers through the public shape without the key or the Host’s placement mark, and the CLI parses its line', async () => {
    const { as } = setup(runState({ app: true }))
    const r = await as(person, { run: 'rD', objective: 'o', agent: EXT.id, key: 'secret-key' })
    const shaped = publicFor('tasks-delegate', r.body) as { task: Record<string, unknown>; placedBy: string }
    expect(shaped.placedBy).toBe('astera')
    expect(shaped.task.delegation).toEqual({ by: 'person', at: NOW })
    expect(shaped.task).not.toHaveProperty('hostPlaced')
    expect(JSON.stringify(shaped)).not.toContain('secret-key')
    const again = publicFor('tasks-delegate', (await as(person, { run: 'rD', objective: 'o', agent: EXT.id, key: 'secret-key' })).body)
    expect(again).toMatchObject({ deduplicated: true })
    expect(JSON.stringify(again)).not.toContain('secret-key')
    const parsed = parseArgs(['tasks', 'delegate', '--run', 'rD', '--objective', 'o', '--agent', EXT.id, '--acceptance', 'a', '--acceptance', 'b', '--review'])
    expect(parsed).toMatchObject({ cmd: 'tasks-delegate', args: { run: 'rD', objective: 'o', agent: EXT.id, acceptance: ['a', 'b'], review: true } })
  })

  // Fix round 1, Important 2: worker-start already refuses a lifecycle Task and an external agent's; a delegated Task is
  // Astera's to start too, so only the dispatch loop's own call (the app's or the Host's) may start its worker
  it('a delegated Task takes no worker-start from its coordinator or a person; the dispatch loop’s own call starts it', async () => {
    const { deps, as } = setup(runState({ external: 'sess-drv' }))
    const made = await as({ sessionId: 'sess-drv', role: 'cli' }, { run: 'rD', objective: 'o', agent: 'acc1' })
    const taskId = body(made).task.id
    const start = { task: taskId, agent: 'claude', account: 'acc1' }
    for (const caller of [{ sessionId: 'sess-drv', role: 'cli' as const }, person]) {
      const r = await as(caller, start, 'worker-start')
      expect(r, JSON.stringify(caller)).toEqual({
        status: 409,
        body: { error: `task ${taskId} was delegated, and Astera starts its worker itself; it takes no worker-start` }
      })
    }
    expect(deps.getState().dispatches).toEqual([])
    for (const loop of [HOST_CALLER, APP_CALLER]) {
      const r = await as({ sessionId: loop }, start, 'worker-start')
      expect(r.status, `${loop}: ${JSON.stringify(r.body)}`).toBe(200)
      const latest = deps.getState()
      await deps.setState({ ...latest, dispatches: [], tasks: latest.tasks.map((t) => (t.id === taskId ? { ...t, status: 'ready' as const } : t)) })
    }
  })

  it('without the Host’s agents it is 409, and a Job id is no Run', async () => {
    const bare = makeDeps(runState({ app: true }))
    expect((await handleCommand(bare, person, 'tasks-delegate', { run: 'rD', objective: 'o', agent: EXT.id })).status).toBe(409)
    expect(bare.getState().tasks).toEqual([])
    const { as } = setup(runState({ app: true }))
    expect(await as(person, { run: 'jD', objective: 'o', agent: EXT.id })).toEqual({ status: 404, body: { error: 'unknown run: jD' } })
  })
})

describe('tasks-result (task-result)', () => {
  const person = { sessionId: '', role: 'cli' as const }
  const state = (): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'jR', objective: 'o', cwd: 'D:/p', createdAt: NOW }],
    runs: [
      { id: 'rA', jobId: 'jR', ordinal: 1, createdAt: NOW },
      { id: 'rB', jobId: 'jR', ordinal: 2, createdAt: NOW }
    ],
    tasks: [
      { id: 'tA', runId: 'rA', title: 't', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW, revision: 2 },
      { id: 'tB', runId: 'rB', title: 't', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
    ],
    dispatches: [
      { id: 'dA1', taskId: 'tA', provider: 'claude', accountId: 'acc1', sessionId: 'sA1', cwd: 'D:/p', specPath: 'x', startedAt: NOW, workerState: 'stopped', retained: false, outcome: 'succeeded', endedAt: NOW, report: 'first' },
      { id: 'dA2', taskId: 'tA', provider: 'claude', accountId: 'acc1', sessionId: 'sA2', cwd: 'D:/p', specPath: 'x', startedAt: NOW, workerState: 'stopped', retained: false, outcome: 'succeeded', endedAt: NOW, revision: 2, report: 'second' },
      { id: 'dB1', taskId: 'tB', provider: 'codex', accountId: 'acc1', sessionId: 'workB', cwd: 'D:/p', specPath: 'x', startedAt: NOW, workerState: 'ready', retained: false, outcome: 'succeeded', endedAt: NOW }
    ]
  })
  const read = (caller: { sessionId: string; role?: 'cli' }, args: Record<string, unknown>) => handleCommand(makeDeps(state()), caller, 'tasks-result', args)

  it('answers the current revision, an earlier one marked superseded, and refuses what is not there', async () => {
    const now = await read(person, { task: 'tA' })
    expect(now.status).toBe(200)
    expect(now.body).toMatchObject({ taskId: 'tA', revision: 2, attempt: 1, status: 'succeeded', report: { text: 'second', untrusted: true } })
    const old = await read(person, { task: 'tA', revision: '1' })
    expect(old.body).toMatchObject({ revision: 1, report: { text: 'first' }, limitations: expect.arrayContaining(['superseded by revision 2']) })
    expect((await read(person, { task: 'tA', revision: 3 })).status).toBe(400)
    expect((await read(person, { task: 'tA', revision: 'x' })).status).toBe(400)
    expect((await read(person, { task: 'tB', revision: 1 })).body).toMatchObject({ revision: 1, report: null })
    expect(await read(person, { task: 'nope' })).toEqual({ status: 404, body: { error: 'unknown task: nope' } })
    expect((await read(person, {})).status).toBe(400)
    const none = await handleCommand(makeDeps({ ...state(), dispatches: [] }), person, 'tasks-result', { task: 'tA' })
    expect(none).toEqual({ status: 404, body: { error: 'task tA has no attempt for revision 2' } })
  })

  // PoC-A finding 3: `observed.changedPaths` is the Host's own git read of the attempt's base..head, never the worker's list
  describe('observed.changedPaths', () => {
    const NOT_RECORDED = 'changed paths are not recorded here; see refs.diff'
    const withRange = (s: OrchState, id: string, git?: { base: string; head: string }): OrchState => ({
      ...s,
      tasks: s.tasks.map((t) => (t.id === 'tA' ? { ...t, filesModified: ['claimed-by-the-worker.ts'] } : t)),
      dispatches: s.dispatches.map((d) => (d.id === id && git ? { ...d, git } : d))
    })
    const readOver = async (s: OrchState, read: ((repo: string, base: string, head: string | null) => Promise<ChangedFile[] | null>) | undefined, args: Record<string, unknown> = { task: 'tA' }) => {
      const deps = makeDeps(s)
      if (read) deps.changes = { read, diff: async () => null }
      return (await handleCommand(deps, person, 'tasks-result', args)).body as { observed: { changedPaths: string[] }; limitations: string[] }
    }
    const file = (p: string): ChangedFile => ({ id: p, path: p, status: 'modified', additions: 1, deletions: 0 })

    it('lists what git says base..head changed in the attempt’s folder, and drops the not-recorded limitation', async () => {
      const asked: string[] = []
      const body = await readOver(withRange(state(), 'dA2', { base: 'b2', head: 'h2' }), async (repo, base, head) => {
        asked.push(`${repo} ${base}..${head}`)
        return [file('src/a.ts'), file('src/b.ts')]
      })
      expect(body.observed.changedPaths).toEqual(['src/a.ts', 'src/b.ts'])
      expect(body.limitations).not.toContain(NOT_RECORDED)
      expect(asked).toEqual(['D:/p b2..h2'])
    })

    it('reads the revision asked for, over that revision’s own attempt', async () => {
      const s = withRange(withRange(state(), 'dA2', { base: 'b2', head: 'h2' }), 'dA1', { base: 'b1', head: 'h1' })
      const asked: string[] = []
      const body = await readOver(s, async (repo, base, head) => (asked.push(`${base}..${head}`), [file(base === 'b1' ? 'one.ts' : 'two.ts')]), { task: 'tA', revision: 1 })
      expect(body.observed.changedPaths).toEqual(['one.ts'])
      expect(asked).toEqual(['b1..h1'])
    })

    it('keeps [] and says why when git cannot read the range, or this caller cannot read git, or no range was recorded', async () => {
      const ranged = withRange(state(), 'dA2', { base: 'b2', head: 'h2' })
      const failed = await readOver(ranged, async () => null)
      expect(failed.observed.changedPaths).toEqual([])
      expect(failed.limitations).toContain('changed paths could not be read: git could not read b2..h2; see refs.diff')
      expect(failed.limitations).not.toContain(NOT_RECORDED)
      const noGit = await readOver(ranged, undefined)
      expect(noGit.observed.changedPaths).toEqual([])
      expect(noGit.limitations).toContain('changed paths could not be read: this caller cannot read git where the run lives; see refs.diff')
      const unrecorded = await readOver(state(), async () => [file('never.ts')])
      expect(unrecorded.observed.changedPaths).toEqual([])
      expect(unrecorded.limitations).toContain('changed paths are unknown: the attempt recorded no commit range; see refs.diff')
    })

    it('says the attempt has not ended yet when it is still running, not that it recorded no range (Task 21c)', async () => {
      const running = { ...state(), dispatches: state().dispatches.map((d) => (d.id === 'dA2' ? { ...d, outcome: undefined, endedAt: undefined, git: { base: 'b2', head: 'h2' } } : d)) } as OrchState
      const body = await readOver(running, async () => [file('never.ts')])
      expect(body.observed.changedPaths).toEqual([])
      expect(body.limitations).toContain('changed paths are unknown: the attempt has not ended yet; see refs.diff')
      expect(body.limitations.join(' ')).not.toContain('recorded no commit range')
    })

    it('says when git listed more paths than are shown', async () => {
      const many = Object.assign([file('a.ts')], { total: 400 })
      const body = await readOver(withRange(state(), 'dA2', { base: 'b2', head: 'h2' }), async () => many)
      expect(body.observed.changedPaths).toEqual(['a.ts'])
      expect(body.limitations).toContain('only 1 of 400 changed paths are listed; see refs.diff')
    })
  })

  // The commit the checks ran on, and whether the code went on since (mobile results, design 3)
  describe('observed.checkedCommit', () => {
    const checked = (over: Partial<Dispatch> = {}): OrchState => ({
      ...state(),
      tasks: state().tasks.map((t) => (t.id === 'tB' ? { ...t, checks: [{ configId: 'c1', name: 'unit', status: 'passed', endedAt: NOW }], checked: { head: 'aaa', clean: true } } : t)),
      dispatches: state().dispatches.map((d) => (d.id === 'dB1' ? { ...d, cwd: 'D:/trees/b', ...over } : d))
    })
    const observedOf = async (s: OrchState, folder?: (f: string) => Promise<{ head: string; clean: boolean | null } | null>, args: Record<string, unknown> = { task: 'tB' }) => {
      const deps = makeDeps(s)
      deps.changes = { read: async () => null, diff: async () => null, ...(folder ? { state: folder } : {}) }
      return ((await handleCommand(deps, person, 'tasks-result', args)).body as { observed: Record<string, unknown> }).observed
    }

    it('says both commits, and that the code went on, of a worktree that did', async () => {
      const asked: string[] = []
      expect(await observedOf(checked(), async (f) => (asked.push(f), { head: 'bbb', clean: true }))).toMatchObject({ checkedCommit: 'aaa', currentCommit: 'bbb', changedSinceChecks: true })
      expect(asked).toEqual(['D:/trees/b'])
      expect(await observedOf(checked(), async () => ({ head: 'aaa', clean: false }))).toMatchObject({ currentCommit: 'aaa', changedSinceChecks: true })
      const same = await observedOf(checked(), async () => ({ head: 'aaa', clean: true }))
      expect(same).toMatchObject({ checkedCommit: 'aaa', currentCommit: 'aaa' })
      expect(same).not.toHaveProperty('changedSinceChecks')
    })

    it('says only the commit that was checked when git cannot read the folder, or this caller cannot read git', async () => {
      for (const folder of [async () => null, async () => Promise.reject(new Error('gone')), undefined]) {
        const observed = await observedOf(checked(), folder)
        expect(observed).toMatchObject({ checkedCommit: 'aaa' })
        for (const k of ['currentCommit', 'changedSinceChecks']) expect(observed).not.toHaveProperty(k)
      }
    })

    it('does not read the project’s own folder', async () => {
      const observed = await observedOf(checked({ cwd: 'D:/p' }), async () => Promise.reject(new Error('never asked')))
      expect(observed).toMatchObject({ checkedCommit: 'aaa' })
      expect(observed).not.toHaveProperty('currentCommit')
    })
  })

  it('a worker session reads its own Run and is refused 403 for another, naming the id and nothing of it', async () => {
    const worker = { sessionId: 'workB', role: 'cli' as const }
    expect((await read(worker, { task: 'tB' })).status).toBe(200)
    const refused = await read(worker, { task: 'tA' })
    expect(refused).toEqual({ status: 403, body: { error: 'task tA is not in a Run this session works on' } })
  })
})

// Universal agents Task 12: `tasks revise` (the plan's task-revise) sends a finished Task back to its agent with an
// instruction, as a new revision of the same Task, at most five times.
describe('tasks-revise (task-revise)', () => {
  type Caller = { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin' }
  const person: Caller = { sessionId: '', role: 'cli' }
  /** A Run driven as `drive` says, with Task A completed after one attempt on session `wA`, and Task B built on it. Its
   *  Job's folder is the test's own, so the next attempt has a folder to work in. With no driver named, Astera drives
   *  the Run (autoDispatch), so someone places the next attempt. */
  const seeded = (drive: { coordinator?: string; external?: string } = {}, a: Partial<Task> = {}): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'jV', objective: 'o', cwd: dir, createdAt: NOW, ...(drive.coordinator || drive.external ? {} : { autoDispatch: true }) }],
    runs: [
      {
        id: 'rV',
        jobId: 'jV',
        ordinal: 1,
        createdAt: NOW,
        ...(drive.coordinator ? { coordinatorSessionId: drive.coordinator } : {}),
        ...(drive.external ? { externalCoordinatorSessionId: drive.external } : {})
      },
      { id: 'rOther', jobId: 'jV', ordinal: 2, createdAt: NOW }
    ],
    tasks: [
      { id: 'tA', runId: 'rV', title: 'A', spec: 'do A', deps: [], accountIds: ['acc1'], status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW, checks: [{ configId: 'c1', name: 'Tests', status: 'passed', exitCode: 0 }], ...a },
      { id: 'tB', runId: 'rV', title: 'B', spec: 'do B', deps: ['tA'], accountIds: ['acc1'], status: 'ready', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
    ],
    dispatches: [
      { id: 'dA1', taskId: 'tA', provider: 'codex', accountId: 'acc1', sessionId: 'wA', cwd: 'D:/p', specPath: 'x', startedAt: NOW, workerState: 'stopped', retained: false, outcome: 'succeeded', endedAt: NOW, report: 'I did A.' }
    ]
  })
  const setup = (initial: OrchState) => {
    const deps = makeDeps(initial)
    const as = (caller: Caller, args: Record<string, unknown>, cmd = 'tasks-revise') => handleCommand(deps, caller, cmd, args)
    return { deps, as, task: (id = 'tA') => deps.getState().tasks.find((t) => t.id === id)! }
  }
  const body = (r: { body: unknown }) => r.body as { task: Task; revision: number; deduplicated?: boolean }

  it('a person sends a completed Task back: 200 with the Task on revision 2, ready, its round cleared and B pending again', async () => {
    const { as, task } = setup(seeded())
    const r = await as(person, { task: 'tA', instruction: 'Rename the flag to --verbose.' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(body(r).revision).toBe(2)
    expect(body(r).task).toMatchObject({ id: 'tA', status: 'ready', revision: 2, revisionRequests: [{ revision: 2, instruction: 'Rename the flag to --verbose.', by: 'person', at: NOW }] })
    expect(task()).not.toHaveProperty('checks')
    expect(task('tB').status).toBe('pending')
    // The public shape is tasks list's
    const shaped = publicFor('tasks-revise', r.body) as { task: Record<string, unknown>; revision: number }
    expect(shaped.revision).toBe(2)
    expect(shaped.task.id).toBe('tA')
  })

  it('a worker is refused, and an agent that does not coordinate the Run; its coordinator, its driver from outside, a person and the app may', async () => {
    const s = seeded({ coordinator: 'coordV' })
    const args = { task: 'tA', instruction: 'x' }
    const { as, task } = setup(s)
    expect(await as({ sessionId: 'wA', role: 'cli' }, args)).toEqual({ status: 403, body: { error: 'worker sessions cannot call tasks-revise' } })
    expect(await as({ sessionId: 'stranger', role: 'cli' }, args)).toEqual({ status: 403, body: { error: 'run rV is not a Run this session coordinates' } })
    // An MCP client that passed no session coordinates nothing
    expect((await as({ sessionId: '', role: 'mcp' }, args)).status).toBe(403)
    expect(task().revision).toBeUndefined()
    const byCoordinator = await as({ sessionId: 'coordV', role: 'mcp' }, args)
    expect(byCoordinator.status, JSON.stringify(byCoordinator.body)).toBe(200)
    expect(task().revisionRequests?.[0].by).toBe('coordV')
    const outside = setup(seeded({ external: 'sess-drv' }))
    expect((await outside.as({ sessionId: 'sess-drv', role: 'cli' }, args)).status).toBe(200)
    for (const caller of [person, { sessionId: APP_CALLER }, { sessionId: '', role: 'app' as const }]) {
      const x = setup(seeded())
      expect((await x.as(caller, args)).status, JSON.stringify(caller)).toBe(200)
    }
  })

  it('the same key and instruction answer the revision it made and change nothing, after a reload too; another instruction is 409', async () => {
    const file = path.join(dir, 'orchestration.json')
    const first = new OrchestrationStore(file)
    await first.load()
    await first.save(seeded())
    const over = (store: OrchestrationStore) => Object.assign(makeDeps(), { getState: () => store.get(), setState: (n: OrchState) => store.save(n) })
    const args = { task: 'tA', instruction: 'Do it smaller.', key: 'k-rev' }
    expect((await handleCommand(over(first), person, 'tasks-revise', args)).status).toBe(200)
    // The retry lands after the new attempt began: nothing moves
    await first.save({ ...first.get(), tasks: first.get().tasks.map((t) => (t.id === 'tA' ? { ...t, status: 'dispatched' as const } : t)) })
    const before = JSON.stringify(first.get())
    const again = await handleCommand(over(first), person, 'tasks-revise', args)
    expect(again.status).toBe(200)
    expect(body(again)).toMatchObject({ deduplicated: true, revision: 2, task: { id: 'tA', revision: 2 } })
    expect(JSON.stringify(first.get())).toBe(before)
    const reread = new OrchestrationStore(file)
    await reread.load()
    expect(reread.get().tasks[0].revisionRequests).toEqual([{ revision: 2, instruction: 'Do it smaller.', by: 'person', at: NOW, key: 'k-rev' }])
    expect(body(await handleCommand(over(reread), person, 'tasks-revise', args))).toMatchObject({ deduplicated: true, revision: 2 })
    expect(await handleCommand(over(reread), person, 'tasks-revise', { ...args, instruction: 'Something else.' })).toEqual({
      status: 409,
      body: { error: 'the key k-rev was used for a different revision of this Task' }
    })
    // The key stays on the Host: no publish carries it
    expect(JSON.stringify(publicFor('tasks-revise', again.body))).not.toContain('k-rev')
    expect(JSON.stringify(publicFor('tasks-list', reread.get().tasks))).not.toContain('k-rev')
  })

  it('refuses while a Task built on it has started, and the sixth revision', async () => {
    const started = setup({ ...seeded(), tasks: seeded().tasks.map((t) => (t.id === 'tB' ? { ...t, status: 'dispatched' as const } : t)) })
    expect(await started.as(person, { task: 'tA', instruction: 'x' })).toEqual({ status: 409, body: { error: 'task tB (B) already started on its result', reason: 'built-on' } })
    const five = Array.from({ length: 5 }, (_, i) => ({ revision: i + 2, instruction: `change ${i + 2}`, by: 'person', at: NOW }))
    const capped = setup(seeded({}, { revision: 6, revisionRequests: five }))
    expect(await capped.as(person, { task: 'tA', instruction: 'once more' })).toEqual({ status: 409, body: { error: 'this Task has had 5 revisions', reason: 'no-more' } })
  })

  // Fix round 1, Important 1: a revision nobody would place is refused; the Host's session registry says who runs
  describe('who places the next attempt', () => {
    const session = (id: string, alive: boolean): HostSession => ({ id, kind: 'terminal', title: null, accountId: null, cwd: null, alive, state: 'unknown' })
    const withSessions = (initial: OrchState, sessions: HostSession[] | (() => Promise<HostSession[]>)) => {
      const x = setup(initial)
      const logs: string[] = []
      Object.assign(x.deps, { listSessions: typeof sessions === 'function' ? sessions : async () => sessions, log: (m: string) => logs.push(m) })
      return { ...x, logs }
    }
    const waits = 'task tA would wait for a driver: run rV\'s coordinator is not running; restart it from the Jobs list, or, for a run-create run whose session is gone, run `astera check --run rV` from a live session, then revise'
    /** seeded() driven by the coordinator Astera started on account accC, in slot `coordinator` (none: its exit emptied it). */
    const coordinated = (coordinator?: string): OrchState => {
      const s = seeded(coordinator ? { coordinator } : { external: 'unused' })
      return {
        ...s,
        jobs: s.jobs.map((j) => ({ ...j, coordinatorAccountId: 'accC' })),
        runs: s.runs.map((r) => {
          const { externalCoordinatorSessionId: _no, ...rest } = r
          return rest
        })
      }
    }

    it('refuses a Task its coordinator places once that coordinator ended, and while its stop is pending', async () => {
      const ended = withSessions(coordinated(), [])
      expect(await ended.as(person, { task: 'tA', instruction: 'x' })).toEqual({ status: 409, body: { error: waits, reason: 'nobody' } })
      expect(ended.task().revision).toBeUndefined()
      const exited = withSessions(coordinated('coordV'), [session('coordV', false)])
      expect(await exited.as(person, { task: 'tA', instruction: 'x' })).toEqual({ status: 409, body: { error: waits, reason: 'nobody' } })
      const stopping = coordinated('coordV')
      const pending = withSessions({ ...stopping, runs: stopping.runs.map((r) => (r.id === 'rV' ? { ...r, coordinatorStopPending: NOW } : r)) }, [session('coordV', true)])
      expect(await pending.as(person, { task: 'tA', instruction: 'x' })).toEqual({ status: 409, body: { error: waits, reason: 'nobody' } })
    })

    it('refuses in a run-create Run whose outside session is gone, a failed Task too', async () => {
      const gone = withSessions(seeded({ external: 'sess-drv' }, { status: 'failed' }), [session('sess-drv', false)])
      expect(await gone.as(person, { task: 'tA', instruction: 'x' })).toEqual({ status: 409, body: { error: waits, reason: 'nobody' } })
    })

    it('takes it while the coordinator runs, for a delegated Task whatever the driver, and in a Run Astera drives', async () => {
      const alive = withSessions(coordinated('coordV'), [session('coordV', true)])
      expect((await alive.as(person, { task: 'tA', instruction: 'x' })).status).toBe(200)
      // Its coordinator asks itself
      const own = withSessions(coordinated('coordV'), [session('coordV', true)])
      expect((await own.as({ sessionId: 'coordV', role: 'mcp' }, { task: 'tA', instruction: 'x' })).status).toBe(200)
      const delegated = withSessions(coordinated(), [])
      await delegated.deps.setState({ ...delegated.deps.getState(), tasks: delegated.deps.getState().tasks.map((t) => (t.id === 'tA' ? { ...t, hostPlaced: true as const } : t)) })
      expect((await delegated.as(person, { task: 'tA', instruction: 'x' })).status).toBe(200)
      expect((await withSessions(seeded(), []).as(person, { task: 'tA', instruction: 'x' })).status).toBe(200)
    })

    // The controller's ruling on the fix round's concern: a Run that never had a driver is the person's
    it('takes a Task of a Run a person made from their own shell, and says its next attempt waits for a hand placement', async () => {
      const own = seeded()
      const handRun: OrchState = { ...own, jobs: own.jobs.map(({ autoDispatch: _no, ...j }) => j) }
      const { as, task } = withSessions(handRun, [])
      const r = await as(person, { task: 'tA', instruction: 'x' })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(r.body).toMatchObject({
        revision: 2,
        placedBy: 'hand',
        note: "nothing places this task's next attempt: start it by hand with worker-start --task tA, as its first was"
      })
      expect(task()).toMatchObject({ status: 'ready', revision: 2 })
      // The SDK's and MCP's shape carries it, and the human answer says it
      expect(publicFor('tasks-revise', r.body)).toMatchObject({ placedBy: 'hand', note: expect.stringContaining('worker-start --task tA') })
      // Where someone else places it, the answer says nothing of a hand
      const auto = await withSessions(seeded(), []).as(person, { task: 'tA', instruction: 'x' })
      expect(auto.body).not.toHaveProperty('placedBy')
      expect(auto.body).not.toHaveProperty('note')
    })

    it('a session list that cannot be read takes nobody to be gone, and says so in the log', async () => {
      const blind = withSessions(coordinated('coordV'), async () => {
        throw new Error('registry down')
      })
      expect((await blind.as(person, { task: 'tA', instruction: 'x' })).status).toBe(200)
      expect(blind.logs.some((m) => m.includes('registry down'))).toBe(true)
    })
  })

  // The controller's rulings round, C3: tasks-repair's folder-gone check, for the folder the next attempt works in
  it('refuses when the folder its next attempt works in is gone', async () => {
    const gone = path.join(dir, 'gone')
    const { as, task } = setup({ ...seeded(), jobs: seeded().jobs.map((j) => ({ ...j, cwd: gone })) })
    expect(await as(person, { task: 'tA', instruction: 'x' })).toEqual({ status: 409, body: { error: `the folder its next attempt works in is gone: ${gone}`, reason: 'folder-gone' } })
    expect(task().revision).toBeUndefined()
  })

  it('answers 404 for an unknown Task and 400 for what it lacks', async () => {
    const { as } = setup(seeded())
    expect(await as(person, { task: 'nope', instruction: 'x' })).toEqual({ status: 404, body: { error: 'unknown task: nope' } })
    for (const args of [{ instruction: 'x' }, { task: 'tA' }, { task: 'tA', instruction: '  ' }, { task: 'tA', instruction: 'x', key: '' }, { task: 'tA', instruction: 'x', key: 'k'.repeat(201) }])
      expect((await as(person, args)).status, JSON.stringify(args)).toBe(400)
  })

  it('a sandboxed session cannot set going a Task outside its sandbox', async () => {
    const { deps, as, task } = setup(seeded({ coordinator: 'boxed' }))
    Object.assign(deps, { sessionSandboxed: (id: string) => id === 'boxed' })
    const r = await as({ sessionId: 'boxed', role: 'cli' }, { task: 'tA', instruction: 'x' })
    expect(r).toEqual({ status: 403, body: { error: 'SANDBOX_UNAVAILABLE: outside-sandbox task tA' } })
    expect(task().revision).toBeUndefined()
  })

  it('the next attempt is revision 2, and its brief has the revision request with the instruction and the last report', async () => {
    const box = { state: seeded() }
    const coordinator = new OrchCoordinator({
      spawnSession: async () => ({ id: 'w2' }),
      writeToSession: () => {},
      isBusy: () => null,
      isAlive: () => true,
      killSession: () => {},
      createWorktree: async (a) => ({ path: path.join(dir, 'wt-' + a.name) }),
      mergeInto: async () => {
        throw new Error('nothing is merged here')
      },
      accountProvider: () => 'codex',
      specsDir,
      log: () => {}
    })
    const deps = Object.assign(makeDeps(), {
      getState: () => box.state,
      setState: async (n: OrchState) => void (box.state = n),
      startWorker: (a: Parameters<OrchServerDeps['startWorker']>[0]) => coordinator.startWorker({ ...a, rollAccountIds: [a.accountId] })
    })
    box.state = { ...box.state, jobs: box.state.jobs.map((j) => ({ ...j, cwd: dir })) }
    expect((await handleCommand(deps, person, 'tasks-revise', { task: 'tA', instruction: 'Rename the flag to --verbose.' })).status).toBe(200)
    const started = await handleCommand(deps, { sessionId: APP_CALLER }, 'worker-start', { taskId: 'tA', agent: 'codex', account: 'acc1', worktree: 'current' })
    expect(started.status, JSON.stringify(started.body)).toBe(200)
    const d = box.state.dispatches.find((x) => x.id === (started.body as { dispatchId: string }).dispatchId)!
    expect(d.revision).toBe(2)
    const brief = await fs.readFile(d.specPath, 'utf8')
    expect(brief).toContain('## Revision request')
    expect(brief).toContain('Rename the flag to --verbose.')
    expect(brief).toContain('> I did A.')
  })

  it('the CLI reads `tasks revise` and its flags', () => {
    expect(parseArgs(['tasks', 'revise', '--task', 'tA', '--instruction', 'x', '--key', 'k'])).toMatchObject({ cmd: 'tasks-revise', args: { task: 'tA', instruction: 'x', key: 'k' } })
    expect(parseArgs(['tasks', 'revise', '--task', 'tA', '--instruction', '-'])).toMatchObject({ cmd: 'tasks-revise', wantsStdin: ['instruction'] })
  })
})

// Universal agents Task 18: a Task names its own reviewer when it is made (the New Task form, `tasks add --reviewer`, MCP
// create_task, SDK tasks.create), checked as `tasks review --reviewer` checks one, and kept as Task.reviewer, which every
// review of the Task reads (exec/review.ts; exec/externalReview.test.ts "a Task's own reviewer" for the automatic one).
describe('task-create --reviewer (universal agents Task 18)', () => {
  type Caller = { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin' }
  const person: Caller = { sessionId: '', role: 'cli' }
  const EXT: ExternalReviewer = { id: 'ext_0a1b2c3d', name: 'My agent', command: '/opt/x', args: ['--acp'] }
  /** A Job Astera places, and its one Run. */
  const planned = (job: Partial<Job> = {}, withRun = true): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'jT', objective: 'o', cwd: 'D:/p', createdAt: NOW, autoDispatch: true, ...job }],
    runs: withRun ? [{ id: 'rT', jobId: 'jT', ordinal: 1, createdAt: NOW }] : []
  })
  const HERMES: ExternalReviewer = { id: 'ext_0e0e0e0e', name: 'Hermes Agent', command: 'C:/h/bin/hermes.exe', args: ['acp'], preset: 'hermes' }
  const setup = (initial: OrchState) => {
    const agents = createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: async () => [EXT, HERMES],
      platform: 'win32',
      env: () => ({}),
      spawn: () => {
        throw new Error('nothing may be started')
      },
      clientVersion: 'test',
      launch: OPEN_GATE,
      trusted: async (all) => new Set(all.map((r) => r.id))
    })
    const read = vi.spyOn(agents, 'command')
    const deps = Object.assign(makeDeps(initial), {
      agents,
      listAccounts: () => [{ id: 'c1', label: 'c1', provider: 'claude' }, { id: 'x1', label: 'x1', provider: 'codex' }]
    })
    const as = (caller: Caller, args: Record<string, unknown>, cmd = 'task-create') => handleCommand(deps, caller, cmd, args)
    return { deps, as, read, tasks: () => deps.getState().tasks }
  }

  it('an eligible external agent is kept as the Task’s reviewer', async () => {
    const x = setup(planned())
    const r = await x.as(person, { runId: 'rT', spec: 's', account: 'x1', review: true, reviewer: EXT.id })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ runId: 'rT', accountIds: ['x1'], reviewRequested: true, reviewer: { agentId: EXT.id } })
    expect(x.tasks()[0].reviewer).toEqual({ agentId: EXT.id })
  })

  it('an eligible account is kept as that one account, and `tasks add --reviewer` sends it the same way', async () => {
    const x = setup(planned())
    const r = await x.as(person, { runId: 'rT', spec: 's', externalAgent: EXT.id, reviewer: 'c1' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect((r.body as Task).reviewer).toEqual({ accountIds: ['c1'] })
    const added = await x.as(person, { run: 'rT', spec: 's2', account: 'c1', reviewer: 'x1' }, 'tasks-add')
    expect(added.status, JSON.stringify(added.body)).toBe(200)
    expect(x.tasks().find((t) => t.spec === 's2')?.reviewer).toEqual({ accountIds: ['x1'] })
  })

  it('without a reviewer the Task is made as before: no reviewer, and the agents are not asked', async () => {
    const x = setup(planned())
    const r = await x.as(person, { runId: 'rT', spec: 's', account: 'x1', review: true })
    expect(r.status).toBe(200)
    expect(Object.keys(r.body as Task)).not.toContain('reviewer')
    expect(x.read).not.toHaveBeenCalled()
    // A process with no agents at all (the app's own copy of the command layer) makes it as it always did
    const bare = makeDeps(planned())
    Object.assign(bare, { listAccounts: () => [{ id: 'x1', label: 'x1', provider: 'codex' }] })
    expect((await handleCommand(bare, person, 'task-create', { runId: 'rT', spec: 's', account: 'x1' })).status).toBe(200)
  })

  it('an agent that may not review here is 400 with its reason, and nothing is made', async () => {
    const x = setup(planned({ sandboxed: true }))
    const r = await x.as(person, { runId: 'rT', spec: 's', account: 'x1', reviewer: EXT.id })
    expect(r).toEqual({
      status: 400,
      body: { error: `${EXT.id} cannot be the reviewer here: this Job runs in a sandbox, and an external agent cannot be sandboxed` }
    })
    expect(x.tasks()).toEqual([])
  })

  // Hermes (spec 2026-12-19, the person's decision): it is no reviewer, whoever names it, and it still works a Task
  it('Hermes is refused as a reviewer with its reason, and may still be the worker', async () => {
    const x = setup(planned())
    const r = await x.as(person, { runId: 'rT', spec: 's', account: 'x1', reviewer: HERMES.id })
    expect(r).toEqual({ status: 400, body: { error: `${HERMES.id} cannot be the reviewer here: Hermes asks before no ordinary shell command, so a review cannot be held to reading` } })
    expect(x.tasks()).toEqual([])
    const worked = await x.as(person, { runId: 'rT', spec: 's', externalAgent: HERMES.id, reviewer: 'c1' })
    expect(worked.status, JSON.stringify(worked.body)).toBe(200)
  })

  it('an id nothing has is 404, and one that is not one account or one ext_ id is 400, as tasks review answers', async () => {
    const x = setup(planned())
    expect(await x.as(person, { runId: 'rT', spec: 's', account: 'x1', reviewer: 'nope' })).toEqual({ status: 404, body: { error: 'unknown agent: nope' } })
    expect(await x.as(person, { runId: 'rT', spec: 's', account: 'x1', reviewer: 'ext_99999999' })).toEqual({
      status: 404,
      body: { error: 'unknown agent: ext_99999999' }
    })
    const shape = '--reviewer must be one account id or one external agent id (ext_ and 8 hex, from Settings, Agents)'
    for (const reviewer of ['x1,c1', 'ext_nothex!'])
      expect(await x.as(person, { runId: 'rT', spec: 's', account: 'x1', reviewer }), reviewer).toEqual({ status: 400, body: { error: shape } })
    expect((await x.as(person, { runId: 'rT', spec: 's', account: 'x1', reviewer: '' })).status).toBe(400)
    // The same words `tasks review` gives
    const reviewed = await x.as(person, { task: 'tNope', reviewer: 'x1,c1' }, 'tasks-review')
    expect(reviewed).toEqual({ status: 400, body: { error: shape } })
    expect(x.tasks()).toEqual([])
  })

  it('a sandboxed session’s Task takes no external reviewer, since its work runs in the sandbox', async () => {
    const x = setup(planned())
    Object.assign(x.deps, { sessionSandboxed: (id: string) => id === 'boxed' })
    const r = await x.as({ sessionId: 'boxed', role: 'cli' }, { runId: 'rT', spec: 's', account: 'x1', reviewer: EXT.id })
    expect(r).toEqual({
      status: 400,
      body: { error: `${EXT.id} cannot be the reviewer here: this task's work runs in a sandbox, and an external agent cannot be sandboxed` }
    })
    const byAccount = await x.as({ sessionId: 'boxed', role: 'cli' }, { runId: 'rT', spec: 's', account: 'x1', reviewer: 'c1' })
    expect(byAccount.status, JSON.stringify(byAccount.body)).toBe(200)
    expect(byAccount.body).toMatchObject({ sandboxed: true, reviewer: { accountIds: ['c1'] } })
  })

  // The Runs started from it copy it (state.test.ts, startJobRun)
  it('a Job’s planned Task keeps its reviewer, checked by its Job’s sandbox before any Run', async () => {
    const x = setup(planned({}, false))
    const r = await x.as(person, { runId: 'jT', spec: 's', account: 'x1', review: true, reviewer: EXT.id })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ jobId: 'jT', reviewer: { agentId: EXT.id } })

    const boxed = setup(planned({ sandboxed: true }, false))
    expect((await boxed.as(person, { runId: 'jT', spec: 's', account: 'x1', reviewer: EXT.id })).status).toBe(400)
  })

  it('agents-eligible answers a Job not run yet by its own sandbox, so the New Task form can list its reviewers', async () => {
    type Row = { ref: string; role: string; eligible: boolean; reason?: string }
    const free = setup(planned({}, false))
    const r = await free.as(person, { run: 'jT', role: 'reviewer' }, 'agents-eligible')
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect((r.body as Row[]).find((e) => e.ref === EXT.id)).toMatchObject({ role: 'reviewer', eligible: true })
    const boxed = setup(planned({ sandboxed: true }, false))
    const b = await boxed.as(person, { run: 'jT', role: 'reviewer' }, 'agents-eligible')
    expect((b.body as Row[]).find((e) => e.ref === EXT.id)).toMatchObject({ eligible: false, reason: expect.stringMatching(/sandbox/) })
    // An id that is neither a Run nor a Job is still 404
    expect((await free.as(person, { run: 'jNope' }, 'agents-eligible')).status).toBe(404)
  })
})

// Universal agents Task 13: `tasks review` (the plan's task-review) puts a Task's current revision before a reviewer the
// caller chose, one `agents eligible --role reviewer` lists as eligible, and keeps it as the Task's reviewer.
describe('tasks-review (task-review)', () => {
  type Caller = { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin' }
  const person: Caller = { sessionId: '', role: 'cli' }
  const EXT_A: ExternalReviewer = { id: 'ext_0000000a', name: 'Agent A', command: '/opt/a', args: ['--acp'] }
  const EXT_B: ExternalReviewer = { id: 'ext_0000000b', name: 'Agent B', command: '/opt/b', args: ['--acp'] }
  const agentsFor = () =>
    createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: async () => [EXT_A, EXT_B],
      platform: 'win32',
      env: () => ({}),
      spawn: () => {
        throw new Error('nothing may be started')
      },
      clientVersion: 'test',
      launch: OPEN_GATE,
      trusted: async (all) => new Set(all.map((r) => r.id))
    })
  /** A Run Astera drives (or `drive` says who does), with Task A completed after one attempt by external agent A, its
   *  recorded head h1, and Task B built on it, ready. Its folder is the test's own. */
  const seeded = (drive: { coordinator?: string } = {}, a: Partial<Task> = {}, job: Partial<Job> = {}): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'jR', objective: 'o', cwd: dir, createdAt: NOW, ...(drive.coordinator ? { coordinatorAccountId: 'c1' } : { autoDispatch: true }), ...job }],
    runs: [{ id: 'rR', jobId: 'jR', ordinal: 1, createdAt: NOW, ...(drive.coordinator ? { coordinatorSessionId: drive.coordinator } : {}) }],
    tasks: [
      { id: 'tA', runId: 'rR', title: 'A', spec: 'do A', deps: [], externalAgentId: EXT_A.id, status: 'completed', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW, ...a },
      { id: 'tB', runId: 'rR', title: 'B', spec: 'do B', deps: ['tA'], accountIds: ['x1'], status: 'ready', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
    ],
    dispatches: [
      {
        id: 'dA1', taskId: 'tA', provider: 'claude', accountId: '', sessionId: 'acp:0a0a0a0a', externalAgent: { id: EXT_A.id, name: EXT_A.name }, cwd: dir, specPath: 'x',
        startedAt: NOW, workerState: 'stopped', retained: false, outcome: 'succeeded', endedAt: NOW, report: 'I did A.', git: { base: 'b0', head: 'h1' }
      }
    ]
  })
  const setup = (initial: OrchState) => {
    const started: string[] = []
    const deps = Object.assign(makeDeps(initial), {
      agents: agentsFor(),
      listAccounts: () => [{ id: 'c1', label: 'c1', provider: 'claude' }, { id: 'x1', label: 'x1', provider: 'codex' }],
      startReview: (a: { taskId: string }) => void started.push(a.taskId)
    })
    const as = (caller: Caller, args: Record<string, unknown>, cmd = 'tasks-review') => handleCommand(deps, caller, cmd, args)
    return { deps, as, started, task: (id = 'tA') => deps.getState().tasks.find((t) => t.id === id)! }
  }
  type Answer = { task: Task; review: { dispatchId?: string; reviewer: string; independence: { sameAgent: boolean; sameProvider: boolean; label: string; model: string }; queued?: true } }
  const body = (r: { body: unknown }) => r.body as Answer

  // Headless runtime design §6: a paired machine reads what a Task came to, but not how the Runtime starts its agents
  it('a controller’s tasks result hides an external agent’s command line, and a local one keeps it', async () => {
    const x = setup(seeded())
    const controller = { sessionId: '', role: 'controller' as const, principal: { clientId: 'cli_ab12', name: 'laptop', permission: 'read-only', kind: 'person' } }
    const remote = await handleCommand(x.deps, controller as never, 'tasks-result', { task: 'tA' })
    expect(remote.status, JSON.stringify(remote.body)).toBe(200)
    // Final review: what is shown is chosen, not what is hidden, and the type's command and args read empty, as for a
    // registration this Runtime no longer has (collabResult.ts)
    expect((remote.body as { instance: unknown }).instance).toEqual({ kind: 'external', id: EXT_A.id, name: EXT_A.name, command: '', args: [] })
    const local = await x.as(person, { task: 'tA' }, 'tasks-result')
    expect((local.body as { instance: unknown }).instance).toMatchObject({ kind: 'external', id: EXT_A.id, command: '/opt/a', args: ['--acp'] })
  })

  it('a Task done by ext_a reviewed by a Codex account: the Task goes to reviewing and its review Dispatch opens on that account', async () => {
    const x = setup(seeded())
    // The Host's review start, the one every automatic review takes
    let reviewing: Promise<void> = Promise.resolve()
    const startWorker = vi.fn(async (a: { runCwd: string }) => ({ sessionId: 's-review', cwd: a.runCwd, specPath: path.join(specsDir, 'r.md') }))
    const starter = createReviewStarter({
      getState: () => x.deps.getState(),
      setState: (n) => x.deps.setState(n),
      now: () => NOW,
      lang: () => 'en',
      log: () => {},
      accounts: () => [
        { id: 'c1', label: 'c1', configDir: '/cfg/c1', color: '#000', createdAt: NOW, provider: 'claude' },
        { id: 'x1', label: 'x1', configDir: '/cfg/x1', color: '#000', createdAt: NOW, provider: 'codex' }
      ],
      loginStatus: async () => true,
      assertAllowedPath: async (p) => p,
      startWorker: startWorker as unknown as OrchServerDeps['startWorker'],
      specsDir
    })
    Object.assign(x.deps, { startReview: (a: { taskId: string }) => void (reviewing = starter(a)) })
    const r = await x.as(person, { task: 'tA', reviewer: 'x1' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(body(r).review).toEqual({ reviewer: 'x1', independence: { sameAgent: false, sameProvider: false, label: 'cross-agent', model: 'model-unknown' } })
    expect(body(r).task).toMatchObject({ id: 'tA', status: 'reviewing', reviewer: { accountIds: ['x1'] }, reviewRequested: true })
    // Nothing is placed on a result under review
    expect(x.task('tB').status).toBe('pending')
    await reviewing
    const review = x.deps.getState().dispatches.find((d) => d.review)!
    expect(review).toMatchObject({ taskId: 'tA', provider: 'codex', accountId: 'x1', reviewHead: 'h1', independence: 'cross-agent' })
    expect(startWorker).toHaveBeenCalledTimes(1)
    // tasks-result shows the label beside the review
    const result = await x.as(person, { task: 'tA' }, 'tasks-result')
    expect((result.body as { observed: { review?: unknown } }).observed.review).toMatchObject({ reviewer: 'x1', independence: 'cross-agent', sameAgent: false })
  })

  it('a Task reviewed by ext_b keeps it as its reviewer and its review is started', async () => {
    const x = setup(seeded())
    const r = await x.as(person, { task: 'tA', reviewer: EXT_B.id })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(body(r).review).toEqual({ reviewer: EXT_B.id, independence: { sameAgent: false, sameProvider: false, label: 'cross-agent', model: 'model-unknown' } })
    expect(x.task().reviewer).toEqual({ agentId: EXT_B.id })
    expect(x.started).toEqual(['tA'])
  })

  it('--require-independent refuses the implementer’s own agent with 409 and changes nothing; without it the label says so', async () => {
    const x = setup(seeded())
    const before = JSON.stringify(x.deps.getState())
    expect(await x.as(person, { task: 'tA', reviewer: EXT_A.id, requireIndependent: true })).toEqual({
      status: 409,
      body: { error: 'the reviewer is the same agent that did the work' }
    })
    expect(JSON.stringify(x.deps.getState())).toBe(before)
    expect(x.started).toEqual([])
    const same = await x.as(person, { task: 'tA', reviewer: EXT_A.id })
    expect(same.status).toBe(200)
    expect(body(same).review.independence).toEqual({ sameAgent: true, sameProvider: true, label: 'same-agent-separate-session', model: 'model-unknown' })
  })

  it('a review of revision 1 after revision 2 exists is 409 superseded; a revision above the Task’s is 400', async () => {
    const s = seeded({}, { revision: 2, revisionRequests: [{ revision: 2, instruction: 'smaller', by: 'person', at: NOW }] })
    const second = { ...s.dispatches[0], id: 'dA2', revision: 2, git: { base: 'b0', head: 'h2' } }
    const x = setup({ ...s, dispatches: [...s.dispatches, second] })
    expect(await x.as(person, { task: 'tA', reviewer: 'x1', revision: '1' })).toEqual({ status: 409, body: { error: 'revision 1 is superseded' } })
    expect((await x.as(person, { task: 'tA', reviewer: 'x1', revision: 3 })).status).toBe(400)
    expect((await x.as(person, { task: 'tA', reviewer: 'x1', revision: 'x' })).status).toBe(400)
    expect(x.task().status).toBe('completed')
    expect((await x.as(person, { task: 'tA', reviewer: 'x1', revision: 2 })).status).toBe(200)
  })

  it('a Task whose review is still to come keeps the reviewer for it: 200 queued, and nothing is started', async () => {
    const x = setup(seeded({}, { status: 'validating' }))
    const r = await x.as(person, { task: 'tA', reviewer: 'x1' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(body(r).review).toEqual({ reviewer: 'x1', independence: { sameAgent: false, sameProvider: false, label: 'cross-agent', model: 'model-unknown' }, queued: true })
    expect(x.task()).toMatchObject({ status: 'validating', reviewer: { accountIds: ['x1'] }, reviewRequested: true })
    expect(x.started).toEqual([])
    // Reviewing, with no review Dispatch yet: queued too
    const waiting = setup(seeded({}, { status: 'reviewing', reviewRequested: true }))
    expect(body(await waiting.as(person, { task: 'tA', reviewer: EXT_B.id })).review.queued).toBe(true)
    expect(waiting.task().reviewer).toEqual({ agentId: EXT_B.id })
  })

  it('refuses a review already running, and every other status', async () => {
    const s = seeded({}, { status: 'reviewing', reviewRequested: true })
    const open = { ...s.dispatches[0], id: 'dR', review: true, provider: 'codex' as const, accountId: 'x1', sessionId: 's-r', outcome: undefined, endedAt: undefined, workerState: 'ready' as const }
    const running = setup({ ...s, dispatches: [...s.dispatches, open] })
    expect(await running.as(person, { task: 'tA', reviewer: 'x1' })).toEqual({
      status: 409,
      body: { error: 'a review of task tA is running now (dispatch dR); ask again once it has given its verdict' }
    })
    for (const status of ['ready', 'pending', 'dispatched', 'failed', 'blocked'] as const) {
      const x = setup(seeded({}, { status }))
      const r = await x.as(person, { task: 'tA', reviewer: 'x1' })
      expect(r, status).toEqual({
        status: 409,
        body: { error: `task tA is ${status}; only a completed Task, one whose review is still to come, or one blocked because its chosen reviewer could not start takes a review` }
      })
    }
  })

  it('only while nothing has moved on from it: refuses a started dependent, a merged Run, a paused Run and a gone folder', async () => {
    const started = setup({ ...seeded(), tasks: seeded().tasks.map((t) => (t.id === 'tB' ? { ...t, status: 'dispatched' as const } : t)) })
    expect(await started.as(person, { task: 'tA', reviewer: 'x1' })).toEqual({ status: 409, body: { error: 'task tB (B) already started on its result' } })
    const merged = setup({ ...seeded(), runs: seeded().runs.map((r) => ({ ...r, mergedAt: NOW })) })
    expect(await merged.as(person, { task: 'tA', reviewer: 'x1' })).toEqual({
      status: 409,
      body: { error: `run rR was merged into its project folder at ${NOW}: its work has moved on, so a completed Task of it is not reviewed again` }
    })
    const paused = setup({ ...seeded(), runs: seeded().runs.map((r) => ({ ...r, paused: true })) })
    expect((await paused.as(person, { task: 'tA', reviewer: 'x1' })).status).toBe(409)
    const gone = path.join(dir, 'gone')
    const moved = setup({ ...seeded(), dispatches: seeded().dispatches.map((d) => ({ ...d, cwd: gone })) })
    expect(await moved.as(person, { task: 'tA', reviewer: 'x1' })).toEqual({ status: 409, body: { error: `the folder its work was done in is gone: ${gone}` } })
    const checking = setup({ ...seeded(), tasks: seeded().tasks.map((t) => (t.id === 'tA' ? { ...t, recheck: { at: NOW } } : t)) })
    expect(await checking.as(person, { task: 'tA', reviewer: 'x1' })).toEqual({
      status: 409,
      body: { error: 'the checks of task tA are running again: it can be reviewed again once they end' }
    })
    for (const x of [started, merged, paused, moved, checking]) {
      expect(x.task().status).toBe('completed')
      expect(x.started).toEqual([])
    }
  })

  it('a worker is refused, and an agent that does not coordinate the Run; its coordinator, a person and the app may', async () => {
    const s = seeded({ coordinator: 'coordR' })
    const args = { task: 'tA', reviewer: 'x1' }
    const x = setup({ ...s, dispatches: [...s.dispatches, { ...s.dispatches[0], id: 'dB1', taskId: 'tB', sessionId: 'wB', outcome: undefined, endedAt: undefined, workerState: 'ready' as const }] })
    expect(await x.as({ sessionId: 'wB', role: 'cli' }, args)).toEqual({ status: 403, body: { error: 'worker sessions cannot call tasks-review' } })
    expect(await x.as({ sessionId: 'stranger', role: 'cli' }, args)).toEqual({ status: 403, body: { error: 'run rR is not a Run this session coordinates' } })
    expect((await x.as({ sessionId: '', role: 'mcp' }, args)).status).toBe(403)
    const own = setup(seeded({ coordinator: 'coordR' }))
    expect((await own.as({ sessionId: 'coordR', role: 'mcp' }, args)).status).toBe(200)
    for (const caller of [person, { sessionId: APP_CALLER }, { sessionId: '', role: 'app' as const }]) expect((await setup(seeded()).as(caller, args)).status, JSON.stringify(caller)).toBe(200)
  })

  it('the reviewer must be eligible: an unknown one is 404, an external one in a sandboxed Job 400 with its reason', async () => {
    const x = setup(seeded())
    expect(await x.as(person, { task: 'tA', reviewer: 'ext_0000000f' })).toEqual({ status: 404, body: { error: 'unknown agent: ext_0000000f' } })
    const boxed = setup(seeded({}, {}, { sandboxed: true }))
    expect(await boxed.as(person, { task: 'tA', reviewer: EXT_B.id })).toEqual({
      status: 400,
      body: { error: `${EXT_B.id} cannot be the reviewer here: this Job runs in a sandbox, and an external agent cannot be sandboxed` }
    })
    for (const args of [{ task: 'tA' }, { reviewer: 'x1' }, { task: 'tA', reviewer: 'ext_zz' }, { task: 'tA', reviewer: 'x1,c1' }])
      expect((await x.as(person, args)).status, JSON.stringify(args)).toBe(400)
    expect(await x.as(person, { task: 'nope', reviewer: 'x1' })).toEqual({ status: 404, body: { error: 'unknown task: nope' } })
    expect(x.task().status).toBe('completed')
  })

  // Fix round 1, minor 2: a Task blocked because its chosen reviewer could not start is pointed at another, not left there
  it('a Task blocked because its chosen reviewer could not start takes another: its question is closed and the review starts', async () => {
    const s = seeded({}, { status: 'blocked', reviewer: { agentId: EXT_B.id }, reviewRequested: true })
    const gate = { id: 'gat_r', runId: 'rR', taskId: 'tA', question: 'the chosen reviewer ext_0000000b is not registered any more', status: 'open' as const, createdAt: NOW, chosenReviewer: EXT_B.id }
    const x = setup({ ...s, gates: [gate] })
    const r = await x.as(person, { task: 'tA', reviewer: 'x1' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(body(r).review).toEqual({ reviewer: 'x1', independence: { sameAgent: false, sameProvider: false, label: 'cross-agent', model: 'model-unknown' } })
    expect(x.task()).toMatchObject({ status: 'reviewing', reviewer: { accountIds: ['x1'] } })
    expect(x.deps.getState().gates[0]).toMatchObject({ status: 'resolved', resolvedAt: NOW })
    expect(x.deps.getState().gates[0].resolution).toContain('superseded')
    expect(x.started).toEqual(['tA'])
    // Blocked for anything else stays a 409, and so does a question about a reviewer it was not chosen for
    const other = setup({ ...s, gates: [{ ...gate, chosenReviewer: undefined, question: 'pick one' }] })
    expect((await other.as(person, { task: 'tA', reviewer: 'x1' })).status).toBe(409)
    expect(other.task().status).toBe('blocked')
    expect(other.deps.getState().gates[0].status).toBe('open')
  })

  // Fix round 1, minor 3: nothing places the repair a verdict asks for in a Run a person drives from their own shell
  it('in a Run nobody places, the answer says the verdict’s next attempt is started by hand', async () => {
    const x = setup(seeded({}, {}, { autoDispatch: undefined }))
    const r = await x.as(person, { task: 'tA', reviewer: 'x1' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ placedBy: 'hand' })
    expect((r.body as { note: string }).note).toContain('worker-start --task tA')
    // A Run Astera places says nothing of it
    const placed = await setup(seeded()).as(person, { task: 'tA', reviewer: 'x1' })
    expect(placed.body).not.toHaveProperty('placedBy')
    // The public shape keeps both
    expect(publicFor('tasks-review', r.body)).toMatchObject({ placedBy: 'hand', note: (r.body as { note: string }).note })
  })

  it('a process that runs no reviews refuses', async () => {
    const x = setup(seeded())
    delete (x.deps as Partial<OrchServerDeps>).startReview
    expect(await x.as(person, { task: 'tA', reviewer: 'x1' })).toEqual({ status: 409, body: { error: 'reviews are run by the Astera Host, and this caller is not one' } })
  })

  it('the CLI reads `tasks review` and its flags, and the public shape is tasks list’s Task with the review', async () => {
    expect(parseArgs(['tasks', 'review', '--task', 'tA', '--reviewer', 'x1', '--revision', '2', '--require-independent'])).toMatchObject({
      cmd: 'tasks-review',
      args: { task: 'tA', reviewer: 'x1', revision: '2', requireIndependent: true }
    })
    const r = await setup(seeded({}, { hostPlaced: true, delegation: { by: 'person', key: 'k-secret', at: NOW } })).as(person, { task: 'tA', reviewer: 'x1' })
    const shaped = publicFor('tasks-review', r.body) as { task: Record<string, unknown>; review: Record<string, unknown> }
    expect(shaped.task.id).toBe('tA')
    expect(shaped.review).toEqual(body(r).review)
    // The Task is shaped as tasks list shapes one: what stays on the Host does not leave it
    expect(shaped.task).not.toHaveProperty('hostPlaced')
    expect(JSON.stringify(shaped)).not.toContain('k-secret')
  })

  // Model profiles design 3.11: the answer says whether the reviewer runs a different model than the work, from the work's
  // recorded binding and the reviewer's model: an account's provider, or the model profile the review will run on
  it('says whether the reviewer runs a different model: from the work’s binding, an account’s provider, and the profile it keeps', async () => {
    const OLLAMA = { profileId: 'mp_cccccccccccc', revision: 1, name: 'W', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434', runtimeId: 'local', billingKind: 'local' as const, authKind: 'local-no-auth' as const }
    const onModel = (s: OrchState): OrchState => ({ ...s, dispatches: s.dispatches.map((d) => (d.id === 'dA1' ? { ...d, modelBinding: OLLAMA } : d)) })
    const profile = (id: string, modelId: string) => ({ id, modelProviderId: 'ollama', modelId })
    const withProfiles = (x: ReturnType<typeof setup>, profiles: Array<{ id: string; modelProviderId: string; modelId: string }>) =>
      Object.assign(x.deps, { modelProfiles: { read: async () => ({ version: 1, profiles, allowedEndpoints: [] }), check: async () => ({ ok: true }) } })
    // An account reviewer: openai against ollama
    const byAccount = setup(onModel(seeded()))
    expect(body(await byAccount.as(person, { task: 'tA', reviewer: 'x1' })).review.independence.model).toBe('different-model')
    // An external reviewer on the profile the Task keeps for it: the same model, then another
    const same = setup(onModel(seeded({}, { reviewer: { agentId: EXT_B.id, modelProfileId: 'mp_aaaaaaaaaaaa' } })))
    withProfiles(same, [profile('mp_aaaaaaaaaaaa', 'gpt-oss:20b')])
    expect(body(await same.as(person, { task: 'tA', reviewer: EXT_B.id })).review.independence.model).toBe('same-model')
    const other = setup(onModel(seeded({}, { reviewer: { agentId: EXT_B.id, modelProfileId: 'mp_aaaaaaaaaaaa' } })))
    withProfiles(other, [profile('mp_aaaaaaaaaaaa', 'qwen3:4b')])
    expect(body(await other.as(person, { task: 'tA', reviewer: EXT_B.id })).review.independence.model).toBe('different-model')
    // An external reviewer on no profile, or one the store does not have: its model is unknown
    const none = setup(onModel(seeded()))
    withProfiles(none, [profile('mp_aaaaaaaaaaaa', 'qwen3:4b')])
    expect(body(await none.as(person, { task: 'tA', reviewer: EXT_B.id })).review.independence.model).toBe('model-unknown')
    const gone = setup(onModel(seeded({}, { reviewer: { agentId: EXT_B.id, modelProfileId: 'mp_aaaaaaaaaaaa' } })))
    withProfiles(gone, [])
    expect(body(await gone.as(person, { task: 'tA', reviewer: EXT_B.id })).review.independence.model).toBe('model-unknown')
    // Fix round 1, ruling 6: an archived profile starts no review, so its model is unknown too
    const archived = setup(onModel(seeded({}, { reviewer: { agentId: EXT_B.id, modelProfileId: 'mp_aaaaaaaaaaaa' } })))
    withProfiles(archived, [{ ...profile('mp_aaaaaaaaaaaa', 'qwen3:4b'), status: 'archived' } as never])
    expect(body(await archived.as(person, { task: 'tA', reviewer: EXT_B.id })).review.independence.model).toBe('model-unknown')
  })

  // Fix round 1, ruling 6: when the Task or Settings requires a different model and the reviewer's is not known to differ,
  // the answer says the review will be refused when it starts; nothing else of the answer changes
  it('says the review will be refused when a different model is required and the reviewer’s is not known to differ', async () => {
    type WithRefusal = { review: { modelRefusal?: string; independence: { model: string } } }
    const settings = (x: ReturnType<typeof setup>, on: boolean) =>
      Object.assign(x.deps, { reviewerSettings: async () => ({ reviewers: [], reviewBy: null, ...(on ? { reviewRequireDifferentModel: true } : {}) }) })
    // The Task asks: ext_B on no profile has an unknown model
    const byTask = setup(seeded({}, { requireDifferentModel: true }))
    const r = await byTask.as(person, { task: 'tA', reviewer: EXT_B.id })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect((r.body as WithRefusal).review.modelRefusal).toContain(DIFFERENT_MODEL_REFUSAL)
    expect(byTask.task().status).toBe('reviewing')
    expect(humanFor('tasks-review', r.body as Record<string, unknown>)).toContain('the review will be refused when it starts')
    expect((publicFor('tasks-review', r.body) as WithRefusal).review.modelRefusal).toBe((r.body as WithRefusal).review.modelRefusal)
    // Settings ask: the same
    const bySettings = setup(seeded())
    settings(bySettings, true)
    expect((body(await bySettings.as(person, { task: 'tA', reviewer: EXT_B.id })) as unknown as WithRefusal).review.modelRefusal).toContain(DIFFERENT_MODEL_REFUSAL)
    // Neither asks, or the models are known to differ: nothing is said
    const neither = setup(seeded())
    settings(neither, false)
    expect(body(await neither.as(person, { task: 'tA', reviewer: EXT_B.id })).review).not.toHaveProperty('modelRefusal')
    const OLLAMA = { profileId: 'mp_cccccccccccc', revision: 1, name: 'W', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434', runtimeId: 'local', billingKind: 'local' as const, authKind: 'local-no-auth' as const }
    const differs = setup({ ...seeded({}, { requireDifferentModel: true }), dispatches: seeded().dispatches.map((d) => (d.id === 'dA1' ? { ...d, modelBinding: OLLAMA } : d)) })
    const ok = await differs.as(person, { task: 'tA', reviewer: 'x1' })
    expect(body(ok).review.independence.model).toBe('different-model')
    expect(body(ok).review).not.toHaveProperty('modelRefusal')
  })
})


// Model profiles design 3.11: a Task may require that its reviews be by a different model than its work
// (`--require-different-model` on task-create, tasks add and tasks delegate; MCP's requireDifferentModel), kept as
// Task.requireDifferentModel and read at each review's start (exec/review.ts). Without it the Task is made as before.
describe('--require-different-model on task-create, tasks add and tasks delegate', () => {
  type Caller = { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin' }
  const person: Caller = { sessionId: '', role: 'cli' }
  const EXT: ExternalReviewer = { id: 'ext_0a1b2c3d', name: 'My agent', command: '/opt/x', args: ['--acp'] }
  const setup = () => {
    const initial: OrchState = {
      ...emptyState(),
      jobs: [{ id: 'jD', objective: 'o', cwd: 'D:/p', createdAt: NOW, autoDispatch: true }],
      runs: [{ id: 'rD', jobId: 'jD', ordinal: 1, createdAt: NOW }]
    }
    const agents = createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: async () => [EXT],
      platform: 'win32',
      env: () => ({}),
      spawn: () => {
        throw new Error('nothing may be started')
      },
      clientVersion: 'test',
      launch: OPEN_GATE,
      trusted: async (all) => new Set(all.map((r) => r.id))
    })
    const deps = Object.assign(makeDeps(initial), { agents })
    return { deps, as: (cmd: string, args: Record<string, unknown>) => handleCommand(deps, person, cmd, args) }
  }

  it('task-create and tasks add keep it on the Task; a Task made without it has none', async () => {
    const { as } = setup()
    const created = await as('task-create', { runId: 'rD', spec: 's', account: 'acc1', review: true, requireDifferentModel: true })
    expect(created.status, JSON.stringify(created.body)).toBe(200)
    expect(created.body).toMatchObject({ requireDifferentModel: true, reviewRequested: true })
    const added = await as('tasks-add', { run: 'rD', spec: 's', account: 'acc1', requireDifferentModel: true })
    expect(added.status, JSON.stringify(added.body)).toBe(200)
    expect(added.body).toMatchObject({ requireDifferentModel: true })
    const plain = await as('tasks-add', { run: 'rD', spec: 's', account: 'acc1', review: true })
    expect(plain.body).not.toHaveProperty('requireDifferentModel')
    // Only the bare flag turns it on: a value is not the flag
    const valued = await as('task-create', { runId: 'rD', spec: 's', account: 'acc1', requireDifferentModel: 'yes' })
    expect(valued.body).not.toHaveProperty('requireDifferentModel')
  })

  it('tasks delegate keeps it, and the same key without it is another delegation', async () => {
    const { as, deps } = setup()
    const args = { run: 'rD', objective: 'o', agent: EXT.id, review: true, key: 'k1', requireDifferentModel: true }
    const made = await as('tasks-delegate', args)
    expect(made.status, JSON.stringify(made.body)).toBe(201)
    expect((made.body as { task: Task }).task.requireDifferentModel).toBe(true)
    const again = await as('tasks-delegate', args)
    expect(again.status).toBe(200)
    expect(again.body).toMatchObject({ deduplicated: true })
    const { requireDifferentModel: _on, ...without } = args
    expect((await as('tasks-delegate', without)).status).toBe(409)
    expect(deps.getState().tasks).toHaveLength(1)
    const plain = await as('tasks-delegate', { ...without, key: 'k2' })
    expect((plain.body as { task: Task }).task).not.toHaveProperty('requireDifferentModel')
  })

  // Fix round 1, ruling 1: a Task added to a Job's plan keeps the ask in the copy each Run of the Job makes
  it('a Task in a Job’s plan keeps it in the copy the Job’s Run makes', async () => {
    const initial: OrchState = { ...emptyState(), jobs: [{ id: 'jP', objective: 'o', cwd: 'D:/p', createdAt: NOW }] }
    const deps = makeDeps(initial)
    const planned = await handleCommand(deps, person, 'tasks-add', { job: 'jP', spec: 's', account: 'acc1', review: true, requireDifferentModel: true })
    expect(planned.status, JSON.stringify(planned.body)).toBe(200)
    expect(planned.body).toMatchObject({ jobId: 'jP', requireDifferentModel: true })
    const ran = await handleCommand(deps, person, 'jobs-run', { id: 'jP' })
    expect(ran.status, JSON.stringify(ran.body)).toBe(200)
    const copy = deps.getState().tasks.find((t) => t.runId !== undefined)
    expect(copy).toMatchObject({ requireDifferentModel: true, reviewRequested: true })
  })

  it('the CLI reads the bare flag on tasks add and tasks delegate, and the public Task shows it', async () => {
    expect(parseArgs(['tasks', 'add', '--run', 'rD', '--spec', 's', '--review', '--require-different-model'])).toMatchObject({
      cmd: 'tasks-add',
      args: { run: 'rD', spec: 's', review: true, requireDifferentModel: true }
    })
    expect(parseArgs(['tasks', 'delegate', '--run', 'rD', '--objective', 'o', '--agent', EXT.id, '--require-different-model'])).toMatchObject({
      cmd: 'tasks-delegate',
      args: { requireDifferentModel: true }
    })
    const { as } = setup()
    const added = await as('tasks-add', { run: 'rD', spec: 's', account: 'acc1', requireDifferentModel: true })
    expect(publicFor('tasks-add', added.body)).toMatchObject({ requireDifferentModel: true })
  })
})

// Universal agents Task 14: `tasks cancel` (the plan's task-cancel) stops a Task's work and says whether the stop was seen.
// `confirmed` is true only once the end of every process it stopped was observed (spec §3.5 OUTCOME_UNKNOWN): an account
// worker's session exit reaching handleExit, here. An end seen after the answer still confirms it.
describe('tasks-cancel (task-cancel)', () => {
  type Caller = { sessionId: string; role?: 'app' | 'cli' | 'mcp' | 'controller' | 'plugin' }
  const person: Caller = { sessionId: '', role: 'cli' }
  /** A Run its coordinator `coordC` drives: Task A as `a` says (dispatched by default), B built on A and C on B, pending. */
  const seeded = (a: Partial<Task> = {}, dispatches: Dispatch[] = []): OrchState => ({
    ...emptyState(),
    jobs: [{ id: 'jC', objective: 'o', cwd: dir, createdAt: NOW, coordinatorAccountId: 'acc1' }],
    runs: [{ id: 'rC', jobId: 'jC', ordinal: 1, createdAt: NOW, coordinatorSessionId: 'coordC' }],
    tasks: [
      { id: 'tA', runId: 'rC', title: 'A', spec: 'do A', deps: [], accountIds: ['acc1'], status: 'dispatched', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW, ...a },
      { id: 'tB', runId: 'rC', title: 'B', spec: 'do B', deps: ['tA'], accountIds: ['acc1'], status: 'pending', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW },
      { id: 'tC', runId: 'rC', title: 'C', spec: 'do C', deps: ['tB'], accountIds: ['acc1'], status: 'pending', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
    ],
    dispatches
  })
  /** Task A's attempt on account session `wA`, open unless `x` closes it. */
  const attempt = (x: Partial<Dispatch> = {}): Dispatch => ({
    id: 'dA1', taskId: 'tA', provider: 'codex', accountId: 'acc1', sessionId: 'wA', cwd: dir, specPath: 'x', startedAt: NOW, workerState: 'ready', retained: false, ...x
  })
  const working = (): OrchState => seeded({}, [attempt()])
  /** `wait` is how long the answer waits for the stop to be seen; `onRelease` runs as each session is killed. */
  const setup = (initial: OrchState, o: { wait?: number; onRelease?: (dispatchId: string, deps: OrchServerDeps) => void } = {}) => {
    const released: string[] = []
    const deps: OrchServerDeps & { state: OrchState } = Object.assign(makeDeps(initial), {
      cancelWaitMs: o.wait ?? 150,
      releaseWorker: async (a: { dispatchId: string }) => {
        released.push(a.dispatchId)
        o.onRelease?.(a.dispatchId, deps)
      }
    })
    const as = (caller: Caller, args: Record<string, unknown>, cmd = 'tasks-cancel') => handleCommand(deps, caller, cmd, args)
    return {
      deps,
      as,
      released,
      task: (id = 'tA') => deps.getState().tasks.find((t) => t.id === id)!,
      dispatch: (id = 'dA1') => deps.getState().dispatches.find((d) => d.id === id)!
    }
  }
  type Answer = { task: Task; cancelled: NonNullable<Task['cancelled']>; dependents: string[]; repeated?: true }
  const body = (r: { body: unknown }) => r.body as Answer

  it('a completed Task is 409, and so is one that already failed; nothing changes', async () => {
    for (const [status, error] of [
      ['completed', 'task tA is completed: its work is done, and a completed Task is not cancelled'],
      ['failed', 'task tA has already failed: there is no work of it to stop']
    ] as const) {
      const x = setup(seeded({ status }))
      const before = JSON.stringify(x.deps.getState())
      expect(await x.as(person, { task: 'tA' })).toEqual({ status: 409, body: { error } })
      expect(JSON.stringify(x.deps.getState())).toBe(before)
      expect(x.released).toEqual([])
    }
  })

  it('a pending or ready Task fails at once, confirmed since nothing ran; the Tasks built on it stay pending and are listed', async () => {
    for (const status of ['pending', 'ready'] as const) {
      const x = setup(seeded({ status }))
      const r = await x.as(person, { task: 'tA', reason: '  not needed any more  ' })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(body(r)).toEqual({
        task: expect.objectContaining({ id: 'tA', status: 'failed' }),
        cancelled: { by: 'person', at: NOW, reason: 'not needed any more', confirmed: true },
        dependents: ['tB', 'tC']
      })
      expect(x.task()).toMatchObject({ status: 'failed', cancelled: { by: 'person', at: NOW, reason: 'not needed any more', confirmed: true } })
      expect([x.task('tB').status, x.task('tC').status]).toEqual(['pending', 'pending'])
      // The Run's outcome follows the rules every failed Task's does: its pending Tasks keep it running
      expect(outcomeOf(x.deps.getState(), 'rC')).toBe('running')
    }
  })

  // Task 15 fix round 1 (the controller's ruling): a Task cancelled before its first attempt has a result, read from the
  // cancel, where it used to be a 404; one blocked before any attempt still has none
  it('tasks-result answers a Task cancelled before its first attempt from the cancel, and a blocked one with no attempt is still 404', async () => {
    const x = setup(seeded({ status: 'pending' }))
    expect(await x.as(person, { task: 'tA' }, 'tasks-result')).toEqual({ status: 404, body: { error: 'task tA has no attempt for revision 1' } })
    expect((await x.as(person, { task: 'tA' })).status).toBe(200)
    const r = await x.as(person, { task: 'tA', revision: 1 }, 'tasks-result')
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({ taskId: 'tA', runId: 'rC', revision: 1, status: 'cancelled', taskStatus: 'failed', observed: { changedPaths: [], checks: [] } })
    expect(r.body).not.toHaveProperty('attempt')
    expect((r.body as { refs: object }).refs).not.toHaveProperty('diff')
    const blocked = setup(seeded({ status: 'blocked' }))
    expect(await blocked.as(person, { task: 'tA' }, 'tasks-result')).toEqual({ status: 404, body: { error: 'task tA has no attempt for revision 1' } })
  })

  it('a working account worker is stopped as worker-stop stops it, and the cancel is confirmed once its session end is seen', async () => {
    // The session's exit reaches handleExit within the wait: the answer is confirmed
    const seen = setup(working(), { wait: 2_000, onRelease: (_id, deps) => void setTimeout(() => void handleExit(deps, { sessionId: 'wA', exitCode: 0 }), 30) })
    const r = await seen.as(person, { task: 'tA' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(seen.released).toEqual(['dA1'])
    expect(body(r).cancelled).toEqual({ by: 'person', at: NOW, confirmed: true })
    expect(seen.dispatch()).toMatchObject({ endedAt: NOW, workerState: 'stopped', closedBy: 'stop', exitObserved: true })
    expect(seen.dispatch().outcome).toBeUndefined()
    expect(seen.task()).toMatchObject({ status: 'failed', cancelled: { confirmed: true } })
    const result = await seen.as(person, { task: 'tA' }, 'tasks-result')
    expect(result.body).toMatchObject({ status: 'cancelled', taskStatus: 'failed' })
  })

  it('a session end not seen within the wait leaves the cancel unconfirmed, and tasks result says unknown; seen later, it confirms it', async () => {
    const x = setup(working(), { wait: 100 })
    const r = await x.as(person, { task: 'tA' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(body(r).cancelled).toEqual({ by: 'person', at: NOW, confirmed: false })
    expect(x.dispatch()).toMatchObject({ closedBy: 'stop', exitObserved: false })
    const unknown = await x.as(person, { task: 'tA' }, 'tasks-result')
    expect(unknown.body).toMatchObject({ status: 'unknown', limitations: expect.arrayContaining(['the cancel is not confirmed']) })
    // An exit of another session confirms nothing
    await handleExit(x.deps, { sessionId: 'elsewhere', exitCode: 0 })
    expect(x.task().cancelled?.confirmed).toBe(false)
    // A session lost sight of is not an end
    await handleExit(x.deps, { sessionId: 'wA', exitCode: PTY_LOST_SIGHT_EXIT_CODE })
    expect(x.task().cancelled?.confirmed).toBe(false)
    // The Host sees the session end after the answer: the record says so through the normal commit
    await handleExit(x.deps, { sessionId: 'wA', exitCode: 1 })
    expect(x.task().cancelled).toEqual({ by: 'person', at: NOW, confirmed: true })
    expect(x.dispatch().exitObserved).toBe(true)
    expect((await x.as(person, { task: 'tA' }, 'tasks-result')).body).toMatchObject({ status: 'cancelled' })
  })

  it('a reviewing Task’s open review is stopped too, and confirmed by its session’s end', async () => {
    const review = attempt({ id: 'dR1', sessionId: 'rev1', review: true })
    const done = attempt({ outcome: 'succeeded', endedAt: NOW, workerState: 'stopped' })
    const x = setup(seeded({ status: 'reviewing', reviewRequested: true }, [done, review]), { wait: 2_000, onRelease: (_id, deps) => void setTimeout(() => void handleExit(deps, { sessionId: 'rev1', exitCode: 0 }), 30) })
    const r = await x.as(person, { task: 'tA' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(x.released).toEqual(['dR1'])
    expect(body(r).cancelled.confirmed).toBe(true)
    expect(x.dispatch('dR1')).toMatchObject({ closedBy: 'stop', exitObserved: true })
    // The attempt that had already ended is not the cancel's
    expect(x.dispatch('dA1')).not.toHaveProperty('exitObserved')
    expect(x.dispatch('dA1')).not.toHaveProperty('closedBy')
  })

  it('a report after the cancel is refused by the closed Dispatch: answered alreadyReported, and nothing changes', async () => {
    const x = setup(working(), { wait: 50 })
    expect((await x.as(person, { task: 'tA' })).status).toBe(200)
    const before = JSON.stringify(x.deps.getState())
    const late = await x.as({ sessionId: 'wA', role: 'cli' }, { type: 'worker_done', taskId: 'tA', dispatchId: 'dA1', outcome: 'succeeded', subject: 'done', body: 'I finished.' }, 'send')
    expect(late).toEqual({ status: 200, body: 'alreadyReported' })
    expect(JSON.stringify(x.deps.getState())).toBe(before)
    expect(x.task()).toMatchObject({ status: 'failed', cancelled: { by: 'person' } })
    expect(x.task().result).toBeUndefined()
  })

  // Rulings round C2: a cancel journals a cancel, never a check verdict nobody gave, even out of validating
  it('a cancel journals TASK_CANCELLED, and no check-failed, also when the Task was validating', async () => {
    for (const status of ['validating', 'dispatched', 'pending'] as const) {
      const checks: CheckResult[] = [{ configId: 'c1', name: 'build', status: 'failed', exitCode: 1, outputTail: 'x' }]
      // A dispatched Task's worker is stopped and its end not seen within the wait: the row says unconfirmed
      const x = setup(seeded({ status, ...(status === 'validating' ? { checks } : {}) }, status === 'dispatched' ? [attempt()] : []), { wait: 50 })
      const before = x.deps.getState()
      expect((await x.as(person, { task: 'tA', reason: 'not needed' })).status).toBe(200)
      const rows = deriveEvents(before, x.deps.getState(), NOW).filter((e) => e.taskId === 'tA' && e.type.startsWith('TASK_'))
      expect(rows.map((e) => e.type), status).toEqual(['TASK_CANCELLED'])
      expect(rows[0].payload).toEqual({ from: status, to: 'failed', by: 'person', reason: 'not needed', confirmed: status !== 'dispatched' })
    }
  })

  // Rulings round C5: the record is the failure's; a Task that leaves failed is no longer cancelled
  it('a cancelled Task reopened with worker-start drops its record, and once it completes tasks result reads succeeded', async () => {
    const x = setup(seeded({ status: 'ready' }))
    expect((await x.as(person, { task: 'tA' })).status).toBe(200)
    expect(x.task().cancelled?.confirmed).toBe(true)
    const started = await x.as(person, { taskId: 'tA', agent: 'codex', account: 'acc1', worktree: 'current' }, 'worker-start')
    expect(started.status, JSON.stringify(started.body)).toBe(200)
    expect(x.task().status).toBe('dispatched')
    expect(x.task()).not.toHaveProperty('cancelled')
    const d = x.deps.getState().dispatches.find((y) => y.taskId === 'tA' && !y.endedAt)!
    const done = await x.as({ sessionId: d.sessionId, role: 'cli' }, { type: 'worker_done', taskId: 'tA', dispatchId: d.id, outcome: 'succeeded', subject: 'done', body: 'did A' }, 'send')
    expect(done.status, JSON.stringify(done.body)).toBe(200)
    expect(x.task().status).toBe('completed')
    expect((await x.as(person, { task: 'tA' }, 'tasks-result')).body).toMatchObject({ status: 'succeeded' })
  })

  it('a cancelled Task set going again with task-update drops its record, and a start that rolls back keeps it', async () => {
    const x = setup(seeded({ status: 'ready' }))
    expect((await x.as(person, { task: 'tA' })).status).toBe(200)
    expect((await x.as(person, { id: 'tA', status: 'ready' }, 'task-update')).status).toBe(200)
    expect(x.task()).toMatchObject({ status: 'ready' })
    expect(x.task()).not.toHaveProperty('cancelled')
    expect((await x.as(person, { id: 'tA', status: 'completed' }, 'task-update')).status).toBe(200)
    expect((await x.as(person, { task: 'tA' }, 'tasks-result')).body).not.toMatchObject({ status: 'cancelled' })
    // A worker-start that fails and leaves nothing behind puts the Task back as it was, its record with it
    const y = setup(seeded({ status: 'ready' }))
    expect((await y.as(person, { task: 'tA' })).status).toBe(200)
    const record = y.task().cancelled
    y.deps.startWorker = async () => {
      throw new Error('no app to start it')
    }
    const refused = await y.as(person, { taskId: 'tA', agent: 'codex', account: 'acc1', worktree: 'current' }, 'worker-start')
    expect(refused.status).not.toBe(200)
    expect(y.task()).toMatchObject({ status: 'failed', cancelled: record })
  })

  // Fix round 1, Important 1: a repair sets the Task going again past the table, and drops the record as every reopen does
  it('a cancelled Task repaired drops its record, and once the repair completes it tasks result reads succeeded', async () => {
    const checks: CheckResult[] = [{ configId: 'c1', name: 'build', status: 'failed', exitCode: 1, outputTail: 'x' }]
    const done = attempt({ outcome: 'succeeded', endedAt: NOW, workerState: 'stopped' })
    const x = setup(seeded({ status: 'validating', checks }, [done]))
    expect((await x.as(person, { task: 'tA' })).status).toBe(200)
    expect(x.task().cancelled?.confirmed).toBe(true)
    // What the real repairOnce does (exec/repair.ts): a repair Dispatch opened on the state the command hands it
    Object.assign(x.deps, {
      repairOnce: async (a: { taskId: string; from?: OrchState }) => {
        const opened = openDispatch(a.from!, { taskId: a.taskId, provider: 'codex', accountId: 'acc1', sessionId: 'wR', cwd: dir, specPath: '', retryOf: 'dA1', repair: 'check-failure', ignoreCircuit: true }, NOW)
        if (!opened.ok) return { ok: false, error: opened.error }
        await x.deps.setState(opened.state)
        return { ok: true }
      }
    })
    const repaired = await x.as(person, { task: 'tA' }, 'tasks-repair')
    expect(repaired.status, JSON.stringify(repaired.body)).toBe(200)
    expect(x.task().status).toBe('dispatched')
    expect(x.task()).not.toHaveProperty('cancelled')
    const d = x.deps.getState().dispatches.find((y) => y.sessionId === 'wR')!
    const reported = await x.as({ sessionId: 'wR', role: 'cli' }, { type: 'worker_done', taskId: 'tA', dispatchId: d.id, outcome: 'succeeded', subject: 'fixed', body: 'fixed the build' }, 'send')
    expect(reported.status, JSON.stringify(reported.body)).toBe(200)
    expect(x.task().status).toBe('completed')
    expect((await x.as(person, { task: 'tA' }, 'tasks-result')).body).toMatchObject({ status: 'succeeded' })
  })

  // Fix round 1, Important 2 (the controller's ruling): an attempt whose end was never seen is not a seen stop
  it('a Task whose latest attempt was abandoned or lost is cancelled unconfirmed, until that attempt’s end is observed', async () => {
    for (const lost of [
      { closedBy: 'abandon' as const, workerState: 'outcome_unknown' as const },
      { workerState: 'outcome_unknown' as const }
    ]) {
      const gone = attempt({ endedAt: '2026-01-01T00:00:00.000Z', ...lost })
      const x = setup(seeded({}, [gone]), { wait: 50 })
      const r = await x.as(person, { task: 'tA' })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      expect(body(r).cancelled.confirmed).toBe(false)
      // Nothing is open to stop; the attempt is left as it was closed, and the cancel waits on it
      expect(x.released).toEqual([])
      expect(x.dispatch()).toEqual({ ...gone, exitObserved: false })
      expect((await x.as(person, { task: 'tA' }, 'tasks-result')).body).toMatchObject({ status: 'unknown' })
      await handleExit(x.deps, { sessionId: 'elsewhere', exitCode: 0 })
      expect(x.task().cancelled?.confirmed).toBe(false)
      // Its session is seen to end: now the cancel is confirmed
      await handleExit(x.deps, { sessionId: 'wA', exitCode: 0 })
      expect(x.task().cancelled?.confirmed).toBe(true)
      expect((await x.as(person, { task: 'tA' }, 'tasks-result')).body).toMatchObject({ status: 'cancelled' })
    }
    // Only the latest attempt: one abandoned before an attempt that ended on its own leaves nothing unseen
    const old = attempt({ id: 'dA0', sessionId: 'w0', startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:00.000Z', closedBy: 'abandon', workerState: 'outcome_unknown' })
    const ended = attempt({ outcome: 'failed', endedAt: NOW, workerState: 'stopped' })
    const y = setup(seeded({ status: 'ready' }, [old, ended]))
    expect(body(await y.as(person, { task: 'tA' })).cancelled.confirmed).toBe(true)
    expect(y.dispatch('dA0')).not.toHaveProperty('exitObserved')
  })

  // Fix round 2, I-1: a run that closed its own attempt records whether it saw the end, and the cancel reads that mark
  it('a lost latest attempt whose end its run saw is no unseen end; one it did not see is waited on until that end is seen', async () => {
    const seen = attempt({ endedAt: '2026-01-01T00:00:00.000Z', workerState: 'outcome_unknown', exitObserved: true })
    const x = setup(seeded({ status: 'blocked' }, [seen]))
    const r = await x.as(person, { task: 'tA' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(body(r).cancelled.confirmed).toBe(true)
    expect(x.dispatch()).toEqual(seen)
    expect((await x.as(person, { task: 'tA' }, 'tasks-result')).body).toMatchObject({ status: 'cancelled' })
    const unseen = attempt({ endedAt: '2026-01-01T00:00:00.000Z', workerState: 'outcome_unknown', exitObserved: false })
    const y = setup(seeded({ status: 'blocked' }, [unseen]), { wait: 50 })
    expect(body(await y.as(person, { task: 'tA' })).cancelled.confirmed).toBe(false)
    expect(y.dispatch()).toEqual(unseen)
    expect((await y.as(person, { task: 'tA' }, 'tasks-result')).body).toMatchObject({ status: 'unknown' })
    // The run sees the end after the cancel (externalWork.ts endSeen)
    await y.deps.setState(observeStopEnd(y.deps.getState(), (d) => d.id === 'dA1')!)
    expect(y.task().cancelled?.confirmed).toBe(true)
  })

  // Fix round 3: a review Dispatch removed with its process end unseen (Task.reviewEndsUnseen) holds the cancel unconfirmed
  it('a removed review whose end was not seen holds the cancel unconfirmed until its session ends, and no answer shows the record', async () => {
    const x = setup(seeded({ status: 'blocked', reviewEndsUnseen: [{ dispatchId: 'dR1', sessionId: 'wR' }] }, [attempt({ endedAt: NOW, outcome: 'succeeded', workerState: 'stopped' })]), { wait: 50 })
    const r = await x.as(person, { task: 'tA' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(body(r).cancelled.confirmed).toBe(false)
    expect(body(r).task.reviewEndsUnseen).toEqual([{ dispatchId: 'dR1', sessionId: 'wR' }])
    expect(publicFor('tasks-cancel', r.body)).not.toHaveProperty('task.reviewEndsUnseen')
    expect((publicFor('tasks-list', [x.task()]) as Record<string, unknown>[])[0]).not.toHaveProperty('reviewEndsUnseen')
    expect((await x.as(person, { task: 'tA' }, 'tasks-result')).body).toMatchObject({ status: 'unknown' })
    await handleExit(x.deps, { sessionId: 'elsewhere', exitCode: 0 })
    expect(x.task().cancelled?.confirmed).toBe(false)
    await handleExit(x.deps, { sessionId: 'wR', exitCode: 0 })
    expect(x.task()).not.toHaveProperty('reviewEndsUnseen')
    expect(x.task().cancelled?.confirmed).toBe(true)
    expect((await x.as(person, { task: 'tA' }, 'tasks-result')).body).toMatchObject({ status: 'cancelled' })
  })

  // Fix round 1, minor 3: an attempt that opens while the last ones are being released is released too, or refused
  it('an attempt opened while the cancel releases the last one is released too; one opening every time is refused', async () => {
    const second = attempt({ id: 'dA2', sessionId: 'wA2', startedAt: '2026-12-31T00:00:00.000Z' })
    const opensOnce = (_id: string, deps: OrchServerDeps): void => {
      const st = deps.getState()
      if (!st.dispatches.some((d) => d.id === 'dA2')) void deps.setState({ ...st, dispatches: [...st.dispatches, second] })
    }
    const x = setup(working(), { wait: 50, onRelease: opensOnce })
    const r = await x.as(person, { task: 'tA' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(x.released).toEqual(['dA1', 'dA2'])
    expect([x.dispatch('dA1'), x.dispatch('dA2')]).toMatchObject([{ closedBy: 'stop', exitObserved: false }, { closedBy: 'stop', exitObserved: false }])
    // A new attempt every round: past the bound the cancel is refused, and nothing is marked stopped
    let n = 0
    const opensEvery = (_id: string, deps: OrchServerDeps): void => {
      const st = deps.getState()
      n++
      void deps.setState({ ...st, dispatches: [...st.dispatches, attempt({ id: `dX${n}`, sessionId: `wX${n}` })] })
    }
    const y = setup(working(), { wait: 50, onRelease: opensEvery })
    const refused = await y.as(person, { task: 'tA' })
    expect(refused.status).toBe(409)
    expect((refused.body as { error: string }).error).toMatch(/^task tA opened attempt dX\d+ while it was being cancelled; cancel it again$/)
    expect(y.task().status).toBe('dispatched')
    expect(y.task()).not.toHaveProperty('cancelled')
    expect(y.deps.getState().dispatches.some((d) => d.closedBy === 'stop')).toBe(false)
  })

  // Fix round 1, minor 4: a start that rolls back restores the record confirmed as its stops read now
  it('a rolled-back start restores the record with an end seen meanwhile counted', async () => {
    const x = setup(working(), { wait: 50 })
    expect(body(await x.as(person, { task: 'tA' })).cancelled.confirmed).toBe(false)
    const record = x.task().cancelled!
    x.deps.startWorker = async () => {
      // The stopped session's end arrives while the Task, set going again, carries no record
      await handleExit(x.deps, { sessionId: 'wA', exitCode: 0 })
      throw new Error('no app to start it')
    }
    const refused = await x.as(person, { taskId: 'tA', agent: 'codex', account: 'acc1', worktree: 'current' }, 'worker-start')
    expect(refused.status).not.toBe(200)
    expect(x.dispatch().exitObserved).toBe(true)
    expect(x.task()).toMatchObject({ status: 'failed', cancelled: { ...record, confirmed: true } })
  })

  it('a blocked Task is cancelled and its open question closed as superseded; one already answered stays as it was', async () => {
    const s = seeded({ status: 'blocked' })
    const gates = [
      { id: 'g1', runId: 'rC', taskId: 'tA', question: 'retry?', status: 'open' as const, createdAt: NOW },
      { id: 'g0', runId: 'rC', taskId: 'tA', question: 'old?', status: 'resolved' as const, resolution: 'retry', resolvedAt: NOW, createdAt: NOW }
    ]
    const x = setup({ ...s, gates })
    const r = await x.as(person, { task: 'tA' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(body(r).cancelled.confirmed).toBe(true)
    expect(x.deps.getState().gates).toEqual([
      { ...gates[0], status: 'resolved', resolution: 'superseded by the cancel', resolvedAt: NOW },
      gates[1]
    ])
    // Answering the closed question does not bring the Task back: it was answered already
    await x.as(person, { id: 'g1', resolution: 'retry' }, 'gate-resolve')
    expect(x.task().status).toBe('failed')
    expect(x.deps.getState().gates[0].resolution).toBe('superseded by the cancel')
  })

  it('a second cancel answers the first record as it is, repeated, and changes nothing', async () => {
    const x = setup(seeded({ status: 'ready' }))
    expect((await x.as(person, { task: 'tA', reason: 'first' })).status).toBe(200)
    const before = JSON.stringify(x.deps.getState())
    const again = await x.as({ sessionId: 'coordC', role: 'mcp' }, { task: 'tA', reason: 'second' })
    expect(again.status).toBe(200)
    expect(body(again)).toEqual({
      task: expect.objectContaining({ id: 'tA', status: 'failed' }),
      cancelled: { by: 'person', at: NOW, reason: 'first', confirmed: true },
      dependents: ['tB', 'tC'],
      repeated: true
    })
    expect(JSON.stringify(x.deps.getState())).toBe(before)
  })

  it('a worker is refused, and an agent that does not coordinate the Run; its coordinator, a person and the app may', async () => {
    const x = setup(working())
    expect(await x.as({ sessionId: 'wA', role: 'cli' }, { task: 'tA' })).toEqual({ status: 403, body: { error: 'worker sessions cannot call tasks-cancel' } })
    expect(await x.as({ sessionId: 'stranger', role: 'cli' }, { task: 'tA' })).toEqual({ status: 403, body: { error: 'run rC is not a Run this session coordinates' } })
    expect((await x.as({ sessionId: '', role: 'mcp' }, { task: 'tA' })).status).toBe(403)
    expect(x.task().status).toBe('dispatched')
    expect(x.released).toEqual([])
    const byCoordinator = await setup(working(), { wait: 0 }).as({ sessionId: 'coordC', role: 'mcp' }, { task: 'tA' })
    expect(byCoordinator.status, JSON.stringify(byCoordinator.body)).toBe(200)
    expect(body(byCoordinator).cancelled.by).toBe('coordC')
    for (const caller of [person, { sessionId: APP_CALLER }, { sessionId: '', role: 'app' as const }]) {
      const y = setup(working(), { wait: 0 })
      const r = await y.as(caller, { task: 'tA' })
      expect(r.status, JSON.stringify(caller)).toBe(200)
      expect(body(r).cancelled.by).toBe('person')
    }
  })

  it('refuses what it cannot stop or name: a retained session, a start still in flight, a lifecycle Task, a plan’s Task, bad input', async () => {
    const retained = setup(seeded({}, [attempt({ retained: true })]))
    expect(await retained.as(person, { task: 'tA' })).toEqual({
      status: 409,
      body: { error: 'dispatch is retained: dA1 (a session held by worker-retain is not stopped); release it with worker-release first' }
    })
    const starting = setup(seeded({}, [attempt({ sessionId: 'pending:abc', startedAt: NOW })]))
    const refused = await starting.as(person, { task: 'tA' })
    expect(refused).toMatchObject({ status: 409, body: { reason: 'still-starting' } })
    for (const x of [retained, starting]) {
      expect(x.task().status).toBe('dispatched')
      expect(x.released).toEqual([])
    }
    const lifecycle = setup(seeded({ kind: 'lifecycle' }))
    expect(await lifecycle.as(person, { task: 'tA' })).toEqual({ status: 409, body: { error: 'task tA carries its Run to GitHub; stop the Run instead' } })
    const plan: OrchState = { ...seeded(), tasks: [{ id: 'tP', jobId: 'jC', title: 'P', spec: 's', deps: [], status: 'pending', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }] }
    expect(await setup(plan).as(person, { task: 'tP' })).toEqual({ status: 409, body: { error: 'task tP belongs to no Run: a Job’s plan is not cancelled, a Task of its Run is' } })
    const x = setup(working())
    expect(await x.as(person, { task: 'nope' })).toEqual({ status: 404, body: { error: 'unknown task: nope' } })
    expect((await x.as(person, {})).status).toBe(400)
    expect(await x.as(person, { task: 'tA', reason: 'x'.repeat(2_001) })).toEqual({ status: 400, body: { error: '--reason is at most 2000 characters' } })
    expect((await x.as(person, { task: 'tA', reason: 7 })).status).toBe(400)
    expect(x.task().status).toBe('dispatched')
  })

  it('the CLI reads `tasks cancel` and its flags, and the public shape is tasks list’s Task with the record and the dependents', async () => {
    expect(parseArgs(['tasks', 'cancel', '--task', 'tA', '--reason', 'not needed'])).toMatchObject({ cmd: 'tasks-cancel', args: { task: 'tA', reason: 'not needed' } })
    const r = await setup(seeded({ status: 'ready', hostPlaced: true, delegation: { by: 'person', key: 'k-secret', at: NOW } })).as(person, { task: 'tA' })
    const shaped = publicFor('tasks-cancel', r.body) as Answer
    expect(shaped.task.id).toBe('tA')
    expect(shaped.cancelled).toEqual(body(r).cancelled)
    expect(shaped.dependents).toEqual(['tB', 'tC'])
    expect(shaped.task).not.toHaveProperty('hostPlaced')
    expect(JSON.stringify(shaped)).not.toContain('k-secret')
    const again = await setup(seeded({ status: 'failed', cancelled: body(r).cancelled })).as(person, { task: 'tA' })
    expect(publicFor('tasks-cancel', again.body)).toMatchObject({ repeated: true })
  })
})

describe('acpStartRefusal: launch refusals', () => {
  const refusal = (code: LaunchRefusalCode, details: LaunchRefusal['details']): LaunchRefusal => ({ code, message: `m ${code}`, nextSteps: ['n'], details })
  it('maps launch refusals to 409 and 424 with code, agent and details', () => {
    expect(acpStartRefusal(launchRefusalError(refusal('AGENT_UNTRUSTED', { registrationId: 'ext_0000000a', name: 'My Agent' }))))
      .toMatchObject({ status: 409, body: { code: 'AGENT_UNTRUSTED', agent: 'My Agent', details: { registrationId: 'ext_0000000a' }, nextSteps: ['n'] } })
    expect(acpStartRefusal(launchRefusalError(refusal('AGENT_SECRET_MISSING', { registrationId: 'ext_0000000a', name: 'A', missing: ['K'] }))).status).toBe(409)
    expect(acpStartRefusal(launchRefusalError(refusal('AGENT_TRUST_UNAVAILABLE', { registrationId: 'ext_0000000a', name: 'A', problem: 'busy' }))).status).toBe(424)
  })
})

// The app check of the provider plugin SDK (Task 14): the app words a plugin's agent that cannot start by the agent's key,
// which the 424 left out, so it could not say the plugin was gone
describe('acpStartRefusal: a plugin\u2019s agent that cannot start', () => {
  it('names the agent\u2019s key beside its name', () => {
    const e = Object.assign(new Error('Echo comes from the plugin astera-echo-adapter, which is not installed'), { code: 'PLUGIN_AGENT_UNAVAILABLE', agent: 'Echo', agentId: 'astera-echo-adapter:echo' })
    expect(acpStartRefusal(e)).toEqual({ status: 424, body: { error: e.message, code: 'PLUGIN_AGENT_UNAVAILABLE', agent: 'Echo', agentId: 'astera-echo-adapter:echo' } })
    // One with no key says none
    expect(acpStartRefusal(Object.assign(new Error('x'), { code: 'PROVIDER_CRASH', agent: 'Gemini' }))).toEqual({ status: 424, body: { error: 'x', code: 'PROVIDER_CRASH', agent: 'Gemini' } })
  })
})

describe('chat coordinator tools', () => {
  const CHAT = 'acp_00000000000c'
  const OTHER = 'acp_00000000000d'
  const task = { id: 'tA', runId: 'rC', title: 'A', spec: 'do A', deps: [], accountIds: ['acc1'], status: 'ready', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
  const seeded = (): OrchState =>
    ({
      ...emptyState(),
      jobs: [{ id: 'jC', objective: 'o', cwd: 'D:/p', createdAt: NOW, coordinatorAccountId: 'acc1' }],
      runs: [{ id: 'rC', jobId: 'jC', ordinal: 1, createdAt: NOW, externalCoordinatorSessionId: CHAT }],
      tasks: [task],
      messages: [{ id: 'msg_q', runId: 'rC', taskId: 'tA', type: 'question', body: 'q?', createdAt: NOW }]
    }) as unknown as OrchState
  const proven = (sessionId: string) => ({ sessionId, role: 'mcp' as const, byToken: true as const })

  it('a proven non-coordinator chat’s reply is refused and the state is unchanged', async () => {
    const deps = makeDeps(seeded())
    const before = deps.getState()
    const r = await handleCommand(deps, proven(OTHER), 'reply', { id: 'msg_q', body: 'x' })
    expect(r.status).toBe(403)
    expect(r.body).toEqual({ error: 'run rC is not a Run this session coordinates' })
    expect(deps.getState()).toBe(before)
  })

  it('a worker session’s worker-start is the existing COORDINATOR_ONLY refusal', async () => {
    const s = { ...seeded(), dispatches: [{ id: 'dA1', taskId: 'tA', provider: 'codex', accountId: 'acc1', sessionId: CHAT, cwd: 'D:/p', specPath: 'x', startedAt: NOW, workerState: 'ready', retained: false }] } as unknown as OrchState
    const r = await handleCommand(makeDeps(s), proven(CHAT), 'worker-start', { taskId: 'tA', agent: 'claude', account: 'acc1' })
    expect(r.status).toBe(403)
    expect(r.body).toEqual({ error: 'worker sessions cannot call worker-start' })
  })

  it('a proven chat’s run-create is the chat’s Run to coordinate', async () => {
    const deps = makeDeps()
    const r = await handleCommand(deps, proven('acp_00000000000c'), 'run-create', { objective: 'o', cwd: 'D:/p' })
    expect(r.status).toBe(200)
    expect(deps.getState().runs[0].externalCoordinatorSessionId).toBe('acp_00000000000c')
  })
})
