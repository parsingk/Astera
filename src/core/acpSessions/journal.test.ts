import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DELTA_FLUSH_MS, DELTA_MERGE_MAX_CHARS, JOURNAL_SEGMENT_MAX_BYTES, openSessionJournal, readJournal, type JournalFs, type SessionJournal
} from './journal'
import { normalizeUpdate, type EnvelopeDraft, type MessageDelta, type ProviderEventEnvelope } from './envelope'
import { conversationOf } from './conversation'
import type { AcpUpdate } from '../acp/connection'
import { rememberSecretValues } from '../remote/redact'

const SID = 'acp_0123456789ab'
const base = { sessionId: SID, providerId: 'ext_1234abcd', runtimeId: 'loc_0123456789abcdef', generation: 1, log: (): void => {} }
const delta = (text: string, messageId = 'm1', role: 'user' | 'assistant' = 'assistant'): EnvelopeDraft =>
  ({ kind: 'message.delta', turnId: 't1', payload: { messageId, role, text } })
const fin = (turnId = 't1'): EnvelopeDraft => ({ kind: 'turn.finished', turnId, payload: { turnId, stopReason: 'end_turn' } })
const textOf = (p: unknown): string => (p as MessageDelta).text

let dir: string
const lines = (file: string): string[] => fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter((l) => l !== '')

beforeEach(() => {
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acp-journal-')), 'acp_0123456789ab')
})
afterEach(() => {
  fs.rmSync(path.dirname(dir), { recursive: true, force: true })
})

describe('openSessionJournal', () => {
  it('assigns eventId session:generation:sequence at write and restarts sequence at a new generation', async () => {
    const j = await openSessionJournal(dir, { ...base, now: () => new Date('2026-12-10T01:02:03Z') })
    expect(j.version()).toBe('1:0')
    const a = j.append({ kind: 'session.started', payload: { agent: 'x' } })
    const b = j.append({ kind: 'turn.started', turnId: 't1', payload: { turnId: 't1' } })
    expect(a).toEqual({
      schemaVersion: 1, eventId: `${SID}:1:1`, sessionId: SID, providerId: 'ext_1234abcd', runtimeId: 'loc_0123456789abcdef',
      generation: 1, sequence: 1, occurredAt: '2026-12-10T01:02:03.000Z', kind: 'session.started', payload: { agent: 'x' }
    })
    expect(b).toMatchObject({ eventId: `${SID}:1:2`, sequence: 2, turnId: 't1' })
    expect(j.version()).toBe('1:2')
    j.setGeneration(2)
    expect(j.version()).toBe('2:0')
    const c = j.append({ kind: 'session.ready', payload: {}, replayed: true })
    expect(c).toMatchObject({ eventId: `${SID}:2:1`, generation: 2, sequence: 1, replayed: true })
    expect(j.version()).toBe('2:1')
    await j.close()
    const r = await readJournal(dir)
    expect(r).toEqual({ events: [a, b, c], trimmed: false })
    expect(j.incomplete).toBe(false)
  })

  it('merges consecutive deltas of one message and writes them before the next kind', async () => {
    const j = await openSessionJournal(dir, base)
    const got = Array.from({ length: 1_000 }, (_, i) => j.append(delta(String(i % 10))))
    expect(got.every((g) => g === null)).toBe(true)
    expect(j.version()).toBe('1:0')
    const f = j.append(fin())
    expect(f).toMatchObject({ kind: 'turn.finished', sequence: 2 })
    await j.flush()
    const written = lines('events.jsonl').map((l) => JSON.parse(l) as { sequence: number; kind: string; turnId?: string; payload: unknown })
    expect(written).toHaveLength(2)
    expect(written[0]).toMatchObject({ sequence: 1, kind: 'message.delta', turnId: 't1', payload: { messageId: 'm1', role: 'assistant' } })
    expect(textOf(written[0].payload)).toBe('0123456789'.repeat(100))
    expect(written[1]).toMatchObject({ sequence: 2, kind: 'turn.finished' })
  })

  it('keeps deltas of another message or role apart, and writes a held delta once 100 ms pass', async () => {
    const j = await openSessionJournal(dir, base)
    expect(j.append(delta('a', 'm1'))).toBeNull()
    expect(j.append(delta('b', 'm2'))).toBeNull() // m1 is written, m2 held
    expect(j.append(delta('c', 'm2', 'user'))).toBeNull() // m2 is written, the user's held
    expect(j.version()).toBe('1:2')
    await new Promise((r) => setTimeout(r, DELTA_FLUSH_MS + 100))
    expect(j.version()).toBe('1:3')
    await j.flush()
    const { events } = await readJournal(dir)
    expect(events.map((e) => [e.sequence, e.payload])).toEqual([
      [1, { messageId: 'm1', role: 'assistant', text: 'a' }],
      [2, { messageId: 'm2', role: 'assistant', text: 'b' }],
      [3, { messageId: 'm2', role: 'user', text: 'c' }]
    ])
  })

  it('a merged delta is written once it reaches 65,536 characters', async () => {
    const j = await openSessionJournal(dir, base)
    const got = Array.from({ length: 64 }, () => j.append(delta('a'.repeat(1_024))))
    expect(got.slice(0, 63).every((g) => g === null)).toBe(true)
    expect(got[63]).toMatchObject({ sequence: 1, kind: 'message.delta' })
    expect(textOf(got[63]?.payload)).toBe('a'.repeat(DELTA_MERGE_MAX_CHARS))
    // One delta past twice the cap: two full lines at once, the rest held until flush
    const big = j.append(delta('b'.repeat(DELTA_MERGE_MAX_CHARS * 2 + 5)))
    expect(big?.sequence).toBe(3)
    expect(j.version()).toBe('1:3')
    await j.flush()
    const { events } = await readJournal(dir)
    expect(events.map((e) => textOf(e.payload).length)).toEqual([DELTA_MERGE_MAX_CHARS, DELTA_MERGE_MAX_CHARS, DELTA_MERGE_MAX_CHARS, 5])
  })

  it('after close a delta is written at once, never held', async () => {
    const j = await openSessionJournal(dir, base)
    expect(j.append(delta('held'))).toBeNull()
    await j.close()
    expect(j.version()).toBe('1:1')
    expect(j.append(delta('late'))).toMatchObject({ sequence: 2, payload: { text: 'late' } })
    await j.flush()
    expect((await readJournal(dir)).events.map((e) => textOf(e.payload))).toEqual(['held', 'late'])
  })

  it('a torn last line is skipped and the next open continues the sequence', async () => {
    const j = await openSessionJournal(dir, base)
    j.append({ kind: 'session.started', payload: {} })
    j.append({ kind: 'turn.started', turnId: 't1', payload: { turnId: 't1' } })
    await j.close()
    // A crash mid-write: the third line never got its end
    fs.appendFileSync(path.join(dir, 'events.jsonl'), `{"schemaVersion":1,"eventId":"${SID}:1:3","kin`)
    expect((await readJournal(dir)).events.map((e) => e.sequence)).toEqual([1, 2])

    const k = await openSessionJournal(dir, base)
    expect(k.version()).toBe('1:2')
    expect(k.append(fin())?.eventId).toBe(`${SID}:1:3`)
    await k.close()
    const { events } = await readJournal(dir)
    expect(events.map((e) => [e.sequence, e.kind])).toEqual([[1, 'session.started'], [2, 'turn.started'], [3, 'turn.finished']])
  })

  it('a 20 MiB stream of deltas leaves two segments, each at most 4 MiB, and reads as trimmed', async () => {
    const j = await openSessionJournal(dir, base)
    const chunk = 'x'.repeat(1_024)
    for (let i = 0; i < 20 * 1_024; i++) j.append(delta(chunk))
    j.append(fin())
    await j.close()

    expect(fs.readdirSync(dir).sort()).toEqual(['events.1.jsonl', 'events.jsonl'])
    const current = fs.statSync(path.join(dir, 'events.jsonl')).size
    const older = fs.statSync(path.join(dir, 'events.1.jsonl')).size
    expect(current).toBeLessThanOrEqual(JOURNAL_SEGMENT_MAX_BYTES)
    expect(older).toBeLessThanOrEqual(JOURNAL_SEGMENT_MAX_BYTES)
    // The older one was rotated only when the next line would not fit
    expect(older).toBeGreaterThan(JOURNAL_SEGMENT_MAX_BYTES - 70_000)

    const r = await readJournal(dir)
    expect(r.trimmed).toBe(true)
    const seqs = r.events.map((e) => e.sequence)
    expect(seqs).toEqual(seqs.map((_, i) => seqs[0] + i)) // nothing missing between the two segments
    // 20 MiB in lines of 65,536 characters is 320 deltas, then turn.finished
    expect(r.events.at(-1)).toMatchObject({ kind: 'turn.finished', sequence: 321 })
    expect(r.events.slice(0, -1).every((e) => textOf(e.payload).length === DELTA_MERGE_MAX_CHARS)).toBe(true)
  })

  it('an append that fails is logged once, never throws, and marks the journal incomplete', async () => {
    const log = vi.fn()
    const appendFile = vi.fn(async () => {
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    })
    const failing: JournalFs = { ...fs.promises, appendFile }
    const j = await openSessionJournal(dir, { ...base, log, fs: failing })
    expect(j.incomplete).toBe(false)
    expect(() => {
      j.append({ kind: 'session.started', payload: {} })
      j.append(delta('hello'))
      j.append(fin())
      j.append({ kind: 'error', payload: { code: 'UNKNOWN', message: 'x' } })
    }).not.toThrow()
    await expect(j.flush()).resolves.toBeUndefined()
    await expect(j.close()).resolves.toBeUndefined()
    expect(appendFile).toHaveBeenCalledTimes(4)
    expect(j.incomplete).toBe(true)
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).toMatch(/ENOSPC/)
    expect(log.mock.calls[0][0]).toContain(SID)
  })

  it('a line that failed half way does not swallow the next one', async () => {
    let calls = 0
    const torn: JournalFs = {
      ...fs.promises,
      appendFile: async (file, data) => {
        calls++
        if (calls === 2) {
          // Half the line reaches the disk, then the write fails
          await fs.promises.appendFile(file, String(data).slice(0, 20))
          throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' })
        }
        await fs.promises.appendFile(file, data)
      }
    }
    const j = await openSessionJournal(dir, { ...base, fs: torn })
    j.append({ kind: 'session.started', payload: {} })
    j.append({ kind: 'turn.started', turnId: 't1', payload: { turnId: 't1' } })
    j.append(fin())
    await j.close()
    expect(j.incomplete).toBe(true)
    expect((await readJournal(dir)).events.map((e) => [e.sequence, e.kind])).toEqual([[1, 'session.started'], [3, 'turn.finished']])
  })

  it('an event too large for a segment is journaled as a notice and marks the journal incomplete', async () => {
    const log = vi.fn()
    const j = await openSessionJournal(dir, { ...base, log })
    const paths = Array.from({ length: 5_000 }, (_, i) => `/p/${i}/${'d'.repeat(1_000)}`)
    const e = j.append({ kind: 'tool.requested', payload: { toolCallId: 'c1', paths } })
    expect(e).toMatchObject({ sequence: 1, kind: 'notice', payload: { cause: 'unrecorded-event', kind: 'tool.requested' } })
    await j.close()
    expect(j.incomplete).toBe(true)
    expect(log).toHaveBeenCalledTimes(1)
    expect(fs.statSync(path.join(dir, 'events.jsonl')).size).toBeLessThan(1_000)
  })

  it('logs the first failure of each cause', async () => {
    const log = vi.fn()
    let code = 'ENOSPC'
    const failing: JournalFs = {
      ...fs.promises,
      appendFile: async () => {
        throw Object.assign(new Error(`${code}: write failed`), { code })
      }
    }
    const j = await openSessionJournal(dir, { ...base, log, fs: failing })
    j.append({ kind: 'session.started', payload: {} })
    j.append(fin())
    await j.flush()
    code = 'EACCES'
    j.append(fin('t2'))
    j.append(fin('t3'))
    await j.flush()
    const paths = Array.from({ length: 5_000 }, (_, i) => `/p/${i}/${'d'.repeat(1_000)}`)
    j.append({ kind: 'tool.requested', payload: { toolCallId: 'c1', paths } })
    j.append({ kind: 'tool.requested', payload: { toolCallId: 'c2', paths } })
    await j.close()
    expect(log.mock.calls.map(([m]) => String(m))).toEqual([
      expect.stringContaining('ENOSPC'),
      expect.stringContaining('EACCES'),
      expect.stringContaining('larger than a journal segment')
    ])
  })

  it('a journal folder deleted under the Host is made again and the line written', async () => {
    const log = vi.fn()
    const j = await openSessionJournal(dir, { ...base, log })
    j.append({ kind: 'session.started', payload: {} })
    await j.flush()
    fs.rmSync(dir, { recursive: true, force: true })
    j.append({ kind: 'turn.started', turnId: 't1', payload: { turnId: 't1' } })
    await j.close()
    expect(log).not.toHaveBeenCalled()
    expect(j.incomplete).toBe(false)
    expect((await readJournal(dir)).events.map((e) => [e.sequence, e.kind])).toEqual([[2, 'turn.started']])
  })

  it('onWrite sees every line once it is written: held deltas, notices and flushed lines, in sequence order', async () => {
    const seen: ProviderEventEnvelope[] = []
    const j = await openSessionJournal(dir, { ...base, onWrite: (e) => seen.push(e) })
    j.append({ kind: 'session.started', payload: {} }) // 1
    expect(seen).toEqual([]) // queued, not yet on disk
    j.append(delta('a')) // held, written as 2 before the next kind
    j.append({ kind: 'turn.started', turnId: 't1', payload: { turnId: 't1' } }) // 3
    j.append(delta('b')) // held, written as 4 by the timer
    await new Promise((r) => setTimeout(r, DELTA_FLUSH_MS + 100))
    const paths = Array.from({ length: 5_000 }, (_, i) => `/p/${i}/${'d'.repeat(1_000)}`)
    j.append({ kind: 'tool.requested', payload: { toolCallId: 'c1', paths } }) // 5, as a notice
    j.append(delta('c')) // held, written as 6 by flush
    await j.flush()
    expect(seen.map((e) => [e.sequence, e.kind])).toEqual([
      [1, 'session.started'], [2, 'message.delta'], [3, 'turn.started'], [4, 'message.delta'], [5, 'notice'], [6, 'message.delta']
    ])
    expect(seen).toEqual((await readJournal(dir)).events)
  })

  it('onWrite is not called for a line that failed, and one that throws stops nothing', async () => {
    const failed: ProviderEventEnvelope[] = []
    const bad: JournalFs = {
      ...fs.promises,
      appendFile: async () => {
        throw Object.assign(new Error('ENOSPC: write failed'), { code: 'ENOSPC' })
      }
    }
    const j = await openSessionJournal(dir, { ...base, fs: bad, onWrite: (e) => failed.push(e) })
    j.append({ kind: 'session.started', payload: {} })
    await j.close()
    expect(failed).toEqual([])

    const k = await openSessionJournal(path.join(dir, 'other'), {
      ...base,
      onWrite: () => {
        throw new Error('listener failed')
      }
    })
    expect(() => k.append({ kind: 'session.started', payload: {} })).not.toThrow()
    await expect(k.close()).resolves.toBeUndefined()
    expect(k.incomplete).toBe(false)
  })

  describe('a secret split across chunks, as the normalizer hands them over', () => {
    // The normalizer leaves a message's chunks as they were said: only the journal sees where one goes on
    const chunk = (text: string): EnvelopeDraft => {
      const [d] = normalizeUpdate({ update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text } } as AcpUpdate['update'], replaying: false }, 't1')
      return d
    }
    const cases: [string, string[], boolean, string, string[]][] = [
      ['Bearer, one window', ['Authorization: Bearer eyJhbG', 'ciOiJIUzI1NiJ9.e30.sig done'], false, 'Authorization: Bearer [redacted] done', ['eyJhbG', 'ciOiJIUzI1NiJ9', 'e30.sig']],
      ['Bearer, two windows', ['Authorization: Bearer eyJhbG', 'ciOiJIUzI1NiJ9.e30.sig done'], true, 'Authorization: Bearer [redacted] done', ['eyJhbG', 'ciOiJIUzI1NiJ9', 'e30.sig']],
      ['password=, two windows', ['the password=hun', 'ter2 ok'], true, 'the password=[redacted] ok', ['hun', 'ter2']]
    ]
    it.each(cases)('%s: neither the disk nor the conversation holds the tail', async (_name, chunks, flushBetween, shown, hidden) => {
      const j = await openSessionJournal(dir, base)
      for (const c of chunks) {
        j.append(chunk(c))
        if (flushBetween) await j.flush()
      }
      j.append(fin())
      await j.close()
      const disk = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8')
      for (const h of hidden) expect(disk).not.toContain(h)
      const turns = conversationOf((await readJournal(dir)).events)
      expect(turns).toEqual([expect.objectContaining({ role: 'assistant', parts: [{ kind: 'text', text: shown }] })])
    })

    const VALUE = 'Zx9!kd#Q2mLp@7vWr' // characters no shape of a token has: known only as a value a child was handed
    beforeAll(() => rememberSecretValues([VALUE]))
    /** What comes between two chunks: 100 ms and more, a flush, or another event of the session. */
    const between = {
      'a quiet moment': async () => void (await new Promise((r) => setTimeout(r, DELTA_FLUSH_MS + 40))),
      'a flush': async (j: SessionJournal) => j.flush(),
      'another event': async (j: SessionJournal) => void j.append({ kind: 'usage.updated', turnId: 't1', payload: { used: 1 } })
    }
    /** The texts the journal's lines hold, in order, with `chunks` said one after the other. */
    const saidAs = async (chunks: string[], pause: (j: SessionJournal) => Promise<void>): Promise<string[]> => {
      const j = await openSessionJournal(dir, base)
      for (const [i, c] of chunks.entries()) {
        if (i > 0) await pause(j)
        j.append(chunk(c))
      }
      j.append(fin())
      await j.close()
      return (await readJournal(dir)).events.filter((e) => e.kind === 'message.delta').map((e) => textOf(e.payload))
    }
    const halves: [string, string[], string, string[]][] = [
      ['a value a child was handed', ['the key is Zx9!kd#Q2', 'mLp@7vWr and that is all'], 'the key is [redacted] and that is all', ['Zx9!', 'Q2', 'mLp', '7vWr']],
      ['the same in three', ['the key is Zx9!kd#Q', '2mLp', '@7vWr and that is all'], 'the key is [redacted] and that is all', ['Zx9!', '2mLp', '7vWr']],
      ['a quoted password', ["password: 'hun", "ter2' ok"], 'password: [redacted] ok', ['hun', 'ter2']],
      ['a quoted password of two words', ["dbPassword: 'hun ", "ter2' ok"], 'dbPassword: [redacted] ok', ['hun', 'ter2']],
      ['a token known by its shape', ['use ghp_A1b2C3d4E5f6', 'G7h8I9j0K1l2M3 now'], 'use [redacted] now', ['A1b2', 'G7h8', 'M3']],
      ['a password of other characters', ['the password=hun', '$ter2! ok'], 'the password=[redacted] ok', ['hun', 'ter2']],
      ['a JSON value cut at an escape', ['{"password": "ab\\', '"cd", "n": 1}'], '{"password": "[redacted]", "n": 1}', ['ab', 'cd']],
      ['a short token', ['GITLAB_TOKEN=abc', 'defghijkl ok'], 'GITLAB_TOKEN=[redacted] ok', ['abc', 'defg']],
      ['a password in an address', ['at https://bob:s3cr', 'et@host/x now'], 'at https://[redacted]@host/x now', ['bob', 's3cr', 'et@']]
    ]
    describe.each(Object.entries(between))('with %s between the chunks', (_name, pause) => {
      it.each(halves)('%s: neither half is on the disk', async (_what, chunks, shown, hidden) => {
        const got = await saidAs(chunks, pause)
        for (const h of hidden) expect(got.join('|')).not.toContain(h)
        expect(got.join('')).toBe(shown)
      })
      it('of a value whose first letters went out before they could be told, the rest is not on the disk', async () => {
        const got = await saidAs(['the key is Zx9', '!kd#Q2mLp@7vWr and that is all'], pause)
        expect(got.join('')).toBe('the key is Zx9[redacted] and that is all')
      })
      it.each([
        [['use sk-', 'learn for this']],
        [['set npm_config', '_registry first']],
        [['see http://localhost:51', '73 for it']],
        [['the key is Zx9', ' or so']]
      ])('words that only began as a secret does are kept: %j', async (chunks) => {
        expect((await saidAs(chunks, pause)).join('')).toBe(chunks.join(''))
      })
    })
    it('words that end as a secret begins are written when the message is over', async () => {
      expect(await saidAs(['use sk-learn'], between['a flush'])).toEqual(['use sk-learn'])
      expect((await saidAs(['use npm_config_registry'], between['a flush'])).at(-1)).toBe('use npm_config_registry')
    })
    it.each([
      ['a value a child was handed', 'the key is Zx9!kd#Q2', 'the key is [redacted]'],
      ['a quoted password', "password: 'hunter", 'password: [redacted]'],
      ['a token known by its shape', 'use ghp_A1b2C3d4E5f6', 'use [redacted]']
    ])('%s the agent never finished is not on the disk when the message is over', async (_what, said, shown) => {
      expect((await saidAs([said], between['a flush'])).join('')).toBe(shown)
    })
    it.each([
      ['a value a child was handed', ['the key is Zx9!kd#Q2', 'mLp@7vWr ok'], ['kd#Q', 'mLp', '7vWr']],
      ['a quoted password', ["password: 'hun", "ter2' ok"], ['hun', 'ter2']]
    ])('%s with a tool started in the middle of it is on the disk in no half', async (_what, chunks, hidden) => {
      const got = (await saidAs(chunks, async (j) => void j.append({ kind: 'tool.requested', turnId: 't1', payload: { toolCallId: 'c1' } }))).join('|')
      for (const h of hidden) expect(got).not.toContain(h)
      expect(got).toMatch(/ ok$/)
    })
    it('what is held back is written before a tool starts or a permission is asked, not after', async () => {
      const j = await openSessionJournal(dir, base)
      j.append(chunk('see http://localhost:5173'))
      await j.flush()
      j.append({ kind: 'tool.requested', turnId: 't1', payload: { toolCallId: 'c1' } })
      await j.close()
      const events = (await readJournal(dir)).events
      expect(events.map((e) => e.kind)).toEqual(['message.delta', 'message.delta', 'tool.requested'])
      expect(events.slice(0, 2).map((e) => textOf(e.payload)).join('')).toBe('see http://localhost:5173')
    })
    it('wherever a text is cut in two, no part of its secret is on the disk, and words without one are as they were said', async () => {
      const secrets: [string, string, string][] = [
        ['the key is ', VALUE, ' and so on'], ["password: '", 'hunter two! three', "' ok"], ['the api_key=', 'aB$c9!xKq77z', ' ok'],
        ['{"client_secret": "', 'q\\"wE8\\\\rtyUiop', '", "n": 1}'], ['GITLAB_TOKEN=', 'abcdefghijkl0', ' ok'], ['clientSecret: ', 'pLmNb77$vcx', ', next'],
        ['use ', 'ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3', ' now'], ['use ', 'AKIAIOSFODNN7EXAMPLE', ' now'], ['Authorization: Bearer ', 'eyJhbGciOiJIUzI1NiJ9.e30aaaaaaaa.sig', ' done'],
        ['authorization: basic ', 'dXNlcjpwYXNz$d==', ' done'], ['at https://bob', ':s3cr3t-and', '@host/x now'], ['run --token ', 'q1w2e3r4t5y6', ' now'],
        ["{ token: '", 'a1b2c3d4e5 f6', "' }"], ['pair astera-pair:v1:', 'QWxhZGRpbjpvcGVu', ' now']
      ]
      const plain = [
        'It\'s the user\'s own password, isn\'t it? "Yes", she said: "code: fine".', 'Open http://localhost:5173 and https://example.com:8443/a?b=c, then stop.',
        'use sk-learn, npm_config_registry and hf_ models; the token is valid', 'authorization is required for all; next_token = readToken(input)', '한국어 문장입니다. 비밀번호: 없음 😀😀 끝.'
      ]
      const j = await openSessionJournal(dir, base)
      const texts = [...secrets.map((s) => s.join('')), ...plain]
      for (const [t, text] of texts.entries())
        for (let at = 1; at < text.length; at++) {
          j.append(delta(text.slice(0, at), `${t}/${at}`))
          void j.flush()
          j.append(delta(text.slice(at), `${t}/${at}`))
        }
      await j.close()
      const got = new Map<string, string>()
      for (const e of (await readJournal(dir)).events) {
        const p = e.payload as MessageDelta
        got.set(p.messageId!, (got.get(p.messageId!) ?? '') + p.text)
      }
      expect(got.size).toBe(texts.reduce((n, t) => n + t.length - 1, 0))
      const wrong: string[] = []
      for (const [id, said] of got) {
        const secret = secrets[Number(id.split('/')[0])]?.[1]
        if (secret === undefined ? said !== texts[Number(id.split('/')[0])] : Array.from({ length: secret.length - 3 }, (_, i) => secret.slice(i, i + 4)).some((x) => said.includes(x))) wrong.push(`${id}: ${said}`)
      }
      expect(wrong).toEqual([])
    })
    it('a value that stands where a long text is cut into lines is on neither', async () => {
      const long = `${'a '.repeat(DELTA_MERGE_MAX_CHARS / 2 - 4)}${VALUE} end`
      const j = await openSessionJournal(dir, base)
      j.append(delta(long.slice(0, 60_000)))
      j.append(delta(long.slice(60_000, DELTA_MERGE_MAX_CHARS + 2)))
      j.append(delta(long.slice(DELTA_MERGE_MAX_CHARS + 2)))
      await j.close()
      const got = (await readJournal(dir)).events.map((e) => textOf(e.payload)).join('')
      expect(got).toBe(long.replace(VALUE, '[redacted]'))
    })
  })
})

describe('readJournal', () => {
  it('reads nothing from a folder with no journal', async () => {
    expect(await readJournal(dir)).toEqual({ events: [], trimmed: false })
  })
})
