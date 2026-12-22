// The Git panel's submodules (git panel design §10, board G5e 2): what the index records, each one's state, and
// 초기화와 업데이트. The index is read with ls-files -z --stage: `git submodule status` prints paths raw with
// " (describe)" after them, so a path holding " (" cannot be cut apart (measured on Git for Windows 2.45, 2026-12-09).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git } from '../../core/worktrees/git'
import type { GitSubmodule, GitWriteReply } from '../../core/git/panelTypes'
import { networkEnv } from '../../core/git/remotes'
import { write, type Run } from '../../core/git/writes'

const NUL = String.fromCharCode(0)
const READ = { timeoutMs: 30_000 }
/** HEAD reads at once: a repository with dozens of submodules is not read one after another, nor all together. */
const AT_ONCE = 8
const GITLINK = '160000'

/** Whether git checked the submodule out: its folder holds .git (a file pointing into the outer .git/modules, or a
 *  folder). A deinitialised one keeps an empty folder. */
async function populated(dir: string): Promise<boolean> {
  return fs.stat(path.join(dir, '.git')).then(
    () => true,
    () => false
  )
}

type Gitlink = { path: string; commit: string; conflict: boolean }

/** Each repository's index file, and the gitlinks read from it with the stamp the file had then: the panel reads the
 *  submodules on every refresh, and listing a 100k-file index each time would cost more than the refresh itself. */
const indexFiles = new Map<string, string>()
const gitlinkCache = new Map<string, { stamp: string; rows: Gitlink[] }>()

async function indexStamp(root: string, run: Run): Promise<string | null> {
  let file = indexFiles.get(root)
  if (file === undefined) {
    const r = await run(['rev-parse', '--git-path', 'index'], { cwd: root, ...READ })
    if (!r.ok || r.stdout.trim() === '') return null
    file = path.resolve(root, r.stdout.trim())
    indexFiles.set(root, file)
  }
  const st = await fs.stat(file).catch(() => null)
  return st === null ? null : `${st.mtimeMs}:${st.size}:${st.ino}`
}

/** The gitlinks the index records, in index order, or null when git gave no answer. */
async function readGitlinks(root: string, run: Run): Promise<Gitlink[] | null> {
  const stamp = await indexStamp(root, run)
  const cached = gitlinkCache.get(root)
  if (stamp !== null && cached?.stamp === stamp) return cached.rows
  const r = await run(['ls-files', '-z', '--stage'], { cwd: root, ...READ })
  if (!r.ok) return null
  // "<mode> <hash> <stage>\t<path>": a conflicted gitlink has stages 1 to 3, and the panel shows ours (2)
  const found = new Map<string, { commit: string; conflict: boolean }>()
  for (const rec of r.stdout.split(NUL)) {
    const tab = rec.indexOf('\t')
    if (tab < 0) continue
    const [mode, hash, stage] = rec.slice(0, tab).split(' ')
    if (mode !== GITLINK) continue
    const p = rec.slice(tab + 1)
    const had = found.get(p)
    if (stage === '0') found.set(p, { commit: hash, conflict: false })
    else found.set(p, { commit: stage === '2' || had === undefined ? hash : had.commit, conflict: true })
  }
  const rows = [...found].map(([p, f]) => ({ path: p, ...f }))
  if (stamp !== null) gitlinkCache.set(root, { stamp, rows })
  return rows
}

/** Every submodule the index records, in index order, or null when git gave no answer. The index is listed again only
 *  when its file changed; each populated submodule's HEAD is read every time, as a commit inside one changes nothing
 *  in the outer index. */
export async function readSubmodules(root: string, run: Run = git): Promise<GitSubmodule[] | null> {
  const rows = await readGitlinks(root, run)
  if (rows === null) return null
  const out: GitSubmodule[] = new Array(rows.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < rows.length) {
      const i = next++
      const { path: p, commit, conflict } = rows[i]
      const dir = path.join(root, p)
      let state: GitSubmodule['state']
      if (conflict) state = 'conflict'
      else if (!(await populated(dir))) state = 'uninitialized'
      else {
        const head = await run(['rev-parse', 'HEAD'], { cwd: dir, ...READ })
        // A .git git cannot read (a broken pointer) is set right by 초기화와 업데이트, as an empty folder is
        state = !head.ok ? 'uninitialized' : head.stdout.trim() === commit ? 'ok' : 'changed'
      }
      out[i] = { path: p, commit, state }
    }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, rows.length) }, worker))
  return out
}

/** 초기화와 업데이트: registers the submodule, clones it if needed and checks out the recorded commit, its own
 *  submodules too. A network call: no terminal prompt, batch ssh. */
export async function updateSubmodule(root: string, p: string, run: Run = git): Promise<GitWriteReply> {
  return write(root, ['submodule', 'update', '--init', '--recursive', '--', p], run, { env: await networkEnv(root, run) })
}
