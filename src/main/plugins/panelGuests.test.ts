import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPanelGuests } from './panelGuests'
import type { PluginRow } from '../../core/plugins/pluginRows'
import { PLUGIN_UI_CSP } from '../../core/plugins/panelGuest'
import type { PluginAudit, PluginAuditRecord } from '../../core/plugins/pluginAudit'
import { panelThemeVars } from '../../core/theme/panelTheme'
import { THEMES, themeById } from '../../core/theme/themes'

// ADR-008 in main: a prepared panel, the plugin's session and files, how its guest attaches, and its bridge
type Handler = (req: { url: string }) => Promise<Response>
let dir: string
let pkg: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-panel-guests-'))
  pkg = path.join(dir, 'installed', 'hello-panel')
  await fs.mkdir(path.join(pkg, 'dist', 'ui'), { recursive: true })
  await fs.writeFile(path.join(pkg, 'dist', 'ui', 'index.html'), '<!doctype html><title>hello</title>')
  await fs.writeFile(path.join(pkg, 'dist', 'ui', 'app.js'), 'void 0')
  await fs.mkdir(path.join(dir, 'outside'), { recursive: true })
  await fs.writeFile(path.join(dir, 'outside', 'secret.txt'), 'secret')
  // The app's own typefaces, which panels load from the reserved path
  await fs.mkdir(path.join(dir, 'fonts', 'Geist'), { recursive: true })
  await fs.writeFile(path.join(dir, 'fonts', 'Geist', 'Geist-Regular.woff2'), 'wOF2')
  await fs.writeFile(path.join(dir, 'fonts', 'Geist', 'notes.ttf'), 'ttf')
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const row = (over: Partial<PluginRow> = {}): PluginRow => ({
  id: 'hello-panel',
  enabled: true,
  status: 'ready',
  ui: 'dist/ui/index.html',
  dir: pkg,
  permissions: ['commands.register', 'panels.register'],
  contributes: { commands: [], panels: [{ id: 'main', title: 'Hello' }] },
  ...over
})

function fakeSessions() {
  const handlers = new Map<string, Handler>()
  const permissionRefusals: string[] = []
  const made: string[] = []
  // Electron hands back the same session object for a partition, and a guest's session is that object
  const cache = new Map<string, unknown>()
  const fromPartition = (partition: string) => {
    const known = cache.get(partition)
    if (known) return known
    const made1 = makeSession(partition)
    cache.set(partition, made1)
    return made1
  }
  const downloadsRefused: string[] = []
  const proxies: { partition: string; config: unknown }[] = []
  const pairingRefused: string[] = []
  const wiped: string[] = []
  /** What the wipe waits for, and whether it fails: set by a test. */
  const wipe: { gate: Promise<void>; fail: boolean } = { gate: Promise.resolve(), fail: false }
  const makeSession = (partition: string) => ({
    partition,
    clearStorageData: async () => {
      wiped.push(`${partition} storage`)
      await wipe.gate
      if (wipe.fail) throw new Error('disk busy')
    },
    clearCache: async () => void wiped.push(`${partition} cache`),
    on: (ev: string, fn: (e: { preventDefault: () => void }) => void) => {
      if (ev === 'will-download') fn({ preventDefault: () => void downloadsRefused.push(partition) })
    },
    setProxy: async (config: unknown) => void proxies.push({ partition, config }),
    setBluetoothPairingHandler: (fn: (d: unknown, cb: (r: { confirmed: boolean }) => void) => void) => fn({}, (r) => void (!r.confirmed && pairingRefused.push(partition))),
    setDevicePermissionHandler: (fn: () => boolean) => void (!fn() && pairingRefused.push(`${partition} device`)),
    protocol: {
      handle: (scheme: string, fn: Handler) => {
        made.push(`${partition} ${scheme}`)
        handlers.set(partition, fn)
      }
    },
    setPermissionRequestHandler: (fn: (wc: unknown, p: string, cb: (ok: boolean) => void) => void) => fn(null, 'camera', (ok) => void (!ok && permissionRefusals.push(partition))),
    setPermissionCheckHandler: (fn: () => boolean) => void (!fn() && permissionRefusals.push(`${partition} check`))
  })
  const sessionOf = (partition: string): unknown => cache.get(partition) ?? { partition }
  return { fromPartition, handlers, made, permissionRefusals, sessionOf, downloadsRefused, proxies, pairingRefused, wiped, wipe }
}

let tokens = 0
/** What panels wrote to the clipboard (the fake Electron clipboard every manager here gets). */
let clipboardWrites: string[] = []
const make = (rows: PluginRow[] | null, o: { audit?: PluginAudit; log?: (m: string) => void; watchKeys?: (guest: unknown) => void; now?: () => number } = {}) => {
  const sessions = fakeSessions()
  currentSessions = sessions
  const trusted: { id: number; guest: unknown }[] = []
  const untrusted: number[] = []
  const guests = createPanelGuests({
    listPlugins: async () => rows,
    fromPartition: sessions.fromPartition as never,
    bridgePreload: '/out/preload/pluginBridge.js',
    fontsDir: path.join(dir, 'fonts'),
    clipboard: { writeText: (text: string) => void clipboardWrites.push(text) },
    trustGuest: (contents, guest) => void trusted.push({ id: contents.id, guest }),
    untrustGuest: (id) => void untrusted.push(id),
    now: o.now ?? (() => 1000),
    token: () => `tok${++tokens}`,
    ...(o.audit ? { audit: o.audit } : {}),
    ...(o.log ? { log: o.log } : {}),
    ...(o.watchKeys ? { watchKeys: o.watchKeys } : {})
  })
  return { guests, sessions, trusted, untrusted }
}
let currentSessions: ReturnType<typeof fakeSessions> | null = null

describe('prepare', () => {
  it('answers the page and partition of an enabled, ready plugin’s contributed panel, and sets its session up once', async () => {
    const { guests, sessions } = make([row()])
    const first = await guests.prepare('hello-panel', 'main', null)
    expect(first).toEqual({ ok: true, url: expect.stringMatching(/^astera-plugin:\/\/hello-panel\/dist\/ui\/index\.html\?panel=main&t=tok\d+$/), partition: 'plugin-hello-panel' })
    await guests.prepare('hello-panel', 'main', null)
    expect(sessions.made).toEqual(['plugin-hello-panel astera-plugin'])
    // The plugin's session grants no permission, asked either way
    expect(sessions.permissionRefusals).toEqual(['plugin-hello-panel', 'plugin-hello-panel check'])
  })

  it('refuses a plugin that is missing, disabled, not ready, has no page, or does not contribute the panel', async () => {
    const cases: [PluginRow[], string, string, string][] = [
      [[], 'hello-panel', 'missing', 'no plugin hello-panel is installed'],
      [[row({ enabled: false })], 'hello-panel', 'disabled', 'hello-panel is disabled'],
      [[row({ status: 'incompatible' })], 'hello-panel', 'notReady', 'hello-panel is incompatible'],
      [[row({ ui: undefined })], 'hello-panel', 'noUi', 'hello-panel has no ui page'],
      [[row({ contributes: { commands: [], panels: [] } })], 'hello-panel', 'noPanel', 'hello-panel contributes no panel main']
    ]
    // The code is what the renderer words in the person's language; the reason stays for logs
    for (const [rows, id, code, reason] of cases) expect(await make(rows).guests.prepare(id, 'main', null), reason).toEqual({ ok: false, code, reason })
  })
})

describe('the plugin’s files', () => {
  const served = async (rows: PluginRow[], url: string) => {
    const m = make(rows)
    await m.guests.prepare('hello-panel', 'main', null)
    return m.sessions.handlers.get('plugin-hello-panel')!({ url })
  }

  it('serves a file inside the package with the CSP header and its type', async () => {
    const r = await served([row()], 'astera-plugin://hello-panel/dist/ui/index.html?panel=main')
    expect(r.status).toBe(200)
    expect(r.headers.get('content-security-policy')).toBe(PLUGIN_UI_CSP)
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await r.text()).toBe('<!doctype html><title>hello</title>')
    expect((await served([row()], 'astera-plugin://hello-panel/dist/ui/app.js')).headers.get('content-type')).toBe('text/javascript; charset=utf-8')
  })

  it('refuses a request the URL rules refuse, and a missing file', async () => {
    expect((await served([row()], 'astera-plugin://hello-panel/dist/%2e%2e%2f%2e%2e%2f..%2foutside/secret.txt')).status).toBe(403)
    expect((await served([row()], 'astera-plugin://hello-panel/dist/ui/missing.js')).status).toBe(404)
  })

  // Review Focus 3: a link inside the package that points out of it
  it('refuses a file reached through a link inside the package that points outside it', async () => {
    await fs.symlink(path.join(dir, 'outside'), path.join(pkg, 'dist', 'linked'), 'junction')
    expect((await served([row()], 'astera-plugin://hello-panel/dist/linked/secret.txt')).status).toBe(403)
  })

  it('serves the app’s font at the reserved path', async () => {
    const r = await served([row()], 'astera-plugin://hello-panel/__astera__/fonts/Geist/Geist-Regular.woff2')
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('font/woff2')
    expect(r.headers.get('content-security-policy')).toBe(PLUGIN_UI_CSP)
    expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await r.text()).toBe('wOF2')
  })

  it('serves nothing else at the reserved path, and never the plugin’s own file there', async () => {
    expect((await served([row()], 'astera-plugin://hello-panel/__astera__/fonts/Geist/notes.ttf')).status).toBe(404)
    expect((await served([row()], 'astera-plugin://hello-panel/__astera__/fonts/missing.woff2')).status).toBe(404)
    expect([403, 404]).toContain((await served([row()], 'astera-plugin://hello-panel/__astera__/fonts/%2e%2e%2fsecret.woff2')).status)
    expect([403, 404]).toContain((await served([row()], 'astera-plugin://hello-panel/__astera__/fonts/..%2f..%2foutside%2fsecret.txt')).status)
    await fs.mkdir(path.join(pkg, '__astera__', 'fonts'), { recursive: true })
    await fs.writeFile(path.join(pkg, '__astera__', 'fonts', 'mine.woff2'), 'plugin font')
    expect((await served([row()], 'astera-plugin://hello-panel/__astera__/fonts/mine.woff2')).status).toBe(404)
  })

  // Review Focus 5: a plugin disabled after its panel was prepared serves nothing new
  it('serves nothing once a later prepare finds the plugin disabled', async () => {
    const rows = [row()]
    const m = make(rows)
    await m.guests.prepare('hello-panel', 'main', null)
    rows[0] = row({ enabled: false })
    expect(await m.guests.prepare('hello-panel', 'main', null)).toEqual({ ok: false, code: 'disabled', reason: 'hello-panel is disabled' })
    expect((await m.sessions.handlers.get('plugin-hello-panel')!({ url: 'astera-plugin://hello-panel/dist/ui/index.html' })).status).toBe(403)
  })
})

describe('attaching and the bridge', () => {
  const guest = (id: number, partition: string) => {
    const listeners = new Map<string, (...a: unknown[]) => void>()
    let openHandler: (() => { action: string }) | null = null
    const g = {
      id,
      webrtc: null as string | null,
      closed: false,
      session: currentSessions!.sessionOf(partition),
      setWebRTCIPHandlingPolicy: (p: string) => void (g.webrtc = p),
      close: () => void (g.closed = true),
      setWindowOpenHandler: (fn: () => { action: string }) => void (openHandler = fn),
      on: (ev: string, fn: (...a: unknown[]) => void) => void listeners.set(ev, fn),
      once: (ev: string, fn: (...a: unknown[]) => void) => void listeners.set(ev, fn),
      emit: (ev: string, ...a: unknown[]) => listeners.get(ev)?.(...a),
      open: () => openHandler?.()
    }
    return g
  }

  it('attaches a prepared panel with only the bridge preload and the guest rules forced, and refuses an unprepared one', async () => {
    const { guests } = make([row()])
    const p = await guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    const prefs: Record<string, unknown> = { preload: 'file:///evil.js', nodeIntegration: true, sandbox: false }
    expect(guests.decideAttach({ partition: p.partition, src: p.url }, prefs)).toBe('plugin')
    expect(prefs).toEqual({
      preload: '/out/preload/pluginBridge.js',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      webviewTag: false,
      disablePopups: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false
    })
    expect(guests.decideAttach({ partition: p.partition, src: 'astera-plugin://hello-panel/dist/ui/app.js' }, {})).toBe('refuse')
    expect(guests.decideAttach({ partition: 'persist:preview', src: 'http://localhost:5173/' }, {})).toBe('preview')
  })

  it('trusts the attached guest for its plugin, opens no window, keeps it on its host and forgets it when it goes', async () => {
    const { guests, trusted } = make([row()])
    const p = await guests.prepare('hello-panel', 'main', '/work/proj')
    if (!p.ok) throw new Error(p.reason)
    guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const g = guest(41, p.partition)
    expect(guests.attached(g as never)).toBe(true)
    expect(trusted).toEqual([{ id: 41, guest: { pluginId: 'hello-panel', host: 'hello-panel' } }])
    expect(g.webrtc).toBe('disable_non_proxied_udp')
    expect(g.open()).toEqual({ action: 'deny' })
    const away = { preventDefault: vi.fn() }
    g.emit('will-navigate', away, 'https://example.com/')
    expect(away.preventDefault).toHaveBeenCalled()
    const stay = { preventDefault: vi.fn() }
    g.emit('will-navigate', stay, 'astera-plugin://hello-panel/dist/ui/other.html')
    expect(stay.preventDefault).not.toHaveBeenCalled()
    expect(await guests.call(41, 'context', null)).toEqual({ plugin: 'hello-panel', panel: 'main', view: 'tab' })
    g.emit('destroyed')
    await expect(guests.call(41, 'context', null)).rejects.toThrow('PANEL_GONE')
    // A guest of another partition is not this manager's
    expect(guests.attached(guest(42, 'persist:preview') as never)).toBe(false)
  })

  it('names the open project in context only when workspace.read is granted, and refuses what the bridge does not answer', async () => {
    const { guests } = make([row({ permissions: ['panels.register', 'workspace.read'] })])
    const p = await guests.prepare('hello-panel', 'main', path.resolve('/work/proj'))
    if (!p.ok) throw new Error(p.reason)
    guests.decideAttach({ partition: p.partition, src: p.url }, {})
    guests.attached(guest(7, p.partition) as never)
    expect(await guests.call(7, 'context', null)).toEqual({ plugin: 'hello-panel', panel: 'main', view: 'tab', project: { root: path.resolve('/work/proj'), name: 'proj' } })
    await expect(guests.call(7, 'files.delete', null)).rejects.toThrow('UNKNOWN_METHOD: files.delete')
  })

  // Plugin panel theme design: the theme a panel draws from, kept by main and pushed to every open panel
  it('themeCss starts as the default theme', () => {
    const { guests } = make([row()])
    expect(guests.themeCss()).toContain('--astera-bg: #0a0a0a;')
    expect(guests.themeCss()).toContain(':root {')
  })

  it('setPanelTheme keeps public names only and pushes to live guests', async () => {
    const { guests } = make([row()])
    const p = await guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const sent: unknown[][] = []
    guests.attached(Object.assign(guest(51, p.partition), { send: (...a: unknown[]) => void sent.push(a) }) as never)
    guests.setPanelTheme({ '--astera-bg': '#17171a', '--astera-text': '#d0d0d6', '--x': 'red', '--astera-accent': 'red} body{color:red', '--astera-panel': 5 })
    const css = guests.themeCss()
    expect(css).toContain('--astera-bg: #17171a;')
    expect(css).toContain('--astera-text: #d0d0d6;')
    expect(css).not.toContain('--x')
    expect(css).not.toContain('body{')
    expect(css).not.toContain('--astera-panel')
    expect(sent).toEqual([['plugin-ui.event', 'theme', css]])
    guests.setPanelTheme('not a table')
    expect(guests.themeCss()).toBe(css)
  })

  it('a guest that attaches later is sent nothing at attach, reads the last table, and gets the next one', async () => {
    const { guests } = make([row()])
    guests.setPanelTheme({ '--astera-bg': '#1e1f22' })
    const p = await guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const sent: unknown[][] = []
    guests.attached(Object.assign(guest(52, p.partition), { send: (...a: unknown[]) => void sent.push(a) }) as never)
    expect(sent).toEqual([])
    expect(guests.themeCss()).toContain('--astera-bg: #1e1f22;')
    guests.setPanelTheme({ '--astera-bg': '#17171a' })
    expect(sent).toEqual([['plugin-ui.event', 'theme', guests.themeCss()]])
    expect(guests.themeCss()).toContain('--astera-bg: #17171a;')
  })

  // Final review m1: the renderer applies the same theme again (the plugin list arriving at start); no panel hears it
  it('pushes nothing when the table did not change', async () => {
    const { guests } = make([row()])
    const p = await guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const sent: unknown[][] = []
    guests.attached(Object.assign(guest(53, p.partition), { send: (...a: unknown[]) => void sent.push(a) }) as never)
    guests.setPanelTheme(panelThemeVars(themeById('orion')))
    guests.setPanelTheme(panelThemeVars(themeById('orion')))
    expect(sent).toHaveLength(1)
  })

  // Final review m5: what the filter drops would vanish silently, so every built-in theme must pass it whole
  it('keeps every name of every built-in theme', () => {
    const { guests } = make([row()])
    for (const t of THEMES) {
      guests.setPanelTheme(panelThemeVars(t))
      for (const [name, value] of Object.entries(panelThemeVars(t))) expect(guests.themeCss(), `${t.id} ${name}`).toContain(`${name}: ${value};`)
    }
  })

  // PE-F: a panel shows its own text in the app's language, which the person can change while the app runs
  it('answers the app language in context, read at each call', async () => {
    const { guests } = make([row()])
    const p = await guests.prepare('hello-panel', 'main', path.resolve('/work/proj'))
    if (!p.ok) throw new Error(p.reason)
    guests.decideAttach({ partition: p.partition, src: p.url }, {})
    guests.attached(guest(7, p.partition) as never)
    let lang = 'ko'
    guests.langFrom(() => lang)
    expect(await guests.call(7, 'context', null)).toEqual({ plugin: 'hello-panel', panel: 'main', view: 'tab', lang: 'ko' })
    lang = 'ja'
    expect(await guests.call(7, 'context', null)).toMatchObject({ lang: 'ja' })
  })
})

// Screen check: a refused panel of a ready plugin took the plugin's other panels and files with it
describe('a refused panel of a usable plugin', () => {
  it('leaves the plugin’s prepared panels and files as they were', async () => {
    const m = make([row()])
    const p = await m.guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    expect(await m.guests.prepare('hello-panel', 'side', null)).toEqual({ ok: false, code: 'noPanel', reason: 'hello-panel contributes no panel side' })
    expect((await m.sessions.handlers.get('plugin-hello-panel')!({ url: p.url })).status).toBe(200)
    expect(m.guests.decideAttach({ partition: p.partition, src: p.url }, {})).toBe('plugin')
  })
})

// The plugin panels final review
describe('final review fixes', () => {
  const guestOf = (id: number, partition: string) => {
    const listeners = new Map<string, (...a: unknown[]) => void>()
    const g = {
      id,
      webrtc: null as string | null,
      closed: false,
      session: currentSessions!.sessionOf(partition),
      opened: null as null | (() => { action: string }),
      setWebRTCIPHandlingPolicy: (p: string) => void (g.webrtc = p),
      crashed: false,
      forcefullyCrashRenderer: () => void (g.crashed = true),
      close: () => void (g.closed = true),
      setWindowOpenHandler: (fn: () => { action: string }) => void (g.opened = fn),
      on: (ev: string, fn: (...a: unknown[]) => void) => void listeners.set(ev, fn),
      once: (ev: string, fn: (...a: unknown[]) => void) => void listeners.set(ev, fn),
      emit: (ev: string, ...a: unknown[]) => listeners.get(ev)?.(...a)
    }
    return g
  }
  const open = async (m: ReturnType<typeof make>, id: number, project: string | null = null) => {
    const p = await m.guests.prepare('hello-panel', 'main', project)
    if (!p.ok) throw new Error(p.reason)
    expect(m.guests.decideAttach({ partition: p.partition, src: p.url }, {})).toBe('plugin')
    const g = guestOf(id, p.partition)
    expect(m.guests.attached(g as never)).toBe(true)
    return { p, g }
  }

  // I1: the element's preferences cannot carry anything into a plugin guest
  it('rebuilds the preferences, keeping only the partition and the zoom', async () => {
    const m = make([row()])
    const p = await m.guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    const prefs: Record<string, unknown> = { partition: p.partition, zoomFactor: 1.5, webviewTag: true, experimentalFeatures: true, allowRunningInsecureContent: true, enableBlinkFeatures: 'X', javascript: true }
    m.guests.decideAttach({ partition: p.partition, src: p.url }, prefs)
    expect(prefs.partition).toBe(p.partition)
    expect(prefs.zoomFactor).toBe(1.5)
    expect(prefs.webviewTag).toBe(false)
    expect(prefs.experimentalFeatures).toBe(false)
    expect(prefs.allowRunningInsecureContent).toBe(false)
    expect('enableBlinkFeatures' in prefs).toBe(false)
    expect('javascript' in prefs).toBe(false)
  })

  // I1: a guest that lands in a plugin session with no prepared page gets no trust and goes nowhere
  it('holds a plugin session’s guest with nothing prepared behind it: no window, no navigation, no trust', async () => {
    const m = make([row()])
    await m.guests.prepare('hello-panel', 'main', null)
    const g = guestOf(9, 'plugin-hello-panel')
    expect(m.guests.attached(g as never)).toBe(true)
    expect(m.trusted).toEqual([])
    expect(g.opened?.()).toEqual({ action: 'deny' })
    const nav = { preventDefault: vi.fn() }
    g.emit('will-navigate', nav, 'astera-plugin://hello-panel/dist/ui/index.html')
    expect(nav.preventDefault).toHaveBeenCalled()
    await expect(m.guests.call(9, 'context', null)).rejects.toThrow('PANEL_GONE')
  })

  // I3: a prepared page admits one guest, once, and a guest answers what it was prepared as
  it('admits one guest per prepare, and keeps each guest’s project as it was when it attached', async () => {
    const m = make([row({ permissions: ['panels.register', 'workspace.read'] })])
    const a = await open(m, 1, path.resolve('/work/a'))
    expect(m.guests.decideAttach({ partition: a.p.partition, src: a.p.url }, {})).toBe('refuse')
    await open(m, 2, path.resolve('/work/b'))
    expect(await m.guests.call(1, 'context', null)).toMatchObject({ project: { name: 'a' } })
    expect(await m.guests.call(2, 'context', null)).toMatchObject({ project: { name: 'b' } })
  })

  // I2: turning a plugin off through this app forgets it at once: its panels close and lose the bridge, its files stop
  it('forgets a plugin: its open panels close and lose the bridge, its files and prepared pages stop', async () => {
    const m = make([row()])
    const { g } = await open(m, 5)
    const later = await m.guests.prepare('hello-panel', 'main', null)
    if (!later.ok) throw new Error(later.reason)
    m.guests.forget('hello-panel')
    // Screen check: close() alone left the page drawn with its scripts running; its renderer is ended first
    expect(g.crashed).toBe(true)
    expect(g.closed).toBe(true)
    expect(m.untrusted).toEqual([5])
    await expect(m.guests.call(5, 'context', null)).rejects.toThrow('PANEL_GONE')
    expect((await m.sessions.handlers.get('plugin-hello-panel')!({ url: later.url })).status).toBe(403)
    expect(m.guests.decideAttach({ partition: later.partition, src: later.url }, {})).toBe('refuse')
  })

  // I2: one turned off outside this app (the CLI) is caught by the watch
  it('forgets on refresh a plugin the Host no longer lists as usable', async () => {
    const rows = [row()]
    const m = make(rows)
    const { g } = await open(m, 6)
    expect(m.guests.active()).toBe(true)
    rows[0] = row({ enabled: false })
    await m.guests.refresh()
    expect(g.closed).toBe(true)
    expect(m.guests.active()).toBe(false)
  })

  // Phase 2 step 4b: a plugin installed again (plugins dev, the CLI) ends the panels showing its old pages, so each asks
  // again for the new one; a plugin that was not installed again keeps its panels
  it('forgets on refresh a plugin installed again since its panels were prepared, and keeps one that was not', async () => {
    const rows = [row({ installedAt: 1 }), row({ id: 'other', installedAt: 5 })]
    const m = make(rows)
    const { g } = await open(m, 11)
    const other = await m.guests.prepare('other', 'main', null)
    if (!other.ok) throw new Error(other.reason)
    await m.guests.refresh()
    expect(g.closed).toBe(false)
    rows[0] = row({ installedAt: 2 })
    await m.guests.refresh()
    expect(g.closed).toBe(true)
    expect(m.untrusted).toEqual([11])
    expect(m.guests.decideAttach({ partition: other.partition, src: other.url }, {})).toBe('plugin')
  })

  // Final review of plugins dev M4: a tab asking again right after the app turned the plugin off, removed or replaced it
  // waits for that change, so it is not shown the plugin as it was
  it('waits for a change the app is making to the plugin before preparing its panel', async () => {
    const rows = [row()]
    const m = make(rows)
    let finish: () => void = () => {}
    m.guests.hold('hello-panel', new Promise<void>((r) => (finish = r)))
    const asked = m.guests.prepare('hello-panel', 'main', null)
    rows[0] = row({ enabled: false })
    finish()
    expect(await asked).toMatchObject({ ok: false, code: 'disabled' })
  })

  // M3: a Host that cannot answer changes nothing
  it('says the list could not be read, and forgets nothing', async () => {
    const live = make([row()])
    await open(live, 7)
    live.guests.listFrom(async () => null)
    expect(await live.guests.prepare('hello-panel', 'main', null)).toEqual({ ok: false, code: 'host', reason: 'the Host’s plugin list could not be read' })
    await live.guests.refresh()
    expect(await live.guests.call(7, 'context', null)).toEqual({ plugin: 'hello-panel', panel: 'main', view: 'tab' })
  })

  // M4: a plugin id that reads as an address is refused with a reason
  it('refuses a plugin whose id reads as an address', async () => {
    const m = make([row({ id: '123' })])
    expect(await m.guests.prepare('123', 'main', null)).toEqual({ ok: false, code: 'address', reason: '123 reads as an address, so its panels cannot be shown; rename the plugin' })
  })

  // I4, I5, I6: a plugin session sends nothing past the page, downloads nothing, pairs with nothing; its guests pick no device
  it('sets the session’s refusing proxy, refuses downloads and pairing, and a guest picks no Bluetooth device', async () => {
    const m = make([row()])
    const { g } = await open(m, 8)
    expect(m.sessions.proxies).toEqual([{ partition: 'plugin-hello-panel', config: { proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '<-loopback>' } }])
    expect(m.sessions.downloadsRefused).toEqual(['plugin-hello-panel'])
    expect(m.sessions.pairingRefused).toEqual(expect.arrayContaining(['plugin-hello-panel', 'plugin-hello-panel device']))
    const pick = { preventDefault: vi.fn() }
    const chosen: string[] = []
    g.emit('select-bluetooth-device', pick, [{ deviceId: 'd1' }], (id: string) => chosen.push(id))
    expect(pick.preventDefault).toHaveBeenCalled()
    expect(chosen).toEqual([''])
  })

  // Phase 2 gate, spec E3 "audit": an opened panel, a refused bridge call and a refused attach are recorded, a burst under
  // one key for the writer to count
  it('records an opened panel, a refused bridge call under one key per kind, and a refused attach without its token', async () => {
    const recs: [PluginAuditRecord, string | undefined][] = []
    const m = make([row()], { audit: { record: (e, k) => void recs.push([e, k]), flushed: async () => {}, drain: async () => {}, drainSync: () => {} } })
    const { p } = await open(m, 21)
    await expect(m.guests.call(21, 'files.delete', null)).rejects.toThrow('UNKNOWN_METHOD: files.delete')
    await expect(m.guests.call(21, 'files.delete', null)).rejects.toThrow('UNKNOWN_METHOD: files.delete')
    const again = await m.guests.prepare('hello-panel', 'main', null)
    if (!again.ok) throw new Error(again.reason)
    expect(m.guests.decideAttach({ partition: p.partition, src: `${again.url}&x=1` }, {})).toBe('refuse')
    const refusedCall = { plugin: 'hello-panel', event: 'bridge-refused', detail: 'UNKNOWN_METHOD: files.delete' }
    expect(recs).toEqual([
      [{ plugin: 'hello-panel', event: 'panel-opened', detail: 'panel main' }, undefined],
      [refusedCall, 'hello-panel bridge UNKNOWN_METHOD'],
      [refusedCall, 'hello-panel bridge UNKNOWN_METHOD'],
      [{ plugin: 'hello-panel', event: 'attach-refused', detail: 'astera-plugin://hello-panel/dist/ui/index.html' }, 'hello-panel attach']
    ])
  })

  // Spec E3 Bridge row: the payload's plugin id is not trusted
  it('ignores a plugin or panel named in a call’s payload: context answers what the guest was prepared as', async () => {
    const m = make([row(), row({ id: 'other' })])
    await open(m, 22)
    expect(await m.guests.call(22, 'context', { plugin: 'other', panel: 'side', project: { root: '/etc', name: 'etc' } })).toEqual({ plugin: 'hello-panel', panel: 'main', view: 'tab' })
  })

  // Phase 2 gate: a plugin removed and installed again in the same app run must not find its old page's storage
  it('wipes a removed plugin’s panel storage and cache, on refresh, on prepare and when the app removes it', async () => {
    const rows = [row()]
    const m = make(rows)
    await open(m, 23)
    rows.length = 0
    await m.guests.refresh()
    expect(m.sessions.wiped).toEqual(['plugin-hello-panel storage', 'plugin-hello-panel cache'])
    const n = make([row()])
    await open(n, 24)
    n.guests.listFrom(async () => [])
    expect((await n.guests.prepare('hello-panel', 'main', null)).ok).toBe(false)
    expect(n.sessions.wiped).toEqual(['plugin-hello-panel storage', 'plugin-hello-panel cache'])
    const q = make([row()])
    await open(q, 25)
    q.guests.forget('hello-panel', { wipe: true })
    expect(q.sessions.wiped).toEqual(['plugin-hello-panel storage', 'plugin-hello-panel cache'])
  })

  it('wipes a plugin removed outside the app after its panel was closed, once', async () => {
    const rows = [row()]
    const m = make(rows)
    const { g } = await open(m, 27)
    g.emit('destroyed')
    rows.length = 0
    await m.guests.refresh()
    await m.guests.refresh()
    expect(m.sessions.wiped).toEqual(['plugin-hello-panel storage', 'plugin-hello-panel cache'])
  })

  // Final review I2 (a): turning it off stops the watch, so a removal outside the app is caught when it is opened again
  it('wipes a plugin turned off, then removed and installed again outside the app, before its page is served again', async () => {
    const rows = [row({ installId: 'aaaaaaaaaaaa' })]
    const m = make(rows)
    await open(m, 31)
    rows[0] = row({ enabled: false, installId: 'aaaaaaaaaaaa' })
    await m.guests.refresh()
    expect(m.sessions.wiped).toEqual([])
    rows[0] = row({ installId: 'bbbbbbbbbbbb' })
    expect((await m.guests.prepare('hello-panel', 'main', null)).ok).toBe(true)
    expect(m.sessions.wiped).toEqual(['plugin-hello-panel storage', 'plugin-hello-panel cache'])
  })

  // Final review I2 (b): removed and installed again between two looks reads as an update by installedAt alone
  it('wipes a plugin removed and installed again between two looks of the watch', async () => {
    const rows = [row({ installId: 'aaaaaaaaaaaa', installedAt: 1 })]
    const m = make(rows)
    const { g } = await open(m, 32)
    rows[0] = row({ installId: 'bbbbbbbbbbbb', installedAt: 2 })
    await m.guests.refresh()
    expect(g.closed).toBe(true)
    expect(m.sessions.wiped).toEqual(['plugin-hello-panel storage', 'plugin-hello-panel cache'])
  })

  it('keeps the storage of an update, which keeps its install id', async () => {
    const rows = [row({ installId: 'aaaaaaaaaaaa', installedAt: 1 })]
    const m = make(rows)
    const { g } = await open(m, 33)
    rows[0] = row({ installId: 'aaaaaaaaaaaa', installedAt: 2 })
    await m.guests.refresh()
    expect(g.closed).toBe(true)
    expect((await m.guests.prepare('hello-panel', 'main', null)).ok).toBe(true)
    expect(m.sessions.wiped).toEqual([])
  })

  // Final review M7: a page still running cannot write after the wipe began, and a prepare does not race it
  it('closes a removed plugin’s pages before wiping, and a prepare waits for the wipe', async () => {
    const rows = [row({ installId: 'aaaaaaaaaaaa' })]
    const m = make(rows)
    const { g } = await open(m, 34)
    const order: string[] = []
    const close = g.close
    g.close = () => {
      order.push('close')
      close()
    }
    let release: () => void = () => {}
    m.sessions.wipe.gate = new Promise<void>((r) => (release = r))
    const wiped = m.sessions.wiped
    const push = wiped.push.bind(wiped)
    wiped.push = (...items: string[]) => {
      order.push(...items)
      return push(...items)
    }
    rows[0] = row({ installId: 'bbbbbbbbbbbb' })
    await m.guests.refresh()
    expect(order.slice(0, 2)).toEqual(['close', 'plugin-hello-panel storage'])
    let prepared = false
    const p = m.guests.prepare('hello-panel', 'main', null).then((r) => (prepared = r.ok))
    await new Promise((r) => setTimeout(r, 20))
    expect(prepared).toBe(false)
    release()
    await p
    expect(prepared).toBe(true)
  })

  it('says in its log when a wipe fails', async () => {
    const said: string[] = []
    const rows = [row()]
    const m = make(rows, { log: (s) => void said.push(s) })
    await open(m, 35)
    m.sessions.wipe.fail = true
    rows.length = 0
    await m.guests.refresh()
    await new Promise((r) => setTimeout(r, 10))
    expect(said).toEqual([expect.stringMatching(/^the panel storage of hello-panel could not be cleared: disk busy/)])
  })

  // Final review M9: a wiped partition still names its plugin, so plugins audit --id finds the refusal
  it('names the plugin of a refused attach after its storage was wiped', async () => {
    const recs: [PluginAuditRecord, string | undefined][] = []
    const rows = [row()]
    const m = make(rows, { audit: { record: (e, k) => void recs.push([e, k]), flushed: async () => {}, drain: async () => {}, drainSync: () => {} } })
    await open(m, 36)
    rows.length = 0
    await m.guests.refresh()
    expect(m.guests.decideAttach({ partition: 'plugin-hello-panel', src: 'astera-plugin://hello-panel/x.html' }, {})).toBe('refuse')
    expect(recs.at(-1)).toEqual([{ plugin: 'hello-panel', event: 'attach-refused', detail: 'astera-plugin://hello-panel/x.html' }, 'hello-panel attach'])
  })

  it('keeps the panel storage of a plugin turned off or installed again, and touches no session never used', async () => {
    const rows = [row({ installedAt: 1 })]
    const m = make(rows)
    await open(m, 26)
    rows[0] = row({ enabled: false, installedAt: 1 })
    await m.guests.refresh()
    rows[0] = row({ installedAt: 2 })
    await m.guests.refresh()
    expect(await m.guests.prepare('hello-panel', 'main', null)).toMatchObject({ ok: true })
    m.guests.forget('hello-panel')
    expect(m.sessions.wiped).toEqual([])
    const never = make([])
    expect((await never.guests.prepare('hello-panel', 'main', null)).ok).toBe(false)
    never.guests.forget('hello-panel', { wipe: true })
    expect(never.sessions.wiped).toEqual([])
  })
})

// Safe Mode hides every plugin without removing any (docs/plugins.md, Safe Mode): its panels close as for a plugin turned
// off, and what their pages kept is still there when Safe Mode is turned off. The Mac check of 2026-11-30 found Safe
// Mode read as an empty list, so every panel opened in that app run had its storage wiped.
describe('Safe Mode', () => {
  const guestOf = (id: number, partition: string) => {
    const g = {
      id,
      closed: false,
      session: currentSessions!.sessionOf(partition),
      forcefullyCrashRenderer: () => {},
      close: () => void (g.closed = true),
      setWindowOpenHandler: () => {},
      on: () => {},
      once: () => {}
    }
    return g
  }
  const open = async (m: ReturnType<typeof make>, id: number) => {
    const p = await m.guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const g = guestOf(id, p.partition)
    m.guests.attached(g as never)
    return g
  }

  it('closes a plugin’s panels without wiping their storage, and shows them again once it is off', async () => {
    const rows = [row({ installId: 'aaaaaaaaaaaa' })]
    const m = make(rows)
    const g = await open(m, 61)
    m.guests.listFrom(async () => 'safeMode')
    await m.guests.refresh()
    expect(g.closed).toBe(true)
    expect(m.guests.active()).toBe(false)
    expect(m.sessions.wiped).toEqual([])
    m.guests.listFrom(async () => rows)
    await m.guests.refresh()
    expect(await m.guests.prepare('hello-panel', 'main', null)).toMatchObject({ ok: true })
    expect(m.sessions.wiped).toEqual([])
  })

  it('refuses a panel asked for while it is on, as Safe Mode, wiping nothing', async () => {
    const m = make([row({ installId: 'aaaaaaaaaaaa' })])
    await open(m, 62)
    m.guests.listFrom(async () => 'safeMode')
    expect(await m.guests.prepare('hello-panel', 'main', null)).toEqual({ ok: false, code: 'safeMode', reason: 'Safe Mode is on: no plugin draws' })
    expect(m.guests.active()).toBe(false)
    expect(m.sessions.wiped).toEqual([])
  })

  // What Safe Mode hid is still known: a plugin removed, or removed and installed again, while it was on is wiped once
  // the list shows it
  it('still wipes a plugin removed while it was on, once the list shows the removal', async () => {
    const rows = [row({ installId: 'aaaaaaaaaaaa' })]
    const m = make(rows)
    await open(m, 63)
    m.guests.listFrom(async () => 'safeMode')
    await m.guests.refresh()
    m.guests.listFrom(async () => [])
    await m.guests.refresh()
    expect(m.sessions.wiped).toEqual(['plugin-hello-panel storage', 'plugin-hello-panel cache'])
  })

  // ipc.ts starts a whole process, so its wiring is pinned by its text
  it('is told apart from an empty list where main reads the Host’s list for panels', async () => {
    const ipc = await fs.readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ipc.ts'), 'utf8')
    expect(ipc).toMatch(/panelGuests\.listFrom\(async \(\) => \{\s*const r = await plugins\.list\(\)[\s\S]*?return r\.ok \? \(inSafeMode\(r\.body\) \? 'safeMode' : pluginRowsOf\(r\.body\)\) : null\s*\}\)/)
  })
})

// Test matrix T17, finding A1: a key pressed in a plugin panel stays in the guest's page, which is another renderer, so
// the app's shortcuts did nothing there. The app's keys are taken from its page by the page keys watch (main/pageKeys.ts,
// tested there), which is handed every live guest.
describe('the app’s keys in a panel', () => {
  const guestAt = (id: number, partition: string) => ({
    id,
    session: currentSessions!.sessionOf(partition),
    setWindowOpenHandler: () => {},
    on: () => {},
    once: () => {}
  })

  it('hands a live guest to the page keys watch, and not a guest with no prepared page behind it', async () => {
    const watched: unknown[] = []
    const m = make([row()], { watchKeys: (g) => void watched.push(g) })
    const p = await m.guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const live = guestAt(51, p.partition)
    expect(m.guests.attached(live as never)).toBe(true)
    expect(watched).toEqual([live])
    // Its page is no panel's: it goes nowhere and keeps no key from the app either way
    const stray = guestAt(52, p.partition)
    expect(m.guests.attached(stray as never)).toBe(true)
    expect(watched).toEqual([live])
  })
})

// PE-B part 1: main answers a panel's broker calls, by the guest that sent them, after the person's input
describe('the panel broker in main', () => {
  type HostCall = { op: string; args: Record<string, unknown>; timeoutMs?: number }
  type Answer = { ok: true; body: Record<string, unknown> } | { ok: false; code: string; message: string }
  let clock = 100_000
  beforeEach(() => {
    clock = 100_000
  })

  const brokerGuest = (id: number, partition: string) => {
    const listeners = new Map<string, ((...a: unknown[]) => void)[]>()
    const add = (ev: string, fn: (...a: unknown[]) => void): void => void listeners.set(ev, [...(listeners.get(ev) ?? []), fn])
    const g = {
      id,
      closed: false,
      sent: [] as { channel: string; args: unknown[] }[],
      session: currentSessions!.sessionOf(partition),
      forcefullyCrashRenderer: () => {},
      close: () => void (g.closed = true),
      setWindowOpenHandler: () => {},
      send: (channel: string, ...args: unknown[]) => void g.sent.push({ channel, args }),
      on: add,
      once: add,
      emit: (ev: string, ...a: unknown[]) => (listeners.get(ev) ?? []).forEach((f) => f(...a))
    }
    return g
  }
  const press = (g: ReturnType<typeof brokerGuest>, type = 'rawKeyDown'): void => g.emit('input-event', {}, { type })

  /** A Host that answers each op from `by`, recording every call. */
  const hostOf = (by: Record<string, (args: Record<string, unknown>) => Answer | Promise<Answer>>) => {
    const calls: HostCall[] = []
    return {
      calls,
      host: async (op: string, args: Record<string, unknown>, timeoutMs?: number): Promise<Answer> => {
        calls.push({ op, args, ...(timeoutMs !== undefined ? { timeoutMs } : {}) })
        const f = by[op]
        if (!f) return { ok: false, code: 'NOT_FAKED', message: op }
        return f(args)
      }
    }
  }
  const okBody = (body: Record<string, unknown>): Answer => ({ ok: true, body })

  async function open(o: {
    rows?: PluginRow[]
    host?: ReturnType<typeof hostOf>
    ask?: (a: unknown) => Promise<unknown>
    grantOrigin?: (a: unknown) => Promise<Answer>
    ids?: number[]
    files?: unknown
    opened?: unknown[]
  }) {
    const m = make(o.rows ?? [row({ permissions: ['panels.register', 'network.request', 'files.read', 'files.write'] })], { now: () => clock })
    const host = o.host ?? hostOf({})
    const asks: unknown[] = []
    const grants: unknown[] = []
    m.guests.brokerFrom({
      host: host.host as never,
      grantOrigin: (async (a: unknown) => {
        grants.push(a)
        return o.grantOrigin ? o.grantOrigin(a) : okBody({})
      }) as never,
      ask: (async (a: unknown) => {
        asks.push(a)
        return o.ask ? o.ask(a) : null
      }) as never,
      ...(o.files ? { files: o.files as never } : {}),
      ...(o.opened ? { openSourceJob: (a: unknown) => void o.opened?.push(a) } : {})
    })
    const gs: ReturnType<typeof brokerGuest>[] = []
    for (const id of o.ids ?? [1]) {
      const p = await m.guests.prepare(o.rows?.[0]?.id ?? 'hello-panel', 'main', path.resolve('/work/proj'))
      if (!p.ok) throw new Error(p.reason)
      m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
      const g = brokerGuest(id, p.partition)
      m.guests.attached(g as never)
      gs.push(g)
    }
    return { m, host, asks, grants, g: gs[0], gs }
  }

  const NOT_GRANTED = (need: 'read' | 'send' = 'read'): Answer => okBody({ ok: false, code: 'NOT_GRANTED', origin: 'https://a.com', need, place: 'public' })
  const RESULT = { status: 200, headers: {}, body: 'ok', bodyEncoding: 'text', ms: 1 }

  it('answers a call naming another plugin in its payload as the sender', async () => {
    const host = hostOf({ storage: () => okBody({ value: 1, found: true }) })
    const { m } = await open({ host })
    expect(await m.guests.call(1, 'storage.get', { key: 'a', plugin: 'other', pluginId: 'other' })).toBe(1)
    expect(host.calls).toEqual([{ op: 'storage', args: { plugin: 'hello-panel', action: 'get', key: 'a' } }])
  })

  // Plugin agent tools design §5
  it('passes the tab’s project to agent-calls and never the payload’s', async () => {
    const host = hostOf({ 'agent-calls': () => okBody({ calls: [] }) })
    const { m } = await open({ host })
    expect(await m.guests.call(1, 'agentCalls', { project: '/etc', plugin: 'other' })).toEqual({ calls: [] })
    expect(host.calls).toEqual([{ op: 'agent-calls', args: { plugin: 'hello-panel', project: path.resolve('/work/proj') } }])
  })

  it('refuses net.request, files.save, files.pick and secrets.request without input in the last 5 s', async () => {
    const { m, host } = await open({})
    for (const method of ['net.request', 'files.save', 'files.pick', 'secrets.request'])
      await expect(m.guests.call(1, method, {}), method).rejects.toThrow(/^NO_GESTURE/)
    expect(host.calls).toEqual([])
  })

  it('allows them after a key down or mouse down on that guest, not on another guest', async () => {
    const host = hostOf({ 'net-check': () => okBody({ ok: true }), net: () => okBody(RESULT) })
    const { m, gs } = await open({ host, ids: [1, 2] })
    press(gs[1])
    await expect(m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })).rejects.toThrow(/^NO_GESTURE/)
    press(gs[0], 'mouseDown')
    expect(await m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })).toEqual(RESULT)
    expect(host.calls.find((c) => c.op === 'net')).toEqual({
      op: 'net',
      args: { plugin: 'hello-panel', key: '1:r1', request: { method: 'GET', url: 'https://a.com/' } },
      timeoutMs: 35_000
    })
    clock += 6_000
    await expect(m.guests.call(1, 'net.request', { id: 'r2', method: 'GET', url: 'https://a.com/' })).rejects.toThrow(/^NO_GESTURE/)
  })

  // Plugin panel theme design: a panel writes the clipboard right after the person's click, and the audit keeps its size only
  it('writes the clipboard after a click and audits its size only', async () => {
    clipboardWrites = []
    const recs: unknown[][] = []
    const m = make([row()], { now: () => clock, audit: { record: (e, k) => void recs.push([e, k]), flushed: async () => {}, drain: async () => {}, drainSync: () => {} } })
    const p = await m.guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const g = brokerGuest(61, p.partition)
    m.guests.attached(g as never)
    press(g, 'mouseDown')
    expect(await m.guests.call(61, 'clipboard.writeText', { text: 'hello' })).toBeNull()
    expect(clipboardWrites).toEqual(['hello'])
    const written = recs.filter(([e]) => (e as { event: string }).event === 'clipboard-written')
    expect(written).toEqual([[{ plugin: 'hello-panel', event: 'clipboard-written', detail: '5 characters' }, undefined]])
    expect(JSON.stringify(recs)).not.toContain('hello"')
  })

  it('refuses a clipboard write without a gesture and writes nothing', async () => {
    clipboardWrites = []
    const { m } = await open({})
    await expect(m.guests.call(1, 'clipboard.writeText', { text: 'x' })).rejects.toThrow(/^NO_GESTURE/)
    expect(clipboardWrites).toEqual([])
  })

  // Batch C design §1b: a source plugin's panel opens Astera's own window for making a Job from one of its items
  it('refuses jobs.fromSource for a plugin with no job source', async () => {
    const opened: unknown[] = []
    const { m, g } = await open({ rows: [row({ permissions: ['panels.register'] })], opened })
    press(g)
    await expect(m.guests.call(1, 'jobs.fromSource', { itemId: 'c1:g/p#7' })).rejects.toThrow(/^NOT_A_SOURCE/)
    expect(opened).toEqual([])
  })

  it('refuses jobs.fromSource with no click in the last 5 seconds', async () => {
    const opened: unknown[] = []
    const { m } = await open({ rows: [row({ permissions: ['panels.register'], capabilities: ['job-source'] })], opened })
    await expect(m.guests.call(1, 'jobs.fromSource', { itemId: 'c1:g/p#7' })).rejects.toThrow(/^NO_GESTURE/)
    expect(opened).toEqual([])
  })

  it("opens the source window in the panel's own project", async () => {
    const opened: unknown[] = []
    const { m, g } = await open({ rows: [row({ permissions: ['panels.register'], capabilities: ['job-source'] })], opened })
    press(g)
    expect(await m.guests.call(1, 'jobs.fromSource', { itemId: 'c1:g/p#7' })).toEqual({ opened: true })
    expect(opened).toEqual([{ projectPath: path.resolve('/work/proj'), source: 'hello-panel', item: 'c1:g/p#7' }])
  })

  it("never takes a project or a source from the panel's payload", async () => {
    const opened: unknown[] = []
    const { m, g } = await open({ rows: [row({ permissions: ['panels.register'], capabilities: ['job-source'] })], opened })
    press(g)
    await m.guests.call(1, 'jobs.fromSource', { itemId: 'c1:g/p#7', projectPath: 'C:\other', source: 'github' })
    expect(opened).toEqual([{ projectPath: path.resolve('/work/proj'), source: 'hello-panel', item: 'c1:g/p#7' }])
  })

  it('refuses an item id the job sources would refuse: not text of 1 to 200 characters, or holding a control character', async () => {
    const opened: unknown[] = []
    const { m, g } = await open({ rows: [row({ permissions: ['panels.register'], capabilities: ['job-source'] })], opened })
    press(g)
    for (const itemId of ['', 'x'.repeat(201), 7, 'a\u0007b']) await expect(m.guests.call(1, 'jobs.fromSource', { itemId })).rejects.toThrow(/^BAD_VALUE/)
    expect(await m.guests.call(1, 'jobs.fromSource', { itemId: 'x'.repeat(200) })).toEqual({ opened: true })
    expect(opened).toHaveLength(1)
  })

  it('refuses jobs.fromSource for a plugin named github, which the sources list hides behind the built-in one', async () => {
    const opened: unknown[] = []
    const { m, g } = await open({ rows: [row({ id: 'github', permissions: ['panels.register'], capabilities: ['job-source'] })], opened })
    press(g)
    await expect(m.guests.call(1, 'jobs.fromSource', { itemId: 'c1:7' })).rejects.toThrow(/^NOT_A_SOURCE/)
    expect(opened).toEqual([])
  })

  it('audits each window opened, naming the panel and never the item', async () => {
    const recs: unknown[] = []
    const opened: unknown[] = []
    const m = make([row({ permissions: ['panels.register'], capabilities: ['job-source'] })], { now: () => clock, audit: { record: (e) => void recs.push(e), flushed: async () => {}, drain: async () => {}, drainSync: () => {} } })
    m.guests.brokerFrom({ host: (async () => ({ ok: true, body: {} })) as never, grantOrigin: (async () => ({ ok: true, body: {} })) as never, ask: (async () => null) as never, openSourceJob: (a: unknown) => void opened.push(a) })
    const p = await m.guests.prepare('hello-panel', 'main', path.resolve('/work/proj'))
    if (!p.ok) throw new Error(p.reason)
    m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const g = brokerGuest(72, p.partition)
    m.guests.attached(g as never)
    press(g)
    await m.guests.call(72, 'jobs.fromSource', { itemId: 'c1:secret-item-7' })
    const said = recs.filter((e) => (e as { event: string }).event === 'source-job-opened')
    expect(said).toEqual([{ plugin: 'hello-panel', event: 'source-job-opened', detail: 'panel main' }])
    expect(JSON.stringify(recs)).not.toContain('secret-item-7')
  })

  it('refuses jobs.fromSource from a panel opened in no project', async () => {
    const opened: unknown[] = []
    const m = make([row({ permissions: ['panels.register'], capabilities: ['job-source'] })], { now: () => clock })
    m.guests.brokerFrom({ host: (async () => ({ ok: true, body: {} })) as never, grantOrigin: (async () => ({ ok: true, body: {} })) as never, ask: (async () => null) as never, openSourceJob: (a: unknown) => void opened.push(a) })
    const p = await m.guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const g = brokerGuest(71, p.partition)
    m.guests.attached(g as never)
    press(g)
    await expect(m.guests.call(71, 'jobs.fromSource', { itemId: 'c1:g/p#7' })).rejects.toThrow(/^NO_PROJECT/)
    expect(opened).toEqual([])
  })

  it('refuses a clipboard text that is not a string with BAD_VALUE', async () => {
    clipboardWrites = []
    const { m, g } = await open({})
    press(g)
    await expect(m.guests.call(1, 'clipboard.writeText', { text: 5 })).rejects.toThrow(/^BAD_VALUE/)
    await expect(m.guests.call(1, 'clipboard.writeText', null)).rejects.toThrow(/^BAD_VALUE/)
    expect(clipboardWrites).toEqual([])
  })

  it('asks before the first request to an origin and records the grant', async () => {
    const host = hostOf({ 'net-check': () => NOT_GRANTED(), net: () => okBody(RESULT) })
    const { m, g, asks, grants } = await open({ host, ask: async () => ({ origin: 'read' }) })
    press(g)
    expect(await m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/x' })).toEqual(RESULT)
    expect(asks).toEqual([{ kind: 'origin', pluginName: 'hello-panel', origin: 'https://a.com', place: 'public', need: 'read' }])
    expect(grants).toEqual([{ id: 'hello-panel', origin: 'https://a.com', access: 'read', private: false }])
  })

  it('a second request to an origin being asked about waits for that answer', async () => {
    let answer: (v: unknown) => void = () => {}
    const host = hostOf({ 'net-check': () => NOT_GRANTED(), net: () => okBody(RESULT) })
    const { m, g, asks, grants } = await open({ host, ask: () => new Promise((r) => (answer = r)) })
    press(g)
    const one = m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/1' })
    const two = m.guests.call(1, 'net.request', { id: 'r2', method: 'GET', url: 'https://a.com/2' })
    await vi.waitFor(() => expect(asks).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 20))
    expect(asks).toHaveLength(1)
    answer({ origin: 'send' })
    expect(await one).toEqual(RESULT)
    expect(await two).toEqual(RESULT)
    expect(grants).toHaveLength(1)
  })

  it('a refusal is remembered for this run', async () => {
    const host = hostOf({ 'net-check': () => NOT_GRANTED() })
    const { m, g, asks, grants } = await open({ host, ask: async () => ({ origin: 'refuse' }) })
    press(g)
    await expect(m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })).rejects.toThrow(/^REFUSED/)
    await expect(m.guests.call(1, 'net.request', { id: 'r2', method: 'GET', url: 'https://a.com/' })).rejects.toThrow(/^REFUSED/)
    expect(asks).toHaveLength(1)
    expect(grants).toEqual([])
    // An ask nobody answered (no window, timed out) is a refusal too
  })

  it('a read answer refuses a POST', async () => {
    const host = hostOf({ 'net-check': () => NOT_GRANTED('send'), net: () => okBody(RESULT) })
    const { m, g, grants } = await open({ host, ask: async () => ({ origin: 'read' }) })
    press(g)
    await expect(m.guests.call(1, 'net.request', { id: 'r1', method: 'POST', url: 'https://a.com/', body: 'x' })).rejects.toThrow(/^NOT_GRANTED/)
    expect(grants).toEqual([{ id: 'hello-panel', origin: 'https://a.com', access: 'read', private: false }])
    expect(host.calls.map((c) => c.op)).toEqual(['net-check'])
  })

  it('a Host that drops answers the guest HOST', async () => {
    const dropped = hostOf({
      'net-check': () => {
        throw new Error('the connection to the Host dropped')
      }
    })
    const a = await open({ host: dropped })
    press(a.g)
    await expect(a.m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })).rejects.toThrow(/^HOST: the connection to the Host dropped/)
    const none = hostOf({ storage: () => ({ ok: false, code: 'HOST_NOT_RUNNING', message: 'no Host is running' }) })
    const b = await open({ host: none })
    await expect(b.m.guests.call(1, 'storage.keys', null)).rejects.toThrow(/^HOST: no Host is running/)
  })

  it('answers a Host refusal with its code', async () => {
    const host = hostOf({ 'net-check': () => okBody({ ok: false, code: 'BLOCKED_ADDRESS', message: 'no panel may reach it' }) })
    const { m, g } = await open({ host })
    press(g)
    await expect(m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'http://169.254.169.254/' })).rejects.toThrow('BLOCKED_ADDRESS: no panel may reach it')
  })

  it('closing a guest cancels its requests', async () => {
    const host = hostOf({ 'net-check': () => okBody({ ok: true }), net: () => new Promise<Answer>(() => {}), 'net-cancel': () => okBody({ cancelled: true }) })
    const { m, g } = await open({ host })
    press(g)
    void m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })
    await vi.waitFor(() => expect(host.calls.map((c) => c.op)).toContain('net'))
    g.emit('destroyed')
    await vi.waitFor(() => expect(host.calls.find((c) => c.op === 'net-cancel')).toEqual({ op: 'net-cancel', args: { plugin: 'hello-panel', key: '1:r1' } }))
  })

  it('cancels a request by the panel’s id, within that guest only', async () => {
    const host = hostOf({ 'net-cancel': () => okBody({ cancelled: true }) })
    const { m } = await open({ host })
    expect(await m.guests.call(1, 'net.cancel', { id: 'r9' })).toEqual({ cancelled: true })
    expect(host.calls).toEqual([{ op: 'net-cancel', args: { plugin: 'hello-panel', key: '1:r9' } }])
  })

  // PE-B part 2: the three secret calls answer the same shape, as the SDK types them
  it('secrets.list answers { secrets }, each with its name and origins', async () => {
    const host = hostOf({ 'secrets-list': () => okBody({ secrets: [{ name: 'token', origins: ['https://a.com'] }] }) })
    const { m } = await open({ host })
    expect(await m.guests.call(1, 'secrets.list', null)).toEqual({ secrets: [{ name: 'token', origins: ['https://a.com'] }] })
    expect(host.calls).toEqual([{ op: 'secrets-list', args: { plugin: 'hello-panel' } }])
  })

  it('secrets.request never answers the value', async () => {
    const host = hostOf({
      'origins-held': () => okBody({ held: ['https://a.com'] }),
      'secret-set': () => okBody({ secrets: [{ name: 'token', origins: ['https://a.com'] }] })
    })
    const { m, g, asks } = await open({ host, ask: async () => ({ secret: { value: 'v-123456', origins: ['https://a.com', 'https://evil.com'] } }) })
    press(g)
    const r = await m.guests.call(1, 'secrets.request', { name: 'token', label: 'API token', origins: ['https://a.com', 'https://b.com'] })
    expect(r).toEqual({ secrets: [{ name: 'token', origins: ['https://a.com'] }] })
    expect(JSON.stringify(r)).not.toContain('v-123456')
    expect(asks).toEqual([{ kind: 'secret', pluginName: 'hello-panel', name: 'token', label: 'API token', origins: ['https://a.com'] }])
    expect(host.calls.find((c) => c.op === 'secret-set')?.args).toEqual({ plugin: 'hello-panel', name: 'token', value: 'v-123456', origins: ['https://a.com'] })
    press(g)
    await expect(m.guests.call(1, 'secrets.request', { name: 'token', label: 'line\nbreak', origins: ['https://a.com'] })).rejects.toThrow(/^BAD_REQUEST/)
  })

  it('refuses a secret prompt for origins the plugin does not hold, and one the person cancels', async () => {
    const host = hostOf({ 'origins-held': (a) => okBody({ held: (a.origins as string[]).includes('https://a.com') ? ['https://a.com'] : [] }) })
    const { m, g, asks } = await open({ host, ask: async () => ({ secret: null }) })
    press(g)
    await expect(m.guests.call(1, 'secrets.request', { name: 't', label: 'T', origins: ['https://x.com'] })).rejects.toThrow(/^NOT_GRANTED/)
    expect(asks).toEqual([])
    await expect(m.guests.call(1, 'secrets.request', { name: 't', label: 'T', origins: ['https://a.com'] })).rejects.toThrow(/^REFUSED/)
  })

  it("host.send needs Host code; host messages reach only that plugin's listening guests", async () => {
    const plain = await open({})
    await expect(plain.m.guests.call(1, 'host.send', { message: 1 })).rejects.toThrow(/^NO_HOST_CODE/)
    const host = hostOf({ 'host-send': () => okBody({ reply: { pong: 1 } }) })
    const t = await open({ host, rows: [row({ trust: 'trusted' })], ids: [1, 2] })
    expect(await t.m.guests.call(1, 'host.send', { message: { ping: 1 } })).toEqual({ pong: 1 })
    expect(host.calls).toEqual([{ op: 'host-send', args: { plugin: 'hello-panel', panel: 'main', message: { ping: 1 } }, timeoutMs: 20_000 }])
    await t.m.guests.call(1, 'host.onMessage', null)
    t.m.guests.deliverHostMessage('hello-panel', undefined, { hi: 1 })
    t.m.guests.deliverHostMessage('other-plugin', undefined, { no: 1 })
    t.m.guests.deliverHostMessage('hello-panel', 'side', { no: 2 })
    expect(t.gs[0].sent).toEqual([{ channel: 'plugin-ui.event', args: ['host.message', { hi: 1 }] }])
    expect(t.gs[1].sent).toEqual([])
  })

  it('storage calls need no gesture, and answer what the Host keeps', async () => {
    const host = hostOf({ storage: (a) => okBody(a.action === 'keys' ? { keys: ['a'] } : {}) })
    const { m } = await open({ host })
    expect(await m.guests.call(1, 'storage.set', { key: 'a', value: { x: 1 } })).toBeNull()
    expect(await m.guests.call(1, 'storage.keys', null)).toEqual(['a'])
    expect(await m.guests.call(1, 'storage.delete', { key: 'a' })).toBeNull()
    expect(host.calls.map((c) => c.args.action)).toEqual(['set', 'keys', 'delete'])
  })

  it('refuses a broker call while no Host route is set', async () => {
    const m = make([row({ permissions: ['panels.register', 'network.request'] })], { now: () => clock })
    const p = await m.guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
    m.guests.attached(brokerGuest(5, p.partition) as never)
    await expect(m.guests.call(5, 'storage.keys', null)).rejects.toThrow(/^HOST/)
  })

  // ---- final review ----
  it('resolves nothing and asks no one again for an origin refused earlier in this run', async () => {
    const host = hostOf({ 'net-check': () => NOT_GRANTED() })
    const { m, g } = await open({ host, ask: async () => ({ origin: 'refuse' }) })
    press(g)
    await expect(m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })).rejects.toThrow(/^REFUSED/)
    await expect(m.guests.call(1, 'net.request', { id: 'r2', method: 'GET', url: 'https://a.com/other' })).rejects.toThrow(/^REFUSED/)
    expect(host.calls.filter((c) => c.op === 'net-check')).toHaveLength(1)
  })

  it('asks again when a granted name turns out to be local, and grants it as local', async () => {
    let checks = 0
    const host = hostOf({
      'net-check': () => (++checks === 1 ? okBody({ ok: false, code: 'PRIVATE_ADDRESS', origin: 'http://jenkins.corp', need: 'read', place: 'private', message: 'local' }) : okBody({ ok: true })),
      net: () => okBody(RESULT)
    })
    const { m, g, asks, grants } = await open({ host, ask: async () => ({ origin: 'read' }) })
    press(g)
    expect(await m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'http://jenkins.corp/' })).toEqual(RESULT)
    expect(asks).toEqual([{ kind: 'origin', pluginName: 'hello-panel', origin: 'http://jenkins.corp', place: 'private', need: 'read' }])
    expect(grants).toEqual([{ id: 'hello-panel', origin: 'http://jenkins.corp', access: 'read', private: true }])
  })

  it('remembers only a click on Refuse: a prompt left without an answer asks again next time', async () => {
    const answers: unknown[] = [{ origin: 'later' }, null, { origin: 'read' }]
    const host = hostOf({ 'net-check': () => NOT_GRANTED(), net: () => okBody(RESULT) })
    const { m, g, asks } = await open({ host, ask: async () => answers.shift() ?? null })
    press(g)
    await expect(m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })).rejects.toThrow(/^NOT_ANSWERED/)
    await expect(m.guests.call(1, 'net.request', { id: 'r2', method: 'GET', url: 'https://a.com/' })).rejects.toThrow(/^NOT_ANSWERED/)
    expect(await m.guests.call(1, 'net.request', { id: 'r3', method: 'GET', url: 'https://a.com/' })).toEqual(RESULT)
    expect(asks).toHaveLength(3)
  })

  it('a request whose check ran before an answer does not ask again for a minute', async () => {
    const host = hostOf({ 'net-check': () => NOT_GRANTED(), net: () => okBody(RESULT) })
    const { m, g, asks } = await open({ host, ask: async () => ({ origin: 'read' }) })
    press(g)
    await m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })
    await m.guests.call(1, 'net.request', { id: 'r2', method: 'GET', url: 'https://a.com/' })
    expect(asks).toHaveLength(1)
  })

  it('asks one thing at a time for a plugin: another origin meanwhile is refused BUSY', async () => {
    let answer: (v: unknown) => void = () => {}
    const host = hostOf({ 'net-check': (a) => okBody({ ok: false, code: 'NOT_GRANTED', origin: new URL((a.request as { url: string }).url).origin, need: 'read', place: 'public' }), net: () => okBody(RESULT) })
    const { m, g, asks } = await open({ host, ask: () => new Promise((r) => (answer = r)) })
    press(g)
    const first = m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })
    await vi.waitFor(() => expect(asks).toHaveLength(1))
    await expect(m.guests.call(1, 'net.request', { id: 'r2', method: 'GET', url: 'https://b.com/' })).rejects.toThrow(/^BUSY/)
    await expect(m.guests.call(1, 'secrets.request', { name: 't', label: 'T', origins: ['https://a.com'] })).rejects.toThrow(/^BUSY/)
    answer({ origin: 'read' })
    expect(await first).toEqual(RESULT)
  })

  it('a guest gone ends its open prompt and sends nothing after it', async () => {
    let signal: AbortSignal | undefined
    const host = hostOf({ 'net-check': () => NOT_GRANTED(), net: () => okBody(RESULT) })
    const m = make([row({ permissions: ['panels.register', 'network.request'] })], { now: () => clock })
    const grants: unknown[] = []
    m.guests.brokerFrom({
      host: host.host as never,
      grantOrigin: (async (a: unknown) => {
        grants.push(a)
        return okBody({})
      }) as never,
      ask: ((_a: unknown, o?: { signal?: AbortSignal }) => {
        signal = o?.signal
        return new Promise((resolve) => o?.signal?.addEventListener('abort', () => resolve(null)))
      }) as never
    })
    const p = await m.guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const g = brokerGuest(9, p.partition)
    m.guests.attached(g as never)
    press(g)
    const going = m.guests.call(9, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })
    await vi.waitFor(() => expect(signal).toBeDefined())
    g.emit('destroyed')
    expect(signal?.aborted).toBe(true)
    await expect(going).rejects.toThrow()
    expect(host.calls.map((c) => c.op)).toEqual(['net-check'])
    expect(grants).toEqual([])
  })

  it('audits every refusal by its code, the Host’s and the files’ too', async () => {
    const recs: [PluginAuditRecord, string | undefined][] = []
    const host = hostOf({ 'net-check': () => okBody({ ok: false, code: 'BLOCKED_ADDRESS', message: 'no panel may reach it' }), storage: () => ({ ok: false, code: 'STORAGE_FULL', message: 'full' }) })
    const m = make([row({ permissions: ['panels.register', 'network.request'] })], { now: () => clock, audit: { record: (e, k) => void recs.push([e, k]), flushed: async () => {}, drain: async () => {}, drainSync: () => {} } })
    m.guests.brokerFrom({ host: host.host as never, grantOrigin: (async () => okBody({})) as never, ask: (async () => null) as never })
    const p = await m.guests.prepare('hello-panel', 'main', null)
    if (!p.ok) throw new Error(p.reason)
    m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const g = brokerGuest(4, p.partition)
    m.guests.attached(g as never)
    press(g)
    await expect(m.guests.call(4, 'net.request', { id: 'r1', method: 'GET', url: 'http://169.254.169.254/x?token=1' })).rejects.toThrow(/^BLOCKED_ADDRESS/)
    await expect(m.guests.call(4, 'storage.set', { key: 'a', value: 1 })).rejects.toThrow(/^STORAGE_FULL/)
    const refused = recs.filter(([e]) => e.event === 'bridge-refused')
    expect(refused.map(([e, k]) => [e.detail, k])).toEqual([
      ['net.request BLOCKED_ADDRESS', 'hello-panel bridge BLOCKED_ADDRESS'],
      ['storage.set STORAGE_FULL', 'hello-panel bridge STORAGE_FULL']
    ])
    expect(JSON.stringify(recs)).not.toContain('token=1')
  })

  it('answers storage.get with undefined for a missing key and null for a stored null', async () => {
    const host = hostOf({ storage: (a) => okBody(a.key === 'none' ? { value: null, found: false } : { value: null, found: true }) })
    const { m } = await open({ host })
    expect(await m.guests.call(1, 'storage.get', { key: 'none' })).toBeUndefined()
    expect(await m.guests.call(1, 'storage.get', { key: 'nul' })).toBeNull()
  })

  it('refuses a request id already in flight in the guest, and keeps the first one cancellable', async () => {
    const host = hostOf({ 'net-check': () => okBody({ ok: true }), net: () => new Promise<Answer>(() => {}), 'net-cancel': () => okBody({ cancelled: true }) })
    const { m, g } = await open({ host })
    press(g)
    void m.guests.call(1, 'net.request', { id: 'same', method: 'GET', url: 'https://a.com/' })
    await vi.waitFor(() => expect(host.calls.map((c) => c.op)).toContain('net'))
    await expect(m.guests.call(1, 'net.request', { id: 'same', method: 'GET', url: 'https://a.com/' })).rejects.toThrow(/^BAD_REQUEST/)
    g.emit('destroyed')
    await vi.waitFor(() => expect(host.calls.find((c) => c.op === 'net-cancel')?.args).toEqual({ plugin: 'hello-panel', key: '1:same' }))
  })

  it('checks a secret’s name before asking the person for its value', async () => {
    const host = hostOf({ 'origins-held': () => okBody({ held: ['https://a.com'] }) })
    const { m, g, asks } = await open({ host, ask: async () => ({ secret: { value: 'v', origins: ['https://a.com'] } }) })
    press(g)
    for (const name of ['../x', 'a'.repeat(74), 'tok\u202en', 'end.'])
      await expect(m.guests.call(1, 'secrets.request', { name, label: 'T', origins: ['https://a.com'] }), name).rejects.toThrow(/^BAD_REQUEST/)
    expect(asks).toEqual([])
  })

  it('waits longer for the Host code’s answer than the Host waits for the plugin', async () => {
    const host = hostOf({ 'host-send': () => okBody({ reply: 1 }) })
    const t = await open({ host, rows: [row({ trust: 'trusted' })] })
    await t.m.guests.call(1, 'host.send', { message: 1 })
    expect(host.calls[0].timeoutMs).toBe(20_000)
  })

  it('names the plugin in a prompt without invisible characters', async () => {
    const host = hostOf({ 'net-check': () => NOT_GRANTED(), net: () => okBody(RESULT) })
    const { m, g, asks } = await open({ host, rows: [row({ displayName: 'Ast\u202eera', permissions: ['panels.register', 'network.request'] })], ask: async () => ({ origin: 'read' }) })
    press(g)
    await m.guests.call(1, 'net.request', { id: 'r1', method: 'GET', url: 'https://a.com/' })
    expect((asks[0] as { pluginName: string }).pluginName).not.toMatch(/\u202e/)
  })
})

// PE-B part 1: files by handle, and a file the person opened in the panel
describe('files through the broker in main', () => {
  const brokerGuest = (id: number, partition: string) => {
    const listeners = new Map<string, ((...a: unknown[]) => void)[]>()
    const add = (ev: string, fn: (...a: unknown[]) => void): void => void listeners.set(ev, [...(listeners.get(ev) ?? []), fn])
    const g = {
      id,
      sent: [] as { channel: string; args: unknown[] }[],
      session: currentSessions!.sessionOf(partition),
      forcefullyCrashRenderer: () => {},
      close: () => {},
      setWindowOpenHandler: () => {},
      send: (channel: string, ...args: unknown[]) => void g.sent.push({ channel, args }),
      on: add,
      once: add,
      emit: (ev: string, ...a: unknown[]) => (listeners.get(ev) ?? []).forEach((f) => f(...a))
    }
    return g
  }
  const mermaid = row({
    permissions: ['panels.register', 'files.read', 'files.write'],
    displayName: 'Mermaid',
    contributes: { commands: [], panels: [{ id: 'main', title: 'Editor', fileTypes: ['mmd'] }] }
  })
  let clock = 50_000
  async function open(files: Record<string, unknown>) {
    const m = make([mermaid], { now: () => clock })
    m.guests.brokerFrom({ host: (async () => ({ ok: true, body: {} })) as never, grantOrigin: (async () => ({ ok: true, body: {} })) as never, ask: (async () => null) as never, files: files as never })
    const p = await m.guests.prepare('hello-panel', 'main', path.resolve('/work/proj'))
    if (!p.ok) throw new Error(p.reason)
    m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
    const g = brokerGuest(3, p.partition)
    m.guests.attached(g as never)
    return { m, g }
  }

  it('hands files calls to the files with the guest it is', async () => {
    const seen: unknown[] = []
    const { m, g } = await open({
      pick: async (fg: unknown, o: unknown) => {
        seen.push(['pick', fg, o])
        return { handle: 'h1', name: 'a.mmd' }
      },
      save: async (fg: unknown, h: unknown, text: unknown, o: unknown) => {
        seen.push(['save', (fg as { id: number }).id, h, text, o])
        return { revision: 'r2' }
      },
      read: async () => ({ text: 't', revision: 'r1' }),
      forget: (id: number) => void seen.push(['forget', id])
    })
    g.emit('input-event', {}, { type: 'mouseDown' })
    expect(await m.guests.call(3, 'files.pick', { extensions: ['mmd'] })).toEqual({ handle: 'h1', name: 'a.mmd' })
    expect(await m.guests.call(3, 'files.read', { handle: 'h1' })).toEqual({ text: 't', revision: 'r1' })
    expect(await m.guests.call(3, 'files.save', { handle: 'h1', text: 'x', revision: 'r1' })).toEqual({ revision: 'r2' })
    expect(seen).toEqual([
      ['pick', { id: 3, pluginName: 'Mermaid', panelTitle: 'Editor', root: path.resolve('/work/proj'), signal: expect.any(AbortSignal) }, { extensions: ['mmd'] }],
      ['save', 3, 'h1', 'x', { revision: 'r1' }]
    ])
    g.emit('destroyed')
    expect(seen[seen.length - 1]).toEqual(['forget', 3])
  })

  // The 2026-12-08 Mac check: naming the file took longer than 5 s, so the export's save after it was refused
  it('counts a file the person picks or names in Astera’s window as a click in the panel, a cancelled one not', async () => {
    let answer: { handle: string; name: string } | null = { handle: 'h1', name: 'flow.svg' }
    const { m, g } = await open({
      // The person takes 20 s to name the file
      create: async () => {
        clock += 20_000
        return answer
      },
      pick: async () => {
        clock += 20_000
        return answer
      },
      save: async () => ({ revision: 'r2' }),
      forget: () => {}
    })
    g.emit('input-event', {}, { type: 'mouseDown' })
    expect(await m.guests.call(3, 'files.create', { extensions: ['svg'] })).toEqual({ handle: 'h1', name: 'flow.svg' })
    expect(await m.guests.call(3, 'files.save', { handle: 'h1', text: '<svg/>', revision: null })).toEqual({ revision: 'r2' })
    // Picked, too; and the 5 s run from the answer, not past them
    g.emit('input-event', {}, { type: 'mouseDown' })
    await m.guests.call(3, 'files.pick', { extensions: ['mmd'] })
    clock += 5_001
    await expect(m.guests.call(3, 'files.save', { handle: 'h1', text: 'x', revision: 'r1' })).rejects.toThrow(/^NO_GESTURE/)
    // Cancelled: nothing the person did in the panel since
    answer = null
    g.emit('input-event', {}, { type: 'mouseDown' })
    expect(await m.guests.call(3, 'files.create', { extensions: ['svg'] })).toBeNull()
    await expect(m.guests.call(3, 'files.save', { handle: 'h1', text: '<svg/>', revision: null })).rejects.toThrow(/^NO_GESTURE/)
  })

  it('an Open in panel reaches the guest once it listens', async () => {
    const offered: unknown[] = []
    const { m, g } = await open({
      offer: async (fg: { id: number }, file: string) => {
        offered.push({ g: fg.id, file })
        return { handle: 'h9', name: path.basename(file) }
      },
      forget: () => {}
    })
    expect(await m.guests.openFileIn('hello-panel', 'main', path.resolve('/work/proj/a.txt'))).toMatchObject({ ok: false, code: 'fileType' })
    expect(await m.guests.openFileIn('hello-panel', 'side', path.resolve('/work/proj/a.mmd'))).toMatchObject({ ok: false, code: 'noPanel' })
    expect(await m.guests.openFileIn('hello-panel', 'main', 'a.mmd')).toMatchObject({ ok: false, code: 'invalid' })
    expect(await m.guests.openFileIn('hello-panel', 'main', path.resolve('/work/proj/a.mmd'))).toEqual({ ok: true })
    expect(g.sent).toEqual([])
    await m.guests.call(3, 'files.onOpen', null)
    expect(g.sent).toEqual([{ channel: 'plugin-ui.event', args: ['files.open', { handle: 'h9', name: 'a.mmd' }] }])
    expect(offered).toEqual([{ g: 3, file: path.resolve('/work/proj/a.mmd') }])
    // Already listening: a second open goes at once
    await m.guests.openFileIn('hello-panel', 'main', path.resolve('/work/proj/b.mmd'))
    expect(g.sent).toHaveLength(2)
  })

  it('refuses Open in panel for a plugin without files.read', async () => {
    const m = make([row({ contributes: { commands: [], panels: [{ id: 'main', title: 'E', fileTypes: ['mmd'] }] } })], { now: () => clock })
    expect(await m.guests.openFileIn('hello-panel', 'main', path.resolve('/work/proj/a.mmd'))).toMatchObject({ ok: false, code: 'noPermission' })
  })
})

// Plugin results in tabs (2026-12-17): the sidebar is where a person picks, and what they picked opens as a tab
describe('a panel’s own tabs', () => {
  type Asked = Record<string, unknown>
  let clock = 70_000
  const PROJ = path.resolve('/work/proj')
  const db = row({
    permissions: ['panels.register', 'files.read'],
    displayName: 'Database Explorer',
    contributes: { commands: [], panels: [{ id: 'main', title: 'Databases', fileTypes: ['mmd'] }] }
  })
  const guestIn = (id: number, partition: string) => {
    const listeners = new Map<string, ((...a: unknown[]) => void)[]>()
    const add = (ev: string, fn: (...a: unknown[]) => void): void => void listeners.set(ev, [...(listeners.get(ev) ?? []), fn])
    const g = {
      id,
      sent: [] as unknown[][],
      session: currentSessions!.sessionOf(partition),
      forcefullyCrashRenderer: () => {},
      close: () => {},
      setWindowOpenHandler: () => {},
      send: (_channel: string, ...args: unknown[]) => void g.sent.push(args),
      on: add,
      once: add,
      click: () => (listeners.get('input-event') ?? []).forEach((f) => f({}, { type: 'mouseDown' }))
    }
    return g
  }
  function start(files: Record<string, unknown> = {}) {
    clock = 70_000
    const m = make([db], { now: () => clock })
    const opened: Asked[] = []
    const updated: Asked[] = []
    const refused: Asked[] = []
    m.guests.brokerFrom({
      host: (async () => ({ ok: true, body: {} })) as never,
      grantOrigin: (async () => ({ ok: true, body: {} })) as never,
      ask: (async () => null) as never,
      files: { forget: () => {}, ...files } as never,
      openPanel: (a: unknown) => void opened.push(a as Asked),
      updatePanel: (a: unknown) => void updated.push(a as Asked),
      openRefused: (a: unknown) => void refused.push(a as Asked)
    })
    const attach = async (id: number, place: unknown, project: string | null = PROJ) => {
      const p = await m.guests.prepare('hello-panel', 'main', project, place as never)
      if (!p.ok) throw new Error(p.reason)
      m.guests.decideAttach({ partition: p.partition, src: p.url }, {})
      const g = guestIn(id, p.partition)
      m.guests.attached(g as never)
      return g
    }
    return { m, opened, updated, refused, attach }
  }
  const TABLE = { key: 'table:orders', title: 'orders', hint: 'shop', data: { table: 'orders' } }

  it('tells a page where it is drawn, and a tab opened for one thing what for', async () => {
    const { m, attach } = start()
    await attach(1, { view: 'sidebar' })
    await attach(2, { view: 'tab' })
    await attach(3, { view: 'tab', key: 'table:orders', data: '{"table":"orders"}' })
    expect(await m.guests.call(1, 'context', null)).toMatchObject({ view: 'sidebar' })
    expect(await m.guests.call(2, 'context', null)).not.toHaveProperty('tab')
    expect(await m.guests.call(3, 'context', null)).toMatchObject({ view: 'tab', tab: { key: 'table:orders', data: { table: 'orders' } } })
  })

  it('asks the window for the tab, as the calling panel in its own project whatever the payload says', async () => {
    const { m, opened, attach } = start()
    const side = await attach(1, { view: 'sidebar' })
    await expect(m.guests.call(1, 'panels.open', TABLE)).rejects.toThrow(/^NO_GESTURE/)
    side.click()
    expect(await m.guests.call(1, 'panels.open', { ...TABLE, plugin: 'other', panel: 'side', projectRoot: '/etc' })).toEqual({ opened: true })
    expect(opened).toEqual([
      {
        pluginId: 'hello-panel',
        panelId: 'main',
        panelTitle: 'Databases',
        pluginName: 'Database Explorer',
        projectRoot: PROJ,
        key: 'table:orders',
        title: 'orders',
        hint: 'shop',
        data: '{"table":"orders"}',
        live: false
      }
    ])
    side.click()
    await expect(m.guests.call(1, 'panels.open', { key: 3 })).rejects.toThrow(/^BAD_VALUE/)
  })

  it('opens one tab for each key press or click', async () => {
    const { m, opened, attach } = start()
    const side = await attach(1, { view: 'sidebar' })
    side.click()
    await m.guests.call(1, 'panels.open', TABLE)
    clock += 10
    await expect(m.guests.call(1, 'panels.open', { key: 'b', title: 'b' })).rejects.toThrow('NO_GESTURE: panels.open opens one tab for each key press or click')
    side.click()
    await m.guests.call(1, 'panels.open', { key: 'b', title: 'b' })
    expect(opened).toHaveLength(2)
  })

  it('tells the open tab it was asked for again, with what for now, and says it is live', async () => {
    const { m, opened, attach } = start()
    const side = await attach(1, { view: 'sidebar' })
    const tab = await attach(2, { view: 'tab', key: 'result', data: '{"test":"a"}' })
    const other = await attach(3, { view: 'tab', key: 'elsewhere' })
    await m.guests.call(2, 'panels.onOpen', null)
    await m.guests.call(3, 'panels.onOpen', null)
    side.click()
    await m.guests.call(1, 'panels.open', { key: 'result', title: 'b', data: { test: 'b' } })
    expect(tab.sent).toEqual([['panels.open', { key: 'result', data: { test: 'b' } }]])
    expect(other.sent).toEqual([])
    expect(opened[0]).toMatchObject({ key: 'result', live: true })
    // What the tab keeps is its own: the page says what it took, and nothing is written over
    expect(await m.guests.call(2, 'context', null)).toMatchObject({ tab: { data: { test: 'a' } } })
  })

  it('tells a page that listens only later what its tab was asked for meanwhile, once', async () => {
    const { m, attach } = start()
    const side = await attach(1, { view: 'sidebar' })
    // Loading when it was asked for again
    const loading = await attach(2, { view: 'tab', key: 'result', data: '{"test":"a"}' })
    side.click()
    await m.guests.call(1, 'panels.open', { key: 'result', title: 'b', data: { test: 'b' } })
    expect(loading.sent).toEqual([])
    await m.guests.call(2, 'panels.onOpen', null)
    await m.guests.call(2, 'panels.onOpen', null)
    expect(loading.sent).toEqual([['panels.open', { key: 'result', data: { test: 'b' } }]])
    // Not loaded since Astera started: the window says what was asked when it loads it
    const held = await attach(3, { view: 'tab', key: 'q1', data: '{"sql":"SELECT 1"}', asked: '{"sql":""}' })
    expect(await m.guests.call(3, 'context', null)).toMatchObject({ tab: { key: 'q1', data: { sql: 'SELECT 1' } } })
    await m.guests.call(3, 'panels.onOpen', null)
    expect(held.sent).toEqual([['panels.open', { key: 'q1', data: { sql: '' } }]])
  })

  it('does not count a tab open in another project as live: the window loads it again in this one', async () => {
    const { m, opened, attach } = start()
    const side = await attach(1, { view: 'sidebar' })
    const tab = await attach(2, { view: 'tab', key: 'result' }, path.resolve('/work/other'))
    await m.guests.call(2, 'panels.onOpen', null)
    side.click()
    await m.guests.call(1, 'panels.open', { key: 'result', title: 'r' })
    expect(opened[0]).toMatchObject({ live: false, projectRoot: PROJ })
    expect(tab.sent).toEqual([])
  })

  it('opens the panel’s own tab without a key', async () => {
    const { m, opened, attach } = start()
    const side = await attach(1, { view: 'sidebar' })
    await attach(2, { view: 'tab' })
    side.click()
    await m.guests.call(1, 'panels.open', {})
    expect(opened).toEqual([{ pluginId: 'hello-panel', panelId: 'main', panelTitle: 'Databases', pluginName: 'Database Explorer', projectRoot: PROJ, live: true }])
  })

  it('lets a tab rename itself and change what it is for, without a click, and no other view', async () => {
    const { m, updated, attach } = start()
    await attach(1, { view: 'sidebar' })
    await attach(2, { view: 'tab' })
    await attach(3, { view: 'tab', key: 'q1', data: '{"sql":""}' })
    expect(await m.guests.call(3, 'panels.update', { title: 'Query 1 *', data: { sql: 'SELECT 1' } })).toBeNull()
    expect(updated).toEqual([{ pluginId: 'hello-panel', panelId: 'main', key: 'q1', title: 'Query 1 *', data: '{"sql":"SELECT 1"}' }])
    expect(await m.guests.call(3, 'context', null)).toMatchObject({ tab: { key: 'q1', data: { sql: 'SELECT 1' } } })
    for (const id of [1, 2]) await expect(m.guests.call(id, 'panels.update', { title: 'x' })).rejects.toThrow(/^NOT_A_TAB: /)
  })

  it('opens a picked file in a tab of its own, named by the file, and hands it over once that tab listens', async () => {
    const file = path.join(PROJ, 'docs', 'flow.mmd')
    const offered: unknown[] = []
    const { m, opened, attach } = start({
      fileOf: (g: { id: number }, h: unknown) => {
        if (g.id !== 1 || h !== 'h1') throw new Error('BAD_HANDLE: that is not a file this panel was given')
        return file
      },
      offer: async (g: { id: number }, f: string) => {
        offered.push([g.id, f])
        return { handle: 'h2', name: path.basename(f) }
      }
    })
    const side = await attach(1, { view: 'sidebar' })
    side.click()
    await expect(m.guests.call(1, 'panels.open', { file: 'other' })).rejects.toThrow(/^BAD_HANDLE/)
    await m.guests.call(1, 'panels.open', { file: 'h1' })
    const asked = opened[0] as { key: string; title: string; file: string }
    expect(asked).toMatchObject({ key: expect.stringMatching(/^file:[0-9a-f]{16}$/), title: 'flow.mmd', file, live: false })
    // The window draws the tab, after a restart too, from what it kept
    const tab = await attach(2, { view: 'tab', key: asked.key, file: asked.file })
    const own = await attach(3, { view: 'tab' })
    await m.guests.call(3, 'files.onOpen', null)
    expect(own.sent).toEqual([])
    await m.guests.call(2, 'files.onOpen', null)
    expect(tab.sent).toEqual([['files.open', { handle: 'h2', name: 'flow.mmd' }]])
    expect(offered).toEqual([[2, file]])
    // Picked again while its tab is open: the tab has it already
    side.click()
    await m.guests.call(1, 'panels.open', { file: 'h1' })
    expect(opened[1]).toMatchObject({ key: asked.key, live: true })
    expect(tab.sent).toHaveLength(1)
  })

  // The sidebar's view of the panel used to take the file when it was drawn first, and the tab opened beside it was blank
  it('hands a file opened with Open in to the panel’s tab, never to its sidebar view or a tab for something else', async () => {
    const { m, attach } = start({ offer: async (_g: unknown, f: string) => ({ handle: 'h', name: path.basename(f) }) })
    const side = await attach(1, { view: 'sidebar' })
    const keyed = await attach(2, { view: 'tab', key: 'q1' })
    await m.guests.call(1, 'files.onOpen', null)
    await m.guests.call(2, 'files.onOpen', null)
    await m.guests.openFileIn('hello-panel', 'main', path.join(PROJ, 'a.mmd'))
    expect([side.sent, keyed.sent]).toEqual([[], []])
    const own = await attach(3, { view: 'tab' })
    await m.guests.call(3, 'files.onOpen', null)
    expect(own.sent).toEqual([['files.open', { handle: 'h', name: 'a.mmd' }]])
  })

  // A tab opened while a remote project was in view has no project (plugin "remote unsupported" marks), and a file is
  // offered only inside a guest's project. That guest used to take the file away: the window then gave its tab the file's
  // project, the tab loaded again, and the new page had nothing to open (final review I2)
  it('leaves a file waiting when the listening guest’s project does not hold it, for the guest its tab loads next', async () => {
    const file = path.join(PROJ, 'a.mmd')
    const offered: [number, string][] = []
    const { m, refused, attach } = start({
      offer: async (g: { id: number; root?: string }, f: string) => {
        offered.push([g.id, f])
        return g.root === undefined ? null : { handle: 'h', name: path.basename(f) }
      }
    })
    const bare = await attach(1, { view: 'tab' }, null)
    await m.guests.call(1, 'files.onOpen', null)
    expect(await m.guests.openFileIn('hello-panel', 'main', file)).toEqual({ ok: true })
    expect(bare.sent).toEqual([])
    const own = await attach(2, { view: 'tab' })
    await m.guests.call(2, 'files.onOpen', null)
    expect(own.sent).toEqual([['files.open', { handle: 'h', name: 'a.mmd' }]])
    expect(offered).toEqual([[1, file], [2, file]])
    // Taken once: a guest that listens after gets nothing, and the first is not sent it late
    const later = await attach(3, { view: 'tab' })
    await m.guests.call(3, 'files.onOpen', null)
    expect([bare.sent, later.sent]).toEqual([[], []])
    // A guest with no project turning the file down is not the end of it, so nothing is said
    expect(refused).toEqual([])
  })

  // A tab that has a project keeps it, so when that project does not hold the file no guest of the tab ever will: the
  // tab used to come forward and nothing happened, with no word (final review, declined 12)
  it('tells the window, and lets the file go, when the listening guest’s own project does not hold it', async () => {
    const file = path.resolve('/work/other/a.mmd')
    let holds = false
    const { m, refused, attach } = start({ offer: async (_g: unknown, f: string) => (holds ? { handle: 'h', name: path.basename(f) } : null) })
    const tab = await attach(1, { view: 'tab' })
    await m.guests.call(1, 'files.onOpen', null)
    expect(await m.guests.openFileIn('hello-panel', 'main', file)).toEqual({ ok: true })
    expect(refused).toEqual([{ pluginId: 'hello-panel', panelId: 'main', file }])
    // Said once and gone: a guest that listens after is not handed it
    holds = true
    const next = await attach(2, { view: 'tab' })
    await m.guests.call(2, 'files.onOpen', null)
    expect([tab.sent, next.sent]).toEqual([[], []])
    expect(refused).toHaveLength(1)
  })

  // The same, the other way round in time: the next guest began to listen while the first was still being offered the file
  it('offers a file to a guest that began to listen while an older one was turning it down', async () => {
    const file = path.join(PROJ, 'a.mmd')
    let turnDown: (v: null) => void = () => {}
    const { m, attach } = start({
      offer: (g: { root?: string }, f: string) => (g.root === undefined ? new Promise<null>((r) => (turnDown = r)) : Promise.resolve({ handle: 'h', name: path.basename(f) }))
    })
    await attach(1, { view: 'tab' }, null)
    await m.guests.call(1, 'files.onOpen', null)
    const asked = m.guests.openFileIn('hello-panel', 'main', file)
    const own = await attach(2, { view: 'tab' })
    await m.guests.call(2, 'files.onOpen', null)
    expect(own.sent).toEqual([])
    turnDown(null)
    expect(await asked).toEqual({ ok: true })
    expect(own.sent).toEqual([['files.open', { handle: 'h', name: 'a.mmd' }]])
  })

  it('lets a file no guest could take go after a minute', async () => {
    const file = path.join(PROJ, 'a.mmd')
    let holds = false
    const { m, attach } = start({ offer: async (_g: unknown, f: string) => (holds ? { handle: 'h', name: path.basename(f) } : null) })
    const tab = await attach(1, { view: 'tab' }, null)
    await m.guests.call(1, 'files.onOpen', null)
    await m.guests.openFileIn('hello-panel', 'main', file)
    clock += 60_001
    holds = true
    const next = await attach(2, { view: 'tab' })
    await m.guests.call(2, 'files.onOpen', null)
    expect([tab.sent, next.sent]).toEqual([[], []])
  })
})
