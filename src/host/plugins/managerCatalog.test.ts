// Phase 4 (spec M2, M3): installing, updating and revoking plugins from a signed catalog through the plugin manager, over
// a registry on disk: an index, its signature, and packages packed from the samples.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPluginManager, type PluginManager } from './manager'
import { readRegistry, pluginsRoot, writeRegistry } from './registry'
import { copyPluginFolder } from './copyFolder'
import { packFolder } from './pack'
import { sourceKey } from './installSource'
import { generateCatalogKey, signIndex } from './catalogVerify'
import { CATALOG_DOWNLOADS, createCatalogStore } from './catalogStore'
import { pluginsCommand } from './commands'
import { AUDIT_FILE, createPluginAudit } from '../../core/plugins/pluginAudit'
import { removeFixture } from '../../core/testFixtures'
import { backupsDir } from './pluginData'
import { listBackups, takeBackup } from './pluginBackups'

const examples = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/plugins')
const key = generateCatalogKey()
const root = generateCatalogKey()
let dir: string
let profile: string
let registry: string
let manager: PluginManager
let clock: number
// The catalog and auto-update flows pack, unpack and copy for real: a slow Windows runner took 2.5 s where vi.waitFor's
// default gives 1 s
const eventually = <T>(f: () => T | Promise<T>): Promise<T> => vi.waitFor(f, { timeout: 10_000, interval: 20 })

type Pkg = { file: string; sha256: string; sizeBytes: number }
/** Packs the Hello panel sample at `version`, asking for `permissions`, into the registry's artifacts. */
async function pack(version: string, permissions = ['commands.register', 'panels.register', 'workspace.read']): Promise<Pkg> {
  const copy = path.join(dir, `src-${version}`)
  await copyPluginFolder(path.join(examples, 'hello-panel'), copy)
  const pj = JSON.parse(await fs.readFile(path.join(copy, 'package.json'), 'utf8'))
  pj.version = version
  pj.astera.permissions = permissions
  await fs.writeFile(path.join(copy, 'package.json'), JSON.stringify(pj))
  const { tgz } = await packFolder(copy)
  const file = `artifacts/hello-${version}.tgz`
  await fs.mkdir(path.join(registry, 'artifacts'), { recursive: true })
  await fs.writeFile(path.join(registry, file), tgz)
  return { file, sha256: createHash('sha256').update(tgz).digest('hex'), sizeBytes: tgz.length }
}
const versionEntry = (version: string, p: Pkg, permissions = ['commands.register', 'panels.register', 'workspace.read']): Record<string, unknown> => ({
  version,
  asteraRange: '>=1.0.0',
  artifactUrl: p.file,
  sha256: p.sha256,
  sizeBytes: p.sizeBytes,
  permissions
})
async function publish(sequence: number, versions: Record<string, unknown>[], over: Record<string, unknown> = {}): Promise<string> {
  const text = JSON.stringify({
    schemaVersion: 1,
    sequence,
    expires: '2099-01-01T00:00:00Z',
    plugins: [{ id: 'astera-hello-panel', publisher: 'example', name: 'Hello Panel', category: 'development', trustLevel: 'restricted-ui', versions }],
    ...over
  })
  await fs.writeFile(path.join(registry, 'index.json'), text)
  await fs.writeFile(path.join(registry, 'index.json.sig'), signIndex(Buffer.from(text), 'main', key.privateKeyPem))
  return path.join(registry, 'index.json')
}
const body = (r: { body: unknown }): Record<string, unknown> => r.body as Record<string, unknown>
const OFFICIAL = (): { url: string; rootEpoch: number; rootKeys: { id: string; publicKey: string }[] } => ({
  url: path.join(dir, 'official', 'index.json'),
  rootEpoch: 1,
  rootKeys: [{ id: 'root-a', publicKey: root.publicKey }]
})
const configure = async (): Promise<void> => {
  const r = await manager.catalogConfigure({ url: path.join(registry, 'index.json'), keys: [{ id: 'main', publicKey: key.publicKey }] })
  expect(r.status).toBe(200)
}
const expectOf = async (version: string): Promise<Record<string, unknown>> => {
  const shown = await manager.catalogInspect({ id: 'astera-hello-panel', version })
  expect(shown.status, JSON.stringify(shown.body)).toBe(200)
  const b = body(shown)
  return { name: b.id, version: b.version, sha256: (b.catalog as Record<string, unknown>).sha256, trust: b.trust }
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mgr-catalog-'))
  profile = path.join(dir, 'profile')
  registry = path.join(dir, 'registry')
  await fs.mkdir(registry, { recursive: true })
  clock = 1_000
  // The official catalog is a local address with nothing published there, so no test reaches the network
  manager = createPluginManager({ profileDir: profile, hostVersion: '1.5.5', now: () => clock, officialCatalog: OFFICIAL() })
})
afterEach(async () => {
  await removeFixture(dir)
})

describe('the plugin catalog in the manager', () => {
  // PE-C: the official catalog is the source when none is set
  it('uses the official catalog until one is set, then lists that one’s plugins with the newest version this Astera runs', async () => {
    expect(body(await manager.catalog({}))).toEqual({ configured: true, official: true, url: OFFICIAL().url, expired: false, plugins: [], unavailable: [], autoCheck: true })
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    const read = body(await manager.catalog({ refresh: true }))
    expect(read).toMatchObject({ configured: true, official: false, sequence: 1, expired: false, keys: ['main'], unavailable: [] })
    expect(read.plugins).toEqual([expect.objectContaining({ id: 'astera-hello-panel', latest: expect.objectContaining({ version: '0.1.0' }), installed: null })])
  })

  it('shows what installing an exact version would install, from the bytes the index names', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    await manager.catalog({ refresh: true })
    const shown = body(await manager.catalogInspect({ id: 'astera-hello-panel' }))
    expect(shown).toMatchObject({ id: 'astera-hello-panel', version: '0.1.0', trust: 'restricted-ui', permissions: ['commands.register', 'panels.register', 'workspace.read'] })
    expect(shown.catalog).toMatchObject({ version: '0.1.0', sha256: p.sha256, publisher: 'example' })
  })

  it('installs that exact version as a catalog install, and lists it installed', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    await manager.catalog({ refresh: true })
    const r = await manager.catalogInstall({ id: 'astera-hello-panel', version: '0.1.0', grant: ['commands.register', 'panels.register'], expect: await expectOf('0.1.0') })
    expect(r.status).toBe(200)
    expect(body(r)).toMatchObject({ id: 'astera-hello-panel', version: '0.1.0', source: { kind: 'catalog', id: 'astera-hello-panel', version: '0.1.0', sha256: p.sha256 } })
    expect((await readRegistry(pluginsRoot(profile)))[0].source).toMatchObject({ kind: 'catalog', version: '0.1.0' })
    expect((body(await manager.catalog({})).plugins as Record<string, unknown>[])[0].installed).toEqual({ version: '0.1.0', enabled: true, fromCatalog: true })
  })

  it('refuses a package that asks for more than the catalog lists, and one whose bytes are not the ones named', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p, ['commands.register'])])
    await configure()
    await manager.catalog({ refresh: true })
    const shown = await manager.catalogInspect({ id: 'astera-hello-panel', version: '0.1.0' })
    expect(shown.status).toBe(400)
    expect(body(shown).error).toBe('astera-hello-panel 0.1.0 from the catalog: the package asks for panels.register, workspace.read, which the catalog does not list')
    await publish(2, [{ ...versionEntry('0.1.0', p), sha256: 'c'.repeat(64) }])
    await manager.catalog({ refresh: true })
    const tampered = await manager.catalogInspect({ id: 'astera-hello-panel', version: '0.1.0' })
    expect(tampered.status).toBe(400)
    expect(body(tampered).error).toMatch(/is not the package the catalog names: its sha256 differs$/)
  })

  // The 2026-12-08 Mac check: `catalog-configure` and then `catalog-install` answered "no verified index yet; refresh it"
  it('reads a catalog just set before inspecting or installing from it', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    const shown = await manager.catalogInspect({ id: 'astera-hello-panel', version: '0.1.0' })
    expect(shown.status).toBe(200)
    expect(body(shown)).toMatchObject({ version: '0.1.0', catalog: expect.objectContaining({ sha256: p.sha256 }) })
    expect(body(await manager.catalog({}))).toMatchObject({ official: false, sequence: 1 })
    const r = await manager.catalogInstall({ id: 'astera-hello-panel', version: '0.1.0', grant: ['commands.register', 'panels.register'], expect: await expectOf('0.1.0') })
    expect(r.status).toBe(200)
  })

  it('installs nothing from an expired index, nor from a catalog whose index cannot be read, saying why', async () => {
    const none = body(await manager.catalogInstall({ id: 'astera-hello-panel', version: '0.1.0', grant: [], expect: {} }))
    expect(none.error).toMatch(/^the catalog has no verified index yet \(.+\); refresh it$/)
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)], { expires: '2020-01-01T00:00:00Z' })
    clock = Date.parse('2030-01-01T00:00:00Z')
    await configure()
    await manager.catalog({ refresh: true })
    const r = await manager.catalogInspect({ id: 'astera-hello-panel', version: '0.1.0' })
    expect(r.status).toBe(409)
    expect(body(r).error).toBe('the catalog index expired; refresh it before installing')
  })

  it('updates to a newer version, asking again only for what was not granted before', async () => {
    const p1 = await pack('0.1.0', ['commands.register', 'panels.register'])
    await publish(1, [versionEntry('0.1.0', p1, ['commands.register', 'panels.register'])])
    await configure()
    await manager.catalog({ refresh: true })
    await manager.catalogInstall({ id: 'astera-hello-panel', version: '0.1.0', grant: ['commands.register', 'panels.register'], expect: await expectOf('0.1.0') })
    const p2 = await pack('0.2.0')
    await publish(2, [versionEntry('0.1.0', p1, ['commands.register', 'panels.register']), versionEntry('0.2.0', p2)])
    await manager.catalog({ refresh: true })
    const read = body(await manager.catalog({}))
    expect((read.plugins as Record<string, unknown>[])[0]).toMatchObject({ latest: expect.objectContaining({ version: '0.2.0' }), installed: { version: '0.1.0', enabled: true, fromCatalog: true }, newPermissions: ['workspace.read'] })
    const r = await manager.catalogInstall({ id: 'astera-hello-panel', version: '0.2.0', grant: ['commands.register', 'panels.register', 'workspace.read'], expect: await expectOf('0.2.0') })
    expect(body(r)).toMatchObject({ version: '0.2.0', replaced: '0.1.0' })
  })

  it('marks a revoked version, turns it off when a verified index names it, and will not turn it on', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    await manager.catalog({ refresh: true })
    await manager.catalogInstall({ id: 'astera-hello-panel', version: '0.1.0', grant: ['commands.register', 'panels.register'], expect: await expectOf('0.1.0') })
    await publish(2, [versionEntry('0.1.0', p)], { revoked: [{ id: 'astera-hello-panel', version: '0.1.0', reason: 'leaks a token' }] })
    const read = body(await manager.catalog({ refresh: true }))
    expect(read.disabled).toEqual(['astera-hello-panel'])
    const listed = (body(await manager.list()).plugins as Record<string, unknown>[])[0]
    expect(listed).toMatchObject({ enabled: false, revoked: 'leaks a token' })
    const on = await manager.setEnabled('astera-hello-panel', true)
    expect(on.status).toBe(409)
    expect(body(on).error).toBe('astera-hello-panel 0.1.0 was revoked by the catalog (leaks a token); update or remove it')
    // Revoked versions are never offered
    expect((read.plugins as Record<string, unknown>[])[0].latest).toBeNull()
  })

  it('keeps the copy it had when the catalog cannot be reached, and says so', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    await manager.catalog({ refresh: true })
    await fs.rm(path.join(registry, 'index.json'))
    const read = body(await manager.catalog({ refresh: true }))
    expect(read).toMatchObject({ configured: true, sequence: 1, problem: 'the index is not a file' })
    expect((read.plugins as unknown[]).length).toBe(1)
  })

  it('goes back to the official catalog when cleared, and says whether anything changed', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    expect(body(await manager.catalogConfigure({ clear: true }))).toEqual({ configured: true, official: true, url: OFFICIAL().url, changed: true })
    expect(body(await manager.catalogConfigure({ clear: true }))).toEqual({ configured: true, official: true, url: OFFICIAL().url, changed: false })
    expect(body(await manager.catalog({}))).toMatchObject({ official: true, url: OFFICIAL().url, plugins: [] })
    expect(body(await manager.catalogConfigure({ url: 'http://x.invalid/index.json', keys: [] })).error).toBe('url must be an https address or the absolute path of a .json index on this computer')
  })

  // Final review m3: the person's own input mistake is a refusal they can read, not a server error
  it('refuses the official address as one’s own catalog with a 400 that says why', async () => {
    const r = await manager.catalogConfigure({ url: OFFICIAL().url, keys: [{ id: 'main', publicKey: key.publicKey }] })
    expect(r.status).toBe(400)
    expect(body(r).error).toBe('that is the official catalog: catalog-configure --clear uses it')
  })

  // PE-C: an entry or version that needs a newer Astera is listed as such, and refused by name
  it('refuses an exact version the catalog marks unavailable, saying it needs a newer Astera', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p), { ...versionEntry('0.2.0', p), apiVersion: '9' }])
    await configure()
    const read = body(await manager.catalog({ refresh: true }))
    expect(read.unavailable).toEqual([{ id: 'astera-hello-panel', version: '0.2.0', reason: 'needs a newer Astera (apiVersion 9)' }])
    const r = await manager.catalogInspect({ id: 'astera-hello-panel', version: '0.2.0' })
    expect(r.status).toBe(409)
    expect(body(r).error).toBe('astera-hello-panel 0.2.0 needs a newer Astera (apiVersion 9)')
  })

  it('refuses a package whose Plugin API is not the one its catalog version lists', async () => {
    const p = await pack('0.1.0')
    await publish(1, [{ ...versionEntry('0.1.0', p), apiVersion: '1' }])
    await configure()
    await manager.catalog({ refresh: true })
    const r = await manager.catalogInspect({ id: 'astera-hello-panel', version: '0.1.0' })
    expect(r.status).toBe(400)
    expect(body(r).error).toContain('the package speaks Plugin API 2, the catalog lists 1')
  })
})

// Phase 4 final review m4, m5, m15
describe('the plugin catalog in the manager, final review fixes', () => {
  it('keeps only the packages installed versions need in .downloads (m5)', async () => {
    const p1 = await pack('0.1.0', ['commands.register', 'panels.register'])
    const p2 = await pack('0.2.0', ['commands.register', 'panels.register'])
    await publish(1, [versionEntry('0.1.0', p1, ['commands.register', 'panels.register']), versionEntry('0.2.0', p2, ['commands.register', 'panels.register'])])
    await configure()
    await manager.catalog({ refresh: true })
    await manager.catalogInstall({ id: 'astera-hello-panel', version: '0.1.0', grant: ['commands.register', 'panels.register'], expect: await expectOf('0.1.0') })
    await manager.catalogInstall({ id: 'astera-hello-panel', version: '0.2.0', grant: ['commands.register', 'panels.register'], expect: await expectOf('0.2.0') })
    const downloads = path.join(pluginsRoot(profile), '.downloads')
    expect(await fs.readdir(downloads)).toEqual([`${p2.sha256}.tgz`])
    await manager.remove('astera-hello-panel')
    expect(await fs.readdir(downloads)).toEqual([])
  })

  // PE-D part 3 final review m14: a package that a removal with no Host left in .downloads goes at the next Host start
  it('prunes at the Host start what a removal with no Host left in .downloads', async () => {
    const downloads = path.join(pluginsRoot(profile), '.downloads')
    await fs.mkdir(downloads, { recursive: true })
    await fs.writeFile(path.join(downloads, `${'a'.repeat(64)}.tgz`), 'x')
    await manager.startAll()
    expect(await fs.readdir(downloads)).toEqual([])
  })

  it('refuses a package whose own manifest says it does not run on this Astera (m15)', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    await manager.catalog({ refresh: true })
    // The same package with an engines range this Astera does not satisfy
    const copy = path.join(dir, 'src-engines')
    await copyPluginFolder(path.join(examples, 'hello-panel'), copy)
    const pj = JSON.parse(await fs.readFile(path.join(copy, 'package.json'), 'utf8'))
    pj.engines = { astera: '>=9.0.0' }
    await fs.writeFile(path.join(copy, 'package.json'), JSON.stringify(pj))
    const { tgz } = await packFolder(copy)
    await fs.writeFile(path.join(registry, 'artifacts', 'engines.tgz'), tgz)
    await publish(2, [{ ...versionEntry('0.1.0', p), artifactUrl: 'artifacts/engines.tgz', sha256: createHash('sha256').update(tgz).digest('hex'), sizeBytes: tgz.length }])
    await manager.catalog({ refresh: true })
    const r = await manager.catalogInspect({ id: 'astera-hello-panel', version: '0.1.0' })
    expect(r.status).toBe(409)
    expect(body(r).error).toMatch(/^astera-hello-panel 0\.1\.0 from the catalog will not run here: /)
  })

  it('answers the plugin list while a catalog refresh waits on the network (m4)', async () => {
    let release: () => void = () => {}
    let fetching: () => void = () => {}
    const asked = new Promise<void>((r) => {
      fetching = r
    })
    const slow = (async () => {
      fetching()
      await new Promise<void>((r) => {
        release = r
      })
      return new Response('no', { status: 404 })
    }) as unknown as typeof fetch
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.5', now: () => clock, fetch: slow })
    await m.catalogConfigure({ url: 'https://example.invalid/index.json', keys: [{ id: 'main', publicKey: key.publicKey }] })
    const refreshing = m.catalog({ refresh: true })
    await asked
    const listed = await Promise.race([m.list().then(() => 'listed'), new Promise((r) => setTimeout(() => r('blocked'), 1000))])
    release()
    await refreshing
    expect(listed).toBe('listed')
  })
})

// PE-D part 1 (design "Source pinning"): a catalog install records where it came from; an older record without it updates
// quietly; a catalog install over a folder install names the change and needs it approved.
describe('catalog sources', () => {
  const ID = 'astera-hello-panel'
  const PERMS = ['commands.register', 'panels.register', 'workspace.read']
  const ready = async (): Promise<void> => {
    await publish(1, [versionEntry('0.1.0', await pack('0.1.0')), versionEntry('0.2.0', await pack('0.2.0'))])
    await configure()
    await manager.catalog({ refresh: true })
  }
  const recordOf = async () => (await readRegistry(pluginsRoot(profile))).find((r) => r.id === ID)

  it('a catalog install records the index and the publisher', async () => {
    await ready()
    expect((await manager.catalogInstall({ id: ID, version: '0.1.0', grant: PERMS, expect: await expectOf('0.1.0') })).status).toBe(200)
    expect((await recordOf())?.source).toMatchObject({ kind: 'catalog', index: path.join(registry, 'index.json'), publisher: 'example' })
  })

  it('an existing catalog install with neither updates with no new approval', async () => {
    await ready()
    await manager.catalogInstall({ id: ID, version: '0.1.0', grant: PERMS, expect: await expectOf('0.1.0') })
    // As an Astera before PE-D part 1 wrote it
    const rs = await readRegistry(pluginsRoot(profile))
    await writeRegistry(
      pluginsRoot(profile),
      rs.map((r) => (r.source.kind === 'catalog' ? { ...r, source: { kind: 'catalog' as const, id: r.source.id, version: r.source.version, sha256: r.source.sha256, url: r.source.url } } : r))
    )
    expect((await manager.catalogInstall({ id: ID, version: '0.2.0', grant: PERMS, expect: await expectOf('0.2.0') })).status).toBe(200)
  })

  it('a catalog install over a folder install needs expect.replaces', async () => {
    await ready()
    const folder = path.join(dir, 'hello-folder')
    await copyPluginFolder(path.join(examples, 'hello-panel'), folder)
    expect((await manager.install({ path: folder, grant: PERMS })).status).toBe(200)
    const plain = await manager.catalogInstall({ id: ID, version: '0.2.0', grant: PERMS, expect: await expectOf('0.2.0') })
    expect(plain.status).toBe(409)
    expect(body(plain).error).toBe(`the plugin it would replace came from the folder ${folder}; run the install again to see it`)
    const shown = body(await manager.catalogInspect({ id: ID, version: '0.2.0' }))
    expect(shown.installed).toMatchObject({ sourceChange: true, replaces: sourceKey({ kind: 'folder', path: folder }) })
    const done = await manager.catalogInstall({ id: ID, version: '0.2.0', grant: PERMS, expect: { ...(await expectOf('0.2.0')), replaces: sourceKey({ kind: 'folder', path: folder }) } })
    expect(done.status).toBe(200)
  })
})

// PE-D part 1 (spec §5.2): "revoke된 이전 버전으로 자동 롤백하지 않는다". The Hello panel sample with a host entry beside its
// page is trusted code, so it is checked when it starts and keeps its previous version.
describe('a rollback and the catalog', () => {
  const ID = 'astera-hello-panel'
  const PERMS = ['commands.register', 'panels.register', 'workspace.read']
  async function packHost(version: string): Promise<Pkg> {
    const copy = path.join(dir, `host-${version}`)
    await copyPluginFolder(path.join(examples, 'hello-panel'), copy)
    const pj = JSON.parse(await fs.readFile(path.join(copy, 'package.json'), 'utf8'))
    pj.version = version
    pj.astera.entry = 'host.mjs'
    await fs.writeFile(path.join(copy, 'package.json'), JSON.stringify(pj))
    await fs.writeFile(path.join(copy, 'host.mjs'), 'export default {}')
    const { tgz } = await packFolder(copy)
    const file = `artifacts/host-${version}.tgz`
    await fs.mkdir(path.join(registry, 'artifacts'), { recursive: true })
    await fs.writeFile(path.join(registry, file), tgz)
    return { file, sha256: createHash('sha256').update(tgz).digest('hex'), sizeBytes: tgz.length }
  }
  async function publishHost(sequence: number, versions: Record<string, unknown>[], over: Record<string, unknown> = {}): Promise<void> {
    const text = JSON.stringify({
      schemaVersion: 1,
      sequence,
      expires: '2099-01-01T00:00:00Z',
      plugins: [{ id: ID, publisher: 'example', name: 'Hello Panel', category: 'development', trustLevel: 'trusted', versions }],
      ...over
    })
    await fs.writeFile(path.join(registry, 'index.json'), text)
    await fs.writeFile(path.join(registry, 'index.json.sig'), signIndex(Buffer.from(text), 'main', key.privateKeyPem))
  }

  it('a previous version the catalog revoked is not restored', async () => {
    const statuses = new Map<string, { status: 'running' | 'stopped' | 'failed' }>()
    const runtime = {
      start: (p: { id: string }) => void statuses.set(p.id, { status: 'running' }),
      restart: (p: { id: string }) => void statuses.set(p.id, { status: 'running' }),
      stop: async (id: string) => void statuses.set(id, { status: 'stopped' }),
      status: (id: string) => statuses.get(id),
      forget: async () => {}
    }
    const audits: { event: string; detail?: string }[] = []
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.5',
      now: () => clock,
      officialCatalog: OFFICIAL(),
      runtime,
      checkMs: 30,
      audit: { record: (e) => void audits.push(e) }
    })
    const p1 = await packHost('0.1.0')
    const p2 = await packHost('0.2.0')
    await publishHost(1, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)])
    expect((await m.catalogConfigure({ url: path.join(registry, 'index.json'), keys: [{ id: 'main', publicKey: key.publicKey }] })).status).toBe(200)
    await m.catalog({ refresh: true })
    const install = async (version: string): Promise<void> => {
      const shown = body(await m.catalogInspect({ id: ID, version }))
      const expected = { name: shown.id, version: shown.version, sha256: (shown.catalog as Record<string, unknown>).sha256, trust: shown.trust }
      expect((await m.catalogInstall({ id: ID, version, grant: PERMS, expect: expected })).status).toBe(200)
    }
    const recordOf = async () => (await readRegistry(pluginsRoot(profile))).find((r) => r.id === ID)
    await install('0.1.0')
    m.runtimeChanged(ID, 'running')
    await eventually(async () => expect((await recordOf())?.activation).toBeUndefined())
    await install('0.2.0')
    expect((await recordOf())?.previous?.version).toBe('0.1.0')
    await publishHost(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)], { revoked: [{ id: ID, version: '0.1.0', reason: 'leaks a token' }] })
    await m.catalog({ refresh: true })
    m.runtimeChanged(ID, 'failed', 'boom')
    await eventually(async () => expect((await recordOf())?.activation).toBeUndefined())
    expect((await recordOf())?.version).toBe('0.2.0')
    expect(audits.find((a) => a.event === 'activation-failed')?.detail).toContain('the previous version 0.1.0 was revoked (leaks a token), so it was not restored')
    expect(audits.some((a) => a.event === 'rolled-back')).toBe(false)
  })

  // PE-D part 2a final review: the turn-off at start comes before the start loop, so a revoked version never starts
  it('a Host start never starts a version the kept index revokes', async () => {
    const recording = () => {
      const calls: string[] = []
      const statuses = new Map<string, { status: 'running' | 'stopped' }>()
      return {
        calls,
        runtime: {
          start: (p: { id: string }) => (calls.push(`start ${p.id}`), void statuses.set(p.id, { status: 'running' })),
          restart: (p: { id: string }) => (calls.push(`restart ${p.id}`), void statuses.set(p.id, { status: 'running' })),
          stop: async (id: string) => (calls.push(`stop ${id}`), void statuses.set(id, { status: 'stopped' })),
          status: (id: string) => statuses.get(id),
          forget: async () => {}
        }
      }
    }
    const first = recording()
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.5', now: () => clock, officialCatalog: OFFICIAL(), runtime: first.runtime })
    const p1 = await packHost('0.1.0')
    await publishHost(1, [versionEntry('0.1.0', p1)])
    expect((await m.catalogConfigure({ url: path.join(registry, 'index.json'), keys: [{ id: 'main', publicKey: key.publicKey }] })).status).toBe(200)
    await m.catalog({ refresh: true })
    const shown = body(await m.catalogInspect({ id: ID, version: '0.1.0' }))
    const expected = { name: shown.id, version: shown.version, sha256: (shown.catalog as Record<string, unknown>).sha256, trust: shown.trust }
    expect((await m.catalogInstall({ id: ID, version: '0.1.0', grant: PERMS, expect: expected })).status).toBe(200)
    expect(first.calls).toContain(`start ${ID}`)
    await publishHost(2, [versionEntry('0.1.0', p1)], { revoked: [{ id: ID, version: '0.1.0', reason: 'leaks a token' }] })
    expect((await createCatalogStore({ root: pluginsRoot(profile), now: () => clock, official: OFFICIAL() }).refresh()).ok).toBe(true)
    const second = recording()
    await createPluginManager({ profileDir: profile, hostVersion: '1.5.5', now: () => clock, officialCatalog: OFFICIAL(), runtime: second.runtime }).startAll()
    expect(second.calls).not.toContain(`start ${ID}`)
  })
})

// PE-D part 2a: only the catalog that is set turns an install off, the Host's start does it from the cached index, and
// each row says whether an update exists or what to install instead.
describe('the catalog that is set', () => {
  const ID = 'astera-hello-panel'
  const PERMS = ['commands.register', 'panels.register', 'workspace.read']
  const REVOKED = { revoked: [{ id: ID, version: '0.1.0', reason: 'leaks a token' }] }
  type Audited = { plugin: string; event: string; by?: string; detail?: string }
  const withAudit = () => {
    const audits: Audited[] = []
    const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.5', now: () => clock, officialCatalog: OFFICIAL(), audit: { record: (e) => void audits.push(e) } })
    return { m, audits }
  }
  const recordOf = async () => (await readRegistry(pluginsRoot(profile))).find((r) => r.id === ID)
  const rowOf = async (m: PluginManager) => (body(await m.list()).plugins as Record<string, unknown>[]).find((p) => p.id === ID)
  /** Installs `version` (already published) from the catalog that is set. */
  const installFromCatalog = async (version: string): Promise<void> => {
    const r = await manager.catalogInstall({ id: ID, version, grant: PERMS, expect: await expectOf(version) })
    expect(r.status).toBe(200)
  }
  /** The index the store keeps, refreshed without the manager: as a Host that stopped before it could act on it left it. */
  const cacheOnly = async (): Promise<void> => {
    const r = await createCatalogStore({ root: pluginsRoot(profile), now: () => clock, official: OFFICIAL() }).refresh()
    expect(r.ok).toBe(true)
  }
  const turnedOff = { plugin: ID, event: 'disabled', by: 'catalog', detail: 'revoked by the catalog' }

  it('a Host start turns off a revoked version from the cached index, without the network', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    await manager.catalog({ refresh: true })
    await installFromCatalog('0.1.0')
    await publish(2, [versionEntry('0.1.0', p)], REVOKED)
    await cacheOnly()
    await fs.rm(path.join(registry, 'index.json'))
    const { m, audits } = withAudit()
    await m.startAll()
    expect((await recordOf())?.enabled).toBe(false)
    expect(audits).toContainEqual(expect.objectContaining(turnedOff))
    expect(await rowOf(m)).toMatchObject({ enabled: false, revoked: 'leaks a token' })
  })

  // Review Focus 2
  it('an expired cached index still turns off what it revokes at start', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    await manager.catalog({ refresh: true })
    await installFromCatalog('0.1.0')
    // A newer version is there too: an expired index offers it neither as an update nor instead (final review minor 11)
    const p2 = await pack('0.2.0')
    await publish(2, [versionEntry('0.1.0', p), versionEntry('0.2.0', p2)], { ...REVOKED, expires: '2000-01-01T00:00:00Z' })
    // The clock past the index's expiry, as a Host started long after it
    clock = Date.parse('2030-01-01T00:00:00Z')
    await cacheOnly()
    const { m } = withAudit()
    await m.startAll()
    expect((await recordOf())?.enabled).toBe(false)
    const row = await rowOf(m)
    expect(row).toMatchObject({ revoked: 'leaks a token' })
    expect(row?.replacement).toBeUndefined()
    expect(row?.update).toBeUndefined()
  })

  // Review Focus 3
  it('an install from another catalog is warned, not turned off; a record from before part 1 counts as from it', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    await configure()
    await manager.catalog({ refresh: true })
    await installFromCatalog('0.1.0')
    registry = path.join(dir, 'registry-b')
    await fs.mkdir(registry, { recursive: true })
    await publish(2, [versionEntry('0.1.0', p)], REVOKED)
    await configure()
    const { m, audits } = withAudit()
    await m.catalog({ refresh: true })
    expect((await recordOf())?.enabled).toBe(true)
    const row = await rowOf(m)
    expect(row).toMatchObject({ enabled: true, catalogRevoked: 'leaks a token' })
    expect(row?.revoked).toBeUndefined()
    expect(audits.some((a) => a.event === 'disabled')).toBe(false)
    // The same install as a record from before PE-D part 1 names no index or publisher: it counts as from this catalog
    const records = await readRegistry(pluginsRoot(profile))
    await writeRegistry(
      pluginsRoot(profile),
      records.map((r) => (r.id === ID && r.source.kind === 'catalog' ? { ...r, source: (({ index: _i, publisher: _p, ...rest }) => rest)(r.source) } : r))
    )
    await m.catalog({ refresh: true })
    expect((await recordOf())?.enabled).toBe(false)
    expect(audits).toContainEqual(expect.objectContaining(turnedOff))
  })

  // PE-J design §2: the deprecation an installed plugin's row and its catalog row carry
  it('the catalog row and the plugin row carry the entry’s deprecation', async () => {
    const p1 = await pack('0.1.0')
    const entry = (id: string, name: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ id, publisher: 'example', name, category: 'development', trustLevel: 'restricted-ui', versions: [versionEntry('0.1.0', p1)], ...over })
    await publish(1, [], { plugins: [entry(ID, 'Hello Panel', { deprecated: { reason: 'No longer maintained', replacement: 'astera-next-panel' } }), entry('astera-next-panel', 'Next Panel')] })
    await configure()
    await manager.catalog({ refresh: true })
    await installFromCatalog('0.1.0')
    expect(await rowOf(manager)).toMatchObject({ deprecated: { reason: 'No longer maintained', replacement: 'astera-next-panel', replacementName: 'Next Panel' } })
    const listed = (body(await manager.catalog({})).plugins as Record<string, unknown>[]).find((p) => p.id === ID)
    expect(listed?.deprecated).toEqual({ reason: 'No longer maintained', replacement: 'astera-next-panel' })
    // PE-J final review I2: what an install is approved from names it too
    expect(body(await manager.catalogInspect({ id: ID })).catalog).toMatchObject({ deprecated: { reason: 'No longer maintained', replacement: 'astera-next-panel', replacementName: 'Next Panel' } })
  })

  it('a row says update available, and install X instead when revoked, never an older version', async () => {
    const p1 = await pack('0.1.0')
    const p2 = await pack('0.2.0')
    await publish(1, [versionEntry('0.1.0', p1)])
    await configure()
    await manager.catalog({ refresh: true })
    await installFromCatalog('0.1.0')
    await publish(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)])
    await manager.catalog({ refresh: true })
    expect(await rowOf(manager)).toMatchObject({ update: { version: '0.2.0' } })
    await publish(3, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)], REVOKED)
    await manager.catalog({ refresh: true })
    const revoked = await rowOf(manager)
    expect(revoked).toMatchObject({ revoked: 'leaks a token', replacement: { version: '0.2.0' } })
    expect(revoked?.update).toBeUndefined()
    await installFromCatalog('0.2.0')
    await publish(4, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)], { revoked: [{ id: ID, version: '0.2.0', reason: 'broken' }] })
    await manager.catalog({ refresh: true })
    const newest = await rowOf(manager)
    expect(newest).toMatchObject({ revoked: 'broken' })
    expect(newest?.replacement).toBeUndefined()
  })

  // PE-D part 2a: the Host's own check, at start and on each tick, and its switch
  describe('the catalog watch', () => {
    const watching = (o: { fetch?: typeof fetch } = {}) => {
      const ticks: (() => void)[] = []
      const logs: string[] = []
      const audits: Audited[] = []
      const m = createPluginManager({
        profileDir: profile,
        hostVersion: '1.5.5',
        now: () => clock,
        officialCatalog: OFFICIAL(),
        audit: { record: (e) => void audits.push(e) },
        log: (l) => void logs.push(l),
        watchCatalog: { timer: (tick) => (ticks.push(tick), () => {}) },
        ...(o.fetch ? { fetch: o.fetch } : {})
      })
      return { m, tick: () => ticks.forEach((t) => t()), ticks, logs, audits }
    }
    /** One plugin installed from the local registry, its index at sequence 1. */
    const installed = async (): Promise<Pkg> => {
      const p = await pack('0.1.0')
      await publish(1, [versionEntry('0.1.0', p)])
      await configure()
      await manager.catalog({ refresh: true })
      await installFromCatalog('0.1.0')
      return p
    }

    it('checks at start and on each tick, and turns off a version revoked meanwhile', async () => {
      const p = await installed()
      const { m, tick, ticks, audits } = watching()
      await m.startAll()
      expect(ticks).toHaveLength(1)
      await publish(2, [versionEntry('0.1.0', p)], REVOKED)
      tick()
      await eventually(async () => expect((await recordOf())?.enabled).toBe(false))
      expect(audits).toContainEqual(expect.objectContaining(turnedOff))
    })

    it('contacts nobody with no plugin installed', async () => {
      let fetched = 0
      const counting = (async () => {
        fetched++
        return new Response('no', { status: 404 })
      }) as unknown as typeof fetch
      const { m, tick } = watching({ fetch: counting })
      expect((await m.catalogConfigure({ url: 'https://catalog.invalid/index.json', keys: [{ id: 'main', publicKey: key.publicKey }] })).status).toBe(200)
      await m.startAll()
      tick()
      tick()
      await new Promise((r) => setTimeout(r, 50))
      expect(fetched).toBe(0)
    })

    it('does nothing when the check is off, and checks at once when it is turned on', async () => {
      const p = await installed()
      const { m, tick } = watching()
      expect(body(await m.catalogConfigure({ autoCheck: false }))).toEqual({ configured: true, autoCheck: false, changed: true })
      await m.startAll()
      await publish(2, [versionEntry('0.1.0', p)], REVOKED)
      tick()
      await new Promise((r) => setTimeout(r, 100))
      expect((await recordOf())?.enabled).toBe(true)
      expect(body(await m.catalogConfigure({ autoCheck: true }))).toEqual({ configured: true, autoCheck: true, changed: true })
      await eventually(async () => expect((await recordOf())?.enabled).toBe(false))
    })

    // Review Focus 1
    // Found by PE-J's CI (Windows, "it waits on a new or wider origin seen only in the package"): a tick during the
    // start's check ran a second check beside it, whose read of the registry could fail while the first wrote it, and
    // then it checked nothing at all. One check at a time; a tick during one checks again after it
    it('runs one check at a time, and checks again after it when a tick came meanwhile', async () => {
      await installed()
      const index = await fs.readFile(path.join(registry, 'index.json'))
      const sig = await fs.readFile(path.join(registry, 'index.json.sig'))
      let calls = 0
      let inFlight = 0
      let most = 0
      let release: () => void = () => {}
      const held = new Promise<void>((r) => (release = r))
      const fetch = (async (url: string | URL) => {
        calls++
        inFlight++
        most = Math.max(most, inFlight)
        try {
          if (calls === 1) await held
          return new Response(String(url).endsWith('.sig') ? sig : index)
        } finally {
          inFlight--
        }
      }) as unknown as typeof globalThis.fetch
      const { m, tick } = watching({ fetch })
      expect((await m.catalogConfigure({ url: 'https://catalog.example/index.json', keys: [{ id: 'main', publicKey: key.publicKey }] })).status).toBe(200)
      await m.startAll()
      await eventually(() => expect(calls).toBe(1))
      tick()
      await new Promise((r) => setTimeout(r, 200))
      expect(most).toBe(1)
      release()
      // The start's check (index and signature), then the tick's, after it
      await eventually(() => expect(calls).toBe(4))
      expect(most).toBe(1)
    })

    it('a check that cannot read the catalog changes nothing, keeps the problem and logs one line', async () => {
      await installed()
      const { m, tick, logs } = watching()
      await m.startAll()
      // The start's own check reads the catalog as it is, and finishes first
      await new Promise((r) => setTimeout(r, 100))
      logs.length = 0
      await fs.rm(path.join(registry, 'index.json'))
      tick()
      await eventually(() => expect(logs.filter((l) => l.startsWith('plugins: the catalog could not be checked'))).toHaveLength(1))
      expect((await recordOf())?.enabled).toBe(true)
      expect(body(await m.catalog({}))).toMatchObject({ problem: 'the index is not a file' })
    })

    // Final review I1: a check's problem belongs to that catalog and lasts only until it is read again
    it('a failed check’s problem goes when the person refreshes, and is not shown for another catalog', async () => {
      await installed()
      const { m, tick, logs } = watching()
      await m.startAll()
      await new Promise((r) => setTimeout(r, 100))
      const index = await fs.readFile(path.join(registry, 'index.json'))
      await fs.rm(path.join(registry, 'index.json'))
      tick()
      await eventually(() => expect(logs.some((l) => l.startsWith('plugins: the catalog could not be checked'))).toBe(true))
      expect(body(await m.catalog({})).problem).toBe('the index is not a file')
      await fs.writeFile(path.join(registry, 'index.json'), index)
      expect(body(await m.catalog({ refresh: true })).problem).toBeUndefined()
      expect(body(await m.catalog({})).problem).toBeUndefined()
      await fs.rm(path.join(registry, 'index.json'))
      tick()
      await eventually(() => expect(logs.filter((l) => l.startsWith('plugins: the catalog could not be checked'))).toHaveLength(2))
      await m.catalogConfigure({ clear: true })
      expect(body(await m.catalog({})).problem).toBeUndefined()
    })

    // Final review minor 5: the turn-off is recorded at the moment it was decided, before the stop it causes
    it('records the turn-off with the time it was decided', async () => {
      const p = await installed()
      const { m, tick, audits } = watching()
      await m.startAll()
      await publish(2, [versionEntry('0.1.0', p)], REVOKED)
      clock = 5_000
      tick()
      await eventually(() => expect(audits).toContainEqual(expect.objectContaining({ ...turnedOff, at: 5_000 })))
    })

    // Final review minor 6
    it('logs a check whose turn-off could not be applied', async () => {
      const p = await installed()
      const logs: string[] = []
      const ticks: (() => void)[] = []
      const m = createPluginManager({
        profileDir: profile,
        hostVersion: '1.5.5',
        now: () => clock,
        officialCatalog: OFFICIAL(),
        log: (l) => void logs.push(l),
        runtime: {
          start: () => {},
          restart: () => {},
          stop: async () => {
            throw new Error('the runtime would not stop it')
          },
          status: () => undefined,
          forget: async () => {}
        },
        watchCatalog: { timer: (tick) => (ticks.push(tick), () => {}) }
      })
      await m.startAll()
      await publish(2, [versionEntry('0.1.0', p)], REVOKED)
      ticks.forEach((t) => t())
      await eventually(() => expect(logs.some((l) => l.startsWith('plugins: the catalog check could not be applied') && l.includes('the runtime would not stop it'))).toBe(true))
    })

    // Final review minor 9: a plugin the catalog turned off has its panels' requests in flight ended, as a disable does
    it('tells the Host which plugin it turned off', async () => {
      const p = await installed()
      const off: string[] = []
      const ticks: (() => void)[] = []
      const m = createPluginManager({
        profileDir: profile,
        hostVersion: '1.5.5',
        now: () => clock,
        officialCatalog: OFFICIAL(),
        onTurnedOff: (id) => void off.push(id),
        watchCatalog: { timer: (tick) => (ticks.push(tick), () => {}) }
      })
      await m.startAll()
      await publish(2, [versionEntry('0.1.0', p)], REVOKED)
      ticks.forEach((t) => t())
      await eventually(() => expect(off).toEqual([ID]))
    })

    it('the catalog answer says whether the check is on', async () => {
      const { m } = watching()
      expect(body(await m.catalog({})).autoCheck).toBe(true)
      await m.catalogConfigure({ autoCheck: false })
      expect(body(await m.catalog({})).autoCheck).toBe(false)
      expect((await m.catalogConfigure({ autoCheck: 'yes' })).status).toBe(400)
      expect((await m.catalogConfigure({ autoCheck: true, url: 'https://x.invalid/index.json' })).status).toBe(400)
    })
  })

  // Final review I2, the person's decision: installing the version offered instead turns the plugin on when it was the
  // catalog that turned it off; one the person turned off stays off
  describe('installing the version offered instead', () => {
    const withRealAudit = () => {
      const audit = createPluginAudit({ file: path.join(pluginsRoot(profile), AUDIT_FILE), now: () => clock })
      const m = createPluginManager({ profileDir: profile, hostVersion: '1.5.5', now: () => clock, officialCatalog: OFFICIAL(), audit })
      return { m, audit }
    }
    const installOn = async (m: PluginManager, version: string): Promise<void> => {
      const shown = body(await m.catalogInspect({ id: ID, version }))
      const expected = { name: shown.id, version: shown.version, sha256: (shown.catalog as Record<string, unknown>).sha256, trust: shown.trust }
      expect((await m.catalogInstall({ id: ID, version, grant: PERMS, expect: expected })).status).toBe(200)
    }

    it('turns the new version on when the catalog turned the old one off', async () => {
      const { m } = withRealAudit()
      const p1 = await pack('0.1.0')
      const p2 = await pack('0.2.0')
      await publish(1, [versionEntry('0.1.0', p1)])
      expect((await m.catalogConfigure({ url: path.join(registry, 'index.json'), keys: [{ id: 'main', publicKey: key.publicKey }] })).status).toBe(200)
      await m.catalog({ refresh: true })
      await installOn(m, '0.1.0')
      await publish(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)], REVOKED)
      await m.catalog({ refresh: true })
      expect((await recordOf())?.enabled).toBe(false)
      await installOn(m, '0.2.0')
      expect(await recordOf()).toMatchObject({ version: '0.2.0', enabled: true })
    })

    it('keeps the new version off when the person had turned the old one off', async () => {
      const { m, audit } = withRealAudit()
      const p1 = await pack('0.1.0')
      const p2 = await pack('0.2.0')
      await publish(1, [versionEntry('0.1.0', p1)])
      expect((await m.catalogConfigure({ url: path.join(registry, 'index.json'), keys: [{ id: 'main', publicKey: key.publicKey }] })).status).toBe(200)
      await m.catalog({ refresh: true })
      await installOn(m, '0.1.0')
      expect((await pluginsCommand({ manager: m, cmd: 'plugins-disable', args: { id: ID }, role: 'cli', marks: { effects: 0 }, audit })).status).toBe(200)
      await publish(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)], REVOKED)
      await m.catalog({ refresh: true })
      await installOn(m, '0.2.0')
      expect(await recordOf()).toMatchObject({ version: '0.2.0', enabled: false })
    })
  })

  it('a folder install of a version the catalog revokes gets the warning and keeps running', async () => {
    const p = await pack('0.1.0')
    expect((await manager.install({ path: path.join(dir, 'src-0.1.0'), grant: PERMS })).status).toBe(200)
    await publish(1, [versionEntry('0.1.0', p)], REVOKED)
    await configure()
    const read = body(await manager.catalog({ refresh: true }))
    expect((await recordOf())?.enabled).toBe(true)
    expect(await rowOf(manager)).toMatchObject({ enabled: true, catalogRevoked: 'leaks a token' })
    // Final review minor 15: the catalog screen says the same softer thing for an install from elsewhere
    const entry = (read.plugins as Record<string, unknown>[])[0]
    expect(entry.installedRevoked).toBeUndefined()
    expect(entry.installedCatalogRevoked).toBe('leaks a token')
  })
})

// PE-D part 2b: what an update from the catalog changes, and the versions an install can go back to
describe('what an update changes', () => {
  const ID = 'astera-hello-panel'
  const PERMS = ['commands.register', 'panels.register', 'workspace.read']
  const WIDER = [...PERMS, 'network.request']
  const installAt = async (version: string, grant: string[]): Promise<void> => {
    expect((await manager.catalogInstall({ id: ID, version, grant, expect: await expectOf(version) })).status).toBe(200)
  }
  const changeOf = async (a: { version?: string; older?: boolean }): Promise<Record<string, unknown>> => {
    const r = await manager.catalogInspect({ id: ID, ...a })
    expect(r.status).toBe(200)
    return (body(r).installed as Record<string, unknown>).change as Record<string, unknown>
  }

  it('an update’s inspect names the new permission and carries the old grant', async () => {
    const p1 = await pack('0.1.0')
    const p2 = await pack('0.2.0', WIDER)
    await publish(1, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2, WIDER)])
    await configure()
    await manager.catalog({ refresh: true })
    await installAt('0.1.0', ['commands.register', 'panels.register'])
    const change = await changeOf({ version: '0.2.0' })
    expect(change).toEqual({ newPermissions: ['network.request'], removedPermissions: [], newOrigins: [], removedOrigins: [], carried: ['commands.register', 'panels.register'] })
  })

  it('going back says so, with the backup from that version', async () => {
    const p1 = await pack('0.1.0')
    const p2 = await pack('0.2.0')
    await publish(1, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)])
    await configure()
    await manager.catalog({ refresh: true })
    await installAt('0.1.0', PERMS)
    await installAt('0.2.0', PERMS)
    await fs.rm(backupsDir(profile, ID), { recursive: true, force: true })
    const none = await changeOf({ version: '0.1.0' })
    expect(none.downgrade).toBe(true)
    expect(none.backup).toBeUndefined()
    const b = await takeBackup(profile, ID, ID, '0.1.0', 4_000)
    await takeBackup(profile, ID, ID, '0.2.0', 5_000)
    expect((await changeOf({ version: '0.1.0' })).backup).toEqual({ version: '0.1.0', at: b.at })
  })

  it('the catalog lists older versions and new permissions by what was asked for', async () => {
    const p1 = await pack('0.1.0')
    const p2 = await pack('0.2.0')
    const p3 = await pack('0.3.0', WIDER)
    await publish(1, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2), versionEntry('0.3.0', p3, WIDER)])
    await configure()
    await manager.catalog({ refresh: true })
    await installAt('0.2.0', ['commands.register', 'panels.register'])
    const entry = (body(await manager.catalog({})).plugins as Record<string, unknown>[])[0]
    expect(entry.older).toEqual(['0.1.0'])
    expect(entry.newPermissions).toEqual(['network.request'])
  })

  it('older: true picks the newest older version, and refuses one not older', async () => {
    const ps = [await pack('0.1.0'), await pack('0.2.0'), await pack('0.3.0')]
    await publish(1, ps.map((p, i) => versionEntry(`0.${i + 1}.0`, p)))
    await configure()
    await manager.catalog({ refresh: true })
    await installAt('0.3.0', PERMS)
    expect(body(await manager.catalogInspect({ id: ID, older: true })).version).toBe('0.2.0')
    expect(body(await manager.catalogInspect({ id: ID, older: true, version: '0.1.0' })).version).toBe('0.1.0')
    const same = await manager.catalogInspect({ id: ID, older: true, version: '0.3.0' })
    expect(same.status).toBe(400)
    expect(body(same).error).toBe('0.3.0 is not older than the installed 0.3.0')
  })

  it('older: true refuses an install from elsewhere, and says when none is older', async () => {
    const p1 = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p1)])
    await configure()
    await manager.catalog({ refresh: true })
    await installAt('0.1.0', PERMS)
    const none = await manager.catalogInspect({ id: ID, older: true })
    expect(none.status).toBe(404)
    expect(body(none).error).toBe(`the catalog has no older version of ${ID} this Astera runs that is not revoked`)
    expect((await manager.remove(ID)).status).toBe(200)
    const folder = path.join(examples, 'hello-panel')
    expect((await manager.install({ path: folder, grant: PERMS })).status).toBe(200)
    const elsewhere = await manager.catalogInspect({ id: ID, older: true })
    expect(elsewhere.status).toBe(409)
    expect(body(elsewhere).error).toContain(`${ID} came from the folder ${folder}, not the catalog that is set`)
    const notInstalled = await manager.catalogInspect({ id: 'astera-nothing', older: true })
    expect(notInstalled.status).toBe(404)
  })
})

// PE-D part 2b (the person's decisions 1 and 4): a plugin from the catalog that is set updates by itself after the Host's
// check when the update asks for nothing new, and says why it waits otherwise
describe('auto-update', () => {
  const ID = 'astera-hello-panel'
  const PERMS = ['commands.register', 'panels.register', 'workspace.read']
  const WIDER = [...PERMS, 'network.request']
  type Audited = { plugin: string; event: string; by?: string; version?: string; detail?: string }
  const recordOf = async () => (await readRegistry(pluginsRoot(profile))).find((r) => r.id === ID)
  const rowOf = async (m: PluginManager) => (body(await m.list()).plugins as Record<string, unknown>[]).find((p) => p.id === ID)
  /** The sample at `version`: asking `permissions`, with `astera` fields over its own, a host entry with `host`. */
  async function packAs(version: string, o: { permissions?: string[]; astera?: Record<string, unknown>; name?: string; host?: boolean; top?: Record<string, unknown> } = {}): Promise<Pkg> {
    const copy = path.join(dir, `auto-${version}-${Math.random().toString(16).slice(2)}`)
    await copyPluginFolder(path.join(examples, 'hello-panel'), copy)
    const pj = JSON.parse(await fs.readFile(path.join(copy, 'package.json'), 'utf8'))
    pj.version = version
    if (o.name !== undefined) pj.name = o.name
    pj.astera.permissions = o.permissions ?? PERMS
    Object.assign(pj.astera, o.astera ?? {}, o.host ? { entry: 'host.mjs' } : {})
    Object.assign(pj, o.top ?? {})
    await fs.writeFile(path.join(copy, 'package.json'), JSON.stringify(pj))
    if (o.host) await fs.writeFile(path.join(copy, 'host.mjs'), 'export default {}')
    const { tgz } = await packFolder(copy)
    const file = `artifacts/auto-${version}-${createHash('sha256').update(tgz).digest('hex').slice(0, 8)}.tgz`
    await fs.mkdir(path.join(registry, 'artifacts'), { recursive: true })
    await fs.writeFile(path.join(registry, file), tgz)
    return { file, sha256: createHash('sha256').update(tgz).digest('hex'), sizeBytes: tgz.length }
  }
  async function publishAs(
    sequence: number,
    versions: Record<string, unknown>[],
    o: { trust?: string; revoked?: unknown[]; publisher?: string; more?: Record<string, unknown>[] } = {}
  ): Promise<void> {
    const text = JSON.stringify({
      schemaVersion: 1,
      sequence,
      expires: '2099-01-01T00:00:00Z',
      plugins: [{ id: ID, publisher: o.publisher ?? 'example', name: 'Hello Panel', category: 'development', trustLevel: o.trust ?? 'restricted-ui', versions }, ...(o.more ?? [])],
      ...(o.revoked ? { revoked: o.revoked } : {})
    })
    await fs.writeFile(path.join(registry, 'index.json'), text)
    await fs.writeFile(path.join(registry, 'index.json.sig'), signIndex(Buffer.from(text), 'main', key.privateKeyPem))
  }
  /** What the manager `watching` made last logged: a check that did nothing says why there (checked). */
  let watchLogs: string[] = []
  const watching = (
    o: { copy?: (src: string, dest: string) => Promise<void>; audit?: Parameters<typeof createPluginManager>[0]['audit']; hostVersion?: string; agentsInUse?: Parameters<typeof createPluginManager>[0]['agentsInUse'] } = {}
  ) => {
    const ticks: (() => void)[] = []
    const logs: string[] = []
    watchLogs = logs
    const audits: Audited[] = []
    const m = createPluginManager({
      profileDir: profile,
      hostVersion: o.hostVersion ?? '1.5.5',
      now: () => clock,
      officialCatalog: OFFICIAL(),
      audit: o.audit ?? { record: (e) => void audits.push(e) },
      log: (l) => void logs.push(l),
      watchCatalog: { timer: (tick) => (ticks.push(tick), () => {}) },
      ...(o.copy ? { copy: o.copy } : {}),
      ...(o.agentsInUse ? { agentsInUse: o.agentsInUse } : {})
    })
    return { m, tick: () => ticks.forEach((t) => t()), logs, audits }
  }
  /** `version` installed from the catalog that is set (published already), auto-update on. */
  const installedAt = async (version: string, grant = PERMS): Promise<void> => {
    await configure()
    await manager.catalog({ refresh: true })
    expect((await manager.catalogInstall({ id: ID, version, grant, expect: await expectOf(version) })).status).toBe(200)
    expect(body(await manager.autoUpdate({ id: ID, on: true }))).toMatchObject({ autoUpdate: true, changed: true })
  }
  /** Waits until the manager's catalog has read index `sequence`, and a moment for what the check does after. One that
   *  never gets there fails with what the manager logged, so a check that did nothing names why. */
  const checked = async (m: PluginManager, sequence: number): Promise<void> => {
    try {
      await eventually(async () => expect(body(await m.catalog({})).sequence).toBe(sequence))
    } catch (e) {
      throw new Error(`${e instanceof Error ? e.message : String(e)}; the manager logged: ${watchLogs.join(' | ') || 'nothing'}`)
    }
    await new Promise((r) => setTimeout(r, 150))
  }

  it('turning it on is for installs from the catalog that is set', async () => {
    await publishAs(1, [versionEntry('0.1.0', await packAs('0.1.0'))])
    await installedAt('0.1.0')
    expect((await rowOf(manager))?.autoUpdate).toBe(true)
    expect(body(await manager.autoUpdate({ id: ID, on: true })).changed).toBe(false)
    const odd = await manager.autoUpdate({ id: ID, on: 'yes' })
    expect(odd.status).toBe(400)
    expect(body(odd).error).toBe('plugins-auto-update needs on: true or false')
    expect((await manager.remove(ID)).status).toBe(200)
    expect((await manager.install({ path: path.join(examples, 'hello-panel'), grant: PERMS })).status).toBe(200)
    const folder = await manager.autoUpdate({ id: ID, on: true })
    expect(folder.status).toBe(409)
    expect(body(folder).error).toBe(`${ID} was not installed from the catalog that is set, so it cannot update by itself`)
    expect((await rowOf(manager))?.autoUpdate).toBeUndefined()
  })

  it('a check installs a newer version that asks for nothing new', async () => {
    const p1 = await packAs('0.1.0')
    await publishAs(1, [versionEntry('0.1.0', p1)])
    await installedAt('0.1.0', ['commands.register', 'panels.register'])
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', await packAs('0.2.0'))])
    const { m, audits } = watching()
    await m.startAll()
    await eventually(async () => expect((await recordOf())?.version).toBe('0.2.0'))
    const rec = await recordOf()
    expect(rec).toMatchObject({ autoUpdate: true, autoUpdated: { from: '0.1.0', to: '0.2.0', at: clock }, granted: ['commands.register', 'panels.register'] })
    // The audit line follows the install's answer, so it may land after the record does (CI macOS saw it later)
    await eventually(() => expect(audits).toContainEqual(expect.objectContaining({ plugin: ID, event: 'updated', by: 'auto-update', version: '0.2.0' })))
    expect((await listBackups(profile, ID)).map((b) => b.from)).toEqual(['0.1.0'])
    expect((await rowOf(m))?.autoUpdated).toMatchObject({ from: '0.1.0', to: '0.2.0' })
  })

  it('it waits on a new permission, judged from the index without downloading', async () => {
    const p1 = await packAs('0.1.0')
    await publishAs(1, [versionEntry('0.1.0', p1)])
    await installedAt('0.1.0')
    const p2 = await packAs('0.2.0', { permissions: WIDER })
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2, WIDER)])
    const { m } = watching()
    await m.startAll()
    await eventually(async () => expect((await rowOf(m))?.autoUpdateWaits).toMatchObject({ version: '0.2.0', why: 'changes', detail: 'new permission network.request' }))
    expect((await recordOf())?.version).toBe('0.1.0')
    const downloads = await fs.readdir(path.join(pluginsRoot(profile), CATALOG_DOWNLOADS)).catch(() => [] as string[])
    expect(downloads.some((n) => n.includes(p2.sha256))).toBe(false)
  })

  it('it waits on a new or wider origin seen only in the package', async () => {
    const a = (access: string) => ({ origin: 'https://a.example', access })
    const p1 = await packAs('0.1.0', { permissions: WIDER, astera: { network: { origins: [a('read')] } } })
    await publishAs(1, [versionEntry('0.1.0', p1, WIDER)])
    await installedAt('0.1.0', [...WIDER, 'origin:https://a.example'])
    const p2 = await packAs('0.2.0', { permissions: WIDER, astera: { network: { origins: [a('read'), { origin: 'https://b.example', access: 'read' }] } } })
    await publishAs(2, [versionEntry('0.1.0', p1, WIDER), versionEntry('0.2.0', p2, WIDER)])
    const { m, tick } = watching()
    await m.startAll()
    await eventually(async () => expect((await rowOf(m))?.autoUpdateWaits).toMatchObject({ version: '0.2.0', why: 'changes', detail: 'new origin https://b.example (read)' }))
    const p3 = await packAs('0.3.0', { permissions: WIDER, astera: { network: { origins: [a('send')] } } })
    await publishAs(3, [versionEntry('0.1.0', p1, WIDER), versionEntry('0.2.0', p2, WIDER), versionEntry('0.3.0', p3, WIDER)])
    tick()
    await eventually(async () => expect((await rowOf(m))?.autoUpdateWaits).toMatchObject({ version: '0.3.0', why: 'changes', detail: 'send access to https://a.example' }))
    expect((await recordOf())?.version).toBe('0.1.0')
  })

  // Provider plugin SDK design §6: what a declared agent runs is approved by a person, so a version that changes it waits
  it('it waits on an agent that runs something else, seen only in the package', async () => {
    const withAgent = async (version: string, args: string[]): Promise<Pkg> => {
      const pj = JSON.parse(await fs.readFile(path.join(examples, 'hello-panel', 'package.json'), 'utf8'))
      const agent = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args } }
      return packAs(version, { permissions: [...PERMS, 'agents.register'], astera: { contributes: { ...pj.astera.contributes, agents: [agent] } }, top: { engines: { astera: '>=1.5.12' } } })
    }
    const asks = [...PERMS, 'agents.register']
    // Declared agents need Astera 1.5.12
    manager = createPluginManager({ profileDir: profile, hostVersion: '1.5.12', now: () => clock, officialCatalog: OFFICIAL() })
    const p1 = await withAgent('0.1.0', ['acp'])
    await publishAs(1, [versionEntry('0.1.0', p1, asks)], { trust: 'trusted' })
    await installedAt('0.1.0', asks)
    const p2 = await withAgent('0.2.0', ['acp', '--x'])
    await publishAs(2, [versionEntry('0.1.0', p1, asks), versionEntry('0.2.0', p2, asks)], { trust: 'trusted' })
    const { m } = watching({ hostVersion: '1.5.12' })
    await m.startAll()
    await eventually(async () =>
      expect((await rowOf(m))?.autoUpdateWaits).toMatchObject({
        version: '0.2.0',
        why: 'changes',
        detail: 'agent mock runs acp: mock-agent acp --x (was acp: mock-agent acp)',
        items: { agents: { added: [], removed: [], changed: [{ id: 'mock', before: ['acp: mock-agent acp'], after: ['acp: mock-agent acp --x'] }] } }
      })
    )
    expect((await recordOf())?.version).toBe('0.1.0')
  })

  // Provider plugin SDK §8: an update waits while a session of the plugin's agents runs, and is tried again later
  it('it waits while the plugin\u2019s agents are in use, naming what uses them', async () => {
    const p1 = await packAs('0.1.0')
    await publishAs(1, [versionEntry('0.1.0', p1)])
    await installedAt('0.1.0')
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', await packAs('0.2.0'))])
    let use = { sessions: [{ id: 'chat_1', title: 'Mock chat', kind: 'chat' as const, agent: '@acme/mock:mock' }], busy: ['Fix the login'] }
    const { m, tick } = watching({ agentsInUse: async () => use })
    await m.startAll()
    await eventually(async () => expect((await rowOf(m))?.autoUpdateWaits).toEqual({ version: '0.2.0', why: 'in-use', detail: 'Mock chat, Fix the login' }))
    expect((await recordOf())?.version).toBe('0.1.0')
    use = { sessions: [], busy: [] }
    tick()
    await eventually(async () => expect((await recordOf())?.version).toBe('0.2.0'))
  })

  it('it waits on a required setting with no default', async () => {
    const p1 = await packAs('0.1.0', { host: true })
    await publishAs(1, [versionEntry('0.1.0', p1)], { trust: 'trusted' })
    await installedAt('0.1.0')
    // Its check passed (no runtime here to say so)
    const rs = await readRegistry(pluginsRoot(profile))
    await writeRegistry(pluginsRoot(profile), rs.map(({ activation: _a, ...r }) => r))
    const schema = { type: 'object', properties: { token: { type: 'string' } }, required: ['token'] }
    const p2 = await packAs('0.2.0', { host: true, astera: { settingsSchema: schema } })
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)], { trust: 'trusted' })
    const { m } = watching()
    await m.startAll()
    await eventually(async () => expect((await rowOf(m))?.autoUpdateWaits).toEqual({ version: '0.2.0', why: 'settings', detail: 'token' }))
    expect((await recordOf())?.version).toBe('0.1.0')
  })

  it('it waits while the check is off, and skips a plugin the person turned off', async () => {
    const p1 = await packAs('0.1.0')
    await publishAs(1, [versionEntry('0.1.0', p1)])
    await installedAt('0.1.0')
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', await packAs('0.2.0'))])
    const { m, tick } = watching()
    expect((await m.catalogConfigure({ autoCheck: false })).status).toBe(200)
    await m.startAll()
    await m.catalog({ refresh: true })
    expect((await rowOf(m))?.autoUpdateWaits).toEqual({ version: '0.2.0', why: 'check-off' })
    expect((await recordOf())?.version).toBe('0.1.0')
    expect((await m.setEnabled(ID, false)).status).toBe(200)
    // Index 3 before the check goes back on: turning it on checks at once, and a tick during that check reads what it
    // read, so index 3 published after it started could go unread
    await publishAs(3, [versionEntry('0.1.0', p1), versionEntry('0.2.0', await packAs('0.2.0'))])
    expect((await m.catalogConfigure({ autoCheck: true })).status).toBe(200)
    tick()
    await checked(m, 3)
    expect((await recordOf())?.version).toBe('0.1.0')
  })

  it('it updates, and turns on, a plugin the catalog turned off', async () => {
    const p1 = await packAs('0.1.0')
    await publishAs(1, [versionEntry('0.1.0', p1)])
    await installedAt('0.1.0')
    const audit = createPluginAudit({ file: path.join(pluginsRoot(profile), AUDIT_FILE), now: () => clock })
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', await packAs('0.2.0'))], { revoked: [{ id: ID, version: '0.1.0', reason: 'leaks a token' }] })
    const { m } = watching({ audit })
    await m.startAll()
    await eventually(async () => expect((await recordOf())?.version).toBe('0.2.0'))
    expect((await recordOf())?.enabled).toBe(true)
    await audit.drain()
  })

  it('it never retries the version a check rolled back from', async () => {
    const p1 = await packAs('0.1.0')
    const p2 = await packAs('0.2.0')
    await publishAs(1, [versionEntry('0.1.0', p1)])
    await installedAt('0.1.0')
    const rs = await readRegistry(pluginsRoot(profile))
    await writeRegistry(pluginsRoot(profile), rs.map((r) => ({ ...r, rolledBack: { from: '0.2.0', to: '0.1.0', reason: 'boom', at: 1 } })))
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)])
    const { m, tick } = watching()
    await m.startAll()
    await checked(m, 2)
    expect((await recordOf())?.version).toBe('0.1.0')
    expect((await rowOf(m))?.autoUpdateWaits).toEqual({ version: '0.2.0', why: 'rolled-back' })
    await publishAs(3, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2), versionEntry('0.3.0', await packAs('0.3.0'))])
    tick()
    await eventually(async () => expect((await recordOf())?.version).toBe('0.3.0'))
  })

  it('going back skips the version left until a newer one', async () => {
    const p1 = await packAs('0.1.0')
    const p2 = await packAs('0.2.0')
    await publishAs(1, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)])
    await installedAt('0.1.0')
    expect((await manager.catalogInstall({ id: ID, version: '0.2.0', grant: PERMS, expect: await expectOf('0.2.0') })).status).toBe(200)
    expect((await manager.catalogInstall({ id: ID, version: '0.1.0', grant: PERMS, expect: await expectOf('0.1.0') })).status).toBe(200)
    expect((await recordOf())?.autoUpdateSkip).toBe('0.2.0')
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)])
    const { m, tick } = watching()
    await m.startAll()
    await checked(m, 2)
    expect((await recordOf())?.version).toBe('0.1.0')
    const row = await rowOf(m)
    expect(row?.autoUpdateSkip).toBe('0.2.0')
    expect(row?.autoUpdateWaits).toBeUndefined()
    await publishAs(3, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2), versionEntry('0.3.0', await packAs('0.3.0'))])
    tick()
    await eventually(async () => expect((await recordOf())?.version).toBe('0.3.0'))
    expect((await recordOf())?.autoUpdateSkip).toBeUndefined()
  })

  it('a plugin busy with a person’s change is tried at the next check', async () => {
    const p1 = await packAs('0.1.0')
    await publishAs(1, [versionEntry('0.1.0', p1)])
    await installedAt('0.1.0')
    let release = (): void => {}
    let gate: Promise<void> | null = new Promise((r) => (release = r))
    const copy = async (src: string, dest: string): Promise<void> => {
      if (gate) {
        const g = gate
        gate = null
        await g
      }
      await copyPluginFolder(src, dest)
    }
    const { m, tick, logs } = watching({ copy })
    await m.startAll()
    await checked(m, 1)
    // A person's reinstall holds the plugin's lock while its copy waits
    const held = m.catalogInstall({ id: ID, version: '0.1.0', grant: PERMS, expect: await expectOf('0.1.0') })
    await new Promise((r) => setTimeout(r, 50))
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', await packAs('0.2.0'))])
    tick()
    await checked(m, 2)
    expect((await recordOf())?.version).toBe('0.1.0')
    expect((await rowOf(m))?.autoUpdateWaits).toBeUndefined()
    expect(logs.filter((l) => l.includes('could not update by itself'))).toEqual([])
    release()
    expect((await held).status).toBe(200)
    tick()
    await eventually(async () => expect((await recordOf())?.version).toBe('0.2.0'))
  })

  // Final review I1: what the check read before it got to a plugin is read again under its lock
  it('a plugin whose auto-update is turned off while another updates is not updated', async () => {
    const A = 'astera-a-panel'
    const entryA = (versions: Record<string, unknown>[]) => ({ id: A, publisher: 'example', name: 'A Panel', category: 'development', trustLevel: 'restricted-ui', versions })
    const a1 = await packAs('0.1.0', { name: A })
    const h1 = await packAs('0.1.0')
    await publishAs(1, [versionEntry('0.1.0', h1)], { more: [entryA([versionEntry('0.1.0', a1)])] })
    await installedAt('0.1.0')
    const shownA = body(await manager.catalogInspect({ id: A, version: '0.1.0' }))
    const expectA = { name: shownA.id, version: shownA.version, sha256: (shownA.catalog as Record<string, unknown>).sha256, trust: shownA.trust }
    expect((await manager.catalogInstall({ id: A, version: '0.1.0', grant: PERMS, expect: expectA })).status).toBe(200)
    expect((await manager.autoUpdate({ id: A, on: true })).status).toBe(200)
    const a2 = await packAs('0.2.0', { name: A })
    await publishAs(2, [versionEntry('0.1.0', h1), versionEntry('0.2.0', await packAs('0.2.0'))], { more: [entryA([versionEntry('0.1.0', a1), versionEntry('0.2.0', a2)])] })
    // A's update waits in its copy while the person turns Hello's auto-update off
    let release = (): void => {}
    const gate = new Promise<void>((r) => (release = r))
    let reached = false
    const copy = async (src: string, dest: string): Promise<void> => {
      if (!reached) {
        reached = true
        await gate
      }
      await copyPluginFolder(src, dest)
    }
    const { m } = watching({ copy })
    await m.startAll()
    await eventually(() => expect(reached).toBe(true))
    expect(body(await m.autoUpdate({ id: ID, on: false })).changed).toBe(true)
    release()
    await eventually(async () => expect((await readRegistry(pluginsRoot(profile))).find((r) => r.id === A)?.version).toBe('0.2.0'))
    await new Promise((r) => setTimeout(r, 300))
    expect((await recordOf())?.version).toBe('0.1.0')
  })

  // PE-E part 1: a person who cancels an auto-update is not given the same version again by itself
  it('a cancelled auto-update waits for a newer version', async () => {
    await publishAs(1, [versionEntry('0.1.0', await packAs('0.1.0'))])
    await installedAt('0.1.0')
    await publishAs(2, [versionEntry('0.1.0', await packAs('0.1.0')), versionEntry('0.2.0', await packAs('0.2.0'))])
    let release = (): void => {}
    const gate = new Promise<void>((r) => (release = r))
    let copies = 0
    const copy = async (src: string, dest: string): Promise<void> => {
      if (++copies === 1) await gate
      await copyPluginFolder(src, dest)
    }
    const { m, tick } = watching({ copy })
    await m.startAll()
    // The copy is entered, and held at the gate, before the cancel: the 'copying' stage starts while the downloaded
    // package is still being unpacked, and a cancel then stops it before any copy (seen once on a slow Windows runner)
    await eventually(() => expect(copies).toBe(1))
    expect((body(await m.progress()).changes as Record<string, unknown>[])[0]).toMatchObject({ id: ID, stage: 'copying' })
    expect(body(await m.cancel(ID))).toEqual({ id: ID, cancelled: true })
    release()
    await eventually(async () => expect((await recordOf())?.autoUpdateCancelled).toBe('0.2.0'))
    expect((await recordOf())?.version).toBe('0.1.0')
    expect((await rowOf(m))?.autoUpdateCancelled).toBe('0.2.0')
    // The next check does not try 0.2.0 again
    tick()
    await checked(m, 2)
    expect(copies).toBe(1)
    // A newer version is tried
    await publishAs(3, [versionEntry('0.1.0', await packAs('0.1.0')), versionEntry('0.2.0', await packAs('0.2.0')), versionEntry('0.3.0', await packAs('0.3.0'))])
    tick()
    await eventually(async () => expect((await recordOf())?.version).toBe('0.3.0'))
    expect((await recordOf())?.autoUpdateCancelled).toBeUndefined()
  })

  // Final review minor 7: the row kept saying 0.2.0 was skipped when 0.3.0 was about to install by itself
  it('the row says a cancelled version only while it is the one auto-update would install', async () => {
    await publishAs(1, [versionEntry('0.1.0', await packAs('0.1.0'))])
    await installedAt('0.1.0')
    await publishAs(2, [versionEntry('0.1.0', await packAs('0.1.0')), versionEntry('0.2.0', await packAs('0.2.0'))])
    await manager.catalog({ refresh: true })
    const root = pluginsRoot(profile)
    await writeRegistry(root, (await readRegistry(root)).map((r) => (r.id === ID ? { ...r, autoUpdateCancelled: '0.2.0' } : r)))
    expect((await rowOf(manager))?.autoUpdateCancelled).toBe('0.2.0')
    await publishAs(3, [versionEntry('0.1.0', await packAs('0.1.0')), versionEntry('0.2.0', await packAs('0.2.0')), versionEntry('0.3.0', await packAs('0.3.0'))])
    await manager.catalog({ refresh: true })
    expect((await rowOf(manager))?.autoUpdateCancelled).toBeUndefined()
  })

  it('turning auto-update off and on clears a cancelled version', async () => {
    await publishAs(1, [versionEntry('0.1.0', await packAs('0.1.0'))])
    await installedAt('0.1.0')
    await publishAs(2, [versionEntry('0.1.0', await packAs('0.1.0')), versionEntry('0.2.0', await packAs('0.2.0'))])
    await manager.catalog({ refresh: true })
    const root = pluginsRoot(profile)
    await writeRegistry(root, (await readRegistry(root)).map((r) => (r.id === ID ? { ...r, autoUpdateCancelled: '0.2.0' } : r)))
    expect((await rowOf(manager))?.autoUpdateCancelled).toBe('0.2.0')
    await manager.autoUpdate({ id: ID, on: false })
    await manager.autoUpdate({ id: ID, on: true })
    expect((await recordOf())?.autoUpdateCancelled).toBeUndefined()
  })

  // Final review M5: another publisher keeps the switch and says why nothing installs
  it('another publisher in the index makes auto-update wait, saying so', async () => {
    const p1 = await packAs('0.1.0')
    await publishAs(1, [versionEntry('0.1.0', p1)])
    await installedAt('0.1.0')
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', await packAs('0.2.0'))], { publisher: 'other' })
    const { m } = watching()
    await m.startAll()
    await checked(m, 2)
    const row = await rowOf(m)
    expect(row?.autoUpdate).toBe(true)
    expect(row?.autoUpdateWaits).toMatchObject({ version: '0.2.0', why: 'changes', detail: 'publisher example to other' })
    expect((await recordOf())?.version).toBe('0.1.0')
  })

  // Final review M6: an install from somewhere else ends auto-update; going back to the catalog does not resume it
  it('an install from another source drops auto-update', async () => {
    await publishAs(1, [versionEntry('0.1.0', await packAs('0.1.0'))])
    await installedAt('0.1.0')
    const before = await recordOf()
    const folder = path.join(examples, 'hello-panel')
    const r = await manager.install({ path: folder, grant: PERMS, expect: { name: ID, version: '0.1.0', replaces: sourceKey(before!.source) } })
    expect(r.status).toBe(200)
    expect((await recordOf())?.autoUpdate).toBeUndefined()
  })

  // Final review M7: with the check off the row says auto-update is waiting, an update offered or not
  it('the check being off is a wait even with no update offered', async () => {
    await publishAs(1, [versionEntry('0.1.0', await packAs('0.1.0'))])
    await installedAt('0.1.0')
    expect((await manager.catalogConfigure({ autoCheck: false })).status).toBe(200)
    expect((await rowOf(manager))?.autoUpdateWaits).toEqual({ why: 'check-off' })
  })

  // Final review M8: the wait names what is new as items the app words in the person's language
  it('a wait on changes carries what is new as items', async () => {
    const p1 = await packAs('0.1.0')
    await publishAs(1, [versionEntry('0.1.0', p1)])
    await installedAt('0.1.0')
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', await packAs('0.2.0', { permissions: WIDER }), WIDER)])
    const { m } = watching()
    await m.startAll()
    await eventually(async () => expect((await rowOf(m))?.autoUpdateWaits).toMatchObject({ version: '0.2.0', items: { permissions: ['network.request'], origins: [] } }))
  })

  it('a refused install waits until the Host restarts', async () => {
    const p1 = await packAs('0.1.0')
    await publishAs(1, [versionEntry('0.1.0', p1)])
    await installedAt('0.1.0')
    await publishAs(2, [versionEntry('0.1.0', p1), versionEntry('0.2.0', await packAs('0.2.0', { name: 'astera-other-panel' }))])
    const { m, tick, logs } = watching()
    await m.startAll()
    await eventually(async () => expect((await rowOf(m))?.autoUpdateWaits).toMatchObject({ version: '0.2.0', why: 'failed' }))
    tick()
    await new Promise((r) => setTimeout(r, 300))
    expect(logs.filter((l) => l.startsWith(`plugins: ${ID} could not update by itself to 0.2.0`))).toHaveLength(1)
    expect((await recordOf())?.version).toBe('0.1.0')
  })
})

// PE-E part 1: where a version runs decides what is offered, and the answer says who publishes and what is revoked
describe('the catalog and where a version runs', () => {
  type Row = Record<string, unknown>
  it('an exact version for another platform is refused by name', async () => {
    manager = createPluginManager({ profileDir: profile, hostVersion: '1.5.5', now: () => clock, officialCatalog: OFFICIAL(), platform: { os: 'win32', arch: 'x64' } })
    const p = await pack('1.1.0')
    await publish(1, [{ ...versionEntry('1.1.0', p), platforms: [{ os: 'linux', arch: 'x64' }] }])
    await configure()
    await manager.catalog({ refresh: true })
    const r = await manager.catalogInspect({ id: 'astera-hello-panel', version: '1.1.0' })
    expect(r.status).toBe(409)
    expect(body(r).error).toBe('astera-hello-panel 1.1.0 runs on linux/x64, not win32/x64')
    expect((body(await manager.catalog({})).plugins as Row[])[0].latest).toBeNull()
  })

  it('the catalog answer names the publisher and the revoked versions', async () => {
    const p1 = await pack('0.1.0')
    const p2 = await pack('0.2.0')
    await publish(1, [versionEntry('0.1.0', p1), versionEntry('0.2.0', p2)], {
      publishers: [{ id: 'example', name: 'Example Org', ids: ['astera-hello-panel'] }],
      revoked: [{ id: 'astera-hello-panel', version: '0.1.0', reason: 'leaks a token' }]
    })
    await configure()
    const entry = (body(await manager.catalog({ refresh: true })).plugins as Row[])[0]
    expect(entry).toMatchObject({ publisherName: 'Example Org', revokedVersions: { '0.1.0': 'leaks a token' } })
    expect(entry.unusable).toBeUndefined()
  })

  // Final review I2: under "all", an entry or version this Astera cannot use said no more than "no version runs here"
  it('the catalog answer says why each version cannot be used here', async () => {
    manager = createPluginManager({ profileDir: profile, hostVersion: '1.5.5', now: () => clock, officialCatalog: OFFICIAL(), platform: { os: 'win32', arch: 'x64' } })
    const p1 = await pack('0.1.0')
    await publish(1, [
      versionEntry('0.1.0', p1),
      { ...versionEntry('0.2.0', await pack('0.2.0')), asteraRange: '>=9.0.0' },
      { ...versionEntry('0.3.0', await pack('0.3.0')), platforms: [{ os: 'linux', arch: 'x64' }] },
      { ...versionEntry('0.4.0', await pack('0.4.0')), asteraRange: '>=9.0.0', platforms: [{ os: 'linux', arch: 'x64' }] }
    ])
    await configure()
    const entry = (body(await manager.catalog({ refresh: true })).plugins as Row[])[0]
    expect(entry.unusable).toEqual({ '0.2.0': 'astera', '0.3.0': 'platform', '0.4.0': 'astera' })
    expect((entry.latest as Row).version).toBe('0.1.0')
  })
})

// PE-E part 1 (spec §6.1): what an install and a catalog download are doing, and a cancel before the copy is placed
describe('progress and cancel', () => {
  type Row = Record<string, unknown>
  const ID = 'astera-hello-panel'
  const PERMS = ['commands.register', 'panels.register', 'workspace.read']

  it('a catalog inspect’s download shows its bytes and can be cancelled', async () => {
    const p = await pack('0.1.0')
    await publish(1, [versionEntry('0.1.0', p)])
    const fetchFake = (async (url: string) => {
      const rel = url.replace('https://example.invalid/', '')
      const bytes = await fs.readFile(path.join(registry, rel)).catch(() => null)
      if (!bytes) return new Response('no', { status: 404 })
      if (!rel.startsWith('artifacts/')) return new Response(new Uint8Array(bytes), { status: 200 })
      let pulls = 0
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            pulls++
            if (pulls === 1) return void c.enqueue(new Uint8Array(bytes.subarray(0, 100)))
            return new Promise<void>(() => {})
          }
        }),
        { status: 200 }
      )
    }) as unknown as typeof fetch
    manager = createPluginManager({ profileDir: profile, hostVersion: '1.5.5', now: () => clock, officialCatalog: OFFICIAL(), fetch: fetchFake })
    expect((await manager.catalogConfigure({ url: 'https://example.invalid/index.json', keys: [{ id: 'main', publicKey: key.publicKey }] })).status).toBe(200)
    await manager.catalog({ refresh: true })
    const inspecting = manager.catalogInspect({ id: ID, version: '0.1.0' })
    await eventually(async () =>
      expect((body(await manager.progress()).changes as Row[])[0]).toMatchObject({ id: ID, stage: 'downloading', bytes: 100, total: p.sizeBytes, cancellable: true })
    )
    expect(body(await manager.cancel(ID))).toEqual({ id: ID, cancelled: true })
    const r = await inspecting
    expect(r.status).toBe(409)
    expect(body(r)).toEqual({ error: `${ID}: cancelled`, cancelled: true })
    expect(body(await manager.progress()).changes).toEqual([])
    const none = await manager.cancel(ID)
    expect(none.status).toBe(404)
    expect(body(none).error).toBe(`nothing of ${ID} is being installed`)
  })

  it('a cancel after committing began is refused and the install finishes', async () => {
    let reached = (): void => {}
    const atMove = new Promise<void>((r) => (reached = r))
    let go = (): void => {}
    const final = path.join(pluginsRoot(profile), 'installed', ID)
    manager = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.5',
      now: () => clock,
      officialCatalog: OFFICIAL(),
      rename: async (from, to) => {
        if (to === final && path.basename(from).startsWith('.staging-')) {
          reached()
          await new Promise<void>((r) => (go = r))
        }
        await fs.rename(from, to)
      }
    })
    await publish(1, [versionEntry('0.1.0', await pack('0.1.0'))])
    await configure()
    await manager.catalog({ refresh: true })
    const installing = manager.catalogInstall({ id: ID, version: '0.1.0', grant: PERMS, expect: await expectOf('0.1.0') })
    await atMove
    expect((body(await manager.progress()).changes as Row[])[0]).toMatchObject({ id: ID, stage: 'committing', cancellable: false })
    const late = await manager.cancel(ID)
    expect(late.status).toBe(409)
    expect(body(late).error).toBe(`${ID} is being placed; it can no longer be cancelled`)
    // Final review I4: a reason the app words in the person's language
    expect(body(late).reason).toBe('committing')
    go()
    expect((await installing).status).toBe(200)
    expect((await readRegistry(pluginsRoot(profile))).map((r) => r.id)).toEqual([ID])
    expect(body(await manager.progress()).changes).toEqual([])
  })
})
