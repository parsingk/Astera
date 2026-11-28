// The app's keys pressed in a page shown in a <webview>: a plugin panel (ADR-008), a browser tab, an agent's browser tab
// (test matrix T17, finding A1 and its browser follow-up). Such a page is another renderer, so a key pressed there never
// reaches the app's document and the app's shortcuts did nothing while one had the focus. Electron hands main the guest's
// real key presses before the page sees them (a page's own synthetic events never come here, nor an agent's press(),
// which runs in the page), so a press of one of the app's keys is kept from the page and handed to the app, which runs it
// as it would from a text field.
import type { Chord } from '../core/keys/binding'

/** The fields of Electron's before-input-event payload the app's keys are read from. */
export type KeyInput = { type: string; code: string; control: boolean; shift: boolean; alt: boolean; meta: boolean; isAutoRepeat?: boolean }
/** A guest's WebContents, read through the one member this needs. */
export type KeyGuest = { on: (event: 'before-input-event', fn: (e: { preventDefault: () => void }, input: KeyInput) => void) => unknown }

/** The keys the renderer sent, each kept to a key's fields; anything else in the list is dropped. */
function readChords(list: unknown): Chord[] {
  if (!Array.isArray(list)) return []
  const chords: Chord[] = []
  for (const c of list as unknown[]) {
    const k = c as Partial<Record<keyof Chord, unknown>> | null
    if (typeof k !== 'object' || k === null || typeof k.code !== 'string') continue
    if (typeof k.ctrl !== 'boolean' || typeof k.shift !== 'boolean' || typeof k.alt !== 'boolean' || typeof k.meta !== 'boolean') continue
    chords.push({ ctrl: k.ctrl, shift: k.shift, alt: k.alt, meta: k.meta, code: k.code })
  }
  return chords
}

export function createPageKeys() {
  let appKeys: Chord[] = []
  let sendKey: (chord: Chord) => void = () => {}
  return {
    /** The keys the app takes from a page right now (keys.forPages, from the renderer): what it would run or keep with the
     *  focus in a text field. Every other key stays the page's. */
    set(list: unknown): void {
      appKeys = readChords(list)
    },

    /** Where a press of one of the app's keys in a page goes (ipc.ts, to the renderer). */
    to(fn: (chord: Chord) => void): void {
      sendKey = fn
    },

    /** Watches one guest's key presses from now on. A held key stays the app's without running again, as in the window's
     *  own listener. Its key coming up is kept from the page too, which would otherwise learn that an app key, and which,
     *  was pressed. */
    watch(guest: KeyGuest): void {
      const taken = new Set<string>()
      guest.on('before-input-event', (e, input) => {
        if (input.type === 'keyUp') {
          if (taken.delete(input.code)) e.preventDefault()
          return
        }
        if (input.type !== 'keyDown') return
        const chord = appKeys.find(
          (c) => c.code === input.code && c.ctrl === input.control && c.shift === input.shift && c.alt === input.alt && c.meta === input.meta
        )
        // A press the page gets starts that key afresh: a taken key's own key up can go elsewhere (to the palette it opened),
        // and must not cost the page this one's
        if (!chord) {
          taken.delete(input.code)
          return
        }
        e.preventDefault()
        taken.add(input.code)
        if (!input.isAutoRepeat) sendKey(chord)
      })
    }
  }
}
export type PageKeys = ReturnType<typeof createPageKeys>

/** The app's one watch: the renderer's list is the same for every page. */
export const pageKeys = createPageKeys()
