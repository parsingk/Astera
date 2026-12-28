// Main's own rule on what a remote preview guest's main frame loads (remote preview design A4): a loopback address
// only where one of its Runtime's forwards listens. The page's own moves are held by the guest's will-navigate rule
// (guest.ts); a load the app's window starts (the tab's Back and Forward, a reload, an address the window hands the
// guest) fires no such event, so the request itself is asked here, whoever started it.
import { remoteFrameAllowed, remoteFrameMoved } from '../../core/preview/guards'

/** As much of Electron's Session as the rule uses. */
export interface FrameSession {
  webRequest: {
    onBeforeRequest(
      filter: { urls: string[]; types?: Array<'mainFrame'> },
      listener: (details: { url: string }, callback: (response: { cancel?: boolean; redirectURL?: string }) => void) => void
    ): void
  }
}

/** Holds every guest of `ses` to the rule. Both are asked on each request, so they say the Runtime's forwards as they
 *  are then: `locals`, the local ports that may load; `nowAt`, the number a forward has now for one it had before it
 *  moved. A load of such an old number is sent on to the same address on the new one, so the entry of the tab's
 *  history that named it becomes that page, and Back goes on behind it. Any other loopback address is cancelled: the
 *  guest then fires no event and keeps the page it had (measured on the real app). */
export function guardRemoteFrames(ses: FrameSession, locals: () => readonly number[], nowAt: (port: number) => number | null): void {
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'], types: ['mainFrame'] }, (d, cb) => {
    if (remoteFrameAllowed(d.url, locals())) return cb({ cancel: false })
    const moved = remoteFrameMoved(d.url, nowAt)
    cb(moved === null ? { cancel: true } : { redirectURL: moved })
  })
}
