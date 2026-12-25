// The one look a worktree the Runtime gave up removing still gets (remote short resources design §5.8).
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { folderGone } from './drivingWiring'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-gone-'))
})
afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

describe('folderGone', () => {
  it('a folder that is there is not gone, and neither is a file standing in its place', async () => {
    expect(await folderGone(dir)).toBe(false)
    const file = path.join(dir, 'left')
    await fs.writeFile(file, 'x')
    expect(await folderGone(file)).toBe(false)
  })

  it('a folder a person removed is gone', async () => {
    const wt = path.join(dir, 'wt-1')
    await fs.mkdir(wt)
    expect(await folderGone(wt)).toBe(false)
    await fs.rm(wt, { recursive: true })
    expect(await folderGone(wt)).toBe(true)
    expect(await folderGone(path.join(dir, 'never', 'there'))).toBe(true)
  })
})
