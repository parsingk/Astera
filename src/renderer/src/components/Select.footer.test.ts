// Select's optional `footer` (agents screen Task 9): one last row after the items, in the row style of the others. Choosing it
// closes the list and calls onSelect, never onChange, and the arrow keys reach it as the last row. This suite has no DOM, so
// Select is called as a function with a stand-in for React's hooks, as ReviewerSettings.trust.test.ts does.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type React from 'react'

const hooks = vi.hoisted(() => {
  let slots: unknown[] = []
  let at = 0
  return {
    reset(): void {
      slots = []
      at = 0
    },
    begin(): void {
      at = 0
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

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: hooks.useState, useRef: hooks.useRef, useEffect: () => {}, useLayoutEffect: () => {} }
})
vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ t: (k: string) => k }) }))

const { Select } = await import('./Select')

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

const items = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]
const onChange = vi.fn()
const onSelect = vi.fn()
const draw = (withFooter = true): unknown => {
  hooks.begin()
  return Select({ items, value: 'a', onChange, ...(withFooter ? { footer: { label: 'FOOT', onSelect } } : {}) })
}
const trigger = (tree: unknown): El => elements(tree).find((e) => e.type === 'button')!
const options = (tree: unknown): El[] => elements(tree).filter((e) => e.type === 'li' && e.props.role === 'option')
const key = (tree: unknown, k: string): void => (trigger(tree).props.onKeyDown as (e: unknown) => void)({ key: k, preventDefault: () => {} })

beforeEach(() => {
  hooks.reset()
  onChange.mockClear()
  onSelect.mockClear()
})

describe('Select footer', () => {
  it('draws the footer as the last row, in the option row style', () => {
    ;(trigger(draw()).props.onClick as () => void)()
    const rows = options(draw())
    expect(rows.map(textOf)).toEqual(['A', 'B', 'FOOT'])
    expect(String(rows[2].props.className)).toContain('sel-option')
  })

  it('draws nothing extra without a footer', () => {
    ;(trigger(draw(false)).props.onClick as () => void)()
    expect(options(draw(false)).map(textOf)).toEqual(['A', 'B'])
  })

  it('choosing it calls onSelect, closes the list and does not call onChange', () => {
    ;(trigger(draw()).props.onClick as () => void)()
    ;(options(draw())[2].props.onClick as () => void)()
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onChange).not.toHaveBeenCalled()
    expect(options(draw())).toEqual([])
  })

  it('is reached by the arrow keys as the last row, and Enter chooses it', () => {
    const tree = draw()
    ;(trigger(tree).props.onClick as () => void)()
    key(draw(), 'ArrowDown')
    key(draw(), 'ArrowDown')
    const rows = options(draw())
    expect(rows.map((r) => String(r.props.className).includes('cursor'))).toEqual([false, false, true])
    key(draw(), 'Enter')
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('ArrowUp from the first item wraps to the footer', () => {
    ;(trigger(draw()).props.onClick as () => void)()
    key(draw(), 'ArrowUp')
    expect(options(draw()).map((r) => String(r.props.className).includes('cursor'))).toEqual([false, false, true])
  })
})
