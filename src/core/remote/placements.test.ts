import { describe, expect, it } from 'vitest'
import { BUNDLE_MAX, isPlacementKey, PIECE_BYTES, placementOrderOf } from './placements'

const order = {
  projectId: 'prj_1',
  base: 'b'.repeat(40),
  title: 'Fix the parser',
  spec: 'Make it read tabs.',
  accountIds: ['acc_1'],
  bundle: { sha256: 'c'.repeat(64), pieces: 2 }
}

describe('a placement’s key', () => {
  it('names a folder, so it is exactly what this side makes and nothing else', () => {
    expect(isPlacementKey(`plc_${'0a'.repeat(16)}`)).toBe(true)
    for (const v of ['', 'plc_', `plc_${'0A'.repeat(16)}`, `plc_${'0a'.repeat(16)}/..`, `../plc_${'0a'.repeat(16)}`, `plc_${'0a'.repeat(17)}`, null, 3]) expect(isPlacementKey(v)).toBe(false)
  })
})

describe('a work order that arrived', () => {
  it('is read with only the fields an order has', () => {
    expect(placementOrderOf({ ...order, extra: 1 })).toEqual(order)
    const all = { ...order, checkIds: ['seed:npm:test'], review: true, convergence: { maxFixAttempts: 2, blockingSeverity: 'medium' }, bundle: null }
    expect(placementOrderOf(all)).toEqual(all)
    expect(placementOrderOf({ ...order, checkIds: [], convergence: {} })).toEqual({ ...order, convergence: {} })
  })

  it('is no order when a field is not what it must be', () => {
    const wrong: Record<string, unknown>[] = [
      { projectId: '' }, { base: 'main' }, { base: 'B'.repeat(40) }, { title: ' ' }, { spec: '' }, { accountIds: [] }, { accountIds: ['a', 'a'] }, { accountIds: [''] }, { accountIds: 'a' },
      { checkIds: [1] }, { review: 'yes' }, { convergence: { maxFixAttempts: 0 } }, { convergence: { blockingSeverity: 'low' } }, { convergence: { other: 1 } }, { bundle: undefined },
      { bundle: { sha256: 'x', pieces: 1 } }, { bundle: { sha256: 'c'.repeat(64), pieces: 0 } }, { bundle: { sha256: 'c'.repeat(64), pieces: Math.ceil(BUNDLE_MAX / PIECE_BYTES) + 1 } }
    ]
    for (const over of wrong) expect(placementOrderOf({ ...order, ...over }), JSON.stringify(over)).toBeNull()
    expect(placementOrderOf(null)).toBeNull()
    expect(placementOrderOf([])).toBeNull()
  })
})
