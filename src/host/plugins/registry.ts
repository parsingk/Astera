// `<profile>/plugins/plugins.json`: the plugins this profile has installed and what the person granted each (plugin
// runtime design P4). The Host is its only writer, so a write is a whole file through a temp file and a rename.
import { promises as fs } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { isSemver, type PluginPermission, type PluginUiPermission } from '../../core/plugins/manifest'
import { originOf, type OriginGrant } from '../../core/plugins/broker'
import { moveRetrying, transient, type Rename } from './moves'

export interface PluginRecord {
  id: string
  /** The version installed, as its package.json said when it was installed. */
  version: string
  /** The folder under `<profile>/plugins/installed` (`pluginFolderName`). */
  folder: string
  enabled: boolean
  /** What the person approved: a subset of what the plugin asks for (spec §11); a Plugin API 2 plugin's UI permissions too. */
  granted: (PluginPermission | PluginUiPermission)[]
  installedAt: number
  /** Minted when the plugin is installed with no record before it and kept by every update, so a plugin removed and
   *  installed again under the same id is told apart from an update (the app wipes its panel storage then; Phase 2 gate
   *  final review I2). A record from an Astera before it has none, and gets one at its next install. */
  installId?: string
  /** Where it was installed from: a folder, an npm package by the spec the person gave and the version it was
   *  (plugins 2e), or a package file (`plugins pack`, Phase 2 step 4a) by its path and the sha256 of the bytes installed. */
  source:
    | { kind: 'folder'; path: string }
    | { kind: 'npm'; spec: string; version: string }
    | { kind: 'file'; path: string; sha256: string }
    /** Phase 4: an exact version from a signed catalog, by the artifact's address and sha256; PE-D part 1 adds the index it
     *  came from and the entry's publisher, absent on a record from before. */
    | { kind: 'catalog'; id: string; version: string; sha256: string; url: string; index?: string; publisher?: string }
  /** The origins its panels may reach (PE-B part 1): granted with the install for an origin its manifest declares, or by
   *  the person answering a prompt. Absent when there are none. */
  origins?: OriginGrant[]
  /** Installed by `astera plugins dev` (PE-B part 3), which removes it when it stops; any other install of the id writes
   *  none. Absent for every other install. */
  dev?: true
  /** PE-D part 1: this copy is under its health check, from the moment it is in place until the check ends. A Host that
   *  starts and finds it checks it again. */
  /** `recheck`: the copy passed a check before (a restored previous version), so it counts as verified while it is checked
   *  again (final review). */
  activation?: { state: 'checking'; since: number; operationId: string; recheck?: true }
  /** PE-D part 1: what `installed/.previous-<folder>` holds, the last verified copy, so a rollback restores the record as
   *  it was for that copy. */
  /** `data` (PE-D part 2b): the backup of the data as it was before a going back restored another, named while that
   *  going back is checked, so its rollback restores it too. */
  previous?: { version: string; source: PluginRecord['source']; granted: PluginRecord['granted']; origins?: OriginGrant[]; installedAt: number; data?: string }
  /** PE-D part 1: the last automatic rollback, shown until the next install of the id. */
  rolledBack?: { from: string; to: string; reason: string; at: number }
  /** PE-D part 1 final review: this copy failed its check, and why. It is never kept as the previous version until a check
   *  of it passes; the runtime's own word for a failure ends with a stop or a restart, this does not. */
  checkFailed?: { reason: string; at: number }
  /** PE-D part 2b: auto-update installs only a version newer than this one, the version a person went back from. */
  autoUpdateSkip?: string
  /** PE-E part 1: auto-update does not install this version again: the person cancelled its auto-update. Gone with any
   *  change of the switch and with any install. */
  autoUpdateCancelled?: string
  /** PE-D part 2b: the person let this install from the catalog update by itself; kept by every install of the id. */
  autoUpdate?: true
  /** PE-D part 2b: the last update auto-update made, shown until the next install or a rollback. */
  autoUpdated?: { from: string; to: string; at: number }
}

/** Where a plugin's previous verified copy waits (PE-D part 1), beside its active copy under `installed`. */
export const previousFolder = (folder: string): string => `.previous-${folder}`

const FILE = 'plugins.json'
const VERSION = 1

export const pluginsRoot = (profileDir: string): string => path.join(profileDir, 'plugins')

/** A registry that is there and cannot be read. Never read as empty: a write would then drop every other plugin's
 *  record and grant, so every change is refused until a person repairs the file. */
export class RegistryUnreadable extends Error {
  readonly code = 'PLUGIN_REGISTRY_UNREADABLE'
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A folder name that stays one folder under the plugins root. */
const isFolderName = (v: unknown): v is string =>
  typeof v === 'string' && v !== '' && v !== '.' && v !== '..' && !/[\\/]/.test(v)

const isGrant = (g: unknown): g is OriginGrant =>
  isObject(g) &&
  typeof g.origin === 'string' &&
  originOf(g.origin) === g.origin &&
  (g.access === 'read' || g.access === 'send') &&
  typeof g.private === 'boolean' &&
  typeof g.at === 'number' &&
  (g.by === 'install' || g.by === 'prompt')

export const isSource = (s: unknown): s is PluginRecord['source'] =>
  isObject(s) &&
  ((s.kind === 'folder' && typeof s.path === 'string') ||
    (s.kind === 'npm' && typeof s.spec === 'string' && typeof s.version === 'string') ||
    (s.kind === 'file' && typeof s.path === 'string' && typeof s.sha256 === 'string') ||
    (s.kind === 'catalog' &&
      typeof s.id === 'string' &&
      typeof s.version === 'string' &&
      typeof s.sha256 === 'string' &&
      typeof s.url === 'string' &&
      (s.index === undefined || typeof s.index === 'string') &&
      (s.publisher === undefined || typeof s.publisher === 'string')))

const isRecord = (v: unknown): v is PluginRecord =>
  isObject(v) &&
  typeof v.id === 'string' &&
  typeof v.version === 'string' &&
  isFolderName(v.folder) &&
  typeof v.enabled === 'boolean' &&
  Array.isArray(v.granted) &&
  v.granted.every((g) => typeof g === 'string') &&
  typeof v.installedAt === 'number' &&
  (v.origins === undefined || Array.isArray(v.origins)) &&
  isSource(v.source)

// PE-D part 1's fields: one that does not read is dropped, never the record (a write would otherwise lose the plugin)
const isActivation = (a: unknown): a is NonNullable<PluginRecord['activation']> =>
  isObject(a) && a.state === 'checking' && typeof a.since === 'number' && typeof a.operationId === 'string' && (a.recheck === undefined || a.recheck === true)
const isCheckFailed = (c: unknown): c is NonNullable<PluginRecord['checkFailed']> => isObject(c) && typeof c.reason === 'string' && typeof c.at === 'number'
const isPrevious = (p: unknown): p is NonNullable<PluginRecord['previous']> =>
  isObject(p) &&
  typeof p.version === 'string' &&
  isSource(p.source) &&
  Array.isArray(p.granted) &&
  p.granted.every((g) => typeof g === 'string') &&
  typeof p.installedAt === 'number' &&
  (p.origins === undefined || (Array.isArray(p.origins) && p.origins.every(isGrant)))
const isAutoUpdated = (a: unknown): a is NonNullable<PluginRecord['autoUpdated']> =>
  isObject(a) && typeof a.from === 'string' && typeof a.to === 'string' && typeof a.at === 'number'
const isRolledBack = (r: unknown): r is NonNullable<PluginRecord['rolledBack']> =>
  isObject(r) && typeof r.from === 'string' && typeof r.to === 'string' && typeof r.reason === 'string' && typeof r.at === 'number'

/** The waits between tries of a refused read, about 1.5 s in all: the file is replaced by a rename (writeRegistry), and
 *  Windows refuses to open it for a moment while that happens (found by PE-J's CI). */
export const READ_WAITS_MS: readonly number[] = [50, 100, 200, 400, 800]

export async function readRegistry(
  root: string,
  o: { readFile?: (file: string) => Promise<string>; waitsMs?: readonly number[] } = {}
): Promise<PluginRecord[]> {
  const file = path.join(root, FILE)
  const read = o.readFile ?? ((f: string) => fs.readFile(f, 'utf8'))
  const waits = o.waitsMs ?? READ_WAITS_MS
  let text: string
  for (let i = 0; ; i++) {
    try {
      text = await read(file)
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      if (i >= waits.length || !transient(e)) throw e
      await new Promise((r) => setTimeout(r, waits[i]))
    }
  }
  const unreadable = (why: string): RegistryUnreadable =>
    new RegistryUnreadable(`${file} ${why}; fix it or delete it (deleting forgets every installed plugin)`)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw unreadable('is not JSON')
  }
  if (!isObject(parsed) || parsed.version !== VERSION) throw unreadable(`is not a version ${VERSION} plugin registry`)
  if (!Array.isArray(parsed.plugins)) throw unreadable('has no plugins list')
  const bad = parsed.plugins.findIndex((r) => !isRecord(r))
  if (bad >= 0) throw unreadable(`has a record it cannot read (plugins[${bad}])`)
  // A grant that cannot be read is dropped, not the plugin: a request to its origin asks again (final review m12). A dev
  // mark is only ever true; anything else there is no mark.
  return (parsed.plugins as PluginRecord[]).map((record) => {
    const { dev, activation, previous, rolledBack, checkFailed, autoUpdateSkip, autoUpdateCancelled, autoUpdate, autoUpdated, ...unmarked } = record
    const r: PluginRecord = {
      ...unmarked,
      ...(dev === true ? { dev } : {}),
      ...(isActivation(activation) ? { activation } : {}),
      // A backup name that does not read is dropped, never the previous version it rides on (final review M2)
      ...(isPrevious(previous) ? { previous: isFolderName(previous.data) || previous.data === undefined ? previous : (({ data: _d, ...rest }) => rest)(previous) } : {}),
      ...(isRolledBack(rolledBack) ? { rolledBack } : {}),
      ...(isCheckFailed(checkFailed) ? { checkFailed } : {}),
      ...(isSemver(autoUpdateSkip) ? { autoUpdateSkip } : {}),
      ...(isSemver(autoUpdateCancelled) ? { autoUpdateCancelled } : {}),
      ...(autoUpdate === true ? { autoUpdate } : {}),
      ...(isAutoUpdated(autoUpdated) ? { autoUpdated } : {})
    }
    if (r.origins === undefined) return r
    const origins = r.origins.filter(isGrant)
    const { origins: _all, ...rest } = r
    return origins.length > 0 ? { ...rest, origins } : rest
  })
}

export async function writeRegistry(
  root: string,
  records: readonly PluginRecord[],
  o: { rename?: Rename; waitsMs?: readonly number[] } = {}
): Promise<void> {
  await fs.mkdir(root, { recursive: true })
  const file = path.join(root, FILE)
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  await fs.writeFile(tmp, `${JSON.stringify({ version: VERSION, plugins: records }, null, 2)}\n`, 'utf8')
  try {
    await moveRetrying(tmp, file, o)
  } catch (e) {
    await fs.rm(tmp, { force: true })
    throw e
  }
}
