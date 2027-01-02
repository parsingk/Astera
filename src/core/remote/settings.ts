// `<profile>/remote-runtime.json` (remote runtime design §2.9, §4.6): whether this machine accepts remote controllers,
// and where it listens. Not a secret, so it sits in the profile root beside the other settings. `astera runtime
// start` and `stop` write it; every Host start reads it (N4); `serve` only ever reads it (X1-13).
import { promises as fs } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { takeFileLock } from '../fileLock'
import { limitsOf, limitsProblem, limitsSet, type RuntimeLimits } from './limits'

export interface RemoteSettings {
  /** Whether other computers may connect. */
  enabled: boolean
  /** Whether paired phones may connect (Mobile M1 design §5): apart from `enabled`, so a person who wants only a phone
   *  does not open this computer to other computers. In the file only while it is true. */
  phones?: boolean
  /** Where phones connect, apart from `listen`, which is the computers': a computer reached over SSH alone does not open
   *  itself to other computers for a phone's sake. More than one, so a phone finds it at home and away. Kept while the switch
   *  is off, for the next time. */
  phonesListen?: string[]
  /** Where other computers connect. */
  listen: string
  port: number
  /** A person shut this Runtime down from another computer (remote status design §7.10): `astera runtime shutdown`
   *  writes it and only `astera runtime start` clears it. While it is set no Gateway opens and the service starts no
   *  Host; `enabled`, the address and the port stay as they were, so a start brings the Runtime back as it was.
   *  In the file only while it is true. */
  shutDown?: boolean
  /** What this Runtime holds back for when it runs short (remote short resources design §5.1): only the limits a
   *  person set; the others are the defaults. Read with `limitsOf`, which forgives a hand-edited value, so nothing
   *  here can make the file unreadable. */
  limits?: Partial<RuntimeLimits>
}

/** Whether other computers may connect: Remote is on and the Runtime was not shut down. */
export const computersOpen = (s: RemoteSettings): boolean => s.enabled === true && s.shutDown !== true

/** Whether paired phones may connect. */
export const phonesOpen = (s: RemoteSettings): boolean => s.phones === true && s.shutDown !== true

/** Whether anybody may: the Gateway runs, and the Host stays up for them. */
export const remoteOpen = (s: RemoteSettings): boolean => computersOpen(s) || phonesOpen(s)

/** Only `true` is a mark. A hand-edited "yes" or 1 is not: a mark nobody wrote must not close a Runtime, or open one. The
 *  phones' address was one text before there could be more. */
const marked = (s: RemoteSettings): RemoteSettings => {
  const { shutDown, phones, ...rest } = s
  const at: unknown = rest.phonesListen
  return { ...rest, ...(typeof at === 'string' ? { phonesListen: [at] } : {}), ...(phones === true ? { phones: true } : {}), ...(shutDown === true ? { shutDown: true } : {}) }
}

/** Off by default, and loopback when on until a private address is chosen (§4.3); the port is DC-10's. */
export const REMOTE_DEFAULTS: RemoteSettings = { enabled: false, listen: '127.0.0.1', port: 47831 }

const FILE = 'remote-runtime.json'

/** A settings file that is there and cannot be read: refused, never read as "off". */
export class RemoteSettingsUnreadable extends Error {
  readonly code = 'REMOTE_SETTINGS_UNREADABLE'
  readonly file = FILE
}

const isAddresses = (v: unknown): boolean => Array.isArray(v) && v.length > 0 && v.every((a) => typeof a === 'string' && a.trim() !== '')

const problem = (s: RemoteSettings): string | null => {
  if (typeof s.enabled !== 'boolean') return 'enabled must be true or false'
  if (typeof s.listen !== 'string' || s.listen.trim() === '') return 'listen must be an address'
  if (s.phonesListen !== undefined && !isAddresses(s.phonesListen)) return 'phonesListen must be addresses'
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) return 'port must be a whole number from 1 to 65535'
  return null
}

export async function readRemoteSettings(profileDir: string): Promise<RemoteSettings> {
  let text: string
  try {
    text = await fs.readFile(path.join(profileDir, FILE), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ...REMOTE_DEFAULTS }
    throw e
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new RemoteSettingsUnreadable(`${FILE} is not JSON; fix it or run \`astera runtime stop\` to rewrite it`)
  }
  const s = marked({ ...REMOTE_DEFAULTS, ...(parsed as Partial<RemoteSettings>) })
  const why = problem(s)
  if (why) throw new RemoteSettingsUnreadable(`${FILE}: ${why}`)
  return s
}

/** One change of the file at a time, across processes. The command line, the app's own settings and the Host (a limit
 *  changed from another computer) each read the file and write it whole, so two at the same moment would leave only
 *  the later one's picture of it. The lock is beside the file, is released however the change ends, and one a
 *  process died holding is taken over (`fileLock.ts`). */
async function changing<T>(profileDir: string, change: () => Promise<T>): Promise<T> {
  // A profile never started has no folder yet: `runtime stop` there still says Remote is off
  await fs.mkdir(profileDir, { recursive: true })
  const file = path.join(profileDir, FILE)
  const release = await takeFileLock({ lockFile: `${file}.lock`, guardFile: `${file}.lock-break` })
  try {
    return await change()
  } finally {
    await release()
  }
}

/** Merges `patch` over what is there and writes the result whole, through a temp file and a rename. */
export function writeRemoteSettings(profileDir: string, patch: Partial<RemoteSettings>): Promise<RemoteSettings> {
  return changing(profileDir, () => writeHeld(profileDir, patch))
}

/** The write itself, for a caller that holds the file's lock. */
async function writeHeld(profileDir: string, patch: Partial<RemoteSettings>): Promise<RemoteSettings> {
  const current = await readRemoteSettings(profileDir).catch((e: unknown) => {
    // A broken file is replaced by a write: writing is how a person repairs it.
    if (e instanceof RemoteSettingsUnreadable) return { ...REMOTE_DEFAULTS }
    throw e
  })
  const next = marked({ ...current, ...patch })
  const why = problem(next)
  if (why) throw new Error(why)
  const file = path.join(profileDir, FILE)
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  await fs.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  await fs.rename(tmp, file)
  return next
}

/** Changes some of the limits and answers all three as they now are. Strict: a value outside its range is refused
 *  and nothing is written. The file keeps only what was set, and a stored value that no longer reads is dropped.
 *  **A file that cannot be read is refused, not replaced** (`RemoteSettingsUnreadable`): replacing starts from the
 *  defaults, which have Remote off, and a change of the limits sent from another computer would then close the
 *  Runtime it was sent to. */
export async function writeLimits(profileDir: string, patch: Partial<RuntimeLimits>): Promise<RuntimeLimits> {
  const why = limitsProblem(patch)
  if (why) throw new Error(why)
  // The read and the write are one step under the lock: a limit changed by another process in between is kept
  return changing(profileDir, async () => {
    const current = await readRemoteSettings(profileDir)
    const limits = { ...limitsSet(current.limits), ...limitsSet(patch) }
    await writeHeld(profileDir, { limits })
    return limitsOf(limits)
  })
}
