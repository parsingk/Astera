// What an agent wrote, drawn: in a conversation, or as a terminal has it.
import * as Clipboard from 'expo-clipboard'
import { createContext, memo, use, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Linking, Platform, Pressable, ScrollView, Text as Native, useWindowDimensions, View, type TextStyle } from 'react-native'
import { blocks, columns, isChip, spoken, type Block, type Inline } from '../lib/markdown'
import { inside } from '../lib/words'
import { Icon } from './Icon'
import { useSaid } from './Live'
import { More } from './Long'
import { useLook } from './Look'
import { MONO, Text } from './Text'

const HEADINGS = [[20, 28], [18, 27], [16, 25]] as const

const Term = createContext(false)
/** Opens a video or an image by the name a text has for it. Where nothing does, it is text. */
export const OnFile = createContext<((name: string) => void) | null>(null)

export const Markdown = memo(function Markdown({ text, term = false }: { text: string; term?: boolean }): ReactNode {
  const of = useMemo(() => blocks(text), [text])
  return (
    <Term value={term}>
      <Blocks of={of} />
    </Term>
  )
})

function Blocks({ of, gap = 12 }: { of: readonly Block[]; gap?: number }): ReactNode {
  return <View style={{ gap }}>{of.map((b, i) => <One key={i} block={b} />)}</View>
}

function One({ block: b }: { block: Block }): ReactNode {
  const { c } = useLook()
  switch (b.kind) {
    case 'text':
      return <Line of={b.of} />
    case 'heading': {
      const [fontSize, lineHeight] = HEADINGS[Math.min(b.depth, HEADINGS.length) - 1]
      return <Line of={b.of} heading style={{ fontSize, lineHeight, fontWeight: '700', color: c.strong, marginTop: 6 }} />
    }
    case 'list':
      return <List list={b} />
    case 'quote':
      return (
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <View style={{ width: 3, borderRadius: 2, backgroundColor: c.wait }} />
          <View style={{ flex: 1, opacity: 0.85 }}>
            <Blocks of={b.of} />
          </View>
        </View>
      )
    case 'code':
      return <Code text={b.text} left={b.left} />
    case 'table':
      return <Table table={b} />
    case 'rule':
      return <View style={{ height: 1, marginVertical: 6, backgroundColor: c.line }} />
  }
}

function Line({ of, heading, cell = false, style }: { of: readonly Inline[]; heading?: boolean; /** Of a table. */ cell?: boolean; style?: TextStyle }): ReactNode {
  const { c } = useLook()
  const term = use(Term)
  return (
    <Native
      accessibilityRole={heading ? 'header' : undefined}
      accessibilityLabel={spoken(of)}
      lineBreakStrategyIOS="hangul-word"
      style={[{ fontSize: 16, lineHeight: 26, color: c.text }, Platform.OS === 'ios' && { overflow: 'visible' }, term && { fontFamily: MONO }, style, term && { fontSize: 13, lineHeight: 21 }]}
    >
      <Pieces of={of} cell={cell} />
    </Native>
  )
}

function Pieces({ of, cell, link = false }: { of: readonly Inline[]; cell: boolean; /** Inside one, which code has the colour of. */ link?: boolean }): ReactNode {
  const { c } = useLook()
  const term = use(Term)
  const onFile = use(OnFile)
  const { fontScale } = useWindowDimensions()
  return of.map((x, i) => {
    switch (x.kind) {
      case 'text':
        return Platform.OS === 'android' ? inside(x.text, i > 0, i < of.length - 1) : x.text
      case 'break':
        return '\n'
      case 'code': {
        const color = link ? c.accent : c.strong
        if (term) return <Native key={i} style={{ color }}>{x.text}</Native>
        // A ground of its own is drawn below the line it stands in, which shows beside the other cells
        if (!isChip(x.text, { cell, link, term })) return <Native key={i} style={{ fontFamily: MONO, fontSize: 14, color }}>{x.text}</Native>
        const chip = { paddingHorizontal: 6, borderRadius: 6, backgroundColor: c.fill }
        const text = <Native style={{ fontFamily: MONO, fontSize: 14, lineHeight: 22, color }}>{x.text}</Native>
        if (Platform.OS === 'android') return <View key={i} style={{ ...chip, transform: [{ translateY: 6 }] }}>{text}</View>
        // An iPhone lets down the whole line for what stands higher in it than its letters. The ground reaches past the line, which is why a Line cuts nothing off
        return (
          <View key={i} style={{ height: 18 * fontScale, transform: [{ translateY: 3 }] }}>
            <View style={{ ...chip, marginVertical: -2 * fontScale }}>{text}</View>
          </View>
        )
      }
      case 'link':
      case 'file': {
        if (x.kind === 'file' && !onFile) return <Pieces key={i} of={x.of} cell={cell} />
        const open = x.kind === 'file' ? () => onFile!(x.to) : () => void Linking.openURL(x.to).catch(() => {})
        return (
          <Native key={i} accessibilityRole="link" onPress={open} style={{ color: c.accent, textDecorationLine: 'underline' }}>
            <Pieces of={x.of} cell={cell} link />
          </Native>
        )
      }
      default:
        return (
          <Native key={i} style={x.kind === 'strong' ? { fontWeight: '700', color: c.strong } : x.kind === 'em' ? { fontStyle: 'italic' } : { textDecorationLine: 'line-through', color: c.dim }}>
            <Pieces of={x.of} cell={cell} />
          </Native>
        )
    }
  })
}

function List({ list }: { list: Extract<Block, { kind: 'list' }> }): ReactNode {
  const { c, t } = useLook()
  const term = use(Term)
  const { fontScale } = useWindowDimensions()
  const last = list.start === null ? '' : `${list.start + list.items.length - 1}.`
  const type: TextStyle = term ? { fontSize: 13, lineHeight: 21, fontFamily: MONO } : { fontSize: 16, lineHeight: 26 }
  const width = Math.max(term ? 16 : 20, last.length * (term ? 8 : 9.5) + 6) * fontScale
  return (
    <View style={{ gap: term ? 0 : 6 }}>
      {list.items.map((item, i) => (
        <View key={i} style={{ flexDirection: 'row' }}>
          {item.done === undefined ? (
            <Native style={{ width, color: c.dim, fontVariant: ['tabular-nums'], ...type }}>{list.start === null ? '•' : `${list.start + i}.`}</Native>
          ) : (
            <View accessible accessibilityLabel={t(item.done ? 'mark.done' : 'mark.pause')} style={{ width: 28, height: type.lineHeight, justifyContent: 'center' }}>
              <View style={{ width: 18, height: 18, borderRadius: 5, alignItems: 'center', justifyContent: 'center', borderWidth: item.done ? 0 : 1.5, borderColor: c.wait, backgroundColor: item.done ? c.goodSoft : undefined }}>
                {item.done && <Icon name="check" size={14} width={2.6} colour="good" />}
              </View>
            </View>
          )}
          <View style={{ flex: 1 }}>
            <Blocks of={item.of} gap={term ? 0 : 6} />
          </View>
        </View>
      ))}
    </View>
  )
}

/** Of a block of code, before it is opened. */
const FOLDED = 20

export function Code({ text, left = 0, ground = 'card' }: { text: string; left?: number; ground?: 'card' | 'ground' }): ReactNode {
  const { c, t } = useLook()
  const term = use(Term)
  const [open, setOpen] = useState(false)
  const lines = useMemo(() => text.split('\n'), [text])
  // One that is hardly longer is shown whole
  const long = lines.length > FOLDED * 1.5
  const shown = long && !open ? lines.slice(0, FOLDED).join('\n') : text
  const end = (
    <>
      {left > 0 && (!long || open) && <Text as="small">{t('talk.left', { n: left })}</Text>}
      {long && <More open={open} onPress={() => setOpen(!open)} />}
    </>
  )
  if (term)
    return (
      <View style={{ paddingLeft: 16 }}>
        <Native style={{ fontFamily: MONO, fontSize: 13, lineHeight: 21, color: c.text }}>{shown}</Native>
        {end}
      </View>
    )
  return (
    <View style={{ flexDirection: 'row', gap: 8, paddingVertical: 14, paddingLeft: 16, paddingRight: 8, borderRadius: 14, backgroundColor: c[ground] }}>
      <View style={{ flex: 1, gap: 8 }}>
        <Native style={{ fontFamily: MONO, fontSize: 14, lineHeight: 22, color: c.strong }}>{shown}</Native>
        {end}
      </View>
      <Copy text={text} />
    </View>
  )
}

const COPIED_MS = 2_000

export function Copy({ text }: { text: string }): ReactNode {
  const { t } = useLook()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])
  useSaid(copied ? t('talk.copied') : null)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(copied ? 'talk.copied' : 'talk.copy')}
      accessibilityLiveRegion="polite"
      onPress={() => void Clipboard.setStringAsync(text).then(setCopied, () => {})}
      style={({ pressed }) => ({ width: 44, height: 44, marginVertical: -11, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
    >
      <Icon name={copied ? 'check' : 'copy'} size={18} colour={copied ? 'good' : 'dim'} width={copied ? 2.4 : 1.8} />
    </Pressable>
  )
}

function Table({ table }: { table: Extract<Block, { kind: 'table' }> }): ReactNode {
  const { c } = useLook()
  const { fontScale } = useWindowDimensions()
  const widths = useMemo(() => columns(table.rows), [table])
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <View style={{ borderRadius: 12, borderWidth: 1, borderColor: c.line, overflow: 'hidden' }}>
        {table.rows.map((row, y) => (
          <View key={y} style={{ flexDirection: 'row', borderTopWidth: y === 0 ? 0 : 1, borderColor: c.line, backgroundColor: y === 0 ? c.card : undefined }}>
            {widths.map((w, x) => (
              <View key={x} style={{ width: w * 8.6 * fontScale + 24, paddingHorizontal: 12, paddingVertical: 9 }}>
                <Line cell of={row[x] ?? []} style={{ fontSize: 14, lineHeight: 21, textAlign: table.align[x] ?? 'left', ...(y === 0 ? { fontWeight: '600', color: c.strong } : {}) }} />
              </View>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  )
}
