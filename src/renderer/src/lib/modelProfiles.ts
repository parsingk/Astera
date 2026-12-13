// This computer's model profiles as the screens last read them: one list the Settings tab and the session forms share, so
// a profile made or renamed in one place shows in the others without each asking the Host again. A read that fails keeps
// the last list. The Host answers `{ profiles, allowedEndpoints }`; both are kept, and `loaded` says whether any read has
// succeeded yet, so a form can tell a profile deleted since from a list not read yet.
import { useEffect, useSyncExternalStore } from 'react'
import type { ModelProfile } from '../../../core/modelProfiles/types'

export interface ModelProfilesState {
  profiles: ModelProfile[]
  allowedEndpoints: string[]
  /** False until the first read that succeeded (or a list a screen handed over); a failed read leaves it as it was. */
  loaded: boolean
}

let state: ModelProfilesState = { profiles: [], allowedEndpoints: [], loaded: false }
const listeners = new Set<() => void>()
/** One read at a time: every screen that mounts asks at once. */
let reading: Promise<void> | null = null

/** Whoever changes a profile hands over what it read, so the rest of the app follows. */
export function publishModelProfiles(next: Omit<ModelProfilesState, 'loaded'>): void {
  state = { ...next, loaded: true }
  for (const l of listeners) l()
}

export function reloadModelProfiles(): Promise<void> {
  reading ??= window.api.modelProfiles
    .list()
    .catch(() => null)
    .then((r) => {
      if (r?.ok && Array.isArray(r.body.profiles))
        publishModelProfiles({
          profiles: r.body.profiles as ModelProfile[],
          allowedEndpoints: Array.isArray(r.body.allowedEndpoints) ? (r.body.allowedEndpoints as string[]) : []
        })
    })
    .finally(() => {
      reading = null
    })
  return reading
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

const snapshot = (): ModelProfilesState => state
/** The list as last read, outside React (tests, and a caller that reads it once). */
export const modelProfilesSnapshot = snapshot

/** The list as last read, read again once when the caller mounts. */
export function useModelProfiles(): ModelProfilesState {
  useEffect(() => {
    void reloadModelProfiles()
  }, [])
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
