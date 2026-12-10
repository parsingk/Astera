// Universal agents Task 20 (spec UA-54, and the Phase gate's direction-by-direction collaboration matrix, §10.1.3): every
// coordinator → worker direction the collaboration matrix calls eligible, driven through the common tools as that Run's
// coordinator session: `tasks delegate`, the attempt run to its end, `tasks result`, `tasks revise`, the revision run to its
// end, `tasks review` and the verdict, and `tasks result` again. The three core triples are driven by name besides.
//
// **What is real and what is fake.** The command layer, the Host's dispatch loop, its external work driver
// (createExternalWorks), its review starter (createReviewStarter), its validation (createTaskValidation), its repair
// (performRepair) and the commit stamps a Host commit runs (stampResultMessages, stampRunEnds) are the real ones, wired as
// host/checks.ts wires them. The Claude and Codex workers are a fake worker spawn (dispatchLoop.test.ts's pattern): a
// "session" that writes the file and reports through `send worker_done` as its own session. Each ACP agent is the scripted
// fake ACP agent (acp/__fixtures__/fakeAgent.mjs), one registration per behaviour. A check is a fake run: it reads the
// file and exits 0 or 1. No network, no real agent CLI, no account.
//
// **The pairs come from the matrix.** `agents matrix` (collaborationMatrix over this registry) gives them; nothing here
// names a pair, but for the three core triples the plan names.
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDispatchLoop, type DispatchLoop, type DispatchLoopContext } from './exec/dispatchLoop'
import { createExternalWorks, type ExternalWorks } from './exec/externalWork'
import { createReviewStarter, type ExternalReviewDeps, type ReviewStarter } from './exec/review'
import { createTaskValidation, type TaskValidation } from './exec/validation'
import { performRepair, repairTargetFor, type RepairDeps } from './exec/repair'
import { handleCommand, type OrchServerDeps } from './command'
import { APP_CALLER, HOST_CALLER } from '../host/driver'
import { createJob, emptyState, startJobRun, type OrchState } from './state'
import { stampResultMessages } from './inbox'
import { stampRunEnds } from './runRecord'
import { repairCountOf } from './convergence'
import { unavailable } from './pluginChecks'
import { snapshotFor } from './view'
import { nodeProcFactory } from '../sessions/nodeProcFactory'
import { removeFixture, waitPidsGone } from '../testFixtures'
import { readAgentPermissionMode } from '../settings/agentPermissionMode'
import { createHostAgents } from '../../host/agents'
import type { CollaborationMatrix } from '../agents/matrix'
import { ACP_CLASS, EVIDENCE } from '../agents/evidence'
import type { EligibleAgent } from '../agents/eligible'
import type { CollaborationResult } from './collabResult'
import type { Message } from './types'
import type { RevisionSection } from './revise'
import type { Account } from '../types'
import type { RunConfig } from '../run/types'

const AGENT_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../acp/__fixtures__/fakeAgent.mjs')

type Behaviour = 'approve' | 'needs-permission' | 'fails-first-then-passes'
/** The ACP agents of the registry: one registration per behaviour of the fake agent. */
const FAKES: ReadonlyArray<{ id: string; name: string; behaviour: Behaviour }> = [
  { id: 'ext_a0000001', name: 'Fake approve', behaviour: 'approve' },
  { id: 'ext_b0000002', name: 'Fake needs-permission', behaviour: 'needs-permission' },
  { id: 'ext_c0000003', name: 'Fake fails-first-then-passes', behaviour: 'fails-first-then-passes' }
]
const REGISTRATIONS = FAKES.map((f) => ({ id: f.id, name: f.name, command: `fake-${f.behaviour}`, args: [] as string[] }))
const behaviourOf = (extId: string): Behaviour | undefined => FAKES.find((f) => f.id === extId)?.behaviour
/** The registration a command line is of: the fake agent's behaviour it names. */
const fakeOfCommand = (command: string) => FAKES.find((f) => command === `fake-${f.behaviour}`)
/** The accounts of the registry: one Claude and one Codex account, both signed in, run by the fake worker spawn. */
const ACCOUNTS: Account[] = [
  { id: 'acc_claude', label: 'Claude', configDir: 'claude-config', color: '#888', createdAt: '2026-12-10T00:00:00.000Z', provider: 'claude' },
  { id: 'acc_codex', label: 'Codex', configDir: 'codex-config', color: '#888', createdAt: '2026-12-10T00:00:00.000Z', provider: 'codex' }
]
/** The one check every delegated Task names: a run of the project that passes only when work.txt holds `worked`. */
const CHECK: RunConfig = { id: 'work-check', name: 'work check', type: 'shell', command: 'node check-work.js' } as RunConfig
const INSTRUCTION = 'Add one line to your report saying this is the revision.'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (f: () => boolean, what: () => string, ms = 20_000): Promise<void> => {
  const t = Date.now()
  while (!f()) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what()}`)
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

const dirs: string[] = []
const pids = new Set<number>()
const disposers: Array<() => void> = []
afterEach(async () => {
  for (const d of disposers.splice(0)) d()
  for (const pid of pids) if (pid > 0 && alive(pid)) process.kill(pid)
  await waitPidsGone(pids)
  pids.clear()
  for (const d of dirs.splice(0)) await removeFixture(d)
})

type Caller = { sessionId: string; role?: 'cli' }
const PERSON: Caller = { sessionId: '', role: 'cli' }

/** A Run coordinated by a session of `coordinatorAccount`'s agent, as Astera hands one over (a worktree of its own, the
 *  session in its slot), in a convergence Job (repairs on) that runs one Task at a time. `permission: 'manual'` writes the
 *  app setting that turns the bypass off; with none the Host's default is read from a profile with no settings file. */
function rig(o: { coordinatorAccount: string; permission?: 'manual' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-collab-'))
  dirs.push(dir)
  const project = path.join(dir, 'project')
  const worktree = path.join(dir, 'run-worktree')
  const specsDir = path.join(dir, 'specs')
  for (const d of [project, worktree, specsDir]) fs.mkdirSync(d)
  const settingsPath = path.join(dir, 'app-settings.json')
  if (o.permission === 'manual') fs.writeFileSync(settingsPath, JSON.stringify({ agentPermissionMode: 'manual' }))
  const now = (): string => new Date().toISOString()
  const coordinatorSession = `coord-${o.coordinatorAccount}`

  const job = createJob(
    emptyState(),
    { objective: 'write work.txt', cwd: project, coordinatorAccountId: o.coordinatorAccount, concurrency: 1, convergence: {} },
    now()
  )
  if (!job.ok) throw new Error(job.error)
  const run = startJobRun(job.state, job.value.id, now())
  if (!run.ok) throw new Error(run.error)
  const runId = run.value.id
  let state: OrchState = {
    ...run.state,
    runs: run.state.runs.map((r) => (r.id === runId ? { ...r, coordinatorSessionId: coordinatorSession, worktree } : r))
  }

  const errors: unknown[] = []
  const log = (): void => {}
  // eslint-disable-next-line prefer-const
  let loop: DispatchLoop
  // As a Host commit: the result messages and the Run's end stamped (host/orch.ts), then the loop runs again
  const setState = async (next: OrchState): Promise<void> => {
    const prev = state
    state = stampRunEnds(prev, stampResultMessages(prev, next, now()), now())
    void loop.run().catch((e) => errors.push(e))
  }
  const getState = (): OrchState => state

  // The fake worker spawn: the session is recorded on its Dispatch, then it does the work (or the review) and reports as itself
  const workerStarts: Array<{ dispatchId: string; taskId: string; provider: string; accountId: string; revision?: RevisionSection; review: boolean }> = []
  let sessions = 0
  const send = (sessionId: string, args: Record<string, unknown>) => handleCommand(deps, { sessionId }, 'send', { type: 'worker_done', ...args })
  const startWorker: OrchServerDeps['startWorker'] = async (a) => {
    const sessionId = `sess-${a.provider}-${++sessions}`
    const cwd = path.isAbsolute(a.worktree) ? a.worktree : a.runCwd
    const specPath = path.join(specsDir, `${a.dispatchId}.md`)
    fs.writeFileSync(specPath, a.specFileContent ?? a.spec)
    void (async () => {
      await until(() => state.dispatches.find((d) => d.id === a.dispatchId)?.sessionId === sessionId, () => `the start of ${a.dispatchId} to be recorded`)
      const review = state.dispatches.find((d) => d.id === a.dispatchId)?.review === true
      workerStarts.push({ dispatchId: a.dispatchId, taskId: a.taskId, provider: a.provider, accountId: a.accountId, ...(a.revision ? { revision: a.revision } : {}), review })
      const ids = { taskId: a.taskId, dispatchId: a.dispatchId, outcome: 'succeeded' }
      let r: { status: number; body: unknown }
      if (review) {
        // A convergence Run's reviewer writes its findings beside its brief, and reports
        fs.writeFileSync(`${specPath}.review.json`, JSON.stringify({ issues: [] }))
        r = await send(sessionId, { ...ids, subject: 'Approved', body: 'work.txt holds the word worked.' })
      } else {
        fs.writeFileSync(path.join(cwd, 'work.txt'), 'worked')
        const said = a.revision ? ` Revision ${a.revision.revision}: ${a.revision.instruction}` : ''
        r = await send(sessionId, { ...ids, subject: 'Wrote work.txt', body: `It holds the word worked.${said}` })
      }
      if (r.status >= 400) throw new Error(`worker_done answered ${r.status}: ${JSON.stringify(r.body)}`)
    })().catch((e) => errors.push(e))
    return { sessionId, cwd, specPath }
  }

  // The external agents' command line: the fake agent in its behaviour, its prompts recorded, its attempts counted
  const promptsOf = (extId: string): string => path.join(dir, `${extId}.prompts`)
  const external: ExternalReviewDeps = {
    settings: async () => ({ reviewers: REGISTRATIONS, reviewBy: null }),
    handle: (cmd, args) => handleCommand(deps, { sessionId: HOST_CALLER }, cmd, args),
    spawn: (file, args, opts) => {
      const proc = nodeProcFactory(file, args, opts)
      if (proc.pid > 0) pids.add(proc.pid)
      return proc
    },
    env: () => ({ PATH: process.env.PATH }),
    platform: process.platform,
    clientVersion: '0.0.0-contract',
    writeFile: async (p, text) => void fs.writeFileSync(p, text),
    appendLog: (p, line) => {
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.appendFileSync(p, `${line}\n`)
    },
    pruneReviewLogs: () => {},
    treeState: async () => 'same',
    pollMs: 50,
    resolve: async (r) => {
      const fake = fakeOfCommand(r.command)
      if (fake === undefined) return { ok: false, error: `no fake agent for ${r.command}` }
      const attempts = fake.behaviour === 'fails-first-then-passes' ? ['--state', path.join(dir, `${fake.id}.attempts`)] : []
      return { ok: true, file: process.execPath, args: [AGENT_JS, fake.behaviour, '--record', promptsOf(fake.id), ...attempts] }
    }
  }
  const works: ExternalWorks = createExternalWorks({
    getState,
    setState,
    now,
    log,
    specsDir,
    // The app-wide permission mode, read each time as the Host reads it (host/checks.ts)
    external: { ...external, askMs: 200, permissionMode: () => readAgentPermissionMode(settingsPath) }
  })
  const reviews: ReviewStarter = createReviewStarter({
    getState,
    setState,
    now,
    log,
    accounts: () => ACCOUNTS,
    loginStatus: async () => true,
    assertAllowedPath: async (p) => p,
    startWorker: (w) => startWorker(w),
    specsDir,
    external
  })
  disposers.push(() => works.dispose(), () => reviews.disposeExternal())
  const repairDeps: RepairDeps = {
    getState,
    setState,
    startWorker: (a) => startWorker(a),
    startExternalWork: (a) => works.start(a),
    isAlive: () => false,
    knowledge: async () => undefined,
    lang: () => 'en',
    log,
    now
  }
  // A check is a run of the project: it reads work.txt where the attempt worked, and exits as the file says
  let runs = 0
  const checksRun: string[] = []
  const validation: TaskValidation = createTaskValidation({
    getState,
    setState,
    now,
    lang: () => 'en',
    log,
    assertAllowedPath: async (p) => p,
    storedConfigs: () => [CHECK],
    runs: {
      start: (s) => {
        const runId = `check-${++runs}`
        const file = path.join(s.projectPath, 'work.txt')
        const exitCode = fs.existsSync(file) && fs.readFileSync(file, 'utf8') === 'worked' ? 0 : 1
        checksRun.push(`${s.config.id}=${exitCode}`)
        setTimeout(() => validation.validator.onRunExit({ runId, exitCode }), 5)
        return { runId }
      },
      recentOutput: () => '',
      stop: () => {}
    },
    isAlive: () => false,
    startReview: (a) => reviews(a),
    startRepair: (a) => performRepair(repairDeps, a),
    firstCheckpointHead: () => null,
    diffNames: async () => null,
    pluginCheck: async (plugin) => ({ name: plugin, ...unavailable('no plugin checks here') })
  })

  const deps = {
    getState,
    setState,
    now,
    lang: () => 'en' as const,
    listAccounts: async () => ACCOUNTS,
    listRunConfigs: async () => [{ id: CHECK.id, name: CHECK.name, type: CHECK.type }],
    log,
    runningSessions: () => 0,
    appVersion: () => '1.0.0',
    startWorker,
    releaseWorker: async () => {},
    startValidation: (a: { taskId: string; cwd: string }) => validation.startValidation(a),
    startReview: (a: { taskId: string }) => void reviews(a).catch((e) => errors.push(e)),
    startRepair: (a: { dispatchId: string }) => void performRepair(repairDeps, a).catch((e) => errors.push(e)),
    repairTargetFor: (taskId: string) => repairTargetFor(state, taskId, () => false),
    readReviewFile: async (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null),
    startExternalWork: (a: { dispatchId: string }) => works.start(a),
    // The Host's agents over this registry: what agents-list, agents-eligible, agents-matrix and tasks-delegate read
    agents: createHostAgents({
      registrations: async () => REGISTRATIONS,
      platform: process.platform,
      env: () => ({}),
      spawn: () => {
        throw new Error('the agents list starts nothing')
      },
      clientVersion: '0.0.0-contract'
    })
  } as unknown as OrchServerDeps
  const ctx: DispatchLoopContext = {
    handle: (cmd, args) => handleCommand(deps, { sessionId: HOST_CALLER }, cmd, args),
    getState,
    accounts: () => ACCOUNTS,
    loginStatus: async () => true,
    lang: () => 'en',
    forkRunWorktree: async () => worktree,
    integrate: async () => ({ kind: 'clean' }) as never,
    reap: async () => true,
    isRegisteredWorktree: () => false,
    sessionAlive: () => false,
    sessionBusy: () => false,
    typeInto: () => {},
    mayStart: () => true,
    log,
    nowMs: () => Date.now()
  }
  loop = createDispatchLoop(ctx)

  const as = (caller: Caller, cmd: string, args: Record<string, unknown> = {}) => handleCommand(deps, caller, cmd, args)
  const coordinator = { sessionId: coordinatorSession, role: 'cli' as const }
  /** Everything the coordinator session has been told so far, read as it reads it: `check --run`, each batch acknowledged. */
  const told: Message[] = []
  const check = async (): Promise<Message[]> => {
    let r = await as(coordinator, 'check', { run: runId })
    for (;;) {
      if (r.status !== 200) throw new Error(`check answered ${r.status}: ${JSON.stringify(r.body)}`)
      const batch = r.body as { deliveryId?: string; count: number; messages: Message[] }
      if (batch.count === 0) return told
      told.push(...batch.messages)
      r = await as(coordinator, 'check', { run: runId, ack: batch.deliveryId })
    }
  }
  const task = (id: string) => state.tasks.find((t) => t.id === id)!
  const open = (id: string) => state.dispatches.some((d) => d.taskId === id && d.endedAt === undefined && d.outcome === undefined)
  /** Waits until the Task has come to rest: completed, failed or blocked, nothing of it open. */
  const settled = async (id: string, why: string): Promise<void> => {
    await until(
      () => ['completed', 'failed', 'blocked'].includes(task(id).status) && !open(id),
      () => `${why}: task ${id} is ${task(id).status}; gates ${JSON.stringify(state.gates.filter((g) => g.taskId === id).map((g) => g.question))}; errors ${errors.map(String).join(' | ')}`
    )
    await works.idle()
    await reviews.externalIdle()
  }
  const result = async (id: string, revision?: number): Promise<CollaborationResult> => {
    const r = await as(coordinator, 'tasks-result', { task: id, ...(revision !== undefined ? { revision } : {}) })
    if (r.status !== 200) throw new Error(`tasks result answered ${r.status}: ${JSON.stringify(r.body)}`)
    return r.body as CollaborationResult
  }
  /** The prompts an external agent was given, oldest first. */
  const prompts = (extId: string): string[] =>
    fs.existsSync(promptsOf(extId)) ? fs.readFileSync(promptsOf(extId), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string) : []
  const transcriptOf = (dispatchId: string): string => {
    const d = state.dispatches.find((x) => x.id === dispatchId)!
    return fs.readFileSync(path.join(path.dirname(d.specPath), '..', 'review-logs', `${d.taskId}-${d.id}.log`), 'utf8')
  }
  const snapshotTask = (id: string) =>
    snapshotFor(state, project, () => false, [], () => null, () => true).runs.flatMap((r) => r.tasks).find((t) => t.id === id)
  return {
    runId, worktree, coordinator, deps, errors, workerStarts, checksRun,
    as, task, settled, result, check, prompts, transcriptOf, snapshotTask,
    state: () => state
  }
}
type Rig = ReturnType<typeof rig>

// The matrix over this registry, read once, as `agents matrix` answers it for such a Run, and who each agent is for each role
// (`agents eligible`): nothing is started by either
const planning = rig({ coordinatorAccount: ACCOUNTS[0].id })
const MATRIX = (await planning.as(PERSON, 'agents-matrix', { run: planning.runId })).body as CollaborationMatrix
const ELIGIBLE = (await planning.as(PERSON, 'agents-eligible', { run: planning.runId })).body as EligibleAgent[]
/** What `--agent` or `--reviewer` takes for an agent in a role: its first eligible entry's ref. */
const refOf = (agentId: string, role: 'coordinator' | 'worker' | 'reviewer'): string => {
  const e = ELIGIBLE.find((x) => x.agentId === agentId && x.role === role && x.eligible)
  if (!e) throw new Error(`${agentId} is not eligible as ${role}`)
  return e.ref
}
const isAcp = (agentId: string): boolean => agentId.startsWith('custom.')
const behaviourOfAgent = (agentId: string): Behaviour | undefined => (isAcp(agentId) ? behaviourOf(agentId.slice('custom.'.length)) : undefined)
/** The reviewer a pair is reviewed by: the first eligible one independent of the worker (`cross-agent`), else the first. */
const reviewerFor = (p: { coordinator: string; worker: string }): string => {
  const mine = MATRIX.triples.filter((t) => t.coordinator === p.coordinator && t.worker === p.worker)
  const pick = mine.find((t) => t.independence === 'cross-agent') ?? mine[0]
  if (!pick) throw new Error(`no eligible reviewer for ${p.coordinator} → ${p.worker}`)
  return pick.reviewer
}

/** What the suite drove to the end, by pair (coordinator → worker) and by core triple (→ reviewer), for the summary; and
 *  every direction with the reviewer it had, for the records. */
const driven = { pairs: new Map<string, string>(), triples: new Map<string, string>(), reviewed: new Set<string>() }
const keyOf = (c: string, w: string, r?: string): string => `${c} → ${w}${r !== undefined ? ` → ${r}` : ''}`

/**
 * One direction, all of it, as the coordinator session of its Run: delegate, the attempt's end, the result, a revision and
 * its end, a review by `reviewer` and its verdict, and the result of the revision reviewed.
 */
async function drive(g: Rig, p: { coordinator: string; worker: string; reviewer: string }, kind: 'pair' | 'triple' | 'manual'): Promise<void> {
  const workerRef = refOf(p.worker, 'worker')
  const reviewerRef = refOf(p.reviewer, 'reviewer')
  const behaviour = behaviourOfAgent(p.worker)

  // tasks delegate: the Task, with its criterion and the check that proves it, placed by Astera
  const made = await g.as(g.coordinator, 'tasks-delegate', {
    run: g.runId,
    objective: 'Write work.txt in your folder holding the word worked.',
    acceptance: ['work.txt holds the word worked'],
    agent: workerRef,
    validate: CHECK.id,
    key: 'contract-1'
  })
  expect(made.status, JSON.stringify(made.body)).toBe(201)
  const taskId = (made.body as { task: { id: string } }).task.id
  await g.settled(taskId, 'the delegated attempt')

  // The coordinator is told, once, through its own inbox (`check --run`), and tasks result answers: the Host's evidence
  // apart from the worker's words
  const toldOnce = async (revision: number): Promise<void> => {
    const said = (await g.check()).filter((m) => m.subject === `task ${taskId} revision ${revision}: succeeded`)
    expect(said, `the coordinator told of revision ${revision}`).toHaveLength(1)
    expect(said[0]).toMatchObject({ type: 'status', taskId })
    expect(said[0].body.split('\n').at(-1)).toBe(`astera tasks result --task ${taskId} --revision ${revision}`)
  }
  await toldOnce(1)
  const first = await g.result(taskId)
  expect(first).toMatchObject({ taskId, revision: 1, status: 'succeeded', taskStatus: 'completed', agentId: p.worker })
  expect(first.report).toMatchObject({ untrusted: true, text: expect.stringContaining('It holds the word worked.') })
  expect(first.observed.checks).toEqual([{ evidenceId: `${taskId}:${CHECK.id}`, configId: CHECK.id, exitCode: 0, status: 'passed' }])
  expect(JSON.stringify(first.observed)).not.toContain('It holds the word')
  // fails-first-then-passes: its first change failed the check, and the convergence Run's repair, by the same agent, fixed it
  const repairs = repairCountOf(g.state(), taskId)
  expect(repairs).toBe(behaviour === 'fails-first-then-passes' ? 1 : 0)
  if (behaviour === 'fails-first-then-passes') expect(g.checksRun.slice(0, 2)).toEqual([`${CHECK.id}=1`, `${CHECK.id}=0`])

  // tasks revise: the next revision goes back to the same agent, with the instruction, and is checked afresh. The file
  // revision 1 wrote is taken away, so revision 2's check passes only on what revision 2 wrote
  const workFile = path.join(g.worktree, 'work.txt')
  expect(fs.readFileSync(workFile, 'utf8'), 'revision 1 worked in the Run folder').toBe('worked')
  fs.rmSync(workFile)
  const checksBefore = g.checksRun.length
  const revised = await g.as(g.coordinator, 'tasks-revise', { task: taskId, instruction: INSTRUCTION, key: 'contract-rev-1' })
  expect(revised.status, JSON.stringify(revised.body)).toBe(200)
  expect(revised.body).toMatchObject({ revision: 2 })
  await g.settled(taskId, 'the revision')
  await toldOnce(2)
  expect(g.checksRun.slice(checksBefore), 'revision 2 was checked again').toEqual([`${CHECK.id}=0`])
  const second = await g.result(taskId)
  expect(second).toMatchObject({ revision: 2, status: 'succeeded', agentId: p.worker })
  expect(second.observed.checks).toEqual([{ evidenceId: `${taskId}:${CHECK.id}`, configId: CHECK.id, exitCode: 0, status: 'passed' }])
  if (isAcp(p.worker)) {
    const work = g.prompts(workerRef).filter((t) => t.includes('## How this task ends'))
    expect(work.at(-1)).toContain(INSTRUCTION)
  } else {
    const starts = g.workerStarts.filter((s) => s.taskId === taskId && !s.review)
    expect(starts.at(-1)?.revision).toMatchObject({ revision: 2, instruction: INSTRUCTION })
    expect(second.report?.text).toContain(INSTRUCTION)
  }

  // tasks review: the reviewer reads the revision and judges it, and tasks result reads the verdict
  const asked = await g.as(g.coordinator, 'tasks-review', { task: taskId, reviewer: reviewerRef })
  expect(asked.status, JSON.stringify(asked.body)).toBe(200)
  const independence = p.reviewer === p.worker ? 'same-agent-separate-session' : 'cross-agent'
  expect(asked.body).toMatchObject({ review: { reviewer: reviewerRef, independence: { label: independence, sameAgent: p.reviewer === p.worker } } })
  await g.settled(taskId, 'the review')
  const last = await g.result(taskId)
  expect(last).toMatchObject({ revision: 2, status: 'succeeded', taskStatus: 'completed', agentId: p.worker })
  expect(last.observed.review).toMatchObject({ verdict: 'approved', blocking: 0, revision: 2, sameAgent: p.reviewer === p.worker, independence })
  const review = g.state().dispatches.filter((d) => d.taskId === taskId && d.review).at(-1)!
  if (isAcp(p.reviewer)) expect(review.externalReviewer?.id).toBe(reviewerRef)
  else expect(review).toMatchObject({ accountId: reviewerRef })
  if (behaviourOfAgent(p.reviewer) === 'needs-permission') expect(g.transcriptOf(review.id)).toContain('permission read Read work.txt: allowed')
  if (behaviour === 'needs-permission') {
    const attempts = g.state().dispatches.filter((d) => d.taskId === taskId && !d.review)
    for (const d of attempts) expect(g.transcriptOf(d.id)).toContain('permission edit Edit work.txt: allow-once')
  }
  expect(g.errors).toEqual([])
  if (kind === 'manual') return
  driven.reviewed.add(keyOf(p.coordinator, p.worker, p.reviewer))
  const said = `reviewed by ${p.reviewer} (${independence}), ${repairs} repair${repairs === 1 ? '' : 's'}`
  if (kind === 'pair') driven.pairs.set(keyOf(p.coordinator, p.worker), said)
  else driven.triples.set(keyOf(p.coordinator, p.worker, p.reviewer), `${independence}, ${repairs} repair${repairs === 1 ? '' : 's'}`)
}

const ELIGIBLE_PAIRS = MATRIX.pairs.filter((p) => p.status === 'eligible')
const BLOCKED_PAIRS = MATRIX.pairs.filter((p) => p.status === 'blocked')
const accountOf = (agentId: string): string => refOf(agentId, 'coordinator')

describe('the collaboration matrix over the contract registry', () => {
  it('has eligible pairs, every coordinator a Claude or Codex account and every agent of the registry a worker', () => {
    expect(ELIGIBLE_PAIRS.length).toBeGreaterThan(0)
    const coordinators = new Set(ELIGIBLE_PAIRS.map((p) => p.coordinator))
    for (const c of coordinators) expect(ACCOUNTS.map((a) => a.id)).toContain(accountOf(c))
    const workers = new Set(ELIGIBLE_PAIRS.map((p) => p.worker))
    for (const f of FAKES) expect(workers).toContain(`custom.${f.id}`)
    for (const a of ACCOUNTS) expect([...workers].map((w) => (isAcp(w) ? w : refOf(w, 'worker')))).toContain(a.id)
  })
})

describe('every eligible direction, through the common tools', () => {
  for (const p of ELIGIBLE_PAIRS) {
    const reviewer = reviewerFor(p)
    it(`${p.coordinator} → ${p.worker}, reviewed by ${reviewer}`, async () => {
      await drive(rig({ coordinatorAccount: accountOf(p.coordinator) }), { coordinator: p.coordinator, worker: p.worker, reviewer }, 'pair')
    })
  }
})

// The core triples the plan names, each with every fake ACP agent in its place
const ACP_AGENTS = [...new Set(MATRIX.pairs.map((p) => p.worker))].filter(isAcp)
const CORE_TRIPLES: Array<[string, string, string]> = ACP_AGENTS.flatMap((fake): Array<[string, string, string]> => [
  ['claude', fake, 'codex'],
  ['codex', fake, 'claude'],
  ['claude', 'codex', fake]
])
describe('the core triples', () => {
  for (const [coordinator, worker, reviewer] of CORE_TRIPLES) {
    it(`${coordinator} → ${worker} → ${reviewer}`, async () => {
      const triple = MATRIX.triples.find((t) => t.coordinator === coordinator && t.worker === worker && t.reviewer === reviewer)
      expect(triple, 'the matrix lists the triple').toBeDefined()
      await drive(rig({ coordinatorAccount: accountOf(coordinator) }), { coordinator, worker, reviewer }, 'triple')
    })
  }
})

// An ACP agent's permission request as the Host defines it today: the app-wide permission mode decides a worker's. Its
// default (no setting) lets the request through (the pairs above, whose transcripts say allow-once); 'manual' puts it to
// the person in the app and waits, and the coordinator session cannot answer for them. So under 'manual' every eligible
// pair whose worker is the agent that asks (and each triple over it) does not complete from the coordinator alone: the
// matrix gives that set, each is driven here, and the summary reports them as skipped. A reviewer's request is not the
// person's: the review's read-only policy answers it, whatever the mode, so a review by that agent completes under
// 'manual' too, as one direction shows.
const NEEDS_PERMISSION = ACP_AGENTS.find((a) => behaviourOfAgent(a) === 'needs-permission')!
const MANUAL_WAITS = ELIGIBLE_PAIRS.filter((p) => p.worker === NEEDS_PERMISSION)
const MANUAL_REVIEW = MATRIX.triples.find((t) => t.reviewer === NEEDS_PERMISSION && !isAcp(t.worker))!
const manualSkips: Array<{ pair: string; reason: string }> = []
const manualReviews: string[] = []
describe('needs-permission under the manual permission mode', () => {
  for (const { coordinator, worker } of MANUAL_WAITS) {
    it(`${coordinator} → ${worker} waits for the person, and the coordinator cannot answer for them`, async () => {
      const g = rig({ coordinatorAccount: accountOf(coordinator), permission: 'manual' })
      const made = await g.as(g.coordinator, 'tasks-delegate', {
        run: g.runId,
        objective: 'Write work.txt in your folder holding the word worked.',
        agent: refOf(worker, 'worker'),
        validate: CHECK.id,
        key: 'contract-manual'
      })
      expect(made.status, JSON.stringify(made.body)).toBe(201)
      const taskId = (made.body as { task: { id: string } }).task.id
      await until(() => g.snapshotTask(taskId)?.permissionAsk !== undefined, () => 'the permission request in the app')
      const ask = g.snapshotTask(taskId)!.permissionAsk!
      expect((await g.as(g.coordinator, 'reply', { id: ask.id, body: 'Yes' })).status).toBe(403)
      await sleep(400)
      expect(g.snapshotTask(taskId)?.permissionAsk?.id).toBe(ask.id)
      expect((await g.result(taskId)).status).toBe('running')
      manualSkips.push({ pair: keyOf(coordinator, worker), reason: 'its edit waits for a person in the app; the coordinator session is refused (403)' })
      // The person's answer is what lets it finish
      expect((await g.as({ sessionId: APP_CALLER }, 'reply', { id: ask.id, body: 'Yes' })).status).toBe(200)
      await g.settled(taskId, 'the attempt the person allowed')
      expect((await g.result(taskId)).status).toBe('succeeded')
    })
  }

  const { coordinator, worker, reviewer } = MANUAL_REVIEW
  it(`a review by ${reviewer} completes: ${keyOf(coordinator, worker, reviewer)}, its read answered by the review's policy`, async () => {
    const g = rig({ coordinatorAccount: accountOf(coordinator), permission: 'manual' })
    await drive(g, { coordinator, worker, reviewer }, 'manual')
    const review = g.state().dispatches.filter((d) => d.review).at(-1)!
    expect(g.snapshotTask(review.taskId)?.permissionAsk).toBeUndefined()
    manualReviews.push(keyOf(coordinator, worker, reviewer))
  })
})

/** The catalog agents with no account or registration in this registry: `agents matrix` gives them stand-in entries. */
const STANDINS = new Set(MATRIX.pairs.map((p) => p.worker).filter((w) => !ELIGIBLE.some((e) => e.agentId === w)))
/** Why an agent may not take a side of a pair, by what it is, or undefined when it may: an agent with no registration takes
 *  no role, and an ACP agent coordinates nothing (it is handed no Astera tools). A reason the matrix gives beyond these is
 *  new, and fails the suite. */
const expectedRefusal = (agentId: string, role: 'coordinator' | 'worker'): RegExp | undefined =>
  STANDINS.has(agentId) ? /^NOT_REGISTERED: / : role === 'coordinator' && isAcp(agentId) ? /external agents are kept out of coordinator Jobs/ : undefined

describe('the directions not driven', () => {
  it('are the blocked ones, each for the reason its agents give, and none the suite skipped', () => {
    const skipped = ELIGIBLE_PAIRS.map((p) => keyOf(p.coordinator, p.worker)).filter((k) => !driven.pairs.has(k))
    // The eligible triples left out, by pair, and the rule that leaves them out (§10.1.3): every eligible reviewer is driven
    const leftOut = new Map<string, string[]>()
    for (const t of MATRIX.triples)
      if (!driven.reviewed.has(keyOf(t.coordinator, t.worker, t.reviewer)))
        leftOut.set(keyOf(t.coordinator, t.worker), [...(leftOut.get(keyOf(t.coordinator, t.worker)) ?? []), t.reviewer])
    const reviewers = [...new Set(MATRIX.triples.map((t) => t.reviewer))]
    const reviewersDriven = new Set([...driven.reviewed].map((k) => k.split(' → ')[2]))
    // The blocked pairs as the sides that block them: every pair with such an agent on that side is blocked, for that reason
    const sides = new Map<string, Set<string>>()
    for (const p of BLOCKED_PAIRS)
      for (const role of ['coordinator', 'worker'] as const) {
        const why = p.reasons[role]
        if (why !== undefined) sides.set(`as ${role}: ${why}`, (sides.get(`as ${role}: ${why}`) ?? new Set()).add(p[role]))
      }
    const lines = [
      `collaboration contract (${process.platform}): ${MATRIX.pairs.length} pairs, ${driven.pairs.size} of ${ELIGIBLE_PAIRS.length} eligible driven, ${skipped.length} skipped, ${BLOCKED_PAIRS.length} blocked; ${driven.reviewed.size} of ${MATRIX.triples.length} eligible triples driven (${driven.triples.size} core), every one of the ${reviewers.length} eligible reviewers at least once`,
      ...[...driven.pairs].map(([k, v]) => `  driven   ${k}, ${v}`),
      ...[...driven.triples].map(([k, v]) => `  triple   ${k}, ${v}`),
      ...skipped.map((k) => `  skipped  ${k}: it did not complete (see its test)`),
      `  rule     each eligible pair once, by the first eligible reviewer independent of its worker (else the first), and the core triples; an eligible triple beyond those is left out: it only puts another eligible reviewer, each driven elsewhere, over a pair driven here`,
      ...[...leftOut].map(([pair, rs]) => `  left out ${pair} → {${rs.join(', ')}}`),
      ...manualSkips.map((x) => `  skipped under 'manual'  ${x.pair} (and each triple over it): ${x.reason}`),
      ...manualReviews.map((k) => `  completes under 'manual'  ${k}: a reviewer's permission request is answered by the review's read-only policy, not put to the person`),
      ...[...sides].map(([why, agents]) => `  blocked  ${[...agents].join(', ')} ${why}`)
    ]
    console.log(lines.join('\n'))
    expect(skipped).toEqual([])
    expect(reviewers.filter((r) => !reviewersDriven.has(r)), 'an eligible reviewer never driven').toEqual([])
    // Each pair, eligible or not, is so for the reasons its two agents give
    for (const p of MATRIX.pairs) {
      const c = expectedRefusal(p.coordinator, 'coordinator')
      const w = expectedRefusal(p.worker, 'worker')
      expect(p.status, keyOf(p.coordinator, p.worker)).toBe(c === undefined && w === undefined ? 'eligible' : 'blocked')
      if (c === undefined) expect(p.reasons.coordinator, keyOf(p.coordinator, p.worker)).toBeUndefined()
      else expect(p.reasons.coordinator, keyOf(p.coordinator, p.worker)).toMatch(c)
      if (w === undefined) expect(p.reasons.worker, keyOf(p.coordinator, p.worker)).toBeUndefined()
      else expect(p.reasons.worker, keyOf(p.coordinator, p.worker)).toMatch(w)
    }
    // Under 'manual', exactly the eligible pairs whose worker asks wait for the person, and a review by it does not
    expect(manualSkips.map((x) => x.pair).sort()).toEqual(MANUAL_WAITS.map((p) => keyOf(p.coordinator, p.worker)).sort())
    expect(manualReviews).toEqual([keyOf(MANUAL_REVIEW.coordinator, MANUAL_REVIEW.worker, MANUAL_REVIEW.reviewer)])
  })

  it('are recorded as contract records, an ACP agent by its class, and those records are exactly what it drove', () => {
    const classOf = (id: string): string => (isAcp(id) ? ACP_CLASS : id)
    const drove = new Set(
      [...driven.reviewed].map((k) => {
        const [c, w, r] = k.split(' → ')
        return keyOf(classOf(c), classOf(w), classOf(r))
      })
    )
    const recorded = EVIDENCE.collaborations.filter((r) => r.ref === 'src/core/orchestration/collabContract.test.ts')
    expect(recorded.every((r) => r.kind === 'contract')).toBe(true)
    expect(new Set(recorded.map((r) => keyOf(r.coordinator, r.worker, r.reviewer)))).toEqual(drove)
  })
})
