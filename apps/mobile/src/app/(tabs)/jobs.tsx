// What goes on on the computer: what waits for the person first.
import { Redirect } from 'expo-router'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import type { ComputerView } from '../../../../../packages/mobile-client/src'
import { useChosen } from '../../client'
import { canAnswer } from '../../lib/ask'
import { jobSections, nameOf, SECTIONS } from '../../lib/jobs'
import { AskSheet, type Asking } from '../../ui/Ask'
import { JobRow } from '../../ui/JobRow'
import { useLook } from '../../ui/Look'
import { useNow } from '../../ui/now'
import { Empty, Sections } from '../../ui/Sections'

export default function Jobs(): ReactNode {
  const computer = useChosen()
  return computer ? <JobsOf key={computer.runtimeId} computer={computer} /> : <Redirect href="/" />
}

function JobsOf({ computer }: { computer: ComputerView }): ReactNode {
  const { t } = useLook()
  const now = useNow()
  const { jobs, runtimeId } = computer
  const [asking, setAsking] = useState<Asking | null>(null)
  const close = useCallback(() => setAsking(null), [])
  const projects = useMemo(() => new Map(computer.projects.value?.map((p) => [p.id, p.name])), [computer.projects])
  const sections = useMemo(() => {
    const s = jobSections(jobs.value ?? [], now)
    return SECTIONS.flatMap((key) => (s[key].length > 0 ? [{ key, title: t(`jobs.${key}`), warn: key === 'waiting', data: s[key] }] : []))
  }, [jobs, now, t])
  return (
    <>
      <Sections
        computer={computer}
        list={jobs}
        now={now}
        title={t('tab.jobs')}
        sections={sections}
        empty={<Empty title={t('jobs.empty')} sub={t('jobs.empty.sub')} />}
        row={(job, warn) => {
          const place = job.projectId && projects.get(job.projectId)
          const { asks, needs, agent, mark, id } = job
          const onAsk = asks && canAnswer(computer, asks) ? () => setAsking({ asks, needs, name: nameOf(job.title, t), agent: agent === undefined ? null : { name: agent, mark }, place, job: id }) : undefined
          return <JobRow computer={runtimeId} job={job} place={place} now={now} still={computer.state.at !== 'live'} warn={warn} onAsk={onAsk} />
        }}
      />
      {asking && <AskSheet computer={computer} asking={asking} onClose={close} />}
    </>
  )
}
