// Plugin panel guests in main (ADR-008): the renderer asks for a panel, this checks a fresh Host plugin list and sets
// the plugin's session up once; the preview's attach guard (main/preview/guest.ts) asks it how a plugin partition's
// <webview> attaches and hands it the guest; the bridge's channel (ipc.ts, through ipcGuard) asks it to answer a call.
// The rules themselves are core/plugins/panelGuest.ts.
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import {
  PLUGIN_SCHEME,
  PLUGIN_UI_CSP,
  bridgeAccessRefusal,
  bridgeRefusal,
  isBridgeMethod,
  panelAttach,
  pluginFilePath,
  pluginHostProblem,
  pluginPageUrl,
  pluginPartition,
  type BridgeMethod,
  type PreparedPanel
} from '../../core/plugins/panelGuest'
import { INVISIBLE, contributionKey, pluginSchemeHost } from '../../core/plugins/manifest'
import { BROKER_LIMITS, type OriginAccess, type PanelAnswer, type PanelAsk } from '../../core/plugins/broker'
import { readPanelOpen, readPanelUpdate, type PanelOpenMessage, type PanelOpenRefusedMessage, type PanelPlace, type PanelUpdateMessage } from '../../core/plugins/panelTabs'
import type { PluginsCallAnswer } from '../../core/types'
import type { PanelAsker } from './panelAsk'
import { SOURCE_ID_MAX, isItemId } from '../../core/sources/answers'
import { GITHUB_SOURCE_ID } from '../../core/github/issueSource'
import type { PanelFileGuest, PanelFiles } from './panelFiles'
import { shownName, unusablePlugin, type PanelRefusalCode, type PluginRow } from '../../core/plugins/pluginRows'
import type { PluginAudit } from '../../core/plugins/pluginAudit'
import type { KeyGuest, KeyInput } from '../pageKeys'
import { PANEL_THEME_VARIABLES, panelThemeCss, panelThemeVars } from '../../core/theme/panelTheme'
import { DEFAULT_THEME_ID, themeById } from '../../core/theme/themes'

type SessionLike = {
  protocol: { handle: (scheme: string, handler: (req: { url: string }) => Promise<Response>) => void }
  setPermissionRequestHandler: (fn: (wc: unknown, permission: string, callback: (ok: boolean) => void) => void) => void
  setPermissionCheckHandler: (fn: () => boolean) => void
  setDevicePermissionHandler?: (fn: () => boolean) => void
  setBluetoothPairingHandler?: (fn: (details: unknown, callback: (r: { confirmed: boolean }) => void) => void) => void
  on: (event: 'will-download', fn: (e: { preventDefault: () => void }) => void) => void
  setProxy: (config: { proxyRules: string; proxyBypassRules: string }) => Promise<void>
  clearStorageData: () => Promise<void>
  clearCache: () => Promise<void>
}
type GuestLike = {
  id: number
  session: unknown
  setWindowOpenHandler: (fn: () => { action: 'deny' }) => void
  setWebRTCIPHandlingPolicy?: (policy: 'disable_non_proxied_udp') => void
  on: ((event: 'will-navigate' | 'will-redirect', fn: (e: { preventDefault: () => void; url?: string }, url?: string) => void) => void) &
    ((event: 'select-bluetooth-device', fn: (e: { preventDefault: () => void }, devices: unknown, callback?: (id: string) => void) => void) => void) &
    ((event: 'before-input-event', fn: (e: { preventDefault: () => void }, input: KeyInput) => void) => void) &
    ((event: 'input-event', fn: (e: unknown, input: { type?: string }) => void) => void)
  once: (event: 'destroyed', fn: () => void) => void
  /** To the guest's page, on the bridge's event channel (PE-B part 1). */
  send?: (channel: string, ...args: unknown[]) => void
  forcefullyCrashRenderer?: () => void
  close?: () => void
}
export type GuestIdentity = { pluginId: string; host: string }
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8'
}

/** Where a panel loads the app's typefaces (core/theme/panelTheme.ts writes the @font-face rules that name it). */
const FONT_PATH = '/__astera__/fonts/'

export type PanelGuests = ReturnType<typeof createPanelGuests>

/** How long a prepared page waits for its guest before it no longer admits one. */
const PREPARED_TTL_MS = 60_000

/** What a plugin guest attaches with: these and nothing the element asked for (security gate review I1). */
const PLUGIN_GUEST_PREFERENCES = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  webviewTag: false,
  disablePopups: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false
}
/** The keys of the element's preferences a plugin guest keeps: where it lives and its zoom. */
const KEPT_PREFERENCES = new Set(['partition', 'zoomFactor'])
/** The proxy a plugin session gets: one that refuses, loopback included, so WebRTC's TURN and anything else that could
 *  leave the page goes nowhere (review I4, measured with the WebRTC policy below: no candidate, nothing sent). */
const DEAD_PROXY = { proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '<-loopback>' }

/** What the broker reads of the plugin a page was prepared for (PE-B part 1): its grant, whether it has Host code, how
 *  people know it and the panel, and the project the tab gave, whatever `workspace.read` says. */
type BrokerFacts = { granted: string[]; hasHost: boolean; pluginName: string; panelTitle: string; projectRoot?: string; source?: boolean }
/** `installedAt` is the copy a page was prepared from: a reinstall since makes it stale (Phase 2 step 4b). `place` is where
 *  the window draws it: the sidebar, the panel's tab, or a tab it opened for one thing. */
type Prepared = PreparedPanel & BrokerFacts & { host: string; project?: { root: string; name: string }; at: number; installedAt?: number; place: PanelPlace }
type Snapshot = BrokerFacts & { pluginId: string; panelId: string; host: string; project?: { root: string; name: string }; installedAt?: number; place: PanelPlace }

/** What a live guest is, and what the broker keeps of it: when main last saw the person's key press or click on it, its
 *  requests in flight (main's keys), which pushes it listens to, and how to reach its page. */
type Guest = {
  snapshot: Snapshot
  calls: number[]
  close: () => void
  lastInputAt: number
  /** Whether the person's last press or click already opened a tab: each opens one (`panels.open`). */
  openUsed: boolean
  requests: Set<string>
  listens: { files: boolean; host: boolean; panels: boolean }
  send: (channel: string, ...args: unknown[]) => void
  /** Aborted when the guest goes: its open prompt leaves the screen and nothing follows it (final review I7). */
  ctl: AbortController
}

/** Where the broker's calls go once main's own checks pass (ipc.ts sets it, beside the plugin list). */
export type PanelBroker = {
  /** The Host's `plugins-panel` command: an op and its arguments. */
  host: (op: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<PluginsCallAnswer>
  /** The Host's `plugins-grant-origin`: a grant the person made answering a prompt. */
  grantOrigin: (a: { id: string; origin: string; access: OriginAccess; private: boolean }) => Promise<PluginsCallAnswer>
  ask: PanelAsker['ask']
  /** The files a panel was given, by handle (panelFiles.ts). */
  files?: Pick<PanelFiles, 'pick' | 'read' | 'create' | 'save' | 'offer' | 'fileOf' | 'forget'>
  /** Opens the Jobs view's window for making a Job from a source item, in a project (batch C design §1b). */
  openSourceJob?: (a: { projectPath: string; source: string; item: string }) => void
  /** Asks the window for a panel's tab, and tells it what a tab changed of itself (core/plugins/panelTabs.ts). */
  openPanel?: (a: PanelOpenMessage) => void
  updatePanel?: (a: PanelUpdateMessage) => void
  /** Tells the window a file opened in a panel was turned down by the panel's tab, whose own project does not hold it. */
  openRefused?: (a: PanelOpenRefusedMessage) => void
}

/** How long a file the person opened in a panel waits for that panel to listen. */
const OPEN_WAIT_MS = 60_000

/** The input main counts as the person acting in a guest: a key or a button going down (before-input-event and
 *  input-event, which page script cannot raise). */
const GESTURE_INPUTS = new Set(['mouseDown', 'rawKeyDown', 'keyDown', 'touchStart'])
/** How long an answer to a consent prompt stands in for a check that ran before it (final review m5). */
const ANSWERED_MS = 60_000
/** A secret name the plugin's store keeps (host/plugins/pluginData.ts): checked before the person is asked for a value. */
const SECRET_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,72}$/
/** Host answers that mean no Host answered: said to the panel as HOST. */
const HOST_GONE = new Set(['HOST_NOT_RUNNING', 'HOST_LOST'])
const CONTROL = /[\x00-\x1f\x7f-\x9f]/
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The Host's plugin list as panels read it: its rows, 'safeMode' when Safe Mode hides every plugin (none removed), or
 *  null when it could not be read. */
export type PanelPluginList = PluginRow[] | 'safeMode' | null

export function createPanelGuests(d: {
  /** The Host's plugin list. */
  listPlugins?: () => Promise<PanelPluginList>
  fromPartition: (partition: string) => SessionLike
  bridgePreload: string
  /** The app's own typefaces (out/renderer/fonts), served to every panel at FONT_PATH (plugin panel theme design). */
  fontsDir: string
  /** Electron's clipboard, written for a panel's `clipboard.writeText` and never read (plugin panel theme design). */
  clipboard: { writeText(text: string): Promise<void> | void }
  trustGuest: (contents: { id: number; once: (event: 'destroyed', fn: () => void) => unknown }, guest: GuestIdentity) => void
  untrustGuest: (id: number) => void
  now: () => number
  /** A fresh one-time token for each prepared page. */
  token: () => string
  /** The plugin audit log (Workspace & Plugin Platform V2 spec E3): panels opened, bridge calls and attaches refused. */
  audit?: PluginAudit
  /** The app's own log: what nobody asked about, such as a wipe that failed. */
  log?: (m: string) => void
  /** Takes the app's keys from a live guest's page (main/pageKeys.ts). */
  watchKeys?: (guest: KeyGuest) => void
}) {
  let listPlugins = d.listPlugins ?? (async () => [])
  /** The app's language, once ipc.ts says where it comes from; until then a panel's context names none. */
  let langOf: (() => string) | null = null
  /** The theme panels draw from (plugin panel theme design): the default theme's table until the renderer sends the one
   *  it applied. A panel's preload asks for it at start and is sent each new one. */
  let themeCssText = panelThemeCss(panelThemeVars(themeById(DEFAULT_THEME_ID)))
  /** Prepared pages by their exact URL: each admits one guest, once (review I3). */
  const prepared = new Map<string, Prepared>()
  /** The folder each plugin host serves, while its plugin is usable; forgetting it takes it away. */
  const roots = new Map<string, string>()
  /** Partitions whose session is set up, and which partition a session object is. */
  const setUp = new Set<string>()
  const partitionOfSession = new Map<unknown, string>()
  /** The attach the guard just allowed in a partition, for the guest Electron hands over in the same call. */
  const pending = new Map<string, Prepared>()
  /** Live guests: what they were prepared as, their recent call times, and how to close them. */
  const guests = new Map<number, Guest>()
  /** Where the broker's calls go; null until ipc.ts sets it. */
  let broker: PanelBroker | null = null
  /** The origins the person refused each plugin in this run: asked again only in a later run (design, consent prompt). */
  const refusedOrigins = new Map<string, Set<string>>()
  /** The consent asks open, by plugin and origin: a second request to the origin waits for the same answer. */
  const asking = new Map<string, Promise<OriginAccess | 'refuse' | 'later'>>()
  /** The plugins with a prompt or picker open: one at a time, so one click cannot queue a flood of them (final review I5). */
  const asksOpen = new Set<string>()
  /** Recent consent answers by plugin and origin, for a request whose check ran before the grant was written. */
  const answered = new Map<string, { access: OriginAccess; at: number }>()
  /** Files the person opened in a panel ("Open in <panel>", or a tab a panel opened for one: `key`) that wait for a guest
   *  of that tab to listen. */
  let pendingOpens: { pluginId: string; panelId: string; key?: string; file: string; at: number }[] = []
  /** Which plugin a partition is, for an audit record of an attach refused in it. Kept after a wipe: it is only a name. */
  const pluginOfPartition = new Map<string, string>()
  /** The install each partition this run prepared was prepared from, until its storage is wiped: a plugin no longer
   *  listed, or listed as another install (removed and installed again, final review I2), is wiped when either is seen. */
  const known = new Map<string, { pluginId: string; installId?: string }>()
  /** A wipe under way, which a prepare in the same partition waits for (final review M7). */
  const wiping = new Map<string, Promise<void>>()

  const refusedHere = (status: number): Response => new Response(null, { status })

  /** One of the app's own typefaces under FONT_PATH: a .woff2 inside fontsDir, or 404. Never a file of the plugin's. */
  const serveFont = async (rest: string): Promise<Response> => {
    let name: string
    try {
      name = decodeURIComponent(rest)
    } catch {
      return refusedHere(404)
    }
    if (!name.endsWith('.woff2') || name.includes(String.fromCharCode(92)) || name.split('/').some((p) => p === '' || p === '.' || p === '..')) return refusedHere(404)
    const [realDir, realFile] = await Promise.all([fs.realpath(d.fontsDir).catch(() => null), fs.realpath(path.join(d.fontsDir, name)).catch(() => null)])
    if (realDir === null || realFile === null) return refusedHere(404)
    const rel = path.relative(realDir, realFile)
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return refusedHere(404)
    const stat = await fs.stat(realFile).catch(() => null)
    if (!stat?.isFile()) return refusedHere(404)
    return new Response(await fs.readFile(realFile), {
      status: 200,
      headers: { 'content-type': 'font/woff2', 'content-security-policy': PLUGIN_UI_CSP, 'x-content-type-options': 'nosniff' }
    })
  }

  /** Serves one plugin host's files: inside its folder, links resolved and checked again, with the CSP header; and the
   *  app's typefaces at FONT_PATH. */
  const serve = (host: string) => async (req: { url: string }): Promise<Response> => {
    const root = roots.get(host)
    if (root === undefined) return refusedHere(403)
    let pathname = ''
    try {
      pathname = new URL(req.url).pathname
    } catch {
      return refusedHere(403)
    }
    if (pathname.startsWith(FONT_PATH)) return serveFont(pathname.slice(FONT_PATH.length))
    const named = pluginFilePath(root, req.url, host)
    if (!named.ok) return refusedHere(named.status)
    const [realRoot, realFile] = await Promise.all([fs.realpath(root).catch(() => null), fs.realpath(named.file).catch(() => null)])
    if (realRoot === null || realFile === null) return refusedHere(404)
    const rel = path.relative(realRoot, realFile)
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return refusedHere(403)
    const stat = await fs.stat(realFile).catch(() => null)
    if (!stat?.isFile()) return refusedHere(404)
    const type = TYPES[path.extname(realFile).toLowerCase()] ?? 'application/octet-stream'
    return new Response(await fs.readFile(realFile), {
      status: 200,
      headers: { 'content-type': type, 'content-security-policy': PLUGIN_UI_CSP, 'x-content-type-options': 'nosniff' }
    })
  }

  /** A plugin that can no longer show panels: its files are no longer served, its prepared pages admit nobody, and its
   *  open panels lose the bridge and are closed (ADR-008 §6, review I2). With `wipe`, for a plugin removed, its session's
   *  storage and cache go too, so the same plugin installed again in this app run starts with nothing (Phase 2 gate); a
   *  session never set up in this run holds nothing, as a plugin session keeps nothing after the app quits. */
  const forget = (pluginId: string, o?: { wipe?: true }): void => {
    roots.delete(pluginSchemeHost(pluginId))
    for (const [url, p] of prepared) if (p.pluginId === pluginId) prepared.delete(url)
    for (const [id, g] of guests) {
      if (g.snapshot.pluginId !== pluginId) continue
      guests.delete(id)
      d.untrustGuest(id)
      endRequests(g, id)
      g.close()
    }
    // After its pages are closed, so none writes into the session as it is cleared (final review M7)
    const partition = pluginPartition(pluginId)
    if (o?.wipe && setUp.has(partition)) {
      const s = d.fromPartition(partition)
      const wipe = Promise.all([s.clearStorageData(), s.clearCache()]).then(
        () => undefined,
        (e: unknown) => d.log?.(`the panel storage of ${pluginId} could not be cleared: ${e instanceof Error ? e.message : String(e)}`)
      )
      wiping.set(partition, wipe)
      void wipe.then(() => {
        if (wiping.get(partition) === wipe) wiping.delete(partition)
      })
      // Wiped once: a refresh after this does not find it again
      known.delete(partition)
    }
  }

  /** The Host's answer to a broker op, or the error the guest gets: `CODE: sentence`, HOST when no Host answered. */
  async function hostCall(op: string, args: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> {
    if (!broker) throw new Error('HOST: the Host cannot be asked yet')
    let a: PluginsCallAnswer
    try {
      a = await broker.host(op, args, timeoutMs)
    } catch (e) {
      throw new Error(`HOST: ${messageOf(e)}`)
    }
    if (a.ok) return a.body
    throw new Error(`${HOST_GONE.has(a.code) ? 'HOST' : a.code}: ${a.message}`)
  }

  /** A guest gone: its requests in flight end, their answers could reach no one else, and its file handles go. */
  function endRequests(g: Guest, guestId?: number): void {
    g.ctl.abort()
    for (const key of g.requests) void hostCall('net-cancel', { plugin: g.snapshot.pluginId, key }).catch(() => {})
    g.requests.clear()
    if (guestId !== undefined) broker?.files?.forget(guestId)
  }

  /** The guest as the files see it: the project its tab gave. */
  const fileGuest = (id: number, g: Guest): PanelFileGuest => ({
    id,
    pluginName: g.snapshot.pluginName,
    panelTitle: g.snapshot.panelTitle,
    root: g.snapshot.projectRoot,
    signal: g.ctl.signal
  })

  /** Runs `fn`, which asks the person something, as the plugin's one open ask; BUSY while another is open. */
  async function oneAsk<T>(g: Guest, fn: () => Promise<T>): Promise<T> {
    const plugin = g.snapshot.pluginId
    if (asksOpen.has(plugin)) throw new Error(`BUSY: ${g.snapshot.pluginName} is already asking you something`)
    asksOpen.add(plugin)
    try {
      return await fn()
    } finally {
      asksOpen.delete(plugin)
    }
  }

  /** A file the person picked or named in Astera's own window is their click for this panel: the save that follows has
   *  its 5 seconds from that answer, not from the click that opened the window (2026-12-08 Mac check). A cancel is not. */
  const answeredInAstera = (g: Guest, answer: unknown): void => {
    if (answer === null || answer === undefined) return
    g.lastInputAt = d.now()
    g.openUsed = false
  }

  /** Asks the person, for this guest: the ask ends when the guest goes. */
  const askFor = (g: Guest, a: PanelAsk): Promise<PanelAnswer | null> => (broker ? broker.ask(a, { signal: g.ctl.signal }) : Promise.resolve(null))

  /** A guest that went while it waited: nothing it asked for goes on. */
  const stillThere = (guestId: number): void => {
    if (!guests.has(guestId)) throw new Error('PANEL_GONE')
  }

  const filesOf = (): NonNullable<PanelBroker['files']> => {
    const f = broker?.files
    if (!f) throw new Error('HOST: files cannot be opened yet')
    return f
  }

  /** The key of the tab a guest draws: undefined for the panel's own tab, null for one that is not a tab. */
  const tabKey = (g: Guest): string | undefined | null => (g.snapshot.place.view === 'tab' ? g.snapshot.place.key : null)

  /** Hands each waiting file to the newest guest of its tab that listens: never to the panel's view in the sidebar, whose
   *  tab would open blank beside it. A guest with no project leaves the file waiting, for its minute: a tab opened with no
   *  project (while a remote project was in view) is given the file's project by the window and loads again, and the
   *  guest it loads then is the one that can open it (plugin "remote unsupported" marks, final review I2). A guest with a
   *  project that does not hold the file is the end of it, since a tab keeps the project it has: the window is told, and
   *  the file let go. */
  async function deliverOpens(): Promise<void> {
    const f = broker?.files
    if (!f) return
    const now = d.now()
    pendingOpens = pendingOpens.filter((o) => now - o.at < OPEN_WAIT_MS)
    const listener = (o: (typeof pendingOpens)[number]): [number, Guest] | undefined =>
      [...guests.entries()].reverse().find(([, g]) => g.snapshot.pluginId === o.pluginId && g.snapshot.panelId === o.panelId && tabKey(g) === o.key && g.listens.files)
    let again = false
    for (const o of [...pendingOpens]) {
      const target = listener(o)
      if (!target) continue
      pendingOpens = pendingOpens.filter((x) => x !== o)
      const [id, g] = target
      const h = await f.offer(fileGuest(id, g), o.file)
      if (h) g.send('plugin-ui.event', 'files.open', h)
      else if (g.snapshot.projectRoot !== undefined) broker?.openRefused?.({ pluginId: o.pluginId, panelId: o.panelId, file: o.file })
      else if (!pendingOpens.includes(o)) {
        pendingOpens.push(o)
        // A newer guest that began to listen meanwhile found nothing waiting: it is offered the file now
        const now = listener(o)
        if (now !== undefined && now[0] !== id) again = true
      }
    }
    if (again) await deliverOpens()
  }

  /** Opens one of the panel's own tabs, or brings it forward and tells its page what it was asked for now
   *  (`panels.open`). The plugin, the panel and the project are the calling guest's. */
  function openTab(guestId: number, g: Guest, p: Record<string, unknown>): { opened: true } {
    const s = g.snapshot
    const { file: handle, ...asked } = readPanelOpen(p)
    const window = broker?.openPanel
    if (!window) throw new Error('NOT_SUPPORTED: this window cannot open a panel’s tab')
    // One click must not fill the workbench with tabs
    if (g.openUsed) throw new Error('NO_GESTURE: panels.open opens one tab for each key press or click')
    let of: Pick<PanelOpenMessage, 'key' | 'title' | 'hint' | 'data' | 'file'> = asked
    if (handle !== undefined) {
      const file = filesOf().fileOf(fileGuest(guestId, g), handle)
      // The page never learns a path, so it cannot say which tab is this file's: the key is made from the path here
      of = { title: path.basename(file), ...asked, key: `file:${createHash('sha256').update(file).digest('hex').slice(0, 16)}`, file }
    }
    g.openUsed = true
    const target = [...guests.values()].find((x) => x.snapshot.pluginId === s.pluginId && x.snapshot.panelId === s.panelId && x.snapshot.projectRoot === s.projectRoot && tabKey(x) === of.key)
    // What the tab keeps stays its own: its page says what it took of this (panels.update)
    if (target && target !== g && of.key !== undefined) {
      const { place } = target.snapshot
      if (target.listens.panels) target.send('plugin-ui.event', 'panels.open', tabOf({ key: of.key, data: of.data }))
      else if (place.view === 'tab' && of.data !== undefined) place.asked = of.data
    }
    window({ pluginId: s.pluginId, panelId: s.panelId, panelTitle: s.panelTitle, pluginName: s.pluginName, projectRoot: s.projectRoot ?? '', ...of, live: target !== undefined })
    return { opened: true }
  }
  /** A keyed tab as its page reads it. */
  const tabOf = (place: { key: string; data?: string }): { key: string; data?: unknown } => ({ key: place.key, ...(place.data !== undefined ? { data: JSON.parse(place.data) as unknown } : {}) })

  /** Asks the person about an origin the plugin may not reach yet, once per plugin and origin at a time; a refusal
   *  holds for this run. Throws REFUSED, or NOT_GRANTED when reading was allowed and the request sends. */
  async function consent(guestId: number, g: Guest, origin: string, need: OriginAccess, place: 'public' | 'loopback' | 'private'): Promise<void> {
    const s = g.snapshot
    const plugin = s.pluginId
    const refusedLine = `REFUSED: the person did not allow ${s.pluginName} to reach ${origin}`
    if (refusedOrigins.get(plugin)?.has(origin)) throw new Error(refusedLine)
    const key = `${plugin} ${origin}`
    // An answer just given stands in for a check that ran before its grant was written
    const prior = answered.get(key)
    if (prior && d.now() - prior.at < ANSWERED_MS && place === 'public' && (need === 'read' || prior.access === 'send')) return
    let asked = asking.get(key)
    if (!asked) {
      const b = broker
      // Only a click on Refuse holds for the run: a prompt closed, timed out or never shown asks again next time
      asked = oneAsk(g, async (): Promise<OriginAccess | 'refuse' | 'later'> => {
        const a = b ? await askFor(g, { kind: 'origin', pluginName: s.pluginName, origin, place, need }) : null
        const access = a !== null && 'origin' in a ? a.origin : 'later'
        if (access === 'refuse') {
          let set = refusedOrigins.get(plugin)
          if (!set) refusedOrigins.set(plugin, (set = new Set()))
          set.add(origin)
          return 'refuse'
        }
        if (access === 'later' || !b) return 'later'
        const r = await b.grantOrigin({ id: plugin, origin, access, private: place !== 'public' })
        if (!r.ok) throw new Error(`${HOST_GONE.has(r.code) ? 'HOST' : r.code}: ${r.message}`)
        answered.set(key, { access, at: d.now() })
        return access
      })
      asking.set(key, asked)
      const done = (): void => {
        if (asking.get(key) === asked) asking.delete(key)
      }
      asked.then(done, done)
    }
    const access = await asked
    stillThere(guestId)
    if (access === 'refuse') throw new Error(refusedLine)
    if (access === 'later') throw new Error(`NOT_ANSWERED: the person did not answer whether ${s.pluginName} may reach ${origin}`)
    if (need === 'send' && access === 'read') throw new Error(`NOT_GRANTED: ${origin} was allowed for reading only`)
  }

  async function netRequest(guestId: number, g: Guest, p: Record<string, unknown>): Promise<unknown> {
    const plugin = g.snapshot.pluginId
    const id = p.id
    if (typeof id !== 'string' || id === '' || id.length > 64) throw new Error('BAD_REQUEST: a request needs an id of 1 to 64 characters')
    const request: Record<string, unknown> = {}
    for (const k of ['method', 'url', 'headers', 'body', 'timeoutMs']) if (p[k] !== undefined) request[k] = p[k]
    const key = `${guestId}:${id}`
    if (g.requests.has(key)) throw new Error('BAD_REQUEST: a request with this id is in flight')
    // An origin refused in this run is not even checked: the Host looks nothing up for it (final review C1)
    let origin: string | null = null
    try {
      origin = new URL(String(request.url)).origin
    } catch {
      origin = null
    }
    if (origin !== null && refusedOrigins.get(plugin)?.has(origin)) throw new Error(`REFUSED: the person did not allow ${g.snapshot.pluginName} to reach ${origin}`)
    const check = await hostCall('net-check', { plugin, request })
    if (check.ok !== true) {
      // A new origin, or a granted name that turned out to be this computer or the local network: the person is asked
      if (check.code !== 'NOT_GRANTED' && check.code !== 'PRIVATE_ADDRESS') throw new Error(`${String(check.code)}: ${String(check.message)}`)
      await consent(guestId, g, String(check.origin), check.need === 'send' ? 'send' : 'read', check.place === 'loopback' || check.place === 'private' ? check.place : 'public')
    }
    stillThere(guestId)
    g.requests.add(key)
    try {
      const timeout = typeof request.timeoutMs === 'number' ? Math.min(request.timeoutMs, BROKER_LIMITS.timeoutMaxMs) : BROKER_LIMITS.timeoutMs
      return await hostCall('net', { plugin, key, request }, timeout + 5_000)
    } finally {
      g.requests.delete(key)
    }
  }

  async function secretRequest(guestId: number, g: Guest, p: Record<string, unknown>): Promise<unknown> {
    const s = g.snapshot
    const plugin = s.pluginId
    const { name, label } = p
    if (typeof name !== 'string' || !SECRET_NAME.test(name) || name.endsWith('.'))
      throw new Error('BAD_REQUEST: a secret’s name is letters, digits, _, - and ., at most 73, not starting or ending with .')
    if (typeof label !== 'string' || label.trim() === '' || label.length > BROKER_LIMITS.secretLabelMax || CONTROL.test(label) || INVISIBLE.test(label))
      throw new Error(`BAD_REQUEST: a secret’s label is 1 to ${BROKER_LIMITS.secretLabelMax} characters on one line`)
    if (!Array.isArray(p.origins) || p.origins.length === 0) throw new Error('BAD_REQUEST: secrets.request needs the origins the secret may be sent to')
    const origins = p.origins
    return oneAsk(g, async () => {
      const held = ((await hostCall('origins-held', { plugin, origins })).held ?? []) as string[]
      if (held.length === 0) throw new Error(`NOT_GRANTED: none of those origins is one ${s.pluginName} may reach`)
      const a = await askFor(g, { kind: 'secret', pluginName: s.pluginName, name, label: label.trim(), origins: held })
      stillThere(guestId)
      const entered = a !== null && 'secret' in a ? a.secret : null
      if (!entered) throw new Error(`REFUSED: the person did not enter ${name}`)
      const kept = entered.origins.filter((o) => held.includes(o))
      if (kept.length === 0) throw new Error(`REFUSED: the person left no origin for ${name}`)
      return { secrets: (await hostCall('secret-set', { plugin, name, value: entered.value, origins: kept })).secrets }
    })
  }

  /** A broker method, once main's checks passed (the plugin is the guest's, never the payload's). */
  async function brokerCall(guestId: number, g: Guest, method: BridgeMethod, payload: unknown): Promise<unknown> {
    const s = g.snapshot
    const plugin = s.pluginId
    const p = isObject(payload) ? payload : {}
    switch (method) {
      // What agents asked of this plugin, in the project this tab was prepared in, never one the payload names
      case 'agentCalls':
        return { calls: (await hostCall('agent-calls', { plugin, ...(s.projectRoot !== undefined ? { project: s.projectRoot } : {}) })).calls }
      case 'net.request':
        return netRequest(guestId, g, p)
      case 'net.cancel':
        return hostCall('net-cancel', { plugin, key: `${guestId}:${String(p.id)}` })
      case 'secrets.list':
        // The same shape as secrets.request and secrets.delete answer (PE-B part 2), before any release has the broker
        return { secrets: (await hostCall('secrets-list', { plugin })).secrets }
      case 'secrets.request':
        return secretRequest(guestId, g, p)
      case 'secrets.delete':
        return { secrets: (await hostCall('secret-delete', { plugin, name: p.name })).secrets }
      case 'storage.get': {
        // A missing key is undefined, a stored null is null (final review m3)
        const r = await hostCall('storage', { plugin, action: 'get', key: p.key })
        return r.found === true ? r.value : undefined
      }
      case 'storage.set':
        await hostCall('storage', { plugin, action: 'set', key: p.key, value: p.value })
        return null
      case 'storage.delete':
        await hostCall('storage', { plugin, action: 'delete', key: p.key })
        return null
      case 'storage.keys':
        return (await hostCall('storage', { plugin, action: 'keys' })).keys
      case 'host.send':
        // Past the Host's own 15 s for the plugin, so its answer to a slow plugin is not lost on the way (final review m9)
        return (await hostCall('host-send', { plugin, panel: s.panelId, message: p.message }, 20_000)).reply
      case 'host.onMessage':
        g.listens.host = true
        return null
      case 'files.onOpen':
        g.listens.files = true
        await deliverOpens()
        return null
      case 'files.pick': {
        const picked = await oneAsk(g, () => filesOf().pick(fileGuest(guestId, g), p))
        if (!guests.has(guestId)) filesOf().forget(guestId)
        stillThere(guestId)
        answeredInAstera(g, picked)
        return picked
      }
      case 'files.read':
        return filesOf().read(fileGuest(guestId, g), p.handle)
      case 'files.create': {
        const made = await oneAsk(g, () => filesOf().create(fileGuest(guestId, g), p))
        if (!guests.has(guestId)) filesOf().forget(guestId)
        stillThere(guestId)
        answeredInAstera(g, made)
        return made
      }
      // Astera's own window for making a Job from one of this plugin's items (batch C design §1b): the plugin's own source,
      // in the project this tab was prepared in, never a source or a project the payload names; the person makes the Job
      case 'jobs.fromSource': {
        // A plugin named github is hidden behind the built-in GitHub issues source, which the window would pick instead
        if (s.source !== true || plugin === GITHUB_SOURCE_ID) throw new Error(`NOT_A_SOURCE: ${s.pluginName} has no job source`)
        const item = p.itemId
        // The job sources' own rule for an item id (sources/answers.ts): a source never lists another
        if (typeof item !== 'string' || !isItemId(item)) throw new Error(`BAD_VALUE: an item id is text of 1 to ${SOURCE_ID_MAX} characters with no control character`)
        if (s.projectRoot === undefined) throw new Error('NO_PROJECT: this panel was opened in no project')
        if (!broker?.openSourceJob) throw new Error('NOT_SUPPORTED: this window cannot make Jobs')
        broker.openSourceJob({ projectPath: s.projectRoot, source: plugin, item })
        d.audit?.record({ plugin, event: 'source-job-opened', detail: `panel ${s.panelId}` })
        return { opened: true }
      }
      case 'panels.open':
        return openTab(guestId, g, p)
      case 'panels.update': {
        const { place } = s
        if (place.view !== 'tab' || place.key === undefined) throw new Error('NOT_A_TAB: panels.update is for a tab opened with panels.open')
        const changed = readPanelUpdate(p)
        if (changed.data !== undefined) place.data = changed.data
        broker?.updatePanel?.({ pluginId: plugin, panelId: s.panelId, key: place.key, ...changed })
        return null
      }
      case 'panels.onOpen': {
        g.listens.panels = true
        const { place } = s
        if (place.view === 'tab' && place.key !== undefined && place.asked !== undefined) {
          g.send('plugin-ui.event', 'panels.open', tabOf({ key: place.key, data: place.asked }))
          delete place.asked
        }
        return null
      }
      case 'clipboard.writeText': {
        if (typeof p.text !== 'string') throw new Error('BAD_VALUE: clipboard.writeText takes a string')
        await d.clipboard.writeText(p.text)
        d.audit?.record({ plugin, event: 'clipboard-written', detail: `${p.text.length} characters` })
        return null
      }
      case 'files.save': {
        const saved = await filesOf().save(fileGuest(guestId, g), p.handle, p.text, { revision: p.revision })
        d.audit?.record({ plugin, event: 'file-saved', detail: `panel ${s.panelId}` })
        return saved
      }
      default:
        throw new Error(`UNKNOWN_METHOD: ${String(method)}`)
    }
  }

  async function setUpSession(partition: string, host: string): Promise<void> {
    if (setUp.has(partition)) return
    setUp.add(partition)
    const s = d.fromPartition(partition)
    partitionOfSession.set(s, partition)
    s.protocol.handle(PLUGIN_SCHEME, serve(host))
    // A plugin page asks for nothing: camera, notifications, devices and the rest are refused, asked either way
    s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    s.setPermissionCheckHandler(() => false)
    s.setDevicePermissionHandler?.(() => false)
    s.setBluetoothPairingHandler?.((_details, callback) => callback({ confirmed: false }))
    // No download: Electron would answer one with a Save As dialog under Astera's name (review I5)
    s.on('will-download', (e) => e.preventDefault())
    await s.setProxy(DEAD_PROXY)
  }

  /** A change this app is making to a plugin (off, remove, replace), which a prepare waits for: a tab asking again right
   *  after it must see the plugin as the change leaves it (plugin dev and test final review M4). */
  const holds = new Map<string, Promise<unknown>>()

  return {
    /** Holds the plugin's prepares until `change` settles; answers `change`. */
    hold<T>(pluginId: string, change: Promise<T>): Promise<T> {
      const settled = change.then(
        () => undefined,
        () => undefined
      )
      holds.set(pluginId, settled)
      void settled.then(() => {
        if (holds.get(pluginId) === settled) holds.delete(pluginId)
      })
      return change
    },

    /** Where the Host's plugin list comes from (ipc.ts, once its plugins route exists). */
    listFrom(fn: () => Promise<PanelPluginList>): void {
      listPlugins = fn
    },

    /** The theme table the renderer applied: its public names only, each a string of at most 300 characters without
     *  ; { } < or > (it is written into a <style>), sent to every open panel when it changed. Anything that is not a table
     *  is ignored. */
    setPanelTheme(vars: unknown): void {
      if (!isObject(vars)) return
      const kept: Record<string, string> = {}
      for (const name of PANEL_THEME_VARIABLES) {
        const v = vars[name]
        if (typeof v === 'string' && v.length <= 300 && !/[;{}<>]/.test(v)) kept[name] = v
      }
      const css = panelThemeCss(kept)
      // The renderer applies the same theme again (its plugin list arriving at start): no panel redraws for nothing
      if (css === themeCssText) return
      themeCssText = css
      for (const g of guests.values()) g.send('plugin-ui.event', 'theme', themeCssText)
    },

    /** The <style> text a panel's preload writes at start (the guest sync channel 'plugin-ui.theme'). */
    themeCss(): string {
      return themeCssText
    },

    /** Where the app's language comes from (ipc.ts), read at each `context` call: the person can change it meanwhile. */
    langFrom(fn: () => string): void {
      langOf = fn
    },

    /** Agrees to show a panel: the page (with a one-time token) and partition its guest must use, or why not. */
    async prepare(
      pluginId: string,
      panelId: string,
      projectRoot: string | null,
      place: PanelPlace = { view: 'tab' }
    ): Promise<{ ok: true; url: string; partition: string } | { ok: false; code: PanelRefusalCode; reason: string }> {
      await holds.get(pluginId)
      const list = await listPlugins()
      // A Host that cannot answer says nothing about the plugin: nothing is forgotten (review M3)
      if (list === null) return { ok: false, code: 'host', reason: 'the Host’s plugin list could not be read' }
      // Safe Mode hides the plugin, it does not remove it: its panels close as for one turned off, keeping its storage
      if (list === 'safeMode') {
        forget(pluginId)
        return { ok: false, code: 'safeMode', reason: 'Safe Mode is on: no plugin draws' }
      }
      const p = list.find((r) => r.id === pluginId)
      const why = unusablePlugin(pluginId, p)
      if (why !== null || !p) {
        forget(pluginId, p ? undefined : { wipe: true })
        return { ok: false, ...(why ?? { code: 'missing', reason: `no plugin ${pluginId} is installed` }) }
      }
      // An unknown panel of a usable plugin is refused alone: its other panels and its files stay as they were
      const panel = p.contributes?.panels.find((x) => x.id === panelId)
      if (!panel) return { ok: false, code: 'noPanel', reason: `${pluginId} contributes no panel ${panelId}` }
      const host = pluginSchemeHost(pluginId)
      const addressProblem = pluginHostProblem(pluginId)
      if (addressProblem !== null) return { ok: false, code: 'address', reason: addressProblem }
      const partition = pluginPartition(pluginId)
      // Removed and installed again since this run prepared it, whenever that was: the old page's storage goes first
      const before = known.get(partition)
      if (before && before.installId !== p.installId) forget(pluginId, { wipe: true })
      await wiping.get(partition)
      pluginOfPartition.set(partition, pluginId)
      known.set(partition, { pluginId, ...(p.installId !== undefined ? { installId: p.installId } : {}) })
      const url = pluginPageUrl(pluginId, p.ui as string, panelId, d.token())
      roots.set(host, p.dir)
      await setUpSession(partition, host)
      const now = d.now()
      for (const [u, x] of prepared) if (now - x.at > PREPARED_TTL_MS) prepared.delete(u)
      const workspaceRead = p.permissions.includes('workspace.read')
      const project = workspaceRead && projectRoot !== null ? { root: projectRoot, name: path.basename(projectRoot) } : undefined
      prepared.set(url, {
        key: contributionKey(pluginId, panelId),
        pluginId,
        panelId,
        partition,
        url,
        host,
        at: now,
        granted: [...p.permissions],
        hasHost: p.trust === 'trusted',
        pluginName: shownName(p),
        panelTitle: panel.title,
        ...((p.capabilities ?? []).includes('job-source') ? { source: true } : {}),
        ...(projectRoot !== null ? { projectRoot } : {}),
        ...(project ? { project } : {}),
        ...(p.installedAt !== undefined ? { installedAt: p.installedAt } : {}),
        place
      })
      // A tab opened for a file waits for its page as "Open in" does; asked for twice, it gets the file once
      if (place.view === 'tab' && place.file !== undefined && p.permissions.includes('files.read')) {
        const { key, file } = place
        pendingOpens = pendingOpens.filter((o) => o.pluginId !== pluginId || o.panelId !== panelId || o.key !== key)
        pendingOpens.push({ pluginId, panelId, ...(key !== undefined ? { key } : {}), file, at: now })
      }
      return { ok: true, url, partition }
    },

    /** How a `<webview>` attaches (the preview guard's will-attach-webview): a plugin partition attaches a prepared page's
     *  exact URL once, with preferences rebuilt from Astera's own; anything else in a plugin partition is refused. */
    decideAttach(params: { src?: string; partition?: string }, webPreferences: object): 'preview' | 'plugin' | 'refuse' {
      const decision = panelAttach(params, [...prepared.values()])
      const entry = decision.kind === 'plugin' ? prepared.get(params.src as string) : undefined
      if (decision.kind === 'preview') return 'preview'
      if (!entry) {
        // Recorded without the query, which may hold a page's one-time token
        const plugin = pluginOfPartition.get(params.partition as string) ?? (params.partition as string)
        d.audit?.record({ plugin, event: 'attach-refused', detail: (params.src ?? '').split('?')[0] }, `${plugin} attach`)
        return 'refuse'
      }
      prepared.delete(entry.url)
      const prefs = webPreferences as Record<string, unknown>
      for (const k of Object.keys(prefs)) if (!KEPT_PREFERENCES.has(k)) delete prefs[k]
      Object.assign(prefs, PLUGIN_GUEST_PREFERENCES, { preload: d.bridgePreload })
      const partition = entry.partition
      pending.set(partition, entry)
      // will-attach and did-attach run in one call: an attach Electron abandons leaves nothing for the next guest
      queueMicrotask(() => {
        if (pending.get(partition) === entry) pending.delete(partition)
      })
      return 'plugin'
    },

    /** Takes a guest that attached in a plugin partition (did-attach-webview); false for any other guest. Every guest in
     *  a plugin partition opens no window, picks no Bluetooth device and sends nothing over WebRTC; one with no prepared
     *  page behind it also gets no trust and goes nowhere (review I1). */
    attached(webContents: object): boolean {
      // Electron's WebContents, read through the few members this needs
      const guest = webContents as GuestLike
      const partition = partitionOfSession.get(guest.session)
      if (partition === undefined) return false
      const entry = pending.get(partition)
      pending.delete(partition)
      guest.setWindowOpenHandler(() => ({ action: 'deny' }))
      guest.setWebRTCIPHandlingPolicy?.('disable_non_proxied_udp')
      guest.on('select-bluetooth-device', (e, _devices, callback) => {
        e.preventDefault()
        callback?.('')
      })
      if (!entry) {
        const nowhere = (e: { preventDefault: () => void }): void => e.preventDefault()
        guest.on('will-navigate', nowhere)
        guest.on('will-redirect', nowhere)
        return true
      }
      const snapshot: Snapshot = {
        pluginId: entry.pluginId,
        panelId: entry.panelId,
        host: entry.host,
        granted: entry.granted,
        hasHost: entry.hasHost,
        pluginName: entry.pluginName,
        panelTitle: entry.panelTitle,
        ...(entry.source === true ? { source: true } : {}),
        ...(entry.projectRoot !== undefined ? { projectRoot: entry.projectRoot } : {}),
        ...(entry.project ? { project: entry.project } : {}),
        ...(entry.installedAt !== undefined ? { installedAt: entry.installedAt } : {}),
        place: entry.place
      }
      // close() alone leaves a guest's page drawn with its scripts running (measured): its renderer is ended first
      guests.set(guest.id, {
        snapshot,
        calls: [],
        close: () => {
          guest.forcefullyCrashRenderer?.()
          guest.close?.()
        },
        lastInputAt: -Infinity,
        openUsed: false,
        requests: new Set(),
        listens: { files: false, host: false, panels: false },
        send: (channel, ...args) => guest.send?.(channel, ...args),
        ctl: new AbortController()
      })
      // The person acting in this guest, as main sees it: a page's script cannot raise these (PE-B part 1, gesture)
      guest.on('input-event', (_e, input) => {
        const rec = guests.get(guest.id)
        if (!rec || typeof input?.type !== 'string' || !GESTURE_INPUTS.has(input.type)) return
        rec.lastInputAt = d.now()
        rec.openUsed = false
      })
      d.trustGuest(guest as never, { pluginId: entry.pluginId, host: entry.host })
      d.audit?.record({ plugin: entry.pluginId, event: 'panel-opened', detail: `panel ${entry.panelId}` })
      const own = `${PLUGIN_SCHEME}://${entry.host}/`
      const hold = (e: { preventDefault: () => void; url?: string }, url?: string): void => {
        if (!(e.url ?? url ?? '').startsWith(own)) e.preventDefault()
      }
      guest.on('will-navigate', hold)
      guest.on('will-redirect', hold)
      // A key pressed in the page never reaches the app's document (test matrix T17, finding A1): the app's are taken from it
      d.watchKeys?.(guest)
      guest.once('destroyed', () => {
        const rec = guests.get(guest.id)
        guests.delete(guest.id)
        if (rec) endRequests(rec, guest.id)
      })
      return true
    },

    /** Answers a bridge call from a live guest with what it was prepared as, or throws why not. */
    async call(guestId: number, method: unknown, payload: unknown): Promise<unknown> {
      const g = guests.get(guestId)
      if (!g) throw new Error('PANEL_GONE')
      const s = g.snapshot
      const refusal =
        bridgeRefusal(g.calls, method, payload, d.now()) ??
        (isBridgeMethod(method) ? bridgeAccessRefusal(method, { granted: s.granted, hasHost: s.hasHost, lastInputAt: g.lastInputAt }, d.now()) : null)
      if (refusal !== null) {
        const plugin = s.pluginId
        d.audit?.record({ plugin, event: 'bridge-refused', detail: refusal }, `${plugin} bridge ${refusal.split(':')[0]}`)
        throw new Error(refusal)
      }
      // context: what this guest was prepared as, whatever was prepared since (review I3)
      if (method === 'context')
        return {
          plugin: s.pluginId,
          panel: s.panelId,
          view: s.place.view,
          ...(s.place.view === 'tab' && s.place.key !== undefined ? { tab: tabOf({ key: s.place.key, data: s.place.data }) } : {}),
          ...(s.project ? { project: s.project } : {}), ...(langOf !== null ? { lang: langOf() } : {})
        }
      try {
        return await brokerCall(guestId, g, method as BridgeMethod, payload)
      } catch (e) {
        // Every refusal is recorded, by its method and code only: a sentence can quote a URL or a path (final review I3)
        const code = /^([A-Z_]+):/.exec(messageOf(e))?.[1] ?? 'FAILED'
        d.audit?.record({ plugin: s.pluginId, event: 'bridge-refused', detail: `${String(method)} ${code}` }, `${s.pluginId} bridge ${code}`)
        throw e
      }
    },

    /** A plugin turned off, removed or replaced through this app: forgotten before the Host is asked (ADR-008 §6); a
     *  removal the Host agreed to wipes its panel storage too. */
    forget,

    /** "Open in <panel>" for a file (the file tree, an editor tab's menu): the panel must list the file's type and its
     *  plugin hold files.read; the file waits for a guest of that panel to listen, the newest one taking it. */
    async openFileIn(pluginId: unknown, panelId: unknown, file: unknown): Promise<{ ok: true } | { ok: false; code: string; reason: string }> {
      if (typeof pluginId !== 'string' || typeof panelId !== 'string' || typeof file !== 'string' || !path.isAbsolute(file))
        return { ok: false, code: 'invalid', reason: 'plugins.openFileIn needs a plugin id, a panel id and an absolute path' }
      const list = await listPlugins()
      if (list === null || list === 'safeMode') return { ok: false, code: 'host', reason: 'the Host’s plugin list could not be read' }
      const p = list.find((r) => r.id === pluginId)
      const why = unusablePlugin(pluginId, p)
      if (why !== null || !p) return { ok: false, ...(why ?? { code: 'missing', reason: `no plugin ${pluginId} is installed` }) }
      const panel = p.contributes?.panels.find((x) => x.id === panelId)
      if (!panel) return { ok: false, code: 'noPanel', reason: `${pluginId} contributes no panel ${panelId}` }
      if (!p.permissions.includes('files.read')) return { ok: false, code: 'noPermission', reason: `${pluginId} was not granted files.read` }
      const ext = path.extname(file).slice(1).toLowerCase()
      if (!(panel.fileTypes ?? []).includes(ext)) return { ok: false, code: 'fileType', reason: `${panel.title} does not open .${ext} files` }
      pendingOpens.push({ pluginId, panelId, file, at: d.now() })
      await deliverOpens()
      return { ok: true }
    },

    /** Where the broker's calls go (ipc.ts, once its Host route and the asker exist). */
    brokerFrom(b: PanelBroker): void {
      broker = b
    },

    /** A message the plugin's Host code posted (`ctx.panels.post`): to each of its guests listening, or the named
     *  panel's. A guest not listening, or closed, gets nothing. */
    deliverHostMessage(plugin: string, panel: string | undefined, message: unknown): void {
      for (const g of guests.values()) {
        if (g.snapshot.pluginId !== plugin || !g.listens.host || (panel !== undefined && g.snapshot.panelId !== panel)) continue
        g.send('plugin-ui.event', 'host.message', message)
      }
    },

    /** Whether anything is served or open, so the watch below has something to do. */
    active(): boolean {
      return roots.size > 0 || guests.size > 0
    },

    /** Forgets every plugin that can no longer show panels: one turned off or removed outside this app (the CLI) is
     *  caught here. A list that cannot be read changes nothing. */
    async refresh(): Promise<void> {
      const list = await listPlugins()
      if (list === null) return
      // Safe Mode: every panel closes and no file is served, as for plugins turned off. Nothing is wiped, and what this run
      // prepared stays known, so a plugin removed while Safe Mode was on is wiped once a list shows the removal
      if (list === 'safeMode') {
        const hidden = new Set<string>()
        for (const g of guests.values()) hidden.add(g.snapshot.pluginId)
        for (const p of prepared.values()) hidden.add(p.pluginId)
        for (const k of known.values()) hidden.add(k.pluginId)
        for (const id of hidden) forget(id)
        return
      }
      const watched = new Set<string>()
      for (const g of guests.values()) watched.add(g.snapshot.pluginId)
      for (const p of prepared.values()) watched.add(p.pluginId)
      for (const p of list) if (roots.has(pluginSchemeHost(p.id))) watched.add(p.id)
      for (const host of roots.keys()) if (!list.some((p) => pluginSchemeHost(p.id) === host)) roots.delete(host)
      // One no longer listed was removed, and one listed as another install was removed and installed again: its panel
      // storage goes, its panels closed or not
      for (const k of [...known.values()]) {
        const row = list.find((r) => r.id === k.pluginId)
        if (!row || row.installId !== k.installId) forget(k.pluginId, { wipe: true })
      }
      for (const id of watched) if (unusablePlugin(id, list.find((r) => r.id === id)) !== null) forget(id)
      // Installed again since a page was prepared (plugins dev, the CLI): its panels end, and each asks for the new page
      const stale = (pluginId: string, installedAt: number | undefined): boolean => {
        const now = list.find((r) => r.id === pluginId)?.installedAt
        return installedAt !== undefined && now !== undefined && now !== installedAt
      }
      const reinstalled = new Set<string>()
      for (const g of guests.values()) if (stale(g.snapshot.pluginId, g.snapshot.installedAt)) reinstalled.add(g.snapshot.pluginId)
      for (const p of prepared.values()) if (stale(p.pluginId, p.installedAt)) reinstalled.add(p.pluginId)
      for (const id of reinstalled) forget(id)
    }
  }
}
