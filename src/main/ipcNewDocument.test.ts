// Second pass M2-4: a renderer reload never unsubscribed the old page's GitHub and usage panels, so their counts stayed
// above zero and both polls ran for the rest of the app's life with no panel open.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

describe('a new document in the window', () => {
  const ipc = readFileSync(path.join(__dirname, 'ipc.ts'), 'utf8')
  const nav = ipc.slice(ipc.indexOf("win.webContents.on('did-start-navigation'"))
  const handler = nav.slice(0, nav.indexOf('\n  })'))

  it('runs what was registered to forget the old document', () => {
    expect(handler).toContain('for (const forget of onNewDocument) forget()')
  })

  // Second pass M2-6: project terminal and Run output went to the renderer one IPC message per pty chunk, where session
  // output is batched; a chatty dev server cost a message per chunk. Batched the same way, and flushed before the exit or
  // status that must follow the last output.
  it('batches terminal and Run output, flushing it before an exit or a status', () => {
    expect(ipc).toContain("runBatcher.push(e.runId, e.data)")
    expect(ipc).toContain("core.terminal.onData = (e) => terminalBatcher.push(e.id, e.data)")
    const status = ipc.slice(ipc.indexOf('core.run.onStatus = (e) => {'))
    expect(status.slice(0, status.indexOf('\n  }'))).toContain('runBatcher.flush()')
    expect(ipc).toContain("core.terminal.onExit = (e) => {\n    terminalBatcher.flush()")
  })

  // Final review m2: a buffer handed out while chunks it already holds still sat in the batcher was followed by those
  // chunks again: written twice by a view that had subscribed meanwhile. The batch goes first.
  it('sends what the batchers hold before handing out a buffer', () => {
    const list = ipc.slice(ipc.indexOf("ipcMain.handle('terminal.list'"))
    expect(list.slice(0, list.indexOf('\n  })'))).toContain('terminalBatcher.flush()')
    expect(ipc).toContain("ipcMain.handle('run.output', async (_e, runId: string) => {\n    runBatcher.flush()")
  })

  it('stops the GitHub and the usage polls among them', () => {
    expect(ipc).toContain('onNewDocument.push(() => githubPrs.stop())')
    expect(ipc).toContain('onNewDocument.push(() => accountUsage.stop())')
  })

  // Explorer open folder, final fix round: a reload runs no React cleanup, so the explorer's watchers stayed on the old
  // document's folders until the new document's explorer mounted and replaced them, or for good when it never did.
  // They stop with the old document, through their slots so a watch still waiting on its path check does not land
  // after it; the new one's explorer asks again as it mounts.
  it("stops the explorer's file watcher, the current project's and the explorer's git watcher", () => {
    for (const [watcher, declared] of [
      ['explorerWatch', 'const explorerWatch = createWatchSlot(fileWatcher,'],
      ['projectWatch', 'const projectWatch = createWatchSlot(projectWatcher,'],
      ['explorerGitWatch', 'const explorerGitWatch = createWatchSlot(gitWatcher,']
    ]) {
      const line = `onNewDocument.push(() => void ${watcher}.unwatch())`
      expect(ipc).toContain(line)
      expect(ipc.indexOf(line)).toBeGreaterThan(ipc.indexOf(declared))
    }
  })
})

// Kubernetes cluster view P2 final review: a renderer that dies without a reload starts no new document, so the kubectl
// processes its logs tabs and cluster view asked for ran on until the app quit.
describe('a renderer that dies', () => {
  const ipc = readFileSync(path.join(__dirname, 'ipc.ts'), 'utf8')

  it('stops every Kubernetes log stream and watch', () => {
    const at = ipc.indexOf("win.webContents.on('render-process-gone'")
    expect(at).toBeGreaterThan(-1)
    const gone = ipc.slice(at)
    const handler = gone.slice(0, gone.indexOf('\n  })'))
    expect(handler).toContain('kubeWatches.stopAll()')
    expect(handler).toContain('kubeLogs.stopAll()')
  })

  it('stops every Kubernetes shell', () => {
    const at = ipc.indexOf("win.webContents.on('render-process-gone'")
    const gone = ipc.slice(at)
    expect(gone.slice(0, gone.indexOf(String.fromCharCode(10) + '  })'))).toContain('kubeShells.stopAll()')
    expect(ipc).toContain('onNewDocument.push(() => kubeShells.stopAll())')
    expect(ipc).toContain("app.once('will-quit', () => kubeShells.stopAll())")
  })

  it('stops every Kubernetes forward', () => {
    const at = ipc.indexOf("win.webContents.on('render-process-gone'")
    const gone = ipc.slice(at)
    expect(gone.slice(0, gone.indexOf(String.fromCharCode(10) + '  })'))).toContain('kubeForwards.stopAll()')
    expect(ipc).toContain('onNewDocument.push(() => kubeForwards.stopAll())')
    expect(ipc).toContain("app.once('will-quit', () => kubeForwards.stopAll())")
  })
})
