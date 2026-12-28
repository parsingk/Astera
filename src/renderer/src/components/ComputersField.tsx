// The computers a Job's Tasks may run on, to choose from (several-remotes design §17): this one and every paired one, each
// saying what it is short of once it has answered. In the window that makes a Job and in the one that changes its computers.
import type { Computer } from '../../../core/orchestration/computers'
import { useI18n } from '../i18n/I18nProvider'
import { HERE, type JobComputers } from '../lib/jobComputers'
import type { Translate } from './checkText'
import { whyNot } from './computerText'

function Row(p: { name: string; checked: boolean; disabled: boolean; onChange(on: boolean): void; offers?: Computer | null }): React.JSX.Element {
  const { t } = useI18n()
  const why = p.offers ? whyNot(p.offers, t as Translate) : null
  return (
    <label className="job-computer">
      <input type="checkbox" checked={p.checked} disabled={p.disabled} onChange={(e) => p.onChange(e.target.checked)} />
      <span className="job-computer-what">
        <span className="job-computer-name">
          {p.offers === null ? <span className="loading-spinner small" aria-hidden="true" /> : <span className={`status-dot ${p.offers?.state === 'offline' ? 'off' : 'on'}`} aria-hidden="true" />}
          {p.name}
        </span>
        {p.offers === null && <span className="job-computer-at">{t('jobs.computers.reading')}</span>}
        {p.offers?.project && <span className="job-computer-at">{p.offers.project.path}</span>}
        {why !== null && <span className="job-computer-why">{why}</span>}
      </span>
    </label>
  )
}

export function ComputersField({ computers, picked, onPick }: { computers: JobComputers; picked: readonly string[]; onPick(ids: string[]): void }): React.JSX.Element {
  const { t } = useI18n()
  const pick = (id: string, on: boolean): void => onPick(on ? [...picked, id] : picked.filter((x) => x !== id))
  return (
    <div className="field" role="group" aria-label={t('jobs.computers.title')}>
      <label>{t('jobs.computers.title')}</label>
      <div className="job-computers">
        <Row name={t('jobs.runtime.local')} checked={picked.includes(HERE)} disabled={false} onChange={(on) => pick(HERE, on)} />
        {computers.rows.map((r) => (
          <Row
            key={r.runtimeId}
            name={r.name}
            checked={picked.includes(r.runtimeId)}
            // One the Job has already stays, answering or not, and may be left out
            disabled={!r.chosen && r.offers?.state !== 'ready'}
            onChange={(on) => pick(r.runtimeId, on)}
            offers={r.offers}
          />
        ))}
      </div>
      <p className="modal-hint">{t('jobs.computers.hint')}</p>
      {picked.length === 0 && <p className="warn-text">{t('jobs.computers.none')}</p>}
    </div>
  )
}
