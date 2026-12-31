// Text in the sizes the mockups use. It grows with the person's own text size.
import type { ReactNode } from 'react'
import { Platform, Text as Native, useWindowDimensions, type TextProps, type TextStyle } from 'react-native'
import { flow, isLarge, linesIn, whole } from '../lib/words'
import { useLook } from './Look'
import type { Palette } from './theme'

/** Size, line height, weight and colour of each. */
const KINDS = {
  /** What a whole screen asks or says. */
  hero: [28, 38, '700', 'strong'],
  /** The name of a tab. */
  page: [28, 36, '700', 'strong'],
  /** Of a Job, on its own screen. */
  title: [26, 34, '700', 'strong'],
  sheet: [22, 29, '700', 'strong'],
  section: [15, 20, '600', 'strong'],
  /** A row's name. */
  name: [16, 22, '600', 'strong'],
  body: [15, 23, '400', 'text'],
  sub: [14, 20, '400', 'dim'],
  small: [13, 19, '400', 'dim']
} as const satisfies Record<string, readonly [number, number, TextStyle['fontWeight'], keyof Palette]>

export type TextKind = keyof typeof KINDS
const TITLES: ReadonlySet<TextKind> = new Set<TextKind>(['hero', 'page', 'title', 'sheet', 'section'])

export const MONO = 'IBM Plex Mono'

/** What stands side by side is then one above another. */
export const useLarge = (): boolean => isLarge(useWindowDimensions().fontScale)

/** What an empty field says, its words kept whole as `Text` keeps them. A screen reader has the field's own label. */
export const hint = (said: string): string => (Platform.OS === 'android' ? whole(said) : said)

export function Text({
  as = 'body',
  colour,
  mono,
  center,
  asWritten,
  style,
  children,
  ...rest
}: TextProps & { as?: TextKind; colour?: keyof Palette; mono?: boolean; center?: boolean; /** By somebody, not by this app: its lines end where they did. */ asWritten?: boolean; children?: ReactNode }): ReactNode {
  const { c } = useLook()
  const { fontScale } = useWindowDimensions()
  const [fontSize, lineHeight, fontWeight, ink] = KINDS[as]
  // What does not grow with the rest keeps its one line, and so does what is cut at its head, which Android does to one alone
  const free = rest.maxFontSizeMultiplier == null && !rest.adjustsFontSizeToFit && rest.ellipsizeMode === undefined
  const lines = rest.numberOfLines && free ? linesIn(rest.numberOfLines, fontScale) : rest.numberOfLines
  const said = typeof children !== 'string' || rest.selectable || lines === 1 ? null : asWritten ? children : mono ? null : flow(children, fontScale)
  const drawn = said !== null && Platform.OS === 'android' ? whole(said) : said
  return (
    <Native
      accessibilityRole={TITLES.has(as) ? 'header' : undefined}
      lineBreakStrategyIOS="hangul-word"
      accessibilityLabel={drawn === said ? undefined : (said ?? undefined)}
      {...rest}
      numberOfLines={lines}
      style={[{ fontSize, lineHeight, fontWeight, color: c[colour ?? ink] }, mono && { fontFamily: MONO, fontWeight: '400' }, center && { textAlign: 'center' }, style]}
    >
      {drawn ?? children}
    </Native>
  )
}
