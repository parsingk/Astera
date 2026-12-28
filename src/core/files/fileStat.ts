// The bounded read text search and the remote file commands use: stat a path without following a link, then read at
// most so many bytes of the file that stat saw (moved here from main/textSearch.ts so the Host can use it).
import { promises as fs } from 'node:fs'

/** What a search needs to know of a path before reading it. `id` names the file itself (device and file number), so the
 *  reader can tell that the file it opened is the one looked at. */
export interface FileStat {
  isFile: boolean
  size: number
  id: string
}

/** The path itself, never what a link points at: a link is not a regular file and is not read. */
export async function statFile(abs: string): Promise<FileStat> {
  const s = await fs.lstat(abs, { bigint: true })
  return { isFile: s.isFile(), size: Number(s.size), id: `${s.dev}:${s.ino}` }
}

/** At most `max` bytes from the start of the file at `abs`, or null when the file opened there is not the regular file
 *  `id` names: it was swapped (for a link to somewhere outside the project, say) after it was looked at. */
export async function readBounded(abs: string, max: number, id: string): Promise<Buffer | null> {
  const fh = await fs.open(abs, 'r')
  try {
    const s = await fh.stat({ bigint: true })
    if (!s.isFile() || `${s.dev}:${s.ino}` !== id) return null
    const buf = Buffer.alloc(max)
    let got = 0
    while (got < max) {
      const { bytesRead } = await fh.read(buf, got, max - got, got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    return buf.subarray(0, got)
  } finally {
    await fh.close()
  }
}
