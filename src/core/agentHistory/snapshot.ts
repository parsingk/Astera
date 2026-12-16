// Reads an agent's SQLite store without writing anything beside it. A read-only open of a WAL database
// that has no -wal/-shm creates both next to it, and an immutable open misses what is still in the WAL
// (most of OpenCode's data), so the database is copied first and the copy is read.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const BUSY_TIMEOUT_MS = 250
/** Every copy is a folder of its own in the system temp folder, named so a sweep can find what was left behind. */
const COPY_PREFIX = 'astera-agent-history-'
/** A copy left by a process that ended between its copy and its removal is swept at the next start once it is this
 *  old. A read takes milliseconds, so no copy still being read is ever this old. */
const STALE_COPY_MS = 10 * 60_000
/** On Windows a virus scan of a fresh .db can refuse its removal for a moment (EBUSY, EPERM). */
const RM_OPTIONS = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 } as const

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Reads a copy of the store; null for a store that is not there, and for one that cannot be read, which is logged.
 *  A failed read takes the whole snapshot once more: a copy made while the agent was writing can come out torn.
 *  `strict`: a store that is there and cannot be read rejects, with what failed, instead of answering null, and the caller
 *  tells it. A list reader asks so: a store it could not read is not one with no conversations (final re-review N1). */
export async function withDbSnapshot<T>(
  dbPath: string,
  read: (db: DatabaseSync) => T,
  o: { log?: (m: string) => void; strict?: boolean } = {}
): Promise<T | null> {
  let failure: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await snapshotOnce(dbPath, read, o.log)
    } catch (err) {
      failure = err
    }
  }
  const told = `could not read ${path.basename(dbPath)}: ${messageOf(failure)}`
  if (o.strict === true) throw new Error(told)
  o.log?.(`agent history: ${told}`)
  return null
}

async function snapshotOnce<T>(dbPath: string, read: (db: DatabaseSync) => T, log: ((m: string) => void) | undefined): Promise<T | null> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), COPY_PREFIX))
  try {
    const copy = path.join(dir, 'snapshot.db')
    try {
      await fs.promises.copyFile(dbPath, copy)
    } catch (err) {
      // A store that is not there is no history, not a failure worth a log line.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    }
    // The WAL holds what the agent wrote last; it is copied after the database, as the writer would replay it. Never the
    // -shm: one copied after the -wal can index frames the copied -wal does not have, and SQLite rebuilds it from the
    // copied WAL (checking each frame's checksum), here in the private folder.
    try {
      await fs.promises.copyFile(dbPath + '-wal', copy + '-wal')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    const db = new DatabaseSync(copy, { readOnly: true })
    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
      return read(db)
    } finally {
      db.close()
    }
  } finally {
    await removeCopy(dir, log)
  }
}

/** The copy is the agent's whole store, its account and credential tables included: one that stays behind is told, and
 *  the next start's sweep takes it. */
async function removeCopy(dir: string, log: ((m: string) => void) | undefined): Promise<void> {
  try {
    await fs.promises.rm(dir, RM_OPTIONS)
  } catch (err) {
    log?.(`agent history: could not remove the store copy ${dir}: ${messageOf(err)}`)
  }
}

/** Removes the store copies in the system temp folder that a process left behind (it ended between its copy and the
 *  removal), once they are STALE_COPY_MS old. Run once at main's start and at the Host's. Never rejects: what fails is
 *  logged. */
export async function sweepSnapshotCopies(o: { log?: (m: string) => void } = {}): Promise<void> {
  const tmp = os.tmpdir()
  let entries: fs.Dirent[]
  try {
    entries = await fs.promises.readdir(tmp, { withFileTypes: true })
  } catch (err) {
    o.log?.(`agent history: could not look for store copies left in ${tmp}: ${messageOf(err)}`)
    return
  }
  const now = Date.now()
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith(COPY_PREFIX)) continue
    const dir = path.join(tmp, e.name)
    try {
      if (now - (await fs.promises.stat(dir)).mtimeMs < STALE_COPY_MS) continue
      await fs.promises.rm(dir, RM_OPTIONS)
    } catch (err) {
      // The other process's sweep took it first
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      o.log?.(`agent history: could not remove the store copy ${dir} left by an earlier run: ${messageOf(err)}`)
    }
  }
}
