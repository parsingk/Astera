// `<profile>/host/profile-version.json` (remote update design §5.6): the newest version whose Host ran on this profile.
// A Host asks it before it opens any store. An older version refuses a newer one's records, which it would read with
// what it does not know dropped, or not read at all and start from nothing; a newer one makes a copy first.
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { withFileLock } from '../fileLock'
import { compareVersions } from '../versions'

export const profileVersionFile = (profileDir: string): string => path.join(profileDir, 'host', 'profile-version.json')

const VERSION = /^\d+\.\d+\.\d+(?:[-+].+)?$/
/** `ASTERA_HOST_VERSION` when nobody gave one. */
const UNSAID = '0.0.0'

/** The version the file names, or null when it is not there or names none. */
export async function readProfileVersion(profileDir: string): Promise<string | null> {
  try {
    const v = (JSON.parse(await fs.readFile(profileVersionFile(profileDir), 'utf8')) as { version?: unknown } | null)?.version
    return typeof v === 'string' && VERSION.test(v) ? v : null
  } catch {
    return null
  }
}

/** Writes it whole, through a temp file and a rename. `null` takes the file away: no version is known. */
export async function writeProfileVersion(profileDir: string, version: string | null): Promise<void> {
  const file = profileVersionFile(profileDir)
  if (version === null) return fs.rm(file, { force: true })
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await fs.writeFile(tmp, `${JSON.stringify({ version, at: new Date().toISOString() }, null, 2)}\n`, 'utf8')
    await fs.rename(tmp, file)
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}

/** Whether an Astera kept anything here yet: a profile nobody used has nothing to copy. */
export async function hasRecords(profileDir: string): Promise<boolean> {
  for (const f of ['orchestration.json', 'app-settings.json', 'accounts.json'])
    if (await fs.stat(path.join(profileDir, f)).then(() => true, () => false)) return true
  return false
}

/** The lock a Host opens a profile under and `astera runtime restore` holds while it puts a copy back (§5.8). It waits
 *  for a holder at work: a copy of large records takes seconds. */
export const withProfileVersionLock = <T>(profileDir: string, fn: () => Promise<T>): Promise<T> =>
  withFileLock(path.join(profileDir, 'host', '.profile-version'), fn, { waitMs: 60_000, staleMs: 5 * 60_000 })

export type VersionStep = { kind: 'equal' } | { kind: 'raise'; copy: boolean } | { kind: 'refuse'; writtenBy: string }

/** `records`: there is something a copy would hold. `package`: this Host comes from the Host package; any other kind
 *  (the desktop app's, a source build) says its version and neither copies nor refuses. */
export function versionStep(a: { file: string | null; mine: string; records: boolean; package: boolean }): VersionStep {
  const order = a.file === null ? 1 : compareVersions(a.mine, a.file)
  if (order > 0) return { kind: 'raise', copy: a.package && a.records }
  if (order === 0 || !a.package) return { kind: 'equal' }
  return { kind: 'refuse', writtenBy: a.file! }
}

/** The Host's first act on a profile. `ok: false`: a newer version wrote it, and nothing was changed. Never throws for
 *  what it could not write: a Runtime that runs without a copy is better than one that does not run. */
export async function openProfileVersion(a: {
  profileDir: string
  mine: string
  package: boolean
  /** A Host serves this profile already: this process loses the address a moment later, and leaves the file to it. */
  hostAnswers(): Promise<boolean>
  records(): Promise<boolean>
  /** Makes the copy of what `from` wrote; null when no version is known (versionCopies.ts). */
  copy(from: string | null): Promise<void>
  log(message: string): void
}): Promise<{ ok: true } | { ok: false; writtenBy: string }> {
  if (a.mine === UNSAID || !VERSION.test(a.mine)) return { ok: true }
  return withProfileVersionLock(a.profileDir, async () => {
    if (await a.hostAnswers()) return { ok: true }
    const file = await readProfileVersion(a.profileDir)
    const step = versionStep({ file, mine: a.mine, records: await a.records(), package: a.package })
    if (step.kind === 'refuse') return { ok: false, writtenBy: step.writtenBy }
    if (step.kind === 'equal') return { ok: true }
    if (step.copy)
      await a.copy(file).catch((e: unknown) =>
        a.log(`version: no copy of what ${file ?? 'the earlier version'} wrote could be made, and ${a.mine} starts without one: ${e instanceof Error ? e.message : String(e)}`)
      )
    await writeProfileVersion(a.profileDir, a.mine).catch((e: unknown) =>
      a.log(`version: ${profileVersionFile(a.profileDir)} could not be written: ${e instanceof Error ? e.message : String(e)}`)
    )
    return { ok: true }
  })
}
