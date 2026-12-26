// The Host package's SBOM (release checks design §5.8), from a made tree and a made lock file; the real one is written
// and checked against the real tree by scripts/host-package-linux.mjs, which fails when a shipped package is not in it.
import { describe, it, expect, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { sbomOf, sbomProblems, shippedPackages } from './host-package-sbom.mjs'

const dirs = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
const tree = (packages) => {
  const dir = mkdtempSync(join(tmpdir(), 'astera-sbom-'))
  dirs.push(dir)
  for (const [rel, json] of Object.entries(packages)) {
    const f = join(dir, ...rel.split('/'), 'package.json')
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(f, JSON.stringify(json))
  }
  return dir
}
const ZERO = Buffer.alloc(64).toString('base64')
const lock = {
  packages: {
    '': { name: 'astera' },
    'node_modules/ws': { version: '8.1.0', resolved: 'https://registry.npmjs.org/ws/-/ws-8.1.0.tgz', integrity: `sha512-${ZERO}` },
    'node_modules/a/node_modules/ws': { version: '7.0.0', resolved: 'https://registry.npmjs.org/ws/-/ws-7.0.0.tgz', integrity: `sha512-${ZERO}` },
    'node_modules/zod': { version: '4.6.7', resolved: 'https://registry.npmjs.org/zod/-/zod-4.6.7.tgz', integrity: `sha512-${ZERO}`, license: 'MIT' }
  }
}
const shipped = () =>
  shippedPackages(
    tree({
      ws: { name: 'ws', version: '8.1.0', license: 'MIT' },
      a: { name: 'a', version: '1.0.0', license: 'SEE LICENSE IN LICENSE.md' },
      'a/node_modules/ws': { name: 'ws', version: '7.0.0', license: '(MIT OR Apache-2.0)' },
      '@s/b': { name: '@s/b', version: '2.0.0' }
    })
  )
const doc = (over = {}) =>
  sbomOf({
    version: '1.5.12',
    node: { version: '24.15.0', url: 'https://nodejs.org/dist/v24.15.0/node-v24.15.0-linux-x64.tar.xz', sha256: 'ab'.repeat(32) },
    shipped: shipped(),
    bundled: ['zod@4.6.7', 'ws@8.1.0'],
    lock,
    created: '2026-12-26T00:00:00Z',
    ...over
  })
const named = (d, name) => d.packages.filter((p) => p.name === name)

describe('shippedPackages', () => {
  it('finds every package folder, scoped and nested ones, and nothing under a package that is not one', () => {
    expect(shipped().map((p) => [p.path, p.name, p.version]).sort()).toEqual([
      ['@s/b', '@s/b', '2.0.0'],
      ['a', 'a', '1.0.0'],
      ['a/node_modules/ws', 'ws', '7.0.0'],
      ['ws', 'ws', '8.1.0']
    ])
  })
})

describe('sbomOf', () => {
  it('is an SPDX 2.3 document that describes the package and says it contains each other one', () => {
    const d = doc()
    expect(d).toMatchObject({ spdxVersion: 'SPDX-2.3', dataLicense: 'CC0-1.0', SPDXID: 'SPDXRef-DOCUMENT', name: 'astera-host-1.5.12-linux-x64' })
    expect(d.creationInfo.created).toBe('2026-12-26T00:00:00Z')
    const root = named(d, 'astera-host')[0]
    expect(root).toMatchObject({ versionInfo: '1.5.12', licenseDeclared: 'Apache-2.0', filesAnalyzed: false })
    expect(d.relationships).toContainEqual({ spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: root.SPDXID })
    for (const p of d.packages.filter((x) => x !== root))
      expect(d.relationships).toContainEqual({ spdxElementId: root.SPDXID, relationshipType: 'CONTAINS', relatedSpdxElement: p.SPDXID })
    const ids = d.packages.map((p) => p.SPDXID)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^SPDXRef-[A-Za-z0-9.-]+$/)
  })
  it('names Node with where it came from and the hash it is pinned to', () => {
    expect(named(doc(), 'node')).toEqual([
      expect.objectContaining({ versionInfo: '24.15.0', downloadLocation: 'https://nodejs.org/dist/v24.15.0/node-v24.15.0-linux-x64.tar.xz', checksums: [{ algorithm: 'SHA256', checksumValue: 'ab'.repeat(32) }] })
    ])
  })
  it('lists one name at two versions twice, and a package both shipped and compiled in once', () => {
    expect(named(doc(), 'ws').map((p) => p.versionInfo).sort()).toEqual(['7.0.0', '8.1.0'])
  })
  it('names a package only the bundles hold, with the lock file’s address, hash and licence', () => {
    expect(named(doc(), 'zod')).toEqual([
      expect.objectContaining({
        versionInfo: '4.6.7',
        downloadLocation: 'https://registry.npmjs.org/zod/-/zod-4.6.7.tgz',
        checksums: [{ algorithm: 'SHA512', checksumValue: '00'.repeat(64) }],
        licenseDeclared: 'MIT',
        externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: 'pkg:npm/zod@4.6.7' }]
      })
    ])
  })
  // patches/ changes a package after npm unpacked it, so its hash is of what was changed and not of what ships
  it('says of a package this repository patches that it does, by the patch’s name', () => {
    const d = doc({ patches: ['ws+8.1.0.patch', '@s+b+2.0.0.patch', 'a++ws+7.0.0.patch', 'gone+1.0.0.patch'] })
    const comments = d.packages.filter((p) => p.comment).map((p) => [p.name, p.versionInfo, p.comment])
    expect(comments.sort()).toEqual([
      ['@s/b', '2.0.0', 'Changed by patches/@s+b+2.0.0.patch of the Astera repository; the address and checksum are of the package before that'],
      ['ws', '7.0.0', 'Changed by patches/a++ws+7.0.0.patch of the Astera repository; the address and checksum are of the package before that'],
      ['ws', '8.1.0', 'Changed by patches/ws+8.1.0.patch of the Astera repository; the address and checksum are of the package before that']
    ])
  })
  it('asserts nothing it does not know: no lock entry, no licence, a licence that is a sentence', () => {
    const a = named(doc(), 'a')[0]
    expect(a).toMatchObject({ downloadLocation: 'NOASSERTION', licenseDeclared: 'NOASSERTION' })
    expect(a).not.toHaveProperty('checksums')
    const b = named(doc(), '@s/b')[0]
    expect(b.licenseDeclared).toBe('NOASSERTION')
    expect(b.externalRefs[0].referenceLocator).toBe('pkg:npm/%40s/b@2.0.0')
    expect(named(doc(), 'ws').find((p) => p.versionInfo === '7.0.0').licenseDeclared).toBe('(MIT OR Apache-2.0)')
  })
})

describe('sbomProblems', () => {
  it('is empty for a document that names everything the tree holds', () => {
    expect(sbomProblems(doc(), shipped())).toEqual([])
  })
  it('names a shipped package the document lacks, and one with no name or version', () => {
    const d = doc()
    d.packages = d.packages.filter((p) => p.name !== 'a')
    expect(sbomProblems(d, shipped())).toEqual(['a@1.0.0 (a) is in the package and not in the SBOM'])
    expect(sbomProblems(doc(), [...shipped(), { path: 'odd', name: undefined, version: undefined }])).toEqual(['odd has no name or no version in its package.json'])
  })
})
