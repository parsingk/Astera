// Remote render and outputs design §7.2: where the media viewer gets a file from, this computer or a paired Runtime
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mediaUrl, remoteMediaUrl, taskMediaUrl } from '../../../core/files/media'
import { localMediaSource, probeDropped, probeDue, probeFactsOf, remoteLookOf, remoteMediaSource, taskMediaSource } from './mediaSource'
import { noteServerAnswer, serverLinkOf } from './serverLinks'

afterEach(() => vi.unstubAllGlobals())

describe('remoteLookOf', () => {
  it('reads identity, size and the time when the Host gives it', () => {
    expect(remoteLookOf({ status: 200, body: { identity: '8:1', size: 9, mtimeMs: 5, offset: 0, base64: '', sha256: 'x' } })).toEqual({ identity: '8:1', size: 9, mtimeMs: 5 })
    // a Host from before the time was sent: identity and size still tell one file from another
    expect(remoteLookOf({ status: 200, body: { identity: '8:1', size: 9 } })).toEqual({ identity: '8:1', size: 9, mtimeMs: 0 })
  })
  it('a Runtime that could not be asked is not a missing file', () => {
    for (const r of [
      { status: 503, body: { code: 'RUNTIME_OFFLINE' } },
      { status: 504, body: { code: 'REMOTE_TIMEOUT' } },
      { status: 503, body: {} },
      { status: 504, body: null },
      'failed' as const
    ])
      expect(remoteLookOf(r), JSON.stringify(r)).toBe('unknown')
  })
  it('a refusal or a malformed answer is a missing file', () => {
    for (const r of [
      { status: 404, body: { code: 'NOT_FOUND' } },
      { status: 400, body: { code: 'NOT_A_FILE' } },
      { status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } },
      { status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } },
      { status: 200, body: {} },
      { status: 200, body: { identity: 8, size: 9 } },
      { status: 200, body: { identity: '8:1', size: '9' } },
      { status: 200, body: null }
    ])
      expect(remoteLookOf(r), JSON.stringify(r)).toBeNull()
  })
})

describe('remoteMediaSource', () => {
  const t = { runtimeId: 'rt-media', projectId: 'p1', path: 'out/a.mp4' }
  it('looks with a zero-length piece and builds the remote address', async () => {
    const call = vi.fn(async () => ({ status: 200, body: { identity: '8:1', size: 9, mtimeMs: 5 } }))
    const s = remoteMediaSource(t, call)
    expect(await s.stat()).toEqual({ identity: '8:1', size: 9, mtimeMs: 5 })
    expect(call).toHaveBeenCalledWith('rt-media', 'files-chunk', { root: 'p1', path: 'out/a.mp4', offset: 0, length: 0 })
    expect(s.url('v', 0)).toBe(remoteMediaUrl(t, 'v'))
    expect(s.url('v', 2)).toBe(remoteMediaUrl(t, 'v', 2))
    expect([s.path, s.title, s.folder, s.key]).toEqual(['out/a.mp4', 'a.mp4', 'out', 'rt-media:p1:out/a.mp4'])
  })
  it('a file at the project root has an empty folder', () => {
    const s = remoteMediaSource({ ...t, path: 'a.mp4' }, vi.fn())
    expect([s.title, s.folder]).toEqual(['a.mp4', ''])
  })
  it('a call that fails is a look that could not be made, never a rejection', async () => {
    const s = remoteMediaSource(
      t,
      vi.fn(async () => {
        throw new Error('ipc')
      })
    )
    await expect(s.stat()).resolves.toBe('unknown')
  })
  // The viewer's looks are answers from the Runtime like any other: they say when its link drops and when it is back
  it('tells the link store what each look found', async () => {
    noteServerAnswer('rt-media', false)
    let answer: { status: number; body: unknown } = { status: 503, body: { code: 'RUNTIME_OFFLINE' } }
    const s = remoteMediaSource(
      t,
      vi.fn(async () => answer)
    )
    await s.stat()
    expect(serverLinkOf('rt-media').down).toBe(true)
    // a refusal is the Runtime answering
    answer = { status: 404, body: { code: 'NOT_FOUND' } }
    await s.stat()
    expect(serverLinkOf('rt-media').down).toBe(false)
  })
})

// Remote status design §7.8
describe('remoteMediaSource and a disconnected Runtime', () => {
  it('a look refused for a disconnect could not be made, and marks the link disconnected, never up', async () => {
    const cut = { status: 503, body: { error: 'x', code: 'RUNTIME_DISCONNECTED' } }
    expect(remoteLookOf(cut)).toBe('unknown')
    expect(probeDropped(cut)).toBe(true)
    const s = remoteMediaSource({ runtimeId: 'rt-media-cut', projectId: 'p1', path: 'out/a.mp4' }, vi.fn(async () => cut))
    await expect(s.stat()).resolves.toBe('unknown')
    expect(serverLinkOf('rt-media-cut')).toMatchObject({ down: true, disconnected: true })
  })
})

describe('localMediaSource', () => {
  it('keeps the address and the names a file of this computer has today', () => {
    const s = localMediaSource('C:\\clips\\out\\a.mp4')
    expect(s.url('5-9', 0)).toBe(mediaUrl('C:\\clips\\out\\a.mp4', '5-9'))
    expect(s.url('5-9', 3)).toBe(mediaUrl('C:\\clips\\out\\a.mp4', '5-9'))
    expect([s.path, s.title, s.folder, s.key]).toEqual(['C:\\clips\\out\\a.mp4', 'a.mp4', 'C:\\clips\\out', 'C:\\clips\\out\\a.mp4'])
  })
  it('asks main for the stat, and a failed ask is a missing file', async () => {
    const stat = vi.fn(async () => ({ mtimeMs: 5, size: 9 }))
    vi.stubGlobal('window', { api: { media: { stat } } })
    expect(await localMediaSource('/clips/a.mp4').stat()).toEqual({ mtimeMs: 5, size: 9 })
    expect(stat).toHaveBeenCalledWith('/clips/a.mp4')
    stat.mockRejectedValueOnce(new Error('x'))
    expect(await localMediaSource('/clips/a.mp4').stat()).toBeNull()
    stat.mockResolvedValueOnce(null as never)
    expect(await localMediaSource('/clips/a.mp4').stat()).toBeNull()
  })
})

describe('probeFactsOf', () => {
  it('reads the facts a media-probe answer carries, and nothing it does not know', () => {
    const body = { durationMs: 42_000, width: 1920, height: 1080, videoCodec: 'h264', audioCodec: 'aac', fps: 30, extra: 'x' }
    expect(probeFactsOf({ status: 200, body })).toEqual({ durationMs: 42_000, width: 1920, height: 1080, videoCodec: 'h264', audioCodec: 'aac', fps: 30 })
  })
  it('leaves out a field of the wrong kind', () => {
    expect(probeFactsOf({ status: 200, body: { durationMs: '42', width: -1, height: 1080, videoCodec: 7, fps: Number.NaN } })).toEqual({ height: 1080 })
  })
  it('is null for no ffprobe, a failed probe, an older Host and a call that failed', () => {
    for (const r of [
      { status: 404, body: { code: 'NO_FFPROBE' } },
      { status: 422, body: { code: 'PROBE_FAILED' } },
      { status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } },
      { status: 200, body: null },
      { status: 200, body: 'x' },
      'failed' as const
    ])
      expect(probeFactsOf(r), JSON.stringify(r)).toBeNull()
  })
})

// Final review Minor 5: the facts were asked for only when a version loaded, so a Runtime whose hello came after the
// tab (a restored tab, a reconnect) and a call the link dropped left the bar without a codec for good
describe('probeDue', () => {
  const up = { version: 1, canProbe: true, linkDown: false }
  it('asks of a loaded version nobody asked about', () => expect(probeDue(null, up)).toBe(true))
  it('asks nothing before a version is loaded, of a Runtime without the command, or while the link is down', () => {
    expect(probeDue(null, { ...up, version: 0 })).toBe(false)
    expect(probeDue(null, { ...up, canProbe: false })).toBe(false)
    expect(probeDue(null, { ...up, linkDown: true })).toBe(false)
  })
  it('asks once per version, in flight or answered', () => {
    expect(probeDue({ version: 1, state: 'asking' }, up)).toBe(false)
    expect(probeDue({ version: 1, state: 'answered' }, up)).toBe(false)
    expect(probeDue({ version: 1, state: 'answered' }, { ...up, version: 2 })).toBe(true)
  })
  it('asks again after a call the link dropped, once the link is up', () => {
    expect(probeDue({ version: 1, state: 'failed' }, { ...up, linkDown: true })).toBe(false)
    expect(probeDue({ version: 1, state: 'failed' }, up)).toBe(true)
  })
})
describe('probeDropped', () => {
  it('is a call that failed, or an answer that says the Runtime could not be reached', () => {
    expect(probeDropped('failed')).toBe(true)
    expect(probeDropped({ status: 503, body: { code: 'RUNTIME_OFFLINE' } })).toBe(true)
    expect(probeDropped({ status: 504, body: { code: 'REMOTE_TIMEOUT' } })).toBe(true)
    expect(probeDropped({ status: 503, body: null })).toBe(true)
  })
  it('is not an answer the Runtime gave about the file or about its ffprobe', () => {
    for (const r of [
      { status: 200, body: { width: 2 } },
      { status: 404, body: { code: 'NO_FFPROBE' } },
      { status: 422, body: { code: 'PROBE_FAILED' } },
      { status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } },
      { status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } }
    ])
      expect(probeDropped(r), JSON.stringify(r)).toBe(false)
  })
})

describe('taskMediaSource', () => {
  const t = { runtimeId: 'local', computer: 'rt-1', taskId: 'task_1', file: 'out/intro.mp4' }
  it('is the file by its name, in its folder, at the address of its Task', () => {
    const s = taskMediaSource(t, async () => ({ status: 404, body: null }))
    expect([s.path, s.title, s.folder]).toEqual(['out/intro.mp4', 'intro.mp4', 'out'])
    expect(s.url('v', 1)).toBe(taskMediaUrl(t, 'v', 1))
    expect(s.key).not.toBe(taskMediaSource({ ...t, taskId: 'task_2' }).key)
  })
  it('looks with an empty piece: the file, gone, or not to be asked now', async () => {
    const asked: unknown[] = []
    const look = (r: { status: number; body: unknown } | Error) =>
      taskMediaSource(t, async (runtimeId, args) => {
        asked.push([runtimeId, args])
        if (r instanceof Error) throw r
        return r
      }).stat()
    expect(await look({ status: 200, body: { identity: '8:1', size: 5, mtimeMs: 9 } })).toEqual({ identity: '8:1', size: 5, mtimeMs: 9 })
    expect(asked[0]).toEqual(['local', { id: 'task_1', file: 'out/intro.mp4', offset: 0, length: 0 }])
    expect(await look({ status: 404, body: { code: 'FILE_NOT_FOUND' } })).toBeNull()
    expect(await look({ status: 503, body: { code: 'RUNTIME_OFFLINE', on: 'build-box' } })).toBe('unknown')
    expect(await look({ status: 409, body: { code: 'HOST_NOT_RUNNING' } })).toBe('unknown')
    expect(await look(new Error('ipc'))).toBe('unknown')
  })
})
