// The New Job form's model profile (model profiles design 3.7): when an OpenCode agent is registered on this computer, the
// Job takes a default model profile its OpenCode Tasks run on unless a Task picks its own. Without one, or for a paired
// Runtime's Job, the form is drawn as before and sends what it always sent. This suite has no DOM, so the form is called as a
// function with a stand-in for React's hooks, as NewTaskModal.reviewer.test.ts calls the New Task form.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type React from 'react'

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
    useEffect(run: () => unknown, deps?: unknown[]): void {
      effects.push({ run, deps })
    },
    useRef<T>(init: T): { current: T } {
      const k = at++
      if (!(k in slots)) slots[k] = { current: init }
      return slots[k] as { current: T }
    }
  }
})

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: hooks.useState, useEffect: hooks.useEffect, useRef: hooks.useRef }
})
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key) })
}))
vi.mock('../lib/agentProfiles', () => ({ useAgentProfiles: () => [] }))

const { NewRunModal } = await import('./NewRunModal')
const { ModelProfileField } = await import('./ModelProfileField')
const { CoordinatorField } = await import('./CoordinatorField')
import type { Account } from '../../../core/types'
import type { CommandReply, OrchDoor } from '../lib/orchDoor'

type El = React.ReactElement<Record<string, unknown>>
function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}

const ACCOUNTS: Account[] = [{ id: 'x1', label: 'me@home', configDir: '', color: '#000', createdAt: '', provider: 'claude' }]
const OPENCODE = { id: 'ext_oc', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' }
const GEMINI = { id: 'ext_gm', name: 'Gemini', command: 'gemini', args: ['--experimental-acp'], preset: 'gemini' }
let command: ReturnType<typeof vi.fn<(cmd: string, args: Record<string, unknown>) => Promise<CommandReply>>>
let reviewers: unknown[]
let settingsRead: number
const door = (runtimeId?: string): OrchDoor => ({ ...(runtimeId ? { runtimeId } : {}), projectKey: 'D:/p', readOnlyReason: null, command }) as unknown as OrchDoor
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

const form = (d: OrchDoor = door()) => () =>
  NewRunModal({ door: d, cwd: 'D:/p', projectFolderBusy: false, accounts: ACCOUNTS, agentCoordinators: true, chatCoordinators: false, onClose: () => {}, onCreated: () => {} }) as unknown
const find = (tree: unknown, pick: (el: El) => boolean): El | undefined => elements(tree).find(pick)
const field = (tree: unknown): El | undefined => find(tree, (el) => el.type === ModelProfileField)

/** Mounts the form, lets the registrations load, writes the objective and picks the coordinator account. */
async function ready(f: () => unknown): Promise<void> {
  hooks.render(f)
  await settle()
  let tree = hooks.render(f)
  ;(find(tree, (el) => el.type === 'textarea')!.props.onChange as (e: unknown) => void)({ target: { value: 'ship it' } })
  tree = hooks.render(f)
  ;(find(tree, (el) => el.type === CoordinatorField)!.props.onChange as (p: unknown) => void)({ kind: 'account', id: 'x1' })
}
async function create(f: () => unknown): Promise<Record<string, unknown>> {
  const tree = hooks.render(f)
  await (find(tree, (el) => el.type === 'button' && el.props.className === 'primary')!.props.onClick as () => Promise<void>)()
  await settle()
  return command.mock.calls.find((c) => c[0] === 'run-create')![1]
}

beforeEach(() => {
  hooks.reset()
  reviewers = [OPENCODE]
  settingsRead = 0
  // No other computer is paired
  command = vi.fn(async (cmd: string) => ({ status: 200, body: cmd === 'computers-list' ? { here: true, remotes: [] } : { id: 'job_1' } }))
  vi.stubGlobal('window', {
    api: {
      settings: {
        getReviewerSettings: async () => {
          settingsRead++
          return { reviewers, reviewBy: null }
        }
      }
    }
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('NewRunModal model profile', () => {
  it("shows the Job's default field when an OpenCode agent is registered, saying what it decides", async () => {
    const f = form()
    await ready(f)
    const el = field(hooks.render(f))
    expect(el?.props.preset).toBe('opencode')
    expect(el?.props.value).toBe('')
    expect(el?.props.hint).toBe('modelProfiles.pick.jobHint')
  })

  it('shows none when no OpenCode agent is registered, and sends no model profile', async () => {
    reviewers = [GEMINI]
    const f = form()
    await ready(f)
    expect(field(hooks.render(f))).toBeUndefined()
    const args = await create(f)
    expect(args).toMatchObject({ objective: 'ship it', coordinatorAccount: 'x1' })
    expect(args).not.toHaveProperty('modelProfile')
  })

  it('sends the picked profile as the Job default, and nothing while the empty choice is kept', async () => {
    const f = form()
    await ready(f)
    expect(await create(f)).not.toHaveProperty('modelProfile')
    command.mockClear()
    ;(field(hooks.render(f))!.props.onChange as (id: string) => void)('mp_1')
    expect(await create(f)).toMatchObject({ objective: 'ship it', modelProfile: 'mp_1' })
  })

  it("a paired Runtime's Job reads no registration and shows no field: this computer's profiles are not there", async () => {
    const f = form(door('rt_1'))
    await ready(f)
    expect(settingsRead).toBe(0)
    expect(field(hooks.render(f))).toBeUndefined()
    expect(await create(f)).not.toHaveProperty('modelProfile')
  })
})
