// What happened on the computer, by its days.
import { Redirect } from 'expo-router'
import { useMemo, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import type { ComputerView } from '../../../../../packages/mobile-client/src'
import { useChosen } from '../../client'
import { activityDays, activityLine, agentOfRow } from '../../lib/activity'
import { isComing } from '../../lib/link'
import { LineRow } from '../../ui/LineRow'
import { useLook } from '../../ui/Look'
import { useOpen } from '../../ui/News'
import { useNow } from '../../ui/now'
import { Badge } from '../../ui/Row'
import { Sections } from '../../ui/Sections'
import { Text } from '../../ui/Text'

export default function Activity(): ReactNode {
  const computer = useChosen()
  return computer ? <ActivityOf key={computer.runtimeId} computer={computer} /> : <Redirect href="/" />
}

function ActivityOf({ computer }: { computer: ComputerView }): ReactNode {
  const { t, language } = useLook()
  const now = useNow()
  const open = useOpen()
  const { activity, unread } = computer
  const older = activity.problem?.say === 'older-astera'
  const sections = useMemo(() => activityDays(activity.value ?? [], now, language, t).map(({ title, data }) => ({ key: title, title, data })), [activity, now, language, t])
  return (
    <Sections
      computer={computer}
      // What cannot be read there is not on its way
      list={older ? { ...activity, value: activity.value ?? [] } : activity}
      now={now}
      title={t('tab.activity')}
      start={false}
      count={false}
      end={
        // Its place is kept: the list stays where it is once all is read
        <View style={{ minHeight: 44 }}>
          {unread.size > 0 && (
            <Pressable accessibilityRole="button" onPress={() => computer.seen('all')} style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: 4, opacity: pressed ? 0.6 : 1 })}>
              <Text colour="accent" style={{ fontWeight: '500' }}>{t('activity.read')}</Text>
            </Pressable>
          )}
        </View>
      }
      sections={sections}
      empty={older ? <Nothing title={t('note.computer-older')} sub={t('failed.computer-older.sub')} icon="pc" /> : <Nothing title={t('activity.empty')} sub={t('activity.empty.sub')} icon="bell" />}
      row={(r) => <LineRow line={activityLine(r, now, language, t)} agent={agentOfRow(r)} still={!isComing(computer.state) && computer.state.at !== 'live'} even fresh={unread.has(r.id)} onPress={() => open(computer, r)} />}
    />
  )
}

function Nothing({ icon, title, sub }: { icon: 'bell' | 'pc'; title: string; sub: string }): ReactNode {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingTop: 40, paddingBottom: 120 }}>
      <Badge icon={icon} ground="card" ink="dim" />
      <View style={{ gap: 6 }}>
        <Text as="sheet" center style={{ fontSize: 20, lineHeight: 27 }}>{title}</Text>
        <Text center colour="dim">{sub}</Text>
      </View>
    </View>
  )
}
