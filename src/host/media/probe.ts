// A media file's facts, read on the remote with ffprobe (remote render and outputs design §7.6). ffprobe is the
// remote's own: Astera finds it on the PATH the person's login shell builds and installs nothing. It is given one
// absolute path that the read rules already resolved, never a shell line, and it is told which reader to use from the
// file's extension: left to guess, an older ffprobe takes a text file named clip.mp4 for a playlist and opens whatever
// the playlist names, inside the project or not (A5). With the reader named, such a file simply fails to parse.

import { execFile } from 'node:child_process'
import { constants, promises as fs } from 'node:fs'
import path from 'node:path'
import { mediaExtOf } from '../../core/files/media'
import type { MediaFacts } from '../../core/remote/outputs'
import type { LoginPathCache } from '../../core/sessions/loginPath'

/** One ffprobe run is killed after this long. */
export const FFPROBE_TIMEOUT_MS = 5_000
/** One ffprobe run may print this much; more is a failure, not an answer. */
export const FFPROBE_OUTPUT_MAX = 256 * 1024
/** ffprobe runs at once; a further one waits. */
export const FFPROBE_AT_ONCE = 2
/** After ffprobe was looked for and not found, it is looked for again no sooner than this (a person may install it
 *  while the Host runs). */
export const FFPROBE_FIND_AGAIN_MS = 60_000

/** The container reader for a QuickTime-family file. `enable_drefs 0` keeps a file from naming another to read. */
const MOV = ['-f', 'mov', '-enable_drefs', '0']
/** Extension → the reader ffprobe is told to use. One entry for every extension of the media table
 *  (core/files/media.ts MEDIA), checked by the test; avif is read by the mov reader. */
const READERS: Record<string, readonly string[]> = {
  mp4: MOV,
  mov: MOV,
  m4v: MOV,
  avif: MOV,
  webm: ['-f', 'matroska'],
  png: ['-f', 'png_pipe'],
  jpg: ['-f', 'jpeg_pipe'],
  jpeg: ['-f', 'jpeg_pipe'],
  webp: ['-f', 'webp_pipe'],
  gif: ['-f', 'gif'],
  bmp: ['-f', 'bmp_pipe'],
  ico: ['-f', 'ico']
}

/** The arguments ffprobe is run with for `realPath`, or null for an extension it is never run for. Only the `file`
 *  protocol may be opened, and the path goes behind `file:` after `-i`, so a name that starts with a dash or holds a
 *  `%03d` is a file's name and nothing else. */
export function ffprobeArgs(realPath: string): string[] | null {
  const ext = mediaExtOf(realPath)
  const reader = Object.prototype.hasOwnProperty.call(READERS, ext) ? READERS[ext] : null
  if (!reader) return null
  return ['-v', 'error', '-protocol_whitelist', 'file', ...reader, '-print_format', 'json', '-show_format', '-show_streams', '-i', `file:${realPath}`]
}

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
const named = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

/** The facts in ffprobe's JSON: the length from the container, the first video stream's size, codec and frame rate,
 *  the first audio stream's codec. Whatever is missing or not a usable number is left out. */
export function factsOfProbe(json: unknown): MediaFacts {
  const facts: MediaFacts = {}
  if (typeof json !== 'object' || json === null) return facts
  const { format, streams } = json as { format?: { duration?: unknown } | null; streams?: unknown }
  const seconds = typeof format?.duration === 'string' || typeof format?.duration === 'number' ? Number(format.duration) : NaN
  if (Number.isFinite(seconds) && seconds >= 0) facts.durationMs = Math.round(seconds * 1000)
  const list = Array.isArray(streams) ? (streams as Array<Record<string, unknown> | null>) : []
  const video = list.find((s) => s?.codec_type === 'video')
  if (video) {
    const [w, h] = [positive(video.width), positive(video.height)]
    if (w !== null && h !== null) {
      facts.width = w
      facts.height = h
    }
    const codec = named(video.codec_name)
    if (codec !== null) facts.videoCodec = codec
    const rate = typeof video.avg_frame_rate === 'string' ? video.avg_frame_rate.match(/^(\d+)\/(\d+)$/) : null
    if (rate && Number(rate[1]) > 0 && Number(rate[2]) > 0) facts.fps = Math.round((Number(rate[1]) / Number(rate[2])) * 100) / 100
  }
  const audio = named(list.find((s) => s?.codec_type === 'audio')?.codec_name)
  if (audio !== null) facts.audioCodec = audio
  return facts
}

/** Runs `bin` and answers what it printed, or null when it failed, ran past `timeoutMs` or printed past `maxBytes`. */
export type ProbeRun = (bin: string, args: string[], o: { timeoutMs: number; maxBytes: number }) => Promise<string | null>

/** execFile, never a shell: the arguments reach ffprobe as they are. Either limit kills the process. */
export const execProbeRun: ProbeRun = (bin, args, o) =>
  new Promise((resolve) => {
    execFile(bin, args, { timeout: o.timeoutMs, maxBuffer: o.maxBytes, windowsHide: true, encoding: 'utf8', killSignal: 'SIGKILL' }, (err, stdout) =>
      resolve(err ? null : stdout)
    )
  })

export interface MediaProbe {
  /** The facts of the file at `realPath` (an absolute path the read rules resolved). 'no-ffprobe' when the remote has
   *  none; 'failed' when ffprobe could not read the file, or the file is of no kind it is run for. */
  probe(realPath: string): Promise<MediaFacts | 'no-ffprobe' | 'failed'>
}

export function createMediaProbe(d: { find(): Promise<string | null>; run?: ProbeRun; now?: () => number; log(m: string): void }): MediaProbe {
  const run = d.run ?? execProbeRun
  const now = d.now ?? Date.now
  let bin: string | null = null
  let missedAt: number | null = null
  let missLogged = false
  let finding: Promise<string | null> | null = null
  /** Where ffprobe is: found once and kept; after a miss, looked for again no sooner than FFPROBE_FIND_AGAIN_MS. */
  const locate = (): Promise<string | null> => {
    if (bin !== null) return Promise.resolve(bin)
    if (missedAt !== null && now() - missedAt < FFPROBE_FIND_AGAIN_MS) return Promise.resolve(null)
    finding ??= d
      .find()
      .catch(() => null)
      .then((at) => {
        finding = null
        if (at === null) {
          missedAt = now()
          if (!missLogged) d.log('no ffprobe on PATH: media facts are left out')
          missLogged = true
          return null
        }
        bin = at
        d.log(`ffprobe at ${at}`)
        return at
      })
    return finding
  }

  let busy = 0
  const waiting: Array<() => void> = []
  const inTurn = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (busy >= FFPROBE_AT_ONCE) await new Promise<void>((r) => waiting.push(r))
    else busy += 1
    try {
      return await fn()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else busy -= 1
    }
  }

  return {
    async probe(realPath) {
      const args = ffprobeArgs(realPath)
      if (args === null) return 'failed'
      const at = await locate()
      if (at === null) return 'no-ffprobe'
      try {
        const out = await inTurn(() => run(at, args, { timeoutMs: FFPROBE_TIMEOUT_MS, maxBytes: FFPROBE_OUTPUT_MAX }))
        return out === null ? 'failed' : factsOfProbe(JSON.parse(out))
      } catch {
        return 'failed'
      }
    }
  }
}

/** Where ffprobe is on this computer, or null: the first directory, the login shell's PATH before the service's own,
 *  that holds a regular file of that name which may be run. The full path is what gets run, never the bare name. */
export async function findFfprobe(a: { loginPath: Pick<LoginPathCache, 'fresh'>; env: NodeJS.ProcessEnv; platform: NodeJS.Platform }): Promise<string | null> {
  const win = a.platform === 'win32'
  const delimiter = win ? ';' : ':'
  const login = await a.loginPath.fresh().catch(() => null)
  // An entry that is not absolute (`.`, `bin`) names a place only against the folder the Host happens to run in: a
  // project could put a file called ffprobe there. Only absolute entries are looked in
  const dirs = [...(login ?? '').split(delimiter), ...(a.env.PATH ?? a.env.Path ?? '').split(delimiter)].filter((x) => x !== '' && path.isAbsolute(x))
  const name = win ? 'ffprobe.exe' : 'ffprobe'
  for (const dir of new Set(dirs)) {
    const at = path.join(dir, name)
    try {
      if (!(await fs.stat(at)).isFile()) continue
      if (!win) await fs.access(at, constants.X_OK)
      return at
    } catch {
      // not here, or not to be run: the next directory
    }
  }
  return null
}
