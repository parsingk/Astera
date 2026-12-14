// The keyboard in a dialog drawn over the workbench (test matrix T17, a plugin installed by keys alone): the focus goes
// into it as it opens, Tab and Shift+Tab go round inside it, Escape closes it, and as it closes the focus goes back to
// what had it before. Without this, Settings opened by Enter on the rail left the focus there, and Tab walked the sidebar,
// the history list and the bottom panel under it, every one still pressable, before reaching it.
import { useEffect, useRef, type RefObject } from 'react'
import { isConfirmOpen } from './confirm'

/**
 * Where Tab goes instead of the browser's next stop, or null to leave it to the browser. `inside` says whether `current`
 * is in the dialog: from inside, only the two ends go round (a step from an element that is no stop of its own, the
 * dialog's box, is the browser's, and lands inside); from outside or from nothing, Tab comes back in at the end it moves
 * toward.
 */
export function tabTarget<T>(stops: readonly T[], current: T | null, back: boolean, inside: boolean): T | null {
  if (stops.length === 0) return null
  const first = stops[0]
  const last = stops[stops.length - 1]
  if (!inside || current === null) return back ? last : first
  if (!back && current === last) return first
  if (back && current === first) return last
  return null
}

/** Inputs that take no typing, so keep no Escape of their own. */
const UNTYPED = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image'])

/** Whether an Escape closes the dialog: not one something inside it took (an open list marks its Escape handled), and not
 *  one typed in a field, which keeps its own, as the port forward dialog does. A toggle is no field. */
export function escapeCloses(
  e: { key: string; defaultPrevented: boolean },
  focused: { tagName: string; isContentEditable: boolean; type?: string } | null
): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false
  if (focused === null) return true
  if (focused.isContentEditable || focused.tagName === 'TEXTAREA') return false
  return focused.tagName !== 'INPUT' || UNTYPED.has((focused.type ?? '').toLowerCase())
}

/** Whether a dialog other than this one is open, drawn beside it or inside it (Settings draws an account's removal and a
 *  sync in itself): its keys are that dialog's then, Escape and Tab alike. One that `holds` this one, the Settings a
 *  plugin's dialog is drawn in (the person, 2026-12-08), is not: the dialog inside keeps its keys. */
export function otherDialogOpen<T>(backdrops: readonly T[], own: T | null, holds: (outer: T, inner: T) => boolean = () => false): boolean {
  return backdrops.some((b) => b !== own && !(own !== null && holds(b, own)))
}

/** The Tab stops among `els` as the browser takes them: of a radio group only the chosen one, or the first when none is. */
export function keepStops<T extends { type: string; name: string; checked: boolean }>(els: readonly T[]): T[] {
  const chosen = new Set(els.filter((el) => el.type === 'radio' && el.checked && el.name !== '').map((el) => el.name))
  const seen = new Set<string>()
  return els.filter((el) => {
    if (el.type !== 'radio' || el.name === '') return true
    if (chosen.has(el.name)) return el.checked
    if (seen.has(el.name)) return false
    seen.add(el.name)
    return true
  })
}

/** What gets the focus back as the dialog closes: what had it before, while it is still in the page and the focus is on
 *  nothing; never over a focus something else took as the dialog closed. */
export function restoreTarget<T extends { isConnected: boolean; focus: () => void }>(
  saved: T | null,
  active: unknown,
  body: unknown
): T | null {
  if (saved === null || saved === body || !saved.isConnected) return null
  return active === null || active === body ? saved : null
}

const STOPS =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'

/** Whether `outer`'s backdrop is no dialog above `inner`'s: it holds it, or it is drawn before it. Backdrops share one layer, so
 *  the one later in the page is on top, and a dialog under it (New Session beneath the Settings 에이전트 목록's link opened
 *  over it) keeps none of the keys. */
export function holdsOrUnder(outer: Pick<Node, 'contains' | 'compareDocumentPosition'>, inner: Node): boolean {
  return outer.contains(inner) || (outer.compareDocumentPosition(inner) & DOCUMENT_POSITION_FOLLOWING) !== 0
}
const DOCUMENT_POSITION_FOLLOWING = 4

/** The dialog's Tab stops in order: the ones drawn and visible, one per radio group. */
function stopsIn(dialog: HTMLElement): HTMLElement[] {
  const drawn = [...dialog.querySelectorAll<HTMLElement>(STOPS)].filter(
    (el) => el.getClientRects().length > 0 && el.tabIndex >= 0 && getComputedStyle(el).visibility !== 'hidden'
  )
  const described = drawn.map((el) => ({
    el,
    type: el instanceof HTMLInputElement ? el.type : '',
    name: el instanceof HTMLInputElement ? el.name : '',
    checked: el instanceof HTMLInputElement && el.checked
  }))
  return keepStops(described).map((d) => d.el)
}

/**
 * Keeps the keyboard in `ref`'s dialog while `open`. `first` names what takes the focus as it opens (the dialog itself
 * when it names nothing). Another dialog open beside it or inside it (a confirm, an account's removal drawn in Settings)
 * keeps its own keys.
 */
export function useDialogFocus(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  o: { first: (dialog: HTMLElement) => HTMLElement | null; onClose: () => void }
): void {
  const latest = useRef(o)
  latest.current = o
  useEffect(() => {
    if (!open) return
    const saved = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = ref.current
    if (dialog) (latest.current.first(dialog) ?? dialog).focus()
    const onKey = (e: KeyboardEvent): void => {
      const d = ref.current
      if (!d || e.defaultPrevented || isConfirmOpen()) return
      if (otherDialogOpen([...document.querySelectorAll('.modal-backdrop')], d.closest('.modal-backdrop'), holdsOrUnder)) return
      const now = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (e.key === 'Tab') {
        // Ctrl+Tab and Alt+Tab are no step through the dialog
        if (e.ctrlKey || e.altKey || e.metaKey) return
        const inside = now !== null && d.contains(now)
        const to = tabTarget(stopsIn(d), inside ? now : null, e.shiftKey, inside)
        if (to) {
          e.preventDefault()
          to.focus()
        }
        return
      }
      if (escapeCloses(e, now && { tagName: now.tagName, isContentEditable: now.isContentEditable, type: now instanceof HTMLInputElement ? now.type : '' })) {
        e.preventDefault()
        latest.current.onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      // After the dialog has left the page and whatever closed it has run, so a focus it gave is kept
      queueMicrotask(() => restoreTarget(saved, document.activeElement, document.body)?.focus())
    }
  }, [open, ref])
}
