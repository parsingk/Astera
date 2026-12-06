// What an agent's read masks (plugin agent tools design §6): the columns the panel's Save for agent masks, by the same
// rule, named in the answer.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { MASK, MASKED, maskRows } = await import('../lib/agentMask.mjs')

describe('masking an agent read', () => {
  it('masks the columns Save for agent masks, and names them', () => {
    const r = maskRows(['id', 'email', 'password_hash', 'name', 'api_key'], [
      [1, 'a@b.c', 'x', 'Ann', null],
      [2, null, 'y', 'Bo', 'k']
    ])
    expect(r.masked).toEqual(['email', 'password_hash', 'api_key'])
    expect(r.rows).toEqual([
      [1, MASK, MASK, 'Ann', null],
      [2, null, MASK, 'Bo', MASK]
    ])
    expect(maskRows(['id'], [[1]])).toEqual({ rows: [[1]], masked: [] })
  })

  it('holds the same rule as the panel’s Save for agent', () => {
    const ui = loadUi(['lib/context.js'])
    expect(MASKED.source).toBe(ui.context.MASKED.source)
    expect(MASKED.flags).toBe(ui.context.MASKED.flags)
    expect(MASK).toBe(ui.context.MASK)
  })
})
