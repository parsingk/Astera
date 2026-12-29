import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gatherFacts, loginName, scrubNamesHere } from './facts'
import type { StatusCheck } from '../../core/runtime/statusChecks'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-facts-'))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const CHECKS: StatusCheck[] = [{ id: 'terminal', status: 'ok', message: 'loads' }]
const NETWORK = [{ id: 'network' as const, status: 'ok' as const, message: 'reached: github.com' }]
type Deps = Parameters<typeof gatherFacts>[0]
const gather = (over: Partial<Deps> = {}) =>
  gatherFacts(
    {
      profileDir: dir,
      madeBy: { by: 'host' },
      astera: async () => ({ running: '1.6.0', installed: '1.6.0', kind: 'host-package' }),
      startedAt: '2026-12-26T05:00:00.000Z',
      memory: async () => ({ total: 2, available: 1 }),
      disk: async () => ({ free: 1, total: 2 }),
      checks: async () => CHECKS,
      tools: async () => [{ name: 'Git', version: '2.43.0' }],
      paired: async () => 2,
      limits: async () => null,
      counts: async () => ({ jobs: 0, sessions: 1, runs: 0, terminals: 0 }),
      ...over
    },
    NETWORK
  )

describe('gatherFacts (remote logs and diagnosis design §5.5)', () => {
  it('reads what the profile says itself and takes the rest from who asks, the internet last among the checks', async () => {
    await fs.writeFile(path.join(dir, 'remote-runtime.json'), JSON.stringify({ enabled: true, listen: '0.0.0.0', port: 5000 }))
    await fs.mkdir(path.join(dir, 'plugins'))
    await fs.writeFile(path.join(dir, 'plugins', 'plugins.json'), '{')
    const f = await gather()
    expect(f).toMatchObject({
      madeBy: { by: 'host' },
      astera: { running: '1.6.0' },
      host: { startedAt: '2026-12-26T05:00:00.000Z' },
      machine: { platform: process.platform, arch: process.arch, node: process.versions.node, cores: os.cpus().length, memory: { total: 2, available: 1 }, disk: { free: 1, total: 2 } },
      checks: [...CHECKS, ...NETWORK],
      settings: { permissionMode: expect.any(String), jobContinuity: expect.any(Boolean) },
      remote: { enabled: true, port: 5000, beyond: true, paired: 2 },
      limits: null
    })
  })
  it('an address of this computer alone is not beyond it, and a Runtime shut down is off', async () => {
    for (const listen of ['127.0.0.1', '127.0.0.9', '::1', 'localhost']) {
      await fs.writeFile(path.join(dir, 'remote-runtime.json'), JSON.stringify({ enabled: true, listen, port: 5000 }))
      expect((await gather()).remote, listen).toMatchObject({ beyond: false })
    }
    await fs.writeFile(path.join(dir, 'remote-runtime.json'), JSON.stringify({ enabled: true, shutDown: true, listen: '127.0.0.1', port: 5000 }))
    expect((await gather()).remote).toMatchObject({ enabled: false })
  })
  it('says that phones are let in beside whether computers are, since either opens the port', async () => {
    await fs.writeFile(path.join(dir, 'remote-runtime.json'), JSON.stringify({ enabled: false, phones: true, phonesListen: '192.168.0.10', listen: '127.0.0.1', port: 5000 }))
    expect((await gather()).remote).toMatchObject({ enabled: false, phones: true, port: 5000, beyond: true })
    await fs.writeFile(path.join(dir, 'remote-runtime.json'), JSON.stringify({ enabled: true, listen: '192.168.0.10', port: 5000 }))
    expect((await gather()).remote).not.toHaveProperty('phones')
  })
  it('each part that fails says why and the others stand', async () => {
    await fs.writeFile(path.join(dir, 'remote-runtime.json'), 'nonsense')
    const no = () => Promise.reject(new Error('EIO'))
    const f = await gather({ checks: no, tools: no, counts: no, memory: no, startedAt: null })
    expect(f).toMatchObject({ checks: { error: 'EIO' }, tools: { error: 'EIO' }, counts: { error: 'EIO' }, remote: { error: expect.stringContaining('not JSON') }, host: null, astera: { running: '1.6.0' }, machine: { memory: null, disk: { free: 1, total: 2 } } })
  })
})

describe('loginName', () => {
  // Final review, minor 11: a uid with no passwd entry, as some containers have, makes os.userInfo throw
  it('is empty where the system knows none', () => {
    expect(loginName(() => { throw new Error('ENOENT: no such file or directory, uv_os_get_passwd') })).toBe('')
    expect(loginName()).toBe(os.userInfo().username)
  })
})

describe('scrubNamesHere', () => {
  it('knows this computer by its whole name and its first label, and by the name Remote gave it', () => {
    expect(scrubNamesHere({ home: '/home/u', user: 'u', hostname: 'box.corp.example', displayName: 'Build box', platform: 'linux' })).toEqual({ home: '/home/u', user: 'u', computers: ['box.corp.example', 'box', 'Build box'], windows: false })
    expect(scrubNamesHere({ home: 'C:\\Users\\u', user: 'u', hostname: 'PC1', displayName: null, platform: 'win32' })).toEqual({ home: 'C:\\Users\\u', user: 'u', computers: ['PC1'], windows: true })
  })
})
