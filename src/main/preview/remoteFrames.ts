// Main's own rule on what a remote preview guest's main frame loads (remote preview design A4): a loopback address
// only where one of its Runtime's forwards listens. The page's own moves are held by the guest's will-navigate rule
// (guest.ts); a load the app's window starts (the tab's Back and Forward, a reload, an address the window hands the
// guest) fires no such event, so the request itself is asked here, whoever started it.
import { remoteFrameAllowed } from '../../core/preview/guards'

/** As much of Electron's Session as the rule uses. */
export interface FrameSession {
  webRequest: {
    onBeforeRequest(
      filter: { urls: string[]; types?: Array<'mainFrame'> },
      listener: (details: { url: string }, callback: (response: { cancel?: boolean }) => void) => void
    ): void
  }
}

/** Holds every guest of `ses` to the rule. `locals` is asked on each request: the local ports of the Runtime's forwards
 *  as they are then, so a forward that moved or failed takes its number out of what may load. */
export function guardRemoteFrames(ses: FrameSession, locals: () => readonly number[]): void {
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'], types: ['mainFrame'] }, (d, cb) => cb({ cancel: !remoteFrameAllowed(d.url, locals()) }))
}
