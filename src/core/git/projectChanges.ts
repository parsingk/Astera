// A project's uncommitted changes and one file's diff (remote files design, Git): `files changes` and `files diff`.
// Against HEAD, untracked files included, for a project that may sit below its repository's top: git runs at the top
// with the project's folder as its pathspec, and every path in the answer is the project's own (the folder's prefix
// dropped). A file is named by an id, never by a path the caller sends, as for a Run's changed files (changes.ts).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git } from '../worktrees/git'
import type { GitRun } from './range'
import { DIFF_MAX_BYTES, PLAIN, QUOTEPATH_OFF, boundedDiff, fileIdOf, readChanges, readFileDiff, totalOf } from './changes'
import { CHANGES_MAX_FILES, type ChangedFile } from './changedFile'
import { looksBinary } from '../files/textMatch'

/** git's empty tree: what a repository with no commit yet is compared with, so every file in it is added. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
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
}

/** One listed change: the file as the project names it, and the repository's own paths git is asked with. */
interface Entry {
  file: ChangedFile
  repoPath: string
  repoOldPath?: string
  untracked: boolean
}

async function placeOf(root: string, run: GitRun): Promise<Place | NoGit> {
  const where = await run(['rev-parse', '--show-toplevel', '--show-prefix'], { cwd: root, timeoutMs: TIMEOUT_MS, trim: false })
  if (!where.ok)
    return { git: null, reason: /not a git repository/i.test(where.stderr) ? 'not-a-repository' : 'git-failed' }
  const [top, prefix = ''] = where.stdout.split('\n')
  const opts = { cwd: top, timeoutMs: TIMEOUT_MS }
  const [head, branch] = await Promise.all([
    run(['rev-parse', '--verify', '-q', 'HEAD'], opts),
    run(['symbolic-ref', '-q', '--short', 'HEAD'], opts)
  ])
  return { top, prefix, head: head.ok ? head.stdout.trim() : null, branch: branch.ok ? branch.stdout.trim() : null }
}

/** The lines git counts in an added text file: an unterminated last line counts. */
const lineCount = (text: string): number => (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0))

/** An untracked file as an added one: its lines when it is a text file a diff could show whole; nothing read through a
 *  link (git shows a link as its target's name, never the target's content). */
async function untrackedFile(top: string, repoPath: string, relPath: string): Promise<ChangedFile> {
  const file: ChangedFile = { id: fileIdOf({ status: 'added', path: relPath }), path: relPath, status: 'added' }
  try {
    const abs = path.join(top, ...repoPath.split('/'))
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
    readChanges(place.top, place.head ?? EMPTY_TREE, null, run, { pathspec }),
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
  for (const p of untracked) entries.push({ file: await untrackedFile(place.top, p, rel(p)), repoPath: p, untracked: true })
  return { place, entries, total: totalOf(tracked) - tracked.length + entries.length }
}

export async function readProjectChanges(
  root: string,
  run: GitRun = defaultRun
): Promise<{ git: { branch: string | null; head: string | null; files: ChangedFile[]; total: number } } | NoGit> {
  const listed = await listProject(root, run)
  if ('git' in listed) return listed
  const { place, entries, total } = listed
  return { git: { branch: place.branch, head: place.head, files: entries.slice(0, CHANGES_MAX_FILES).map((e) => e.file), total } }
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
  const { top, head } = listed.place
  const d = entry.untracked
    ? // `--no-index` exits 1 when the two differ, which a new file always does
      await boundedDiff([...QUOTEPATH_OFF, 'diff', ...PLAIN, '--no-index', '--', '/dev/null', entry.repoPath], top, { okExit: [0, 1] })
    : await readFileDiff(top, head ?? EMPTY_TREE, null, {
        ...entry.file,
        path: entry.repoPath,
        ...(entry.repoOldPath !== undefined ? { oldPath: entry.repoOldPath } : {})
      })
  if (d === null) return { git: null, reason: 'git-failed' }
  return { file: entry.file, ...d }
}
