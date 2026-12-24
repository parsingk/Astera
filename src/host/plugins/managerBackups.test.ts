// PE-D part 2b (spec §5.2): every install that changes a plugin's version backs up its data first, and going back can
// restore what was backed up from the version gone back to. Folder installs of a plugin with a host entry, under a fake
// runtime, as manager.test.ts's rollback tests build them.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPluginManager, type PluginManager } from './manager'
import type { PluginRunStatus, PluginRuntime } from './runtime'
import type { Rename } from './moves'
import { pluginsRoot, readRegistry, writeRegistry } from './registry'
import { backupsDir, pluginStorage, readSettings, writeSettings } from './pluginData'
import { listBackups, readRestoreMarker, takeBackup, writeRestoreMarker } from './pluginBackups'

const ID = '@acme/astera-jira'
const FOLDER_NAME = '@acme+astera-jira'
const SCHEMA = { type: 'object', properties: { baseUrl: { type: 'string' } } }
let dir: string
let profile: string
let clock: number

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plugin-backups-mgr-'))
  profile = path.join(dir, 'profile')
  await fs.mkdir(profile)
  clock = 1_000
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const fakeRuntime = () => {
  const calls: string[] = []
  const statuses = new Map<string, PluginRunStatus>()
  const runtime: Pick<PluginRuntime, 'start' | 'restart' | 'stop' | 'status' | 'forget'> = {
    start: (p) => {
      calls.push(`start ${p.id}`)
      statuses.set(p.id, { status: 'running', pid: 7 })
    },
    restart: (p) => {
      calls.push(`restart ${p.id}`)
      statuses.set(p.id, { status: 'running', pid: 8 })
    },
    stop: async (id) => {
      calls.push(`stop ${id}`)
      statuses.set(id, { status: 'stopped' })
    },
    status: (id) => statuses.get(id),
    forget: async () => {}
  }
  return { runtime, calls, statuses }
}

/** The plugin at `version` in a folder of its own (each version its own folder, so the source stays one folder). */
async function plugin(version: string, astera: Record<string, unknown> = {}): Promise<string> {
  const at = path.join(dir, 'src 플러그인')
  await fs.rm(at, { recursive: true, force: true })
  await fs.mkdir(path.join(at, 'dist'), { recursive: true })
  const pkg = { name: ID, version, displayName: 'Jira', astera: { apiVersion: '1', entry: './dist/plugin.js', permissions: ['jobs.read'], settingsSchema: SCHEMA, ...astera } }
  await fs.writeFile(path.join(at, 'package.json'), JSON.stringify(pkg))
  await fs.writeFile(path.join(at, 'dist', 'plugin.js'), 'export default {}')
  return at
}

const setup = (o: { rename?: Rename } = {}) => {
  const rt = fakeRuntime()
  const m = createPluginManager({
    profileDir: profile,
    hostVersion: '1.5.0',
    runtime: rt.runtime,
    now: () => clock,
    checkMs: 60,
    ...(o.rename ? { rename: o.rename, renameWaitsMs: [] } : {})
  })
  return { m, rt }
}
const body = (r: { body: unknown }): Record<string, unknown> => r.body as Record<string, unknown>
const recordOf = async () => (await readRegistry(pluginsRoot(profile))).find((r) => r.id === ID)
/** Installs `version` and moves the clock on, so each backup has its own time. */
const installAt = async (m: PluginManager, version: string, more: Record<string, unknown> = {}): Promise<{ status: number; body: unknown }> => {
  const r = await m.install({ path: await plugin(version), grant: ['jobs.read'], ...more })
  clock += 1_000
  return r
}

/** How long a wait for the manager to settle may take. Its work is moves on disk, and under a loaded run of the whole
 *  suite one of them took longer than vi.waitFor's default second, which read as the record never changing. */
const SETTLE = { timeout: 20_000, interval: 25 }

describe('backups', () => {
  it('an update backs up the data first', async () => {
    const { m } = setup()
    expect((await installAt(m, '1.0.0')).status).toBe(200)
    await m.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    const backedUpAt = clock
    expect((await installAt(m, '1.1.0')).status).toBe(200)
    const backups = await listBackups(profile, FOLDER_NAME)
    expect(backups).toHaveLength(1)
    expect(backups[0]).toMatchObject({ from: '1.0.0', at: backedUpAt, files: ['settings'] })
    expect(JSON.parse(await fs.readFile(path.join(backups[0].dir, 'settings.json'), 'utf8')).values).toEqual({ baseUrl: 'https://a.example' })
    expect(body(await m.get(ID)).backups).toEqual([{ version: '1.0.0', at: backedUpAt }])
  })

  it('a reinstall of the same version and a dev install take none', async () => {
    const { m } = setup()
    await installAt(m, '1.0.0')
    await installAt(m, '1.0.0')
    expect(await listBackups(profile, FOLDER_NAME)).toEqual([])
    expect((await installAt(m, '1.1.0', { dev: true })).status).toBe(200)
    expect(await listBackups(profile, FOLDER_NAME)).toEqual([])
    // Nor the install that takes over from a dev install: dev's data is forgotten, not backed up
    expect((await installAt(m, '1.2.0')).status).toBe(200)
    expect(await listBackups(profile, FOLDER_NAME)).toEqual([])
    expect(body(await m.get(ID)).backups).toEqual([])
  })

  it('a backup that cannot be written refuses the install with nothing changed', async () => {
    const { m, rt } = setup()
    await installAt(m, '1.0.0')
    await m.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    // A file where the plugin's backups folder goes
    await fs.mkdir(path.dirname(backupsDir(profile, FOLDER_NAME)), { recursive: true })
    await fs.writeFile(backupsDir(profile, FOLDER_NAME), 'not a folder')
    rt.calls.length = 0
    const r = await installAt(m, '1.1.0')
    expect(r.status).toBe(500)
    expect(body(r).error).toContain('could not be backed up')
    expect((await recordOf())?.version).toBe('1.0.0')
    expect(rt.calls).toEqual([`stop ${ID}`, `start ${ID}`])
    expect(await readSettings(profile, FOLDER_NAME)).toEqual({ baseUrl: 'https://a.example' })
    expect(JSON.parse(await fs.readFile(path.join(pluginsRoot(profile), 'installed', FOLDER_NAME, 'package.json'), 'utf8')).version).toBe('1.0.0')
  })

  it('four updates keep the three newest backups', async () => {
    const { m } = setup()
    for (const v of ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0']) expect((await installAt(m, v)).status).toBe(200)
    expect((await listBackups(profile, FOLDER_NAME)).map((b) => b.from)).toEqual(['1.3.0', '1.2.0', '1.1.0'])
  })

  // PE-D part 3: a removal keeps the backups with the rest of the data it keeps; deleteData deletes them
  it('removing the plugin keeps its backups unless asked to delete its data; a dev removal keeps them', async () => {
    const { m } = setup()
    await installAt(m, '1.0.0')
    await installAt(m, '1.1.0')
    expect((await m.remove(ID)).status).toBe(200)
    expect(await listBackups(profile, FOLDER_NAME)).toHaveLength(1)
    expect((await m.remove(ID)).status).toBe(200)
    expect(existsSync(backupsDir(profile, FOLDER_NAME))).toBe(false)
    await installAt(m, '1.0.0')
    await installAt(m, '1.1.0')
    expect((await m.remove(ID, { deleteData: true })).status).toBe(200)
    expect(existsSync(backupsDir(profile, FOLDER_NAME))).toBe(false)
    await installAt(m, '1.0.0')
    await installAt(m, '1.1.0')
    await installAt(m, '1.2.0', { dev: true })
    expect((await m.remove(ID, { keepData: true })).status).toBe(200)
    expect(await listBackups(profile, FOLDER_NAME)).toHaveLength(1)
  })
})

describe('going back', () => {
  /** Installs `version` and lets its check pass, so it is kept as the previous version of the next install. */
  const passed = async (m: PluginManager, version: string): Promise<void> => {
    expect((await installAt(m, version)).status).toBe(200)
    m.runtimeChanged(ID, 'running')
    await vi.waitFor(async () => expect((await recordOf())?.activation).toBeUndefined(), SETTLE)
  }
  const baseUrl = async (): Promise<unknown> => (await readSettings(profile, FOLDER_NAME)).baseUrl
  /** 1.0.0 with baseUrl a, then 1.1.0 with baseUrl b: the backup from 1.0.0 holds a. */
  const twoVersions = async (m: PluginManager): Promise<void> => {
    await passed(m, '1.0.0')
    await m.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    await passed(m, '1.1.0')
    await m.configure(ID, { baseUrl: 'https://b.example' }, undefined)
  }

  it('going back with data: restore puts that version’s data back after backing up today’s', async () => {
    const { m } = setup()
    await twoVersions(m)
    expect((await installAt(m, '1.0.0', { data: 'restore' })).status).toBe(200)
    expect(await baseUrl()).toBe('https://a.example')
    const [today] = await listBackups(profile, FOLDER_NAME)
    expect(today.from).toBe('1.1.0')
    expect(JSON.parse(await fs.readFile(path.join(today.dir, 'settings.json'), 'utf8')).values).toEqual({ baseUrl: 'https://b.example' })
    expect((await recordOf())?.previous).toMatchObject({ version: '1.1.0', data: today.name })
    expect(await readRestoreMarker(profile, FOLDER_NAME)).toBeNull()
  })

  it('going back without data keeps today’s data', async () => {
    const { m } = setup()
    await twoVersions(m)
    expect((await installAt(m, '1.0.0')).status).toBe(200)
    expect(await baseUrl()).toBe('https://b.example')
    expect((await recordOf())?.previous?.data).toBeUndefined()
  })

  it('data: restore on an update or with no backup is refused before anything stops', async () => {
    const { m, rt } = setup()
    await passed(m, '1.0.0')
    rt.calls.length = 0
    const up = await installAt(m, '1.1.0', { data: 'restore' })
    expect(up.status).toBe(400)
    expect(body(up).error).toBe('data: restore is only for going back to an older version')
    const odd = await installAt(m, '1.1.0', { data: 'yes' })
    expect(odd.status).toBe(400)
    expect(body(odd).error).toBe('data must be restore')
    expect(rt.calls).toEqual([])
    await passed(m, '1.1.0')
    await fs.rm(backupsDir(profile, FOLDER_NAME), { recursive: true, force: true })
    rt.calls.length = 0
    const none = await installAt(m, '1.0.0', { data: 'restore' })
    expect(none.status).toBe(409)
    expect(body(none).error).toBe('there is no backup from 1.0.0 to restore; install again keeping the data')
    expect(rt.calls).toEqual([])
    expect((await recordOf())?.version).toBe('1.1.0')
  })

  it('a restore that fails half way puts today’s data back and the earlier copy runs again', async () => {
    const { m, rt } = setup()
    await passed(m, '1.0.0')
    await m.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    await pluginStorage(profile, FOLDER_NAME).set('k', 1)
    await passed(m, '1.1.0')
    await m.configure(ID, { baseUrl: 'https://b.example' }, undefined)
    await pluginStorage(profile, FOLDER_NAME).set('k', 2)
    const [from100] = await listBackups(profile, FOLDER_NAME)
    expect(from100.files).toEqual(['settings', 'storage'])
    await fs.rm(path.join(from100.dir, 'storage.json'))
    rt.calls.length = 0
    const r = await installAt(m, '1.0.0', { data: 'restore' })
    expect(r.status).toBe(500)
    expect((await recordOf())?.version).toBe('1.1.0')
    expect(await baseUrl()).toBe('https://b.example')
    expect(await pluginStorage(profile, FOLDER_NAME).get('k')).toBe(2)
    expect(await readRestoreMarker(profile, FOLDER_NAME)).toBeNull()
    expect(rt.calls.at(-1)).toBe(`start ${ID}`)
    expect(JSON.parse(await fs.readFile(path.join(pluginsRoot(profile), 'installed', FOLDER_NAME, 'package.json'), 'utf8')).version).toBe('1.1.0')
  })

  it('a going back that restored data and fails its check rolls back the data too', async () => {
    const { m } = setup()
    await twoVersions(m)
    expect((await installAt(m, '1.0.0', { data: 'restore' })).status).toBe(200)
    expect(await baseUrl()).toBe('https://a.example')
    m.runtimeChanged(ID, 'failed', 'boom')
    await vi.waitFor(async () => expect((await recordOf())?.version).toBe('1.1.0'), SETTLE)
    expect((await recordOf())?.rolledBack).toMatchObject({ from: '1.0.0', to: '1.1.0' })
    expect(await baseUrl()).toBe('https://b.example')
  })

  it('a forward update that fails its check keeps today’s data', async () => {
    const { m } = setup()
    await passed(m, '1.0.0')
    await m.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    expect((await installAt(m, '1.1.0')).status).toBe(200)
    await m.configure(ID, { baseUrl: 'https://b.example' }, undefined)
    m.runtimeChanged(ID, 'failed', 'boom')
    await vi.waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'), SETTLE)
    expect(await baseUrl()).toBe('https://b.example')
  })

  it('a Host stopped mid restore', async () => {
    const { m } = setup()
    await twoVersions(m)
    // Going back to 1.0.0 had backed up today's data and restored 1.0.0's, and stopped before its record was written
    const today = await takeBackup(profile, FOLDER_NAME, ID, '1.1.0', clock)
    await writeSettings(profile, FOLDER_NAME, { baseUrl: 'https://a.example' })
    await writeRestoreMarker(profile, FOLDER_NAME, today.name, '1.1.0', '1.0.0')
    const next = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: fakeRuntime().runtime, now: () => clock })
    expect((await next.list()).status).toBe(200)
    expect(await baseUrl()).toBe('https://b.example')
    expect(await readRestoreMarker(profile, FOLDER_NAME)).toBeNull()
    // Stopped after its record was written: the record names the version gone back to, and the restored data stays. The
    // record here is 1.1.0, so a marker of a going back from 1.0.0 to 1.1.0 stands for that
    await writeSettings(profile, FOLDER_NAME, { baseUrl: 'https://a.example' })
    await writeRestoreMarker(profile, FOLDER_NAME, today.name, '1.2.0', '1.1.0')
    const after = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: fakeRuntime().runtime, now: () => clock })
    expect((await after.list()).status).toBe(200)
    expect(await baseUrl()).toBe('https://a.example')
    expect(await readRestoreMarker(profile, FOLDER_NAME)).toBeNull()
  })

  // Final review M3: the rollback of a going back that restored data puts the data back under a marker too, and a rollback
  // that cannot move its folders leaves the older version with its own data
  it('a rollback of a going back that cannot move its folders leaves the older version with its own data', async () => {
    let failPrevious = false
    const rename: Rename = async (a, b) => {
      if (failPrevious && a.includes('.previous-')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      await fs.rename(a, b)
    }
    const { m } = setup({ rename })
    await twoVersions(m)
    expect((await installAt(m, '1.0.0', { data: 'restore' })).status).toBe(200)
    expect(await baseUrl()).toBe('https://a.example')
    failPrevious = true
    m.runtimeChanged(ID, 'failed', 'boom')
    await vi.waitFor(async () => expect((await recordOf())?.checkFailed).toBeDefined(), SETTLE)
    expect((await recordOf())?.version).toBe('1.0.0')
    expect(await baseUrl()).toBe('https://a.example')
    expect(await readRestoreMarker(profile, FOLDER_NAME)).toBeNull()
  })

  // Final review M1: a dev install keeps no backups, so nothing is restored to or from one
  it('a dev install restores no data, and going back over one offers and takes no backup', async () => {
    const { m } = setup()
    await twoVersions(m)
    const devBack = await installAt(m, '1.0.0', { dev: true, data: 'restore' })
    expect(devBack.status).toBe(400)
    expect(body(devBack).error).toBe('an install by astera plugins dev restores no data')
    expect(await baseUrl()).toBe('https://b.example')
    expect((await installAt(m, '1.2.0', { dev: true })).status).toBe(200)
    const shown = body(await m.inspect({ path: await plugin('1.0.0') }))
    expect(((shown.installed as Record<string, unknown>).change as Record<string, unknown>).backup).toBeUndefined()
    const r = await installAt(m, '1.0.0', { data: 'restore' })
    expect(r.status).toBe(409)
    expect(body(r).error).toBe('the installed copy was installed by astera plugins dev, whose data is not backed up; install again keeping the data')
    expect((await recordOf())?.version).toBe('1.2.0')
  })

  // Final review I2: a marker whose deletion failed once must never restore over what came after it
  it('a marker left behind restores nothing once the plugin has moved on, and an install clears it', async () => {
    const { m } = setup()
    await twoVersions(m)
    const old = await takeBackup(profile, FOLDER_NAME, ID, '0.9.0', clock)
    // A going back from 0.9.0 to 0.8.0 long ago, its marker never deleted; the record says 1.1.0 now
    await writeRestoreMarker(profile, FOLDER_NAME, old.name, '0.9.0', '0.8.0')
    const next = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: fakeRuntime().runtime, now: () => clock })
    expect((await next.list()).status).toBe(200)
    expect(await baseUrl()).toBe('https://b.example')
    expect(await readRestoreMarker(profile, FOLDER_NAME)).toBeNull()
    // One left while a Host runs goes with the plugin's next install, before anything moves
    await writeRestoreMarker(profile, FOLDER_NAME, old.name, '1.1.0', '0.8.0')
    expect((await installAt(m, '1.2.0')).status).toBe(200)
    expect(await readRestoreMarker(profile, FOLDER_NAME)).toBeNull()
    expect(await baseUrl()).toBe('https://b.example')
  })

  it('going back sets the skip to the version left, an update clears it, a reinstall of the same version keeps it', async () => {
    const { m } = setup()
    await passed(m, '1.0.0')
    await passed(m, '1.1.0')
    await passed(m, '1.0.0')
    expect((await recordOf())?.autoUpdateSkip).toBe('1.1.0')
    // The row says it only while auto-update is on: with it off, nothing is skipped that a person would see
    expect(body(await m.get(ID)).autoUpdateSkip).toBeUndefined()
    const rs = await readRegistry(pluginsRoot(profile))
    await writeRegistry(pluginsRoot(profile), rs.map((r) => ({ ...r, autoUpdateSkip: '3.0.0' })))
    await passed(m, '1.0.0')
    expect((await recordOf())?.autoUpdateSkip).toBe('3.0.0')
    await passed(m, '0.9.0')
    expect((await recordOf())?.autoUpdateSkip).toBe('3.0.0')
    await passed(m, '1.1.0')
    expect((await recordOf())?.autoUpdateSkip).toBeUndefined()
  })
})
