// The tabs a plugin panel opens for itself (plugin results in tabs, 2026-12-17). The sidebar is where a person picks; a
// table's rows, a container's log or a request's answer opens as a workbench tab of the same panel, under a key the page
// chose, with a small JSON value saying what it is for. What a page may ask (`panels.open`, `panels.update`) and what the
// window says of a panel it draws are read here; main/plugins/panelGuests.ts acts on them.
import { INVISIBLE } from './manifest'

export const PANEL_TAB_LIMITS = { keyMax: 128, titleMax: 80, hintMax: 120, dataMax: 16 * 1024 } as const

/** A tab a page asks for: the one under `key`, or a picked file's (`file`, its handle), or with neither the panel's own.
 *  `data` is JSON text. */
export interface PanelOpen {
  key?: string
  title?: string
  hint?: string
  data?: string
  file?: string
}

/** Where the window draws a panel: the sidebar, the panel's own tab, or a tab opened under a key for one thing. `data` is
 *  JSON text, what that tab keeps; `asked` what it was asked for since, which its page is told once it listens
 *  (`panels.onOpen`); `file` the path of the file it was opened for, which never reaches the page. */
export type PanelPlace = { view: 'sidebar' } | { view: 'tab'; key?: string; data?: string; asked?: string; file?: string }

/** One of the window's messages about a panel's tabs: what a panel asked to be opened, as main read and checked it. `live`
 *  says the tab is open with its page loaded and has been told. */
export interface PanelOpenMessage {
  pluginId: string
  panelId: string
  panelTitle: string
  pluginName: string
  projectRoot: string
  key?: string
  title?: string
  hint?: string
  data?: string
  file?: string
  live: boolean
}
/** What a keyed tab changed of itself. */
export interface PanelUpdateMessage {
  pluginId: string
  panelId: string
  key: string
  title?: string
  hint?: string
  data?: string
}
/** A file opened in a panel ("Open in <panel>") that the panel's tab could not take: its tab has a project, which it
 *  keeps, and that project does not hold the file. */
export interface PanelOpenRefusedMessage {
  pluginId: string
  panelId: string
  file: string
}

const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const bad = (sentence: string): Error => new Error(`BAD_VALUE: ${sentence}`)

/** Text as a tab shows it: one line, nothing invisible, at most `max` characters. */
function oneLine(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string') throw bad(`a tab’s ${name} is text`)
  const text = v
    .replace(new RegExp(INVISIBLE.source, 'g'), '')
    .replace(new RegExp(CONTROL.source, 'g'), ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
function titleOf(v: unknown): string {
  const title = oneLine(v, 'title', PANEL_TAB_LIMITS.titleMax)
  if (title === '') throw bad('a tab’s title is not empty')
  return title
}
function dataOf(v: unknown): string {
  const text = JSON.stringify(v)
  if (text.length > PANEL_TAB_LIMITS.dataMax) throw new Error(`TOO_LARGE: a tab’s data is at most ${PANEL_TAB_LIMITS.dataMax / 1024} KiB as JSON`)
  return text
}
/** Whether text the window holds is a tab's data as `dataOf` wrote it. */
function isDataText(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > PANEL_TAB_LIMITS.dataMax) return false
  try {
    JSON.parse(v)
    return true
  } catch {
    return false
  }
}
/** Whether a key is text a tab's id can hold: a lone surrogate cannot be escaped (tabId.ts pluginTab). */
function usableKey(v: unknown): v is string {
  if (typeof v !== 'string' || v === '' || v.length > PANEL_TAB_LIMITS.keyMax || CONTROL.test(v)) return false
  try {
    encodeURIComponent(v)
    return true
  } catch {
    return false
  }
}

/** What `panels.open` asks for; throws why not, `CODE: sentence`. */
export function readPanelOpen(p: Record<string, unknown>): PanelOpen {
  const named = {
    ...(p.title !== undefined ? { title: titleOf(p.title) } : {}),
    ...(p.hint !== undefined ? { hint: oneLine(p.hint, 'hint', PANEL_TAB_LIMITS.hintMax) } : {}),
    ...(p.data !== undefined ? { data: dataOf(p.data) } : {})
  }
  if (p.file !== undefined) {
    if (typeof p.file !== 'string') throw bad('file is a handle this panel was given')
    if (p.key !== undefined) throw bad('a file’s tab is found by the file: give a file or a key')
    return { file: p.file, ...named }
  }
  if (p.key === undefined) {
    if (Object.keys(named).length > 0) throw bad('title, hint and data are for a tab opened under a key')
    return {}
  }
  if (!usableKey(p.key)) throw bad(`a tab’s key is text of 1 to ${PANEL_TAB_LIMITS.keyMax} characters on one line`)
  if (named.title === undefined) throw bad('a tab opened under a key needs a title')
  return { key: p.key, ...named }
}

/** What `panels.update` changes; throws why not. */
export function readPanelUpdate(p: Record<string, unknown>): { title?: string; hint?: string; data?: string } {
  return {
    ...(p.title !== undefined ? { title: titleOf(p.title) } : {}),
    ...(p.hint !== undefined ? { hint: oneLine(p.hint, 'hint', PANEL_TAB_LIMITS.hintMax) } : {}),
    ...(p.data !== undefined ? { data: dataOf(p.data) } : {})
  }
}

/** Where the window says it draws a panel; the panel's own tab for anything it does not say. Data from a stored layout
 *  that no longer reads as JSON is dropped: the tab then opens with none. */
export function readPanelPlace(v: unknown): PanelPlace {
  if (!isObject(v)) return { view: 'tab' }
  if (v.view === 'sidebar') return { view: 'sidebar' }
  if (!usableKey(v.key)) return { view: 'tab' }
  return {
    view: 'tab',
    key: v.key,
    ...(isDataText(v.data) ? { data: v.data } : {}),
    ...(isDataText(v.asked) ? { asked: v.asked } : {}),
    ...(typeof v.file === 'string' && v.file !== '' ? { file: v.file } : {})
  }
}
