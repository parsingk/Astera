// The sky of the first screen, as the logo has it: always the same one, and only where the ground is dark.
import type { ReactNode } from 'react'
import { useWindowDimensions } from 'react-native'
import Svg, { Circle, Ellipse } from 'react-native-svg'
import { useLook } from './Look'

/** Spread evenly without a pattern to see: each by a turn of the golden ratio from the last. */
const STARS = Array.from({ length: 46 }, (_, i) => ({ x: (i * 0.618034) % 1, y: (i * 0.754878) % 1, r: [0.7, 0.9, 1.2, 1.6][i % 4], light: [0.25, 0.4, 0.6, 0.85][(i * 7) % 4] }))

/** The ground of the first screen where the stars are. */
export const SKY = '#0b0b16'

export function Stars(): ReactNode {
  const { mode } = useLook()
  const { width } = useWindowDimensions()
  if (mode === 'light') return null
  const height = width * 1.44
  const [cx, cy] = [width / 2, height * 0.47]
  return (
    <Svg width={width} height={height} fill="none" style={{ position: 'absolute' }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      {STARS.map((s, i) => (
        <Circle key={i} cx={s.x * width} cy={s.y * height} r={s.r} fill="#cfd6ff" opacity={s.light} />
      ))}
      <Ellipse cx={cx} cy={cy} rx={width * 0.595} ry={width * 0.16} rotation={-18} originX={cx} originY={cy} stroke="#6f6be0" strokeOpacity={0.5} strokeWidth={1.2} />
      <Ellipse cx={cx} cy={cy} rx={width * 0.77} ry={width * 0.246} rotation={-18} originX={cx} originY={cy} stroke="#4a86e8" strokeOpacity={0.22} />
    </Svg>
  )
}
