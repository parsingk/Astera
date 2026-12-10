// A merge, rebase, cherry-pick or revert stopped part way (git panel design §9): a bar under the toolbar names it, says
// how many files are still conflicted, and offers 계속 (off while one is), 건너뛰기 (not for a merge) and 중단. During a
// rebase it also says which side is the person's, as git's ours and theirs are swapped there. A cherry-pick or revert
// left with nothing to commit says so, with 계속 off: git cannot continue it, only skip or abort.
import type { GitOperation } from '../../../../core/git/panelTypes'
import type { MessageKey } from '../../../../core/i18n'
import { useI18n } from '../../i18n/I18nProvider'

const LABEL: Record<GitOperation['kind'], MessageKey> = { merge: 'git.op.merge', rebase: 'git.op.rebase', cherryPick: 'git.op.cherryPick', revert: 'git.op.revert' }

export function GitOperationBar({
  operation,
  conflicts,
  writing,
  onContinue,
  onAbort,
  onSkip
}: {
  operation: GitOperation
  /** Files still conflicted. */
  conflicts: number
  /** A write runs: every button is off. */
  writing: boolean
  onContinue(): void
  onAbort(): void
  onSkip(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const op = operation
  const name =
    op.kind !== 'rebase' || op.step === null || op.total === null
      ? t(LABEL[op.kind])
      : op.branch !== null
        ? t('git.op.rebaseStep', { branch: op.branch, step: op.step, total: op.total })
        : t('git.op.rebaseStepDetached', { step: op.step, total: op.total })
  const empty = (op.kind === 'cherryPick' || op.kind === 'revert') && op.empty
  return (
    <div className="git-op-bar">
      <div className="git-op-row">
        <span className="git-op-name">{name}</span>
        <span className="git-op-count">{conflicts > 0 ? t('git.op.conflicts', { count: conflicts }) : empty ? t('git.op.empty') : t('git.op.noConflicts')}</span>
        <span className="git-spacer" />
        <button type="button" className="primary" disabled={writing || conflicts > 0 || empty} onClick={onContinue}>
          {t('git.op.continue')}
        </button>
        {op.kind !== 'merge' && (
          <button type="button" disabled={writing} onClick={onSkip}>
            {t('git.op.skip')}
          </button>
        )}
        <button type="button" className="danger" disabled={writing} onClick={onAbort}>
          {t('git.op.abort')}
        </button>
      </div>
      {op.kind === 'rebase' && <div className="git-op-sides">{t('git.op.rebaseSides')}</div>}
    </div>
  )
}
