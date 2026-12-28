/** Whether each paired Runtime's link is down, as the server views see it (remote workspace screens design §2.8): every
 *  answer a server source gets moves it, and so does the paired list (`remote.list` says `offline: true`). `lastReadAt`
 *  is when the screen last had an answer from it, which the status bar shows while it is down: an answer while the link
 *  is up is kept quietly and redraws nothing (review M1); only a change of `down` reaches the listeners.
 *
 *  `disconnected` (remote status design §7.8): this computer disconnected from the Runtime on purpose. Such a link is down
 *  for every screen, and no answer moves it: only the paired list or a reconnect clears it, and nothing asks it meanwhile. */
import { useSyncExternalStore } from 'react'
import { linkFailureOf, type LinkFailure } from '../../../core/remote/linkFailures'

/** `hostOff`: down because SSH reached the server and nothing listens on its Gateway, "the server's Astera is off"
 *  (R3 gap 2); false while up. `refused`: down because of what answered there and not for want of an answer, with what is
 *  said of it (core/remote/linkFailures.ts): another computer at the address, a pairing taken back, a protocol the two do
 *  not share, a login ssh refused. It is asked again all the same, as the cause may be gone by then. */
export type ServerLink = { down: boolean; lastReadAt: number | null; hostOff: boolean; disconnected: boolean; refused?: LinkFailure }

const UNKNOWN: ServerLink = { down: false, lastReadAt: null, hostOff: false, disconnected: false }

/** The code every refusal for a disconnected Runtime carries (core/runtimes/registry.ts). */
export const DISCONNECTED_CODE = 'RUNTIME_DISCONNECTED'

/** Whether something may be asked of the Runtime now: its link is up, and this computer did not disconnect from it. */
export const linkUsable = (l: ServerLink): boolean => !l.down && !l.disconnected

/** Whether the 10 s ping asks: a link that is down comes back only by an answer, and a disconnected one is not asked. */
export const pingDue = (l: ServerLink): boolean => l.down && !l.disconnected

/** A link failure that means the server's Astera is off (R3 gap 2): SSH reached the server and its Gateway refused the
 *  forward (sshRoute.ts classifySsh). */
/** Whether this pairing may turn the server's Astera on (R3 gap 2): it runs a command there, so full control, and over
 *  the SSH route the app reaches it by. */
export const canTurnOnServer = (r: { permission: string; ssh?: unknown } | undefined): boolean => r !== undefined && r.permission === 'full-control' && r.ssh !== undefined && r.ssh !== null

export const isHostOff = (code: string | undefined, reason: string | undefined | null): boolean => code === 'RUNTIME_OFFLINE' && reason === 'gateway-closed'

/** What an open session tab says while its link is down (R3 re-check): that the server's Astera is off, which does not
 *  come back by itself, rather than that the session goes on there. */
export const reconnectingKey = (link: {
  hostOff: boolean
  disconnected?: boolean
}): 'settings.remote.now.disconnected.state' | 'remote.session.hostOff' | 'remote.session.reconnecting' =>
  // Disconnected on this computer: neither coming back by itself nor off there, as far as anyone here knows
  link.disconnected ? 'settings.remote.now.disconnected.state' : link.hostOff ? 'remote.session.hostOff' : 'remote.session.reconnecting'

/** What a failure says of the server's Astera: undefined when it gave no reason (a list read before the Runtime was
 *  asked), so the link keeps what it knew and the banner does not flip back and forth (R3 final review). */
const hostOffOf = (code: string | undefined, reason: string | undefined | null): boolean | undefined =>
  reason === undefined || reason === null || reason === '' ? undefined : isHostOff(code, reason)
const links = new Map<string, ServerLink>()
/** When each Runtime last answered, kept without telling anyone: read only when its link goes down. */
const lastAnswer = new Map<string, number>()
const listeners = new Set<() => void>()

/** `hostOff` undefined: the failure did not say why, and the link keeps what it knew. `refused` likewise; null is none. */
function goDown(runtimeId: string, hostOff: boolean | undefined, refused: LinkFailure | null | undefined): void {
  const prev = links.get(runtimeId) ?? UNKNOWN
  // Nothing is known of a Runtime nobody asks: a late failure does not say its Astera is off
  if (prev.disconnected) return
  const off = hostOff ?? (prev.down && prev.hostOff)
  const why = refused === undefined ? prev.refused : (refused ?? undefined)
  if (prev.down && prev.hostOff === off && prev.refused === why) return
  links.set(runtimeId, {
    down: true,
    lastReadAt: prev.down ? prev.lastReadAt : (lastAnswer.get(runtimeId) ?? prev.lastReadAt),
    hostOff: off,
    disconnected: false,
    ...(why !== undefined ? { refused: why } : {})
  })
  for (const fn of [...listeners]) fn()
}

/** This computer disconnected from the Runtime, or is connected to it again (remote status design §7.8). Disconnected, the
 *  link is down with when it last answered, and stays so until this is called with `false`: then it is as a link not
 *  asked yet, and the next answer says how it is. */
export function noteServerDisconnected(runtimeId: string, on: boolean): void {
  const prev = links.get(runtimeId) ?? UNKNOWN
  if (prev.disconnected === on) return
  links.set(
    runtimeId,
    on
      ? { down: true, lastReadAt: prev.down ? prev.lastReadAt : (lastAnswer.get(runtimeId) ?? prev.lastReadAt), hostOff: false, disconnected: true }
      : { down: false, lastReadAt: prev.lastReadAt, hostOff: false, disconnected: false }
  )
  for (const fn of [...listeners]) fn()
}

/** The answer to a change was lost. This computer says so itself when the link went, and a Runtime says so of a request it
 *  no longer knows: nothing in it tells which, and what is said of the link stays as it was. */
const LOST_ANSWER_CODE = 'RUNTIME_OUTCOME_UNKNOWN'

/** Whether a code, with ssh's reason when it has one, means that the Runtime was not reached: this computer disconnected
 *  from it, or what answered was not it. */
export const isUnreached = (code: string, reason?: string): boolean => code === DISCONNECTED_CODE || linkFailureOf(code, reason) !== null

/** A refusal's code, heard before the refusal is taken for the Runtime answering: true when it is the disconnect's or a
 *  link failure's, which mark the link, or a lost answer's, which says nothing of it. Any other code, or none, says
 *  nothing here. */
export function noteServerCode(runtimeId: string, code: string | undefined, reason?: string): boolean {
  if (code === LOST_ANSWER_CODE) return true
  if (code === undefined) return false
  if (code !== DISCONNECTED_CODE) {
    const refused = linkFailureOf(code, reason)
    if (refused !== null) goDown(runtimeId, false, refused)
    return refused !== null
  }
  noteServerDisconnected(runtimeId, true)
  return true
}

/** One answer from a Runtime: offline marks it down with when it last answered; any other answer, a refusal included,
 *  is the Runtime answering, which tells anyone only when the link was down. */
export function noteServerAnswer(runtimeId: string, offline: boolean, at: number = Date.now(), hostOff?: boolean): void {
  // An answer that was on its way when this computer disconnected changes nothing: the link is the person's choice now
  if ((links.get(runtimeId) ?? UNKNOWN).disconnected) return
  if (offline) return goDown(runtimeId, hostOff, null)
  lastAnswer.set(runtimeId, at)
  if (!(links.get(runtimeId) ?? UNKNOWN).down) return
  links.set(runtimeId, { down: false, lastReadAt: at, hostOff: false, disconnected: false })
  for (const fn of [...listeners]) fn()
}

/** The paired list's word on each Runtime: whether this computer disconnected from it, both ways (a disconnect or a
 *  reconnect made in another window, in Settings or by `astera runtimes`), and its reach, of which only `offline: true`
 *  says something (null is "not asked yet"). */
export function noteServerList(list: ReadonlyArray<{ runtimeId: string; offline: boolean | null; offlineReason?: string | null; disconnected?: boolean }>): void {
  for (const r of list) {
    noteServerDisconnected(r.runtimeId, r.disconnected === true)
    if (r.offline === true) goDown(r.runtimeId, hostOffOf('RUNTIME_OFFLINE', r.offlineReason), undefined)
  }
}

/** A ping's answer, or the one a turn-on came back with (R3 gap 2): any failed ping marks the link down, as a ping always
 *  has, and only one that gives its reason says whether the server's Astera is off. */
export function noteServerPing(runtimeId: string, r: { ok?: unknown; code?: string; reason?: string } | null | undefined, at: number = Date.now()): void {
  const up = r?.ok === true
  // Refused because this computer disconnected from it: that, not "does not answer"
  if (!up && noteServerCode(runtimeId, r?.code, r?.reason)) return
  noteServerAnswer(runtimeId, !up, at, up ? undefined : hostOffOf(r?.code, r?.reason))
}

/** The Runtimes among `ids` whose link is down, each once and in order (null is a place with no server): what App asks
 *  every 10 s, as a link comes back only by an answer (real check, server runs). */
export const downServers = (ids: ReadonlyArray<string | null>): string[] =>
  // A disconnected one is not among them: it is asked nothing until the person reconnects
  [...new Set(ids.filter((id): id is string => id !== null && pingDue(serverLinkOf(id))))]

/** The Runtime's link as last seen; the same object until it changes. */
export const serverLinkOf = (runtimeId: string): ServerLink => links.get(runtimeId) ?? UNKNOWN

export function subscribeServerLinks(fn: () => void): () => void {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

/** The link of `runtimeId` for a component, redrawn when it changes; the unknown link for none. */
export function useServerLink(runtimeId: string | null): ServerLink {
  const get = (): ServerLink => (runtimeId === null ? UNKNOWN : serverLinkOf(runtimeId))
  return useSyncExternalStore(subscribeServerLinks, get, get)
}

/** One ping of the Runtime (지금 다시 연결): whether it answered. Never rejects. A disconnected Runtime is not asked. */
export async function pingServer(runtimeId: string): Promise<boolean> {
  if (serverLinkOf(runtimeId).disconnected) return false
  try {
    const r = (await window.api.remote.ping(runtimeId)) as { ok?: unknown; code?: string; reason?: string }
    noteServerPing(runtimeId, r)
    return r?.ok === true
  } catch {
    noteServerAnswer(runtimeId, true)
    return false
  }
}

/** Why main did not do it: its code and its sentence, which a screen words as it words every other refusal. A call
 *  that never reached main is `FAILED`. */
export type Refused = { code: string; message: string }
const thrown = (err: unknown): Refused => ({ code: 'FAILED', message: err instanceof Error ? err.message : String(err) })

/** 연결 끊기 (remote status design §7.8): main marks the pairing and lets go of its link, and from then nothing here asks the
 *  Runtime. Whether main did it; `onRefused` hears why not. Never rejects. */
export async function disconnectServer(runtimeId: string, onRefused?: (why: Refused) => void): Promise<boolean> {
  try {
    const r = await window.api.remote.disconnect(runtimeId)
    if (r.ok) noteServerDisconnected(runtimeId, true)
    else onRefused?.({ code: r.code, message: r.message })
    return r.ok
  } catch (err) {
    onRefused?.(thrown(err))
    return false
  }
}

/** 다시 연결: main clears the mark and pings, and the link shows what the Runtime answered (up, out of reach, its Astera
 *  off). Whether this computer is connected to it again; `onRefused` hears why not. Never rejects. */
export async function reconnectServer(runtimeId: string, onRefused?: (why: Refused) => void): Promise<boolean> {
  let why: Refused
  try {
    const r = await window.api.remote.reconnect(runtimeId)
    if (r.ok) {
      noteServerDisconnected(runtimeId, false)
      noteServerPing(runtimeId, r.ping)
      return true
    }
    why = { code: r.code, message: r.message }
  } catch (err) {
    why = thrown(err)
  }
  // Not answered with a ping. Main clears the mark before it looks the Runtime up, so the paired list says which stands
  try {
    noteServerList(await window.api.remote.list())
  } catch {
    // main was not reached: what the link says stands
  }
  const back = !serverLinkOf(runtimeId).disconnected
  if (!back) onRefused?.(why)
  return back
}
