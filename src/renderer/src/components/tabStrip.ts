/** The arithmetic behind a pane's tab bar (WorkbenchTabs.tsx): how far a tab may shrink, what a wheel
 *  does over the bar, and where the scroll thumb sits. Kept out of the component so each rule has a
 *  test — the component only measures the DOM and hands the numbers here. */
import type { WorkbenchTab } from './WorkbenchTabs'

/** Whether a double-click on a tab opens its name editor: a session tab the pane grid marks renamable (a local Claude or
 *  Codex session's, and an Antigravity or OpenCode session's since release step 7), never a Runtime's session or another
 *  kind of tab, whose label is not a name to change here. */
export function renamesOnDoubleClick(tab: WorkbenchTab): boolean {
  return tab.kind === 'session' && tab.renamable === true
}

/** The narrowest a tab may get: everything but its name at full width, and at least half the name.
 *
 *  `fixed` is what never shrinks — icon, close button, tags, gaps, padding. `nameWidths` is what each
 *  part of the name (the title, a file tab's hint) needs to show in full, which the bar reads as the
 *  part's scrollWidth: that stays the same however squeezed the tab already is, so measuring again
 *  gives the same floor. Half the whole tab was the first rule tried, and it left a short name nothing
 *  at all — the fixed parts alone are wider than half of such a tab. */
export function tabFloor(fixed: number, nameWidths: number[]): number {
  let name = 0
  for (const width of nameWidths) name += width
  return Math.ceil(fixed + name / 2)
}

/** How far a wheel over the bar moves it sideways, or null to leave the wheel to the browser.
 *
 *  A mouse wheel only goes up and down, and the bar only scrolls sideways, so a vertical wheel is
 *  turned into a sideways scroll. A sideways trackpad swipe already scrolls the bar on its own. */
export function wheelShift(deltaX: number, deltaY: number, overflowing: boolean): number | null {
  if (!overflowing || Math.abs(deltaX) >= Math.abs(deltaY)) return null
  return deltaY
}

/** Where the scroll thumb sits along the bar, in the bar's own pixels, or null while every tab fits. */
export function scrollThumb(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number
): { left: number; width: number } | null {
  if (scrollWidth <= clientWidth) return null
  return {
    left: (scrollLeft / scrollWidth) * clientWidth,
    width: (clientWidth / scrollWidth) * clientWidth
  }
}

/** scrollThumb for the bar itself. `clientWidth` is rounded, up as often as down, and a thumb measured by a width rounded
 *  up reaches past the bar, which gives the window a sideways scrollbar: it is kept inside the bar's own width. */
export function thumbOf(
  el: Pick<HTMLElement, 'scrollLeft' | 'scrollWidth' | 'clientWidth'> & { getBoundingClientRect(): { width: number } }
): { left: number; width: number } | null {
  if (el.scrollWidth <= el.clientWidth) return null
  return scrollThumb(el.scrollLeft, el.scrollWidth, Math.min(el.clientWidth, Math.floor(el.getBoundingClientRect().width)))
}
