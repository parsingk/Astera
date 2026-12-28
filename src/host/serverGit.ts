// The Host's server Git (server terminal and Git writes design, Part 2): the Git panel's own reads and writes (moved to
// src/core/git) run at the repository's top for a project folder that may lie below it. Paths gain the folder's prefix
// on the way in and lose it on the way out; "all" is the folder's files; a commit while files outside the folder are
// staged, and a pull there, are refused. A discarded change is copied into the project's deleted-items store before it
// goes, and nothing goes when a copy cannot be kept. One write at a time per repository.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git } from '../core/worktrees/git'
import { realRootOf } from '../core/files/remoteFiles'
import { MAX_TOTAL_BYTES, TOO_LARGE_BYTES } from '../core/files/localHistory'
import { isCredentialFile } from '../core/files/textMatch'
import { parseStatusV2 } from '../core/git/statusV2'
import { readAmendInfo, readDiff, readOperation, readPullRebase, readRemoteNames, readStatus } from '../core/git/reads'
import { commit, discard, stage, unstage, type Run } from '../core/git/writes'
import { fetch, pull, push, readUpstreams } from '../core/git/remotes'
import { createWriteQueue } from '../core/git/writeQueue'
import type { GitStatusEntry, GitWriteKind, GitWriteReply } from '../core/git/panelTypes'
import type { LocalHistoryStore } from '../core/localHistory/store'
import type { NoGit, ServerGitPort, ServerGitRefusal, ServerGitStatus } from '../core/remote/serverGit'

const TIMEOUT_MS = 30_000
const NUL = String.fromCharCode(0)
const HEADS = 'refs/heads/'

type History = Pick<LocalHistoryStore, 'snapshot' | 'discard'>
/** Where a project folder sits: its repository's top and the folder's path below it (`''` at the top, else ending `/`). */
type Place = { top: string; prefix: string }

/** No askpass for any git the Host runs: one it inherited (a desktop's, an editor terminal's) could ask on a screen
 *  nobody watches and hold the write queue. An empty GIT_ASKPASS also turns off core.askPass and SSH_ASKPASS for git. */
const NO_ASKPASS = { GIT_ASKPASS: '', SSH_ASKPASS: '' }

/** git's own messages, and the system's it repeats, untranslated: the app reads them for a full disk and for missing
 *  credentials (`serverGitModel.ts`), and they would follow the remote's language. Only the language of messages:
 *  `LANGUAGE` outranks `LC_ALL` for it, and neither changes the character set a hook's tools read. */
const PLAIN_WORDS = { LANGUAGE: 'C', LC_MESSAGES: 'C' }

export function createServerGit(d: { history: () => Promise<History>; run?: Run; tooLargeBytes?: number; budgetBytes?: number }): ServerGitPort {
  const base: Run = d.run ?? git
  const run: Run = (args, o) => base(args, { ...o, env: { ...o?.env, ...NO_ASKPASS, ...PLAIN_WORDS } })
  const tooLarge = d.tooLargeBytes ?? TOO_LARGE_BYTES
  /** What one discard's copies may hold together: the store keeps this much per project and evicts the oldest past it,
   *  which would be this discard's own first copies. */
  const budget = d.budgetBytes ?? MAX_TOTAL_BYTES
  const queue = createWriteQueue(() => {})
  const opts = (cwd: string): { cwd: string; timeoutMs: number; trim: false } => ({ cwd, timeoutMs: TIMEOUT_MS, trim: false })

  async function placeOf(root: string): Promise<Place | NoGit> {
    const where = await run(['rev-parse', '--show-toplevel', '--show-prefix'], opts(root))
    if (!where.ok) return { git: null, reason: /not a git repository/i.test(where.stderr) ? 'not-a-repository' : 'git-failed' }
    const [top = '', prefix = ''] = where.stdout.split('\n')
    return top === '' ? { git: null, reason: 'git-failed' } : { top, prefix }
  }
  const noGit = (p: Place | NoGit): p is NoGit => 'git' in p
  /** The pathspec of the folder: literal, so a folder named with `[`, `*` or `:` is itself. */
  const folderSpec = (prefix: string): string => `:(literal)${prefix}`
  const inside = (prefix: string, p: string): boolean => p.startsWith(prefix)
  const outOf = (prefix: string, p: string): string => p.slice(prefix.length)

  /** The folder's entries, every one (a write acts on what git sees), repository-relative. */
  async function folderEntries(pl: Place): Promise<GitStatusEntry[] | null> {
    const spec = pl.prefix === '' ? [] : ['--', folderSpec(pl.prefix)]
    const r = await run(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--untracked-files=all', ...spec], opts(pl.top))
    return r.ok ? parseStatusV2(r.stdout, Number.POSITIVE_INFINITY).entries : null
  }

  /** Staged and conflicted files outside the folder (0 at the top). `--no-renames`: a rename out of the folder stages a
   *  deletion outside it, which a commit would take. */
  async function outside(pl: Place): Promise<{ staged: number; conflicts: number } | null> {
    if (pl.prefix === '') return { staged: 0, conflicts: 0 }
    const [cached, unmerged] = await Promise.all([
      run(['--no-optional-locks', '-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '--no-renames', '-z'], opts(pl.top)),
      run(['--no-optional-locks', 'ls-files', '-u', '-z'], opts(pl.top)),
    ])
    if (!cached.ok || !unmerged.ok) return null
    const stagedPaths = cached.stdout.split(NUL).filter((p) => p !== '' && !inside(pl.prefix, p))
    const conflictPaths = new Set(
      unmerged.stdout
        .split(NUL)
        .map((l) => l.slice(l.indexOf('\t') + 1))
        .filter((p) => p !== '' && !inside(pl.prefix, p))
    )
    return { staged: stagedPaths.length, conflicts: conflictPaths.size }
  }

  async function branchOf(top: string): Promise<string | null> {
    const r = await run(['symbolic-ref', '-q', '--short', 'HEAD'], opts(top))
    const b = r.ok ? r.stdout.trim() : ''
    return b === '' ? null : b
  }

  /** A write on the project's repository, after the one before it. */
  async function writing<T>(root: string, kind: GitWriteKind, job: (pl: Place) => Promise<T>): Promise<T | NoGit> {
    const pl = await placeOf(root)
    if (noGit(pl)) return pl
    return queue.run(pl.top, kind, () => job(pl))
  }

  /** The folder's paths the view's "all" covers, for a project below its top: the files `stage`/`unstage` take for
   *  "all" at the top, without a conflicted one, and only inside the folder. */
  async function allOf(pl: Place, side: 'stage' | 'unstage'): Promise<string[] | null> {
    const entries = await folderEntries(pl)
    if (!entries) return null
    const out: string[] = []
    for (const e of entries) {
      const s = side === 'stage' ? e.worktree : e.index
      if (s === null || s === 'conflicted') continue
      out.push(e.path)
      if (e.oldPath !== undefined && inside(pl.prefix, e.oldPath)) out.push(e.oldPath)
    }
    return out
  }

  /** The size of what a copy would hold, stopping once past the limit. */
  async function sizeOf(abs: string): Promise<number> {
    const st = await fs.lstat(abs).catch(() => null)
    if (!st) return 0
    if (!st.isDirectory()) return st.size
    let total = 0
    const walk = async (dir: string): Promise<void> => {
      for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
        if (total > tooLarge) return
        const p = path.join(dir, ent.name)
        if (ent.isDirectory()) await walk(p)
        else total += (await fs.lstat(p)).size
      }
    }
    await walk(abs)
    return total
  }

  return {
    async status(root) {
      const pl = await placeOf(root)
      if (noGit(pl)) return pl
      const [s, operation, remotes, out] = await Promise.all([
        readStatus(pl.top, run, pl.prefix === '' ? {} : { pathspec: folderSpec(pl.prefix) }),
        readOperation(pl.top, run),
        readRemoteNames(pl.top, run),
        outside(pl),
      ])
      if (!s || !out) return { git: null, reason: 'git-failed' }
      // An upstream on this repository (remote `.`) is no remote to pull from or push to, as pull and push read it
      const local = s.branch !== null && s.upstream !== null && (await run(['config', '--get', `branch.${s.branch}.remote`], opts(pl.top))).stdout.trim() === '.'
      const entries = s.entries.map((e) => {
        const { oldPath, ...rest } = e
        return { ...rest, path: outOf(pl.prefix, e.path), ...(oldPath !== undefined && inside(pl.prefix, oldPath) ? { oldPath: outOf(pl.prefix, oldPath) } : {}) }
      })
      const status: ServerGitStatus = {
        ...s,
        ...(local ? { upstream: null, ahead: null, behind: null } : {}),
        entries,
        operation,
        remotes: remotes ?? [],
        subfolder: pl.prefix !== '',
        outsideStaged: out.staged,
        outsideConflicts: out.conflicts,
      }
      return { status }
    },

    async diff(root, rel, side, o = { credentials: true }) {
      const pl = await placeOf(root)
      if (noGit(pl)) return pl
      const full = pl.prefix + rel
      // A rename's old path, from the folder's status, so the diff pairs the two as the local panel's does: only when it
      // lies in the folder, and never a credential file to a caller that may not read one
      const entries = await folderEntries(pl)
      if (!entries) return { git: null, reason: 'git-failed' }
      // Only a change the folder lists: `git diff -- <folder>` would answer every file below it, credential files too
      const e = entries.find((x) => x.path === full)
      if (!e) return { diff: '', truncated: false, binary: false }
      const fromSide = side === 'staged' ? e?.index : e?.worktree
      const old = e.oldPath !== undefined && fromSide === 'renamed' && inside(pl.prefix, e.oldPath) ? e.oldPath : undefined
      const oldPath = old !== undefined && (o.credentials || !isCredentialFile(outOf(pl.prefix, old))) ? old : undefined
      const r = await readDiff({ root: pl.top, side, path: full, ...(oldPath !== undefined ? { oldPath } : {}) }, run)
      return r ?? { git: null, reason: 'git-failed' }
    },

    async amendInfo(root) {
      const pl = await placeOf(root)
      if (noGit(pl)) return pl
      return { info: await readAmendInfo(pl.top, run) }
    },

    stage: (root, paths) =>
      writing(root, 'stage', async (pl): Promise<GitWriteReply> => {
        if (paths === 'all' && pl.prefix === '') return stage(pl.top, 'all', run)
        const list = paths === 'all' ? await allOf(pl, 'stage') : paths.map((p) => pl.prefix + p)
        if (!list) return { ok: false, reason: 'failed', output: '' }
        return list.length === 0 ? { ok: true } : stage(pl.top, list, run)
      }),

    unstage: (root, paths) =>
      writing(root, 'unstage', async (pl): Promise<GitWriteReply> => {
        if (paths === 'all' && pl.prefix === '') return unstage(pl.top, 'all', run)
        const list = paths === 'all' ? await allOf(pl, 'unstage') : paths.map((p) => pl.prefix + p)
        if (!list) return { ok: false, reason: 'failed', output: '' }
        return list.length === 0 ? { ok: true } : unstage(pl.top, list, run)
      }),

    discard: (root, paths) =>
      writing(root, 'discard', async (pl): Promise<GitWriteReply | ServerGitRefusal> => {
        const realRoot = await realRootOf(root)
        if (typeof realRoot !== 'string') return { ok: false, reason: 'failed', output: realRoot.refused.message }
        // Discarding an intent-to-add rename brings its old name back: refused when that name lies outside the folder.
        // Read on the whole repository, as the discard reads it: limited to the folder, git pairs no rename across it
        if (pl.prefix !== '') {
          const entries = await folderEntries({ top: pl.top, prefix: '' })
          if (!entries) return { ok: false, reason: 'failed', output: '' }
          const wanted = new Set(paths.map((p) => pl.prefix + p))
          const out = entries.some((e) => wanted.has(e.path) && e.index === null && e.worktree === 'renamed' && e.oldPath !== undefined && !inside(pl.prefix, e.oldPath))
          if (out) return { refused: 'discard-outside' }
        }
        // Every copy must be possible before anything goes: a file past the store's limit refuses the whole discard, and
        // so do copies that together pass what the store keeps for the project
        let total = 0
        for (const p of paths) {
          const size = await sizeOf(path.join(realRoot, ...p.split('/')))
          if (size > tooLarge) return { refused: 'too-large', path: p }
          total += size
        }
        if (total > budget) return { refused: 'too-large', path: '' }
        const history = await d.history()
        /** The file git names, as the store keys it: under the project folder's real path, and still there (a folder
         *  swapped for a link since the status read would take the copy and the removal outside the project). */
        const target = async (abs: string): Promise<string> => {
          const rel = path.relative(pl.top, abs).split(path.sep).join('/')
          if (!inside(pl.prefix, rel)) throw new Error(`${rel} is outside the project's folder`)
          const file = path.join(realRoot, ...outOf(pl.prefix, rel).split('/'))
          const dir = await fs.realpath(path.dirname(file))
          const within = path.relative(realRoot, dir)
          if (within.startsWith('..') || path.isAbsolute(within)) throw new Error(`${path.basename(file)} is no longer inside the project's folder`)
          return file
        }
        /** The copies this discard took, by the path git names: taken back when a later copy fails, so 지운 항목 never
         *  lists a file that is still there. */
        const kept = new Map<string, { file: string; id: string }>()
        const keep = async (abs: string): Promise<void> => {
          try {
            const file = await target(abs)
            const isDir = (await fs.lstat(file)).isDirectory()
            const entry = await history.snapshot(realRoot, file, isDir)
            if (!entry) throw new Error(`${path.basename(file)}: too large to keep a copy of`)
            kept.set(abs, { file, id: entry.id })
          } catch (e) {
            for (const k of kept.values()) await history.discard(realRoot, k.id).catch(() => {})
            kept.clear()
            throw e
          }
        }
        // Removed only once its copy is kept (not removeWithSnapshot, which removes after a failed copy); a removal
        // that fails takes its copy back
        const trash = async (abs: string): Promise<void> => {
          const k = kept.get(abs)
          if (!k) throw new Error(`${path.basename(abs)}: no copy was kept, so it stays`)
          try {
            await fs.rm(k.file, { recursive: true })
          } catch (e) {
            await history.discard(realRoot, k.id).catch(() => {})
            throw e
          }
        }
        return discard(pl.top, paths.map((p) => pl.prefix + p), trash, run, keep)
      }),

    commit: (root, req) =>
      writing(root, 'commit', async (pl): Promise<GitWriteReply | ServerGitRefusal> => {
        const out = await outside(pl)
        if (!out) return { ok: false, reason: 'failed', output: '' }
        if (out.staged > 0) return { refused: 'staged-outside' }
        const op = await readOperation(pl.top, run)
        if (op !== null && op.kind !== 'merge') return { refused: 'operation' }
        return commit(pl.top, req, run)
      }),

    fetch: (root) => writing(root, 'fetch', (pl) => fetch(pl.top, { prune: false }, new AbortController().signal, run)),

    pull: (root) =>
      writing(root, 'pull', async (pl): Promise<GitWriteReply | ServerGitRefusal> => {
        if (pl.prefix !== '') return { refused: 'pull-subfolder' }
        const branch = await branchOf(pl.top)
        if (branch === null) return { refused: 'detached' }
        const ups = await readUpstreams(pl.top, run)
        if (!ups) return { ok: false, reason: 'failed', output: '' }
        const up = ups.get(branch)
        if (!up || up.remote === '' || up.remote === '.' || !up.ref.startsWith(HEADS)) return { refused: 'no-upstream' }
        return pull(pl.top, { remote: up.remote, branch: up.ref.slice(HEADS.length), rebase: await readPullRebase(pl.top, run) }, run)
      }),

    push: (root) =>
      writing(root, 'push', async (pl): Promise<GitWriteReply | ServerGitRefusal> => {
        const branch = await branchOf(pl.top)
        if (branch === null) return { refused: 'detached' }
        const ups = await readUpstreams(pl.top, run)
        if (!ups) return { ok: false, reason: 'failed', output: '' }
        const up = ups.get(branch)
        let remote = up && up.remote !== '' && up.remote !== '.' ? up.remote : null
        if (remote === null) {
          const names = (await readRemoteNames(pl.top, run)) ?? []
          if (names.length !== 1) return { refused: 'no-upstream' }
          remote = names[0]
        }
        return push(pl.top, { remote, branches: [branch], tags: [], force: false }, run)
      }),
  }
}
