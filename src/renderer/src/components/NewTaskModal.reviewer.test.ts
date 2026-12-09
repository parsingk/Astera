// The New Task form's reviewer picker (universal agents Task 18): who may review the Task, read from the Host's
// `agents-eligible --role reviewer` for the Task's Run, Automatic first. Automatic sends no reviewer (Settings decide, as
// they always did); a chosen one is sent as task-create's `reviewer`. A list that cannot be read leaves the picker on
// Automatic and says so. This suite has no DOM, so the form is called as a function with a stand-in for React's hooks:
// each call is a render that reads the state the last one left, and runs the effects React would, by their dependencies.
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
const ELIGIBLE = [
  { agentId: 'codex', instance: { kind: 'account', provider: 'codex', accountIds: ['x1'] }, role: 'reviewer', eligible: true, status: 'supported', ref: 'x1' },
  {
    agentId: 'opencode',
    instance: { kind: 'external', id: 'ext_0a1b2c3d', name: 'OpenCode', command: 'opencode', args: ['acp'] },
    role: 'reviewer',
    eligible: true,
    status: 'unverified',
    statusReason: 'contract tests only',
    ref: 'ext_0a1b2c3d'
  },
  {
    agentId: 'custom.ext_11111111',
    instance: { kind: 'external', id: 'ext_11111111', name: 'Boxed out', command: '/opt/x', args: [] },
    role: 'reviewer',
    eligible: false,
    status: 'unverified',
    reason: 'this Job runs in a sandbox, and an external agent cannot be sandboxed',
    ref: 'ext_11111111'
  }
]

let command: ReturnType<typeof vi.fn<(cmd: string, args: Record<string, unknown>) => Promise<CommandReply>>>
const door = (runtimeId?: string): OrchDoor => ({ ...(runtimeId ? { runtimeId } : {}), projectKey: 'D:/p', readOnlyReason: null, command }) as unknown as OrchDoor
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

/** The form for Run `run_1`, rendered with its state as the last render left it. */
const form = (d: OrchDoor = door()) => () =>
  NewTaskModal({ door: d, runId: 'run_1', tasks: [], accounts: ACCOUNTS, runConfigs: [], onClose: () => {}, onCreated: () => {} }) as unknown
const find = (tree: unknown, pick: (el: El) => boolean): El | undefined => elements(tree).find(pick)
const picker = (tree: unknown) => find(tree, (el) => el.props.ariaLabel === 'jobs.task.reviewer')

/** Fills what the form needs to make a Task and ticks the review box. */
async function fill(f: () => unknown): Promise<void> {
  let tree = hooks.render(f)
  ;(find(tree, (el) => el.type === 'textarea')!.props.onChange as (e: unknown) => void)({ target: { value: 'do it' } })
  tree = hooks.render(f)
  ;(find(tree, (el) => typeof el.props.allLabel === 'string')!.props.onChange as (id: string) => void)('x1')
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
  command = vi.fn(async (cmd: string) =>
    cmd === 'agents-eligible' ? { status: 200, body: ELIGIBLE } : { status: 200, body: { id: 'tsk_1' } }
  )
  vi.stubGlobal('window', { api: { settings: { getReviewerSettings: async () => ({ reviewers: [], reviewBy: null }) } } })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('NewTaskModal reviewer picker', () => {
  it('asks the Host who may review a Task of this Run', async () => {
    hooks.render(form())
    await settle()
    expect(command).toHaveBeenCalledWith('agents-eligible', { run: 'run_1', role: 'reviewer' })
  })

  it('lists the eligible reviewers with their status labels, an unverified one with its reason, and an ineligible one disabled with its reason', async () => {
    const f = form()
    await fill(f)
    const items = picker(hooks.render(f))!.props.items as Array<{ value: string; label: string; meta?: string; disabled?: boolean }>
    expect(items.map((i) => i.value)).toEqual(['', 'x1', 'ext_0a1b2c3d', 'ext_11111111'])
    expect(items[0].label).toBe('jobs.task.reviewerAuto')
    expect(items[1]).toMatchObject({ meta: 'jobs.task.reviewerStatus.supported' })
    expect(items[1].disabled).toBeUndefined()
    expect(items[2]).toMatchObject({
      label: 'OpenCode',
      meta: `jobs.task.reviewerStatusWhy ${JSON.stringify({ status: 'jobs.task.reviewerStatus.unverified', reason: 'contract tests only' })}`
    })
    expect(items[3]).toMatchObject({ label: 'Boxed out', disabled: true })
    expect(items[3].meta).toContain('this Job runs in a sandbox')
    expect(picker(hooks.render(f))!.props.value).toBe('')
  })

  it('shows the picker only once a review is asked for', async () => {
    const f = form()
    hooks.render(f)
    await settle()
    expect(picker(hooks.render(f))).toBeUndefined()
    await fill(f)
    expect(picker(hooks.render(f))).toBeDefined()
  })

  it('Automatic, the default, sends no reviewer', async () => {
    const f = form()
    await fill(f)
    const args = await create(f)
    expect(args).toMatchObject({ runId: 'run_1', spec: 'do it', account: 'x1', review: true })
    expect(args).not.toHaveProperty('reviewer')
  })

  it('a chosen reviewer is sent as task-create’s reviewer', async () => {
    const f = form()
    await fill(f)
    ;(picker(hooks.render(f))!.props.onChange as (v: string) => void)('ext_0a1b2c3d')
    expect(await create(f)).toMatchObject({ review: true, reviewer: 'ext_0a1b2c3d' })
  })

  it('a list it could not load leaves the picker on Automatic, says so, and sends no reviewer', async () => {
    command = vi.fn(async (cmd: string) =>
      cmd === 'agents-eligible'
        ? { status: 409, body: { code: 'HOST_NOT_RUNNING', error: 'The Astera Host is not running' } }
        : { status: 200, body: { id: 'tsk_1' } }
    )
    const f = form()
    await fill(f)
    const tree = hooks.render(f)
    const p = picker(tree)!
    expect(p.props.value).toBe('')
    expect((p.props.items as Array<{ value: string }>).map((i) => i.value)).toEqual([''])
    expect(p.props.disabled).toBe(true)
    expect(elements(tree).some((el) => el.props.children === 'jobs.task.reviewerFailed')).toBe(true)
    expect(await create(f)).not.toHaveProperty('reviewer')
  })

  it('a request that rejects is a list it could not load too', async () => {
    command = vi.fn(async (cmd: string) => {
      if (cmd === 'agents-eligible') throw new Error('ipc gone')
      return { status: 200, body: { id: 'tsk_1' } }
    })
    const f = form()
    await fill(f)
    expect(elements(hooks.render(f)).some((el) => el.props.children === 'jobs.task.reviewerFailed')).toBe(true)
  })

  it('while the list is read, the picker stays on Automatic and says it is reading', async () => {
    command = vi.fn(() => new Promise<CommandReply>(() => {}))
    const f = form()
    await fill(f)
    const tree = hooks.render(f)
    expect(picker(tree)!.props.value).toBe('')
    expect(picker(tree)!.props.disabled).toBe(true)
    expect(elements(tree).some((el) => el.props.children === 'jobs.task.reviewerLoading')).toBe(true)
  })

  // A paired Runtime answers no agents-eligible to a controller (controllerGate), and its agents are its own
  it('a Runtime’s Task has no reviewer picker and asks nothing', async () => {
    const f = form(door('rt_1'))
    await fill(f)
    expect(picker(hooks.render(f))).toBeUndefined()
    expect(command).not.toHaveBeenCalledWith('agents-eligible', expect.anything())
  })
})
