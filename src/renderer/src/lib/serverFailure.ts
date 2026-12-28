/** How a server failure reads to the person (remote workspace polish design, M9 and M6): a link out of the project,
 *  an answer this app could not read, one that was lost and a write on a full disk in our words; any other as the Host
 *  said it. */
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { linkFailureOf, linkFailureText } from '../../../core/remote/linkFailures'
import type { ServerFailure } from './serverSource'

type T = (key: MessageKey, params?: MessageParams) => string

/** A write the remote's disk had no room for (remote short resources design §5.6): the remote's own code for it, or an
 *  older remote's general failure whose sentence ends with the system's code for a full disk or a used-up quota. */
export const isDiskFull = (f: { code: string; message: string }): boolean =>
  f.code === 'DISK_FULL' || (f.code === 'FILE_FAILED' && /\((ENOSPC|EDQUOT)\)$/.test(f.message.trimEnd()))

export function describeServerFailure(f: ServerFailure, t: T): string {
  if (isDiskFull(f)) return t('remote.diskFull')
  if (f.code === 'OUTSIDE_ROOT') return t('workspace.server.outsideLink')
  if (f.code === 'BAD_ANSWER') return t('workspace.server.badAnswer')
  // It may have been done: the Git view's words for the same
  if (f.code === 'RUNTIME_OUTCOME_UNKNOWN') return t('serverGit.fail.unknown')
  // What answered there is not it, or does not take this pairing: the sentence Settings › Remote has for it
  const failed = linkFailureOf(f.code, f.reason)
  if (failed !== null) return linkFailureText(failed, t)
  return f.message || f.code
}
