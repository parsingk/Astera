// One thing Astera looked at, as a row: a check of the work, or another agent's review of it.
import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import type { Ink } from '../lib/result'
import { Icon, Ring, type IconName } from './Icon'
import { useLook } from './Look'
import { Text } from './Text'
import type { Palette } from './theme'

const MARKS = { good: ['check', 'goodSoft'], bad: ['x', 'badSoft'], warn: ['ask', 'warnSoft'], dim: ['pause', 'fill'] } as const satisfies Record<Ink, readonly [IconName, keyof Palette]>

/** `earlier`: it is of what the work was, and says nothing of what it is. */
export function CheckLine({ title, sub, ink, said, earlier = false, runs, onPress }: { title: string; sub?: string; ink: Ink; said: string; earlier?: boolean; /** It is looked at again, and `still` where nothing is known to go on. */ runs?: 'on' | 'still'; onPress?(): void }): ReactNode {
  const { c } = useLook()
  const [icon, ground] = MARKS[ink]
  const colour = runs || earlier ? 'dim' : ink
  return (
    <Pressable
      accessible
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={[title, sub, said].filter(Boolean).join(', ')}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 11, backgroundColor: pressed ? c.fill : undefined })}
    >
      <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: runs ? undefined : c[earlier ? 'fill' : ground] }}>
        {runs ? <Ring size={20} still={runs === 'still'} /> : <Icon name={icon} size={16} colour={colour} width={2.6} />}
      </View>
      <View style={{ flex: 1 }}>
        <Text as="name">{title}</Text>
        {!!sub && <Text as="sub">{sub}</Text>}
      </View>
      <Text as="sub" colour={colour} style={{ flexShrink: 1, maxWidth: '45%', textAlign: 'right', fontWeight: colour === 'dim' ? '400' : '600' }}>{said}</Text>
      {onPress && <Icon name="right" size={16} colour="dim" />}
    </Pressable>
  )
}
