import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DELTA_FLUSH_MS, DELTA_MERGE_MAX_CHARS, JOURNAL_SEGMENT_MAX_BYTES, openSessionJournal, readJournal, type JournalFs
} from './journal'
import type { EnvelopeDraft, MessageDelta } from './envelope'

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
})

describe('readJournal', () => {
  it('reads nothing from a folder with no journal', async () => {
    expect(await readJournal(dir)).toEqual({ events: [], trimmed: false })
  })
})
