// The external review's transcripts live in their own folder with their own retention (final fix wave C1): older than 14
// days, or beyond the 200 newest, goes; a prune never throws.
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { externalReviewIo, REVIEW_LOG_KEEP, REVIEW_LOG_MAX_BYTES, REVIEW_LOG_MAX_AGE_MS } from './externalReviewIo'
import { removeFixture } from '../../testFixtures'

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await removeFixture(d)
})
const tempDir = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-reviewlogs-'))
  dirs.push(d)
  return d
}
const DAY = 24 * 60 * 60_000
const touch = (dir: string, name: string, ageMs: number): void => {
  const p = path.join(dir, name)
  fs.writeFileSync(p, 'x')
  const t = new Date(Date.now() - ageMs)
  fs.utimesSync(p, t, t)
}

describe('pruneReviewLogs', () => {
  it('keeps 14 days and 200 files', () => {
    expect(REVIEW_LOG_MAX_AGE_MS).toBe(14 * DAY)
    expect(REVIEW_LOG_KEEP).toBe(200)
  })

  it('removes a transcript older than 14 days and keeps a fresh one', () => {
    const dir = tempDir()
    touch(dir, 'old.log', 15 * DAY)
    touch(dir, 'fresh.log', 60_000)
    externalReviewIo(() => {}).pruneReviewLogs(dir)
    expect(fs.readdirSync(dir)).toEqual(['fresh.log'])
  })

  it('beyond the 200 newest, removes the oldest', () => {
    const dir = tempDir()
    for (let i = 0; i < 203; i++) touch(dir, `t${String(i).padStart(3, '0')}.log`, (i + 1) * 60_000)
    externalReviewIo(() => {}).pruneReviewLogs(dir)
    const left = fs.readdirSync(dir).sort()
    expect(left).toHaveLength(200)
    // t000 is the newest, t202 the oldest
    expect(left).not.toContain('t200.log')
    expect(left).not.toContain('t202.log')
    expect(left).toContain('t199.log')
  })

  // Remote logs and diagnosis design §5.10
  it('past 200 MB together, removes the oldest until they fit, never one an open Dispatch writes', () => {
    expect(REVIEW_LOG_MAX_BYTES).toBe(200 * 1024 * 1024)
    const dir = tempDir()
    const put = (name: string, age: number, size: number): void => {
      fs.writeFileSync(path.join(dir, name), 'x'.repeat(size))
      const t = new Date(Date.now() - age)
      fs.utimesSync(path.join(dir, name), t, t)
    }
    put('t1-open.log', 5 * DAY, 60)
    put('t2-d.log', 4 * DAY, 30)
    put('t3-d.log', 3 * DAY, 30)
    put('t4-d.log', 1 * DAY, 30)
    externalReviewIo(() => {}, { maxBytes: 130 }).pruneReviewLogs(dir, new Set(['t1-open.log']))
    // 150 together: the oldest that may go is t2, and 120 fit
    expect(fs.readdirSync(dir).sort()).toEqual(['t1-open.log', 't3-d.log', 't4-d.log'])
    externalReviewIo(() => {}, { maxBytes: 10 }).pruneReviewLogs(dir, new Set(['t1-open.log']))
    expect(fs.readdirSync(dir)).toEqual(['t1-open.log'])
  })
  it('keeps one an open Dispatch writes past the 14 days and the 200 files too', () => {
    const dir = tempDir()
    touch(dir, 't1-open.log', 30 * DAY)
    for (let i = 0; i < 201; i++) touch(dir, `t${i}-x.log`, (i + 1) * 60_000)
    externalReviewIo(() => {}).pruneReviewLogs(dir, new Set(['t1-open.log']))
    expect(fs.readdirSync(dir)).toContain('t1-open.log')
    expect(fs.readdirSync(dir)).toHaveLength(201)
  })

  it('never throws, and logs what it could not do', () => {
    const logs: string[] = []
    const missing = path.join(tempDir(), 'not-there')
    expect(() => externalReviewIo((m) => logs.push(m)).pruneReviewLogs(missing)).not.toThrow()
    // a folder that does not exist yet has nothing to prune and is not a failure
    expect(logs).toEqual([])
    const file = path.join(tempDir(), 'a-file')
    fs.writeFileSync(file, 'x')
    expect(() => externalReviewIo((m) => logs.push(m)).pruneReviewLogs(file)).not.toThrow()
    expect(logs.join('\n')).toMatch(/review transcripts could not be pruned/)
  })
})
