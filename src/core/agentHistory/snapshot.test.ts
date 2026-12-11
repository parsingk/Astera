import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withDbSnapshot } from './snapshot'

let dir: string
beforeEach(async () => {
  dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'astera-snap-'))
})
afterEach(async () => {
  await fs.promises.rm(dir, { recursive: true, force: true })
})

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

  it('answers null and logs once for a file that is not a database, and removes its copy', async () => {
    const file = path.join(dir, 'c.db')
    fs.writeFileSync(file, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    // A private temp folder: other test files create and delete copies in the shared one at the same time.
    const priv = await fs.promises.mkdtemp(path.join(dir, 'tmp-'))
    const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
    process.env.TEMP = process.env.TMP = process.env.TMPDIR = priv
    const logs: string[] = []
    try {
      expect(await withDbSnapshot(file, (db) => db.prepare('SELECT 1 FROM sqlite_master').all(), { log: (m) => logs.push(m) })).toBeNull()
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
    expect(logs).toHaveLength(1)
    expect(fs.readdirSync(priv)).toEqual([])
  })
})
