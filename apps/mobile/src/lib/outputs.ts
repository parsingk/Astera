// The videos and images a Task made, in words (Mobile M3d design §5): which of them a result shows, what one is, and why one
// is not shown.
import type { OutputRow, Said, TaskOutputs } from '../../../../packages/mobile-client/src'
import { codecLabel, durationText, sizeText } from '../../../../src/core/remote/outputs'
import type { IconName } from '../ui/Icon'
import type { Key, Say } from '../words'
import type { FilmState } from './film'

export type OutputsSaid =
  | { at: 'files'; /** All there are. */ count: number; /** The one shown as a picture. */ film: OutputRow | undefined; rows: OutputRow[]; /** Not listed. */ more: number; /** Gone with their folder. */ left: number }
  | { at: 'cannot'; key: Key; /** The computer it is about. */ name?: string; again?: true }

/** Null where there is nothing to say: none were made, it is not known yet, or the rest of the screen says why. */
export function outputsSaid(got: { value: TaskOutputs } | { problem: Said } | null): OutputsSaid | null {
  if (!got) return null
  if ('problem' in got) {
    const { say, on } = got.problem
    if (say === 'unknown') return { at: 'cannot', key: 'read.failed', again: true }
    if (on === undefined || (say !== 'not-reached' && say !== 'older-astera')) return null
    return { at: 'cannot', key: say === 'not-reached' ? 'outputs.offline' : 'outputs.older', name: on }
  }
  const { files, total, left } = got.value
  if (total === 0 && left === 0) return null
  const film = files.find((f) => f.kind === 'video')
  return { at: 'files', count: total, film, rows: files.filter((f) => f !== film), more: total - files.length, left }
}

const last = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1)
/** Its name, and its folder too where another of them has that name. */
export const nameIn = (files: readonly OutputRow[], f: OutputRow): string => (files.some((x) => x !== f && last(x.rel) === last(f.rel)) ? f.rel : last(f.rel))

/** Its path in the project, where the name a conversation has for it does not say that: another may have the name too. */
export const whereOf = (rel: string, said: string): string | undefined => (`/${said.replaceAll('\\', '/')}`.endsWith(`/${rel}`) ? undefined : rel)

/** With a decimal only where that tells something. */
export const sizeOf = (bytes: number): string => sizeText(bytes).replace(/^\d{2,}\.\d/, (n) => String(Math.round(Number(n))))
/** As a player counts, to the nearest second, and no film is none. */
export const clockOf = (ms: number): string => durationText(Math.max(Math.round(ms / 1000), Math.sign(ms)) * 1000)
export function lengthOf(ms: number, t: Say): string {
  const tenths = Math.round(ms / 100)
  return tenths < 600 ? t('film.seconds', { n: (tenths / 10).toFixed(1) }) : clockOf(ms)
}

type Dots = { width?: number; height?: number }
export const dotsOf = ({ width, height }: Dots): string => (width === undefined || height === undefined ? '' : `${width}×${height}`)
/** Under its name in a list. */
export const shortFacts = ({ kind, size, facts }: OutputRow): string =>
  [kind === 'image' ? dotsOf(facts) : facts.durationMs !== undefined && clockOf(facts.durationMs), sizeOf(size)].filter(Boolean).join(', ')

/** What a video is, each with its name. `found` is what the player found: not every computer can look into one. */
export function factLines({ facts }: OutputRow, found: { durationMs: number; width: number; height: number } | null, t: Say): Array<[title: string, said: string]> {
  const length = facts.durationMs ?? found?.durationMs
  const format = [facts.videoCodec && codecLabel(facts.videoCodec), facts.fps && `${Number(facts.fps.toFixed(2))}fps`].filter(Boolean).join(', ')
  const lines: Array<[Key, string]> = [
    ['film.length', length === undefined ? '' : lengthOf(length, t)],
    ['film.size', dotsOf(facts) || dotsOf(found ?? {})],
    ['film.format', format],
    // Only one who looked knows that it has none
    ['film.sound', facts.audioCodec ? t('film.sound.on') : facts.videoCodec ? t('film.sound.off') : '']
  ]
  return lines.flatMap(([title, said]) => (said ? [[t(title), said]] : []))
}

/** An image is drawn whole or not at all. */
const IMAGE_MAX = 30 << 20
export const tooLarge = (f: OutputRow): boolean => f.kind === 'image' && f.size > IMAGE_MAX

/** What the phone keeps free beside a file that is opened: the module's own number. */
const SPARE = 200 << 20
export type Stopped = Extract<FilmState, { at: 'ended' }>['why'] | 'format' | 'broken' | 'large'
/** `again`: from the list of files on, or this one. */
export interface StopSaid {
  icon: IconName
  title: string
  sub?: string
  again?: 'reopen' | 'retry'
  /** It can be saved all the same. */
  save?: true
}

export function stopSaid(why: Stopped, { kind, size }: OutputRow, t: Say): StopSaid {
  const own: IconName = kind === 'video' ? 'play' : 'image'
  const elsewhere = { icon: own, sub: t('file.elsewhere'), save: true } as const
  if (why === 'changed') return { icon: 'file', title: t('film.changed'), again: 'reopen' }
  if (why === 'full') return { icon: 'save', title: t('file.room'), sub: t('file.room.sub', { size: sizeOf(size + SPARE) }) }
  if (why === 'format') return { ...elsewhere, title: t(kind === 'video' ? 'film.unknown' : 'image.unknown') }
  if (why === 'large') return { ...elsewhere, title: t('image.large') }
  if (why === 'broken') return { icon: own, title: t('film.broken'), again: 'reopen' }
  if (why.say === 'gone' || why.say === 'not-allowed') return { icon: 'file', title: t('film.gone') }
  if (why.say === 'names-only') return { icon: 'lock', title: t('job.names') }
  if (why.say === 'older-astera' && why.on !== undefined) return { icon: 'pc', title: t('outputs.older', { name: why.on }) }
  return { icon: 'file', title: t('read.failed'), again: 'retry' }
}

/** Why a file could not be opened on this phone. */
export const whatFailed = (e: unknown): Extract<FilmState, { at: 'ended' }>['why'] => ((e as { code?: unknown } | null)?.code === 'NO_ROOM' ? 'full' : { say: 'unknown' })
