// The Git panel's new tag (git panel design §8): a name git takes, and a message that makes it an annotated tag; with no
// message it is a lightweight one. On the selected commit or HEAD.
import { useRef, useState } from 'react'
import { badRefName } from '../../../../core/git/refName'
import { backdropProps } from '../../lib/backdrop'
import { useDialogFocus } from '../../lib/dialogFocus'
import { useI18n } from '../../i18n/I18nProvider'

export function GitTagDialog({
  at,
  onSubmit,
  onCancel
}: {
  /** hash: HEAD or a commit hash. label: how the dialog names it. */
  at: { hash: string; label: string }
  onSubmit(tag: { name: string; message: string }): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('.confirm-input'), onClose: onCancel })
  const bad = name !== '' && badRefName(name)
  const off = name === '' || bad
  // A message of spaces alone would make an annotated tag with nothing in it
  const submit = (): void => {
    if (!off) onSubmit({ name, message: message.trim() === '' ? '' : message })
  }

  return (
    <div className="modal-backdrop" {...backdropProps(onCancel)}>
      <div ref={box} className="modal git-tag-dialog" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t('git.tag.createTitle')}</h2>
        <p className="confirm-text confirm-body">{t('git.tag.at', { label: at.label })}</p>
        <label className="field">
          <span>{t('git.branch.name')}</span>
          <input
            className="confirm-input"
            type="text"
            maxLength={255}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              // The name field closes on Escape, as the branch name question's does; the message keeps its own
              if (e.key === 'Escape') {
                e.preventDefault()
                onCancel()
                return
              }
              if (e.key !== 'Enter') return
              e.preventDefault()
              submit()
            }}
          />
          {bad && <span className="confirm-check">{t('git.tag.badName')}</span>}
        </label>
        <label className="field">
          <span>{t('git.tag.message')}</span>
          <textarea className="git-tag-message" rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
        <span className="modal-hint">{t('git.tag.kindHint')}</span>
        <div className="row right">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button className="primary" disabled={off} onClick={submit}>
            {t('git.confirm.create')}
          </button>
        </div>
      </div>
    </div>
  )
}
