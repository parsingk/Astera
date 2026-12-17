// @astera-app/plugin-sdk/panel: what a plugin panel's page is written against (Plugin API 2, the panel broker of PE-B
// part 1). A panel runs as a web page in Astera, apart from the plugin's Host code, and reaches the network, files,
// secrets, a lasting store and its plugin's Host code only through `window.astera`, which Astera answers after checking
// the permission the person granted and, for some methods, a key press or click in the panel within the last 5 seconds.
//
// Reference it from the page's code to have `window.astera` typed:
//   /// <reference types="@astera-app/plugin-sdk/panel" />
// or with a type import (`import type { AsteraPanelBridge } from '@astera-app/plugin-sdk/panel'`). The subpath needs
// `moduleResolution` `NodeNext` or `bundler`. At run time this entry holds only the three lists below; the bridge itself
// is Astera's.

/** The methods of `window.astera`, as Astera's bridge names them. Astera's own list is checked against this one. */
export const PANEL_METHODS = [
  'context',
  'net.request',
  'net.cancel',
  'secrets.list',
  'secrets.request',
  'secrets.delete',
  'files.pick',
  'files.read',
  'files.create',
  'files.save',
  'files.onOpen',
  'storage.get',
  'storage.set',
  'storage.delete',
  'storage.keys',
  'host.send',
  'host.onMessage',
  'clipboard.writeText',
  'agentCalls',
  'jobs.fromSource',
  'panels.open',
  'panels.update',
  'panels.onOpen'
] as const
export type PanelMethod = (typeof PANEL_METHODS)[number]

/** The CSS variables Astera sets on a panel page's `:root` before its first paint, from the theme the person picked (a
 *  plugin theme too), and sets again when they pick another; `window` then gets an `astera:themechange` event. Write each
 *  with a fallback (`var(--astera-bg, #0a0a0a)`) so the page still draws where Astera is not. Astera's own list is
 *  checked against this one. */
export const PANEL_THEME_VARIABLES = [
  '--astera-bg',
  '--astera-rail',
  '--astera-panel',
  '--astera-elevated',
  '--astera-surface-hover',
  '--astera-term-bg',
  '--astera-line',
  '--astera-line-soft',
  '--astera-text',
  '--astera-text-dim',
  '--astera-text-faint',
  '--astera-accent',
  '--astera-accent-ink',
  '--astera-ring',
  '--astera-radius',
  '--astera-radius-lg',
  '--astera-radius-sm',
  '--astera-marker-w',
  '--astera-shadow-sm',
  '--astera-shadow-lg',
  '--astera-row-pad-y',
  '--astera-control-h',
  '--astera-font-sans',
  '--astera-font-mono',
  '--astera-tracking',
  '--astera-danger',
  '--astera-danger-bg',
  '--astera-danger-line',
  '--astera-warn',
  '--astera-warn-ink',
  '--astera-warn-bg',
  '--astera-warn-line',
  '--astera-ok',
  '--astera-ok-bg',
  '--astera-info',
  '--astera-info-bg',
  '--astera-info-line',
  '--astera-confirm',
  '--astera-confirm-hover'
] as const
export type PanelThemeVariable = (typeof PANEL_THEME_VARIABLES)[number]

/** Every code a call can be refused with. A refused call rejects with an `Error` whose message is `CODE: sentence`,
 *  such as `NO_GESTURE: net.request needs a key press or click in the panel within the last 5 seconds`: read the code
 *  before the first `:`.
 *  The sentence is for a person, and may change. Astera's sources are checked against this list. */
export const PANEL_ERROR_CODES = [
  'BAD_HANDLE',
  'BAD_KEY',
  'BAD_REQUEST',
  'BAD_SECRET',
  'BAD_VALUE',
  'BLOCKED_ADDRESS',
  'BUSY',
  'CANCELLED',
  'CONFLICT',
  'ENCODING',
  'EXISTS',
  'FAILED',
  'FORBIDDEN',
  'HOST',
  'INVALID_ARGUMENTS',
  'NETWORK',
  'NOT_ANSWERED',
  'NOT_A_SOURCE',
  'NOT_A_TAB',
  'NOT_FOUND',
  'NOT_GRANTED',
  'NOT_INSTALLED',
  'NOT_SUPPORTED',
  'NOT_UTF8',
  'NO_GESTURE',
  'NO_HOST_CODE',
  'NO_PERMISSION',
  'NO_PROJECT',
  'OUTSIDE_PROJECT',
  'PAYLOAD_NOT_JSON',
  'PAYLOAD_TOO_LARGE',
  'PLUGIN_FAILED',
  'PLUGIN_NOT_RUNNING',
  'PLUGIN_OFF',
  'PRIVATE_ADDRESS',
  'REDIRECT_LIMIT',
  'REFUSED',
  'REPLY_TOO_LARGE',
  'SAFE_MODE',
  'SAVE_FAILED',
  'SECRET_NOT_BOUND',
  'SECRET_UNKNOWN',
  'STORAGE_FULL',
  'TIMEOUT',
  'TLS',
  'TOO_LARGE',
  'TOO_MANY_CALLS',
  'TOO_MANY_REQUESTS',
  'UNKNOWN_METHOD',
  'UNSAVED_IN_EDITOR',
  'WRONG_TYPE'
] as const
export type PanelErrorCode = (typeof PANEL_ERROR_CODES)[number]

/** What the panel was opened as: its plugin's id, its panel's id, the project its tab was opened in, when the plugin was
 *  granted `workspace.read`, and the app's language: `en`, `ko`, `ja` or `es` today. More may come, so fall back to
 *  English for one the panel has no text for, and when an older Astera leaves it out.
 *
 *  `view` is where it is drawn: the sidebar, at most 520 pixels wide, or a workbench tab. An older Astera leaves it out:
 *  draw the whole panel then. `tab` is there in a tab `panels.open` opened under a key: the key, and the data it was
 *  given, or last changed with `panels.update`. */
export interface PanelContext {
  plugin: string
  panel: string
  view?: 'sidebar' | 'tab'
  tab?: PanelTab
  project?: { root: string; name: string }
  lang?: string
}

/** A tab a panel opened under a key, and what for. */
export interface PanelTab {
  key: string
  data?: unknown
}

/** The tab `panels.open` opens or brings forward. With `key` (1 to 128 characters on one line): the panel's tab under that
 *  key, named `title` (cut at 80 characters), `hint` dimmed after it, or the plugin's name without one, and `data`, JSON of
 *  at most 16 KiB, which the page reads in `context().tab` and which comes back with the tab after a restart. With `file`,
 *  a handle this panel was given: that file's own tab, named by the file unless `title` says otherwise, which gets the file
 *  through `files.onOpen`. With neither: the panel's own tab, the one its command opens. */
export type PanelTabRequest =
  | { key: string; title: string; hint?: string; data?: unknown; file?: undefined }
  | { file: string; title?: string; hint?: string; data?: unknown; key?: undefined }
  | { key?: undefined; file?: undefined }

/** A request to the network. `body` is text, at most 10 MiB; `timeoutMs` up to 120,000 (30 seconds without it). A
 *  header value, a query value or the body may name a secret as `{{secret:<name>}}`, and a header value may carry
 *  `{{basic:<name>:<user>}}` (the user percent-encoded), sent as `base64(user:secret)`. `id`, at most 64 characters, is
 *  what `net.cancel` takes; Astera makes one when it is left out. */
export interface PanelNetRequest {
  method: string
  url: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  id?: string
}

/** A response. A text body is `text`; anything else comes as `base64`. Past 20 MiB the body is cut and `truncated` is
 *  set. `redirectedTo` is the origin a redirect pointed at that the plugin may not reach: the request stopped there. */
export interface PanelNetResponse {
  status: number
  headers: Record<string, string>
  body: string
  bodyEncoding: 'text' | 'base64'
  ms: number
  truncated?: true
  redirectedTo?: string
}

/** A secret entered for the plugin's panels, by name, with the origins it may be sent to. A panel never reads a value. */
export interface PanelSecretInfo {
  name: string
  origins: string[]
}

/** A file the person picked, named or opened in the panel: a handle, never a path, and the file's name. */
export interface PanelFileHandle {
  handle: string
  name: string
}

/** A file's UTF-8 text, at most 5 MiB, and the revision `files.save` must be given next. */
export interface PanelFileText {
  text: string
  revision: string
}

/** `window.astera` in a plugin panel. Each method answers a promise that rejects with `CODE: sentence` when Astera
 *  refuses the call (see `PANEL_ERROR_CODES`). Methods marked "key press or click" need one in the panel within the
 *  last 5 seconds. */
export interface AsteraPanelBridge {
  context(): Promise<PanelContext>
  net: {
    /** Needs `network.request`; key press or click. The first request to an origin the plugin may not reach yet asks
     *  the person. */
    request(req: PanelNetRequest): Promise<PanelNetResponse>
    /** Needs `network.request`. */
    cancel(id: string): Promise<{ cancelled: boolean }>
  }
  secrets: {
    /** Needs `network.request`. */
    list(): Promise<{ secrets: PanelSecretInfo[] }>
    /** Needs `network.request`; key press or click. Asks the person to enter it, for origins the plugin already holds. */
    request(name: string, label: string, options: { origins: string[] }): Promise<{ secrets: PanelSecretInfo[] }>
    /** Needs `network.request`; key press or click. */
    delete(name: string): Promise<{ secrets: PanelSecretInfo[] }>
  }
  files: {
    /** Needs `files.read`; key press or click. Null when the person picked nothing. */
    pick(options?: { extensions?: string[] }): Promise<PanelFileHandle | null>
    /** Needs `files.read`. */
    read(handle: string): Promise<PanelFileText>
    /** Needs `files.write`; key press or click. Asks the person for a folder and a name in the project; null when they
     *  chose none. Its first save takes `revision: null`. */
    create(options: { suggestedName: string; extensions?: string[] }): Promise<PanelFileHandle | null>
    /** Needs `files.write`; key press or click. `revision` is the one last read or saved (`CONFLICT` otherwise). */
    save(handle: string, text: string, options: { revision: string | null }): Promise<{ revision: string }>
    /** Needs `files.read`. Called with each file the person opens in this panel; answers how to stop listening. */
    onOpen(listener: (file: PanelFileHandle) => void): () => void
  }
  storage: {
    /** The value stored under `key`: `undefined` when there is none, `null` for a stored null. */
    get(key: string): Promise<unknown>
    /** A JSON value; keys of at most 128 characters, at most 5 MiB a plugin. */
    set(key: string, value: unknown): Promise<null>
    delete(key: string): Promise<null>
    keys(): Promise<string[]>
  }
  host: {
    /** For a plugin with Host code: reaches its `onPanelMessage`, whose answer is the reply. JSON, at most 64 KiB. */
    send(message: unknown): Promise<unknown>
    /** For a plugin with Host code: called with each message its `ctx.panels.post` sends; answers how to stop
     *  listening. */
    onMessage(listener: (message: unknown) => void): () => void
  }
  clipboard: {
    /** Key press or click; no permission. Writes `text` to the clipboard; the call (`{ text }` as JSON) is at most 10 MiB.
     *  Nothing reads the clipboard. */
    writeText(text: string): Promise<null>
  }
  /** What agents asked of this plugin's tools in the panel's project, newest first, kept by Astera: the last 200 calls of
   *  the last 7 days (plugin agent tools design §5). No permission. */
  agentCalls(): Promise<{ calls: PanelAgentCall[] }>
  jobs: {
    /** Key press or click; for a plugin with the `job-source` capability. Opens Astera's own window for making a Job from
     *  the plugin's item `itemId` (1 to 200 characters, no control character), in this panel's project: the person makes the Job there, or not.
     *  Answers `{ opened: true }` once the window is asked to open; `NOT_A_SOURCE` for a plugin with no job source and
     *  `NO_PROJECT` for a panel opened in no project. */
    fromSource(itemId: string): Promise<{ opened: true }>
  }
  /** The panel's own workbench tabs (Astera 1.5.12; an older one has no `panels`, so ask for it as
   *  `window.astera.panels?.open`). A sidebar view is narrow: let the person pick there, and open what they picked in a
   *  tab. */
  panels: {
    /** Key press or click, and one tab for each; no permission. Opens the tab, or brings the one already open forward. */
    open(tab?: PanelTabRequest): Promise<{ opened: true }>
    /** In a tab opened under a key or for a file (`NOT_A_TAB` elsewhere): changes its title, its hint (an empty one shows
     *  the plugin's name again) or the data it is opened with after a restart. */
    update(change: { title?: string; hint?: string; data?: unknown }): Promise<null>
    /** In a tab opened under a key: called with what it is asked for each time `panels.open` names it while it is open, and
     *  once, when it starts to listen, with what it was asked for before its page loaded. What the tab keeps
     *  (`context().tab.data`) stays as it was: a tab that follows what is picked keeps the new data with `update`. Answers
     *  how to stop listening. */
    onOpen(listener: (tab: PanelTab) => void): () => void
  }
}

/** One agent call of a plugin tool, as `agentCalls` gives it. `agent` is the session's name, `vendor` its agent
 *  (`claude`, `codex`); both are null for a call from the person's own terminal. */
export interface PanelAgentCall {
  at: number
  session: string | null
  agent: string | null
  vendor: string | null
  tool: string
  effect: 'read' | 'change'
  summary: string
  outcome: 'done' | 'refused' | 'failed' | 'not-approved'
}

declare global {
  interface Window {
    astera: AsteraPanelBridge
  }
  interface WindowEventMap {
    /** Astera set the theme variables again: read the new values with `getComputedStyle`. */
    'astera:themechange': Event
  }
}
