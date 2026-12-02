import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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

  it('names each problem of an index it cannot read', async () => {
    await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify({ schemaVersion: 1, sequence: 0, expires: 'x', plugins: [] }))
    const r = await run('plugins-registry-validate', { path: 'index.json' })
    expect(r.ok === false && r.error.message).toBe('index.json has problems: sequence must be a whole number of 1 or more; expires must be a date and time')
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
    expect(await okAt('plugins-registry-stamp', { path: 'index.json', previous: 'deployed.json' })).toEqual({ sequence: 5, generatedAt: '2027-01-01T00:00:00Z', expires: '2027-04-01T00:00:00Z' })
    const text = await fs.readFile(path.join(dir, 'index.json'), 'utf8')
    expect(JSON.parse(text)).toMatchObject({ sequence: 5, generatedAt: '2027-01-01T00:00:00Z', expires: '2027-04-01T00:00:00Z' })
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
