// A zip of a few text files (remote logs and diagnosis design §5.5), since every Windows opens one by itself. Deflate
// only, names in UTF-8, entries sorted, no folder entries and nothing read from disk: what goes in is what is given.
// Compressed off the calling thread: a Host makes one while its terminals run.
import { promisify } from 'node:util'
import { crc32, deflateRaw } from 'node:zlib'

const deflate = promisify(deflateRaw) as (body: Buffer, o: { level: number }) => Promise<Buffer>

const UTF8 = 0x0800
const DEFLATE = 8
/** A regular file its owner reads and writes, as a Unix tool restores it. */
const MODE = (0o100600 << 16) >>> 0

/** The date and time as DOS wrote them, in this computer's zone. */
const dosTime = (at: Date): { time: number; date: number } => ({
  time: (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1),
  date: (Math.max(0, at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate()
})

export async function zipOf(entries: readonly { name: string; body: Buffer }[], at: Date): Promise<Buffer> {
  const { time, date } = dosTime(at)
  const files: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const e of sorted) {
    const name = Buffer.from(e.name, 'utf8')
    const packed = await deflate(e.body, { level: 9 })
    // What both headers say of the entry, from the version needed to the length of an extra field there is none of
    const facts = Buffer.alloc(26)
    facts.writeUInt16LE(20, 0)
    facts.writeUInt16LE(UTF8, 2)
    facts.writeUInt16LE(DEFLATE, 4)
    facts.writeUInt16LE(time, 6)
    facts.writeUInt16LE(date, 8)
    facts.writeUInt32LE(crc32(e.body), 10)
    facts.writeUInt32LE(packed.length, 14)
    facts.writeUInt32LE(e.body.length, 18)
    facts.writeUInt16LE(name.length, 22)
    files.push(Buffer.from([0x50, 0x4b, 0x03, 0x04]), facts, name, packed)
    const rest = Buffer.alloc(14)
    rest.writeUInt32LE(MODE, 6)
    rest.writeUInt32LE(offset, 10)
    // Made by a Unix, version 2.0, so that the mode counts
    central.push(Buffer.from([0x50, 0x4b, 0x01, 0x02, 20, 3]), facts, rest, name)
    offset += 4 + facts.length + name.length + packed.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(sorted.length, 8)
  end.writeUInt16LE(sorted.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...files, directory, end])
}
