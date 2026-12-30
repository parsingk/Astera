// The bar of a screen of its own: the way back, and what it is of.
import { useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { IconButton } from './Button'
import { useLook } from './Look'
import { Text } from './Text'

export function Bar({ title, sub }: { title: string; sub?: string }): ReactNode {
  const { t } = useLook()
  const router = useRouter()
  return (
    <View style={{ minHeight: 56, paddingLeft: 8, paddingRight: 20, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <IconButton icon="left" label={t('back')} onPress={() => router.back()} />
      {!!title && (
        <View accessible accessibilityRole="header" style={{ flex: 1 }}>
          <Text as="name" numberOfLines={1} style={{ lineHeight: 21 }}>{title}</Text>
          {!!sub && <Text as="small" numberOfLines={1} style={{ lineHeight: 17 }}>{sub}</Text>}
        </View>
      )}
    </View>
  )
}
