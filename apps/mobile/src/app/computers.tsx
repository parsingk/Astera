// The paired computers: the one the lists are of with how it fares, and the others to change to.
import { useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import type { ComputerView } from '../../../../packages/mobile-client/src'
import { prefs, stateOf, useChosen, useComputers, useFares, useNetwork } from '../client'
import { isExample } from '../example'
import { goingOn, isGone, maySaid, systemOf, usageBars, wayOf } from '../lib/computer'
import { headLine } from '../lib/link'
import { plain } from '../lib/words'
import { AgentMark } from '../ui/Avatar'
import { IconButton } from '../ui/Button'
import { Down } from '../ui/Down'
import { Icon } from '../ui/Icon'
import { useLook } from '../ui/Look'
import { Meter } from '../ui/Meter'
import { useNow } from '../ui/now'
import { Group, Part, Tile } from '../ui/Row'
import { Screen } from '../ui/Screen'
import { Text } from '../ui/Text'

export default function Computers(): ReactNode {
  const { t } = useLook()
  const router = useRouter()
  const all = useComputers()
  const chosen = useChosen()
  const now = useNow()
  if (!chosen) return <Down />
  const others = all.filter((c) => c !== chosen)
  return (
    <Screen side={16} title={t('computers')} end={<IconButton icon="plus" label={t('computers.add')} onPress={() => router.push('/scan')} />}>
      <Chosen key={chosen.runtimeId} computer={chosen} now={now} />
      {others.length > 0 && (
        <Part title={t('computers.others')}>
          <Group>
            {others.map((c) => (
              <Other key={c.runtimeId} computer={c} now={now} />
            ))}
          </Group>
        </Part>
      )}
    </Screen>
  )
}

/** How its connection stands, in a word or two and a colour. */
function useStands(computer: ComputerView, now: number): { is: 'on' | 'coming' | 'off' | 'example'; said: string } {
  const { t, language } = useLook()
  if (isExample(computer)) return { is: 'example', said: t('example.on') }
  return isGone(computer) ? { is: 'off', said: t('computers.gone') } : headLine(stateOf(computer), computer.jobs, now, language, t)
}
const useWay = (computer: ComputerView): string | null => {
  const { t } = useLook()
  const net = useNetwork()
  return computer.state.at === 'live' && !isExample(computer) ? wayOf(computer.addresses[0], net, t) : null
}

function Chosen({ computer, now }: { computer: ComputerView; now: number }): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  const { is, said } = useStands(computer, now)
  const way = useWay(computer)
  const { load, usage } = useFares(computer)
  const { state } = computer
  const facts: Array<readonly [string, string]> = [
    ...(way === null ? [] : [[t('computer.way'), way] as const]),
    [t('computer.may'), maySaid(computer.grant, t)],
    ...(computer.jobs.value === null ? [] : [[t('computer.going'), t('computer.jobs', { n: goingOn(computer.jobs.value, now) })] as const]),
    ...(state.at === 'live' && !isExample(computer) ? [['Astera', systemOf(state.ready)] as const] : [])
  ]
  const loads = load ? ([['load.cpu', load.cpu], ['load.memory', load.memory], ['load.disk', load.disk]] as const).flatMap(([k, v]) => (v === null ? [] : [[k, v] as const])) : []
  return (
    <View style={{ borderRadius: 20, borderWidth: 1.5, borderColor: c.accent, backgroundColor: c.card, overflow: 'hidden' }}>
      <Pressable accessibilityRole="button" accessibilityState={{ selected: true }} accessibilityLabel={`${plain(computer.name)}, ${said}`} onPress={() => router.dismissAll()} style={({ pressed }) => ({ padding: 16.5, paddingBottom: 14, flexDirection: 'row', alignItems: 'center', gap: 12, opacity: pressed ? 0.6 : 1 })}>
        <View style={{ width: 44, height: 44, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: c.accentSoft }}>
          <Icon name="pc" size={24} colour="accent" />
        </View>
        <View style={{ flex: 1 }}>
          <Text as="name" numberOfLines={1} style={{ fontSize: 18, lineHeight: 24, fontWeight: '700' }}>{plain(computer.name)}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            {is === 'on' && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.good }} />}
            <Text as="sub" colour={is === 'off' ? 'warn' : 'dim'} style={{ flexShrink: 1 }}>{said}</Text>
          </View>
        </View>
        <Icon name="check" size={22} colour="accent" width={2.6} />
      </Pressable>
      <View style={{ paddingHorizontal: 16.5, paddingBottom: 4, gap: 14 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 10 }}>
          {facts.map(([what, fact]) => (
            <View key={what} accessible style={{ width: '50%', paddingRight: 12 }}>
              <Text as="small" style={{ fontSize: 12, lineHeight: 17 }}>{what}</Text>
              <Text as="sub" colour="text">{fact}</Text>
            </View>
          ))}
        </View>
        {loads.length > 0 && (
          <View style={{ gap: 8 }}>
            {loads.map(([k, v]) => (
              <Meter key={k} label={t(k)} percent={v} />
            ))}
          </View>
        )}
        <View>
          {(usage ?? []).map((a) => {
            const bars = usageBars(a, t)
            return (
              <View key={a.id} style={{ paddingVertical: 14, gap: 8, borderTopWidth: 1, borderColor: c.line }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <AgentMark kind={a.provider} size={16} />
                  <Text as="name" numberOfLines={1} style={{ flexShrink: 1, fontSize: 15, fontWeight: '500' }}>{plain(a.name)}</Text>
                </View>
                {bars.length > 0 ? (
                  <View style={{ gap: 6 }}>
                    {bars.map((b) => (
                      <Meter key={b.label} {...b} />
                    ))}
                  </View>
                ) : (
                  <Text as="small">{t('usage.unknown')}</Text>
                )}
              </View>
            )
          })}
        </View>
      </View>
    </View>
  )
}

function Other({ computer, now }: { computer: ComputerView; now: number }): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  const { is, said } = useStands(computer, now)
  const way = useWay(computer)
  const jobs = computer.jobs.value
  const first = way === null ? said : `${t('diagnose.connected')}, ${way}`
  const second = isGone(computer) ? '' : [jobs && t('computer.jobs', { n: goingOn(jobs, now) }), maySaid(computer.grant, t)].filter(Boolean).join(', ')
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[plain(computer.name), first, second].filter(Boolean).join(', ')}
      onPress={() => {
        prefs.set({ computer: computer.runtimeId })
        router.dismissAll()
      }}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 66, paddingHorizontal: 16, paddingVertical: 13, backgroundColor: pressed ? c.fill : undefined })}
    >
      <Tile icon="pc" />
      <View style={{ flex: 1, gap: 2 }}>
        <Text as="name" numberOfLines={1}>{plain(computer.name)}</Text>
        {way === null ? (
          <Text as="sub" colour={is === 'off' ? 'warn' : 'dim'}>{said}</Text>
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            <Text as="sub" colour="good">{t('diagnose.connected')}</Text>
            <Text as="sub">{`, ${way}`}</Text>
          </View>
        )}
        {second !== '' && <Text as="small">{second}</Text>}
      </View>
    </Pressable>
  )
}
