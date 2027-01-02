// One Task, by what it came to.
import { useLocalSearchParams } from 'expo-router'
import { useCallback, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import type { ComputerView, TaskResult } from '../../../../../../packages/mobile-client/src'
import { useComputer, useResult } from '../../../client'
import { isGone } from '../../../lib/computer'
import { nameOf } from '../../../lib/jobs'
import { footOf, type Foot } from '../../../lib/more'
import { plain } from '../../../lib/words'
import { AskMore } from '../../../ui/AskMore'
import { Button } from '../../../ui/Button'
import { Down } from '../../../ui/Down'
import { LinkNote } from '../../../ui/LinkNote'
import { useLook } from '../../../ui/Look'
import { Recheck } from '../../../ui/Recheck'
import { useRefresh } from '../../../ui/refresh'
import { Missing, Result } from '../../../ui/Result'
import { Revoked } from '../../../ui/Revoked'
import { Screen } from '../../../ui/Screen'
import { Skeleton } from '../../../ui/Skeleton'
import { Start } from '../../../ui/Start'
import { Text } from '../../../ui/Text'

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
  const foot = r && footOf(r, computer.may, t)
  return (
    <Screen title={name === undefined ? '' : nameOf(name, t)} sub={plain(job ?? project ?? '')} side={16} refreshControl={pull} foot={r && foot && (foot.acts.length > 0 || foot.why) ? <Acts computer={computer} id={id} r={r} foot={foot} /> : undefined}>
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

function Acts({ computer, id, r, foot: { acts, why } }: { computer: ComputerView; id: string; r: TaskResult; foot: Foot }): ReactNode {
  const { t } = useLook()
  const [starting, setStarting] = useState(false)
  const close = useCallback(() => setStarting(false), [])
  return (
    <>
      {why && (
        <View accessible style={{ paddingHorizontal: 4, gap: 2 }}>
          <Text as="small" center>{why.said}</Text>
          {why.sub !== undefined && <Text as="small" center>{why.sub}</Text>}
        </View>
      )}
      {acts.map(({ act, main }) => (act === 'ask' ? <AskMore key={act} computer={computer} id={id} r={r} main={main} /> : <Recheck key={act} computer={computer} id={id} main={main} />))}
      {why?.anew && <Button kind="plain" label={t('start')} disabled={computer.state.at !== 'live'} onPress={() => setStarting(true)} />}
      {starting && <Start computer={computer} project={r.projectId} onClose={close} />}
    </>
  )
}
