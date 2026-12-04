// A verified snapshot of the plugin catalog for astera.run (PE-E part 2, the person's decision 2): the maintainer's
// `astera plugins registry-snapshot` checks the catalog with the trust root built into Astera, as the Host does, and
// writes what the site's pages show. The site renders this file and never reads the signed index itself.
import { t, type MessageKey } from '../core/i18n'
import { CATALOG_CATEGORIES, compareVersions, isRevoked, type Catalog, type CatalogEntry, type CatalogVersion } from '../core/plugins/catalog'

export interface SnapshotVersion {
  version: string
  asteraRange: string
  apiVersion?: string
  platforms?: { os: string; arch: string }[]
  permissions: string[]
  releaseNotes?: string
  sha256: string
  sizeBytes: number
}

export interface SnapshotPlugin {
  id: string
  name: string
  publisher: { id: string; name?: string }
  category: string
  trustLevel: string
  official: boolean
  description?: string
  license?: string
  sourceUrl?: string
  issuesUrl?: string
  docsUrl?: string
  tags: string[]
  /** Each file relative to the snapshot's folder (`screenshots/<id>/<n>.<ext>`), checked against the index's sha256. */
  screenshots: { file: string; alt: string; sha256: string; width: number; height: number }[]
  /** The newest version the index does not revoke, whatever Astera and platform read it; null when every one is revoked. */
  latest: SnapshotVersion | null
  /** Every version, newest first; a revoked one with why. */
  versions: (SnapshotVersion & { revoked?: string })[]
}

export interface SnapshotWords {
  trust: Record<string, { label: string; meaning: string }>
  permissions: Record<string, string>
  categories: Record<string, string>
}

export interface RegistrySnapshot {
  schemaVersion: 1
  source: string
  official: boolean
  sequence: number
  generatedAt?: string
  expires: string
  indexSha256: string
  takenAt: string
  words: { en: SnapshotWords; ko: SnapshotWords }
  plugins: SnapshotPlugin[]
}

const iso = (ms: number): string => new Date(ms).toISOString()

function versionOf(v: CatalogVersion): SnapshotVersion {
  return {
    version: v.version,
    asteraRange: v.asteraRange,
    ...(v.apiVersion !== undefined ? { apiVersion: v.apiVersion } : {}),
    ...(v.platforms !== undefined ? { platforms: v.platforms.map((p) => ({ os: p.os, arch: p.arch })) } : {}),
    permissions: [...v.permissions],
    ...(v.releaseNotes !== undefined ? { releaseNotes: v.releaseNotes } : {}),
    sha256: v.sha256,
    sizeBytes: v.sizeBytes
  }
}

function pluginOf(c: Catalog, e: CatalogEntry, screenshots: SnapshotPlugin['screenshots']): SnapshotPlugin {
  const versions = [...e.versions].sort((a, b) => compareVersions(b.version, a.version)).map((v) => {
    const revoked = isRevoked(c, e.id, v.version)
    return { ...versionOf(v), ...(revoked !== null ? { revoked } : {}) }
  })
  const newest = versions.find((v) => v.revoked === undefined)
  const publisherName = c.publishers?.find((p) => p.id === e.publisher)?.name
  return {
    id: e.id,
    name: e.name,
    publisher: { id: e.publisher, ...(publisherName !== undefined ? { name: publisherName } : {}) },
    category: e.category,
    trustLevel: e.trustLevel,
    official: e.official === true,
    ...(e.description !== undefined ? { description: e.description } : {}),
    ...(e.license !== undefined ? { license: e.license } : {}),
    ...(e.sourceUrl !== undefined ? { sourceUrl: e.sourceUrl } : {}),
    ...(e.issuesUrl !== undefined ? { issuesUrl: e.issuesUrl } : {}),
    ...(e.docsUrl !== undefined ? { docsUrl: e.docsUrl } : {}),
    tags: [...(e.tags ?? [])],
    screenshots,
    latest: newest ? (({ revoked: _r, ...v }) => v)(newest) : null,
    versions
  }
}

/** What the site shows of a verified index: where it came from and until when, every entry this Astera's parser read
 *  (an entry only a newer Astera knows is left out), and the words for what the entries name, in English and Korean. */
export function buildSnapshot(a: {
  catalog: Catalog
  source: string
  official: boolean
  indexSha256: string
  takenAt: number
  screenshots: Record<string, SnapshotPlugin['screenshots']>
}): RegistrySnapshot {
  const plugins = a.catalog.plugins.map((e) => pluginOf(a.catalog, e, a.screenshots[e.id] ?? []))
  const permissions = [...new Set(plugins.flatMap((p) => p.versions.flatMap((v) => v.permissions)))]
  return {
    schemaVersion: 1,
    source: a.source,
    official: a.official,
    sequence: a.catalog.sequence,
    ...(a.catalog.generatedAt !== undefined ? { generatedAt: iso(a.catalog.generatedAt) } : {}),
    expires: iso(a.catalog.expires),
    indexSha256: a.indexSha256,
    takenAt: iso(a.takenAt),
    words: { en: snapshotWords('en', permissions), ko: snapshotWords('ko', permissions) },
    plugins
  }
}

const TRUST: Record<string, { label: MessageKey; meaning: MessageKey }> = {
  trusted: { label: 'settings.plugins.trust.trusted', meaning: 'settings.plugins.install.trust' },
  'restricted-ui': { label: 'settings.plugins.trust.restrictedUi', meaning: 'settings.plugins.install.restrictedUi' },
  declarative: { label: 'settings.plugins.trust.declarative', meaning: 'settings.plugins.install.declarative' }
}

/** The app's own words for trust levels, permissions and categories, so the site keeps no copy of them; a permission
 *  this Astera has no words for keeps its name. */
export function snapshotWords(lang: 'en' | 'ko', permissions: readonly string[]): SnapshotWords {
  const word = (key: string): string | null => {
    const out = t(lang, key as MessageKey) as string | undefined
    return typeof out === 'string' && out !== key ? out : null
  }
  return {
    trust: Object.fromEntries(Object.entries(TRUST).map(([level, k]) => [level, { label: t(lang, k.label), meaning: t(lang, k.meaning) }])),
    permissions: Object.fromEntries(permissions.map((p) => [p, word(`settings.plugins.perm.${p}`) ?? p])),
    categories: Object.fromEntries(CATALOG_CATEGORIES.map((c) => [c, t(lang, `settings.plugins.catalog.category.${c}` as MessageKey)]))
  }
}

/** A PNG's or a WebP's width and height from its header, or null for anything else (the pages give every image its
 *  size). */
export function imageSize(b: Buffer): { width: number; height: number } | null {
  const ok = (width: number, height: number): { width: number; height: number } | null => (width > 0 && height > 0 ? { width, height } : null)
  if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.toString('latin1', 12, 16) === 'IHDR')
    return ok(b.readUInt32BE(16), b.readUInt32BE(20))
  if (b.length < 25 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null
  const chunk = b.toString('latin1', 12, 16)
  if (chunk === 'VP8X' && b.length >= 30) return ok(b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1)
  if (chunk === 'VP8L' && b[20] === 0x2f) {
    const bits = b.readUInt32LE(21)
    return ok((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
  }
  if (chunk === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return ok(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff)
  return null
}
