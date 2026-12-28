// What a preview guest page may do. Pure so vitest can run it; main/preview/guest.ts wires these
// into Electron's events. The page that runs in the preview is the developer's dev server, but a dev
// server pulls in libraries, CDNs and login redirects — code nobody here wrote — so the guest gets a
// room with nothing of this app in it.
import { isLoopbackUrl } from './url'

/** One partition for every preview tab. Cookies and storage are per origin (port included), so two
 *  projects' dev servers do not see each other's state; the user's own browser is not involved at all. */
export const PREVIEW_PARTITION = 'persist:preview'

/** A sandboxed session's agent browser gets a partition of its own, so its pages carry none of the person's
 *  cookies, storage or logins from `persist:preview`. No `persist:` prefix: Electron keeps such a partition in
 *  memory only, so it starts empty each app run and nothing reaches disk
 *  (https://www.electronjs.org/docs/latest/api/session#sessionfrompartitionpartition-options). One per session
 *  rather than one for all of them, so two sandboxed sessions do not see each other's state either; the cost is
 *  one in-memory session per sandboxed session that opens a page. */
export const SANDBOX_PARTITION_PREFIX = 'agent-sandbox-'

/** One id as part of a partition's name: percent-encoded, with `%` itself carried through, so two ids never meet and
 *  the name stays in the characters the guards accept. */
const encodeId = (id: string): string => encodeURIComponent(id).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))

/** The partition an agent browser tab for `sessionId` lives in. The id is percent-encoded, with `%` itself
 *  carried through, so two ids never meet and the name stays one the guard recognises. */
export function agentPartitionFor(sessionId: string, sandboxed: boolean): string {
  if (!sandboxed) return PREVIEW_PARTITION
  return SANDBOX_PARTITION_PREFIX + encodeId(sessionId)
}

/** A remote preview tab's partition (remote preview design §7.9): one per Runtime and never the preview's own. A page
 *  shown through a forward has the very origin of a local dev server on that port (`http://localhost:5173`), so in
 *  `persist:preview` the two would share cookies, storage and service workers. Persistent, so a sign-in on the remote
 *  dev server survives a restart as one on a local dev server does. */
export const REMOTE_PREVIEW_PARTITION_PREFIX = 'persist:preview-remote-'

export const remotePreviewPartition = (runtimeId: string): string => REMOTE_PREVIEW_PARTITION_PREFIX + encodeId(runtimeId)

/** Is this a Runtime's remote preview partition: the prefix, then a non-empty encoded id. */
export function isRemotePreviewPartition(partition: string | undefined): boolean {
  return (
    typeof partition === 'string' &&
    partition.startsWith(REMOTE_PREVIEW_PARTITION_PREFIX) &&
    /^[A-Za-z0-9._~%-]+$/.test(partition.slice(REMOTE_PREVIEW_PARTITION_PREFIX.length))
  )
}

/** The Runtime a remote preview partition belongs to, or null for any other partition. */
export function runtimeOfPartition(partition: string): string | null {
  if (!isRemotePreviewPartition(partition)) return null
  try {
    return decodeURIComponent(partition.slice(REMOTE_PREVIEW_PARTITION_PREFIX.length))
  } catch {
    return null
  }
}

/** Is this a sandboxed session's partition: the prefix, then a non-empty encoded id. */
export function isSandboxPartition(partition: string | undefined): boolean {
  return (
    typeof partition === 'string' &&
    partition.startsWith(SANDBOX_PARTITION_PREFIX) &&
    /^[A-Za-z0-9._~%-]+$/.test(partition.slice(SANDBOX_PARTITION_PREFIX.length))
  )
}

/** May this <webview> attach? Its partition must be the preview's, a sandboxed session's own or a Runtime's remote preview one, and its initial src must be a web
 *  page or blank — a `file:` or `javascript:` src written into the tag is the one way a page could
 *  reach past the guest, so it is refused before the guest exists. */
export function guestAttachAllowed(p: { src?: string; partition?: string }): boolean {
  if (p.partition !== PREVIEW_PARTITION && !isSandboxPartition(p.partition) && !isRemotePreviewPartition(p.partition)) return false
  const src = p.src ?? ''
  if (src === '' || src === 'about:blank') return true
  return guestNavigationAllowed(src)
}

/** May the guest navigate to `url`? http and https only. */
export function guestNavigationAllowed(url: string): boolean {
  try {
    const p = new URL(url).protocol
    return p === 'http:' || p === 'https:'
  } catch {
    return false
  }
}

/** The port of an address on this computer's loopback, by whichever name; null for any other address. */
export function loopbackPortOf(url: string): number | null {
  if (!isLoopbackUrl(url)) return null
  const u = new URL(url)
  return u.port === '' ? (u.protocol === 'https:' ? 443 : 80) : Number(u.port)
}

/** The local ports a remote preview guest's page may move the whole tab to (remote preview design §7.5), out of its
 *  Runtime's forwards. One that is here on its own number: the number a page names is then the remote's own. And one
 *  this computer gave another number only for a guest whose own page has been on it (`been`), which is the tab that
 *  forward belongs to. To any other page that number names another port of the remote, which nobody opened, so the
 *  move is refused and the person is offered that port instead. */
export function remoteMovePorts(forwards: ReadonlyArray<{ local: number; port: number }>, been: ReadonlySet<number>): number[] {
  return forwards.filter((f) => f.local === f.port || been.has(f.local)).map((f) => f.local)
}

/** May a remote preview tab's page move the whole tab to `url` (remote preview design §7.5)? Any other site, as in every
 *  preview tab (a sign-in round trip). A loopback address only on one of `localPorts`, the ports that are this
 *  Runtime's own for this guest (remoteMovePorts): the tab's own, and a port of the Runtime open on its own number. Any
 *  other loopback port is this computer's, which a remote page's move must never land on, and a page never opens a
 *  forward. */
export function remoteMoveAllowed(url: string, localPorts: readonly number[]): boolean {
  if (!guestNavigationAllowed(url)) return false
  const port = loopbackPortOf(url)
  return port === null || (forwardHost(url) && localPorts.includes(port))
}

/** Whether an address is on a host a preview's ssh listens on (remote preview design §7.4): `127.0.0.1` and `[::1]`,
 *  by number or by a `localhost` name. Every other loopback address (`127.0.0.2`, `0.0.0.0`) is this computer's own
 *  whatever its port: a forward's number there is another program's. */
export function forwardHost(url: string): boolean {
  if (!isLoopbackUrl(url)) return false
  const host = new URL(url).hostname
  return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]'
}

/** What a remote preview guest's main frame may load at all, however the load was started: the page, the tab's Back
 *  and Forward, a reload, the address field (remote preview design A4: never silently this computer's port). Any
 *  other site, and a loopback address only where one of its Runtime's forwards listens (`forwardLocals`). */
export function remoteFrameAllowed(url: string, forwardLocals: readonly number[]): boolean {
  const port = loopbackPortOf(url)
  return port === null || (forwardHost(url) && forwardLocals.includes(port))
}

/** An address that names a local port one of the Runtime's forwards had before it took another (its own was taken
 *  while it was down): the same address on the number that forward has now, which is the page the tab's history
 *  means by it. `nowAt` says that number, or null for a port no forward of the Runtime had. null also for an address
 *  ssh never listened on, and for any other site. */
export function remoteFrameMoved(url: string, nowAt: (port: number) => number | null): string | null {
  if (!forwardHost(url)) return null
  const port = loopbackPortOf(url)
  const now = port === null ? null : nowAt(port)
  if (now === null) return null
  const u = new URL(url)
  u.port = String(now)
  return u.href
}

/** The agent's tab is held to this machine; the user's preview keeps the wider rule. A `click()` on
 *  an external link in the agent's tab is refused here, so the "dev server only" line holds for
 *  navigations the page starts, not only for `open()`. */
export function agentNavigationAllowed(url: string, isAgentGuest: boolean): boolean {
  return isAgentGuest ? isLoopbackUrl(url) : guestNavigationAllowed(url)
}

/** May a page ask for a permission (camera, microphone, notifications, ...)? Only a page served from
 *  this machine — testing a webcam feature on the dev server is the use; granting it to arbitrary
 *  sites is not. */
export function permissionAllowed(requestingUrl: string): boolean {
  return isLoopbackUrl(requestingUrl)
}

/** May a certificate error be waved through? Only for a preview guest, and only for a loopback
 *  address — `https://localhost` with a self-signed (mkcert) certificate is everyday dev HTTPS. The
 *  app's own window never gets this. */
export function certificateAllowed(url: string, contentsType: string): boolean {
  return contentsType === 'webview' && isLoopbackUrl(url)
}
