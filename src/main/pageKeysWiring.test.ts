// The wiring of the app's keys in a page (main/pageKeys.ts, tested there), read from the source like the other *Wiring
// tests: the renderer says which keys are the app's, main takes them from every page in a <webview> (a plugin panel, a
// browser tab, an agent's browser tab) and hands each press back on an event. Test matrix T17, finding A1 and its browser
// follow-up.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const read = (rel: string): string => readFileSync(path.resolve(__dirname, rel), 'utf8')

describe('the app’s keys in a page, wired', () => {
  it('takes the keys as the renderer sends them through the guarded ipcMain, and hands a press back on an event', () => {
    const ipc = read('ipc.ts')
    expect(ipc).toContain("ipcMain.on('keys.forPages', (_e, list: unknown) => pageKeys.set(list))")
    expect(ipc).toContain("pageKeys.to((chord) => send('keys:fromPage', chord))")
    const preload = read('../preload/index.ts')
    expect(preload).toContain("forPages: fire('keys.forPages')")
    expect(preload).toContain("'keys:fromPage',")
    // Nothing of it is a plugin's: the bridge a panel's page has never sees it, and the old plugin-only names are gone
    expect(read('../preload/pluginBridge.ts')).not.toMatch(/forPages|fromPage|panelKey/)
    expect(preload).not.toContain('panelKey')
    expect(ipc).not.toContain('panelKey')
  })

  it('watches every page the app shows: a live plugin panel through the panel guests, a browser tab where it attaches', () => {
    const index = read('index.ts')
    expect(index).toContain('watchKeys: (guest) => pageKeys.watch(guest)')
    expect(index).toContain('installPreviewGuards(win, (id) => agentGuests.isAgentGuest(id), panelGuests, pageKeys, remoteGuests)')
    // The panel guests registerIpc builds when index.ts handed it none watch too
    expect(read('ipc.ts')).toContain('watchKeys: (guest) => pageKeys.watch(guest)')
    // After the plugin partition's guests are taken, so a browser tab's guest, an agent's included, is watched once
    const guest = read('preview/guest.ts')
    expect(guest).toMatch(/win\.webContents\.on\('did-attach-webview', \(_e, guest\) => \{\s*(?:\/\/[^\n]*\n\s*)*if \(plugins\?\.attached\(guest\)\) return\s*(?:\/\/[^\n]*\n\s*)*keys\?\.watch\(guest\)/)
  })
})
