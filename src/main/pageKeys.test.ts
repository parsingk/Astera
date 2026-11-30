import { describe, it, expect, vi } from 'vitest'
import { createPageKeys } from './pageKeys'

// Test matrix T17, finding A1 and its browser follow-up: a key pressed in a page shown in a <webview> (a plugin panel, a
// browser tab, an agent's browser tab) stays in that page, which is another renderer, so the app's shortcuts did nothing
// there. Main sees the guest's real key presses first (Electron's before-input-event, which a page's own synthetic events
// never reach) and takes the ones the app says are its own right now.
describe('the app’s keys in a page', () => {
  const palette = { ctrl: true, shift: true, alt: false, meta: false, code: 'KeyP' }
  const close = { ctrl: true, shift: false, alt: false, meta: false, code: 'KeyW' }
  const press = (over: Record<string, unknown> = {}) => ({ type: 'keyDown', key: 'P', code: 'KeyP', control: true, shift: true, alt: false, meta: false, isAutoRepeat: false, ...over })
  const guest = () => {
    const listeners = new Map<string, (...a: unknown[]) => void>()
    return {
      on: (ev: string, fn: (...a: unknown[]) => void) => void listeners.set(ev, fn),
      emit: (ev: string, ...a: unknown[]) => listeners.get(ev)?.(...a)
    }
  }
  const watched = () => {
    const keys = createPageKeys()
    const sent: unknown[] = []
    keys.to((c) => void sent.push(c))
    const g = guest()
    keys.watch(g as never)
    /** Sends one key press to the guest; whether the page would see it, and what the app was handed. */
    const key = (over: Record<string, unknown> = {}, on = g) => {
      const e = { preventDefault: vi.fn() }
      const before = sent.length
      on.emit('before-input-event', e, press(over))
      return { pageSees: e.preventDefault.mock.calls.length === 0, handed: sent.slice(before) }
    }
    return { keys, key, sent }
  }

  it('takes the app’s key before the page sees it and hands the app each press once', () => {
    const { keys, key } = watched()
    keys.set([palette, close])
    expect(key()).toEqual({ pageSees: false, handed: [palette] })
    expect(key({ code: 'KeyW', key: 'w', shift: false })).toEqual({ pageSees: false, handed: [close] })
    // Held down: still the app's, but not handed again, as the window's own listener runs no repeat
    expect(key({ isAutoRepeat: true })).toEqual({ pageSees: false, handed: [] })
    // Its key coming up is kept from the page too, which would otherwise learn an app key was pressed; once
    expect(key({ type: 'keyUp' })).toEqual({ pageSees: false, handed: [] })
    expect(key({ type: 'keyUp' })).toEqual({ pageSees: true, handed: [] })
    // Another key coming up is the page's
    expect(key({ type: 'keyUp', code: 'KeyA', key: 'a', control: false, shift: false })).toEqual({ pageSees: true, handed: [] })
  })

  // Review of the browser follow-up: the palette a press opened takes the focus, so that key's key up never comes here
  it('lets a plain press of a key the app took before reach the page, its key up included', () => {
    const { keys, key } = watched()
    keys.set([palette])
    expect(key()).toEqual({ pageSees: false, handed: [palette] })
    // Its key up went to the app's document; later the person types p in the page
    expect(key({ key: 'p', control: false, shift: false })).toEqual({ pageSees: true, handed: [] })
    expect(key({ type: 'keyUp', key: 'p', control: false, shift: false })).toEqual({ pageSees: true, handed: [] })
  })

  it('leaves the page every other key: typing, the same key with other modifiers', () => {
    const { keys, key } = watched()
    keys.set([palette])
    expect(key({ code: 'KeyA', key: 'a', control: false, shift: false })).toEqual({ pageSees: true, handed: [] })
    expect(key({ shift: false })).toEqual({ pageSees: true, handed: [] })
    expect(key({ control: false })).toEqual({ pageSees: true, handed: [] })
    expect(key({ alt: true })).toEqual({ pageSees: true, handed: [] })
    expect(key({ meta: true })).toEqual({ pageSees: true, handed: [] })
    // Neither a key down nor a key up (a character Electron also reports) is the page's
    expect(key({ type: 'char' })).toEqual({ pageSees: true, handed: [] })
  })

  it('takes the keys the app sent last, none before it has sent any, and nothing that is not a key', () => {
    const { keys, key } = watched()
    expect(key()).toEqual({ pageSees: true, handed: [] })
    // Rebound, or no longer the app's right now: the page has it again
    keys.set([palette])
    keys.set([close])
    expect(key()).toEqual({ pageSees: true, handed: [] })
    expect(key({ code: 'KeyW', key: 'w', shift: false })).toEqual({ pageSees: false, handed: [close] })
    // What is not a list of keys takes nothing, and a list's other entries keep only a key's fields
    keys.set('Ctrl+Shift+P')
    expect(key({ code: 'KeyW', key: 'w', shift: false })).toEqual({ pageSees: true, handed: [] })
    keys.set([null, 'Ctrl+W', { ...palette, ctrl: 'yes' }, { code: 7 }, { ...close, extra: 'x' }])
    expect(key()).toEqual({ pageSees: true, handed: [] })
    expect(key({ code: 'KeyW', key: 'w', shift: false })).toEqual({ pageSees: false, handed: [close] })
  })

  it('reads one list for every page it watches, each keeping its own held keys', () => {
    const { keys, key } = watched()
    const second = guest()
    keys.watch(second as never)
    keys.set([palette])
    expect(key({}, second)).toEqual({ pageSees: false, handed: [palette] })
    // The first page never had the key down, so its key coming up is its own
    expect(key({ type: 'keyUp' })).toEqual({ pageSees: true, handed: [] })
    expect(key({ type: 'keyUp' }, second)).toEqual({ pageSees: false, handed: [] })
  })
})
