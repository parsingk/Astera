import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { colours, type Palette } from './theme'

const channel = (v: number): number => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const light = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16) / 255))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const GROUNDS = ['ground', 'card', 'fill', 'sheet'] as const
const ON: ReadonlyArray<readonly [keyof Palette, readonly (keyof Palette)[]]> = [
  ['strong', [...GROUNDS, 'accentSoft']],
  ['text', GROUNDS],
  ['dim', GROUNDS],
  ['accent', ['ground', 'card', 'sheet', 'accentSoft']],
  ['onAccent', ['accent']],
  ['good', ['ground', 'card', 'goodSoft', 'added']],
  ['warn', ['ground', 'card', 'warnSoft']],
  ['bad', ['ground', 'card', 'badSoft', 'removed']],
  ...(['text', 'dim', 'codeWord', 'codeName', 'codeString'] as const).map((ink) => [ink, ['ground', 'added', 'removed']] as const)
]

describe.each(['dark', 'light'] as const)('%s', (mode) => {
  it.each(ON.flatMap(([ink, grounds]) => grounds.map((g) => [ink, g] as const)))('%s can be read on %s', (ink, ground) => {
    expect(contrast(colours[mode][ink], colours[mode][ground])).toBeGreaterThanOrEqual(4.5)
  })
})

it('is the ground the app starts on', () =>
  expect(readFileSync(new URL('../../app.config.ts', import.meta.url), 'utf8')).toContain(`ground = { light: '${colours.light.ground}', dark: '${colours.dark.ground}' }`))
