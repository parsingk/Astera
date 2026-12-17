import { describe, it, expect } from 'vitest'
import { t as translate } from '../../../core/i18n'
import { acpModelControlOf, hasModelButton, headShowsModel, holdAcpOption, nextAcpPick, settledAcpPicks, type AcpConfigOptionFact } from './acpModelControl'

// The option sets measured on the real agents (r8-measured.md): the agent's own names.
const agy: AcpConfigOptionFact[] = [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-hydrogen', options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }] },
  {
    id: 'thought_level',
    name: 'Thinking Level',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
      { value: 'xhigh', name: 'Extra' }
    ]
  },
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'default',
    options: [
      { value: 'default', name: 'Default', description: 'Ask before edits and commands' },
      { value: 'accept-edits', name: 'Accept edits' },
      { value: 'auto', name: 'Auto' },
      { value: 'plan', name: 'Plan' }
    ]
  }
]
const opencode: AcpConfigOptionFact[] = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'ollama/gpt-oss-20b-32k:latest',
    options: [
      { value: 'ollama/gpt-oss-20b-32k:latest', name: 'Ollama (local) / gpt-oss 20b 32k (local)' },
      { value: 'ollama/gpt-oss:20b', name: 'Ollama (local) / gpt-oss:20b' },
      { value: 'ollama/timHan/llama3.2korean3B4QKM:latest', name: 'Ollama (local) / timHan/llama3.2korean3B4QKM:latest' }
    ]
  },
  {
    id: 'mode',
    name: 'Session Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'build',
    options: [
      { value: 'build', name: 'Build' },
      { value: 'plan', name: 'Plan' }
    ]
  }
]

describe('acpModelControlOf', () => {
  it('Antigravity: one model row, four effort rows, four modes, line "Gemini 4 Hydrogen · High"', () => {
    const c = acpModelControlOf(agy)!
    expect(c.models).toEqual([{ key: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' }])
    expect(c.efforts.map((e) => e.label)).toEqual(['Low', 'Medium', 'High', 'Extra'])
    expect(c.efforts.map((e) => e.key)).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(c.modes.map((m) => m.label)).toEqual(['Default', 'Accept edits', 'Auto', 'Plan'])
    expect(c.modeId).toBe('mode')
    expect(c.modelId).toBe('model')
    expect(c.effortId).toBe('thought_level')
    expect(c.currentModel).toBe('gemini-4-hydrogen')
    expect(c.currentEffort).toBe('high')
    expect(c.currentMode).toBe('default')
    // The catalog's own format, not a literal
    expect(c.line).toBe(translate('en', 'conversation.model.line', { model: 'Gemini 4 Hydrogen', effort: 'High' }))
    expect(c.line).toBe('Gemini 4 Hydrogen · High')
  })

  it('OpenCode: three model rows labelled without the provider, no effort rows, modes build/plan, line "gpt-oss 20b 32k (local)"', () => {
    const c = acpModelControlOf(opencode)!
    expect(c.models.map((m) => m.label)).toEqual(['gpt-oss 20b 32k (local)', 'gpt-oss:20b', 'timHan/llama3.2korean3B4QKM:latest'])
    expect(c.efforts).toEqual([])
    expect(c.effortId).toBeNull()
    expect(c.currentEffort).toBeNull()
    expect(c.modes.map((m) => m.key)).toEqual(['build', 'plan'])
    expect(c.line).toBe('gpt-oss 20b 32k (local)')
  })

  it('no model, thought_level or mode option gives null', () => {
    expect(acpModelControlOf([])).toBeNull()
    expect(acpModelControlOf([{ id: 'x', name: 'X', category: 'other', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }] }])).toBeNull()
    expect(acpModelControlOf([{ id: 'y', name: 'Y', type: 'boolean', currentValue: true }])).toBeNull()
  })

  it('modeLit is false on the first mode and true on any other', () => {
    expect(acpModelControlOf(agy)!.modeLit).toBe(false)
    const plan = agy.map((o) => (o.id === 'mode' ? { ...o, currentValue: 'plan' } : o))
    expect(acpModelControlOf(plan)!.modeLit).toBe(true)
    expect(acpModelControlOf(plan)!.currentMode).toBe('plan')
  })

  it('an agent with a mode called default is not lit in it, wherever it lists it', () => {
    const qwen = (currentValue: string): Parameters<typeof acpModelControlOf>[0] => [
      { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue, options: [{ value: 'plan', name: 'Plan' }, { value: 'default', name: 'Default' }] }
    ]
    expect(acpModelControlOf(qwen('default'))!.modeLit).toBe(false)
    expect(acpModelControlOf(qwen('plan'))!.modeLit).toBe(true)
  })

  it('shows a held pick in place of the agent\'s value', () => {
    const c = acpModelControlOf(agy, new Map([['thought_level', 'low'], ['mode', 'plan']]))!
    expect(c.currentEffort).toBe('low')
    expect(c.currentMode).toBe('plan')
    expect(c.modeLit).toBe(true)
    expect(c.line).toBe('Gemini 4 Hydrogen · Low')
  })
})

describe('holding a pick', () => {
  it('holdAcpOption keeps the latest pick per option', () => {
    let held = new Map<string, string>()
    held = holdAcpOption(held, 'mode', 'plan')
    held = holdAcpOption(held, 'thought_level', 'low')
    held = holdAcpOption(held, 'mode', 'auto')
    expect([...held]).toEqual([['mode', 'auto'], ['thought_level', 'low']])
  })

  it('does not change the map it is given', () => {
    const held = new Map([['mode', 'plan']])
    holdAcpOption(held, 'mode', 'auto')
    expect(held.get('mode')).toBe('plan')
  })

  it('a pick while running is sent at the next ready, once', () => {
    const held = new Map([['mode', 'plan']])
    const sent = new Map<string, string>()
    expect(nextAcpPick(held, sent, 'running', agy)).toBeNull()
    expect(nextAcpPick(held, sent, 'ready', agy)).toEqual({ config: 'mode', value: 'plan' })
    sent.set('mode', 'plan')
    expect(nextAcpPick(held, sent, 'ready', agy)).toBeNull()
    // a later, different pick of the same option goes again
    expect(nextAcpPick(holdAcpOption(held, 'mode', 'auto'), sent, 'ready', agy)).toEqual({ config: 'mode', value: 'auto' })
  })

  it('sends one pick at a time, in the order they were first made', () => {
    const held = new Map([['thought_level', 'low'], ['mode', 'plan']])
    expect(nextAcpPick(held, new Map(), 'ready', agy)).toEqual({ config: 'thought_level', value: 'low' })
  })

  it('a pick while a permission card is open is not sent', () => {
    const held = new Map([['mode', 'plan']])
    for (const l of ['awaitingApproval', 'canceling', 'starting', 'disconnected'] as const) expect(nextAcpPick(held, new Map(), l, agy), l).toBeNull()
  })

  it('a pick the agent already shows is not sent', () => {
    expect(nextAcpPick(new Map([['mode', 'default']]), new Map(), 'ready', agy)).toBeNull()
  })

  it('a pick of the value already current is dropped at once, with an earlier pick of that option', () => {
    const held = holdAcpOption(new Map([['mode', 'plan']]), 'mode', 'default')
    expect(settledAcpPicks(held, agy, 'running').size).toBe(0)
    expect(nextAcpPick(held, new Map(), 'ready', agy)).toBeNull()
  })

  it('a held pick goes once the agent shows it, and stays while it does not', () => {
    const held = new Map([['mode', 'plan'], ['thought_level', 'low']])
    const plan = agy.map((o) => (o.id === 'mode' ? { ...o, currentValue: 'plan' } : o))
    expect([...settledAcpPicks(held, plan, 'ready')]).toEqual([['thought_level', 'low']])
    expect([...settledAcpPicks(held, agy, 'running')]).toEqual([...held])
  })

  it('ending the session drops a held pick', () => {
    const held = new Map([['mode', 'plan']])
    for (const l of ['closing', 'closed', 'failed'] as const) expect(settledAcpPicks(held, agy, l).size, l).toBe(0)
    for (const l of ['ready', 'running', 'awaitingApproval', 'disconnected'] as const) expect(settledAcpPicks(held, agy, l).size, l).toBe(1)
  })

  it('an agent with a mode and no model or thought level has no model button; with a thought level alone, the effort is the line', () => {
    const modeOnly = agy.filter((o) => o.id === 'mode')
    expect(hasModelButton(acpModelControlOf(modeOnly))).toBe(false)
    expect(acpModelControlOf(modeOnly)!.modes.length).toBeGreaterThan(0)
    expect(headShowsModel(modeOnly, false)).toBe(true)
    const effortOnly = agy.filter((o) => o.id === 'thought_level')
    const c = acpModelControlOf(effortOnly)!
    expect(hasModelButton(c)).toBe(true)
    expect(c.line).toBe('High')
    expect(hasModelButton(acpModelControlOf(agy))).toBe(true)
    expect(hasModelButton(null)).toBe(false)
  })
})
