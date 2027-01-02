// The app's icons: one path each, drawn in lines on a square of 24.
import { useEffect, type ReactNode } from 'react'
import { AccessibilityInfo, Animated, Easing, useAnimatedValue } from 'react-native'
import Svg, { Circle, Path } from 'react-native-svg'
import { useLook } from './Look'
import type { Palette } from './theme'

const PATHS = {
  check: 'M5 12.5l4.5 4.5L19 7.5',
  x: 'M6 6l12 12M18 6L6 18',
  left: 'M15 5l-7 7 7 7',
  up: 'M12 19.5V5M6 11l6-6 6 6',
  pc: 'M3 5h18v11.5H3zM9 20.5h6M12 16.5v4',
  phone: 'M7 2.5h10v19H7zM11 18.5h2',
  chat: 'M4 5.5h16v11H10l-4.5 3.5v-3.5H4z',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12M12 9.5a2.5 2.5 0 1 0 .01 0',
  flash: 'M13 3L5 13.5h6L10 21l8-10.5h-6z',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  down: 'M6 9.5l6 6 6-6',
  right: 'M9 5l7 7-7 7',
  search: 'M11 4.5a6.5 6.5 0 1 0 .01 0M16 16l4.5 4.5',
  jobs: 'M4 6h16M4 12h10M4 18h13',
  pause: 'M8.5 6v12M15.5 6v12',
  play: 'M8 5.5v13l10.5-6.5z',
  /** The whole screen. */
  full: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  image: 'M4 5h16v14H4zM4 16l4.5-4.5 4 4 3-3L20 17M15.5 9v.1',
  ask: 'M8.6 9a3.5 3.5 0 1 1 5.1 3.1c-1.1.6-1.7 1.3-1.7 2.6M12 18.6v.1',
  /** A newer version to be had. */
  save: 'M12 4v11M7 10.5l5 5 5-5M5 20h14',
  term: 'M3.5 5h17v14h-17zM7 9.5l3 2.5-3 2.5M12.5 15h4',
  edit: 'M5 19l1-4L16 5l3 3L9 18zM14 7l3 3',
  /** Any other tool of an agent. */
  tool: 'M4 7h16v12.5H4zM8.5 7V4.5h7V7M4 12.5h16',
  gear: 'M12 9a3 3 0 1 0 .01 0M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1',
  plus: 'M12 5v14M5 12h14',
  link: 'M9.5 14.5l5-5M8 11l-2.5 2.5a3.5 3.5 0 0 0 5 5L13 16M11 8l2.5-2.5a3.5 3.5 0 0 1 5 5L16 13',
  sun: 'M12 8a4 4 0 1 0 .01 0M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  files: 'M4 6h6l2 2h8v11H4z',
  more: 'M5.5 12h.1M12 12h.1M18.5 12h.1',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  shield: 'M12 3l7.5 3v5.5c0 4.6-3.1 8-7.5 9.5-4.4-1.5-7.5-4.9-7.5-9.5V6zM9 12l2.2 2.2L15.2 10',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 21h4',
  bot: 'M5 9h14v10H5zM12 9V5.5M9 13.5v1M15 13.5v1M2.5 13v3M21.5 13v3',
  globe: 'M12 3a9 9 0 1 0 .01 0M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  off: 'M3 3l18 18M8.5 15.5a5 5 0 0 1 5.4-1M5.5 12a9.5 9.5 0 0 1 3.4-2.1M12.5 9a9.6 9.6 0 0 1 6 3M2.5 8.5a14 14 0 0 1 3.3-2.2M10 5.1a14.2 14.2 0 0 1 11.5 3.4M12 19h.1'
} as const
export type IconName = keyof typeof PATHS

export function Icon({ name, size = 20, colour = 'strong', width = 1.8, solid }: { name: IconName; size?: number; colour?: keyof Palette; width?: number; solid?: boolean }): ReactNode {
  const { c } = useLook()
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={solid ? c[colour] : 'none'} stroke={c[colour]} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round">
      <Path d={PATHS[name]} />
    </Svg>
  )
}

/** Something is on its way. It stands still where the person asked for less motion. */
export function Ring({ size = 20, colour = 'accent', width = 2.4, still = false }: { size?: number; colour?: keyof Palette; width?: number; still?: boolean }): ReactNode {
  const { c } = useLook()
  const turn = useAnimatedValue(0)
  useEffect(() => {
    if (still) return
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: true }))
    let gone = false
    void AccessibilityInfo.isReduceMotionEnabled().then((less) => gone || less || loop.start())
    return () => {
      gone = true
      loop.stop()
    }
  }, [turn, still])
  return (
    <Animated.View style={{ width: size, height: size, transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }}>
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={c[colour]} strokeWidth={width}>
        <Circle cx={12} cy={12} r={9} strokeOpacity={0.28} />
        <Path d="M12 3a9 9 0 0 1 9 9" strokeLinecap="round" />
      </Svg>
    </Animated.View>
  )
}
