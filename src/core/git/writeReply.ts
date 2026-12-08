// What a refused Git panel write tells the person (design §7 Commit and Locks). Node-free.
import type { GitWriteReply } from './panelTypes'

const LOCKED = /index\.lock'?:? File exists|Another git process seems to be running/i
const IDENTITY = /Please tell me who you are|Author identity unknown|Committer identity unknown|empty ident name|unable to auto-detect email address/i
/** Enough of a hook's or git's output to read; the panel shows it in a box. */
const OUTPUT_MAX = 16 * 1024

/** A failed write's reply: locked when another git holds index.lock, identity when git does not know who commits, else
 *  failed. `output` is git's stderr then stdout. */
export function writeFailure(r: { stdout: string; stderr: string }): GitWriteReply {
  const output = [r.stderr.trim(), r.stdout.trim()].filter((s) => s !== '').join('\n').slice(0, OUTPUT_MAX)
  const reason = LOCKED.test(output) ? 'locked' : IDENTITY.test(output) ? 'identity' : 'failed'
  return { ok: false, reason, output }
}
