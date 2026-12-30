// What a finished remote run made (remote render and outputs design §7.4). When a run ends, the Host looks once through
// the run's folder for videos and images written while it ran (core/files/outputs.ts) and keeps the list on the run's row;
// nothing is written to disk and nobody had to say where the outputs go. Then, when the remote has ffprobe, the files listed
// (twenty at most, never the thousands a frame render writes) get their facts.

import { scanOutputs, type Limits } from '../../core/files/outputs'
import type { RunOutputs } from '../../core/remote/outputs'
import type { MediaProbe } from '../media/probe'

/** How many of a run's listed outputs are probed at once. */
const PROBE_BATCH = 2

/** The outputs of the Host's runs: `recordExit` is told of each run that ended (host/index.ts, beside the test
 *  results) and never rejects. `set` puts the list on the run's row, once after the scan and again after each batch of
 *  facts, so a window watching the project sees the rows at once and the facts as they come. */
export function createRunOutputs(d: {
  /** The project's read rules: the real path of `rel` under `root` (the root itself as the empty path), or null when
   *  it may not be read; and the part of them a name alone decides (projectReadRules). */
  realOf(root: string, rel: string): Promise<string | null>
  closed?(real: string): boolean
  probe: MediaProbe
  set(runId: string, o: RunOutputs): void
  /** Whether the run is still held: one that was dismissed, or whose seat ▶ took, has no row for its outputs, and
   *  nothing more is read for it. */
  held(runId: string): boolean
  log(m: string): void
  limits?: Limits
  now?: () => number
}): { recordExit(s: { runId: string; projectPath: string; startedAt: number }, cwd: string): Promise<void> } {
  return {
    async recordExit(s, cwd) {
      try {
        const root = s.projectPath
        const scanned = await scanOutputs({ root, cwd, since: s.startedAt, realOf: (rel) => d.realOf(root, rel), closed: d.closed, limits: d.limits, now: d.now })
        if (scanned === null || !d.held(s.runId)) return
        d.set(s.runId, scanned)
        let files = scanned.files
        for (let i = 0; i < files.length; i += PROBE_BATCH) {
          // Let go while the last batch was read: its probes would only keep an open tab's own question waiting
          if (!d.held(s.runId)) return
          const batch = files.slice(i, i + PROBE_BATCH)
          const answers = await Promise.all(
            batch.map(async (f) => {
              const real = await d.realOf(root, f.rel)
              return real === null ? ('failed' as const) : d.probe.probe(real)
            })
          )
          // No ffprobe on this computer: the rows stay as they are, with their sizes
          if (answers.includes('no-ffprobe')) return
          let learned = false
          const next = files.slice()
          answers.forEach((facts, n) => {
            if (typeof facts === 'string' || Object.keys(facts).length === 0) return
            next[i + n] = { ...files[i + n], facts }
            learned = true
          })
          if (!learned) continue
          if (!d.held(s.runId)) return
          files = next
          d.set(s.runId, { ...scanned, files })
        }
      } catch (e) {
        d.log(`outputs of run ${s.runId}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
}
