// The New Task form's model profile (model profiles design 3.7): an OpenCode external agent works the Task on a profile picked
// right under the agent's choice, its empty choice following the Job's profile by name when the Job has one. Any other agent,
// and accounts, draw the form as before and send what they always sent. This suite has no DOM, so the form is called as a
// function with a stand-in for React's hooks, as NewTaskModal.reviewer.test.ts calls it.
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
    }
  }
})

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: hooks.useState, useEffect: hooks.useEffect }
})
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key) })
}))
vi.mock('../lib/agentProfiles', () => ({ useAgentProfiles: () => [] }))

const { NewTaskModal } = await import('./NewTaskModal')
const { TaskAccountsField } = await import('./TaskFields')
const { ModelProfileField } = await import('./ModelProfileField')
import type { Account } from '../../../core/types'
import type { CommandReply, OrchDoor } from '../lib/orchDoor'

type El = React.ReactElement<Record<string, unknown>>
function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}

const ACCOUNTS: Account[] = [{ id: 'x1', label: 'me@home', configDir: '', color: '#000', createdAt: '', provider: 'codex' }]
const REVIEWERS = [
  { id: 'ext_oc', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' },
  { id: 'ext_gm', name: 'Gemini', command: 'gemini', args: ['--experimental-acp'], preset: 'gemini' }
]
let command: ReturnType<typeof vi.fn<(cmd: string, args: Record<string, unknown>) => Promise<CommandReply>>>
const door = (): OrchDoor => ({ projectKey: 'D:/p', readOnlyReason: null, command }) as unknown as OrchDoor
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

const form = (extra: Record<string, unknown> = {}) => () =>
  NewTaskModal({ door: door(), runId: 'run_1', tasks: [], accounts: ACCOUNTS, runConfigs: [], onClose: () => {}, onCreated: () => {}, ...extra }) as unknown
const find = (tree: unknown, pick: (el: El) => boolean): El | undefined => elements(tree).find(pick)
const field = (tree: unknown): El | undefined => find(tree, (el) => el.type === ModelProfileField)
const agentSelect = (tree: unknown): El => find(tree, (el) => el.props.ariaLabel === 'jobs.task.externalAgent')!

/** Writes the spec, lets the registered agents load and picks `agentId`. */
async function pickAgent(f: () => unknown, agentId: string): Promise<void> {
  hooks.render(f)
  await settle()
  const tree = hooks.render(f)
  ;(find(tree, (el) => el.type === 'textarea')!.props.onChange as (e: unknown) => void)({ target: { value: 'do it' } })
  ;(agentSelect(hooks.render(f)).props.onChange as (id: string) => void)(agentId)
}
async function create(f: () => unknown): Promise<Record<string, unknown>> {
  const tree = hooks.render(f)
  await (find(tree, (el) => el.type === 'button' && el.props.className === 'primary')!.props.onClick as () => Promise<void>)()
  await settle()
  return command.mock.calls.find((c) => c[0] === 'task-create')![1]
}

beforeEach(() => {
  hooks.reset()
  command = vi.fn(async () => ({ status: 200, body: { id: 'tsk_1' } }))
  vi.stubGlobal('window', { api: { settings: { getReviewerSettings: async () => ({ reviewers: REVIEWERS, reviewBy: null }) } } })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('NewTaskModal model profile', () => {
  it('shows the field under an OpenCode agent, and none before an agent is picked', async () => {
    const f = form()
    hooks.render(f)
    await settle()
    expect(field(hooks.render(f))).toBeUndefined()
    await pickAgent(f, 'ext_oc')
    const el = field(hooks.render(f))
    expect(el?.props.preset).toBe('opencode')
    expect(el?.props.value).toBe('')
    expect(el?.props).not.toHaveProperty('followName')
  })

  it('shows no field for an agent that is not OpenCode, and sends no model profile for it', async () => {
    const f = form()
    await pickAgent(f, 'ext_gm')
    expect(field(hooks.render(f))).toBeUndefined()
    const args = await create(f)
    expect(args).toMatchObject({ externalAgent: 'ext_gm' })
    expect(args).not.toHaveProperty('modelProfile')
  })

  it("follows the Job's profile by its name when the Job has one", async () => {
    const f = form({ jobModelProfileName: 'GPT OSS' })
    await pickAgent(f, 'ext_oc')
    expect(field(hooks.render(f))?.props.followName).toBe('GPT OSS')
  })

  it('sends the picked profile, and nothing while the empty choice is kept', async () => {
    const f = form()
    await pickAgent(f, 'ext_oc')
    expect(await create(f)).not.toHaveProperty('modelProfile')
    command.mockClear()
    ;(field(hooks.render(f))!.props.onChange as (id: string) => void)('mp_1')
    expect(field(hooks.render(f))?.props.value).toBe('mp_1')
    expect(await create(f)).toMatchObject({ externalAgent: 'ext_oc', modelProfile: 'mp_1' })
  })

  it('a pick does not carry over to another agent', async () => {
    const f = form()
    await pickAgent(f, 'ext_oc')
    ;(field(hooks.render(f))!.props.onChange as (id: string) => void)('mp_1')
    ;(agentSelect(hooks.render(f)).props.onChange as (id: string) => void)('ext_gm')
    expect(await create(f)).not.toHaveProperty('modelProfile')
  })

  it('a Task on accounts draws no field and sends no model profile', async () => {
    const f = form({ jobModelProfileName: 'GPT OSS' })
    hooks.render(f)
    await settle()
    let tree = hooks.render(f)
    ;(find(tree, (el) => el.type === 'textarea')!.props.onChange as (e: unknown) => void)({ target: { value: 'do it' } })
    tree = hooks.render(f)
    ;(find(tree, (el) => el.type === TaskAccountsField)!.props.onChange as (ids: string[]) => void)(['x1'])
    expect(field(hooks.render(f))).toBeUndefined()
    const args = await create(f)
    expect(args).toMatchObject({ account: 'x1' })
    expect(args).not.toHaveProperty('modelProfile')
  })
})
