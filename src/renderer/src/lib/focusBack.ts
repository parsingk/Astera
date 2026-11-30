// A control turned off while its work runs (disabled) loses the focus, and Chromium does not give it back when the control
// is turned on again: the focus is left on nothing (measured on the hidden desktop, test matrix T17). For a keyboard that
// is its place lost after every press. This notes the control a piece of work starts from and gives it the focus back once
// the work is over, unless something else took the focus meanwhile.
import { useCallback, useEffect, useRef } from 'react'
import { restoreTarget } from './dialogFocus'

type Focusable = { isConnected: boolean; focus: () => void }

/** What gets the focus once the work is over: the control it started from, or `fallback` when that control left the page
 *  with the work (a removed plugin's row); nothing while the focus is somewhere, or when no work was noted. */
export function focusBackTarget<T extends Focusable>(saved: T | null, fallback: () => T | null, active: unknown, body: unknown): T | null {
  if (saved === null) return null
  if (saved.isConnected) return restoreTarget(saved, active, body)
  return restoreTarget(fallback(), active, body)
}

/** `idle` says no work is running. Call the function it returns as a piece of work starts. */
export function useFocusBack(idle: boolean, fallback: () => HTMLElement | null = () => null): () => void {
  const saved = useRef<HTMLElement | null>(null)
  const latestFallback = useRef(fallback)
  latestFallback.current = fallback
  useEffect(() => {
    if (!idle) return
    const el = saved.current
    saved.current = null
    focusBackTarget(el, () => latestFallback.current(), document.activeElement, document.body)?.focus()
  }, [idle])
  return useCallback(() => {
    const a = document.activeElement
    if (saved.current === null && a instanceof HTMLElement && a !== document.body) saved.current = a
  }, [])
}
