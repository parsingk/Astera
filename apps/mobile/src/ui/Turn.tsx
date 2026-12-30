// One row of a conversation, and what the session waits for or is at, below the last of them.
import { memo, useState, type ReactNode } from 'react'
import { Pressable, useWindowDimensions, View } from 'react-native'
import { sameRow, toolSaid, toolsSaid, type Asked, type Row, type Tool } from '../lib/talk'
import { Icon, Ring } from './Icon'
import { Long } from './Long'
import { useLook } from './Look'
import { Code, Markdown } from './Markdown'
import { Text } from './Text'

export const TalkRow = memo(
  function TalkRow({ row, term }: { row: Row; term: boolean }): ReactNode {
    const { c } = useLook()
    switch (row.kind) {
      case 'me':
        if (term)
          return (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Text as="small" mono style={{ lineHeight: 21 }}>{'>'}</Text>
              <View style={{ flex: 1 }}>
                <Long mono lines={12} text={row.text} style={{ fontSize: 13, lineHeight: 21, color: c.dim }} />
              </View>
            </View>
          )
        return (
          <View style={{ alignSelf: 'flex-end', marginLeft: 52, paddingHorizontal: 15, paddingVertical: 10, borderRadius: 20, borderBottomRightRadius: 6, backgroundColor: c.fill }}>
            <Long lines={12} text={row.text} style={{ fontSize: 16, lineHeight: 24, color: c.strong }} />
          </View>
        )
      case 'said':
        return <Markdown text={row.text} term={term} />
      case 'failure':
        return (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ height: 20, justifyContent: 'center' }}>
              <Icon name="x" size={18} colour="bad" width={2.2} />
            </View>
            <Text asWritten as="sub" colour="bad" style={{ flex: 1 }}>{row.text}</Text>
          </View>
        )
      case 'tools':
        return <Tools tools={row.tools} />
    }
  },
  (a, b) => a.term === b.term && sameRow(a.row, b.row)
)

function Tools({ tools }: { tools: readonly Tool[] }): ReactNode {
  const { t } = useLook()
  const { fontScale } = useWindowDimensions()
  const [open, setOpen] = useState(false)
  const said = toolsSaid(tools, t)
  const failed = said.failed === 0 ? '' : tools.length === 1 ? t('mark.fail') : t('tools.failed', { n: said.failed })
  return (
    <View style={{ marginVertical: -6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[said.text, failed].filter(Boolean).join(', ')}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => ({ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, opacity: pressed ? 0.6 : 1 })}
      >
        <Icon name={said.icon} size={18} colour="dim" />
        <Text as="sub" mono={said.code} numberOfLines={fontScale > 1.3 ? 2 : 1} style={{ flex: 1 }}>{said.text}</Text>
        {failed !== '' && <Text as="small" colour="bad">{failed}</Text>}
        <Icon name={open ? 'down' : 'right'} size={16} colour="dim" />
      </Pressable>
      {open && <All tools={tools} />}
    </View>
  )
}

/** At once. The last ones are what a person looks for. */
const SHOWN = 50

function All({ tools }: { tools: readonly Tool[] }): ReactNode {
  const { c, t } = useLook()
  const left = tools.length - SHOWN
  return (
    <View style={{ marginLeft: 8, marginBottom: 10, paddingLeft: 18, borderLeftWidth: 2, borderColor: c.line, gap: 12 }}>
      {left > 0 && <Text as="small">{t('tools.left', { n: left })}</Text>}
      {tools.slice(-SHOWN).map((tool) => {
        const s = toolSaid(tool, t)
        return (
          <View key={tool.id} accessible>
            <Text as="small" style={{ fontWeight: '600' }}>{s.what}</Text>
            {s.target !== '' && <Text as="small" mono colour="text" numberOfLines={6}>{s.target}</Text>}
            {s.detail !== '' && <Text as="small" asWritten colour={s.failed ? 'bad' : 'dim'} numberOfLines={6}>{s.detail}</Text>}
          </View>
        )
      })}
    </View>
  )
}

/** What the session waits for the person with. */
export function Waits({ asked }: { asked: Asked }): ReactNode {
  const { c, t } = useLook()
  return (
    <View accessibilityLiveRegion="polite" style={{ padding: 16, gap: 12, borderRadius: 18, borderWidth: 1, borderColor: c.warnLine, backgroundColor: c.warnSoft }}>
      <View style={{ gap: 2 }}>
        <Text as="name" colour="warn">{asked.title}</Text>
        <Text as="sub">{t('talk.onComputer')}</Text>
      </View>
      {asked.code !== undefined && <Code text={asked.code} ground="ground" />}
      {asked.questions.map((q, i) => (
        <View key={i} style={{ gap: 8 }}>
          <Text asWritten style={{ fontSize: 16, lineHeight: 24, color: c.strong }}>{q.text}</Text>
          {q.choices.map((x, k) => (
            <View key={k} style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 9, backgroundColor: c.warn }} />
              <Text asWritten style={{ flex: 1, lineHeight: 24 }}>{x}</Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  )
}

export function Works({ since, still }: { since: string; still: boolean }): ReactNode {
  const { t } = useLook()
  return (
    <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Ring size={18} still={still} />
      <Text as="sub" colour="strong" style={{ fontWeight: '500' }}>{t('mark.run')}</Text>
      {since !== '' && <Text as="sub">{since}</Text>}
    </View>
  )
}
