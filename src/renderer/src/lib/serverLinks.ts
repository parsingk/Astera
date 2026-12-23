/** Whether each paired Runtime's link is down, as the server views see it (remote workspace screens design §2.8): every
 *  answer a server source gets moves it, and so does the paired list (`remote.list` says `offline: true`). `lastReadAt`
 *  is when the screen last had an answer from it, which the status bar shows while it is down: an answer while the link
 *  is up is kept quietly and redraws nothing (review M1); only a change of `down` reaches the listeners. */
import { useSyncExternalStore } from 'react'

/** `hostOff`: down because SSH reached the server and nothing listens on its Gateway, "the server's Astera is off"
 *  (R3 gap 2); false while up. */
export type ServerLink = { down: boolean; lastReadAt: number | null; hostOff: boolean }

const UNKNOWN: ServerLink = { down: false, lastReadAt: null, hostOff: false }

/** A link failure that means the server's Astera is off (R3 gap 2): SSH reached the server and its Gateway refused the
 *  forward (sshRoute.ts classifySsh). */
/** Whether this pairing may turn the server's Astera on (R3 gap 2): it runs a command there, so full control, and over
 *  the SSH route the app reaches it by. */
export const canTurnOnServer = (r: { permission: string; ssh?: unknown } | undefined): boolean => r !== undefined && r.permission === 'full-control' && r.ssh !== undefined && r.ssh !== null

export const isHostOff = (code: string | undefined, reason: string | undefined | null): boolean => code === 'RUNTIME_OFFLINE' && reason === 'gateway-closed'

/** What an open session tab says while its link is down (R3 re-check): that the server's Astera is off, which does not
 *  come back by itself, rather than that the session goes on there. */
export const reconnectingKey = (link: { hostOff: boolean }): 'remote.session.hostOff' | 'remote.session.reconnecting' =>
  link.hostOff ? 'remote.session.hostOff' : 'remote.session.reconnecting'

/** What a failure says of the server's Astera: undefined when it gave no reason (a list read before the Runtime was
 *  asked), so the link keeps what it knew and the banner does not flip back and forth (R3 final review). */
const hostOffOf = (code: string | undefined, reason: string | undefined | null): boolean | undefined =>
  reason === undefined || reason === null || reason === '' ? undefined : isHostOff(code, reason)
const links = new Map<string, ServerLink>()
/** When each Runtime last answered, kept without telling anyone: read only when its link goes down. */
const lastAnswer = new Map<string, number>()
const listeners = new Set<() => void>()

/** `hostOff` undefined: the failure did not say why, and the link keeps what it knew. */
function goDown(runtimeId: string, hostOff: boolean | undefined): void {
  const prev = links.get(runtimeId) ?? UNKNOWN
  const off = hostOff ?? (prev.down && prev.hostOff)
  if (prev.down && prev.hostOff === off) return
  links.set(runtimeId, { down: true, lastReadAt: prev.down ? prev.lastReadAt : (lastAnswer.get(runtimeId) ?? prev.lastReadAt), hostOff: off })
  for (const fn of [...listeners]) fn()
}

/** One answer from a Runtime: offline marks it down with when it last answered; any other answer, a refusal included,
 *  is the Runtime answering, which tells anyone only when the link was down. */
export function noteServerAnswer(runtimeId: string, offline: boolean, at: number = Date.now(), hostOff?: boolean): void {
  if (offline) return goDown(runtimeId, hostOff)
  lastAnswer.set(runtimeId, at)
  if (!(links.get(runtimeId) ?? UNKNOWN).down) return
  links.set(runtimeId, { down: false, lastReadAt: at, hostOff: false })
  for (const fn of [...listeners]) fn()
}

/** The paired list's word on each Runtime: only `offline: true` says something (null is "not asked yet"). */
export function noteServerList(list: ReadonlyArray<{ runtimeId: string; offline: boolean | null; offlineReason?: string | null }>): void {
  for (const r of list) if (r.offline === true) goDown(r.runtimeId, hostOffOf('RUNTIME_OFFLINE', r.offlineReason))
}

/** A ping's answer, or the one a turn-on came back with (R3 gap 2): any failed ping marks the link down, as a ping always
 *  has, and only one that gives its reason says whether the server's Astera is off. */
export function noteServerPing(runtimeId: string, r: { ok?: unknown; code?: string; reason?: string } | null | undefined, at: number = Date.now()): void {
  const up = r?.ok === true
  noteServerAnswer(runtimeId, !up, at, up ? undefined : hostOffOf(r?.code, r?.reason))
}

/** The Runtimes among `ids` whose link is down, each once and in order (null is a place with no server): what App asks
 *  every 10 s, as a link comes back only by an answer (real check, server runs). */
export const downServers = (ids: ReadonlyArray<string | null>): string[] =>
  [...new Set(ids.filter((id): id is string => id !== null && serverLinkOf(id).down))]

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

/** One ping of the Runtime (지금 다시 연결): whether it answered. Never rejects. */
export async function pingServer(runtimeId: string): Promise<boolean> {
  try {
    const r = (await window.api.remote.ping(runtimeId)) as { ok?: unknown; code?: string; reason?: string }
    noteServerPing(runtimeId, r)
    return r?.ok === true
  } catch {
    noteServerAnswer(runtimeId, true)
    return false
  }
}
