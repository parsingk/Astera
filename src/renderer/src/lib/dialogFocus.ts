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

/** Whether an Escape closes the dialog: not one something inside it took (an open list marks its Escape handled), and not
 *  one typed in a field, which keeps its own, as the port forward dialog does. */
export function escapeCloses(
  e: { key: string; defaultPrevented: boolean },
  focused: { tagName: string; isContentEditable: boolean } | null
): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false
  if (focused === null) return true
  return focused.tagName !== 'INPUT' && focused.tagName !== 'TEXTAREA' && !focused.isContentEditable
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

/** The dialog's Tab stops in order, the ones drawn only. */
function stopsIn(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(STOPS)].filter((el) => el.getClientRects().length > 0 && el.tabIndex >= 0)
}

/**
 * Keeps the keyboard in `ref`'s dialog while `open`. `first` names what takes the focus as it opens (the dialog itself
 * when it names nothing). A confirm open over it keeps its own keys, and a dialog of its own over it (another backdrop)
 * keeps its own Tab.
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
      const now = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (e.key === 'Tab') {
        const over = now?.closest('.modal-backdrop')
        if (over && !over.contains(d)) return
        const inside = now !== null && d.contains(now)
        const to = tabTarget(stopsIn(d), inside ? now : null, e.shiftKey, inside)
        if (to) {
          e.preventDefault()
          to.focus()
        }
        return
      }
      if (escapeCloses(e, now)) {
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
