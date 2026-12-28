// A server project's runs on the app's side (server runs design §5.5, §5.8): one waiting `consoles-watch` per server
// project the Run tab shows, answering at once on a change on the server and else after 25 s; a failure or a dropped
// link forgets where it was and waits 10 s or for the link; nothing is asked while nobody can see the window. The rows
// read as the local Run tab reads runs, and the ▶ this computer pressed is followed until its run starts or it fails.
import type { RunConfig, RunStatus, SaveConfigsResult } from '../../../core/types'
import { pickRunSelection, pickRunToShow } from '../../../core/run/selection'
import { WATCH_BACKOFF_MS, WATCH_ROUND_MS } from './serverWatch'
import { SERVER_RUNS_LIVE_MAX } from '../../../core/remote/serverRuns'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { mediaFactsOf, type OutputFile, type RunOutputs } from '../../../core/remote/outputs'

/** A run as `consoles-watch` answers it (host/runs/serverRuns.ts). */
export interface ServerRunRow {
  runId: string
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
  byOther: boolean
  launchId: string
  /** The videos and images the run made, once it has ended and its folder was searched (remote render and outputs
   *  design §7.4); none from a Host before that, or for a run that made none. */
  outputs?: RunOutputs
}

export interface ServerLaunch {
  launchId: string
  focusRunId?: string
  failed?: { configName: string; reason: string }
}

export interface ServerRunsAnswer {
  cursor: number
  /** The Host's service, new each time it starts; none from a Host before it named one. */
  service?: string
  /** The server's clock as it answered. */
  now?: number
  /** The project's stored configuration revision (null for a damaged file) and whether the server's app holds them. */
  configs?: { revision: string | null; appAttached: boolean }
  /** The project's test results count (server runs design §5.10): the Tests tab reads them again when it moves. None
   *  from a Host that keeps no results. */
  testsSeq?: number
  runs: ServerRunRow[]
  launches: ServerLaunch[]
}

export interface ServerRunsLoop {
  stop(): void
  /** This computer just changed something (a start, a stop): a wait for the link or after a failure ends now. */
  now(): void
}

export function createServerRunsLoop(o: {
  /** `consoles-watch`, waiting up to 25 s past `cursor`; null when it failed. */
  watch(cursor: number | undefined): Promise<ServerRunsAnswer | null>
  linkUp(): boolean
  /** True while nobody can see the window: nothing is asked. */
  paused(): boolean
  onAnswer(a: ServerRunsAnswer): void
  sleep(ms: number): Promise<void>
}): ServerRunsLoop {
  let stopped = false
  let cursor: number | undefined
  let wake: (() => void) | null = null
  const nap = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      let over = false
      const finish = (): void => {
        if (over) return
        over = true
        if (wake === finish) wake = null
        resolve()
      }
      wake = finish
      void o.sleep(ms).then(finish)
    })
  const run = async (): Promise<void> => {
    while (!stopped) {
      if (!o.linkUp() || o.paused()) {
        // What changed meanwhile comes whole when the link is back
        cursor = undefined
        await nap(WATCH_ROUND_MS)
        continue
      }
      const a = await o.watch(cursor)
      if (stopped) break
      if (a === null) {
        cursor = undefined
        await nap(WATCH_BACKOFF_MS)
        continue
      }
      cursor = a.cursor
      o.onAnswer(a)
    }
  }
  void run()
  return {
    stop: () => {
      stopped = true
      wake?.()
    },
    now: () => {
      cursor = undefined
      wake?.()
    }
  }
}

/** A row as the local Run tab's components read a run, in the server project. `lead` is how far the server's clock runs
 *  ahead of this computer's: the times move onto this computer's clock, so a running time is not the clocks' gap. */
export function runStatusOf(row: ServerRunRow, root: { path: string; projectName: string }, lead = 0): RunStatus {
  return {
    runId: row.runId,
    projectPath: root.path,
    projectName: root.projectName,
    configId: row.configId,
    configName: row.configName,
    command: row.command,
    seq: row.seq,
    status: row.status,
    ...(row.exitCode !== undefined ? { exitCode: row.exitCode } : {}),
    startedAt: row.startedAt - lead,
    ...(row.exitedAt !== undefined ? { exitedAt: row.exitedAt - lead } : {}),
    ...(row.stopped ? { stopped: true as const } : {})
  }
}

/** The runs an earlier service showed, once a new one answers: they ended with the Host, which takes its runs along.
 *  Kept on screen, each ended, until dismissed, rather than vanishing as if dismissed elsewhere. */
export function endedWithHost(prev: ServerRunsAnswer | null, next: ServerRunsAnswer): ServerRunRow[] {
  if (prev?.service === undefined || next.service === undefined || prev.service === next.service) return []
  return prev.runs.map((r) => (r.status === 'exited' ? r : { ...r, status: 'exited' as const, exitedAt: next.now ?? r.startedAt }))
}

/** A file of a run's outputs as this app reads it, or null: the row comes from another computer's Astera, of whatever
 *  version, and a file in a shape this app does not know is left out rather than drawn wrong. */
function outputFileOf(f: unknown): OutputFile | null {
  if (typeof f !== 'object' || f === null) return null
  const o = f as Record<string, unknown>
  if (typeof o.rel !== 'string' || o.rel === '' || (o.kind !== 'video' && o.kind !== 'image')) return null
  if (typeof o.size !== 'number' || !Number.isFinite(o.size) || o.size < 0) return null
  // Each fact by its kind, and no `facts` at all when none is left: the row then shows the file's size alone
  const facts = mediaFactsOf(o.facts)
  return { rel: o.rel, kind: o.kind, size: o.size, mtimeMs: typeof o.mtimeMs === 'number' ? o.mtimeMs : 0, ...(Object.keys(facts).length > 0 ? { facts } : {}) }
}

/** The strip under a run's console (remote render and outputs design §7.4): its outputs, and whether they may be
 *  unfinished. None unless the run has ended and made something. `incomplete` for a run that did not end with 0, one
 *  that was stopped, and one whose end nobody saw (its Host went away). */
export function outputsOfRun(row: ServerRunRow | undefined): { outputs: RunOutputs; incomplete: boolean } | null {
  if (row === undefined || row.status !== 'exited') return null
  const o = row.outputs as unknown
  if (typeof o !== 'object' || o === null) return null
  const { total, cut, files } = o as Record<string, unknown>
  if (typeof total !== 'number' || !Array.isArray(files)) return null
  const known = files.map(outputFileOf).filter((f): f is OutputFile => f !== null)
  const count = Math.max(total, known.length)
  if (count <= 0) return null
  return { outputs: { total: count, cut: cut === true, files: known }, incomplete: row.exitCode !== 0 || row.stopped === true }
}

/** What a watch, or a read, says of a project's configurations: a computer reads the list again when it moves. */
export const configsKeyOf = (c: { revision: string | null; appAttached: boolean }): string => JSON.stringify([c.revision, c.appAttached])

/** What the computer that pressed ▶ does with a newer answer: the run to select and the failure to toast, once each.
 *  `done` once the launch has an outcome, or the server no longer keeps it (it restarted, or twenty newer came). */
export function followLaunch(
  held: { launchId: string; focused?: string; failed?: true },
  a: ServerRunsAnswer
): { select?: string; failed?: { configName: string; reason: string }; done: boolean } {
  const l = a.launches.find((x) => x.launchId === held.launchId)
  if (!l) return { done: true }
  return {
    ...(l.focusRunId !== undefined && held.focused !== l.focusRunId ? { select: l.focusRunId } : {}),
    ...(l.failed && !held.failed ? { failed: { ...l.failed } } : {}),
    done: l.focusRunId !== undefined || l.failed !== undefined
  }
}

/** What saving a server project's configurations came to (`run-configs-set`): saved, refused because another computer
 *  saved first, refused items named, or refused whole (the code, or OFFLINE when the server did not answer). */
export type ServerConfigsSave = 'ok' | 'changed' | { errors: Extract<SaveConfigsResult, { ok: false }>['errors'] } | { refused: string }

/** The configuration editor's Apply outcome for a server save: a refusal whole names no item (App says it in a toast),
 *  and `changed` is its own outcome, the editor's offer to read the list again. */
export function serverApplyResult(r: ServerConfigsSave, saved: RunConfig[]): SaveConfigsResult & { changed?: true } {
  if (r === 'ok') return { ok: true, configs: saved }
  if (r === 'changed') return { ok: false, errors: [], changed: true }
  if ('errors' in r) return { ok: false, errors: r.errors }
  return { ok: false, errors: [] }
}

/** The toolbar's configuration for a server project, as the local toolbar picks its own (core/run/selection.ts): the one
 *  picked if it is still there, else the running one, else the first. The running one is remembered as a list read
 *  remembers what it picks locally; the first, picked for want of any, is not, as the runs arrive after the
 *  configurations and a run found a moment later still takes the toolbar (real check, server runs). */
export function serverRunPick(configs: RunConfig[], remembered: string | undefined, liveConfigId: string | undefined): { id: string | null; remember: boolean } {
  const id = pickRunSelection(configs, remembered, liveConfigId)
  return { id, remember: id !== null && id !== remembered && id === liveConfigId }
}

/** The run whose console a server project's Run tab shows: the one picked or started once it is listed, else the one it
 *  showed last while that is listed (a run that ends stays on screen, as locally, and so does the last one while a run
 *  just started is not listed yet), else the first live one or the first (real check, server runs). */
export function serverRunShown(runs: ReadonlyArray<{ runId: string; status: string }>, selected: string | null, lastShown: string | null): string | null {
  if (selected !== null && runs.some((r) => r.runId === selected)) return selected
  if (lastShown !== null && runs.some((r) => r.runId === lastShown)) return lastShown
  return pickRunToShow(runs)
}

/** What a refusal of the server's (a code it answered, or OFFLINE) says in this app's words, or null when its own detail
 *  is the reason (an incomplete configuration, said by the Host in this computer's language; a start that failed). */
export function serverRefusal(code: string | undefined, t: (key: MessageKey, params?: MessageParams) => string): string | null {
  switch (code) {
    case 'OFFLINE':
      return t('serverRun.offline')
    case 'RUNTIME_BUSY':
      return t('serverRun.busy', { max: SERVER_RUNS_LIVE_MAX })
    case 'RUNTIME_PERMISSION_DENIED':
      return t('serverRun.readOnly')
    case 'CONFIG_NOT_FOUND':
      return t('serverRun.configGone')
    case 'ROOT_NOT_FOUND':
    case 'AMBIGUOUS_ROOT':
      return t('serverRun.projectGone')
    case 'CWD_REFUSED':
      return t('serverRun.cwdRefused')
    case 'REPAIR_NEEDED':
      return t('serverRun.config.repairNeeded')
    case 'TOO_LARGE':
      return t('serverRun.config.tooLarge')
    case 'APP_ATTACHED':
      return t('serverRun.config.appAttached')
    case 'KIND_UNSUPPORTED':
      return t('serverRun.config.dockerReadOnly')
    default:
      return null
  }
}
