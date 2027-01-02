// How many of a Job's Tasks are done, as bars: one for each, and one alone where there are too many to tell apart.
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { useLook } from './Look'

const MOST = 8

export function Strip({ done, total, going }: { done: number; total: number; /** One is worked on. */ going: boolean }): ReactNode {
  const { c } = useLook()
  if (total < 1) return null
  const few = total <= MOST
  const colour = (i: number): string => (i < done ? c.good : going && i === done ? c.accent : c.wait)
  return (
    <View accessible={false} style={{ flexDirection: 'row', gap: few ? 3 : 0, width: few ? total * 22 : 120, borderRadius: 2, overflow: 'hidden' }}>
      {few
        ? Array.from({ length: total }, (_, i) => <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: colour(i) }} />)
        : [<View key="done" style={{ flex: Math.min(done, total), height: 4, backgroundColor: c.good }} />, <View key="left" style={{ flex: Math.max(0, total - done), height: 4, backgroundColor: c.wait }} />]}
    </View>
  )
}
