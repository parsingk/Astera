// The Git panel's reset (git panel design §9): the current branch's tip moved to a commit, soft, mixed or hard, mixed
// picked as git's own default. The agent sessions in the folder are named under the choices. A hard reset asks again in
// GitPanel, naming the files and commits it throws away.
import { useRef, useState } from 'react'
import type { GitResetMode } from '../../../../core/git/panelTypes'
import { backdropProps } from '../../lib/backdrop'
import { useDialogFocus } from '../../lib/dialogFocus'
import { useI18n } from '../../i18n/I18nProvider'

const MODES: readonly GitResetMode[] = ['soft', 'mixed', 'hard']

export function GitResetDialog({
  target,
  commit,
  agentLines,
  onSubmit,
  onCancel
}: {
  /** The branch moved, or HEAD when detached. */
  target: string
  commit: { hash: string; subject: string }
  /** One line per agent session in the folder, when there is any. */
  agentLines?: string
  onSubmit(mode: GitResetMode): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [mode, setMode] = useState<GitResetMode>('mixed')
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('input[type="radio"]:checked'), onClose: onCancel })

  return (
    <div className="modal-backdrop" {...backdropProps(onCancel)}>
      <div ref={box} className="modal git-reset-dialog" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t('git.reset.title')}</h2>
        <p className="confirm-text confirm-body">{t('git.reset.body', { target, commit: `${commit.hash.slice(0, 8)} ${commit.subject}` })}</p>
        <div className="git-reset-modes">
          {MODES.map((m) => (
            <label key={m} className="check-small">
              <input type="radio" name="git-reset-mode" checked={mode === m} onChange={() => setMode(m)} />
              {t(`git.reset.${m}`)}
            </label>
          ))}
        </div>
        {agentLines !== undefined && agentLines !== '' && (
          <div className="git-dialog-agents git-reset-agents">
            {agentLines.split('\n').map((line) => (
              <span key={line} className="modal-hint">
                {line}
              </span>
            ))}
          </div>
        )}
        <div className="row right">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button className={mode === 'hard' ? 'danger' : 'primary'} onClick={() => onSubmit(mode)}>
            {t('git.confirm.reset')}
          </button>
        </div>
      </div>
    </div>
  )
}
