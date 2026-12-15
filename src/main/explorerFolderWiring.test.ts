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
