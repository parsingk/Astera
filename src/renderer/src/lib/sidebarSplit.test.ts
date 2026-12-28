import { describe, expect, it } from 'vitest'
import { HISTORY_MIN_PX, TOP_MIN_PX, splitAt, storedSplit } from './sidebarSplit'

describe('storedSplit', () => {
  it('starts the accounts and worktrees at half the sidebar', () => {
    expect(storedSplit(null)).toBe(0.5)
  })
  it('keeps the share a person dragged to', () => {
    expect(storedSplit('0.3')).toBe(0.3)
  })
  it('starts at half again from a value that is no share of the sidebar', () => {
    for (const raw of ['', 'x', '0', '1', '-0.2', '1.4', 'NaN']) expect(storedSplit(raw)).toBe(0.5)
  })
})

describe('splitAt', () => {
  const box = { top: 100, height: 600 }
  it('gives the share above the pointer', () => {
    expect(splitAt(400, box)).toBe(0.5)
  })
  it('leaves history its minimum height however far down the edge is dragged', () => {
    expect(splitAt(5000, box)).toBe((600 - HISTORY_MIN_PX) / 600)
  })
  it('leaves the accounts and worktrees their minimum height however far up the edge is dragged', () => {
    expect(splitAt(0, box)).toBe(TOP_MIN_PX / 600)
  })
  it('starts at half when the sidebar has no height', () => {
    expect(splitAt(300, { top: 0, height: 0 })).toBe(0.5)
  })
})
