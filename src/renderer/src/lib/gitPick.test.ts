import { describe, it, expect } from 'vitest'
import { emptyPick, pickIn } from './gitPick'

const order = ['a', 'b', 'c', 'd', 'e']
const set = (p: { picked: ReadonlySet<string> }): string[] => [...p.picked].sort()

describe('pickIn', () => {
  it('toggle adds then removes an item and makes it the anchor', () => {
    const one = pickIn(emptyPick<string>(), order, 'b', 'toggle')
    expect(set(one)).toEqual(['b'])
    expect(one.anchor).toBe('b')
    const none = pickIn(one, order, 'b', 'toggle')
    expect(set(none)).toEqual([])
    expect(none.anchor).toBe('b')
  })

  it('range adds the items between the anchor and it, in either direction, keeping earlier picks', () => {
    const start = pickIn(pickIn(emptyPick<string>(), order, 'a', 'toggle'), order, 'c', 'toggle')
    expect(set(pickIn(start, order, 'e', 'range'))).toEqual(['a', 'c', 'd', 'e'])
    expect(set(pickIn(start, order, 'b', 'range'))).toEqual(['a', 'b', 'c'])
  })

  it('range with no anchor toggles', () => {
    const p = pickIn(emptyPick<string>(), order, 'd', 'range')
    expect(set(p)).toEqual(['d'])
    expect(p.anchor).toBe('d')
  })

  it('only keeps just that item', () => {
    const p = pickIn(pickIn(emptyPick<string>(), order, 'a', 'toggle'), order, 'c', 'only')
    expect(set(p)).toEqual(['c'])
    expect(p.anchor).toBe('c')
  })

  it('an item not in the order changes nothing', () => {
    const p = pickIn(emptyPick<string>(), order, 'a', 'toggle')
    expect(pickIn(p, order, 'zz', 'toggle')).toBe(p)
    expect(pickIn(p, order, 'zz', 'range')).toBe(p)
  })
})
