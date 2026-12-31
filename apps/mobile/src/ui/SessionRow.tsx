// A session in a list.
import { useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { View } from 'react-native'
import type { SessionRow as Session } from '../../../../packages/mobile-client/src'
import { agentOf, sessionLine } from '../lib/sessions'
import { plain } from '../lib/words'
import { Icon } from './Icon'
import { LineRow } from './LineRow'
import { useLook } from './Look'
import { Text, useLarge } from './Text'

export function SessionRow({ computer, session, place, now, still, warn }: { computer: string; session: Session; /** Its project, or its computer. */ place?: string; now: number; still: boolean; warn?: boolean }): ReactNode {
  const { t, language } = useLook()
  const router = useRouter()
  const large = useLarge()
  const line = sessionLine(session, now, language, t)
  const ended = !session.alive && line.said !== t('session.ended') ? t('session.ended') : ''
  const terminal = session.kind === 'terminal' ? t('session.terminal') : ''
  const where = place && plain(place)
  const meta = [ended, terminal, where].filter(Boolean)
  return (
    <LineRow
      line={line}
      agent={agentOf(session)}
      still={still}
      warn={warn}
      onPress={() => router.push({ pathname: '/talk/[computer]/[id]', params: { computer, id: session.id } })}
      metaSaid={meta.join(', ')}
      meta={
        meta.length > 0 && !warn ? (
          <View style={{ marginTop: 3, flexDirection: 'row', flexWrap: large ? 'wrap' : 'nowrap', alignItems: 'center', columnGap: 8 }}>
            {ended !== '' && <Text as="small">{ended}</Text>}
            {terminal !== '' && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                <Icon name="term" size={14} colour="dim" />
                <Text as="small">{terminal}</Text>
              </View>
            )}
            {where && <Text as="small" numberOfLines={1} style={{ flexShrink: 1 }}>{where}</Text>}
          </View>
        ) : undefined
      }
    />
  )
}
