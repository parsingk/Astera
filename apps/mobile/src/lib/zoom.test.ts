import { describe, expect, it } from 'vitest'
import { fit, moved, pinched, tapped, WHOLE } from './zoom'

const frame = { width: 400, height: 600 }
/** 400 wide and 225 high in it. */
const image = { width: 1280, height: 720 }

describe('an image under two fingers', () => {
  it('is fitted into its frame', () => {
    expect(fit(image, frame)).toEqual({ width: 400, height: 225 })
    expect(fit({ width: 100, height: 400 }, frame)).toEqual({ width: 150, height: 600 })
  })
  it('grows around the place between the fingers, which stays under them', () => {
    const v = pinched(WHOLE, { scale: 2, from: { x: 100, y: 0 }, to: { x: 100, y: 0 } }, image, frame)
    expect(v).toEqual({ scale: 2, x: -100, y: 0 })
  })
  it('is not smaller than whole, nor larger than its own dots by far', () => {
    expect(pinched(WHOLE, { scale: 0.2, from: { x: 0, y: 0 }, to: { x: 0, y: 0 } }, image, frame)).toEqual(WHOLE)
    expect(pinched(WHOLE, { scale: 99, from: { x: 0, y: 0 }, to: { x: 0, y: 0 } }, image, frame).scale).toBeCloseTo(6.4)
    expect(pinched(WHOLE, { scale: 99, from: { x: 0, y: 0 }, to: { x: 0, y: 0 } }, { width: 20, height: 20 }, frame).scale).toBe(4)
  })
  it('is moved no further than its edges, and not at all where it is whole', () => {
    expect(moved(WHOLE, 50, 50, image, frame)).toEqual(WHOLE)
    const large = { scale: 3, x: 0, y: 0 }
    expect(moved(large, 50, 10, image, frame)).toEqual({ scale: 3, x: 50, y: 10 })
    // 1200 wide in 400, and 675 high in 600
    expect(moved(large, 9999, -9999, image, frame)).toEqual({ scale: 3, x: 400, y: -37.5 })
  })
  it('grows where it is tapped twice, and is whole after that', () => {
    const v = tapped(WHOLE, { x: -80, y: 20 }, image, frame)
    expect(v).toEqual({ scale: 2.5, x: 120, y: 0 })
    expect(tapped(v, { x: 0, y: 0 }, image, frame)).toEqual(WHOLE)
  })
})
