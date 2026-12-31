// A clip of half a megabyte made as large as what a camera or a render leaves (proof and pictures): the pieces its tracks are cut
// into are moved apart, and its index says where each went. No tool is needed for it on the computer that runs this.
interface Box { type: string; at: number; end: number; body: number }

const boxes = (b: Buffer, from: number, to: number): Box[] => {
  const all: Box[] = []
  for (let at = from; at < to; at = all.at(-1)!.end) all.push({ type: b.toString('latin1', at + 4, at + 8), at, end: at + b.readUInt32BE(at), body: at + 8 })
  return all
}
const INTO = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl'])
/** Where the places of the pieces are written, one table for each track. */
const tables = (b: Buffer, from: number, to: number): Box[] =>
  boxes(b, from, to).flatMap((x) => (x.type === 'stco' ? [x] : INTO.has(x.type) ? tables(b, x.body, x.end) : []))

/** `last`: its index is at its end, as most programs write it. */
export function spread(clip: Buffer, size: number, last = false): Buffer {
  const top = boxes(clip, 0, clip.length)
  const of = (type: string): Box => top.find((x) => x.type === type)!
  const [ftyp, mdat] = [clip.subarray(of('ftyp').at, of('ftyp').end), of('mdat')]
  const moov = Buffer.from(clip.subarray(of('moov').at, of('moov').end))
  const places = tables(moov, 0, moov.length).flatMap((t) => Array.from({ length: moov.readUInt32BE(t.body + 4) }, (_, i) => t.body + 8 + i * 4))
  places.sort((a, b) => moov.readUInt32BE(a) - moov.readUInt32BE(b))
  const out = Buffer.alloc(size)
  const begin = ftyp.length + (last ? 0 : moov.length)
  const apart = Math.floor((size - ftyp.length - moov.length - (mdat.end - mdat.at)) / places.length)
  let to = begin + 8
  const from = places.map((p) => moov.readUInt32BE(p))
  places.forEach((p, i) => {
    moov.writeUInt32BE(to, p)
    to += clip.copy(out, to, from[i], from[i + 1] ?? mdat.end) + apart
  })
  const end = size - (last ? moov.length : 0)
  ftyp.copy(out, 0)
  out.writeUInt32BE(end - begin, begin)
  out.write('mdat', begin + 4, 'latin1')
  moov.copy(out, last ? end : ftyp.length)
  return out
}
