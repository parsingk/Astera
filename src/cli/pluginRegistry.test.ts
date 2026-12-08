import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { pluginRegistryCommand } from './pluginRegistry'
import { generateCatalogKey, signIndex, verifyIndex } from '../host/plugins/catalogVerify'
import { copyPluginFolder } from '../host/plugins/copyFolder'
import { removeFixture } from '../core/testFixtures'

const examples = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../examples/plugins')
let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'registry-cli-'))
})
afterEach(async () => {
  await removeFixture(dir)
})
const run = (cmd: string, args: Record<string, unknown>) => pluginRegistryCommand({ cmd, args, cwd: dir, version: '1.6.0' })
const okBody = async (cmd: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await run(cmd, args)
  if (!r.ok) throw new Error(JSON.stringify(r.error))
  return r.body
}

// Phase 4 (spec E4 publish, M4): an author's registry entry, and a maintainer's checks, signature and key; nothing is
// uploaded or published
describe('plugins publish', () => {
  it('packs the folder and prints the registry entry a pull request would add, uploading nothing', async () => {
    await copyPluginFolder(path.join(examples, 'hello-panel'), path.join(dir, 'hello'))
    const b = await okBody('plugins-publish', { path: 'hello', artifactUrl: 'artifacts/astera-hello-panel-0.1.0.tgz', publisher: 'example', category: 'development' })
    expect(b.entry).toMatchObject({
      id: 'astera-hello-panel',
      publisher: 'example',
      name: 'Hello panel',
      category: 'development',
      trustLevel: 'restricted-ui',
      license: 'Apache-2.0',
      versions: [{ version: '0.1.0', asteraRange: '>=1.6.0', artifactUrl: 'artifacts/astera-hello-panel-0.1.0.tgz', permissions: ['commands.register', 'panels.register', 'workspace.read'] }]
    })
    const v = (b.entry as { versions: Record<string, unknown>[] }).versions[0]
    expect(v.sha256).toBe(b.sha256)
    expect(v.sizeBytes).toBe((await fs.stat(b.file as string)).size)
    expect(b.uploaded).toBe(false)
    // hello-panel's sidebar view names no icon: the entry names none
    expect(b.entry).not.toHaveProperty('icon')
  })

  // The person, 2026-12-08: the catalog card draws the icon the plugin's sidebar view names, before it is installed
  it('names in the entry the icon of the plugin’s sidebar view', async () => {
    await copyPluginFolder(path.join(examples, 'hello-panel'), path.join(dir, 'hello'))
    const file = path.join(dir, 'hello', 'package.json')
    const pkg = JSON.parse(await fs.readFile(file, 'utf8')) as { astera: { contributes: { sidebar: Record<string, unknown>[] } } }
    pkg.astera.contributes.sidebar[0].icon = 'database'
    await fs.writeFile(file, JSON.stringify(pkg))
    const b = await okBody('plugins-publish', { path: 'hello', artifactUrl: 'artifacts/astera-hello-panel-0.1.0.tgz', publisher: 'example', category: 'development' })
    expect(b.entry).toMatchObject({ id: 'astera-hello-panel', icon: 'database' })
  })

  it('needs an artifact address and a publisher, and refuses a category the catalog does not have', async () => {
    await copyPluginFolder(path.join(examples, 'hello-panel'), path.join(dir, 'hello'))
    const r = await run('plugins-publish', { path: 'hello', publisher: 'example' })
    expect(r.ok === false && r.error.message).toBe('plugins publish needs --artifact-url: the https address, or the path beside the index, the package will be served from')
    const c = await run('plugins-publish', { path: 'hello', artifactUrl: 'https://x.invalid/a.tgz', publisher: 'example', category: 'games' })
    expect(c.ok === false && c.error.message).toBe('--category must be one of development, agents, devops, themes, quality')
  })
})

describe('plugins registry-keygen and registry-sign', () => {
  it('writes a private key the signature is made with, and prints the public key that verifies it', async () => {
    const k = await okBody('plugins-registry-keygen', { out: 'keys', keyId: 'main' })
    const pem = path.join(dir, 'keys', 'main.pem')
    expect(k).toMatchObject({ keyId: 'main', privateKeyFile: pem })
    const index = '{"schemaVersion":1,"sequence":1,"expires":"2099-01-01T00:00:00Z","plugins":[]}'
    await fs.writeFile(path.join(dir, 'index.json'), index)
    const s = await okBody('plugins-registry-sign', { path: 'index.json', keyFile: 'keys/main.pem', keyId: 'main' })
    expect(s.signature).toBe(path.join(dir, 'index.json.sig'))
    const sig = await fs.readFile(path.join(dir, 'index.json.sig'), 'utf8')
    expect(verifyIndex(Buffer.from(index), sig, [{ id: 'main', publicKey: k.publicKey as string }])).toEqual({ ok: true, keyId: 'main' })
  })

  it('never writes over a key file', async () => {
    await okBody('plugins-registry-keygen', { out: 'keys', keyId: 'main' })
    const again = await run('plugins-registry-keygen', { out: 'keys', keyId: 'main' })
    expect(again.ok === false && again.error.message).toBe(`${path.join(dir, 'keys', 'main.pem')} already exists; a key is never written over`)
  })
})

describe('plugins registry-validate', () => {
  it('checks the index and every artifact beside it against its sha256 and size', async () => {
    await copyPluginFolder(path.join(examples, 'hello-panel'), path.join(dir, 'hello'))
    const b = await okBody('plugins-publish', { path: 'hello', artifactUrl: 'artifacts/astera-hello-panel-0.1.0.tgz', publisher: 'example', category: 'development', out: 'registry/artifacts/astera-hello-panel-0.1.0.tgz' })
    const index = { schemaVersion: 1, sequence: 1, expires: '2099-01-01T00:00:00Z', plugins: [b.entry] }
    await fs.writeFile(path.join(dir, 'registry', 'index.json'), JSON.stringify(index))
    expect(await okBody('plugins-registry-validate', { path: 'registry/index.json' })).toMatchObject({ valid: true, plugins: 1, artifactsChecked: 1, problems: [] })
    await fs.appendFile(path.join(dir, 'registry', 'artifacts', 'astera-hello-panel-0.1.0.tgz'), 'x')
    const bad = await run('plugins-registry-validate', { path: 'registry/index.json' })
    expect(bad.ok === false && bad.error.message).toMatch(/astera-hello-panel 0\.1\.0: artifacts\/astera-hello-panel-0\.1\.0\.tgz is \d+ bytes, not \d+/)
  })

  // PE-J design §4: the maintainer hears of an SDK copy a submitted package carries and no script of it imports
  it('warns of a package that carries an SDK copy nothing imports', async () => {
    await copyPluginFolder(path.join(examples, 'hello-panel'), path.join(dir, 'hello'))
    const SDK = '@astera-app/plugin-sdk'
    const pkgFile = path.join(dir, 'hello', 'package.json')
    await fs.writeFile(pkgFile, JSON.stringify({ ...JSON.parse(await fs.readFile(pkgFile, 'utf8')), dependencies: { [SDK]: '0.4.0' }, bundleDependencies: [SDK] }))
    await fs.mkdir(path.join(dir, 'hello', 'node_modules', '@astera-app', 'plugin-sdk'), { recursive: true })
    await fs.writeFile(path.join(dir, 'hello', 'node_modules', '@astera-app', 'plugin-sdk', 'package.json'), JSON.stringify({ name: SDK, version: '0.4.0' }))
    await fs.writeFile(path.join(dir, 'hello', 'node_modules', '@astera-app', 'plugin-sdk', 'index.js'), 'export {}')
    await fs.writeFile(path.join(dir, 'hello', 'package-lock.json'), JSON.stringify({ name: 'astera-hello-panel', lockfileVersion: 3, packages: {} }))
    const b = await okBody('plugins-publish', { path: 'hello', artifactUrl: 'artifacts/astera-hello-panel-0.1.0.tgz', publisher: 'example', category: 'development', out: 'registry/artifacts/astera-hello-panel-0.1.0.tgz' })
    await fs.writeFile(path.join(dir, 'registry', 'index.json'), JSON.stringify({ schemaVersion: 1, sequence: 1, expires: '2099-01-01T00:00:00Z', plugins: [b.entry] }))
    const v = await okBody('plugins-registry-validate', { path: 'registry/index.json' })
    expect(v.warnings).toEqual([expect.stringMatching(/^astera-hello-panel 0\.1\.0: the package carries @astera-app\/plugin-sdk, and no script it ships seems to load it/)])
  })

  it('names each problem of an index it cannot read', async () => {
    await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify({ schemaVersion: 1, sequence: 0, expires: 'x', plugins: [] }))
    const r = await run('plugins-registry-validate', { path: 'index.json' })
    expect(r.ok === false && r.error.message).toBe('index.json has problems: sequence must be a whole number of 1 or more; expires must be a date and time')
  })
})

// PE-E part 1: the parser drops a docs address or screenshots it cannot read; the maintainer's check names each problem
describe('plugins registry-validate, docs and screenshots', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)])
  const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x20, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(32, 2)])
  const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
  let published: Record<string, unknown> | null = null
  /** A good registry entry with two screenshots beside its index, and the index as written with `over` merged into it. */
  async function registryWith(over: Record<string, unknown>): Promise<Record<string, unknown>> {
    // Each test has its own folder: the package is made again in one that does not hold it (PE-J, a second test here)
    if (published === null || !existsSync(path.join(dir, 'registry', 'artifacts', 'astera-hello-panel-0.1.0.tgz'))) {
      await copyPluginFolder(path.join(examples, 'hello-panel'), path.join(dir, 'hello'))
      published = (await okBody('plugins-publish', { path: 'hello', artifactUrl: 'artifacts/astera-hello-panel-0.1.0.tgz', publisher: 'example', category: 'development', out: 'registry/artifacts/astera-hello-panel-0.1.0.tgz' })).entry as Record<string, unknown>
    }
    const b = { entry: published }
    await fs.mkdir(path.join(dir, 'registry', 'shots'), { recursive: true })
    await fs.writeFile(path.join(dir, 'registry', 'shots', 'a.png'), PNG)
    await fs.writeFile(path.join(dir, 'registry', 'shots', 'b.webp'), WEBP)
    const entry = {
      ...(b.entry as Record<string, unknown>),
      docsUrl: 'https://example.invalid/docs',
      screenshots: [
        { path: 'shots/a.png', sha256: sha(PNG), alt: 'The panel open' },
        { path: 'shots/b.webp', sha256: sha(WEBP), alt: 'Its settings' }
      ],
      ...over
    }
    await fs.writeFile(path.join(dir, 'registry', 'index.json'), JSON.stringify({ schemaVersion: 1, sequence: 1, expires: '2099-01-01T00:00:00Z', plugins: [entry] }))
    return entry
  }
  const problemsOf = async (): Promise<string> => {
    const r = await run('plugins-registry-validate', { path: 'registry/index.json' })
    return r.ok ? '' : r.error.message
  }

  it('registry-validate checks docsUrl and every screenshot', async () => {
    await registryWith({})
    expect(await problemsOf()).toBe('')
    const cases: [Record<string, unknown>, string][] = [
      [{ docsUrl: 'http://example.invalid/docs' }, 'astera-hello-panel: docsUrl must be an https address'],
      [{ icon: 'not-an-icon' }, 'astera-hello-panel: icon not-an-icon is not one of Astera’s sidebar icons'],
      [{ icon: 3 }, 'astera-hello-panel: icon 3 is not one of Astera’s sidebar icons'],
      [{ screenshots: Array.from({ length: 7 }, () => ({ path: 'shots/a.png', sha256: sha(PNG), alt: 'x' })) }, 'astera-hello-panel: at most 6 screenshots'],
      [{ screenshots: [{ path: '../a.png', sha256: sha(PNG), alt: 'x' }] }, 'astera-hello-panel: screenshot ../a.png must be a .png or .webp file beside the index'],
      [{ screenshots: [{ path: 'shots/c.png', sha256: sha(PNG), alt: 'x' }] }, 'astera-hello-panel: screenshot shots/c.png is missing'],
      [{ screenshots: [{ path: 'shots/a.png', sha256: 'f'.repeat(64), alt: 'x' }] }, 'astera-hello-panel: screenshot shots/a.png does not have the sha256 the index names'],
      [{ screenshots: [{ path: 'shots/a.png', sha256: sha(PNG), alt: '' }] }, 'astera-hello-panel: screenshot shots/a.png needs alt text of 1 to 200 characters, with no line break or control character'],
      [{ screenshots: [{ path: 'shots/a.png', sha256: sha(PNG), alt: 'x'.repeat(201) }] }, 'astera-hello-panel: screenshot shots/a.png needs alt text of 1 to 200 characters, with no line break or control character'],
      // Final review minor 5: what Astera would drop, validate names (a line break or a direction mark in alt, an empty list)
      [{ screenshots: [{ path: 'shots/a.png', sha256: sha(PNG), alt: 'two\nlines' }] }, 'astera-hello-panel: screenshot shots/a.png needs alt text of 1 to 200 characters, with no line break or control character'],
      [{ screenshots: [{ path: 'shots/a.png', sha256: sha(PNG), alt: 'a‮b' }] }, 'astera-hello-panel: screenshot shots/a.png needs alt text of 1 to 200 characters, with no line break or control character'],
      [{ screenshots: [] }, 'astera-hello-panel: screenshots is empty; leave it out instead']
    ]
    for (const [over, want] of cases) {
      await registryWith(over)
      expect(await problemsOf(), JSON.stringify(over)).toContain(want)
    }
    // Not the image its name says, and too large (each file written over the good one the entry starts with)
    await registryWith({ screenshots: [{ path: 'shots/a.png', sha256: sha(WEBP), alt: 'x' }] })
    await fs.writeFile(path.join(dir, 'registry', 'shots', 'a.png'), WEBP)
    expect(await problemsOf()).toContain('astera-hello-panel: screenshot shots/a.png is not a PNG')
    const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024)])
    await registryWith({ screenshots: [{ path: 'shots/a.png', sha256: sha(big), alt: 'x' }] })
    await fs.writeFile(path.join(dir, 'registry', 'shots', 'a.png'), big)
    expect(await problemsOf()).toContain('astera-hello-panel: screenshot shots/a.png is larger than 1 MiB')
  })

  // PE-J design §2: what Astera would drop of a deprecation, validate names
  it('refuses a deprecated value Astera would drop, naming the entry', async () => {
    await registryWith({ deprecated: { reason: 'No longer maintained' } })
    expect(await problemsOf()).toBe('')
    const cases: [Record<string, unknown>, string][] = [
      [{ deprecated: { reason: '' } }, 'astera-hello-panel: deprecated.reason must be text of 1 to 200 characters, with no line break or control character'],
      [{ deprecated: { reason: 'x'.repeat(201) } }, 'astera-hello-panel: deprecated.reason must be text of 1 to 200 characters, with no line break or control character'],
      [{ deprecated: 'old' }, 'astera-hello-panel: deprecated must be an object with a reason'],
      [{ deprecated: { reason: 'Use b', replacement: 'zzz' } }, 'astera-hello-panel: deprecated.replacement zzz is not an entry of this index'],
      [{ deprecated: { reason: 'Use b', replacement: 'astera-hello-panel' } }, 'astera-hello-panel: deprecated.replacement names the entry itself']
    ]
    for (const [over, want] of cases) {
      await registryWith(over)
      expect(await problemsOf(), JSON.stringify(over)).toContain(want)
    }
  })
})

// Phase 4 final review m11: the maintainer learns what an install would refuse before signing
describe('plugins registry-validate and registry-sign, final review fixes', () => {
  async function registryWith(entryOver: (e: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
    await copyPluginFolder(path.join(examples, 'hello-panel'), path.join(dir, 'hello'))
    const b = await okBody('plugins-publish', { path: 'hello', artifactUrl: 'artifacts/hello.tgz', publisher: 'example', category: 'development', out: 'registry/artifacts/hello.tgz' })
    await fs.writeFile(path.join(dir, 'registry', 'index.json'), JSON.stringify({ schemaVersion: 1, sequence: 1, expires: '2099-01-01T00:00:00Z', plugins: [entryOver(b.entry as Record<string, unknown>)] }))
  }

  it('opens each package beside the index and refuses one that is not its entry', async () => {
    await registryWith((e) => ({ ...e, versions: (e.versions as Record<string, unknown>[]).map((v) => ({ ...v, permissions: ['commands.register'] })) }))
    const r = await run('plugins-registry-validate', { path: 'registry/index.json' })
    expect(r.ok === false && r.error.message).toContain('astera-hello-panel 0.1.0: the package asks for panels.register, workspace.read, which the catalog does not list')
  })

  it('refuses to sign an index that does not validate', async () => {
    await registryWith((e) => ({ ...e, trustLevel: 'trusted' }))
    await okBody('plugins-registry-keygen', { out: 'keys', keyId: 'main' })
    const r = await run('plugins-registry-sign', { path: 'registry/index.json', keyFile: 'keys/main.pem', keyId: 'main' })
    expect(r.ok === false && r.error.message).toMatch(/^registry\/index\.json does not validate, so it was not signed: /)
    await expect(fs.stat(path.join(dir, 'registry', 'index.json.sig'))).rejects.toThrow()
  })
})

// PE-C (trust root design, "Registry tooling"): root and catalog keys, the root-signed key list, the stamp the signing run
// sets, and validation against the deployed signed index
describe('PE-C registry tools', () => {
  const NOW = Date.UTC(2027, 0, 1)
  const runAt = (cmd: string, args: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    pluginRegistryCommand({ cmd, args, cwd: dir, version: '1.6.0', now: () => NOW, ...more })
  const okAt = async (cmd: string, args: Record<string, unknown>, more: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const r = await runAt(cmd, args, more)
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    return r.body
  }
  const message = (r: Awaited<ReturnType<typeof runAt>>): string => (r.ok ? '' : r.error.message)
  const SHA = 'a'.repeat(64)
  const ver = (version: string, permissions = ['commands.register']): Record<string, unknown> => ({
    version,
    asteraRange: '>=1.0.0',
    artifactUrl: `https://x.invalid/${version}.tgz`,
    sha256: SHA,
    sizeBytes: 10,
    permissions
  })
  const entry = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    id,
    publisher: 'acme',
    name: id,
    category: 'development',
    trustLevel: 'restricted-ui',
    license: 'MIT',
    versions: [ver('1.0.0')],
    ...over
  })
  const idx = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    schemaVersion: 1,
    sequence: 4,
    generatedAt: '2026-12-01T00:00:00Z',
    expires: '2027-03-01T00:00:00Z',
    publishers: [
      { id: 'acme', name: 'Acme', ids: ['acme-a', 'acme-b'] },
      { id: 'other', name: 'Other', ids: ['acme-a'] }
    ],
    plugins: [entry('acme-a')],
    ...over
  })
  const write = async (rel: string, v: unknown): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
    await fs.writeFile(path.join(dir, rel), typeof v === 'string' ? v : JSON.stringify(v))
  }
  const cat = generateCatalogKey()
  const signed = async (rel: string, v: unknown, keyId = 'main', pem = cat.privateKeyPem): Promise<void> => {
    const text = JSON.stringify(v)
    await write(rel, text)
    await write(`${rel}.sig`, signIndex(Buffer.from(text), keyId, pem))
  }
  const keysList = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    schemaVersion: 1,
    version: 2,
    expires: '2027-12-01T00:00:00Z',
    minIndexSequence: 4,
    catalogKeys: [{ id: 'main', publicKey: cat.publicKey }],
    ...over
  })
  const ownTrust = { key: `main=${cat.publicKey}` }

  it('registry-keygen --role names the key file by its role', async () => {
    expect(await okAt('plugins-registry-keygen', { out: 'keys', keyId: 'root-a', role: 'root' })).toMatchObject({ keyId: 'root-a', role: 'root', privateKeyFile: path.join(dir, 'keys', 'root-a.root.pem') })
    expect(await okAt('plugins-registry-keygen', { out: 'keys', keyId: 'cat-1', role: 'catalog' })).toMatchObject({ role: 'catalog', privateKeyFile: path.join(dir, 'keys', 'cat-1.catalog.pem') })
    const r = await runAt('plugins-registry-keygen', { out: 'keys', keyId: 'x', role: 'admin' })
    expect(r.ok === false && r.error.code).toBe('INVALID_ARGUMENTS')
  })

  it('registry-keys-sign signs a valid key list with a root key, and refuses one it should not sign', async () => {
    const root = await okAt('plugins-registry-keygen', { out: 'keys', keyId: 'root-a', role: 'root' })
    const sign = (more: Record<string, unknown> = {}) => runAt('plugins-registry-keys-sign', { path: 'keys.json', keyFile: 'keys/root-a.root.pem', keyId: 'root-a', ...more })
    await write('keys.json', keysList())
    const b = await okAt('plugins-registry-keys-sign', { path: 'keys.json', keyFile: 'keys/root-a.root.pem', keyId: 'root-a' })
    expect(b).toMatchObject({ keyId: 'root-a', version: 2, signature: path.join(dir, 'keys.json.sig') })
    const sig = await fs.readFile(path.join(dir, 'keys.json.sig'), 'utf8')
    expect(verifyIndex(await fs.readFile(path.join(dir, 'keys.json')), sig, [{ id: 'root-a', publicKey: root.publicKey as string }])).toMatchObject({ ok: true })
    await write('prev.json', keysList())
    expect(message(await sign({ previous: 'prev.json' }))).toContain('above')
    await write('keys.json', keysList({ version: 3, expires: '2026-12-01T00:00:00Z' }))
    expect(message(await sign())).toContain('expired')
    await write('keys.json', JSON.stringify(keysList()).replace('"version":2', '"version":2,"version":3'))
    expect(message(await sign())).toContain('appears twice')
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    await write('keys.json', keysList({ catalogKeys: [{ id: 'rsa', publicKey: rsa }] }))
    expect(message(await sign())).toContain('not an Ed25519 public key')
  })

  it('registry-stamp sets sequence, generatedAt and expires from the deployed index and now', async () => {
    await write('deployed.json', idx({ sequence: 4 }))
    await write('index.json', idx({ sequence: 4, generatedAt: '2026-01-01T00:00:00Z', expires: '2026-02-01T00:00:00Z' }))
    // 180 days ahead by default, the most the official catalog may say (the person, 2026-12-08: fewer re-signings)
    expect(await okAt('plugins-registry-stamp', { path: 'index.json', previous: 'deployed.json' })).toEqual({ sequence: 5, generatedAt: '2027-01-01T00:00:00Z', expires: '2027-06-30T00:00:00Z' })
    const text = await fs.readFile(path.join(dir, 'index.json'), 'utf8')
    expect(JSON.parse(text)).toMatchObject({ sequence: 5, generatedAt: '2027-01-01T00:00:00Z', expires: '2027-06-30T00:00:00Z' })
    expect(text.endsWith('}\n')).toBe(true)
    const r = await runAt('plugins-registry-stamp', { path: 'index.json', previous: 'deployed.json', days: '181' })
    expect(r.ok === false && r.error.code).toBe('INVALID_ARGUMENTS')
  })

  it('registry-validate --previous checks the previous signature and a growing sequence, and lists what a maintainer reviews', async () => {
    const prev = idx({ sequence: 4 })
    await signed('deployed/index.json', prev)
    await write(
      'index.json',
      idx({
        sequence: 5,
        plugins: [entry('acme-a', { publisher: 'other', trustLevel: 'trusted', official: true, versions: [ver('1.0.0'), ver('1.1.0', ['commands.register', 'workspace.read'])] }), entry('acme-b')]
      })
    )
    const b = await okAt('plugins-registry-validate', { path: 'index.json', previous: 'deployed/index.json', ...ownTrust })
    expect(b.review).toEqual([
      'acme-a: publisher changed from acme to other',
      'acme-a: trust level changed from restricted-ui to trusted',
      'acme-a: official changed from false to true',
      'acme-a 1.1.0 asks for workspace.read beyond the previous index',
      'new plugin acme-b'
    ])
    await write('deployed/index.json', JSON.stringify(prev) + ' ')
    expect(message(await runAt('plugins-registry-validate', { path: 'index.json', previous: 'deployed/index.json', ...ownTrust }))).toContain('signature')
    await signed('deployed/index.json', prev)
    await write('index.json', idx({ sequence: 4 }))
    expect(message(await runAt('plugins-registry-validate', { path: 'index.json', previous: 'deployed/index.json', ...ownTrust }))).toContain('sequence 4 is not above the previous index’s 4')
  })

  it('registry-validate --previous reads the trust from the key list beside the previous index, checked with the root keys', async () => {
    const rootA = generateCatalogKey()
    const official = { url: 'https://o.invalid/index.json', rootEpoch: 1, rootKeys: [{ id: 'root-a', publicKey: rootA.publicKey }] }
    const keys = keysList({ version: 1, minIndexSequence: 1 })
    await signed('deployed/keys.json', keys, 'root-a', rootA.privateKeyPem)
    await signed('deployed/index.json', idx({ sequence: 4 }))
    await write('index.json', idx({ sequence: 5 }))
    expect((await okAt('plugins-registry-validate', { path: 'index.json', previous: 'deployed/index.json' }, { official })).valid).toBe(true)
    await signed('deployed/keys.json', keys, 'root-a', generateCatalogKey().privateKeyPem)
    expect(message(await runAt('plugins-registry-validate', { path: 'index.json', previous: 'deployed/index.json' }, { official }))).toContain('the key list')
  })

  // PE-J design §2: setting, changing or clearing a deprecation is for a maintainer to read
  it('lists a deprecation set, changed or cleared since the deployed index for a maintainer', async () => {
    const cases: [Record<string, unknown>, Record<string, unknown>, string][] = [
      [{}, { deprecated: { reason: 'Use b', replacement: 'acme-b' } }, 'acme-a: deprecated (Use b)'],
      [{ deprecated: { reason: 'Use b' } }, { deprecated: { reason: 'Use c' } }, 'acme-a: deprecation changed'],
      [{ deprecated: { reason: 'Use b' } }, {}, 'acme-a: deprecation cleared']
    ]
    for (const [was, now, want] of cases) {
      await signed('deployed/index.json', idx({ sequence: 4, plugins: [entry('acme-a', was), entry('acme-b')] }))
      await write('index.json', idx({ sequence: 5, plugins: [entry('acme-a', now), entry('acme-b')] }))
      const b = await okAt('plugins-registry-validate', { path: 'index.json', previous: 'deployed/index.json', ...ownTrust })
      expect(b.review, JSON.stringify(now)).toEqual([want])
    }
  })

  it('registry-validate --same-stamp refuses a pull request that changes sequence, generatedAt or expires', async () => {
    await signed('deployed/index.json', idx())
    await write('index.json', idx({ expires: '2027-03-02T00:00:00Z' }))
    expect(message(await runAt('plugins-registry-validate', { path: 'index.json', previous: 'deployed/index.json', sameStamp: true, ...ownTrust }))).toContain('the signing run sets them')
    await write('index.json', idx({ plugins: [entry('acme-a'), entry('acme-b')] }))
    expect((await okAt('plugins-registry-validate', { path: 'index.json', previous: 'deployed/index.json', sameStamp: true, ...ownTrust })).review).toEqual(['new plugin acme-b'])
  })

  it('registry-validate --official holds the official rules: licenses, publishers and the 180-day ceiling', async () => {
    const check = () => runAt('plugins-registry-validate', { path: 'index.json', official: true })
    await write('index.json', idx())
    expect((await okAt('plugins-registry-validate', { path: 'index.json', official: true })).valid).toBe(true)
    await write('index.json', idx({ plugins: [entry('acme-a', { license: undefined })] }))
    expect(message(await check())).toContain('license')
    expect((await okAt('plugins-registry-validate', { path: 'index.json' })).valid).toBe(true)
    await write('index.json', idx({ publishers: undefined }))
    expect(message(await check())).toContain('publishers')
    await write('index.json', idx({ expires: '2027-06-01T00:00:00Z' }))
    expect(message(await check())).toContain('180 days')
  })

  it('registry-validate --fetch-artifacts downloads https packages and checks them as it checks local ones', async () => {
    await copyPluginFolder(path.join(examples, 'hello-panel'), path.join(dir, 'hello'))
    const b = await okAt('plugins-publish', { path: 'hello', artifactUrl: 'https://x.invalid/hello.tgz', publisher: 'example', category: 'development', out: 'out/hello.tgz' })
    const bytes = await fs.readFile(path.join(dir, 'out', 'hello.tgz'))
    await write('index.json', { schemaVersion: 1, sequence: 1, expires: '2099-01-01T00:00:00Z', plugins: [b.entry] })
    const served = (body: Buffer): typeof fetch => (async () => new Response(new Uint8Array(body), { status: 200 })) as unknown as typeof fetch
    expect((await okAt('plugins-registry-validate', { path: 'index.json' })).artifactsChecked).toBe(0)
    expect((await okAt('plugins-registry-validate', { path: 'index.json', fetchArtifacts: true }, { fetch: served(bytes) })).artifactsChecked).toBe(1)
    expect(message(await runAt('plugins-registry-validate', { path: 'index.json', fetchArtifacts: true }, { fetch: served(Buffer.from('nope')) }))).toContain('https://x.invalid/hello.tgz')
  })

  // Final review I1: a deployed index that cannot be read (Pages off, a wrong address) must not make the run sign number 1
  it('registry-stamp counts on from the index’s own sequence too, so an unreadable deployed index never signs number 1', async () => {
    await write('index.json', idx({ sequence: 7 }))
    expect((await okAt('plugins-registry-stamp', { path: 'index.json' })).sequence).toBe(8)
    await write('deployed.json', idx({ sequence: 4 }))
    await write('index.json', idx({ sequence: 7 }))
    expect((await okAt('plugins-registry-stamp', { path: 'index.json', previous: 'deployed.json' })).sequence).toBe(8)
  })

  // Final review I2: the two edits a hostile contributor would try are listed for the maintainer too
  it('registry-validate --previous also lists a revocation taken back and a published version whose package changed', async () => {
    await signed('deployed/index.json', idx({ revoked: [{ id: 'acme-a', version: '0.9.0', reason: 'bad' }] }))
    await write('index.json', idx({ sequence: 5, plugins: [entry('acme-a', { versions: [{ ...ver('1.0.0'), sha256: 'b'.repeat(64) }] })] }))
    expect((await okAt('plugins-registry-validate', { path: 'index.json', previous: 'deployed/index.json', ...ownTrust })).review).toEqual([
      'acme-a 1.0.0: its package changed (sha256, artifactUrl or sizeBytes) since the previous index',
      'revocation taken back: acme-a 0.9.0'
    ])
  })

  // Final review m6: a gate flag given with no value, or an empty key id, is refused rather than skipped or signed
  it('registry-sign and registry-keys-sign refuse a flag with no value where a file is needed, and an empty key id', async () => {
    await okAt('plugins-registry-keygen', { out: 'keys', keyId: 'main' })
    await write('index.json', idx())
    const code = (r: Awaited<ReturnType<typeof runAt>>): string => (r.ok ? 'ok' : r.error.code)
    expect(code(await runAt('plugins-registry-sign', { path: 'index.json', keyFile: 'keys/main.pem', keyId: 'main', reviewed: true }))).toBe('INVALID_ARGUMENTS')
    expect(code(await runAt('plugins-registry-sign', { path: 'index.json', keyFile: 'keys/main.pem', keyId: '' }))).toBe('INVALID_ARGUMENTS')
    await write('keys.json', keysList())
    expect(code(await runAt('plugins-registry-keys-sign', { path: 'keys.json', keyFile: 'keys/main.pem', keyId: '' }))).toBe('INVALID_ARGUMENTS')
    expect(code(await runAt('plugins-registry-keys-sign', { path: 'keys.json', keyFile: 'keys/main.pem', keyId: 'main', previous: true }))).toBe('INVALID_ARGUMENTS')
  })

  // PE-C review follow-up m10: a key list a pull request brings is checked, and the run signs only with a key it names
  it('registry-validate --key-list checks the key list is root-signed, unexpired, and not behind the deployed one', async () => {
    const rootA = generateCatalogKey()
    const official = { url: 'https://o.invalid/index.json', rootEpoch: 1, rootKeys: [{ id: 'root-a', publicKey: rootA.publicKey }] }
    const keys = keysList({ version: 2, minIndexSequence: 1 })
    await signed('keys.json', keys, 'root-a', rootA.privateKeyPem)
    await write('index.json', idx())
    const check = (more: Record<string, unknown> = {}) => runAt('plugins-registry-validate', { path: 'index.json', keyList: 'keys.json', ...more }, { official })
    expect((await check()).ok).toBe(true)
    await signed('keys.json', keys, 'root-a', generateCatalogKey().privateKeyPem)
    expect(message(await check())).toContain('the key list')
    await signed('keys.json', keysList({ version: 2, minIndexSequence: 1, expires: '2026-12-01T00:00:00Z' }), 'root-a', rootA.privateKeyPem)
    expect(message(await check())).toContain('expired')
    await signed('deployed/keys.json', keys, 'root-a', rootA.privateKeyPem)
    await signed('deployed/index.json', idx({ sequence: 3 }))
    await signed('keys.json', keysList({ version: 1, minIndexSequence: 1 }), 'root-a', rootA.privateKeyPem)
    expect(message(await check({ previous: 'deployed/index.json' }))).toContain('older than version 2')
    await signed('keys.json', keysList({ version: 2, minIndexSequence: 2 }), 'root-a', rootA.privateKeyPem)
    expect(message(await check({ previous: 'deployed/index.json' }))).toContain('as the one already read')
    await signed('keys.json', keys, 'root-a', rootA.privateKeyPem)
    expect((await check({ previous: 'deployed/index.json' })).ok).toBe(true)
  })

  it('registry-sign --key-list refuses to sign with a key the key list does not name, writing no signature', async () => {
    const rootA = generateCatalogKey()
    const official = { url: 'https://o.invalid/index.json', rootEpoch: 1, rootKeys: [{ id: 'root-a', publicKey: rootA.publicKey }] }
    await signed('keys.json', keysList({ version: 1, minIndexSequence: 1 }), 'root-a', rootA.privateKeyPem)
    await okAt('plugins-registry-keygen', { out: 'keys', keyId: 'other' })
    await write('index.json', idx())
    const r = await runAt('plugins-registry-sign', { path: 'index.json', keyFile: 'keys/other.pem', keyId: 'other', keyList: 'keys.json' }, { official })
    expect(message(r)).toContain('not one this Astera trusts')
    await expect(fs.stat(path.join(dir, 'index.json.sig'))).rejects.toThrow()
    await write('keys/main.pem', cat.privateKeyPem)
    expect((await runAt('plugins-registry-sign', { path: 'index.json', keyFile: 'keys/main.pem', keyId: 'main', keyList: 'keys.json' }, { official })).ok).toBe(true)
    expect((await runAt('plugins-registry-sign', { path: 'index.json', keyFile: 'keys/main.pem', keyId: 'main', keyList: true }, { official })).ok).toBe(false)
  })

  it('registry-sign --reviewed signs only the reviewed index with the three stamped fields changed', async () => {
    await okAt('plugins-registry-keygen', { out: 'keys', keyId: 'main' })
    await write('reviewed.json', idx())
    await write('deployed.json', idx())
    await write('index.json', idx())
    await okAt('plugins-registry-stamp', { path: 'index.json', previous: 'deployed.json' })
    const sign = () => runAt('plugins-registry-sign', { path: 'index.json', keyFile: 'keys/main.pem', keyId: 'main', reviewed: 'reviewed.json' })
    expect((await sign()).ok).toBe(true)
    const v = JSON.parse(await fs.readFile(path.join(dir, 'index.json'), 'utf8')) as { plugins: { name: string }[] }
    v.plugins[0].name = 'Renamed'
    await write('index.json', v)
    expect(message(await sign())).toContain('differs from the reviewed index')
  })
})

// PE-B part 3 (spec publish): with --registry, the patch of the clone's index.json and the pull request draft a
// submission needs, checked by the official rules; the clone is read, never changed, and nothing is submitted
describe('plugins publish --registry', () => {
  const NOW = Date.UTC(2026, 11, 3)
  const runAt = (args: Record<string, unknown>) => pluginRegistryCommand({ cmd: 'plugins-publish', args, cwd: dir, version: '1.6.0', now: () => NOW })
  const ARTIFACT = 'https://github.com/example/hello/releases/download/v0.1.0/astera-hello-panel-0.1.0.tgz'
  const canonical = (v: unknown): string => JSON.stringify(v, null, 2) + '\n'
  const registryIndex = {
    schemaVersion: 1,
    sequence: 7,
    generatedAt: '2026-12-01T00:00:00Z',
    expires: '2027-03-01T00:00:00Z',
    publishers: [{ id: 'acme', name: 'Acme', ids: ['acme-a'] }],
    plugins: [
      {
        id: 'acme-a',
        publisher: 'acme',
        name: 'Acme A',
        category: 'development',
        trustLevel: 'restricted-ui',
        license: 'MIT',
        versions: [{ version: '1.0.0', asteraRange: '>=1.0.0', artifactUrl: 'https://x.invalid/a.tgz', sha256: 'a'.repeat(64), sizeBytes: 10, permissions: ['commands.register'] }]
      }
    ],
    revoked: []
  }
  const clone = async (text = canonical(registryIndex), template?: string): Promise<string> => {
    const at = path.join(dir, 'registry')
    await fs.mkdir(at, { recursive: true })
    await fs.writeFile(path.join(at, 'index.json'), text)
    if (template !== undefined) {
      await fs.mkdir(path.join(at, '.github'), { recursive: true })
      await fs.writeFile(path.join(at, '.github', 'PULL_REQUEST_TEMPLATE.md'), template)
    }
    await copyPluginFolder(path.join(examples, 'hello-panel'), path.join(dir, 'hello'))
    return at
  }
  const args = (more: Record<string, unknown> = {}) => ({ path: 'hello', artifactUrl: ARTIFACT, publisher: 'example', registry: 'registry', ...more })

  it('writes registry.patch and pull-request.md and leaves the clone untouched', async () => {
    const at = await clone()
    const before = await fs.stat(path.join(at, 'index.json'))
    const r = await runAt(args({ outDir: 'out', publisherName: 'Example' }))
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    expect(r.body).toMatchObject({ uploaded: false, submitted: false, patch: path.join(dir, 'out', 'registry.patch'), pullRequest: path.join(dir, 'out', 'pull-request.md') })
    const patch = await fs.readFile(path.join(dir, 'out', 'registry.patch'), 'utf8')
    expect(patch).toContain('+      "id": "astera-hello-panel",')
    expect(patch).toContain('+      "name": "Example",')
    expect(await fs.readFile(path.join(dir, 'out', 'pull-request.md'), 'utf8')).toMatch(/^Add astera-hello-panel 0\.1\.0\n/)
    // The clone is read only: its index.json is byte for byte and time for time as it was
    const after = await fs.stat(path.join(at, 'index.json'))
    expect(await fs.readFile(path.join(at, 'index.json'), 'utf8')).toBe(canonical(registryIndex))
    expect(after.mtimeMs).toBe(before.mtimeMs)
    // The next steps a person runs; the patch they name applies to the clone
    expect((r.body.next as string[])[0]).toContain('apply')
    await promisify(execFile)('git', ['init', '-q'], { cwd: at })
    await promisify(execFile)('git', ['apply', '--check', path.join(dir, 'out', 'registry.patch')], { cwd: at })
  })

  it('publish --registry --dry-run writes nothing and answers both texts', async () => {
    await clone()
    const r = await runAt(args({ dryRun: true }))
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    expect(r.body).toMatchObject({
      uploaded: false,
      submitted: false,
      patch: expect.stringContaining('diff --git a/index.json b/index.json'),
      pullRequest: expect.stringMatching(/^Add astera-hello-panel 0\.1\.0/)
    })
    expect((await fs.readdir(dir)).sort()).toEqual(['hello', 'registry'])
  })

  it("publish --registry refuses an index that is not the registry's own serialisation, writing nothing", async () => {
    for (const text of [canonical(registryIndex).replace(/\n/g, '\r\n'), JSON.stringify(registryIndex, null, 4) + '\n', JSON.stringify(registryIndex, null, 2)]) {
      await removeFixture(path.join(dir, 'registry'))
      await removeFixture(path.join(dir, 'hello'))
      await clone(text)
      const r = await runAt(args())
      expect(r).toMatchObject({ ok: false, error: { code: 'FAILED', message: expect.stringMatching(/two-space JSON/) } })
      expect((await fs.readdir(dir)).sort()).toEqual(['hello', 'registry'])
    }
  })

  it('publish --registry refuses a path beside the index as --artifact-url', async () => {
    await clone()
    const r = await runAt(args({ artifactUrl: 'artifacts/astera-hello-panel-0.1.0.tgz' }))
    expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS', message: expect.stringMatching(/https/) } })
  })

  it('publish --registry refuses a plugin without a license, as the official registry does', async () => {
    await clone()
    const pkgFile = path.join(dir, 'hello', 'package.json')
    const { license: _license, ...pkg } = JSON.parse(await fs.readFile(pkgFile, 'utf8')) as Record<string, unknown>
    await fs.writeFile(pkgFile, JSON.stringify(pkg))
    const r = await runAt(args({ outDir: 'out' }))
    expect(r).toMatchObject({ ok: false, error: { code: 'FAILED', message: expect.stringMatching(/license/) } })
    expect(await fs.stat(path.join(dir, 'out')).then(() => true, () => false)).toBe(false)
  })

  it('publish --registry refuses an --out-dir inside the clone, which it leaves as it is', async () => {
    await clone()
    const r = await runAt(args({ outDir: 'registry/drafts' }))
    expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS', message: expect.stringMatching(/--out-dir/) } })
  })

  it("publish --registry fills the clone's pull request template", async () => {
    const template = [
      '## Plugin',
      '',
      '- id and version:',
      '- source repository:',
      '- trust level (restricted-ui, declarative, trusted):',
      '- permissions, each with why it is needed:',
      '- new permissions or trust level since the last version (maintainers review these by hand):',
      ''
    ].join('\n')
    await clone(canonical(registryIndex), template)
    const r = await runAt(args({ dryRun: true }))
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    const text = r.body.pullRequest as string
    expect(text).toContain('## Plugin')
    expect(text).toContain('- id and version: astera-hello-panel 0.1.0')
    expect(text).toContain('- trust level (restricted-ui, declarative, trusted): restricted-ui')
    expect(text).toMatch(/- permissions, each with why it is needed:\n {2}- commands\.register: /)
  })

  // Final review I6: drafts in the plugin folder would ride in its next package, so they go beside the package
  it('writes the drafts beside the package when it runs inside the plugin folder, and refuses an --out-dir inside it', async () => {
    await clone()
    const inside = (args: Record<string, unknown>) =>
      pluginRegistryCommand({ cmd: 'plugins-publish', args, cwd: path.join(dir, 'hello'), version: '1.6.0', now: () => NOW })
    const r = await inside({ path: '.', artifactUrl: ARTIFACT, publisher: 'example', registry: '../registry' })
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    expect(r.body).toMatchObject({ patch: path.join(dir, 'registry.patch'), pullRequest: path.join(dir, 'pull-request.md') })
    expect((await fs.readdir(path.join(dir, 'hello'))).filter((n) => /registry\.patch|pull-request\.md/.test(n))).toEqual([])
    const refused = await inside({ path: '.', artifactUrl: ARTIFACT, publisher: 'example', registry: '../registry', outDir: 'drafts' })
    expect(refused).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS', message: expect.stringMatching(/--out-dir[\s\S]*plugin folder/) } })
  })

  // Final review minor: the package is not written into the clone either
  it('publish --registry refuses an --out inside the clone', async () => {
    await clone()
    const r = await runAt(args({ out: 'registry/p.tgz' }))
    expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS', message: expect.stringMatching(/--out[\s\S]*registry clone/) } })
  })

  // Final review minor: the next steps end at the pull request, with paths quoted as a shell takes them
  it('names the pull request as the last step, quoting paths without escapes', async () => {
    await clone()
    const r = await runAt(args({ outDir: 'out' }))
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    const next = r.body.next as string[]
    expect(next[0]).toBe(`git -C "${path.join(dir, 'registry')}" apply "${path.join(dir, 'out', 'registry.patch')}"`)
    expect(next.at(-1)).toMatch(/pull request[\s\S]*pull-request\.md/)
  })

  it('publish carries the warnings pack gives, with or without --registry', async () => {
    await clone()
    await fs.rm(path.join(dir, 'hello', 'LICENSE'))
    const plain = await runAt({ path: 'hello', artifactUrl: ARTIFACT, publisher: 'example' })
    expect(plain).toMatchObject({ ok: true, body: { warnings: [{ code: 'LICENSE_FILE_MISSING' }] } })
    const dry = await runAt(args({ dryRun: true }))
    expect(dry).toMatchObject({ ok: true, body: { warnings: [{ code: 'LICENSE_FILE_MISSING' }] } })
  })
})
