// Where the plugin catalog is, the last index the Host verified, and the artifacts it downloads (Phase 4, design calls
// 1 to 4). The source is an https address or the absolute path of a .json index on this computer (an offline mirror, or
// a registry checked out), with the keys the person trusts it with. An index is fetched with its signature, verified,
// read and accepted only if it does not go back; the copy kept is verified again with the keys set now each time it is
// read, so changing the keys takes effect at once. A network failure keeps the copy it had. Artifacts are downloaded
// once into `.downloads`, by the sha256 the index names, and are never trusted for any other reason than those bytes.
// The floor an index must not go below is its own record by source address (PE-C), apart from the kept copy, so taking
// a key away does not reset it; only forgetting the source does.
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { CATALOG_INDEX_MAX_BYTES, isBesideIndex, isExpired, parseCatalog, type Catalog, type CatalogVersion } from '../../core/plugins/catalog'
import { acceptIndex, isEd25519PublicKey, verifyIndex, type CatalogKey } from './catalogVerify'
import { createFetcher, isHttpsUrl } from './fetchBytes'

export const CATALOG_SOURCE_FILE = 'catalog-source.json'
export const CATALOG_CACHE_FILE = 'catalog-cache.json'
/** The floor each source's index must not go below, keyed by source address (PE-C, trust root design "The floor"). */
export const CATALOG_FLOOR_FILE = 'catalog-floor.json'
export const CATALOG_DOWNLOADS = '.downloads'
const MAX_KEYS = 8

export interface OwnFloor {
  indexSequence: number
  indexSha256: string
}

export interface CatalogSource {
  url: string
  keys: CatalogKey[]
}

export type CatalogView =
  | { configured: false }
  | {
      configured: true
      url: string
      /** The last index verified, null when none could be read yet. */
      catalog: Catalog | null
      fetchedAt?: number
      expired?: boolean
      /** Why the kept copy could not be read (its keys changed, it is damaged). */
      problem?: string
    }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1
const isSha256 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
/** A floor entry as written, or null for anything else: a wrong-shaped entry is never read as a floor of 0. */
const ownFloorOf = (v: unknown): OwnFloor | null =>
  isObject(v) && isCount(v.indexSequence) && isSha256(v.indexSha256) ? { indexSequence: v.indexSequence, indexSha256: v.indexSha256 } : null
const isLocalIndex = (v: string): boolean => path.isAbsolute(v) && v.toLowerCase().endsWith('.json') && !/^[a-z][a-z0-9+.-]*:\/\//i.test(v)
const sha256Of = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

/** Why `v` cannot be a catalog source, or null. */
export function catalogSourceProblem(v: unknown): string | null {
  if (!isObject(v)) return 'a source must be { url, keys }'
  if (typeof v.url !== 'string' || !(isHttpsUrl(v.url) || isLocalIndex(v.url))) return 'url must be an https address or the absolute path of a .json index on this computer'
  if (!Array.isArray(v.keys) || v.keys.length === 0 || v.keys.length > MAX_KEYS) return `keys must list 1 to ${MAX_KEYS} keys`
  for (const k of v.keys) {
    if (!isObject(k) || typeof k.id !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(k.id)) return 'a key needs an id of letters, digits and . _ -'
    if (typeof k.publicKey !== 'string' || !isEd25519PublicKey(k.publicKey)) return `key ${k.id} is not an Ed25519 public key`
  }
  return null
}

export interface CatalogStore {
  source(): Promise<CatalogSource | null>
  setSource(s: CatalogSource): Promise<void>
  /** Forgets the source, the copy kept with it and its floor; `changed` says whether a source was set. */
  clearSource(): Promise<{ changed: boolean }>
  /** Fetches, verifies and keeps a newer index; the copy kept stays when anything fails. */
  refresh(): Promise<{ ok: true } | { ok: false; problem: string }>
  current(): Promise<CatalogView>
  /** The artifact's file in `.downloads`, its bytes checked against the index. */
  download(v: CatalogVersion): Promise<string>
  /** Removes every downloaded package but those named by `keep` (sha256s), and any left half written (final review m5). */
  prune(keep: readonly string[]): Promise<void>
}

/** The signature's address beside an index's: `.sig` after the path, a query kept (final review m18). */
export function signatureUrl(indexUrl: string): string {
  if (!isHttpsUrl(indexUrl)) return `${indexUrl}.sig`
  const u = new URL(indexUrl)
  u.pathname = `${u.pathname}.sig`
  return u.href
}

export function createCatalogStore(d: { root: string; now: () => number; fetch?: typeof fetch; idleMs?: number; startMs?: number }): CatalogStore {
  const sourceFile = path.join(d.root, CATALOG_SOURCE_FILE)
  const cacheFile = path.join(d.root, CATALOG_CACHE_FILE)
  const floorFile = path.join(d.root, CATALOG_FLOOR_FILE)
  const downloads = path.join(d.root, CATALOG_DOWNLOADS)
  const fetchBytes = createFetcher(d)

  const readJson = async (file: string): Promise<unknown> => {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'))
    } catch {
      return null
    }
  }
  const writeJson = async (file: string, v: unknown): Promise<void> => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await fs.writeFile(tmp, JSON.stringify(v, null, 2))
    await fs.rename(tmp, file)
  }

  async function source(): Promise<CatalogSource | null> {
    const v = await readJson(sourceFile)
    return catalogSourceProblem(v) === null ? (v as CatalogSource) : null
  }

  async function readLocal(file: string, max: number, what: string): Promise<Buffer> {
    const st = await fs.stat(file).catch(() => null)
    if (!st || !st.isFile()) throw new Error(`${what} is not a file`)
    if (st.size > max) throw new Error(`${what} is larger than the ${max} bytes the catalog names`)
    return fs.readFile(file)
  }

  const read = (url: string, max: number, what: string): Promise<Buffer> => (isHttpsUrl(url) ? fetchBytes(url, max, what) : readLocal(url, max, what))

  type Kept = { url: string; fetchedAt: number; sequence: number; sha256: string; index: string; sig: string }
  const kept = async (url: string): Promise<Kept | null> => {
    const v = await readJson(cacheFile)
    return isObject(v) && v.url === url && typeof v.index === 'string' && typeof v.sig === 'string' ? (v as unknown as Kept) : null
  }

  /** The kept index's number and sha256, only when it verifies with `s`'s keys and reads as an index. */
  async function verifiedKept(s: CatalogSource): Promise<{ sequence: number; sha256: string } | null> {
    const k = await kept(s.url)
    if (k === null || !verifyIndex(Buffer.from(k.index, 'utf8'), k.sig, s.keys).ok) return null
    const parsed = parseCatalog(k.index)
    return parsed.ok ? { sequence: parsed.catalog.sequence, sha256: sha256Of(Buffer.from(k.index, 'utf8')) } : null
  }

  /** Every source's floor; an unreadable file reads as none, and each source then reseeds its own. */
  const floors = async (): Promise<Record<string, unknown>> => {
    const v = await readJson(floorFile)
    return isObject(v) ? v : {}
  }
  const setFloor = async (url: string, entry: OwnFloor | null): Promise<void> => {
    const all = await floors()
    if (entry === null) delete all[url]
    else all[url] = entry
    await writeJson(floorFile, all)
  }

  /** The floor of `s`'s index: its record, or, when there is none (an install from before PE-C) or it is damaged, the kept
   *  copy while it still verifies, written down as the record. */
  async function ownFloor(s: CatalogSource): Promise<OwnFloor | null> {
    const recorded = ownFloorOf((await floors())[s.url])
    if (recorded !== null) return recorded
    const k = await verifiedKept(s)
    if (k === null) return null
    const seeded = { indexSequence: k.sequence, indexSha256: k.sha256 }
    await setFloor(s.url, seeded)
    return seeded
  }

  return {
    source,
    async setSource(s) {
      const problem = catalogSourceProblem(s)
      if (problem !== null) throw new Error(problem)
      // A local index is kept as one resolved path, so every later comparison reads the same form (final review I3)
      const url = isHttpsUrl(s.url) ? s.url : path.resolve(s.url)
      await writeJson(sourceFile, { url, keys: s.keys.map((k) => ({ id: k.id, publicKey: k.publicKey })) })
    },
    async clearSource() {
      const s = await source()
      await fs.rm(sourceFile, { force: true })
      await fs.rm(cacheFile, { force: true })
      if (s !== null) await setFloor(s.url, null)
      return { changed: s !== null }
    },
    async refresh() {
      const s = await source()
      if (s === null) return { ok: false, problem: 'no catalog is set' }
      try {
        const bytes = await read(s.url, CATALOG_INDEX_MAX_BYTES, 'the index')
        const sig = (await read(signatureUrl(s.url), 4096, 'the index signature')).toString('utf8')
        const verified = verifyIndex(bytes, sig, s.keys)
        if (!verified.ok) return { ok: false, problem: verified.problem }
        const parsed = parseCatalog(bytes.toString('utf8'))
        if (!parsed.ok) return { ok: false, problem: `the index cannot be read: ${parsed.problems.slice(0, 3).join('; ')}` }
        const sha256 = sha256Of(bytes)
        // The floor is the source's own record, kept apart from the copy: taking a key away no longer lets an older
        // index back (PE-C; it replaces the Phase 4 I2 rule). Only clearing the source starts it over
        const before = await ownFloor(s)
        const refused = acceptIndex(before && { sequence: before.indexSequence, sha256: before.indexSha256 }, { sequence: parsed.catalog.sequence, sha256 })
        if (refused !== null) return { ok: false, problem: refused }
        await writeJson(cacheFile, { url: s.url, fetchedAt: d.now(), sequence: parsed.catalog.sequence, sha256, index: bytes.toString('utf8'), sig })
        await setFloor(s.url, { indexSequence: parsed.catalog.sequence, indexSha256: sha256 })
        return { ok: true }
      } catch (e) {
        return { ok: false, problem: e instanceof Error ? e.message : String(e) }
      }
    },
    async current() {
      const s = await source()
      if (s === null) return { configured: false }
      const k = await kept(s.url)
      if (k === null) return { configured: true, url: s.url, catalog: null }
      // Verified again with the keys set now: a key taken away stops the copy it signed
      const verified = verifyIndex(Buffer.from(k.index, 'utf8'), k.sig, s.keys)
      if (!verified.ok) return { configured: true, url: s.url, catalog: null, fetchedAt: k.fetchedAt, problem: verified.problem }
      const parsed = parseCatalog(k.index)
      if (!parsed.ok) return { configured: true, url: s.url, catalog: null, fetchedAt: k.fetchedAt, problem: 'the kept index cannot be read' }
      return { configured: true, url: s.url, catalog: parsed.catalog, fetchedAt: k.fetchedAt, expired: isExpired(parsed.catalog, d.now()) }
    },
    async download(v) {
      const s = await source()
      if (s === null) throw new Error('no catalog is set')
      let at: string
      if (isHttpsUrl(v.artifactUrl)) at = v.artifactUrl
      else if (!isBesideIndex(v.artifactUrl)) throw new Error(`${v.artifactUrl} is not beside the index`)
      else if (isHttpsUrl(s.url)) at = new URL(v.artifactUrl, s.url).href
      else {
        // Compared as a relative path from the index's own folder, both resolved: forward slashes, a drive root, a UNC
        // path or . and .. parts all read the same (final review I3)
        const base = path.dirname(path.resolve(s.url))
        at = path.resolve(base, v.artifactUrl)
        const rel = path.relative(base, at)
        if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${v.artifactUrl} is not beside the index`)
      }
      const file = path.join(downloads, `${v.sha256}.tgz`)
      const have = await fs.readFile(file).catch(() => null)
      if (have && have.length === v.sizeBytes && sha256Of(have) === v.sha256) return file
      const bytes = await read(at, v.sizeBytes, v.artifactUrl)
      if (bytes.length !== v.sizeBytes) throw new Error(`${v.artifactUrl} is not the package the catalog names: it is ${bytes.length} bytes, not ${v.sizeBytes}`)
      if (sha256Of(bytes) !== v.sha256) throw new Error(`${v.artifactUrl} is not the package the catalog names: its sha256 differs`)
      await fs.mkdir(downloads, { recursive: true })
      // Its own temporary name: two downloads of one package at once must not write into one file
      const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
      await fs.writeFile(tmp, bytes)
      await fs.rename(tmp, file)
      return file
    },
    async prune(keep) {
      const names = await fs.readdir(downloads).catch(() => [] as string[])
      for (const name of names) if (!keep.some((sha) => name === `${sha}.tgz`)) await fs.rm(path.join(downloads, name), { force: true }).catch(() => {})
    }
  }
}
