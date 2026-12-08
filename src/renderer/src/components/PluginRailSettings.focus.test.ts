// Settings › Plugins › Left rail as the person uses it (2026-12-08): a row is dragged to another place, or moved with the
// arrow keys on its grip, which keeps the focus. Where the focus starts as Settings opens is Settings' (App.tsx). This
// suite has no DOM, so the component is called as a function with a stand-in for React's refs, state and effects, as
// RemoteRuntimesSettings.test.ts does: each call is a render, an effect is what React would run, and a handler is called
// as the browser would.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ReactElement } from 'react'

const hooks = vi.hoisted(() => {
  let slots: unknown[] = []
  let at = 0
  let effects: Array<() => unknown> = []
  return {
    reset(): void {
      slots = []
      at = 0
      effects = []
    },
    render<P, R>(component: (props: P) => R, props: P): R {
      at = 0
      effects = []
      return component(props)
    },
    effects: () => effects,
    useRef<T>(init: T): { current: T } {
      const k = at++
      if (!(k in slots)) slots[k] = { current: init }
      return slots[k] as { current: T }
    },
    useState<T>(init: T): [T, (v: T | ((prev: T) => T)) => void] {
      const k = at++
      if (!(k in slots)) slots[k] = { value: init }
      const slot = slots[k] as { value: T }
      return [slot.value, (v) => void (slot.value = typeof v === 'function' ? (v as (prev: T) => T)(slot.value) : v)]
    },
    useEffect(run: () => unknown): void {
      effects.push(run)
    }
  }
})

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useRef: hooks.useRef, useState: hooks.useState, useEffect: hooks.useEffect }
})
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string) => key, tm: (m: unknown) => String(m) })
}))

import { PluginRailSettings } from './PluginRailSettings'

type Props = Record<string, unknown> & { children?: unknown; className?: string; ref?: ((el: unknown) => void) | { current: unknown } }
function elements(node: unknown): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as ReactElement<Props>
  return [el, ...elements(el.props.children)]
}
const attach = (e: ReactElement<Props> | undefined, el: unknown): void => {
  const ref = e?.props.ref
  if (typeof ref === 'function') ref(el)
  else if (ref) ref.current = el
}

const view = (id: string) => ({ key: `${id}:side` as never, pluginId: id, viewId: 'side', panelId: 'main', title: id, pluginName: id })
const views = [view('db'), view('web'), view('box')]

/** One render with the first checkbox attached as React would, then its effects run. */
function show(over: Record<string, unknown> = {}) {
  const onMove = vi.fn()
  const tree = hooks.render(PluginRailSettings, { views, hidden: [], onToggle: () => {}, onMove, ...over })
  const all = elements(tree)
  const first = { focus: vi.fn() }
  attach(all.find((e) => e.type === 'input'), first)
  for (const run of hooks.effects()) run()
  const rows = all.filter((e) => typeof e.props.className === 'string' && e.props.className.split(' ').includes('plugin-rail-row'))
  const grips = all.filter((e) => e.props.className === 'plugin-rail-grip')
  const list = all.find((e) => e.props.className === 'plugin-rail-list')
  return { first, rows, grips, list, onMove }
}

describe('PluginRailSettings as Settings opens', () => {
  beforeEach(() => hooks.reset())

  it('leaves where the keyboard starts to Settings, which runs after it and would take the focus back anyway', () => {
    expect(show().first.focus).not.toHaveBeenCalled()
  })
})

describe('PluginRailSettings reordering', () => {
  beforeEach(() => hooks.reset())
  const box = { getBoundingClientRect: () => ({ top: 100, height: 30 }) }

  it('moves a dragged row in front of the row under the pointer’s upper half, or after it for the lower half', () => {
    const setData = vi.fn()
    let r = show()
    ;(r.rows[2].props.onDragStart as (e: unknown) => void)({ dataTransfer: { setData, effectAllowed: '' } })
    expect(setData).toHaveBeenCalledWith('text/plain', 'box:side')
    r = show()
    expect(r.rows[2].props.className).toContain('dragging')
    // Over the first row's upper half: in front of it
    ;(r.rows[0].props.onDragOver as (e: unknown) => void)({ preventDefault: () => {}, clientY: 105, currentTarget: box })
    r = show()
    expect(r.rows[0].props.className).toContain('drop-before')
    // A drop on a row bubbles up to the list, which moves it once; a row handling it too would move it twice
    expect(r.rows.some((row) => 'onDrop' in row.props)).toBe(false)
    ;(r.list?.props.onDrop as (e: unknown) => void)({ preventDefault: () => {} })
    expect(r.onMove).toHaveBeenCalledTimes(1)
    expect(r.onMove).toHaveBeenCalledWith(2, 0)
    // The drag is over: no row is marked
    r = show()
    expect(r.rows.some((row) => /dragging|drop-/.test(String(row.props.className)))).toBe(false)
  })

  it('places a row after the one whose lower half the pointer is over', () => {
    let r = show()
    ;(r.rows[0].props.onDragStart as (e: unknown) => void)({ dataTransfer: { setData: () => {}, effectAllowed: '' } })
    r = show()
    ;(r.rows[1].props.onDragOver as (e: unknown) => void)({ preventDefault: () => {}, clientY: 125, currentTarget: box })
    r = show()
    expect(r.rows[1].props.className).toContain('drop-after')
    ;(r.list?.props.onDrop as (e: unknown) => void)({ preventDefault: () => {} })
    expect(r.onMove).toHaveBeenCalledWith(0, 2)
  })

  it('takes a drop in the gap between rows where the line shows, and lets nothing else be dropped there', () => {
    let r = show()
    // Before a drag, the list does not take a drop (a file, a tab)
    const outside = vi.fn()
    ;(r.list?.props.onDragOver as (e: unknown) => void)({ preventDefault: outside })
    expect(outside).not.toHaveBeenCalled()
    ;(r.rows[2].props.onDragStart as (e: unknown) => void)({ dataTransfer: { setData: () => {}, effectAllowed: '' } })
    r = show()
    ;(r.rows[0].props.onDragOver as (e: unknown) => void)({ preventDefault: () => {}, clientY: 125, currentTarget: box })
    r = show()
    // Over the gap under the first row: the list allows the drop, and the line stays after that row
    const allow = vi.fn()
    ;(r.list?.props.onDragOver as (e: unknown) => void)({ preventDefault: allow })
    expect(allow).toHaveBeenCalled()
    ;(r.list?.props.onDrop as (e: unknown) => void)({ preventDefault: () => {} })
    expect(r.onMove).toHaveBeenCalledWith(2, 1)
  })

  it('moves a row one place with the arrow keys on its grip, and gives the focus back to that grip in its new place', () => {
    const r = show()
    const prevent = vi.fn()
    ;(r.grips[1].props.onKeyDown as (e: unknown) => void)({ key: 'ArrowUp', preventDefault: prevent })
    expect(r.onMove).toHaveBeenCalledWith(1, 0)
    expect(prevent).toHaveBeenCalled()
    // The list comes back in its new order: the moved row's grip, now first, takes the focus, the others do not
    const moved = show({ views: [view('web'), view('db'), view('box')] })
    const grips = moved.grips.map(() => ({ focus: vi.fn() }))
    moved.grips.forEach((g, i) => attach(g, grips[i]))
    expect(grips[0].focus).toHaveBeenCalledTimes(1)
    expect(grips[1].focus).not.toHaveBeenCalled()
    expect(grips[2].focus).not.toHaveBeenCalled()
    // Once: the next reading of the list leaves the focus where the person puts it
    const later = show({ views: [view('web'), view('db'), view('box')] })
    const again = { focus: vi.fn() }
    attach(later.grips[0], again)
    expect(again.focus).not.toHaveBeenCalled()
  })

  it('moves down past the next row, and leaves the key alone at the ends and for other keys', () => {
    const r = show()
    ;(r.grips[1].props.onKeyDown as (e: unknown) => void)({ key: 'ArrowDown', preventDefault: () => {} })
    expect(r.onMove).toHaveBeenCalledWith(1, 3)
    const still = vi.fn()
    ;(r.grips[0].props.onKeyDown as (e: unknown) => void)({ key: 'ArrowUp', preventDefault: still })
    ;(r.grips[2].props.onKeyDown as (e: unknown) => void)({ key: 'ArrowDown', preventDefault: still })
    ;(r.grips[1].props.onKeyDown as (e: unknown) => void)({ key: 'Enter', preventDefault: still })
    expect(r.onMove).toHaveBeenCalledTimes(1)
    expect(still).not.toHaveBeenCalled()
  })
})
