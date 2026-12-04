// What Settings › Plugins shows of an install in flight (PE-E part 1), apart from the component so it is tested with a
// clock: the Host's `plugins-progress` records, read every 500 ms while a change of the tab's own runs or any record is
// there (an install from the CLI, an auto-update), and every 3 seconds otherwise. The read is beside the Host's change
// queue, so it never waits behind the install it is about.
import type { PluginsCallAnswer } from '../../../core/types'

type Row = Record<string, unknown>
const isRecord = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as { id?: unknown }).id === 'string'

/** Reads at once, then again after each read, at the fast pace while `fast()` or a record is there and the slow one
 *  otherwise. A failed read shows nothing being installed: a Host that went has no stage, and no Cancel that would
 *  answer nothing. `now()` reads at once (a change starting between slow ticks) and starts the pace again from it. */
export function createProgressPoller(d: {
  read: () => Promise<PluginsCallAnswer>
  onRecords: (records: Row[]) => void
  fast: () => boolean
  fastMs?: number
  slowMs?: number
}): { start(): () => void; now(): Promise<void> } {
  const fastMs = d.fastMs ?? 500
  const slowMs = d.slowMs ?? 3_000
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let records: Row[] = []
  let reading: Promise<void> | null = null
  const schedule = (): void => {
    if (!running) return
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => void now(), d.fast() || records.length > 0 ? fastMs : slowMs)
  }
  const now = (): Promise<void> => {
    if (reading) return reading
    if (timer !== null) clearTimeout(timer)
    timer = null
    reading = (async () => {
      try {
        const r = await d.read()
        records = r.ok && Array.isArray(r.body.changes) ? r.body.changes.filter(isRecord) : []
        d.onRecords(records)
      } finally {
        reading = null
        schedule()
      }
    })()
    return reading
  }
  return {
    now,
    start: () => {
      running = true
      void now()
      return () => {
        running = false
        if (timer !== null) clearTimeout(timer)
        timer = null
      }
    }
  }
}
