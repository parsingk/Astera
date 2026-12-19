// Settings › 에이전트 목록 (agents screen design 4.1): every agent Astera knows, from the Host's rows, with its state and
// next step. The registration actions are useAgentRegistrations's (mocked here, as the hook has its own suite through
// ReviewerSettings), the native install is useCliInstall's. This suite has no DOM, so the tab is called as a function with
// a stand-in for React's hooks, as ReviewerSettings.trust.test.ts does.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type React from 'react'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { LANGS, t as translate, type Lang } from '../../../core/i18n'
import type { AgentRow } from '../../../core/agents/view'
import type { AgentCheck } from '../../../core/agents/agentChecks'
import { MAX_EXTERNAL_REVIEWERS, type ExternalReviewer, type ReviewerSettings } from '../../../core/settings/externalReviewers'
import type { AgentSecretWrite, AgentStates } from '../../../core/agents/trustView'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'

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
  /** null: `t` answers the key (and its params), for the assertions; a language: the real catalog text. */
  lang: null as string | null,
  regs: {} as Record<string, unknown>,
  cli: {} as Record<string, unknown>,
  onInstalled: null as ((installed: { claude: boolean; codex: boolean }) => void) | null,
  toastError: vi.fn<(m: string) => void>(),
  toastInfo: vi.fn<(m: string) => void>()
}))

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: hooks.useState, useEffect: hooks.useEffect, useRef: hooks.useRef }
})
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: mocks.lang ?? 'en',
    t: (key: string, p?: Record<string, unknown>): string =>
      mocks.lang !== null ? translate(mocks.lang as Lang, key as never, p as never) : p ? `${key} ${JSON.stringify(p)}` : key
  })
}))
vi.mock('../hooks/useAgentRegistrations', () => ({ useAgentRegistrations: () => mocks.regs }))
vi.mock('../hooks/useCliInstall', () => ({
  useCliInstall: (onInstalled: (installed: { claude: boolean; codex: boolean }) => void) => {
    mocks.onInstalled = onInstalled
    return mocks.cli
  }
}))
vi.mock('../lib/toast', () => ({ toast: { error: mocks.toastError, info: mocks.toastInfo } }))
// The list of declared agents as this window holds it, read on each draw (useSyncExternalStore needs React's renderer)
vi.mock('../lib/pluginRows', async () => {
  const d = await import('../../../core/agents/declared')
  return { useDeclaredAgentList: () => d.declaredAgents() }
})

const { AgentListSettings } = await import('./AgentListSettings')
const { AgentDetailsDialog } = await import('./AgentDetailsDialog')
const { AgentBadge, ProviderBadge } = await import('./ProviderBadge')

type El = React.ReactElement<Record<string, unknown>>
function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}
const kids = (el: El): El[] =>
  (Array.isArray(el.props.children) ? (el.props.children as unknown[]).flat() : [el.props.children]).filter((k): k is El => k !== null && typeof k === 'object')
function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object' || !('props' in node)) return ''
  return textOf((node as El).props.children)
}

const BIN = path.join(os.tmpdir(), 'astera-agent-list-bin')
const AT = '2026-12-14T03:04:00.000Z'
const pad = (n: number): string => String(n).padStart(2, '0')
const hhmm = (iso: string): string => `${pad(new Date(iso).getHours())}:${pad(new Date(iso).getMinutes())}`
const unverified = (): AgentRow['roles'] => ({
  interactive: { role: 'interactive', eligible: false, status: 'unverified' },
  coordinator: { role: 'coordinator', eligible: false, status: 'unverified' },
  worker: { role: 'worker', eligible: false, status: 'unverified' },
  reviewer: { role: 'reviewer', eligible: false, status: 'unverified' }
})
const supported = (): AgentRow['roles'] => ({
  interactive: { role: 'interactive', eligible: true, status: 'supported' },
  coordinator: { role: 'coordinator', eligible: true, status: 'supported' },
  worker: { role: 'worker', eligible: true, status: 'supported' },
  reviewer: { role: 'reviewer', eligible: true, status: 'supported' }
})
const check = (over: Partial<AgentCheck>): AgentCheck => ({ at: AT, ok: true, kind: 'ok', contentHash: 'h', ...over })

const AGY: ExternalReviewer = { id: 'ext_0000000a', name: 'Antigravity (work)', command: path.join(BIN, 'agy.exe'), args: ['acp'], preset: 'antigravity' }
const OPC1: ExternalReviewer = { id: 'ext_0000000b', name: 'OpenCode', command: path.join(BIN, 'opencode.cmd'), args: ['acp'], preset: 'opencode' }
const OPC2: ExternalReviewer = { id: 'ext_0000000c', name: 'OpenCode (fast)', command: path.join(BIN, 'opencode.cmd'), args: ['acp', '--fast'], preset: 'opencode' }
const GEM: ExternalReviewer = { id: 'ext_0000000d', name: 'Gemini CLI', command: path.join(BIN, 'gemini.cmd'), args: ['--acp'], preset: 'gemini' }
const MINE: ExternalReviewer = { id: 'ext_0000000e', name: 'Mine', command: path.join(BIN, 'mine.exe'), args: ['--acp'] }
const ext = (r: ExternalReviewer, over: Record<string, unknown>): AgentRow['instances'][number] => ({
  kind: 'external',
  id: r.id,
  name: r.name,
  command: r.command,
  args: r.args,
  ...(r.preset !== undefined ? { preset: r.preset } : {}),
  env: [],
  found: true,
  ...over
}) as AgentRow['instances'][number]

/** The Host's rows in catalog order, then a custom one, as agents-list answers them. */
const ROWS: AgentRow[] = [
  { agentId: 'claude', name: 'Claude Code', kind: 'native', stage: 'stable', source: 'builtin', roles: supported(), state: 'accounts', found: true, path: path.join(BIN, 'claude.exe'),
    instances: [{ kind: 'account', provider: 'claude', accountIds: ['a1', 'a2'] }] },
  { agentId: 'codex', name: 'Codex', kind: 'native', stage: 'stable', source: 'builtin', roles: supported(), state: 'not-installed', found: false, instances: [] },
  { agentId: 'google-antigravity', name: 'Google Antigravity', kind: 'acp', stage: 'stable', source: 'builtin', roles: unverified(), state: 'sign-in', found: true, path: AGY.command,
    install: { docs: 'https://antigravity.google/docs/cli/install', command: 'irm https://antigravity.google/cli/install.ps1 | iex' },
    instances: [ext(AGY, { trusted: true, state: 'sign-in', lastCheck: check({ ok: false, kind: 'sign-in', code: 'AUTH_REQUIRED', message: 'Sign in with agy first' }) })] },
  { agentId: 'deepseek-harness', name: 'DeepSeek Harness', kind: 'acp', stage: 'preview', source: 'builtin', roles: unverified(), state: 'found', found: true, path: path.join(BIN, 'dsh.cmd'), instances: [] },
  { agentId: 'opencode', name: 'OpenCode', kind: 'acp', stage: 'stable', source: 'builtin', roles: unverified(), state: 'ready', found: true, path: OPC1.command,
    install: { docs: 'https://opencode.ai/docs', command: 'npm install -g opencode-ai' },
    instances: [ext(OPC1, { trusted: true, state: 'ready', lastCheck: check({ version: '1.19.6' }) }), ext(OPC2, { trusted: false, state: 'untrusted' })] },
  { agentId: 'gemini-cli', name: 'Gemini CLI', kind: 'acp', stage: 'legacy', source: 'builtin', roles: unverified(), state: 'sign-in', found: true, path: GEM.command,
    install: { docs: 'https://github.com/google-gemini/gemini-cli', command: 'npm install -g @google/gemini-cli' },
    instances: [ext(GEM, { trusted: true, state: 'sign-in', lastCheck: check({ ok: false, kind: 'sign-in', message: 'Run gemini to sign in' }) })] },
  { agentId: 'github-copilot-cli', name: 'GitHub Copilot CLI', kind: 'acp', stage: 'preview', source: 'builtin', roles: unverified(), state: 'not-installed', found: false,
    install: { docs: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/install-copilot-cli', command: 'npm install -g @github/copilot' }, instances: [] },
  { agentId: 'custom.ext_0000000e', name: 'Mine', kind: 'acp', stage: 'preview', source: 'custom', roles: unverified(), state: 'trust-unavailable', found: true, path: MINE.command,
    instances: [ext(MINE, { state: 'trust-unavailable' })] }
]
const REGS: ReviewerSettings = { reviewers: [AGY, OPC1, OPC2, GEM, MINE], reviewBy: null }

let rows: AgentRow[]
let readFails = false
const api = {
  agentList: {
    read: vi.fn(async () => (readFails ? { ok: false as const, error: 'the Host did not answer' } : { ok: true as const, rows }))
  },
  agentAccounts: {
    refresh: vi.fn(async () => ({ presets: {}, commandExists: {}, searchedAt: AT })),
    state: vi.fn(async () => ({ presets: {}, commandExists: {}, searchedAt: AT })),
    remove: vi.fn(async (_id: string, _logout: boolean): Promise<{ ok: boolean; titles: string[] }> => ({ ok: true, titles: [] }))
  },
  settings: {
    registerDeclaredAgent: vi.fn(async (_key: string): Promise<{ ok: true; id: string } | { ok: false; message: { key: string; params?: Record<string, string> } }> => ({ ok: true, id: 'ext_000000aa' }))
  },
  system: { openExternal: vi.fn(async (_url: string) => {}), relaunch: vi.fn(async () => {}) },
  clipboard: { writeText: vi.fn((_text: string) => {}) },
  platform: 'win32',
  arch: 'x64' as string | undefined
}
const writeText = vi.fn(async (_text: string) => {})
const regs = {
  settings: REGS as ReviewerSettings | null,
  states: { trusted: [AGY.id, OPC1.id, GEM.id], stored: {} } as AgentStates | null,
  confirmRow: vi.fn(async (_r: ExternalReviewer) => {}),
  saveDetails: vi.fn(async (_n: ExternalReviewer, _s: AgentSecretWrite[], _c: boolean) => true),
  test: vi.fn(async (_id: string, _name: string) => {}),
  testing: {} as Record<string, true>,
  results: {} as Record<string, { ok: boolean; text: string }>,
  register: vi.fn(async (_r: Omit<ExternalReviewer, 'id'>) => 'saved' as 'saved' | 'cancelled' | 'limit' | 'invalid'),
  reload: vi.fn()
}
const cli = {
  phase: { state: 'idle' } as Record<string, unknown>,
  log: '',
  logOpen: false,
  setLogOpen: vi.fn(),
  logRef: { current: null },
  install: vi.fn((_cli: string) => {})
}
const props = { onOpenAccounts: vi.fn(), onAddCustom: vi.fn(), onOpenTerminal: vi.fn((_id: string) => {}), onOpenPlugins: vi.fn() }

const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
const draw = (): unknown => hooks.render(() => AgentListSettings(props))
async function shown(r: AgentRow[] = ROWS): Promise<unknown> {
  rows = r
  draw()
  await settle()
  return draw()
}
const listOf = (tree: unknown): El | undefined => elements(tree).find((e) => e.props.className === 'agent-list-rows')
/** Every line of the list: an agent's row, and under a row with several registrations one indented line for each. */
const linesOf = (tree: unknown): El[] => kids(listOf(tree)!)
const nameOf = (line: El): El => elements(line.props.children).find((e) => String(e.props.className ?? '').includes('agent-list-name'))!
const lineOf = (tree: unknown, name: string): El => {
  const l = linesOf(tree).find((x) => textOf(nameOf(x)) === name)
  if (l === undefined) throw new Error(`no line ${name}`)
  return l
}
const isSub = (line: El): boolean => String(line.props.className).includes('agent-list-sub')
const buttonsOf = (el: El): El[] => elements(el.props.children).filter((e) => e.type === 'button')
/** A button's words, or an icon button's name. */
const labelOf = (b: El): string => textOf(b) || String(b.props['aria-label'] ?? '')
const EXPAND = 'plugin-icon-btn agent-list-expand'
/** The line's action buttons (what its actions span holds), but the chevron that opens its details. */
const actionsOf = (line: El): string[] =>
  buttonsOf(elements(line.props.children).find((k) => k.props.className === 'agent-list-actions') ?? ({ props: {} } as El))
    .filter((b) => b.props.className !== EXPAND)
    .map(labelOf)
const chipOf = (line: El): El => elements(line.props.children).find((k) => String(k.props.className ?? '').startsWith('plugin-status'))!
const stateOf = (line: El): string => textOf(chipOf(line))
const press = async (el: El, label: string): Promise<unknown> => {
  const b = buttonsOf(el).find((x) => labelOf(x) === label)
  if (b === undefined) throw new Error(`no ${label} button`)
  ;(b.props.onClick as () => unknown)()
  await settle()
  return draw()
}
const openName = async (tree: unknown, name: string): Promise<unknown> => {
  ;(nameOf(lineOf(tree, name)).props.onClick as () => void)()
  await settle()
  return draw()
}
/** The tabs and the toolbar above the table. */
const headOf = (tree: unknown): El => elements(tree).find((e) => e.props.className === 'agent-list-top')!
const isPair = (e: El): boolean => String(e.props.className ?? '').startsWith('agent-list-pair')
const kindOf = (line: El): El => elements(line.props.children).find((k) => String(k.props.className).includes('agent-list-kind'))!

beforeEach(() => {
  hooks.reset()
  rows = ROWS
  readFails = false
  mocks.lang = null
  mocks.regs = regs
  mocks.cli = cli
  mocks.onInstalled = null
  regs.settings = REGS
  regs.testing = {}
  regs.results = {}
  cli.phase = { state: 'idle' }
  mocks.toastError.mockReset()
  mocks.toastInfo.mockReset()
  for (const f of [...Object.values(api.agentList), ...Object.values(api.agentAccounts), ...Object.values(api.settings), ...Object.values(api.system), api.clipboard.writeText, writeText, regs.confirmRow, regs.saveDetails, regs.test, regs.register, regs.reload, cli.install, ...Object.values(props)])
    f.mockClear()
  regs.register.mockImplementation(async () => 'saved')
  api.arch = 'x64'
  ;(globalThis as { window?: unknown }).window = { api }
  vi.stubGlobal('navigator', { clipboard: { writeText } })
})

describe('Settings › 에이전트 목록 rows', () => {
  it('draws the Host rows, usable first, each with its kind, state and buttons', async () => {
    const tree = await shown()
    expect(api.agentList.read).toHaveBeenCalledTimes(1)
    // Opening the tab searches nothing: only the list is read
    expect(api.agentAccounts.refresh).not.toHaveBeenCalled()
    // Final fix F7: Claude Code (accounts) and OpenCode (ready) share the first group, in the catalog's order
    expect(linesOf(tree).map((l) => textOf(nameOf(l)))).toEqual([
      'Claude Code', 'OpenCode', 'OpenCode', 'OpenCode (fast)', 'Antigravity', 'Gemini', 'Mine', 'DeepSeek Harness', 'Codex', 'GitHub Copilot'
    ])
    // DeepSeek is listed as the others are now that Astera runs it (it was left out until then); found, its accounts are added in Accounts
    expect(actionsOf(lineOf(tree, 'DeepSeek Harness'))).toEqual(['agentList.action.accounts'])
    const claude = lineOf(tree, 'Claude Code')
    expect(textOf(claude)).toContain('agentList.kind.native')
    expect(stateOf(claude)).toBe('agentList.state.accounts {"count":2}')
    expect(actionsOf(claude)).toEqual(['agentList.action.accounts'])
    const codex = lineOf(tree, 'Codex')
    expect(stateOf(codex)).toBe('agentList.state.not-installed')
    expect(actionsOf(codex)).toEqual(['agentList.action.install-native'])
    const copilot = lineOf(tree, 'GitHub Copilot')
    expect(textOf(copilot)).toContain('agentList.kind.preview')
    expect(actionsOf(copilot)).toEqual(['agentList.action.install-guide'])
    expect(textOf(lineOf(tree, 'Gemini'))).toContain('agentList.kind.legacy')
    expect(textOf(lineOf(tree, 'Mine'))).toContain('agentList.kind.custom')
    // 직접 등록, in the toolbar, opens the 검토자 add form
    const add = buttonsOf(headOf(tree)).find((b) => textOf(b) === 'agentList.add')!
    ;(add.props.onClick as () => void)()
    expect(props.onAddCustom).toHaveBeenCalledTimes(1)
  })

  it('filters by the head buttons and finds by name', async () => {
    let tree = await shown()
    const names = (t: unknown): string[] => linesOf(t).filter((l) => !isSub(l)).map((l) => textOf(nameOf(l)))
    const head = headOf(tree)
    expect(buttonsOf(head).map(textOf)).toEqual(['agentList.filter.all', 'agentList.filter.installed', 'agentList.filter.available', 'agentList.filter.plugin', 'agentList.filter.custom', 'agentList.searchAgain', 'agentList.add'])
    // One filter at a time, in the Plugins tab's tabs; all first
    expect(buttonsOf(head)[0].props.className).toBe('plugins-tab active')
    tree = await press(head, 'agentList.filter.installed')
    expect(names(tree)).toEqual(['Claude Code', 'OpenCode', 'Antigravity', 'Gemini', 'Mine', 'DeepSeek Harness'])
    expect(buttonsOf(headOf(tree))[1].props.className).toBe('plugins-tab active')
    tree = await press(headOf(tree), 'agentList.filter.available')
    expect(names(tree)).toEqual(['Codex', 'GitHub Copilot'])
    tree = await press(headOf(tree), 'agentList.filter.custom')
    expect(names(tree)).toEqual(['Mine'])
    tree = await press(headOf(tree), 'agentList.filter.all')
    const search = elements(headOf(tree).props.children).find((e) => e.type === 'input')!
    expect(search.props['aria-label']).toBe('agentList.search')
    ;(search.props.onChange as (e: unknown) => void)({ target: { value: 'copilot' } })
    expect(names(draw())).toEqual(['GitHub Copilot'])
  })

  // The approved mockup (12-20): the Plugins tab's tabs and toolbar, a head, and each line a tile with the agent's logo, its
  // name over its kind, a chip of its state coloured ready or failing, and its buttons
  it('draws the approved mockup: tabs, a toolbar, a head, each line a logo, its name over its kind, a state chip', async () => {
    const tree = await shown()
    const head = headOf(tree)
    const tabs = elements(head).filter((e) => e.props.role === 'tab')
    expect(tabs.map((b) => [b.props.className, b.props['aria-selected']])).toEqual([['plugins-tab active', true], ['plugins-tab', false], ['plugins-tab', false], ['plugins-tab', false], ['plugins-tab', false]])
    const toolbar = elements(head).find((e) => e.props.className === 'plugins-toolbar')!
    expect(elements(toolbar).some((e) => e.props.className === 'plugins-search')).toBe(true)
    expect(buttonsOf(toolbar).map((b) => [textOf(b), b.props.className])).toEqual([['agentList.searchAgain', 'plugins-add'], ['agentList.add', 'primary plugins-add']])
    expect(textOf(elements(tree).find((e) => e.props.className === 'agent-list-head'))).toBe('agentList.col.agentagentList.col.status')
    const tile = (name: string): El => kids(elements(lineOf(tree, name).props.children).find((e) => e.props.className === 'plugin-tile agent-list-tile')!)[0]
    expect([tile('Claude Code').type, tile('Claude Code').props.provider]).toEqual([ProviderBadge, 'claude'])
    expect([tile('Codex').type, tile('Codex').props.provider]).toEqual([ProviderBadge, 'codex'])
    expect([tile('Antigravity').type, tile('Antigravity').props]).toEqual([AgentBadge, { kind: 'antigravity', agentId: 'google-antigravity' }])
    expect(tile('Mine').props).toEqual({ kind: 'custom', agentId: 'custom.ext_0000000e' })
    const kind = (name: string): string => textOf(elements(lineOf(tree, name).props.children).find((e) => e.props.className === 'plugin-row-desc agent-list-kind'))
    expect(kind('Claude Code')).toBe('agentList.kind.nativeAgent')
    expect(chipOf(lineOf(tree, 'Claude Code')).props.className).toBe('plugin-status is-ready')
    expect(chipOf(lineOf(tree, 'Codex')).props.className).toBe('plugin-status')
    hooks.reset()
    const failing = await shown([{ ...ROWS[3], state: 'error' }])
    expect(chipOf(lineOf(failing, 'DeepSeek Harness')).props.className).toBe('plugin-status is-failed')
  })

  it('opens a line\u2019s details from its chevron as from its name, a long value across the line', async () => {
    let tree = await shown()
    const chevron = (): El => buttonsOf(lineOf(draw(), 'Mine')).find((b) => b.props.className === EXPAND)!
    expect([chevron().props['aria-expanded'], chevron().props['aria-label']]).toEqual([false, 'agentList.expand'])
    ;(chevron().props.onClick as () => void)()
    tree = draw()
    expect([chevron().props['aria-expanded'], chevron().props['aria-label']]).toEqual([true, 'agentList.collapse'])
    const pairs = elements(lineOf(tree, 'Mine').props.children).filter(isPair)
    const classOf = (label: string): unknown => pairs.find((e) => textOf(kids(e)[0]) === label)?.props.className
    expect(classOf('agentList.detail.os')).toBe('agent-list-pair')
    expect(classOf('agentList.detail.path')).toBe('agent-list-pair full')
    expect(classOf('agentList.detail.source')).toBe('agent-list-pair full')
    expect(elements(lineOf(tree, 'Mine').props.children).find((e) => e.type === 'dl')?.props.className).toBe('agent-list-about')
  })

  // Final fix F14: the Host answers Claude and Codex from agent-search.json, which main's start-up search writes;
  // agentAccounts.state() answers once that search is done
  it('reads the list the first time only after main’s start-up search has answered', async () => {
    let done!: () => void
    api.agentAccounts.state.mockImplementationOnce(() => new Promise((r) => (done = () => r({ presets: {}, commandExists: {}, searchedAt: AT }))))
    rows = ROWS
    draw()
    await settle()
    expect(api.agentAccounts.state).toHaveBeenCalledTimes(1)
    expect(api.agentList.read).not.toHaveBeenCalled()
    done()
    await settle()
    expect(api.agentList.read).toHaveBeenCalledTimes(1)
    expect(linesOf(draw())).toHaveLength(10)
    // A search that fails still lets the list be read: the list says what is known
    hooks.reset()
    api.agentList.read.mockClear()
    api.agentAccounts.state.mockImplementationOnce(async () => {
      throw new Error('no answer')
    })
    await shown()
    expect(api.agentList.read).toHaveBeenCalledTimes(1)
  })

  it('[다시 찾기] asks main to search again, then reads the list and the registrations again', async () => {
    const tree = await shown()
    expect(api.agentList.read).toHaveBeenCalledTimes(1)
    await press(headOf(tree), 'agentList.searchAgain')
    expect(api.agentAccounts.refresh).toHaveBeenCalledTimes(1)
    expect(api.agentList.read).toHaveBeenCalledTimes(2)
    expect(api.agentAccounts.refresh.mock.invocationCallOrder[0]).toBeLessThan(api.agentList.read.mock.invocationCallOrder[1])
    // What the search registered joins the registrations the buttons act on
    expect(regs.reload).toHaveBeenCalledTimes(1)
  })

  it('a row whose confirmations cannot be read has no [확인] and no button at all', async () => {
    const tree = await shown()
    const mine = lineOf(tree, 'Mine')
    expect(stateOf(mine)).toBe('agentList.state.trust-unavailable')
    expect(actionsOf(mine)).toEqual([])
    expect(textOf(mine)).not.toContain('agents.trust.confirm')
  })

  it('shows the read failure with [다시 시도], which reads again', async () => {
    readFails = true
    let tree = await shown()
    expect(listOf(tree)).toBeUndefined()
    expect(textOf(tree)).toContain('agentList.loadFailed')
    readFails = false
    tree = await press(elements(tree)[0], 'agentList.retry')
    expect(api.agentList.read).toHaveBeenCalledTimes(2)
    expect(textOf(tree)).not.toContain('agentList.loadFailed')
    expect(linesOf(tree)).toHaveLength(10)
  })
})

describe('Settings › 에이전트 목록 [설치 방법]', () => {
  it('opens below the row: the command with [복사], and the docs through the external opener', async () => {
    let tree = await shown()
    expect(textOf(lineOf(tree, 'GitHub Copilot'))).not.toContain('npm install -g @github/copilot')
    tree = await press(lineOf(tree, 'GitHub Copilot'), 'agentList.action.install-guide')
    const copilot = lineOf(tree, 'GitHub Copilot')
    const code = elements(copilot.props.children).find((e) => e.type === 'code')!
    expect(textOf(code)).toBe('npm install -g @github/copilot')
    await press(copilot, 'agentList.copy')
    // Final fix F12: the app's own clipboard path, as other screens copy, which leaves no promise to reject
    expect(api.clipboard.writeText).toHaveBeenCalledWith('npm install -g @github/copilot')
    expect(writeText).not.toHaveBeenCalled()
    await press(copilot, 'agentList.docs')
    expect(api.system.openExternal).toHaveBeenCalledWith('https://docs.github.com/en/copilot/how-tos/copilot-cli/install-copilot-cli')
    // Not the older agent: no legacy line
    expect(textOf(copilot)).not.toContain('agentList.legacyNotice')
    // Pressed again, it closes
    tree = await press(lineOf(tree, 'GitHub Copilot'), 'agentList.action.install-guide')
    expect(elements(lineOf(tree, 'GitHub Copilot').props.children).some((e) => e.type === 'code')).toBe(false)
  })

  it('says to use Antigravity under the older agent\u2019s name, and not again in its guide', async () => {
    const gemini: AgentRow = { ...ROWS[5], state: 'not-installed', found: false, path: undefined, instances: [] }
    let tree = await shown([gemini])
    expect(textOf(kindOf(lineOf(tree, 'Gemini')))).toBe('agentList.kind.legacy · agentList.legacyNotice')
    tree = await press(lineOf(tree, 'Gemini'), 'agentList.action.install-guide')
    expect(textOf(lineOf(tree, 'Gemini')).split('agentList.legacyNotice')).toHaveLength(2)
  })
})

describe('Settings › 에이전트 목록 registrations', () => {
  it('a row with two OpenCode registrations shows its state, then one indented line per registration with its own state and buttons', async () => {
    const tree = await shown()
    const lines = linesOf(tree)
    const at = lines.findIndex((l) => textOf(nameOf(l)) === 'OpenCode' && !isSub(l))
    const [head, first, second] = lines.slice(at, at + 3)
    expect(stateOf(head)).toBe(`agentList.state.ready {"time":"${hhmm(AT)}"}`)
    expect(actionsOf(head)).toEqual([])
    expect([isSub(first), isSub(second)]).toEqual([true, true])
    expect(textOf(nameOf(first))).toBe('OpenCode')
    expect(stateOf(first)).toBe(`agentList.state.ready {"time":"${hhmm(AT)}"}`)
    // 자세히 is the gear after the words, as in the approved mockup
    expect(actionsOf(first)).toEqual(['settings.reviewer.test', 'agents.details.open'])
    expect(textOf(nameOf(second))).toBe('OpenCode (fast)')
    expect(stateOf(second)).toBe('agentList.state.untrusted')
    expect(actionsOf(second)).toEqual(['agents.trust.confirm', 'agents.details.open'])
  })

  it('[확인] confirms the registration main holds, then reads the list again', async () => {
    const tree = await shown()
    await press(lineOf(tree, 'OpenCode (fast)'), 'agents.trust.confirm')
    expect(regs.confirmRow).toHaveBeenCalledWith(OPC2)
    expect(api.agentList.read).toHaveBeenCalledTimes(2)
    expect(regs.confirmRow.mock.invocationCallOrder[0]).toBeLessThan(api.agentList.read.mock.invocationCallOrder[1])
  })

  it('[자세히] opens the details dialog on the registration; its save is the hook’s, and the list is read again', async () => {
    regs.states = { trusted: [AGY.id], stored: { [AGY.id]: ['MY_KEY'] } }
    let tree = await shown()
    expect(elements(tree).some((e) => e.type === AgentDetailsDialog)).toBe(false)
    const gear = buttonsOf(lineOf(tree, 'Antigravity')).find((b) => b.props['aria-label'] === 'agents.details.open')!
    expect([gear.props.className, gear.props.title, textOf(gear)]).toEqual(['plugin-icon-btn', 'agents.details.open', ''])
    tree = await press(lineOf(tree, 'Antigravity'), 'agents.details.open')
    const dialog = elements(tree).find((e) => e.type === AgentDetailsDialog)!
    expect(dialog.props).toMatchObject({ registration: AGY, stored: ['MY_KEY'] })
    const saved = await (dialog.props.onSave as (n: ExternalReviewer, s: AgentSecretWrite[], c: boolean) => Promise<boolean>)(AGY, [], false)
    expect(saved).toBe(true)
    expect(regs.saveDetails).toHaveBeenCalledWith(AGY, [], false)
    await settle()
    expect(api.agentList.read).toHaveBeenCalledTimes(2)
    ;(dialog.props.onClose as () => void)()
    expect(elements(draw()).some((e) => e.type === AgentDetailsDialog)).toBe(false)
  })

  it('[터미널 열기] is offered for an Antigravity registration that needs a sign in, not for Gemini, which gets [테스트]', async () => {
    const tree = await shown()
    const agy = lineOf(tree, 'Antigravity')
    expect(stateOf(agy)).toBe('agentList.state.sign-in')
    expect(actionsOf(agy)).toEqual(['agentList.action.open-terminal', 'agents.details.open'])
    await press(agy, 'agentList.action.open-terminal')
    expect(props.onOpenTerminal).toHaveBeenCalledWith(AGY.id)
    // Nothing here starts it: the New Session dialog does, on the person's 시작
    expect(regs.test).not.toHaveBeenCalled()
    const gemini = lineOf(tree, 'Gemini')
    expect(stateOf(gemini)).toBe('agentList.state.sign-in')
    expect(actionsOf(gemini)).toEqual(['settings.reviewer.test', 'agents.details.open'])
    await press(gemini, 'settings.reviewer.test')
    expect(regs.test).toHaveBeenCalledWith(GEM.id, GEM.name)
    expect(api.agentList.read).toHaveBeenCalledTimes(2)
    expect(regs.test.mock.invocationCallOrder[0]).toBeLessThan(api.agentList.read.mock.invocationCallOrder[1])
  })

  it('a Test under way and its answer show under the line, as in 검토자', async () => {
    regs.testing = { [OPC1.id]: true }
    let tree = await shown()
    const first = lineOf(tree, 'OpenCode (fast)')
    expect(textOf(first)).not.toContain('settings.reviewer.testing')
    const testingLine = linesOf(tree).find((l) => isSub(l) && textOf(nameOf(l)) === 'OpenCode')!
    expect(textOf(testingLine)).toContain('settings.reviewer.testing')
    expect(buttonsOf(testingLine).find((b) => textOf(b) === 'settings.reviewer.test')?.props.disabled).toBe(true)
    regs.testing = {}
    regs.results = { [OPC1.id]: { ok: false, text: 'It said no' } }
    tree = draw()
    expect(textOf(linesOf(tree).find((l) => isSub(l) && textOf(nameOf(l)) === 'OpenCode')!)).toContain('It said no')
  })
})

describe('Settings › 에이전트 목록 [등록]', () => {
  const found: AgentRow = { ...ROWS[5], state: 'found', found: true, path: path.join(BIN, 'gemini.cmd'), instances: [] }

  it('registers the found program with its preset’s arguments under the screen name, then reads the list again', async () => {
    const tree = await shown([found])
    const line = lineOf(tree, 'Gemini')
    expect(stateOf(line)).toBe('agentList.state.found')
    expect(actionsOf(line)).toEqual(['agentList.action.register'])
    await press(line, 'agentList.action.register')
    expect(regs.register).toHaveBeenCalledWith({ name: 'Gemini', command: path.join(BIN, 'gemini.cmd'), args: ['--acp'], preset: 'gemini' })
    expect(api.agentList.read).toHaveBeenCalledTimes(2)
  })

  // Each is an account, added under a nickname in Settings › 계정 as a Claude one is
  it('sends a found Copilot to Settings › 계정, with no [등록]', async () => {
    const tree = await shown([{ ...ROWS[6], state: 'found', found: true, path: path.join(BIN, 'copilot.cmd') }])
    expect(actionsOf(lineOf(tree, 'GitHub Copilot'))).toEqual(['agentList.action.accounts'])
  })

  it('says the limit when no more can be registered', async () => {
    regs.register.mockImplementation(async () => 'limit')
    const tree = await shown([found])
    await press(lineOf(tree, 'Gemini'), 'agentList.action.register')
    expect(mocks.toastError).toHaveBeenCalledWith(`settings.reviewer.limit {"max":${MAX_EXTERNAL_REVIEWERS}}`)
  })

  it('offers no [등록] for an agent without a preset', async () => {
    const custom: AgentRow = { ...ROWS[7], agentId: 'custom.ext_0000000f', state: 'found', instances: [] }
    const tree = await shown([custom])
    expect(actionsOf(lineOf(tree, 'Mine'))).toEqual([])
  })
})

describe('Settings › 에이전트 목록 native agents', () => {
  it('[계정] opens Settings › 계정', async () => {
    const tree = await shown()
    await press(lineOf(tree, 'Claude Code'), 'agentList.action.accounts')
    expect(props.onOpenAccounts).toHaveBeenCalledTimes(1)
  })

  it('[설치] runs the app installer, shows its progress, and searches again once it installed', async () => {
    let tree = await shown()
    await press(lineOf(tree, 'Codex'), 'agentList.action.install-native')
    expect(cli.install).toHaveBeenCalledWith('codex')
    cli.phase = { state: 'running', cli: 'codex' }
    tree = draw()
    expect(actionsOf(lineOf(tree, 'Codex'))).toEqual(['setup.installing'])
    cli.phase = { state: 'done', cli: 'codex', ok: true, code: 0 }
    mocks.onInstalled!({ claude: true, codex: true })
    await settle()
    tree = draw()
    expect(textOf(lineOf(tree, 'Codex'))).toContain('settings.info.cliInstallDone')
    expect(api.agentAccounts.refresh).toHaveBeenCalledTimes(1)
    expect(api.agentList.read).toHaveBeenCalledTimes(2)
    cli.phase = { state: 'done', cli: 'codex', ok: false, code: 1 }
    expect(textOf(lineOf(draw(), 'Codex'))).toContain('setup.failed')
  })
})

describe('Settings › 에이전트 목록 details', () => {
  it('a name opens the read-only details, only the lines whose value is known', async () => {
    let tree = await shown()
    tree = await openName(tree, 'Antigravity')
    const lines = (name: string): string[] =>
      elements(lineOf(draw(), name).props.children).filter((e) => isPair(e)).map((e) => kids(e).map(textOf).join(' = '))
    // The approved mockup: the short values two to a line first, then the long ones a line each
    expect(lines('Antigravity')).toEqual([
      'agentList.detail.os = Windows x64',
      'agentList.detail.runtime = agentList.detail.runtimeLocal',
      'agentList.detail.mode = agentList.kind.acp',
      'agentList.detail.trust = agentList.detail.trusted',
      // Final fix F9: one line for every catalog agent (design 4.1), not a publisher's name
      'agentList.detail.billing = agentList.detail.billingProvider',
      `agentList.detail.path = ${AGY.command}`,
      'agentList.detail.source = agentList.detail.sourceBuiltin',
      // Final fix F8: the state the Test left (the row says sign in needed), not error
      `agentList.detail.lastTest = agentList.state.sign-in · ${new Date(AT).getFullYear()}-${pad(new Date(AT).getMonth() + 1)}-${pad(new Date(AT).getDate())} ${hhmm(AT)} · Sign in with agy first`
    ])
    // A custom agent: no billing, and its unknown confirmation says nothing
    tree = await openName(tree, 'Mine')
    expect(lines('Mine')).toEqual([
      'agentList.detail.os = Windows x64',
      'agentList.detail.runtime = agentList.detail.runtimeLocal',
      'agentList.detail.mode = agentList.kind.acp',
      `agentList.detail.path = ${MINE.command}`,
      'agentList.detail.source = agentList.detail.sourceCustom'
    ])
    // The line under each name, as the mockup says it
    expect(textOf(kindOf(lineOf(draw(), 'Claude Code')))).toBe('agentList.kind.nativeAgent')
    expect(textOf(kindOf(lineOf(draw(), 'DeepSeek Harness')))).toBe('agentList.kind.acp · agentList.kind.preview')
    // The version the last Test read, and the roles a native agent is supported in
    tree = await openName(tree, 'OpenCode (fast)')
    expect(lines('OpenCode (fast)')).toContain('agentList.detail.trust = agentList.state.untrusted')
    tree = await openName(tree, 'Claude Code')
    expect(lines('Claude Code')).toContain('agentList.detail.support = agentList.role.interactive, agentList.role.coordinator, agentList.role.worker, agentList.role.reviewer')
    expect(lines('Claude Code')).toContain('agentList.detail.mode = agentList.kind.native')
    expect(lines('Claude Code')).toContain('agentList.detail.billing = agentList.detail.billingProvider')
    const opencode = linesOf(draw()).find((l) => isSub(l) && textOf(nameOf(l)) === 'OpenCode')!
    ;(nameOf(opencode).props.onClick as () => void)()
    expect(textOf(linesOf(draw()).find((l) => isSub(l) && textOf(nameOf(l)) === 'OpenCode')!)).toContain('1.19.6')
    // Pressed again, it closes
    await openName(draw(), 'Antigravity')
    expect(lines('Antigravity')).toEqual([])
  })

  it('shows a chat coordinator line for an ACP row, unverified', async () => {
    const withChat = ROWS.map((r) => (r.agentId === 'google-antigravity' ? { ...r, chatCoordinator: { role: 'coordinator', eligible: true, status: 'unverified' } as AgentRow['roles']['coordinator'] } : r))
    let tree = await shown(withChat)
    tree = await openName(tree, 'Antigravity')
    const lines = elements(lineOf(draw(), 'Antigravity').props.children).filter((e) => isPair(e)).map((e) => kids(e).map(textOf).join(' = '))
    expect(lines).toContain('agentList.detail.chatCoordinator = session.pick.unverified')
  })
  it('shows no chat coordinator line for Claude or Codex', async () => {
    let tree = await shown()
    tree = await openName(tree, 'Claude Code')
    const lines = elements(lineOf(draw(), 'Claude Code').props.children).filter((e) => isPair(e)).map((e) => kids(e).map(textOf).join(' = '))
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.some((l) => l.startsWith('agentList.detail.chatCoordinator'))).toBe(false)
  })

  it('the last Test line says version too old, or ready, as the row does', async () => {
    const day = `${new Date(AT).getFullYear()}-${pad(new Date(AT).getMonth() + 1)}-${pad(new Date(AT).getDate())} ${hhmm(AT)}`
    const old: AgentRow = { ...ROWS[5], state: 'too-old', instances: [ext(GEM, { trusted: true, state: 'too-old', lastCheck: check({ ok: false, kind: 'too-old', version: '0.1.0' }) })] }
    let tree = await shown([old, ROWS[4]])
    expect(stateOf(lineOf(tree, 'Gemini'))).toBe('agentList.state.too-old')
    tree = await openName(tree, 'Gemini')
    const last = (name: string): string | undefined =>
      elements(lineOf(draw(), name).props.children)
        .filter((e) => isPair(e))
        .map((e) => kids(e).map(textOf).join(' = '))
        .find((l) => l.startsWith('agentList.detail.lastTest'))
    expect(last('Gemini')).toBe(`agentList.detail.lastTest = agentList.state.too-old · ${day}`)
    const opencode = linesOf(draw()).find((l) => isSub(l) && textOf(nameOf(l)) === 'OpenCode')!
    ;(nameOf(opencode).props.onClick as () => void)()
    expect(textOf(linesOf(draw()).find((l) => isSub(l) && textOf(nameOf(l)) === 'OpenCode')!)).toContain(`agentList.state.ready {"time":"${day}"}`)
  })

  // Ruling R14: 이 PC is the OS and the architecture; what is not known is left out, never said as unknown
  it('says the OS alone when the architecture is not known, and leaves the line out when neither is', async () => {
    const os = (): string | undefined =>
      elements(lineOf(draw(), 'Mine').props.children)
        .filter((e) => isPair(e))
        .map((e) => kids(e).map(textOf).join(' = '))
        .find((l) => l.startsWith('agentList.detail.os'))
    api.arch = undefined
    await openName(await shown(), 'Mine')
    expect(os()).toBe('agentList.detail.os = Windows')
    api.platform = ''
    expect(os()).toBeUndefined()
    api.platform = 'win32'
  })
})

// Final fix F5: layout is not checkable without a DOM, so the CSS contract is read from styles.css, as shrinkCss.test.ts does
describe('Settings › 에이전트 목록 layout', () => {
  const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8')
  const rule = (selector: string): string => {
    const at = css.indexOf(`\n${selector} {`)
    expect(at, selector).toBeGreaterThan(-1)
    return css.slice(at, css.indexOf('}', at))
  }
  const px = (body: string, prop: string): number => Number(new RegExp(`${prop}:[^;]*?(\\d+)px`).exec(body)?.[1])

  // The approved mockup (12-20, "좀 더 깔끔한 ui로"): the Plugins tab's table, each line one grid with the head's columns
  it('lines up every line\u2019s columns with the head\u2019s, a registration line under its row\u2019s', async () => {
    expect(rule('.agent-list-head, .agent-list-main')).toMatch(/display: grid;[^}]*grid-template-columns: 36px minmax\(0, 1fr\) 132px 200px/)
    // A registration line keeps the tile's place empty, so its name, state and buttons fall in the row's columns
    const tree = await shown()
    const main = (line: El): El[] => kids(kids(line).find((k) => k.props.className === 'agent-list-main')!)
    const sub = linesOf(tree).find(isSub)!
    expect(main(sub)).toHaveLength(4)
    expect(main(sub)[0].props.className).toBe('agent-list-indent')
    expect(main(lineOf(tree, 'Claude Code'))).toHaveLength(4)
  })

  it('lays a line\u2019s details out two to a line, a long value across it', () => {
    expect(rule('.agent-list-about')).toMatch(/grid-template-columns: max-content minmax\(0, 1fr\) max-content minmax\(0, 1fr\)/)
    expect(rule('.agent-list-pair')).toMatch(/display: contents/)
    expect(rule('.agent-list-pair.full dt')).toMatch(/grid-column: 1/)
    expect(rule('.agent-list-pair.full dd')).toMatch(/grid-column: 2 \/ -1/)
  })
})

describe('Settings › 에이전트 목록 texts', () => {
  // Final fix F10: English says 1 account, not 1 accounts
  it('says one account in the singular and more in the plural, in every language', async () => {
    const claude = (n: number): AgentRow => ({ ...ROWS[0], instances: [{ kind: 'account', provider: 'claude', accountIds: Array.from({ length: n }, (_, k) => `a${k}`) }] })
    const said: Record<string, [string, string]> = {}
    for (const lang of LANGS) {
      hooks.reset()
      mocks.lang = lang
      const one = stateOf(lineOf(await shown([claude(1)]), 'Claude Code'))
      hooks.reset()
      const two = stateOf(lineOf(await shown([claude(2)]), 'Claude Code'))
      said[lang] = [one, two]
    }
    expect(said.en).toEqual(['1 account', '2 accounts'])
    expect(said.es).toEqual(['1 cuenta', '2 cuentas'])
    expect(said.ko).toEqual(['계정 1개', '계정 2개'])
    expect(said.ja).toEqual(['アカウント 1 件', 'アカウント 2 件'])
  })

  it('nothing on screen says CLI, in any language, with every guide and detail open', async () => {
    // The registered Gemini row stands in for the one not installed, whose guide carries the older agent's line
    const gemini: AgentRow = { ...ROWS[5], state: 'not-installed', found: false, path: undefined, instances: [] }
    for (const lang of LANGS) {
      hooks.reset()
      mocks.lang = lang
      let tree = await shown(ROWS.map((r) => (r.agentId === 'gemini-cli' ? gemini : r)))
      for (const name of ['GitHub Copilot', 'Gemini']) tree = await press(lineOf(tree, name), translate(lang, 'agentList.action.install-guide'))
      expect(textOf(tree), lang).toContain(translate(lang, 'agentList.legacyNotice'))
      for (const l of linesOf(tree)) {
        ;(nameOf(l).props.onClick as () => void)()
        tree = draw()
      }
      const text = textOf(tree)
      expect(text, lang).toContain(translate(lang, 'agentList.add'))
      expect(text, lang).not.toMatch(/CLI/)
    }
  })
})

// Provider plugin SDK §11 and the approved mockup: a plugin's agents after the built-in ones, under the 플러그인 filter too,
// with where they come from and what they run; one whose plugin is gone stays, dimmed, saying why, with its way back
describe('Settings › 에이전트 목록 a plugin\u2019s agents', () => {
  const KEY = '@acme/mock-agents:mock'
  const SAMPLE: ExternalReviewer = { id: 'ext_00000010', name: 'Sample CLI', command: '', args: [], plugin: '@acme/gone:sample' }
  const mock = (over: Partial<AgentRow> = {}): AgentRow => ({
    agentId: KEY, name: 'Mock Agent', kind: 'plugin' as AgentRow['kind'], stage: 'preview', source: 'plugin', roles: unverified(), state: 'found', found: true, instances: [], ...over
  })
  const SAMPLE_ROW: AgentRow = {
    agentId: SAMPLE.plugin as string, name: 'Sample CLI', kind: 'plugin' as AgentRow['kind'], stage: 'preview', source: 'plugin', roles: unverified(), notice: 'the plugin that adds it is not installed',
    // As the Host answers it: the plugin's program cannot be looked for, so not there
    state: 'not-installed', found: false, instances: [ext(SAMPLE, { trusted: true, state: 'not-installed', found: false })]
  }
  beforeEach(() => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'],
      contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] }, terminal: { args: [], prompt: { args: ['{prompt}'] }, status: 'none' } }] } }] }))
  })
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))
  const lines = (name: string): string[] =>
    elements(lineOf(draw(), name).props.children).filter((e) => isPair(e)).map((e) => kids(e).map(textOf).join(' = '))

  it('lists one under 플러그인, its kind 플러그인; its details say where it comes from, how it runs, what it runs, 미검증', async () => {
    let tree = await shown([...ROWS, mock(), SAMPLE_ROW])
    tree = await press(headOf(tree), 'agentList.filter.plugin')
    expect(linesOf(tree).map((l) => textOf(nameOf(l)))).toEqual(['Mock Agent', 'Sample CLI'])
    expect(textOf(kindOf(lineOf(tree, 'Mock Agent')))).toBe('agentList.kind.pluginNamed {"plugin":"Mock Agents"}')
    await openName(tree, 'Mock Agent')
    expect(lines('Mock Agent')).toEqual([
      'agentList.detail.os = Windows x64',
      'agentList.detail.runtime = agentList.detail.runtimeLocal',
      'agentList.detail.mode = agentList.kind.acp · agentList.detail.modeTerminal',
      'agentList.detail.support = session.pick.unverified',
      'agentList.detail.source = agentList.detail.sourcePlugin {"plugin":"Mock Agents","id":"@acme/mock-agents","publisher":"Acme"}',
      'agentList.detail.command = mock-agent acp · mock-agent'
    ])
    // What it runs, in the face the app shows a program line in
    const command = elements(lineOf(draw(), 'Mock Agent').props.children).filter(isPair).find((e) => textOf(kids(e)[0]) === 'agentList.detail.command')!
    expect(elements(kids(command)[1].props.children).find((e) => e.type === 'code')?.props.className).toBe('agent-list-code')
  })

  it('[등록] registers it through main, reads the list again, and says why main refused', async () => {
    let tree = await shown([mock()])
    expect(actionsOf(lineOf(tree, 'Mock Agent'))).toEqual(['agentList.action.register'])
    api.agentList.read.mockClear()
    tree = await press(lineOf(tree, 'Mock Agent'), 'agentList.action.register')
    expect(api.settings.registerDeclaredAgent).toHaveBeenCalledWith(KEY)
    expect(regs.reload).toHaveBeenCalled()
    expect(api.agentList.read).toHaveBeenCalled()
    api.settings.registerDeclaredAgent.mockResolvedValueOnce({ ok: false, message: { key: 'agentList.dormant.off', params: { plugin: 'Mock Agents' } } })
    await press(lineOf(tree, 'Mock Agent'), 'agentList.action.register')
    expect(mocks.toastError).toHaveBeenCalledWith('agentList.dormant.off {"plugin":"Mock Agents"}')
  })

  it('one whose plugin is gone: dimmed, 시작할 수 없음, why below, [플러그인 찾기] and [지우기]', async () => {
    let tree = await shown([SAMPLE_ROW])
    const line = lineOf(tree, 'Sample CLI')
    expect(line.props.className).toContain('agent-list-dormant')
    expect(stateOf(line)).toBe('agentList.state.cannotStart')
    expect(textOf(line)).toContain('agentList.orphan.not-installed {"plugin":"@acme/gone"}')
    expect(actionsOf(line)).toEqual(['agentList.action.find-plugin', 'agentList.action.remove'])
    tree = await press(line, 'agentList.action.find-plugin')
    expect(props.onOpenPlugins).toHaveBeenCalled()
    // A session on it keeps it, as Accounts does
    api.agentAccounts.remove.mockResolvedValueOnce({ ok: false, titles: ['Fix the login'] })
    tree = await press(lineOf(tree, 'Sample CLI'), 'agentList.action.remove')
    expect(api.agentAccounts.remove).toHaveBeenCalledWith(SAMPLE.id, false)
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
    api.agentList.read.mockClear()
    await press(lineOf(tree, 'Sample CLI'), 'agentList.action.remove')
    expect(regs.reload).toHaveBeenCalled()
    expect(api.agentList.read).toHaveBeenCalled()
    await openName(draw(), 'Sample CLI')
    expect(lines('Sample CLI')).toContain('agentList.detail.source = agentList.detail.sourcePluginGone {"id":"@acme/gone"}')
  })

  it('an install guide with a command and no page draws no docs button', async () => {
    const tree = await shown([mock({ state: 'not-installed', found: false, install: { docs: '', command: 'npm install -g mock-agent' } })])
    const open = await press(lineOf(tree, 'Mock Agent'), 'agentList.action.install-guide')
    const shownButtons = buttonsOf(lineOf(open, 'Mock Agent')).map(textOf)
    expect(shownButtons).toContain('agentList.copy')
    expect(shownButtons).not.toContain('agentList.docs')
  })
})
