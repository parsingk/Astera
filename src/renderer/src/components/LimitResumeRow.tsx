import type React from 'react'
import { useI18n } from '../i18n/I18nProvider'

/** Claude's auto-resume row for an Antigravity terminal (release step 9, preview): the same checkbox, text input and hint
 *  NewSessionDialog and ResumeDialog draw for a Claude session's rolling, marked "미리보기". The two callers hold whether it
 *  is ticked and the text; it starts unticked and is never a saved default. */
export function LimitResumeRow({
  on,
  onOn,
  prompt,
  onPrompt
}: {
  on: boolean
  onOn: (v: boolean) => void
  prompt: string
  onPrompt: (v: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <>
      <label className="row check-small">
        <input type="checkbox" checked={on} onChange={(e) => onOn(e.target.checked)} />
        {t('session.new.rollLabel')}
        <span className="check-note">{t('session.new.previewMark')}</span>
      </label>
      {on && (
        <div className="field roll-prompt-field">
          <input
            type="text"
            className="roll-prompt-input"
            value={prompt}
            maxLength={500}
            placeholder={t('session.new.rollPromptPlaceholder')}
            onChange={(e) => onPrompt(e.target.value)}
          />
          <span className="roll-prompt-hint">{t('session.new.rollPromptHint')}</span>
        </div>
      )}
    </>
  )
}
