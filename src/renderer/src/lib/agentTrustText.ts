// The confirm a person gives before a registered agent's program may run (custom agents design 4.3): what it covers, the
// command line and the variables (canonicalOf in core/agents/trustView.ts), as the confirm shows it. Apart from any screen,
// so Settings › 검토자 and the agents screen to come ask the same way.
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'
import type { ConfirmRequest } from './confirm'
import { lineOfReviewer } from './reviewerSettingsView'

type Translate = (key: MessageKey, params?: MessageParams) => string

/** The confirm of `r` for confirmModal (ruling R10): the body is the name, `실행: <command line>`, `터미널 프로그램: <path>` for
 *  a DeepSeek account's dsh-tui (another program, confirmed with it), and `환경 변수: ...` when it has variables (a plain one
 *  as NAME=value, a secret by its name only); the warning is read last; Cancel holds the focus, so Enter never allows a
 *  program to run. */
export function trustPromptOf(r: ExternalReviewer, t: Translate): ConfirmRequest {
  const env = (r.env ?? []).map((v) => (v.secret ? t('agents.trust.secret', { name: v.name }) : `${v.name}=${v.value}`))
  return {
    title: t('agents.trust.title'),
    body: [
      r.name,
      t('agents.trust.run', { line: lineOfReviewer(r) }),
      ...(r.terminal !== undefined ? [t('agents.trust.terminal', { path: r.terminal })] : []),
      ...(env.length > 0 ? [t('agents.trust.env', { list: env.join(', ') })] : [])
    ].join('\n'),
    footer: t('agents.trust.warning'),
    confirmLabel: t('agents.trust.allow'),
    cancelFocus: true
  }
}
