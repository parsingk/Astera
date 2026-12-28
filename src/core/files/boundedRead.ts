// The editor's read, the counterpart of atomicWrite.ts's save. The caller's `assertAllowedPath` is
// lexical: it says the path names a place inside an allowed root, not that what the path reaches is
// there. A repository can ship `notes.txt -> ~/.ssh/id_ed25519`, or a directory link `cfg -> ~/.ssh`,
// and the old read followed either and showed the key in the editor (R0 audit 2026-12-20). So the
// path is resolved for real and compared, realpath against realpath, with the root it matched, as
// files.readDataUrl does for images: on macOS the root itself commonly sits under /var or /tmp, which
// are links, and comparing a resolved file against a lexical root would refuse every plain file there.
//
// The read is one bounded read of the file that was checked: what is opened must be the regular file
// the stat saw (same device and file number), so a swap between the check and the open is refused
// rather than read, and something that is not a regular file is never opened at all (opening a FIFO
// waits for a writer; a device has no end).
import { promises as fs } from 'node:fs'
import { isPathWithin } from './tree'

/** The error message when the file's real path is not inside the root's real path. */
export const READ_OUTSIDE_ROOT = 'READ_OUTSIDE_ROOT'
/** The error message when the path does not reach a regular file. */
export const READ_NOT_A_FILE = 'READ_NOT_A_FILE'

export async function readWithinRoot(
  root: string,
  filePath: string,
  max: number
): Promise<{ content: string; truncated: boolean; binary: boolean }> {
  const [real, realRoot] = await Promise.all([fs.realpath(filePath), fs.realpath(root)])
  if (!isPathWithin(realRoot, real)) throw new Error(`${READ_OUTSIDE_ROOT}: ${filePath}`)
  const seen = await fs.stat(real, { bigint: true })
  if (!seen.isFile()) throw new Error(`${READ_NOT_A_FILE}: ${filePath}`)
  const handle = await fs.open(real, 'r')
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || opened.dev !== seen.dev || opened.ino !== seen.ino) throw new Error(`${READ_NOT_A_FILE}: ${filePath}`)
    // One byte past the limit tells a file of exactly `max` bytes from a longer one without trusting
    // the stat's size, which can change between the stat and the read
    const alloc = Buffer.alloc(max + 1)
    let got = 0
    while (got < alloc.length) {
      const { bytesRead } = await handle.read(alloc, got, alloc.length - got, got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    const truncated = got > max
    const buf = alloc.subarray(0, Math.min(got, max))
    const binary = buf.includes(0)
    return { content: binary ? '' : buf.toString('utf8'), truncated, binary }
  } finally {
    await handle.close()
  }
}
