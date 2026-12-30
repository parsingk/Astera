// The bar over the tabs: which computer their lists are of, how its connection stands, and the way to the search.
import { useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { View } from 'react-native'
import type { ComputerView, View as Read } from '../../../../packages/mobile-client/src'
import { stateOf } from '../client'
import { headLine } from '../lib/link'
import { plain } from '../lib/words'
import { IconButton } from './Button'
import { Icon, Ring } from './Icon'
import { useLook } from './Look'
import { Text } from './Text'

export function Head({ computer, list, now }: { computer: ComputerView; list: Read<unknown>; now: number }): ReactNode {
  const { c, t, language } = useLook()
  const router = useRouter()
  const { is, said } = headLine(stateOf(computer), list, now, language, t)
  return (
    <View style={{ minHeight: 56, paddingLeft: 16, paddingRight: 14, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View accessible style={{ flex: 1, minHeight: 44, justifyContent: 'center' }}>
        <Text as="name" numberOfLines={1}>{plain(computer.name)}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {is === 'on' ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.good }} /> : is === 'off' ? <Icon name="off" size={14} colour="warn" width={2.2} /> : <Ring size={12} width={3} colour="dim" />}
          <Text as="small" colour={is === 'off' ? 'warn' : 'dim'} numberOfLines={1} style={{ flexShrink: 1 }}>{said}</Text>
        </View>
      </View>
      <IconButton icon="search" label={t('search')} round onPress={() => router.push('/search')} />
    </View>
  )
}
