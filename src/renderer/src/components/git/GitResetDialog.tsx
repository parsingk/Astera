// The Git panel's reset (git panel design §9): the current branch's tip moved to a commit, soft, mixed or hard, mixed
// picked as git's own default. The agent sessions in the folder are named under the choices. A hard reset asks again in
// GitPanel (hardResetQuestion), naming the files and commits it throws away.
import { useRef, useState } from 'react'
import type { GitResetLoss, GitResetMode, GitStatusSummary } from '../../../../core/git/panelTypes'
import type { MessageKey, MessageParams } from '../../../../core/i18n'
import { backdropProps } from '../../lib/backdrop'
import { useDialogFocus } from '../../lib/dialogFocus'
import { useI18n } from '../../i18n/I18nProvider'
import { moreFiles } from './fileRow'

const MODES: readonly GitResetMode[] = ['soft', 'mixed', 'hard']

/** The second question before a hard reset, from what it loses: the uncommitted changes of tracked files, the untracked
 *  files the target commit holds (written over), and the commits leaving the branch. null when it loses none of them.
 *  A status list cut short counts as changed files, as the files left out may be tracked. */
export function hardResetQuestion(
  status: GitStatusSummary | null,
  loss: GitResetLoss | null,
  target: string,
  t: (key: MessageKey, params?: MessageParams) => string
): { title: string; body: string; code?: string } | null {
  const tracked = (status?.entries ?? []).filter((e) => e.worktree !== 'untracked').map((e) => e.path)
  const over = loss?.untracked ?? []
  const hidden = status === null ? 0 : status.total - status.entries.length
  const files = [...tracked, ...over.filter((p) => !tracked.includes(p))]
  const commits = loss?.commits ?? 0
  const lose = files.length > 0 || hidden > 0
  const body = [lose ? t('git.reset.hardFiles') : '', over.length > 0 ? t('git.reset.hardUntracked') : '', commits > 0 ? t('git.reset.hardCommits', { count: commits, target }) : '']
    .filter((line) => line !== '')
    .join(' ')
  if (body === '') return null
  const code = [...files, ...(hidden > 0 ? [moreFiles(hidden, t)] : [])].join('\n')
  return { title: t(lose ? 'git.reset.hardTitle' : 'git.reset.title'), body, ...(code !== '' ? { code } : {}) }
}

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
            {agentLines.split('\n').map((line, i) => (
              <span key={i} className="modal-hint">
                {line}
              </span>
            ))}
          </div>
        )}
        <div className="row right">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button className={mode === 'hard' ? 'primary danger' : 'primary'} onClick={() => onSubmit(mode)}>
            {t('git.confirm.reset')}
          </button>
        </div>
      </div>
    </div>
  )
}
