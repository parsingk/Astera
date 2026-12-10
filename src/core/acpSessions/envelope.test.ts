import { describe, expect, it } from 'vitest'
import { normalizeUpdate, TOOL_TEXT_MAX, type EnvelopeDraft } from './envelope'
import { isAcpSessionId } from './ids'
import type { AcpUpdate } from '../acp/connection'

const up = (update: Record<string, unknown>, replaying = false): AcpUpdate => ({ update: update as AcpUpdate['update'], replaying })
const T = 'turn-1'

describe('normalizeUpdate', () => {
  const rows: [string, AcpUpdate, EnvelopeDraft[]][] = [
    ['agent text', up({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'hi' } }),
      [{ kind: 'message.delta', turnId: T, payload: { messageId: 'm1', role: 'assistant', text: 'hi' } }]],
    ['user text', up({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'yo' } }),
      [{ kind: 'message.delta', turnId: T, payload: { role: 'user', text: 'yo' } }]],
    ['thought', up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } }), []],
    ['image block', up({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'AAAA' } }),
      [{ kind: 'message.delta', turnId: T, payload: { role: 'assistant', text: '[image]' } }]],
    ['resource_link block', up({ sessionUpdate: 'agent_message_chunk', content: { type: 'resource_link', uri: 'file:///a' } }),
      [{ kind: 'message.delta', turnId: T, payload: { role: 'assistant', text: '[resource: file:///a]' } }]],
    ['resource block', up({ sessionUpdate: 'agent_message_chunk', content: { type: 'resource', resource: { uri: 'file:///b', text: 'x' } } }),
      [{ kind: 'message.delta', turnId: T, payload: { role: 'assistant', text: '[resource: file:///b]' } }]],
    ['tool_call', up({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Read', kind: 'read', status: 'pending', locations: [{ path: '/a' }, { path: '/b' }], rawInput: { p: 1 } }),
      [{ kind: 'tool.requested', turnId: T, payload: { toolCallId: 'c1', title: 'Read', kind: 'read', status: 'pending', paths: ['/a', '/b'], args: '{"p":1}' } }]],
    ['update in progress', up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress' }),
      [{ kind: 'tool.updated', turnId: T, payload: { toolCallId: 'c1', status: 'in_progress' } }]],
    ['update completed', up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput: 'ok' }),
      [{ kind: 'tool.result', turnId: T, payload: { toolCallId: 'c1', status: 'completed', result: '"ok"' } }]],
    ['update failed', up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed', content: [{ type: 'content' }] }),
      [{ kind: 'tool.result', turnId: T, payload: { toolCallId: 'c1', status: 'failed', result: '[{"type":"content"}]' } }]],
    ['plan', up({ sessionUpdate: 'plan', entries: [{ content: 'a', priority: 'high', status: 'pending' }] }),
      [{ kind: 'plan.updated', turnId: T, payload: { entries: [{ content: 'a', priority: 'high', status: 'pending' }] } }]],
    ['usage', up({ sessionUpdate: 'usage_update', used: 10, size: 100, cost: { amount: 0.5, currency: 'USD' } }),
      [{ kind: 'usage.updated', turnId: T, payload: { used: 10, size: 100, cost: { amount: 0.5, currency: 'USD' } } }]],
    ['config option', up({ sessionUpdate: 'config_option_update', configOptions: [{ id: 'm' }] }),
      [{ kind: 'config.updated', turnId: T, payload: { configOptions: [{ id: 'm' }], confirmed: true } }]],
    ['mode', up({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }),
      [{ kind: 'config.updated', turnId: T, payload: { modeId: 'plan' } }]],
    ['commands', up({ sessionUpdate: 'available_commands_update', availableCommands: [] }), []],
    ['session info', up({ sessionUpdate: 'session_info_update', title: 't' }), []],
  ]
  it.each(rows)('%s', (_n, input, expected) => {
    expect(normalizeUpdate(input, T)).toEqual(expected)
  })

  it('a thought chunk produces nothing', () => {
    expect(normalizeUpdate(up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'secret thinking' } }), T)).toEqual([])
  })
  it('tool arguments with a bearer token are redacted and cut to 2,000 characters', () => {
    const [d] = normalizeUpdate(up({ sessionUpdate: 'tool_call', toolCallId: 'c', rawInput: { h: 'Bearer abcdef0123456789xyz', pad: 'x'.repeat(5000) } }), T)
    const args = (d.payload as { args: string }).args
    expect(args).not.toContain('abcdef0123456789xyz')
    expect(args.length).toBeLessThanOrEqual(TOOL_TEXT_MAX)
    expect(args).toContain('[redacted]')
  })
  it('usage with no cost has no cost field, never 0', () => {
    const [d] = normalizeUpdate(up({ sessionUpdate: 'usage_update', used: 10, size: 100 }), T)
    expect(d.payload).toEqual({ used: 10, size: 100 })
  })
  it('an update Astera does not know becomes one notice naming it', () => {
    expect(normalizeUpdate(up({ sessionUpdate: 'brand_new' }), T)).toEqual([
      { kind: 'notice', turnId: T, payload: { cause: 'unknown-update', update: 'brand_new' } }])
  })
  it('replaying marks every draft replayed', () => {
    const ds = normalizeUpdate(up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a' } }, true), undefined)
    expect(ds).toHaveLength(1)
    expect(ds.every((d) => d.replayed === true)).toBe(true)
    expect('turnId' in ds[0]).toBe(false)
  })
  it('_meta is never read', () => {
    const [d] = normalizeUpdate(up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a', _meta: { x: 1 } }, _meta: { y: 2 } }), T)
    expect(JSON.stringify(d)).not.toContain('_meta')
  })
})

describe('isAcpSessionId', () => {
  it('accepts acp_ and 12 hex only', () => {
    expect(isAcpSessionId('acp_0123456789ab')).toBe(true)
    expect(isAcpSessionId('acp_0123')).toBe(false)
    expect(isAcpSessionId('ext_01234567')).toBe(false)
    expect(isAcpSessionId('123e4567-e89b-12d3-a456-426614174000')).toBe(false)
    expect(isAcpSessionId(5)).toBe(false)
  })
})
