// A project's uncommitted changes and one file's diff (remote files design, Git): `files changes` and `files diff`.
// Against HEAD, untracked files included, for a project that may sit below its repository's top: git runs at the top
// with the project's folder as its pathspec, and every path in the answer is the project's own (the folder's prefix
// dropped). A file is named by an id, never by a path the caller sends, as for a Run's changed files (changes.ts).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { PLAIN_WORDS, git } from '../worktrees/git'
import type { GitRun } from './range'
import { DIFF_MAX_BYTES, PLAIN, QUOTEPATH_OFF, boundedDiff, fileIdOf, readChanges, readFileDiff, totalOf } from './changes'
import { CHANGES_MAX_FILES, type ChangedFile } from './changedFile'
import { looksBinary } from '../files/textMatch'

const TIMEOUT_MS = 30_000
const defaultRun: GitRun = (args, opts) => git(args, opts)

type NoGit = { git: null; reason: 'not-a-repository' | 'git-failed' }

/** Where the project sits in its repository, and what HEAD is there. */
interface Place {
  top: string
  /** The project's folder from the top, with a trailing `/`; empty when the project is the top. */
  prefix: string
  head: string | null
  branch: string | null
  /** What the changes are against: HEAD, or with no commit yet the repository's empty tree, so every file is added. */
  base: string
}

/** One listed change: the file as the project names it, and the repository's own paths git is asked with. */
interface Entry {
  file: ChangedFile
  repoPath: string
  repoOldPath?: string
  untracked: boolean
}

async function placeOf(root: string, run: GitRun): Promise<Place | NoGit> {
  const where = await run(['rev-parse', '--show-toplevel', '--show-prefix'], { cwd: root, timeoutMs: TIMEOUT_MS, trim: false, env: PLAIN_WORDS })
  if (!where.ok)
    return { git: null, reason: /not a git repository/i.test(where.stderr) ? 'not-a-repository' : 'git-failed' }
  const [top, prefix = ''] = where.stdout.split('\n')
  const opts = { cwd: top, timeoutMs: TIMEOUT_MS }
  const [head, branch] = await Promise.all([
    run(['rev-parse', '--verify', '-q', 'HEAD'], opts),
    run(['symbolic-ref', '-q', '--short', 'HEAD'], opts)
  ])
  const at = head.ok ? head.stdout.trim() : null
  let base = at
  if (base === null) {
    // Asked of the repository, since a sha256 one has another empty tree (final review M4). git maps /dev/null on Windows
    const empty = await run(['hash-object', '-t', 'tree', '/dev/null'], opts)
    if (!empty.ok) return { git: null, reason: 'git-failed' }
    base = empty.stdout.trim()
  }
  return { top, prefix, head: at, branch: branch.ok ? branch.stdout.trim() : null, base }
}

/** The lines git counts in an added text file: an unterminated last line counts. */
const lineCount = (text: string): number => (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0))

/** A listed change with its counts: an untracked file's lines when it is a text file a diff could show whole, nothing
 *  read through a link (git shows a link as its target's name, never the target's content). Read only for a file an
 *  answer carries, since the untracked files nobody ignored can be thousands (final review I2). */
async function counted(top: string, entry: Entry): Promise<ChangedFile> {
  if (!entry.untracked) return entry.file
  const file: ChangedFile = { ...entry.file }
  try {
    const abs = path.join(top, ...entry.repoPath.split('/'))
    const st = await fs.lstat(abs)
    if (!st.isFile() || st.size > DIFF_MAX_BYTES) return file
    const buf = await fs.readFile(abs)
    if (looksBinary(buf)) file.binary = true
    else {
      file.additions = lineCount(buf.toString('utf8'))
      file.deletions = 0
    }
  } catch {
    // gone since git listed it: still listed, without counts
  }
  return file
}

async function listProject(root: string, run: GitRun): Promise<{ place: Place; entries: Entry[]; total: number } | NoGit> {
  const place = await placeOf(root, run)
  if ('git' in place) return place
  const pathspec = place.prefix || '.'
  const [tracked, others] = await Promise.all([
    readChanges(place.top, place.base, null, run, { pathspec }),
    run([...QUOTEPATH_OFF, 'ls-files', '--others', '--exclude-standard', '-z', '--', pathspec], {
      cwd: place.top,
      timeoutMs: TIMEOUT_MS,
      trim: false
    })
  ])
  if (tracked === null || !others.ok) return { git: null, reason: 'git-failed' }
  const rel = (p: string): string => (p.startsWith(place.prefix) ? p.slice(place.prefix.length) : p)
  const entries: Entry[] = tracked.map((f) => {
    const file: ChangedFile = { ...f, path: rel(f.path), ...(f.oldPath !== undefined ? { oldPath: rel(f.oldPath) } : {}) }
    file.id = fileIdOf(file)
    return { file, repoPath: f.path, ...(f.oldPath !== undefined ? { repoOldPath: f.oldPath } : {}), untracked: false }
  })
  // A nested repository is listed as its folder, with a trailing `/`: it is not a file this can diff
  const untracked = others.stdout.split('\0').filter((p) => p !== '' && !p.endsWith('/'))
  for (const p of untracked) {
    const relPath = rel(p)
    entries.push({ file: { id: fileIdOf({ status: 'added', path: relPath }), path: relPath, status: 'added' }, repoPath: p, untracked: true })
  }
  return { place, entries, total: totalOf(tracked) - tracked.length + entries.length }
}

export async function readProjectChanges(
  root: string,
  run: GitRun = defaultRun
): Promise<{ git: { branch: string | null; head: string | null; files: ChangedFile[]; total: number } } | NoGit> {
  const listed = await listProject(root, run)
  if ('git' in listed) return listed
  const { place, entries, total } = listed
  // One at a time: up to CHANGES_MAX_FILES reads of up to DIFF_MAX_BYTES each are not held at once
  const files: ChangedFile[] = []
  for (const e of entries.slice(0, CHANGES_MAX_FILES)) files.push(await counted(place.top, e))
  return { git: { branch: place.branch, head: place.head, files, total } }
}

export async function readProjectFileDiff(
  root: string,
  fileId: string,
  run: GitRun = defaultRun
): Promise<{ file: ChangedFile; diff: string; truncated: boolean } | { notChanged: true } | NoGit> {
  const listed = await listProject(root, run)
  if ('git' in listed) return listed
  const entry = listed.entries.find((e) => e.file.id === fileId)
  if (!entry) return { notChanged: true }
  const { top, base } = listed.place
  const d = entry.untracked
    ? // `--no-index` exits 1 when the two differ, which a new file always does
      await boundedDiff([...QUOTEPATH_OFF, 'diff', ...PLAIN, '--no-index', '--', '/dev/null', entry.repoPath], top, { okExit: [0, 1] })
    : await readFileDiff(top, base, null, {
        ...entry.file,
        path: entry.repoPath,
        ...(entry.repoOldPath !== undefined ? { oldPath: entry.repoOldPath } : {})
      })
  if (d === null) return { git: null, reason: 'git-failed' }
  return { file: await counted(top, entry), ...d }
}
