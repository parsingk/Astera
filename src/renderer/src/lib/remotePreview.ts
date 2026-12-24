// The renderer's rules for a remote preview tab (remote preview design §7.3, §7.5, §7.6, §7.7): a web address on a
// remote computer's own loopback, shown in a preview tab through an ssh forward. Pure: App, the browser pane and the
// surfaces that hand an address over all read these, so the tab says one thing wherever it was opened from.
import type { PreviewFailure, PreviewForwardState } from '../../../core/types'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { isLoopbackUrl, normalizeUrl } from '../../../core/preview/url'
import { forwardHost, remotePreviewPartition } from '../../../core/preview/guards'
import { localUrlOf, remoteAddressOf, remoteUrlOf } from '../../../core/remote/previewForward'
import type { RemoteRoot } from './workspaceRoot'
import type { SavedTabs } from '../../../core/panes/savedLayout'
import type { BrowserTab, RemoteTabPart, TabForward } from '../components/WorkbenchTabs'

/** §7.5 reuse: a remote tab of this Runtime and project (or both without one) on this address. The local rule
 *  (openBrowserTab) held to the remote, so a local tab and a remote tab on the character for character same address
 *  are never one tab, and neither is another Runtime's. */
export function sameRemoteTab(tab: BrowserTab, a: { runtimeId: string; projectId: string | null; localUrl: string }): boolean {
  const r = tab.remote
  if (!r || tab.agentSessionId !== undefined) return false
  if (r.runtimeId !== a.runtimeId || (r.root?.projectId ?? null) !== a.projectId) return false
  const want = normalizeUrl(a.localUrl)
  return want !== null && normalizeUrl(tab.url) === want
}

const portOf = (u: URL): number => (u.port === '' ? (u.protocol === 'https:' ? 443 : 80) : Number(u.port))

/** Whether an address is one of the tab's own: its forward's local port on an address ssh listens on (`127.0.0.1`
 *  and `[::1]`, by number or by a `localhost` name). The same number on any other loopback address is another program
 *  of this computer. Nothing is the tab's own before it has a forward. */
export function isOwnOrigin(tab: BrowserTab, url: string): boolean {
  const local = tab.remote?.local ?? null
  if (local === null || !forwardHost(url)) return false
  return portOf(new URL(url)) === local
}

/** The tab's chip (§7.5): the Runtime's name, and the remote port when this computer shows it on another one, so the
 *  number in the address field is not taken for the remote's. A tab held without a forward has not moved. */
export function remoteChip(r: RemoteTabPart): { label: string; moved: boolean } {
  const moved = r.local !== null && r.local !== r.port
  return { label: moved ? `${r.runtimeName} :${r.port}` : r.runtimeName, moved }
}

/** The chip's tooltip: the remote address the tab shows ("build-box 의 localhost:5173"), or, when this computer gave
 *  it another port, that the port moved. */
export function remoteChipTitle(r: RemoteTabPart, t: (key: MessageKey, p?: MessageParams) => string): string {
  return r.local !== null && r.local !== r.port
    ? t('preview.remote.moved', { port: r.port, local: r.local })
    : t('preview.remote.chip', { name: r.runtimeName, address: `${r.target}:${r.port}` })
}

/** What a paired Runtime is missing for a preview (§7.3), said at once without asking main: the SSH route first, as
 *  main says it. null when it may have one, and for a Runtime the list has not brought yet: main is asked, and its
 *  refusal is worded by `refusalKey`. */
export function gateNotice(r: { permission: string; ssh?: unknown } | undefined): 'preview.remote.readOnly' | 'preview.remote.sshOnly' | null {
  if (r === undefined) return null
  if (r.ssh === undefined || r.ssh === null) return 'preview.remote.sshOnly'
  return r.permission === 'full-control' ? null : 'preview.remote.readOnly'
}

/** What is said when an address a person asked for does not open (§7.3): main's refusal in the gate's words; an
 *  address that names nothing a forward can lead to (a port no listener has, a sign-in in the address) as a page that
 *  cannot be opened, named by its host alone; and a call that failed, for whatever reason, as the remote not being
 *  reached, which is what a tab says of the same failure and offers Retry for. Only a Runtime the registry no longer
 *  has is said to be gone. */
export function refusalNotice(code: string, url: string): { key: MessageKey; params?: MessageParams } {
  if (code === 'RUNTIME_READ_ONLY') return { key: 'preview.remote.readOnly' }
  if (code === 'RUNTIME_SSH_ONLY') return { key: 'preview.remote.sshOnly' }
  if (code === 'RUNTIME_NOT_FOUND') return { key: 'preview.remote.gone' }
  if (code !== 'BAD_TARGET') return { key: failureTitleKey('ssh-network') }
  let detail = url
  try {
    detail = new URL(url).host
  } catch {
    // Not an address at all: named as it was written
  }
  return { key: 'preview.error.failed', params: { detail } }
}

/** Main's refusal as the failure a tab without a forward then shows. A call that failed for no reason main gave is
 *  worth another try, so it reads as the one failure that has Retry. */
export function refusedAs(code: string): PreviewFailure {
  return code === 'RUNTIME_READ_ONLY' ? 'read-only' : code === 'RUNTIME_SSH_ONLY' ? 'ssh-only' : code === 'RUNTIME_NOT_FOUND' || code === 'BAD_TARGET' ? 'gone' : 'ssh-network'
}

const FAILURE_TITLES: Record<PreviewFailure, MessageKey> = {
  'read-only': 'preview.remote.readOnly',
  'ssh-only': 'preview.remote.sshOnly',
  gone: 'preview.remote.gone',
  'ssh-auth': 'settings.remote.connect.fail.ssh-auth.title',
  'ssh-host-key-unknown': 'settings.remote.connect.hostKey.unknownTitle',
  'ssh-host-key-changed': 'settings.remote.connect.hostKey.changedTitle',
  'ssh-missing': 'settings.remote.connect.fail.ssh-missing.title',
  'ssh-network': 'settings.remote.connect.fail.ssh-network.title'
}

/** A failed forward's title (§7.6, §9): the words the connect screen already has for the same reason. */
export const failureTitleKey = (reason: PreviewFailure): MessageKey => FAILURE_TITLES[reason]

/** The reasons Retry cannot change: the pairing itself may not have a preview. */
const NOT_RETRIABLE: readonly PreviewFailure[] = ['read-only', 'ssh-only', 'gone']

/** An anchor's href when it names the remote's own loopback, else null: what a remote chat hands to the remote
 *  preview. Every such address, also one no forward can lead to (a sign-in in it, a port no listener has): left to the
 *  anchor it would go to the system browser, which opens this computer's port of that number. */
export function remoteHrefOf(href: string | null | undefined): string | null {
  return typeof href === 'string' && isLoopbackUrl(href) ? href : null
}

export type RemoteView =
  | { kind: 'connecting' }
  | { kind: 'waiting' }
  | { kind: 'empty' }
  | { kind: 'dropped'; overPage: boolean }
  | { kind: 'blocked' }
  | { kind: 'failed'; titleKey: MessageKey; retry: boolean }
  | null

/** What a remote tab says over or in place of its page (§7.6). `loadFailed`: the page's last load could not connect;
 *  `pageShown`: a page that did load is on screen; `pending`: the run the tab waits for is alive; `gaveUp`: the tab
 *  stopped waiting for it. */
export function remoteViewOf(a: { state: PreviewForwardState | undefined; loadFailed: boolean; pageShown: boolean; pending: boolean; gaveUp: boolean }): RemoteView {
  const s = a.state
  if (s === undefined || s.kind === 'connecting') return { kind: 'connecting' }
  if (s.kind === 'failed') return { kind: 'failed', titleKey: failureTitleKey(s.reason), retry: !NOT_RETRIABLE.includes(s.reason) }
  if (s.kind === 'dropped') return { kind: 'dropped', overPage: a.pageShown }
  if (!a.loadFailed) return null
  // ssh says a refused channel without saying whose: a forward of the person's own config may be the one the remote
  // refuses. So it is this tab's only when this tab's page could not load
  if (s.blocked) return { kind: 'blocked' }
  return a.pending && !a.gaveUp ? { kind: 'waiting' } : { kind: 'empty' }
}

/** Which of this app's runs get their preview opened now (§7.7): a run this window started, running, whose own
 *  configuration has a preview URL on the remote's loopback, once. Never a run someone else started, and never an
 *  address that is the same from every computer: that one is the run console's link to click. */
export function runsToPreview(a: {
  rows: ReadonlyArray<{ runId: string; launchId: string; configId: string; status: string; byOther: boolean }>
  ownLaunches: ReadonlySet<string>
  configs: ReadonlyArray<{ id: string; type?: string; previewUrl?: string }>
  offered: ReadonlySet<string>
}): Array<{ runId: string; url: string }> {
  const out: Array<{ runId: string; url: string }> = []
  for (const row of a.rows) {
    if (row.byOther || row.status !== 'running' || a.offered.has(row.runId) || !a.ownLaunches.has(row.launchId)) continue
    const config = a.configs.find((c) => c.id === row.configId)
    if (!config || config.type === 'compound' || config.previewUrl === undefined) continue
    if (remoteAddressOf(config.previewUrl) === null) continue
    out.push({ runId: row.runId, url: config.previewUrl })
  }
  return out
}

export type SavedBrowser = SavedTabs['browsers'][string]

/** The start of a remote tab's own port, as the remote has it. */
const ownStart = (port: number): string => `http://localhost:${port}/`

/** The start of a remote tab's own forward as this computer shows it: where a tab found on a loopback port that is
 *  no forward of its Runtime goes back to (§7.5). */
export const ownStartOf = (r: { port: number; local: number | null }): string => ownStart(r.local ?? r.port)

/** A remote tab's address as the remote has it (§7.8): a page on the tab's own port with the remote port back in it, a
 *  page it left for as it is. A loopback address on any other port is another forward's page, or nothing of this
 *  tab's at all: the tab's own port stands in for it, so no record ever leads a remote tab to another port. */
function remoteFormOf(url: string, r: { port: number; local: number | null }): string {
  if (!isLoopbackUrl(url)) return normalizeUrl(url) === null ? ownStart(r.port) : url
  const own = r.local ?? r.port
  return portOf(new URL(url)) === own ? remoteUrlOf(url, { port: r.port, local: own }) : ownStart(r.port)
}

/** What layout memory keeps of a browser tab. A remote tab is kept by its Runtime, what its forward leads to and its
 *  remote project; the forward itself, and the port this computer gave it, are not kept: the next one may differ. */
export function savedBrowserOf(tab: BrowserTab): SavedBrowser {
  const r = tab.remote
  if (!r) return { url: tab.url, title: tab.title, projectRoot: tab.projectRoot }
  return {
    url: remoteFormOf(tab.url, r),
    title: tab.title,
    projectRoot: '',
    remote: { runtimeId: r.runtimeId, runtimeName: r.runtimeName, target: r.target, port: r.port, ...(r.root ? { ...r.root } : {}) }
  }
}

/** A stored browser tab, back. A remote one comes back held (§7.8): it names its Runtime and port and has no forward,
 *  so nothing is forwarded or loaded until the person selects it. */
export function restoredBrowserTab(id: string, saved: SavedBrowser): BrowserTab {
  const { remote, ...rest } = saved
  if (!remote) return { id, ...rest }
  const { projectId, projectName, path, ...to } = remote
  const root = projectId !== undefined && projectName !== undefined && path !== undefined ? { projectId, projectName, path } : undefined
  return {
    id,
    url: remoteFormOf(saved.url, { port: remote.port, local: null }),
    title: saved.title,
    projectRoot: '',
    remote: { ...to, ...(root ? { root } : {}), forwardId: null, local: null, ipv6: false }
  }
}

/** A held tab that got its forward (§7.8): on the address this computer shows its page at, in its Runtime's
 *  partition. A page elsewhere, which it had left for, is where it stays. */
export function connectedRemoteTab(tab: BrowserTab, f: { forwardId: string; local: number; ipv6: boolean }): BrowserTab {
  const r = tab.remote
  if (!r) return tab
  return {
    ...tab,
    url: isLoopbackUrl(tab.url) ? localUrlOf(tab.url, f.local, { ipv6: f.ipv6 }) : tab.url,
    partition: remotePreviewPartition(r.runtimeId),
    remote: { ...r, forwardId: f.forwardId, local: f.local, ipv6: f.ipv6 }
  }
}

/** A tab whose forward now listens on another local port (§7.4: the first one was taken): its own pages go with it,
 *  a page elsewhere is left alone. The same tab back when nothing moved. */
export function movedRemoteTab(tab: BrowserTab, local: number): BrowserTab {
  const r = tab.remote
  if (!r || r.local === null || r.local === local) return tab
  return { ...tab, url: isOwnOrigin(tab, tab.url) ? localUrlOf(tab.url, local, { ipv6: r.ipv6 }) : tab.url, remote: { ...r, local } }
}

/** Whether a tab loads again when its forward takes another local port (§7.4): only when its page is on the forward.
 *  A page elsewhere (a sign-in the tab went to) is where it stays, with whatever was typed into it. */
export function reloadsOnMove(tab: BrowserTab, local: number): boolean {
  const r = tab.remote
  return !!r && r.local !== null && r.local !== local && isOwnOrigin(tab, tab.url)
}

/** A main-frame load of a remote tab that main itself cancelled (A4, main/preview/remoteFrames.ts): a loopback
 *  address where none of the Runtime's forwards listens. -20 is Chromium's ERR_BLOCKED_BY_CLIENT. The tab goes on by
 *  `afterRefusedLoad` when that names a page, and shows the failure when it does not. */
export function refusedByMain(tab: BrowserTab, errorCode: number, url: string): boolean {
  return tab.remote !== undefined && errorCode === -20 && isLoopbackUrl(url)
}

/** Where a remote tab goes after main cancelled a load of its main frame: the same page on the forward the tab is on.
 *  That is the page the person meant when the address named a number the forward had before it moved (Back, or a load
 *  that failed there and is tried again). Loaded also when the tab was on that very page: a cancelled load leaves
 *  Chromium's own empty error document in its place. null when there is nothing to load: the address refused was the
 *  forward's own (it is not running, and loading it again would be refused again), or the number is of a forward the
 *  tab came from, which is not running either. */
export function afterRefusedLoad(tab: BrowserTab, url: string): string | null {
  const r = tab.remote
  if (!r || r.local === null || !isLoopbackUrl(url)) return null
  if ((r.held ?? []).some((h) => h.local === portOf(new URL(url)))) return null
  const same = normalizeUrl(localUrlOf(url, r.local, { ipv6: r.ipv6 }))
  return same === null || same === normalizeUrl(url) ? null : same
}

/** Where a tab goes whose page is on a loopback port main does not know as a forward of its Runtime (§7.5): the same
 *  page on its own forward, so the tab keeps its place. null before it has a forward. */
export function strayHome(tab: BrowserTab): string | null {
  const r = tab.remote
  return r && r.local !== null ? localUrlOf(tab.url, r.local, { ipv6: r.ipv6 }) : null
}

/** The refusals that still stand once the paired list was read again (§7.3): what the gate refused (read-only, no
 *  SSH route, gone) is dropped when the list now shows the tab's Runtime with what a preview needs, so the tab asks
 *  again by itself. A failure of ssh waits for Retry as before. The same object back when nothing is dropped. */
export function standingRefusals<T extends Readonly<Record<string, PreviewFailure>>>(
  refusals: T,
  tabs: readonly BrowserTab[],
  paired: ReadonlyArray<{ runtimeId: string; permission: string; ssh?: unknown }>
): T | Record<string, PreviewFailure> {
  const lifted = Object.keys(refusals).filter((id) => {
    if (!NOT_RETRIABLE.includes(refusals[id])) return false
    const runtimeId = tabs.find((b) => b.id === id)?.remote?.runtimeId
    const r = runtimeId === undefined ? undefined : paired.find((x) => x.runtimeId === runtimeId)
    return r !== undefined && gateNotice(r) === null
  })
  if (lifted.length === 0) return refusals
  return Object.fromEntries(Object.entries(refusals).filter(([id]) => !lifted.includes(id)))
}

/** Every forward a tab uses: the one its page is on first, then the ones it came from. None before it has one. */
function forwardsOf(tab: BrowserTab): TabForward[] {
  const r = tab.remote
  if (!r || r.forwardId === null || r.local === null) return []
  return [{ forwardId: r.forwardId, target: r.target, port: r.port, local: r.local, ipv6: r.ipv6 }, ...(r.held ?? [])]
}

/** The forwards a tab gives back when it closes (§7.4): each ends with the last tab that uses it. */
export const forwardIdsOf = (tab: BrowserTab): string[] => forwardsOf(tab).map((f) => f.forwardId)

/** The loopback port a remote tab's page is on when that is not its forward's (§7.5), else null. The page moved to
 *  another port this Runtime has open, or the person went back in the tab to an address of a forward that is gone; a
 *  page elsewhere is simply where the tab went. Main says which it is (`remote.preview.join`). */
export function strayOf(tab: BrowserTab): number | null {
  const r = tab.remote
  if (!r || r.forwardId === null || r.local === null || !isLoopbackUrl(tab.url)) return null
  const port = portOf(new URL(tab.url))
  return port === r.local ? null : port
}

/** A tab whose page is on another of its Runtime's forwards (§7.5: a move stays in the tab): the tab is on that
 *  forward now, so its chip, its notices and what layout memory keeps all say the port the page is on. The forward it
 *  came from is kept until the tab closes. The same tab back when it is on that forward already. */
export function joinedRemoteTab(tab: BrowserTab, f: TabForward): BrowserTab {
  const r = tab.remote
  if (!r || r.forwardId === null || r.local === null || r.forwardId === f.forwardId) return tab
  const was: TabForward = { forwardId: r.forwardId, target: r.target, port: r.port, local: r.local, ipv6: r.ipv6 }
  const held = [...(r.held ?? []).filter((h) => h.forwardId !== f.forwardId), was]
  return { ...tab, remote: { ...r, target: f.target, port: f.port, local: f.local, ipv6: f.ipv6, forwardId: f.forwardId, held } }
}

/** A tab whose earlier forwards listen where main last said (§7.4: one that restarted may have another port): a link
 *  back to such a port is then turned into the number it has now. The same tab back when nothing moved. */
export function heldRefreshed(tab: BrowserTab, forwards: Readonly<Record<string, { local: number }>>): BrowserTab {
  const r = tab.remote
  const now = (h: TabForward): number => forwards[h.forwardId]?.local ?? h.local
  if (!r || !r.held || r.held.every((h) => now(h) === h.local)) return tab
  return { ...tab, remote: { ...r, held: r.held.map((h) => (now(h) === h.local ? h : { ...h, local: now(h) })) } }
}

/** Whose link to ask about now: the Runtime of each open tab whose forward just dropped, once per drop. Main's
 *  restarts wait while the Runtime's link is down, and what the app knows of a link moves only when something asks
 *  (main/remote/previewForwards.ts), so a drop is the moment to ask. `seen` is the forwards already known dropped;
 *  `dropped` is that set as it is now. */
export function newlyDropped(
  tabs: readonly BrowserTab[],
  forwards: Readonly<Record<string, { state: PreviewForwardState }>>,
  seen: ReadonlySet<string>
): { runtimes: string[]; dropped: Set<string> } {
  const dropped = new Set<string>()
  const runtimes = new Set<string>()
  for (const tab of tabs) {
    const r = tab.remote
    if (!r || r.forwardId === null || forwards[r.forwardId]?.state.kind !== 'dropped') continue
    dropped.add(r.forwardId)
    if (!seen.has(r.forwardId)) runtimes.add(r.runtimeId)
  }
  return { runtimes: [...runtimes], dropped }
}

/** Whose address a surface hands over (§7.2): the Runtime the text came from, and the remote project the click came
 *  from when there is one, which the tab brings into view when it is activated. */
export interface RemoteCtx {
  runtimeId: string
  runtimeName: string
  root: RemoteRoot | null
}

export function remoteCtxOfRoot(root: RemoteRoot): RemoteCtx {
  return { runtimeId: root.runtimeId, runtimeName: root.runtimeName, root }
}

/** What a remote tab hands on for an address its own page or field named: its Runtime and the project it was opened
 *  from. */
export function remoteCtxOfTab(r: RemoteTabPart): RemoteCtx {
  return { runtimeId: r.runtimeId, runtimeName: r.runtimeName, root: r.root ? { kind: 'remote', runtimeId: r.runtimeId, runtimeName: r.runtimeName, ...r.root } : null }
}

/** What becomes of a loopback address on another port that a remote tab's page asked for (§7.5): a new window, or a
 *  move of the whole tab that main refused. A page never opens a forward, so there are four ends:
 *  - `own`: the page named its own remote port while this computer shows it on another number. It means itself, so
 *    the address goes on in its local form, on the forward the tab already has;
 *  - `open`: a new window to a port this Runtime has open here, whatever number this computer gave it: it opens by
 *    the reuse rule, on that forward, named by the number it has here;
 *  - `there`: a move to a port this Runtime has open here on another number than the remote's. Main refused it,
 *    because that number is this computer's; the move goes on in the tab at the number the forward has here. (A move
 *    to a forward on its own number main lets through itself; one that arrives here anyway is of a forward that is not
 *    up, and is offered.)
 *  `open` and `there` are what the window knows: main is asked whether that forward stands (`remote.preview.join`,
 *  which starts nothing) before the page is taken there, and the port is offered when it does not.
 *  - `offer`: nobody opened that port. The person is told, and may open it.
 *  A port is open when a tab of the Runtime uses its forward: the one its page is on, or one it came from. */
export type OtherPortStep =
  | { kind: 'own'; url: string }
  | { kind: 'open'; local: number; ipv6: boolean; port: number }
  | { kind: 'there'; url: string; local: number; port: number }
  | { kind: 'offer'; port: number }

export function otherPortStep(tabs: readonly BrowserTab[], tab: BrowserTab, url: string, how: 'window' | 'move'): OtherPortStep | null {
  const r = tab.remote
  const to = remoteAddressOf(url)
  if (!r || !to) return null
  if (r.local !== null && to.target === r.target && to.port === r.port) return { kind: 'own', url: localUrlOf(url, r.local, { ipv6: r.ipv6 }) }
  const open = tabs
    .filter((b) => b.remote?.runtimeId === r.runtimeId)
    .flatMap(forwardsOf)
    .find((f) => f.target === to.target && f.port === to.port)
  if (open && how === 'window') return { kind: 'open', local: open.local, ipv6: open.ipv6, port: open.port }
  if (open && open.local !== to.port) return { kind: 'there', url: localUrlOf(url, open.local, { ipv6: open.ipv6 }), local: open.local, port: open.port }
  return { kind: 'offer', port: to.port }
}
