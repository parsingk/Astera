// The paired Runtimes' part of what needs a person (IDE-04), read every few seconds, as a Runtime pushes nothing to this
// app. Only a Runtime this app is in touch with is asked by itself: one it has not asked since it started is asked as the
// person opens the list, so that no link is made on its own. One that does not answer keeps its last lines, as not sure.
import { useEffect, useRef, useState } from 'react'
import type { RemoteRuntimeInfo } from '../../../core/types'
import type { Need } from './needsYou'
import { readRemoteNeeds } from './remoteNeeds'
import { pollEvery, readFacts, remoteCall, type PollStop } from './remoteSessions'

export const REMOTE_NEEDS_MS = 15_000
/** How often one that did not answer is asked again. */
export const REMOTE_NEEDS_DOWN_MS = 60_000

export type PairedRuntime = Pick<RemoteRuntimeInfo, 'runtimeId' | 'name' | 'offline' | 'disconnected'>
export interface RemoteNeeds {
  runtime: NonNullable<Need['runtime']>
  /** `reading` the first time only. */
  state: 'reading' | 'ok' | 'down'
  /** When it last answered (epoch ms). */
  readAt: number | null
  items: Need[]
}

export function createRemoteNeedsWatch(d: {
  /** Null where the list could not be read. */
  paired(): Promise<PairedRuntime[] | null>
  read(runtime: RemoteNeeds['runtime']): Promise<Need[] | null>
  onChange(state: RemoteNeeds[]): void
  now(): number
}): { tick(open: boolean): Promise<void>; state(): RemoteNeeds[] } {
  const held = new Map<string, RemoteNeeds>()
  const askedAt = new Map<string, number>()
  const busy = new Set<string>()
  const state = (): RemoteNeeds[] => [...held.values()]
  const put = (r: RemoteNeeds): void => {
    held.set(r.runtime.id, r)
    d.onChange(state())
  }
  const down = (runtime: RemoteNeeds['runtime']): void => {
    const was = held.get(runtime.id)
    put({ runtime, state: 'down', readAt: was?.readAt ?? null, items: (was?.items ?? []).map((n) => ({ ...n, unsure: true as const })) })
  }
  const ask = async (runtime: RemoteNeeds['runtime']): Promise<void> => {
    busy.add(runtime.id)
    askedAt.set(runtime.id, d.now())
    if (!held.has(runtime.id)) put({ runtime, state: 'reading', readAt: null, items: [] })
    const items = await d.read(runtime).catch(() => null)
    busy.delete(runtime.id)
    // Unpaired meanwhile
    if (!held.has(runtime.id)) return
    if (items === null) down(runtime)
    else put({ runtime, state: 'ok', readAt: d.now(), items })
  }
  return {
    state,
    tick: async (open) => {
      const paired = await d.paired()
      if (paired === null) return
      for (const id of [...held.keys()]) {
        if (paired.some((r) => r.runtimeId === id)) continue
        held.delete(id)
        d.onChange(state())
      }
      for (const r of paired) {
        const runtime = { id: r.runtimeId, name: r.name }
        const was = held.get(runtime.id)
        if (r.disconnected) {
          if (was && was.state !== 'down') down(runtime)
          continue
        }
        if (busy.has(runtime.id) || (!open && !was && r.offline !== false)) continue
        if (!open && was?.state === 'down' && d.now() - askedAt.get(runtime.id)! < REMOTE_NEEDS_DOWN_MS) continue
        void ask(runtime)
      }
    }
  }
}

/** The Runtimes' part, for App. `open`: the list is on screen. */
export function useRemoteNeeds(open: boolean, unregistered: string): RemoteNeeds[] {
  const [state, setState] = useState<RemoteNeeds[]>([])
  const now = useRef({ open, unregistered })
  now.current = { open, unregistered }
  const poll = useRef<PollStop | null>(null)
  useEffect(() => {
    let stopped = false
    const watch = createRemoteNeedsWatch({
      paired: () => window.api.remote.list().catch(() => null),
      read: (runtime) =>
        readRemoteNeeds(runtime, {
          projects: (id) => window.api.remote.projects(id),
          jobs: (id, project) => window.api.orch.list(project, id),
          call: remoteCall,
          facts: readFacts,
          unregistered: now.current.unregistered
        }),
      onChange: (next) => {
        // The time alone is no change while it answers: nothing shows it then
        if (!stopped) setState((prev) => (JSON.stringify(shown(prev)) === JSON.stringify(shown(next)) ? prev : next))
      },
      now: Date.now
    })
    poll.current = pollEvery(() => watch.tick(now.current.open), REMOTE_NEEDS_MS, { paused: () => document.hidden })
    const back = (): void => {
      if (!document.hidden) poll.current?.now()
    }
    document.addEventListener('visibilitychange', back)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', back)
      poll.current?.()
    }
  }, [])
  useEffect(() => {
    if (open) poll.current?.now()
  }, [open])
  return state
}

const shown = (all: RemoteNeeds[]): unknown => all.map((r) => (r.state === 'ok' ? { ...r, readAt: null } : r))
