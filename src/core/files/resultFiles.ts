// The videos and images a Task made, on the machine it ran on (Mobile M3d design §3): looked for each time they are asked
// about, in its attempt's folder and where they were kept when that folder was removed. Nothing is written down. And those a
// conversation names, which are read the same way.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { heldIn } from '../git/held'
import { OUTPUTS_SHOWN, compareOutputs, type MediaFacts, type OutputFile } from '../remote/outputs'
import { keptDirOf, keptNoteOf, keptOf } from '../worktrees/keepOutputs'
import { askUntilAnswered, defaultActionPresenceCheck } from '../worktrees/presence'
import { mediaKindOf } from './media'
import { OUTPUT_SINCE_SLACK_MS, findOutputs, projectReadRules } from './outputs'
import { readChunk, type ChunkAnswer } from './remoteChunk'
import { answering, notFound, readablePath, realRootOf, refuse, type Refused } from './remoteFiles'
import { isPathWithin, isSamePath } from './tree'

/** Where a Task's files are: written in `folder` from `since` to `until`, which one under way has not. `base` is the commit
 *  its work began on. */
export interface OutputSpan {
  folder: string
  since: number
  until?: number
  base?: string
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

/** As another computer or a phone is told of them: where they lie is for this machine's own windows. */
export const withoutFolders = (m: TaskMedia): TaskMedia => ({ ...m, files: m.files.map(({ dir: _, ...f }) => f) })

export type PieceAsked = Parameters<typeof readChunk>[2]

export interface ResultFiles {
  /** `hidden`: files in the work folder that whoever asks is not to see. */
  list(span: OutputSpan, hidden?: (rel: string) => boolean): Promise<TaskMedia | Refused>
  chunk(span: OutputSpan, file: string, a: PieceAsked, hidden?: (rel: string) => boolean): Promise<ChunkAnswer | Refused>
  /** How many are kept of these folders, and how large. */
  kept(folders: readonly string[]): Promise<{ files: number; bytes: number }>
}

/** The videos and images under a folder by the names a conversation has for them, whoever made them and whenever. */
export interface NamedFiles {
  /** The one `name` says in `cwd`, a folder under `root`; else the newest under `root` whose path ends with it, since an agent
   *  often says no more than a file's last name. */
  named(root: string, cwd: string, name: string, hidden?: (rel: string) => boolean): Promise<TaskMediaFile | null>
  piece(root: string, rel: string, a: PieceAsked): Promise<ChunkAnswer | Refused>
}

/** How long a list waits for the lengths and sizes of what is in it: a file without them yet is listed without. */
const FACTS_MS = 3_000
const FACTS_KEPT = 200

export function createResultFiles(d: { probe?(real: string): Promise<MediaFacts | string>; factsMs?: number } = {}): ResultFiles & NamedFiles {
  const rules = projectReadRules()
  const inTime = (s: OutputSpan, mtimeMs: number): boolean =>
    mtimeMs >= s.since - OUTPUT_SINCE_SLACK_MS && (s.until === undefined || mtimeMs <= s.until + OUTPUT_SINCE_SLACK_MS)

  /** By the file as it is, so one written again is read again. */
  const facts = new Map<string, Promise<MediaFacts | undefined>>()
  const factsOf = (f: TaskMediaFile): Promise<MediaFacts | undefined> => {
    const key = [f.dir, f.rel, f.size, f.mtimeMs].join('\0')
    const known = facts.get(key)
    if (known) return known
    const read = async (): Promise<MediaFacts | undefined> => {
      const real = await readablePath(f.dir!, f.rel, { credentials: false })
      const said = typeof real === 'string' ? await d.probe!(real) : undefined
      return typeof said === 'object' && Object.keys(said).length > 0 ? said : undefined
    }
    const reading = read().catch(() => undefined)
    if (facts.size >= FACTS_KEPT) facts.delete(facts.keys().next().value!)
    facts.set(key, reading)
    return reading
  }
  const withFacts = async (files: TaskMediaFile[]): Promise<TaskMediaFile[]> => {
    if (!d.probe || files.length === 0) return files
    let timer: ReturnType<typeof setTimeout> | undefined
    const enough = new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), d.factsMs ?? FACTS_MS)))
    const got = await Promise.all(files.map((f) => Promise.race([factsOf(f), enough])))
    clearTimeout(timer)
    return files.map((f, i) => (got[i] ? { ...f, facts: got[i] } : f))
  }

  const found = async (s: OutputSpan, dir: string): Promise<{ files: OutputFile[]; cut: boolean }> => {
    const there = await askUntilAnswered(defaultActionPresenceCheck, dir)
    if (there === 'missing') return { files: [], cut: false }
    const all = await findOutputs({ root: dir, cwd: dir, since: s.since, realOf: (rel) => rules.realOf(dir, rel), closed: rules.closed })
    return { files: (all?.files ?? []).filter((f) => inTime(s, f.mtimeMs)), cut: all?.cut === true }
  }

  /** The look for a list follows no link, and `hidden` goes by the name: a file through a link is none. */
  const straight = async (dir: string, rel: string): Promise<string | Refused> => {
    const [root, real] = await Promise.all([realRootOf(dir), readablePath(dir, rel, { credentials: false })])
    if (typeof root !== 'string') return root
    if (typeof real !== 'string') return real
    return isSamePath(real, path.join(root, rel)) ? real : notFound(rel)
  }
  const piece = async (dir: string, rel: string, a: PieceAsked): Promise<ChunkAnswer | Refused> => {
    if (mediaKindOf(rel) === null) return refuse(400, 'NOT_MEDIA', 'only videos and images are read here')
    const real = await straight(dir, rel)
    return typeof real === 'string' ? readChunk(dir, rel, a, { credentials: false }) : real
  }

  return {
    list: (s, hidden) =>
      answering('', async () => {
        const [here, kept, note] = await Promise.all([found(s, s.folder), found(s, keptDirOf(s.folder)), keptNoteOf(s.folder)])
        // What a checkout or a merge wrote meanwhile is no result; what was kept was told apart when it was
        const held = here.files.length > 0 ? await heldIn(s.folder, s.base) : null
        const mine: TaskMediaFile[] = here.files.filter((f) => held!(f.rel) !== 'base' && !hidden?.(f.rel)).map((f) => ({ ...f, dir: s.folder }))
        const names = new Set(mine.map((f) => f.rel))
        const more: TaskMediaFile[] = kept.files.filter((f) => !names.has(f.rel)).map((f) => ({ ...f, kept: true, dir: keptDirOf(s.folder) }))
        const all = [...mine, ...more].sort(compareOutputs)
        return {
          total: all.length,
          cut: here.cut || kept.cut,
          files: await withFacts(all.slice(0, OUTPUTS_SHOWN)),
          ...(note && note.left > 0 ? { left: note.left } : {})
        }
      }),
    chunk: async (s, file, a, hidden) => {
      const here = hidden?.(file) ? notFound(file) : await piece(s.folder, file, a)
      const got = 'refused' in here && here.refused.status === 404 ? await piece(keptDirOf(s.folder), file, a) : here
      if ('refused' in got) return got.refused.code === 'ROOT_NOT_FOUND' ? notFound(file) : got
      if (inTime(s, got.mtimeMs)) return got
      // One being read was written again since, by work that is not this Task's
      return a.since ? refuse(409, 'FILE_REPLACED', 'the file was written again: open it again') : notFound(file)
    },
    kept: keptOf,
    named: async (root, cwd, name, hidden) => {
      const kind = mediaKindOf(name)
      if (kind === null) return null
      const said = path.resolve(cwd, name)
      const rel = path.relative(root, said).split(path.sep).join('/')
      if (isPathWithin(root, said) && !hidden?.(rel)) {
        const real = await straight(root, rel).catch(() => null)
        const st = typeof real === 'string' ? await fs.stat(real).catch(() => null) : null
        if (st?.isFile()) return (await withFacts([{ rel, kind, size: st.size, mtimeMs: st.mtimeMs, dir: root }]))[0]
      }
      const end = path.posix.normalize(name.split(path.sep).join('/'))
      if (path.isAbsolute(name) || end.startsWith('../')) return null
      const all = await findOutputs({ root, cwd: root, since: 0, realOf: (at) => rules.realOf(root, at), closed: rules.closed })
      const [newest] = (all?.files ?? []).filter((f) => `/${f.rel}`.endsWith(`/${end}`) && !hidden?.(f.rel)).sort((a, b) => b.mtimeMs - a.mtimeMs)
      return newest ? (await withFacts([{ ...newest, dir: root }]))[0] : null
    },
    piece
  }
}
