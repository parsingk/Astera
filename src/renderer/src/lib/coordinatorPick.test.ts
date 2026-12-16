// The New Run screen's coordinator pick (universal agents, app agent coordinator Task 6): what the pick sends, which
// agents the Host marks unverified, and when agents are offered at all.
import { describe, it, expect } from 'vitest'
import { agentCoordinatorsOffered, chatCoordinatorsOffered, chatHostOffered, coordinatorArgsOf, coordinatorKindOf, kindToggleShown, staleAgentPick, unverifiedCoordinators } from './coordinatorPick'
import type { PickItem } from './sessionPick'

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
  it('a chat pick sends coordinatorKind chat and no limit choice', () => {
    expect(coordinatorArgsOf({ kind: 'agent', id: 'ext_1' }, 'acc_w', { prompt: 'go' } as never, 'chat')).toEqual({ coordinatorAgent: 'ext_1', workerAccount: 'acc_w', coordinatorKind: 'chat' })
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
    expect([...unverifiedCoordinators({ status: 200, body }).terminal].sort()).toEqual(['ext_0000000a', 'ext_0000000b'])
  })
  it('a chat entry marks nothing: a supported terminal entry beside an unverified chat entry of the same ref is not unverified, an unverified terminal entry still is', () => {
    const body = [
      { role: 'coordinator', ref: 'ext_0000000a', eligible: true, status: 'supported', kind: 'terminal' },
      { role: 'coordinator', ref: 'ext_0000000a', eligible: true, status: 'unverified', kind: 'chat' },
      { role: 'coordinator', ref: 'ext_0000000b', eligible: true, status: 'unverified', kind: 'terminal' },
      { role: 'coordinator', ref: 'ext_0000000b', eligible: true, status: 'unverified', kind: 'chat' }
    ]
    expect([...unverifiedCoordinators({ status: 200, body }).terminal]).toEqual(['ext_0000000b'])
  })
  it('a refusal or a malformed answer marks none', () => {
    expect(unverifiedCoordinators({ status: 409, body: { error: 'x' } }).terminal.size).toBe(0)
    expect(unverifiedCoordinators({ status: 200, body: { not: 'a list' } }).terminal.size).toBe(0)
    expect(unverifiedCoordinators({ status: 200, body: [null, 3, { role: 'coordinator', status: 'unverified' }] }).terminal.size).toBe(0)
  })
})

describe('chat coordinators', () => {
  it('marks unverified coordinators per session kind', () => {
    const body = [
      { role: 'coordinator', status: 'unverified', ref: 'ext_a', kind: 'terminal' },
      { role: 'coordinator', status: 'unverified', ref: 'ext_o', kind: 'chat' },
      { role: 'coordinator', status: 'supported', ref: 'ext_o', kind: 'terminal' }
    ]
    const r = unverifiedCoordinators({ status: 200, body })
    expect([...r.terminal]).toEqual(['ext_a'])
    expect([...r.chat]).toEqual(['ext_o'])
    expect(unverifiedCoordinators({ status: 409, body: {} })).toEqual({ terminal: new Set(), chat: new Set() })
  })
  it('offers chat coordinators only to a Host that announces them, with MCP control', () => {
    for (const chatHost of [true, false]) {
      for (const mcpAccess of ['off', 'read', 'control', null] as const) {
        expect(chatCoordinatorsOffered({ chatHost, mcpAccess })).toBe(chatHost && mcpAccess === 'control')
      }
    }
    expect(chatHostOffered({ agentsOffered: true, hostFeatures: ['chat-coordinator'] })).toBe(true)
    expect(chatHostOffered({ agentsOffered: false, hostFeatures: ['chat-coordinator'] })).toBe(false)
    expect(chatHostOffered({ agentsOffered: true, hostFeatures: ['agent-coordinator'] })).toBe(false)
    expect(chatHostOffered({ agentsOffered: true, hostFeatures: null })).toBe(false)
  })
  const item = (kind: PickItem['kind'], pk: 'agent' | 'account' = 'agent'): PickItem => ({ pick: { kind: pk, id: 'x' }, kind, name: 'n', disabled: false, missing: false, usage: null })
  it('a chat only agent is always chat, a terminal agent follows the toggle, an account none', () => {
    expect(coordinatorKindOf(item('custom'), 'terminal', true)).toBe('chat')
    expect(coordinatorKindOf(item('antigravity'), 'chat', true)).toBe('chat')
    expect(coordinatorKindOf(item('opencode'), 'terminal', true)).toBe('terminal')
    expect(coordinatorKindOf(item('copilot'), 'chat', true)).toBe('chat')
    expect(coordinatorKindOf(item('copilot'), 'terminal', true)).toBe('terminal')
    expect(coordinatorKindOf(item('opencode'), 'chat', false)).toBe('terminal')
    expect(coordinatorKindOf(item('claude', 'account'), 'chat', true)).toBe('terminal')
    expect(coordinatorKindOf(undefined, 'chat', true)).toBe('terminal')
  })
  it('shows the toggle for an agent with both kinds only, and only when chat is offered', () => {
    expect(kindToggleShown(item('antigravity'), true)).toBe(true)
    expect(kindToggleShown(item('opencode'), true)).toBe(true)
    expect(kindToggleShown(item('copilot'), true)).toBe(true)
    expect(kindToggleShown(item('opencode'), false)).toBe(false)
    expect(kindToggleShown(item('custom'), true)).toBe(false)
    expect(kindToggleShown(item('claude', 'account'), true)).toBe(false)
    expect(kindToggleShown(undefined, true)).toBe(false)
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
