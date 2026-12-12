import { describe, expect, it } from 'vitest'
import { readAgentStatus } from './status'

describe('readAgentStatus', () => {
  it('maps agy context and weekly quota, leaves session null and absent fields absent', () => {
    const s = readAgentStatus('antigravity', {
      at: 1, conversation_id: 'c-1', model: { id: 'm', display_name: 'Model' },
      context_window: { context_window_size: 1000, used_percentage: 12.4, total_input_tokens: 124 },
      quota: { daily: { remaining_fraction: 0.5 }, plan_weekly: { remaining_fraction: 0.754, reset_time: '2026-12-12T00:00:00Z' } }
    })
    expect(s).toEqual({
      at: 1, conversationId: 'c-1', model: 'Model',
      usage: {
        context: { usedPercent: 12, usedTokens: 124, windowSize: 1000 }, session: null,
        weekly: { usedPercent: 25, resetsAt: '2026-12-12T00:00:00Z' }
      }
    })
    expect(readAgentStatus('antigravity', { at: 1 })).toEqual({ at: 1 })
    expect(readAgentStatus('antigravity', { model: { id: 'm' }, quota: { weekly: { remaining_fraction: 1 } } }))
      .toEqual({ model: 'm', usage: { context: null, session: null, weekly: { usedPercent: 0, resetsAt: null } } })
  })

  it('unknown context usage is null or absent, never 0', () => {
    expect(readAgentStatus('antigravity', { context_window: { context_window_size: 1000 } })).toEqual({})
    expect(readAgentStatus('antigravity', { context_window: {} })).toEqual({})
    expect(readAgentStatus('antigravity', { context_window: { context_window_size: 1000 }, quota: { weekly: { remaining_fraction: 0.5 } } }))
      .toEqual({ usage: { context: null, session: null, weekly: { usedPercent: 50, resetsAt: null } } })
  })

  it('agy state falls back to agent_state and a pending confirmation', () => {
    expect(readAgentStatus('antigravity', { agent_state: 'tool_use', tool_confirmation_pending: true })).toEqual({ state: 'working', prompt: 'permission' })
    expect(readAgentStatus('antigravity', { agent_state: 'idle' })).toEqual({ state: 'waiting' })
  })

  it('maps the opencode file', () => {
    expect(readAgentStatus('opencode', { at: 1, state: 'waiting', prompt: 'question', sessionId: 'ses_1' }))
      .toEqual({ at: 1, state: 'waiting', prompt: 'question', conversationId: 'ses_1' })
    expect(readAgentStatus('opencode', { at: 1, state: 'working', prompt: null, sessionId: null })).toEqual({ at: 1, state: 'working', prompt: null })
  })

  it("keeps the writer's own time as at, for both presets, and leaves out one that is not a number", () => {
    expect(readAgentStatus('antigravity', { at: 1_765_000_000_000, agent_state: 'idle' })).toEqual({ at: 1_765_000_000_000, state: 'waiting' })
    expect(readAgentStatus('opencode', { at: 1_765_000_000_000, state: 'working' })).toEqual({ at: 1_765_000_000_000, state: 'working' })
    for (const at of ['1', null, true, {}]) {
      expect(readAgentStatus('antigravity', { at, agent_state: 'idle' })).toEqual({ state: 'waiting' })
      expect(readAgentStatus('opencode', { at, state: 'working' })).toEqual({ state: 'working' })
    }
  })

  it('bad input reads as nothing', () => {
    for (const bad of [null, 'x', 3, [], undefined]) expect(readAgentStatus('opencode', bad)).toEqual({})
    expect(readAgentStatus('copilot', { state: 'working' })).toEqual({})
  })

  it('readAgy keeps total_output_tokens as outputTokens', () => {
    expect(readAgentStatus('antigravity', { context_window: { total_output_tokens: 0 } })).toMatchObject({ outputTokens: 0 })
    expect(readAgentStatus('antigravity', { context_window: { total_output_tokens: 7 } })).toMatchObject({ outputTokens: 7 })
    for (const bad of ['7', -1, null, Number.NaN]) {
      expect(readAgentStatus('antigravity', { context_window: { total_output_tokens: bad } })).not.toHaveProperty('outputTokens')
    }
    expect(readAgentStatus('antigravity', { at: 1 })).not.toHaveProperty('outputTokens')
  })
})
