// The CLI's plugin changes with no Host (PE-D part 3, spec §5.3 "Safe Mode/CLI는 Marketplace UI가 열리지 않아도 서드파티 플러그인
// 비활성화 및 문제 버전 제거가 가능해야 한다"): turning plugins off and removing one, edited in the profile as the Host would
// edit it, when the Host is what will not start. A Host that starts meanwhile waits for the edit: the plugin manager takes
// the same lock around its first sweep and its start of the plugins, and the CLI holds it for its whole edit.
import { existsSync, promises as fs } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { withFileLock } from '../../core/fileLock'
import { AUDIT_FILE, createPluginAudit } from '../../core/plugins/pluginAudit'
import { forgetPluginData, keptPluginData } from './pluginData'
import { anyDataAt, removalDetail, removalWarning, removePluginData } from './pluginRemoval'
import { moveRetrying, type Rename } from './moves'
import { pluginsRoot, previousFolder, readRegistry, writeRegistry } from './registry'
import { pluginLogFile } from './runtime'
import { pluginFolderName } from '../../core/plugins/manifest'

/** How long a living holder keeps the edit lock (final review m5): a removal on a slow disk outlasts the file lock's usual
 *  30 s, and a holder that is gone loses it at once anyway. */
const EDIT_LOCK_STALE_MS = 10 * 60 * 1000

/** Runs `fn` holding the plugins folder's edit lock (its `.lock` file, gone once released). With no plugins folder there is
 *  nothing to edit, and no folder is made for the lock. */
export async function withPluginsEditLock<T>(root: string, fn: () => Promise<T>, o: { waitMs?: number } = {}): Promise<T> {
  if (!existsSync(root)) return fn()
  return withFileLock(root, fn, { waitMs: o.waitMs ?? 30_000, staleMs: EDIT_LOCK_STALE_MS })
}

/** A change refused with no Host, with the status the Host would answer. */
export class OfflineRefused extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const NO_HOST = 'set with no Host running'

/** The audit line the Host would write, written by the CLI. */
async function record(profileDir: string, rec: { plugin: string; event: 'disabled' | 'removed'; version?: string; detail: string }): Promise<void> {
  const audit = createPluginAudit({ file: path.join(pluginsRoot(profileDir), AUDIT_FILE) })
  audit.record({ ...rec, by: 'cli' })
  await audit.drain()
}

/** Turns one plugin (`id`) or every enabled one (`all`) off in the profile's registry. */
export async function disableOffline(profileDir: string, a: { id?: string; all?: boolean }): Promise<{ disabled: string[]; offline: true }> {
  if (a.id !== undefined && a.all === true) throw new OfflineRefused(400, 'plugins disable takes --id or --all, not both')
  // As the Host refuses a disable that names no plugin (final review m6)
  if (a.id === undefined && a.all !== true) throw new OfflineRefused(400, 'plugins-disable needs --id or --all')
  const root = pluginsRoot(profileDir)
  const records = await readRegistry(root)
  if (a.id !== undefined && !records.some((r) => r.id === a.id)) throw new OfflineRefused(404, `no plugin ${a.id} is installed`)
  const off = records.filter((r) => r.enabled && (a.all === true || r.id === a.id)).map((r) => r.id)
  if (off.length > 0) await writeRegistry(root, records.map((r) => (off.includes(r.id) ? { ...r, enabled: false } : r)))
  for (const id of off) await record(profileDir, { plugin: id, event: 'disabled', detail: NO_HOST })
  return { disabled: off, offline: true }
}

/** Removes a plugin from the profile as the Host would (its copy, its previous copy, its record, its log; its data as a
 *  removal handles it), or deletes the kept data of an id no longer installed. */
export async function removeOffline(
  profileDir: string,
  a: { id: string; deleteData: boolean },
  o: { rename?: Rename; waitsMs?: readonly number[]; now?: () => number; removeTree?: (p: string) => Promise<void> } = {}
): Promise<Record<string, unknown>> {
  const root = pluginsRoot(profileDir)
  const records = await readRegistry(root)
  const r = records.find((x) => x.id === a.id)
  if (!r) {
    // Kept data, or what a removal stopped half way left with no note (final review I3)
    const folder = pluginFolderName(a.id)
    if ((await keptPluginData(profileDir, folder)) === null && !(await anyDataAt(profileDir, folder))) throw new OfflineRefused(404, `no plugin ${a.id} is installed`)
    await forgetPluginData(profileDir, folder)
    const deleted = { id: a.id, removed: false, keptDataDeleted: true }
    await record(profileDir, { plugin: a.id, event: 'removed', detail: `with no Host running; ${removalDetail(deleted, false)}` })
    return { ...deleted, offline: true }
  }
  const installed = path.join(root, 'installed')
  const final = path.join(installed, r.folder)
  const retired = existsSync(final) ? path.join(installed, `.retired-${r.folder}-${randomBytes(6).toString('hex')}`) : null
  const moves = { ...(o.rename ? { rename: o.rename } : {}), ...(o.waitsMs ? { waitsMs: o.waitsMs } : {}) }
  if (retired) {
    try {
      await moveRetrying(final, retired, moves)
    } catch {
      throw new OfflineRefused(409, `${final} is in use (a plugin process may still run); close it and remove again`)
    }
  }
  try {
    await writeRegistry(root, records.filter((x) => x.id !== a.id))
  } catch (e) {
    if (retired) await moveRetrying(retired, final, moves).catch(() => {})
    throw e
  }
  // Its data right after the record goes, before the slow deletions below, as the Host does (final review I3)
  const done = await removePluginData(profileDir, r.folder, { id: r.id, source: r.source, deleteData: a.deleteData, at: (o.now ?? Date.now)() })
  const warning = removalWarning(r.id, done)
  const answer = {
    id: r.id,
    version: r.version,
    removed: true,
    ...(done.kept ? { kept: done.kept } : {}),
    deletedSecrets: done.deletedSecrets,
    ...(warning !== undefined ? { warning } : {})
  }
  const rmTree = (p: string): Promise<void> => (o.removeTree ?? ((x: string) => fs.rm(x, { recursive: true, force: true, maxRetries: 3 })))(p).catch(() => {})
  if (retired) await rmTree(retired)
  await rmTree(path.join(installed, previousFolder(r.folder)))
  const log = pluginLogFile(profileDir, r.folder)
  await Promise.all([fs.rm(log, { force: true }), fs.rm(`${log}.1`, { force: true })]).catch(() => {})
  const detail = removalDetail(answer, a.deleteData)
  await record(profileDir, { plugin: r.id, event: 'removed', version: r.version, detail: `with no Host running${detail !== undefined ? `; ${detail}` : ''}` })
  return { ...answer, offline: true }
}
