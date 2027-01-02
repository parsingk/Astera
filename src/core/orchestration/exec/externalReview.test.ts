// The external review runner (external reviewers design 3.4 to 3.6), through createReviewStarter. The rig is the one of
// review.test.ts extended with `external`: the agent is a real child process (the scripted fake ACP agent) and the verdict
// goes through the real command handler as the app's own caller, so the loop after a verdict is the real one.
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { externalUsageOf } from '../publicViews'
import { fileURLToPath } from 'node:url'
import { createReviewStarter, type ExternalReviewDeps, type ReviewContext } from './review'
import { specFileName } from './coordinator'
import { handleCommand, type OrchServerDeps } from '../command'
import { APP_CALLER } from '../../host/driver'
import { applyWorkerDone, createJob, createTask, emptyState, openDispatch, startJobRun, type OrchState } from '../state'
import { planCancel } from '../cancelTask'
import { repairCountOf, reviewRoundOf } from '../convergence'
import { nodeProcFactory } from '../../sessions/nodeProcFactory'
import { killIfAlive, removeFixture, waitPidsGone } from '../../testFixtures'
import { resolveAgentCommand } from '../../acp/spawn'
import { VERDICT_RETRY_PROMPT } from './externalVerdict'
import type { ExternalReviewer, ReviewerSettings } from '../../settings/externalReviewers'
import type { Account } from '../../types'
import type { Task } from '../types'
import type { ProcLike } from '../../sessions/proc'
import { readRangeDiff, trackedTreeState } from '../../git/changes'
import { gitSync } from '../../worktrees/testRepo'
import { externalReviewIo } from './externalReviewIo'
import { sweepStaleSpecFiles } from './specFiles'
import { JSONRPC_LINE_MAX_CHARS } from '../../acp/jsonRpc'
import type { ModelBinding, ModelProfile, ModelProfileStore, ModelProfilesPort } from '../../modelProfiles/types'
import { DIFFERENT_MODEL_ADVICE, DIFFERENT_MODEL_REFUSAL } from '../reviewer'
import { launchRefusalNextSteps } from '../../agents/trustView'
import { declaredAgentsOf, setDeclaredAgents } from '../../agents/declared'

const NOW = '2026-09-24T00:00:00.000Z'
const AGENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../acp/__fixtures__/fakeAgent.mjs')
const REVIEWER: ExternalReviewer = { id: 'ext_0a1b2c3d', name: 'Fake Agent', command: 'fake-agent', args: [] }

const unwrap = <T>(r: { ok: boolean } & Record<string, unknown>): { state: OrchState; value: T } => {
  if (!r.ok) throw new Error(`expected ok, got ${String(r.error)}`)
  return { state: r.state as OrchState, value: r.value as T }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (f: () => boolean, what: string, ms = 20_000): Promise<void> => {
  const t = Date.now()
  while (!f()) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`)
    await sleep(20)
  }
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const gone = (pid: number): Promise<void> => until(() => !alive(pid), `process ${pid} to be gone`)

const dirs: string[] = []
const pids = new Set<number>()
const rigs: { start: { disposeExternal(): void } }[] = []
afterEach(async () => {
  for (const r of rigs.splice(0)) r.start.disposeExternal()
  // Only processes this test file spawned: killed if still alive, then waited for, before their folder goes
  for (const pid of pids) killIfAlive(pid)
  await waitPidsGone(pids)
  pids.clear()
  for (const d of dirs.splice(0)) await removeFixture(d)
})

const claude = (id: string): Account => ({ id, label: id, configDir: `/cfg/${id}`, color: '#000', createdAt: NOW, provider: 'claude' })
const codex = (id: string): Account => ({ ...claude(id), provider: 'codex' })

/** The final message of a verdict, as an agent writes it: prose, then the fenced block. */
const verdictMessage = (v: Record<string, unknown>): string => `I read the change.\n\n\`\`\`json\n${JSON.stringify(v)}\n\`\`\``
const APPROVED = verdictMessage({ outcome: 'approved', summary: 'Looks right.\nSecond line.', issues: [] })
const REJECTED = verdictMessage({
  outcome: 'rejected',
  summary: 'Misses the empty case.',
  issues: [{ severity: 'high', title: 'empty input', description: 'crashes on an empty list', file: 'lib/x.js', line: 3 }]
})

interface RigOpts {
  mode?: string
  message?: string
  retryMessage?: string
  convergence?: boolean
  implSandboxKind?: 'sandbox' | 'deny-only'
  reviewBy?: string | null
  reviewer?: Partial<ExternalReviewer>
  /** What the folder's tracked state answers, in order; the last one repeats. */
  trees?: (string | null)[]
  /** Another Dispatch that worked in the folder */
  other?: { endedAt?: string }
  timeoutMs?: number
  pollMs?: number
  /** Replaces the real command handler's answer to the settle */
  settleAnswer?: { status: number; body: unknown }
  /** Changes the state as the settle arrives, before it is answered */
  beforeSettle?: (s: OrchState) => OrchState
  settingsThrow?: string
  /** Holds one await of the start until `release()`: the settings read, the path guard, or the review Dispatch's commit
   *  (the state is already changed when the commit is held, as a real store's is). `commitFails` rejects that commit. */
  hold?: 'settings' | 'path' | 'commit'
  commitFails?: boolean
  rangeDiff?: ReviewContext['rangeDiff']
  /** Replaces the rig's environment: what the driver gives an agent in that folder */
  env?: ExternalReviewDeps['env']
  /** More arguments for the fake agent */
  agentArgs?: string[]
  /** The variables the agent's start needs (resolveAgentCommand) */
  startEnv?: Record<string, string>
  /** Replaces `trees`: the folder's tracked state as the driver reads it */
  treeState?: ExternalReviewDeps['treeState']
  /** The drivers' own file writes (externalReviewIo) instead of the rig's capture */
  realIo?: boolean
  versionCheck?: ExternalReviewDeps['versionCheck']
  /** The launch gate; by default one that lets every start through with no env */
  launch?: ExternalReviewDeps['launch']
  /** The Task's own reviewer (universal agents Task 13: `tasks review`, `tasks delegate --reviewer`) */
  taskReviewer?: Task['reviewer']
  /** The implementer's recorded git range */
  implGit?: { base: string; head: string }
  /** More registrations in Settings beside the rig's reviewer */
  extraReviewers?: ExternalReviewer[]
  /** How the folder's HEAD is read (ReviewContext.headOf) */
  headOf?: ReviewContext['headOf']
  /** How the reviewer's exit reaches the driver: this many ms late, or as a kill that could not be delivered (the process
   *  runs on; nodeProcFactory reports it with endNotSeen) */
  exitReport?: 'kill-error' | number
  /** Settings' reviewer's model profile (ReviewerSettings.reviewByModelProfile), and the store the driver reads it from */
  reviewByModelProfile?: string
  modelProfiles?: ModelProfilesPort
  /** A reviewer command the fake agent answers besides the rig's own (an OpenCode registration's `opencode`) */
  fakeCommand?: string
  /** The work was an external agent's, on this model (model profiles design 3.4): its Dispatch's agent and binding; null
   *  for one that ran on no model profile */
  implModel?: ModelBinding | null
  /** A different model is required (model profiles design 3.11): by the Task, or by Settings › 검토자 */
  requireDifferent?: 'task' | 'settings'
}

function rig(o: RigOpts = {}) {
  const resolvedWith: unknown[] = []
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-extreview-'))
  dirs.push(dir)
  const implCwd = path.join(dir, 'tree')
  const specsDir = path.join(dir, 'specs')
  fs.mkdirSync(implCwd)
  fs.mkdirSync(specsDir)
  const record = path.join(dir, 'prompts.jsonl')

  const planned = unwrap<{ id: string }>(createJob(emptyState(), { objective: 'o', cwd: implCwd, ...(o.convergence ? { convergence: {} } : {}) }, NOW) as never)
  const started0 = unwrap<{ id: string }>(startJobRun(planned.state, planned.value.id, NOW) as never)
  const t = unwrap<{ id: string }>(createTask(started0.state, { runId: started0.value.id, title: 'T', spec: 'do it', deps: [], reviewRequested: true }, NOW) as never)
  const d = unwrap<{ id: string }>(
    openDispatch(t.state, { taskId: t.value.id, provider: 'claude', accountId: 'c1', sessionId: 'sess1', cwd: implCwd, specPath: path.join(dir, 'spec.md') }, NOW) as never
  )
  let state = unwrap(applyWorkerDone(d.state, { taskId: t.value.id, dispatchId: d.value.id, outcome: 'succeeded', subject: 's', body: 'b' }, NOW) as never).state
  const taskId = t.value.id
  if (state.tasks.find((x) => x.id === taskId)?.status !== 'reviewing') throw new Error('rig: not reviewing')
  if (o.implSandboxKind) {
    const sandboxKind = o.implSandboxKind
    state = { ...state, dispatches: state.dispatches.map((x) => (x.id === d.value.id ? { ...x, sandboxKind } : x)) }
  }
  if (o.taskReviewer) {
    const chosen = o.taskReviewer
    state = { ...state, tasks: state.tasks.map((x) => (x.id === taskId ? { ...x, reviewer: chosen } : x)) }
  }
  if (o.implGit) {
    const git = o.implGit
    state = { ...state, dispatches: state.dispatches.map((x) => (x.id === d.value.id ? { ...x, git } : x)) }
  }
  if (o.implModel !== undefined) {
    const bound = o.implModel !== null ? { modelBinding: o.implModel } : {}
    state = {
      ...state,
      dispatches: state.dispatches.map((x) =>
        x.id === d.value.id ? { ...x, externalAgent: { id: 'ext_0000000a', name: 'Worker' }, accountId: '', sessionId: 'acp:0a0a0a0a', ...bound } : x
      )
    }
  }
  if (o.requireDifferent === 'task') state = { ...state, tasks: state.tasks.map((x) => (x.id === taskId ? { ...x, requireDifferentModel: true as const } : x)) }
  if (o.other)
    state = {
      ...state,
      dispatches: [
        ...state.dispatches,
        {
          id: 'dsp_other', taskId: 'tsk_other', provider: 'codex', accountId: 'x1', sessionId: 'sess_other', cwd: implCwd,
          specPath: path.join(dir, 'other.md'), startedAt: NOW, workerState: 'ready', retained: false,
          ...(o.other.endedAt ? { endedAt: o.other.endedAt, outcome: 'succeeded' as const } : {})
        }
      ]
    }

  const history: OrchState[] = []
  const logs: string[] = []
  const acpLines: { path: string; line: string }[] = []
  const pruned: string[] = []
  const keptOpen: string[][] = []
  const kills: number[] = []
  const repairs: string[] = []
  const handled: { cmd: string; args: Record<string, unknown> }[] = []
  const spawned: { file: string; args: string[]; env: Record<string, string | undefined>; group?: boolean }[] = []
  const startWorker = vi.fn(async (a: Parameters<ReviewContext['startWorker']>[0]) => ({ sessionId: 's-review', cwd: a.runCwd, specPath: path.join(specsDir, 'x.md') }))

  const deps = {
    getState: () => state,
    setState: async (next: OrchState) => void (state = next),
    now: () => NOW,
    readReviewFile: async (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null),
    repairTargetFor: () => ({ kind: 'same-session' as const, sessionId: 'sess1', cwd: implCwd, provider: 'claude' as const, accountId: 'c1' }),
    startRepair: (a: { dispatchId: string }) => void repairs.push(a.dispatchId),
    startReview: () => {},
    startValidation: () => {},
    lang: () => 'en' as const,
    // How long `tasks cancel` waits for its stop to be seen
    cancelWaitMs: 100
  } as unknown as OrchServerDeps

  const trees = o.trees ?? ['same']
  let treeCalls = 0
  const reviewer: ExternalReviewer = { ...REVIEWER, ...o.reviewer }
  const reviewBy = o.reviewBy === undefined ? reviewer.id : o.reviewBy
  const settings: ReviewerSettings = {
    reviewers: [reviewer, ...(o.extraReviewers ?? [])],
    reviewBy,
    ...(o.reviewByModelProfile !== undefined ? { reviewByModelProfile: o.reviewByModelProfile } : {}),
    ...(o.requireDifferent === 'settings' ? { reviewRequireDifferentModel: true as const } : {})
  }
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  const holdAt = (at: NonNullable<RigOpts['hold']>): Promise<void> => (o.hold === at ? held : Promise.resolve())

  const external: ExternalReviewDeps = {
    settings: async () => {
      await holdAt('settings')
      if (o.settingsThrow) throw new Error(o.settingsThrow)
      return settings
    },
    handle: async (cmd, args) => {
      handled.push({ cmd, args })
      if (o.beforeSettle) state = o.beforeSettle(state)
      if (o.settleAnswer) return o.settleAnswer
      return handleCommand(deps, { sessionId: APP_CALLER }, cmd, args)
    },
    spawn: (file, args, opts) => {
      const proc: ProcLike = nodeProcFactory(file, args, opts)
      spawned.push({ file, args, env: opts.env, group: opts.group })
      // A process that never started has pid 0, and signalling 0 would signal this test's whole process group
      if (proc.pid > 0) pids.add(proc.pid)
      // Every kill is counted: each one of a process tree starts a taskkill (final fix wave D2)
      const kill = proc.kill
      proc.kill = () => {
        kills.push(proc.pid)
        kill()
      }
      const late = o.exitReport
      if (late === undefined) return proc
      let heard: (e: { exitCode: number; stderrTail?: string; endNotSeen?: true }) => void = () => {}
      if (late !== 'kill-error') proc.onExit((e) => void setTimeout(() => heard(e), late))
      return {
        get pid() {
          return proc.pid
        },
        onLine: (cb) => proc.onLine(cb),
        write: (line, by) => proc.write(line, by),
        onExit: (cb) => void (heard = cb),
        // A kill that could not be delivered: the end is reported as not seen, and the real exit never
        kill: () => (late === 'kill-error' ? void setImmediate(() => heard({ exitCode: 1, endNotSeen: true })) : proc.kill())
      }
    },
    env: o.env ?? (() => ({ PATH: process.env.PATH, ASTERA_HOST_PIPE: 'p', KEEP_ME: '1' })),
    platform: process.platform,
    clientVersion: '0.0.0-test',
    writeFile: async (p, text) => void fs.writeFileSync(p, text),
    appendLog: (p, line) => void acpLines.push({ path: p, line }),
    pruneReviewLogs: (d, keep) => {
      pruned.push(d)
      keptOpen.push([...(keep ?? [])])
    },
    ...(o.realIo ? externalReviewIo((m) => logs.push(m)) : {}),
    treeState: o.treeState ?? (async () => trees[Math.min(treeCalls++, trees.length - 1)]),
    timeoutMs: o.timeoutMs ?? 20_000,
    pollMs: o.pollMs ?? 50,
    launch: o.launch ?? { check: async () => ({ ok: true as const, env: {}, secretNames: [] }) },
    ...(o.versionCheck ? { versionCheck: o.versionCheck } : {}),
    ...(o.modelProfiles ? { modelProfiles: o.modelProfiles } : {}),
    resolve: async (r, platform, opts) => {
      resolvedWith.push(opts)
      if (r.command !== REVIEWER.command && r.command !== o.fakeCommand) return resolveAgentCommand(r, platform, { ensure: async () => {} })
      return {
        ok: true,
        file: process.execPath,
        ...(o.startEnv ? { env: o.startEnv } : {}),
        args: [AGENT, o.mode ?? 'approve', '--message', o.message ?? APPROVED, ...(o.retryMessage ? ['--retry-message', o.retryMessage] : []), '--record', record, ...(o.agentArgs ?? [])]
      }
    }
  }

  const ctx: ReviewContext = {
    getState: () => state,
    setState: async (next) => {
      const opening = !state.dispatches.some((x) => x.review) && next.dispatches.some((x) => x.review)
      if (opening && o.commitFails) throw new Error('disk full')
      history.push(next)
      state = next
      if (opening) await holdAt('commit')
    },
    now: () => NOW,
    lang: () => 'en',
    log: (m) => logs.push(m),
    accounts: () => [claude('c1'), codex('x1')],
    loginStatus: async () => true,
    assertAllowedPath: async (p) => {
      await holdAt('path')
      return p
    },
    startWorker,
    specsDir,
    ...(o.rangeDiff ? { rangeDiff: o.rangeDiff } : {}),
    ...(o.headOf ? { headOf: o.headOf } : {}),
    external
  }
  const start = createReviewStarter(ctx)
  const h = {
    start,
    deps,
    taskId,
    implCwd,
    specsDir,
    logs,
    startWorker,
    handled,
    spawned,
    resolvedWith,
    kills,
    repairs,
    acpLines,
    pruned,
    keptOpen,
    /** Where this review's transcript is kept (final fix wave C1) */
    /** The review Dispatch may be gone (a failure removes it): its id is read from the states committed on the way */
    logFile: (): string => path.join(dir, 'review-logs', `${taskId}-${history.flatMap((s) => s.dispatches).find((x) => x.review)!.id}.log`),
    reviewer,
    history,
    release: () => release(),
    setState: (s: OrchState) => void (state = s),
    state: () => state,
    task: () => state.tasks.find((x) => x.id === taskId)!,
    review: () => state.dispatches.find((x) => x.review),
    prompts: (): string[] => (fs.existsSync(record) ? fs.readFileSync(record, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string) : []),
    pid: () => [...pids].at(-1) ?? 0,
    /** Starts the review and waits until nothing is in flight. */
    run: async () => {
      await start({ taskId })
      await idle()
    },
    gateText: () => state.gates.map((g) => g.question).join('\n')
  }
  const idle = (): Promise<void> =>
    Promise.race([start.externalIdle(), sleep(20_000).then(() => Promise.reject(new Error('the review did not become idle in 20 s')))])
  rigs.push(h)
  return h
}

describe('createReviewStarter with an external reviewer', () => {
  it('an approved verdict completes the Task, and the Dispatch carries the reviewer', async () => {
    const h = rig()
    await h.run()
    expect(h.startWorker).not.toHaveBeenCalled()
    expect(h.task().status).toBe('completed')
    const d = h.review()!
    expect(d).toMatchObject({ review: true, outcome: 'succeeded', externalReviewer: { id: REVIEWER.id, name: REVIEWER.name }, provider: 'claude', accountId: '' })
    expect(d.sessionId).toMatch(/^acp:[0-9a-f]{8}$/)
    expect(h.state().gates).toEqual([])
    const specPath = path.join(h.specsDir, specFileName(h.taskId, d.id))
    expect(d.specPath).toBe(specPath)
    const prompt = fs.readFileSync(specPath, 'utf8')
    expect(prompt).toContain('json')
    expect(h.handled).toHaveLength(1)
    expect(h.handled[0].cmd).toBe('send')
    expect(h.handled[0].args).toEqual({ type: 'worker_done', taskId: h.taskId, dispatchId: d.id, outcome: 'succeeded', subject: 'Looks right.', body: 'Looks right.\nSecond line.' })
    await gone(h.pid())
    // the agent's environment is the driver's without what Astera plants, plus NO_BROWSER
    expect(h.spawned[0].env).toMatchObject({ KEEP_ME: '1', NO_BROWSER: 'true' })
    expect(h.spawned[0].env).not.toHaveProperty('ASTERA_HOST_PIPE')
    // Its own process group, ended whole on macOS and Linux (batch C 9)
    expect(h.spawned[0].group).toBe(true)
    // the transcript is kept in the review-logs folder beside the specs folder (final fix wave C1), each line with a time,
    // and the prompt is not in it wholesale
    expect(h.acpLines.length).toBeGreaterThan(0)
    for (const l of h.acpLines) {
      expect(l.path).toBe(path.join(path.dirname(h.specsDir), 'review-logs', `${h.taskId}-${d.id}.log`))
      expect(l.line).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z /)
    }
    // the old transcripts are pruned when a review starts
    expect(h.pruned).toEqual([path.join(path.dirname(h.specsDir), 'review-logs')])
    // but never the one this very review writes, whose Dispatch is open
    expect(h.keptOpen[0]).toContain(`${h.taskId}-${d.id}.log`)
  })

  it('records the usage the reviewer reported on its Dispatch, with its agent id (Task 21c)', async () => {
    const h = rig()
    await h.run()
    expect(h.review()!.externalUsage).toEqual({ agentId: REVIEWER.id, tokens: { input: 1, output: 1 } })
  })

  // Final fix wave C1: the Host's tick removes every file of an ended Dispatch beside its spec
  it('keeps the transcript out of the specs folder, so the spec sweep leaves it', async () => {
    const h = rig({ realIo: true, mode: 'no-verdict-twice', message: 'I am not sure yet.' })
    await h.run()
    const log = h.logFile()
    expect(path.dirname(log)).not.toBe(h.specsDir)
    expect(fs.readFileSync(log, 'utf8')).toContain('agent message:')
    const removed = await sweepStaleSpecFiles({ dir: h.specsDir, state: h.state(), live: new Set() })
    expect(removed.length).toBeGreaterThan(0)
    expect(fs.existsSync(log)).toBe(true)
    // every failure's Gate says where the transcript is, after the reason
    expect(h.gateText()).toContain(`ended without a readable verdict: `)
    expect(h.gateText()).toContain(` Transcript: ${log}`)
  })

  // Final fix wave C2: what the agent says reaches a Gate in one line of at most 300 characters
  it.each([
    ['a sign-in message', { mode: 'auth-required', agentArgs: ['--error-message'] }, 'needs a sign-in: '],
    ['a protocol message', { mode: 'new-session-error', agentArgs: ['--error-message'] }, 'could not be used: '],
    ['a violation title', { mode: 'edits-without-asking', agentArgs: ['--title'] }, 'changed a file without asking ('],
    ['a stop reason', { mode: 'stop-reason', agentArgs: ['--stop-reason'] }, 'ended its turn with ']
  ])('cuts %s to one line of 300 characters before it enters the Gate', async (_label, o, prefix) => {
    const long = `first line\nsecond line ${'x'.repeat(400)}`
    const h = rig({ mode: o.mode, agentArgs: [...o.agentArgs, long] })
    await h.run()
    const text = h.gateText()
    expect(text).toContain(prefix)
    const quoted = text.slice(text.indexOf(prefix) + prefix.length)
    expect(quoted.startsWith('first line second line xxx')).toBe(true)
    expect(text).not.toContain('x'.repeat(301))
    expect(text).toContain('x'.repeat(250))
    expect(text).not.toContain('first line\nsecond')
  })

  it('a rejected verdict in a convergence Run writes review.json, then opens a repair Dispatch', async () => {
    const h = rig({ convergence: true, message: REJECTED })
    await h.run()
    const d = h.review()!
    const file = `${d.specPath}.review.json`
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
      issues: [{ severity: 'high', title: 'empty input', description: 'crashes on an empty list', file: 'lib/x.js', line: 3 }]
    })
    // with a convergence policy the findings travel in review.json and the body stays the summary (final fix wave B4)
    expect(h.handled[0].args).toMatchObject({ outcome: 'failed', subject: 'Misses the empty case.', body: 'Misses the empty case.' })
    expect(h.state().gates).toEqual([])
    const repair = h.state().dispatches.find((x) => x.repair !== undefined && !x.endedAt)
    expect(repair).toBeDefined()
    expect(h.repairs).toEqual([repair!.id])
    await gone(h.pid())
  })

  // Final fix wave B5: an approval with a blocking finding can only go to repair if the command read the review.json the
  // runner wrote before it sent
  it('an approved verdict with a critical finding in a convergence Run goes to repair, carrying that finding', async () => {
    const h = rig({
      convergence: true,
      message: verdictMessage({ outcome: 'approved', summary: 'Fine apart from one thing.', issues: [{ severity: 'critical', title: 'drops the last row', file: 'src/y.ts' }] })
    })
    await h.run()
    expect(h.handled[0].args).toMatchObject({ outcome: 'succeeded' })
    expect(h.task().status).not.toBe('completed')
    const repair = h.state().dispatches.find((x) => x.repair === 'review-failure' && !x.endedAt)
    expect(repair).toBeDefined()
    expect(h.repairs).toEqual([repair!.id])
    expect(h.task().reviewIssues?.map((i) => i.title)).toContain('drops the last row')
    await gone(h.pid())
  })

  it('a rejected verdict with no convergence fails the Task as a terminal reviewer’s would, and writes no review.json', async () => {
    const h = rig({ message: REJECTED })
    await h.run()
    expect(h.task().status).toBe('failed')
    expect(h.state().gates).toEqual([])
    expect(fs.existsSync(`${h.review()!.specPath}.review.json`)).toBe(false)
    expect(h.handled[0].args).toMatchObject({ outcome: 'failed' })
    // Final fix wave B4: with no review.json the findings travel in the body, or they are lost
    expect(h.handled[0].args.body).toBe('Misses the empty case.\n\n- [high] empty input (lib/x.js:3): crashes on an empty list')
  })

  it('renders at most 20 findings in the body, each with only the parts it has, then says how many more', async () => {
    const issues = [
      { severity: 'medium', title: 'no file' },
      { severity: 'low', title: 'file only', file: 'a.ts' },
      { severity: 'info', title: 'two\nlines', description: 'first\nsecond' },
      ...Array.from({ length: 20 }, (_, i) => ({ severity: 'high', title: `t${i}`, file: 'b.ts', line: i + 1, description: 'd' }))
    ]
    const h = rig({ message: verdictMessage({ outcome: 'rejected', summary: 'Several.', issues }) })
    await h.run()
    const lines = String(h.handled[0].args.body).split('\n')
    expect(lines.slice(0, 5)).toEqual(['Several.', '', '- [medium] no file', '- [low] file only (a.ts)', '- [info] two lines: first second'])
    expect(lines.filter((l) => l.startsWith('- ['))).toHaveLength(20)
    expect(lines.at(-1)).toBe('and 3 more')
  })

  it('an answer with no verdict gets one retry prompt in the same session, then settles', async () => {
    const h = rig({ mode: 'no-verdict-then-verdict', message: 'I am not sure yet.', retryMessage: APPROVED })
    await h.run()
    expect(h.task().status).toBe('completed')
    const prompts = h.prompts()
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toBe(VERDICT_RETRY_PROMPT)
    expect(h.spawned).toHaveLength(1)
  })

  // Copilot, Grok Build and Qwen Code (measured 2026-12-17) end their turn at a refusal, and a reviewer's commands are all refused
  it('a reviewer whose turn ends at a refused command is told to go on by reading, and gives its verdict', async () => {
    const h = rig({ mode: 'stops-when-declined' })
    await h.run()
    expect(h.task().status).toBe('completed')
    const prompts = h.prompts()
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('npm test')
    expect(prompts[1]).toContain('read-only')
    expect(prompts[1]).not.toBe(VERDICT_RETRY_PROMPT)
  })

  it('two answers with no verdict make a Gate, and the process is gone', async () => {
    const h = rig({ mode: 'no-verdict-twice', message: 'I am not sure yet.' })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain('the external reviewer Fake Agent ended without a readable verdict: ')
    expect(h.prompts()).toHaveLength(2)
    expect(h.handled).toEqual([])
    expect(h.state().dispatches.filter((d) => d.review)).toEqual([])
    await gone(h.pid())
  })

  it('a sign-in the agent asks for makes a Gate that carries its message', async () => {
    const h = rig({ mode: 'auth-required' })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain(
      // Final fix wave C3: one period, and no promise of "then review again"
      "the external reviewer Fake Agent needs a sign-in: Gemini API key is missing or not configured. Sign in with that agent's own CLI in a terminal first."
    )
    expect(h.gateText()).toContain('(code AUTH_REQUIRED)')
    expect(h.gateText()).not.toMatch(/review again/)
    await gone(h.pid())
  })

  // Final fix wave A3: the agent starts from what the driver's checks start from in that folder (the Credentials list)
  it('the agent gets the environment env(cwd) answers for the folder it reviews', async () => {
    const asked: string[] = []
    const h = rig({
      agentArgs: ['--echo-env', 'REVIEW_MARK'],
      env: async (cwd) => {
        asked.push(cwd)
        return { PATH: process.env.PATH, REVIEW_MARK: `for ${path.basename(cwd)}`, ASTERA_HOST_PIPE: 'p' }
      }
    })
    await h.run()
    expect(h.task().status).toBe('completed')
    expect(asked).toEqual([h.implCwd])
    expect(h.prompts()).toContain('env REVIEW_MARK=for tree')
    expect(h.spawned[0].env).toMatchObject({ REVIEW_MARK: 'for tree', NO_BROWSER: 'true' })
    expect(h.spawned[0].env).not.toHaveProperty('ASTERA_HOST_PIPE')
  })

  // Universal agents Task 12 (the controller's rulings round, C2): the external reviewer of a revised Task reads the change
  // asked for beside the spec, as the account reviewer does
  it('the prompt of a revised Task’s review carries its revision requests and acceptance criteria', async () => {
    const h = rig()
    const requests = [
      { revision: 2, instruction: 'Rename the flag.', by: 'person', at: NOW },
      { revision: 3, instruction: 'Now the docs.', by: 'person', at: NOW }
    ]
    h.setState({
      ...h.state(),
      tasks: h.state().tasks.map((t) => (t.id === h.taskId ? { ...t, revision: 3, revisionRequests: requests, acceptanceCriteria: ['the docs name the flag'] } : t))
    })
    await h.run()
    const prompt = h.prompts()[0]
    expect(prompt).toContain('This is revision 3 of the task.')
    expect(prompt).toContain('Revision 2 asked:\n\nRename the flag.')
    expect(prompt).toContain('Revision 3 asked (the latest):\n\nNow the docs.')
    expect(prompt).toContain('- the docs name the flag')
    expect(prompt.indexOf('## Revision request')).toBeLessThan(prompt.indexOf('## What the implementer reported'))
  })

  it('the prompt of revision 1’s review has no revision request', async () => {
    const h = rig()
    await h.run()
    expect(h.prompts()[0]).not.toContain('Revision request')
  })

  // Final fix wave B2: the implementer's head is recorded after it ends, later than the review builds its prompt
  describe('the diff in the prompt', () => {
    /** A repository in the implementer's folder, its first commit recorded as the implementer's base (and no head) */
    const withRepo = (h: ReturnType<typeof rig>): string => {
      const g = (args: string[]): string => gitSync(h.implCwd, args)
      g(['init', '-q'])
      g(['config', 'user.email', 't@t'])
      g(['config', 'user.name', 't'])
      g(['config', 'core.autocrlf', 'false'])
      fs.writeFileSync(path.join(h.implCwd, 'a.txt'), 'one\n')
      g(['add', '-A'])
      g(['commit', '-q', '-m', 'base'])
      const base = g(['rev-parse', 'HEAD'])
      h.setState({ ...h.state(), dispatches: h.state().dispatches.map((d) => (d.taskId === h.taskId && !d.review ? { ...d, git: { base } } : d)) })
      return base
    }

    it('embeds the change from the first attempt’s base to HEAD when the head is not recorded yet', async () => {
      const h = rig({ rangeDiff: (cwd, base, head, o) => readRangeDiff(cwd, base, head, o) })
      withRepo(h)
      fs.writeFileSync(path.join(h.implCwd, 'a.txt'), 'the changed line\n')
      gitSync(h.implCwd, ['commit', '-q', '-am', 'work'])
      await h.run()
      expect(h.task().status).toBe('completed')
      expect(h.prompts()[0]).toContain('+the changed line')
      expect(h.prompts()[0]).not.toContain('No diff is attached')
    }, 30_000)

    it('says no diff is attached when nothing changed since the base', async () => {
      const h = rig({ rangeDiff: (cwd, base, head, o) => readRangeDiff(cwd, base, head, o) })
      withRepo(h)
      await h.run()
      expect(h.prompts()[0]).toContain('No diff is attached. Read the files listed above.')
    }, 30_000)

    it('logs a diff that could not be read, and says no diff is attached', async () => {
      const h = rig({ rangeDiff: async () => { throw new Error('git broke') } })
      h.setState({ ...h.state(), dispatches: h.state().dispatches.map((d) => (d.taskId === h.taskId && !d.review ? { ...d, git: { base: 'abc123' } } : d)) })
      await h.run()
      expect(h.prompts()[0]).toContain('No diff is attached. Read the files listed above.')
      expect(h.logs.join('\n')).toMatch(/diff abc123\.\.HEAD could not be read: .*git broke/)
    })
  })

  it('a command that is not there makes a Gate', async () => {
    const h = rig({ reviewer: { command: 'astera-no-such-agent-cmd', args: ['--acp'] } })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain('the external reviewer Fake Agent could not be started: astera-no-such-agent-cmd was not found. Install it or correct the command in Settings.')
    expect(h.gateText()).toContain('(code NOT_INSTALLED)')
    expect(h.state().dispatches.filter((d) => d.review)).toEqual([])
  })

  it('an agent that approves by itself and cannot be set to ask reviews nothing', async () => {
    const h = rig({ mode: 'auto-option', reviewer: { command: 'kimi', args: ['acp'], preset: 'kimi' }, fakeCommand: 'kimi' })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.prompts()).toEqual([])
    await gone(h.pid())
  })

  it('an agent that does not finish in time makes a Gate, and the process is gone', async () => {
    const h = rig({ mode: 'hang-prompt', timeoutMs: 600 })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain('the external reviewer Fake Agent did not finish in ')
    expect(h.gateText()).toContain(' minutes.')
    await gone(h.pid())
  })

  // Provider plugin SDK §8: Safe Mode ends the work of a plugin's agent at once, a review included, and says why
  it('a declared reviewer whose plugin Safe Mode stops mid-turn makes a Gate saying so, and the process is gone', async () => {
    const plugin = { id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p', permissions: ['agents.register'], contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['reviewer'], acp: { args: ['acp'] } }] } }
    setDeclaredAgents(declaredAgentsOf({ plugins: [plugin] }))
    try {
      const h = rig({ mode: 'hang-prompt', reviewer: { plugin: '@acme/mock-agents:mock' } })
      const running = h.run()
      await until(() => h.prompts().length > 0, 'the prompt to arrive')
      setDeclaredAgents(declaredAgentsOf({ plugins: [plugin], safeMode: true }))
      await running
      expect(h.task().status).toBe('blocked')
      expect(h.gateText()).toContain('the external reviewer Fake Agent was stopped: Astera is in Safe Mode, which runs no plugin')
      await gone(h.pid())
    } finally {
      setDeclaredAgents({ agents: [], plugins: [], read: false })
    }
  })

  it('an agent that exits mid-turn makes a Gate with its exit code and stderr tail', async () => {
    const h = rig({ mode: 'exit-mid-turn' })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain('the external reviewer Fake Agent stopped before giving a verdict (exit 3): ')
    expect(h.gateText()).toContain('agent crashed: out of memory')
    expect(h.gateText()).toContain('(code PROVIDER_CRASH)')
    await gone(h.pid())
  })

  it('an agent that changes a file without asking makes a Gate, and the process is gone', async () => {
    const h = rig({ mode: 'edits-without-asking' })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain('the external reviewer Fake Agent changed a file without asking (Edit b.txt). Its verdict is not used. Check the folder, and set the agent so that it asks before editing.')
    expect(h.handled).toEqual([])
    await gone(h.pid())
  })

  // S5 Task 12 follow-up: the agent is spawned with the protocol line cap, so a line that never ends is not held until the budget
  it('a newline-less line past the line cap ends the review as a protocol failure at once, the agent killed', async () => {
    const h = rig({ mode: 'endless-line', timeoutMs: 120_000 })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain(`is over the limit of ${JSONRPC_LINE_MAX_CHARS}`)
    expect(h.gateText()).toContain('(code PROTOCOL_ERROR)')
    await gone(h.pid())
  })

  // S5 Task 12 follow-up: every transcript line is redacted once in the driver's sink, and the violation title in the Gate too
  it('a secret in a tool title reaches the transcript and the Gate masked', async () => {
    const h = rig({ mode: 'edits-without-asking', agentArgs: ['--title', 'Edit b.txt Authorization: Bearer tok.abc123 FOO_API_KEY=sk-live-4242'] })
    await h.run()
    expect(h.task().status).toBe('blocked')
    const lines = h.acpLines.map((x) => x.line).join('\n')
    expect(lines).toContain('edit in_progress Edit b.txt Authorization: Bearer [redacted] FOO_API_KEY=[redacted]')
    expect(h.gateText()).toContain('changed a file without asking (Edit b.txt Authorization: Bearer [redacted] FOO_API_KEY=[redacted])')
    expect(`${lines}\n${h.gateText()}`).not.toMatch(/tok\.abc123|sk-live-4242/)
    await gone(h.pid())
  })

  it('a secret in the agent message reaches the transcript masked', async () => {
    const h = rig({ message: `Note: FOO_API_KEY=sk-live-4242, Authorization: Bearer tok.abc123\n${APPROVED}` })
    await h.run()
    expect(h.task().status).toBe('completed')
    const lines = h.acpLines.map((x) => x.line).join('\n')
    expect(lines).toContain('Note: FOO_API_KEY=[redacted], Authorization: Bearer [redacted]')
    expect(lines).not.toMatch(/tok\.abc123|sk-live-4242/)
    await gone(h.pid())
  })

  // S-02: the verdict is stored in state.json and shown, so it is redacted before it is stored
  it('a secret in the verdict summary and in an issue is redacted in the stored settle', async () => {
    const h = rig({
      message: verdictMessage({
        outcome: 'rejected',
        summary: 'Leaks FOO_API_KEY=sk-live-4242 in the log',
        issues: [{ severity: 'high', title: 'token Bearer tok.abc123 is printed', description: 'sets clientSecret=cs-9 in the config', file: 'lib/x.js', line: 3 }]
      })
    })
    await h.run()
    expect(h.handled).toHaveLength(1)
    const args = h.handled[0].args
    expect(args.subject).toBe('Leaks FOO_API_KEY=[redacted] in the log')
    expect(args.body).toBe('Leaks FOO_API_KEY=[redacted] in the log\n\n- [high] token Bearer [redacted] is printed (lib/x.js:3): sets clientSecret=[redacted] in the config')
    expect(`${String(args.subject)}\n${String(args.body)}`).not.toMatch(/sk-live-4242|tok\.abc123|cs-9/)
    await gone(h.pid())
  })

  it('a folder that changed while the reviewer ran, with nobody else there, makes a Gate and settles nothing', async () => {
    const h = rig({ trees: ['before', 'after'] })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain(`files in ${h.implCwd} changed while the external reviewer Fake Agent ran. Its verdict is not used.`)
    expect(h.handled).toEqual([])
    await gone(h.pid())
  })

  it('a folder that changed while another Dispatch worked in it does not stop the verdict, and says so in the log', async () => {
    const h = rig({ trees: ['before', 'after'], other: {} })
    await h.run()
    expect(h.task().status).toBe('completed')
    expect(h.acpLines.map((l) => l.line).join('\n')).toMatch(/folder check skipped/)
    // a Dispatch that ended after the review began counts as well
    const h2 = rig({ trees: ['before', 'after'], other: { endedAt: '2026-09-24T00:00:01.000Z' } })
    await h2.run()
    expect(h2.task().status).toBe('completed')
  })

  // Final fix wave A1: a second edit of a file the work already modified leaves `git status` as it was
  it('a second edit of a file the work already modified, made while the reviewer ran, makes the changed-folder Gate', async () => {
    let reads = 0
    const h = rig({
      treeState: async (cwd) => {
        const s = await trackedTreeState(cwd)
        // the reviewer's edit, between the read before it ran and the read after
        if (reads++ === 0) fs.writeFileSync(path.join(cwd, 'a.txt'), 'three\n')
        return s
      }
    })
    gitSync(h.implCwd, ['init', '-q'])
    gitSync(h.implCwd, ['config', 'user.email', 't@t'])
    gitSync(h.implCwd, ['config', 'user.name', 't'])
    gitSync(h.implCwd, ['config', 'core.autocrlf', 'false'])
    fs.writeFileSync(path.join(h.implCwd, 'a.txt'), 'one\n')
    gitSync(h.implCwd, ['add', '-A'])
    gitSync(h.implCwd, ['commit', '-q', '-m', 'base'])
    // the implementer's work: already modified when the review starts
    fs.writeFileSync(path.join(h.implCwd, 'a.txt'), 'two\n')
    await h.run()
    expect(reads).toBe(2)
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain(`files in ${h.implCwd} changed while the external reviewer Fake Agent ran. Its verdict is not used.`)
    expect(h.handled).toEqual([])
  }, 30_000)

  it('a folder that could be read before the review and cannot be read after it counts as changed', async () => {
    const h = rig({ trees: ['before', null] })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain(`files in ${h.implCwd} changed while the external reviewer Fake Agent ran. Its verdict is not used.`)
    expect(h.handled).toEqual([])
  })

  it('a folder that could not be read before the review skips the check and says so in the log', async () => {
    const h = rig({ trees: [null, 'after'] })
    await h.run()
    expect(h.task().status).toBe('completed')
    expect(h.acpLines.map((l) => l.line).join('\n')).toMatch(/folder check skipped: the folder's tracked state could not be read before the review/)
  })

  it('a folder that is not a repository skips the check', async () => {
    const h = rig({ trees: [null] })
    await h.run()
    expect(h.task().status).toBe('completed')
  })

  it('a reviewer older than its preset’s minimum makes a Gate naming both versions, before anything is spawned', async () => {
    const asked: unknown[] = []
    const h = rig({ versionCheck: async (_r, o) => (asked.push(o), { version: '0.0.1', min: '1.0.0', refusal: 'OpenCode 0.0.1 is older than 1.0.0, the oldest version Astera works with.' }) })
    await h.run()
    // Asked with the environment the reviewer would get in that folder, not the Host's
    expect(asked).toEqual([{ platform: process.platform, env: { PATH: process.env.PATH, ASTERA_HOST_PIPE: 'p', KEEP_ME: '1' } }])
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain('the external reviewer Fake Agent could not be started: OpenCode 0.0.1 is older than 1.0.0')
    expect(h.spawned).toEqual([])
  })

  it('fails a review by an untrusted agent the same way, with the code, and starts nothing', async () => {
    let versionAsked = 0
    const seen: unknown[] = []
    const h = rig({
      launch: {
        check: async (r, ctx) => (
          seen.push(ctx),
          {
            ok: false as const,
            refusal: {
              code: 'AGENT_UNTRUSTED' as const,
              message: `The agent ${r.name} is not allowed to run yet: a person has not confirmed its current command and environment.`,
              nextSteps: launchRefusalNextSteps('AGENT_UNTRUSTED', r.name),
              details: { registrationId: r.id, name: r.name }
            }
          }
        )
      },
      versionCheck: async () => (versionAsked++, null)
    })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain(
      // Ruling R12: with the gate's next step, which says where in the app the person confirms the agent
      'the external reviewer Fake Agent could not be started: The agent Fake Agent is not allowed to run yet: a person has not confirmed its current command and environment. ' +
        'Ask the person to confirm Fake Agent in the Astera app (Settings › Agents › Reviewers), then try again. (code AGENT_UNTRUSTED)'
    )
    expect(h.spawned).toEqual([])
    expect(versionAsked).toBe(0)
    expect(seen).toEqual([{ taskId: h.task().id, runId: h.task().runId, jobId: expect.any(String) }])
  })

  it('fails the review and starts nothing when the gate throws', async () => {
    const h = rig({ launch: { check: async () => { throw new Error('store unreadable') } } })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain('the external reviewer Fake Agent could not be started: store unreadable')
    expect(h.spawned).toEqual([])
  })

  it('gives the review the registration env, the version check too', async () => {
    let versionEnv: NodeJS.ProcessEnv | undefined
    const h = rig({
      launch: { check: async () => ({ ok: true as const, env: { MY_API_KEY: 'sk-test-12345678' }, secretNames: ['MY_API_KEY'] }) },
      versionCheck: async (_r, o) => ((versionEnv = o.env), null)
    })
    await h.run()
    expect(h.spawned[0].env?.MY_API_KEY).toBe('sk-test-12345678')
    expect(versionEnv?.MY_API_KEY).toBe('sk-test-12345678')
  })

  it('starts the reviewer only reading, whatever Astera\u2019s permission mode (DeepSeek Harness reads it at its start)', async () => {
    const h = rig()
    await h.run()
    expect(h.resolvedWith).toEqual([{ permission: 'read-only' }])
  })

  it("gives the review the variables its start needs, over the registration's", async () => {
    const h = rig({ startEnv: { START: 'needed' }, launch: { check: async () => ({ ok: true as const, env: { START: 'registered' }, secretNames: [] }) } })
    await h.run()
    expect(h.spawned[0].env?.START).toBe('needed')
  })

  it('work that ran in a sandbox makes a Gate before anything is spawned', async () => {
    const h = rig({ implSandboxKind: 'sandbox' })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain(
      "this task's work ran in a sandbox, and the external reviewer Fake Agent cannot be sandboxed. Set the reviewer to Automatic in Settings, or complete the task by hand."
    )
    expect(h.spawned).toEqual([])
    expect(h.review()).toBeUndefined()
  })

  it('a reviewer setting that cannot be read makes a Gate', async () => {
    const h = rig({ settingsThrow: 'EBUSY: resource busy' })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.gateText()).toContain('could not read the reviewer setting: EBUSY: resource busy')
    expect(h.spawned).toEqual([])
  })

  it('a refused settle makes a Gate, and an alreadyReported one does not', async () => {
    const refused = rig({ settleAnswer: { status: 409, body: { error: 'task is not reviewing: completed' } } })
    await refused.run()
    expect(refused.task().status).toBe('blocked')
    expect(refused.gateText()).toContain('the verdict of the external reviewer Fake Agent was refused: ')
    const again = rig({ settleAnswer: { status: 200, body: 'alreadyReported' } })
    await again.run()
    expect(again.state().gates).toEqual([])
  })

  // Final fix wave A4: a person who moved the Task out of `reviewing` is not overruled by the review they left behind
  // Follow-up R1: the review closes its own Dispatch as unproven, or the moved Task could never be started again
  it('a Task moved out of reviewing during a review ends it: the process is killed, its Dispatch closed as unproven, no Gate, the Task untouched', async () => {
    const h = rig({ mode: 'hang-prompt' })
    await h.start({ taskId: h.taskId })
    await until(() => h.prompts().length === 1, 'the agent to be mid-turn')
    const pid = h.pid()
    // what task-update does: the Task moves, the review Dispatch stays open
    h.setState({ ...h.state(), tasks: h.state().tasks.map((t) => (t.id === h.taskId ? { ...t, status: 'pending' as const } : t)) })
    await Promise.race([h.start.externalIdle(), sleep(20_000).then(() => Promise.reject(new Error('not idle')))])
    await gone(pid)
    // Fix round 2: closed before its exit was seen, and marked seen once it is
    await until(() => h.review()?.exitObserved === true, 'the exit to be recorded')
    const d = h.review()!
    expect(d.endedAt).toBeDefined()
    expect(d.workerState).toBe('outcome_unknown')
    expect(d.outcome).toBeUndefined()
    expect(h.task().status).toBe('pending')
    expect(h.state().gates).toEqual([])
    expect(h.handled).toEqual([])
    // the rescued Task can be started again
    const again = openDispatch(h.state(), { taskId: h.taskId, provider: 'claude', accountId: 'c1', sessionId: 'sess2', cwd: h.implCwd, specPath: path.join(h.specsDir, 'again.md') }, NOW)
    expect(again.ok ? '' : again.error).not.toMatch(/already open/)
  })

  // Follow-up R3: a failure that lands before the poll notices the move does not gate the moved Task
  it('an agent that exits mid-turn after the Task moved, before the poll saw it, closes the Dispatch as unproven and opens no Gate', async () => {
    let reads = 0
    const h = rig({
      mode: 'exit-mid-turn',
      pollMs: 60_000,
      treeState: async () => {
        // the person moves the Task while the review starts; the poll will not look for a minute
        if (reads++ === 0) h.setState({ ...h.state(), tasks: h.state().tasks.map((t) => (t.id === h.taskId ? { ...t, status: 'pending' as const } : t)) })
        return 'same'
      }
    })
    await h.run()
    await gone(h.pid())
    expect(h.state().gates).toEqual([])
    expect(h.task().status).toBe('pending')
    const d = h.review()!
    // Fix round 2: the exit was seen before the close, which records it, so a cancel of the moved Task is confirmed
    expect(d).toMatchObject({ workerState: 'outcome_unknown', exitObserved: true })
    expect(d.endedAt).toBeDefined()
    expect(d.outcome).toBeUndefined()
    const plan = planCancel(h.state(), h.taskId, 'person', undefined, NOW)
    if (!plan.ok) throw new Error(plan.error)
    expect(plan.record.confirmed).toBe(true)
  })

  it('a settle refused after the Task left reviewing is dropped and logged, not gated', async () => {
    const h = rig({
      settleAnswer: { status: 409, body: { error: 'task is not reviewing: pending' } },
      beforeSettle: (s) => ({ ...s, tasks: s.tasks.map((t) => (t.id === h.taskId ? { ...t, status: 'pending' as const } : t)) })
    })
    await h.run()
    expect(h.task().status).toBe('pending')
    expect(h.state().gates).toEqual([])
    // Follow-up R1: its Dispatch is closed as unproven, so the moved Task can be started again
    expect(h.review()).toMatchObject({ workerState: 'outcome_unknown' })
    expect(h.review()!.endedAt).toBeDefined()
    expect(h.review()!.outcome).toBeUndefined()
    expect(h.logs.join('\n')).toContain('was refused after its Task left reviewing or its Dispatch closed; dropped')
  })

  it('with no reviewer chosen the automatic path runs and no child is spawned', async () => {
    const h = rig({ reviewBy: null })
    await h.start({ taskId: h.taskId })
    expect(h.startWorker).toHaveBeenCalledTimes(1)
    expect(h.spawned).toEqual([])
    expect(h.start.externalInFlight().size).toBe(0)
  })

  // Review Focus 3: a Dispatch closed under a running review
  it('a Dispatch closed under a running review kills the process and records nothing', async () => {
    const h = rig({ mode: 'hang-prompt' })
    await h.start({ taskId: h.taskId })
    await until(() => h.prompts().length === 1, 'the agent to be mid-turn')
    const pid = h.pid()
    expect(alive(pid)).toBe(true)
    expect([...h.start.externalInFlight()]).toEqual([h.review()!.id])
    // what worker-stop does
    h.setState({ ...h.state(), dispatches: h.state().dispatches.map((d) => (d.review ? { ...d, endedAt: NOW, outcome: 'failed' as const, workerState: 'stopped' as const, closedBy: 'stop' as const } : d)) })
    const before = h.state()
    await Promise.race([h.start.externalIdle(), sleep(20_000).then(() => Promise.reject(new Error('not idle')))])
    await gone(pid)
    expect(h.state()).toBe(before)
    expect(h.state().gates).toEqual([])
    expect(h.handled).toEqual([])
  })

  // Fix round 2: the Dispatch of a review that fails into a question is removed; its usage moves to the Run's carry
  it.each([
    // The budget runs from the spawn, and the usage must be reported inside it: 3 s, not 600 ms (the full local suite)
    ['times out', { mode: 'hang-prompt', timeoutMs: 3_000, agentArgs: ['--usage-update'] }],
    ['crashes', { mode: 'exit-mid-turn', agentArgs: ['--usage-update'] }]
  ] as const)('a review that %s into a question keeps its usage in the Run (attempt counted, cost not doubled)', async (_name, o) => {
    const h = rig({ ...o, agentArgs: [...o.agentArgs] })
    await h.start({ taskId: h.taskId })
    await until(() => h.state().gates.some((g) => g.status === 'open'), 'the Gate')
    await h.start.externalIdle()
    expect(h.state().dispatches.some((d) => d.review)).toBe(false)
    const run = h.state().runs[0]
    expect(run.externalUsageCarried).toEqual([{ agentId: REVIEWER.id, modelProviderId: 'unknown', modelId: null, modelProfileId: null, runtimeId: 'local', billingKind: 'unknown', attempts: 1, costs: [{ currency: 'USD', amount: 0.42 }] }])
    expect(externalUsageOf(h.state(), run.id)).toEqual([{ agentId: REVIEWER.id, modelProviderId: 'unknown', modelId: null, modelProfileId: null, runtimeId: 'local', billingKind: 'unknown', attempts: 1, costs: [{ currency: 'USD', amount: 0.42 }] }])
  })

  it('a review closed under a running turn keeps the usage its agent had reported (Task 21c, fix round 1)', async () => {
    const h = rig({ mode: 'hang-prompt', agentArgs: ['--usage-update'] })
    await h.start({ taskId: h.taskId })
    await until(() => h.prompts().length === 1, 'the agent to be mid-turn')
    await until(() => h.acpLines.some((l) => l.line.includes('usage_update')), 'the usage to arrive')
    const pid = h.pid()
    h.setState({ ...h.state(), dispatches: h.state().dispatches.map((d) => (d.review ? { ...d, endedAt: NOW, outcome: 'failed' as const, workerState: 'stopped' as const, closedBy: 'stop' as const } : d)) })
    await Promise.race([h.start.externalIdle(), sleep(20_000).then(() => Promise.reject(new Error('not idle')))])
    await gone(pid)
    expect(h.review()!.externalUsage).toEqual({ agentId: REVIEWER.id, context: { used: 500, size: 1000 }, cost: { amount: 0.42, currency: 'USD' } })
  })

  // Universal agents Task 14: a review Dispatch `tasks cancel` closed is reported back once its process is seen to end
  it('a review Dispatch a cancel closed is marked seen once its process ends, which confirms the cancel', async () => {
    const h = rig({ mode: 'hang-prompt' })
    await h.start({ taskId: h.taskId })
    await until(() => h.prompts().length === 1, 'the agent to be mid-turn')
    const pid = h.pid()
    // What tasks cancel commits: the review closed unseen, the Task failed with its record
    const plan = planCancel(h.state(), h.taskId, 'person', undefined, NOW)
    if (!plan.ok) throw new Error(plan.error)
    expect(plan.record.confirmed).toBe(false)
    h.setState(plan.next)
    await gone(pid)
    await until(() => h.state().tasks.find((t) => t.id === h.taskId)?.cancelled?.confirmed === true, 'the cancel to be confirmed')
    expect(h.state().dispatches.find((d) => d.review)).toMatchObject({ exitObserved: true, closedBy: 'stop', endedAt: NOW })
    // The implementation attempt, closed before the cancel, is not one of its stops
    expect(h.state().dispatches.find((d) => !d.review)?.exitObserved).toBeUndefined()
    expect(h.state().gates).toEqual([])
    expect(h.handled).toEqual([])
  })

  // Review Focus 1: dispose
  it('disposeExternal during a turn kills the process and leaves the state untouched', async () => {
    const h = rig({ mode: 'hang-prompt' })
    await h.start({ taskId: h.taskId })
    await until(() => h.prompts().length === 1, 'the agent to be mid-turn')
    const pid = h.pid()
    const before = h.state()
    const writes = h.history.length
    h.start.disposeExternal()
    await Promise.race([h.start.externalIdle(), sleep(20_000).then(() => Promise.reject(new Error('not idle')))])
    await gone(pid)
    await sleep(150)
    expect(h.state()).toBe(before)
    expect(h.history.length).toBe(writes)
    expect(h.review()!.endedAt).toBeUndefined()
    expect(h.handled).toEqual([])
    expect(h.start.externalInFlight().size).toBe(0)
  })

  // Final fix wave D2: however many ends call stop, the process is killed once
  it.each([
    ['a verdict', {}],
    ['a file changed without asking', { mode: 'edits-without-asking' }],
    ['a timeout', { mode: 'hang-prompt', timeoutMs: 600 }]
  ])('kills the agent once after %s', async (_label, o) => {
    const h = rig(o)
    await h.run()
    await gone(h.pid())
    expect(h.kills).toEqual([h.pid()])
  })

  // Review Focus 1: the kill that follows a verdict is ours
  it('the kill after a verdict is not read as an exit mid-turn', async () => {
    const h = rig()
    await h.run()
    await gone(h.pid())
    await sleep(300)
    expect(h.state().gates).toEqual([])
    expect(h.task().status).toBe('completed')
    expect(h.state().dispatches.filter((d) => d.review)).toHaveLength(1)
  })

  it('a failure of an older review leaves a newer review Dispatch of the Task alone', async () => {
    const h = rig({ mode: 'hang-prompt', timeoutMs: 700, pollMs: 60_000 })
    await h.start({ taskId: h.taskId })
    await until(() => h.prompts().length === 1, 'the agent to be mid-turn')
    const stale = h.review()!
    // Another driver replaced it before the poll noticed: the named Dispatch is gone and a newer one is open
    h.setState({ ...h.state(), dispatches: h.state().dispatches.map((d) => (d.id === stale.id ? { ...d, id: 'dsp_newer', sessionId: 'acp:ffffffff' } : d)) })
    await Promise.race([h.start.externalIdle(), sleep(20_000).then(() => Promise.reject(new Error('not idle')))])
    expect(h.state().dispatches.some((d) => d.id === 'dsp_newer')).toBe(true)
    expect(h.state().gates).toEqual([])
    expect(h.task().status).toBe('reviewing')
    expect(h.logs.join('\n')).toContain('failed after its Dispatch was closed')
  })

  // The budget and the poll are timers of the review's own: every end clears both
  it('no timer or interval survives the end of a review, however it ended', async () => {
    const made: { delay: number; handle: { _destroyed?: boolean } }[] = []
    const st = globalThis.setTimeout
    const si = globalThis.setInterval
    const spyT = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      const handle = st(fn, ms, ...rest)
      made.push({ delay: ms ?? 0, handle: handle as never })
      return handle
    }) as never)
    const spyI = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      const handle = si(fn, ms, ...rest)
      made.push({ delay: ms ?? 0, handle: handle as never })
      return handle
    }) as never)
    try {
      const opts = { timeoutMs: 12_345, pollMs: 777 }
      await rig({ ...opts }).run()
      await rig({ ...opts, mode: 'exit-mid-turn' }).run()
      const disposed = rig({ ...opts, mode: 'hang-prompt' })
      await disposed.start({ taskId: disposed.taskId })
      await until(() => disposed.prompts().length === 1, 'the agent to be mid-turn')
      disposed.start.disposeExternal()
      await disposed.start.externalIdle()
    } finally {
      spyT.mockRestore()
      spyI.mockRestore()
    }
    const ours = made.filter((m) => m.delay === 12_345 || m.delay === 777)
    expect(ours).toHaveLength(6)
    for (const m of ours) expect(m.handle._destroyed, `a timer of ${m.delay} ms is still pending`).toBe(true)
  })

  // Fix round 1, finding 1: a driver that has been disposed starts nothing, wherever its start was suspended
  describe('after disposeExternal', () => {
    const quiet = (h: ReturnType<typeof rig>): void => {
      expect(h.spawned).toEqual([])
      expect(h.prompts()).toEqual([])
      expect(h.handled).toEqual([])
      expect(h.state().gates).toEqual([])
      expect(h.start.externalInFlight().size).toBe(0)
    }

    it('a settings read that resolves only after the dispose opens no Dispatch, no Gate, and does not fall through to the automatic path', async () => {
      const h = rig({ hold: 'settings' })
      const starting = h.start({ taskId: h.taskId })
      h.start.disposeExternal()
      h.release()
      await starting
      quiet(h)
      expect(h.review()).toBeUndefined()
      expect(h.task().status).toBe('reviewing')
      expect(h.startWorker).not.toHaveBeenCalled()
    })

    it('a settings read that fails after the dispose opens no Gate either', async () => {
      const h = rig({ hold: 'settings', settingsThrow: 'EBUSY' })
      const starting = h.start({ taskId: h.taskId })
      h.start.disposeExternal()
      h.release()
      await starting
      quiet(h)
      expect(h.task().status).toBe('reviewing')
    })

    it('a start suspended at the path guard spawns nothing and opens no Dispatch', async () => {
      const h = rig({ hold: 'path' })
      const starting = h.start({ taskId: h.taskId })
      await sleep(30)
      h.start.disposeExternal()
      h.release()
      await starting
      quiet(h)
      expect(h.review()).toBeUndefined()
    })

    it('a start suspended at the commit of its Dispatch spawns nothing, and the Dispatch is left open for the next driver', async () => {
      const h = rig({ hold: 'commit' })
      const starting = h.start({ taskId: h.taskId })
      await sleep(30)
      // the state already has the Dispatch, and it is already counted as in flight
      expect(h.review()).toBeDefined()
      expect([...h.start.externalInFlight()]).toEqual([h.review()!.id])
      h.start.disposeExternal()
      h.release()
      await starting
      await h.start.externalIdle()
      await sleep(100)
      quiet(h)
      expect(h.review()!.endedAt).toBeUndefined()
    })

    it('a later start on the same starter does nothing on the external path, and the automatic path still runs', async () => {
      const h = rig()
      h.start.disposeExternal()
      await h.start({ taskId: h.taskId })
      quiet(h)
      expect(h.review()).toBeUndefined()
      const auto = rig({ reviewBy: null })
      auto.start.disposeExternal()
      await auto.start({ taskId: auto.taskId })
      expect(auto.startWorker).toHaveBeenCalledTimes(1)
    })

    it('a commit that fails takes the review out of the in-flight set and gates as a failed start does', async () => {
      const h = rig({ commitFails: true })
      await h.start({ taskId: h.taskId })
      expect(h.start.externalInFlight().size).toBe(0)
      await h.start.externalIdle()
      expect(h.spawned).toEqual([])
      expect(h.task().status).toBe('blocked')
      expect(h.gateText()).toContain('disk full')
    })
  })

  it('the new Dispatch is in externalInFlight as soon as startReview resolves', async () => {
    const h = rig({ mode: 'hang-prompt' })
    await h.start({ taskId: h.taskId })
    expect([...h.start.externalInFlight()]).toEqual([h.review()!.id])
  })

  // Fix round 1, finding 2: spec 3.4 step 9, the agent's messages are in the transcript
  it('keeps each turn’s message in the transcript, cut at a cap with a marker', async () => {
    const h = rig()
    await h.run()
    expect(h.acpLines.map((l) => l.line).join('\n')).toContain('Second line.')
    const long = rig({ mode: 'no-verdict-twice', message: 'x'.repeat(25_000) })
    await long.run()
    const logged = long.acpLines.map((l) => l.line)
    expect(logged.some((l) => l.includes('x'.repeat(20_000)) && !l.includes('x'.repeat(20_001)))).toBe(true)
    expect(logged.join('\n')).toMatch(/cut at 20000 characters/)
  })

  // Universal agents Task 13: a Task's own reviewer decides who reviews it, whatever Settings' reviewBy says
  describe("a Task's own reviewer", () => {
    it('an ext_ reviewer opens an external review Dispatch with that registration even when reviewBy is null', async () => {
      const h = rig({ reviewBy: null, taskReviewer: { agentId: REVIEWER.id }, implGit: { base: 'b0', head: 'h1' } })
      await h.start({ taskId: h.taskId })
      expect(h.startWorker).not.toHaveBeenCalled()
      // The Dispatch it opened: that registration, the implementer (an account) is another agent, and the head it judges
      expect(h.history.flatMap((s) => s.dispatches).find((x) => x.review)).toMatchObject({
        review: true,
        externalReviewer: { id: REVIEWER.id, name: REVIEWER.name },
        independence: 'cross-agent',
        reviewHead: 'h1'
      })
      await h.start.externalIdle()
      expect(h.task().status).toBe('completed')
    })

    it('wins over reviewBy naming another registration', async () => {
      const other: ExternalReviewer = { id: 'ext_99999999', name: 'Other', command: 'other-agent', args: [] }
      // Settings choose `other`; the Task chose REVIEWER
      const h = rig({ taskReviewer: { agentId: REVIEWER.id }, extraReviewers: [other], reviewBy: other.id })
      await h.run()
      expect(h.review()).toMatchObject({ externalReviewer: { id: REVIEWER.id } })
      expect(h.task().status).toBe('completed')
    })

    it('chosen accounts take the account path though Settings chose an external reviewer, and nothing is spawned', async () => {
      const h = rig({ taskReviewer: { accountIds: ['x1'] } })
      await h.start({ taskId: h.taskId })
      expect(h.spawned).toEqual([])
      expect(h.startWorker).toHaveBeenCalledTimes(1)
      expect(h.startWorker.mock.calls[0][0]).toMatchObject({ provider: 'codex', accountId: 'x1' })
      expect(h.review()).toMatchObject({ accountId: 'x1', provider: 'codex', independence: 'cross-agent' })
      expect(h.review()).not.toHaveProperty('externalReviewer')
    })

    // Fix round 1, Important 1: the range ends at the head the work recorded, whatever landed in the folder since
    it('a completed Task reviewed after a sibling commit landed in its folder is shown its own range, ending at its head', async () => {
      const h = rig({
        taskReviewer: { agentId: REVIEWER.id },
        rangeDiff: (cwd, base, head, o) => readRangeDiff(cwd, base, head, o),
        headOf: async (cwd) => gitSync(cwd, ['rev-parse', 'HEAD'])
      })
      const g = (args: string[]): string => gitSync(h.implCwd, args)
      g(['init', '-q'])
      g(['config', 'user.email', 't@t'])
      g(['config', 'user.name', 't'])
      g(['config', 'core.autocrlf', 'false'])
      fs.writeFileSync(path.join(h.implCwd, 'a.txt'), 'one\n')
      g(['add', '-A'])
      g(['commit', '-q', '-m', 'base'])
      const base = g(['rev-parse', 'HEAD'])
      fs.writeFileSync(path.join(h.implCwd, 'a.txt'), 'the changed line\n')
      g(['commit', '-q', '-am', 'work'])
      const head = g(['rev-parse', 'HEAD'])
      // A sibling Task's commit lands in the same folder after the work ended
      fs.writeFileSync(path.join(h.implCwd, 'sibling.txt'), 'the sibling line\n')
      g(['add', '-A'])
      g(['commit', '-q', '-m', 'sibling'])
      const moved = g(['rev-parse', 'HEAD'])
      h.setState({ ...h.state(), dispatches: h.state().dispatches.map((d) => (d.taskId === h.taskId && !d.review ? { ...d, git: { base, head } } : d)) })
      await h.run()
      expect(h.review()).toMatchObject({ reviewHead: head })
      const prompt = h.prompts()[0]
      expect(prompt).toContain('+the changed line')
      expect(prompt).not.toContain('the sibling line')
      // The folder's move is said, so a file read there is not taken for this work
      expect(prompt).toContain(moved)
      expect(prompt).toContain(head)
    }, 30_000)

    // Fix round 1, Important 2: the reviewer is read again just before the review opens
    it('a reviewer changed while the external start began is started over with: the new one reviews, never the old', async () => {
      const h = rig({ taskReviewer: { agentId: REVIEWER.id }, hold: 'path' })
      const starting = h.start({ taskId: h.taskId })
      await sleep(30)
      h.setState({ ...h.state(), tasks: h.state().tasks.map((t) => (t.id === h.taskId ? { ...t, reviewer: { accountIds: ['x1'] } } : t)) })
      h.release()
      await starting
      await h.start.externalIdle()
      expect(h.spawned).toEqual([])
      expect(h.history.flatMap((s) => s.dispatches).some((d) => d.review && d.externalReviewer !== undefined)).toBe(false)
      expect(h.startWorker).toHaveBeenCalledTimes(1)
      expect(h.review()).toMatchObject({ accountId: 'x1', provider: 'codex' })
    })

    it('a reviewer chosen while Settings’ external reviewer was starting takes the review from it', async () => {
      const h = rig({ hold: 'path' })
      const starting = h.start({ taskId: h.taskId })
      await sleep(30)
      h.setState({ ...h.state(), tasks: h.state().tasks.map((t) => (t.id === h.taskId ? { ...t, reviewer: { accountIds: ['x1'] } } : t)) })
      h.release()
      await starting
      await h.start.externalIdle()
      expect(h.spawned).toEqual([])
      expect(h.review()).toMatchObject({ accountId: 'x1' })
    })

    it('a sandbox refusal of a chosen external reviewer is marked as one `tasks review` may choose again over', async () => {
      const h = rig({ implSandboxKind: 'sandbox', reviewBy: null, taskReviewer: { agentId: REVIEWER.id } })
      await h.run()
      expect(h.task().status).toBe('blocked')
      expect(h.gateText()).toContain('Choose another reviewer for it with `tasks review`')
      expect(h.state().gates[0]).toMatchObject({ chosenReviewer: REVIEWER.id })
    })

    it('a chosen registration that is gone opens a question naming it, and no other reviewer stands in', async () => {
      const h = rig({ taskReviewer: { agentId: 'ext_deadbeef' } })
      await h.run()
      expect(h.spawned).toEqual([])
      expect(h.startWorker).not.toHaveBeenCalled()
      expect(h.task().status).toBe('blocked')
      expect(h.gateText()).toContain('ext_deadbeef')
      expect(h.review()).toBeUndefined()
    })
  })
})

// Universal agents Task 14, fix round 3: a failed external review's Dispatch is removed as its Gate opens, and a cancel of
// the blocked Task waits on the reviewer's end all the same (Task.reviewEndsUnseen); nothing else about the failure changes
// Model profiles design 3.7 (Ruling 18): an OpenCode reviewer reviews on the Task's own reviewer's profile when the Task
// pinned one (`--reviewer-model-profile`), else on Settings' (reviewByModelProfile) when the review runs on Settings'
// reviewer. Read and checked at the start like a worker's attempt, recorded on the review Dispatch before the spawn; a
// refusal fails the review into a Gate, and nothing starts without the profile.
describe('an external review on a model profile', () => {
  const OC: Partial<ExternalReviewer> = { name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' }
  const MP_A = 'mp_aaaaaaaaaaaa'
  const MP_B = 'mp_bbbbbbbbbbbb'
  const profileOf = (id: string, over: Partial<ModelProfile> = {}): ModelProfile => ({
    id, revision: 1, name: id === MP_A ? 'Pinned' : 'Settings', agentProviderId: 'opencode', modelProviderId: 'ollama',
    modelId: id === MP_A ? 'gpt-oss:20b' : 'qwen3:8b', runtimeId: 'local', authKind: 'local-no-auth', endpoint: { baseUrl: 'http://127.0.0.1:11434' },
    billingKind: 'local', allowInCollaboration: false, status: 'active', createdAt: NOW, updatedAt: NOW, ...over
  })
  function port(profiles: ModelProfile[], check: ModelProfilesPort['check'] = async () => ({ ok: true })) {
    const store: ModelProfileStore = { version: 1, profiles, allowedEndpoints: [] }
    const checked: string[] = []
    const p: ModelProfilesPort = { read: async () => structuredClone(store), check: async (profile, allowed) => (checked.push(profile.id), check(profile, allowed)) }
    return { port: p, checked }
  }
  const bindingIn = (h: ReturnType<typeof rig>) => h.history.flatMap((s) => s.dispatches).find((x) => x.review && x.modelBinding)?.modelBinding
  const modelIn = (env: Record<string, string | undefined> | undefined): unknown => (JSON.parse(env?.OPENCODE_CONFIG_CONTENT ?? '{}') as { model?: unknown }).model

  it("a Task's own reviewer reviews on the profile the Task pinned for it", async () => {
    const mp = port([profileOf(MP_A)])
    const h = rig({ reviewer: OC, fakeCommand: 'opencode', reviewBy: null, taskReviewer: { agentId: REVIEWER.id, modelProfileId: MP_A }, modelProfiles: mp.port })
    await h.run()
    expect(h.task().status).toBe('completed')
    expect(mp.checked).toEqual([MP_A])
    expect(h.review()?.modelBinding).toMatchObject({ profileId: MP_A, modelId: 'gpt-oss:20b' })
    expect(modelIn(h.spawned[0].env)).toBe('ollama/gpt-oss:20b')
  })

  it("Settings' reviewer reviews on Settings' profile when the Task pinned none, with no collaboration check", async () => {
    const mp = port([profileOf(MP_B)])
    const h = rig({ reviewer: OC, fakeCommand: 'opencode', reviewByModelProfile: MP_B, modelProfiles: mp.port })
    await h.run()
    expect(h.task().status).toBe('completed')
    expect(h.review()?.modelBinding).toMatchObject({ profileId: MP_B, modelId: 'qwen3:8b' })
    expect(modelIn(h.spawned[0].env)).toBe('ollama/qwen3:8b')
  })

  it("the Task's pinned profile is used over Settings', and a reviewer the Task pinned with none takes none of Settings'", async () => {
    const mp = port([profileOf(MP_A), profileOf(MP_B)])
    const pinned = rig({ reviewer: OC, fakeCommand: 'opencode', reviewByModelProfile: MP_B, taskReviewer: { agentId: REVIEWER.id, modelProfileId: MP_A }, modelProfiles: mp.port })
    await pinned.run()
    expect(pinned.review()?.modelBinding?.profileId).toBe(MP_A)
    const plain = rig({ reviewer: OC, fakeCommand: 'opencode', reviewByModelProfile: MP_B, taskReviewer: { agentId: REVIEWER.id }, modelProfiles: mp.port })
    await plain.run()
    expect(plain.task().status).toBe('completed')
    expect(plain.review()?.modelBinding).toBeUndefined()
    expect(plain.spawned[0].env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
  })

  it('an archived or deleted profile, or a failed check, fails the review into a Gate with its code, and nothing is spawned', async () => {
    const cases: Array<[ModelProfile[], ModelProfilesPort['check'] | undefined, string]> = [
      [[profileOf(MP_B, { status: 'archived', archivedAt: NOW })], undefined, '(code MODEL_PROFILE_ARCHIVED)'],
      [[], undefined, '(code MODEL_PROFILE_UNKNOWN)'],
      [[profileOf(MP_B)], async () => ({ ok: false, reason: 'model-missing' }), '(code MODEL_PROFILE_CHECK_FAILED, reason model-missing)']
    ]
    for (const [profiles, check, code] of cases) {
      const mp = port(profiles, check)
      const h = rig({ reviewer: OC, fakeCommand: 'opencode', reviewByModelProfile: MP_B, modelProfiles: mp.port })
      await h.run()
      expect(h.task().status, code).toBe('blocked')
      expect(h.spawned, code).toEqual([])
      expect(bindingIn(h), code).toBeUndefined()
      expect(h.gateText(), code).toContain('the external reviewer OpenCode could not be started: ')
      expect(h.gateText(), code).toContain(code)
    }
  })

  it('a pinned profile is read after the version gate: a reviewer too old is refused first', async () => {
    let reads = 0
    const p: ModelProfilesPort = { read: async () => (reads++, { version: 1, profiles: [profileOf(MP_A)], allowedEndpoints: [] }), check: async () => ({ ok: true }) }
    const h = rig({
      reviewer: OC,
      fakeCommand: 'opencode',
      reviewBy: null,
      taskReviewer: { agentId: REVIEWER.id, modelProfileId: MP_A },
      modelProfiles: p,
      versionCheck: async () => ({ version: '0.0.1', min: '1.0.0', refusal: 'OpenCode 0.0.1 is older than 1.0.0.' })
    })
    await h.run()
    expect(reads).toBe(0)
    expect(h.gateText()).toContain('(code UNSUPPORTED_VERSION)')
  })

  // Model profiles design 3.11 (controller ruling 19): the model independence of an external review is decided once its
  // model profile's binding is written, before the agent is spawned, and recorded on its Dispatch. When the Task or
  // Settings requires a different model, a same or unknown model fails the review into a question with the reason, and
  // the reviewer is never spawned.
  describe('a different model', () => {
    const GPT_OSS: ModelBinding = {
      profileId: 'mp_cccccccccccc', revision: 1, name: 'Worker model', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', baseUrl: 'http://10.0.0.5:11434',
      runtimeId: 'local', billingKind: 'local', authKind: 'local-no-auth'
    }
    const independenceIn = (h: ReturnType<typeof rig>) => h.history.flatMap((s) => s.dispatches).find((x) => x.review && x.modelIndependence)?.modelIndependence

    it('required by the Task: a Claude account’s work reviewed on an Ollama profile is another model, and runs', async () => {
      const mp = port([profileOf(MP_A)])
      const h = rig({ reviewer: OC, fakeCommand: 'opencode', reviewBy: null, taskReviewer: { agentId: REVIEWER.id, modelProfileId: MP_A }, modelProfiles: mp.port, requireDifferent: 'task' })
      await h.run()
      expect(h.task().status).toBe('completed')
      expect(h.spawned).toHaveLength(1)
      expect(h.review()?.modelIndependence).toBe('different-model')
    })

    it('required by the Task: a reviewer on OpenCode’s own settings has an unknown model, and is never spawned', async () => {
      const h = rig({ reviewer: OC, fakeCommand: 'opencode', reviewBy: null, taskReviewer: { agentId: REVIEWER.id }, requireDifferent: 'task' })
      await h.run()
      expect(h.task().status).toBe('blocked')
      expect(h.spawned).toEqual([])
      expect(h.gateText()).toContain(DIFFERENT_MODEL_REFUSAL)
      expect(independenceIn(h)).toBe('model-unknown')
      // The Task's own reviewer: its question is marked, so `tasks review` may choose another over it
      expect(h.state().gates.find((g) => g.status === 'open')).toMatchObject({ chosenReviewer: REVIEWER.id })
    })

    it('required by Settings alone: a reviewer on the same Ollama model as the work, at another address, is never spawned', async () => {
      const mp = port([profileOf(MP_B, { modelId: 'gpt-oss:20b' })])
      const h = rig({ reviewer: OC, fakeCommand: 'opencode', reviewByModelProfile: MP_B, modelProfiles: mp.port, implModel: GPT_OSS, requireDifferent: 'settings' })
      await h.run()
      expect(h.task().status).toBe('blocked')
      expect(h.spawned).toEqual([])
      expect(h.gateText()).toContain(DIFFERENT_MODEL_REFUSAL)
      // The binding it would have run on was written first, and the comparison read it
      expect(bindingIn(h)).toMatchObject({ profileId: MP_B, modelId: 'gpt-oss:20b' })
      expect(independenceIn(h)).toBe('same-model')
      // Settings' reviewer: its question is not one `tasks review` answers
      expect(h.state().gates.find((g) => g.status === 'open')?.chosenReviewer).toBeUndefined()
    })

    // Fix round 1, ruling 5: work on no model profile has an unknown model, so no reviewer would do: the advice says so
    it('required by Settings alone: work whose own model is unknown is refused with advice on the work, never spawning', async () => {
      const mp = port([profileOf(MP_B)])
      const h = rig({ reviewer: OC, fakeCommand: 'opencode', reviewByModelProfile: MP_B, modelProfiles: mp.port, implModel: null, requireDifferent: 'settings' })
      await h.run()
      expect(h.task().status).toBe('blocked')
      expect(h.spawned).toEqual([])
      expect(h.gateText()).toContain(DIFFERENT_MODEL_REFUSAL)
      expect(h.gateText()).toContain(DIFFERENT_MODEL_ADVICE.workUnknown)
      expect(h.gateText()).not.toContain(DIFFERENT_MODEL_ADVICE.settings)
    })

    it('required by Settings alone: a reviewer on another Ollama model than the work’s runs', async () => {
      const mp = port([profileOf(MP_B)])
      const h = rig({ reviewer: OC, fakeCommand: 'opencode', reviewByModelProfile: MP_B, modelProfiles: mp.port, implModel: GPT_OSS, requireDifferent: 'settings' })
      await h.run()
      expect(h.task().status).toBe('completed')
      expect(h.review()?.modelIndependence).toBe('different-model')
    })

    it('required by neither: the same model and an unknown one review as before, and the Dispatch records which', async () => {
      const mp = port([profileOf(MP_B, { modelId: 'gpt-oss:20b' })])
      const same = rig({ reviewer: OC, fakeCommand: 'opencode', reviewByModelProfile: MP_B, modelProfiles: mp.port, implModel: GPT_OSS })
      await same.run()
      expect(same.task().status).toBe('completed')
      expect(same.review()?.modelIndependence).toBe('same-model')
      const plain = rig({ reviewer: OC, fakeCommand: 'opencode' })
      await plain.run()
      expect(plain.task().status).toBe('completed')
      expect(plain.review()?.modelIndependence).toBe('model-unknown')
    })
  })
})

describe('a failed external review and a cancel of its Task', () => {
  const person = { sessionId: '', role: 'cli' as const }
  type Answer = { cancelled: { confirmed: boolean } }
  const cancel = (h: ReturnType<typeof rig>) => handleCommand(h.deps, person, 'tasks-cancel', { task: h.taskId })
  const result = async (h: ReturnType<typeof rig>) => (await handleCommand(h.deps, person, 'tasks-result', { task: h.taskId })).body
  const without = (s: OrchState): OrchState => ({ ...s, tasks: s.tasks.map(({ reviewEndsUnseen: _gone, ...t }) => t) })

  it('a reviewer whose end was not seen keeps the cancel unconfirmed, and tasks result says unknown', async () => {
    const h = rig({ mode: 'no-verdict-twice', message: 'I am not sure yet.', exitReport: 'kill-error' })
    await h.run()
    expect(h.task().status).toBe('blocked')
    const id = h.history.flatMap((s) => s.dispatches).find((x) => x.review)!.id
    expect(h.state().dispatches.some((x) => x.review)).toBe(false)
    expect(h.task().reviewEndsUnseen).toEqual([{ dispatchId: id }])
    const answered = await cancel(h)
    expect(answered.status, JSON.stringify(answered.body)).toBe(200)
    expect((answered.body as Answer).cancelled.confirmed).toBe(false)
    await sleep(300)
    expect(h.task().cancelled?.confirmed).toBe(false)
    expect(await result(h)).toMatchObject({ status: 'unknown' })
  })

  it('the reviewer’s end seen after the cancel confirms it, and tasks result reads cancelled', async () => {
    const h = rig({ mode: 'no-verdict-twice', message: 'I am not sure yet.', exitReport: 1_500 })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.task().reviewEndsUnseen).toHaveLength(1)
    expect((((await cancel(h)).body) as Answer).cancelled.confirmed).toBe(false)
    await until(() => h.task().cancelled?.confirmed === true, 'the late exit to confirm the cancel')
    expect(h.task()).not.toHaveProperty('reviewEndsUnseen')
    expect(await result(h)).toMatchObject({ status: 'cancelled' })
  })

  it('a reviewer whose exit was seen before the Gate leaves nothing unseen: the cancel is confirmed at once', async () => {
    const h = rig({ mode: 'exit-mid-turn' })
    await h.run()
    expect(h.task().status).toBe('blocked')
    expect(h.task()).not.toHaveProperty('reviewEndsUnseen')
    expect((((await cancel(h)).body) as Answer).cancelled.confirmed).toBe(true)
    expect(await result(h)).toMatchObject({ status: 'cancelled' })
  })

  it('changes nothing else: the Dispatches, the review rounds and repairs, the Gate, tasks result, and the retry its answer makes', async () => {
    const h = rig({ mode: 'no-verdict-twice', message: 'I am not sure yet.', exitReport: 'kill-error' })
    const before = h.state()
    await h.run()
    const failed = h.state()
    expect(failed.tasks.find((t) => t.id === h.taskId)?.reviewEndsUnseen).toHaveLength(1)
    // The review Dispatch is gone as it always was, and counts no round
    expect(failed.dispatches).toEqual(before.dispatches)
    expect([reviewRoundOf(failed, h.taskId), repairCountOf(failed, h.taskId)]).toEqual([reviewRoundOf(before, h.taskId), repairCountOf(before, h.taskId)])
    const gate = failed.gates.find((g) => g.taskId === h.taskId && g.status === 'open')!
    expect(gate.question).toMatch(/^The review could not be run: the external reviewer Fake Agent ended without a readable verdict: /)
    // tasks result reads the same with the record and without it
    const withRecord = await result(h)
    h.setState(without(failed))
    expect(withRecord).toEqual(await result(h))
    // The Gate answered: the same answer and the same state, the record apart, as with no record
    h.setState(failed)
    const answeredWith = await handleCommand(h.deps, { sessionId: APP_CALLER }, 'gate-resolve', { id: gate.id, resolution: 'retry' })
    const afterWith = h.state()
    h.setState(without(failed))
    const answeredWithout = await handleCommand(h.deps, { sessionId: APP_CALLER }, 'gate-resolve', { id: gate.id, resolution: 'retry' })
    expect(answeredWith).toEqual(answeredWithout)
    expect(answeredWith.status).toBe(200)
    expect(without(afterWith)).toEqual(h.state())
    // The record stays through the retry: the reviewer may still run
    expect(afterWith.tasks.find((t) => t.id === h.taskId)?.reviewEndsUnseen).toHaveLength(1)
  })
})
