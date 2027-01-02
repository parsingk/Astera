// §9.3's two-process rig (S4+S5 design §9.3; plan R7, N11, B1, B5): the Host drives Jobs with no app.
//
// **The Host side is the one index.ts builds, through `composeHostDriving`** (N11), over a real
// `createHostOrch` on a temp profile (the real handleCommand, the real store, the real pending-report
// drain), a real `PtyRegistry` over a fake pty spawn (the checks' validation runs open there, and the
// test ends them), and a real `createHostWorktrees` over a temp profile and a temp git repo (so the loop's
// Run fork and a Task's own fork are real git worktrees whose paths the registry really lists — B5).
//
// **The other side is the app, as the F54 rig has it** (`commitHook.test.ts`): not a process, but what
// that process says. A legacy app is `state-get` and a `state-put` quoting the version it last saw; its
// attaching is the fake server's `app`/`keeps` flipped, followed by the server's `onAppsChanged` hook.
//
// The fakes are only what starts a process: the spawner's worker start (which records the call and
// registers a live session pty in the real registry, so `sessionAlive` and repair's same-session target
// see it), and the pty spawn itself. Nothing here launches an agent, a shell or a validation command.
//
// **Portable:** every path comes from `tempDir`/`path.join`, git runs through the S3 fixtures, and every
// wait is a bounded `vi.waitFor` or a quiescence check — no fixed sleep decides an assertion.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { removeFixture, waitPidsGone } from '../core/testFixtures'
import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { composeHostDriving, type HostDrivingWiring } from './drivingWiring'
import { createHostAdmission } from './admission'
import { LIMIT_DEFAULTS } from '../core/remote/limits'
import { GIB } from '../core/remote/overview'
import { createHostOrch, type HostOrch } from './orch'
import { PtyRegistry, type RegistryPty } from './registry'
import { ProcRegistry } from './procRegistry'
import { createHostWorktrees } from './worktrees'
import type { HostLocal, HostSpawner } from './spawner'
import { makeRepo, gitSync, tempDir } from '../core/worktrees/testRepo'
import { bringWork } from '../core/orchestration/exec/startCommit'
import { createRunGitRecorder } from './runGitRecorder'
import { readDispatchGate } from '../core/host/driver'
import { HOST_YIELD_DISPATCH, type HostMessage } from '../core/host/protocol'
import { HostRetiring } from '../core/host/hostRetiring'
import { refusedBeforeActing, type OrchCaller } from '../core/host/orchProtocol'
import { openDispatch, openReviewDispatch, type OrchState } from '../core/orchestration/state'
import { outcomeOf } from '../core/orchestration/view'
import type { Provider } from '../core/types'
import { workingNow } from './update/working'

const NOW = '2026-09-25T00:00:00.000Z'
/** Every wait is bounded: long enough for real git on a loaded Windows runner, short enough to fail. */
const WAIT = { timeout: 20_000, interval: 20 }
const until = <T>(fn: () => T | Promise<T>): Promise<T> => vi.waitFor(fn, WAIT)

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

interface RigOpts {
  tasks: number
  /** Each Task after the first depends on the one before it. */
  chained?: boolean
  /** What each Task depends on, by its place in the plan: `[[], [], [0, 1]]` is a third built on the first two. */
  dependsOn?: number[][]
  concurrency?: number
  /** The Job names a coordinator, `ses_coord`, whose session is open in the registry once it is started. */
  coordinator?: boolean
  /** The run configurations every Task validates with. */
  validate?: string[]
  /** package.json's `test` script, committed in the repo (never run: the pty spawn is fake). */
  testScript?: string
  convergence?: { maxFixAttempts?: number }
  /** Every Task asks for a review by another provider. */
  review?: boolean
  /** The accounts' providers, in order; the Tasks run on the first. */
  accounts?: Provider[]
  /** B1: the checks' first loginStatus call runs `spawner.closeAndSettle(0)` before answering. */
  retireOnFirstLoginCheck?: boolean
  /** B1: the first worktree fork (the loop's Run fork, inside a slot) does the same before it forks. */
  retireOnFirstFork?: boolean
  /** app-settings.json registers the fake ACP agent (its mode and flags after the fixture's path) as the reviewer chosen. */
  externalReviewer?: { args: string[] }
  /** The Host's git range recorder is wired, as index.ts wires it: each attempt's base and head are recorded. */
  recordGit?: boolean
  /** A computer used as a remote, whose disk is short while `short` (remote short resources design §5.2). */
  gate?: { short: boolean; memoryShort?: boolean; jobWorkers?: number }
}

const fakeAgentPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'acp', '__fixtures__', 'fakeAgent.mjs')
/** The final message of an approving verdict: prose, then the fenced block. */
const APPROVED = ['Looks good.', '', '```json', '{ "outcome": "approved", "summary": "all good", "issues": [] }', '```'].join('\n')

interface Spawn {
  dispatchId: string
  taskId: string
  sessionId: string
  provider: Provider
  accountId: string
  worktree: string
  terminal?: string
  cwd: string
  specPath: string
}

type FakePty = RegistryPty & { exit(code: number): void }

async function rig(o: RigOpts) {
  const profileDir = await tempDir('astera-hostdrive-profile-')
  const home = await tempDir('astera-hostdrive-home-')
  const repo = await makeRepo('astera-hostdrive-repo-')
  cleanups.push(async () => {
    // Cleanups run last in, first out: the Host is stopped by now. Its agent, if one was started, is waited for before its folders go.
    const pid = Number(await fs.readFile(path.join(profileDir, 'agent.pid'), 'utf8').catch(() => '0'))
    await waitPidsGone([pid])
    for (const d of [profileDir, home, repo]) await removeFixture(d)
  })
  // The seed run configuration `seed:npm:test` comes from the project's package.json, and every worktree
  // is a checkout of the repo, so it is committed.
  await fs.writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'rig', scripts: { test: o.testScript ?? 'node -e "process.exit(0)"' } }))
  gitSync(repo, ['add', 'package.json'])
  gitSync(repo, ['commit', '-m', 'package.json'])

  // The profile: the migration marker (the Host may drive, F62), a worktrees root of the test's own, and
  // accounts logged in by their providers' own markers (C8's one login rule, read for real).
  // The fake agent behind a wrapper that writes its pid first, so the teardown can wait for the process to be gone
  // before the folders it ran in are removed
  const agentPidFile = path.join(profileDir, 'agent.pid')
  const agentWrapper = path.join(profileDir, 'agentWrapper.mjs')
  if (o.externalReviewer) {
    await fs.writeFile(
      agentWrapper,
      [
        "import { writeFileSync } from 'node:fs'",
        "const i = process.argv.indexOf('--pidfile')",
        'if (i >= 0) writeFileSync(process.argv[i + 1], String(process.pid))',
        `await import(${JSON.stringify(pathToFileURL(fakeAgentPath).href)})`,
        ''
      ].join('\n')
    )
  }
  await fs.writeFile(
    path.join(profileDir, 'app-settings.json'),
    JSON.stringify({
      orchAlwaysOnMigrated: true,
      // Not the system's: what a person is asked here is read below
      lang: 'es',
      ...(o.externalReviewer
        ? {
            externalReviewers: [{ id: 'ext_0123abcd', name: 'Fake', command: process.execPath, args: [agentWrapper, ...o.externalReviewer.args, '--pidfile', agentPidFile] }],
            reviewBy: 'ext_0123abcd'
          }
        : {})
    })
  )
  await fs.writeFile(path.join(profileDir, 'worktrees.json'), JSON.stringify({ root: path.join(home, 'wt'), items: [] }))
  const providers = o.accounts ?? ['claude']
  const accounts = await Promise.all(
    providers.map(async (provider, i) => {
      const id = `acc_${provider}_${i}`
      const configDir = path.join(home, 'cfg', id)
      await fs.mkdir(configDir, { recursive: true })
      await fs.writeFile(path.join(configDir, provider === 'codex' ? 'auth.json' : '.credentials.json'), '{}')
      return { id, label: id, configDir, color: '#888', createdAt: NOW, provider }
    })
  )
  await fs.writeFile(path.join(profileDir, 'accounts.json'), JSON.stringify({ accounts }))

  /** Moves the driver's clock forward (the restart Gate's confirmation, final review I1). */
  const skew = { ms: 0 }
  const logs: string[] = []
  const log = (m: string): void => {
    logs.push(m)
  }
  /** How many of the driver's awaits are under way right now — its settings reads, its commands, its
   *  git and its worker starts. `settle` waits for none, so a quiet stretch inside a slow git fork is
   *  not taken for a finished pass. */
  let busy = 0
  const track =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      busy += 1
      try {
        return await fn(...args)
      } finally {
        busy -= 1
      }
    }

  // The pty spawn: nothing runs. Each pty's pid is unique, so the registry's entries map back to it.
  const ptys = new Map<number, FakePty>()
  let nextPid = 7000
  const registry = new PtyRegistry({
    spawn: () => {
      let onExit: (e: { exitCode: number }) => void = () => {}
      const pty: FakePty = {
        pid: nextPid++,
        onData: () => {},
        onExit: (cb) => {
          onExit = cb
        },
        write() {},
        resize() {},
        kill: () => pty.exit(1),
        pause() {},
        resume() {},
        exit: (code) => onExit({ exitCode: code })
      }
      ptys.set(pty.pid, pty)
      return pty
    },
    log
  })
  const procs = new ProcRegistry({ spawn: () => ({ pid: 1, onData() {}, onExit() {}, write() {}, kill() {} }), log })

  /** The server: a legacy app attaching is `app` and `keeps` both true (an app with no `yields` keeps
   *  every duty, R1). */
  const server = {
    app: false,
    keeps: false,
    hasApp: () => server.app,
    appsKeep: (_duty: string) => server.app && server.keeps,
    /** What the Host broadcast, with the filter it gave (limits L3 reads the `driver` ones). */
    broadcasts: [] as Array<{ m: HostMessage; to?: (yields: ReadonlySet<string>, features: ReadonlySet<string>) => boolean }>,
    broadcast: (m: HostMessage, to?: (yields: ReadonlySet<string>, features: ReadonlySet<string>) => boolean) => {
      server.broadcasts.push({ m, to })
    }
  }
  const box: { orch: HostOrch | null; wiring: HostDrivingWiring | null } = { orch: null, wiring: null }
  const orchOf = (): HostOrch => box.orch!

  const worktrees = createHostWorktrees({
    profileDir,
    homeDir: home,
    ptys: registry,
    procs,
    getState: () => orchOf().state(),
    lang: () => 'en',
    broadcast: () => {},
    log,
    app: { hasApp: () => server.app, act: async () => { throw new Error('the rig’s app answers no act') } },
    closeTimeoutMs: 500,
    pollMs: 10
  })
  await worktrees.load()
  worktrees.fork = track(worktrees.fork)
  worktrees.integrate = track(worktrees.integrate)
  worktrees.mergeInto = track(worktrees.mergeInto)
  worktrees.reap = track(worktrees.reap)

  // The spawner: records each start and opens its session pty in the real registry. Refuses once it has
  // started to retire, exactly as the real one does (refused before acting, so worker-start rolls back
  // and answers 409 with `retry`).
  const spawns: Spawn[] = []
  let retiring = false
  const local: HostLocal = {
    owns: () => true,
    startWorker: track(async (a: Parameters<HostLocal['startWorker']>[0]) => {
      if (retiring) throw refusedBeforeActing(new HostRetiring())
      const cwd =
        a.terminal !== undefined
          ? (a.terminalCwd ?? a.runCwd)
          : a.worktree === 'new'
            ? await worktrees.fork({ repoPath: a.runCwd, name: a.name ?? a.taskId, start: a.start })
            : a.worktree === 'current'
              ? a.runCwd
              : a.worktree
      // As OrchCoordinator.startWorker does with a folder that was there before
      const lacking = a.start && a.worktree !== 'new' ? await bringWork({ cwd, start: a.start }, { log, merge: worktrees.mergeInto }) : []
      const sessionId = a.terminal ?? `ses_${spawns.length + 1}`
      if (a.terminal === undefined) {
        const opened = registry.open({
          id: `pty_${sessionId}`,
          file: 'agent',
          args: [],
          opts: { cwd, cols: 80, rows: 24, env: {} },
          meta: { kind: 'session', id: sessionId, restore: {} }
        })
        if (!opened.ok) throw new Error(opened.error)
      }
      // The spec is written where the real spawner writes it (review of S4+S5, M7): the tick's sweep
      // meets the same files in the same folder, so a rule that deletes a live one fails here.
      const specPath = path.join(profileDir, 'orch', 'specs', `${a.dispatchId}.md`)
      await fs.mkdir(path.dirname(specPath), { recursive: true })
      await fs.writeFile(specPath, `the rig's spec for ${a.taskId}`)
      spawns.push({ dispatchId: a.dispatchId, taskId: a.taskId, sessionId, provider: a.provider, accountId: a.accountId, worktree: a.worktree, terminal: a.terminal, cwd, specPath })
      return { sessionId, cwd, specPath, ...(lacking.length > 0 ? { lacking } : {}) }
    }),
    startCoordinator: async (a) => {
      const opened = registry.open({
        id: 'pty_ses_coord',
        file: 'agent',
        args: [],
        opts: { cwd: a.cwd, cols: 80, rows: 24, env: {} },
        meta: { kind: 'session', id: 'ses_coord', restore: {} }
      })
      if (!opened.ok) throw new Error(opened.error)
      return { sessionId: 'ses_coord' }
    },
    releaseWorker: async () => {},
    readWorker: async () => '',
    probeLimit: async () => null,
    // The real spawner's body: a missing file is null, any other failure throws.
    readReviewFile: async (p) => {
      try {
        return await fs.readFile(p, 'utf8')
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
    },
    makeRunWorktree: (a) => worktrees.makeRunWorktree(a),
    mergeWorktrees: (runCwd, paths) => worktrees.mergeWorktrees(runCwd, paths),
    removeWorktrees: (paths) => worktrees.removeWorktrees(paths)
  }
  const spawner = {
    orchEnvNow: () => undefined,
    ...local,
    inFlight: () => 0,
    closeAndSettle: async () => {
      retiring = true
    },
    trackedSessions: () => spawns.length,
    sessionBusy: () => null,
    typeInto: () => false,
    isRetiring: () => retiring,
    // S6 (Task 10): this rig drives no roll, so the roll spawn and its listeners are inert.
    prepareRollSpawn: async () => {
      throw new Error('not in this rig')
    },
    rollSpawn: () => {
      throw new Error('not in this rig')
    },
    statusLinePayload: async () => null,
    onSpawned: () => {},
    onRolloutLocated: () => {},
    onBusyChanged: () => {},
    retarget: () => {},
    createSession: async () => {
      throw new Error('not in this rig')
    },
    linkLook: null
  } satisfies HostSpawner

  const wiring = composeHostDriving({
    profileDir,
    launch: { check: async () => ({ ok: true as const, env: {}, secretNames: [] }) },
    platform: process.platform,
    env: { PATH: process.env.PATH },
    registry,
    spawner,
    worktrees,
    orch: orchOf,
    server: () => server,
    log,
    now: () => new Date().toISOString(),
    nowMs: () => Date.now() + skew.ms,
    // No tick: every pass here comes from a load, a commit or an app coming or going, or a test's own
    // `tick()`.
    every: () => () => {},
    // The app-left grace (APP_LEFT_GRACE_MS) passes at once here: these tests are about what follows it.
    after: (_ms: number, fn: () => void) => {
      const h = setTimeout(fn, 0)
      return () => clearTimeout(h)
    },
    readGate: track((p: string) => readDispatchGate(p)),
    // Never a real taskkill: the fake pids are numbers some real process may hold.
    killRunner: (cmd) => {
      const pid = Number(cmd.args[cmd.args.indexOf('/pid') + 1])
      const p = ptys.get(pid)
      if (p) setTimeout(() => p.exit(1), 5)
    },
    ...(o.gate ? { admission: () => admission } : {})
  })
  box.wiring = wiring
  const gate = o.gate
  const admission = createHostAdmission({
    remote: async () => ({ open: true, limits: { ...LIMIT_DEFAULTS, ...(gate?.jobWorkers !== undefined ? { jobWorkers: gate.jobWorkers } : {}) } }),
    disk: async () => ({ free: gate?.short ? 1 * GIB : 100 * GIB }),
    memory: async () => (gate?.memoryShort ? { total: 16 * GIB, available: 0.1 * GIB } : null),
    state: () => orchOf().state()
  })

  const gitOf = async (cwd: string, args: string[]): Promise<string | null> => {
    try {
      return gitSync(cwd, args)
    } catch {
      return null
    }
  }
  const recorder = o.recordGit
    ? createRunGitRecorder({
        record: (args) => orchOf().handle('runs-git-record', args as Record<string, unknown>),
        headOf: track((cwd: string) => gitOf(cwd, ['rev-parse', 'HEAD'])),
        mergeBase: track((cwd: string, ref: string) => gitOf(cwd, ['merge-base', 'HEAD', ref])),
        baseRefOf: (p) => worktrees.infoOf(p)?.baseRef ?? null,
        isDir: (p) => fs.stat(p).then((x) => x.isDirectory(), () => false),
        log
      })
    : null

  const orch = createHostOrch({
    profileDir,
    version: '9.9.9',
    now: () => new Date().toISOString(),
    hostStartedAt: () => NOW,
    runningSessions: () => registry.liveCount(),
    aliveSessionIds: () => new Set(registry.list().filter((e) => e.alive && e.meta?.kind === 'session').map((e) => e.meta!.id)),
    act: async () => {
      throw new Error('the rig’s app answers no act')
    },
    hasApp: () => server.app,
    onState: (s) => recorder?.onState(s),
    log,
    sessions: {
      listSessions: async () => [],
      readSession: async () => ({ cols: 80, rows: 24, screen: [], scrollback: [] }),
      sendSession: async () => {},
      readChat: async () => [],
      sendChat: async () => {},
      serial: (_id, run) => run()
    },
    local: spawner,
    specsDir: path.join(profileDir, 'orch', 'specs'),
    worktrees,
    ...wiring.orchHooks
  })
  box.orch = orch
  const handle = orch.handle
  orch.handle = track((cmd: string, args: Record<string, unknown>) => handle(cmd, args))

  // B1's two moments: before the slot loop's per-slot check (the login lookup), and inside a slot (the
  // Run fork, which is after the check and before worker-start).
  if (o.retireOnFirstLoginCheck) {
    const real = wiring.checks.loginStatus
    let first = true
    wiring.checks.loginStatus = async (id) => {
      if (first) {
        first = false
        await spawner.closeAndSettle()
      }
      return real(id)
    }
  }
  if (o.retireOnFirstFork) {
    const real = worktrees.fork
    let first = true
    worktrees.fork = async (a) => {
      if (first) {
        first = false
        await spawner.closeAndSettle()
      }
      return real(a)
    }
  }

  const cliCaller: OrchCaller = { role: 'cli', toOthers: () => {} }
  const appCaller: OrchCaller = { role: 'app', toOthers: () => {} }
  const cli = (cmd: string, args: Record<string, unknown>, sessionId = '') => orch.call({ cmd, args, sessionId, from: cliCaller })
  const ok = async (cmd: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await cli(cmd, args)
    if (r.status !== 200) throw new Error(`rig: ${cmd} answered ${r.status} ${JSON.stringify(r.body)}`)
    return r.body as Record<string, unknown>
  }

  // The Job and its definition Tasks, through the real commands.
  const job = await ok('jobs-create', {
    objective: 'the rig',
    cwd: repo,
    concurrency: o.concurrency ?? 1,
    ...(o.coordinator ? { coordinatorAccount: accounts[0].id } : {}),
    ...(o.convergence ? { convergence: true, ...(o.convergence.maxFixAttempts ? { maxFixAttempts: o.convergence.maxFixAttempts } : {}) } : {})
  })
  const jobId = job.id as string
  let previous: string | null = null
  const planned: string[] = []
  for (let i = 0; i < o.tasks; i++) {
    const deps = o.dependsOn?.[i]?.map((n) => planned[n]) ?? (o.chained && previous ? [previous] : [])
    const task = await ok('tasks-add', {
      job: jobId,
      title: `task ${i + 1}`,
      spec: `do part ${i + 1}`,
      account: accounts[0].id,
      ...(deps.length > 0 ? { deps } : {}),
      ...(o.validate ? { validate: o.validate.join(',') } : {}),
      ...(o.review ? { review: true } : {})
    })
    previous = task.id as string
    planned.push(previous)
  }

  const state = (): OrchState => orch.state()
  const latestRunId = (): string => {
    const runs = state().runs.filter((r) => r.jobId === jobId).sort((a, b) => a.ordinal - b.ordinal)
    const run = runs.at(-1)
    if (!run) throw new Error('rig: the Job has no run yet')
    return run.id
  }
  const runPtys = () => registry.list().filter((e) => e.meta?.kind === 'run')

  /** The rig is quiet: nothing it can see has moved for a few turns in a row. For the assertions that
   *  something did **not** happen, where there is no event to wait for. Bounded like every wait. */
  const settle = async (): Promise<void> => {
    const mark = (): string => JSON.stringify([busy, logs.length, spawns.length, registry.list().length, state()])
    let last = mark()
    let still = 0
    await until(async () => {
      await new Promise((r) => setTimeout(r, 15))
      const now = mark()
      still = busy === 0 && now === last ? still + 1 : 0
      last = now
      expect(still).toBeGreaterThanOrEqual(8)
    })
  }

  // Teardown in `leave()`'s order (review of Task 13, m4): the driver stops, the spawner retires, the
  // ptys end, and whatever those exits start runs out before the folders are removed.
  cleanups.push(async () => {
    wiring.dispose()
    await spawner.closeAndSettle()
    registry.killAll()
    await settle().catch(() => {})
  })

  return {
    orch,
    wiring,
    registry,
    spawner,
    task: (id: string) => state().tasks.find((t) => t.id === id)!,
    /** The run's only Task (the rigs below that ask have one). */
    get onlyTaskId() {
      const tasks = state().tasks.filter((t) => t.runId === latestRunId())
      if (tasks.length !== 1) throw new Error(`rig: the run has ${tasks.length} Tasks`)
      return tasks[0].id
    },
    repairDispatches: () => state().dispatches.filter((d) => d.repair !== undefined),
    externalDispatches: () => state().dispatches.filter((d) => d.externalReviewer !== undefined),
    /** What a legacy app does when it starts an external review: opens its Dispatch on its mirror and puts that. */
    appOpensExternalReview: async (taskId: string) => {
      const seen = await (async () => {
        const r = await orch.call({ cmd: 'state-get', args: {}, sessionId: '', from: appCaller })
        return r.body as { state: OrchState; version: number }
      })()
      const opened = openReviewDispatch(
        seen.state,
        { taskId, provider: 'claude', accountId: '', sessionId: 'acp:feedbeef', cwd: repo, specPath: '', externalReviewer: { id: 'ext_0123abcd', name: 'Fake' } },
        NOW
      )
      if (!opened.ok) throw new Error(`rig: the app could not open an external review: ${opened.error}`)
      const r = await orch.call({ cmd: 'state-put', args: { state: opened.state, version: seen.version }, sessionId: '', from: appCaller })
      if (r.status !== 200) throw new Error(`rig: state-put answered ${r.status} ${JSON.stringify(r.body)}`)
      return opened.value.id
    },
    server,
    profileDir,
    logs,
    admission,
    jobId,
    repo,
    accountId: accounts[0].id,
    get runId() {
      return latestRunId()
    },
    /** The run's Task no Dispatch was opened for. */
    get secondTaskId() {
      const s = state()
      const t = s.tasks.find((x) => x.runId === latestRunId() && !s.dispatches.some((d) => d.taskId === x.id))
      if (!t) throw new Error('rig: every Task of the run has a Dispatch')
      return t.id
    },
    cli,
    spawns: () => spawns,
    settle,
    state: () => state(),
    openGates: () => state().gates.filter((g) => g.status === 'open'),
    runOutcome: () => outcomeOf(state(), latestRunId()),
    runPtys,
    skew,
    /** A validation run an app's RunManager opened in this registry: the app's check, which outlives it. */
    openAppValidation: (id: string) =>
      registry.open({ id: `app-${id}`, file: 'x', args: [], opts: { cwd: repo, cols: 80, rows: 24, env: {} }, meta: { kind: 'run', id, restore: { projectPath: repo, validation: true } } }),
    liveValidations: () => registry.list().filter((e) => e.alive && e.meta?.kind === 'run' && (e.meta.restore as { validation?: boolean }).validation === true),
    /** Ends the newest validation run's pty with this exit code. */
    exitRunPty: (code: number) => {
      const entry = runPtys().at(-1)
      if (!entry) throw new Error('rig: no run pty')
      ptys.get(entry.pid)!.exit(code)
    },
    /** The worker `s` reports, as its own `astera send` does. */
    workerReports: async (s: Spawn, outcome: 'succeeded' | 'failed') => {
      const r = await cli(
        'send',
        { type: 'worker_done', taskId: s.taskId, dispatchId: s.dispatchId, outcome, subject: 'done', body: 'the rig’s worker is done' },
        s.sessionId
      )
      if (r.status !== 200) throw new Error(`rig: worker_done answered ${r.status} ${JSON.stringify(r.body)}`)
    },
    /** The worker `s` commits one file, by its name, in the folder it works in. */
    workerCommits: async (s: Spawn, file: string, body = file) => {
      await fs.writeFile(path.join(s.cwd, file), body)
      gitSync(s.cwd, ['add', file])
      gitSync(s.cwd, ['commit', '-m', `${file} of ${s.taskId}`])
    },
    /** A legacy app's mirror: the state and the version it fills itself with. */
    appStateGet: async (): Promise<{ state: OrchState; version: number }> => {
      const r = await orch.call({ cmd: 'state-get', args: {}, sessionId: '', from: appCaller })
      return r.body as { state: OrchState; version: number }
    },
    /** A legacy app's own dispatch: openDispatch on its mirror, then `state-put` quoting that mirror's
     *  version — what an app from before S4 does with the Task its loop picked. */
    appPutsDispatchFor: async (seen: { state: OrchState; version: number }, taskId: string) => {
      const opened = openDispatch(
        seen.state,
        { taskId, provider: 'claude', accountId: accounts[0].id, sessionId: 'pending:legacy', cwd: repo, specPath: '' },
        NOW
      )
      if (!opened.ok) throw new Error(`rig: the legacy app could not open a Dispatch: ${opened.error}`)
      return orch.call({ cmd: 'state-put', args: { state: opened.state, version: seen.version }, sessionId: '', from: appCaller })
    }
  }
}

// Real git per test: the suite's 10 s default is raised so a bounded wait (WAIT) fails first, with its message.
describe('the Host drives with no app (§9.3)', { timeout: 40_000 }, () => {
  it('drives a two-Task chain to completed with no app (§9.3)', async () => {
    const h = await rig({ tasks: 2, chained: true })
    await h.cli('jobs-run', { id: h.jobId })
    for (let i = 0; i < 2; i++) {
      await until(() => expect(h.spawns()).toHaveLength(i + 1))
      await h.workerReports(h.spawns()[i], 'succeeded')
    }
    await until(() => expect(h.runOutcome()).toBe('completed'))
    expect(h.spawns()).toHaveLength(2)
  })

  // Review Focus 2.
  it('a legacy app attaching mid-run: the Host starts no new slot, and the app’s own start is refused before it spawns', async () => {
    const h = await rig({ tasks: 2, chained: false, concurrency: 1 })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    const seen = await h.appStateGet() // the legacy app's mirror and version
    h.server.app = true
    h.server.keeps = true
    h.wiring.serverHooks.onAppsChanged()
    await h.workerReports(h.spawns()[0], 'succeeded') // frees the slot; the Host must not fill it
    await h.settle()
    expect(h.spawns()).toHaveLength(1)
    const refused = await h.appPutsDispatchFor(seen, h.secondTaskId) // openDispatch on the stale mirror, state-put with its version
    expect(refused.status).toBe(409)
    expect(h.spawns()).toHaveLength(1) // the list of spawns is the Tasks started, never one more
  })

  // B1: the Host turns to retiring between the loop's mayStart() and worker-start (inside a slot's
  // awaits: the Run fork). The refusal arrives through handle() as 409 + retry, and the activation stops.
  it('a spawner that starts retiring between mayStart and worker-start gates nothing', async () => {
    const h = await rig({ tasks: 2, chained: false, concurrency: 2, retireOnFirstFork: true })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.logs.join('\n')).toMatch(/the Host is leaving/))
    await h.settle()
    expect(h.spawns()).toHaveLength(0)
    expect(h.openGates()).toHaveLength(0)
  })

  // B1, the earlier moment: retiring during the login lookup is caught by the per-slot check itself, so
  // no worker-start is even asked for.
  it('a spawner that starts retiring during the login lookup starts and gates nothing', async () => {
    const h = await rig({ tasks: 2, chained: false, concurrency: 2, retireOnFirstLoginCheck: true })
    await h.cli('jobs-run', { id: h.jobId })
    await h.settle()
    expect(h.spawns()).toHaveLength(0)
    expect(h.openGates()).toHaveLength(0)
  })

  it('validation pass, headless: the check runs in the Host and the Task completes', async () => {
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'], testScript: 'node -e "process.exit(0)"' })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.runPtys()).toHaveLength(1))
    h.exitRunPty(0)
    await until(() => expect(h.runOutcome()).toBe('completed'))
  })

  it('validation fail with repair, headless: a repair worker starts, and a second failure exhausts to a Gate the wait ends on', async () => {
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'], convergence: { maxFixAttempts: 1 } })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.runPtys()).toHaveLength(1))
    h.exitRunPty(1)
    await until(() => expect(h.spawns()).toHaveLength(2)) // the repair worker
    await h.workerReports(h.spawns()[1], 'succeeded')
    await until(() => expect(h.runPtys()).toHaveLength(2))
    h.exitRunPty(1)
    const waited = await h.cli('runs-wait', { id: h.runId, timeoutMs: 5_000 })
    expect(waited.body).toMatchObject({ state: 'waiting' })
  })

  // Remote short resources design §5.2 (5): work already under way is finished, but not onto a full disk
  it('on a remote whose disk fills during the check, the repair waits with its Dispatch open and nothing fails; it starts at the tick after space is freed', async () => {
    const gate = { short: false }
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'], convergence: { maxFixAttempts: 1 }, gate })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.runPtys()).toHaveLength(1))
    gate.short = true
    h.exitRunPty(1)
    await until(() => expect(h.logs.some((m) => /repair dispatch=\S+ waits for the Runtime \(disk/.test(m))).toBe(true))
    await h.settle()
    expect(h.spawns()).toHaveLength(1)
    expect(h.openGates()).toEqual([])
    expect(h.repairDispatches()).toEqual([expect.objectContaining({ specPath: '' })])
    expect(h.repairDispatches()[0].endedAt).toBeUndefined()
    expect(h.runOutcome()).toBe('running')
    expect(await h.admission.now()).toMatchObject({ hold: { why: 'disk' }, held: { [h.runId]: 1 }, n: 1 })
    // a tick while it is still short asks again and starts nothing
    await h.wiring.driving.tick()
    await h.settle()
    expect(h.spawns()).toHaveLength(1)

    gate.short = false
    await h.wiring.driving.tick()
    await until(() => expect(h.spawns()).toHaveLength(2))
    await until(async () => expect(await h.admission.now()).toEqual({ hold: null, held: {}, n: 0 }))
  })

  // Final review, Minor 10: what the Host does when `astera runtime limits` raised the limit. The settings read kicks
  // the loop (hostWiring.overview.test.ts pins that), and the kick starts what waited, with no tick in between
  it('work held by the limit on work agents starts at the kick after the limit is raised', async () => {
    const gate = { short: false, jobWorkers: 1 }
    const h = await rig({ tasks: 2, chained: false, concurrency: 2, gate })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.settle()
    expect(h.spawns()).toHaveLength(1)
    expect(await h.admission.now()).toMatchObject({ hold: { why: 'limit', limit: 1, open: 1 }, n: 1 })
    // a kick with the limit as it was starts nothing
    h.wiring.driving.kick('the limits changed')
    await h.settle()
    expect(h.spawns()).toHaveLength(1)

    gate.jobWorkers = 2
    h.wiring.driving.kick('the limits changed')
    await until(() => expect(h.spawns()).toHaveLength(2))
    await until(async () => expect(await h.admission.now()).toEqual({ hold: null, held: {}, n: 0 }))
  })

  // Final review (declined: the log): a wait is one line while its reason lasts, and the reason it is held for now is
  // what someone reading the log needs. A repair held for the disk and then for the memory says both, each once
  it('a held repair says its wait once for each reason: the disk, then the memory when that is what holds it', async () => {
    const gate: { short: boolean; memoryShort?: boolean } = { short: false }
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'], convergence: { maxFixAttempts: 1 }, gate })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.runPtys()).toHaveLength(1))
    gate.short = true
    h.exitRunPty(1)
    const said = (why: string): number => h.logs.filter((m) => new RegExp(`repair dispatch=\\S+ waits for the Runtime \\(${why}`).test(m)).length
    await until(() => expect(said('disk')).toBe(1))
    await h.wiring.driving.tick()
    await h.settle()
    expect(said('disk')).toBe(1)
    gate.short = false
    gate.memoryShort = true
    await h.wiring.driving.tick()
    await until(() => expect(said('memory')).toBe(1))
    await h.wiring.driving.tick()
    await h.settle()
    expect(said('memory')).toBe(1)
    expect(said('disk')).toBe(1)
    expect(h.spawns()).toHaveLength(1)
    gate.memoryShort = false
    await h.wiring.driving.tick()
    await until(() => expect(h.spawns()).toHaveLength(2))
  })

  it('on a remote whose disk is short when the work is done, the reviewer waits and the Task is not taken for stalled; it starts after space is freed', async () => {
    const gate = { short: false }
    const h = await rig({ tasks: 1, review: true, accounts: ['claude', 'codex'], gate })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    gate.short = true
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.logs.some((m) => /review of task=\S+ waits for the Runtime \(disk/.test(m))).toBe(true))
    await h.settle()
    expect(h.spawns()).toHaveLength(1)
    expect(h.openGates()).toEqual([])
    expect(h.task(h.onlyTaskId).status).toBe('reviewing')
    expect(h.wiring.checks.checking(h.onlyTaskId)).toBe(true)
    expect(await h.admission.now()).toMatchObject({ hold: { why: 'disk' }, held: { [h.runId]: 1 }, n: 1 })

    // Asked about again it is still held, all through: a change of version counts what is held as nothing at work
    const seen: boolean[] = []
    const again = h.wiring.driving.tick()
    for (let i = 0; i < 20; i++) {
      seen.push(h.admission.heldTasks().has(h.onlyTaskId))
      await Promise.resolve()
    }
    await again
    expect(seen).not.toContain(false)
    expect(h.admission.heldTasks().has(h.onlyTaskId)).toBe(true)

    gate.short = false
    await h.wiring.driving.tick()
    await until(() => expect(h.spawns()).toHaveLength(2))
    expect(h.spawns()[1]).toMatchObject({ provider: 'codex', worktree: 'current' })
    expect(h.admission.heldTasks().size).toBe(0)
    await h.workerReports(h.spawns()[1], 'succeeded')
    await until(() => expect(h.runOutcome()).toBe('completed'))
  })

  // Remote update design §5.2, final review C1: `checking` is true only until the reviewer runs, so a change of version
  // read a review under way as nothing at work, and cut it without a word. Over the real checks, step by step
  it('a Job is at work for a change of version from its worker’s start to the end of its review, the reviewer running included', async () => {
    const h = await rig({ tasks: 1, review: true, accounts: ['claude', 'codex'] })
    const working = () =>
      workingNow({
        state: h.state(), sessions: [], heldTasks: h.admission.heldTasks(), checking: (id) => h.wiring.checks.checking(id),
        turnOf: () => ({ state: 'unknown', prompt: false }), lastOutputAt: () => null, runs: [], shells: [], now: 0
      }).working.map((w) => w.kind)
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    expect(working()).toEqual(['job'])
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.spawns()).toHaveLength(2))
    await h.settle()
    expect(h.task(h.onlyTaskId).status).toBe('reviewing')
    expect(h.wiring.checks.checking(h.onlyTaskId)).toBe(false)
    expect(working()).toEqual(['job'])
    await h.workerReports(h.spawns()[1], 'succeeded')
    await until(() => expect(h.runOutcome()).toBe('completed'))
    expect(working()).toEqual([])
  })

  it('review with a second provider, headless', async () => {
    const h = await rig({ tasks: 1, review: true, accounts: ['claude', 'codex'] })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.spawns()).toHaveLength(2))
    expect(h.spawns()[1]).toMatchObject({ provider: 'codex', worktree: 'current' })
    await h.workerReports(h.spawns()[1], 'succeeded')
    await until(() => expect(h.runOutcome()).toBe('completed'))
  })

  it('review by an external reviewer, headless: the Host runs the agent itself and the Task completes', async () => {
    const h = await rig({ tasks: 1, review: true, externalReviewer: { args: ['approve', '--message', APPROVED] } })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.runOutcome()).toBe('completed'))
    expect(h.spawns()).toHaveLength(1) // no second session: the agent was the reviewer
    expect(h.externalDispatches()).toHaveLength(1)
    expect(h.externalDispatches()[0]).toMatchObject({ accountId: '', outcome: 'succeeded' })
  })

  it('review by an external reviewer in a convergence Run reads its verdict from the file beside the spec', async () => {
    const h = await rig({ tasks: 1, review: true, convergence: { maxFixAttempts: 1 }, externalReviewer: { args: ['approve', '--message', APPROVED] } })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.runOutcome()).toBe('completed'))
    const d = h.externalDispatches()[0]
    expect(JSON.parse(readFileSync(`${d.specPath}.review.json`, 'utf8'))).toEqual({ issues: [] })
  })

  // Design 3.6: the agent of an external review a gone app held died with it. The Host closes that Dispatch at the handover,
  // before its resume sweep, which reviews the convergence Run's Task again, now with the Host's own agent.
  it('an external review left open by a gone app is closed at the handover and the Task is reviewed again by the Host', async () => {
    const h = await rig({ tasks: 1, review: true, convergence: { maxFixAttempts: 1 }, externalReviewer: { args: ['approve', '--message', APPROVED] } })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    h.server.app = true // an older app attaches and drives
    h.server.keeps = true
    h.wiring.serverHooks.onAppsChanged()
    await h.workerReports(h.spawns()[0], 'succeeded') // the review start is forwarded to it, and goes nowhere
    await h.settle()
    expect(h.task(h.onlyTaskId).status).toBe('reviewing')
    const foreign = await h.appOpensExternalReview(h.onlyTaskId)
    h.server.app = false // it closes: its agent died with it
    h.server.keeps = false
    h.wiring.serverHooks.onAppsChanged()
    await until(() => expect(h.runOutcome()).toBe('completed'))
    const all = h.externalDispatches()
    expect(all).toHaveLength(2)
    const closed = all.find((x) => x.id === foreign)!
    expect(closed.endedAt).toBeDefined()
    expect(closed.outcome).toBeUndefined()
    expect(all.find((x) => x.id !== foreign)).toMatchObject({ outcome: 'succeeded' })
  })

  // The review of S4+S5, C1: a convergence reviewer writes its verdict beside its spec a few seconds
  // before it reports. A tick landing in that gap (no app attached, no spawn in flight) must leave the
  // verdict where `worker-done` reads it, so a blocking finding on a "succeeded" report still blocks.
  it('a tick between the reviewer writing its verdict and reporting keeps the verdict, and its blocking finding is honoured (C1)', async () => {
    const h = await rig({ tasks: 1, review: true, accounts: ['claude', 'codex'], convergence: { maxFixAttempts: 1 } })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.spawns()).toHaveLength(2))
    const reviewer = h.spawns()[1]
    await until(() => expect(h.orch.state().dispatches.find((x) => x.id === reviewer.dispatchId)?.specPath).toBe(reviewer.specPath))
    const verdict = `${reviewer.specPath}.review.json`
    await fs.writeFile(verdict, JSON.stringify({ issues: [{ severity: 'high', title: 'the rig found a blocking bug' }] }))
    await h.settle()
    await h.wiring.driving.tick()
    expect(readFileSync(verdict, 'utf8')).toMatch(/blocking bug/)
    await h.workerReports(reviewer, 'succeeded')
    await until(() => expect(h.task(h.onlyTaskId).status).not.toBe('reviewing'))
    expect(h.runOutcome()).not.toBe('completed')
    expect(JSON.stringify(h.task(h.onlyTaskId))).toMatch(/the rig found a blocking bug/)
  })

  // The final review of S4+S5, I1: a Task outside a convergence Run left validating with nothing
  // checking it gets the load's restart Gate, armed when the Host takes the Task over.
  it('an older app that drove leaves a Task validating whose start it never ran: the Host gates it after the handover (I1)', async () => {
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'] })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    h.server.app = true // an older app attaches and drives
    h.server.keeps = true
    h.wiring.serverHooks.onAppsChanged()
    await h.workerReports(h.spawns()[0], 'succeeded') // the start is forwarded to it, and goes nowhere
    await h.settle()
    expect(h.task(h.onlyTaskId).status).toBe('validating')
    expect(h.runPtys()).toHaveLength(0)
    h.server.app = false // it closes
    h.server.keeps = false
    h.wiring.serverHooks.onAppsChanged()
    await h.settle()
    await h.wiring.driving.tick()
    expect(h.openGates()).toHaveLength(0) // armed, not yet confirmed
    h.skew.ms = 6_000
    await h.wiring.driving.tick()
    expect(h.task(h.onlyTaskId).status).toBe('blocked')
    expect(h.openGates()).toHaveLength(1)
    expect(h.openGates()[0].question).toBe('La aplicación se reinició y las comprobaciones se interrumpieron. ¿Ejecutarlas de nuevo?')
  })

  // A53: an older app and a newer one together. The start goes to an app that does not run it; the older
  // one then leaves (the handover, with the newer still attached: nothing is gated), then the newer one
  // (the app-left path, which arms the Gate).
  it('a start a yielding app refused leaves a Task validating: gated once the last app leaves (I1)', async () => {
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'] })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    h.server.app = true
    h.server.keeps = true
    h.wiring.serverHooks.onAppsChanged()
    await h.workerReports(h.spawns()[0], 'succeeded')
    await h.settle()
    h.server.keeps = false // the older app leaves, the newer (yielding) one stays
    h.wiring.serverHooks.onAppsChanged()
    await h.settle()
    h.skew.ms = 6_000
    await h.wiring.driving.tick()
    expect(h.task(h.onlyTaskId).status).toBe('validating') // an app is attached: nothing is gated
    h.server.app = false
    h.wiring.serverHooks.onAppsChanged()
    await h.settle()
    h.skew.ms = 12_000
    await h.wiring.driving.tick()
    expect(h.task(h.onlyTaskId).status).toBe('blocked')
    expect(h.openGates()[0].question).toBe('La aplicación se reinició y las comprobaciones se interrumpieron. ¿Ejecutarlas de nuevo?')
  })

  it('never gates a Task whose check this Host is running (I1)', async () => {
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'] })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.runPtys()).toHaveLength(1))
    h.server.app = true // a yielding app comes and goes while the Host's check runs
    h.wiring.serverHooks.onAppsChanged()
    await h.settle()
    h.server.app = false
    h.wiring.serverHooks.onAppsChanged()
    await h.settle()
    h.skew.ms = 6_000
    await h.wiring.driving.tick()
    expect(h.task(h.onlyTaskId).status).toBe('validating')
    expect(h.openGates()).toHaveLength(0)
    h.exitRunPty(0)
    await until(() => expect(h.runOutcome()).toBe('completed'))
  })

  // I2: the older app was checking the Task itself when it left. Its run lives on in this registry; the
  // handover kills it and waits before its sweep, so exactly one check runs.
  it('an older app leaves mid-check: its run is stopped before the handover’s sweep, and exactly one check runs (I2)', async () => {
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'], convergence: { maxFixAttempts: 1 } })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    h.server.app = true
    h.server.keeps = true
    h.wiring.serverHooks.onAppsChanged()
    await h.workerReports(h.spawns()[0], 'succeeded')
    await h.settle()
    const opened = h.openAppValidation('run_app_check') // the older app's own check of that Task
    expect(opened.ok).toBe(true)
    expect(h.liveValidations()).toHaveLength(1)
    h.server.app = false
    h.server.keeps = false
    h.wiring.serverHooks.onAppsChanged()
    await until(() => expect(h.runPtys().filter((e) => e.meta?.id !== 'run_app_check')).toHaveLength(1)) // the Host's own
    await h.settle()
    expect(h.liveValidations()).toHaveLength(1)
    expect(h.liveValidations()[0].meta?.id).not.toBe('run_app_check')
  })

  it('a validation guard allows a registered task worktree, through worktrees.paths() (B5)', async () => {
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'], concurrency: 2 }) // concurrency 2: the task runs in its own worktree
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    expect(h.spawns()[0].worktree).toBe('new')
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.runPtys()).toHaveLength(1)) // not a Gate: the fork's path is allowed
    expect(h.openGates()).toHaveLength(0)
  })

  // The review of Task 12, m6: a retiring Host stops driving at once, not only once its server closes.
  it('once disposed (retire has started), a commit, a load and an app leaving start nothing, and it owns none of the S5 names', async () => {
    const h = await rig({ tasks: 1 })
    await h.settle()
    expect(h.wiring.orchHooks.drive.owns()).toBe(true) // the migrated profile with no app: the Host drives
    h.wiring.dispose()
    expect(h.wiring.orchHooks.drive.owns()).toBe(false)
    await h.cli('jobs-run', { id: h.jobId })
    h.wiring.serverHooks.onAppsChanged()
    await h.settle()
    expect(h.spawns()).toHaveLength(0)
    expect(await h.wiring.orchHooks.mayDrain()).toBe(false)
  })

  // The ruling on Task 13 (review I1): a leaving Host starts no validation. A worker_done reaching it on a
  // socket that was already connected leaves the Task validating, for the successor to restart
  // (convergence) or gate (otherwise).
  it('a worker_done after dispose starts no validation and leaves the Task validating (I1)', async () => {
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'], convergence: { maxFixAttempts: 1 } })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    h.wiring.dispose()
    await h.workerReports(h.spawns()[0], 'succeeded')
    await h.settle()
    expect(h.task(h.onlyTaskId).status).toBe('validating')
    expect(h.runPtys()).toHaveLength(0)
    expect(h.openGates()).toHaveLength(0)
  })

  // The ruling on Task 13 (review I2), in leave()'s order: dispose, closeAndSettle, killAll. The kill's
  // exit is not the check's result, so nothing is recorded: no failed check, no repair, no Gate.
  it('a validation running when the Host leaves is not recorded as failed: the Task stays validating (I2)', async () => {
    const h = await rig({ tasks: 1, validate: ['seed:npm:test'], convergence: { maxFixAttempts: 1 } })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.runPtys()).toHaveLength(1))
    h.wiring.dispose()
    await h.spawner.closeAndSettle()
    h.registry.killAll()
    await h.settle()
    const task = h.task(h.onlyTaskId)
    expect(task.status).toBe('validating')
    expect(task.checks ?? []).toEqual([])
    expect(h.repairDispatches()).toHaveLength(0)
    expect(h.openGates()).toHaveLength(0)
  })

  // Limits pass L3: a parked Host tells the apps that yield dispatch why, and a newly greeted app at once.
  it('broadcasts the driver to the apps that yield dispatch when it parks, and tells a greeted app the current one (L3)', async () => {
    const h = await rig({ tasks: 1 })
    await fs.writeFile(path.join(h.profileDir, 'app-settings.json'), '{ damaged')
    await h.wiring.driving.tick()
    const told = h.server.broadcasts.filter((b) => b.m.t === 'driver')
    expect(told.at(-1)?.m).toEqual({ t: 'driver', driver: 'parked', gate: 'unreadable' })
    expect(told.at(-1)?.to?.(new Set([HOST_YIELD_DISPATCH]), new Set())).toBe(true)
    expect(told.at(-1)?.to?.(new Set(), new Set())).toBe(false)
    const sent: HostMessage[] = []
    h.wiring.appGreeted((m) => sent.push(m))
    expect(sent).toEqual([{ t: 'driver', driver: 'parked', gate: 'unreadable' }])
    // Repaired: the next tick drives, and says so once.
    await fs.writeFile(path.join(h.profileDir, 'app-settings.json'), JSON.stringify({ orchAlwaysOnMigrated: true }))
    await h.wiring.driving.tick()
    await h.wiring.driving.tick()
    const after = h.server.broadcasts.filter((b) => b.m.t === 'driver').slice(told.length)
    expect(after.map((b) => b.m)).toEqual([{ t: 'driver', driver: 'host', gate: 'migrated' }])
  })

  it('index.ts disposes the driving as the first step of leaving, before it stops accepting (m6)', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')
    const leave = src.slice(src.indexOf('const leave = '))
    expect(leave.indexOf('wiring?.dispose()')).toBeGreaterThan(-1)
    expect(leave.indexOf('wiring?.dispose()')).toBeLessThan(leave.indexOf('server.stopAccepting()'))
  })

  // host/server.ts armIdle reads `remote`; what counts is remotePlacement.test.ts's
  it('index.ts keeps the Host for a Task that waits for another computer, as it does while Remote is on', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')
    expect(src).toMatch(/remote: remoteAccess\.open\(\) \|\| waitsOnRemotes\(orch\.state\(\), Date\.now\(\)\)/)
  })

  it('announces dispatch and rolling exactly when it announces spawn, and index.ts builds the driving and the rolling through their compositions (R7, N11, S6 R17)', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')
    // One expression for what the hello announces, also handed to a plugin's client (plugin runtime design P10).
    // agent-coordinator rides the spawner too (release step 2): the specs folder comes with it; the chat coordinator rides it too
    expect(src).toMatch(/const announcedFeatures = \(\): string\[\] =>\s*hostFeatures\(\{\s*spawns:\s*spawner !== null,\s*slack:\s*slackSdk !== null,\s*workspace:\s*workspaceSupported\(process\.platform\),\s*(?:\/\/[^\n]*\n\s*)*agentCoordinator:\s*spawner !== null,\s*(?:\/\/[^\n]*\n\s*)*chatCoordinator:\s*spawner !== null\s*\}\)/)
    expect(src).toMatch(/features:\s*announcedFeatures\(\),/)
    // Slack in the Host Task 3 (P1): the SDK is loaded before the server fixes its features, and
    // slack-owner rides its outcome. Mutation: announce `slack: true`, or load after startHostServer.
    expect(src.indexOf('await loadSlackSdk(')).toBeGreaterThan(-1)
    expect(src.indexOf('await loadSlackSdk(')).toBeLessThan(src.indexOf('startHostServer({'))
    expect(src).toMatch(/composeHostDriving\(/)
    expect(src).toMatch(/composeHostRolling\(/)
    // The two spreads (review m2), each inside the deps of the call it belongs to: the rig spreads the
    // hooks itself, so without these a Host that never drives would leave every test above green.
    const orchCall = src.slice(src.indexOf('createHostOrch({'), src.indexOf('createHostExits('))
    expect(orchCall).toMatch(/\.\.\.\(wiring\?\.orchHooks \?\? \{\}\)/)
    const serverAt = src.indexOf('startHostServer({')
    const serverCall = src.slice(serverAt, src.indexOf('ADDRESS_TAKEN', serverAt))
    expect(serverCall).toMatch(/\.\.\.\(wiring\?\.serverHooks \?\? \{\}\)/)
    // Limits L3: a greeted app is told the driver, beside the rolling's block registry.
    expect(serverCall).toMatch(/wiring\?\.appGreeted\(send\)/)
    // The rolling's three (Task 16 review): the S6 rig builds its own orch and server and never runs
    // index.ts, so without these a Host that never rolls, never hears an app leave, or keeps its rolling
    // timers after retire starts would leave every rig test green.
    expect(orchCall).toMatch(/\.\.\.\(rollingWiring\?\.orchHooks \?\? \{\}\)/)
    expect(serverCall).toMatch(/rollingWiring\?\.onAppsChanged\(\)/)
    const leave = src.slice(src.indexOf('const leave = '), src.indexOf('const hostVersion'))
    expect(leave).toMatch(/rollingWiring\?\.dispose\(\)/)
    // Chat takeover Task 5: the proc holders are fed by the same two server hooks the pty marks are, and
    // the rolling is handed them. The chat rig builds its own server, so only this sees index.ts.
    expect(src).toMatch(/procHeldBy\(m, from\)/)
    expect(src).toMatch(/procHolders\.appGone\(from\.socket\)/)
    expect(src.slice(src.indexOf('composeHostRolling('))).toMatch(/procHolders,/)
    // S6 final review M3: the rolling's `exits` getter reads a binding declared above it, never a
    // `const` in its temporal dead zone.
    expect(src.indexOf('let exits: HostExits | null = null')).toBeGreaterThan(-1)
    expect(src.indexOf('let exits: HostExits | null = null')).toBeLessThan(src.indexOf('composeHostRolling('))
    expect(src).not.toMatch(/const exits\b/)
    // Slack in the Host Task 5: the composition is built after the rolling and before the orch, the
    // binding is declared above the rolling that reads it (the S6 M3 lesson), it starts once the server
    // exists, hears apps come and go, stops before the server does, and answers slack-reload.
    // Mutations: build it before the rolling, drop start(), the onAppsChanged call, the orch dep, or the
    // dispose; each leaves a Host with no Slack, a Host that keeps its socket while an app keeps Slack,
    // or a retiring Host still holding the socket.
    expect(src.indexOf('let slackWiring: HostSlackWiring | null = null')).toBeGreaterThan(-1)
    expect(src.indexOf('let slackWiring: HostSlackWiring | null = null')).toBeLessThan(src.indexOf('composeHostRolling('))
    expect(src.indexOf('composeHostSlack(')).toBeGreaterThan(src.indexOf('composeHostRolling('))
    expect(src.indexOf('composeHostSlack(')).toBeLessThan(src.indexOf('createHostOrch({'))
    expect(src.indexOf('slackWiring?.start()')).toBeGreaterThan(src.indexOf('server = await startHostServer('))
    expect(serverCall).toMatch(/slackWiring\?\.onAppsChanged\(\)/)
    expect(orchCall).toMatch(/slack: slackWiring \?\? undefined/)
    expect(leave.indexOf('slackWiring?.dispose()')).toBeGreaterThan(-1)
    expect(leave.indexOf('slackWiring?.dispose()')).toBeLessThan(leave.indexOf('server.stopAccepting()'))
    // Final review C1, the belt: a rejection nobody handled is logged and the Host keeps running, from the
    // moment the log exists. Mutation: drop the call, or install it after the Slack SDK loads.
    expect(src.indexOf('logUnhandledRejections(process, log)')).toBeGreaterThan(src.indexOf('const log = openHostLog('))
    expect(src.indexOf('logUnhandledRejections(process, log)')).toBeLessThan(src.indexOf('await loadSlackSdk('))
    // Slack in the Host Task 6 (spec §3.3, P17): what only an app sees comes in as `slack-event`, taken
    // only from a greeted app; the rolling's events and every hook event reach the Host's Slack through
    // the two taps, and the Slack composition is handed the rolling's chats and accounts.
    // Mutations: drop the intake, take it from a CLI socket or before the hello, or drop either tap.
    expect(serverCall).toMatch(/m\.t === 'slack-event'/)
    const intake = src.indexOf("m.t === 'slack-event'")
    expect(src.slice(intake, intake + 300)).toMatch(/from\.greeted && from\.role === 'app'/)
    expect(src.slice(intake, intake + 300)).toMatch(/slackWiring\.forwarded\(m\.event\)/)
    expect(intake).toBeLessThan(src.indexOf('handlePty?.(m, send, { socket: from.socket, role: from.role })'))
    const rollingCall = src.slice(src.indexOf('composeHostRolling('))
    // E2 §4: a roll reaches the work units first, then the Slack.
    expect(rollingCall).toMatch(/onRollEvent: \(e\) => \{[^}]*hostWorkUnits\?\.onRolled\([^]*?slackWiring\?\.onRollEvent\(e\)/)
    expect(rollingCall).toMatch(/hookTap: \(sid, p\) => \{\s*slackWiring\?\.onHookEvent\(sid, p\)/)
    const slackCall = src.slice(src.indexOf('composeHostSlack('), src.indexOf('createHostOrch({'))
    expect(slackCall).toMatch(/chats: rollingWiring\.chats/)
    expect(slackCall).toMatch(/rolling: rollingWiring\.rolling/)
    expect(src).not.toMatch(/createAccountSnapshot/)
  })

  // Host journal Task 5. Mutation that fails it: `writer: () => server.appsKeep(HOST_YIELD_JOURNAL)` (the
  // `!` dropped), which makes the Host write exactly while an older app does.
  it('index.ts builds the Host journal behind the journal yield and hands it to the orch and the spawner', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')
    expect(src).toMatch(/const hostJournal = createHostJournal\(\{/)
    expect(src).toMatch(/writer:\s*\(\)\s*=>\s*!server\.appsKeep\(HOST_YIELD_JOURNAL\)/)
    expect(src).toMatch(/await hostJournal\.start\(\)/)
    expect(src).toMatch(/onPromptWrite:\s*\(e\)\s*=>\s*hostJournal\.promptWrite\(e, orch\.state\(\)\)/)
    expect(src).toMatch(/journal:\s*hostJournal/)
    expect(src).toMatch(/hostJournal\.close\(\)/)
    // Final review I1: every app greeting re-reads the setting, with the state only once it is loaded.
    const greeted = src.slice(src.indexOf('onAppGreeted: (send, yields) => {'))
    expect(greeted.slice(0, greeted.indexOf('},'))).toMatch(/void hostJournal\.appGreeted\(\(\) => \(orch\.loaded\(\) \? orch\.state\(\) : null\)\)/)
  })
})

// Several-remotes design §9: every Task starts from a commit that contains the work of every Task it depends on.
describe('a task starts with the work it depends on', { timeout: 60_000 }, () => {
  const committed = (dir: string): string[] => gitSync(dir, ['ls-tree', '--name-only', 'HEAD']).split('\n')

  it('in a parallel run Astera drives', async () => {
    const h = await rig({ tasks: 3, concurrency: 2, dependsOn: [[], [], [0, 1]] })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(2))
    const [a, b] = h.spawns()
    await h.workerCommits(a, 'a.txt')
    await h.workerCommits(b, 'b.txt')
    await h.workerReports(a, 'succeeded')
    await h.workerReports(b, 'succeeded')
    await until(() => expect(h.spawns()).toHaveLength(3))
    expect(h.spawns()[2].worktree).toBe('new')
    expect(committed(h.spawns()[2].cwd)).toEqual(expect.arrayContaining(['a.txt', 'b.txt']))
  })

  /** What an integration worker does in the folder it was started in: the branch each of `from` works on, merged. */
  const mergeIn = (at: { cwd: string }, from: { cwd: string }[]): void => {
    for (const f of from) gitSync(at.cwd, ['merge', '--no-edit', '-X', 'ours', gitSync(f.cwd, ['symbolic-ref', '--short', 'HEAD'])])
  }

  /** A Run its coordinator (`ses_coord`) drives, of three Tasks, the third built on the first two. */
  const coordinated = async () => {
    const h = await rig({ tasks: 3, concurrency: 2, coordinator: true, dependsOn: [[], [], [0, 1]] })
    const run = await h.cli('jobs-run', { id: h.jobId })
    expect(run.status, JSON.stringify(run.body)).toBe(200)
    expect(h.state().runs.at(-1)).toMatchObject({ coordinatorSessionId: 'ses_coord', worktree: expect.any(String) })
    return h
  }
  type Rig = Awaited<ReturnType<typeof coordinated>>
  const start = (h: Rig, task: string, more: Record<string, unknown> = {}) =>
    h.cli('worker-start', { task, agent: 'claude', account: h.accountId, ...more }, 'ses_coord')
  /** Starts `task` in a folder of its own, and its worker commits `file` and reports. */
  const worked = async (h: Rig, task: string, name: string, file: string, body?: string) => {
    const started = await start(h, task, { worktree: 'new', name })
    expect(started.status, JSON.stringify(started.body)).toBe(200)
    const s = h.spawns().at(-1)!
    await h.workerCommits(s, file, body)
    await h.workerReports(s, 'succeeded')
    return s
  }

  it('when a coordinator starts it with --worktree new', async () => {
    const h = await coordinated()
    const [a, b, c] = h.state().tasks.filter((t) => t.runId === h.runId).map((t) => t.id)
    await worked(h, a, 'a', 'a.txt')
    await worked(h, b, 'b', 'b.txt')
    const third = await start(h, c, { worktree: 'new', name: 'c' })
    expect(third.status, JSON.stringify(third.body)).toBe(200)
    expect(committed(h.spawns()[2].cwd)).toEqual(expect.arrayContaining(['a.txt', 'b.txt']))
  })

  it("in the Run's own worktree, which the work is merged into first", async () => {
    const h = await coordinated()
    const [a, b, c] = h.state().tasks.filter((t) => t.runId === h.runId).map((t) => t.id)
    await worked(h, a, 'a', 'a.txt')
    await worked(h, b, 'b', 'b.txt')
    expect((await start(h, c)).status).toBe(200)
    expect(h.spawns()[2].cwd).toBe(h.state().runs.at(-1)!.worktree)
    expect(committed(h.spawns()[2].cwd)).toEqual(expect.arrayContaining(['a.txt', 'b.txt']))
  })

  it('after an integration task settled what conflicts, when a coordinator drives', async () => {
    const h = await coordinated()
    const [a, b, c] = h.state().tasks.filter((t) => t.runId === h.runId).map((t) => t.id)
    const ends = [await worked(h, a, 'a', 'same.txt', 'one'), await worked(h, b, 'b', 'same.txt', 'two')]
    const before = h.state()
    const refused = await start(h, c, { worktree: 'new', name: 'c' })
    expect(refused).toMatchObject({ status: 409, body: { code: 'START_CONFLICT' } })
    expect((refused.body as { error: string }).error).toContain('same.txt')
    expect(h.state().dispatches).toEqual(before.dispatches)

    const made = await h.cli('task-create', { runId: h.runId, parent: c, deps: [a, b], account: h.accountId, title: 'merge', spec: 'merge them' }, 'ses_coord')
    const integration = (made.body as { id: string }).id
    expect((await start(h, integration)).status).toBe(200)
    const s = h.spawns().at(-1)!
    expect(s.cwd).toBe(h.state().runs.at(-1)!.worktree)
    mergeIn(s, ends)
    await h.workerReports(s, 'succeeded')

    expect((await start(h, c, { worktree: 'new', name: 'c' })).status).toBe(200)
    expect(gitSync(h.spawns().at(-1)!.cwd, ['show', 'HEAD:same.txt'])).toBe('one')
    for (const e of ends) gitSync(h.spawns().at(-1)!.cwd, ['merge-base', '--is-ancestor', gitSync(e.cwd, ['rev-parse', 'HEAD']), 'HEAD'])
  })

  it("in a Run without a worktree, with the conflict settled away from the person's project folder", async () => {
    const h = await rig({ tasks: 1, concurrency: 1 })
    const run = ((await h.cli('run-create', { objective: 'by hand', cwd: h.repo, concurrency: 2 }, 'ses_coord')).body as { id: string }).id
    const add = async (more: Record<string, unknown> = {}): Promise<string> =>
      ((await h.cli('task-create', { runId: run, account: h.accountId, spec: 's', ...more }, 'ses_coord')).body as { id: string }).id
    const [a, b] = [await add(), await add()]
    const c = await add({ deps: [a, b] })
    const ends = [await worked(h, a, 'a', 'same.txt', 'one'), await worked(h, b, 'b', 'same.txt', 'two')]
    const project = gitSync(h.repo, ['rev-parse', 'HEAD'])
    expect(await start(h, c, { worktree: 'new', name: 'c' })).toMatchObject({ status: 409, body: { code: 'START_CONFLICT' } })

    const integration = await add({ parent: c, deps: [a, b] })
    expect((await start(h, integration, { worktree: 'new', name: 'merge' })).status).toBe(200)
    mergeIn(h.spawns().at(-1)!, ends)
    await h.workerReports(h.spawns().at(-1)!, 'succeeded')

    expect((await start(h, c, { worktree: 'new', name: 'c' })).status).toBe(200)
    expect(gitSync(h.spawns().at(-1)!.cwd, ['show', 'HEAD:same.txt'])).toBe('one')
    expect(gitSync(h.repo, ['rev-parse', 'HEAD'])).toBe(project)
    expect(gitSync(h.repo, ['status', '--porcelain'])).toBe('')
  })

  it('and a revised Task with its own earlier work, an integration task first when that conflicts', async () => {
    const h = await rig({ tasks: 3, concurrency: 2, dependsOn: [[], [], [1]] })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(2))
    const [a, b] = h.spawns()
    await h.workerCommits(a, 'same.txt', 'one')
    await h.workerCommits(b, 'same.txt', 'two')
    await h.workerReports(a, 'succeeded')
    await h.workerReports(b, 'succeeded')
    // The third is built on the second alone, whose work is merged into the Run's worktree for it
    await until(() => expect(h.spawns()).toHaveLength(3))
    const revised = await h.cli('tasks-revise', { task: a.taskId, instruction: 'once more' })
    expect(revised.status, JSON.stringify(revised.body)).toBe(200)
    await until(() => expect(h.spawns()).toHaveLength(4))
    const integration = h.spawns()[3]
    expect(h.task(integration.taskId).parentId).toBe(a.taskId)
    expect(h.openGates()).toEqual([])
    mergeIn(integration, [a])
    await h.workerReports(integration, 'succeeded')
    await until(() => expect(h.spawns()).toHaveLength(5))
    const again = h.spawns()[4]
    expect(again.taskId).toBe(a.taskId)
    expect(h.state().dispatches.at(-1)).toMatchObject({ taskId: a.taskId, revision: 2 })
    gitSync(again.cwd, ['merge-base', '--is-ancestor', gitSync(a.cwd, ['rev-parse', 'HEAD']), 'HEAD'])
    expect(gitSync(again.cwd, ['show', 'HEAD:same.txt'])).toBe('two')
  })

  it('and never with the work of another Job whose Task has the same title', async () => {
    const h = await rig({ tasks: 3, concurrency: 2, dependsOn: [[], [0], [0, 1]] })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    const a = h.spawns()[0]
    await h.workerCommits(a, 'a.txt')
    await h.workerReports(a, 'succeeded')
    // The first folder is merged into the Run's worktree and removed for the second
    await until(() => expect(h.spawns()).toHaveLength(2))
    const b = h.spawns()[1]
    await expect(fs.stat(a.cwd)).rejects.toMatchObject({ code: 'ENOENT' })

    const add = async (job: string, title: string, deps: string[] = []): Promise<string> =>
      ((await h.cli('tasks-add', { job, title, spec: 'x', account: h.accountId, ...(deps.length > 0 ? { deps } : {}) })).body as { id: string }).id
    const other = ((await h.cli('jobs-create', { objective: 'another job', cwd: h.repo, concurrency: 2 })).body as { id: string }).id
    const [one, two] = [await add(other, 'task 1'), await add(other, 'slow one')]
    await add(other, 'last one', [one, two])
    await h.cli('jobs-run', { id: other })
    await until(() => expect(h.spawns()).toHaveLength(4))
    const [o1, o2] = h.spawns().slice(2)
    expect(o1.cwd).not.toBe(a.cwd)
    await h.workerCommits(o1, 'other-job.txt')
    await h.workerReports(o1, 'succeeded')
    await h.workerCommits(b, 'b.txt')
    await h.workerReports(b, 'succeeded')
    await until(() => expect(h.spawns()).toHaveLength(5))
    expect(committed(h.spawns()[4].cwd).sort()).toEqual(['a.txt', 'b.txt', 'f.txt', 'package.json'])

    await h.workerCommits(o2, 'slow.txt')
    await h.workerReports(o2, 'succeeded')
    await until(() => expect(h.spawns()).toHaveLength(6))
    expect(committed(h.spawns()[5].cwd).sort()).toEqual(['f.txt', 'other-job.txt', 'package.json', 'slow.txt'])
  })

  it.each([
    ['in a folder of its own', 2],
    ["in the Run's worktree", 1]
  ])('and what it is recorded to have changed is its own change, %s', async (_where, concurrency) => {
    const h = await rig({ tasks: 2, concurrency, chained: true, recordGit: true })
    await h.cli('jobs-run', { id: h.jobId })
    await until(() => expect(h.spawns()).toHaveLength(1))
    await h.workerCommits(h.spawns()[0], 'a.txt')
    await h.workerReports(h.spawns()[0], 'succeeded')
    await until(() => expect(h.spawns()).toHaveLength(2))
    const second = h.spawns()[1]
    const range = () => h.state().dispatches.find((d) => d.id === second.dispatchId)!.git
    await until(() => expect(range()?.base).toBeDefined())
    await h.workerCommits(second, 'b.txt')
    await h.workerReports(second, 'succeeded')
    await until(() => expect(range()?.head).toBeDefined())
    expect(gitSync(h.repo, ['diff', '--name-only', range()!.base!, range()!.head!])).toBe('b.txt')
  })

  it('and a conflict settled by an integration task is not met again when the Run is merged', async () => {
    const h = await coordinated()
    const [a, b, c] = h.state().tasks.filter((t) => t.runId === h.runId).map((t) => t.id)
    const ends = [await worked(h, a, 'a', 'same.txt', 'one'), await worked(h, b, 'b', 'same.txt', 'two')]
    const made = await h.cli('task-create', { runId: h.runId, parent: c, deps: [a, b], account: h.accountId, title: 'merge', spec: 'merge them' }, 'ses_coord')
    expect((await start(h, (made.body as { id: string }).id)).status).toBe(200)
    mergeIn(h.spawns().at(-1)!, ends)
    await h.workerReports(h.spawns().at(-1)!, 'succeeded')
    await worked(h, c, 'c', 'c.txt')
    const merged = await h.cli('run-merge', { run: h.runId })
    expect(merged.status, JSON.stringify(merged.body)).toBe(200)
    expect(committed(h.repo)).toEqual(expect.arrayContaining(['same.txt', 'c.txt']))
    expect(gitSync(h.repo, ['show', 'HEAD:same.txt'])).toBe('one')
  })

  it("and two starts in the Run's worktree at once do not merge under each other", async () => {
    const h = await rig({ tasks: 4, concurrency: 3, coordinator: true, dependsOn: [[], [], [0], [1]] })
    await h.cli('jobs-run', { id: h.jobId })
    const [a, b, c, d] = h.state().tasks.filter((t) => t.runId === h.runId).map((t) => t.id)
    await worked(h, a, 'a', 'a.txt')
    await worked(h, b, 'b', 'b.txt')
    const replies = await Promise.all([start(h, c), start(h, d)])
    expect(replies.map((r) => r.status).sort(), JSON.stringify(replies)).toEqual([200, 409])
    expect(replies.find((r) => r.status === 409)!.body).toMatchObject({ code: 'START_BUSY' })
    const root = h.state().runs.at(-1)!.worktree!
    expect(gitSync(root, ['status', '--porcelain'])).toBe('')
    expect(committed(root)).toContain(replies[0].status === 200 ? 'a.txt' : 'b.txt')
  })

  it('and a start refused over the state of the folder can be sent again with the same request id', async () => {
    const h = await rig({ tasks: 2, concurrency: 2, coordinator: true, chained: true })
    await h.cli('jobs-run', { id: h.jobId })
    const [a, b] = h.state().tasks.filter((t) => t.runId === h.runId).map((t) => t.id)
    await worked(h, a, 'a', 'a.txt')
    const root = h.state().runs.at(-1)!.worktree!
    await fs.writeFile(path.join(root, 'package.json'), 'changed')
    const send = () =>
      h.orch.call({
        cmd: 'worker-start',
        args: { task: b, agent: 'claude', account: h.accountId },
        sessionId: 'ses_coord',
        request: 'req-1',
        from: { role: 'cli', toOthers: () => {} }
      })
    const refused = await send()
    expect(refused).toMatchObject({ status: 409, body: { code: 'START_FOLDER' } })
    // English, as every answer to a command is, and with no word of a Gate: none was opened
    expect((refused.body as { error: string }).error).toMatch(/^[\x20-\x7e]+$/)
    expect((refused.body as { error: string }).error).not.toContain('Gate')
    gitSync(root, ['checkout', '--', 'package.json'])
    const again = await send()
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect(committed(root)).toContain('a.txt')
  })

  it("and a start in the project folder is told of work that is in the Run's worktree", async () => {
    const h = await rig({ tasks: 2, concurrency: 1, coordinator: true, chained: true })
    await h.cli('jobs-run', { id: h.jobId })
    const [a, b] = h.state().tasks.filter((t) => t.runId === h.runId).map((t) => t.id)
    expect((await start(h, a)).status).toBe(200)
    await h.workerCommits(h.spawns().at(-1)!, 'a.txt')
    await h.workerReports(h.spawns().at(-1)!, 'succeeded')
    const root = h.state().runs.at(-1)!.worktree!
    const r = await start(h, b, { worktree: 'current' })
    expect(r).toMatchObject({ status: 200, body: { cwd: h.repo, lacking: [{ path: root, commit: gitSync(root, ['rev-parse', 'HEAD']) }] } })
  })

  it('and not with what a failed attempt left, once another attempt succeeded', async () => {
    const h = await rig({ tasks: 2, concurrency: 2, coordinator: true, chained: true })
    await h.cli('jobs-run', { id: h.jobId })
    const [a, b] = h.state().tasks.filter((t) => t.runId === h.runId).map((t) => t.id)
    expect((await start(h, a, { worktree: 'new', name: 'try-1' })).status).toBe(200)
    const failed = h.spawns().at(-1)!
    await h.workerCommits(failed, 'same.txt', 'broken')
    await h.workerReports(failed, 'failed')
    await worked(h, a, 'try-2', 'same.txt', 'good')
    const next = await start(h, b, { worktree: 'new', name: 'next' })
    expect(next.status, JSON.stringify(next.body)).toBe(200)
    expect(gitSync(h.spawns().at(-1)!.cwd, ['show', 'HEAD:same.txt'])).toBe('good')
    await h.workerReports(h.spawns().at(-1)!, 'succeeded')
    const merged = await h.cli('run-merge', { run: h.runId })
    expect(merged.status, JSON.stringify(merged.body)).toBe(200)
    expect(gitSync(h.repo, ['show', 'HEAD:same.txt'])).toBe('good')
    expect((merged.body as { merged: string[] }).merged).not.toContain(failed.cwd)
  })
})
