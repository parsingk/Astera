// Where the plugin catalog is, the last index the Host verified, and the artifacts it downloads (Phase 4, design calls
// 1 to 4). The source is an https address or the absolute path of a .json index on this computer (an offline mirror, or
// a registry checked out), with the keys the person trusts it with. An index is fetched with its signature, verified,
// read and accepted only if it does not go back; the copy kept is verified again with the keys set now each time it is
// read, so changing the keys takes effect at once. A network failure keeps the copy it had. Artifacts are downloaded
// once into `.downloads`, by the sha256 the index names, and are never trusted for any other reason than those bytes.
// The floor an index must not go below is its own record by source address (PE-C), apart from the kept copy, so taking
// a key away does not reset it; only forgetting the source does. With no source set, the source is the official catalog
// compiled into Astera (trustRoot.ts): its key list is verified with the root keys first, then the index with the
// catalog keys the list names.
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { renameRetrying } from '../../core/renameRetry'
import { CATALOG_INDEX_MAX_BYTES, generatedAtProblem, isBesideIndex, isExpired, officialProblems, parseCatalog, type Catalog, type CatalogVersion } from '../../core/plugins/catalog'
import { KEY_LIST_MAX_BYTES, parseKeyList, type KeyList } from '../../core/plugins/keyList'
import { acceptIndex, acceptKeyList, isEd25519PublicKey, verifyIndex, type CatalogKey } from './catalogVerify'
import { createFetcher, isHttpsUrl, type FetchWatch } from './fetchBytes'
import { OFFICIAL_CATALOG, keysUrl, type OfficialCatalog } from './trustRoot'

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

/** The official source's floor: its key list's too, under the root epoch it was read with. */
export interface OfficialFloor extends OwnFloor {
  rootEpoch: number
  keysVersion: number
  keysSha256: string
}

export interface CatalogSource {
  url: string
  keys: CatalogKey[]
}

/** Where the index comes from: the official catalog compiled in, or one the person set instead. */
export type ResolvedSource = { kind: 'official'; url: string; official: OfficialCatalog } | { kind: 'own'; url: string; keys: CatalogKey[] }

export interface CatalogView {
  /** Whether the source is the official catalog compiled into Astera. */
  official: boolean
  url: string
  /** The last index verified, null when none could be read yet. For a person's own catalog no entry is `official`. */
  catalog: Catalog | null
  fetchedAt?: number
  /** The sha256 of the index bytes kept (PE-E part 2). */
  sha256?: string
  /** The index, or the official key list, is past its expiry: nothing is installed from it. */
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
const officialFloorOf = (v: unknown): OfficialFloor | null => {
  const own = ownFloorOf(v)
  return own !== null && isObject(v) && isCount(v.rootEpoch) && isCount(v.keysVersion) && isSha256(v.keysSha256)
    ? { ...own, rootEpoch: v.rootEpoch, keysVersion: v.keysVersion, keysSha256: v.keysSha256 }
    : null
}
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

/** A source the store will not take, for the caller to answer as the person's mistake (final review m3). */
export class SourceRefused extends Error {}

export interface CatalogStore {
  /** The person's own source when one is set, else the official catalog. */
  source(): Promise<ResolvedSource>
  /** Sets the person's own source instead of the official one. */
  setSource(s: CatalogSource): Promise<void>
  /** Forgets the person's own source, the copy kept with it and its floor, going back to the official catalog (whose
   *  floor is never dropped); `changed` says whether an own source was set. */
  clearSource(): Promise<{ changed: boolean }>
  /** Fetches, verifies and keeps a newer index; the copy kept stays when anything fails. */
  refresh(): Promise<{ ok: true } | { ok: false; problem: string }>
  current(): Promise<CatalogView>
  /** The artifact's file in `.downloads`, its bytes checked against the index. */
  /** A person's cancel and the bytes so far go to the read (PE-E part 1); nothing is written when it is cancelled. */
  download(v: CatalogVersion, o?: FetchWatch): Promise<string>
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

export function createCatalogStore(d: { root: string; now: () => number; fetch?: typeof fetch; idleMs?: number; startMs?: number; official?: OfficialCatalog }): CatalogStore {
  const official = d.official ?? OFFICIAL_CATALOG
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
  /** Through a temp file and a rename, retried while Windows holds the target open for a moment (a scanner, another
   *  reader of the copy): a refused rename otherwise failed the whole check until the next one. */
  const writeJson = async (file: string, v: unknown): Promise<void> => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    await fs.writeFile(tmp, JSON.stringify(v, null, 2))
    try {
      await renameRetrying(tmp, file)
    } catch (e) {
      await fs.rm(tmp, { force: true })
      throw e
    }
  }

  async function ownSource(): Promise<CatalogSource | null> {
    const v = await readJson(sourceFile)
    return catalogSourceProblem(v) === null ? (v as CatalogSource) : null
  }

  async function source(): Promise<ResolvedSource> {
    const own = await ownSource()
    return own !== null ? { kind: 'own', url: own.url, keys: own.keys } : { kind: 'official', url: official.url, official }
  }

  async function readLocal(file: string, max: number, what: string, o: FetchWatch = {}): Promise<Buffer> {
    if (o.signal?.aborted) throw o.signal.reason
    const st = await fs.stat(file).catch(() => null)
    if (!st || !st.isFile()) throw new Error(`${what} is not a file`)
    if (st.size > max) throw new Error(`${what} is larger than the ${max} bytes the catalog names`)
    const bytes = await fs.readFile(file)
    o.onBytes?.(bytes.length)
    return bytes
  }

  const read = (url: string, max: number, what: string, o: FetchWatch = {}): Promise<Buffer> => (isHttpsUrl(url) ? fetchBytes(url, max, what, o) : readLocal(url, max, what, o))

  /** The copy kept: the index and its signature, and for the official source the key list and its signature too. */
  type Kept = { url: string; fetchedAt: number; sequence: number; sha256: string; index: string; sig: string; keys?: string; keysSig?: string }
  const kept = async (url: string): Promise<Kept | null> => {
    const v = await readJson(cacheFile)
    return isObject(v) && v.url === url && typeof v.index === 'string' && typeof v.sig === 'string' ? (v as unknown as Kept) : null
  }

  /** The kept copy as `src` trusts it now: for the official source its key list verified with the compiled root keys,
   *  then the index with the catalog keys that list names; for an own source the index with its keys. */
  /** The kept copy `current` verified last, by its source and bytes. */
  let lastVerified: { key: string; catalog: Catalog; listExpires: number | null } | null = null

  function readKept(src: ResolvedSource, k: Kept): { ok: true; catalog: Catalog; list: KeyList | null } | { ok: false; problem: string } {
    let keys: readonly CatalogKey[]
    let list: KeyList | null = null
    if (src.kind === 'official') {
      if (typeof k.keys !== 'string' || typeof k.keysSig !== 'string') return { ok: false, problem: 'the kept index has no key list' }
      const listed = verifyIndex(Buffer.from(k.keys, 'utf8'), k.keysSig, src.official.rootKeys, 'the key list')
      if (!listed.ok) return listed
      const parsedKeys = parseKeyList(k.keys)
      if (!parsedKeys.ok) return { ok: false, problem: 'the kept key list cannot be read' }
      list = parsedKeys.list
      keys = list.catalogKeys
    } else keys = src.keys
    const verified = verifyIndex(Buffer.from(k.index, 'utf8'), k.sig, keys)
    if (!verified.ok) return verified
    const parsed = parseCatalog(k.index)
    return parsed.ok ? { ok: true, catalog: parsed.catalog, list } : { ok: false, problem: 'the kept index cannot be read' }
  }

  /** Every source's floor. A missing or damaged file reads as none, and each source then reseeds its own; a file that
   *  could not be read (held by another program, say) fails the caller instead, so it is never rewritten from nothing,
   *  which would drop the other sources' entries and the official one with them (final review m1). */
  const floors = async (): Promise<Record<string, unknown>> => {
    let text: string
    try {
      text = await fs.readFile(floorFile, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw new Error(`the catalog floor could not be read: ${e instanceof Error ? e.message : String(e)}`)
    }
    try {
      const v: unknown = JSON.parse(text)
      return isObject(v) ? v : {}
    } catch {
      return {}
    }
  }
  const setFloor = async (url: string, entry: OwnFloor | OfficialFloor | null): Promise<void> => {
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
    const k = await kept(s.url)
    const r = k && readKept({ kind: 'own', url: s.url, keys: s.keys }, k)
    if (!k || !r || !r.ok) return null
    const seeded = { indexSequence: r.catalog.sequence, indexSha256: sha256Of(Buffer.from(k.index, 'utf8')) }
    await setFloor(s.url, seeded)
    return seeded
  }

  /** The official source's floor: its record, or, when it is missing or damaged, the kept copy while it still verifies
   *  with the root keys compiled in, written down under this Astera's root epoch. */
  async function officialFloor(): Promise<OfficialFloor | null> {
    const recorded = officialFloorOf((await floors())[official.url])
    if (recorded !== null) return recorded
    const k = await kept(official.url)
    const r = k && readKept({ kind: 'official', url: official.url, official }, k)
    if (!k || !r || !r.ok || r.list === null) return null
    const seeded = {
      rootEpoch: official.rootEpoch,
      keysVersion: r.list.version,
      keysSha256: sha256Of(Buffer.from(k.keys as string, 'utf8')),
      indexSequence: r.catalog.sequence,
      indexSha256: sha256Of(Buffer.from(k.index, 'utf8'))
    }
    await setFloor(official.url, seeded)
    return seeded
  }

  /** The official key list, verified with the root keys; whether its floor allows it is decided when it is taken. */
  async function readKeyList(): Promise<{ ok: true; list: KeyList; text: string; sig: string; sha256: string } | { ok: false; problem: string }> {
    const at = keysUrl(official.url)
    const bytes = await read(at, KEY_LIST_MAX_BYTES, 'the key list')
    const sig = (await read(signatureUrl(at), 4096, 'the key list signature')).toString('utf8')
    const verified = verifyIndex(bytes, sig, official.rootKeys, 'the key list')
    if (!verified.ok) return verified
    const parsed = parseKeyList(bytes.toString('utf8'))
    if (!parsed.ok) return { ok: false, problem: `the key list cannot be read: ${parsed.problems.slice(0, 3).join('; ')}` }
    return { ok: true, list: parsed.list, text: bytes.toString('utf8'), sig, sha256: sha256Of(bytes) }
  }

  /** What reads and writes the source, the kept copy and the floor runs one at a time (PE-C review follow-up m2): two
   *  refreshes, or a refresh and a clear, never interleave a floor read with another's write. The fetch is not held
   *  here; a refresh fetches first and takes its result inside. */
  let chain: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

  const resolved = (url: string): string => (isHttpsUrl(url) ? url : path.resolve(url))

  return {
    source,
    setSource(s) {
      return exclusive(async () => {
        const problem = catalogSourceProblem(s)
        if (problem !== null) throw new Error(problem)
        // A local index is kept as one resolved path, so every later comparison reads the same form (final review I3)
        const url = resolved(s.url)
        // One floor record per address: an own source at the official address would share the official one's
        if (url === resolved(official.url)) throw new SourceRefused('that is the official catalog: catalog-configure --clear uses it')
        await writeJson(sourceFile, { url, keys: s.keys.map((k) => ({ id: k.id, publicKey: k.publicKey })) })
      })
    },
    clearSource() {
      return exclusive(async () => {
        const own = await ownSource()
        await fs.rm(sourceFile, { force: true })
        if (own !== null) {
          if ((await kept(own.url)) !== null) await fs.rm(cacheFile, { force: true })
          if (own.url !== official.url) await setFloor(own.url, null)
        }
        return { changed: own !== null }
      })
    },
    async refresh() {
      const src = await source()
      try {
        // The official source: the key list first, verified with the root keys
        const listed = src.kind === 'official' ? await readKeyList() : null
        if (listed !== null && !listed.ok) return { ok: false, problem: listed.problem }
        const keys = listed !== null ? listed.list.catalogKeys : (src as { keys: CatalogKey[] }).keys
        const bytes = await read(src.url, CATALOG_INDEX_MAX_BYTES, 'the index')
        const sig = (await read(signatureUrl(src.url), 4096, 'the index signature')).toString('utf8')
        const verified = verifyIndex(bytes, sig, keys)
        if (!verified.ok) return { ok: false, problem: verified.problem }
        const parsed = parseCatalog(bytes.toString('utf8'))
        if (!parsed.ok) return { ok: false, problem: `the index cannot be read: ${parsed.problems.slice(0, 3).join('; ')}` }
        const now = d.now()
        const future = generatedAtProblem(parsed.catalog, now)
        if (future !== null) return { ok: false, problem: future }
        const sha256 = sha256Of(bytes)
        const sequence = parsed.catalog.sequence
        if (listed !== null) {
          const broken = officialProblems(parsed.catalog, now)
          if (broken.length > 0) return { ok: false, problem: `the official index breaks its rules: ${broken.slice(0, 3).join('; ')}` }
          if (sequence < listed.list.minIndexSequence) return { ok: false, problem: `the index is number ${sequence}, below number ${listed.list.minIndexSequence} its key list starts from` }
        }
        // Taken one at a time, against the floor as it is now, and only if the source is still the one fetched
        return await exclusive(async (): Promise<{ ok: true } | { ok: false; problem: string }> => {
          if (JSON.stringify(await source()) !== JSON.stringify(src)) return { ok: false, problem: 'the catalog changed while its index was read: refresh again' }
          let epoch = official.rootEpoch
          if (listed !== null) {
            const floor = await officialFloor()
            const accepted = acceptKeyList(floor, official.rootEpoch, { version: listed.list.version, sha256: listed.sha256 })
            if (!accepted.ok) return accepted
            // The index floor restarts only under a newer key list (or a raised root epoch): rotating catalog keys inside
            // one list keeps it (PE-T19), and a stolen key's pushed-up number is undone by the root signing a new list
            if (!accepted.raised && floor !== null) {
              const refused = acceptIndex({ sequence: floor.indexSequence, sha256: floor.indexSha256 }, { sequence, sha256 })
              if (refused !== null) return { ok: false, problem: refused }
            }
            // An older Astera reading the catalog never lowers the epoch a newer one recorded, or the next upgrade would
            // restart the index floor (PE-C review follow-up m5)
            epoch = Math.max(floor?.rootEpoch ?? 0, official.rootEpoch)
          } else {
            // The floor is the source's own record, kept apart from the copy: taking a key away no longer lets an older
            // index back (PE-C; it replaces the Phase 4 I2 rule). Only clearing the source starts it over
            const before = await ownFloor(src as CatalogSource)
            const refused = acceptIndex(before && { sequence: before.indexSequence, sha256: before.indexSha256 }, { sequence, sha256 })
            if (refused !== null) return { ok: false, problem: refused }
          }
          await writeJson(cacheFile, {
            url: src.url,
            fetchedAt: now,
            sequence,
            sha256,
            index: bytes.toString('utf8'),
            sig,
            ...(listed !== null ? { keys: listed.text, keysSig: listed.sig } : {})
          })
          await setFloor(
            src.url,
            listed !== null
              ? { rootEpoch: epoch, keysVersion: listed.list.version, keysSha256: listed.sha256, indexSequence: sequence, indexSha256: sha256 }
              : { indexSequence: sequence, indexSha256: sha256 }
          )
          return { ok: true }
        })
      } catch (e) {
        return { ok: false, problem: e instanceof Error ? e.message : String(e) }
      }
    },
    async current() {
      const src = await source()
      const view = { official: src.kind === 'official', url: src.url }
      const k = await kept(src.url)
      if (k === null) return { ...view, catalog: null }
      // Verified again with the keys trusted now: a key taken away, or a root key an update dropped, stops the copy. The
      // plugin list reads this every few seconds, so a copy verified with the same source and the same bytes is reused
      // (PE-D part 2a, final review minor 14); its expiry is judged against the clock each time.
      const key = JSON.stringify([src, k.sha256, k.sig, k.keys ?? null, k.keysSig ?? null])
      let hit = lastVerified?.key === key ? lastVerified : null
      if (hit === null) {
        const r = readKept(src, k)
        if (!r.ok) return { ...view, catalog: null, fetchedAt: k.fetchedAt, problem: r.problem }
        // `official` is honoured only from the official catalog
        const catalog = src.kind === 'own' ? { ...r.catalog, plugins: r.catalog.plugins.map(({ official: _official, ...e }) => e) } : r.catalog
        hit = lastVerified = { key, catalog, listExpires: r.list !== null ? r.list.expires : null }
      }
      const now = d.now()
      return {
        ...view,
        catalog: hit.catalog,
        fetchedAt: k.fetchedAt,
        // PE-E part 2: which index bytes these are, for a snapshot to name
        sha256: k.sha256,
        expired: isExpired(hit.catalog, now) || (hit.listExpires !== null && now > hit.listExpires)
      }
    },
    async download(v, o = {}) {
      const s = await source()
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
      const bytes = await read(at, v.sizeBytes, v.artifactUrl, o)
      if (bytes.length !== v.sizeBytes) throw new Error(`${v.artifactUrl} is not the package the catalog names: it is ${bytes.length} bytes, not ${v.sizeBytes}`)
      if (sha256Of(bytes) !== v.sha256) throw new Error(`${v.artifactUrl} is not the package the catalog names: its sha256 differs`)
      await fs.mkdir(downloads, { recursive: true })
      // Its own temporary name: two downloads of one package at once must not write into one file
      const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
      await fs.writeFile(tmp, bytes)
      // A package just written is what a scanner opens first: a busy rename is tried again, as writeJson's is
      try {
        await renameRetrying(tmp, file)
      } catch (e) {
        await fs.rm(tmp, { force: true })
        throw e
      }
      return file
    },
    async prune(keep) {
      const names = await fs.readdir(downloads).catch(() => [] as string[])
      for (const name of names) if (!keep.some((sha) => name === `${sha}.tgz`)) await fs.rm(path.join(downloads, name), { force: true }).catch(() => {})
    }
  }
}
