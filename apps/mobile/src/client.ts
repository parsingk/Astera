// The one client of the app, and how a screen follows it.
import Constants from 'expo-constants'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Platform } from 'react-native'
import { createMobileClient, type ComputerView, type JobDetail, type LinkState, type PairStep, type Talk, type View, jobDetail } from '../../../packages/mobile-client/src'
import Link, { type NetworkKind } from '../modules/astera-link'
import { steady } from './lib/link'
import { createPairing } from './lib/pairing'
import { createPlatform } from './platform'

export const client = createMobileClient({ platform: createPlatform(), version: Constants.expoConfig?.version ?? '', os: Platform.OS === 'ios' ? 'ios' : 'android' })
export const pairing = createPairing(client.pair, () => Link.phoneName())

/** What was kept of the last time: being read, read, or not readable. */
export type Start = 'reading' | 'ready' | 'unread'
let start: Start = 'reading'
const starts = new Set<() => void>()
const now = (s: Start): void => {
  start = s
  starts.forEach((cb) => cb())
}
export function load(): void {
  now('reading')
  client.load().then(() => now('ready'), () => now('unread'))
}
load()

export const useStart = (): Start =>
  useSyncExternalStore((cb) => {
    starts.add(cb)
    return () => void starts.delete(cb)
  }, () => start)

export const useComputers = (): readonly ComputerView[] => useSyncExternalStore(client.on, client.computers)
export const useComputer = (runtimeId: string): ComputerView | undefined => useComputers().find((c) => c.runtimeId === runtimeId)
/** The one whose lists the tabs show. */
export const useChosen = (): ComputerView | undefined => useComputers()[0]

const states = new Map<string, LinkState>()
// Before any screen hears of a change, for this module is there before the first of them
client.on(() => client.computers().forEach((c) => states.set(c.runtimeId, steady(states.get(c.runtimeId), c.state))))
/** How the connection to it is shown. */
export const stateOf = (c: ComputerView): LinkState => states.get(c.runtimeId) ?? c.state

export const useNetwork = (): NetworkKind =>
  useSyncExternalStore((cb) => {
    const s = Link.addListener('network', cb)
    return () => s.remove()
  }, () => Link.network())

/** One Job with its Tasks, kept current while a screen shows it. */
export function useJob(c: ComputerView, id: string): View<JobDetail> | null {
  const [view, setView] = useState<View<JobDetail> | null>(null)
  const { runtimeId } = c
  useEffect(() => {
    setView(null)
    const at = client.computers().find((x) => x.runtimeId === runtimeId)
    // What a session waits for is said of the session alone
    return at?.watch('jobs-get', { id }, { read: jobDetail, hears: (e) => e.jobId === id || (e.jobId === undefined && e.sessionId !== undefined), onView: setView })
  }, [runtimeId, id])
  return view
}
/** What was said in one session, read while a screen shows it. Where it is not `open` none of it is asked for or held. */
export function useTalk(c: ComputerView, id: string, open: boolean): { view: View<Talk> | null; older(): Promise<boolean> } {
  const [view, setView] = useState<View<Talk> | null>(null)
  const current = useRef<ReturnType<ComputerView['conversation']> | null>(null)
  const { runtimeId } = c
  useEffect(() => {
    if (!open) return
    const talk = client.computers().find((x) => x.runtimeId === runtimeId)?.conversation(id, setView)
    current.current = talk ?? null
    return () => {
      current.current = null
      talk?.close()
      setView(null)
    }
  }, [runtimeId, id, open])
  return { view: open ? view : null, older: useCallback(async () => (await current.current?.older()) ?? false, []) }
}
export const usePairing = (): PairStep | null => useSyncExternalStore(pairing.on, pairing.step)
