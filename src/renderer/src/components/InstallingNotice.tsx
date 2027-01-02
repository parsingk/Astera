import { useEffect, useRef } from 'react'
import { useI18n } from '../i18n/I18nProvider'

/**
 * Covers the app for the moment before a macOS update closes it, and says that it comes back by itself
 * (main/installNotice.ts has why, and takes it down again when the app did not quit).
 *
 * It takes the focus: what is typed while it stands must not reach the editor or the terminal below it.
 */
export function InstallingNotice({ version }: { version: string }): React.JSX.Element {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => ref.current?.focus(), [])
  return (
    <div className="update-gate update-installing" role="alertdialog" aria-modal="true" aria-labelledby="update-installing-title" aria-describedby="update-installing-body" tabIndex={-1} ref={ref}>
      <div className="update-gate-card">
        <h2 id="update-installing-title">{t('update.installing.title', { version })}</h2>
        <p className="update-gate-body" id="update-installing-body">
          {t('update.installing.body')}
          <br />
          {t('update.installing.wait')}
        </p>
      </div>
    </div>
  )
}
