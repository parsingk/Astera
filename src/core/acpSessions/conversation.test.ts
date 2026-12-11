import { beforeEach, describe, expect, it } from 'vitest'
import { chatTurnsOf, conversationOf, resumeInputOf } from './conversation'
import { normalizeUpdate, type ProviderEventEnvelope, type ToolPayload } from './envelope'
import type { AcpUpdate } from '../acp/connection'
import { TURN_TEXT_MAX } from '../acp/shared'
import { chatTurnOf } from '../sessions/chatRead'
import type { ConvTurn } from '../history/convTypes'
import type { GitSummary } from '../orchestration/checkpoint'

const SID = 'acp_0123456789ab'
let seq = 0
beforeEach(() => {
  seq = 0
})

const env = (kind: string, payload: unknown, o: Partial<ProviderEventEnvelope> = {}): ProviderEventEnvelope => {
  seq++
  return {
    schemaVersion: 1, eventId: `${SID}:1:${seq}`, sessionId: SID, providerId: 'ext_1234abcd', runtimeId: 'loc_0123456789abcdef',
    generation: 1, sequence: seq, occurredAt: new Date(Date.UTC(2026, 11, 10, 0, 0, seq)).toISOString(), kind, payload, ...o
  }
}
const said = (role: 'user' | 'assistant', text: string, messageId?: string, o: Partial<ProviderEventEnvelope> = {}): ProviderEventEnvelope =>
  env('message.delta', { ...(messageId ? { messageId } : {}), role, text }, o)
const tool = (kind: 'tool.requested' | 'tool.updated' | 'tool.result', p: ToolPayload, o: Partial<ProviderEventEnvelope> = {}): ProviderEventEnvelope =>
  env(kind, p, o)
const texts = (turns: ConvTurn[]): [string, string[]][] =>
  turns.map((t) => [t.role, t.parts.map((p) => (p.kind === 'text' ? p.text : p.kind === 'tool' ? `tool:${p.id}` : `failure:${p.message}`))])

describe('conversationOf', () => {
  it('builds user and assistant turns from deltas grouped by messageId', () => {
    const first = said('user', 'Fix ', 'u1')
    const events = [
      first,
      said('user', 'the bug', 'u1'),
      env('turn.started', { turnId: 't1' }),
      said('assistant', 'Looking', 'a1'),
      env('usage.updated', { used: 10 }),
      said('assistant', 'Second', 'a2'),
      said('assistant', ' at it', 'a1'),
      env('message.completed', { messageId: 'a1', role: 'assistant', final: true }),
      env('plan.updated', { entries: [] }),
      env('some.future.kind', { anything: true }),
      env('turn.finished', { turnId: 't1', stopReason: 'end_turn' }),
      // No messageId: grouped by contiguous role
      said('user', 'next'),
      said('user', ' please'),
      said('assistant', 'ok')
    ]
    const turns = conversationOf(events)
    expect(texts(turns)).toEqual([
      ['user', ['Fix the bug']],
      ['assistant', ['Looking at it', 'Second']],
      ['user', ['next please']],
      ['assistant', ['ok']]
    ])
    expect(turns[0]).toEqual({ id: first.eventId, role: 'user', timestamp: first.occurredAt, parts: [{ kind: 'text', text: 'Fix the bug' }] })
  })

  // Round 3 fix round, H9: a Claude or Codex conversation at c102087c draws each message the person sent as its own turn,
  // two in a row included (history/conversation.ts reduceTranscript, history/codexConversation.ts reduceCodexRollout), and
  // a turn is one bubble (toThreadMessages). An agent's conversation, replayed or live, does the same: only a chunk of the
  // same message joins one, by its messageId, or with none the unnamed text right before it
  it('draws two messages the person sent in a row as two turns, as a Claude or Codex conversation does', () => {
    const turns = conversationOf([
      said('user', '숫자 7만 답해.', 'u1'),
      said('user', '숫자 7만 답해.', 'u2'),
      said('assistant', '7', 'a1'),
      // A replayed message with no id, then the person's next prompt (the Host names it by its turn)
      said('user', 'old question'),
      said('user', 'new question', 't9'),
      said('assistant', 'answer', 'a2'),
      // Chunks of one message: by its id, or unnamed
      said('user', 'Fix ', 'u3'),
      said('user', 'the bug', 'u3'),
      said('assistant', 'ok', 'a3'),
      said('assistant', 'and more', 'a4'),
      said('user', 'next'),
      said('user', ' please')
    ])
    expect(texts(turns)).toEqual([
      ['user', ['숫자 7만 답해.']],
      ['user', ['숫자 7만 답해.']],
      ['assistant', ['7']],
      ['user', ['old question']],
      ['user', ['new question']],
      ['assistant', ['answer']],
      ['user', ['Fix the bug']],
      // The agent's messages in a row stay one turn, as an assistant run does in a Claude conversation
      ['assistant', ['ok', 'and more']],
      ['user', ['next please']]
    ])
    expect(new Set(turns.map((t) => t.id)).size).toBe(turns.length)
  })

  it('a tool_call_update that arrived before its tool_call still makes one tool part', () => {
    const turns = conversationOf([
      said('assistant', 'Editing', 'a1'),
      tool('tool.updated', { toolCallId: 'c1', status: 'in_progress' }),
      tool('tool.requested', { toolCallId: 'c1', title: 'Edit src/a.ts', kind: 'edit', status: 'pending', paths: ['src/a.ts'] }),
      tool('tool.result', { toolCallId: 'c1', status: 'completed', result: '{"ok":tr' }),
      // The result first, then the call: the call fills what is missing and leaves the outcome
      tool('tool.result', { toolCallId: 'c2', status: 'failed' }),
      tool('tool.requested', { toolCallId: 'c2', status: 'pending', paths: ['/x', '/y'] }),
      tool('tool.updated', { toolCallId: 'c3', kind: 'execute', title: 'npm test' })
    ])
    expect(turns).toHaveLength(1)
    expect(turns[0].parts).toEqual([
      { kind: 'text', text: 'Editing' },
      { kind: 'tool', id: 'c1', name: 'edit', target: 'Edit src/a.ts', outcome: { ok: true, detail: '' }, paths: ['src/a.ts'] },
      { kind: 'tool', id: 'c2', name: 'tool', target: '/x', outcome: { ok: false, detail: '' } },
      { kind: 'tool', id: 'c3', name: 'execute', target: 'npm test', outcome: null }
    ])
  })

  it('a duplicated eventId and every replayed event are skipped', () => {
    const hi = said('user', 'hi', 'u1')
    const result = tool('tool.result', { toolCallId: 'c1', status: 'completed' })
    const turns = conversationOf([
      said('user', 'old question', 'u0', { replayed: true }),
      said('assistant', 'old answer', 'a0', { replayed: true }),
      tool('tool.requested', { toolCallId: 'c0', title: 'old', kind: 'read' }, { replayed: true }),
      env('error', { code: 'UNKNOWN', message: 'old failure' }, { replayed: true }),
      hi,
      hi,
      said('assistant', 'hello', 'a1'),
      result,
      { ...result },
      env('error', { code: 'UNKNOWN', message: 'boom' })
    ])
    expect(texts(turns)).toEqual([
      ['user', ['hi']],
      ['assistant', ['hello', 'tool:c1', 'failure:boom']]
    ])
  })

  it('a message past 2,000,000 characters is cut and ends with an ellipsis', () => {
    const piece = 'a'.repeat(65_536)
    const events = Array.from({ length: 31 }, () => said('assistant', piece, 'a1')) // 2,031,616 characters
    events.push(tool('tool.requested', { toolCallId: 'c1', kind: 'read', title: 'Read x' }))
    events.push(said('assistant', 'after the tool', 'a2'))
    events.push(said('user', 'short'))
    const turns = conversationOf(events)
    const parts = turns[0].parts
    expect(parts.map((p) => p.kind)).toEqual(['text', 'tool'])
    const text = parts[0].kind === 'text' ? parts[0].text : ''
    expect(text).toHaveLength(TURN_TEXT_MAX)
    expect(text.endsWith('…')).toBe(true)
    expect(text.startsWith('aaaa')).toBe(true)
    expect(turns[1].parts).toEqual([{ kind: 'text', text: 'short' }])
  })

  it('a secret split across two deltas is redacted in the merged text', () => {
    // Each chunk as the normalizer hands it over (redacted alone), one journal line each
    const line = (text: string): ProviderEventEnvelope => {
      const [d] = normalizeUpdate({ update: { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text } } as AcpUpdate['update'], replaying: false }, 't1')
      return env(d.kind, d.payload)
    }
    const shown = (chunks: string[]): string => {
      const [turn] = conversationOf(chunks.map(line))
      return turn.parts[0].kind === 'text' ? turn.parts[0].text : ''
    }
    expect(shown(['use pass', 'word=hunter2 now'])).toBe('use password=[redacted] now')
    expect(shown(['the password=hun', 'ter2 ok'])).toBe('the password=[redacted] ok')
    const bearer = shown(['Authorization: Bearer eyJhbG', 'ciOiJIUzI1NiJ9.e30.sig done'])
    expect(bearer).toBe('Authorization: Bearer [redacted] done')
    expect(bearer).not.toMatch(/eyJhbG|ciOiJIUzI1NiJ9|e30\.sig/)
  })

  it('an error yields a failure part with its redacted message, or its code', () => {
    const turns = conversationOf([
      said('user', 'go'),
      env('error', { code: 'AUTH_REQUIRED', message: 'sign in: Bearer abc.def', agent: 'x' }),
      env('error', { code: 'PROTOCOL_ERROR' }),
      env('error', { code: 'UNKNOWN', message: '' })
    ])
    expect(turns[1]).toMatchObject({ role: 'assistant', parts: [
      { kind: 'failure', message: 'sign in: Bearer [redacted]' },
      { kind: 'failure', message: 'PROTOCOL_ERROR' },
      { kind: 'failure', message: 'UNKNOWN' }
    ] })
  })

  it('skips events whose payload is not the shape its kind promises', () => {
    const turns = conversationOf([
      env('message.delta', null),
      env('message.delta', { role: 'system', text: 'x' }),
      env('message.delta', { role: 'user', text: 5 }),
      env('tool.requested', { title: 'no id' }),
      env('error', 'not an object'),
      said('user', 'fine')
    ])
    expect(texts(turns)).toEqual([['user', ['fine']]])
  })
})

describe('chatTurnsOf', () => {
  const turns = (): ConvTurn[] =>
    conversationOf([
      said('user', 'first'),
      said('assistant', 'one'),
      said('user', 'second'),
      said('assistant', 'two'),
      tool('tool.requested', { toolCallId: 'c1', kind: 'edit', title: 'Edit a.ts\nwith a second line', paths: ['a.ts'] }),
      tool('tool.result', { toolCallId: 'c1', status: 'completed' }),
      tool('tool.requested', { toolCallId: 'c2', paths: ['/x'] }),
      env('error', { code: 'UNKNOWN', message: 'boom' })
    ])

  it('chatTurnsOf keeps the last n turns with tool names', () => {
    const t = turns()
    expect(chatTurnsOf(t, 2)).toEqual([
      { role: 'user', text: 'second', tools: [] },
      { role: 'assistant', text: 'two\n\nTurn failed: boom', tools: ['edit Edit a.ts … (ok)', 'tool /x'] }
    ])
    // The same lines `sessions read` gives for any other chat
    expect(chatTurnsOf(t, 2)).toEqual(t.slice(-2).map(chatTurnOf))
    expect(chatTurnsOf(t, 10)).toHaveLength(4)
    expect(chatTurnsOf(t, 0)).toEqual([])
  })
})

describe('resumeInputOf', () => {
  it('resumeInputOf lists requests oldest first and edited paths from edit tools only', () => {
    const t = conversationOf([
      said('user', 'r1'),
      said('assistant', 'working'),
      tool('tool.requested', { toolCallId: 'c1', kind: 'read', title: 'Read r.ts', paths: ['/r.ts'] }),
      tool('tool.requested', { toolCallId: 'c2', kind: 'edit', title: 'Edit a.ts', paths: ['/a.ts'] }),
      tool('tool.requested', { toolCallId: 'c3', kind: 'delete', paths: ['/d.ts'] }),
      tool('tool.requested', { toolCallId: 'c4', kind: 'move', title: 'Move', paths: ['/m1.ts', '/m2.ts'] }),
      tool('tool.requested', { toolCallId: 'c5', kind: 'execute', title: 'rm /e.ts', paths: ['/e.ts'] }),
      tool('tool.requested', { toolCallId: 'c6', kind: 'edit', title: 'Edit a.ts again', paths: ['/a.ts'] }),
      said('user', 'r2'),
      said('assistant', 'a2'),
      said('user', 'r3'),
      said('assistant', 'a3'),
      said('user', 'r4'),
      said('assistant', 'a4')
    ])
    const git: GitSummary = { branch: 'main', head: 'abc1234', changed: ['a.ts'], diffstat: null }
    const input = resumeInputOf(t, { cwd: 'D:/w', title: 'My task', git })
    expect(input).toEqual({
      cwd: 'D:/w',
      title: 'My task',
      git,
      requests: ['r1', 'r2', 'r3', 'r4'],
      editedFiles: ['/a.ts', '/d.ts', '/m1.ts', '/m2.ts'],
      editedFilesSource: 'transcript',
      tail: t.slice(-6).map((x) => ({ role: x.role, text: x.parts[0].kind === 'text' ? x.parts[0].text : '', timestamp: x.timestamp })),
      lastCommand: null,
      handoff: { state: 'none' }
    })
    expect(input.tail.map((m) => m.text)).toEqual(['r2', 'a2', 'r3', 'a3', 'r4', 'a4'])
  })
})
