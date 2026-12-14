// Settings › 에이전트 › 검토자 and the confirm (custom agents design 4.1, 4.3): every row keeps `이름 명령 [편집] [테스트]
// [삭제]` and gains [자세히]; an unconfirmed row also shows 확인 필요 after its name and [확인] first. No registered agent's
// program runs until a person allowed its exact command and variables here: an add, a command line edited and a Test of an
// unconfirmed row ask first, and a cancel saves and runs nothing. This suite has no DOM, so the group is called as a
// function with a stand-in for React's hooks, as ReviewerSettings.modelProfile.test.ts does.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type React from 'react'
import type { ExternalReviewer, ReviewerSettings as Settings } from '../../../core/settings/externalReviewers'
import { canonicalOf, type AgentConfirmAnswer, type AgentSecretWrite, type AgentStates } from '../../../core/agents/trustView'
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
vi.mock('../lib/modelProfiles', () => ({ useModelProfiles: () => ({ profiles: [], allowedEndpoints: [], loaded: true }), reloadModelProfiles: async () => {} }))
vi.mock('../lib/confirm', () => ({ confirmModal: mocks.confirmModal }))
vi.mock('../lib/toast', () => ({ toast: { error: mocks.toastError, info: mocks.toastInfo } }))

const { ReviewerSettings } = await import('./ReviewerSettings')
const { Select } = await import('./Select')
const { AgentDetailsDialog } = await import('./AgentDetailsDialog')
const { trustPromptOf } = await import('../lib/agentTrustText')

type El = React.ReactElement<Record<string, unknown>>
function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}
const kids = (el: El): El[] => (Array.isArray(el.props.children) ? (el.props.children as unknown[]).flat() : [el.props.children]).filter((k): k is El => k !== null && typeof k === 'object')
function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object' || !('props' in node)) return ''
  return textOf((node as El).props.children)
}

const ENV: ExternalReviewer['env'] = [{ name: 'MY_API_KEY', secret: true }, { name: 'MY_REGION', secret: false, value: 'ap-northeast-2' }]
const A: ExternalReviewer = { id: 'ext_0000000a', name: 'Trusted', command: 'trusted', args: ['--acp'], env: ENV }
const B: ExternalReviewer = { id: 'ext_0000000b', name: 'Mine', command: 'D:\\tools\\mine.exe', args: ['--acp'] }

let stored: Settings
let states: AgentStates
let statesFail = false
/** While set, the states are not answered yet. */
let statesHeld: Promise<void> | null = null
const api = {
  getReviewerSettings: vi.fn(async () => stored),
  setReviewerSettings: vi.fn(async (v: Settings) => v),
  testExternalReviewer: vi.fn(async (_r: { id: string }) => ({ ok: true as const, agent: { name: 'n' } })),
  agentStates: vi.fn(async () => {
    if (statesHeld !== null) await statesHeld
    if (statesFail) throw new Error('no answer')
    return states
  }),
  saveAgentRegistrations: vi.fn(async (v: Settings, _o: { confirm: string[]; secrets: AgentSecretWrite[] }) => ({ settings: v, states })),
  confirmAgent: vi.fn(async (id: string, _shown: string): Promise<AgentConfirmAnswer> => ({ ok: true, states: { ...states, trusted: [...states.trusted, id] } }))
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
const draw = (): unknown => hooks.render(() => ReviewerSettings())
/** The group once the settings and the states are read. */
async function shown(s: Settings, st: AgentStates): Promise<unknown> {
  stored = s
  states = st
  draw()
  await settle()
  return draw()
}
const listOf = (tree: unknown): El => elements(tree).find((e) => e.props.className === 'settings-reviewer-list')!
const rowsOf = (tree: unknown): El[] => kids(listOf(tree))
const rowOf = (tree: unknown, id: string): El => rowsOf(tree).find((r) => r.key === id)!
const buttonsOf = (el: El): El[] => elements(el.props.children).filter((e) => e.type === 'button')
const labelsOf = (el: El): string[] => buttonsOf(el).map(textOf)
const press = async (el: El, label: string): Promise<unknown> => {
  const b = buttonsOf(el).find((x) => textOf(x) === label)
  if (b === undefined) throw new Error(`no ${label} button`)
  ;(b.props.onClick as () => unknown)()
  await settle()
  return draw()
}
const type = (el: El, aria: string, value: string): void => {
  const input = elements(el.props.children).find((e) => e.type === 'input' && e.props['aria-label'] === aria)!
  ;(input.props.onChange as (e: unknown) => void)({ target: { value } })
}
const addRowOf = (tree: unknown): El => elements(tree).filter((e) => e.props.className === 'settings-reviewer-row').at(-1)!
const ROW = ['settings.reviewer.edit', 'agents.details.open', 'settings.reviewer.test', 'settings.reviewer.remove']
const chipOf = (row: El): El | undefined => kids(row).find((k) => textOf(k) === 'agents.trust.needed')

beforeEach(() => {
  hooks.reset()
  statesFail = false
  statesHeld = null
  mocks.confirmModal.mockReset()
  mocks.toastError.mockReset()
  mocks.toastInfo.mockReset()
  for (const f of Object.values(api)) f.mockClear()
  ;(globalThis as { window?: unknown }).window = { api: { settings: api, agentAccounts: { state: async () => ({}) } } }
})

describe('Settings › 검토자 rows', () => {
  it('keeps the existing row and adds 자세히; an untrusted row shows 확인 필요 and 확인', async () => {
    stored = { reviewers: [A, B], reviewBy: null }
    states = { trusted: [A.id], stored: { [A.id]: ['MY_API_KEY'] } }
    // Before the states are read nothing is said about trust
    let answer: () => void = () => {}
    statesHeld = new Promise<void>((r) => (answer = r))
    draw()
    await settle()
    const before = draw()
    expect(rowsOf(before).map(chipOf)).toEqual([undefined, undefined])
    expect(labelsOf(rowOf(before, B.id))).toEqual(ROW)
    answer()
    await settle()
    const tree = draw()
    expect(api.agentStates).toHaveBeenCalled()
    const a = rowOf(tree, A.id)
    expect(kids(a).map((k) => k.props.className)).toEqual(['settings-reviewer-name', 'settings-reviewer-line', 'settings-reviewer-actions'])
    expect(textOf(kids(a)[0])).toBe('Trusted')
    expect(labelsOf(a)).toEqual(ROW)
    const b = rowOf(tree, B.id)
    // 확인 필요 right after the name, before the command line; 확인 first among the actions
    expect(kids(b).map((k) => k.props.className)).toEqual(['settings-reviewer-name', 'settings-hint is-warning', 'settings-reviewer-line', 'settings-reviewer-actions'])
    expect(textOf(kids(b)[1])).toBe('agents.trust.needed')
    expect(textOf(kids(b)[2])).toBe('D:\\tools\\mine.exe --acp')
    expect(labelsOf(b)).toEqual(['agents.trust.confirm', ...ROW])
  })

  it('확인 asks with the registration’s confirm and confirms it on 실행 허용 only', async () => {
    let tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: {} })
    mocks.confirmModal.mockResolvedValueOnce(false)
    tree = await press(rowOf(tree, B.id), 'agents.trust.confirm')
    expect(mocks.confirmModal).toHaveBeenCalledWith(trustPromptOf(B, t as never))
    expect(api.confirmAgent).not.toHaveBeenCalled()
    mocks.confirmModal.mockResolvedValueOnce(true)
    tree = await press(rowOf(tree, B.id), 'agents.trust.confirm')
    // With what the person saw (ruling R11)
    expect(api.confirmAgent).toHaveBeenCalledWith(B.id, canonicalOf(B))
    expect(chipOf(rowOf(tree, B.id))).toBeUndefined()
    expect(labelsOf(rowOf(tree, B.id))).toEqual(ROW)
  })
})

describe('Settings › 검토자 add and edit', () => {
  it('cancelling the confirm of an add saves nothing', async () => {
    let tree = await shown({ reviewers: [A], reviewBy: null }, { trusted: [A.id], stored: {} })
    type(addRowOf(tree), 'settings.reviewer.name', 'New one')
    type(addRowOf(tree), 'settings.reviewer.command', 'newagent --acp')
    tree = draw()
    mocks.confirmModal.mockResolvedValueOnce(false)
    tree = await press(addRowOf(tree), 'settings.reviewer.add')
    expect(mocks.confirmModal).toHaveBeenCalledTimes(1)
    expect(mocks.confirmModal.mock.calls[0][0].body).toBe('New one\nagents.trust.run {"line":"newagent --acp"}')
    expect(api.saveAgentRegistrations).not.toHaveBeenCalled()
    expect(api.setReviewerSettings).not.toHaveBeenCalled()
    // What was typed stays, to allow it after all
    const inputs = elements(addRowOf(tree).props.children).filter((e) => e.type === 'input')
    expect(inputs.map((i) => i.props.value)).toEqual(['New one', 'newagent --acp'])
  })

  it('an add allowed saves with its confirm and no secret', async () => {
    let tree = await shown({ reviewers: [A], reviewBy: null }, { trusted: [A.id], stored: {} })
    type(addRowOf(tree), 'settings.reviewer.name', 'New one')
    type(addRowOf(tree), 'settings.reviewer.command', 'newagent --acp')
    tree = draw()
    mocks.confirmModal.mockResolvedValueOnce(true)
    tree = await press(addRowOf(tree), 'settings.reviewer.add')
    expect(api.setReviewerSettings).not.toHaveBeenCalled()
    expect(api.saveAgentRegistrations).toHaveBeenCalledTimes(1)
    const [next, o] = api.saveAgentRegistrations.mock.calls[0]
    const added = next.reviewers[1]
    expect(added).toMatchObject({ name: 'New one', command: 'newagent', args: ['--acp'] })
    expect(o).toEqual({ confirm: [added.id], secrets: [] })
    expect(mocks.confirmModal).toHaveBeenCalledWith(trustPromptOf(added, t as never))
  })

  // The start-up agent search can end while the confirm is open: the add made before it still keeps what it registered
  it('an add allowed after the agent search ended meanwhile keeps what the search registered', async () => {
    let searchEnd: () => void = () => {}
    const held = new Promise<void>((r) => (searchEnd = r))
    ;(globalThis as { window: { api: { agentAccounts: unknown } } }).window.api.agentAccounts = { state: () => held.then(() => ({})) }
    let tree = await shown({ reviewers: [A], reviewBy: null }, { trusted: [A.id], stored: {} })
    type(addRowOf(tree), 'settings.reviewer.name', 'New one')
    type(addRowOf(tree), 'settings.reviewer.command', 'newagent --acp')
    tree = draw()
    let allow: (ok: boolean) => void = () => {}
    mocks.confirmModal.mockImplementationOnce(() => new Promise<boolean>((r) => (allow = r)))
    tree = await press(addRowOf(tree), 'settings.reviewer.add')
    const FOUND: ExternalReviewer = { id: 'ext_000000de', name: 'Found', command: 'found', args: ['acp'], source: 'detected' }
    stored = { reviewers: [A, FOUND], reviewBy: null }
    searchEnd()
    await settle()
    draw()
    allow(true)
    await settle()
    const [next, o] = api.saveAgentRegistrations.mock.calls[0]
    expect(next.reviewers.map((r) => r.name)).toEqual(['Trusted', 'New one', 'Found'])
    expect(o.confirm).toEqual([next.reviewers[1].id])
  })

  it('an edit of the command line asks first and saves nothing on cancel; a name edit saves as before, keeping the variables', async () => {
    let tree = await shown({ reviewers: [A], reviewBy: null }, { trusted: [A.id], stored: {} })
    tree = await press(rowOf(tree, A.id), 'settings.reviewer.edit')
    type(rowOf(tree, A.id), 'settings.reviewer.command', 'moved --acp')
    tree = draw()
    mocks.confirmModal.mockResolvedValueOnce(false)
    tree = await press(rowOf(tree, A.id), 'settings.reviewer.save')
    expect(mocks.confirmModal).toHaveBeenCalledWith(trustPromptOf({ ...A, command: 'moved' }, t as never))
    expect(api.saveAgentRegistrations).not.toHaveBeenCalled()
    expect(api.setReviewerSettings).not.toHaveBeenCalled()
    // Still editing, with what was typed
    expect(labelsOf(rowOf(tree, A.id))).toEqual(['settings.reviewer.save', 'settings.reviewer.cancel'])
    mocks.confirmModal.mockResolvedValueOnce(true)
    tree = await press(rowOf(tree, A.id), 'settings.reviewer.save')
    expect(api.saveAgentRegistrations).toHaveBeenCalledWith({ reviewers: [{ ...A, command: 'moved' }], reviewBy: null }, { confirm: [A.id], secrets: [] })
    // A name edit: no confirm, the old save, the variables kept
    mocks.confirmModal.mockClear()
    tree = await press(rowOf(tree, A.id), 'settings.reviewer.edit')
    type(rowOf(tree, A.id), 'settings.reviewer.name', 'Renamed')
    tree = draw()
    await press(rowOf(tree, A.id), 'settings.reviewer.save')
    expect(mocks.confirmModal).not.toHaveBeenCalled()
    expect(api.setReviewerSettings).toHaveBeenLastCalledWith({ reviewers: [{ ...A, command: 'moved', name: 'Renamed' }], reviewBy: null })
  })

  it('reads the states again after every save', async () => {
    let tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: {} })
    const before = api.agentStates.mock.calls.length
    tree = await press(rowOf(tree, B.id), 'settings.reviewer.remove')
    expect(api.setReviewerSettings).toHaveBeenCalledWith({ reviewers: [A], reviewBy: null })
    expect(api.agentStates.mock.calls.length).toBe(before + 1)
    expect(rowsOf(tree)).toHaveLength(1)
  })
})

describe('Settings › 검토자 Test', () => {
  it('Test on an untrusted row asks first and runs nothing on cancel', async () => {
    let tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: {} })
    mocks.confirmModal.mockResolvedValueOnce(false)
    tree = await press(rowOf(tree, B.id), 'settings.reviewer.test')
    expect(mocks.confirmModal).toHaveBeenCalledWith(trustPromptOf(B, t as never))
    expect(api.testExternalReviewer).not.toHaveBeenCalled()
    expect(api.confirmAgent).not.toHaveBeenCalled()
    mocks.confirmModal.mockResolvedValueOnce(true)
    tree = await press(rowOf(tree, B.id), 'settings.reviewer.test')
    expect(api.confirmAgent).toHaveBeenCalledWith(B.id, canonicalOf(B))
    expect(api.testExternalReviewer).toHaveBeenCalledWith({ id: B.id })
    expect(api.confirmAgent.mock.invocationCallOrder[0]).toBeLessThan(api.testExternalReviewer.mock.invocationCallOrder[0])
    expect(textOf(rowOf(tree, B.id))).toContain('settings.reviewer.test.ok')
  })

  it('Test on a confirmed row runs without asking', async () => {
    const tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: {} })
    await press(rowOf(tree, A.id), 'settings.reviewer.test')
    expect(mocks.confirmModal).not.toHaveBeenCalled()
    expect(api.testExternalReviewer).toHaveBeenCalledWith({ id: A.id })
  })
})

// Ruling R11: main signs only what the person saw. The screen's copy can be stale (the start-up search moved an unconfirmed
// registration, and the screen keeps its own copy of an id it knows): main answers `changed`, signs nothing, and the screen
// reads the registrations again and says so; Test runs nothing
describe('Settings › 검토자 when main has another registration than the one shown', () => {
  const MOVED: ExternalReviewer = { ...B, command: 'E:\\moved\\mine.exe' }
  const changed = async (): Promise<AgentConfirmAnswer> => {
    stored = { reviewers: [A, MOVED], reviewBy: null }
    return { ok: false, changed: true, states: { trusted: [A.id], stored: {} } }
  }

  it('확인 signs nothing, reads the registration again and says it changed', async () => {
    let tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: {} })
    api.confirmAgent.mockImplementationOnce(changed)
    mocks.confirmModal.mockResolvedValueOnce(true)
    const reads = api.getReviewerSettings.mock.calls.length
    tree = await press(rowOf(tree, B.id), 'agents.trust.confirm')
    expect(api.confirmAgent).toHaveBeenCalledWith(B.id, canonicalOf(B))
    expect(mocks.toastInfo).toHaveBeenCalledWith('agents.trust.changed')
    expect(api.getReviewerSettings.mock.calls.length).toBe(reads + 1)
    // The row shows what main has now, still needing a confirm
    expect(textOf(kids(rowOf(tree, B.id))[2])).toBe('E:\\moved\\mine.exe --acp')
    expect(chipOf(rowOf(tree, B.id))).toBeDefined()
    // Asked again, the confirm shows the moved one
    mocks.confirmModal.mockResolvedValueOnce(false)
    await press(rowOf(tree, B.id), 'agents.trust.confirm')
    expect(mocks.confirmModal).toHaveBeenLastCalledWith(trustPromptOf(MOVED, t as never))
  })

  it('Test runs nothing on a changed answer, reads the registration again and says so', async () => {
    let tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: {} })
    api.confirmAgent.mockImplementationOnce(changed)
    mocks.confirmModal.mockResolvedValueOnce(true)
    tree = await press(rowOf(tree, B.id), 'settings.reviewer.test')
    expect(api.confirmAgent).toHaveBeenCalledWith(B.id, canonicalOf(B))
    expect(api.testExternalReviewer).not.toHaveBeenCalled()
    expect(mocks.toastInfo).toHaveBeenCalledWith('agents.trust.changed')
    expect(textOf(kids(rowOf(tree, B.id))[2])).toBe('E:\\moved\\mine.exe --acp')
    // Nothing is left testing, and no result is shown
    expect(textOf(rowOf(tree, B.id))).not.toContain('settings.reviewer.testing')
    expect(textOf(rowOf(tree, B.id))).not.toContain('settings.reviewer.test.')
    expect(buttonsOf(rowOf(tree, B.id)).find((b) => textOf(b) === 'settings.reviewer.test')?.props.disabled).toBe(false)
  })

  it('확인 whose confirm fails says so and reads the states again', async () => {
    let tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: {} })
    api.confirmAgent.mockRejectedValueOnce(new Error('store failed'))
    mocks.confirmModal.mockResolvedValueOnce(true)
    const reads = api.agentStates.mock.calls.length
    tree = await press(rowOf(tree, B.id), 'agents.trust.confirm')
    expect(mocks.toastError).toHaveBeenCalledWith('settings.reviewer.saveFailed')
    expect(api.agentStates.mock.calls.length).toBe(reads + 1)
    expect(chipOf(rowOf(tree, B.id))).toBeDefined()
  })

  it('Test whose confirm fails shows the failure and runs nothing', async () => {
    let tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: {} })
    api.confirmAgent.mockRejectedValueOnce(new Error('store failed'))
    mocks.confirmModal.mockResolvedValueOnce(true)
    tree = await press(rowOf(tree, B.id), 'settings.reviewer.test')
    expect(api.testExternalReviewer).not.toHaveBeenCalled()
    expect(textOf(rowOf(tree, B.id))).toContain('settings.reviewer.test.failed {"message":"store failed"}')
  })
})

describe('Settings › 검토자 when the confirmations cannot be read', () => {
  // Review Focus 5 and ruling R7: the rows and their buttons stay; no row is said to need a confirm, since nobody knows
  it('shows the problem line and keeps the rows when the store failed', async () => {
    const tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [], stored: {}, problem: 'unsafe' })
    expect(rowsOf(tree).map((r) => textOf(kids(r)[0]))).toEqual(['Trusted', 'Mine'])
    for (const r of rowsOf(tree)) {
      expect(labelsOf(r)).toEqual(ROW)
      expect(chipOf(r)).toBeUndefined()
    }
    // One warning line, right under the list
    const group = elements(tree)[0]
    const parts = kids(group)
    const at = parts.indexOf(listOf(tree))
    expect(parts[at + 1].props.className).toBe('settings-hint is-warning')
    expect(textOf(parts[at + 1])).toBe('agents.trust.problem')
    expect(elements(tree).filter((e) => textOf(e) === 'agents.trust.problem' && e.type === 'span')).toHaveLength(1)
    // Test asks nothing here: the launch gate refuses it, and its answer is shown
    await press(rowOf(tree, B.id), 'settings.reviewer.test')
    expect(mocks.confirmModal).not.toHaveBeenCalled()
    expect(api.testExternalReviewer).toHaveBeenCalledWith({ id: B.id })
  })

  it('says the same when the states cannot be asked at all', async () => {
    statesFail = true
    const tree = await shown({ reviewers: [B], reviewBy: null }, { trusted: [], stored: {} })
    expect(elements(tree).some((e) => e.props.className === 'settings-hint is-warning' && textOf(e) === 'agents.trust.problem')).toBe(true)
    expect(chipOf(rowOf(tree, B.id))).toBeUndefined()
  })
})

describe('Settings › 검토자 자세히', () => {
  const dialogOf = (tree: unknown): El | undefined => elements(tree).find((e) => e.type === AgentDetailsDialog)
  type Save = (next: ExternalReviewer, secrets: AgentSecretWrite[], needsConfirm: boolean) => Promise<boolean>

  it('opens the dialog on the registration with the secret names stored, and closes it', async () => {
    let tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: { [A.id]: ['MY_API_KEY'] } })
    expect(dialogOf(tree)).toBeUndefined()
    tree = await press(rowOf(tree, A.id), 'agents.details.open')
    expect(dialogOf(tree)?.props).toMatchObject({ registration: A, stored: ['MY_API_KEY'] })
    ;(dialogOf(tree)!.props.onClose as () => void)()
    expect(dialogOf(draw())).toBeUndefined()
  })

  it('a save of new secret values alone asks nothing and sends them only as secret writes', async () => {
    let tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: { [A.id]: ['MY_API_KEY'] } })
    tree = await press(rowOf(tree, A.id), 'agents.details.open')
    const secrets = [{ id: A.id, name: 'MY_API_KEY', value: 'typed-secret-value' }]
    const ok = await (dialogOf(tree)!.props.onSave as Save)({ ...A, env: ENV }, secrets, false)
    expect(ok).toBe(true)
    expect(mocks.confirmModal).not.toHaveBeenCalled()
    expect(api.saveAgentRegistrations).toHaveBeenCalledWith({ reviewers: [A, B], reviewBy: null }, { confirm: [], secrets })
    expect(JSON.stringify(api.saveAgentRegistrations.mock.calls[0][0])).not.toContain('typed-secret-value')
    expect(JSON.stringify(draw())).not.toContain('typed-secret-value')
  })

  it('a save that changes what a confirm covers asks first: cancel saves nothing, 실행 허용 saves with the confirm', async () => {
    let tree = await shown({ reviewers: [A, B], reviewBy: null }, { trusted: [A.id], stored: {} })
    tree = await press(rowOf(tree, A.id), 'agents.details.open')
    const next: ExternalReviewer = { ...A, env: [...ENV!, { name: 'MODE', secret: false, value: 'fast' }] }
    const save = dialogOf(tree)!.props.onSave as Save
    mocks.confirmModal.mockResolvedValueOnce(false)
    expect(await save(next, [], true)).toBe(false)
    expect(mocks.confirmModal).toHaveBeenCalledWith(trustPromptOf(next, t as never))
    expect(api.saveAgentRegistrations).not.toHaveBeenCalled()
    mocks.confirmModal.mockResolvedValueOnce(true)
    expect(await save(next, [], true)).toBe(true)
    expect(api.saveAgentRegistrations).toHaveBeenCalledWith({ reviewers: [next, B], reviewBy: null }, { confirm: [A.id], secrets: [] })
  })

  it('a save that fails answers false, puts the list back and says so', async () => {
    let tree = await shown({ reviewers: [A], reviewBy: null }, { trusted: [A.id], stored: {} })
    tree = await press(rowOf(tree, A.id), 'agents.details.open')
    mocks.confirmModal.mockResolvedValueOnce(true)
    api.saveAgentRegistrations.mockRejectedValueOnce(new Error('store failed'))
    expect(await (dialogOf(tree)!.props.onSave as Save)({ ...A, env: [] }, [], true)).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('settings.reviewer.saveFailed')
    // The list as it was, the variables included
    expect(api.saveAgentRegistrations).toHaveBeenCalledTimes(1)
    tree = draw()
    expect(rowsOf(tree)).toHaveLength(1)
    expect(dialogOf(tree)?.props.registration).toEqual(A)
  })
})

// focusAdd (a nonce): a new tab's "+ 직접 등록" jumps to this add form. Changing it scrolls the form into view and focuses its
// name field with the preset custom. No DOM here: the refs are stand-ins that record what the group asked of them.
describe('Settings › 검토자 focusAdd', () => {
  const refOf = (el: El): { current: unknown } => el.props.ref as { current: unknown }
  const nameInputOf = (tree: unknown): El => elements(addRowOf(tree).props.children).find((e) => e.type === 'input' && e.props['aria-label'] === 'settings.reviewer.name')!
  const presetSelectOf = (tree: unknown): El => elements(addRowOf(tree).props.children).find((e) => e.type === Select)!
  const drawWith = (focusAdd?: number): unknown => hooks.render(() => ReviewerSettings({ focusAdd }))

  it('a changed nonce scrolls the add form into view, picks custom and focuses the name field', async () => {
    stored = { reviewers: [A], reviewBy: null }
    states = { trusted: [A.id], stored: {} }
    drawWith(0)
    await settle()
    let tree = drawWith(0)
    const focus = vi.fn()
    const scroll = vi.fn()
    refOf(nameInputOf(tree)).current = { focus }
    refOf(addRowOf(tree)).current = { scrollIntoView: scroll }
    // A preset was picked: the nonce brings the custom form back
    ;(presetSelectOf(tree).props.onChange as (v: string) => void)('opencode')
    tree = drawWith(0)
    expect(presetSelectOf(tree).props.value).toBe('opencode')
    expect(focus).not.toHaveBeenCalled()
    tree = drawWith(1)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(presetSelectOf(drawWith(1)).props.value).toBe('custom')
    // The same nonce again asks nothing more
    drawWith(1)
    expect(focus).toHaveBeenCalledTimes(1)
    drawWith(2)
    expect(focus).toHaveBeenCalledTimes(2)
  })
})
