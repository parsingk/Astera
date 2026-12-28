// What a finished remote run made (remote render and outputs design §7.4). When a run ends, the Host looks once through
// the run's folder for videos and images written while it ran and keeps the list on the run's row; nothing is written
// to disk and nobody had to say where the outputs go. The look is bounded on every side (A3): a count of entries, a
// depth, a time, no link followed, and the folders a render never writes to are not entered. Then, when the remote has
// ffprobe, the files listed (twenty at most, never the thousands a frame render writes) get their facts.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { mediaKindOf } from '../../core/files/media'
import { readablePath, realRootOf } from '../../core/files/remoteFiles'
import { isCredentialFile } from '../../core/files/textMatch'
import { OUTPUTS_SHOWN, compareOutputs, type OutputFile, type RunOutputs } from '../../core/remote/outputs'
import type { MediaProbe } from '../media/probe'

/** Where the scan stops: entries looked at, levels below the run's folder (its own files are level 1), and time. */
export const OUTPUT_SCAN_LIMITS = { entries: 20_000, depth: 8, ms: 2_000 } as const
/** Folders the scan does not enter, beside every folder whose name starts with a dot. `dist`, `build` and `out` are
 *  entered: renders write there. */
export const OUTPUT_SKIP_DIRS: readonly string[] = ['.git', 'node_modules', '.venv', 'venv', '__pycache__']
/** A file counts when it was written at or after the run's start less this: some file systems keep whole seconds. */
export const OUTPUT_SINCE_SLACK_MS = 2_000

type Limits = { entries: number; depth: number; ms: number }
const skipped = (name: string): boolean => name.startsWith('.') || OUTPUT_SKIP_DIRS.includes(name)

/** The project's read rules as a run's outputs meet them (an agent's reader: no credential file). `realOf` is the whole
 *  rule for one path from the project's root, the root itself as the empty path: every segment listed as written, the
 *  real path inside the project and out of `.git`. `closed` is the part of it a name alone decides. */
export function projectReadRules(): { realOf(root: string, rel: string): Promise<string | null>; closed(real: string): boolean } {
  return {
    realOf: async (root, rel) => {
      const real = rel === '' ? await realRootOf(root) : await readablePath(root, rel, { credentials: false })
      return typeof real === 'string' ? real : null
    },
    closed: isCredentialFile
  }
}

/** The media under `cwd` written since `since`, or null when there is none. Breadth first, so a cap cuts the deep
 *  folders rather than the ones a person looks in first.
 *
 *  The project's read rules are asked once, of the run's folder (`realOf`, by its path from the root, the root as the
 *  empty path): null there and nothing is listed. They are not asked again of each file, because they list every folder
 *  above a path, and a folder of frames would be listed once per frame. Below the run's folder the scan itself keeps
 *  what those rules keep: it takes names only as a folder lists them, follows no link, so a file's real path is the
 *  folder's plus the names walked, and enters no folder whose name starts with a dot (`.git` among them). What is left
 *  is the rule a name decides, `closed`, asked of each file's real path: a file it closes is neither listed nor counted.
 *  Rejects only when `cwd` itself cannot be opened. */
export async function scanOutputs(a: {
  root: string
  cwd: string
  since: number
  realOf(rel: string): Promise<string | null>
  closed?(real: string): boolean
  limits?: Limits
  now?: () => number
}): Promise<RunOutputs | null> {
  const limits = a.limits ?? OUTPUT_SCAN_LIMITS
  const now = a.now ?? Date.now
  const fromRoot = path.relative(a.root, a.cwd)
  // A run started outside its project has no project files to list
  if (fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) return null
  const realCwd = await a.realOf(fromRoot.split(path.sep).join('/'))
  if (realCwd === null) return null
  const closed = (real: string): boolean => {
    try {
      return a.closed?.(real) === true
    } catch {
      return true // a rule that cannot say is a no for that file
    }
  }
  const started = now()
  const earliest = a.since - OUTPUT_SINCE_SLACK_MS
  const found: OutputFile[] = []
  let looked = 0
  let cut = false
  const over = (): boolean => looked >= limits.entries || now() - started >= limits.ms
  const queue: Array<{ dir: string; depth: number }> = [{ dir: a.cwd, depth: 1 }]
  scan: for (let i = 0; i < queue.length; i += 1) {
    const { dir, depth } = queue[i]
    if (over()) {
      cut = true
      break
    }
    let handle: Awaited<ReturnType<typeof fs.opendir>>
    try {
      // opendir, not readdir: a folder of a million frames is read an entry at a time and left at the cap
      handle = await fs.opendir(dir)
    } catch (e) {
      if (i === 0) throw e
      continue // gone, or not to be read: the rest is still worth listing
    }
    try {
      for await (const entry of handle) {
        if (over()) {
          cut = true
          break scan
        }
        looked += 1
        // A link is never followed and never listed, whatever it points at
        if (entry.isSymbolicLink()) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (skipped(entry.name)) continue
          if (depth >= limits.depth) cut = true
          else queue.push({ dir: full, depth: depth + 1 })
          continue
        }
        if (!entry.isFile()) continue
        const kind = mediaKindOf(entry.name)
        if (kind === null) continue
        const st = await fs.lstat(full).catch(() => null)
        if (!st || !st.isFile() || st.mtimeMs < earliest) continue
        if (closed(path.join(realCwd, path.relative(a.cwd, full)))) continue
        found.push({ rel: path.relative(a.root, full).split(path.sep).join('/'), kind, size: st.size, mtimeMs: st.mtimeMs })
      }
    } finally {
      await handle.close().catch(() => {})
    }
  }
  if (found.length === 0) return null
  found.sort(compareOutputs)
  return { total: found.length, cut, files: found.slice(0, OUTPUTS_SHOWN) }
}

/** How many of a run's listed outputs are probed at once. */
const PROBE_BATCH = 2

/** The outputs of the Host's runs: `recordExit` is told of each run that ended (host/index.ts, beside the test
 *  results) and never rejects. `set` puts the list on the run's row, once after the scan and again after each batch of
 *  facts, so a window watching the project sees the rows at once and the facts as they come. */
export function createRunOutputs(d: {
  /** The project's read rules: the real path of `rel` under `root` (the root itself as the empty path), or null when
   *  it may not be read; and the part of them a name alone decides (projectReadRules). */
  realOf(root: string, rel: string): Promise<string | null>
  closed?(real: string): boolean
  probe: MediaProbe
  set(runId: string, o: RunOutputs): void
  /** Whether the run is still held: one that was dismissed, or whose seat ▶ took, has no row for its outputs, and
   *  nothing more is read for it. */
  held(runId: string): boolean
  log(m: string): void
  limits?: Limits
  now?: () => number
}): { recordExit(s: { runId: string; projectPath: string; startedAt: number }, cwd: string): Promise<void> } {
  return {
    async recordExit(s, cwd) {
      try {
        const root = s.projectPath
        const scanned = await scanOutputs({ root, cwd, since: s.startedAt, realOf: (rel) => d.realOf(root, rel), closed: d.closed, limits: d.limits, now: d.now })
        if (scanned === null || !d.held(s.runId)) return
        d.set(s.runId, scanned)
        let files = scanned.files
        for (let i = 0; i < files.length; i += PROBE_BATCH) {
          // Let go while the last batch was read: its probes would only keep an open tab's own question waiting
          if (!d.held(s.runId)) return
          const batch = files.slice(i, i + PROBE_BATCH)
          const answers = await Promise.all(
            batch.map(async (f) => {
              const real = await d.realOf(root, f.rel)
              return real === null ? ('failed' as const) : d.probe.probe(real)
            })
          )
          // No ffprobe on this computer: the rows stay as they are, with their sizes
          if (answers.includes('no-ffprobe')) return
          let learned = false
          const next = files.slice()
          answers.forEach((facts, n) => {
            if (typeof facts === 'string' || Object.keys(facts).length === 0) return
            next[i + n] = { ...files[i + n], facts }
            learned = true
          })
          if (!learned) continue
          if (!d.held(s.runId)) return
          files = next
          d.set(s.runId, { ...scanned, files })
        }
      } catch (e) {
        d.log(`outputs of run ${s.runId}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
}
