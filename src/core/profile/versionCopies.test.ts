// The copy of a profile's records from before a new version, and putting one back (remote update design §5.7, §5.8).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { cleanEnv } from '../agents/registrationEnv'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { COPIED_FILES, COPIES_KEPT, copiesDir, listCopies, makeCopy, putBack } from './versionCopies'
import { readProfileVersion, writeProfileVersion } from './versionFile'

let dir: string
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-copies-')) })
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const put = async (rel: string, text: string): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
  await fs.writeFile(path.join(dir, rel), text)
}
const get = (rel: string): Promise<string | null> => fs.readFile(path.join(dir, rel), 'utf8').catch(() => null)
const filesUnder = async (root: string): Promise<string[]> =>
  (await fs.readdir(root, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).replace(/\\/g, '/'))
    .sort()
const T = (hhmm: string): Date => new Date(2026, 11, 26, Number(hhmm.slice(0, 2)), Number(hhmm.slice(2)))
const make = (at: string, writtenBy: string | null = '1.5.12') => makeCopy({ profileDir: dir, writtenBy, madeFor: 'before 1.6.0', now: T(at) })

/** What must never be in a copy: keys, pairings, logins, whether the Runtime is open, logs, conversations, and the pids
 *  the last Host left, which a later Host ends. */
const NEVER = [
  'remote/identity.key', 'remote/identity.crt', 'remote/clients.json', 'host/host.key', 'host/app.key', 'host/host.pid', 'mcp-http-token', 'credentials.json', 'credentials/x',
  'agent-secrets/key', 'slack.json', 'remote-runtime.json', 'host/host.log', 'host/gateway.log', 'acp-sessions/a/events.jsonl', 'orch/specs/s.md', 'orch/workspaces.json',
  'plugins/keys.json', 'extension-state/x.json'
]

describe('making a copy', () => {
  it('holds the Job records and settings that are there, and nothing else', async () => {
    for (const f of COPIED_FILES) if (!f.endsWith('.sqlite')) await put(f, `was ${f}`)
    for (const f of NEVER) await put(f, 'never')
    const c = await make('0410')
    expect(c).toMatchObject({ name: '2026-12-26-0410', writtenBy: '1.5.12', madeFor: 'before 1.6.0' })
    const want = COPIED_FILES.filter((f) => !f.endsWith('.sqlite'))
    expect(c.files).toEqual(want)
    expect(await filesUnder(path.join(copiesDir(dir), c.name))).toEqual(['copy.json', ...want].sort())
    for (const f of NEVER) expect(COPIED_FILES).not.toContain(f)
  })

  it('the journal is copied as one whole database, with what was only in its write-ahead log', async () => {
    await fs.mkdir(path.join(dir, 'orch'), { recursive: true })
    const db = new DatabaseSync(path.join(dir, 'orch', 'continuity.sqlite'))
    db.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1); INSERT INTO t VALUES (2)')
    try {
      const c = await make('0410')
      expect(c.files).toContain('orch/continuity.sqlite')
      const at = path.join(copiesDir(dir), c.name, 'orch')
      expect((await fs.readdir(at)).sort()).toEqual(['continuity.sqlite'])
      const copy = new DatabaseSync(path.join(at, 'continuity.sqlite'), { readOnly: true })
      expect(copy.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 2 })
      copy.close()
    } finally {
      db.close()
    }
  })

  it('a journal that is no database is left out and named, and the rest is copied', async () => {
    await put('orchestration.json', '{}')
    await put('orch/continuity.sqlite', 'not a database, and long enough to be read as a broken header')
    expect(await make('0410')).toMatchObject({ files: ['orchestration.json'], left: ['orch/continuity.sqlite'] })
  })

  it.runIf(process.platform !== 'win32')('is its owner’s alone', async () => {
    await put('orchestration.json', '{}')
    await fs.chmod(path.join(dir, 'orchestration.json'), 0o644)
    const at = path.join(copiesDir(dir), (await make('0410')).name)
    expect((await fs.stat(at)).mode & 0o777).toBe(0o700)
    expect((await fs.stat(path.join(at, 'orchestration.json'))).mode & 0o777).toBe(0o600)
  })

  it('keeps the three newest', async () => {
    await put('orchestration.json', '{}')
    for (const at of ['0401', '0402', '0403', '0404']) await make(at)
    expect(COPIES_KEPT).toBe(3)
    expect((await listCopies(dir)).map((c) => c.name)).toEqual(['2026-12-26-0404', '2026-12-26-0403', '2026-12-26-0402'])
  })

  it('two in one minute are two', async () => {
    await put('orchestration.json', '{}')
    expect((await make('0410')).name).toBe('2026-12-26-0410')
    expect((await make('0410')).name).toBe('2026-12-26-0410-2')
  })

  it('one that could not be finished is not listed and leaves nothing behind', async () => {
    await put('orchestration.json', '{}')
    // A folder where a file belongs cannot be copied as one
    await fs.mkdir(path.join(dir, 'accounts.json'))
    await expect(make('0410')).rejects.toThrow()
    expect(await listCopies(dir)).toEqual([])
    expect(await fs.readdir(copiesDir(dir))).toEqual([])
  })

  it('what a copy that died half way left is cleared by the next', async () => {
    await put('orchestration.json', '{}')
    await put('version-copies/2026-12-26-0301.part/orchestration.json', '{}')
    await make('0410')
    expect(await fs.readdir(copiesDir(dir))).toEqual(['2026-12-26-0410'])
  })

  // The plan's own question (final review minor 2): the settings name a registration's secret variables, never a value
  it('the settings it copies carry no secret value', () => {
    const kept = cleanEnv([{ name: 'API_KEY', secret: true, value: 'sk-live' }, { name: 'MODE', secret: false, value: 'fast' }])
    expect(kept).toEqual([{ name: 'API_KEY', secret: true }, { name: 'MODE', secret: false, value: 'fast' }])
  })

  it('a folder with no copy.json, or one that does not read, is not a copy', async () => {
    await put('version-copies/2026-12-26-0410/orchestration.json', '{}')
    await put('version-copies/2026-12-26-0411/copy.json', '{')
    expect(await listCopies(dir)).toEqual([])
  })
})

describe('putting a copy back', () => {
  it('keeps what was there as a copy first, then puts each file back and takes away what the copy lacked', async () => {
    await put('orchestration.json', 'old')
    const c = await make('0410')
    await put('orchestration.json', 'new')
    await put('agent-profiles.json', 'made since')
    await put('remote-runtime.json', 'open')
    await put('remote/clients.json', 'pairings')
    await writeProfileVersion(dir, '1.6.0')
    const before = await putBack({ profileDir: dir, name: c.name, now: T('0500') })
    expect(await get('orchestration.json')).toBe('old')
    expect(await get('agent-profiles.json')).toBeNull()
    // Never touched: whether the Runtime is open, and who may connect
    expect(await get('remote-runtime.json')).toBe('open')
    expect(await get('remote/clients.json')).toBe('pairings')
    expect(await readProfileVersion(dir)).toBe('1.5.12')
    expect(before).toMatchObject({ name: '2026-12-26-0500', writtenBy: '1.6.0', madeFor: 'before a restore', files: ['orchestration.json', 'agent-profiles.json'] })
    // and that one goes back the same way
    await putBack({ profileDir: dir, name: before.name, now: T('0501') })
    expect(await get('orchestration.json')).toBe('new')
    expect(await get('agent-profiles.json')).toBe('made since')
    expect(await readProfileVersion(dir)).toBe('1.6.0')
  })

  it('a copy of an unknown earlier version takes the version file away', async () => {
    await put('orchestration.json', 'old')
    const c = await make('0410', null)
    await writeProfileVersion(dir, '1.6.0')
    await putBack({ profileDir: dir, name: c.name, now: T('0500') })
    expect(await readProfileVersion(dir)).toBeNull()
  })

  it('the journal goes back whole: no write-ahead log of the newer one is read into it', async () => {
    await fs.mkdir(path.join(dir, 'orch'), { recursive: true })
    const file = path.join(dir, 'orch', 'continuity.sqlite')
    const old = new DatabaseSync(file)
    old.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1)')
    old.close()
    const c = await make('0410')
    const newer = new DatabaseSync(file)
    newer.exec('INSERT INTO t VALUES (2)')
    newer.close()
    await fs.writeFile(`${file}-wal`, 'of the newer one')
    await putBack({ profileDir: dir, name: c.name, now: T('0500') })
    expect(await fs.readdir(path.join(dir, 'orch'))).toEqual(['continuity.sqlite'])
    const db = new DatabaseSync(file, { readOnly: true })
    expect(db.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 1 })
    db.close()
  })

  it('a file the copy could not take stays as it is', async () => {
    await put('orchestration.json', 'old')
    await put('orch/continuity.sqlite', 'not a database, and long enough to be read as a broken header')
    const c = await make('0410')
    await putBack({ profileDir: dir, name: c.name, now: T('0500') })
    expect(await get('orch/continuity.sqlite')).toMatch(/^not a database/)
  })

  it('the oldest of three can be put back, and is still there afterwards', async () => {
    await put('orchestration.json', 'v1')
    const first = await make('0401')
    await make('0402')
    await make('0403')
    await put('orchestration.json', 'v2')
    await putBack({ profileDir: dir, name: first.name, now: T('0500') })
    expect(await get('orchestration.json')).toBe('v1')
    expect((await listCopies(dir)).map((c) => c.name)).toEqual(['2026-12-26-0500', '2026-12-26-0403', '2026-12-26-0402', '2026-12-26-0401'])
  })

  it('one that fails half way leaves no file of its own and names the copy of what was there', async () => {
    await put('orchestration.json', 'old')
    await put('worktrees.json', 'old')
    const c = await make('0410')
    await fs.rm(path.join(copiesDir(dir), c.name, 'worktrees.json'))
    await expect(putBack({ profileDir: dir, name: c.name, now: T('0500') })).rejects.toThrow(/2026-12-26-0500/)
    expect((await fs.readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('a name that is no copy is refused, a path most of all, and nothing changes', async () => {
    await put('orchestration.json', 'new')
    for (const name of ['2026-01-01-0000', '..', '../..', 'a/b', 'a\\b', '']) await expect(putBack({ profileDir: dir, name, now: T('0500') })).rejects.toThrow(/no copy/)
    expect(await get('orchestration.json')).toBe('new')
    expect(await listCopies(dir)).toEqual([])
  })
})

// Real check: with it loaded at the top, every `astera` command on a Node that calls it experimental said so on stderr
describe('the command line', () => {
  it('loads the database only when a copy is made', () => {
    const src = readFileSync(fileURLToPath(new URL('./versionCopies.ts', import.meta.url)), 'utf8')
    expect(src).not.toMatch(/^import .*node:sqlite/m)
    expect(src).toMatch(/await import\('node:sqlite'\)/)
  })
})
