// The commit graph's lanes, row by row, for rows in topological order (children before parents). Node-free and pure:
// the state carries from one page of history to the next, so a page laid out after another draws the same as the
// whole history laid out at once.
//
// Each lane slot holds the hash it is waiting for. A commit takes the leftmost slot waiting for it (or a free one,
// for a branch tip), every other slot waiting for it ends in its node, its first parent continues in its own slot,
// and each further parent joins a slot already waiting for that parent or opens a new one. Several slots may wait for
// the same commit, so branch lines meet at the commit they forked from, as Sourcetree draws them.

/** A line inside one row: `up` from the row's top edge (lane `from`) to its middle (lane `to`); `down` from the
 *  middle (lane `from`) to the bottom edge (lane `to`). */
export interface GraphEdge {
  from: number
  to: number
  /** Colour index, 0..7 (laneColor). */
  color: number
}

export interface GraphRow {
  /** The node's lane. */
  lane: number
  color: number
  up: GraphEdge[]
  down: GraphEdge[]
  /** Lanes this row draws in: 1 + the highest one used. */
  width: number
}

export interface LaneState {
  lanes: (string | null)[]
  colors: number[]
  nextColor: number
}

const COLOR_COUNT = 8

export function layoutGraph(
  rows: readonly { hash: string; parents: readonly string[] }[],
  state?: LaneState,
): { rows: GraphRow[]; state: LaneState } {
  const lanes = state ? [...state.lanes] : []
  const colors = state ? [...state.colors] : []
  let nextColor = state?.nextColor ?? 0
  const takeColor = (): number => {
    const c = nextColor
    nextColor = (nextColor + 1) % COLOR_COUNT
    return c
  }
  const freeSlot = (): number => {
    const i = lanes.indexOf(null)
    return i < 0 ? lanes.length : i
  }

  const out: GraphRow[] = []
  for (const row of rows) {
    let lane = lanes.indexOf(row.hash)
    if (lane < 0) {
      lane = freeSlot()
      lanes[lane] = null
      colors[lane] = takeColor()
    }
    const color = colors[lane]

    const up: GraphEdge[] = []
    for (let j = 0; j < lanes.length; j++) {
      if (lanes[j] === null) continue
      up.push({ from: j, to: lanes[j] === row.hash ? lane : j, color: colors[j] })
    }
    for (let j = 0; j < lanes.length; j++) if (lanes[j] === row.hash) lanes[j] = null

    const passing: number[] = []
    for (let j = 0; j < lanes.length; j++) if (lanes[j] !== null) passing.push(j)

    const down: GraphEdge[] = []
    const seen = new Set<string>()
    row.parents.forEach((p, n) => {
      if (seen.has(p)) return
      seen.add(p)
      if (n === 0) {
        lanes[lane] = p
        down.push({ from: lane, to: lane, color })
        return
      }
      const waiting = lanes.indexOf(p)
      if (waiting >= 0 && waiting !== lane) {
        down.push({ from: lane, to: waiting, color: colors[waiting] })
        return
      }
      const slot = freeSlot()
      lanes[slot] = p
      colors[slot] = takeColor()
      down.push({ from: lane, to: slot, color: colors[slot] })
    })
    for (const j of passing) down.push({ from: j, to: j, color: colors[j] })

    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop()
    colors.length = lanes.length

    let width = lane + 1
    for (const e of [...up, ...down]) width = Math.max(width, e.from + 1, e.to + 1)
    out.push({ lane, color, up, down, width })
  }
  return { rows: out, state: { lanes: [...lanes], colors: [...colors], nextColor } }
}
