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
import net from 'node:net'
import readline from 'node:readline'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { COORDINATOR_NUDGE_MS, createDispatchLoop, FINISHED_RUN_GRACE_MS, type DispatchLoop, type DispatchLoopContext } from './exec/dispatchLoop'
import { createExternalWorks, type ExternalWorks } from './exec/externalWork'
import { createReviewStarter, type ExternalReviewDeps, type ReviewStarter } from './exec/review'
import { createTaskValidation, type TaskValidation } from './exec/validation'
import { performRepair, repairTargetFor, type RepairDeps } from './exec/repair'
import { coordinatorReleaseOf } from './exec/releaseDefer'
import { hostOwnsExit } from './exec/exitOwner'
import {
  handleCommand,
  handleExit,
  type AgentTerminalCreate,
  type AgentTerminalsPort,
  type CoordinatorStart,
  type HostSession,
  type OrchServerDeps
} from './command'
import { APP_CALLER, HOST_CALLER } from '../host/driver'
import { createJob, emptyState, startJobRun, type OrchState } from './state'
import { OrchestrationStore } from './store'
import { stampResultMessages } from './inbox'
import { stampRunEnds } from './runRecord'
import { repairCountOf } from './convergence'
import { unavailable } from './pluginChecks'
import { outcomeOf, snapshotFor } from './view'
import { nodeProcFactory } from '../sessions/nodeProcFactory'
import { removeFixture, waitPidsGone } from '../testFixtures'
import { readAgentPermissionMode } from '../settings/agentPermissionMode'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { agentTerminalBusy } from '../agentTerminals/busy'
import { isAgentTerminalId, TERMINAL_PRESETS } from '../agentTerminals/ids'
import { isAcpSessionId } from '../acpSessions/ids'
import type { SessionState } from '../hooks/sessionState'
import { createHostAgents } from '../../host/agents'
import { createTokenTable, sessionOfPresentedToken } from '../../host/gateway/tokens'
import { asteraMcpServer } from '../acp/mcpServer'
import { openAcpConnection, type AcpConnection } from '../acp/connection'
import { JSONRPC_LINE_MAX_CHARS } from '../acp/jsonRpc'
import { TOOLS } from '../../cli/mcp/tools'
import { startAgentCoordinator } from '../../host/agentCoordinator'
import { catalogIdOf } from '../agents/catalog'
import type { CollaborationMatrix } from '../agents/matrix'
import { ACP_CLASS, EVIDENCE } from '../agents/evidence'
import type { EligibleAgent } from '../agents/eligible'
import type { CollaborationResult } from './collabResult'
import type { Message } from './types'
import type { RevisionSection } from './revise'
import type { Account } from '../types'
import type { RunConfig } from '../run/types'
import type { LaunchGate } from '../agents/launchGate'

/** The launch gate these tests start through: each registration confirmed, nothing to add to its environment. */
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }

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
/** A registered Antigravity agent: a terminal preset, so Astera opens it as an agent terminal session (`agt_`) and it may
 *  coordinate. Only the agent coordinator's rig registers it, so the matrix runs over the ACP fakes alone. */
const AGY: ExternalReviewer = { id: 'ext_d0000004', name: 'Fake Antigravity', command: 'agy', args: [], preset: 'antigravity' }
/** The worker account of the agent coordinator's Job: the one account its Claude or Codex work starts on. Only that rig
 *  holds it, beside the two accounts above. */
const WORKER: Account = { id: 'acc_c', label: 'Claude worker', configDir: 'claude-worker-config', color: '#888', createdAt: '2026-12-10T00:00:00.000Z', provider: 'claude' }
/** What a chat coordinator's rig is given: how its chat opens (`open`, with the brief the Host hands it; the brief is sent by
 *  the `afterAttach` it answers, which the command layer calls once the Run's slot holds the chat) and what the loop
 *  reads of it, as the Host's chat news port does (host/chatNewsPort.ts). */
interface ChatRig {
  open(brief: string): Promise<{ sessionId: string; afterAttach: () => Promise<void> }>
  send(sessionId: string, text: string): Promise<'sent'>
  busy(): boolean
  alive(): boolean
}
/** What an agent terminal session shows, as its manager's turn reads it (agentTerminals.turnOf). */
type AgentTurn = { alive: boolean; state: SessionState; prompt: 'permission' | 'question' | null }
/** How long after its kill an agent terminal's exit comes: a stand-in for the pty's end and the Host's EXIT_DEFER_MS. */
const AGENT_EXIT_MS = 20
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

type Caller = { sessionId: string; role?: 'cli' | 'mcp'; byToken?: true }
const PERSON: Caller = { sessionId: '', role: 'cli' }

/** A Run coordinated by a session of `coordinatorAccount`'s agent, as Astera hands one over (a worktree of its own, the
 *  session in its slot), in a convergence Job (repairs on) that runs one Task at a time. `permission: 'manual'` writes the
 *  app setting that turns the bypass off; with none the Host's default is read from a profile with no settings file.
 *
 *  With `coordinatorAgent` (release step 2) the Run is not made here: `begin` makes it through the commands, as New Run
 *  does, and the Host's start of that registered Antigravity agent opens a fake agent terminal session, whose `agt_` id
 *  takes the slot. The rig then holds that agent and `workerAccount` besides, and the Host's agent terminal ports.
 *
 *  With `chat` the Job is made with `coordinatorKind: 'chat'`, and the Host's start of that agent is `chat.open`, which opens
 *  an `acp_` chat: the loop sends the Run's news to it as turns (`chat.send`), and reads it alive and busy by `chat`. */
function rig(o: { permission?: 'manual' } & ({ coordinatorAccount: string } | { coordinatorAgent: string; workerAccount?: string; chat?: ChatRig })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-collab-'))
  dirs.push(dir)
  const project = path.join(dir, 'project')
  const worktree = path.join(dir, 'run-worktree')
  const specsDir = path.join(dir, 'specs')
  for (const d of [project, worktree, specsDir]) fs.mkdirSync(d)
  const settingsPath = path.join(dir, 'app-settings.json')
  if (o.permission === 'manual') fs.writeFileSync(settingsPath, JSON.stringify({ agentPermissionMode: 'manual' }))
  const now = (): string => new Date().toISOString()
  /** What run-create is given for an agent coordinator; null for an account's Run. */
  const chat = 'chat' in o ? o.chat : undefined
  const agentArgs =
    'coordinatorAgent' in o
      ? { coordinatorAgent: o.coordinatorAgent, ...(o.workerAccount !== undefined ? { workerAccount: o.workerAccount } : {}), ...(chat ? { coordinatorKind: 'chat' } : {}) }
      : null
  const accounts: Account[] = agentArgs ? [...ACCOUNTS, WORKER] : ACCOUNTS
  const registrations: ExternalReviewer[] = agentArgs ? [...REGISTRATIONS, AGY] : REGISTRATIONS

  // An account coordinator's Run is made here, the session in its slot; an agent coordinator's start names both later
  let runId = ''
  let coordinatorSession = ''
  let state: OrchState = emptyState()
  if ('coordinatorAccount' in o) {
    coordinatorSession = `coord-${o.coordinatorAccount}`
    const job = createJob(
      emptyState(),
      { objective: 'write work.txt', cwd: project, coordinatorAccountId: o.coordinatorAccount, concurrency: 1, convergence: {} },
      now()
    )
    if (!job.ok) throw new Error(job.error)
    const run = startJobRun(job.state, job.value.id, now())
    if (!run.ok) throw new Error(run.error)
    runId = run.value.id
    state = {
      ...run.state,
      runs: run.state.runs.map((r) => (r.id === runId ? { ...r, coordinatorSessionId: coordinatorSession, worktree } : r))
    }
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
  /** How many of the next attempts write the wrong word (`failNextWork`): each reports success, and its check fails. */
  let failWork = 0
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
        const word = failWork > 0 ? 'not yet' : 'worked'
        if (failWork > 0) failWork--
        fs.writeFileSync(path.join(cwd, 'work.txt'), word)
        const said = a.revision ? ` Revision ${a.revision.revision}: ${a.revision.instruction}` : ''
        r = await send(sessionId, { ...ids, subject: 'Wrote work.txt', body: `It holds the word ${word}.${said}` })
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
    launch: { check: async () => ({ ok: true as const, env: {}, secretNames: [] }) },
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
    accounts: () => accounts,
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

  // The Host's agent terminal sessions (host/agentTerminals.ts), as an agent coordinator's start, stop and turn reach them.
  // A session opens for a terminal-preset registration and reads `unknown` until a test says what it shows. A stop records
  // its id and kills it; its exit comes a moment later, as a pty's end does, and the Host handles it (host/orch.ts
  // sessionExited): the Host owns an agent terminal's exit whether or not an app holds its tab (exitOwner.ts), and the
  // release empties the coordinator slot the session held (coordinatorReleaseOf)
  const agentSessions = new Map<string, { row: HostSession; turn: AgentTurn; heldByApp: boolean }>()
  const terminalCreates: Array<{ o: AgentTerminalCreate; c: { callerBoxed: boolean } }> = []
  const terminalStops: string[] = []
  /** What the dispatch loop typed into a session (its nudges), in order. */
  const typed: Array<{ sessionId: string; text: string }> = []
  let agentSessionCount = 0
  const turnOf = (id: string): AgentTurn | null => agentSessions.get(id)?.turn ?? null
  /** The Host's spawner on a session's busy state: it holds no agent terminal, so for an `agt_` id it cannot say (null),
   *  and its fake workers have always reported by the time a test asks. */
  const spawnerBusy = (id: string): boolean | null => (isAgentTerminalId(id) ? null : false)
  const agentExited = async (sessionId: string, exitCode: number): Promise<void> => {
    if (!hostOwnsExit({ kind: 'agent', heldByApp: agentSessions.get(sessionId)?.heldByApp === true })) return
    await handleExit(deps, { sessionId, exitCode })
    const released = coordinatorReleaseOf(state, sessionId, exitCode)
    if (released) await setState(released.state)
  }
  const terminals: Pick<AgentTerminalsPort, 'create' | 'list' | 'stop'> = {
    create: async (c, how) => {
      terminalCreates.push({ o: c, c: how })
      const reg = registrations.find((r) => r.id === c.agentId)
      if (reg === undefined || reg.preset === undefined || !TERMINAL_PRESETS.has(reg.preset))
        throw Object.assign(new Error(`${c.agentId} is no registered agent that opens in a terminal`), { code: 'NOT_FOUND' })
      const id = `agt_${(++agentSessionCount).toString(16).padStart(12, '0')}`
      const row: HostSession = {
        id,
        kind: 'terminal',
        title: c.title ?? null,
        accountId: null,
        cwd: c.cwd,
        alive: true,
        state: 'unknown',
        agent: { id: catalogIdOf(reg), instanceId: reg.id, name: reg.name, adapter: 'pty' }
      }
      agentSessions.set(id, { row, turn: { alive: true, state: 'unknown', prompt: null }, heldByApp: false })
      return row
    },
    list: () => [...agentSessions.values()].map((s) => ({ ...s.row, alive: s.turn.alive, state: s.turn.state })),
    stop: async (id) => {
      const s = agentSessions.get(id)
      if (s === undefined) throw Object.assign(new Error(`no agent terminal ${id}`), { code: 'NOT_FOUND' })
      terminalStops.push(id)
      if (!s.turn.alive) return { via: 'already-closed' as const }
      s.turn = { alive: false, state: 'unknown', prompt: null }
      setTimeout(() => void agentExited(id, 0).catch((e) => errors.push(e)), AGENT_EXIT_MS)
      return { via: 'killed' as const }
    }
  }
  // The Host's orchDeps for a Run's coordinator (host/orchDeps.ts): an agent's start is the Host's own (startAgentCoordinator:
  // the brief written to the specs folder, the agent terminal opened with the one launch line that points at it), and an
  // `agt_` id is stopped through the agent terminals. The Run and session a start names are this rig's from then on
  const coordinatorStarts: Array<CoordinatorStart & { sessionId: string }> = []
  const startCoordinator = async (s: CoordinatorStart): Promise<{ sessionId: string; afterAttach?: () => Promise<void> }> => {
    if (s.agentId === undefined) throw new Error('this rig starts an agent coordinator only')
    if (s.kind === 'chat') {
      if (chat === undefined) throw new Error('this rig opens no chat')
      const opened = await chat.open(s.brief)
      coordinatorStarts.push({ ...s, sessionId: opened.sessionId })
      runId = s.runId
      coordinatorSession = opened.sessionId
      return opened
    }
    const started = await startAgentCoordinator({ specsDir, terminals }, { runId: s.runId, cwd: s.cwd, agentId: s.agentId, brief: s.brief })
    coordinatorStarts.push({ ...s, sessionId: started.sessionId })
    runId = s.runId
    coordinatorSession = started.sessionId
    return started
  }
  const stopCoordinator = async (sessionId: string): Promise<void> => {
    if (!isAgentTerminalId(sessionId) && !(chat && isAcpSessionId(sessionId))) throw new Error(`this rig holds no coordinator ${sessionId}`)
    if (isAcpSessionId(sessionId)) return
    await terminals.stop(sessionId).catch((e) => void errors.push(e))
  }
  /** The live sessions the Host's registry holds (registry.aliveSessionIds: agent sessions and agent terminals). The fake
   *  workers have no pty, and report before a test looks. */
  const aliveSessionIds = (): Set<string> => new Set([...agentSessions].filter(([, s]) => s.turn.alive).map(([id]) => id))
  /** How far ahead of the wall clock the dispatch loop reads the time (`ahead`): a nudge's and a grace's waits, passed. */
  let clockAhead = 0

  const deps = {
    getState,
    setState,
    now,
    lang: () => 'en' as const,
    listAccounts: async () => accounts,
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
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: async () => registrations,
      platform: process.platform,
      env: () => ({}),
      spawn: () => {
        throw new Error('the agents list starts nothing')
      },
      clientVersion: '0.0.0-contract',
      launch: OPEN_GATE,
      trusted: async (all) => new Set(all.map((r) => r.id))
    }),
    // An agent coordinator's Host: its agent terminals, its coordinator start and stop, and the Run worktree it makes
    ...(agentArgs ? { agentTerminals: terminals, startCoordinator, stopCoordinator, makeRunWorktree: async () => worktree } : {}),
    // A chat coordinator works through the Astera tools, which need MCP access "Read and control"
    // and the Host's start of the chat (host/chatCoordinator.ts), which this rig stands in for through `chat.open`: the Host
    // holds no chat of this rig (acpSessions.has), so no command reaches an `acp_` session of the Host's own
    ...(chat ? { mcpAccess: async () => 'control' as const, canStartChatCoordinator: true, acpSessions: { has: () => false } } : {})
  } as unknown as OrchServerDeps
  const ctx: DispatchLoopContext = {
    handle: (cmd, args) => handleCommand(deps, { sessionId: HOST_CALLER }, cmd, args),
    getState,
    accounts: () => accounts,
    loginStatus: async () => true,
    lang: () => 'en',
    forkRunWorktree: async () => worktree,
    integrate: async () => ({ kind: 'clean' }) as never,
    reap: async () => true,
    isRegisteredWorktree: () => false,
    // An agent coordinator's rig reads its agent terminals as the Host's loop does (host/driving.ts): alive by its pty, and
    // busy by the spawner, which answers null for an agt_ session it does not hold, then by agentTerminalBusy over its turn
    sessionAlive: agentArgs ? (id) => (chat && isAcpSessionId(id) ? chat.alive() : turnOf(id)?.alive === true) : () => false,
    sessionBusy: agentArgs ? (id) => (chat && isAcpSessionId(id) ? chat.busy() : (spawnerBusy(id) ?? agentTerminalBusy(turnOf(id)))) : () => false,
    typeInto: agentArgs ? (id, text) => void typed.push({ sessionId: id, text }) : () => {},
    mayStart: () => true,
    log,
    nowMs: () => Date.now() + clockAhead,
    // A chat coordinator's news goes to its chat as a turn; the rig's `carried` knows of none sent before
    ...(chat ? { chat: { isChat: (id: string) => isAcpSessionId(id), send: (id: string, text: string) => chat.send(id, text), carried: async () => false } } : {})
  }
  loop = createDispatchLoop(ctx)

  const as = (caller: Caller, cmd: string, args: Record<string, unknown> = {}) => handleCommand(deps, caller, cmd, args)
  /** The session in the Run's slot, as a caller: an agent coordinator's is the `agt_` session its last start opened. */
  const coordinator = (): Caller => ({ sessionId: coordinatorSession, role: 'cli' })
  /** Everything the coordinator session has been told so far, read as it reads it: `check --run`, each batch acknowledged. */
  const told: Message[] = []
  const check = async (): Promise<Message[]> => {
    let r = await as(coordinator(), 'check', { run: runId })
    for (;;) {
      if (r.status !== 200) throw new Error(`check answered ${r.status}: ${JSON.stringify(r.body)}`)
      const batch = r.body as { deliveryId?: string; count: number; messages: Message[] }
      if (batch.count === 0) return told
      told.push(...batch.messages)
      r = await as(coordinator(), 'check', { run: runId, ack: batch.deliveryId })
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
    const r = await as(coordinator(), 'tasks-result', { task: id, ...(revision !== undefined ? { revision } : {}) })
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

  type Reply = { status: number; body: unknown }
  /** An agent coordinator's Run as the app makes it: New Run sends run-create with `coordinatorAgent`, its `workerAccount`
   *  and `auto`, as a convergence Job that runs one Task at a time, and '실행' (run-start) hands the Run to that agent. */
  const begin = async (): Promise<{ made: Reply; started: Reply | null }> => {
    if (agentArgs === null) throw new Error("begin is the agent coordinator's rig's")
    const made = await as(PERSON, 'run-create', { objective: 'write work.txt', cwd: project, ...agentArgs, concurrency: 1, convergence: true, auto: true })
    if (made.status !== 200) return { made, started: null }
    return { made, started: await as(PERSON, 'run-start', { run: (made.body as { id: string }).id }) }
  }
  /** The Host's store load (host/orch.ts), judged by the sessions its registry holds alive. `restart`: the Host restarted
   *  first, and every agent terminal's pty ended with it, with no exit heard. */
  const load = async (how: { restart: boolean }) => {
    if (how.restart) for (const s of agentSessions.values()) s.turn = { alive: false, state: 'unknown', prompt: null }
    const file = path.join(dir, 'orchestration.json')
    await new OrchestrationStore(file).save(state)
    const store = new OrchestrationStore(file)
    const loaded = await store.load({ aliveSessionIds: aliveSessionIds() })
    state = store.get()
    return loaded
  }
  return {
    get runId(): string {
      return runId
    },
    get coordinator(): Caller {
      return coordinator()
    },
    worktree, project, deps, errors, workerStarts, checksRun,
    as, task, settled, result, check, prompts, transcriptOf, snapshotTask,
    state: () => state,
    /** The next attempt writes the wrong word, so its check fails. */
    failNextWork: (): void => void failWork++,
    /** The dispatch loop's clock, `ms` ahead of the wall clock from now on. */
    ahead: (ms: number): void => void (clockAhead = ms),
    /** The dispatch loop's timer tick: the coordinator housekeeping, then the nudges. */
    nudge: () => loop.nudge(),
    /** An agent coordinator's Run and the Host's agent terminals under it. */
    agent: {
      begin,
      load,
      starts: coordinatorStarts,
      creates: terminalCreates,
      stops: terminalStops,
      typed,
      turn: (id: string, t: AgentTurn): void => {
        const s = agentSessions.get(id)
        if (s === undefined) throw new Error(`no agent terminal ${id}`)
        s.turn = t
      },
      /** An app holds the session's terminal tab (a person is watching it). */
      holdTab: (id: string): void => {
        const s = agentSessions.get(id)
        if (s === undefined) throw new Error(`no agent terminal ${id}`)
        s.heldByApp = true
      },
      alive: (id: string): boolean => turnOf(id)?.alive === true
    }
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
  STANDINS.has(agentId) ? /^NOT_REGISTERED: / : role === 'coordinator' && isAcp(agentId) ? /no terminal session: this agent coordinates from a chat session/ : undefined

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

// Release step 2 (spec §4.2): a Run whose Job names a registered Antigravity agent as its coordinator, and a worker account.
// New Run makes it, '실행' hands it over, and the Host opens the agent as an agent terminal session whose `agt_` id takes the
// slot. That session then drives the Run through the same commands an account coordinator uses, its Claude and Codex work
// on the worker account alone; the loop nudges it only while its turn reads free, stops it once its Run has finished, and a
// Host restart it did not survive empties its slot. Nothing here is recorded as evidence: the catalog keeps the agent's
// coordinator role `unverified`, and the directions above are the matrix's, coordinated by accounts.
describe('a coordinator Astera started as an agent terminal session', () => {
  const REFUSED = `this Run's coordinator may start Claude or Codex work only on its worker account ${WORKER.id}; hand other work to a registered agent with tasks delegate`
  const SPEC = 'Write work.txt in your folder holding the word worked.'
  const FREE: AgentTurn = { alive: true, state: 'waiting', prompt: null }
  const agentRig = () => rig({ coordinatorAgent: AGY.id, workerAccount: WORKER.id })
  const runOf = (g: Rig) => g.state().runs.find((r) => r.id === g.runId)!
  /** New Run and '실행' as the app sends them: the agent coordinator is started, and its Run and session are the rig's. */
  const begin = async (g: Rig): Promise<void> => {
    const { made, started } = await g.agent.begin()
    expect(made.status, JSON.stringify(made.body)).toBe(200)
    expect(started?.status, JSON.stringify(started?.body)).toBe(200)
  }
  /** The coordinator's Task, made with no account, and its first attempt, started on the worker account and run to its end. */
  const firstAttempt = async (g: Rig): Promise<string> => {
    const made = await g.as(g.coordinator, 'task-create', { run: g.runId, spec: SPEC, validate: CHECK.id })
    expect(made.status, JSON.stringify(made.body)).toBe(200)
    expect(made.body, 'task-create with no account gets the worker account').toMatchObject({ accountIds: [WORKER.id] })
    const taskId = (made.body as { id: string }).id
    const started = await g.as(g.coordinator, 'worker-start', { task: taskId, agent: 'claude', account: WORKER.id })
    expect(started.status, JSON.stringify(started.body)).toBe(200)
    await g.settled(taskId, 'the first attempt')
    return taskId
  }

  it('drives delegate → result → nudge → revise → review to done', async () => {
    const g = agentRig()
    await begin(g)
    // run-create made a Job with the agent and its worker account, and '실행' started the agent through the agent terminals:
    // one session of that registration, in the project, as a Run's coordinator, outside any sandbox
    expect(g.state().jobs[0]).toMatchObject({ coordinatorAgentId: AGY.id, workerAccountId: WORKER.id })
    expect(g.state().jobs[0].coordinatorAccountId).toBeUndefined()
    expect(g.agent.starts).toHaveLength(1)
    const start = g.agent.starts[0]
    expect(start).toMatchObject({ runId: g.runId, cwd: g.project, agentId: AGY.id })
    expect(start).not.toHaveProperty('accountId')
    expect(start).not.toHaveProperty('sandbox')
    expect(start.brief).toContain(`\`--account ${WORKER.id}\`, the only Claude or Codex account you may use`)
    expect(g.agent.creates).toHaveLength(1)
    const [{ o: opened, c: how }] = g.agent.creates
    expect(opened).toMatchObject({ agentId: AGY.id, cwd: g.project, startedBy: 'agent', coordinator: true })
    expect(how).toEqual({ callerBoxed: false })
    // Its first prompt is one line, on its command line, pointing at the brief Astera wrote
    expect(opened.initialPrompt).not.toMatch(/[\r\n]/)
    const launch = /^Read (.+?) and follow the instructions in it/.exec(opened.initialPrompt ?? '')
    expect(launch, opened.initialPrompt).not.toBeNull()
    expect(fs.readFileSync(launch![1], 'utf8')).toBe(start.brief)
    const agt = g.coordinator.sessionId
    expect(isAgentTerminalId(agt), agt).toBe(true)
    expect(runOf(g)).toMatchObject({ coordinatorSessionId: agt, worktree: g.worktree })

    // As that agt_ session: task-create with no account gets the worker account, worker-start starts it there, and tasks
    // result reads the Host's evidence apart from the worker's words
    const taskId = await firstAttempt(g)
    expect(g.workerStarts.map((s) => [s.taskId, s.accountId, s.review])).toEqual([[taskId, WORKER.id, false]])
    const first = await g.result(taskId)
    expect(first).toMatchObject({ taskId, revision: 1, status: 'succeeded', taskStatus: 'completed', agentId: 'claude' })
    expect(first.instance).toMatchObject({ kind: 'account', accountIds: [WORKER.id] })
    expect(first.report).toMatchObject({ untrusted: true, text: expect.stringContaining('It holds the word worked.') })
    expect(first.observed.checks).toEqual([{ evidenceId: `${taskId}:${CHECK.id}`, configId: CHECK.id, exitCode: 0, status: 'passed' }])

    // The worker's report waits unread. Past COORDINATOR_NUDGE_MS the loop nudges the agt_ session, and types only while
    // agentTerminalBusy reads it free: alive, waiting, no prompt. Working, a permission or a question prompt, and a state
    // nobody has read are all busy, and each leaves the nudge for the next tick
    g.ahead(COORDINATOR_NUDGE_MS + 1_000)
    const busy: AgentTurn[] = [
      { alive: true, state: 'working', prompt: null },
      { alive: true, state: 'waiting', prompt: 'permission' },
      { alive: true, state: 'waiting', prompt: 'question' },
      { alive: true, state: 'unknown', prompt: null }
    ]
    for (const t of busy) {
      g.agent.turn(agt, t)
      await g.nudge()
      expect(g.agent.typed, JSON.stringify(t)).toEqual([])
    }
    g.agent.turn(agt, FREE)
    await g.nudge()
    expect(g.agent.typed.map((x) => x.sessionId)).toEqual([agt, agt])
    expect(g.agent.typed[0].text).toMatch(/^Your Run has \d+ unread message\(s\)\. Run `astera check --json`/)
    expect(g.agent.typed[1].text).toBe('\r')
    // The coordinator reads its inbox, the report among it, and with the batch acknowledged nothing is nudged again
    expect((await g.check()).filter((m) => m.taskId === taskId && m.subject === 'Wrote work.txt')).toHaveLength(1)
    await g.nudge()
    expect(g.agent.typed).toHaveLength(2)

    // tasks revise: the next revision is the coordinator's to start, on the worker account, and is checked afresh. The file
    // revision 1 wrote is taken away, and the revision's attempt writes the wrong word: its check fails, and the
    // convergence Run's repair, on the same account, fixes it
    fs.rmSync(path.join(g.worktree, 'work.txt'))
    const revised = await g.as(g.coordinator, 'tasks-revise', { task: taskId, instruction: INSTRUCTION, key: 'agent-rev-1' })
    expect(revised.status, JSON.stringify(revised.body)).toBe(200)
    expect(revised.body).toMatchObject({ revision: 2 })
    expect(revised.body).not.toHaveProperty('placedBy')
    expect(g.task(taskId).status).toBe('ready')
    const checksBefore = g.checksRun.length
    g.failNextWork()
    const again = await g.as(g.coordinator, 'worker-start', { task: taskId, agent: 'claude', account: WORKER.id })
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    await g.settled(taskId, 'the revision and its repair')
    expect(g.checksRun.slice(checksBefore), 'the revision failed its check, and its repair passed').toEqual([`${CHECK.id}=1`, `${CHECK.id}=0`])
    expect(repairCountOf(g.state(), taskId)).toBe(1)
    const revision = g.workerStarts.filter((s) => s.taskId === taskId && !s.review).slice(1)
    expect(revision.map((s) => s.accountId), 'the revision and its repair, on the worker account').toEqual([WORKER.id, WORKER.id])
    expect(revision[0].revision).toMatchObject({ revision: 2, instruction: INSTRUCTION })
    const second = await g.result(taskId)
    expect(second).toMatchObject({ revision: 2, status: 'succeeded', taskStatus: 'completed', agentId: 'claude' })
    expect(second.observed.checks).toEqual([{ evidenceId: `${taskId}:${CHECK.id}`, configId: CHECK.id, exitCode: 0, status: 'passed' }])

    // tasks review by a registered fake ACP agent: an agent coordinator names any agent but its worker account by its ext_ id
    const reviewer = FAKES.find((f) => f.behaviour === 'approve')!.id
    const asked = await g.as(g.coordinator, 'tasks-review', { task: taskId, reviewer })
    expect(asked.status, JSON.stringify(asked.body)).toBe(200)
    expect(asked.body).toMatchObject({ review: { reviewer, independence: { label: 'cross-agent', sameAgent: false } } })
    await g.settled(taskId, 'the review')
    const last = await g.result(taskId)
    expect(last).toMatchObject({ revision: 2, status: 'succeeded', taskStatus: 'completed', agentId: 'claude' })
    expect(last.observed.review).toMatchObject({ verdict: 'approved', blocking: 0, revision: 2, sameAgent: false, independence: 'cross-agent' })
    expect(g.state().dispatches.filter((d) => d.taskId === taskId && d.review).at(-1)?.externalReviewer?.id).toBe(reviewer)
    expect(g.task(taskId).status).toBe('completed')

    // tasks delegate, with the same fake ACP agent as its reviewer: Astera places the work on the worker account, runs its
    // check, and has the review done once it passes, and the coordinator is told through its inbox
    const delegated = await g.as(g.coordinator, 'tasks-delegate', {
      run: g.runId,
      objective: SPEC,
      acceptance: ['work.txt holds the word worked'],
      agent: WORKER.id,
      validate: CHECK.id,
      review: true,
      reviewer,
      key: 'agent-delegate-1'
    })
    expect(delegated.status, JSON.stringify(delegated.body)).toBe(201)
    const handed = (delegated.body as { task: { id: string } }).task.id
    await g.settled(handed, 'the delegated attempt and its review')
    expect(g.workerStarts.filter((s) => s.taskId === handed).map((s) => [s.accountId, s.review])).toEqual([[WORKER.id, false]])
    const told = (await g.check()).filter((m) => m.taskId === handed && m.subject === `task ${handed} revision 1: succeeded`)
    expect(told, 'the coordinator told of the delegated Task').toHaveLength(1)
    const reviewed = await g.result(handed)
    expect(reviewed).toMatchObject({ taskId: handed, revision: 1, status: 'succeeded', taskStatus: 'completed', agentId: 'claude' })
    expect(reviewed.instance).toMatchObject({ kind: 'account', accountIds: [WORKER.id] })
    expect(reviewed.observed.review).toMatchObject({ verdict: 'approved', blocking: 0, revision: 1, sameAgent: false, independence: 'cross-agent' })
    expect(g.state().dispatches.filter((d) => d.taskId === handed && d.review).at(-1)?.externalReviewer?.id).toBe(reviewer)

    // Both Tasks end done, and so does their Run; the agt_ session still holds the slot (its stop is the next test's)
    expect([g.task(taskId).status, g.task(handed).status]).toEqual(['completed', 'completed'])
    expect(outcomeOf(g.state(), g.runId)).not.toBe('running')
    expect(runOf(g).coordinatorSessionId).toBe(agt)
    expect(g.errors).toEqual([])
  })

  it("its finished Run's coordinator is stopped through the agent terminals and the slot empties", async () => {
    const g = agentRig()
    await begin(g)
    const agt = g.coordinator.sessionId
    await firstAttempt(g)
    expect(outcomeOf(g.state(), g.runId)).not.toBe('running')
    // Past the finished Run's grace, a session whose turn reads busy is left: a person may be asking it a follow-up
    g.agent.turn(agt, { alive: true, state: 'working', prompt: null })
    g.ahead(FINISHED_RUN_GRACE_MS + 1_000)
    await g.nudge()
    expect(g.agent.stops).toEqual([])
    expect(runOf(g).coordinatorSessionId).toBe(agt)
    // Once it reads free, the loop's run-coordinator-stop stops it through the agent terminals. An app holds its tab, and
    // still the Host handles its exit, which empties the slot and drops the stop's pending mark
    g.agent.turn(agt, FREE)
    g.agent.holdTab(agt)
    await g.nudge()
    expect(g.agent.stops).toEqual([agt])
    await until(() => runOf(g).coordinatorSessionId === undefined, () => `the slot of ${agt} to empty: ${JSON.stringify(runOf(g))}`)
    expect(runOf(g).coordinatorStopPending).toBeUndefined()
    expect(g.agent.alive(agt)).toBe(false)
    // Nothing is stopped again, and nothing is typed into the ended session
    await g.nudge()
    expect(g.agent.stops).toEqual([agt])
    expect(g.agent.typed).toEqual([])
    expect(g.errors).toEqual([])
  })

  it('a Host restart sweeps the slot of a coordinator that did not survive', async () => {
    const g = agentRig()
    await begin(g)
    const agt = g.coordinator.sessionId
    const made = await g.as(g.coordinator, 'task-create', { run: g.runId, spec: SPEC, validate: CHECK.id })
    expect(made.status, JSON.stringify(made.body)).toBe(200)
    // A store load while the agt_ session lives keeps its slot: the registry counts an agent terminal among the live sessions
    expect((await g.agent.load({ restart: false })).coordinatorsLost).toBe(0)
    expect(runOf(g).coordinatorSessionId).toBe(agt)
    // The Host restarts. The agent terminal's pty ended with it and no exit was heard, so the load empties the slot
    expect((await g.agent.load({ restart: true })).coordinatorsLost).toBe(1)
    expect(runOf(g).coordinatorSessionId).toBeUndefined()
    expect(g.agent.stops).toEqual([])
    // The Run still runs, so the ▶ on its row starts the agent again, through the agent terminals, on the same Run
    const runId = g.runId
    const again = await g.as(PERSON, 'run-start', { run: runId })
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect(g.agent.starts).toHaveLength(2)
    expect(g.agent.starts[1]).toMatchObject({ runId, agentId: AGY.id })
    const next = g.coordinator.sessionId
    expect(isAgentTerminalId(next) && next !== agt, next).toBe(true)
    expect(runOf(g).coordinatorSessionId).toBe(next)
    expect(g.errors).toEqual([])
  })

  it('its task-create on another account is refused', async () => {
    const g = agentRig()
    await begin(g)
    const other = ACCOUNTS[0].id
    const said = (r: { status: number; body: unknown }) => [r.status, (r.body as { error?: string }).error]
    // Another account, alone or as one entry of a list
    for (const account of [other, `${WORKER.id},${other}`])
      expect(said(await g.as(g.coordinator, 'task-create', { run: g.runId, spec: SPEC, account })), account).toEqual([409, REFUSED])
    expect(g.state().tasks).toEqual([])
    // Nor does a Task on the worker account start on another, or tasks delegate hand work to one
    const made = await g.as(g.coordinator, 'task-create', { run: g.runId, spec: SPEC, account: WORKER.id })
    expect(made.status, JSON.stringify(made.body)).toBe(200)
    const taskId = (made.body as { id: string }).id
    expect(said(await g.as(g.coordinator, 'worker-start', { task: taskId, agent: 'claude', account: other }))).toEqual([409, REFUSED])
    expect(g.state().dispatches).toEqual([])
    expect(said(await g.as(g.coordinator, 'tasks-delegate', { run: g.runId, objective: SPEC, agent: other, key: 'agent-other' }))).toEqual([409, REFUSED])
    expect(g.state().tasks.map((t) => t.id)).toEqual([taskId])
    // The person, from their own shell, is not this Run's coordinator, and is not asked
    const person = await g.as(PERSON, 'task-create', { run: g.runId, spec: SPEC, account: other })
    expect(person.status, JSON.stringify(person.body)).toBe(200)
    expect(person.body).toMatchObject({ accountIds: [other] })
    expect(g.errors).toEqual([])
  })
})

// A coordinator that is an ACP chat (release step: ACP chat coordinator, Task 11). The fake ACP agent (fakeToolAgent.mjs) is
// handed the real stdio MCP server entry (asteraMcpServer: cmd.exe /d /s /c call <shuttle> mcp serve on Windows), which
// launches a stand-in for the shuttle: mcpBridge.mjs, which speaks MCP and passes each tools/call over TCP to a token server
// in this test. That server resolves the token through the real createTokenTable, builds the command as the MCP tool does
// (TOOLS), and sends it through the real command layer as the Host does: role `mcp`, `byToken`. The real stdio server
// (`astera mcp serve`) and the Host's pipe are the parts this stands in for; the built CLI is not needed.
describe('a coordinator Astera started as a chat session, through the Astera tools', () => {
  const FAKE_TOOL_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../acp/__fixtures__/fakeToolAgent.mjs')
  const BRIDGE_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../acp/__fixtures__/mcpBridge.mjs')
  // An `acp_` id is `acp_` and twelve hex digits (isAcpSessionId): the loop reads only such an id as a chat
  const SESSION = 'acp_c0ffee000001'
  const OTHER_SESSION = 'acp_c0ffee000002'
  const SPEC = 'Write work.txt in your folder holding the word worked.'
  const APPROVE = FAKES.find((f) => f.behaviour === 'approve')!.id
  type Step = { tool: string; arguments: Record<string, unknown> }
  type Answer = { name: string; isError?: true; text: string }

  /** One chat coordinator's rig: the token server, the stand-in shuttle, the fake agent and the loop's view of its turns. */
  async function chatRig(script: (runId: string) => Step[][]) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-chat-'))
    dirs.push(tmp)
    const logFile = path.join(tmp, 'prompts.log')
    const table = createTokenTable((owner) => owner)
    const answers: Answer[] = []
    // eslint-disable-next-line prefer-const
    let g: Rig
    const answer = async (call: { token: string; name: string; arguments?: Record<string, unknown> }): Promise<Omit<Answer, 'name'>> => {
      const owner = sessionOfPresentedToken(table.sessionOf, call.token)
      if (owner === null) return { isError: true, text: 'workload token not recognised' }
      const def = TOOLS.find((t) => t.name === call.name)
      if (def === undefined) return { isError: true, text: `no tool ${call.name}` }
      // `projectPath` is what cli/mcp/server.ts fills in from projects-get for start_run
      const input = { ...call.arguments, ...(call.name === 'start_run' ? { projectPath: g.project } : {}) }
      const r = await g.as({ sessionId: owner, role: 'mcp', byToken: true }, def.cmd, def.args(input))
      return { ...(r.status >= 400 ? { isError: true as const } : {}), text: JSON.stringify(r.body) }
    }
    const server = net.createServer((socket) => {
      readline.createInterface({ input: socket }).on('line', (line) => {
        void (async () => {
          const call = JSON.parse(line) as { token: string; name: string; arguments?: Record<string, unknown> }
          const a = await answer(call)
          answers.push({ name: call.name, ...a })
          socket.end(JSON.stringify(a) + '\n')
        })().catch((e) => socket.destroy(e instanceof Error ? e : new Error(String(e))))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    disposers.push(() => void server.close())
    const port = (server.address() as net.AddressInfo).port
    // The stand-in shuttle: the file the entry names, which runs the bridge in place of `astera mcp serve`
    const shuttle = path.join(tmp, process.platform === 'win32' ? 'astera-shuttle.cmd' : 'astera-shuttle')
    if (process.platform === 'win32') fs.writeFileSync(shuttle, `@echo off\r\n"${process.execPath}" "${BRIDGE_JS}" ${port} %*\r\n`)
    else {
      fs.writeFileSync(shuttle, `#!/bin/sh\nexec "${process.execPath}" "${BRIDGE_JS}" ${port} "$@"\n`)
      fs.chmodSync(shuttle, 0o755)
    }
    /** A line as the bridge sends it, over TCP, with the token it is given. */
    const callWith = (token: string, name: string, args: Record<string, unknown>): Promise<Omit<Answer, 'name'>> =>
      new Promise((resolve, reject) => {
        const socket = net.connect({ host: '127.0.0.1', port }, () => socket.write(JSON.stringify({ session: SESSION, token, name, arguments: args }) + '\n'))
        readline.createInterface({ input: socket }).on('line', (line) => {
          socket.end()
          resolve(JSON.parse(line) as Omit<Answer, 'name'>)
        })
        socket.on('error', reject)
      })

    // What the loop reads of the chat: a turn in flight is busy, as the Host's chat port reads a running prompt
    let conn: AcpConnection | undefined
    let inFlight = 0
    const pending: Array<Promise<unknown>> = []
    const track = (p: Promise<unknown>): void => {
      inFlight++
      const done = (): void => void inFlight--
      p.then(done, done)
      pending.push(p)
    }
    const chat: ChatRig = {
      open: async (brief) => {
        const token = randomBytes(24).toString('base64url')
        table.register(token, { ownerId: SESSION, folder: tmp, grant: new Set() })
        const entry = asteraMcpServer({ platform: process.platform, shuttlePath: shuttle, comSpec: process.env.ComSpec, sessionId: SESSION, token, profileDir: os.tmpdir() })
        if (entry === null) throw new Error('the MCP server entry could not be made')
        const runId = /delegate_task runId=(\S+)/.exec(brief)?.[1]
        if (runId === undefined) throw new Error('the brief names no Run')
        const proc = nodeProcFactory(process.execPath, [FAKE_TOOL_JS], {
          cwd: g.project,
          env: { ...process.env, FAKE_TOOL_SCRIPT: JSON.stringify(script(runId)), FAKE_TOOL_LOG: logFile },
          maxLineChars: JSONRPC_LINE_MAX_CHARS
        })
        if (proc.pid > 0) pids.add(proc.pid)
        const opened = await openAcpConnection({
          proc,
          cwd: g.project,
          clientVersion: '0.0.0-contract',
          open: { kind: 'new' },
          log: () => {},
          onUpdate: () => {},
          onPermission: async () => ({ outcome: 'cancelled' }),
          mcpServers: [entry]
        })
        conn = opened
        disposers.push(() => opened.dispose())
        expect(opened.tools).toBe('handed')
        // The chat opens with no prompt. Its brief is the first turn, sent by `afterAttach` once the command layer has committed
        // the Run's slot to the chat, as the Host's start does (host/chatCoordinator.ts): the turn's own first calls are admitted
        return {
          sessionId: SESSION,
          afterAttach: async () => {
            expect(g.state().runs.some((r) => r.coordinatorSessionId === SESSION)).toBe(true)
            track(opened.prompt(brief))
          }
        }
      },
      send: (_id, text) => {
        track(conn!.prompt(text))
        return Promise.resolve('sent')
      },
      busy: () => inFlight > 0,
      alive: () => conn !== undefined && !conn.hasExited()
    }
    g = rig({ coordinatorAgent: AGY.id, workerAccount: WORKER.id, chat })
    const prompts = (): string[] => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string) : [])
    return {
      g,
      answers,
      prompts,
      /** Waits for every turn the chat has in flight to end. */
      turns: async (): Promise<void> => void (await Promise.all(pending.splice(0))),
      callWith,
      /** A token Astera made live for another chat. */
      tokenFor: (session: string): string => {
        const token = randomBytes(24).toString('base64url')
        table.register(token, { ownerId: session, folder: tmp, grant: new Set() })
        return token
      }
    }
  }

  const begin = async (g: Rig): Promise<void> => {
    const { made, started } = await g.agent.begin()
    expect(made.status, JSON.stringify(made.body)).toBe(200)
    expect(started?.status, JSON.stringify(started?.body)).toBe(200)
  }

  it('drives delegate → news → result → revise → news → review → news to done', async () => {
    const c = await chatRig((runId) => [
      [{ tool: 'delegate_task', arguments: { runId, objective: SPEC, agent: WORKER.id, validate: [CHECK.id] } }],
      [
        { tool: 'get_task_result', arguments: { taskId: '$task', revision: 1 } },
        { tool: 'request_revision', arguments: { taskId: '$task', instruction: INSTRUCTION, key: 'chat-rev-1' } }
      ],
      [{ tool: 'request_review', arguments: { taskId: '$task', reviewer: APPROVE } }],
      [{ tool: 'get_task_result', arguments: { taskId: '$task', revision: 2 } }]
    ])
    const { g } = c
    await begin(g)
    // The Host started the registered agent as a chat, with the chat brief: Astera tools, no shell command
    expect(g.agent.starts[0]).toMatchObject({ agentId: AGY.id, kind: 'chat' })
    expect(g.agent.starts[0].brief).toContain('delegate_task')
    expect(g.agent.starts[0].brief).not.toContain('`astera ')
    expect(g.agent.creates).toEqual([])

    // Each round: the chat's turn ends, the work it started is driven to rest, and the loop sends the news as the next turn
    let taskId = ''
    for (let round = 0; round < 4; round++) {
      await c.turns()
      taskId = g.state().tasks[0].id
      await g.settled(taskId, `round ${round + 1}`)
      if (round < 3) await g.nudge()
    }
    await c.turns()

    // Four turns, each once: the brief and three news turns, each led by Astera and ending its first line with its marker
    const turns = c.prompts()
    expect(turns).toHaveLength(4)
    const markers = turns.slice(1).map((t) => /^Astera: .*\[(dlv_[^\]]+)\]$/.exec(t.split('\n')[0])?.[1])
    expect(markers.every((m) => m !== undefined), JSON.stringify(turns.slice(1).map((t) => t.split('\n')[0]))).toBe(true)
    expect(new Set(markers).size).toBe(3)
    for (const m of markers) expect(turns.filter((t) => t.includes(`[${m}]`))).toHaveLength(1)

    // Every call reached the Host through the token and was answered, none refused
    expect(c.answers.map((a) => a.name)).toEqual(['delegate_task', 'get_task_result', 'request_revision', 'request_review', 'get_task_result'])
    expect(c.answers.filter((a) => a.isError)).toEqual([])
    expect(g.task(taskId).status).toBe('completed')
    expect(g.state().dispatches.filter((d) => d.taskId === taskId && d.review).at(-1)?.externalReviewer?.id).toBe(APPROVE)
    expect(g.state().deliveries.every((d) => d.ackedAt !== undefined)).toBe(true)
    expect(g.errors).toEqual([])
  })

  it('refuses the same tools from a chat that does not coordinate the Run, and from a call with no token', async () => {
    const c = await chatRig(() => [])
    const { g } = c
    await begin(g)
    await c.turns()
    const made = await g.as(g.coordinator, 'task-create', { run: g.runId, spec: SPEC, validate: CHECK.id })
    expect(made.status, JSON.stringify(made.body)).toBe(200)
    const taskId = (made.body as { id: string }).id
    const before = JSON.stringify([g.state().tasks, g.state().dispatches])
    // A live token of another chat: Astera knows the chat, and it does not coordinate this Run
    const other = await c.callWith(c.tokenFor(OTHER_SESSION), 'start_worker', { task: taskId, agent: 'claude', account: WORKER.id })
    expect(other.isError).toBe(true)
    expect(other.text).toMatch(/run \S+ is not a Run this session coordinates/)
    // A call with no token at all
    const none = await c.callWith('', 'start_worker', { task: taskId, agent: 'claude', account: WORKER.id })
    expect(none).toEqual({ isError: true, text: 'workload token not recognised' })
    expect(JSON.stringify([g.state().tasks, g.state().dispatches])).toBe(before)
    expect(g.errors).toEqual([])
  })
})
