// The explorer's opened folders wired in main, preload and the API types, read from the source like the other *Wiring
// tests: the handlers and the root rule are tested in explorerFolders.test.ts.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const core = readFileSync(path.resolve(__dirname, 'core.ts'), 'utf8')
const ipc = readFileSync(path.resolve(__dirname, 'ipc.ts'), 'utf8')
const preload = readFileSync(path.resolve(__dirname, '../preload/index.ts'), 'utf8')
const types = readFileSync(path.resolve(__dirname, '../core/types.ts'), 'utf8')

describe('explorer opened folders wiring', () => {
  it('keeps its own list in the core, apart from the Git panel', () => {
    expect(core).toContain("new OpenedReposStore(path.join(userDataDir, 'explorer-opened-folders.json'))")
    expect(core).toContain('explorerFolders,')
  })

  it('registers the handlers and lets the path guard allow a listed folder', () => {
    expect(ipc).toContain('registerExplorerFolderIpc(ipcMain, {')
    const call = ipc.slice(ipc.indexOf('registerExplorerFolderIpc(ipcMain, {'))
    const body = call.slice(0, call.indexOf('\n  })'))
    expect(body).toContain('folders: core.explorerFolders,')
    // A listed folder is never a raw stat on a dead share: the presence cache answers
    expect(body).toContain('presence: (p) => worktreePresence.refresh(p)')

    const guard = ipc.slice(ipc.indexOf('const assertAllowedPath = async'))
    const worktree = guard.indexOf('core.worktrees.list()')
    const listed = guard.indexOf('explorerFolderRoot(core.explorerFolders.list(), p)')
    const history = guard.indexOf('core.history.knownProjectPaths()')
    expect(worktree).toBeGreaterThan(-1)
    expect(listed).toBeGreaterThan(worktree)
    expect(history).toBeGreaterThan(listed)
  })

  // Final review I1: a pin elsewhere moves the explorer's watcher off the current project, so main keeps a second
  // watcher for it, feeding the same batch callback (open tabs, LSP notices, run seeds, the Git panel and kube)
  it("watches the current project with a second watcher fed by the explorer watcher's own callback", () => {
    const callback = ipc.slice(ipc.indexOf('const onFileBatch = (batch: FileChangeBatch): void => {'))
    expect(ipc).toContain('const onFileBatch = (batch: FileChangeBatch): void => {')
    const body = callback.slice(0, callback.indexOf('\n  }\n'))
    for (const s of ['kubeService.invalidate(batch.changes)', 'fileIndex.noteChanges(batch.changes)', 'problemsPing.touch()', "send('files:changedBatch', batch)"])
      expect(body).toContain(s)
    expect(ipc).toContain('const fileWatcher = new FileWatcher(onFileBatch)')
    expect(ipc).toContain('const projectWatcher = new FileWatcher(onFileBatch)')
    expect(ipc.match(/new FileWatcher\(/g)).toHaveLength(2)

    // Behind the path guard, the Kustomize graph forgotten as a watch starts (the order is watchSlot.test.ts's)
    expect(ipc).toContain('const projectWatch = createWatchSlot(projectWatcher, allowedToWatch, (root) => kubeService.forgetGraph(root))')
    expect(ipc).toContain("ipcMain.handle('files.watchProject', (_e, root: string) => projectWatch.watch(root))")
    expect(ipc).toContain("ipcMain.handle('files.unwatchProject', () => projectWatch.unwatch())")
  })

  // Re-review follow-up: the handlers awaited the path guard before asking the watcher, so a slow guard let a stale
  // watch land after a later unwatch or watch. Each watcher the renderer starts and stops goes through a slot whose
  // watch does nothing once a later watch or unwatch came (main/watchSlot.ts, tested there).
  it('starts and stops the explorer, project and explorer git watchers only through their slots', () => {
    expect(ipc).toContain("import { createWatchSlot } from './watchSlot'")
    expect(ipc).toContain('const explorerWatch = createWatchSlot(fileWatcher, allowedToWatch, (root) => kubeService.forgetGraph(root))')
    expect(ipc).toContain("ipcMain.handle('files.watch', (_e, root: string) => explorerWatch.watch(root))")
    expect(ipc).toContain("ipcMain.handle('files.unwatch', () => explorerWatch.unwatch())")
    expect(ipc).toContain('const explorerGitWatch = createWatchSlot(gitWatcher, allowedToWatch)')
    // A slot watches a string its check answers, and assertAllowedPath answers the allowed root that holds the path:
    // the slots get the guard alone, so they watch the path asked
    expect(ipc).toContain('const allowedToWatch = async (root: string): Promise<void> => {\n    await assertAllowedPath(root)\n  }')
    expect(ipc).not.toMatch(/createWatchSlot\([^,]+, assertAllowedPath\b/)
    expect(ipc).toContain("ipcMain.handle('git.watch', (_e, root: string) => explorerGitWatch.watch(root))")
    expect(ipc).toContain("ipcMain.handle('git.unwatch', () => explorerGitWatch.unwatch())")
    for (const w of ['fileWatcher', 'projectWatcher', 'gitWatcher']) {
      expect(ipc).not.toContain(`${w}.watch(`)
      expect(ipc).not.toContain(`${w}.unwatch(`)
    }
  })

  it("quiets both watchers during the app's own delete or copy", () => {
    const op = ipc.slice(ipc.indexOf('const withFileOp = async <T>('))
    expect(op.slice(0, op.indexOf('\n  }\n'))).toMatch(
      /fileWatcher\.quietWhile\(touched, \(\) =>\s*projectWatcher\.quietWhile\(touched, \(\) => withUnreachableInLang\(core\.lang, \(\) => run\(counter\)\)\)\s*\)/
    )
  })

  it('is on window.api.files beside watch and unwatch', () => {
    expect(preload).toContain("watchProject: invoke('files.watchProject'),")
    expect(preload).toContain("unwatchProject: invoke('files.unwatchProject'),")
    const start = types.indexOf('  files: {')
    const block = types.slice(start, types.indexOf('\n  }', start))
    expect(block).toMatch(/\n    watchProject\(root: string\): Promise<void>/)
    expect(block).toMatch(/\n    unwatchProject\(\): Promise<void>/)
  })

  it('is on window.api.explorer', () => {
    expect(preload).toContain('explorer: {')
    for (const c of ['folders', 'openFolder', 'forgetFolder', 'useFolder']) {
      expect(preload).toContain(`${c}: invoke('explorer.${c}')`)
    }
    const start = types.indexOf('  explorer: {')
    expect(start).toBeGreaterThan(-1)
    const block = types.slice(start, types.indexOf('\n  }', start))
    for (const m of ['folders(', 'openFolder(', 'forgetFolder(', 'useFolder(']) expect(block).toContain(m)
  })
})
