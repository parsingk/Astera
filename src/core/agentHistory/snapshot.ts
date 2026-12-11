// Reads an agent's SQLite store without writing anything beside it. A read-only open of a WAL database
// that has no -wal/-shm creates both next to it, and an immutable open misses what is still in the WAL
// (most of OpenCode's data), so the database is copied first and the copy is read.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const BUSY_TIMEOUT_MS = 250

export async function withDbSnapshot<T>(
  dbPath: string,
  read: (db: DatabaseSync) => T,
  o: { log?: (m: string) => void } = {}
): Promise<T | null> {
  let dir: string | null = null
  try {
    try {
      dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'astera-agent-history-'))
      const copy = path.join(dir, 'snapshot.db')
      try {
        await fs.promises.copyFile(dbPath, copy)
      } catch (err) {
        // A store that is not there is no history, not a failure worth a log line.
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
      // The WAL holds what the agent wrote last; it is copied after the database, as the writer would replay it.
      for (const suffix of ['-wal', '-shm']) {
        try {
          await fs.promises.copyFile(dbPath + suffix, copy + suffix)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
        }
      }
      const db = new DatabaseSync(copy, { readOnly: true })
      try {
        db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
        return read(db)
      } finally {
        db.close()
      }
    } finally {
      if (dir) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  } catch (err) {
    o.log?.(`agent history: could not read ${path.basename(dbPath)}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}
