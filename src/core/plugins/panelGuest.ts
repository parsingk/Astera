// What a plugin panel guest may load, attach as and ask (ADR-008), decided apart from Electron so each rule is tested.
// main/plugins/panelGuests.ts listens to Electron and asks these.
import path from 'node:path'
import { pluginSchemeHost } from './manifest'
import { BROKER_LIMITS } from './broker'

/** The privileged scheme a plugin's pages come from, one host per plugin. */
export const PLUGIN_SCHEME = 'astera-plugin'
const PARTITION_PREFIX = 'plugin-'

/** A plugin's own partition, in memory: its storage and cookies are its own and go when the app quits. */
export const pluginPartition = (id: string): string => PARTITION_PREFIX + pluginSchemeHost(id)
export const isPluginPartition = (p: string | undefined): boolean => typeof p === 'string' && p.startsWith(PARTITION_PREFIX)

/** What a plugin page may load: its own files, styles inline, images and fonts from data:, and nothing from the network,
 *  no frame and no inline script. */
export const PLUGIN_UI_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

/** The page a panel loads: the plugin's `ui` on its scheme host, the panel and a one-time token in the query, so one
 *  prepare admits exactly one guest (plugin panels review I3). */
export function pluginPageUrl(id: string, ui: string, panel: string, token: string): string {
  const page = ui.replace(/^\.\//, '').split('/').map(encodeURIComponent).join('/')
  return `${PLUGIN_SCHEME}://${pluginSchemeHost(id)}/${page}?panel=${encodeURIComponent(panel)}&t=${encodeURIComponent(token)}`
}

/** Why no panel of this plugin could be shown, or null: Chromium rewrites a standard scheme's host that reads as an
 *  address (`123` becomes `0.0.0.123`), so every exact check would fail with nothing said (review M4). Node's URL parser
 *  canonicalises an http host the way Chromium does. */
export function pluginHostProblem(id: string): string | null {
  const host = pluginSchemeHost(id)
  let read: string
  try {
    read = new URL(`http://${host}/`).host
  } catch {
    read = ''
  }
  return read === host ? null : `${id} reads as an address, so its panels cannot be shown; rename the plugin`
}

/** A name Windows reads as a device, with or without an extension. */
const DEVICE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\..*)?$/i
const CONTROL = /[\x00-\x1f\x7f]/

/** The file in the plugin's folder a request names, by the URL alone (main resolves symlinks and checks again). 403 for
 *  a request that is not this plugin's or would leave its folder, 404 for a folder, 400 for an address that does not
 *  decode. */
export function pluginFilePath(
  root: string,
  url: string,
  host: string
): { ok: true; file: string } | { ok: false; status: 400 | 403 | 404 } {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { ok: false, status: 400 }
  }
  if (u.protocol !== `${PLUGIN_SCHEME}:` || u.host !== host) return { ok: false, status: 403 }
  let decoded: string
  try {
    decoded = decodeURIComponent(u.pathname)
  } catch {
    return { ok: false, status: 400 }
  }
  if (decoded.includes('\\') || CONTROL.test(decoded)) return { ok: false, status: 403 }
  const parts = decoded.split('/').slice(1)
  if (parts.length === 0 || parts[parts.length - 1] === '') return { ok: false, status: 404 }
  if (parts.some((p) => p === '' || p === '.' || p === '..' || DEVICE.test(p) || /[. ]$/.test(p))) return { ok: false, status: 403 }
  const file = path.join(root, ...parts)
  const rel = path.relative(root, file)
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false, status: 403 }
  return { ok: true, file }
}

/** A panel main agreed to show, with the exact page and partition its guest must use. */
export interface PreparedPanel {
  key: string
  pluginId: string
  panelId: string
  partition: string
  url: string
}

/** How a `<webview>` attaches: a non-plugin partition is the preview rule's to decide; a plugin partition attaches only a
 *  prepared panel's exact page. */
export function panelAttach(
  params: { src?: string; partition?: string },
  prepared: readonly PreparedPanel[]
): { kind: 'preview' } | { kind: 'plugin'; key: string } | { kind: 'refuse' } {
  if (!isPluginPartition(params.partition)) return { kind: 'preview' }
  const match = prepared.find((p) => p.partition === params.partition && p.url === params.src)
  return match ? { kind: 'plugin', key: match.key } : { kind: 'refuse' }
}

/** The bridge's methods: `context` from Phase 2, the panel broker's (PE-B part 1), and the clipboard write (plugin panel
 *  theme design). */
export const BRIDGE_METHODS = [
  'context',
  'net.request',
  'net.cancel',
  'secrets.list',
  'secrets.request',
  'secrets.delete',
  'files.pick',
  'files.read',
  'files.create',
  'files.save',
  'files.onOpen',
  'storage.get',
  'storage.set',
  'storage.delete',
  'storage.keys',
  'host.send',
  'host.onMessage',
  'clipboard.writeText',
  // Plugin agent tools design §5: what agents asked of this plugin, in the panel's project
  'agentCalls',
  // Batch C design §1b: Astera's own window for making a Job from one of the plugin's items
  'jobs.fromSource',
  // Plugin results in tabs: the panel's own tabs (core/plugins/panelTabs.ts)
  'panels.open',
  'panels.update',
  'panels.onOpen'
] as const
export type BridgeMethod = (typeof BRIDGE_METHODS)[number]
/** The payload a call may carry unless its method says more. */
export const BRIDGE_MAX_PAYLOAD = BROKER_LIMITS.payloadDefault
export const BRIDGE_MAX_CALLS_PER_SECOND = 20

/** What each method needs (the design's bridge table): a UI permission the person granted, Host code (`host`), or
 *  nothing; a key press or click in that panel within the last 5 seconds; and the most its payload may be. */
export const BRIDGE_RULES: Record<BridgeMethod, { needs: 'network.request' | 'files.read' | 'files.write' | 'host' | null; gesture: boolean; maxPayload: number }> = {
  context: { needs: null, gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'net.request': { needs: 'network.request', gesture: true, maxPayload: BROKER_LIMITS.payloadLarge },
  'net.cancel': { needs: 'network.request', gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'secrets.list': { needs: 'network.request', gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'secrets.request': { needs: 'network.request', gesture: true, maxPayload: BRIDGE_MAX_PAYLOAD },
  'secrets.delete': { needs: 'network.request', gesture: true, maxPayload: BRIDGE_MAX_PAYLOAD },
  'files.pick': { needs: 'files.read', gesture: true, maxPayload: BRIDGE_MAX_PAYLOAD },
  'files.read': { needs: 'files.read', gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'files.create': { needs: 'files.write', gesture: true, maxPayload: BRIDGE_MAX_PAYLOAD },
  'files.save': { needs: 'files.write', gesture: true, maxPayload: BROKER_LIMITS.payloadLarge },
  'files.onOpen': { needs: 'files.read', gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'storage.get': { needs: null, gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'storage.set': { needs: null, gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'storage.delete': { needs: null, gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'storage.keys': { needs: null, gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'host.send': { needs: 'host', gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'host.onMessage': { needs: 'host', gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'clipboard.writeText': { needs: null, gesture: true, maxPayload: BROKER_LIMITS.payloadLarge },
  agentCalls: { needs: null, gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'jobs.fromSource': { needs: null, gesture: true, maxPayload: BRIDGE_MAX_PAYLOAD },
  'panels.open': { needs: null, gesture: true, maxPayload: BRIDGE_MAX_PAYLOAD },
  'panels.update': { needs: null, gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD },
  'panels.onOpen': { needs: null, gesture: false, maxPayload: BRIDGE_MAX_PAYLOAD }
}

export const isBridgeMethod = (m: unknown): m is BridgeMethod => typeof m === 'string' && (BRIDGE_METHODS as readonly string[]).includes(m)

/** Why a guest may not call `method` now, or null: the permission the person granted, Host code for `host.*`, and for a
 *  gesture method a key press or click main saw on that guest within the last 5 seconds. */
export function bridgeAccessRefusal(method: BridgeMethod, guest: { granted: readonly string[]; hasHost: boolean; lastInputAt: number }, now: number): string | null {
  const rule = BRIDGE_RULES[method]
  if (rule.needs === 'host') {
    if (!guest.hasHost) return `NO_HOST_CODE: ${method} is for a plugin with Host code`
  } else if (rule.needs !== null && !guest.granted.includes(rule.needs)) return `NO_PERMISSION: ${method} needs ${rule.needs}`
  if (rule.gesture && now - guest.lastInputAt > BROKER_LIMITS.gestureMs)
    return `NO_GESTURE: ${method} needs a key press or click in the panel within the last 5 seconds`
  return null
}

/** Why a guest's bridge call is refused, or null when it may be answered. `calls` is that guest's recent call times,
 *  kept here: a call that is answered is counted. */
export function bridgeRefusal(calls: number[], method: unknown, payload: unknown, now: number): string | null {
  // Every call counts, a refused one too, and the rate is asked first: refusals cost main a parse each (review M5)
  while (calls.length > 0 && now - calls[0] >= 1000) calls.shift()
  if (calls.length >= BRIDGE_MAX_CALLS_PER_SECOND) return `TOO_MANY_CALLS: at most ${BRIDGE_MAX_CALLS_PER_SECOND} a second`
  calls.push(now)
  if (!isBridgeMethod(method)) return `UNKNOWN_METHOD: ${String(method)}`
  let size: number
  try {
    size = (JSON.stringify(payload ?? null) ?? '').length
  } catch {
    return 'PAYLOAD_NOT_JSON: the payload cannot be sent as JSON'
  }
  const max = BRIDGE_RULES[method].maxPayload
  if (size > max) return `PAYLOAD_TOO_LARGE: at most ${max} bytes as JSON`
  return null
}
