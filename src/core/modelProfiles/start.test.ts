// A conversation reopened on the profile its session started on (design 3.5, modelProfileReopen): what is put on again,
// what is refused MODEL_PROFILE_CHANGED and how the refusal says it, and the earlier models a 2.x terminal keeps listing.
import { describe, it, expect } from 'vitest'
import type { ModelProfile, ModelProfilesPort } from './types'
import { bindingOf } from './store'
import { opencodeProfileConfig } from './opencodeConfig'
import { modelProfileReopen, modelProfileStart } from './start'

const T = '2026-12-13T00:00:00.000Z'
const BASE = 'http://127.0.0.1:11434'
const profileOf = (over: Partial<ModelProfile> = {}): ModelProfile => ({
  id: 'mp_0123456789ab',
  revision: 1,
  name: 'GPT OSS',
  agentProviderId: 'opencode',
  modelProviderId: 'ollama',
  modelId: 'gpt-oss:20b',
  runtimeId: 'local',
  authKind: 'local-no-auth',
  endpoint: { baseUrl: BASE },
  billingKind: 'local',
  allowInCollaboration: false,
  status: 'active',
  createdAt: T,
  updatedAt: T,
  ...over
})
const STARTED = profileOf()
const MOVED = profileOf({ revision: 2, modelId: 'qwen3:4b' })
const portOf = (profiles: ModelProfile[]): ModelProfilesPort => ({ read: async () => ({ version: 1, profiles, allowedEndpoints: [] }), check: async () => ({ ok: true }) })
const OPENCODE = { name: 'OpenCode', opencode: true }
const refusalOf = async (p: Promise<unknown>): Promise<Error & { code?: string; details?: unknown }> =>
  p.then(
    () => {
      throw new Error('not refused')
    },
    (e: Error & { code?: string; details?: unknown }) => e
  )

describe('modelProfileReopen', () => {
  it('says a change is a person’s to accept, in Astera or with sessions resume, and never a revision', async () => {
    const changed = await refusalOf(modelProfileReopen(portOf([MOVED]), bindingOf(STARTED), OPENCODE, { accept: false, keepsLast: true }))
    expect(changed.code).toBe('MODEL_PROFILE_CHANGED')
    const gone = await refusalOf(modelProfileReopen(portOf([]), bindingOf(STARTED), OPENCODE, { accept: false, keepsLast: false }))
    expect(gone.code).toBe('MODEL_PROFILE_CHANGED')
    for (const e of [changed, gone]) {
      expect(e.message).toContain('a person')
      expect(e.message).toContain('in Astera')
      expect(e.message).toContain('astera sessions resume --accept-model-change')
      expect(e.message).toContain('an agent cannot accept it')
      expect(e.message).not.toMatch(/revision/)
    }
    expect(changed.message).toContain('gpt-oss:20b at http://127.0.0.1:11434 is now qwen3:4b at http://127.0.0.1:11434')
  })

  it('a profile edited back to the same model and address is no change: put on again on its new revision', async () => {
    const back = profileOf({ revision: 3 })
    const r = await modelProfileReopen(portOf([back]), bindingOf(STARTED), OPENCODE, { accept: false, keepsLast: true, kept: ['llama3:8b'] })
    expect(r.binding).toEqual(bindingOf(back))
    expect(r.start?.binding).toEqual(bindingOf(back))
    expect(r.start?.config).toEqual(opencodeProfileConfig(bindingOf(back), ['llama3:8b']))
    expect(r.kept).toEqual(['llama3:8b'])
  })

  it('a 2.x terminal keeps the models the conversation was on, never the one it is on now; others never list them', async () => {
    // A change accepted: the model it leaves joins the kept ones
    const accepted = await modelProfileReopen(portOf([MOVED]), bindingOf(STARTED), OPENCODE, { accept: true, keepsLast: true, kept: ['llama3:8b'] })
    expect(accepted.kept).toEqual(['llama3:8b', 'gpt-oss:20b'])
    expect(accepted.start?.config).toEqual(opencodeProfileConfig(bindingOf(MOVED), ['llama3:8b', 'gpt-oss:20b']))
    // Back to a model it kept: that one leaves the list, the one it left joins it
    const back = profileOf({ revision: 3, modelId: 'llama3:8b' })
    const returned = await modelProfileReopen(portOf([back]), bindingOf(MOVED), OPENCODE, { accept: true, keepsLast: true, kept: ['llama3:8b', 'gpt-oss:20b'] })
    expect(returned.kept).toEqual(['gpt-oss:20b', 'qwen3:4b'])
    // The same revision: listed again, as they are
    const same = await modelProfileReopen(portOf([MOVED]), bindingOf(MOVED), OPENCODE, { accept: false, keepsLast: true, kept: ['gpt-oss:20b', 'gpt-oss:20b', 'qwen3:4b'] })
    expect(same.kept).toEqual(['gpt-oss:20b'])
    expect(same.start?.config).toEqual(opencodeProfileConfig(bindingOf(MOVED), ['gpt-oss:20b']))
    // A 1.x terminal or a chat: none listed, and none added
    const plain = await modelProfileReopen(portOf([MOVED]), bindingOf(STARTED), OPENCODE, { accept: true, keepsLast: false, kept: ['llama3:8b'] })
    expect(plain.start?.config).toEqual(opencodeProfileConfig(bindingOf(MOVED)))
    expect(plain.kept).toEqual(['llama3:8b'])
    // An address that moved adds none
    const address = profileOf({ revision: 2, endpoint: { baseUrl: 'http://10.0.0.5:11434' } })
    expect((await modelProfileReopen(portOf([address]), bindingOf(STARTED), OPENCODE, { accept: true, keepsLast: true })).kept).toEqual([])
    // Gone and accepted: no profile, nothing kept
    expect(await modelProfileReopen(portOf([]), bindingOf(STARTED), OPENCODE, { accept: true, keepsLast: true, kept: ['llama3:8b'] })).toEqual({})
  })
})

// Fix round 1: a caller with no model profiles (no port, such as the app's own driver) is told they are not available to
// it, not that its Host keeps none
describe('a caller with no model profiles', () => {
  it('is refused MODEL_PROFILE_UNKNOWN, saying model profiles are not available to it, on a start and a reopen', async () => {
    const start = modelProfileStart(undefined, 'GPT OSS', { name: 'OpenCode', opencode: true })
    await expect(start).rejects.toMatchObject({ code: 'MODEL_PROFILE_UNKNOWN', message: expect.stringContaining('model profiles are not available to this caller') })
    await expect(start).rejects.not.toMatchObject({ message: expect.stringContaining('keeps none') })
    const reopen = modelProfileReopen(undefined, bindingOf(STARTED), { name: 'OpenCode', opencode: true }, { accept: false, keepsLast: false })
    await expect(reopen).rejects.toMatchObject({ code: 'MODEL_PROFILE_UNKNOWN', message: expect.stringContaining('model profiles are not available to this caller') })
  })
})
