import { describe, it, expect } from 'vitest'
import {
  chosenAccountReviewer,
  DIFFERENT_MODEL_REFUSAL,
  independenceOf,
  modelIdentityOf,
  modelIndependenceOf,
  modelRefusal,
  pickReviewer,
  sameTaskReviewer,
  type ModelIdentity
} from './reviewer'
import type { ModelBinding } from '../modelProfiles/types'
import type { AgentInstance } from '../agents/resolve'
import type { Account } from '../types'

const acc = (id: string, provider: 'claude' | 'codex', createdAt: string): Account => ({
  id, label: id, configDir: `D:/cfg/${id}`, color: '#fff', createdAt, provider
})

describe('pickReviewer', () => {
  it('구현자와 다른 provider 의 계정을 고른다', () => {
    const accounts = [acc('a1', 'claude', '2026-01-01T00:00:00.000Z'), acc('b1', 'codex', '2026-01-02T00:00:00.000Z')]
    expect(pickReviewer({ implProvider: 'claude', accounts, loggedInIds: new Set(['a1', 'b1']) }))
      .toEqual({ provider: 'codex', accountId: 'b1' })
  })

  // Phase 5 A1 final review I5: an external agent's work has no provider of ours to avoid
  it('picks any provider when there is none to avoid', () => {
    const accounts = [acc('a1', 'claude', '2026-01-01T00:00:00.000Z')]
    expect(pickReviewer({ implProvider: null, accounts, loggedInIds: new Set(['a1']) })).toEqual({ provider: 'claude', accountId: 'a1' })
  })

  it('구현자와 같은 provider 만 있으면 null 이다', () => {
    const accounts = [acc('a1', 'claude', '2026-01-01T00:00:00.000Z')]
    expect(pickReviewer({ implProvider: 'claude', accounts, loggedInIds: new Set(['a1']) })).toBeNull()
  })

  it('로그인되지 않은 계정은 쓰지 않는다', () => {
    const accounts = [acc('a1', 'claude', '2026-01-01T00:00:00.000Z'), acc('b1', 'codex', '2026-01-02T00:00:00.000Z')]
    expect(pickReviewer({ implProvider: 'claude', accounts, loggedInIds: new Set(['a1']) })).toBeNull()
  })

  // defaultAccountIdOf 의 규칙을 그대로 물려받는다 — UI 가 default 배지를 붙이는 계정과 갈라지면 안 된다
  it('같은 provider 에 계정이 여럿이면 가장 먼저 등록된 로그인 계정이다', () => {
    const accounts = [
      acc('b2', 'codex', '2026-01-03T00:00:00.000Z'),
      acc('b1', 'codex', '2026-01-02T00:00:00.000Z')
    ]
    expect(pickReviewer({ implProvider: 'claude', accounts, loggedInIds: new Set(['b1', 'b2']) }))
      .toEqual({ provider: 'codex', accountId: 'b1' })
  })

  it('계정이 하나도 없으면 null 이다', () => {
    expect(pickReviewer({ implProvider: 'claude', accounts: [], loggedInIds: new Set() })).toBeNull()
  })
})

// Universal agents Task 13: a Task's chosen reviewer (Task.reviewer) wins over the automatic choice, and never falls back
describe('chosenAccountReviewer', () => {
  const accounts = [acc('c1', 'claude', '2026-01-01T00:00:00.000Z'), acc('x1', 'codex', '2026-01-02T00:00:00.000Z'), acc('x2', 'codex', '2026-01-03T00:00:00.000Z')]

  it('takes the chosen accounts in their order, the first one signed in, whatever provider the implementer had', () => {
    expect(chosenAccountReviewer({ accountIds: ['x2', 'x1'], accounts, loggedInIds: new Set(['x1', 'x2']) })).toEqual({ provider: 'codex', accountId: 'x2' })
    expect(chosenAccountReviewer({ accountIds: ['x2', 'x1'], accounts, loggedInIds: new Set(['x1']) })).toEqual({ provider: 'codex', accountId: 'x1' })
    // The same provider as a Claude implementer is no bar: it was chosen
    expect(chosenAccountReviewer({ accountIds: ['c1'], accounts, loggedInIds: new Set(['c1']) })).toEqual({ provider: 'claude', accountId: 'c1' })
  })

  it('never falls back to an account it was not given, and names the chosen ones in its reason', () => {
    expect(chosenAccountReviewer({ accountIds: ['x1'], accounts, loggedInIds: new Set(['c1', 'x2']) })).toEqual({ error: 'the chosen reviewer x1 is not signed in' })
    expect(chosenAccountReviewer({ accountIds: ['gone1', 'gone2'], accounts, loggedInIds: new Set(['c1']) })).toEqual({
      error: 'the chosen reviewer gone1, gone2 is not an account Astera holds any more'
    })
  })
})

describe('independenceOf', () => {
  const account = (provider: 'claude' | 'codex', ...accountIds: string[]): AgentInstance => ({ kind: 'account', provider, accountIds })
  const ext = (id: string, o: { command?: string; args?: string[]; preset?: 'opencode' | 'gemini' } = {}): AgentInstance => ({
    kind: 'external',
    id,
    name: id,
    command: o.command ?? '/opt/agent',
    args: o.args ?? [],
    trusted: false,
    env: [],
    ...(o.preset ? { preset: o.preset } : {})
  })

  it('a Codex account reviewing an external agent’s work is another agent and another provider', () => {
    expect(independenceOf(ext('ext_0000000a'), account('codex', 'x1'))).toEqual({ sameAgent: false, sameProvider: false, label: 'cross-agent', model: 'model-unknown' })
  })

  it('the same external registration is the same agent, in a separate session', () => {
    expect(independenceOf(ext('ext_0000000a'), ext('ext_0000000a'))).toEqual({ sameAgent: true, sameProvider: true, label: 'same-agent-separate-session', model: 'model-unknown' })
  })

  it('accounts that share an id, or the same provider account set, are the same agent', () => {
    expect(independenceOf(account('claude', 'c1'), account('claude', 'c2', 'c1'))).toEqual({ sameAgent: true, sameProvider: true, label: 'same-agent-separate-session', model: 'model-unknown' })
    expect(independenceOf(account('codex'), account('codex'))).toMatchObject({ sameAgent: true })
  })

  it('another account of the same provider is another agent of the same provider; the label never claims more', () => {
    expect(independenceOf(account('claude', 'c1'), account('claude', 'c2'))).toEqual({ sameAgent: false, sameProvider: true, label: 'cross-agent', model: 'model-unknown' })
    expect(independenceOf(account('claude', 'c1'), account('codex', 'x1'))).toEqual({ sameAgent: false, sameProvider: false, label: 'cross-agent', model: 'different-model' })
  })

  it('two registrations of one catalog agent are the same provider; two custom ones are not', () => {
    expect(independenceOf(ext('ext_0000000a', { preset: 'opencode', command: 'opencode', args: ['acp'] }), ext('ext_0000000b', { preset: 'opencode', command: 'opencode', args: ['acp'] }))).toEqual({
      sameAgent: false,
      sameProvider: true,
      label: 'cross-agent',
      model: 'model-unknown'
    })
    expect(independenceOf(ext('ext_0000000a'), ext('ext_0000000b'))).toEqual({ sameAgent: false, sameProvider: false, label: 'cross-agent', model: 'model-unknown' })
  })
})

// Model profiles design 3.11: whether the reviewer ran a different model than the work, by (model provider, model). An
// account's provider is its CLI's (Claude Code: anthropic, Codex: openai) with its model unknown, since an account
// Dispatch records none; an external agent's is its Dispatch's binding, and none without one.
describe('model independence', () => {
  const binding = (modelProviderId: string, modelId: string): ModelBinding => ({
    profileId: 'mp_aaaaaaaaaaaa', revision: 1, name: 'P', modelProviderId, modelId, baseUrl: 'http://127.0.0.1:11434', runtimeId: 'local',
    billingKind: 'local', authKind: 'local-no-auth'
  })
  const account = (provider: 'claude' | 'codex'): AgentInstance => ({ kind: 'account', provider, accountIds: [] })
  const opencode: AgentInstance = { kind: 'external', id: 'ext_0000000a', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode', trusted: false, env: [] }
  const id = (modelProviderId: string, modelId: string | null): ModelIdentity => ({ modelProviderId, modelId })

  it('reads an account as its provider with no model, an external agent as its binding, and one with no binding as unknown', () => {
    expect(modelIdentityOf(account('claude'), undefined)).toEqual(id('anthropic', null))
    expect(modelIdentityOf(account('codex'), undefined)).toEqual(id('openai', null))
    // An account Dispatch records no model, so a binding beside one says nothing of it
    expect(modelIdentityOf(account('claude'), binding('ollama', 'gpt-oss:20b'))).toEqual(id('anthropic', null))
    expect(modelIdentityOf(opencode, binding('ollama', 'gpt-oss:20b'))).toEqual(id('ollama', 'gpt-oss:20b'))
    expect(modelIdentityOf(opencode, undefined)).toBeNull()
  })

  it('decides the pairs of the design table', () => {
    const table: Array<[ModelIdentity | null, ModelIdentity | null, string]> = [
      [id('anthropic', null), id('ollama', 'gpt-oss:20b'), 'different-model'],
      [id('openai', null), id('ollama', 'gpt-oss:20b'), 'different-model'],
      [id('ollama', 'gpt-oss:20b'), id('ollama', 'gpt-oss:20b'), 'same-model'],
      [id('ollama', 'gpt-oss:20b'), id('ollama', 'qwen3:4b'), 'different-model'],
      [id('anthropic', null), id('anthropic', null), 'model-unknown'],
      [null, id('ollama', 'gpt-oss:20b'), 'model-unknown'],
      [id('anthropic', null), null, 'model-unknown'],
      [null, null, 'model-unknown']
    ]
    for (const [a, b, want] of table) {
      expect(modelIndependenceOf(a, b), `${JSON.stringify(a)} vs ${JSON.stringify(b)}`).toBe(want)
      // Either way round
      expect(modelIndependenceOf(b, a), `${JSON.stringify(b)} vs ${JSON.stringify(a)}`).toBe(want)
    }
    // The same provider with one model not told is not known either
    expect(modelIndependenceOf(id('ollama', null), id('ollama', 'qwen3:4b'))).toBe('model-unknown')
  })

  it('independenceOf says the model from the two bindings, and an account with an OpenCode reviewer on Ollama is a different model', () => {
    expect(independenceOf(account('claude'), opencode, { reviewer: binding('ollama', 'qwen3:4b') }).model).toBe('different-model')
    expect(independenceOf(opencode, opencode, { implementer: binding('ollama', 'gpt-oss:20b'), reviewer: binding('ollama', 'gpt-oss:20b') }).model).toBe('same-model')
    expect(independenceOf(opencode, account('codex'), { implementer: binding('ollama', 'gpt-oss:20b') }).model).toBe('different-model')
    // Without the reviewer's binding an external reviewer's model is unknown
    expect(independenceOf(account('claude'), opencode).model).toBe('model-unknown')
  })

  it('refuses a same or unknown model only when a different one is required, with the reason the brief gives', () => {
    expect(DIFFERENT_MODEL_REFUSAL).toBe('the reviewer runs the same model as the work, or its model is unknown')
    expect(modelRefusal(true, 'same-model')).toContain(DIFFERENT_MODEL_REFUSAL)
    expect(modelRefusal(true, 'model-unknown')).toContain(DIFFERENT_MODEL_REFUSAL)
    expect(modelRefusal(true, 'different-model')).toBeNull()
    expect(modelRefusal(false, 'same-model')).toBeNull()
    expect(modelRefusal(false, 'model-unknown')).toBeNull()
  })
})

describe('sameTaskReviewer', () => {
  it('is the same agent on the same model profile (or none); another profile is another reviewer (model profiles design 3.7)', () => {
    expect(sameTaskReviewer({ agentId: 'ext_0000000a' }, { agentId: 'ext_0000000a' })).toBe(true)
    expect(sameTaskReviewer({ agentId: 'ext_0000000a', modelProfileId: 'mp_aaaaaaaaaaaa' }, { agentId: 'ext_0000000a', modelProfileId: 'mp_aaaaaaaaaaaa' })).toBe(true)
    expect(sameTaskReviewer({ agentId: 'ext_0000000a', modelProfileId: 'mp_aaaaaaaaaaaa' }, { agentId: 'ext_0000000a', modelProfileId: 'mp_bbbbbbbbbbbb' })).toBe(false)
    expect(sameTaskReviewer({ agentId: 'ext_0000000a', modelProfileId: 'mp_aaaaaaaaaaaa' }, { agentId: 'ext_0000000a' })).toBe(false)
    expect(sameTaskReviewer({ accountIds: ['a'] }, { accountIds: ['a'] })).toBe(true)
    expect(sameTaskReviewer(undefined, undefined)).toBe(true)
  })
})
