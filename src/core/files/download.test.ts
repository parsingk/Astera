// Server file operations design, Download: a server file comes down in checked pieces to `<dest>.astera-part`, which
// becomes the destination only once every piece is in; anything else leaves no part file behind.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadInChunks, partPathOf, RESUME_WINDOW_MS, type DownloadCall } from './download'

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
type Args = { root: string; path: string; offset: number; length: number; since?: { identity: string; size: number }; bytes?: boolean }
type Reply = { status: number; body: unknown }

/** A Runtime serving one file as files-chunk does: `file()` is the file at the time of the call; `before` may answer
 *  instead (a dropped link, a refusal) for a call, by its number. `mtime`: when the file was last written, null for a
 *  Runtime that does not say; `whole`: a Runtime that does not know `bytes: false` and sends the bytes all the same. */
function server(
  file: () => Buffer,
  o: { identity?: () => string; before?: (n: number, a: Args) => Reply | 'throw' | undefined; corrupt?: number; mtime?: () => number | null; changing?: (n: number) => boolean; whole?: boolean } = {}
) {
  const asked: Args[] = []
  const call: DownloadCall = async (cmd, args) => {
    expect(cmd).toBe('files-chunk')
    const a = args as Args
    asked.push(a)
    const early = o.before?.(asked.length, a)
    if (early === 'throw') throw new Error('link closed')
    if (early) return early
    const buf = file()
    const identity = o.identity?.() ?? '1:7'
    if (a.since && a.since.identity !== identity) return { status: 409, body: { code: 'FILE_REPLACED', error: 'replaced' } }
    if (a.since && buf.length < a.since.size) return { status: 409, body: { code: 'FILE_SHRANK', error: 'shrank' } }
    const piece = buf.subarray(a.offset, a.offset + a.length)
    const digest = o.corrupt === asked.length ? sha(Buffer.from('other')) : sha(piece)
    const mtimeMs = o.mtime ? o.mtime() : 1000
    return {
      status: 200,
      body: {
        identity,
        size: buf.length,
        ...(mtimeMs !== null ? { mtimeMs } : {}),
        ...(o.changing?.(asked.length) ? { changing: true } : {}),
        offset: a.offset,
        base64: a.bytes === false && !o.whole ? '' : piece.toString('base64'),
        sha256: digest
      }
    }
  }
  return { call, asked }
}

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'astera-dl-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function run(call: DownloadCall, o: { signal?: AbortSignal; onProgress?: (d: number, t: number) => void; pieceBytes?: number } = {}) {
  let clock = 0
  const slept: number[] = []
  const progress: Array<[number, number]> = []
  const dest = join(dir, 'out.bin')
  const done = downloadInChunks({
    call,
    root: 'p1',
    rel: 'logs/big.bin',
    dest,
    signal: o.signal ?? new AbortController().signal,
    onProgress: (d, t) => {
      progress.push([d, t])
      o.onProgress?.(d, t)
    },
    sleep: async (ms) => {
      slept.push(ms)
      clock += ms
    },
    now: () => clock,
    pieceBytes: o.pieceBytes ?? 4
  })
  return { done, dest, slept, progress }
}

describe('downloadInChunks', () => {
  it('writes the pieces in order, checks each sha256 and renames the part file over the destination', async () => {
    const file = Buffer.from('0123456789')
    const s = server(() => file)
    writeFileSync(join(dir, 'out.bin'), 'old')
    const r = run(s.call)
    expect(await r.done).toEqual({ ok: true, size: 10 })
    expect(readFileSync(r.dest).toString()).toBe('0123456789')
    expect(existsSync(partPathOf(r.dest))).toBe(false)
    expect(partPathOf(r.dest)).toBe(`${r.dest}.astera-part`)
    expect(s.asked.map((a) => [a.offset, a.length, a.since ?? null])).toEqual([
      [0, 4, null],
      [4, 4, { identity: '1:7', size: 10 }],
      [8, 2, { identity: '1:7', size: 10 }]
    ])
    expect(s.asked.every((a) => a.root === 'p1' && a.path === 'logs/big.bin')).toBe(true)
    expect(r.progress).toEqual([
      [4, 10],
      [8, 10],
      [10, 10]
    ])
  })

  // Remote verification design F1: ffmpeg -y writes into the same file, so neither its number nor a size that did not
  // shrink says that the pieces are of one version of it
  describe('a file written again in place while it comes down', () => {
    const offsets = (s: { asked: Args[] }, bytes: boolean): number[] => s.asked.filter((a) => (a.bytes !== false) === bytes).map((a) => a.offset)

    it('as large as before: changed, and nothing is left', async () => {
      let file = Buffer.from('0123456789')
      let at = 1000
      const s = server(() => file, { mtime: () => at })
      const r = run(s.call, {
        onProgress: (done) => {
          if (done === 4) [file, at] = [Buffer.from('abcdefghij'), 2000]
        }
      })
      expect(await r.done).toEqual({ ok: false, reason: 'changed' })
      expect(existsSync(r.dest)).toBe(false)
      expect(existsSync(partPathOf(r.dest))).toBe(false)
    })

    it('larger than before: changed', async () => {
      let file = Buffer.from('0123456789')
      let at = 1000
      const s = server(() => file, { mtime: () => at })
      const r = run(s.call, {
        onProgress: (done) => {
          if (done === 8) [file, at] = [Buffer.from('abcdefghijklmnop'), 2000]
        }
      })
      expect(await r.done).toEqual({ ok: false, reason: 'changed' })
      expect(existsSync(r.dest)).toBe(false)
    })

    it('while its last piece was read: changed', async () => {
      let file = Buffer.from('0123456789')
      const s = server(() => file, {
        changing: (n) => n === 3,
        before: (n) => {
          if (n === 3) file = Buffer.from('abcdefghij')
          return undefined
        }
      })
      const r = run(s.call)
      expect(await r.done).toEqual({ ok: false, reason: 'changed' })
    })

    it('only grown: kept to the size it started with, once its pieces were asked for again by their hashes', async () => {
      let file = Buffer.from('0123456789')
      let at = 1000
      const s = server(() => file, { mtime: () => at })
      const r = run(s.call, {
        onProgress: (done) => {
          if (done === 4) [file, at] = [Buffer.concat([file, Buffer.from('more')]), 2000]
        }
      })
      expect(await r.done).toEqual({ ok: true, size: 10 })
      expect(readFileSync(r.dest).toString()).toBe('0123456789')
      expect(offsets(s, true)).toEqual([0, 4, 8])
      expect(offsets(s, false)).toEqual([0, 4, 8])
      expect(s.asked.filter((a) => a.bytes === false).map((a) => a.length)).toEqual([4, 4, 2])
      expect(r.progress.at(-1)).toEqual([10, 10])
    })

    it('one that goes on growing while it is compared ends as well', async () => {
      let file = Buffer.from('0123456789')
      let at = 1000
      const s = server(
        () => {
          file = Buffer.concat([file, Buffer.from('+')])
          at++
          return file
        },
        { mtime: () => at }
      )
      const r = run(s.call)
      expect(await r.done).toMatchObject({ ok: true })
      expect(readFileSync(r.dest).toString()).toMatch(/^0123456789\+*$/)
      expect(s.asked.length).toBeLessThan(20)
    })

    it('a file nobody touched is asked for once', async () => {
      const s = server(() => Buffer.from('0123456789'))
      const r = run(s.call)
      expect(await r.done).toEqual({ ok: true, size: 10 })
      expect(offsets(s, false)).toEqual([])
    })

    it('a Runtime that says no time is always asked again, and may send the bytes with the hashes', async () => {
      const same = server(() => Buffer.from('0123456789'), { mtime: () => null, whole: true })
      const r = run(same.call)
      expect(await r.done).toEqual({ ok: true, size: 10 })
      expect(offsets(same, false)).toEqual([0, 4, 8])

      let file = Buffer.from('0123456789')
      const written = server(() => file, { mtime: () => null, whole: true })
      const r2 = run(written.call, { onProgress: (done) => void (done === 4 && (file = Buffer.from('abcdefghij'))) })
      expect(await r2.done).toEqual({ ok: false, reason: 'changed' })
    })

    it('a link lost while the pieces are compared is waited for', async () => {
      let file = Buffer.from('0123456789')
      let at = 1000
      const s = server(() => file, { mtime: () => at, before: (n) => (n === 5 ? 'throw' : undefined) })
      const r = run(s.call, {
        onProgress: (done) => {
          if (done === 4) [file, at] = [Buffer.concat([file, Buffer.from('more')]), 2000]
        }
      })
      expect(await r.done).toEqual({ ok: true, size: 10 })
      expect(r.slept).toHaveLength(1)
      expect(offsets(s, false)).toEqual([0, 4, 4, 8])
    })
  })

  it('stops at the size the first piece gave when the file grows', async () => {
    let file = Buffer.from('0123456789')
    const s = server(() => file)
    const r = run(s.call, { onProgress: () => void (file = Buffer.concat([file, Buffer.from('more lines')])) })
    expect(await r.done).toEqual({ ok: true, size: 10 })
    expect(readFileSync(r.dest).toString()).toBe('0123456789')
    expect(Math.max(...s.asked.map((a) => a.offset + a.length))).toBe(10)
  })

  it('stops and removes the part file on FILE_REPLACED or FILE_SHRANK (changed)', async () => {
    let identity = '1:7'
    const replaced = server(() => Buffer.from('0123456789'), { identity: () => identity })
    const r1 = run(replaced.call, { onProgress: () => void (identity = '1:8') })
    expect(await r1.done).toEqual({ ok: false, reason: 'changed' })
    expect(existsSync(partPathOf(r1.dest))).toBe(false)
    expect(existsSync(r1.dest)).toBe(false)

    let file = Buffer.from('0123456789')
    const shrank = server(() => file)
    const r2 = run(shrank.call, { onProgress: () => void (file = Buffer.from('012')) })
    expect(await r2.done).toEqual({ ok: false, reason: 'changed' })
    expect(existsSync(partPathOf(r2.dest))).toBe(false)
  })

  it('stops on a piece whose sha256 does not match (failed) and removes the part file', async () => {
    const s = server(() => Buffer.from('0123456789'), { corrupt: 2 })
    const r = run(s.call)
    expect(await r.done).toMatchObject({ ok: false, reason: 'failed' })
    expect(existsSync(partPathOf(r.dest))).toBe(false)
    expect(existsSync(r.dest)).toBe(false)
  })

  it('resumes after the link comes back at the last good offset', async () => {
    const offline: Reply = { status: 503, body: { code: 'RUNTIME_OFFLINE', error: 'offline' } }
    const s = server(() => Buffer.from('0123456789'), { before: (n) => (n === 2 ? offline : n === 3 ? 'throw' : undefined) })
    const r = run(s.call)
    expect(await r.done).toEqual({ ok: true, size: 10 })
    expect(readFileSync(r.dest).toString()).toBe('0123456789')
    expect(s.asked.map((a) => a.offset)).toEqual([0, 4, 4, 4, 8])
    expect(r.slept.length).toBe(2)
  })

  it.each(['HOST_NOT_RUNNING', 'HOST_LOST', 'TIMEOUT'])('waits for this computer’s own Host too, which a Task given to another computer is read through (%s)', async (code) => {
    const s = server(() => Buffer.from('0123456789'), { before: (n) => (n === 2 ? { status: 409, body: { code, error: 'no Host' } } : undefined) })
    const r = run(s.call)
    expect(await r.done).toEqual({ ok: true, size: 10 })
    expect(r.slept.length).toBe(1)
  })

  it('gives up after 300 000 ms offline and removes the part file', async () => {
    const s = server(() => Buffer.from('0123456789'), { before: (n) => (n > 1 ? { status: 504, body: { code: 'REMOTE_TIMEOUT', error: 'timed out' } } : undefined) })
    const r = run(s.call)
    expect(await r.done).toEqual({ ok: false, reason: 'offline' })
    expect(r.slept.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(RESUME_WINDOW_MS)
    expect(existsSync(partPathOf(r.dest))).toBe(false)
  })

  it('cancel removes the part file', async () => {
    const ac = new AbortController()
    const s = server(() => Buffer.from('0123456789'))
    const r = run(s.call, { signal: ac.signal, onProgress: () => ac.abort() })
    expect(await r.done).toEqual({ ok: false, reason: 'cancelled' })
    expect(s.asked).toHaveLength(1)
    expect(existsSync(partPathOf(r.dest))).toBe(false)
    expect(existsSync(r.dest)).toBe(false)
  })

  it('a part file another download is writing stops this one before any call and is left alone (final review I1)', async () => {
    const s = server(() => Buffer.from('0123456789'))
    const dest = join(dir, 'out.bin')
    writeFileSync(partPathOf(dest), 'theirs')
    const r = run(s.call)
    expect(await r.done).toMatchObject({ ok: false, reason: 'failed' })
    expect(s.asked).toHaveLength(0)
    expect(readFileSync(partPathOf(dest)).toString()).toBe('theirs')
    expect(existsSync(dest)).toBe(false)
  })

  it('an empty file downloads as an empty file', async () => {
    const s = server(() => Buffer.alloc(0))
    const r = run(s.call)
    expect(await r.done).toEqual({ ok: true, size: 0 })
    expect(readFileSync(r.dest).length).toBe(0)
    expect(s.asked).toHaveLength(1)
  })

  it('a refusal other than a change stops with its message', async () => {
    const s = server(() => Buffer.from('x'), { before: () => ({ status: 403, body: { code: 'CREDENTIAL_FILE', error: 'a credential file' } }) })
    const r = run(s.call)
    expect(await r.done).toEqual({ ok: false, reason: 'failed', message: 'a credential file' })
  })
})
