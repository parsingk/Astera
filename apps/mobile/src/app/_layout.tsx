import { Stack } from 'expo-router/stack'
import type { ReactNode } from 'react'
import { StatusBar, View } from 'react-native'
import { load, useLocked, useStart } from '../client'
import { Button } from '../ui/Button'
import { Lock } from '../ui/Lock'
import { LookProvider, useLook } from '../ui/Look'
import { Screen } from '../ui/Screen'
import { Text } from '../ui/Text'
import { News } from '../ui/News'
import { Toast } from '../ui/Toast'

/** A link opens its screen over this one, so that there is a way back from it. */
export const unstable_settings = { anchor: 'index' }

export default function Root(): ReactNode {
  return (
    <LookProvider>
      <Screens />
    </LookProvider>
  )
}

function Screens(): ReactNode {
  const { c, mode, t } = useLook()
  const start = useStart()
  const locked = useLocked()
  return (
    <>
      <StatusBar barStyle={mode === 'dark' ? 'light-content' : 'dark-content'} />
      {start === 'unread' ? (
        <Screen back={false} foot={<Button label={t('retry')} onPress={load} />}>
          <Text as="hero">{t('start.unread')}</Text>
        </Screen>
      ) : (
        start === 'ready' && (
          <>
            {/* Kept under the lock, so that whoever opens it is where they were */}
            <View style={{ flex: 1 }} importantForAccessibility={locked ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={locked}>
              <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.ground } }} />
              <Toast />
              <News />
            </View>
            {locked && <Lock />}
          </>
        )
      )}
    </>
  )
}
