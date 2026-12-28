// The New Task form's 검토 box, as c102087c had it (the person's rule, 2026-12-12: "검토할 에이전트도 1번"): ticking it asks
// for a review and nothing more. Who reviews is Settings > 검토자's choice, an Antigravity or OpenCode registration
// included; a Task's own reviewer stays in the command layer (`tasks add --reviewer`). This suite has no DOM, so the form is
// called as a function with a stand-in for React's hooks: each call is a render that reads the state the last one left,
// and runs the effects React would, by their dependencies.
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
import type { Account } from '../../../core/types'
import type { CommandReply, OrchDoor } from '../lib/orchDoor'

type El = React.ReactElement<Record<string, unknown>>
/** Every element the form returned, its own and its children's, depth first (function components are not called). */
function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}

const ACCOUNTS: Account[] = [{ id: 'x1', label: 'me@home', configDir: '', color: '#000', createdAt: '', provider: 'codex' }]
let command: ReturnType<typeof vi.fn<(cmd: string, args: Record<string, unknown>) => Promise<CommandReply>>>
const door = (runtimeId?: string): OrchDoor => ({ ...(runtimeId ? { runtimeId } : {}), projectKey: 'D:/p', readOnlyReason: null, command }) as unknown as OrchDoor
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

/** The form for Run `run_1`, rendered with its state as the last render left it. */
const form = (d: OrchDoor = door()) => () =>
  NewTaskModal({ door: d, runId: 'run_1', tasks: [], accounts: ACCOUNTS, runConfigs: [], onClose: () => {}, onCreated: () => {} }) as unknown
const find = (tree: unknown, pick: (el: El) => boolean): El | undefined => elements(tree).find(pick)

/** Fills what the form needs to make a Task and ticks the review box. */
async function fill(f: () => unknown): Promise<void> {
  let tree = hooks.render(f)
  ;(find(tree, (el) => el.type === 'textarea')!.props.onChange as (e: unknown) => void)({ target: { value: 'do it' } })
  tree = hooks.render(f)
  ;(find(tree, (el) => el.type === TaskAccountsField)!.props.onChange as (ids: string[]) => void)(['x1'])
  tree = hooks.render(f)
  ;(find(tree, (el) => el.type === 'input' && el.props.type === 'checkbox')!.props.onChange as (e: unknown) => void)({ target: { checked: true } })
  await settle()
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
  vi.stubGlobal('window', { api: { settings: { getReviewerSettings: async () => ({ reviewers: [], reviewBy: null }) } } })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('NewTaskModal review box', () => {
  it('asks the Host nothing about reviewers', async () => {
    const f = form()
    hooks.render(f)
    await fill(f)
    expect(command.mock.calls.map((c) => c[0])).not.toContain('agents-eligible')
  })

  it('shows no reviewer field once a review is asked for: the box alone, as before', async () => {
    const f = form()
    await fill(f)
    const tree = hooks.render(f)
    const texts = elements(tree)
      .flatMap((el) => [...[el.props.children].flat(), el.props.ariaLabel, el.props.label])
      .filter((v): v is string => typeof v === 'string')
    expect(texts.some((v) => v.startsWith('jobs.task.reviewer'))).toBe(false)
    expect(texts).toContain('jobs.task.review')
  })

  it('draws the same form with the box ticked as unticked, save the box itself', async () => {
    const f = form()
    let tree = hooks.render(f)
    ;(find(tree, (el) => el.type === 'textarea')!.props.onChange as (e: unknown) => void)({ target: { value: 'do it' } })
    tree = hooks.render(f)
    ;(find(tree, (el) => el.type === TaskAccountsField)!.props.onChange as (ids: string[]) => void)(['x1'])
    await settle()
    const shape = (t: unknown): string[] =>
      elements(t).map((el) => `${typeof el.type === 'string' ? el.type : (el.type as { name?: string }).name}.${String(el.props.className ?? '')}`)
    const unticked = shape(hooks.render(f))
    ;(find(hooks.render(f), (el) => el.type === 'input' && el.props.type === 'checkbox')!.props.onChange as (e: unknown) => void)({ target: { checked: true } })
    await settle()
    expect(shape(hooks.render(f))).toEqual(unticked)
  })

  it('asks for a review with no reviewer: Settings > 검토자 decides', async () => {
    const f = form()
    await fill(f)
    const args = await create(f)
    expect(args).toMatchObject({ runId: 'run_1', spec: 'do it', account: 'x1', review: true })
    expect(args).not.toHaveProperty('reviewer')
  })

  // Model profiles design 3.11 (controller ruling 19): 다른 모델 요구 lives under Settings › 검토자 and on the command layer's
  // Tasks (`--require-different-model`), never in this form, which has no reviewer field on purpose: ticking 검토 still
  // adds nothing but the box, and the Task asks for nothing more
  it('has no 다른 모델 요구 box: the only checkbox is 검토, and the Task sends no requireDifferentModel', async () => {
    const f = form()
    await fill(f)
    const tree = hooks.render(f)
    expect(elements(tree).filter((el) => el.type === 'input' && el.props.type === 'checkbox')).toHaveLength(1)
    const texts = elements(tree)
      .flatMap((el) => [...[el.props.children].flat(), el.props.ariaLabel, el.props.label])
      .filter((v): v is string => typeof v === 'string')
    expect(texts.some((v) => v.startsWith('modelProfiles.review'))).toBe(false)
    const args = await create(f)
    expect(args).not.toHaveProperty('requireDifferentModel')
  })
})
