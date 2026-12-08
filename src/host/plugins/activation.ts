// A plugin's activation (PE-D part 1, spec §5.1 Activating → Active / Failed, §5.2 rollback): which installed copy may be
// kept as the previous version, and (Task 5) the watch that passes a copy once it has run steadily.
import type { PluginRecord } from './registry'

/** Whether the installed copy `r` may be kept as the previous version: it passed its check (or predates PE-D part 1 and was
 *  the active version), and no check of it failed since; it is not a dev working copy; the runtime has not given up on it,
 *  this Astera runs it, and the catalog has not revoked it. A restored copy checked again passed a check before, and so
 *  did a copy whose window ended while its pass waited to be settled (`passed`). */
export function isVerifiedCopy(r: PluginRecord, s: { failed: boolean; incompatible: string | null; revoked: string | null; passed?: boolean }): boolean {
  const checked = r.activation === undefined || r.activation.recheck === true || s.passed === true
  return checked && r.checkFailed === undefined && r.dev !== true && !s.failed && s.incompatible === null && s.revoked === null
}

export interface ActivationWatch {
  /** The plugin reached running: its steady window starts again from now. */
  running(id: string, operationId: string): void
  /** It is waiting to start again after a crash, or stopped: no pass until it runs again. */
  paused(id: string): void
  /** It is gone, or its check ended: forget it. */
  drop(id: string): void
  /** The operation whose window ended and whose pass is not settled yet: its verdict may wait behind another change of the
   *  plugin, which must still count the copy as verified (final review). Until the plugin is dropped or runs again. */
  passed(id: string): string | undefined
}

/** Passes a plugin under its check once it has run for `stableMs` with no crash or stop (the runtime's own steady window,
 *  PLUGIN_TIMINGS.stableMs). A failure is not this watch's: the runtime says when it gives up. */
export function createActivationWatch(d: {
  stableMs: number
  onPass: (id: string, operationId: string) => void
  setTimer?: (f: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
}): ActivationWatch {
  const set = d.setTimer ?? ((f: () => void, ms: number): unknown => setTimeout(f, ms))
  const clear = d.clearTimer ?? ((t: unknown): void => clearTimeout(t as ReturnType<typeof setTimeout>))
  const timers = new Map<string, unknown>()
  const passedOps = new Map<string, string>()
  const stop = (id: string): void => {
    const t = timers.get(id)
    if (t !== undefined) clear(t)
    timers.delete(id)
  }
  return {
    running(id, operationId) {
      stop(id)
      passedOps.delete(id)
      timers.set(
        id,
        set(() => {
          timers.delete(id)
          passedOps.set(id, operationId)
          d.onPass(id, operationId)
        }, d.stableMs)
      )
    },
    paused: stop,
    drop(id) {
      stop(id)
      passedOps.delete(id)
    },
    passed: (id) => passedOps.get(id)
  }
}
