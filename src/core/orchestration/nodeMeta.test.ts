import { describe, it, expect } from 'vitest'
import { canStopConvergence, convergenceChipOf, firstBlocked, firstBlockedCheck, nodeMetaOf, retryingCheckOf } from './nodeMeta'
import type { JobCheck, JobConvergence, JobTask } from '../types'

const check = (name: string, status: JobCheck['status']): JobCheck => ({ configId: name.toLowerCase(), name, status })
const conv = (over: Partial<JobConvergence> = {}): JobConvergence => ({
  repairs: 0, maxFixAttempts: 3, reviewRound: 0, maxReviewRounds: 2, repairing: null, stopped: false, ...over
})
const task = (over: Partial<JobTask> = {}): JobTask => ({ id: 't1', title: 't', status: 'dispatched', openGates: 0, ...over })
/** 셋 중 둘째가 막힌 라운드 — 첫 실패 뒤는 not-run 이다(validator) */
const failing = [check('Typecheck', 'passed'), check('Tests', 'failed'), check('Build', 'not-run')]

// R3 gap 1: a worker that waits on a person is the first thing its node says
describe('nodeMetaOf: a worker waiting on a person', () => {
  it('says a person is needed before anything else', () => {
    const t = task({ needsPerson: { kind: 'permission' }, gate: { id: 'g', question: 'q?' } })
    expect(nodeMetaOf(t)).toEqual({ kind: 'needs-person', ask: 'permission' })
  })
})

// G7b (design §8): the lifecycle Task's node says it waits for GitHub CI while its round does
describe('nodeMetaOf: the lifecycle Task', () => {
  it('waits for GitHub CI while its round waits, after a question and a repair', () => {
    const waiting = task({ status: 'validating', lifecycle: { ciWait: { pr: 12, sha: 'a', since: 'T' } } })
    expect(nodeMetaOf(waiting)).toEqual({ kind: 'ci-waiting', pr: 12 })
    expect(nodeMetaOf({ ...waiting, gate: { id: 'g', question: 'q?' } })).toEqual({ kind: 'gate', question: 'q?' })
    expect(nodeMetaOf({ ...waiting, lifecycle: { ciWait: { since: 'T' } } })).toEqual({ kind: 'ci-waiting' })
  })
  it('checks locally before the push, as any Task', () => {
    expect(nodeMetaOf(task({ status: 'validating', lifecycle: {} }))).toEqual({ kind: 'checking', retrying: null })
  })
})

describe('firstBlocked', () => {
  it('첫 failed 나 timed-out 의 이름, 없으면 null', () => {
    expect(firstBlocked({ checks: failing })).toBe('Tests')
    expect(firstBlocked({ checks: [check('A', 'passed'), check('B', 'timed-out')] })).toBe('B')
    expect(firstBlocked({ checks: [check('A', 'passed')] })).toBeNull()
    expect(firstBlocked({})).toBeNull()
    expect(firstBlockedCheck({ checks: failing })?.configId).toBe('tests')
  })
})

describe('retryingCheckOf', () => {
  // 검토 실패로 되돌아온 Task 는 지난 라운드가 전부 통과했으니 검토까지 간 것이다 — firstBlockedCheck 는
  // null 을 주지만, 그 라운드는 다시 처음부터 돈다(고른 순서대로, 첫 실패에서 멈추는 validator 의 규칙)
  it('지난 라운드에 막힌 것이 없으면(검토 실패로 되돌아온 라운드) 첫 검사를 가리킨다', () => {
    const passedAll = [check('Typecheck', 'passed'), check('Tests', 'passed')]
    expect(retryingCheckOf(task({ status: 'validating', checks: passedAll }))?.name).toBe('Typecheck')
  })

  it('지난 라운드에 막힌 것이 있으면 그 검사를 가리킨다', () => {
    expect(retryingCheckOf(task({ status: 'validating', checks: failing }))?.name).toBe('Tests')
  })

  it('validating 이 아니면 null', () => {
    expect(retryingCheckOf(task({ status: 'dispatched', checks: failing }))).toBeNull()
  })

  it('검사 자체가 없으면(첫 라운드) null', () => {
    expect(retryingCheckOf(task({ status: 'validating' }))).toBeNull()
  })

  // ● 칩(RunDetail)과 meta 문구(nodeMetaOf)가 서로 다른 검사를 가리키면 안 된다 — checking.retrying 은 이
  // 함수를 그대로 쓴다
  it('nodeMetaOf 의 checking.retrying 과 항상 일치한다', () => {
    const passedAll = [check('Typecheck', 'passed'), check('Tests', 'passed')]
    const rerunningFromReview = task({ status: 'validating', checks: passedAll })
    const rerunningBlocked = task({ status: 'validating', checks: failing })
    expect(nodeMetaOf(rerunningFromReview)).toEqual({
      kind: 'checking',
      retrying: retryingCheckOf(rerunningFromReview)?.name ?? null
    })
    expect(nodeMetaOf(rerunningBlocked)).toEqual({
      kind: 'checking',
      retrying: retryingCheckOf(rerunningBlocked)?.name ?? null
    })
  })
})

describe('nodeMetaOf', () => {
  it('Gate 질문이 모든 것을 이긴다', () => {
    const t = task({
      status: 'blocked', gate: { id: 'g', question: '왜?' }, checks: failing, convergence: conv({ repairing: 'check-failure' })
    })
    expect(nodeMetaOf(t)).toEqual({ kind: 'gate', question: '왜?' })
  })

  it('repair 가 도는 중이면 수정 n/m 과 막힌 검사 — review-failure 면 검사 이름은 null', () => {
    expect(nodeMetaOf(task({ checks: failing, convergence: conv({ repairs: 2, repairing: 'check-failure' }) })))
      .toEqual({ kind: 'repairing', repairs: 2, max: 3, failed: 'Tests' })
    expect(nodeMetaOf(task({ checks: [check('A', 'passed')], convergence: conv({ repairs: 1, repairing: 'review-failure' }) })))
      .toEqual({ kind: 'repairing', repairs: 1, max: 3, failed: null })
  })

  // validator 는 라운드 끝에 한 번 결과를 주므로 도는 동안 아는 것은 지난 라운드뿐이다(UI 설계 U12) — "지금 도는
  // 검사" 를 지어내지 않고 지난 라운드에 막힌 것을 가리킨다. 첫 라운드면 가리킬 것이 없다.
  it('validating 은 지난 라운드에 막힌 검사를 다시 검사 중으로, 첫 라운드면 null', () => {
    expect(nodeMetaOf(task({ status: 'validating', checks: failing, provider: 'claude' }))).toEqual({ kind: 'checking', retrying: 'Tests' })
    expect(nodeMetaOf(task({ status: 'validating' }))).toEqual({ kind: 'checking', retrying: null })
  })

  it('reviewing 은 정책 있는 Run 에서만 라운드 — 진행 중인 라운드 번호다', () => {
    expect(nodeMetaOf(task({ status: 'reviewing', convergence: conv({ reviewRound: 1 }) }))).toEqual({ kind: 'reviewing', round: 2, max: 2 })
    expect(nodeMetaOf(task({ status: 'reviewing', provider: 'codex' }))).toEqual({ kind: 'provider', provider: 'codex' })
  })

  // 자동 수정 없는 Run 에서 검사가 깨진 Task — 시안의 Telemetry opt-out 카드. failed 상태에만 붙는 이유: --retry-of
  // 로 다시 띄운 dispatched Task 도 지난 라운드의 실패를 들고 있는데, 그 줄이 "실패" 라고 말하면 지금 도는 워커가
  // 없는 것처럼 읽힌다.
  it('failed 이고 막힌 검사가 있으면 그 이름, dispatched 로 다시 도는 중이면 provider', () => {
    expect(nodeMetaOf(task({ status: 'failed', checks: failing }))).toEqual({ kind: 'failed', name: 'Tests' })
    expect(nodeMetaOf(task({ status: 'dispatched', checks: failing, provider: 'claude' }))).toEqual({ kind: 'provider', provider: 'claude' })
    expect(nodeMetaOf(task({ status: 'failed' }))).toEqual({ kind: 'none' })
  })

  it('그 외는 provider, 그것도 없으면 none — 지금 화면 그대로', () => {
    expect(nodeMetaOf(task({ provider: 'claude' }))).toEqual({ kind: 'provider', provider: 'claude' })
    expect(nodeMetaOf(task({ status: 'completed' }))).toEqual({ kind: 'none' })
  })
})

describe('convergenceChipOf', () => {
  it('convergence 가 없으면 null — 자동 수정 없는 Run 의 줄은 그대로다', () => {
    expect(convergenceChipOf(task({ checks: failing, provider: 'claude' }))).toBeNull()
  })

  // repairs 로 되짚지 않는다 — grantedExtra 가 그 셈을 깨뜨린다(JobTask.gate 의 주석)
  it('소진은 gate.kind 로만', () => {
    expect(convergenceChipOf(task({
      status: 'blocked', gate: { id: 'g', question: 'q', kind: 'convergence-exhausted' }, convergence: conv({ repairs: 3 })
    }))).toEqual({ kind: 'exhausted' })
    expect(convergenceChipOf(task({
      status: 'blocked', gate: { id: 'g', question: 'q', kind: 'convergence-blocked' }, convergence: conv({ repairs: 3 })
    }))).toBeNull()
  })

  it('repair 중이면 수정 n/m, 검토 중이면 검토 n/m(진행 중인 라운드), 평범한 구현 Dispatch 면 null', () => {
    expect(convergenceChipOf(task({ convergence: conv({ repairs: 2, repairing: 'check-failure' }) }))).toEqual({ kind: 'repairing', repairs: 2, max: 3 })
    expect(convergenceChipOf(task({ status: 'reviewing', convergence: conv() }))).toEqual({ kind: 'reviewing', round: 1, max: 2 })
    expect(convergenceChipOf(task({ convergence: conv() }))).toBeNull()
  })
})

// 설계 §4(V3). 첫 조각은 stopped 를 투영에 싣고 아무도 읽지 않아, 사람이 꺼 둔 Task 가 도는 Task 와
// 똑같은 `수정 2/3` 을 달고 서 있었다.
describe('멈춘 자동 수정', () => {
  it('멈춘 Task 의 meta 는 stopped 이고 막힌 검사를 함께 부른다', () => {
    const m = nodeMetaOf(task({ convergence: conv({ stopped: true }), checks: failing }))
    expect(m).toEqual({ kind: 'stopped', failed: 'Tests' })
  })

  // 멈춤을 눌러도 이미 뜬 수리는 끝까지 간다(server.ts 의 task-update --convergence off) — 그 사이에
  // "멈춤" 이라고 쓰면 지금 도는 워커가 없는 것처럼 읽힌다
  it('도는 수리가 멈춤보다 앞선다', () => {
    const m = nodeMetaOf(task({ convergence: conv({ stopped: true, repairing: 'check-failure', repairs: 2 }), checks: failing }))
    expect(m.kind).toBe('repairing')
  })

  it('사이드바 칩도 같은 순서를 쓴다', () => {
    expect(convergenceChipOf(task({ convergence: conv({ stopped: true }) }))).toEqual({ kind: 'stopped' })
    expect(convergenceChipOf(task({ convergence: conv({ stopped: true, repairing: 'check-failure' }) }))?.kind).toBe('repairing')
  })

  // 소진 Gate 는 멈춤보다도 앞이다 — 사람이 답해야 하는 것이 먼저다
  it('소진 Gate 가 멈춤보다 앞선다', () => {
    const t = task({
      status: 'blocked',
      gate: { id: 'g1', question: 'q', kind: 'convergence-exhausted' },
      convergence: conv({ stopped: true })
    })
    expect(convergenceChipOf(t)).toEqual({ kind: 'exhausted' })
  })
})

describe('canStopConvergence', () => {
  it('자동 수정이 있고, 아직 안 멈췄고, 끝나지 않은 Task 에만', () => {
    expect(canStopConvergence(task({ convergence: conv() }))).toBe(true)
    expect(canStopConvergence(task({ convergence: conv(), status: 'validating' }))).toBe(true)
    // blocked 는 끝난 것이 아니다 — 소진 Gate 에 "한 번 더" 로 답하면 다시 돈다
    expect(canStopConvergence(task({ convergence: conv(), status: 'blocked' }))).toBe(true)
  })

  it('자동 수정이 없거나 이미 멈췄으면 안 된다', () => {
    expect(canStopConvergence(task({}))).toBe(false)
    expect(canStopConvergence(task({ convergence: conv({ stopped: true }) }))).toBe(false)
  })

  it('끝난 Task 에는 내밀지 않는다 — 되돌릴 수 없는 버튼이 아무것도 바꾸지 못한다', () => {
    expect(canStopConvergence(task({ convergence: conv(), status: 'completed' }))).toBe(false)
    expect(canStopConvergence(task({ convergence: conv(), status: 'failed' }))).toBe(false)
  })
})

// Plugin Phase 5c: a check that could not be made stops a round as a failure does (C9)
describe('a check that could not be made', () => {
  const unmade = [check('Typecheck', 'passed'), check('D', 'error'), check('Tests', 'not-run')]

  it('is the round’s blocked check, and a failed Task’s line says it could not run', () => {
    expect(firstBlocked(task({ checks: unmade }))).toBe('D')
    expect(nodeMetaOf(task({ status: 'failed', checks: unmade, provider: 'claude' }))).toEqual({ kind: 'failed', name: 'D', unavailable: true })
    expect(nodeMetaOf(task({ status: 'failed', checks: failing, provider: 'claude' }))).toEqual({ kind: 'failed', name: 'Tests' })
  })

  it('a resumed round marks the check it runs now, and none when nothing is left to run', () => {
    const resumed = [check('Typecheck', 'passed'), { ...check('D', 'not-run'), skipped: true as const }, check('Tests', 'not-run')]
    expect(retryingCheckOf(task({ status: 'validating', checks: resumed, resumeAt: 'tests' }))?.name).toBe('Tests')
    // 5c final review M2: the skipped check was the last, so nothing of the round is left to run
    const last = [check('Typecheck', 'passed'), { ...check('D', 'not-run'), skipped: true as const }]
    expect(retryingCheckOf(task({ status: 'validating', checks: last, resumeAt: null }))).toBeNull()
    expect(nodeMetaOf(task({ status: 'validating', checks: last, resumeAt: null }))).toEqual({ kind: 'checking', retrying: null })
    // An id the round does not hold marks none rather than a check that is not running
    expect(retryingCheckOf(task({ status: 'validating', checks: resumed, resumeAt: 'gone' }))).toBeNull()
    expect(retryingCheckOf(task({ status: 'validating', checks: unmade }))?.name).toBe('D')
  })

  // 5c final review M1: a line that names the blocked check says when it could not be made, not that it failed
  it('the stopped and repairing lines say the check could not be made', () => {
    expect(nodeMetaOf(task({ status: 'failed', checks: unmade, convergence: conv({ stopped: true }) }))).toEqual({
      kind: 'stopped',
      failed: 'D',
      unavailable: true
    })
    expect(nodeMetaOf(task({ status: 'failed', checks: failing, convergence: conv({ stopped: true }) }))).toEqual({ kind: 'stopped', failed: 'Tests' })
    expect(nodeMetaOf(task({ checks: unmade, convergence: conv({ repairing: 'check-failure', repairs: 1 }) }))).toEqual({
      kind: 'repairing',
      repairs: 1,
      max: 3,
      failed: 'D',
      unavailable: true
    })
  })
})

describe('nodeMetaOf: an external review', () => {
  it('names the reviewer in place of the provider', () => {
    expect(nodeMetaOf(task({ provider: 'claude', externalReviewer: { id: 'ext_0a0b0c0d', name: 'Gemini CLI' } }))).toEqual({ kind: 'external-reviewer', name: 'Gemini CLI' })
  })
  it('names the provider when there is no reviewer', () => {
    expect(nodeMetaOf(task({ provider: 'claude' }))).toEqual({ kind: 'provider', provider: 'claude' })
  })
})

describe('nodeMetaOf: an external agent working a Task (Phase 5 A1)', () => {
  it('names the agent in place of the provider, and its id until the run reads its name', () => {
    expect(nodeMetaOf(task({ provider: 'claude', externalAgent: { id: 'ext_0a1b2c3d', name: 'OpenCode' } }))).toEqual({ kind: 'external-agent', name: 'OpenCode' })
    expect(nodeMetaOf(task({ provider: 'claude', externalAgent: { id: 'ext_0a1b2c3d', name: '' } }))).toEqual({ kind: 'external-agent', name: 'ext_0a1b2c3d' })
  })
  it('says the agent waits on the person while its permission request is open', () => {
    expect(
      nodeMetaOf(task({ provider: 'claude', externalAgent: { id: 'ext_0a1b2c3d', name: 'OpenCode' }, permissionAsk: { id: 'msg_1', question: 'Edit a', options: ['Yes', 'No'] } }))
    ).toEqual({ kind: 'permission-ask', name: 'OpenCode' })
  })
})

// PE-B part 2: a check that could not tell blocks a round as one that could not be made does, and says so
describe('a check that could not tell', () => {
  const unsure = [check('Typecheck', 'passed'), { ...check('Sonar', 'error'), unknown: true as const }, check('Tests', 'not-run')]

  it('is the blocked check of a failed or stopped Task, flagged as such', () => {
    expect(nodeMetaOf(task({ status: 'failed', checks: unsure, provider: 'claude' }))).toEqual({ kind: 'failed', name: 'Sonar', unavailable: true, unknown: true })
    expect(nodeMetaOf(task({ status: 'failed', checks: unsure, convergence: conv({ stopped: true }) }))).toEqual({ kind: 'stopped', failed: 'Sonar', unavailable: true, unknown: true })
  })
})
