import { describe, it, expect } from 'vitest'
import { escapeCloses, restoreTarget, tabTarget } from './dialogFocus'

// Test matrix T17, a plugin installed by keys alone (2026-11-28 screen check): Settings opened from the rail by Enter left
// the focus on the rail, Tab went through the sidebar, the history list and the bottom panel behind it before reaching
// its first entry, Escape did nothing, and closing it left the focus on nothing. A dialog drawn over the workbench keeps
// the keyboard in it instead.
describe('tabTarget', () => {
  const [close, nav, field] = ['close', 'nav', 'field']
  const list = [close, nav, field]

  it('goes round inside the dialog at either end, and leaves every other step to the browser', () => {
    expect(tabTarget(list, field, false, true)).toBe(close)
    expect(tabTarget(list, close, true, true)).toBe(field)
    expect(tabTarget(list, close, false, true)).toBeNull()
    expect(tabTarget(list, nav, true, true)).toBeNull()
  })

  it('brings a focus outside the dialog, or on nothing, back into it at the end Tab moves toward', () => {
    expect(tabTarget(list, 'rail', false, false)).toBe(close)
    expect(tabTarget(list, 'rail', true, false)).toBe(field)
    expect(tabTarget(list, null, false, false)).toBe(close)
  })

  it('leaves the browser a step from inside the dialog that is no stop of its own, and does nothing with no stops', () => {
    // The dialog's own box, say: the browser takes Tab on to the next stop after it, which is inside
    expect(tabTarget(list, 'box', false, true)).toBeNull()
    expect(tabTarget([], 'rail', false, false)).toBeNull()
  })
})

describe('escapeCloses', () => {
  const key = (k: string, defaultPrevented = false) => ({ key: k, defaultPrevented })
  const button = { tagName: 'BUTTON', isContentEditable: false }

  it('closes on an Escape nothing inside the dialog took', () => {
    expect(escapeCloses(key('Escape'), button)).toBe(true)
    expect(escapeCloses(key('Escape'), null)).toBe(true)
    expect(escapeCloses(key('Enter'), button)).toBe(false)
  })

  // As the port forward dialog: an open list's Escape closes the list (it is marked handled), and a field keeps its own
  it('leaves an Escape that closed something inside it, and one typed in a field', () => {
    expect(escapeCloses(key('Escape', true), button)).toBe(false)
    expect(escapeCloses(key('Escape'), { tagName: 'INPUT', isContentEditable: false })).toBe(false)
    expect(escapeCloses(key('Escape'), { tagName: 'TEXTAREA', isContentEditable: false })).toBe(false)
    expect(escapeCloses(key('Escape'), { tagName: 'DIV', isContentEditable: true })).toBe(false)
  })
})

describe('restoreTarget', () => {
  const body = { isConnected: true, focus: () => {} }
  const rail = { isConnected: true, focus: () => {} }

  it('gives the focus back to what had it before the dialog opened, once the focus is on nothing', () => {
    expect(restoreTarget(rail, body, body)).toBe(rail)
    expect(restoreTarget(rail, null, body)).toBe(rail)
  })

  it('leaves a focus something else took as the dialog closed, and an element that is gone or was nothing', () => {
    expect(restoreTarget(rail, { isConnected: true }, body)).toBeNull()
    expect(restoreTarget({ isConnected: false, focus: () => {} }, body, body)).toBeNull()
    expect(restoreTarget(body, body, body)).toBeNull()
    expect(restoreTarget(null, body, body)).toBeNull()
  })
})
