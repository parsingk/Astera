// The log an external agent's attempt leaves is read for `tasks-output` with the same window a terminal's tail has: its last
// 64 KB (universal agents Task 21c). A log can be as long as the turn was, and the answer never needs more than the tail.
import { open } from 'node:fs/promises'

export const EXTERNAL_LOG_TAIL_BYTES = 64 * 1024

/** The last EXTERNAL_LOG_TAIL_BYTES of the file, as text, beginning at a whole line when the file was cut (a cut can land
 *  inside a line or a character). Null when there is no such file; any other failure throws, as readFile's did. */
export async function readExternalLogTail(file: string): Promise<string | null> {
  let handle
  try {
    handle = await open(file, 'r')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
  try {
    const { size } = await handle.stat()
    const length = Math.min(size, EXTERNAL_LOG_TAIL_BYTES)
    const buf = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buf, 0, length, size - length)
    const bytes = buf.subarray(0, bytesRead)
    if (size <= EXTERNAL_LOG_TAIL_BYTES) return bytes.toString('utf8')
    // Past the cut: start after the first line break, which also drops any half character before it
    const nl = bytes.indexOf(0x0a)
    return nl === -1 ? bytes.toString('utf8') : bytes.subarray(nl + 1).toString('utf8')
  } finally {
    await handle.close()
  }
}
