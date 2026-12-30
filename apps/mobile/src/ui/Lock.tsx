// Over everything while the app is locked. It asks by itself each time it comes, and again by its button.
import { useCallback, useEffect, type ReactNode } from 'react'
import { BackHandler, Image, Keyboard, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Link from '../../modules/astera-link'
import { lock, useLockTimes } from '../client'
import { Button } from './Button'
import { useLook } from './Look'
import { SKY, Stars } from './Stars'
import { Text } from './Text'

/** The phone's own question, in the words of this app. */
export function useAsk(): () => Promise<boolean> {
  const { t } = useLook()
  return useCallback(() => Link.unlock(t('lock.ask'), t('cancel')), [t])
}

export function Lock(): ReactNode {
  const { c, mode, t } = useLook()
  const edge = useSafeAreaInsets()
  const ask = useAsk()
  const times = useLockTimes()
  useEffect(() => void lock.prove(ask), [times])
  useEffect(() => {
    Keyboard.dismiss()
    // Back is out of the app, and no step in the screens under this
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      BackHandler.exitApp()
      return true
    })
    return () => back.remove()
  }, [])
  return (
    <View accessibilityViewIsModal style={{ position: 'absolute', inset: 0, backgroundColor: mode === 'dark' ? SKY : c.ground }}>
      <Stars />
      <View style={{ flex: 1, paddingTop: edge.top + 20, paddingHorizontal: 24, paddingBottom: Math.max(edge.bottom, 16) + 8 }}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24 }}>
          <Image source={require('../../assets/logo.png')} accessibilityIgnoresInvertColors style={{ width: 92, height: 92, borderRadius: 23 }} />
          <Text as="hero" center style={{ fontSize: 22, lineHeight: 30 }}>{t('lock.title')}</Text>
        </View>
        <Button label={t('lock.open')} onPress={() => void lock.prove(ask)} />
      </View>
    </View>
  )
}
