import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { PtyFactory, PtyLike } from '../sessions/pty'
import { treeKillCommand } from './kill'
import { shellSpawn } from './shell'
import { withJavaHomeOnPath } from './jdk'
import { placeNewRun } from './instances'
import type { RunConfig, RunStatus } from './config'
import { firstLoopbackUrl } from './consoleLinks'

const OUTPUT_LIMIT = 200_000 // Cap on the recent-output buffer kept for reconnects, per run
/** How much of a run's tail is searched for its address. A dev server prints it in the first
 *  screenful; this is generous enough for a noisy build to precede it and small enough to scan on
 *  every write. */
const URL_SCAN_TAIL = 4096

interface LiveRun {
  status: RunStatus
  pty: PtyLike
  buffer: string
  /** Characters of output the run has written in all, past what the buffer still holds (second pass R2-7) */
  written: number
  /** Where the PTY was started — what a relative path in the output is relative to (run.resolveLink) */
  cwd: string
  /** Settles when pty.onExit fires — what restart() waits on before starting the replacement */
  exited: Promise<void>
  /** The restart in flight for this run, if any. A second ▶ during the stopping window joins it
   *  rather than starting a second replacement (decideStart counts a stopping run as live). */
  restarting?: Promise<RunStatus>
  /** Set by stop(). An exit code cannot answer "did the user stop this?": treeKillCommand returns
   *  null off win32, so stop() falls back to pty.kill() (a signal), and node-pty reports a signalled
   *  child's exit code as 0 on posix — indistinguishable from a real success. This flag is the fact
   *  the manager records instead of inferring it from a code that cannot carry it. */
  killed?: true
}

export type KillRunner = (cmd: { file: string; args: string[] }) => void

export interface StartOpts {
  projectPath: string
  projectName: string
  config: RunConfig
  /** The assembled command. Assembly is the caller's job (ipc.ts) — this class does not know kinds */
  command: string
  cols?: number
  rows?: number
  /** Marks an orchestration Task's validation run. Carried on the status as-is to the renderer;
   *  RunManager makes no decision from it (see RunStatus.validation) */
  validation?: boolean
  /** The environment this run starts from in place of the manager's base: a validation's, without what the Credentials
   *  list hides (Task K, Q5), or the sandboxed environment of a sandboxed Task's check. The config's own env and fields
   *  still go over it. */
  env?: NodeJS.ProcessEnv
  /** What is started in place of `command` through the shell: a sandboxed Task's check, as the program that puts it in
   *  its workers' sandbox (Task K). `command` stays what the run shows and its note keeps. */
  launch?: { file: string; args: string[] | string }
  /** More keys for the pty's note, beside the run's own: a server run's project id, starting pairing and launch. */
  note?: Record<string, string>
}

/** Project run management. Keyed by runId, so a project holds any number of runs — the same shape
 *  TerminalManager has for terminals. Unrelated to claude sessions. */
export class RunManager {
  private runs = new Map<string, LiveRun>()
  onData?: (e: { runId: string; data: string; end: number }) => void
  onStatus?: (e: RunStatus) => void

  constructor(
    private ptyFactory: PtyFactory,
    private platform: NodeJS.Platform = process.platform,
    private killRunner: KillRunner = (cmd) => execFile(cmd.file, cmd.args, { windowsHide: true }, () => {}),
    /** What a run's environment starts from before the config's own env is laid over it. The app's
     *  process env by default; the Host passes its own minus HOST_ONLY_ENV (D4, R11). Read at each
     *  start, not captured at construction — start() below calls it fresh. */
    private baseEnv: () => NodeJS.ProcessEnv = () => process.env,
    /** The pty kind its runs are noted with: the app's and the Host checks' are `run`; the server's runs for its paired
     *  computers are `server-run` (server runs design §5.2), which no local app takes or adopts. */
    private ptyKind: 'run' | 'server-run' = 'run',
    /** How a stopped run's processes are ended where there is no tree-kill command (off win32): everything the pty's
     *  process started, by its pid. Without one a stop hangs up the pty's process alone, which leaves what the command
     *  moved to a process group of its own. A Runtime's server runs are given one (host/runs/endRun.ts). */
    private endTree?: (pid: number) => Promise<void>
  ) {}

  /** Starts a run. Its seat in the project's list comes from placeNewRun: the earliest finished run of
   *  the same configuration is dropped and its seat reused, so a rerun does not grow the list. `seq` is
   *  passed only by restart(), which is reusing the seat of the run it just stopped. Never throws for
   *  "already running" — several runs of one project, even of one configuration, are the point. */
  start(opts: StartOpts & { seq?: number }): RunStatus {
    let seq = opts.seq
    if (seq === undefined) {
      const placed = placeNewRun(this.listByProject(opts.projectPath), opts.config.id)
      if (placed.replaces) this.dismiss(placed.replaces)
      seq = placed.seq
    }
    const cwd = opts.config.cwd || opts.projectPath
    // The assembled command needs shell interpretation. Which shell, and the win32 string/posix array
    // asymmetry that keeps quoted values intact, are decided (and explained) in shellSpawn
    const spawn = opts.launch ?? shellSpawn(opts.command, this.platform)
    // javaHome and springProfiles are model fields but have to reach the process as environment variables.
    // Only Gradle/Maven configs carry them, so RunConfig (a union) needs a cast to read them here — this cast
    // is the point, not a narrowing to remove later, since RunManager otherwise stays kind-agnostic.
    // Empty values are not added — that would overwrite an inherited env value with an empty string.
    const c = opts.config as { javaHome?: string; springProfiles?: string }
    const fromFields: Record<string, string> = {}
    if (c.javaHome) fromFields.JAVA_HOME = c.javaHome
    if (c.springProfiles) fromFields.SPRING_PROFILES_ACTIVE = c.springProfiles
    // The config env overrides the base environment, and fromFields overrides both — per-config
    // overrides such as JAVA_HOME have to win.
    const merged = { ...(opts.env ?? this.baseEnv()), ...opts.config.env, ...fromFields }
    // When the config specified JAVA_HOME (via the field or, for shell configs migrated from v1, via env),
    // its bin is prepended to PATH so the chosen JDK also applies when the command invokes java directly.
    // This happens **only when the config specified it**: reacting to a JAVA_HOME the app merely inherited
    // would mean reordering the user's shell PATH on their behalf.
    const env = withJavaHomeOnPath(merged, fromFields.JAVA_HOME ?? opts.config.env?.JAVA_HOME, this.platform)
    // Generated here rather than inline on status below, so the pty factory's meta can carry the same
    // id and startedAt — startedAt is a spawn-time moment nothing else writes down: the Host's PtyEntry
    // has no timestamp, so without it here a run rebuilt after a restart would read as having just
    // started (formatRunDuration), and several runs of one config rebuilt around the same restart
    // moment would tie-break arbitrarily instead of by real age (latestOf, read by decideStart and
    // toolbarState).
    const runId = randomUUID()
    const startedAt = Date.now()
    const pty = this.ptyFactory(spawn.file, spawn.args, {
      cwd,
      cols: opts.cols ?? 120,
      rows: opts.rows ?? 30,
      env,
      meta: {
        kind: this.ptyKind,
        id: runId,
        restore: {
          ...opts.note,
          projectPath: opts.projectPath,
          projectName: opts.projectName,
          configId: opts.config.id,
          configName: opts.config.name,
          command: opts.command,
          // Where the process actually started — a spawn-time value like startedAt, and for the same
          // reason: the configuration on disk may be edited between the start and the restart, so its
          // cwd cannot be read again to answer for a process that is already running. cwdOf is what a
          // relative path in this run's output resolves against.
          cwd,
          seq,
          startedAt,
          // Carried beside status.validation (see its own comment): without this, a validation run
          // rebuilt from the Host's list after a restart would be indistinguishable from an ordinary
          // one — decideStart's `r.validation !== true` filter (core/run/instances.ts) would let a
          // same-config ▶ target it for restart instead of leaving it to the orchestrator, and run.stop
          // would not route through TaskValidator.markStopped.
          ...(opts.validation ? { validation: true as const } : {})
        }
      }
    })
    const status: RunStatus = {
      runId,
      projectPath: opts.projectPath,
      projectName: opts.projectName,
      configId: opts.config.id,
      configName: opts.config.name,
      command: opts.command,
      seq,
      status: 'running',
      startedAt,
      // Only ever present when on — a non-validation run's status has no such key
      ...(opts.validation ? { validation: true as const } : {})
    }
    return this.track(status, pty, cwd)
  }

  /** The bookkeeping half of a start: the live record, the exit promise, the opening status event and
   *  the two callbacks. `start` calls it for a pty it just created; `adopt` calls it for one the Host
   *  was already running. Shared so the two can never drift apart.
   *
   *  `cwd` is a parameter rather than a field of the status because it is not one — it is where the
   *  process was started, which a relative path in the output resolves against (run.resolveLink). */
  private track(status: RunStatus, pty: PtyLike, cwd: string): RunStatus {
    let settle!: () => void
    const exited = new Promise<void>((resolve) => {
      settle = resolve
    })
    const live: LiveRun = { status, pty, buffer: '', written: 0, cwd, exited }
    this.runs.set(status.runId, live)
    this.onStatus?.({ ...status }) // Report the start as a status event too, so the list and the badge refresh
    pty.onData((data) => {
      // Cut once it is twice the cap, not on every chunk (second pass M2-6); readers take the last OUTPUT_LIMIT.
      live.buffer += data
      if (live.buffer.length > 2 * OUTPUT_LIMIT) live.buffer = live.buffer.slice(-OUTPUT_LIMIT)
      live.written += data.length
      this.onData?.({ runId: status.runId, data, end: live.written })
      // The first loopback address the run prints is what its tab offers to preview. Read from the
      // buffer's tail rather than this chunk, because a dev server's banner is written in pieces and a
      // URL can be split across two writes; and only until one is found, so a server that logs every
      // request does not re-scan its own output for the rest of its life.
      if (!live.status.detectedUrl) {
        const found = firstLoopbackUrl(live.buffer.slice(-URL_SCAN_TAIL))
        if (found) {
          live.status.detectedUrl = found
          this.onStatus?.({ ...live.status })
        }
      }
    })
    pty.onExit(({ exitCode }) => {
      live.status.status = 'exited'
      live.status.exitCode = exitCode
      live.status.exitedAt = Date.now()
      if (live.killed) live.status.stopped = true
      this.onStatus?.({ ...live.status })
      settle()
    })
    return { ...status }
  }

  /** Takes over a pty the Host is already running, rebuilding this run's record from the note the app
   *  left with it (slice 2 design §7). Returns null for a note this build cannot read — a run invented
   *  from a half-understood record would be worse than one the app admits it lost.
   *
   *  Deliberately does none of start's other work: the process exists, so there is no command to
   *  assemble, no env to merge and no seat to claim — `seq` comes back from the note, which is the seat
   *  this run already held. `startedAt` and `cwd` come from the note for the same reason (see start's
   *  comments on them), and the validation tag survives because decideStart's filter reads it.
   *
   *  **Keeps the run's own id** — `PtyMeta.id`, which the Host hands back beside the note. Every IPC
   *  handler and event names a run by its runId, so an id of this method's own invention would be a run
   *  nothing already holding the old one could address.
   *
   *  **The caller must hand over a pty it believes is still live.** This method cannot tell: an attach
   *  handle for a process that already ended looks exactly like one for a running process and will never
   *  deliver an exit, so a dead pty adopted here becomes a row stuck at 'running' — the stop button
   *  reaches nothing, decideStart treats the configuration as live and refuses to start a replacement,
   *  and whenExited never settles. The Host's entry carries an `alive` flag; filtering on it is the
   *  caller's job. */
  adopt(a: { kind: string; id: string; pty: PtyLike; restore: Record<string, unknown> }): RunStatus | null {
    // Checked before any field, because the kinds' readable shapes overlap: a note of another kind can
    // satisfy the fields below and would come back rebuilt as the wrong thing.
    if (a.kind !== this.ptyKind) return null
    const r = a.restore
    const str = (k: string): string | undefined => (typeof r[k] === 'string' ? (r[k] as string) : undefined)
    const projectPath = str('projectPath')
    const projectName = str('projectName')
    const configId = str('configId')
    const configName = str('configName')
    const command = str('command')
    if (!projectPath || !projectName || !configId || !configName || !command) return null
    const status: RunStatus = {
      runId: a.id,
      projectPath,
      projectName,
      configId,
      configName,
      command,
      // Finite, not merely a number: a NaN seq sorts the run out of its own list, and a NaN startedAt
      // prints as an unreadable age. Both crossed a process boundary to get here.
      seq: Number.isFinite(r.seq) ? (r.seq as number) : 0,
      status: 'running',
      startedAt: Number.isFinite(r.startedAt) ? (r.startedAt as number) : Date.now(),
      ...(r.validation === true ? { validation: true as const } : {})
    }
    // A note from a build that recorded no cwd falls back to the project path — which is what start
    // itself uses whenever the configuration overrides none.
    return this.track(status, a.pty, str('cwd') ?? projectPath)
  }

  /** ▶ on a configuration that is already live: stop that run, wait for its process tree to actually
   *  exit, then start `opts` in the seat it held. The wait is the point — the kill is dispatched
   *  asynchronously (taskkill on win32) and starting on top of a dying process races it. `opts` is the
   *  freshly assembled configuration and command, not the stopped run's: the user may have edited the
   *  arguments while it ran. There is no timeout; a tree that will not die leaves the row 'stopping'
   *  rather than the app losing track of a live process. If the replacement fails to spawn, the stopped
   *  run's record stays in its seat and the rejection reaches the caller. */
  restart(runId: string, opts: StartOpts): Promise<RunStatus> {
    const live = this.runs.get(runId)
    if (!live) return Promise.reject(new Error(`NO_RUN: ${runId}`))
    if (live.restarting) return live.restarting
    const attempt = (async () => {
      if (live.status.status !== 'exited') {
        this.stop(runId)
        await live.exited
      }
      // Start before dropping the old record: if the spawn throws (node-pty on a cwd that no longer
      // exists) the seat stays occupied by the finished run, so main and the renderer's list still agree
      // and the next ▶ takes the seat over instead of appending. Nothing observes the one-tick overlap —
      // start's onStatus goes out over IPC and the renderer's upsertRun evicts by seat.
      const next = this.start({ ...opts, seq: live.status.seq })
      this.runs.delete(runId)
      return next
    })()
    live.restarting = attempt
    // A failed attempt frees the slot so the next ▶ can try again; a settled success is dropped from
    // the map anyway (the old record is deleted above), so only the failure needs this.
    attempt.catch(() => {
      if (live.restarting === attempt) live.restarting = undefined
    })
    return attempt
  }

  /** The list's ✕. Removes a finished run — so get/recentOutput go empty and a run.list re-read after
   *  the renderer dropped the row does not resurrect it (finished runs are kept on purpose, see
   *  write/resize below; this is the one path a user ends that keeping through). A live run is left
   *  alone: letting go of its pty would leave stop() nothing to reach the child processes with. */
  dismiss(runId: string): void {
    const live = this.runs.get(runId)
    if (!live || live.status.status !== 'exited') return
    this.runs.delete(runId)
  }

  /** Marks the run stopping and dispatches the kill. The exit itself arrives through pty.onExit —
   *  'stopping' is what the renderer shows in between, and what restart() waits through. */
  stop(runId: string): void {
    const live = this.runs.get(runId)
    if (!live || live.status.status !== 'running') return
    live.status.status = 'stopping'
    live.killed = true
    this.onStatus?.({ ...live.status })
    const cmd = treeKillCommand(this.platform, live.pty.pid)
    if (cmd) this.killRunner(cmd)
    else if (this.endTree) {
      // The tree first, while the pty's process is there to list from: once it is gone its children have another
      // parent and nothing leads to them. The pty is hung up after, whether the tree could be ended or not, unless the
      // run has ended meanwhile (its pty is dead then, and its pid may be another process's)
      const hangUp = (): void => {
        if (live.status.status === 'stopping') live.pty.kill()
      }
      let ending: Promise<void>
      try {
        ending = this.endTree(live.pty.pid)
      } catch (err) {
        ending = Promise.reject(err)
      }
      void ending.then(hangUp, hangUp)
    } else live.pty.kill()
  }

  // write/resize reach the pty **only while running**. Finished runs stay in the map so get/recentOutput
  // can answer a reconnecting panel with the last exitCode and the recent output — so both of these
  // arriving for a finished run is a normal flow (opening the run panel sends a resize). node-pty throws
  // when called on a dead pty, and behind an IPC handler nothing catches that: main dies. 'stopping' is
  // refused too — nothing should be typed into a run being killed.
  // **This check alone is not enough.** status flips on pty.onExit, node-pty is dead before that, and a
  // resize in that window passes here and then throws — withExitedPtyGuard covers that side. stop had
  // this check from the start; write and resize were the two that lacked it, and a resize the panel sent
  // after a validation had finished was what used to kill main.
  write(runId: string, data: string): void {
    const live = this.runs.get(runId)
    if (live?.status.status !== 'running') return
    live.pty.write(data)
  }

  resize(runId: string, cols: number, rows: number): void {
    const live = this.runs.get(runId)
    if (live?.status.status !== 'running') return
    live.pty.resize(cols, rows)
  }

  get(runId: string): RunStatus | null {
    const live = this.runs.get(runId)
    return live ? { ...live.status } : null
  }

  /** One project's runs, finished ones included, in seat order — the run list's source */
  listByProject(projectPath: string): RunStatus[] {
    return [...this.runs.values()]
      .filter((r) => r.status.projectPath === projectPath)
      .sort((a, b) => a.status.seq - b.status.seq)
      .map((r) => ({ ...r.status }))
  }

  /** Every run that is still alive, across projects — the global badge. A stopping run is alive. */
  listActive(): RunStatus[] {
    return [...this.runs.values()].filter((r) => r.status.status !== 'exited').map((r) => ({ ...r.status }))
  }

  /** The recent output and the run's whole output length at its end: a console joins it with live chunks by their
   *  `end` and writes nothing twice (second pass R2-7). */
  replay(runId: string): { text: string; end: number } {
    const live = this.runs.get(runId)
    return { text: live?.buffer.slice(-OUTPUT_LIMIT) ?? '', end: live?.written ?? 0 }
  }

  recentOutput(runId: string): string {
    return this.runs.get(runId)?.buffer.slice(-OUTPUT_LIMIT) ?? ''
  }

  /** Settles when the run finishes, with its exit code. `null` for a runId this manager does not
   *  hold, so a caller gating a chain on it sees a failure rather than a promise that never settles.
   *  An already-finished run settles immediately — `exited` is already resolved, and finished runs are
   *  kept in the map on purpose.
   *
   *  A chain stops for two distinct reasons, and each goes through its own mechanism: a task that
   *  fails stops it through its non-zero exit code; a task the user stops stops it through `killed`,
   *  resolved here as `null` regardless of what the process actually reported — its code cannot be
   *  trusted to say so on POSIX (see `killed`'s comment on `LiveRun`).
   *
   *  A run stuck in 'stopping' — a process tree that will not die — never settles this, the same way
   *  restart() waits on it without a timeout. That is deliberate: the app must not lose track of a
   *  live process. */
  whenExited(runId: string): Promise<number | null> {
    const live = this.runs.get(runId)
    if (!live) return Promise.resolve(null)
    return live.exited.then(() => (live.killed ? null : (live.status.exitCode ?? null)))
  }

  /** The directory the run's process started in, for resolving a relative path in its output.
   *  Kept for finished runs like the output is; null for a run this manager does not hold. */
  cwdOf(runId: string): string | null {
    return this.runs.get(runId)?.cwd ?? null
  }

  /** App shutdown (will-quit). Stops every run whose pty is this process's own child, and leaves the
   *  ones the Host owns running — a dev server started under a Host survives a quit exactly as an
   *  agent session does.
   *
   *  **Not "all", and the difference matters most here.** `stop` is a tree kill on win32, which is
   *  strictly stronger than closing a pty master: it ends the build's own children. Skip it for a run
   *  the app owns and `npm run dev`'s grandchildren outlive the app with nothing left to reap them —
   *  which is what a single Host-or-not answer for every pty at once used to do to a run started in
   *  the window before the Host answered. */
  stopAppOwned(): void {
    for (const [runId, live] of this.runs) if (!live.pty.outlivesApp) this.stop(runId)
  }

  /** The runs whose pty is this process's own child, not the Host's — same split as
   *  SessionManager.runningAppOwned, for the same reason: HOST_ACT_PATH_IN_USE (protocol.ts) asks what
   *  this app runs itself, and a Host-backed run is already visible to the Host that asked. `cwd`, not
   *  `projectPath`: a run configured with a working directory outside its project is in use where it
   *  actually runs, matching how the Host itself counts a pty (isPathInUse, src/host/worktrees.ts).
   *
   *  **Excludes an exited run** (fix round 2, N1): `this.runs` keeps a finished run until its row is
   *  dismissed, so without this a merged worktree would read as still in use at every later reap until
   *  someone closed that row. `listActive()` excludes exited the same way; `stopping` stays counted in
   *  both, because a process tree still being torn down still holds the folder. */
  runningAppOwned(): Array<{ cwd: string; configName: string }> {
    return [...this.runs.values()]
      .filter((r) => !r.pty.outlivesApp && r.status.status !== 'exited')
      .map((r) => ({ cwd: r.cwd, configName: r.status.configName }))
  }
}
