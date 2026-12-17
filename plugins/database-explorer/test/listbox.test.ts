// The panel's listbox (plugin panel theme design): an app-style list in place of a native <select>, whose OS list does not
// follow the theme. keyStep is its keyboard, DOM-free; attach wires it to a trigger and a list on the page.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { listbox } = loadUi(['lib/listbox.js'])
const LABELS = ['MySQL reader', 'MySQL writer', null, 'Postgres', 'Redis']
const closed = (active = 1) => ({ open: false, active, count: LABELS.length })
const opened = (active = 1) => ({ open: true, active, count: LABELS.length })

describe('the listbox keyboard', () => {
  it('ArrowDown on a closed box opens it on the selected option', () => {
    expect(listbox.keyStep(closed(1), 'ArrowDown', LABELS)).toEqual({ open: true, active: 1, pick: false, close: false })
    expect(listbox.keyStep(closed(3), 'Enter', LABELS)).toEqual({ open: true, active: 3, pick: false, close: false })
    expect(listbox.keyStep(closed(3), ' ', LABELS)).toEqual({ open: true, active: 3, pick: false, close: false })
  })

  it('ArrowDown and ArrowUp move and stop at the ends', () => {
    expect(listbox.keyStep(opened(0), 'ArrowDown', LABELS).active).toBe(1)
    expect(listbox.keyStep(opened(4), 'ArrowDown', LABELS).active).toBe(4)
    expect(listbox.keyStep(opened(1), 'ArrowUp', LABELS).active).toBe(0)
    expect(listbox.keyStep(opened(0), 'ArrowUp', LABELS).active).toBe(0)
  })

  it('Home and End', () => {
    expect(listbox.keyStep(opened(3), 'Home', LABELS).active).toBe(0)
    expect(listbox.keyStep(opened(1), 'End', LABELS).active).toBe(4)
  })

  it('Enter picks and closes', () => {
    expect(listbox.keyStep(opened(3), 'Enter', LABELS)).toEqual({ open: false, active: 3, pick: true, close: true })
  })

  it('Escape closes without picking, and Tab too', () => {
    expect(listbox.keyStep(opened(3), 'Escape', LABELS)).toEqual({ open: false, active: 3, pick: false, close: true })
    expect(listbox.keyStep(opened(3), 'Tab', LABELS)).toEqual({ open: false, active: 3, pick: false, close: true })
    expect(listbox.keyStep(closed(3), 'Escape', LABELS)).toEqual({ open: false, active: 3, pick: false, close: false })
  })

  it('typing jumps to the next label starting with the letters typed', () => {
    expect(listbox.keyStep(opened(0), 'r', LABELS, 'r').active).toBe(4)
    expect(listbox.keyStep(opened(0), 'm', LABELS, 'm').active).toBe(1)
    expect(listbox.keyStep(opened(1), 'm', LABELS, 'm').active).toBe(0)
    expect(listbox.keyStep(opened(0), 'w', LABELS, 'mysql w').active).toBe(1)
    expect(listbox.keyStep(opened(1), 'z', LABELS, 'z').active).toBe(1)
    // On a closed box the jump picks, as a native select does
    expect(listbox.keyStep(closed(0), 'p', LABELS, 'p')).toEqual({ open: false, active: 3, pick: true, close: false })
  })

  it('disabled options are skipped', () => {
    expect(listbox.keyStep(opened(1), 'ArrowDown', LABELS).active).toBe(3)
    expect(listbox.keyStep(opened(3), 'ArrowUp', LABELS).active).toBe(1)
    expect(listbox.keyStep(opened(0), 'End', [null, 'a', null]).active).toBe(1)
    expect(listbox.keyStep(opened(1), 'Home', [null, 'a', 'b']).active).toBe(1)
    // A box opened on a disabled or missing option starts on the first one it can pick
    expect(listbox.keyStep(closed(2), 'ArrowDown', LABELS).active).toBe(0)
    expect(listbox.keyStep(closed(-1), 'ArrowDown', LABELS).active).toBe(0)
  })

  it('answers the other keys with nothing to do', () => {
    expect(listbox.keyStep(opened(1), 'F5', LABELS)).toEqual({ open: true, active: 1, pick: false, close: false })
  })

  it('Space on an open box picks, as Enter does, and joins the letters typed in a moment', () => {
    expect(listbox.keyStep(opened(3), ' ', LABELS)).toEqual({ open: false, active: 3, pick: true, close: true })
    expect(listbox.keyStep(opened(0), ' ', LABELS, 'mysql ').active).toBe(0)
    expect(listbox.keyStep(closed(0), ' ', LABELS, 'mysql ')).toEqual({ open: false, active: 0, pick: true, close: false })
  })
})

describe('moving through tabs and menu items', () => {
  it('the arrows of the list’s direction move one, around the ends; Home and End go to the ends', () => {
    expect(listbox.roveStep(0, 3, 'ArrowRight', false)).toBe(1)
    expect(listbox.roveStep(2, 3, 'ArrowRight', false)).toBe(0)
    expect(listbox.roveStep(0, 3, 'ArrowLeft', false)).toBe(2)
    expect(listbox.roveStep(1, 3, 'ArrowDown', true)).toBe(2)
    expect(listbox.roveStep(0, 3, 'ArrowUp', true)).toBe(2)
    expect(listbox.roveStep(1, 3, 'Home', true)).toBe(0)
    expect(listbox.roveStep(1, 3, 'End', false)).toBe(2)
  })

  it('answers -1 for the other keys, the other direction, and no item focused', () => {
    expect(listbox.roveStep(1, 3, 'ArrowDown', false)).toBe(-1)
    expect(listbox.roveStep(1, 3, 'ArrowRight', true)).toBe(-1)
    expect(listbox.roveStep(1, 3, 'Enter', true)).toBe(-1)
    expect(listbox.roveStep(-1, 3, 'ArrowDown', true)).toBe(-1)
  })
})

// A page of the fewest DOM parts attach uses: elements with attributes, children and listeners, and a document
class FakeEl {
  id = ''
  className = ''
  hidden = false
  textContent = ''
  children: FakeEl[] = []
  parent: FakeEl | null = null
  attrs = new Map<string, string>()
  listeners = new Map<string, Array<(e: unknown) => void>>()
  constructor(public tagName: string, private doc: FakeDoc) {}
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v))
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
  }
  addEventListener(type: string, f: (e: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), f])
  }
  replaceChildren(...c: FakeEl[]): void {
    this.children = c
    for (const x of c) x.parent = this
  }
  append(...c: FakeEl[]): void {
    this.children.push(...c)
    for (const x of c) x.parent = this
  }
  contains(n: FakeEl | null): boolean {
    for (let x = n; x !== null; x = x.parent) if (x === this) return true
    return false
  }
  focus(): void {
    this.doc.activeElement = this
  }
  scrollIntoView(): void {}
  /** Fires `type` here, as a browser would; answers whether a listener prevented the default. */
  fire(type: string, init: Record<string, unknown> = {}): boolean {
    let prevented = false
    const e = { type, key: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: this, preventDefault: () => (prevented = true), ...init }
    for (const f of this.listeners.get(type) ?? []) f(e)
    return prevented
  }
  /** A key press on a button: keydown, then the button's own click for Enter or Space unless the keydown prevented it. */
  press(key: string, mods: Record<string, boolean> = {}): void {
    const prevented = this.fire('keydown', { key, ...mods })
    if (!prevented && (key === ' ' || key === 'Enter') && this.tagName === 'button') this.fire('click')
  }
}
class FakeDoc {
  activeElement: FakeEl | null = null
  listeners: Array<(e: unknown) => void> = []
  createElement(tag: string): FakeEl {
    return new FakeEl(tag, this)
  }
  addEventListener(_type: string, f: (e: unknown) => void, o?: { signal?: AbortSignal }): void {
    this.listeners.push(f)
    o?.signal?.addEventListener('abort', () => (this.listeners = this.listeners.filter((x) => x !== f)))
  }
}

function page(names = ['MySQL reader', 'MySQL writer', 'Postgres', 'Redis'], more: object = {}) {
  const document = new FakeDoc()
  const { listbox: box } = loadUi(['lib/listbox.js'], { document })
  const trigger = document.createElement('button')
  trigger.id = 'conn-picker'
  trigger.setAttribute('aria-label', 'Connections')
  const list = document.createElement('ul')
  list.id = 'conn-list'
  let selected = 1
  const picks: number[] = []
  box.attach(trigger, list, {
    options: () => names.map((label) => ({ label })),
    selected: () => selected,
    onPick: (i: number) => {
      picks.push(i)
      selected = i
    },
    ...more
  })
  return { document, trigger, list, picks }
}

describe('the listbox on a page', () => {
  it('is a combobox whose list is named by it, and points at the option under the keyboard', () => {
    const { trigger, list } = page()
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(list.getAttribute('aria-labelledby')).toBe('conn-picker')
    trigger.press('ArrowDown')
    expect(list.hidden).toBe(false)
    expect(trigger.getAttribute('aria-activedescendant')).toBe('conn-list-1')
  })

  it('takes no Ctrl, Alt or Meta key as type-to-jump', () => {
    const { trigger, picks } = page()
    // Ctrl+R on a closed box would otherwise pick Redis at once (and connect to it)
    trigger.press('r', { ctrlKey: true })
    trigger.press('p', { metaKey: true })
    trigger.press('m', { altKey: true })
    expect(picks).toEqual([])
    trigger.press('p')
    expect(picks).toEqual([2])
  })

  // Structure editor design: its lists are made again with each row, hold hundreds of names, and lie over a table that scrolls
  it('makes its options only while open, says when it opens, and lets go of the page with its signal', () => {
    const gone = new AbortController()
    let opened = 0
    const { document, trigger, list } = page(undefined, { onOpen: () => opened++, signal: gone.signal })
    expect([list.children.length, opened, document.listeners.length]).toEqual([0, 0, 1])
    trigger.press('ArrowDown')
    expect([list.children.length, opened]).toEqual([4, 1])
    trigger.press('Escape')
    expect([list.children.length, opened]).toEqual([0, 1])
    gone.abort()
    expect(document.listeners).toEqual([])
  })

  it('Space on an open list picks the option under the keyboard', () => {
    const { trigger, list, picks } = page()
    trigger.press(' ')
    expect(list.hidden).toBe(false)
    trigger.press('ArrowDown')
    trigger.press(' ')
    expect(picks).toEqual([2])
    expect(list.hidden).toBe(true)
  })
})
