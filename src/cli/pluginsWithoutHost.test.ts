// The plugin commands the CLI edits in the profile with no Host (Phase 4 Safe Mode, PE-D part 3 spec §5.3), as run.ts
// reaches them: only when nothing was sent, never for an agent, under the plugins folder's lock, and not once a Host is
// there (final review I2, m2, m3, m4, m6, m12).
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pluginEditWithoutHost } from './pluginsWithoutHost'
import { withPluginsEditLock } from '../host/plugins/offline'
import { pluginsRoot, readRegistry, writeRegistry, type PluginRecord } from '../host/plugins/registry'
import { keptPluginData, writeSettings } from '../host/plugins/pluginData'

let dir: string
let profile: string
let root: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plugins-no-host-'))
  profile = path.join(dir, 'profile')
  root = pluginsRoot(profile)
  await fs.mkdir(path.join(root, 'installed', 'a'), { recursive: true })
  const record: PluginRecord = { id: 'a', version: '1.0.0', folder: 'a', enabled: true, granted: [], installedAt: 1, source: { kind: 'folder', path: path.join(dir, 'a') } }
  await writeRegistry(root, [record])
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const nobody = async (): Promise<boolean> => false
const edit = (cmd: string, args: Record<string, unknown>, o: { sent?: boolean; agentShell?: boolean; hostThere?: () => Promise<boolean>; lockWaitMs?: number } = {}) =>
  pluginEditWithoutHost({ cmd, args, profileDir: profile, agentShell: o.agentShell ?? false, sent: o.sent ?? false, hostThere: o.hostThere ?? nobody, ...(o.lockWaitMs !== undefined ? { lockWaitMs: o.lockWaitMs } : {}) })
const lockLeft = async (): Promise<boolean> => (await fs.readdir(root)).some((n) => n.startsWith('.lock'))

describe('pluginEditWithoutHost', () => {
  it('edits nothing for another command, or for one already sent whose answer was lost', async () => {
    expect(await edit('plugins-list', {})).toBeNull()
    // The Host may have removed it and kept its data before it fell: running the removal again would delete that data
    await writeSettings(profile, 'a', { x: 1 })
    expect(await edit('plugins-remove', { id: 'a' }, { sent: true })).toBeNull()
    expect(await edit('plugins-safe-mode', { on: true }, { sent: true })).toBeNull()
    expect((await readRegistry(root)).map((r) => r.id)).toEqual(['a'])
    expect(existsSync(path.join(root, 'safe-mode'))).toBe(false)
  })

  it('refuses an agent session and an agent shell', async () => {
    for (const cmd of ['plugins-disable', 'plugins-remove', 'plugins-safe-mode'])
      expect(await edit(cmd, { id: 'a', on: true }, { agentShell: true })).toEqual({
        error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('not an agent session (an Astera agent session or agent shell)') }
      })
    expect((await readRegistry(root))[0].enabled).toBe(true)
  })

  it('asks for a rerun when a Host came up meanwhile, edits nothing, and leaves no lock', async () => {
    const r = await edit('plugins-remove', { id: 'a' }, { hostThere: async () => true })
    expect(r).toEqual({ error: { code: 'CONFLICT', message: 'a Host started meanwhile; run the command again and the Host will answer it' } })
    expect((await readRegistry(root)).map((x) => x.id)).toEqual(['a'])
    expect(await lockLeft()).toBe(false)
  })

  it('refuses clearly when the lock stays held, and edits nothing', async () => {
    let release = (): void => {}
    const held = withPluginsEditLock(root, () => new Promise<void>((done) => (release = done)))
    await new Promise((r) => setTimeout(r, 50))
    expect(await edit('plugins-disable', { id: 'a' }, { lockWaitMs: 150 })).toEqual({
      error: { code: 'CONFLICT', message: 'the plugins folder is locked (a Host may be starting); try again' }
    })
    expect((await readRegistry(root))[0].enabled).toBe(true)
    release()
    await held
  })

  it('turns a plugin off, removes it, and sets Safe Mode', async () => {
    expect(await edit('plugins-disable', { id: 'a' })).toEqual({ answer: { status: 200, body: { disabled: ['a'], offline: true } } })
    expect(await edit('plugins-safe-mode', { on: true })).toEqual({ answer: { status: 200, body: { safeMode: true, changed: true, offline: true } } })
    await writeSettings(profile, 'a', { x: 1 })
    expect(await edit('plugins-remove', { id: 'a' })).toMatchObject({ answer: { status: 200, body: { id: 'a', removed: true, offline: true } } })
    expect(await keptPluginData(profile, 'a')).not.toBeNull()
    expect(await edit('plugins-remove', {})).toEqual({ answer: { status: 400, body: { error: 'plugins-remove needs --id' } } })
    expect(await lockLeft()).toBe(false)
  })

  it('refuses disable with neither --id nor --all, as the Host does', async () => {
    expect(await edit('plugins-disable', {})).toEqual({ answer: { status: 400, body: { error: 'plugins-disable needs --id or --all' } } })
    expect((await readRegistry(root))[0].enabled).toBe(true)
  })

  it('sets Safe Mode only once a starting Host lets go of the lock', async () => {
    let release = (): void => {}
    const held = withPluginsEditLock(root, () => new Promise<void>((done) => (release = done)))
    await new Promise((r) => setTimeout(r, 50))
    const setting = edit('plugins-safe-mode', { on: true })
    await new Promise((r) => setTimeout(r, 150))
    expect(existsSync(path.join(root, 'safe-mode'))).toBe(false)
    release()
    await held
    expect(await setting).toMatchObject({ answer: { status: 200, body: { safeMode: true } } })
    expect(existsSync(path.join(root, 'safe-mode'))).toBe(true)
  })
})
