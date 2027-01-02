// An agent terminal session through the Host's own command entry (S5b Task 7): `sessions create --agent <ext> --kind
// terminal` starts it on the Host's agent terminal manager, and `sessions list`, `read` and `send` reach it through the
// same Host paths a Claude terminal takes (registrySessions over the pty registry: its pty is found by its `agent` note).
// A send from an agent is held to the terminal rule (S5b ruling R9): it does not answer a session waiting on a question.
// The manager is the real one over the real pty registry; only the pty itself is a fake that echoes what it is typed.
// No test runs agy or opencode: the version check and the command lookup are stubbed.
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHostOrch } from './orch'
import { PtyRegistry, type RegistryPty } from './registry'
import { ProcRegistry, type RegistryProc } from './procRegistry'
import { registrySessions } from './sessions'
import { createAgentTerminals } from './agentTerminals'
import { readAgentTerminalRegistry } from '../core/agentTerminals/registry'
import { sessionHeldIn, sessionSandboxedIn } from './sandboxedSession'
import { emptyState } from '../core/orchestration/state'
import type { HostSession } from '../core/orchestration/command'
import type { OrchCaller } from '../core/host/orchProtocol'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import { createLaunchGate, type LaunchGate } from '../core/agents/launchGate'
import { agentTrust } from '../core/agents/trust'
import { agentSecrets } from '../core/agents/agentSecrets'
import { agentSecretStore } from '../core/agents/agentStore'

const NOW = '2026-12-11T00:00:00.000Z'
/** The gate of every test that is not about it: each registration confirmed, nothing to add to its environment. */
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }
const AGY: ExternalReviewer = { id: 'ext_0000a9a9', name: 'Google Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
const OPENCODE: ExternalReviewer = { id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' }
const COPILOT: ExternalReviewer = { id: 'ext_0000c0b0', name: 'Copilot', command: 'copilot', args: ['--acp'], preset: 'copilot' }
const GROK: ExternalReviewer = { id: 'ext_0000c0b2', name: 'Grok Build', command: 'grok', args: ['--permission-mode', 'default', 'agent', 'stdio'], preset: 'grok' }
const KIMI: ExternalReviewer = { id: 'ext_0000c0b3', name: 'Kimi Code', command: 'kimi', args: ['acp'], preset: 'kimi' }
const QWEN: ExternalReviewer = { id: 'ext_0000c0b4', name: 'Qwen Code', command: 'qwen', args: ['--acp'], preset: 'qwen' }
const PI: ExternalReviewer = { id: 'ext_0000c0b5', name: 'Pi', command: 'pi', args: ['acp'], preset: 'pi' }
// Its terminal program is a file that is there on every system: the fake pty never runs it
const DSH: ExternalReviewer = { id: 'ext_0000c0b6', name: 'DeepSeek Harness', command: 'dsh', args: ['--profile', 'acp'], preset: 'deepseek-harness', terminal: process.execPath }
const GEMINI: ExternalReviewer = { id: 'ext_0000c0b1', name: 'Gemini CLI', command: 'gemini', args: ['--acp'], preset: 'gemini' }

/** An OSC 7501 record as agy prints it with AGY_CLI_OSC7501=on. */
const osc = (body: string): string => `\x1b]7501;${body}\x07`

type FakePty = RegistryPty & { sent: string[]; emit(d: string): void; end(): void; onEnter: (() => void) | null }

/** A pty that records what it is typed and draws it back, as a TUI draws what is typed into its input; Enter runs
 *  `onEnter`, the agent's turn. */
function fakePty(): FakePty {
  let data: (d: string) => void = () => {}
  let exit: (e: { exitCode: number }) => void = () => {}
  const p: FakePty = {
    pid: 4242,
    sent: [],
    onEnter: null,
    onData: (cb) => {
      data = cb
    },
    onExit: (cb) => {
      exit = cb
    },
    write(d) {
      p.sent.push(d)
      if (d === '\r') p.onEnter?.()
      else setTimeout(() => data(d), 5)
    },
    resize() {},
    kill() {
      exit({ exitCode: 0 })
    },
    pause() {},
    resume() {},
    emit: (d) => data(d),
    end: () => exit({ exitCode: 0 })
  }
  return p
}
const fakeProc = (): RegistryProc => ({ pid: 2, onData: () => {}, onExit: () => {}, write: () => {}, kill: () => {} }) as unknown as RegistryProc

const roots: string[] = []
const made: FakePty[] = []
afterEach(() => {
  for (const p of made.splice(0)) p.end()
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true })
})

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out')
    await sleep(10)
  }
}

/** The Host as index.ts builds it for these commands: the registry, the manager over it, the sessions joining its rows,
 *  and whether a caller's session is held and sandboxed, read off the same registry. */
/** `version`: the version every agent's check reads; absent, none can be read. `agents`: the registrations; absent, agy,
 *  Copilot, OpenCode and Gemini. `gate`: the launch gate over the rig's profile; absent, one that lets every start through. */
function rig(version?: string, o: { agents?: ExternalReviewer[]; gate?: (profileDir: string) => LaunchGate } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-agt-commands-'))
  roots.push(root)
  const profileDir = path.join(root, 'profile')
  const cwd = path.join(root, 'work')
  fs.mkdirSync(profileDir, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })
  fs.writeFileSync(path.join(profileDir, 'orchestration.json'), JSON.stringify(emptyState()), 'utf8')
  const spawned: Array<{ file: string; args: string[] | string }> = []
  const ptys = new PtyRegistry({
    spawn: (file, args) => {
      spawned.push({ file, args })
      const p = fakePty()
      made.push(p)
      return p
    },
    log: () => {},
    bootId: 'b'
  })
  const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
  const agentTerminals = createAgentTerminals({
    profileDir,
    platform: process.platform,
    ptys,
    agents: async () => o.agents ?? [AGY, COPILOT, OPENCODE, GROK, KIMI, QWEN, PI, DSH, GEMINI],
    bypass: async () => true,
    policyMode: async () => 'compatibility',
    env: () => ({ PATH: '/usr/bin' }),
    homedir: () => root,
    nodePath: () => 'node',
    orchEnv: () => undefined,
    mintGateway: () => ({}),
    checkVersion: async () => (version === undefined ? null : { version, min: null, refusal: null }),
    resolveCommand: async (r) => ({ ok: true, file: r.command, args: r.args }),
    // agy's state here is its OSC 7501 output; nothing reads a status file
    statusPollMs: 60_000,
    watch: () => ({ close: () => {}, on: () => undefined }),
    launch: o.gate?.(profileDir) ?? OPEN_GATE,
    log: () => {}
  })
  const sessions = registrySessions({ ptys, procs, hookEventsDir: path.join(profileDir, 'hook-events'), accounts: async () => [], agentTerminals })
  const orch = createHostOrch({
    profileDir,
    version: '9.9.9',
    now: () => NOW,
    hostStartedAt: () => NOW,
    runningSessions: () => 0,
    aliveSessionIds: () => new Set(),
    act: async () => ({}),
    hasApp: () => false,
    onState: () => {},
    log: () => {},
    sessions,
    agentTerminals,
    sessionSandboxed: (id) => sessionSandboxedIn({ ptys, procs }, id),
    sessionHeld: (id) => sessionHeldIn({ ptys, procs }, id)
  })
  const cli = { role: 'cli', toOthers: () => {} } as unknown as OrchCaller
  /** A call from a person's own shell (no session), or from inside the session `sessionId`. */
  const call = (cmd: string, args: Record<string, unknown>, sessionId = '') => orch.call({ cmd, args, sessionId, from: cli })
  /** A call from the app's own connection (role app, no session), as main routes a renderer's start to the Host. */
  const app = { role: 'app', toOthers: () => {} } as unknown as OrchCaller
  const appCall = (cmd: string, args: Record<string, unknown>) => orch.call({ cmd, args, sessionId: '', from: app })
  return { profileDir, cwd, ptys, agentTerminals, call, appCall, spawned }
}

const error = (r: { body: unknown }): string => (r.body as { error: string }).error

describe('sessions create --agent --kind terminal (S5b Task 7)', () => {
  it('sessions create --agent <agy ext> --kind terminal returns a terminal row', async () => {
    const h = rig()
    const r = await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd, title: 'agy here' })
    expect(r.status).toBe(200)
    const row = r.body as HostSession
    expect(row).toMatchObject({
      kind: 'terminal',
      title: 'agy here',
      accountId: null,
      cwd: h.cwd,
      alive: true,
      agent: { id: 'google-antigravity', instanceId: AGY.id, name: 'Google Antigravity', adapter: 'pty' },
      sources: { status: 'osc7501', prompt: 'osc7501', usage: 'agent-statusline', conversation: 'store' }
    })
    expect(row.id).toMatch(/^agt_[0-9a-f]{12}$/)
    // Its pty is the Host's, under its `agent` note, and found by its session id
    expect(h.ptys.metaOf(row.ptyId!)).toMatchObject({ kind: 'agent', id: row.id })
    expect(h.ptys.sessionPty(row.id)).toBe(row.ptyId)
    // A person's shell started it: no creator is recorded
    expect(h.agentTerminals.record(row.id)?.createdBy).toBeUndefined()
  })

  // Release step 5, Task 7a: the start form's "권한 확인 없이 실행" through the Host's own entry, to the agent's launch
  it("bypassPermissions reaches the agent's launch and its record: agy's own flag when ticked, its asking settings when not", async () => {
    const h = rig('2.5.1')
    const ticked = (await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd, bypassPermissions: true })).body as HostSession
    const unticked = (await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd, bypassPermissions: false })).body as HostSession
    const oc = (await h.call('sessions-create', { agent: OPENCODE.id, kind: 'terminal', cwd: h.cwd, bypassPermissions: true })).body as HostSession
    // Unticked is 이어서 열기's default (ruling R6-6): OpenCode then asks, with no --auto
    const ocUnticked = (await h.call('sessions-create', { agent: OPENCODE.id, kind: 'terminal', cwd: h.cwd, bypassPermissions: false })).body as HostSession
    expect(h.spawned.map((x) => x.file)).toEqual(['agy', 'agy', 'opencode', 'opencode'])
    expect(h.spawned[0].args).toContain('--dangerously-skip-permissions')
    expect(h.spawned[1].args).not.toContain('--dangerously-skip-permissions')
    expect(h.spawned[2].args).toContain('--auto')
    expect(h.spawned[3].args).not.toContain('--auto')
    const settings = JSON.parse(fs.readFileSync(path.join(h.profileDir, 'agent-terminals', unticked.id, 'agy-settings.json'), 'utf8')) as Record<string, unknown>
    expect(settings.agentMode).toBe('')
    const records = await readAgentTerminalRegistry(h.profileDir)
    expect([ticked, unticked, oc, ocUnticked].map((r) => records.find((x) => x.id === r.id)?.bypass)).toEqual([true, false, true, false])
    const odd = await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd, bypassPermissions: 'on' })
    expect(odd.status).toBe(400)
    expect(made).toHaveLength(4)
  })

  it('--kind terminal for a gemini registration is refused 2 naming the presets that open in a terminal', async () => {
    const h = rig()
    const r = await h.call('sessions-create', { agent: GEMINI.id, kind: 'terminal', cwd: h.cwd })
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ code: 'UNSUPPORTED_AGENT' })
    expect(error(r)).toContain('Gemini CLI')
    expect(error(r)).toContain('Copilot CLI')
    expect(error(r)).toContain('Google Antigravity')
    expect(error(r)).toContain('OpenCode')
    expect(made).toEqual([])
    expect(h.agentTerminals.list()).toEqual([])
    // A terminal agent session starts without a prompt in this version
    const prompted = await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd, prompt: 'hello' })
    expect(prompted.status).toBe(400)
    expect(made).toEqual([])
  })
})

// Release step 7, Task 5 (ruling 8): the continue memo's one-line pointer, the app's firstPrompt, is the agent's first
// prompt on its command line: agy `-i`, OpenCode `--prompt`. From a shell it is refused, and nothing is started
describe("the app's firstPrompt through the Host (release step 7, Task 5)", () => {
  const LINE = 'Continue this session: re-read the resume briefing the app just wrote to C:/Astera/tab-resume/continue-1.md, then carry on from where the work already stands.'

  it("reaches agy's launch as -i and OpenCode's as --prompt", async () => {
    const h = rig('2.5.1')
    expect((await h.appCall('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd, firstPrompt: LINE })).status).toBe(200)
    expect((await h.appCall('sessions-create', { agent: OPENCODE.id, kind: 'terminal', cwd: h.cwd, firstPrompt: LINE })).status).toBe(200)
    expect(h.spawned.map((x) => x.file)).toEqual(['agy', 'opencode'])
    expect((h.spawned[0].args as string[]).slice(-2)).toEqual(['-i', LINE])
    expect((h.spawned[1].args as string[]).slice(-2)).toEqual(['--prompt', LINE])
    // Nothing of it is kept for later: a resume goes back into the conversation, never to the prompt
    expect(JSON.stringify(await readAgentTerminalRegistry(h.profileDir))).not.toContain(LINE)
  })

  it('from a shell it is refused 403, and nothing is started', async () => {
    const h = rig('2.5.1')
    const r = await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd, firstPrompt: LINE })
    expect(r.status).toBe(403)
    expect(made).toEqual([])
  })
})

describe('sessions list, read and send of an agent terminal session (S5b Task 7)', () => {
  it('sessions list shows the row; sessions read gives its screen; sessions send types and presses Enter', async () => {
    const h = rig()
    const row = (await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd })).body as HostSession
    const pty = made[0]
    const listed = await h.call('sessions-list', {})
    expect((listed.body as HostSession[]).map((x) => x.id)).toEqual([row.id])
    // `--acp` lists the agent sessions started with --agent: this one is
    expect(((await h.call('sessions-list', { acp: true })).body as HostSession[]).map((x) => x.id)).toEqual([row.id])
    pty.emit('Antigravity CLI\r\n>')
    const read = await h.call('sessions-read', { id: row.id })
    expect(read.status).toBe(200)
    expect(read.body).toMatchObject({ id: row.id, kind: 'terminal', alive: true, cols: 120, rows: 30, screen: ['Antigravity CLI', '>'] })
    const sent = await h.call('sessions-send', { id: row.id, text: 'explain the build' })
    expect(sent).toEqual({ status: 200, body: { id: row.id, sent: true, enter: true } })
    expect(pty.sent).toEqual(['explain the build', '\r'])
    await until(async () => ((await h.call('sessions-read', { id: row.id })).body as { screen: string[] }).screen.join('').includes('explain the build'))
  })

  it("an agent caller's send to a session blocked on a question is refused", async () => {
    const h = rig()
    const row = (await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd })).body as HostSession
    const pty = made[0]
    // agy's sign-in or first-run screen: a question to the person
    pty.emit(osc('state=blocked:kind=auth'))
    expect(h.agentTerminals.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
    const r = await h.call('sessions-send', { id: row.id, text: 'yes' }, 'ses-agent')
    expect(r.status).toBe(409)
    expect(error(r)).toContain(`${row.id} is waiting on a question`)
    expect(pty.sent).toEqual([])
    // An agent may type into it once it is no longer waiting on the person, as into a Claude terminal
    pty.emit(osc('state=idle'))
    expect((await h.call('sessions-send', { id: row.id, text: 'go on' }, 'ses-agent')).status).toBe(200)
    expect(pty.sent).toEqual(['go on', '\r'])
    // The person answers it from their own shell
    pty.emit(osc('state=blocked:kind=permission'))
    expect((await h.call('sessions-send', { id: row.id, text: 'y', noEnter: true })).status).toBe(200)
    expect(pty.sent.at(-1)).toBe('y')
  })

  it('sessions send --wait ends when the agent reports its turn done', async () => {
    const h = rig()
    const row = (await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd })).body as HostSession
    const pty = made[0]
    // The turn before ended long ago
    pty.emit(osc('state=idle'))
    pty.onEnter = () => {
      pty.emit(osc('state=working'))
      setTimeout(() => pty.emit(osc('state=idle')), 30)
    }
    const r = await h.call('sessions-send', { id: row.id, text: 'run the tests', wait: true, timeoutMs: 10_000 })
    expect(r).toEqual({ status: 200, body: { id: row.id, sent: true, enter: true, turn: { state: 'ended' } } })
  })

  it("an agent terminal's own CLI is not read as sandboxed, and once it has ended it is not held", async () => {
    const h = rig()
    const row = (await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd })).body as HostSession
    expect(await h.call('caller-sandboxed', {}, row.id)).toEqual({ status: 200, body: { sandboxed: false } })
    // What it starts is not started in a sandbox either: its own CLI starts a terminal agent session
    const own = await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd }, row.id)
    expect(own.status).toBe(200)
    expect(h.agentTerminals.record((own.body as HostSession).id)).toMatchObject({ createdBy: row.id, startedBy: 'agent' })
    made[0].end()
    expect(await h.call('caller-sandboxed', {}, row.id)).toEqual({ status: 200, body: { sandboxed: true } })
    expect(await h.call('caller-sandboxed', {}, 'agt_0000000000ff')).toEqual({ status: 200, body: { sandboxed: true } })
  })
})

// The evidence records of every agent here cite this test, so it runs for each preset: the command layer does not depend on which
describe.each([
  ['Antigravity', AGY],
  ['Copilot', COPILOT],
  ['OpenCode', OPENCODE],
  ['Grok Build', GROK],
  ['Kimi Code', KIMI],
  ['Qwen Code', QWEN],
  ['Pi', PI],
  ['DeepSeek Harness', DSH]
])('an agent terminal session coordinates a Run on its own (UA R1 Task 4), %s', (_name, agent) => {
  it("an agent terminal session that runs run-create becomes the Run's external coordinator, and check --run keeps it", async () => {
    const h = rig()
    const row = (await h.call('sessions-create', { agent: agent.id, kind: 'terminal', cwd: h.cwd })).body as HostSession
    expect(row.id).toMatch(/^agt_/)
    // The session's own CLI starts a Run with no coordinator account: the session itself coordinates it
    const created = await h.call('run-create', { objective: 'the agent drives this', cwd: h.cwd }, row.id)
    expect(created.status).toBe(200)
    const runId = (created.body as { id: string }).id
    const run = (): { externalCoordinatorSessionId?: string } | undefined =>
      (JSON.parse(fs.readFileSync(path.join(h.profileDir, 'orchestration.json'), 'utf8')) as { runs: { id: string; externalCoordinatorSessionId?: string }[] }).runs.find((r) => r.id === runId)
    await until(() => run()?.externalCoordinatorSessionId === row.id)
    expect(run()?.externalCoordinatorSessionId).toBe(row.id)
    // It keeps the Run from its own shell: check --run answers, and still names it
    const checked = await h.call('check', { run: runId }, row.id)
    expect(checked.status).toBe(200)
    expect(run()?.externalCoordinatorSessionId).toBe(row.id)
    // A Task of that Run is in its scope: the result read is not refused
    fs.writeFileSync(path.join(h.profileDir, 'accounts.json'), JSON.stringify({ accounts: [{ id: 'acct-1', label: 'acct-1', configDir: h.cwd, color: '#888', createdAt: NOW, provider: 'claude' }] }), 'utf8')
    const task = await h.call('task-create', { run: runId, spec: 'one task', account: 'acct-1' }, row.id)
    expect(task.status).toBe(200)
    const taskId = (task.body as { id: string }).id
    const result = await h.call('tasks-result', { task: taskId }, row.id)
    // Nothing has run, so there is no attempt to show (404); what it is not is the scope refusal (403)
    expect(result.status).not.toBe(403)
    expect(error(result)).toContain(`task ${taskId} has no attempt`)
  })
})

// The rig above never runs index.ts, so its wiring is guarded by its text (the rolling.integration.test.ts pattern)
describe('index.ts hands the command layer its agent terminals', () => {
  it('passes the manager to the orch it builds', () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')
    const at = src.indexOf('const orch = createHostOrch({')
    expect(at).toBeGreaterThan(-1)
    const call = src.slice(at, src.indexOf('\n  })\n', at))
    expect(call).toMatch(/\n {4}agentTerminals,\n/)
  })
})

// Release step 9, Task 1: the app's limitResume reaches the record of an Antigravity session; an OpenCode one is a 409
describe("the app's limitResume through the Host (release step 9, Task 1)", () => {
  it("is kept in an agy session's record, trimmed, and an OpenCode registration answers 409", async () => {
    const h = rig('2.5.1')
    const ok = await h.appCall('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd, limitResume: { prompt: ' go on ' } })
    expect(ok.status).toBe(200)
    expect(h.agentTerminals.limitOf((ok.body as HostSession).id)).toMatchObject({ preset: 'antigravity', limitResume: { prompt: 'go on' } })
    const before = h.spawned.length
    const refused = await h.appCall('sessions-create', { agent: OPENCODE.id, kind: 'terminal', cwd: h.cwd, limitResume: {} })
    expect(refused.status).toBe(409)
    expect(refused.body).toMatchObject({ code: 'LIMIT_RESUME_UNSUPPORTED' })
    expect(h.spawned).toHaveLength(before)
    expect((await h.call('sessions-create', { agent: AGY.id, kind: 'terminal', cwd: h.cwd, limitResume: {} })).status).toBe(403)
  })
})

// Custom agents Task 6: an agent terminal starts only through the launch gate, and what its pty shows of a secret value
// the gate handed it reads back redacted, the line a wrap split over two rows too
describe('the launch gate and an agent terminal', () => {
  const SECRET = 'sk-term-read-12345678'
  const MINE: ExternalReviewer = { ...AGY, env: [{ name: 'MY_API_KEY', secret: true }] }
  /** The Host's gate over the rig's profile, as index.ts builds it, with the real agent store. */
  const hostGate = (profileDir: string): LaunchGate => {
    const store = agentSecretStore(profileDir)
    return createLaunchGate({ actor: 'host', registrations: async () => [MINE], trust: agentTrust(store), secrets: agentSecrets(store) })
  }

  it('sessions create --kind terminal of an agent nobody confirmed is refused 409 AGENT_UNTRUSTED, and no pty is opened', async () => {
    const h = rig(undefined, { agents: [MINE], gate: hostGate })
    // The store's key exists already, so nothing is marked as confirmed on this first check
    await agentTrust(agentSecretStore(h.profileDir)).confirm([])
    const r = await h.call('sessions-create', { agent: MINE.id, kind: 'terminal', cwd: h.cwd })
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ code: 'AGENT_UNTRUSTED', agent: MINE.name, details: { registrationId: MINE.id } })
    expect(h.spawned).toEqual([])
    expect(await readAgentTerminalRegistry(h.profileDir)).toEqual([])
  })

  it('a terminal read of text holding a handed secret comes back redacted', async () => {
    const h = rig(undefined, { agents: [MINE], gate: hostGate })
    const store = agentSecretStore(h.profileDir)
    await agentTrust(store).confirm([MINE])
    await agentSecrets(store).put([{ id: MINE.id, name: 'MY_API_KEY', value: SECRET }])
    const row = (await h.call('sessions-create', { agent: MINE.id, kind: 'terminal', cwd: h.cwd })).body as HostSession
    expect(row.id).toBeDefined()
    const pty = made[0]
    // A line of its own, then one wider than the 120-column tab with the value across the wrap
    pty.emit(`echo $MY_API_KEY\r\n${SECRET}\r\n${'x'.repeat(110)}${SECRET} done\r\n>`)
    await until(async () => ((await h.call('sessions-read', { id: row.id })).body as { screen: string[] }).screen.includes('>'))
    const read = await h.call('sessions-read', { id: row.id })
    expect(read.status).toBe(200)
    const { screen, scrollback } = read.body as { screen: string[]; scrollback: string[] }
    const rows = [...scrollback, ...screen]
    expect(rows).toContain('[redacted]')
    expect(rows.join('')).not.toContain(SECRET)
    expect(rows.join('')).toContain(`${'x'.repeat(110)}[redacted] done`)
    expect(JSON.stringify(read.body)).not.toContain(SECRET)
    // The row count and order are kept
    expect(screen.at(-1)).toBe('>')
  })
})
