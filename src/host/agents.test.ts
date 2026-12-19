// The Host's agents with their own defaults (universal agents Task 6): the program lookup that runs nothing, and the
// probe's folder, made empty and removed. The command layer's cases are in command.test.ts with every part replaced.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAgentChecksStore } from '../core/agents/agentChecksFile'
import { contentHashOf } from '../core/agents/agentChecks'
import { createHostAgents } from './agents'
import { declaredAgentsOf, setDeclaredAgents } from '../core/agents/declared'
import { usePiAdapter } from '../core/acp/piAdapter'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import type { ProcFactory } from '../core/sessions/proc'
import type { probeReviewer } from '../core/acp/probe'
import { createLaunchGate, type LaunchGate } from '../core/agents/launchGate'
import type { AgentTrust } from '../core/agents/trust'
import type { AgentSecrets, SecretValues } from '../core/agents/agentSecrets'

/** The gate of every test that is not about it: each registration confirmed, nothing to add to its environment. */
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }
/** The real gate over a trust that answers `trusted` and secrets that answer `values`, so its refusals read as a start's. */
const gateOf = (trusted: boolean, values: SecretValues = { ok: true, env: {} }): LaunchGate => {
  const trust: AgentTrust = { trusted: async () => new Set(), isTrusted: async () => trusted, confirm: async () => {}, carry: async () => true, tidy: async () => {} }
  const secrets: AgentSecrets = { put: async () => {}, stored: async () => ({}), tidy: async () => {}, values: async () => values }
  return createLaunchGate({ actor: 'host', registrations: async () => [], trust, secrets })
}

const spawn: ProcFactory = () => {
  throw new Error('nothing is spawned here')
}
const version = vi.fn(async () => ({ version: '1.0.0', min: null, refusal: null }))

const hostAgents = (registrations: ExternalReviewer[], probe?: typeof probeReviewer, launch: LaunchGate = OPEN_GATE, locate?: () => Promise<boolean>) =>
  createHostAgents({
    checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
    registrations: async () => registrations,
    platform: process.platform,
    env: () => ({ ...process.env }),
    spawn,
    clientVersion: 'test',
    version,
    launch,
    trusted: async (all) => new Set(all.map((r) => r.id)),
    ...(probe ? { probe } : {}),
    ...(locate ? { locate } : {})
  })

const doctor = (a: ReturnType<typeof hostAgents>, args: Record<string, unknown>) =>
  a.command({ cmd: 'agents-doctor', args, accounts: async () => [] })

// Provider plugin SDK §7: a declared agent is named by its key in list, inspect and doctor
describe('createHostAgents, a declared agent', () => {
  const mock = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive', 'worker'], acp: { args: ['acp'] } }
  const REG: ExternalReviewer = { id: 'ext_0000f00d', name: 'Mock', command: '', args: [], plugin: '@acme/mock-agents:mock' }
  const GONE: ExternalReviewer = { id: 'ext_0000dead', name: 'Gone', command: '', args: [], plugin: '@acme/gone:mock' }
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('inspects it and its orphan by key, and doctor knows both', async () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [mock] } }] }))
    const a = hostAgents([REG, GONE], undefined, OPEN_GATE, async () => false)
    const inspect = (agent: string) => a.command({ cmd: 'agents-inspect', args: { agent }, accounts: async () => [] })
    expect((await inspect('@acme/mock-agents:mock')).body).toMatchObject({ agentId: '@acme/mock-agents:mock', kind: 'plugin', source: 'plugin' })
    expect((await inspect('@acme/gone:mock')).body).toMatchObject({ agentId: '@acme/gone:mock', notice: 'the plugin that adds it is not installed' })
    for (const agent of ['@acme/mock-agents:mock', '@acme/gone:mock', REG.id]) {
      const r = await doctor(a, { agent })
      expect(r.status, agent).toBe(200)
      expect(r.body, agent).toMatchObject({ agentId: agent === REG.id ? '@acme/mock-agents:mock' : agent })
    }
    expect((await doctor(a, { agent: '@acme/mock-agents:nope' })).status).toBe(404)
  })

  it('the list says one is found by the program the plugin declares', async () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [mock] } }] }))
    const looked: string[] = []
    const b = createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: async () => [REG], platform: process.platform, env: () => ({}), spawn, clientVersion: 'test', launch: OPEN_GATE,
      trusted: async (all) => new Set(all.map((r) => r.id)), locate: async (x) => (looked.push(x.command), x.command === 'mock-agent')
    })
    const rows = (await b.command({ cmd: 'agents-list', args: {}, withState: true, accounts: async () => [] })).body as { agentId: string; found?: boolean }[]
    expect(rows.find((r) => r.agentId === '@acme/mock-agents:mock')?.found).toBe(true)
    expect(looked).toContain('mock-agent')
  })

  it('the list looks for the program of a declared agent nobody registered, and not for an asleep one', async () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [
      { id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [mock] } },
      { id: '@acme/off', displayName: 'Off', enabled: false, status: 'ready', dir: '/p/o', permissions: ['agents.register'], contributes: { agents: [{ ...mock, command: 'off-agent' }] } }
    ] }))
    const looked: string[] = []
    const b = createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: async () => [], platform: process.platform, env: () => ({}), spawn, clientVersion: 'test', launch: OPEN_GATE,
      trusted: async () => new Set<string>(), locate: async (x) => (looked.push(x.command), x.command === 'mock-agent')
    })
    const rows = (await b.command({ cmd: 'agents-list', args: {}, withState: true, accounts: async () => [] })).body as { agentId: string; state?: string }[]
    expect(rows.find((r) => r.agentId === '@acme/mock-agents:mock')?.state).toBe('found')
    expect(looked).toEqual(['mock-agent'])
  })

  it('doctor looks for and asks the program the plugin declares, and says why one cannot start', async () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [mock] } }] }))
    const looked: string[] = []
    const asked: unknown[] = []
    const a = createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: async () => [REG, GONE], platform: process.platform, env: () => ({}), spawn, clientVersion: 'test', launch: OPEN_GATE,
      trusted: async (all) => new Set(all.map((r) => r.id)),
      locate: async (x) => (looked.push(x.command), true),
      version: async (agent) => (asked.push(agent), { version: '1.0.0', min: null, refusal: null })
    })
    const r = await doctor(a, { agent: REG.id })
    expect(looked).toEqual(['mock-agent'])
    expect(asked).toEqual([expect.objectContaining({ plugin: '@acme/mock-agents:mock', name: 'Mock' })])
    expect(r.body).toMatchObject({ checks: [{ registrationId: REG.id, command: 'mock-agent', installed: true, refusal: null }] })
    const gone = await doctor(a, { agent: GONE.id })
    expect(gone.body).toMatchObject({ checks: [{ registrationId: GONE.id, installed: false, refusal: 'Gone comes from the plugin @acme/gone, which is not installed (code PLUGIN_AGENT_UNAVAILABLE)' }] })
    expect(looked).toEqual(['mock-agent'])
  })
})

describe('createHostAgents, with its own lookup and folder', () => {
  it('finds a program that is there and not one that is not, without running either', async () => {
    version.mockClear()
    const here: ExternalReviewer = { id: 'ext_0000000a', name: 'Here', command: process.execPath, args: ['--acp'] }
    const gone: ExternalReviewer = { id: 'ext_0000000b', name: 'Gone', command: 'astera-no-such-program-3f9c', args: ['--acp'] }
    const a = hostAgents([here, gone])
    const found = await doctor(a, { agent: 'ext_0000000a' })
    expect(found.body).toMatchObject({ agentId: 'custom.ext_0000000a', checks: [{ registrationId: 'ext_0000000a', installed: true }] })
    const missing = await doctor(a, { agent: 'ext_0000000b' })
    expect(missing.body).toMatchObject({ agentId: 'custom.ext_0000000b', checks: [{ registrationId: 'ext_0000000b', installed: false }] })
    expect((missing.body as { checks: { refusal: string }[] }).checks[0].refusal).toMatch(/NOT_INSTALLED/)
    // Only the one that is there is asked
    expect(version).toHaveBeenCalledTimes(1)
  })

  it('probes in an empty folder of its own and removes it after', async () => {
    const seen: string[] = []
    const probe = vi.fn(async (p: Parameters<typeof probeReviewer>[0]) => {
      seen.push(p.cwd)
      expect(existsSync(p.cwd)).toBe(true)
      expect(readdirSync(p.cwd)).toEqual([])
      return { ok: false as const, kind: 'protocol' as const, message: 'no session' }
    })
    const a = hostAgents([{ id: 'ext_0000000a', name: 'Here', command: process.execPath, args: ['--acp'] }], probe as unknown as typeof probeReviewer)
    const r = await doctor(a, { agent: 'ext_0000000a', probe: true })
    expect(r.status).toBe(200)
    expect((r.body as { checks: { probe: { ok: boolean; code?: string } }[] }).checks[0].probe).toMatchObject({ ok: false, message: 'no session' })
    expect((r.body as { checks: { probe: { code?: string } }[] }).checks[0].probe.code).toEqual(expect.any(String))
    expect(seen).toHaveLength(1)
    expect(existsSync(seen[0])).toBe(false)
  })

  // Custom agents Task 6: doctor asks a registration's program nothing (no version, no probe) before the launch gate
  // answers; a refusal is reported with its code, and the lookup that runs nothing still says whether it is there
  it('doctor reports an untrusted registration without asking its program anything', async () => {
    version.mockClear()
    const probe = vi.fn(async () => ({ ok: true as const, agent: { name: 'x' } }))
    const reg: ExternalReviewer = { id: 'ext_0000000a', name: 'My Agent', command: process.execPath, args: ['--acp'] }
    const a = hostAgents([reg], probe as unknown as typeof probeReviewer, gateOf(false))
    const r = await doctor(a, { agent: reg.id, probe: true })
    expect(r.status).toBe(200)
    const check = (r.body as { checks: Record<string, unknown>[] }).checks[0]
    expect(check).toEqual({
      registrationId: reg.id,
      command: process.execPath,
      installed: true,
      version: null,
      min: null,
      refusal: 'The agent My Agent is not allowed to run yet: a person has not confirmed its current command and environment. (code AGENT_UNTRUSTED)',
      untrusted: true
    })
    expect(version).not.toHaveBeenCalled()
    expect(probe).not.toHaveBeenCalled()
  })

  it('doctor reports a missing secret the same way, without untrusted, and a program that is not there as not installed', async () => {
    version.mockClear()
    const gone: ExternalReviewer = { id: 'ext_0000000b', name: 'Gone', command: 'astera-no-such-program-3f9c', args: ['--acp'], env: [{ name: 'MY_API_KEY', secret: true }] }
    const a = hostAgents([gone], undefined, gateOf(true, { ok: false, missing: ['MY_API_KEY'] }))
    const check = ((await doctor(a, { agent: gone.id })).body as { checks: Record<string, unknown>[] }).checks[0]
    expect(check).toMatchObject({ registrationId: gone.id, installed: false, version: null, min: null, refusal: expect.stringContaining('MY_API_KEY') })
    expect(check.refusal).toMatch(/\(code AGENT_SECRET_MISSING\)$/)
    expect(check).not.toHaveProperty('untrusted')
    expect(version).not.toHaveBeenCalled()
  })

  it("gives the version check and the probe the registration's env", async () => {
    version.mockClear()
    const reg: ExternalReviewer = {
      id: 'ext_0000000a',
      name: 'My Agent',
      command: process.execPath,
      args: ['--acp'],
      env: [{ name: 'MY_REGION', secret: false, value: 'ap-northeast-2' }, { name: 'MY_API_KEY', secret: true }]
    }
    const envs: NodeJS.ProcessEnv[] = []
    const probe = vi.fn(async (p: Parameters<typeof probeReviewer>[0]) => {
      envs.push(p.baseEnv)
      return { ok: true as const, agent: { name: 'x' } }
    })
    const a = hostAgents([reg], probe as unknown as typeof probeReviewer, gateOf(true, { ok: true, env: { MY_API_KEY: 'sk-test-doctor-1' } }))
    const r = await doctor(a, { agent: reg.id, probe: true })
    expect((r.body as { checks: Record<string, unknown>[] }).checks[0]).toMatchObject({ installed: true, version: '1.0.0', refusal: null, probe: { ok: true } })
    expect((r.body as { checks: Record<string, unknown>[] }).checks[0]).not.toHaveProperty('untrusted')
    const versionEnv = (version.mock.calls[0] as unknown as [unknown, { env: NodeJS.ProcessEnv }])[1].env
    expect(versionEnv.MY_API_KEY).toBe('sk-test-doctor-1')
    expect(versionEnv.MY_REGION).toBe('ap-northeast-2')
    expect(envs[0].MY_API_KEY).toBe('sk-test-doctor-1')
    expect(envs[0].MY_REGION).toBe('ap-northeast-2')
  })

  it("never asks the gate of the catalog's own launch command, which nobody registered", async () => {
    version.mockClear()
    const check = vi.fn(OPEN_GATE.check)
    const a = hostAgents([], undefined, { check }, async () => true)
    const r = await doctor(a, { agent: 'opencode' })
    expect((r.body as { checks: Record<string, unknown>[] }).checks).toHaveLength(1)
    expect(check).not.toHaveBeenCalled()
    expect(version).toHaveBeenCalledTimes(1)
  })
})

describe('agents-check-record and doctor --probe records', () => {
  const REG: ExternalReviewer = { id: 'ext_0000000a', name: 'Here', command: process.execPath, args: ['--acp'] }
  const HASH = 'b'.repeat(64)
  const withStore = (registrations: ExternalReviewer[], probe?: typeof probeReviewer, launch: LaunchGate = OPEN_GATE) => {
    const store = createAgentChecksStore(path.join(mkdtempSync(path.join(os.tmpdir(), 'astera-host-checks-')), 'agent-checks.json'))
    const a = createHostAgents({
      checks: store,
      search: async () => null,
      stored: async () => ({}),
      registrations: async () => registrations,
      platform: process.platform,
      env: () => ({}),
      spawn,
      clientVersion: 'test',
      version,
      launch,
      trusted: async (all) => new Set(all.map((r) => r.id)),
      locate: async () => true,
      tempDir: async () => ({ path: os.tmpdir(), remove: async () => {} }),
      ...(probe ? { probe } : {})
    })
    const record = (args: Record<string, unknown>) => a.command({ cmd: 'agents-check-record', args, accounts: async () => [] })
    return { store, a, record }
  }

  it('records an ok probe and clears it', async () => {
    const { store, record } = withStore([REG])
    const r = await record({ id: REG.id, contentHash: HASH, probe: { ok: true, agent: { version: '1.2' } } })
    expect(r).toEqual({ status: 200, body: { recorded: true } })
    expect((await store.read())[REG.id]).toMatchObject({ ok: true, kind: 'ok', version: '1.2', contentHash: HASH })
    expect((await record({ id: REG.id, clear: true })).status).toBe(200)
    expect(await store.read()).toEqual({})
  })

  it('records a failure with its kind and code, and answers false for an id nothing registers', async () => {
    const { store, record } = withStore([REG])
    await record({ id: REG.id, contentHash: HASH, probe: { ok: false, kind: 'timeout', message: 'slow' } })
    expect((await store.read())[REG.id]).toMatchObject({ ok: false, kind: 'timeout', message: 'slow', code: 'TIMEOUT' })
    expect((await record({ id: 'ext_0000000f', contentHash: HASH, probe: { ok: true, agent: {} } })).body).toEqual({ recorded: false })
    expect(Object.keys(await store.read())).toEqual([REG.id])
  })

  it('answers 400 for a malformed id, hash or probe', async () => {
    const { store, record } = withStore([REG])
    const probe = { ok: true, agent: {} }
    for (const args of [
      { id: 'ext_zz', contentHash: HASH, probe },
      { id: REG.id, contentHash: 'abc', probe },
      { id: REG.id, contentHash: HASH },
      { id: REG.id, contentHash: HASH, probe: { ok: 'yes', kind: 'x' } },
      { id: REG.id, contentHash: HASH, probe: { ok: false } },
      { id: 'ext_zz', clear: true }
    ])
      expect((await record(args)).status, JSON.stringify(args)).toBe(400)
    expect(await store.read()).toEqual({})
  })

  it('records nothing for a refusal', async () => {
    const { store, record } = withStore([REG])
    const r = await record({ id: REG.id, contentHash: HASH, probe: { ok: false, kind: 'refused', code: 'AGENT_UNTRUSTED', message: 'no' } })
    expect(r.body).toEqual({ recorded: false })
    expect(await store.read()).toEqual({})
  })

  it("doctor --probe records the probed registration's result for its current content", async () => {
    const probe = vi.fn(async () => ({ ok: true as const, agent: { name: 'x' }, cliVersion: '3.1' }))
    const { store, a } = withStore([REG], probe as unknown as typeof probeReviewer)
    const r = await doctor(a, { agent: REG.id, probe: true })
    expect(r.status).toBe(200)
    expect((await store.read())[REG.id]).toMatchObject({ ok: true, version: '3.1', contentHash: contentHashOf(REG) })
  })

  it('doctor without --probe, and a refusal by the launch gate, record nothing', async () => {
    const probe = vi.fn(async () => ({ ok: true as const, agent: {} }))
    const open = withStore([REG], probe as unknown as typeof probeReviewer)
    await doctor(open.a, { agent: REG.id })
    expect(await open.store.read()).toEqual({})
    const closed = withStore([REG], probe as unknown as typeof probeReviewer, gateOf(false))
    await doctor(closed.a, { agent: REG.id, probe: true })
    expect(await closed.store.read()).toEqual({})
    expect(probe).not.toHaveBeenCalled()
  })
})

describe('agents list, trust', () => {
  const reg: ExternalReviewer = { id: 'ext_0000000a', name: 'Mine', command: 'x', args: [] }
  const make = (trusted: (all: readonly ExternalReviewer[]) => Promise<Set<string>>) =>
    createHostAgents({ checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}), registrations: async () => [reg], platform: process.platform, env: () => ({}), spawn, clientVersion: 'test', launch: OPEN_GATE, trusted, locate: async () => true })
  const instanceOf = async (a: ReturnType<typeof make>) => {
    const r = await a.command({ cmd: 'agents-list', args: {}, withState: true, accounts: async () => [] })
    return (r.body as { instances: Record<string, unknown>[] }[]).flatMap((x) => x.instances)[0]
  }

  it('answers trusted from the store', async () => {
    expect(await instanceOf(make(async (all) => new Set(all.map((r) => r.id))))).toMatchObject({ trusted: true })
  })

  it('leaves trusted out of every registration when the store fails', async () => {
    const i = await instanceOf(make(async () => { throw new Error('store unreadable') }))
    expect(i).not.toHaveProperty('trusted')
    expect(i).toMatchObject({ state: 'trust-unavailable' })
  })
})


describe('agents list and inspect: state', () => {
  const list = (over: Partial<Parameters<typeof createHostAgents>[0]>, regs: ExternalReviewer[] = []) =>
    createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} },
      registrations: async () => regs,
      platform: 'win32',
      env: () => ({}),
      spawn,
      clientVersion: 'test',
      version: (() => { throw new Error('a list asks no version') }) as unknown as typeof version,
      launch: { check: async () => { throw new Error('a list never asks the launch gate') } },
      trusted: async (all) => new Set(all.map((r) => r.id)),
      search: async () => null,
      stored: async () => ({}),
      locate: async () => true,
      ...over
    })
  const rowsOf = async (a: ReturnType<typeof list>) => (await a.command({ cmd: 'agents-list', args: {}, withState: true, accounts: async () => [] })).body as { agentId: string; state: string; install?: { docs: string; command?: string }; instances: Record<string, unknown>[] }[]

  it('omits trusted and says trust-unavailable on every registration when the confirmations cannot be read', async () => {
    const regs: ExternalReviewer[] = [{ id: 'ext_0000000a', name: 'Mine', command: 'x', args: [] }]
    const rows = await rowsOf(list({ trusted: async () => { throw new Error('unreadable') } }, regs))
    const mine = rows.find((r) => r.agentId === 'custom.ext_0000000a')!
    expect(mine.state).toBe('trust-unavailable')
    expect(mine.instances[0]).not.toHaveProperty('trusted')
    expect(mine.instances[0]).toMatchObject({ state: 'trust-unavailable', found: true })
  })

  it('gives the install command of opencode on win32', async () => {
    const rows = await rowsOf(list({}))
    expect(rows.find((r) => r.agentId === 'opencode')!.install).toEqual({ docs: 'https://opencode.ai/docs', command: 'npm install -g @opencode/cli' })
  })

  it('says unsearched on Gemini when the search left no record', async () => {
    const rows = await rowsOf(list({ search: async () => null }))
    expect(rows.find((r) => r.agentId === 'gemini-cli')!.state).toBe('unsearched')
  })

  it('says not-installed for a registration whose program is not there, and keeps the stored names out of a list that cannot read them', async () => {
    const regs: ExternalReviewer[] = [{ id: 'ext_0000000a', name: 'Mine', command: 'x', args: [] }]
    const gone = await rowsOf(list({ locate: async () => false }, regs))
    expect(gone.find((r) => r.agentId === 'custom.ext_0000000a')!.state).toBe('not-installed')
    const nostore = await rowsOf(list({ stored: async () => { throw new Error('no store') } }, regs))
    expect(nostore.find((r) => r.agentId === 'custom.ext_0000000a')!.state).toBe('trust-unavailable')
  })

  // A chat with Pi starts Astera's adapter, which is always there
  it('says not-installed for a Pi that is not there', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-no-pi-'))
    usePiAdapter({ script: path.join(dir, 'pi-acp.js'), dir })
    try {
      const pi: ExternalReviewer = { id: 'ext_0000000a', name: 'My Pi', command: path.join(dir, 'pi'), args: ['acp'], preset: 'pi' }
      const rows = await rowsOf(list({ locate: undefined, platform: process.platform }, [pi]))
      expect(rows.flatMap((r) => r.instances.map(() => r.state))).toEqual(['not-installed'])
    } finally {
      usePiAdapter(null)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('inspect answers with the state too and starts nothing', async () => {
    const regs: ExternalReviewer[] = [{ id: 'ext_0000000a', name: 'Mine', command: 'x', args: [] }]
    const r = await list({}, regs).command({ cmd: 'agents-inspect', args: { agent: 'ext_0000000a' }, withState: true, accounts: async () => [] })
    expect(r.body).toMatchObject({ agentId: 'custom.ext_0000000a', state: 'untested' })
  })

  it('answers plain rows, with no state and no lookup, to an internal reader', async () => {
    const locate = vi.fn(async () => true)
    const search = vi.fn(async () => null)
    const stored = vi.fn(async () => ({}))
    const regs: ExternalReviewer[] = [{ id: 'ext_0000000a', name: 'Mine', command: 'x', args: [] }]
    const r = await list({ locate, search, stored }, regs).command({ cmd: 'agents-list', args: {}, accounts: async () => [] })
    expect(JSON.stringify(r.body)).not.toMatch(/"(state|found|foundAt|path|install|lastCheck)"/)
    expect(locate).not.toHaveBeenCalled()
    expect(search).not.toHaveBeenCalled()
    expect(stored).not.toHaveBeenCalled()
  })
})
