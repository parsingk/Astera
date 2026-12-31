// A Job, a Task or a session as a row of a list, and the part of a card it is drawn on where the rows of one are a list's.
import type { ReactNode } from 'react'
import { Pressable, useWindowDimensions, View } from 'react-native'
import type { Line } from '../lib/jobs'
import { Avatar } from './Avatar'
import { useLook } from './Look'
import { Text } from './Text'
import type { Key } from '../words'

export interface LineRowProps {
  line: Line
  agent: { name: string; mark?: string } | null
  /** Under the line: how far it is, and where. */
  meta?: ReactNode
  /** Those two in words. */
  metaSaid?: string
  still?: boolean
  warn?: boolean
  /** It was not seen yet. */
  fresh?: boolean
  /** What it says is all there is to its mark, and what it asks is said as anything else is. */
  even?: boolean
  onPress?(): void
}

export function LineRow({ line, agent, meta, metaSaid, still, warn, fresh, even, onPress }: LineRowProps): ReactNode {
  const { c, t } = useLook()
  const { fontScale } = useWindowDimensions()
  // Of the largest text one line holds a word or two
  const lines = fontScale > 1.3 ? 2 : 1
  // The mark may be said by the line too
  const asks = line.mark === 'ask' && !even
  const said = [...new Set([fresh && t('activity.unread'), line.title, !even && line.mark !== 'none' && t(`mark.${line.mark}` as Key), line.said, line.code, line.more, line.when, metaSaid])].filter(Boolean).join(', ')
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={said}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 66, paddingHorizontal: 16, paddingVertical: 13, backgroundColor: pressed ? c.fill : undefined })}
    >
      <Avatar agent={agent} mark={line.mark} on={warn ? 'warnSoft' : 'card'} still={still} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Text as="name" numberOfLines={lines} style={{ flex: 1 }}>{line.title}</Text>
          {line.when !== '' && <Text as="small" style={{ lineHeight: 22 }}>{line.when}</Text>}
          {fresh && <View style={{ width: 8, height: 8, marginTop: 7, marginLeft: -4, borderRadius: 4, backgroundColor: c.accent }} />}
        </View>
        {line.said !== '' && <Text as="sub" colour={asks ? 'warn' : 'dim'} numberOfLines={lines} style={asks && { fontWeight: '600' }}>{line.said}</Text>}
        {line.code !== undefined && <Text as="small" mono colour="text" numberOfLines={1} style={{ marginTop: 3 }}>{line.code}</Text>}
        {line.more !== undefined && <Text as="small" style={{ marginTop: 3 }}>{line.more}</Text>}
        {meta}
      </View>
    </Pressable>
  )
}

/** One row of a card that a long list draws row by row. */
export function CardPart({ first, last, warn, children }: { first: boolean; last: boolean; warn?: boolean; children: ReactNode }): ReactNode {
  const { c } = useLook()
  const line = warn ? c.warnLine : c.line
  return (
    <View
      style={{
        // Over the end of the one before it: rows whose heights are no whole pixels leave a gap
        marginTop: first ? 0 : -1, overflow: 'hidden', backgroundColor: warn ? c.warnSoft : c.card,
        borderTopLeftRadius: first ? 16 : 0, borderTopRightRadius: first ? 16 : 0, borderBottomLeftRadius: last ? 16 : 0, borderBottomRightRadius: last ? 16 : 0,
        ...(warn ? { borderColor: line, borderLeftWidth: 1, borderRightWidth: 1, borderTopWidth: first ? 1 : 0, borderBottomWidth: last ? 1 : 0 } : {})
      }}
    >
      {!first && <View style={{ height: 1, marginLeft: 70, backgroundColor: line }} />}
      {children}
    </View>
  )
}
