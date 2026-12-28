// The Host's look at the profile's run-configs.json. It reads it for its checks and the CLI; it writes one project's key
// only for a paired computer and only while no app is attached to it (server runs design §5.4: that app owns the file
// and rewrites it from memory, so the command refuses with APP_ATTACHED before this is reached), never otherwise.
//
// **Why this exists beside RunConfigStore.** The Host answers `listRunConfigs` itself when the app is
// not there to ask (src/host/orchDeps.ts), so `run-configs list` and `tasks add --validate` work with
// Astera closed. `RunConfigStore.load()` cannot be that read: on a corrupt file it copies it aside to
// `.bak` and starts empty, which is a write the app alone may make. Same reasoning as
// core/accounts/accountsFile.ts, and the same answer to a damaged file.
//
// **What the Host reads, and why that is enough of a boundary.** The app lists a folder only after
// its `assertAllowedPath` accepts it (a session's cwd, a worktree, a known project). The Host has none
// of those registries. It is only ever handed a Job's `cwd` out of the orchestration state, and what
// comes back is the folder's top-level names and three build files, reduced to `{id, name, type}`.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { RunConfig } from './config'
import { migrateRunConfigs } from './migrate'
import { loadRunConfigs } from './load'
import type { OrchRunConfig } from '../orchestration/command'
import { RepairNeeded } from '../settings/repairNeeded'
import { writeThroughTmp } from '../accounts/fileQueue'

/** One configuration as the orchestration layer sees it. **The one projection**: the app's
 *  `listRunConfigs` (ipc.ts) and this file's reader both go through it, so a configuration's command,
 *  env and cwd never leave either. */
export const orchRunConfigOf = (c: RunConfig): OrchRunConfig => ({ id: c.id, name: c.name, type: c.type })

/**
 * The app's path guard for `listRunConfigs`, widened by exactly one thing: a path that **is** a Job's
 * cwd in the orchestration state (CLI phase D, fix round 1).
 *
 * The app's `assertAllowedPath` accepts session cwds, registered worktrees and known history
 * projects. A Job created from a shell in a folder the app has never seen is none of those, so with
 * the app open `run-configs list` and `tasks add --validate` failed with "path not allowed", while
 * with the app closed the Host answered from that same cwd (the boundary this file's header states).
 * Workers already start in a Job's cwd, and reading its top-level names and three build files is
 * weaker than that. Exact match only: a subfolder or another spelling still goes to `guard`.
 * `jobs` is read on every call, so a Job committed a moment ago counts.
 */
export const allowingJobCwds =
  (jobs: () => readonly { cwd: string }[], guard: (p: string) => Promise<string>) =>
  async (p: string): Promise<string> =>
    jobs().some((j) => j.cwd === p) ? p : guard(p)

/**
 * The run configurations of `projectPath`: those saved for it in `filePath`, merged with the seeds
 * its build files give, exactly as the app merges them (`loadRunConfigs`).
 *
 * - **Missing file: no saved configurations**, the app's own reading of a profile that never saved one.
 * - **Unreadable JSON, or not a map: it throws**, with a message that says what to do. Not "no saved
 *   configurations", because every saved id would then be a 404 that is not true.
 * - A misshaped entry inside the map is dropped by `migrateRunConfigs`, the same call the app's load
 *   makes, so the two agree about which entries exist.
 */
export async function readRunConfigsFile(filePath: string, projectPath: string): Promise<OrchRunConfig[]> {
  const stored = migrateRunConfigs((await readMap(filePath))[projectPath], { allowIncomplete: true })
  const { configs } = await loadRunConfigs({ projectPath, stored, assertAllowedPath: async (p) => p })
  return configs.map(orchRunConfigOf)
}

/**
 * `projectPath`'s saved configurations exactly as stored — no seeds merged in, no projection to
 * `OrchRunConfig`. What RunManager.start needs a whole RunConfig for (a validation run picks one by
 * id and runs it), where readRunConfigsFile's narrowed shape would lose the command, env and cwd.
 * Same file, same damaged-file contract (RepairNeeded, never silently "no configurations").
 */
export async function readStoredRunConfigs(filePath: string, projectPath: string): Promise<RunConfig[]> {
  return migrateRunConfigs((await readMap(filePath))[projectPath], { allowIncomplete: true })
}

/** One project's stored list replaced, every other project kept, written through a temporary file. A file that cannot be
 *  read as a map throws `RepairNeeded` as the readers do, and nothing is written: a damaged file is the app's to repair,
 *  not this writer's to overwrite. */
export async function writeStoredRunConfigs(filePath: string, projectPath: string, configs: RunConfig[]): Promise<void> {
  const map = await readMap(filePath)
  map[projectPath] = configs
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await writeThroughTmp(filePath, JSON.stringify(map, null, 2))
}

async function readMap(filePath: string): Promise<Record<string, unknown>> {
  let text: string
  try {
    text = await fs.readFile(filePath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new RepairNeeded(`run-configs.json could not be read (${String(err)}); open Astera to repair it`, 'run-configs.json')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new RepairNeeded('run-configs.json is not valid JSON; open Astera to repair it', 'run-configs.json')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new RepairNeeded('run-configs.json is not a map of projects; open Astera to repair it', 'run-configs.json')
  return parsed as Record<string, unknown>
}
