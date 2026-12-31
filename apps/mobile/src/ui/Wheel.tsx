// A few of a long list at a time, turned until the one that is meant is in the middle.
import { useEffect, useMemo, useRef, type ComponentRef, type ReactNode } from 'react'
import { ScrollView, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { nearest } from '../lib/wheel'
import { useLook } from './Look'
import { Text } from './Text'

const ROW = 42
/** Seen over and under the middle one. */
const ROUND = 2
const FAINT = [1, 0.75, 0.4] as const

export function Wheel({ label, all, at, disabled, onTurn }: { label: string; all: readonly string[]; at: number; disabled?: boolean; onTurn(at: number): void }): ReactNode {
  const { c } = useLook()
  const list = useRef<ComponentRef<typeof ScrollView>>(null)
  /** Where it was turned to last: it is moved by hand only from what somebody else chose. */
  const turned = useRef(at)
  const start = useMemo(() => ({ x: 0, y: turned.current * ROW }), [])
  useEffect(() => {
    if (turned.current === at) return
    turned.current = at
    list.current?.scrollTo({ y: at * ROW, animated: false })
  }, [at])
  const turn = (to: number): void => {
    if (to === turned.current) return
    turned.current = to
    onTurn(to)
  }
  const ends = (e: NativeSyntheticEvent<NativeScrollEvent>): void => turn(nearest(e.nativeEvent.contentOffset.y, ROW, all.length))
  return (
    <View style={{ flex: 1, gap: 8, alignItems: 'center', opacity: disabled ? 0.45 : 1 }}>
      <Text as="sub" importantForAccessibility="no" accessibilityElementsHidden>{label}</Text>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ text: all[at] }}
        accessibilityState={{ disabled }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) => {
          const to = at + (nativeEvent.actionName === 'increment' ? 1 : -1)
          if (disabled || to < 0 || to >= all.length) return
          turn(to)
          list.current?.scrollTo({ y: to * ROW, animated: false })
        }}
        style={{ width: '100%', height: ROW * (2 * ROUND + 1), borderRadius: 16, overflow: 'hidden', backgroundColor: c.ground }}
      >
        <View style={{ position: 'absolute', left: 0, right: 0, top: ROW * ROUND, height: ROW, backgroundColor: c.fill }} />
        <ScrollView
          ref={list}
          // The sheet it is on scrolls too
          nestedScrollEnabled
          scrollEnabled={!disabled}
          showsVerticalScrollIndicator={false}
          overScrollMode="never"
          snapToInterval={ROW}
          decelerationRate="fast"
          contentOffset={start}
          contentContainerStyle={{ paddingVertical: ROW * ROUND }}
          onMomentumScrollEnd={ends}
          onScrollEndDrag={ends}
          importantForAccessibility="no-hide-descendants"
        >
          {all.map((said, i) => (
            <View key={said} style={{ height: ROW, alignItems: 'center', justifyContent: 'center' }}>
              <Text maxFontSizeMultiplier={1.4} numberOfLines={1} colour={i === at ? 'strong' : 'dim'} style={{ fontSize: i === at ? 17 : 15, fontWeight: i === at ? '600' : '400', opacity: FAINT[Math.min(ROUND, Math.abs(i - at))] }}>{said}</Text>
            </View>
          ))}
        </ScrollView>
      </View>
    </View>
  )
}
