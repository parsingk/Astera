// The inline config an OpenCode session runs on a model profile with, and its merge into the person's own
// OPENCODE_CONFIG_CONTENT (model profiles design 3.3, 3.4; measured in r12-model-profile-measured.md).
import { describe, it, expect } from 'vitest'
import { mergeOpencodeContent, opencodeModelOf, opencodeProfileConfig } from './opencodeConfig'
import type { ModelBinding } from './types'

const binding = (over: Partial<ModelBinding> = {}): ModelBinding => ({
  profileId: 'mp_0123456789ab',
  revision: 1,
  name: 'GPT OSS',
  modelProviderId: 'ollama',
  modelId: 'gpt-oss:20b',
  baseUrl: 'http://127.0.0.1:11434',
  runtimeId: 'local',
  billingKind: 'local',
  authKind: 'local-no-auth',
  ...over
})

const ASK = { edit: 'ask', bash: 'ask', webfetch: 'ask' }

// Ruling 29: the value a reopened chat sets its model option to is the model the inline config starts it on
describe('opencodeModelOf', () => {
  it("is the inline config's provider and the binding's model, as OpenCode's model option values it", () => {
    expect(opencodeModelOf(binding())).toBe('ollama/gpt-oss:20b')
    expect(opencodeModelOf(binding({ modelId: 'timHan/llama3.2korean3B4QKM:latest' }))).toBe('ollama/timHan/llama3.2korean3B4QKM:latest')
    expect(opencodeProfileConfig(binding({ modelId: 'qwen3:4b' })).model).toBe(opencodeModelOf(binding({ modelId: 'qwen3:4b' })))
  })
})

describe('opencodeProfileConfig', () => {
  it("is the measured config: an `ollama` provider at the binding's address, its model, OpenCode's own provider off", () => {
    expect(opencodeProfileConfig(binding())).toEqual({
      provider: {
        ollama: {
          npm: '@ai-sdk/openai-compatible',
          name: 'Ollama',
          options: { baseURL: 'http://127.0.0.1:11434/v1' },
          models: { 'gpt-oss:20b': { name: 'gpt-oss:20b' } }
        }
      },
      model: 'ollama/gpt-oss:20b',
      disabled_providers: ['opencode']
    })
  })

  it("lists extra models after the binding's own, and starts on the binding's", () => {
    const c = opencodeProfileConfig(binding(), ['qwen3:4b']) as { provider: { ollama: { models: Record<string, unknown> } }; model: string }
    expect(Object.keys(c.provider.ollama.models)).toEqual(['gpt-oss:20b', 'qwen3:4b'])
    expect(c.provider.ollama.models['qwen3:4b']).toEqual({ name: 'qwen3:4b' })
    expect(c.model).toBe('ollama/gpt-oss:20b')
    // The binding's own, named again, is listed once
    expect(Object.keys((opencodeProfileConfig(binding(), ['gpt-oss:20b']) as typeof c).provider.ollama.models)).toEqual(['gpt-oss:20b'])
  })

  it('keeps an odd model id a key of its own', () => {
    const c = opencodeProfileConfig(binding({ modelId: '__proto__' })) as { provider: { ollama: { models: Record<string, unknown> } } }
    expect(Object.keys(c.provider.ollama.models)).toEqual(['__proto__'])
    expect(JSON.parse(JSON.stringify(c)).provider.ollama.models).toHaveProperty('__proto__')
  })
})

describe('mergeOpencodeContent', () => {
  it("with only the ask permission is what the ask launch wrote before, byte for byte", () => {
    // opencodeAskConfig(undefined), as launch.ts had it
    expect(mergeOpencodeContent(undefined, { permission: ASK })).toBe('{"permission":{"edit":"ask","bash":"ask","webfetch":"ask"}}')
    // and over a person's own object: their keys first, `permission` where it was
    expect(mergeOpencodeContent('{"model":"x/y","permission":{"bash":"allow"},"z":1}', { permission: ASK })).toBe(
      JSON.stringify({ model: 'x/y', permission: ASK, z: 1 })
    )
  })

  it("keeps the person's other providers and disabled ones, and takes the profile's ollama provider and model", () => {
    const profile = opencodeProfileConfig(binding())
    const merged = JSON.parse(mergeOpencodeContent('{"provider":{"x":{}},"disabled_providers":["y"],"model":"x/m"}', { profile }))
    expect(merged.provider.x).toEqual({})
    expect(merged.provider.ollama).toEqual((profile.provider as { ollama: unknown }).ollama)
    expect(merged.model).toBe('ollama/gpt-oss:20b')
    expect(merged.disabled_providers).toEqual(['y', 'opencode'])
    expect(merged).not.toHaveProperty('permission')
    // A disabled provider the person already named is not named twice
    expect(JSON.parse(mergeOpencodeContent('{"disabled_providers":["opencode","y"]}', { profile })).disabled_providers).toEqual(['opencode', 'y'])
  })

  it("replaces the person's own ollama provider whole", () => {
    const merged = JSON.parse(mergeOpencodeContent('{"provider":{"ollama":{"options":{"baseURL":"http://other:1/v1"},"extra":true}}}', { profile: opencodeProfileConfig(binding()) }))
    expect(merged.provider.ollama).toEqual((opencodeProfileConfig(binding()).provider as { ollama: unknown }).ollama)
  })

  // Review Focus 1: a person's malformed OPENCODE_CONFIG_CONTENT, ask mode and a profile
  it('gives valid JSON holding both the permission and the profile over config it cannot read, and never throws', () => {
    const profile = opencodeProfileConfig(binding())
    for (const own of ['{not json', '[1]', '', 'null', '5', '"s"', '{"provider":5,"disabled_providers":"opencode"}']) {
      const out = mergeOpencodeContent(own, { permission: ASK, profile })
      const v = JSON.parse(out)
      expect(v.permission, own).toEqual(ASK)
      expect(v.model, own).toBe('ollama/gpt-oss:20b')
      expect(v.provider.ollama, own).toEqual((profile.provider as { ollama: unknown }).ollama)
      expect(v.disabled_providers, own).toEqual(['opencode'])
    }
  })

  // Fix round 1 (design 3.3, the profile wins): the person picked an Ollama profile for this session, so their own lists
  // never keep Ollama off
  it("turns Ollama on in the person's own provider lists, with a profile only", () => {
    const profile = opencodeProfileConfig(binding())
    expect(JSON.parse(mergeOpencodeContent('{"disabled_providers":["ollama","x"]}', { profile })).disabled_providers).toEqual(['x', 'opencode'])
    expect(JSON.parse(mergeOpencodeContent('{"enabled_providers":["anthropic"]}', { profile })).enabled_providers).toEqual(['anthropic', 'ollama'])
    expect(JSON.parse(mergeOpencodeContent('{"enabled_providers":["ollama","anthropic"]}', { profile })).enabled_providers).toEqual(['ollama', 'anthropic'])
    // None of their own: none set
    expect(JSON.parse(mergeOpencodeContent('{"disabled_providers":["x"]}', { profile }))).not.toHaveProperty('enabled_providers')
    expect(JSON.parse(mergeOpencodeContent(undefined, { profile }))).not.toHaveProperty('enabled_providers')
    // Without a profile neither list is touched
    const own = '{"disabled_providers":["ollama","x"],"enabled_providers":["anthropic"]}'
    expect(mergeOpencodeContent(own, { permission: ASK })).toBe(JSON.stringify({ disabled_providers: ['ollama', 'x'], enabled_providers: ['anthropic'], permission: ASK }))
    expect(mergeOpencodeContent(own, {})).toBe(own)
  })

  it('with neither part is the readable own object as it is, and {} for one it cannot read', () => {
    expect(mergeOpencodeContent('{"a":1}', {})).toBe('{"a":1}')
    expect(mergeOpencodeContent('{not json', {})).toBe('{}')
    expect(mergeOpencodeContent(undefined, {})).toBe('{}')
  })
})
