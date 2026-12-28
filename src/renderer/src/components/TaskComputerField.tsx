// Which computer of its Job a Task runs on, to choose from (several-remotes design §17): in the new-Task window and in the one
// that starts a Task over on another computer. What it offers fills the fields below it, so one that does not answer, or is
// short of something, says so here.
import { useI18n } from '../i18n/I18nProvider'
import { HERE, type JobComputers } from '../lib/jobComputers'
import { replyNote, type CommandReply } from '../lib/orchDoor'
import type { Translate } from './checkText'
import { whyNot } from './computerText'
import { Select } from './Select'

/** The computers a Task can go to, by the ids the commands take. `without`: the one it is on. */
export const placesOf = (c: JobComputers, without?: string): string[] => [...(c.here ? [HERE] : []), ...c.rows.map((r) => r.runtimeId)].filter((id) => id !== without)

/** Said where the computers would stand, when who there is could not be read. */
export function TaskComputersRefused({ reply }: { reply: CommandReply }): React.JSX.Element {
  const { t } = useI18n()
  return <p className="warn-text">{replyNote(reply, t as never, t('jobs.node.failed'), { reason: true })}</p>
}

export function TaskComputerField({
  computers,
  value,
  onChange,
  without
}: {
  /** Null while who there is is being read. */
  computers: JobComputers | null
  value: string | undefined
  onChange(id: string): void
  without?: string
}): React.JSX.Element {
  const { t } = useI18n()
  const row = computers?.rows.find((r) => r.runtimeId === value)
  const why = row?.offers ? whyNot(row.offers, t as Translate) : null
  return (
    <div className="field">
      <label>{t('jobs.computers.title')}</label>
      {computers?.refused && <TaskComputersRefused reply={computers.refused} />}
      {computers !== null && !computers.refused && (
        <Select
          items={placesOf(computers, without).map((id) => ({ value: id, label: computers.rows.find((r) => r.runtimeId === id)?.name ?? t('jobs.runtime.local') }))}
          value={value ?? ''}
          onChange={onChange}
          ariaLabel={t('jobs.computers.title')}
        />
      )}
      {(computers === null || row?.offers === null) && (
        <p className="modal-hint job-computer-reading">
          <span className="loading-spinner small" aria-hidden="true" />
          {t('jobs.computers.reading')}
        </p>
      )}
      {why !== null && <p className="warn-text">{why}</p>}
    </div>
  )
}
