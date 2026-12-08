/** IPC for the Git panel (design §2). Every handler checks its work tree by one rule: the path guard allows it, it is
 *  an opened repository, or main itself resolved it from one of those (a project's top level, a work tree in their
 *  `git worktree list`). That widens what this panel runs git on, and nothing else: every other handler keeps the path
 *  guard as it is. Only main's folder dialog adds an opened repository; no channel takes a path to add. */
import path from 'node:path'
import { isPathWithin, isSamePath } from '../../core/files/tree'
import { GIT_LOG_MAX_COUNT, type GitDiffSide, type GitDiffTarget, type OpenedRepo } from '../../core/git/panelTypes'
import type { OpenedReposStore } from './openedRepos'
import type * as Reads from './reads'

export interface GitPanelIpcDeps {
  assertAllowedPath(p: string): Promise<string>
  opened: Pick<OpenedReposStore, 'list' | 'has' | 'add' | 'touch' | 'remove'>
  /** main's folder dialog; null when the person cancels. */
  pickFolder(): Promise<string | null>
  watcher: { watch(root: string): Promise<void>; unwatch(): Promise<void> }
  reads: Pick<typeof Reads, 'repoTop' | 'readStatus' | 'readLogPage' | 'readRefs' | 'readCommitDetail' | 'readDiff' | 'readWorkTrees'>
  gitInstalled(): Promise<boolean>
  /** Whether a folder is there, asked off the main thread with a time limit (core/worktrees/presence.ts): a raw stat or
   *  a git spawn on a dead network share holds the process for tens of seconds. */
  presence(p: string): Promise<'present' | 'missing' | 'unreachable'>
}

type Handle = (channel: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void

const HASH = /^[0-9a-f]{4,64}$/

function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || v === '') throw new Error(`gitPanel: ${what} must be a non-empty string`)
  return v
}

function hash(v: unknown): string {
  if (typeof v !== 'string' || !HASH.test(v)) throw new Error('gitPanel: hash must be hex')
  return v
}

function side(v: unknown): GitDiffSide {
  if (v === 'working' || v === 'staged') return v
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) return { commit: hash((v as { commit?: unknown }).commit) }
  throw new Error('gitPanel: side must be working, staged or { commit }')
}

/** A file path inside the work tree, never the tree itself. */
function inside(root: string, v: unknown): string {
  const p = str(v, 'path')
  const abs = path.resolve(root, p)
  if (!isPathWithin(root, abs) || isSamePath(root, abs)) throw new Error('gitPanel: path must be inside the work tree')
  return p
}

export function registerGitPanelIpc(ipcMain: { handle: Handle }, deps: GitPanelIpcDeps): void {
  const { assertAllowedPath, opened, reads, watcher } = deps
  // In memory only: empty at each launch, filled as main resolves roots for the renderer. An opened repository is
  // allowed by the list itself, not by a grant, so taking it off the list leaves a grant the project made.
  const grants: string[] = []
  const grant = (root: string): void => {
    if (!grants.some((g) => isSamePath(g, root))) grants.push(root)
  }

  const checkRoot = async (v: unknown): Promise<string> => {
    const root = path.resolve(str(v, 'root'))
    if (opened.has(root)) {
      // An opened repository may sit on a share that has gone to sleep: ask first, every time, and run no git there
      if ((await deps.presence(root)) !== 'present') throw new Error('gitPanel: repository cannot be reached')
      return root
    }
    if (grants.some((g) => isSamePath(g, root))) return root
    try {
      await assertAllowedPath(root)
    } catch {
      throw new Error('gitPanel: root not allowed')
    }
    grant(root)
    return root
  }

  ipcMain.handle('gitPanel.probe', async () => ({ installed: await deps.gitInstalled() }))

  ipcMain.handle('gitPanel.repoOf', async (_e, projectPath) => {
    const dir = str(projectPath, 'project path')
    await assertAllowedPath(dir)
    const top = await reads.repoTop(dir)
    if (!top) return { notRepo: true }
    grant(top)
    return { root: top }
  })

  ipcMain.handle('gitPanel.workTrees', async (_e, root) => {
    const rows = await reads.readWorkTrees(await checkRoot(root))
    for (const r of rows ?? []) grant(r.path)
    return rows
  })

  ipcMain.handle('gitPanel.opened', async (): Promise<OpenedRepo[]> =>
    Promise.all(
      opened.list().map(async (root) => {
        const p = await deps.presence(root)
        return { root, missing: p === 'missing', unreachable: p === 'unreachable' }
      })
    ),
  )

  // Takes no argument: the folder is the one the person chose in main's dialog.
  ipcMain.handle('gitPanel.openRepo', async () => {
    const picked = await deps.pickFolder()
    if (picked === null) return null
    const top = await reads.repoTop(picked)
    if (!top) return { notRepo: true }
    await opened.add(top)
    return { root: top }
  })

  ipcMain.handle('gitPanel.forget', async (_e, root) => {
    const r = path.resolve(str(root, 'root'))
    if (!opened.has(r)) throw new Error('gitPanel: not an opened repository')
    await opened.remove(r)
  })

  ipcMain.handle('gitPanel.use', async (_e, root) => {
    await opened.touch(path.resolve(str(root, 'root')))
  })

  ipcMain.handle('gitPanel.status', async (_e, root) => reads.readStatus(await checkRoot(root)))

  ipcMain.handle('gitPanel.log', async (_e, root, page) => {
    const p = page as { skip?: unknown; scope?: unknown; count?: unknown } | null
    if (!p || typeof p.skip !== 'number' || !Number.isInteger(p.skip) || p.skip < 0 || (p.scope !== 'all' && p.scope !== 'current')) {
      throw new Error('gitPanel: page must be { skip, scope }')
    }
    const c = p.count
    if (c !== undefined && (typeof c !== 'number' || !Number.isInteger(c) || c < 1 || c > GIT_LOG_MAX_COUNT)) {
      throw new Error(`gitPanel: page count must be a whole number from 1 to ${GIT_LOG_MAX_COUNT}`)
    }
    return reads.readLogPage(await checkRoot(root), { skip: p.skip, scope: p.scope, ...(c !== undefined ? { count: c } : {}) })
  })

  ipcMain.handle('gitPanel.refs', async (_e, root) => reads.readRefs(await checkRoot(root)))

  ipcMain.handle('gitPanel.detail', async (_e, root, h) => {
    const r = await checkRoot(root)
    return reads.readCommitDetail(r, hash(h))
  })

  ipcMain.handle('gitPanel.diff', async (_e, target) => {
    if (target === null || typeof target !== 'object' || Array.isArray(target)) throw new Error('gitPanel: target must be an object')
    const t = target as { root?: unknown; side?: unknown; path?: unknown; oldPath?: unknown }
    const root = await checkRoot(t.root)
    const out: GitDiffTarget = { root, side: side(t.side), path: inside(root, t.path) }
    if (t.oldPath !== undefined) out.oldPath = inside(root, t.oldPath)
    return reads.readDiff(out)
  })

  ipcMain.handle('gitPanel.watch', async (_e, root) => watcher.watch(await checkRoot(root)))
  ipcMain.handle('gitPanel.unwatch', () => watcher.unwatch())
}
