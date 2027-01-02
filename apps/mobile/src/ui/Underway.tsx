import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Ring } from './Icon'
import { Live } from './Live'
import { useLook } from './Look'
import { Text } from './Text'

/** Under a button that was pressed, until the computer answered. `checking`: the answer was lost, and it is asked what it did. */
export function Underway({ checking }: { checking: boolean }): ReactNode {
  const { t } = useLook()
  const said = t(checking ? 'sent.checking' : 'sent.sending')
  return (
    <Live said={[said]} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
      <Ring size={14} />
      <Text as="small">{said}</Text>
    </Live>
  )
}
