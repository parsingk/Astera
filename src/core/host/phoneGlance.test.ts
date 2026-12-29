import { describe, expect, it } from 'vitest'
import type { JobRow, JobTask } from '../types'
import { jobGlance, lastLine } from './phoneGlance'

const task = (over: Partial<JobTask> = {}): JobTask => ({ id: 't', title: 'Task', status: 'ready', openGates: 0, ...over })
const row = (tasks: JobTask[], over: Partial<JobRow> = {}): JobRow =>
  ({ id: 'job_1', objective: 'o', outcome: 'running', done: 0, total: tasks.length, eventCount: 0, sharesProjectFolder: false, tasks, ...over }) as JobRow
const all = { namesOnly: false }
const gate = (question: string, over = {}): Partial<JobTask> => ({ gate: { id: 'g', question, ...over }, openGates: 1 })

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
  it('does not call the Task Astera itself added what it is at', () => {
    expect(jobGlance(row([task({ title: 'GitHub', status: 'validating', lifecycle: {} })]), undefined, all)).toEqual({})
  })

  it('needs a permission before an answer, and an answer before a reply', () => {
    const input = task({ provider: 'claude', needsPerson: { kind: 'input' } })
    const question = task(gate('which?'))
    const permission = task({ provider: 'claude', permissionAsk: { id: 'p', question: 'run npm?' } })
    expect(jobGlance(row([input]), undefined, all).needs).toBe('input')
    expect(jobGlance(row([input, question]), undefined, all)).toMatchObject({ needs: 'answer', ask: 'which?' })
    expect(jobGlance(row([input, question, permission]), undefined, all)).toMatchObject({ needs: 'permission', ask: 'run npm?' })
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
  it('gives no text to a phone of names only, and at most 500 characters to another', () => {
    expect(jobGlance(row([task(gate('which?'))]), undefined, { namesOnly: true })).toEqual({ needs: 'answer' })
    expect(jobGlance(row([task(gate('x'.repeat(900)))]), undefined, all).ask).toHaveLength(500)
    // Not half of a letter written in two units
    expect(jobGlance(row([task(gate(`${'x'.repeat(499)}😀`))]), undefined, all).ask).toBe('x'.repeat(499))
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
    expect(jobGlance(row([]), { createdAt: 'a', endedAt: 'b' }, all)).toEqual({ startedAt: 'a', endedAt: 'b' })
    expect(jobGlance(row([]), { createdAt: 'a' }, all)).toEqual({ startedAt: 'a' })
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
