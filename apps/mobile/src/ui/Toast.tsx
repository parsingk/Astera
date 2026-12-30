// What came of an answer whose card or sheet is gone: at the bottom, and over the conversation at the top, where nothing is
// written.
import { usePathname } from 'expo-router'
import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { answers, NEW, shownAs, starting, toast } from '../client'
import { answerSaid } from '../lib/ask'
import { startSaid } from '../lib/start'
import { Icon } from './Icon'
import { useLook } from './Look'
import { Text } from './Text'

/** Over the bar of the tabs. */
const TABS = 64

export function Toast(): ReactNode {
  const { c, t } = useLook()
  const edge = useSafeAreaInsets()
  const high = usePathname().startsWith('/talk')
  const said = useSyncExternalStore(toast.on, toast.now)
  useEffect(
    () =>
      answers.onEnd((runtimeId, a) => {
        const { at, title, sub } = answerSaid(a.end!, a.did, t)
        const where = shownAs(runtimeId, a.key)
        // A sheet says it itself, and so does a card that can be answered again
        if (at === 'done' || where === null || (at === 'over' && where === 'card')) toast.say({ title, sub, good: at === 'done' })
      }),
    [t]
  )
  useEffect(
    () =>
      starting.onEnd((runtimeId, s, end, place) => {
        // Its sheet says what it can be tried again after, and goes to what began
        if (shownAs(runtimeId, NEW) !== null && end.at !== 'lost' && (end.at !== 'done' || place)) return
        toast.say(startSaid(end, s.what, t) ?? { title: t(s.what === 'job' ? 'start.did.job' : 'start.did'), good: true })
      }),
    [t]
  )
  if (!said) return null
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 16, right: 16, ...(high ? { top: edge.top + 60 } : { bottom: Math.max(edge.bottom, 16) + TABS }) }}>
      <Pressable
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        accessibilityLabel={[said.title, said.sub].filter(Boolean).join(', ')}
        onPress={toast.drop}
        style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 13, borderRadius: 16, backgroundColor: c.strong, elevation: 8, shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 15, shadowOffset: { width: 0, height: 8 } }}
      >
        <Icon name={said.good ? 'check' : 'ask'} size={20} width={2.6} colour="ground" />
        <View style={{ flex: 1 }}>
          <Text as="name" colour="ground">{said.title}</Text>
          {said.sub !== undefined && <Text as="small" colour="ground">{said.sub}</Text>}
        </View>
      </Pressable>
    </View>
  )
}
