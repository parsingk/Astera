import { describe, expect, it } from 'vitest'
import type { AsteraEvent } from '../publicContract'
import { activityRows, type ActivityFrom } from './phoneActivity'

let n = 0
const event = (type: string, over: object = {}): AsteraEvent => ({ id: `ev_${++n}`, type, sequence: n, occurredAt: `at ${n}`, projectId: 'p', payload: {}, ...over }) as unknown as AsteraEvent
const ofJob = (type: string, over: object = {}): AsteraEvent => event(type, { jobId: 'j1', runId: 'r1', ...over })
const asks = (gate: string, over: object = {}): AsteraEvent => ofJob('question.created', { payload: { id: gate }, ...over })
const ends = (sessionId: string): AsteraEvent => event('session.turn_ended', { sessionId })
const turn = (sessionId: string, prompt: string | null, over: object = {}): AsteraEvent => event('session.input_needed', { sessionId, payload: { session: { id: sessionId }, prompt }, ...over })

const rows = (events: AsteraEvent[], over: Partial<ActivityFrom> = {}): ReturnType<typeof activityRows> =>
  activityRows({
    events,
    jobs: new Map([['j1', { id: 'j1', runId: 'r1' }], ['j2', { id: 'j2', runId: 'r2' }]] as const),
    sessions: new Map([['s1', { id: 's1', alive: true, state: 'waiting' as const }]]),
    attemptOf: () => undefined,
    asking: () => false,
    gate: () => ({ status: 'open' }),
    limit: 50,
    ...over
  })
const told = (events: AsteraEvent[], over: Partial<ActivityFrom> = {}): unknown[] => rows(events, over).map((r) => [r.what, r.stands])

describe('activityRows', () => {
  it('has one row for a Job, of its latest event', () => {
    const [, failed] = [ofJob('run.completed'), ofJob('run.failed')]
    expect(rows([ofJob('run.completed'), failed, ofJob('task.started')])).toEqual([{ id: failed.id, at: failed.occurredAt, what: 'failed', stands: 'open', job: { id: 'j1', runId: 'r1' } }])
  })
  it('has the newest first, and no more than asked for', () => {
    const events = [ofJob('run.completed'), ends('s1'), ofJob('run.failed', { jobId: 'j2', runId: 'r2' })]
    expect(rows(events).map((r) => r.job ?? r.session)).toMatchObject([{ id: 'j2' }, { id: 's1' }, { id: 'j1' }])
    expect(rows(events, { limit: 2 })).toHaveLength(2)
  })
  it('leaves out no question that still waits for what happened after it', () => {
    const asked = asks('g')
    const events = [asked, ofJob('run.failed', { jobId: 'j2', runId: 'r2' }), ends('s1')]
    expect(rows(events, { limit: 2 }).map((r) => r.what)).toEqual(['replied', 'asks'])
    expect(rows(events, { limit: 2, gate: () => ({ status: 'resolved', resolution: 'x' }) }).map((r) => r.what)).toEqual(['replied', 'failed'])
  })
  it('says of a question that it is open, was answered, or is over with no answer', () => {
    expect(told([asks('g')])).toEqual([['asks', 'open']])
    expect(told([asks('g')], { gate: () => ({ status: 'resolved', resolution: 'the first' }) })).toEqual([['asks', 'answered']])
    for (const gate of [{ status: 'resolved' as const }, { status: 'resolved' as const, resolution: 'superseded' }, undefined]) expect(told([asks('g')], { gate: () => gate })).toEqual([['asks', 'over']])
  })
  it('keeps the question that still waits in front of whatever came after it', () => {
    const first = asks('g1')
    const [row, ...others] = rows([first, asks('g2'), ofJob('session.limit_waiting', { sessionId: 'w' })], { gate: (id) => (id === 'g1' ? { status: 'open' } : { status: 'resolved', resolution: 'x' }) })
    expect([row.id, row.what, row.stands, others]).toEqual([first.id, 'asks', 'open', []])
  })
  it('says of a prompt that it is open while its session needs something', () => {
    const session = (over: object): Partial<ActivityFrom> => ({ sessions: new Map([['s1', { id: 's1', alive: true, state: 'working' as const, ...over }]]) })
    expect(told([turn('s1', 'permission')], session({ needs: 'permission' }))).toEqual([['asks', 'open']])
    expect(told([turn('s1', 'permission')], session({}))).toEqual([['asks', 'answered']])
    expect(told([turn('s1', 'question')], session({ alive: false }))).toEqual([['asks', 'over']])
  })
  it('gives what a Task’s own session does to its Job, and the end of its turn to nobody', () => {
    const attemptOf = (id: string): ReturnType<ActivityFrom['attemptOf']> => (id === 'w' ? { jobId: 'j1' } : undefined)
    const prompt = turn('w', 'permission')
    expect(rows([prompt, ends('w')], { attemptOf, sessions: new Map([['w', { id: 'w', alive: true, state: 'waiting', needs: 'permission' }]]) })).toEqual([
      { id: prompt.id, at: prompt.occurredAt, what: 'asks', stands: 'open', job: { id: 'j1', runId: 'r1' } }
    ])
    expect(rows([ends('w')], { attemptOf })).toEqual([])
  })
  it('takes a prompt for answered where the attempt went on to its end, and for over where it was stopped', () => {
    expect(told([turn('w', 'permission')], { attemptOf: () => ({ jobId: 'j1', outcome: 'succeeded' }) })).toEqual([['asks', 'answered']])
    expect(told([turn('w', 'permission')], { attemptOf: () => ({ jobId: 'j1', endedAt: 'x', closedBy: 'stop' }) })).toEqual([['asks', 'over']])
  })
  it('says of an agent with no session of its own here what its Task is asked', () => {
    const e = turn('acp', 'permission', { jobId: 'j1', taskId: 't1', runId: 'r1' })
    expect(told([e], { attemptOf: () => ({ jobId: 'j1' }), asking: (id) => id === 'acp' })).toEqual([['asks', 'open']])
    expect(told([e], { attemptOf: () => ({ jobId: 'j1' }) })).toEqual([['asks', 'answered']])
  })
  it('says of a limit that it is over once nothing stops the agent', () => {
    const e = event('session.limit_waiting', { sessionId: 's1' })
    expect(told([e], { sessions: new Map([['s1', { id: 's1', alive: true, state: 'waiting', limit: {} }]]) })).toEqual([['limit', 'open']])
    expect(told([e])).toEqual([['limit', 'over']])
    const w = event('session.limit_waiting', { sessionId: 'w' })
    expect(told([w], { attemptOf: () => ({ jobId: 'j1' }), jobs: new Map([['j1', { id: 'j1', limit: {} }]]) })).toEqual([['limit', 'open']])
  })
  it('says of an ended Run that it is over once a later one began', () => {
    expect(told([ofJob('run.failed')], { jobs: new Map([['j1', { id: 'j1', runId: 'r9' }]]) })).toEqual([['failed', 'over']])
  })
  it('says that a session answered, and that it goes on with another account', () => {
    expect(told([ends('s1')])).toEqual([['replied', 'open']])
    expect(told([event('session.account_switched', { sessionId: 's1' })])).toEqual([['switched', 'open']])
  })
  it('has no row for what is gone, nor for a waiting nobody can name', () => {
    expect(rows([turn('s1', null)])).toEqual([])
    expect(rows([ofJob('run.completed', { jobId: 'gone' }), turn('gone', 'permission')])).toEqual([])
  })
})
