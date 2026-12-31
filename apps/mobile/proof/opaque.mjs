// The stores take no picture that could be seen through, and a phone writes its own with an alpha, all of it full.
import { crc32, deflateSync, inflateSync } from 'node:zlib'

/** How many bytes a dot has, and the number a PNG has for the kind. */
const [RGB, RGBA] = [3, 4]
const [KIND_RGB, KIND_RGBA] = [2, 6]

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data])
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
  size.writeUInt32BE(data.length)
  sum.writeUInt32BE(crc32(body))
  return Buffer.concat([size, body, sum])
}
const paeth = (left, up, corner) => {
  const [l, u, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)]
  return l <= u && l <= c ? left : u <= c ? up : corner
}

/** The PNG without its alpha. One that has none is given back. */
export function opaque(png) {
  const chunks = []
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) chunks.push({ type: png.toString('latin1', at + 4, at + 8), data: png.subarray(at + 8, at + 8 + png.readUInt32BE(at)) })
  const head = Buffer.from(chunks[0].data)
  const [width, height, depth, colour, laced] = [head.readUInt32BE(0), head.readUInt32BE(4), head[8], head[9], head[12]]
  if (colour !== KIND_RGBA) return png
  if (depth !== 8 || laced !== 0) throw new Error(`a PNG of ${depth} bits${laced ? ', interlaced' : ''} is not one a phone writes`)
  const from = inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)))
  const wide = width * RGBA
  const to = Buffer.alloc(height * (1 + width * RGB))
  let above = Buffer.alloc(wide)
  for (let y = 0; y < height; y++) {
    const filter = from[y * (wide + 1)]
    const row = from.subarray(y * (wide + 1) + 1, (y + 1) * (wide + 1))
    for (let i = 0; i < wide; i++) {
      const [left, up, corner] = [i < RGBA ? 0 : row[i - RGBA], above[i], i < RGBA ? 0 : above[i - RGBA]]
      row[i] += filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, corner)
    }
    for (let x = 0; x < width; x++) row.copy(to, y * (1 + width * RGB) + 1 + x * RGB, x * RGBA, x * RGBA + RGB)
    above = row
  }
  head[9] = KIND_RGB
  const first = chunks.findIndex((c) => c.type === 'IDAT')
  const kept = chunks.flatMap((c, i) => (c.type === 'IHDR' ? [chunk('IHDR', head)] : i === first ? [chunk('IDAT', deflateSync(to, { level: 9 }))] : c.type === 'IDAT' ? [] : [chunk(c.type, c.data)]))
  return Buffer.concat([png.subarray(0, 8), ...kept])
}
