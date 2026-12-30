import { hookEventsDirIn, hookEventsFileIn } from '../core/hooks/sessionState'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostSpawner, enforceWarm, type HostSpawnerDeps } from './spawner'
import { RepairNeeded } from '../core/settings/repairNeeded'
import { leftNothingBehind, wasRefusedBeforeActing } from '../core/host/orchProtocol'
import { PtyRegistry, type RegistryPty } from './registry'
import type { HostMessage } from '../core/host/protocol'
import { HOST_ONLY_ENV } from '../core/host/spawn'
import { createJob, createTask, emptyState, openDispatch, startJobRun, type OrchState } from '../core/orchestration/state'
import { SessionManager } from '../core/sessions/manager'
import { writeExtensionRegistry } from '../core/extensions/registry'
import { writeAgentProfiles } from '../core/agentProfiles/store'
import { STARTER_POLICY, writeAuditPolicy } from '../core/audit/policy'
import type { AgentProfile } from '../core/agentProfiles/types'
import { StatusLineManager } from '../core/sessions/statusline'
import { makeDescriptors } from '../core/providers/descriptor'
import type { PromptWriteEvent } from '../core/orchestration/exec/coordinator'
import { ENTER_QUIET_MS } from '../core/sessions/sessionDriver'
import { gitLayoutOf } from '../core/sandbox/gitLayout'
import { codexExcludesFileOf } from '../core/sandbox/gitExcludes'
import { namedPathFor, updaterCacheDir } from '../core/sandbox/locations'
import { codexWritableFolders } from '../core/sandbox/prepared'
import { CHECK_STARTED_MARK, CODEX_CHECK_FLAG } from '../core/sandbox/checkRunner'
import { cliVersionProbe } from '../core/sessions/cliVersion'

const NOW = '2026-09-24T00:00:00.000Z'
let dir: string
let profile: string
let repo: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-spawner-'))
  profile = path.join(dir, 'profile'); repo = path.join(dir, 'repo')
  await fs.mkdir(profile, { recursive: true }); await fs.mkdir(repo, { recursive: true })
  await fs.mkdir(path.join(dir, 'skills'), { recursive: true })
  await fs.writeFile(path.join(dir, 'Astera.exe'), ''); await fs.writeFile(path.join(dir, 'cli.js'), '')
  await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
    { id: 'acc1', label: 'one', configDir: path.join(dir, 'cfg1'), color: '#888', createdAt: NOW, provider: 'claude' }
  ] }))
})
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) })

type Spawned = { file: string; args: string[] | string; opts: { cwd: string; env: Record<string, string | undefined> }; pty: RegistryPty & { emit(d: string): void; exit(c: number): void; killed: boolean } }
type LocateHooks = Pick<HostSpawnerDeps, 'findRollout' | 'locatePollMs' | 'locateForMs' | 'readAccounts' | 'rolloutOwner'>
const rig = (over: {
  env?: NodeJS.ProcessEnv
  state?: () => OrchState
  failSpawn?: boolean
  appKeepsWorktrees?: HostSpawnerDeps['appKeepsWorktrees']
  worktrees?: HostSpawnerDeps['worktrees']
  onPromptWrite?: HostSpawnerDeps['onPromptWrite']
  touchAgentProfile?: HostSpawnerDeps['touchAgentProfile']
  codexNoDaemon?: HostSpawnerDeps['codexNoDaemon']
  codexWindowsReady?: HostSpawnerDeps['codexWindowsReady']
  claudeVersion?: HostSpawnerDeps['claudeVersion']
  codexVersion?: HostSpawnerDeps['codexVersion']
  checkRunnerPath?: string
  requireCli?: HostSpawnerDeps['requireCli']
  asks?: HostSpawnerDeps['asks']
} & LocateHooks = {}) => {
  const spawned: Spawned[] = []
  const logs: string[] = []
  const sent: HostMessage[] = []
  const registry = new PtyRegistry({
    spawn: (file, args, opts) => {
      if (over.failSpawn) throw new Error('node-pty is incomplete')
      let onData: (d: string) => void = () => {}; let onExit: (e: { exitCode: number }) => void = () => {}
      const pty = { pid: 1000 + spawned.length, killed: false, onData: (cb: typeof onData) => { onData = cb }, onExit: (cb: typeof onExit) => { onExit = cb },
        write() {}, resize() {}, kill() { this.killed = true }, pause() {}, resume() {}, emit: (d: string) => onData(d), exit: (c: number) => onExit({ exitCode: c }) }
      spawned.push({ file, args, opts, pty })
      return pty
    },
    log: (m) => logs.push(m)
  })
  const env = over.env ?? hostEnv()
  const spawner = createHostSpawner({ profileDir: profile, env, platform: process.platform, homeDir: path.join(dir, 'home'), registry,
    broadcast: (m) => sent.push(m), getState: over.state ?? (() => emptyState()), log: (m) => logs.push(m),
    findRollout: over.findRollout, locatePollMs: over.locatePollMs, locateForMs: over.locateForMs, readAccounts: over.readAccounts,
    ...(over.rolloutOwner ? { rolloutOwner: over.rolloutOwner } : {}),
    appKeepsWorktrees: over.appKeepsWorktrees ?? (() => false),
    onPromptWrite: over.onPromptWrite,
    touchAgentProfile: over.touchAgentProfile,
    // A codex without --no-daemon unless a case says otherwise: the real probe runs the codex on this machine, so a case
    // that leaned on it passed only where a new enough codex is installed
    codexNoDaemon: over.codexNoDaemon ?? Object.assign(() => false, { warm: async () => {} }),
    // Every Windows home reads set up unless a case says otherwise: the real question runs the codex on this machine
    codexWindowsReady: over.codexWindowsReady ?? (async () => 'ready'),
    ...(over.claudeVersion ? { claudeVersion: over.claudeVersion } : {}),
    ...(over.checkRunnerPath ? { checkRunnerPath: over.checkRunnerPath } : {}),
    ...(over.requireCli ? { requireCli: over.requireCli } : {}),
    ...(over.asks ? { asks: over.asks } : {}),
    // codex at the sandbox's floor unless a case says otherwise: the real probe runs the codex on this machine
    codexVersion: over.codexVersion ?? Object.assign(() => '0.160.0', { warm: async () => {} }),
    // A sandboxed Claude start makes npm's cache in the temp folder and asks git for the excludes file: the fixture's
    // folder and no git at all, so a test leaves nothing in the real temp folder and runs no real git
    tmpDir: path.join(dir, 'tmp'),
    runGit: async () => null,
    worktrees: over.worktrees ?? { fork: () => Promise.reject(new Error('not in this test')), mergeInto: vi.fn(), makeRunWorktree: vi.fn(), mergeWorktrees: vi.fn(), removeWorktrees: vi.fn() } })
  return { spawner, registry, spawned, logs, sent }
}
const hostEnv = (): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH, CI_SECRET: 'kept', ELECTRON_RUN_AS_NODE: '1', ASTERA_HOST_PROFILE_DIR: profile,
  ASTERA_HOST_CLI_EXEC: path.join(dir, 'Astera.exe'), ASTERA_HOST_CLI_ENTRY: path.join(dir, 'cli.js'), ASTERA_HOST_SKILLS: path.join(dir, 'skills')
})
const seeded = (accountId = 'acc1', provider: 'claude' | 'codex' = 'claude'): { s: OrchState; taskId: string; dispatchId: string } => {
  const job = createJob(emptyState(), { objective: 'o', cwd: repo }, NOW); if (!job.ok) throw new Error(job.error)
  const run = startJobRun(job.state, job.value.id, NOW); if (!run.ok) throw new Error(run.error)
  const t = createTask(run.state, { runId: run.value.id, title: 'Write hello', spec: 's', deps: [] }, NOW); if (!t.ok) throw new Error(t.error)
  const d = openDispatch(t.state, { taskId: t.value.id, provider, accountId, sessionId: 'pending:x', cwd: repo, specPath: '' }, NOW); if (!d.ok) throw new Error(d.error)
  return { s: d.state, taskId: t.value.id, dispatchId: d.value.id }
}
const startArgs = (taskId: string, dispatchId: string, worktree = 'current') =>
  ({ dispatchId, taskId, title: 'Write hello', spec: 'write hello.txt', provider: 'claude' as const, accountId: 'acc1', runCwd: repo, worktree })

/** rig, plus a codex account acc2 whose configDir is under `dir`, a Task and Dispatch seeded on it, and
 *  the locate hooks. `state` is settable so a second Dispatch can be seeded on the same spawner. */
const rigWith = (hooks: LocateHooks & { codexNoDaemon?: HostSpawnerDeps['codexNoDaemon'] }) => {
  writeFileSync(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
    { id: 'acc1', label: 'one', configDir: path.join(dir, 'cfg1'), color: '#888', createdAt: NOW, provider: 'claude' },
    { id: 'acc2', label: 'two', configDir: path.join(dir, 'cfg2'), color: '#888', createdAt: NOW, provider: 'codex' }
  ] }))
  const seed = seeded('acc2', 'codex')
  const box = { state: seed.s }
  return { ...rig({ ...hooks, state: () => box.state }), taskId: seed.taskId, dispatchId: seed.dispatchId, box }
}

// The Host writes the same session `.cmd` the app does (bootOrch). From a non-ASCII install folder outside
// the user folders it must go through the same %LOCALAPPDATA%\astera\app junction, or the Host's write
// would turn the app's file back to the raw path that cmd.exe cannot read. The env names no user folder,
// so the temp folder counts as outside them; LOCALAPPDATA points inside `dir`.
describe.runIf(process.platform === 'win32')('createHostSpawner, session shuttle junction', () => {
  it('writes the session .cmd through the app junction it makes, beside the public bin', async () => {
    const root = path.join(dir, '설치 폴더')
    await fs.mkdir(root, { recursive: true })
    await fs.writeFile(path.join(root, 'Astera.exe'), ''); await fs.writeFile(path.join(root, 'cli.js'), '')
    const local = path.join(dir, 'local')
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s, env: { ...hostEnv(), LOCALAPPDATA: local, ASTERA_HOST_CLI_EXEC: path.join(root, 'Astera.exe'), ASTERA_HOST_CLI_ENTRY: path.join(root, 'cli.js') } })
    await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    const link = path.join(local, 'astera', 'app')
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true)
    expect(path.resolve(await fs.readlink(link)).toLowerCase()).toBe(root.toLowerCase())
    const cmd = await fs.readFile(path.join(profile, 'orch', 'astera.cmd'), 'utf8')
    expect(cmd).toContain(`"%LOCALAPPDATA%\\astera\\app\\Astera.exe" "%LOCALAPPDATA%\\astera\\app\\cli.js"`)
    await fs.unlink(link)
  })
})

describe('createHostSpawner', () => {
  // Lifecycle design §4.12: the findings read the Claude version from the probe the spawns warm, so one cache and one
  // `claude --version` serve both
  it('hands out the Claude version probe its spawns warm', () => {
    expect(rig().spawner!.claudeVersions).toBe(cliVersionProbe(process.platform))
  })

  it('writes the session shuttle at creation and says where, for the chats that read it', async () => {
    const h = rig()
    expect(h.spawner!.orchEnvNow()).toBeUndefined()
    // The shuttle is written in the background (sessionCmdLink, then the shuttle and the higgsfield
    // shims): a few ms on a quiet machine, but in the full suite it overran vi.waitFor's default 1 s.
    // The test's own 10 s is the real bound.
    await vi.waitFor(() => expect(h.spawner!.orchEnvNow()).toBeDefined(), { timeout: 8_000 })
    const env = h.spawner!.orchEnvNow()!
    expect(path.dirname(env.cliPath)).toBe(path.join(profile, 'orch'))
    expect(env.profileDir).toBe(profile)
    expect(env.skillsPath).toBe(path.join(dir, 'skills'))
  })

  // Host journal, A19 lifted: the Host's coordinator reports the prompt writes the journal reasons from.
  it('reports each prompt write of a worker it starts', async () => {
    const { s, taskId, dispatchId } = seeded()
    const writes: PromptWriteEvent[] = []
    const h = rig({ state: () => s, onPromptWrite: (e) => void writes.push(e) })
    await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    expect(writes.length).toBeGreaterThan(0)
    expect(writes.every((w) => w.dispatchId === dispatchId && w.taskId === taskId)).toBe(true)
    expect(writes.map((w) => w.phase)).toContain('requested')
  })

  it('a prompt-write listener that throws costs the row, never the start', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s, onPromptWrite: () => { throw new Error('journal locked') } })
    await expect(h.spawner!.startWorker(startArgs(taskId, dispatchId))).resolves.toMatchObject({ sessionId: expect.any(String) })
    expect(h.logs.some((l) => l.includes('journal locked'))).toBe(true)
  })

  it('is null, and says which paths are missing, when the Host was started without them', () => {
    const h = rig({ env: { PATH: '/x' } })
    expect(h.spawner).toBeNull()
    expect(h.logs.join('\n')).toMatch(/ASTERA_HOST_CLI_EXEC, ASTERA_HOST_CLI_ENTRY, ASTERA_HOST_SKILLS/)
  })

  it('starts a worker in its own registry with the note SessionManager writes, and announces it', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    const r = await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    expect(h.spawned).toHaveLength(1)
    const entry = h.registry.list()[0]
    expect(entry.meta).toMatchObject({ kind: 'session', id: r.sessionId, restore: { accountId: 'acc1', cwd: repo, title: 'Write hello', rollAccountIds: ['acc1'], bypassPermissions: true } })
    expect(h.sent).toEqual([{ t: 'pty-opened', entry }])
    expect(r.specPath.startsWith(path.join(profile, 'orch', 'specs'))).toBe(true)
  })

  // D4 and §2.2: the Host's env minus the strip list, plus exactly what the app plants.
  it('hands the worker the Host environment without the Host\'s own variables, plus the CLI', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    const r = await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    const env = h.spawned[0].opts.env
    expect(env.CI_SECRET).toBe('kept')
    expect(Object.keys(env).filter((k) => /^(ELECTRON_RUN_AS_NODE|ASTERA_HOST_)/i.test(k))).toEqual([])
    expect(env.ASTERA_SESSION).toBe(r.sessionId)
    expect(env.ASTERA_PROFILE_DIR).toBe(profile)
    expect(env.ASTERA_SKILLS).toBe(path.join(dir, 'skills'))
    expect(path.dirname(env.ASTERA_CLI!)).toBe(path.join(profile, 'orch'))
    expect(env.ASTERA_STATUSLINE_OUT).toBe(path.join(profile, 'statusline', `${r.sessionId}.json`))
  })

  // D12: no settings file is the app's default, yolo; an explicit manual turns the bypass off.
  // Both spawns go through the same spawner, so a mode remembered from the first spawn would fail here:
  // a person who switches to manual must not keep getting bypassed workers from a long-lived Host.
  it('reads the permission mode from the profile at every spawn, yolo when there is no file', async () => {
    const first = seeded()
    let state = first.s
    const h = rig({ state: () => state })
    await h.spawner!.startWorker(startArgs(first.taskId, first.dispatchId))
    expect(JSON.stringify(h.spawned[0].args)).toMatch(/--dangerously-skip-permissions/)
    await fs.writeFile(path.join(profile, 'app-settings.json'), JSON.stringify({ agentPermissionMode: 'manual' }))
    const again = seeded()
    state = again.s
    await h.spawner!.startWorker(startArgs(again.taskId, again.dispatchId))
    expect(JSON.stringify(h.spawned[1].args)).not.toMatch(/--dangerously-skip-permissions/)
  })

  // Task 4's ruling: a broken file may have said manual, so it is never read as yolo. The spawn is
  // refused, for a worker and for a coordinator alike.
  it('refuses to spawn, and says to open Astera, when the settings file is broken', async () => {
    await fs.writeFile(path.join(profile, 'app-settings.json'), '{ not json')
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    await expect(h.spawner!.startWorker(startArgs(taskId, dispatchId))).rejects.toThrow(/the Host will not start a session: .*open Astera to repair it/)
    await expect(h.spawner!.startCoordinator({ runId: 'run_1', cwd: repo, accountId: 'acc1', brief: 'b' })).rejects.toThrow(/the Host will not start a session: .*open Astera to repair it/)
    expect(h.spawned).toHaveLength(0)
  })

  // Only the app can repair the file, so the refusal is the app being required: the command layer
  // answers it as CONFLICT (exit 6) with these words, not as a bad argument.
  it('refuses a broken settings file as a refusal only the app can clear', async () => {
    await fs.writeFile(path.join(profile, 'app-settings.json'), '{ not json')
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    for (const start of [
      () => h.spawner!.startWorker(startArgs(taskId, dispatchId)),
      () => h.spawner!.startCoordinator({ runId: 'run_1', cwd: repo, accountId: 'acc1', brief: 'b' })
    ]) {
      const err = await start().catch((e: unknown) => e)
      expect(err).toBeInstanceOf(RepairNeeded)
      expect((err as RepairNeeded).file).toBe('app-settings.json')
    }
  })

  // Task 5's review: the app's preTrust adapter throws on an account it cannot find
  // (core.accounts.get), so the Host's does too, and the coordinator never spawns.
  // The broken settings file is what shows where it throws: the app's lookup fails in the trust step,
  // before the permission mode is read, so a lenient trust step here would answer "open Astera" instead.
  it('rejects a coordinator start for an account that is not in accounts.json, at the trust step', async () => {
    await fs.writeFile(path.join(profile, 'app-settings.json'), '{ not json')
    const h = rig()
    await expect(h.spawner!.startCoordinator({ runId: 'run_1', cwd: repo, accountId: 'acc_gone', brief: 'b' })).rejects.toThrow(/unknown account: acc_gone/)
    expect(h.spawned).toHaveLength(0)
  })

  it('starts a coordinator in its own registry with its brief file and one-account chain', async () => {
    const h = rig()
    const r = await h.spawner!.startCoordinator({ runId: 'run_abcdefghijklmn', cwd: repo, accountId: 'acc1', brief: 'the brief' })
    const entry = h.registry.list()[0]
    expect(entry.meta).toMatchObject({ kind: 'session', id: r.sessionId, restore: { accountId: 'acc1', rollAccountIds: ['acc1'], bypassPermissions: true, title: 'Coordinator · run_abcdefgh' } })
    expect(h.sent).toEqual([{ t: 'pty-opened', entry }])
    const briefs = await fs.readdir(path.join(profile, 'orch', 'specs'))
    expect(briefs).toHaveLength(1)
    expect(await fs.readFile(path.join(profile, 'orch', 'specs', briefs[0]), 'utf8')).toBe('the brief')
  })

  // §11's first risk: the same command line, whichever process spawned it. The env is compared whole:
  // the app's own, run through the same SessionManager, minus the strip list (HOST_ONLY_ENV).
  it('builds the same command, env and note an app-side SessionManager builds for the same worker', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    const r = await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    const app: Array<{ file: string; args: string[] | string; env: Record<string, string | undefined>; meta: unknown }> = []
    const sl = new StatusLineManager(profile)
    const m = new SessionManager((file, args, opts) => { app.push({ file, args, env: opts.env, meta: opts.meta }); return { pid: 1, onData() {}, onExit() {}, write() {}, resize() {}, kill() {}, pause() {}, resume() {} } },
      makeDescriptors(process.platform), undefined, undefined, path.join(dir, 'home'), (id, a, o) => sl.spawnConfig(id, a, o), [], hostEnv())
    const account = JSON.parse(await fs.readFile(path.join(profile, 'accounts.json'), 'utf8')).accounts[0]
    const initialPrompt = (h.spawned[0].args as string[]).at(-1)
    const info = m.spawn({ account, cwd: repo, bypassPermissions: true, initialPrompt, title: 'Write hello', rollAccountIds: ['acc1'],
      rollPrompt: (h.registry.list()[0].meta!.restore as { rollPrompt: string }).rollPrompt, rollProviders: ['claude'],
      orchEnv: { cliPath: path.join(profile, 'orch', process.platform === 'win32' ? 'astera.cmd' : 'astera'), skillsPath: path.join(dir, 'skills'), profileDir: profile },
      // S6 R6: the one key the Host's note adds, that the Host started it; everything else stays equal.
      restoreExtra: { rolledBy: 'host' }, startedBy: 'agent' })
    const norm = (x: unknown, id: string) => JSON.parse(JSON.stringify(x).split(id).join('<id>'))
    expect(norm(h.spawned[0].file, r.sessionId)).toEqual(norm(app[0].file, info.id))
    expect(norm(h.spawned[0].args, r.sessionId)).toEqual(norm(app[0].args, info.id))
    expect(norm(h.registry.list()[0].meta, r.sessionId)).toEqual(norm(app[0].meta, info.id))
    // Each spawn's workload token is its own, so it is the one value that differs.
    const appEnv = Object.fromEntries(Object.entries(app[0].env).filter(([k]) => !HOST_ONLY_ENV.test(k) && k !== 'ASTERA_GATEWAY_TOKEN'))
    const workerEnv = Object.fromEntries(Object.entries(h.spawned[0].opts.env).filter(([k]) => k !== 'ASTERA_GATEWAY_TOKEN'))
    expect(norm(workerEnv, r.sessionId)).toEqual(norm(appEnv, info.id))
    expect(h.spawned[0].opts.env.ASTERA_GATEWAY_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('answers worker-read from the output the registry saw, and owns only the tails it holds', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    h.spawned[0].pty.emit('\u001b[32mhello\u001b[0m\n')
    expect(await h.spawner!.readWorker({ dispatchId })).toBe('hello')
    expect(h.spawner!.owns('readWorker', [{ dispatchId }])).toBe(true)
    expect(h.spawner!.owns('readWorker', [{ dispatchId: 'dsp_unknown' }])).toBe(true) // answers "(unknown dispatch …)"
    expect(await h.spawner!.readWorker({ dispatchId: 'dsp_unknown' })).toBe('(unknown dispatch: dsp_unknown)')
  })

  // Review I1: an app-side roll opens the new pty through the Host and rekeys the Dispatch, but only the
  // app's own tail follows it. The Host's tail stops at the roll, so the read is the app's to answer.
  it('does not own a worker-read once a roll has moved the dispatch to another session', async () => {
    const seed = seeded()
    let state = seed.s
    const h = rig({ state: () => state })
    const r = await h.spawner!.startWorker(startArgs(seed.taskId, seed.dispatchId))
    const rekey = (sessionId: string) =>
      (state = { ...state, dispatches: state.dispatches.map((x) => (x.id === seed.dispatchId ? { ...x, sessionId } : x)) })
    rekey(r.sessionId)
    h.spawned[0].pty.emit('before roll\n')
    expect(h.spawner!.owns('readWorker', [{ dispatchId: seed.dispatchId }])).toBe(true)
    // The app's roll: a new pty for a new session id, through the same registry, then the rekey.
    h.registry.open({ id: 'pty_rolled', file: 'claude', args: [], opts: { cwd: repo, cols: 120, rows: 30, env: {} },
      meta: { kind: 'session', id: 'ses_rolled', restore: { accountId: 'acc1' } } })
    rekey('ses_rolled')
    h.spawned[1].pty.emit('after roll\n')
    expect(h.spawner!.owns('readWorker', [{ dispatchId: seed.dispatchId }])).toBe(false)
  })

  it('does not own a worker-read for a dispatch someone else started', () => {
    const { s, dispatchId } = seeded()
    const h = rig({ state: () => s })
    expect(h.spawner!.owns('readWorker', [{ dispatchId }])).toBe(false)
  })

  // R4: worktree work is the Host's unless an attached app still does it itself.
  it('owns a start in a new worktree, and the three worktree deps, unless an attached app keeps them', () => {
    for (const keeps of [false, true]) {
      const h = rig({ appKeepsWorktrees: () => keeps })
      expect(h.spawner!.owns('startWorker', [{ worktree: 'new', name: 'x' }])).toBe(!keeps)
      for (const name of ['makeRunWorktree', 'mergeWorktrees', 'removeWorktrees'] as const)
        expect(h.spawner!.owns(name, [])).toBe(!keeps)
      expect(h.spawner!.owns('startWorker', [{ worktree: 'current' }])).toBe(true)
    }
  })
  it('starts a --worktree new worker in the folder the Host forked for it', async () => {
    const { s, taskId, dispatchId } = seeded()
    const forked = path.join(dir, 'wt-a'); await fs.mkdir(forked)
    const fork = vi.fn(async () => forked)
    const h = rig({ state: () => s, worktrees: { fork, mergeInto: vi.fn(), makeRunWorktree: vi.fn(), mergeWorktrees: vi.fn(), removeWorktrees: vi.fn() } })
    const r = await h.spawner!.startWorker({ ...startArgs(taskId, dispatchId, 'new'), name: 'a' })
    expect(fork).toHaveBeenCalledWith({ repoPath: repo, name: 'a' })
    expect(r.cwd).toBe(forked)
    expect(h.spawned[0].opts.cwd).toBe(forked)
  })

  // Review M2 of Task 9: ownership follows who spawned the session. A `--terminal` reuse types into
  // the session, and a release kills it; the Host can do either only to a session its registry holds.
  it('owns a --terminal reuse only of a session its registry holds', () => {
    const h = rig()
    expect(h.spawner!.owns('startWorker', [{ worktree: 'new', terminal: 'ses_app_local' }])).toBe(false)
    h.registry.open({ id: 'pty_t', file: 'claude', args: [], opts: { cwd: repo, cols: 120, rows: 30, env: {} },
      meta: { kind: 'session', id: 'ses_1', restore: { accountId: 'acc1' } } })
    expect(h.spawner!.owns('startWorker', [{ worktree: 'new', terminal: 'ses_1' }])).toBe(true)
  })

  it('does not own the release of a worker whose session its registry never held', async () => {
    const seed = seeded()
    let state = seed.s
    const h = rig({ state: () => state })
    const onSession = (sessionId: string, extra: Partial<OrchState['dispatches'][number]> = {}) =>
      (state = { ...state, dispatches: state.dispatches.map((x) => (x.id === seed.dispatchId ? { ...x, sessionId, ...extra } : x)) })
    const owns = () => h.spawner!.owns('releaseWorker', [{ dispatchId: seed.dispatchId }])
    // pending, unknown, retained: there is nothing to kill on either side, so the Host answers.
    expect(owns()).toBe(true)
    expect(h.spawner!.owns('releaseWorker', [{ dispatchId: 'dsp_gone' }])).toBe(true)
    onSession('ses_app_local', { retained: true })
    expect(owns()).toBe(true)
    // The app spawned it in its own node-pty: only the app can kill it.
    onSession('ses_app_local', { retained: false })
    expect(owns()).toBe(false)
    // A session the registry holds, alive or already ended, is the Host's to answer.
    const r = await h.spawner!.startWorker(startArgs(seed.taskId, seed.dispatchId))
    onSession(r.sessionId)
    expect(owns()).toBe(true)
    h.spawned[0].pty.exit(0)
    expect(owns()).toBe(true)
  })

  it('releases a worker by killing its own pty', async () => {
    const seed = seeded()
    let state = seed.s
    const h = rig({ state: () => state })
    const r = await h.spawner!.startWorker(startArgs(seed.taskId, seed.dispatchId))
    state = { ...state, dispatches: state.dispatches.map((x) => (x.id === seed.dispatchId ? { ...x, sessionId: r.sessionId } : x)) }
    await h.spawner!.releaseWorker({ dispatchId: seed.dispatchId })
    expect(h.spawned[0].pty.killed).toBe(true)
  })

  it('logs the reason a coordinator was stopped for, and a neutral line without one', async () => {
    const h = rig()
    const r = await h.spawner!.startCoordinator({ runId: 'run_abcdefghijklmn', cwd: repo, accountId: 'acc1', brief: 'b' })
    expect(h.spawner!.stopSession!(r.sessionId, 'the run was stopped')).toBe(true)
    expect(h.logs).toContain(`coordinator ${r.sessionId} stopped: the run was stopped`)
    const r2 = await h.spawner!.startCoordinator({ runId: 'run_abcdefghijklmn', cwd: repo, accountId: 'acc1', brief: 'b' })
    expect(h.spawner!.stopSession!(r2.sessionId)).toBe(true)
    expect(h.logs).toContain(`coordinator ${r2.sessionId} stopped`)
    expect(h.logs.some((l) => l.includes('another coordinator already manages'))).toBe(false)
  })

  it('logs a release for a dispatch it cannot find, as the app does', async () => {
    const h = rig()
    await h.spawner!.releaseWorker({ dispatchId: 'dsp_gone' })
    expect(h.logs.join('\n')).toMatch(/worker-release: unknown dispatch dsp_gone/)
  })

  // §2.5: the app's CodexRolloutWatcher writes this mapping for the sessions it spawns, and an adopted
  // session can never be scanned for again, so the Host writes it for the ones it spawns.
  it("writes a codex worker's rollout into its note, which is the mapping the app adopts", async () => {
    let calls = 0
    const h = rigWith({ findRollout: async () => (++calls < 2 ? null : { path: 'C:/cx/rollout-1.jsonl', sessionId: 'cx-1' }), locatePollMs: 5 })
    const r = await h.spawner!.startWorker({ ...startArgs(h.taskId, h.dispatchId), provider: 'codex', accountId: 'acc2' })
    await vi.waitFor(() => expect(h.registry.list()[0].meta!.restore).toMatchObject({ rolloutPath: 'C:/cx/rollout-1.jsonl', codexSessionId: 'cx-1' }))
    expect(calls).toBe(2)
    expect(r.sessionId).toBe(h.registry.list()[0].meta!.id)
  })

  it('stops looking once the worker is gone', async () => {
    let calls = 0
    const h = rigWith({ findRollout: async () => { calls++; return null }, locatePollMs: 5 })
    await h.spawner!.startWorker({ ...startArgs(h.taskId, h.dispatchId), provider: 'codex', accountId: 'acc2' })
    h.spawned[0].pty.exit(0)
    const at = calls
    await new Promise((r) => setTimeout(r, 50))
    expect(calls - at).toBeLessThanOrEqual(1)
  })

  // Task D review Minor 7: with several codex workers in one folder, the limit probe's folder-and-time search took a
  // sibling's newer rollout, and the coordinator waited on the wrong reset. The Host already wrote the worker's own file
  // into its note, which outlives its pty.
  it("reads an ended codex worker's limit from the rollout its note names, not a sibling's newer one", async () => {
    const h = rigWith({ findRollout: async () => null, locatePollMs: 60_000 })
    const d = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const day = path.join(dir, 'cfg2', 'sessions', String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()))
    await fs.mkdir(day, { recursive: true })
    const rollout = async (uuid: string, pct: number, reached: string | null): Promise<string> => {
      const file = path.join(day, `rollout-x-${uuid}.jsonl`)
      const meta = { type: 'session_meta', payload: { session_id: uuid, cwd: repo } }
      const limits = { type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: { primary: { used_percent: pct, window_minutes: 300, resets_at: 1_900_000_000 }, secondary: null, rate_limit_reached_type: reached } } }
      await fs.writeFile(file, `${JSON.stringify(meta)}\n${JSON.stringify(limits)}\n`, 'utf8')
      return file
    }
    const own = await rollout('cx-own', 95, 'primary')
    await new Promise((r) => setTimeout(r, 30))
    await rollout('cx-sibling', 10, null)
    h.registry.open({ id: 'pty_w', file: 'codex', args: [], opts: { cwd: repo, cols: 120, rows: 30, env: {} },
      meta: { kind: 'session', id: 'ses_w', restore: { accountId: 'acc2', rolloutPath: own, codexSessionId: 'cx-own' } } })
    h.spawned[h.spawned.length - 1].pty.exit(1)
    const startedAt = new Date(Date.now() - 60_000).toISOString()
    const reset = await h.spawner!.probeLimit!({ id: 'dsp_w', taskId: h.taskId, provider: 'codex', accountId: 'acc2', sessionId: 'ses_w', cwd: repo, specPath: '', startedAt, workerState: 'ready', retained: false })
    expect(reset).toBe(1_900_000_000_000)
  })

  // The watcher's claimed(): a rollout another live session's note holds is never a candidate.
  it('never claims a rollout another live session already holds', async () => {
    const excluded: string[][] = []
    const h = rigWith({ findRollout: async (o) => { excluded.push(o.excludePaths ?? []); return null }, locatePollMs: 5 })
    h.registry.open({ id: 'pty_other', file: 'codex', args: [], opts: { cwd: repo, cols: 120, rows: 30, env: {} },
      meta: { kind: 'session', id: 'ses_other', restore: { accountId: 'acc2', rolloutPath: 'C:/cx/theirs.jsonl' } } })
    await h.spawner!.startWorker({ ...startArgs(h.taskId, h.dispatchId), provider: 'codex', accountId: 'acc2' })
    await vi.waitFor(() => expect(excluded.length).toBeGreaterThan(0))
    expect(excluded[0]).toEqual(['C:/cx/theirs.jsonl'])
  })

  // Task D (2026-10-28): another Host's idle session in the same folder took this Host's session's rollout. The locate
  // asks whose codex holds a candidate, about this worker's own pty process.
  it("asks whose codex holds a candidate, about the worker's own process", async () => {
    const asked: Array<[string, number]> = []
    let verdict: string | undefined
    const h = rigWith({
      locatePollMs: 5,
      rolloutOwner: async (file, pid) => {
        asked.push([file, pid])
        return { verdict: 'other', why: 'held by pid 4242 outside the session' }
      },
      findRollout: async (o) => {
        verdict = (await o.owner?.('C:/cx/theirs.jsonl'))?.verdict
        return null
      }
    })
    await h.spawner!.startWorker({ ...startArgs(h.taskId, h.dispatchId), provider: 'codex', accountId: 'acc2' })
    await vi.waitFor(() => expect(verdict).toBe('other'))
    // Asked once however many ticks pass
    await new Promise((r) => setTimeout(r, 30))
    expect(asked).toEqual([['C:/cx/theirs.jsonl', h.spawned[0].pty.pid]])
    expect(h.logs.join('\n')).toMatch(/codex rollout skipped for session=\S+: C:\/cx\/theirs\.jsonl \(held by pid 4242 outside the session\)/)
  })

  it('does nothing for a claude worker', async () => {
    let calls = 0
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s, findRollout: async () => { calls++; return null }, locatePollMs: 5 })
    await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    await new Promise((r) => setTimeout(r, 30))
    expect(calls).toBe(0)
  })

  // The watcher's mayClaim(): of two sessions looking in one account and folder, the newest file is the
  // newest starter's. Without it the earlier worker's poll takes the later worker's rollout.
  // Where the owner cannot tell: this fake, as findRollout does, maps nothing for a look that needs the session's own
  // file (`requireOwn`), the look a worker the start order puts behind another makes.
  it('lets only the later of two workers looking in one folder claim the next rollout', async () => {
    let ready = false
    const h = rigWith({ locatePollMs: 5, findRollout: async (o) =>
      !ready || o.requireOwn || (o.excludePaths ?? []).includes('C:/cx/second.jsonl') ? null : { path: 'C:/cx/second.jsonl', sessionId: 'cx-2' } })
    await h.spawner!.startWorker({ ...startArgs(h.taskId, h.dispatchId), provider: 'codex', accountId: 'acc2' })
    const again = seeded('acc2', 'codex')
    h.box.state = again.s
    await h.spawner!.startWorker({ ...startArgs(again.taskId, again.dispatchId), provider: 'codex', accountId: 'acc2' })
    ready = true
    await vi.waitFor(() => expect(h.registry.list()[1].meta!.restore).toMatchObject({ rolloutPath: 'C:/cx/second.jsonl' }))
    await new Promise((r) => setTimeout(r, 30))
    expect(h.registry.list()[0].meta!.restore.rolloutPath).toBeUndefined()
  })

  // Review round 1, item 3: with several workers in one repo, the earlier one's own file is its own whatever the start
  // order; under the order alone it waited for the later, idle one.
  it('lets the earlier of two workers in one folder map the file its own process holds', async () => {
    let ready = false
    const h = rigWith({
      locatePollMs: 5,
      rolloutOwner: async (file, pid) =>
        pid === 1000 && file === 'C:/cx/first.jsonl' ? { verdict: 'own' } : { verdict: 'other', why: 'held by pid 1000 outside the session' },
      findRollout: async (o) => {
        if (!ready || !o.owner || (o.excludePaths ?? []).includes('C:/cx/first.jsonl')) return null
        return (await o.owner('C:/cx/first.jsonl')).verdict === 'own' ? { path: 'C:/cx/first.jsonl', sessionId: 'cx-1' } : null
      }
    })
    await h.spawner!.startWorker({ ...startArgs(h.taskId, h.dispatchId), provider: 'codex', accountId: 'acc2' })
    const again = seeded('acc2', 'codex')
    h.box.state = again.s
    await h.spawner!.startWorker({ ...startArgs(again.taskId, again.dispatchId), provider: 'codex', accountId: 'acc2' })
    expect(h.spawned[0].pty.pid).toBe(1000)
    ready = true
    await vi.waitFor(() => expect(h.registry.list()[0].meta!.restore).toMatchObject({ rolloutPath: 'C:/cx/first.jsonl' }))
    expect(h.registry.list()[1].meta!.restore.rolloutPath).toBeUndefined()
  })

  it('stops looking, and says so, when no rollout turns up in time', async () => {
    let calls = 0
    const h = rigWith({ findRollout: async () => { calls++; return null }, locatePollMs: 5, locateForMs: 20 })
    await h.spawner!.startWorker({ ...startArgs(h.taskId, h.dispatchId), provider: 'codex', accountId: 'acc2' })
    await vi.waitFor(() => expect(h.logs.join(' ')).toMatch(/no codex rollout found/))
    const at = calls
    await new Promise((r) => setTimeout(r, 30))
    expect(calls).toBe(at)
  })

  it('turns a registry refusal into a thrown start, so worker-start rolls back', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s, failSpawn: true })
    await expect(h.spawner!.startWorker(startArgs(taskId, dispatchId))).rejects.toThrow(/node-pty is incomplete/)
    expect(h.sent).toEqual([])
  })

  // Host S3 follow-up A36: a coordinator start that started no process says so, so a keyed run-start
  // keeps no receipt over it; one that did start a process never does.
  it('tags a coordinator start refused by the settings file, or by the registry, as refused before acting', async () => {
    await fs.writeFile(path.join(profile, 'app-settings.json'), '{ not json')
    const refused = await rig().spawner!.startCoordinator({ runId: 'run_1', cwd: repo, accountId: 'acc1', brief: 'b' }).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(RepairNeeded)
    expect(wasRefusedBeforeActing(refused)).toBe(true)
    await fs.rm(path.join(profile, 'app-settings.json'))
    const h = rig({ failSpawn: true })
    const failed = await h.spawner!.startCoordinator({ runId: 'run_1', cwd: repo, accountId: 'acc1', brief: 'b' }).catch((e: unknown) => e)
    expect(String(failed)).toMatch(/node-pty is incomplete/)
    expect(wasRefusedBeforeActing(failed)).toBe(true)
    expect(h.spawned).toHaveLength(0)
  })
  // Follow-up round m6: the same refusal for a worker with no fork. Nothing was forked and no process
  // started, so it is tagged the way the coordinator's is.
  it('tags a worker start with no fork refused by the settings file as refused before acting', async () => {
    await fs.writeFile(path.join(profile, 'app-settings.json'), '{ not json')
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    const err = await h.spawner!.startWorker(startArgs(taskId, dispatchId)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RepairNeeded)
    expect(wasRefusedBeforeActing(err)).toBe(true)
    expect(h.spawned).toHaveLength(0)
  })
  // A fork that stays on disk is something left: the same settings refusal after a fork that could not
  // be removed is not tagged.
  it('does not tag the settings refusal of a --worktree new start whose fork is still there', async () => {
    await fs.writeFile(path.join(profile, 'app-settings.json'), '{ not json')
    const { s, taskId, dispatchId } = seeded()
    const forked = path.join(dir, 'wt-a'); await fs.mkdir(forked)
    const h = rig({ state: () => s, worktrees: { fork: vi.fn(async () => forked), mergeInto: vi.fn(), makeRunWorktree: vi.fn(), mergeWorktrees: vi.fn(), removeWorktrees: vi.fn(async (p: string[]) => ({ failed: p })) } })
    const err = await h.spawner!.startWorker({ ...startArgs(taskId, dispatchId, 'new'), name: 'a' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RepairNeeded)
    expect(leftNothingBehind(err)).toBe(false)
  })
  it('does not tag a coordinator start that failed after its process was started', async () => {
    const h = rig()
    const logs: string[] = []
    const spawner = createHostSpawner({ profileDir: profile, env: hostEnv(), platform: process.platform, homeDir: path.join(dir, 'home'), registry: h.registry,
      broadcast: () => {}, getState: () => emptyState(), appKeepsWorktrees: () => false,
      worktrees: { fork: vi.fn(), mergeInto: vi.fn(), makeRunWorktree: vi.fn(), mergeWorktrees: vi.fn(), removeWorktrees: vi.fn() },
      log: (m) => { if (m.startsWith('coordinator started')) throw new Error('log is gone'); logs.push(m) } })
    const err = await spawner!.startCoordinator({ runId: 'run_1', cwd: repo, accountId: 'acc1', brief: 'b' }).catch((e: unknown) => e)
    expect(String(err)).toMatch(/log is gone/)
    expect(wasRefusedBeforeActing(err)).toBe(false)
    // The process that was started is still running: nothing in this path ends it (A36 reports this).
    expect(h.spawned).toHaveLength(1)
    expect(h.registry.list()[0].alive).toBe(true)
  })
  it('removes the fork of a --worktree new worker whose spawn failed, and says the start left nothing', async () => {
    const { s, taskId, dispatchId } = seeded()
    const forked = path.join(dir, 'wt-a'); await fs.mkdir(forked)
    const removeWorktrees = vi.fn(async () => ({ failed: [] as string[] }))
    const h = rig({ state: () => s, failSpawn: true, worktrees: { fork: vi.fn(async () => forked), mergeInto: vi.fn(), makeRunWorktree: vi.fn(), mergeWorktrees: vi.fn(), removeWorktrees } })
    const err = await h.spawner!.startWorker({ ...startArgs(taskId, dispatchId, 'new'), name: 'a' }).catch((e: unknown) => e)
    expect(String(err)).toBe('Error: Error: node-pty is incomplete')
    expect(removeWorktrees).toHaveBeenCalledWith([forked])
    expect(leftNothingBehind(err)).toBe(true)
    expect(h.logs.some((l) => l.includes(`removed the fresh worktree ${forked}`))).toBe(true)
  })
  it('keeps the error and says nothing was undone when the fork it could not start in cannot be removed', async () => {
    const { s, taskId, dispatchId } = seeded()
    const forked = path.join(dir, 'wt-a'); await fs.mkdir(forked)
    for (const removeWorktrees of [vi.fn(async (p: string[]) => ({ failed: p })), vi.fn(async () => { throw new Error('git is gone') })]) {
      const h = rig({ state: () => s, failSpawn: true, worktrees: { fork: vi.fn(async () => forked), mergeInto: vi.fn(), makeRunWorktree: vi.fn(), mergeWorktrees: vi.fn(), removeWorktrees } })
      const err = await h.spawner!.startWorker({ ...startArgs(taskId, dispatchId, 'new'), name: 'a' }).catch((e: unknown) => e)
      expect(String(err)).toBe('Error: Error: node-pty is incomplete')
      expect(leftNothingBehind(err)).toBe(false)
      expect(h.logs.some((l) => l.includes(forked) && l.includes('left in place'))).toBe(true)
    }
  })
  // The fork is removed only when no process was started. Here the pty opened, and the start still
  // threw after it (the announcement and then the log failing, inside the spawn): the worker in that
  // folder is running, so the folder stays and the error is not tagged.
  it("leaves the fork alone when its worker's pty was opened and the start still failed", async () => {
    const { s, taskId, dispatchId } = seeded()
    const forked = path.join(dir, 'wt-a'); await fs.mkdir(forked)
    const removeWorktrees = vi.fn(async () => ({ failed: [] as string[] }))
    const h = rig({ state: () => s })
    const spawner = createHostSpawner({ profileDir: profile, env: hostEnv(), platform: process.platform, homeDir: path.join(dir, 'home'), registry: h.registry,
      broadcast: () => { throw new Error('no socket') }, getState: () => s, appKeepsWorktrees: () => false,
      worktrees: { fork: vi.fn(async () => forked), mergeInto: vi.fn(), makeRunWorktree: vi.fn(), mergeWorktrees: vi.fn(), removeWorktrees },
      log: (m) => { if (m.startsWith('pty-opened broadcast failed')) throw new Error('log is gone') } })
    const err = await spawner!.startWorker({ ...startArgs(taskId, dispatchId, 'new'), name: 'a' }).catch((e: unknown) => e)
    expect(String(err)).toMatch(/log is gone/)
    expect(h.spawned).toHaveLength(1)
    expect(removeWorktrees).not.toHaveBeenCalled()
    expect(leftNothingBehind(err)).toBe(false)
  })

  it('holds no record of a worker whose pty has exited (M3)', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    expect(h.spawner!.trackedSessions()).toBe(1)
    h.spawned[0].pty.exit(0)
    expect(h.spawner!.trackedSessions()).toBe(0)
  })
})

// §8.4, R8: a Host on its way out lets the spawns it already took finish, and takes no new one.
describe('createHostSpawner — retiring', () => {
  it('lets a spawn in flight finish before it settles, and refuses a new one', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    const inFlight = h.spawner!.startWorker(startArgs(taskId, dispatchId))
    expect(h.spawner!.inFlight()).toBe(1)
    const settled = h.spawner!.closeAndSettle(5_000)
    await expect(h.spawner!.startWorker(startArgs(taskId, 'dsp_other'))).rejects.toThrow(/retiring/)
    await inFlight
    await settled
    expect(h.spawner!.inFlight()).toBe(0)
    // The one in flight really finished: its pty is up and was announced.
    expect(h.spawned).toHaveLength(1)
  })
  it('refuses a coordinator start once it is retiring', async () => {
    const h = rig()
    await h.spawner!.closeAndSettle(1_000)
    await expect(h.spawner!.startCoordinator({ runId: 'run_1', cwd: repo, accountId: 'acc1', brief: 'b' })).rejects.toThrow(
      'the Host is retiring; start the worker again once a Host is up'
    )
    expect(h.spawned).toHaveLength(0)
  })
  it('settles at once with nothing in flight', async () => {
    vi.useFakeTimers()
    try {
      const h = rig()
      let settled = false
      void h.spawner!.closeAndSettle(1_000).then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
  it('stops waiting at its bound', async () => {
    vi.useFakeTimers()
    try {
      const { s, taskId, dispatchId } = seeded()
      // An accounts read that never answers holds the spawn in flight for as long as the test likes.
      const h = rig({ state: () => s, readAccounts: () => new Promise(() => {}) })
      void h.spawner!.startWorker(startArgs(taskId, dispatchId))
      expect(h.spawner!.inFlight()).toBe(1)
      let settled = false
      const settling = h.spawner!.closeAndSettle(1000).then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(999)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await settling
      expect(settled).toBe(true)
      // Still in flight: the bound ends the wait, not the spawn.
      expect(h.spawner!.inFlight()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })
  it('counts down a spawn that failed, too', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s, readAccounts: async () => { throw new Error('no accounts') } })
    await expect(h.spawner!.startWorker(startArgs(taskId, dispatchId))).rejects.toThrow('no accounts')
    expect(h.spawner!.inFlight()).toBe(0)
  })
})

// Task 12: what the dispatch loop asks of a session, over this registry (the app answers the same
// three from its own busyState, core.sessions.write, and whether its orch server stands).
describe('createHostSpawner — the loop’s session doors', () => {
  const BUSY = '\x1b]0;\u2802 Working\x07'
  const IDLE = '\x1b]0;\u2733 Claude Code\x07'
  it('reads a session busy from the braille title its pty printed, idle from ✳, and null for one it never saw', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    const r = await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    expect(h.spawner!.sessionBusy(r.sessionId)).toBeNull()
    h.spawned[0].pty.emit(BUSY)
    expect(h.spawner!.sessionBusy(r.sessionId)).toBe(true)
    h.spawned[0].pty.emit(IDLE)
    expect(h.spawner!.sessionBusy(r.sessionId)).toBe(false)
    expect(h.spawner!.sessionBusy('never-here')).toBeNull()
  })
  // E2 §4: the Host's work units hear the busy and idle edges, not every chunk of output.
  it('tells onBusyChanged each edge of a session busy verdict, once per edge', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    const edges: Array<[string, boolean]> = []
    h.spawner!.onBusyChanged((sid, busy) => edges.push([sid, busy]))
    const r = await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    h.spawned[0].pty.emit(IDLE)
    h.spawned[0].pty.emit(BUSY)
    h.spawned[0].pty.emit(BUSY)
    h.spawned[0].pty.emit(IDLE)
    expect(edges).toEqual([
      [r.sessionId, true],
      [r.sessionId, false]
    ])
  })
  it('types into the live pty of a session it holds, and answers false for one the registry does not hold', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    const r = await h.spawner!.startWorker(startArgs(taskId, dispatchId))
    const write = vi.spyOn(h.registry, 'write')
    expect(h.spawner!.typeInto(r.sessionId, 'hello')).toBe(true)
    expect(write).toHaveBeenCalledWith(h.registry.sessionPty(r.sessionId), 'hello')
    write.mockClear()
    expect(h.spawner!.typeInto('never-here', 'hello')).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })
  // Codex swallows an Enter that comes right after a long text (openai/codex#56982): a --terminal reuse's Enter waits
  // until the session's pty has drawn the prompt and gone quiet, read from the registry
  it('holds a --terminal reuse’s Enter until the session’s pty has drawn the prompt and gone quiet', async () => {
    const { s, taskId, dispatchId } = seeded()
    const h = rig({ state: () => s })
    h.registry.open({ id: 'pty_t', file: 'claude', args: [], opts: { cwd: repo, cols: 120, rows: 30, env: {} },
      meta: { kind: 'session', id: 'ses_1', restore: { accountId: 'acc1' } } })
    const pty = h.spawned[0].pty
    const at: Array<[number, string]> = []
    let drewAt = 0
    vi.spyOn(h.registry, 'write').mockImplementation((_id, data) => {
      at.push([Date.now(), data])
      if (at.length > 1) return
      // The session draws the prompt for 300 ms after it was typed
      const until = Date.now() + 300
      const drawing = setInterval(() => {
        if (Date.now() >= until) return clearInterval(drawing)
        drewAt = Date.now()
        pty.emit('x')
      }, 20)
    })
    await h.spawner!.startWorker({ ...startArgs(taskId, dispatchId), terminal: 'ses_1', terminalCwd: repo, terminalProvider: 'claude', terminalAccountId: 'acc1' })
    expect(at.map(([, d]) => d)).toEqual([expect.any(String), '\r'])
    expect(drewAt).toBeGreaterThan(at[0][0])
    expect(at[1][0] - drewAt).toBeGreaterThanOrEqual(ENTER_QUIET_MS)
  })
  // Mobile M3b design §4.1: the prompt would go into the menu that session shows, and its Enter pick the first choice
  it('a prompt typed into a session waits for a question it asks a person to be answered', async () => {
    const { s, taskId, dispatchId } = seeded()
    let asked = 0
    const h = rig({ state: () => s, asks: async (id) => id === 'ses_1' && ++asked <= 2 })
    h.registry.open({ id: 'pty_1', file: 'x', args: [], opts: { cwd: repo, cols: 80, rows: 24, env: {} }, meta: { kind: 'session', id: 'ses_1', restore: { accountId: 'acc1' } } })
    const at: number[] = []
    vi.spyOn(h.registry, 'write').mockImplementation(() => void at.push(asked))
    await h.spawner!.startWorker({ ...startArgs(taskId, dispatchId), terminal: 'ses_1', terminalCwd: repo, terminalProvider: 'claude', terminalAccountId: 'acc1' })
    expect(at).toHaveLength(2)
    expect(at[0]).toBeGreaterThanOrEqual(3)
  })
  it('says it is retiring from the moment closeAndSettle is called', async () => {
    const h = rig()
    expect(h.spawner!.isRetiring()).toBe(false)
    const settling = h.spawner!.closeAndSettle(1_000)
    expect(h.spawner!.isRetiring()).toBe(true)
    await settling
  })
})

// S6 R5, R6: the roll's respawn, over the same SessionManager; R6: every session this Host starts is
// marked as its own; R19: a Host roll moves the Dispatch's tail with it.
describe('the roll spawn (S6 R5, R6)', () => {
  /** rig, plus what these tests name: the accounts fixture, the profile, a folder to spawn in, and a
   *  seeded Dispatch whose session can be moved. */
  const spawnerRig = async () => {
    const accounts = JSON.parse(await fs.readFile(path.join(profile, 'accounts.json'), 'utf8')).accounts
    const seed = seeded()
    const box = { state: seed.s }
    const h = rig({ state: () => box.state })
    return {
      spawner: h.spawner!,
      registry: h.registry,
      spawned: h.spawned,
      accounts,
      cwd: repo,
      profileDir: profile,
      dispatchId: seed.dispatchId,
      workerArgs: () => startArgs(seed.taskId, seed.dispatchId),
      setDispatchSession: (dispatchId: string, sessionId: string) => {
        box.state = { ...box.state, dispatches: box.state.dispatches.map((x) => (x.id === dispatchId ? { ...x, sessionId } : x)) }
      }
    }
  }
  it('rollSpawn throws until prepareRollSpawn has run, and then spawns synchronously with the note it was given', async () => {
    const h = await spawnerRig()
    const account = h.accounts[0]
    expect(() => h.spawner.rollSpawn({ account, cwd: h.cwd, rollAccountIds: [account.id] })).toThrow(/prepare/)
    await h.spawner.prepareRollSpawn(account, h.cwd)
    const info = h.spawner.rollSpawn({ account, cwd: h.cwd, rollAccountIds: [account.id], restoreExtra: { rolledBy: 'host', rolledFrom: 's0' } })
    const pty = h.registry.sessionPty(info.id)!
    expect(h.registry.metaOf(pty)?.restore).toMatchObject({ rolledBy: 'host', rolledFrom: 's0', accountId: account.id })
  })
  // Claude Code 2.1.358 asks whose conversation it is on every roll. The size is the registry's: the apps and controllers
  // that show the session set it there, past the SessionManager
  it('answers Claude’s question about another account’s conversation, at the size the registry gave the pty, and says so', async () => {
    const h = await spawnerRig()
    const account = h.accounts[0]
    await h.spawner.prepareRollSpawn(account, h.cwd)
    const told: unknown[] = []
    h.spawner.onOwnerQuestion!((e) => told.push(e))
    const info = h.spawner.rollSpawn({ account, cwd: h.cwd, rollAccountIds: [account.id], resumeSessionId: 'sess-9' })
    const pty = h.registry.sessionPty(info.id)!
    const keys: string[] = []
    h.spawned[0].pty.write = (d: string) => void keys.push(d)
    h.registry.resize(pty, 82, 26)
    const recorded = path.join(__dirname, '../core/sessions/ownerQuestions.recorded.json')
    const [question, onLogin] = (JSON.parse(await fs.readFile(recorded, 'utf8')) as { organization: string[] }).organization
    h.spawned[0].pty.emit(question)
    await vi.waitFor(() => expect(keys).toEqual(['\x1b[B']), 3_000)
    h.spawned[0].pty.emit(onLogin)
    await vi.waitFor(() => expect(keys).toEqual(['\x1b[B', '\x1b[B']), 3_000)
    expect(told).toEqual([{ sessionId: info.id, asked: true }])
  })
  // An agent-started session's tab closes when it ends (2026-10-20): a roll keeps who started the chain
  it('rollSpawn writes who started the chain into the note', async () => {
    const h = await spawnerRig()
    const account = h.accounts[0]
    await h.spawner.prepareRollSpawn(account, h.cwd)
    const info = h.spawner.rollSpawn({ account, cwd: h.cwd, rollAccountIds: [account.id], startedBy: 'agent', restoreExtra: { rolledBy: 'host', rolledFrom: 's0' } })
    expect(info.startedBy).toBe('agent')
    expect(h.registry.metaOf(h.registry.sessionPty(info.id)!)?.restore).toMatchObject({ startedBy: 'agent' })
  })
  // Agent Control Plane release 1 (design §4.5): a roll's respawn is synchronous, so its prepare resolves the
  // target account's shared servers and the respawn starts with them
  it('a roll respawn starts with the shared MCP servers resolved for the account it rolls onto', async () => {
    const h = await spawnerRig()
    const account = h.accounts[0]
    await writeExtensionRegistry(h.profileDir, { version: 1, entries: [
      // A remote server: given directly, so this needs no Gateway (release 2 sends stdio servers through the Host's)
      { id: 'mcp-docs', kind: 'mcp', name: 'docs', transport: 'http', url: 'https://mcp.example.com/mcp', env: {},
        providers: ['claude', 'codex'], importedFrom: 'acc0', enabled: true }
    ] })
    await h.spawner.prepareRollSpawn(account, h.cwd)
    h.spawner.rollSpawn({ account, cwd: h.cwd, rollAccountIds: [account.id] })
    const last = h.spawned[h.spawned.length - 1]
    const cmd = Array.isArray(last.args) ? last.args.join(' ') : last.args
    expect(cmd).toContain('--mcp-config')
  })
  // Observe mode (ruling M1): the mode sessions start in is the one the Host keeps in audit-policy.json, read at every
  // refresh; the app-settings key it replaced is not read
  it('resolves the policy mode from audit-policy.json, not from app-settings.json', async () => {
    const h = await spawnerRig()
    const account = h.accounts[0]
    await fs.writeFile(path.join(h.profileDir, 'app-settings.json'), JSON.stringify({ controlPlanePolicyMode: 'observe' }))
    await h.spawner.capabilities!.refresh(account)
    expect(h.spawner.capabilities!.get(account)?.context.policyMode).toBe('compatibility')
    await writeAuditPolicy(h.profileDir, { ...STARTER_POLICY, mode: 'observe' })
    await h.spawner.capabilities!.refresh(account)
    expect(h.spawner.capabilities!.get(account)?.context.policyMode).toBe('observe')
  })
  // Agent Profiles design §7: a roll keeps the session's profile, so the account it rolls onto gets that profile's
  // servers (its prepare resolves them with the profile) and the new session's info and note keep the id
  it('a roll respawn of a session started from an agent profile keeps the profile, its exclusions and its id', async () => {
    const h = await spawnerRig()
    const account = h.accounts[0]
    const mcp = (id: string, name: string) => ({ id, kind: 'mcp' as const, name, transport: 'http' as const, url: `https://mcp.example.com/${name}`,
      env: {}, providers: ['claude' as const, 'codex' as const], importedFrom: 'acc0', enabled: true })
    await writeExtensionRegistry(h.profileDir, { version: 1, entries: [mcp('mcp-docs', 'docs'), mcp('mcp-linear', 'linear')] })
    await writeAgentProfiles(h.profileDir, { version: 1, profiles: [{ id: 'ap_x', name: 'X', status: 'active', accountIds: [account.id],
      mcpExclude: ['mcp-linear'], permission: 'inherit', sandbox: false, createdAt: NOW, updatedAt: NOW }] })
    await h.spawner.prepareRollSpawn(account, h.cwd, 'ap_x')
    const info = h.spawner.rollSpawn({ account, cwd: h.cwd, rollAccountIds: [account.id], agentProfileId: 'ap_x', restoreExtra: { rolledBy: 'host', rolledFrom: 's0' } })
    expect(info.agentProfileId).toBe('ap_x')
    expect(h.registry.metaOf(h.registry.sessionPty(info.id)!)?.restore).toMatchObject({ agentProfileId: 'ap_x' })
    const config = JSON.stringify(h.spawned[h.spawned.length - 1])
    expect(config).toContain('--mcp-config')
    const file = /--mcp-config","([^"]+)"/.exec(config)?.[1]
    expect(file).toBeDefined()
    const written = await fs.readFile(JSON.parse(`"${file}"`) as string, 'utf8')
    expect(written).toContain('docs')
    expect(written).not.toContain('linear')
    // Without a profile: every shared server, and no id
    await h.spawner.prepareRollSpawn(account, h.cwd)
    const plain = h.spawner.rollSpawn({ account, cwd: h.cwd, rollAccountIds: [account.id] })
    expect(plain).not.toHaveProperty('agentProfileId')
  })
  // Task 4's deferred minor, folded into the final fix wave: a caller's own bypassPermissions wins over the profile's
  // permission at the spawner too. A roll is the Host's caller that passes both: the bypass its session started with
  it("a roll's explicit bypassPermissions wins over its profile's permission, both ways", async () => {
    const h = await spawnerRig()
    const account = h.accounts[0]
    await fs.writeFile(path.join(h.profileDir, 'app-settings.json'), JSON.stringify({ agentPermissionMode: 'manual' }))
    const P = (id: string, permission: AgentProfile['permission']): AgentProfile => ({
      id, name: id, status: 'active', accountIds: [account.id], mcpExclude: [], permission, sandbox: false, createdAt: NOW, updatedAt: NOW
    })
    await writeAgentProfiles(h.profileDir, { version: 1, profiles: [P('ap_ask', 'ask'), P('ap_bypass', 'bypass')] })
    const SKIP = /--dangerously-skip-permissions/
    const last = (): string => JSON.stringify(h.spawned[h.spawned.length - 1].args)
    await h.spawner.prepareRollSpawn(account, h.cwd, 'ap_ask')
    h.spawner.rollSpawn({ account, cwd: h.cwd, rollAccountIds: [account.id], agentProfileId: 'ap_ask', bypassPermissions: true })
    expect(last()).toMatch(SKIP)
    await h.spawner.prepareRollSpawn(account, h.cwd, 'ap_bypass')
    h.spawner.rollSpawn({ account, cwd: h.cwd, rollAccountIds: [account.id], agentProfileId: 'ap_bypass', bypassPermissions: false })
    expect(last()).not.toMatch(SKIP)
  })
  // Mobile M3b design §4.1: Codex tells nobody but a hook that it asks for a permission. The hook runs in a shared daemon's
  // environment where there is one, which is another session's
  it('a Codex terminal that may ask takes the hook that says when, unless its tools would run in a shared daemon', async () => {
    await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
      { id: 'acc2', label: 'two', configDir: path.join(dir, 'cfg2'), color: '#888', createdAt: NOW, provider: 'codex' }
    ] }))
    for (const [mode, daemonless] of [['manual', true], ['manual', false], ['yolo', true]] as const) {
      await fs.writeFile(path.join(profile, 'app-settings.json'), JSON.stringify({ agentPermissionMode: mode }))
      const h = rig({ codexNoDaemon: Object.assign(() => daemonless, { warm: async () => {} }) })
      const { id } = await h.spawner!.createSession({ accountId: 'acc2', cwd: repo, rollAccountIds: [] })
      const told = mode === 'manual' && daemonless
      const args = (h.spawned[0].args as string[]).filter((a) => a.startsWith('hooks.')).map((a) => a.split('=')[0])
      expect(args).toEqual(told ? ['hooks.PermissionRequest', 'hooks.state'] : [])
      expect(h.spawned[0].opts.env.ASTERA_HOOK_OUT).toBe(told ? hookEventsFileIn(hookEventsDirIn(profile), id) : undefined)
    }
  })
  // Sandbox design §6: a roll's successor stays in the sandbox its chain started in. The coordinator carries the flag
  // (codexCoordinator.test.ts); the prepare reads the folder for it before the kill, and the respawn starts in it
  it('a roll respawn of a sandboxed session is prepared for the sandbox and starts in it', async () => {
    await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
      { id: 'acc2', label: 'two', configDir: path.join(dir, 'cfg2'), color: '#888', createdAt: NOW, provider: 'codex' }
    ] }))
    const h = rig({ codexNoDaemon: Object.assign(() => true, { warm: async () => {} }) })
    const account = JSON.parse(await fs.readFile(path.join(profile, 'accounts.json'), 'utf8')).accounts[0]
    await h.spawner!.prepareRollSpawn(account, repo, 'ap_box', true)
    const info = h.spawner!.rollSpawn({ account, cwd: repo, rollAccountIds: [account.id], agentProfileId: 'ap_box', sandbox: true, bypassPermissions: true })
    const args = h.spawned[0].args as string[]
    expect(args).toContain('default_permissions="astera"')
    expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(info.sandboxed).toBe(true)
    expect(h.registry.metaOf(h.registry.sessionPty(info.id)!)?.restore).toMatchObject({ sandboxed: true })
    // A chain that is not sandboxed rolls as today
    const plain = h.spawner!.rollSpawn({ account, cwd: repo, rollAccountIds: [account.id], bypassPermissions: true })
    expect(h.spawned[1].args).toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(plain).not.toHaveProperty('sandboxed')
  })
  // Task E (2026-10-28, fix round 1): a sandboxed Codex session the Host starts keeps read-only the Host's profile folder
  // and the places Astera writes code or an installer to and runs unsandboxed — the updater cache on every OS, and on
  // Windows the Host runtime and the session-`.cmd` junction — with the app key in the profile still denied. The list is
  // exposed so the Host's chat sessions get the same (rollingWiring), checked by the wiring guard below
  // Task K: a sandboxed Task's check runs as this spawner's session manager builds it, for the attempt's registered account,
  // and every check starts without what the Credentials list hides in its folder (Q5)
  it("launches a sandboxed Codex Task's check as `codex sandbox` for a registered account, and refuses an unknown one", async () => {
    await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
      { id: 'acc2', label: 'two', configDir: path.join(dir, 'cfg2'), color: '#888', createdAt: NOW, provider: 'codex' }
    ] }))
    const runnerPath = path.join(dir, 'sandbox-check.js')
    await fs.writeFile(runnerPath, '')
    const h = rig({ checkRunnerPath: runnerPath })
    const launch = await h.spawner!.checkLaunch!({ accountId: 'acc2', cwd: repo, command: 'npm test' })
    const args = launch.args as string[]
    expect(args).toContain('sandbox')
    expect(args.some((a) => a.startsWith('permissions='))).toBe(true)
    expect(launch.env.npm_config_cache).toBeDefined()
    // Fix round 2: on Windows through the Host's runner, the check's shell saying it started first; elsewhere as before
    if (process.platform === 'win32') {
      expect(args.slice(args.indexOf('--') + 1)).toEqual(['cmd.exe', '/d', '/s', '/c', `echo ${CHECK_STARTED_MARK}& npm test`])
      expect([launch.file, ...args.slice(0, 2)]).toEqual([process.execPath, runnerPath, CODEX_CHECK_FLAG])
      expect(launch.env.ELECTRON_RUN_AS_NODE).toBe('1')
    } else {
      expect(args.slice(args.indexOf('--') + 1)).toEqual(['sh', '-c', 'npm test'])
      expect(launch.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    }
    await expect(h.spawner!.checkLaunch!({ accountId: 'gone', cwd: repo, command: 'npm test' })).rejects.toThrow(/gone/)
    expect(h.spawner!.checkEnv!({ PATH: '/x' }, repo)).toEqual({ env: { PATH: '/x' }, hidden: [] })
    // Fix round 2: a check's words name the account by its name
    expect(await h.spawner!.accountName!('acc2')).toBe('two')
    expect(await h.spawner!.accountName!('gone')).toBeNull()
    // A runner that was not built is no runner: a Windows Codex check is then refused, not run to fail as the code's fault
    const unbuilt = rig({ checkRunnerPath: path.join(dir, 'not-built', 'sandbox-check.js') })
    if (process.platform === 'win32')
      await expect(unbuilt.spawner!.checkLaunch!({ accountId: 'acc2', cwd: repo, command: 'npm test' })).rejects.toThrow('SANDBOX_UNAVAILABLE: no-check-runner')
  })

  it("a sandboxed Codex session from the Host keeps read-only the profile and Astera's own run locations", async () => {
    await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
      { id: 'acc2', label: 'two', configDir: path.join(dir, 'cfg2'), color: '#888', createdAt: NOW, provider: 'codex' }
    ] }))
    // Task E fix rounds 3 and 5: the run locations are named only where they are, as spelled in the Host's list, and each
    // start names them where namedPathFor puts them for its folders. The updater cache is reached through a linked folder,
    // as a dotfile manager's ~/.cache is (a junction on Windows, which needs no privilege): outside the session's writable
    // folders the start follows it; under /tmp (Linux's temp folder, which this fixture is in there) the session could
    // repoint it, so it stays as given and Codex refuses its commands. On Windows the Host runtime (in the profile, with
    // no LOCALAPPDATA) and Astera's own %LOCALAPPDATA%\astera are there
    const home = path.join(dir, 'home')
    const env = hostEnv()
    const cache = path.join(dir, 'dots', 'astera-updater')
    await fs.mkdir(cache, { recursive: true })
    const linked = updaterCacheDir(process.platform, env, home)
    await fs.mkdir(path.dirname(linked), { recursive: true })
    await fs.symlink(cache, linked, process.platform === 'win32' ? 'junction' : 'dir')
    if (process.platform === 'win32') {
      await fs.mkdir(path.join(profile, 'host-runtime'), { recursive: true })
      await fs.mkdir(path.join(home, 'AppData', 'Local', 'astera'), { recursive: true })
    }
    // The app key, as the Host makes it before any session starts (index.ts ensureAppKey): on Windows a file entry that is
    // not there is left out (fix round 6), so the fixture makes it
    await fs.mkdir(path.join(profile, 'host'), { recursive: true })
    await fs.writeFile(path.join(profile, 'host', 'app.key'), 'k')
    const real = (p: string): string => realpathSync.native(p).replace(/\\/g, '/')
    const spelled = (p: string): string => p.replace(/\\/g, '/')
    const h = rig({ env, codexNoDaemon: Object.assign(() => true, { warm: async () => {} }) })
    const account = JSON.parse(await fs.readFile(path.join(profile, 'accounts.json'), 'utf8')).accounts[0]
    await h.spawner!.prepareRollSpawn(account, repo, undefined, true)
    h.spawner!.rollSpawn({ account, cwd: repo, rollAccountIds: [account.id], sandbox: true, bypassPermissions: true })
    const permissions = (h.spawned[0].args as string[]).find((a) => a.startsWith('permissions='))!
    expect(permissions).toContain(`${JSON.stringify(real(profile))}="read"`)
    expect(permissions).toContain(`${JSON.stringify(`${real(profile)}/host/app.key`)}="deny"`)
    const linkInTemp = process.platform !== 'win32' && /^(\/private)?\/tmp\//.test(spelled(linked))
    if (linkInTemp) expect(permissions).toContain(`${JSON.stringify(spelled(linked))}="read"`)
    else {
      expect(permissions).toContain(`${JSON.stringify(real(cache))}="read"`)
      expect(permissions).not.toContain(spelled(linked))
    }
    // The spawner exposes the whole read-only list as spelled (rollingWiring hands it to the chat manager); every entry
    // is a read, named for this session
    const readOnly = h.spawner!.readOnly!
    expect(readOnly).toContain(spelled(profile))
    expect(readOnly).toContain(spelled(linked))
    if (process.platform === 'win32') {
      expect(readOnly).toContain(spelled(path.join(profile, 'host-runtime')))
      // Task E fix round 2: Astera's own %LOCALAPPDATA%\astera whole (its bin, the session .cmd's junction)
      expect(readOnly).toContain(spelled(path.join(home, 'AppData', 'Local', 'astera')))
      expect(readOnly.some((p) => p.endsWith('/astera/app'))).toBe(false)
    }
    const writable = codexWritableFolders({ platform: process.platform, cwd: repo, layout: await gitLayoutOf(repo), env })
    for (const r of readOnly) expect(permissions, r).toContain(`${JSON.stringify(namedPathFor(r, writable, process.platform).path)}="read"`)
  })
  // Task E fix round 4: the Host makes the folders Astera owns and writes into (electron-updater's cache; on Windows the
  // Host runtime) before it builds the list, so they are always named, each a real folder (no placeholder); it names no
  // other location that is not there, and makes nothing else
  it('a Host start makes the updater cache and its runtime folder, names them, and names nothing else that is not there', async () => {
    const home = path.join(dir, 'home')
    const env = hostEnv()
    const cache = updaterCacheDir(process.platform, env, home)
    const h = rig({ env })
    const readOnly = h.spawner!.readOnly!
    const spelled = (p: string): string => p.replace(/\\/g, '/')
    expect((await fs.readdir(cache))).toEqual([])
    expect(readOnly).toContain(spelled(cache))
    if (process.platform === 'win32') {
      // No LOCALAPPDATA in this environment: the runtime goes under the profile (core/host/runtime.ts hostRuntimeBase)
      expect((await fs.readdir(path.join(profile, 'host-runtime')))).toEqual([])
      expect(readOnly).toContain(spelled(path.join(profile, 'host-runtime')))
    } else expect(await fs.stat(path.join(profile, 'host-runtime')).catch(() => null)).toBeNull()
    // Astera's own %LOCALAPPDATA%\astera is not made, so not named here
    expect(readOnly.some((p) => /\/AppData\/Local\/astera$/i.test(p))).toBe(false)
    expect(readOnly).toContain(spelled(profile))
  })
  // Task 5 fix round 1: what would refuse the sandboxed respawn is asked in its prepare, which the roll awaits before it
  // kills the session it replaces
  it('a sandboxed roll whose codex does not take --no-daemon is refused in its prepare, before the kill', async () => {
    await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
      { id: 'acc2', label: 'two', configDir: path.join(dir, 'cfg2'), color: '#888', createdAt: NOW, provider: 'codex' }
    ] }))
    const h = rig({ codexNoDaemon: Object.assign(() => false, { warm: async () => {} }) })
    const account = JSON.parse(await fs.readFile(path.join(profile, 'accounts.json'), 'utf8')).accounts[0]
    await expect(h.spawner!.prepareRollSpawn(account, repo, undefined, true)).rejects.toThrow(/^SANDBOX_UNAVAILABLE: codex-daemon codex$/)
    expect(h.spawned).toHaveLength(0)
    // The same codex rolls a chain outside the sandbox as before
    await h.spawner!.prepareRollSpawn(account, repo)
    h.spawner!.rollSpawn({ account, cwd: repo, rollAccountIds: [account.id] })
    expect(h.spawned).toHaveLength(1)
    // Task 6 fix round 1: a chat chain's respawn is an app-server, which takes no --no-daemon, so its sandbox is not
    // refused for it, and the layout is read for the Host's chat sessions
    await h.spawner!.prepareRollSpawn(account, repo, undefined, true, 'chat')
    expect(h.spawner!.sandboxLayouts!.layoutOf(account.id, repo, Date.now())).not.toBeUndefined()
  })
  it('prepareRollSpawn refuses a retiring Host and a damaged settings file, before anything is spawned', async () => {
    const h = await spawnerRig()
    await fs.writeFile(path.join(h.profileDir, 'app-settings.json'), '{ damaged')
    await expect(h.spawner.prepareRollSpawn(h.accounts[0], h.cwd)).rejects.toThrow(/app-settings\.json/)
    await h.spawner.closeAndSettle(0)
    await expect(h.spawner.prepareRollSpawn(h.accounts[0], h.cwd)).rejects.toThrow(/retir/i)
    expect(h.registry.list()).toHaveLength(0)
  })
  it('a worker it starts is marked rolledBy host and handed to onSpawned', async () => {
    const h = await spawnerRig()
    const seen: string[] = []
    h.spawner.onSpawned((info) => seen.push(info.id))
    const r = await h.spawner.startWorker(h.workerArgs())
    const pty = h.registry.sessionPty(r.sessionId)!
    expect(h.registry.metaOf(pty)?.restore.rolledBy).toBe('host')
    expect(seen).toEqual([r.sessionId])
  })
  // 2026-10-20: every session this Host starts is an agent's — a Job's worker or coordinator, or one an agent made
  it('a worker it starts is marked as started by an agent', async () => {
    const h = await spawnerRig()
    const r = await h.spawner.startWorker(h.workerArgs())
    expect(h.registry.metaOf(h.registry.sessionPty(r.sessionId)!)?.restore.startedBy).toBe('agent')
  })
  it('retarget moves the tail and readWorker ownership to the rolled session (R19)', async () => {
    const h = await spawnerRig()
    const r = await h.spawner.startWorker(h.workerArgs())
    h.spawner.retarget({ dispatchId: h.dispatchId, sessionId: 's-new', previousSessionId: r.sessionId })
    h.setDispatchSession(h.dispatchId, 's-new')
    expect(h.spawner.owns('readWorker', [{ dispatchId: h.dispatchId }])).toBe(true)
    // The rolled session's output is the Dispatch's now: the tail follows it (fix round 1).
    h.registry.open({ id: 'pty_new', file: 'claude', args: [], opts: { cwd: repo, cols: 120, rows: 30, env: {} },
      meta: { kind: 'session', id: 's-new', restore: { accountId: 'acc1' } } })
    h.spawned[1].pty.emit('after the roll\n')
    expect(await h.spawner.readWorker({ dispatchId: h.dispatchId })).toContain('after the roll')
  })
  it('prepareRollSpawn refuses a folder that is gone, as CWD_MISSING (fix round 1)', async () => {
    const h = await spawnerRig()
    await expect(h.spawner.prepareRollSpawn(h.accounts[0], path.join(dir, 'gone'))).rejects.toThrow(/CWD_MISSING/)
  })
  it('prepareRollSpawn refuses an account dropped from accounts.json since the chain was made (fix round 1)', async () => {
    const h = await spawnerRig()
    await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [] }))
    await expect(h.spawner.prepareRollSpawn(h.accounts[0], h.cwd)).rejects.toThrow(/unknown account: acc1/)
  })
  it('rollSpawn refuses once the Host is retiring, even after a prepare that succeeded (fix round 1)', async () => {
    const h = await spawnerRig()
    const account = h.accounts[0]
    await h.spawner.prepareRollSpawn(account, h.cwd)
    await h.spawner.closeAndSettle(0)
    expect(() => h.spawner.rollSpawn({ account, cwd: h.cwd, rollAccountIds: [account.id] })).toThrow(/retir/i)
    expect(h.registry.list()).toHaveLength(0)
  })
  it("hands a codex session's located rollout to onRolloutLocated (R12, fix round 1)", async () => {
    const h = rigWith({ findRollout: async () => ({ path: 'C:/cx/rollout-9.jsonl', sessionId: 'cx-9' }), locatePollMs: 5 })
    const seen: [string, string, string][] = []
    h.spawner!.onRolloutLocated((sid, thread, p) => seen.push([sid, thread, p]))
    const r = await h.spawner!.startWorker({ ...startArgs(h.taskId, h.dispatchId), provider: 'codex', accountId: 'acc2' })
    await vi.waitFor(() => expect(seen).toEqual([[r.sessionId, 'cx-9', 'C:/cx/rollout-9.jsonl']]))
  })
})

// `sessions create` (CLI spec §14): a person's session, started by the same spawn a worker takes.
describe('createHostSpawner — createSession', () => {
  it('starts the agent CLI in the folder, with the note, the hooks and the D4 environment, and announces it', async () => {
    const h = rig()
    const spawnedCb: string[] = []
    h.spawner!.onSpawned((info) => spawnedCb.push(info.id))
    const info = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, title: 'fix it', initialPrompt: 'run the tests', rollAccountIds: [] })
    expect(h.spawned).toHaveLength(1)
    const entry = h.registry.list()[0]
    expect(entry.meta).toMatchObject({ kind: 'session', id: info.id, restore: { accountId: 'acc1', cwd: repo, title: 'fix it', rolledBy: 'host' } })
    expect(h.sent).toEqual([{ t: 'pty-opened', entry }])
    const env = h.spawned[0].opts.env
    expect(env.ASTERA_SESSION).toBe(info.id)
    expect(env.CI_SECRET).toBe('kept')
    expect(Object.keys(env).filter((k) => /^(ELECTRON_RUN_AS_NODE|ASTERA_HOST_)/i.test(k))).toEqual([])
    expect(JSON.stringify(h.spawned[0].args)).toContain('run the tests')
    // The rolling hears it the way it hears a worker (a chain when it has accounts to roll onto).
    expect(spawnedCb).toEqual([info.id])
  })

  // 2026-10-20: a session made with `astera sessions create` or MCP is an agent's, and its tab closes when it ends
  it('marks a session it creates as the command says who started it', async () => {
    const h = rig()
    const info = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], startedBy: 'agent' })
    expect(info.startedBy).toBe('agent')
    expect(h.registry.list()[0].meta!.restore).toMatchObject({ startedBy: 'agent' })
    // Review M1: a person's, from a remote controller's dialog, carries nothing and keeps its tab
    const person = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [] })
    expect(person).not.toHaveProperty('startedBy')
    expect(h.registry.list()[1].meta!.restore).not.toHaveProperty('startedBy')
  })

  it('reads the permission setting as a worker start does: manual means prompts on', async () => {
    await fs.writeFile(path.join(profile, 'app-settings.json'), JSON.stringify({ agentPermissionMode: 'manual' }))
    const h = rig()
    await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [] })
    expect(JSON.stringify(h.spawned[0].args)).not.toMatch(/--dangerously-skip-permissions/)
  })

  // Agent Profiles design §5 and AC 3: the profile's explicit choice overrides the app-wide mode, both ways
  describe('with an agent profile', () => {
    const P = (over: Partial<AgentProfile>): AgentProfile => ({
      id: 'ap_000000000001', name: 'Reviewer', status: 'active', accountIds: ['acc1'], mcpExclude: [], permission: 'inherit', sandbox: false,
      createdAt: NOW, updatedAt: NOW, ...over
    })
    const SKIP = /--dangerously-skip-permissions/

    // Sandbox design §6: the Host's spawn reads the switch from the profile, prepares the folder for it, and starts the
    // Codex session in Codex's sandbox; the same codex from a profile with the switch off starts as today
    it('a sandboxed profile starts its Codex session in the sandbox, and an unsandboxed one as today', async () => {
      await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
        { id: 'acc2', label: 'two', configDir: path.join(dir, 'cfg2'), color: '#888', createdAt: NOW, provider: 'codex' }
      ] }))
      await writeAgentProfiles(profile, { version: 1, profiles: [
        P({ id: 'ap_box', name: 'Boxed', accountIds: ['acc2'], permission: 'bypass', sandbox: true }),
        P({ id: 'ap_open', name: 'Open', accountIds: ['acc2'], permission: 'bypass' })
      ] })
      const h = rig({ codexNoDaemon: Object.assign(() => true, { warm: async () => {} }), findRollout: async () => null })
      const boxed = await h.spawner!.createSession({ accountId: 'acc2', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_box' })
      const args = h.spawned[0].args as string[]
      expect(args.slice(args.indexOf('-a'), args.indexOf('-a') + 2)).toEqual(['-a', 'never'])
      expect(args).toContain('default_permissions="astera"')
      expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox')
      expect(boxed.sandboxed).toBe(true)
      expect(h.registry.list()[0].meta!.restore).toMatchObject({ agentProfileId: 'ap_box', sandboxed: true })
      const open = await h.spawner!.createSession({ accountId: 'acc2', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_open' })
      expect(h.spawned[1].args).toContain('--dangerously-bypass-approvals-and-sandbox')
      expect(h.spawned[1].args).not.toContain('-a')
      expect(open).not.toHaveProperty('sandboxed')
    })

    // Sandbox design §6 (Task 7): a sandboxed profile's Claude session reads the sandbox twin of its settings file, from the
    // Host's own StatusLineManager, and an old Claude starts nothing; the Host's chat sessions are handed the same start
    it('a sandboxed profile starts its Claude session in Claude’s sandbox, and an unsandboxed one as today', async () => {
      await writeAgentProfiles(profile, { version: 1, profiles: [P({ id: 'ap_box', name: 'Boxed', sandbox: true }), P({ id: 'ap_open', name: 'Open' })] })
      const version = (v: string) => Object.assign(() => v, { warm: async () => {} })
      const h = rig({ claudeVersion: version('2.1.310') })
      const settingsOf = (i: number): string => {
        const args = h.spawned[i].args as string[]
        return args[args.indexOf('--settings') + 1]
      }
      const boxed = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_box' })
      // Its scope's twin, in a folder of its own (final fix pass, C1)
      expect(settingsOf(0)).toMatch(/sandbox-settings[\\/][0-9a-f]{16}[\\/]astera-statusline-settings-sandbox\.json$/)
      // The denied places are the Host's home's
      const deny: string[] = JSON.parse(await fs.readFile(settingsOf(0), 'utf8')).permissions.deny
      expect(deny.some((r) => r.startsWith('Read(//') && r.endsWith('/home/.ssh/**)'))).toBe(true)
      expect(boxed.sandboxed).toBe(true)
      expect(h.registry.list()[0].meta!.restore).toMatchObject({ agentProfileId: 'ap_box', sandboxed: true })
      const open = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_open' })
      expect(settingsOf(1)).toMatch(/astera-statusline-settings\.json$/)
      expect(open).not.toHaveProperty('sandboxed')
      // A chat of the same scope (the folder's layout, and the session's environment, which names the same denied places)
      // takes the chat file from the same folder
      // The scope as a start makes it (scopeOf: with the folder and the way to look at links, Task E fix round 5); one built
      // by hand names its paths as given, which on macOS (/var into /private/var) is another scope with no twin (CI fix)
      const scope = h.spawner!.claudeSandbox!.scopeOf('acc1', repo, h.spawned[0].opts.env)!
      expect(scope).toMatchObject({ layout: process.platform === 'win32' ? null : await gitLayoutOf(repo), cwd: repo })
      const chat = h.spawner!.claudeSandbox!.chatArgs(false, scope)
      expect(chat?.[1]).toMatch(/sandbox-settings[\\/][0-9a-f]{16}[\\/]astera-sandbox-chat-settings\.json$/)
      expect(path.dirname(chat![1].replace(/\//g, path.sep))).toBe(path.dirname(settingsOf(0).replace(/\//g, path.sep)))
      // Task 7 fix round 1: npm's cache goes in the temp folder the spawner was given (none for Claude on Windows, which has
      // no shell sandbox), never the real one in a test
      const cache = path.join(dir, 'tmp', 'astera-npm-cache')
      expect(await fs.stat(cache).then(() => true, () => false)).toBe(process.platform !== 'win32')
      if (process.platform !== 'win32') expect(h.spawned[0].opts.env.npm_config_cache).toBe(cache.replace(/\\/g, '/'))
      else expect(h.spawned[0].opts.env).not.toHaveProperty('npm_config_cache')
      const old = rig({ claudeVersion: version('2.1.305') })
      await expect(old.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_box' })).rejects.toThrow(
        /^SANDBOX_UNAVAILABLE: cli-too-old claude 2\.1\.305 2\.1\.306$/
      )
      expect(old.spawned).toHaveLength(0)
    })

    // Windows readiness (sandbox design §6): the spawner's own question is the one its prepares ask, and an account whose
    // Codex home is not set up starts nothing, naming the account the app offers to set up
    it.runIf(process.platform === 'win32')('a sandboxed win32 Codex start on an account not set up opens nothing', async () => {
      await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
        { id: 'acc2', label: 'two', configDir: path.join(dir, 'cfg2'), color: '#888', createdAt: NOW, provider: 'codex' }
      ] }))
      await writeAgentProfiles(profile, { version: 1, profiles: [P({ id: 'ap_box', name: 'Boxed', accountIds: ['acc2'], sandbox: true })] })
      const asked: Array<string | null> = []
      const h = rig({
        codexNoDaemon: Object.assign(() => true, { warm: async () => {} }),
        findRollout: async () => null,
        codexWindowsReady: async ({ codexHome }) => (asked.push(codexHome), 'not-set-up')
      })
      await expect(h.spawner!.createSession({ accountId: 'acc2', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_box' })).rejects.toThrow(
        /^SANDBOX_UNAVAILABLE: windows-setup codex acc2$/
      )
      expect(asked).toEqual([path.join(dir, 'cfg2')])
      expect(h.spawned).toHaveLength(0)
      // The Host's chat sessions are handed the same question
      expect(h.spawner!.codexWindowsReady).toBeDefined()
      expect(await h.spawner!.codexWindowsReady!({ codexHome: 'x', env: {} })).toBe('not-set-up')
    })

    // The elevated sandbox's own account cannot read the person's global excludes: the Host's prepare copies them into its
    // temp folder, one file for this profile, and the session's git reads the copy; the chat sessions get the same writer
    it.runIf(process.platform === 'win32')('a sandboxed win32 Codex session from the Host reads a copy of the person’s global excludes', async () => {
      await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
        { id: 'acc2', label: 'two', configDir: path.join(dir, 'cfg2'), color: '#888', createdAt: NOW, provider: 'codex' }
      ] }))
      await writeAgentProfiles(profile, { version: 1, profiles: [P({ id: 'ap_box', name: 'Boxed', accountIds: ['acc2'], sandbox: true })] })
      await fs.mkdir(path.join(dir, 'home', '.config', 'git'), { recursive: true })
      await fs.writeFile(path.join(dir, 'home', '.config', 'git', 'ignore'), '*.secret\n')
      const h = rig({ codexNoDaemon: Object.assign(() => true, { warm: async () => {} }), findRollout: async () => null })
      await h.spawner!.createSession({ accountId: 'acc2', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_box' })
      const file = codexExcludesFileOf(path.join(dir, 'tmp'), profile)
      expect(await fs.readFile(file, 'utf8')).toBe('*.secret\n')
      // Not a repository, so no safe directory before it
      expect(h.spawned[0].opts.env).toMatchObject({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.excludesFile', GIT_CONFIG_VALUE_0: file })
      expect(await h.spawner!.codexExcludes!()).toBe(file)
    })

    // Final fix pass (C3, the person's decision): a session a sandboxed session asks for starts in the sandbox whatever
    // profile it names, or none; where its CLI has no sandbox (Claude Code on Windows) it is refused rather than started
    // without one. A caller that is not sandboxed is unchanged (the tests above)
    it('a sandboxed caller’s session starts sandboxed whatever its profile, or is refused where its CLI has none', async () => {
      await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
        { id: 'acc1', label: 'one', configDir: path.join(dir, 'cfg1'), color: '#888', createdAt: NOW, provider: 'claude' },
        { id: 'acc2', label: 'two', configDir: path.join(dir, 'cfg2'), color: '#888', createdAt: NOW, provider: 'codex' }
      ] }))
      await writeAgentProfiles(profile, { version: 1, profiles: [P({ id: 'ap_open', name: 'Open', accountIds: ['acc2'], permission: 'bypass' })] })
      const h = rig({ codexNoDaemon: Object.assign(() => true, { warm: async () => {} }), findRollout: async () => null, claudeVersion: Object.assign(() => '2.1.310', { warm: async () => {} }) })
      for (const [i, agentProfileId] of [[0, 'ap_open'], [1, undefined]] as const) {
        const info = await h.spawner!.createSession({ accountId: 'acc2', cwd: repo, rollAccountIds: [], sandbox: true, ...(agentProfileId ? { agentProfileId } : {}) })
        const args = h.spawned[i].args as string[]
        expect(args).toContain('default_permissions="astera"')
        expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox')
        expect(info.sandboxed).toBe(true)
        expect(h.registry.list()[i].meta!.restore).toMatchObject({ sandboxed: true })
        // Claude shell sandbox design D5: it must be, and its note says so, so its rolls are held to it too
        expect(info.sandboxRequired).toBe(true)
        expect(h.registry.list()[i].meta!.restore).toMatchObject({ sandboxRequired: true })
      }
      if (process.platform === 'win32') {
        // With no Codex account registered, a Claude shell has no sandbox to borrow (Task 4 review M1: a registered one
        // is borrowed logged in or not)
        await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
          { id: 'acc1', label: 'one', configDir: path.join(dir, 'cfg1'), color: '#888', createdAt: NOW, provider: 'claude' }
        ] }))
        await expect(h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], sandbox: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: no-sandbox claude$/)
        expect(h.spawned).toHaveLength(2)
      } else {
        const claude = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], sandbox: true })
        expect(claude.sandboxed).toBe(true)
      }
    })

    // Claude shell sandbox design D4 and D5 (Task 4): on Windows the Host decides the route for a Claude session's shell
    // under the Codex account it reads from accounts.json: a forced start with no Codex account registered is refused for
    // that (`no-sandbox claude`), and one with a registered account, logged out here (Task 4 review M1: `codex sandbox`
    // needs no login), goes on to ask its codex (here a version probe that finds none: `cli-missing codex`). Off Windows a
    // forced Claude start runs in Claude's own sandbox
    it.runIf(process.platform === 'win32')('a forced Claude start on Windows asks the route of the default Codex account in accounts.json', async () => {
      const cx = path.join(dir, 'cfg2')
      const claudeAccount = { id: 'acc1', label: 'one', configDir: path.join(dir, 'cfg1'), color: '#888', createdAt: NOW, provider: 'claude' }
      await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [claudeAccount] }))
      const missing = Object.assign((): undefined => undefined, { warm: async () => {} })
      const h = rig({ findRollout: async () => null, claudeVersion: Object.assign(() => '2.1.310', { warm: async () => {} }), codexVersion: missing })
      await expect(h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], sandbox: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: no-sandbox claude$/)
      await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [claudeAccount, { id: 'acc2', label: 'two', configDir: cx, color: '#888', createdAt: NOW, provider: 'codex' }] }))
      await expect(h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], sandbox: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: cli-missing codex$/)
      expect(h.spawned).toHaveLength(0)
    })

    // Task K fix rounds 1 and 2 (the controller's rulings, after E2): a reviewer of work a profile's switch sandboxed asks
    // for its CLI's sandbox and allows deny rules only where that CLI has none: a Claude reviewer on Windows starts as a
    // sandboxed profile's Claude session does there (deny-only), not refused. Without that allowance, which a reviewer of
    // a sandboxed session's work never gets (review.ts), a forced sandbox there is still refused (C3)
    it('a reviewer’s forced sandbox starts a Claude session on Windows with its deny rules only, not refused', async () => {
      const { s, taskId, dispatchId } = seeded('acc1', 'claude')
      const h = rig({ state: () => s, claudeVersion: Object.assign(() => '2.1.310', { warm: async () => {} }) })
      const started = await h.spawner!.startWorker({ ...startArgs(taskId, dispatchId), sandbox: true, sandboxDenyOnly: true })
      expect(started.sandboxKind).toBe(process.platform === 'win32' ? 'deny-only' : 'sandbox')
      if (process.platform === 'win32')
        await expect(h.spawner!.startWorker({ ...startArgs(taskId, dispatchId), sandbox: true })).rejects.toThrow(/SANDBOX_UNAVAILABLE: no-sandbox claude/)
    })

    // C3: every worker of a Job a sandboxed session made starts in the sandbox whatever profile its Task names; the worker
    // of a Task a sandboxed session added does too; any other worker is unchanged
    it('a worker of a Job or Task a sandboxed session made starts sandboxed', async () => {
      const daemonless = Object.assign(() => true, { warm: async () => {} })
      const h = rigWith({ findRollout: async () => null, codexNoDaemon: daemonless })
      const st = h.box.state
      const jobId = st.runs.find((r) => r.id === st.tasks.find((t) => t.id === h.taskId)!.runId)!.jobId
      h.box.state = { ...st, jobs: st.jobs.map((j) => (j.id === jobId ? { ...j, sandboxed: true as const } : j)) }
      await h.spawner!.startWorker({ ...startArgs(h.taskId, h.dispatchId), provider: 'codex', accountId: 'acc2' })
      expect(h.spawned[0].args).toContain('default_permissions="astera"')
      expect(h.registry.list()[0].meta!.restore).toMatchObject({ sandboxed: true })
      // The same Job unmarked: a worker as today
      const plain = rigWith({ findRollout: async () => null, codexNoDaemon: daemonless })
      await plain.spawner!.startWorker({ ...startArgs(plain.taskId, plain.dispatchId), provider: 'codex', accountId: 'acc2' })
      expect(plain.spawned[0].args).not.toContain('default_permissions="astera"')
      expect(plain.registry.list()[0].meta!.restore).not.toHaveProperty('sandboxed')
    })

    it('a bypass profile starts unattended while the app-wide mode is manual, and its id rides the note', async () => {
      await fs.writeFile(path.join(profile, 'app-settings.json'), JSON.stringify({ agentPermissionMode: 'manual' }))
      await writeAgentProfiles(profile, { version: 1, profiles: [P({ id: 'ap_b', permission: 'bypass' })] })
      const h = rig()
      const info = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_b' })
      expect(JSON.stringify(h.spawned[0].args)).toMatch(SKIP)
      expect(info.agentProfileId).toBe('ap_b')
      expect(h.registry.list()[0].meta!.restore).toMatchObject({ bypassPermissions: true, agentProfileId: 'ap_b' })
    })

    it('an ask profile asks while the app-wide mode is yolo', async () => {
      await writeAgentProfiles(profile, { version: 1, profiles: [P({ id: 'ap_a', permission: 'ask' })] })
      const h = rig()
      await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_a' })
      expect(JSON.stringify(h.spawned[0].args)).not.toMatch(SKIP)
      expect(h.registry.list()[0].meta!.restore).toMatchObject({ bypassPermissions: false })
    })

    it('an inherit profile, and no profile, read the app-wide mode as today', async () => {
      await fs.writeFile(path.join(profile, 'app-settings.json'), JSON.stringify({ agentPermissionMode: 'manual' }))
      await writeAgentProfiles(profile, { version: 1, profiles: [P({ id: 'ap_i', permission: 'inherit' })] })
      const h = rig()
      await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_i' })
      await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [] })
      expect(JSON.stringify(h.spawned[0].args)).not.toMatch(SKIP)
      expect(JSON.stringify(h.spawned[1].args)).not.toMatch(SKIP)
      expect(h.registry.list()[1].meta!.restore).not.toHaveProperty('agentProfileId')
    })

    // Ruling (b): the delete guard compares ids, so a session started by the profile's name keeps its id
    it('keeps the profile\'s id when the caller named it, and nothing for one that does not resolve, logged once', async () => {
      await fs.writeFile(path.join(profile, 'app-settings.json'), JSON.stringify({ agentPermissionMode: 'manual' }))
      await writeAgentProfiles(profile, { version: 1, profiles: [P({ id: 'ap_b', name: 'Night shift', permission: 'bypass' })] })
      const h = rig()
      const named = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], agentProfileId: 'night shift' })
      expect(named.agentProfileId).toBe('ap_b')
      expect(h.registry.list()[0].meta!.restore).toMatchObject({ agentProfileId: 'ap_b' })
      const gone = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_gone' })
      expect(gone).not.toHaveProperty('agentProfileId')
      expect(h.registry.list()[1].meta!.restore).not.toHaveProperty('agentProfileId')
      // Falls back to the app-wide mode, as before profiles
      expect(JSON.stringify(h.spawned[1].args)).not.toMatch(SKIP)
      expect(h.logs.filter((l) => l.includes('ap_gone'))).toHaveLength(1)
    })

    // Task 5 fix round 1: a store that cannot be read may hold the profile's sandbox or its `ask`, so a session that names
    // a profile is refused with the store's repair, before any process; one that names none still starts
    it('a damaged profile store refuses a session that names a profile, and starts nothing', async () => {
      await fs.writeFile(path.join(profile, 'agent-profiles.json'), '{ damaged')
      const h = rig()
      const refused = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_b' }).catch((e: unknown) => e)
      expect(refused).toBeInstanceOf(RepairNeeded)
      expect((refused as RepairNeeded).file).toBe('agent-profiles.json')
      expect(wasRefusedBeforeActing(refused)).toBe(true)
      expect(h.spawned).toHaveLength(0)
      await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [] })
      expect(h.spawned).toHaveLength(1)
    })

    // Agent Profiles design §6: a Job's worker runs as its Task's profile; a Task whose profile was deleted after it was
    // made still starts, implicit, with one log line (Review Focus 5)
    it('starts a worker as its Task\'s profile, and one whose profile is gone without it, logged once', async () => {
      await fs.writeFile(path.join(profile, 'app-settings.json'), JSON.stringify({ agentPermissionMode: 'manual' }))
      await writeAgentProfiles(profile, { version: 1, profiles: [P({ id: 'ap_b', permission: 'bypass' })] })
      const first = seeded()
      const box = { state: first.s }
      const h = rig({ state: () => box.state })
      await h.spawner!.startWorker({ ...startArgs(first.taskId, first.dispatchId), agentProfileId: 'ap_b' })
      expect(JSON.stringify(h.spawned[0].args)).toMatch(SKIP)
      expect(h.registry.list()[0].meta!.restore).toMatchObject({ agentProfileId: 'ap_b' })
      const again = seeded()
      box.state = again.s
      await expect(h.spawner!.startWorker({ ...startArgs(again.taskId, again.dispatchId), agentProfileId: 'ap_gone' })).resolves.toMatchObject({ sessionId: expect.any(String) })
      expect(JSON.stringify(h.spawned[1].args)).not.toMatch(SKIP)
      expect(h.registry.list()[1].meta!.restore).not.toHaveProperty('agentProfileId')
      expect(h.logs.filter((l) => l.includes('ap_gone'))).toHaveLength(1)
    })

    it('stamps the profile\'s use after the spawn, and a stamp that throws costs nothing', async () => {
      await writeAgentProfiles(profile, { version: 1, profiles: [P({ id: 'ap_b', permission: 'bypass' })] })
      const touched: string[] = []
      const h = rig({ touchAgentProfile: (id) => { touched.push(id); throw new Error('store locked') } })
      await expect(h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [], agentProfileId: 'ap_b' })).resolves.toMatchObject({ agentProfileId: 'ap_b' })
      await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [] })
      expect(touched).toEqual(['ap_b'])
      expect(h.logs.some((l) => l.includes('store locked'))).toBe(true)
    })
  })

  // RW-25 (docs/remote-checks.md): off Windows node-pty forks before it runs the program, so a missing one would be a
  // session answered as started that had already ended
  it('an agent that is not on this computer starts nothing, for a session, a worker and a roll', async () => {
    const seed = seeded()
    const asked: string[] = []
    const h = rig({
      state: () => seed.s,
      requireCli: (name) => {
        asked.push(name)
        throw new Error(`CLI_MISSING: ${name} is not here`)
      }
    })
    const session = await h.spawner!.createSession({ accountId: 'acc1', cwd: repo, rollAccountIds: [] }).catch((e: unknown) => e)
    expect(String(session)).toContain('CLI_MISSING: claude is not here')
    expect(wasRefusedBeforeActing(session)).toBe(true)
    await expect(h.spawner!.startWorker(startArgs(seed.taskId, seed.dispatchId))).rejects.toThrow('CLI_MISSING: claude is not here')
    const account = JSON.parse(await fs.readFile(path.join(profile, 'accounts.json'), 'utf8')).accounts[0]
    await expect(h.spawner!.prepareRollSpawn(account, repo)).rejects.toThrow('CLI_MISSING: claude is not here')
    expect(asked).toEqual(['claude', 'claude', 'claude'])
    expect(h.spawned).toHaveLength(0)
  })

  it('a folder that does not exist, or an unknown account, starts nothing and is tagged as such', async () => {
    const h = rig()
    const missing = await h.spawner!.createSession({ accountId: 'acc1', cwd: path.join(dir, 'nope'), rollAccountIds: [] }).catch((e: unknown) => e)
    expect(String(missing)).toContain('CWD_MISSING')
    expect(wasRefusedBeforeActing(missing)).toBe(true)
    const unknown = await h.spawner!.createSession({ accountId: 'acc_gone', cwd: repo, rollAccountIds: [] }).catch((e: unknown) => e)
    expect(String(unknown)).toContain('unknown account')
    expect(wasRefusedBeforeActing(unknown)).toBe(true)
    expect(h.spawned).toHaveLength(0)
  })
})

// Remote governance ruling R9-4: a warm leaves Enforce's blocker nothing to ask synchronously, Codex's --no-daemon included
describe('enforceWarm', () => {
  it('warms the CLI version for both, managed hooks for Claude and the --no-daemon question for Codex', async () => {
    const warmed: string[] = []
    const warm = enforceWarm({
      cliVersions: { warm: async (c) => void warmed.push('version:' + c) },
      managedHooks: { warm: async () => void warmed.push('hooks') },
      noDaemon: { warm: async () => void warmed.push('no-daemon') }
    })
    await warm('codex')
    expect(warmed.sort()).toEqual(['no-daemon', 'version:codex'])
    warmed.length = 0
    await warm('claude')
    expect(warmed.sort()).toEqual(['hooks', 'version:claude'])
  })
})

// Sandbox design §6: the Host names the agents' login files from accounts.json as it is when a start asks, not from
// whichever code path happened to read it last. A Host that has read nothing yet still denies a registered account's login
// file, even where the account's folder is outside the places account detection looks at.
describe('createHostSpawner, the agents login files', () => {
  const slashed = (p: string): string => p.split(path.sep).join('/')
  const neverRead = (): Promise<never> => Promise.reject(new Error('this Host never read accounts.json'))

  it('names a registered account outside the usual places before any read of accounts.json, and one registered since', async () => {
    const outside = path.join(dir, 'agents', 'work')
    writeFileSync(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
      { id: 'w', label: 'work', configDir: outside, color: '#888', createdAt: NOW, provider: 'codex' }
    ] }))
    const h = rig({ readAccounts: neverRead })
    const paths = (): string[] => h.spawner!.agentLogins!().map((e) => e.path)
    expect(paths()).toContain(`${slashed(outside)}/auth.json`)
    // An account registered afterwards is there at the next ask, with no spawn in between
    const later = path.join(dir, 'agents', 'later')
    writeFileSync(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [
      { id: 'w', label: 'work', configDir: outside, color: '#888', createdAt: NOW, provider: 'codex' },
      { id: 'l', label: 'later', configDir: later, color: '#888', createdAt: NOW, provider: 'claude' }
    ] }))
    expect(paths()).toContain(`${slashed(later)}/.credentials.json`)
  })

  it('uses accounts.json while it reads, and the last list its operations read when it is damaged or missing, never throwing', async () => {
    const kept = path.join(dir, 'agents', 'kept')
    const onDisk = path.join(dir, 'agents', 'on-disk')
    const h = rig({ readAccounts: async () => [{ id: 'k', label: 'k', configDir: kept, color: '#888', createdAt: NOW, provider: 'codex' }] })
    // The last read came from a spawner operation (the wrapped reader), and says `kept`
    await h.spawner!.accountName!('k')
    const paths = (): string[] => h.spawner!.agentLogins!().map((e) => e.path)
    // While the file reads, it is the file that counts, not what the operations last read
    writeFileSync(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [{ id: 'd', label: 'd', configDir: onDisk, color: '#888', createdAt: NOW, provider: 'codex' }] }))
    expect(paths()).toContain(`${slashed(onDisk)}/auth.json`)
    expect(paths()).not.toContain(`${slashed(kept)}/auth.json`)
    // Damaged: the last list stands in
    writeFileSync(path.join(profile, 'accounts.json'), '{ not json')
    expect(paths()).toContain(`${slashed(kept)}/auth.json`)
    expect(paths()).not.toContain(`${slashed(onDisk)}/auth.json`)
    // Missing: the same
    await fs.rm(path.join(profile, 'accounts.json'))
    expect(paths()).toContain(`${slashed(kept)}/auth.json`)
  })
})
