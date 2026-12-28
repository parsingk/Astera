import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRemoteLinks, type RemoteLinks } from './remoteLinks'
import { openSecretStore } from '../core/secrets/secretStore'
import { openRuntimeRegistry, type RuntimeProfile, type RuntimeRegistry } from '../core/runtimes/registry'
import { RemoteError } from '../core/remote/client'
import { removeFixture } from '../core/testFixtures'
import type { HelloFrame } from '../core/remote/frames'
import type { openRemoteLink } from '../core/remote/link'

type Opened = Parameters<typeof openRemoteLink>[0] & { calls: { cmd: string; o: unknown }[]; closed: boolean }

let profile: string, registry: RuntimeRegistry, links: RemoteLinks, opened: Opened[]
const box = (over: Partial<RuntimeProfile> = {}): RuntimeProfile => ({
  runtimeId: 'rt_box', name: 'build-box', address: '10.0.0.2', port: 47831, fingerprint: 'f', permission: 'full-control', createdAt: 'T', lastSeenAt: null, ...over
})
beforeEach(async () => {
  profile = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-remote-links-'))
  registry = await openRuntimeRegistry(openSecretStore({ dir: path.join(profile, 'runtimes'), profileDir: profile }))
  opened = []
  links = createRemoteLinks({
    profileDir: profile,
    version: '1.5.12',
    open: (a) => {
      const mine: Opened = { ...a, calls: [], closed: false }
      opened.push(mine)
      return {
        hello: () => null,
        call: async (cmd, _args, o) => {
          mine.calls.push({ cmd, o })
          const no = await a.mayDial?.()
          return no ?? { status: 200, body: cmd }
        },
        subscribe: () => () => {},
        close: () => void (mine.closed = true)
      }
    }
  })
})
afterEach(async () => {
  links.close()
  await removeFixture(profile)
})
const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => {
  const r = await p
  return r instanceof RemoteError ? r.code : undefined
}

describe('the Host’s links to paired computers', () => {
  it('signs in as an agent, with one link kept, and as a person only for what a person says', async () => {
    await registry.add(box(), 'tok')
    expect(await links.call('rt_box', 'placements-wait', {}, { timeoutMs: 5 })).toEqual({ status: 200, body: 'placements-wait' })
    await links.call('rt_box', 'placements-stop', {})
    expect(opened).toHaveLength(1)
    expect(opened[0].client).toEqual({ name: 'astera host', version: '1.5.12', surface: 'mcp' })
    expect(opened[0].target).toMatchObject({ runtimeId: 'rt_box', token: 'tok' })
    // No request id on any: a placement’s key is what makes one safe to send again
    expect(opened[0].calls).toEqual([{ cmd: 'placements-wait', o: { timeoutMs: 5 } }, { cmd: 'placements-stop', o: {} }])
    await links.call('rt_box', 'placements-answer', {}, { as: 'person' })
    expect(opened.map((o) => o.client.surface)).toEqual(['mcp', 'desktop'])
  })

  it('knows when it last reached a computer, before this Host started too', async () => {
    await registry.add(box(), 'tok')
    await registry.touch('rt_box', '2026-12-28T01:00:00.000Z')
    expect([await links.seenAt('rt_box'), await links.seenAt('rt_gone')]).toEqual(['2026-12-28T01:00:00.000Z', null])
    expect(opened).toEqual([])
  })

  it('knows a computer by the name the person gave it, dialling nothing for that', async () => {
    await registry.add(box(), 'tok')
    expect([await links.nameOf('rt_box'), await links.nameOf('rt_gone')]).toEqual(['build-box', 'rt_gone'])
    expect(opened).toEqual([])
  })

  it('lists the pairings with what each computer last said of itself, its last hello here before the kept one', async () => {
    await registry.add(box(), 'tok')
    await registry.noteFacts('rt_box', { asteraVersion: '1.5.11', platform: 'linux', hostProtocol: 1, capabilities: [], readAt: 'T' })
    await registry.add(box({ runtimeId: 'rt_new', name: 'new' }), 'tok2')
    expect(await links.paired()).toEqual([
      { runtimeId: 'rt_box', name: 'build-box', permission: 'full-control', disconnected: false, version: '1.5.11', os: 'linux', capabilities: [] },
      { runtimeId: 'rt_new', name: 'new', permission: 'full-control', disconnected: false }
    ])
    await links.call('rt_box', 'projects-list', {})
    opened[0].onHello!({ asteraVersion: '1.5.12', platform: 'linux', hostProtocol: 1, capabilities: ['remote.placements'], permission: 'read-only' } as HelloFrame)
    expect((await links.paired())[0]).toMatchObject({ version: '1.5.12', capabilities: ['remote.placements'], permission: 'read-only' })
  })

  it('opens a new link for a computer paired again, and none for one removed or cut', async () => {
    await registry.add(box(), 'tok')
    await links.call('rt_box', 'projects-list', {})
    await registry.add(box({ port: 5000 }), 'tok2', { replace: true })
    await links.call('rt_box', 'projects-list', {})
    expect(opened.map((o) => [o.target.port, o.target.token, o.closed])).toEqual([[47831, 'tok', true], [5000, 'tok2', false]])

    await registry.setDisconnected('rt_box', true)
    // The one held asks before it dials, whatever made it wait
    expect((await opened[1].mayDial!())?.code).toBe('RUNTIME_DISCONNECTED')
    expect(await codeOf(links.call('rt_box', 'projects-list', {}))).toBe('RUNTIME_DISCONNECTED')
    expect(opened[1].closed).toBe(true)
    await registry.remove('rt_box')
    expect(await codeOf(links.call('rt_box', 'projects-list', {}))).toBe('RUNTIME_NOT_FOUND')
    expect(opened).toHaveLength(2)
  })

  it('says what Astera the computer runs, from its last hello or from the one kept of it', async () => {
    const hello = (asteraVersion: string) => ({ asteraVersion, platform: 'linux', hostProtocol: 4, capabilities: [] })
    await registry.add(box(), 'tok')
    await registry.noteFacts('rt_box', { ...hello('1.5.10'), readAt: 'T' })
    expect(links.versionOf('rt_box')).toBeUndefined()
    await links.call('rt_box', 'projects-list', {})
    expect(links.versionOf('rt_box')).toBe('1.5.10')
    opened[0].onHello!(hello('1.5.12') as unknown as HelloFrame)
    expect(links.versionOf('rt_box')).toBe('1.5.12')
  })

  it('answers an error, and throws nothing, when the pairings do not read', async () => {
    const broken = createRemoteLinks({ profileDir: profile, version: '1', registry: async () => { throw new Error('locked') } })
    expect(await broken.call('rt_box', 'projects-list', {})).toMatchObject({ code: 'RUNTIME_OFFLINE', message: expect.stringContaining('locked') })
  })
})
