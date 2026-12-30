// A card of rows, as every list of the app is one.
import { Children, type ReactNode } from 'react'
import { View } from 'react-native'
import { Icon, type IconName } from './Icon'
import { useLook } from './Look'
import { Text } from './Text'
import type { Palette } from './theme'

export function Group({ inset = 60, children }: { /** Where the line under a row begins. */ inset?: number; children: ReactNode }): ReactNode {
  const { c } = useLook()
  const rows = Children.toArray(children)
  return (
    <View style={{ borderRadius: 16, overflow: 'hidden', backgroundColor: c.card }}>
      {rows.map((row, i) => (
        <View key={i}>
          {row}
          {i < rows.length - 1 && <View style={{ height: 1, marginLeft: inset, backgroundColor: c.line }} />}
        </View>
      ))}
    </View>
  )
}

export function Row({ lead, title, sub }: { lead: ReactNode; title: string; sub?: string }): ReactNode {
  return (
    <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 13 }}>
      {lead}
      <View style={{ flex: 1, gap: 2 }}>
        <Text as="name">{title}</Text>
        {sub !== undefined && <Text as="sub">{sub}</Text>}
      </View>
    </View>
  )
}

/** An icon in its square, before a row. */
export function Tile({ icon }: { icon: IconName }): ReactNode {
  const { c } = useLook()
  return (
    <View style={{ width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: c.fill }}>
      <Icon name={icon} size={18} />
    </View>
  )
}

/** The large one over what a whole screen says. */
export function Badge({ icon, ground, ink }: { icon: IconName; ground: keyof Palette; ink: keyof Palette }): ReactNode {
  const { c } = useLook()
  return (
    <View style={{ width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: c[ground] }}>
      <Icon name={icon} size={32} colour={ink} width={icon === 'check' ? 2.6 : 1.8} />
    </View>
  )
}
