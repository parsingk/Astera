import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPluginManager, type PluginManager } from './manager'
import { pluginsCommand } from './commands'
import { AUDIT_FILE, createPluginAudit } from '../../core/plugins/pluginAudit'
import type { PluginLaunch, PluginRunStatus, PluginRuntime } from './runtime'
import { pluginsRoot, readRegistry, writeRegistry, type PluginRecord } from './registry'
import { sourceKey } from './installSource'
import { withPluginsEditLock } from './offline'
import { panelBindingsFile, pluginSecrets, pluginStorage, storageFile, writePanelBindings } from './pluginData'
import { NpmMissing, type NpmRun } from './npm'
import { NpmUnavailable } from './ownNpm'
import type { PluginCallCounts } from '../../core/plugins/pluginCalls'
import { tgzOf } from './tarballFixture'
import { copyPluginFolder } from './copyFolder'

// A rollback copies and restores real folders: on the full local suite one outlasted vi.waitFor's 1 s default
// (2026-12-12). Every wait here gets 10 s unless it says otherwise; a wait that holds returns at once.
const waitFor = <T>(fn: () => T | Promise<T>, opts?: { timeout?: number; interval?: number }): Promise<T> =>
  vi.waitFor(fn, { timeout: 10_000, ...opts })

/** A Host from before plugin Phase 5, which serves every capability but completion-check: what an unserved one does. */
const WITHOUT_CHECKS = ['event', 'notification', 'job-source'] as const
let dir: string
let profile: string
let manager: PluginManager
let clock: number
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plugin-manager-'))
  profile = path.join(dir, 'profile')
  await fs.mkdir(profile)
  clock = 1_000
  manager = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', now: () => clock })
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

/** A plugin folder (spec §48: a space and a non-ASCII name in its path) with the given manifest fields. */
async function plugin(
  folder: string,
  o: { name?: string; version?: string; permissions?: string[]; capabilities?: string[]; astera?: Record<string, unknown>; top?: Record<string, unknown> } = {}
): Promise<string> {
  const at = path.join(dir, folder)
  await fs.mkdir(path.join(at, 'dist'), { recursive: true })
  const pkg = {
    name: o.name ?? '@acme/astera-jira',
    version: o.version ?? '1.0.0',
    displayName: 'Jira',
    astera: {
      apiVersion: '1',
      entry: './dist/plugin.js',
      permissions: o.permissions ?? ['jobs.read', 'jobs.create'],
      ...(o.capabilities ? { capabilities: o.capabilities } : {}),
      ...o.astera
    },
    ...o.top
  }
  await fs.writeFile(path.join(at, 'package.json'), JSON.stringify(pkg))
  await fs.writeFile(path.join(at, 'dist', 'plugin.js'), 'export default {}')
  return at
}

const FOLDER = 'my plugin 플러그인'
const body = (r: { body: unknown }): Record<string, unknown> => r.body as Record<string, unknown>
const listed = async (): Promise<Record<string, unknown>[]> => {
  const r = await manager.list()
  expect(r.status).toBe(200)
  return body(r).plugins as Record<string, unknown>[]
}
/** Where installed copies live (design P4): beside plugins.json, never as it. */
const installed = (): string => path.join(pluginsRoot(profile), 'installed')
const leftovers = async (): Promise<string[]> => [
  ...(await fs.readdir(pluginsRoot(profile)).catch(() => [])),
  ...(await fs.readdir(installed()).catch(() => []))
].filter((n) => n.startsWith('.'))

describe('inspect', () => {
  it('shows what a folder holds and asks for, before anything is installed', async () => {
    const src = await plugin(FOLDER)
    const r = await manager.inspect({ path: src })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({
      id: '@acme/astera-jira',
      name: '@acme/astera-jira',
      displayName: 'Jira',
      version: '1.0.0',
      apiVersion: '1',
      trust: 'trusted',
      entry: './dist/plugin.js',
      capabilities: [],
      permissions: ['jobs.read', 'jobs.create'],
      compatible: true
    })
    expect(await leftovers()).toEqual([])
  })

  it('says why a plugin will not run here, and what is installed under its id', async () => {
    // Every capability is served since plugin Phase 5: an older Host, which does not serve completion-check, stands in
    const older = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', capabilities: WITHOUT_CHECKS })
    const src = await plugin(FOLDER, { capabilities: ['completion-check'] })
    await older.install({ path: src, grant: [] })
    expect(await older.inspect({ path: src })).toMatchObject({
      status: 200,
      body: { compatible: false, reason: 'this Astera does not run completion-check plugins yet', installed: { version: '1.0.0', enabled: true } }
    })
  })

  it('refuses a folder in a layout a copy cannot keep, before anything is approved', async () => {
    const src = await plugin(FOLDER)
    await fs.mkdir(path.join(src, 'node_modules', '.pnpm'), { recursive: true })
    expect(await manager.inspect({ path: src })).toEqual({
      status: 400,
      body: { error: `cannot install from ${src}: node_modules/.pnpm is pnpm's isolated layout, which a copy cannot keep: bundle the plugin, or install its dependencies hoisted (node-linker=hoisted)` }
    })
  })

  it('refuses a relative path, a missing folder, a folder with no package.json and a broken manifest', async () => {
    expect(await manager.inspect({ path: 'relative/dir' })).toEqual({ status: 400, body: { error: 'plugins-inspect needs an absolute --path' } })
    expect(await manager.inspect({ path: 3 })).toEqual({ status: 400, body: { error: 'plugins-inspect needs an absolute --path' } })
    const missing = path.join(dir, 'nope')
    expect(await manager.inspect({ path: missing })).toEqual({ status: 400, body: { error: `not a folder on this machine: ${missing}` } })
    const empty = path.join(dir, 'empty')
    await fs.mkdir(empty)
    // With a code the app says in its own words (test matrix T17 screen check: the dev app showed this sentence in English)
    expect(await manager.inspect({ path: empty })).toEqual({ status: 400, body: { error: `no package.json in ${empty}`, code: 'PLUGIN_NO_PACKAGE' } })
    const broken = await plugin('broken')
    await fs.writeFile(path.join(broken, 'package.json'), '{ nope')
    expect(await manager.inspect({ path: broken })).toEqual({ status: 400, body: { error: `${path.join(broken, 'package.json')} is not JSON` } })
    const bad = await plugin('bad', { permissions: ['jobs.write'] })
    expect(body(await manager.inspect({ path: bad })).error).toMatch(/package\.json: astera\.permissions: jobs\.write is not a permission/)
    // A plugin's own mistake is the developer's to read: the Host's sentence, with no code
    expect(body(await manager.inspect({ path: bad })).code).toBeUndefined()
  })

  // Mac check 2026-12-08: a plugin folder whose dependencies were never installed (one from the repository, before npm ci)
  // installed and ran, then failed on its first connection. The copy is the folder, node_modules and all, so what is
  // missing there is missing in the copy: refused before anything is copied, with a code and the names
  it('refuses a folder whose dependencies are not in its node_modules, naming them', async () => {
    const src = await plugin('deps', { top: { dependencies: { pg: '^8.0.0', '@redis/client': '^1.0.0', there: '^1.0.0' }, optionalDependencies: { maybe: '^1.0.0' } } })
    const dep = async (name: string): Promise<void> => {
      await fs.mkdir(path.join(src, 'node_modules', name), { recursive: true })
      await fs.writeFile(path.join(src, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
    }
    await dep('there')
    const shown = await manager.inspect({ path: src })
    expect(shown.status).toBe(400)
    expect(body(shown)).toMatchObject({ code: 'PLUGIN_DEPENDENCIES_MISSING', reason: 'pg, @redis/client' })
    expect(body(shown).error).toBe(`cannot install from ${src}: pg, @redis/client are not in its node_modules: run npm ci or npm install in the folder first`)
    const r = await manager.install({ path: src, grant: ['jobs.read', 'jobs.create'] })
    expect(r.status).toBe(400)
    expect(body(r).code).toBe('PLUGIN_DEPENDENCIES_MISSING')
    expect(await listed()).toEqual([])
    // With them there, the same folder installs; an optional dependency may stay missing
    await dep('pg')
    await dep('@redis/client')
    expect((await manager.inspect({ path: src })).status).toBe(200)
    expect((await manager.install({ path: src, grant: ['jobs.read', 'jobs.create'] })).status).toBe(200)
  })

  // Test matrix T17 screen check: the folder a person picks by mistake is most often some other project, one with a
  // package.json that is no plugin. Said with a code, as no package.json at all is, so the app words it.
  it('says with a code that a package.json with no astera section is no plugin', async () => {
    const project = path.join(dir, 'project')
    await fs.mkdir(project)
    await fs.writeFile(path.join(project, 'package.json'), JSON.stringify({ name: 'some-app', version: '1.0.0' }))
    const r = await manager.inspect({ path: project })
    expect(r.status).toBe(400)
    expect(body(r).code).toBe('PLUGIN_NOT_A_PLUGIN')
    expect(body(r).error).toMatch(/astera is missing/)
  })

  // 2f final review: Windows PowerShell 5.1's `Set-Content -Encoding UTF8`, and older Notepad, start the file with a
  // byte order mark, which npm and Node's own JSON loading skip
  it('reads a package.json that starts with a byte order mark', async () => {
    const src = await plugin('bom')
    const file = path.join(src, 'package.json')
    await fs.writeFile(file, `﻿${await fs.readFile(file, 'utf8')}`)
    expect(await manager.inspect({ path: src })).toMatchObject({ status: 200, body: { name: '@acme/astera-jira' } })
  })
})

describe('install', () => {
  it('installs a copy with the full grant, enabled and stopped', async () => {
    const src = await plugin(FOLDER)
    const r = await manager.install({ path: src, grant: ['jobs.read', 'jobs.create'], expect: { name: '@acme/astera-jira', version: '1.0.0' } })
    expect(r.status).toBe(200)
    const dirOf = path.join(installed(), '@acme+astera-jira')
    expect(r.body).toEqual({
      id: '@acme/astera-jira',
      name: '@acme/astera-jira',
      displayName: 'Jira',
      version: '1.0.0',
      enabled: true,
      status: 'stopped',
      trust: 'trusted',
      capabilities: [],
      permissions: ['jobs.read', 'jobs.create'],
      requested: ['jobs.read', 'jobs.create'],
      installedAt: 1_000,
      installId: expect.stringMatching(/^[0-9a-f]{12}$/),
      dir: dirOf,
      source: { kind: 'folder', path: src },
      // PE-D part 1: the change's operation id and its health check ride on the answer, not on the plugin as listed
      operationId: expect.stringMatching(/^[0-9a-f]{12}$/),
      activation: 'checking'
    })
    expect(await fs.readFile(path.join(dirOf, 'dist', 'plugin.js'), 'utf8')).toBe('export default {}')
    const { operationId: _op, activation: _check, ...asListed } = body(r)
    expect(await listed()).toEqual([asListed])
    expect(await leftovers()).toEqual([])
  })

  it('grants a subset, and nothing at all', async () => {
    const src = await plugin(FOLDER)
    expect(body(await manager.install({ path: src, grant: ['jobs.read'] })).permissions).toEqual(['jobs.read'])
    expect(body(await manager.install({ path: src, grant: [] })).permissions).toEqual([])
  })

  it('refuses a grant the plugin did not ask for, and installs nothing', async () => {
    const src = await plugin(FOLDER)
    expect(await manager.install({ path: src, grant: ['jobs.read', 'runs.control'] })).toEqual({
      status: 400,
      body: { error: 'runs.control is not one the plugin asks for; it asks for: jobs.read, jobs.create' }
    })
    const none = await plugin('asks nothing', { name: 'quiet', permissions: [] })
    expect(body(await manager.install({ path: none, grant: ['jobs.read'] })).error).toBe(
      'jobs.read is not one the plugin asks for; it asks for: nothing'
    )
    expect(await listed()).toEqual([])
    expect(await leftovers()).toEqual([])
  })

  // Plugin Phase 3 N4: the events an event plugin is handed are what events.subscribe grants
  it('refuses an event plugin’s install whose grant leaves out events.subscribe, before anything is copied', async () => {
    const copied: string[] = []
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', copy: async (src) => void copied.push(src) })
    const src = await plugin(FOLDER, { capabilities: ['event'], permissions: ['events.subscribe', 'jobs.read'] })
    expect(await m.install({ path: src, grant: ['jobs.read'] })).toEqual({
      status: 400,
      body: { error: 'the event capability needs the events.subscribe permission' }
    })
    expect(copied).toEqual([])
    expect(await listed()).toEqual([])
    expect(await leftovers()).toEqual([])
  })

  // Final review m2: an app or SDK caller sends install without inspecting first; a refusal must not cost a copy.
  it('checks the folder before copying it', async () => {
    const copies: string[] = []
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      copy: async (from) => {
        copies.push(from)
      }
    })
    const src = await plugin(FOLDER)
    expect((await m.install({ path: src, grant: ['jobs.reed'] })).status).toBe(400)
    expect((await m.install({ path: src, grant: [], expect: { name: '@acme/astera-jira', version: '9.9.9' } })).status).toBe(409)
    const noEntry = await plugin('no entry', { astera: { entry: './missing.js' } })
    expect((await m.install({ path: noEntry, grant: [] })).status).toBe(400)
    const empty = path.join(dir, 'empty folder')
    await fs.mkdir(empty)
    expect((await m.install({ path: empty, grant: [] })).status).toBe(400)
    expect(copies).toEqual([])
  })

  it('refuses an install with no grant', async () => {
    const src = await plugin(FOLDER)
    for (const grant of [undefined, 'jobs.read', [3]])
      expect(await manager.install({ path: src, grant })).toEqual({
        status: 400,
        body: { error: 'plugins-install needs a grant: the permissions you approve, from those the plugin asks for' }
      })
    expect(await listed()).toEqual([])
  })

  it('refuses a malformed expect', async () => {
    const src = await plugin(FOLDER)
    expect(await manager.install({ path: src, grant: [], expect: 'x' })).toEqual({ status: 400, body: { error: 'expect must be { name, version }' } })
  })

  it('refuses a folder that changed after it was shown', async () => {
    const src = await plugin(FOLDER, { version: '1.0.1' })
    expect(await manager.install({ path: src, grant: [], expect: { name: '@acme/astera-jira', version: '1.0.0' } })).toEqual({
      status: 409,
      body: { error: 'the folder changed after it was shown: it now holds @acme/astera-jira@1.0.1; run the install again' }
    })
    expect(await listed()).toEqual([])
    expect(await leftovers()).toEqual([])
  })

  it('refuses an entry that is not a file in the plugin', async () => {
    const src = await plugin(FOLDER, { astera: { entry: './dist/missing.js' } })
    expect(await manager.install({ path: src, grant: [] })).toEqual({
      status: 400,
      body: { error: 'the entry ./dist/missing.js is not a file in the plugin' }
    })
    expect(await leftovers()).toEqual([])
  })

  it('refuses a relative path sent straight to the Host', async () => {
    expect(await manager.install({ path: 'my-plugin', grant: [] })).toEqual({ status: 400, body: { error: 'plugins-install needs an absolute --path' } })
  })

  it('leaves an earlier install as it was when a copy fails half way', async () => {
    const src = await plugin(FOLDER)
    await manager.install({ path: src, grant: ['jobs.read'] })
    await plugin(FOLDER, { version: '2.0.0' })
    const outside = path.join(dir, 'elsewhere')
    await fs.mkdir(outside)
    await fs.mkdir(path.join(src, 'node_modules', 'deep'), { recursive: true })
    await fs.symlink(outside, path.join(src, 'node_modules', 'deep', 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await manager.install({ path: src, grant: [] })).toEqual({
      status: 400,
      body: {
        error: `cannot install from ${src}: node_modules/deep/linked is a link that leads outside the plugin; bundle it or replace the link with a copy`
      }
    })
    expect(await listed()).toMatchObject([{ version: '1.0.0', permissions: ['jobs.read'] }])
    expect(await leftovers()).toEqual([])
    const pkg = JSON.parse(await fs.readFile(path.join(installed(), '@acme+astera-jira', 'package.json'), 'utf8'))
    expect(pkg.version).toBe('1.0.0')
  })

  it('replaces an earlier version, keeping it disabled, and asks the grant again', async () => {
    const src = await plugin(FOLDER)
    await manager.install({ path: src, grant: ['jobs.read', 'jobs.create'] })
    await manager.setEnabled('@acme/astera-jira', false)
    await plugin(FOLDER, { version: '1.1.0', permissions: ['jobs.read', 'jobs.create', 'runs.read'] })
    clock = 2_000
    const r = await manager.install({ path: src, grant: ['jobs.read'] })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ version: '1.1.0', enabled: false, status: 'disabled', permissions: ['jobs.read'], installedAt: 2_000, replaced: '1.0.0' })
    expect(await listed()).toHaveLength(1)
    expect(await leftovers()).toEqual([])
  })

  // Final review I2: an identity an update keeps and a removal does not, so the app can tell a plugin installed again
  // under the same id from an update, whenever it looks
  it('gives an install an id that an update keeps and a removal and install again does not', async () => {
    const src = await plugin(FOLDER)
    const first = body(await manager.install({ path: src, grant: [] })).installId
    expect(first).toMatch(/^[0-9a-f]{12}$/)
    await plugin(FOLDER, { version: '1.1.0' })
    expect(body(await manager.install({ path: src, grant: [] })).installId).toBe(first)
    expect(body(await manager.get('@acme/astera-jira')).installId).toBe(first)
    await manager.remove('@acme/astera-jira')
    const again = body(await manager.install({ path: src, grant: [] })).installId
    expect(again).toMatch(/^[0-9a-f]{12}$/)
    expect(again).not.toBe(first)
  })

  it('installs a plugin this Astera will not run, and says why', async () => {
    const newer = await plugin(FOLDER, { astera: { minAsteraVersion: '1.10.0' } })
    expect(await manager.install({ path: newer, grant: [] })).toMatchObject({
      status: 200,
      body: { status: 'incompatible', reason: 'the plugin needs Astera 1.10.0 or newer; this is 1.5.0' }
    })
    const api3 = await plugin('api three', { name: 'api-three', astera: { apiVersion: '3' } })
    expect(body(await manager.install({ path: api3, grant: [] }))).toMatchObject({ status: 'incompatible', reason: 'this Astera speaks Plugin API 1, 2; the plugin needs 3' })
  })

  it('finishes two installs started together, keeping both', async () => {
    const a = await plugin('a', { name: 'plugin-a' })
    const b = await plugin('b', { name: 'plugin-b' })
    const [ra, rb] = await Promise.all([manager.install({ path: a, grant: [] }), manager.install({ path: b, grant: [] })])
    expect([ra.status, rb.status]).toEqual([200, 200])
    expect((await listed()).map((p) => p.id)).toEqual(['plugin-a', 'plugin-b'])
  })
})

// Plugin Phase 4, the 4a review's I4: a job source's list must not wait behind an npm install
describe('a plugin that declares agents', () => {
  const mock = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] } }
  const echo = { id: 'echo', name: 'Echo Adapter', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }
  const agents = (folder: string, name: string, list: unknown[], displayName = name): Promise<string> =>
    plugin(folder, {
      name,
      permissions: ['agents.register'],
      astera: { apiVersion: '2', entry: undefined, contributes: { agents: list } },
      top: { displayName, engines: { astera: '>=1.5.12' } }
    })
  beforeEach(() => {
    manager = createPluginManager({ profileDir: profile, hostVersion: '1.5.12', now: () => clock })
  })

  it('shows its agents whole before it is approved', async () => {
    const src = await agents('mock agents', '@acme/mock-agents', [mock])
    const r = body(await manager.inspect({ path: src }))
    expect(r).toMatchObject({ trust: 'trusted', permissions: ['agents.register'], compatible: true })
    expect((r.contributes as { agents: unknown[] }).agents).toEqual([mock])
  })

  it('is refused when another installed plugin already adds an agent that runs the same program, naming it', async () => {
    const first = await agents('mock agents', '@acme/mock-agents', [mock], 'Mock Agents')
    expect((await manager.install({ path: first, grant: ['agents.register'] })).status).toBe(200)
    const second = await agents('other agents', '@other/agents', [{ ...mock, id: 'other', acp: { args: ['--acp'] } }])
    expect(await manager.install({ path: second, grant: ['agents.register'] })).toEqual({
      status: 400,
      body: { error: 'astera.contributes.agents: other runs mock-agent, which Mock Agents already adds', code: 'PLUGIN_AGENT_TAKEN', program: 'mock-agent', plugin: 'Mock Agents' }
    })
    // Its own update compares with nothing of its own
    const update = await agents('mock agents', '@acme/mock-agents', [{ ...mock, acp: { args: ['acp', '--x'] } }], 'Mock Agents')
    expect((await manager.install({ path: update, grant: ['agents.register'] })).status).toBe(200)
  })

  it('is refused when an agent script is not a file in the plugin', async () => {
    const src = await agents('echo adapter', '@acme/echo', [echo])
    expect(await manager.install({ path: src, grant: ['agents.register'] })).toEqual({
      status: 400,
      body: { error: 'the script dist/echo.mjs of agent echo is not a file in the plugin' }
    })
    await fs.writeFile(path.join(src, 'dist', 'echo.mjs'), '')
    expect((await manager.install({ path: src, grant: ['agents.register'] })).status).toBe(200)
  })
})

// Provider plugin SDK: the Host's list of declared agents follows every change of the registry and of Safe Mode
describe('onListChanged', () => {
  it('is told after an install, a turn off and on, Safe Mode on and off, and a removal', async () => {
    let told = 0
    manager = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', now: () => clock, onListChanged: () => told++ })
    const src = await plugin(FOLDER)
    const steps: [string, () => Promise<unknown>][] = [
      ['install', () => manager.install({ path: src, grant: [] })],
      ['off', () => manager.setEnabled('@acme/astera-jira', false)],
      ['on', () => manager.setEnabled('@acme/astera-jira', true)],
      ['safe mode on', () => manager.safeMode({ on: true })],
      ['safe mode off', () => manager.safeMode({ on: false })],
      ['remove', () => manager.remove('@acme/astera-jira')]
    ]
    for (const [step, run] of steps) {
      const before = told
      await run()
      expect(told, step).toBeGreaterThan(before)
    }
    // A change that changes nothing tells nothing
    const before = told
    await manager.safeMode({ on: false })
    expect(told).toBe(before)
  })
})

// Provider plugin SDK §8 and the plan's decision 7: a plugin whose agents are in use is not taken away under them; a
// person may ask to end its chats and terminals first, never the work an agent is doing for a Task
describe('a plugin whose agents are in use', () => {
  type Use = { sessions: { id: string; title: string; kind: 'chat' | 'terminal'; agent: string }[]; busy: string[] }
  const ID = '@acme/astera-jira'
  const CHAT = { id: 'chat_1', title: 'Mock chat', kind: 'chat' as const, agent: `${ID}:mock` }
  let use: Use
  let ended: string[]
  let asked: string[]
  beforeEach(() => {
    use = { sessions: [CHAT], busy: [] }
    ended = []
    asked = []
    manager = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      now: () => clock,
      agentsInUse: async (id) => (asked.push(id), use),
      endAgentSessions: async (ids) => {
        ended.push(...ids)
        use = { sessions: use.sessions.filter((s) => !ids.includes(s.id)), busy: use.busy }
      }
    })
  })
  const inUse = (sessions: Use['sessions'], busy: string[] = []) => ({ code: 'PLUGIN_AGENT_IN_USE', sessions, busy })

  it('is not removed while a chat of its agents runs, saying which; asked to end it, ends it and removes the plugin', async () => {
    expect((await manager.install({ path: await plugin(FOLDER), grant: [] })).status).toBe(200)
    const r = await manager.remove(ID)
    expect(r.status).toBe(409)
    expect(body(r)).toMatchObject(inUse([CHAT]))
    expect(String(body(r).error)).toBe(`${ID}'s agents are in use by Mock chat; end them, or run it again with --end-sessions to end them first`)
    expect((await listed()).map((p) => p.id)).toEqual([ID])
    expect(ended).toEqual([])
    expect(body(await manager.remove(ID, { endSessions: true }))).toMatchObject({ id: ID, removed: true })
    expect(ended).toEqual(['chat_1'])
    expect(asked).toEqual([ID, ID])
  })

  it('is refused while an agent of it works on a Task, even asked to end its sessions, and ends nothing', async () => {
    expect((await manager.install({ path: await plugin(FOLDER), grant: [] })).status).toBe(200)
    use = { sessions: [CHAT], busy: ['Fix the login'] }
    const r = await manager.remove(ID, { endSessions: true })
    expect(r.status).toBe(409)
    expect(body(r)).toMatchObject(inUse([CHAT], ['Fix the login']))
    expect(String(body(r).error)).toBe(`${ID}'s agents are working on Fix the login; wait until that work ends`)
    expect(ended).toEqual([])
    expect((await listed()).map((p) => p.id)).toEqual([ID])
  })

  it('is not turned off or updated while in use, and is once asked to end its sessions', async () => {
    const src = await plugin(FOLDER)
    expect((await manager.install({ path: src, grant: [] })).status).toBe(200)
    expect(body(await manager.setEnabled(ID, false))).toMatchObject(inUse([CHAT]))
    expect((await listed())[0]).toMatchObject({ enabled: true })
    expect(body(await manager.setEnabled(ID, false, { endSessions: true }))).toMatchObject({ enabled: false, changed: true })
    expect(ended).toEqual(['chat_1'])
    // Turning it on asks nothing
    use = { sessions: [CHAT], busy: [] }
    expect((await manager.setEnabled(ID, true)).status).toBe(200)
    const update = await plugin(FOLDER, { version: '1.1.0' })
    expect(body(await manager.install({ path: update, grant: [] }))).toMatchObject(inUse([CHAT]))
    expect((await listed())[0]).toMatchObject({ version: '1.0.0' })
    expect((await manager.install({ path: update, grant: [], endSessions: true })).status).toBe(200)
    expect((await listed())[0]).toMatchObject({ version: '1.1.0' })
    expect(ended).toEqual(['chat_1', 'chat_1'])
  })

  // astera plugins dev reinstalls on every save: the developer's own chats of its agents end, as its removal ends them, and
  // a Task one of them works on still holds it
  it('ends the chats of its agents for a reinstall by astera plugins dev, and waits for its Task work', async () => {
    const src = await plugin(FOLDER)
    expect((await manager.install({ path: src, grant: [], dev: true })).status).toBe(200)
    expect((await manager.install({ path: src, grant: [], dev: true })).status).toBe(200)
    expect(ended).toEqual(['chat_1'])
    use = { sessions: [], busy: ['Fix the login'] }
    expect(body(await manager.install({ path: src, grant: [], dev: true }))).toMatchObject(inUse([], ['Fix the login']))
  })

  it('asks nothing of a plugin installed for the first time', async () => {
    expect((await manager.install({ path: await plugin(FOLDER), grant: [] })).status).toBe(200)
    expect(asked).toEqual([])
  })

  // Settings' removal shows what uses its agents in the dialog that asks (the approved mockup), read before it asks
  it('says what uses its agents in its own answer, and nothing there when nothing does', async () => {
    expect((await manager.install({ path: await plugin(FOLDER), grant: [] })).status).toBe(200)
    expect(body(await manager.get(ID)).agentsInUse).toEqual({ sessions: [CHAT], busy: [] })
    use = { sessions: [], busy: [] }
    expect(body(await manager.get(ID))).not.toHaveProperty('agentsInUse')
  })
})

describe('listNow', () => {
  it('answers what list answers while a change is under way', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let hold = false
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      now: () => clock,
      copy: async (src, dest) => {
        if (hold) await held
        await fs.cp(src, dest, { recursive: true })
      }
    })
    expect((await m.install({ path: await plugin(FOLDER), grant: ['jobs.read'] })).status).toBe(200)
    hold = true
    const installing = m.install({ path: await plugin('second', { name: '@acme/astera-linear' }), grant: ['jobs.read'] })
    const now = await m.listNow()
    expect(now.status).toBe(200)
    expect((body(now).plugins as Array<{ id: string }>).map((p) => p.id)).toEqual(['@acme/astera-jira'])
    // PE-D part 1: an install's copy runs beside the global queue, so a queued list answers during it too
    const queued = await m.list()
    expect((body(queued).plugins as Array<{ id: string }>).map((p) => p.id)).toEqual(['@acme/astera-jira'])
    release()
    expect((await installing).status).toBe(200)
    expect(((await m.listNow()).body as { plugins: unknown[] }).plugins).toHaveLength(2)
  })
})

describe('a plugin named like the Host’s own files', () => {
  it('installs and removes beside plugins.json and the shared folders without touching them', async () => {
    const root = pluginsRoot(profile)
    // What 2b and 2c keep for every plugin, standing in for them here.
    for (const shared of ['logs', 'settings', 'secrets']) {
      await fs.mkdir(path.join(root, shared), { recursive: true })
      await fs.writeFile(path.join(root, shared, 'keep'), shared)
    }
    for (const name of ['plugins.json', 'logs', 'settings', 'secrets', 'installed']) {
      const src = await plugin(`named ${name}`, { name })
      expect((await manager.install({ path: src, grant: [] })).status, name).toBe(200)
    }
    expect((await listed()).map((p) => p.id).sort()).toEqual(['installed', 'logs', 'plugins.json', 'secrets', 'settings'])
    for (const name of ['logs', 'settings', 'secrets']) expect((await manager.remove(name)).status).toBe(200)
    for (const shared of ['logs', 'settings', 'secrets']) expect(await fs.readFile(path.join(root, shared, 'keep'), 'utf8')).toBe(shared)
    expect((await listed()).map((p) => p.id).sort()).toEqual(['installed', 'plugins.json'])
  })
})

describe('a plugin whose installed copy cannot be read', () => {
  it('lists as incompatible and says so', async () => {
    const src = await plugin(FOLDER)
    await manager.install({ path: src, grant: [] })
    await fs.rm(path.join(installed(), '@acme+astera-jira', 'package.json'))
    expect(await listed()).toMatchObject([
      { id: '@acme/astera-jira', version: '1.0.0', status: 'incompatible', reason: expect.stringMatching(/^the installed copy cannot be read: no package\.json in /) }
    ])
  })
})

describe('get, enable, disable, remove', () => {
  beforeEach(async () => {
    await manager.install({ path: await plugin(FOLDER), grant: ['jobs.read'] })
  })

  it('gets one plugin', async () => {
    expect(await manager.get('@acme/astera-jira')).toMatchObject({ status: 200, body: { id: '@acme/astera-jira', status: 'stopped' } })
  })

  it('disables and enables, saying when nothing changed', async () => {
    expect(await manager.setEnabled('@acme/astera-jira', false)).toMatchObject({ status: 200, body: { enabled: false, status: 'disabled', changed: true } })
    expect(await manager.setEnabled('@acme/astera-jira', false)).toMatchObject({ status: 200, body: { changed: false } })
    expect(await manager.setEnabled('@acme/astera-jira', true)).toMatchObject({ status: 200, body: { enabled: true, status: 'stopped', changed: true } })
    expect(await listed()).toMatchObject([{ enabled: true }])
  })

  it('removes the folder and the record', async () => {
    // Its log goes too, the rotated generation with it: nothing can read it once the plugin is gone (2b smoke).
    const log = path.join(pluginsRoot(profile), 'logs', '@acme+astera-jira.log')
    await fs.mkdir(path.dirname(log), { recursive: true })
    await fs.writeFile(log, 'x\n')
    await fs.writeFile(`${log}.1`, 'y\n')
    expect(await manager.remove('@acme/astera-jira')).toEqual({ status: 200, body: { id: '@acme/astera-jira', version: '1.0.0', removed: true, deletedSecrets: [] } })
    expect(await fs.readdir(path.dirname(log))).toEqual([])
    expect(await listed()).toEqual([])
    expect(await fs.readdir(pluginsRoot(profile))).toEqual(['installed', 'logs', 'plugins.json'])
    expect(await fs.readdir(installed())).toEqual([])
  })

  it('answers 404 for an id that is not installed, and 400 for no id', async () => {
    expect(await manager.get('nope')).toEqual({ status: 404, body: { error: 'no plugin nope is installed' } })
    expect(await manager.setEnabled('nope', true)).toEqual({ status: 404, body: { error: 'no plugin nope is installed' } })
    expect(await manager.remove('nope')).toEqual({ status: 404, body: { error: 'no plugin nope is installed' } })
    expect(await manager.get(undefined)).toEqual({ status: 400, body: { error: 'plugins-get needs --id' } })
    expect(await manager.setEnabled('', true)).toEqual({ status: 400, body: { error: 'plugins-enable needs --id' } })
    expect(await manager.setEnabled(3, false)).toEqual({ status: 400, body: { error: 'plugins-disable needs --id' } })
    expect(await manager.remove(undefined)).toEqual({ status: 400, body: { error: 'plugins-remove needs --id' } })
  })
})

// Phase 2 remaining (Plugin Inspector): a plugin's calls ride on plugins-get only, so the list main watches does not
// change with every call
describe('plugins-get calls', () => {
  it('answers the call counts with one plugin, never in the list', async () => {
    const forgotten: string[] = []
    const calls = { of: (id: string): PluginCallCounts => (id === '@acme/astera-jira' ? { 'jobs-list': { ok: 3, refused: 1 } } : {}), forget: (id: string) => void forgotten.push(id) }
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', now: () => clock, calls })
    await m.install({ path: await plugin(FOLDER), grant: ['jobs.read'] })
    expect((await m.get('@acme/astera-jira')).body).toMatchObject({ calls: { 'jobs-list': { ok: 3, refused: 1 } } })
    const list = (await m.list()).body as { plugins: Record<string, unknown>[] }
    expect(list.plugins[0]).not.toHaveProperty('calls')
    // A plugin removed takes its counts along: one installed again starts from none
    await m.remove('@acme/astera-jira')
    expect(forgotten).toEqual(['@acme/astera-jira'])
  })
})

describe('a folder Windows will not let go of for a moment', () => {
  const eperm = (): NodeJS.ErrnoException => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })

  it('moves it once the scanner lets go', async () => {
    let refusals = 2
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      renameWaitsMs: [0, 0, 0],
      rename: async (from, to) => {
        if (refusals > 0) {
          refusals -= 1
          throw eperm()
        }
        await fs.rename(from, to)
      }
    })
    expect((await m.install({ path: await plugin(FOLDER), grant: [] })).status).toBe(200)
    expect(refusals).toBe(0)
  })

  it('says so, naming the folder, when an update cannot put the earlier copy back', async () => {
    const src = await plugin(FOLDER)
    await manager.install({ path: src, grant: [] })
    await plugin(FOLDER, { version: '2.0.0' })
    let moved = 0
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      renameWaitsMs: [0, 0],
      // The earlier copy steps aside; after that nothing moves.
      rename: async (from, to) => {
        if (moved > 0) throw eperm()
        moved += 1
        await fs.rename(from, to)
      }
    })
    const r = await m.install({ path: src, grant: [] })
    expect(r.status).toBe(500)
    const error = body(r).error as string
    expect(error).toMatch(/^EPERM: operation not permitted, rename/)
    expect(error).toMatch(/the earlier copy could not be put back: it is in .*\.retired-@acme\+astera-jira-[0-9a-f]{12}/)
    expect(await fs.readdir(installed())).toEqual([expect.stringMatching(/^\.retired-@acme\+astera-jira-[0-9a-f]{12}$/)])
  })
})

// Final review m3: a Host that stopped half way through a change leaves its working folders behind.
describe('what a Host that stopped half way left behind', () => {
  it('is cleared before the next change: a copy that stepped aside comes back, the rest goes', async () => {
    await manager.install({ path: await plugin(FOLDER), grant: [] })
    await manager.install({ path: await plugin('other', { name: 'astera-other' }), grant: [] })
    // Stopped between the two moves of an update: the only copy of one plugin is in its retired folder.
    await fs.rename(path.join(installed(), '@acme+astera-jira'), path.join(installed(), '.retired-@acme+astera-jira-0123456789ab'))
    // And an older retired copy of a plugin whose new copy did land, and a staging folder.
    await fs.mkdir(path.join(installed(), '.retired-astera-other-ba9876543210'))
    await fs.mkdir(path.join(installed(), '.staging-deadbeef0000', 'dist'), { recursive: true })
    // And a removal that stopped after its record was gone: nothing names that copy any more.
    await fs.mkdir(path.join(installed(), '.retired-astera-gone-111111111111'))
    const next = createPluginManager({ profileDir: profile, hostVersion: '1.5.0' })
    expect(((await next.list()).body as { plugins: { id: string; status: string }[] }).plugins).toEqual([
      expect.objectContaining({ id: '@acme/astera-jira', status: 'stopped' }),
      expect.objectContaining({ id: 'astera-other', status: 'stopped' })
    ])
    expect(await leftovers()).toEqual([])
    expect((await fs.readdir(installed())).sort()).toEqual(['@acme+astera-jira', 'astera-other'])
  })

  // PE-D part 1: the previous copy's folder, and a check a Host never finished
  const JIRA = '@acme+astera-jira'
  const versionIn = async (folder: string): Promise<string> => (JSON.parse(await fs.readFile(path.join(installed(), folder, 'package.json'), 'utf8')) as { version: string }).version
  /** Puts `src` (a plugin folder) at installed/<name>. */
  const placeAt = async (src: string, name: string): Promise<void> => {
    await fs.mkdir(installed(), { recursive: true })
    await fs.cp(src, path.join(installed(), name), { recursive: true })
  }
  const jiraRecord = (over: Partial<PluginRecord> = {}): PluginRecord => ({
    id: '@acme/astera-jira',
    version: '1.0.0',
    folder: JIRA,
    enabled: true,
    granted: [],
    installedAt: 1_000,
    source: { kind: 'folder', path: '/x' },
    ...over
  })

  // Review Focus 1
  it('a Host killed after the earlier copy stepped aside as previous and before the new one moved in finds the record copy in place', async () => {
    await placeAt(await plugin('v1', { version: '1.0.0' }), `.previous-${JIRA}`)
    await writeRegistry(pluginsRoot(profile), [jiraRecord()])
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0' }).list()
    expect(await versionIn(JIRA)).toBe('1.0.0')
    expect(existsSync(path.join(installed(), `.previous-${JIRA}`))).toBe(false)
  })

  it('a Host killed after the new copy moved in and before its record was written finds the record copy back', async () => {
    await placeAt(await plugin('v2', { version: '1.1.0' }), JIRA)
    await placeAt(await plugin('v1', { version: '1.0.0' }), `.previous-${JIRA}`)
    await writeRegistry(pluginsRoot(profile), [jiraRecord()])
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0' }).list()
    expect(await versionIn(JIRA)).toBe('1.0.0')
    expect((await fs.readdir(installed())).sort()).toEqual([JIRA])
  })

  it('a leftover .previous folder no record names goes', async () => {
    await placeAt(await plugin('v1', { version: '1.0.0' }), '.previous-astera-gone')
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0' }).list()
    expect(existsSync(path.join(installed(), '.previous-astera-gone'))).toBe(false)
  })

  it('a record whose .previous folder is gone loses previous', async () => {
    await placeAt(await plugin('v2', { version: '1.1.0' }), JIRA)
    await writeRegistry(pluginsRoot(profile), [
      jiraRecord({ version: '1.1.0', previous: { version: '1.0.0', source: { kind: 'folder', path: '/x' }, granted: [], installedAt: 1 } })
    ])
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0' }).list()
    expect((await readRegistry(pluginsRoot(profile)))[0].previous).toBeUndefined()
  })

  it('a Host started with a copy under check checks it again and rolls back when it fails', async () => {
    await placeAt(await plugin('v2', { version: '1.1.0' }), JIRA)
    await placeAt(await plugin('v1', { version: '1.0.0' }), `.previous-${JIRA}`)
    await writeRegistry(pluginsRoot(profile), [
      jiraRecord({
        version: '1.1.0',
        activation: { state: 'checking', since: 1, operationId: 'op-before' },
        previous: { version: '1.0.0', source: { kind: 'folder', path: '/x' }, granted: [], installedAt: 1 }
      })
    ])
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime, checkMs: 50 })
    await m.startAll()
    expect(rt.calls).toContain('start @acme/astera-jira')
    m.runtimeChanged('@acme/astera-jira', 'failed', 'boom')
    await waitFor(async () => expect((await readRegistry(pluginsRoot(profile)))[0].version).toBe('1.0.0'))
    expect(await versionIn(JIRA)).toBe('1.0.0')
  })

  // Review Focus 4
  it('a Host restarted while a restored copy is checking checks it again, and a failure leaves it failed', async () => {
    await placeAt(await plugin('v1', { version: '1.0.0' }), JIRA)
    await writeRegistry(pluginsRoot(profile), [
      jiraRecord({ activation: { state: 'checking', since: 1, operationId: 'op-restored' }, rolledBack: { from: '1.1.0', to: '1.0.0', reason: 'boom', at: 1 } })
    ])
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime, checkMs: 50 })
    await m.startAll()
    m.runtimeChanged('@acme/astera-jira', 'failed', 'boom again')
    await waitFor(async () => expect((await readRegistry(pluginsRoot(profile)))[0].activation).toBeUndefined())
    expect((await readRegistry(pluginsRoot(profile)))[0].version).toBe('1.0.0')
    expect(await versionIn(JIRA)).toBe('1.0.0')
  })
})

describe('a file system that refuses', () => {
  it('answers 500 with what the system said, instead of throwing at the Host', async () => {
    // A file where the plugins folder belongs: the install cannot make it.
    await fs.writeFile(pluginsRoot(profile), 'not a folder')
    const r = await manager.install({ path: await plugin(FOLDER), grant: [] })
    expect(r.status).toBe(500)
    expect(body(r).error).toEqual(expect.any(String))
  })
})

describe('a plugins.json broken by hand', () => {
  it('answers 500 naming the file, and refuses every change without writing', async () => {
    const root = pluginsRoot(profile)
    await fs.mkdir(root, { recursive: true })
    const file = path.join(root, 'plugins.json')
    await fs.writeFile(file, '{ broken')
    const list = await manager.list()
    expect(list.status).toBe(500)
    expect(body(list).error).toContain(file)
    const src = await plugin(FOLDER)
    expect((await manager.install({ path: src, grant: [] })).status).toBe(500)
    expect((await manager.setEnabled('@acme/astera-jira', false)).status).toBe(500)
    expect((await manager.remove('@acme/astera-jira')).status).toBe(500)
    expect((await manager.inspect({ path: src })).status).toBe(500)
    expect(await fs.readFile(file, 'utf8')).toBe('{ broken')
    expect(await leftovers()).toEqual([])
  })
})

/** A runtime that records what it was asked, with a status per id the test sets. */
const fakeRuntime = () => {
  const calls: string[] = []
  const launches: PluginLaunch[] = []
  const statuses = new Map<string, PluginRunStatus>()
  const runtime: Pick<PluginRuntime, 'start' | 'restart' | 'stop' | 'status' | 'forget'> = {
    start: (p) => {
      calls.push(`start ${p.id}`)
      launches.push(p)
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
    forget: async (folder) => void calls.push(`forget ${folder}`)
  }
  return { runtime, calls, launches, statuses }
}

describe('with a runtime (plugin runtime design P11)', () => {
  const withRuntime = (rt: ReturnType<typeof fakeRuntime>, capabilities?: readonly string[]) =>
    createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime, ...(capabilities ? { capabilities } : {}) })

  it('starts an enabled, compatible plugin when it is installed, with where it runs and what it was granted', async () => {
    const rt = fakeRuntime()
    const m = withRuntime(rt)
    const r = await m.install({ path: await plugin(FOLDER), grant: ['jobs.read'] })
    expect(rt.calls).toEqual(['start @acme/astera-jira'])
    const dirOf = path.join(installed(), '@acme+astera-jira')
    expect(rt.launches[0]).toEqual({
      id: '@acme/astera-jira',
      version: '1.0.0',
      folder: '@acme+astera-jira',
      dir: dirOf,
      entry: path.join(dirOf, 'dist', 'plugin.js'),
      granted: ['jobs.read'],
      capabilities: [],
      settings: {},
      redact: []
    })
    expect(r.body).toMatchObject({ status: 'running', pid: 7 })
  })

  // Batch C design §1a: what Host code set in the status bar rides on the row, so an app that connects later shows it
  it("lists a running plugin's status texts on its row", async () => {
    const rt = fakeRuntime()
    const m = withRuntime(rt)
    await m.install({ path: await plugin(FOLDER), grant: ['jobs.read'] })
    rt.statuses.set('@acme/astera-jira', { status: 'running', pid: 7, statusText: { count: 'GitLab 2' } })
    expect(await m.list()).toMatchObject({ body: { plugins: [{ status: 'running', statusText: { count: 'GitLab 2' } }] } })
    rt.statuses.set('@acme/astera-jira', { status: 'running', pid: 7 })
    const list = (await m.list()).body as { plugins: Record<string, unknown>[] }
    expect(list.plugins[0]).not.toHaveProperty('statusText')
  })

  // Plugin Phase 3: this Astera runs event plugins
  it('starts an event plugin, with its capability in the launch', async () => {
    const rt = fakeRuntime()
    const src = await plugin(FOLDER, { capabilities: ['event'], permissions: ['events.subscribe'] })
    await withRuntime(rt).install({ path: src, grant: ['events.subscribe'] })
    expect(rt.calls).toEqual(['start @acme/astera-jira'])
    expect(rt.launches[0]).toMatchObject({ capabilities: ['event'], granted: ['events.subscribe'] })
  })

  // Plugin Phase 4 J1, J2: a job source runs, and asks for no permission
  it('starts a job-source plugin that asks for no permission, with its capability in the launch', async () => {
    const rt = fakeRuntime()
    const src = await plugin(FOLDER, { capabilities: ['job-source'], permissions: [] })
    await withRuntime(rt).install({ path: src, grant: [] })
    expect(rt.calls).toEqual(['start @acme/astera-jira'])
    expect(rt.launches[0]).toMatchObject({ capabilities: ['job-source'], granted: [] })
  })

  // Plugin Phase 3c: this Astera runs notification plugins
  it('starts a notification plugin, with its capability in the launch', async () => {
    const rt = fakeRuntime()
    const src = await plugin(FOLDER, { capabilities: ['notification'], permissions: ['events.subscribe'] })
    await withRuntime(rt).install({ path: src, grant: ['events.subscribe'] })
    expect(rt.calls).toEqual(['start @acme/astera-jira'])
    expect(rt.launches[0]).toMatchObject({ capabilities: ['notification'] })
  })

  // Final review M7: an Astera that did not run event plugins (1.4.12, 1.4.13) installed one with any grant
  it('holds back an event plugin whose grant leaves out events.subscribe, and says how to fix it', async () => {
    const rt = fakeRuntime()
    const m = withRuntime(rt)
    const src = await plugin(FOLDER, { capabilities: ['event'], permissions: ['events.subscribe', 'jobs.read'] })
    await m.install({ path: src, grant: ['events.subscribe', 'jobs.read'] })
    const file = path.join(pluginsRoot(profile), 'plugins.json')
    const registry = JSON.parse(await fs.readFile(file, 'utf8')) as { plugins: { granted: string[] }[] }
    registry.plugins[0].granted = ['jobs.read']
    await fs.writeFile(file, JSON.stringify(registry))
    const again = fakeRuntime()
    const later = withRuntime(again)
    await later.startAll()
    expect(again.calls).toEqual([])
    const reason = 'the event capability needs the events.subscribe permission, which it was not granted: install it again and grant it'
    expect(body(await later.get('@acme/astera-jira'))).toMatchObject({ status: 'stopped', reason })
    expect(body(await later.doctor('@acme/astera-jira')).checks).toContainEqual({ name: 'permissions', ok: false, detail: reason })
  })

  it('does not start a plugin this Astera will not run', async () => {
    const rt = fakeRuntime()
    await withRuntime(rt, WITHOUT_CHECKS).install({ path: await plugin(FOLDER, { capabilities: ['completion-check'] }), grant: [] })
    expect(rt.calls).toEqual([])
  })

  it('stops a running copy before an update moves its folder, and starts the new one', async () => {
    const rt = fakeRuntime()
    const m = withRuntime(rt)
    const src = await plugin(FOLDER)
    await m.install({ path: src, grant: [] })
    await plugin(FOLDER, { version: '1.1.0' })
    await m.install({ path: src, grant: [] })
    expect(rt.calls).toEqual(['start @acme/astera-jira', 'stop @acme/astera-jira', 'start @acme/astera-jira'])
    expect(rt.launches[1].version).toBe('1.1.0')
  })

  it('starts the earlier copy again when an update fails after stopping it', async () => {
    const rt = fakeRuntime()
    const m = withRuntime(rt)
    const src = await plugin(FOLDER)
    await m.install({ path: src, grant: [] })
    await plugin(FOLDER, { version: '2.0.0' })
    let moved = 0
    const failing = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      runtime: rt.runtime,
      renameWaitsMs: [],
      rename: async (from, to) => {
        // The earlier copy steps aside and comes back; the new copy never lands.
        if (moved === 1) {
          moved += 1
          throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
        }
        moved += 1
        await fs.rename(from, to)
      }
    })
    expect((await failing.install({ path: src, grant: [] })).status).toBe(500)
    expect(rt.calls).toEqual(['start @acme/astera-jira', 'stop @acme/astera-jira', 'start @acme/astera-jira'])
    expect(rt.launches[1].version).toBe('1.0.0')
  })

  it('stops on disable, starts on enable, and starts a failed plugin again on enable', async () => {
    const rt = fakeRuntime()
    const m = withRuntime(rt)
    await m.install({ path: await plugin(FOLDER), grant: [] })
    expect(await m.setEnabled('@acme/astera-jira', false)).toMatchObject({ body: { status: 'disabled', changed: true } })
    expect(await m.setEnabled('@acme/astera-jira', true)).toMatchObject({ body: { status: 'running', changed: true } })
    rt.statuses.set('@acme/astera-jira', { status: 'failed', reason: 'activate threw: x' })
    expect(await m.list()).toMatchObject({ body: { plugins: [{ status: 'failed', reason: 'activate threw: x' }] } })
    expect(await m.setEnabled('@acme/astera-jira', true)).toMatchObject({ body: { status: 'running', changed: true, restarted: true } })
    expect(rt.calls).toEqual(['start @acme/astera-jira', 'stop @acme/astera-jira', 'start @acme/astera-jira', 'restart @acme/astera-jira'])
  })

  it('stops a plugin before removing it', async () => {
    const rt = fakeRuntime()
    const m = withRuntime(rt)
    await m.install({ path: await plugin(FOLDER), grant: [] })
    await m.remove('@acme/astera-jira')
    // Its log is let go of before it is deleted (2b final review M2).
    expect(rt.calls).toEqual(['start @acme/astera-jira', 'stop @acme/astera-jira', 'forget @acme+astera-jira'])
  })

  it('starts every enabled, compatible plugin at the Host’s start', async () => {
    await manager.install({ path: await plugin('a', { name: 'plugin-a' }), grant: [] })
    await manager.install({ path: await plugin('b', { name: 'plugin-b' }), grant: [] })
    await manager.install({ path: await plugin('c', { name: 'plugin-c', capabilities: ['completion-check'] }), grant: [] })
    await manager.setEnabled('plugin-b', false)
    const rt = fakeRuntime()
    await withRuntime(rt, WITHOUT_CHECKS).startAll()
    expect(rt.calls).toEqual(['start plugin-a'])
  })

  it('shows a plugin the runtime has not seen as stopped', async () => {
    const rt = fakeRuntime()
    await manager.install({ path: await plugin(FOLDER), grant: [] })
    expect(await withRuntime(rt).list()).toMatchObject({ body: { plugins: [{ status: 'stopped' }] } })
  })
})

describe('logs and doctor', () => {
  const logFile = (folder: string): string => path.join(pluginsRoot(profile), 'logs', `${folder}.log`)

  it('reads the tail of a plugin’s log, the rotated generation first', async () => {
    await manager.install({ path: await plugin(FOLDER), grant: [] })
    expect(await manager.logs('@acme/astera-jira', undefined)).toEqual({
      status: 200,
      body: { id: '@acme/astera-jira', file: logFile('@acme+astera-jira'), lines: [] }
    })
    await fs.mkdir(path.dirname(logFile('@acme+astera-jira')), { recursive: true })
    await fs.writeFile(`${logFile('@acme+astera-jira')}.1`, 'old 1\nold 2\n')
    await fs.writeFile(logFile('@acme+astera-jira'), 'new 1\n\nnew 2\n')
    expect((await manager.logs('@acme/astera-jira', undefined)).body).toMatchObject({ lines: ['old 1', 'old 2', 'new 1', 'new 2'] })
    expect((await manager.logs('@acme/astera-jira', 2)).body).toMatchObject({ lines: ['new 1', 'new 2'] })
    expect((await manager.logs('@acme/astera-jira', '3')).body).toMatchObject({ lines: ['old 2', 'new 1', 'new 2'] })
    for (const bad of [0, 1001, 2.5, 'x', -1])
      expect(await manager.logs('@acme/astera-jira', bad)).toEqual({ status: 400, body: { error: 'plugins-logs --lines must be a whole number from 1 to 1000' } })
    expect((await manager.logs('nope', undefined)).status).toBe(404)
  })

  // Phase 2 gate, spec E3 "audit": the Host's and the app's files, read together, for a plugin removed long ago too
  it('answers the audit log, both files merged by time, of one plugin or all, whether or not it is installed', async () => {
    const root = pluginsRoot(profile)
    await fs.mkdir(root, { recursive: true })
    const line = (e: object): string => `${JSON.stringify(e)}\n`
    await fs.writeFile(
      path.join(root, 'audit.jsonl'),
      line({ at: 1, plugin: 'gone', event: 'installed', by: 'cli', version: '1.0.0' }) + line({ at: 3, plugin: 'gone', event: 'removed' }) + line({ at: 4, plugin: 'other', event: 'enabled' })
    )
    await fs.writeFile(path.join(root, 'audit-app.jsonl'), line({ at: 2, plugin: 'gone', event: 'panel-opened', detail: 'panel main' }))
    expect(await manager.audit('gone', undefined)).toEqual({
      status: 200,
      body: {
        entries: [
          { at: 1, plugin: 'gone', event: 'installed', by: 'cli', version: '1.0.0' },
          { at: 2, plugin: 'gone', event: 'panel-opened', detail: 'panel main' },
          { at: 3, plugin: 'gone', event: 'removed' }
        ]
      }
    })
    expect((await manager.audit(undefined, '2')).body).toEqual({ entries: [{ at: 3, plugin: 'gone', event: 'removed' }, { at: 4, plugin: 'other', event: 'enabled' }] })
    for (const bad of [0, 1001, 2.5, 'x', -1])
      expect(await manager.audit(undefined, bad)).toEqual({ status: 400, body: { error: 'plugins-audit --lines must be a whole number from 1 to 1000' } })
    expect(await manager.audit('', undefined)).toEqual({ status: 400, body: { error: 'plugins-audit --id must name a plugin' } })
    expect(await manager.audit(5, undefined)).toEqual({ status: 400, body: { error: 'plugins-audit --id must name a plugin' } })
  })

  it('finds nothing wrong with a healthy plugin', async () => {
    await manager.install({ path: await plugin(FOLDER), grant: [] })
    const r = await manager.doctor('@acme/astera-jira')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({
      id: '@acme/astera-jira',
      ok: true,
      checks: [
        { name: 'manifest', ok: true, detail: '@acme/astera-jira 1.0.0, Plugin API 1' },
        { name: 'compatible', ok: true, detail: 'this Astera runs it' },
        { name: 'entry', ok: true, detail: './dist/plugin.js' },
        { name: 'native-addons', ok: true, detail: 'none' },
        { name: 'settings', ok: true, detail: 'none' },
        { name: 'runtime', ok: true, detail: 'stopped' }
      ]
    })
  })

  // 2b final review M4: design P2 warns; an N-API addon, or one built for the Node a plugin runs on, loads fine.
  it('warns about a native addon without failing the plugin', async () => {
    await manager.install({ path: await plugin(FOLDER), grant: [] })
    const addon = path.join(installed(), '@acme+astera-jira', 'node_modules', 'fast-thing', 'build', 'Release')
    await fs.mkdir(addon, { recursive: true })
    await fs.writeFile(path.join(addon, 'fast.node'), '')
    const r = await manager.doctor('@acme/astera-jira')
    expect(r.body).toMatchObject({
      ok: true,
      checks: expect.arrayContaining([
        {
          name: 'native-addons',
          ok: true,
          warn: true,
          detail:
            '1 native addon (node_modules/fast-thing/build/Release/fast.node): it loads only if it was built for the Node inside Astera, as N-API addons are'
        }
      ])
    })
  })

  it('says why an incompatible plugin and a failed one do not run', async () => {
    const older = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', capabilities: WITHOUT_CHECKS })
    await older.install({ path: await plugin(FOLDER, { capabilities: ['completion-check'] }), grant: [] })
    expect((await older.doctor('@acme/astera-jira')).body).toMatchObject({
      ok: false,
      checks: expect.arrayContaining([{ name: 'compatible', ok: false, detail: 'this Astera does not run completion-check plugins yet' }])
    })
    const failing = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      runtime: { start() {}, restart() {}, stop: async () => {}, forget: async () => {}, status: () => ({ status: 'failed', reason: 'activate threw: x' }) }
    })
    await failing.install({ path: await plugin('other', { name: 'astera-other' }), grant: [] })
    expect((await failing.doctor('astera-other')).body).toMatchObject({
      ok: false,
      checks: expect.arrayContaining([{ name: 'runtime', ok: false, detail: 'failed: activate threw: x' }])
    })
  })

  it('says a disabled plugin is disabled, which is not a fault', async () => {
    await manager.install({ path: await plugin(FOLDER), grant: [] })
    await manager.setEnabled('@acme/astera-jira', false)
    expect((await manager.doctor('@acme/astera-jira')).body).toMatchObject({
      ok: true,
      checks: expect.arrayContaining([{ name: 'runtime', ok: true, detail: 'disabled' }])
    })
  })

  it('reports a copy whose manifest cannot be read, and an unknown id', async () => {
    await manager.install({ path: await plugin(FOLDER), grant: [] })
    await fs.rm(path.join(installed(), '@acme+astera-jira', 'package.json'))
    const r = await manager.doctor('@acme/astera-jira')
    expect(r.body).toMatchObject({ ok: false, checks: [{ name: 'manifest', ok: false, detail: expect.stringMatching(/^no package\.json in /) }] })
    expect((await manager.doctor('nope')).status).toBe(404)
    expect((await manager.doctor(undefined)).status).toBe(400)
  })
})

// 2b final review M5: a Host that starts no plugin because plugins.json is broken says so in its log.
describe('startAll with a registry it cannot read', () => {
  it('logs why no plugin was started', async () => {
    const root = pluginsRoot(profile)
    await fs.mkdir(root, { recursive: true })
    await fs.writeFile(path.join(root, 'plugins.json'), '{ broken')
    const lines: string[] = []
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0', log: (m) => lines.push(m) }).startAll()
    expect(lines).toEqual([expect.stringMatching(/^plugins: no plugin was started: .*plugins\.json is not JSON/)])
  })
})

// Plugins 2c: settings a person sets (spec §24) and secrets kept apart (§23).
describe('settings', () => {
  const SCHEMA = {
    type: 'object',
    properties: {
      baseUrl: { type: 'string', title: 'Base URL' },
      pageSize: { type: 'integer', default: 50, enum: [25, 50, 100] },
      token: { type: 'string', secret: true }
    },
    required: ['baseUrl', 'token']
  }
  const install = async (rt = fakeRuntime(), schema: unknown = SCHEMA) => {
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime })
    expect((await m.install({ path: await plugin(FOLDER, { astera: { settingsSchema: schema } }), grant: [] })).status).toBe(200)
    return { m, rt }
  }
  const ID = '@acme/astera-jira'

  it('shows the fields, the plain values with their defaults, and whether each secret is set, never its value', async () => {
    const { m } = await install()
    expect(await m.settings(ID)).toEqual({
      status: 200,
      body: {
        id: ID,
        fields: [
          { key: 'baseUrl', type: 'string', title: 'Base URL', required: true },
          { key: 'pageSize', type: 'integer', default: 50, enum: [25, 50, 100], required: false },
          { key: 'token', type: 'string', secret: true, required: true }
        ],
        values: { pageSize: 50 },
        secrets: { token: 'unset' }
      }
    })
    await m.configure(ID, { token: 'tok-secret-1', baseUrl: 'https://jira.example.com' }, undefined)
    const after = await m.settings(ID)
    expect(after.body).toMatchObject({ values: { baseUrl: 'https://jira.example.com', pageSize: 50 }, secrets: { token: 'set' } })
    for (const r of [after, await m.get(ID), await m.list(), await m.doctor(ID)]) expect(JSON.stringify(r)).not.toContain('tok-secret-1')
  })

  it('holds back a plugin whose required settings are not all set, saying which', async () => {
    const { m, rt } = await install()
    expect(rt.calls).toEqual([])
    expect((await m.get(ID)).body).toMatchObject({
      status: 'stopped',
      reason: `needs settings: baseUrl, token; set them with astera plugins configure --id ${ID}`
    })
  })

  it('starts it once they are set, handing it every value with its defaults and the secret values to redact', async () => {
    const { m, rt } = await install()
    const r = await m.configure(ID, { baseUrl: 'https://jira.example.com', token: 'tok-secret-1', pageSize: '100' }, undefined)
    expect(r.status).toBe(200)
    expect(rt.calls).toEqual([`start ${ID}`])
    expect(rt.launches[0]).toMatchObject({ settings: { baseUrl: 'https://jira.example.com', pageSize: 100, token: 'tok-secret-1' }, redact: ['tok-secret-1'] })
    expect(JSON.stringify(r.body)).not.toContain('tok-secret-1')
  })

  it('restarts a running plugin after a change, and unsets a value back to its default', async () => {
    const { m, rt } = await install()
    await m.configure(ID, { baseUrl: 'https://a.example.com', token: 't-1', pageSize: 25 }, undefined)
    const r = await m.configure(ID, undefined, ['pageSize'])
    expect(r.body).toMatchObject({ values: { pageSize: 50 }, restarted: true })
    expect(rt.calls).toEqual([`start ${ID}`, `stop ${ID}`, `start ${ID}`])
    expect(rt.launches[1].settings).toMatchObject({ pageSize: 50 })
  })

  it('refuses an unknown key, a value of the wrong type, an empty change and a key both set and unset', async () => {
    const { m } = await install()
    expect(await m.configure(ID, { nope: 'x' }, undefined)).toEqual({
      status: 400,
      body: { error: `nope is not a setting of ${ID}; its settings are: baseUrl, pageSize, token` }
    })
    expect(await m.configure(ID, { pageSize: 'lots' }, undefined)).toEqual({ status: 400, body: { error: 'pageSize: lots is not a whole number' } })
    expect(await m.configure(ID, { pageSize: 30 }, undefined)).toEqual({ status: 400, body: { error: 'pageSize: 30 is not one of 25, 50, 100' } })
    expect(await m.configure(ID, undefined, undefined)).toEqual({ status: 400, body: { error: 'plugins-configure needs --set or --unset' } })
    expect(await m.configure(ID, { baseUrl: 'x' }, ['baseUrl'])).toEqual({ status: 400, body: { error: 'baseUrl is both set and unset' } })
    expect(await m.configure(ID, undefined, ['ghost'])).toEqual({
      status: 400,
      body: { error: `ghost is not a setting of ${ID}; its settings are: baseUrl, pageSize, token` }
    })
    expect(await m.configure(ID, 'x' as never, undefined)).toEqual({ status: 400, body: { error: 'plugins-configure --set must be key=value pairs' } })
  })

  it('reports a settings file broken by hand, and a configure writes it whole again', async () => {
    const { m } = await install()
    const file = path.join(pluginsRoot(profile), 'settings', '@acme+astera-jira.json')
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, '{ broken')
    expect((await m.get(ID)).body).toMatchObject({ status: 'stopped', reason: expect.stringContaining(`${file} is not JSON`) })
    expect((await m.settings(ID)).status).toBe(500)
    expect((await m.doctor(ID)).body).toMatchObject({ ok: false, checks: expect.arrayContaining([expect.objectContaining({ name: 'settings', ok: false })]) })
    expect((await m.configure(ID, { baseUrl: 'https://a.example.com', token: 't' }, undefined)).status).toBe(200)
    expect((await m.settings(ID)).body).toMatchObject({ values: { baseUrl: 'https://a.example.com' } })
  })

  it('passes only the keys the installed schema has, and holds back an update that added a required one', async () => {
    const { m, rt } = await install()
    await m.configure(ID, { baseUrl: 'https://a.example.com', token: 't' }, undefined)
    const next = { ...SCHEMA, properties: { ...SCHEMA.properties, project: { type: 'string' } }, required: ['token', 'project'] }
    const src = await plugin(FOLDER, { version: '1.1.0', astera: { settingsSchema: { ...next, properties: { token: SCHEMA.properties.token, project: { type: 'string' } } } } })
    await m.install({ path: src, grant: [] })
    expect((await m.get(ID)).body).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/^needs settings: project;/) })
    await m.configure(ID, { project: 'ABC' }, undefined)
    expect(rt.launches.at(-1)?.settings).toEqual({ token: 't', project: 'ABC' })
  })

  it('checks the settings in the doctor', async () => {
    const { m } = await install()
    expect((await m.doctor(ID)).body).toMatchObject({
      ok: false,
      checks: expect.arrayContaining([{ name: 'settings', ok: false, detail: 'needs settings: baseUrl, token' }])
    })
    await m.configure(ID, { baseUrl: 'https://a.example.com', token: 't' }, undefined)
    expect((await m.doctor(ID)).body).toMatchObject({ checks: expect.arrayContaining([{ name: 'settings', ok: true, detail: '3 settings, every required one set' }]) })
  })

  // PE-D part 3: a removal keeps the settings and deletes the secrets; deleteData deletes both
  it('keeps the settings and forgets the secrets of a plugin it removes, and forgets both when asked', async () => {
    const { m } = await install()
    await m.configure(ID, { baseUrl: 'https://a.example.com', token: 't' }, undefined)
    await m.remove(ID)
    expect(existsSync(path.join(pluginsRoot(profile), 'settings', '@acme+astera-jira.json'))).toBe(true)
    expect(existsSync(path.join(pluginsRoot(profile), 'secrets', '@acme+astera-jira'))).toBe(false)
    await m.install({ path: await plugin(FOLDER, { astera: { settingsSchema: SCHEMA } }), grant: [] })
    await m.remove(ID, { deleteData: true })
    expect(existsSync(path.join(pluginsRoot(profile), 'settings', '@acme+astera-jira.json'))).toBe(false)
  })

  it('answers a plugin with no settings', async () => {
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0' })
    await m.install({ path: await plugin(FOLDER), grant: [] })
    expect((await m.settings(ID)).body).toEqual({ id: ID, fields: [], values: {}, secrets: {} })
    expect(await m.configure(ID, { a: 'x' }, undefined)).toEqual({ status: 400, body: { error: `a is not a setting of ${ID}; it has no settings` } })
  })

  // 2c final review C1, M6, M8, M9, M12.
  describe('the settings review fixes', () => {
    const settingsFile = (): string => path.join(pluginsRoot(profile), 'settings', '@acme+astera-jira.json')

    it('hands a plugin with no settings the secrets it kept, to redact, when the Host starts it again', async () => {
      const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0' })
      await m.install({ path: await plugin(FOLDER), grant: [] })
      await pluginSecrets(profile, '@acme+astera-jira').secret.set('oauth', 'oauth-kept-31')
      const rt = fakeRuntime()
      await createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime }).startAll()
      expect(rt.launches.map((l) => l.redact)).toEqual([['oauth-kept-31']])
    })

    it('holds back a plugin whose required setting was set to empty text', async () => {
      const { m, rt } = await install()
      await m.configure(ID, { baseUrl: '', token: 't-1' }, undefined)
      expect(rt.calls).toEqual([])
      expect((await m.get(ID)).body).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/^needs settings: baseUrl;/) })
    })

    it('says how the plugin stands after a change, and that it restarted only when it runs again', async () => {
      const { m, rt } = await install()
      const first = await m.configure(ID, { baseUrl: 'https://a.example.com', token: 't-1' }, undefined)
      expect(first.body).toMatchObject({ status: 'running' })
      expect(first.body).not.toHaveProperty('restarted')
      const changed = await m.configure(ID, { pageSize: 25 }, undefined)
      expect(changed.body).toMatchObject({ status: 'running', restarted: true })
      const unset = await m.configure(ID, undefined, ['token'])
      expect(unset.body).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/^needs settings: token;/) })
      expect(unset.body).not.toHaveProperty('restarted')
      rt.statuses.set(ID, { status: 'failed', reason: 'activate threw: x' })
      const failed = await m.configure(ID, { token: 't-2' }, undefined)
      expect(failed.body).toMatchObject({ status: 'failed', reason: 'activate threw: x' })
      expect(failed.body).not.toHaveProperty('restarted')
    })

    it('stops a running plugin even when a secret could not be kept, rather than leave it on settings it no longer has', async () => {
      const { m, rt } = await install()
      await m.configure(ID, { baseUrl: 'https://a.example.com', token: 't-1' }, undefined)
      const secrets = path.join(pluginsRoot(profile), 'secrets', '@acme+astera-jira')
      await fs.rm(secrets, { recursive: true, force: true })
      await fs.writeFile(secrets, 'not a folder')
      const r = await m.configure(ID, { baseUrl: 'https://b.example.com', token: 't-2' }, undefined)
      expect(r.status).toBe(500)
      expect(rt.calls).toEqual([`start ${ID}`, `stop ${ID}`])
      expect(JSON.stringify(r.body)).not.toContain('t-2')
    })

    it('drops the plain copy of a setting an update made secret', async () => {
      const plain = { ...SCHEMA, properties: { ...SCHEMA.properties, token: { type: 'string' } } }
      const { m } = await install(fakeRuntime(), plain)
      await m.configure(ID, { baseUrl: 'https://a.example.com', token: 'plain-tok-9' }, undefined)
      await m.install({ path: await plugin(FOLDER, { version: '1.1.0', astera: { settingsSchema: SCHEMA } }), grant: [] })
      await m.configure(ID, { token: 'secret-tok-9' }, undefined)
      expect(await fs.readFile(settingsFile(), 'utf8')).not.toContain('plain-tok-9')
    })

    it('says so when it could not delete what a removed plugin kept', async () => {
      const lines: string[] = []
      const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', log: (l) => lines.push(l) })
      await m.install({ path: await plugin(FOLDER), grant: [] })
      // A folder where the settings file goes: a removal cannot delete it as a file.
      await fs.mkdir(path.join(settingsFile(), 'inside'), { recursive: true })
      const r = await m.remove(ID, { deleteData: true })
      expect(r).toMatchObject({ status: 200, body: { removed: true, warning: expect.stringContaining('could not be deleted') } })
      expect(lines.some((l) => l.startsWith(`plugins: ${ID} was removed, but `) && l.includes('could not be deleted'))).toBe(true)
    })
  })

  // PE-B part 3 (spec dev): an install plugins dev makes is marked, and its removal on exit keeps settings and secrets
  // for the next dev of the same id only (the person's decision 3)
  describe('dev installs and the data they keep', () => {
    const FOLDER_NAME = '@acme+astera-jira'
    const settingsAt = (): string => path.join(pluginsRoot(profile), 'settings', `${FOLDER_NAME}.json`)
    const keptNote = (): string => path.join(pluginsRoot(profile), 'settings', `${FOLDER_NAME}.kept.json`)
    const cursorAt = (): string => path.join(pluginsRoot(profile), 'cursors', `${FOLDER_NAME}.json`)
    const manager = () => createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: fakeRuntime().runtime, now: () => clock })
    const source = async (version = '1.0.0'): Promise<string> => plugin(FOLDER, { version, astera: { settingsSchema: SCHEMA } })
    /** A dev install, configured, then removed as dev removes it on exit. */
    const keptByDev = async (m: PluginManager): Promise<string> => {
      const src = await source()
      expect((await m.install({ path: src, grant: [], dev: true })).status).toBe(200)
      await m.configure(ID, { baseUrl: 'https://a.example.com', token: 'tok-kept-41' }, undefined)
      expect((await m.remove(ID, { keepData: true })).status).toBe(200)
      return src
    }

    it('marks an install made with dev, and an install without dev clears the mark', async () => {
      const m = manager()
      expect((await m.install({ path: await source(), grant: [], dev: true })).body).toMatchObject({ dev: true })
      expect((await readRegistry(pluginsRoot(profile)))[0].dev).toBe(true)
      const again = await m.install({ path: await source('1.0.1'), grant: [] })
      expect(again.body).not.toHaveProperty('dev')
      expect((await readRegistry(pluginsRoot(profile)))[0]).not.toHaveProperty('dev')
      // Only true marks it
      await m.install({ path: await source('1.0.2'), grant: [], dev: 'yes' })
      expect((await readRegistry(pluginsRoot(profile)))[0]).not.toHaveProperty('dev')
    })

    it('list and get answer dev: true for a dev install', async () => {
      const m = manager()
      await m.install({ path: await source(), grant: [], dev: true })
      expect((await m.get(ID)).body).toMatchObject({ dev: true })
      expect(((await m.list()).body as { plugins: Record<string, unknown>[] }).plugins[0]).toMatchObject({ dev: true })
    })

    it('remove with keepData keeps settings and secrets with a note, and drops the cursor and panel storage', async () => {
      const m = manager()
      const src = await source()
      await m.install({ path: src, grant: [], dev: true })
      await m.configure(ID, { baseUrl: 'https://a.example.com', token: 'tok-kept-41' }, undefined)
      await pluginStorage(profile, FOLDER_NAME).set('draft', 'x')
      await fs.mkdir(path.dirname(cursorAt()), { recursive: true })
      await fs.writeFile(cursorAt(), '{"version":1,"cursor":"c"}')
      clock = 5_000
      expect(await m.remove(ID, { keepData: true })).toEqual({ status: 200, body: { id: ID, version: '1.0.0', removed: true, keptData: true } })
      expect(existsSync(settingsAt())).toBe(true)
      expect(await pluginSecrets(profile, FOLDER_NAME).setting.get('token')).toBe('tok-kept-41')
      expect(existsSync(storageFile(profile, FOLDER_NAME))).toBe(false)
      expect(existsSync(cursorAt())).toBe(false)
      expect(JSON.parse(await fs.readFile(keptNote(), 'utf8'))).toEqual({ id: ID, keptAt: 5_000, by: 'dev', path: src, source: { kind: 'folder', path: src } })
      expect(await readRegistry(pluginsRoot(profile))).toEqual([])
    })

    it('refuses keepData for an install plugins dev did not make, and removes nothing', async () => {
      const m = manager()
      await m.install({ path: await source(), grant: [] })
      const r = await m.remove(ID, { keepData: true })
      expect(r).toMatchObject({ status: 409, body: { error: expect.stringMatching(/plugins dev/) } })
      expect((await readRegistry(pluginsRoot(profile))).map((x) => x.id)).toEqual([ID])
    })

    it('a dev install takes kept data over, and the note goes', async () => {
      const m = manager()
      const src = await keptByDev(m)
      expect((await m.install({ path: src, grant: [], dev: true })).status).toBe(200)
      expect((await m.settings(ID)).body).toMatchObject({ values: { baseUrl: 'https://a.example.com' }, secrets: { token: 'set' } })
      expect(existsSync(keptNote())).toBe(false)
    })

    // PE-D part 3 (design, builder check question 2): an ordinary install from the folder dev used takes the settings over
    // and never the dev's secrets, which were kept for the next dev only (the person's decision 1)
    it('an install that is not dev from the same folder takes the settings but not the secrets dev kept', async () => {
      const m = manager()
      const src = await keptByDev(m)
      expect((await m.install({ path: src, grant: [] })).status).toBe(200)
      expect((await m.settings(ID)).body).toMatchObject({ values: { baseUrl: expect.anything() }, secrets: { token: 'unset' } })
      expect(await pluginSecrets(profile, FOLDER_NAME).setting.get('token')).toBeUndefined()
      expect(existsSync(keptNote())).toBe(false)
    })

    // Final review I5: a dev install never removed (dev killed, or Ctrl+C on Windows) leaves no note; a non-dev install over
    // it starts with none all the same, and a dev install over it keeps it
    it('an install that is not dev over a dev install left behind starts with no settings or secrets', async () => {
      const m = manager()
      const src = await source()
      await m.install({ path: src, grant: [], dev: true })
      await m.configure(ID, { baseUrl: 'https://a.example.com', token: 'tok-left-7' }, undefined)
      expect((await m.install({ path: src, grant: [], dev: true })).status).toBe(200)
      expect((await m.settings(ID)).body).toMatchObject({ values: { baseUrl: 'https://a.example.com' }, secrets: { token: 'set' } })
      expect((await m.install({ path: src, grant: [] })).status).toBe(200)
      expect((await m.settings(ID)).body).toMatchObject({ secrets: { token: 'unset' } })
      expect(await pluginSecrets(profile, FOLDER_NAME).setting.get('token')).toBeUndefined()
    })

    // PE-B part 3, the person's choice (2026-12-03): dev's connection holds its install, so however dev ends (Ctrl+C on
    // Windows ends the CLI with no cleanup at all), the Host removes the install as dev's own removal would
    it('removes a held dev install, keeping its settings and secrets, when the connection holding it goes', async () => {
      const m = manager()
      const src = await source()
      await m.install({ path: src, grant: [], dev: true })
      await m.configure(ID, { baseUrl: 'https://a.example.com', token: 'tok-held-3' }, undefined)
      expect(await m.holdDev(ID, 7)).toEqual({ status: 200, body: { id: ID, held: true } })
      // Another connection going changes nothing
      expect(await m.devClientGone(8)).toEqual([])
      expect((await readRegistry(pluginsRoot(profile))).map((r) => r.id)).toEqual([ID])
      expect(await m.devClientGone(7)).toEqual([ID])
      expect(await readRegistry(pluginsRoot(profile))).toEqual([])
      expect(await pluginSecrets(profile, FOLDER_NAME).setting.get('token')).toBe('tok-held-3')
      expect(existsSync(keptNote())).toBe(true)
      // Released once: a second close of the same number holds nothing
      expect(await m.devClientGone(7)).toEqual([])
    })

    it('leaves an install that is no longer dev when the connection that held it goes', async () => {
      const m = manager()
      const src = await source()
      await m.install({ path: src, grant: [], dev: true })
      await m.holdDev(ID, 7)
      await m.install({ path: src, grant: [] })
      expect(await m.devClientGone(7)).toEqual([])
      expect((await readRegistry(pluginsRoot(profile))).map((r) => r.id)).toEqual([ID])
    })

    it('holds only an install plugins dev made, and only for a connection', async () => {
      const m = manager()
      await m.install({ path: await source(), grant: [] })
      expect(await m.holdDev(ID, 7)).toMatchObject({ status: 409, body: { error: expect.stringMatching(/plugins dev/) } })
      expect(await m.holdDev('nope', 7)).toMatchObject({ status: 404 })
      expect(await m.holdDev(ID, undefined)).toMatchObject({ status: 400 })
    })

    it('remove of an id that is not installed deletes its kept data and says so', async () => {
      const m = manager()
      await keptByDev(m)
      expect(await m.remove(ID)).toEqual({ status: 200, body: { id: ID, removed: false, keptDataDeleted: true } })
      expect(existsSync(settingsAt())).toBe(false)
      expect(existsSync(keptNote())).toBe(false)
      expect(await pluginSecrets(profile, FOLDER_NAME).setting.get('token')).toBeUndefined()
      // Nothing kept and nothing installed: as before
      expect(await m.remove(ID)).toEqual({ status: 404, body: { error: `no plugin ${ID} is installed` } })
    })

    it('passes dev and keepData from the Host commands, as the CLI sends them', async () => {
      const m = manager()
      const src = await source()
      const marks = { effects: 0 }
      const install = await pluginsCommand({ manager: m, cmd: 'plugins-install', args: { path: src, grant: [], dev: true }, role: 'cli', marks })
      expect(install).toMatchObject({ status: 200, body: { dev: true } })
      const removed = await pluginsCommand({ manager: m, cmd: 'plugins-remove', args: { id: ID, keepData: true }, role: 'cli', marks })
      expect(removed).toMatchObject({ status: 200, body: { keptData: true } })
    })
  })
})

// Plugins 2e (spec §12, design P14): a plugin published on npm, fetched by the person's own npm (a fake here; the real
// one is npm.integration.test.ts), extracted by the Host, then installed as a folder is.
describe('installing from npm', () => {
  const JIRA = {
    name: '@acme/astera-jira',
    version: '1.0.0',
    displayName: 'Jira',
    dependencies: { 'tiny-dep': '^1.0.0' },
    astera: { apiVersion: '1', entry: './dist/plugin.js', permissions: ['jobs.read', 'jobs.create'] }
  }
  type Pkg = { json: Record<string, unknown>; extra?: { name: string; type?: string; body?: string }[] }

  /** An npm that knows `packages` by name@version (and by name alone, the latest), and installs a stub for each dependency. */
  const fakeNpm = (packages: Pkg[], o: { missing?: boolean; lie?: boolean; failInstall?: boolean; unavailable?: NpmUnavailable['code'] } = {}) => {
    const calls: string[][] = []
    let stopped = 0
    const run: NpmRun = async (args, { cwd }) => {
      calls.push(args)
      if (o.missing) throw new NpmMissing()
      if (o.unavailable) throw new NpmUnavailable(o.unavailable, `why ${o.unavailable}`, 'ECONNREFUSED')
      if (args[0] === 'pack') {
        const spec = args[1]
        const at = spec.indexOf('@', 1)
        const name = at < 0 ? spec : spec.slice(0, at)
        const range = at < 0 ? null : spec.slice(at + 1)
        // `lie`: a registry that answers a version with a tarball of another (2e final review M3).
        const p = o.lie ? packages[0] : packages.find((x) => x.json.name === name && (range === null || /^[\^~]/.test(range) || x.json.version === range))
        if (!p) return { code: 1, stdout: '', stderr: `npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/${name} - Not found` }
        const filename = `${name.replace('@', '').replace('/', '-')}-${String(p.json.version)}.tgz`
        await fs.writeFile(
          path.join(cwd, filename),
          tgzOf([
            { name: 'package/package.json', body: JSON.stringify(p.json) },
            { name: 'package/dist/plugin.js', body: 'export default {}' },
            ...(p.extra ?? [])
          ])
        )
        return { code: 0, stdout: JSON.stringify([{ name, version: p.json.version, filename, integrity: 'sha512-x' }]), stderr: '' }
      }
      if (args[0] === 'install') {
        if (o.failInstall) return { code: 1, stdout: '', stderr: 'npm error code E401\nnpm error 401 Unauthorized - GET https://reg.example.com/tiny-dep' }
        const pkg = JSON.parse(await fs.readFile(path.join(cwd, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }
        for (const dep of Object.keys(pkg.dependencies ?? {})) {
          await fs.mkdir(path.join(cwd, 'node_modules', dep), { recursive: true })
          await fs.writeFile(path.join(cwd, 'node_modules', dep, 'index.js'), `module.exports = '${dep}'`)
        }
        return { code: 0, stdout: '', stderr: '' }
      }
      return { code: 1, stdout: '', stderr: `unexpected npm ${args.join(' ')}` }
    }
    return { run: Object.assign(run, { stopAll: () => void stopped++ }), calls, stopped: () => stopped }
  }
  const withNpm = (npm: ReturnType<typeof fakeNpm>) => createPluginManager({ profileDir: profile, hostVersion: '1.5.0', npm: npm.run })
  const ID = '@acme/astera-jira'
  const folderOf = (): string => path.join(installed(), '@acme+astera-jira')

  // PE-D part 1 (spec §5.1): one change per plugin, with an operation id; a plugin's download does not hold up the others
  describe('one change per plugin', () => {
    /** An npm whose `pack` waits until the test opens it, and says when it started waiting. */
    const slowNpm = (npm: ReturnType<typeof fakeNpm>) => {
      let open = (): void => {}
      const gate = new Promise<void>((r) => (open = r))
      let packing = false
      const run: NpmRun = async (args, o) => {
        if (args[0] === 'pack') {
          packing = true
          await gate
        }
        return npm.run(args, o)
      }
      return { run, open, packing: () => packing }
    }
    const npmInstall = { npm: ID, grant: ['jobs.read'], expect: { name: ID, version: '1.0.0' } }

    it('refuses a second install of one id while the first stages, naming the first operation', async () => {
      const slow = slowNpm(fakeNpm([{ json: JIRA }]))
      const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', npm: slow.run })
      const first = m.install(npmInstall)
      await waitFor(() => expect(slow.packing()).toBe(true))
      const second = await m.install(npmInstall)
      slow.open()
      const done = await first
      expect(done.status).toBe(200)
      expect(body(done).operationId).toMatch(/^[0-9a-f]{12}$/)
      expect(second.status).toBe(409)
      expect(body(second).error).toBe(`a change to ${ID} is already running (operation ${String(body(done).operationId)})`)
    })

    it('an install of another id is not held up by a slow npm fetch', async () => {
      const slow = slowNpm(fakeNpm([{ json: JIRA }]))
      const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', npm: slow.run })
      const first = m.install(npmInstall)
      await waitFor(() => expect(slow.packing()).toBe(true))
      const other = await m.install({ path: await plugin('other plugin', { name: 'other-plugin' }), grant: [] })
      expect(other.status).toBe(200)
      expect(slow.packing()).toBe(true)
      slow.open()
      expect((await first).status).toBe(200)
    })

    it('an enable of the id waits for a running install, then runs', async () => {
      const npm = fakeNpm([{ json: JIRA }, { json: { ...JIRA, version: '1.1.0' } }])
      await withNpm(npm).install(npmInstall)
      const slow = slowNpm(npm)
      const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', npm: slow.run })
      const update = m.install({ npm: ID, grant: ['jobs.read'], expect: { name: ID, version: '1.1.0' } })
      await waitFor(() => expect(slow.packing()).toBe(true))
      const disable = m.setEnabled(ID, false)
      let disabled = false
      void disable.then(() => (disabled = true))
      await new Promise((r) => setTimeout(r, 30))
      expect(disabled).toBe(false)
      slow.open()
      expect((await update).status).toBe(200)
      expect((await disable).status).toBe(200)
      expect((await readRegistry(pluginsRoot(profile)))[0]).toMatchObject({ version: '1.1.0', enabled: false })
    })

    // PE-D part 1 final review minor 3: the pass came while the update held the plugin's lock; it still counts
    it('a copy that passed while an update of it staged is kept as the previous version', async () => {
      const npm = fakeNpm([{ json: JIRA }, { json: { ...JIRA, version: '1.1.0' } }])
      await withNpm(npm).install(npmInstall)
      const slow = slowNpm(npm)
      const rt = fakeRuntime()
      const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', npm: slow.run, runtime: rt.runtime, checkMs: 40 })
      await m.startAll()
      m.runtimeChanged(ID, 'running')
      const update = m.install({ npm: ID, grant: ['jobs.read'], expect: { name: ID, version: '1.1.0' } })
      await waitFor(() => expect(slow.packing()).toBe(true))
      await new Promise((r) => setTimeout(r, 120))
      slow.open()
      expect((await update).status).toBe(200)
      const rec = (await readRegistry(pluginsRoot(profile)))[0]
      expect(rec.previous?.version).toBe('1.0.0')
      expect(existsSync(path.join(installed(), '.previous-@acme+astera-jira'))).toBe(true)
    })

    // PE-E part 1 (spec §6.1): what an install is doing, each stage in turn, and nothing left once it fails
    it('an install’s stages are tracked', async () => {
      const npm = fakeNpm([{ json: JIRA }])
      const seen: string[] = []
      let m: PluginManager | null = null
      const note = async (): Promise<void> => {
        const stage = String(((body(await (m as PluginManager).progress()).changes as Record<string, unknown>[])[0] ?? {}).stage)
        if (seen.at(-1) !== stage) seen.push(stage)
      }
      const run: NpmRun = async (args, o) => {
        await note()
        return npm.run(args, o)
      }
      const copy = async (src: string, dest: string): Promise<void> => {
        await note()
        await copyPluginFolder(src, dest)
      }
      m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', npm: run, copy })
      expect((await m.install(npmInstall)).status).toBe(200)
      expect(seen).toEqual(['downloading', 'installing-dependencies', 'copying'])
      expect(body(await m.progress()).changes).toEqual([])
    })

    // Final review minor 10 (no manager test of a cancel mid way) and minor 2 (a cancel taken is not taken again)
    it('an npm install cancelled while its dependencies install answers cancelled and leaves nothing', async () => {
      const npm = fakeNpm([{ json: JIRA }])
      let atInstall = (): void => {}
      const reached = new Promise<void>((r) => (atInstall = r))
      let release = (): void => {}
      const gate = new Promise<void>((r) => (release = r))
      const run: NpmRun = async (args, o) => {
        if (args[0] === 'install') {
          atInstall()
          // npm takes its time to end, as a real one does
          await gate
        }
        return npm.run(args, o)
      }
      const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', npm: run })
      const installing = m.install(npmInstall)
      await reached
      expect((body(await m.progress()).changes as Record<string, unknown>[])[0]).toMatchObject({ id: ID, stage: 'installing-dependencies', cancellable: true })
      expect(body(await m.cancel(ID))).toEqual({ id: ID, cancelled: true })
      expect((body(await m.progress()).changes as Record<string, unknown>[])[0]).toMatchObject({ id: ID, cancellable: false, cancelling: true })
      const again = await m.cancel(ID)
      expect(again.status).toBe(409)
      expect(body(again).error).toBe(`${ID} is already being cancelled`)
      expect(body(again).reason).toBe('cancelling')
      release()
      const r = await installing
      expect(r.status).toBe(409)
      expect(body(r)).toEqual({ error: `${ID}: cancelled`, cancelled: true })
      expect(await readRegistry(pluginsRoot(profile))).toEqual([])
      expect(await leftovers()).toEqual([])
      expect(body(await m.progress()).changes).toEqual([])
    })

    it('a failed install leaves no progress record', async () => {
      const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', npm: fakeNpm([{ json: JIRA }], { failInstall: true }).run })
      expect((await m.install(npmInstall)).status).toBe(500)
      expect(body(await m.progress()).changes).toEqual([])
    })
  })

  it('shows what an npm package is and asks for, from the package itself, and leaves nothing behind', async () => {
    const npm = fakeNpm([{ json: JIRA }])
    const r = await withNpm(npm).inspect({ npm: '@acme/astera-jira' })
    expect(r.status).toBe(200)
    expect(body(r)).toMatchObject({ id: ID, version: '1.0.0', permissions: ['jobs.read', 'jobs.create'], compatible: true, source: { npm: '@acme/astera-jira', version: '1.0.0' } })
    expect(npm.calls).toEqual([['pack', '@acme/astera-jira', '--prefix', '.', '--ignore-scripts', '--pack-destination', '.']])
    expect(await leftovers()).toEqual([])
  })

  it('installs exactly the version shown, with its dependencies, and records where it came from', async () => {
    const npm = fakeNpm([{ json: JIRA }, { json: { ...JIRA, version: '1.1.0' } }])
    const m = withNpm(npm)
    const r = await m.install({ npm: '@acme/astera-jira@^1.0.0', grant: ['jobs.read'], expect: { name: ID, version: '1.0.0' } })
    expect(r.status).toBe(200)
    expect(body(r)).toMatchObject({ id: ID, version: '1.0.0', permissions: ['jobs.read'], source: { kind: 'npm', spec: '@acme/astera-jira@^1.0.0', version: '1.0.0' } })
    expect(npm.calls.map((c) => c.slice(0, 2))).toEqual([['pack', '@acme/astera-jira@1.0.0'], ['install', '--prefix']])
    expect(npm.calls[1]).toContain('--ignore-scripts')
    expect(await fs.readFile(path.join(folderOf(), 'node_modules', 'tiny-dep', 'index.js'), 'utf8')).toBe("module.exports = 'tiny-dep'")
    expect(JSON.parse(await fs.readFile(path.join(pluginsRoot(profile), 'plugins.json'), 'utf8')).plugins[0].source).toEqual({
      kind: 'npm',
      spec: '@acme/astera-jira@^1.0.0',
      version: '1.0.0'
    })
    expect(await leftovers()).toEqual([])
  })

  it('runs no npm install for a package without dependencies', async () => {
    const { dependencies: _none, ...bare } = JIRA
    const npm = fakeNpm([{ json: bare }])
    expect((await withNpm(npm).install({ npm: ID, grant: [], expect: { name: ID, version: '1.0.0' } })).status).toBe(200)
    expect(npm.calls.map((c) => c[0])).toEqual(['pack'])
  })

  it('refuses an npm install without what was shown, or with another package, before npm runs', async () => {
    const npm = fakeNpm([{ json: JIRA }])
    const m = withNpm(npm)
    expect(await m.install({ npm: ID, grant: [] })).toEqual({
      status: 400,
      body: { error: 'plugins-install --npm needs expect: the { name, version } its inspect showed' }
    })
    expect(await m.install({ npm: ID, grant: [], expect: { name: '@other/x', version: '1.0.0' } })).toEqual({
      status: 400,
      body: { error: 'expect names @other/x, but --npm names @acme/astera-jira' }
    })
    expect(npm.calls).toEqual([])
  })

  it('refuses a spec that is not a registry package, and a source that is both or neither, before npm runs', async () => {
    const npm = fakeNpm([{ json: JIRA }])
    const m = withNpm(npm)
    expect(await m.inspect({ npm: 'https://example.com/x.tgz' })).toEqual({
      status: 400,
      body: { error: 'https://example.com/x.tgz is not an npm package: give a package name, with @version or @tag if you like' }
    })
    expect(await m.inspect({ npm: ID, path: dir })).toEqual({ status: 400, body: { error: 'plugins-inspect takes one of --path, --npm and --file' } })
    expect(await m.inspect({})).toEqual({ status: 400, body: { error: 'plugins-inspect needs --path <folder>, --npm <package> or --file <package.tgz>' } })
    expect(npm.calls).toEqual([])
  })

  it('says npm is missing, a package npm cannot find, and a package that would leave its folder, leaving nothing behind', async () => {
    // With its code, so the app can say it in its own words (2e final review M4).
    expect(await withNpm(fakeNpm([], { missing: true })).inspect({ npm: ID })).toEqual({
      status: 500,
      body: { error: 'npm was not found on this computer: install Node.js, which brings npm, or install the plugin from a folder with --path', code: 'PLUGIN_NPM_MISSING' }
    })
    const nowhere = await withNpm(fakeNpm([])).inspect({ npm: '@acme/nowhere' })
    expect(nowhere.status).toBe(404)
    expect(body(nowhere).error).toMatch(/^npm could not fetch @acme\/nowhere: /)
    const evil = await withNpm(fakeNpm([{ json: JIRA, extra: [{ name: 'package/../../evil.js', body: 'x' }] }])).inspect({ npm: ID })
    expect(evil).toEqual({ status: 400, body: { error: 'cannot install @acme/astera-jira from npm: the package has an entry that leaves the package: package/../../evil.js' } })
    expect(existsSync(path.join(installed(), '..', 'evil.js'))).toBe(false)
    expect(await leftovers()).toEqual([])
  })

  // Plugins 2e-2 (the user's decision 2026-10-13): where Astera could not have its own npm, the answer says which of
  // the three it was, with a code the app words itself.
  it('answers each reason its own npm could not be had with its code', async () => {
    for (const code of ['PLUGIN_NPM_BLOCKED', 'PLUGIN_NPM_ALTERED', 'PLUGIN_NPM_FETCH_FAILED'] as const)
      // With the reason on its own, for the app to show beside its words (2e-2 final review M1).
      expect(await withNpm(fakeNpm([], { unavailable: code })).inspect({ npm: ID })).toEqual({ status: 500, body: { error: `why ${code}`, code, reason: 'ECONNREFUSED' } })
    expect(await leftovers()).toEqual([])
  })

  // 2e final review I3: the version is checked by the Host, so no other source reaches npm through it.
  it('refuses an expected version that is not a version, before npm runs', async () => {
    const npm = fakeNpm([{ json: JIRA }])
    expect(await withNpm(npm).install({ npm: ID, grant: [], expect: { name: ID, version: 'file:../dir' } })).toEqual({
      status: 400,
      body: { error: 'expect.version file:../dir is not a version' }
    })
    expect(npm.calls).toEqual([])
  })

  // 2e final review M3: what the tarball holds is what is shown and installed.
  it('refuses a tarball that is another version than the one asked for', async () => {
    const npm = fakeNpm([{ json: { ...JIRA, version: '1.1.0' } }], { lie: true })
    expect(await withNpm(npm).install({ npm: ID, grant: [], expect: { name: ID, version: '1.0.0' } })).toEqual({
      status: 400,
      body: { error: 'npm answered @acme/astera-jira@1.0.0 with a package that says it is @acme/astera-jira@1.1.0' }
    })
    expect(await leftovers()).toEqual([])
  })

  // 2e final review M9: a failed npm install installs nothing and leaves nothing.
  it('installs nothing when npm cannot install the dependencies, and leaves nothing behind', async () => {
    const npm = fakeNpm([{ json: JIRA }], { failInstall: true })
    const m = withNpm(npm)
    const r = await m.install({ npm: ID, grant: [], expect: { name: ID, version: '1.0.0' } })
    expect(r.status).toBe(500)
    expect(body(r).error).toMatch(/^npm could not install the dependencies of @acme\/astera-jira: npm error code E401/)
    expect(body(await m.list()).plugins).toEqual([])
    expect(existsSync(folderOf())).toBe(false)
    expect(await leftovers()).toEqual([])
  })

  // 2e final review M8: a Host that leaves ends the npm it still runs.
  it('ends the npm it runs when told to', () => {
    const npm = fakeNpm([])
    withNpm(npm).stopNpm()
    expect(npm.stopped()).toBe(1)
  })

  it('names the npm package, not a staging folder, when its manifest is wrong', async () => {
    const r = await withNpm(fakeNpm([{ json: { ...JIRA, astera: { apiVersion: '1', entry: './dist/plugin.js', permissions: ['jobs.write'] } } }])).inspect({ npm: ID })
    expect(r.status).toBe(400)
    expect(body(r).error).toContain('@acme/astera-jira from npm')
    expect(body(r).error).not.toContain('.staging-')
  })
})

// Plugin API 2 (ADR-008): a plugin with a UI page and no host entry runs no program; it is installed, listed and checked
describe('a UI-only plugin', () => {
  const UI_PERMS = ['commands.register', 'panels.register']
  const contributes = { commands: [{ id: 'open', title: 'Open Hello', panel: 'main' }], panels: [{ id: 'main', title: 'Hello' }] }
  /** A Plugin API 2 folder with dist/ui/index.html; `entry` adds a host entry beside the UI. */
  const uiPlugin = async (folder: string, o: { entry?: boolean; page?: boolean; permissions?: string[] } = {}): Promise<string> => {
    const at = await plugin(folder, {
      name: 'hello-panel',
      permissions: o.permissions ?? UI_PERMS,
      astera: { apiVersion: '2', entry: o.entry ? './dist/plugin.js' : undefined, ui: 'dist/ui/index.html', contributes }
    })
    if (o.page !== false) {
      await fs.mkdir(path.join(at, 'dist', 'ui'), { recursive: true })
      await fs.writeFile(path.join(at, 'dist', 'ui', 'index.html'), '<!doctype html><title>hello</title>')
    }
    return at
  }

  it('shows its trust level, page and contributions before it is installed', async () => {
    const r = body(await manager.inspect({ path: await uiPlugin('hello') }))
    expect(r).toMatchObject({ id: 'hello-panel', apiVersion: '2', trust: 'restricted-ui', ui: 'dist/ui/index.html', contributes, compatible: true })
    expect(r.entry).toBeUndefined()
  })

  // Phase 2 gate: a Host the app is not running beside runs no UI extension; the import fence keeps src/main, where a
  // page is served, out of the Host bundle (src/host/importFence.test.ts)
  it('starts nothing for a UI-only plugin when the Host starts, so a Host without the app runs no UI extension', async () => {
    await manager.install({ path: await uiPlugin('hello'), grant: UI_PERMS })
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime })
    await m.startAll()
    expect(rt.calls).toEqual([])
    expect(body(await m.list()).plugins).toMatchObject([{ id: 'hello-panel', status: 'ready' }])
  })

  // Phase 2 gate: removal deletes the plugin's log and settings, and its audit history stays readable
  it('leaves the audit history of a removed plugin readable after its log and settings are gone', async () => {
    const audit = createPluginAudit({ file: path.join(pluginsRoot(profile), AUDIT_FILE), now: () => clock })
    const call = (cmd: string, args: Record<string, unknown>) => pluginsCommand({ manager, cmd, args, role: 'cli', marks: { effects: 0 }, audit, now: () => clock })
    expect((await call('plugins-install', { path: await uiPlugin('hello'), grant: UI_PERMS })).status).toBe(200)
    const log = path.join(pluginsRoot(profile), 'logs', 'hello-panel.log')
    await fs.mkdir(path.dirname(log), { recursive: true })
    await fs.writeFile(log, 'a line\n')
    clock = 2_000
    expect((await call('plugins-remove', { id: 'hello-panel' })).status).toBe(200)
    await audit.flushed()
    expect(existsSync(log)).toBe(false)
    expect(body(await manager.audit('hello-panel', undefined)).entries).toEqual([
      { at: 1_000, plugin: 'hello-panel', event: 'installed', by: 'cli', version: '1.0.0', detail: expect.stringMatching(/^restricted-ui; granted commands\.register, panels\.register; from /) },
      { at: 2_000, plugin: 'hello-panel', event: 'removed', by: 'cli', version: '1.0.0' }
    ])
  })

  it('installs, and is ready rather than stopped, with nothing handed to the runtime', async () => {
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime })
    const r = body(await m.install({ path: await uiPlugin('hello'), grant: UI_PERMS }))
    expect(r).toMatchObject({ id: 'hello-panel', enabled: true, status: 'ready', trust: 'restricted-ui', ui: 'dist/ui/index.html', contributes })
    expect(rt.calls).toEqual([])
    await m.setEnabled('hello-panel', false)
    await m.setEnabled('hello-panel', true)
    // Disabling asks the runtime to stop it, which runs nothing for it; nothing is ever started
    expect(rt.calls.filter((c) => !c.startsWith('stop '))).toEqual([])
    expect(body(await m.get('hello-panel'))).toMatchObject({ status: 'ready' })
  })

  it('refuses a page that is not a file in the plugin', async () => {
    const r = await manager.install({ path: await uiPlugin('hello', { page: false }), grant: UI_PERMS })
    expect(r.status).toBe(400)
    expect(body(r).error).toBe('the ui dist/ui/index.html is not a file in the plugin')
  })

  it('refuses an install whose grant leaves out what its contributions need, before anything is copied', async () => {
    const r = await manager.install({ path: await uiPlugin('hello'), grant: ['commands.register'] })
    expect(r.status).toBe(400)
    expect(body(r).error).toBe('contributing panels needs the panels.register permission')
    expect(await listed()).toEqual([])
  })

  it('is checked for its page and has no program to run', async () => {
    await manager.install({ path: await uiPlugin('hello'), grant: UI_PERMS })
    const checks = body(await manager.doctor('hello-panel')).checks as { name: string; ok: boolean; detail: string }[]
    expect(checks.find((c) => c.name === 'ui')).toEqual({ name: 'ui', ok: true, detail: 'dist/ui/index.html' })
    expect(checks.find((c) => c.name === 'entry')).toBeUndefined()
    expect(checks.find((c) => c.name === 'runtime')).toEqual({ name: 'runtime', ok: true, detail: 'none: a UI-only plugin starts no program' })
  })

  it('with a host entry too, is trusted, needs both files and runs its entry', async () => {
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime })
    const both = await uiPlugin('both', { entry: true })
    expect(body(await m.inspect({ path: both }))).toMatchObject({ trust: 'trusted', entry: './dist/plugin.js', ui: 'dist/ui/index.html' })
    expect(body(await m.install({ path: both, grant: UI_PERMS }))).toMatchObject({ trust: 'trusted', status: 'running' })
    expect(rt.calls).toEqual(['start hello-panel'])
    const checks = body(await m.doctor('hello-panel')).checks as { name: string }[]
    expect(checks.map((c) => c.name)).toEqual(expect.arrayContaining(['entry', 'ui']))
  })

  it('lists an API 1 plugin as trusted, as it always was', async () => {
    await manager.install({ path: await plugin(FOLDER), grant: ['jobs.read'] })
    expect((await listed())[0]).toMatchObject({ trust: 'trusted', status: 'stopped' })
  })
})

describe('a UI-only plugin: final review fixes', () => {
  const contributes = { commands: [{ id: 'open', title: 'Open Hello', panel: 'main' }], panels: [{ id: 'main', title: 'Hello' }] }
  const uiPlugin = async (folder: string, entry = false): Promise<string> => {
    const at = await plugin(folder, {
      name: 'hello-panel',
      permissions: ['commands.register', 'panels.register'],
      astera: { apiVersion: '2', entry: entry ? './dist/plugin.js' : undefined, ui: 'dist/ui/index.html', contributes }
    })
    await fs.mkdir(path.join(at, 'dist', 'ui'), { recursive: true })
    await fs.writeFile(path.join(at, 'dist', 'ui', 'index.html'), '<!doctype html><title>hello</title>')
    return at
  }

  // M7: the trust level shown is part of what the install checks the folder against
  it('refuses a folder that gained a host entry after it was shown as restricted UI', async () => {
    const at = await uiPlugin('hello')
    await uiPlugin('hello', true)
    const r = await manager.install({ path: at, grant: ['commands.register', 'panels.register'], expect: { name: 'hello-panel', version: '1.0.0', trust: 'restricted-ui' } })
    expect(r.status).toBe(409)
    expect(body(r).error).toBe('the folder changed after it was shown: it now holds hello-panel@1.0.0 as trusted code; run the install again')
    // An expect without a trust level, from an older caller, is checked as before
    expect((await manager.install({ path: at, grant: ['commands.register', 'panels.register'], expect: { name: 'hello-panel', version: '1.0.0' } })).status).toBe(200)
  })

  // Phase 2 remaining: a themes-only plugin is shown, and installed, as declarative
  it('installs a themes-only plugin shown as declarative, and refuses an unknown trust level', async () => {
    const at = path.join(dir, 'dusk')
    await fs.mkdir(at, { recursive: true })
    await fs.writeFile(
      path.join(at, 'package.json'),
      JSON.stringify({
        name: 'dusk-theme',
        version: '1.0.0',
        astera: { apiVersion: '2', permissions: ['themes.register'], contributes: { themes: [{ id: 'dusk', title: 'Dusk', base: 'vega', colors: { accent: '#3fa7d6' } }] } }
      })
    )
    // Final review M3: a folder shown as restricted UI that turned themes only is named for what it is now
    const shownAsUi = await manager.install({ path: at, grant: ['themes.register'], expect: { name: 'dusk-theme', version: '1.0.0', trust: 'restricted-ui' } })
    expect(body(shownAsUi).error).toBe('the folder changed after it was shown: it now holds dusk-theme@1.0.0 as themes only; run the install again')
    const bad = await manager.install({ path: at, grant: ['themes.register'], expect: { name: 'dusk-theme', version: '1.0.0', trust: 'sandboxed' } })
    expect(bad.status).toBe(400)
    expect(body(bad).error).toBe('expect.trust must be trusted, restricted-ui or declarative')
    const r = await manager.install({ path: at, grant: ['themes.register'], expect: { name: 'dusk-theme', version: '1.0.0', trust: 'declarative' } })
    expect(r.status).toBe(200)
    expect(body(r)).toMatchObject({ id: 'dusk-theme', trust: 'declarative', status: 'ready' })
  })

  // M9: Review Focus 4, a grant a contribution needs that the record lacks
  it('is not ready when a contribution’s permission is missing from what was granted, and says which', async () => {
    await manager.install({ path: await uiPlugin('hello'), grant: ['commands.register', 'panels.register'] })
    const root = pluginsRoot(profile)
    const records = await readRegistry(root)
    await writeRegistry(root, records.map((r) => ({ ...r, granted: ['commands.register'] })))
    expect(body(await manager.get('hello-panel'))).toMatchObject({
      status: 'stopped',
      reason: 'contributing panels needs the panels.register permission, which it was not granted: install it again and grant it'
    })
  })
})

// Phase 2 step 4a: a package `astera plugins pack` made, installed from its file. The archive is read once: its sha256 is
// of the bytes that are extracted, and an install must name the sha256 its inspect showed.
describe('install from a package file', () => {
  const packOf = async (src: string, file: string): Promise<string> => {
    const { packFolder } = await import('./pack')
    const out = path.join(dir, file)
    await fs.writeFile(out, (await packFolder(src)).tgz)
    return out
  }
  const sha256Of = async (file: string): Promise<string> => {
    const { createHash } = await import('node:crypto')
    return createHash('sha256').update(await fs.readFile(file)).digest('hex')
  }

  it('shows what the package holds and asks for, with its sha256', async () => {
    const file = await packOf(await plugin(FOLDER), 'jira-1.0.0.tgz')
    const r = await manager.inspect({ file })
    expect(r.status).toBe(200)
    expect(body(r)).toMatchObject({ id: '@acme/astera-jira', version: '1.0.0', permissions: ['jobs.read', 'jobs.create'], source: { file, sha256: await sha256Of(file) } })
    expect(await leftovers()).toEqual([])
  })

  it('installs the package it was shown, recording the file and its sha256', async () => {
    const file = await packOf(await plugin(FOLDER), 'jira-1.0.0.tgz')
    const sha256 = await sha256Of(file)
    const r = await manager.install({ file, grant: ['jobs.read'], expect: { name: '@acme/astera-jira', version: '1.0.0', trust: 'trusted', sha256 } })
    expect(r.status).toBe(200)
    expect(body(r)).toMatchObject({ id: '@acme/astera-jira', permissions: ['jobs.read'], source: { kind: 'file', path: file, sha256 } })
    expect(await fs.readFile(path.join(installed(), '@acme+astera-jira', 'dist', 'plugin.js'), 'utf8')).toBe('export default {}')
    expect((await readRegistry(pluginsRoot(profile)))[0].source).toEqual({ kind: 'file', path: file, sha256 })
    expect(await leftovers()).toEqual([])
  })

  it('refuses a package that changed after it was shown, and an install that names no sha256', async () => {
    const file = await packOf(await plugin(FOLDER), 'jira-1.0.0.tgz')
    const shown = await sha256Of(file)
    await packOf(await plugin('other', { permissions: ['jobs.read'] }), 'jira-1.0.0.tgz')
    const changed = await manager.install({ file, grant: ['jobs.read'], expect: { name: '@acme/astera-jira', version: '1.0.0', sha256: shown } })
    expect(changed).toMatchObject({ status: 409, body: { error: expect.stringMatching(/changed after it was shown/) } })
    const none = await manager.install({ file, grant: ['jobs.read'], expect: { name: '@acme/astera-jira', version: '1.0.0' } })
    expect(none).toMatchObject({ status: 400, body: { error: 'plugins-install --file needs expect: the { name, version, sha256 } its inspect showed' } })
    expect(await listed()).toEqual([])
    expect(await leftovers()).toEqual([])
  })

  it('refuses --file beside --path or --npm, a relative path and a file that is not there', async () => {
    const file = await packOf(await plugin(FOLDER), 'jira-1.0.0.tgz')
    expect((await manager.inspect({ file, path: dir })).status).toBe(400)
    expect((await manager.inspect({ file, npm: 'x' })).status).toBe(400)
    expect(await manager.inspect({ file: 'jira-1.0.0.tgz' })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/not an absolute path/) } })
    expect(await manager.inspect({ file: path.join(dir, 'none.tgz') })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/is not a file/) } })
  })

  it('refuses an archive whose entry leaves the package, or holds a link, before anything is installed', async () => {
    const pkg = JSON.stringify({ name: 'evil', version: '1.0.0', astera: { apiVersion: '1', entry: 'index.js', permissions: [] } })
    const escape = path.join(dir, 'escape.tgz')
    await fs.writeFile(escape, tgzOf([{ name: 'package/package.json', body: pkg }, { name: 'package/../../evil.js', body: 'x' }]))
    expect(await manager.inspect({ file: escape })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/^cannot install from .*escape\.tgz: the package has an entry that leaves the package/) } })
    const link = path.join(dir, 'link.tgz')
    await fs.writeFile(link, tgzOf([{ name: 'package/package.json', body: pkg }, { name: 'package/index.js', type: '2', linkname: '/etc/passwd' }]))
    expect(await manager.inspect({ file: link })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/holds a link or a device/) } })
    expect(existsSync(path.join(dir, 'evil.js'))).toBe(false)
    expect(await listed()).toEqual([])
    expect(await leftovers()).toEqual([])
  })
})

describe('install from a package file, final review', () => {
  // m5: refused by its size before it is read into the Host
  it('refuses a file larger than any package could be', async () => {
    const big = path.join(dir, 'big.tgz')
    const h = await fs.open(big, 'w')
    await h.truncate(257 * 1024 * 1024)
    await h.close()
    expect(await manager.inspect({ file: big })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/is larger than any plugin package/) } })
  })
})

// Phase 4 (spec M3): Safe Mode runs no third-party plugin, and turning it off brings them back as they were
describe('Safe Mode', () => {
  it('stops every running plugin when it goes on, starts none while it is on, and starts the enabled ones when it goes off', async () => {
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime })
    await m.install({ path: await plugin(FOLDER), grant: ['jobs.read'] })
    rt.calls.length = 0
    expect(body(await m.safeMode({ on: true }))).toMatchObject({ safeMode: true, changed: true })
    expect(rt.calls).toEqual(['stop @acme/astera-jira'])
    await m.startAll()
    expect((await m.setEnabled('@acme/astera-jira', true)).status).toBe(200)
    expect(rt.calls).toEqual(['stop @acme/astera-jira'])
    const listed = body(await m.list())
    expect(listed.safeMode).toBe(true)
    expect((listed.plugins as Record<string, unknown>[])[0]).toMatchObject({ enabled: true, status: 'stopped', reason: 'Safe Mode is on: no plugin runs' })
    expect(body(await m.safeMode({ on: false }))).toMatchObject({ safeMode: false, changed: true })
    expect(rt.calls).toEqual(['stop @acme/astera-jira', 'start @acme/astera-jira'])
    expect(body(await m.list()).safeMode).toBeUndefined()
  })

  it('reads Safe Mode from the profile, so a Host that starts with it on starts nothing', async () => {
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime })
    await m.install({ path: await plugin(FOLDER), grant: ['jobs.read'] })
    await fs.writeFile(path.join(pluginsRoot(profile), 'safe-mode'), '')
    rt.calls.length = 0
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime }).startAll()
    expect(rt.calls).toEqual([])
  })
})

// Phase 4 final review I1, m9: Safe Mode has one door, and says only what is true
describe('Safe Mode, final review fixes', () => {
  it('does not start a failed plugin again when it is enabled while Safe Mode is on', async () => {
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime })
    await m.install({ path: await plugin(FOLDER), grant: ['jobs.read'] })
    await m.safeMode({ on: true })
    rt.statuses.set('@acme/astera-jira', { status: 'failed', reason: 'it kept crashing' })
    rt.calls.length = 0
    const r = await m.setEnabled('@acme/astera-jira', true)
    expect(rt.calls).toEqual([])
    expect(body(r)).toMatchObject({ changed: false, reason: 'Safe Mode is on: no plugin runs' })
  })

  it('says a plugin still running when Safe Mode was set with no Host answering is running, and why', async () => {
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime })
    await m.install({ path: await plugin(FOLDER), grant: ['jobs.read'] })
    await fs.writeFile(path.join(pluginsRoot(profile), 'safe-mode'), '')
    const listed = (body(await m.list()).plugins as Record<string, unknown>[])[0]
    expect(listed).toMatchObject({ status: 'running', reason: 'Safe Mode is on, but this plugin was already running: turn Safe Mode off and on again, or restart the Host, to stop it' })
  })
})

// PE-B part 1: network grants, granted with the install for declared origins or by the person answering a prompt
describe('network grants', () => {
  const ID = 'http-client'
  const ORIGINS = [
    { origin: 'https://api.example.com', access: 'send' },
    { origin: 'http://localhost:3000', access: 'read' }
  ]
  async function uiPlugin(o: { version?: string; origins?: unknown[]; permissions?: string[] } = {}): Promise<string> {
    const at = await plugin('ui', {
      name: ID,
      version: o.version ?? '1.0.0',
      permissions: o.permissions ?? ['panels.register', 'network.request'],
      astera: { apiVersion: '2', entry: undefined, ui: 'ui/index.html', network: { origins: o.origins ?? ORIGINS }, contributes: { panels: [{ id: 'main', title: 'HTTP' }] } }
    })
    await fs.mkdir(path.join(at, 'ui'), { recursive: true })
    await fs.writeFile(path.join(at, 'ui', 'index.html'), '<!doctype html>')
    return at
  }
  const grantsOf = async (): Promise<Record<string, unknown>> => {
    const r = await manager.grants(ID)
    expect(r.status).toBe(200)
    return body(r)
  }

  it('grants a declared origin with the install', async () => {
    clock = 7
    const r = await manager.install({ path: await uiPlugin(), grant: ['panels.register', 'network.request', 'origin:https://api.example.com'] })
    expect(r.status).toBe(200)
    expect(body(r).origins).toEqual([{ origin: 'https://api.example.com', access: 'send', private: false, at: 7, by: 'install' }])
    expect(body(r).network).toEqual(ORIGINS)
    expect((await readRegistry(pluginsRoot(profile)))[0].origins).toEqual([{ origin: 'https://api.example.com', access: 'send', private: false, at: 7, by: 'install' }])
  })
  it('shows the declared origins before an install', async () => {
    const r = await manager.inspect({ path: await uiPlugin() })
    expect(body(r).network).toEqual(ORIGINS)
  })
  it('refuses an origin grant the manifest does not declare', async () => {
    const r = await manager.install({ path: await uiPlugin(), grant: ['panels.register', 'network.request', 'origin:https://other.com'] })
    expect(r.status).toBe(400)
    expect(await readRegistry(pluginsRoot(profile))).toEqual([])
  })
  it('marks a declared localhost origin private', async () => {
    const r = await manager.install({ path: await uiPlugin(), grant: ['panels.register', 'network.request', 'origin:http://localhost:3000'] })
    expect(body(r).origins).toEqual([expect.objectContaining({ origin: 'http://localhost:3000', access: 'read', private: true, by: 'install' })])
  })
  it('keeps prompt grants across an update and recomputes install grants', async () => {
    await manager.install({ path: await uiPlugin(), grant: ['panels.register', 'network.request', 'origin:https://api.example.com'] })
    await manager.grantOrigin({ id: ID, origin: 'https://other.example.com', access: 'read', private: false })
    const r = await manager.install({ path: await uiPlugin({ version: '1.1.0' }), grant: ['panels.register', 'network.request', 'origin:http://localhost:3000'] })
    expect(r.status).toBe(200)
    expect((body(r).origins as { origin: string; by: string }[]).map((g) => `${g.origin} ${g.by}`).sort()).toEqual([
      'http://localhost:3000 install',
      'https://other.example.com prompt'
    ])
  })
  it('a prompt widening an install grant keeps it across an update', async () => {
    await manager.install({ path: await uiPlugin(), grant: ['panels.register', 'network.request', 'origin:http://localhost:3000'] })
    await manager.grantOrigin({ id: ID, origin: 'http://localhost:3000', access: 'send', private: true })
    const r = await manager.install({ path: await uiPlugin({ version: '1.1.0' }), grant: ['panels.register', 'network.request', 'origin:http://localhost:3000'] })
    expect(body(r).origins).toEqual([expect.objectContaining({ origin: 'http://localhost:3000', access: 'send' })])
  })

  it('grantOrigin widens read to send and never narrows', async () => {
    await manager.install({ path: await uiPlugin(), grant: ['panels.register', 'network.request'] })
    clock = 20
    expect((await manager.grantOrigin({ id: ID, origin: 'https://a.example.com', access: 'read', private: false })).status).toBe(200)
    clock = 21
    await manager.grantOrigin({ id: ID, origin: 'https://a.example.com', access: 'send', private: true })
    await manager.grantOrigin({ id: ID, origin: 'https://a.example.com', access: 'read', private: false })
    expect((await grantsOf()).origins).toEqual([{ origin: 'https://a.example.com', access: 'send', private: true, at: 21, by: 'prompt' }])
  })
  it('grantOrigin refuses an origin that is not one, and a plugin without network.request', async () => {
    await manager.install({ path: await uiPlugin(), grant: ['panels.register', 'network.request'] })
    expect((await manager.grantOrigin({ id: ID, origin: 'https://a.example.com/x', access: 'read', private: false })).status).toBe(400)
    expect((await manager.grantOrigin({ id: ID, origin: 'https://a.example.com', access: 'write', private: false })).status).toBe(400)
    await manager.install({ path: await uiPlugin({ version: '1.2.0', origins: [], permissions: ['panels.register', 'network.request'] }), grant: ['panels.register'] })
    expect((await manager.grantOrigin({ id: ID, origin: 'https://a.example.com', access: 'read', private: false })).status).toBe(403)
  })
  it('revoke removes one origin, one panel secret, or the stored state', async () => {
    await manager.install({ path: await uiPlugin(), grant: ['panels.register', 'network.request', 'origin:https://api.example.com'] })
    const folder = (await readRegistry(pluginsRoot(profile)))[0].folder
    await pluginSecrets(profile, folder).panel.set('token', 'secret-value-1')
    await writePanelBindings(profile, folder, { token: { origins: ['https://api.example.com'] } })
    await pluginStorage(profile, folder).set('history', [1, 2, 3])
    const g = await grantsOf()
    expect(g).toEqual({
      id: ID,
      origins: [expect.objectContaining({ origin: 'https://api.example.com' })],
      secrets: [{ name: 'token', origins: ['https://api.example.com'] }],
      storageBytes: Buffer.byteLength(JSON.stringify({ history: [1, 2, 3] }))
    })
    expect(JSON.stringify(g)).not.toContain('secret-value-1')
    expect(body(await manager.revoke({ id: ID, origin: 'https://api.example.com' }))).toMatchObject({ origins: [], changed: true })
    expect(body(await manager.revoke({ id: ID, secret: 'token' }))).toMatchObject({ secrets: [], changed: true })
    expect(await pluginSecrets(profile, folder).panel.get('token')).toBeUndefined()
    expect(body(await manager.revoke({ id: ID, storage: true }))).toMatchObject({ storageBytes: 2, changed: true })
    expect(body(await manager.revoke({ id: ID, origin: 'https://api.example.com' }))).toMatchObject({ changed: false })
    expect((await manager.revoke({ id: ID })).status).toBe(400)
    expect((await manager.revoke({ id: ID, origin: 'https://a.com', secret: 'x' })).status).toBe(400)
  })
  it('remove takes the grants, panel secrets and storage with it', async () => {
    await manager.install({ path: await uiPlugin(), grant: ['panels.register', 'network.request', 'origin:https://api.example.com'] })
    const folder = (await readRegistry(pluginsRoot(profile)))[0].folder
    await writePanelBindings(profile, folder, { token: { origins: ['https://api.example.com'] } })
    await pluginStorage(profile, folder).set('a', 1)
    await manager.remove(ID)
    expect(existsSync(panelBindingsFile(profile, folder))).toBe(false)
    // PE-D part 3: the panel storage is kept; deleteData takes it too
    expect(existsSync(storageFile(profile, folder))).toBe(true)
    expect(await readRegistry(pluginsRoot(profile))).toEqual([])
    expect((await manager.remove(ID)).body).toEqual({ id: ID, removed: false, keptDataDeleted: true })
    expect(existsSync(storageFile(profile, folder))).toBe(false)
  })
})

// PE-D part 1 (spec §5.1, §5.2): an update keeps the previous verified copy beside the new one, which is marked for its
// health check. Task 5 makes checks pass; here a record whose `activation` is dropped stands for a copy that passed.
describe('keeping the previous copy', () => {
  const ID = '@acme/astera-jira'
  const FOLDER_NAME = '@acme+astera-jira'
  const previousDir = (): string => path.join(installed(), `.previous-${FOLDER_NAME}`)
  const versionIn = async (dirOf: string): Promise<string> => (JSON.parse(await fs.readFile(path.join(dirOf, 'package.json'), 'utf8')) as { version: string }).version
  const recordOf = async () => (await readRegistry(pluginsRoot(profile))).find((r) => r.id === ID)
  /** The installed copy passed its check: its record loses `activation`. */
  const passed = async (): Promise<void> => {
    const rs = await readRegistry(pluginsRoot(profile))
    await writeRegistry(pluginsRoot(profile), rs.map((r) => {
      const { activation: _a, ...rest } = r
      return rest
    }))
  }

  it('a first install has activation and no previous', async () => {
    const r = await manager.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    expect(body(r).activation).toBe('checking')
    const rec = await recordOf()
    expect(rec?.activation).toEqual({ state: 'checking', since: 1_000, operationId: body(r).operationId })
    expect(rec?.previous).toBeUndefined()
    expect(existsSync(previousDir())).toBe(false)
  })

  it('an update keeps the verified earlier copy as .previous and records it', async () => {
    const v1 = await plugin('v1', { version: '1.0.0' })
    await manager.install({ path: v1, grant: ['jobs.read'] })
    await passed()
    const r = await manager.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read', 'jobs.create'] })
    expect(r.status).toBe(200)
    expect(await versionIn(previousDir())).toBe('1.0.0')
    expect(await versionIn(path.join(installed(), FOLDER_NAME))).toBe('1.1.0')
    const rec = await recordOf()
    expect(rec?.previous).toEqual({ version: '1.0.0', source: { kind: 'folder', path: v1 }, granted: ['jobs.read'], installedAt: 1_000 })
    expect(rec?.activation).toEqual({ state: 'checking', since: 1_000, operationId: body(r).operationId })
  })

  it('an update of a UI-only plugin keeps no previous and has no activation', async () => {
    const ui = async (folder: string, version: string): Promise<string> => {
      const at = await plugin(folder, { name: 'ui-only', version, permissions: ['panels.register'], astera: { apiVersion: '2', entry: undefined, ui: 'page.html' } })
      await fs.writeFile(path.join(at, 'page.html'), '<!doctype html><title>ui</title>')
      return at
    }
    await manager.install({ path: await ui('u1', '1.0.0'), grant: ['panels.register'] })
    const r = await manager.install({ path: await ui('u1', '1.1.0'), grant: ['panels.register'] })
    expect(body(r).activation).toBeUndefined()
    const rec = (await readRegistry(pluginsRoot(profile))).find((x) => x.id === 'ui-only')
    expect(rec?.activation).toBeUndefined()
    expect(rec?.previous).toBeUndefined()
    expect(existsSync(path.join(installed(), '.previous-ui-only'))).toBe(false)
  })

  it('a dev install keeps no previous and drops an existing one', async () => {
    await manager.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    await passed()
    await manager.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    expect(existsSync(previousDir())).toBe(true)
    await manager.install({ path: await plugin('v1', { version: '1.2.0' }), grant: ['jobs.read'], dev: true })
    expect(existsSync(previousDir())).toBe(false)
    expect((await recordOf())?.previous).toBeUndefined()
  })

  // Review Focus 2: a failed second update must not roll back to an unchecked first one
  it('a second update while the first is checking keeps the copy that passed', async () => {
    await manager.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    await passed()
    await manager.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    const r = await manager.install({ path: await plugin('v1', { version: '1.2.0' }), grant: ['jobs.read'] })
    expect(r.status).toBe(200)
    expect(await versionIn(previousDir())).toBe('1.0.0')
    expect((await recordOf())?.previous?.version).toBe('1.0.0')
    expect(await versionIn(path.join(installed(), FOLDER_NAME))).toBe('1.2.0')
  })

  it('an update of a failed copy discards it', async () => {
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime, now: () => 1_000 })
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    await passed()
    rt.statuses.set(ID, { status: 'failed', reason: 'boom' })
    await m.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    expect(existsSync(previousDir())).toBe(false)
    expect((await recordOf())?.previous).toBeUndefined()
  })

  // Review Focus 5: Windows refusing the move aside fails the update whole
  it('a move refused while the earlier copy steps aside fails the update whole and starts the earlier copy again', async () => {
    const rt = fakeRuntime()
    const eperm = (): NodeJS.ErrnoException => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      runtime: rt.runtime,
      now: () => 1_000,
      renameWaitsMs: [],
      rename: async (from, to) => {
        if (path.basename(to).startsWith('.previous-')) throw eperm()
        await fs.rename(from, to)
      }
    })
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    await passed()
    rt.calls.length = 0
    const r = await m.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    expect(r.status).toBe(500)
    expect(await versionIn(path.join(installed(), FOLDER_NAME))).toBe('1.0.0')
    expect((await recordOf())?.version).toBe('1.0.0')
    expect(rt.calls).toEqual([`stop ${ID}`, `start ${ID}`])
  })
})

// PE-D part 1 (spec §5.1 Activating → Active / Failed): a new copy is checked after it starts. The runtime's word comes
// through runtimeChanged (the real runtime calls it; here the test does), and a pass needs `checkMs` of steady running.
describe('the health check', () => {
  const ID = '@acme/astera-jira'
  const FOLDER_NAME = '@acme+astera-jira'
  const CHECK_MS = 80
  const previousDir = (): string => path.join(installed(), `.previous-${FOLDER_NAME}`)
  const recordOf = async () => (await readRegistry(pluginsRoot(profile))).find((r) => r.id === ID)
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const setup = () => {
    const rt = fakeRuntime()
    const audits: { plugin: string; event: string; version?: string; detail?: string }[] = []
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      runtime: rt.runtime,
      now: () => 1_000,
      checkMs: CHECK_MS,
      audit: { record: (e) => void audits.push(e) }
    })
    return { m, rt, audits, events: () => audits.filter((a) => a.plugin === ID).map((a) => a.event) }
  }
  /** Installs v1 and lets it pass its check. */
  const installPassed = async (m: PluginManager): Promise<void> => {
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
  }

  it('a new copy that runs through the window is active: no activation, no previous, no .previous folder, audit activated', async () => {
    const { m, events } = setup()
    await installPassed(m)
    await m.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    expect(existsSync(previousDir())).toBe(true)
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    expect((await recordOf())?.previous).toBeUndefined()
    expect(existsSync(previousDir())).toBe(false)
    // The record changes before the audit line is written: a loaded runner read the record before the second line (CI
    // 2026-12-20)
    await waitFor(() => expect(events().filter((e) => e === 'activated')).toHaveLength(2))
  })

  // Review Focus 3: the runtime retried it once, which is no failure
  it('a plugin that crashes once and then runs steadily passes', async () => {
    const { m, events } = setup()
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'running')
    await sleep(20)
    m.runtimeChanged(ID, 'waiting')
    await sleep(CHECK_MS)
    expect((await recordOf())?.activation).toBeDefined()
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    // The record changes before the audit line is written
    await waitFor(() => expect(events()).toContain('activated'))
    expect(events()).not.toContain('activation-failed')
  })

  it('a first install that fails is failed with no rollback, audit activation-failed with the reason', async () => {
    const { m, audits } = setup()
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'failed', 'activate threw: boom')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    expect((await recordOf())?.version).toBe('1.0.0')
    // The record changes before the audit line is written
    await waitFor(() => expect(audits.find((a) => a.event === 'activation-failed')?.detail).toContain('activate threw: boom'))
  })

  it('an install this Astera cannot run fails its check at once', async () => {
    const { m, rt, events } = setup()
    const r = await m.install({ path: await plugin('v1', { version: '1.0.0', astera: { minAsteraVersion: '9.0.0' } }), grant: ['jobs.read'] })
    expect(r.status).toBe(200)
    expect((await recordOf())?.activation).toBeUndefined()
    expect(events()).toContain('activation-failed')
    expect(rt.calls).not.toContain(`start ${ID}`)
  })

  it('a check waits while the plugin is disabled, and runs once it is enabled', async () => {
    const { m } = setup()
    await installPassed(m)
    await m.setEnabled(ID, false)
    await m.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    await sleep(CHECK_MS * 2)
    expect((await recordOf())?.activation).toBeDefined()
    expect(existsSync(previousDir())).toBe(true)
    await m.setEnabled(ID, true)
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    expect(existsSync(previousDir())).toBe(false)
  })

  it('a check waits in Safe Mode, and runs once Safe Mode ends', async () => {
    const { m, rt } = setup()
    await installPassed(m)
    await m.safeMode({ on: true })
    await m.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    await sleep(CHECK_MS * 2)
    expect((await recordOf())?.activation).toBeDefined()
    expect(existsSync(previousDir())).toBe(true)
    rt.calls.length = 0
    await m.safeMode({ on: false })
    expect(rt.calls).toContain(`start ${ID}`)
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
  })

  it('a check waits for a required setting, and runs once it is set', async () => {
    const { m } = setup()
    await installPassed(m)
    const schema = { type: 'object', properties: { token: { type: 'string' } }, required: ['token'] }
    await m.install({ path: await plugin('v1', { version: '1.1.0', astera: { settingsSchema: schema } }), grant: ['jobs.read'] })
    await sleep(CHECK_MS * 2)
    expect((await recordOf())?.activation).toBeDefined()
    expect(existsSync(previousDir())).toBe(true)
    await m.configure(ID, { token: 't' }, undefined)
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
  })

  it('remove during a check removes .previous and the activation', async () => {
    const { m } = setup()
    await installPassed(m)
    await m.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'running')
    expect((await m.remove(ID)).status).toBe(200)
    expect(existsSync(previousDir())).toBe(false)
    await sleep(CHECK_MS * 2)
    expect(await readRegistry(pluginsRoot(profile))).toEqual([])
  })

  it('running again during a check restarts the window', async () => {
    const { m } = setup()
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'running')
    await sleep(CHECK_MS / 2)
    m.runtimeChanged(ID, 'running')
    await sleep(CHECK_MS * 0.75)
    expect((await recordOf())?.activation).toBeDefined()
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
  })

  it('a verdict for an older operation is ignored', async () => {
    const { m } = setup()
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'running')
    const second = await m.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    await sleep(CHECK_MS * 2)
    expect((await recordOf())?.activation?.operationId).toBe(body(second).operationId)
  })
})

// PE-D part 1 (spec §5.2): a failed update puts the previous verified copy back by itself, never a revoked or incompatible
// one, and touches none of the plugin's settings, secrets or storage.
describe('rolling back', () => {
  const ID = '@acme/astera-jira'
  const FOLDER_NAME = '@acme+astera-jira'
  const CHECK_MS = 60
  const previousDir = (): string => path.join(installed(), `.previous-${FOLDER_NAME}`)
  const activeDir = (): string => path.join(installed(), FOLDER_NAME)
  const versionIn = async (dirOf: string): Promise<string> => (JSON.parse(await fs.readFile(path.join(dirOf, 'package.json'), 'utf8')) as { version: string }).version
  const recordOf = async () => (await readRegistry(pluginsRoot(profile))).find((r) => r.id === ID)
  const setup = () => {
    const rt = fakeRuntime()
    const audits: { plugin: string; event: string; version?: string; detail?: string }[] = []
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime, now: () => 1_000, checkMs: CHECK_MS, audit: { record: (e) => void audits.push(e) } })
    return { m, rt, audits }
  }
  /** v1 installed with `grant` and passed; then v2 installed with `grant2`, under its check. */
  const updated = async (m: PluginManager, grant = ['jobs.read'], grant2 = ['jobs.read', 'jobs.create'], v2: Record<string, unknown> = {}): Promise<string> => {
    const v1 = await plugin('v1', { version: '1.0.0' })
    await m.install({ path: v1, grant })
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    await m.install({ path: await plugin('v1', { version: '1.1.0', astera: v2 }), grant: grant2 })
    return v1
  }

  it('a failed update brings the previous copy back, with its version, source and grant, and says so', async () => {
    const { m, rt, audits } = setup()
    const v1 = await updated(m)
    const op = (await recordOf())?.activation?.operationId
    rt.calls.length = 0
    m.runtimeChanged(ID, 'failed', 'activate threw: boom')
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
    // The record names the old copy before the failed one's files are discarded and the old one starts: wait for the start
    await waitFor(() => expect(rt.calls).toContain(`start ${ID}`))
    const rec = await recordOf()
    expect(rec).toMatchObject({ version: '1.0.0', source: { kind: 'folder', path: v1 }, granted: ['jobs.read'], installedAt: 1_000 })
    expect(rec?.rolledBack).toEqual({ from: '1.1.0', to: '1.0.0', reason: expect.stringContaining('activate threw: boom'), at: 1_000 })
    expect(rec?.activation?.state).toBe('checking')
    expect(rec?.previous).toBeUndefined()
    expect(await versionIn(activeDir())).toBe('1.0.0')
    expect(existsSync(previousDir())).toBe(false)
    expect(rt.calls).toContain(`start ${ID}`)
    expect(audits.find((a) => a.event === 'rolled-back')?.detail).toBe(`from 1.1.0 to 1.0.0: activate threw: boom; operation ${String(op)}`)
    expect(await leftovers()).toEqual([])
  })

  it('settings, secrets and panel storage are the same after a rollback', async () => {
    const { m } = setup()
    const schema = { type: 'object', properties: { baseUrl: { type: 'string' } } }
    const v1 = await plugin('v1', { version: '1.0.0', astera: { settingsSchema: schema } })
    await m.install({ path: v1, grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    await m.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    await pluginSecrets(profile, FOLDER_NAME).secret.set('token', 'tok-1')
    await pluginStorage(profile, FOLDER_NAME).set('k', { v: 1 })
    await m.install({ path: await plugin('v1', { version: '1.1.0', astera: { settingsSchema: schema } }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'failed', 'boom')
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
    expect(body(await m.settings(ID))).toMatchObject({ values: { baseUrl: 'https://a.example' } })
    expect(await pluginSecrets(profile, FOLDER_NAME).secret.get('token')).toBe('tok-1')
    expect(await pluginStorage(profile, FOLDER_NAME).get('k')).toEqual({ v: 1 })
  })

  it('a restored copy that fails too stays failed, with no second rollback', async () => {
    const { m, audits } = setup()
    await updated(m)
    m.runtimeChanged(ID, 'failed', 'boom')
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
    m.runtimeChanged(ID, 'failed', 'boom again')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    expect((await recordOf())?.version).toBe('1.0.0')
    expect(audits.filter((a) => a.event === 'rolled-back')).toHaveLength(1)
    // The record changes before the audit line is written
    await waitFor(() => expect(audits.at(-1)).toMatchObject({ event: 'activation-failed', version: '1.0.0' }))
  })

  it('a previous copy this Astera no longer runs is not restored', async () => {
    const { m, audits } = setup()
    await updated(m)
    const pj = path.join(previousDir(), 'package.json')
    const pkg = JSON.parse(await fs.readFile(pj, 'utf8')) as { astera: Record<string, unknown> }
    pkg.astera.minAsteraVersion = '9.0.0'
    await fs.writeFile(pj, JSON.stringify(pkg))
    m.runtimeChanged(ID, 'failed', 'boom')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    expect((await recordOf())?.version).toBe('1.1.0')
    expect(existsSync(previousDir())).toBe(false)
    // The record changes before the audit line is written
    await waitFor(() => expect(audits.find((a) => a.event === 'activation-failed')?.detail).toContain('this Astera does not run the previous version 1.0.0'))
  })

  it('an update this Astera cannot run rolls back at once', async () => {
    const { m, audits } = setup()
    await updated(m, ['jobs.read'], ['jobs.read'], { minAsteraVersion: '9.0.0' })
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
    expect(audits.find((a) => a.event === 'rolled-back')?.detail).toContain('this Astera does not run it')
  })

  // What a person sees (design "What a person sees"): checking during the window, the rollback until the next install
  it('the list shows checking while a new copy is checked, and the rollback after one', async () => {
    const { m } = setup()
    const row = async (): Promise<Record<string, unknown> | undefined> => (body(await m.list()) as { plugins: Record<string, unknown>[] }).plugins.find((p) => p.id === ID)
    await updated(m)
    expect(await row()).toMatchObject({ version: '1.1.0', status: 'running', checking: true })
    expect((await row())?.rolledBack).toBeUndefined()
    m.runtimeChanged(ID, 'failed', 'activate threw: boom')
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
    expect(await row()).toMatchObject({ version: '1.0.0', checking: true, rolledBack: { from: '1.1.0', to: '1.0.0', reason: expect.stringContaining('activate threw: boom') } })
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    expect((await row())?.checking).toBeUndefined()
    expect((await row())?.rolledBack).toMatchObject({ from: '1.1.0', to: '1.0.0' })
    await m.install({ path: await plugin('v1', { version: '1.2.0' }), grant: ['jobs.read'] })
    expect((await row())?.rolledBack).toBeUndefined()
  })

  it('a check that waits for its start does not say checking', async () => {
    const { m } = setup()
    await updated(m)
    await m.setEnabled(ID, false)
    expect((await recordOf())?.activation).toBeDefined()
    const row = (body(await m.list()) as { plugins: Record<string, unknown>[] }).plugins.find((p) => p.id === ID)
    expect(row).toMatchObject({ status: 'disabled' })
    expect(row?.checking).toBeUndefined()
  })
})

// PE-D part 1 (design "Source pinning"): an install from another source than the installed copy's says so, and installs
// only with that approved; one from the same source needs nothing new.
describe('source pinning', () => {
  const ID = '@acme/astera-jira'
  const expectOf = (version: string, replaces?: unknown) => ({ name: ID, version, ...(replaces !== undefined ? { replaces } : {}) })

  it('inspecting a plugin installed from another folder says the source changed', async () => {
    const a = await plugin('a', { version: '1.0.0' })
    await manager.install({ path: a, grant: [] })
    const shown = body(await manager.inspect({ path: await plugin('b', { version: '1.1.0' }) }))
    expect(shown.installed).toMatchObject({ version: '1.0.0', source: { kind: 'folder', path: a }, sourceChange: true, replaces: sourceKey({ kind: 'folder', path: a }) })
  })

  it('an install from another folder without expect.replaces is refused with 409, and goes with it', async () => {
    const a = await plugin('a', { version: '1.0.0' })
    await manager.install({ path: a, grant: [] })
    const b = await plugin('b', { version: '1.1.0' })
    const refusedAnswer = await manager.install({ path: b, grant: [], expect: expectOf('1.1.0') })
    expect(refusedAnswer.status).toBe(409)
    expect(body(refusedAnswer).error).toBe(`the plugin it would replace came from the folder ${a}; run the install again to see it`)
    expect((await readRegistry(pluginsRoot(profile)))[0].version).toBe('1.0.0')
    const done = await manager.install({ path: b, grant: [], expect: expectOf('1.1.0', sourceKey({ kind: 'folder', path: a })) })
    expect(done.status).toBe(200)
    expect((await readRegistry(pluginsRoot(profile)))[0].source).toEqual({ kind: 'folder', path: b })
  })

  it('an install from the same folder needs nothing new', async () => {
    const a = await plugin('a', { version: '1.0.0' })
    await manager.install({ path: a, grant: [] })
    await plugin('a', { version: '1.1.0' })
    expect(body(await manager.inspect({ path: a })).installed).toMatchObject({ sourceChange: false })
    expect((await manager.install({ path: a, grant: [], expect: expectOf('1.1.0') })).status).toBe(200)
  })

  it('a package file over a package file is no source change', async () => {
    const file = async (version: string): Promise<string> => {
      const f = path.join(dir, `jira-${version}.tgz`)
      const pkg = JSON.stringify({ name: ID, version, astera: { apiVersion: '1', entry: './dist/plugin.js', permissions: [] } })
      await fs.writeFile(f, tgzOf([{ name: 'package/package.json', body: pkg }, { name: 'package/dist/plugin.js', body: 'export default {}' }]))
      return f
    }
    const installFile = async (f: string, version: string) => {
      const shown = body(await manager.inspect({ file: f }))
      expect((shown.installed as Record<string, unknown> | undefined)?.sourceChange ?? false).toBe(false)
      return manager.install({ file: f, grant: [], expect: { name: ID, version, sha256: (shown.source as Record<string, unknown>).sha256 } })
    }
    expect((await installFile(await file('1.0.0'), '1.0.0')).status).toBe(200)
    expect((await installFile(await file('1.1.0'), '1.1.0')).status).toBe(200)
  })
})

// PE-D part 1 final review: a rollback stopped half way, a rollback Windows refuses, the answer to an update that rolled
// back at once, what counts as a verified copy, the sweep, origins, the operation id, and the rest of the review's list.
describe('the PE-D part 1 final review', () => {
  const ID = '@acme/astera-jira'
  const JIRA = '@acme+astera-jira'
  const CHECK_MS = 50
  const activeDir = (): string => path.join(installed(), JIRA)
  const previousDir = (): string => path.join(installed(), `.previous-${JIRA}`)
  const versionIn = async (dirOf: string): Promise<string> => (JSON.parse(await fs.readFile(path.join(dirOf, 'package.json'), 'utf8')) as { version: string }).version
  const recordOf = async (): Promise<PluginRecord | undefined> => (await readRegistry(pluginsRoot(profile))).find((r) => r.id === ID)
  const rowOf = async (m: PluginManager): Promise<Record<string, unknown> | undefined> => (body(await m.list()) as { plugins: Record<string, unknown>[] }).plugins.find((p) => p.id === ID)
  const placeAt = async (src: string, name: string): Promise<void> => {
    await fs.mkdir(installed(), { recursive: true })
    await fs.cp(src, path.join(installed(), name), { recursive: true })
  }
  const eperm = (): NodeJS.ErrnoException => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
  type Audited = { plugin: string; event: string; version?: string; detail?: string }
  const setup = (o: Partial<Parameters<typeof createPluginManager>[0]> = {}) => {
    const rt = fakeRuntime()
    const audits: Audited[] = []
    const logs: string[] = []
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      runtime: rt.runtime,
      now: () => 1_000,
      checkMs: CHECK_MS,
      audit: { record: (e) => void audits.push(e) },
      log: (l) => void logs.push(l),
      ...o
    })
    return { m, rt, audits, logs }
  }
  /** v1 installed and passed; then v2 installed with `v2` in its astera field, under its check. */
  const updated = async (m: PluginManager, v2: Record<string, unknown> = {}, grant2 = ['jobs.read']): Promise<PluginsAnswerLike> => {
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    return m.install({ path: await plugin('v1', { version: '1.1.0', astera: v2 }), grant: grant2 })
  }
  type PluginsAnswerLike = { status: number; body: unknown }

  // I1
  it('a Host killed between the two moves of a rollback keeps the previous copy, and the next start rolls back again', async () => {
    await placeAt(await plugin('v1', { version: '1.0.0' }), JIRA)
    await placeAt(await plugin('v2', { version: '1.1.0' }), `.retired-${JIRA}-0123456789ab`)
    await writeRegistry(pluginsRoot(profile), [
      {
        id: ID,
        version: '1.1.0',
        folder: JIRA,
        enabled: true,
        granted: [],
        installedAt: 2_000,
        source: { kind: 'folder', path: '/x' },
        activation: { state: 'checking', since: 1, operationId: 'op-update' },
        previous: { version: '1.0.0', source: { kind: 'folder', path: '/x' }, granted: [], installedAt: 1_000 }
      }
    ])
    const { m } = setup()
    await m.startAll()
    expect(await versionIn(activeDir())).toBe('1.1.0')
    expect(await versionIn(previousDir())).toBe('1.0.0')
    expect((await recordOf())?.previous?.version).toBe('1.0.0')
    m.runtimeChanged(ID, 'failed', 'boom')
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
    expect(await versionIn(activeDir())).toBe('1.0.0')
  })

  // I2
  it('a rollback Windows refuses leaves the plugin failed with the reason, and enabling it tries again', async () => {
    let refuse = false
    const { m, rt, audits } = setup({
      renameWaitsMs: [],
      rename: async (from, to) => {
        if (refuse && path.basename(from).startsWith('.previous-')) throw eperm()
        await fs.rename(from, to)
      }
    })
    await updated(m)
    refuse = true
    m.runtimeChanged(ID, 'failed', 'activate threw: boom')
    await waitFor(() => expect(audits.map((a) => a.event)).toContain('activation-failed'))
    const rec = await recordOf()
    expect(rec).toMatchObject({ version: '1.1.0', previous: { version: '1.0.0' } })
    expect(rec?.activation).toBeDefined()
    expect(rec?.checkFailed?.reason).toContain('the previous version 1.0.0 could not be put back')
    expect(await versionIn(activeDir())).toBe('1.1.0')
    expect(await versionIn(previousDir())).toBe('1.0.0')
    const row = await rowOf(m)
    expect(row).toMatchObject({ status: 'failed' })
    expect(String(row?.reason)).toContain('could not be put back')
    refuse = false
    rt.calls.length = 0
    expect(body(await m.setEnabled(ID, true))).toMatchObject({ changed: true, restarted: true })
    expect(rt.calls).toContain(`restart ${ID}`)
    m.runtimeChanged(ID, 'failed', 'activate threw: boom')
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
    expect((await recordOf())?.checkFailed).toBeUndefined()
  })

  it('an update this Astera cannot run whose rollback is refused answers 200, and enabling it rolls back', async () => {
    let refuse = true
    const { m } = setup({
      renameWaitsMs: [],
      rename: async (from, to) => {
        if (refuse && path.basename(from).startsWith('.previous-')) throw eperm()
        await fs.rename(from, to)
      }
    })
    refuse = false
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    refuse = true
    const r = await m.install({ path: await plugin('v1', { version: '1.1.0', astera: { minAsteraVersion: '9.0.0' } }), grant: ['jobs.read'] })
    expect(r.status).toBe(200)
    expect((await recordOf())?.checkFailed?.reason).toContain('could not be put back')
    refuse = false
    await m.setEnabled(ID, true)
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
  })

  it('a Host started with a copy under check it cannot run rolls back at once', async () => {
    await placeAt(await plugin('v2', { version: '1.1.0', astera: { minAsteraVersion: '9.0.0' } }), JIRA)
    await placeAt(await plugin('v1', { version: '1.0.0' }), `.previous-${JIRA}`)
    await writeRegistry(pluginsRoot(profile), [
      {
        id: ID,
        version: '1.1.0',
        folder: JIRA,
        enabled: true,
        granted: [],
        installedAt: 2_000,
        source: { kind: 'folder', path: '/x' },
        activation: { state: 'checking', since: 1, operationId: 'op-update' },
        previous: { version: '1.0.0', source: { kind: 'folder', path: '/x' }, granted: [], installedAt: 1_000 }
      }
    ])
    const { m } = setup()
    await m.startAll()
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
    expect(await versionIn(activeDir())).toBe('1.0.0')
  })

  // I3
  it('the answer to an update this Astera cannot run is the update as made, and says it was rolled back', async () => {
    const { m } = setup()
    const r = await updated(m, { minAsteraVersion: '9.0.0' }, ['jobs.read', 'jobs.create'])
    expect(r.status).toBe(200)
    expect(body(r)).toMatchObject({ version: '1.1.0', status: 'incompatible', replaced: '1.0.0', permissions: ['jobs.read', 'jobs.create'] })
    expect(body(r).rolledBack).toMatchObject({ from: '1.1.0', to: '1.0.0' })
    expect(body(r).checking).toBeUndefined()
    expect(body(r).activation).toBeUndefined()
  })

  // I4
  it('a copy whose check failed is not kept as the previous version, after it was turned off', async () => {
    const { m } = setup()
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'failed', 'boom')
    await waitFor(async () => expect((await recordOf())?.checkFailed).toBeDefined())
    await m.setEnabled(ID, false)
    await m.install({ path: await plugin('v1', { version: '1.0.1' }), grant: ['jobs.read'] })
    expect((await recordOf())?.previous).toBeUndefined()
    expect(existsSync(previousDir())).toBe(false)
  })

  it('enabling a copy whose check failed checks it again, and a pass makes it a copy kept for the next update', async () => {
    const { m, rt } = setup()
    await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    m.runtimeChanged(ID, 'failed', 'boom')
    await waitFor(async () => expect((await recordOf())?.checkFailed).toBeDefined())
    rt.statuses.set(ID, { status: 'failed', reason: 'boom' })
    expect(body(await m.setEnabled(ID, true))).toMatchObject({ restarted: true })
    expect((await recordOf())?.activation).toBeDefined()
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    expect((await recordOf())?.checkFailed).toBeUndefined()
    await m.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    expect((await recordOf())?.previous?.version).toBe('1.0.0')
  })

  // Minor 4
  it('an update made while a restored copy is checked keeps the restored copy as the previous version', async () => {
    const { m } = setup()
    await updated(m)
    m.runtimeChanged(ID, 'failed', 'boom')
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
    expect((await recordOf())?.activation?.recheck).toBe(true)
    await m.install({ path: await plugin('v1', { version: '1.2.0' }), grant: ['jobs.read'] })
    expect((await recordOf())?.previous?.version).toBe('1.0.0')
    expect(await versionIn(previousDir())).toBe('1.0.0')
  })

  // Minor 5
  it('a rollback does not grant again an origin revoked during the check', async () => {
    const { m } = setup()
    const permissions = ['jobs.read', 'network.request', 'panels.register']
    const withPanel = async (version: string): Promise<string> => {
      const at = await plugin('v1', { version, permissions, astera: { apiVersion: '2', ui: 'ui/index.html', contributes: { panels: [{ id: 'main', title: 'Jira' }] } } })
      await fs.mkdir(path.join(at, 'ui'), { recursive: true })
      await fs.writeFile(path.join(at, 'ui', 'index.html'), '<!doctype html>')
      return at
    }
    expect((await m.install({ path: await withPanel('1.0.0'), grant: permissions })).status).toBe(200)
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    expect((await m.grantOrigin({ id: ID, origin: 'https://kept.example.com', access: 'read', private: false })).status).toBe(200)
    expect((await m.grantOrigin({ id: ID, origin: 'https://revoked.example.com', access: 'read', private: false })).status).toBe(200)
    await m.install({ path: await withPanel('1.1.0'), grant: permissions })
    expect((await m.revoke({ id: ID, origin: 'https://revoked.example.com' })).status).toBe(200)
    m.runtimeChanged(ID, 'failed', 'boom')
    await waitFor(async () => expect((await recordOf())?.version).toBe('1.0.0'))
    expect((await recordOf())?.origins?.map((o) => o.origin)).toEqual(['https://kept.example.com'])
  })

  // Minor 6
  it('an interrupted reinstall of the same version puts the earlier copy back', async () => {
    const older = await plugin('older', { version: '1.0.0' })
    await fs.writeFile(path.join(older, 'which.txt'), 'older')
    const newer = await plugin('newer', { version: '1.0.0' })
    await fs.writeFile(path.join(newer, 'which.txt'), 'newer')
    await placeAt(newer, JIRA)
    await placeAt(older, `.previous-${JIRA}`)
    await writeRegistry(pluginsRoot(profile), [{ id: ID, version: '1.0.0', folder: JIRA, enabled: true, granted: [], installedAt: 1_000, source: { kind: 'folder', path: '/x' } }])
    await setup().m.list()
    expect(await fs.readFile(path.join(activeDir(), 'which.txt'), 'utf8')).toBe('older')
    expect(existsSync(previousDir())).toBe(false)
  })

  it('a previous folder left after its check ended is deleted at the next start', async () => {
    await placeAt(await plugin('v2', { version: '1.1.0' }), JIRA)
    await placeAt(await plugin('v1', { version: '1.0.0' }), `.previous-${JIRA}`)
    await writeRegistry(pluginsRoot(profile), [
      {
        id: ID,
        version: '1.1.0',
        folder: JIRA,
        enabled: true,
        granted: [],
        installedAt: 2_000,
        source: { kind: 'folder', path: '/x' },
        previous: { version: '1.0.0', source: { kind: 'folder', path: '/x' }, granted: [], installedAt: 1_000 }
      }
    ])
    await setup().m.list()
    expect(await versionIn(activeDir())).toBe('1.1.0')
    expect(existsSync(previousDir())).toBe(false)
    expect((await recordOf())?.previous).toBeUndefined()
  })

  // Minor 7
  it('a dev copy is never kept as the previous version', async () => {
    const { m } = setup()
    const src = await plugin('v1', { version: '1.0.0' })
    await m.install({ path: src, grant: ['jobs.read'], dev: true })
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    await m.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'] })
    expect((await recordOf())?.previous).toBeUndefined()
    expect(existsSync(previousDir())).toBe(false)
  })

  // Minor 8
  it('an install takes the operation id it is given, and the check audit lines carry it', async () => {
    const { m, audits } = setup()
    const r = await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'], operationId: 'req-install-1' })
    expect(body(r).operationId).toBe('req-install-1')
    expect((await recordOf())?.activation?.operationId).toBe('req-install-1')
    m.runtimeChanged(ID, 'running')
    await waitFor(() => expect(audits.map((a) => a.event)).toContain('activated'))
    expect(audits.find((a) => a.event === 'activated')?.detail).toBe('operation req-install-1')
    await m.install({ path: await plugin('v1', { version: '1.1.0' }), grant: ['jobs.read'], operationId: 'req-install-2' })
    m.runtimeChanged(ID, 'failed', 'boom')
    await waitFor(() => expect(audits.map((a) => a.event)).toContain('rolled-back'))
    expect(audits.find((a) => a.event === 'rolled-back')?.detail).toBe('from 1.1.0 to 1.0.0: boom; operation req-install-2')
  })

  // Minor 9
  it('a runtime word the Host cannot read the registry for is logged', async () => {
    const { m, logs } = setup()
    await fs.mkdir(pluginsRoot(profile), { recursive: true })
    await fs.writeFile(path.join(pluginsRoot(profile), 'plugins.json'), 'not json')
    m.runtimeChanged(ID, 'running')
    await waitFor(() => expect(logs.some((l) => l.includes(`what the runtime said of ${ID} was not heard`))).toBe(true))
  })

  // Minor 10
  it('an update whose old previous folder cannot be deleted is refused with the folder, and the plugin keeps running', async () => {
    let stuck = false
    const { m, rt } = setup({
      remove: async (p) => {
        if (stuck && path.basename(p).startsWith('.previous-')) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
        await fs.rm(p, { recursive: true, force: true })
      }
    })
    await updated(m)
    // 1.1.0 passes, but the previous version's folder will not go: the record keeps naming it
    stuck = true
    m.runtimeChanged(ID, 'running')
    await waitFor(async () => expect((await recordOf())?.activation).toBeUndefined())
    expect(await versionIn(previousDir())).toBe('1.0.0')
    expect((await recordOf())?.previous?.version).toBe('1.0.0')
    rt.calls.length = 0
    const r = await m.install({ path: await plugin('v1', { version: '1.2.0' }), grant: ['jobs.read'] })
    expect(r.status).toBe(500)
    expect(String(body(r).error)).toContain(`${previousDir()} could not be deleted`)
    expect((await recordOf())?.version).toBe('1.1.0')
    expect(rt.calls).not.toContain(`stop ${ID}`)
  })

  // Minor 11
  it('configure during a check restarts the plugin and keeps the check', async () => {
    // A check that outlasts the test: one that passed meanwhile would clear the record, or write it while the folder goes
    const { m, rt } = setup({ checkMs: 60_000 })
    const schema = { type: 'object', properties: { baseUrl: { type: 'string' } } }
    await m.install({ path: await plugin('v1', { version: '1.0.0', astera: { settingsSchema: schema } }), grant: ['jobs.read'] })
    const op = (await recordOf())?.activation?.operationId
    m.runtimeChanged(ID, 'running')
    rt.calls.length = 0
    await m.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    expect(rt.calls).toEqual([`stop ${ID}`, `start ${ID}`])
    expect((await recordOf())?.activation?.operationId).toBe(op)
  })

  // Minor 12
  it('a folder that names another plugin once copied is refused, not installed under the first one’s lock', async () => {
    const { m } = setup({
      copy: async (src, dest) => {
        await fs.cp(src, dest, { recursive: true })
        const pj = path.join(dest, 'package.json')
        const pkg = JSON.parse(await fs.readFile(pj, 'utf8')) as Record<string, unknown>
        await fs.writeFile(pj, JSON.stringify({ ...pkg, name: 'astera-other' }))
      }
    })
    const r = await m.install({ path: await plugin('v1', { version: '1.0.0' }), grant: ['jobs.read'] })
    expect(r.status).toBe(409)
    expect(String(body(r).error)).toContain('changed while it was copied')
    expect(await readRegistry(pluginsRoot(profile))).toEqual([])
  })
})

// PE-D part 2b: an update's inspect says what it changes, judged from what each version asks for
describe('an update’s inspect', () => {
  it('a folder update’s inspect carries the change', async () => {
    const src = await plugin(FOLDER)
    expect((await manager.install({ path: src, grant: ['jobs.read'] })).status).toBe(200)
    const next = await plugin('next', { version: '1.1.0', permissions: ['jobs.read', 'jobs.create', 'tasks.read'] })
    const r = body(await manager.inspect({ path: next }))
    expect((r.installed as Record<string, unknown>).change).toMatchObject({ newPermissions: ['tasks.read'], removedPermissions: [], carried: ['jobs.read'] })
  })
})

// PE-D part 3 (spec §5.3): a removal keeps the settings and panel data, deletes the secrets, and only an install from the
// same place takes the kept data over
describe('removing a plugin keeps its data', () => {
  const ID = '@acme/astera-jira'
  const FOLDER_NAME = '@acme+astera-jira'
  const SCHEMA = { type: 'object', properties: { baseUrl: { type: 'string' }, token: { type: 'string', secret: true } } }
  const settingsAt = (): string => path.join(pluginsRoot(profile), 'settings', `${FOLDER_NAME}.json`)
  const secretsAt = (): string => path.join(pluginsRoot(profile), 'secrets', FOLDER_NAME)

  it('keeps settings, deletes secrets, and the same folder takes them back', async () => {
    const src = await plugin(FOLDER, { astera: { settingsSchema: SCHEMA } })
    expect((await manager.install({ path: src, grant: [] })).status).toBe(200)
    await manager.configure(ID, { baseUrl: 'https://a.example', token: 'tok' }, undefined)
    const r = await manager.remove(ID)
    expect(r.status).toBe(200)
    expect(body(r)).toMatchObject({ id: ID, removed: true, kept: { settings: 1, backups: 0, dir: pluginsRoot(profile) }, deletedSecrets: ['token'] })
    expect(existsSync(settingsAt())).toBe(true)
    expect(existsSync(secretsAt())).toBe(false)
    expect(body(await manager.list()).kept).toEqual([expect.objectContaining({ id: ID, from: { kind: 'folder', path: src }, settings: 1 })])
    expect(((body(await manager.inspect({ path: src })) as Record<string, unknown>).kept as Record<string, unknown>).used).toBe(true)
    expect((await manager.install({ path: src, grant: [] })).status).toBe(200)
    expect(body(await manager.settings(ID)).values).toMatchObject({ baseUrl: 'https://a.example' })
    expect(body(await manager.list()).kept).toEqual([])
  })

  it('another folder deletes what was kept, and says so before', async () => {
    const src = await plugin(FOLDER, { astera: { settingsSchema: SCHEMA } })
    await manager.install({ path: src, grant: [] })
    await manager.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    await manager.remove(ID)
    const other = await plugin('other place', { astera: { settingsSchema: SCHEMA } })
    expect(((body(await manager.inspect({ path: other })) as Record<string, unknown>).kept as Record<string, unknown>).used).toBe(false)
    expect((await manager.install({ path: other, grant: [] })).status).toBe(200)
    expect(body(await manager.settings(ID)).values).toEqual({})
  })

  it('deleteData deletes everything, and a removed id with kept data is deleted later by its id', async () => {
    const src = await plugin(FOLDER, { astera: { settingsSchema: SCHEMA } })
    await manager.install({ path: src, grant: [] })
    await manager.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    expect(body(await manager.remove(ID, { deleteData: true }))).toEqual({ id: ID, version: '1.0.0', removed: true, deletedSecrets: [] })
    expect(existsSync(settingsAt())).toBe(false)
    await manager.install({ path: src, grant: [] })
    await manager.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    await manager.remove(ID)
    expect(body(await manager.remove(ID))).toEqual({ id: ID, removed: false, keptDataDeleted: true })
    expect(existsSync(settingsAt())).toBe(false)
  })

  it('a removal whose secrets cannot be deleted says so', async () => {
    const lines: string[] = []
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      log: (l) => lines.push(l),
      remove: async (p) => {
        if (p.includes(`${path.sep}secrets${path.sep}`)) throw new Error('EBUSY: resource busy or locked')
        await fs.rm(p, { recursive: true, force: true })
      }
    })
    await m.install({ path: await plugin(FOLDER, { astera: { settingsSchema: SCHEMA } }), grant: [] })
    await m.configure(ID, { baseUrl: 'https://a.example', token: 'tok' }, undefined)
    const r = await m.remove(ID)
    expect(r.status).toBe(200)
    expect(body(r).warning).toContain(secretsAt())
    expect(lines.some((l) => l.startsWith(`plugins: ${ID} was removed, but `))).toBe(true)
  })

  // Final review I3: the data is handled right after the record goes, before the slow deletion of the copy, so a Host
  // stopped during that deletion leaves its note and no secret
  it('handles the data before deleting the copy', async () => {
    let reached = (): void => {}
    const atDiscard = new Promise<void>((r) => (reached = r))
    let go = (): void => {}
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      remove: async (p) => {
        if (path.basename(p).startsWith('.retired-')) {
          reached()
          await new Promise<void>((r) => (go = r))
        }
        await fs.rm(p, { recursive: true, force: true })
      }
    })
    await m.install({ path: await plugin(FOLDER, { astera: { settingsSchema: SCHEMA } }), grant: [] })
    await m.configure(ID, { baseUrl: 'https://a.example', token: 'tok' }, undefined)
    const removing = m.remove(ID)
    await atDiscard
    expect(existsSync(secretsAt())).toBe(false)
    expect(existsSync(path.join(pluginsRoot(profile), 'settings', `${FOLDER_NAME}.kept.json`))).toBe(true)
    go()
    expect((await removing).status).toBe(200)
  })

  it('a takeover whose copy will not move keeps the note, and the data stays listed', async () => {
    const src = await plugin(FOLDER, { astera: { settingsSchema: SCHEMA } })
    await manager.install({ path: src, grant: [] })
    await manager.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    await manager.remove(ID)
    const refusing = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      renameWaitsMs: [],
      rename: async (from, to) => {
        if (to === path.join(installed(), FOLDER_NAME)) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
        await fs.rename(from, to)
      }
    })
    expect((await refusing.install({ path: src, grant: [] })).status).not.toBe(200)
    expect(body(await manager.list()).kept).toEqual([expect.objectContaining({ id: ID, settings: 1 })])
  })

  // Final review m8: an install with --yes never showed what it did with kept data
  it('the install says whether it used or deleted kept data', async () => {
    const src = await plugin(FOLDER, { astera: { settingsSchema: SCHEMA } })
    expect(body(await manager.install({ path: src, grant: [] })).keptDataUsed).toBeUndefined()
    await manager.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    await manager.remove(ID)
    expect(body(await manager.install({ path: src, grant: [] }))).toMatchObject({ keptDataUsed: true })
    // The note goes once the record is written
    expect(existsSync(path.join(pluginsRoot(profile), 'settings', `${FOLDER_NAME}.kept.json`))).toBe(false)
    await manager.remove(ID)
    const done = body(await manager.install({ path: await plugin('other place', { astera: { settingsSchema: SCHEMA } }), grant: [] }))
    expect(done).toMatchObject({ keptDataDeleted: true })
    expect(done.keptDataUsed).toBeUndefined()
  })

  // Final review m9: Settings' Delete of kept data never removes the plugin installed again since the list was read
  it('a removal of kept data only refuses an id that is installed', async () => {
    const src = await plugin(FOLDER, { astera: { settingsSchema: SCHEMA } })
    await manager.install({ path: src, grant: [] })
    await manager.configure(ID, { baseUrl: 'https://a.example' }, undefined)
    await manager.remove(ID)
    await manager.install({ path: src, grant: [] })
    const r = await manager.remove(ID, { keptOnly: true })
    expect(r.status).toBe(409)
    expect(body(r).error).toBe(`${ID} is installed again; remove it instead`)
    expect((await listed()).map((p) => p.id)).toEqual([ID])
    await manager.remove(ID)
    expect(body(await manager.remove(ID, { keptOnly: true }))).toEqual({ id: ID, removed: false, keptDataDeleted: true })
  })

  // Final review I3: data a removal stopped half way left with no note is deleted by the id, and by the next install
  it('data with no note is deleted by remove --id and by the next install', async () => {
    const orphan = async (): Promise<void> => {
      await fs.mkdir(path.dirname(settingsAt()), { recursive: true })
      await fs.writeFile(settingsAt(), JSON.stringify({ version: 1, values: { baseUrl: 'https://left.example' } }))
    }
    await orphan()
    expect(body(await manager.remove(ID))).toEqual({ id: ID, removed: false, keptDataDeleted: true })
    expect(existsSync(settingsAt())).toBe(false)
    await orphan()
    expect(body(await manager.install({ path: await plugin(FOLDER, { astera: { settingsSchema: SCHEMA } }), grant: [] }))).toMatchObject({ keptDataDeleted: true })
    expect(body(await manager.settings(ID)).values).toEqual({})
  })
})

// PE-D part 3: the CLI's edits with no Host and a starting Host take turns under one lock
describe('the edit lock', () => {
  it('a starting Host waits for a CLI edit, and goes on once a held lock outlasts its wait', async () => {
    const rt = fakeRuntime()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: rt.runtime })
    await m.install({ path: await plugin(FOLDER), grant: [] })
    rt.calls.length = 0
    let release = (): void => {}
    const held = withPluginsEditLock(pluginsRoot(profile), () => new Promise<void>((r) => (release = r)))
    await new Promise((r) => setTimeout(r, 50))
    const fresh = fakeRuntime()
    const starting = createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: fresh.runtime }).startAll()
    await new Promise((r) => setTimeout(r, 150))
    expect(fresh.calls).toEqual([])
    release()
    await held
    await starting
    expect(fresh.calls).toContain('start @acme/astera-jira')
    // A lock held past the manager's wait is logged and the start goes on
    const lines: string[] = []
    let stuck = (): void => {}
    const holding = withPluginsEditLock(pluginsRoot(profile), () => new Promise<void>((r) => (stuck = r)))
    await new Promise((r) => setTimeout(r, 50))
    const late = fakeRuntime()
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0', runtime: late.runtime, log: (l) => lines.push(l), editLockWaitMs: 100 }).startAll()
    expect(late.calls).toContain('start @acme/astera-jira')
    expect(lines).toContain('plugins: the plugins folder stayed locked by the CLI; going on')
    stuck()
    await holding
  })
})

// PE-D part 3 (spec §5.3 "crash loop 감지와 명시적 recovery state"): three Host starts that never settled, within 10
// minutes, turn Safe Mode on at the next start, and the list says why
describe('the crash loop', () => {
  const startsFile = (): string => path.join(pluginsRoot(profile), 'host-starts.json')
  const starts = async (): Promise<number[]> => fs.readFile(startsFile(), 'utf8').then((t) => (JSON.parse(t) as { starts: number[] }).starts, () => [])
  const writeStarts = (times: number[]): Promise<void> => fs.writeFile(startsFile(), JSON.stringify({ version: 1, starts: times }))
  const MIN = 60_000
  /** A Host starting: a fresh runtime, the test's clock, and what it logged and audited. */
  const host = (o: { startSettleMs?: number } = {}) => {
    const rt = fakeRuntime()
    const lines: string[] = []
    const records: Record<string, unknown>[] = []
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.0',
      runtime: rt.runtime,
      now: () => clock,
      log: (l) => lines.push(l),
      audit: { record: (e) => void records.push(e as unknown as Record<string, unknown>) },
      ...(o.startSettleMs !== undefined ? { startSettleMs: o.startSettleMs } : {})
    })
    return { m, rt, lines, records }
  }
  const installOne = async (): Promise<void> => {
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0' }).install({ path: await plugin(FOLDER), grant: [] })
  }

  it('three unsettled starts within 10 minutes turn Safe Mode on at the next start', async () => {
    await installOne()
    clock = 60 * MIN
    await writeStarts([clock - 9 * MIN, clock - 5 * MIN, clock - MIN])
    const h = host()
    await h.m.startAll()
    expect(h.rt.calls).toEqual([])
    expect(body(await h.m.list())).toMatchObject({ safeMode: true, safeModeBy: 'crash-loop', safeModeAt: clock })
    expect(JSON.parse(await fs.readFile(path.join(pluginsRoot(profile), 'safe-mode'), 'utf8'))).toEqual({ by: 'crash-loop', at: clock, starts: 3 })
    expect(h.records).toContainEqual({ plugin: '*', event: 'disabled', by: 'host', detail: 'Safe Mode on: the Host stopped 3 times within 10 minutes while starting plugins' })
    expect(h.lines.some((l) => l.includes('Safe Mode on: the Host stopped 3 times within 10 minutes'))).toBe(true)
    expect(existsSync(startsFile())).toBe(false)
    // doctor names it too
    const checks = body(await h.m.doctor('@acme/astera-jira')).checks as { name: string; ok: boolean; warn?: true; detail: string }[]
    expect(checks.find((c) => c.name === 'safe-mode')).toMatchObject({ ok: true, warn: true, detail: expect.stringContaining('the Host stopped 3 times within 10 minutes') })
  })

  it('a start settles after it ran, or when the Host leaves', async () => {
    await installOne()
    const h = host({ startSettleMs: 50 })
    await h.m.startAll()
    expect(h.rt.calls).toEqual(['start @acme/astera-jira'])
    expect(await starts()).toEqual([clock])
    await waitFor(async () => expect(await starts()).toEqual([]), { timeout: 3000 })
    const leaving = host({ startSettleMs: 60_000 })
    await leaving.m.startAll()
    expect(await starts()).toEqual([clock])
    await leaving.m.leaving()
    expect(await starts()).toEqual([])
  })

  // Final review m1: a Host that leaves on its own while its start still waits for the lock has started nothing
  it('a Host that leaves while its start waits for the lock counts nothing', async () => {
    await installOne()
    let release = (): void => {}
    const held = withPluginsEditLock(pluginsRoot(profile), () => new Promise<void>((r) => (release = r)))
    await new Promise((r) => setTimeout(r, 50))
    const h = host()
    const starting = h.m.startAll()
    await new Promise((r) => setTimeout(r, 100))
    await h.m.leaving()
    release()
    await held
    await starting
    expect(await starts()).toEqual([])
  })

  // Final review m11: only a start that runs a plugin process counts; a panel-only plugin starts none
  it('a start that runs no plugin process counts nothing', async () => {
    const at = await plugin('panel only', {
      name: 'hello-panel',
      permissions: ['commands.register', 'panels.register'],
      astera: { apiVersion: '2', entry: undefined, ui: 'dist/ui/index.html', contributes: { commands: [{ id: 'open', title: 'Open', panel: 'main' }], panels: [{ id: 'main', title: 'Hello' }] } }
    })
    await fs.mkdir(path.join(at, 'dist', 'ui'), { recursive: true })
    await fs.writeFile(path.join(at, 'dist', 'ui', 'index.html'), '<!doctype html><title>hello</title>')
    expect((await createPluginManager({ profileDir: profile, hostVersion: '1.5.0' }).install({ path: at, grant: ['commands.register', 'panels.register'] })).status).toBe(200)
    await host().m.startAll()
    expect(existsSync(startsFile())).toBe(false)
    // Nor a Host with no runtime to start one
    await installOne()
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0', now: () => clock }).startAll()
    expect(existsSync(startsFile())).toBe(false)
  })

  it('a start with no enabled plugin, and starts spread over more than 10 minutes, count nothing', async () => {
    await host().m.startAll()
    expect(existsSync(startsFile())).toBe(false)
    await installOne()
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0' }).setEnabled('@acme/astera-jira', false)
    await host().m.startAll()
    expect(existsSync(startsFile())).toBe(false)
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.0' }).setEnabled('@acme/astera-jira', true)
    clock = 60 * MIN
    await writeStarts([clock - 25 * MIN, clock - 15 * MIN, clock - 11 * MIN])
    const spread = host()
    await spread.m.startAll()
    expect(spread.rt.calls).toEqual(['start @acme/astera-jira'])
    expect(await starts()).toEqual([clock])
    // Two within the window and this one: three, still starting
    await writeStarts([clock - 12 * MIN, clock - 5 * MIN, clock - MIN])
    const two = host()
    await two.m.startAll()
    expect(two.rt.calls).toEqual(['start @acme/astera-jira'])
    expect(await starts()).toEqual([clock - 5 * MIN, clock - MIN, clock])
    expect(body(await two.m.list()).safeMode).toBeUndefined()
  })

  it('Safe Mode turned on by a person has no reason, and turning it off clears the reason and the starts', async () => {
    await installOne()
    await fs.writeFile(path.join(pluginsRoot(profile), 'safe-mode'), '')
    const person = body(await host().m.list())
    expect(person.safeMode).toBe(true)
    expect(person.safeModeBy).toBeUndefined()
    await fs.rm(path.join(pluginsRoot(profile), 'safe-mode'))
    clock = 60 * MIN
    await writeStarts([clock - 3 * MIN, clock - 2 * MIN, clock - MIN])
    const h = host()
    await h.m.startAll()
    expect(body(await h.m.list()).safeModeBy).toBe('crash-loop')
    await writeStarts([clock])
    expect(body(await h.m.safeMode({ on: false }))).toMatchObject({ safeMode: false, changed: true })
    expect(existsSync(path.join(pluginsRoot(profile), 'safe-mode'))).toBe(false)
    expect(existsSync(startsFile())).toBe(false)
    const after = body(await h.m.list())
    expect(after.safeMode).toBeUndefined()
    expect(after.safeModeBy).toBeUndefined()
  })
})
