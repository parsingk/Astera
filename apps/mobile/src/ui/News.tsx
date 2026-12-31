// What just happened, at the top of whatever screen is up, and what was asked, over it.
import { useRouter } from 'expo-router'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AccessibilityInfo, Animated, PanResponder, Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ActivityRow, ComputerView } from '../../../../packages/mobile-client/src'
import { client, useComputer } from '../client'
import { activityLine, agentOfRow, openOf } from '../lib/activity'
import type { Card } from '../lib/notices'
import { ask, cards, useAsked, useCard } from '../notices'
import { AskSheet } from './Ask'
import { Avatar } from './Avatar'
import { Icon } from './Icon'
import { useSaid } from './Live'
import { useLook } from './Look'
import { Text } from './Text'

/** What a press on a row does, wherever it is pressed. False where it is asked here, over this screen. */
export function useOpen(): (computer: ComputerView, row: ActivityRow, as?: 'push' | 'replace') => boolean {
  const { t } = useLook()
  const router = useRouter()
  return useCallback(
    (computer, row, as = 'push') => {
      computer.seen([row.id])
      const it = openOf(row, computer, t)
      if ('to' in it) router[as](it.to)
      else ask({ runtimeId: computer.runtimeId, asking: it.ask })
      return 'to' in it
    },
    [router, t]
  )
}

export function News(): ReactNode {
  const card = useCard()
  const asked = useAsked()
  const computer = useComputer(asked?.runtimeId ?? '')
  const close = useCallback(() => ask(null), [])
  return (
    <>
      {card && <CardView key={`${card.key} ${card.row.id}`} card={card} />}
      {asked && computer && <AskSheet computer={computer} asking={asked.asking} onClose={close} />}
    </>
  )
}

/** A push of this much, or this fast, was meant. */
const AWAY = { by: 24, speed: 0.4 }

function CardView({ card }: { card: Card }): ReactNode {
  const { c, t, language } = useLook()
  const edge = useSafeAreaInsets()
  const open = useOpen()
  const [y] = useState(() => new Animated.Value(-120))
  const [now] = useState(Date.now)
  const line = activityLine(card.row, now, language, t)
  const said = [line.title, line.said].join(', ')
  useSaid(said)
  useEffect(() => {
    let gone = false
    void AccessibilityInfo.isReduceMotionEnabled().then((less) => {
      if (gone) return
      if (less) y.setValue(0)
      else Animated.timing(y, { toValue: 0, duration: 220, useNativeDriver: true }).start()
    })
    return () => void (gone = true)
  }, [y])
  const drag = useMemo(
    () =>
      PanResponder.create({
        // A press stays a press
        onMoveShouldSetPanResponder: (_e, { dy }) => dy < -6,
        onPanResponderMove: (_e, { dy }) => y.setValue(Math.min(0, dy)),
        onPanResponderRelease: (_e, { dy, vy }) => {
          if (dy < -AWAY.by || vy < -AWAY.speed) cards.drop()
          else Animated.timing(y, { toValue: 0, duration: 120, useNativeDriver: true }).start()
        },
        onPanResponderTerminate: () => y.setValue(0)
      }),
    [y]
  )
  return (
    <Animated.View {...drag.panHandlers} style={{ position: 'absolute', left: 12, right: 12, top: edge.top + 8, transform: [{ translateY: y }] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLiveRegion="polite"
        accessibilityLabel={said}
        accessibilityActions={[{ name: 'dismiss', label: t('close') }]}
        onAccessibilityAction={() => cards.drop()}
        onPress={() => {
          cards.drop()
          const computer = client.computers().find((x) => x.runtimeId === card.runtimeId)
          if (computer) open(computer, card.row)
        }}
        style={({ pressed }) => ({
          flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 66, paddingVertical: 12, paddingLeft: 12, paddingRight: 16, borderRadius: 20, borderWidth: 1, borderColor: c.line, backgroundColor: pressed ? c.fill : c.sheet,
          elevation: 12, shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }
        })}
      >
        <Avatar agent={agentOfRow(card.row)} mark={line.mark} on="sheet" still />
        <View style={{ flex: 1 }}>
          <Text as="name" numberOfLines={1}>{line.title}</Text>
          <Text as="sub" numberOfLines={2} colour={line.mark === 'ask' ? 'warn' : 'dim'} style={line.mark === 'ask' && { fontWeight: '600' }}>{line.said}</Text>
        </View>
        <Icon name="right" size={18} colour="dim" />
      </Pressable>
    </Animated.View>
  )
}
