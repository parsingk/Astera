import { describe, it, expect } from 'vitest'
import { focusBackTarget } from './focusBack'

// Test matrix T17, a plugin installed by keys alone (2026-11-28 screen check): a control turned off while its work ran
// left the focus on nothing, and a plugin removed by keys took its row, and the focus with it.
describe('focusBackTarget', () => {
  const body = { isConnected: true, focus: () => {} }
  const button = { isConnected: true, focus: () => {} }
  const install = { isConnected: true, focus: () => {} }
  const gone = { isConnected: false, focus: () => {} }

  it('gives the focus back to the control the work started from, once the focus is on nothing', () => {
    expect(focusBackTarget(button, () => install, body, body)).toBe(button)
    expect(focusBackTarget(button, () => install, null, body)).toBe(button)
  })

  it('gives it to the fallback when that control left the page with its work (a removed plugin’s row)', () => {
    expect(focusBackTarget(gone, () => install, body, body)).toBe(install)
    expect(focusBackTarget(gone, () => null, body, body)).toBeNull()
  })

  it('leaves a focus something else took, and does nothing when no work was noted', () => {
    expect(focusBackTarget(button, () => install, { isConnected: true }, body)).toBeNull()
    expect(focusBackTarget(gone, () => install, { isConnected: true }, body)).toBeNull()
    expect(focusBackTarget(null, () => install, body, body)).toBeNull()
  })
})
