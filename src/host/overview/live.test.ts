// The live sampler's disk figure also measures the disk Job worktrees are made on (remote short resources design
// §5.2): a Job fills that disk, and it need not be the one a project or the profile is on.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLiveSampler, createRootFinder, nearestExisting } from './live'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-live-sampler-'))
})
afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

describe('the folder a disk is measured at', () => {
  it('is the folder itself when it is there', async () => {
    expect(await nearestExisting(dir)).toBe(dir)
  })
  it('is the nearest folder above one that was never made', async () => {
    expect(await nearestExisting(path.join(dir, 'not', 'made', 'yet'))).toBe(dir)
  })
})

// Final review, Important 1: the worktree root may sit on a mount of its own, and a mount that stopped answering never
// answers a `stat`. The walk up to the nearest folder is bounded as a disk read is, and is not started again while one
// is out: each one out holds a thread Node reads files with.
describe('the worktree root to measure, found within a bound', () => {
  const never = (): Promise<boolean> => new Promise(() => {})
  const timers = () => {
    const fns: Array<() => void> = []
    return { after: (_ms: number, fn: () => void) => (fns.push(fn), () => {}), fire: () => fns.splice(0).forEach((fn) => fn()), n: () => fns.length }
  }

  it('is the nearest folder that is there', async () => {
    const t = timers()
    const find = createRootFinder({ exists: async (p) => p === '/home/u', after: t.after })
    expect(await find('/home/u/astera-worktrees/deep')).toBe('/home/u')
  })

  it('is left out when the walk does not come back within the bound', async () => {
    const t = timers()
    const find = createRootFinder({ exists: never, after: t.after })
    const asked = find('/mnt/gone/wt')
    t.fire()
    expect(await asked).toBeNull()
  })

  it('is not walked again while a walk is still out, and is once it came back', async () => {
    const t = timers()
    let answer: (there: boolean) => void = () => {}
    const exists = vi.fn((): Promise<boolean> => new Promise((r) => (answer = r)))
    const find = createRootFinder({ exists, after: t.after })
    const first = find('/mnt/slow/wt')
    t.fire()
    expect(await first).toBeNull()
    expect(await find('/mnt/slow/wt')).toBeNull()
    expect(exists).toHaveBeenCalledTimes(1)
    answer(true)
    await new Promise((r) => setTimeout(r, 0))
    exists.mockImplementation(async () => true)
    expect(await find('/mnt/slow/wt')).toBe('/mnt/slow/wt')
  })

  it('a walk that throws is left out', async () => {
    const t = timers()
    const find = createRootFinder({ exists: () => Promise.reject(new Error('EIO')), after: t.after })
    expect(await find('/x/wt')).toBeNull()
  })
})

describe('the live disk figure', () => {
  const sampler = (worktreeRoot?: () => string | null) =>
    createLiveSampler({ platform: process.platform, profileDir: dir, projectRoots: () => [], ...(worktreeRoot ? { worktreeRoot } : {}) })

  it('with no project and no worktree root is where Astera writes', async () => {
    expect((await sampler().disk())?.where).toBe('astera')
  })
  it('counts the worktree root’s disk as one that holds projects', async () => {
    const root = path.join(dir, 'worktrees')
    await fs.mkdir(root)
    expect((await sampler(() => root).disk())?.where).toBe('projects')
  })
  it('measures a worktree root that was never made by the folder above it', async () => {
    expect((await sampler(() => path.join(dir, 'astera-worktrees')).disk())?.where).toBe('projects')
  })
  it('a Host with no worktree root measures as before', async () => {
    expect((await sampler(() => null).disk())?.where).toBe('astera')
  })
  it('still answers, without the worktree root, when the root’s disk does not', async () => {
    const hung = createLiveSampler({
      platform: process.platform,
      profileDir: dir,
      projectRoots: () => [],
      worktreeRoot: () => path.join(dir, 'worktrees'),
      exists: () => new Promise(() => {}),
      after: (_ms, fn) => (fn(), () => {})
    })
    expect((await hung.disk())?.where).toBe('astera')
  })
})
