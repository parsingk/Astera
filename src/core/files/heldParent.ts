// A write into a folder that was looked at, and into no other (remote verification design F2). The file commands of a
// remote judge the real path of an entry's parent and then act on a name in it. Between the two the parent can be swapped
// for a link that leads out of the project (an agent there, a script), and the name then means a place nobody judged.
//
// Two things are done about it. On every system the parent is asked for its real path again right before the act, and
// another answer than the judged one stops it. What is left is the moment after that look. On Linux the parent is held
// through it: opened, asked by its handle where it is, and named by the handle (`/proc/self/fd/<n>/<name>`), so that
// whatever is put in its place afterwards, the act is in the folder that was looked at. Where there is no such name (macOS,
// Windows, a system without /proc) the moment stays: docs/remote-runtime.md says so.
import { constants, promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import path from 'node:path'

export const PARENT_MOVED = Symbol('the parent is another folder now')

export interface HeldParent {
  /** An entry of the held folder, to act on. */
  at(name: string): string
  /** Whether the parent is still the judged folder, for an act that takes a while before its last step. */
  still(): Promise<boolean>
}

/** A handle for naming only: it needs no right to read the folder, as making a file in it needs none. Node has no name for
 *  the flag; the number is Linux's on every processor Astera is built for. */
const O_PATH = 0o10000000

/** What opening a folder says when a link, a file or nothing is where it was. */
const NOT_THERE: ReadonlySet<string> = new Set(['ENOTDIR', 'ELOOP', 'ENOENT'])

async function hold(real: string): Promise<{ handle: FileHandle; dir: string } | typeof PARENT_MOVED | null> {
  if (process.platform !== 'linux') return null
  let handle: FileHandle
  try {
    handle = await fs.open(real, O_PATH | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  } catch (e) {
    // Something else is in its place, or nothing. Any other failure (a sandbox that knows no such handle) leaves the look
    // before the act alone
    return NOT_THERE.has((e as NodeJS.ErrnoException).code ?? '') ? PARENT_MOVED : null
  }
  const dir = `/proc/self/fd/${handle.fd}`
  const where = await fs.readlink(dir).catch(() => null)
  if (where === real) return { handle, dir }
  await handle.close().catch(() => {})
  return where === null ? null : PARENT_MOVED
}

/** An error of the act names the folder, not the handle: the app shows some of them. */
function named(e: unknown, dir: string, real: string): unknown {
  if (!(e instanceof Error)) return e
  const plain = (s: string): string => s.split(dir).join(real)
  const x = e as NodeJS.ErrnoException & { dest?: string }
  if (typeof x.path === 'string') x.path = plain(x.path)
  if (typeof x.dest === 'string') x.dest = plain(x.dest)
  if (x.message.includes(dir)) x.message = plain(x.message)
  return e
}

/** What a test does to the disk around the look, where the race is. */
export type HeldSeams = { beforeLookForTest?: () => Promise<void>; heldForTest?: () => Promise<void>; afterLookForTest?: () => Promise<void> }

/** Runs `act` in the folder judged to be `real`, which its caller reached by the name `asked`; PARENT_MOVED, with nothing
 *  run, when that name leads elsewhere now. */
export async function inParent<T>(
  p: { asked: string; real: string },
  act: (held: HeldParent) => Promise<T>,
  o: HeldSeams = {}
): Promise<T | typeof PARENT_MOVED> {
  const still = async (): Promise<boolean> => (await fs.realpath(p.asked).catch(() => null)) === p.real
  await o.beforeLookForTest?.()
  const held = await hold(p.real)
  await o.heldForTest?.()
  if (held === PARENT_MOVED) return PARENT_MOVED
  try {
    if (!(await still())) return PARENT_MOVED
    await o.afterLookForTest?.()
    return await act({ at: (name) => (held ? `${held.dir}/${name}` : path.join(p.real, name)), still })
  } catch (e) {
    throw held ? named(e, held.dir, p.real) : e
  } finally {
    await held?.handle.close().catch(() => {})
  }
}
