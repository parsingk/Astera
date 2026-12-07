// PE-E part 2 (spec §6.2): what a verified snapshot of the catalog holds for astera.run, built from the index the Host's
// own store verified, and the words the site shows for trust levels, permissions and categories.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { t } from '../core/i18n'
import type { Catalog, CatalogEntry, CatalogVersion } from '../core/plugins/catalog'
import { removeFixture } from '../core/testFixtures'
import { generateCatalogKey, signIndex } from '../host/plugins/catalogVerify'
import { pluginRegistryCommand } from './pluginRegistry'
import { buildSnapshot, imageSize, snapshotCounts, snapshotWords, type RegistrySnapshot } from './registrySnapshot'

const version = (v: string, o: Partial<CatalogVersion> = {}): CatalogVersion => ({
  version: v,
  asteraRange: '>=1.0.0',
  artifactUrl: `artifacts/${v}.tgz`,
  sha256: 'a'.repeat(64),
  sizeBytes: 10,
  permissions: ['panels.register'],
  ...o
})
const entry = (o: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id: 'astera-hello-panel',
  publisher: 'example',
  name: 'Hello Panel',
  category: 'development',
  trustLevel: 'restricted-ui',
  versions: [version('1.0.0')],
  ...o
})
const catalog = (o: Partial<Catalog> = {}): Catalog => ({ sequence: 7, expires: Date.UTC(2027, 0, 1), plugins: [entry()], revoked: [], unavailable: [], ...o })
const snap = (c: Catalog) => buildSnapshot({ catalog: c, source: 'https://o.invalid/index.json', official: true, indexSha256: 'b'.repeat(64), takenAt: Date.UTC(2026, 11, 4), screenshots: {} })

describe('buildSnapshot', () => {
  it('picks the newest version not revoked, whatever Astera and platform', () => {
    const c = catalog({
      plugins: [entry({ versions: [version('1.0.0'), version('1.1.0', { asteraRange: '>=99.0.0' }), version('1.2.0', { platforms: [{ os: 'linux', arch: 'x64' }] }), version('1.3.0')] })],
      revoked: [{ id: 'astera-hello-panel', version: '1.3.0', reason: 'leaks a token' }]
    })
    const p = snap(c).plugins[0]
    expect(p.latest?.version).toBe('1.2.0')
    expect(p.latest?.platforms).toEqual([{ os: 'linux', arch: 'x64' }])
    expect(p.versions.map((v) => v.version)).toEqual(['1.3.0', '1.2.0', '1.1.0', '1.0.0'])
    expect(p.versions[0].revoked).toBe('leaks a token')
    expect(p.versions[1].revoked).toBeUndefined()
  })

  it('a plugin with every version revoked has no latest', () => {
    const p = snap(catalog({ revoked: [{ id: 'astera-hello-panel', version: '*', reason: 'malware' }] })).plugins[0]
    expect(p.latest).toBeNull()
    expect(p.versions.every((v) => v.revoked === 'malware')).toBe(true)
  })

  it('the snapshot carries where the index came from and until when', () => {
    const c = catalog({ generatedAt: Date.UTC(2026, 11, 3), publishers: [{ id: 'example', name: 'Example Org', ids: ['astera-hello-panel'] }] })
    const s = snap(c)
    expect(s).toMatchObject({
      schemaVersion: 1,
      source: 'https://o.invalid/index.json',
      official: true,
      sequence: 7,
      generatedAt: '2026-12-03T00:00:00.000Z',
      expires: '2027-01-01T00:00:00.000Z',
      indexSha256: 'b'.repeat(64),
      takenAt: '2026-12-04T00:00:00.000Z'
    })
    expect(s.plugins[0]).toMatchObject({ id: 'astera-hello-panel', name: 'Hello Panel', publisher: { id: 'example', name: 'Example Org' }, trustLevel: 'restricted-ui', official: false, tags: [], screenshots: [] })
    expect(snap(catalog()).generatedAt).toBeUndefined()
    // The words cover every permission a version names
    expect(Object.keys(s.words.en.permissions)).toEqual(['panels.register'])
  })
})

// PE-J design §2 and §6: a deprecation reaches astera.run with the replacement's name, and the snapshot is counted
describe('deprecations and counts in the snapshot', () => {
  const next = entry({ id: 'astera-next', name: 'Next Panel', official: true, versions: [version('1.0.0'), version('2.0.0')] })

  it('carries a deprecation with the replacement’s name', () => {
    const s = snap(catalog({ plugins: [entry({ deprecated: { reason: 'Moved', replacement: 'astera-next' } }), next, entry({ id: 'astera-gone', deprecated: { reason: 'Unmaintained' } })] }))
    expect(s.plugins[0].deprecated).toEqual({ reason: 'Moved', replacement: { id: 'astera-next', name: 'Next Panel' } })
    expect(s.plugins[1].deprecated).toBeUndefined()
    expect(s.plugins[2].deprecated).toEqual({ reason: 'Unmaintained' })
  })

  it('gives the words for the badge in English and Korean', () => {
    const s = snap(catalog())
    expect(s.words.en.deprecated).toEqual({ badge: t('en', 'settings.plugins.catalog.deprecatedBadge'), replacement: t('en', 'settings.plugins.deprecatedReplacement') })
    expect(s.words.en.deprecated.replacement).toContain('{name}')
    expect(s.words.ko.deprecated.badge).toBe(t('ko', 'settings.plugins.catalog.deprecatedBadge'))
  })

  it('counts packages, versions, official and community, deprecated and revoked', () => {
    const s = snap(
      catalog({
        plugins: [entry({ deprecated: { reason: 'Moved', replacement: 'astera-next' } }), next],
        revoked: [{ id: 'astera-next', version: '1.0.0', reason: 'broken' }]
      })
    )
    expect(snapshotCounts(s)).toEqual({ packages: 2, versions: 3, official: 1, community: 1, deprecated: 1, revoked: 1 })
  })
})

describe('snapshotWords', () => {
  it('names trust, permissions and categories in English and Korean', () => {
    const en = snapshotWords('en', ['jobs.read', 'made.up'])
    expect(en.permissions).toEqual({ 'jobs.read': 'Read Jobs', 'made.up': 'made.up' })
    expect(en.trust['restricted-ui']).toEqual({ label: 'Restricted UI', meaning: t('en', 'settings.plugins.install.restrictedUi') })
    expect(en.trust.trusted.meaning).toBe(t('en', 'settings.plugins.install.trust'))
    expect(en.categories.themes).toBe(t('en', 'settings.plugins.catalog.category.themes'))
    const ko = snapshotWords('ko', ['jobs.read'])
    for (const level of ['trusted', 'restricted-ui', 'declarative']) {
      expect(ko.trust[level].label).not.toBe(en.trust[level].label)
      expect(ko.trust[level].meaning).not.toBe(en.trust[level].meaning)
    }
    expect(ko.permissions['jobs.read']).toBe(t('ko', 'settings.plugins.perm.jobs.read'))
  })
})

describe('imageSize', () => {
  it('reads a PNG’s and a WebP’s size', () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
    expect(imageSize(png)).toEqual({ width: 1, height: 1 })
    // A VP8X header: canvas width and height minus one, 24 bits little endian each
    const vp8x = Buffer.alloc(30)
    vp8x.write('RIFF', 0, 'latin1')
    vp8x.writeUInt32LE(22, 4)
    vp8x.write('WEBP', 8, 'latin1')
    vp8x.write('VP8X', 12, 'latin1')
    vp8x.writeUIntLE(639, 24, 3)
    vp8x.writeUIntLE(479, 27, 3)
    expect(imageSize(vp8x)).toEqual({ width: 640, height: 480 })
    // VP8L: 14 bits each after the signature byte
    const vp8l = Buffer.alloc(25)
    vp8l.write('RIFF', 0, 'latin1')
    vp8l.write('WEBP', 8, 'latin1')
    vp8l.write('VP8L', 12, 'latin1')
    vp8l[20] = 0x2f
    vp8l.writeUInt32LE((99 & 0x3fff) | ((49 & 0x3fff) << 14), 21)
    expect(imageSize(vp8l)).toEqual({ width: 100, height: 50 })
    expect(imageSize(Buffer.from('not an image at all, just text'))).toBeNull()
  })
})

// The command: the catalog verified by the Host's own store, an expired index refused, each screenshot checked
describe('plugins registry-snapshot', () => {
  const NOW = Date.UTC(2026, 11, 4)
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  const key = generateCatalogKey()
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'registry-snapshot-'))
  })
  afterEach(async () => {
    await removeFixture(dir)
  })
  const index = (over: Record<string, unknown> = {}, plugins?: unknown[]): Record<string, unknown> => ({
    schemaVersion: 1,
    sequence: 3,
    generatedAt: '2026-12-03T00:00:00Z',
    expires: '2027-02-01T00:00:00Z',
    publishers: [{ id: 'example', name: 'Example Org', ids: ['astera-hello-panel'] }],
    plugins: plugins ?? [
      {
        id: 'astera-hello-panel',
        publisher: 'example',
        name: 'Hello Panel',
        category: 'development',
        trustLevel: 'restricted-ui',
        license: 'Apache-2.0',
        screenshots: [
          { path: 'shots/a.png', sha256: sha(PNG), alt: 'The panel' },
          { path: 'shots/b.png', sha256: sha(PNG), alt: 'The command' }
        ],
        versions: [{ version: '0.1.0', asteraRange: '>=1.0.0', artifactUrl: 'artifacts/a.tgz', sha256: 'a'.repeat(64), sizeBytes: 10, permissions: ['panels.register'] }]
      }
    ],
    ...over
  })
  const write = async (rel: string, v: Buffer | string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
    await fs.writeFile(path.join(dir, rel), v)
  }
  const publishLocal = async (over: Record<string, unknown> = {}, plugins?: unknown[]): Promise<void> => {
    const text = JSON.stringify(index(over, plugins))
    await write('registry/index.json', text)
    await write('registry/index.json.sig', signIndex(Buffer.from(text), 'main', key.privateKeyPem))
    await write('registry/shots/a.png', PNG)
    await write('registry/shots/b.png', PNG)
  }
  const run = (args: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    pluginRegistryCommand({ cmd: 'plugins-registry-snapshot', args, cwd: dir, version: '1.6.0', now: () => NOW, ...more })
  const local = { index: 'registry/index.json', key: `main=${key.publicKey}`, out: 'site/content/plugins/snapshot.json' }
  const read = async (): Promise<RegistrySnapshot> => JSON.parse(await fs.readFile(path.join(dir, 'site/content/plugins/snapshot.json'), 'utf8'))

  it('writes a snapshot and its screenshots from a verified index', async () => {
    await publishLocal()
    const r = await run(local)
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    expect(r.body).toMatchObject({ sequence: 3, plugins: 1, screenshots: 2, expires: '2027-02-01T00:00:00.000Z' })
    // PE-J design §6: the counts beside what it wrote
    expect(r.body.counts).toEqual({ packages: 1, versions: 1, official: 0, community: 1, deprecated: 0, revoked: 0 })
    const s = await read()
    expect(s.official).toBe(false)
    expect(s.indexSha256).toBe(sha(await fs.readFile(path.join(dir, 'registry/index.json'))))
    expect(s.plugins[0].screenshots).toEqual([
      { file: 'screenshots/astera-hello-panel/1.png', alt: 'The panel', sha256: sha(PNG), width: 1, height: 1 },
      { file: 'screenshots/astera-hello-panel/2.png', alt: 'The command', sha256: sha(PNG), width: 1, height: 1 }
    ])
    expect(await fs.readFile(path.join(dir, 'site/content/plugins', s.plugins[0].screenshots[0].file))).toEqual(PNG)
  })

  it('refuses an index whose signature does not verify, and an expired one, writing nothing', async () => {
    await publishLocal()
    const wrong = await run({ ...local, key: `main=${generateCatalogKey().publicKey}` })
    expect(wrong.ok).toBe(false)
    if (!wrong.ok) expect(wrong.error.code).toBe('FAILED')
    await publishLocal({ generatedAt: '2026-10-01T00:00:00Z', expires: '2026-12-01T00:00:00Z' })
    const old = await run(local)
    expect(old.ok).toBe(false)
    if (!old.ok) expect(old.error.message).toBe('the index expired on 2026-12-01T00:00:00.000Z: a snapshot recommends installs, and an expired index installs nothing')
    await expect(fs.stat(path.join(dir, 'site/content/plugins/snapshot.json'))).rejects.toThrow()
  })

  it('a bad screenshot leaves the previous snapshot as it was', async () => {
    await publishLocal()
    expect((await run(local)).ok).toBe(true)
    const before = await fs.readFile(path.join(dir, 'site/content/plugins/snapshot.json'))
    await write('registry/shots/b.png', Buffer.concat([PNG, Buffer.from('x')]))
    const r = await run(local)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.message).toContain('shots/b.png')
    expect(await fs.readFile(path.join(dir, 'site/content/plugins/snapshot.json'))).toEqual(before)
    expect(await fs.readdir(path.join(dir, 'site/content/plugins/screenshots/astera-hello-panel'))).toEqual(['1.png', '2.png'])
    expect((await fs.readdir(path.join(dir, 'site/content/plugins'))).sort()).toEqual(['screenshots', 'snapshot.json'])
  })

  it('an index with no plugin is a snapshot with none', async () => {
    await publishLocal({}, [])
    const r = await run(local)
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    expect(r.body).toMatchObject({ plugins: 0, screenshots: 0 })
    expect((await read()).plugins).toEqual([])
  })

  it('reads the official catalog with the trust root by default', async () => {
    const root = generateCatalogKey()
    const official = { url: 'https://o.invalid/index.json', rootEpoch: 1, rootKeys: [{ id: 'root-a', publicKey: root.publicKey }] }
    const indexText = JSON.stringify(index())
    const keysText = JSON.stringify({ schemaVersion: 1, version: 1, expires: '2027-12-01T00:00:00Z', minIndexSequence: 1, catalogKeys: [{ id: 'main', publicKey: key.publicKey }] })
    const files: Record<string, Buffer | string> = {
      'https://o.invalid/index.json': indexText,
      'https://o.invalid/index.json.sig': signIndex(Buffer.from(indexText), 'main', key.privateKeyPem),
      'https://o.invalid/keys.json': keysText,
      'https://o.invalid/keys.json.sig': signIndex(Buffer.from(keysText), 'root-a', root.privateKeyPem),
      'https://o.invalid/shots/a.png': PNG,
      'https://o.invalid/shots/b.png': PNG
    }
    const asked: string[] = []
    const fetchFake = (async (url: string) => {
      asked.push(url)
      const body = files[url]
      return body === undefined ? new Response('no', { status: 404 }) : new Response(new Uint8Array(Buffer.from(body)), { status: 200 })
    }) as unknown as typeof fetch
    const r = await run({ out: 'snap/snapshot.json' }, { official, fetch: fetchFake })
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    const s = JSON.parse(await fs.readFile(path.join(dir, 'snap/snapshot.json'), 'utf8')) as RegistrySnapshot
    expect(s.official).toBe(true)
    expect(s.source).toBe('https://o.invalid/index.json')
    // Only the catalog's own files are read
    expect(asked.every((u) => u.startsWith('https://o.invalid/'))).toBe(true)
  })

  // Final review C1: a screenshots folder beside --out was deleted whoever owned it
  it('never removes a screenshots folder it did not write', async () => {
    await publishLocal()
    await write('site/content/plugins/screenshots/mine.png', 'my own file')
    const r = await run(local)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.message).toContain('was not written by astera plugins registry-snapshot')
    expect(await fs.readFile(path.join(dir, 'site/content/plugins/screenshots/mine.png'), 'utf8')).toBe('my own file')
    await expect(fs.stat(path.join(dir, 'site/content/plugins/snapshot.json'))).rejects.toThrow()
    // Its own folder is marked, so the next run replaces it
    await fs.rm(path.join(dir, 'site/content/plugins/screenshots'), { recursive: true })
    expect((await run(local)).ok).toBe(true)
    await expect(fs.stat(path.join(dir, 'site/content/plugins/screenshots/.astera-snapshot'))).resolves.toBeTruthy()
    expect((await run(local)).ok).toBe(true)
  })

  // Final review m8 and m9: the other refusals a screenshot can meet, each naming what failed
  it('a screenshot over 1 MiB, redirected elsewhere, or not the bytes named fails, saying which and leaving the previous snapshot', async () => {
    await publishLocal()
    expect((await run(local)).ok).toBe(true)
    const before = await fs.readFile(path.join(dir, 'site/content/plugins/snapshot.json'))
    const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024)])
    await publishLocal({ plugins: [{ ...(index().plugins as Record<string, unknown>[])[0], screenshots: [{ path: 'shots/a.png', sha256: sha(big), alt: 'Big' }] }] })
    await write('registry/shots/a.png', big)
    const tooBig = await run(local)
    if (!tooBig.ok) expect(tooBig.error.message).toBe('astera-hello-panel: screenshot shots/a.png is larger than 1 MiB')
    expect(tooBig.ok).toBe(false)
    await publishLocal()
    await write('registry/shots/b.png', Buffer.concat([PNG, Buffer.from('x')]))
    const wrong = await run(local)
    if (!wrong.ok) expect(wrong.error.message).toBe(`astera-hello-panel: screenshot shots/b.png has sha256 ${sha(Buffer.concat([PNG, Buffer.from('x')]))}, not ${sha(PNG)} as the index names`)
    expect(await fs.readFile(path.join(dir, 'site/content/plugins/snapshot.json'))).toEqual(before)
  })

  it('a screenshot redirected away from the catalog is refused', async () => {
    const root = generateCatalogKey()
    const official = { url: 'https://o.invalid/index.json', rootEpoch: 1, rootKeys: [{ id: 'root-a', publicKey: root.publicKey }] }
    const indexText = JSON.stringify(index())
    const keysText = JSON.stringify({ schemaVersion: 1, version: 1, expires: '2027-12-01T00:00:00Z', minIndexSequence: 1, catalogKeys: [{ id: 'main', publicKey: key.publicKey }] })
    const files: Record<string, Buffer | string> = {
      'https://o.invalid/index.json': indexText,
      'https://o.invalid/index.json.sig': signIndex(Buffer.from(indexText), 'main', key.privateKeyPem),
      'https://o.invalid/keys.json': keysText,
      'https://o.invalid/keys.json.sig': signIndex(Buffer.from(keysText), 'root-a', root.privateKeyPem),
      'https://o.invalid/shots/a.png': PNG
    }
    const asked: string[] = []
    const fetchFake = (async (url: string) => {
      asked.push(url)
      if (url === 'https://o.invalid/shots/b.png') return new Response(null, { status: 302, headers: { location: 'https://evil.invalid/b.png' } })
      const body = files[url]
      return body === undefined ? new Response('no', { status: 404 }) : new Response(new Uint8Array(Buffer.from(body)), { status: 200 })
    }) as unknown as typeof fetch
    const r = await run({ out: 'snap/snapshot.json' }, { official, fetch: fetchFake })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.message).toContain('shots/b.png')
    expect(asked).not.toContain('https://evil.invalid/b.png')
    await expect(fs.stat(path.join(dir, 'snap/snapshot.json'))).rejects.toThrow()
  })

  // Final review m10 and m11: a screenshot's type is its bytes'; a plugin no page offers keeps no screenshot
  it('keeps a screenshot under the type its bytes are, and none for a plugin with every version revoked', async () => {
    const webp = Buffer.alloc(30)
    webp.write('RIFF', 0, 'latin1')
    webp.writeUInt32LE(22, 4)
    webp.write('WEBP', 8, 'latin1')
    webp.write('VP8X', 12, 'latin1')
    webp.writeUIntLE(9, 24, 3)
    webp.writeUIntLE(9, 27, 3)
    await publishLocal({ plugins: [{ ...(index().plugins as Record<string, unknown>[])[0], screenshots: [{ path: 'shots/a.png', sha256: sha(webp), alt: 'A WebP' }] }] })
    await write('registry/shots/a.png', webp)
    expect((await run(local)).ok).toBe(true)
    expect((await read()).plugins[0].screenshots[0]).toMatchObject({ file: 'screenshots/astera-hello-panel/1.webp', width: 10, height: 10 })
    await publishLocal({ revoked: [{ id: 'astera-hello-panel', version: '*', reason: 'malware' }] })
    await fs.rm(path.join(dir, 'registry/shots'), { recursive: true })
    const r = await run(local)
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    expect(r.body).toMatchObject({ plugins: 1, screenshots: 0 })
    expect((await read()).plugins[0].screenshots).toEqual([])
  })

  // Final review m12: the official catalog given as --index pointed at catalog-configure
  it('--index naming the official catalog says to leave it out', async () => {
    const r = await run({ out: 'snapshot.json', index: 'https://parsingk.github.io/astera-plugins/index.json', key: `main=${key.publicKey}` })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toEqual({ code: 'INVALID_ARGUMENTS', message: '--index names the official catalog: leave --index and --key out to snapshot it with the trust root built into Astera' })
  })

  it('asks for --out, and for --index and --key together', async () => {
    const code = (r: Awaited<ReturnType<typeof run>>): string => (r.ok ? 'ok' : r.error.code)
    expect(code(await run({}))).toBe('INVALID_ARGUMENTS')
    expect(code(await run({ out: 'snapshot.txt' }))).toBe('INVALID_ARGUMENTS')
    expect(code(await run({ out: 'snapshot.json', index: 'registry/index.json' }))).toBe('INVALID_ARGUMENTS')
    expect(code(await run({ out: 'snapshot.json', key: `main=${key.publicKey}` }))).toBe('INVALID_ARGUMENTS')
  })
})
