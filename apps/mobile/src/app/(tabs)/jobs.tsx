// What goes on on the computer: what waits for the person first.
import { Redirect } from 'expo-router'
import { useMemo, type ReactNode } from 'react'
import type { ComputerView } from '../../../../../packages/mobile-client/src'
import { useChosen } from '../../client'
import { jobSections, SECTIONS } from '../../lib/jobs'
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
  const projects = useMemo(() => new Map(computer.projects.value?.map((p) => [p.id, p.name])), [computer.projects])
  const sections = useMemo(() => {
    const s = jobSections(jobs.value ?? [], now)
    return SECTIONS.flatMap((key) => (s[key].length > 0 ? [{ key, title: t(`jobs.${key}`), warn: key === 'waiting', data: s[key] }] : []))
  }, [jobs, now, t])
  return (
    <Sections
      computer={computer}
      list={jobs}
      now={now}
      title={t('tab.jobs')}
      sections={sections}
      empty={<Empty title={t('jobs.empty')} sub={t('jobs.empty.sub')} />}
      row={(job, warn) => <JobRow computer={runtimeId} job={job} place={job.projectId && projects.get(job.projectId)} now={now} still={computer.state.at !== 'live'} warn={warn} />}
    />
  )
}
