import { describe, expect, it } from 'vitest'
import { emptyState, type OrchState } from './state'
import type { Dispatch, Task } from './types'
import { foldersLetGo, outputSpan } from './taskOutputs'

const at = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString()
const ms = (minute: number): number => Date.parse(at(minute))
const task = (over: Partial<Task> = {}): Task => ({ id: 't1', runId: 'r1', title: 't', spec: 's', status: 'completed', deps: [], createdAt: at(0), updatedAt: at(59), ...over }) as Task
const tried = (id: string, over: Partial<Dispatch> = {}): Dispatch =>
  ({ id, taskId: 't1', sessionId: id, accountId: 'a', provider: 'codex', cwd: '/wt/a', startedAt: at(1), endedAt: at(5), outcome: 'succeeded', retained: false, ...over }) as Dispatch

describe('outputSpan', () => {
  it('is the last attempt’s folder, from when the first one there began to the last end', () => {
    const failed = tried('d1', { git: { base: 'c1' }, outcome: 'failed' })
    const again = tried('d2', { startedAt: at(6), endedAt: at(9), git: { base: 'c2' } })
    expect(outputSpan(task(), [again, failed])).toEqual({ folder: '/wt/a', base: 'c1', since: ms(1), until: ms(9) })
    // Tried again in another folder: what the first one left in its own is not in this one
    expect(outputSpan(task(), [failed, { ...again, cwd: '/wt/b' }])).toEqual({ folder: '/wt/b', base: 'c2', since: ms(6), until: ms(9) })
  })
  it('lasts through the checks and the review', () => {
    const review = tried('d2', { review: true, cwd: '/elsewhere', startedAt: at(8), endedAt: at(12) })
    expect(outputSpan(task({ checks: [{ configId: 'c', name: 'render', status: 'passed', endedAt: at(7) }] }), [tried('d1')])).toMatchObject({ until: ms(7) })
    expect(outputSpan(task(), [tried('d1'), review])).toMatchObject({ folder: '/wt/a', until: ms(12) })
  })
  it('has no end while the Task is under way', () => {
    for (const status of ['dispatched', 'validating', 'reviewing'] as const) expect(outputSpan(task({ status }), [tried('d1')])).not.toHaveProperty('until')
    expect(outputSpan(task({ status: 'blocked' }), [tried('d1', { endedAt: undefined, outcome: undefined })])).not.toHaveProperty('until')
  })
  it('gives each revision its own time: an earlier one ends where the next began', () => {
    const tries = [tried('d1'), tried('d2', { revision: 2, startedAt: at(20), endedAt: at(25) })]
    const twice = task({ revision: 2, checks: [{ configId: 'c', name: 'render', status: 'passed', endedAt: at(26) }] })
    expect(outputSpan(twice, tries, 1)).toEqual({ folder: '/wt/a', since: ms(1), until: ms(20) })
    expect(outputSpan(twice, tries)).toEqual({ folder: '/wt/a', since: ms(20), until: ms(26) })
  })
  it('is the last one’s that was tried, where the current revision has not begun', () => {
    expect(outputSpan(task({ revision: 2, status: 'ready' }), [tried('d1')])).toEqual({ folder: '/wt/a', since: ms(1), until: ms(5) })
    expect(outputSpan(task({ status: 'ready' }), [])).toBeNull()
    expect(outputSpan(task(), [tried('d1', { taskId: 't2' })])).toBeNull()
  })
})

describe('of an attempt on another computer', () => {
  const remote = { key: 'plc_1', runtimeId: 'rt_box', computer: 'build-box', base: 'b0', phase: 'placed' } as Dispatch['remote']
  it('is where that computer has them, and never the project folder here', () => {
    expect(outputSpan(task(), [tried('d1', { cwd: '/project', remote })])).toEqual({ away: remote })
    // Tried again here, in the folder the first one named only as its Run's
    expect(outputSpan(task(), [tried('d1', { cwd: '/project', remote }), tried('d2', { cwd: '/project', startedAt: at(6), endedAt: at(9) })])).toEqual({
      folder: '/project', since: ms(6), until: ms(9)
    })
  })
  it('there, is all of the work it was handed, whatever rounds its review took', () => {
    const tries = [tried('d1', { git: { base: 'b0' } }), tried('d2', { revision: 2, startedAt: at(20), endedAt: at(25) })]
    expect(outputSpan(task({ revision: 2 }), tries, 'all')).toEqual({ folder: '/wt/a', base: 'b0', since: ms(1), until: ms(25) })
  })
})

describe('foldersLetGo', () => {
  const state = (...dispatches: Dispatch[]): OrchState => ({ ...emptyState(), dispatches })
  it('names what no attempt left names, once', () => {
    const [a, b, shared] = [tried('d1'), tried('d2'), tried('d3', { cwd: '/wt/shared' })]
    expect(foldersLetGo(state(a, b, shared, { ...shared, id: 'd4' }), state(shared))).toEqual(['/wt/a'])
    expect(foldersLetGo(state(a), state(a))).toEqual([])
  })
})
