// A server project's run configurations, for a paired computer (server runs design §5.1 and §5.4): read with what the
// server detects in the project and the server's own platform, and written into the Host profile's run-configs.json
// under the project's registered path, the key the Host's checks read a Job's configurations by. Writing is refused
// while an app is attached on the server (it owns the file and rewrites it from memory), over a list someone else
// changed meanwhile (the revision), and for a Docker configuration this computer may not make or change; the stored
// Docker ones are kept whatever the list says.
import { createHash } from 'node:crypto'
import path from 'node:path'
import type { RunConfig } from '../../core/run/config'
import { hasDockerfile, isSpringBootProject } from '../../core/run/config'
import { buildRunContext, type RunContext } from '../../core/run/build'
import { hasPythonProject } from '../../core/run/python'
import { loadRunConfigs } from '../../core/run/load'
import { readStoredRunConfigs, writeStoredRunConfigs } from '../../core/run/runConfigsFile'
import { saveConfigsBatch } from '../../core/run/saveConfigs'
import { oneAtATime } from '../../core/accounts/fileQueue'
import { readablePath } from '../../core/files/remoteFiles'
import { isPathWithin } from '../../core/files/tree'
import { SERVER_DOCKER_KINDS as DOCKER_KINDS } from '../../core/remote/serverRuns'

/** The kinds a paired computer neither makes nor changes (the person chose the command-line kinds, 2026-12-23). */
export const SERVER_DOCKER_KINDS: ReadonlySet<string> = new Set<string>(DOCKER_KINDS)
/** The most one save may carry: a project's configurations, with room. */
export const SERVER_CONFIGS_MAX_BYTES = 256 * 1024

export interface ServerConfigsAnswer {
  configs: RunConfig[]
  /** Stored configurations this computer may run but not change (the Docker ones). */
  readOnlyIds: string[]
  revision: string
  context: RunContext
  isSpringBoot: boolean
  isPythonProject: boolean
  appAttached: boolean
  /** Unused by a server form (no Docker kind is offered), kept so the answer reads like run.list's. */
  hasDockerfile: boolean
}

type Answer = { status: number; body: unknown }
const coded = (status: number, code: string, error: string): Answer => ({ status, body: { code, error } })

/** What a save is checked against: the stored list as it stands, so two computers cannot overwrite each other unseen. */
export const configsRevision = (stored: RunConfig[]): string => createHash('sha256').update(JSON.stringify(stored)).digest('hex').slice(0, 16)

/**
 * The path guard a server project's run code uses in place of the app's registries: a path inside `root`, by its name
 * and by its real path (a link that leads out is refused), passing the read rules (no credential file, no `.git`).
 * The root itself passes.
 */
export function serverPathGuard(root: string): (p: string) => Promise<string> {
  return async (p) => {
    const resolved = path.resolve(root, p)
    if (!isPathWithin(root, resolved)) throw new Error(`${p} is outside the project`)
    const rel = path.relative(root, resolved).split(path.sep).join('/')
    if (rel === '') return resolved
    const real = await readablePath(root, rel, { credentials: false })
    if (typeof real !== 'string') throw new Error(real.refused.message)
    return resolved
  }
}

export async function readServerConfigs(a: { file: string; root: string; platform: NodeJS.Platform; appAttached: boolean }): Promise<ServerConfigsAnswer> {
  const stored = await readStoredRunConfigs(a.file, a.root)
  const { configs, files, texts } = await loadRunConfigs({ projectPath: a.root, stored, assertAllowedPath: serverPathGuard(a.root) })
  return {
    configs,
    readOnlyIds: stored.filter((c) => SERVER_DOCKER_KINDS.has(c.type)).map((c) => c.id),
    revision: configsRevision(stored),
    context: buildRunContext(files, a.platform),
    isSpringBoot: isSpringBootProject(texts),
    isPythonProject: hasPythonProject(files),
    appAttached: a.appAttached,
    hasDockerfile: hasDockerfile(files)
  }
}

/** Two configurations the same but for their before-launch list. */
function sameBesideRefs(a: RunConfig, b: RunConfig): boolean {
  const rest = (c: RunConfig): string => {
    const { beforeLaunch: _refs, ...others } = c as RunConfig & { beforeLaunch?: string[] }
    return JSON.stringify(others)
  }
  return rest(a) === rest(b)
}

/** Whether a Docker configuration's before-launch list `now` comes from `was` only by the editor's own rewrites
 *  (core/run/draft.ts retarget): a reference to a configuration the list deleted is dropped, and a detected one's
 *  reference follows its promoted copy (an id new to the stored list). Nothing added, nothing reordered, and no reference
 *  to a configuration still there dropped. */
function followsRefs(was: string[], now: string[], ids: { storedIds: Set<string>; sentIds: Set<string>; dockerIds: Set<string> }): boolean {
  let j = 0
  for (const ref of was) {
    if (j < now.length && now[j] === ref) {
      j++
      continue
    }
    if (ref.startsWith('seed:') && j < now.length && ids.sentIds.has(now[j]) && !ids.storedIds.has(now[j])) {
      j++
      continue
    }
    const deleted = !ref.startsWith('seed:') && !ids.sentIds.has(ref) && !ids.dockerIds.has(ref)
    if (!deleted) return false
  }
  return j === now.length
}

/** The configuration editor's Apply for a server project: the stored list becomes `configs`, as run.saveConfigs does on
 *  this computer, with the server's rules above around it. One save at a time per configurations file: the revision
 *  check, the Docker rule and the write are one step, so two Applies at once (two projects, or two computers on one)
 *  never read the same file and drop each other's change. */
export async function saveServerConfigs(a: Parameters<typeof saveNow>[0]): Promise<Answer> {
  let answer: Answer | undefined
  await oneAtATime(a.file, async () => {
    answer = await saveNow(a)
  })
  return answer as Answer
}

async function saveNow(a: {
  file: string
  root: string
  platform: NodeJS.Platform
  appAttached: boolean
  revision: unknown
  configs: unknown
}): Promise<Answer> {
  if (!Array.isArray(a.configs)) return coded(400, 'INVALID_CONFIG', 'run-configs-set needs --configs, a list of configurations')
  if (JSON.stringify(a.configs).length > SERVER_CONFIGS_MAX_BYTES)
    return coded(413, 'TOO_LARGE', `the configurations are larger than ${SERVER_CONFIGS_MAX_BYTES / 1024} KiB`)
  if (a.appAttached) return coded(409, 'APP_ATTACHED', 'an Astera app is attached to this server and keeps its run configurations: change them there')
  const stored = await readStoredRunConfigs(a.file, a.root)
  if (a.revision !== configsRevision(stored))
    return coded(409, 'CONFIGS_CHANGED', 'the run configurations changed on the server since they were read: read them again')
  const sent = a.configs as RunConfig[]
  const storedDocker = new Map(stored.filter((c) => SERVER_DOCKER_KINDS.has(c.type)).map((c) => [c.id, c]))
  const refs = { storedIds: new Set(stored.map((c) => c.id)), sentIds: new Set(sent.map((c) => c?.id)), dockerIds: new Set(storedDocker.keys()) }
  // A Docker configuration as stored, or with its before-launch list following a deletion or a promotion (followsRefs)
  const taken = new Map<string, RunConfig>()
  for (const c of sent) {
    if (c === null || typeof c !== 'object' || !SERVER_DOCKER_KINDS.has((c as { type?: unknown }).type as string)) continue
    const was = storedDocker.get(c.id)
    if (!was || !sameBesideRefs(was, c) || !followsRefs(was.beforeLaunch ?? [], c.beforeLaunch ?? [], refs))
      return coded(400, 'KIND_UNSUPPORTED', `${String(c.name)}: a Docker configuration is made and changed in the server's own app`)
    taken.set(c.id, c)
  }
  // The stored Docker configurations wherever the list put them or left them out: as sent when only their references
  // followed, else as they are
  const configs = [
    ...sent.map((c) => (c && storedDocker.has(c.id) ? (taken.get(c.id) ?? (storedDocker.get(c.id) as RunConfig)) : c)),
    ...[...storedDocker.values()].filter((c) => !refs.sentIds.has(c.id))
  ]
  const guard = serverPathGuard(a.root)
  const saved = await saveConfigsBatch({
    projectPath: a.root,
    configs,
    platform: a.platform,
    assertConfigCwd: async (root, cwd) => {
      if (cwd === undefined || cwd === null || cwd === '') return
      if (typeof cwd !== 'string') throw new Error('cwd is not a string')
      // Resolved, not joined, as the start resolves it (core/run/prepare.ts): an absolute folder is taken as it is
      await guard(path.resolve(root, cwd))
    },
    store: { save: (p, c) => writeStoredRunConfigs(a.file, p, c) }
  })
  return { status: 200, body: saved.ok ? { ...saved, revision: configsRevision(saved.configs) } : saved }
}
