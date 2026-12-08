// Safe Mode's files in the plugins folder (Phase 4, PE-D part 3): the switch, and the Host starts counted toward a crash
// loop (spec §5.3 "crash loop 감지와 명시적 recovery state"). The Host counts its own starts that never settled, and three
// within 10 minutes turn Safe Mode on at the next start, with the reason in the switch's file (an empty file, as the CLI
// and a person's switch write it, means a person turned it on).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { writeWhole } from './pluginData'

/** The file whose presence is Safe Mode (Phase 4): `<profile>/plugins/safe-mode`. */
export const SAFE_MODE_FILE = 'safe-mode'
/** The unsettled Host starts' times: `<profile>/plugins/host-starts.json`, `{ version: 1, starts: number[] }`. */
export const HOST_STARTS_FILE = 'host-starts.json'
/** This many unsettled starts within the window turn Safe Mode on at the next start. */
export const CRASH_LOOP_STARTS = 3
export const CRASH_LOOP_WINDOW_MS = 10 * 60 * 1000
/** A start settles once its plugins have run this long with the Host still up. */
export const START_SETTLE_MS = 60_000

/** Why Safe Mode is on, when the Host turned it on. */
export interface SafeModeReason {
  by: 'crash-loop'
  at: number
}

/** The Host's reason for Safe Mode: none for an empty file, a person's, or one it cannot read. */
export async function safeModeReason(root: string): Promise<SafeModeReason | null> {
  try {
    const v = JSON.parse(await fs.readFile(path.join(root, SAFE_MODE_FILE), 'utf8')) as { by?: unknown; at?: unknown } | null
    return v?.by === 'crash-loop' && typeof v.at === 'number' ? { by: 'crash-loop', at: v.at } : null
  } catch {
    return null
  }
}

/** Safe Mode on, by the Host, because of a crash loop at `at`; written whole, so a Host that stops mid-write leaves the old
 *  file or the new one. */
export const writeCrashLoopSafeMode = (root: string, at: number): Promise<void> =>
  writeWhole(path.join(root, SAFE_MODE_FILE), { by: 'crash-loop', at, starts: CRASH_LOOP_STARTS })

/** The unsettled starts' times; a missing or unreadable file counts none. */
export async function readStarts(root: string): Promise<number[]> {
  try {
    const v = JSON.parse(await fs.readFile(path.join(root, HOST_STARTS_FILE), 'utf8')) as { starts?: unknown } | null
    return Array.isArray(v?.starts) ? v.starts.filter((t): t is number => typeof t === 'number' && Number.isFinite(t)) : []
  } catch {
    return []
  }
}

/** The starts file gone: Safe Mode turned off, or turned on by the loop it counted. */
export const clearStarts = (root: string): Promise<void> => fs.rm(path.join(root, HOST_STARTS_FILE), { force: true })

/** Writes the starts, or removes the file when none is left. */
export async function writeStarts(root: string, starts: readonly number[]): Promise<void> {
  if (starts.length === 0) return clearStarts(root)
  await writeWhole(path.join(root, HOST_STARTS_FILE), { version: 1, starts })
}

/** The starts still in the window before `now` (a time ahead of it, from a clock set back, counts none), and whether
 *  they are a crash loop. */
export function crashLoopOf(starts: readonly number[], now: number): { recent: number[]; loop: boolean } {
  const recent = starts.filter((t) => t > now - CRASH_LOOP_WINDOW_MS && t <= now)
  return { recent, loop: recent.length >= CRASH_LOOP_STARTS }
}

/** One start settled: its time removed (one of them, should two starts share a millisecond). */
export async function settleStart(root: string, at: number): Promise<void> {
  const starts = await readStarts(root)
  const i = starts.indexOf(at)
  if (i < 0) return
  starts.splice(i, 1)
  await writeStarts(root, starts)
}
