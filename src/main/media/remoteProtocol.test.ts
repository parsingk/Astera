// Remote render and outputs design §7.3: a remote video or image answered by range, from pieces read with files-chunk
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mediaUrl, remoteMediaUrl, taskMediaUrl } from '../../core/files/media'
import {
  MEDIA_OFFLINE_GIVE_UP_MS,
  MEDIA_OFFLINE_RETRY_MS,
  MEDIA_PIECE_BYTES,
  MEDIA_READS_PER_FILE,
  createRemoteMedia,
  registerRemoteMediaCall,
  remoteMediaHandler,
  type RemoteMediaCall
} from './remoteProtocol'

type Answer = { status: number; body: unknown }
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')
const pieceOf = (bytes: Uint8Array, args: Record<string, unknown>, identity = '8:1'): Answer => {
  const offset = args.offset as number
  const piece = bytes.subarray(offset, Math.min(bytes.length, offset + (args.length as number)))
  return { status: 200, body: { identity, size: bytes.length, mtimeMs: 5, offset, base64: Buffer.from(piece).toString('base64'), sha256: sha(piece) } }
}
/** A remote that holds `bytes`: every call is recorded, and `fail(n, args)` may answer the n-th call (from 1) itself. */
const fakeRemote = (bytes: Uint8Array, o: { fail?: (n: number, args: Record<string, unknown>) => Answer | null } = {}) => {
  const calls: Array<Record<string, unknown>> = []
  const seen: Array<[string, string]> = []
  const call: RemoteMediaCall = async (runtimeId, cmd, args) => {
    calls.push(args)
    seen.push([runtimeId, cmd])
    return o.fail?.(calls.length, args) ?? pieceOf(bytes, args)
  }
  return { call, calls, seen }
}
const target = { runtimeId: 'rt', projectId: 'p1', path: 'out/a b#1 100%?.mp4' }
const url = remoteMediaUrl(target, 'v')
const get = (range?: string, method = 'GET', to = url): Request => new Request(to, { method, headers: range ? { range } : {} })
const body = async (r: Response): Promise<Uint8Array> => new Uint8Array(await r.arrayBuffer())
const data = Uint8Array.from({ length: 1000 }, (_, i) => i % 251)
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 10))
const offline: Answer = { status: 503, body: { code: 'RUNTIME_OFFLINE', error: 'offline' } }

describe('createRemoteMedia', () => {
  it('reads in pieces well under a frame, retries every 3 s for a minute, and reads four pieces of a file at once', () => {
    expect(MEDIA_PIECE_BYTES).toBeLessThanOrEqual(1024 * 1024)
    expect(MEDIA_PIECE_BYTES).toBeGreaterThanOrEqual(64 * 1024)
    expect([MEDIA_OFFLINE_RETRY_MS, MEDIA_OFFLINE_GIVE_UP_MS, MEDIA_READS_PER_FILE]).toEqual([3_000, 60_000, 4])
  })

  it('answers the whole file with 200 when no range is asked', async () => {
    const { call } = fakeRemote(data)
    const r = await createRemoteMedia({ call, pieceBytes: 300 }).handle(get())
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('video/mp4')
    expect(r.headers.get('accept-ranges')).toBe('bytes')
    expect(r.headers.get('cache-control')).toBe('no-cache')
    expect(r.headers.get('content-length')).toBe('1000')
    expect(await body(r)).toEqual(data)
  })

  it('answers a range across piece boundaries with 206 and exactly those bytes', async () => {
    const { call, calls } = fakeRemote(data)
    const r = await createRemoteMedia({ call, pieceBytes: 300 }).handle(get('bytes=250-899'))
    expect(r.status).toBe(206)
    expect(r.headers.get('content-range')).toBe('bytes 250-899/1000')
    expect(r.headers.get('content-length')).toBe('650')
    expect(await body(r)).toEqual(data.subarray(250, 900))
    expect(calls.slice(1).map((c) => [c.offset, c.length])).toEqual([
      [250, 300],
      [550, 300],
      [850, 50]
    ])
  })

  // Review focus 2: a name with #, ?, % and spaces reaches the Host as it was written
  it('the path reaches files-chunk byte for byte, with the project as root', async () => {
    const { call, calls, seen } = fakeRemote(data)
    await body(await createRemoteMedia({ call, pieceBytes: 600 }).handle(get()))
    expect(calls[0]).toEqual({ root: 'p1', path: 'out/a b#1 100%?.mp4', offset: 0, length: 0 })
    expect(calls).toHaveLength(3)
    for (const c of calls.slice(1)) expect(c).toMatchObject({ root: 'p1', path: 'out/a b#1 100%?.mp4', since: { identity: '8:1', size: 1000 } })
    expect(new Set(seen.map((x) => x.join(' ')))).toEqual(new Set(['rt files-chunk']))
  })

  it('a range past the end is 416 with the size', async () => {
    const { call, calls } = fakeRemote(data)
    const r = await createRemoteMedia({ call }).handle(get('bytes=1000-'))
    expect(r.status).toBe(416)
    expect(r.headers.get('content-range')).toBe('bytes */1000')
    expect(calls).toHaveLength(1)
  })

  // Review focus 3: past 2 GiB the offsets stay exact and the short last piece ends the stream
  it('a range near the end of a 5 GiB file keeps exact offsets', async () => {
    const size = 5 * 1024 ** 3
    const calls: Array<Record<string, unknown>> = []
    const call: RemoteMediaCall = async (_rt, _cmd, args) => {
      calls.push(args)
      const piece = new Uint8Array(args.length as number).fill(7)
      return { status: 200, body: { identity: '8:1', size, mtimeMs: 5, offset: args.offset, base64: Buffer.from(piece).toString('base64'), sha256: sha(piece) } }
    }
    const r = await createRemoteMedia({ call }).handle(get('bytes=5368709000-'))
    expect(r.status).toBe(206)
    expect(r.headers.get('content-range')).toBe('bytes 5368709000-5368709119/5368709120')
    expect(r.headers.get('content-length')).toBe('120')
    expect(await body(r)).toEqual(new Uint8Array(120).fill(7))
    expect(calls.slice(1).map((c) => [c.offset, c.length])).toEqual([[5368709000, 120]])
  })

  it('HEAD reads no piece', async () => {
    const { call, calls } = fakeRemote(data)
    const r = await createRemoteMedia({ call }).handle(get(undefined, 'HEAD'))
    expect(r.status).toBe(200)
    expect(r.headers.get('content-length')).toBe('1000')
    expect(r.body).toBeNull()
    await tick()
    expect(calls).toHaveLength(1)
  })

  it('an empty file is a 200 with no body and no piece read', async () => {
    const { call, calls } = fakeRemote(new Uint8Array(0))
    const r = await createRemoteMedia({ call }).handle(get())
    expect(r.status).toBe(200)
    expect(r.headers.get('content-length')).toBe('0')
    expect(await body(r)).toHaveLength(0)
    expect(calls).toHaveLength(1)
  })

  it('any method but GET and HEAD is 405, before any call', async () => {
    const { call, calls } = fakeRemote(data)
    expect((await createRemoteMedia({ call }).handle(get(undefined, 'POST'))).status).toBe(405)
    expect(calls).toHaveLength(0)
  })

  it('an extension outside the media table is refused before any call', async () => {
    const { call, calls } = fakeRemote(data)
    const r = await createRemoteMedia({ call }).handle(get(undefined, 'GET', remoteMediaUrl({ ...target, path: 'notes.txt' })))
    expect(r.status).toBe(403)
    expect(calls).toHaveLength(0)
  })

  // A2: a local address never reaches the remote reader
  it('a local address is not answered here', async () => {
    const { call, calls } = fakeRemote(data)
    expect((await createRemoteMedia({ call }).handle(get(undefined, 'GET', mediaUrl('/a.mp4')))).status).toBe(404)
    expect(calls).toHaveLength(0)
  })
  // A2, final review Important 1: the router runs a call for the Runtime `local` on this computer's own Host, so a
  // remote address that names it would read a file of this computer past the local allowlist
  it('a remote address that names this computer as its Runtime is never asked', async () => {
    const { call, calls } = fakeRemote(data)
    const media = createRemoteMedia({ call })
    const to = remoteMediaUrl({ runtimeId: 'local', projectId: 'p1', path: 'out/a.mp4' }, 'v')
    expect((await media.handle(get(undefined, 'GET', to))).status).toBe(404)
    expect((await media.handle(get('bytes=0-9', 'GET', to))).status).toBe(404)
    expect((await media.handle(get(undefined, 'HEAD', to))).status).toBe(404)
    expect(calls).toHaveLength(0)
  })

  it('a file the remote will not read is 404, and an unreachable Runtime 503', async () => {
    const refused = fakeRemote(data, { fail: () => ({ status: 404, body: { code: 'NOT_FOUND' } }) })
    expect((await createRemoteMedia({ call: refused.call }).handle(get())).status).toBe(404)
    const malformed = fakeRemote(data, { fail: () => ({ status: 200, body: { size: 'big' } }) })
    expect((await createRemoteMedia({ call: malformed.call }).handle(get())).status).toBe(404)
    // an unreachable Runtime is waited for as long as a piece is (below), then 503
    const clock = (): { sleep: (ms: number) => Promise<void>; now: () => number } => {
      let t = 0
      return { sleep: async (ms) => void (t += ms), now: () => t }
    }
    const down = fakeRemote(data, { fail: () => offline })
    expect((await createRemoteMedia({ call: down.call, ...clock() }).handle(get())).status).toBe(503)
    const late = fakeRemote(data, { fail: () => ({ status: 504, body: { code: 'REMOTE_TIMEOUT' } }) })
    expect((await createRemoteMedia({ call: late.call, ...clock() }).handle(get())).status).toBe(503)
    const dropped: RemoteMediaCall = async () => {
      throw new Error('link dropped')
    }
    expect((await createRemoteMedia({ call: dropped, ...clock() }).handle(get())).status).toBe(503)
  })

  // Final review Minor 1: the player asks for the file again after a drop (a seek, a retry), and that request's first
  // look met the same drop. Answered 503 at once, the element gave up while the link was back seconds later
  it('a first look answered offline, then answered, serves the range', async () => {
    const waits: number[] = []
    let t = 0
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms)
      t += ms
    }
    const { call } = fakeRemote(data, { fail: (n) => (n === 1 || n === 2 ? offline : null) })
    const r = await createRemoteMedia({ call, sleep, now: () => t }).handle(get('bytes=100-199'))
    expect(r.status).toBe(206)
    expect(await body(r)).toEqual(data.subarray(100, 200))
    expect(waits).toEqual([3000, 3000])
  })
  it('a first look still offline after a minute is 503, having asked every three seconds', async () => {
    const waits: number[] = []
    let t = 0
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms)
      t += ms
    }
    const { call, calls } = fakeRemote(data, { fail: () => offline })
    expect((await createRemoteMedia({ call, sleep, now: () => t }).handle(get())).status).toBe(503)
    expect(waits).toHaveLength(20)
    expect(calls).toHaveLength(21)
  })
  it('a request given up while its first look waits asks no more', async () => {
    let wake: () => void = () => {}
    const sleep = (): Promise<void> => new Promise((r) => (wake = r))
    const { call, calls } = fakeRemote(data, { fail: () => offline })
    const gone = new AbortController()
    const answer = createRemoteMedia({ call, sleep }).handle(new Request(get().url, { signal: gone.signal }))
    await tick()
    expect(calls).toHaveLength(1)
    gone.abort()
    wake()
    expect((await answer).status).toBe(503)
    expect(calls).toHaveLength(1)
  })

  it('cancelling the body stops further reads', async () => {
    const { call, calls } = fakeRemote(data)
    const r = await createRemoteMedia({ call, pieceBytes: 100 }).handle(get())
    const reader = r.body!.getReader()
    expect((await reader.read()).value).toEqual(data.subarray(0, 100))
    await reader.cancel()
    await tick()
    const after = calls.length
    expect(after).toBeLessThanOrEqual(3) // the look, the piece read, and at most one read ahead
    await tick()
    expect(calls).toHaveLength(after)
  })

  // Remote verification: moving in a video took 1.7 s at 20 ms there and back, since each piece was asked for only once
  // the one before it had come
  describe('pieces asked for ahead', () => {
    /** A remote whose pieces come when the test says. */
    const slow = () => {
      const held: Array<{ offset: number; give(a?: Answer): void }> = []
      const call: RemoteMediaCall = async (_rt, _cmd, args) => {
        if (args.length === 0) return pieceOf(data, args)
        return new Promise<Answer>((r) => held.push({ offset: args.offset as number, give: (a) => r(a ?? pieceOf(data, args)) }))
      }
      return { held, media: createRemoteMedia({ call, pieceBytes: 100 }) }
    }
    const offsets = (held: Array<{ offset: number }>): number[] => held.map((h) => h.offset)

    it('grow with what is read: none beside the first, one with the second, two from then on', async () => {
      const { held, media } = slow()
      const reader = (await media.handle(get())).body!.getReader()
      await tick()
      expect(offsets(held)).toEqual([0])
      held[0].give()
      expect((await reader.read()).value).toEqual(data.subarray(0, 100))
      await tick()
      expect(offsets(held)).toEqual([0, 100, 200])
      held[1].give()
      expect((await reader.read()).value).toEqual(data.subarray(100, 200))
      await tick()
      expect(offsets(held)).toEqual([0, 100, 200, 300, 400])
      await reader.cancel()
    })
    it('are given in order, however they come', async () => {
      const { held, media } = slow()
      const all = media.handle(get('bytes=0-499')).then(body)
      await tick()
      held[0].give()
      await tick()
      held[2].give()
      await tick()
      held[1].give()
      await tick()
      for (const h of held.slice(3).reverse()) h.give()
      expect(await all).toEqual(data.subarray(0, 500))
      expect(offsets(held)).toEqual([0, 100, 200, 300, 400])
    })
    it('that begin past a piece shorter than asked are asked for again from its end', async () => {
      const { held, media } = slow()
      const all = media.handle(get('bytes=0-399')).then(body)
      await tick()
      held[0].give()
      await tick()
      expect(offsets(held)).toEqual([0, 100, 200])
      held[1].give(pieceOf(data, { offset: 100, length: 40 }))
      await tick()
      held[2].give()
      await tick()
      expect(offsets(held).slice(3)).toEqual([140, 240, 340])
      for (const h of held.slice(3)) h.give()
      expect(await all).toEqual(data.subarray(0, 400))
    })
    it('end the stream when one of them is refused, once those before it were given', async () => {
      const { held, media } = slow()
      const reader = (await media.handle(get())).body!.getReader()
      await tick()
      held[0].give()
      await reader.read()
      await tick()
      held[2].give({ status: 409, body: { code: 'FILE_REPLACED' } })
      held[1].give()
      expect((await reader.read()).value).toEqual(data.subarray(100, 200))
      await expect(reader.read()).rejects.toThrow('FILE_REPLACED')
    })
    // Final review: a player that paused, a link that was gone for a minute meanwhile, and the video ended with an old error
    it('that were given up while nobody waited for them are asked for again when their turn comes', async () => {
      let t = 0
      let down = false
      const { call, calls } = fakeRemote(data, { fail: (_n, args) => (down && args.offset === 200 ? offline : null) })
      const media = createRemoteMedia({ call, pieceBytes: 100, now: () => t, sleep: async (ms) => void ((t += ms), await tick()) })
      const reader = (await media.handle(get('bytes=0-399'))).body!.getReader()
      await tick()
      down = true
      expect((await reader.read()).value).toEqual(data.subarray(0, 100))
      while (t < MEDIA_OFFLINE_GIVE_UP_MS) await tick()
      await tick()
      down = false
      const before = calls.length
      expect((await reader.read()).value).toEqual(data.subarray(100, 200))
      expect((await reader.read()).value).toEqual(data.subarray(200, 300))
      expect((await reader.read()).value).toEqual(data.subarray(300, 400))
      expect(calls.slice(before).filter((c) => c.offset === 200)).toHaveLength(1)
    })
    it('are asked for no more once the stream has ended, in an offline spell of theirs either', async () => {
      const sleeps: Array<() => void> = []
      const { call, calls } = fakeRemote(data, { fail: (n) => (n === 3 ? { status: 409, body: { code: 'FILE_REPLACED' } } : n > 3 ? offline : null) })
      await expect(body(await createRemoteMedia({ call, pieceBytes: 100, sleep: () => new Promise<void>((r) => sleeps.push(r)) }).handle(get()))).rejects.toThrow('FILE_REPLACED')
      const asked = calls.length
      expect(sleeps.length).toBeGreaterThan(0)
      sleeps.forEach((wake) => wake())
      await tick()
      expect(calls).toHaveLength(asked)
    })
  })

  it('a piece with the wrong checksum errors the stream', async () => {
    const { call } = fakeRemote(data, {
      fail: (n, args) => (n === 2 ? { status: 200, body: { ...(pieceOf(data, args).body as object), sha256: 'x' } } : null)
    })
    await expect(body(await createRemoteMedia({ call, pieceBytes: 300 }).handle(get()))).rejects.toThrow()
  })

  it('a piece at another offset errors the stream', async () => {
    const { call } = fakeRemote(data, {
      fail: (n, args) => (n === 2 ? pieceOf(data, { ...args, offset: (args.offset as number) + 1 }) : null)
    })
    await expect(body(await createRemoteMedia({ call, pieceBytes: 300 }).handle(get()))).rejects.toThrow()
  })

  it('an empty piece before the end, and a piece longer than asked, error the stream', async () => {
    const empty = fakeRemote(data, { fail: (n, args) => (n === 3 ? pieceOf(data, { ...args, length: 0 }) : null) })
    await expect(body(await createRemoteMedia({ call: empty.call, pieceBytes: 300 }).handle(get()))).rejects.toThrow()
    const long = fakeRemote(data, { fail: (n, args) => (n === 2 ? pieceOf(data, { ...args, length: 400 }) : null) })
    await expect(body(await createRemoteMedia({ call: long.call, pieceBytes: 300 }).handle(get()))).rejects.toThrow()
  })

  it('a piece shorter than asked is taken and the next read starts after it', async () => {
    const { call, calls } = fakeRemote(data, { fail: (n, args) => (n === 2 ? pieceOf(data, { ...args, length: 120 }) : null) })
    expect(await body(await createRemoteMedia({ call, pieceBytes: 300 }).handle(get()))).toEqual(data)
    expect(calls[2]).toMatchObject({ offset: 120, length: 300 })
  })

  // Review focus 1 (main's half): a file rendered again ends the stream, so the viewer's look finds the new one
  it.each(['FILE_REPLACED', 'FILE_SHRANK'])('a file that answers %s errors the stream', async (code) => {
    const { call, calls } = fakeRemote(data, { fail: (n) => (n === 3 ? { status: 409, body: { code } } : null) })
    await expect(body(await createRemoteMedia({ call, pieceBytes: 300 }).handle(get()))).rejects.toThrow(code)
    // The look, the first piece, the one refused and the one asked for beside it
    expect(calls).toHaveLength(4)
  })

  it('any other refusal of a piece errors the stream at once', async () => {
    const sleep = vi.fn(async () => {})
    const { call, calls } = fakeRemote(data, { fail: (n) => (n >= 2 ? { status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } } : null) })
    await expect(body(await createRemoteMedia({ call, pieceBytes: 300, sleep }).handle(get()))).rejects.toThrow()
    expect(calls).toHaveLength(2)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('an offline spell that ends is waited out', async () => {
    const waits: number[] = []
    let t = 0
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms)
      t += ms
    }
    const { call } = fakeRemote(data, { fail: (n) => (n === 2 || n === 3 ? offline : null) })
    expect(await body(await createRemoteMedia({ call, pieceBytes: 600, sleep, now: () => t }).handle(get()))).toEqual(data)
    expect(waits).toEqual([3000, 3000])
  })

  it('a call the link drops is an offline answer', async () => {
    const waits: number[] = []
    let n = 0
    const call: RemoteMediaCall = async (_rt, _cmd, args) => {
      n += 1
      if (n === 2) throw new Error('link dropped')
      return pieceOf(data, args)
    }
    const sleep = async (ms: number): Promise<void> => void waits.push(ms)
    expect(await body(await createRemoteMedia({ call, sleep }).handle(get()))).toEqual(data)
    expect(waits).toEqual([3000])
  })

  it('an offline spell past a minute errors the stream', async () => {
    const waits: number[] = []
    let t = 0
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms)
      t += ms
    }
    const { call } = fakeRemote(data, { fail: (n) => (n >= 2 ? offline : null) })
    await expect(body(await createRemoteMedia({ call, sleep, now: () => t }).handle(get()))).rejects.toThrow()
    expect(waits).toHaveLength(20)
  })

  // Remote status design §7.8, review focus 3: a read that was waiting out an offline spell when the person disconnected
  it('a media read in flight ends when its Runtime was disconnected: no wait, no further call', async () => {
    const waits: number[] = []
    const sleep = async (ms: number): Promise<void> => void waits.push(ms)
    const disconnected: Answer = { status: 503, body: { code: 'RUNTIME_DISCONNECTED', error: 'disconnected on this computer' } }
    const { call, calls } = fakeRemote(data, { fail: (n) => (n === 2 ? offline : n >= 3 ? disconnected : null) })
    await expect(body(await createRemoteMedia({ call, pieceBytes: 600, sleep }).handle(get()))).rejects.toThrow(/RUNTIME_DISCONNECTED/)
    expect(waits).toEqual([3000])
    expect(calls).toHaveLength(3)
  })
  it('a first look at a disconnected Runtime is answered at once, having asked once', async () => {
    const waits: number[] = []
    const sleep = async (ms: number): Promise<void> => void waits.push(ms)
    const disconnected: Answer = { status: 503, body: { code: 'RUNTIME_DISCONNECTED', error: 'disconnected on this computer' } }
    const { call, calls } = fakeRemote(data, { fail: () => disconnected })
    const res = await createRemoteMedia({ call, sleep }).handle(get())
    expect(res.status).toBe(503)
    expect(waits).toEqual([])
    expect(calls).toHaveLength(1)
  })

  it('a second offline spell is timed from its own start', async () => {
    let t = 0
    const sleep = async (ms: number): Promise<void> => void (t += ms)
    // fifteen offline answers, a good piece, fifteen more, then good: neither spell reaches a minute
    const { call } = fakeRemote(data, { fail: (n) => ((n >= 2 && n <= 16) || (n >= 18 && n <= 32) ? offline : null) })
    expect(await body(await createRemoteMedia({ call, pieceBytes: 500, sleep, now: () => t }).handle(get()))).toEqual(data)
  })

  it('a cancel during an offline wait asks no more', async () => {
    let wake: () => void = () => {}
    const sleep = (): Promise<void> => new Promise((r) => (wake = r))
    const { call, calls } = fakeRemote(data, { fail: (n) => (n >= 2 ? offline : null) })
    const r = await createRemoteMedia({ call, sleep }).handle(get())
    const reader = r.body!.getReader()
    void reader.read().catch(() => {})
    await tick()
    expect(calls).toHaveLength(2)
    await reader.cancel()
    wake()
    await tick()
    expect(calls).toHaveLength(2)
  })

  it('a fifth read of one file waits for one of four to come back', async () => {
    const held: Array<() => void> = []
    const calls: Array<Record<string, unknown>> = []
    const call: RemoteMediaCall = async (_rt, _cmd, args) => {
      calls.push(args)
      if ((args.length as number) > 0) await new Promise<void>((r) => held.push(r))
      return pieceOf(data, args)
    }
    const media = createRemoteMedia({ call, pieceBytes: 100 })
    const responses = await Promise.all([0, 1, 2, 3, 4].map(() => media.handle(get())))
    await tick()
    const pieces = (): number => calls.filter((c) => (c.length as number) > 0).length
    expect(calls.filter((c) => c.length === 0)).toHaveLength(5)
    expect(pieces()).toBe(4)
    held[0]()
    await tick()
    expect(pieces()).toBe(5)
    // a read of another file is not held up by these
    const other = await media.handle(get(undefined, 'GET', remoteMediaUrl({ ...target, path: 'out/b.mp4' }, 'v')))
    await tick()
    expect(calls.filter((c) => c.path === 'out/b.mp4' && (c.length as number) > 0)).toHaveLength(1)
    for (const h of held) h()
    for (const r of [...responses, other]) await r.body!.cancel()
  })

  it('a cancelled stream waiting for its turn gives the turn up', async () => {
    const held: Array<() => void> = []
    const calls: Array<Record<string, unknown>> = []
    const call: RemoteMediaCall = async (_rt, _cmd, args) => {
      calls.push(args)
      if ((args.length as number) > 0) await new Promise<void>((r) => held.push(r))
      return pieceOf(data, args)
    }
    const media = createRemoteMedia({ call, pieceBytes: 50 })
    // six streams, each from its own offset, so a read says whose it is
    const responses = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => media.handle(get(`bytes=${i * 100}-`))))
    await tick()
    const asked = (): number[] => calls.filter((c) => (c.length as number) > 0).map((c) => c.offset as number)
    expect(asked()).toEqual([0, 100, 200, 300])
    // the fifth and sixth wait; the fifth is cancelled, so the next free turn goes to the sixth
    await responses[4].body!.cancel()
    held[0]()
    await tick()
    expect(asked()).toEqual([0, 100, 200, 300, 500])
    for (const h of held) h()
    for (const r of responses) await r.body!.cancel().catch(() => {})
  })
})

describe('remoteMediaHandler', () => {
  it('answers 503 until main has registered its call, then reads through it', async () => {
    registerRemoteMediaCall(null)
    const handler = remoteMediaHandler()
    expect((await handler(get())).status).toBe(503)
    const { call } = fakeRemote(data)
    registerRemoteMediaCall(call)
    const r = await handler(get('bytes=0-9'))
    expect(r.status).toBe(206)
    expect(await body(r)).toEqual(data.subarray(0, 10))
    registerRemoteMediaCall(null)
    expect((await handler(get())).status).toBe(503)
  })
})

describe('a Task’s file', () => {
  const t = { runtimeId: 'local', taskId: 'task_1', file: 'out/intro.mp4' }
  it('is read with the Task’s own command, by the name its list gave', async () => {
    const { call, calls, seen } = fakeRemote(data)
    const r = await createRemoteMedia({ call, pieceBytes: 600 }).handle(get(undefined, 'GET', taskMediaUrl(t, 'v')))
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('video/mp4')
    expect(await body(r)).toEqual(data)
    expect(new Set(seen.map(String))).toEqual(new Set(['local,tasks-media-chunk']))
    expect(calls[0]).toEqual({ id: 'task_1', file: 'out/intro.mp4', offset: 0, length: 0 })
    expect(calls[1]).toEqual({ id: 'task_1', file: 'out/intro.mp4', offset: 0, length: 600, since: { identity: '8:1', size: 1000 } })
  })
  it('that is no video or image is refused before anything is asked', async () => {
    const { call, calls } = fakeRemote(data)
    expect((await createRemoteMedia({ call }).handle(get(undefined, 'GET', taskMediaUrl({ ...t, file: '.env' })))).status).toBe(403)
    expect(calls).toEqual([])
  })
  it('of a Run here waits out this computer’s Host as it does a link', async () => {
    const slept: number[] = []
    const { call } = fakeRemote(data, { fail: (n) => (n === 1 ? { status: 409, body: { code: 'HOST_NOT_RUNNING', error: 'x' } } : n === 2 ? { status: 502, body: { code: 'HOST_LOST', error: 'x' } } : null) })
    const r = await createRemoteMedia({ call, sleep: async (ms) => void slept.push(ms) }).handle(get(undefined, 'GET', taskMediaUrl(t)))
    expect(await body(r)).toEqual(data)
    expect(slept).toEqual([MEDIA_OFFLINE_RETRY_MS, MEDIA_OFFLINE_RETRY_MS])
  })
})
