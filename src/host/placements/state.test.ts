import { describe, expect, it } from 'vitest'
import { blockForReview, createJob, createTask, emptyState, startJobRun, type OrchState } from '../../core/orchestration/state'
import type { Dispatch, Gate, Message, PlacementEvidence, Task } from '../../core/orchestration/types'
import { evidenceOf, newsAfter, placedWork, placementStateOf, stateDigest } from './state'

const NOW = '2026-12-28T00:00:00.000Z'
const LATER = '2026-12-28T00:10:00.000Z'
const KEY = `plc_${'a'.repeat(32)}`
const BASE = 'b'.repeat(40)

/** The small Job an order becomes: one Task, one Run. */
const placed = (task: Partial<Task> = {}, over: Partial<OrchState> = {}, convergence?: { maxFixAttempts?: number }): OrchState => {
  const job = createJob(
    emptyState(),
    { objective: 'Fix the parser', cwd: '/p', projectId: 'prj_1', concurrency: 1, autoDispatch: true, placed: { key: KEY, from: 'laptop', base: BASE }, ...(convergence ? { convergence } : {}) },
    NOW
  )
  if (!job.ok) throw new Error(job.error)
  const def = createTask(job.state, { jobId: job.value.id, title: 'Fix the parser', spec: 's', deps: [], accountIds: ['acc_1'] }, NOW)
  if (!def.ok) throw new Error(def.error)
  const run = startJobRun(def.state, job.value.id, NOW)
  if (!run.ok) throw new Error(run.error)
  const s = run.state
  return {
    ...s,
    tasks: s.tasks.map((t) => (t.runId === run.value.id ? { ...t, ...task } : t)),
    placements: [{ key: KEY, jobId: job.value.id, at: NOW }],
    ...over
  }
}
const work = (s: OrchState) => placedWork(s, KEY)!
const withDispatch = (s: OrchState, over: Partial<Dispatch> = {}): OrchState => ({
  ...s,
  dispatches: [
    ...s.dispatches,
    {
      id: `dsp_${s.dispatches.length + 1}`, taskId: work(s).task!.id, accountId: 'acc_1', provider: 'claude', sessionId: `ses_${s.dispatches.length + 1}`, cwd: '/wt', specPath: '/spec',
      startedAt: NOW, workerState: 'ready', retained: false, ...over
    }
  ]
})
const gate = (s: OrchState, over: Partial<Gate> = {}): OrchState => ({
  ...s,
  gates: [{ id: 'gat_1', runId: work(s).run!.id, taskId: work(s).task!.id, question: 'Which one?', status: 'open', createdAt: NOW, ...over }]
})
const message = (s: OrchState, over: Partial<Message> = {}): OrchState => ({
  ...s,
  messages: [
    ...s.messages,
    { id: `msg_${s.messages.length + 1}`, runId: work(s).run!.id, type: 'status', dispatchId: 'dsp_1', subject: 'reading', body: 'the grammar', answered: false, createdAt: NOW, ...over }
  ]
})

const evidence = { outcome: 'x' } as unknown as PlacementEvidence
const look = (over: Partial<Parameters<typeof placementStateOf>[2]> = {}): Parameters<typeof placementStateOf>[2] => ({
  hold: null,
  blocked: () => false,
  evidence: () => evidence,
  ...over
})
const at = (s: OrchState, over: Partial<Parameters<typeof placementStateOf>[2]> = {}) => placementStateOf(s, KEY, look(over))

describe('what a remote says of one work order', () => {
  it('is working from the moment it was made, with no attempt yet', () => {
    expect(at(placed())).toEqual({ at: 'working' })
    expect(at(withDispatch(placed({ status: 'dispatched' })))).toEqual({ at: 'working' })
  })

  it('is held while this computer is short of something and no agent works', () => {
    const hold = { why: 'disk' as const, free: 1, keep: 5 }
    expect(at(placed(), { hold })).toEqual({ at: 'held', hold })
    expect(at(withDispatch(placed({ status: 'dispatched' })), { hold })).toEqual({ at: 'working' })
    // A repair waits with its attempt open and no session yet
    const repair = withDispatch(placed({ status: 'dispatched' }), { sessionId: 'pending:x', specPath: '', repair: 'check-failure' })
    expect(at(repair, { hold })).toEqual({ at: 'held', hold })
  })

  it('says that its worker’s screen waits for a person', () => {
    expect(at(withDispatch(placed({ status: 'dispatched' })), { blocked: (id) => id === 'ses_1' })).toEqual({ at: 'working', blocked: true })
  })

  it('counts the checks while they run, and the ones of the round before are not this round’s', () => {
    const passed = { configId: 'a', name: 'a', status: 'passed' as const }
    expect(at(placed({ status: 'validating', validateConfigIds: ['a', 'b'] }))).toEqual({ at: 'checking', done: 0, of: 2 })
    expect(at(placed({ status: 'validating', validateConfigIds: ['a', 'b'], checks: [passed] }))).toEqual({ at: 'checking', done: 0, of: 2 })
  })

  it('counts the repairs against how many there may be', () => {
    let s = placed({ status: 'dispatched' }, {}, { maxFixAttempts: 3 })
    s = withDispatch(s, { outcome: 'succeeded', endedAt: NOW })
    s = withDispatch(s, { repair: 'check-failure', outcome: 'succeeded', endedAt: NOW })
    s = withDispatch(s, { repair: 'check-failure' })
    expect(at(s)).toEqual({ at: 'repairing', n: 2, of: 3 })
  })

  it('is reviewing while a reviewer works', () => {
    expect(at(withDispatch(placed({ status: 'reviewing' }), { review: true }))).toEqual({ at: 'reviewing' })
  })

  it('is at a limit while its account waits, and works again once it was resumed', () => {
    const stop = { stoppedAt: NOW, reason: 'waiting' as const, resetsAt: LATER, fromAccountId: 'acc_1' }
    expect(at(withDispatch(placed({ status: 'dispatched' }), { resumes: [stop] }))).toEqual({ at: 'limit', until: LATER })
    expect(at(withDispatch(placed({ status: 'dispatched' }), { resumes: [{ ...stop, resumedAt: LATER }] }))).toEqual({ at: 'working' })
    expect(at(withDispatch(placed({ status: 'dispatched' }), { resumes: [{ stoppedAt: NOW, reason: 'switching', fromAccountId: 'acc_1' }] }))).toEqual({ at: 'working' })
  })

  it('asks a person what a Gate asks, and the coordinator what its worker asks', () => {
    expect(at(gate(placed({ status: 'blocked' }), { options: ['a', 'b'] }))).toEqual({
      at: 'question', questionId: 'gat_1', text: 'Which one?', options: ['a', 'b'], who: 'person'
    })
    // Its kind goes with it: the windows here put its options in the app's words
    expect(at(gate(placed({ status: 'blocked' }), { kind: 'convergence-exhausted' }))).toMatchObject({ kind: 'convergence-exhausted' })
    expect(at(gate(placed({ status: 'ready' }), { status: 'resolved' }))).toEqual({ at: 'working' })
    // The way out it names is a command of this computer: on the other one it would close the Task without its result
    const s = placed({ status: 'reviewing' })
    const held = blockForReview(s, { taskId: work(s).task!.id, reason: 'no reviewer' }, NOW)
    if (!held.ok) throw new Error(held.error)
    expect(at(held.state)).toEqual({ at: 'question', questionId: held.value.id, text: 'The review could not be run: no reviewer', who: 'person' })
    const asked = message(withDispatch(placed({ status: 'dispatched' })), { type: 'question', subject: 'Which?', body: 'Which one?', options: ['a'] })
    expect(at(asked)).toEqual({ at: 'question', questionId: 'msg_1', text: 'Which one?', options: ['a'], who: 'coordinator' })
    expect(at({ ...asked, messages: [{ ...asked.messages[0], answered: true, answerBody: 'a' }] })).toEqual({ at: 'working' })
  })

  it('is done when its Run is, with what came of it', () => {
    const over = { outcome: 'succeeded' as const, endedAt: LATER }
    expect(at(withDispatch(placed({ status: 'completed' }), over))).toEqual({ at: 'done', outcome: 'succeeded', evidence })
    expect(at(withDispatch(placed({ status: 'failed', consecutiveFailures: 3 }), { ...over, outcome: 'failed' }))).toEqual({ at: 'done', outcome: 'failed', evidence })
  })

  it('is done at the first failure: whether to try again is for the computer that handed it over', () => {
    const failed = withDispatch(placed({ status: 'failed', consecutiveFailures: 1 }), { outcome: 'failed', endedAt: LATER })
    expect(at(failed)).toEqual({ at: 'done', outcome: 'failed', evidence })
    // A person there tried again
    expect(at(withDispatch({ ...failed, tasks: failed.tasks.map((t) => ({ ...t, status: 'dispatched' as const })) }))).toEqual({ at: 'working' })
  })

  it('is stopped by whoever stopped it, there or here, and gone once it was deleted there', () => {
    const s = placed()
    // Its worker alone was stopped by a person there, which leaves the Task as it was; one that was lost is started again
    const ended = { endedAt: LATER, workerState: 'stopped' as const }
    expect(at(withDispatch(placed({ status: 'dispatched' }), { ...ended, closedBy: 'stop' }))).toEqual({ at: 'stopped', by: 'runtime' })
    expect(at(withDispatch(placed({ status: 'dispatched' }), ended))).toEqual({ at: 'working' })
    expect(at({ ...s, runs: s.runs.map((r) => ({ ...r, paused: true })) })).toEqual({ at: 'stopped', by: 'runtime' })
    expect(at({ ...s, placements: [{ ...s.placements![0], stoppedAt: NOW }] })).toEqual({ at: 'stopped', by: 'controller' })
    expect(at(placed({ status: 'failed', cancelled: { by: 'person', at: NOW, confirmed: true } }))).toEqual({ at: 'stopped', by: 'runtime' })
    expect(at({ ...s, jobs: [], runs: [], tasks: [] })).toEqual({ at: 'gone' })
    expect(placementStateOf(s, `plc_${'f'.repeat(32)}`, look())).toEqual({ at: 'gone' })
    expect(at({ ...s, placements: [{ ...s.placements![0], releasedAt: NOW }] })).toEqual({ at: 'gone' })
  })

  it('is of the Run the order started, whatever else a person there runs of the Job later', () => {
    const s = withDispatch(placed({ status: 'completed' }), { outcome: 'succeeded', endedAt: LATER })
    const again = startJobRun(s, s.jobs[0].id, LATER)
    if (!again.ok) throw new Error(again.error)
    expect(at(again.state)).toMatchObject({ at: 'done' })
  })
})

describe('whether a state is another than the one answered before', () => {
  it('is told by what changed for its reader, not by how much disk is free this second', () => {
    const held = (free: number) => stateDigest({ at: 'held', hold: { why: 'disk', free, keep: 5 } }, {})
    expect(held(1)).toBe(held(2))
    expect(held(1)).not.toBe(stateDigest({ at: 'held', hold: { why: 'memory', total: 1, available: 0, keepPercent: 5 } }, {}))
    expect(stateDigest({ at: 'working' }, { sessionId: 'a' })).not.toBe(stateDigest({ at: 'working' }, { sessionId: 'b' }))
  })
})

describe('what its worker said since', () => {
  it('is its status and its calls for help after the last one that was heard, each cut and the newest 200 kept', () => {
    let s = withDispatch(placed({ status: 'dispatched' }))
    s = message(s, { subject: 'one' })
    s = message(s, { type: 'heartbeat', subject: 'beat' })
    s = message(s, { type: 'escalation', subject: 'help', body: 'x'.repeat(5000) })
    s = message(s, { type: 'question', subject: 'q' })
    const all = newsAfter(s, KEY)
    expect(all.map((m) => m.subject)).toEqual(['one', 'help'])
    expect(all[1].body).toHaveLength(4096)
    expect(newsAfter(s, KEY, all[0].id).map((m) => m.subject)).toEqual(['help'])
    // An answer says to what, so that the one who gave it does not write it down twice
    expect(all[0]).not.toHaveProperty('replyTo')
    expect(newsAfter(message(s, { subject: 'answered', replyTo: 'msg_q' }), KEY).at(-1)).toMatchObject({ subject: 'answered', replyTo: 'msg_q' })
    expect(newsAfter(s, KEY, all[1].id)).toEqual([])
    for (let i = 0; i < 250; i++) s = message(s, { subject: `n${i}` })
    expect(newsAfter(s, KEY)).toHaveLength(200)
    expect(newsAfter(s, KEY).at(-1)?.subject).toBe('n249')
    expect(newsAfter(s, `plc_${'f'.repeat(32)}`)).toEqual([])
  })
})

describe('the evidence of finished work', () => {
  const facts = { runtimeId: 'rt_1', base: BASE, head: 'c'.repeat(40), changedPaths: ['a.ts'], limitations: [] }
  it('has the ids of this computer, the worker’s words, the checks and when it ran', () => {
    const s = withDispatch(
      placed({ status: 'completed', updatedAt: LATER, checks: [{ configId: 'seed:npm:test', name: 'test', status: 'passed', exitCode: 0, outputTail: 'ok', tests: { passed: 3, failed: 0, skipped: 0 }, summary: 'not sent' }] }),
      { outcome: 'succeeded', endedAt: LATER, report: 'Did it.' }
    )
    const w = work(s)
    expect(evidenceOf(s, { job: w.job!, run: w.run!, task: w.task! }, facts)).toEqual({
      runtimeId: 'rt_1', projectId: 'prj_1', jobId: w.job!.id, runId: w.run!.id, taskId: w.task!.id, revision: 1,
      base: BASE, head: 'c'.repeat(40), report: 'Did it.', changedPaths: ['a.ts'],
      checks: [{ configId: 'seed:npm:test', name: 'test', status: 'passed', exitCode: 0, outputTail: 'ok', tests: { passed: 3, failed: 0, skipped: 0 } }],
      startedAt: NOW, finishedAt: LATER, limitations: []
    })
  })

  it('brings what a check there found, and how many findings there were', () => {
    const diagnostics = [{ file: 'src/a.test.ts', line: 3, message: 'a > b', detail: 'expected 1', severity: 'error' as const }]
    const s = withDispatch(placed({ status: 'failed', updatedAt: LATER, checks: [{ configId: 'c', name: 'test', status: 'failed', exitCode: 1, diagnostics, diagnosticsTotal: 25 }] }), { outcome: 'failed', endedAt: LATER })
    const w = work(s)
    expect(evidenceOf(s, { job: w.job!, run: w.run!, task: w.task! }, facts).checks).toEqual([{ configId: 'c', name: 'test', status: 'failed', exitCode: 1, diagnostics, diagnosticsTotal: 25 }])
  })

  it('has the review’s verdict, and says so when none was given', () => {
    const issue = { severity: 'high' as const, title: 't', description: 'd', blocking: true }
    const reviewed = (task: Partial<Task>, outcome?: 'succeeded') => {
      const s = withDispatch(withDispatch(placed({ status: 'completed', ...task }), { outcome: 'succeeded', endedAt: NOW }), {
        review: true, provider: 'codex', accountId: 'acc_2', endedAt: LATER, ...(outcome ? { outcome } : {})
      })
      const w = work(s)
      return evidenceOf(s, { job: w.job!, run: w.run!, task: w.task! }, facts)
    }
    expect(reviewed({}, 'succeeded').review).toEqual({ reviewer: 'codex', verdict: 'accepted', blocking: 0, sameAgent: false, rounds: 1 })
    expect(reviewed({ reviewIssues: [issue] } as unknown as Partial<Task>, 'succeeded').review).toEqual({ reviewer: 'codex', verdict: 'rejected', blocking: 1, sameAgent: false, rounds: 1, issues: [issue] })
    const none = reviewed({})
    expect(none.review).toBeUndefined()
    expect(none.repairs).toBeUndefined()
    expect(none.limitations).toEqual(['the review gave no verdict'])
  })
})
