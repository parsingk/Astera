// One Task, by what it came to.
import { useLocalSearchParams } from 'expo-router'
import type { ReactNode } from 'react'
import type { ComputerView } from '../../../../../../packages/mobile-client/src'
import { useComputer, useResult } from '../../../client'
import { isGone } from '../../../lib/computer'
import { nameOf } from '../../../lib/jobs'
import { plain } from '../../../lib/words'
import { Down } from '../../../ui/Down'
import { LinkNote } from '../../../ui/LinkNote'
import { useLook } from '../../../ui/Look'
import { useRefresh } from '../../../ui/refresh'
import { Missing, Result } from '../../../ui/Result'
import { Revoked } from '../../../ui/Revoked'
import { Screen } from '../../../ui/Screen'
import { Skeleton } from '../../../ui/Skeleton'

export default function Task(): ReactNode {
  const { computer: runtimeId, id, title, job } = useLocalSearchParams<{ computer: string; id: string; /** Its own, until it is read. */ title?: string; /** That of its Job, where it is one of several there. */ job?: string }>()
  const computer = useComputer(runtimeId)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <TaskOf key={`${runtimeId} ${id}`} computer={computer} id={id} title={title} job={job} />
}

function TaskOf({ computer, id, title, job }: { computer: ComputerView; id: string; title?: string; job?: string }): ReactNode {
  const { t } = useLook()
  const read = useResult(computer, id)
  const pull = useRefresh(computer, read)
  const r = read?.value
  const name = r?.title ?? title
  const project = computer.projects.value?.find((p) => p.id === r?.projectId)?.name
  return (
    <Screen title={name === undefined ? '' : nameOf(name, t)} sub={plain(job ?? project ?? '')} side={16} refreshControl={pull}>
      <LinkNote computer={computer} />
      {r ? (
        <Result computer={computer} id={id} r={r} />
      ) : (
        <Missing computer={computer} problem={read?.problem ?? null} gone="task.gone" reading="result.reading" again={computer.refresh}>
          <Skeleton label={t('result.reading')} />
        </Missing>
      )}
    </Screen>
  )
}
