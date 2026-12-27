// The server terminal tabs App keeps (server terminal and Git writes design, Part 1 §1.3): opened on a paired server's
// project through `terminals-open`, closed through `terminals-close`, and brought back at launch from the servers that had
// a live tab, through `terminals-list`. Nothing here runs on a timer: a restore or a close that could not reach its server
// waits for that server's link to come back up (the link store, which a shell's own stream feeds too).
import { useEffect, useMemo, useRef, useState } from 'react'
import { SERVER_SHELLS_PER_PAIRING } from '../../../core/remote/serverShells'
import type { RemoteRuntimeInfo } from '../../../core/types'
import { remoteCall } from '../lib/remoteSessions'
import { isHostOff, isUnreached, noteServerAnswer, noteServerCode, noteServerList, serverLinkOf, subscribeServerLinks } from '../lib/serverLinks'
import {
  HeldCloses,
  REMEMBERED_SERVERS_KEY,
  addServerShellTab,
  closeServerShellTab,
  endServerShellTab,
  openedShellOf,
  readRememberedServers,
  rememberedServers,
  restoreServerShellTabs,
  serverShellTabKey,
  serversToRestore,
  shellRowsOf,
  type ServerShellTab,
  shellTabsNamedNow,
  type ShellEnd
} from '../lib/serverShellTabs'
import { toast } from '../lib/toast'

type Translate = (key: string, params?: Record<string, string | number>) => string

/** Where a shell opens: a project on a paired server. */
export interface ShellPlace {
  runtimeId: string
  serverName: string
  projectId: string
}

const OFFLINE_CODES = new Set(['RUNTIME_OFFLINE', 'REMOTE_TIMEOUT'])

/** Tells the link store what an answer said of the server: an offline one marks it down (with whether its Astera is off,
 *  when the answer says), any other answer is the server answering. */
function noteAnswer(runtimeId: string, r: { status: number; body: unknown }): { offline: boolean; code: string; message: string } {
  const b = typeof r.body === 'object' && r.body !== null ? (r.body as Record<string, unknown>) : {}
  const code = typeof b.code === 'string' ? b.code : ''
  const message = typeof b.error === 'string' ? b.error : ''
  // Refused because this computer disconnected from the server (remote status design §7.8), or what answered is not it:
  // not reached, and the link says which rather than "does not answer"
  const reason = typeof b.reason === 'string' ? b.reason : undefined
  if (noteServerCode(runtimeId, code, reason)) return { offline: isUnreached(code, reason), code, message }
  const offline = OFFLINE_CODES.has(code) || (code === '' && (r.status === 503 || r.status === 504))
  noteServerAnswer(runtimeId, offline, Date.now(), offline && reason !== undefined ? isHostOff(code, reason) : undefined)
  return { offline, code, message }
}

export interface ServerShells {
  tabs: ServerShellTab[]
  /** A new shell in that project; `replace`, an ended tab's key, puts it in that tab's place (다시 열기). */
  open: (s: ShellPlace, replace?: string) => Promise<void>
  close: (key: string) => void
  end: (key: string, end: ShellEnd) => void
  /** Each tab's own element, which its view renders into for the tab's life, as the Kubernetes shell tabs' are. */
  hostOf: (key: string) => HTMLElement
  /** The servers with a close held for them: App asks each while its link is down, so the close goes out when it answers
   *  (nothing else may be asking that server: real check). */
  waiting: string[]
}

export function useServerShells(o: {
  paired: RemoteRuntimeInfo[]
  /** A paired list was read: before one, which servers are still paired is not known, and nothing is restored. */
  pairedRead: boolean
  t: Translate
  /** Show this tab in the bottom panel, opening the panel. */
  onShow: (key: string) => void
  /** This tab closed: the panel shows another if it was the one shown. */
  onClosed: (key: string) => void
}): ServerShells {
  const [tabs, setTabs] = useState<ServerShellTab[]>([])
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const tRef = useRef(o.t)
  tRef.current = o.t
  const pairedRef = useRef(o.paired)
  pairedRef.current = o.paired
  const showRef = useRef(o.onShow)
  showRef.current = o.onShow
  const closedRef = useRef(o.onClosed)
  closedRef.current = o.onClosed
  const held = useRef(new HeldCloses()).current
  const [heldServers, setHeldServers] = useState<string[]>([])
  const hold = (runtimeId: string, shellId: string): void => {
    held.hold(runtimeId, shellId)
    setHeldServers(held.servers())
  }
  const take = (runtimeId: string): string[] => {
    const list = held.take(runtimeId)
    setHeldServers(held.servers())
    return list
  }
  /** The servers to restore from: read once, before anything is written back; each leaves once it was asked, or once the
   *  paired list no longer has it. Until then it is kept in what is remembered, so a restore that could not reach its
   *  server is tried again on the next launch too. */
  const [pending, setPending] = useState<readonly string[]>(() => readRememberedServers(localStorage.getItem(REMEMBERED_SERVERS_KEY)))
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const hosts = useRef(new Map<string, HTMLElement>())

  const hostOf = (key: string): HTMLElement => {
    let host = hosts.current.get(key)
    if (host === undefined) {
      host = document.createElement('div')
      host.className = 'server-shell-host'
      hosts.current.set(key, host)
    }
    return host
  }
  /** The paired list the hook read itself at launch (below), for names before App has one. */
  const launchList = useRef<RemoteRuntimeInfo[]>([])
  const nameOf = (runtimeId: string): string =>
    [...pairedRef.current, ...launchList.current].find((r) => r.runtimeId === runtimeId)?.name ?? runtimeId

  // Remembered: the servers with a live tab, and those still waiting to be restored
  useEffect(() => {
    localStorage.setItem(REMEMBERED_SERVERS_KEY, JSON.stringify([...new Set([...rememberedServers(tabs), ...pending])]))
  }, [tabs, pending])

  const restoring = useRef(new Set<string>())
  const restore = async (runtimeId: string): Promise<void> => {
    if (restoring.current.has(runtimeId)) return
    restoring.current.add(runtimeId)
    const leave = (): void => setPending((p) => p.filter((id) => id !== runtimeId))
    try {
      let r: { status: number; body: unknown }
      try {
        r = await remoteCall(runtimeId, 'terminals-list', {})
      } catch {
        noteServerAnswer(runtimeId, true)
        return // kept: tried again when this link next comes up
      }
      const said = noteAnswer(runtimeId, r)
      if (said.offline) return
      leave()
      const rows = r.status >= 200 && r.status < 300 ? shellRowsOf(r.body) : null
      if (rows === null) return // an older server, a refusal, or an answer this app does not read: nothing to restore
      const server = nameOf(runtimeId)
      const next = restoreServerShellTabs(tabsRef.current, runtimeId, server, rows)
      tabsRef.current = next.tabs
      setTabs(next.tabs)
      if (next.added > 0) toast.info(tRef.current('serverTerminal.restored', { server, count: next.added }))
    } finally {
      restoring.current.delete(runtimeId)
    }
  }

  // Launch: once a paired list is read, each remembered server still paired is asked; one removed meanwhile is dropped.
  // The hook reads the list itself when it has servers to restore: App reads it only while a server root or the explorer
  // is on screen, and the tabs would not come back until one was (final review I3). App's first list does too
  const asked = useRef(false)
  const launch = (paired: RemoteRuntimeInfo[]): void => {
    if (asked.current) return
    asked.current = true
    launchList.current = paired
    // The link store hears the list first: a server this computer disconnected from (remote status design §7.8) is not
    // asked for its shells. It stays among those waiting, and is restored when its link comes back, as an unreachable one is
    noteServerList(paired)
    const still = serversToRestore(pendingRef.current, paired)
    if (still.length !== pendingRef.current.length) setPending(still)
    for (const id of still) if (!serverLinkOf(id).disconnected) void restore(id)
  }
  useEffect(() => {
    if (pendingRef.current.length === 0) return
    void window.api.remote.list().then(launch, () => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, at launch
  }, [])
  useEffect(() => {
    if (o.pairedRead) launch(o.paired)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when App's first paired list is read
  }, [o.pairedRead])

  const sendClose = (runtimeId: string, shellId: string): void => {
    void remoteCall(runtimeId, 'terminals-close', { id: shellId }).then(
      (r) => {
        if (noteAnswer(runtimeId, r).offline) hold(runtimeId, shellId)
      },
      () => {
        noteServerAnswer(runtimeId, true)
        hold(runtimeId, shellId)
      }
    )
  }

  // Each link that comes back up: the closes held for it are sent, and a restore it missed is tried again
  useEffect(() => {
    const wasDown = new Map<string, boolean>()
    const look = (): void => {
      // The servers still waiting to be restored too: App's paired list may not be read yet when one of them comes back
      const ids = new Set([...pairedRef.current.map((r) => r.runtimeId), ...tabsRef.current.map((t) => t.runtimeId), ...pendingRef.current])
      for (const id of ids) {
        const down = serverLinkOf(id).down
        if (wasDown.get(id) === true && !down) {
          for (const shellId of take(id)) sendClose(id, shellId)
          if (asked.current && pendingRef.current.includes(id)) void restore(id)
        }
        wasDown.set(id, down)
      }
    }
    look()
    return subscribeServerLinks(look)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the refs carry what changes
  }, [])

  const open = async (s: ShellPlace, replace?: string): Promise<void> => {
    let r: { status: number; body: unknown }
    try {
      r = await remoteCall(s.runtimeId, 'terminals-open', { root: s.projectId, cols: 80, rows: 24 })
    } catch (err) {
      noteServerAnswer(s.runtimeId, true)
      toast.error(tRef.current('serverTerminal.openFailed', { server: s.serverName, message: err instanceof Error ? err.message : String(err) }))
      return
    }
    const said = noteAnswer(s.runtimeId, r)
    const opened = r.status >= 200 && r.status < 300 ? openedShellOf(r.body) : null
    if (opened === null) {
      if (r.status === 429) toast.error(tRef.current('serverTerminal.busy', { max: SERVER_SHELLS_PER_PAIRING }))
      else toast.error(tRef.current('serverTerminal.openFailed', { server: s.serverName, message: said.message || said.code || String(r.status) }))
      return
    }
    const tab: ServerShellTab = {
      key: serverShellTabKey(s.runtimeId, opened.id),
      runtimeId: s.runtimeId,
      serverName: s.serverName,
      shellId: opened.id,
      ptyId: opened.ptyId,
      projectId: opened.projectId,
      title: opened.title,
      ended: null
    }
    const prev = tabsRef.current
    const at = replace === undefined ? -1 : prev.findIndex((x) => x.key === replace)
    const next = at < 0 ? addServerShellTab(prev, tab) : [...prev.slice(0, at), tab, ...prev.slice(at + 1)]
    if (at >= 0 && replace !== undefined) {
      hosts.current.delete(replace)
      const old = prev[at]
      // The shell it replaces is ended there too: an ended one the server still lists came back at every launch (final
      // review I4)
      if (!serverLinkOf(old.runtimeId).down) sendClose(old.runtimeId, old.shellId)
    }
    tabsRef.current = next
    setTabs(next)
    showRef.current(tab.key)
  }

  const close = (key: string): void => {
    const tab = tabsRef.current.find((x) => x.key === key)
    if (tab === undefined) return
    hosts.current.delete(key)
    const next = closeServerShellTab(tabsRef.current, key)
    tabsRef.current = next
    setTabs(next)
    closedRef.current(key)
    // An ended tab's shell is closed there too, so the server stops listing it and it does not come back at the next
    // launch (final review I4). While its server cannot be reached the tab goes at once, and the shell is ended when the
    // link comes back
    if (serverLinkOf(tab.runtimeId).down) hold(tab.runtimeId, tab.shellId)
    else sendClose(tab.runtimeId, tab.shellId)
  }

  const end = (key: string, e: ShellEnd): void => {
    // A tab says how it ended once: a later checkpoint of the same exit changes nothing
    if (tabsRef.current.find((x) => x.key === key)?.ended !== null) return
    const next = endServerShellTab(tabsRef.current, key, e)
    tabsRef.current = next
    setTabs(next)
  }

  // What is handed out says each server's name as it is now; what is kept stays as it was opened
  const named = useMemo(() => shellTabsNamedNow(tabs, o.paired), [tabs, o.paired])
  return { tabs: named, open, close, end, hostOf, waiting: heldServers }
}
