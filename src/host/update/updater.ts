// A Runtime changing to the version installed over it (remote update design §5.3 to §5.5): asked by a person, it holds
// new Job work, looks every few seconds at what is still at work, and leaves once nothing is. Whoever started this Host
// starts the next one, which is the new version. The wait is kept here and nowhere else: a Host that dies meanwhile is
// followed by the new version too, which is what was asked for.

import type { RuntimeUpdate, UpdateAnswer, UpdateEnds, WorkingItem } from '../../core/remote/update'
import { compareVersions } from '../../core/versions'

/** Between two looks, and the least time two quiet looks in a row are apart. */
export const UPDATE_LOOK_MS = 5_000
/** How long commands already taken (a file being saved, a Git write) may still take once the Host leaves. */
export const IN_FLIGHT_MAX_MS = 20_000
/** The answer that says the Host leaves goes out before the Host does. */
export const ANSWER_FIRST_MS = 300
/** The names an answer carries; the rest are counted. */
export const NAMES_MAX = 20

type Look = { working: WorkingItem[]; ends: UpdateEnds }
const NOTHING: Look = { working: [], ends: { sessions: 0, terminals: 0, coordinated: 0 } }
type Refused = { status: 409 | 500; body: { error: string } }

const NO_STARTER: Refused = { status: 500, body: { error: 'the installed program could not be started to take over, so this Host stays' } }

export interface HostUpdater {
  ask(when: 'idle' | 'now' | 'cancel'): Promise<{ status: 200; body: UpdateAnswer } | Refused>
  /** For the overview: null while no newer version is installed. */
  view(): Promise<RuntimeUpdate | null>
  /** The Host leaves, whatever for: no look from here on. Never throws. */
  dispose(): void
}

const KINDS: ReadonlyArray<[WorkingItem['kind'], string]> = [
  ['job', 'job'],
  ['session', 'session'],
  ['run', 'run']
]
const ofKind = (working: readonly WorkingItem[], kind: WorkingItem['kind']): number => working.filter((w) => w.kind === kind).length
/** `2 jobs and 1 run`: the log says how many of each, not their names. */
const tally = (working: readonly WorkingItem[]): string => {
  const parts = KINDS.map(([kind, word]) => ({ n: ofKind(working, kind), word }))
    .filter((p) => p.n > 0)
    .map((p) => `${p.n} ${p.word}${p.n === 1 ? '' : 's'}`)
  return parts.length <= 1 ? (parts[0] ?? 'nothing') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

export function createHostUpdater(d: {
  /** The version this Host runs. */
  running: string
  /** The version installed where it was launched from, or null when none can be read (installed.ts). */
  installed(): Promise<string | null>
  working(): Promise<Look>
  /** The machine's own desktop app is attached: it would start its own Host again. */
  hasApp(): boolean
  /** The start gate: holds new Job work for this version, or opens again (admission.ts). */
  hold(version: string | null): void
  /** Wakes what the gate held. */
  wake(): void
  /** Refuses new commands from here on and waits for those in flight, for at most `ms`. */
  settle(ms: number): Promise<void>
  /** Makes sure something starts the new version once this Host is gone; false when nothing could be made to. */
  handOver(): Promise<boolean>
  leave(): void
  log(message: string): void
  now(): number
  after(ms: number, fn: () => void): () => void
}): HostUpdater {
  /** The version waited for, or null when nothing waits. */
  let waiting: string | null = null
  let leaving: UpdateAnswer | null = null
  /** A leaving under way whose starter is not there yet: whoever asks meanwhile hears how it ends. */
  let going: Promise<UpdateAnswer | null> | null = null
  let quietSince: number | null = null
  let looking = false
  let failed: string | null = null
  let disposed = false
  let cancelLook: (() => void) | null = null
  let cancelLeave: (() => void) | null = null

  const newer = (version: string | null): version is string => version !== null && compareVersions(version, d.running) > 0
  const installedNow = (): Promise<string | null> => d.installed().catch(() => null)
  const named = (look: Look): Pick<UpdateAnswer, 'working' | 'counts' | 'more' | 'ends'> => ({
    working: look.working.slice(0, NAMES_MAX),
    counts: { job: ofKind(look.working, 'job'), session: ofKind(look.working, 'session'), run: ofKind(look.working, 'run') },
    more: Math.max(0, look.working.length - NAMES_MAX),
    ends: look.ends
  })

  const stopLooking = (): void => {
    cancelLook?.()
    cancelLook = null
    waiting = null
    quietSince = null
    failed = null
  }
  const callOff = (why: string): void => {
    if (waiting !== null) d.log(`update: the change to ${waiting} is called off: ${why}`)
    stopLooking()
    d.hold(null)
    d.wake()
  }

  /** Leaves for `version`, unless nothing could be made to start it: then this Host stays, which is better than none. */
  const go = (version: string, look: Look): Promise<UpdateAnswer | null> => {
    going ??= leaveFor(version, look).finally(() => {
      going = null
    })
    return going
  }
  const leaveFor = async (version: string, look: Look): Promise<UpdateAnswer | null> => {
    d.hold(version)
    const starts = await d.handOver().catch(() => false)
    if (disposed) return null
    if (!starts) {
      waiting ??= version
      callOff(`the installed program could not be started to take over`)
      return null
    }
    stopLooking()
    leaving = { state: 'leaving', installed: version, running: d.running, ...named(look) }
    cancelLeave = d.after(ANSWER_FIRST_MS, () => {
      cancelLeave = null
      void d
        .settle(IN_FLIGHT_MAX_MS)
        .catch(() => {})
        .then(() => {
          if (!disposed) d.leave()
        })
    })
    return leaving
  }

  const look = async (): Promise<void> => {
    if (waiting === null || looking || leaving !== null || going !== null || disposed) return
    looking = true
    try {
      const seen = await d.working()
      if (waiting === null || disposed) return
      failed = null
      if (seen.working.length > 0) {
        quietSince = null
        return
      }
      const at = d.now()
      if (quietSince === null) {
        quietSince = at
        return
      }
      if (at - quietSince < UPDATE_LOOK_MS) return
      const version = await installedNow()
      if (waiting === null || disposed) return
      // Not readable for a moment is a package being replaced: the next look asks again
      if (version === null) return
      if (!newer(version)) return callOff(`no newer version than ${d.running} is installed any more`)
      // Its app would start a Host of its own again: the change is refused under it, and a wait is no different
      if (d.hasApp()) return callOff('the Astera app was opened on this computer')
      const said = `update: nothing is at work any more; leaving for ${version}`
      if ((await go(version, seen)) !== null) d.log(said)
    } catch (e) {
      // What cannot be read is not idle
      quietSince = null
      const why = e instanceof Error ? e.message : String(e)
      if (failed !== why) d.log(`update: what is at work could not be read, so the change waits: ${why}`)
      failed = why
    } finally {
      looking = false
    }
  }
  const schedule = (): void => {
    cancelLook = d.after(UPDATE_LOOK_MS, () => {
      cancelLook = null
      void look().then(() => {
        if (waiting !== null && leaving === null && !disposed && cancelLook === null) schedule()
      })
    })
  }

  return {
    ask: async (when) => {
      // One ask is on its way out already: this one hears how that ends, and tries nothing of its own
      if (going !== null) {
        const left = await going
        if (left !== null) return { status: 200, body: left }
        if (when !== 'cancel') return NO_STARTER
      }
      if (leaving !== null) return { status: 200, body: leaving }
      const installed = await installedNow()
      if (when === 'cancel') {
        if (waiting !== null) callOff('as asked')
        return { status: 200, body: { state: 'none', installed: installed ?? d.running, running: d.running, ...named(NOTHING) } }
      }
      if (!newer(installed))
        return {
          status: 409,
          body: {
            error:
              installed === null
                ? 'the version installed on this computer could not be read, so there is nothing to change to'
                : `no newer version is installed on this computer: it runs ${d.running} and ${installed} is installed. Install the newer package first`
          }
        }
      if (d.hasApp())
        return { status: 409, body: { error: 'the Astera app is open on this computer and would start a Host again; close it there first' } }
      let seen: Look = NOTHING
      try {
        seen = await d.working()
      } catch (e) {
        const why = `what is at work could not be read: ${e instanceof Error ? e.message : String(e)}`
        // A change at once does not turn on it, and is what a person has left when something here is broken
        if (when !== 'now') return { status: 500, body: { error: why } }
        d.log(`update: ${why}`)
      }
      // Another ask went ahead while this one read
      if (leaving !== null) return { status: 200, body: leaving }
      if (when === 'now' || seen.working.length === 0) {
        const left = await go(installed, seen)
        if (left === null) return NO_STARTER
        d.log(`update: leaving for ${installed} as asked, with ${tally(seen.working)} at work`)
        return { status: 200, body: left }
      }
      if (waiting === null) {
        waiting = installed
        d.hold(installed)
        d.log(`update: waiting to change from ${d.running} to ${installed} for ${tally(seen.working)}; new Job work starts on the new version`)
        schedule()
      }
      return { status: 200, body: { state: 'waiting', installed, running: d.running, ...named(seen) } }
    },
    view: async () => {
      const installed = await installedNow()
      if (!newer(installed)) return null
      return { installed, running: d.running, waiting: waiting !== null, ...named(await d.working()) }
    },
    dispose: () => {
      disposed = true
      cancelLook?.()
      cancelLeave?.()
      cancelLook = null
      cancelLeave = null
      waiting = null
    }
  }
}
