import type { UpdateStatus } from '../core/types'

/**
 * What the window says before a macOS update closes it.
 *
 * Nothing of Astera can be on screen between the two versions: the installer waits for the app to be gone, and the new
 * one does not run a line of its own code until macOS has read it through. Measured on five updates (2026-12-09 to
 * 2027-01-02, 1.5.14 the last): 7 to 8 s until the new version is launched, and on the last one another 3.3 s until its
 * window, 0.4 s of which was the app's own. Somebody who was told nothing may take that for a crash and open the app by
 * hand, and the installer carries a check that gives the update up then ("Aborting update attempt because there are %lu
 * running instances of the target app"; read in its binary, not tried). So it is said while there is still a window to
 * say it in.
 *
 * Windows is left out: its installer shows a window of its own. So is Linux, where the wait was never measured.
 */

/** How long it stands before the app quits: three short lines read at an ordinary pace. */
export const INSTALL_NOTICE_MS = 2_500

/** The app is still here this long after: the install did not take it down, and the notice covers everything in it. */
export const INSTALL_GIVE_UP_MS = 60_000

export type InstallNotice = {
  /** Shows it and waits until it has been read. True to go on with the quit; false when `still` says no by then (a file
   *  was left unsaved meanwhile), and the install button is back. */
  show(version: string | undefined, still: () => Promise<boolean>): Promise<boolean>
  /** The updater failed: the app stays, so the install button comes back. */
  failed(): void
}

export function createInstallNotice(d: {
  platform: NodeJS.Platform
  push(s: UpdateStatus): void
  /** The state pushed last: whatever came after the notice has already replaced it, and is left alone. */
  last(): UpdateStatus['state'] | null
}): InstallNotice {
  let version: string | undefined
  let giveUp: ReturnType<typeof setTimeout> | null = null
  const down = (): void => {
    if (giveUp) clearTimeout(giveUp)
    giveUp = null
    if (d.last() === 'installing') d.push({ state: 'downloaded', version })
  }
  return {
    async show(v, still) {
      if (d.platform !== 'darwin' || !v) return true
      version = v
      d.push({ state: 'installing', version })
      await new Promise((r) => setTimeout(r, INSTALL_NOTICE_MS))
      if (!(await still())) {
        down()
        return false
      }
      if (giveUp) clearTimeout(giveUp)
      giveUp = setTimeout(down, INSTALL_GIVE_UP_MS)
      return true
    },
    failed: down
  }
}
