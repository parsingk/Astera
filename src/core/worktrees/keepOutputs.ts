// What a Task rendered outlives the work folder it was made in (Mobile M3d design §2). A render goes where the project's
// .gitignore says it may, so no commit has it, `git status` does not name it, and removing the folder removed the only copy.
// Before a folder goes, its videos and images move beside it, to `.outputs/<the folder's name>/`: the same disk, so a move
// takes no time and no space, and a place found from the attempt's own `cwd`.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { findOutputs, projectReadRules, type Limits } from '../files/outputs'
import { heldIn } from '../git/held'
import { OUTPUTS_SHOWN } from '../remote/outputs'
import { askUntilAnswered, defaultActionPresenceCheck } from './presence'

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

/** `since`: when work in the folder began. `base`: the commit it began on. Rejects where a file could not be moved, and then the
 *  folder is not to be removed; what did move stays kept, and the next call goes on with the rest. */
export async function keepOutputs(
  folder: string,
  o: { since: number; base?: string; rename?: (from: string, to: string) => Promise<void> }
): Promise<{ kept: number; left: number }> {
  const none = { kept: 0, left: 0 }
  const there = await askUntilAnswered(defaultActionPresenceCheck, folder)
  if (there === 'missing') return none
  if (there !== 'present') throw new Error(`UNREACHABLE: could not look for results in ${folder} (${there})`)
  const rules = projectReadRules()
  const all = await findOutputs({ root: folder, cwd: folder, since: o.since, realOf: (rel) => rules.realOf(folder, rel), closed: rules.closed, limits: KEEP_LIMITS })
  if (!all || all.files.length === 0) return none
  const held = await heldIn(folder, o.base)
  const only = all.files.filter((f) => held(f.rel) === 'none')
  const chosen = [...only, ...all.files.filter((f) => held(f.rel) === 'commit')].slice(0, OUTPUTS_SHOWN)
  if (chosen.length === 0) return none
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
  return { kept: chosen.length, left }
}
