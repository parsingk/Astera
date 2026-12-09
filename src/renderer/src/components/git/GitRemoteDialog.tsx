// The Git panel's new remote (git panel design §10, board G5e 1): a name git takes and a URL, from the + on the 원격
// heading. Main checks both again; the dialog only keeps 추가 off and says why.
import { useRef, useState } from 'react'
import { badRefName, badRemoteUrl } from '../../../../core/git/refName'
import type { GitRemoteAdd } from '../../../../core/git/panelTypes'
import { backdropProps } from '../../lib/backdrop'
import { useDialogFocus } from '../../lib/dialogFocus'
import { useI18n } from '../../i18n/I18nProvider'

/** Why 추가 is off for this name and URL, or null when it is on. `taken`: the remotes the repository has. */
export function remoteAddOff(name: string, url: string, taken: readonly string[]): 'empty' | 'badName' | 'taken' | 'badUrl' | null {
  if (name === '' || url.trim() === '') return 'empty'
  if (badRefName(name)) return 'badName'
  if (taken.includes(name)) return 'taken'
  return badRemoteUrl(url.trim()) ? 'badUrl' : null
}

export function GitRemoteDialog({
  taken,
  onSubmit,
  onCancel
}: {
  taken: readonly string[]
  onSubmit(req: GitRemoteAdd): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('.confirm-input'), onClose: onCancel })
  const off = remoteAddOff(name, url, taken)
  const submit = (): void => {
    if (off === null) onSubmit({ name, url: url.trim() })
  }
  // Both fields close on Escape, as the tag name does (a typed field keeps its own Escape otherwise)
  const keys = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onCancel()
      return
    }
    if (e.key !== 'Enter') return
    e.preventDefault()
    submit()
  }

  return (
    <div className="modal-backdrop" {...backdropProps(onCancel)}>
      <div ref={box} className="modal git-remote-dialog" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t('git.remote.addTitle')}</h2>
        <label className="field">
          <span>{t('git.remote.name')}</span>
          <input className="confirm-input" type="text" maxLength={255} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={keys} />
          {(off === 'badName' || off === 'taken') && <span className="confirm-check">{t(off === 'taken' ? 'git.remote.taken' : 'git.remote.badName')}</span>}
        </label>
        <label className="field">
          <span>{t('git.remote.url')}</span>
          <input className="confirm-input git-remote-url" type="text" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={keys} />
          {off === 'badUrl' && <span className="confirm-check">{t('git.remote.badUrl')}</span>}
        </label>
        <span className="modal-hint">{t('git.remote.addHint')}</span>
        <div className="row right">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button className="primary" disabled={off !== null} onClick={submit}>
            {t('git.remote.addConfirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
