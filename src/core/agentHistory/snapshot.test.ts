import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sweepSnapshotCopies, withDbSnapshot } from './snapshot'

let dir: string
beforeEach(async () => {
  dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'astera-snap-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fs.promises.rm(dir, { recursive: true, force: true })
})

/** A private temp folder: other test files create and delete copies in the shared one at the same time. */
async function privateTmp(): Promise<string> {
  const priv = await fs.promises.mkdtemp(path.join(dir, 'tmp-'))
  for (const k of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(k, priv)
  expect(os.tmpdir()).toBe(priv)
  return priv
}

describe('withDbSnapshot', () => {
  it('sees rows that only exist in the -wal', async () => {
    const file = path.join(dir, 'a.db')
    const w = new DatabaseSync(file)
    w.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(x INTEGER); INSERT INTO t VALUES (1),(2)')
    try {
      expect(fs.existsSync(file + '-wal')).toBe(true)
      const n = await withDbSnapshot(file, (db) => (db.prepare('SELECT count(*) AS n FROM t').get() as { n: number }).n)
      expect(n).toBe(2)
    } finally {
      w.close()
    }
  })

  // A -shm copied after the -wal can index frames the copied -wal does not have; SQLite rebuilds it from the copied WAL
  it('copies the database and its -wal, never its -shm, and still sees the rows only the -wal holds', async () => {
    const file = path.join(dir, 'w.db')
    const w = new DatabaseSync(file)
    w.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(x INTEGER); INSERT INTO t VALUES (1),(2),(3)')
    try {
      expect(fs.existsSync(file + '-shm')).toBe(true)
      const copied: string[] = []
      const copyFile = fs.promises.copyFile
      vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (src, dest, mode) => {
        copied.push(String(src))
        return copyFile(src, dest, mode)
      })
      const n = await withDbSnapshot(file, (db) => (db.prepare('SELECT count(*) AS n FROM t').get() as { n: number }).n)
      expect(n).toBe(3)
      expect(copied).toEqual([file, file + '-wal'])
    } finally {
      w.close()
    }
  })

  it('takes the whole snapshot again once when the read throws, and logs nothing when the second read works', async () => {
    const file = path.join(dir, 'r.db')
    const w = new DatabaseSync(file)
    w.exec('CREATE TABLE t(x INTEGER); INSERT INTO t VALUES (7)')
    w.close()
    await privateTmp()
    const copied: string[] = []
    const copyFile = fs.promises.copyFile
    vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (src, dest, mode) => {
      copied.push(String(dest))
      return copyFile(src, dest, mode)
    })
    const logs: string[] = []
    let reads = 0
    const x = await withDbSnapshot(
      file,
      (db) => {
        reads += 1
        if (reads === 1) throw new Error('database disk image is malformed')
        return (db.prepare('SELECT x FROM t').get() as { x: number }).x
      },
      { log: (m) => logs.push(m) }
    )
    expect(x).toBe(7)
    expect(reads).toBe(2)
    // Two copies, each in a folder of its own
    const folders = new Set(copied.filter((c) => c.endsWith('snapshot.db')).map((c) => path.dirname(c)))
    expect(folders.size).toBe(2)
    expect(logs).toEqual([])
  })

  it('leaves the folder of the original as it was', async () => {
    const file = path.join(dir, 'b.db')
    const w = new DatabaseSync(file)
    w.exec('PRAGMA journal_mode=WAL; CREATE TABLE t(x INTEGER); INSERT INTO t VALUES (1)')
    w.close() // closing the last connection checkpoints and removes -wal/-shm
    const before = fs.readdirSync(dir).sort()
    expect(before).toEqual(['b.db'])
    expect(await withDbSnapshot(file, (db) => (db.prepare('SELECT x FROM t').get() as { x: number }).x)).toBe(1)
    expect(fs.readdirSync(dir).sort()).toEqual(before)
  })

  it('answers null for a missing database, without a log', async () => {
    const logs: string[] = []
    expect(await withDbSnapshot(path.join(dir, 'none.db'), () => 1, { log: (m) => logs.push(m) })).toBeNull()
    expect(logs).toEqual([])
  })

  it('answers null and logs once for a file that is not a database, after its second try, and removes both copies', async () => {
    const file = path.join(dir, 'c.db')
    fs.writeFileSync(file, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    const priv = await privateTmp()
    const logs: string[] = []
    expect(await withDbSnapshot(file, (db) => db.prepare('SELECT 1 FROM sqlite_master').all(), { log: (m) => logs.push(m) })).toBeNull()
    expect(logs).toHaveLength(1)
    expect(fs.readdirSync(priv)).toEqual([])
  })

  // Final re-review N1: a list reader has to tell a store it could not read from one with no conversations
  it('rejects with what failed, and logs nothing itself, when the caller asks to tell the failure; a missing database is still null', async () => {
    const file = path.join(dir, 'e.db')
    fs.writeFileSync(file, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    const priv = await privateTmp()
    const logs: string[] = []
    await expect(withDbSnapshot(file, (db) => db.prepare('SELECT 1 FROM sqlite_master').all(), { log: (m) => logs.push(m), strict: true })).rejects.toThrow(/could not read e\.db/)
    expect(logs).toEqual([])
    expect(fs.readdirSync(priv)).toEqual([])
    expect(await withDbSnapshot(path.join(dir, 'none.db'), () => 1, { log: (m) => logs.push(m), strict: true })).toBeNull()
    expect(logs).toEqual([])
  })

  // The copy is the agent's whole store, its account and credential tables included: a removal that fails is retried
  // and then told, never dropped in silence
  it('removes its copy with retries, and logs once when the removal still fails', async () => {
    const file = path.join(dir, 'd.db')
    const w = new DatabaseSync(file)
    w.exec('CREATE TABLE t(x INTEGER); INSERT INTO t VALUES (1)')
    w.close()
    await privateTmp()
    const asked: unknown[] = []
    vi.spyOn(fs.promises, 'rm').mockImplementation(async (_p, opts) => {
      asked.push(opts)
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    })
    const logs: string[] = []
    expect(await withDbSnapshot(file, (db) => (db.prepare('SELECT x FROM t').get() as { x: number }).x, { log: (m) => logs.push(m) })).toBe(1)
    expect(asked).toEqual([{ recursive: true, force: true, maxRetries: 3, retryDelay: 100 }])
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/could not remove/)
    expect(logs[0]).toContain('EBUSY')
  })
})

describe('sweepSnapshotCopies', () => {
  const old = (p: string): void => {
    const t = new Date(Date.now() - 11 * 60_000)
    fs.utimesSync(p, t, t)
  }

  it('removes the store copies older than 10 minutes in the temp folder, and nothing else', async () => {
    const priv = await privateTmp()
    const mk = (name: string, file = false): string => {
      const p = path.join(priv, name)
      if (file) fs.writeFileSync(p, 'x')
      else {
        fs.mkdirSync(p)
        fs.writeFileSync(path.join(p, 'snapshot.db'), 'copy')
      }
      return p
    }
    const stale = mk('astera-agent-history-aaaaaa')
    const fresh = mk('astera-agent-history-bbbbbb')
    const otherOld = mk('someone-else-cccccc')
    const fileOld = mk('astera-agent-history-file', true)
    for (const p of [path.join(stale, 'snapshot.db'), stale, otherOld, fileOld]) old(p)
    const logs: string[] = []
    await sweepSnapshotCopies({ log: (m) => logs.push(m) })
    expect(fs.readdirSync(priv).sort()).toEqual(['astera-agent-history-bbbbbb', 'astera-agent-history-file', 'someone-else-cccccc'])
    expect(fs.existsSync(fresh)).toBe(true)
    expect(logs).toEqual([])
  })

  it('logs a copy it cannot remove and goes on, and never rejects', async () => {
    const priv = await privateTmp()
    for (const name of ['astera-agent-history-lock01', 'astera-agent-history-free01']) {
      fs.mkdirSync(path.join(priv, name))
      old(path.join(priv, name))
    }
    const rm = fs.promises.rm
    vi.spyOn(fs.promises, 'rm').mockImplementation(async (p, opts) => {
      if (String(p).includes('lock01')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      return rm(p, opts)
    })
    const logs: string[] = []
    await sweepSnapshotCopies({ log: (m) => logs.push(m) })
    expect(fs.readdirSync(priv)).toEqual(['astera-agent-history-lock01'])
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('EPERM')
  })

  it('logs, and does not reject, when the temp folder cannot be read', async () => {
    const gone = path.join(dir, 'no-such-folder')
    for (const k of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(k, gone)
    const logs: string[] = []
    await expect(sweepSnapshotCopies({ log: (m) => logs.push(m) })).resolves.toBeUndefined()
    expect(logs).toHaveLength(1)
  })
})
