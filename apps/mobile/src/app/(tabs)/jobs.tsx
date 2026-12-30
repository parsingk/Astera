// What goes on on the computer: what waits for the person first.
import { Redirect } from 'expo-router'
import { useMemo, type ReactNode } from 'react'
import { SectionList, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ComputerView } from '../../../../../packages/mobile-client/src'
import { stateOf, useChosen, useNetwork } from '../../client'
import { jobSections, SECTIONS } from '../../lib/jobs'
import { notice } from '../../lib/link'
import { Head } from '../../ui/Head'
import { JobRow } from '../../ui/JobRow'
import { CardPart } from '../../ui/LineRow'
import { useLook } from '../../ui/Look'
import { Note } from '../../ui/Note'
import { useNow } from '../../ui/now'
import { useRefresh } from '../../ui/refresh'
import { Skeleton } from '../../ui/Skeleton'
import { Text } from '../../ui/Text'

export default function Jobs(): ReactNode {
  const computer = useChosen()
  return computer ? <JobsOf key={computer.runtimeId} computer={computer} /> : <Redirect href="/" />
}

function JobsOf({ computer }: { computer: ComputerView }): ReactNode {
  const { t } = useLook()
  const edge = useSafeAreaInsets()
  const now = useNow()
  const note = notice(stateOf(computer), useNetwork())
  const { jobs } = computer
  const pull = useRefresh(computer, jobs)
  const projects = useMemo(() => new Map(computer.projects.value?.map((p) => [p.id, p.name])), [computer.projects])
  const sections = useMemo(() => {
    const s = jobSections(jobs.value ?? [], now)
    return SECTIONS.flatMap((key) => (s[key].length > 0 ? [{ key, data: s[key] }] : []))
  }, [jobs, now])
  const live = computer.state.at === 'live'
  return (
    <View style={{ flex: 1, paddingTop: edge.top }}>
      <Head computer={computer} list={jobs} now={now} />
      <SectionList
        sections={sections}
        keyExtractor={(j) => j.id}
        refreshControl={pull}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 24 }}
        ListHeaderComponent={
          <View style={{ gap: 20 }}>
            <Text as="page">{t('tab.jobs')}</Text>
            {note && <Note icon={note.icon} title={t(note.title)} sub={t(note.sub)} button={note.action && { label: t('note.retry'), onPress: computer.refresh }} />}
            {jobs.value === null && note === null && <Skeleton label={t('jobs.reading')} />}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <View accessible style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, paddingHorizontal: 4, paddingTop: 22, paddingBottom: 10 }}>
            <Text as="section">{t(`jobs.${section.key}`)}</Text>
            <Text as="section" colour="dim" style={{ fontWeight: '400' }}>{String(section.data.length)}</Text>
          </View>
        )}
        renderItem={({ item, index, section }) => {
          const warn = section.key === 'waiting'
          return (
            <CardPart first={index === 0} last={index === section.data.length - 1} warn={warn}>
              <JobRow computer={computer.runtimeId} job={item} place={item.projectId && projects.get(item.projectId)} now={now} still={!live} warn={warn} />
            </CardPart>
          )
        }}
        ListEmptyComponent={jobs.value === null ? undefined : <Empty />}
      />
    </View>
  )
}

function Empty(): ReactNode {
  const { c, t } = useLook()
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20, paddingVertical: 40 }}>
      <View style={{ width: 220, gap: 8 }}>
        {([[22, 0.5, 70], [8, 0.8, 96], [0, 1, 112]] as const).map(([inset, opacity, width]) => (
          <View key={inset} style={{ height: 46, marginHorizontal: inset, borderRadius: 14, backgroundColor: c.card, opacity, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12 }}>
            <View style={{ width: 24, height: 24, borderRadius: 8, backgroundColor: c.fill }} />
            <View style={{ width, height: 7, borderRadius: 4, backgroundColor: c.fill }} />
          </View>
        ))}
      </View>
      <View style={{ gap: 6 }}>
        <Text as="sheet" center style={{ fontSize: 20, lineHeight: 27 }}>{t('jobs.empty')}</Text>
        <Text center colour="dim">{t('jobs.empty.sub')}</Text>
      </View>
    </View>
  )
}
