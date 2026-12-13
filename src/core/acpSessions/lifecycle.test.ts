import { describe, it, expect } from 'vitest'
import {
  LIFECYCLE_EDGES,
  LifecycleError,
  nextLifecycle,
  stopPath,
  stateOf,
  chatStatusOf,
  restartMapping,
  NATIVE_RESUME_FROM,
  CHECKPOINT_FROM,
  type AcpLifecycle as L
} from './lifecycle'

const STATES: L[] = ['created', 'starting', 'ready', 'running', 'awaitingApproval', 'canceling', 'disconnected', 'recovering', 'unknown', 'closing', 'closed', 'failed']

const SPEC_EDGES: [L, L][] = [
  ['created', 'starting'],
  ['starting', 'ready'],
  ['starting', 'failed'],
  ['ready', 'running'],
  ['ready', 'closing'],
  ['running', 'ready'],
  ['running', 'awaitingApproval'],
  ['running', 'canceling'],
  ['running', 'disconnected'],
  ['running', 'failed'],
  ['awaitingApproval', 'running'],
  ['awaitingApproval', 'canceling'],
  ['awaitingApproval', 'disconnected'],
  ['canceling', 'ready'],
  ['canceling', 'unknown'],
  ['disconnected', 'recovering'],
  ['recovering', 'ready'],
  ['recovering', 'unknown'],
  ['unknown', 'closing'],
  ['failed', 'closing'],
  ['closing', 'closed']
]
const RULING_EDGES: [L, L][] = [
  ['created', 'failed'],
  ['starting', 'closing'],
  ['ready', 'disconnected'],
  ['ready', 'failed'],
  ['awaitingApproval', 'failed'],
  ['disconnected', 'closing'],
  ['unknown', 'recovering'],
  // Ruling 29: a reopen refused once its agent answered (a chat whose profile's model could not be set) is left as it was
  ['recovering', 'disconnected']
]
const walk = (s: string): L[] => s.split(' ') as L[]
const PLAN_PATHS = [
  'created starting ready', 'created starting failed', 'created failed',
  'ready running ready', 'ready running awaitingApproval running ready',
  'ready failed', 'running failed', 'awaitingApproval failed',
  'running disconnected', 'awaitingApproval disconnected', 'ready disconnected', 'starting failed',
  'running canceling ready', 'running canceling unknown', 'awaitingApproval canceling unknown',
  'ready closing closed', 'running canceling ready closing closed', 'running canceling unknown closing closed',
  'recovering unknown closing closed', 'starting closing closed', 'disconnected closing closed',
  'failed closing closed', 'unknown closing closed',
  'disconnected recovering ready', 'disconnected recovering unknown', 'unknown recovering ready',
  'disconnected recovering disconnected', 'unknown recovering unknown'
]

describe('lifecycle table', () => {
  it('has the 21 spec edges and 8 ruling edges and nothing else', () => {
    expect(SPEC_EDGES).toHaveLength(21)
    expect(RULING_EDGES).toHaveLength(8)
    const all = Object.values(LIFECYCLE_EDGES).reduce((n, t) => n + t.length, 0)
    expect(all).toBe(29)
    expect(LIFECYCLE_EDGES.closed).toEqual([])
  })
  it('has exactly the spec and ruling edges', () => {
    const table = Object.entries(LIFECYCLE_EDGES).flatMap(([a, bs]) => bs.map((b) => `${a}>${b}`))
    expect(new Set(table)).toEqual(new Set([...SPEC_EDGES, ...RULING_EDGES].map(([a, b]) => `${a}>${b}`)))
  })
  it.each(SPEC_EDGES)('allows the spec edge %s → %s', (a, b) => expect(nextLifecycle(a, b)).toBe(b))
  it.each(RULING_EDGES)('allows the ruling edge %s → %s', (a, b) => expect(nextLifecycle(a, b)).toBe(b))
  it.each(PLAN_PATHS)('walks %s', (p) => {
    const s = walk(p)
    for (let i = 0; i + 1 < s.length; i++) expect(nextLifecycle(s[i], s[i + 1])).toBe(s[i + 1])
  })
  it.each(STATES)('walks restartMapping(%s)', (l) => {
    const to = restartMapping(l)
    if (to !== l) expect(nextLifecycle(l, to)).toBe(to)
  })
  it('maps restart', () => {
    expect(restartMapping('created')).toBe('failed')
    expect(restartMapping('starting')).toBe('failed')
    expect(restartMapping('ready')).toBe('disconnected')
    expect(restartMapping('running')).toBe('disconnected')
    expect(restartMapping('awaitingApproval')).toBe('disconnected')
    expect(restartMapping('canceling')).toBe('unknown')
    expect(restartMapping('recovering')).toBe('unknown')
    expect(restartMapping('closing')).toBe('closed')
    for (const l of ['disconnected', 'unknown', 'closed', 'failed'] as L[]) expect(restartMapping(l)).toBe(l)
  })
  it('refuses an edge off the table', () => {
    expect(() => nextLifecycle('closed', 'ready')).toThrow(LifecycleError)
    expect(() => nextLifecycle('canceling', 'running')).toThrow(LifecycleError)
    expect(() => nextLifecycle('ready', 'ready')).toThrow(LifecycleError)
  })
  it('gives the stop path', () => {
    expect(stopPath('running')).toEqual(['canceling'])
    expect(stopPath('awaitingApproval')).toEqual(['canceling'])
    expect(stopPath('recovering')).toEqual(['unknown'])
    for (const l of ['ready', 'unknown', 'failed', 'starting', 'disconnected'] as L[]) expect(stopPath(l)).toEqual([])
  })
  it('maps lifecycle to state and chat status', () => {
    expect(stateOf('awaitingApproval')).toBe('waiting')
    expect(stateOf('running')).toBe('working')
    expect(stateOf('canceling')).toBe('working')
    expect(stateOf('ready')).toBe('unknown')
    expect(chatStatusOf('ready')).toBe('idle')
    expect(chatStatusOf('running')).toBe('working')
    expect(chatStatusOf('awaitingApproval')).toBe('waiting')
  })
  it('lists where resume and checkpoint start from', () => {
    expect(NATIVE_RESUME_FROM).toEqual(['disconnected', 'unknown'])
    expect(CHECKPOINT_FROM).toEqual(['disconnected', 'unknown', 'failed', 'closed'])
  })
})
