import { describe, it, expect } from 'vitest'
import { layoutGraph } from './graph'

type R = { hash: string; parents: string[] }
const r = (hash: string, ...parents: string[]): R => ({ hash, parents })

describe('layoutGraph', () => {
  it('a straight history stays in lane 0', () => {
    const { rows } = layoutGraph([r('C3', 'C2'), r('C2', 'C1'), r('C1')])
    expect(rows.map((x) => x.lane)).toEqual([0, 0, 0])
    expect(rows.map((x) => x.width)).toEqual([1, 1, 1])
    expect(rows[0].up).toEqual([])
    expect(rows[0].down).toEqual([{ from: 0, to: 0, color: 0 }])
    expect(rows[1].up).toEqual([{ from: 0, to: 0, color: 0 }])
    expect(rows[2].down).toEqual([])
  })

  it('a merge opens a second lane and the branch rejoins at its fork', () => {
    const { rows } = layoutGraph([r('M', 'A', 'B'), r('A', 'F'), r('B', 'F'), r('F')])
    const [m, a, b, f] = rows
    expect(m.lane).toBe(0)
    expect(m.down.map((e) => [e.from, e.to])).toEqual([[0, 0], [0, 1]])
    expect(a.lane).toBe(0)
    expect(b.lane).toBe(1)
    expect(f.lane).toBe(0)
    expect(f.up.map((e) => [e.from, e.to])).toEqual([[0, 0], [1, 0]])
    expect(b.color).not.toBe(a.color)
    expect(f.width).toBe(2)
  })

  it('two unmerged tips get separate lanes', () => {
    const { rows } = layoutGraph([r('X', 'P'), r('Y', 'P'), r('P')])
    expect(rows.map((x) => x.lane)).toEqual([0, 1, 0])
    expect(rows[1].up).toEqual([{ from: 0, to: 0, color: rows[0].color }])
    expect(rows[2].up.map((e) => [e.from, e.to])).toEqual([[0, 0], [1, 0]])
  })

  it('an octopus merge opens a lane per extra parent', () => {
    const { rows } = layoutGraph([r('O', 'A', 'B', 'C'), r('A'), r('B'), r('C')])
    const targets = rows[0].down.map((e) => e.to)
    expect(new Set(targets).size).toBe(3)
    expect(rows[0].width).toBe(3)
  })

  it('a parent already expected in another lane joins it instead of opening a third', () => {
    const { rows } = layoutGraph([r('Y', 'Q'), r('X', 'P', 'Q'), r('P'), r('Q')])
    const x = rows[1]
    expect(x.lane).toBe(1)
    expect(x.down.map((e) => [e.from, e.to]).sort()).toEqual([[0, 0], [1, 0], [1, 1]])
    expect(x.width).toBe(2)
  })

  it('a pass-through lane draws straight through a row', () => {
    const { rows } = layoutGraph([r('M', 'A', 'B'), r('A', 'F'), r('B', 'F'), r('F')])
    expect(rows[1].down).toContainEqual({ from: 1, to: 1, color: rows[2].color })
    expect(rows[1].up).toContainEqual({ from: 1, to: 1, color: rows[2].color })
  })

  it('does not change the state it was given', () => {
    const first = layoutGraph([r('A', 'B')])
    const copy = JSON.parse(JSON.stringify(first.state))
    layoutGraph([r('B')], first.state)
    expect(first.state).toEqual(copy)
  })

  it('laying out in two pages equals laying out at once', () => {
    // Commits made oldest first with parents among recent ones, then listed newest first: a valid topological order.
    let seed = 7
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    const made: R[] = []
    for (let i = 0; i < 40; i++) {
      const parents: string[] = []
      if (i > 0) parents.push(`c${i - 1 - rand(Math.min(i, 4))}`)
      if (i > 3 && rand(4) === 0) {
        const p = `c${i - 1 - rand(Math.min(i, 6))}`
        if (!parents.includes(p)) parents.push(p)
      }
      made.push(r(`c${i}`, ...parents))
    }
    const all = made.reverse()
    const whole = layoutGraph(all)
    const p1 = layoutGraph(all.slice(0, 17))
    const p2 = layoutGraph(all.slice(17), p1.state)
    expect([...p1.rows, ...p2.rows]).toEqual(whole.rows)
    expect(p2.state).toEqual(whole.state)
  })
})
