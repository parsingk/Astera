import { describe, it, expect } from 'vitest'
import {
  lookStep,
  mediaHostOf,
  mediaKindOf,
  mediaMime,
  mediaUrl,
  mediaVersion,
  outageStep,
  pathOfMediaUrl,
  reloadStep,
  remoteMediaUrl,
  remoteOfMediaUrl,
  taskMediaUrl,
  taskOfMediaUrl,
  resumeAt,
  type ReloadState
} from './media'

describe('mediaKindOf', () => {
  it('names the video extensions the viewer plays', () => {
    for (const p of ['a.mp4', 'b.mov', 'c.webm', 'd.m4v']) expect(mediaKindOf(p), p).toBe('video')
  })

  it('names the image extensions the viewer shows', () => {
    for (const p of ['a.png', 'b.jpg', 'c.jpeg', 'd.webp', 'e.gif']) expect(mediaKindOf(p), p).toBe('image')
    // The explorer opens these in the viewer too (final review of the explorer opening media, minor 6): the preview
    // already shows avif inline, and a favicon or a bitmap is an image a person double-clicks.
    for (const p of ['f.avif', 'g.bmp', 'h.ico']) expect(mediaKindOf(p), p).toBe('image')
  })

  it('is case-insensitive, and reads the extension off a full Windows or POSIX path', () => {
    expect(mediaKindOf('D:\\clips\\G1.MP4')).toBe('video')
    expect(mediaKindOf('/tmp/shots/Tile.PnG')).toBe('image')
  })

  it('is null for anything else: other extensions, no extension, a dot folder, prototype names', () => {
    for (const p of ['a.ts', 'a.svg', 'a.avi', 'README', 'D:\\x.mp4\\file', '/a/.mp4', 'a.constructor', 'a.__proto__']) {
      expect(mediaKindOf(p), p).toBeNull()
    }
  })
})

describe('mediaMime', () => {
  it('maps each media extension to its MIME type, and nothing else', () => {
    expect(mediaMime('x.mp4')).toBe('video/mp4')
    expect(mediaMime('x.MOV')).toBe('video/quicktime')
    expect(mediaMime('x.webm')).toBe('video/webm')
    expect(mediaMime('x.m4v')).toBe('video/x-m4v')
    expect(mediaMime('x.jpg')).toBe('image/jpeg')
    expect(mediaMime('x.gif')).toBe('image/gif')
    expect(mediaMime('x.txt')).toBeUndefined()
  })
})

describe('mediaUrl / pathOfMediaUrl', () => {
  it('round-trips a Windows path with spaces, Hangul and a drive colon', () => {
    const p = 'D:\\ANIPEN\\짧은 영상\\clips\\g1 v2.mp4'
    const url = mediaUrl(p, 1700000000000)
    expect(url.startsWith('astera-media://file/')).toBe(true)
    expect(pathOfMediaUrl(url)).toBe(p)
  })

  it('round-trips a POSIX path', () => {
    expect(pathOfMediaUrl(mediaUrl('/home/a/b c.png'))).toBe('/home/a/b c.png')
  })

  it('carries the version as a query, so a regenerated file is a new URL', () => {
    expect(mediaUrl('/a.png', 1)).not.toBe(mediaUrl('/a.png', 2))
  })

  it('is null for another scheme, another host, or a malformed escape', () => {
    expect(pathOfMediaUrl('file:///a.png')).toBeNull()
    expect(pathOfMediaUrl('astera-media://other/%2Fa.png')).toBeNull()
    expect(pathOfMediaUrl('astera-media://file/%E0%A4%A')).toBeNull()
    expect(pathOfMediaUrl('astera-media://file/')).toBeNull()
  })
})

describe('mediaVersion', () => {
  it('differs when only the size differs, so the URL changes with either', () => {
    expect(mediaVersion({ mtimeMs: 5.7, size: 1 })).not.toBe(mediaVersion({ mtimeMs: 5.7, size: 2 }))
    expect(mediaUrl('/a.mp4', mediaVersion({ mtimeMs: 5, size: 1 }))).not.toBe(mediaUrl('/a.mp4', mediaVersion({ mtimeMs: 6, size: 1 })))
  })
})

describe('resumeAt', () => {
  it('keeps the play position when the new file is still that long', () => {
    expect(resumeAt(12.5, 30)).toBe(12.5)
  })

  it('starts at 0 when the new file is shorter than where playback was', () => {
    expect(resumeAt(12.5, 10)).toBe(0)
    expect(resumeAt(10, 10)).toBe(0)
  })

  it('starts at 0 when either number is not usable', () => {
    expect(resumeAt(Number.NaN, 30)).toBe(0)
    expect(resumeAt(5, Number.NaN)).toBe(0)
    expect(resumeAt(5, Number.POSITIVE_INFINITY)).toBe(5) // a live-like stream with no known end still covers it
  })
})

// A generator that rewrites a clip in place (ffmpeg -y truncates, then writes for seconds) shows a
// different, half-written stat on every poll until it is done. Reloading on each of those flashed
// "cannot open" or a short clip, and the position was lost to the half-written duration. A change is
// therefore loaded only once two checks in a row see the same new stat. Replies are also tagged:
// checks run concurrently (poll, focus, a second click) and an older reply must not win.
describe('reloadStep', () => {
  const st = (mtimeMs: number, size: number): { mtimeMs: number; size: number } => ({ mtimeMs, size })
  const start: ReloadState = { loaded: undefined, pending: undefined, lastSeq: 0 }

  it('the first stat loads at once — there is nothing on screen to keep', () => {
    const r = reloadStep(start, 1, st(1, 10))
    expect(r.action).toBe('reload')
    expect(r.state.loaded).toEqual(st(1, 10))
  })

  it('a size-only change counts, the same as an mtime change', () => {
    let s = reloadStep(start, 1, st(1, 10)).state
    s = reloadStep(s, 2, st(1, 11)).state
    expect(reloadStep(s, 3, st(1, 11)).action).toBe('reload')
  })

  it('the same stat as loaded does nothing', () => {
    const s1 = reloadStep(start, 1, st(1, 10)).state
    expect(reloadStep(s1, 2, st(1, 10)).action).toBe('none')
  })

  it('a file being rewritten reloads once, when two checks agree on the new stat', () => {
    let s = reloadStep(start, 1, st(1, 1000)).state
    const steps: string[] = []
    for (const [seq, next] of [
      [2, st(2, 0)], // truncated
      [3, st(3, 400)], // half written
      [4, st(4, 900)], // still going
      [5, st(5, 1200)], // done
      [6, st(5, 1200)] // and still the same: stable
    ] as const) {
      const r = reloadStep(s, seq, next)
      steps.push(r.action)
      s = r.state
    }
    expect(steps).toEqual(['none', 'none', 'none', 'none', 'reload'])
    expect(s.loaded).toEqual(st(5, 1200))
    expect(s.pending).toBeUndefined()
  })

  it('a change that goes back to what is loaded is no change', () => {
    let s = reloadStep(start, 1, st(1, 10)).state
    s = reloadStep(s, 2, st(2, 5)).state
    const r = reloadStep(s, 3, st(1, 10))
    expect(r.action).toBe('none')
    expect(r.state.pending).toBeUndefined()
  })

  it('a missing file is "gone" only when two checks agree — a delete-then-rewrite does not flash', () => {
    let s = reloadStep(start, 1, st(1, 10)).state
    let r = reloadStep(s, 2, null)
    expect(r.action).toBe('none')
    s = reloadStep(r.state, 3, st(4, 20)).state // it came back, mid-write
    r = reloadStep(s, 4, st(4, 20))
    expect(r.action).toBe('reload')
    r = reloadStep(r.state, 5, null)
    r = reloadStep(r.state, 6, null)
    expect(r.action).toBe('gone')
    expect(r.state.loaded).toBeNull()
  })

  it('a file missing from the first check is gone at once', () => {
    expect(reloadStep(start, 1, null).action).toBe('gone')
  })

  it('a reply older than the newest applied one is dropped, state untouched', () => {
    const s1 = reloadStep(start, 2, st(2, 20)).state // the newer check answered first
    const r = reloadStep(s1, 1, st(1, 10)) // the older one lands late
    expect(r.action).toBe('none')
    expect(r.state).toBe(s1)
    // and a reply with the same sequence number is not applied twice
    expect(reloadStep(s1, 2, st(3, 30)).state).toBe(s1)
  })
})

// Remote render and outputs design §7.2, §7.3: a remote file's address, and the two rules its viewer adds
describe('remote media address', () => {
  const t = { runtimeId: 'rt-1', projectId: 'p7', path: 'out/런치 #1 100%?.mp4' }
  it('round-trips a path with /, %, #, ?, spaces and non-ASCII', () => {
    expect(remoteOfMediaUrl(remoteMediaUrl(t, 'a:b-3-9'))).toEqual(t)
    expect(remoteOfMediaUrl(remoteMediaUrl(t, 'v', 2))).toEqual(t)
    expect(remoteOfMediaUrl(remoteMediaUrl(t))).toEqual(t)
  })
  it('carries the version and, past zero, the retry number', () => {
    expect(new URL(remoteMediaUrl(t, '8:9-1-2')).searchParams.get('v')).toBe('8:9-1-2')
    expect(new URL(remoteMediaUrl(t, 'v')).searchParams.has('r')).toBe(false)
    expect(new URL(remoteMediaUrl(t, 'v', 0)).searchParams.has('r')).toBe(false)
    expect(new URL(remoteMediaUrl(t, 'v', 3)).searchParams.get('r')).toBe('3')
  })
  it('needs exactly three non-empty segments on the remote host', () => {
    for (const bad of [
      'astera-media://remote/a/b',
      'astera-media://remote/a/b/c/d',
      'astera-media://remote/a//c',
      'astera-media://file/a/b/c',
      'http://remote/a/b/c',
      'astera-media://remote/a/b/%E0%A4%A',
      'nonsense'
    ])
      expect(remoteOfMediaUrl(bad), bad).toBeNull()
  })
  it('a local address is not a remote one, and the other way round', () => {
    expect(remoteOfMediaUrl(mediaUrl('C:\\clips\\a.mp4', 1))).toBeNull()
    expect(pathOfMediaUrl(remoteMediaUrl(t))).toBeNull()
  })
  it('names the host of an address', () => {
    expect(mediaHostOf(mediaUrl('/a.mp4'))).toBe('file')
    expect(mediaHostOf(remoteMediaUrl(t))).toBe('remote')
    expect(mediaHostOf('astera-media://else/x')).toBeNull()
    expect(mediaHostOf('http://remote/a/b/c')).toBeNull()
    expect(mediaHostOf('nonsense')).toBeNull()
  })
})

describe('a stat with an identity', () => {
  it('is a different version when only the identity changed', () => {
    expect(mediaVersion({ identity: '8:1', mtimeMs: 5, size: 9 })).not.toBe(mediaVersion({ identity: '8:2', mtimeMs: 5, size: 9 }))
    expect(mediaVersion({ identity: '8:1', mtimeMs: 5.9, size: 9 })).toBe('8:1-5-9')
    expect(mediaVersion({ mtimeMs: 5.9, size: 9 })).toBe('5-9')
  })
  it('reloadStep treats another identity as a change', () => {
    const a = { identity: '8:1', mtimeMs: 5, size: 9 }
    let s = reloadStep({ loaded: undefined, pending: undefined, lastSeq: 0 }, 1, a).state
    expect(reloadStep(s, 2, { ...a }).action).toBe('none')
    const b = { ...a, identity: '8:2' }
    s = reloadStep(s, 3, b).state
    expect(reloadStep(s, 4, b).action).toBe('reload')
  })
})

describe('lookStep', () => {
  const loaded: ReloadState = { loaded: { mtimeMs: 1, size: 2 }, pending: undefined, lastSeq: 4 }
  it('a look that could not be made changes nothing, however often', () => {
    expect(lookStep(loaded, 5, 'unknown')).toEqual({ state: loaded, action: 'none' })
    expect(lookStep(loaded, 6, 'unknown')).toEqual({ state: loaded, action: 'none' })
  })
  it('a look that could not be made does not end a change waiting for its second look', () => {
    const waiting = reloadStep(loaded, 5, { mtimeMs: 9, size: 9 }).state
    expect(lookStep(waiting, 6, 'unknown').state).toBe(waiting)
    expect(lookStep(waiting, 7, { mtimeMs: 9, size: 9 }).action).toBe('reload')
  })
  it('is reloadStep for a stat or a missing file', () => {
    expect(lookStep(loaded, 5, null)).toEqual(reloadStep(loaded, 5, null))
    expect(lookStep(loaded, 5, { mtimeMs: 1, size: 2 })).toEqual(reloadStep(loaded, 5, { mtimeMs: 1, size: 2 }))
  })
  // Review focus 1: a file rendered again while it plays ends its stream; the changed stat, seen twice, loads the new one
  it('a changed stat seen twice after a stream error reloads', () => {
    const next = { identity: '8:2', mtimeMs: 7, size: 30 }
    const first = lookStep({ loaded: { identity: '8:1', mtimeMs: 1, size: 2 }, pending: undefined, lastSeq: 4 }, 5, next)
    expect(first.action).toBe('none')
    expect(lookStep(first.state, 6, next).action).toBe('reload')
  })
})

describe('outageStep', () => {
  const calm = { down: false, errored: false }
  it('an element error with the link up is shown, and remembered', () =>
    expect(outageStep(calm, 'error')).toEqual({ state: { down: false, errored: true }, retry: false, broken: true, look: false }))
  // A tab that is not in front does not look, so its stream can give up before anything says the link is down: the
  // error is shown, and the link coming back still loads the file again
  it('an error shown before the link was known to be down is retried when the link is back', () => {
    const shown = outageStep(calm, 'error')
    const down = outageStep(shown.state, 'down')
    expect(down).toEqual({ state: { down: true, errored: true }, retry: false, broken: false, look: false })
    expect(outageStep(down.state, 'up')).toEqual({ state: calm, retry: true, broken: false, look: true })
  })
  it('a load forgets an error, so a sound element is not loaded again when the link comes back', () => {
    const loaded = outageStep({ down: false, errored: true }, 'loaded')
    expect(loaded).toEqual({ state: calm, retry: false, broken: false, look: false })
    expect(outageStep(outageStep(loaded.state, 'down').state, 'up').retry).toBe(false)
    // and it says nothing of the link
    expect(outageStep({ down: true, errored: true }, 'loaded').state).toEqual({ down: true, errored: false })
  })
  it('the link said to be up when it was never down asks for nothing', () =>
    expect(outageStep({ down: false, errored: true }, 'up')).toEqual({ state: { down: false, errored: true }, retry: false, broken: false, look: false }))
  it('an element error with the link down is kept and not shown', () =>
    expect(outageStep({ down: true, errored: false }, 'error')).toEqual({ state: { down: true, errored: true }, retry: false, broken: false, look: false }))
  it('the link going down is noted and shows nothing', () =>
    expect(outageStep(calm, 'down')).toEqual({ state: { down: true, errored: false }, retry: false, broken: false, look: false }))
  it('the link back after an error asks for one retry', () =>
    expect(outageStep({ down: true, errored: true }, 'up')).toEqual({ state: calm, retry: true, broken: false, look: true }))
  it('the link back with a sound element asks for none', () =>
    expect(outageStep({ down: true, errored: false }, 'up')).toEqual({ state: calm, retry: false, broken: false, look: true }))
  // Final review Minor 6: the link is said to be up when the viewer mounts, and the mount looks at the file itself
  it('only the link coming back after being down asks for a look', () => {
    expect(outageStep(calm, 'up').look).toBe(false)
    expect(outageStep({ down: true, errored: false }, 'up').look).toBe(true)
    for (const ev of ['down', 'error', 'loaded', 'reopen'] as const) expect(outageStep({ down: true, errored: true }, ev).look, ev).toBe(false)
  })
  // Final review Minor 1: a file opened again while its element shows that it gave up is loaded again, the same
  // version: nothing else would, since the file did not change
  it('a second open of an element that gave up with the link up asks for one retry', () =>
    expect(outageStep({ down: false, errored: true }, 'reopen')).toEqual({ state: calm, retry: true, broken: false, look: false }))
  it('a second open of a sound element asks for none', () =>
    expect(outageStep(calm, 'reopen')).toEqual({ state: calm, retry: false, broken: false, look: false }))
  it('a second open while the link is down leaves the retry to the link coming back', () => {
    const held = outageStep({ down: true, errored: true }, 'reopen')
    expect(held).toEqual({ state: { down: true, errored: true }, retry: false, broken: false, look: false })
    expect(outageStep(held.state, 'up').retry).toBe(true)
  })
})

describe('a Task’s file by its address', () => {
  const t = { runtimeId: 'local', taskId: 'task_1', file: 'out/a b#1 100%?.mp4' }
  it('names the Run’s computer, the Task and the file, whatever the name holds', () => {
    const url = taskMediaUrl(t, '8:1-5-9', 2)
    expect(url.startsWith('astera-media://task/local/task_1/')).toBe(true)
    expect(taskOfMediaUrl(url)).toEqual(t)
    expect(mediaHostOf(url)).toBe('task')
    expect(taskMediaUrl(t, 'v')).not.toBe(taskMediaUrl(t, 'v', 1))
  })
  it('an address that is no Task’s is refused', () => {
    for (const url of ['astera-media://task/local/task_1', 'astera-media://task/local//a.mp4', 'astera-media://task/local/task_1/a/b.mp4', 'astera-media://task/local/task_1/%E0%A4%A', 'https://task/local/task_1/a.mp4', 'nonsense'])
      expect(taskOfMediaUrl(url), url).toBeNull()
    expect(taskOfMediaUrl(remoteMediaUrl({ runtimeId: 'rt', projectId: 'p', path: 'a.mp4' }))).toBeNull()
    expect(remoteOfMediaUrl(taskMediaUrl(t))).toBeNull()
  })
})
