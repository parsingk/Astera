import { describe, it, expect } from 'vitest'
import { callerScopeOf, taskInScope } from './scope'
import { emptyState, type OrchState } from './state'

const NOW = '2026-08-04T00:00:00.000Z'
const state = (): OrchState =>
  ({
    ...emptyState(),
    runs: [
      { id: 'rA', jobId: 'jA', ordinal: 1, createdAt: NOW, coordinatorSessionId: 'coordA' },
      { id: 'rB', jobId: 'jB', ordinal: 1, createdAt: NOW, externalCoordinatorSessionId: 'extB' }
    ],
    tasks: [
      { id: 'tA', runId: 'rA', title: 'A', spec: 's', deps: [], status: 'dispatched', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW },
      { id: 'tB', runId: 'rB', title: 'B', spec: 's', deps: [], status: 'dispatched', consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }
    ],
    dispatches: [{ id: 'dA', taskId: 'tA', sessionId: 'workA', startedAt: NOW } as OrchState['dispatches'][number]]
  }) as unknown as OrchState

describe('callerScopeOf', () => {
  it('a person is a person', () => {
    expect(callerScopeOf(state(), { sessionId: '', agent: false })).toEqual({ kind: 'person' })
  })
  it('a coordinator reads its Run and is not a worker', () => {
    const sc = callerScopeOf(state(), { sessionId: 'coordA', agent: true })
    expect(sc).toMatchObject({ kind: 'agent', worker: false })
    expect(taskInScope(state(), sc, 'tA')).toBe(true)
    expect(taskInScope(state(), sc, 'tB')).toBe(false)
  })
  it('an external coordinator holds its Run', () => {
    const sc = callerScopeOf(state(), { sessionId: 'extB', agent: true })
    expect(taskInScope(state(), sc, 'tB')).toBe(true)
  })
  it('a worker is bound to the Run of its Dispatch', () => {
    const sc = callerScopeOf(state(), { sessionId: 'workA', agent: true })
    expect(sc).toMatchObject({ kind: 'agent', sessionId: 'workA', worker: true })
    expect(taskInScope(state(), sc, 'tA')).toBe(true)
    expect(taskInScope(state(), sc, 'tB')).toBe(false)
  })
  it('a plain agent session with no Run has no Runs and is no worker', () => {
    const sc = callerScopeOf(state(), { sessionId: 'plain', agent: true })
    expect(sc).toEqual({ kind: 'agent', sessionId: 'plain', runIds: new Set(), worker: false })
  })
  it('an agent with no session id (MCP) has none either', () => {
    expect(callerScopeOf(state(), { sessionId: '', agent: true })).toEqual({ kind: 'agent', sessionId: '', runIds: new Set(), worker: false })
  })
  it('a person is in scope of any Task', () => {
    expect(taskInScope(state(), { kind: 'person' }, 'tB')).toBe(true)
  })
})
