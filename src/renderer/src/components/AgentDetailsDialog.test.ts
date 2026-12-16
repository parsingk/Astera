// The 자세히 dialog (custom agents design 4.2): a registration's environment variables, a plain one with its value and a
// secret one as "저장됨 · 새로 넣기"; a save hands the next registration and the secret writes to its caller, which asks for
// the confirm when needed. It stands alone (the next agents screen opens it too). This suite has no DOM, so the dialog is
// called as a function with a stand-in for React's hooks, as ReviewerSettings.modelProfile.test.ts does.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'
import type { AgentSecretWrite } from '../../../core/agents/trustView'

const hooks = vi.hoisted(() => {
  let slots: unknown[] = []
  let at = 0
  return {
    reset(): void {
      slots = []
      at = 0
    },
    render<R>(component: () => R): R {
      at = 0
      return component()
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
    }
  }
})
const focus = vi.hoisted(() => ({ calls: [] as unknown[] }))

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: hooks.useState, useRef: hooks.useRef }
})
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key) })
}))
vi.mock('../lib/dialogFocus', () => ({ useDialogFocus: (...a: unknown[]) => void focus.calls.push(a) }))

const { AgentDetailsDialog } = await import('./AgentDetailsDialog')
const SRC = readFileSync(fileURLToPath(new URL('./AgentDetailsDialog.tsx', import.meta.url)), 'utf8')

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

const R: ExternalReviewer = {
  id: 'ext_0000beef',
  name: 'My Agent',
  command: 'D:\\tools\\myagent.exe',
  args: ['--acp'],
  env: [
    { name: 'MY_API_KEY', secret: true },
    { name: 'MY_REGION', secret: false, value: 'ap-northeast-2' }
  ]
}
type Save = (next: ExternalReviewer, secrets: AgentSecretWrite[], needsConfirm: boolean) => Promise<boolean>
let onSave: ReturnType<typeof vi.fn<Save>>
let onClose: ReturnType<typeof vi.fn<() => void>>
let reg: ExternalReviewer
const draw = (stored: string[] = ['MY_API_KEY']): El => hooks.render(() => AgentDetailsDialog({ registration: reg, stored, onClose, onSave })) as El
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}
const rowsOf = (tree: El): El[] => elements(tree).filter((e) => e.props.className === 'settings-reviewer-row')
const inputsOf = (row: El): El[] => elements(row.props.children).filter((e) => e.type === 'input')
const button = (tree: El, label: string): El => {
  const b = elements(tree).find((e) => e.type === 'button' && textOf(e) === label)
  if (b === undefined) throw new Error(`no ${label} button`)
  return b
}
const change = (input: El, value: unknown): void => (input.props.onChange as (e: unknown) => void)({ target: typeof value === 'boolean' ? { checked: value } : { value } })
const press = (b: El): unknown => (b.props.onClick as () => unknown)()

beforeEach(() => {
  hooks.reset()
  focus.calls.length = 0
  reg = R
  onSave = vi.fn<Save>(async () => true)
  onClose = vi.fn<() => void>()
})

describe('AgentDetailsDialog', () => {
  it('draws a .modal with the name, a row per variable, the two hints and Cancel and Save', () => {
    const html = renderToStaticMarkup(draw())
    // Ruling R14: the wider existing pair (520px, scrolling past 80vh), so a variable's row fits on one line
    expect(html).toMatch(/^<div class="modal-backdrop"><div class="modal bypass-retry" role="dialog" aria-modal="true" tabindex="-1">/)
    expect(html).toContain('<h2>agents.details.title {&quot;name&quot;:&quot;My Agent&quot;}</h2>')
    expect(html).toContain('<div class="field"><label>agents.details.env</label>')
    expect(html).toContain('agents.details.secretHint')
    expect(html).toContain('agents.details.terminalHint')
    expect(html).not.toMatch(/\bCLI\b/)
    // Existing classes and the theme's variables only: no style of its own
    expect(html).not.toContain('style=')
    const tree = draw()
    const [secret, region] = rowsOf(tree)
    expect(inputsOf(secret).map((i) => [i.props.type, i.props.value, i.props.placeholder ?? null, i.props.checked ?? null])).toEqual([
      ['text', 'MY_API_KEY', 'agents.details.name', null],
      ['password', '', 'agents.details.stored', null],
      ['checkbox', undefined, null, true]
    ])
    expect(inputsOf(region).map((i) => [i.props.type, i.props.value, i.props.placeholder ?? null, i.props.checked ?? null])).toEqual([
      ['text', 'MY_REGION', 'agents.details.name', null],
      ['text', 'ap-northeast-2', 'agents.details.value', null],
      ['checkbox', undefined, null, false]
    ])
    expect(textOf(secret)).toContain('agents.details.secret')
    expect(textOf(secret)).toContain('agents.details.remove')
    expect(textOf(button(tree, 'agents.details.add'))).toBe('agents.details.add')
    const actions = elements(tree).filter((e) => e.type === 'button').slice(-2)
    expect(actions.map(textOf)).toEqual(['common.cancel', 'settings.reviewer.save'])
    expect(actions[1].props.className).toBe('primary')
  })

  it('a secret not stored shows the value placeholder', () => {
    const [secret] = rowsOf(draw([]))
    expect(inputsOf(secret)[1].props.placeholder).toBe('agents.details.value')
  })

  it('a new secret value saves as a secret write, without a confirm, then closes', async () => {
    change(inputsOf(rowsOf(draw())[0])[1], 'typed-secret')
    press(button(draw(), 'settings.reviewer.save'))
    await settle()
    expect(onSave).toHaveBeenCalledWith({ ...R, env: R.env }, [{ id: R.id, name: 'MY_API_KEY', value: 'typed-secret' }], false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a new variable asks its caller for the confirm', async () => {
    press(button(draw(), 'agents.details.add'))
    const added = rowsOf(draw())[2]
    expect(inputsOf(added).map((i) => i.props.value ?? i.props.checked)).toEqual(['', '', false])
    change(inputsOf(added)[0], 'MODE')
    change(inputsOf(rowsOf(draw())[2])[1], 'fast')
    press(button(draw(), 'settings.reviewer.save'))
    await settle()
    expect(onSave).toHaveBeenCalledWith({ ...R, env: [...R.env!, { name: 'MODE', secret: false, value: 'fast' }] }, [], true)
  })

  it('a problem is shown under its row and nothing is saved', async () => {
    change(inputsOf(rowsOf(draw())[1])[0], '1BAD')
    press(button(draw(), 'settings.reviewer.save'))
    await settle()
    expect(onSave).not.toHaveBeenCalled()
    const row = rowsOf(draw())[1]
    const warning = elements(row.props.children).find((e) => e.props.className === 'settings-hint is-warning settings-reviewer-result')
    expect(textOf(warning)).toBe('agents.details.problem.name')
    // Fixed, it saves
    change(inputsOf(rowsOf(draw())[1])[0], 'MY_ZONE')
    press(button(draw(), 'settings.reviewer.save'))
    await settle()
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('a stored secret renamed needs a value again', async () => {
    change(inputsOf(rowsOf(draw())[0])[0], 'OTHER_KEY')
    expect(inputsOf(rowsOf(draw())[0])[1].props.placeholder).toBe('agents.details.value')
    press(button(draw(), 'settings.reviewer.save'))
    await settle()
    expect(onSave).not.toHaveBeenCalled()
    expect(textOf(rowsOf(draw())[0])).toContain('agents.details.problem.secretEmpty')
  })

  it('turning secret off empties what was typed, so it is not saved as a plain value', () => {
    change(inputsOf(rowsOf(draw())[0])[1], 'typed-secret')
    change(inputsOf(rowsOf(draw())[0])[2], false)
    const row = rowsOf(draw())[0]
    expect(inputsOf(row).map((i) => [i.props.type, i.props.value ?? i.props.checked])).toEqual([
      ['text', 'MY_API_KEY'],
      ['text', ''],
      ['checkbox', false]
    ])
  })

  it('removes a row, and offers no add at the limit', () => {
    press(button(rowsOf(draw())[0], 'agents.details.remove'))
    expect(rowsOf(draw()).map((r) => inputsOf(r)[0].props.value)).toEqual(['MY_REGION'])
    hooks.reset()
    reg = { ...R, env: Array.from({ length: 20 }, (_, i) => ({ name: `V${i}`, secret: false as const, value: 'x' })) }
    expect(elements(draw()).some((e) => e.type === 'button' && textOf(e) === 'agents.details.add')).toBe(false)
  })

  it('stays open with what was typed when the caller answers false, and saves once at a time', async () => {
    let answer: (ok: boolean) => void = () => {}
    onSave.mockImplementationOnce(() => new Promise<boolean>((r) => (answer = r)))
    change(inputsOf(rowsOf(draw())[0])[1], 'typed-secret')
    press(button(draw(), 'settings.reviewer.save'))
    expect(button(draw(), 'settings.reviewer.save').props.disabled).toBe(true)
    press(button(draw(), 'settings.reviewer.save'))
    expect(onSave).toHaveBeenCalledTimes(1)
    answer(false)
    await settle()
    expect(onClose).not.toHaveBeenCalled()
    expect(button(draw(), 'settings.reviewer.save').props.disabled).toBe(false)
    expect(inputsOf(rowsOf(draw())[0])[1].props.value).toBe('typed-secret')
  })

  it('Cancel closes without saving', () => {
    press(button(draw(), 'common.cancel'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('keeps the keyboard as the app dialogs do, and depends on no Settings section', () => {
    draw()
    expect(focus.calls).toHaveLength(1)
    expect(focus.calls[0]).toMatchObject([expect.anything(), true, { onClose }])
    expect(SRC).toMatch(/<div ref=\{box\} className="modal bypass-retry" role="dialog" aria-modal="true" tabIndex=\{-1\}/)
    expect(SRC).toContain('{...backdropProps(onClose)}')
    expect(SRC).not.toMatch(/from '\.\/ReviewerSettings'|reviewerSettingsView/)
  })
})
