// register() of useAgentRegistrations: the confirm comes first, a cancel saves nothing, and an allowed one saves with the
// confirm of the new id and no secret (the same rule as the add of Settings › 검토자). This suite has no DOM, so the hook is
// called as a function with a stand-in for React's hooks, as ReviewerSettings.trust.test.ts does.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MAX_EXTERNAL_REVIEWERS, type ExternalReviewer, type ReviewerSettings as Settings } from '../../../core/settings/externalReviewers'
import type { AgentSecretWrite, AgentStates } from '../../../core/agents/trustView'
import type { ConfirmRequest } from '../lib/confirm'

const hooks = vi.hoisted(() => {
  let slots: unknown[] = []
  let at = 0
  let effects: Array<{ run: () => unknown; deps?: unknown[] }> = []
  let mounted: Array<{ deps?: unknown[]; cleanup: unknown }> = []
  return {
    reset(): void {
      slots = []
      at = 0
      effects = []
      mounted = []
    },
    render<R>(component: () => R): R {
      at = 0
      effects = []
      const out = component()
      effects.forEach((e, k) => {
        const last = mounted[k]
        if (last !== undefined && e.deps !== undefined && last.deps !== undefined && e.deps.every((d, j) => Object.is(d, last.deps![j]))) return
        if (typeof last?.cleanup === 'function') (last.cleanup as () => void)()
        mounted[k] = { deps: e.deps, cleanup: e.run() }
      })
      return out
    },
    useState<T>(init: T | (() => T)): [T, (v: T | ((old: T) => T)) => void] {
      const k = at++
      if (!(k in slots)) slots[k] = typeof init === 'function' ? (init as () => T)() : init
      return [slots[k] as T, (v) => void (slots[k] = typeof v === 'function' ? (v as (old: T) => T)(slots[k] as T) : v)]
    },
    useRef<T>(init: T): { current: T } {
      const k = at++
      if (!(k in slots)) slots[k] = { current: init }
      return slots[k] as { current: T }
    },
    useEffect(run: () => unknown, deps?: unknown[]): void {
      effects.push({ run, deps })
    }
  }
})
const mocks = vi.hoisted(() => ({
  confirmModal: vi.fn<(r: ConfirmRequest) => Promise<boolean>>(),
  toastError: vi.fn<(m: string) => void>(),
  toastInfo: vi.fn<(m: string) => void>()
}))

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: hooks.useState, useEffect: hooks.useEffect, useRef: hooks.useRef }
})
const t = (key: string, p?: Record<string, unknown>): string => (p ? `${key} ${JSON.stringify(p)}` : key)
vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t }) }))
vi.mock('../lib/confirm', () => ({ confirmModal: mocks.confirmModal }))
vi.mock('../lib/toast', () => ({ toast: { error: mocks.toastError, info: mocks.toastInfo } }))

const { useAgentRegistrations } = await import('./useAgentRegistrations')
const { trustPromptOf } = await import('../lib/agentTrustText')

const A: ExternalReviewer = { id: 'ext_0000000a', name: 'Trusted', command: 'trusted', args: ['--acp'] }
const NEW: Omit<ExternalReviewer, 'id'> = { name: 'New one', command: 'newagent', args: ['--acp'] }

let stored: Settings
const states: AgentStates = { trusted: [A.id], stored: {} }
const api = {
  getReviewerSettings: vi.fn(async () => stored),
  setReviewerSettings: vi.fn(async (v: Settings) => v),
  testExternalReviewer: vi.fn(async (_r: { id: string }) => ({ ok: true as const, agent: { name: 'n' } })),
  agentStates: vi.fn(async () => states),
  saveAgentRegistrations: vi.fn(async (v: Settings, _o: { confirm: string[]; secrets: AgentSecretWrite[] }) => ({ settings: v, states })),
  confirmAgent: vi.fn()
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
const draw = (): ReturnType<typeof useAgentRegistrations> => hooks.render(() => useAgentRegistrations())
async function ready(s: Settings): Promise<ReturnType<typeof useAgentRegistrations>> {
  stored = s
  draw()
  await settle()
  return draw()
}

beforeEach(() => {
  hooks.reset()
  mocks.confirmModal.mockReset()
  mocks.toastError.mockReset()
  for (const f of Object.values(api)) f.mockClear()
  ;(globalThis as { window?: unknown }).window = { api: { settings: api, agentAccounts: { state: async () => ({}) } } }
})

describe('useAgentRegistrations register', () => {
  it('a cancelled confirm saves nothing', async () => {
    const h = await ready({ reviewers: [A], reviewBy: null })
    mocks.confirmModal.mockResolvedValueOnce(false)
    expect(await h.register(NEW)).toBe('cancelled')
    expect(mocks.confirmModal).toHaveBeenCalledTimes(1)
    expect(api.saveAgentRegistrations).not.toHaveBeenCalled()
    expect(api.setReviewerSettings).not.toHaveBeenCalled()
  })

  it('an allowed one saves with the confirm of the new id and no secret', async () => {
    const h = await ready({ reviewers: [A], reviewBy: null })
    mocks.confirmModal.mockResolvedValueOnce(true)
    expect(await h.register(NEW)).toBe('saved')
    expect(api.saveAgentRegistrations).toHaveBeenCalledTimes(1)
    const [next, o] = api.saveAgentRegistrations.mock.calls[0]
    const added = next.reviewers[1]
    expect(added).toMatchObject(NEW)
    expect(o).toEqual({ confirm: [added.id], secrets: [] })
    expect(mocks.confirmModal).toHaveBeenCalledWith(trustPromptOf(added, t as never))
    expect(draw().settings?.reviewers).toHaveLength(2)
  })

  it('says what to do when the Host running is from before the agent', async () => {
    mocks.confirmModal.mockResolvedValue(true)
    api.saveAgentRegistrations.mockRejectedValueOnce(new Error("Error invoking remote method 'settings.saveAgentRegistrations': Error: AGENT_HOST_OLD: New one"))
    const h = await ready({ reviewers: [A], reviewBy: null })
    expect(await h.register(NEW)).toBe('cancelled')
    expect(mocks.toastError.mock.calls).toEqual([['account.agent.hostOld {"agent":"New one"}']])
  })

  it('the registration limit and a bad field are refused before any confirm', async () => {
    const full = Array.from({ length: MAX_EXTERNAL_REVIEWERS }, (_, i) => ({ ...A, id: `ext_${String(i).padStart(8, '0')}`, name: `N${i}`, command: `c${i}` }))
    let h = await ready({ reviewers: full, reviewBy: null })
    expect(await h.register(NEW)).toBe('limit')
    hooks.reset()
    h = await ready({ reviewers: [A], reviewBy: null })
    expect(await h.register({ ...NEW, command: '' })).toBe('invalid')
    expect(mocks.confirmModal).not.toHaveBeenCalled()
    expect(api.saveAgentRegistrations).not.toHaveBeenCalled()
  })
})

// The agents tab reads the Host's list again after a Test and a confirm: each settles only once main answered
describe('useAgentRegistrations test and confirmRow settle once done', () => {
  it('test settles after the Test answered, not before', async () => {
    let answer: (p: { ok: true; agent: { name: string } }) => void = () => {}
    api.testExternalReviewer.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    const h = await ready({ reviewers: [A], reviewBy: null })
    let done = false
    void h.test(A.id, A.name).then(() => (done = true))
    await settle()
    expect(api.testExternalReviewer).toHaveBeenCalledWith({ id: A.id })
    expect(done).toBe(false)
    answer({ ok: true, agent: { name: 'n' } })
    await settle()
    expect(done).toBe(true)
  })

  it('confirmRow settles after main signed, not before', async () => {
    let answer: (a: { ok: true; states: AgentStates }) => void = () => {}
    api.confirmAgent.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    const B: ExternalReviewer = { id: 'ext_0000000b', name: 'Mine', command: 'mine', args: ['--acp'] }
    const h = await ready({ reviewers: [A, B], reviewBy: null })
    mocks.confirmModal.mockResolvedValueOnce(true)
    let done = false
    void h.confirmRow(B).then(() => (done = true))
    await settle()
    expect(api.confirmAgent).toHaveBeenCalled()
    expect(done).toBe(false)
    answer({ ok: true, states: { ...states, trusted: [A.id, B.id] } })
    await settle()
    expect(done).toBe(true)
  })
})
