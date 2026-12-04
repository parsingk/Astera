// What a plugin's removal keeps (PE-D part 3, spec §5.3 "제거 시 설정·사용자 데이터 삭제 여부는 별도 선택으로 제공하며 기본적으로
// 보존한다. credential grant를 철회하고 남은 토큰 또는 데이터의 범위를 안내한다"): its setting values, its panel storage and its
// backups stay, with a note naming the source it came from; its secrets (the person's decision 1), which origins each panel
// secret may go to, its event cursor and its log go. Only an install from the same source takes the kept data over, so a
// package from elsewhere under the same id never finds another plugin's data. The Host and the CLI with no Host both use it.
import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import {
  cursorFile,
  forgetKeptNote,
  forgetPanelBindings,
  forgetPluginData,
  forgetSecrets,
  keptNoteFile,
  keptPluginData,
  pluginSecrets,
  pluginStorage,
  readSettings,
  secretsDir,
  settingsFile,
  storageFile,
  writeKeptNote
} from './pluginData'
import { listBackups } from './pluginBackups'
import { sourceChanged } from './installSource'
import { pluginsRoot, type PluginRecord } from './registry'

export interface KeptSummary {
  settings: number
  storageBytes: number
  backups: number
  /** The plugins folder the kept data is in. */
  dir: string
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** How many settings, how many bytes of panel storage and how many backups `folder` has, and whether there is any. */
async function countsOf(profileDir: string, folder: string): Promise<{ settings: number; storageBytes: number; backups: number; any: boolean }> {
  const hasSettings = existsSync(settingsFile(profileDir, folder))
  const settings = hasSettings ? await readSettings(profileDir, folder).then((v) => Object.keys(v).length, () => 0) : 0
  const hasStorage = existsSync(storageFile(profileDir, folder))
  const storageBytes = hasStorage ? await pluginStorage(profileDir, folder).bytes() : 0
  const backups = (await listBackups(profileDir, folder)).length
  // An empty settings file (a plugin given only secret settings) or empty storage is nothing stored (PE-D part 3 real run)
  return { settings, storageBytes, backups, any: settings > 0 || storageBytes > EMPTY_STORE_BYTES || backups > 0 }
}

/** The size of an empty store's values (`{}`), as `pluginStorage().bytes()` counts it. */
const EMPTY_STORE_BYTES = 2

/** Handles a removed plugin's data: everything goes with `deleteData`; otherwise the secrets, panel bindings and cursor go
 *  and the rest is kept with a note. Answers what was kept, the secret names deleted, and what could not be deleted. */
export async function removePluginData(
  profileDir: string,
  folder: string,
  o: { id: string; source: PluginRecord['source']; deleteData: boolean; at: number; removeFolder?: (p: string) => Promise<void> }
): Promise<{ kept?: KeptSummary; deletedSecrets: string[]; left?: string }> {
  // Named only when the store opens: one it refuses (a folder whose permissions are open, as a copied profile can have)
  // is still deleted below, unnamed, rather than leaving the removal half done with no note (PE-D part 3 real run)
  const store = pluginSecrets(profileDir, folder)
  const names = await Promise.all([store.setting.names(), store.secret.names(), store.panel.names()]).then(
    (lists) => [...new Set(lists.flat())].sort(),
    () => [] as string[]
  )
  if (o.deleteData) {
    try {
      await forgetPluginData(profileDir, folder)
      return { deletedSecrets: names }
    } catch (e) {
      return { deletedSecrets: [], left: messageOf(e) }
    }
  }
  const left: string[] = []
  let secretsGone = true
  await forgetSecrets(profileDir, folder, o.removeFolder).catch((e: unknown) => {
    secretsGone = false
    left.push(`${secretsDir(profileDir, folder)} (${messageOf(e)})`)
  })
  await forgetPanelBindings(profileDir, folder).catch((e: unknown) => left.push(messageOf(e)))
  await fs.rm(cursorFile(profileDir, folder), { force: true }).catch((e: unknown) => left.push(messageOf(e)))
  const c = await countsOf(profileDir, folder)
  // The record is gone by now: a note that will not write is said rather than thrown, so the removal still answers
  if (c.any)
    await writeKeptNote(profileDir, folder, { id: o.id, keptAt: o.at, by: 'remove', source: o.source }).catch((e: unknown) =>
      left.push(`${keptNoteFile(profileDir, folder)} (${messageOf(e)})`)
    )
  // Nothing worth keeping: its empty files go rather than wait, unlisted, for the next install of the id
  else
    for (const f of [settingsFile(profileDir, folder), storageFile(profileDir, folder)]) await fs.rm(f, { force: true }).catch((e: unknown) => left.push(messageOf(e)))
  return {
    ...(c.any ? { kept: { settings: c.settings, storageBytes: c.storageBytes, backups: c.backups, dir: pluginsRoot(profileDir) } } : {}),
    deletedSecrets: secretsGone ? names : [],
    ...(left.length > 0 ? { left: left.join('; ') } : {})
  }
}

/** What the audit line of a removal says (PE-D part 3), from its answer: what it could not delete, what it kept, how many
 *  secrets went (names never), or kept data deleted for an id no longer installed. Nothing for a removal that had none. */
export function removalDetail(answer: Record<string, unknown>, deleteData: boolean): string | undefined {
  if (answer.keptDataDeleted === true) return 'deleted the kept data of a removed plugin'
  if (typeof answer.warning === 'string') return answer.warning
  const n = Array.isArray(answer.deletedSecrets) ? answer.deletedSecrets.length : 0
  const secrets = n > 0 ? `deleted ${n} secret${n === 1 ? '' : 's'}` : null
  if (answer.kept !== undefined && answer.kept !== null) return secrets ? `kept its settings and panel data; ${secrets}` : 'kept its settings and panel data'
  if (deleteData) return 'deleted its settings and data'
  return secrets ?? undefined
}

/** Settles kept data before an install of an id with no record: an install from the note's source takes it over (a
 *  non-dev install over a dev note without the dev's secrets and bindings, which were kept only for the next dev); any
 *  other install, or a note naming no source that reads, deletes it. */
export async function settleKeptData(profileDir: string, folder: string, incoming: { source: PluginRecord['source']; dev: boolean }): Promise<'none' | 'taken-over' | 'deleted'> {
  const note = await keptPluginData(profileDir, folder)
  if (note === null) return 'none'
  if (!note.source || sourceChanged(note.source, incoming.source)) {
    await forgetPluginData(profileDir, folder)
    return 'deleted'
  }
  if (note.by === 'dev' && !incoming.dev) {
    await forgetSecrets(profileDir, folder)
    await forgetPanelBindings(profileDir, folder)
  }
  await forgetKeptNote(profileDir, folder)
  return 'taken-over'
}

/** What `settleKeptData` would do for an install from `incoming`, for the approval to say: null with no note. */
export async function keptOf(profileDir: string, folder: string, incoming: PluginRecord['source']): Promise<{ from: PluginRecord['source'] | null; keptAt: number; used: boolean } | null> {
  const note = await keptPluginData(profileDir, folder)
  if (note === null) return null
  return { from: note.source ?? null, keptAt: note.keptAt, used: note.source !== undefined && !sourceChanged(note.source, incoming) }
}

/** The kept data of every removed plugin: each note whose folder no installed record names. */
export async function keptDataList(
  profileDir: string,
  installedFolders: ReadonlySet<string>
): Promise<{ id: string; keptAt: number; from: PluginRecord['source'] | null; settings: number; storageBytes: number; backups: number }[]> {
  const dir = path.join(pluginsRoot(profileDir), 'settings')
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.kept.json')).sort()
  const out: { id: string; keptAt: number; from: PluginRecord['source'] | null; settings: number; storageBytes: number; backups: number }[] = []
  for (const n of names) {
    const folder = n.slice(0, -'.kept.json'.length)
    if (installedFolders.has(folder)) continue
    const note = await keptPluginData(profileDir, folder)
    if (note === null) continue
    const c = await countsOf(profileDir, folder)
    out.push({ id: note.id, keptAt: note.keptAt, from: note.source ?? null, settings: c.settings, storageBytes: c.storageBytes, backups: c.backups })
  }
  return out
}
