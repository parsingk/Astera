// 세션 이어하기 offers the other agents (release step 7, Task 6; the person's option 1, ledger P2: Claude↔Codex included).
// This suite has no DOM, so the dialog is called as a function with a stand-in for React's hooks, as
// ClaudePluginsSection.test.ts does: each call is a render that reads the state the last one left and runs the effects
// React would, by their dependencies. The tree it gives back is drawn with react-dom/server, whose components (the
// selects, the schedule rows) use React's own hooks: the stand-in answers only while the dialog itself renders.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import type { Account, HistoryEntry } from '../../../core/types'

const hooks = vi.hoisted(() => {
  let slots: unknown[] = []
  let at = 0
  let effects: Array<{ run: () => unknown; deps?: unknown[] }> = []
  let mounted: Array<{ deps?: unknown[]; cleanup: unknown }> = []
  const h = {
    active: false,
    reset(): void {
      slots = []
      at = 0
      effects = []
      mounted = []
    },
    /** One render, then each effect whose dependencies changed, after the cleanup its last run left. */
    render<R>(component: () => R): R {
      at = 0
      effects = []
      h.active = true
      let out: R
      try {
        out = component()
      } finally {
        h.active = false
      }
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
  return h
})

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return {
    ...real,
    useState: (...a: unknown[]) => (hooks.active ? hooks.useState(a[0]) : (real.useState as (...x: unknown[]) => unknown)(...a)),
    useRef: (...a: unknown[]) => (hooks.active ? hooks.useRef(a[0]) : (real.useRef as (...x: unknown[]) => unknown)(...a)),
    useEffect: (...a: unknown[]) => (hooks.active ? hooks.useEffect(a[0] as () => unknown, a[1] as unknown[] | undefined) : (real.useEffect as (...x: unknown[]) => unknown)(...a))
  }
})
const t = (key: string, p?: Record<string, unknown>): string => (p ? `${key} ${JSON.stringify(p)}` : key)
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t, tm: (m: { key: string; params?: Record<string, unknown> } | null) => (m ? t(m.key, m.params) : null) })
}))
const availability = vi.hoisted(() => ({ current: { hostOk: true, reason: null as 'host' | null, enabled: true, checking: false } }))
vi.mock('../hooks/useChatAvailability', () => ({ useChatAvailability: () => availability.current }))
const profiles = vi.hoisted(() => ({ current: [] as { id: string; name: string }[] }))
vi.mock('../lib/agentProfiles', async (importOriginal) => ({ ...(await importOriginal<object>()), useAgentProfilesNaming: () => profiles.current }))
const toastError = vi.hoisted(() => vi.fn())
vi.mock('../lib/toast', () => ({ toast: { error: toastError, info: vi.fn(), success: vi.fn() } }))

import { AgentRegistrationSelect, ResumeDialog } from './ResumeDialog'
import { AccountSelect } from './AccountSelect'
import { SessionAccountSelect } from './SessionAccountSelect'
import { LimitResumeRow } from './LimitResumeRow'

const acct = (id: string, label: string, provider?: 'codex'): Account => ({ id, label, configDir: `C:/${id}`, color: '#fff', createdAt: '2026-01-01T00:00:00Z', ...(provider ? { provider } : {}) })
const a1 = acct('a1', 'Work')
const a2 = acct('a2', 'Home')
const a3 = acct('a3', 'Side')
const a4 = acct('a4', 'Spare')
const b1 = acct('b1', 'Cx', 'codex')
const b2 = acct('b2', 'Cx two', 'codex')
const claudeEntry: HistoryEntry = {
  id: 'a1:s1',
  accountId: 'a1',
  sessionId: 's1',
  projectPath: 'D:/work/astera',
  title: '쿠폰 오류',
  updatedAt: '2026-12-12T01:00:00.000Z',
  filePath: 'D:/x.jsonl',
  awaitingReply: false,
  rootUuid: null
}
const agentEntry: HistoryEntry = { ...claudeEntry, id: 'agent:antigravity:c1', accountId: 'agent:antigravity', sessionId: 'c1', filePath: '', agent: { kind: 'antigravity', store: 'agy', steps: 14 } }
const agy = { id: 'ext_0000000a', name: 'Antigravity', command: 'agy', args: [], preset: 'antigravity' }
const oc = { id: 'ext_0000000b', name: 'OpenCode', command: 'opencode', args: [], preset: 'opencode' }

const AGT_ROW = { id: 'agt_0123456789ab', kind: 'terminal', title: null, cwd: 'D:/work/astera', alive: true, state: 'unknown', agent: { id: 'google-antigravity', instanceId: agy.id, name: 'Antigravity', adapter: 'pty' } }
const ACP_ROW = { id: 'acp_0123456789ab', kind: 'chat', title: null, cwd: 'D:/work/astera', alive: true, state: 'running', agent: { id: 'opencode', instanceId: oc.id, name: 'OpenCode', adapter: 'acp' }, lifecycle: 'ready' }

let world: { roll: { accountIds: string[]; prompt?: string } | null; loggedIn: Set<string>; reviewers: Array<Record<string, unknown>>; profile: string | null; brief: unknown; host: unknown }
let api: ReturnType<typeof makeApi>
function makeApi() {
  return {
    accounts: { loginStatus: vi.fn(async (id: string) => world.loggedIn.has(id)) },
    slack: { getConfig: vi.fn(async () => ({})) },
    sessions: { resumeDefaults: vi.fn(async () => ({ roll: world.roll, schedule: null, agentProfileId: world.profile })) },
    system: { pathExists: vi.fn(async () => true) },
    agentAccounts: { state: vi.fn(async () => ({ presets: {}, commandExists: {}, searchedAt: null })) },
    settings: { getReviewerSettings: vi.fn(async () => ({ reviewers: world.reviewers })) },
    history: { continueBrief: vi.fn(async () => world.brief) },
    scheduler: { registerAgent: vi.fn(async () => ({ ok: true })) },
    orch: { command: vi.fn(async () => world.host) }
  }
}

beforeEach(() => {
  hooks.reset()
  world = { roll: null, loggedIn: new Set(), reviewers: [], profile: null, brief: { pointer: 'PTR', text: 'MEMO' }, host: { status: 200, body: AGT_ROW } }
  api = makeApi()
  vi.stubGlobal('window', { api })
  availability.current = { hostOk: true, reason: null, enabled: true, checking: false }
  profiles.current = []
})
afterEach(() => {
  vi.unstubAllGlobals()
  toastError.mockClear()
})

type El = { type: unknown; props: Record<string, unknown> }
const isEl = (x: unknown): x is El => typeof x === 'object' && x !== null && 'props' in x && 'type' in x
function elements(node: unknown, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    for (const n of node) elements(n, out)
    return out
  }
  if (!isEl(node)) return out
  out.push(node)
  elements(node.props.children, out)
  return out
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
}

/** The dialog with its reads answered: a handle that draws it, clicks in it and reads what it gave. */
async function open(entry: HistoryEntry, o: { accounts?: Account[]; kind?: 'terminal' | 'chat'; agentSessions?: boolean } = {}) {
  const onConfirm = vi.fn()
  const onOpenAgentTerminal = vi.fn()
  const onOpenAgentSession = vi.fn()
  const props = {
    entry,
    cwd: entry.projectPath,
    accounts: o.accounts ?? [a1],
    ghostAccounts: [],
    defaultSessionKind: o.kind ?? ('terminal' as const),
    tabProfileId: undefined,
    onConfirm,
    onCancel: () => {},
    onOpenAgentTerminal,
    agentSessions: o.agentSessions ?? true,
    onOpenAgentSession
  }
  let tree: unknown = hooks.render(() => ResumeDialog(props))
  const again = async (): Promise<void> => {
    await flush()
    tree = hooks.render(() => ResumeDialog(props))
    await flush()
    tree = hooks.render(() => ResumeDialog(props))
  }
  await again()
  const all = (): El[] => elements(tree)
  const button = (text: string): El => {
    const b = all().find((e) => e.type === 'button' && e.props.children === text)
    if (!b) throw new Error(`no button ${text}`)
    return b
  }
  const confirmButton = (): El => all().find((e) => e.type === 'button' && e.props.className === 'primary')!
  return {
    onConfirm,
    onOpenAgentTerminal,
    onOpenAgentSession,
    redraw: again,
    html: (): string => renderToStaticMarkup(tree as React.ReactElement),
    all,
    picker: (): El | undefined => all().find((e) => e.type === SessionAccountSelect),
    pick: async (target: { kind: 'account' | 'agent'; id: string }): Promise<void> => {
      const p = all().find((e) => e.type === SessionAccountSelect)
      if (!p) throw new Error('no grouped list')
      ;(p.props.onChange as (x: unknown) => void)(target)
      await again()
    },
    kind: async (k: 'session.kind.terminal' | 'session.kind.chat'): Promise<void> => {
      ;(button(k).props.onClick as () => void)()
      await again()
    },
    /** The Antigravity limit row's element, when the window draws it. */
    limit: (): El | undefined => all().find((e) => e.type === LimitResumeRow),
    /** Ticks it and types the text, as a person does. */
    tickLimit: async (text: string): Promise<void> => {
      const row = all().find((e) => e.type === LimitResumeRow)
      if (!row) throw new Error('no limit row')
      ;(row.props.onOn as (v: boolean) => void)(true)
      ;(row.props.onPrompt as (v: string) => void)(text)
      await again()
    },
    /** Ticks Claude's own rolling box, as a person does. */
    tickRoll: async (): Promise<void> => {
      const label = all().find((e) => e.type === 'label' && JSON.stringify(e.props.children).includes('session.new.rollLabel'))
      const input = label && elements(label.props.children).find((e) => e.type === 'input')
      if (!input) throw new Error('no roll box')
      ;(input.props.onChange as (e: unknown) => void)({ target: { checked: true } })
      await again()
    },
    chatDisabled: (): boolean => button('session.kind.chat').props.disabled === true,
    confirmDisabled: (): boolean => confirmButton().props.disabled === true,
    confirm: async (): Promise<void> => {
      ;(confirmButton().props.onClick as () => void)()
      await again()
    }
  }
}

// The pieces of the window as it was (ResumeDialog.test.ts draws the first frame against c102087c's)
const HEAD = '<div class="modal-backdrop"><div class="modal resume"><h2>session.resume.title</h2><div class="field kind-field"><label>session.new.kindLabel</label><div class="kind-segmented">'
const KINDS = '<button type="button" class="segmented active">session.kind.terminal</button><button type="button" class="segmented">session.kind.chat</button></div></div>'
const ROWS =
  '<div class="field"><label>session.resume.conversationLabel</label><span class="path">쿠폰 오류</span></div>' +
  '<div class="field"><label>session.field.projectFolder</label><span class="path">D:/work/astera</span></div>'
const LIMIT_ROW = '<label class="row check-small"><input type="checkbox"/>session.new.rollLabel<span class="check-note">session.new.previewMark</span></label>'
const ROLL = '<label class="row check-small"><input type="checkbox"/>session.new.rollLabel</label>'
const TAIL =
  '<label class="row check-small"><input type="checkbox"/>session.new.schedLabel</label>' +
  '<label class="row check-small"><input type="checkbox" disabled=""/>session.new.slackNotify<span class="check-note">session.new.slackNeedsWebhook</span></label>' +
  '<label class="row check-small"><input type="checkbox"/>session.new.bypassPermissions</label>' +
  '<div class="row right"><button>common.cancel</button><button class="primary">session.resume.confirm</button></div></div></div>'
/** The account row's first slot, as New Session's: 계정 1 before its list. */
const slot1 = (inner: string): string => `<div class="account-slot"><span class="slot-label">session.new.accountSlotPrimary</span>${inner}</div>`
const ADD = '<button class="add-account">session.new.addAccountSlot</button>'
const field = (inner: string): string => `<div class="field"><label>session.field.account</label>${inner}</div>`
const hint = (agent: string): string => `<span class="roll-prompt-hint">session.resume.otherAgent {&quot;agent&quot;:&quot;${agent}&quot;}</span>`

describe('세션 이어하기 with only the entry’s own kind', () => {
  // The person's rule: with only the entry's own kind the window is exactly as before, field for field, once loaded too
  it('is the Claude entry’s window as before: its logged-in accounts, the original first, and the way to add another', async () => {
    world.loggedIn = new Set(['a1', 'a2'])
    const d = await open(claudeEntry, { accounts: [a1, a2] })
    const accountSelect = renderToStaticMarkup(
      createElement(AccountSelect, { accounts: [a1, a2], value: 'a1', onChange: () => {}, suffixOf: (a: Account) => (a.id === 'a1' ? 'session.resume.originalAccountSuffix' : null) })
    )
    expect(d.html()).toBe(HEAD + KINDS + ROWS + field(slot1(accountSelect) + ADD) + ROLL + TAIL)
    const select = d.all().find((e) => e.type === AccountSelect)!
    expect((select.props.accounts as Account[]).map((a) => a.id)).toEqual(['a1', 'a2'])
    expect(d.picker()).toBeUndefined()
  })

  it('is the agent entry’s window as before: its agent’s registrations and nothing else', async () => {
    world.reviewers = [agy]
    const d = await open(agentEntry, { accounts: [a1] })
    const regSelect = renderToStaticMarkup(
      createElement(AgentRegistrationSelect, { kind: 'antigravity', choices: [{ id: agy.id, name: 'Antigravity', missing: false }], value: agy.id, onChange: () => {}, notice: null, disabled: false })
    )
    // The one addition (D9.1): the Antigravity terminal's auto-resume row, before the schedule row
    expect(d.html()).toBe(HEAD + KINDS + ROWS + field(regSelect) + LIMIT_ROW + TAIL)
    expect(d.picker()).toBeUndefined()
  })

  it('keeps today’s confirm on the same kind: a resume of the conversation, no continue memo', async () => {
    world.loggedIn = new Set(['a1', 'b1'])
    world.reviewers = [agy]
    const d = await open(claudeEntry, { accounts: [a1, b1] })
    await d.confirm()
    expect(d.onConfirm).toHaveBeenCalledTimes(1)
    expect(d.onConfirm.mock.calls[0][0]).not.toHaveProperty('continueFrom')
    expect(d.onConfirm.mock.calls[0][0]).toMatchObject({ accountIds: ['a1'], kind: 'terminal' })
    expect(api.history.continueBrief).not.toHaveBeenCalled()
    // An agent entry's own registration starts on its conversation as before
    world.loggedIn = new Set(['a1'])
    world.host = { status: 200, body: AGT_ROW }
    const g = await open(agentEntry, { accounts: [a1] })
    await g.confirm()
    expect(api.history.continueBrief).not.toHaveBeenCalled()
    expect(api.orch.command).toHaveBeenCalledWith('D:/work/astera', 'sessions-create', expect.objectContaining({ conversation: 'c1', conversationStore: 'agy' }))
  })
})

// The person's ask (2026-12-17): a conversation resumed from History rolls between accounts, set as New Session sets it
describe('세션 이어하기 with several accounts', () => {
  type Dialog = Awaited<ReturnType<typeof open>>
  const slots = (d: Dialog): El[] => d.all().filter((e) => e.type === AccountSelect)
  const order = (d: Dialog): unknown[] => slots(d).map((e) => e.props.value)
  const offered = (d: Dialog, i: number): string[] => (slots(d)[i].props.accounts as Account[]).map((a) => a.id)
  const set = async (d: Dialog, i: number, id: string): Promise<void> => {
    ;(slots(d)[i].props.onChange as (id: string) => void)(id)
    await d.redraw()
  }
  const add = (d: Dialog): El | undefined => d.all().find((e) => e.type === 'button' && e.props.className === 'add-account')
  const press = async (d: Dialog, b: El | undefined): Promise<void> => {
    if (!b) throw new Error('no button')
    ;(b.props.onClick as () => void)()
    await d.redraw()
  }
  const removes = (d: Dialog): El[] => d.all().filter((e) => e.type === 'button' && e.props.className === 'slot-remove')
  const rollBox = (d: Dialog): El => {
    const label = d.all().find((e) => e.type === 'label' && JSON.stringify(e.props.children).includes('session.new.rollLabel'))!
    return elements(label.props.children).find((e) => e.type === 'input')!
  }

  it('adds a logged-in account of the same service, which turns rolling on, and sends the order', async () => {
    world.loggedIn = new Set(['a1', 'a2', 'b1'])
    const d = await open(claudeEntry, { accounts: [a1, a2, a3, b1] })
    expect(order(d)).toEqual([])
    // Another kind is offered too, so the first slot is the grouped list
    expect(d.picker()!.props.value).toEqual({ kind: 'account', id: 'a1' })
    await press(d, add(d))
    expect(order(d)).toEqual(['a2'])
    // a3 is signed out and b1 is Codex's
    expect(offered(d, 0)).toEqual(['a2'])
    expect(add(d)).toBeUndefined()
    expect(rollBox(d).props).toMatchObject({ checked: true, disabled: true })
    expect(d.html()).toContain('session.new.multiAccountAuto')
    expect(d.html()).toContain('session.new.accountSlotRoll {&quot;slot&quot;:2}')
    await d.confirm()
    expect(d.onConfirm.mock.calls[0][0]).toMatchObject({ accountIds: ['a1', 'a2'], roll: true })
  })

  it('takes at most three, each once, and lets one be changed or taken out', async () => {
    world.loggedIn = new Set(['a1', 'a2', 'a3', 'a4'])
    const d = await open(claudeEntry, { accounts: [a1, a2, a3, a4] })
    await press(d, add(d))
    await press(d, add(d))
    expect(order(d)).toEqual(['a1', 'a2', 'a3'])
    expect(add(d)).toBeUndefined()
    expect(offered(d, 1)).toEqual(['a2', 'a4'])
    await set(d, 1, 'a4')
    expect(order(d)).toEqual(['a1', 'a4', 'a3'])
    await press(d, removes(d)[0])
    expect(order(d)).toEqual(['a1', 'a3'])
    await press(d, removes(d)[0])
    expect(order(d)).toEqual(['a1'])
    // Back to one: the box is the person's again
    expect(rollBox(d).props).toMatchObject({ checked: false, disabled: false })
    await d.confirm()
    expect(d.onConfirm.mock.calls[0][0]).toMatchObject({ accountIds: ['a1'], roll: false })
  })

  it('opens on the order the conversation rolled in, and it can be changed', async () => {
    world.loggedIn = new Set(['a1', 'a2', 'a3'])
    world.roll = { accountIds: ['a2', 'a1'], prompt: '계속' }
    const d = await open(claudeEntry, { accounts: [a1, a2, a3] })
    expect(order(d)).toEqual(['a1', 'a2'])
    await press(d, add(d))
    expect(order(d)).toEqual(['a1', 'a2', 'a3'])
    await press(d, removes(d)[0])
    await d.confirm()
    expect(d.onConfirm.mock.calls[0][0]).toMatchObject({ accountIds: ['a1', 'a3'], roll: true, rollPrompt: '계속' })
  })

  it('keeps what was set when the account to resume on changes', async () => {
    world.loggedIn = new Set(['a1', 'a2', 'a3'])
    const d = await open(claudeEntry, { accounts: [a1, a2, a3] })
    await press(d, add(d))
    // One of the chain goes first, the others after it
    await set(d, 0, 'a2')
    expect(order(d)).toEqual(['a2', 'a1'])
    // One that is not in it takes the first one's place
    await set(d, 0, 'a3')
    expect(order(d)).toEqual(['a3', 'a1'])
  })

  it('never mixes services: another service’s account starts alone and adds its own', async () => {
    world.loggedIn = new Set(['a1', 'a2', 'b1', 'b2'])
    const d = await open(claudeEntry, { accounts: [a1, a2, b1, b2] })
    await press(d, add(d))
    await d.pick({ kind: 'account', id: 'b1' })
    expect(order(d)).toEqual([])
    await press(d, add(d))
    expect(order(d)).toEqual(['b2'])
    await d.confirm()
    expect(d.onConfirm.mock.calls[0][0]).toMatchObject({ accountIds: ['b1', 'b2'], roll: true, continueFrom: { entryId: 'a1:s1' } })
  })

  it('shows them for an agent’s conversation continued on an account too', async () => {
    world.loggedIn = new Set(['a1', 'a2'])
    world.reviewers = [agy]
    const d = await open(agentEntry, { accounts: [a1, a2] })
    await d.pick({ kind: 'account', id: 'a2' })
    await press(d, add(d))
    expect(order(d)).toEqual(['a1'])
    await d.confirm()
    expect(d.onConfirm.mock.calls[0][0]).toMatchObject({ accountIds: ['a2', 'a1'], roll: true, continueFrom: { entryId: 'agent:antigravity:c1' } })
  })

  it('has none for an agent, which does not roll', async () => {
    world.loggedIn = new Set(['a1', 'a2'])
    world.reviewers = [agy]
    const d = await open(claudeEntry, { accounts: [a1, a2] })
    await press(d, add(d))
    await d.pick({ kind: 'agent', id: agy.id })
    expect(order(d)).toEqual([])
    expect(add(d)).toBeUndefined()
    // Its one slot is New Session's agent form's
    expect(d.html()).toContain('<div class="account-slot single"><span class="slot-label">session.new.accountSlotPrimary</span>')
    const g = await open(agentEntry, { accounts: [a1, a2] })
    expect(add(g)).toBeUndefined()
  })
})

describe('세션 이어하기 with other kinds', () => {
  it('lists them after the entry’s own kind, in the group form New Session uses', async () => {
    world.loggedIn = new Set(['a1', 'b1'])
    world.reviewers = [agy, oc, { ...oc, id: 'ext_0000000c', name: 'Hidden OC', hidden: true }, { id: 'ext_0000000d', name: 'Mine', command: 'mine', args: [] }]
    const d = await open(claudeEntry, { accounts: [a1, b1] })
    const p = d.picker()!
    const groups = p.props.groups as { kind: string; items: { pick: { id: string }; name: string }[] }[]
    expect(groups.map((g) => [g.kind, g.items.map((i) => i.pick.id)])).toEqual([['claude', ['a1']], ['codex', ['b1']], ['antigravity', [agy.id]], ['opencode', [oc.id]]])
    expect(groups[0].items[0].name).toBe('Worksession.resume.originalAccountSuffix')
    expect(p.props.value).toEqual({ kind: 'account', id: 'a1' })
    // The same kind is still the one picked: no hint, today's confirm
    expect(d.html()).not.toContain('session.resume.otherAgent')
    expect(d.html()).not.toMatch(/\bCLI\b/)
  })

  it('never picks another kind by itself: the entry’s own kind with nothing to offer leaves the list unpicked', async () => {
    world.loggedIn = new Set(['b1'])
    const d = await open(claudeEntry, { accounts: [a1, b1] })
    expect(d.picker()!.props.value).toBeNull()
    expect(d.confirmDisabled()).toBe(true)
    world.loggedIn = new Set(['a1'])
    world.reviewers = []
    const g = await open(agentEntry, { accounts: [a1] })
    expect(g.picker()!.props.value).toBeNull()
    expect(g.html()).not.toContain('history.agent.none')
    expect(g.confirmDisabled()).toBe(true)
  })

  it('offers the limit row for another agent’s conversation continued in an Antigravity terminal, not in OpenCode or in 대화', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [agy, oc]
    const d = await open(claudeEntry, { accounts: [a1] })
    expect(d.html()).not.toContain('session.new.previewMark')
    await d.pick({ kind: 'agent', id: agy.id })
    expect(d.html()).toContain(LIMIT_ROW)
    await d.pick({ kind: 'agent', id: oc.id })
    expect(d.html()).not.toContain('session.new.previewMark')
  })

  // Ruling 7: picking the other kind is the consent; the hint says what goes over, rolling and the profile go for an agent
  it('says what goes over once another kind is picked, and hides 롤링 and 프로필 for an agent', async () => {
    world.loggedIn = new Set(['a1', 'b1'])
    world.reviewers = [agy]
    world.profile = 'p1'
    profiles.current = [{ id: 'p1', name: 'Reviewer' }]
    const d = await open(claudeEntry, { accounts: [a1, b1] })
    expect(d.html()).toContain('<p class="modal-hint">agentProfiles.resumeAs {&quot;name&quot;:&quot;Reviewer&quot;}</p>')
    expect(d.html()).not.toContain('session.new.bypassPermissions')
    await d.pick({ kind: 'agent', id: agy.id })
    const html = d.html()
    expect(html).toContain(hint('Antigravity'))
    // Claude's own row is gone for an agent; Antigravity's terminal offers its preview row in its place (D9.1)
    expect(html).not.toContain('session.new.rollLabel</label>')
    expect(html).toContain(LIMIT_ROW)
    expect(html).not.toContain('agentProfiles.resumeAs')
    expect(html).toContain('session.new.bypassPermissions')
    expect(html).not.toContain('session.resume.crossAccountHint')
    // Codex: rolling stays (an account's), the Claude conversation's profile does not go to another provider's account
    await d.pick({ kind: 'account', id: 'b1' })
    expect(d.html()).toContain(hint('Codex'))
    expect(d.html()).toContain('session.new.rollLabel')
    expect(d.html()).not.toContain('agentProfiles.resumeAs')
    // Back on its own kind: the window as it was
    await d.pick({ kind: 'account', id: 'a1' })
    expect(d.html()).not.toContain('session.resume.otherAgent')
    expect(d.html()).toContain('agentProfiles.resumeAs')
  })

  it('offers 대화 only where the target can start one', async () => {
    world.loggedIn = new Set(['a1', 'b1'])
    world.reviewers = [agy]
    // The Host runs no Claude/Codex chat, and holds agent sessions
    availability.current = { hostOk: false, reason: 'host', enabled: false, checking: false }
    const d = await open(claudeEntry, { accounts: [a1, b1], agentSessions: true })
    expect(d.chatDisabled()).toBe(true)
    expect(d.html()).toContain('session.new.kindHostOld')
    await d.pick({ kind: 'agent', id: agy.id })
    expect(d.chatDisabled()).toBe(false)
    expect(d.html()).not.toContain('session.new.kindHostOld')
    await d.pick({ kind: 'account', id: 'b1' })
    expect(d.chatDisabled()).toBe(true)
    // A Host without agent sessions: the agent's 대화 is not offered, and a seeded 대화 falls back to 터미널
    availability.current = { hostOk: true, reason: null, enabled: true, checking: false }
    const g = await open(claudeEntry, { accounts: [a1, b1], agentSessions: false, kind: 'chat' })
    expect(g.chatDisabled()).toBe(false)
    await g.pick({ kind: 'agent', id: agy.id })
    expect(g.chatDisabled()).toBe(true)
    expect(g.html()).toContain('session.new.kindHostOld')
    expect(g.html()).toContain('<button type="button" class="segmented active">session.kind.terminal</button>')
  })

  it('continues on a Codex account through the spawn’s continue memo, with no resume', async () => {
    world.loggedIn = new Set(['a1', 'b1'])
    const d = await open(claudeEntry, { accounts: [a1, b1] })
    await d.pick({ kind: 'account', id: 'b1' })
    await d.confirm()
    expect(d.onConfirm).toHaveBeenCalledTimes(1)
    const opts = d.onConfirm.mock.calls[0][0]
    expect(opts).toMatchObject({ accountIds: ['b1'], kind: 'terminal', roll: false, slackNotify: false, bypassPermissions: false, continueFrom: { entryId: 'a1:s1' } })
    expect(opts).not.toHaveProperty('agentProfileId')
    expect(api.history.continueBrief).not.toHaveBeenCalled()
  })

  it('continues an agent’s conversation on a Claude account the same way', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [agy]
    const d = await open(agentEntry, { accounts: [a1] })
    await d.pick({ kind: 'account', id: 'a1' })
    expect(d.html()).toContain(hint('Claude'))
    expect(d.html()).toContain('session.new.rollLabel')
    await d.confirm()
    expect(d.onConfirm.mock.calls[0][0]).toMatchObject({ accountIds: ['a1'], kind: 'terminal', continueFrom: { entryId: 'agent:antigravity:c1' } })
    expect(api.orch.command).not.toHaveBeenCalled()
  })

  // Ruling 8: a terminal agent gets the memo's one-line pointer as its first prompt
  it('starts an agent terminal with the memo’s pointer as its first prompt', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [agy]
    world.host = { status: 200, body: AGT_ROW }
    const d = await open(claudeEntry, { accounts: [a1] })
    await d.pick({ kind: 'agent', id: agy.id })
    await d.confirm()
    expect(api.history.continueBrief).toHaveBeenCalledWith('a1:s1', 'D:/work/astera')
    expect(api.orch.command).toHaveBeenCalledWith('D:/work/astera', 'sessions-create', { agent: agy.id, kind: 'terminal', cwd: 'D:/work/astera', bypassPermissions: false, firstPrompt: 'PTR' })
    expect(d.onOpenAgentTerminal).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'agt_0123456789ab', route: 'D:/work/astera' }))
    expect(d.onConfirm).not.toHaveBeenCalled()
  })

  // Ruling 8: a chat target gets the memo's text
  it('starts an agent chat with the memo’s text as its first prompt', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [oc]
    world.host = { status: 200, body: ACP_ROW }
    const d = await open(claudeEntry, { accounts: [a1] })
    await d.pick({ kind: 'agent', id: oc.id })
    await d.kind('session.kind.chat')
    await d.confirm()
    expect(api.orch.command).toHaveBeenCalledWith('D:/work/astera', 'sessions-create', { agent: oc.id, cwd: 'D:/work/astera', prompt: 'MEMO', bypassPermissions: false })
    expect(d.onOpenAgentSession).toHaveBeenCalledWith(expect.objectContaining({ id: 'acp_0123456789ab', route: 'D:/work/astera' }))
  })

  it('continues an agent’s conversation in the other agent', async () => {
    world.reviewers = [agy, oc]
    world.host = { status: 200, body: { ...AGT_ROW, agent: { id: 'opencode', instanceId: oc.id, name: 'OpenCode', adapter: 'pty' } } }
    const d = await open(agentEntry, { accounts: [] })
    expect((d.picker()!.props.groups as { kind: string }[]).map((g) => g.kind)).toEqual(['antigravity', 'opencode'])
    await d.pick({ kind: 'agent', id: oc.id })
    expect(d.html()).toContain(hint('OpenCode'))
    await d.confirm()
    expect(api.history.continueBrief).toHaveBeenCalledWith('agent:antigravity:c1', 'D:/work/astera')
    expect(api.orch.command).toHaveBeenCalledWith('D:/work/astera', 'sessions-create', { agent: oc.id, kind: 'terminal', cwd: 'D:/work/astera', bypassPermissions: false, firstPrompt: 'PTR' })
  })

  // Ruling 7: nothing readable, nothing started, said in the window's refusal line, and the confirm held
  it('says there is nothing to carry and starts nothing', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [agy]
    world.brief = { error: 'NO_CONVERSATION' }
    const d = await open(claudeEntry, { accounts: [a1] })
    await d.pick({ kind: 'agent', id: agy.id })
    await d.confirm()
    expect(d.html()).toContain('<p class="warn">session.resume.nothingToCarry</p>')
    expect(api.orch.command).not.toHaveBeenCalled()
    expect(d.onOpenAgentTerminal).not.toHaveBeenCalled()
    expect(d.confirmDisabled()).toBe(true)
    // A row the history no longer has
    world.brief = { error: 'NOT_FOUND' }
    const g = await open(claudeEntry, { accounts: [a1] })
    await g.pick({ kind: 'agent', id: agy.id })
    await g.confirm()
    expect(g.html()).toContain('<p class="warn">session.resume.entryGone</p>')
    expect(api.orch.command).not.toHaveBeenCalled()
    // Task 5 fix round 2: a row whose kind (Claude's or Codex's) is not known, never said as one the history lost
    world.brief = { error: 'PROVIDER_UNKNOWN' }
    const u = await open(claudeEntry, { accounts: [a1] })
    await u.pick({ kind: 'agent', id: agy.id })
    await u.confirm()
    expect(u.html()).toContain('<p class="warn">session.resume.providerUnknown</p>')
    expect(u.html()).not.toContain('session.resume.entryGone')
    expect(api.orch.command).not.toHaveBeenCalled()
    expect(u.confirmDisabled()).toBe(true)
  })

  it('says an agent’s refusal in the window as its own start does', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [agy]
    world.host = { status: 424, body: { error: 'x', code: 'AUTH_REQUIRED', agent: 'Google Antigravity' } }
    const d = await open(claudeEntry, { accounts: [a1] })
    await d.pick({ kind: 'agent', id: agy.id })
    await d.confirm()
    expect(d.html()).toContain('<p class="warn">session.spawn.signIn {&quot;agent&quot;:&quot;Google Antigravity&quot;}</p>')
    expect(d.confirmDisabled()).toBe(false)
  })
})

// Final review M-2: the form of the account row, the old picker or the grouped list, is decided once every read it depends
// on has answered, so the form drawn first stays while the window is open (a click under an open list never lands on
// another kind's row). A window with nothing of another kind does not wait for the start-up agent search.
describe('세션 이어하기’s account row while its reads land', () => {
  const deferred = <T>(): { promise: Promise<T>; resolve: (v: T) => void } => {
    let resolve!: (v: T) => void
    const promise = new Promise<T>((r) => (resolve = r))
    return { promise, resolve }
  }
  const NO_SEARCH = { presets: {}, commandExists: {}, searchedAt: null }
  /** What the account row shows: its loading state, the old picker's accounts, the agent's registrations (or what it says in
   *  their place), or the grouped list's rows by kind. */
  const rowOf = (all: El[]): string => {
    const grouped = all.find((e) => e.type === SessionAccountSelect)
    if (grouped) {
      const groups = grouped.props.groups as { kind: string; items: { pick: { id: string } }[] }[]
      return 'grouped ' + groups.map((g) => `${g.kind}[${g.items.map((i) => i.pick.id).join(',')}]`).join(' ')
    }
    const old = all.find((e) => e.type === AccountSelect)
    if (old) return 'old ' + (old.props.accounts as Account[]).map((a) => a.id).join(',')
    const agent = all.find((e) => e.type === AgentRegistrationSelect)
    if (agent && agent.props.notice !== null) return `agent-notice ${String(agent.props.notice)}`
    if (agent && agent.props.choices !== null) return 'agent ' + (agent.props.choices as { id: string }[]).map((c) => c.id).join(',')
    if (all.some((e) => e.type === 'span' && e.props.children === 'session.resume.noLoggedInAccounts')) return 'no accounts'
    return 'loading'
  }
  /** The dialog drawn again after each step: every form its account row took, in order, and the confirm at each draw. */
  function mount(entry: HistoryEntry, accounts: Account[]) {
    const props = {
      entry,
      cwd: entry.projectPath,
      accounts,
      ghostAccounts: [],
      defaultSessionKind: 'terminal' as const,
      tabProfileId: undefined,
      onConfirm: vi.fn(),
      onCancel: () => {},
      onOpenAgentTerminal: vi.fn(),
      agentSessions: true,
      onOpenAgentSession: vi.fn()
    }
    const forms: string[] = []
    let tree: unknown
    const note = (): string => {
      const form = rowOf(elements(tree))
      if (forms[forms.length - 1] !== form) forms.push(form)
      return form
    }
    tree = hooks.render(() => ResumeDialog(props))
    note()
    return {
      forms,
      draw: async (): Promise<string> => {
        await flush()
        tree = hooks.render(() => ResumeDialog(props))
        return note()
      },
      html: (): string => renderToStaticMarkup(tree as React.ReactElement),
      confirmDisabled: (): boolean => elements(tree).find((e) => e.type === 'button' && e.props.className === 'primary')!.props.disabled === true
    }
  }

  it('a Claude row with an Antigravity registration waits for it, then draws the grouped list: never the old picker first', async () => {
    world.loggedIn = new Set(['a1', 'a2'])
    world.reviewers = [agy]
    const search = deferred<typeof NO_SEARCH>()
    api.agentAccounts.state.mockImplementation(() => search.promise)
    const d = mount(claudeEntry, [a1, a2])
    expect(await d.draw()).toBe('loading')
    expect(await d.draw()).toBe('loading')
    // As while its login is checked: the row says so, and nothing can be confirmed
    expect(d.html()).toContain(field('<span class="check-note">session.resume.checkingLogin</span>'))
    expect(d.confirmDisabled()).toBe(true)
    search.resolve(NO_SEARCH)
    await d.draw()
    await d.draw()
    expect(d.forms).toEqual(['loading', `grouped claude[a1,a2] antigravity[${agy.id}]`])
  })

  it('a Claude row with a Codex account and an OpenCode registration draws the grouped list once, every row in it', async () => {
    world.loggedIn = new Set(['a1', 'b1'])
    world.reviewers = [oc]
    const search = deferred<typeof NO_SEARCH>()
    api.agentAccounts.state.mockImplementation(() => search.promise)
    const d = mount(claudeEntry, [a1, b1])
    await d.draw()
    await d.draw()
    search.resolve(NO_SEARCH)
    await d.draw()
    await d.draw()
    expect(d.forms).toEqual(['loading', `grouped claude[a1] codex[b1] opencode[${oc.id}]`])
  })

  it('a Claude row whose registration’s program is not there draws the old picker once the search says so, never the grouped list', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [agy]
    const search = deferred<typeof NO_SEARCH>()
    api.agentAccounts.state.mockImplementation(() => search.promise)
    const d = mount(claudeEntry, [a1])
    await d.draw()
    await d.draw()
    search.resolve({ ...NO_SEARCH, commandExists: { [agy.id]: false } })
    await d.draw()
    await d.draw()
    expect(d.forms).toEqual(['loading', 'old a1'])
  })

  it('a Claude window with nothing of another kind is drawn at once, as before: the agent search is not waited for', async () => {
    world.loggedIn = new Set(['a1', 'a2'])
    // A hidden Antigravity registration and an agent that continues nothing are not another kind's rows
    world.reviewers = [{ ...agy, hidden: true }, { id: 'ext_0000000d', name: 'Mine', command: 'mine', args: [] }]
    // The start-up agent search never ends
    api.agentAccounts.state.mockImplementation(() => new Promise(() => {}))
    const d = mount(claudeEntry, [a1, a2])
    await d.draw()
    await d.draw()
    expect(d.forms).toEqual(['loading', 'old a1,a2'])
    const accountSelect = renderToStaticMarkup(
      createElement(AccountSelect, { accounts: [a1, a2], value: 'a1', onChange: () => {}, suffixOf: (a: Account) => (a.id === 'a1' ? 'session.resume.originalAccountSuffix' : null) })
    )
    expect(d.html()).toBe(HEAD + KINDS + ROWS + field(slot1(accountSelect) + ADD) + ROLL + TAIL)
    expect(api.agentAccounts.state).not.toHaveBeenCalled()
  })

  it('a Claude row whose registrations cannot be read is the window as before', async () => {
    world.loggedIn = new Set(['a1'])
    api.settings.getReviewerSettings.mockImplementation(() => Promise.reject(new Error('settings unreadable')))
    const d = mount(claudeEntry, [a1])
    await d.draw()
    await d.draw()
    expect(d.forms).toEqual(['loading', 'old a1'])
  })

  it('an agent row whose login check lands after its registrations draws nothing until both are read, then the grouped list', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [agy]
    const login = deferred<boolean>()
    api.accounts.loginStatus.mockImplementation(() => login.promise)
    const d = mount(agentEntry, [a1])
    expect(await d.draw()).toBe('loading')
    expect(await d.draw()).toBe('loading')
    // Nothing to confirm on while the row is drawn empty
    expect(d.confirmDisabled()).toBe(true)
    login.resolve(true)
    await d.draw()
    await d.draw()
    expect(d.forms).toEqual(['loading', `grouped antigravity[${agy.id}] claude[a1]`])
  })

  it('an agent row with only its own kind is drawn as before once both reads are in, and a failed login check does not hold it', async () => {
    world.reviewers = [agy]
    api.accounts.loginStatus.mockImplementation(() => Promise.reject(new Error('login check failed')))
    const d = mount(agentEntry, [a1])
    await d.draw()
    await d.draw()
    expect(d.forms).toEqual(['loading', `agent ${agy.id}`])
    const regSelect = renderToStaticMarkup(
      createElement(AgentRegistrationSelect, { kind: 'antigravity', choices: [{ id: agy.id, name: 'Antigravity', missing: false }], value: agy.id, onChange: () => {}, notice: null, disabled: false })
    )
    expect(d.html()).toBe(HEAD + KINDS + ROWS + field(regSelect) + LIMIT_ROW + TAIL)
  })

  it('an agent row whose registrations cannot be read says so in place of the list, as before, once the login check is in', async () => {
    const login = deferred<boolean>()
    api.accounts.loginStatus.mockImplementation(() => login.promise)
    api.agentAccounts.state.mockImplementation(async () => NO_SEARCH)
    api.settings.getReviewerSettings.mockImplementation(() => Promise.reject(new Error('settings unreadable')))
    const d = mount(agentEntry, [a1])
    await d.draw()
    await d.draw()
    login.resolve(false)
    await d.draw()
    await d.draw()
    expect(d.forms).toHaveLength(2)
    expect(d.forms[0]).toBe('loading')
    expect(d.forms[1]).toMatch(/^agent-notice history\.agent\.loadFailed /)
  })
})

describe('세션 이어하기 wiring to the spawn', () => {
  const source = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8')
  it('sends a continue on a Claude/Codex account as a spawn with continueFrom and no resume', () => {
    const app = source('../App.tsx')
    const resume = app.slice(app.indexOf('const resumeFromHistory = ('), app.indexOf('// 마지막으로 활성이었던 세션'))
    const cont = resume.slice(resume.indexOf('if (opts.continueFrom !== undefined) {'), resume.indexOf('return\n', resume.indexOf('if (opts.continueFrom !== undefined) {')))
    expect(cont).toContain('continueFrom: opts.continueFrom')
    for (const gone of ['resumeTranscriptPath', 'resumeSessionId', 'resumeThreadId']) expect(cont).not.toContain(gone)
    const spawn = app.slice(app.indexOf('const spawn = async (opts: {'), app.indexOf('const notice = spawnNotice({'))
    expect(spawn).toContain('continueFrom?: { entryId: string }')
    expect(spawn).toContain("...(opts.continueFrom !== undefined ? { continueFrom: opts.continueFrom } : {})")
    const history = source('./HistoryBrowser.tsx')
    expect(history).toContain('continueFrom?: { entryId: string }')
  })
})

// Every new word in the four languages, in plain words, never 'CLI'
describe('the words', () => {
  it('has the continue keys in en, ko, ja and es', async () => {
    const { CATALOGS } = await import('../../../core/i18n')
    for (const key of ['session.resume.otherAgent', 'session.resume.nothingToCarry', 'session.resume.entryGone', 'session.resume.pointerMangled', 'session.resume.providerUnknown'] as const) {
      for (const lang of ['en', 'ko', 'ja', 'es'] as const) {
        const words = CATALOGS[lang].messages[key]
        expect(words, `${lang}:${key}`).toBeTruthy()
        expect(words, `${lang}:${key}`).not.toMatch(/\bCLI\b/)
      }
    }
    expect(CATALOGS.ko.messages['session.resume.otherAgent']).toBe('{agent}로 새로 시작합니다. 작업, 바뀐 파일, 미완료, 최근 대화 요약만 넘깁니다.')
    expect(CATALOGS.ko.messages['session.resume.nothingToCarry']).toBe('이어 갈 대화 내용이 없습니다')
    expect(CATALOGS.ko.messages['session.resume.providerUnknown']).toBe('이 대화가 Claude 대화인지 Codex 대화인지 알 수 없어서 아무것도 시작하지 않았습니다.')
  })
})


// Release step 9 Task 4, fix round 1: the choice is the window's for one target only, and it is what the start sends
describe('세션 이어하기’s Antigravity limit row', () => {
  const sessionsCreate = (): Record<string, unknown>[] =>
    (api.orch.command.mock.calls as unknown as [string, string, Record<string, unknown>][]).filter((c) => c[1] === 'sessions-create').map((c) => c[2])

  it('starts unticked again once the pick or the kind changes', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [agy, oc]
    const d = await open(claudeEntry, { accounts: [a1] })
    await d.pick({ kind: 'agent', id: agy.id })
    await d.tickLimit('go on')
    expect(d.html()).toContain('checked=""/>session.new.rollLabel<span class="check-note">')
    expect(d.html()).toContain('value="go on"')
    await d.pick({ kind: 'agent', id: oc.id })
    expect(d.limit()).toBeUndefined()
    await d.pick({ kind: 'agent', id: agy.id })
    expect(d.html()).toContain(LIMIT_ROW)
    expect(d.html()).not.toContain('value="go on"')
    // 대화 and back
    await d.tickLimit('again')
    await d.kind('session.kind.chat')
    expect(d.limit()).toBeUndefined()
    await d.kind('session.kind.terminal')
    expect(d.html()).toContain(LIMIT_ROW)
    expect(d.html()).not.toContain('value="again"')
  })

  it('sends limitResume with the typed text for the entry’s own Antigravity conversation when ticked, none when unticked', async () => {
    world.reviewers = [agy]
    const ticked = await open(agentEntry, { accounts: [a1] })
    await ticked.tickLimit('go on')
    await ticked.confirm()
    expect(sessionsCreate()).toHaveLength(1)
    expect(sessionsCreate()[0]).toMatchObject({ conversation: 'c1', limitResume: { prompt: 'go on' } })
    api.orch.command.mockClear()
    hooks.reset()
    const plain = await open(agentEntry, { accounts: [a1] })
    await plain.confirm()
    expect(sessionsCreate()).toHaveLength(1)
    expect(sessionsCreate()[0]).not.toHaveProperty('limitResume')
  })

  it('sends a blank text as {} and, from another agent’s conversation, only to an Antigravity terminal', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [agy, oc]
    const d = await open(claudeEntry, { accounts: [a1] })
    await d.pick({ kind: 'agent', id: agy.id })
    await d.tickLimit('   ')
    await d.confirm()
    expect(sessionsCreate()[0]).toMatchObject({ firstPrompt: 'PTR', limitResume: {} })
    api.orch.command.mockClear()
    hooks.reset()
    // ticked for Antigravity, then OpenCode picked: nothing goes along
    const e = await open(claudeEntry, { accounts: [a1] })
    await e.pick({ kind: 'agent', id: agy.id })
    await e.tickLimit('go on')
    await e.pick({ kind: 'agent', id: oc.id })
    world.host = { status: 200, body: ACP_ROW }
    await e.confirm()
    expect(sessionsCreate()).toHaveLength(1)
    expect(sessionsCreate()[0]).not.toHaveProperty('limitResume')
  })

  it('draws the row as Claude’s own ticked row, apart from the preview mark', async () => {
    world.loggedIn = new Set(['a1'])
    world.reviewers = [agy]
    const claude = await open(claudeEntry, { accounts: [a1] })
    await claude.tickRoll()
    const block = (html: string): string => {
      const m = html.match(/<label class="row check-small"><input type="checkbox" checked=""\/>session\.new\.rollLabel.*?session\.new\.rollPromptHint<\/span><\/div>/)
      if (!m) throw new Error('no ticked row')
      return m[0]
    }
    const claudeRow = block(claude.html())
    expect(claudeRow).toContain('class="roll-prompt-input"')
    expect(claudeRow).toContain('maxLength="500"')
    const agyRow = renderToStaticMarkup(createElement(LimitResumeRow, { on: true, onOn: () => {}, prompt: '', onPrompt: () => {} }))
    expect(agyRow.replace('<span class="check-note">session.new.previewMark</span>', '')).toBe(claudeRow)
  })
})
