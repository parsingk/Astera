// The live sampler's disk figure also measures the disk Job worktrees are made on (remote short resources design
// §5.2): a Job fills that disk, and it need not be the one a project or the profile is on.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLiveSampler, nearestExisting } from './live'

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
})
