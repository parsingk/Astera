// PE-D part 2b (spec §5.2): every install that changes a plugin's version backs up its data first, and going back can
// restore what was backed up from the version gone back to. Folder installs of a plugin with a host entry, under a fake
// runtime, as manager.test.ts's rollback tests build them.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPluginManager, type PluginManager } from './manager'
import type { PluginRunStatus, PluginRuntime } from './runtime'
import { pluginsRoot, readRegistry } from './registry'
import { backupsDir, readSettings } from './pluginData'
import { listBackups } from './pluginBackups'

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

const setup = () => {
  const rt = fakeRuntime()
  const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime, now: () => clock, checkMs: 60 })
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

  it('removing the plugin deletes its backups; a dev removal keeps them', async () => {
    const { m } = setup()
    await installAt(m, '1.0.0')
    await installAt(m, '1.1.0')
    expect((await m.remove(ID)).status).toBe(200)
    expect(existsSync(backupsDir(profile, FOLDER_NAME))).toBe(false)
    await installAt(m, '1.0.0')
    await installAt(m, '1.1.0')
    await installAt(m, '1.2.0', { dev: true })
    expect((await m.remove(ID, { keepData: true })).status).toBe(200)
    expect(await listBackups(profile, FOLDER_NAME)).toHaveLength(1)
  })
})
