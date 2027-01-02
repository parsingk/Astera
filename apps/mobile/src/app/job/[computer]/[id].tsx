// One Job: what it is for, how far it is, and each of its Tasks.
import { useIsFocused, useLocalSearchParams, useRouter } from 'expo-router'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import type { ComputerView, JobDetail, TaskRow } from '../../../../../../packages/mobile-client/src'
import { useComputer, useJob, useTalk } from '../../../client'
import { canAnswer } from '../../../lib/ask'
import { isGone } from '../../../lib/computer'
import { isMissing, jobAct, jobLine, taskLine } from '../../../lib/jobs'
import { opens } from '../../../lib/result'
import { ago } from '../../../lib/time'
import { activity, type ToolsSaid } from '../../../lib/talk'
import { plain } from '../../../lib/words'
import { useSeeing } from '../../../notices'
import { AskSheet, type Asking } from '../../../ui/Ask'
import { Avatar } from '../../../ui/Avatar'
import { Down } from '../../../ui/Down'
import { Icon } from '../../../ui/Icon'
import { LineRow } from '../../../ui/LineRow'
import { LinkNote, useNotice } from '../../../ui/LinkNote'
import { Long } from '../../../ui/Long'
import { useLook } from '../../../ui/Look'
import { Note } from '../../../ui/Note'
import { useNow } from '../../../ui/now'
import { PauseJob } from '../../../ui/PauseJob'
import { useRefresh } from '../../../ui/refresh'
import { Revoked } from '../../../ui/Revoked'
import { Badge, Group } from '../../../ui/Row'
import { Screen } from '../../../ui/Screen'
import { Skeleton } from '../../../ui/Skeleton'
import { Strip } from '../../../ui/Strip'
import { Text, useLarge } from '../../../ui/Text'
import type { Key } from '../../../words'

export default function Job(): ReactNode {
  const { computer: runtimeId, id } = useLocalSearchParams<{ computer: string; id: string }>()
  const computer = useComputer(runtimeId)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <JobOf key={`${runtimeId} ${id}`} computer={computer} id={id} />
}

function JobOf({ computer, id }: { computer: ComputerView; id: string }): ReactNode {
  const { c, t, language } = useLook()
  const now = useNow()
  const large = useLarge()
  const read = useJob(computer, id)
  useSeeing(computer.runtimeId, 'job', id)
  const pull = useRefresh(computer, read)
  const note = useNotice(computer)
  // Its row, until it was read and where it cannot be
  const row = computer.jobs.value?.find((j) => j.id === id)
  const job: JobDetail | undefined = read?.value ?? (row && { ...row, about: '', tasks: null })
  if (!job && !isMissing(read))
    return (
      <Screen side={16}>
        <LinkNote computer={computer} />
        {note === null && <Skeleton label={t('jobs.reading')} />}
      </Screen>
    )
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
  const paused = job.outcome === 'paused'
  const act = names ? null : jobAct(job, computer.may)
  const at = (line.mark === 'run' && count) || paused ? '' : line.mark === 'ask' ? t('mark.ask') : line.said
  return (
    <Screen side={20} refreshControl={pull} foot={act ? <PauseJob computer={computer} job={job} act={act} /> : undefined}>
      <View style={{ gap: 10 }}>
        <Text as="title">{line.title}</Text>
        {job.about !== '' && (
          <View>
            <Long lines={5} text={job.about} style={{ fontSize: 16, lineHeight: 25 }} />
          </View>
        )}
        <View accessible accessibilityLabel={[at || t(`mark.${line.mark}` as Key), count && t('job.count.said', { done: job.done, total: job.total }), plain(computer.name), project].filter(Boolean).join(', ')} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 6 }}>
          <Strip done={job.done} total={job.total} going={line.mark === 'run' && job.now !== undefined} />
          <Text as="sub">{[at, count].filter(Boolean).join(', ')}</Text>
          <Text as="sub" numberOfLines={1} style={{ marginLeft: large ? 0 : 'auto', flexShrink: 1 }}>{[plain(computer.name), project && plain(project)].filter(Boolean).join(', ')}</Text>
        </View>
      </View>
      <LinkNote computer={computer} />
      {paused && (
        <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 14, paddingHorizontal: 16, borderRadius: 16, backgroundColor: c.card }}>
          <Icon name="pause" size={20} colour="dim" width={2.2} />
          <Text as="name" style={{ flex: 1 }}>{t('job.paused')}</Text>
          {job.pausedAt !== undefined && <Text as="small">{ago(job.pausedAt, now, language, t)}</Text>}
        </View>
      )}
      {names && <Note icon="lock" ink="dim" title={t('job.names')} sub={t('job.names.sub')} />}
      {job.tasks && job.tasks.length === 0 && <Text colour="dim">{t('job.noTasks')}</Text>}
      {job.tasks && job.tasks.length > 0 && (names ? <Names tasks={job.tasks} paused={paused} now={now} /> : <Tasks computer={computer} paused={paused} job={job.title} tasks={job.tasks} place={project} now={now} still={computer.state.at !== 'live'} />)}
    </Screen>
  )
}

const agentOf = (task: TaskRow): { name: string; mark?: string } | null => (task.agent === undefined ? null : { name: task.agent, mark: task.mark })

function Tasks({ computer, job, paused, tasks, place, now, still }: { computer: ComputerView; job: string; paused: boolean; tasks: readonly TaskRow[]; place?: string; now: number; still: boolean }): ReactNode {
  const { c, t, language } = useLook()
  const router = useRouter()
  const [asking, setAsking] = useState<Asking | null>(null)
  const close = useCallback(() => setAsking(null), [])
  return (
    <View>
      {tasks.map((task, i) => {
        const line = taskLine(task, now, language, t, paused)
        const going = line.mark === 'run' || line.mark === 'ask'
        const last = i === tasks.length - 1
        const { asks } = task
        const open = opens(task, computer.grant.namesOnly)
        return (
          <View key={task.id} style={{ flexDirection: 'row', gap: 14 }}>
            <View style={{ width: 44, alignItems: 'center' }}>
              <Avatar agent={agentOf(task)} mark={line.mark} on="ground" still={still} />
              {!last && <View style={{ flex: 1, width: 2, marginTop: 12, marginBottom: 6, borderRadius: 1, backgroundColor: c.line }} />}
            </View>
            <View style={going ? { flex: 1, marginBottom: last ? 0 : 22, borderRadius: 18, backgroundColor: c.card, overflow: 'hidden' } : { flex: 1, paddingBottom: last ? 0 : 24, minHeight: 44 }}>
              <Pressable
                accessible
                accessibilityRole={open ? 'button' : 'text'}
                accessibilityLabel={[line.title, line.said, line.code, line.more, line.when].filter(Boolean).join(', ')}
                disabled={!open}
                onPress={() => router.push({ pathname: '/task/[computer]/[id]', params: { computer: computer.runtimeId, id: task.id, title: line.title, ...(tasks.length > 1 ? { job } : {}) } })}
                style={({ pressed }) => [going ? { padding: 16, paddingTop: 14, gap: 6 } : { minHeight: 44 }, pressed && { opacity: 0.6 }]}
              >
                <View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text as="name" style={{ flex: 1 }}>{line.title}</Text>
                    {open && <Icon name="right" size={18} colour="dim" />}
                  </View>
                  <Text as="sub" colour={line.mark === 'run' ? 'accent' : line.mark === 'ask' ? 'warn' : line.mark === 'fail' ? 'bad' : 'dim'} style={going && { fontWeight: '500' }}>{line.said}</Text>
                </View>
                {line.code !== undefined && <Text as="small" mono colour="text">{line.code}</Text>}
                {(line.more !== undefined || (going && line.when !== '')) && <Text as="small">{[line.more, line.when].filter(Boolean).join(', ')}</Text>}
              </Pressable>
              {going && asks && canAnswer(computer, asks) && <Go label={t('ask.answer')} onPress={() => setAsking({ asks, needs: task.needs, name: line.title, agent: agentOf(task), place, session: task.sessionId })} />}
              {going && task.sessionId !== undefined && <Doing key={task.sessionId} computer={computer} session={task.sessionId} job={job} />}
            </View>
          </View>
        )
      })}
      {asking && <AskSheet computer={computer} asking={asking} onClose={close} />}
    </View>
  )
}

/** A way from a Task, at the bottom of its card. */
function Go({ label, onPress }: { label: string; onPress(): void }): ReactNode {
  const { c } = useLook()
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ minHeight: 48, marginHorizontal: 16, flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderColor: c.line, opacity: pressed ? 0.6 : 1 })}>
      <Text as="name" colour="accent" style={{ flex: 1, fontSize: 15 }}>{label}</Text>
      <Icon name="right" size={18} colour="accent" width={2} />
    </Pressable>
  )
}

/** What its agent did last, and the way to all of it. */
function Doing({ computer, session, job }: { computer: ComputerView; session: string; job: string }): ReactNode {
  const { t } = useLook()
  const router = useRouter()
  const { view } = useTalk(computer, session, useIsFocused())
  const [did, setDid] = useState<ToolsSaid[]>([])
  useEffect(() => {
    if (view?.value) setDid(activity(view.value.turns, t))
  }, [view, t])
  return (
    <View>
      {did.length > 0 && (
        <View style={{ gap: 9, paddingHorizontal: 16, paddingBottom: 14 }}>
          {did.map((x, i) => (
            <View key={i} accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Icon name={x.icon} size={16} colour="dim" />
              <Text as="small" mono={x.code} colour="text" numberOfLines={1} style={{ flex: 1 }}>{x.text}</Text>
            </View>
          ))}
        </View>
      )}
      <Go label={t('talk.open')} onPress={() => router.push({ pathname: '/talk/[computer]/[id]', params: { computer: computer.runtimeId, id: session, job } })} />
    </View>
  )
}

function Names({ tasks, paused, now }: { tasks: readonly TaskRow[]; paused: boolean; now: number }): ReactNode {
  const { t, language } = useLook()
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 4 }}>
        <Text as="section">{t('job.tasks')}</Text>
        <Text as="section" colour="dim" style={{ fontWeight: '400' }}>{String(tasks.length)}</Text>
      </View>
      <Group inset={70}>
        {tasks.map((task) => (
          <LineRow key={task.id} line={taskLine(task, now, language, t, paused)} agent={agentOf(task)} />
        ))}
      </Group>
    </View>
  )
}
