// The one client of the app, and how a screen follows it.
import Constants from 'expo-constants'
import { useSyncExternalStore } from 'react'
import { Platform } from 'react-native'
import { createMobileClient, type ComputerView, type PairStep } from '../../../packages/mobile-client/src'
import Link from '../modules/astera-link'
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
export const usePairing = (): PairStep | null => useSyncExternalStore(pairing.on, pairing.step)
