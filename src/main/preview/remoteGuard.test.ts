// Remote preview design §7.3, §7.5, §7.9: main's side of a remote preview, pinned by its text where it can only run
// inside Electron. The one entry that opens a forward is the app window's IPC; a remote page's new window says which
// guest asked; its move to another loopback port is held.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRemoteGuests } from './remoteGuests'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = path.join(here, '..', '..')
const read = (rel: string): string => readFileSync(path.join(src, rel), 'utf8')
const ipc = read('main/ipc.ts')
const guest = read('main/preview/guest.ts')
const index = read('main/index.ts')
const preload = read('preload/index.ts')

const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    return statSync(full).isDirectory() ? filesUnder(full) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : []
  })

describe('createRemoteGuests', () => {
  it('knows a guest’s Runtime by the session it lives in', () => {
    const g = createRemoteGuests()
    const a = {}
    const b = {}
    g.note(a, 'rt_1')
    expect(g.runtimeOf({ session: a })).toBe('rt_1')
    expect(g.runtimeOf({ session: b })).toBeNull()
    g.note(a, 'rt_1')
    expect(g.runtimeOf({ session: a })).toBe('rt_1')
  })
  it('has no ports until the registry is there to ask, and then its answer', () => {
    const g = createRemoteGuests()
    expect(g.ports('rt_1')).toEqual([])
    g.portsFrom((id) => (id === 'rt_1' ? [{ local: 40001, port: 5173 }] : []))
    expect(g.ports('rt_1')).toEqual([{ local: 40001, port: 5173 }])
    expect(g.ports('rt_2')).toEqual([])
  })
})

describe('the IPC of a remote preview', () => {
  it('is four calls and nothing else, and only one of them opens a forward', () => {
    const names = [...ipc.matchAll(/ipcMain\.handle\('(remote\.preview\.[A-Za-z]+)'/g)].map((m) => m[1]).sort()
    expect(names).toEqual(['remote.preview.join', 'remote.preview.open', 'remote.preview.release', 'remote.preview.retry'])
    expect(preload).toMatch(
      /preview: \{\s*open: invoke\('remote\.preview\.open'\),\s*release: invoke\('remote\.preview\.release'\),\s*join: invoke\('remote\.preview\.join'\),\s*retry: invoke\('remote\.preview\.retry'\)\s*\}/
    )
    expect([...ipc.matchAll(/previewForwards!\.open\(/g)]).toHaveLength(1)
  })
  it('a tab whose page is on another forward joins it through the registry, which starts nothing for it (§7.5)', () => {
    const join = ipc.slice(ipc.indexOf("ipcMain.handle('remote.preview.join'"), ipc.indexOf("ipcMain.handle('remote.preview.retry'"))
    expect(join).toContain("typeof o.runtimeId === 'string' && typeof o.local === 'number' && typeof o.tabId === 'string' && o.tabId !== ''")
    expect(join).toContain('previewForwards!.join({ runtimeId: o.runtimeId, local: o.local, user: o.tabId })')
    expect(join).toContain(': { ok: false }')
    expect(join).not.toContain('.open(')
  })
  it('opens through the registry, whose gate is the Runtime’s own two checks', () => {
    expect(ipc).toMatch(/createPreviewForwards\(\{\s*gate: \(runtimeId\) => remoteRuntimes\.previewTarget\(runtimeId\),/)
    expect(ipc).toContain('start: (t, f) => openSshPortForward(defaultSshRunner, t, f)')
    expect(ipc).toContain('probe: realLoopbackProbe')
  })
  it('prepares the Runtime’s partition, and says whose it is, before the tab that uses it exists', () => {
    const open = ipc.slice(ipc.indexOf("ipcMain.handle('remote.preview.open'"), ipc.indexOf("ipcMain.handle('remote.preview.release'"))
    expect(open).toContain('previewForwards!.open(')
    expect(open).toMatch(/if \(answer\.ok\) \{\s*preparePartition\(partition\)\s*const ses = session\.fromPartition\(partition\)\s*remoteGuests\.note\(ses, runtimeId\)/)
    // A partition is not made for an id the gate did not pass
    expect(open.indexOf('previewForwards!.open(')).toBeLessThan(open.indexOf('preparePartition(partition)'))
  })
  // Final review 1 (A4): a load the window starts (Back, Forward, a reload, an address it hands the guest) fires no
  // will-navigate, so main asks the request itself, in the same place the partition becomes the Runtime's
  it('holds the partition’s guests to the Runtime’s forwards, whoever starts the load, once per partition', () => {
    const open = ipc.slice(ipc.indexOf("ipcMain.handle('remote.preview.open'"), ipc.indexOf("ipcMain.handle('remote.preview.release'"))
    expect(open).toMatch(
      /remoteGuests\.note\(ses, runtimeId\)[\s\S]*if \(!framedPartitions\.has\(partition\)\) \{\s*framedPartitions\.add\(partition\)\s*guardRemoteFrames\(\s*ses,\s*\(\) => previewForwards!\.frames\(runtimeId\),\s*\(port\) => previewForwards!\.nowAt\(runtimeId, port\)\s*\)/
    )
    expect([...ipc.matchAll(/guardRemoteFrames\(/g)]).toHaveLength(1)
  })
  // Final review 12: the window may not know every use a tab has when it closes
  it('a closed tab gives back every use it has in one call', () => {
    const release = ipc.slice(ipc.indexOf("ipcMain.handle('remote.preview.release'"), ipc.indexOf("ipcMain.handle('remote.preview.join'"))
    expect(release).toContain("if (typeof o.tabId !== 'string' || o.tabId === '') return")
    expect(release).toContain("if (typeof o.forwardId === 'string') previewForwards!.release(o.forwardId, o.tabId)")
    expect(release).toContain('else if (o.forwardId === undefined) previewForwards!.releaseUser(o.tabId)')
  })
  it('ends every forward where the Kubernetes forwards end theirs: a new document, a renderer that is gone, the quit', () => {
    expect(ipc).toContain('onNewDocument.push(() => previewForwards!.stopAll())')
    expect(ipc).toMatch(/app\.once\('will-quit', \(\) => previewForwards!\.stopAll\(\)\)/)
    expect(ipc).toMatch(/win\.webContents\.on\('render-process-gone', \(\) => previewForwards!\.stopAll\(\)\)/)
  })
  it('tells the registry when a Runtime was paired again or removed', () => {
    expect(ipc).toMatch(/onClientChange: \(runtimeId\) => \{[^}]*previewForwards\?\.runtimeChanged\(runtimeId\)/)
  })
  // A1: no CLI verb, MCP tool, Host command, plugin API or agent browser helper opens a forward
  it('has no other entry', () => {
    const users = filesUnder(src)
      .filter((f) => /previewForwards|remote\.preview\.|openSshPortForward/.test(readFileSync(f, 'utf8')))
      .map((f) => path.relative(src, f).replace(/\\/g, '/'))
      .sort()
    for (const f of users)
      expect(
        // The transport, the registry, the gate it asks (by the type of its answer), the window's IPC with its declared
        // shape, and the renderer that calls it
        ['core/remote/sshTransport.ts', 'core/types.ts', 'main/ipc.ts', 'main/remote/previewForwards.ts', 'main/remote/runtimes.ts', 'preload/index.ts'].includes(f) ||
          f.startsWith('renderer/src/'),
        f
      ).toBe(true)
    // Said once more by name, so a new file in one of these is a failure that says where: the CLI, the Host, the two
    // plugin sides, MCP, the agent's browser, orchestration, and the ACP bridge
    for (const dir of ['cli', 'host', 'pluginHost', 'piAcp', 'main/plugins', 'main/agentBrowser', 'core/mcp', 'core/plugins', 'core/agentBrowser', 'core/orchestration', 'core/acp'])
      expect(users.filter((f) => f.startsWith(dir + '/')), dir).toEqual([])
  })
})

describe('a preview guest’s page', () => {
  // Real check of the remote preview (12-24): a guest's background is transparent unless the element says otherwise, so
  // a page that names no background showed its black text on the app's dark stage
  it('is drawn on the browser’s own canvas: a page that names no background is not see-through', () => {
    const attach = guest.slice(guest.indexOf("win.webContents.on('will-attach-webview'"), guest.indexOf("win.webContents.on('did-attach-webview'"))
    expect(attach).toContain('prefs.transparent = false')
    // A plugin's panel keeps what its own rule gave it: it is drawn in the app's colours
    expect(attach.indexOf("if (decision === 'plugin') return")).toBeLessThan(attach.indexOf('prefs.transparent = false'))
  })
})

describe('the guard of a remote preview guest', () => {
  it('is handed what it asks from index.ts, which builds it before the window', () => {
    expect(index).toMatch(/const remoteGuests = createRemoteGuests\(\)/)
    expect(index).toMatch(/installPreviewGuards\(win, \(id\) => agentGuests\.isAgentGuest\(id\), panelGuests, pageKeys, remoteGuests\)/)
  })
  it('a new window says which guest asked', () => {
    // Final review 13: and whether the guest is a remote preview's, which the renderer cannot tell once its tab closed
    expect(guest).toContain("win.webContents.send('preview:popup', { url, guestId: guest.id, remote: remote?.runtimeOf(guest) != null })")
  })
  it('holds a remote guest’s move of the whole tab to the remote rule, and reports the one it refused', () => {
    const hold = guest.slice(guest.indexOf('const holdToRule'), guest.indexOf("guest.on('will-navigate'"))
    // The agent's rule first, as before
    expect(hold.indexOf('agentNavigationAllowed(')).toBeLessThan(hold.indexOf('remoteMoveAllowed('))
    expect(hold).toMatch(/const runtimeId = remote\?\.runtimeOf\(guest\) \?\? null/)
    expect(hold).toContain('e.isMainFrame === false')
    // Only to a forward on its own number, or to a port this guest's own page has been on (its tab's, when moved)
    expect(hold).toMatch(/remoteMoveAllowed\(to, remoteMovePorts\(remote\.ports\(runtimeId\), been\)\)/)
    const attach = guest.slice(guest.indexOf("win.webContents.on('did-attach-webview'"), guest.indexOf('const holdToRule'))
    expect(attach).toMatch(/const been = new Set<number>\(\)\s*guest\.on\('did-navigate', \(_e, url\) => \{\s*const port = loopbackPortOf\(url\)\s*if \(port !== null\) been\.add\(port\)\s*\}\)/)
    expect(hold).toMatch(/e\.preventDefault\(\)\s*if \(!win\.isDestroyed\(\)\) win\.webContents\.send\('preview:otherPort', \{ url: to, guestId: guest\.id \}\)/)
    expect(guest).toContain("guest.on('will-redirect', (e, url) => holdToRule(e, url))")
  })
})
