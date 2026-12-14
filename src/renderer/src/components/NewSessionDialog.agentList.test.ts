// New Session's last picker row, 에이전트 목록… (agents screen Task 9): it is passed to the picker in both lists (accounts and
// agents, accounts only), opens the agent list through `onOpenAgentList`, and the agent data is read again when Settings
// closes. This suite has no DOM, so the dialog is called as a function with a stand-in for React's hooks, as
// NewSessionDialog.initialPick.test.ts does.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type React from 'react'
import os from 'node:os'
import path from 'node:path'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'
import type { Account, DefaultAgent } from '../../../core/types'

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

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: hooks.useState, useEffect: hooks.useEffect, useRef: hooks.useRef }
})
vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t: (key: string) => key }) }))
vi.mock('../hooks/useChatAvailability', () => ({ useChatAvailability: () => ({ enabled: true, checking: false }) }))
vi.mock('../hooks/useAccountStatus', () => ({ useAccountStatus: () => ({ loginMap: {}, emailMap: {}, defaultIdByProvider: { claude: null, codex: null } }) }))
vi.mock('../lib/agentProfiles', () => ({ useAgentProfiles: () => [] }))

const { NewSessionDialog, AgentTerminalStart, AgentChatStart } = await import('./NewSessionDialog')
const { SessionAccountSelect } = await import('./SessionAccountSelect')

type El = React.ReactElement<Record<string, unknown>>
function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}
function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object' || !('props' in node)) return ''
  return textOf((node as El).props.children)
}

const BIN = path.join(os.tmpdir(), 'astera-new-session-bin')
const FOLDER = path.join(os.tmpdir(), 'astera-new-session-work')
const AGY: ExternalReviewer = { id: 'ext_0000000a', name: 'Antigravity', command: path.join(BIN, 'agy.exe'), args: ['acp'], preset: 'antigravity' }
const OPC: ExternalReviewer = { id: 'ext_0000000b', name: 'OpenCode', command: path.join(BIN, 'opencode.cmd'), args: ['acp'], preset: 'opencode' }
const ACCOUNTS = [{ id: 'acc_claude', label: 'Work', provider: 'claude' }] as unknown as Account[]

let folderAgent: DefaultAgent | null = null
const calls = { spawn: vi.fn(), agentTerminal: vi.fn(), agentSession: vi.fn(), cancel: vi.fn(), openList: vi.fn() }
const api = {
  slack: { getConfig: vi.fn(async () => ({})) },
  settings: {
    getAgentPermissionMode: vi.fn(async () => 'yolo'),
    getReviewerSettings: vi.fn(async () => ({ reviewers: [AGY, OPC], reviewBy: null })),
    agentStates: vi.fn(async () => ({ trusted: [AGY.id, OPC.id], stored: {} }))
  },
  system: {
    checkCliInstalled: vi.fn(async () => ({ claude: true, codex: true })),
    checkCli: vi.fn(async () => ({ claude: { ok: true }, codex: { ok: true } })),
    pickFolder: vi.fn(async () => FOLDER)
  },
  agentAccounts: {
    state: vi.fn(async () => ({ presets: {}, commandExists: { [AGY.id]: true, [OPC.id]: true }, searchedAt: null })),
    usage: vi.fn(async () => ({}))
  },
  worktrees: { isGitRepo: vi.fn(async () => ({ kind: 'none' as const })) },
  projects: { getDefaultAgent: vi.fn(async () => folderAgent), getDefaultAccount: vi.fn(async () => null) }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
type Seed = { agentSessions?: boolean; settingsOpen?: boolean; onOpenAgentList?: () => void }
function drawer(seed: Seed): () => unknown {
  return () =>
    hooks.render(() =>
      NewSessionDialog({
        accounts: ACCOUNTS,
        runningCount: 0,
        defaultSessionKind: 'chat',
        onSpawn: calls.spawn,
        onCancel: calls.cancel,
        agentSessions: true,
        onAgentSession: calls.agentSession,
        onAgentTerminal: calls.agentTerminal,
        onOpenAgentList: calls.openList,
        ...seed
      })
    )
}
async function settled(draw: () => unknown): Promise<unknown> {
  for (let i = 0; i < 4; i++) {
    draw()
    await settle()
  }
  return draw()
}
const pickerOf = (tree: unknown): El => elements(tree).find((e) => e.type === SessionAccountSelect)!
const reads = (): number => api.settings.getReviewerSettings.mock.calls.length

beforeEach(() => {
  hooks.reset()
  for (const f of Object.values(calls)) f.mockClear()
  api.settings.getReviewerSettings.mockClear()
  ;(globalThis as { window?: unknown }).window = { api }
})

describe('New Session ends its picker with a link to the agent list', () => {
  it('passes the footer with the agent list label, in the list of agents and accounts', async () => {
    const tree = await settled(drawer({}))
    const picker = pickerOf(tree)
    expect((picker.props.groups as Array<{ kind: string }>).some((g) => g.kind === 'antigravity')).toBe(true)
    expect((picker.props.footer as { label: string }).label).toBe('session.pick.agentList')
  })

  it('passes it in the accounts only list too (no agent on this Host)', async () => {
    const tree = await settled(drawer({ agentSessions: false }))
    const picker = pickerOf(tree)
    expect((picker.props.groups as Array<{ kind: string }>).every((g) => g.kind === 'claude' || g.kind === 'codex')).toBe(true)
    expect((picker.props.footer as { label: string }).label).toBe('session.pick.agentList')
  })

  it('choosing it opens the agent list and starts nothing', async () => {
    const tree = await settled(drawer({}))
    ;(pickerOf(tree).props.footer as { onSelect: () => void }).onSelect()
    expect(calls.openList).toHaveBeenCalledTimes(1)
    for (const f of [calls.spawn, calls.agentTerminal, calls.agentSession, calls.cancel]) expect(f).not.toHaveBeenCalled()
  })
})

describe('New Session reads its agents again when Settings closes', () => {
  it('reads once on open, again when settingsOpen goes from true to false, and not otherwise', async () => {
    const seed: Seed = { settingsOpen: false }
    const draw = drawer(seed)
    await settled(draw)
    expect(reads()).toBe(1)
    seed.settingsOpen = true
    await settled(draw)
    expect(reads()).toBe(1)
    seed.settingsOpen = false
    await settled(draw)
    expect(reads()).toBe(2)
    await settled(draw)
    expect(reads()).toBe(2)
  })

  it('does not read at all without agent sessions, closing Settings included', async () => {
    const seed: Seed = { agentSessions: false, settingsOpen: true }
    const draw = drawer(seed)
    await settled(draw)
    seed.settingsOpen = false
    await settled(draw)
    expect(reads()).toBe(0)
  })

  it('an agent registered in Settings shows up at once', async () => {
    const seed: Seed = { settingsOpen: false }
    const draw = drawer(seed)
    api.settings.getReviewerSettings.mockResolvedValueOnce({ reviewers: [], reviewBy: null })
    let tree = await settled(draw)
    expect((pickerOf(tree).props.groups as Array<{ kind: string }>).some((g) => g.kind === 'antigravity')).toBe(false)
    seed.settingsOpen = true
    await settled(draw)
    seed.settingsOpen = false
    tree = await settled(draw)
    expect((pickerOf(tree).props.groups as Array<{ kind: string }>).some((g) => g.kind === 'antigravity')).toBe(true)
  })
})
