import { describe, expect, it } from 'vitest'
import { permissionText } from '../orchestration/exec/permissionText'
import type { Dispatch } from '../orchestration/types'
import type { JobRow, JobTask } from '../types'
import { jobGlance, lastLine, resultGlance, sessionGlance, taskGlances, type GlanceFrom } from './phoneGlance'

const task = (over: Partial<JobTask> = {}): JobTask => ({ id: 't', title: 'Task', status: 'ready', openGates: 0, ...over })
const row = (tasks: JobTask[], over: Partial<JobRow> = {}): JobRow =>
  ({ id: 'job_1', objective: 'o', outcome: 'running', done: 0, total: tasks.length, eventCount: 0, sharesProjectFolder: false, tasks, ...over }) as JobRow
const all: GlanceFrom = { namesOnly: false, markOf: () => undefined, askedAt: () => undefined, attemptsOf: () => [], staleOf: () => false }
const names: GlanceFrom = { ...all, namesOnly: true }
const attempt = (over: Partial<Dispatch> = {}): Dispatch => ({ id: 'd', taskId: 't', provider: 'claude', startedAt: '1', workerState: 'stopped', ...over }) as Dispatch
const gate = (question: string, over = {}): Partial<JobTask> => ({ gate: { id: 'g', question, ...over }, openGates: 1 })

describe('resultGlance', () => {
  const o = { markOf: (id: string) => (id === 'x' ? 'copilot' : undefined) }
  const review = (over: Partial<Dispatch> = {}): Dispatch => attempt({ review: true, startedAt: '6', ...over })
  it('says who did the work, over how long, and who reviewed it', () => {
    const tries = [attempt({ startedAt: '1', endedAt: '2', superseded: true }), attempt({ startedAt: '3', endedAt: '4' }), attempt({ startedAt: '5', endedAt: '7', provider: 'codex' }), review({ provider: 'claude' })]
    expect(resultGlance({}, tries, 1, o)).toEqual({ agent: 'codex', startedAt: '3', endedAt: '7', reviewedBy: { agent: 'claude' } })
  })
  it('names the agents whose provider stands for another', () => {
    const tries = [attempt({ externalAgent: { id: 'x', name: 'Copilot' } }), review({ externalReviewer: { id: 'y', name: 'Goose' } })]
    expect(resultGlance({}, tries, 1, o)).toEqual({ agent: 'Copilot', mark: 'copilot', startedAt: '1', reviewedBy: { agent: 'Goose' } })
    expect(resultGlance({ placement: { provider: 'codex' } }, [attempt()], 1, o)).toEqual({ agent: 'codex', startedAt: '1' })
  })
  it('counts from when it was sent back, and not the days between', () => {
    const tries = [attempt({ startedAt: '1', endedAt: '2' }), attempt({ startedAt: '7', endedAt: '8', revision: 2 }), attempt({ startedAt: '8', endedAt: '9', revision: 2 })]
    expect(resultGlance({}, tries, 2, o)).toEqual({ agent: 'claude', startedAt: '7', endedAt: '9' })
    expect(resultGlance({}, tries, 1, o)).toEqual({ agent: 'claude', startedAt: '1', endedAt: '2' })
  })
  it('names the reviewer of the asked revision alone, the last of them', () => {
    const tries = [attempt(), review({ provider: 'claude' }), review({ provider: 'codex' }), attempt({ revision: 2 }), review({ revision: 2, externalReviewer: { id: 'x', name: 'Copilot' } })]
    expect(resultGlance({}, tries, 1, o)).toMatchObject({ reviewedBy: { agent: 'codex' } })
    expect(resultGlance({}, tries, 2, o)).toMatchObject({ reviewedBy: { agent: 'Copilot', mark: 'copilot' } })
    expect(resultGlance({}, tries.slice(0, 1), 1, o)).not.toHaveProperty('reviewedBy')
  })
})

describe('jobGlance', () => {
  it('says which agent works on it, and on what', () => {
    expect(jobGlance(row([task({ title: 'one', status: 'completed' }), task({ title: 'two', status: 'dispatched', provider: 'codex' }), task({ title: 'three', status: 'dispatched', provider: 'claude' })]), undefined, all)).toEqual({ agent: 'codex', now: 'two' })
  })
  it('names an external agent and an external reviewer, whose provider stands for another', () => {
    expect(jobGlance(row([task({ provider: 'claude', externalAgent: { id: 'x', name: 'Copilot' } })]), undefined, all).agent).toBe('Copilot')
    expect(jobGlance(row([task({ provider: 'claude', externalReviewer: { id: 'x', name: 'Goose' } })]), undefined, all).agent).toBe('Goose')
  })
  it('names the agent of another computer by what runs there', () => {
    expect(jobGlance(row([task({ provider: 'claude', computer: { name: 'mini', provider: 'codex' } })]), undefined, all).agent).toBe('codex')
  })
  it('does not call an ended Task of another computer worked on', () => {
    expect(jobGlance(row([task({ title: 'one', status: 'completed', computer: { name: 'mini', provider: 'codex' } })]), undefined, all)).toEqual({})
  })
  it('is at a Task whose checks run, with no agent', () => {
    expect(jobGlance(row([task({ title: 'one', status: 'validating' })]), undefined, all)).toEqual({ now: 'one' })
  })
  it('is stopped by a usage limit where every agent of it is, and works where another goes on', () => {
    const stopped = task({ id: 'a', title: 'one', status: 'dispatched', provider: 'claude', waiting: { accountId: 'x', reason: 'waiting', resetsAt: '9' } })
    const unsaid = task({ title: 'two', status: 'dispatched', provider: 'claude', waiting: { accountId: 'x', reason: 'waiting' } })
    expect(jobGlance(row([stopped]), undefined, all)).toEqual({ agent: 'claude', now: 'one', limit: { resetsAt: '9' } })
    expect(jobGlance(row([unsaid]), undefined, all)).toEqual({ agent: 'claude', now: 'two', limit: {} })
    expect(jobGlance(row([stopped, task({ title: 'three', status: 'dispatched', provider: 'codex' })]), undefined, all)).toEqual({ agent: 'codex', now: 'three' })
    // It goes on with another account in a moment
    expect(jobGlance(row([{ ...stopped, waiting: { accountId: 'x', reason: 'switching' } }]), undefined, all)).toEqual({ agent: 'claude', now: 'one' })
    expect(taskGlances([{ ...stopped, waiting: { accountId: 'x', reason: 'switching' } }], all)[0]).not.toHaveProperty('limit')
  })
  it('says of finished work that its code changed after its checks', () => {
    const over = [task({ id: 'a', status: 'completed' }), task({ id: 'b', status: 'completed' })]
    const run = { id: 'r', createdAt: '1', endedAt: '2' }
    const stale = { ...all, staleOf: (id: string) => id === 'b' }
    expect(jobGlance(row(over), run, stale)).toMatchObject({ stale: true })
    expect(jobGlance(row(over), run, all)).not.toHaveProperty('stale')
    expect(taskGlances(over, stale).map((t) => t.stale)).toEqual([undefined, true])
    // One that goes on is checked again when it ends
    expect(jobGlance(row(over), { id: 'r', createdAt: '1' }, stale)).not.toHaveProperty('stale')
  })
  it('does not call the Task Astera itself added what it is at', () => {
    expect(jobGlance(row([task({ title: 'GitHub', status: 'validating', lifecycle: {} })]), undefined, all)).toEqual({})
  })

  it('needs a permission before an answer, and an answer before a reply', () => {
    const input = task({ provider: 'claude', needsPerson: { kind: 'input' } })
    const question = task(gate('which?'))
    const permission = task({ provider: 'claude', permissionAsk: { id: 'p', question: permissionText('en', 'Goose', { title: 'npm test', kind: 'execute' }) } })
    expect(jobGlance(row([input]), undefined, all).needs).toBe('input')
    expect(jobGlance(row([input, question]), undefined, all)).toMatchObject({ needs: 'answer', ask: 'which?' })
    expect(jobGlance(row([input, question, permission]), undefined, all)).toMatchObject({ needs: 'permission', ask: 'npm test' })
  })
  it('takes the prompts of a terminal too, which say nothing of what they ask', () => {
    for (const [kind, needs] of [['permission', 'permission'], ['question', 'answer']] as const) {
      const g = jobGlance(row([task({ provider: 'claude', needsPerson: { kind } })]), undefined, all)
      expect(g.needs).toBe(needs)
      expect(g).not.toHaveProperty('ask')
    }
  })
  it('gives the text of the first of a kind that has one', () => {
    expect(jobGlance(row([task({ provider: 'claude', needsPerson: { kind: 'question' } }), task(gate('first?')), task(gate('second?'))]), undefined, all)).toMatchObject({ needs: 'answer', ask: 'first?' })
  })
  it('names what is asked, so that it can be answered: the thing whose words it gives', () => {
    const asks = (...tasks: JobTask[]) => jobGlance(row(tasks), undefined, all).asks
    const prompt = task({ provider: 'claude', sessionId: 's', needsPerson: { kind: 'permission' } })
    const permission = task({ provider: 'claude', sessionId: 's2', permissionAsk: { id: 'm', question: 'run npm?' } })
    expect(asks(task(gate('which?')))).toEqual({ question: 'g' })
    expect(asks(permission)).toEqual({ question: 'm' })
    expect(asks(prompt)).toEqual({ session: 's' })
    // The one with words is the one shown, whichever comes first
    expect(asks(prompt, permission)).toEqual({ question: 'm' })
    expect(asks(task(gate('which?')), prompt)).toEqual({ session: 's' })
    expect(asks(task({ provider: 'claude', needsPerson: { kind: 'input' } }))).toBeUndefined()
    expect(asks(task())).toBeUndefined()
    expect(taskGlances([prompt], all)[0].asks).toEqual({ session: 's' })
  })
  it('gives no text to a phone of names only, and at most 500 characters to another', () => {
    expect(jobGlance(row([task(gate('which?'))]), undefined, names)).toEqual({ needs: 'answer', asks: { question: 'g' } })
    expect(jobGlance(row([task(gate('x'.repeat(900)))]), undefined, all).ask).toHaveLength(500)
    // Not half of a letter written in two units
    expect(jobGlance(row([task(gate(`${'x'.repeat(499)}😀`))]), undefined, all).ask).toBe('x'.repeat(499))
  })

  it('says who worked on it last, once nothing does', () => {
    const o: GlanceFrom = { ...all, attemptsOf: (id) => ({ a: [attempt({ startedAt: '1' })], b: [attempt({ provider: 'codex', startedAt: '2' }), attempt({ review: true, startedAt: '3' })] })[id] ?? [] }
    expect(jobGlance(row([task({ id: 'b', status: 'completed' }), task({ id: 'a', status: 'failed' })]), undefined, o)).toEqual({ agent: 'codex' })
    expect(jobGlance(row([task({ id: 'b', status: 'completed' }), task({ id: 'c', provider: 'claude' })]), undefined, o)).toMatchObject({ agent: 'claude' })
  })
  it('says which mark an agent has whose name does not', () => {
    const o: GlanceFrom = { ...all, markOf: (id) => (id === 'x' ? 'copilot' : undefined) }
    const t = { provider: 'claude' as const, externalAgent: { id: 'x', name: 'The quick one' } }
    expect(jobGlance(row([task(t)]), undefined, o)).toMatchObject({ agent: 'The quick one', mark: 'copilot' })
    expect(jobGlance(row([task({ ...t, externalAgent: { id: 'y', name: 'Other' } })]), undefined, o)).not.toHaveProperty('mark')
    expect(jobGlance(row([task({ provider: 'claude' })]), undefined, o)).not.toHaveProperty('mark')
  })
  it('says since when it waits, and how many choices there are, of the wait it shows', () => {
    const at: Record<string, string> = { g: '2', p: '3', s: '1' }
    const o: GlanceFrom = { ...all, askedAt: (id) => at[id] }
    const input = task({ provider: 'claude', sessionId: 's', needsPerson: { kind: 'input' } })
    expect(jobGlance(row([input]), undefined, o)).toMatchObject({ needs: 'input', askedAt: '1' })
    expect(jobGlance(row([input, task(gate('which?', { options: ['a', 'b'] }))]), undefined, o)).toMatchObject({ ask: 'which?', askedAt: '2', choices: 2 })
    // A permission has its own two answers
    expect(jobGlance(row([task({ provider: 'claude', permissionAsk: { id: 'p', question: 'run?', options: ['y', 'n'] } })]), undefined, o)).toEqual({ agent: 'claude', now: 'Task', needs: 'permission', asks: { question: 'p' }, ask: 'run?', askedAt: '3' })
    expect(jobGlance(row([task(gate('which?', { options: ['a', 'b'] }))]), undefined, { ...o, namesOnly: true })).toEqual({ needs: 'answer', asks: { question: 'g' }, askedAt: '2' })
  })

  it('counts the checks of the latest rounds, a skipped one in neither number', () => {
    const c = (status: string, over = {}) => ({ configId: status, name: status, status, ...over }) as never
    expect(jobGlance(row([task({ checks: [c('passed'), c('failed'), c('not-run', { skipped: true })] }), task({ checks: [c('passed'), c('running')] })]), undefined, all).checks).toEqual({ passed: 2, total: 4 })
    expect(jobGlance(row([task({ checks: [c('not-run', { skipped: true })] })]), undefined, all)).not.toHaveProperty('checks')
  })

  it('is of its newest Run, where a row has several', () => {
    const child = (title: string) => row([task({ title, provider: 'claude' })])
    expect(jobGlance(row([task({ title: 'the plan' })], { children: [child('third fire'), child('second fire')] }), undefined, all).now).toBe('third fire')
  })
  it('began and ended when its Run did', () => {
    expect(jobGlance(row([]), { id: 'run_1', createdAt: 'a', endedAt: 'b' }, all)).toEqual({ runId: 'run_1', startedAt: 'a', endedAt: 'b' })
    expect(jobGlance(row([]), { id: 'run_1', createdAt: 'a' }, all)).toEqual({ runId: 'run_1', startedAt: 'a' })
  })
  it('says since when a run is paused by the attempts that were stopped with it, where there were any', () => {
    const paused = { id: 'run_1', createdAt: 'a', paused: true }
    const from = (...tries: Partial<Dispatch>[]): GlanceFrom => ({ ...all, attemptsOf: () => tries.map((t) => attempt(t)) })
    const at = (run: object, o: GlanceFrom) => jobGlance(row([task()]), run as never, o).pausedAt
    const stops = from({ closedBy: 'stop', endedAt: '2' }, { closedBy: 'pause', endedAt: '3' }, { endedAt: '9' }, { closedBy: 'stop' })
    expect(at(paused, stops)).toBe('3')
    expect(at({ id: 'run_1', createdAt: 'a' }, stops)).toBeUndefined()
    expect(at(paused, from({ endedAt: '9' }))).toBeUndefined()
  })
})

describe('taskGlances', () => {
  const of = (t: JobTask, tries: Dispatch[] = [], o = all): object => taskGlances([t], { ...o, attemptsOf: () => tries })[0]

  it('is a name and a state, for a Task nobody began', () => expect(of(task({ status: 'pending' }))).toEqual({ id: 't', title: 'Task', status: 'pending' }))
  it('says who works on it, in which session, and since when', () => {
    const t = task({ status: 'dispatched', provider: 'codex', sessionId: 's2', startedAt: '3' })
    expect(of(t, [attempt({ startedAt: '1', endedAt: '2' }), attempt({ provider: 'codex', sessionId: 's2', startedAt: '3' })])).toEqual({
      id: 't', title: 'Task', status: 'dispatched', agent: 'codex', working: true, sessionId: 's2', attempts: 2, startedAt: '1'
    })
  })
  it('still says who did it once it is over, and when that was', () => {
    expect(of(task({ status: 'completed' }), [attempt({ externalAgent: { id: 'x', name: 'Copilot' }, endedAt: '5' })], { ...all, markOf: () => 'copilot' })).toEqual({ id: 't', title: 'Task', status: 'completed', agent: 'Copilot', mark: 'copilot', startedAt: '1', endedAt: '5' })
    expect(of(task({ status: 'completed', computer: { name: 'mini', provider: 'codex' } }), [attempt({ endedAt: '5' })])).toMatchObject({ agent: 'codex' })
  })
  it('is told by the attempts since it was sent back last', () => {
    const before = [attempt({ startedAt: '1', endedAt: '2' }), attempt({ startedAt: '2', endedAt: '3' })]
    expect(of(task({ status: 'dispatched', provider: 'claude' }), [...before, attempt({ startedAt: '7', revision: 2 })])).toEqual({ id: 't', title: 'Task', status: 'dispatched', agent: 'claude', working: true, startedAt: '7' })
    expect(of(task({ status: 'completed' }), [...before, attempt({ startedAt: '7', endedAt: '8', revision: 2 }), attempt({ startedAt: '8', endedAt: '9', revision: 2 })])).toMatchObject({ attempts: 2, startedAt: '7', endedAt: '9' })
    // Nothing of its own yet: when it was at work last
    expect(of(task({ status: 'ready' }), before)).toMatchObject({ attempts: 2, startedAt: '1' })
  })
  it('is not over while its checks run, whoever stopped', () => expect(of(task({ status: 'validating' }), [attempt({ endedAt: '5' })])).not.toHaveProperty('endedAt'))
  it('counts no review and no attempt that another took the place of', () => {
    expect(of(task({ status: 'reviewing', provider: 'claude', externalReviewer: { id: 'x', name: 'Goose' } }), [attempt({ endedAt: '2' }), attempt({ superseded: true, startedAt: '0' }), attempt({ review: true, startedAt: '4' })])).toEqual({
      id: 't', title: 'Task', status: 'reviewing', agent: 'Goose', working: true, startedAt: '1'
    })
  })
  it('says what it waits for a person for, with the words to a phone that may read them', () => {
    expect(of(task(gate('which?')))).toMatchObject({ needs: 'answer', ask: 'which?' })
    expect(of(task(gate('which?')), [], names)).not.toHaveProperty('ask')
  })
  it('counts its checks, and says when a limit that stopped it ends', () => {
    const c = (status: string) => ({ configId: status, name: status, status }) as never
    expect(of(task({ checks: [c('passed'), c('failed')], waiting: { accountId: 'a', reason: 'waiting', resetsAt: '9' } }))).toMatchObject({ checks: { passed: 1, total: 2 }, limit: { resetsAt: '9' } })
  })
  it('marks the Task Astera itself added', () => expect(of(task({ lifecycle: {} }))).toMatchObject({ added: true }))
})

describe('sessionGlance', () => {
  const idle = { status: 'waiting', prompt: null } as const
  it('says what is asked, since the last thing was said, and nothing of one that only ended its turn', () => {
    expect(sessionGlance({ turn: { status: 'waiting', prompt: 'question' }, lastAt: '1' })).toEqual({ state: 'waiting', needs: 'answer', askedAt: '1' })
    expect(sessionGlance({ turn: { status: 'waiting', prompt: 'permission' } })).toEqual({ state: 'waiting', needs: 'permission' })
    expect(sessionGlance({ turn: idle, lastAt: '1' })).toEqual({ state: 'waiting' })
    // A chat between two turns
    expect(sessionGlance({ turn: { status: 'idle', prompt: null } })).toEqual({ state: 'waiting' })
    expect(sessionGlance({ turn: { status: 'working', prompt: null } })).toEqual({ state: 'working' })
    expect(sessionGlance({ turn: { status: 'unknown', prompt: 'unknown' } })).toEqual({ state: 'unknown' })
  })
  it('says what its screen shows where its turn does not say it', () => {
    const turn = { status: 'unknown', prompt: 'unknown' } as const
    expect(sessionGlance({ turn, block: { reason: 'approval', since: '2' }, lastAt: '1' })).toEqual({ state: 'waiting', needs: 'permission', askedAt: '2' })
    expect(sessionGlance({ turn, block: { reason: 'sign-in', since: '2' } })).toEqual({ state: 'waiting', needs: 'input', askedAt: '2' })
    expect(sessionGlance({ turn: { status: 'waiting', prompt: 'question' }, block: { reason: 'folder-trust', since: '2' }, lastAt: '1' })).toEqual({ state: 'waiting', needs: 'answer', askedAt: '1' })
  })
  it('says that a usage limit stops it only while it waits for that', () => {
    expect(sessionGlance({ turn: idle, roll: { sessionId: 's', state: 'waiting', nextRetryAt: '3' } })).toEqual({ state: 'waiting', limit: { resetsAt: '3' } })
    expect(sessionGlance({ turn: idle, roll: { sessionId: 's', state: 'waiting' } })).toEqual({ state: 'waiting', limit: {} })
    expect(sessionGlance({ turn: idle, roll: { sessionId: 's', state: 'waiting', nextRetryAt: '3', retryOnly: true } })).toEqual({ state: 'waiting', limit: {} })
    expect(sessionGlance({ turn: idle, roll: { sessionId: 's', state: 'switching' } })).toEqual({ state: 'waiting' })
  })
})

describe('lastLine', () => {
  it('is one line without the marks of Markdown', () => {
    expect(lastLine('## Done\n\n- **Fixed** the `login` form\n- see [the notes](https://x/y)\n')).toBe('Done Fixed the login form see the notes')
    expect(lastLine('```ts\nconst a = 1\n```')).toBe('const a = 1')
    expect(lastLine('> 1. first\n> 2. second')).toBe('first second')
  })
  it('keeps what only looks like a mark', () => {
    expect(lastLine('snake_case_name and 2 * 3 * 4')).toBe('snake_case_name and 2 * 3 * 4')
  })
  it('is at most 120 characters, never half a letter', () => {
    expect(lastLine('x'.repeat(300))).toBe(`${'x'.repeat(119)}…`)
    expect(lastLine(`${'x'.repeat(118)}😀${'y'.repeat(20)}`)).toBe(`${'x'.repeat(118)}…`)
  })
  it('is nothing for nothing', () => {
    expect(lastLine(' \n\n ')).toBeUndefined()
  })
})
