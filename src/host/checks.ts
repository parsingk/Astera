// The Host's own checks (S4+S5 design §5.1): with no Astera window open, the Host runs a Task's
// validation in its own pty registry, starts the reviewer and the repair that follow it, and answers the
// language and the accounts the moved bodies ask for. Nothing is wired yet — index.ts builds this in
// Task 13.
//
// **The same bodies the app runs, not a second copy.** createTaskValidation (validation.ts),
// createReviewStarter (review.ts), performRepair/repairOnce/repairTargetFor (repair.ts) and
// createResumeSweep are what the app's bootOrch builds; what this file adds is only what the app supplies
// from its own state there:
//   - the runs: a RunManager over the Host's registry (hostPtyFactory, plus `pty-opened`), started from
//     the Host's env minus HOST_ONLY_ENV (D4, R11), so a validation never inherits ELECTRON_RUN_AS_NODE;
//   - the path guard: a Job's cwd, a Run's worktree, or a registered worktree (hostPathGuard, R10);
//   - the saved configurations: run-configs.json, read-only;
//   - the accounts: accounts.json, read each call, and the one login rule (isLoggedIn, C8);
//   - the language: app-settings.json, read by lang(), kept for the synchronous langNow() (R13, B3);
//   - the journal: none — firstCheckpointHead is null and an ordinary Task's suspicious files fall back to its
//     own filesModified (R12); a lifecycle Task's are measured from its Run's base with git (GitHub lifecycle G3c1).
//
// **Imports nothing from electron, src/main or src/renderer**: this runs on a plain node.exe in the
// packaged app.
import { execFile } from 'node:child_process'
import path from 'node:path'
import type { HostMessage } from '../core/host/protocol'
import { hostWorkerBaseEnv } from '../core/host/spawn'
import { withLoginPath, type LoginPathCache } from '../core/sessions/loginPath'
import { PTY_LOST_SIGHT_EXIT_CODE } from '../core/sessions/pty'
import { isLang, t, type Lang } from '../core/i18n'
import { pickInitialLang } from '../core/i18n/locale'
import type { OrchServerDeps } from '../core/orchestration/command'
import { closeOrphanedExternalReviews as closeOrphans, type OrchState, type RepairTarget } from '../core/orchestration/state'
import type { CheckResult } from '../core/orchestration/types'
import { knowledgeIn } from '../core/orchestration/exec/coordinator'
import { performRepair, repairOnce, repairTargetFor, type RepairDeps } from '../core/orchestration/exec/repair'
import { createResumeSweep } from '../core/orchestration/exec/resumeSweep'
import { createReviewStarter } from '../core/orchestration/exec/review'
import { planRecheck, type RecheckWhy } from '../core/orchestration/recheck'
import { isFolder } from '../core/files/isFolder'
import { externalReviewIo } from '../core/orchestration/exec/externalReviewIo'
import { nodeProcFactory } from '../core/sessions/nodeProcFactory'
import { readReviewerSettings } from '../core/settings/externalReviewersFile'
import type { LaunchGate } from '../core/agents/launchGate'
import { createTaskValidation } from '../core/orchestration/exec/validation'
import { unavailable } from '../core/orchestration/pluginChecks'
import type { TaskValidator } from '../core/orchestration/exec/validator'
import { readAccountEntries } from '../core/accounts/accountsFile'
import { createExternalWorks } from '../core/orchestration/exec/externalWork'
import { readAgentPermissionMode } from '../core/settings/agentPermissionMode'
import { isLoggedIn } from '../core/accounts/loginCheck'
import { makeDescriptors } from '../core/providers/descriptor'
import { hostPathGuard } from '../core/run/hostPathGuard'
import { readStoredRunConfigs } from '../core/run/runConfigsFile'
import { RunManager } from '../core/run/runManager'
import { treeKillCommand } from '../core/run/kill'
import { isSamePath } from '../core/files/tree'
import { changedNames } from '../core/git/changedNames'
import { readRangeDiff, trackedTreeState } from '../core/git/changes'
import { readRangeFiles } from '../core/git/range'
import { folderHead, folderState } from './folderCommit'
import { git as runGit } from '../core/worktrees/git'
import { readFileRetrying } from '../core/renameRetry'
import { settingsObjectOf } from '../core/settings/settingsObject'
import type { Account } from '../core/types'
import type { PtyRegistry } from './registry'
import { hostPtyFactory } from './spawner'
import type { HostAdmission } from './admission'
import type { Hold } from '../core/remote/limits'
import { holdFigure } from '../core/remote/holdText'

export interface HostChecks {
  startValidation(a: { taskId: string; cwd: string }): void
  startReview(a: { taskId: string }): void
  startRepair(a: { dispatchId: string }): void
  /** Phase 5 A1: runs the external agent on a Dispatch `external-work-start` opened (exec/externalWork.ts). */
  startExternalWork(a: { dispatchId: string }): void
  repairTargetFor(taskId: string): RepairTarget | null
  repairOnce(a: { taskId: string; from?: OrchState }): Promise<{ ok: true } | { ok: false; error: string }>
  /** Marks a finished Task and starts its checks again (recheck.ts), in one turn; or refuses, with nothing committed. */
  recheck(a: { taskId: string }): Promise<{ ok: true } | { ok: false; error: string; why?: RecheckWhy }>
  /** Reads app-settings.json now, and refreshes langNow's value (R13). */
  lang(): Promise<Lang>
  /** The value lang() last read, synchronously, for the moved bodies that take a sync lang (B3).
   *  Before the first read it is pickInitialLang(the OS locale). */
  langNow(): Lang
  /** accounts.json, read each call (B3): the loop and the review start take these. */
  accounts(): Promise<Account[]>
  loginStatus(accountId: string): Promise<boolean>
  /** validation-stop: true when the run was a validation run this Host started. **Marks it stopped,
   *  then kills it** (Task 10): the app's run.stop does the two as separate steps, and the Host has
   *  no other door that stops a run, so both happen here, in that order, and the exit the kill causes
   *  is read as "not proven" rather than as a failed check. */
  stopValidation(runId: string): boolean
  /** Kills every live validation run in this Host's registry that this Host's own RunManager did not
   *  start (the app's, left behind when the app went), and waits for each to exit, up to
   *  `FOREIGN_KILL_WAIT_MS`. Resolves with how many it killed. Their exits record nothing. Called by
   *  the driver before the sweep it runs when an app leaves (Task 14 round 2). */
  stopForeignValidations(o?: { startedBefore?: number }): Promise<number>
  /** Whether one of this Host's checks holds this Task now (final review I1): a validation of it queued
   *  or running in this Host's validator, a review start of it in flight, or a foreign validation run
   *  still alive in the registry in a folder this Task works in (a gone app's check that would not
   *  die; its run does not say which Task it checks, so it holds every Task in its folder, and every
   *  Task when it does not say its folder). The driver opens a Task's restart Gate only when this is
   *  false. */
  checking(taskId: string): boolean
  /** Asks the Runtime's gate again about every repair and review it held back (remote short resources design §5.2):
   *  each starts if the disk and the memory now have room, and is held again if not. The driver calls it before each
   *  pass of its loop. Does nothing when nothing is held. Never rejects. */
  retryHeld(): Promise<void>
  resumeSweep(why: string): void
  /** The gone app's external reviews, closed (endedUnproven; design 3.6): every open Dispatch with `externalReviewer` that
   *  is not one of this Host's own in-flight reviews, and, with `startedBefore`, that began before it. Reads the state and
   *  commits with no await between. Called by the driver beside stopForeignValidations, before its resume sweep. */
  closeOrphanedExternalReviews(o?: { startedBefore?: number }): Promise<void>
  /** The Dispatches this Host runs an external agent on now, reviews and work alike: not orphans, and what keeps a plugin
   *  whose agent works one from being taken away (provider plugin SDK §8). */
  externalInFlight(): ReadonlySet<string>
  /** Kills this Host's external reviews and records nothing: their Dispatches stay open for the next driver. Synchronous. */
  dispose(): void
  /** A lifecycle round handed over at github:ci, settled with CI's result (GitHub lifecycle G3b1): the watch's settle. */
  settleHandedOff(a: { taskId: string; result: CheckResult; since?: string; ciClass?: string }): Promise<void>
}

/** How long stopForeignValidations waits for a killed run to exit. taskkill is asynchronous, and a
 *  tree that will not die must not hold the sweep forever: after this the sweep runs anyway. */
export const FOREIGN_KILL_WAIT_MS = 5000

export interface HostChecksDeps {
  profileDir: string
  /** The Host's launch gate: an external review or attempt of a registered agent starts only through it. */
  launch: LaunchGate
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  registry: PtyRegistry
  broadcast(m: HostMessage): void
  /** The Host's deps for its own door (R9): getState, setState, startWorker routed as a command's are. */
  deps(): OrchServerDeps
  /** The paths the Host's worktrees.json lists (Task 12's `HostWorktrees.paths()`, wired in Task 13; B5). */
  registeredWorktrees(): string[]
  specsDir: string
  log(m: string): void
  now(): string
  /** Test seam; defaults to reading accounts.json. */
  readAccounts?: () => Promise<Account[]>
  /** Test seam: RunManager's tree kill (taskkill on win32). Defaults to running it. */
  killRunner?: (cmd: { file: string; args: string[] }) => void
  /** The Runtime's gate for a Job's work agent (remote short resources design §5.2), read at the call. A repair's
   *  worker and a reviewer wait at it for the disk and the memory only (never for the limit: they finish a Task that
   *  is already counted), and the Task of a held one is noted there for the reports. Null or absent: nothing is held. */
  admission?(): Pick<HostAdmission, 'ask' | 'note' | 'clear'> | null
  /** True once this Host has started to leave (the wiring's dispose). From then on a run pty's exit is
   *  the Host's own `killAll`, not the check's result, so it is handed to the validator as lost sight:
   *  nothing is recorded, and the Task stays `validating` for the successor (review of Task 13, I2). */
  retiring?: () => boolean
  /** Test seam: FOREIGN_KILL_WAIT_MS. */
  foreignKillWaitMs?: number
  /** `lifecycle-ci-begin` through the Host's own door (GitHub lifecycle §4): a round reaching `github:ci` hands its
   *  results so far to it. */
  lifecycleCiBegin?(a: { taskId: string; done: CheckResult[] }): Promise<{ status: number; body: unknown }>
  /** The Host's own command door (`orch.handle`): an external review settles through it, with or without an app. Absent:
   *  no external review is run and every review is automatic. */
  handle?(cmd: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }>
  /** The environment a check in `cwd` starts from (Task K, the person's Q5): `base` without what the Credentials list
   *  hides there, and the names it took (fix round 2); the spawner's session manager (SessionManager.checkEnv). Absent:
   *  `base` as is. */
  checkEnv?(base: NodeJS.ProcessEnv, cwd: string): { env: NodeJS.ProcessEnv; hidden: string[] }
  /** A sandboxed Task's check inside its workers' sandbox, as the attempt's account (Task K); the spawner's session manager
   *  (SessionManager.checkLaunch). Rejects with a sandbox refusal. Absent: such a check is not run (E5). */
  checkLaunch?(a: { accountId: string; cwd: string; command: string }): Promise<{ file: string; args: string[] | string; env: Record<string, string>; runner?: true }>
  /** A registered account's display name, null for one not registered (fix round 2): a check's words name it. */
  accountName?(accountId: string): Promise<string | null>
  /** The server user's login shell PATH (server runs design §5.12): a check starts from it first, so it finds the tools
   *  ▶ finds. Absent, or null: the Host's own PATH as before. */
  loginPath?: Pick<LoginPathCache, 'current'>
}

/** The OS locale as node reports it — what the app's `app.getLocale()` stands in for (R13). */
const osLang = (): Lang => pickInitialLang(Intl.DateTimeFormat().resolvedOptions().locale)

export function createHostChecks(d: HostChecksDeps): HostChecks {
  return createHostChecksForTest(d)
}

/** createHostChecks, with its test seam in the type: the validator whose onRunExit the run-pty exit
 *  handler calls (C11). **Tests only** — the wiring calls createHostChecks, whose type has no seam. */
export function createHostChecksForTest(d: HostChecksDeps): HostChecks & { _validator: TaskValidator } {
  const { registry, log } = d
  const accountsPath = path.join(d.profileDir, 'accounts.json')
  const settingsPath = path.join(d.profileDir, 'app-settings.json')
  const runConfigsPath = path.join(d.profileDir, 'run-configs.json')
  const readAccounts = d.readAccounts ?? (() => readAccountEntries(accountsPath))
  const descriptors = makeDescriptors(d.platform)

  let lastLang: Lang = osLang()
  /** R13: the app's `appSettings.getLang() ?? pickInitialLang(osLocale)`. No file, or a file with no (or
   *  an unknown) lang, is the OS locale; a file that cannot be read or parsed answers 'en' (DEGRADES'
   *  documented value) — a Gate in the wrong language is still readable, and the file is the app's to
   *  repair, not this reader's. */
  const readLang = async (): Promise<Lang> => {
    let text: string
    try {
      // Retried while the app's rename-replace holds the file (EBUSY/EPERM on win32), as the Host's
      // other reader of this file does (core/host/driver.ts, C12); ENOENT still means "no file".
      text = await readFileRetrying(settingsPath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return osLang()
      log(`app-settings.json could not be read, so the Host speaks en: ${String(err)}`)
      return 'en'
    }
    let v: unknown
    try {
      v = settingsObjectOf(text).lang
    } catch (err) {
      log(`app-settings.json is damaged, so the Host speaks en: ${String(err)}`)
      return 'en'
    }
    return isLang(v) ? v : osLang()
  }
  const lang = async (): Promise<Lang> => {
    lastLang = await readLang()
    return lastLang
  }
  const langNow = (): Lang => lastLang

  const accounts = (): Promise<Account[]> => readAccounts()
  const loginStatus = async (accountId: string): Promise<boolean> => {
    const account = (await accounts()).find((a) => a.id === accountId)
    return account ? isLoggedIn(account, descriptors) : false
  }

  /** R10: a Job's cwd, a Run's worktree, a registered worktree — read at each call. The refusal is the
   *  app's own message, in the language langNow() holds, because it becomes the Gate's reason. */
  const assertAllowedPath = (p: string): Promise<string> =>
    hostPathGuard({
      jobCwds: () => d.deps().getState().jobs.map((j) => j.cwd),
      runWorktrees: () => d.deps().getState().runs.flatMap((r) => (r.worktree ? [r.worktree] : [])),
      registeredWorktrees: () => d.registeredWorktrees(),
      refusal: t(langNow(), 'files.error.pathNotAllowed')
    })(p)

  /** A session is alive when this Host's registry holds a live pty for it. */
  const isAlive = (sessionId: string): boolean => registry.sessionPty(sessionId) !== null

  // The runs. The pty is already running when `pty-opened` goes out, so a broadcast that throws must
  // not fail the start (the spawner's onOpened, the same reason).
  const runs = new RunManager(
    hostPtyFactory({
      registry,
      onOpened: (entry) => {
        try {
          d.broadcast({ t: 'pty-opened', entry })
        } catch (err) {
          log(`pty-opened broadcast failed pty=${entry.id}: ${String(err)}`)
        }
      }
    }),
    d.platform,
    d.killRunner,
    // D4, R11: read at each start, so the run starts from the Host's env as it is then, with the login shell's PATH first
    () => withLoginPath(hostWorkerBaseEnv(d.env), d.loginPath?.current() ?? null)
  )

  /** The repair Dispatches being started right now (review of Task 12, m1). `performRepair` re-reads the
   *  Dispatch only before its `startWorker`, so two starts that overlap — the validator's, and the
   *  driver's handover belt — would both spawn: two agents in one worktree, and the second patch orphans
   *  the first session. A second start of the same Dispatch while one is in flight is skipped. */
  const repairing = new Set<string>()

  /** Whether the Runtime is short of disk or memory now (remote short resources design §5.2, 5), or the Task is another
   *  computer's, which went away. The limit is not asked: a repair and a reviewer finish a Task that is already counted. A
   *  gate that cannot be asked holds nothing. */
  const shortage = async (taskId: string | undefined): Promise<Hold | null> => {
    const gate = d.admission?.() ?? null
    if (!gate) return null
    try {
      const answer = await gate.ask({ shortageOnly: true, ...(taskId !== undefined ? { taskId } : {}) })
      return answer.ok ? null : answer.hold
    } catch (err) {
      log(`the Runtime's gate could not be asked, so it holds nothing back: ${String(err)}`)
      return null
    }
  }
  /** The repairs held at the gate: Dispatch id to its Task. The Dispatch stays open and unstarted meanwhile. */
  const heldRepairs = new Map<string, string>()
  /** The reviews held at the gate, by Task. Nothing is opened for one, so `checking` answers for it. */
  const heldReviews = new Set<string>()
  /** What was already said to wait, and for which reason: a hold that lasts is one line in the log and not one a
   *  tick, and one whose reason changes (the disk, then the memory) says the reason it is held for now. */
  const saidWaiting = new Map<string, Hold['why']>()
  const noteHeld = (key: string, taskId: string, hold: Hold): void => {
    try {
      d.admission?.()?.note(taskId, 'check')
    } catch (err) {
      log(`the Runtime's gate could not be told task=${taskId} waits: ${String(err)}`)
    }
    if (saidWaiting.get(key) === hold.why) return
    saidWaiting.set(key, hold.why)
    log(`${key} waits for the Runtime (${hold.why}: ${holdFigure(hold)}) — nothing failed, it starts by itself`)
  }
  const unnote = (taskId: string): void => {
    try {
      d.admission?.()?.clear(taskId)
    } catch (err) {
      log(`the Runtime's gate could not be told task=${taskId} no longer waits: ${String(err)}`)
    }
  }
  /** The repair Dispatch as `performRepair` would find it: open, a repair, not started yet. */
  const unstartedRepair = (dispatchId: string): { taskId: string } | null => {
    const x = d.deps().getState().dispatches.find((y) => y.id === dispatchId)
    return x && x.repair && !x.endedAt && !x.specPath ? { taskId: x.taskId } : null
  }

  const startRepairOnce = async (a: { dispatchId: string }): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (repairing.has(a.dispatchId)) {
      log(`repair dispatch=${a.dispatchId} is already being started — this start is skipped`)
      return { ok: true }
    }
    repairing.add(a.dispatchId)
    try {
      const hold = await shortage(d.deps().getState().dispatches.find((x) => x.id === a.dispatchId)?.taskId)
      if (hold) {
        // Held: the Dispatch stays open with nothing running it, and is asked about again before the driver's next
        // pass. Read after the gate answered, so one that was closed meanwhile is not held
        const live = unstartedRepair(a.dispatchId)
        if (live) {
          heldRepairs.set(a.dispatchId, live.taskId)
          noteHeld(`repair dispatch=${a.dispatchId}`, live.taskId, hold)
        }
        return { ok: true }
      }
      saidWaiting.delete(`repair dispatch=${a.dispatchId}`)
      return await performRepair(repairDeps, a)
    } finally {
      repairing.delete(a.dispatchId)
    }
  }
  const repairDeps: RepairDeps = {
    getState: () => d.deps().getState(),
    setState: (n) => d.deps().setState(n),
    startWorker: (a) => d.deps().startWorker(a),
    // An external agent's repair is run by this Host's external work driver below, when it has one (universal agents
    // Task 17). Read at the repair, since the driver is made after these deps: with none, the repair is put to a person
    // (performRepair), never left open with nothing running it
    get startExternalWork() {
      return externalWorks ? (a: { dispatchId: string }) => externalWorks.start(a) : undefined
    },
    isAlive,
    knowledge: (cwd) => knowledgeIn(cwd, log),
    lang: langNow,
    log,
    now: d.now
  }
  const reviewStarter = createReviewStarter({
    getState: () => d.deps().getState(),
    setState: (n) => d.deps().setState(n),
    now: d.now,
    lang: langNow,
    log,
    accounts,
    loginStatus,
    assertAllowedPath,
    startWorker: (w) => d.deps().startWorker(w),
    specsDir: d.specsDir,
    rangeDiff: (cwd, base, head, o) => readRangeDiff(cwd, base, head, o),
    // Whether the folder moved past the head a review judges, and the paths that range changes (universal agents Task 13)
    headOf: (cwd) => folderHead(cwd),
    rangeFiles: (cwd, base, head) => readRangeFiles(cwd, base, head),
    // The agent is this process's own child, never one of the registry's (design 3.5): nodeProcFactory, which the runner's
    // "pid 0 means not found" reading depends on.
    ...(d.handle
      ? {
          external: {
            settings: () => readReviewerSettings(settingsPath),
            handle: d.handle,
            spawn: nodeProcFactory,
            launch: d.launch,
            // What the checks in that folder start from: the Host's environment without what the Credentials list hides there
            env: (cwd: string) => (d.checkEnv ? d.checkEnv(hostWorkerBaseEnv(d.env), cwd).env : hostWorkerBaseEnv(d.env)),
            platform: process.platform,
            clientVersion: 'host',
            ...externalReviewIo(log),
            treeState: trackedTreeState,
            // The Host's model profiles (model profiles design 3.7), the port sessions start on, read at each review start
            get modelProfiles() {
              return d.deps().modelProfiles
            }
          }
        }
      : {})
  })
  // Phase 5 A1: an external agent working a Task runs as this process's own child too, beside the external reviews, with
  // the same door, environment and transcripts; its permission requests follow the app-wide permission mode, read each time
  const externalWorks = d.handle
    ? createExternalWorks({
        getState: () => d.deps().getState(),
        setState: (n) => d.deps().setState(n),
        now: d.now,
        lang: langNow,
        log,
        specsDir: d.specsDir,
        external: {
          settings: () => readReviewerSettings(settingsPath),
          handle: d.handle,
          spawn: nodeProcFactory,
          launch: d.launch,
          env: (cwd: string) => (d.checkEnv ? d.checkEnv(hostWorkerBaseEnv(d.env), cwd).env : hostWorkerBaseEnv(d.env)),
          platform: process.platform,
          clientVersion: 'host',
          ...externalReviewIo(log),
          treeState: trackedTreeState,
          headOf: (cwd) => folderHead(cwd),
          permissionMode: () => readAgentPermissionMode(settingsPath),
          // The Host's model profiles (model profiles design 3.7), read at each attempt's start that names one
          get modelProfiles() {
            return d.deps().modelProfiles
          }
        }
      })
    : undefined
  /** The review starts in flight, by Task (`checking`). Both callers, the validator's `onSettled` and
   *  the driver's doors, go through this, so a Task is held from the call until the start has opened
   *  its Dispatch or its Gate. */
  const reviewStarts = new Map<string, number>()
  const reviewBody = async (a: { taskId: string }): Promise<void> => {
    reviewStarts.set(a.taskId, (reviewStarts.get(a.taskId) ?? 0) + 1)
    try {
      const hold = await shortage(a.taskId)
      if (hold) {
        // Held before anything is opened. Only a Task that still waits for a review is kept: the starter itself does
        // nothing for any other
        if (d.deps().getState().tasks.find((t) => t.id === a.taskId)?.status === 'reviewing') {
          heldReviews.add(a.taskId)
          noteHeld(`review of task=${a.taskId}`, a.taskId, hold)
        }
        return
      }
      saidWaiting.delete(`review of task=${a.taskId}`)
      await reviewStarter(a)
    } finally {
      const n = (reviewStarts.get(a.taskId) ?? 1) - 1
      if (n > 0) reviewStarts.set(a.taskId, n)
      else reviewStarts.delete(a.taskId)
    }
  }
  const validation = createTaskValidation({
    getState: () => d.deps().getState(),
    setState: (n) => d.deps().setState(n),
    now: d.now,
    lang: langNow,
    log,
    assertAllowedPath,
    storedConfigs: (p) => readStoredRunConfigs(runConfigsPath, p),
    runs: {
      start: (o) => runs.start(o),
      recentOutput: (runId) => runs.recentOutput(runId),
      stop: (runId) => runs.stop(runId)
    },
    isAlive,
    startReview: (a) => reviewBody(a),
    startRepair: (a) => startRepairOnce(a),
    // R12: the continuity journal is the app's (D8), so there is no attempt's diff base here. A lifecycle Task's base is
    // its Run's, in the state (GitHub lifecycle G3c1), and git reads the diff from it.
    firstCheckpointHead: () => null,
    diffNames: (cwd, fromHead) => changedNames((args, o) => runGit(args, o), cwd, fromHead),
    folderState,
    // The Host's plugin runtime, through its deps (plugin Phase 5 C8)
    pluginCheck: (plugin, input, opts) =>
      d.deps().completionChecks?.run(plugin, input, opts) ?? Promise.resolve({ name: plugin, ...unavailable('this Host runs no plugin checks') }),
    // GitHub CI (GitHub lifecycle §4): this Host's own command, under its own caller
    ...(d.lifecycleCiBegin ? { lifecycleCiBegin: d.lifecycleCiBegin } : {}),
    // Task K: a check starts from the Host's environment (D4, R11) without what the Credentials list hides there (Q5), and
    // a sandboxed Task's inside its workers' sandbox, as the session manager builds it
    platform: d.platform,
    ...(d.checkEnv ? { checkEnv: (cwd: string) => d.checkEnv!(hostWorkerBaseEnv(d.env), cwd) } : {}),
    ...(d.checkLaunch
      ? {
          sandboxedCheck: async (a: { accountId: string; cwd: string; command: string }) => {
            const l = await d.checkLaunch!({ accountId: a.accountId, cwd: a.cwd, command: a.command })
            return { launch: { file: l.file, args: l.args }, env: l.env, ...(l.runner ? { runner: true as const } : {}) }
          }
        }
      : {}),
    ...(d.accountName ? { accountName: d.accountName } : {})
  })

  // The Host's twin of the app's `core.run.onStatus` hook (ipc.ts): a run pty this manager started has
  // ended, so the validator settles it. **Inside try/catch (C11)**: the registry isolates its listeners
  // too, but it logs one generic line once per listener and then goes quiet; this names what failed,
  // every time. The validator ignores the exit of a run it is not waiting for.
  registry.onExit((ptyId, exitCode) => {
    const meta = registry.metaOf(ptyId)
    if (meta?.kind !== 'run' || runs.get(meta.id) === null) return
    try {
      // **A leaving Host records no check** (the ruling on Task 13): the exit of a run it is killing on
      // its way out says nothing about the build. Lost sight settles nothing and advances nothing, so the
      // Task stays `validating`; the successor then restarts it (a convergence Job's resume sweep) or
      // gates it (its load's restart Gate). Read as a result, it would be a failed check, a repair the
      // leaving Host refuses, and a blocked Task with a fix attempt spent.
      if (d.retiring?.() === true) {
        log(`validation run=${meta.id} ended while the Host is leaving — not recorded, left for the next Host`)
        validation.validator.onRunExit({ runId: meta.id, exitCode: PTY_LOST_SIGHT_EXIT_CODE })
        return
      }
      // `?? 1`, as the app's hook does: node-pty can end a pty with no code, and that is not a pass.
      validation.validator.onRunExit({ runId: meta.id, exitCode: exitCode ?? 1 })
    } catch (err) {
      log(`validation exit could not be handled run=${meta.id}: ${String(err)}`)
    }
  })

  /** Who waits for which pty to exit (stopForeignValidations). One registry listener serves them all. */
  const exitWaiters = new Map<string, () => void>()
  registry.onExit((ptyId) => {
    const done = exitWaiters.get(ptyId)
    if (!done) return
    exitWaiters.delete(ptyId)
    done()
  })
  const killRunner = d.killRunner ?? ((cmd) => execFile(cmd.file, cmd.args, { windowsHide: true }, () => {}))

  /**
   * **The app's own validation runs, after the app has gone** (Task 14 round 2). The app's RunManager
   * opens its runs through the Host's pty factory while the Host is live, so a validation the app's
   * validator started (recovery's recheck, D8) is a pty in this registry and outlives the app. Nobody
   * settles it any more: the app validator's pending entry and its timeout died with it, and this
   * Host's validator ignores the exit of a run it did not start (the onExit handler above). Left, it
   * clashes with the check the driver's sweep starts in the same folder, and a hung one runs forever
   * and keeps the Host from being replaced.
   *
   * **The marker is the run's own note**: `kind: 'run'` and `restore.validation === true`, which the
   * RunManager writes for a validation run and nothing else (runManager.ts; ▶'s decideStart and the
   * app's run.stop read the same field). "Foreign" is `runs.get(id) === null`: this Host's RunManager
   * knows every run it started, and only those. A person's ordinary run carries no `validation`, so it
   * is never touched.
   */
  const liveForeignValidations = () =>
    registry
      .list()
      .filter(
        (e) =>
          e.alive &&
          e.meta?.kind === 'run' &&
          e.meta.restore?.validation === true &&
          runs.get(e.meta.id) === null
      )
  /** `startedBefore` (ms): only the runs whose note says they started before it. The driver passes it
   *  when a new app instance attached after the one that left, so that instance's own runs are spared.
   *  A run whose note has no start time is taken for the old one's. */
  const stopForeignValidations = async (o?: { startedBefore?: number }): Promise<number> => {
    const cut = o?.startedBefore
    const foreign = liveForeignValidations().filter((e) => {
      const at = e.meta?.restore?.startedAt
      return cut === undefined || typeof at !== 'number' || at < cut
    })
    if (foreign.length === 0) return 0
    const bound = d.foreignKillWaitMs ?? FOREIGN_KILL_WAIT_MS
    await Promise.all(
      foreign.map((e) => {
        const exited = new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => {
            exitWaiters.delete(e.id)
            resolve(false)
          }, bound)
          exitWaiters.set(e.id, () => {
            clearTimeout(timer)
            resolve(true)
          })
        })
        log(`validation run=${e.meta!.id} was started by an app that has gone — killing it before this Host checks the Task`)
        try {
          const cmd = treeKillCommand(d.platform, e.pid)
          if (cmd) killRunner(cmd)
          else registry.kill(e.id)
        } catch (err) {
          log(`validation run=${e.meta!.id} could not be killed: ${String(err)}`)
        }
        // Already gone between the list and the kill: nothing to wait for.
        if (registry.exitCodeOf(e.id) !== null) exitWaiters.get(e.id)?.()
        return exited.then((ok) => {
          if (!ok) log(`validation run=${e.meta!.id} did not exit within ${bound} ms of its kill — the sweep goes on`)
        })
      })
    )
    return foreign.length
  }

  /**
   * **Whether a foreign validation run is alive in a folder this Task works in** (S4+S5 tidy; the
   * cautious rule of final review I1, narrowed). A run is in the folder its validator started it for
   * (`restore.projectPath`, the Dispatch cwd `startValidation` was given), and a Task works in its
   * Dispatches' cwds. **Cautious where it cannot tell**: a foreign run with no `projectPath`, or a Task
   * with no Dispatch, holds the Task whatever the folder.
   */
  const foreignRunIn = (taskId: string): boolean => {
    const foreign = liveForeignValidations()
    if (foreign.length === 0) return false
    const folders = d
      .deps()
      .getState()
      .dispatches.filter((x) => x.taskId === taskId && x.cwd !== '')
      .map((x) => x.cwd)
    if (folders.length === 0) return true
    return foreign.some((e) => {
      const at = e.meta?.restore?.projectPath
      return typeof at !== 'string' || at === '' || folders.some((f) => isSamePath(f, at))
    })
  }

  const startReview = (a: { taskId: string }): void => {
    void reviewBody(a).catch((e) => log(`startReview failed task=${a.taskId}: ${String(e)}`))
  }
  const sweep = createResumeSweep({
    getState: () => d.deps().getState(),
    startValidation: (a) => validation.startValidation(a),
    startReview,
    now: d.now,
    log
  })

  const externalInFlight = (): ReadonlySet<string> => new Set([...reviewStarter.externalInFlight(), ...(externalWorks?.inFlight() ?? [])])
  return {
    externalInFlight,
    _validator: validation.validator,
    startValidation: (a) => validation.startValidation(a),
    settleHandedOff: (a) => validation.settleHandedOff(a),
    startReview,
    startRepair: (a) => {
      void startRepairOnce(a).catch((e) => log(`repair failed dispatch=${a.dispatchId}: ${String(e)}`))
    },
    startExternalWork: (a) => {
      if (!externalWorks) return void log(`external work dispatch=${a.dispatchId} not started: this Host has no command door to report through`)
      externalWorks.start(a)
    },
    repairTargetFor: (taskId) => repairTargetFor(d.deps().getState(), taskId, isAlive),
    repairOnce: (a) => repairOnce(repairDeps, a),
    recheck: async ({ taskId }) => {
      // The next Host would only drop it (store.ts load): said here, while the person looks
      if (d.retiring?.() === true) return { ok: false, error: 'this Host is being replaced; ask again in a moment' }
      const at = d.now()
      const plan = planRecheck(d.deps().getState(), taskId, at, { folderExists: isFolder })
      if (!plan.ok) return { ok: false, error: plan.error, why: plan.why }
      const saved = d.deps().setState(plan.next)
      validation.startRecheck({ taskId, cwd: plan.cwd, at })
      await saved
      return { ok: true }
    },
    lang,
    langNow,
    accounts,
    loginStatus,
    stopValidation: (runId) => {
      if (runs.get(runId)?.validation !== true) return false
      validation.validator.markStopped(runId)
      // After the mark, so the exit this kill causes finds it (run.stop's order in the app).
      runs.stop(runId)
      return true
    },
    stopForeignValidations,
    // A review held at the Runtime's gate has opened nothing, and its Task is not stalled: it starts by itself
    checking: (taskId) =>
      validation.validator.holds(taskId) || reviewStarts.has(taskId) || heldReviews.has(taskId) || foreignRunIn(taskId),
    retryHeld: async () => {
      if (heldRepairs.size === 0 && heldReviews.size === 0) return
      // Each is taken out as its own retry begins, in the same turn as that retry's first step: a review start marks
      // itself in flight before it awaits, so `checking` never reads false between the two
      for (const [dispatchId, taskId] of [...heldRepairs]) {
        heldRepairs.delete(dispatchId)
        if (!unstartedRepair(dispatchId)) {
          unnote(taskId)
          saidWaiting.delete(`repair dispatch=${dispatchId}`)
          continue
        }
        // The note stays until it is known that it starts: taken off while the gate is asked, the work held for a change
        // of version read as work under way (remote update design §5.2)
        await startRepairOnce({ dispatchId }).catch((e) => log(`repair failed dispatch=${dispatchId}: ${String(e)}`))
        if (heldRepairs.has(dispatchId)) continue
        unnote(taskId)
        saidWaiting.delete(`repair dispatch=${dispatchId}`)
      }
      for (const taskId of [...heldReviews]) {
        if (!heldReviews.delete(taskId)) continue
        await reviewBody({ taskId }).catch((e) => log(`startReview failed task=${taskId}: ${String(e)}`))
        if (heldReviews.has(taskId)) continue
        unnote(taskId)
        saidWaiting.delete(`review of task=${taskId}`)
      }
    },
    resumeSweep: (why) => sweep.run(why),
    closeOrphanedExternalReviews: async (o) => {
      const deps = d.deps()
      // The read and the commit are one step: nothing awaited between them
      // What this Host runs now, reviews and external agents' work alike, is not an orphan
      const owned = externalInFlight()
      const r = closeOrphans(deps.getState(), { owned, lang: langNow(), ...(o?.startedBefore !== undefined ? { startedBefore: o.startedBefore } : {}) }, d.now())
      if (r.closed.length === 0) return
      await deps.setState(r.state)
      log(`closed the external reviews nobody owns now: ${r.closed.join(', ')}`)
    },
    dispose: () => {
      reviewStarter.disposeExternal()
      externalWorks?.dispose()
    }
  }
}
