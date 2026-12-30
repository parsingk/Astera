// The one composition of the Host's driving (S4+S5 plan N11): the checks (checks.ts), the driver
// (driving.ts), and the hooks `createHostOrch` and `startHostServer` take from them. `index.ts` builds
// the Host through this, and so does the integration rig (driving.integration.test.ts), so the rig
// tests the wiring the Host really runs rather than a copy of it.
//
// **Late-bound on purpose.** `orch` and `server` do not exist yet when index.ts calls this — each is
// built with the hooks this answers — so every argument that names them is a function, read at the
// call, the way index.ts already passes `() => server.broadcast(m)`.
//
// **Disposed when retire starts** (index.ts's `leave`): the tick stops, no commit, load or app coming
// or going starts a pass, no load drains, and a pass already under way stops at its next `mayStart`
// (the loop asks before each slot, R15) — in the same turn, not once the server has closed.
//
// **A leaving Host starts no validation, review or repair, and records none as failed** (the ruling on
// Task 13). `drive.owns()` turns false at dispose, so the six S5 names switch together (F58) and the
// three starts are logged and dropped; a run the Host kills on its way out is not read as a result
// (checks' `retiring`). The Task is left `validating` or `reviewing`, and the successor restarts it in a
// convergence Job (its resume sweep) or gates it otherwise (its load: the restart Gate, or blocked for
// review).
//
// Imports only core modules, node builtins and the Host's own modules: this bundles into the Host.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { DispatchGate, Driver } from '../core/host/driver'
import { HOST_YIELD_DISPATCH, type HostMessage } from '../core/host/protocol'
import { createHostChecks, type HostChecks } from './checks'
import { createRemoteWorks } from '../core/orchestration/exec/remoteWork'
import { startCommit } from '../core/orchestration/exec/startCommit'
import { createPlacementFiles } from './placements/store'
import type { RemoteLinks } from './remoteLinks'
import type { LaunchGate } from '../core/agents/launchGate'
import type { DispatchLoopContext } from '../core/orchestration/exec/dispatchLoop'
import { createHostDriving, type HostDriving } from './driving'
import { createHostRecovery, type HostRecovery } from './recovery'
import { createLostGateGuard } from './lostGateGuard'
import type { HostJournal } from './hostJournal'
import type { SessionState } from '../core/hooks/sessionState'
import type { HostOrch } from './orch'
import type { AcpSessionManager } from './acpSessions'
import type { PtyRegistry } from './registry'
import type { ProcRegistry } from './procRegistry'
import type { HostSpawner } from './spawner'
import type { HostWorktrees } from './worktrees'
import type { HostAdmission } from './admission'
import type { OrchServerDeps } from '../core/orchestration/command'
import type { LoginPathCache } from '../core/sessions/loginPath'

export interface HostDrivingWiring {
  checks: HostChecks
  driving: HostDriving
  /** Spread into createHostOrch's deps. */
  orchHooks: {
    drive: { owns(): boolean; checks: HostChecks }
    onCommit(): void
    mayDrain(): Promise<boolean>
    onLoaded(): void
    driverStatus(): { driver: Driver; appAttached: boolean }
    validationStop(runId: string): boolean
    dispatchTask(taskId: string): Promise<{ status: number; body: unknown }>
    /** The driver of the Tasks other computers work. Absent without links to them. */
    startRemoteWork?: NonNullable<OrchServerDeps['startRemoteWork']>
    /** The Runtime's gate, for the three commands that start a Job's work agent (remote short resources design
     *  §5.2). */
    gateFigures: NonNullable<OrchServerDeps['gateFigures']>
    /** What the Runtime is short of right now, for the record of a work agent that just ended (design §5.7). */
    shortNote: NonNullable<OrchServerDeps['shortNote']>
    /** The armed schedules' next fire times, for `jobs-view` (remote runtime design Phase 6). */
    nextFireOf(runId: string): number | null
    /** The Host's own recovery (remote runtime design §2.6): `onDispatchLost` while it owns recovery. */
    recovery: HostRecovery
  }
  /** Spread into startHostServer's deps. */
  serverHooks: { onAppsChanged(): void }
  /** A newly greeted app is told the current driver (limits L3). index.ts calls it from the server's
   *  `onAppGreeted`, beside the rolling's. Never throws. */
  appGreeted(send: (m: HostMessage) => void): void
  dispose(): void
}

/** Whether a folder is no longer on disk. Only "it is not there" counts: any other failure (no permission, a disk that
 *  does not answer) is "still there", so a worktree is never taken for removed on a guess. */
export async function folderGone(p: string): Promise<boolean> {
  try {
    await fs.stat(p)
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'ENOENT'
  }
}

/** Late-bound on purpose: orch and server do not exist yet when index.ts calls this, so every argument
 *  that names them is a function, the way index.ts already passes `() => server.broadcast(m)`. */
export function composeHostDriving(a: {
  profileDir: string
  /** The Host's launch gate, handed to the checks for external reviews and attempts. */
  launch: LaunchGate
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  registry: PtyRegistry
  /** The chat sessions' line processes, read by the loop's `sessionAlive` (spec E5). Absent in test rigs. */
  procs?: ProcRegistry
  spawner: HostSpawner
  /** The agent terminal manager's `turnOf`, read at the call (the manager is built after this wiring). */
  agentTurn?: (id: string) => { alive: boolean; state: SessionState; prompt: 'permission' | 'question' | null } | null
  /** Whether a session asks a person something now: no nudge is typed into it then. */
  asks?: DispatchLoopContext['asks']
  /** The ACP session manager, read at the call: a chat coordinator's liveness and turn. */
  acp?: () => Pick<AcpSessionManager, 'record' | 'turnOf'> | null
  /** A chat coordinator's news door, read at the call (host/chatNewsPort.ts). */
  chat?: DispatchLoopContext['chat']
  worktrees: HostWorktrees
  orch(): HostOrch
  server(): { hasApp(): boolean; appsKeep(duty: string): boolean; broadcast(m: HostMessage, to?: (yields: ReadonlySet<string>) => boolean): void; lastAppPid?(): number | null }
  log(m: string): void
  now(): string
  nowMs(): number
  /** The Host's Job Journal (remote runtime design §2.6): the recovery reads and writes through it, and recovers
   *  only while it is written. Absent (test rigs): the journal is off, and the lost-worker Gate stands. */
  journal?: Pick<HostJournal, 'reconcilerJournal' | 'writes'>
  /** The Runtime's gate for a Job's work agent (remote short resources design §5.2), read at the call: host/index.ts
   *  builds it after this wiring, from the sampler and the Remote settings. Null or absent: nothing is held back. */
  admission?(): HostAdmission | null
  /** Whether other computers may connect to this Host now (design §5.8): a worktree that will not be removed is then
   *  given up for good and listed. Read at each pass. */
  reapGivesUp?(): boolean
  /** This Host's links to the paired computers (several-remotes design §11), closed with this wiring. Absent (most test
   *  rigs): a Task for another computer waits. */
  remotes?: RemoteLinks
  /** Test seams, passed through to createHostDriving. */
  every?(ms: number, fn: () => void): () => void
  after?(ms: number, fn: () => void): () => void
  readGate?(settingsPath: string): Promise<DispatchGate>
  /** Test seam: how soon a computer that does not answer is asked again (exec/remoteWork.ts REMOTE_RETRY_MS). */
  remoteRetryMs?: number
  /** Test seam, passed through to createHostChecks: the tree kill of a foreign validation run. */
  killRunner?: (cmd: { file: string; args: string[] }) => void
  /** The server user's login shell PATH (server runs design §5.12), passed through to createHostChecks. */
  loginPath?: Pick<LoginPathCache, 'current'>
}): HostDrivingWiring {
  const specsDir = path.join(a.profileDir, 'orch', 'specs')
  /** A log line never throws (constraint 14). */
  const log = (m: string): void => {
    try {
      a.log(m)
    } catch {
      /* nowhere to say it */
    }
  }

  /** Set when retire starts. From then on nothing here starts a pass or a drain, and a pass already
   *  under way stops at its next `mayStart` (the spawner's view below answers retiring). */
  let disposed = false

  const checks = createHostChecks({
    profileDir: a.profileDir,
    launch: a.launch,
    platform: a.platform,
    env: a.env,
    registry: a.registry,
    broadcast: (m) => a.server().broadcast(m),
    deps: () => a.orch().internalDeps(),
    // B5: a Task's own worktree (`--worktree new`) is in the Host's registry, not in any Run.
    registeredWorktrees: () => a.worktrees.paths(),
    specsDir,
    log,
    now: () => a.now(),
    retiring: () => disposed,
    // A repair's worker and a reviewer wait at the Runtime's gate for the disk and the memory (remote short resources
    // design §5.2, 5)
    ...(a.admission ? { admission: () => a.admission?.() ?? null } : {}),
    lifecycleCiBegin: (args) => a.orch().handle('lifecycle-ci-begin', args),
    handle: (cmd, args) => a.orch().handle(cmd, args),
    // Task K: a check starts without what the Credentials list hides (Q5), and a sandboxed Task's inside its workers'
    // sandbox, as the spawner's session manager builds them
    ...(a.spawner.checkEnv ? { checkEnv: a.spawner.checkEnv } : {}),
    ...(a.spawner.checkLaunch ? { checkLaunch: a.spawner.checkLaunch } : {}),
    ...(a.spawner.accountName ? { accountName: a.spawner.accountName } : {}),
    ...(a.killRunner ? { killRunner: a.killRunner } : {}),
    ...(a.loginPath ? { loginPath: a.loginPath } : {})
  })

  /** The driving's own `mayStart`, asked through the driving once it exists: drives, not leaving, loaded. */
  let mayStart = (): boolean => false
  /** One guard for both lost-worker Gates (lostGateGuard.ts). */
  const guard = createLostGateGuard()
  const recovery = createHostRecovery({
    guard,
    // A lost worker's restart waits at the Runtime's gate, and its Task is noted there (remote short resources
    // design §5.2, §5.3)
    ...(a.admission ? { admission: () => a.admission?.() ?? null } : {}),
    journal: a.journal ?? {
      writes: () => false,
      reconcilerJournal: {
        eventsFor: () => {
          throw new Error('this Host has no journal')
        },
        firstCheckpointFor: () => null,
        append: () => 0,
        startRecoveryAction: () => {
          throw new Error('this Host has no journal')
        },
        finishRecoveryAction: () => {}
      }
    },
    server: { hasApp: () => a.server().hasApp(), appsKeep: (duty) => a.server().appsKeep(duty) },
    mayStart: () => mayStart(),
    orch: {
      internalDeps: () => a.orch().internalDeps(),
      handle: (cmd, args) => a.orch().handle(cmd, args),
      state: () => a.orch().state()
    },
    checks,
    profileDir: a.profileDir,
    log,
    now: () => a.now()
  })

  const links = a.remotes
  const works = links
    ? createRemoteWorks({
        getState: () => a.orch().state(),
        setState: (next) => a.orch().internalDeps().setState(next),
        now: () => a.now(),
        log,
        lang: () => checks.langNow(),
        handle: (cmd, args) => a.orch().handle(cmd, args),
        call: (runtimeId, cmd, args, o) => links.call(runtimeId, cmd, args, o),
        versionOf: (runtimeId) => links.versionOf(runtimeId),
        seenAt: (runtimeId) => links.seenAt(runtimeId),
        // Not `placements`, where the work of other computers on this one is kept: one computer may be both
        files: createPlacementFiles(path.join(a.profileDir, 'placed-out')),
        mayWork: () => mayStart(),
        ...(a.remoteRetryMs !== undefined ? { retryMs: a.remoteRetryMs } : {}),
        fits: async (bytes) => {
          const f = (await a.admission?.()?.figures()) ?? null
          return !f?.disk || f.disk.free - bytes >= f.limits.freeDiskGb * 1024 ** 3
        },
        onAnswer: () => {
          if (!disposed) driving.kick('a remote answers')
        }
      })
    : null

  const driving = createHostDriving({
    profileDir: a.profileDir,
    ...(a.agentTurn ? { agentTurn: a.agentTurn } : {}),
    ...(a.asks ? { asks: a.asks } : {}),
    ...(a.acp ? { acp: a.acp } : {}),
    ...(a.chat ? { chat: a.chat } : {}),
    recovery,
    guard,
    // C5: every member is read at the call.
    orch: {
      handle: (cmd, args) => a.orch().handle(cmd, args),
      internalDeps: () => a.orch().internalDeps(),
      loaded: () => a.orch().loaded(),
      drainOnce: () => a.orch().drainOnce(),
      state: () => a.orch().state()
    },
    server: {
      hasApp: () => a.server().hasApp(),
      appsKeep: (duty) => a.server().appsKeep(duty),
      // Leftovers Task 1: the app-left rule's fallback when app.pid names no live app.
      lastAppPid: () => a.server().lastAppPid?.() ?? null
    },
    // The driver's `mayStart` asks `isRetiring` on entry, before each slot and after a handover's
    // drain: answering true from dispose on stops a pass that is already running, in the same turn,
    // even before the spawner itself is told to retire.
    spawner: {
      sessionBusy: (id) => a.spawner.sessionBusy(id),
      typeInto: (id, text) => a.spawner.typeInto(id, text),
      inFlight: () => a.spawner.inFlight(),
      isRetiring: () => disposed || a.spawner.isRetiring()
    },
    worktrees: a.worktrees,
    checks,
    admission: async () => (await a.admission?.()?.ask()) ?? { ok: true, room: Infinity },
    // On a Host other computers connect to, a worktree that will not go is given up for good; a folder a person
    // removed by hand is found by one stat (design §5.8)
    ...(a.reapGivesUp ? { reapGivesUp: () => a.reapGivesUp?.() === true, gone: folderGone } : {}),
    // What it holds back, for the report this computer's own app reads (design §5.9)
    ...(a.admission ? { holdNow: async () => (await a.admission?.()?.now()) ?? { hold: null, held: {}, n: 0 } } : {}),
    ...(links && works
      ? {
          remotes: {
            answers: (runtimeId) => works.answers(runtimeId),
            nameOf: (runtimeId) => links.nameOf(runtimeId),
            startCommit: (root, ends) => startCommit({ root, ends }, { log }),
            resume: () => works.resume()
          }
        }
      : {}),
    startRepair: (x) => checks.startRepair(x),
    registry: a.registry,
    procs: a.procs,
    specsDir,
    log,
    nowMs: () => a.nowMs(),
    ...(a.every ? { every: a.every } : {}),
    ...(a.after ? { after: a.after } : {}),
    ...(a.readGate ? { readGate: a.readGate } : {}),
    // Limits L3: every change of the driver or its gate goes to the apps that yield dispatch, the
    // ones whose Jobs wait on this Host. An app that keeps dispatch drives itself and has nothing to
    // wait for, and a CLI reads no push. A throw here is the driving's to log (constraint 14).
    onReport: (r) => a.server().broadcast({ t: 'driver', ...r }, (yields) => yields.has(HOST_YIELD_DISPATCH))
  })

  mayStart = () => !disposed && !a.spawner.isRetiring() && driving.drives() && a.orch().loaded()

  return {
    checks,
    driving,
    orchHooks: {
      recovery,
      nextFireOf: (runId) => driving.nextFireOf(runId),
      // False from dispose on (review of Task 13, I1): `driving.drives()` keeps the last driver, and a
      // leaving Host must start none of the three.
      drive: { owns: () => !disposed && driving.drives(), checks },
      onCommit: () => {
        if (!disposed) driving.kick('a commit')
      },
      mayDrain: async () => !disposed && (await driving.driver()) === 'host',
      onLoaded: () => {
        if (!disposed) driving.onLoaded()
      },
      driverStatus: () => driving.status(),
      // Marks the run stopped, then kills it (checks.stopValidation).
      validationStop: (id) => checks.stopValidation(id),
      // `tasks dispatch`: a leaving Host places nothing (the loop's own mayStart says so too).
      dispatchTask: (taskId) =>
        disposed
          ? Promise.resolve({ status: 409, body: { error: 'the Host is leaving and places nothing; try again once a Host is up' } })
          : driving.dispatchOne(taskId),
      ...(works ? { startRemoteWork: (x) => works.start(x) } : {}),
      gateFigures: async () => (await a.admission?.()?.figures()) ?? null,
      shortNote: async () => (await a.admission?.()?.shortNote()) ?? null
    },
    serverHooks: {
      // Isolated here as well as in the server's own `tellAppsChanged` (constraint 14): this runs inside
      // a hello or a socket close, and a throw must cost neither.
      onAppsChanged: () => {
        if (disposed) return
        try {
          driving.appsChanged()
        } catch (err) {
          log(`the driver could not take an app attaching or leaving: ${String(err)}`)
        }
      }
    },
    appGreeted: (send) => {
      try {
        send({ t: 'driver', ...driving.report() })
      } catch (err) {
        log(`the driver could not be told to an app: ${String(err)}`)
      }
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      works?.dispose()
      links?.close()
      driving.dispose()
      checks.dispose()
    }
  }
}
