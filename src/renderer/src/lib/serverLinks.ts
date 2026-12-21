/** Whether each paired Runtime's link is down, as the server views see it (remote workspace screens design §2.8): every
 *  answer a server source gets moves it, and so does the paired list (`remote.list` says `offline: true`). `lastReadAt`
 *  is when the screen last had an answer from it, which the status bar shows while it is down: an answer while the link
 *  is up is kept quietly and redraws nothing (review M1); only a change of `down` reaches the listeners. */
import { useSyncExternalStore } from 'react'

export type ServerLink = { down: boolean; lastReadAt: number | null }

const UNKNOWN: ServerLink = { down: false, lastReadAt: null }
const links = new Map<string, ServerLink>()
/** When each Runtime last answered, kept without telling anyone: read only when its link goes down. */
const lastAnswer = new Map<string, number>()
const listeners = new Set<() => void>()

function goDown(runtimeId: string): void {
  const prev = links.get(runtimeId) ?? UNKNOWN
  if (prev.down) return
  links.set(runtimeId, { down: true, lastReadAt: lastAnswer.get(runtimeId) ?? prev.lastReadAt })
  for (const fn of [...listeners]) fn()
}

/** One answer from a Runtime: offline marks it down with when it last answered; any other answer, a refusal included,
 *  is the Runtime answering, which tells anyone only when the link was down. */
export function noteServerAnswer(runtimeId: string, offline: boolean, at: number = Date.now()): void {
  if (offline) return goDown(runtimeId)
  lastAnswer.set(runtimeId, at)
  if (!(links.get(runtimeId) ?? UNKNOWN).down) return
  links.set(runtimeId, { down: false, lastReadAt: at })
  for (const fn of [...listeners]) fn()
}

/** The paired list's word on each Runtime: only `offline: true` says something (null is "not asked yet"). */
export function noteServerList(list: ReadonlyArray<{ runtimeId: string; offline: boolean | null }>): void {
  for (const r of list) if (r.offline === true) goDown(r.runtimeId)
}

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
    const r = (await window.api.remote.ping(runtimeId)) as { ok?: unknown }
    const up = r?.ok === true
    noteServerAnswer(runtimeId, !up)
    return up
  } catch {
    noteServerAnswer(runtimeId, true)
    return false
  }
}
