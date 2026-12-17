// The stores of the agents whose whole state is one folder, as each left them on 2026-12-17: Grok Build 1.0.112 and 2.0.21,
// Kimi Code 2.10.1, Qwen Code 0.30.5, Pi 1.10.0. Copilot's is in copilotStore.test.ts.
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HOME_STORES, homeLastAnswer, readHomeTranscript } from './homeStores'

let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-home-'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const ID = '45520a98-afa0-4f10-aa17-e2ed52cfc157'
const AT = '2026-12-17T05:13:33.428Z'
const lines = (list: unknown[]): string => list.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n'
/** A file of the store, dated `at`. */
function put(rel: string, text: string, at = AT): string {
  const file = path.join(home, ...rel.split('/'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  fs.utimesSync(file, new Date(at), new Date(at))
  return file
}
const said = async (kind: keyof typeof HOME_STORES, id: string): Promise<string[]> => (await readHomeTranscript(kind, home, id, 100)).messages.map((m) => `${m.role}: ${m.text}`)

describe('Kimi Code', () => {
  const KID = `session_${ID}`
  const at = (id = KID): string => `sessions/wd_work_4ab5e59e3762/${id}`
  const state = (more: Record<string, unknown> = {}): string => JSON.stringify({ id: KID, version: 2, cwd: 'F:/work/쿠폰', archived: false, title: 'Fix the coupon', lastPrompt: 'go on', updatedAt: 1, ...more })
  const user = (text: string, kind = 'user'): unknown => ({ type: 'context.append_message', agentId: 'main', message: { role: 'user', content: [{ type: 'text', text }], origin: { kind } }, time: Date.parse(AT) })
  const part = (text: string, stepUuid: string, type = 'text'): unknown => ({ type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid, part: { type, text } }, time: Date.parse(AT) })

  it('lists what was asked, under its title and folder, dated by its last line', async () => {
    put(`${at()}/state.json`, state())
    put(`${at()}/agents/main/wire.jsonl`, lines([user('Fix the coupon')]))
    put(`${at('session_put-away')}/state.json`, state({ archived: true }))
    put(`${at('session_put-away')}/agents/main/wire.jsonl`, '')
    put(`${at('session_nothing-asked')}/state.json`, state({ lastPrompt: undefined, title: 'New Session' }))
    put(`${at('session_nothing-asked')}/agents/main/wire.jsonl`, '')
    put(`${at('session_torn')}/state.json`, '{"id":"ses')
    expect(await HOME_STORES.kimi.list(home, { platform: 'win32' })).toEqual([{ kind: 'kimi', store: 'kimi', id: KID, title: 'Fix the coupon', folder: 'F:\\work\\쿠폰', updatedAt: AT }])
  })

  it('reads what was said, without what Kimi put in or the person took back', async () => {
    put(`${at()}/agents/main/wire.jsonl`, lines([{ type: 'metadata' }, user('one'), user('<system-reminder>', 'injection'), part('think', 's1', 'think'), part('a', 's1'), part('b ', 's1'), part('c', 's2'), user('a mistake'), part('oh', 's3'), { type: 'context.undo', agentId: 'main', count: 1 }, user('two'), '{"half']))
    expect(await said('kimi', KID)).toEqual(['user: one', 'assistant: ab', 'assistant: c', 'user: two'])
    expect(await homeLastAnswer('kimi', home, KID)).toBeNull()
    put(`${at()}/agents/main/wire.jsonl`, lines([user('one'), part('a', 's1'), part('c', 's2')]))
    expect(await homeLastAnswer('kimi', home, KID)).toBe('c')
  })
})

describe('Qwen Code, a conversation that starts with a lot', () => {
  it('is listed by what was asked after it, however long its first line is', async () => {
    const picture = { uuid: 'u1', parentUuid: null, sessionId: ID, timestamp: AT, type: 'user', cwd: 'F:\\work', message: { role: 'user', parts: [{ inlineData: { data: 'x'.repeat(900_000) } }, { text: 'What is this?' }] } }
    put(`projects/f--work/chats/${ID}.jsonl`, lines([picture]))
    expect(await HOME_STORES.qwen.list(home)).toMatchObject([{ id: ID, title: 'What is this?', folder: 'F:\\work' }])
    const system = { uuid: 'u0', parentUuid: null, sessionId: ID, timestamp: AT, type: 'system', cwd: 'F:\\work' }
    put(`projects/f--work/chats/${ID}.jsonl`, lines([system, picture]))
    expect(await HOME_STORES.qwen.list(home)).toMatchObject([{ title: 'What is this?' }])
  })
})

describe('Qwen Code', () => {
  const at = `projects/f--work/chats/${ID}`
  let n = 0
  const rec = (type: string, parts: unknown[], more: Record<string, unknown> = {}): Record<string, unknown> => ({ uuid: `u${++n}`, parentUuid: n === 1 ? null : `u${n - 1}`, sessionId: ID, timestamp: AT, type, cwd: 'F:\\work\\쿠폰', message: { role: 'user', parts }, ...more })
  beforeEach(() => {
    n = 0
  })

  it('lists what was asked, by its title or its first words', async () => {
    put(`${at}.jsonl`, lines([rec('user', [{ text: 'Fix  the\ncoupon' }], { provenance: 'real_user' })]))
    put('projects/f--work/chats/11111111-2222-4333-8444-555555555555.jsonl', lines([rec('system', [])]))
    put('projects/f--work/memory/notes.md', 'x')
    const row = { kind: 'qwen', store: 'qwen', id: ID, title: 'Fix the coupon', folder: 'F:\\work\\쿠폰', updatedAt: AT }
    expect(await HOME_STORES.qwen.list(home)).toEqual([row])
    put(`${at}.title.json`, '{"version":1,"displayName":"The coupon","source":"prompt"}')
    expect(await HOME_STORES.qwen.list(home)).toEqual([{ ...row, title: 'The coupon' }])
  })

  it('reads the branch the conversation is on, the person\'s words and the answers', async () => {
    const all = [
      rec('user', [{ text: 'one' }], { provenance: 'real_user' }), // u1
      rec('system', [{ text: 'permissions' }], { provenance: 'system' }),
      rec('assistant', [{ functionCall: {} }]),
      rec('tool_result', [{ functionResponse: {} }]),
      rec('assistant', [{ text: 'hidden', thought: true }, { text: 'a' }]), // u5
      rec('user', [{ text: 'taken back' }]),
      rec('assistant', [{ text: 'oh' }]),
      rec('user', [{ text: 'two, with a file put in' }], { parentUuid: 'u5', systemPayload: { displayText: 'two' } }),
      rec('user', [{ text: 'a mod wrote this' }], { provenance: 'mod_prompt' }),
      rec('assistant', [{ text: 'b' }]),
      '{"half'
    ]
    put(`${at}.jsonl`, lines(all))
    expect(await said('qwen', ID)).toEqual(['user: one', 'assistant: a', 'user: two', 'assistant: b'])
    expect(await homeLastAnswer('qwen', home, ID)).toBe('b')
  })
})

describe('Pi', () => {
  const file = `sessions/--F--work--/2026-12-17T05-04-29-819Z_${ID}.jsonl`
  const head = { type: 'session', version: 3, id: ID, timestamp: AT, cwd: 'F:\\work\\쿠폰' }
  const msg = (id: string, parentId: string | null, role: string, content: unknown): unknown => ({ type: 'message', id, parentId, timestamp: AT, message: { role, content } })
  const text = (t: string): unknown => [{ type: 'text', text: t }]

  it('lists what was asked, by its first words until it is named', async () => {
    put(file, lines([head, msg('a', null, 'system', ''), msg('b', 'a', 'user', text('Fix the\ncoupon'))]))
    put('sessions/--F--work--/2026-12-17T06-04-29-819Z_11111111-2222-4333-8444-555555555555.jsonl', lines([{ ...head, id: '11111111-2222-4333-8444-555555555555' }]))
    const row = { kind: 'pi', store: 'pi', id: ID, title: 'Fix the coupon', folder: 'F:\\work\\쿠폰', updatedAt: AT }
    expect(await HOME_STORES.pi.list(home)).toEqual([row])
    const later = '2026-12-17T06:00:00.000Z'
    put(file, lines([head, msg('b', null, 'user', 'Fix the coupon'), { type: 'session_info', id: 'c', parentId: 'b', name: 'first' }, { type: 'session_info', id: 'd', parentId: 'c', name: ' The coupon ' }]), later)
    expect(await HOME_STORES.pi.list(home)).toEqual([{ ...row, title: 'The coupon', updatedAt: later }])
  })

  it('reads the branch the conversation is on', async () => {
    put(file, lines([head, msg('a', null, 'user', text('one')), msg('b', 'a', 'assistant', [{ type: 'thinking', thinking: 'x' }, ...(text('answer ') as unknown[]), { type: 'toolCall' }]), msg('c', 'b', 'toolResult', text('out')), msg('d', 'b', 'user', text('two')), msg('e', 'd', 'assistant', text('last')), '{"half']))
    expect(await said('pi', ID)).toEqual(['user: one', 'assistant: answer', 'user: two', 'assistant: last'])
    expect(await homeLastAnswer('pi', home, ID)).toBe('last')
  })
})

describe('Grok Build', () => {
  const V1 = `sessions/F%3A%5Cwork/${ID}`
  const up = (sessionUpdate: string, text?: string): unknown => ({ timestamp: 1797484055, timestamp_us: Date.parse(AT) * 1000, method: 'session/update', params: { sessionId: ID, update: { sessionUpdate, ...(text !== undefined ? { content: { type: 'text', text } } : {}) } } })
  const summary = (more: Record<string, unknown> = {}): string => JSON.stringify({ info: { id: ID, cwd: 'F:\\work\\쿠폰' }, session_summary: 'Fix', generated_title: 'Fix the coupon', updated_at: '2026-12-17T05:12:13.394202Z', num_messages: 4, ...more })

  it('1.x: lists what was asked and reads it', async () => {
    put(`${V1}/summary.json`, summary())
    put(`${V1}/updates.jsonl`, lines([up('user_message_chunk', 'one'), up('agent_thought_chunk', 'hm'), up('agent_message_chunk', 'a'), up('agent_message_chunk', 'b'), up('tool_call'), up('agent_message_chunk', 'c'), up('user_message_chunk', 'two'), '{"half']))
    put('sessions/F%3A%5Cwork/nothing-asked/summary.json', summary({ info: { id: 'nothing-asked', cwd: 'F:\\work' }, num_messages: 0 }))
    put('sessions/session_search.sqlite', '')
    expect(await HOME_STORES.grok.list(home)).toEqual([{ kind: 'grok', store: 'grok-v1', id: ID, title: 'Fix the coupon', folder: 'F:\\work\\쿠폰', updatedAt: '2026-12-17T05:12:13.394Z' }])
    expect((await readHomeTranscript('grok', home, ID, 100)).messages[0]).toEqual({ role: 'user', text: 'one', timestamp: AT })
    expect(await said('grok', ID)).toEqual(['user: one', 'assistant: ab', 'assistant: c', 'user: two'])
  })

  /** A 2.x session folder: a SQLite store of blobs by their hash, whose root lists the messages (protobuf field 1). */
  function v2(id: string, messages: unknown[], meta: Record<string, unknown> = {}): void {
    const dir = path.join(home, 'agent-host', 'sessions', id)
    fs.mkdirSync(dir, { recursive: true })
    const db = new DatabaseSync(path.join(dir, 'session.sqlite'))
    db.exec('CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)')
    const keep = (b: Buffer): Buffer => {
      const h = createHash('sha256').update(b).digest()
      db.prepare('INSERT INTO cursorDiskKV VALUES (?, ?)').run(`agentKv:blob:${h.toString('hex')}`, b)
      return h
    }
    const hashes = messages.map((m) => keep(Buffer.from(JSON.stringify(m))))
    // Field 1 for each message, then a field numbered over 15 (a tag of two bytes), a number and a longer one
    const root = keep(Buffer.concat([...hashes.map((h) => Buffer.concat([Buffer.from([0x0a, 32]), h])), Buffer.from([0x92, 0x01, 2, 9, 9, 0x50, 0xac, 0x02]), Buffer.from([0x2a, 0xc8, 0x01]), Buffer.alloc(200, 0x0a)]))
    db.close()
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ schemaVersion: 1, sessionId: id, updatedAtMs: Date.parse(AT), title: 'Fix the coupon', isArchived: false, workspacePaths: ['F:\\work\\쿠폰'], latestRootBlobIdHex: messages.length === 0 ? createHash('sha256').digest('hex') : root.toString('hex'), ...meta }))
  }

  it('2.x: lists what was asked and reads it', async () => {
    const asked = (t: string): unknown => ({ role: 'user', content: [{ type: 'text', text: `<user_query>\n${t}\n</user_query>` }] })
    v2(ID, [{ role: 'system', content: 'You are' }, { role: 'user', content: '<user_info>\nOS Version: win32' }, asked('one'), { role: 'assistant', content: [{ type: 'reasoning', text: 'hm' }, { type: 'tool-call' }] }, { role: 'tool', content: [] }, { role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }])
    v2('22222222-2222-4333-8444-555555555555', [])
    v2('33333333-2222-4333-8444-555555555555', [asked('x')], { isArchived: true })
    v2('44444444-2222-4333-8444-555555555555', [asked('no title yet')], { title: null })
    const row = { kind: 'grok', store: 'grok-v2', id: ID, title: 'Fix the coupon', folder: 'F:\\work\\쿠폰', updatedAt: AT }
    expect(await HOME_STORES.grok.list(home)).toEqual([{ ...row, id: '44444444-2222-4333-8444-555555555555', title: '44444444-2222-4333-8444-555555555555' }, row])
    expect(await said('grok', ID)).toEqual(['user: one', 'assistant: ab'])
    expect(await homeLastAnswer('grok', home, ID)).toBe('ab')
  })
})

describe('every store', () => {
  it('is empty with no folder, rejects one that cannot be read, and takes no id that is not one', async () => {
    for (const [kind, store] of Object.entries(HOME_STORES)) {
      expect(await store.list(path.join(home, 'none')), kind).toEqual([])
      const root = { copilot: 'session-state', grok: 'sessions', kimi: 'sessions', qwen: 'projects', pi: 'sessions' }[kind]!
      const at = path.join(home, kind)
      fs.mkdirSync(at)
      fs.writeFileSync(path.join(at, root), 'a file')
      await expect(store.list(at), kind).rejects.toThrow()
      for (const id of ['../..', '', 'none']) expect(await readHomeTranscript(kind as keyof typeof HOME_STORES, home, id, 10), kind).toEqual({ messages: [], truncated: false })
    }
  })
  it('gives the newest messages it is asked for', async () => {
    put(`sessions/w/2026_${ID}.jsonl`, lines([{ type: 'session', id: ID, cwd: '/w' }, ...['a', 'b', 'c'].map((t, i) => ({ type: 'message', id: `${i}`, parentId: i === 0 ? null : `${i - 1}`, message: { role: 'user', content: t } }))]))
    expect(await readHomeTranscript('pi', home, ID, 2)).toMatchObject({ messages: [{ text: 'b' }, { text: 'c' }], truncated: true })
  })
})
