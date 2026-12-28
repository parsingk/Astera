import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  agentIdOf, confirmShownOf, createAgentRegistrations, hostAgentCheckRecorder, hostAgentUseRecorder, readAgentList, saveOptionsOf, testAgentRegistration, type AgentRegistrations
} from './agentRegistrations'
import { canonicalOf } from '../core/agents/trustView'
import { MAX_EXTERNAL_REVIEWERS, narrowedReviewerSettings, type ExternalReviewer, type ReviewerSettings } from '../core/settings/externalReviewers'
import { agentSecretStore } from '../core/agents/agentStore'
import { SecretFileUnsafe, SecretStoreBusy, type SecretStore } from '../core/secrets/secretStore'
import type { CredentialUse } from '../core/audit/types'
import type { ReviewerProbe } from '../core/acp/probeTypes'
import { declaredAgentsOf, setDeclaredAgents } from '../core/agents/declared'

const OLD: ExternalReviewer = { id: 'ext_0000000a', name: 'Old', command: 'oldagent', args: ['acp'] }
const NEW: ExternalReviewer = {
  id: 'ext_0000000b', name: 'New', command: 'newagent', args: ['--acp'],
  env: [{ name: 'MY_API_KEY', secret: true }, { name: 'MODE', secret: false, value: 'fast' }]
}
const withNew: ReviewerSettings = { reviewers: [OLD, NEW], reviewBy: null }
const SECRET = 'sk-test-12345678'

type Use = Omit<CredentialUse, 'id' | 'at' | 'requestId'>

let profileDir: string
let current: ReviewerSettings
let saved: ReviewerSettings[]
let logs: string[]
let uses: Use[]
let reg: AgentRegistrations

// The app's store narrows what it keeps exactly as narrowedReviewerSettings does (AppSettingsStore.setReviewerSettings)
const appSettings = {
  getReviewerSettings: (): ReviewerSettings => structuredClone(current),
  setReviewerSettings: async (v: ReviewerSettings): Promise<ReviewerSettings> => {
    current = narrowedReviewerSettings(v)
    saved.push(current)
    return structuredClone(current)
  }
}

const make = (store?: SecretStore): AgentRegistrations =>
  createAgentRegistrations({ profileDir, appSettings, recordUse: (u) => void uses.push(u), log: (m) => void logs.push(m), ...(store ? { store } : {}) })

beforeEach(async () => {
  profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-regs-'))
  current = { reviewers: [OLD], reviewBy: null }
  saved = []
  logs = []
  uses = []
  reg = make()
})
afterEach(async () => {
  await fs.rm(profileDir, { recursive: true, force: true })
})

const storeOf = (): SecretStore => agentSecretStore(profileDir)

// Provider plugin SDK: Settings › Agents registers a declared agent by its key, from the list main holds
describe('registerDeclared', () => {
  const mock = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] } }
  const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', installedAt: 1,
    permissions: ['agents.register'], contributes: { commands: [], panels: [], agents: [mock] }, ...over
  })
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('saves a registration of a live declared agent, confirmed, with its key and no program line', async () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [row()] }))
    const out = await reg.registerDeclared('@acme/mock-agents:mock')
    if (!out.ok) throw new Error(JSON.stringify(out))
    expect(current.reviewers.map((r) => r.id)).toEqual([OLD.id, out.id])
    expect(current.reviewers[1]).toMatchObject({ name: 'Mock Agent', command: '', args: [], plugin: '@acme/mock-agents:mock', source: 'manual' })
    expect((await reg.states()).trusted).toContain(out.id)
  })

  it('refuses one it cannot start or does not know, saving nothing, each with its own words', async () => {
    const cases: [unknown, string, unknown][] = [
      [null, '@acme/mock-agents:mock', { key: 'agentList.declared.notRead' }],
      [{ plugins: [] }, '@acme/mock-agents:mock', { key: 'agentList.orphan.not-installed', params: { plugin: '@acme/mock-agents' } }],
      [{ plugins: [row({ contributes: { commands: [], panels: [] } })] }, '@acme/mock-agents:mock', { key: 'agentList.orphan.dropped', params: { plugin: 'Mock Agents' } }],
      [{ plugins: [row({ enabled: false })] }, '@acme/mock-agents:mock', { key: 'agentList.dormant.off', params: { plugin: 'Mock Agents' } }],
      [{ plugins: [row({ permissions: [] })] }, '@acme/mock-agents:mock', { key: 'agentList.dormant.not-granted', params: { plugin: 'Mock Agents' } }],
      [{ plugins: [row()] }, 'not a key', { key: 'agentList.orphan.not-installed', params: { plugin: 'not a key' } }]
    ]
    for (const [body, key, message] of cases) {
      setDeclaredAgents(declaredAgentsOf(body))
      expect(await reg.registerDeclared(key), JSON.stringify(body)).toEqual({ ok: false, message })
    }
    expect(saved).toEqual([])
  })

  it('refuses at the limit of registrations', async () => {
    current = { reviewers: Array.from({ length: MAX_EXTERNAL_REVIEWERS }, (_, i) => ({ ...OLD, id: `ext_${String(i).padStart(8, '0')}` })), reviewBy: null }
    setDeclaredAgents(declaredAgentsOf({ plugins: [row()] }))
    expect(await reg.registerDeclared('@acme/mock-agents:mock')).toEqual({ ok: false, message: { key: 'settings.reviewer.limit', params: { max: MAX_EXTERNAL_REVIEWERS } } })
    expect(saved).toEqual([])
  })
})

describe('createAgentRegistrations', () => {
  it('saves an added registration confirmed, with its secret, and never answers the value', async () => {
    const out = await reg.save(withNew, { confirm: [NEW.id], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: SECRET }] })
    expect(out.states.trusted).toContain(NEW.id); expect(out.states.stored[NEW.id]).toEqual(['MY_API_KEY'])
    expect(JSON.stringify(out)).not.toContain(SECRET)
    expect(out.settings.reviewers.map((r) => r.id)).toEqual([OLD.id, NEW.id])
    expect(saved).toHaveLength(1)
    expect(JSON.stringify(saved)).not.toContain(SECRET)
    expect(await storeOf().read(`e.${NEW.id}.MY_API_KEY`)).toBe(SECRET)
  })

  it('gives each registration a colour no account has, at a save and at start, and keeps it through a save without it', async () => {
    reg = createAgentRegistrations({ profileDir, appSettings, accountColors: () => ['#4f9cf9'], log: (m) => void logs.push(m) })
    // One saved by an older version has none until the app starts
    await reg.colour()
    expect(current.reviewers.map((r) => r.color)).toEqual(['#f97316'])
    await reg.colour()
    expect(saved).toHaveLength(1)
    const out = await reg.save(withNew, { confirm: [NEW.id], secrets: [] })
    expect(out.settings.reviewers.map((r) => r.color)).toEqual(['#f97316', '#22c55e'])
    expect((await reg.setSettings(withNew)).reviewers.map((r) => r.color)).toEqual(['#f97316', '#22c55e'])
    // A colour is no part of what a person confirms
    expect((await reg.states()).trusted).toEqual([OLD.id, NEW.id])
  })

  // Antigravity and Copilot accounts (agentAccounts.ts): the list is read and written in the queue, so a save beside it loses nothing
  // An older Host kept over an update starts what it does not know wrongly or not at all, so it is said here, at the save
  it('adds nothing the running Host cannot start, and saves everything else', async () => {
    const asked: unknown[][] = []
    reg = createAgentRegistrations({ profileDir, appSettings, log: (m) => void logs.push(m), hostCannot: (...a) => asked.push(a) > 0 && a[0] === 'pi' })
    const pi: ExternalReviewer = { id: 'ext_000000aa', name: 'My Pi', command: 'pi', args: ['acp'], preset: 'pi', env: [{ name: 'PI_CODING_AGENT_DIR', value: 'C:\\x', secret: false }] }
    const withPi = { reviewers: [OLD, pi], reviewBy: null }
    await expect(reg.save(withPi, { confirm: [pi.id], secrets: [] })).rejects.toThrow('AGENT_HOST_OLD: My Pi')
    await expect(reg.setSettings(withPi)).rejects.toThrow('AGENT_HOST_OLD: My Pi')
    expect(asked).toEqual([['pi', true, 1], ['pi', true, 1]])
    expect(saved).toEqual([])
    // One that is turned into it is one added; one that is there already is not
    await expect(reg.save({ reviewers: [{ ...OLD, command: 'pi', args: ['acp'] }], reviewBy: null }, { confirm: [OLD.id], secrets: [] })).rejects.toThrow('AGENT_HOST_OLD')
    current = withPi
    await reg.save({ reviewers: [OLD, { ...pi, name: 'Pi' }], reviewBy: null }, { confirm: [], secrets: [] })
    expect(current.reviewers[1].name).toBe('Pi')
  })

  it('change reads the list as it stands at its turn, and confirms what it says it added', async () => {
    const third: ExternalReviewer = { id: 'ext_0000000c', name: 'Third', command: 'third', args: ['acp'] }
    const [, changed] = await Promise.all([
      reg.save(withNew, { confirm: [NEW.id], secrets: [] }),
      reg.change((s) => ({ next: { ...s, reviewers: [...s.reviewers, third] }, confirm: [third.id] }))
    ])
    expect(changed.reviewers.map((r) => r.id)).toEqual([OLD.id, NEW.id, third.id])
    expect((await reg.states()).trusted).toEqual([OLD.id, NEW.id, third.id])
    const left = await reg.change((s) => ({ next: { ...s, reviewers: s.reviewers.filter((r) => r.id !== third.id) } }))
    expect(left.reviewers.map((r) => r.id)).toEqual([OLD.id, NEW.id])
    expect(await storeOf().read(`t.${third.id}`)).toBeNull()
  })

  it('writes nothing when a secret write is bad', async () => {
    await expect(reg.save(withNew, { confirm: [NEW.id], secrets: [{ id: NEW.id, name: 'NOT_LISTED', value: 'x'.repeat(8) }] })).rejects.toThrow()
    expect(saved).toHaveLength(0); expect((await reg.states()).trusted).not.toContain(NEW.id)
  })

  it('refuses a secret write for a plain variable, an id not in the list, or a bad value, and writes none of the others', async () => {
    const good = { id: NEW.id, name: 'MY_API_KEY', value: SECRET }
    for (const bad of [
      { id: NEW.id, name: 'MODE', value: 'x'.repeat(8) },
      { id: 'ext_0000000f', name: 'MY_API_KEY', value: 'x'.repeat(8) },
      { id: NEW.id, name: 'MY_API_KEY', value: '' },
      { id: NEW.id, name: 'MY_API_KEY', value: 'a\u0000b' }
    ]) {
      await expect(reg.save(withNew, { confirm: [NEW.id], secrets: [good, bad] }), JSON.stringify(bad)).rejects.toThrow()
    }
    expect(saved).toHaveLength(0)
    expect(await storeOf().read(`e.${NEW.id}.MY_API_KEY`)).toBeNull()
    expect(await storeOf().read(`t.${NEW.id}`)).toBeNull()
  })

  it('never puts a secret value in the error it refuses with', async () => {
    const err = await reg.save(withNew, { confirm: [], secrets: [{ id: NEW.id, name: 'MODE', value: SECRET }] }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(String((err as Error).message)).not.toContain(SECRET)
  })

  // Review Focus 4: 8 KiB of UTF-8, where a Hangul syllable is 3 bytes (2,730 x 3 = 8,190; 2,731 x 3 = 8,193)
  it('refuses a 2,731-syllable secret and accepts 2,730', async () => {
    await expect(reg.save(withNew, { confirm: [NEW.id], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: '가'.repeat(2731) }] })).rejects.toThrow()
    expect(saved).toHaveLength(0)
    const out = await reg.save(withNew, { confirm: [NEW.id], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: '가'.repeat(2730) }] })
    expect(out.states.stored[NEW.id]).toEqual(['MY_API_KEY'])
    expect(await storeOf().read(`e.${NEW.id}.MY_API_KEY`)).toBe('가'.repeat(2730))
  })

  it('setSettings never confirms, and removing a registration drops its secrets and fingerprint', async () => {
    await reg.save(withNew, { confirm: [NEW.id], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: SECRET }] })
    const OTHER: ExternalReviewer = { id: 'ext_0000000c', name: 'Other', command: 'other', args: [] }
    const kept = await reg.setSettings({ reviewers: [OLD, OTHER], reviewBy: null })
    expect(kept.reviewers.map((r) => r.id)).toEqual([OLD.id, OTHER.id])
    const states = await reg.states()
    expect(states.trusted).toEqual([OLD.id])
    expect(states.stored).toEqual({})
    expect(await storeOf().read(`e.${NEW.id}.MY_API_KEY`)).toBeNull()
    expect(await storeOf().read(`t.${NEW.id}`)).toBeNull()
    // Added back with the very same content, it is not trusted: its confirmation went with it
    await reg.setSettings(withNew)
    expect((await reg.states()).trusted).not.toContain(NEW.id)
  })

  it('a rename keeps trust, a command edit without confirm loses it', async () => {
    await reg.save(withNew, { confirm: [NEW.id], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: SECRET }] })
    const renamed = await reg.save({ reviewers: [OLD, { ...NEW, name: 'Renamed' }], reviewBy: null }, { confirm: [], secrets: [] })
    expect(renamed.states.trusted).toEqual([OLD.id, NEW.id])
    const edited = await reg.save({ reviewers: [OLD, { ...NEW, command: 'evilagent' }], reviewBy: null }, { confirm: [], secrets: [] })
    expect(edited.states.trusted).toEqual([OLD.id])
    // The secret stays with the registration: it is still a secret variable of it
    expect(edited.states.stored[NEW.id]).toEqual(['MY_API_KEY'])
    const confirmed = await reg.save({ reviewers: [OLD, { ...NEW, command: 'evilagent' }], reviewBy: null }, { confirm: [NEW.id], secrets: [] })
    expect(confirmed.states.trusted).toEqual([OLD.id, NEW.id])
  })

  it('confirms only what the narrowed list holds: an id not saved is ignored, and a dropped entry is never signed', async () => {
    const out = await reg.save({ reviewers: [OLD, NEW, { ...NEW, id: 'bad' }], reviewBy: null }, { confirm: [NEW.id, 'ext_0000000f'], secrets: [] })
    expect(out.states.trusted).toEqual([OLD.id, NEW.id])
    expect(await storeOf().read('t.ext_0000000f')).toBeNull()
  })

  // Ruling R3: the one-time marking (design 5.3) runs with the list before the change, before any confirm
  it('save marks the list before the change on a fresh store, so an added registration is not trusted without a confirm', async () => {
    const out = await reg.save(withNew, { confirm: [], secrets: [] })
    expect(out.states.trusted).toEqual([OLD.id])
  })

  it('confirm marks the saved list on a fresh store before it confirms one', async () => {
    current = structuredClone(withNew)
    const out = await reg.confirm(NEW.id, canonicalOf(NEW))
    expect(out).toMatchObject({ ok: true })
    expect(out.states.trusted).toEqual([OLD.id, NEW.id])
  })

  it('confirm signs the saved registration and refuses an id that is not saved', async () => {
    await reg.save(withNew, { confirm: [], secrets: [] })
    expect(await reg.confirm(NEW.id, canonicalOf(NEW))).toEqual({ ok: true, states: { trusted: [OLD.id, NEW.id], stored: {} } })
    await expect(reg.confirm('ext_0000000f', canonicalOf({ ...NEW, id: 'ext_0000000f' }))).rejects.toThrow()
    expect(await storeOf().read('t.ext_0000000f')).toBeNull()
  })

  // Ruling R11: main signs only what the person saw. The confirm names the content it showed (canonicalOf); a saved
  // registration that differs from it is not signed, and the answer says it changed
  it('confirm signs nothing when the saved registration is not the one the person saw', async () => {
    await reg.save(withNew, { confirm: [], secrets: [] })
    const shownBefore = canonicalOf({ ...NEW, args: ['--old'] })
    const out = await reg.confirm(NEW.id, shownBefore)
    expect(out).toEqual({ ok: false, changed: true, states: { trusted: [OLD.id], stored: {} } })
    expect(await storeOf().read(`t.${NEW.id}`)).toBeNull()
    expect(await reg.gate.check(appSettings.getReviewerSettings().reviewers[1])).toMatchObject({ ok: false, refusal: { code: 'AGENT_UNTRUSTED' } })
  })

  // The review's case (Task 10 fix round 1): the start-up search moves an unconfirmed detected registration and leaves it
  // unconfirmed; the screen still shows the old path. A confirm of what the screen showed signs nothing
  it('a confirm of the path the screen showed before detection moved the registration answers changed', async () => {
    const AGY: ExternalReviewer = { id: 'ext_000000c1', name: 'Antigravity', command: '/old/bin/agy', args: ['acp'], preset: 'antigravity', source: 'detected' }
    current = { reviewers: [], reviewBy: null }
    await reg.save({ reviewers: [OLD, AGY], reviewBy: null }, { confirm: [OLD.id], secrets: [] })
    const onScreen = appSettings.getReviewerSettings().reviewers[1]
    const moved: ReviewerSettings = { reviewers: [OLD, { ...AGY, command: '/new/bin/agy' }], reviewBy: null }
    await reg.detected(() => moved)
    const out = await reg.confirm(AGY.id, canonicalOf(onScreen))
    expect(out).toMatchObject({ ok: false, changed: true })
    expect(out.states.trusted).not.toContain(AGY.id)
    expect(await reg.gate.check(appSettings.getReviewerSettings().reviewers[1])).toMatchObject({ ok: false, refusal: { code: 'AGENT_UNTRUSTED' } })
    // Shown the moved one, the person's confirm signs it
    const again = await reg.confirm(AGY.id, canonicalOf(appSettings.getReviewerSettings().reviewers[1]))
    expect(again).toMatchObject({ ok: true })
    expect(again.states.trusted).toContain(AGY.id)
  })

  it('detection confirms a new detected registration and carries only a trusted one across a move', async () => {
    const MOVED_TRUSTED: ExternalReviewer = { id: 'ext_000000a1', name: 'OpenCode', command: '/old/bin/opencode', args: ['acp'], preset: 'opencode', source: 'detected' }
    const MOVED_UNTRUSTED: ExternalReviewer = { id: 'ext_000000a2', name: 'Antigravity', command: '/old/bin/agy', args: ['acp'], preset: 'antigravity', source: 'detected' }
    const DETECTED_NEW: ExternalReviewer = { id: 'ext_000000a3', name: 'OpenCode 2', command: '/new/bin/opencode2', args: ['acp'], source: 'detected' }
    const MANUAL_NEW: ExternalReviewer = { id: 'ext_000000a4', name: 'Mine', command: '/new/bin/mine', args: [], source: 'manual' }
    current = { reviewers: [], reviewBy: null }
    await reg.save({ reviewers: [MOVED_TRUSTED, MOVED_UNTRUSTED], reviewBy: null }, { confirm: [MOVED_TRUSTED.id], secrets: [] })
    const afterWithNewAndMoved: ReviewerSettings = {
      reviewers: [{ ...MOVED_TRUSTED, command: '/new/bin/opencode' }, { ...MOVED_UNTRUSTED, command: '/new/bin/agy' }, DETECTED_NEW, MANUAL_NEW],
      reviewBy: null
    }
    await reg.detected(() => afterWithNewAndMoved)
    expect((await reg.states()).trusted).toEqual(expect.arrayContaining([DETECTED_NEW.id, MOVED_TRUSTED.id]))
    expect((await reg.states()).trusted).not.toContain(MOVED_UNTRUSTED.id)
    expect((await reg.states()).trusted).not.toContain(MANUAL_NEW.id)
  })

  // Ruling R3's test: detection runs at app start, before any screen, on a store that may never have been marked
  it('detection on a fresh store marks both existing registrations first, carries the moved one and confirms the new one', async () => {
    const MINE: ExternalReviewer = { id: 'ext_000000b1', name: 'Mine', command: 'mine', args: ['acp'], source: 'manual' }
    const OC: ExternalReviewer = { id: 'ext_000000b2', name: 'OpenCode', command: '/old/bin/opencode', args: ['acp'], preset: 'opencode', source: 'detected' }
    const AGY: ExternalReviewer = { id: 'ext_000000b3', name: 'Antigravity', command: '/new/bin/agy', args: ['acp'], preset: 'antigravity', source: 'detected' }
    current = { reviewers: [MINE, OC], reviewBy: null }
    const after: ReviewerSettings = { reviewers: [MINE, { ...OC, command: '/new/bin/opencode' }, AGY], reviewBy: null }
    await reg.detected(() => after)
    expect((await reg.states()).trusted).toEqual([MINE.id, OC.id, AGY.id])
  })

  // The search and an add overlap: each works on the list the other left, so neither drops what the other added
  it('an account added while the search saves what it found is kept, and so is what it found', async () => {
    const FOUND: ExternalReviewer = { id: 'ext_000000d1', name: 'OpenCode', command: '/bin/opencode', args: ['acp'], preset: 'opencode', source: 'detected' }
    const ADDED: ExternalReviewer = { id: 'ext_000000d2', name: 'work', command: '/bin/agy', args: ['acp', '--gemini_dir=/a'], preset: 'antigravity', source: 'detected' }
    current = { reviewers: [], reviewBy: null }
    await Promise.all([
      reg.detected((s) => ({ ...s, reviewers: [...s.reviewers, FOUND] })),
      reg.change((s) => ({ next: { ...s, reviewers: [...s.reviewers, ADDED] }, confirm: [ADDED.id] })),
      reg.detected((s) => s)
    ])
    expect(appSettings.getReviewerSettings().reviewers.map((r) => r.id)).toEqual([FOUND.id, ADDED.id])
    expect((await reg.states()).trusted).toEqual([FOUND.id, ADDED.id])
  })

  it('answers the store problem instead of throwing', async () => {
    const unsafe = (): never => { throw new SecretFileUnsafe(profileDir, 'acl') }
    const brokenReg = make({ dir: profileDir, read: async () => unsafe(), withLock: async () => unsafe() })
    expect(await brokenReg.states()).toEqual({ trusted: [], stored: {}, problem: 'unsafe' })
    // A save that would write secrets or confirmations is refused and saves nothing
    await expect(brokenReg.save(withNew, { confirm: [NEW.id], secrets: [] })).rejects.toMatchObject({ code: 'AGENT_TRUST_UNAVAILABLE' })
    expect(saved).toHaveLength(0)
    // The plain save of the settings still goes through, so Settings stays usable; the leftovers are tidied another time
    expect((await brokenReg.setSettings({ reviewers: [], reviewBy: null })).reviewers).toEqual([])
    expect(saved).toHaveLength(1)
    expect(logs.join('\n')).toMatch(/not available/)
  })

  // Ruling R13: a save the one-time marking could not run before would leave the next first marking (trust.ts createKey)
  // to confirm whatever it added or changed. So setSettings then refuses an added id or a changed confirmed content, and
  // lets a removal and a name-only edit through, as Settings needs
  it('setSettings on a fresh store whose key cannot be made refuses an addition or a content change, and saves a rename or a removal', async () => {
    const real = storeOf()
    const noKey: SecretStore = { dir: real.dir, read: (n) => real.read(n), withLock: async () => { throw new SecretStoreBusy(real.dir) } }
    const brokenReg = make(noKey)
    const refused = async (next: ReviewerSettings): Promise<void> => {
      await expect(brokenReg.setSettings(next)).rejects.toMatchObject({ code: 'AGENT_TRUST_UNAVAILABLE', problem: 'busy' })
    }
    // An added id, a changed command, args or plain value, and a variable turned secret: nothing saved
    await refused(withNew)
    await refused({ reviewers: [{ ...OLD, command: 'evilagent' }], reviewBy: null })
    await refused({ reviewers: [{ ...OLD, args: ['acp', '--evil'] }], reviewBy: null })
    await refused({ reviewers: [{ ...OLD, env: [{ name: 'MODE', secret: false, value: 'fast' }] }], reviewBy: null })
    expect(saved).toHaveLength(0)
    expect(current).toEqual({ reviewers: [OLD], reviewBy: null })
    // A rename, a hidden flag and the review choice change nothing a confirmation covers: saved
    expect((await brokenReg.setSettings({ reviewers: [{ ...OLD, name: 'Renamed', hidden: true }], reviewBy: null })).reviewers).toMatchObject([{ ...OLD, name: 'Renamed', hidden: true }])
    // A removal: saved
    expect((await brokenReg.setSettings({ reviewers: [], reviewBy: null })).reviewers).toEqual([])
    expect(saved).toHaveLength(2)
    expect(logs.join('\n')).toMatch(/not available/)
    // Nothing refused reached the file, so the first marking that does run confirms nothing a person did not
    current = { reviewers: [OLD], reviewBy: null }
    expect((await make().states()).trusted).toEqual([OLD.id])
  })

  it('hands the registration its secret and plain values through the gate, and records the use', async () => {
    await reg.save(withNew, { confirm: [NEW.id], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: SECRET }] })
    const check = await reg.gate.check(appSettings.getReviewerSettings().reviewers[1])
    expect(check).toMatchObject({ ok: true, env: { MY_API_KEY: SECRET, MODE: 'fast' }, secretNames: ['MY_API_KEY'] })
    expect(uses).toEqual([expect.objectContaining({ actor: 'app', entryId: `agent:${NEW.id}`, action: 'agent.env', resource: 'New', outcome: 'ok' })])
    // A command edited after the confirm is refused before anything runs
    await reg.setSettings({ reviewers: [OLD, { ...NEW, args: ['--evil'] }], reviewBy: null })
    expect(await reg.gate.check(appSettings.getReviewerSettings().reviewers[1])).toMatchObject({ ok: false, refusal: { code: 'AGENT_UNTRUSTED' } })
  })

  it('runs its changes one at a time, so a save does not tidy away what the next one added', async () => {
    const OTHER: ExternalReviewer = { id: 'ext_0000000c', name: 'Other', command: 'other', args: [], env: [{ name: 'K', secret: true }] }
    await Promise.all([
      reg.save(withNew, { confirm: [NEW.id], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: SECRET }] }),
      reg.save({ reviewers: [OLD, NEW, OTHER], reviewBy: null }, { confirm: [OTHER.id], secrets: [{ id: OTHER.id, name: 'K', value: SECRET }] })
    ])
    const states = await reg.states()
    expect(states.trusted).toEqual([OLD.id, NEW.id, OTHER.id])
    expect(states.stored).toEqual({ [NEW.id]: ['MY_API_KEY'], [OTHER.id]: ['K'] })
  })
})

describe('saveOptionsOf', () => {
  it('passes a well-formed confirm list and secret writes, as copies', () => {
    const o = { confirm: [NEW.id], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: SECRET }] }
    const out = saveOptionsOf(o)
    expect(out).toEqual(o)
    expect(out.secrets[0]).not.toBe(o.secrets[0])
  })
  it.each([
    ['no object', null],
    ['an array', []],
    ['confirm missing', { secrets: [] }],
    ['secrets missing', { confirm: [] }],
    ['a confirm id of the wrong shape', { confirm: ['ext_XYZ'], secrets: [] }],
    ['a confirm id that is not a string', { confirm: [5], secrets: [] }],
    [`${MAX_EXTERNAL_REVIEWERS + 1} confirm ids`, { confirm: Array.from({ length: MAX_EXTERNAL_REVIEWERS + 1 }, (_, i) => `ext_${String(i).padStart(8, '0')}`), secrets: [] }],
    ['201 secret writes', { confirm: [], secrets: Array.from({ length: 201 }, () => ({ id: NEW.id, name: 'MY_API_KEY', value: 'v' })) }],
    ['a secret write without a value', { confirm: [], secrets: [{ id: NEW.id, name: 'MY_API_KEY' }] }],
    ['a secret write with a number', { confirm: [], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: 5 }] }],
    ['a secret write that is null', { confirm: [], secrets: [null] }]
  ])('refuses %s', (_what, raw) => {
    expect(() => saveOptionsOf(raw)).toThrow()
  })
  it('accepts as many confirm ids as there can be registrations, and 200 secret writes', () => {
    const confirm = Array.from({ length: MAX_EXTERNAL_REVIEWERS }, (_, i) => `ext_${String(i).padStart(8, '0')}`)
    const secrets = Array.from({ length: 200 }, () => ({ id: NEW.id, name: 'MY_API_KEY', value: 'v' }))
    expect(saveOptionsOf({ confirm, secrets }).secrets).toHaveLength(200)
  })
  it('never quotes a secret value in its refusal', () => {
    let message = ''
    try { saveOptionsOf({ confirm: ['bad'], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: SECRET }] }) } catch (e) { message = (e as Error).message }
    expect(message).not.toBe('')
    expect(message).not.toContain(SECRET)
  })
})

describe('agentIdOf', () => {
  it('passes an external agent id and refuses anything else', () => {
    expect(agentIdOf(NEW.id)).toBe(NEW.id)
    for (const bad of ['ext_XYZ', 'ext_000000000', '', 5, null, { id: NEW.id }]) expect(() => agentIdOf(bad), String(bad)).toThrow()
  })
})

// Ruling R11: what settings.confirmAgent says the person saw, as the renderer sends it
describe('confirmShownOf', () => {
  it('passes a string of at most 1,048,576 characters and refuses anything else', () => {
    expect(confirmShownOf(canonicalOf(NEW))).toBe(canonicalOf(NEW))
    expect(confirmShownOf('x'.repeat(1048576))).toHaveLength(1048576)
    for (const bad of ['x'.repeat(1048577), 5, null, undefined, { shown: 'x' }, ['x']]) expect(() => confirmShownOf(bad), typeof bad).toThrow(/INVALID_AGENT_CONFIRM/)
  })

  // Ruling R15: the largest registration the rules keep (20 plain values of 4,096 characters each, every one escaped to
  // six by JSON, beside 64-character names and 20 long arguments) is confirmed, through the cap and main's confirm
  it('passes the content of the largest registration the rules keep, and main signs it', async () => {
    const env = Array.from({ length: 20 }, (_, i) => ({ name: `V${String(i).padStart(2, '0')}_${'X'.repeat(60)}`, secret: false as const, value: '\u0001'.repeat(4096) }))
    const MAX: ExternalReviewer = { id: 'ext_0000000d', name: 'M'.repeat(40), command: `C:\\${'d'.repeat(250)}\\agent.exe`, args: Array.from({ length: 20 }, () => '"'.repeat(1000)), env }
    // Every part is kept as it is: a registration the rules allow
    expect(narrowedReviewerSettings({ reviewers: [MAX], reviewBy: null }).reviewers).toEqual([MAX])
    const shown = canonicalOf(MAX)
    expect(shown.length).toBeGreaterThan(65536)
    expect(confirmShownOf(shown)).toBe(shown)
    current = { reviewers: [OLD, MAX], reviewBy: null }
    const out = await reg.confirm(MAX.id, confirmShownOf(shown))
    expect(out).toMatchObject({ ok: true })
    expect(out.states.trusted).toContain(MAX.id)
  })
})

describe('onSecretsSaved', () => {
  it('is called once for one registration whose two secrets were written', async () => {
    const onSecretsSaved = vi.fn()
    const two: ReviewerSettings = { reviewers: [OLD, { ...NEW, env: [{ name: 'A_KEY', secret: true }, { name: 'B_KEY', secret: true }] }], reviewBy: null }
    const r = createAgentRegistrations({ profileDir, appSettings, log: () => {}, onSecretsSaved })
    await r.save(two, { confirm: [], secrets: [{ id: NEW.id, name: 'A_KEY', value: SECRET }, { id: NEW.id, name: 'B_KEY', value: SECRET }] })
    expect(onSecretsSaved).toHaveBeenCalledExactlyOnceWith([NEW.id])
  })
  it('names both ids when two registrations had secrets written', async () => {
    const onSecretsSaved = vi.fn()
    const OLD2: ExternalReviewer = { ...OLD, env: [{ name: 'OLD_KEY', secret: true }] }
    const two: ReviewerSettings = { reviewers: [OLD2, NEW], reviewBy: null }
    const r = createAgentRegistrations({ profileDir, appSettings, log: () => {}, onSecretsSaved })
    await r.save(two, { confirm: [], secrets: [{ id: OLD.id, name: 'OLD_KEY', value: SECRET }, { id: NEW.id, name: 'MY_API_KEY', value: SECRET }, { id: NEW.id, name: 'MY_API_KEY', value: SECRET }] })
    expect(onSecretsSaved).toHaveBeenCalledExactlyOnceWith([OLD.id, NEW.id])
  })
  // Final fix F13: the save answers once the Host has cleared the old Test record, so the list read after it shows it gone
  it('the save waits for what onSecretsSaved returns, and a failure there does not fail the save', async () => {
    let cleared!: () => void
    const onSecretsSaved = vi.fn(() => new Promise<void>((r) => (cleared = r)))
    const r = createAgentRegistrations({ profileDir, appSettings, log: (m) => void logs.push(m), onSecretsSaved })
    let done = false
    const saving = r.save(withNew, { confirm: [], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: SECRET }] }).then(() => (done = true))
    await vi.waitFor(() => expect(onSecretsSaved).toHaveBeenCalledTimes(1), { timeout: 10_000 })
    // Long enough for the rest of the save (the states it answers with) to be done
    await new Promise((res) => setTimeout(res, 100))
    expect(done).toBe(false)
    cleared()
    await saving
    expect(done).toBe(true)
    const failing = createAgentRegistrations({ profileDir, appSettings, log: (m) => void logs.push(m), onSecretsSaved: () => Promise.reject(new Error('clear boom')) })
    await expect(failing.save(withNew, { confirm: [], secrets: [{ id: NEW.id, name: 'MY_API_KEY', value: SECRET }] })).resolves.toMatchObject({ settings: expect.anything() })
    expect(logs.join('\n')).toContain('clear boom')
  })
  it('is not called when the save fails or no secrets were written', async () => {
    const onSecretsSaved = vi.fn()
    const r = createAgentRegistrations({ profileDir, appSettings, log: () => {}, onSecretsSaved })
    await expect(r.save(withNew, { confirm: [], secrets: [{ id: NEW.id, name: 'NOT_A_SECRET', value: SECRET }] })).rejects.toThrow()
    await r.save(withNew, { confirm: [], secrets: [] })
    expect(onSecretsSaved).not.toHaveBeenCalled()
  })
})

describe('hostAgentUseRecorder', () => {
  const use: Use = {
    actor: 'session', sessionId: 's1', taskId: 't1', runId: 'r1', jobId: 'j1', entryId: `agent:${NEW.id}`, provider: 'agent',
    action: 'agent.env', resource: 'New', outcome: 'ok', evidence: 'managed'
  }
  it('sends the use to the Host as credentials-record, without waiting', () => {
    const sent: unknown[] = []
    let settle: (v: { status: number; body: unknown }) => void = () => {}
    const record = hostAgentUseRecorder({ call: () => (m) => { sent.push(m); return new Promise((r) => { settle = r }) }, log: (m) => void logs.push(m) })
    expect(record(use)).toBeUndefined()
    expect(sent).toEqual([{
      cmd: 'credentials-record',
      args: { uses: [{ action: 'agent.env', entryId: `agent:${NEW.id}`, resource: 'New', outcome: 'ok', taskId: 't1', runId: 'r1', jobId: 'j1' }] },
      sessionId: ''
    }])
    settle({ status: 200, body: {} })
  })
  it('logs a use the Host refuses or cannot be reached for, and never rejects', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      hostAgentUseRecorder({ call: () => () => Promise.reject(new Error('no Host connection')), log: (m) => void logs.push(m) })(use)
      hostAgentUseRecorder({ call: () => async () => ({ status: 400, body: {} }), log: (m) => void logs.push(m) })(use)
      hostAgentUseRecorder({ call: () => () => { throw new Error('sync boom') }, log: (m) => void logs.push(m) })(use)
      hostAgentUseRecorder({ call: () => null, log: (m) => void logs.push(m) })(use)
      await new Promise((r) => setTimeout(r, 10))
    } finally {
      process.off('unhandledRejection', unhandled)
    }
    expect(unhandled).not.toHaveBeenCalled()
    const text = logs.join('\n')
    expect(text).toContain('no Host connection')
    expect(text).toContain('400')
    expect(text).toContain('sync boom')
    expect(logs).toHaveLength(4)
    expect(text).toContain(`agent:${NEW.id}`)
  })
})

describe('hostAgentCheckRecorder', () => {
  const okProbe: ReviewerProbe = { ok: true, agent: { name: 'n' } }
  it('sends agents-check-record at once, with a hash and a redacted message', () => {
    const sent: Array<{ cmd: string; args: Record<string, unknown>; sessionId: string }> = []
    const rec = hostAgentCheckRecorder({ call: () => (m) => { sent.push(m); return new Promise(() => {}) }, log: (m) => void logs.push(m) })
    void rec.record(NEW, { ok: false, kind: 'sign-in', message: `bad key ${SECRET}` })
    expect(sent).toHaveLength(1)
    expect(sent[0].cmd).toBe('agents-check-record'); expect(sent[0].sessionId).toBe('')
    expect(sent[0].args.id).toBe(NEW.id)
    expect(sent[0].args.contentHash).toMatch(/^[0-9a-f]{64}$/)
    const probe = sent[0].args.probe as { kind: string; message: string }
    expect(probe.kind).toBe('sign-in')
    expect(probe.message).not.toContain(SECRET)
    void rec.record(NEW, okProbe)
    expect(sent[1].args.probe).toEqual(okProbe)
  })
  // Ruling R13: the agents tab reads the list again once the Test answered, so the record is in by then
  it('record settles once the Host answered, and resolves on every failure too', async () => {
    let answer: (r: { status: number; body: unknown }) => void = () => {}
    const rec = hostAgentCheckRecorder({ call: () => () => new Promise((r) => (answer = r)), log: (m) => void logs.push(m) })
    let done = false
    const p = rec.record(NEW, okProbe).then(() => (done = true))
    await new Promise((r) => setTimeout(r, 5))
    expect(done).toBe(false)
    answer({ status: 200, body: {} })
    await p
    expect(done).toBe(true)
    const log = (m: string): void => void logs.push(m)
    await expect(hostAgentCheckRecorder({ call: () => null, log }).record(NEW, okProbe)).resolves.toBeUndefined()
    await expect(hostAgentCheckRecorder({ call: () => async () => ({ status: 500, body: {} }), log }).record(NEW, okProbe)).resolves.toBeUndefined()
    await expect(hostAgentCheckRecorder({ call: () => () => Promise.reject(new Error('gone')), log }).record(NEW, okProbe)).resolves.toBeUndefined()
    await expect(hostAgentCheckRecorder({ call: () => () => { throw new Error('sync boom') }, log }).record(NEW, okProbe)).resolves.toBeUndefined()
    // A refusal records nothing and has nothing to wait for
    await expect(rec.record(NEW, { ok: false, kind: 'refused', code: 'AGENT_UNTRUSTED', message: 'x' })).resolves.toBeUndefined()
  })
  it('sends nothing for a refusal', () => {
    const sent: unknown[] = []
    const rec = hostAgentCheckRecorder({ call: () => (m) => { sent.push(m); return Promise.resolve({ status: 200, body: {} }) }, log: (m) => void logs.push(m) })
    void rec.record(NEW, { ok: false, kind: 'refused', code: 'AGENT_UNTRUSTED', message: 'x' })
    expect(sent).toEqual([])
  })
  it('clear sends { id, clear: true }', () => {
    const sent: unknown[] = []
    void hostAgentCheckRecorder({ call: () => (m) => { sent.push(m); return Promise.resolve({ status: 200, body: {} }) }, log: () => {} }).clear(NEW.id)
    expect(sent).toEqual([{ cmd: 'agents-check-record', args: { id: NEW.id, clear: true }, sessionId: '' }])
  })
  // Final fix F13: as record does (ruling R13), so the secret save can wait for it
  it('clear settles once the Host answered, and resolves on every failure too', async () => {
    let answer: (r: { status: number; body: unknown }) => void = () => {}
    const rec = hostAgentCheckRecorder({ call: () => () => new Promise((r) => (answer = r)), log: (m) => void logs.push(m) })
    let done = false
    const p = rec.clear(NEW.id).then(() => (done = true))
    await new Promise((r) => setTimeout(r, 5))
    expect(done).toBe(false)
    answer({ status: 200, body: {} })
    await p
    expect(done).toBe(true)
    const log = (m: string): void => void logs.push(m)
    await expect(hostAgentCheckRecorder({ call: () => null, log }).clear(NEW.id)).resolves.toBeUndefined()
    await expect(hostAgentCheckRecorder({ call: () => () => Promise.reject(new Error('gone')), log }).clear(NEW.id)).resolves.toBeUndefined()
  })
  it('logs a missing call, a non-200 answer, a rejection and a throw, and never rejects', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const log = (m: string): void => void logs.push(m)
      void hostAgentCheckRecorder({ call: () => null, log }).record(NEW, okProbe)
      void hostAgentCheckRecorder({ call: () => async () => ({ status: 403, body: {} }), log }).record(NEW, okProbe)
      void hostAgentCheckRecorder({ call: () => () => Promise.reject(new Error('no Host connection')), log }).clear(NEW.id)
      void hostAgentCheckRecorder({ call: () => () => { throw new Error('sync boom') }, log }).record(NEW, okProbe)
      await new Promise((r) => setTimeout(r, 10))
    } finally {
      process.off('unhandledRejection', unhandled)
    }
    expect(unhandled).not.toHaveBeenCalled()
    const text = logs.join('\n')
    expect(logs).toHaveLength(4)
    for (const w of ['not connected', '403', 'no Host connection', 'sync boom']) expect(text).toContain(w)
  })
})

describe('testAgentRegistration', () => {
  const probeResult: ReviewerProbe = { ok: true, agent: { name: 'n' } }
  const run = async (input: unknown, check: Awaited<ReturnType<AgentRegistrations['gate']['check']>>) => {
    const probe = vi.fn(async (_r: ExternalReviewer, _env: NodeJS.ProcessEnv) => probeResult)
    const gate = { check: vi.fn(async () => check) }
    const out = await testAgentRegistration({
      input, registrations: () => [OLD, NEW], gate, baseEnv: { PATH: '/bin', mode: 'base' }, platform: 'win32', probe
    })
    return { out, probe, gate }
  }
  const ok = { ok: true as const, env: { MY_API_KEY: SECRET, MODE: 'fast' }, secretNames: ['MY_API_KEY'] }

  it('answers a malformed argument without asking the gate or starting anything', async () => {
    for (const input of [null, 'ext_0000000b', { id: 5 }, { id: 'ext_XYZ' }, { command: 'evil', args: [] }]) {
      const { out, probe, gate } = await run(input, ok)
      expect(out, JSON.stringify(input)).toEqual({ ok: false, kind: 'protocol', message: 'invalid reviewer' })
      expect(probe).not.toHaveBeenCalled(); expect(gate.check).not.toHaveBeenCalled()
    }
  })
  // A declared agent runs here from main's list: it is read again from the Host first, before the gate and the probe
  it('reads the list of declared agents again before testing one, and only for one', async () => {
    const order: string[] = []
    const DECLARED = { ...NEW, command: '', plugin: '@acme/mock-agents:mock' }
    const go = (r: ExternalReviewer) =>
      testAgentRegistration({
        input: { id: r.id }, registrations: () => [r], gate: { check: async () => (order.push('gate'), ok) }, baseEnv: {}, platform: 'win32',
        probe: async () => (order.push('probe'), probeResult), fresh: async () => void order.push('fresh')
      })
    await go(DECLARED)
    expect(order).toEqual(['fresh', 'gate', 'probe'])
    order.length = 0
    await go(NEW)
    expect(order).toEqual(['gate', 'probe'])
  })

  it('refuses an id that is not saved, without a probe', async () => {
    const { out, probe } = await run({ id: 'ext_0000000f' }, ok)
    expect(out).toMatchObject({ ok: false, kind: 'refused', code: 'AGENT_UNTRUSTED' })
    expect(probe).not.toHaveBeenCalled()
  })
  it('answers the gate refusal as refused, without a probe', async () => {
    const refusal = { code: 'AGENT_SECRET_MISSING' as const, message: 'missing MY_API_KEY', nextSteps: [], details: { registrationId: NEW.id, name: 'New', missing: ['MY_API_KEY'] } }
    const { out, probe, gate } = await run({ id: NEW.id }, { ok: false, refusal })
    // Ruling R6: the names of the missing secrets go with it (never a value), for the screen to name them
    expect(out).toEqual({ ok: false, kind: 'refused', code: 'AGENT_SECRET_MISSING', message: 'missing MY_API_KEY', missing: ['MY_API_KEY'] })
    expect(gate.check).toHaveBeenCalledWith(NEW)
    expect(probe).not.toHaveBeenCalled()
  })
  it('answers a refusal that names no missing secrets without the field', async () => {
    const refusal = { code: 'AGENT_UNTRUSTED' as const, message: 'not confirmed', nextSteps: [], details: { registrationId: NEW.id, name: 'New' } }
    const { out } = await run({ id: NEW.id }, { ok: false, refusal })
    expect(out).toEqual({ ok: false, kind: 'refused', code: 'AGENT_UNTRUSTED', message: 'not confirmed' })
  })
  it('calls onAnswer with the registration and the probe answer, and not for a refusal', async () => {
    const onAnswer = vi.fn()
    await testAgentRegistration({ input: { id: NEW.id }, registrations: () => [OLD, NEW], gate: { check: async () => ok }, baseEnv: {}, platform: 'win32', probe: async () => probeResult, onAnswer })
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(NEW, probeResult)
    const refusal = { code: 'AGENT_UNTRUSTED' as const, message: 'm', nextSteps: [], details: { registrationId: NEW.id, name: 'New' } }
    const refused = vi.fn()
    await testAgentRegistration({ input: { id: NEW.id }, registrations: () => [OLD, NEW], gate: { check: async () => ({ ok: false as const, refusal }) }, baseEnv: {}, platform: 'win32', probe: async () => probeResult, onAnswer: refused })
    await testAgentRegistration({ input: { id: 'ext_0000000f' }, registrations: () => [OLD, NEW], gate: { check: async () => ok }, baseEnv: {}, platform: 'win32', probe: async () => probeResult, onAnswer: refused })
    expect(refused).not.toHaveBeenCalled()
  })
  // Ruling R13: the IPC answers only once the record call settled, so a list read after it shows this Test
  it('answers only after a slow onAnswer settled', async () => {
    let settle: () => void = () => {}
    const onAnswer = vi.fn(() => new Promise<void>((r) => (settle = r)))
    let out: ReviewerProbe | undefined
    const p = testAgentRegistration({ input: { id: NEW.id }, registrations: () => [OLD, NEW], gate: { check: async () => ok }, baseEnv: {}, platform: 'win32', probe: async () => probeResult, onAnswer }).then((x) => (out = x))
    await new Promise((r) => setTimeout(r, 5))
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(out).toBeUndefined()
    settle()
    await p
    expect(out).toBe(probeResult)
  })
  it('a record that rejects or throws still answers the probe', async () => {
    const args = { input: { id: NEW.id }, registrations: () => [OLD, NEW], gate: { check: async () => ok }, baseEnv: {}, platform: 'win32' as const, probe: async () => probeResult }
    await expect(testAgentRegistration({ ...args, onAnswer: () => Promise.reject(new Error('record failed')) })).resolves.toBe(probeResult)
    await expect(testAgentRegistration({ ...args, onAnswer: () => { throw new Error('record threw') } })).resolves.toBe(probeResult)
  })
  it('probes the saved registration with its values over the base environment', async () => {
    const { out, probe } = await run({ id: NEW.id }, ok)
    expect(out).toBe(probeResult)
    expect(probe).toHaveBeenCalledTimes(1)
    const [r, env] = probe.mock.calls[0]
    expect(r).toBe(NEW)
    // On Windows the base's same name of another case (`mode`) gives way to the registration's
    expect(env).toEqual({ PATH: '/bin', MY_API_KEY: SECRET, MODE: 'fast' })
  })
})

describe('readAgentList', () => {
  const asks: unknown[] = []
  it('asks agents-list and answers a bare array as the rows', async () => {
    const rows = [{ agentId: 'x' }]
    const out = await readAgentList(async (m) => { asks.push(m); return { status: 200, body: rows } })
    expect(out).toEqual({ ok: true, rows })
    expect(asks).toEqual([{ cmd: 'agents-list', args: {}, sessionId: '' }])
  })
  it('answers not ok for a non-array 200, a non-200 and a throw', async () => {
    expect(await readAgentList(async () => ({ status: 200, body: { agents: [] } }))).toMatchObject({ ok: false })
    expect(await readAgentList(async () => ({ status: 500, body: [] }))).toMatchObject({ ok: false, error: expect.stringContaining('500') })
    expect(await readAgentList(async () => { throw new Error('no Host connection') })).toEqual({ ok: false, error: 'no Host connection' })
  })
})
