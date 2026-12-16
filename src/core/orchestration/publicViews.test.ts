// The Job, Run and brief Task views the reads answer with (and the public events carry, SDK 1d).
import { describe, it, expect } from 'vitest'
import { briefTask, carryExternalUsage, externalUsageOf, runTokensOf, runView, taskTokensOf, type SpentTokens } from './publicViews'
import { emptyState, type OrchState } from './state'
import type { Dispatch, Gate, JobRun, Task } from './types'
import type { ModelBinding } from '../modelProfiles/types'

const task = (spec: string): Task => ({
  id: 't1',
  runId: 'run_1',
  title: 't',
  spec,
  deps: [],
  status: 'ready',
  consecutiveFailures: 0,
  createdAt: 'T',
  updatedAt: 'T'
})

describe('briefTask', () => {
  it('collapses whitespace and cuts the spec at 160 characters, marking the cut', () => {
    const long = `line one\n\n  line two\t${'x'.repeat(200)}`
    const out = briefTask(task(long))
    expect(out.spec).toBe(long.replace(/\s+/g, ' ').slice(0, 160))
    expect(out.spec_truncated).toBe(true)
    expect(out.id).toBe('t1')
  })

  it('marks a short spec as whole', () => {
    expect(briefTask(task('a  b'))).toMatchObject({ spec: 'a b', spec_truncated: false })
  })
})

describe('runView — GitHub lifecycle (G1)', () => {
  const policy = { ci: { mode: 'required' as const }, autoRerunInfrastructureFailures: true, maxInfrastructureReruns: 2, ciWaitMinutes: 90 }
  const runOf = { id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: 'T' }
  // GitHub lifecycle G3c2: the Run's state follows its lifecycle Task
  it('carries the lifecycle Task’s state in github', () => {
    const lifecycleTask = { id: 'tsk_l', runId: runOf.id, kind: 'lifecycle' as const, title: 'GitHub', spec: 's', deps: [], status: 'validating' as const, consecutiveFailures: 0, createdAt: 'T', updatedAt: 'T' }
    const s = { ...emptyState(), jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: 'T', github: policy }], runs: [runOf], tasks: [lifecycleTask] }
    expect(runView(s, runOf).github).toMatchObject({ state: 'pr-ready' })
    const reviewing = { ...s, tasks: [{ ...lifecycleTask, status: 'reviewing' as const }] }
    expect(runView(reviewing, runOf).github).toMatchObject({ state: 'reviewing' })
  })

  // Final review M2: which Task, which question and which Dispatch the Run's state reads
  describe('reads the Run’s latest lifecycle Task and the question open on it', () => {
    const lifecycleTask: Task = { id: 'tsk_l', runId: runOf.id, kind: 'lifecycle', title: 'GitHub', spec: 's', deps: [], status: 'validating', consecutiveFailures: 0, createdAt: 'T2', updatedAt: 'T2' }
    const gate = (over: Partial<Gate>): Gate => ({ id: 'g1', runId: runOf.id, taskId: 'tsk_l', question: 'q', status: 'open', createdAt: 'T', ...over })
    const stateWith = (over: Partial<OrchState>): OrchState => ({
      ...emptyState(),
      jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: 'T', github: policy }],
      runs: [runOf],
      tasks: [lifecycleTask],
      ...over
    })
    const rows: [string, Partial<OrchState>, string][] = [
      ['a question answered earlier holds nothing', { gates: [gate({ status: 'resolved', resolution: 'wait' })] }, 'pr-ready'],
      ['a question open on another Task of the Run is not this one’s', { gates: [gate({ taskId: 'tsk_other' })] }, 'pr-ready'],
      ['a question open on it', { tasks: [{ ...lifecycleTask, status: 'blocked' }], gates: [gate({ kind: 'github-no-ci' })] }, 'waiting-for-user'],
      ['its budget ran out', { tasks: [{ ...lifecycleTask, status: 'blocked' }], gates: [gate({ kind: 'convergence-exhausted' })] }, 'exhausted'],
      [
        'an earlier lifecycle Task failed, the latest validates',
        { tasks: [{ ...lifecycleTask, id: 'tsk_old', status: 'failed', createdAt: 'T1' }, lifecycleTask] },
        'pr-ready'
      ],
      ['a repair whose worker is gone, no Dispatch open', { tasks: [{ ...lifecycleTask, status: 'dispatched' }] }, 'repairing'],
      // G4: the question past the rerun budget
      ['a question offering a CI rerun', { tasks: [{ ...lifecycleTask, status: 'blocked' }], gates: [gate({ kind: 'github-ci-outside', options: ['rerun', 'wait', 'mark-failed'] })] }, 'ci-infrastructure-failure']
    ]
    it.each(rows)('%s', (_name, over, state) => {
      expect(runView(stateWith(over), runOf).github).toMatchObject({ state })
    })
  })

  // GitHub lifecycle G5b: a completed lifecycle Task lets the record speak, merge-ready included
  it('carries merge-ready once the lifecycle Task completed', () => {
    const H = 'e'.repeat(40)
    const gs = {
      binding: { repository: 'o/r', number: 12, url: 'https://github.com/o/r/pull/12', baseBranch: 'develop', headBranch: 'u/a', createdByAstera: true, boundAt: 'T' },
      headSha: H,
      pr: { state: 'open' as const, isDraft: true, baseBranch: 'develop' },
      ci: { sha: H, basis: 'all-reported' as const, verdict: 'passed' as const, changedAt: 'T', checks: [] },
      mergeReady: { pullRequestNumber: 12, headSha: H, localChecksPassed: true, requiredCiPassed: true, reviewPassed: true, unresolvedQuestions: 0, ciChecks: [], evaluatedAt: 'T' },
      log: [],
      seq: 0
    }
    const run = { ...runOf, githubState: gs }
    const done: Task = { id: 'tsk_l', runId: runOf.id, kind: 'lifecycle', title: 'GitHub', spec: 's', deps: [], status: 'completed', consecutiveFailures: 0, createdAt: 'T', updatedAt: 'T' }
    const s = { ...emptyState(), jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: 'T', github: policy }], runs: [run], tasks: [done] }
    expect(runView(s, run).github).toMatchObject({ state: 'merge-ready', mergeReady: { headSha: H, evaluatedAt: 'T' } })
  })

  it('carries github for a lifecycle Job’s Run, and nothing for any other', () => {
    const lifecycle = { ...emptyState(), jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: 'T', github: policy }], runs: [runOf] }
    expect(runView(lifecycle, runOf).github).toEqual({ state: 'unbound' })
    const plain = { ...emptyState(), jobs: [{ id: 'job_1', objective: 'o', cwd: 'D:/p', createdAt: 'T' }], runs: [runOf] }
    expect(runView(plain, runOf)).not.toHaveProperty('github')
  })
})

// Observe mode design §10: the tokens a Task's and a Run's sessions used, from what the Host kept per session
describe('taskTokensOf and runTokensOf', () => {
  const t = (id: string, runId: string): Task => ({ ...task('s'), id, runId })
  const d = (id: string, taskId: string, sessionId: string): Dispatch => ({
    id,
    taskId,
    provider: 'claude',
    accountId: 'acc1',
    sessionId,
    cwd: 'D:/p',
    specPath: 'D:/p/spec.md',
    startedAt: 'T',
    workerState: 'ready',
    retained: false
  })
  const s: OrchState = {
    ...emptyState(),
    runs: [
      { id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: 'T' },
      { id: 'run_2', jobId: 'job_1', ordinal: 2, createdAt: 'T' }
    ],
    tasks: [t('t1', 'run_1'), t('t2', 'run_1'), t('t3', 'run_2')],
    // A roll moved d1 onto sess_b; d2 is t1's retry; d3 is t2's
    dispatches: [d('d1', 't1', 'sess_b'), d('d2', 't1', 'sess_c'), d('d3', 't2', 'sess_d'), d('d4', 't3', 'sess_e')]
  }
  const spent: SpentTokens[] = [
    { sessionId: 'sess_a', dispatchId: 'd1', input: 100, output: 10 },
    { sessionId: 'sess_b', dispatchId: 'd1', input: 50, output: 5 },
    { sessionId: 'sess_c', dispatchId: 'd2', input: 7, output: 1 },
    { sessionId: 'sess_d', dispatchId: 'd3', input: 1000, output: 100 },
    { sessionId: 'sess_e', dispatchId: 'd4', input: 9, output: 9 },
    { sessionId: 'sess_k', coordinatorOf: 'run_1', input: 300, output: 30 },
    { sessionId: 'sess_l', coordinatorOf: 'run_1', input: 3, output: 3 },
    { sessionId: 'sess_x', dispatchId: 'gone', input: 5, output: 5 }
  ]

  // Review Focus 5: a rolled Dispatch's two sessions are each counted once, beside the Task's other attempt
  it('sums a Task’s Dispatches, both sessions of a rolled one once each', () => {
    expect(taskTokensOf(s, 't1', spent)).toEqual({ input: 157, output: 16, total: 173 })
    expect(taskTokensOf(s, 't2', spent)).toEqual({ input: 1000, output: 100, total: 1100 })
  })

  // The coordinator's sessions are no Task's: kept apart, so the Run's total stays the sum of its Tasks (design §10)
  it('sums a Run’s Tasks, and its coordinator’s sessions apart', () => {
    expect(runTokensOf(s, 'run_1', spent)).toEqual({
      tokens: { input: 1157, output: 116, total: 1273 },
      coordinatorTokens: { input: 303, output: 33, total: 336 }
    })
    expect(runTokensOf(s, 'run_2', spent)).toEqual({ tokens: { input: 9, output: 9, total: 18 } })
  })

  it('leaves out what nothing was read for, rather than a 0', () => {
    expect(taskTokensOf(s, 't3', [])).toBeUndefined()
    expect(taskTokensOf(s, 'nope', spent)).toBeUndefined()
    expect(runTokensOf(s, 'run_2', [])).toEqual({})
    expect(runTokensOf(s, 'run_1', [{ sessionId: 'sess_k', coordinatorOf: 'run_1', input: 1, output: 2 }])).toEqual({
      coordinatorTokens: { input: 1, output: 2, total: 3 }
    })
  })
})

/** The key of a run on no model profile (model profiles design 3.9): never another model's, never zeros. */
const UNKNOWN = { modelProviderId: 'unknown', modelId: null, modelProfileId: null, runtimeId: 'local', billingKind: 'unknown' } as const
const GPT: ModelBinding = {
  profileId: 'mp_0123456789ab',
  revision: 2,
  name: 'GPT OSS',
  modelProviderId: 'ollama',
  modelId: 'gpt-oss:20b',
  baseUrl: 'http://127.0.0.1:11434',
  runtimeId: 'local',
  billingKind: 'local',
  authKind: 'local-no-auth'
}

// Universal agents Task 21c: what external agents reported, per agent, apart from every account's tokens
describe('externalUsageOf', () => {
  const t = (id: string, runId: string): Task => ({ ...task('s'), id, runId })
  const d = (id: string, taskId: string, over: Partial<Dispatch> = {}): Dispatch => ({
    id, taskId, provider: 'claude', accountId: '', sessionId: `acp:${id}`, cwd: 'D:/p', specPath: 'D:/p/spec.md', startedAt: 'T', workerState: 'ready', retained: false, ...over
  })
  const s: OrchState = {
    ...emptyState(),
    runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: 'T' }, { id: 'run_2', jobId: 'job_1', ordinal: 2, createdAt: 'T' }],
    tasks: [t('t1', 'run_1'), t('t2', 'run_2')],
    dispatches: [
      d('d1', 't1', { externalUsage: { agentId: 'ext_a', tokens: { input: 10, output: 2 }, cost: { amount: 0.25, currency: 'USD' } } }),
      d('d2', 't1', { externalUsage: { agentId: 'ext_a', tokens: { input: 5, total: 7 }, cost: { amount: 0.5, currency: 'USD' } } }),
      d('d3', 't1', { externalUsage: { agentId: 'ext_b', context: { used: 40, size: 100 } } }),
      d('d4', 't1', { externalAgent: { id: 'ext_a', name: 'A' } }),
      d('d5', 't2', { externalUsage: { agentId: 'ext_a', tokens: { input: 99 } } })
    ]
  }
  it('sums per agent the units each reported, counting only the attempts that reported, one currency at a time', () => {
    expect(externalUsageOf(s, 'run_1')).toEqual([
      { agentId: 'ext_a', ...UNKNOWN, attempts: 2, tokens: { input: 15, output: 2, total: 7 }, costs: [{ currency: 'USD', amount: 0.75 }] },
      { agentId: 'ext_b', ...UNKNOWN, attempts: 1 }
    ])
  })
  it('is undefined for a Run none of whose attempts reported usage, never zeros', () => {
    expect(externalUsageOf(s, 'run_3')).toBeUndefined()
    expect(externalUsageOf({ ...s, dispatches: [d('d9', 't1')] }, 'run_1')).toBeUndefined()
  })

  // Model profiles design 3.9: one row per agent, model provider, model, model profile and runtime
  it('gives two Dispatches of one agent on two profiles two totals, and one without a binding the unknown row', () => {
    const qwen: ModelBinding = { ...GPT, profileId: 'mp_aaaaaaaaaaaa', name: 'Qwen', modelId: 'qwen3:4b', revision: 1 }
    const on = {
      ...s,
      dispatches: [
        d('d1', 't1', { modelBinding: GPT, externalUsage: { agentId: 'ext_a', tokens: { input: 10 } } }),
        d('d2', 't1', { modelBinding: qwen, externalUsage: { agentId: 'ext_a', tokens: { input: 3 } } }),
        d('d3', 't1', { modelBinding: GPT, externalUsage: { agentId: 'ext_a', tokens: { input: 5, output: 1 } } }),
        d('d4', 't1', { externalUsage: { agentId: 'ext_a', tokens: { input: 1 } } })
      ]
    }
    expect(externalUsageOf(on, 'run_1')).toEqual([
      { agentId: 'ext_a', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', modelProfileId: GPT.profileId, runtimeId: 'local', billingKind: 'local', attempts: 2, tokens: { input: 15, output: 1 } },
      { agentId: 'ext_a', modelProviderId: 'ollama', modelId: 'qwen3:4b', modelProfileId: 'mp_aaaaaaaaaaaa', runtimeId: 'local', billingKind: 'local', attempts: 1, tokens: { input: 3 } },
      { agentId: 'ext_a', ...UNKNOWN, attempts: 1, tokens: { input: 1 } }
    ])
  })

  it('reads a carried row stored before model profiles, with only the old fields, as the unknown key', () => {
    const old = { agentId: 'ext_a', attempts: 2, tokens: { input: 4 }, costs: [{ currency: 'USD', amount: 0.25 }] } as unknown as NonNullable<JobRun['externalUsageCarried']>[number]
    const carried: OrchState = { ...s, runs: [{ ...s.runs[0], externalUsageCarried: [old] }, s.runs[1]], dispatches: [d('d1', 't1', { externalUsage: { agentId: 'ext_a', tokens: { input: 1 } } })] }
    expect(externalUsageOf(carried, 'run_1')).toEqual([{ agentId: 'ext_a', ...UNKNOWN, attempts: 3, tokens: { input: 5 }, costs: [{ currency: 'USD', amount: 0.25 }] }])
  })
})

describe('carryExternalUsage', () => {
  const dsp = (id: string, usage?: Dispatch['externalUsage']): Dispatch =>
    ({ id, taskId: 't1', provider: 'claude', accountId: '', sessionId: `acp:${id}`, cwd: '.', specPath: '', startedAt: 'T', workerState: 'ready', retained: false, ...(usage ? { externalUsage: usage } : {}) }) as Dispatch
  const s: OrchState = {
    ...emptyState(),
    runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: 'T' }],
    tasks: [{ ...task('s'), id: 't1', runId: 'run_1' }]
  }
  it('folds a removed Dispatch’s usage into its Run, adds to an earlier carry, and externalUsageOf counts it with the live ones', () => {
    const gone = dsp('d1', { agentId: 'ext_a', tokens: { input: 4 }, cost: { amount: 0.25, currency: 'USD' } })
    const once = carryExternalUsage(s, [gone])
    expect(once.runs[0].externalUsageCarried).toEqual([{ agentId: 'ext_a', ...UNKNOWN, attempts: 1, tokens: { input: 4 }, costs: [{ currency: 'USD', amount: 0.25 }] }])
    const twice = carryExternalUsage(once, [dsp('d2', { agentId: 'ext_a', cost: { amount: 0.5, currency: 'USD' } })])
    const live = { ...twice, dispatches: [dsp('d3', { agentId: 'ext_a', cost: { amount: 1, currency: 'USD' } })] }
    expect(externalUsageOf(live, 'run_1')).toEqual([{ agentId: 'ext_a', ...UNKNOWN, attempts: 3, tokens: { input: 4 }, costs: [{ currency: 'USD', amount: 1.75 }] }])
  })
  it('carries a removed Dispatch under the profile it ran on', () => {
    const gone = { ...dsp('d1', { agentId: 'ext_a', tokens: { input: 4 } }), modelBinding: GPT }
    expect(carryExternalUsage(s, [gone]).runs[0].externalUsageCarried).toEqual([
      { agentId: 'ext_a', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', modelProfileId: GPT.profileId, runtimeId: 'local', billingKind: 'local', attempts: 1, tokens: { input: 4 } }
    ])
  })
  it('leaves the state alone when nothing removed reported usage, and hides the carry from the Run view', () => {
    expect(carryExternalUsage(s, [dsp('d1')])).toBe(s)
    const carried = carryExternalUsage(s, [dsp('d1', { agentId: 'ext_a', tokens: { input: 1 } })])
    expect(runView(carried, carried.runs[0])).not.toHaveProperty('externalUsageCarried')
  })
})
