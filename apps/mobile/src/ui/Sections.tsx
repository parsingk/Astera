// A tab of the app: the computer, how its connection stands, and a list of it by sections.
import type { ReactElement, ReactNode } from 'react'
import { SectionList, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ComputerView, View as Read } from '../../../../packages/mobile-client/src'
import { isExample } from '../example'
import { ExampleNote } from './ExampleNote'
import { Head } from './Head'
import { CardPart } from './LineRow'
import { LinkNote, useNotice } from './LinkNote'
import { useLook } from './Look'
import { useRefresh } from './refresh'
import { Skeleton } from './Skeleton'
import { Text } from './Text'

export interface Section<T> {
  key: string
  title: string
  /** What is in it waits for the person. */
  warn?: boolean
  data: T[]
}

export function Sections<T extends { id: string }>({ computer, list, now, title, end, start = true, count = true, sections, empty, row }: {
  computer: ComputerView
  list: Read<unknown>
  now: number
  title: string
  /** At the end of the title's line. */
  end?: ReactNode
  /** Something can be started from here. */
  start?: boolean
  /** A section says how many are in it. */
  count?: boolean
  sections: Section<T>[]
  empty: ReactElement
  row(item: T, warn: boolean): ReactNode
}): ReactNode {
  const { t } = useLook()
  const edge = useSafeAreaInsets()
  const note = useNotice(computer)
  const pull = useRefresh(computer, list)
  return (
    <View style={{ flex: 1, paddingTop: edge.top }}>
      <Head computer={computer} list={list} now={now} start={start} />
      <SectionList
        sections={sections}
        keyExtractor={(x) => x.id}
        refreshControl={pull}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 24 }}
        ListHeaderComponent={
          <View style={{ gap: 20 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Text as="page" style={{ flex: 1 }}>{title}</Text>
              {end}
            </View>
            {isExample(computer) ? <ExampleNote /> : <LinkNote computer={computer} />}
            {list.value === null && note === null && <Skeleton label={t('jobs.reading')} />}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <View accessible accessibilityRole="header" style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, paddingHorizontal: 4, paddingTop: 22, paddingBottom: 10 }}>
            <Text as="section">{section.title}</Text>
            {count && <Text as="section" colour="dim" style={{ fontWeight: '400' }}>{String(section.data.length)}</Text>}
          </View>
        )}
        renderItem={({ item, index, section }) => (
          <CardPart first={index === 0} last={index === section.data.length - 1} warn={section.warn}>
            {row(item, section.warn === true)}
          </CardPart>
        )}
        ListEmptyComponent={list.value === null ? undefined : empty}
      />
    </View>
  )
}

export function Empty({ title, sub }: { title: string; sub: string }): ReactNode {
  const { c } = useLook()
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
        <Text as="sheet" center style={{ fontSize: 20, lineHeight: 27 }}>{title}</Text>
        <Text center colour="dim">{sub}</Text>
      </View>
    </View>
  )
}
