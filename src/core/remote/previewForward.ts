// Remote preview (design §7.1, §7.4): a web address on a remote computer's loopback, read into the port ssh forwards
// and the address the preview tab loads. Pure: main, the renderer and the tests all read these.
// node: no imports — the renderer imports this file.
import { isLoopbackUrl, previewTargetOf } from '../preview/url'

/** What ssh forwards to, on the remote: its own loopback and nothing else (A2). */
export interface RemoteAddress {
  /** `localhost`, or a literal `127.x.y.z` other than `127.0.0.1` kept as written. */
  target: string
  port: number
}

const LOOPBACK_V4 = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/

const portOf = (u: URL): number => (u.port === '' ? (u.protocol === 'https:' ? 443 : 80) : Number(u.port))

/** The remote address a URL names, or null: http or https, a loopback host by the app's one rule, no user or password
 *  in it, and a port a listener can have. `localhost` as the target lets the remote's sshd try `::1` and `127.0.0.1`
 *  both, so a server bound to either is found; only another `127.x.y.z` is kept, since a server bound there is
 *  reached nowhere else. */
export function remoteAddressOf(url: string): RemoteAddress | null {
  if (!isLoopbackUrl(url)) return null
  const u = new URL(url)
  if (u.username !== '' || u.password !== '') return null
  const port = portOf(u)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return { target: LOOPBACK_V4.test(u.hostname) && u.hostname !== '127.0.0.1' ? u.hostname : 'localhost', port }
}

/** The address the tab loads for a remote address: the same one on the forward's local port. The host is kept when it
 *  is a name or `127.0.0.1`; `[::1]` is kept only when this computer listens there; every other form becomes
 *  `127.0.0.1`, because the forward listens on `127.0.0.1` and `[::1]` alone and the address must be one of its own. */
export function localUrlOf(url: string, local: number, o: { ipv6: boolean }): string {
  let u: URL
  try {
    u = new URL(previewTargetOf(url))
  } catch {
    return url
  }
  const host = u.hostname
  const named = host === 'localhost' || host.endsWith('.localhost')
  if (!named && host !== '127.0.0.1' && !(host === '[::1]' && o.ipv6)) u.hostname = '127.0.0.1'
  u.port = String(local)
  return u.href
}

/** The form layout memory keeps (§7.8): a loopback address on the forward's local port gets its remote port back; any
 *  other address (a sign-in page the tab is on, another port) is left as it is. */
export function remoteUrlOf(localUrl: string, a: { port: number; local: number }): string {
  if (a.port === a.local || !isLoopbackUrl(localUrl)) return localUrl
  const u = new URL(localUrl)
  if (portOf(u) !== a.local) return localUrl
  u.port = String(a.port)
  return u.href
}

/** One forward per Runtime, target and port: tabs on the same three share it. */
export const forwardKey = (runtimeId: string, a: RemoteAddress): string => JSON.stringify([runtimeId, a.target, a.port])

/** ssh's own words for the forward: no command, and one listener per loopback family, each on an explicit address
 *  (A3). Both families, so `localhost` in the page's address cannot land on another program's listener on the other. */
export function forwardArgs(f: { local: number; ipv6: boolean; target: string; port: number }): string[] {
  const to = `${f.local}:${f.target}:${f.port}`
  return ['-N', '-L', `127.0.0.1:${to}`, ...(f.ipv6 ? ['-L', `[::1]:${to}`] : [])]
}

export type ForwardLine = 'bind-failed' | 'refused' | 'prohibited' | null

/** What one line of the forward's stderr says. A failed bind counts only when it names `local`: the person's own
 *  config may carry forwards for this host, and theirs failing (a port their own session already holds) is not ours. */
export function forwardLineKind(line: string, local: number): ForwardLine {
  const bind = /^bind \[[^\]]*\]:(\d+): /.exec(line) ?? /cannot listen to port: (\d+)\s*$/.exec(line)
  if (bind) return Number(bind[1]) === local ? 'bind-failed' : null
  if (/open failed: administratively prohibited/.test(line)) return 'prohibited'
  if (/open failed: connect failed/.test(line)) return 'refused'
  return null
}
