// A plugin's data backed up before its version changes (PE-D part 2b, spec §5.2 "업데이트 전 설정과 panel storage를
// 백업"): one folder per backup under `<plugins root>/backups/<folder>/`, its `backup.json` written last, so a folder
// without one is a backup that never finished. The three newest are kept, and any a caller still needs.
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { backupsDir, copyPluginData, type BackedUp } from './pluginData'

export const BACKUPS_KEPT = 3
const VERSION = 1
const KINDS: readonly BackedUp[] = ['settings', 'storage', 'panel']

export interface PluginBackup {
  /** The folder's name under the plugin's backups folder. */
  name: string
  dir: string
  /** The version whose data it holds. */
  from: string
  at: number
  files: BackedUp[]
}

/** Backs up the plugin's data as `from` left it. Throws when it cannot, leaving no folder behind. */
export async function takeBackup(profileDir: string, folder: string, plugin: string, from: string, at: number): Promise<PluginBackup> {
  const name = `${from}-${at}-${randomBytes(3).toString('hex')}`
  const dir = path.join(backupsDir(profileDir, folder), name)
  try {
    await fs.mkdir(dir, { recursive: true })
    const files = await copyPluginData(profileDir, folder, dir)
    await fs.writeFile(path.join(dir, 'backup.json'), `${JSON.stringify({ version: VERSION, plugin, from, at, files }, null, 2)}\n`, 'utf8')
    return { name, dir, from, at, files }
  } catch (e) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    throw e
  }
}

/** The backup in `dir`, or null when it never finished or does not read as one. */
async function readBackup(dir: string): Promise<PluginBackup | null> {
  try {
    const v = JSON.parse(await fs.readFile(path.join(dir, 'backup.json'), 'utf8')) as Record<string, unknown>
    if (v.version !== VERSION || typeof v.from !== 'string' || typeof v.at !== 'number' || !Array.isArray(v.files)) return null
    const files = KINDS.filter((k) => (v.files as unknown[]).includes(k))
    return { name: path.basename(dir), dir, from: v.from, at: v.at, files }
  } catch {
    return null
  }
}

/** The folders under the plugin's backups folder, by name. */
const folders = async (root: string): Promise<string[]> =>
  (await fs.readdir(root, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name)

/** The plugin's finished backups, newest first. */
export async function listBackups(profileDir: string, folder: string): Promise<PluginBackup[]> {
  const root = backupsDir(profileDir, folder)
  const read = await Promise.all((await folders(root)).map((n) => readBackup(path.join(root, n))))
  return read.filter((b): b is PluginBackup => b !== null).sort((x, y) => y.at - x.at || (x.name < y.name ? 1 : x.name > y.name ? -1 : 0))
}

/** The marker a change writes before it restores a backup and deletes once its record is written (part 1's standard for
 *  a Host stopped half way): it names the backup of the data as it was, the version being left (`from`) and the one
 *  being installed (`to`). The next start puts that data back only while the record still names `from` (the change did
 *  not finish); a record naming anything else means the change finished or the plugin moved on since, and the marker
 *  goes with nothing restored (final review I2). */
export const RESTORE_MARKER = 'restoring.json'

export async function writeRestoreMarker(profileDir: string, folder: string, backup: string, from: string, to: string): Promise<void> {
  const root = backupsDir(profileDir, folder)
  await fs.mkdir(root, { recursive: true })
  await fs.writeFile(path.join(root, RESTORE_MARKER), `${JSON.stringify({ version: VERSION, backup, from, to })}\n`, 'utf8')
}

/** The marker, or null when there is none or it does not read as one. */
export async function readRestoreMarker(profileDir: string, folder: string): Promise<{ backup: string; from: string; to: string } | null> {
  try {
    const v = JSON.parse(await fs.readFile(path.join(backupsDir(profileDir, folder), RESTORE_MARKER), 'utf8')) as Record<string, unknown>
    return v.version === VERSION && typeof v.backup === 'string' && typeof v.from === 'string' && typeof v.to === 'string' ? { backup: v.backup, from: v.from, to: v.to } : null
  } catch {
    return null
  }
}

export const removeRestoreMarker = (profileDir: string, folder: string): Promise<void> =>
  fs.rm(path.join(backupsDir(profileDir, folder), RESTORE_MARKER), { force: true, maxRetries: 3 })

/** Keeps the BACKUPS_KEPT newest and every one `keep` names; deletes the rest, and folders that never finished. */
export async function pruneBackups(profileDir: string, folder: string, keep: readonly string[]): Promise<void> {
  const root = backupsDir(profileDir, folder)
  const finished = await listBackups(profileDir, folder)
  const kept = new Set([...finished.slice(0, BACKUPS_KEPT).map((b) => b.name), ...keep])
  for (const n of await folders(root)) if (!kept.has(n)) await fs.rm(path.join(root, n), { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
}
