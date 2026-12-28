// app-settings.json for a profile no Astera app has ever run (headless runtime design §1, §2): the defaults
// `runtime start` writes when the file is missing, and the few changes `astera settings set` makes on the Runtime's own
// shell. The app stays the file's owner: nothing here replaces a file that exists, and a change keeps every key the app
// wrote.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readFileRetrying } from '../renameRetry'
import { writeThroughTmp } from '../accounts/fileQueue'
import { readDispatchGate, type DispatchGate } from '../host/driver'
import { agentPermissionModeOf } from './agentPermissionMode'
import { readContinuitySettings } from './continuitySettings'
import { RepairNeeded } from './repairNeeded'
import { settingsObjectOf } from './settingsObject'

/**
 * What a Runtime the app never ran starts with.
 *
 * - `manual`: ask mode, the person's decision (design §1); skipping checks is theirs to turn on.
 * - Job Continuity on: the remote Host keeps the durable journal (remote spec §5.2).
 * - The migration marker: a new profile has no old orchestration toggle to migrate, and without the marker the Host
 *   parks dispatch for good (driver.ts, PoC finding 6).
 * - The two first-run values left open: the app reads an existing file as "used before" unless they say `false`
 *   (appSettingsStore.ts), and a person who opens the app on this profile later still gets its first-run screens.
 */
export const HEADLESS_DEFAULTS = Object.freeze({
  agentPermissionMode: 'manual',
  jobContinuityEnabled: true,
  orchAlwaysOnMigrated: true,
  firstRunAsked: false,
  firstSessionMade: false
} as const)

const text = (o: Record<string, unknown>): string => `${JSON.stringify(o, null, 2)}\n`

let seq = 0

/** What a disk that takes no hard links answers to one (some network and FAT mounts). */
const NO_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'])

/** Creates the file with `HEADLESS_DEFAULTS` and answers true, or answers false when it exists. Never replaces: a link
 *  from a temp file of our own fails when the name is taken, so a file that appears meanwhile wins. A disk with no hard
 *  links gets an exclusive create instead, which never replaces either; there a reader can catch the file before its
 *  one write lands. */
export async function createHeadlessSettingsIfMissing(file: string): Promise<boolean> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${++seq}.new`
  await fs.writeFile(tmp, text(HEADLESS_DEFAULTS), 'utf8')
  try {
    await fs.link(tmp, file)
    return true
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'EEXIST') return false
    if (code === undefined || !NO_LINKS.has(code)) throw e
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {})
  }
  try {
    await fs.writeFile(file, text(HEADLESS_DEFAULTS), { encoding: 'utf8', flag: 'wx' })
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw e
  }
}

export interface AppSettingsPatch {
  agentPermissionMode?: 'manual' | 'yolo'
  jobContinuityEnabled?: boolean
  /** A server's language-server settings, written whole (server language servers design §5.2, `lsp-settings-set`). */
  languageServers?: unknown
}

/** Applies `patch`, keeping every other key. A missing file starts from `HEADLESS_DEFAULTS`; an existing one never gains
 *  the migration marker, which would skip the app's migration of an old toggle. An unreadable file is refused with the
 *  readers' repair message and nothing is written. */
export async function updateAppSettings(file: string, patch: AppSettingsPatch): Promise<{ created: boolean }> {
  let raw: string | null
  try {
    raw = await readFileRetrying(file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new RepairNeeded(`app-settings.json could not be read (${String(e)}); open Astera to repair it`, 'app-settings.json')
    raw = null
  }
  let current: Record<string, unknown> | null = null
  if (raw !== null) {
    try {
      current = settingsObjectOf(raw)
    } catch {
      throw new RepairNeeded('app-settings.json is not a valid settings file; open Astera to repair it', 'app-settings.json')
    }
  }
  const next = { ...(current ?? HEADLESS_DEFAULTS), ...patch }
  if (current === null) await fs.mkdir(path.dirname(file), { recursive: true })
  await writeThroughTmp(file, text(next))
  return { created: current === null }
}

export interface SettingsSummary {
  permissionMode: 'ask' | 'skip'
  jobContinuity: boolean
  dispatchGate: DispatchGate
}

/** The three answers `astera settings get` gives, as the Host's own readers take the file. */
export async function readSettingsSummary(file: string): Promise<SettingsSummary> {
  let mode: unknown
  try {
    mode = settingsObjectOf(await readFileRetrying(file)).agentPermissionMode
  } catch {
    mode = undefined
  }
  const [continuity, dispatchGate] = await Promise.all([readContinuitySettings(file), readDispatchGate(file)])
  return { permissionMode: agentPermissionModeOf(mode) === 'manual' ? 'ask' : 'skip', jobContinuity: continuity.enabled, dispatchGate }
}
