// createHostChecks(checks.ts) — the Host's own validation, review, repair, lang and accounts (§5.1,
// R10, R11, R13, B3). A real PtyRegistry over a fake spawn (spawner.test.ts's pattern): the checks'
// RunManager opens its validation pty there, and the rig ends it by hand.
import { describe, it, expect, expectTypeOf, vi, afterEach } from 'vitest'
import fs, { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHostChecks, createHostChecksForTest, type HostChecks, type HostChecksDeps } from './checks'
import { PtyRegistry, type RegistryPty } from './registry'
import { killIfAlive, removeFixture, waitPidsGone } from '../core/testFixtures'
import type { HostMessage, PtyEntry } from '../core/host/protocol'
import type { OrchServerDeps } from '../core/orchestration/command'
import { applyWorkerDone, createJob, createTask, emptyState, openDispatch, startJobRun, type OrchState } from '../core/orchestration/state'
import { pickInitialLang } from '../core/i18n/locale'
import { t, type Lang } from '../core/i18n'
import { CHECK_REASON_ENV } from '../core/sandbox/checkRunner'

const NOW = '2026-09-24T00:00:00.000Z'
const unwrap = <T>(r: { ok: boolean } & Record<string, unknown>): { state: OrchState; value: T } => {
  if (!r.ok) throw new Error(`expected ok, got ${String(r.error)}`)
  return { state: r.state as OrchState, value: r.value as T }
}
const osLang = (): string => pickInitialLang(Intl.DateTimeFormat().resolvedOptions().locale)

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) {
    // An external-review test's fake agent wrote its pid here: it is waited for before the folder it runs in is removed
    let pid = 0
    try {
      pid = Number(fs.readFileSync(path.join(d, 'agent.pid'), 'utf8'))
    } catch {
      // no agent was started in this folder
    }
    await waitPidsGone([pid])
    await removeFixture(d)
  }
})

type FakePty = RegistryPty & { exit(c: number): void }
interface RigOpts {
  env?: NodeJS.ProcessEnv
  /** app-settings.json's object; null writes no file. */
  settings?: Record<string, unknown> | null
  /** app-settings.json's raw text, over `settings`. */
  settingsText?: string
  /** Codex accounts in accounts.json whose configDir holds an auth.json. acc_fake is always listed. */
  loggedIn?: string[]
  /** Whether the implementation Dispatch's session has a live pty in the registry. */
  implSessionAlive?: boolean
  /** Makes the validator's onRunExit throw (a vi.spyOn on checks._validator). */
  onRunExitThrows?: boolean
  retiring?: () => boolean
  /** The fake pty delivers its exit in a microtask right after it is spawned, before the validator has
   *  recorded the run (Task 6's early-exit buffer). */
  exitEarly?: number
  /** An open repair Dispatch on the Task whose start has not happened yet (specPath ''). */
  openRepair?: boolean
  /** A kill reaches nothing: the pty never exits (Task 14 round 2, the bounded wait). */
  killsHang?: boolean
  /** HostChecksDeps.foreignKillWaitMs. */
  foreignKillWaitMs?: number
  /** Task K: the kind the implementation attempt ran in, and HostChecksDeps.checkEnv and checkLaunch */
  sandboxKind?: 'sandbox' | 'deny-only'
  checkEnv?: (base: NodeJS.ProcessEnv, cwd: string) => { env: NodeJS.ProcessEnv; hidden: string[] }
  checkLaunch?: (a: { accountId: string; cwd: string; command: string }) => Promise<{ file: string; args: string[] | string; env: Record<string, string>; runner?: true }>
  /** HostChecksDeps.accountName (fix round 2) */
  accountName?: (accountId: string) => Promise<string | null>
  /** The Task is `reviewing` (its work done and validated), and app-settings.json registers the fake ACP agent as the reviewer
   *  chosen. `args` follow the fixture's path: its mode and flags. */
  externalReviewer?: { args: string[] }
  /** HostChecksDeps.loginPath (server runs design §5.12): the login shell's PATH */
  loginPath?: string | null
  /** The Task is `reviewing` with no reviewer registered: a review start that runs leaves a Gate or a review Dispatch. */
  reviewing?: boolean
  /** HostChecksDeps.admission: the Runtime's gate (remote short resources design §5.2). */
  admission?: HostChecksDeps['admission']
}

const fakeAgentPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'acp', '__fixtures__', 'fakeAgent.mjs')

async function rig(o: RigOpts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-checks-'))
  dirs.push(dir)
  const profileDir = path.join(dir, 'profile')
  const cwd = path.join(dir, 'proj')
  fs.mkdirSync(profileDir, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }))
  let settings = o.settings
  if (o.externalReviewer) {
    // The fake agent behind a wrapper that writes its pid first, so a test can tell the process is gone
    const wrapper = path.join(dir, 'agentWrapper.mjs')
    fs.writeFileSync(
      wrapper,
      [
        "import { writeFileSync } from 'node:fs'",
        "const i = process.argv.indexOf('--pidfile')",
        'if (i >= 0) writeFileSync(process.argv[i + 1], String(process.pid))',
        `await import(${JSON.stringify(pathToFileURL(fakeAgentPath).href)})`,
        ''
      ].join('\n')
    )
    settings = {
      ...(settings ?? {}),
      externalReviewers: [{ id: 'ext_0123abcd', name: 'Fake', command: process.execPath, args: [wrapper, ...o.externalReviewer.args, '--pidfile', path.join(dir, 'agent.pid')] }],
      reviewBy: 'ext_0123abcd'
    }
  }
  if (o.settingsText !== undefined) fs.writeFileSync(path.join(profileDir, 'app-settings.json'), o.settingsText)
  else if (settings) fs.writeFileSync(path.join(profileDir, 'app-settings.json'), JSON.stringify(settings))
  const accounts = ['acc_fake', ...(o.loggedIn ?? []).filter((id) => id !== 'acc_fake')].map((id) => {
    const configDir = path.join(dir, 'cfg', id)
    fs.mkdirSync(configDir, { recursive: true })
    if (o.loggedIn?.includes(id)) fs.writeFileSync(path.join(configDir, 'auth.json'), '{}')
    return { id, label: id, configDir, color: '#888', createdAt: NOW, provider: 'codex' }
  })
  fs.writeFileSync(path.join(profileDir, 'accounts.json'), JSON.stringify({ accounts }))

  // A Task that has reached validating: createJob → startJobRun → createTask → openDispatch → applyWorkerDone.
  const planned = unwrap<{ id: string }>(createJob(emptyState(), { objective: 'o', cwd }, NOW) as never)
  const started = unwrap<{ id: string }>(startJobRun(planned.state, planned.value.id, NOW) as never)
  const t = unwrap<{ id: string }>(
    createTask(started.state, { runId: started.value.id, title: 'T', spec: 'do it', deps: [], validateConfigIds: ['seed:npm:test'] }, NOW) as never
  )
  const d = unwrap<{ id: string }>(
    openDispatch(t.state, { taskId: t.value.id, provider: 'codex', accountId: 'acc_fake', sessionId: 'sess1', cwd, specPath: path.join(dir, 'spec.md') }, NOW) as never
  )
  let state = unwrap(applyWorkerDone(d.state, { taskId: t.value.id, dispatchId: d.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never).state
  const taskId = t.value.id
  if (state.tasks.find((x) => x.id === taskId)?.status !== 'validating') throw new Error('rig: not validating')
  if (o.sandboxKind) {
    const sandboxKind = o.sandboxKind
    state = { ...state, dispatches: state.dispatches.map((x) => (x.id === d.value.id ? { ...x, sandboxKind } : x)) }
  }
  if (o.openRepair)
    state = {
      ...state,
      dispatches: [
        ...state.dispatches,
        { id: 'dsp_rep', taskId, provider: 'codex', accountId: 'acc_fake', sessionId: 'pending:rep', cwd, specPath: '', startedAt: NOW, workerState: 'ready', retained: false, repair: 'check-failure' }
      ]
    }

  if (o.externalReviewer || o.reviewing) state = { ...state, tasks: state.tasks.map((x) => (x.id === taskId ? { ...x, status: 'reviewing' as const } : x)) }

  const logs: string[] = []
  const sent: HostMessage[] = []
  const spawned: Array<{ file: string; args: string[] | string; opts: { env: Record<string, string | undefined> }; pty: FakePty }> = []
  /** The pids a stop reached, by either of RunManager's routes: the tree kill (win32) or pty.kill(). */
  const killed: number[] = []
  /** A killed pty ends as a killed process would, with a non-zero code — a failure unless marked. */
  const endKilled = (pid: number): void => {
    killed.push(pid)
    if (o.killsHang) return
    // As a real kill does, the exit comes a little later, not inside the kill call.
    const p = spawned.find((x) => x.pty.pid === pid)?.pty
    if (p) setTimeout(() => p.exit(1), 5)
  }
  const registry = new PtyRegistry({
    spawn: (file, args, opts) => {
      let onExit: (e: { exitCode: number }) => void = () => {}
      const pty: FakePty = {
        pid: 2000 + spawned.length,
        onData: () => {},
        onExit: (cb) => { onExit = cb },
        write() {}, resize() {}, kill: () => endKilled(pty.pid), pause() {}, resume() {},
        exit: (c) => onExit({ exitCode: c })
      }
      spawned.push({ file, args, opts, pty })
      if (o.exitEarly !== undefined) {
        const code = o.exitEarly
        queueMicrotask(() => pty.exit(code))
      }
      return pty
    },
    log: (m) => logs.push(m)
  })
  if (o.implSessionAlive)
    registry.open({ id: 'impl-pty', file: 'x', args: [], opts: { cwd, cols: 80, rows: 24, env: {} }, meta: { kind: 'session', id: 'sess1', restore: {} } })
  const spawnedBefore = spawned.length

  const deps = {
    getState: () => state,
    setState: async (next: OrchState) => {
      state = next
    },
    startWorker: vi.fn(async () => ({ sessionId: 'new', cwd, specPath: '' }))
  } as unknown as OrchServerDeps
  /** HostChecksDeps.handle: the Host's command door, recording what a review sends through it. */
  const handled: Array<{ cmd: string; args: Record<string, unknown> }> = []
  const handle = vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    handled.push({ cmd, args })
    return { status: 200, body: 'accepted' as unknown }
  })

  const checks = createHostChecksForTest({
    profileDir,
    launch: { check: async () => ({ ok: true as const, env: {}, secretNames: [] }) },
    platform: process.platform,
    env: o.env ?? { PATH: process.env.PATH },
    registry,
    broadcast: (m) => sent.push(m),
    deps: () => deps,
    registeredWorktrees: () => [],
    specsDir: path.join(profileDir, 'orch', 'specs'),
    log: (m) => logs.push(m),
    now: () => NOW,
    handle,
    // Never a real taskkill: the fake pids are numbers some real process may hold.
    killRunner: (cmd) => endKilled(Number(cmd.args[cmd.args.indexOf('/pid') + 1])),
    ...(o.foreignKillWaitMs !== undefined ? { foreignKillWaitMs: o.foreignKillWaitMs } : {}),
    ...(o.checkEnv ? { checkEnv: o.checkEnv } : {}),
    ...(o.checkLaunch ? { checkLaunch: o.checkLaunch } : {}),
    ...(o.accountName ? { accountName: o.accountName } : {}),
    ...(o.loginPath !== undefined ? { loginPath: { current: () => o.loginPath ?? null } } : {}),
    ...(o.admission ? { admission: o.admission } : {}),
    ...(o.retiring ? { retiring: o.retiring } : {})
  })
  if (o.onRunExitThrows)
    vi.spyOn(checks._validator, 'onRunExit').mockImplementation(() => {
      throw new Error('boom')
    })

  const ours = () => spawned.slice(spawnedBefore)
  /** A run pty another process's RunManager opened in this registry: the app's, which outlives it. */
  /** `projectPath` is the folder the app's validator started it for: the Task's own by default, null
   *  for none (a run whose note does not say). */
  const openForeignRun = (id: string, validation: boolean, projectPath: string | null = cwd, startedAt?: number): { ptyId: string; pid: number } => {
    const ptyId = `app-${id}`
    registry.open({
      id: ptyId,
      file: 'x',
      args: [],
      opts: { cwd, cols: 80, rows: 24, env: {} },
      meta: { kind: 'run', id, restore: { ...(projectPath === null ? {} : { projectPath }), ...(validation ? { validation: true } : {}), ...(startedAt === undefined ? {} : { startedAt }) } }
    })
    return { ptyId, pid: spawned.at(-1)!.pty.pid }
  }
  return {
    checks,
    taskId,
    cwd,
    dir,
    logs,
    registry,
    openForeignRun,
    handled,
    /** The external reviews' open Dispatches. */
    externalDispatches: () => state.dispatches.filter((x) => x.externalReviewer !== undefined),
    /** Adds an open external review Dispatch no process of this Host owns (a gone app's). */
    addForeignExternalReview: (id: string) => {
      state = {
        ...state,
        dispatches: [
          ...state.dispatches,
          { id, taskId, provider: 'codex', accountId: '', sessionId: `acp:${id.slice(-8)}`, cwd, specPath: '', startedAt: NOW, workerState: 'ready', retained: false, externalReviewer: { id: 'ext_0123abcd', name: 'Fake' } }
        ]
      }
    },
    /** Adds an open external agent work Dispatch for the rig's Task (Phase 5 A1), as external-work-start opens it. */
    addExternalWork: (id: string) => {
      state = {
        ...state,
        tasks: state.tasks.map((x) => (x.id === taskId ? { ...x, status: 'dispatched' as const, externalAgentId: 'ext_0123abcd' } : x)),
        dispatches: [
          ...state.dispatches,
          { id, taskId, provider: 'claude', accountId: '', sessionId: `acp:work-${id.slice(-8)}`, cwd, specPath: '', startedAt: NOW, workerState: 'ready', retained: false, externalAgent: { id: 'ext_0123abcd', name: '' } }
        ]
      }
    },
    dispatches: () => state.dispatches,
    /** Whether a review start ran to its end for the rig's Task: it opened a review Dispatch or put the Task to a person. */
    reviewStartRan: () => state.gates.some((g) => g.taskId === taskId) || state.dispatches.some((x) => x.taskId === taskId && x.review !== undefined),
    /** Changes the state behind the checks' back, as another flow's commit would. */
    change: (f: (s: OrchState) => OrchState) => {
      state = f(state)
    },
    startWorker: (deps as unknown as { startWorker: ReturnType<typeof vi.fn> }).startWorker,
    task: () => state.tasks.find((x) => x.id === taskId)!,
    opened: (): PtyEntry[] => sent.flatMap((m) => (m.t === 'pty-opened' ? [m.entry] : [])),
    exitLast: (code: number) => ours().at(-1)!.pty.exit(code),
    /** The state with no Dispatch at all: a Task whose folder cannot be told. */
    dropDispatches: () => {
      state = { ...state, dispatches: [] }
    },
    killed: () => killed,
    lastPid: () => ours().at(-1)!.pty.pid,
    spawnedEnv: () => ours().at(-1)?.opts.env as Record<string, string | undefined>,
    spawnedLaunch: () => {
      const last = ours().at(-1)
      return last ? { file: last.file, args: last.args } : undefined
    }
  }
}

describe('createHostChecks', () => {
  // Review m3: the seam is in createHostChecksForTest's type only; the wiring's type is HostChecks.
  it('answers HostChecks, with no test seam in its type', () => {
    expectTypeOf<ReturnType<typeof createHostChecks>>().toEqualTypeOf<HostChecks>()
  })

  it('runs a validation in the Host’s registry, announced as a run pty with validation: true (§5.1)', async () => {
    const h = await rig()
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.opened()).toHaveLength(1))
    expect(h.opened()[0].meta).toMatchObject({ kind: 'run', restore: { validation: true } })
    h.exitLast(0)
    await vi.waitFor(() => expect(h.task().status).toBe('completed'))
  })

  // Review Focus 5, R11.
  it('starts the validation from the Host’s env minus HOST_ONLY_ENV', async () => {
    const h = await rig({ env: { PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: '1', ASTERA_HOST_PROFILE_DIR: 'x', KEEP_ME: 'y' } })
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.spawnedEnv()).toBeDefined())
    expect(h.spawnedEnv()).toMatchObject({ KEEP_ME: 'y' })
    expect(h.spawnedEnv().ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(h.spawnedEnv().ASTERA_HOST_PROFILE_DIR).toBeUndefined()
  })

  // Server runs design §5.12: a server Job's check runs the command the way ▶ does, so a tool nvm installed is found
  it('starts the validation from the login shell PATH first, the Host’s own after it', async () => {
    const h = await rig({ env: { PATH: '/usr/bin:/bin', KEEP_ME: 'y' }, loginPath: '/home/u/.nvm/bin:/usr/bin' })
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.spawnedEnv()).toBeDefined())
    // (the cache answers null on win32, so a Windows Host keeps its own PATH: loginPath.test.ts)
    expect(h.spawnedEnv().PATH).toBe('/home/u/.nvm/bin:/usr/bin:/bin')
    expect(h.spawnedEnv()).toMatchObject({ KEEP_ME: 'y' })
  })

  // Task K (the person's Q5): every check starts without what the Credentials list hides there, from the Host's own
  // environment as before
  it('starts every validation from the Host’s env with the Credentials list’s hiding for its folder', async () => {
    const h = await rig({
      env: { PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: '1', SECRET_TOKEN: 's' },
      checkEnv: (base, cwd) => {
        const { SECRET_TOKEN: _hidden, ...rest } = base
        return { env: { ...rest, HIDDEN_IN: cwd }, hidden: ['SECRET_TOKEN'] }
      }
    })
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.spawnedEnv()).toBeDefined())
    expect(h.spawnedEnv()).toMatchObject({ HIDDEN_IN: h.cwd })
    expect(h.spawnedEnv().SECRET_TOKEN).toBeUndefined()
    expect(h.spawnedEnv().ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  // Task K: a check of a Task whose worker ran sandboxed starts as the spawner's session manager builds it, for the
  // attempt's account in its folder; one that cannot be built is a question, and nothing opens
  it('starts a sandboxed Task’s check as the session manager launches it, as the attempt’s account', async () => {
    const asked: Array<{ accountId: string; cwd: string; command: string }> = []
    const h = await rig({
      sandboxKind: 'sandbox',
      checkLaunch: async (a) => (asked.push(a), { file: 'codex', args: ['sandbox', '--', 'sh', '-c', a.command], env: { BOXED: '1' } })
    })
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.opened()).toHaveLength(1))
    expect(asked).toEqual([{ accountId: 'acc_fake', cwd: h.cwd, command: expect.stringContaining('run test') }])
    expect(h.spawnedLaunch()).toEqual({ file: 'codex', args: ['sandbox', '--', 'sh', '-c', asked[0].command] })
    expect(h.spawnedEnv()).toMatchObject({ BOXED: '1' })
    // Fix round 4 (R1): `codex sandbox` straight in its pty is not named the runner's reason file; a launch through the
    // runner is
    expect(h.spawnedEnv()).not.toHaveProperty(CHECK_REASON_ENV)
    const viaRunner = await rig({ sandboxKind: 'sandbox', checkLaunch: async () => ({ file: 'astera-host.exe', args: ['sandbox-check.js', '--codex', 'codex.exe'], env: {}, runner: true }) })
    viaRunner.checks.startValidation({ taskId: viaRunner.taskId, cwd: viaRunner.cwd })
    await vi.waitFor(() => expect(viaRunner.opened()).toHaveLength(1))
    expect(viaRunner.spawnedEnv()[CHECK_REASON_ENV]).toMatch(/failed-[\w-]+\.txt$/)
    const refused = await rig({ sandboxKind: 'sandbox', checkLaunch: async () => Promise.reject(new Error('SANDBOX_UNAVAILABLE: runtime-missing claude')) })
    refused.checks.startValidation({ taskId: refused.taskId, cwd: refused.cwd })
    await vi.waitFor(() => expect(refused.task().status).toBe('blocked'))
    expect(refused.opened()).toHaveLength(0)
  })

  // Fix round 2: the question a refusal opens says it in a check's words, naming the account by its name
  it('words a sandbox refusal for the check’s question, naming the attempt’s account', async () => {
    const h = await rig({
      sandboxKind: 'sandbox',
      checkLaunch: async () => Promise.reject(new Error('SANDBOX_UNAVAILABLE: windows-setup codex acc_fake')),
      accountName: async (id) => (id === 'acc_fake' ? 'Work' : null)
    })
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.task().status).toBe('blocked'))
    expect(h.task().checks?.[0]?.summary).toBe(t(osLang() as Lang, 'jobs.checks.sandbox.windowsSetup', { account: 'Work' }))
  })

  it('a cwd outside the Host’s guard is a Gate, and no pty opens (R10)', async () => {
    const h = await rig()
    h.checks.startValidation({ taskId: h.taskId, cwd: path.join(os.tmpdir(), 'elsewhere') })
    await vi.waitFor(() => expect(h.task().status).toBe('blocked'))
    expect(h.opened()).toHaveLength(0)
  })

  // Task 14 round 2: the validation run the app's validator started lives on in this registry after
  // the app has gone, with nobody to settle it and no timeout. The Host kills it, waits for its exit
  // (which records nothing), and only then may its own check start in that folder.
  it('stopForeignValidations kills the app’s leftover validation run, waits for its exit, and records nothing', async () => {
    const h = await rig()
    const foreign = h.openForeignRun('run_app_1', true)
    const n = await h.checks.stopForeignValidations()
    expect(n).toBe(1)
    expect(h.killed()).toEqual([foreign.pid])
    // Resolved only after the exit, so the folder is free when the sweep runs.
    expect(h.registry.exitCodeOf(foreign.ptyId)).not.toBeNull()
    expect(h.task().status).toBe('validating')
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.opened()).toHaveLength(1))
    const liveChecks = h.registry
      .list()
      .filter((e) => e.alive && e.meta?.kind === 'run' && (e.meta.restore as { validation?: boolean }).validation === true)
    expect(liveChecks).toHaveLength(1)
  })

  // The tidy's review: a relaunched app attached within the grace; its own runs are spared.
  it('stopForeignValidations with startedBefore kills only the runs started before it', async () => {
    const h = await rig()
    const old = h.openForeignRun('run_app_old', true, h.cwd, 1_000)
    const unsaid = h.openForeignRun('run_app_unsaid', true, h.cwd)
    const fresh = h.openForeignRun('run_app_new', true, h.cwd, 5_000)
    expect(await h.checks.stopForeignValidations({ startedBefore: 5_000 })).toBe(2)
    expect(h.killed().sort()).toEqual([old.pid, unsaid.pid].sort())
    expect(h.registry.exitCodeOf(fresh.ptyId)).toBeNull()
  })

  it('stopForeignValidations never touches an ordinary run, nor one of its own', async () => {
    const h = await rig()
    const ordinary = h.openForeignRun('run_app_play', false)
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.opened()).toHaveLength(1))
    expect(await h.checks.stopForeignValidations()).toBe(0)
    expect(h.killed()).toEqual([])
    expect(h.registry.exitCodeOf(ordinary.ptyId)).toBeNull()
  })

  it('stopForeignValidations gives up waiting after its bound when a killed pty never exits', async () => {
    const h = await rig({ killsHang: true, foreignKillWaitMs: 50 })
    const foreign = h.openForeignRun('run_app_hung', true)
    const started = Date.now()
    expect(await h.checks.stopForeignValidations()).toBe(1)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(h.killed()).toEqual([foreign.pid])
    expect(h.logs.join('\n')).toMatch(/did not exit/)
  })

  // validation-stop's body (Task 10): the mark and the kill, in that order, so the exit the kill
  // causes is read as stopped. Only marking would leave the check running until it ended by itself.
  it('stopValidation marks a validation run stopped and kills its pty, so the Task ends not proven, and answers false for any other run id', async () => {
    const h = await rig()
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.opened()).toHaveLength(1))
    expect(h.checks.stopValidation('not-a-run')).toBe(false)
    expect(h.killed()).toEqual([])
    expect(h.checks.stopValidation(h.opened()[0].meta!.id)).toBe(true)
    expect(h.killed()).toEqual([h.lastPid()])
    // Not proven: the killed run's exit is a Gate for a person, not a failed check (review m6).
    await vi.waitFor(() => expect(h.task().status).toBe('blocked'))
    expect(h.task().consecutiveFailures).toBe(0)
    expect(h.task().checks ?? []).toEqual([])
  })

  it('a validation pty that ends with no exit code is recorded as exit 1, as the app records it (review m5)', async () => {
    const h = await rig()
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.opened()).toHaveLength(1))
    h.exitLast(undefined as unknown as number)
    await vi.waitFor(() => expect(h.task().status).toBe('failed'))
    expect(h.task().checks?.[0]).toMatchObject({ exitCode: 1 })
  })

  // Task 6's early-exit buffer, reached through the Host's registry and pty factory.
  it('an exit that lands before the validator has recorded the run still settles it', async () => {
    const h = await rig({ exitEarly: 0 })
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.task().status).toBe('completed'))
  })

  it('lang comes from app-settings.json, else from the OS locale through pickInitialLang, else en for a damaged file (R13)', async () => {
    const h = await rig({ settings: { lang: 'ko' } })
    expect(await h.checks.lang()).toBe('ko')
    const damaged = await rig({ settingsText: '{ nope' })
    expect(await damaged.checks.lang()).toBe('en')
    const none = await rig({ settings: null })
    expect(await none.checks.lang()).toBe(osLang())
    const unknown = await rig({ settings: { lang: 'xx' } })
    expect(await unknown.checks.lang()).toBe(osLang())
  })

  it('lang rides out a busy read during the app’s rename instead of speaking en (review m2)', async () => {
    const h = await rig({ settings: { lang: 'ko' } })
    const real = fsp.readFile
    let busy = 1
    const spy = vi.spyOn(fsp, 'readFile').mockImplementation((async (...args: Parameters<typeof real>) => {
      if (busy-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
      return real(...args)
    }) as typeof real)
    try {
      expect(await h.checks.lang()).toBe('ko')
    } finally {
      spy.mockRestore()
    }
  })

  it('langNow answers synchronously: the OS locale before any read, then what lang() last read (B3)', async () => {
    const h = await rig({ settings: { lang: 'ko' } })
    expect(h.checks.langNow()).toBe(osLang())
    await h.checks.lang()
    expect(h.checks.langNow()).toBe('ko')
  })

  it('accounts and loginStatus read accounts.json and the provider probe (B3)', async () => {
    const h = await rig({ loggedIn: ['acc_fake'] })
    expect((await h.checks.accounts()).map((a) => a.id)).toContain('acc_fake')
    expect(await h.checks.loginStatus('acc_fake')).toBe(true)
    expect(await h.checks.loginStatus('nobody')).toBe(false)
    const out = await rig()
    expect(await out.checks.loginStatus('acc_fake')).toBe(false)
  })

  it('repairTargetFor asks the Host’s registry which sessions are alive', async () => {
    const h = await rig({ implSessionAlive: false })
    expect(h.checks.repairTargetFor(h.taskId)).toMatchObject({ kind: 'fresh' }) // C3: repair.ts's kinds are 'same-session' | 'fresh'
    const live = await rig({ implSessionAlive: true })
    expect(live.checks.repairTargetFor(live.taskId)).toMatchObject({ kind: 'same-session', sessionId: 'sess1' })
  })

  // C11: the run-pty exit handler is isolated.
  it('an exit handler that throws is logged and costs the registry’s other listeners nothing', async () => {
    const h = await rig({ onRunExitThrows: true })
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    await vi.waitFor(() => expect(h.opened()).toHaveLength(1))
    expect(() => h.exitLast(0)).not.toThrow()
    expect(h.logs.join('\n')).toMatch(/validation exit could not be handled/)
    expect(h.logs.join('\n')).not.toMatch(/listener threw/)
  })
})

// Review of Task 12, m1: one repair Dispatch, one start. performRepair re-reads the Dispatch only before
// its startWorker, so two starts that overlap (the validator's and the driver's handover belt) would
// both spawn: two agents in one worktree, and the second patch orphans the first session.
describe('createHostChecks — one start per repair Dispatch', () => {
  it('starts a repair Dispatch once when two starts of it overlap, and again once the first has settled', async () => {
    const h = await rig({ openRepair: true })
    h.checks.startRepair({ dispatchId: 'dsp_rep' })
    h.checks.startRepair({ dispatchId: 'dsp_rep' })
    await vi.waitFor(() => expect(h.startWorker).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 30))
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    expect(h.logs.join('\n')).toMatch(/already being started/)
    // Released when it settles: the fake answers specPath '', so the Dispatch still reads as unstarted.
    h.checks.startRepair({ dispatchId: 'dsp_rep' })
    await vi.waitFor(() => expect(h.startWorker).toHaveBeenCalledTimes(2))
  })
})

// Remote short resources design §5.2 (5): on a computer used as a remote a repair's worker and a reviewer wait while
// the disk or the memory is short. The limit never holds them: they finish a Task that is already counted.
describe('createHostChecks — the Runtime’s gate', () => {
  const HOLDS = {
    memory: { why: 'memory' as const, total: 16, available: 0.5, keepPercent: 5 },
    disk: { why: 'disk' as const, free: 3, keep: 5 }
  }
  const gate = (first: 'memory' | 'disk' | 'limit' | null) => {
    const box = { hold: first, throws: false }
    const noted: string[] = []
    const asked: Array<{ shortageOnly?: boolean; taskId?: string } | undefined> = []
    const admission = {
      ask: async (o?: { shortageOnly?: boolean; taskId?: string }) => {
        asked.push(o)
        if (box.throws) throw new Error('statfs failed')
        if (box.hold === null) return { ok: true as const, room: 6 }
        if (box.hold === 'limit') return o?.shortageOnly ? { ok: true as const, room: Infinity } : { ok: false as const, hold: { why: 'limit' as const, limit: 1, open: 1 } }
        return { ok: false as const, hold: HOLDS[box.hold] }
      },
      note: (id: string, kind: string) => void noted.push(`+${kind}:${id}`),
      clear: (id: string) => void noted.push(`-${id}`)
    }
    return { box, noted, asked, admission }
  }
  const repairOf = (h: { dispatches(): Array<{ id: string; endedAt?: string; specPath: string }> }) => h.dispatches().find((x) => x.id === 'dsp_rep')

  it('a repair under a memory hold starts no worker and keeps its Dispatch open, and retryHeld starts it once the gate admits, exactly once', async () => {
    const g = gate('memory')
    const h = await rig({ openRepair: true, admission: () => g.admission })
    h.checks.startRepair({ dispatchId: 'dsp_rep' })
    await vi.waitFor(() => expect(g.noted).toEqual([`+check:${h.taskId}`]))
    expect(h.startWorker).not.toHaveBeenCalled()
    expect(repairOf(h)).toMatchObject({ specPath: '' })
    expect(repairOf(h)?.endedAt).toBeUndefined()
    expect(h.task().status).toBe('validating')
    await h.checks.retryHeld()
    expect(h.startWorker).not.toHaveBeenCalled()
    g.box.hold = null
    await Promise.all([h.checks.retryHeld(), h.checks.retryHeld()])
    await h.checks.retryHeld()
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    expect(g.noted.at(-1)).toBe(`-${h.taskId}`)
    // Noted again while it stays held, which is one note, and taken off once, when it starts
    expect(g.noted.filter((n) => n.startsWith('-'))).toHaveLength(1)
  })

  it('says a held repair waits once in the log, not at every retry', async () => {
    const g = gate('disk')
    const h = await rig({ openRepair: true, admission: () => g.admission })
    h.checks.startRepair({ dispatchId: 'dsp_rep' })
    await vi.waitFor(() => expect(g.noted).toHaveLength(1))
    await h.checks.retryHeld()
    await h.checks.retryHeld()
    expect(h.logs.filter((m) => /dsp_rep.*waits/.test(m))).toHaveLength(1)
  })

  it('a held repair whose Dispatch was closed meanwhile is dropped, and nothing is noted for it again', async () => {
    const g = gate('disk')
    const h = await rig({ openRepair: true, admission: () => g.admission })
    h.checks.startRepair({ dispatchId: 'dsp_rep' })
    await vi.waitFor(() => expect(g.noted).toHaveLength(1))
    h.change((s) => ({ ...s, dispatches: s.dispatches.map((x) => (x.id === 'dsp_rep' ? { ...x, endedAt: NOW, closedBy: 'stop' as const } : x)) }))
    await h.checks.retryHeld()
    await h.checks.retryHeld()
    expect(g.noted).toEqual([`+check:${h.taskId}`, `-${h.taskId}`])
    expect(h.startWorker).not.toHaveBeenCalled()
  })

  it('a review under a disk hold opens nothing, its Task counts as being checked, and retryHeld starts it once the gate admits', async () => {
    const g = gate('disk')
    const h = await rig({ reviewing: true, admission: () => g.admission })
    h.checks.startReview({ taskId: h.taskId })
    await vi.waitFor(() => expect(g.noted).toEqual([`+check:${h.taskId}`]))
    expect(h.reviewStartRan()).toBe(false)
    expect(h.checks.checking(h.taskId)).toBe(true)
    await h.checks.retryHeld()
    expect(h.reviewStartRan()).toBe(false)
    expect(h.checks.checking(h.taskId)).toBe(true)
    g.box.hold = null
    await h.checks.retryHeld()
    expect(h.reviewStartRan()).toBe(true)
    expect(h.checks.checking(h.taskId)).toBe(false)
    expect(g.noted.at(-1)).toBe(`-${h.taskId}`)
    const before = h.dispatches().length
    await h.checks.retryHeld()
    expect(h.dispatches()).toHaveLength(before)
  })

  it('a held review whose Task is no longer waiting for one is dropped', async () => {
    const g = gate('memory')
    const h = await rig({ reviewing: true, admission: () => g.admission })
    h.checks.startReview({ taskId: h.taskId })
    await vi.waitFor(() => expect(g.noted).toHaveLength(1))
    h.change((s) => ({ ...s, tasks: s.tasks.map((x) => (x.id === h.taskId ? { ...x, status: 'failed' as const } : x)) }))
    await h.checks.retryHeld()
    expect(h.checks.checking(h.taskId)).toBe(false)
    expect(g.noted).toEqual([`+check:${h.taskId}`, `-${h.taskId}`])
  })

  it('with the limit reached and no shortage both start at once: they are asked about a shortage only', async () => {
    const g = gate('limit')
    const h = await rig({ openRepair: true, admission: () => g.admission })
    h.checks.startRepair({ dispatchId: 'dsp_rep' })
    await vi.waitFor(() => expect(h.startWorker).toHaveBeenCalledTimes(1))
    const r = await rig({ reviewing: true, admission: () => g.admission })
    r.checks.startReview({ taskId: r.taskId })
    await vi.waitFor(() => expect(r.reviewStartRan()).toBe(true))
    expect(g.asked.length).toBeGreaterThanOrEqual(2)
    expect(g.asked.every((o) => o?.shortageOnly === true)).toBe(true)
    // And of their own Task, which may be work whose computer went away
    expect(new Set(g.asked.map((o) => o?.taskId))).toEqual(new Set([h.taskId, r.taskId]))
    expect(g.noted).toEqual([])
  })

  it('a gate that throws, and a Host with none, hold nothing back', async () => {
    const g = gate('disk')
    g.box.throws = true
    const h = await rig({ openRepair: true, admission: () => g.admission })
    h.checks.startRepair({ dispatchId: 'dsp_rep' })
    await vi.waitFor(() => expect(h.startWorker).toHaveBeenCalledTimes(1))
    const none = await rig({ openRepair: true, admission: () => null })
    none.checks.startRepair({ dispatchId: 'dsp_rep' })
    await vi.waitFor(() => expect(none.startWorker).toHaveBeenCalledTimes(1))
    await none.checks.retryHeld()
    expect(none.startWorker).toHaveBeenCalledTimes(1)
  })
})

// The final review of S4+S5, I1: the driver gates a Task left validating or reviewing only when none of
// this Host's checks holds it. `checking` is that answer.
describe('createHostChecks — recheck', () => {
  const completed = async (o: RigOpts = {}) => {
    const h = await rig(o)
    h.change((s) => ({ ...s, tasks: s.tasks.map((x) => (x.id === h.taskId ? { ...x, status: 'completed' as const, checks: [] } : x)) }))
    return h
  }

  it('marks the Task and starts its checks in one turn, and the results leave it completed', async () => {
    const h = await completed()
    const asked = h.checks.recheck({ taskId: h.taskId })
    expect(h.task().recheck).toEqual({ at: NOW })
    expect(await asked).toEqual({ ok: true })
    await vi.waitFor(() => expect(h.opened()).toHaveLength(1))
    expect(h.opened()[0].meta).toMatchObject({ kind: 'run', restore: { validation: true, projectPath: h.cwd } })
    h.exitLast(1)
    await vi.waitFor(() => expect(h.task()).not.toHaveProperty('recheck'))
    expect(h.task()).toMatchObject({ status: 'completed', checks: [{ status: 'failed' }] })
  })

  it('refuses a second one while the first runs, and starts nothing', async () => {
    const h = await completed()
    await h.checks.recheck({ taskId: h.taskId })
    await vi.waitFor(() => expect(h.opened()).toHaveLength(1))
    expect(await h.checks.recheck({ taskId: h.taskId })).toMatchObject({ ok: false, error: expect.any(String), why: 'busy' })
    h.exitLast(0)
    await vi.waitFor(() => expect(h.task()).not.toHaveProperty('recheck'))
    expect(h.opened()).toHaveLength(1)
  })

  it('begins none while the Host leaves: the next one would only drop it', async () => {
    const h = await completed({ retiring: () => true })
    expect(await h.checks.recheck({ taskId: h.taskId })).toMatchObject({ ok: false })
    expect(h.task()).not.toHaveProperty('recheck')
  })
})

describe('createHostChecks — checking (final review I1)', () => {
  it('holds a Task from its validation start until the check settles', async () => {
    const h = await rig()
    expect(h.checks.checking(h.taskId)).toBe(false)
    h.checks.startValidation({ taskId: h.taskId, cwd: h.cwd })
    expect(h.checks.checking(h.taskId)).toBe(true) // queued, before the pty opens
    await vi.waitFor(() => expect(h.opened()).toHaveLength(1))
    expect(h.checks.checking(h.taskId)).toBe(true)
    h.exitLast(0)
    await vi.waitFor(() => expect(h.task().status).toBe('completed'))
    await vi.waitFor(() => expect(h.checks.checking(h.taskId)).toBe(false))
  })

  // S4+S5 tidy, item 2: narrowed to the folder, cautious where the run does not say its folder.
  it('does not hold a Task in another folder while a gone app’s validation run lives elsewhere', async () => {
    const h = await rig()
    h.openForeignRun('run_app_other', true, path.join(path.dirname(h.cwd), 'other-proj'))
    expect(h.checks.checking(h.taskId)).toBe(false)
  })

  it('holds the Task in the run’s folder however the path is spelled, and any Task when the run names no folder', async () => {
    const h = await rig()
    const same = h.openForeignRun('run_app_same', true, h.cwd + path.sep)
    expect(h.checks.checking(h.taskId)).toBe(true)
    h.registry.kill(same.ptyId)
    await vi.waitFor(() => expect(h.checks.checking(h.taskId)).toBe(false))
    h.openForeignRun('run_app_unsaid', true, null)
    expect(h.checks.checking(h.taskId)).toBe(true)
  })

  it('holds a Task with no Dispatch while any gone app’s validation run lives, whatever its folder', async () => {
    const h = await rig()
    h.dropDispatches()
    h.openForeignRun('run_app_other', true, path.join(path.dirname(h.cwd), 'other-proj'))
    expect(h.checks.checking(h.taskId)).toBe(true)
  })

  it('holds its Task while a gone app’s validation run is still alive in its folder', async () => {
    const h = await rig()
    const foreign = h.openForeignRun('run_app_1', true)
    expect(h.checks.checking(h.taskId)).toBe(true)
    h.registry.kill(foreign.ptyId)
    await vi.waitFor(() => expect(h.checks.checking(h.taskId)).toBe(false))
  })

  it('does not count a person’s ordinary run', async () => {
    const h = await rig()
    h.openForeignRun('run_app_play', false)
    expect(h.checks.checking(h.taskId)).toBe(false)
  })

  it('holds a Task while its review start is in flight', async () => {
    const h = await rig()
    h.checks.startReview({ taskId: h.taskId })
    expect(h.checks.checking(h.taskId)).toBe(true)
    await vi.waitFor(() => expect(h.checks.checking(h.taskId)).toBe(false))
  })
})

// External reviewers (design 3.5 and 3.6): the Host runs the chosen agent itself and answers through its own door.
describe('createHostChecks, external reviews', () => {
  const WAIT = { timeout: 20_000, interval: 20 }
  /** The final message of an approving verdict: prose, then the fenced block. */
  const APPROVED = ['Looks good.', '', '```json', '{ "outcome": "approved", "summary": "all good", "issues": [] }', '```'].join('\n')
  const pidOf = (h: { dir: string }): number => Number(fs.readFileSync(path.join(h.dir, 'agent.pid'), 'utf8'))
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  it('runs the chosen agent on startReview and settles the Task through the Host door, with no app', async () => {
    const h = await rig({ externalReviewer: { args: ['approve', '--message', APPROVED] } })
    h.checks.startReview({ taskId: h.taskId })
    await vi.waitFor(() => expect(h.handled).toHaveLength(1), WAIT)
    expect(h.handled[0].cmd).toBe('send')
    expect(h.handled[0].args).toMatchObject({ type: 'worker_done', taskId: h.taskId, outcome: 'succeeded' })
    const d = h.externalDispatches()
    expect(d).toHaveLength(1)
    expect(h.handled[0].args.dispatchId).toBe(d[0].id)
    expect(d[0].sessionId).toMatch(/^acp:[0-9a-f]{8}$/)
    // The review ends its agent; the folder is not removed under a live process
    await vi.waitFor(() => expect(alive(pidOf(h))).toBe(false), { timeout: 20_000, interval: 50 })
  }, 30_000)

  it('starts nothing when no reviewer is chosen', async () => {
    const h = await rig({ settings: { orchAlwaysOnMigrated: true } })
    h.checks.startReview({ taskId: h.taskId })
    await vi.waitFor(() => expect(h.checks.checking(h.taskId)).toBe(false))
    expect(h.externalDispatches()).toHaveLength(0)
    expect(h.handled).toHaveLength(0)
  })

  it('closeOrphanedExternalReviews closes a foreign open external Dispatch and leaves the Host own', async () => {
    const h = await rig({ externalReviewer: { args: ['hang-prompt'] } })
    h.checks.startReview({ taskId: h.taskId })
    await vi.waitFor(() => expect(h.externalDispatches()).toHaveLength(1), WAIT)
    await vi.waitFor(() => expect(fs.existsSync(path.join(h.dir, 'agent.pid'))).toBe(true), WAIT)
    const pid = pidOf(h)
    try {
      const own = h.externalDispatches()[0].id
      h.addForeignExternalReview('dsp_foreign01')
      await h.checks.closeOrphanedExternalReviews()
      const byId = (id: string) => h.dispatches().find((x) => x.id === id)!
      expect(byId('dsp_foreign01').endedAt).toBeDefined()
      expect(byId('dsp_foreign01').outcome).toBeUndefined()
      expect(byId(own).endedAt).toBeUndefined()
      // a filter older than a Dispatch's start leaves it open
      h.addForeignExternalReview('dsp_foreign02')
      await h.checks.closeOrphanedExternalReviews({ startedBefore: Date.parse(NOW) })
      expect(byId('dsp_foreign02').endedAt).toBeUndefined()
    } finally {
      h.checks.dispose()
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 20_000, interval: 50 }).catch(() => {
        killIfAlive(pid)
      })
    }
  }, 40_000)

  // Phase 5 A1: the Host runs an external agent's work beside its reviews
  it('startExternalWork runs the registered agent on its Dispatch and reports its turn through the Host door', async () => {
    const h = await rig({ externalReviewer: { args: ['approve', '--message', 'Done here.'] } })
    h.addExternalWork('dsp_work0001')
    h.checks.startExternalWork({ dispatchId: 'dsp_work0001' })
    await vi.waitFor(() => expect(h.handled).toHaveLength(1), WAIT)
    expect(h.handled[0]).toMatchObject({ cmd: 'send', args: { type: 'worker_done', dispatchId: 'dsp_work0001', outcome: 'succeeded', subject: 'Done here.' } })
    expect(h.dispatches().find((x) => x.id === 'dsp_work0001')!.externalAgent).toEqual({ id: 'ext_0123abcd', name: 'Fake' })
    await vi.waitFor(() => expect(alive(pidOf(h))).toBe(false), { timeout: 20_000, interval: 50 })
  }, 30_000)

  it('closeOrphanedExternalReviews leaves the external work the Host runs open', async () => {
    const h = await rig({ externalReviewer: { args: ['hang-prompt'] } })
    h.addExternalWork('dsp_work0002')
    h.checks.startExternalWork({ dispatchId: 'dsp_work0002' })
    await vi.waitFor(() => expect(fs.existsSync(path.join(h.dir, 'agent.pid'))).toBe(true), WAIT)
    const pid = pidOf(h)
    try {
      await h.checks.closeOrphanedExternalReviews()
      expect(h.dispatches().find((x) => x.id === 'dsp_work0002')!.endedAt).toBeUndefined()
    } finally {
      h.checks.dispose()
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 20_000, interval: 50 }).catch(() => {
        killIfAlive(pid)
      })
    }
  }, 40_000)

  it('dispose kills a running review and commits nothing', async () => {
    const h = await rig({ externalReviewer: { args: ['hang-prompt'] } })
    h.checks.startReview({ taskId: h.taskId })
    await vi.waitFor(() => expect(fs.existsSync(path.join(h.dir, 'agent.pid'))).toBe(true), WAIT)
    const pid = pidOf(h)
    await vi.waitFor(() => expect(h.externalDispatches()).toHaveLength(1), WAIT)
    const before = JSON.stringify(h.dispatches())
    const status = h.task().status
    try {
      h.checks.dispose()
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 20_000, interval: 50 })
      await new Promise((r) => setTimeout(r, 150))
      expect(JSON.stringify(h.dispatches())).toBe(before)
      expect(h.task().status).toBe(status)
      expect(h.handled).toHaveLength(0)
    } finally {
      killIfAlive(pid)
    }
  }, 40_000)
})
