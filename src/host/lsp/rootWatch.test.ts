// Server language servers (design §5.1): a running root's changes made outside Astera (the server terminal, a Job's
// agent) reach its language servers through a watch of the root that skips the usual heavy folders
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LSP_WATCH_SKIP, createLspRootWatch, watchTree, withWatchNotes } from './rootWatch'

function rig(existing: string[] = [], failAtOnce: string[] = []) {
  const watched = new Map<string, { on: (rel: string) => void; failed: (e: unknown) => void; closed: boolean }>()
  const saved = vi.fn()
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
  const unwatchedChanged = vi.fn()
  const w = createLspRootWatch({
    watch: (root, on, failed) => {
      const h = { on, failed, closed: false }
      watched.set(root, h)
      // Node throws ENOSPC from the first fs.watch, so watchTree fails before it returns
      if (failAtOnce.includes(root)) failed(Object.assign(new Error('no space'), { code: 'ENOSPC' }))
      return { close: () => void (h.closed = true) }
    },
    exists: async (p) => existing.includes(p),
    saved,
    unwatchedChanged,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cancelled: false }
      timers.push(t)
      return { cancel: () => void (t.cancelled = true) }
    }
  })
  const flush = async (): Promise<void> => {
    const t = timers.filter((x) => !x.cancelled).at(-1)
    t?.fn()
    await new Promise((r) => setTimeout(r, 0))
  }
  return { w, watched, saved, timers, flush, unwatchedChanged }
}

describe('createLspRootWatch', () => {
  it('watches each running root and closes one that stops', () => {
    const r = rig()
    r.w.follow(['/p', '/q'])
    expect([...r.watched.keys()]).toEqual(['/p', '/q'])
    r.w.follow(['/q'])
    expect(r.watched.get('/p')?.closed).toBe(true)
    expect(r.watched.get('/q')?.closed).toBe(false)
    r.w.close()
    expect(r.watched.get('/q')?.closed).toBe(true)
  })

  it('skips the listed folders at any depth', async () => {
    expect(LSP_WATCH_SKIP).toEqual(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out'])
    const r = rig(['/p/src/a.ts'])
    r.w.follow(['/p'])
    const on = r.watched.get('/p')!.on
    on('node_modules/x.ts')
    on('a/.git/HEAD')
    on('src/.venv/bin/python')
    on('build/out.js')
    await r.flush()
    expect(r.saved).not.toHaveBeenCalled()
    on('src/a.ts')
    await r.flush()
    expect(r.saved).toHaveBeenCalledWith(['/p/src/a.ts'], [])
  })

  it('coalesces a burst into one saved call, splitting changed and deleted by whether the file is there', async () => {
    const r = rig(['/p/a.py'])
    r.w.follow(['/p'])
    const on = r.watched.get('/p')!.on
    on('a.py')
    on('a.py')
    on('gone.py')
    expect(r.timers.filter((t) => !t.cancelled).map((t) => t.ms)).toEqual([200])
    await r.flush()
    expect(r.saved).toHaveBeenCalledTimes(1)
    expect(r.saved).toHaveBeenCalledWith(['/p/a.py'], ['/p/gone.py'])
  })

  it('a watch that cannot start leaves the root listed as unwatched, and one that stops running drops it', () => {
    const r = rig()
    r.w.follow(['/p'])
    r.watched.get('/p')!.failed(Object.assign(new Error('no space'), { code: 'ENOSPC' }))
    expect([...r.w.unwatched()]).toEqual(['/p'])
    expect(r.unwatchedChanged).toHaveBeenCalledTimes(1)
    expect(r.watched.get('/p')?.closed).toBe(true)
    r.w.follow([])
    expect([...r.w.unwatched()]).toEqual([])
    expect(r.unwatchedChanged).toHaveBeenCalledTimes(2)
  })
})

describe('createLspRootWatch, a watch that fails before it returns', () => {
  it('lists the root as unwatched too, once (final review M2)', () => {
    const r = rig([], ['/p'])
    r.w.follow(['/p', '/q'])
    expect([...r.w.unwatched()]).toEqual(['/p'])
    expect(r.unwatchedChanged).toHaveBeenCalledTimes(1)
    expect(r.watched.get('/p')?.closed).toBe(true)
    expect(r.watched.get('/q')?.closed).toBe(false)
    r.w.follow(['/p', '/q'])
    expect(r.unwatchedChanged).toHaveBeenCalledTimes(1)
  })
})

describe('withWatchNotes', () => {
  it('marks the servers of a root the Host could not watch, once', () => {
    const s = [
      { server: 'python' as const, root: '/p', status: 'running' as const, notes: ['older-typescript' as const] },
      { server: 'typescript' as const, root: '/q', status: 'running' as const }
    ]
    const once = withWatchNotes(s, new Set(['/p']))
    expect(once.map((x) => x.notes)).toEqual([['older-typescript', 'watch-unavailable'], undefined])
    expect(withWatchNotes(once, new Set(['/p']))[0].notes).toEqual(['older-typescript', 'watch-unavailable'])
  })
})

// The real watch: one watch per folder, the skipped ones not entered, a folder made later watched too
describe('watchTree', { timeout: 15_000 }, () => {
  let root = ''
  afterEach(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true })
    root = ''
  })
  const until = async (f: () => boolean, ms = 4000): Promise<void> => {
    const end = Date.now() + ms
    while (!f()) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 50))
    }
  }

  it('hears a file changed below the root, not one inside a skipped folder, and enters a folder made later', async () => {
    root = await fs.mkdtemp(path.join(process.env.TEMP ?? os.tmpdir(), 'astera-lspwatch-'))
    await fs.mkdir(path.join(root, 'src'))
    await fs.mkdir(path.join(root, 'node_modules', 'x'), { recursive: true })
    const heard: string[] = []
    const h = await watchTree(root, LSP_WATCH_SKIP, (rel) => heard.push(rel.split(path.sep).join('/')), () => {})
    try {
      await fs.writeFile(path.join(root, 'node_modules', 'x', 'i.js'), '1')
      await fs.writeFile(path.join(root, 'src', 'a.ts'), '1')
      await until(() => heard.includes('src/a.ts'))
      expect(heard.some((r) => r.startsWith('node_modules/x'))).toBe(false)
      await fs.mkdir(path.join(root, 'lib'))
      await new Promise((r) => setTimeout(r, 300))
      await fs.writeFile(path.join(root, 'lib', 'b.py'), '1')
      await until(() => heard.includes('lib/b.py'))
    } finally {
      h.close()
    }
  })

  it('hears a folder deleted and made again (a branch switched on the server: Linux keeps the old watch, which hears nothing new)', async () => {
    root = await fs.mkdtemp(path.join(process.env.TEMP ?? os.tmpdir(), 'astera-lspwatch-'))
    await fs.mkdir(path.join(root, 'src', 'deep'), { recursive: true })
    const heard: string[] = []
    const h = await watchTree(root, LSP_WATCH_SKIP, (rel) => heard.push(rel.split(path.sep).join('/')), () => {})
    try {
      await fs.rm(path.join(root, 'src'), { recursive: true })
      await new Promise((r) => setTimeout(r, 300))
      await fs.mkdir(path.join(root, 'src', 'deep'), { recursive: true })
      await new Promise((r) => setTimeout(r, 300))
      await fs.writeFile(path.join(root, 'src', 'deep', 'a.ts'), '1')
      await until(() => heard.includes('src/deep/a.ts'))
    } finally {
      h.close()
    }
  })
})
