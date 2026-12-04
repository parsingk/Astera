// PE-E part 2 (spec §6.2): what a verified snapshot of the catalog holds for astera.run, built from the index the Host's
// own store verified, and the words the site shows for trust levels, permissions and categories.
import { describe, it, expect } from 'vitest'
import { t } from '../core/i18n'
import type { Catalog, CatalogEntry, CatalogVersion } from '../core/plugins/catalog'
import { buildSnapshot, imageSize, snapshotWords } from './registrySnapshot'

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
