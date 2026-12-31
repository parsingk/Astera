// The camera, held at the QR code the computer shows.
import { CameraView, useCameraPermissions } from 'expo-camera'
import { useIsFocused, useRouter } from 'expo-router'
import { useEffect, useState, type ReactNode } from 'react'
import { AppState, Linking, StatusBar, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Svg, { Path } from 'react-native-svg'
import { pairing } from '../client'
import { cameraOff } from '../lib/pairing'
import { Button, IconButton } from '../ui/Button'
import { Live } from '../ui/Live'
import { useLook } from '../ui/Look'
import { Text } from '../ui/Text'

export default function Scan(): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  const edge = useSafeAreaInsets()
  const here = useIsFocused()
  const [permission, ask, look] = useCameraPermissions()
  const [lit, setLit] = useState(false)
  const [other, setOther] = useState(false)

  const mayAsk = permission?.canAskAgain === true && !permission.granted
  useEffect(() => {
    if (mayAsk) void ask()
  }, [mayAsk, ask])
  // The person may come back from the settings with it allowed
  useEffect(() => {
    const s = AppState.addEventListener('change', (to) => void (to === 'active' && look()))
    return () => s.remove()
  }, [look])

  const seen = (text: string): void => {
    const what = pairing.scan(text)
    if (what === 'other') setOther(true)
    if (what !== 'taken') return
    setOther(false)
    router.push('/pairing')
  }
  const refused = cameraOff(permission)

  return (
    <View style={{ flex: 1, backgroundColor: '#0d0d10' }}>
      {here && <StatusBar barStyle="light-content" />}
      {permission?.granted === true && here && (
        <CameraView style={{ position: 'absolute', inset: 0 }} facing="back" enableTorch={lit} barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={(e) => seen(e.data)} />
      )}
      <View style={{ paddingTop: edge.top, paddingHorizontal: 14, height: edge.top + 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <IconButton round icon="x" label={t('close')} onPress={() => router.back()} />
        {permission?.granted === true && <IconButton round icon="flash" label={t('scan.light')} on={lit} onPress={() => setLit(!lit)} />}
      </View>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        {permission?.granted === true && (
          <Svg width={250} height={250} viewBox="0 0 250 250" fill="none" stroke="#fff" strokeWidth={5} strokeLinecap="round">
            <Path d="M4 50V26A22 22 0 0 1 26 4h24M200 4h24a22 22 0 0 1 22 22v24M246 200v24a22 22 0 0 1-22 22h-24M50 246H26a22 22 0 0 1-22-22v-24" />
          </Svg>
        )}
      </View>
      <View style={{ paddingTop: 24, paddingHorizontal: 20, paddingBottom: Math.max(edge.bottom, 16) + 8, borderTopLeftRadius: 26, borderTopRightRadius: 26, backgroundColor: c.sheet, gap: 18 }}>
        <View style={{ gap: 6 }}>
          <Text as="sheet">{t(refused ? 'scan.noCamera' : 'scan.title')}</Text>
          <Text colour="dim">{t(refused ? 'scan.noCamera.how' : 'scan.where')}</Text>
          {other && <Live said={[t('scan.other')]}><Text colour="warn">{t('scan.other')}</Text></Live>}
        </View>
        <View style={{ gap: 10 }}>
          {refused && <Button label={t('phone.settings')} onPress={() => void Linking.openSettings()} />}
          <Button kind="plain" label={t('scan.type')} onPress={() => router.push('/manual')} />
        </View>
      </View>
    </View>
  )
}
