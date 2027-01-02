// The videos and images a Task made (Mobile M3d design §3) or a conversation names, and one of them by the piece.
import { count, numbersOf, oneOf, text, textsOf } from './fields'
import { isRecord } from './wire'

export interface OutputRow {
  /** Its name in the folder it was made in. */
  rel: string
  kind: 'video' | 'image'
  size: number
  mtimeMs: number
  /** What the computer could tell of it, by ffprobe's own names. */
  facts: { durationMs?: number; width?: number; height?: number; fps?: number; videoCodec?: string; audioCodec?: string }
  /** The folder it was made in is gone. */
  kept: boolean
}
export interface TaskOutputs {
  files: OutputRow[]
  /** How many there are, of which the computer lists the first. */
  total: number
  /** The computer stopped looking: there may be more. */
  cut: boolean
  /** How many went with the folder they were made in. */
  left: number
}

function rowOf(v: unknown): OutputRow | null {
  if (!isRecord(v) || !text(v.rel) || !text(v.kind)) return null
  const { size, mtimeMs } = numbersOf(v, ['size', 'mtimeMs'])
  const kind = oneOf(v.kind, ['video', 'image', 'other'], 'other')
  if (size === undefined || mtimeMs === undefined || kind === 'other') return null
  const f = isRecord(v.facts) ? v.facts : {}
  return { rel: v.rel, kind, size, mtimeMs, facts: { ...numbersOf(f, ['durationMs', 'width', 'height', 'fps']), ...textsOf(f, ['videoCodec', 'audioCodec']) }, kept: v.kept === true }
}

/** The answer of `tasks-media`. */
export function taskOutputs(body: unknown): TaskOutputs | null {
  if (!isRecord(body) || !Array.isArray(body.files)) return null
  const files = body.files.map(rowOf).filter((f) => f !== null)
  return { files, total: Math.max(files.length, count(body.total)), cut: body.cut === true, left: count(body.left) }
}

/** The answer of `sessions-media`: a file its conversation names, and what `sessions-media-chunk` is asked for it by. */
export function namedOutput(body: unknown): { file: string; row: OutputRow } | null {
  const row = rowOf(body)
  return row && isRecord(body) && text(body.file) ? { file: body.file, row } : null
}

export interface OutputPiece {
  /** Which file it is, whatever its name: with the size and the time, one version of it. */
  identity: string
  size: number
  mtimeMs: number
  /** It was written to while this was read. */
  changing: boolean
  offset: number
  base64: string
  /** Of the bytes, in hex. */
  sha256: string
}

/** The answer of `tasks-media-chunk` and `sessions-media-chunk`. */
export function outputPiece(body: unknown): OutputPiece | null {
  if (!isRecord(body)) return null
  const { identity, base64, sha256 } = textsOf(body, ['identity', 'base64', 'sha256'])
  const { size, mtimeMs, offset } = numbersOf(body, ['size', 'mtimeMs', 'offset'])
  if (identity === undefined || base64 === undefined || sha256 === undefined || size === undefined || mtimeMs === undefined || offset === undefined) return null
  return { identity, size, mtimeMs, changing: body.changing === true, offset, base64, sha256 }
}
