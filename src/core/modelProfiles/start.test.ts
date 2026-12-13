// A conversation reopened on the profile its session started on (design 3.5, modelProfileReopen): what is put on again,
// what is refused MODEL_PROFILE_CHANGED and how the refusal says it, and the earlier models a 2.x terminal keeps listing.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ko } from '../i18n/messages/ko'
import type { ModelProfile, ModelProfilesPort } from './types'
import { bindingOf } from './store'
import { opencodeProfileConfig } from './opencodeConfig'
import { observedModelOfOptions } from './usage'
import { bindingsHeldAfter, heldBindingsOf, modelNotSelectable, modelOptionOf, modelProfileReopen, modelProfileStart, profileModelPick } from './start'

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

// Final review I1: a terminal's record keeps the bindings it held before the one it is on, so the answers its conversation
// gave on them stay counted under their profile (readOpencodeUsage). One that accepted a change, or a profile gone, holds the
// binding it left; a start on the same binding (or one edited back to the same model) holds nothing more
describe('the bindings a terminal record has held', () => {
  const A = bindingOf(STARTED)
  const B = bindingOf(MOVED)
  it('reads whole bindings only, oldest first; anything else reads as none', () => {
    expect(heldBindingsOf(undefined)).toEqual([])
    expect(heldBindingsOf('x')).toEqual([])
    expect(heldBindingsOf([A, { profileId: 'mp_0123456789ab' }, 7, null, B])).toEqual([A, B])
  })
  it('holds the binding a start left, once and last', () => {
    expect(bindingsHeldAfter([], A, B)).toEqual([A])
    expect(bindingsHeldAfter([], A, undefined)).toEqual([A])
    expect(bindingsHeldAfter([A, B], A, bindingOf(profileOf({ revision: 3, modelId: 'llama3:8b' })))).toEqual([B, A])
  })
  it('holds nothing more for a start on the same binding, or one edited back to the same model', () => {
    expect(bindingsHeldAfter([], A, A)).toEqual([])
    expect(bindingsHeldAfter([B], A, bindingOf(profileOf({ revision: 3 })))).toEqual([B])
  })
})

// Final review M2: a profile named by something that is not text (a damaged state's Task) is refused as unknown
describe('a profile named by a value that is not text', () => {
  it('is refused MODEL_PROFILE_UNKNOWN, not a TypeError', async () => {
    await expect(modelProfileStart(portOf([STARTED]), 7 as never, OPENCODE)).rejects.toMatchObject({ code: 'MODEL_PROFILE_UNKNOWN' })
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

// Task 12 real run, controller ruling 7: the jobs guide's model profiles paragraph says what a reopen does, sentence by
// sentence as modelProfileReopen and the app's dialog (renderer lib/modelProfileChange.ts, the ko strings) do it: the
// dialog's words about the last model and the model kept in the list are a 2.x terminal's whose profile changed its model;
// a profile gone offers OpenCode's own settings and keeps nothing; an address that moved warns, on a 2.x terminal, that the
// new Ollama may not have the last model. And the chat's model menu, and which model usage counts under
describe('docs/jobs.md on a reopen after a model profile changed', () => {
  const doc = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/jobs.md'), 'utf8')
  const start = doc.indexOf('**모델 프로필.**')
  const para = doc.slice(start, doc.indexOf('\n', start))
  it('narrows the last-model words and the kept model to a 2.x terminal whose profile changed its model', () => {
    expect(start).toBeGreaterThan(0)
    expect(para).toContain('2.x 터미널의 프로필이 모델을 바꿨을 때')
    expect(para).toContain('터미널에서 `/models` 로 고르라고')
    // The old sentence put the 2.x words on every change, an archived or deleted profile included
    expect(para).not.toContain('그 사이 프로필이 바뀌었거나 보관되었거나 없어졌으면 Astera 가 먼저 사람에게 묻습니다. 묻는 창은 터미널이 마지막에 쓴 모델로 이어진다고')
  })
  it("says a profile gone offers OpenCode's own settings and keeps nothing, and an address that moved warns", () => {
    expect(para).toContain(`\`${ko['modelProfiles.changed.continueAsIs']}\``)
    expect(para).toContain('아무 모델도 남겨 두지 않습니다')
    expect(para).toContain('바뀐 주소의 Ollama 에 마지막에 쓰던 모델이 없으면 답하지 않을 수 있다고')
  })
  it("says the chat's model menu can list OpenCode's own models, and that usage counts under the model that answered", () => {
    expect(para).toContain("채팅의 모델 메뉴에는 프로필의 모델 말고도 OpenCode 자신의 설정에 있는 다른 모델이 보일 수 있습니다")
    expect(para).toContain('답한 모델 아래에')
  })
  // Ruling 29: a reopened chat on a profile answers on the profile's model, and a model picked in it before is not kept
  it("says a reopened chat answers on the profile's model, a model picked in it before is not kept, and an agent that cannot take it is refused", () => {
    expect(para).toContain('다시 연 채팅은 언제나 프로필의 모델로 답합니다')
    expect(para).toContain('그 전에 채팅에서 고른 모델은 이어지지 않습니다')
    expect(para).toContain('`MODEL_PROFILE_NOT_SELECTABLE`')
    // The set itself is sent to the agent: what is held back is the prompt
    expect(para).toContain('프롬프트를 보내지 않고')
    expect(para).not.toContain('아무것도 보내지 않고')
    // The old sentence said only that a chat uses the new model
    expect(para).not.toContain('채팅과 1.x 터미널은 새 모델을 쓰고')
  })
  // Ruling 31: the Model Profile Gate passed in real runs (2026-12-13, Runs 1-4), so the support table reads Supported
  it('says the feature was checked with real OpenCode and Ollama and is Supported in the support table', () => {
    expect(para).toContain('실제 OpenCode 와 Ollama 로 돌려 확인했고, 지원표에서는 `Supported` 입니다')
    expect(para).not.toContain('`Unverified`')
  })
})

// Ruling 29: a chat reopened on a model profile is set to the profile's model through its model option, found as the chat's
// model menu finds it; an agent that offers none, or not the profile's model, is refused, never fallen back from
describe("a reopened chat's model pick", () => {
  const b = bindingOf(MOVED)
  const option = (o: Record<string, unknown> = {}) => ({ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'ollama/gpt-oss:20b', options: [{ value: 'ollama/gpt-oss:20b', name: 'gpt-oss:20b' }, { value: 'ollama/qwen3:4b', name: 'qwen3:4b' }], ...o })
  const mode = { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'build', options: [{ value: 'build', name: 'Build' }] }
  it("finds the model option by its category 'model' alone, as the chat's model menu and the usage key do", () => {
    expect(modelOptionOf([mode, option()])?.id).toBe('model')
    expect(modelOptionOf([mode, option({ id: 'llm' })])?.id).toBe('llm')
    // An option named `model` outside the category is not the model the menu shows or the usage is keyed under
    expect(modelOptionOf([mode, option({ category: undefined })])).toBeUndefined()
    expect(modelOptionOf([mode, option({ category: 'other' })])).toBeUndefined()
    expect(modelOptionOf([mode])).toBeUndefined()
    expect(profileModelPick([mode, option({ category: undefined })], b)).toEqual({ ok: false, reason: 'no-model-option' })
  })
  it('sets the option the usage reads: once set, the observed model is the profile\'s', () => {
    const decoy = option({ id: 'model', category: undefined, currentValue: 'ollama/gpt-oss:20b' })
    const options = [decoy, option({ id: 'llm' }), mode]
    const pick = profileModelPick(options, b)
    expect(pick).toEqual({ ok: true, configId: 'llm', value: 'ollama/qwen3:4b' })
    const after = options.map((o) => (pick.ok && o.id === pick.configId ? { ...o, currentValue: pick.value } : o))
    expect(observedModelOfOptions(after)).toEqual({ modelProviderId: 'ollama', modelId: 'qwen3:4b' })
  })
  it("picks the binding's model as OpenCode values it, though the agent is on another one or on it already", () => {
    expect(profileModelPick([mode, option()], b)).toEqual({ ok: true, configId: 'model', value: 'ollama/qwen3:4b' })
    expect(profileModelPick([option({ currentValue: 'ollama/qwen3:4b' })], b)).toEqual({ ok: true, configId: 'model', value: 'ollama/qwen3:4b' })
  })
  it("says why when there is nothing to pick: no model option, or not the binding's model among its values", () => {
    expect(profileModelPick([], b)).toEqual({ ok: false, reason: 'no-model-option' })
    expect(profileModelPick([mode], b)).toEqual({ ok: false, reason: 'no-model-option' })
    expect(profileModelPick([option({ options: [{ value: 'ollama/gpt-oss:20b', name: 'x' }] })], b)).toEqual({ ok: false, reason: 'model-not-offered' })
    // A value spelled otherwise is not the binding's model: OpenCode answers on the model it names
    expect(profileModelPick([option({ options: [{ value: 'qwen3:4b', name: 'x' }] })], b)).toEqual({ ok: false, reason: 'model-not-offered' })
    expect(profileModelPick([option({ type: 'boolean', currentValue: true, options: undefined })], b)).toEqual({ ok: false, reason: 'model-not-offered' })
  })
  it('refuses MODEL_PROFILE_NOT_SELECTABLE with its reason, naming the model and the profile, never a revision', () => {
    for (const reason of ['no-model-option', 'model-not-offered', 'refused'] as const) {
      const e = modelNotSelectable({ name: 'OpenCode' }, b, reason, reason === 'refused' ? 'the agent said no' : undefined)
      expect(e).toBeInstanceOf(Error)
      expect(e).toMatchObject({ code: 'MODEL_PROFILE_NOT_SELECTABLE', reason })
      expect(e.message).toContain('ollama/qwen3:4b')
      expect(e.message).toContain('GPT OSS')
      expect(e.message).not.toMatch(/revision/)
    }
    expect(modelNotSelectable({ name: 'OpenCode' }, b, 'refused', 'the agent said no').message).toContain('the agent said no')
  })
})
