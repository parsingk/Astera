// The Settings dot (PE-D part 2a): plugin notices (an update, a revocation) the person has not seen yet. What was seen is
// a per-viewer convenience in local storage; storage that is missing or refuses reads as nothing seen.
import type { PluginRow } from '../../../core/plugins/pluginRows'

const KEY = 'astera.pluginNoticesSeen'

/** The notices in `rows` not in `seen`. */
export function unseenNotices(rows: readonly PluginRow[], seen: ReadonlySet<string>): string[] {
  return rows.flatMap((r) => r.notices ?? []).filter((n) => !seen.has(n))
}

export function readSeenNotices(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

/** What was seen once `keys` are marked: kept in memory from `prev`, so storage that refuses cannot bring them back (final
 *  review I3), and written to storage as a convenience. */
export function noticesSeenAfter(prev: ReadonlySet<string>, keys: readonly string[]): Set<string> {
  markNoticesSeen(keys)
  return new Set([...prev, ...keys])
}

/** The notices to mark seen now: those listed while Settings is open on the plugins tab, and none otherwise. */
export function noticesToMark(settingsOpen: boolean, tab: string, unseen: readonly string[]): readonly string[] {
  return settingsOpen && tab === 'plugins' ? unseen : []
}

/** Marks `keys` seen, beside what was seen before. */
export function markNoticesSeen(keys: readonly string[]): void {
  try {
    const all = readSeenNotices()
    for (const k of keys) all.add(k)
    localStorage.setItem(KEY, JSON.stringify([...all]))
  } catch {
    /* a viewer convenience: nothing is lost but the dot coming back */
  }
}
