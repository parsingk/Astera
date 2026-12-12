import type { MessageKey } from '../../../core/i18n'
import { useI18n } from '../i18n/I18nProvider'
import { Select, type SelectOption } from './Select'

/** The "start in a new worktree" fields of the New Session dialog: the checkbox, and once it is ticked the worktree's
 *  name and the branch it forks from. One block for the account form and for an agent's form. */
export function WorktreeFields(p: {
  option: 'hidden' | 'unknown' | 'available'
  unknownHint: MessageKey
  useWorktree: boolean
  onUseWorktree: (v: boolean) => void
  name: string
  onName: (v: string) => void
  branchItems: SelectOption[]
  baseRef: string
  onBaseRef: (v: string) => void
  showBase: boolean
  branchesUnavailable: boolean
}): React.JSX.Element | null {
  const { t } = useI18n()
  if (p.option === 'hidden') return null
  if (p.option === 'unknown')
    return (
      <>
        <label className="row check-small">
          <input type="checkbox" checked={false} disabled />
          {t('session.new.useWorktree')}
        </label>
        <span className="modal-hint">{t(p.unknownHint)}</span>
      </>
    )
  return (
    <>
      <label className="row check-small">
        <input type="checkbox" checked={p.useWorktree} onChange={(e) => p.onUseWorktree(e.target.checked)} />
        {t('session.new.useWorktree')}
      </label>
      {p.useWorktree && (
        <div className="field">
          <input
            type="text"
            value={p.name}
            maxLength={80}
            placeholder={t('session.new.worktreeNamePlaceholder')}
            onChange={(e) => p.onName(e.target.value)}
          />
          {/* The container is a div, not a label. Clicking inside a <label> makes the browser forward
              a second click to the control it labels — here the trigger button — so picking an item
              closed the menu and the forwarded click reopened it straight away. The trigger carries
              ariaLabel, so dropping the label element costs nothing. */}
          {p.showBase && (
            <div className="worktree-base-row">
              <span>{t('session.new.worktreeBaseRef')}</span>
              <Select
                items={p.branchItems}
                value={p.baseRef}
                onChange={p.onBaseRef}
                ariaLabel={t('session.new.worktreeBaseRef')}
              />
            </div>
          )}
          {p.branchesUnavailable && <span className="modal-hint">{t('session.new.worktreeBranchesUnavailable')}</span>}
        </div>
      )}
    </>
  )
}
