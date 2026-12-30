// What stands over a list: an icon, two lines, and at most one thing to press.
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Button } from './Button'
import { Icon, type IconName } from './Icon'
import { useLook } from './Look'
import { Text } from './Text'
import type { Palette } from './theme'

export function Note({ icon, ink = 'warn', title, sub, button }: { icon: IconName; ink?: keyof Palette; title: string; sub: string; button?: { label: string; onPress(): void } }): ReactNode {
  const { c } = useLook()
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, minHeight: 68, paddingVertical: 12, paddingLeft: 16, paddingRight: 12, borderRadius: 16, backgroundColor: c.card }}>
      <Icon name={icon} size={22} colour={ink} />
      <View accessible accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 150, gap: 1 }}>
        <Text as="name" style={{ fontSize: 15, lineHeight: 21 }}>{title}</Text>
        <Text as="small">{sub}</Text>
      </View>
      {button && <Button label={button.label} kind="plain" height={44} onPress={button.onPress} />}
    </View>
  )
}
