// The changed lines of one file. Lines wrap, so that nothing is to the side of the screen, and each says by its sign what was done
// with it, not by its colour alone.
import { memo, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { FlatList, Text as Native, useWindowDimensions, View } from 'react-native'
import { inked, type Ink } from '../lib/code'
import { diffRows, type DiffRow } from '../lib/diff'
import { useLook } from './Look'
import { MONO, Text } from './Text'
import type { Palette } from './theme'

const FONT = { fontFamily: MONO, fontSize: 13, lineHeight: 22 } as const
const INKS = { word: 'codeWord', name: 'codeName', string: 'codeString', number: 'codeString', comment: 'dim', text: 'text' } as const satisfies Record<Ink, keyof Palette>
const SIDES = { add: ['added', 'good', '+'], del: ['removed', 'bad', '-'], same: [undefined, 'dim', ''] } as const satisfies Record<string, readonly [keyof Palette | undefined, keyof Palette, string]>
/** The list knows the height of the lines it has drawn; to one it has not it goes by what those were, nearer each time. */
const TRIES = 6

export function DiffLines({ patch, path, line, cut, under }: { patch: string; path: string; /** The one to begin at. */ line?: number; /** The computer stopped before its end. */ cut: boolean; /** What stands over its end. */ under: number }): ReactNode {
  const { t } = useLook()
  const { fontScale } = useWindowDimensions()
  const list = useRef<FlatList<DiffRow>>(null)
  const tries = useRef(0)
  // Where the first lines are, their numbers say
  const rows = useMemo(() => diffRows(patch).slice(1), [patch])
  const digits = useMemo(() => String(rows.reduce((n, r) => (r.kind === 'hunk' || r.kind === 'note' ? n : Math.max(n, r.now ?? 0, r.was ?? 0)), 0)).length, [rows])
  const width = Math.max(38, digits * 8 + 14) * fontScale
  const first = useMemo(() => (line === undefined ? -1 : rows.findIndex((r) => (r.kind === 'add' || r.kind === 'same') && r.now === line)), [rows, line])
  const go = (index: number): void => list.current?.scrollToIndex({ index, viewPosition: 0.3, animated: false })
  useEffect(() => {
    tries.current = 0
    if (first > 0) go(first)
  }, [first])
  return (
    <FlatList
      ref={list}
      data={rows}
      keyExtractor={(_, i) => String(i)}
      renderItem={({ item }) => <Row row={item} path={path} width={width} />}
      initialNumToRender={40}
      maxToRenderPerBatch={60}
      windowSize={9}
      onScrollToIndexFailed={({ index, averageItemLength }) => {
        if (tries.current++ >= TRIES) return
        list.current?.scrollToOffset({ offset: averageItemLength * index, animated: false })
        requestAnimationFrame(() => go(index))
      }}
      contentContainerStyle={{ paddingTop: 6, paddingBottom: under }}
      ListFooterComponent={cut ? <Text as="small" style={{ paddingHorizontal: 16, paddingVertical: 14 }}>{t('diff.cut')}</Text> : undefined}
    />
  )
}

const Row = memo(function Row({ row, path, width }: { row: DiffRow; path: string; width: number }): ReactNode {
  const { c, t } = useLook()
  const { fontScale } = useWindowDimensions()
  if (row.kind === 'hunk')
    return (
      <View style={{ marginVertical: 6, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: c.card }}>
        <Text as="small" mono numberOfLines={1} style={FONT}>{row.text === '' ? t('diff.at', { n: row.at }) : t('diff.at.in', { n: row.at, where: row.text })}</Text>
      </View>
    )
  if (row.kind === 'note') return <Text as="small" style={{ paddingLeft: width + 14 * fontScale, paddingRight: 12, paddingVertical: 4 }}>{t('diff.no-newline')}</Text>
  const [ground, ink, sign] = SIDES[row.kind]
  // A tab is as wide as eight letters, which are a quarter of the screen
  const text = row.text.replaceAll('\t', '  ')
  return (
    <View accessible accessibilityLabel={[row.kind !== 'same' && t(`diff.${row.kind}`), row.text.trim()].filter(Boolean).join(', ')} style={{ flexDirection: 'row', backgroundColor: ground && c[ground] }}>
      <Native style={[FONT, { width, paddingRight: 10, textAlign: 'right', color: c[ink] }]}>{row.kind === 'del' ? row.was : row.now}</Native>
      <Native style={[FONT, { width: 14 * fontScale, color: c[ink] }]}>{sign}</Native>
      <Native style={[FONT, { flex: 1, paddingRight: 12, color: c.text }]}>
        {inked(text, path).map((p, i) => (p.ink === 'text' ? p.text : <Native key={i} style={{ color: c[INKS[p.ink]] }}>{p.text}</Native>))}
      </Native>
    </View>
  )
})
