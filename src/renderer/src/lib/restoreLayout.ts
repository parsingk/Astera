// Which tabs of the layout the window closed with can come back (spec W3). A session comes back while the Host still
// runs it; a file while it is there inside a project the person opened; an image while it is there; a record while its
// project's folder is; a preview while its address was kept; a cluster object while its id reads; a plugin's panel while
// its plugin is installed and still contributes it (turned off or not: the tab says so when loaded). Nothing here opens,
// starts or loads anything. Files and record folders are asked through the project guard (files.exists,
// main/projectFileExists.ts), so a stored record naming a path elsewhere never makes the app look at it; an image
// through files.resolveLink, which also lets the viewer serve it again and never stats a path on another machine. An ACP
// agent session's tab (S5 fix round 1) while the Host still lists it, asked once per folder its calls go through; an
// agent terminal session's (S5b Task 9) the same way, through the same list, ended or not (it is resumed from its tab).

import { savedLeaves, type SavedLayout, type SavedTabs } from '../../../core/panes/savedLayout'
import { parseKubeTab, parsePluginTab, parseRemoteMediaTab, parseTab, parseTaskMediaTab, sessionTab } from '../../../core/panes/tabId'
import { panelInfo, pluginRowsOf, type PluginRow } from '../../../core/plugins/pluginRows'
import { isAcpSessionId } from '../../../core/acpSessions/ids'
import { isAgentTerminalId, TERMINAL_PRESETS } from '../../../core/agentTerminals/ids'
import { DECLARED_AGENT_KEY } from '../../../core/agents/declaredKey'
import type { PresetKey } from '../../../core/settings/externalReviewers'
import { acpRowsOf, localAcpCall, type AcpTabRef } from './acpSessions'
import { agentTerminalRowsOf, type AgentTerminalPreset, type AgentTerminalTab } from './agentTerminals'

/** How long the restore waits for one answer. A check still pending then (a spun-down disk, a network drive whose server
 *  is away) keeps its tab in place: the tab then shows what its read finds, instead of the whole window waiting. */
export const CHECK_WAIT_MS = 1500

/** One question to main per saved file, image or record folder; the ids whose answer says it is there (or that did not
 *  answer in time), in tab order. A question that fails reads as gone. */
export async function checkSavedTabs(saved: SavedLayout | null): Promise<Set<string>> {
  if (!saved?.tree) return new Set()
  const asks: Array<Promise<string | null>> = []
  const ask = (tabId: string, answer: () => Promise<boolean>): void => {
    const checked = answer().then(
      (there) => (there ? tabId : null),
      () => null
    )
    const late = new Promise<string>((resolve) => setTimeout(() => resolve(tabId), CHECK_WAIT_MS))
    asks.push(Promise.race([checked, late]))
  }
  /** The Host's plugin list, asked once for every plugin tab; null when it could not be read, which keeps them all. */
  let listed: Promise<PluginRow[] | null> | null = null
  /** The Host's agent sessions (`sessions-list --acp`: ACP chats and agent terminals), asked once per folder the saved
   *  tabs' calls go through: their ids, empty when not listed. */
  const agentLists = new Map<string, Promise<Set<string>>>()
  const listedThrough = (route: string): Promise<Set<string>> => {
    let ids = agentLists.get(route)
    if (!ids) {
      ids = localAcpCall(route)('sessions-list', { acp: true }).then(
        (r) => new Set(r.status === 200 ? [...acpRowsOf(r.body), ...agentTerminalRowsOf(r.body)].map((row) => row.id) : []),
        () => new Set<string>()
      )
      agentLists.set(route, ids)
    }
    return ids
  }
  for (const tabId of savedLeaves(saved.tree).flatMap((l) => l.tabs)) {
    const ref = parseTab(tabId)
    if (ref?.kind === 'file') {
      const info = saved.tabs.files[tabId]
      // The tab's id is its path (tabId.ts fileTab); info naming another file would read and save that other file
      if (info && info.path === ref.id) ask(tabId, () => window.api.files.exists(info.path, 'file'))
    } else if (ref?.kind === 'media') {
      // A media tab's id is its absolute path (tabId.ts mediaTab)
      ask(tabId, () => window.api.files.resolveLink(ref.id, ref.id).then((found) => found !== null && found.dir !== true))
    } else if (ref?.kind === 'record') {
      const info = saved.tabs.records[tabId]
      if (info) ask(tabId, () => window.api.files.exists(info.projectRoot, 'dir'))
    } else if (ref?.kind === 'session' && isAcpSessionId(ref.id)) {
      // A tab saved without its record is not brought back: nothing would say which folder to call it through
      const info = saved.tabs.acp?.[tabId]
      if (info) {
        const listedIds = listedThrough(info.route)
        ask(tabId, () => listedIds.then((found) => found.has(ref.id)))
      }
    } else if (ref?.kind === 'session' && isAgentTerminalId(ref.id)) {
      // The same: a tab saved without its record is not brought back
      const info = saved.tabs.agentTerminals?.[tabId]
      if (info) {
        const listedIds = listedThrough(info.route)
        ask(tabId, () => listedIds.then((found) => found.has(ref.id)))
      }
    } else if (ref?.kind === 'plugin') {
      const ids = parsePluginTab(ref.id)
      // A tab saved without its record is not brought back: nothing would say what it is while it is held
      if (ids && saved.tabs.plugins[tabId]) {
        listed ??= Promise.resolve()
          .then(() => window.api.plugins.list())
          .then(
            // Safe Mode hides plugins, it does not remove them: their tabs are kept, as for a Host that cannot say
            // (Phase 4 final review I4)
            (r) => (r.ok && (r.body as { safeMode?: unknown }).safeMode !== true ? pluginRowsOf(r.body) : null),
            () => null
          )
        const rows = listed
        ask(tabId, () => rows.then((found) => found === null || panelInfo(found, ids.pluginId, ids.panelId) !== null))
      }
    }
  }
  return new Set((await Promise.all(asks)).filter((id): id is string => id !== null))
}

/** Whether a saved tab comes back, given what main answered (`checked`), the sessions still running, and the ids of
 *  the paired Runtimes (`paired`; without it no remote media tab comes back). */
export function keepSavedTab(
  saved: SavedLayout | null,
  checked: ReadonlySet<string>,
  liveSessions: ReadonlySet<string>,
  paired?: ReadonlySet<string>
): (tabId: string) => boolean {
  return (tabId) => {
    const ref = parseTab(tabId)
    switch (ref?.kind) {
      case 'session':
        // An ACP agent session's, and an agent terminal session's, while the Host lists it (checkSavedTabs)
        return liveSessions.has(ref.id) || ((isAcpSessionId(ref.id) || isAgentTerminalId(ref.id)) && checked.has(tabId))
      case 'file':
      case 'media':
      case 'record':
        return checked.has(tabId)
      case 'browser':
        return saved?.tabs.browsers[tabId] !== undefined
      case 'kube':
        return parseKubeTab(ref.id) !== null
      case 'plugin':
        return checked.has(tabId)
      // A server file: not asked about here, since its Runtime may be down at start; the tab says it opens once connected
      case 'rfile':
        return saved?.tabs.remoteFiles?.[tabId] !== undefined
      // A remote video or image (remote render and outputs design §7.2): its id is its whole record, so it comes back
      // while its Runtime is still paired. Not asked about either: the viewer's own first look says what it shows
      case 'rmedia': {
        const target = parseRemoteMediaTab(ref.id)
        return target !== null && paired?.has(target.runtimeId) === true
      }
      // A Task's file on another computer, the same: while the computer it is on is paired
      case 'tmedia': {
        const target = parseTaskMediaTab(ref.id)
        return target !== null && paired?.has(target.computer) === true
      }
      default:
        return false
    }
  }
}

/** The ACP agent session tabs a restore brought back (`kept`, the restored tree's tab ids), each made again from its
 *  saved record; its row's facts follow on the watch's next look. */
export function restoredAcpTabs(saved: SavedLayout | null, kept: readonly string[]): AcpTabRef[] {
  const out: AcpTabRef[] = []
  for (const tabId of kept) {
    const ref = parseTab(tabId)
    const info = saved?.tabs.acp?.[tabId]
    if (ref?.kind !== 'session' || !isAcpSessionId(ref.id) || !info) continue
    out.push({
      id: ref.id,
      route: info.route,
      cwd: info.cwd,
      title: info.title || null,
      agentName: info.agentName || null,
      alive: true,
      lifecycle: null,
      // The name a person gave it (release step 7), so it comes back under that name from its first draw
      ...(info.customTitle ? { customTitle: info.customTitle } : {})
    })
  }
  return out
}

/** The open ACP agent session tabs as the layout records them, with the name a person gave one when it has one. */
export function savedAcpTabs(tabs: readonly AcpTabRef[]): NonNullable<SavedTabs['acp']> {
  return Object.fromEntries(
    tabs.map((a) => [
      sessionTab(a.id),
      { route: a.route, cwd: a.cwd, title: a.title ?? '', agentName: a.agentName ?? '', ...(a.customTitle ? { customTitle: a.customTitle } : {}) }
    ])
  )
}

/** The agent terminal session tabs a restore brought back (`kept`, the restored tree's tab ids), each made again from its
 *  saved record: taken as live until main's list and the Host's row say (App reads both once the restore is done). A
 *  record whose preset opens no terminal is not one this app wrote, and is not brought back. */
export function restoredAgentTerminalTabs(saved: SavedLayout | null, kept: readonly string[]): AgentTerminalTab[] {
  const out: AgentTerminalTab[] = []
  for (const tabId of kept) {
    const ref = parseTab(tabId)
    const info = saved?.tabs.agentTerminals?.[tabId]
    if (ref?.kind !== 'session' || !isAgentTerminalId(ref.id) || !info) continue
    // A declared agent's (provider plugin SDK §7) comes back with the plugin key it was saved with, and not without one
    const declared = info.preset === 'plugin' && info.plugin !== undefined && DECLARED_AGENT_KEY.test(info.plugin)
    if (!declared && !TERMINAL_PRESETS.has(info.preset as PresetKey)) continue
    out.push({
      key: tabId,
      sessionId: ref.id,
      termId: ref.id,
      name: info.name,
      ...(declared ? { preset: 'plugin' as const, plugin: info.plugin } : { preset: info.preset as AgentTerminalPreset }),
      cwd: info.cwd,
      title: info.title || null,
      alive: true,
      state: 'unknown',
      prompt: null,
      route: info.route,
      // The name a person gave it (release step 7), so it comes back under that name from its first draw
      ...(info.customTitle ? { customTitle: info.customTitle } : {})
    })
  }
  return out
}

/** The open agent terminal session tabs as the layout records them, with the name a person gave one when it has one. */
export function savedAgentTerminalTabs(tabs: readonly AgentTerminalTab[]): NonNullable<SavedTabs['agentTerminals']> {
  return Object.fromEntries(
    tabs.map((a) => [
      a.key,
      { route: a.route, cwd: a.cwd, title: a.title ?? '', name: a.name, preset: a.preset, ...(a.plugin !== undefined ? { plugin: a.plugin } : {}), ...(a.customTitle ? { customTitle: a.customTitle } : {}) }
    ])
  )
}
