// A Git panel write whose call main refused before git ran (git panel design §7): a repository on a share that has gone
// to sleep, or a request main's checks turned down. Its words are main's English, so the reply carries none of them:
// the panel's own message says what happened.
import type { GitWriteReply } from '../../../core/git/panelTypes'

export function thrownWrite(e: unknown): Extract<GitWriteReply, { ok: false }> {
  const said = e instanceof Error ? e.message : String(e)
  return { ok: false, reason: /repository cannot be reached/.test(said) ? 'unreachable' : 'failed', output: '' }
}
