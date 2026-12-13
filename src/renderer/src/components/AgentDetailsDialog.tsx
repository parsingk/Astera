// A registered agent's 자세히 dialog (custom agents design 4.2): its environment variables, each a name and a value or a
// secret. A secret's value is typed here and handed to `onSave` as a write, never put in the registration, and never shown
// again once stored. It stands on its own (no Settings section's code), so the agents screen to come opens it too; the
// caller asks for the confirm when `needsConfirm` and saves. Every decision is in lib/agentDetailsView.ts.
import { useRef, useState } from 'react'
import { MAX_ENV_VARS } from '../../../core/agents/registrationEnv'
import type { AgentSecretWrite } from '../../../core/agents/trustView'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'
import { useI18n } from '../i18n/I18nProvider'
import { backdropProps } from '../lib/backdrop'
import { useDialogFocus } from '../lib/dialogFocus'
import { detailsChange, detailsProblemText, envRowsOf, renamedRow, secretToggled, type DetailsProblem, type EnvRow } from '../lib/agentDetailsView'

export function AgentDetailsDialog({
  registration,
  stored,
  onClose,
  onSave
}: {
  registration: ExternalReviewer
  /** The secret names the store holds for it (AgentStates.stored). */
  stored: string[]
  onClose(): void
  /** True once saved, and the dialog closes; false (the confirm cancelled, the save failed) keeps it open as it is. */
  onSave(next: ExternalReviewer, secrets: AgentSecretWrite[], needsConfirm: boolean): Promise<boolean>
}): React.JSX.Element {
  const { t } = useI18n()
  // The secret values typed live only here, and go with the dialog when it closes. Each row keeps its own key, so a row
  // removed does not hand its fields to the next
  const [items, setItems] = useState<Array<{ key: number; row: EnvRow }>>(() => envRowsOf(registration, stored).map((row, key) => ({ key, row })))
  const nextKey = useRef(items.length)
  const [problem, setProblem] = useState<{ index: number; problem: DetailsProblem } | null>(null)
  const [saving, setSaving] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('input, button'), onClose })
  const rows = items.map((x) => x.row)

  const edit = (index: number, row: EnvRow): void => {
    setItems((all) => all.map((x, i) => (i === index ? { key: x.key, row } : x)))
    setProblem(null)
  }

  const save = (): void => {
    if (saving) return
    const change = detailsChange(registration, rows)
    if (!change.ok) return setProblem({ index: change.index, problem: change.problem })
    setSaving(true)
    void onSave(change.next, change.secrets, change.needsConfirm)
      .catch(() => false)
      .then((ok) => {
        setSaving(false)
        if (ok) onClose()
      })
  }

  const problemLine = (p: DetailsProblem): React.JSX.Element => (
    <span className="settings-hint is-warning settings-reviewer-result">{detailsProblemText(p, t)}</span>
  )

  return (
    <div className="modal-backdrop" {...backdropProps(onClose)}>
      <div ref={box} className="modal confirm-modal" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t('agents.details.title', { name: registration.name })}</h2>
        <div className="field">
          <label>{t('agents.details.env')}</label>
          <div className="settings-reviewer-list">
            {items.map(({ key, row }, i) => (
              <div key={key} className="settings-reviewer-row">
                <input
                  className="settings-gen-input settings-reviewer-line"
                  type="text"
                  aria-label={t('agents.details.name')}
                  placeholder={t('agents.details.name')}
                  spellCheck={false}
                  value={row.name}
                  onChange={(e) => edit(i, renamedRow(row, e.target.value, stored))}
                />
                <input
                  className="settings-gen-input settings-reviewer-line"
                  type={row.secret ? 'password' : 'text'}
                  aria-label={t('agents.details.value')}
                  placeholder={row.secret && row.stored ? t('agents.details.stored') : t('agents.details.value')}
                  autoComplete={row.secret ? 'off' : undefined}
                  spellCheck={false}
                  value={row.value}
                  onChange={(e) => edit(i, { ...row, value: e.target.value })}
                />
                <label className="check-small">
                  <input type="checkbox" checked={row.secret} onChange={(e) => edit(i, secretToggled(row, e.target.checked, stored))} />
                  <span>{t('agents.details.secret')}</span>
                </label>
                <button
                  type="button"
                  className="ghost danger"
                  onClick={() => {
                    setItems((all) => all.filter((_, j) => j !== i))
                    setProblem(null)
                  }}
                >
                  {t('agents.details.remove')}
                </button>
                {problem !== null && problem.index === i && problemLine(problem.problem)}
              </div>
            ))}
          </div>
          {problem !== null && problem.index >= rows.length && problemLine(problem.problem)}
        </div>
        {/* At the limit there is no more to add, so no button says so */}
        {rows.length < MAX_ENV_VARS && (
          <div className="row">
            <button
              type="button"
              onClick={() => {
                const key = nextKey.current++
                setItems((all) => [...all, { key, row: { name: '', secret: false, value: '', stored: false } }])
                setProblem(null)
              }}
            >
              {t('agents.details.add')}
            </button>
          </div>
        )}
        <span className="modal-hint">{t('agents.details.secretHint')}</span>
        <span className="modal-hint">{t('agents.details.terminalHint')}</span>
        <div className="row right">
          <button type="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="primary" disabled={saving} onClick={save}>
            {t('settings.reviewer.save')}
          </button>
        </div>
      </div>
    </div>
  )
}
