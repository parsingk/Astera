// Two small things of the composition: the one look a worktree the Runtime gave up removing still gets (remote short resources
// design §5.8), and the driver of the Tasks other computers work (several-remotes design §11).
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { composeHostDriving, folderGone } from './drivingWiring'
import type { RemoteLinks } from './remoteLinks'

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

describe('the Tasks other computers work', () => {
  const compose = (remotes?: RemoteLinks): ReturnType<typeof composeHostDriving> => {
    const none = {} as never
    const registry = { onData: () => {}, onExit: () => {}, onSize: () => {} } as never
    return composeHostDriving({
      profileDir: dir, launch: none, platform: process.platform, env: {}, registry, spawner: none, worktrees: none,
      orch: () => none, server: () => none, log: () => {}, now: () => '', nowMs: () => 0, every: () => () => {}, after: () => () => {},
      ...(remotes ? { remotes } : {})
    })
  }

  it('have a driver on a Host with links to them, and the links go when it stops driving', () => {
    let closed = 0
    const w = compose({ call: async () => ({ status: 200, body: {} }), versionOf: () => undefined, seenAt: async () => null, nameOf: async (id) => id, paired: async () => [], close: () => void closed++ })
    expect(w.orchHooks.startRemoteWork).toBeTypeOf('function')
    w.dispose()
    w.dispose()
    expect(closed).toBe(1)
  })

  it('have none without: the command says so, rather than open a Dispatch nobody works', () => {
    const w = compose()
    expect(w.orchHooks).not.toHaveProperty('startRemoteWork')
    w.dispose()
  })
})
