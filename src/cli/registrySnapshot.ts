// A verified snapshot of the plugin catalog for astera.run (PE-E part 2, the person's decision 2): the maintainer's
// `astera plugins registry-snapshot` checks the catalog with the trust root built into Astera, as the Host does, and
// writes what the site's pages show. The site renders this file and never reads the signed index itself.
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { t, type MessageKey } from '../core/i18n'
import type { CliError } from '../core/orchestration/cliOutput'
import { CATALOG_CATEGORIES, CATALOG_SCREENSHOT_MAX_BYTES, compareVersions, isExpired, isRevoked, type Catalog, type CatalogEntry, type CatalogVersion } from '../core/plugins/catalog'
import { catalogSourceProblem, createCatalogStore } from '../host/plugins/catalogStore'
import type { CatalogKey } from '../host/plugins/catalogVerify'
import { createFetcher, isHttpsUrl } from '../host/plugins/fetchBytes'
import type { OfficialCatalog } from '../host/plugins/trustRoot'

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
  /** No longer maintained (PE-J), with the replacing entry's id and name when the index lists it. */
  deprecated?: { reason: string; replacement?: { id: string; name: string } }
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
  /** The app's words for a deprecation (PE-J): the badge, and the line naming the replacement with `{name}` in it. */
  deprecated: { badge: string; replacement: string }
}

/** How much a snapshot lists (PE-J design §6): its packages and their versions, official and community, deprecated, and
 *  the versions it revokes. */
export interface SnapshotCounts {
  packages: number
  versions: number
  official: number
  community: number
  deprecated: number
  revoked: number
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
  const replacing = e.deprecated?.replacement !== undefined ? c.plugins.find((x) => x.id === e.deprecated?.replacement) : undefined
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
    ...(e.deprecated ? { deprecated: { reason: e.deprecated.reason, ...(replacing ? { replacement: { id: replacing.id, name: replacing.name } } : {}) } } : {}),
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
    categories: Object.fromEntries(CATALOG_CATEGORIES.map((c) => [c, t(lang, `settings.plugins.catalog.category.${c}` as MessageKey)])),
    deprecated: { badge: t(lang, 'settings.plugins.catalog.deprecatedBadge'), replacement: t(lang, 'settings.plugins.deprecatedReplacement') }
  }
}

/** What a snapshot lists, counted (PE-J design §6), for the maintainer who writes it. */
export function snapshotCounts(s: RegistrySnapshot): SnapshotCounts {
  const official = s.plugins.filter((p) => p.official).length
  return {
    packages: s.plugins.length,
    versions: s.plugins.reduce((n, p) => n + p.versions.length, 0),
    official,
    community: s.plugins.length - official,
    deprecated: s.plugins.filter((p) => p.deprecated !== undefined).length,
    revoked: s.plugins.reduce((n, p) => n + p.versions.filter((v) => v.revoked !== undefined).length, 0)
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

type Outcome = { ok: true; body: Record<string, unknown> } | { ok: false; error: CliError }
const invalid = (message: string): Outcome => ({ ok: false, error: { code: 'INVALID_ARGUMENTS', message } })
const failed = (message: string): Outcome => ({ ok: false, error: { code: 'FAILED', message } })
const sha256Of = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
/** The file in a screenshots folder that says this command wrote it, and may replace it. */
const SNAPSHOT_MARKER = '.astera-snapshot'

/** `astera plugins registry-snapshot --out <snapshot.json> [--index <url or path> --key <id=publicKey>]`, with no Host.
 *  The index is verified by the Host's own catalog store, rooted in a throwaway folder: the official catalog with the
 *  trust root built into this Astera (its key list first), or the given index with the given key, as a catalog of one's
 *  own is. Nothing is written until every screenshot is read and checked; then the `screenshots/` folder beside the
 *  snapshot (the command's own) is replaced and the snapshot written last, so a failure leaves the previous one as it was. */
export async function snapshotCommand(c: {
  args: Record<string, unknown>
  cwd: string
  now: () => number
  official: OfficialCatalog
  fetch?: typeof fetch
  keys?: CatalogKey[]
}): Promise<Outcome> {
  const out = c.args.out
  if (typeof out !== 'string' || !/\.json$/i.test(out)) return invalid('plugins registry-snapshot needs --out <snapshot.json>')
  const given = c.args.index
  if (given !== undefined && (typeof given !== 'string' || given === '')) return invalid('--index needs the address or path of an index.json')
  if ((given !== undefined) !== (c.keys !== undefined)) return invalid('--index and --key go together: the given index is checked with the given key')
  const indexUrl = typeof given === 'string' ? (isHttpsUrl(given) ? given : path.resolve(c.cwd, given)) : c.official.url
  if (typeof given === 'string') {
    // The official catalog is read with the trust root, never as a catalog of one's own (final review m12)
    if (indexUrl === c.official.url) return invalid('--index names the official catalog: leave --index and --key out to snapshot it with the trust root built into Astera')
    const problem = catalogSourceProblem({ url: indexUrl, keys: c.keys })
    if (problem !== null) return invalid(problem)
  }
  const target = path.resolve(c.cwd, out)
  // Only a screenshots folder this command wrote is ever replaced (final review C1): its marker says so
  const shotsDir = path.join(path.dirname(target), 'screenshots')
  const shotsThere = await fs.stat(shotsDir).then(() => true, () => false)
  if (shotsThere && !(await fs.stat(path.join(shotsDir, SNAPSHOT_MARKER)).then(() => true, () => false)))
    return invalid(`${shotsDir} was not written by astera plugins registry-snapshot: move it, or choose another --out folder`)
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-snapshot-'))
  let staging: string | null = null
  try {
    const store = createCatalogStore({ root: work, now: c.now, official: c.official, ...(c.fetch ? { fetch: c.fetch } : {}) })
    if (typeof given === 'string' && c.keys) await store.setSource({ url: indexUrl, keys: c.keys })
    const refreshed = await store.refresh()
    if (!refreshed.ok) return failed(`the catalog could not be verified: ${refreshed.problem}`)
    const view = await store.current()
    if (view.catalog === null || view.sha256 === undefined) return failed(`the catalog could not be read: ${view.problem ?? 'nothing was kept'}`)
    const now = c.now()
    if (isExpired(view.catalog, now))
      return failed(`the index expired on ${new Date(view.catalog.expires).toISOString()}: a snapshot recommends installs, and an expired index installs nothing`)
    if (view.expired === true) return failed('the catalog\'s key list has expired: a snapshot recommends installs, and an expired catalog installs nothing')
    // Every screenshot read beside the index and checked before anything is written
    await fs.mkdir(path.dirname(target), { recursive: true })
    staging = path.join(path.dirname(target), `.snapshot-${randomBytes(4).toString('hex')}`)
    await fs.mkdir(staging)
    const fetchFile = createFetcher({ ...(c.fetch ? { fetch: c.fetch } : {}) })
    const screenshots: Record<string, SnapshotPlugin['screenshots']> = {}
    let count = 0
    for (const e of view.catalog.plugins) {
      const shots: SnapshotPlugin['screenshots'] = []
      screenshots[e.id] = shots
      // A plugin whose every version is revoked gets no page, so none of its screenshots is kept (final review m11)
      const catalog = view.catalog
      if (!e.versions.some((v) => isRevoked(catalog, e.id, v.version) === null)) continue
      for (const [i, s] of (e.screenshots ?? []).entries()) {
        const what = `${e.id}: screenshot ${s.path}`
        let bytes: Buffer
        if (isHttpsUrl(indexUrl)) bytes = await fetchFile(new URL(s.path, indexUrl).href, CATALOG_SCREENSHOT_MAX_BYTES, what)
        else {
          const file = path.resolve(path.dirname(indexUrl), s.path)
          const size = await fs.stat(file).then((st) => (st.isFile() ? st.size : null), () => null)
          if (size === null) return failed(`${what} is missing`)
          if (size > CATALOG_SCREENSHOT_MAX_BYTES) return failed(`${what} is larger than 1 MiB`)
          bytes = await fs.readFile(file)
        }
        const got = sha256Of(bytes)
        if (got !== s.sha256) return failed(`${what} has sha256 ${got}, not ${s.sha256} as the index names`)
        const size = imageSize(bytes)
        if (size === null) return failed(`${what}: its width and height cannot be read`)
        // Served under the type its bytes are (final review m10): imageSize read a PNG or a WebP
        const file = `screenshots/${e.id}/${i + 1}.${bytes[0] === 0x89 ? 'png' : 'webp'}`
        await fs.mkdir(path.dirname(path.join(staging, file)), { recursive: true })
        await fs.writeFile(path.join(staging, file), bytes)
        shots.push({ file, alt: s.alt, sha256: s.sha256, ...size })
        count++
      }
    }
    const snapshot = buildSnapshot({ catalog: view.catalog, source: view.url, official: view.official, indexSha256: view.sha256, takenAt: now, screenshots })
    const text = `${JSON.stringify(snapshot, null, 2)}\n`
    await fs.writeFile(path.join(staging, 'snapshot.json'), text, 'utf8')
    await fs.mkdir(path.join(staging, 'screenshots'), { recursive: true })
    await fs.writeFile(path.join(staging, 'screenshots', SNAPSHOT_MARKER), 'Written by astera plugins registry-snapshot, which replaces this folder.\n', 'utf8')
    // In place: the old screenshots set aside, the new ones moved in, the snapshot last; a step that fails puts the old
    // ones back, so the snapshot beside them never names files that are gone (final review m4)
    const aside = `${shotsDir}.old-${randomBytes(4).toString('hex')}`
    if (shotsThere) await fs.rename(shotsDir, aside)
    try {
      await fs.rename(path.join(staging, 'screenshots'), shotsDir)
      await fs.rename(path.join(staging, 'snapshot.json'), target)
    } catch (e) {
      if (shotsThere) {
        await fs.rm(shotsDir, { recursive: true, force: true }).catch(() => {})
        await fs.rename(aside, shotsDir).catch(() => {})
      }
      throw e
    }
    if (shotsThere) await fs.rm(aside, { recursive: true, force: true }).catch(() => {})
    return { ok: true, body: { out: target, official: snapshot.official, sequence: snapshot.sequence, plugins: snapshot.plugins.length, screenshots: count, expires: snapshot.expires, counts: snapshotCounts(snapshot) } }
  } catch (e) {
    return failed(`plugins registry-snapshot could not finish: ${e instanceof Error ? e.message : String(e)}`)
  } finally {
    if (staging !== null) await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
    await fs.rm(work, { recursive: true, force: true }).catch(() => {})
  }
}
