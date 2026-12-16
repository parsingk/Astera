// Usage split by model (model profiles design 3.9): one row per agent, model provider, model, model profile and runtime,
// in the units the agent reported. Nothing is priced and nothing is filled in: a usage with no tokens counts an attempt
// and no zeros, and a run with no binding is the `unknown` row, never another model's.
import { describe, it, expect } from 'vitest'
import { addModelUsage, addModelUsageTotal, answerUsageKeyOf, modelUsageKeyOf, modelUsageRowsOf, modelUsageTokens, observedModelOf, observedModelOfOptions, tokensTotalOf, type ModelUsageTotal } from './usage'
import type { ModelBinding } from './types'

const BINDING: ModelBinding = {
  profileId: 'mp_0123456789ab',
  revision: 2,
  name: 'GPT OSS',
  modelProviderId: 'ollama',
  modelId: 'gpt-oss:20b',
  baseUrl: 'http://127.0.0.1:11434',
  runtimeId: 'local',
  billingKind: 'local',
  authKind: 'local-no-auth'
}
const UNKNOWN = { modelProviderId: 'unknown', modelId: null, modelProfileId: null, runtimeId: 'local', billingKind: 'unknown' } as const

describe('modelUsageKeyOf', () => {
  it('a missing binding keys as the unknown provider, no model, unknown billing', () => {
    expect(modelUsageKeyOf('ext_a')).toEqual({ agentId: 'ext_a', ...UNKNOWN })
    expect(modelUsageKeyOf('ext_a', undefined, null)).toEqual({ agentId: 'ext_a', ...UNKNOWN })
  })
  it('a binding keys by its provider, model, profile, runtime and billing', () => {
    expect(modelUsageKeyOf('ext_a', BINDING)).toEqual({ agentId: 'ext_a', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', modelProfileId: 'mp_0123456789ab', runtimeId: 'local', billingKind: 'local' })
  })
  it('the binding wins over a model OpenCode reported; without one, that model, on no profile and unknown billing', () => {
    expect(modelUsageKeyOf('ext_a', BINDING, { modelProviderId: 'other', modelId: 'm' }).modelId).toBe('gpt-oss:20b')
    expect(modelUsageKeyOf('ext_a', null, { modelProviderId: 'ollama', modelId: 'qwen3:4b' })).toEqual({
      agentId: 'ext_a',
      modelProviderId: 'ollama',
      modelId: 'qwen3:4b',
      modelProfileId: null,
      runtimeId: 'local',
      billingKind: 'unknown'
    })
  })
})

// Ruling 20 (design 3.9): an answer counts under the model that gave it. The binding's profile only while that model is
// the binding's, or when the answer names none; any other model on no profile, billing unknown. A chat and a terminal
// both key so.
describe('answerUsageKeyOf', () => {
  const GPT = { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' }
  const QWEN = { modelProviderId: 'ollama', modelId: 'qwen3:4b' }
  it("is the binding's key when the answer's model is the binding's, or the answer names none", () => {
    expect(answerUsageKeyOf('ext_a', BINDING, GPT)).toEqual(modelUsageKeyOf('ext_a', BINDING))
    expect(answerUsageKeyOf('ext_a', BINDING, null)).toEqual(modelUsageKeyOf('ext_a', BINDING))
  })
  it('is the answering model on no profile, billing unknown, when it is another model or another provider', () => {
    expect(answerUsageKeyOf('ext_a', BINDING, QWEN)).toEqual({ agentId: 'ext_a', modelProviderId: 'ollama', modelId: 'qwen3:4b', modelProfileId: null, runtimeId: 'local', billingKind: 'unknown' })
    expect(answerUsageKeyOf('ext_a', BINDING, { modelProviderId: 'lmstudio', modelId: 'gpt-oss:20b' })).toMatchObject({ modelProviderId: 'lmstudio', modelProfileId: null, billingKind: 'unknown' })
  })
  it('with no binding, the answering model, else the unknown key', () => {
    expect(answerUsageKeyOf('ext_a', undefined, QWEN)).toEqual(modelUsageKeyOf('ext_a', undefined, QWEN))
    expect(answerUsageKeyOf('ext_a', undefined, null)).toEqual({ agentId: 'ext_a', ...UNKNOWN })
  })

  // Final review I1: a terminal that accepted a model change on reopen keeps the bindings it held before. An answer on one
  // of their models is that binding's, under its profile and billing; one model is one row, the latest binding naming it
  describe('with the bindings held before the current one', () => {
    const EARLIER: ModelBinding = { ...BINDING, revision: 1, modelId: 'qwen3:4b' }
    it("an answer on a held binding's model is that binding's", () => {
      expect(answerUsageKeyOf('ext_a', BINDING, QWEN, [EARLIER])).toEqual(modelUsageKeyOf('ext_a', EARLIER))
      expect(answerUsageKeyOf('ext_a', BINDING, GPT, [EARLIER])).toEqual(modelUsageKeyOf('ext_a', BINDING))
    })
    it('the latest binding naming the model wins, the current one first', () => {
      const older: ModelBinding = { ...EARLIER, profileId: 'mp_aaaaaaaaaaaa', billingKind: 'unknown' }
      expect(answerUsageKeyOf('ext_a', BINDING, QWEN, [older, EARLIER])).toEqual(modelUsageKeyOf('ext_a', EARLIER))
      const gptBefore: ModelBinding = { ...BINDING, profileId: 'mp_aaaaaaaaaaaa', revision: 1 }
      expect(answerUsageKeyOf('ext_a', BINDING, GPT, [gptBefore])).toEqual(modelUsageKeyOf('ext_a', BINDING))
    })
    it('with no current binding (gone and accepted), a held model is still its binding’s', () => {
      expect(answerUsageKeyOf('ext_a', undefined, QWEN, [EARLIER])).toEqual(modelUsageKeyOf('ext_a', EARLIER))
    })
    it("an answer naming no held binding's model keeps today's rule", () => {
      const other = { modelProviderId: 'opencode', modelId: 'big-pickle' }
      expect(answerUsageKeyOf('ext_a', BINDING, other, [EARLIER])).toEqual(modelUsageKeyOf('ext_a', undefined, other))
      // The same model id from another provider is another model
      expect(answerUsageKeyOf('ext_a', BINDING, { modelProviderId: 'lmstudio', modelId: 'qwen3:4b' }, [EARLIER])).toMatchObject({ modelProfileId: null, billingKind: 'unknown' })
      expect(answerUsageKeyOf('ext_a', BINDING, null, [EARLIER])).toEqual(modelUsageKeyOf('ext_a', BINDING))
      expect(answerUsageKeyOf('ext_a', undefined, null, [EARLIER])).toEqual({ agentId: 'ext_a', ...UNKNOWN })
    })
  })
})

describe('observedModelOf', () => {
  it("splits OpenCode's model value at the first /", () => {
    expect(observedModelOf('ollama/gpt-oss:20b')).toEqual({ modelProviderId: 'ollama', modelId: 'gpt-oss:20b' })
    expect(observedModelOf('openrouter/meta/llama-3')).toEqual({ modelProviderId: 'openrouter', modelId: 'meta/llama-3' })
  })
  it('is null for a value that names no provider and model', () => {
    for (const v of ['gpt-oss', '/gpt-oss', 'ollama/', '', 42, null, undefined]) expect(observedModelOf(v), String(v)).toBeNull()
  })
  it("reads a chat's model from its options: the model category's current value", () => {
    const mode = { id: 'mode', category: 'mode', currentValue: 'build/plan' }
    expect(observedModelOfOptions([mode, { id: 'model', category: 'model', currentValue: 'ollama/gpt-oss:20b' }])).toEqual({ modelProviderId: 'ollama', modelId: 'gpt-oss:20b' })
    expect(observedModelOfOptions([mode])).toBeNull()
    expect(observedModelOfOptions([{ id: 'model', category: 'model', currentValue: true }])).toBeNull()
    expect(observedModelOfOptions(undefined)).toBeNull()
  })
})

describe('addModelUsage', () => {
  const key = modelUsageKeyOf('ext_a', BINDING)
  it('sums tokens per field and costs per currency', () => {
    let t = addModelUsage([], key, { tokens: { input: 10, output: 2 }, cost: { amount: 0.25, currency: 'USD' } })
    t = addModelUsage(t, key, { tokens: { input: 5, total: 7, thought: 1 }, cost: { amount: 0.5, currency: 'USD' } })
    t = addModelUsage(t, key, { cost: { amount: 1, currency: 'EUR' } })
    expect(t).toEqual([{ ...key, attempts: 3, tokens: { input: 15, output: 2, total: 7, thought: 1 }, costs: [{ currency: 'USD', amount: 0.75 }, { currency: 'EUR', amount: 1 }] }])
  })
  it('never invents zeros: a usage with no tokens adds an attempt only', () => {
    expect(addModelUsage([], key, {})).toEqual([{ ...key, attempts: 1 }])
    expect(addModelUsage([], key, undefined)).toEqual([{ ...key, attempts: 1 }])
    expect(addModelUsage([], key, { tokens: {}, context: { used: 10, size: 100 } })).toEqual([{ ...key, attempts: 1 }])
  })
  // Task 12 real run, check 4: OpenCode keeps a cost of 0 for a model it has no price for, which says nothing about what the
  // answer cost. The terminal's store reader left it out and a run's external usage kept it; here every path drops it
  it('leaves out a cost of 0, from a report and from a carried row, and keeps the attempt and its tokens', () => {
    const zero = addModelUsage([], key, { tokens: { input: 2046, output: 25, total: 2075 }, cost: { amount: 0, currency: 'USD' } })
    expect(zero).toEqual([{ ...key, attempts: 1, tokens: { input: 2046, output: 25, total: 2075 } }])
    const priced = addModelUsage(addModelUsage([], key, { cost: { amount: 0.25, currency: 'USD' } }), key, { cost: { amount: 0, currency: 'USD' } })
    expect(priced[0].costs).toEqual([{ currency: 'USD', amount: 0.25 }])
    const carried: ModelUsageTotal = { ...key, attempts: 1, costs: [{ currency: 'USD', amount: 0 }, { currency: 'EUR', amount: 1 }] }
    expect(addModelUsageTotal([], carried)).toEqual([{ ...key, attempts: 1, costs: [{ currency: 'EUR', amount: 1 }] }])
    expect(addModelUsageTotal([], { ...key, attempts: 1, costs: [{ currency: 'USD', amount: 0 }] })).toEqual([{ ...key, attempts: 1 }])
  })
  it('keeps another key on a row of its own and leaves what it was given as it was', () => {
    const one = addModelUsage([], key, { tokens: { input: 1 } })
    const frozen = structuredClone(one)
    const two = addModelUsage(one, modelUsageKeyOf('ext_a'), { tokens: { input: 2 } })
    expect(two).toEqual([
      { ...key, attempts: 1, tokens: { input: 1 } },
      { agentId: 'ext_a', ...UNKNOWN, attempts: 1, tokens: { input: 2 } }
    ])
    const three = addModelUsage(two, key, { tokens: { input: 4 } })
    expect(three[0].tokens).toEqual({ input: 5 })
    expect(one).toEqual(frozen)
    expect(two[0].tokens).toEqual({ input: 1 })
  })
})

describe('addModelUsageTotal', () => {
  it('adds a whole row to the row of its key: its attempts, tokens and costs', () => {
    const key = modelUsageKeyOf('ext_a', BINDING)
    const row: ModelUsageTotal = { ...key, attempts: 2, tokens: { input: 4 }, costs: [{ currency: 'USD', amount: 0.25 }] }
    const t = addModelUsageTotal(addModelUsage([], key, { tokens: { input: 1, output: 1 }, cost: { amount: 0.5, currency: 'USD' } }), row)
    expect(t).toEqual([{ ...key, attempts: 3, tokens: { input: 5, output: 1 }, costs: [{ currency: 'USD', amount: 0.75 }] }])
  })
})

describe('modelUsageRowsOf', () => {
  it('reads a row stored before model profiles, with only the old fields, as the unknown key', () => {
    expect(modelUsageRowsOf([{ agentId: 'ext_a', attempts: 2, tokens: { input: 4 }, costs: [{ currency: 'USD', amount: 0.25 }] }])).toEqual([
      { agentId: 'ext_a', ...UNKNOWN, attempts: 2, tokens: { input: 4 }, costs: [{ currency: 'USD', amount: 0.25 }] }
    ])
  })
  it('keeps the key a row was stored with, and its runtime', () => {
    const row = { agentId: 'ext_a', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', modelProfileId: 'mp_0123456789ab', runtimeId: 'loc_0123456789abcdef', billingKind: 'local', attempts: 1 }
    expect(modelUsageRowsOf([row])).toEqual([row])
    expect(modelUsageRowsOf([{ agentId: 'ext_a', attempts: 1, runtimeId: 'loc_0123456789abcdef' }])).toEqual([{ agentId: 'ext_a', ...UNKNOWN, runtimeId: 'loc_0123456789abcdef', attempts: 1 }])
  })
  it('drops what is not a row and the counts that are not counts', () => {
    expect(modelUsageRowsOf(undefined)).toEqual([])
    expect(modelUsageRowsOf('x')).toEqual([])
    expect(modelUsageRowsOf([null, 1, { attempts: 1 }, { agentId: 'ext_a' }, { agentId: 'ext_b', attempts: 1, tokens: { input: -1, output: 'x', total: 3 }, costs: [{ currency: 'USD' }, { currency: 'USD', amount: 1 }], billingKind: 'free' }])).toEqual([
      { agentId: 'ext_b', ...UNKNOWN, attempts: 1, tokens: { total: 3 }, costs: [{ currency: 'USD', amount: 1 }] }
    ])
  })
})

describe('tokensTotalOf', () => {
  // Task 12 real run, check 5: OpenCode's own totals (ACP totalTokens, 1.19.6's stored total) count every kind, cached reads
  // included; a 2.x store row keeps no total, so Astera's is the sum of the counts it has, by the same rule
  it('is the total reported, else the sum of input, output, thought and the cache reads and writes there are', () => {
    expect(tokensTotalOf({ total: 2052, input: 1, output: 2, cachedRead: 2049 })).toBe(2052)
    expect(tokensTotalOf({ input: 2046, output: 11, thought: 0, cachedRead: 4, cachedWrite: 0 })).toBe(2061)
    expect(tokensTotalOf({ cachedRead: 9 })).toBe(9)
    expect(tokensTotalOf({})).toBeUndefined()
    expect(tokensTotalOf(undefined)).toBeUndefined()
  })
})

describe('modelUsageTokens', () => {
  const key = modelUsageKeyOf('ext_a')
  it('sums each row’s total, or the sum of its counts when it has no total', () => {
    expect(modelUsageTokens([{ ...key, attempts: 1, tokens: { total: 12, input: 10, output: 2 } }, { ...key, modelProviderId: 'x', attempts: 1, tokens: { input: 5, output: 3 } }])).toBe(20)
    expect(modelUsageTokens([{ ...key, attempts: 1, tokens: { input: 5 } }])).toBe(5)
    // Cached reads and writes and reasoning count, as they do in OpenCode's own totals
    expect(modelUsageTokens([{ ...key, attempts: 1, tokens: { input: 2046, output: 11, thought: 1, cachedRead: 4, cachedWrite: 2 } }])).toBe(2064)
    expect(modelUsageTokens([{ ...key, attempts: 1, tokens: { cachedRead: 9 } }])).toBe(9)
  })
  it('takes the sum of the counts over a total smaller than it: a total only some of the answers reported', () => {
    expect(modelUsageTokens([{ ...key, attempts: 2, tokens: { input: 15, output: 3, total: 12, thought: 3 } }])).toBe(21)
    // A total over them stands
    expect(modelUsageTokens([{ ...key, attempts: 1, tokens: { input: 10, output: 2, total: 15 } }])).toBe(15)
  })
  it('is undefined when no row knows a count, never 0', () => {
    expect(modelUsageTokens(undefined)).toBeUndefined()
    expect(modelUsageTokens([])).toBeUndefined()
    expect(modelUsageTokens([{ ...key, attempts: 2 }])).toBeUndefined()
    expect(modelUsageTokens([{ ...key, attempts: 1, tokens: {} }])).toBeUndefined()
  })
})
