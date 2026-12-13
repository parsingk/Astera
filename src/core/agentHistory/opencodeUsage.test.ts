// An OpenCode terminal's usage, from OpenCode's own store (model profiles design 3.9, measured shapes in r12): each
// assistant message names its model and its tokens, 1.19.6 in `message`, 2.5.1 in `session_message`. The databases here
// are built by the test in the temp folder; the person's store is never opened.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readOpencodeUsage } from './opencodeUsage'
import type { ModelBinding } from '../modelProfiles/types'

let dir: string
let dbPath: string
beforeEach(async () => {
  dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'astera-ocu-'))
  dbPath = path.join(dir, 'opencode.db')
})
afterEach(async () => {
  await fs.promises.rm(dir, { recursive: true, force: true })
})

const J = JSON.stringify
const SES = 'ses_a1B2c3D4e5F6g7H8i9J0k1L2m3'
const OTHER = 'ses_zzzzzzzzzzzzzzzzzzzzzzzzzz'
const AGENT = 'ext_0000c0de'
const BINDING: ModelBinding = {
  profileId: 'mp_0123456789ab',
  revision: 2,
  name: 'GPT OSS',
  modelProviderId: 'ollama',
  modelId: 'gpt-oss:20b',
  baseUrl: 'http://127.0.0.1:11434',
  runtimeId: 'local',
  billingKind: 'local',
  authKind: 'local-no-auth'
}
const NO_PROFILE = { modelProfileId: null, runtimeId: 'local', billingKind: 'unknown' } as const

/** 1.19.6: `message` with the role, the model and the tokens in `data`; the database also has an empty `session_message`. */
function seedV1(rows: Array<[id: string, session: string, at: number, data: unknown]>): void {
  const db = new DatabaseSync(dbPath)
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT)`)
  db.exec('BEGIN')
  const m = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
  for (const [id, session, at, data] of rows) m.run(id, session, at, at, typeof data === 'string' ? data : J(data))
  db.exec('COMMIT')
  db.close()
}

/** 2.5.1: `session_v2` there, and `session_message` with its type and the model and tokens in `data`. */
function seedV2(rows: Array<[id: string, session: string, type: string, seq: number, data: unknown]>): void {
  const db = new DatabaseSync(dbPath)
  db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, session_id TEXT, type TEXT, data TEXT, PRIMARY KEY (message_id, ordinal))`)
  db.exec('BEGIN')
  const m = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)')
  for (const [id, session, type, seq, data] of rows) m.run(id, session, type, seq, seq, seq, typeof data === 'string' ? data : J(data))
  db.exec('COMMIT')
  db.close()
}

const v1Answer = (modelID: string, tokens: unknown, cost = 0): Record<string, unknown> => ({ role: 'assistant', modelID, providerID: 'ollama', tokens, cost, time: { created: 1 } })
const v2Answer = (id: string, tokens: unknown, cost = 0): Record<string, unknown> => ({ model: { id, providerID: 'ollama', variant: 'default' }, tokens, cost, time: { created: 1 }, content: [] })

describe('1.19.6', () => {
  it('groups by model, maps reasoning and the cache, reads only that session, and names the last answer’s model', async () => {
    seedV1([
      ['m1', SES, 1, { role: 'user', model: { providerID: 'ollama', modelID: 'gpt-oss:20b' } }],
      ['m2', SES, 2, v1Answer('gpt-oss:20b', { total: 4099, input: 4096, output: 3, reasoning: 1, cache: { read: 7, write: 2 } })],
      ['m3', SES, 3, v1Answer('qwen3:4b', { total: 10, input: 8, output: 2, reasoning: 0, cache: { read: 0, write: 0 } })],
      ['m4', SES, 4, v1Answer('gpt-oss:20b', { total: 101, input: 100, output: 1, reasoning: 0, cache: { read: 3, write: 0 } })],
      ['m5', OTHER, 5, v1Answer('gpt-oss:20b', { total: 999, input: 999, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })]
    ])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT })
    expect(got).toEqual({
      totals: [
        { agentId: AGENT, modelProviderId: 'ollama', modelId: 'gpt-oss:20b', ...NO_PROFILE, attempts: 2, tokens: { total: 4200, input: 4196, output: 4, thought: 1, cachedRead: 10, cachedWrite: 2 } },
        { agentId: AGENT, modelProviderId: 'ollama', modelId: 'qwen3:4b', ...NO_PROFILE, attempts: 1, tokens: { total: 10, input: 8, output: 2, thought: 0, cachedRead: 0, cachedWrite: 0 } }
      ],
      last: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' }
    })
  })

  it("counts only the assistant's answers: a person's message with tokens and a model of its own is not one", async () => {
    seedV1([
      ['m1', SES, 1, { role: 'user', modelID: 'qwen3:4b', providerID: 'ollama', tokens: { total: 50, input: 50, output: 0 }, cost: 1 }],
      ['m2', SES, 2, v1Answer('gpt-oss:20b', { total: 5, input: 4, output: 1 })],
      ['m3', SES, 3, { role: 'user', modelID: 'qwen3:4b', providerID: 'ollama', tokens: { total: 7, input: 7, output: 0 } }]
    ])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT })
    expect(got).toEqual({
      totals: [{ agentId: AGENT, modelProviderId: 'ollama', modelId: 'gpt-oss:20b', ...NO_PROFILE, attempts: 1, tokens: { total: 5, input: 4, output: 1 } }],
      last: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' }
    })
  })

  it('skips a message without tokens, and a line that is not JSON', async () => {
    seedV1([
      ['m1', SES, 1, v1Answer('gpt-oss:20b', { total: 5, input: 4, output: 1 })],
      ['m2', SES, 2, { role: 'assistant', modelID: 'qwen3:4b', providerID: 'ollama' }],
      ['m3', SES, 3, 'not json'],
      ['m4', SES, 4, v1Answer('gpt-oss:20b', { input: 'x', output: -1 })]
    ])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT })
    expect(got?.totals).toEqual([{ agentId: AGENT, modelProviderId: 'ollama', modelId: 'gpt-oss:20b', ...NO_PROFILE, attempts: 1, tokens: { total: 5, input: 4, output: 1 } }])
    // The model of the last answer is what OpenCode answered with last, tokens or not
    expect(got?.last).toEqual({ modelProviderId: 'ollama', modelId: 'gpt-oss:20b' })
  })
})

describe('2.5.1', () => {
  // Task 12 real run, check 5: OpenCode's own totals count cached reads (its ACP totalTokens, 1.19.6's stored total); a 2.x
  // answer keeps none, so its total is the sum of the counts it has, by the same rule
  it('tells 2.x by session_v2, reads its assistant messages by seq, and totals an answer that keeps none from all its counts', async () => {
    seedV2([
      ['m1', SES, 'user', 1, { text: 'hi' }],
      ['m2', SES, 'assistant', 2, v2Answer('gpt-oss:20b', { input: 9808, output: 641, reasoning: 0, cache: { read: 43, write: 0 } })],
      ['m3', SES, 'model-switched', 3, { model: { id: 'qwen3:4b', providerID: 'ollama' } }],
      ['m4', SES, 'assistant', 4, v2Answer('qwen3:4b', { input: 62, output: 317, reasoning: 5, cache: { read: 10447, write: 1 } })],
      ['m5', SES, 'assistant', 5, v2Answer('qwen3:4b', undefined)],
      ['m6', OTHER, 'assistant', 6, v2Answer('gpt-oss:20b', { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } })]
    ])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT })
    expect(got).toEqual({
      totals: [
        { agentId: AGENT, modelProviderId: 'ollama', modelId: 'gpt-oss:20b', ...NO_PROFILE, attempts: 1, tokens: { total: 10492, input: 9808, output: 641, thought: 0, cachedRead: 43, cachedWrite: 0 } },
        { agentId: AGENT, modelProviderId: 'ollama', modelId: 'qwen3:4b', ...NO_PROFILE, attempts: 1, tokens: { total: 10832, input: 62, output: 317, thought: 5, cachedRead: 10447, cachedWrite: 1 } }
      ],
      last: { modelProviderId: 'ollama', modelId: 'qwen3:4b' }
    })
  })

  it('the measured 2.5.1 answer (input 2046, output 11, cache read 4) totals 2061, as its chat reported the same turn', async () => {
    seedV2([['m1', SES, 'assistant', 1, v2Answer('timHan/llama3.2korean3B4QKM:latest', { input: 2046, output: 11, reasoning: 0, cache: { read: 4, write: 0 } })]])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT })
    expect(got?.totals[0].tokens).toEqual({ total: 2061, input: 2046, output: 11, thought: 0, cachedRead: 4, cachedWrite: 0 })
  })

  it("keys the binding's model under its profile, and any other model on no profile", async () => {
    seedV2([
      ['m1', SES, 'assistant', 1, v2Answer('gpt-oss:20b', { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } })],
      ['m2', SES, 'assistant', 2, v2Answer('qwen3:4b', { input: 3, output: 1, reasoning: 0, cache: { read: 0, write: 0 } })]
    ])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT, binding: BINDING })
    expect(got?.totals.map((r) => [r.modelId, r.modelProfileId, r.billingKind])).toEqual([
      ['gpt-oss:20b', 'mp_0123456789ab', 'local'],
      ['qwen3:4b', null, 'unknown']
    ])
  })

  // Final review I1: a terminal that accepted a model change keeps the bindings it held; an answer on one of their models is
  // counted under that binding's profile and billing, not as a model on no profile
  it("keys an answer on a held binding's model under that binding, and still any other model on no profile", async () => {
    const earlier: ModelBinding = { ...BINDING, revision: 1, modelId: 'qwen3:4b' }
    seedV2([
      ['m1', SES, 'assistant', 1, v2Answer('qwen3:4b', { input: 10, output: 2 })],
      ['m2', SES, 'assistant', 2, v2Answer('gpt-oss:20b', { input: 3, output: 1 })],
      ['m3', SES, 'assistant', 3, v2Answer('qwen3:4b', { input: 1, output: 1 })],
      ['m4', SES, 'assistant', 4, v2Answer('llama3:8b', { input: 1, output: 1 })]
    ])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT, binding: BINDING, held: [earlier] })
    expect(got?.totals.map((r) => [r.modelId, r.modelProfileId, r.billingKind, r.attempts])).toEqual([
      ['qwen3:4b', 'mp_0123456789ab', 'local', 2],
      ['gpt-oss:20b', 'mp_0123456789ab', 'local', 1],
      ['llama3:8b', null, 'unknown', 1]
    ])
  })

  it('takes a cost OpenCode priced, in its US dollars, and leaves out a zero it could not price', async () => {
    seedV2([
      ['m1', SES, 'assistant', 1, v2Answer('gpt-oss:20b', { input: 1, output: 1 }, 0.25)],
      ['m2', SES, 'assistant', 2, v2Answer('gpt-oss:20b', { input: 1, output: 1 }, 0.5)],
      ['m3', SES, 'assistant', 3, v2Answer('qwen3:4b', { input: 1, output: 1 }, 0)]
    ])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT })
    expect(got?.totals.map((r) => r.costs)).toEqual([[{ currency: 'USD', amount: 0.75 }], undefined])
  })

  it('a message without a model counts under the unknown provider', async () => {
    seedV2([['m1', SES, 'assistant', 1, { tokens: { input: 1, output: 1 } }]])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT })
    expect(got).toEqual({ totals: [{ agentId: AGENT, modelProviderId: 'unknown', modelId: null, ...NO_PROFILE, attempts: 1, tokens: { total: 2, input: 1, output: 1 } }], last: null })
  })

  // Ruling 20: the rule a chat keys by too. An answer that names no model, from a terminal started on a profile, is the
  // profile's
  it('a message without a model, in a terminal on a profile, counts under the profile', async () => {
    seedV2([['m1', SES, 'assistant', 1, { tokens: { input: 1, output: 1 } }]])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT, binding: BINDING })
    expect(got?.totals.map((r) => [r.modelProviderId, r.modelId, r.modelProfileId, r.billingKind])).toEqual([['ollama', 'gpt-oss:20b', 'mp_0123456789ab', 'local']])
  })

  it('counts only the assistant messages: no other type, though it carries tokens and a model', async () => {
    seedV2([
      ['m1', SES, 'synthetic', 1, v2Answer('qwen3:4b', { input: 40, output: 4, reasoning: 0, cache: { read: 0, write: 0 } })],
      ['m2', SES, 'assistant', 2, v2Answer('gpt-oss:20b', { input: 9, output: 1, reasoning: 0, cache: { read: 0, write: 0 } })],
      ['m3', SES, 'user', 3, v2Answer('qwen3:4b', { input: 6, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })]
    ])
    const got = await readOpencodeUsage(dbPath, SES, { agentId: AGENT })
    expect(got).toEqual({
      totals: [{ agentId: AGENT, modelProviderId: 'ollama', modelId: 'gpt-oss:20b', ...NO_PROFILE, attempts: 1, tokens: { total: 10, input: 9, output: 1, thought: 0, cachedRead: 0, cachedWrite: 0 } }],
      last: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' }
    })
  })

  it('a session with no answer yet has no rows and no model', async () => {
    seedV2([['m1', SES, 'user', 1, { text: 'hi' }]])
    expect(await readOpencodeUsage(dbPath, SES)).toEqual({ totals: [], last: null })
  })
})

describe('a store it cannot read', () => {
  it('is null when it is not there, cannot be read, or holds tables it does not know, and the failure is logged', async () => {
    expect(await readOpencodeUsage(dbPath, SES)).toBeNull()
    fs.writeFileSync(dbPath, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    const logs: string[] = []
    expect(await readOpencodeUsage(dbPath, SES, { log: (m) => logs.push(m) })).toBeNull()
    expect(logs.some((l) => l.includes('could not read opencode.db'))).toBe(true)
    fs.rmSync(dbPath)
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE something_else (id TEXT)')
    db.close()
    expect(await readOpencodeUsage(dbPath, SES)).toBeNull()
  })

  it('never writes beside the store it reads', async () => {
    seedV2([['m1', SES, 'assistant', 1, v2Answer('gpt-oss:20b', { input: 1, output: 1 })]])
    const before = fs.readdirSync(dir).sort()
    await readOpencodeUsage(dbPath, SES)
    expect(fs.readdirSync(dir).sort()).toEqual(before)
  })
})
