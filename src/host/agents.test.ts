// The Host's agents with their own defaults (universal agents Task 6): the program lookup that runs nothing, and the
// probe's folder, made empty and removed. The command layer's cases are in command.test.ts with every part replaced.
import { describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync } from 'node:fs'
import { createHostAgents } from './agents'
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

describe('agents list, trust', () => {
  const reg: ExternalReviewer = { id: 'ext_0000000a', name: 'Mine', command: 'x', args: [] }
  const make = (trusted: (all: readonly ExternalReviewer[]) => Promise<Set<string>>) =>
    createHostAgents({ registrations: async () => [reg], platform: process.platform, env: () => ({}), spawn, clientVersion: 'test', launch: OPEN_GATE, trusted })
  const instanceOf = async (a: ReturnType<typeof make>) => {
    const r = await a.command({ cmd: 'agents-list', args: {}, accounts: async () => [] })
    return (r.body as { instances: Record<string, unknown>[] }[]).flatMap((x) => x.instances)[0]
  }

  it('answers trusted from the store', async () => {
    expect(await instanceOf(make(async (all) => new Set(all.map((r) => r.id))))).toMatchObject({ trusted: true })
  })

  it('answers not trusted for every registration when the store fails', async () => {
    expect(await instanceOf(make(async () => { throw new Error('store unreadable') }))).toMatchObject({ trusted: false })
  })
})

