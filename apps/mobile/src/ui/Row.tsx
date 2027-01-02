// A card of rows, as every list of the app is one.
import { Children, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { Icon, type IconName } from './Icon'
import { useLook } from './Look'
import { Text, useLarge } from './Text'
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

/** A list under its name, and how many are in it. */
export function Part({ title, count, children }: { title: string; count?: number; children: ReactNode }): ReactNode {
  return (
    <View style={{ gap: 10 }}>
      <View accessible accessibilityRole="header" style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, paddingHorizontal: 4 }}>
        <Text as="section" style={{ flexShrink: 1 }}>{title}</Text>
        {count !== undefined && <Text as="section" colour="dim" style={{ fontWeight: '400' }}>{String(count)}</Text>}
      </View>
      {children}
    </View>
  )
}

/** A line of the settings: what it is, how it is set, and where it leads. */
export function Setting({ icon, title, value, ink = 'dim', onPress }: { icon: IconName; title: string; value?: string; ink?: keyof Palette; onPress?(): void }): ReactNode {
  const { c } = useLook()
  const large = useLarge()
  return (
    <Pressable
      accessible
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={value === undefined ? title : `${title}, ${value}`}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: pressed ? c.fill : undefined })}
    >
      <Tile icon={icon} />
      <View style={{ flex: 1, flexDirection: large ? 'column' : 'row', alignItems: large ? 'stretch' : 'center', gap: large ? 2 : 12 }}>
        <Text as="name" style={{ flex: large ? undefined : 1, fontWeight: '400' }}>{title}</Text>
        {value !== undefined && <Text colour={ink} style={{ flexShrink: 1, maxWidth: large ? undefined : '57%', textAlign: large ? 'left' : 'right', fontWeight: ink === 'dim' ? '400' : '600' }}>{value}</Text>}
      </View>
      {onPress && <Icon name="right" size={18} colour="dim" />}
    </Pressable>
  )
}

/** A line of the settings that is on or off. */
export function Switch({ icon, title, sub, on, disabled = false, onPress }: { icon: IconName; title: string; /** Why it cannot be switched. */ sub?: string; on: boolean; disabled?: boolean; onPress(): void }): ReactNode {
  const { c } = useLook()
  return (
    <Pressable
      accessible
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled }}
      accessibilityLabel={sub === undefined ? title : `${title}, ${sub}`}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: pressed ? c.fill : undefined })}
    >
      <Tile icon={icon} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text as="name" style={{ fontWeight: '400' }}>{title}</Text>
        {sub !== undefined && <Text as="sub">{sub}</Text>}
      </View>
      <Knob on={on} disabled={disabled} />
    </Pressable>
  )
}

function Knob({ on, disabled }: { on: boolean; disabled?: boolean }): ReactNode {
  const { c } = useLook()
  return (
    <View style={{ width: 50, height: 30, borderRadius: 15, padding: 3, alignItems: on ? 'flex-end' : 'flex-start', backgroundColor: on ? c.accent : c.off, opacity: disabled ? 0.5 : 1 }}>
      <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: '#ffffff' }} />
    </View>
  )
}

/** A switch by itself, next to the title of what it is of. */
export function Toggle({ label, on, onPress }: { label: string; on: boolean; onPress(): void }): ReactNode {
  return (
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: on }} accessibilityLabel={label} onPress={onPress} style={{ minWidth: 50, minHeight: 44, justifyContent: 'center' }}>
      <Knob on={on} />
    </Pressable>
  )
}
