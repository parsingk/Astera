// How the person arranged the plugins on the left rail (the person, 2026-12-08: "let me choose which plugins the rail
// shows", then "let me drag the rail's buttons to reorder them"): the order of their sidebar views, and those left to
// the More menu. Both are stored as the views' contribution keys (`<pluginId>:<viewId>`, core/plugins/manifest's
// contributionKey). A view in neither list shows, after the ordered ones; a key whose view is gone is kept, so a plugin
// removed and installed again keeps its place and its choice. Views that do not fit the window's height go to the More
// menu as well.
//
// node: no imports — the settings screen (renderer) and the settings store (main) both read this.

export interface PluginRail {
  order: string[]
  hidden: string[]
}

/** At most this many keys are kept in each list: more than any person installs, and a bound on a hand-edited file. */
export const PLUGIN_RAIL_KEYS_MAX = 200
const KEY_MAX = 300

/** One list as the text keys it holds, each once, in order; anything else is dropped. */
function readKeys(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const k of v) {
    if (typeof k !== 'string' || k.length === 0 || k.length > KEY_MAX || out.includes(k)) continue
    out.push(k)
    if (out.length === PLUGIN_RAIL_KEYS_MAX) break
  }
  return out
}

/** Read from a file a person can edit by hand: anything but a record is nothing arranged. */
export function readPluginRail(v: unknown): PluginRail {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return { order: [], hidden: [] }
  const r = v as { order?: unknown; hidden?: unknown }
  return { order: readKeys(r.order), hidden: readKeys(r.hidden) }
}

/** What to store: `undefined` while nothing is ordered or hidden, so the key stays out of the file. */
export function writablePluginRail(r: PluginRail): PluginRail | undefined {
  const out = readPluginRail(r)
  return out.order.length > 0 || out.hidden.length > 0 ? out : undefined
}
