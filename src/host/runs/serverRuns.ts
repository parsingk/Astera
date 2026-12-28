// A server project's runs, started by its Host for its paired computers (server runs design §5.2, §5.5, §5.6). They are
// the server's own, not any one computer's: every paired person sees them, a run keeps going while its starter is
// away, and the output a computer missed is read again from the pty when it comes back. Each is a `server-run` pty in
// the Host's registry, which no local app is told of (host/ptyHost.ts) and which a paired person subscribes to
// (host/gatewayLink.ts). They end with the Host: a new Host holds none.
//
// A ▶ goes as the app's does: the stored configurations and what the project shows are read, the launch is planned and
// every step assembled before anything starts (core/run/prepare.ts), then the steps run in order (core/run/execute.ts),
// each a restart of its live run or a new one (core/run/instances.ts). What differs is where things come from: the
// configurations from the Host profile's run-configs.json, the path guard the project's own (host/runs/configs.ts),
// the environment the Host's with the login shell's PATH first (core/sessions/loginPath.ts).
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { RunManager, type KillRunner } from '../../core/run/runManager'
import type { RunStatus } from '../../core/run/config'
import { decideStart } from '../../core/run/instances'
import { prepareLaunch } from '../../core/run/prepare'
import { executeLaunch } from '../../core/run/execute'
import { readStoredRunConfigs } from '../../core/run/runConfigsFile'
import { hostWorkerBaseEnv } from '../../core/host/spawn'
import { withLoginPath, type LoginPathCache } from '../../core/sessions/loginPath'
import { hostPtyFactory } from '../spawner'
import type { PtyRegistry } from '../registry'
import { t as tIn, type Lang, type MessageKey } from '../../core/i18n'
import { SERVER_RUNS_LIVE_MAX } from '../../core/remote/serverRuns'
import type { RunOutputs } from '../../core/remote/outputs'
import { serverPathGuard } from './configs'
import { resolveProjectLink } from './projectLink'

export { SERVER_RUNS_LIVE_MAX }
/** The longest a watch waits for a change before it answers the same. */
export const SERVER_RUNS_WAIT_MAX = 25_000
/** The launches a project keeps for its watchers: the latest, enough for every computer pressing ▶ around the same time. */
const LAUNCHES_KEPT = 20

export interface ServerRunRow {
  runId: string
  /** The pty a paired computer subscribes to for the output; null once the registry no longer holds it. */
  ptyId: string | null
  configId: string
  configName: string
  command: string
  seq: number
  status: 'running' | 'stopping' | 'exited'
  exitCode?: number
  startedAt: number
  exitedAt?: number
  stopped?: true
  /** Relative to the project root, '' for it. */
  cwd: string
  /** Started by another computer than the one asking. */
  byOther: boolean
  launchId: string
  /** The videos and images the run wrote (remote render and outputs design §7.4): absent until the scan at its end is
   *  done, and when it found none. */
  outputs?: RunOutputs
}

/** One ▶: where its console should move once the pressed configuration starts, or why it did not. */
export interface ServerLaunch {
  launchId: string
  focusRunId?: string
  failed?: { configName: string; reason: string }
}

export interface ServerRunsAnswer {
  cursor: number
  /** This service's own name, new each time the Host starts: a computer that sees it change knows the runs it showed
   *  ended with the Host, rather than being dismissed elsewhere. */
  service: string
  /** The server's clock as it answered: the runs' times are read on it. */
  now: number
  runs: ServerRunRow[]
  launches: ServerLaunch[]
}

/** A live server run as a Runtime's overview lists it: every project's, with the pairing that started it. */
export interface ServerRunLive {
  runId: string
  ptyId: string
  configName: string
  startedAt: number
  by: string
}

export interface ServerRuns {
  /** `lang` is the pressing computer's: a refusal and a launch's failure are read there, beside its own words. `append`
   *  goes on the pressed configuration's own command only (a rerun of its failures, server runs design §5.10), and
   *  `onRoot` is told that configuration's run whenever the launch gets to it. */
  start(a: {
    root: string
    projectId: string
    configId: string
    by: string
    lang?: Lang
    append?: string
    onRoot?(runId: string): void
  }): Promise<{ launchId: string; firstRunId: string }>
  stop(runId: string): boolean
  /** Every run that has not exited and whose pty the registry still holds, across projects and pairings. */
  live(): ServerRunLive[]
  dismiss(runId: string): boolean
  /** Types into the run as the computer that sent it, as a server shell types. */
  input(runId: string, data: string, by: string): boolean
  /** The size that computer's console asks for, by the sessions' rule: the side that typed last keeps the size. */
  resize(runId: string, cols: number, rows: number, by: string): boolean
  output(runId: string): { text: string; end: number } | null
  link(runId: string, target: string): Promise<{ rel: string } | null>
  watch(a: { root: string; caller: string; cursor?: number; wait: number; signal?: AbortSignal }): Promise<ServerRunsAnswer>
  /** The run's project root, for the command layer's per-project check; null for an unknown run. */
  rootOf(runId: string): string | null
  /** The project's configurations changed: its waiting watches answer now. */
  changed(root: string): void
  /** What a finished run made, found by the scan at its end and again as each file's facts come in: kept with the run
   *  and gone with it, and the project's waiting watches answer. A run this service no longer holds is ignored (it was
   *  dismissed, or ▶ took its seat, while the scan ran). */
  setOutputs(runId: string, o: RunOutputs): void
  /** The Host is leaving and kills its runs next: a run that ends from here on is no run that finished, so onExited is
   *  told of none (its configuration's earlier result stays, as this computer's app keeps none for a run it lost). */
  closing(): void
}

/** A refusal the command layer answers with its own status (host/runs/serverCommands.ts). */
export class ServerRunRefused extends Error {
  constructor(
    readonly code: 'RUNTIME_BUSY' | 'CONFIG_NOT_FOUND' | 'CONFIG_INCOMPLETE' | 'CWD_REFUSED' | 'START_FAILED',
    message: string
  ) {
    super(message)
  }
}

interface ServerRunsDeps {
  registry: PtyRegistry
  platform: NodeJS.Platform
  killRunner?: KillRunner
  /** What a stopped run's processes are ended with off win32 (endRun.ts); without one the pty's process alone is hung
   *  up. */
  endTree?: (pid: number) => Promise<void>
  env: NodeJS.ProcessEnv
  configsFile: string
  loginPath: Pick<LoginPathCache, 'fresh' | 'current'>
  log(m: string): void
  /** The Host's own language, for a start that names none. */
  t: (key: string, params?: Record<string, string | number>) => string
  /** A run ended, with the folder it worked in: where its test report is read (server runs design §5.9). Once a run. */
  onExited?(s: RunStatus, cwd: string): void
}

export function createServerRuns(d: ServerRunsDeps): ServerRuns {
  const runs = new RunManager(
    // No `pty-opened`: no local app is told of a server run
    hostPtyFactory({ registry: d.registry, onOpened: () => {} }),
    d.platform,
    d.killRunner,
    () => withLoginPath(hostWorkerBaseEnv(d.env), d.loginPath.current()),
    'server-run',
    d.endTree === undefined
      ? undefined
      : (pid) =>
          d.endTree!(pid).catch((err: unknown) => {
            d.log(`the processes of a stopped run (pid ${pid}) could not all be ended: ${err instanceof Error ? err.message : String(err)}`)
          })
  )
  /** Who started each run, under which ▶. Kept here rather than read off the pty's note: the registry lets an ended
   *  pty go before this service lets its run go. */
  const notes = new Map<string, { by: string; launchId: string }>()
  /** What each finished run made (setOutputs); held only as long as the run is. */
  const outputs = new Map<string, RunOutputs>()
  /** Each project's change count and its waiting watchers. A new service starts its counts at its own start time, so a
   *  cursor a computer kept from the Host before is never taken for one of this Host's. */
  const base = Date.now()
  const service = randomUUID()
  const counts = new Map<string, number>()
  const waiters = new Map<string, Set<() => void>>()
  const launches = new Map<string, ServerLaunch[]>()
  const countOf = (root: string): number => counts.get(root) ?? base
  const bump = (root: string): void => {
    counts.set(root, countOf(root) + 1)
    const ws = waiters.get(root)
    waiters.delete(root)
    for (const w of ws ?? []) w()
  }
  /** The runs whose end onExited heard: a status sent again after it does not tell it twice. */
  const ended = new Set<string>()
  let leaving = false
  runs.onStatus = (s) => {
    bump(s.projectPath)
    if (s.status !== 'exited' || ended.has(s.runId) || leaving) return
    ended.add(s.runId)
    try {
      d.onExited?.(s, runs.cwdOf(s.runId) ?? s.projectPath)
    } catch (e) {
      d.log(`run ${s.runId} end not handled: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const busy = (say: ServerRunsDeps['t']): ServerRunRefused =>
    new ServerRunRefused('RUNTIME_BUSY', say('serverRun.busy', { max: SERVER_RUNS_LIVE_MAX }))

  const ptyIdOf = (runId: string): string | null => {
    let found: string | null = null
    for (const e of d.registry.list()) {
      if (e.meta?.kind !== 'server-run' || e.meta.id !== runId) continue
      if (e.alive) return e.id
      found = e.id
    }
    return found
  }
  const livePtyOf = (runId: string): string | null => {
    if (runs.get(runId)?.status !== 'running') return null
    const id = ptyIdOf(runId)
    return id !== null && d.registry.list().some((e) => e.id === id && e.alive) ? id : null
  }

  const rowOf = (s: RunStatus, root: string, caller: string): ServerRunRow => {
    const note = notes.get(s.runId)
    const cwd = runs.cwdOf(s.runId) ?? root
    return {
      runId: s.runId,
      ptyId: ptyIdOf(s.runId),
      configId: s.configId,
      configName: s.configName,
      command: s.command,
      seq: s.seq,
      status: s.status,
      ...(s.exitCode !== undefined ? { exitCode: s.exitCode } : {}),
      startedAt: s.startedAt,
      ...(s.exitedAt !== undefined ? { exitedAt: s.exitedAt } : {}),
      ...(s.stopped ? { stopped: true as const } : {}),
      cwd: path.relative(root, cwd).split(path.sep).join('/'),
      byOther: note?.by !== caller,
      launchId: note?.launchId ?? '',
      ...(outputs.has(s.runId) ? { outputs: outputs.get(s.runId) } : {})
    }
  }
  const answerFor = (root: string, caller: string): ServerRunsAnswer => ({
    cursor: countOf(root),
    service,
    now: Date.now(),
    runs: runs.listByProject(root).map((s) => rowOf(s, root, caller)),
    launches: (launches.get(root) ?? []).map((l) => ({ ...l, ...(l.failed ? { failed: { ...l.failed } } : {}) }))
  })

  const start: ServerRuns['start'] = async (a) => {
    const lang = a.lang
    const say: ServerRunsDeps['t'] = lang === undefined ? d.t : (key, params) => tIn(lang, key as MessageKey, params)
    // No cap here: ▶ on a running configuration restarts it and adds no run. The cap is the first step's, as it starts
    await d.loginPath.fresh()
    const stored = await readStoredRunConfigs(d.configsFile, a.root)
    // A refusal of the guard is a working folder that leads out of the project now (a link made since it was saved)
    const guard = serverPathGuard(a.root)
    const guarded = async (p: string): Promise<string> => {
      try {
        return await guard(p)
      } catch (e) {
        throw new ServerRunRefused('CWD_REFUSED', e instanceof Error ? e.message : String(e))
      }
    }
    let prepared: Awaited<ReturnType<typeof prepareLaunch>>
    try {
      prepared = await prepareLaunch({ projectPath: a.root, rootId: a.configId, stored, assertAllowedPath: guarded, t: say })
    } catch (e) {
      if (e instanceof ServerRunRefused) throw e
      const message = e instanceof Error ? e.message : String(e)
      throw new ServerRunRefused(message.startsWith('NO_CONFIG') ? 'CONFIG_NOT_FOUND' : 'CONFIG_INCOMPLETE', message)
    }
    const { plan, prepared: steps, projectName } = prepared
    const launch: ServerLaunch = { launchId: randomUUID() }
    const kept = [...(launches.get(a.root) ?? []), launch].slice(-LAUNCHES_KEPT)
    launches.set(a.root, kept)
    const nameOf = (id: string): string => steps.get(id)?.config.name ?? id
    // The steps the pressed one waits on, however far back: one of them ending badly is why it never starts
    const after = new Map(plan.steps.map((s) => [s.configId, s.after]))
    const upstream = new Set<string>()
    const walk = (id: string): void => {
      for (const u of after.get(id) ?? []) if (!upstream.has(u)) (upstream.add(u), walk(u))
    }
    walk(plan.focusId)
    const configOfRun = new Map<string, string>()
    const fail = (configName: string, reason: string): void => {
      if (launch.focusRunId || launch.failed) return
      launch.failed = { configName, reason }
      bump(a.root)
    }

    // A first step refused (the cap, a start that failed) leaves no launch behind: nothing pressed it into being
    const forget = (e: unknown): never => {
      launches.set(a.root, (launches.get(a.root) ?? []).filter((l) => l !== launch))
      throw e
    }
    const first = await executeLaunch(plan, {
      startOne: async (stepId) => {
        const step = steps.get(stepId)
        if (!step) throw new ServerRunRefused('CONFIG_NOT_FOUND', `NO_CONFIG: ${stepId}`)
        const opts = {
          projectPath: a.root,
          projectName,
          config: step.config,
          command: stepId === a.configId && a.append ? `${step.command}${a.append}` : step.command,
          note: { projectId: a.projectId, by: a.by, launchId: launch.launchId }
        }
        const decision = decideStart(runs.listByProject(a.root), step.config)
        if (decision.action === 'start' && runs.listActive().length >= SERVER_RUNS_LIVE_MAX) throw busy(say)
        let started: RunStatus
        try {
          started = decision.action === 'restart' ? await runs.restart(decision.runId, opts) : runs.start(opts)
        } catch (e) {
          throw e instanceof ServerRunRefused ? e : new ServerRunRefused('START_FAILED', e instanceof Error ? e.message : String(e))
        }
        notes.set(started.runId, { by: a.by, launchId: launch.launchId })
        for (const id of notes.keys()) if (runs.get(id) === null) notes.delete(id)
        for (const id of ended) if (runs.get(id) === null) ended.delete(id)
        for (const id of outputs.keys()) if (runs.get(id) === null) outputs.delete(id)
        configOfRun.set(started.runId, stepId)
        if (stepId === a.configId) a.onRoot?.(started.runId)
        return started
      },
      whenExited: async (runId) => {
        const code = await runs.whenExited(runId)
        const stepId = configOfRun.get(runId)
        if (code !== 0 && stepId !== undefined && upstream.has(stepId))
          fail(
            nameOf(plan.focusId),
            code === null ? say('serverRun.stepStopped', { name: nameOf(stepId) }) : say('serverRun.stepExited', { name: nameOf(stepId), code })
          )
        return code
      },
      onFocus: (s) => {
        launch.focusRunId = s.runId
        bump(a.root)
      },
      onFailed: (stepId, detail) => fail(nameOf(stepId), detail)
    }).catch(forget)
    return { launchId: launch.launchId, firstRunId: first.runId }
  }

  return {
    start,
    stop: (runId) => {
      if (runs.get(runId) === null) return false
      runs.stop(runId)
      return true
    },
    dismiss: (runId) => {
      const s = runs.get(runId)
      if (s === null || s.status !== 'exited') return false
      runs.dismiss(runId)
      notes.delete(runId)
      ended.delete(runId)
      outputs.delete(runId)
      bump(s.projectPath)
      return true
    },
    input: (runId, data, by) => {
      const ptyId = livePtyOf(runId)
      if (ptyId === null) return false
      d.registry.write(ptyId, data, { person: true, side: `controller:${by}` })
      return true
    },
    resize: (runId, cols, rows, by) => {
      const ptyId = livePtyOf(runId)
      if (ptyId === null) return false
      return d.registry.resizeFor(ptyId, `controller:${by}`, cols, rows)
    },
    output: (runId) => (runs.get(runId) === null ? null : runs.replay(runId)),
    link: async (runId, target) => {
      const root = runs.get(runId)?.projectPath
      const cwd = runs.cwdOf(runId)
      if (!root || !cwd) return null
      return resolveProjectLink({ root, cwd, target })
    },
    watch: async (a) => {
      if (a.cursor === undefined || a.cursor !== countOf(a.root) || a.signal?.aborted) return answerFor(a.root, a.caller)
      const wait = Math.max(0, Math.min(a.wait, SERVER_RUNS_WAIT_MAX))
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const done = (): void => {
          if (timer !== undefined) clearTimeout(timer)
          waiters.get(a.root)?.delete(done)
          a.signal?.removeEventListener('abort', done)
          resolve()
        }
        const ws = waiters.get(a.root) ?? new Set<() => void>()
        ws.add(done)
        waiters.set(a.root, ws)
        timer = setTimeout(done, wait)
        a.signal?.addEventListener('abort', done, { once: true })
      })
      return answerFor(a.root, a.caller)
    },
    rootOf: (runId) => runs.get(runId)?.projectPath ?? null,
    changed: (root) => bump(root),
    setOutputs: (runId, o) => {
      const s = runs.get(runId)
      if (s === null) return
      outputs.set(runId, o)
      bump(s.projectPath)
    },
    live: () => {
      const out: ServerRunLive[] = []
      for (const s of runs.listActive()) {
        const ptyId = ptyIdOf(s.runId)
        if (ptyId === null) continue
        out.push({ runId: s.runId, ptyId, configName: s.configName, startedAt: s.startedAt, by: notes.get(s.runId)?.by ?? '' })
      }
      return out
    },
    closing: () => {
      leaving = true
    }
  }
}
