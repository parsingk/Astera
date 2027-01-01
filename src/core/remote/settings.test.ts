import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { REMOTE_DEFAULTS, computersOpen, phonesOpen, readRemoteSettings, remoteOpen, writeLimits, writeRemoteSettings } from './settings'
import { LIMIT_DEFAULTS, limitsOf } from './limits'

let profile: string
beforeEach(async () => {
  profile = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-remote-settings-'))
})
afterEach(async () => fs.rm(profile, { recursive: true, force: true }))

describe('remote-runtime.json (remote runtime design §2.9, §4.6)', () => {
  it('reads the defaults when there is no file: Remote off, loopback, port 47831', async () => {
    expect(await readRemoteSettings(profile)).toEqual({ enabled: false, listen: '127.0.0.1', port: 47831 })
    expect(REMOTE_DEFAULTS.port).toBe(47831)
  })
  it('writes a patch over what is there and reads it back', async () => {
    await writeRemoteSettings(profile, { enabled: true, listen: '100.64.0.5' })
    expect(await writeRemoteSettings(profile, { port: 50000 })).toEqual({ enabled: true, listen: '100.64.0.5', port: 50000 })
    expect(await readRemoteSettings(profile)).toEqual({ enabled: true, listen: '100.64.0.5', port: 50000 })
    expect((await fs.readdir(profile)).sort()).toEqual(['remote-runtime.json'])
  })
  it('writing the settings into a profile folder that does not exist yet makes the folder', async () => {
    const fresh = path.join(profile, 'new', 'profile')
    expect((await writeRemoteSettings(fresh, { enabled: false })).enabled).toBe(false)
    expect((await readRemoteSettings(fresh)).enabled).toBe(false)
  })
  // Remote status design §7.10: a Runtime a person shut down from another computer. Remote stays enabled and the
  // address and port are untouched, so turning it on brings it back as it was
  describe('the shut-down mark', () => {
    const file = (): string => path.join(profile, 'remote-runtime.json')
    it('a file without the key reads as not shut down', async () => {
      await writeRemoteSettings(profile, { enabled: true })
      const s = await readRemoteSettings(profile)
      expect(s.shutDown).toBeUndefined()
      expect(s).toEqual({ enabled: true, listen: '127.0.0.1', port: 47831 })
      expect(REMOTE_DEFAULTS).not.toHaveProperty('shutDown')
    })
    it('setting it keeps enabled, the address and the port', async () => {
      await writeRemoteSettings(profile, { enabled: true, listen: '100.64.0.5', port: 50000 })
      expect(await writeRemoteSettings(profile, { shutDown: true })).toEqual({ enabled: true, listen: '100.64.0.5', port: 50000, shutDown: true })
      expect(await readRemoteSettings(profile)).toEqual({ enabled: true, listen: '100.64.0.5', port: 50000, shutDown: true })
    })
    it('clearing it takes the key out of the file', async () => {
      await writeRemoteSettings(profile, { enabled: true, shutDown: true })
      expect(await writeRemoteSettings(profile, { shutDown: false })).toEqual({ enabled: true, listen: '127.0.0.1', port: 47831 })
      expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({ enabled: true, listen: '127.0.0.1', port: 47831 })
    })
    it('a Runtime is open to other computers while Remote is on and it is not shut down', () => {
      const base = { listen: '127.0.0.1', port: 47831 }
      expect(remoteOpen({ ...base, enabled: true })).toBe(true)
      expect(remoteOpen({ ...base, enabled: true, shutDown: false })).toBe(true)
      expect(remoteOpen({ ...base, enabled: true, shutDown: true })).toBe(false)
      expect(remoteOpen({ ...base, enabled: false })).toBe(false)
      expect(remoteOpen({ ...base, enabled: false, shutDown: true })).toBe(false)
    })
    // Review focus 4: a hand-edited file. Only `true` shuts a Runtime down; anything else is not the mark, and the
    // file still reads (a mark nobody wrote must not lock a person out of their own Runtime)
    it('"yes" is not shut down', async () => {
      for (const odd of ['"yes"', '1', 'null', '{}', '"true"']) {
        await fs.writeFile(file(), `{"enabled":true,"listen":"127.0.0.1","port":47831,"shutDown":${odd}}`)
        const s = await readRemoteSettings(profile)
        expect(s.shutDown, odd).toBeUndefined()
        expect(remoteOpen(s), odd).toBe(true)
      }
    })
    it('a write over an odd mark leaves a clean file', async () => {
      await fs.writeFile(file(), '{"enabled":true,"listen":"127.0.0.1","port":47831,"shutDown":"yes"}')
      await writeRemoteSettings(profile, { port: 50001 })
      expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({ enabled: true, listen: '127.0.0.1', port: 50001 })
    })
  })
  // Mobile M1 design §5: phones have a switch of their own, apart from the one for computers
  describe('the switch for phones', () => {
    const file = (): string => path.join(profile, 'remote-runtime.json')
    it('is off in a file from before phones, and in none', async () => {
      expect(phonesOpen(await readRemoteSettings(profile))).toBe(false)
      await fs.writeFile(file(), '{"enabled":true,"listen":"127.0.0.1","port":47831}')
      const s = await readRemoteSettings(profile)
      expect(s).not.toHaveProperty('phones')
      expect(phonesOpen(s)).toBe(false)
      expect(computersOpen(s)).toBe(true)
    })
    it('is on only by true: a hand-edited "yes" opens nothing', async () => {
      for (const odd of ['"yes"', '1', 'null', '{}', '"true"']) {
        await fs.writeFile(file(), `{"enabled":false,"listen":"127.0.0.1","port":47831,"phones":${odd}}`)
        const s = await readRemoteSettings(profile)
        expect(phonesOpen(s), odd).toBe(false)
        expect(remoteOpen(s), odd).toBe(false)
      }
    })
    it('opens the Gateway without letting computers in, and a shut-down Runtime lets nobody in', async () => {
      const s = await writeRemoteSettings(profile, { phones: true, phonesListen: ['192.168.0.10', '100.64.0.5'] })
      expect(s).toEqual({ enabled: false, phones: true, phonesListen: ['192.168.0.10', '100.64.0.5'], listen: '127.0.0.1', port: 47831 })
      expect([remoteOpen(s), computersOpen(s), phonesOpen(s)]).toEqual([true, false, true])
      const shut = { ...s, enabled: true, shutDown: true }
      expect([remoteOpen(shut), computersOpen(shut), phonesOpen(shut)]).toEqual([false, false, false])
    })
    it('stays as it is while the switch for computers is turned, and leaves the file when it is turned off', async () => {
      await writeRemoteSettings(profile, { phones: true })
      expect(await writeRemoteSettings(profile, { enabled: true })).toMatchObject({ enabled: true, phones: true })
      expect(await writeRemoteSettings(profile, { enabled: false })).toMatchObject({ enabled: false, phones: true })
      await writeRemoteSettings(profile, { phones: false })
      expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({ enabled: false, listen: '127.0.0.1', port: 47831 })
    })
    it('refuses an address for phones that is no text, and a list with none', async () => {
      for (const odd of ['7', '""', '[]', '[""]', '["192.168.0.10",7]', '{}']) {
        await fs.writeFile(file(), `{"enabled":false,"listen":"127.0.0.1","port":47831,"phones":true,"phonesListen":${odd}}`)
        await expect(readRemoteSettings(profile), odd).rejects.toThrow('phonesListen')
      }
    })
    it('reads the one address a file from before there could be more has', async () => {
      await fs.writeFile(file(), '{"enabled":false,"listen":"127.0.0.1","port":47831,"phones":true,"phonesListen":"192.168.0.10"}')
      expect(await readRemoteSettings(profile)).toMatchObject({ phones: true, phonesListen: ['192.168.0.10'] })
    })
  })
  it('refuses a broken file by name rather than reading it as off', async () => {
    await fs.writeFile(path.join(profile, 'remote-runtime.json'), '{not json')
    await expect(readRemoteSettings(profile)).rejects.toMatchObject({ code: 'REMOTE_SETTINGS_UNREADABLE' })
    await fs.writeFile(path.join(profile, 'remote-runtime.json'), JSON.stringify({ enabled: 'yes' }))
    await expect(readRemoteSettings(profile)).rejects.toMatchObject({ code: 'REMOTE_SETTINGS_UNREADABLE' })
  })
  it('refuses a port outside 1 to 65535 and an empty listen address', async () => {
    await expect(writeRemoteSettings(profile, { port: 0 })).rejects.toThrow(/port/)
    await expect(writeRemoteSettings(profile, { port: 70000 })).rejects.toThrow(/port/)
    await expect(writeRemoteSettings(profile, { listen: '' })).rejects.toThrow(/listen/)
  })
})

describe("a Runtime's limits in remote-runtime.json (remote short resources design §5.1)", () => {
  const file = (): Promise<Record<string, unknown>> =>
    fs.readFile(path.join(profile, 'remote-runtime.json'), 'utf8').then((t) => JSON.parse(t) as Record<string, unknown>)

  it('a file with no limits reads as the defaults', async () => {
    await writeRemoteSettings(profile, { enabled: true })
    expect(limitsOf((await readRemoteSettings(profile)).limits)).toEqual(LIMIT_DEFAULTS)
  })
  it('a hand-edited value that makes no sense never makes the file unreadable: it reads as its default', async () => {
    await fs.writeFile(
      path.join(profile, 'remote-runtime.json'),
      JSON.stringify({ enabled: true, listen: '127.0.0.1', port: 47831, limits: { jobWorkers: 'x', freeDiskGb: 9 } })
    )
    const s = await readRemoteSettings(profile)
    expect(remoteOpen(s)).toBe(true)
    expect(limitsOf(s.limits)).toEqual({ jobWorkers: 6, freeDiskGb: 9, freeMemoryPercent: 5 })
    await fs.writeFile(path.join(profile, 'remote-runtime.json'), JSON.stringify({ enabled: true, listen: '127.0.0.1', port: 47831, limits: 'many' }))
    expect(limitsOf((await readRemoteSettings(profile)).limits)).toEqual(LIMIT_DEFAULTS)
  })
  it('only what was set is in the file, and the rest of the file stays', async () => {
    await writeRemoteSettings(profile, { enabled: true, listen: '100.64.0.5' })
    expect(await writeLimits(profile, { jobWorkers: 4 })).toEqual({ jobWorkers: 4, freeDiskGb: 5, freeMemoryPercent: 5 })
    expect(await writeLimits(profile, { freeDiskGb: 9 })).toEqual({ jobWorkers: 4, freeDiskGb: 9, freeMemoryPercent: 5 })
    expect(await file()).toEqual({ enabled: true, listen: '100.64.0.5', port: 47831, limits: { jobWorkers: 4, freeDiskGb: 9 } })
  })
  it('turning Remote on or off afterwards keeps the limits', async () => {
    await writeLimits(profile, { jobWorkers: 4 })
    await writeRemoteSettings(profile, { enabled: true })
    expect((await file()).limits).toEqual({ jobWorkers: 4 })
  })
  it('a stored value that no longer reads is dropped by the next write, not carried', async () => {
    await fs.writeFile(
      path.join(profile, 'remote-runtime.json'),
      JSON.stringify({ enabled: false, listen: '127.0.0.1', port: 47831, limits: { jobWorkers: 'x', freeDiskGb: 9 } })
    )
    await writeLimits(profile, { freeMemoryPercent: 10 })
    expect((await file()).limits).toEqual({ freeDiskGb: 9, freeMemoryPercent: 10 })
  })
  // A write of the whole file is how a person repairs a broken one, and it starts from the defaults: Remote off. A
  // change of the limits is not that repair, and from another computer it would close the Runtime it was sent to
  it('a settings file that cannot be read is left as it is, and the change is refused', async () => {
    const broken = '{ "enabled": true, "listen": '
    await fs.writeFile(path.join(profile, 'remote-runtime.json'), broken)
    await expect(writeLimits(profile, { jobWorkers: 4 })).rejects.toThrow(/remote-runtime\.json is not JSON/)
    expect(await fs.readFile(path.join(profile, 'remote-runtime.json'), 'utf8')).toBe(broken)
  })
  it('refuses a value outside its range and writes nothing', async () => {
    await expect(writeLimits(profile, { jobWorkers: 0 })).rejects.toThrow(/1 to 32/)
    await expect(fs.readdir(profile)).resolves.toEqual([])
  })
})

// Remote short resources, final review (declined: two writers): the command line, the app's own settings and the Host
// (a limit changed from another computer) each change this file by reading it and writing it whole. One at a time,
// across processes, so a change made at the same moment as another is not written over
describe('two changes of remote-runtime.json at the same moment', () => {
  it('limits changed at once all land', async () => {
    await writeRemoteSettings(profile, { enabled: true })
    await Promise.all([writeLimits(profile, { jobWorkers: 3 }), writeLimits(profile, { freeDiskGb: 9 }), writeLimits(profile, { freeMemoryPercent: 20 })])
    const s = await readRemoteSettings(profile)
    expect(limitsOf(s.limits)).toEqual({ jobWorkers: 3, freeDiskGb: 9, freeMemoryPercent: 20 })
    expect(s.enabled).toBe(true)
  })

  it('a limit changed while Remote is turned off keeps both changes', async () => {
    await writeRemoteSettings(profile, { enabled: true })
    await Promise.all([writeRemoteSettings(profile, { enabled: false }), writeLimits(profile, { jobWorkers: 2 }), writeRemoteSettings(profile, { port: 5000 })])
    const s = await readRemoteSettings(profile)
    expect(s).toMatchObject({ enabled: false, port: 5000 })
    expect(limitsOf(s.limits).jobWorkers).toBe(2)
  })

  it('leaves no lock behind, after a change and after a refusal', async () => {
    await writeLimits(profile, { jobWorkers: 4 })
    await expect(writeLimits(profile, { jobWorkers: 99 })).rejects.toThrow()
    await expect(writeRemoteSettings(profile, { port: 0 })).rejects.toThrow()
    expect((await fs.readdir(profile)).filter((n) => n !== 'remote-runtime.json')).toEqual([])
  })
})
