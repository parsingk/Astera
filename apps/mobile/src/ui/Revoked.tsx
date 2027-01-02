// In place of everything of a computer that let this phone go.
import { useRouter } from 'expo-router'
import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ComputerView } from '../../../../packages/mobile-client/src'
import { client, useComputers } from '../client'
import { plain } from '../lib/words'
import { Button } from './Button'
import { Live } from './Live'
import { useLook } from './Look'
import { Badge } from './Row'
import { Text } from './Text'

export function Revoked({ computer }: { computer: ComputerView }): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  const edge = useSafeAreaInsets()
  const others = useComputers().length > 1
  const [failed, setFailed] = useState(false)
  return (
    <View style={{ flex: 1, backgroundColor: c.ground, paddingTop: edge.top, paddingHorizontal: 24, paddingBottom: Math.max(edge.bottom, 16) + 8 }}>
      <Live accessible={false} said={[t('revoked.title', { name: plain(computer.name) }), t('revoked.text')]} style={{ flex: 1, justifyContent: 'center', gap: 22 }}>
        <Badge icon="link" ground="card" ink="dim" />
        <Text as="title" style={{ lineHeight: 36 }}>{t('revoked.title', { name: plain(computer.name) })}</Text>
        <Text style={{ fontSize: 16, lineHeight: 25 }}>{t('revoked.text')}</Text>
      </Live>
      <View style={{ gap: 10 }}>
        {failed && <Live said={[t('remove.failed')]}><Text colour="warn">{t('remove.failed')}</Text></Live>}
        <Button label={t('revoked.again')} onPress={() => router.push('/scan')} />
        {others && <Button kind="plain" label={t('revoked.others')} onPress={() => router.push('/computers')} />}
        <Button kind="plain" label={t('revoked.drop')} onPress={() => void client.remove(computer.runtimeId).catch(() => setFailed(true))} />
      </View>
    </View>
  )
}
