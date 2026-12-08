// PE-D part 3 (spec §5.3 "Safe Mode/CLI는 Marketplace UI가 열리지 않아도 서드파티 플러그인 비활성화 및 문제 버전 제거가 가능해야
// 한다"): the CLI turns plugins off and removes them with no Host, under the lock a starting Host waits for.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { OfflineRefused, disableOffline, removeOffline, withPluginsEditLock } from './offline'
import { pluginsRoot, previousFolder, readRegistry, writeRegistry, type PluginRecord } from './registry'
import { pluginSecrets, readSettings, writeSettings } from './pluginData'
import { readPluginAudit, AUDIT_FILE } from '../../core/plugins/pluginAudit'
import type { Rename } from './moves'
import { FileLockBusy } from '../../core/fileLock'

let dir: string
let profile: string
let root: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plugins-offline-'))
  profile = path.join(dir, 'profile')
  root = pluginsRoot(profile)
  await fs.mkdir(path.join(root, 'installed'), { recursive: true })
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const record = (id: string, folder: string, over: Partial<PluginRecord> = {}): PluginRecord => ({
  id,
  version: '1.0.0',
  folder,
  enabled: true,
  granted: [],
  installedAt: 1,
  source: { kind: 'folder', path: path.join(dir, folder) },
  ...over
})
/** A record with its installed copy (and, if asked, a previous copy) on disk. */
async function installedAs(id: string, folder: string, o: { previous?: boolean } = {}): Promise<PluginRecord> {
  await fs.mkdir(path.join(root, 'installed', folder), { recursive: true })
  await fs.writeFile(path.join(root, 'installed', folder, 'package.json'), '{}')
  if (o.previous) await fs.mkdir(path.join(root, 'installed', previousFolder(folder)), { recursive: true })
  return record(id, folder)
}
const audit = async () => readPluginAudit([path.join(root, AUDIT_FILE)], { lines: 50 })

describe('the CLI with no Host', () => {
  it('disable with no Host turns one plugin or all off and audits it', async () => {
    await writeRegistry(root, [await installedAs('a', 'a'), await installedAs('b', 'b')])
    expect(await disableOffline(profile, { id: 'a' })).toEqual({ disabled: ['a'], offline: true })
    expect((await readRegistry(root)).map((r) => [r.id, r.enabled])).toEqual([['a', false], ['b', true]])
    expect(await disableOffline(profile, { all: true })).toEqual({ disabled: ['b'], offline: true })
    await expect(disableOffline(profile, { id: 'nope' })).rejects.toMatchObject({ status: 404, message: 'no plugin nope is installed' })
    await expect(disableOffline(profile, { id: 'a', all: true })).rejects.toBeInstanceOf(OfflineRefused)
    expect((await audit()).filter((e) => e.event === 'disabled').map((e) => [e.plugin, e.by, e.detail])).toEqual([
      ['a', 'cli', 'set with no Host running'],
      ['b', 'cli', 'set with no Host running']
    ])
  })

  it('remove with no Host keeps data as the Host does and audits it', async () => {
    await writeRegistry(root, [await installedAs('a', 'a', { previous: true })])
    await writeSettings(profile, 'a', { x: 1 })
    await pluginSecrets(profile, 'a').setting.set('token', 'tok')
    const r = await removeOffline(profile, { id: 'a', deleteData: false })
    expect(r).toMatchObject({ id: 'a', version: '1.0.0', removed: true, offline: true, kept: { settings: 1 }, deletedSecrets: ['token'] })
    expect(await readRegistry(root)).toEqual([])
    expect(existsSync(path.join(root, 'installed', 'a'))).toBe(false)
    expect(existsSync(path.join(root, 'installed', previousFolder('a')))).toBe(false)
    expect(await readSettings(profile, 'a')).toEqual({ x: 1 })
    expect(existsSync(path.join(root, 'secrets', 'a'))).toBe(false)
    expect((await audit()).find((e) => e.event === 'removed')).toMatchObject({
      plugin: 'a',
      by: 'cli',
      version: '1.0.0',
      detail: 'with no Host running; kept its settings and panel data; deleted 1 secret'
    })
    // The kept data of an id no longer installed is deleted by its id, and that is recorded too
    expect(await removeOffline(profile, { id: 'a', deleteData: false })).toEqual({ id: 'a', removed: false, keptDataDeleted: true, offline: true })
    expect((await audit()).filter((e) => e.event === 'removed').at(-1)).toMatchObject({
      plugin: 'a',
      by: 'cli',
      detail: 'with no Host running; deleted the kept data of a removed plugin'
    })
    await expect(removeOffline(profile, { id: 'a', deleteData: false })).rejects.toMatchObject({ status: 404 })
  })

  // Final review I3: as the Host does, the data first, then the slow deletion of the copy; and data a removal stopped half
  // way left with no note is deleted by the id
  it('remove with no Host handles the data before deleting the copy, and deletes data with no note by its id', async () => {
    await writeRegistry(root, [await installedAs('a', 'a')])
    await writeSettings(profile, 'a', { x: 1 })
    await pluginSecrets(profile, 'a').setting.set('token', 'tok')
    let reached = (): void => {}
    const atDelete = new Promise<void>((r) => (reached = r))
    let go = (): void => {}
    const removing = removeOffline(profile, { id: 'a', deleteData: false }, {
      removeTree: async (p) => {
        if (path.basename(p).startsWith('.retired-')) {
          reached()
          await new Promise<void>((r) => (go = r))
        }
        await fs.rm(p, { recursive: true, force: true })
      }
    })
    await atDelete
    expect(existsSync(path.join(root, 'secrets', 'a'))).toBe(false)
    expect(existsSync(path.join(root, 'settings', 'a.kept.json'))).toBe(true)
    go()
    expect(await removing).toMatchObject({ removed: true })
    // Data with no note, as a removal stopped half way leaves it
    await fs.rm(path.join(root, 'settings', 'a.kept.json'))
    expect(await removeOffline(profile, { id: 'a', deleteData: false })).toEqual({ id: 'a', removed: false, keptDataDeleted: true, offline: true })
    expect(existsSync(path.join(root, 'settings', 'a.json'))).toBe(false)
  })

  it('remove refuses a copy that will not move and keeps the record', async () => {
    await writeRegistry(root, [await installedAs('a', 'a')])
    const rename: Rename = async () => {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    }
    await expect(removeOffline(profile, { id: 'a', deleteData: false }, { rename, waitsMs: [] })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('is in use')
    })
    expect((await readRegistry(root)).map((r) => r.id)).toEqual(['a'])
    expect(existsSync(path.join(root, 'installed', 'a'))).toBe(true)
  })

  it('the lock makes a second holder wait', async () => {
    const order: string[] = []
    let release = (): void => {}
    const first = withPluginsEditLock(root, async () => {
      order.push('first in')
      await new Promise<void>((r) => (release = r))
      order.push('first out')
    })
    await new Promise((r) => setTimeout(r, 50))
    const second = withPluginsEditLock(root, async () => void order.push('second'))
    await new Promise((r) => setTimeout(r, 100))
    expect(order).toEqual(['first in'])
    release()
    await Promise.all([first, second])
    expect(order).toEqual(['first in', 'first out', 'second'])
    // Nothing is left behind once it is released
    expect((await fs.readdir(root)).filter((n) => n.startsWith('.'))).toEqual([])
  })

  // Final review m5: a removal on a slow disk can hold the lock past the file lock's usual 30 s; a living holder keeps it
  it('a living holder keeps the lock past 30 seconds', async () => {
    const lock = path.join(root, '.lock')
    await fs.writeFile(lock, JSON.stringify({ pid: process.pid, startedAt: Date.now() - 60_000, nonce: 'x' }))
    const old = new Date(Date.now() - 60_000)
    await fs.utimes(lock, old, old)
    let ran = false
    await expect(withPluginsEditLock(root, async () => void (ran = true), { waitMs: 200 })).rejects.toBeInstanceOf(FileLockBusy)
    expect(ran).toBe(false)
  })
})
