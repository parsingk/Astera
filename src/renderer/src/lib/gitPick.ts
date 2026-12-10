// Picking rows in the Git panel (design §7): files in a staging list, lines in a diff. A click toggles one, Shift adds
// the run from the last one clicked, as in Sourcetree's lists.
export interface PickState<T> {
  picked: ReadonlySet<T>
  /** The item a Shift-click counts from: the last one toggled. */
  anchor: T | null
}

export const emptyPick = <T>(): PickState<T> => ({ picked: new Set<T>(), anchor: null })

/** toggle: flip one item, it becomes the anchor; range: add every item between the anchor and it, in `order` (toggle
 *  when there is no anchor); only: just this item. An item not in `order` changes nothing. */
export function pickIn<T>(cur: PickState<T>, order: readonly T[], item: T, mode: 'toggle' | 'range' | 'only'): PickState<T> {
  const at = order.indexOf(item)
  if (at < 0) return cur
  if (mode === 'only') return { picked: new Set([item]), anchor: item }
  const from = cur.anchor === null ? -1 : order.indexOf(cur.anchor)
  if (mode === 'range' && from >= 0) {
    const next = new Set(cur.picked)
    for (let i = Math.min(from, at); i <= Math.max(from, at); i++) next.add(order[i])
    return { picked: next, anchor: cur.anchor }
  }
  const next = new Set(cur.picked)
  if (next.has(item)) next.delete(item)
  else next.add(item)
  return { picked: next, anchor: item }
}
