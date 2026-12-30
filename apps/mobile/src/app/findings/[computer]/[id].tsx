// What the agent that reviewed a Task found in it.
import { useLocalSearchParams, useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import type { ComputerView, TaskResult } from '../../../../../../packages/mobile-client/src'
import { useComputer, useFiles, useResult } from '../../../client'
import { isGone } from '../../../lib/computer'
import { nameOf } from '../../../lib/jobs'
import { Down } from '../../../ui/Down'
import { Findings } from '../../../ui/Findings'
import { LinkNote } from '../../../ui/LinkNote'
import { useLook } from '../../../ui/Look'
import { Hero, Missing, useReviewer } from '../../../ui/Result'
import { Revoked } from '../../../ui/Revoked'
import { Screen } from '../../../ui/Screen'

export default function Review(): ReactNode {
  const { computer: runtimeId, id } = useLocalSearchParams<{ computer: string; id: string }>()
  const computer = useComputer(runtimeId)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <ReviewOf key={`${runtimeId} ${id}`} computer={computer} id={id} />
}

function ReviewOf({ computer, id }: { computer: ComputerView; id: string }): ReactNode {
  const { t } = useLook()
  const read = useResult(computer, id)
  const r = read?.value
  return (
    <Screen title={t('review')} sub={r ? nameOf(r.title, t) : ''} side={16}>
      <LinkNote computer={computer} />
      {r ? <Said computer={computer} id={id} r={r} /> : <Missing computer={computer} problem={read?.problem ?? null} gone="task.gone" reading="result.reading" again={computer.refresh} />}
    </Screen>
  )
}

function Said({ computer, id, r }: { computer: ComputerView; id: string; r: TaskResult }): ReactNode {
  const { t } = useLook()
  const router = useRouter()
  const { got } = useFiles(computer, id, r)
  const reviewer = useReviewer(r)
  const good = r.review?.verdict === 'approved'
  return (
    <>
      <Hero mark={good ? 'done' : 'fail'} title={t(good ? 'result.review.passed' : 'result.review.failed')} sub={reviewer} still />
      <Findings findings={r.findings} files={got && 'value' in got ? got.value.files : []} onFile={(file, line) => router.push({ pathname: '/diff/[computer]/[id]', params: { computer: computer.runtimeId, id, file, ...(line === undefined ? {} : { line }) } })} />
    </>
  )
}
