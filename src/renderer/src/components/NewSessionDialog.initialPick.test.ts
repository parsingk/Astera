// New Session opened by Settings › 에이전트 목록's [터미널 열기] (agents screen design 3.2): it opens on that agent and the
// Terminal kind, and nothing starts until the person presses 시작. The agents are read after the dialog opens, so the pick
// waits for the list to have it; a folder picked after keeps it. This suite has no DOM, so the dialog is called as a
// function with a stand-in for React's hooks, as ReviewerSettings.trust.test.ts does.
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
const calls = { spawn: vi.fn(), agentTerminal: vi.fn(), agentSession: vi.fn(), cancel: vi.fn() }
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
type Seed = { initialPick?: { kind: 'agent'; id: string }; initialKind?: 'terminal' | 'chat' }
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
        ...seed
      })
    )
}
const activeKind = (tree: unknown): string[] =>
  elements(tree)
    .filter((e) => e.type === 'button' && String(e.props.className).startsWith('segmented') && String(e.props.className).includes('active'))
    .map(textOf)
const formOf = (tree: unknown): El | undefined => elements(tree).find((e) => e.type === AgentTerminalStart || e.type === AgentChatStart)
/** The dialog once what its effects asked has answered: the stand-in draws only when asked, where React would again on
 *  every state set. */
async function settled(draw: () => unknown): Promise<unknown> {
  for (let i = 0; i < 4; i++) {
    draw()
    await settle()
  }
  return draw()
}
const pickFolder = async (draw: () => unknown, tree: unknown): Promise<unknown> => {
  const b = elements(tree).find((e) => e.type === 'button' && textOf(e) === 'session.new.pickFolder')!
  ;(b.props.onClick as () => void)()
  await settle()
  return settled(draw)
}

beforeEach(() => {
  hooks.reset()
  folderAgent = null
  for (const f of Object.values(calls)) f.mockClear()
  ;(globalThis as { window?: unknown }).window = { api }
})

describe('New Session seeded by [터미널 열기]', () => {
  it('opens on the agent and the terminal kind, and starts nothing by itself', async () => {
    const draw = drawer({ initialPick: { kind: 'agent', id: AGY.id }, initialKind: 'terminal' })
    // The Settings default is Chat: the seed wins
    expect(activeKind(draw())).toEqual(['session.kind.terminal'])
    const tree = await settled(draw)
    expect(activeKind(tree)).toEqual(['session.kind.terminal'])
    const form = formOf(tree)
    expect(form?.type).toBe(AgentTerminalStart)
    expect(form?.props.agent).toEqual({ id: AGY.id, name: AGY.name })
    expect((form?.props.picker as El).props.value).toEqual({ kind: 'agent', id: AGY.id })
    for (const f of Object.values(calls)) expect(f).not.toHaveBeenCalled()
  })

  it('keeps the agent over a folder picked after, before the folder’s remembered agent', async () => {
    folderAgent = { id: OPC.id, kind: 'terminal' }
    const draw = drawer({ initialPick: { kind: 'agent', id: AGY.id }, initialKind: 'terminal' })
    expect(formOf(await settled(draw))?.props.agent).toEqual({ id: AGY.id, name: AGY.name })
    const tree = await pickFolder(draw, draw())
    expect(api.projects.getDefaultAgent).toHaveBeenCalled()
    expect(formOf(tree)?.props.agent).toEqual({ id: AGY.id, name: AGY.name })
    for (const f of Object.values(calls)) expect(f).not.toHaveBeenCalled()
  })

  it('gives way to what the person picks, which a folder picked after does not undo', async () => {
    const draw = drawer({ initialPick: { kind: 'agent', id: AGY.id }, initialKind: 'terminal' })
    let tree = await settled(draw)
    const picker = formOf(tree)!.props.picker as El
    ;(picker.props.onChange as (p: unknown) => void)({ kind: 'account', id: 'acc_claude' })
    tree = await settled(draw)
    expect(formOf(tree)).toBeUndefined()
    tree = await pickFolder(draw, tree)
    expect(formOf(tree)).toBeUndefined()
  })

  it('without a seed opens as before: the Settings kind and an account', async () => {
    const draw = drawer({})
    const tree = await settled(draw)
    expect(activeKind(tree)).toEqual(['session.kind.chat'])
    expect(formOf(tree)).toBeUndefined()
  })
})

// The person's own agent pick, then a folder (the mac check of 1.5.9+, reported: Antigravity picked, a folder picked, the
// dialog back on the Claude account). An agent the person picked stays over a folder picked after, as an account they
// picked does, and the new folder's remembered agent does not replace it; only an agent the old folder remembered goes
// (final review I2).
describe('New Session, an agent picked and then a folder', () => {
  const FOLDER_B = path.join(os.tmpdir(), 'astera-new-session-work-b')
  const pickAgent = async (draw: () => unknown, tree: unknown, id: string): Promise<unknown> => {
    const picker = elements(tree).find((e) => (e.props.value as { kind?: string } | undefined)?.kind !== undefined && typeof e.props.onChange === 'function' && 'groups' in e.props)!
    ;(picker.props.onChange as (p: unknown) => void)({ kind: 'agent', id })
    return settled(draw)
  }

  it('keeps the agent the person picked when a folder is picked after', async () => {
    const draw = drawer({ initialKind: 'terminal' })
    let tree = await settled(draw)
    expect(formOf(tree)).toBeUndefined()
    tree = await pickAgent(draw, tree, AGY.id)
    expect(formOf(tree)?.props.agent).toEqual({ id: AGY.id, name: AGY.name })
    tree = await pickFolder(draw, tree)
    expect(formOf(tree)?.props.agent).toEqual({ id: AGY.id, name: AGY.name })
    for (const f of Object.values(calls)) expect(f).not.toHaveBeenCalled()
  })

  it('keeps it over the new folder’s remembered agent too', async () => {
    folderAgent = { id: OPC.id, kind: 'terminal' }
    const draw = drawer({ initialKind: 'terminal' })
    let tree = await pickAgent(draw, await settled(draw), AGY.id)
    tree = await pickFolder(draw, tree)
    expect(api.projects.getDefaultAgent).toHaveBeenCalled()
    expect(formOf(tree)?.props.agent).toEqual({ id: AGY.id, name: AGY.name })
  })

  it('drops an agent only the old folder remembered when another folder is picked', async () => {
    folderAgent = { id: OPC.id, kind: 'terminal' }
    const draw = drawer({ initialKind: 'terminal' })
    let tree = await pickFolder(draw, await settled(draw))
    expect(formOf(tree)?.props.agent).toEqual({ id: OPC.id, name: OPC.name })
    folderAgent = null
    api.system.pickFolder.mockResolvedValueOnce(FOLDER_B)
    tree = await pickFolder(draw, tree)
    expect(formOf(tree)).toBeUndefined()
  })
})

