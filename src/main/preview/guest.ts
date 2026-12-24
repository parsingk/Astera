// Wires the preview guest guards (core/preview/guards.ts decides; this file only listens). The
// <webview> in a browser tab is the developer's dev server, plus whatever that page pulls in — so it
// runs sandboxed, in its own partition, with no preload, and cannot open windows or leave http(s).
import { app, session, type BrowserWindow } from 'electron'
import type { PanelGuests } from '../plugins/panelGuests'
import type { PageKeys } from '../pageKeys'
import type { RemoteGuests } from './remoteGuests'
import {
  PREVIEW_PARTITION,
  agentNavigationAllowed,
  certificateAllowed,
  guestAttachAllowed,
  loopbackPortOf,
  permissionAllowed,
  remoteMoveAllowed,
  remoteMovePorts
} from '../../core/preview/guards'

/** The permission rule for one partition's session. A sandboxed session's partition (core/preview/guards.ts)
 *  is held to it as the person's preview partition is. */
export function guardPartition(partition: string): void {
  const previewSession = session.fromPartition(partition)
  previewSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    // Never openExternal: a page's frame would hand any scheme to the operating system (plugin panels review M1)
    callback(permission !== 'openExternal' && permissionAllowed(details.requestingUrl))
  })
  previewSession.setPermissionCheckHandler((_wc, _permission, requestingOrigin) =>
    permissionAllowed(requestingOrigin)
  )
}

export function installPreviewGuards(
  win: BrowserWindow,
  isAgentGuest: (webContentsId: number) => boolean,
  plugins?: PanelGuests,
  keys?: Pick<PageKeys, 'watch'>,
  /** Remote preview tabs (remote preview design §7.5): which Runtime a guest's pages come from, and the local ports
   *  that are that Runtime's own. */
  remote?: Pick<RemoteGuests, 'runtimeOf' | 'ports'>
): void {
  // The renderer's <webview> tag can carry any attribute; whatever it says, the guest gets these
  // preferences and no preload. A src outside http(s)/blank, or a foreign partition, never attaches.
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    // The element's webpreferences can name another partition than its own attribute, and Electron builds the guest in
    // that one: such a guest never attaches, whichever rule would have taken it (plugin panels review I1)
    const asked = (prefs as { partition?: string }).partition
    if (asked !== undefined && asked !== params.partition) {
      e.preventDefault()
      return
    }
    // A plugin partition is the panel guests' (ADR-008): a prepared panel attaches with Astera's bridge, anything else in
    // one never does; every other partition keeps the preview rule below
    const decision = plugins ? plugins.decideAttach(params, prefs) : 'preview'
    if (decision === 'refuse') {
      e.preventDefault()
      return
    }
    if (decision === 'plugin') return
    delete prefs.preload
    delete prefs.enableBlinkFeatures
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.contextIsolation = true
    prefs.sandbox = true
    prefs.webSecurity = true
    // What the element's webpreferences could otherwise turn on in a dev server's page (plugin panels review I1)
    prefs.webviewTag = false
    prefs.allowRunningInsecureContent = false
    prefs.experimentalFeatures = false
    // A guest's background is see-through unless this says otherwise, and the stage behind it is the app's dark one: a
    // page that names no background (a bare HTML page, an API's JSON) showed its black text on it. Off, the page gets
    // the browser's own canvas, white or its colour scheme's
    prefs.transparent = false
    if (!guestAttachAllowed(params)) e.preventDefault()
  })
  win.webContents.on('did-attach-webview', (_e, guest) => {
    // A plugin panel's guest is the panel guests' to hold; it never reaches the preview's popup routing
    if (plugins?.attached(guest)) return
    // A key pressed in the page never reaches the app's document: the app's own are taken from it, in the person's tab
    // and an agent's alike (main/pageKeys.ts; an agent's press() runs in the page and never comes here)
    keys?.watch(guest)
    // No Bluetooth device is picked for a page: with no listener Electron takes the first one in range
    guest.on('select-bluetooth-device', (ev, _devices, callback) => {
      ev.preventDefault()
      callback('')
    })
    // The loopback ports this guest's own page has been on. A remote preview tab's first load is its own forward's
    // local port, so that port is in here even when this computer gave it another number than the remote's; another
    // forward's moved port never is, unless the guest was sent there (remoteMovePorts)
    const been = new Set<number>()
    guest.on('did-navigate', (_e, url) => {
      const port = loopbackPortOf(url)
      if (port !== null) been.add(port)
    })
    // No windows of its own. The address goes to the renderer, whose link rule routes it — the same
    // shape as ipc.ts's `send`, guarded the same way. It says which guest asked: a remote preview tab's
    // new window belongs to that tab's Runtime, and only the renderer knows which tab holds the guest.
    guest.setWindowOpenHandler(({ url }) => {
      if (!win.isDestroyed()) win.webContents.send('preview:popup', { url, guestId: guest.id, remote: remote?.runtimeOf(guest) != null })
      return { action: 'deny' }
    })
    // Both events, because Electron splits one navigation in two. `will-navigate` is the address the
    // page asks for; `will-redirect` is where a server sends it partway through — a 302. Guarding only
    // the first leaves the whole rule to the other end: a dev server answering with a redirect walks
    // an agent's tab straight off this machine, and the agent never asked for anywhere but localhost.
    // Electron 41 hands the listener a details object carrying the address, and still passes the
    // older positional `url` beside it as `@deprecated`. The details object is read first, and the
    // positional one is only the fallback — the same order buffers.ts's onNav reads its arguments in,
    // and for the same reason: when the deprecated arguments go, `url` here is `undefined`. This path
    // fails closed rather than open (an empty address is not this machine, so the navigation is
    // refused), but a preview tab that refuses every link is still broken.
    //
    // A remote preview tab's guest has one more rule (remote preview design §7.5). Its page may leave for
    // another site and come back, but a loopback address is this computer's unless its port is one of the
    // Runtime's own forwards: a move of the whole tab there would show a program of this computer under
    // the Runtime's name, and a page must never be what opens a forward. Such a move is refused and the
    // renderer is told, so the person can open that port themselves. A frame inside the page is left
    // alone, as the page's own requests are.
    const holdToRule = (e: Electron.Event<{ url?: string; isMainFrame?: boolean }>, url?: string): void => {
      const to = e.url ?? url ?? ''
      if (!agentNavigationAllowed(to, isAgentGuest(guest.id))) return e.preventDefault()
      const runtimeId = remote?.runtimeOf(guest) ?? null
      if (!remote || runtimeId === null || e.isMainFrame === false) return
      if (remoteMoveAllowed(to, remoteMovePorts(remote.ports(runtimeId), been))) return
      e.preventDefault()
      if (!win.isDestroyed()) win.webContents.send('preview:otherPort', { url: to, guestId: guest.id })
    }
    guest.on('will-navigate', (e, url) => holdToRule(e, url))
    guest.on('will-redirect', (e, url) => holdToRule(e, url))
  })
  // Camera, microphone, notifications and the rest: a page from this machine may ask; others are refused.
  // Both handlers, because Electron splits the question in two. A prompting request (getUserMedia,
  // Notification.requestPermission) goes to the request handler; a synchronous check
  // (navigator.permissions.query, enumerateDevices) goes to the check handler, and an unset check
  // handler falls back to Electron's default rather than to this rule — so installing only the first
  // would enforce "this machine only" on one of the two paths.
  guardPartition(PREVIEW_PARTITION)
  // Dev HTTPS (mkcert) on localhost is waved through; the app's own window and any other host are not.
  app.on('certificate-error', (e, wc, url, _error, _certificate, callback) => {
    const ok = certificateAllowed(url, wc.getType())
    if (ok) e.preventDefault()
    callback(ok)
  })
}
