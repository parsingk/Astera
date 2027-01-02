import { describe, expect, it } from 'vitest'
import type { ModelDescriptor } from './types'
import { acpSessionModels, pickOf, sessionModelsOf } from './sessionModels'

const LEVELS = ['low', 'medium', 'high']
// What Claude Code 2.1.358 answers (2026-12-30), cut to three rows
const CLAUDE: ModelDescriptor[] = [
  { provider: 'claude', id: 'default', name: 'Default (recommended)', description: 'Use the default model (currently Opus 5.6) · $4/$20 per Mtok', isDefault: true, resolvedModel: 'claude-opus-5-6', effortLevels: LEVELS },
  { provider: 'claude', id: 'opus', name: 'Opus', description: 'Opus 5.6 · For complex work and everyday tasks', resolvedModel: 'claude-opus-5-6', effortLevels: LEVELS },
  { provider: 'claude', id: 'haiku', name: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers', resolvedModel: 'claude-haiku-4-5' }
]
const CODEX: ModelDescriptor[] = [
  { provider: 'codex', id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', isDefault: true, effortLevels: LEVELS, defaultEffort: 'low' },
  { provider: 'codex', id: 'gpt-5.5', name: 'GPT-5.5', effortLevels: ['low', 'medium'], defaultEffort: 'medium' }
]

describe('sessionModelsOf', () => {
  it('says each model once, by the name with its version, and which one is the default', () => {
    expect(sessionModelsOf(CLAUDE, { model: 'claude-opus-5-6', effort: 'high' })).toEqual({
      model: 'opus',
      effort: 'high',
      models: [
        { id: 'opus', name: 'Opus 5.6', default: true, efforts: LEVELS },
        { id: 'haiku', name: 'Haiku 4.5' }
      ]
    })
  })

  it('keeps the default row when no other row is the same model', () => {
    const only = CLAUDE.filter((m) => m.id !== 'opus')
    expect(sessionModelsOf(only, { model: 'claude-opus-5-6', effort: null })).toMatchObject({ model: 'default', models: [{ id: 'default', name: 'Default (recommended)', default: true }, { id: 'haiku' }] })
  })

  it('names a model it is on whatever the agent calls it: its id, its full name, or the row it was picked by', () => {
    for (const model of ['haiku', 'claude-haiku-4-5', 'Haiku']) expect(sessionModelsOf(CLAUDE, { model, effort: null }).model).toBe('haiku')
    expect(sessionModelsOf(CLAUDE, { model: 'default', effort: null }).model).toBe('opus')
  })

  it('says a model that is not on its list as the agent does, and nothing for one nobody told it', () => {
    expect(sessionModelsOf(CODEX, { model: 'my-own', effort: 'high' })).toMatchObject({ model: 'my-own', effort: 'high' })
    expect(sessionModelsOf([], { model: null, effort: null })).toEqual({ model: null, effort: null, models: [] })
  })
})

describe('pickOf', () => {
  const claude = { model: 'claude-opus-5-6', effort: 'high' }
  it('refuses a model or an effort that is not on the list', () => {
    for (const [model, effort] of [['gpt-5.5', null], ['opus', 'ultra'], ['haiku', 'low'], ['default', null], ['--model', null]] as const)
      expect(() => pickOf(CLAUDE, claude, model, effort), `${model} ${effort}`).toThrow(RangeError)
  })
  it('takes one that is, with the effort it was given', () => {
    expect(pickOf(CLAUDE, claude, 'opus', 'low')).toEqual({ model: 'opus', effort: 'low' })
  })
  it('without a word on the effort, keeps the one in use where the model takes it, and else goes to the model’s own', () => {
    expect(pickOf(CLAUDE, claude, 'opus', null)).toEqual({ model: 'opus', effort: 'high' })
    expect(pickOf(CLAUDE, claude, 'haiku', null)).toEqual({ model: 'haiku', effort: null })
    expect(pickOf(CODEX, { model: 'gpt-6.2-sol', effort: 'high' }, 'gpt-5.5', null)).toEqual({ model: 'gpt-5.5', effort: 'medium' })
  })
})

describe('acpSessionModels', () => {
  const select = (id: string, category: string, currentValue: string, values: string[]) => ({
    id, name: id, category, type: 'select' as const, currentValue, options: values.map((value) => ({ value, name: `Ollama (local) / ${value}` }))
  })
  it('reads the model and the effort an agent offers, the effort of the model it is on', () => {
    expect(acpSessionModels([select('m', 'model', 'a', ['a', 'b']), select('t', 'thought_level', 'high', ['low', 'high'])])).toEqual({
      model: 'a',
      effort: 'high',
      models: [{ id: 'a', name: 'a', efforts: ['low', 'high'] }, { id: 'b', name: 'b' }]
    })
  })
  it("an agent's mode is not a model", () => {
    expect(acpSessionModels([select('mode', 'mode', 'ask', ['ask', 'yolo'])])).toEqual({ model: null, effort: null, models: [] })
  })
  it('an agent that offers an effort and no model has nothing to choose from', () => {
    expect(acpSessionModels([select('t', 'thought_level', 'high', ['low', 'high'])])).toEqual({ model: null, effort: null, models: [] })
  })
})
