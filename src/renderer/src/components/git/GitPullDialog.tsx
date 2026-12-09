// The Git panel's Pull (git panel design §8): which remote, which of its branches, merged or rebased. Starts on the
// current branch's upstream and the repository's pull.rebase. With agent sessions in the folder, it names them above the
// buttons: a pull rewrites working files under them (§11.2).
import { useRef, useState } from 'react'
import type { GitPullRequest, GitSidebarRefs } from '../../../../core/git/panelTypes'
import type { GitAgent } from '../../lib/gitAgents'
import { discardFooter } from '../../lib/gitAgents'
import { backdropProps } from '../../lib/backdrop'
import { useDialogFocus } from '../../lib/dialogFocus'
import { useI18n } from '../../i18n/I18nProvider'
import { Select } from '../Select'

export function GitPullDialog({
  remotes,
  initial,
  agents,
  onSubmit,
  onCancel
}: {
  remotes: GitSidebarRefs['remotes']
  initial: GitPullRequest
  agents: GitAgent[]
  onSubmit(req: GitPullRequest): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [remote, setRemote] = useState(initial.remote)
  const [branch, setBranch] = useState(initial.branch)
  const [rebase, setRebase] = useState(initial.rebase)
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: () => null, onClose: onCancel })
  const branches = remotes.find((r) => r.name === remote)?.branches ?? []
  const pickRemote = (r: string): void => {
    setRemote(r)
    // The same branch on the other remote when it has one; otherwise the person picks
    setBranch((b) => ((remotes.find((x) => x.name === r)?.branches ?? []).some((x) => x.name === b) ? b : ''))
  }
  const footer = discardFooter(agents, t)

  return (
    <div className="modal-backdrop" {...backdropProps(onCancel)}>
      <div ref={box} className="modal git-pull-dialog" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t('git.pull.title')}</h2>
        <div className="field">
          <label>{t('git.pull.remote')}</label>
          <Select items={remotes.map((r) => ({ value: r.name, label: r.name }))} value={remote} onChange={pickRemote} ariaLabel={t('git.pull.remote')} />
        </div>
        <div className="field">
          <label>{t('git.pull.branch')}</label>
          <Select items={branches.map((b) => ({ value: b.name, label: b.name }))} value={branch} onChange={setBranch} ariaLabel={t('git.pull.branch')} disabled={branches.length === 0} />
          {branches.length === 0 && <span className="modal-hint">{t('git.pull.noBranch')}</span>}
        </div>
        <div className="row" role="radiogroup" aria-label={t('git.pull.title')}>
          <label className="check-small">
            <input type="radio" name="git-pull-mode" checked={!rebase} onChange={() => setRebase(false)} />
            {t('git.pull.merge')}
          </label>
          <label className="check-small">
            <input type="radio" name="git-pull-mode" checked={rebase} onChange={() => setRebase(true)} />
            {t('git.pull.rebase')}
          </label>
        </div>
        {footer !== undefined && (
          <div className="git-dialog-agents">
            {footer.split('\n').map((line, i) => (
              <span key={i} className="modal-hint">
                {line}
              </span>
            ))}
            <span className="modal-hint">{t('git.agent.askPull')}</span>
          </div>
        )}
        <div className="row right">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button className="primary" disabled={branch === ''} onClick={() => onSubmit({ remote, branch, rebase })}>
            {t('git.pull.title')}
          </button>
        </div>
      </div>
    </div>
  )
}
