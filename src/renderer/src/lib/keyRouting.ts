// Which key presses the app leaves to the element that has focus. These are the rules the global keydown listener
// applied branch by branch before the action registry (ADR-007); they are about where focus is, not about whether
// the action can run, so they stay with the listener while the actions themselves moved to the registry.

import type { ActionId, ActionSpec, Bindings, Chord } from '../../../core/keys/binding'

export type KeyFocus = {
  /** Focus is inside a terminal. */
  inXterm: boolean
  /** Focus is inside the conversation view (its composer is a real <textarea>). */
  inConversation: boolean
  /** Focus is on something that edits text: an input, a textarea, a select, or contenteditable. */
  editable: boolean
  /** Focus is inside the CodeMirror editor (its content is contenteditable). */
  inEditor: boolean
}

export function keyFocusOf(el: Element | null): KeyFocus {
  if (!el) return { inXterm: false, inConversation: false, editable: false, inEditor: false }
  const html = el as HTMLElement
  return {
    inXterm: !!el.closest('.xterm'),
    inConversation: !!el.closest('[data-slot="conversation-pane"]'),
    editable: el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || html.isContentEditable === true,
    inEditor: !!el.closest('.cm-editor')
  }
}

/**
 * True when the focused element keeps this action's key for itself, so the app does nothing with it.
 *
 * - A terminal keeps the key of an action that yields to it (ActionSpec.yieldsToTerminal: Ctrl+W deletes a word
 *   there on win32).
 * - A text field keeps the explorer toggle. The exceptions are the surfaces the app owns that have no such feature
 *   of their own: a terminal, the editor, and the conversation composer, which plays the part xterm plays in the
 *   other view.
 * - A text field keeps pane focus and tab cycling (Ctrl+Shift+arrow selects by word in it), except a terminal and
 *   the composer, which gave that up for pane focus; tab cycling also works from the editor, where the tab bar is
 *   otherwise out of reach.
 */
export function focusKeepsKey(action: ActionId, focus: KeyFocus, yieldsToTerminal: boolean): boolean {
  if (focus.inXterm && yieldsToTerminal) return true
  if (action === 'explorer.toggleMode') {
    return focus.editable && !focus.inConversation && !focus.inXterm && !focus.inEditor
  }
  const tabCycle = action === 'sessionTab.prev' || action === 'sessionTab.next'
  if (tabCycle || action.startsWith('pane.focus')) {
    return focus.editable && !focus.inXterm && !focus.inConversation && !(tabCycle && focus.inEditor)
  }
  return false
}

export type KeyDecision = 'pass' | 'swallow' | 'run'

/**
 * What the global listener does with a matched key. `pass`: leave it to whatever has focus (focus keeps it, or the
 * action has nothing to do). `swallow`: take it and do nothing (a blocked action that keeps its key, see
 * ActionSpec.swallowsWhenBlocked). `run`: take it and run the action.
 */
export function keyDecision(
  spec: Pick<ActionSpec, 'id' | 'yieldsToTerminal' | 'swallowsWhenBlocked'>,
  focus: KeyFocus,
  runnable: boolean
): KeyDecision {
  if (focusKeepsKey(spec.id, focus, spec.yieldsToTerminal)) return 'pass'
  if (runnable) return 'run'
  return spec.swallowsWhenBlocked ? 'swallow' : 'pass'
}

/**
 * Focus inside a page shown in a <webview>: a plugin panel, a browser tab (test matrix T17, finding A1 and its browser
 * follow-up). The page is another renderer the app cannot look into, so it counts as a text field: the keys a field keeps
 * stay the page's.
 */
export const PAGE_FOCUS: KeyFocus = { inXterm: false, inConversation: false, editable: true, inEditor: false }

/**
 * The keys main takes from a page in a <webview> for the app, right now: those the app would run with the focus in a text
 * field. Every other key stays the page's: one a field keeps, and one whose action has nothing to do, even an action
 * that keeps its key then (swallowsWhenBlocked is for a terminal, where an F-key prints an escape sequence; a page is the
 * person's own, where Shift+F10 is its context menu). A key bound to two actions is decided by the first, the one the
 * window's listener runs (findActionForEvent); an action with no key is not asked.
 */
export function pageChords(bindings: Bindings, actions: readonly ActionSpec[], runnable: (id: ActionId) => boolean): Chord[] {
  const claimed = new Set<string>()
  const chords: Chord[] = []
  for (const a of actions) {
    const own = (bindings[a.id] ?? []).filter((c) => !claimed.has(chordKey(c)))
    if (own.length === 0) continue
    for (const c of own) claimed.add(chordKey(c))
    if (keyDecision(a, PAGE_FOCUS, runnable(a.id)) === 'run') chords.push(...own)
  }
  return chords
}

const chordKey = (c: Chord): string => `${c.ctrl}|${c.shift}|${c.alt}|${c.meta}|${c.code}`

/** The action a key handed over from a page is bound to now, or null. */
export function pageKeyAction(bindings: Bindings, chord: Chord, actions: readonly ActionSpec[]): ActionSpec | null {
  const same = (c: Chord): boolean =>
    c.code === chord.code && c.ctrl === chord.ctrl && c.shift === chord.shift && c.alt === chord.alt && c.meta === chord.meta
  return actions.find((a) => bindings[a.id]?.some(same)) ?? null
}
