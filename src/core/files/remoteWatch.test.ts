// The waiting watch (server file operations design, `files-watch`): it answers at once with what already differs from
// what the caller knows, else waits until a watched folder or file changes, or until its wait runs out.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listFiles, revisionAt, type Refused } from './remoteFiles'
import { createWatchService, WATCH_MAX_WAIT_MS, WATCH_SETTLE_MS, type DirWatcher, type WatchAnswer } from './remoteWatch'

let bases: string[] = []
afterEach(async () => {
  for (const b of bases) await fs.rm(b, { recursive: true, force: true })
  bases = []
})

const mk = async (): Promise<string> => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-watch-'))
  bases.push(base)
  const root = path.join(base, 'root')
  await fs.mkdir(root)
  return root
}

const person = { credentials: true }
const codeOf = (r: object): string | null => ('refused' in r ? (r as Refused).refused.code : null)
const stampOf = async (root: string, dir: string): Promise<string> => {
  const r = await listFiles(root, dir, person)
  if ('refused' in r) throw new Error('refused')
  return r.stamp
}
/** Waits, in real time, until `cond` holds: the service reads the disk before it watches. */
const until = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (cond()) return
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('the condition never held')
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Timers the test fires by hand, and watchers whose events it sends. */
function fakes(o: { failOn?: string } = {}) {
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = []
  const watched: Array<{ dir: string; onEvent: () => void; closed: boolean }> = []
  const setTimer = (fn: () => void, ms: number): (() => void) => {
    const t = { fn, ms, live: true }
    timers.push(t)
    return () => void (t.live = false)
  }
  const watchDir: DirWatcher = (dir, onEvent) => {
    if (o.failOn && dir.endsWith(o.failOn)) throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    const w = { dir, onEvent, closed: false }
    watched.push(w)
    return { close: () => void (w.closed = true) }
  }
  const fire = (ms: number): void => {
    for (const t of timers.filter((x) => x.live && x.ms === ms)) {
      t.live = false
      t.fn()
    }
  }
  return { timers, watched, setTimer, watchDir, fire }
}

describe('createWatchService', () => {
  it('answers at once with a folder whose stamp differs and a file whose revision differs', async () => {
    const root = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), 'a')
    const stamp = await stampOf(root, '')
    const rev = await revisionAt(root, 'a.txt', person)
    await fs.writeFile(path.join(root, 'b.txt'), 'b')
    await fs.writeFile(path.join(root, 'a.txt'), 'changed')
    const f = fakes()
    const svc = createWatchService({ watchDir: f.watchDir, setTimer: f.setTimer })
    const r = await svc.watch(root, { watch: 'w1', dirs: [{ path: '', stamp }], files: [{ path: 'a.txt', revision: rev as string }], wait: 1000 }, person)
    expect(r).toEqual({ dirs: [''], files: ['a.txt'], timedOut: false })
    expect(f.watched).toEqual([])
  })

  it('a missing item sent as null is unchanged', async () => {
    const root = await mk()
    const f = fakes()
    const svc = createWatchService({ watchDir: f.watchDir, setTimer: f.setTimer })
    const p = svc.watch(root, { watch: 'w1', dirs: [{ path: 'gone', stamp: null }], files: [{ path: 'gone.txt', revision: null }], wait: 1000 }, person)
    await until(() => f.timers.length > 0)
    f.fire(1000)
    expect(await p).toEqual({ dirs: [], files: [], timedOut: true })
  })

  it('waits, then answers with the folder an event changed after the settle', async () => {
    const root = await mk()
    await fs.mkdir(path.join(root, 'src'))
    // An hour old: made and written into within one tick of the file system's clock, its time would not move
    const old = Date.now() / 1000 - 3600
    await fs.utimes(path.join(root, 'src'), old, old)
    const f = fakes()
    const svc = createWatchService({ watchDir: f.watchDir, setTimer: f.setTimer })
    const p = svc.watch(root, { watch: 'w1', dirs: [{ path: '', stamp: await stampOf(root, '') }, { path: 'src', stamp: await stampOf(root, 'src') }], files: [], wait: 1000 }, person)
    await until(() => f.watched.length === 2)
    await fs.writeFile(path.join(root, 'src', 'new.ts'), 'x')
    f.watched.find((w) => w.dir.endsWith('src'))!.onEvent()
    await until(() => f.timers.some((t) => t.live && t.ms === WATCH_SETTLE_MS))
    f.fire(WATCH_SETTLE_MS)
    // The top changed too: it lists src, whose change time moved with the new file
    const r = (await p) as WatchAnswer
    expect(r.timedOut).toBe(false)
    expect(r.dirs.sort()).toEqual(['', 'src'])
    expect(r.files).toEqual([])
  })

  it('keeps waiting after a spurious event', async () => {
    const root = await mk()
    const f = fakes()
    const svc = createWatchService({ watchDir: f.watchDir, setTimer: f.setTimer })
    let answered: WatchAnswer | Refused | null = null
    const p = svc.watch(root, { watch: 'w1', dirs: [{ path: '', stamp: await stampOf(root, '') }], files: [], wait: 1000 }, person)
    void p.then((r) => (answered = r))
    await until(() => f.watched.length === 1)
    f.watched[0].onEvent()
    await until(() => f.timers.some((t) => t.live && t.ms === WATCH_SETTLE_MS))
    f.fire(WATCH_SETTLE_MS)
    await sleep(200)
    expect(answered).toBeNull()
    f.fire(1000)
    expect(await p).toEqual({ dirs: [], files: [], timedOut: true })
  })

  it('answers timedOut at wait, capped at 25 000 ms', async () => {
    const root = await mk()
    const f = fakes()
    const svc = createWatchService({ watchDir: f.watchDir, setTimer: f.setTimer })
    const p = svc.watch(root, { watch: 'w1', dirs: [{ path: '', stamp: await stampOf(root, '') }], files: [], wait: 60_000 }, person)
    await until(() => f.timers.length > 0)
    expect(f.timers.map((t) => t.ms)).toContain(WATCH_MAX_WAIT_MS)
    f.fire(WATCH_MAX_WAIT_MS)
    expect((await p) as WatchAnswer).toEqual({ dirs: [], files: [], timedOut: true })
  })

  it('refuses over 256 dirs or 64 files with 400 TOO_MANY', async () => {
    const root = await mk()
    const svc = createWatchService(fakes())
    const dirs = Array.from({ length: 257 }, (_, i) => ({ path: `d${i}`, stamp: null }))
    const files = Array.from({ length: 65 }, (_, i) => ({ path: `f${i}`, revision: null }))
    expect(codeOf(await svc.watch(root, { watch: 'w', dirs, files: [], wait: 10 }, person))).toBe('TOO_MANY')
    expect(codeOf(await svc.watch(root, { watch: 'w', dirs: [], files, wait: 10 }, person))).toBe('TOO_MANY')
  })

  it('answers 503 BUSY past 16 waiting calls', async () => {
    const root = await mk()
    const f = fakes()
    const svc = createWatchService({ watchDir: f.watchDir, setTimer: f.setTimer })
    const stamp = await stampOf(root, '')
    const waiting = Array.from({ length: 16 }, (_, i) => svc.watch(root, { watch: `w${i}`, dirs: [{ path: '', stamp }], files: [], wait: 1000 }, person))
    await until(() => svc.waiting() === 16)
    expect(codeOf(await svc.watch(root, { watch: 'w99', dirs: [{ path: '', stamp }], files: [], wait: 1000 }, person))).toBe('BUSY')
    f.fire(1000)
    await Promise.all(waiting)
    expect(svc.waiting()).toBe(0)
  })

  it('a new call with the same watch id ends the older one with timedOut', async () => {
    const root = await mk()
    const f = fakes()
    const svc = createWatchService({ watchDir: f.watchDir, setTimer: f.setTimer })
    const stamp = await stampOf(root, '')
    const first = svc.watch(root, { watch: 'same', dirs: [{ path: '', stamp }], files: [], wait: 1000 }, person)
    await until(() => svc.waiting() === 1)
    const second = svc.watch(root, { watch: 'same', dirs: [{ path: '', stamp }], files: [], wait: 2000 }, person)
    expect(await first).toEqual({ dirs: [], files: [], timedOut: true })
    await until(() => svc.waiting() === 1)
    f.fire(2000)
    await second
  })

  it('answers 503 WATCH_FAILED when the watcher throws ENOSPC, and closes the ones it opened', async () => {
    const root = await mk()
    await fs.mkdir(path.join(root, 'zz'))
    const f = fakes({ failOn: 'zz' })
    const svc = createWatchService({ watchDir: f.watchDir, setTimer: f.setTimer })
    const r = await svc.watch(root, { watch: 'w', dirs: [{ path: '', stamp: await stampOf(root, '') }, { path: 'zz', stamp: await stampOf(root, 'zz') }], files: [], wait: 1000 }, person)
    expect(codeOf(r)).toBe('WATCH_FAILED')
    expect(f.watched.every((w) => w.closed)).toBe(true)
    expect(svc.waiting()).toBe(0)
  })

  it('closes every watcher when it answers', async () => {
    const root = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), 'a')
    const f = fakes()
    const svc = createWatchService({ watchDir: f.watchDir, setTimer: f.setTimer })
    const p = svc.watch(root, { watch: 'w', dirs: [{ path: '', stamp: await stampOf(root, '') }], files: [{ path: 'a.txt', revision: (await revisionAt(root, 'a.txt', person)) as string }], wait: 1000 }, person)
    await until(() => f.watched.length > 0)
    await sleep(20)
    expect(f.watched.length).toBe(1) // the top, once, for the folder and for the file in it
    f.fire(1000)
    await p
    expect(f.watched.every((w) => w.closed)).toBe(true)
  })

  it('answers within 2 s when a file is created in a watched folder', async () => {
    const root = await mk()
    const svc = createWatchService()
    const started = Date.now()
    const p = svc.watch(root, { watch: 'real', dirs: [{ path: '', stamp: await stampOf(root, '') }], files: [], wait: 5000 }, person)
    await new Promise((r) => setTimeout(r, 100))
    await fs.writeFile(path.join(root, 'made.txt'), 'x')
    expect(await p).toEqual({ dirs: [''], files: [], timedOut: false })
    expect(Date.now() - started).toBeLessThan(2000)
  })
})
