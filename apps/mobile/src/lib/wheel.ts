// The quiet hours, chosen by two wheels of half hours.
import type { Language, Say } from '../words'
import type { Prefs } from './prefs'
import { clock } from './time'

const STEP = 30
/** The clock of a day that has every hour once. */
const said = (minute: number, language: Language): string => clock(new Date(2026, 0, 15, 0, minute).getTime(), language)

export const halfHours = (language: Language): { minute: number; said: string }[] => Array.from({ length: (24 * 60) / STEP }, (_, i) => ({ minute: i * STEP, said: said(i * STEP, language) }))
export const nearest = (y: number, height: number, count: number): number => Math.min(count - 1, Math.max(0, Math.round(y / height)))
export const isNoTime = ({ on, from, to }: Prefs['quiet']): boolean => on && from === to
export const quietSaid = ({ on, from, to }: Prefs['quiet'], language: Language, t: Say): string => (on ? t('quiet.span', { from: said(from, language), to: said(to, language) }) : t('quiet.off'))
