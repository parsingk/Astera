import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { Icon, type IconName } from './Icon'
import { useLook } from './Look'
import { Text } from './Text'
import type { Palette } from './theme'

const KINDS = {
  primary: ['accent', 'onAccent'],
  plain: ['fill', 'strong'],
  danger: ['badSoft', 'bad'],
  line: [undefined, 'strong'],
  text: [undefined, 'accent']
} as const satisfies Record<string, readonly [keyof Palette | undefined, keyof Palette]>

export function Button({ label, kind = 'primary', icon, height = 52, grow, disabled, onPress }: { label: string; kind?: keyof typeof KINDS; icon?: IconName; height?: number; /** It takes its part of a line. */ grow?: boolean; disabled?: boolean; onPress(): void }): ReactNode {
  const { c } = useLook()
  const [ground, ink] = KINDS[kind]
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled === true }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: height, paddingHorizontal: 18, paddingVertical: 8, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
        flex: grow ? 1 : undefined, borderWidth: kind === 'line' ? 1 : 0, borderColor: c.line, backgroundColor: ground && c[ground], opacity: disabled ? 0.4 : pressed ? 0.75 : 1
      })}
    >
      {icon && <Icon name={icon} colour={ink} width={2} />}
      <Text as="name" colour={ink} center style={{ flexShrink: 1 }}>{label}</Text>
    </Pressable>
  )
}

/** An icon that is pressed: 44 points to touch, 40 of them drawn where `round`. */
export function IconButton({ icon, label, round, main, on, onPress }: { icon: IconName; label: string; round?: boolean; /** The one that matters most in its row. */ main?: boolean; on?: boolean; onPress(): void }): ReactNode {
  const { c } = useLook()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={on === undefined ? {} : { selected: on }}
      onPress={onPress}
      style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
    >
      <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: on || main ? c.accent : round ? c.card : undefined }}>
        <Icon name={icon} size={round ? 20 : 24} width={round ? 1.8 : 2} colour={on || main ? 'onAccent' : 'strong'} />
      </View>
    </Pressable>
  )
}
