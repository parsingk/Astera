// A save that met a newer revision on the server (remote workspace screens design §2.5): the person picks which text
// wins. Its own small modal, as BypassRetryDialog is, because lib/confirm.ts offers two buttons and this needs three.
// The keyboard as the app's dialogs keep it (useDialogFocus): Cancel takes the focus, Tab stays inside, Escape cancels,
// and on close the focus goes back where it was, the editor, so 취소 means editing goes on.
import { useRef } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { backdropProps } from '../lib/backdrop'
import { useDialogFocus } from '../lib/dialogFocus'

export type ConflictChoice = 'reload' | 'overwrite' | 'cancel'

export function ServerConflictDialog({ name, onChoose }: { name: string; onChoose(c: ConflictChoice): void }): React.JSX.Element {
  const { t } = useI18n()
  const onChooseRef = useRef(onChoose)
  onChooseRef.current = onChoose
  const box = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useDialogFocus(box, true, { first: () => cancelRef.current, onClose: () => onChooseRef.current('cancel') })
  return (
    <div className="modal-backdrop" {...backdropProps(() => onChoose('cancel'))}>
      <div ref={box} className="modal server-conflict" role="dialog" aria-modal="true" aria-labelledby="server-conflict-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2 id="server-conflict-title">{t('workspace.server.conflict.title')}</h2>
        <p className="confirm-text server-conflict-name">{name}</p>
        <div className="row right">
          <button type="button" onClick={() => onChoose('reload')}>
            {t('workspace.server.conflict.reload')}
          </button>
          <button type="button" className="primary" onClick={() => onChoose('overwrite')}>
            {t('workspace.server.conflict.overwrite')}
          </button>
          <button type="button" ref={cancelRef} onClick={() => onChoose('cancel')}>
            {t('workspace.server.conflict.cancel')}
          </button>
        </div>
      </div>
    </div>
  )
}
