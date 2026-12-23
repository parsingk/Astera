// The plugin panel guests' wiring (ADR-008), read from the source like the other *Wiring tests: the parts are tested on
// their own (core/plugins/panelGuest.test.ts, plugins/panelGuests.test.ts, ipcGuard.test.ts).
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const read = (rel: string): string => readFileSync(path.resolve(__dirname, rel), 'utf8')

describe('plugin panel guests wiring', () => {
  it('registers the plugin scheme as privileged beside the media one', () => {
    expect(read('index.ts')).toMatch(/\{ scheme: PLUGIN_SCHEME, privileges: \{ standard: true, secure: true \} \}/)
  })

  it('routes a plugin partition to the panel guests in the preview attach guard, before the preview rule', () => {
    const guest = read('preview/guest.ts')
    expect(guest).toMatch(/const decision = plugins \? plugins\.decideAttach\(params, prefs\) : 'preview'\s*if \(decision === 'refuse'\) \{\s*e\.preventDefault\(\)\s*return\s*\}\s*if \(decision === 'plugin'\) return/)
    expect(guest).toMatch(/win\.webContents\.on\('did-attach-webview', \(_e, guest\) => \{\s*(?:\/\/[^\n]*\n\s*)*if \(plugins\?\.attached\(guest\)\) return/)
  })

  // Plugin panel theme design: the renderer sends the table, main keeps and pushes it, the bridge preload asks at start
  it('serves panels the fonts from panelFontsDir in both places the panel guests are made', () => {
    for (const file of ['index.ts', 'ipc.ts']) expect(read(file), file).toContain("fontsDir: panelFontsDir(process.env['ELECTRON_RENDERER_URL'], __dirname),")
  })

  it('carries the theme from the renderer to every panel', () => {
    const theme = read('../renderer/src/lib/theme.tsx')
    const applied = theme.indexOf('    applyTheme(theme)\n')
    expect(applied).toBeGreaterThan(0)
    // Caught, as the file's other calls are (final review m10)
    expect(theme.indexOf('    window.api.plugins.setPanelTheme(panelThemeVars(theme)).catch(() => {})\n')).toBe(applied + '    applyTheme(theme)\n'.length)
    const ipc = read('ipc.ts')
    expect(ipc).toContain("ipcMain.handle('plugins.setPanelTheme', (_e, vars: unknown) => panelGuests.setPanelTheme(vars))")
    expect(ipc).toContain("ipcMain.onGuest('plugin-ui.theme', (e) => {\n    e.returnValue = panelGuests.themeCss()\n  })")
    expect(read('../preload/index.ts')).toContain("setPanelTheme: invoke('plugins.setPanelTheme'),")
    const bridge = read('../preload/pluginBridge.ts')
    expect(bridge).toContain("ipcRenderer.sendSync('plugin-ui.theme')")
    expect(bridge).toMatch(/kind === 'theme'/)
    expect(bridge).toContain("new Event('astera:themechange')")
    // The page cannot listen for 'theme' itself: it is the preload's, not one of the page's listener kinds
    expect(bridge).toContain("const listeners: Record<string, Set<Listener>> = { 'files.open': new Set(), 'host.message': new Set(), 'panels.open': new Set() }")
  })

  it('answers the bridge through the guard’s guest channel, and preparePanel through the guarded ipcMain', () => {
    const ipc = read('ipc.ts')
    expect(ipc).toMatch(/ipcMain\.handleGuest\('plugin-ui\.call', \(e, _guest, method: unknown, payload: unknown\) => panelGuests\.call\(e\.sender\.id, method, payload\)\)/)
    expect(ipc).toMatch(/ipcMain\.handle\('plugins\.preparePanel', \(_e, pluginId: unknown, panelId: unknown, projectRoot: unknown, place: unknown\) =>/)
    expect(ipc).toContain('path.isAbsolute(projectRoot) ? projectRoot : null, readPanelPlace(place))')
    expect(read('../preload/index.ts')).toContain("preparePanel: invoke('plugins.preparePanel'),")
    // Final review of plugins dev M4: a change the app makes holds the plugin's prepares until it is done
    expect(ipc).toMatch(/panelGuests\.hold\(id, plugins\.setEnabled\(id as string, enabled === true, ends\)\)/)
    expect(ipc).toMatch(/panelGuests\.hold\(id, plugins\.remove\(/)
    // Arguments that are not ids are refused with a code the renderer words, as every other refusal
    expect(ipc).toContain("{ ok: false, code: 'invalid', reason: 'plugins.preparePanel needs a plugin id and a panel id' }")
  })

  it('builds the bridge preload as its own entry, exposing astera on three channels only: calls out, events in, the theme at start', () => {
    const config = readFileSync(path.resolve(__dirname, '../../electron.vite.config.ts'), 'utf8')
    expect(config).toMatch(/input: \{ index: 'src\/preload\/index\.ts', pluginBridge: 'src\/preload\/pluginBridge\.ts' \}/)
    const bridge = read('../preload/pluginBridge.ts')
    expect(bridge).toContain("import { contextBridge, ipcRenderer } from 'electron'")
    expect(bridge).toContain("contextBridge.exposeInMainWorld('astera', {")
    // One invoke channel, one event channel and the theme asked once at start (plugin panel theme design), nothing else
    expect([...bridge.matchAll(/ipcRenderer\.(\w+)\('([^']+)'/g)].map((m) => `${m[1]} ${m[2]}`).sort()).toEqual([
      'invoke plugin-ui.call',
      'on plugin-ui.event',
      'sendSync plugin-ui.theme'
    ])
    expect([...bridge.matchAll(/exposeInMainWorld/g)]).toHaveLength(1)
  })

  it('wires the broker: the asker on its own channels, the Host route, and the Host code’s posts to the panels', () => {
    const ipc = read('ipc.ts')
    expect(ipc).toContain("ipcMain.handle('plugins.answer', (_e, id: unknown, answer: unknown) => panelAsker.answer(id, answer))")
    // The person's time starts when the prompt is on screen, not when it was queued (final review I4)
    expect(ipc).toContain("ipcMain.handle('plugins.askShown', (_e, id: unknown) => panelAsker.shown(id))")
    expect(read('../renderer/src/components/PanelAsks.tsx')).toContain('window.api.plugins.askShown(')
    expect(ipc).toContain("send('plugins:ask', { id, ask })")
    expect(ipc).toContain('panelGuests.brokerFrom({')
    expect(ipc).toMatch(/if \(m\.t === 'plugin-panel-post'\) \{\s*panelGuests\.deliverHostMessage\(m\.plugin, m\.panel, m\.message\)/)
    // Plugin results in tabs: a tab a panel asks for, and what one changed of itself, reach the window
    // and so does a file opened in a panel whose tab, in another project, could not take it (plugin "remote unsupported"
    // marks, final review declined 12)
    for (const [field, channel] of [['openPanel', 'plugins:panel-open'], ['updatePanel', 'plugins:panel-update'], ['openRefused', 'plugins:open-refused']]) {
      expect(ipc).toContain(`${field}: (a) => send('${channel}', a)`)
      expect(read('../preload/index.ts')).toContain(`'${channel}',`)
    }
    // Plugin agent tools design §3: a change waiting for the person reaches the window
    expect(ipc).toMatch(/if \(m\.t === 'plugin-attention' \|\| m\.t === 'plugin-attention-end'\) \{\s*send\('plugins:attention', m\)/)
    // Batch C design §1a: what a plugin's Host code set in its status bar reaches the window
    expect(ipc).toMatch(/if \(m\.t === 'plugin-status-text'\) \{\s*send\('plugins:status-text', \{ plugin: m\.plugin, item: m\.item, text: m\.text \}\)/)
    expect(read('../preload/index.ts')).toContain("'plugins:status-text',")
  })
})

describe('plugin panels: final review wiring', () => {
  // I1: a guest whose element moved it to another partition by its webpreferences never attaches, preview or plugin
  it('refuses an attach whose preferences name another partition than the element, before either rule', () => {
    const guest = read('preview/guest.ts')
    expect(guest).toMatch(
      /win\.webContents\.on\('will-attach-webview', \(e, prefs, params\) => \{\s*(?:\/\/[^\n]*\n\s*)*const asked = \(prefs as \{ partition\?: string \}\)\.partition\s*if \(asked !== undefined && asked !== params\.partition\) \{\s*e\.preventDefault\(\)\s*return\s*\}/
    )
    // The preview rule turns the dangerous preferences off too
    for (const k of ['prefs.webviewTag = false', 'prefs.allowRunningInsecureContent = false', 'prefs.experimentalFeatures = false', 'prefs.nodeIntegrationInSubFrames = false'])
      expect(guest, k).toContain(k)
    expect(guest).toContain('delete prefs.enableBlinkFeatures')
  })

  // M1: no session hands a link to the operating system on a page's say-so; main opens links itself
  it('refuses openExternal in the preview sessions and in the app’s own session, and preview guests pick no Bluetooth device', () => {
    const guest = read('preview/guest.ts')
    expect(guest).toMatch(/callback\(permission !== 'openExternal' && permissionAllowed\(details\.requestingUrl\)\)/)
    expect(guest).toMatch(/guest\.on\('select-bluetooth-device', \(ev, _devices, callback\) => \{\s*ev\.preventDefault\(\)\s*callback\(''\)\s*\}\)/)
    expect(read('index.ts')).toMatch(/session\.defaultSession\.setPermissionRequestHandler\(\(_wc, permission, callback\) => callback\(permission !== 'openExternal'\)\)/)
  })

  // I2: turning a plugin off, removing or replacing it through this app forgets it first, and a watch catches the CLI
  it('forgets a plugin before the Host turns it off, removes or replaces it, and watches while anything is open', () => {
    const ipc = read('ipc.ts')
    expect(ipc).toMatch(/ipcMain\.handle\('plugins\.setEnabled', \(_e, id: unknown, enabled: unknown, o: unknown\) => \{[\s\S]*?if \(enabled !== true\) panelGuests\.forget\(id\)/)
    // PE-D part 3: the removal carries whether to delete its data too; a Delete of kept data only touches no panel (final
    // review m9), before anything is forgotten
    expect(ipc).toMatch(/ipcMain\.handle\('plugins\.remove', async \(_e, id: unknown, o: unknown\) => \{[\s\S]*?panelGuests\.forget\(id\)\s*const answer = await afterChange\(panelGuests\.hold\(id, plugins\.remove\(id, opts\)\)\)/)
    expect(ipc).toMatch(/if \(typeof id !== 'string' \|\| opts\?\.keptOnly === true\) return plugins\.remove\(id as string, opts\)\s*panelGuests\.forget\(id\)/)
    expect(ipc).toMatch(/const replaces = \(a as \{ expect\?: \{ name\?: unknown \} \} \| null\)\?\.expect\?\.name\s*if \(typeof replaces === 'string'\) \{\s*panelGuests\.forget\(replaces\)/)
    // Phase 2 remaining, final review M14: one timed list read, whose change both tells the renderer and refreshes the panels
    expect(ipc).not.toMatch(/setInterval\(\(\) => \{\s*if \(panelGuests\.active\(\)\) void panelGuests\.refresh\(\)/)
    expect(ipc).toMatch(/send: \(\) => \{\s*send\('plugins:changed', null\)\s*if \(panelGuests\.active\(\)\) void panelGuests\.refresh\(\)\s*\}/)
    expect(ipc).toMatch(/setInterval\(\(\) => void pluginListWatch\.check\(\), PANEL_WATCH_MS\)\.unref\(\)/)
    expect(ipc).toMatch(/return r\.ok \? pluginRowsOf\(r\.body\) : null/)
  })

  // Phase 2 gate: a plugin the app removed starts with nothing when installed again, and only once the Host agreed
  // Phase 4 final review m19: Safe Mode closes panels by the list it changes, not before the Host has agreed
  it('closes no panel before the Host turns Safe Mode on', () => {
    const ipc = read('ipc.ts')
    const handler = ipc.slice(ipc.indexOf("ipcMain.handle('plugins.safeMode'"), ipc.indexOf("ipcMain.handle('plugins.safeMode'") + 400)
    expect(handler).toMatch(/afterChange\(plugins\.safeMode\(on === true\)\)/)
    expect(handler.split('afterChange')[0]).not.toMatch(/panelGuests\.forget/)
  })

  it('wipes a plugin’s panel storage only once the Host has removed it', () => {
    const ipc = read('ipc.ts')
    const handler = ipc.slice(ipc.indexOf("ipcMain.handle('plugins.remove'"), ipc.indexOf("ipcMain.handle('plugins.logs'"))
    // Phase 2 remaining: the change is followed by a read of the list (afterChange), which the wipe still waits behind
    expect(handler).toMatch(/const answer = await afterChange\(panelGuests\.hold\(id, plugins\.remove\(id, opts\)\)\)\s*\n[^\n]*\n\s*if \(answer\.ok\) panelGuests\.forget\(id, \{ wipe: true \}\)/)
  })

  // Phase 2 gate, spec E3 "audit": the app's half of the log, in the profile's plugins folder beside the Host's, its
  // errors and a failed wipe in a log of the app's own (final review M6), and written out at quit (final review I1)
  it('gives the panel guests the app’s audit file beside the Host’s, a log, and drains the audit at quit', () => {
    const src = read('index.ts')
    expect(src).toMatch(/const pluginPanelsLog = lineLog\(path\.join\(app\.getPath\('userData'\), 'plugin-panels\.log'\)\)/)
    expect(src).toMatch(
      /const pluginAudit = createPluginAudit\(\{\s*file: path\.join\(pluginsRoot\(app\.getPath\('userData'\)\), AUDIT_APP_FILE\),\s*onError: \(m\) => pluginPanelsLog\(`plugins audit: \$\{m\}`\)/
    )
    expect(src).toMatch(/const panelGuests = createPanelGuests\(\{[\s\S]*?audit: pluginAudit,\s*log: pluginPanelsLog/)
    // Beside the logs' own flush at quit, in the handler that does it (there is more than one will-quit)
    for (const event of ['before-quit', 'will-quit']) {
      const handlers = src.split(`app.on('${event}'`).slice(1).map((h) => h.slice(0, h.indexOf('\n})')))
      expect(handlers.find((h) => h.includes('flushAllLogsSync()')), event).toContain('pluginAudit.drainSync()')
    }
  })

  // M7: the two preloads can never share a chunk a sandbox cannot load. The bridge imports electron and one module of its
  // own (the theme style, plugin panel theme design) that imports nothing and that no other source imports, so the
  // bundler has nothing to share between the two entries
  it('keeps the bridge preload to electron and a module only it uses', () => {
    const imports = [...read('../preload/pluginBridge.ts').matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
    expect(imports).toEqual(['electron', '../core/plugins/panelThemeStyle'])
    expect(read('../core/plugins/panelThemeStyle.ts')).not.toMatch(/^\s*(import|export .* from)\b/m)
    const src = path.resolve(__dirname, '..')
    const users: string[] = []
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p) && /panelThemeStyle'/.test(readFileSync(p, 'utf8'))) users.push(path.relative(src, p).split(path.sep).join('/'))
      }
    }
    walk(src)
    expect(users).toEqual(['preload/pluginBridge.ts'])
  })
})

// PE-B part 1 screen check: Electron puts "Error invoking remote method '<channel>': Error: " before what main threw, so
// a panel read that before the code the guide promises first. The bridge takes it off.
describe('the bridge’s refusals, as a panel reads them', () => {
  it('start with main’s code', () => {
    const bridge = read('../preload/pluginBridge.ts')
    const m = /\.replace\((\/\^Error invoking remote method[^\n]*?\/), ''\)/.exec(bridge)
    expect(m, 'the bridge strips Electron’s prefix').not.toBeNull()
    const re = new Function(`return ${m![1]}`)() as RegExp
    expect("Error invoking remote method 'plugin-ui.call': Error: NO_GESTURE: net.request needs a key press".replace(re, '')).toBe('NO_GESTURE: net.request needs a key press')
    expect('NOT_GRANTED: no'.replace(re, '')).toBe('NOT_GRANTED: no')
  })
})
