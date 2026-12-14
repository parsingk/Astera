import { describe, it, expect } from 'vitest'
import { escapeCloses, holdsOrUnder, keepStops, otherDialogOpen, restoreTarget, tabTarget } from './dialogFocus'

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
  const button = { tagName: 'BUTTON', isContentEditable: false, type: 'submit' }

  it('closes on an Escape nothing inside the dialog took', () => {
    expect(escapeCloses(key('Escape'), button)).toBe(true)
    expect(escapeCloses(key('Escape'), null)).toBe(true)
    expect(escapeCloses(key('Enter'), button)).toBe(false)
  })

  // As the port forward dialog: an open list's Escape closes the list (it is marked handled), and a field keeps its own
  it('leaves an Escape that closed something inside it, and one typed in a field', () => {
    expect(escapeCloses(key('Escape', true), button)).toBe(false)
    expect(escapeCloses(key('Escape'), { tagName: 'INPUT', isContentEditable: false, type: 'text' })).toBe(false)
    expect(escapeCloses(key('Escape'), { tagName: 'INPUT', isContentEditable: false, type: 'search' })).toBe(false)
    expect(escapeCloses(key('Escape'), { tagName: 'TEXTAREA', isContentEditable: false, type: 'textarea' })).toBe(false)
    expect(escapeCloses(key('Escape'), { tagName: 'DIV', isContentEditable: true, type: '' })).toBe(false)
  })

  // Review of the fix: Settings is mostly toggles, which keep no Escape of their own
  it('closes from a toggle, a choice or a slider, which type nothing', () => {
    for (const type of ['checkbox', 'radio', 'range']) expect(escapeCloses(key('Escape'), { tagName: 'INPUT', isContentEditable: false, type }), type).toBe(true)
  })
})

// Review of the fix: Settings draws dialogs of its own inside it (an account's removal, a sync), and Escape there closed
// all of Settings, a removal under way included
describe('otherDialogOpen', () => {
  it('says another dialog is open beside or inside this one, so its keys are that one\u2019s', () => {
    const own = { id: 'settings' }
    expect(otherDialogOpen([own], own)).toBe(false)
    expect(otherDialogOpen([own, { id: 'remove account' }], own)).toBe(true)
    expect(otherDialogOpen([], own)).toBe(false)
  })

  // The person, 2026-12-08: a catalog card opens its plugin in a dialog drawn in Settings. Settings gives that dialog its
  // keys, and the dialog does not give them back to the Settings it is drawn in
  it('gives a dialog drawn inside another its own keys, and the one around it none', () => {
    const settings = { id: 'settings' }
    const details = { id: 'plugin details' }
    const holds = (outer: { id: string }, inner: { id: string }): boolean => outer === settings && inner === details
    expect(otherDialogOpen([settings, details], details, holds)).toBe(false)
    expect(otherDialogOpen([settings, details], settings, holds)).toBe(true)
    // One drawn beside it still takes its keys
    expect(otherDialogOpen([settings, details, { id: 'confirm' }], details, holds)).toBe(true)
  })
})

// Review of the fix: of a radio group only the chosen one is a Tab stop, so a group at either end let one Tab out
describe('keepStops', () => {
  const radio = (name: string, checked: boolean) => ({ type: 'radio', name, checked })
  const button = { type: 'submit', name: '', checked: false }

  it('keeps one stop for a radio group: the chosen one, or the first when none is chosen', () => {
    const [a, b, c] = [radio('mode', false), radio('mode', true), radio('mode', false)]
    expect(keepStops([button, a, b, c])).toEqual([button, b])
    const [x, y] = [radio('kind', false), radio('kind', false)]
    expect(keepStops([x, y, button])).toEqual([x, button])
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

describe('holdsOrUnder', () => {
  const node = (contains: boolean, position: number) => ({ contains: () => contains, compareDocumentPosition: () => position }) as never
  it('is true for a backdrop that holds the dialog, or that is drawn before it (it is under it)', () => {
    expect(holdsOrUnder(node(true, 0), {} as Node)).toBe(true)
    // DOCUMENT_POSITION_FOLLOWING: the dialog follows the backdrop in the page
    expect(holdsOrUnder(node(false, 4), {} as Node)).toBe(true)
  })
  it('is false for a backdrop drawn after the dialog, which is above it', () => {
    // DOCUMENT_POSITION_PRECEDING
    expect(holdsOrUnder(node(false, 2), {} as Node)).toBe(false)
  })
})
