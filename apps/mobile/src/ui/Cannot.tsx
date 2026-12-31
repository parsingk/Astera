// In the place of the composer: why there is none.
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Icon, type IconName } from './Icon'
import { Live } from './Live'
import { useLook } from './Look'
import { Text } from './Text'
import type { Palette } from './theme'

export function Cannot({ icon, ink = 'dim', title, sub, end }: { icon: IconName; ink?: keyof Palette; title: string; sub: string; end?: ReactNode }): ReactNode {
  const { c } = useLook()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14, paddingLeft: 16, paddingRight: end ? 8 : 16, borderRadius: 18, backgroundColor: c.card }}>
      <Icon name={icon} size={22} colour={ink} />
      <Live said={[title, sub]} style={{ flex: 1 }}>
        <Text as="name" style={{ fontSize: 15, lineHeight: 23 }}>{title}</Text>
        <Text as="sub">{sub}</Text>
      </Live>
      {end}
    </View>
  )
}
