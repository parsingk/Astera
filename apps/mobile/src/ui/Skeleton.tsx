// The shape of a list that is on its way.
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { useLook } from './Look'

export function Skeleton({ label }: { label: string }): ReactNode {
  const { c } = useLook()
  const bar = (width: number, height = 12): ReactNode => <View style={{ width, maxWidth: '100%', height, borderRadius: height / 2, backgroundColor: c.fill }} />
  return (
    <View accessible accessibilityLabel={label} accessibilityState={{ busy: true }} style={{ gap: 22 }}>
      {[[[150, 210], [118, 176]], [[132, 190], [168, 120], [104, 204]]].map((rows, i) => (
        <View key={i} style={{ gap: 12 }}>
          <View style={{ paddingHorizontal: 4 }}>{bar(i === 0 ? 84 : 62, 14)}</View>
          <View style={{ borderRadius: 16, backgroundColor: c.card }}>
            {rows.map(([a, b]) => (
              <View key={a} style={{ flexDirection: 'row', gap: 14, padding: 16 }}>
                <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.fill }} />
                <View style={{ flex: 1, gap: 10, paddingTop: 3 }}>
                  {bar(a, 14)}
                  {bar(b)}
                </View>
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  )
}
