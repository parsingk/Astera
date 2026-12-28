// The bridge a plugin panel guest gets (ADR-008), the only preload main lets one attach with. It runs sandboxed, exposes
// one object, calls out on one channel and hears main on one other (and asks once, at start, for the theme it writes into
// the page: plugin panel theme design), and carries no identity of its own: main reads which
// plugin a call is from by the guest that sent it. The methods are core/plugins/panelGuest.ts BRIDGE_METHODS: `context`
// from Phase 2 and the panel broker's (PE-B part 1), each checked in main (permission, the person's input, size, rate).
import { contextBridge, ipcRenderer } from 'electron'
import { applyThemeStyle, whenRoot, type ThemeDoc } from '../core/plugins/panelThemeStyle'

type Listener = (value: unknown) => void

/** A call to main. A refusal reaches the page as main threw it, `CODE: sentence`: Electron puts "Error invoking remote
 *  method 'plugin-ui.call': Error: " before it, which is taken off so the code comes first. */
const call = (method: string, payload: unknown = null): Promise<unknown> =>
  ipcRenderer.invoke('plugin-ui.call', method, payload).catch((e: unknown) => {
    throw new Error(String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, ''))
  })

/** The theme the page draws from (plugin panel theme design): asked of main once, before the page's own scripts, and
 *  written as one <style> as soon as the document has a root, so the first paint is already in the app's theme. */
const themeDoc: ThemeDoc = {
  get documentElement() {
    return document.documentElement as never
  },
  getElementById: (id) => document.getElementById(id),
  createElement: (tag) => document.createElement(tag),
  onRoot: (fn) => {
    const watch = new MutationObserver(() => {
      if (document.documentElement === null) return
      watch.disconnect()
      fn()
    })
    watch.observe(document, { childList: true })
  }
}
const startTheme: unknown = ipcRenderer.sendSync('plugin-ui.theme')
if (typeof startTheme === 'string') whenRoot(themeDoc, () => applyThemeStyle(themeDoc, startTheme))

/** What main pushes: a file the person opened in this panel, a message from the plugin's Host code, what this tab was asked
 *  for again (plugin results in tabs), and a new theme
 *  (the preload's own: written, then announced to the page as `astera:themechange`, never a listener the page adds). */
const listeners: Record<string, Set<Listener>> = { 'files.open': new Set(), 'host.message': new Set(), 'panels.open': new Set() }
ipcRenderer.on('plugin-ui.event', (_e, kind: unknown, value: unknown) => {
  if (kind === 'theme') {
    if (typeof value !== 'string') return
    whenRoot(themeDoc, () => {
      applyThemeStyle(themeDoc, value)
      window.dispatchEvent(new Event('astera:themechange'))
    })
    return
  }
  if (typeof kind !== 'string' || !Object.hasOwn(listeners, kind)) return
  for (const fn of listeners[kind]) fn(value)
})

/** Adds a listener and tells main this panel listens; answers how to take it away. */
const listen = (kind: string, method: string, fn: unknown): (() => void) => {
  if (typeof fn !== 'function') throw new TypeError('a listener is a function')
  const l = fn as Listener
  listeners[kind].add(l)
  void call(method).catch(() => {})
  return () => void listeners[kind].delete(l)
}

let requests = 0
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

contextBridge.exposeInMainWorld('astera', {
  context: () => call('context'),
  // Plugin agent tools design §5
  agentCalls: () => call('agentCalls'),
  net: {
    /** `{ method, url, headers?, body?, timeoutMs?, id? }`: answers the response. `id` (made here when absent) is what
     *  `cancel` takes. */
    request: (req: unknown) => call('net.request', { ...(isObject(req) ? req : {}), id: isObject(req) && typeof req.id === 'string' ? req.id : `r${++requests}` }),
    cancel: (id: unknown) => call('net.cancel', { id })
  },
  secrets: {
    list: () => call('secrets.list'),
    request: (name: unknown, label: unknown, options: unknown) => call('secrets.request', { name, label, origins: isObject(options) ? options.origins : undefined }),
    delete: (name: unknown) => call('secrets.delete', { name })
  },
  files: {
    pick: (options: unknown) => call('files.pick', isObject(options) ? options : {}),
    read: (handle: unknown) => call('files.read', { handle }),
    create: (options: unknown) => call('files.create', isObject(options) ? options : {}),
    save: (handle: unknown, text: unknown, options: unknown) => call('files.save', { handle, text, revision: isObject(options) ? options.revision : undefined }),
    onOpen: (fn: unknown) => listen('files.open', 'files.onOpen', fn)
  },
  storage: {
    get: (key: unknown) => call('storage.get', { key }),
    set: (key: unknown, value: unknown) => call('storage.set', { key, value }),
    delete: (key: unknown) => call('storage.delete', { key }),
    keys: () => call('storage.keys')
  },
  host: {
    send: (message: unknown) => call('host.send', { message }),
    onMessage: (fn: unknown) => listen('host.message', 'host.onMessage', fn)
  },
  clipboard: {
    /** Right after the person's click or key press in this panel; nothing reads the clipboard. */
    writeText: (text: unknown) => call('clipboard.writeText', { text })
  },
  // Batch C design §1b: Astera's own window for making a Job from one of the plugin's items, in this panel's project
  jobs: {
    fromSource: (itemId: unknown) => call('jobs.fromSource', { itemId })
  },
  // Plugin results in tabs: what the person picked here opens as a tab of this panel (core/plugins/panelTabs.ts)
  panels: {
    open: (options: unknown) => call('panels.open', isObject(options) ? options : {}),
    update: (change: unknown) => call('panels.update', isObject(change) ? change : {}),
    onOpen: (fn: unknown) => listen('panels.open', 'panels.onOpen', fn)
  }
})
