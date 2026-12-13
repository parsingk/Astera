import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLaunchGate, launchRefusalError, launchRefusalWords, isLaunchRefusalCode, LAUNCH_REFUSAL_STATUS, type LaunchGate } from './launchGate'
import { AgentTrustUnavailable, agentTrust, type AgentTrust } from './trust'
import { launchRefusalNextSteps } from './trustView'
import { agentSecrets, type AgentSecrets } from './agentSecrets'
import { openSecretStore } from '../secrets/secretStore'
import { profilePaths } from '../profile/paths'
import { redactSecrets } from '../remote/redact'
import type { ExternalReviewer } from '../settings/externalReviewers'

const R: ExternalReviewer = {
  id: 'ext_0000000a', name: 'My Agent', command: 'C:\\a.exe', args: ['acp'],
  env: [{ name: 'MY_REGION', secret: false, value: 'ap-northeast-2' }, { name: 'MY_API_KEY', secret: true }]
}
const P: ExternalReviewer = { id: 'ext_0000000b', name: 'Plain', command: 'C:\\p.exe', args: [], env: [{ name: 'X', secret: false, value: '1' }] }

const fakeTrust = (trusted: boolean | Error): AgentTrust => ({
  trusted: async () => new Set(),
  isTrusted: async () => { if (trusted instanceof Error) throw trusted; return trusted },
  confirm: async () => {}, carry: async () => true, tidy: async () => {}
})
const fakeSecrets = (values: ReturnType<AgentSecrets['values']> | (() => never)): AgentSecrets & { values: ReturnType<typeof vi.fn> } => ({
  put: async () => {}, stored: async () => ({}), tidy: async () => {},
  values: vi.fn(async () => (typeof values === 'function' ? values() : values))
}) as never

type Uses = Parameters<NonNullable<Parameters<typeof createLaunchGate>[0]['recordUse']>>[0][]
let uses: Uses
const gateOf = (trust: AgentTrust, secrets: AgentSecrets, extra: { recordUse?: never } = {}): LaunchGate =>
  createLaunchGate({ actor: 'host', registrations: async () => [R, P], trust, secrets, recordUse: extra.recordUse ?? ((u) => { uses.push(u) }) })
beforeEach(() => { uses = [] })

describe('launch gate', () => {
  it('refuses an untrusted registration and never reads its secrets', async () => {
    const secrets = fakeSecrets(Promise.resolve({ ok: true, env: {} }))
    const g = gateOf(fakeTrust(false), secrets)
    expect(await g.check(R)).toMatchObject({ ok: false, refusal: { code: 'AGENT_UNTRUSTED', details: { registrationId: R.id, name: R.name } } })
    expect(secrets.values).not.toHaveBeenCalled()
  })
  it('names the missing secrets', async () => {
    const g = gateOf(fakeTrust(true), fakeSecrets(Promise.resolve({ ok: false, missing: ['MY_API_KEY'] })))
    expect(await g.check(R)).toMatchObject({ ok: false, refusal: { code: 'AGENT_SECRET_MISSING', details: { missing: ['MY_API_KEY'] } } })
  })
  it('turns a trust store failure into AGENT_TRUST_UNAVAILABLE', async () => {
    const g = gateOf(fakeTrust(new AgentTrustUnavailable('busy')), fakeSecrets(Promise.resolve({ ok: true, env: {} })))
    expect(await g.check(R)).toMatchObject({ ok: false, refusal: { code: 'AGENT_TRUST_UNAVAILABLE', details: { problem: 'busy' } } })
  })
  it('turns a secrets store failure into AGENT_TRUST_UNAVAILABLE', async () => {
    const g = gateOf(fakeTrust(true), fakeSecrets(() => { throw new AgentTrustUnavailable('unsafe') }))
    expect(await g.check(R)).toMatchObject({ ok: false, refusal: { code: 'AGENT_TRUST_UNAVAILABLE', details: { problem: 'unsafe' } } })
  })
  it('answers plain and secret values, remembers the secret for redaction and records one use', async () => {
    const g = gateOf(fakeTrust(true), fakeSecrets(Promise.resolve({ ok: true, env: { MY_API_KEY: 'sk-test-12345678' } })))
    const c = await g.check(R, { taskId: 't1', runId: 'r1' })
    expect(c).toEqual({ ok: true, env: { MY_REGION: 'ap-northeast-2', MY_API_KEY: 'sk-test-12345678' }, secretNames: ['MY_API_KEY'] })
    expect(redactSecrets('sk-test-12345678')).toContain('[redacted]')
    expect(uses).toEqual([expect.objectContaining({ actor: 'host', provider: 'agent', action: 'agent.env', entryId: `agent:${R.id}`, resource: R.name, taskId: 't1', runId: 'r1', outcome: 'ok', evidence: 'managed' })])
  })
  it('records the actor as session when a session id is given', async () => {
    const g = gateOf(fakeTrust(true), fakeSecrets(Promise.resolve({ ok: true, env: { MY_API_KEY: 'sk-test-session-1' } })))
    await g.check(R, { sessionId: 's1' })
    expect(uses[0]).toMatchObject({ actor: 'session', sessionId: 's1' })
  })
  it('records nothing when the registration holds no secret', async () => {
    const g = gateOf(fakeTrust(true), fakeSecrets(Promise.resolve({ ok: true, env: {} })))
    expect(await g.check(P)).toEqual({ ok: true, env: { X: '1' }, secretNames: [] })
    expect(uses).toEqual([])
  })
  it('does not fail the start when recording the use throws', async () => {
    const g = gateOf(fakeTrust(true), fakeSecrets(Promise.resolve({ ok: true, env: { MY_API_KEY: 'sk-test-throw-1' } })), { recordUse: (() => { throw new Error('disk') }) as never })
    expect(await g.check(R)).toMatchObject({ ok: true })
  })
  // Ruling R12: the refusals' next step is launchRefusalNextSteps's sentence, so the CLI, MCP and a Task's failure say the same
  it('gives each refusal the sentence that says where the person fixes it', async () => {
    const secrets = fakeSecrets(Promise.resolve({ ok: false, missing: ['MY_API_KEY'] }))
    const untrusted = await gateOf(fakeTrust(false), secrets).check(R)
    const missing = await gateOf(fakeTrust(true), secrets).check(R)
    const unavailable = await gateOf(fakeTrust(new AgentTrustUnavailable('busy')), secrets).check(R)
    expect(untrusted).toMatchObject({ ok: false, refusal: { nextSteps: launchRefusalNextSteps('AGENT_UNTRUSTED', 'My Agent') } })
    expect(missing).toMatchObject({ ok: false, refusal: { nextSteps: launchRefusalNextSteps('AGENT_SECRET_MISSING', 'My Agent') } })
    expect(unavailable).toMatchObject({ ok: false, refusal: { nextSteps: launchRefusalNextSteps('AGENT_TRUST_UNAVAILABLE', 'My Agent') } })
    expect(JSON.stringify([untrusted, missing, unavailable])).toContain('Settings › Agents › Reviewers')
    // A Task's failure reason says the message, that sentence and the code
    if (untrusted.ok) throw new Error('expected a refusal')
    expect(launchRefusalWords(untrusted.refusal)).toBe(
      'The agent My Agent is not allowed to run yet: a person has not confirmed its current command and environment. ' +
        'Ask the person to confirm My Agent in the Astera app (Settings › Agents › Reviewers), then try again. (code AGENT_UNTRUSTED)'
    )
    expect(launchRefusalWords({ code: 'AGENT_UNTRUSTED', message: 'm.', nextSteps: [] })).toBe('m. (code AGENT_UNTRUSTED)')
  })
  it('maps codes to statuses and builds an error carrying the agent and details', async () => {
    expect(LAUNCH_REFUSAL_STATUS).toEqual({ AGENT_UNTRUSTED: 409, AGENT_SECRET_MISSING: 409, AGENT_TRUST_UNAVAILABLE: 424 })
    expect(isLaunchRefusalCode('AGENT_UNTRUSTED')).toBe(true)
    expect(isLaunchRefusalCode('AUTH_REQUIRED')).toBe(false)
    const c = await gateOf(fakeTrust(false), fakeSecrets(Promise.resolve({ ok: true, env: {} }))).check(R)
    if (c.ok) throw new Error('expected a refusal')
    const e = launchRefusalError(c.refusal)
    expect(e).toMatchObject({ code: 'AGENT_UNTRUSTED', agent: 'My Agent', details: { registrationId: R.id }, nextSteps: c.refusal.nextSteps })
    expect(e.message).toBe(c.refusal.message)
  })
})

describe('launch gate through the real stores', () => {
  let root: string
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-')) })
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })
  it('refuses until confirmed and a secret is stored, then hands the values over', async () => {
    const store = openSecretStore({ dir: profilePaths(root).agentSecrets, profileDir: root })
    const trust = agentTrust(store)
    const secrets = agentSecrets(store)
    const g = createLaunchGate({ actor: 'app', registrations: async () => [R], trust, secrets })
    await trust.trusted([R])
    await trust.confirm([R])
    expect(await g.check(R)).toMatchObject({ ok: false, refusal: { code: 'AGENT_SECRET_MISSING' } })
    await secrets.put([{ id: R.id, name: 'MY_API_KEY', value: 'sk-real-store-9876' }])
    expect(await g.check(R)).toMatchObject({ ok: true, env: { MY_API_KEY: 'sk-real-store-9876' } })
    const changed = { ...R, args: ['acp', '--x'] }
    expect(await createLaunchGate({ actor: 'app', registrations: async () => [R], trust, secrets }).check(changed)).toMatchObject({ ok: false, refusal: { code: 'AGENT_UNTRUSTED' } })
  })
})
