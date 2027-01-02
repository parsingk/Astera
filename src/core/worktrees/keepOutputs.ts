// What a Task rendered outlives the work folder it was made in (Mobile M3d design §2). A render goes where the project's
// .gitignore says it may, so no commit has it, `git status` does not name it, and removing the folder removed the only copy.
// Before a folder goes, its videos and images move beside it, to `.outputs/<the folder's name>/`: the same disk, so a move
// takes no time and no space, and a place found from the attempt's own `cwd`.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { findOutputs, projectReadRules, type Limits } from '../files/outputs'
import { heldIn } from '../git/held'
import { OUTPUTS_SHOWN } from '../remote/outputs'
import { isSamePath } from '../files/tree'
import { askUntilAnswered, defaultActionPresenceCheck } from './presence'
import { pruneEmptyRepoDir } from './remove'

/** Further than a look for a list goes: what this one misses is gone. */
const KEEP_LIMITS: Limits = { entries: 200_000, depth: 16, ms: 20_000 }

export const keptDirOf = (folder: string): string => path.join(path.dirname(folder), '.outputs', path.basename(folder))

/** Beside the files kept: what makes the folder Astera's to remove, and what is not in it. */
export const KEPT_NOTE = '.astera-kept.json'
export interface KeptNote {
  v: 1
  /** The work folder they come from. */
  folder: string
  at: string
  /** How many more there were that no commit has either. They went with the folder. */
  left: number
}

export async function keptNoteOf(folder: string): Promise<KeptNote | null> {
  try {
    const note = JSON.parse(await fs.readFile(path.join(keptDirOf(folder), KEPT_NOTE), 'utf8')) as KeptNote | null
    return note?.v === 1 && typeof note.folder === 'string' && typeof note.left === 'number' ? note : null
  } catch {
    return null
  }
}

/** `since`: when work in the folder began. `base`: the commit it began on. Rejects where a file could not be moved, or the folder
 *  not be looked through, and then it is not to be removed; what did move stays kept, and the next call goes on with the rest.
 *  `cut`: the look stopped before the end of a very large folder, and there may be more. */
export async function keepOutputs(
  folder: string,
  o: { since: number; base?: string; rename?: (from: string, to: string) => Promise<void>; look?: typeof findOutputs }
): Promise<{ kept: number; left: number; cut?: true }> {
  const none = { kept: 0, left: 0 }
  const there = await askUntilAnswered(defaultActionPresenceCheck, folder)
  if (there === 'missing') return none
  if (there !== 'present') throw new Error(`UNREACHABLE: could not look for results in ${folder} (${there})`)
  const rules = projectReadRules()
  const all = await (o.look ?? findOutputs)({ root: folder, cwd: folder, since: o.since, realOf: (rel) => rules.realOf(folder, rel), closed: rules.closed, limits: KEEP_LIMITS })
  if (!all) throw new Error(`UNREACHABLE: could not look for results in ${folder}`)
  const cut = all.cut ? ({ cut: true } as const) : {}
  if (all.files.length === 0) return { ...none, ...cut }
  const held = await heldIn(folder, o.base)
  const only = all.files.filter((f) => held(f.rel) === 'none')
  const chosen = [...only, ...all.files.filter((f) => held(f.rel) === 'commit')].slice(0, OUTPUTS_SHOWN)
  if (chosen.length === 0) return { ...none, ...cut }
  const dir = keptDirOf(folder)
  const left = Math.max(0, only.length - OUTPUTS_SHOWN)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, KEPT_NOTE), JSON.stringify({ v: 1, folder, at: new Date().toISOString(), left } satisfies KeptNote))
  for (const [i, f] of chosen.entries()) {
    const from = path.join(folder, f.rel)
    const to = path.join(dir, f.rel)
    await fs.mkdir(path.dirname(to), { recursive: true })
    if (i < only.length) await (o.rename ?? fs.rename)(from, to)
    else {
      // A committed file that is missing would make the folder one with changes, which is never removed
      await fs.copyFile(from, to)
      const { atime, mtime } = await fs.stat(from)
      await fs.utimes(to, atime, mtime)
    }
  }
  return { kept: chosen.length, left, ...cut }
}

/** The files kept of a folder, by their path in it; none where nothing is kept. */
async function keptFiles(folder: string): Promise<{ rel: string; size: number }[]> {
  if (!(await isKept(folder))) return []
  const dir = keptDirOf(folder)
  const files = (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile() && !(e.name === KEPT_NOTE && e.parentPath === dir))
  return Promise.all(
    files.map(async (e) => {
      const full = path.join(e.parentPath, e.name)
      return { rel: path.relative(dir, full), size: (await fs.stat(full)).size }
    })
  )
}
const isKept = async (folder: string): Promise<boolean> => {
  const note = await keptNoteOf(folder)
  return note !== null && isSamePath(note.folder, folder)
}

export async function keptOf(folders: readonly string[]): Promise<{ files: number; bytes: number }> {
  const all = (await Promise.all(folders.map(keptFiles))).flat()
  return { files: all.length, bytes: all.reduce((n, f) => n + f.size, 0) }
}

/** Those of the folders that are not there any more. One that could not be asked about is not among them. */
export async function goneOf(folders: readonly string[]): Promise<string[]> {
  const said = await Promise.all(folders.map((f) => askUntilAnswered(defaultActionPresenceCheck, f)))
  return folders.filter((_, i) => said[i] === 'missing')
}

/** Removes what was kept of these folders. A place without the note Astera leaves is not Astera's, and stays. `root`: the
 *  worktrees root, below which a repository's own folder goes too once nothing is left in it. */
export async function dropKept(folders: readonly string[], root?: string): Promise<void> {
  for (const folder of folders) {
    if (!(await isKept(folder))) continue
    const dir = keptDirOf(folder)
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 })
    await fs.rmdir(path.dirname(dir)).catch(() => {}) // others are kept there still
    if (root !== undefined) await pruneEmptyRepoDir(folder, root)
  }
}

/** Removes what is kept under a worktrees root since before `cutoff` of folders nothing names any more: a drop that failed, or
 *  a folder removed after its Run was. Answers how many. */
export async function sweepKept(root: string, named: (folder: string) => boolean, cutoff: number): Promise<number> {
  const names = (dir: string): Promise<string[]> => fs.readdir(dir).catch(() => [])
  let swept = 0
  for (const repo of await names(root))
    for (const name of await names(path.join(root, repo, '.outputs'))) {
      const folder = path.join(root, repo, name)
      const note = await keptNoteOf(folder)
      if (!note || named(folder) || !(Date.parse(note.at) < cutoff)) continue
      await dropKept([folder], root)
      swept++
    }
  return swept
}
