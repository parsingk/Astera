// What came of a press whose card, sheet or screen is gone: at the bottom, and at the top over a conversation and a file, which
// have what is pressed there.
import { usePathname } from 'expo-router'
import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { Platform, Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { answers, NEW, saves, shownAs, starting, toast } from '../client'
import { answerSaid } from '../lib/ask'
import { saveSaid } from '../lib/save'
import { startSaid } from '../lib/start'
import { plain } from '../lib/words'
import { Icon } from './Icon'
import { useSaid } from './Live'
import { useLook } from './Look'
import { Text } from './Text'

/** Over the bar of the tabs. */
const TABS = 64

export function Toast(): ReactNode {
  const { c, t } = useLook()
  const edge = useSafeAreaInsets()
  const high = /^\/(talk|output-file)/.test(usePathname())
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
  useEffect(
    () =>
      saves.on(() => {
        const s = saves.now()
        // Its own screen says it
        if ((s.at !== 'saved' && s.at !== 'failed') || shownAs(s.runtimeId, s.key) !== null) return
        toast.say({ title: s.at === 'saved' ? t(Platform.OS === 'ios' ? 'save.done.ios' : 'save.done') : saveSaid(s.why, s.size, t).title, sub: plain(s.name), good: s.at === 'saved' })
        saves.seen(s.runtimeId, s.key)
      }),
    [t]
  )
  const words = said && [said.title, said.sub].filter(Boolean).join(', ')
  useSaid(words)
  if (!said || words === null) return null
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 16, right: 16, ...(high ? { top: edge.top + 60 } : { bottom: Math.max(edge.bottom, 16) + TABS }) }}>
      <Pressable
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        accessibilityLabel={words}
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
