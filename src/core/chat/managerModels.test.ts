// The model of a chat, read and picked through the manager: by the person at this computer and by a phone.
import { describe, expect, it } from 'vitest'
import { makeDescriptors } from '../providers/descriptor'
import type { Provider } from '../providers/meta'
import type { ModelDescriptor } from '../models/types'
import type { ProcFactory, ProcLike, ProcSpawnOptions } from '../sessions/proc'
import type { Account } from '../types'
import { ChatSessionManager } from './manager'
import type { ChatAdapter, ChatState } from './types'

const LEVELS = ['low', 'medium', 'high']
const CLAUDE: ModelDescriptor[] = [
  { provider: 'claude', id: 'opus', name: 'Opus', resolvedModel: 'claude-opus-5-6', effortLevels: LEVELS },
  { provider: 'claude', id: 'haiku', name: 'Haiku', resolvedModel: 'claude-haiku-4-5' }
]
const CODEX: ModelDescriptor[] = [
  { provider: 'codex', id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', isDefault: true, effortLevels: [...LEVELS, 'ultra'], defaultEffort: 'low' },
  { provider: 'codex', id: 'gpt-5.5', name: 'GPT-5.5', effortLevels: ['medium', 'high'], defaultEffort: 'medium' }
]
const account = (provider: Provider): Account => ({ id: `acc-${provider}`, label: provider, configDir: `D:/${provider}`, color: '#000', createdAt: '2026-12-30T00:00:00.000Z', provider })

/** An agent that is on `on`, and does as it is told unless `refuses` says why not. */
function rig(provider: Provider, on: { model: string | null; effort: string | null }) {
  const notes: Record<string, unknown>[] = []
  const spawned: { args: string[]; opts: ProcSpawnOptions }[] = []
  const asked: unknown[] = []
  const agent = { refuses: null as string | null, on, reads: 0 }
  const factory: ProcFactory = (_file, args, opts) => {
    spawned.push({ args, opts })
    return { pid: 1, onLine: () => {}, onExit: () => {}, write: () => {}, kill: () => {}, remember: (p: Record<string, unknown>) => void notes.push(p) } as ProcLike
  }
  const manager = new ChatSessionManager({
    factory,
    descriptors: makeDescriptors('linux', 'D:/home'),
    homeDir: 'D:/home',
    platform: 'linux',
    version: '0.0.0',
    log: () => {},
    linkLook: null,
    createAdapter: () =>
      ({
        start: async () => void asked.push('start'),
        send: async (text: string) => void asked.push(['send', text]),
        interrupt: async () => {},
        answer: async () => {},
        setModel: async (model: string, effort: string | null) => {
          asked.push([model, effort])
          if (agent.refuses) throw new Error(agent.refuses)
          agent.on = { model, effort: effort ?? agent.on.effort }
        },
        setPermissionMode: async () => {},
        listPermissionModes: async () => [],
        listModels: async () => (provider === 'claude' ? CLAUDE : CODEX),
        readModel: async () => void agent.reads++,
        state: (): ChatState => ({ status: 'idle', request: null, model: { ...agent.on, permissionMode: 'default' }, error: null, exitCode: null, errorDetail: null, outlivesApp: false, truncated: false, provider }),
        pending: () => [],
        on: () => () => {},
        kill: () => {}
      }) as ChatAdapter
  })
  const id = (): string => manager.spawn({ account: account(provider), cwd: 'D:/p' }).id
  return { manager, notes, spawned, asked, agent, id }
}

describe('the model of a chat', () => {
  // A model that takes no effort has none, whatever the one before it was on: only the CLI says so
  it('is read again once it is picked at this computer', async () => {
    const h = rig('claude', { model: 'claude-opus-5-6', effort: 'high' })
    const id = h.id()
    await h.manager.setModel(id, 'haiku', 'high')
    expect([h.asked.at(-1), h.agent.reads]).toEqual([['haiku', 'high'], 1])
    h.agent.refuses = 'no access'
    await expect(h.manager.setModel(id, 'opus', 'high')).rejects.toThrow('no access')
    expect(h.agent.reads).toBe(1)
  })
  it('is said with what may be picked', async () => {
    const h = rig('claude', { model: 'claude-opus-5-6', effort: 'high' })
    expect(await h.manager.modelsOf(h.id())).toEqual({
      model: 'opus',
      effort: 'high',
      models: [{ id: 'opus', name: 'Opus', efforts: LEVELS }, { id: 'haiku', name: 'Haiku' }]
    })
    await expect(h.manager.modelsOf('nobody')).rejects.toThrow('nobody')
  })

  it('is picked, kept in the note and said back', async () => {
    const h = rig('claude', { model: 'claude-opus-5-6', effort: 'high' })
    const id = h.id()
    expect(await h.manager.pickModel(id, 'opus', 'low')).toMatchObject({ model: 'opus', effort: 'low' })
    expect(h.notes.at(-1)).toEqual({ chosenModel: 'opus', chosenEffort: 'low' })
    expect([h.manager.chosenModelOf(id), h.manager.chosenEffortOf(id)]).toEqual(['opus', 'low'])
  })

  it('a model that is not on its list is refused, and the agent is not asked', async () => {
    const h = rig('claude', { model: 'claude-opus-5-6', effort: 'high' })
    const id = h.id()
    await expect(h.manager.pickModel(id, '--dangerously', null)).rejects.toBeInstanceOf(RangeError)
    await expect(h.manager.pickModel(id, 'haiku', 'low')).rejects.toBeInstanceOf(RangeError)
    expect(h.asked).toEqual(['start'])
    expect(h.notes).toEqual([])
  })

  it('a refused model is not remembered', async () => {
    const h = rig('claude', { model: 'claude-opus-5-6', effort: 'high' })
    const id = h.id()
    await h.manager.pickModel(id, 'opus', 'low')
    h.agent.refuses = 'not available to this account'
    await expect(h.manager.pickModel(id, 'haiku', null)).rejects.toThrow('not available')
    expect([h.manager.chosenModelOf(id), h.manager.chosenEffortOf(id)]).toEqual(['opus', 'low'])
    expect(h.notes.at(-1)).toEqual({ chosenModel: 'opus', chosenEffort: 'low' })
  })

  it('a refusal does not undo a later pick', async () => {
    const h = rig('claude', { model: 'claude-opus-5-6', effort: 'high' })
    const id = h.id()
    h.agent.refuses = 'slow no'
    const first = h.manager.pickModel(id, 'haiku', null)
    const second = h.manager.setModel(id, 'opus', 'low').catch(() => {})
    await expect(first).rejects.toThrow('slow no')
    await second
    expect(h.manager.chosenModelOf(id)).toBe('opus')
  })

  it('without a word on the effort, the one it is on stays where the model takes it, and is the model’s own where not', async () => {
    const h = rig('codex', { model: 'gpt-6.2-sol', effort: 'high' })
    const id = h.id()
    expect(await h.manager.pickModel(id, 'gpt-5.5', null)).toMatchObject({ model: 'gpt-5.5', effort: 'high' })
    await h.manager.pickModel(id, 'gpt-6.2-sol', 'ultra')
    expect(await h.manager.pickModel(id, 'gpt-5.5', null)).toMatchObject({ model: 'gpt-5.5', effort: 'medium' })
  })

  it('of a Codex chat is the one its next turn goes out with, whatever the thread last said', async () => {
    const h = rig('codex', { model: 'gpt-6.2-sol', effort: 'high' })
    const id = h.id()
    await h.manager.pickModel(id, 'gpt-5.5', 'medium')
    h.agent.on = { model: 'gpt-6.2-sol', effort: 'high' }
    expect(await h.manager.modelsOf(id)).toMatchObject({ model: 'gpt-5.5', effort: 'medium' })
  })
})

describe('a chat that starts on a model', () => {
  it('Claude starts with it on its command line, and the note keeps it', () => {
    const h = rig('claude', { model: null, effort: null })
    const { id } = h.manager.spawn({ account: account('claude'), cwd: 'D:/p', model: 'opus', effort: 'low' })
    expect(h.spawned[0].args.join(' ')).toContain('--model opus --effort low')
    expect(h.spawned[0].opts.meta?.restore).toMatchObject({ chosenModel: 'opus', chosenEffort: 'low' })
    expect(h.manager.chosenEffortOf(id)).toBe('low')
  })

  it('Codex is told once its thread stands, before the first prompt', async () => {
    const h = rig('codex', { model: 'gpt-6.2-sol', effort: 'low' })
    const { id } = h.manager.spawn({ account: account('codex'), cwd: 'D:/p', model: 'gpt-5.5', effort: 'high', initialPrompt: 'hi' })
    await h.manager.started(id)
    expect(h.asked).toEqual(['start', ['gpt-5.5', 'high'], ['send', 'hi']])
    expect(h.spawned[0].args.join(' ')).not.toContain('gpt-5.5')
  })

  it('one that starts on none is told none', async () => {
    const h = rig('codex', { model: 'gpt-6.2-sol', effort: 'low' })
    await h.manager.started(h.id())
    expect(h.asked).toEqual(['start'])
  })
})

describe('a pick made while another process wrote the chat', () => {
  const restore = { accountId: 'acc-codex', cwd: 'D:/p', title: 't', threadId: 'th', chosenModel: 'gpt-5.5', chosenEffort: 'high' }
  const proc = { pid: 1, onLine: () => {}, onExit: () => {}, write: () => {}, kill: () => {} } as ProcLike

  it('is what the Codex turns of the process that takes it back go out with', () => {
    const h = rig('codex', { model: 'gpt-6.2-sol', effort: 'low' })
    h.manager.adopt({ id: 'c1', proc, restore: { ...restore, provider: 'codex' }, truncated: false })
    expect(h.asked).toContainEqual(['gpt-5.5', 'high'])
    expect(h.manager.chosenEffortOf('c1')).toBe('high')
  })

  it('is taken once, and Claude, whose process has it already, is not asked', () => {
    const codex = rig('codex', { model: 'gpt-6.2-sol', effort: 'low' })
    codex.manager.adopt({ id: 'c1', proc, restore: { ...restore, provider: 'codex' }, truncated: false })
    codex.asked.length = 0
    codex.manager.takePick('c1', 'gpt-5.5', 'high')
    expect(codex.asked).toEqual([])
    codex.manager.takePick('c1', 'gpt-6.2-sol', 'ultra')
    expect(codex.asked).toEqual([['gpt-6.2-sol', 'ultra']])
    const claude = rig('claude', { model: 'claude-opus-5-6', effort: 'low' })
    claude.manager.adopt({ id: 'c1', proc, restore: { ...restore, provider: 'claude' }, truncated: false })
    claude.manager.takePick('c1', 'haiku', null)
    expect(claude.asked).not.toContainEqual(['haiku', null])
    expect(claude.manager.chosenModelOf('c1')).toBe('haiku')
  })
})
