// The Git panel wired in main, preload and the API types, read from the source like the other *Wiring tests: the
// handlers and their root rule are tested in git/ipc.test.ts.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const ipc = readFileSync(path.resolve(__dirname, 'ipc.ts'), 'utf8')
const preload = readFileSync(path.resolve(__dirname, '../preload/index.ts'), 'utf8')
const types = readFileSync(path.resolve(__dirname, '../core/types.ts'), 'utf8')

const CHANNELS = ['probe', 'repoOf', 'workTrees', 'opened', 'openRepo', 'forget', 'use', 'status', 'log', 'refs', 'detail', 'diff', 'watch', 'unwatch', 'stage', 'unstage', 'discard', 'applyLines', 'commit', 'amendInfo', 'fetch', 'cancelFetch', 'pullRebase', 'pull', 'push', 'deleteRemoteRef', 'addRemote', 'renameRemote', 'removeRemote', 'checkout', 'createBranch', 'renameBranch', 'deleteBranch', 'createTag', 'deleteTag', 'operation', 'leaving', 'merge', 'rebase', 'cherryPick', 'revert', 'reset', 'continueOperation', 'abortOperation', 'skipOperation', 'resolveSide', 'markResolved', 'stashDetail', 'stashSave', 'applyStash', 'dropStash', 'stashSwitch', 'search', 'fileHistory', 'compare', 'blame', 'rebasePlan', 'interactiveRebase', 'submodules', 'updateSubmodule', 'openSubmodule', 'flow', 'setupFlow', 'startFlow', 'finishFlow', 'forgetFlow']

describe('Git panel wiring', () => {
  it('registers the handlers with their own watcher, which dies with the document', () => {
    expect(ipc).toContain('const gitPanelIpc = registerGitPanelIpc(ipcMain, {')
    expect(ipc).toContain("const gitPanelWatcher = new GitWatcher(() => send('gitPanel:changed', undefined), undefined, { refs: true })")
    expect(ipc).toContain('opened: core.gitOpenedRepos,')
    // An opened repository's folder is asked through the presence cache, never a raw stat (a dead share holds main)
    expect(ipc).toContain('presence: (p) => worktreePresence.refresh(p)')
    // Through the panel's watch slot (git/ipc.ts), so a watch still being checked does not land after it
    expect(ipc).toContain('onNewDocument.push(() => void gitPanelIpc.unwatch())')
    expect(ipc).not.toContain('gitPanelWatcher.unwatch(')
  })

  it('gives the writes, the system trash and the running-write event', () => {
    expect(ipc).toContain("import * as gitPanelWrites from '../core/git/writes'")
    expect(ipc).toContain('writes: gitPanelWrites,')
    expect(ipc).toContain("import * as gitPanelRemotes from '../core/git/remotes'")
    expect(ipc).toContain("import * as gitPanelRefWrites from './git/refWrites'")
    expect(ipc).toContain('remotes: gitPanelRemotes,')
    expect(ipc).toContain('refWrites: gitPanelRefWrites,')
    expect(ipc).toContain("import * as gitPanelOperations from './git/operations'")
    expect(ipc).toContain('operations: gitPanelOperations,')
    expect(ipc).toContain("import * as gitPanelStash from './git/stash'")
    expect(ipc).toContain('stash: gitPanelStash,')
    expect(ipc).toContain("import * as gitPanelHistory from './git/history'")
    expect(ipc).toContain('history: gitPanelHistory,')
    expect(ipc).toContain("import * as gitPanelRebase from './git/interactiveRebase'")
    expect(ipc).toContain('rebase: gitPanelRebase,')
    expect(ipc).toContain("import * as gitPanelSubmodules from './git/submodules'")
    expect(ipc).toContain('submodules: gitPanelSubmodules,')
    expect(ipc).toContain("import * as gitPanelFlow from './git/gitflow'")
    expect(ipc).toContain('flow: gitPanelFlow,')
    expect(ipc).toContain('trash: (p) => shell.trashItem(p),')
    expect(ipc).toContain("onWrite: (e) => send('gitPanel:write', e)")
    expect(preload).toContain("'gitPanel:write',")
    expect(types).toContain("'gitPanel:write': GitWriteEvent")
  })

  it('is on window.api.gitPanel', () => {
    for (const c of CHANNELS) expect(preload).toContain(`${c}: invoke('gitPanel.${c}')`)
    expect(types).toContain('gitPanel: {')
    expect(types).toContain("'gitPanel:changed': void")
  })
})
