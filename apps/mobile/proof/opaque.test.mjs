import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { opaque } from './opaque.mjs'

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data])
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
  size.writeUInt32BE(data.length)
  sum.writeUInt32BE(crc32(body))
  return Buffer.concat([size, body, sum])
}
const png = ({ width, height, colour, rows, more = [] }) => {
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width)
  head.writeUInt32BE(height, 4)
  head.set([8, colour], 8)
  const data = deflateSync(Buffer.from(rows.flat()))
  // As a phone writes it: in more pieces than one
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), ...more, chunk('IDAT', data.subarray(0, 5)), chunk('IDAT', data.subarray(5)), chunk('IEND', Buffer.alloc(0))])
}
const chunksOf = (file) => {
  const all = []
  for (let at = 8; at < file.length; ) {
    const size = file.readUInt32BE(at)
    const body = file.subarray(at + 4, at + 8 + size)
    expect(file.readUInt32BE(at + 8 + size)).toBe(crc32(body))
    all.push({ type: body.toString('latin1', 0, 4), data: body.subarray(4) })
    at += 12 + size
  }
  return all
}

it('has the colours of every way a row is written, and nothing that can be seen through', () => {
  // Five rows of two dots, one of each filter: none, left, up, their mean, Paeth
  const rows = [
    [0, 10, 20, 30, 255, 40, 50, 60, 255],
    [1, 10, 20, 30, 255, 30, 30, 30, 0],
    [2, 0, 0, 0, 0, 1, 1, 1, 0],
    [3, 5, 10, 15, 128, 16, 11, 6, 0],
    [4, 0, 0, 0, 0, 250, 0, 6, 0]
  ]
  const gave = chunksOf(opaque(png({ width: 2, height: 5, colour: 6, rows, more: [chunk('sRGB', Buffer.from([0]))] })))
  expect(gave.map((c) => c.type)).toEqual(['IHDR', 'sRGB', 'IDAT', 'IEND'])
  expect([...gave[0].data]).toEqual([0, 0, 0, 2, 0, 0, 0, 5, 8, 2, 0, 0, 0])
  const [r1, r2, r3, r4] = [
    [10, 20, 30, 40, 50, 60],
    [10, 20, 30, 40, 50, 60],
    [10, 20, 30, 41, 51, 61],
    [10, 20, 30, 41, 46, 51]
  ]
  expect([...inflateSync(gave[2].data)]).toEqual([r1, r2, r3, r4, [10, 20, 30, 35, 46, 57]].flatMap((r) => [0, ...r]))
})
it('leaves one that has no such thing as it is', () => {
  const file = png({ width: 1, height: 1, colour: 2, rows: [[0, 1, 2, 3]] })
  expect(opaque(file)).toBe(file)
})
