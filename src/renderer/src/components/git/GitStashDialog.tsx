// The Git panel's Stash (git panel design §10, board G5a 1): a message, left empty for git's own, and two boxes that
// start off as git's defaults do: keep the staged changes, take untracked files. With only untracked files changed,
// Stash stays off until the second box is on (git would save nothing). With agent sessions in the folder, it names them
// above the buttons: a stash rewrites working files under them (§11.2).
import { useRef, useState } from 'react'
import type { GitStashSave } from '../../../../core/git/panelTypes'
import type { GitAgent } from '../../lib/gitAgents'
import { discardFooter } from '../../lib/gitAgents'
import { backdropProps } from '../../lib/backdrop'
import { useDialogFocus } from '../../lib/dialogFocus'
import { useI18n } from '../../i18n/I18nProvider'

const MESSAGE_MAX = 1000

export function GitStashDialog({
  onlyUntracked,
  agents,
  onSubmit,
  onCancel
}: {
  onlyUntracked: boolean
  agents: GitAgent[]
  onSubmit(req: GitStashSave): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [message, setMessage] = useState('')
  const [keepIndex, setKeepIndex] = useState(false)
  const [untracked, setUntracked] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useDialogFocus(box, true, { first: () => input.current, onClose: onCancel })
  const blocked = onlyUntracked && !untracked
  const submit = (): void => {
    if (!blocked) onSubmit({ message: message.trim(), keepIndex, untracked })
  }
  const footer = discardFooter(agents, t)

  return (
    <div className="modal-backdrop" {...backdropProps(onCancel)}>
      <div ref={box} className="modal git-stash-dialog" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t('git.stash.title')}</h2>
        <p className="confirm-text confirm-body">{t('git.stash.body')}</p>
        <label className="field">
          <span>{t('git.stash.message')}</span>
          <input
            ref={input}
            className="confirm-input"
            type="text"
            value={message}
            maxLength={MESSAGE_MAX}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              // The field closes on Escape, as the tag name's does; Enter while composing Hangul finishes the syllable
              if (e.key === 'Escape') {
                e.preventDefault()
                onCancel()
                return
              }
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
              e.preventDefault()
              submit()
            }}
          />
        </label>
        <label className="check-small">
          <input type="checkbox" checked={keepIndex} onChange={(e) => setKeepIndex(e.target.checked)} />
          {t('git.stash.keepIndex')}
        </label>
        <label className="check-small">
          <input type="checkbox" checked={untracked} onChange={(e) => setUntracked(e.target.checked)} />
          {t('git.stash.untracked')}
        </label>
        {blocked && <span className="modal-hint">{t('git.stash.onlyUntracked')}</span>}
        {footer !== undefined && (
          <div className="git-dialog-agents">
            {footer.split('\n').map((line, i) => (
              <span key={i} className="modal-hint">
                {line}
              </span>
            ))}
            <span className="modal-hint">{t('git.agent.askStash')}</span>
          </div>
        )}
        <div className="row right">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button className="primary" disabled={blocked} onClick={submit}>
            {t('git.confirm.stash')}
          </button>
        </div>
      </div>
    </div>
  )
}
