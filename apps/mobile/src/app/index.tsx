// The first screen: the lists where there is a computer, else how to come to one.
import { Redirect, useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { Image, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useComputers } from '../client'
import { Button } from '../ui/Button'
import { useLook } from '../ui/Look'
import { SKY, Stars } from '../ui/Stars'
import { Text } from '../ui/Text'

export default function First(): ReactNode {
  return useComputers().length > 0 ? <Redirect href="/jobs" /> : <Welcome />
}

function Welcome(): ReactNode {
  const { c, mode, t } = useLook()
  const router = useRouter()
  const edge = useSafeAreaInsets()
  return (
    <View style={{ flex: 1, backgroundColor: mode === 'dark' ? SKY : c.ground }}>
      <Stars />
      <View style={{ flex: 1, paddingTop: edge.top + 20, paddingHorizontal: 24, paddingBottom: Math.max(edge.bottom, 16) + 8 }}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 26 }}>
          <Image source={require('../../assets/logo.png')} accessibilityIgnoresInvertColors style={{ width: 112, height: 112, borderRadius: 27 }} />
          <Text as="hero" center style={{ fontSize: 34, lineHeight: 42 }}>Astera</Text>
        </View>
        <Button label={t('welcome.connect')} onPress={() => router.push('/scan')} />
      </View>
    </View>
  )
}
