// A person whose only agents are Antigravity or OpenCode (agents screen design 4.4): no Claude or Codex account, no Claude
// or Codex program, and New Session still opens that agent's session in either kind. This suite has no DOM, so the dialog is
// called as a function with a stand-in for React's hooks, as NewSessionDialog.initialPick.test.ts does; the picked agent's
// form is then drawn with renderToStaticMarkup.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import os from 'node:os'
import path from 'node:path'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'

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
vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t: (key: string) => key, tm: (m: { key: string }) => m.key }) }))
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

const calls = { spawn: vi.fn(), agentTerminal: vi.fn(), agentSession: vi.fn(), cancel: vi.fn() }
const api = {
  slack: { getConfig: vi.fn(async () => ({})) },
  settings: {
    getAgentPermissionMode: vi.fn(async () => 'yolo'),
    getReviewerSettings: vi.fn(async () => ({ reviewers: [AGY], reviewBy: null })),
    agentStates: vi.fn(async () => ({ trusted: [AGY.id], stored: {} }))
  },
  system: {
    // Neither Claude Code nor Codex on this machine
    checkCliInstalled: vi.fn(async () => ({ claude: false, codex: false })),
    checkCli: vi.fn(async () => ({ claude: { ok: false }, codex: { ok: false } })),
    pickFolder: vi.fn(async () => FOLDER)
  },
  agentAccounts: {
    state: vi.fn(async () => ({ presets: {}, commandExists: { [AGY.id]: true }, searchedAt: null })),
    usage: vi.fn(async () => ({}))
  },
  worktrees: { isGitRepo: vi.fn(async () => ({ kind: 'none' as const })) },
  projects: { getDefaultAgent: vi.fn(async () => null), getDefaultAccount: vi.fn(async () => null) }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
function drawer(kind: 'terminal' | 'chat'): () => unknown {
  return () =>
    hooks.render(() =>
      NewSessionDialog({
        accounts: [],
        runningCount: 0,
        defaultSessionKind: kind,
        onSpawn: calls.spawn,
        onCancel: calls.cancel,
        agentSessions: true,
        onAgentSession: calls.agentSession,
        onAgentTerminal: calls.agentTerminal
      })
    )
}
const formOf = (tree: unknown): El | undefined => elements(tree).find((e) => e.type === AgentTerminalStart || e.type === AgentChatStart)
async function settled(draw: () => unknown): Promise<unknown> {
  for (let i = 0; i < 4; i++) {
    draw()
    await settle()
  }
  return draw()
}

beforeEach(() => {
  hooks.reset()
  for (const f of Object.values(calls)) f.mockClear()
  ;(globalThis as { window?: unknown }).window = { api }
})

describe('New Session with no account', () => {
  it('picks the one agent in either kind, and its Start is enabled once a folder is picked', async () => {
    for (const [kind, Form] of [['terminal', AgentTerminalStart], ['chat', AgentChatStart]] as const) {
      hooks.reset()
      const draw = drawer(kind)
      let tree = await settled(draw)
      expect(formOf(tree)?.type, kind).toBe(Form)
      const folder = elements(tree).find((e) => e.type === 'button' && textOf(e) === 'session.new.pickFolder')!
      ;(folder.props.onClick as () => void)()
      await settle()
      tree = await settled(draw)
      const form = formOf(tree)!
      expect(form.type, kind).toBe(Form)
      expect(form.props.agent).toEqual({ id: AGY.id, name: AGY.name })
      expect(form.props.cwd).toBe(FOLDER)
      expect(form.props.checking).toBe(false)
      // The form alone, without the picker and worktree elements the dialog hands it
      hooks.reset()
      const html = renderToStaticMarkup(React.createElement(Form as React.FC<Record<string, unknown>>, { ...form.props, picker: null, worktree: null }))
      expect(html, kind).toContain('<button class="primary">session.new.start</button>')
      expect(html, kind).not.toContain('start-blocked')
      // The Claude form's "no account" and "Claude Code is missing" lines are not drawn over it
      expect(textOf(tree), kind).not.toContain('session.new.claudeMissingPre')
      for (const f of Object.values(calls)) expect(f).not.toHaveBeenCalled()
    }
  })
})
