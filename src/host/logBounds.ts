// The Host's logs that grew without end (remote logs and diagnosis design §5.10): its own stderr, which is only rotated
// when a Host is started, and the language servers' logs, one for each folder a server ever ran in. The transcripts of
// outside reviews have their rule where they are written (core/orchestration/exec/externalReviewIo.ts).
import { closeSync, copyFileSync, fstatSync, openSync, promises as fs, readSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { lspLogsDir, olderPart } from '../core/log/logFiles'
import { sizeText } from '../core/remote/outputs'

/** What `host-stderr.log` may hold while its Host runs. */
export const HOST_STDERR_LIVE_MAX = 2 * 1024 * 1024
/** What of it stays in the file when it cannot be moved: one part in this many. */
const KEPT_IN_PLACE = 5
const STDERR_EVERY_MS = 10 * 60_000
/** How long a language server's log is kept after its last line. */
export const LSP_LOG_KEEP_MS = 30 * 24 * 60 * 60_000
const LSP_EVERY_MS = 24 * 60 * 60_000

/** The last whole lines of a file, `max` bytes of them at most. */
function endOf(file: string, size: number, max: number): Buffer {
  const fd = openSync(file, 'r')
  try {
    const from = Math.max(0, size - max - 1)
    const buf = Buffer.alloc(size - from)
    const read = buf.subarray(0, readSync(fd, buf, 0, buf.length, from))
    return from === 0 ? read : read.subarray(read.indexOf(0x0a) + 1)
  } finally {
    closeSync(fd)
  }
}

/** Moves what this process's stderr has written to `<file>.1` and starts the file again, once it is over `max`. Only when
 *  `fd` is that file: under a service the stderr is the service's. The descriptor was opened to append by whoever started
 *  this Host, so it cannot be given another file, and the next write after the cut lands at the top. True when it did.
 *  Synchronous: a line written between the copy and the cut would be lost. So of a file that grew far past `max` meanwhile
 *  only the end is copied. Where the older part cannot be written (a full disk) the last lines stay at the top of the file
 *  itself: a log that cannot be kept must not go on filling that disk. Never throws. */
export function cutOwnStderr(a: { file: string; fd: number; max: number }): boolean {
  try {
    const own = fstatSync(a.fd, { bigint: true })
    if (own.size <= BigInt(a.max)) return false
    const there = statSync(a.file, { bigint: true })
    if (own.ino !== there.ino || own.dev !== there.dev) return false
    const size = Number(there.size)
    let kept: Buffer = Buffer.alloc(0)
    try {
      if (size <= a.max * 2) copyFileSync(a.file, olderPart(a.file))
      else writeFileSync(olderPart(a.file), endOf(a.file, size, a.max))
    } catch {
      kept = endOf(a.file, size, Math.floor(a.max / KEPT_IN_PLACE))
    }
    if (kept.length > 0) writeFileSync(a.file, kept)
    else truncateSync(a.file, 0)
    return true
  } catch {
    // Not there, not kept, or a stderr that is no file: left as it is and looked at again
    return false
  }
}

/** Removes the logs no language server wrote to for `keepMs`, both parts of one or neither, and says how many files went. */
export async function sweepLspLogs(a: { dir: string; now: number; keepMs: number; inUse(): readonly string[] }): Promise<{ files: number; bytes: number }> {
  const gone = { files: 0, bytes: 0 }
  const names = await fs.readdir(a.dir).catch(() => [] as string[])
  const used = new Set(a.inUse())
  for (const base of new Set(names.flatMap((n) => /^(.+\.log)(?:\.1)?$/.exec(n)?.[1] ?? []))) {
    const file = path.join(a.dir, base)
    if (used.has(file)) continue
    const parts = (await Promise.all([file, olderPart(file)].map(async (p) => ({ p, st: await fs.stat(p).catch(() => null) })))).filter((x) => x.st?.isFile())
    if (parts.length === 0 || parts.some((x) => a.now - (x.st?.mtimeMs ?? a.now) < a.keepMs)) continue
    for (const x of parts) {
      if (!(await fs.rm(x.p).then(() => true, () => false))) continue
      gone.files++
      gone.bytes += x.st?.size ?? 0
    }
  }
  return gone
}

/** Both, now and for as long as the Host lives, on timers that never keep it alive. A line in the log only for what it did. */
export function keepLogsBounded(d: {
  profileDir: string
  log(m: string): void
  /** The files the running language servers write. */
  inUse(): readonly string[]
  /** Test injection. */
  every?(ms: number, fn: () => void): () => void
  cut?(a: { file: string; fd: number; max: number }): boolean
}): { stop(): void; settled(): Promise<void> } {
  const every =
    d.every ??
    ((ms: number, fn: () => void): (() => void) => {
      const t = setInterval(fn, ms)
      t.unref()
      return () => clearInterval(t)
    })
  const stderr = (): void => {
    if ((d.cut ?? cutOwnStderr)({ file: path.join(d.profileDir, 'host', 'host-stderr.log'), fd: 2, max: HOST_STDERR_LIVE_MAX }))
      d.log(`logs: host-stderr.log passed ${sizeText(HOST_STDERR_LIVE_MAX)}; it goes on in a new file, what was there is in host-stderr.log.1`)
  }
  let sweeping: Promise<void> = Promise.resolve()
  const sweep = (): void => {
    sweeping = sweeping
      .then(() => sweepLspLogs({ dir: lspLogsDir(d.profileDir), now: Date.now(), keepMs: LSP_LOG_KEEP_MS, inUse: d.inUse }))
      .then(({ files, bytes }) => {
        if (files > 0) d.log(`logs: ${files} language server log${files === 1 ? '' : 's'} unused for 30 days removed (${sizeText(bytes)})`)
      })
      .catch((e: unknown) => d.log(`logs: the language server logs could not be looked through: ${e instanceof Error ? e.message : String(e)}`))
  }
  stderr()
  sweep()
  const stops = [every(STDERR_EVERY_MS, stderr), every(LSP_EVERY_MS, sweep)]
  return { stop: () => stops.forEach((s) => s()), settled: () => sweeping }
}
