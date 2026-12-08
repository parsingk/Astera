// The Git panel wired in main, preload and the API types, read from the source like the other *Wiring tests: the
// handlers and their root rule are tested in git/ipc.test.ts.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const ipc = readFileSync(path.resolve(__dirname, 'ipc.ts'), 'utf8')
const preload = readFileSync(path.resolve(__dirname, '../preload/index.ts'), 'utf8')
const types = readFileSync(path.resolve(__dirname, '../core/types.ts'), 'utf8')

const CHANNELS = ['probe', 'repoOf', 'workTrees', 'opened', 'openRepo', 'forget', 'use', 'status', 'log', 'refs', 'detail', 'diff', 'watch', 'unwatch']

describe('Git panel wiring', () => {
  it('registers the handlers with their own watcher, which dies with the document', () => {
    expect(ipc).toContain('registerGitPanelIpc(ipcMain, {')
    expect(ipc).toContain("const gitPanelWatcher = new GitWatcher(() => send('gitPanel:changed', undefined), undefined, { refs: true })")
    expect(ipc).toContain('opened: core.gitOpenedRepos,')
    // An opened repository's folder is asked through the presence cache, never a raw stat (a dead share holds main)
    expect(ipc).toContain('presence: (p) => worktreePresence.refresh(p)')
    expect(ipc).toContain('onNewDocument.push(() => void gitPanelWatcher.unwatch())')
  })

  it('is on window.api.gitPanel', () => {
    for (const c of CHANNELS) expect(preload).toContain(`${c}: invoke('gitPanel.${c}')`)
    expect(types).toContain('gitPanel: {')
    expect(types).toContain("'gitPanel:changed': void")
  })
})
