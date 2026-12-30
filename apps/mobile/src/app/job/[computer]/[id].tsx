// One Job: what it is for, how far it is, and each of its Tasks.
import { Redirect, useLocalSearchParams } from 'expo-router'
import { useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import type { ComputerView, JobDetail, TaskRow } from '../../../../../../packages/mobile-client/src'
import { stateOf, useComputer, useJob, useNetwork } from '../../../client'
import { jobLine, taskLine } from '../../../lib/jobs'
import { notice } from '../../../lib/link'
import { plain } from '../../../lib/words'
import { Avatar } from '../../../ui/Avatar'
import { LineRow } from '../../../ui/LineRow'
import { useLook } from '../../../ui/Look'
import { Note } from '../../../ui/Note'
import { useNow } from '../../../ui/now'
import { useRefresh } from '../../../ui/refresh'
import { Badge, Group } from '../../../ui/Row'
import { Screen } from '../../../ui/Screen'
import { Strip } from '../../../ui/Strip'
import { Text } from '../../../ui/Text'
import type { Key } from '../../../words'

export default function Job(): ReactNode {
  const { computer: runtimeId, id } = useLocalSearchParams<{ computer: string; id: string }>()
  const computer = useComputer(runtimeId)
  return computer ? <JobOf key={`${runtimeId} ${id}`} computer={computer} id={id} /> : <Redirect href="/" />
}

function JobOf({ computer, id }: { computer: ComputerView; id: string }): ReactNode {
  const { t, language } = useLook()
  const now = useNow()
  const read = useJob(computer, id)
  const pull = useRefresh(computer, read)
  const note = notice(stateOf(computer), useNetwork())
  // Its row, until it was read and where it cannot be
  const row = computer.jobs.value?.find((j) => j.id === id)
  const job: JobDetail | undefined = read?.value ?? (row && { ...row, about: '', tasks: null })
  if (!job)
    return (
      <Screen>
        <View style={{ gap: 20, paddingTop: 24 }}>
          <Badge icon="jobs" ground="card" ink="dim" />
          <View style={{ gap: 8 }}>
            <Text as="sheet">{t('job.gone')}</Text>
            <Text colour="dim">{t('job.gone.sub')}</Text>
          </View>
        </View>
      </Screen>
    )
  const line = jobLine(job, now, language, t)
  const project = computer.projects.value?.find((p) => p.id === job.projectId)?.name
  const names = computer.grant.namesOnly
  const count = job.total > 0 ? t('job.count', { done: job.done, total: job.total }) : ''
  // What it waits for is said by the Task that asks
  const at = line.mark === 'run' && count ? '' : line.mark === 'ask' ? t('mark.ask') : line.said
  return (
    <Screen side={20} refreshControl={pull}>
      <View style={{ gap: 10 }}>
        <Text as="title">{line.title}</Text>
        {job.about !== '' && <About text={job.about} />}
        <View accessible accessibilityLabel={[at || t(`mark.${line.mark}` as Key), count && t('job.count.said', { done: job.done, total: job.total }), plain(computer.name), project].filter(Boolean).join(', ')} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 6 }}>
          <Strip done={job.done} total={job.total} going={line.mark === 'run' && job.now !== undefined} />
          <Text as="sub">{[at, count].filter(Boolean).join(', ')}</Text>
          <Text as="sub" numberOfLines={1} style={{ marginLeft: 'auto', flexShrink: 1 }}>{[plain(computer.name), project && plain(project)].filter(Boolean).join(', ')}</Text>
        </View>
      </View>
      {note && <Note icon={note.icon} title={t(note.title)} sub={t(note.sub)} button={note.action && { label: t('note.retry'), onPress: computer.refresh }} />}
      {names && <Note icon="lock" ink="dim" title={t('job.names')} sub={t('job.names.sub')} />}
      {job.tasks && job.tasks.length === 0 && <Text colour="dim">{t('job.noTasks')}</Text>}
      {job.tasks && job.tasks.length > 0 && (names ? <Names tasks={job.tasks} now={now} /> : <Tasks tasks={job.tasks} now={now} still={computer.state.at !== 'live'} />)}
    </Screen>
  )
}

const LONG = 200
const LINES = 5

function About({ text }: { text: string }): ReactNode {
  const { t } = useLook()
  const [open, setOpen] = useState(false)
  const long = text.length > LONG || text.split('\n').length > LINES
  return (
    <View>
      <Text selectable={!long || open} numberOfLines={long && !open ? LINES : undefined} style={{ fontSize: 16, lineHeight: 25 }}>{text}</Text>
      {long && (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
          <Text as="sub" colour="accent" style={{ fontWeight: '600' }}>{t(open ? 'job.less' : 'job.more')}</Text>
        </Pressable>
      )}
    </View>
  )
}

const agentOf = (task: TaskRow): { name: string; mark?: string } | null => (task.agent === undefined ? null : { name: task.agent, mark: task.mark })

function Tasks({ tasks, now, still }: { tasks: readonly TaskRow[]; now: number; still: boolean }): ReactNode {
  const { c, t, language } = useLook()
  return (
    <View>
      {tasks.map((task, i) => {
        const line = taskLine(task, now, language, t)
        const going = line.mark === 'run' || line.mark === 'ask'
        const last = i === tasks.length - 1
        return (
          <View key={task.id} accessible accessibilityLabel={[line.title, line.said, line.code, line.more, line.when].filter(Boolean).join(', ')} style={{ flexDirection: 'row', gap: 14 }}>
            <View style={{ width: 44, alignItems: 'center' }}>
              <Avatar agent={agentOf(task)} mark={line.mark} on="ground" still={still} />
              {!last && <View style={{ flex: 1, width: 2, marginTop: 12, marginBottom: 6, borderRadius: 1, backgroundColor: c.line }} />}
            </View>
            <View style={going ? { flex: 1, marginBottom: last ? 0 : 22, padding: 16, paddingTop: 14, borderRadius: 18, backgroundColor: c.card, gap: 6 } : { flex: 1, paddingBottom: last ? 0 : 24, minHeight: 44 }}>
              <View>
                <Text as="name">{line.title}</Text>
                <Text as="sub" colour={line.mark === 'run' ? 'accent' : line.mark === 'ask' ? 'warn' : line.mark === 'fail' ? 'bad' : 'dim'} style={going && { fontWeight: '500' }}>{line.said}</Text>
              </View>
              {line.code !== undefined && <Text as="small" mono colour="text">{line.code}</Text>}
              {(line.more !== undefined || (going && line.when !== '')) && <Text as="small">{[line.more, line.when].filter(Boolean).join(', ')}</Text>}
            </View>
          </View>
        )
      })}
    </View>
  )
}

function Names({ tasks, now }: { tasks: readonly TaskRow[]; now: number }): ReactNode {
  const { t, language } = useLook()
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 4 }}>
        <Text as="section">{t('job.tasks')}</Text>
        <Text as="section" colour="dim" style={{ fontWeight: '400' }}>{String(tasks.length)}</Text>
      </View>
      <Group inset={70}>
        {tasks.map((task) => (
          <LineRow key={task.id} line={taskLine(task, now, language, t)} agent={agentOf(task)} />
        ))}
      </Group>
    </View>
  )
}
