// Reading a file in pieces (server file operations design, `files-chunk`): what a download asks for, one piece at a time,
// so neither side ever holds more than CHUNK_MAX_BYTES of it. Node only, so the Host can run it.
//
// Each answer names the file's identity (device and file number) and its size now. A download sends back what its first
// piece said (`since`): another file under the name (a rename over it) or a smaller one (a log rotated by truncation)
// stops it; a larger one is read on, the download keeping to the size it started with. Neither says whether the file was
// written again in place (`ffmpeg -y`): for that each answer has the modification time, and `changing` when it moved while
// the piece was read, and `bytes: false` asks for a piece's hash without its bytes (remote verification design F1).
import { createHash } from 'node:crypto'
import { answering, openChecked, readablePath, refuse, shown, type Refused } from './remoteFiles'

export const CHUNK_MAX_BYTES = 4 * 1024 * 1024

/** `mtimeMs` is the file's modification time (remote render and outputs design §7.5): the media viewer's look at a remote
 *  file is a zero-length piece, and it tells a file written again by the time as the local stat does. A Host older than
 *  this field answers none. */
export type ChunkAnswer = { identity: string; size: number; mtimeMs: number; changing?: true; offset: number; base64: string; sha256: string }

const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0

async function readChunkOnDisk(
  root: string,
  rel: string,
  a: { offset: number; length: number; since?: { identity: string; size: number }; bytes?: boolean },
  o: { credentials: boolean; beforeReadForTest?: () => Promise<void> }
): Promise<ChunkAnswer | Refused> {
  const badRange = refuse(400, 'BAD_RANGE', `a piece is a whole offset within the file and a length of at most ${CHUNK_MAX_BYTES} bytes`)
  if (!whole(a.offset) || !whole(a.length) || a.length > CHUNK_MAX_BYTES) return badRange
  const real = await readablePath(root, rel, o)
  if (typeof real !== 'string') return real
  const opened = await openChecked(real)
  if (!opened) return refuse(400, 'NOT_A_FILE', `${shown(rel)} is not a file`)
  try {
    const st = await opened.handle.stat({ bigint: true })
    const identity = `${st.dev}:${st.ino}`
    const size = Number(st.size)
    if (a.since) {
      if (a.since.identity !== identity) return refuse(409, 'FILE_REPLACED', `${shown(rel)} is another file now: download it again`)
      if (size < a.since.size) return refuse(409, 'FILE_SHRANK', `${shown(rel)} became smaller: download it again`)
    }
    if (a.offset > size) return badRange
    await o.beforeReadForTest?.()
    const buf = Buffer.alloc(Math.min(a.length, size - a.offset))
    let got = 0
    while (got < buf.length) {
      const { bytesRead } = await opened.handle.read(buf, got, buf.length - got, a.offset + got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    const piece = buf.subarray(0, got)
    const after = await opened.handle.stat({ bigint: true })
    return {
      identity,
      size,
      mtimeMs: Number(st.mtimeMs),
      ...(after.mtimeNs !== st.mtimeNs || after.size !== st.size ? { changing: true as const } : {}),
      offset: a.offset,
      base64: a.bytes === false ? '' : piece.toString('base64'),
      sha256: createHash('sha256').update(piece).digest('hex')
    }
  } finally {
    await opened.handle.close()
  }
}

export const readChunk: typeof readChunkOnDisk = (root, rel, a, o) => answering(rel, () => readChunkOnDisk(root, rel, a, o))
