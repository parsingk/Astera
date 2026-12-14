// The New Run screen's coordinator pick (universal agents, app agent coordinator Task 6): what the pick sends, which
// agents the Host marks unverified, and when agents are offered at all.
import { describe, it, expect } from 'vitest'
import { agentCoordinatorsOffered, coordinatorArgsOf, staleAgentPick, unverifiedCoordinators } from './coordinatorPick'

describe('coordinatorArgsOf', () => {
  it('an account pick sends coordinatorAccount', () => {
    expect(coordinatorArgsOf({ kind: 'account', id: 'acc_1' }, 'acc_w')).toEqual({ coordinatorAccount: 'acc_1' })
  })
  it('an agent pick sends coordinatorAgent and the worker account', () => {
    expect(coordinatorArgsOf({ kind: 'agent', id: 'ext_0000000a' }, 'acc_w')).toEqual({ coordinatorAgent: 'ext_0000000a', workerAccount: 'acc_w' })
  })
  it('an agent pick sends the limit choice, an account pick never does', () => {
    expect(coordinatorArgsOf({ kind: 'agent', id: 'ext_0000000a' }, 'acc_w', { prompt: 'go on' })).toEqual({ coordinatorAgent: 'ext_0000000a', workerAccount: 'acc_w', coordinatorLimitResume: { prompt: 'go on' } })
    expect(coordinatorArgsOf({ kind: 'account', id: 'acc_1' }, null, {})).toEqual({ coordinatorAccount: 'acc_1' })
  })
  it('an agent pick with no worker account sends no workerAccount', () => {
    const a = coordinatorArgsOf({ kind: 'agent', id: 'ext_0000000a' }, null)
    expect(a).toEqual({ coordinatorAgent: 'ext_0000000a' })
    expect('workerAccount' in a).toBe(false)
  })
})

describe('unverifiedCoordinators', () => {
  it('unverified coordinators are the unverified entries of the answer', () => {
    const body = [
      { role: 'coordinator', ref: 'acc_1', eligible: true, status: 'supported' },
      { role: 'coordinator', ref: 'ext_0000000a', eligible: true, status: 'unverified' },
      { role: 'coordinator', ref: 'ext_0000000b', eligible: false, status: 'unverified', reason: 'x' },
      { role: 'reviewer', ref: 'ext_0000000c', eligible: true, status: 'unverified' }
    ]
    expect([...unverifiedCoordinators({ status: 200, body })].sort()).toEqual(['ext_0000000a', 'ext_0000000b'])
  })
  it('a chat entry marks nothing: a supported terminal entry beside an unverified chat entry of the same ref is not unverified, an unverified terminal entry still is', () => {
    const body = [
      { role: 'coordinator', ref: 'ext_0000000a', eligible: true, status: 'supported', kind: 'terminal' },
      { role: 'coordinator', ref: 'ext_0000000a', eligible: true, status: 'unverified', kind: 'chat' },
      { role: 'coordinator', ref: 'ext_0000000b', eligible: true, status: 'unverified', kind: 'terminal' },
      { role: 'coordinator', ref: 'ext_0000000b', eligible: true, status: 'unverified', kind: 'chat' }
    ]
    expect([...unverifiedCoordinators({ status: 200, body })]).toEqual(['ext_0000000b'])
  })
  it('a refusal or a malformed answer marks none', () => {
    expect(unverifiedCoordinators({ status: 409, body: { error: 'x' } }).size).toBe(0)
    expect(unverifiedCoordinators({ status: 200, body: { not: 'a list' } }).size).toBe(0)
    expect(unverifiedCoordinators({ status: 200, body: [null, 3, { role: 'coordinator', status: 'unverified' }] }).size).toBe(0)
  })
})

describe('agentCoordinatorsOffered', () => {
  it('agents are offered only to a local door, with agent sessions on, and a Host announcing agent-coordinator', () => {
    const ok = { remote: false, agentSessions: true, hostFeatures: ['acp-sessions', 'agent-coordinator'] }
    expect(agentCoordinatorsOffered(ok)).toBe(true)
    expect(agentCoordinatorsOffered({ ...ok, remote: true })).toBe(false)
    expect(agentCoordinatorsOffered({ ...ok, agentSessions: false })).toBe(false)
    expect(agentCoordinatorsOffered({ ...ok, hostFeatures: ['acp-sessions'] })).toBe(false)
    expect(agentCoordinatorsOffered({ ...ok, hostFeatures: null })).toBe(false)
  })
})

// Final review M3: an agent pick is dropped once agents are no longer offered
describe('staleAgentPick', () => {
  it('is true only for an agent pick while agents are not offered', () => {
    expect(staleAgentPick({ kind: 'agent', id: 'ext_agy' } as never, false)).toBe(true)
    expect(staleAgentPick({ kind: 'agent', id: 'ext_agy' } as never, true)).toBe(false)
    expect(staleAgentPick({ kind: 'account', id: 'acc_c' } as never, false)).toBe(false)
    expect(staleAgentPick(null, false)).toBe(false)
  })
})
