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

/** Keeps the BACKUPS_KEPT newest and every one `keep` names; deletes the rest, and folders that never finished. */
export async function pruneBackups(profileDir: string, folder: string, keep: readonly string[]): Promise<void> {
  const root = backupsDir(profileDir, folder)
  const finished = await listBackups(profileDir, folder)
  const kept = new Set([...finished.slice(0, BACKUPS_KEPT).map((b) => b.name), ...keep])
  for (const n of await folders(root)) if (!kept.has(n)) await fs.rm(path.join(root, n), { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
}
