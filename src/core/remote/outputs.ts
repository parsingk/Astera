// What a finished remote run made (remote render and outputs design §7.4 to §7.7): the videos and images found in its
// folder, the facts ffprobe read from each, and the one line the window writes them as. Pure: the Host fills these in
// and the window draws them, so both import this file.

import type { MediaKind } from '../files/media'

/** What ffprobe read from a media file (§7.6). Every field is there only when ffprobe gave a usable number or name. */
export interface MediaFacts {
  durationMs?: number
  width?: number
  height?: number
  /** ffprobe's own codec name (`h264`, `vp9`): codecLabel writes it for a person. */
  videoCodec?: string
  audioCodec?: string
  fps?: number
}

/** The facts in something another computer's Astera sent (a run's row, a `media-probe` answer), each kept only when it
 *  is of the kind the wording writes: a length of zero or more, a size or a rate above zero, a codec that is a name.
 *  Empty for anything else, so nothing downstream meets a codec that is not a string. */
export function mediaFactsOf(v: unknown): MediaFacts {
  const facts: MediaFacts = {}
  if (typeof v !== 'object' || v === null) return facts
  const b = v as Record<string, unknown>
  for (const k of ['durationMs', 'width', 'height', 'fps'] as const) {
    const n = b[k]
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && (k === 'durationMs' || n > 0)) facts[k] = n
  }
  for (const k of ['videoCodec', 'audioCodec'] as const) {
    const s = b[k]
    if (typeof s === 'string' && s !== '') facts[k] = s
  }
  return facts
}

/** One output: a video or image written while the run ran, by its path from the project's root (`/` between parts). */
export interface OutputFile {
  rel: string
  kind: MediaKind
  size: number
  mtimeMs: number
  /** Filled in after the scan, when the remote has ffprobe and it could read the file. */
  facts?: MediaFacts
}

/** A run's outputs: `total` counts every one found, `files` is the first OUTPUTS_SHOWN of them, and `cut` says the
 *  search stopped at one of its limits, so there may be more than `total`. */
export interface RunOutputs {
  total: number
  cut: boolean
  files: OutputFile[]
}

export interface TaskMediaFile extends OutputFile {
  /** Its work folder is gone, and it was kept from it. */
  kept?: true
  /** The folder `rel` is in. For this machine's own windows only. */
  dir?: string
}
export interface TaskMedia {
  /** How many there are; `files` has the first twenty. */
  total: number
  /** The look stopped at its limit: there may be more. */
  cut: boolean
  /** How many went with the folder, past the twenty that are kept of one. */
  left?: number
  files: TaskMediaFile[]
}

/** How many outputs a run's row carries and its strip lists; the rest are a count. */
export const OUTPUTS_SHOWN = 20

/** A person's computer may ask a Runtime for a media file's facts (`media-probe`), and for the project file a printed
 *  path names (`files-link`). Each is behind its own capability, so an older Host is never asked. */
export const SERVER_MEDIA_CAPABILITY = 'remote.media-probe'
export const SERVER_MEDIA_READS = ['media-probe'] as const
export const SERVER_LINK_CAPABILITY = 'remote.files-link'
export const SERVER_LINK_READS = ['files-link'] as const
/** The videos and images a Task made (Mobile M3d design §3), also of one handed over by the computer that asks. */
export const TASK_MEDIA_CAPABILITY = 'remote.task-media'
export const TASK_MEDIA_READS = ['tasks-media', 'tasks-media-chunk'] as const

const byName = new Intl.Collator('en', { numeric: true })

/** Videos before images, then by path with a number in a name read as a number (frame-2 before frame-10). */
export function compareOutputs(a: Pick<OutputFile, 'rel' | 'kind'>, b: Pick<OutputFile, 'rel' | 'kind'>): number {
  if (a.kind !== b.kind) return a.kind === 'video' ? -1 : 1
  return byName.compare(a.rel, b.rel)
}

const CODEC_LABELS: Record<string, string> = {
  h264: 'H.264',
  hevc: 'HEVC',
  prores: 'ProRes',
  vp9: 'VP9',
  vp8: 'VP8',
  av1: 'AV1',
  mjpeg: 'MJPEG',
  png: 'PNG'
}

/** A codec as a person writes it; one outside the table in capitals. */
export const codecLabel = (name: string): string => CODEC_LABELS[name.toLowerCase()] ?? name.toUpperCase()

/** A length as `m:ss`, or `h:mm:ss` from an hour: whole seconds, rounded down, as a player's clock shows it. */
export function durationText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const s = String(total % 60).padStart(2, '0')
  const m = Math.floor(total / 60) % 60
  const h = Math.floor(total / 3600)
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/** A size as `284 KB`, `12.4 MB`, `1.8 GB`: whole kilobytes, one decimal from a megabyte. A value that would round to
 *  a unit's thousand-and-twenty-four is written in the next unit instead. */
export function sizeText(bytes: number): string {
  const n = Math.max(0, bytes)
  if (n < 1024) return `${Math.round(n)} B`
  const kb = Math.round(n / 1024)
  if (kb < 1024) return `${kb} KB`
  const mb = (n / 1024 ** 2).toFixed(1)
  if (Number(mb) < 1024) return `${mb} MB`
  return `${(n / 1024 ** 3).toFixed(1)} GB`
}

/** The facts of a media file on one line: length, resolution, codec, size, each only when known. An image has no
 *  length and no codec worth naming (its extension says it). Empty when nothing is known. */
export function factsLine(f: { kind: MediaKind; size?: number; facts?: MediaFacts | null }): string {
  const facts = f.facts ?? {}
  const parts: string[] = []
  if (f.kind === 'video' && facts.durationMs !== undefined) parts.push(durationText(facts.durationMs))
  if (facts.width !== undefined && facts.height !== undefined) parts.push(`${facts.width}×${facts.height}`)
  if (f.kind === 'video' && facts.videoCodec !== undefined) parts.push(codecLabel(facts.videoCodec))
  if (f.size !== undefined) parts.push(sizeText(f.size))
  return parts.join(' · ')
}
