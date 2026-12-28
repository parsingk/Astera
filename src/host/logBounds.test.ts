import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HOST_STDERR_LIVE_MAX, LSP_LOG_KEEP_MS, cutOwnStderr, keepLogsBounded, sweepLspLogs } from './logBounds'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'astera-bounds-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const DAY = 24 * 60 * 60_000

describe('cutOwnStderr (remote logs and diagnosis design §5.10)', () => {
  it('moves what a running Host wrote to .1 and starts the file again, the next write at its top', () => {
    const file = path.join(dir, 'host-stderr.log')
    // As the Host gets it: opened to append by whoever started it
    const fd = openSync(file, 'a')
    try {
      writeSync(fd, 'x'.repeat(50))
      expect(cutOwnStderr({ file, fd, max: 100 })).toBe(false)
      writeSync(fd, 'y'.repeat(60))
      expect(cutOwnStderr({ file, fd, max: 100 })).toBe(true)
      expect(readFileSync(`${file}.1`, 'utf8')).toBe('x'.repeat(50) + 'y'.repeat(60))
      writeSync(fd, 'after')
      expect(readFileSync(file, 'utf8')).toBe('after')
    } finally {
      closeSync(fd)
    }
  })
  it('leaves a file that is not this process\u2019s stderr, and one that is not there', () => {
    const file = path.join(dir, 'host-stderr.log')
    const other = path.join(dir, 'other')
    writeFileSync(file, 'x'.repeat(200))
    const fd = openSync(other, 'a')
    try {
      expect(cutOwnStderr({ file, fd, max: 100 })).toBe(false)
      expect(readFileSync(file, 'utf8')).toHaveLength(200)
      expect(cutOwnStderr({ file: path.join(dir, 'none'), fd, max: 100 })).toBe(false)
    } finally {
      closeSync(fd)
    }
  })
  // Final review, minor 14: a crash loop of warnings can write a gigabyte in ten minutes, and the Host waits for the copy
  it('of a file that grew far past its limit only the end is kept, from a line on', () => {
    const file = path.join(dir, 'host-stderr.log')
    const fd = openSync(file, 'a')
    try {
      for (let i = 0; i < 100; i++) writeSync(fd, `line ${String(i).padStart(4, '0')}\n`)
      expect(cutOwnStderr({ file, fd, max: 100 })).toBe(true)
      const kept = readFileSync(`${file}.1`, 'utf8')
      expect(kept).toBe(Array.from({ length: 10 }, (_, i) => `line 00${90 + i}\n`).join(''))
      expect(readFileSync(file, 'utf8')).toBe('')
    } finally {
      closeSync(fd)
    }
  })
  it('with no room for the older part the last lines stay at the top of the file itself, and it is cut all the same', () => {
    const file = path.join(dir, 'host-stderr.log')
    mkdirSync(`${file}.1`)
    const fd = openSync(file, 'a')
    try {
      for (let i = 0; i < 20; i++) writeSync(fd, `line ${String(i).padStart(4, '0')}\n`)
      expect(cutOwnStderr({ file, fd, max: 100 })).toBe(true)
      expect(readFileSync(file, 'utf8')).toBe('line 0018\nline 0019\n')
      writeSync(fd, 'after\n')
      expect(readFileSync(file, 'utf8')).toBe('line 0018\nline 0019\nafter\n')
    } finally {
      closeSync(fd)
    }
  })
})

describe('sweepLspLogs', () => {
  const now = Date.now()
  const put = (name: string, ageDays: number, size = 10): void => {
    writeFileSync(path.join(dir, name), 'x'.repeat(size))
    utimesSync(path.join(dir, name), new Date(now - ageDays * DAY), new Date(now - ageDays * DAY))
  }
  it('removes a log nobody wrote for 30 days with its older part, and keeps the rest', async () => {
    put('typescript-0a1b2c3d.log', 31)
    put('typescript-0a1b2c3d.log.1', 90, 20)
    put('python-11111111.log', 29)
    // Its newer part is in use, so its older part is a part of a log in use
    put('python-11111111.log.1', 200)
    put('go-22222222.log.1', 40)
    put('running-33333333.log', 40)
    put('notes.txt', 400)
    expect(await sweepLspLogs({ dir, now, keepMs: LSP_LOG_KEEP_MS, inUse: () => [path.join(dir, 'running-33333333.log')] })).toEqual({ files: 3, bytes: 40 })
    expect(readdirSync(dir).sort()).toEqual(['notes.txt', 'python-11111111.log', 'python-11111111.log.1', 'running-33333333.log'])
  })
  it('a folder that is not there holds none', async () => {
    expect(await sweepLspLogs({ dir: path.join(dir, 'none'), now, keepMs: 1, inUse: () => [] })).toEqual({ files: 0, bytes: 0 })
  })
})

describe('keepLogsBounded', () => {
  it('looks at the start, then at the stderr every ten minutes and at the logs every day, and speaks only of what it did', async () => {
    const logs = path.join(dir, 'language-servers', 'logs')
    mkdirSync(logs, { recursive: true })
    mkdirSync(path.join(dir, 'host'))
    const old = (n: string): void => {
      writeFileSync(path.join(logs, n), 'x'.repeat(2048))
      utimesSync(path.join(logs, n), new Date(Date.now() - 40 * DAY), new Date(Date.now() - 40 * DAY))
    }
    old('typescript-0a1b2c3d.log')
    const said: string[] = []
    const timers: Array<{ ms: number; fn: () => void; stopped: boolean }> = []
    const cuts: number[] = []
    const bounds = keepLogsBounded({
      profileDir: dir,
      log: (m) => void said.push(m),
      inUse: () => [],
      every: (ms, fn) => {
        const t = { ms, fn, stopped: false }
        timers.push(t)
        return () => void (t.stopped = true)
      },
      cut: (a) => (cuts.push(a.max), cuts.length === 2)
    })
    await bounds.settled()
    expect(said).toEqual(['logs: 1 language server log unused for 30 days removed (2 KB)'])
    expect(existsSync(path.join(logs, 'typescript-0a1b2c3d.log'))).toBe(false)
    expect(timers.map((t) => t.ms)).toEqual([10 * 60_000, DAY])
    timers[0].fn()
    expect(cuts).toEqual([HOST_STDERR_LIVE_MAX, HOST_STDERR_LIVE_MAX])
    expect(HOST_STDERR_LIVE_MAX).toBe(2 * 1024 * 1024)
    expect(said.at(-1)).toBe('logs: host-stderr.log passed 2.0 MB; it goes on in a new file, what was there is in host-stderr.log.1')
    old('go-22222222.log')
    old('go-33333333.log')
    timers[1].fn()
    await bounds.settled()
    expect(said.at(-1)).toBe('logs: 2 language server logs unused for 30 days removed (4 KB)')
    timers[1].fn()
    await bounds.settled()
    expect(said).toHaveLength(3)
    bounds.stop()
    expect(timers.every((t) => t.stopped)).toBe(true)
  })
})
