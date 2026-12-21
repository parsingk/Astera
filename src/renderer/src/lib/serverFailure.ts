/** How a server failure reads to the person (remote workspace polish design, M9 and M6): a link out of the project and
 *  an answer this app could not read in our words; any other as the Host said it. */
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { ServerFailure } from './serverSource'

type T = (key: MessageKey, params?: MessageParams) => string

export function describeServerFailure(f: ServerFailure, t: T): string {
  if (f.code === 'OUTSIDE_ROOT') return t('workspace.server.outsideLink')
  if (f.code === 'BAD_ANSWER') return t('workspace.server.badAnswer')
  return f.message || f.code
}
