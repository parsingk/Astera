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
})
