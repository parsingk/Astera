// How much of something is used up.
import type { ReactNode } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { NEARLY_FULL } from '../lib/computer'
import { useLook } from './Look'
import { Text } from './Text'

export function Meter({ label, percent }: { label: string; percent: number }): ReactNode {
  const { c } = useLook()
  const { fontScale } = useWindowDimensions()
  return (
    <View accessible accessibilityLabel={`${label} ${percent}%`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      {/* The bars of a card begin at one place; a label that needs more has it */}
      <Text as="small" numberOfLines={1} style={{ minWidth: 52 * fontScale, lineHeight: 18 }}>{label}</Text>
      <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: c.fill }}>
        <View style={{ width: `${percent}%`, height: 6, borderRadius: 3, backgroundColor: percent >= NEARLY_FULL ? c.warn : c.accent }} />
      </View>
      <Text as="small" colour="text" numberOfLines={1} style={{ minWidth: 40 * fontScale, lineHeight: 18, textAlign: 'right' }}>{`${percent}%`}</Text>
    </View>
  )
}
