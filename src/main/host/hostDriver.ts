// The app's view of who drives Jobs, as its Host says it (limits pass L3, design A38).
//
// A Host that announced `driver` pushes a `driver` message right after the hello and on every change.
// This keeps the last one, forgets it when the connection goes (what a gone Host said is not true of
// the next one), and tells ipc.ts each change so the window's Jobs sidebar can say why a parked Host
// starts nothing. A Host that stopped answering keeps its last report: the sidebar puts not answering
// first anyway (core/orchestration/jobsView.ts's jobsStall). An older Host says nothing, and nothing
// is known.
//
// ipc.ts only wires it: the client's onMessage to `pushed`, its onStatusChange to `status`.
import { HOST_FEATURE_DRIVER, type HostMessage } from '../../core/host/protocol'
import type { HostDriverReport } from '../../core/types'
import { holdOf } from '../../core/remote/limits'

export interface HostDriverView {
  /** A Host push. Takes `driver` from a Host that announced it; everything else is ignored. Never throws. */
  pushed(m: HostMessage): void
  /** Every change of the client's status. A connection that is gone, not merely silent, forgets the
   *  report. Never throws. */
  status(s: { connected: boolean; unresponsive: boolean }): void
  current(): HostDriverReport | null
}

const DRIVERS: ReadonlyArray<HostDriverReport['driver']> = ['host', 'app', 'parked']
const GATES: ReadonlyArray<HostDriverReport['gate']> = ['no-settings', 'migrated', 'not-migrated', 'unreadable', null]

/** The report a `driver` message carries, or null when it is not one this app can read (R3). */
function reportOf(m: unknown): HostDriverReport | null {
  const o = m as { driver?: unknown; gate?: unknown }
  if (!DRIVERS.includes(o.driver as HostDriverReport['driver'])) return null
  if (!GATES.includes(o.gate as HostDriverReport['gate'])) return null
  // What the Host holds back (remote short resources design §5.9): a reason or a count this app cannot read is left
  // out and the rest kept, since who drives is still true
  const hold = holdOf((m as { hold?: unknown }).hold)
  const held = heldOf((m as { held?: unknown }).held)
  const away = runIdsOf((m as { away?: unknown }).away)
  return {
    driver: o.driver as HostDriverReport['driver'],
    gate: o.gate as HostDriverReport['gate'],
    ...(hold ? { hold } : {}),
    ...(held ? { held } : {}),
    ...(away ? { away } : {})
  }
}

/** The counts per Run that are whole numbers above zero, or null when there is none. */
function heldOf(v: unknown): Record<string, number> | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const out: Record<string, number> = {}
  for (const [runId, n] of Object.entries(v)) if (typeof n === 'number' && Number.isInteger(n) && n > 0) out[runId] = n
  return Object.keys(out).length > 0 ? out : null
}

/** The Run ids of a list, or null when it holds none. */
const runIdsOf = (v: unknown): string[] | null => {
  const ids = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  return ids.length > 0 ? ids : null
}

/** One report as a string, for telling a change from the same again; the counts in a fixed order. */
const keyOf = (r: HostDriverReport | null): string =>
  r === null ? 'null' : JSON.stringify([r.driver, r.gate, r.hold ?? null, Object.entries(r.held ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)), [...(r.away ?? [])].sort()])

export function createHostDriverView(d: {
  status(): { features: readonly string[] }
  changed(r: HostDriverReport | null): void
  log(m: string): void
}): HostDriverView {
  const log = (m: string): void => {
    try {
      d.log(m)
    } catch {
      /* nowhere to say it */
    }
  }
  let current: HostDriverReport | null = null
  const set = (next: HostDriverReport | null): void => {
    if (keyOf(next) === keyOf(current)) return
    current = next
    try {
      d.changed(next === null ? null : { ...next })
    } catch (err) {
      log(`host: the driver could not be told to the window: ${String(err)}`)
    }
  }
  return {
    pushed: (m) => {
      try {
        if (m?.t !== 'driver' || !d.status().features.includes(HOST_FEATURE_DRIVER)) return
        const r = reportOf(m)
        if (r) set(r)
        else log('host: a driver push the app cannot read was dropped')
      } catch (err) {
        log(`host: a driver push could not be read: ${String(err)}`)
      }
    },
    status: (s) => {
      try {
        if (!s.connected && !s.unresponsive) set(null)
      } catch (err) {
        log(`host: the driver could not follow a status change: ${String(err)}`)
      }
    },
    current: () => (current === null ? null : { ...current })
  }
}
