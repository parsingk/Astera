// What each agent's own record holds of a conversation, as the turns the conversation view draws: what was said, and the tools
// the agent ran with how each came out. The shapes of the tool records are those of real conversations (Copilot 1.0.128, Grok
// 1.0.112 and 2.0.21, Kimi 2.10.1, Qwen 0.30.5, Pi 1.10.0, DeepSeek 0.3.0-rc.2), of OpenCode's published types (@opencode-ai/sdk
// 1.19.6) and of Hermes Agent's source; Antigravity's calls say nothing of how they came out.
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as zlib from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createConversationReader, type ConversationAt } from './conversation'
import type { AgentHistoryKind } from './types'

const ID = '45520a98-afa0-4f10-aa17-e2ed52cfc157'
const AT = '2026-12-17T05:13:33.428Z'
const MS = Date.parse(AT)

let root: string
let logs: string[]
let clock: number
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-conv-'))
  logs = []
  clock = 0
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const lines = (list: unknown[]): string => list.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n'
function put(rel: string, data: string | Buffer): string {
  const file = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
  return file
}
/** Its account's folder is `root`, but OpenCode's, which its environment names. */
const at = (kind: AgentHistoryKind, id = ID): ConversationAt => ({ kind, id, env: { XDG_DATA_HOME: root }, homedir: path.join(root, 'nowhere'), ownDir: root })
const reader = (): ReturnType<typeof createConversationReader> => createConversationReader({ log: (m) => logs.push(m), now: () => clock })

/** One line a turn: who, and its parts in order, a tool with `+` for one that came out well, `-` for one that did not. */
async function drawn(kind: AgentHistoryKind, id = ID): Promise<string[]> {
  const r = await reader().read(at(kind, id))
  if (r === null) throw new Error(`no conversation: ${logs.join('; ')}`)
  expect(new Set(r.turns.map((t) => t.id)).size).toBe(r.turns.length)
  return r.turns.map((t) => `${t.role}: ${t.parts.map((p) => (p.kind === 'text' ? p.text : p.kind === 'tool' ? `[${p.outcome === null ? '' : p.outcome.ok ? '+' : '-'}${p.name} ${p.target}]` : '?')).join(' ')}`)
}

describe('a conversation, with the tools the agent ran', () => {
  it('Copilot CLI', async () => {
    const said = (type: string, content: string): unknown => ({ type, data: { content }, timestamp: AT })
    const start = (toolCallId: string, toolName: string, args: unknown, more = {}): unknown => ({ type: 'tool.execution_start', data: { toolCallId, toolName, arguments: args }, timestamp: AT, ...more })
    const end = (toolCallId: string, success: boolean, more = {}): unknown => ({ type: 'tool.execution_complete', data: { toolCallId, success, result: { content: 'x' } }, timestamp: AT, ...more })
    put(`session-state/${ID}/events.jsonl`, lines([
      said('user.message', 'one'), said('assistant.message', ''), start('c1', 'powershell', { command: 'npm test', description: 'run it' }), start('c2', 'create', { path: 'a.txt', file_text: 'hi' }),
      start('c9', 'view', { path: 'theirs' }, { agentId: 'sub' }), end('c9', true, { agentId: 'sub' }), end('c2', false), end('c1', true), said('assistant.message', 'done'), said('user.message', 'two'), start('c3', 'glob', { paths: ['.'], pattern: '*.ts' }), '{"half'
    ]))
    expect(await drawn('copilot')).toEqual(['user: one', 'assistant: [+powershell npm test] [-create a.txt] done', 'user: two', 'assistant: [glob *.ts]'])
  })

  it('Grok Build 1.x', async () => {
    const up = (update: Record<string, unknown>): unknown => ({ timestamp_us: MS * 1000, params: { sessionId: ID, update } })
    const text = (sessionUpdate: string, t: string): unknown => up({ sessionUpdate, content: { type: 'text', text: t } })
    put(`sessions/F%3A%5Cwork/${ID}/updates.jsonl`, lines([
      text('user_message_chunk', 'one'), text('agent_message_chunk', 'a'), text('agent_message_chunk', 'b'),
      up({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'run_terminal_command', rawInput: { command: 'echo hi', description: 'run it' }, _meta: { 'x.ai/tool': { name: 'run_terminal_command' } } }),
      up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', kind: 'execute', title: 'Execute `echo hi`' }), up({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput: { exit_code: 0 } }),
      up({ sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'write', rawInput: { content: 'x', file_path: 'a.txt' } }), up({ sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'failed' }), text('agent_message_chunk', 'c')
    ]))
    expect(await drawn('grok')).toEqual(['user: one', 'assistant: ab [+run_terminal_command echo hi] [-write a.txt] c'])
  })

  it('Grok Build 2.x', async () => {
    const dir = path.join(root, 'agent-host', 'sessions', ID)
    fs.mkdirSync(dir, { recursive: true })
    const db = new DatabaseSync(path.join(dir, 'session.sqlite'))
    db.exec('CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)')
    const keep = (b: Buffer): Buffer => {
      const h = createHash('sha256').update(b).digest()
      db.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)').run(`agentKv:blob:${h.toString('hex')}`, b)
      return h
    }
    const call = (toolCallId: string, toolName: string, args: unknown): unknown => ({ type: 'tool-call', toolCallId, toolName, args })
    const result = (toolCallId: string, outputDigest: unknown): unknown => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId, result: 'x' }], id: toolCallId, ...(outputDigest ? { providerOptions: { cursor: { highLevelToolCallResult: { outputDigest } } } } : {}) })
    const messages = [
      { role: 'user', content: [{ type: 'text', text: '<user_query>\none\n</user_query>' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'look' }, call('c1', 'Shell', { command: 'ls', description: 'd' }), call('c2', 'Shell', { command: 'rm x' }), call('c3', 'Write', { path: 'n.txt', contents: 'hello' })] },
      result('c1', { success: { command: 'ls' }, isBackground: false }), result('c2', { rejected: { command: 'rm x' } }), result('c3', undefined), { role: 'assistant', content: [{ type: 'text', text: 'done' }] }
    ]
    const hashes = messages.map((m) => keep(Buffer.from(JSON.stringify(m))))
    const top = keep(Buffer.concat(hashes.map((h) => Buffer.concat([Buffer.from([0x0a, 32]), h]))))
    db.close()
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ latestRootBlobIdHex: top.toString('hex') }))
    // Without the digest nothing says how it came out
    expect(await drawn('grok')).toEqual(['user: one', 'assistant: look [+Shell ls] [-Shell rm x] [Write n.txt] done'])
  })

  it('Kimi Code, without what the person took back', async () => {
    const user = (text: string): unknown => ({ type: 'context.append_message', message: { role: 'user', content: [{ type: 'text', text }], origin: { kind: 'user' } }, time: MS })
    const ev = (event: unknown): unknown => ({ type: 'context.append_loop_event', agentId: 'main', event, time: MS })
    const part = (text: string, stepUuid: string): unknown => ev({ type: 'content.part', stepUuid, part: { type: 'text', text } })
    const call = (toolCallId: string, name: string, args: unknown, stepUuid: string): unknown => ev({ type: 'tool.call', uuid: `u-${toolCallId}`, stepUuid, toolCallId, name, args })
    const result = (toolCallId: string, isError?: boolean): unknown => ev({ type: 'tool.result', toolCallId, result: { output: 'x', ...(isError === undefined ? {} : { isError }) } })
    put(`sessions/wd/${ID}/agents/main/wire.jsonl`, lines([
      user('one'), part('a', 's1'), call('c1', 'Bash', { command: 'echo hi', description: 'd' }, 's1'), part('b', 's1'), result('c1', false), call('c2', 'Write', { content: 'x', path: 'n.txt' }, 's2'), result('c2'), call('c3', 'Bash', { command: 'rm x' }, 's3'), result('c3', true),
      user('a mistake'), call('c4', 'Bash', { command: 'gone' }, 's4'), { type: 'context.undo', count: 1 }, user('two')
    ]))
    expect(await drawn('kimi')).toEqual(['user: one', 'assistant: ab [+Bash echo hi] [+Write n.txt] [-Bash rm x]', 'user: two'])
  })

  it('Qwen Code', async () => {
    let n = 0
    const rec = (type: string, parts: unknown[], more = {}): unknown => ({ uuid: `u${++n}`, parentUuid: n === 1 ? null : `u${n - 1}`, timestamp: AT, type, message: { parts }, ...more })
    const call = (id: string, name: string, args: unknown): unknown => ({ functionCall: { id, name, args } })
    const result = (callId: string, status: string): unknown => rec('tool_result', [{ functionResponse: { id: callId } }], { toolCallResult: { callId, status } })
    put(`projects/f--work/chats/${ID}.jsonl`, lines([
      rec('user', [{ text: 'one' }]), rec('assistant', [{ text: 'hm', thought: true }, { text: 'look' }, call('c1', 'run_shell_command', { command: 'ls', is_background: false }), call('c2', 'write_file', { file_path: 'a.txt', content: 'x' })]),
      result('c1', 'success'), result('c2', 'cancelled'), rec('assistant', [call('c3', 'run_shell_command', { command: 'x' })]), result('c3', 'error'), rec('assistant', [{ text: 'done' }])
    ]))
    expect(await drawn('qwen')).toEqual(['user: one', 'assistant: look [+run_shell_command ls] [-write_file a.txt] [-run_shell_command x] done'])
  })

  it('Pi', async () => {
    const msg = (id: string, parentId: string | null, message: unknown): unknown => ({ type: 'message', id, parentId, timestamp: AT, message })
    const call = (id: string, name: string, args: unknown): unknown => ({ type: 'toolCall', id, name, arguments: args })
    const result = (toolCallId: string, isError: boolean): unknown => ({ role: 'toolResult', toolCallId, content: [{ type: 'text', text: 'out' }], isError })
    put(`sessions/--F--work--/2026-12-17T05-04-29-819Z_${ID}.jsonl`, lines([
      { type: 'session', id: ID, cwd: 'F:\\work' }, msg('a', null, { role: 'user', content: 'one' }), msg('b', 'a', { role: 'assistant', content: [{ type: 'text', text: 'look' }, call('c1', 'bash', { command: 'ls' }), call('c2', 'write', { content: 'hello.', path: 'n.txt' })] }),
      msg('c', 'b', result('c1', false)), msg('d', 'c', result('c2', true)), msg('e', 'd', { role: 'assistant', content: [{ type: 'text', text: 'done' }] })
    ]))
    expect(await drawn('pi')).toEqual(['user: one', 'assistant: look [+bash ls] [-write n.txt] done'])
  })

  it('DeepSeek Harness', async () => {
    const ev = (type: string, data: unknown): unknown => ({ type, time: MS, data })
    const call = (id: string, args: unknown): unknown => ({ type: 'tool-call', id, name: 'pwsh', arguments: JSON.stringify(args) })
    const answer = (content: unknown[]): unknown => ev('assistant/message', { message: { role: 'assistant', content } })
    const result = (toolCallId: string, isError: boolean): unknown => ev('tool/result', { message: { role: 'tool', toolCallId, content: [], isError } })
    const all = [
      { type: 'session', version: 4, id: ID, cwd: 'F:\\work' }, ev('user/message', { content: [{ type: 'text', text: 'one' }], source: { kind: 'user' } }), answer([{ type: 'text', text: 'look' }, call('c1', { command: 'ls', description: 'd' })]),
      ev('tool/call', { callId: 'c1', name: 'pwsh', arguments: '{}' }), result('c1', false), answer([call('c2', { command: 'rm x' })]), result('c2', true), answer([{ type: 'tool-call', id: 'c3', name: 'pwsh', arguments: '{"half' }])
    ]
    put(`sessions/--F-work--/${ID}/session.v4.jsonl.zstd`, Buffer.concat(all.map((e) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(e) + '\n')))))
    expect(await drawn('deepseek-harness')).toEqual(['user: one', 'assistant: look [+pwsh ls] [-pwsh rm x] [pwsh ]'])
  })

  it('Hermes Agent', async () => {
    const db = new DatabaseSync(path.join(root, 'state.db'))
    db.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, tool_call_id TEXT, tool_name TEXT, timestamp REAL,
      _compressed_summary INTEGER DEFAULT 0, active INTEGER DEFAULT 1, compacted INTEGER DEFAULT 0, display_metadata TEXT, message_uid TEXT)`)
    const put = db.prepare('INSERT INTO messages (session_id, role, content, tool_calls, tool_call_id, timestamp, active, compacted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    const calls = (...list: [string, string, unknown][]): string => JSON.stringify(list.map(([id, name, args]) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })))
    let s = MS / 1000
    const row = (role: string, content: string | null, toolCalls: string | null = null, toolCallId: string | null = null, active = 1): unknown => put.run(ID, role, content, toolCalls, toolCallId, s++, active, active ? 0 : 1)
    row('user', 'one')
    const made = calls(['c1', 'terminal', { command: 'ls' }], ['c2', 'terminal', { command: 'x' }], ['c3', 'write_file', { content: 'x', path: 'n.txt' }], ['c4', 'web_extract', { urls: ['u'], query: 'q' }], ['c5', 'read_file', { path: 'gone' }])
    row('assistant', 'look', made, null, 0)
    row('assistant', '', made) // a compaction's later copy of the calls
    row('tool', '{"output": "", "exit_code": 0, "error": null}', null, 'c1')
    row('tool', '{"output": "", "exit_code": 2}', null, 'c2')
    row('tool', '{"success": false, "error": "no"}', null, 'c3')
    row('tool', '{"results": [{"error": "one of them"}]}', null, 'c4')
    row('tool', 'Error executing tool', null, 'c5')
    row('assistant', 'done')
    put.run('another', 'user', 'theirs', null, null, s, 1, 0)
    db.close()
    expect(await drawn('hermes')).toEqual(['user: one', 'assistant: look [+terminal ls] [-terminal x] [-write_file n.txt] [+web_extract q] [-read_file gone] done'])
  })

  it('OpenCode 1.x and 2.x', async () => {
    const tool = (status: string, input: unknown): Record<string, unknown> => ({ type: 'tool', state: { status, input } })
    const v1 = { a: { ...tool('completed', { command: 'ls', description: 'd' }), callID: 'c1', tool: 'bash' }, b: { ...tool('error', { content: 'x', filePath: 'n.txt' }), callID: 'c2', tool: 'write' }, c: { ...tool('running', { pattern: '*.ts' }), callID: 'c3', tool: 'glob' } }
    fs.mkdirSync(path.join(root, 'opencode'))
    const file = path.join(root, 'opencode', 'opencode.db')
    const one = new DatabaseSync(file)
    one.exec(`CREATE TABLE session (id TEXT PRIMARY KEY); CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)`)
    const m1 = one.prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
    const p1 = one.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)')
    m1.run('m1', 'ses_t', MS, '{"role":"user"}')
    m1.run('m2', 'ses_t', MS + 1, '{"role":"assistant"}')
    m1.run('m3', 'ses_t', MS + 2, '{"role":"assistant"}')
    ;[['p1', 'm1', { type: 'text', text: 'one' }], ['p2', 'm2', { type: 'text', text: 'look' }], ['p3', 'm2', v1.a], ['p4', 'm2', v1.b], ['p5', 'm3', v1.c]].forEach(([id, m, d], i) => p1.run(id as string, m as string, 'ses_t', MS + i, JSON.stringify(d)))
    one.close()
    const expected = ['user: one', 'assistant: look [+bash ls] [-write n.txt] [glob *.ts]']
    expect(await drawn('opencode', 'ses_t')).toEqual(expected)
    fs.rmSync(file)
    const two = new DatabaseSync(file)
    two.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY); CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
      CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, session_id TEXT, type TEXT, data TEXT, PRIMARY KEY (message_id, ordinal))`)
    const m2 = two.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
    const p2 = two.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?)')
    m2.run('m1', 'ses_t', 'user', 1, MS, '{"text":"one"}')
    m2.run('m2', 'ses_t', 'assistant', 2, MS + 1, '{}')
    m2.run('m3', 'ses_t', 'assistant', 3, MS + 2, '{}')
    const named = (d: Record<string, unknown>): string => JSON.stringify({ type: 'tool', id: d.callID, name: d.tool, state: d.state })
    p2.run('m2', 0, 'ses_t', 'text', '{"text":"look"}')
    p2.run('m2', 1, 'ses_t', 'tool', named(v1.a))
    p2.run('m2', 2, 'ses_t', 'tool', named(v1.b))
    p2.run('m3', 0, 'ses_t', 'tool', named(v1.c))
    two.close()
    expect(await drawn('opencode', 'ses_t')).toEqual(expected)
  })

  it('Antigravity, whose record does not say how a tool came out', async () => {
    const model = (more: Record<string, unknown>): unknown => ({ source: 'MODEL', created_at: AT, ...more })
    put(`antigravity-cli/brain/${ID}/.system_generated/logs/transcript.jsonl`, lines([
      { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>one</USER_REQUEST>', created_at: AT }, model({ type: 'PLANNER_RESPONSE', content: 'look', tool_calls: [{ name: 'run_command', args: { Cwd: '"F:\\\\w"', CommandLine: '"npm test"' } }, { name: 'view_file', args: { AbsolutePath: 'F:\\w\\a.ts' } }] }),
      model({ type: 'GENERIC', content: 'output' }), model({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'list_agents' }] }), model({ type: 'PLANNER_RESPONSE', content: 'done' })
    ]))
    expect(await drawn('antigravity')).toEqual(['user: one', 'assistant: look [run_command npm test] [view_file F:\\w\\a.ts] [list_agents ] done'])
  })
})

describe('reading a conversation again', () => {
  const file = (): string => path.join(root, 'session-state', ID, 'events.jsonl')
  const said = (type: string, content: string, timestamp?: string): unknown => ({ type, data: { content }, ...(timestamp ? { timestamp } : {}) })
  const write = (...list: unknown[]): void => void put(`session-state/${ID}/events.jsonl`, lines(list))
  const turns = async (r: ReturnType<typeof reader>): Promise<number | undefined> => (await r.read(at('copilot')))?.turns.length

  it('reads it once while its file stands, however many ask at once, and again when it changed', async () => {
    write(said('user.message', 'one'))
    const r = reader()
    const [a, b] = await Promise.all([r.read(at('copilot')), r.read(at('copilot'))])
    expect(a?.turns).toHaveLength(1)
    expect(b?.turns).toBe(a?.turns)
    expect((await r.read(at('copilot')))?.turns).toBe(a?.turns)
    write(said('user.message', 'one'), said('assistant.message', 'answer'))
    expect(await turns(r)).toBe(2)
  })

  it('keeps a turn\u2019s id as the conversation grows, and never gives it to another conversation\u2019s', async () => {
    write(said('user.message', 'one'), said('assistant.message', 'a'))
    const r = reader()
    const first = await r.read(at('copilot'))
    write(said('user.message', 'one'), said('assistant.message', 'a'), said('user.message', 'two'))
    expect((await r.read(at('copilot')))?.turns.slice(0, 2).map((t) => t.id)).toEqual(first?.turns.map((t) => t.id))
    const OTHER = '11111111-2222-4333-8444-555555555555'
    put(`session-state/${OTHER}/events.jsonl`, lines([said('user.message', 'x')]))
    expect(first?.turns.map((t) => t.id)).not.toContain((await r.read(at('copilot', OTHER)))?.turns[0].id)
  })

  it('does not spend its time on a conversation that takes long to read and is written to all the time', async () => {
    write(said('user.message', 'one'))
    // Each look at the clock is 100 ms later: this read took that long
    const slow = createConversationReader({ now: () => (clock += 100) })
    await slow.read(at('copilot'))
    write(said('user.message', 'one'), said('assistant.message', 'a'))
    expect((await slow.read(at('copilot')))?.turns).toHaveLength(1)
    clock += 2_000
    expect((await slow.read(at('copilot')))?.turns).toHaveLength(2)
  })

  it('is null for one that is not there, untold, and for one it cannot read, told once', async () => {
    const r = reader()
    expect(await r.read(at('copilot'))).toBeNull()
    expect(await r.read(at('copilot', '../..'))).toBeNull()
    expect(logs).toEqual([])
    fs.writeFileSync(path.join(root, 'state.db'), 'not a database')
    expect(await r.read(at('hermes'))).toBeNull()
    fs.writeFileSync(path.join(root, 'state.db'), 'not a database either')
    clock += 60_000
    expect(await r.read(at('hermes'))).toBeNull()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('state.db')
  })

  it('tries one it could not read again in a while, though nothing was written to it', async () => {
    write(said('user.message', 'one'))
    const r = reader()
    const busy = vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(new Error('EBUSY'))
    expect(await r.read(at('copilot'))).toBeNull()
    expect(await r.read(at('copilot'))).toBeNull()
    expect(busy).toHaveBeenCalledTimes(1)
    clock += 10_000
    expect(await turns(r)).toBe(1)
    busy.mockRestore()
  })

  it('tells what was said last and when, without keeping the whole of it', async () => {
    const tool = { type: 'tool.execution_start', data: { toolCallId: 'c', toolName: 'view', arguments: {} } }
    write(said('user.message', 'one', AT), said('assistant.message', 'the answer', '2026-12-17T06:00:00.000Z'), { ...tool, timestamp: '2026-12-17T06:01:00.000Z' })
    const r = reader()
    expect(await r.last(at('copilot'))).toEqual({ text: 'the answer', at: '2026-12-17T06:01:00.000Z' })
    // Nothing in it says when: its file does
    write(said('user.message', 'two'))
    fs.utimesSync(file(), new Date(AT), new Date(AT))
    expect(await r.last(at('copilot'))).toEqual({ text: 'two', at: AT })
    // What is kept of it is no conversation to answer with
    expect(await turns(r)).toBe(1)
    expect(await r.last(at('copilot', 'none'))).toBeNull()
  })
})
