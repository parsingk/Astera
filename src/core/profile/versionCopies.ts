// The copy of a profile's Job records and settings from before a new version, and putting one back (remote update design
// §5.7, §5.8). An allow-list: a file nobody thought about is left out rather than carried along. The caller holds the
// profile's version lock (versionFile.ts), and no Host runs.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readProfileVersion, writeProfileVersion } from './versionFile'

export const COPIES_KEPT = 3

/** What a copy holds, by its path in the profile. The projects are in `orchestration.json`.
 *
 *  **Never here**: keys and pairings (`remote/`, `host/*.key`), logins and secrets (`credentials*`, `agent-secrets/`,
 *  `slack.json`, `mcp-http-token`), whether the Runtime is open (`remote-runtime.json`), which a copy put back must not
 *  change; logs and conversations; and `orch/workspaces.json`, the processes the last Host left, which the next one ends
 *  by their number. */
export const COPIED_FILES: readonly string[] = [
  'orchestration.json',
  'orch/continuity.sqlite',
  'worktrees.json',
  'accounts.json',
  'app-settings.json',
  'agent-profiles.json',
  'agent-profile-conversations.json',
  'model-profiles.json',
  'audit-policy.json',
  'run-configs.json',
  'workUnits.json',
  'host/rolling.json'
]

export interface VersionCopy {
  /** The folder's name: when it was made, on this computer's clock. */
  name: string
  /** The version that wrote what it holds; null for one from before versions were kept. */
  writtenBy: string | null
  madeFor: string
  at: string
  files: string[]
  /** Listed files that were there and could not be copied: a restore leaves them as they are. */
  left?: string[]
}

export const copiesDir = (profileDir: string): string => path.join(profileDir, 'version-copies')

const NAME = /^\d{4}-\d{2}-\d{2}-\d{4}(?:-\d+)?$/
const isDatabase = (f: string): boolean => f.endsWith('.sqlite')
const there = (p: string): Promise<boolean> => fs.stat(p).then(() => true, () => false)

const stamp = (d: Date): string => {
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`
}

/** One consistent file out of a database and what is still in its write-ahead log. Loaded here and not at the top: the
 *  command line carries this file, and a Node that calls the module experimental says so on every command. */
const copyDatabase = async (from: string, to: string): Promise<void> => {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(from)
  try {
    db.prepare('VACUUM INTO ?').run(to)
  } finally {
    db.close()
  }
}

async function copyOf(profileDir: string, name: string): Promise<VersionCopy | null> {
  if (!NAME.test(name)) return null
  try {
    const c = JSON.parse(await fs.readFile(path.join(copiesDir(profileDir), name, 'copy.json'), 'utf8')) as Partial<VersionCopy> | null
    if (!c || typeof c.at !== 'string' || typeof c.madeFor !== 'string' || !Array.isArray(c.files)) return null
    // Only what this version knows as copied goes back, whatever the file says
    const listed = (v: unknown): string[] => (Array.isArray(v) ? COPIED_FILES.filter((f) => v.includes(f)) : [])
    const left = listed(c.left)
    return { name, writtenBy: typeof c.writtenBy === 'string' ? c.writtenBy : null, madeFor: c.madeFor, at: c.at, files: listed(c.files), ...(left.length > 0 ? { left } : {}) }
  } catch {
    return null
  }
}

/** The copies, newest first. A folder that does not read as one is left out. */
export async function listCopies(profileDir: string): Promise<VersionCopy[]> {
  const names = await fs.readdir(copiesDir(profileDir)).catch(() => [] as string[])
  const copies = await Promise.all(names.map((n) => copyOf(profileDir, n)))
  return copies.filter((c): c is VersionCopy => c !== null).sort((a, b) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name, undefined, { numeric: true }))
}

async function prune(profileDir: string, spared?: string): Promise<void> {
  for (const c of (await listCopies(profileDir)).slice(COPIES_KEPT))
    if (c.name !== spared) await fs.rm(path.join(copiesDir(profileDir), c.name), { recursive: true, force: true }).catch(() => {})
}

async function make(a: { profileDir: string; writtenBy: string | null; madeFor: string; now: Date }): Promise<VersionCopy> {
  const root = copiesDir(a.profileDir)
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  // What a copy that died half way left: this runs under the profile's lock, so none is being made now
  for (const n of await fs.readdir(root)) if (n.endsWith('.part')) await fs.rm(path.join(root, n), { recursive: true, force: true })
  let name = stamp(a.now)
  for (let n = 2; await there(path.join(root, name)); n++) name = `${stamp(a.now)}-${n}`
  // Made under a name that is no copy's, so one that breaks half way is never listed
  const part = path.join(root, `${name}.part`)
  try {
    await fs.mkdir(part, { mode: 0o700 })
    const files: string[] = []
    const left: string[] = []
    for (const f of COPIED_FILES) {
      const from = path.join(a.profileDir, f)
      if (!(await there(from))) continue
      const to = path.join(part, f)
      await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 })
      if (isDatabase(f)) {
        // A damaged journal must not cost the copy of everything else
        try {
          await copyDatabase(from, to)
        } catch {
          await fs.rm(to, { force: true })
          left.push(f)
          continue
        }
      } else await fs.copyFile(from, to)
      await fs.chmod(to, 0o600)
      files.push(f)
    }
    const copy: VersionCopy = { name, writtenBy: a.writtenBy, madeFor: a.madeFor, at: a.now.toISOString(), files, ...(left.length > 0 ? { left } : {}) }
    const { name: _name, ...said } = copy
    await fs.writeFile(path.join(part, 'copy.json'), `${JSON.stringify(said, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await fs.rename(part, path.join(root, name))
    return copy
  } catch (e) {
    await fs.rm(part, { recursive: true, force: true }).catch(() => {})
    throw e
  }
}

/** Copies the listed files that are there, and keeps the three newest copies. Throws when it could not be made. */
export async function makeCopy(a: { profileDir: string; writtenBy: string | null; madeFor: string; now: Date }): Promise<VersionCopy> {
  const copy = await make(a)
  await prune(a.profileDir)
  return copy
}

/** Puts a copy back, after keeping what is there now as a copy of its own, which it answers. */
export async function putBack(a: { profileDir: string; name: string; now: Date }): Promise<VersionCopy> {
  const copy = await copyOf(a.profileDir, a.name)
  if (copy === null) throw new Error(`no copy is named "${a.name}"`)
  const before = await make({ profileDir: a.profileDir, writtenBy: await readProfileVersion(a.profileDir), madeFor: 'before a restore', now: a.now })
  try {
    for (const f of COPIED_FILES) {
      if (copy.left?.includes(f)) continue
      const to = path.join(a.profileDir, f)
      // The present database's log belongs to it alone: read beside another file, it would be applied to that one
      if (isDatabase(f)) for (const beside of ['-wal', '-shm']) await fs.rm(`${to}${beside}`, { force: true })
      if (!copy.files.includes(f)) {
        await fs.rm(to, { force: true })
        continue
      }
      await fs.mkdir(path.dirname(to), { recursive: true })
      const tmp = `${to}.restore.tmp`
      try {
        await fs.copyFile(path.join(copiesDir(a.profileDir), copy.name, f), tmp)
        await fs.rename(tmp, to)
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => {})
        throw e
      }
    }
    await writeProfileVersion(a.profileDir, copy.writtenBy)
  } catch (e) {
    throw new Error(`${copy.name} was put back only in part (${e instanceof Error ? e.message : String(e)}); what was there before is the copy ${before.name}`)
  }
  await prune(a.profileDir, copy.name)
  return before
}
