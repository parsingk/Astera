/** The server file flow (remote workspace screens design §2.5, polish design M15): a server project's file tabs and
 *  their buffers, each read, save, conflict, poll, link lock and wait, kept here by value and replaced on every change,
 *  so a close or a save in the same turn reads them fresh. App keeps only the wiring: where a tab goes in the layout,
 *  the editor cache, the poll timers, the link subscription and the conflict dialog. */
import { useSyncExternalStore } from 'react'
import { applyEol } from '../../../core/files/edit'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { ConflictChoice } from '../components/ServerConflictDialog'
import {
  afterWrite,
  bufferAfterRead,
  canSaveServer,
  goneFor,
  isServerDirty,
  lockedForLink,
  lostSaveMissing,
  onServerRevision,
  overwriteArgs,
  rootOfServerTab,
  serverFileTabOf,
  waitingBuffer,
  withPairing,
  type Permission,
  type ServerBuffer,
  type ServerFileTab
} from './serverFile'
import type { ServerLink } from './serverLinks'
import { rebaseRel } from './serverOps'
import type { ServerAnswer, ServerFailure, ServerRead, ServerSource } from './serverSource'
import { mappedOrSame, namedNow, type RemoteRoot } from './workspaceRoot'

export type FlowState = { tabs: ServerFileTab[]; buffers: Record<string, ServerBuffer> }

export type FlowDeps = {
  source(root: RemoteRoot): ServerSource
  permissionOf(runtimeId: string): Permission | undefined
  platformOf(runtimeId: string): string | undefined
  linkOf(runtimeId: string): ServerLink
  askConflict(name: string): Promise<ConflictChoice>
  confirmClose(title: string | undefined): Promise<boolean>
  toastError(message: string): void
  /** Says what is known of a save whose answer was lost, until the function it gives back is called. */
  toastLost(message: string): () => void
  /** Hands the editors' pending text over (each calls setContent): before anything replaces a buffer. */
  flush(): void
  describe(f: ServerFailure): string
  t: (key: MessageKey, p?: MessageParams) => string
  /** A save the server took: App reads the project's tree and branch again. */
  onSaved(tab: ServerFileTab): void
  /** A tab that took the server's text: App drops what it drew from the old text (the preview's pictures). */
  onReloaded(tab: ServerFileTab): void
}

export interface ServerFileFlow {
  getState(): FlowState
  subscribe(fn: () => void): () => void
  /** A tab for the file, read once, or the open one (`existed`). */
  open(root: RemoteRoot, rel: string, o?: { outside?: boolean }): { tab: ServerFileTab; existed: boolean }
  /** Tabs the layout saved, each waiting for its Runtime and read once now: an offline answer keeps it waiting. */
  restore(tabs: ServerFileTab[]): void
  setContent(id: string, content: string): void
  /** Closes the tab, asking first when its text was not saved (unless `confirmed`): whether it closed. */
  close(id: string, o?: { confirmed?: boolean }): Promise<boolean>
  /** Closes every tab of one server project (review M12), asking once when any has unsaved text: the ids closed, or
   *  null when the person kept them. */
  closeProject(root: RemoteRoot): Promise<{ closed: string[] } | null>
  /** Writes the tab's text over the revision it was read at: false when text is still unsaved. */
  save(id: string, over?: { expect: string } | { create: true }): Promise<boolean>
  /** One poll or focus read of the open tab. */
  checkActive(id: string): Promise<void>
  /** A link moved: the pending text goes in, each Runtime's tabs are locked or unlocked, and the waiting ones whose link
   *  is up are read, as is one with a lost save whose link is back. */
  onLinks(): void
  /** The 10 s retry of the tabs still waiting, links down or not: a link that went down comes back only by an answer. */
  readWaiting(): void
  /** A paired list that was read (review M7, M8): a tab whose Runtime it lacks is gone, its text kept; one whose
   *  Runtime is back is lifted and, unless its text is unsaved, read again; each permission lock follows the list. A
   *  Runtime the list names otherwise than a tab does was paired again under that name: the tab takes it. */
  takePaired(list: ReadonlyArray<{ runtimeId: string; permission: Permission; name?: string }>): void
  /** A rename in the explorer (server file operations design): the project's tabs at `from` or under it take their new
   *  path and id, in place, with their text, unsaved or not. The old id to the new, for the layout. */
  retarget(root: RemoteRoot, from: string, to: string): Map<string, string>
  /** The project's tabs at `rel` or under it: what a delete there closes. */
  tabsUnder(root: RemoteRoot, rel: string): string[]
}

export function createServerFileFlow(deps: FlowDeps): ServerFileFlow {
  let state: FlowState = { tabs: [], buffers: {} }
  const listeners = new Set<() => void>()
  /** What is on screen of each tab's lost save, and how to take it away: once it is found, saved again or its tab closed,
   *  there is nothing left to say. `missing`: it was looked for and is not there, which is what is said now. */
  const lostSaid = new Map<string, { unsay: () => void; missing: boolean }>()
  const set = (next: FlowState): void => {
    if (next === state) return
    state = next
    for (const [id, { unsay }] of [...lostSaid])
      if (state.buffers[id]?.lostSave === undefined) {
        lostSaid.delete(id)
        unsay()
      }
    for (const fn of [...listeners]) fn()
  }
  const setBuffers = (buffers: Readonly<Record<string, ServerBuffer>>): void => {
    if (buffers !== state.buffers) set({ ...state, buffers: buffers as Record<string, ServerBuffer> })
  }
  const setBuffer = (id: string, b: ServerBuffer): void => {
    if (state.buffers[id] !== undefined && state.buffers[id] !== b) setBuffers({ ...state.buffers, [id]: b })
  }
  const tabOf = (id: string): ServerFileTab | undefined => state.tabs.find((t) => t.id === id)

  /** Reads in flight per tab, one at a time. */
  const reads = new Set<string>()
  /** Saves in flight per tab, and a count of saves per tab: a read of the open tab sent before a save answered is not
   *  taken over it (its revision would be older than the one the save gave). */
  const writing = new Set<string>()
  const writes = new Map<string, number>()
  /** Tabs whose save was asked while a write of theirs was on its way: saved once more when it is answered. */
  const saveAgain = new Set<string>()
  /** Tabs waiting on the conflict choice: a save asked meanwhile is the choice's to make, not a second write. */
  const deciding = new Set<string>()
  /** One conflict choice on screen at a time: a second tab's waits for the first to be answered, and is not shown at all
   *  for a tab closed meanwhile (nothing is written for it then). */
  let asking: Promise<unknown> = Promise.resolve()
  const askConflict = (id: string, name: string): Promise<ConflictChoice> => {
    const p = asking.then((): ConflictChoice | Promise<ConflictChoice> => (tabOf(id) ? deps.askConflict(name) : 'cancel'))
    asking = p.catch(() => undefined)
    return p
  }

  /** One read of a tab into its buffer. The pairing's permission is the one known when it answers. */
  const read = (tab: ServerFileTab): void => {
    if (reads.has(tab.id)) return
    reads.add(tab.id)
    void deps
      .source(rootOfServerTab(tab))
      .read(tab.rel)
      .then((a) => {
        reads.delete(tab.id)
        setBuffers(bufferAfterRead(state.buffers, tab.id, a, deps.permissionOf(tab.runtimeId), { outside: tab.outside, describe: deps.describe }))
      })
  }
  const readWaitingTabs = (force: boolean): void => {
    for (const t of state.tabs) if (state.buffers[t.id]?.lock === 'waiting' && (force || !deps.linkOf(t.runtimeId).down)) read(t)
  }

  /** The file was read after a lost save of the tab: when it is not there, that is said in the place of "it will be looked
   *  for", once. */
  const sayMissing = (tab: ServerFileTab, b: ServerBuffer, a: ServerAnswer<ServerRead>): void => {
    const said = lostSaid.get(tab.id)
    if (said === undefined || said.missing || !lostSaveMissing(b, a)) return
    said.unsay()
    lostSaid.set(tab.id, { unsay: deps.toastLost(`${tab.title}: ${deps.t('explorer.tab.unsaved')}`), missing: true })
  }

  /** One read of a tab's file while the person works, taken against what the tab holds when it lands. */
  const look = async (id: string): Promise<void> => {
    const tab = tabOf(id)
    const buf = state.buffers[id]
    if (!tab || !buf || buf.loading || buf.lock === 'waiting' || buf.lock === 'gone' || buf.error !== null) return
    if (deps.linkOf(tab.runtimeId).down || writing.has(id) || reads.has(id)) return
    const n = writes.get(id) ?? 0
    const a = await deps.source(rootOfServerTab(tab)).read(tab.rel)
    if ((writes.get(id) ?? 0) !== n || writing.has(id)) return
    // What is typed but not yet handed over counts as edited: a reload must not take it (second pass R2-1)
    deps.flush()
    const b = state.buffers[id]
    if (!b) return
    sayMissing(tab, b, a)
    const r = onServerRevision(b, a, deps.permissionOf(tab.runtimeId), { outside: tab.outside })
    if (r.action === 'ignore') return
    setBuffer(id, r.buffer)
    if (r.action === 'reload') deps.onReloaded(tab)
  }

  const save = async (id: string, over?: { expect: string } | { create: true }): Promise<boolean> => {
    deps.flush()
    const tab = tabOf(id)
    const buf = state.buffers[id]
    if (!tab || !buf) return true
    if (deciding.has(id)) return false
    // One write per tab at a time: a second one would carry the revision the first is replacing and meet a conflict
    // that is not one. It goes out once the first is answered, against the revision that brought
    if (writing.has(id)) {
      saveAgain.add(id)
      return false
    }
    if (!canSaveServer(buf, deps.linkOf(tab.runtimeId))) return !isServerDirty(buf)
    const sent = buf.content
    const source = deps.source(rootOfServerTab(tab))
    writes.set(id, (writes.get(id) ?? 0) + 1)
    writing.add(id)
    const a = await source.write(tab.rel, applyEol(sent, buf.eol), over ?? { expect: buf.revision as string })
    writing.delete(id)
    const now = state.buffers[id]
    if (!now) return false
    const { buffer, outcome } = afterWrite(now, sent, a)
    setBuffer(id, buffer)
    if (outcome === 'saved') {
      deps.onSaved(tab)
      if (saveAgain.delete(id)) return save(id)
      return true
    }
    // A save asked meanwhile is the choice's to make now (the conflict dialog) or nothing's (a failure)
    saveAgain.delete(id)
    if (a.ok) return true
    // An overwrite of a file deleted on the server meets one made again meanwhile: read once and write over that
    // revision, or say the file cannot be read rather than leave the person guessing
    if (over && 'create' in over && a.failure.code === 'FILE_EXISTS') {
      const r = await source.read(tab.rel)
      if (r.ok) return save(id, { expect: r.value.revision })
      deps.toastError(deps.t('workspace.server.overwrite.unreadable', { detail: deps.describe(r.failure) }))
      return false
    }
    if (outcome === 'failed' && a.failure.code === 'RUNTIME_OUTCOME_UNKNOWN') {
      // It may have been saved, so it is not called a failed save: the file is looked at now, or once the link is back
      // (onLinks). The lost answer itself says nothing of the link, and the read that follows does
      lostSaid.get(id)?.unsay()
      lostSaid.set(id, { unsay: deps.toastLost(deps.t('workspace.server.save.lost')), missing: false })
      void look(id)
      return false
    }
    if (outcome === 'failed') {
      deps.toastError(deps.t('files.save.failed', { detail: deps.describe(a.failure) }))
      return false
    }
    // The file may have changed by this tab's own save, whose answer was lost: then there is nothing to choose. A save
    // asked while it is looked at is in the one that follows
    deciding.add(id)
    if (buffer.lostSave !== undefined && !over) {
      const r = await source.read(tab.rel)
      const b = state.buffers[id]
      if (!b) {
        deciding.delete(id)
        return false
      }
      sayMissing(tab, b, r)
      const found = onServerRevision(b, r, deps.permissionOf(tab.runtimeId), { outside: tab.outside })
      if (b.lostSave !== undefined && found.action === 'mark' && found.buffer.lostSave === undefined) {
        deciding.delete(id)
        setBuffer(id, found.buffer)
        return save(id)
      }
    }
    const choice = await askConflict(id, tab.title).finally(() => deciding.delete(id))
    if (choice === 'overwrite') return save(id, overwriteArgs(a.failure))
    if (choice === 'reload') {
      const r = await source.read(tab.rel)
      if (!r.ok) {
        deps.toastError(deps.t('files.reload.failed', { detail: deps.describe(r.failure) }))
        return false
      }
      setBuffers(bufferAfterRead(state.buffers, id, r, deps.permissionOf(tab.runtimeId), { outside: tab.outside, describe: deps.describe }))
      deps.onReloaded(tab)
      return true
    }
    return false
  }

  return {
    getState: () => state,
    subscribe: (fn) => {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    open: (root, rel, o = {}) => {
      const tab = serverFileTabOf(root, rel, deps.platformOf(root.runtimeId), o.outside === true)
      const open = tabOf(tab.id)
      if (open) return { tab: open, existed: true }
      set({ ...state, tabs: [...state.tabs, tab], buffers: { ...state.buffers, [tab.id]: { ...waitingBuffer(), lock: null } } })
      read(tab)
      return { tab, existed: false }
    },
    restore: (tabs) => {
      const fresh = tabs.filter((t) => !tabOf(t.id))
      if (fresh.length === 0) return
      set({
        ...state,
        tabs: [...state.tabs, ...fresh],
        buffers: { ...state.buffers, ...Object.fromEntries(fresh.map((t) => [t.id, waitingBuffer()])) }
      })
      for (const t of fresh) read(t)
    },
    setContent: (id, content) => {
      const b = state.buffers[id]
      if (b && b.content !== content) setBuffer(id, { ...b, content })
    },
    close: async (id, o = {}) => {
      deps.flush()
      const buf = state.buffers[id]
      if (!o.confirmed && buf && isServerDirty(buf) && !(await deps.confirmClose(tabOf(id)?.title))) return false
      const { [id]: _drop, ...rest } = state.buffers
      set({ ...state, tabs: state.tabs.filter((t) => t.id !== id), buffers: rest })
      saveAgain.delete(id)
      writes.delete(id)
      return true
    },
    closeProject: async (root) => {
      deps.flush()
      const ofProject = (t: ServerFileTab): boolean => t.runtimeId === root.runtimeId && t.projectId === root.projectId
      const unsaved = state.tabs.some((t) => ofProject(t) && state.buffers[t.id] !== undefined && isServerDirty(state.buffers[t.id]))
      if (unsaved && !(await deps.confirmClose(undefined))) return null
      const closed = state.tabs.filter(ofProject).map((t) => t.id)
      if (closed.length === 0) return { closed }
      const buffers = { ...state.buffers }
      for (const id of closed) {
        delete buffers[id]
        saveAgain.delete(id)
        writes.delete(id)
      }
      set({ ...state, tabs: state.tabs.filter((t) => !ofProject(t)), buffers })
      return { closed }
    },
    save: (id, over) => save(id, over),
    retarget: (root, from, to) => {
      // The pending text goes in first: it moves with the buffer
      deps.flush()
      const moved = new Map<string, string>()
      const tabs = state.tabs.map((t) => {
        if (t.runtimeId !== root.runtimeId || t.projectId !== root.projectId) return t
        const rel = rebaseRel(t.rel, from, to)
        if (rel === null) return t
        const next = serverFileTabOf(rootOfServerTab(t), rel, deps.platformOf(t.runtimeId), t.outside)
        moved.set(t.id, next.id)
        return next
      })
      if (moved.size === 0) return moved
      const buffers: Record<string, ServerBuffer> = {}
      for (const [k, v] of Object.entries(state.buffers)) buffers[moved.get(k) ?? k] = v
      for (const [k, said] of [...lostSaid]) {
        const to = moved.get(k)
        if (to === undefined) continue
        lostSaid.delete(k)
        lostSaid.set(to, said)
      }
      // A read or a write still out for the old path stays on the old id: it ends there, its answer finding no buffer
      // to change, and the moved tab is read again by its next poll
      set({ ...state, tabs, buffers })
      return moved
    },
    tabsUnder: (root, rel) =>
      state.tabs.filter((t) => t.runtimeId === root.runtimeId && t.projectId === root.projectId && rebaseRel(t.rel, rel, rel) !== null).map((t) => t.id),
    checkActive: (id) => look(id),
    onLinks: () => {
      // What is typed but not yet handed over goes in first: a lock redraws the editor from this text (R2-1)
      deps.flush()
      // A dropped link locks its Runtime's open tabs as offline, their text kept; its return lifts that lock only
      let next: Record<string, ServerBuffer> | null = null
      const lost: string[] = []
      for (const t of state.tabs) {
        const b: ServerBuffer | undefined = (next ?? state.buffers)[t.id]
        if (!b) continue
        const moved = lockedForLink(b, deps.linkOf(t.runtimeId).down)
        if (moved === b) continue
        next = { ...(next ?? state.buffers), [t.id]: moved }
        if (moved.lock === null && moved.lostSave !== undefined) lost.push(t.id)
      }
      if (next) setBuffers(next)
      readWaitingTabs(false)
      // What the person was told of a save whose answer was lost: it is looked for now, whichever tab is open
      for (const id of lost) void look(id)
    },
    readWaiting: () => readWaitingTabs(true),
    takePaired: (list) => {
      // A lock redraws the editor from this text: what is typed goes in first (R2-1)
      deps.flush()
      const names = list.flatMap((r) => (typeof r.name === 'string' ? [{ runtimeId: r.runtimeId, name: r.name }] : []))
      const tabs = mappedOrSame(state.tabs, (t) => namedNow(t, names))
      if (tabs !== state.tabs) set({ ...state, tabs })
      const permission = new Map(list.map((r) => [r.runtimeId, r.permission]))
      let next: Record<string, ServerBuffer> | null = null
      const regained: ServerFileTab[] = []
      for (const t of state.tabs) {
        const b: ServerBuffer | undefined = state.buffers[t.id]
        if (!b) continue
        const present = permission.has(t.runtimeId)
        const moved = lockedForLink(withPairing(goneFor(b, present), permission.get(t.runtimeId)), deps.linkOf(t.runtimeId).down)
        if (moved === b) continue
        next = { ...(next ?? state.buffers), [t.id]: moved }
        // Paired again: a tab with nothing unsaved (or never read) waits for the server's text (goneFor); typed text stays
        if (b.lock === 'gone' && moved.lock === 'waiting') regained.push(t)
      }
      if (next) setBuffers(next)
      for (const t of regained) read(t)
    }
  }
}

/** The flow's state for a component, redrawn on every change. */
export function useServerFileFlow(flow: ServerFileFlow): FlowState {
  return useSyncExternalStore(flow.subscribe, flow.getState, flow.getState)
}
