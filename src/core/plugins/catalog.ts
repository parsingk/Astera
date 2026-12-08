// A plugin catalog's index (Phase 4, spec M2): the JSON a maintainer signs, read by the same rules in the Host, the CLI
// and the app. It names exact versions, each an https artifact with its sha256 and size, the permissions it may ask
// for, and the trust level its manifest must have; and the versions revoked. Pure: the signature, the fetch and the
// cache are the Host's (host/plugins/catalog*.ts).
import { PLUGIN_API_VERSIONS, isSemver, npmNameProblem, satisfiesRange, type PluginManifest, type PluginTrust } from './manifest'
import { isSidebarIcon, type SidebarIconName } from './sidebarIcons'
import { parseStrictJson } from './strictJson'

export const CATALOG_SCHEMA_VERSION = 1
/** No artifact is larger than this, whatever an entry says (design: at most `sizeBytes` and never over 50 MiB). */
export const CATALOG_ARTIFACT_MAX_BYTES = 50 * 1024 * 1024
/** The index itself is read up to this size. */
export const CATALOG_INDEX_MAX_BYTES = 5 * 1024 * 1024
export const CATALOG_CATEGORIES = ['development', 'agents', 'devops', 'themes', 'quality'] as const
export type CatalogCategory = (typeof CATALOG_CATEGORIES)[number]
const TRUST_LEVELS: readonly PluginTrust[] = ['trusted', 'restricted-ui', 'declarative']
/** The platforms a version may name (PE-C). Another value is one a newer Astera knows. */
export const CATALOG_PLATFORM_OS = ['win32', 'darwin', 'linux'] as const
export const CATALOG_PLATFORM_ARCH = ['x64', 'arm64'] as const
export const CATALOG_TAGS_MAX = 8
/** An entry's screenshots (PE-E): at most this many, each a PNG or WebP of at most this size beside the index, with alt
 *  text of at most this length. Shown on astera.run only. */
export const CATALOG_SCREENSHOTS_MAX = 6
export const CATALOG_SCREENSHOT_MAX_BYTES = 1024 * 1024
export const CATALOG_SCREENSHOT_ALT_MAX = 200
/** The longest reason a deprecation gives (PE-J), as long as a screenshot's alt text. */
export const CATALOG_DEPRECATED_REASON_MAX = 200
/** The official catalog's index may not be good for longer than this after it was generated (PE-C). */
export const CATALOG_EXPIRES_CEILING_DAYS = 180
/** How far in the future an index's generatedAt may be, for clocks that disagree (PE-C). */
export const CATALOG_GENERATED_SKEW_MS = 86_400_000
const DAY_MS = 86_400_000
const MAX_PUBLISHER_IDS = 100
const TAG = /^[a-z0-9][a-z0-9-]{0,23}$/
/** A value written as a word: one this Astera does not know is from a newer one, not a damaged index (PE-C). */
const WORD = /^[a-z0-9_.-]{1,32}$/
const isWord = (v: unknown): v is string => typeof v === 'string' && WORD.test(v)
const SCOPE_ALL = /^@[a-z0-9-~][a-z0-9-._~]*\/\*$/
const MAX_PLUGINS = 1000
const MAX_VERSIONS = 100
const TEXT_MAX = 64
const DESCRIPTION_MAX = 500
const NOTES_MAX = 2000
const REASON_MAX = 300
const URL_MAX = 2048
const SHA256 = /^[0-9a-f]{64}$/
/** An artifact beside the index: forward slashes, no scheme, no root, no `..` part (resolved against the index's address). */
const BESIDE = /^(?![./])(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._\-/]{1,512}$/
export const isBesideIndex = (v: string): boolean => BESIDE.test(v) && !/^[A-Za-z]:/.test(v)
const PUBLISHER = /^[a-z0-9][a-z0-9-]{0,63}$/
/** Control characters other than a tab, and the invisible or direction-changing ones a name could hide behind. */
const UNSAFE_TEXT = /[\x00-\x08\x0a-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/
/** The same, but a line break is kept: release notes are several lines (final review m7). */
const UNSAFE_NOTES = /[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/

export interface CatalogVersion {
  version: string
  asteraRange: string
  artifactUrl: string
  sha256: string
  sizeBytes: number
  permissions: string[]
  releaseNotes?: string
  /** The Plugin API the package speaks, checked against its manifest at install (PE-C). */
  apiVersion?: string
  /** Where it runs; absent means everywhere (PE-C, used by installs in PE-D). */
  platforms?: { os: string; arch: string }[]
}

/** One screenshot of an entry (PE-E): a file beside the index, its sha256, and what it shows in words. */
export interface CatalogScreenshot {
  path: string
  sha256: string
  alt: string
}

/** That an entry is no longer maintained (PE-J design §2): why, and the id of another entry of the same index that
 *  replaces it. Set by a maintainer; nothing is turned off by it. */
export interface CatalogDeprecation {
  reason: string
  replacement?: string
}

/** Where Astera runs, as a version's `platforms` names it (PE-E). */
export interface CatalogPlatform {
  os: string
  arch: string
}

export interface CatalogEntry {
  id: string
  publisher: string
  name: string
  category: CatalogCategory
  trustLevel: PluginTrust
  description?: string
  license?: string
  sourceUrl?: string
  issuesUrl?: string
  /** Its documentation (PE-E). */
  docsUrl?: string
  /** Shown on astera.run only (PE-E). */
  screenshots?: CatalogScreenshot[]
  /** No longer maintained (PE-J): shown beside the entry, which stays installable. */
  deprecated?: CatalogDeprecation
  /** The icon its sidebar view names, from Astera's own set, for the catalog card of a plugin not installed (2026-12-08). */
  icon?: SidebarIconName
  /** Honoured only from the built-in official catalog (the Host drops it for any other, PE-C). */
  official?: boolean
  tags?: string[]
  versions: CatalogVersion[]
}

/** Who may publish which ids (PE-C): an exact package name, or `@scope/*` for every package of a scope. */
export interface CatalogPublisher {
  id: string
  name: string
  ids: string[]
}

/** An entry or a version this Astera cannot use because it names a value only a newer Astera knows (PE-C). */
export interface CatalogUnavailable {
  id: string
  version?: string
  reason: string
}

export interface CatalogRevocation {
  id: string
  /** A semver version, or `*` for every version. */
  version: string
  reason: string
}

export interface Catalog {
  sequence: number
  /** When the index stops being good to install from, in ms since the epoch. */
  expires: number
  /** When the index was generated, in ms since the epoch (PE-C). */
  generatedAt?: number
  publishers?: CatalogPublisher[]
  plugins: CatalogEntry[]
  revoked: CatalogRevocation[]
  unavailable: CatalogUnavailable[]
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isHttps = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length > URL_MAX) return false
  try {
    return new URL(v).protocol === 'https:'
  } catch {
    return false
  }
}
/** Text the parser keeps: a string of 1 to `max` characters with no control or direction character (PE-E: registry-validate
 *  names the same rule). */
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() !== '' && v.length <= max && !UNSAFE_TEXT.test(v) ? v.trim() : null)
export const catalogText = text

function versionOf(v: unknown, at: string, problems: string[]): { read: CatalogVersion; unavailable: string | null } | null {
  if (!isObject(v)) {
    problems.push(`plugins: ${at}: a version is not an object`)
    return null
  }
  if (!isSemver(v.version)) {
    problems.push(`plugins: ${at}: version ${String(v.version)} is not a semver version`)
    return null
  }
  const where = `plugins: ${at} ${v.version}`
  const before = problems.length
  if (typeof v.asteraRange !== 'string' || satisfiesRange('0.0.0', v.asteraRange) === null)
    problems.push(`${where}: asteraRange ${String(v.asteraRange)} is not a range Astera reads`)
  if (!isHttps(v.artifactUrl) && !(typeof v.artifactUrl === 'string' && isBesideIndex(v.artifactUrl)))
    problems.push(`${where}: artifactUrl must be an https address or a path beside the index`)
  if (typeof v.sha256 !== 'string' || !SHA256.test(v.sha256)) problems.push(`${where}: sha256 must be 64 lower-case hex characters`)
  if (typeof v.sizeBytes !== 'number' || !Number.isInteger(v.sizeBytes) || v.sizeBytes < 1 || v.sizeBytes > CATALOG_ARTIFACT_MAX_BYTES)
    problems.push(`${where}: sizeBytes must be a whole number from 1 to ${CATALOG_ARTIFACT_MAX_BYTES}`)
  if (!Array.isArray(v.permissions) || !v.permissions.every((p) => typeof p === 'string' && /^[a-z][a-z.-]{0,63}$/.test(p)))
    problems.push(`${where}: permissions must be a list of names`)
  const notes =
    v.releaseNotes === undefined ? undefined : typeof v.releaseNotes === 'string' && v.releaseNotes.length <= NOTES_MAX && !UNSAFE_NOTES.test(v.releaseNotes) ? v.releaseNotes : null
  if (notes === null) problems.push(`${where}: releaseNotes must be text of at most ${NOTES_MAX} characters, with no control or direction-changing character`)
  let unavailable: string | null = null
  if (v.apiVersion !== undefined) {
    if (!isWord(v.apiVersion)) problems.push(`${where}: apiVersion must be a Plugin API version`)
    else if (!(PLUGIN_API_VERSIONS as readonly string[]).includes(v.apiVersion)) unavailable = `needs a newer Astera (apiVersion ${v.apiVersion})`
  }
  let platforms: { os: string; arch: string }[] | undefined
  if (v.platforms !== undefined) {
    if (!Array.isArray(v.platforms) || v.platforms.length === 0 || !v.platforms.every((x) => isObject(x) && isWord(x.os) && isWord(x.arch)))
      problems.push(`${where}: platforms must list { os, arch } pairs`)
    else {
      const all = (v.platforms as { os: string; arch: string }[]).map((x) => ({ os: x.os, arch: x.arch }))
      // A platform this Astera does not know is one it does not run on; the version is unavailable only when it names
      // none this Astera knows
      platforms = all.filter((x) => (CATALOG_PLATFORM_OS as readonly string[]).includes(x.os) && (CATALOG_PLATFORM_ARCH as readonly string[]).includes(x.arch))
      if (platforms.length === 0) unavailable ??= `needs a newer Astera (platform ${all[0].os}/${all[0].arch})`
    }
  }
  if (problems.length > before) return null
  return {
    read: {
      version: v.version,
      asteraRange: (v.asteraRange as string).trim(),
      artifactUrl: v.artifactUrl as string,
      sha256: v.sha256 as string,
      sizeBytes: v.sizeBytes as number,
      permissions: [...(v.permissions as string[])],
      ...(typeof notes === 'string' ? { releaseNotes: notes } : {}),
      ...(typeof v.apiVersion === 'string' ? { apiVersion: v.apiVersion } : {}),
      ...(platforms !== undefined ? { platforms } : {})
    },
    unavailable
  }
}

type EntryRead = { kind: 'entry'; entry: CatalogEntry; unavailable: CatalogUnavailable[] } | { kind: 'unavailable'; id: string; reason: string }

/** An entry's deprecation as this Astera reads it (PE-J), or undefined for one it cannot read: a reason of 1 to
 *  CATALOG_DEPRECATED_REASON_MAX characters and an optional replacement that is a package name. Whether the replacement
 *  is an entry of the index is settled once every entry is read. */
function deprecatedOf(v: unknown): CatalogDeprecation | undefined {
  if (!isObject(v)) return undefined
  const reason = text(v.reason, CATALOG_DEPRECATED_REASON_MAX)
  if (reason === null) return undefined
  return { reason, ...(typeof v.replacement === 'string' && npmNameProblem(v.replacement) === null ? { replacement: v.replacement } : {}) }
}

/** An entry's screenshots as this Astera reads them (PE-E), or undefined for a list it cannot read: at most
 *  CATALOG_SCREENSHOTS_MAX, each a PNG or WebP beside the index, a sha256, and alt text of 1 to CATALOG_SCREENSHOT_ALT_MAX
 *  characters. */
function screenshotsOf(v: unknown): CatalogScreenshot[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > CATALOG_SCREENSHOTS_MAX) return undefined
  const read: CatalogScreenshot[] = []
  for (const s of v) {
    if (!isObject(s) || typeof s.path !== 'string' || !isBesideIndex(s.path) || !/\.(?:png|webp)$/i.test(s.path)) return undefined
    if (typeof s.sha256 !== 'string' || !SHA256.test(s.sha256)) return undefined
    const alt = text(s.alt, CATALOG_SCREENSHOT_ALT_MAX)
    if (alt === null) return undefined
    read.push({ path: s.path, sha256: s.sha256, alt })
  }
  return read
}

function entryOf(p: unknown, problems: string[]): EntryRead | null {
  if (!isObject(p)) {
    problems.push('plugins: an entry is not an object')
    return null
  }
  const named = npmNameProblem(p.id)
  if (named !== null) {
    problems.push(`plugins: ${String(p.id)}: ${named}`)
    return null
  }
  const id = p.id as string
  const before = problems.length
  const publisher = typeof p.publisher === 'string' && PUBLISHER.test(p.publisher) ? p.publisher : null
  if (publisher === null) problems.push(`plugins: ${id}: publisher must be lower-case letters, digits and -, at most 64`)
  const name = text(p.name, TEXT_MAX)
  if (name === null) problems.push(`plugins: ${id}: name must be text of 1 to ${TEXT_MAX} characters, with no control or invisible character`)
  // A word this Astera does not know makes the entry unavailable; anything else is a damaged entry
  let unknown: string | null = null
  if (!(CATALOG_CATEGORIES as readonly unknown[]).includes(p.category)) {
    if (isWord(p.category)) unknown = `needs a newer Astera (category ${p.category})`
    else problems.push(`plugins: ${id}: category ${String(p.category)} is not one of ${CATALOG_CATEGORIES.join(', ')}`)
  }
  if (!(TRUST_LEVELS as readonly unknown[]).includes(p.trustLevel)) {
    if (isWord(p.trustLevel)) unknown ??= `needs a newer Astera (trustLevel ${p.trustLevel})`
    else problems.push(`plugins: ${id}: trustLevel ${String(p.trustLevel)} is not one of ${TRUST_LEVELS.join(', ')}`)
  }
  if (p.official !== undefined && typeof p.official !== 'boolean') problems.push(`plugins: ${id}: official must be true or false`)
  // Tags are for search only: a list this Astera does not read (a later one may allow more, or longer) is dropped for the
  // entry rather than refusing the index and its revocations (final review m9)
  const tags = Array.isArray(p.tags) && p.tags.length <= CATALOG_TAGS_MAX && p.tags.every((t) => typeof t === 'string' && TAG.test(t)) ? (p.tags as string[]) : undefined
  // PE-E: the documentation address and the screenshots are for display; one this Astera cannot read is dropped for the
  // entry, as tags are, never refusing the index and its revocations (registry-validate is the strict check)
  const docsUrl = isHttps(p.docsUrl) ? p.docsUrl : undefined
  const screenshots = screenshotsOf(p.screenshots)
  const deprecated = deprecatedOf(p.deprecated)
  // An icon name this Astera does not have (a later one may add it) is dropped too: the card draws the puzzle
  const icon = isSidebarIcon(p.icon) ? p.icon : undefined
  const description = p.description === undefined ? undefined : text(p.description, DESCRIPTION_MAX)
  if (description === null) problems.push(`plugins: ${id}: description must be text of at most ${DESCRIPTION_MAX} characters`)
  const license = p.license === undefined ? undefined : text(p.license, TEXT_MAX)
  if (license === null) problems.push(`plugins: ${id}: license must be text of at most ${TEXT_MAX} characters`)
  for (const field of ['sourceUrl', 'issuesUrl'] as const) if (p[field] !== undefined && !isHttps(p[field])) problems.push(`plugins: ${id}: ${field} must be an https address`)
  if (!Array.isArray(p.versions) || p.versions.length === 0 || p.versions.length > MAX_VERSIONS) {
    problems.push(`plugins: ${id}: versions must list 1 to ${MAX_VERSIONS} versions`)
    return null
  }
  const versions: CatalogVersion[] = []
  const unavailable: CatalogUnavailable[] = []
  const seen = new Set<string>()
  for (const v of p.versions) {
    const r = versionOf(v, id, problems)
    if (r === null) continue
    if (seen.has(r.read.version)) {
      problems.push(`plugins: ${id} names version ${r.read.version} twice`)
      continue
    }
    seen.add(r.read.version)
    if (r.unavailable !== null) unavailable.push({ id, version: r.read.version, reason: r.unavailable })
    else versions.push(r.read)
  }
  if (problems.length > before) return null
  if (unknown !== null) return { kind: 'unavailable', id, reason: unknown }
  return {
    kind: 'entry',
    entry: {
      id,
      publisher: publisher as string,
      name: name as string,
      category: p.category as CatalogCategory,
      trustLevel: p.trustLevel as PluginTrust,
      ...(description !== undefined ? { description: description as string } : {}),
      ...(license !== undefined ? { license: license as string } : {}),
      ...(p.sourceUrl !== undefined ? { sourceUrl: p.sourceUrl as string } : {}),
      ...(p.issuesUrl !== undefined ? { issuesUrl: p.issuesUrl as string } : {}),
      ...(docsUrl !== undefined ? { docsUrl } : {}),
      ...(screenshots !== undefined ? { screenshots } : {}),
      ...(deprecated !== undefined ? { deprecated } : {}),
      ...(icon !== undefined ? { icon } : {}),
      ...(typeof p.official === 'boolean' ? { official: p.official } : {}),
      ...(tags !== undefined ? { tags: [...tags] } : {}),
      versions
    },
    unavailable
  }
}

function publishersOf(v: unknown, problems: string[]): CatalogPublisher[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v) || v.length > MAX_PLUGINS) {
    problems.push(`publishers must be a list of at most ${MAX_PLUGINS}`)
    return undefined
  }
  const out: CatalogPublisher[] = []
  for (const x of v) {
    if (!isObject(x) || typeof x.id !== 'string' || !PUBLISHER.test(x.id)) {
      problems.push('publishers: an entry needs an id of lower-case letters, digits and -, at most 64')
      continue
    }
    const name = text(x.name, TEXT_MAX)
    if (name === null) problems.push(`publishers: ${x.id}: name must be text of 1 to ${TEXT_MAX} characters`)
    const ids = Array.isArray(x.ids) && x.ids.length >= 1 && x.ids.length <= MAX_PUBLISHER_IDS ? x.ids : null
    if (ids === null || !ids.every((i) => typeof i === 'string' && (SCOPE_ALL.test(i) || npmNameProblem(i) === null)))
      problems.push(`publishers: ${x.id}: ids must list 1 to ${MAX_PUBLISHER_IDS} package names or @scope/*`)
    else if (name !== null) {
      if (out.some((o) => o.id === x.id)) problems.push(`publishers names ${x.id} twice`)
      else out.push({ id: x.id, name, ids: [...(ids as string[])] })
    }
  }
  return out
}

/** The index `source` holds, or every problem with it. */
export function parseCatalog(source: string): { ok: true; catalog: Catalog } | { ok: false; problems: string[] } {
  const read = parseStrictJson(source)
  if (!read.ok) return { ok: false, problems: [read.problem === 'not JSON' ? 'the index is not JSON' : `the index is not read one way only: ${read.problem}`] }
  const raw = read.value
  if (!isObject(raw)) return { ok: false, problems: ['the index is not a JSON object'] }
  const problems: string[] = []
  if (raw.schemaVersion !== CATALOG_SCHEMA_VERSION) problems.push(`schemaVersion ${String(raw.schemaVersion)} is not one this Astera reads (${CATALOG_SCHEMA_VERSION})`)
  // A safe whole number: a sequence of 1e300 would set a floor no later index could pass (final review I2)
  if (typeof raw.sequence !== 'number' || !Number.isSafeInteger(raw.sequence) || raw.sequence < 1) problems.push('sequence must be a whole number of 1 or more')
  const expires = typeof raw.expires === 'string' ? Date.parse(raw.expires) : NaN
  if (!Number.isFinite(expires)) problems.push('expires must be a date and time')
  const generatedAt = raw.generatedAt === undefined ? undefined : typeof raw.generatedAt === 'string' ? Date.parse(raw.generatedAt) : NaN
  if (generatedAt !== undefined && !Number.isFinite(generatedAt)) problems.push('generatedAt must be a date and time')
  const publishers = publishersOf(raw.publishers, problems)
  const plugins: CatalogEntry[] = []
  const unavailable: CatalogUnavailable[] = []
  const ids = new Set<string>()
  if (!Array.isArray(raw.plugins) || raw.plugins.length > MAX_PLUGINS) problems.push(`plugins must be a list of at most ${MAX_PLUGINS}`)
  else
    for (const p of raw.plugins) {
      const e = entryOf(p, problems)
      if (e === null) continue
      const id = e.kind === 'entry' ? e.entry.id : e.id
      if (ids.has(id)) {
        problems.push(`plugins names ${id} twice`)
        continue
      }
      ids.add(id)
      if (e.kind === 'unavailable') unavailable.push({ id: e.id, reason: e.reason })
      else {
        plugins.push(e.entry)
        unavailable.push(...e.unavailable)
      }
    }
  const revoked: CatalogRevocation[] = []
  if (raw.revoked !== undefined && !Array.isArray(raw.revoked)) problems.push('revoked must be a list')
  else
    for (const r of (raw.revoked as unknown[] | undefined) ?? []) {
      if (!isObject(r) || typeof r.id !== 'string' || npmNameProblem(r.id) !== null) {
        problems.push('revoked: an entry does not name a plugin')
        continue
      }
      if (r.version !== '*' && !isSemver(r.version)) {
        problems.push(`revoked: ${r.id}: version ${String(r.version)} must be a semver version or *`)
        continue
      }
      const reason = text(r.reason, REASON_MAX)
      if (reason === null) {
        problems.push(`revoked: ${r.id}: reason must be text of 1 to ${REASON_MAX} characters`)
        continue
      }
      revoked.push({ id: r.id, version: r.version as string, reason })
    }
  if (problems.length > 0) return { ok: false, problems }
  // A replacement is another entry this Astera read from the same index; anything else is dropped, the reason kept
  for (const e of plugins)
    if (e.deprecated?.replacement !== undefined && (e.deprecated.replacement === e.id || !plugins.some((x) => x.id === e.deprecated?.replacement)))
      e.deprecated = { reason: e.deprecated.reason }
  return {
    ok: true,
    catalog: {
      sequence: raw.sequence as number,
      expires,
      ...(generatedAt !== undefined ? { generatedAt } : {}),
      ...(publishers !== undefined ? { publishers } : {}),
      plugins,
      revoked,
      unavailable
    }
  }
}

/** Why an index's generatedAt cannot be believed at `now`: more than a day in the future (PE-C, every catalog). */
export function generatedAtProblem(c: Pick<Catalog, 'generatedAt'>, now: number): string | null {
  if (c.generatedAt === undefined || c.generatedAt <= now + CATALOG_GENERATED_SKEW_MS) return null
  return `the index says it was generated at ${new Date(c.generatedAt).toISOString()}, more than a day in the future`
}

/** Whether a publisher's ids cover a plugin id: the exact name, or `@scope/*` for a package of that scope. */
export const covers = (ids: readonly string[], id: string): boolean => ids.some((x) => x === id || (x.endsWith('/*') && id.startsWith(x.slice(0, -1))))

/** Each plugin's publisher is listed, and that publisher's ids cover the plugin's id (PE-C, official catalog only). */
export function publisherProblems(c: Pick<Catalog, 'plugins' | 'publishers'>): string[] {
  // The list must be there; an empty one is an index with no plugin yet, and each plugin it would hold fails on its own
  if (c.publishers === undefined) return ['the index lists no publishers']
  const out: string[] = []
  for (const p of c.plugins) {
    const owner = c.publishers.find((x) => x.id === p.publisher)
    if (!owner) out.push(`${p.id} is published as ${p.publisher}, which the publishers list does not name`)
    else if (!covers(owner.ids, p.id)) out.push(`${p.id} is published as ${p.publisher}, whose ids do not include it`)
  }
  return out
}

/** The rules only the built-in official catalog is held to (PE-C): its index is good for at most 180 days after it
 *  was generated (or after `now`, when it does not say), and every plugin's publisher owns its id. */
export function officialProblems(c: Catalog, now: number): string[] {
  const out: string[] = []
  if (c.expires - (c.generatedAt ?? now) > CATALOG_EXPIRES_CEILING_DAYS * DAY_MS)
    out.push(`the index expires more than ${CATALOG_EXPIRES_CEILING_DAYS} days after it was generated`)
  return [...out, ...publisherProblems(c)]
}

/** Why `version` of `id` is revoked, or null. */
export function isRevoked(c: Pick<Catalog, 'revoked'>, id: string, version: string): string | null {
  return c.revoked.find((r) => r.id === id && (r.version === '*' || r.version === version))?.reason ?? null
}

export const isExpired = (c: Pick<Catalog, 'expires'>, now: number): boolean => now > c.expires

/** -1, 0 or 1 by release, then a prerelease before its release, its dot parts compared as semver does: numbers by
 *  value and below words, words by text, a shorter run of equal parts first (final review m6). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): [number[], string[]] => {
    const [core, pre = ''] = v.split('+')[0].split(/-(.*)/s)
    return [core.split('.').map(Number), pre === '' ? [] : pre.split('.')]
  }
  const [ca, pa] = parse(a)
  const [cb, pb] = parse(b)
  for (let i = 0; i < 3; i++) if (ca[i] !== cb[i]) return ca[i] < cb[i] ? -1 : 1
  if (pa.length === 0 || pb.length === 0) return pa.length === pb.length ? 0 : pa.length === 0 ? 1 : -1
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const x = pa[i]
    const y = pb[i]
    if (x === y) continue
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1
    if (nx !== ny) return nx ? -1 : 1
    return x < y ? -1 : 1
  }
  return pa.length === pb.length ? 0 : pa.length < pb.length ? -1 : 1
}

/** Whether `v` runs on `p` (PE-E): a version that names no platform runs on every one. */
export function runsOn(v: Pick<CatalogVersion, 'platforms'>, p: CatalogPlatform): boolean {
  return v.platforms === undefined || v.platforms.some((x) => x.os === p.os && x.arch === p.arch)
}

/** The highest version of `entry` this Astera runs on `platform` that is not revoked, or null. */
export function latestCompatible(entry: CatalogEntry, hostVersion: string, revoked: (version: string) => string | null, platform: CatalogPlatform): CatalogVersion | null {
  return (
    [...entry.versions]
      .filter((v) => satisfiesRange(hostVersion, v.asteraRange) === true && runsOn(v, platform) && revoked(v.version) === null)
      .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null
  )
}

/** Why the package installed for `entry`'s `version` is not what the catalog lists, or null: the same id, version,
 *  trust level and (when the version names one) Plugin API, asking for no permission the version does not list. */
export function entryMismatch(
  m: Pick<PluginManifest, 'id' | 'version' | 'trust' | 'permissions' | 'apiVersion'>,
  entry: Pick<CatalogEntry, 'id' | 'trustLevel'>,
  version: Pick<CatalogVersion, 'version' | 'permissions' | 'apiVersion'>
): string | null {
  if (m.id !== entry.id) return `the package is ${m.id}, the catalog lists ${entry.id}`
  if (m.version !== version.version) return `the package is version ${m.version}, the catalog lists ${version.version}`
  if (m.trust !== entry.trustLevel) return `the package is ${m.trust}, the catalog lists it as ${entry.trustLevel}`
  if (version.apiVersion !== undefined && m.apiVersion !== version.apiVersion) return `the package speaks Plugin API ${m.apiVersion}, the catalog lists ${version.apiVersion}`
  const extra = m.permissions.filter((p) => !version.permissions.includes(p))
  if (extra.length > 0) return `the package asks for ${extra.join(', ')}, which the catalog does not list`
  return null
}
