import { describe, expect, it } from 'vitest'
import { normalizeUpdate, TOOL_TEXT_MAX, PLAN_ENTRIES_MAX, CONFIG_OPTIONS_MAX, type EnvelopeDraft } from './envelope'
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
    ['config option', up({ sessionUpdate: 'config_option_update', configOptions: [{ id: 'm', name: 'Model', type: 'select', currentValue: 'a', options: [{ value: 'a' }] }] }),
      [{ kind: 'config.updated', turnId: T, payload: { configOptions: [{ id: 'm', name: 'Model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'a' }] }], confirmed: true } }]],
    ['mode', up({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }),
      [{ kind: 'config.updated', turnId: T, payload: { modeId: 'plan' } }]],
    ['commands', up({ sessionUpdate: 'available_commands_update', availableCommands: [] }), []],
    ['session info', up({ sessionUpdate: 'session_info_update', title: 't' }), []],
  ]
  it.each(rows)('%s', (_n, input, expected) => {
    expect(normalizeUpdate(input, T)).toEqual(expected)
  })

  it("a message's chunk is left as it was said: the journal, which joins them, hides what is a secret", () => {
    const [d] = normalizeUpdate(up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'the password=hun' } }), T)
    expect(d.payload).toEqual({ role: 'assistant', text: 'the password=hun' })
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
  it('config options are shaped, redacted and bounded', () => {
    const many = Array.from({ length: 80 }, (_v, i) => ({ id: `o${i}`, name: 'n', type: 'boolean', currentValue: true }))
    const [d] = normalizeUpdate(up({ sessionUpdate: 'config_option_update', configOptions: [
      { id: 'm', name: 'M', description: 'token Bearer abcdef0123456789xyz', type: 'select', currentValue: 'a', extra: 'x',
        options: [{ value: 'a', name: 'A', description: 'password: hunter2hunter2' }] }, { id: 'bad' }, ...many] }), T)
    const list = (d.payload as { configOptions: { id: string }[] }).configOptions
    expect(list).toHaveLength(CONFIG_OPTIONS_MAX)
    expect(JSON.stringify(list)).not.toMatch(/abcdef0123456789xyz|hunter2hunter2|extra/)
    expect(list.some((o) => o.id === 'bad')).toBe(false)
  })
  it('a tool call id is redacted and cut', () => {
    const [d] = normalizeUpdate(up({ sessionUpdate: 'tool_call', toolCallId: 'c'.repeat(500) }), T)
    expect((d.payload as { toolCallId: string }).toolCallId.length).toBeLessThanOrEqual(100)
  })
  it('plan entries are bounded', () => {
    const entries = Array.from({ length: 300 }, () => ({ content: 'x', priority: 'low', status: 'pending' }))
    const [d] = normalizeUpdate(up({ sessionUpdate: 'plan', entries }), T)
    expect((d.payload as { entries: unknown[] }).entries).toHaveLength(PLAN_ENTRIES_MAX)
  })
  describe('malformed input', () => {
    const notice = (update: string): EnvelopeDraft[] => [{ kind: 'notice', turnId: T, payload: { cause: 'malformed-update', update } }]
    it('non-object content gives nothing', () => {
      expect(normalizeUpdate(up({ sessionUpdate: 'agent_message_chunk', content: 'plain' }), T)).toEqual([])
      expect(normalizeUpdate(up({ sessionUpdate: 'agent_message_chunk' }), T)).toEqual([])
    })
    it('a tool call without an id becomes a notice', () => {
      expect(normalizeUpdate(up({ sessionUpdate: 'tool_call', title: 'x' }), T)).toEqual(notice('tool_call'))
      expect(normalizeUpdate(up({ sessionUpdate: 'tool_call_update', status: 'completed' }), T)).toEqual(notice('tool_call_update'))
    })
    it('a bad status is left out', () => {
      const [d] = normalizeUpdate(up({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'weird' }), T)
      expect(d).toEqual({ kind: 'tool.updated', turnId: T, payload: { toolCallId: 'c' } })
    })
    it('non-array plan entries give an empty plan', () => {
      expect(normalizeUpdate(up({ sessionUpdate: 'plan', entries: 'x' }), T)).toEqual([{ kind: 'plan.updated', turnId: T, payload: { entries: [] } }])
    })
    it('a missing sessionUpdate becomes a notice', () => {
      expect(normalizeUpdate(up({}), T)).toEqual(notice(''))
    })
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
