// The question before a remote's diagnostic file is saved (remote logs and diagnosis design §5.6): what goes in, what is
// left out, what is hidden and what stays, and whether what other programs wrote goes in too.
import { useRef, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { backdropProps } from '../lib/backdrop'
import { useDialogFocus } from '../lib/dialogFocus'

const PARTS = ['in', 'out', 'hidden', 'stays'] as const

export function RemoteDiagnoseDialog(p: { name: string; onSave(o: { allLogs: boolean }): void; onClose(): void }): React.JSX.Element {
  const { t } = useI18n()
  const [allLogs, setAllLogs] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('button.primary'), onClose: p.onClose })
  return (
    <div className="modal-backdrop" {...backdropProps(p.onClose)}>
      <div ref={box} className="modal remote-diagnose" role="dialog" aria-modal="true" aria-labelledby="remote-diagnose-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2 id="remote-diagnose-title">{t('settings.remote.diagnose.title', { name: p.name })}</h2>
        <dl className="remote-diagnose-parts">
          {PARTS.map((part) => (
            <div key={part}>
              <dt>{t(`settings.remote.diagnose.${part}`)}</dt>
              <dd>{t(`settings.remote.diagnose.${part}.list`)}</dd>
            </div>
          ))}
        </dl>
        <label className="remote-diagnose-all">
          <input type="checkbox" checked={allLogs} onChange={(e) => setAllLogs(e.target.checked)} />
          <span>
            {t('settings.remote.diagnose.all')}
            <span className="remote-diagnose-hint">{t('settings.remote.diagnose.allHint')}</span>
          </span>
        </label>
        <div className="row right">
          <button type="button" onClick={p.onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="primary" onClick={() => p.onSave({ allLogs })}>
            {t('settings.remote.diagnose.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
