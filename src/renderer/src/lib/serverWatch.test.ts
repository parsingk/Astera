// Server file operations design: the app keeps one waiting watch per server project, so a change made on the server
// shows within a second or two, and falls back to its 10 s reads whenever the watch cannot run.
import { describe, expect, it, vi } from 'vitest'
import type { ServerAnswer, WatchAsk, WatchHeard } from './serverSource'
import type { ServerBuffer } from './serverFile'
import {
  createWatchLoop,
  emitWatch,
  setWatchActive,
  setWatchedDirs,
  subscribeWatch,
  watchActive,
  watchedDirsOf,
  watchFiles,
  watchesTab,
  WATCH_BACKOFF_MS,
  WATCH_ROUND_MS,
  WATCH_WAIT_MS
} from './serverWatch'

type Answer = ServerAnswer<WatchHeard>
const heard = (dirs: string[], files: string[] = [], timedOut = false): Answer => ({ ok: true, value: { dirs, files, timedOut } })
const failure = (code: string, offline = false): Answer => ({ ok: false, failure: { status: offline ? 503 : 409, code, message: code, offline } })
const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0))
}

/** A loop on a fake clock: each answer is taken in order; past the last, the call never answers. `at` moves the clock
 *  when an answer lands (a timed-out wait). */
function harness(answers: Array<Answer | { answer: Answer; at: number } | (() => Promise<Answer>)>, o: { link?: () => boolean; paused?: () => boolean } = {}) {
  let clock = 0
  const slept: number[] = []
  const sent: Array<{ ask: WatchAsk; at: number }> = []
  const changed: Array<{ dirs: string[]; files: string[] }> = []
  const active: boolean[] = []
  const queue = [...answers]
  const loop = createWatchLoop({
    id: 'w-1',
    watch: async (ask) => {
      sent.push({ ask, at: clock })
      const next = queue.shift()
      if (next === undefined) return new Promise<Answer>(() => {})
      if (typeof next === 'function') return next()
      if ('at' in next) {
        clock = next.at
        return next.answer
      }
      return next
    },
    targets: () => ({ dirs: [{ path: '', stamp: 's0' }], files: [{ path: 'a.ts', revision: 'r1' }] }),
    onChanged: (c) => void changed.push(c),
    linkUp: o.link ?? (() => true),
    ...(o.paused ? { paused: o.paused } : {}),
    onActive: (a) => void active.push(a),
    // Each sleep yields a turn, as a real timer does: a loop waiting for its link does not hold the test's turns
    sleep: async (ms) => {
      slept.push(ms)
      clock += ms
      await new Promise((r) => setTimeout(r, 0))
    },
    now: () => clock
  })
  return { loop, slept, sent, changed, active }
}

describe('createWatchLoop', () => {
  it('sends the targets with wait 25 000 and the loop id, and sends again after an answer', async () => {
    const h = harness([{ answer: heard([], [], true), at: WATCH_WAIT_MS }])
    await flush()
    expect(h.sent.map((x) => x.ask)).toEqual([
      { watch: 'w-1', dirs: [{ path: '', stamp: 's0' }], files: [{ path: 'a.ts', revision: 'r1' }], wait: WATCH_WAIT_MS },
      { watch: 'w-1', dirs: [{ path: '', stamp: 's0' }], files: [{ path: 'a.ts', revision: 'r1' }], wait: WATCH_WAIT_MS }
    ])
    h.loop.stop()
  })

  it('rounds start at least 1500 ms apart', async () => {
    const h = harness([heard(['']), heard(['']), { answer: heard([], [], true), at: 40_000 }])
    await flush()
    expect(h.sent.map((x) => x.at)).toEqual([0, WATCH_ROUND_MS, 2 * WATCH_ROUND_MS, 40_000])
    h.loop.stop()
  })

  it('a non-empty answer calls onChanged with its dirs and files; a timedOut one does not', async () => {
    const h = harness([heard(['src'], ['a.ts']), { answer: heard([], [], true), at: 30_000 }])
    await flush()
    expect(h.changed).toEqual([{ dirs: ['src'], files: ['a.ts'] }])
    h.loop.stop()
  })

  it('an offline failure waits for the link, any other backs off 10 000 ms, and onActive(false) meanwhile', async () => {
    let up = true
    const h = harness(
      [
        async () => {
          up = false
          return failure('RUNTIME_OFFLINE', true)
        },
        failure('FILE_FAILED')
      ],
      { link: () => up }
    )
    await flush()
    expect(h.sent).toHaveLength(1)
    expect(h.active).toEqual([true, false])
    const waited = h.slept.length
    expect(waited).toBeGreaterThan(0)
    up = true
    await flush()
    expect(h.sent).toHaveLength(3)
    expect(h.slept).toContain(WATCH_BACKOFF_MS)
    expect(h.active).toEqual([true, false, true, false, true])
    h.loop.stop()
  })

  it('BUSY or WATCH_FAILED turns to the 10 s reads (onActive(false)) and tries again after the backoff', async () => {
    const h = harness([failure('BUSY'), failure('WATCH_FAILED')])
    await flush()
    expect(h.sent.map((x) => x.at)).toEqual([0, WATCH_BACKOFF_MS, 2 * WATCH_BACKOFF_MS])
    expect(h.active).toEqual([true, false, true, false, true])
    h.loop.stop()
  })

  it('a hidden window sends nothing and says inactive; it sends again once shown (final review I2)', async () => {
    let hidden = true
    const h = harness([{ answer: heard([], [], true), at: 30_000 }], { paused: () => hidden })
    await flush()
    expect(h.sent).toHaveLength(0)
    expect(h.active).toEqual([false])
    expect(h.slept.length).toBeGreaterThan(0)
    hidden = false
    await flush()
    expect(h.sent.length).toBeGreaterThanOrEqual(1)
    expect(h.active).toEqual([false, true])
    h.loop.stop()
  })

  it('stop ends the loop after the call in flight', async () => {
    let land: (a: Answer) => void = () => {}
    const h = harness([() => new Promise<Answer>((r) => (land = r))])
    await flush()
    h.loop.stop()
    land(heard(['src']))
    await flush()
    expect(h.sent).toHaveLength(1)
    expect(h.changed).toEqual([])
    expect(h.active[h.active.length - 1]).toBe(false)
  })
})

const buffer = (o: Partial<ServerBuffer> = {}): ServerBuffer => ({
  content: 'x',
  savedContent: 'x',
  eol: '\n',
  revision: 'r1',
  lock: null,
  loading: false,
  error: null,
  changedOnServer: false,
  ...o
})

describe('watchFiles', () => {
  it('sends null for a tab known missing', () => {
    const tabs = [
      { id: 'a', rel: 'a.ts', outside: false },
      { id: 'b', rel: 'b.ts', outside: false },
      { id: 'c', rel: 'c.ts', outside: false },
      { id: 'd', rel: 'd.ts', outside: false },
      { id: 'e', rel: 'out.ts', outside: true }
    ]
    const buffers = {
      a: buffer(),
      b: buffer({ changedOnServer: true, serverRevision: null }),
      c: buffer({ changedOnServer: true, serverRevision: 'r9' }),
      d: buffer({ loading: true, revision: null }),
      e: buffer()
    }
    expect(watchFiles(tabs, buffers)).toEqual([
      { path: 'a.ts', revision: 'r1' },
      { path: 'b.ts', revision: null },
      { path: 'c.ts', revision: 'r9' }
    ])
  })
})

describe('watchesTab', () => {
  it('a large or binary tab is left to the 10 s reads (final review I2)', () => {
    // A growing log over 1 MiB changes its revision on every write: watching it would read its head every 1.5 s
    expect(watchesTab(buffer({ lock: 'large' }))).toBe(false)
    expect(watchesTab(buffer({ lock: 'binary' }))).toBe(false)
    expect(watchesTab(buffer())).toBe(true)
    const tabs = [
      { id: 'a', rel: 'a.ts', outside: false },
      { id: 'big', rel: 'logs/app.log', outside: false },
      { id: 'bin', rel: 'img.bin', outside: false }
    ]
    expect(watchFiles(tabs, { a: buffer(), big: buffer({ lock: 'large' }), bin: buffer({ lock: 'binary' }) })).toEqual([{ path: 'a.ts', revision: 'r1' }])
  })
})

describe('the watch registry', () => {
  it('keeps each project its folders, whether its watch runs, and who hears its changed folders', () => {
    setWatchedDirs('k1', [{ path: '', stamp: 's' }])
    expect(watchedDirsOf('k1')).toEqual([{ path: '', stamp: 's' }])
    expect(watchedDirsOf('k2')).toEqual([])
    expect(watchActive('k1')).toBe(false)
    setWatchActive('k1', true)
    expect(watchActive('k1')).toBe(true)
    const fn = vi.fn()
    const off = subscribeWatch('k1', fn)
    emitWatch('k1', ['src'])
    emitWatch('k2', ['other'])
    off()
    emitWatch('k1', ['again'])
    expect(fn.mock.calls).toEqual([[['src']]])
    setWatchActive('k1', false)
  })
})
