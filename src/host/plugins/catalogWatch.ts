// The Host's watch on the catalog (PE-D part 2a, spec §4.3 and §5.2): the switch that lets it check by itself, whether
// an install came from the catalog that is set, and what that catalog's last verified index says about it. Only an
// install from that catalog is turned off by its revocations and offered its versions (part 1's source pinning); an
// install from anywhere else is only warned, since nothing says its bytes are the catalog's.
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { compareVersions, isRevoked, latestCompatible, runsOn, type Catalog, type CatalogDeprecation, type CatalogPlatform } from '../../core/plugins/catalog'
import { satisfiesRange } from '../../core/plugins/manifest'
import { moveRetrying } from './moves'
import type { PluginRecord } from './registry'

/** Beside the catalog source file, not in it: going back to the official catalog deletes that file, not this choice. */
export const CATALOG_WATCH_FILE = 'catalog-watch.json'

/** How often the Host checks the catalog while it runs and a plugin is installed. */
export const CATALOG_CHECK_EVERY_MS = 6 * 60 * 60 * 1000

/** Whether the Host checks the catalog by itself: on until the person turns it off, and on again if the file is damaged. */
export async function readAutoCheck(root: string): Promise<boolean> {
  try {
    const v = JSON.parse(await fs.readFile(path.join(root, CATALOG_WATCH_FILE), 'utf8')) as { autoCheck?: unknown }
    return v.autoCheck !== false
  } catch {
    return true
  }
}

export async function writeAutoCheck(root: string, on: boolean): Promise<void> {
  const file = path.join(root, CATALOG_WATCH_FILE)
  await fs.mkdir(root, { recursive: true })
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  await fs.writeFile(tmp, `${JSON.stringify({ version: 1, autoCheck: on }, null, 2)}\n`, 'utf8')
  try {
    await moveRetrying(tmp, file)
  } catch (e) {
    await fs.rm(tmp, { force: true })
    throw e
  }
}

/** Whether `source` is an install from the catalog at `catalogUrl` whose entry is published by `publisher`. A record from
 *  before PE-D part 1 names neither, and counts as from it. */
export function fromCatalog(source: PluginRecord['source'], catalogUrl: string, publisher: string | undefined): boolean {
  if (source.kind !== 'catalog') return false
  if (source.index !== undefined && source.index !== catalogUrl) return false
  return source.publisher === undefined || publisher === undefined || source.publisher === publisher
}

/** The versions an install from the catalog at `c.url` can go back to (PE-D part 2b): lower than the installed one, run by
 *  this Astera and not revoked, newest first. None from an expired index, which installs nothing, or for another source. */
export function olderVersions(r: PluginRecord, c: { catalog: Catalog | null; expired?: boolean; url: string }, hostVersion: string, platform: CatalogPlatform): string[] {
  const catalog = c.catalog
  if (!catalog || c.expired === true) return []
  const entry = catalog.plugins.find((e) => e.id === r.id)
  if (!entry || !fromCatalog(r.source, c.url, entry.publisher)) return []
  return entry.versions
    .filter((v) => compareVersions(v.version, r.version) < 0 && satisfiesRange(hostVersion, v.asteraRange) === true && runsOn(v, platform) && isRevoked(catalog, r.id, v.version) === null)
    .map((v) => v.version)
    .sort((a, b) => compareVersions(b, a))
}

/** What the catalog's last verified index says about an installed plugin. */
export interface CatalogFacts {
  /** This catalog revoked the installed version: it is turned off. */
  revoked?: string
  /** For a revoked install, the newest compatible version the index offers that is newer than it. */
  replacement?: { version: string }
  /** The newest compatible, non-revoked version newer than the installed one. */
  update?: { version: string }
  /** The index revokes this id and version, but the install came from somewhere else: a warning only. */
  catalogRevoked?: string
  /** This catalog says the plugin is no longer maintained (PE-J), with the replacement's name when it lists it. Only for an
   *  install from this catalog: another source under the same id may be a fork that is maintained. */
  deprecated?: CatalogDeprecation & { replacementName?: string }
}

/** The facts for `r` from the index `c` (the configured catalog's, at `url`). An expired index still revokes but offers
 *  nothing to install, as installing from it is refused. An older version is never offered: going back is a rollback. */
export function catalogFacts(r: PluginRecord, c: { catalog: Catalog | null; expired?: boolean; url: string }, hostVersion: string, platform: CatalogPlatform): CatalogFacts {
  const catalog = c.catalog
  if (!catalog) return {}
  const why = isRevoked(catalog, r.id, r.version)
  const entry = catalog.plugins.find((e) => e.id === r.id)
  if (!fromCatalog(r.source, c.url, entry?.publisher)) return why !== null ? { catalogRevoked: why } : {}
  const best = entry && c.expired !== true ? latestCompatible(entry, hostVersion, (version) => isRevoked(catalog, r.id, version), platform) : null
  const newer = best !== null && compareVersions(best.version, r.version) > 0 ? { version: best.version } : null
  const named = entry?.deprecated?.replacement !== undefined ? catalog.plugins.find((e) => e.id === entry.deprecated?.replacement)?.name : undefined
  const deprecated = entry?.deprecated ? { deprecated: { ...entry.deprecated, ...(named !== undefined ? { replacementName: named } : {}) } } : {}
  if (why !== null) return { revoked: why, ...(newer ? { replacement: newer } : {}), ...deprecated }
  return { ...(newer ? { update: newer } : {}), ...deprecated }
}
