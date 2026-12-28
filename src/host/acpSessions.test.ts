// The Host's ACP session manager (S5 Task 7) over the scenario fake agent: a real child process per session, a temp
// profile, and the journal and registry read from the disk as a reader after a Host restart would read them.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// The journal reader is watched, so a test can see when the manager goes to the disk for a conversation
vi.mock('../core/acpSessions/journal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/acpSessions/journal')>()
  return { ...actual, readJournal: vi.fn(actual.readJournal) }
})
// The connection is watched too, so one test can break a prompt the way only a connection can (Task 8)
vi.mock('../core/acp/connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/acp/connection')>()
  return { ...actual, openAcpConnection: vi.fn(actual.openAcpConnection) }
})

// The command is watched as well: what a chat starts DeepSeek Harness in rides on it (DSH_PERMISSION_MODE)
vi.mock('../core/acp/spawn', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/acp/spawn')>()
  return { ...actual, resolveAgentCommand: vi.fn(actual.resolveAgentCommand), decidesAskingAtStart: vi.fn(actual.decidesAskingAtStart) }
})

import { readJournal } from '../core/acpSessions/journal'
import { decidesAskingAtStart, resolveAgentCommand } from '../core/acp/spawn'
import { openAcpConnection, type AcpConnection } from '../core/acp/connection'
import { GROUP_KILL_GRACE_MS, nodeProcFactory } from '../core/sessions/nodeProcFactory'
import type { ProcFactory, ProcLike, ProcSpawnOptions } from '../core/sessions/proc'
import { JSONRPC_LINE_MAX_CHARS } from '../core/acp/jsonRpc'
import { readAcpRegistry, writeAcpRegistry, type AcpSessionRecord } from '../core/acpSessions/registry'
import type { AcpLifecycle } from '../core/acpSessions/lifecycle'
import { TOOL_TEXT_MAX, type ProviderEventEnvelope } from '../core/acpSessions/envelope'
import { declaredAgentsOf, setDeclaredAgents } from '../core/agents/declared'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import { profilePaths } from '../core/profile/paths'
import { fakeAgent, recorded, type FakeScenario } from '../core/acp/__fixtures__/fakeAcpV1.js'
import { usePiAdapter } from '../core/acp/piAdapter'
import { createAcpSessionManager, type AcpSessionDeps, type AcpSessionManager, type AcpSessionSignal } from './acpSessions'
import { attachAcpSessionPush } from './acpSessionPush'
import type { HostMessage } from '../core/host/protocol'
import type { ModelProfile, ModelProfilesPort } from '../core/modelProfiles/types'
import type { OllamaFailure } from '../core/modelProfiles/ollama'
import { bindingOf } from '../core/modelProfiles/store'
import { opencodeProfileConfig } from '../core/modelProfiles/opencodeConfig'
import { accountFields } from '../core/agents/agentAccount'
import { plainEnvOf } from '../core/agents/registrationEnv'
import { createLaunchGate, type LaunchContext, type LaunchGate } from '../core/agents/launchGate'
import { agentTrust } from '../core/agents/trust'
import { agentSecrets } from '../core/agents/agentSecrets'
import { agentSecretStore } from '../core/agents/agentStore'
import { readReviewerSettings } from '../core/settings/externalReviewersFile'

/** The gate of every test that is not about it: each registration confirmed, nothing to add to its environment. */
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }
/** A spawn that throws, for a test whose registration names a real program (`opencode`) and expects a refusal before any
 *  spawn: should that refusal regress, nothing real starts, and the spy says it was asked (managerOf's own `spawns` keeps
 *  only the spawns that returned). */
const neverSpawn = () =>
  vi.fn<ProcFactory>(() => {
    throw new Error('nothing is spawned here')
  })

// 20 s: a real child process on a loaded machine.
const until = <T>(check: () => T | undefined | false | Promise<T | undefined | false>, ms = 20_000): Promise<T> =>
  new Promise((resolve, reject) => {
    const t0 = Date.now()
    const tick = async (): Promise<void> => {
      let v: T | undefined | false
      try {
        v = await check()
      } catch {
        v = undefined
      }
      if (v !== undefined && v !== false) return resolve(v)
      if (Date.now() - t0 > ms) return reject(new Error('timed out'))
      setTimeout(() => void tick(), 20)
    }
    void tick()
  })
const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const errorOf = async (p: Promise<unknown>): Promise<Error & { code?: string; agent?: string }> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x
  )
  expect(e).toBeInstanceOf(Error)
  return e as Error & { code?: string; agent?: string }
}

const text = (t: string): Record<string, unknown> => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } })
const MODEL = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] }
const AGENT_ID = 'ext_0000abcd'

type Rec = ReturnType<typeof recorded>
const ins = (r: Rec): Array<Record<string, unknown>> => r.filter((x) => x.dir === 'in').map((x) => x.msg)
const methods = (r: Rec): unknown[] => ins(r).map((m) => m.method)
const promptsOf = (r: Rec): string[] =>
  ins(r)
    .filter((m) => m.method === 'session/prompt')
    .map((m) => ((m.params as { prompt: Array<{ text: string }> }).prompt[0] as { text: string }).text)

let root = ''
let profileDir = ''
let cwd = ''
let fakes = ''
const managers: AcpSessionManager[] = []

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-mgr-'))
  profileDir = path.join(root, 'profile')
  cwd = path.join(root, 'work')
  fakes = path.join(root, 'fakes')
  for (const d of [profileDir, cwd, fakes]) fs.mkdirSync(d, { recursive: true })
  vi.mocked(readJournal).mockClear()
})
afterEach(async () => {
  for (const m of managers.splice(0)) await m.dispose()
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  } catch {
    // a fake still closing holds its record file a moment longer
  }
})

/** A manager over `agents`, its spawns recorded, as the Host would build it (nodeProcFactory, yolo, compatibility). */
function managerOf(agents: ExternalReviewer[], over: Partial<AcpSessionDeps> = {}) {
  const spawns: Array<{ file: string; args: string[]; opts: ProcSpawnOptions; proc: ProcLike }> = []
  const logs: string[] = []
  const base: ProcFactory = over.spawn ?? nodeProcFactory
  const deps: AcpSessionDeps = {
    profileDir,
    clientVersion: '9.9.9',
    platform: process.platform,
    agents: async () => agents,
    env: () => process.env,
    permissionMode: async () => 'yolo',
    policyMode: async () => 'compatibility',
    appAttached: () => false,
    onAppChange: () => () => {},
    log: (m) => logs.push(m),
    launch: OPEN_GATE,
    ...over,
    spawn: (file, args, opts) => {
      const proc = base(file, args, opts)
      spawns.push({ file, args, opts, proc })
      return proc
    }
  }
  const m = createAcpSessionManager(deps)
  managers.push(m)
  return { m, spawns, logs }
}

/** The fake on `s`, registered as AGENT_ID. */
function registered(s: FakeScenario, name = 'Fake Agent') {
  const f = fakeAgent(s, fakes)
  const reg: ExternalReviewer = { id: AGENT_ID, name, command: f.command, args: f.args }
  return { f, reg, rec: () => recorded(f.record) }
}

/** The Host's launch gate over this test's profile, as index.ts builds it, with the real agent store: its registrations
 *  are `regs()`, and each check it is asked is kept. */
function hostGate(regs: () => Promise<readonly ExternalReviewer[]>) {
  const store = agentSecretStore(profileDir)
  const trust = agentTrust(store)
  const secrets = agentSecrets(store)
  const gate = createLaunchGate({ actor: 'host', registrations: regs, trust, secrets })
  const asked: Array<{ id: string; ctx: LaunchContext | undefined }> = []
  const launch: LaunchGate = {
    check: (r, ctx) => {
      asked.push({ id: r.id, ctx })
      return gate.check(r, ctx)
    }
  }
  return { launch, trust, secrets, asked }
}

const journalDir = (id: string): string => path.join(profilePaths(profileDir).acpSessions, id)
/** The session's journal as the disk holds it, oldest first. */
function journal(id: string): ProviderEventEnvelope[] {
  const out: ProviderEventEnvelope[] = []
  for (const name of ['events.1.jsonl', 'events.jsonl']) {
    const file = path.join(journalDir(id), name)
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      try {
        out.push(JSON.parse(line) as ProviderEventEnvelope)
      } catch {
        // a line being written
      }
    }
  }
  return out
}
const kinds = (id: string): string[] => journal(id).map((e) => e.kind)
const ofKind = <T = Record<string, unknown>>(id: string, kind: string): T[] => journal(id).filter((e) => e.kind === kind).map((e) => e.payload as T)
const states = (id: string): string[] => ofKind<{ from: string; to: string }>(id, 'session.state').map((p) => `${p.from}>${p.to}`)
const onDisk = async (id: string): Promise<AcpSessionRecord | undefined> => (await readAcpRegistry(profileDir)).find((r) => r.id === id)

type AgentLine = { id?: number; method?: string; params?: Record<string, unknown> }
type AgentEnd = { exitCode: number; stderrTail?: string }
interface Script {
  pid?: number
  /** Sees every line sent to the agent first: true when it answered (or chose not to), 'throw' to fail the write. */
  on?(msg: AgentLine, say: (o: object) => void, exit: (e: AgentEnd) => void): boolean | 'throw' | undefined
  /** How long the process takes to end once killed. */
  killMs?: number
  /** Whether the `kills`-th kill of process `i` (0 first) ends it; absent, every kill does. One that does not is ignored. */
  exitOnKill?(i: number, kills: number): boolean
}
/** An agent in this process: by default it answers initialize, session/new and every prompt (end_turn). */
function scriptedAgent(sc: Script = {}) {
  const procs: Array<{ killed: boolean; exitedAt: number | null; kills: number; spawnedAt: number }> = []
  const factory: ProcFactory = () => {
    let onLine: (l: string) => void = () => {}
    let onExit: (e: AgentEnd) => void = () => {}
    const state = { killed: false, exitedAt: null as number | null, kills: 0, spawnedAt: Date.now() }
    const index = procs.length
    procs.push(state)
    const exit = (e: AgentEnd): void => {
      if (state.exitedAt !== null) return
      state.exitedAt = Date.now()
      onExit(e)
    }
    const say = (o: object): void => {
      if (state.exitedAt === null) onLine(JSON.stringify({ jsonrpc: '2.0', ...o }))
    }
    return {
      pid: sc.pid ?? 0,
      onLine: (cb) => {
        onLine = cb
      },
      onExit: (cb) => {
        onExit = cb
      },
      write: (line) => {
        const msg = JSON.parse(line) as AgentLine
        const how = sc.on?.(msg, say, exit)
        if (how === 'throw') throw new Error('the pipe to the agent is closed')
        if (how === true) return
        setImmediate(() => {
          if (msg.method === 'initialize') say({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'scripted', version: '0.1.0' } } })
          else if (msg.method === 'session/new') say({ id: msg.id, result: { sessionId: 's1' } })
          else if (msg.method === 'session/prompt') say({ id: msg.id, result: { stopReason: 'end_turn' } })
          else if (msg.method !== undefined && msg.id !== undefined) say({ id: msg.id, result: {} })
        })
      },
      kill: () => {
        state.kills += 1
        if (state.killed) return
        if (sc.exitOnKill && !sc.exitOnKill(index, state.kills)) return
        state.killed = true
        setTimeout(() => exit({ exitCode: 1 }), sc.killMs ?? 0)
      }
    }
  }
  const reg: ExternalReviewer = { id: AGENT_ID, name: 'Scripted', command: process.execPath, args: [] }
  return { factory, procs, reg }
}

describe('createAcpSessionManager', () => {
  it('creates a session: acp_ id, chat row with agent and lifecycle ready, started and ready journaled', async () => {
    // UA-04
    const { reg, rec } = registered({ turns: [], sessionCapabilities: { resume: true }, loadSession: true })
    const { m, spawns } = managerOf([reg])
    const row = await m.create({ agentId: AGENT_ID, cwd, title: 'Fix the build' }, { callerBoxed: false })

    expect(row.id).toMatch(/^acp_[0-9a-f]{12}$/)
    expect(row).toMatchObject({
      kind: 'chat',
      title: 'Fix the build',
      accountId: null,
      cwd,
      alive: true,
      state: 'unknown',
      lifecycle: 'ready',
      agent: { id: `custom.${AGENT_ID}`, instanceId: AGENT_ID, name: 'Fake Agent', adapter: 'acp' },
      sources: { status: 'chat', prompt: 'chat', usage: 'none', conversation: 'chat' }
    })
    expect(row.restartOf).toBeUndefined()
    expect(m.has(row.id)).toBe(true)
    expect(m.rows().map((r) => r.id)).toEqual([row.id])

    // One process, spawned as the brief says
    expect(spawns).toHaveLength(1)
    expect(spawns[0].opts).toMatchObject({ cwd, group: true, maxLineChars: JSONRPC_LINE_MAX_CHARS })
    expect(methods(rec())).toEqual(['initialize', 'session/new'])

    const r = m.record(row.id)!
    expect(r).toMatchObject({ lifecycle: 'ready', generation: 1, title: 'Fix the build', cwd, agent: row.agent })
    expect(r.binding).toMatchObject({ instanceId: AGENT_ID, command: reg.command, args: reg.args, agentName: 'fake-v1', agentVersion: '1.0.0', cwd, providerSessionId: 'p1' })
    expect(r.binding.runtimeId).toMatch(/^loc_[0-9a-f]{16}$/)
    expect(r.capabilities).toMatchObject({ protocolVersion: 1, loadSession: true, sessionCapabilities: { resume: true } })
    expect(await onDisk(row.id)).toMatchObject({ lifecycle: 'ready', binding: { providerSessionId: 'p1' } })
    expect(m.facts(row.id)).toMatchObject({ lifecycle: 'ready', uncertain: false, agentName: 'Fake Agent', resume: true, load: true, trimmed: false, incomplete: false })

    // session.started (agent ids, the handshake) then session.ready, every lifecycle change journaled
    await until(() => kinds(row.id).includes('session.ready'))
    const k = kinds(row.id)
    expect(k.indexOf('session.started')).toBeGreaterThanOrEqual(0)
    expect(k.indexOf('session.started')).toBeLessThan(k.indexOf('session.ready'))
    const started = ofKind<{ agent: Record<string, unknown>; handshake: Record<string, unknown> }>(row.id, 'session.started')[0]
    expect(started.agent).toMatchObject({ id: `custom.${AGENT_ID}`, instanceId: AGENT_ID })
    expect(started.handshake).toMatchObject({ protocolVersion: 1, agent: { name: 'fake-v1', version: '1.0.0' }, loadSession: true })
    expect(states(row.id)).toEqual(['created>starting', 'starting>ready'])
    const events = journal(row.id)
    expect(new Set(events.map((e) => e.sessionId))).toEqual(new Set([row.id]))
    expect(new Set(events.map((e) => e.generation))).toEqual(new Set([1]))
    expect(new Set(events.map((e) => e.runtimeId))).toEqual(new Set([r.binding.runtimeId]))
    expect(events.map((e) => e.sequence)).toEqual(events.map((_, i) => i + 1))
  })

  it('runs two turns in order and returns to ready after each', async () => {
    // UA-09; an unknown update's notice is journaled once per session
    const mystery = { sessionUpdate: 'mystery_update' }
    const { reg, rec } = registered({
      turns: [
        [{ update: text('one') }, { update: mystery }, { update: mystery }, { stop: 'end_turn' }],
        [{ update: text('two') }, { update: mystery }, { stop: 'end_turn' }]
      ]
    })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })

    expect(await m.send(id, 'first')).toEqual({ sent: true })
    expect(m.record(id)!.lifecycle).toBe('running')
    expect(m.turnOf(id)).toEqual({ alive: true, status: 'working', error: null, prompt: null })
    await until(() => m.record(id)!.lifecycle === 'ready')
    expect(await m.send(id, 'second', { person: true })).toEqual({ sent: true })
    await until(() => m.record(id)!.lifecycle === 'ready')
    expect(m.turnOf(id)).toEqual({ alive: true, status: 'idle', error: null, prompt: null })

    expect(promptsOf(rec())).toEqual(['first', 'second'])
    await until(() => ofKind(id, 'turn.finished').length === 2)
    const finished = ofKind<{ turnId: string; stopReason: string }>(id, 'turn.finished')
    const started = ofKind<{ turnId: string }>(id, 'turn.started')
    expect(started.map((p) => p.turnId)).toEqual(finished.map((p) => p.turnId))
    expect(finished.map((p) => p.stopReason)).toEqual(['end_turn', 'end_turn'])
    expect(new Set(started.map((p) => p.turnId)).size).toBe(2)
    // Each turn: its start, the person's prompt, the agent's text, every message completed, then its end
    const t1 = journal(id).filter((e) => e.turnId === started[0].turnId).map((e) => e.kind)
    expect(t1[0]).toBe('turn.started')
    expect(t1.at(-1)).toBe('turn.finished')
    const completed = journal(id)
      .filter((e) => e.kind === 'message.completed' && e.turnId === started[0].turnId)
      .map((e) => e.payload as { role: string; final: boolean })
    expect(completed.map((p) => p.role).sort()).toEqual(['assistant', 'user'])
    expect(completed.every((p) => p.final === true)).toBe(true)
    // The agent's end of a turn is journaled as it comes: waited for, not read once
    await until(() => states(id).length === 6)
    expect(states(id)).toEqual(['created>starting', 'starting>ready', 'ready>running', 'running>ready', 'ready>running', 'running>ready'])
    expect(ofKind(id, 'notice')).toEqual([{ cause: 'unknown-update', update: 'mystery_update' }])

    const conv = await m.conversation(id)
    expect(conv).toMatchObject({ from: 0, more: false, available: true })
    expect(conv!.turns.map((t) => [t.role, t.parts.map((p) => (p.kind === 'text' ? p.text : p.kind)).join('')])).toEqual([
      ['user', 'first'],
      ['assistant', 'one'],
      ['user', 'second'],
      ['assistant', 'two']
    ])
    expect(await m.chatTurns(id, 2)).toEqual([
      { role: 'user', text: 'second', tools: [] },
      { role: 'assistant', text: 'two', tools: [] }
    ])
  })

  it("an edit tool's paths reach the conversation the manager answers", async () => {
    // Carried from Task 5: an edit, delete or move tool part carries its paths (the checkpoint briefing's edited files)
    const edit = { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Edit a.ts', kind: 'edit', status: 'completed', locations: [{ path: path.join(cwd, 'a.ts') }] }
    const { reg } = registered({ turns: [[{ update: edit }, { update: text('done') }, { stop: 'end_turn' }]] })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'edit it')
    await until(() => m.record(id)!.lifecycle === 'ready')
    const tool = (await m.conversation(id))!.turns.flatMap((t) => t.parts).find((p) => p.kind === 'tool') as { paths?: string[] } | undefined
    expect(tool?.paths).toEqual([path.join(cwd, 'a.ts')])
  })

  it('a second send while a turn runs is refused and the agent sees one prompt', async () => {
    // Review Focus 2
    const { reg, rec } = registered({ turns: [[{ update: text('slow') }, { sleepMs: 400 }, { stop: 'end_turn' }]] })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })

    const [a, b] = await Promise.allSettled([m.send(id, 'from the pane'), m.send(id, 'from the CLI')])
    const won = [a, b].filter((x) => x.status === 'fulfilled')
    const lost = [a, b].filter((x): x is PromiseRejectedResult => x.status === 'rejected')
    expect(won).toHaveLength(1)
    expect(lost).toHaveLength(1)
    expect((lost[0].reason as { code?: string }).code).toBe('BUSY')
    expect((lost[0].reason as Error).message).toContain('running')
    // Refused at once in another lifecycle too
    const e = await errorOf(m.send(id, 'third'))
    expect(e.code).toBe('BUSY')

    await until(() => m.record(id)!.lifecycle === 'ready')
    expect(promptsOf(rec())).toHaveLength(1)
    expect(ofKind(id, 'turn.started')).toHaveLength(1)
  })

  it('in Enforce mode, or for a sandboxed caller, nothing is written or spawned', async () => {
    // UA-18
    const { reg } = registered({ turns: [] })
    const enforced = managerOf([reg], { policyMode: async () => 'enforce' })
    const e1 = await errorOf(enforced.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false }))
    expect(e1.message).toBe('ENFORCE_UNAVAILABLE: acp-agent')

    const boxed = managerOf([reg])
    const e2 = await errorOf(boxed.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: true }))
    expect(e2.message).toBe('SANDBOX_UNAVAILABLE: acp-agent')

    expect(enforced.spawns).toHaveLength(0)
    expect(boxed.spawns).toHaveLength(0)
    expect(enforced.m.rows()).toEqual([])
    expect(boxed.m.rows()).toEqual([])
    expect(await readAcpRegistry(profileDir)).toEqual([])
    expect(fs.existsSync(profilePaths(profileDir).acpSessions)).toBe(false)
  })

  it('a sign-in failure is tried once and leaves a failed record with AUTH_REQUIRED', async () => {
    // UA-07: the agent's own words, redacted; no authenticate, no second try
    const { reg, rec } = registered({ turns: [], newSession: { error: { code: -32000, message: 'Authentication required. Run fake login (apiKey: sk-abc123)' } } })
    const { m, spawns } = managerOf([reg])
    const e = await errorOf(m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false }))
    expect(e.code).toBe('AUTH_REQUIRED')
    expect(e.agent).toBe('Fake Agent')
    // Which agent it is, for what to do about it: an Antigravity account signs in from its own session
    expect(e).toMatchObject({ agentId: `custom.${AGENT_ID}` })
    expect(e.message).toContain('Authentication required')
    expect(e.message).not.toContain('sk-abc123')

    expect(spawns).toHaveLength(1)
    expect(methods(rec())).toEqual(['initialize', 'session/new'])
    const [row] = m.rows()
    expect(row).toMatchObject({ lifecycle: 'failed', state: 'unknown' })
    await until(() => m.rows()[0].alive === false)
    expect(await onDisk(row.id)).toMatchObject({ lifecycle: 'failed' })
    await until(() => ofKind(row.id, 'error').length === 1)
    const [err] = ofKind<{ code: string; message: string; agent: string }>(row.id, 'error')
    expect(err).toMatchObject({ code: 'AUTH_REQUIRED', agent: 'Fake Agent' })
    expect(err.message).toContain('Authentication required')
    expect(JSON.stringify(journal(row.id))).not.toContain('sk-abc123')
    expect(states(row.id)).toEqual(['created>starting', 'starting>failed'])
    // The chat says it needs a sign-in, for what to do about it (DeepSeek's 로그인 button)
    expect(m.facts(row.id)).toMatchObject({ signInNeeded: true })
  })

  it('a turn DeepSeek fails for a sign-in says so in the facts, until the next turn starts', async () => {
    // dsh's own words for a missing key are a sign-in in DeepSeek's dialect only: the registration is a dsh one
    const { f } = registered({ turns: [[{ promptError: { code: -32603, message: 'no api key for provider route deepseek' } }], [{ update: text('fine') }, { stop: 'end_turn' }]] })
    const program = path.join(fakes, 'dsh.exe')
    fs.writeFileSync(program, '')
    const reg: ExternalReviewer = { id: AGENT_ID, name: 'DeepSeek', command: program, args: ['--profile', 'acp'], preset: 'deepseek-harness' }
    const spawn: ProcFactory = (file, args, opts) => (file.endsWith('dsh.exe') ? nodeProcFactory(f.command, f.args, opts) : nodeProcFactory(file, args, opts))
    const { m } = managerOf([reg], { spawn })
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(m.facts(row.id)).not.toHaveProperty('signInNeeded')
    await m.send(row.id, 'hi')
    await until(() => ofKind(row.id, 'error').length === 1)
    expect(ofKind<{ code: string }>(row.id, 'error')[0].code).toBe('AUTH_REQUIRED')
    await until(() => m.facts(row.id)?.lifecycle === 'ready')
    expect(m.facts(row.id)).toMatchObject({ signInNeeded: true })
    await m.send(row.id, 'again')
    await until(() => ofKind(row.id, 'turn.finished').length === 2)
    expect(m.facts(row.id)).not.toHaveProperty('signInNeeded')
  })

  it('an oversize frame fails the session with PROTOCOL_ERROR and kills the process', async () => {
    // UA-11
    const { reg } = registered({ turns: [[{ update: text('about to break') }, { oversizeChars: JSONRPC_LINE_MAX_CHARS + 10 }, { sleepMs: 60_000 }]] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    const pid = spawns[0].proc.pid
    await m.send(id, 'go')

    await until(() => m.record(id)!.lifecycle === 'failed')
    await until(() => !pidAlive(pid))
    await until(() => m.rows()[0].alive === false)
    await until(() => ofKind(id, 'turn.finished').length === 1)
    expect(ofKind<{ code: string }>(id, 'error').map((p) => p.code)).toEqual(['PROTOCOL_ERROR'])
    expect(ofKind<{ stopReason: string }>(id, 'turn.finished')[0].stopReason).toBe('unknown')
    await until(() => states(id).at(-1) === 'running>failed')
    expect(states(id)).toEqual(['created>starting', 'starting>ready', 'ready>running', 'running>failed'])
    await until(async () => (await onDisk(id))?.lifecycle === 'failed')
  })

  it('the agent exiting mid-turn leaves it disconnected, uncertain, the turn unknown', async () => {
    // UA-20
    const { reg } = registered({ turns: [[{ update: text('half way') }, { sleepMs: 100 }, { exit: 3 }]] })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'go')

    await until(() => m.record(id)!.lifecycle === 'disconnected')
    expect(m.record(id)!.uncertain).toBe(true)
    expect(m.facts(id)).toMatchObject({ lifecycle: 'disconnected', uncertain: true })
    expect(m.rows()[0]).toMatchObject({ alive: false, state: 'unknown', lifecycle: 'disconnected' })
    expect(m.turnOf(id)).toMatchObject({ alive: false, status: 'idle' })
    await until(() => ofKind(id, 'turn.finished').length === 1)
    expect(ofKind(id, 'transport.disconnected')).toEqual([{ generation: 1, exitCode: 3, uncertain: true }])
    expect(ofKind<{ stopReason: string }>(id, 'turn.finished')[0].stopReason).toBe('unknown')
    const k = kinds(id)
    expect(k.indexOf('transport.disconnected')).toBeLessThan(k.indexOf('turn.finished'))
    await until(async () => (await onDisk(id))?.lifecycle === 'disconnected')
    expect(await onDisk(id)).toMatchObject({ lifecycle: 'disconnected', uncertain: true })
    // A prompt is not sent to a session with no agent
    expect((await errorOf(m.send(id, 'again'))).code).toBe('BUSY')
  })

  it('the agent exiting between turns leaves it disconnected and not uncertain', async () => {
    const { reg } = registered({ turns: [[{ stop: 'end_turn' }]] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'one')
    await until(() => m.record(id)!.lifecycle === 'ready')
    // The agent dies on its own, no turn running
    process.kill(spawns[0].proc.pid)

    await until(() => m.record(id)!.lifecycle === 'disconnected')
    expect(m.record(id)!.uncertain).toBeUndefined()
    expect(m.facts(id)!.uncertain).toBe(false)
    expect(m.rows()[0].alive).toBe(false)
    await until(() => ofKind(id, 'transport.disconnected').length === 1)
    const [gone] = ofKind<Record<string, unknown>>(id, 'transport.disconnected')
    expect(gone.generation).toBe(1)
    expect(typeof gone.exitCode).toBe('number')
    expect('uncertain' in gone).toBe(false)
    expect(ofKind<{ stopReason: string }>(id, 'turn.finished').map((p) => p.stopReason)).toEqual(['end_turn'])
    await until(() => states(id).at(-1) === 'ready>disconnected')
    await until(async () => (await onDisk(id))?.lifecycle === 'disconnected')
  })

  it('cancel confirmed returns to ready', async () => {
    // UA-19
    const { reg, rec } = registered({ turns: [[{ update: text('working') }, { waitCancel: true }], [{ update: text('next') }, { stop: 'end_turn' }]] })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(await m.cancel(id)).toEqual({ outcome: 'not-running' })
    await m.send(id, 'long task')
    await until(() => promptsOf(rec()).length === 1)

    expect(await m.cancel(id)).toEqual({ outcome: 'confirmed' })
    expect(m.record(id)!.lifecycle).toBe('ready')
    expect(m.rows()[0].alive).toBe(true)
    expect(methods(rec())).toContain('session/cancel')
    await until(() => ofKind(id, 'turn.finished').length === 1)
    expect(ofKind<{ stopReason: string }>(id, 'turn.finished')[0].stopReason).toBe('cancelled')
    expect(states(id).slice(2)).toEqual(['ready>running', 'running>canceling', 'canceling>ready'])

    // The session goes on
    await m.send(id, 'next one')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 2)
  })

  it('cancel unconfirmed kills the agent, sees it exit, and goes to unknown', async () => {
    // UA-19, spec 12.1: no orphan process
    const { reg } = registered({ turns: [[{ update: text('ignoring you') }, { waitCancel: true, ignore: true }, { sleepMs: 60_000 }]] })
    const { m, spawns } = managerOf([reg], { timeouts: { cancelMs: 300 } })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    const pid = spawns[0].proc.pid
    await m.send(id, 'long task')
    await until(() => ofKind(id, 'message.delta').length >= 2)

    expect(await m.cancel(id)).toEqual({ outcome: 'unconfirmed' })
    expect(m.record(id)).toMatchObject({ lifecycle: 'unknown', exitObserved: true })
    expect(pidAlive(pid)).toBe(false)
    expect(m.rows()[0].alive).toBe(false)
    expect(m.facts(id)).toMatchObject({ lifecycle: 'unknown', exitObserved: true })
    await until(() => ofKind(id, 'turn.finished').length === 1)
    expect(ofKind<{ stopReason: string }>(id, 'turn.finished')[0].stopReason).toBe('unknown')
    expect(states(id).slice(2)).toEqual(['ready>running', 'running>canceling', 'canceling>unknown'])
    expect(await onDisk(id)).toMatchObject({ lifecycle: 'unknown', exitObserved: true })
  })

  it('live() lists only sessions whose agent is alive', async () => {
    const { reg } = registered({ turns: [] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd, title: 'Live one' }, { callerBoxed: false })
    expect(m.live()).toEqual([{ id, cwd, title: 'Live one' }])
    await m.stop(id)
    await until(() => !pidAlive(spawns[0].proc.pid))
    expect(m.live()).toEqual([])
  })

  it('pidOf() is the agent process of a live session, and nothing for one that ended or is not known', async () => {
    const { reg } = registered({ turns: [] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd, title: 'Pid one' }, { callerBoxed: false })
    expect(m.pidOf(id)).toBe(spawns[0].proc.pid)
    expect(m.pidOf('acp_nope')).toBeNull()
    await m.stop(id)
    await until(() => !pidAlive(spawns[0].proc.pid))
    await until(() => m.pidOf(id) === null)
  })

  it('live() names an untitled session by its folder, as its tab is named', async () => {
    const { reg } = registered({ turns: [] }, 'Open Code')
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd, title: '' }, { callerBoxed: false })
    expect(m.live()).toEqual([{ id, cwd, title: path.basename(cwd) }])
    await m.stop(id)
  })

  it('stop mid-turn cancels first and ends closed; stop uses session/close when offered', async () => {
    const offered = registered({ sessionCapabilities: { close: true }, turns: [[{ update: text('busy') }, { waitCancel: true }]] })
    const { m, spawns } = managerOf([offered.reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'long task')
    await until(() => promptsOf(offered.rec()).length === 1)

    expect(await m.stop(id)).toEqual({ via: 'session/close' })
    expect(m.record(id)!.lifecycle).toBe('closed')
    const sent = methods(offered.rec())
    expect(sent.indexOf('session/cancel')).toBeGreaterThan(-1)
    expect(sent.indexOf('session/cancel')).toBeLessThan(sent.indexOf('session/close'))
    await until(() => !pidAlive(spawns[0].proc.pid))
    expect(m.rows()[0].alive).toBe(false)
    await until(() => ofKind(id, 'session.closed').length === 1)
    expect(ofKind(id, 'session.closed')[0]).toMatchObject({ via: 'session/close' })
    expect(states(id).slice(2)).toEqual(['ready>running', 'running>canceling', 'canceling>ready', 'ready>closing', 'closing>closed'])
    expect(await m.stop(id)).toEqual({ via: 'already-closed' })
    expect((await onDisk(id))?.lifecycle).toBe('closed')

    // Not offered: the process is ended
    const plain = registered({ turns: [] }, 'Plain Agent')
    const other = managerOf([plain.reg])
    const s2 = await other.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(await other.m.stop(s2.id)).toEqual({ via: 'kill' })
    expect(methods(plain.rec())).not.toContain('session/close')
    expect(other.m.record(s2.id)!.lifecycle).toBe('closed')
    await until(() => !pidAlive(other.spawns[0].proc.pid))
  })

  it('a Host restart maps every open record and spawns nothing', async () => {
    // UA-20; the plan's ruling: a restart never re-attaches or re-prompts
    const all: AcpLifecycle[] = ['created', 'starting', 'ready', 'running', 'awaitingApproval', 'canceling', 'disconnected', 'recovering', 'unknown', 'closing', 'closed', 'failed']
    const idOf = (i: number): string => `acp_${(i + 1).toString(16).padStart(12, '0')}`
    const recordOf = (id: string, lifecycle: AcpLifecycle): AcpSessionRecord => ({
      schemaVersion: 1,
      id,
      title: null,
      cwd,
      agent: { id: `custom.${AGENT_ID}`, instanceId: AGENT_ID, name: 'Fake Agent', adapter: 'acp' },
      binding: { instanceId: AGENT_ID, command: process.execPath, args: [], agentName: 'fake-v1', agentVersion: '1.0.0', runtimeId: 'loc_0000000000000000', cwd, providerSessionId: 'p1' },
      lifecycle,
      generation: 1,
      capabilities: null,
      configOptions: [],
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z'
    })
    await writeAcpRegistry(profileDir, all.map((l, i) => recordOf(idOf(i), l)))
    const agents = vi.fn(async () => [] as ExternalReviewer[])
    const { m, spawns } = managerOf([], { agents })
    await m.start()

    const expected: Record<AcpLifecycle, AcpLifecycle> = {
      created: 'failed', starting: 'failed', ready: 'disconnected', running: 'disconnected', awaitingApproval: 'disconnected',
      canceling: 'unknown', disconnected: 'disconnected', recovering: 'unknown', unknown: 'unknown', closing: 'closed', closed: 'closed', failed: 'failed'
    }
    const disk = await readAcpRegistry(profileDir)
    all.forEach((l, i) => {
      const id = idOf(i)
      expect(m.record(id)!.lifecycle, l).toBe(expected[l])
      expect(disk.find((r) => r.id === id)!.lifecycle, l).toBe(expected[l])
      expect(m.record(id)!.uncertain, l).toBe(l === 'running' || l === 'awaitingApproval' ? true : undefined)
    })
    expect(spawns).toHaveLength(0)
    expect(agents).not.toHaveBeenCalled()
    expect(m.rows()).toHaveLength(all.length)
    expect(m.rows().every((r) => r.alive === false && r.kind === 'chat')).toBe(true)
    expect(m.facts(idOf(3))).toMatchObject({ lifecycle: 'disconnected', uncertain: true })

    // Each mapped record's journal says why; one left as it was is not even opened
    await until(() => ofKind(idOf(3), 'session.state').length === 1)
    expect(ofKind(idOf(3), 'session.state')).toEqual([{ from: 'running', to: 'disconnected', reason: 'host-restart' }])
    expect(ofKind(idOf(3), 'transport.disconnected')).toEqual([{ generation: 1, uncertain: true }])
    expect(ofKind(idOf(0), 'session.state')).toEqual([{ from: 'created', to: 'failed', reason: 'host-restart' }])
    expect(ofKind(idOf(5), 'session.state')).toEqual([{ from: 'canceling', to: 'unknown', reason: 'host-restart' }])
    expect(ofKind(idOf(9), 'session.state')).toEqual([{ from: 'closing', to: 'closed', reason: 'host-restart' }])
    for (const i of [6, 8, 10, 11]) expect(fs.existsSync(journalDir(idOf(i)))).toBe(false)

    // A live session the Host left behind: dispose keeps its record as it was, the next start maps it
    const { reg } = registered({ turns: [] })
    const first = managerOf([reg])
    const live = await first.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await first.m.dispose()
    expect((await onDisk(live.id))?.lifecycle).toBe('ready')
    const second = managerOf([reg])
    await second.m.start()
    expect(second.m.record(live.id)).toMatchObject({ lifecycle: 'disconnected' })
    expect(second.m.record(live.id)!.uncertain).toBeUndefined()
    expect(second.spawns).toHaveLength(0)
  })

  it('a created session keeps slack across a Host restart, with the thread set for it', async () => {
    const { reg } = registered({ turns: [[{ update: text('hi') }, { stop: 'end_turn' }]] })
    const first = managerOf([reg])
    const row = await first.m.create({ agentId: AGENT_ID, cwd, slack: true }, { callerBoxed: false })
    const plain = await first.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(row).toMatchObject({ slack: true })
    expect(plain).not.toHaveProperty('slack')
    first.m.setSlackThread(row.id, { channel: 'C1', ts: '1700000000.000100' })
    first.m.setSlackThread('acp_000000000000', null) // an unknown id is ignored
    await first.m.dispose()

    const after = managerOf([reg])
    await after.m.start()
    expect(after.m.record(row.id)).toMatchObject({ slack: true, slackThread: { channel: 'C1', ts: '1700000000.000100' } })
    expect(after.m.rows().find((r) => r.id === row.id)).toMatchObject({ slack: true, slackThread: { channel: 'C1', ts: '1700000000.000100' } })
    expect(after.m.record(plain.id)).not.toHaveProperty('slack')
  })

  it("a created session keeps its own permission choice across a Host restart; one started without it has none", async () => {
    const { reg } = registered({ turns: [] })
    const first = managerOf([reg])
    const ticked = await first.m.create({ agentId: AGENT_ID, cwd, bypassPermissions: true }, { callerBoxed: false })
    const unticked = await first.m.create({ agentId: AGENT_ID, cwd, bypassPermissions: false }, { callerBoxed: false })
    const plain = await first.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await first.m.dispose()
    const after = managerOf([reg])
    await after.m.start()
    expect(after.m.record(ticked.id)).toMatchObject({ bypass: true })
    expect(after.m.record(unticked.id)).toMatchObject({ bypass: false })
    expect(after.m.record(plain.id)).not.toHaveProperty('bypass')
    expect((await onDisk(ticked.id))?.bypass).toBe(true)
  })

  it('a chat is started asking unless it, or Astera when it has no choice of its own, does not ask', async () => {
    const { reg } = registered({ turns: [] })
    const startedWith = async (over: Partial<AcpSessionDeps>, bypassPermissions?: boolean): Promise<unknown> => {
      vi.mocked(resolveAgentCommand).mockClear()
      await managerOf([reg], over).m.create({ agentId: AGENT_ID, cwd, ...(bypassPermissions !== undefined ? { bypassPermissions } : {}) }, { callerBoxed: false })
      return vi.mocked(resolveAgentCommand).mock.calls.at(-1)?.[2]
    }
    const manual = { permissionMode: async () => 'manual' as const }
    // Any other agent: nothing to say at its start
    expect(await startedWith(manual, true)).toEqual({})
    const real = vi.mocked(decidesAskingAtStart).getMockImplementation()!
    vi.mocked(decidesAskingAtStart).mockImplementation(() => true)
    try {
      expect(await startedWith(manual)).toEqual({ permission: 'ask' })
      expect(await startedWith({})).toEqual({ permission: 'skip' })
      expect(await startedWith({}, false)).toEqual({ permission: 'ask' })
      expect(await startedWith(manual, true)).toEqual({ permission: 'skip' })
      expect(await startedWith({ permissionMode: async () => Promise.reject(new Error('damaged')) })).toEqual({ permission: 'ask' })
    } finally {
      vi.mocked(decidesAskingAtStart).mockImplementation(real)
    }
  })

  it('a journal marked incomplete stays marked after a Host restart', async () => {
    // Review Focus 4: the turn goes on, the failure is logged once, the record says so
    const { reg } = registered({ turns: [[{ update: text('still here') }, { stop: 'end_turn' }]] })
    const { m, logs } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await until(() => kinds(id).includes('session.ready'))
    expect(m.facts(id)!.incomplete).toBe(false)
    // The journal folder is taken away and a file put in its place: no write can land
    fs.rmSync(journalDir(id), { recursive: true, force: true })
    fs.writeFileSync(journalDir(id), 'not a folder')

    await m.send(id, 'go on')
    await until(() => m.record(id)!.lifecycle === 'ready')
    await until(() => m.record(id)!.journalIncomplete === true)
    expect(m.facts(id)!.incomplete).toBe(true)
    await until(async () => (await onDisk(id))?.journalIncomplete === true)
    expect(logs.filter((l) => l.includes(`acp journal ${id}`)).length).toBeGreaterThanOrEqual(1)
    await m.dispose()

    // The journal can be written again; the record still says it may be incomplete
    fs.rmSync(journalDir(id), { force: true })
    const after = managerOf([reg])
    await after.m.start()
    expect(after.m.record(id)!.journalIncomplete).toBe(true)
    expect(after.m.facts(id)!.incomplete).toBe(true)
  })

  it('an unchanged session’s conversation is answered without reading the journal', async () => {
    // Review Focus 1
    const { reg } = registered({ turns: [[{ update: text('answer') }, { stop: 'end_turn' }]] })
    const first = managerOf([reg])
    const { id } = await first.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await first.m.send(id, 'question')
    await until(() => first.m.record(id)!.lifecycle === 'ready')
    await first.m.dispose()

    const after = managerOf([reg])
    await after.m.start()
    vi.mocked(readJournal).mockClear()
    const a = await after.m.conversation(id)
    const b = await after.m.conversation(id)
    expect(vi.mocked(readJournal)).toHaveBeenCalledTimes(1)
    expect(a).toEqual(b)
    expect(a!.turns.map((t) => t.role)).toEqual(['user', 'assistant'])
    expect(a!.turns[1].parts).toEqual([{ kind: 'text', text: 'answer' }])
    expect(await after.m.chatTurns(id, 5)).toEqual([
      { role: 'user', text: 'question', tools: [] },
      { role: 'assistant', text: 'answer', tools: [] }
    ])
    expect(vi.mocked(readJournal)).toHaveBeenCalledTimes(1)
    expect(await after.m.conversation('acp_ffffffffffff')).toBeNull()
  })

  it('a session in a folder with a space and Hangul, through a .cmd shim, starts and answers', async () => {
    // Review Focus 5
    const here = path.join(root, '홍 길동 proj')
    fs.mkdirSync(here)
    const f = fakeAgent({ turns: [[{ update: text('안녕하세요') }, { stop: 'end_turn' }]] }, fakes)
    let reg: ExternalReviewer = { id: AGENT_ID, name: 'Shim Agent', command: f.command, args: f.args }
    if (process.platform === 'win32') {
      // As npm writes one: a .cmd beside nothing else, in a folder with a space
      const bin = path.join(root, 'npm bin')
      fs.mkdirSync(bin)
      const shim = path.join(bin, 'fake agent.cmd')
      fs.writeFileSync(shim, `@"${process.execPath}" "${f.args[0]}" %*\r\n`)
      reg = { id: AGENT_ID, name: 'Shim Agent', command: shim, args: f.args.slice(1) }
    }
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd: here }, { callerBoxed: false })
    if (process.platform === 'win32') expect(path.basename(spawns[0].file).toLowerCase()).toBe('cmd.exe')
    expect(spawns[0].opts.cwd).toBe(here)
    await m.send(id, '안녕')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)

    expect(m.record(id)!.binding).toMatchObject({ command: reg.command, args: reg.args, cwd: here })
    expect(ins(recorded(f.record)).find((x) => x.method === 'session/new')!.params).toEqual({ cwd: here, mcpServers: [] })
    expect(fs.existsSync(path.join(journalDir(id), 'events.jsonl'))).toBe(true)
    expect(fs.readdirSync(here)).toEqual([])
    const conv = await m.conversation(id)
    expect(conv!.turns.map((t) => (t.parts[0].kind === 'text' ? t.parts[0].text : ''))).toEqual(['안녕', '안녕하세요'])
  })

  it('an unknown ext id and a relative command are refused before spawn', async () => {
    const { reg } = registered({ turns: [] })
    const relative: ExternalReviewer = { id: 'ext_0000beef', name: 'Relative', command: 'bin/agent', args: [] }
    const { m, spawns } = managerOf([reg, relative])

    const unknown = await errorOf(m.create({ agentId: 'ext_ffffffff', cwd }, { callerBoxed: false }))
    expect(unknown.code).toBe('NOT_FOUND')
    const rel = await errorOf(m.create({ agentId: 'ext_0000beef', cwd }, { callerBoxed: false }))
    expect(rel.message).toContain('relative path')
    expect(rel.code).toBe('COMMAND_REFUSED')

    expect(spawns).toHaveLength(0)
    expect(m.rows()).toEqual([])
    expect(await readAcpRegistry(profileDir)).toEqual([])
  })

  // Provider plugin SDK §7: a declared agent whose plugin cannot run it now is refused in the list's words, spawning nothing
  it('a declared agent asleep, gone or unread is refused PLUGIN_AGENT_UNAVAILABLE before spawn', async () => {
    const declared: ExternalReviewer = { id: 'ext_0000d0d0', name: 'Mock (work)', command: '', args: [], plugin: '@acme/mock-agents:mock' }
    const { m, spawns } = managerOf([declared])
    const plugin = (enabled: boolean) => ({
      id: '@acme/mock-agents', displayName: 'Mock Agents', enabled, status: 'ready', dir: cwd, permissions: ['agents.register'],
      contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] } }] }
    })
    try {
      const cases: [Parameters<typeof setDeclaredAgents>[0], string][] = [
        [{ agents: [], plugins: [], read: false }, "has not read the plugins' list yet"],
        [declaredAgentsOf({ plugins: [] }), 'comes from the plugin @acme/mock-agents, which is not installed'],
        [declaredAgentsOf({ plugins: [plugin(false)] }), 'cannot start: Mock Agents is turned off']
      ]
      for (const [list, words] of cases) {
        setDeclaredAgents(list)
        const e = await errorOf(m.create({ agentId: declared.id, cwd }, { callerBoxed: false }))
        expect(e.code).toBe('PLUGIN_AGENT_UNAVAILABLE')
        expect(e.message).toContain(words)
      }
      expect(spawns).toHaveLength(0)
      expect(m.rows()).toEqual([])
    } finally {
      setDeclaredAgents({ agents: [], plugins: [], read: false })
    }
  })

  it('what the agent says with its session/new answer is journaled after session.started', async () => {
    // Carried from Tasks 2 and 3: updates read with the answer reach the manager before openAcpConnection resolves
    const scripted: ProcFactory = () => {
      let onLine: (l: string) => void = () => {}
      let onExit: (e: { exitCode: number }) => void = () => {}
      let ended = false
      const say = (o: object): void => onLine(JSON.stringify({ jsonrpc: '2.0', ...o }))
      return {
        pid: 0,
        onLine: (cb) => {
          onLine = cb
        },
        onExit: (cb) => {
          onExit = cb
        },
        write: (line) => {
          const msg = JSON.parse(line) as { id?: number; method?: string }
          setImmediate(() => {
            if (msg.method === 'initialize') say({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'scripted', version: '0.1.0' } } })
            else if (msg.method === 'session/new') {
              // The answer and two updates in one read
              say({ id: msg.id, result: { sessionId: 's1', configOptions: [MODEL] } })
              say({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'config_option_update', configOptions: [{ ...MODEL, currentValue: 'b' }] } } })
              say({ method: 'session/update', params: { sessionId: 's1', update: text('hello early') } })
            }
          })
        },
        kill: () => {
          if (ended) return
          ended = true
          setImmediate(() => onExit({ exitCode: 0 }))
        }
      }
    }
    const reg: ExternalReviewer = { id: AGENT_ID, name: 'Scripted', command: process.execPath, args: [] }
    const { m } = managerOf([reg], { spawn: scripted })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })

    await until(() => kinds(id).includes('session.ready'))
    const k = kinds(id)
    expect(k.indexOf('session.started')).toBeLessThan(k.indexOf('config.updated'))
    expect(k.indexOf('session.started')).toBeLessThan(k.indexOf('message.delta'))
    // The live options, as the connection holds them, not the journal's redacted copy
    expect(m.record(id)!.configOptions.map((o) => [o.id, o.currentValue])).toEqual([['model', 'b']])
  })
  it('facts carry the prompt capabilities, the config options and the commands count', async () => {
    const { reg } = registered({
      promptCapabilities: { image: true },
      newSession: { configOptions: [MODEL] },
      turns: [[{ update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'init', description: 'd' }] } }, { stop: 'end_turn' }]]
    })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(m.facts(id)).toMatchObject({ prompt: { image: true, embeddedContext: false }, commandsRev: 0 })
    expect(m.facts(id)!.configOptions).toEqual([MODEL])
    // a copy: the record is not changed through it
    m.facts(id)!.configOptions.pop()
    expect(m.facts(id)!.configOptions).toHaveLength(1)
    await m.send(id, 'go')
    await until(() => m.facts(id)!.commandsRev === 1)
  })

  it('journals an attachment as a placeholder, never its bytes', async () => {
    const { reg, rec } = registered({ promptCapabilities: { image: true }, turns: [[{ stop: 'end_turn' }]] })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    const pic = path.join(root, 'pasted.png')
    const bytes = Buffer.from('PNGBYTES-NOT-FOR-THE-JOURNAL')
    fs.writeFileSync(pic, bytes)
    const doc = path.join(root, 'doc.md')
    await m.send(id, 'see these', { person: true }, [
      { kind: 'link', path: doc },
      { kind: 'image', path: pic, mime: 'image/png' }
    ])
    await until(() => m.record(id)!.lifecycle === 'ready')
    const user = ofKind<{ role: string; text: string }>(id, 'message.delta').find((d) => d.role === 'user')!
    expect(user.text).toBe(`see these\n[resource: ${pathToFileURL(doc).href}]\n[image]`)
    expect(JSON.stringify(journal(id))).not.toContain(bytes.toString('base64'))
    // The agent got the text as the person typed it, then the blocks
    const sent = ins(rec()).find((x) => x.method === 'session/prompt')!.params as { prompt: Array<{ type: string }> }
    expect(sent.prompt.map((b) => b.type)).toEqual(['text', 'resource_link', 'image'])
    expect((sent.prompt[0] as { text?: string }).text).toBe('see these')
  })

  it('a send with an image to a session that is not ready is refused before the image is read', async () => {
    const { reg, rec } = registered({ promptCapabilities: { image: true }, turns: [[{ update: text('busy') }, { waitCancel: true }], [{ stop: 'end_turn' }]] })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'long task')
    await until(() => promptsOf(rec()).length === 1)
    const read = vi.spyOn(fs.promises, 'readFile')
    const refused = (await m.send(id, 'again', { person: true }, [{ kind: 'image', path: path.join(root, 'never-read.png'), mime: 'image/png' }]).then(() => null, (e: unknown) => e)) as (Error & { code?: string }) | null
    expect(refused?.code).toBe('BUSY')
    expect(read).not.toHaveBeenCalled()
    read.mockRestore()
  })

  it('current_mode_update moves the mode option\'s current value', async () => {
    const mode = { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'ask', options: [{ value: 'ask', name: 'Ask' }, { value: 'plan', name: 'Plan' }] }
    const { reg } = registered({
      newSession: { configOptions: [MODEL, mode] },
      turns: [[{ update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } }, { stop: 'end_turn' }]]
    })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'go')
    await until(() => m.facts(id)!.configOptions.find((o) => o.id === 'mode')?.currentValue === 'plan')
    expect(m.record(id)!.configOptions.map((o) => [o.id, o.currentValue])).toEqual([['model', 'a'], ['mode', 'plan']])
  })

  describe('fix round 1', () => {
    it('a send while a stop is in flight is refused, and the stop ends closed', async () => {
      // The cancel inside the stop makes the session ready; a send in that moment must not start a turn
      const { reg, rec } = registered({ sessionCapabilities: { close: true }, turns: [[{ update: text('busy') }, { waitCancel: true }], [{ stop: 'end_turn' }]] })
      const { m } = managerOf([reg])
      const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await m.send(id, 'long task')
      await until(() => promptsOf(rec()).length === 1)
      const during: Array<Promise<unknown>> = []
      m.subscribe((sid, sig) => {
        if (sid === id && sig.type === 'status' && sig.status === 'idle') during.push(m.send(id, 'sneaked in').then((r) => r, (e: unknown) => e))
      })

      expect(await m.stop(id)).toEqual({ via: 'session/close' })
      expect(during).toHaveLength(1)
      const refused = (await during[0]) as Error & { code?: string }
      expect(refused).toBeInstanceOf(Error)
      expect(refused.code).toBe('BUSY')
      expect(promptsOf(rec())).toEqual(['long task'])
      expect(m.record(id)!.lifecycle).toBe('closed')
    })

    it('a create the Host disposes under spawns nothing and writes nothing', async () => {
      const a = scriptedAgent()
      let asked = false
      let release: () => void = () => {}
      const gate = new Promise<void>((r) => (release = r))
      const { m, spawns } = managerOf([a.reg], {
        spawn: a.factory,
        agents: async () => {
          asked = true
          await gate
          return [a.reg]
        }
      })
      const creating = m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false }).then(
        () => null,
        (e: unknown) => e as Error & { code?: string }
      )
      await until(() => asked)
      await m.dispose()
      release()

      const e = await creating
      expect(e).toBeInstanceOf(Error)
      expect(e!.code).toBe('CANCELED')
      expect(spawns).toHaveLength(0)
      expect(m.rows()).toEqual([])
      expect(fs.existsSync(profilePaths(profileDir).acpSessions)).toBe(false)
    })

    it('dispose ends a start in flight and waits for its process to exit', async () => {
      // The agent never answers initialize and takes a moment to end once killed
      const a = scriptedAgent({ pid: 4242, killMs: 300, on: (msg) => (msg.method === 'initialize' ? true : undefined) })
      const { m, spawns } = managerOf([a.reg], { spawn: a.factory })
      const creating = m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false }).then(
        () => null,
        (e: unknown) => e
      )
      await until(() => spawns.length === 1)
      await m.dispose()
      expect(a.procs[0].killed).toBe(true)
      expect(a.procs[0].exitedAt).not.toBeNull()
      expect(await creating).toBeInstanceOf(Error)
    })

    it('a session reads as ended only once its last lines are written', async () => {
      const seen = new Map<string, string[]>()
      const watch = (m: AcpSessionManager): void => {
        m.subscribe((sid, sig) => {
          if (sig.type === 'ended' && !seen.has(sid)) seen.set(sid, kinds(sid))
        })
      }
      // An exit mid-turn
      const exits = registered({ turns: [[{ update: text('half way') }, { sleepMs: 100 }, { exit: 3 }]] })
      const one = managerOf([exits.reg])
      watch(one.m)
      const a = await one.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await one.m.send(a.id, 'go')
      await until(() => seen.has(a.id))
      expect(seen.get(a.id)).toEqual(expect.arrayContaining(['transport.disconnected', 'turn.finished']))

      // A protocol violation
      const breaks = registered({ turns: [[{ update: text('about to break') }, { oversizeChars: JSONRPC_LINE_MAX_CHARS + 10 }, { sleepMs: 60_000 }]] })
      const two = managerOf([breaks.reg])
      watch(two.m)
      const b = await two.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await two.m.send(b.id, 'go')
      await until(() => seen.has(b.id))
      expect(seen.get(b.id)).toEqual(expect.arrayContaining(['error', 'turn.finished']))

      // A start that fails
      const signIn = registered({ turns: [], newSession: { error: { code: -32000, message: 'Authentication required' } } })
      const three = managerOf([signIn.reg])
      watch(three.m)
      await errorOf(three.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false }))
      const [failed] = three.m.rows()
      expect(seen.get(failed.id)).toEqual(expect.arrayContaining(['error']))
    })

    it('the binding keeps the agent’s name and version redacted and capped', async () => {
      const { reg } = registered({ turns: [], agentInfo: { name: 'fake apiKey: sk-abc123', version: '9'.repeat(400) } })
      const { m } = managerOf([reg])
      const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      const b = m.record(id)!.binding
      expect(b.agentName).toContain('fake')
      expect(b.agentName).not.toContain('sk-abc123')
      expect(b.agentVersion!.length).toBeLessThanOrEqual(100)
      expect(fs.readFileSync(path.join(profilePaths(profileDir).acpSessions, 'registry.json'), 'utf8')).not.toContain('sk-abc123')
    })

    it('a prompt that fails on a live connection ends the turn with an error and leaves the session ready', async () => {
      let prompts = 0
      const a = scriptedAgent({ on: (msg) => (msg.method === 'session/prompt' && ++prompts === 1 ? 'throw' : undefined) })
      const { m } = managerOf([a.reg], { spawn: a.factory })
      const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      expect(await m.send(id, 'first')).toEqual({ sent: true })
      await until(() => ofKind(id, 'turn.finished').length === 1)
      await until(() => m.record(id)!.lifecycle !== 'running', 3_000).catch(() => undefined)
      expect(m.record(id)!.lifecycle).toBe('ready')
      expect(m.turnOf(id)).toMatchObject({ alive: true, status: 'idle' })
      expect(m.turnOf(id)!.error).toContain('pipe to the agent is closed')
      expect(ofKind<{ stopReason: string }>(id, 'turn.finished')[0].stopReason).toBe('error')
      expect(ofKind<{ code: string }>(id, 'error').map((p) => p.code)).toEqual(['PROTOCOL_ERROR'])
      // The next turn runs
      await m.send(id, 'second')
      await until(() => ofKind(id, 'turn.finished').length === 2 && m.record(id)!.lifecycle === 'ready')
    })

    it('an agent that ends only after the kill grace is still seen to exit', async () => {
      // As a POSIX agent that ignores SIGTERM ends at the SIGKILL, GROUP_KILL_GRACE_MS after the kill
      const a = scriptedAgent({ killMs: GROUP_KILL_GRACE_MS + 500, on: (msg) => (msg.method === 'session/prompt' ? true : undefined) })
      const { m } = managerOf([a.reg], { spawn: a.factory, timeouts: { cancelMs: 300 } })
      const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await m.send(id, 'hang')
      expect(await m.cancel(id)).toEqual({ outcome: 'unconfirmed' })
      expect(m.record(id)).toMatchObject({ lifecycle: 'unknown', exitObserved: true })
    })

    it('start leaves the sessions this manager runs as they are', async () => {
      const a = scriptedAgent()
      const { m } = managerOf([a.reg], { spawn: a.factory })
      const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await m.start()
      expect(m.record(id)!.lifecycle).toBe('ready')
      expect((await onDisk(id))?.lifecycle).toBe('ready')
      expect(ofKind<{ reason: string }>(id, 'session.state').filter((p) => p.reason === 'host-restart')).toEqual([])
      await m.send(id, 'still here')
      await until(() => ofKind(id, 'turn.finished').length === 1)
    })

    it('a crash keeps the end of what the agent said, redacted', async () => {
      const said = `${'noise '.repeat(1_500)}apiKey: sk-abc123 THE REAL CAUSE`
      // At start: the error the create rejects with and the journal keeps
      const early = scriptedAgent({
        pid: 4242,
        on: (msg, _say, exit) => {
          if (msg.method !== 'initialize') return undefined
          setImmediate(() => exit({ exitCode: 1, stderrTail: said }))
          return true
        }
      })
      const one = managerOf([early.reg], { spawn: early.factory })
      const e = await errorOf(one.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false }))
      expect(e.code).toBe('PROVIDER_CRASH')
      expect(e.message).toContain('THE REAL CAUSE')
      expect(e.message).toContain('exited with code 1')
      expect(e.message).not.toContain('sk-abc123')
      expect(e.message.length).toBeLessThanOrEqual(TOOL_TEXT_MAX)
      const [row] = one.m.rows()
      expect(ofKind<{ message: string }>(row.id, 'error')[0].message).toContain('THE REAL CAUSE')

      // Mid-turn: the log line of the agent's last words
      const late = scriptedAgent({
        pid: 4243,
        on: (msg, _say, exit) => {
          if (msg.method !== 'session/prompt') return undefined
          setImmediate(() => exit({ exitCode: 2, stderrTail: said }))
          return true
        }
      })
      const two = managerOf([late.reg], { spawn: late.factory })
      const { id } = await two.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await two.m.send(id, 'go')
      await until(() => two.m.record(id)!.lifecycle === 'disconnected')
      const words = two.logs.find((l) => l.startsWith(`acp session ${id} wrote: `))
      expect(words).toContain('THE REAL CAUSE')
      expect(words).not.toContain('sk-abc123')
    })
  })
})

// S5 Task 8: an ACP session's permission requests reach Astera's approval cards (the gate), its yolo/manual setting and
// its unattended policy; the lifecycle reads awaitingApproval while a card is open.
describe('permissions through the approval cards', () => {
  const OPTIONS = [
    { optionId: 'allow-1', kind: 'allow_once', name: 'Allow' },
    { optionId: 'always-1', kind: 'allow_always', name: 'Always allow' },
    { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' }
  ]
  const PERM = { toolCall: { toolCallId: 't1', title: 'Edit a.txt', kind: 'edit' }, options: OPTIONS }
  /** What the agent was answered to its request `id`, in the order it heard them. */
  const answersTo = (r: Rec, id: string): unknown[] => r.filter((x) => x.dir === 'answer' && x.msg.id === id).map((x) => (x.msg.result as { outcome: unknown }).outcome)
  const manual = { permissionMode: async () => 'manual' as const }
  const permissionLines = (id: string) => journal(id).filter((e) => e.kind.startsWith('permission.'))

  it('manual opens a card, a person allows once, the agent gets allow_once', async () => {
    // UA-13
    const { reg, rec } = registered({ turns: [[{ update: text('asking') }, { permission: PERM, id: 'perm-a' }, { update: text('edited') }, { stop: 'end_turn' }]] })
    const { m } = managerOf([reg], manual)
    const told: AcpSessionSignal[] = []
    m.subscribe((_sid, sig) => told.push(sig))
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'edit a.txt')
    await until(() => m.record(id)!.lifecycle === 'awaitingApproval')

    const [card] = m.gate.open(id)
    expect(card).toMatchObject({ kind: 'approval', about: { tool: 'edit', lines: ['Edit a.txt'] }, decisions: ['accept', 'acceptForSession', 'decline'] })
    expect(m.gate.prompts()).toEqual([{ sessionId: id, id: card.id, kind: 'approval', tool: 'edit', summary: 'edit: Edit a.txt' }])
    expect(m.turnOf(id)).toEqual({ alive: true, status: 'waiting', error: null, prompt: m.gate.prompts(id)[0] })
    expect(m.rows()[0].state).toBe('waiting')
    expect(told).toContainEqual({ type: 'status', status: 'waiting', prompt: 'permission' })
    expect(answersTo(rec(), 'perm-a')).toEqual([])

    expect(m.gate.answer(id, card.id, { kind: 'approval', decision: 'accept' }, 'person')).toEqual({ answered: true })
    expect(m.record(id)!.lifecycle).toBe('running')
    await until(() => answersTo(rec(), 'perm-a').length === 1)
    expect(answersTo(rec(), 'perm-a')).toEqual([{ outcome: 'selected', optionId: 'allow-1' }])
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    expect(m.turnOf(id)).toMatchObject({ status: 'idle', prompt: null })

    // The turn's lines are flushed before it reads ready (settled in acpSessions.ts); the ready line itself is then
    // buffered, so it is waited for, not read at once (full suite, 2026-12-12)
    await until(() => states(id).length === 6)
    expect(states(id).slice(2)).toEqual(['ready>running', 'running>awaitingApproval', 'awaitingApproval>running', 'running>ready'])
    const [started] = ofKind<{ turnId: string }>(id, 'turn.started')
    expect(permissionLines(id).map((e) => [e.kind, e.turnId])).toEqual([
      ['permission.requested', started.turnId],
      ['permission.resolved', started.turnId]
    ])
    expect(ofKind(id, 'permission.requested')[0]).toMatchObject({ requestId: card.id, toolCallId: 't1', title: 'Edit a.txt', kind: 'edit', options: OPTIONS })
    expect(ofKind(id, 'permission.resolved')).toEqual([{ requestId: card.id, outcome: 'selected', optionId: 'allow-1', by: 'person' }])
  })

  it('a deny answers reject_once and the turn goes on', async () => {
    // UA-13
    const { reg, rec } = registered({ turns: [[{ permission: PERM, id: 'perm-d' }, { update: text('went on') }, { stop: 'end_turn' }]] })
    const { m } = managerOf([reg], manual)
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'edit a.txt')
    await until(() => m.gate.open(id).length === 1)
    expect(m.gate.answer(id, m.gate.open(id)[0].id, { kind: 'approval', decision: 'decline' }, 'person')).toEqual({ answered: true })
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    expect(answersTo(rec(), 'perm-d')).toEqual([{ outcome: 'selected', optionId: 'reject-1' }])
    expect(ofKind<{ stopReason: string }>(id, 'turn.finished')[0].stopReason).toBe('end_turn')
    expect((await m.chatTurns(id, 1))[0]).toMatchObject({ role: 'assistant', text: 'went on' })
  })

  it('yolo answers the allow option at once and opens no card', async () => {
    // UA-15
    const { reg, rec } = registered({ turns: [[{ permission: PERM, id: 'perm-y' }, { stop: 'end_turn' }]] })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'edit a.txt')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    expect(answersTo(rec(), 'perm-y')).toEqual([{ outcome: 'selected', optionId: 'allow-1' }])
    expect(m.gate.open(id)).toEqual([])
    expect(states(id)).not.toContain('running>awaitingApproval')
    expect(ofKind<{ by: string; optionId: string }>(id, 'permission.resolved')).toEqual([expect.objectContaining({ by: 'policy', optionId: 'allow-1' })])
  })

  it('a cancel closes the cards and a later answer to them is not-open', async () => {
    // UA-19: the connection answers the agent cancelled, the gate journals the card closed
    const { reg, rec } = registered({ turns: [[{ permission: PERM, id: 'perm-c' }, { waitCancel: true }]] })
    const { m } = managerOf([reg], manual)
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'edit a.txt')
    await until(() => m.record(id)!.lifecycle === 'awaitingApproval')
    const [card] = m.gate.open(id)

    expect(await m.cancel(id)).toEqual({ outcome: 'confirmed' })
    expect(m.record(id)!.lifecycle).toBe('ready')
    expect(m.gate.open(id)).toEqual([])
    expect(m.gate.answer(id, card.id, { kind: 'approval', decision: 'accept' }, 'person')).toEqual({ answered: false, reason: 'not-open' })
    expect(answersTo(rec(), 'perm-c')).toEqual([{ outcome: 'cancelled' }])
    await until(() => ofKind(id, 'permission.resolved').length === 1 && ofKind(id, 'turn.finished').length === 1)
    expect(ofKind(id, 'permission.resolved')).toEqual([{ requestId: card.id, outcome: 'cancelled', by: 'cancel' }])
    expect(states(id).slice(2)).toEqual(['ready>running', 'running>awaitingApproval', 'awaitingApproval>canceling', 'canceling>ready'])
  })

  it('yolo does not allow a request that arrives while the session is canceling', async () => {
    // Carried from Task 7: a request asked after the cancel is answered cancelled, never by the yolo policy
    const { reg, rec } = registered({ turns: [[{ update: text('busy') }, { waitCancel: true, ignore: true }, { permission: PERM, id: 'perm-late' }, { stop: 'cancelled' }]] })
    const { m } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'long task')
    await until(() => ofKind(id, 'message.delta').length >= 2)
    expect(await m.cancel(id)).toEqual({ outcome: 'confirmed' })
    expect(answersTo(rec(), 'perm-late')).toEqual([{ outcome: 'cancelled' }])
    await until(() => ofKind(id, 'permission.resolved').length === 1)
    expect(ofKind(id, 'permission.resolved')[0]).toMatchObject({ outcome: 'cancelled', by: 'cancel' })
    expect(m.gate.open(id)).toEqual([])
  })

  it('a second request with the same JSON-RPC id while one is open is answered cancelled, and so is the first', async () => {
    // UA-12 (fix round 1 ruling): two answers for one id cannot be told apart, so both requests end cancelled and no card
    // is left waiting for a request the agent no longer waits on
    const { reg, rec } = registered({ turns: [[{ permission: PERM, id: 'dup', duplicate: true }, { update: text('after') }, { stop: 'end_turn' }]] })
    const { m } = managerOf([reg], manual)
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'edit a.txt')
    await until(() => answersTo(rec(), 'dup').length === 2)
    expect(answersTo(rec(), 'dup')).toEqual([{ outcome: 'cancelled' }, { outcome: 'cancelled' }])
    expect(m.gate.open(id)).toEqual([])
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    expect(m.gate.open(id)).toEqual([])
    // The ready line is buffered after the turn's flush (settled in acpSessions.ts): waited for, not read at once
    await until(() => states(id).length === 6)
    expect(states(id).slice(2)).toEqual(['ready>running', 'running>awaitingApproval', 'awaitingApproval>running', 'running>ready'])
    expect(ofKind<{ outcome: string; by: string }>(id, 'permission.resolved').map((p) => [p.outcome, p.by])).toEqual([
      ['cancelled', 'policy'],
      ['cancelled', 'policy']
    ])
  })

  it('a turn that ends with a card open closes it and leaves the session ready', async () => {
    // Carried from Task 7: awaitingApproval never outlives its turn, whether the agent ends it or answers it an error
    const heard: Array<{ id?: number | string; result?: unknown }> = []
    let prompts = 0
    const a = scriptedAgent({
      on: (msg, say) => {
        if (msg.method === undefined && msg.id !== undefined) heard.push(msg as { id: number; result: unknown })
        if (msg.method !== 'session/prompt') return undefined
        const n = ++prompts
        say({ id: 800 + n, method: 'session/request_permission', params: { sessionId: 's1', ...PERM } })
        setTimeout(() => say(n === 1 ? { id: msg.id, result: { stopReason: 'end_turn' } } : { id: msg.id, error: { code: -32603, message: 'the agent fell over' } }), 300)
        return true
      }
    })
    const { m } = managerOf([a.reg], { ...manual, spawn: a.factory })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })

    await m.send(id, 'first')
    await until(() => m.record(id)!.lifecycle === 'awaitingApproval')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    expect(m.gate.open(id)).toEqual([])
    await until(() => heard.some((h) => h.id === 801))
    expect(heard.find((h) => h.id === 801)!.result).toEqual({ outcome: { outcome: 'cancelled' } })

    await m.send(id, 'second')
    await until(() => m.record(id)!.lifecycle === 'awaitingApproval')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 2)
    expect(m.gate.open(id)).toEqual([])
    expect(m.turnOf(id)!.error).toContain('the agent fell over')
    expect(ofKind<{ stopReason: string }>(id, 'turn.finished').map((p) => p.stopReason)).toEqual(['end_turn', 'error'])
    expect(ofKind<{ by: string }>(id, 'permission.resolved').map((p) => p.by)).toEqual(['cancel', 'cancel'])
    // The ready line is buffered after the turn's flush (settled in acpSessions.ts): waited for, not read at once
    await until(() => states(id).length === 10)
    expect(states(id).slice(2)).toEqual([
      'ready>running',
      'running>awaitingApproval',
      'awaitingApproval>running',
      'running>ready',
      'ready>running',
      'running>awaitingApproval',
      'awaitingApproval>running',
      'running>ready'
    ])
  })

  it('a prompt that fails on a live connection while a card is open leaves the session ready', async () => {
    // Carried from Task 7: a non-agent rejection in awaitingApproval reaches a state the table has (running, then ready)
    const real = vi.mocked(openAcpConnection).getMockImplementation()!
    let breakIt: (e: Error) => void = () => {}
    vi.mocked(openAcpConnection).mockImplementationOnce(async (o) => {
      const conn = await real(o)
      const broken: AcpConnection = {
        ...conn,
        prompt: (t) =>
          new Promise((resolve, reject) => {
            breakIt = reject
            conn.prompt(t).then(resolve, reject)
          })
      }
      return broken
    })
    const heard: Array<{ id?: number | string; result?: unknown }> = []
    const a = scriptedAgent({
      on: (msg, say) => {
        if (msg.method === undefined && msg.id !== undefined) heard.push(msg as { id: number; result: unknown })
        if (msg.method !== 'session/prompt') return undefined
        say({ id: 901, method: 'session/request_permission', params: { sessionId: 's1', ...PERM } })
        return true
      }
    })
    const { m } = managerOf([a.reg], { ...manual, spawn: a.factory })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'go')
    await until(() => m.record(id)!.lifecycle === 'awaitingApproval')

    breakIt(new Error('the pipe broke'))
    await until(() => m.record(id)!.lifecycle === 'ready')
    expect(m.gate.open(id)).toEqual([])
    expect(m.turnOf(id)).toMatchObject({ alive: true, status: 'idle', prompt: null })
    expect(m.turnOf(id)!.error).toContain('the pipe broke')
    await until(() => ofKind(id, 'turn.finished').length === 1)
    expect(ofKind<{ stopReason: string }>(id, 'turn.finished')[0].stopReason).toBe('error')
    await until(() => heard.some((h) => h.id === 901))
    expect(heard.find((h) => h.id === 901)!.result).toEqual({ outcome: { outcome: 'cancelled' } })
    // The ready line is buffered after the turn's flush (settled in acpSessions.ts): waited for, not read at once
    await until(() => states(id).length === 6)
    expect(states(id).slice(2)).toEqual(['ready>running', 'running>awaitingApproval', 'awaitingApproval>running', 'running>ready'])
  })

  it('a request outside a turn is refused with reject_once, in manual and in yolo', async () => {
    // Carried from Tasks 3 and 7, and the fix round 1 ruling: a request no turn waits for (as one that comes with an
    // open's answer, while the session starts or recovers) has no legitimate use in ACP v1. It opens no card, is never
    // allowed, not even by yolo, and neither throws nor hangs
    const run = async (over: Partial<AcpSessionDeps>): Promise<{ answer: unknown; m: AcpSessionManager; id: string }> => {
      const heard: Array<{ id?: number | string; result?: unknown }> = []
      const a = scriptedAgent({
        on: (msg, say) => {
          if (msg.method === undefined && msg.id !== undefined) heard.push(msg as { id: number; result: unknown })
          if (msg.method !== 'session/prompt') return undefined
          say({ id: msg.id, result: { stopReason: 'end_turn' } })
          // After the turn is over
          setTimeout(() => say({ id: 902, method: 'session/request_permission', params: { sessionId: 's1', ...PERM } }), 300)
          return true
        }
      })
      const { m } = managerOf([a.reg], { ...over, spawn: a.factory })
      const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await m.send(id, 'go')
      await until(() => heard.some((h) => h.id === 902))
      return { answer: heard.find((h) => h.id === 902)!.result, m, id }
    }
    const refused = await run(manual)
    expect(refused.answer).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-1' } })
    expect(refused.m.gate.open(refused.id)).toEqual([])
    expect(refused.m.record(refused.id)!.lifecycle).toBe('ready')
    await until(() => ofKind(refused.id, 'permission.resolved').length === 1)
    expect(ofKind(refused.id, 'permission.resolved')[0]).toMatchObject({ outcome: 'selected', optionId: 'reject-1', by: 'policy' })
    expect(states(refused.id)).not.toContain('running>awaitingApproval')

    const yolo = await run({})
    expect(yolo.answer).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-1' } })
    expect(yolo.m.gate.open(yolo.id)).toEqual([])
    await until(() => ofKind(yolo.id, 'permission.resolved').length === 1)
    expect(ofKind(yolo.id, 'permission.resolved')[0]).toMatchObject({ outcome: 'selected', optionId: 'reject-1', by: 'policy' })
  })

  it('yolo refuses a late request from a turn the person cancelled', async () => {
    // Fix round 1 ruling: after a confirmed cancel, the cancelled turn's tool asking late is never allowed
    const heard: Array<{ id?: number | string; result?: unknown }> = []
    let promptId: number | undefined
    const a = scriptedAgent({
      on: (msg, say) => {
        if (msg.method === undefined && msg.id !== undefined) heard.push(msg as { id: number; result: unknown })
        if (msg.method === 'session/prompt') {
          promptId = msg.id
          return true
        }
        if (msg.method === 'session/cancel') {
          setImmediate(() => say({ id: promptId, result: { stopReason: 'cancelled' } }))
          setTimeout(() => say({ id: 903, method: 'session/request_permission', params: { sessionId: 's1', ...PERM } }), 300)
          return true
        }
        return undefined
      }
    })
    const { m } = managerOf([a.reg], { spawn: a.factory })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'long task')
    expect(await m.cancel(id)).toEqual({ outcome: 'confirmed' })
    expect(m.record(id)!.lifecycle).toBe('ready')
    await until(() => heard.some((h) => h.id === 903))
    expect(heard.find((h) => h.id === 903)!.result).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-1' } })
    expect(m.gate.open(id)).toEqual([])
    await until(() => ofKind(id, 'permission.resolved').length === 1)
    expect(ofKind(id, 'permission.resolved')[0]).toMatchObject({ outcome: 'selected', optionId: 'reject-1', by: 'policy' })
    expect(m.record(id)!.lifecycle).toBe('ready')
  })

  // Release step 5, Task 7a: the start form's "권한 확인 없이 실행" is the session's own choice. Given, it decides every
  // request within a turn, whatever the app-wide mode says (and without reading it); a tick answers allow_once alone
  describe("the session's own permission choice", () => {
    it('a tick allows at once under the app-wide manual mode, with no card, and needs no settings file', async () => {
      for (const over of [manual, { permissionMode: async (): Promise<'yolo' | 'manual'> => Promise.reject(new Error('app-settings.json is damaged')) }]) {
        const { reg, rec } = registered({ turns: [[{ permission: PERM, id: 'perm-t' }, { stop: 'end_turn' }]] })
        const { m } = managerOf([reg], over)
        const { id } = await m.create({ agentId: AGENT_ID, cwd, bypassPermissions: true }, { callerBoxed: false })
        expect(m.record(id)).toMatchObject({ bypass: true })
        await m.send(id, 'edit a.txt')
        await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
        expect(answersTo(rec(), 'perm-t')).toEqual([{ outcome: 'selected', optionId: 'allow-1' }])
        expect(m.gate.open(id)).toEqual([])
        expect(states(id)).not.toContain('running>awaitingApproval')
        expect(ofKind(id, 'permission.resolved')).toEqual([expect.objectContaining({ outcome: 'selected', optionId: 'allow-1', by: 'policy' })])
      }
    })

    it('the row says skipsChecks for its own bypass, or for none under the app-wide bypass; not for a bypass of false', async () => {
      const mk = async (over: object, bypassPermissions?: boolean) => {
        const { reg } = registered({ turns: [] })
        const { m } = managerOf([reg], over)
        const created = await m.create({ agentId: AGENT_ID, cwd, ...(bypassPermissions !== undefined ? { bypassPermissions } : {}) }, { callerBoxed: false })
        const listed = (await m.listRows()).find((r) => r.id === created.id)!
        return { created, listed }
      }
      const own = await mk(manual, true)
      expect([own.created.skipsChecks, own.listed.skipsChecks]).toEqual([true, true])
      const off = await mk({ permissionMode: async () => 'yolo' as const }, false)
      expect(off.created).not.toHaveProperty('skipsChecks')
      expect(off.listed).not.toHaveProperty('skipsChecks')
      const app = await mk({ permissionMode: async () => 'yolo' as const })
      // The row a create answers reads no setting; the list settles a chat with no choice of its own
      expect(app.created).not.toHaveProperty('skipsChecks')
      expect(app.listed.skipsChecks).toBe(true)
      const appManual = await mk(manual)
      expect(appManual.listed).not.toHaveProperty('skipsChecks')
      // An unreadable settings file is answered as manual, so none is claimed
      const broken = await mk({ permissionMode: async (): Promise<'yolo' | 'manual'> => Promise.reject(new Error('damaged')) })
      expect(broken.listed).not.toHaveProperty('skipsChecks')
    })

    it('reads the app-wide mode once for a whole list', async () => {
      let reads = 0
      const { reg } = registered({ turns: [] })
      const { m } = managerOf([reg], { permissionMode: async () => (reads++, 'yolo' as const) })
      await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      reads = 0
      expect((await m.listRows()).filter((r) => r.skipsChecks === true)).toHaveLength(2)
      expect(reads).toBe(1)
    })

    it('an untick opens a card under the app-wide yolo mode', async () => {
      const { reg, rec } = registered({ turns: [[{ permission: PERM, id: 'perm-u' }, { stop: 'end_turn' }]] })
      const { m } = managerOf([reg])
      const { id } = await m.create({ agentId: AGENT_ID, cwd, bypassPermissions: false }, { callerBoxed: false })
      expect(m.record(id)).toMatchObject({ bypass: false })
      await m.send(id, 'edit a.txt')
      await until(() => m.record(id)!.lifecycle === 'awaitingApproval')
      const [card] = m.gate.open(id)
      expect(card).toMatchObject({ kind: 'approval', decisions: ['accept', 'acceptForSession', 'decline'] })
      expect(answersTo(rec(), 'perm-u')).toEqual([])
      expect(m.gate.answer(id, card.id, { kind: 'approval', decision: 'decline' }, 'person')).toEqual({ answered: true })
      await until(() => answersTo(rec(), 'perm-u').length === 1)
      expect(answersTo(rec(), 'perm-u')).toEqual([{ outcome: 'selected', optionId: 'reject-1' }])
    })

    it('a tick never answers allow_always: with only that offered a card opens for the person', async () => {
      const ALWAYS_ONLY = { ...PERM, options: OPTIONS.filter((o) => o.kind !== 'allow_once') }
      const { reg, rec } = registered({ turns: [[{ permission: ALWAYS_ONLY, id: 'perm-a' }, { stop: 'end_turn' }]] })
      const { m } = managerOf([reg], manual)
      const { id } = await m.create({ agentId: AGENT_ID, cwd, bypassPermissions: true }, { callerBoxed: false })
      await m.send(id, 'edit a.txt')
      await until(() => m.record(id)!.lifecycle === 'awaitingApproval')
      expect(m.gate.open(id)[0]).toMatchObject({ decisions: ['acceptForSession', 'decline'] })
      expect(answersTo(rec(), 'perm-a')).toEqual([])
    })

    it('a request outside a turn is still refused under a tick', async () => {
      const heard: Array<{ id?: number | string; result?: unknown }> = []
      const a = scriptedAgent({
        on: (msg, say) => {
          if (msg.method === undefined && msg.id !== undefined) heard.push(msg as { id: number; result: unknown })
          if (msg.method !== 'session/prompt') return undefined
          say({ id: msg.id, result: { stopReason: 'end_turn' } })
          setTimeout(() => say({ id: 904, method: 'session/request_permission', params: { sessionId: 's1', ...PERM } }), 300)
          return true
        }
      })
      const { m } = managerOf([a.reg], { ...manual, spawn: a.factory })
      const { id } = await m.create({ agentId: AGENT_ID, cwd, bypassPermissions: true }, { callerBoxed: false })
      await m.send(id, 'go')
      await until(() => heard.some((h) => h.id === 904))
      expect(heard.find((h) => h.id === 904)!.result).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-1' } })
      expect(m.gate.open(id)).toEqual([])
      await until(() => ofKind(id, 'permission.resolved').length === 1)
      expect(ofKind(id, 'permission.resolved')[0]).toMatchObject({ outcome: 'selected', optionId: 'reject-1', by: 'policy' })
    })
  })
})

// Custom agents Task 6: no registered agent's program runs, `--version` included, before the launch gate answers that a
// person confirmed its exact command, args and env and that every secret it needs is stored; the registration's env goes
// over agentChildEnv's and under Astera's own, and its values reach neither the record nor the journal.
describe('the launch gate', () => {
  const SECRET = 'sk-test-12345678'
  const MINE: ExternalReviewer['env'] = [
    { name: 'MY_REGION', secret: false, value: 'ap-northeast-2' },
    { name: 'MY_API_KEY', secret: true }
  ]

  it('refuses an untrusted chat with AGENT_UNTRUSTED and spawns nothing, not even --version', async () => {
    // OpenCode, so a create on a past conversation reaches the spawn path too (nothing here runs it)
    const reg: ExternalReviewer = { id: AGENT_ID, name: 'My Agent', command: 'opencode', args: ['acp'], preset: 'opencode' }
    const g = hostGate(async () => [reg])
    // The store's key exists already, so nothing is marked as confirmed on this first check
    await g.trust.confirm([])
    const checkVersion = vi.fn(async () => null)
    const spawn = neverSpawn()
    const { m, spawns } = managerOf([reg], { spawn, launch: g.launch, checkVersion })
    await expect(m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })).rejects.toMatchObject({ code: 'AGENT_UNTRUSTED', agent: 'My Agent' })
    // A create on a past conversation is refused the same way
    await expect(m.create({ agentId: AGENT_ID, cwd, conversation: { id: 'ses_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3', store: 'opencode-v2' } }, { callerBoxed: false })).rejects.toMatchObject({
      code: 'AGENT_UNTRUSTED'
    })
    expect(spawns).toHaveLength(0)
    expect(spawn).not.toHaveBeenCalled()
    expect(checkVersion).not.toHaveBeenCalled()
    expect(m.rows()).toEqual([])
    expect(await readAcpRegistry(profileDir)).toEqual([])
  })

  it('a gate that fails stops the start too: it is never read as an answer', async () => {
    const a = scriptedAgent()
    const checkVersion = vi.fn(async () => null)
    const broken: LaunchGate = {
      check: async () => {
        throw new Error('the gate broke')
      }
    }
    const { m, spawns } = managerOf([a.reg], { spawn: a.factory, launch: broken, checkVersion })
    await expect(m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })).rejects.toThrow('the gate broke')
    expect(spawns).toHaveLength(0)
    expect(checkVersion).not.toHaveBeenCalled()
  })

  it('adds the registration env after agentChildEnv and before the model profile, over a hidden name', async () => {
    // The base env from d.env(cwd) has no MY_API_KEY (Credentials hid it) and a MY_REGION of its own; the gate answers both
    const a = scriptedAgent()
    const versionEnvs: NodeJS.ProcessEnv[] = []
    const asked: Array<LaunchContext | undefined> = []
    const launch: LaunchGate = {
      check: async (_r, ctx) => {
        asked.push(ctx)
        return { ok: true, env: { MY_REGION: 'ap-northeast-2', MY_API_KEY: SECRET }, secretNames: ['MY_API_KEY'] }
      }
    }
    const { m, spawns } = managerOf([a.reg], {
      spawn: a.factory,
      launch,
      env: () => ({ PATH: process.env.PATH, MY_REGION: 'from-the-host' }),
      checkVersion: async (_r, env) => {
        versionEnvs.push(env)
        return null
      }
    })
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    const spawnedEnv = spawns[0].opts.env!
    expect(spawnedEnv.MY_API_KEY).toBe(SECRET)
    expect(spawnedEnv.MY_REGION).toBe('ap-northeast-2')
    expect(spawnedEnv.NO_BROWSER).toBe('true')
    expect(versionEnvs[0].MY_API_KEY).toBe(SECRET)
    expect(versionEnvs[0].MY_REGION).toBe('ap-northeast-2')
    // Asked once for the one start, with the id the session gets (ruling R16)
    expect(asked).toEqual([{ sessionId: row.id }])
    await m.stop(row.id)
  })

  it('opens a chat with Pi through the adapter, the fake agent in its place', async () => {
    const { f, rec } = registered({ turns: [] })
    usePiAdapter({ script: f.args[0], dir: path.join(profileDir, 'agent-terminals') })
    try {
      const command = path.join(profileDir, 'pi')
      const reg: ExternalReviewer = { id: AGENT_ID, name: 'Pi', command, args: ['acp'], preset: 'pi' }
      const { m, spawns } = managerOf([reg], { spawn: (file, args, o) => nodeProcFactory(file, [...args, ...f.args.slice(1)], o), checkVersion: async () => null })
      const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      expect(spawns[0]).toMatchObject({ file: process.execPath, args: [f.args[0]], opts: { env: { ELECTRON_RUN_AS_NODE: '1', PI_ACP_PI_COMMAND: command, ASTERA_PI_ASK: 'acp' } } })
      expect(methods(rec())).toContain('session/new')
      await m.stop(row.id)
    } finally {
      usePiAdapter(null)
    }
  })

  it('keeps env and secret values out of the binding and the journal', async () => {
    let given = ''
    const a = scriptedAgent({
      on: (msg, say) => {
        if (msg.method !== 'session/prompt') return undefined
        // The fake agent echoes the value it was handed
        setImmediate(() => {
          say({ method: 'session/update', params: { sessionId: 's1', update: text(`my key is ${given}`) } })
          say({ id: msg.id, result: { stopReason: 'end_turn' } })
        })
        return true
      }
    })
    const reg: ExternalReviewer = { ...a.reg, name: 'My Agent', env: MINE }
    const g = hostGate(async () => [reg])
    await g.trust.confirm([reg])
    await g.secrets.put([{ id: reg.id, name: 'MY_API_KEY', value: SECRET }])
    const { m, spawns } = managerOf([reg], { spawn: a.factory, launch: g.launch })
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    given = String(spawns[0].opts.env?.MY_API_KEY)
    expect(given).toBe(SECRET)
    expect(spawns[0].opts.env?.MY_REGION).toBe('ap-northeast-2')
    expect(await m.send(row.id, 'what is your key?')).toEqual({ sent: true })
    await until(() => ofKind(row.id, 'turn.finished').length === 1)
    await m.stop(row.id)
    const saved = (await onDisk(row.id))!
    expect(JSON.stringify(saved.binding)).not.toContain('MY_API_KEY')
    expect(JSON.stringify(saved)).not.toContain(SECRET)
    expect(fs.readFileSync(path.join(profilePaths(profileDir).acpSessions, 'registry.json'), 'utf8')).not.toContain(SECRET)
    const journalText = ['events.1.jsonl', 'events.jsonl']
      .map((n) => path.join(journalDir(row.id), n))
      .filter((f) => fs.existsSync(f))
      .map((f) => fs.readFileSync(f, 'utf8'))
      .join('')
    expect(journalText).toContain('my key is [redacted]')
    expect(journalText).not.toContain(SECRET)
    expect(JSON.stringify(await m.conversation(row.id))).not.toContain(SECRET)
  })

  it('a headless Host marks existing registrations on first start (no app)', async () => {
    // A fresh agent store and an app-settings.json with one registration: the Host's gate over the file, as index.ts builds it
    const { reg } = registered({ turns: [] })
    const settings = path.join(profileDir, 'app-settings.json')
    fs.writeFileSync(settings, JSON.stringify({ externalReviewers: [reg] }))
    expect(fs.existsSync(profilePaths(profileDir).agentSecrets)).toBe(false)
    const regs = async (): Promise<ExternalReviewer[]> => (await readReviewerSettings(settings)).reviewers
    const store = agentSecretStore(profileDir)
    const launch = createLaunchGate({ actor: 'host', registrations: regs, trust: agentTrust(store), secrets: agentSecrets(store) })
    const { m, spawns } = managerOf([], { agents: regs, launch })
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(row.lifecycle).toBe('ready')
    expect(spawns).toHaveLength(1)
    // Only what was there at the first start: a registration added later waits for a person
    const later: ExternalReviewer = { ...reg, id: 'ext_0000beef', name: 'Later Agent' }
    fs.writeFileSync(settings, JSON.stringify({ externalReviewers: [reg, later] }))
    await expect(m.create({ agentId: later.id, cwd }, { callerBoxed: false })).rejects.toMatchObject({ code: 'AGENT_UNTRUSTED', agent: 'Later Agent' })
    expect(spawns).toHaveLength(1)
    await m.stop(row.id)
  })
})

// S5 Task 10: native resume (session/resume, else session/load) only with the binding the session was started with, and
// a checkpoint restart (a new session briefed from the journal) when it may not be resumed.
describe('resume and checkpoint restart', () => {
  const RESUMING = { sessionCapabilities: { resume: true } }
  const OPTIONS = [
    { optionId: 'allow-1', kind: 'allow_once', name: 'Allow' },
    { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' }
  ]
  const PERM = { toolCall: { toolCallId: 't9', title: 'Edit b.txt', kind: 'edit' }, options: OPTIONS }
  const answersTo = (r: Rec, id: string): unknown[] => r.filter((x) => x.dir === 'answer' && x.msg.id === id).map((x) => (x.msg.result as { outcome: unknown }).outcome)
  /** The fake's scenario rewritten in place: the next agent process it starts reads the new one. */
  const rewrite = (f: { args: string[] }, s: FakeScenario): void => fs.writeFileSync(f.args[1], JSON.stringify(s))
  /** The session's agent ends on its own between turns: disconnected, as a crash or a closed laptop leaves it. */
  async function lose(m: AcpSessionManager, spawns: Array<{ proc: ProcLike }>, id: string): Promise<void> {
    process.kill(spawns.at(-1)!.proc.pid)
    await until(() => m.record(id)!.lifecycle === 'disconnected')
  }
  const turnsOf = async (m: AcpSessionManager, id: string): Promise<Array<[string, string]>> =>
    (await m.conversation(id))!.turns.map((t) => [t.role, t.parts.map((p) => (p.kind === 'text' ? p.text : `[${p.kind}]`)).join('')])
  const refusal = async (p: Promise<unknown>): Promise<Error & { code?: string; field?: string; agent?: string }> => (await errorOf(p)) as Error & { field?: string }
  const MISMATCH = (field: string): string =>
    `the session was started with another ${field}; native resume is refused. Use sessions resume --checkpoint for a new session from this one's record`

  it('commandsRev never goes back across a resume onto a new connection', async () => {
    const list = { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'init', description: 'd' }] }
    const { reg } = registered({ ...RESUMING, turns: [[{ update: list }, { stop: 'end_turn' }]] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'first')
    await until(() => m.facts(id)!.commandsRev === 1 && m.record(id)!.lifecycle === 'ready')
    await lose(m, spawns, id)
    expect(m.facts(id)!.commandsRev).toBe(1)
    await m.resume(id, { checkpoint: false }, { callerBoxed: false })
    expect(m.facts(id)!.commandsRev).toBe(1)
    await m.send(id, 'second')
    await until(() => m.facts(id)!.commandsRev === 2)
  })

  it('resume uses session/resume when offered and comes back ready at generation 2', async () => {
    // UA-21
    const { reg, rec } = registered({ ...RESUMING, loadSession: true, turns: [[{ update: text('reply') }, { stop: 'end_turn' }]] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd, title: 'Kept' }, { callerBoxed: false })
    await m.send(id, 'first')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    const told: AcpSessionSignal[] = []
    m.subscribe((sid, sig) => sid === id && told.push(sig))
    await lose(m, spawns, id)
    const before = ins(rec()).length

    const row = await m.resume(id, { checkpoint: false }, { callerBoxed: false })
    expect(row).toMatchObject({ id, lifecycle: 'ready', alive: true, title: 'Kept' })
    expect(row.restartOf).toBeUndefined()
    expect(spawns).toHaveLength(2)
    const second = ins(rec()).slice(before)
    expect(second.map((x) => x.method)).toEqual(['initialize', 'session/resume'])
    expect(second[1].params).toEqual({ sessionId: 'p1', cwd, mcpServers: [] })
    expect(m.record(id)).toMatchObject({ lifecycle: 'ready', generation: 2, binding: { providerSessionId: 'p1', agentName: 'fake-v1', agentVersion: '1.0.0' } })
    expect(await onDisk(id)).toMatchObject({ lifecycle: 'ready', generation: 2 })
    expect(m.facts(id)).toMatchObject({ lifecycle: 'ready', resume: true, load: true })
    expect(states(id).slice(-2)).toEqual(['disconnected>recovering', 'recovering>ready'])
    expect(told.map((x) => (x.type === 'ended' ? 'ended' : x.status))).toEqual(['ended', 'idle'])

    // The recovering state is the old generation's last line; the new one's lines number from 1 again
    const all = journal(id)
    expect(all.find((e) => e.kind === 'session.state' && (e.payload as { to: string }).to === 'recovering')!.generation).toBe(1)
    const gen2 = all.filter((e) => e.generation === 2)
    expect(gen2.map((e) => e.sequence)).toEqual(gen2.map((_, i) => i + 1))
    expect(gen2.map((e) => e.kind)).toEqual(['session.started', 'transport.reconnected', 'session.state', 'session.ready'])
    expect(ofKind(id, 'transport.reconnected')).toEqual([{ generation: 2, via: 'session/resume' }])
    expect(ofKind<{ generation: number }>(id, 'session.started').map((p) => p.generation)).toEqual([1, 2])
    expect(new Set(all.map((e) => e.eventId)).size).toBe(all.length)

    // The conversation goes on in the same session
    await m.send(id, 'second')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 2)
    expect(promptsOf(rec())).toEqual(['first', 'second'])
    expect(await turnsOf(m, id)).toEqual([
      ['user', 'first'],
      ['assistant', 'reply'],
      ['user', 'second'],
      ['assistant', 'reply']
    ])
  })

  it('options are on disk redacted, and after a Host restart and a resume they are set by the values the agent offers', async () => {
    const said = (n: string): string => `OPENAI_API_KEY: sk-abc${n}`
    const set: unknown[] = []
    const optionsNow = (v: string) => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: v, options: [{ value: said('1'), name: 'One' }, { value: said('2'), name: 'Two' }] }]
    const { factory, reg } = scriptedAgent({
      on: (msg, say) => {
        const answer = (result: object): true => {
          setImmediate(() => say({ id: msg.id, result }))
          return true
        }
        if (msg.method === 'initialize') return answer({ protocolVersion: 1, agentCapabilities: RESUMING, agentInfo: { name: 'scripted', version: '0.1.0' } })
        if (msg.method === 'session/new') return answer({ sessionId: 's1', configOptions: optionsNow(said('1')) })
        if (msg.method === 'session/resume') return answer({ configOptions: optionsNow(said('1')) })
        if (msg.method === 'session/set_config_option') {
          set.push(msg.params!.value)
          return answer({ configOptions: optionsNow(String(msg.params!.value)) })
        }
        return undefined
      }
    })
    const first = managerOf([reg], { spawn: factory })
    const { id } = await first.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    const text = (): string => fs.readFileSync(path.join(profilePaths(profileDir).acpSessions, 'registry.json'), 'utf8')
    expect(first.m.facts(id)!.configOptions[0].currentValue).toBe(said('1'))
    expect((await onDisk(id))!.configOptions[0]).toMatchObject({ id: 'model', currentValue: 'OPENAI_API_KEY: [redacted]' })
    await first.m.dispose()
    expect(text()).not.toContain('sk-abc')

    const next = managerOf([reg], { spawn: factory })
    await next.m.start()
    await next.m.resume(id, { checkpoint: false }, { callerBoxed: false })
    expect(next.m.facts(id)!.configOptions[0].currentValue).toBe(said('1'))
    await next.m.setOption(id, 'model', said('2'))
    expect(set).toEqual([said('2')])
    expect(next.m.facts(id)!.configOptions[0].currentValue).toBe(said('2'))
    await next.m.dispose()
    expect(text()).not.toContain('sk-abc')
  })

  it('a Host start redacts the options an older version left on disk, of a session it changes in no other way', async () => {
    const { reg } = registered({ turns: [] })
    const first = managerOf([reg])
    const { id } = await first.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await first.m.stop(id)
    await first.m.dispose()
    const at = path.join(profilePaths(profileDir).acpSessions, 'registry.json')
    const kept = JSON.parse(fs.readFileSync(at, 'utf8')) as { sessions: AcpSessionRecord[] }
    kept.sessions[0].configOptions = [{ id: 'model', name: 'Model', type: 'select', currentValue: 'OPENAI_API_KEY: sk-abc123', options: [] }]
    fs.writeFileSync(at, JSON.stringify(kept))
    const next = managerOf([reg])
    await next.m.start()
    expect(fs.readFileSync(at, 'utf8')).not.toContain('sk-abc123')
    expect(await onDisk(id)).toMatchObject({ lifecycle: 'closed', configOptions: [{ id: 'model', currentValue: 'OPENAI_API_KEY: [redacted]' }] })
  })

  it('a session a Host restart left disconnected is resumed by the next Host, its journal going on at generation 2', async () => {
    // The usual way back: the Host that ran the agent is gone, the next one maps the record and resumes it on request
    const { reg, rec } = registered({ ...RESUMING, turns: [[{ update: text('reply') }, { stop: 'end_turn' }]] })
    const first = managerOf([reg])
    const { id } = await first.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await first.m.send(id, 'first')
    await until(() => first.m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    await first.m.dispose()
    const next = managerOf([reg])
    await next.m.start()
    expect(next.m.record(id)!.lifecycle).toBe('disconnected')

    expect(await next.m.resume(id, { checkpoint: false }, { callerBoxed: false })).toMatchObject({ lifecycle: 'ready', alive: true })
    expect(next.spawns).toHaveLength(1)
    const all = journal(id)
    expect(new Set(all.map((e) => e.eventId)).size).toBe(all.length)
    const gen2 = all.filter((e) => e.generation === 2)
    expect(gen2.map((e) => e.sequence)).toEqual(gen2.map((_, i) => i + 1))
    expect(states(id).slice(-3)).toEqual(['ready>disconnected', 'disconnected>recovering', 'recovering>ready'])
    expect(await turnsOf(next.m, id)).toEqual([
      ['user', 'first'],
      ['assistant', 'reply']
    ])
    await next.m.send(id, 'second')
    await until(() => next.m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 2)
    expect(promptsOf(rec())).toEqual(['first', 'second'])
  })

  it('resume from unknown reconciles through recovering', async () => {
    // Unknown→Recovering (the plan's ruling edge): a cancel that did not land, then the person's resume
    const { reg, rec } = registered({ ...RESUMING, turns: [[{ update: text('ignoring you') }, { waitCancel: true, ignore: true }, { sleepMs: 60_000 }]] })
    const { m, spawns } = managerOf([reg], { timeouts: { cancelMs: 300 } })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'long task')
    await until(() => ofKind(id, 'message.delta').length >= 2)
    expect(await m.cancel(id)).toEqual({ outcome: 'unconfirmed' })
    expect(m.record(id)!.lifecycle).toBe('unknown')
    const before = ins(rec()).length

    expect(await m.resume(id, { checkpoint: false }, { callerBoxed: false })).toMatchObject({ lifecycle: 'ready', alive: true })
    expect(spawns).toHaveLength(2)
    expect(ins(rec()).slice(before).map((x) => x.method)).toEqual(['initialize', 'session/resume'])
    expect(states(id).slice(-2)).toEqual(['unknown>recovering', 'recovering>ready'])
    expect(m.record(id)!.generation).toBe(2)
    // What the record said of the last end is over once the session is ready again (fix round 1)
    expect(m.record(id)!.exitObserved).toBeUndefined()
    expect((await onDisk(id))!.exitObserved).toBeUndefined()
    // Nothing is sent again: the interrupted prompt stays the only one
    expect(promptsOf(rec())).toEqual(['long task'])
  })

  it('resume falls back to session/load; the replay is counted, not journaled, and opens no card', async () => {
    // UA-21: the load's permission is answered cancelled by the connection, the history goes to the journal alone
    const history = [
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'first' } },
      text('one'),
      { sessionUpdate: 'tool_call', toolCallId: 'old-1', title: 'Edit old.txt', kind: 'edit', status: 'completed', locations: [{ path: path.join(cwd, 'old.txt') }] }
    ]
    const { reg, rec } = registered({ loadSession: true, loadPermission: true, history, turns: [[{ update: text('one') }, { stop: 'end_turn' }]] })
    const { m, spawns } = managerOf([reg], { permissionMode: async () => 'manual' })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'first')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    await lose(m, spawns, id)
    const told: AcpSessionSignal[] = []
    m.subscribe((sid, sig) => sid === id && told.push(sig))
    const before = ins(rec()).length
    vi.mocked(openAcpConnection).mockClear()

    expect(await m.resume(id, { checkpoint: false }, { callerBoxed: false })).toMatchObject({ lifecycle: 'ready' })
    expect(ins(rec()).slice(before).map((x) => x.method)).toEqual(['initialize', 'session/load'])
    // A replay of any length has its own deadline, longer than an open's (carried from Task 3)
    expect(vi.mocked(openAcpConnection).mock.calls[0][0].timeouts?.openMs).toBeGreaterThan(60_000)
    expect(answersTo(rec(), 'load-perm')).toEqual([{ outcome: 'cancelled' }])
    expect(m.gate.open(id)).toEqual([])
    expect(told.some((x) => x.type === 'status' && x.status === 'waiting')).toBe(false)
    expect(kinds(id)).not.toContain('permission.requested')
    // Fix round 1 ruling: the replay is the history the journal already holds; it is counted on the reconnect line, and
    // no line of it is journaled (repeated loads would push the real history out of the journal)
    expect(ofKind(id, 'transport.reconnected')).toEqual([{ generation: 2, via: 'session/load', replayed: 3 }])
    expect(journal(id).filter((e) => e.replayed === true)).toEqual([])
    expect(journal(id).filter((e) => e.generation === 2).map((e) => e.kind)).toEqual(['session.started', 'transport.reconnected', 'session.state', 'session.ready'])
    // The conversation holds each turn once, and no tool of the replay
    expect(await turnsOf(m, id)).toEqual([
      ['user', 'first'],
      ['assistant', 'one']
    ])
    expect(m.facts(id)).toMatchObject({ resume: false, load: true })
  })

  it('without resume or load, resume answers UNSUPPORTED_CAPABILITY naming --checkpoint', async () => {
    // UA-22: refused before anything is spawned or written
    const { reg } = registered({ turns: [] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await lose(m, spawns, id)
    await until(() => states(id).at(-1) === 'ready>disconnected')
    const lines = journal(id).length

    const e = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(e.code).toBe('UNSUPPORTED_CAPABILITY')
    expect(e.message).toBe("the agent offers neither session/resume nor session/load: use sessions resume --checkpoint for a new session from this one's record")
    expect(spawns).toHaveLength(1)
    expect(m.record(id)).toMatchObject({ lifecycle: 'disconnected', generation: 1 })
    expect(journal(id)).toHaveLength(lines)
  })

  it('a restart keeps slack and the thread of the session it replaces', async () => {
    const { f, reg } = registered({ turns: [[{ update: text('half way') }, { sleepMs: 100 }, { exit: 3 }]] })
    const { m } = managerOf([reg])
    const old = await m.create({ agentId: AGENT_ID, cwd, title: 'T', slack: true }, { callerBoxed: false })
    m.setSlackThread(old.id, { channel: 'C1', ts: '1700000000.000100' })
    await m.send(old.id, 'go')
    await until(() => m.record(old.id)!.lifecycle === 'disconnected')
    rewrite(f, { turns: [[{ update: text('picking up') }, { stop: 'end_turn' }]] })
    const row = await m.resume(old.id, { checkpoint: true }, { callerBoxed: false })
    expect(m.record(row.id)).toMatchObject({ restartOf: old.id, slack: true, slackThread: { channel: 'C1', ts: '1700000000.000100' } })
    expect(row).toMatchObject({ slack: true, slackThread: { channel: 'C1', ts: '1700000000.000100' } })
    // Started with no permission choice of its own, it is restarted with none
    expect(m.record(row.id)).not.toHaveProperty('bypass')
  })

  it('a restart keeps the name the person gave the session it replaces (release step 7)', async () => {
    const { f, reg } = registered({ turns: [[{ update: text('half way') }, { sleepMs: 100 }, { exit: 3 }]] })
    const { m } = managerOf([reg])
    const old = await m.create({ agentId: AGENT_ID, cwd, title: 'T' }, { callerBoxed: false })
    await m.rename(old.id, '쿠폰 고치기')
    await m.send(old.id, 'go')
    await until(() => m.record(old.id)!.lifecycle === 'disconnected')
    rewrite(f, { turns: [[{ update: text('picking up') }, { stop: 'end_turn' }]] })
    const row = await m.resume(old.id, { checkpoint: true }, { callerBoxed: false })
    expect(m.record(row.id)).toMatchObject({ restartOf: old.id, title: 'T', customTitle: '쿠폰 고치기' })
    expect(row).toMatchObject({ title: '쿠폰 고치기', customTitle: '쿠폰 고치기' })
    expect(await onDisk(row.id)).toMatchObject({ customTitle: '쿠폰 고치기' })
  })

  it("a restart keeps the replaced session's own permission choice, and the new session's requests follow it", async () => {
    const { f, reg, rec } = registered({ turns: [[{ update: text('half way') }, { sleepMs: 100 }, { exit: 3 }]] })
    const { m } = managerOf([reg], { permissionMode: async () => 'manual' })
    const old = await m.create({ agentId: AGENT_ID, cwd, title: 'T', bypassPermissions: true }, { callerBoxed: false })
    await m.send(old.id, 'go')
    await until(() => m.record(old.id)!.lifecycle === 'disconnected')
    rewrite(f, { turns: [[{ permission: PERM, id: 'perm-r' }, { update: text('picking up') }, { stop: 'end_turn' }]] })
    const row = await m.resume(old.id, { checkpoint: true }, { callerBoxed: false })
    expect(m.record(row.id)).toMatchObject({ restartOf: old.id, bypass: true })
    await until(() => answersTo(rec(), 'perm-r').length === 1)
    expect(answersTo(rec(), 'perm-r')).toEqual([{ outcome: 'selected', optionId: 'allow-1' }])
    expect(m.gate.open(row.id)).toEqual([])
  })

  describe('a checkpoint restart of a chat that coordinates a Run', () => {
    const BRIEF = 'CHAT COORDINATOR BRIEF for run_9: coordinate it with the Astera tools.'
    const lost = () => registered({ turns: [[{ update: text('half way') }, { sleepMs: 100 }, { exit: 3 }]] })

    it('starts with the brief the lookup returns, then the old conversation as a record, with no editing instructions', async () => {
      const { f, reg, rec } = lost()
      const seen: string[] = []
      const rekeys: Array<{ oldSessionId: string; newSessionId: string }> = []
      const sentAtRekey: number[] = []
      const { m } = managerOf([reg], {
        coordinatorBrief: async (id) => (seen.push(id), BRIEF),
        rekeyCoordinator: async (a) => (rekeys.push(a), sentAtRekey.push(promptsOf(rec()).length), true)
      })
      const old = await m.create({ agentId: AGENT_ID, cwd, title: 'Coordinator' }, { callerBoxed: false })
      await m.send(old.id, 'coordinate the run')
      await until(() => m.record(old.id)!.lifecycle === 'disconnected')
      rewrite(f, { turns: [[{ update: text('picking up') }, { stop: 'end_turn' }]] })
      const row = await m.resume(old.id, { checkpoint: true }, { callerBoxed: false })
      expect(seen).toEqual([old.id])
      // The restart sends its prompt without waiting for the agent to read it: the fake writes it down in its own time
      await until(() => promptsOf(rec()).length >= 2)
      const prompts = promptsOf(rec())
      expect(prompts).toHaveLength(2)
      expect(prompts[1].startsWith(BRIEF)).toBe(true)
      expect(prompts[1]).toContain('- coordinate the run')
      expect(prompts[1]).toContain('EARLIER CONVERSATION OF THE CHAT THIS ONE REPLACES')
      expect(prompts[1]).not.toContain('BEFORE EDITING')
      expect(prompts[1]).not.toContain('Continue from the current implementation')
      expect(prompts[1]).not.toContain('Preserve the existing worktree')
      // The slot named the new chat before the brief was sent (only the old chat's own prompt had gone)
      expect(rekeys).toEqual([{ oldSessionId: old.id, newSessionId: row.id }])
      expect(sentAtRekey).toEqual([1])
    })

    it('a session the lookup does not name gets exactly the ordinary briefing, and no slot moves', async () => {
      const rekeys: unknown[] = []
      const run = async (over: Partial<AcpSessionDeps>): Promise<string> => {
        const { f, reg, rec } = lost()
        const { m } = managerOf([reg], over)
        const old = await m.create({ agentId: AGENT_ID, cwd, title: 'Other' }, { callerBoxed: false })
        await m.send(old.id, 'fix the parser')
        await until(() => m.record(old.id)!.lifecycle === 'disconnected')
        rewrite(f, { turns: [[{ update: text('picking up') }, { stop: 'end_turn' }]] })
        await m.resume(old.id, { checkpoint: true }, { callerBoxed: false })
        await until(() => promptsOf(rec()).length >= 2)
        return promptsOf(rec())[1]
      }
      const named = await run({ coordinatorBrief: async () => null, rekeyCoordinator: async (a) => (rekeys.push(a), true) })
      const plain = await run({})
      expect(named).toBe(plain)
      expect(plain).toContain('BEFORE EDITING')
      expect(rekeys).toEqual([])
    })

    it('a lookup that throws is logged and the restart goes on with the ordinary briefing', async () => {
      const { f, reg, rec } = lost()
      const { m, logs } = managerOf([reg], {
        coordinatorBrief: async () => {
          throw new Error('state not readable')
        }
      })
      const old = await m.create({ agentId: AGENT_ID, cwd, title: 'Other' }, { callerBoxed: false })
      await m.send(old.id, 'fix the parser')
      await until(() => m.record(old.id)!.lifecycle === 'disconnected')
      rewrite(f, { turns: [[{ update: text('picking up') }, { stop: 'end_turn' }]] })
      await m.resume(old.id, { checkpoint: true }, { callerBoxed: false })
      await until(() => promptsOf(rec()).length >= 2)
      expect(promptsOf(rec())[1]).toContain('BEFORE EDITING')
      expect(logs.filter((l) => l.includes('the coordinator brief could not be read'))).toHaveLength(1)
    })
  })

  it('--checkpoint starts a new session restartOf the old one with the briefing as its first prompt', async () => {
    // UA-22: a new id, briefed from the old one's journal; the old one is closed and never reads as resumed
    const { f, reg, rec } = registered({ turns: [[{ update: text('half way') }, { sleepMs: 100 }, { exit: 3 }]] })
    const { m } = managerOf([reg])
    const old = await m.create({ agentId: AGENT_ID, cwd, title: 'Parser work', createdBy: 'controller:c1', unattended: 'deny-after-60s' }, { callerBoxed: false })
    await m.send(old.id, 'fix the parser')
    await until(() => m.record(old.id)!.lifecycle === 'disconnected')
    expect(m.record(old.id)!.uncertain).toBe(true)
    rewrite(f, { turns: [[{ update: text('picking up') }, { stop: 'end_turn' }]] })

    const row = await m.resume(old.id, { checkpoint: true }, { callerBoxed: false })
    expect(row.id).toMatch(/^acp_[0-9a-f]{12}$/)
    expect(row.id).not.toBe(old.id)
    expect(row).toMatchObject({ restartOf: old.id, title: 'Parser work', agent: old.agent, cwd })
    expect(m.record(row.id)).toMatchObject({ restartOf: old.id, createdBy: 'controller:c1', unattended: 'deny-after-60s', generation: 1 })

    // The briefing is the only prompt the new session is sent; the interrupted prompt is not sent again on its own
    // (sent without waiting for the agent to read it: the fake writes it down in its own time)
    await until(() => promptsOf(rec()).length >= 2)
    const prompts = promptsOf(rec())
    expect(prompts).toHaveLength(2)
    expect(prompts[0]).toBe('fix the parser')
    expect(prompts[1]).toContain('You are continuing an existing Astera session.')
    expect(prompts[1]).toContain('- fix the parser')
    expect(prompts[1]).toContain(`Working directory: ${cwd}`)
    await until(() => m.record(row.id)!.lifecycle === 'ready' && ofKind(row.id, 'turn.finished').length === 1)
    expect(ofKind(row.id, 'checkpoint.created')).toEqual([{ basis: 'journal', from: old.id, turns: 2 }])
    const k = kinds(row.id)
    expect(k.indexOf('checkpoint.created')).toBeGreaterThan(k.indexOf('session.ready'))
    expect(k.indexOf('checkpoint.created')).toBeLessThan(k.indexOf('turn.started'))
    expect((await turnsOf(m, row.id)).map(([role]) => role)).toEqual(['user', 'assistant'])

    // The old one: closed through the table, its journal never reconnected, its row not a restart of anything
    expect(m.record(old.id)).toMatchObject({ lifecycle: 'closed', generation: 1 })
    expect(states(old.id).slice(-2)).toEqual(['disconnected>closing', 'closing>closed'])
    expect(ofKind(old.id, 'session.closed')[0]).toMatchObject({ reason: 'checkpoint' })
    expect(kinds(old.id)).not.toContain('transport.reconnected')
    expect(m.rows().find((r) => r.id === old.id)).toMatchObject({ lifecycle: 'closed', alive: false })
    expect(m.rows().find((r) => r.id === old.id)!.restartOf).toBeUndefined()

    // A closed session is restarted again from its record: a second new session, the old one left as it is
    rewrite(f, { turns: [[{ stop: 'end_turn' }]] })
    const again = await m.resume(old.id, { checkpoint: true }, { callerBoxed: false })
    expect(again.id).not.toBe(row.id)
    expect(again.restartOf).toBe(old.id)
    expect(m.record(old.id)!.lifecycle).toBe('closed')
    expect(ofKind(old.id, 'session.closed')).toHaveLength(1)
  })

  it('a generation that drops loadSession and close updates the record, the facts and the stop path', async () => {
    // UA-06
    const { f, reg, rec } = registered({ loadSession: true, sessionCapabilities: { resume: true, close: true }, turns: [] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(m.facts(id)).toMatchObject({ resume: true, load: true })
    expect(m.record(id)!.capabilities).toMatchObject({ loadSession: true, sessionCapabilities: { resume: true, close: true } })
    await lose(m, spawns, id)
    rewrite(f, { ...RESUMING, turns: [] })

    await m.resume(id, { checkpoint: false }, { callerBoxed: false })
    expect(m.record(id)!.capabilities).toMatchObject({ loadSession: false, sessionCapabilities: { resume: true, close: false } })
    expect((await onDisk(id))!.capabilities).toMatchObject({ loadSession: false, sessionCapabilities: { close: false } })
    expect(m.facts(id)).toMatchObject({ resume: true, load: false })
    const before = ins(rec()).length
    expect(await m.stop(id)).toEqual({ via: 'kill' })
    expect(ins(rec()).slice(before).map((x) => x.method)).not.toContain('session/close')
    await until(() => !pidAlive(spawns[1].proc.pid))
  })

  // Round 3 fix round, H1 (review I1): a chat's own Resume is a second agent process on its conversation, as a terminal's
  // start on it would be: refused as CONVERSATION_OPEN naming the session that holds it, an agent terminal or another chat,
  // before anything is spawned, and the session left as it was
  it('resume of a conversation an agent terminal holds is CONVERSATION_OPEN naming it, and nothing is spawned', async () => {
    const { reg } = registered({ ...RESUMING, turns: [] })
    const asked: string[] = []
    let terminal: string | undefined
    const { m, spawns } = managerOf([reg], { conversationHolder: (c) => (asked.push(c), c === 'p1' ? terminal : undefined) })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await lose(m, spawns, id)
    terminal = 'agt_0123456789ab'
    const e = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: 'agt_0123456789ab' } })
    expect(asked).toContain('p1')
    expect(spawns).toHaveLength(1)
    expect(m.record(id)).toMatchObject({ lifecycle: 'disconnected', generation: 1 })
    expect(states(id)).not.toContain('disconnected>recovering')
    // Once the terminal ended, it resumes
    terminal = undefined
    expect(await m.resume(id, { checkpoint: false }, { callerBoxed: false })).toMatchObject({ lifecycle: 'ready' })
  })

  it('resume of a conversation another chat session runs is CONVERSATION_OPEN naming that one', async () => {
    const { reg } = registered({ ...RESUMING, turns: [] })
    const { m, spawns } = managerOf([reg])
    // Both on the agent's session p1: a chat started anew, and one opened on it again
    const first = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await lose(m, spawns, first.id)
    const second = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(m.record(second.id)!.binding.providerSessionId).toBe('p1')
    const e = await refusal(m.resume(first.id, { checkpoint: false }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: second.id } })
    expect(spawns).toHaveLength(2)
    expect(m.record(first.id)).toMatchObject({ lifecycle: 'disconnected', generation: 1 })
    // A chat being resumed holds its conversation for the agent terminals, as one running does
    expect(m.conversationHolder('p1')).toBe(second.id)
  })

  it('resume with another local runtime id is refused as runtime', async () => {
    // UA-23: before anything is spawned, the lifecycle and the generation as they were
    const { reg } = registered({ ...RESUMING, turns: [] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await lose(m, spawns, id)
    fs.writeFileSync(path.join(profilePaths(profileDir).acpSessions, 'runtime-id'), 'loc_ffffffffffffffff')

    const e = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(e.code).toBe('BINDING_MISMATCH')
    expect(e.field).toBe('runtime')
    expect(e.message).toBe(MISMATCH('runtime'))
    expect(spawns).toHaveLength(1)
    expect(m.record(id)).toMatchObject({ lifecycle: 'disconnected', generation: 1 })
    expect(states(id)).not.toContain('disconnected>recovering')
  })

  it('resume after the registration was removed is refused as instance', async () => {
    // UA-23
    const { reg } = registered({ ...RESUMING, turns: [] })
    let agents = [reg]
    const { m, spawns } = managerOf([], { agents: async () => agents })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await lose(m, spawns, id)
    agents = []

    const e = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'BINDING_MISMATCH', field: 'instance', message: MISMATCH('instance') })
    expect(spawns).toHaveLength(1)
    expect(m.record(id)!.lifecycle).toBe('disconnected')
    // A checkpoint restart needs the registration too: an agent nobody registers now is not started, and nothing is closed
    const c = await refusal(m.resume(id, { checkpoint: true }, { callerBoxed: false }))
    expect(c.code).toBe('NOT_FOUND')
    expect(m.record(id)!.lifecycle).toBe('disconnected')
    expect(m.rows()).toHaveLength(1)
  })

  it("resume after the registration's args changed is refused naming args, and the row keeps its first name", async () => {
    // Review Focus 3: the person edits the agent in Settings after the session started
    const { reg } = registered({ ...RESUMING, turns: [] })
    let agents = [reg]
    const { m, spawns } = managerOf([], { agents: async () => agents })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await lose(m, spawns, id)
    agents = [{ ...reg, name: 'Renamed Agent', args: [...reg.args, '--verbose'] }]

    const e = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'BINDING_MISMATCH', field: 'args', message: MISMATCH('args') })
    expect(spawns).toHaveLength(1)
    expect(m.rows()[0].agent).toMatchObject({ instanceId: AGENT_ID, name: 'Fake Agent' })
    expect(m.record(id)!.binding.args).toEqual(reg.args)
    // Another command is named as such
    agents = [{ ...reg, command: `${reg.command}.old` }]
    expect((await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))).field).toBe('command')
  })

  it('checks trust before the binding on resume', async () => {
    // Custom agents Task 6: the command changed in the file and nobody confirmed it: AGENT_UNTRUSTED, not BINDING_MISMATCH,
    // and nothing spawned; once a person confirmed it, BINDING_MISMATCH as before
    const { reg } = registered({ ...RESUMING, turns: [] })
    let agents: ExternalReviewer[] = [reg]
    const g = hostGate(async () => agents)
    await g.trust.confirm([reg])
    const { m, spawns } = managerOf([], { agents: async () => agents, launch: g.launch })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await lose(m, spawns, id)
    const changed = { ...reg, command: `${reg.command}.old` }
    agents = [changed]

    const e = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'AGENT_UNTRUSTED', agent: 'Fake Agent' })
    expect(spawns).toHaveLength(1)
    expect(m.record(id)).toMatchObject({ lifecycle: 'disconnected', generation: 1 })
    expect(states(id)).not.toContain('disconnected>recovering')
    // A checkpoint restart is refused the same way, and the session is not closed for it
    expect((await refusal(m.resume(id, { checkpoint: true }, { callerBoxed: false }))).code).toBe('AGENT_UNTRUSTED')
    expect(m.record(id)!.lifecycle).toBe('disconnected')
    expect(m.rows()).toHaveLength(1)

    await g.trust.confirm([changed])
    expect(await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))).toMatchObject({ code: 'BINDING_MISMATCH', field: 'command' })
    expect(spawns).toHaveLength(1)

    // The registration it started with, confirmed again: it resumes, the gate asked once for it, with the session's id
    agents = [reg]
    await g.trust.confirm([reg])
    const before = g.asked.length
    expect(await m.resume(id, { checkpoint: false }, { callerBoxed: false })).toMatchObject({ lifecycle: 'ready' })
    expect(g.asked.slice(before)).toEqual([{ id: AGENT_ID, ctx: { sessionId: id } }])
    expect(spawns).toHaveLength(2)
  })

  // Ruling R16: a create and a checkpoint restart ask the gate with the id their new session gets, as a create on a past
  // conversation and a native resume do, so each credential use names its session
  it('a create and a checkpoint restart ask the gate with the new session’s id, so each use names it', async () => {
    const { reg: fake } = registered({ turns: [] })
    const reg: ExternalReviewer = { ...fake, env: [{ name: 'MY_API_KEY', secret: true }] }
    const store = agentSecretStore(profileDir)
    const trust = agentTrust(store)
    const secrets = agentSecrets(store)
    await trust.confirm([reg])
    await secrets.put([{ id: reg.id, name: 'MY_API_KEY', value: 'sk-test-session-r16' }])
    const uses: Array<{ actor: string; sessionId?: string; action: string }> = []
    const launch = createLaunchGate({ actor: 'host', registrations: async () => [reg], trust, secrets, recordUse: (u) => void uses.push(u) })
    const { m, spawns } = managerOf([reg], { launch })
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(uses).toEqual([expect.objectContaining({ actor: 'session', sessionId: row.id, action: 'agent.env' })])
    await lose(m, spawns, row.id)
    const next = await m.resume(row.id, { checkpoint: true }, { callerBoxed: false })
    expect(next.id).not.toBe(row.id)
    expect(m.record(next.id)).toMatchObject({ restartOf: row.id })
    expect(uses.slice(1)).toEqual([expect.objectContaining({ actor: 'session', sessionId: next.id, action: 'agent.env' })])
    await m.stop(next.id)
  })

  it('an agent that answers initialize with another name or version is refused before session/resume', async () => {
    // UA-23, spec 4.5: checked as the connection's checkHandshake, so the agent is asked nothing past initialize
    const { f, reg, rec } = registered({ ...RESUMING, turns: [] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await lose(m, spawns, id)
    rewrite(f, { ...RESUMING, agentInfo: { name: 'fake-v1', version: '2.0.0' }, turns: [] })
    const before = ins(rec()).length

    const e = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'BINDING_MISMATCH', field: 'agent-version', message: MISMATCH('agent-version') })
    expect(ins(rec()).slice(before).map((x) => x.method)).toEqual(['initialize'])
    expect(spawns).toHaveLength(2)
    await until(() => !pidAlive(spawns[1].proc.pid))
    // It got as far as a process: recovering, then unknown with the error, never ready
    expect(m.record(id)).toMatchObject({ lifecycle: 'unknown', generation: 2 })
    expect(m.rows()[0].alive).toBe(false)
    expect(states(id).slice(-2)).toEqual(['disconnected>recovering', 'recovering>unknown'])
    expect(ofKind(id, 'error').at(-1)).toMatchObject({ code: 'BINDING_MISMATCH', field: 'agent-version', message: MISMATCH('agent-version') })
    expect(ofKind<{ generation: number }>(id, 'session.started').map((p) => p.generation)).toEqual([1])
    expect(m.record(id)!.binding).toMatchObject({ agentName: 'fake-v1', agentVersion: '1.0.0' })
    expect(m.record(id)!.capabilities!.agent).toEqual({ name: 'fake-v1', version: '1.0.0' })

    // Another name, from unknown
    rewrite(f, { ...RESUMING, agentInfo: { name: 'someone-else', version: '1.0.0' }, turns: [] })
    const n = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(n.field).toBe('agent-name')
    expect(m.record(id)).toMatchObject({ lifecycle: 'unknown', generation: 3 })
    await until(() => !pidAlive(spawns[2].proc.pid))
  })

  it('resume and --checkpoint under Enforce spawn nothing', async () => {
    // UA-18: ACP is no sandbox, for a resume and a restart as for a start; a sandboxed caller likewise
    const { reg } = registered({ ...RESUMING, turns: [] })
    let mode: 'compatibility' | 'enforce' = 'compatibility'
    const { m, spawns } = managerOf([reg], { policyMode: async () => mode })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await lose(m, spawns, id)
    mode = 'enforce'

    expect((await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))).message).toBe('ENFORCE_UNAVAILABLE: acp-agent')
    expect((await refusal(m.resume(id, { checkpoint: true }, { callerBoxed: false }))).message).toBe('ENFORCE_UNAVAILABLE: acp-agent')
    mode = 'compatibility'
    expect((await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: true }))).message).toBe('SANDBOX_UNAVAILABLE: acp-agent')
    expect((await refusal(m.resume(id, { checkpoint: true }, { callerBoxed: true }))).message).toBe('SANDBOX_UNAVAILABLE: acp-agent')

    expect(spawns).toHaveLength(1)
    expect(m.rows()).toHaveLength(1)
    expect(m.record(id)).toMatchObject({ lifecycle: 'disconnected', generation: 1 })
  })

  it('resume from ready or running answers 409 naming the lifecycle', async () => {
    const { reg } = registered({ ...RESUMING, turns: [[{ update: text('slow') }, { sleepMs: 400 }, { stop: 'end_turn' }]] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })

    const ready = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(ready.code).toBe('BUSY')
    expect(ready.message).toContain(`session ${id} is ready`)
    await m.send(id, 'go')
    const running = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(running.message).toContain(`session ${id} is running`)
    const restart = await refusal(m.resume(id, { checkpoint: true }, { callerBoxed: false }))
    expect(restart.code).toBe('BUSY')
    expect(restart.message).toContain(`session ${id} is running`)
    expect((await errorOf(m.resume('acp_ffffffffffff', { checkpoint: false }, { callerBoxed: false }))).code).toBe('NOT_FOUND')

    await until(() => m.record(id)!.lifecycle === 'ready')
    expect(spawns).toHaveLength(1)
    expect(m.rows()).toHaveLength(1)
    expect(m.record(id)!.generation).toBe(1)
  })

  it('a permission request while recovering is refused by the policy, opens no card and does not hang', async () => {
    // Carried from Task 8: a request read with the resume's answer reaches the gate while the session recovers
    const heard: Array<{ id?: number | string; result?: unknown }> = []
    const a = scriptedAgent({
      on: (msg, say, exit) => {
        if (msg.method === undefined && msg.id !== undefined) heard.push(msg as { id: number; result: unknown })
        if (msg.method === 'initialize') {
          setImmediate(() =>
            say({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, agentInfo: { name: 'scripted', version: '0.1.0' } } })
          )
          return true
        }
        if (msg.method === 'session/prompt') {
          setImmediate(() => exit({ exitCode: 1 }))
          return true
        }
        if (msg.method === 'session/resume') {
          // The answer and a request in one read
          setImmediate(() => {
            say({ id: msg.id, result: {} })
            say({ id: 904, method: 'session/request_permission', params: { sessionId: 's1', ...PERM } })
          })
          return true
        }
        return undefined
      }
    })
    const seen: string[] = []
    let m: AcpSessionManager | null = null
    let id = ''
    const made = managerOf([a.reg], {
      spawn: a.factory,
      permissionMode: async () => {
        seen.push(m!.record(id)!.lifecycle)
        return 'manual'
      }
    })
    m = made.m
    id = (await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })).id
    await m.send(id, 'go')
    await until(() => m!.record(id)!.lifecycle === 'disconnected')

    expect(await m.resume(id, { checkpoint: false }, { callerBoxed: false })).toMatchObject({ lifecycle: 'ready' })
    await until(() => heard.some((h) => h.id === 904))
    expect(seen).toEqual(['recovering'])
    expect(heard.find((h) => h.id === 904)!.result).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-1' } })
    expect(m.gate.open(id)).toEqual([])
    await until(() => ofKind(id, 'permission.resolved').length === 1)
    expect(ofKind(id, 'permission.resolved')[0]).toMatchObject({ outcome: 'selected', optionId: 'reject-1', by: 'policy' })
    expect(states(id)).not.toContain('running>awaitingApproval')
    expect(m.record(id)!.lifecycle).toBe('ready')
    // It ended mid-turn; once resumed that is over (fix round 1)
    expect(m.record(id)!.uncertain).toBeUndefined()
    expect(m.facts(id)!.uncertain).toBe(false)
  })

  it('a stop during a resume wins: the new agent is ended, the session closed', async () => {
    // Carried from Task 7: no orphan process, and the stop is never undone by the resume finishing
    const a = scriptedAgent({
      pid: 4245,
      killMs: 100,
      on: (msg, say, exit) => {
        if (msg.method === 'initialize') {
          setImmediate(() =>
            say({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, agentInfo: { name: 'scripted', version: '0.1.0' } } })
          )
          return true
        }
        if (msg.method === 'session/prompt') {
          setImmediate(() => exit({ exitCode: 1 }))
          return true
        }
        // The resume is never answered
        return msg.method === 'session/resume' ? true : undefined
      }
    })
    const { m, spawns } = managerOf([a.reg], { spawn: a.factory })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'go')
    await until(() => m.record(id)!.lifecycle === 'disconnected')
    const resuming = m.resume(id, { checkpoint: false }, { callerBoxed: false }).then(
      () => null,
      (e: unknown) => e as Error & { code?: string }
    )
    await until(() => spawns.length === 2 && m.record(id)!.lifecycle === 'recovering')

    expect(await m.stop(id)).toEqual({ via: 'kill' })
    const e = await resuming
    expect(e).toBeInstanceOf(Error)
    expect(e!.code).toBe('CANCELED')
    expect(a.procs[1].killed).toBe(true)
    expect(a.procs[1].exitedAt).not.toBeNull()
    expect(m.record(id)!.lifecycle).toBe('closed')
    expect(states(id).slice(-4)).toEqual(['disconnected>recovering', 'recovering>unknown', 'unknown>closing', 'closing>closed'])
    // A closed session is not resumed again
    expect((await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))).code).toBe('BUSY')
    expect(spawns).toHaveLength(2)
  })

  it('several load-resumes of a large history keep the real turns from before them', async () => {
    // Fix round 1 ruling: a replay journaled line by line pushed the real turns out of the journal's two segments
    const big = (i: number): Record<string, unknown> => text(`${String(i).repeat(10)} ${'history '.repeat(62_500)}`)
    const history = Array.from({ length: 6 }, (_, i) => big(i))
    const { reg } = registered({ loadSession: true, history, turns: [[{ update: text('one') }, { stop: 'end_turn' }]] })
    const { m, spawns } = managerOf([reg])
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'first')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    for (let k = 0; k < 3; k++) {
      await lose(m, spawns, id)
      expect(await m.resume(id, { checkpoint: false }, { callerBoxed: false })).toMatchObject({ lifecycle: 'ready' })
    }
    expect(ofKind<{ replayed: number }>(id, 'transport.reconnected').map((p) => p.replayed)).toEqual([6, 6, 6])
    expect(await turnsOf(m, id)).toEqual([
      ['user', 'first'],
      ['assistant', 'one']
    ])
    expect(m.facts(id)!.trimmed).toBe(false)
    // As the next Host reads it from the disk
    await m.dispose()
    const next = managerOf([reg])
    await next.m.start()
    expect(await turnsOf(next.m, id)).toEqual([
      ['user', 'first'],
      ['assistant', 'one']
    ])
  })

  it('a refused agent is gone before the refusal is answered', async () => {
    // Fix round 1: after an open that failed the connection kills the tree; the resume waits for its end, so a second
    // resume right after never runs beside it
    const RESUMES = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } }
    const a = scriptedAgent({
      killMs: 300,
      on: (msg, say, exit) => {
        if (msg.method === 'initialize') {
          // The second process names another version
          const version = a.procs.length > 1 ? '0.2.0' : '0.1.0'
          setImmediate(() => say({ id: msg.id, result: { ...RESUMES, agentInfo: { name: 'scripted', version } } }))
          return true
        }
        if (msg.method === 'session/prompt') {
          setImmediate(() => exit({ exitCode: 1 }))
          return true
        }
        return undefined
      }
    })
    const { m } = managerOf([a.reg], { spawn: a.factory })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'go')
    await until(() => m.record(id)!.lifecycle === 'disconnected')

    const e = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(e.field).toBe('agent-version')
    expect(a.procs[1].killed).toBe(true)
    expect(a.procs[1].exitedAt).not.toBeNull()
  })

  it('a resume from unknown ends the last agent first, and refuses while it is not seen to end', async () => {
    // Fix round 1, spec 12.1: a cancel that did not land left the agent unseen to end (exitObserved false); a second agent
    // on the same session of the agent's is started only once the first is gone
    let ending = false
    const a = scriptedAgent({
      exitOnKill: (i) => i > 0 || ending,
      on: (msg, say) => {
        if (msg.method === 'initialize') {
          setImmediate(() =>
            say({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, agentInfo: { name: 'scripted', version: '0.1.0' } } })
          )
          return true
        }
        // The prompt hangs, and the cancel is not answered
        return msg.method === 'session/prompt' ? true : undefined
      }
    })
    const { m, spawns } = managerOf([a.reg], { spawn: a.factory, timeouts: { cancelMs: 300 } })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'hang')
    expect(await m.cancel(id)).toEqual({ outcome: 'unconfirmed' })
    expect(m.record(id)).toMatchObject({ lifecycle: 'unknown', exitObserved: false })

    // Still running: nothing is started beside it, and nothing changes
    const busy = await refusal(m.resume(id, { checkpoint: false }, { callerBoxed: false }))
    expect(busy.code).toBe('BUSY')
    expect(busy.message).toContain('not seen to end')
    expect(spawns).toHaveLength(1)
    expect(m.record(id)).toMatchObject({ lifecycle: 'unknown', generation: 1 })

    // It ends at the next kill: the resume kills it, waits for its end, then starts the next
    ending = true
    expect(await m.resume(id, { checkpoint: false }, { callerBoxed: false })).toMatchObject({ lifecycle: 'ready' })
    expect(spawns).toHaveLength(2)
    expect(a.procs[0].exitedAt).not.toBeNull()
    expect(a.procs[0].exitedAt!).toBeLessThanOrEqual(a.procs[1].spawnedAt)
  }, 30_000)

  it("a person's stop during a checkpoint restart cancels it: no new session is started", async () => {
    // Fix round 1: a stop that is not the restart's own close
    const { reg } = registered({ turns: [] })
    let asked = false
    let hold: Promise<void> | null = null
    let release: () => void = () => {}
    const { m, spawns } = managerOf([], {
      agents: async () => {
        if (hold) {
          asked = true
          await hold
        }
        return [reg]
      }
    })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await lose(m, spawns, id)
    hold = new Promise<void>((r) => (release = r))
    const restarting = m.resume(id, { checkpoint: true }, { callerBoxed: false }).then(
      () => null,
      (e: unknown) => e as Error & { code?: string }
    )
    await until(() => asked)
    expect(await m.stop(id)).toEqual({ via: 'kill' })
    release()
    const e = await restarting
    expect(e).toBeInstanceOf(Error)
    expect(e!.code).toBe('CANCELED')
    expect(spawns).toHaveLength(1)
    expect(m.rows()).toHaveLength(1)
    expect(m.record(id)!.lifecycle).toBe('closed')
    expect(ofKind(id, 'session.closed')).toEqual([{ reason: 'stopped', via: 'kill' }])
  })

  it('a dispose during a checkpoint restart answers CANCELED and starts nothing', async () => {
    // Fix round 1: the Host leaving is said as such, never as a lifecycle the stop could not leave
    const { reg } = registered({ turns: [[{ update: text('one') }, { stop: 'end_turn' }]] })
    const first = managerOf([reg])
    const { id } = await first.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await first.m.send(id, 'first')
    await until(() => first.m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    await first.m.dispose()
    const next = managerOf([reg])
    await next.m.start()
    // The restart reads the journal (not read yet by this Host) and is held there
    const real = vi.mocked(readJournal).getMockImplementation()!
    let asked = false
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    vi.mocked(readJournal).mockImplementationOnce(async (dir) => {
      asked = true
      await held
      return real(dir)
    })
    const restarting = next.m.resume(id, { checkpoint: true }, { callerBoxed: false }).then(
      () => null,
      (e: unknown) => e as Error & { code?: string }
    )
    await until(() => asked)
    await next.m.dispose()
    release()
    const e = await restarting
    expect(e).toBeInstanceOf(Error)
    expect(e!.code).toBe('CANCELED')
    expect(next.spawns).toHaveLength(0)
    expect(next.m.rows()).toHaveLength(1)
  })

  it('a resume the Host disposes under spawns nothing', async () => {
    // Carried from Task 7: no spawn after dispose
    const a = scriptedAgent({
      on: (msg, say, exit) => {
        if (msg.method === 'initialize') {
          setImmediate(() =>
            say({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, agentInfo: { name: 'scripted', version: '0.1.0' } } })
          )
          return true
        }
        if (msg.method !== 'session/prompt') return undefined
        setImmediate(() => exit({ exitCode: 1 }))
        return true
      }
    })
    let asked = false
    let hold: Promise<void> | null = null
    let release: () => void = () => {}
    const { m, spawns } = managerOf([a.reg], {
      spawn: a.factory,
      agents: async () => {
        if (hold) {
          asked = true
          await hold
        }
        return [a.reg]
      }
    })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'go')
    await until(() => m.record(id)!.lifecycle === 'disconnected')
    hold = new Promise<void>((r) => (release = r))
    const resuming = m.resume(id, { checkpoint: false }, { callerBoxed: false }).then(
      () => null,
      (e: unknown) => e as Error & { code?: string }
    )
    await until(() => asked)
    const disposing = m.dispose()
    release()
    await disposing
    const e = await resuming
    expect(e).toBeInstanceOf(Error)
    expect(e!.code).toBe('CANCELED')
    expect(spawns).toHaveLength(1)
    expect((await onDisk(id))?.lifecycle).toBe('disconnected')
  })
})

// Round 3, R10: History's 세션 이어하기 › 대화 for an Antigravity or OpenCode conversation. A new chat session opens the
// conversation the history row names, as the agent's handshake allows (session/load, whose replay is what the chat
// shows, else session/resume), after the checks an agent terminal's start on it makes, with the same codes and in the
// same order. A start that does not open leaves nothing behind: no row, no record, no journal, no process.
describe('a new chat session on a past conversation', () => {
  const CONV = '0b6f2c1e-9a4d-4e53-8c1a-7d2f5e9b3a10'
  const SES = 'ses_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3'
  const AGY_VERSION = async () => ({ version: '1.5.27', min: null, refusal: null })
  const conversation = { id: CONV, store: 'agy' as const }

  /** The fake as a registration of Antigravity's preset: its program is `agy.exe` in the fakes folder, which the spawn
   *  turns into the fake (no agent is ever run), and its version is read through the seam. */
  function agyRegistered(s: FakeScenario) {
    const f = fakeAgent(s, fakes)
    const program = path.join(fakes, 'agy.exe')
    fs.writeFileSync(program, '')
    const reg: ExternalReviewer = { id: AGENT_ID, name: 'Google Antigravity', command: program, args: ['acp'], preset: 'antigravity' }
    const spawn: ProcFactory = (file, args, opts) => (file.endsWith('agy.exe') ? nodeProcFactory(f.command, f.args, opts) : nodeProcFactory(file, args, opts))
    return { f, reg, spawn, rec: () => recorded(f.record) }
  }
  /** Nothing of a start is left: no row, no record, no journal folder. */
  async function nothingLeft(m: AcpSessionManager): Promise<void> {
    expect(m.rows()).toEqual([])
    expect(await readAcpRegistry(profileDir)).toEqual([])
    const dir = profilePaths(profileDir).acpSessions
    expect(fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith('acp_')) : []).toEqual([])
  }
  const turnsOf = async (m: AcpSessionManager, id: string): Promise<Array<[string, string]>> =>
    (await m.conversation(id))!.turns.map((t) => [t.role, t.parts.map((p) => (p.kind === 'text' ? p.text : `[${p.kind}]`)).join('')])
  const HISTORY = [{ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'fix the coupon' } }, text('done')]

  it('opens it by session/load when the agent offers it, and the replay is the conversation the chat shows', async () => {
    const a = agyRegistered({ loadSession: true, sessionCapabilities: { resume: true }, history: HISTORY, turns: [[{ update: text('more') }, { stop: 'end_turn' }]] })
    const { m } = managerOf([a.reg], { spawn: a.spawn, checkVersion: AGY_VERSION })
    const row = await m.create({ agentId: AGENT_ID, cwd, title: '쿠폰 오류', conversation }, { callerBoxed: false })
    expect(row).toMatchObject({ kind: 'chat', title: '쿠폰 오류', alive: true, lifecycle: 'ready' })
    expect(methods(a.rec())).toEqual(['initialize', 'session/load'])
    expect(ins(a.rec())[1].params).toEqual({ sessionId: CONV, cwd, mcpServers: [] })
    expect(await turnsOf(m, row.id)).toEqual([
      ['user', 'fix the coupon'],
      ['assistant', 'done']
    ])
    // Its later reopen (reopenOf) finds the conversation and what the agent offers
    expect(m.record(row.id)).toMatchObject({ title: '쿠폰 오류', binding: { providerSessionId: CONV }, capabilities: { loadSession: true } })
    expect(await onDisk(row.id)).toMatchObject({ binding: { providerSessionId: CONV } })
    // It goes on as any chat session
    await m.send(row.id, 'and the tests')
    await until(() => m.record(row.id)!.lifecycle === 'ready' && ofKind(row.id, 'turn.finished').length === 1)
    expect((await turnsOf(m, row.id)).slice(-2)).toEqual([
      ['user', 'and the tests'],
      ['assistant', 'more']
    ])
  })

  // Round 3 fix round, H9: two messages the person sent in a row, replayed, are two turns (two bubbles), as a Claude or Codex
  // conversation draws them; so is a replayed last question and the prompt sent after the load
  it('draws two messages the person sent in a row in the replay as two turns, and the next prompt as its own', async () => {
    const ask = (messageId: string): Record<string, unknown> => ({ sessionUpdate: 'user_message_chunk', messageId, content: { type: 'text', text: '숫자 7만 답해.' } })
    const a = agyRegistered({ loadSession: true, history: [ask('m1'), ask('m2'), { ...text('7'), messageId: 'm3' }, ask('m4')], turns: [[{ update: text('7') }, { stop: 'end_turn' }]] })
    const { m } = managerOf([a.reg], { spawn: a.spawn, checkVersion: AGY_VERSION })
    const row = await m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false })
    await m.send(row.id, '숫자 7만 답해.')
    await until(() => m.record(row.id)!.lifecycle === 'ready' && ofKind(row.id, 'turn.finished').length === 1)
    expect(await turnsOf(m, row.id)).toEqual([
      ['user', '숫자 7만 답해.'],
      ['user', '숫자 7만 답해.'],
      ['assistant', '7'],
      ['user', '숫자 7만 답해.'],
      ['user', '숫자 7만 답해.'],
      ['assistant', '7']
    ])
  })

  it('opens it by session/resume when the agent offers that and not session/load', async () => {
    const a = agyRegistered({ sessionCapabilities: { resume: true }, history: HISTORY, turns: [] })
    const { m } = managerOf([a.reg], { spawn: a.spawn, checkVersion: AGY_VERSION })
    const row = await m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false })
    expect(row).toMatchObject({ lifecycle: 'ready', alive: true })
    expect(methods(a.rec())).toEqual(['initialize', 'session/resume'])
    expect(m.record(row.id)!.binding.providerSessionId).toBe(CONV)
  })

  // DeepSeek Harness offers session/resume only, which replays nothing: what was said before is read from DeepSeek's own
  // record of the conversation in the account's folder (DSH_HOME), and journaled as a replay would have been
  // Hermes (spec 2026-12-19 "묻고 실행하기"): a profile whose approvals are off runs a dangerous command without asking, so a
  // chat that asks is not opened on it
  describe('a Hermes chat on a profile that never asks', () => {
    function hermesRegistered(config: string, turns: FakeScenario['turns'] = []) {
      const f = fakeAgent({ turns }, fakes)
      const program = path.join(fakes, 'hermes.exe')
      fs.writeFileSync(program, '')
      const home = path.join(fakes, `hermes-home-${Math.random().toString(16).slice(2)}`)
      fs.mkdirSync(home, { recursive: true })
      fs.writeFileSync(path.join(home, 'config.yaml'), config)
      const reg: ExternalReviewer = { id: AGENT_ID, name: 'Hermes Agent', command: program, args: ['acp'], preset: 'hermes' }
      const spawn: ProcFactory = (file, args, opts) => (file.endsWith('hermes.exe') ? nodeProcFactory(f.command, f.args, opts) : nodeProcFactory(file, args, opts))
      const launch: LaunchGate = { check: async () => ({ ok: true, env: { HERMES_HOME: home }, secretNames: [] }) }
      return { f, reg, launch, spawn }
    }

    it('is refused when the chat asks, by its own choice or Astera’s mode', async () => {
      const h = hermesRegistered('approvals:\n  mode: off\n')
      const asked = managerOf([h.reg], { checkVersion: async () => null, spawn: h.spawn, launch: h.launch, permissionMode: async () => 'manual' })
      // With its catalog id, as every refusal of a start says whose it is (the app words it for that agent)
      await expect(asked.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })).rejects.toMatchObject({ code: 'HERMES_ASKS_NEVER', agent: 'Hermes Agent', agentId: 'hermes-agent' })
      const own = managerOf([h.reg], { checkVersion: async () => null, spawn: h.spawn, launch: h.launch })
      await expect(own.m.create({ agentId: AGENT_ID, cwd, bypassPermissions: false }, { callerBoxed: false })).rejects.toMatchObject({ code: 'HERMES_ASKS_NEVER' })
      expect(asked.spawns.length + own.spawns.length).toBe(0)
    })
    it('opens when the chat does not ask, and on a profile that asks', async () => {
      const off = hermesRegistered('approvals:\n  mode: off\n')
      const ticked = managerOf([off.reg], { checkVersion: async () => null, spawn: off.spawn, launch: off.launch, permissionMode: async () => 'manual' })
      const row = await ticked.m.create({ agentId: AGENT_ID, cwd, bypassPermissions: true }, { callerBoxed: false })
      await until(() => kinds(row.id).includes('session.ready'))
      const smart = hermesRegistered('approvals:\n  mode: smart\n')
      const asking = managerOf([smart.reg], { checkVersion: async () => null, spawn: smart.spawn, launch: smart.launch, permissionMode: async () => 'manual' })
      const other = await asking.m.create({ agentId: AGENT_ID, cwd, bypassPermissions: false }, { callerBoxed: false })
      await until(() => kinds(other.id).includes('session.ready'))
    })
    // Its gateway is in its tree and every Hermes window of the root shares it (measured 2026-12-19): a stop between turns
    // closes its input and lets it end, as its dialect says, instead of ending the tree. The app check found the Host's
    // own handle dropped the way to close the input, so every close ended the gateway
    it('a stop between turns closes its input and lets it end, without ending its tree', async () => {
      const h = hermesRegistered('approvals:\n  mode: smart\n')
      const calls: string[] = []
      const spawn: ProcFactory = (file, args, opts) => {
        const p = h.spawn(file, args, opts)
        return {
          get pid() {
            return p.pid
          },
          onLine: (cb) => p.onLine(cb),
          onExit: (cb) => p.onExit(cb),
          write: (line, by) => p.write(line, by),
          kill: () => {
            calls.push('kill')
            p.kill()
          },
          endInput: () => {
            calls.push('endInput')
            p.endInput?.()
          }
        }
      }
      const { m } = managerOf([h.reg], { checkVersion: async () => null, spawn, launch: h.launch })
      const row = await m.create({ agentId: AGENT_ID, cwd, bypassPermissions: false }, { callerBoxed: false })
      await until(() => kinds(row.id).includes('session.ready'))
      await m.stop(row.id)
      // Past the dialect's grace: a tree still there would be killed by now
      await new Promise((r) => setTimeout(r, 2_500))
      expect(calls).toEqual(['endInput'])
    })
    // It gives a chat's MCP servers 5 s to answer, and the Astera tools' first start took longer while it started on the same
    // disk (measured 2026-12-19): they are warmed as it starts, and not for an agent that waits for them
    it('warms the Astera tools as it starts, and another agent does not', async () => {
      const ENTRY = { name: 'astera' as const, command: 'astera', args: ['mcp', 'serve'], env: [] }
      const warmed: string[] = []
      const tools = { hand: () => [ENTRY], drop: () => {}, warm: () => void warmed.push('warm') }
      const h = hermesRegistered('approvals:\n  mode: smart\n')
      const { m } = managerOf([h.reg], { checkVersion: async () => null, spawn: h.spawn, launch: h.launch, chatTools: tools })
      const row = await m.create({ agentId: AGENT_ID, cwd, bypassPermissions: false }, { callerBoxed: false })
      await until(() => kinds(row.id).includes('session.ready'))
      expect(warmed).toEqual(['warm'])
      const { reg } = registered({ turns: [] })
      const other = managerOf([reg], { chatTools: tools })
      const o = await other.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await until(() => kinds(o.id).includes('session.ready'))
      expect(warmed).toEqual(['warm'])
    })
    // Hermes with no provider says so in its turn's own words and then fails the turn (measured on 1.0.7, dialect.ts): the
    // chat says it needs the account's sign-in tab, until the next turn starts
    it('a turn Hermes fails for having no provider says so in the facts, until the next turn starts', async () => {
      const h = hermesRegistered('approvals:\n  mode: smart\n', [
        [{ update: text('⚠️ Hermes is not connected to any AI provider yet. Run `hermes model` to choose one.') }, { promptError: { code: -32603, message: 'Internal error' } }],
        [{ update: text('fine') }, { stop: 'end_turn' }]
      ])
      const { m } = managerOf([h.reg], { checkVersion: async () => null, spawn: h.spawn, launch: h.launch })
      const row = await m.create({ agentId: AGENT_ID, cwd, bypassPermissions: false }, { callerBoxed: false })
      await until(() => kinds(row.id).includes('session.ready'))
      await m.send(row.id, 'hi')
      await until(() => ofKind(row.id, 'error').length === 1)
      expect(ofKind<{ code: string }>(row.id, 'error')[0].code).toBe('AUTH_REQUIRED')
      await until(() => m.facts(row.id)?.lifecycle === 'ready')
      expect(m.facts(row.id)).toMatchObject({ signInNeeded: true })
      await m.send(row.id, 'again')
      await until(() => ofKind(row.id, 'turn.finished').length === 2)
      expect(m.facts(row.id)).not.toHaveProperty('signInNeeded')
    })
  })

  describe('a DeepSeek conversation, opened by session/resume', () => {
    const at = Date.parse('2026-12-18T08:47:00Z')
    const said = (seq: number, role: 'user' | 'assistant', text: string): unknown =>
      role === 'user'
        ? { type: 'user/message', seq, time: at, data: { content: [{ type: 'text', text }], source: { kind: 'user' } } }
        : { type: 'assistant/message', seq, time: at, data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } }
    function dshRegistered(s: FakeScenario, record: unknown[] | null) {
      const f = fakeAgent(s, fakes)
      const program = path.join(fakes, 'dsh.exe')
      fs.writeFileSync(program, '')
      const home = path.join(fakes, 'dsh-home')
      if (record !== null) {
        const file = path.join(home, 'sessions', '--work--', CONV, 'session.v4.jsonl')
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, [{ type: 'session', version: 4, id: CONV, createdAt: at, cwd, delegationDepth: 0 }, ...record].map((e) => JSON.stringify(e) + '\n').join(''))
      }
      const reg: ExternalReviewer = { id: AGENT_ID, name: 'DeepSeek', command: program, args: ['--profile', 'acp'], preset: 'deepseek-harness' }
      const spawn: ProcFactory = (file, args, opts) => (file.endsWith('dsh.exe') ? nodeProcFactory(f.command, f.args, opts) : nodeProcFactory(file, args, opts))
      const launch: LaunchGate = { check: async () => ({ ok: true, env: { DSH_HOME: home }, secretNames: [] }) }
      return { reg, spawn, launch, rec: () => recorded(f.record) }
    }
    const onDsh = { id: CONV, store: 'dsh' as const }

    it('shows what its record says was said, two asks in a row as two turns, and goes on after it', async () => {
      const d = dshRegistered({ sessionCapabilities: { resume: true }, turns: [[{ update: text('more') }, { stop: 'end_turn' }]] }, [
        said(1, 'user', 'fix the coupon'),
        said(2, 'user', 'fix the coupon'),
        said(3, 'assistant', 'done')
      ])
      const { m } = managerOf([d.reg], { spawn: d.spawn, launch: d.launch })
      const row = await m.create({ agentId: AGENT_ID, cwd, conversation: onDsh }, { callerBoxed: false })
      expect(methods(d.rec())).toEqual(['initialize', 'session/resume'])
      expect(await turnsOf(m, row.id)).toEqual([
        ['user', 'fix the coupon'],
        ['user', 'fix the coupon'],
        ['assistant', 'done']
      ])
      await m.send(row.id, 'and the tests')
      await until(() => m.record(row.id)!.lifecycle === 'ready' && ofKind(row.id, 'turn.finished').length === 1)
      expect((await turnsOf(m, row.id)).slice(-2)).toEqual([
        ['user', 'and the tests'],
        ['assistant', 'more']
      ])
    })

    it('opens all the same, with nothing before, when its record is not there', async () => {
      const d = dshRegistered({ sessionCapabilities: { resume: true }, turns: [] }, null)
      const { m } = managerOf([d.reg], { spawn: d.spawn, launch: d.launch })
      const row = await m.create({ agentId: AGENT_ID, cwd, conversation: onDsh }, { callerBoxed: false })
      expect(row).toMatchObject({ lifecycle: 'ready', alive: true })
      expect(await turnsOf(m, row.id)).toEqual([])
    })

    it('reads nothing of it when the agent opens it by session/load, whose replay is the conversation', async () => {
      const d = dshRegistered({ loadSession: true, history: HISTORY, turns: [] }, [said(1, 'user', 'from the record')])
      const { m } = managerOf([d.reg], { spawn: d.spawn, launch: d.launch })
      const row = await m.create({ agentId: AGENT_ID, cwd, conversation: onDsh }, { callerBoxed: false })
      expect(methods(d.rec())).toEqual(['initialize', 'session/load'])
      expect(await turnsOf(m, row.id)).toEqual([
        ['user', 'fix the coupon'],
        ['assistant', 'done']
      ])
    })
  })

  it('an agent that offers neither is UNSUPPORTED_CAPABILITY, its process ended, and nothing is left', async () => {
    const a = agyRegistered({ history: HISTORY, turns: [] })
    const { m, spawns } = managerOf([a.reg], { spawn: a.spawn, checkVersion: AGY_VERSION })
    const told: string[] = []
    m.subscribe((id, s) => told.push(`${id.slice(0, 4)}:${s.type}`))
    const e = await errorOf(m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'UNSUPPORTED_CAPABILITY', agent: 'Google Antigravity' })
    expect(methods(a.rec())).toEqual(['initialize'])
    await until(() => !pidAlive(spawns[0].proc.pid))
    await nothingLeft(m)
    // Whoever heard it start hears it end
    expect(told.at(-1)).toBe('acp_:ended')
  })

  it('a load the agent refuses is a refusal, with no fallback to a new session and nothing left', async () => {
    const a = agyRegistered({ loadSession: true, loadError: { code: -32002, message: 'no such session' }, turns: [] })
    const { m, spawns } = managerOf([a.reg], { spawn: a.spawn, checkVersion: AGY_VERSION })
    const e = await errorOf(m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))
    expect(e.agent).toBe('Google Antigravity')
    // Round 3 fix round, H2 (review I2): the agent started and refused the conversation, which is no start that failed
    // (UNKNOWN) and no retry changes: its own code
    expect(e).toMatchObject({ code: 'CONVERSATION_REFUSED', agent: 'Google Antigravity' })
    expect(methods(a.rec())).toEqual(['initialize', 'session/load'])
    await until(() => !pidAlive(spawns[0].proc.pid))
    await nothingLeft(m)
  })

  it('a resume the agent refuses is CONVERSATION_REFUSED too; a sign-in it asks for, or a start that failed, keeps its own code', async () => {
    const resumed = agyRegistered({ sessionCapabilities: { resume: true }, loadError: { code: -32002, message: 'no such session' }, turns: [] })
    const r = managerOf([resumed.reg], { spawn: resumed.spawn, checkVersion: AGY_VERSION })
    expect(await errorOf(r.m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))).toMatchObject({ code: 'CONVERSATION_REFUSED', agent: 'Google Antigravity' })
    expect(methods(resumed.rec())).toEqual(['initialize', 'session/resume'])
    await nothingLeft(r.m)
    // The agent's sign-in error answer to the open is a sign-in, as a start's is
    const signIn = agyRegistered({ loadSession: true, loadError: { code: -32000, message: 'Authentication required' }, turns: [] })
    const g = managerOf([signIn.reg], { spawn: signIn.spawn, checkVersion: AGY_VERSION })
    expect(await errorOf(g.m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))).toMatchObject({ code: 'AUTH_REQUIRED' })
    await nothingLeft(g.m)
    // An initialize the agent refused is a start that failed, before any handshake
    const broken = agyRegistered({ loadSession: true, initializeError: { code: -32603, message: 'internal' }, turns: [] })
    const b = managerOf([broken.reg], { spawn: broken.spawn, checkVersion: AGY_VERSION })
    expect(await errorOf(b.m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))).toMatchObject({ code: 'UNKNOWN', agent: 'Google Antigravity' })
    await nothingLeft(b.m)
  })

  it("the store is checked against the agent and OpenCode's version, as an agent terminal's start checks it, before anything is spawned or written", async () => {
    const opencode: ExternalReviewer = { id: 'ext_0000beef', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' }
    const plain = registered({ turns: [] })
    const cases: Array<[ExternalReviewer, { id: string; store: 'agy' | 'opencode-v1' | 'opencode-v2' }, string | null, string, Record<string, unknown> | undefined]> = [
      // Another agent's conversation, and an agent of neither preset
      [opencode, { id: CONV, store: 'agy' }, '1.2.3', 'CONVERSATION_AGENT_MISMATCH', undefined],
      [plain.reg, { id: CONV, store: 'agy' }, null, 'CONVERSATION_AGENT_MISMATCH', undefined],
      // OpenCode's version could not be read, even afresh
      [opencode, { id: SES, store: 'opencode-v2' }, null, 'CONVERSATION_VERSION_UNKNOWN', undefined],
      // Its major against the store's
      [opencode, { id: SES, store: 'opencode-v2' }, '1.2.3', 'CONVERSATION_STORE_MISMATCH', { store: 'opencode-v2', agentMajor: 1 }],
      [opencode, { id: SES, store: 'opencode-v1' }, '2.0.1', 'CONVERSATION_STORE_MISMATCH', { store: 'opencode-v1', agentMajor: 2 }]
    ]
    for (const [reg, conv, version, code, details] of cases) {
      const reads: Array<{ fresh?: boolean }> = []
      const spawn = neverSpawn()
      const { m, spawns } = managerOf([reg], {
        spawn,
        checkVersion: async (_a, _e, o) => {
          reads.push(o ?? {})
          return reg.preset === 'opencode' ? { version, min: null, refusal: null } : null
        }
      })
      const e = (await errorOf(m.create({ agentId: reg.id, cwd, conversation: conv }, { callerBoxed: false }))) as Error & { code?: string; details?: unknown }
      expect(e.code, code).toBe(code)
      if (details !== undefined) expect(e.details).toEqual(details)
      expect(spawns).toEqual([])
      expect(spawn, code).not.toHaveBeenCalled()
      await nothingLeft(m)
      // An unreadable OpenCode version is read once more, afresh, as the terminal's start reads it
      if (code === 'CONVERSATION_VERSION_UNKNOWN') expect(reads).toEqual([{}, { fresh: true, timeoutMs: 15_000 }])
    }
  })

  it("is refused in the terminal start's order: Enforce, the registration, then a conversation held elsewhere", async () => {
    const a = agyRegistered({ loadSession: true, turns: [] })
    const enforced = managerOf([a.reg], { spawn: a.spawn, checkVersion: AGY_VERSION, policyMode: async () => 'enforce', conversationHolder: () => 'agt_0123456789ab' })
    expect((await errorOf(enforced.m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))).message).toContain('ENFORCE_UNAVAILABLE: acp-agent')
    const unknown = managerOf([a.reg], { spawn: a.spawn, checkVersion: AGY_VERSION, conversationHolder: () => 'agt_0123456789ab' })
    expect(await errorOf(unknown.m.create({ agentId: 'ext_0000ffff', cwd, conversation }, { callerBoxed: false }))).toMatchObject({ code: 'NOT_FOUND' })
    // A conversation held is refused before the folder is looked at
    const held = await errorOf(unknown.m.create({ agentId: AGENT_ID, cwd: path.join(root, 'gone'), conversation }, { callerBoxed: false }))
    expect(held).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: 'agt_0123456789ab' } })
    expect([...enforced.spawns, ...unknown.spawns]).toEqual([])
    await nothingLeft(unknown.m)
  })

  // Round 3 fix round, H6 (review Minor 4): a registration of an agent that keeps no such conversations (neither
  // Antigravity's nor OpenCode's preset) is refused where the terminal refuses one that opens no terminal: after the
  // registration, before a conversation held elsewhere, the folder and any read of its version
  it('a registration of another preset is CONVERSATION_AGENT_MISMATCH before the holder, the folder and the version are looked at', async () => {
    const plain = registered({ turns: [] })
    const asked: string[] = []
    const reads: string[] = []
    const { m, spawns } = managerOf([plain.reg], {
      checkVersion: async (r) => (reads.push(r.id), null),
      conversationHolder: (c) => (asked.push(c), 'agt_0123456789ab')
    })
    const e = await errorOf(m.create({ agentId: AGENT_ID, cwd: path.join(root, 'gone'), conversation }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'CONVERSATION_AGENT_MISMATCH', agent: 'Fake Agent' })
    expect(asked).toEqual([])
    expect(reads).toEqual([])
    expect(spawns).toEqual([])
    await nothingLeft(m)
  })

  // CONVERSATION_OPEN both ways (review I4 of step 6): the Host's agent terminals ask this manager which chat session holds a
  // conversation, and this manager asks them
  it('a conversation an agent terminal session holds is CONVERSATION_OPEN naming it, and nothing is spawned or written', async () => {
    const a = agyRegistered({ loadSession: true, turns: [] })
    const asked: string[] = []
    const { m, spawns } = managerOf([a.reg], {
      spawn: a.spawn,
      checkVersion: AGY_VERSION,
      conversationHolder: (c) => (asked.push(c), c === CONV ? 'agt_0123456789ab' : undefined)
    })
    const e = await errorOf(m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: 'agt_0123456789ab' } })
    expect(asked).toEqual([CONV])
    expect(spawns).toEqual([])
    await nothingLeft(m)
  })

  it('names the live chat session that holds a conversation, for the agent terminals and for its own next start, and none once it ended', async () => {
    const a = agyRegistered({ loadSession: true, sessionCapabilities: { close: true }, turns: [] })
    const { m, spawns } = managerOf([a.reg], { spawn: a.spawn, checkVersion: AGY_VERSION })
    expect(m.conversationHolder(CONV)).toBeUndefined()
    const row = await m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false })
    expect(m.conversationHolder(CONV)).toBe(row.id)
    const e = await errorOf(m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: row.id } })
    expect(spawns).toHaveLength(1)
    await m.stop(row.id)
    expect(m.conversationHolder(CONV)).toBeUndefined()
    const again = await m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false })
    expect(again.id).not.toBe(row.id)
    expect(spawns).toHaveLength(2)
  })

  it('two starts on one conversation at once open it once, and the second names the first while it starts', async () => {
    const a = agyRegistered({ loadSession: true, turns: [] })
    const { m, spawns } = managerOf([a.reg], { spawn: a.spawn, checkVersion: AGY_VERSION })
    const o = { agentId: AGENT_ID, cwd, conversation }
    const first = m.create(o, { callerBoxed: false })
    // Held from its check on, while it starts
    const claimed = await until(() => m.conversationHolder(CONV))
    expect(claimed).toMatch(/^acp_[0-9a-f]{12}$/)
    const e = await errorOf(m.create(o, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: claimed } })
    expect((await first).id).toBe(claimed)
    expect(spawns).toHaveLength(1)
    // Asked in the same instant, one wins
    const next = agyRegistered({ loadSession: true, turns: [] })
    const other = managerOf([next.reg], { spawn: next.spawn, checkVersion: AGY_VERSION })
    const both = await Promise.allSettled([other.m.create(o, { callerBoxed: false }), other.m.create(o, { callerBoxed: false })])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(both.find((r): r is PromiseRejectedResult => r.status === 'rejected')!.reason).toMatchObject({ code: 'CONVERSATION_OPEN' })
    expect(other.spawns).toHaveLength(1)
  })

  it('a plain chat start asks nothing of the agent terminals and opens a new session as before', async () => {
    const { reg, rec } = registered({ loadSession: true, turns: [] })
    const asked: string[] = []
    const { m } = managerOf([reg], { conversationHolder: (c) => (asked.push(c), 'agt_0123456789ab') })
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(row.lifecycle).toBe('ready')
    expect(methods(rec())).toEqual(['initialize', 'session/new'])
    expect(asked).toEqual([])
  })
})

// Release step 7, Task 1: the name a person gives an agent chat session, kept on its record by the Host. It is the row's
// title while it is set, and the state the app is told carries it.
describe('the name a person gives a chat session (release step 7, Task 1)', () => {
  /** The manager as the Host's push reads it (host/index.ts acpView). */
  const viewOf = (m: AcpSessionManager) => ({
    subscribe: (cb: (id: string, s: AcpSessionSignal) => void) => m.subscribe(cb),
    live: () => m.live(),
    stateOf: (id: string) => {
      const t = m.turnOf(id)
      return t === undefined ? null : { status: t.status, prompt: t.prompt === null ? null : ('permission' as const) }
    },
    recordOf: (id: string) => m.record(id) ?? null
  })

  it('rename writes the name to the record, the next row has it as its title, and the app is told it in a state', async () => {
    const { reg } = registered({ turns: [] })
    const { m } = managerOf([reg])
    const row = await m.create({ agentId: AGENT_ID, cwd, title: 'Start title' }, { callerBoxed: false })
    const told: Array<{ s: AcpSessionSignal; customTitle?: string }> = []
    m.subscribe((id, s) => told.push({ s, customTitle: m.record(id)?.customTitle }))
    const sent: HostMessage[] = []
    attachAcpSessionPush({ acp: viewOf(m), broadcast: (msg) => sent.push(msg) })

    expect(await m.rename(row.id, '쿠폰 고치기')).toBe(true)
    expect(await onDisk(row.id)).toMatchObject({ title: 'Start title', customTitle: '쿠폰 고치기' })
    expect(m.rows().find((r) => r.id === row.id)).toMatchObject({ title: '쿠폰 고치기', customTitle: '쿠폰 고치기' })
    expect(m.record(row.id)).toMatchObject({ title: 'Start title', customTitle: '쿠폰 고치기' })
    expect(m.live()).toEqual([{ id: row.id, cwd, title: '쿠폰 고치기' }])
    // Told once, as the status it stands in, the record already holding the name
    expect(told).toEqual([{ s: { type: 'status', status: 'idle' }, customTitle: '쿠폰 고치기' }])
    expect(sent).toEqual([expect.objectContaining({ t: 'acp-session-state', id: row.id, status: 'idle', title: 'Start title', customTitle: '쿠폰 고치기' })])

    // Normalized as the command normalizes it
    expect(await m.rename(row.id, '  쿠폰\t다시 ')).toBe(true)
    expect(m.record(row.id)?.customTitle).toBe('쿠폰 다시')

    // Cleared: the field goes from the record, and the row's title is the start title again
    expect(await m.rename(row.id, null)).toBe(true)
    expect(await onDisk(row.id)).not.toHaveProperty('customTitle')
    const cleared = m.rows().find((r) => r.id === row.id)
    expect(cleared?.title).toBe('Start title')
    expect(cleared).not.toHaveProperty('customTitle')
    expect(sent.at(-1)).toMatchObject({ id: row.id, customTitle: null })
    await m.stop(row.id)
  })

  it('an unknown id is false, and nothing is written or told', async () => {
    const { reg } = registered({ turns: [] })
    const { m } = managerOf([reg])
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    const before = JSON.stringify(await readAcpRegistry(profileDir))
    const told: string[] = []
    m.subscribe((id) => told.push(id))
    expect(await m.rename('acp_000000000000', '쿠폰 고치기')).toBe(false)
    expect(JSON.stringify(await readAcpRegistry(profileDir))).toBe(before)
    expect(told).toEqual([])
    await m.stop(row.id)
  })

  it('an ended session is renamed with no state told, and keeps its name across a Host restart', async () => {
    const { reg } = registered({ turns: [] })
    const { m, spawns } = managerOf([reg])
    const row = await m.create({ agentId: AGENT_ID, cwd, title: 'T' }, { callerBoxed: false })
    await m.stop(row.id)
    await until(() => !pidAlive(spawns[0].proc.pid))
    const told: string[] = []
    m.subscribe((id) => told.push(id))
    expect(await m.rename(row.id, '쿠폰 고치기')).toBe(true)
    expect(told).toEqual([])
    await m.dispose()
    const next = managerOf([reg]).m
    await next.start()
    expect(next.rows().find((r) => r.id === row.id)).toMatchObject({ title: '쿠폰 고치기', customTitle: '쿠폰 고치기' })
  })

  // A rename's push repeats the status the session stands in: a permission card still open is not a second needs-you
  it('a session waiting on a card is told it again with the name, and nothing else moves', async () => {
    const OPTIONS = [
      { optionId: 'allow-1', kind: 'allow_once', name: 'Allow' },
      { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' }
    ]
    const { reg } = registered({ turns: [[{ permission: { toolCall: { toolCallId: 't1', title: 'Edit a.txt', kind: 'edit' }, options: OPTIONS }, id: 'perm-1' }, { stop: 'end_turn' }]] })
    const { m } = managerOf([reg], { permissionMode: async () => 'manual' })
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(row.id, 'edit it')
    await until(() => m.record(row.id)!.lifecycle === 'awaitingApproval')
    const told: AcpSessionSignal[] = []
    m.subscribe((_id, s) => told.push(s))
    expect(await m.rename(row.id, '쿠폰 고치기')).toBe(true)
    expect(told).toEqual([{ type: 'status', status: 'waiting', prompt: 'permission' }])
    expect(m.record(row.id)!.lifecycle).toBe('awaitingApproval')
    expect(m.gate.open(row.id)).toHaveLength(1)
    await m.stop(row.id)
  })
})

// Model profiles (design 3.3, 3.10): an OpenCode chat started on a profile gets the profile's inline config in its
// environment (startable), and its record and row hold what it started on, beside its binding, never in it. The port is a
// fake: no test reaches an Ollama.
describe('a model profile', () => {
  const V2 = async () => ({ version: '2.5.1', min: null, refusal: null })
  const at = '2026-12-13T00:00:00.000Z'
  const profileOf = (over: Partial<ModelProfile> = {}): ModelProfile => ({
    id: 'mp_0123456789ab',
    revision: 2,
    name: 'GPT OSS',
    agentProviderId: 'opencode',
    modelProviderId: 'ollama',
    modelId: 'gpt-oss:20b',
    runtimeId: 'local',
    authKind: 'local-no-auth',
    endpoint: { baseUrl: 'http://127.0.0.1:11434' },
    billingKind: 'local',
    allowInCollaboration: false,
    status: 'active',
    createdAt: at,
    updatedAt: at,
    ...over
  })
  const GPT = profileOf()
  const QWEN = profileOf({ id: 'mp_aaaaaaaaaaaa', name: 'Qwen', modelId: 'qwen3:4b', revision: 1 })
  const OLD = profileOf({ id: 'mp_bbbbbbbbbbbb', name: 'Old', status: 'archived', archivedAt: at })
  function portOf(profiles: ModelProfile[], check: (p: ModelProfile) => Promise<{ ok: true } | { ok: false; reason: OllamaFailure }> = async () => ({ ok: true })) {
    const checks: Array<{ id: string; allowed: readonly string[] }> = []
    const port: ModelProfilesPort = {
      read: async () => ({ version: 1, profiles, allowedEndpoints: ['http://10.0.0.5:11434'] }),
      check: async (p, allowed) => {
        checks.push({ id: p.id, allowed })
        return check(p)
      }
    }
    return { port, checks }
  }
  /** The scripted agent as a registration of OpenCode's preset: its program is `opencode.exe` in the fakes folder, which
   *  the scripted factory never runs. `loadSession`: it offers session/load, for a start on a past conversation.
   *  As OpenCode does, it offers its model option (`model`, its values `provider/model`) with every open: `models` its
   *  values (null: no model option at all), `current` the one it is on at first. It stays on the model it was last on,
   *  every process of it, as 2.x goes on with a conversation's last model whatever its config says (Run 3). A
   *  session/set_config_option of a value it offers is confirmed (`set: 'take'`), answered with an error (`'refuse'`),
   *  answered with an error by an agent that exits as it answers (`'refuse-and-exit'`, its end seen before the answer is
   *  read) or right after (`'refuse-then-exit'`, once the answer is read), never answered by one that exits (`'exit'`),
   *  or answered with the model it was on (`'ignore'`); `answerSetsWith` changes that from then on.
   *  `usage`: each prompt result's usage, in order. `lines`: what it was sent, oldest first. */
  function opencodeScripted(
    o: {
      loadSession?: boolean
      models?: string[] | null
      current?: string
      set?: 'take' | 'refuse' | 'refuse-and-exit' | 'refuse-then-exit' | 'exit' | 'ignore'
      usage?: Array<Record<string, unknown> | undefined>
    } = {}
  ) {
    const lines: AgentLine[] = []
    const models = o.models === undefined ? ['ollama/gpt-oss:20b', 'ollama/qwen3:4b'] : o.models
    let current = o.current ?? models?.[0] ?? ''
    let setMode = o.set
    let prompts = 0
    const optionsNow = (): Array<Record<string, unknown>> =>
      models === null ? [] : [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: current, options: models.map((m) => ({ value: m, name: m })) }]
    const a = scriptedAgent({
      on: (msg, say, exit) => {
        lines.push(msg)
        const answer = (result: object): void => void setImmediate(() => say({ id: msg.id, result }))
        if (msg.method === 'initialize') {
          if (o.loadSession !== true) return undefined
          answer({ protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'opencode', version: '2.5.1' } })
          return true
        }
        if (msg.method === 'session/new') answer({ sessionId: 's1', configOptions: optionsNow() })
        else if (msg.method === 'session/load' || msg.method === 'session/resume') answer({ configOptions: optionsNow() })
        else if (msg.method === 'session/set_config_option') {
          if (setMode === 'refuse') setImmediate(() => say({ id: msg.id, error: { code: -32602, message: 'that model cannot be used now' } }))
          else if (setMode === 'refuse-and-exit')
            setImmediate(() => {
              say({ id: msg.id, error: { code: -32602, message: 'that model cannot be used now' } })
              exit({ exitCode: 1 })
            })
          else if (setMode === 'refuse-then-exit')
            setImmediate(() => {
              say({ id: msg.id, error: { code: -32602, message: 'that model cannot be used now' } })
              void Promise.resolve()
                .then(() => undefined)
                .then(() => exit({ exitCode: 1 }))
            })
          else if (setMode === 'exit') setImmediate(() => exit({ exitCode: 1, stderrTail: 'out of memory' }))
          else {
            if (setMode !== 'ignore') current = String(msg.params?.value)
            answer({ configOptions: optionsNow() })
          }
        } else if (msg.method === 'session/prompt') {
          const usage = o.usage?.[prompts++]
          answer({ stopReason: 'end_turn', ...(usage !== undefined ? { usage } : {}) })
        } else return undefined
        return true
      }
    })
    const program = path.join(fakes, 'opencode.exe')
    fs.writeFileSync(program, '')
    const reg: ExternalReviewer = { id: AGENT_ID, name: 'OpenCode', command: program, args: ['acp'], preset: 'opencode' }
    const answerSetsWith = (m: typeof o.set): void => {
      setMode = m
    }
    return { ...a, reg, lines, answerSetsWith }
  }
  const configOf = (env: Record<string, string | undefined> | undefined): Record<string, unknown> => JSON.parse(String(env?.OPENCODE_CONFIG_CONTENT)) as Record<string, unknown>

  it("starts an OpenCode chat on the profile, by id or by name: the child's inline config, the record beside its binding, and the row", async () => {
    const a = opencodeScripted()
    const { port, checks } = portOf([GPT, QWEN])
    const { m, spawns } = managerOf([a.reg], { spawn: a.factory, checkVersion: V2, env: () => ({ PATH: process.env.PATH, OPENCODE_CONFIG_CONTENT: '{"theme":"dark"}' }), modelProfiles: port })
    const row = await m.create({ agentId: AGENT_ID, cwd, modelProfile: GPT.id }, { callerBoxed: false })
    expect(checks).toEqual([{ id: GPT.id, allowed: ['http://10.0.0.5:11434'] }])
    expect(spawns).toHaveLength(1)
    // The person's own inline config is kept; ACP children get no permission map there
    expect(configOf(spawns[0].opts.env)).toEqual({ theme: 'dark', ...opencodeProfileConfig(bindingOf(GPT)) })
    expect(row.model).toEqual(bindingOf(GPT))
    expect(m.rows()[0].model).toEqual(bindingOf(GPT))
    const rec = m.record(row.id)!
    expect(rec.modelBinding).toEqual(bindingOf(GPT))
    expect(rec.binding).not.toHaveProperty('modelBinding')
    expect((await onDisk(row.id))?.modelBinding).toEqual(bindingOf(GPT))
    const named = await m.create({ agentId: AGENT_ID, cwd, modelProfile: 'QWEN' }, { callerBoxed: false })
    expect(configOf(spawns[1].opts.env)).toMatchObject({ model: 'ollama/qwen3:4b' })
    expect(named.model).toEqual(bindingOf(QWEN))
    await m.stop(row.id)
    await m.stop(named.id)
  })

  it("the registration's env goes in before the profile's inline config, which has the last word", async () => {
    // Custom agents Task 6: a registration may not name OPENCODE_CONFIG_CONTENT (reserved); were a gate to answer it, the
    // profile's config is set after it all the same
    const a = opencodeScripted()
    const launch: LaunchGate = { check: async () => ({ ok: true, env: { MY_API_KEY: 'sk-test-profile-1', OPENCODE_CONFIG_CONTENT: '{"other":true}' }, secretNames: ['MY_API_KEY'] }) }
    const { m, spawns } = managerOf([a.reg], { spawn: a.factory, checkVersion: V2, env: () => ({ PATH: process.env.PATH }), modelProfiles: portOf([GPT]).port, launch })
    const row = await m.create({ agentId: AGENT_ID, cwd, modelProfile: GPT.id }, { callerBoxed: false })
    expect(spawns[0].opts.env?.MY_API_KEY).toBe('sk-test-profile-1')
    expect(configOf(spawns[0].opts.env)).toEqual(opencodeProfileConfig(bindingOf(GPT)))
    await m.stop(row.id)
  })

  it('a start without one is as before: no inline config added, no binding, no model on the row', async () => {
    const a = opencodeScripted()
    const { m, spawns } = managerOf([a.reg], { spawn: a.factory, checkVersion: V2, env: () => ({ PATH: process.env.PATH }), modelProfiles: portOf([GPT]).port })
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(spawns[0].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    expect(row).not.toHaveProperty('model')
    expect(m.record(row.id)).not.toHaveProperty('modelBinding')
    await m.stop(row.id)
  })

  it('a start on a past conversation takes it too', async () => {
    const a = opencodeScripted({ loadSession: true })
    const { m, spawns } = managerOf([a.reg], { spawn: a.factory, checkVersion: V2, env: () => ({ PATH: process.env.PATH }), modelProfiles: portOf([GPT]).port })
    const row = await m.create({ agentId: AGENT_ID, cwd, modelProfile: GPT.id, conversation: { id: 'ses_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3', store: 'opencode-v2' } }, { callerBoxed: false })
    expect(configOf(spawns[0].opts.env)).toEqual(opencodeProfileConfig(bindingOf(GPT)))
    expect(row.model).toEqual(bindingOf(GPT))
    expect(m.record(row.id)?.modelBinding).toEqual(bindingOf(GPT))
    await m.stop(row.id)
  })

  it('refuses an unknown or archived profile, another agent, and a failed check, and spawns and writes nothing', async () => {
    const plain = scriptedAgent()
    const cases: Array<[string, 'opencode' | 'plain', ModelProfilesPort | undefined, Record<string, unknown>]> = [
      ['mp_000000000000', 'opencode', portOf([GPT]).port, { code: 'MODEL_PROFILE_UNKNOWN' }],
      [GPT.id, 'opencode', undefined, { code: 'MODEL_PROFILE_UNKNOWN' }],
      [OLD.name, 'opencode', portOf([OLD]).port, { code: 'MODEL_PROFILE_ARCHIVED' }],
      [GPT.id, 'plain', portOf([GPT]).port, { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' }],
      [GPT.id, 'opencode', portOf([GPT], async () => ({ ok: false, reason: 'unreachable' })).port, { code: 'MODEL_PROFILE_CHECK_FAILED', reason: 'unreachable' }]
    ]
    for (const [modelProfile, which, port, expected] of cases) {
      const a = which === 'opencode' ? opencodeScripted() : plain
      const { m, spawns } = managerOf([a.reg], { spawn: a.factory, checkVersion: V2, ...(port !== undefined ? { modelProfiles: port } : {}) })
      expect(await errorOf(m.create({ agentId: AGENT_ID, cwd, modelProfile }, { callerBoxed: false })), String(expected.code)).toMatchObject(expected)
      expect(spawns).toEqual([])
      expect(m.rows()).toEqual([])
      expect(await readAcpRegistry(profileDir)).toEqual([])
    }
  })

  // Fix round 1: the profile's Ollama is asked only once the folder and the version gate have passed
  it("answers a missing folder and a refused version before asking the profile's Ollama", async () => {
    const a = opencodeScripted()
    const noFolder = portOf([GPT], async () => ({ ok: false, reason: 'unreachable' }))
    const one = managerOf([a.reg], { spawn: a.factory, checkVersion: V2, modelProfiles: noFolder.port })
    const missing = path.join(root, 'gone')
    expect((await errorOf(one.m.create({ agentId: AGENT_ID, cwd: missing, modelProfile: GPT.id }, { callerBoxed: false }))).message).toBe(`CWD_MISSING: ${missing} does not exist`)
    expect(noFolder.checks).toEqual([])
    const tooOld = portOf([GPT], async () => ({ ok: false, reason: 'unreachable' }))
    const two = managerOf([a.reg], {
      spawn: a.factory,
      checkVersion: async () => ({ version: '1.0.0', min: '1.19.6', refusal: 'OpenCode 1.0.0 is older than 1.19.6' }),
      modelProfiles: tooOld.port
    })
    expect(await errorOf(two.m.create({ agentId: AGENT_ID, cwd, modelProfile: GPT.id }, { callerBoxed: false }))).toMatchObject({ code: 'UNSUPPORTED_VERSION', agent: 'OpenCode' })
    expect(tooOld.checks).toEqual([])
    expect([...one.spawns, ...two.spawns]).toEqual([])
    expect(await readAcpRegistry(profileDir)).toEqual([])
  })

  // Review Focus 4: two chats started at once on different profiles each get their own model
  it('gives two starts at once on different profiles each its own model', async () => {
    const a = opencodeScripted()
    const other = path.join(root, 'other')
    fs.mkdirSync(other)
    const spawned: string[] = []
    const { port } = portOf([GPT, QWEN], async (p) => {
      // The first one's check answers once the second one spawned: the two are in flight together
      while (p.id === GPT.id && spawned.length === 0) await new Promise((r) => setTimeout(r, 5))
      return { ok: true }
    })
    const factory: ProcFactory = (file, args, opts) => {
      spawned.push(opts.cwd ?? '')
      return a.factory(file, args, opts)
    }
    const { m, spawns } = managerOf([a.reg], { spawn: factory, checkVersion: V2, env: () => ({ PATH: process.env.PATH }), modelProfiles: port })
    const [one, two] = await Promise.all([
      m.create({ agentId: AGENT_ID, cwd, modelProfile: GPT.id }, { callerBoxed: false }),
      m.create({ agentId: AGENT_ID, cwd: other, modelProfile: QWEN.id }, { callerBoxed: false })
    ])
    expect(spawned).toEqual([other, cwd])
    const byCwd = new Map(spawns.map((s) => [s.opts.cwd, s]))
    expect(configOf(byCwd.get(cwd)!.opts.env)).toEqual(opencodeProfileConfig(bindingOf(GPT)))
    expect(configOf(byCwd.get(other)!.opts.env)).toEqual(opencodeProfileConfig(bindingOf(QWEN)))
    expect([one.model?.modelId, two.model?.modelId]).toEqual(['gpt-oss:20b', 'qwen3:4b'])
    await m.stop(one.id)
    await m.stop(two.id)
  })

  // Task 7 (design 3.5): a chat reopened on its conversation, natively, by a checkpoint restart or as a new chat from
  // History, whose profile changed since. Refused MODEL_PROFILE_CHANGED before anything is spawned or written; accepted, it
  // starts on the profile as it is now. An ACP session takes the config's model at its open (measured, r12): no terminal
  // keeps its last model here, and no extra model is listed.
  describe('reopening a conversation whose profile changed', () => {
    const STARTED = profileOf({ revision: 1 })
    const MOVED = profileOf({ revision: 2, modelId: 'qwen3:4b' })
    const CONV = 'ses_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3'
    const CHANGED = { change: { kind: 'changed', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: STARTED.endpoint.baseUrl }, to: { modelId: 'qwen3:4b', baseUrl: STARTED.endpoint.baseUrl } }, terminalKeepsLast: false }
    function livePort(start: ModelProfile[]) {
      const profiles = [...start]
      const checks: string[] = []
      const reads: number[] = []
      const port: ModelProfilesPort = {
        read: async () => {
          reads.push(reads.length)
          return { version: 1, profiles, allowedEndpoints: [] }
        },
        check: async (p) => {
          checks.push(`${p.id}@${p.revision}`)
          return { ok: true }
        }
      }
      return { port, checks, reads, set: (next: ModelProfile[]) => void profiles.splice(0, profiles.length, ...next) }
    }
    /** A chat started on STARTED (or on nothing) by a Host that has ended since; the store then holds `now`, and the next
     *  Host is up with the session disconnected. */
    async function leftBehind(
      now: ModelProfile[],
      o: { profile?: boolean; conversation?: boolean; deps?: Partial<AcpSessionDeps>; agent?: Parameters<typeof opencodeScripted>[0]; unknown?: boolean } = {}
    ) {
      const a = opencodeScripted({ loadSession: true, ...o.agent })
      const live = livePort([STARTED])
      const deps = { spawn: a.factory, checkVersion: V2, env: () => ({ PATH: process.env.PATH }), modelProfiles: live.port }
      const first = managerOf([a.reg], deps)
      const row = await first.m.create(
        { agentId: AGENT_ID, cwd, ...(o.profile !== false ? { modelProfile: STARTED.id } : {}), ...(o.conversation === true ? { conversation: { id: CONV, store: 'opencode-v2' as const } } : {}) },
        { callerBoxed: false }
      )
      await first.m.dispose()
      // A session whose last end was not seen, left unknown rather than disconnected
      if (o.unknown === true) await writeAcpRegistry(profileDir, (await readAcpRegistry(profileDir)).map((r) => ({ ...r, lifecycle: 'unknown' as const })))
      live.set(now)
      live.checks.length = 0
      live.reads.length = 0
      const next = managerOf([a.reg], { ...deps, ...o.deps })
      await next.m.start()
      expect(next.m.record(row.id)?.lifecycle).toBe(o.unknown === true ? 'unknown' : 'disconnected')
      return { ...next, ...live, id: row.id, lines: a.lines, procs: a.procs, answerSetsWith: a.answerSetsWith }
    }

    it('refuses a native resume as MODEL_PROFILE_CHANGED and spawns, checks and writes nothing; accepted, it opens on the profile as it is now', async () => {
      const h = await leftBehind([MOVED])
      const before = await onDisk(h.id)
      const e = (await errorOf(h.m.resume(h.id, { checkpoint: false }, { callerBoxed: false }))) as Error & { code?: string; details?: unknown }
      expect(e.code).toBe('MODEL_PROFILE_CHANGED')
      expect(e.details).toEqual(CHANGED)
      expect(e.message).not.toMatch(/revision/)
      expect(h.spawns).toEqual([])
      expect(h.checks).toEqual([])
      expect(await onDisk(h.id)).toEqual(before)
      const row = await h.m.resume(h.id, { checkpoint: false, acceptModelChange: true }, { callerBoxed: false })
      expect(row).toMatchObject({ lifecycle: 'ready', model: bindingOf(MOVED) })
      // Task 12 real run, check 3: the rows any list reads carry the new revision as soon as the resume answers (the app's
      // chat tab takes the answer itself, AcpConversationPane onRow)
      expect(h.m.rows().find((r) => r.id === h.id)?.model).toEqual(bindingOf(MOVED))
      expect((await h.m.listRows()).find((r) => r.id === h.id)?.model?.revision).toBe(2)
      expect(h.checks).toEqual([`${MOVED.id}@2`])
      // No extra model: the chat takes the config's model
      expect(configOf(h.spawns[0].opts.env)).toEqual(opencodeProfileConfig(bindingOf(MOVED)))
      expect((await onDisk(h.id))?.modelBinding).toEqual(bindingOf(MOVED))
    })

    it('an archived or deleted profile is gone; accepted, the chat opens on OpenCode’s own settings and the record drops it', async () => {
      for (const now of [[profileOf({ revision: 1, status: 'archived', archivedAt: at })], []]) {
        const h = await leftBehind(now)
        const e = (await errorOf(h.m.resume(h.id, { checkpoint: false }, { callerBoxed: false }))) as Error & { code?: string; details?: unknown }
        expect(e).toMatchObject({ code: 'MODEL_PROFILE_CHANGED', details: { change: { kind: 'gone', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: STARTED.endpoint.baseUrl } }, terminalKeepsLast: false } })
        expect(h.spawns).toEqual([])
        const row = await h.m.resume(h.id, { checkpoint: false, acceptModelChange: true }, { callerBoxed: false })
        expect(h.spawns[0].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
        expect(h.checks).toEqual([])
        expect(row).not.toHaveProperty('model')
        expect(await onDisk(h.id)).not.toHaveProperty('modelBinding')
        await h.m.dispose()
      }
    })

    it('a profile that has not changed is put on again at a native resume, and its Ollama is checked', async () => {
      const h = await leftBehind([STARTED])
      const row = await h.m.resume(h.id, { checkpoint: false }, { callerBoxed: false })
      expect(h.checks).toEqual([`${STARTED.id}@1`])
      expect(configOf(h.spawns[0].opts.env)).toEqual(opencodeProfileConfig(bindingOf(STARTED)))
      expect(row.model).toEqual(bindingOf(STARTED))
    })

    it('a record without a binding resumes as before: no profile read, no inline config', async () => {
      const h = await leftBehind([MOVED], { profile: false })
      const row = await h.m.resume(h.id, { checkpoint: false, acceptModelChange: true }, { callerBoxed: false })
      expect(h.reads).toEqual([])
      expect(h.spawns[0].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
      expect(row).not.toHaveProperty('model')
    })

    it('a checkpoint restart is refused the same way, closing nothing; accepted, the new session is on the profile as it is now', async () => {
      const h = await leftBehind([MOVED])
      const e = (await errorOf(h.m.resume(h.id, { checkpoint: true }, { callerBoxed: false }))) as Error & { code?: string; details?: unknown }
      expect(e.code).toBe('MODEL_PROFILE_CHANGED')
      expect(e.details).toEqual(CHANGED)
      expect(h.spawns).toEqual([])
      expect(h.m.record(h.id)?.lifecycle).toBe('disconnected')
      expect((await readAcpRegistry(profileDir)).map((r) => r.id)).toEqual([h.id])
      const row = await h.m.resume(h.id, { checkpoint: true, acceptModelChange: true }, { callerBoxed: false })
      expect(row).toMatchObject({ restartOf: h.id, model: bindingOf(MOVED) })
      expect(configOf(h.spawns[0].opts.env)).toEqual(opencodeProfileConfig(bindingOf(MOVED)))
      expect((await onDisk(row.id))?.modelBinding).toEqual(bindingOf(MOVED))
    })

    it('a new chat on the conversation from History is refused the same way, and accepted opens on the profile as it is now', async () => {
      const h = await leftBehind([MOVED], { conversation: true })
      expect(h.m.record(h.id)?.binding.providerSessionId).toBe(CONV)
      const conversation = { id: CONV, store: 'opencode-v2' as const }
      const e = (await errorOf(h.m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))) as Error & { code?: string; details?: unknown }
      expect(e.code).toBe('MODEL_PROFILE_CHANGED')
      expect(e.details).toEqual(CHANGED)
      expect(h.spawns).toEqual([])
      expect((await readAcpRegistry(profileDir)).map((r) => r.id)).toEqual([h.id])
      const row = await h.m.create({ agentId: AGENT_ID, cwd, conversation, acceptModelChange: true }, { callerBoxed: false })
      expect(row.id).not.toBe(h.id)
      expect(row.model).toEqual(bindingOf(MOVED))
      expect(configOf(h.spawns[0].opts.env)).toEqual(opencodeProfileConfig(bindingOf(MOVED)))
      expect((await onDisk(row.id))?.modelBinding).toEqual(bindingOf(MOVED))
    })

    // Fix round 1 of Task 7 (the controller's rulings 2 to 4)
    it('History compares against the conversation’s last session, with or without a profile', async () => {
      const h = await leftBehind([], { conversation: true })
      const conversation = { id: CONV, store: 'opencode-v2' as const }
      const open = (accept = false) => h.m.create({ agentId: AGENT_ID, cwd, conversation, ...(accept ? { acceptModelChange: true } : {}) }, { callerBoxed: false })
      expect((await errorOf(open())).code).toBe('MODEL_PROFILE_CHANGED')
      const gone = await open(true)
      expect(gone).not.toHaveProperty('model')
      expect((await onDisk(gone.id))?.startedAt).toBeDefined()
      await h.m.stop(gone.id)
      // The last session ran on OpenCode's own settings: nothing to compare
      const readsBefore = h.reads.length
      const again = await open()
      expect(again).not.toHaveProperty('model')
      expect(h.reads.length).toBe(readsBefore)
      await h.m.stop(again.id)
      // The profile restored: still none, and no question, since the last session ran without one
      h.set([STARTED])
      const restored = await open()
      expect(restored).not.toHaveProperty('model')
      expect(h.spawns.at(-1)?.opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    })

    it('a conversation last open in a terminal on a profile is held to it in a new chat, which lists no earlier model; a later chat wins', async () => {
      const later = new Date(Date.now() + 3_600_000).toISOString()
      const earlier = new Date(Date.now() - 3_600_000).toISOString()
      const conversation = { id: CONV, store: 'opencode-v2' as const }
      // No chat ever held it; a terminal on STARTED did, and kept an earlier model
      const fromTerminal = await leftBehind([MOVED], { profile: false, deps: { conversationBinding: () => ({ binding: bindingOf(STARTED), kept: ['llama3:8b'], at: later }) } })
      const e = (await errorOf(fromTerminal.m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))) as Error & { code?: string; details?: unknown }
      expect(e.code).toBe('MODEL_PROFILE_CHANGED')
      expect(e.details).toEqual(CHANGED)
      expect(fromTerminal.spawns).toEqual([])
      const row = await fromTerminal.m.create({ agentId: AGENT_ID, cwd, conversation, acceptModelChange: true }, { callerBoxed: false })
      expect(row.model).toEqual(bindingOf(MOVED))
      expect(configOf(fromTerminal.spawns[0].opts.env)).toEqual(opencodeProfileConfig(bindingOf(MOVED)))
      await fromTerminal.m.dispose()
      // A terminal session before the chat on a profile: the chat's own is compared
      const terminalEarlier = await leftBehind([MOVED], { conversation: true, deps: { conversationBinding: () => ({ at: earlier }) } })
      expect((await errorOf(terminalEarlier.m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false }))).code).toBe('MODEL_PROFILE_CHANGED')
      await terminalEarlier.m.dispose()
      // A terminal session after it on OpenCode's own settings: nothing to compare
      const terminalLater = await leftBehind([MOVED], { conversation: true, deps: { conversationBinding: () => ({ at: later }) } })
      expect(await terminalLater.m.create({ agentId: AGENT_ID, cwd, conversation }, { callerBoxed: false })).not.toHaveProperty('model')
    })

    it('tells the terminals the profile and the start of its last session on a conversation', async () => {
      const h = await leftBehind([STARTED], { conversation: true })
      const first = h.m.record(h.id)?.startedAt
      expect(first).toBeDefined()
      expect(h.m.conversationBinding(CONV)).toEqual({ binding: bindingOf(STARTED), at: first })
      expect(h.m.conversationBinding('ses_' + 'zzzzzzzzzzzzzzzzzzzzzzzzzz')).toBeUndefined()
      // A native resume starts it again
      await h.m.resume(h.id, { checkpoint: false }, { callerBoxed: false })
      const second = h.m.record(h.id)?.startedAt
      expect(h.m.conversationBinding(CONV)?.at).toBe(second)
      expect(second! > first!).toBe(true)
    })

    it('a profile edited and edited back to the same model and address is no change: put on again, the record on the new revision', async () => {
      const back = profileOf({ revision: 3 })
      const h = await leftBehind([back])
      const row = await h.m.resume(h.id, { checkpoint: false }, { callerBoxed: false })
      expect(h.checks).toEqual([`${back.id}@3`])
      expect(row.model).toEqual(bindingOf(back))
      expect((await onDisk(h.id))?.modelBinding).toEqual(bindingOf(back))
    })

    it('a new chat on the conversation that names a profile itself starts on that one, with nothing compared', async () => {
      const other = profileOf({ id: 'mp_aaaaaaaaaaaa', name: 'Qwen', modelId: 'qwen3:4b', revision: 1 })
      const h = await leftBehind([MOVED, other], { conversation: true })
      const row = await h.m.create({ agentId: AGENT_ID, cwd, conversation: { id: CONV, store: 'opencode-v2' }, modelProfile: other.id }, { callerBoxed: false })
      expect(row.model).toEqual(bindingOf(other))
      expect(configOf(h.spawns[0].opts.env)).toEqual(opencodeProfileConfig(bindingOf(other)))
    })

    // Ruling 29 (task-12-run-report.md, Run 3): OpenCode 2.x goes on with a conversation's last model when it loads it,
    // whatever its config says, so every reopen of a chat on a model profile (a native resume, a new chat on its
    // conversation from History) sets the chat's model option to the profile's model once the conversation is open and
    // before anything is sent. A model picked in the chat before is not kept. No silent fallback: an agent that offers no
    // model option, does not offer the profile's model or does not take it leaves the reopen refused
    // MODEL_PROFILE_NOT_SELECTABLE, its agent closed and the session as it was
    describe("a reopened chat answers on its profile's model (ruling 29)", () => {
      const asked = (lines: AgentLine[]): string[] => lines.flatMap((l) => (l.method !== undefined ? [l.method] : []))
      const setsOf = (lines: AgentLine[]): Array<Record<string, unknown> | undefined> =>
        lines.filter((l) => l.method === 'session/set_config_option').map((l) => ({ configId: l.params?.configId, value: l.params?.value }))
      const modelNow = (options: Array<{ category?: string; currentValue: unknown }> | undefined): unknown => options?.find((o) => o.category === 'model')?.currentValue

      it("sets the model option to the binding's after the load and before the first prompt, though the load named another model", async () => {
        const h = await leftBehind([MOVED])
        const from = h.lines.length
        const row = await h.m.resume(h.id, { checkpoint: false, acceptModelChange: true }, { callerBoxed: false })
        expect(row).toMatchObject({ lifecycle: 'ready', model: bindingOf(MOVED) })
        expect(setsOf(h.lines.slice(from))).toEqual([{ configId: 'model', value: 'ollama/qwen3:4b' }])
        // The options the app reads once the resume answers are the ones after the set, on the record and on the disk
        expect(modelNow(h.m.facts(h.id)?.configOptions)).toBe('ollama/qwen3:4b')
        expect(modelNow((await onDisk(h.id))?.configOptions)).toBe('ollama/qwen3:4b')
        // Journaled as the agent confirmed it
        expect(ofKind<{ configOptions?: unknown[] }>(h.id, 'config.updated').at(-1)?.configOptions).toEqual([expect.objectContaining({ currentValue: 'ollama/qwen3:4b' })])
        await h.m.send(h.id, 'go')
        await until(() => h.m.record(h.id)?.lifecycle === 'ready')
        expect(asked(h.lines.slice(from))).toEqual(['initialize', 'session/load', 'session/set_config_option', 'session/prompt'])
      })

      // Requirement 4: the usage follows the model that answers
      it("keys the reopened chat's next turn under the binding's model, though the load said another model before the set", async () => {
        const h = await leftBehind([MOVED], { agent: { usage: [{ inputTokens: 3, outputTokens: 1, totalTokens: 4 }] } })
        await h.m.resume(h.id, { checkpoint: false, acceptModelChange: true }, { callerBoxed: false })
        await h.m.send(h.id, 'go')
        await until(() => h.m.record(h.id)?.usage !== undefined && h.m.record(h.id)?.lifecycle === 'ready')
        expect(h.m.record(h.id)?.usage).toEqual([
          { agentId: AGENT_ID, modelProviderId: 'ollama', modelId: 'qwen3:4b', modelProfileId: MOVED.id, runtimeId: 'local', billingKind: 'local', attempts: 1, tokens: { input: 3, output: 1, total: 4 } }
        ])
      })

      it('sets it once again when the agent is already on it (1.x takes the config’s model), and a model picked in the chat before is not kept', async () => {
        const h = await leftBehind([STARTED])
        const from = h.lines.length
        await h.m.resume(h.id, { checkpoint: false }, { callerBoxed: false })
        expect(setsOf(h.lines.slice(from))).toEqual([{ configId: 'model', value: 'ollama/gpt-oss:20b' }])
        // A person picks another model in the chat; the agent's process then ends
        await h.m.setOption(h.id, 'model', 'ollama/qwen3:4b')
        h.spawns.at(-1)!.proc.kill()
        await until(() => h.m.record(h.id)?.lifecycle === 'disconnected')
        const again = h.lines.length
        await h.m.resume(h.id, { checkpoint: false }, { callerBoxed: false })
        expect(setsOf(h.lines.slice(again))).toEqual([{ configId: 'model', value: 'ollama/gpt-oss:20b' }])
        expect(modelNow(h.m.facts(h.id)?.configOptions)).toBe('ollama/gpt-oss:20b')
      })

      it('a chat on no profile is not touched: no set at its resume', async () => {
        const h = await leftBehind([MOVED], { profile: false })
        const from = h.lines.length
        await h.m.resume(h.id, { checkpoint: false }, { callerBoxed: false })
        expect(setsOf(h.lines.slice(from))).toEqual([])
      })

      it('another agent’s chat is not touched, though it offers a model option', async () => {
        const a = opencodeScripted({ loadSession: true })
        const program = path.join(fakes, 'other-agent.exe')
        fs.writeFileSync(program, '')
        const plain: ExternalReviewer = { id: AGENT_ID, name: 'Other', command: program, args: [] }
        const first = managerOf([plain], { spawn: a.factory, env: () => ({ PATH: process.env.PATH }) })
        const row = await first.m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
        await first.m.dispose()
        const next = managerOf([plain], { spawn: a.factory, env: () => ({ PATH: process.env.PATH }) })
        await next.m.start()
        const from = a.lines.length
        expect(await next.m.resume(row.id, { checkpoint: false }, { callerBoxed: false })).toMatchObject({ lifecycle: 'ready' })
        expect(setsOf(a.lines.slice(from))).toEqual([])
      })

      it('a fresh start and a checkpoint restart start on the config’s model: no set', async () => {
        const h = await leftBehind([MOVED])
        const from = h.lines.length
        const restarted = await h.m.resume(h.id, { checkpoint: true, acceptModelChange: true }, { callerBoxed: false })
        expect(restarted.model).toEqual(bindingOf(MOVED))
        const fresh = await h.m.create({ agentId: AGENT_ID, cwd, modelProfile: MOVED.id }, { callerBoxed: false })
        expect(fresh.model).toEqual(bindingOf(MOVED))
        expect(asked(h.lines.slice(from))).not.toContain('session/set_config_option')
      })

      it.each([
        ['offers no model option', { models: null }, 'no-model-option', false],
        ["does not offer the profile's model", { models: ['ollama/gpt-oss:20b'] }, 'model-not-offered', false],
        ['refuses the set', { set: 'refuse' as const }, 'refused', true],
        ['refuses the set and ends right after', { set: 'refuse-then-exit' as const }, 'refused', true],
        ['confirms another model', { set: 'ignore' as const }, 'refused', true]
      ])('an agent that %s refuses the reopen MODEL_PROFILE_NOT_SELECTABLE: its agent closed, the session as it was', async (_what, agent, reason, setSent) => {
        const h = await leftBehind([MOVED], { agent })
        const rowBefore = h.m.rows().find((r) => r.id === h.id)
        const before = await onDisk(h.id)
        const from = h.lines.length
        const e = (await errorOf(h.m.resume(h.id, { checkpoint: false, acceptModelChange: true }, { callerBoxed: false }))) as Error & { code?: string; reason?: string }
        expect(e).toMatchObject({ code: 'MODEL_PROFILE_NOT_SELECTABLE', reason })
        expect(e.message).toContain('qwen3:4b')
        expect(e.message).not.toMatch(/revision/)
        expect(setsOf(h.lines.slice(from))).toHaveLength(setSent ? 1 : 0)
        // Nothing was sent to it, and its process is ended
        expect(asked(h.lines.slice(from))).not.toContain('session/prompt')
        expect(h.procs.at(-1)?.killed).toBe(true)
        await until(() => h.procs.at(-1)?.exitedAt !== null)
        // The row as it was, the record too: disconnected, on the binding it had, with the options it had
        expect(h.m.rows().find((r) => r.id === h.id)).toEqual(rowBefore)
        const after = await onDisk(h.id)
        expect(after?.lifecycle).toBe('disconnected')
        expect(after?.modelBinding).toEqual(bindingOf(STARTED))
        expect(after?.configOptions).toEqual(before?.configOptions)
        expect(after?.startedAt).toBe(before?.startedAt)
        expect(after).not.toHaveProperty('uncertain')
        expect(states(h.id).at(-1)).toBe('recovering>disconnected')
        expect(ofKind<{ code: string }>(h.id, 'error').at(-1)?.code).toBe('MODEL_PROFILE_NOT_SELECTABLE')
        // It can be asked again (not busy), and is refused the same way
        expect(await errorOf(h.m.resume(h.id, { checkpoint: false, acceptModelChange: true }, { callerBoxed: false }))).toMatchObject({ code: 'MODEL_PROFILE_NOT_SELECTABLE', reason })
      })

      it('a session left unknown stays unknown when the reopen is refused, with the options and the binding it had', async () => {
        const h = await leftBehind([MOVED], { agent: { models: ['ollama/gpt-oss:20b'] }, unknown: true })
        const before = await onDisk(h.id)
        expect(before?.lifecycle).toBe('unknown')
        expect(await errorOf(h.m.resume(h.id, { checkpoint: false, acceptModelChange: true }, { callerBoxed: false }))).toMatchObject({ code: 'MODEL_PROFILE_NOT_SELECTABLE' })
        expect(h.m.record(h.id)?.lifecycle).toBe('unknown')
        expect(states(h.id).at(-1)).toBe('recovering>unknown')
        // Put back as it was by the refusal of its model (refuseReopen), not left unknown by a failed resume (failResume)
        expect(ofKind<{ reason: string }>(h.id, 'session.state').at(-1)?.reason).toBe('model-not-selectable')
        const after = await onDisk(h.id)
        expect(after?.configOptions).toEqual(before?.configOptions)
        expect(after?.modelBinding).toEqual(bindingOf(STARTED))
      })

      it('a new chat on the conversation from History is set to the profile’s model before its first prompt', async () => {
        const h = await leftBehind([MOVED], { conversation: true })
        const from = h.lines.length
        const row = await h.m.create({ agentId: AGENT_ID, cwd, conversation: { id: CONV, store: 'opencode-v2' }, acceptModelChange: true, prompt: 'go on' }, { callerBoxed: false })
        expect(row.model).toEqual(bindingOf(MOVED))
        expect(asked(h.lines.slice(from))).toEqual(['initialize', 'session/load', 'session/set_config_option', 'session/prompt'])
        expect(setsOf(h.lines.slice(from))).toEqual([{ configId: 'model', value: 'ollama/qwen3:4b' }])
        expect(modelNow(h.m.facts(row.id)?.configOptions)).toBe('ollama/qwen3:4b')
      })

      it('a new chat on the conversation from History whose model cannot be set leaves nothing', async () => {
        const h = await leftBehind([MOVED], { conversation: true, agent: { models: ['ollama/gpt-oss:20b'] } })
        const from = h.lines.length
        const e = await errorOf(h.m.create({ agentId: AGENT_ID, cwd, conversation: { id: CONV, store: 'opencode-v2' }, acceptModelChange: true, prompt: 'go on' }, { callerBoxed: false }))
        expect(e).toMatchObject({ code: 'MODEL_PROFILE_NOT_SELECTABLE', reason: 'model-not-offered' })
        expect(asked(h.lines.slice(from))).not.toContain('session/prompt')
        expect(h.procs.at(-1)?.killed).toBe(true)
        expect(h.m.rows().map((r) => r.id)).toEqual([h.id])
        expect((await readAcpRegistry(profileDir)).map((r) => r.id)).toEqual([h.id])
      })

      // The conversation opened: a set the agent refuses is the model's refusal, never CONVERSATION_REFUSED, though the
      // agent ends right after answering; an agent that ends without answering is an agent's end
      it.each([
        ['refuses the set', 'refuse' as const, { code: 'MODEL_PROFILE_NOT_SELECTABLE', reason: 'refused' }],
        ['refuses the set and ends right after', 'refuse-then-exit' as const, { code: 'MODEL_PROFILE_NOT_SELECTABLE', reason: 'refused' }],
        // The connection saw the end before it read the answer: the end is what it reports
        ['ends as it refuses the set', 'refuse-and-exit' as const, { message: expect.stringContaining('exited with code 1') }],
        ['ends before it answers the set', 'exit' as const, { message: expect.stringContaining('exited with code 1') }]
      ])('a new chat on the conversation from History whose agent %s is refused so and leaves nothing', async (_what, set, refusal) => {
        // The conversation's first session took its model; this agent answers the next set so
        const h = await leftBehind([MOVED], { conversation: true })
        h.answerSetsWith(set)
        const from = h.lines.length
        const e = await errorOf(h.m.create({ agentId: AGENT_ID, cwd, conversation: { id: CONV, store: 'opencode-v2' }, acceptModelChange: true, prompt: 'go on' }, { callerBoxed: false }))
        expect(e).toMatchObject(refusal)
        expect(e).not.toMatchObject({ code: 'CONVERSATION_REFUSED' })
        // An agent's end stays an agent's end, never the model's refusal
        if (set === 'refuse-and-exit' || set === 'exit') expect(e).not.toMatchObject({ code: 'MODEL_PROFILE_NOT_SELECTABLE' })
        expect(setsOf(h.lines.slice(from))).toHaveLength(1)
        expect(asked(h.lines.slice(from))).not.toContain('session/prompt')
        await until(() => h.procs.at(-1)?.exitedAt !== null)
        expect(h.m.rows().map((r) => r.id)).toEqual([h.id])
        expect((await readAcpRegistry(profileDir)).map((r) => r.id)).toEqual([h.id])
      })
    })
  })

  // Task 9 (design 3.9): what OpenCode's prompt result reports of each turn adds to the record, by model
  describe('usage by model', () => {
    /** OpenCode's model option, its current value `model` (`provider/model`). */
    const ocModel = (model = 'ollama/qwen3:4b') => ({ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: model, name: model.slice(model.indexOf('/') + 1) }] })
    /** The scripted agent offering OpenCode's model option at session/new (on `model`), each prompt answering the next of
     *  `usages` as its result's `usage` (none for undefined). `opencode`: registered as OpenCode's preset, else as another
     *  agent. */
    function reporting(usages: Array<Record<string, unknown> | undefined>, opencode = true, model?: string) {
      let n = 0
      const a = scriptedAgent({
        on: (msg, say) => {
          if (msg.method === 'session/new') {
            setImmediate(() => say({ id: msg.id, result: { sessionId: 's1', configOptions: [ocModel(model)] } }))
            return true
          }
          if (msg.method === 'session/prompt') {
            const usage = usages[n++]
            setImmediate(() => say({ id: msg.id, result: { stopReason: 'end_turn', ...(usage !== undefined ? { usage } : {}) } }))
            return true
          }
          return undefined
        }
      })
      if (!opencode) return a
      const program = path.join(fakes, 'opencode.exe')
      fs.writeFileSync(program, '')
      const reg: ExternalReviewer = { id: AGENT_ID, name: 'OpenCode', command: program, args: ['acp'], preset: 'opencode' }
      return { ...a, reg }
    }
    const turn = async (m: AcpSessionManager, id: string): Promise<void> => {
      await m.send(id, 'go')
      await until(() => m.record(id)?.lifecycle === 'ready')
    }

    it("adds each turn's prompt-result usage under the session's binding while its model option names the profile's model, and keeps it in the record on the disk", async () => {
      const a = reporting([{ inputTokens: 10, outputTokens: 2, totalTokens: 12 }, { inputTokens: 5, outputTokens: 1, thoughtTokens: 3, totalTokens: 9 }], true, 'ollama/gpt-oss:20b')
      const { m } = managerOf([a.reg], { spawn: a.factory, checkVersion: V2, env: () => ({ PATH: process.env.PATH }), modelProfiles: portOf([GPT]).port })
      const row = await m.create({ agentId: AGENT_ID, cwd, modelProfile: GPT.id }, { callerBoxed: false })
      expect(m.record(row.id)).not.toHaveProperty('usage')
      await turn(m, row.id)
      await turn(m, row.id)
      const usage = [{ agentId: AGENT_ID, modelProviderId: 'ollama', modelId: 'gpt-oss:20b', modelProfileId: GPT.id, runtimeId: 'local', billingKind: 'local', attempts: 2, tokens: { input: 15, output: 3, total: 21, thought: 3 } }]
      expect(m.record(row.id)?.usage).toEqual(usage)
      await until(async () => JSON.stringify((await onDisk(row.id))?.usage) === JSON.stringify(usage))
      await m.stop(row.id)
    })

    // Ruling 20 (design 3.9): the model that answered, as for a terminal. A chat on a profile whose model option names
    // another model (a person picked it) counts that model's turns on no profile, billing unknown
    it("a turn on a model other than the binding's goes under the model that answered, on no profile", async () => {
      const a = reporting([{ inputTokens: 4, outputTokens: 2, totalTokens: 6 }])
      const { m } = managerOf([a.reg], { spawn: a.factory, checkVersion: V2, env: () => ({ PATH: process.env.PATH }), modelProfiles: portOf([GPT]).port })
      const row = await m.create({ agentId: AGENT_ID, cwd, modelProfile: GPT.id }, { callerBoxed: false })
      await turn(m, row.id)
      expect(m.record(row.id)?.usage).toEqual([
        { agentId: AGENT_ID, modelProviderId: 'ollama', modelId: 'qwen3:4b', modelProfileId: null, runtimeId: 'local', billingKind: 'unknown', attempts: 1, tokens: { input: 4, output: 2, total: 6 } }
      ])
      await m.stop(row.id)
    })

    it('with no binding, under the current model option split at the first /; a turn whose result has no usage adds nothing', async () => {
      const a = reporting([undefined, { inputTokens: 7, outputTokens: 1 }])
      const { m } = managerOf([a.reg], { spawn: a.factory, checkVersion: V2, env: () => ({ PATH: process.env.PATH }) })
      const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await turn(m, row.id)
      expect(m.record(row.id)).not.toHaveProperty('usage')
      await turn(m, row.id)
      expect(m.record(row.id)?.usage).toEqual([
        { agentId: AGENT_ID, modelProviderId: 'ollama', modelId: 'qwen3:4b', modelProfileId: null, runtimeId: 'local', billingKind: 'unknown', attempts: 1, tokens: { input: 7, output: 1 } }
      ])
      await m.stop(row.id)
    })

    it("another agent's chat records none: the new fields are OpenCode's alone", async () => {
      const a = reporting([{ inputTokens: 7, outputTokens: 1 }], false)
      const { m } = managerOf([a.reg], { spawn: a.factory })
      const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
      await turn(m, row.id)
      expect(m.record(row.id)).not.toHaveProperty('usage')
      await m.stop(row.id)
    })
  })
})

// Task 2 of the ACP chat coordinator plan: each chat session is handed the Astera MCP server (chatTools.ts) at every open.
describe('the Astera tools of a chat session', () => {
  const ENTRY = { name: 'astera' as const, command: 'astera', args: ['mcp', 'serve'], env: [{ name: 'ASTERA_GATEWAY_TOKEN', value: 'tok_live' }] }
  /** A port that records its calls; `hand` answers ENTRY. */
  function port() {
    const calls: Array<['hand' | 'drop', string, string?]> = []
    return {
      calls,
      port: {
        hand: (id: string, folder: string) => {
          calls.push(['hand', id, folder])
          return [ENTRY]
        },
        drop: (id: string) => void calls.push(['drop', id])
      }
    }
  }
  const sessionNew = (r: Rec): unknown[] => ins(r).filter((x) => x.method === 'session/new').map((x) => x.params)
  const rewrite = (f: { args: string[] }, s: FakeScenario): void => fs.writeFileSync(f.args[1], JSON.stringify(s))

  it('hands the Astera MCP server to a new chat and keeps the token out of the record and the journal', async () => {
    const here = path.join(root, 'tools here')
    fs.mkdirSync(here)
    const { reg, rec } = registered({ turns: [[{ update: text('hi') }, { stop: 'end_turn' }]] })
    const c = port()
    const { m, logs } = managerOf([reg], { chatTools: c.port })
    const { id } = await m.create({ agentId: AGENT_ID, cwd: here }, { callerBoxed: false })
    expect(sessionNew(rec())).toEqual([{ cwd: here, mcpServers: [ENTRY] }])
    expect(c.calls).toEqual([['hand', id, here]])
    expect(m.facts(id)!.tools).toBe('handed')
    await m.send(id, 'hello')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    expect(JSON.stringify(m.record(id))).not.toContain('tok_live')
    const text0 = fs.readdirSync(journalDir(id)).map((n) => fs.readFileSync(path.join(journalDir(id), n), 'utf8')).join('\n')
    expect(text0).not.toContain('tok_live')
    expect(logs.some((l) => l.includes('tok_live'))).toBe(false)
  })

  it('drops the token when the agent ends and hands a new one on a native resume', async () => {
    const { reg } = registered({ sessionCapabilities: { resume: true }, turns: [[{ update: text('hi') }, { stop: 'end_turn' }]] })
    const c = port()
    const { m, spawns } = managerOf([reg], { chatTools: c.port })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(id, 'first')
    await until(() => m.record(id)!.lifecycle === 'ready' && ofKind(id, 'turn.finished').length === 1)
    expect(c.calls.filter((x) => x[0] === 'drop')).toEqual([])
    process.kill(spawns.at(-1)!.proc.pid)
    await until(() => m.record(id)!.lifecycle === 'disconnected')
    expect(c.calls).toContainEqual(['drop', id])
    await m.resume(id, { checkpoint: false }, { callerBoxed: false })
    expect(c.calls.filter((x) => x[0] === 'hand')).toHaveLength(2)
    expect(c.calls.at(-1)).toEqual(['hand', id, cwd])
  })

  it('a chat whose agent refuses the tools opens without them and drops the token', async () => {
    const { reg, rec } = registered({ refuseMcp: { code: -32602, message: 'mcpServers not supported' }, turns: [] })
    const c = port()
    const { m, logs } = managerOf([reg], { chatTools: c.port })
    const { id } = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(m.record(id)!.lifecycle).toBe('ready')
    expect(m.facts(id)!.tools).toBe('refused')
    expect(c.calls.filter((x) => x[0] === 'drop')).toEqual([['drop', id]])
    expect(sessionNew(rec())).toEqual([{ cwd, mcpServers: [ENTRY] }, { cwd, mcpServers: [] }])
    expect(logs.some((l) => l.includes('mcpServers not supported') || l.includes('tok_live'))).toBe(false)
  })

  it('a checkpoint restart hands the new session its own token', async () => {
    const { f, reg } = registered({ turns: [[{ update: text('half way') }, { sleepMs: 100 }, { exit: 3 }]] })
    const c = port()
    const { m } = managerOf([reg], { chatTools: c.port })
    const old = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    await m.send(old.id, 'go')
    await until(() => m.record(old.id)!.lifecycle === 'disconnected')
    rewrite(f, { turns: [[{ update: text('picking up') }, { stop: 'end_turn' }]] })
    const row = await m.resume(old.id, { checkpoint: true }, { callerBoxed: false })
    expect(row.id).not.toBe(old.id)
    expect(c.calls).toContainEqual(['hand', row.id, cwd])
    expect(c.calls).toContainEqual(['drop', old.id])
  })
})

// Copilot's own way to approve by itself is kept shut in a chat (core/acp/dialect.ts): Astera asks in its place
describe('a Copilot chat', () => {
  const ALLOW_ALL = { id: 'allow_all', name: 'Allow all', category: 'permissions', type: 'select', currentValue: 'on', options: ['off', 'auto', 'on'].map((value) => ({ value, name: value })) }

  /** The fake as a registration of Copilot's preset, on an account folder of its own that nobody signed in to. */
  function copilotRegistered(s: FakeScenario) {
    const f = fakeAgent(s, fakes)
    const program = path.join(fakes, 'copilot.exe')
    fs.writeFileSync(program, '')
    const reg: ExternalReviewer = { id: AGENT_ID, name: 'work', command: program, preset: 'copilot', ...accountFields('copilot', path.join(root, 'copilot-home')) }
    const started: { args: string[]; env: Record<string, string | undefined> }[] = []
    const spawn: ProcFactory = (file, args, opts) => {
      if (!file.endsWith('copilot.exe')) return nodeProcFactory(file, args, opts)
      started.push({ args, env: opts.env as Record<string, string | undefined> })
      return nodeProcFactory(f.command, f.args, opts)
    }
    const launch: LaunchGate = { check: async () => ({ ok: true, env: plainEnvOf(reg), secretNames: [] }) }
    return { reg, spawn, launch, started, rec: () => recorded(f.record) }
  }
  const VERSION = async () => ({ version: '1.0.128', min: null, refusal: null })

  it('asks again before it is handed over, on its own folder, and without the PC\'s GitHub user', async () => {
    const a = copilotRegistered({ newSession: { configOptions: [ALLOW_ALL, MODEL] }, turns: [[{ stop: 'end_turn' }]] })
    const { m } = managerOf([a.reg], { spawn: a.spawn, launch: a.launch, checkVersion: VERSION, env: () => ({ ...process.env, GH_TOKEN: 'pc', COPILOT_ALLOW_ALL: 'true' }) })
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    expect(a.started.map((x) => x.args)).toEqual([['--acp', '--no-auto-login']])
    expect(a.started[0].env).toMatchObject({ COPILOT_HOME: path.join(root, 'copilot-home') })
    expect(a.started[0].env).not.toHaveProperty('GH_TOKEN')
    expect(a.started[0].env).not.toHaveProperty('COPILOT_ALLOW_ALL')
    expect(ins(a.rec()).filter((x) => x.method === 'session/set_config_option').map((x) => x.params)).toEqual([{ sessionId: 'p1', configId: 'allow_all', value: 'off' }])
    expect(m.facts(row.id)!.configOptions.map((o) => o.id)).toEqual(['model'])
  })

  it('refuses the commands that would have it approve by itself, with nothing sent', async () => {
    const a = copilotRegistered({ turns: [[{ stop: 'end_turn' }]] })
    const { m } = managerOf([a.reg], { spawn: a.spawn, launch: a.launch, checkVersion: VERSION })
    const row = await m.create({ agentId: AGENT_ID, cwd }, { callerBoxed: false })
    const e = await errorOf(m.send(row.id, ' /YOLO on'))
    expect(e).toMatchObject({ code: 'COMMAND_WITHHELD', agent: 'work' })
    expect(e.message).toContain('/yolo')
    expect(m.record(row.id)!.lifecycle).toBe('ready')
    await m.send(row.id, 'what does /yolo do?')
    await until(() => m.record(row.id)!.lifecycle === 'ready' && promptsOf(a.rec()).length === 1)
    expect(promptsOf(a.rec())).toEqual(['what does /yolo do?'])
  })
})
