// A Git panel write git refused (git panel design §7): why, in words, then git's own output. A lock (someone else's git
// running), a repository that cannot be reached and a refusal can be tried again; a missing name and email shows how to set them in a terminal. The panel
// never deletes index.lock.
import type { GitWriteReply } from '../../../../core/git/panelTypes'
import type { MessageKey } from '../../../../core/i18n'
import { useI18n } from '../../i18n/I18nProvider'

type Failed = Extract<GitWriteReply, { ok: false }>

const REASON: Record<Failed['reason'], MessageKey> = {
  locked: 'git.write.locked',
  identity: 'git.write.identity',
  failed: 'git.write.failed',
  split: 'git.write.split',
  unreachable: 'git.write.unreachable',
  rejected: 'git.write.rejected',
  exists: 'git.write.exists',
  cancelled: 'git.write.cancelled',
  conflicts: 'git.write.conflicts',
  moved: 'git.write.moved',
  markers: 'git.write.markers',
  edited: 'git.write.edited',
  empty: 'git.write.empty',
  nothing: 'git.write.nothing',
  stashConflicts: 'git.write.stashConflicts',
  stashKept: 'git.write.stashKept',
  dirty: 'git.write.dirty',
  stale: 'git.lines.stale'
}

/** onStashSwitch: a checkout git refused while there were changes; offered for a refusal (failed) only. */
export function GitWriteError({
  reply,
  onRetry,
  onStashSwitch,
  onDismiss
}: {
  reply: Failed
  onRetry?: () => void
  onStashSwitch?: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const retry = onRetry !== undefined && (reply.reason === 'locked' || reply.reason === 'unreachable' || reply.reason === 'failed')
  return (
    <div className="git-write-error" role="alert">
      <p className="git-write-error-text">{t(REASON[reply.reason])}</p>
      {reply.reason === 'identity' && (
        <pre className="git-write-error-out">
          {`git config --global user.name "${t('git.write.identityName')}"\ngit config --global user.email "${t('git.write.identityEmail')}"`}
        </pre>
      )}
      {reply.output !== '' && <pre className="git-write-error-out">{reply.output}</pre>}
      <div className="git-write-error-actions">
        {retry && (
          <button type="button" onClick={onRetry}>
            {t('git.write.retry')}
          </button>
        )}
        {onStashSwitch !== undefined && reply.reason === 'failed' && (
          <button type="button" className="primary" onClick={onStashSwitch}>
            {t('git.stash.switch')}
          </button>
        )}
        <button type="button" onClick={onDismiss}>
          {t('git.write.dismiss')}
        </button>
      </div>
    </div>
  )
}
