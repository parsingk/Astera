// The bar over the tabs: which computer their lists are of, how its connection stands, and the way to the search.
import { useRouter } from 'expo-router'
import { useCallback, useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import type { ComputerView, View as Read } from '../../../../packages/mobile-client/src'
import { stateOf } from '../client'
import { isExample } from '../example'
import { headLine } from '../lib/link'
import { plain } from '../lib/words'
import { IconButton } from './Button'
import { Icon, Ring } from './Icon'
import { useLook } from './Look'
import { Start } from './Start'
import { Text } from './Text'

export function Head({ computer, list, now, start }: { computer: ComputerView; list: Read<unknown>; now: number; /** Something can be started from here. */ start?: boolean }): ReactNode {
  const { c, t, language } = useLook()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const may = start === true && computer.may('sessions-create') === null
  const { is, said } = isExample(computer) ? { is: 'example' as const, said: t('example.on') } : headLine(stateOf(computer), list, now, language, t)
  return (
    <View style={{ minHeight: 56, paddingLeft: 16, paddingRight: 14, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${plain(computer.name)}, ${said}`}
        accessibilityHint={t('computers.change')}
        onPress={() => router.push('/computers')}
        style={({ pressed }) => ({ flex: 1, minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Text as="name" numberOfLines={1} style={{ flexShrink: 1 }}>{plain(computer.name)}</Text>
          <Icon name="down" size={16} colour="dim" width={2.2} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {is === 'example' ? <Icon name="eye" size={14} colour="dim" width={2} /> : is === 'on' ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.good }} /> : is === 'off' ? <Icon name="off" size={14} colour="warn" width={2.2} /> : <Ring size={12} width={3} colour="dim" />}
          <Text as="small" colour={is === 'off' ? 'warn' : 'dim'} numberOfLines={1} style={{ flexShrink: 1 }}>{said}</Text>
        </View>
      </Pressable>
      <IconButton icon="search" label={t('search')} round onPress={() => router.push('/search')} />
      {may && <IconButton icon="plus" label={t('start')} round main onPress={() => setOpen(true)} />}
      {may && open && <Start computer={computer} onClose={close} />}
    </View>
  )
}
