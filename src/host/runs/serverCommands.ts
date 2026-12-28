// The `run-configs-*`, `consoles-*` and `tests-*` commands a paired computer sends (server runs design §5.3): a server
// project's run configurations, read and saved; its runs, started, watched, stopped, typed into and sized; a run's recent
// output and the file a console link names; its runs' test results, listed, and a configuration rerun whole or only its
// failures (§5.10); and, for what a run made, a media file's facts and the file a path printed in a remote session names
// (remote render and outputs design §7.5, §7.8). Only a person controller gets any of them (an agent or an unsaid client is
// refused, reads too): what runs on the server is the person's to watch in their Run tab. The gate (controllerGate.ts)
// has already kept a read-only pairing to the reads; this checks again, so the rule holds wherever it is called from.
import type { ControllerPrincipal } from '../../core/host/orchProtocol'
import type { OrchState } from '../../core/orchestration/state'
import { findProjectByKey } from '../../core/orchestration/projects'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isPathWithin, isSamePath } from '../../core/files/tree'
import { readablePath } from '../../core/files/remoteFiles'
import { mediaKindOf } from '../../core/files/media'
import { SERVER_LINK_READS, SERVER_MEDIA_READS } from '../../core/remote/outputs'
import type { MediaProbe } from '../media/probe'
import { resolveProjectLink } from './projectLink'
import { SESSION_INPUT_MAX } from '../../core/remote/sessions'
import { CONSOLES_WATCH_MAX, SERVER_RUN_CONTROLS, SERVER_RUN_READS, SERVER_TESTS_CONTROLS, SERVER_TESTS_READS } from '../../core/remote/serverRuns'
import { RepairNeeded } from '../../core/settings/repairNeeded'
import { isLang } from '../../core/i18n'
import { withLoginPath, type LoginPathCache } from '../../core/sessions/loginPath'
import { listJdks } from '../../core/run/scan/jdkScanner'
import { listPythonInterpreters } from '../../core/run/scan/pythonScanner'
import { listDotnetProjects } from '../../core/run/scan/dotnetScanner'
import { configsRevision, readServerConfigs, saveServerConfigs, serverPathGuard } from './configs'
import { readStoredRunConfigs } from '../../core/run/runConfigsFile'
import { ServerRunRefused, type ServerRuns } from './serverRuns'
import type { ServerTests } from './serverTests'
import { loadRunConfigs } from '../../core/run/load'
import { buildRunContext } from '../../core/run/build'
import { rerunArgs, type RerunPlan } from '../../core/tests/rerun'
import type { TestRunResult } from '../../core/tests/model'
import type { RunConfig } from '../../core/run/config'

/** The names this file answers, for a controller: the runs' and their test results'. */
export const SERVER_RUN_COMMANDS: ReadonlySet<string> = new Set([
  ...SERVER_RUN_READS,
  ...SERVER_RUN_CONTROLS,
  ...SERVER_TESTS_READS,
  ...SERVER_TESTS_CONTROLS,
  ...SERVER_MEDIA_READS,
  ...SERVER_LINK_READS
])
/** The commands that change something: one answered 2xx is an effect, so a resend with its request id replays it. */
export const SERVER_RUN_CONTROL_COMMANDS: ReadonlySet<string> = new Set([...SERVER_RUN_CONTROLS, ...SERVER_TESTS_CONTROLS])
const CONTROL = SERVER_RUN_CONTROL_COMMANDS

/** The longest console link target one `consoles-link` may carry: a path, with room. */
const LINK_TARGET_MAX = 4096
/** A console's size, at most: more than any screen. */
const SIZE_MAX = 2000

type Answer = { status: number; body: unknown }
const coded = (status: number, code: string, error: string): Answer => ({ status, body: { code, error } })

const START_STATUS: Record<ServerRunRefused['code'], number> = {
  RUNTIME_BUSY: 429,
  CONFIG_NOT_FOUND: 404,
  CONFIG_INCOMPLETE: 409,
  CWD_REFUSED: 409,
  START_FAILED: 500
}

/** The helpers the configuration form offers (JDKs, Python interpreters, .NET projects), looked up on the server. */
export interface ServerRunHelpers {
  jdks(env: NodeJS.ProcessEnv): Promise<unknown[]>
  pythonInterpreters(root: string, env: NodeJS.ProcessEnv): Promise<unknown[]>
  dotnetProjects(root: string): Promise<string[]>
}
const liveHelpers: ServerRunHelpers = {
  jdks: (env) => listJdks(env),
  pythonInterpreters: (root, env) => listPythonInterpreters(root, env),
  dotnetProjects: (root) => listDotnetProjects(root)
}

export async function serverRunCommand(a: {
  cmd: string
  args: Record<string, unknown>
  caller: { principal: ControllerPrincipal; agent: boolean }
  state: OrchState
  runs: ServerRuns
  /** The runs' test results (server runs design §5.9). */
  tests: ServerTests
  /** The remote's ffprobe, for `media-probe` (remote render and outputs design §7.6). */
  probe: MediaProbe
  configsFile: string
  platform: NodeJS.Platform
  appAttached(): boolean
  loginPath: Pick<LoginPathCache, 'fresh'>
  /** Ends a waiting `consoles-watch` early (the controller's link closed). */
  signal?: AbortSignal
  /** Test seam: the form's helpers, the real scanners by default. */
  helpers?: ServerRunHelpers
}): Promise<Answer> {
  const { cmd, args, caller } = a
  if (caller.agent || caller.principal.kind !== 'person')
    return coded(403, 'RUNTIME_PERMISSION_DENIED', `${cmd} is for a person at a paired computer; ${caller.principal.name} is not one`)
  if (CONTROL.has(cmd) && caller.principal.permission !== 'full-control')
    return coded(403, 'RUNTIME_PERMISSION_DENIED', `${cmd} needs full control; ${caller.principal.name} is paired read-only`)
  const by = caller.principal.clientId
  const projectOf = (key: unknown): { path: string; id: string } | Answer => {
    if (typeof key !== 'string' || key === '') return coded(400, 'ROOT_NOT_FOUND', `${cmd} needs a project: its id or name`)
    const found = findProjectByKey(a.state, key)
    if ('error' in found) return coded(404, found.error, `no single project ${JSON.stringify(key)} on this server`)
    return found.project
  }
  /** A run of one of this server's projects, by its id: one of none of them is no run to this caller. Ending one is the
   *  exception (`listed` false): a run whose project left the list still holds its port, and stop or ✕ must reach it. */
  const runOf = (id: unknown, listed = true): string | Answer => {
    const root = typeof id === 'string' && id !== '' ? a.runs.rootOf(id) : null
    if (root === null || (listed && !a.state.projects.some((p) => isSamePath(p.path, root))))
      return coded(404, 'RUN_NOT_FOUND', `no run ${JSON.stringify(id)} on this server`)
    return id as string
  }
  const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= SIZE_MAX

  try {
    switch (cmd) {
      case 'run-configs-get': {
        const project = projectOf(args.root)
        if ('status' in project) return project
        return { status: 200, body: await readServerConfigs({ file: a.configsFile, root: project.path, platform: a.platform, appAttached: a.appAttached() }) }
      }
      case 'run-configs-set': {
        const project = projectOf(args.root)
        if ('status' in project) return project
        // What named a test report before: a configuration that no longer does takes its last result with it, as
        // run.saveConfigs does on this computer. A damaged file is refused by the save below
        const before = await readStoredRunConfigs(a.configsFile, project.path).catch(() => [])
        const saved = await saveServerConfigs({
          file: a.configsFile,
          root: project.path,
          platform: a.platform,
          appAttached: a.appAttached(),
          revision: args.revision,
          configs: args.configs
        })
        // The other computers' watches answer now, naming the new revision, and read the list again
        if (saved.status === 200 && (saved.body as { ok?: unknown }).ok === true) {
          await a.tests.forgetGone(project.path, before, (saved.body as { configs: RunConfig[] }).configs)
          a.runs.changed(project.path)
        }
        return saved
      }
      case 'run-configs-helpers': {
        const project = projectOf(args.root)
        if ('status' in project) return project
        const helpers = a.helpers ?? liveHelpers
        // What a person's tools are found under on the server: their login shell's PATH, not the service's
        const env = withLoginPath(process.env, await a.loginPath.fresh())
        const [jdks, pythonInterpreters, dotnetProjects] = await Promise.all([
          helpers.jdks(env),
          helpers.pythonInterpreters(project.path, env),
          helpers.dotnetProjects(project.path)
        ])
        return { status: 200, body: { jdks, pythonInterpreters, dotnetProjects } }
      }
      case 'consoles-watch': {
        const project = projectOf(args.root)
        if ('status' in project) return project
        const cursor = typeof args.cursor === 'number' && Number.isFinite(args.cursor) ? args.cursor : undefined
        const wait = typeof args.wait === 'number' && Number.isFinite(args.wait) ? Math.min(Math.max(0, args.wait), CONSOLES_WATCH_MAX) : 0
        const body = await a.runs.watch({ root: project.path, caller: by, wait, ...(cursor !== undefined ? { cursor } : {}), ...(a.signal ? { signal: a.signal } : {}) })
        // The list's stored revision and the server app's hold, read as the watch answers: a computer reads the list
        // again when either moved (another computer saved, the server's app attached), or its own first read failed. No
        // revision for a damaged file, which the list's read refuses by name
        const revision = await readStoredRunConfigs(a.configsFile, project.path).then(configsRevision, () => null)
        return { status: 200, body: { ...body, configs: { revision, appAttached: a.appAttached() }, testsSeq: a.tests.seqOf(project.path) } }
      }
      case 'consoles-start': {
        const project = projectOf(args.root)
        if ('status' in project) return project
        if (typeof args.config !== 'string' || args.config === '') return coded(400, 'INVALID_CONFIG', 'consoles-start needs a configuration: its id')
        const lang = isLang(args.lang) ? { lang: args.lang } : {}
        return { status: 200, body: await a.runs.start({ root: project.path, projectId: project.id, configId: args.config, by, ...lang }) }
      }
      case 'media-probe': {
        // The extension first, before anything is read: ffprobe is run for a video or an image and nothing else
        if (typeof args.path !== 'string' || mediaKindOf(args.path) === null) return coded(400, 'NOT_MEDIA', 'media-probe needs the path of a video or image')
        const project = projectOf(args.root)
        if ('status' in project) return project
        const real = await readablePath(project.path, args.path, { credentials: false })
        if (typeof real !== 'string') return coded(real.refused.status, real.refused.code, real.refused.message)
        // A regular file only: ffprobe opens what it is given, and a pipe by a video's name would be read in its reader's place
        const isFile = await fs.stat(real).then(
          (st) => st.isFile(),
          () => false
        )
        if (!isFile) return coded(400, 'NOT_A_FILE', 'media-probe reads a regular file')
        const facts = await a.probe.probe(real)
        if (facts === 'no-ffprobe') return coded(404, 'NO_FFPROBE', 'this computer has no ffprobe on its PATH')
        if (facts === 'failed') return coded(422, 'PROBE_FAILED', 'ffprobe could not read the file')
        return { status: 200, body: facts }
      }
      case 'files-link': {
        if (typeof args.target !== 'string' || args.target === '' || args.target.length > LINK_TARGET_MAX)
          return coded(400, 'INVALID_TARGET', `files-link needs a target of at most ${LINK_TARGET_MAX} characters`)
        const project = projectOf(args.root)
        if ('status' in project) return project
        // The folder the path was printed in: the project's root when none is said (a project's own terminal), else a
        // folder of the project. One that is not (a session started elsewhere) names no file of this project
        const cwd = args.cwd === undefined ? project.path : args.cwd
        if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !isPathWithin(project.path, cwd)) return { status: 200, body: { rel: null } }
        const found = await resolveProjectLink({ root: project.path, cwd, target: args.target })
        return { status: 200, body: { rel: found?.rel ?? null } }
      }
      case 'tests-list': {
        const project = projectOf(args.root)
        if ('status' in project) return project
        return { status: 200, body: { results: await a.tests.list(project.path) } }
      }
      case 'tests-rerun': {
        // As tests.rerun on this computer (main/ipc.ts): the filter comes from the stored result and configuration, never
        // from text the computer sends, built for this server's shell
        const project = projectOf(args.root)
        if ('status' in project) return project
        if (typeof args.config !== 'string' || args.config === '') return coded(400, 'INVALID_CONFIG', 'tests-rerun needs a configuration: its id')
        const stored = await readStoredRunConfigs(a.configsFile, project.path)
        const config = stored.find((c) => c.id === args.config)
        if (!config) return coded(404, 'CONFIG_NOT_FOUND', `no stored configuration ${JSON.stringify(args.config)} in this project`)
        let plan: RerunPlan = { append: '', scope: 'all' }
        let base: TestRunResult | undefined
        if (args.failures === true) {
          base = (await a.tests.list(project.path)).find((r) => r.configId === config.id)
          if (base) {
            const { files } = await loadRunConfigs({ projectPath: project.path, stored, assertAllowedPath: serverPathGuard(project.path) })
            plan = rerunArgs(config, base, buildRunContext(files, a.platform))
          } else plan = { append: '', scope: 'all', why: 'not-narrowable' }
        }
        // The mark goes on the pressed configuration's own run, not on a before-launch step's
        const reran = plan.scope !== 'all' ? base : undefined
        const lang = isLang(args.lang) ? { lang: args.lang } : {}
        const started = await a.runs.start({
          root: project.path,
          projectId: project.id,
          configId: config.id,
          by,
          ...lang,
          ...(plan.append !== '' ? { append: plan.append } : {}),
          ...(reran ? { onRoot: (runId: string) => a.tests.markRerun(runId, reran) } : {})
        })
        return { status: 200, body: { ...started, scope: plan.scope, ...(plan.why !== undefined ? { why: plan.why } : {}) } }
      }
    }
    const runId = runOf(args.id, cmd !== 'consoles-stop' && cmd !== 'consoles-dismiss')
    if (typeof runId !== 'string') return runId
    switch (cmd) {
      case 'consoles-stop':
        a.runs.stop(runId)
        return { status: 200, body: { ok: true } }
      case 'consoles-dismiss':
        return a.runs.dismiss(runId) ? { status: 200, body: { ok: true } } : coded(409, 'RUN_LIVE', 'the run is still going: stop it first')
      case 'consoles-input': {
        if (typeof args.data !== 'string' || args.data === '') return coded(400, 'INVALID_INPUT', 'consoles-input needs data: the keys to send')
        if (args.data.length > SESSION_INPUT_MAX) return coded(400, 'INVALID_INPUT', `at most ${SESSION_INPUT_MAX} characters at once`)
        return a.runs.input(runId, args.data, by) ? { status: 200, body: { ok: true } } : coded(409, 'RUN_ENDED', 'the run has ended')
      }
      case 'consoles-resize': {
        if (!whole(args.cols) || !whole(args.rows)) return coded(400, 'INVALID_SIZE', `consoles-resize needs cols and rows, whole numbers from 1 to ${SIZE_MAX}`)
        a.runs.resize(runId, args.cols, args.rows, by)
        return { status: 200, body: { ok: true } }
      }
      case 'consoles-output':
        return { status: 200, body: a.runs.output(runId) ?? { text: '', end: 0 } }
      case 'consoles-link': {
        if (typeof args.target !== 'string' || args.target === '' || args.target.length > LINK_TARGET_MAX)
          return coded(400, 'INVALID_TARGET', `consoles-link needs a target of at most ${LINK_TARGET_MAX} characters`)
        const found = await a.runs.link(runId, args.target)
        return { status: 200, body: { rel: found?.rel ?? null } }
      }
    }
    return coded(400, 'UNKNOWN_COMMAND', `${cmd} is not a run command`)
  } catch (e) {
    if (e instanceof ServerRunRefused) return coded(START_STATUS[e.code], e.code, e.message)
    if (e instanceof RepairNeeded) return coded(409, 'REPAIR_NEEDED', `${e.file} on the server is damaged: open Astera there to repair it`)
    throw e
  }
}
