import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Ring } from './Icon'
import { useLook } from './Look'
import { Text } from './Text'

/** Under a button that was pressed, until the computer answered. `checking`: the answer was lost, and it is asked what it did. */
export function Underway({ checking }: { checking: boolean }): ReactNode {
  const { t } = useLook()
  return (
    <View accessible accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
      <Ring size={14} />
      <Text as="small">{t(checking ? 'sent.checking' : 'sent.sending')}</Text>
    </View>
  )
}
