import { describe, expect, it } from 'vitest'
import { CHUNK_SIZE, chunksOf } from '../../../src/core/remote/chunks'
import { createJoiner } from './bytes'

const b64 = (bytes: number[]): string => Buffer.from(bytes).toString('base64')

describe('a large answer in pieces', () => {
  it('is what the computer cut, whatever letters the cuts go through', () => {
    // 3 and 4 bytes a letter, moved so that the first cut falls inside one
    const text = JSON.stringify({ t: 'result', body: `xx${'가나다😀é'.repeat(80_000)}` })
    const pieces = chunksOf('h1', text)
    expect(pieces.length).toBeGreaterThan(2)
    expect(Buffer.from(text).subarray(CHUNK_SIZE)[0] & 0xc0).toBe(0x80)
    const join = createJoiner()
    const got = pieces.map((p) => join.add(p))
    expect(got.slice(0, -1).every((g) => g === null)).toBe(true)
    expect(got.at(-1)).toBe(text)
  })

  it('come of two answers in turns', () => {
    const join = createJoiner()
    expect(join.add({ ref: 'a', i: 0, n: 2, data: b64([0x61]) })).toBeNull()
    expect(join.add({ ref: 'b', i: 0, n: 2, data: b64([0x62]) })).toBeNull()
    expect(join.add({ ref: 'a', i: 1, n: 2, data: b64([0x61]) })).toBe('aa')
    expect(join.add({ ref: 'b', i: 1, n: 2, data: b64([0x62]) })).toBe('bb')
  })

  it('that do not fit are an error, and what was held of them goes', () => {
    const join = createJoiner(4)
    const error = { error: expect.any(String) }
    expect(join.add({ ref: 'a', i: 1, n: 2, data: '' })).toEqual(error)
    join.add({ ref: 'a', i: 0, n: 3, data: b64([1]) })
    expect(join.add({ ref: 'a', i: 2, n: 3, data: b64([1]) })).toEqual(error)
    expect(join.add({ ref: 'a', i: 1, n: 3, data: b64([1]) })).toEqual(error)
    join.add({ ref: 'c', i: 0, n: 2, data: b64([1]) })
    expect(join.add({ ref: 'c', i: 1, n: 3, data: b64([1]) })).toEqual(error)
    expect(join.add({ ref: 'd', i: 0, n: 1, data: b64([1, 2, 3, 4, 5]) })).toEqual(error)
    expect(join.add({ ref: 'e', i: 0, n: 0, data: '' })).toEqual(error)
    expect(join.add({ ref: 'f', i: 0, n: 1, data: '*' })).toEqual(error)
    expect(join.add({ ref: 'g', i: 0, n: 1, data: b64([0x61]) })).toBe('a')
  })

  it('that stopped coming are forgotten once 16 newer ones came', () => {
    const join = createJoiner()
    for (let k = 0; k <= 16; k++) join.add({ ref: `r${k}`, i: 0, n: 2, data: b64([0x61]) })
    expect(join.add({ ref: 'r0', i: 1, n: 2, data: b64([0x61]) })).toEqual({ error: expect.any(String) })
    expect(join.add({ ref: 'r16', i: 1, n: 2, data: b64([0x61]) })).toBe('aa')
  })

  it('is put together by the platform where it can, once every piece is there and fits', async () => {
    const asked: Array<readonly string[]> = []
    const join = createJoiner(4, async (parts) => {
      asked.push(parts)
      if (parts.includes('*')) throw new Error('no base64')
      return Buffer.concat(parts.map((p) => Buffer.from(p, 'base64'))).toString()
    })
    const error = { error: expect.any(String) }
    // A letter cut between two
    const [one, two] = [b64([0xea, 0xb0]), b64([0x80, 0x61])]
    expect(join.add({ ref: 'a', i: 0, n: 2, data: one })).toBeNull()
    expect(await join.add({ ref: 'a', i: 1, n: 2, data: two })).toBe('가a')
    expect(await join.add({ ref: 'b', i: 0, n: 1, data: '*' })).toEqual(error)
    expect(asked).toEqual([[one, two], ['*']])
    expect(join.add({ ref: 'c', i: 1, n: 2, data: one })).toEqual(error)
    expect(join.add({ ref: 'd', i: 0, n: 1, data: b64([1, 2, 3, 4, 5]) })).toEqual(error)
    expect(asked).toHaveLength(2)
  })

  it('that are no UTF-8 have a mark where the letter was, and end', () => {
    const join = createJoiner()
    expect(join.add({ ref: 'a', i: 0, n: 1, data: b64([0x61, 0xff, 0x62, 0xe3, 0x80]) })).toBe('a�b�')
    expect(join.add({ ref: 'b', i: 0, n: 1, data: '' })).toBe('')
  })
})
