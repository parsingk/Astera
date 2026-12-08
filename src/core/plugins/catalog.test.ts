import { describe, it, expect } from 'vitest'
import { CATALOG_ARTIFACT_MAX_BYTES, compareVersions, entryMismatch, generatedAtProblem, isExpired, isRevoked, latestCompatible, officialProblems, parseCatalog, publisherProblems, runsOn, type Catalog, type CatalogEntry } from './catalog'
import type { PluginManifest } from './manifest'

const SHA = 'a'.repeat(64)
const version = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: '0.1.0',
  asteraRange: '>=1.5.0 <2.0.0',
  artifactUrl: 'https://example.invalid/hello-0.1.0.tgz',
  sha256: SHA,
  sizeBytes: 1024,
  permissions: ['commands.register', 'panels.register'],
  releaseNotes: 'First',
  ...over
})
const plugin = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'astera-hello-panel',
  publisher: 'example',
  name: 'Hello Panel',
  category: 'development',
  trustLevel: 'restricted-ui',
  license: 'Apache-2.0',
  sourceUrl: 'https://example.invalid/hello',
  versions: [version()],
  ...over
})
const index = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ schemaVersion: 1, sequence: 3, expires: '2027-01-01T00:00:00Z', plugins: [plugin()], ...over })
const ok = (text: string): Catalog => {
  const r = parseCatalog(text)
  if (!r.ok) throw new Error(r.problems.join('; '))
  return r.catalog
}
const problems = (text: string): string[] => {
  const r = parseCatalog(text)
  if (r.ok) throw new Error('expected problems')
  return r.problems
}

// Phase 4 (spec M2): the signed index's contents, read by the same rules in the Host, the CLI and the app
describe('parseCatalog', () => {
  it('reads an index of plugins, each with exact versions', () => {
    const c = ok(index())
    expect(c.sequence).toBe(3)
    expect(c.expires).toBe(Date.parse('2027-01-01T00:00:00Z'))
    expect(c.plugins[0]).toMatchObject({ id: 'astera-hello-panel', publisher: 'example', name: 'Hello Panel', category: 'development', trustLevel: 'restricted-ui' })
    expect(c.plugins[0].versions[0]).toMatchObject({ version: '0.1.0', sha256: SHA, sizeBytes: 1024, permissions: ['commands.register', 'panels.register'] })
    expect(c.revoked).toEqual([])
  })

  it('refuses what is not an index this Astera reads', () => {
    expect(problems('not json')).toEqual(['the index is not JSON'])
    expect(problems(index({ schemaVersion: 2 }))).toContain('schemaVersion 2 is not one this Astera reads (1)')
    expect(problems(index({ sequence: 0 }))).toContain('sequence must be a whole number of 1 or more')
    expect(problems(index({ expires: 'soon' }))).toContain('expires must be a date and time')
  })

  it('refuses a plugin entry with a bad id, category, trust level or address, and a repeated id', () => {
    expect(problems(index({ plugins: [plugin({ id: 'Bad Id' })] })).some((p) => p.startsWith('plugins: Bad Id'))).toBe(true)
    expect(problems(index({ plugins: [plugin({ category: 5 })] }))).toContain('plugins: astera-hello-panel: category 5 is not one of development, agents, devops, themes, quality')
    expect(problems(index({ plugins: [plugin({ trustLevel: 'Not A Word' })] }))).toContain('plugins: astera-hello-panel: trustLevel Not A Word is not one of trusted, restricted-ui, declarative')
    expect(problems(index({ plugins: [plugin({ sourceUrl: 'http://example.invalid/x' })] }))).toContain('plugins: astera-hello-panel: sourceUrl must be an https address')
    expect(problems(index({ plugins: [plugin(), plugin()] }))).toContain('plugins names astera-hello-panel twice')
  })

  it('refuses a version that is not an exact, https, hashed and sized artifact, and a repeated version', () => {
    const at = (v: Record<string, unknown>): string[] => problems(index({ plugins: [plugin({ versions: [version(v)] })] }))
    expect(at({ version: 'latest' })).toContain('plugins: astera-hello-panel: version latest is not a semver version')
    expect(at({ artifactUrl: 'http://example.invalid/x.tgz' })).toContain('plugins: astera-hello-panel 0.1.0: artifactUrl must be an https address or a path beside the index')
    for (const bad of ['../x.tgz', 'a/../../x.tgz', '/abs/x.tgz', 'C:/x.tgz', 'file:///x.tgz', 'a\\x.tgz'])
      expect(at({ artifactUrl: bad }), bad).toContain('plugins: astera-hello-panel 0.1.0: artifactUrl must be an https address or a path beside the index')
    expect(at({ sha256: 'abc' })).toContain('plugins: astera-hello-panel 0.1.0: sha256 must be 64 lower-case hex characters')
    expect(at({ sizeBytes: CATALOG_ARTIFACT_MAX_BYTES + 1 })).toContain(`plugins: astera-hello-panel 0.1.0: sizeBytes must be a whole number from 1 to ${CATALOG_ARTIFACT_MAX_BYTES}`)
    expect(at({ asteraRange: '^1.5.0' })).toContain('plugins: astera-hello-panel 0.1.0: asteraRange ^1.5.0 is not a range Astera reads')
    expect(at({ permissions: 'all' })).toContain('plugins: astera-hello-panel 0.1.0: permissions must be a list of names')
    expect(problems(index({ plugins: [plugin({ versions: [version(), version()] })] }))).toContain('plugins: astera-hello-panel names version 0.1.0 twice')
  })

  // A static registry keeps its artifacts beside its index: a path resolved against the index's own address
  it('takes an artifact path beside the index', () => {
    expect(ok(index({ plugins: [plugin({ versions: [version({ artifactUrl: 'artifacts/hello-0.1.0.tgz' })] })] })).plugins[0].versions[0].artifactUrl).toBe('artifacts/hello-0.1.0.tgz')
  })

  it('reads revocations of one version or of every version', () => {
    const c = ok(index({ revoked: [{ id: 'astera-hello-panel', version: '0.1.0', reason: 'leaks a token' }, { id: 'astera-bad', version: '*', reason: 'malware' }] }))
    expect(isRevoked(c, 'astera-hello-panel', '0.1.0')).toBe('leaks a token')
    expect(isRevoked(c, 'astera-hello-panel', '0.2.0')).toBeNull()
    expect(isRevoked(c, 'astera-bad', '9.9.9')).toBe('malware')
    expect(problems(index({ revoked: [{ id: 'x', version: 'soon', reason: 'r' }] }))).toContain('revoked: x: version soon must be a semver version or *')
  })
})

describe('latestCompatible', () => {
  const entry = (versions: Record<string, unknown>[]): CatalogEntry => ok(index({ plugins: [plugin({ versions })] })).plugins[0]
  const ANY = { os: 'linux', arch: 'x64' }
  it('picks the highest version this Astera runs, never a revoked one', () => {
    const e = entry([version({ version: '0.1.0' }), version({ version: '0.3.0', asteraRange: '>=1.9.0' }), version({ version: '0.2.0' })])
    expect(latestCompatible(e, '1.5.5', () => null, ANY)?.version).toBe('0.2.0')
    expect(latestCompatible(e, '1.9.0', () => null, ANY)?.version).toBe('0.3.0')
    expect(latestCompatible(e, '1.5.5', (v) => (v === '0.2.0' ? 'bad' : null), ANY)?.version).toBe('0.1.0')
    expect(latestCompatible(e, '1.0.0', () => null, ANY)).toBeNull()
  })
})

// PE-E part 1: where a version runs decides what is offered, and an entry's docs and screenshots are read for display
describe('platforms, docs and screenshots', () => {
  const WIN = { os: 'win32', arch: 'x64' }
  const entry = (versions: Record<string, unknown>[]): CatalogEntry => ok(index({ plugins: [plugin({ versions })] })).plugins[0]

  it('runsOn reads platforms', () => {
    expect(runsOn({}, WIN)).toBe(true)
    expect(runsOn({ platforms: [{ os: 'win32', arch: 'x64' }] }, WIN)).toBe(true)
    expect(runsOn({ platforms: [{ os: 'linux', arch: 'x64' }, { os: 'win32', arch: 'arm64' }] }, WIN)).toBe(false)
  })

  it('latestCompatible skips a version for another platform', () => {
    const e = entry([version({ version: '1.0.0' }), version({ version: '1.1.0', platforms: [{ os: 'linux', arch: 'x64' }] })])
    expect(latestCompatible(e, '1.5.5', () => null, WIN)?.version).toBe('1.0.0')
    expect(latestCompatible(e, '1.5.5', () => null, { os: 'linux', arch: 'x64' })?.version).toBe('1.1.0')
  })

  it('reads docsUrl and screenshots, and drops a malformed one without refusing the index', () => {
    const shot = { path: 'shots/hello.png', sha256: SHA, alt: 'The Hello panel open beside a project' }
    const good = ok(index({ plugins: [plugin({ docsUrl: 'https://example.invalid/docs', screenshots: [shot, { ...shot, path: 'shots/b.webp' }] })] })).plugins[0]
    expect(good.docsUrl).toBe('https://example.invalid/docs')
    expect(good.screenshots).toEqual([shot, { ...shot, path: 'shots/b.webp' }])
    const bad: Record<string, unknown>[] = [
      { docsUrl: 'http://example.invalid/docs' },
      { screenshots: [{ ...shot, path: '../outside.png' }] },
      { screenshots: [{ ...shot, path: 'shots/a.gif' }] },
      { screenshots: [{ ...shot, sha256: 'abc' }] },
      { screenshots: [{ ...shot, alt: 'x'.repeat(201) }] },
      { screenshots: [{ ...shot, alt: '' }] },
      { screenshots: Array.from({ length: 7 }, (_, i) => ({ ...shot, path: `shots/${i}.png` })) },
      { screenshots: 'shots/a.png' }
    ]
    for (const over of bad) {
      const c = ok(index({ plugins: [plugin(over)], revoked: [{ id: 'astera-hello-panel', version: '0.0.1', reason: 'r' }] }))
      const field = Object.keys(over)[0] as 'docsUrl' | 'screenshots'
      expect(c.plugins[0][field], JSON.stringify(over)).toBeUndefined()
      expect(c.plugins[0].versions).toHaveLength(1)
      expect(c.revoked).toHaveLength(1)
    }
  })
})

// The person, 2026-12-08: the catalog's cards drew the puzzle for every plugin not installed. An entry may name the icon
// of its sidebar view, from Astera's own set; read like docsUrl, so a name this Astera does not have is dropped for the
// entry (the card draws the puzzle) and never refuses the index
describe('an entry’s icon', () => {
  it('reads an icon that names one of Astera’s own, and drops any other without refusing the index', () => {
    expect(ok(index({ plugins: [plugin({ icon: 'database' })] })).plugins[0].icon).toBe('database')
    expect('icon' in ok(index()).plugins[0]).toBe(false)
    for (const icon of ['not-an-icon', 'Database', '', 3, { name: 'database' }, ['database']]) {
      const c = ok(index({ plugins: [plugin({ icon })], revoked: [{ id: 'astera-hello-panel', version: '0.0.1', reason: 'r' }] }))
      expect(c.plugins[0].icon, JSON.stringify(icon)).toBeUndefined()
      expect(c.plugins[0].versions).toHaveLength(1)
      expect(c.revoked).toHaveLength(1)
    }
  })
})

// PE-J (design §2): an entry may say it is no longer maintained, with why and what replaces it; read like docsUrl, so a
// value this Astera cannot read is dropped for the entry and never refuses the index
describe('deprecated entries (PE-J)', () => {
  const two = (a: Record<string, unknown>): string => index({ plugins: [plugin({ id: 'a', ...a }), plugin({ id: 'b' })] })

  it('reads a deprecated entry with its reason and a replacement in the same index', () => {
    expect(ok(two({ deprecated: { reason: 'Use b', replacement: 'b' } })).plugins[0].deprecated).toEqual({ reason: 'Use b', replacement: 'b' })
  })

  it('drops a replacement the index does not list, or the entry itself, and keeps the reason', () => {
    expect(ok(two({ deprecated: { reason: 'Use b', replacement: 'zzz' } })).plugins[0].deprecated).toEqual({ reason: 'Use b' })
    expect(ok(two({ deprecated: { reason: 'Use b', replacement: 'a' } })).plugins[0].deprecated).toEqual({ reason: 'Use b' })
  })

  // PE-J final review M7: how an Astera from before a field reads an index that has it (v1.5.6 has no key list either)
  it('leaves alone an entry field this Astera does not know, keeping the entry', () => {
    const e = ok(index({ plugins: [plugin({ id: 'a', laterField: { anything: [1, 2] } })] })).plugins[0]
    expect(e.id).toBe('a')
    expect('laterField' in e).toBe(false)
  })

  // Review Focus 1: an index from a later Astera with a shape this one cannot read
  it('drops a deprecated value it cannot read and keeps the entry installable', () => {
    for (const deprecated of [{ reason: { text: 'x' } }, ['x'], { reason: '' }, { reason: 'x'.repeat(201) }, { reason: `bad${String.fromCharCode(7)}` }, 'x']) {
      const r = parseCatalog(index({ plugins: [plugin({ id: 'a', deprecated }), plugin({ id: 'b' })], revoked: [{ id: 'b', version: '0.1.0', reason: 'broken' }] }))
      expect(r.ok, JSON.stringify(deprecated)).toBe(true)
      if (!r.ok) continue
      expect(r.catalog.plugins.map((p) => p.id)).toEqual(['a', 'b'])
      expect(r.catalog.plugins[0].deprecated).toBeUndefined()
      expect(r.catalog.revoked).toEqual([{ id: 'b', version: '0.1.0', reason: 'broken' }])
    }
  })
})

describe('isExpired', () => {
  it('says an index past its expiry is expired', () => {
    const c = ok(index())
    expect(isExpired(c, Date.parse('2026-12-31T00:00:00Z'))).toBe(false)
    expect(isExpired(c, Date.parse('2027-01-02T00:00:00Z'))).toBe(true)
  })
})

describe('entryMismatch', () => {
  const c = ok(index())
  const e = c.plugins[0]
  const v = e.versions[0]
  const manifest = (over: Partial<PluginManifest> = {}): PluginManifest =>
    ({ id: 'astera-hello-panel', name: 'astera-hello-panel', displayName: 'Hello', version: '0.1.0', apiVersion: '2', capabilities: [], permissions: ['commands.register'], contributes: { commands: [], panels: [] }, trust: 'restricted-ui', settings: [], ...over }) as PluginManifest

  it('takes a package that is the entry: same id, version and trust, asking for no more than it lists', () => {
    expect(entryMismatch(manifest(), e, v)).toBeNull()
  })

  it('names what differs', () => {
    expect(entryMismatch(manifest({ id: 'other' }), e, v)).toBe('the package is other, the catalog lists astera-hello-panel')
    expect(entryMismatch(manifest({ version: '0.1.1' }), e, v)).toBe('the package is version 0.1.1, the catalog lists 0.1.0')
    expect(entryMismatch(manifest({ trust: 'trusted' }), e, v)).toBe('the package is trusted, the catalog lists it as restricted-ui')
    expect(entryMismatch(manifest({ permissions: ['commands.register', 'workspace.read'] }), e, v)).toBe('the package asks for workspace.read, which the catalog does not list')
  })

  // PE-C: the version's Plugin API is checked at install, as its id and version are
  it('refuses a package whose Plugin API is not the one the version lists', () => {
    expect(entryMismatch(manifest({ apiVersion: '1' }), e, { ...v, apiVersion: '2' })).toBe('the package speaks Plugin API 1, the catalog lists 2')
    expect(entryMismatch(manifest({ apiVersion: '2' }), e, { ...v, apiVersion: '2' })).toBeNull()
    expect(entryMismatch(manifest({ apiVersion: '1' }), e, v)).toBeNull()
  })
})

// Phase 4 final review m6, m7
describe('catalog final review fixes', () => {
  it('orders prereleases by their numeric parts, as semver does', () => {
    expect(compareVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBe(1)
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')).toBe(-1)
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1)
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBe(-1)
    expect(compareVersions('1.0.0-beta', '1.0.0-alpha')).toBe(1)
  })

  it('refuses release notes holding a control or direction-changing character, keeping line breaks', () => {
    expect(ok(index({ plugins: [plugin({ versions: [version({ releaseNotes: 'Fixes\n- a\n- b' })] })] })).plugins[0].versions[0].releaseNotes).toBe('Fixes\n- a\n- b')
    expect(problems(index({ plugins: [plugin({ versions: [version({ releaseNotes: 'safe\u202eevil' })] })] }))).toContain(
      'plugins: astera-hello-panel 0.1.0: releaseNotes must be text of at most 2000 characters, with no control or direction-changing character'
    )
  })

  it('refuses a sequence past the safest whole number', () => {
    expect(problems(index({ sequence: 1e300 }))).toContain('sequence must be a whole number of 1 or more')
  })
})

// PE-C (trust root design, schema additions): fields the spec asks for, mapped onto schemaVersion 1
describe('the index, PE-C additions', () => {
  const DAY = 86_400_000
  const GEN = Date.parse('2026-12-01T00:00:00Z')

  it('refuses an index that names a key twice', () => {
    const text = index().replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1')
    expect(problems(text).join(' ')).toContain('appears twice')
  })

  it('reads generatedAt, official, tags, publishers, platforms and apiVersion', () => {
    const c = ok(
      index({
        generatedAt: '2026-12-01T00:00:00Z',
        publishers: [{ id: 'example', name: 'Example', ids: ['astera-hello-panel', '@example/*'] }],
        plugins: [plugin({ official: true, tags: ['panel', 'hello-world'], versions: [version({ apiVersion: '2', platforms: [{ os: 'win32', arch: 'x64' }] })] })]
      })
    )
    expect(c.generatedAt).toBe(GEN)
    expect(c.publishers).toEqual([{ id: 'example', name: 'Example', ids: ['astera-hello-panel', '@example/*'] }])
    expect(c.plugins[0].official).toBe(true)
    expect(c.plugins[0].tags).toEqual(['panel', 'hello-world'])
    expect(c.plugins[0].versions[0].apiVersion).toBe('2')
    expect(c.plugins[0].versions[0].platforms).toEqual([{ os: 'win32', arch: 'x64' }])
    expect(c.unavailable).toEqual([])
  })

  // Final review m9: tags are for search only; a list a later Astera may allow (more, or longer) must not stop an older
  // one reading the index and its revocations
  it('ignores a tags list this Astera does not read, keeping the entry and the index', () => {
    for (const tags of [['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], ['Has Space'], ['x'.repeat(25)], 'panel']) {
      const c = ok(index({ plugins: [plugin({ tags })], revoked: [{ id: 'astera-hello-panel', version: '0.0.1', reason: 'r' }] }))
      expect(c.plugins[0].tags, JSON.stringify(tags)).toBeUndefined()
      expect(c.revoked).toHaveLength(1)
    }
  })

  it('refuses a malformed publishers list, official flag or platform', () => {
    expect(problems(index({ publishers: [{ id: 'Bad', name: 'x', ids: [] }] })).join(' ')).toContain('publishers')
    expect(problems(index({ publishers: [{ id: 'example', name: 'x', ids: ['Not A Name'] }] })).join(' ')).toContain('publishers')
    expect(problems(index({ plugins: [plugin({ official: 'yes' })] })).join(' ')).toContain('official')
    expect(problems(index({ plugins: [plugin({ versions: [version({ platforms: [{ os: 5, arch: 'x64' }] })] })] })).join(' ')).toContain('platforms')
  })

  it('makes an entry with an unknown category or trust level unavailable, keeping the rest and revoked[]', () => {
    const c = ok(
      index({
        plugins: [plugin({ id: 'a-plugin', category: 'games' }), plugin({ id: 'b-plugin' }), plugin({ id: 'c-plugin', trustLevel: 'sandboxed' })],
        revoked: [{ id: 'a-plugin', version: '*', reason: 'r' }]
      })
    )
    expect(c.plugins.map((p) => p.id)).toEqual(['b-plugin'])
    expect(c.unavailable).toEqual([
      { id: 'a-plugin', reason: 'needs a newer Astera (category games)' },
      { id: 'c-plugin', reason: 'needs a newer Astera (trustLevel sandboxed)' }
    ])
    expect(isRevoked(c, 'a-plugin', '0.1.0')).toBe('r')
  })

  it('makes a version with an unknown apiVersion or platform unavailable', () => {
    const c = ok(
      index({
        plugins: [
          plugin({
            versions: [version({ version: '1.0.0', apiVersion: '9' }), version({ version: '1.1.0', platforms: [{ os: 'plan9', arch: 'x64' }] }), version({ version: '1.2.0' })]
          })
        ]
      })
    )
    expect(c.plugins[0].versions.map((v) => v.version)).toEqual(['1.2.0'])
    expect(c.unavailable).toEqual([
      { id: 'astera-hello-panel', version: '1.0.0', reason: 'needs a newer Astera (apiVersion 9)' },
      { id: 'astera-hello-panel', version: '1.1.0', reason: 'needs a newer Astera (platform plan9/x64)' }
    ])
  })

  it('keeps an entry whose every version is unavailable, with none offered', () => {
    const c = ok(index({ plugins: [plugin({ versions: [version({ apiVersion: '9' })] })] }))
    expect(c.plugins[0].versions).toEqual([])
    expect(latestCompatible(c.plugins[0], '1.6.0', () => null, { os: 'linux', arch: 'x64' })).toBeNull()
  })

  it('still refuses the whole index for a structural problem in an entry it cannot use', () => {
    expect(problems(index({ plugins: [plugin({ category: 'games', versions: [version({ sha256: 'nope' })] }), plugin({ id: 'b-plugin' })] })).join(' ')).toContain('sha256')
  })

  it('generatedAtProblem refuses a generatedAt more than a day in the future', () => {
    expect(generatedAtProblem({ generatedAt: GEN + 25 * 3_600_000 }, GEN)).toContain('in the future')
    expect(generatedAtProblem({ generatedAt: GEN + 23 * 3_600_000 }, GEN)).toBeNull()
    expect(generatedAtProblem({}, GEN)).toBeNull()
  })

  it('officialProblems holds expires to 180 days after generatedAt (or now), and needs publishers', () => {
    const base = (over: Record<string, unknown>): Catalog =>
      ok(index({ generatedAt: '2026-12-01T00:00:00Z', publishers: [{ id: 'example', name: 'Example', ids: ['astera-hello-panel'] }], ...over }))
    expect(officialProblems(base({ expires: new Date(GEN + 180 * DAY).toISOString() }), GEN)).toEqual([])
    expect(officialProblems(base({ expires: new Date(GEN + 181 * DAY).toISOString() }), GEN).join(' ')).toContain('180 days')
    const noGen = ok(index({ expires: new Date(GEN + 181 * DAY).toISOString(), publishers: [{ id: 'example', name: 'Example', ids: ['astera-hello-panel'] }] }))
    expect(officialProblems(noGen, GEN).join(' ')).toContain('180 days')
    expect(officialProblems(base({ publishers: undefined, expires: new Date(GEN + DAY).toISOString() }), GEN).join(' ')).toContain('publishers')
  })

  it('publisherProblems: a scope covers its packages, an exact id only itself', () => {
    const at = (id: string, ids: string[]): string[] =>
      publisherProblems(ok(index({ publishers: [{ id: 'acme', name: 'Acme', ids }], plugins: [plugin({ id, publisher: 'acme' })] })))
    expect(at('@acme/x', ['@acme/*'])).toEqual([])
    expect(at('acme-x', ['@acme/*'])).toEqual(['acme-x is published as acme, whose ids do not include it'])
    expect(at('acme-x', ['acme-x'])).toEqual([])
    expect(at('acme-y', ['acme-x'])).toEqual(['acme-y is published as acme, whose ids do not include it'])
    expect(publisherProblems(ok(index({ publishers: [{ id: 'other', name: 'Other', ids: ['astera-hello-panel'] }] })))).toEqual([
      'astera-hello-panel is published as example, which the publishers list does not name'
    ])
    expect(publisherProblems(ok(index()))).toEqual(['the index lists no publishers'])
  })

  it('publisherProblems takes an empty publishers list for an index with no plugin yet', () => {
    expect(publisherProblems(ok(index({ publishers: [], plugins: [] })))).toEqual([])
    expect(publisherProblems(ok(index({ publishers: [] })))).toEqual(['astera-hello-panel is published as example, which the publishers list does not name'])
  })
})
