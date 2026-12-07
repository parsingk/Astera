// PE-D part 2a: what a catalog says about an installed plugin (revoked, what to install instead, an update, or only a
// warning for another source), and the switch for checking it automatically.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CATALOG_WATCH_FILE, catalogFacts, fromCatalog, olderVersions, readAutoCheck, writeAutoCheck } from './catalogWatch'
import type { Catalog, CatalogVersion } from '../../core/plugins/catalog'
import type { PluginRecord } from './registry'

const URL_A = 'https://a.example/index.json'
const v = (version: string): CatalogVersion => ({ version, asteraRange: '>=1.0.0', artifactUrl: `x-${version}.tgz`, sha256: 'ab', sizeBytes: 1, permissions: [] })
const catalogWith = (revoked: { version: string; reason: string }[]): Catalog => ({
  sequence: 1,
  expires: Number.MAX_SAFE_INTEGER,
  plugins: [{ id: 'p', publisher: 'acme', name: 'P', category: 'development', trustLevel: 'trusted', versions: [v('1.0.0'), v('1.1.0'), v('1.2.0')] }],
  revoked: revoked.map((r) => ({ id: 'p', ...r })),
  unavailable: []
})
const fromA = (version: string, over: Partial<PluginRecord['source']> = {}): PluginRecord => ({
  id: 'p',
  version,
  folder: 'p',
  enabled: true,
  granted: [],
  installedAt: 1,
  source: { kind: 'catalog', id: 'p', version, sha256: 'ab', url: `x-${version}.tgz`, index: URL_A, publisher: 'acme', ...over } as PluginRecord['source']
})
const npmInstall = (version: string): PluginRecord => ({ ...fromA(version), source: { kind: 'npm', spec: 'p', version } })
const HOST = '1.5.0'
const PLAT = { os: 'win32', arch: 'x64' }

describe('the automatic check switch', () => {
  let root: string
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'catalog-watch-'))
  })
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  it('is on until it is turned off, and survives a damaged file', async () => {
    expect(await readAutoCheck(root)).toBe(true)
    await writeAutoCheck(root, false)
    expect(await readAutoCheck(root)).toBe(false)
    await writeAutoCheck(root, true)
    expect(await readAutoCheck(root)).toBe(true)
    await fs.writeFile(path.join(root, CATALOG_WATCH_FILE), 'not json')
    expect(await readAutoCheck(root)).toBe(true)
  })
})

describe('fromCatalog', () => {
  it('an install is from the catalog when its index and publisher match, or are unknown', () => {
    expect(fromCatalog(fromA('1.0.0').source, URL_A, 'acme')).toBe(true)
    expect(fromCatalog(fromA('1.0.0', { index: 'https://b.example/index.json' }).source, URL_A, 'acme')).toBe(false)
    expect(fromCatalog(fromA('1.0.0', { publisher: 'other' }).source, URL_A, 'acme')).toBe(false)
    expect(fromCatalog(fromA('1.0.0', { index: undefined, publisher: undefined }).source, URL_A, 'acme')).toBe(true)
    expect(fromCatalog(npmInstall('1.0.0').source, URL_A, 'acme')).toBe(false)
  })
})

describe('catalogFacts', () => {
  const at = (catalog: Catalog, expired = false) => ({ catalog, expired, url: URL_A })

  it('a revoked version from this catalog says so, and offers only a newer one', () => {
    expect(catalogFacts(fromA('1.1.0'), at(catalogWith([{ version: '1.1.0', reason: 'leaks a token' }])), HOST, PLAT)).toEqual({
      revoked: 'leaks a token',
      replacement: { version: '1.2.0' }
    })
    expect(catalogFacts(fromA('1.2.0'), at(catalogWith([{ version: '1.2.0', reason: 'leaks a token' }])), HOST, PLAT)).toEqual({ revoked: 'leaks a token' })
  })

  // Review Focus 2
  it('a newer compatible version is an update; an expired index offers none but still revokes', () => {
    expect(catalogFacts(fromA('1.0.0'), at(catalogWith([])), HOST, PLAT)).toEqual({ update: { version: '1.2.0' } })
    expect(catalogFacts(fromA('1.0.0'), at(catalogWith([]), true), HOST, PLAT)).toEqual({})
    expect(catalogFacts(fromA('1.0.0'), at(catalogWith([{ version: '1.0.0', reason: 'bad' }]), true), HOST, PLAT)).toEqual({ revoked: 'bad' })
    expect(catalogFacts(fromA('1.2.0'), at(catalogWith([])), HOST, PLAT)).toEqual({})
  })

  // Review Focus 3
  it('another source gets only a warning', () => {
    const revoking = at(catalogWith([{ version: '1.1.0', reason: 'leaks a token' }]))
    expect(catalogFacts(npmInstall('1.1.0'), revoking, HOST, PLAT)).toEqual({ catalogRevoked: 'leaks a token' })
    expect(catalogFacts(fromA('1.1.0', { index: 'https://b.example/index.json' }), revoking, HOST, PLAT)).toEqual({ catalogRevoked: 'leaks a token' })
    expect(catalogFacts(npmInstall('1.0.0'), revoking, HOST, PLAT)).toEqual({})
  })

  it('says nothing without a verified index', () => {
    expect(catalogFacts(fromA('1.0.0'), { catalog: null, url: URL_A }, HOST, PLAT)).toEqual({})
  })

  // PE-J design §2: a deprecation reaches an install from this catalog, with the replacement's name when it lists it
  const deprecating = (deprecated: Catalog['plugins'][number]['deprecated']): Catalog => {
    const c = catalogWith([])
    return { ...c, plugins: [{ ...c.plugins[0], deprecated }, { id: 'q', publisher: 'acme', name: 'Q Panel', category: 'development', trustLevel: 'trusted', versions: [v('1.0.0')] }] }
  }

  it('says an install from this catalog is deprecated, with why and what replaces it', () => {
    expect(catalogFacts(fromA('1.2.0'), at(deprecating({ reason: 'Use q', replacement: 'q' })), HOST, PLAT)).toEqual({ deprecated: { reason: 'Use q', replacement: 'q', replacementName: 'Q Panel' } })
    expect(catalogFacts(fromA('1.0.0'), at(deprecating({ reason: 'Gone' })), HOST, PLAT)).toEqual({ update: { version: '1.2.0' }, deprecated: { reason: 'Gone' } })
  })

  // Review Focus 3: a fork installed from a file or another catalog under the same id is not the deprecated plugin
  it('says nothing of a deprecation to an install from elsewhere with the same id', () => {
    expect(catalogFacts(npmInstall('1.2.0'), at(deprecating({ reason: 'Use q', replacement: 'q' })), HOST, PLAT)).toEqual({})
    expect(catalogFacts({ ...fromA('1.2.0'), source: { kind: 'file', path: 'p.tgz', sha256: 'ab' } }, at(deprecating({ reason: 'Use q' })), HOST, PLAT)).toEqual({})
    expect(catalogFacts(fromA('1.2.0', { index: 'https://b.example/index.json' }), at(deprecating({ reason: 'Use q' })), HOST, PLAT)).toEqual({})
  })
})

// PE-D part 2b: the versions an install from this catalog can go back to
describe('olderVersions', () => {
  it('older versions are lower, compatible, not revoked, newest first, and only for this catalog', () => {
    const c = catalogWith([{ version: '1.1.0', reason: 'leaks a token' }])
    c.plugins[0].versions.push(v('1.3.0'), { ...v('0.9.0'), asteraRange: '>=9.0.0' }, v('0.8.0'))
    expect(olderVersions(fromA('1.2.0'), { catalog: c, url: URL_A }, HOST, PLAT)).toEqual(['1.0.0', '0.8.0'])
    expect(olderVersions(fromA('1.2.0', { index: 'https://b.example/index.json' }), { catalog: c, url: URL_A }, HOST, PLAT)).toEqual([])
    expect(olderVersions(fromA('1.2.0'), { catalog: c, url: URL_A, expired: true }, HOST, PLAT)).toEqual([])
    expect(olderVersions(npmInstall('1.2.0'), { catalog: c, url: URL_A }, HOST, PLAT)).toEqual([])
    expect(olderVersions(fromA('1.2.0'), { catalog: null, url: URL_A }, HOST, PLAT)).toEqual([])
  })
})

// PE-E part 1: a version only another platform runs is never offered here
describe('platforms', () => {
  const at = (c: Catalog) => ({ catalog: c, url: URL_A })
  const linuxOnly = (version: string): CatalogVersion => ({ ...v(version), platforms: [{ os: 'linux', arch: 'x64' }] })
  const withVersions = (versions: CatalogVersion[]): Catalog => ({ ...catalogWith([]), plugins: [{ ...catalogWith([]).plugins[0], versions }] })

  it('no update is offered for a version only another platform runs', () => {
    expect(catalogFacts(fromA('1.0.0'), at(withVersions([v('1.0.0'), linuxOnly('1.1.0')])), HOST, PLAT)).toEqual({})
    expect(catalogFacts(fromA('1.0.0'), at(withVersions([v('1.0.0'), linuxOnly('1.1.0')])), HOST, { os: 'linux', arch: 'x64' })).toEqual({ update: { version: '1.1.0' } })
  })

  it('olderVersions leaves out another platform’s version', () => {
    expect(olderVersions(fromA('1.2.0'), at(withVersions([v('1.0.0'), linuxOnly('1.1.0'), v('1.2.0')])), HOST, PLAT)).toEqual(['1.0.0'])
  })
})
