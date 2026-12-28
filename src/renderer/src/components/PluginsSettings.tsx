import { useEffect, useMemo, useRef, useState } from 'react'
import type { PluginSource, PluginsCallAnswer } from '../../../core/types'
import type { SettingField } from '../../../core/plugins/settings'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import { confirmModal, confirmModalWithChoices } from '../lib/confirm'
import { declaredAgents } from '../../../core/agents/declared'
import { ChevronDown, Ellipsis, FolderOpen, Info, KeyRound, Package, PackageSearch, Plus, RefreshCw, ScrollText, Search, Settings, Trash2 } from 'lucide-react'
import { Select } from './Select'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { SidebarIcon } from './SidebarIcon'
import { PluginInspector } from './PluginInspector'
import { PluginAccess } from './PluginAccess'
import { CatalogSource, InstallProgress, PluginCatalog } from './PluginCatalog'
import { PluginRailSettings } from './PluginRailSettings'
import { autoUpdateConfirm, autoUpdateLines, cancelRefusal, checkingLabel, configureChanges, configureDoneLine, failureLine, inUseAsk, inUseOf, installFailureLine, keptLine, noticeLines, npmNotice, progressLine, reasonLine, removeBody, removeDoneLines, replacesOf, rolledBackLine, safeModeLine, statusLabel } from './pluginsText'
import { approveInstall, endingSessionsFirst, inUseNotice, installFromCatalog } from './installFlow'
import { createPluginsPoller, filterInstalled, installBlocked, installHolds, keepOnly } from './pluginsList'
import { createProgressPoller } from './pluginsProgress'
import { useFocusBack } from '../lib/focusBack'
import { restoreTarget } from '../lib/dialogFocus'
import { arrowStep } from '../lib/arrowStep'

type Plugin = Record<string, unknown>
type Shown = { fields: SettingField[]; values: Record<string, unknown>; secrets: Record<string, unknown> }
type Draft = Record<string, string | boolean>
type Failure = Extract<PluginsCallAnswer, { ok: false }>

/** How often the list is read while the tab is open: a plugin's status (starting, a crash, failed) has no event yet. */
const LIST_EVERY_MS = 3_000
const LOG_LINES = 200
/** The removal dialog's one choice (PE-D part 3): delete its settings and data too, off by default. */
const DELETE_DATA = 'delete-data'
/** The tab's four tabs (the person, 2026-12-08), in order. */
type Tab = 'installed' | 'catalog' | 'rail' | 'advanced'
const PLUGIN_TABS: readonly Tab[] = ['installed', 'catalog', 'rail', 'advanced']

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const shownOf = (body: Record<string, unknown>): Shown => ({
  fields: Array.isArray(body.fields) ? (body.fields as SettingField[]) : [],
  values: isObject(body.values) ? body.values : {},
  secrets: isObject(body.secrets) ? body.secrets : {}
})
/** A call that threw (main gone, an IPC error) answers like one the Host refused, so every path says why. */
const failed = (e: unknown): PluginsCallAnswer => ({ ok: false, code: 'FAILED', message: e instanceof Error ? e.message : String(e) })
const without = <V,>(o: Record<string, V>, key: string): Record<string, V> => {
  if (!Object.hasOwn(o, key)) return o
  const next = { ...o }
  delete next[key]
  return next
}

/** Settings › Plugins (plugin runtime design slice 2d, spec §30-31), in four tabs since the person chose the B mockup
 *  (2026-12-08): Installed, a row for each plugin with its status, version, switch, Configure and the rest under More
 *  (its permissions and trust level in Inspect), and Add plugin (the catalog, a folder after the trust warning, an npm
 *  package); Catalog; Left rail; Advanced (Safe Mode, kept data, the catalog's check and one's own catalog). Every check
 *  is the Host's: this shows what it answers. `rail` is the left rail's plugin views in their order and which of them it
 *  leaves to its More menu, kept by App; opened from the rail's More menu (`rail.focus`), the tab opens on Left rail. */
export function PluginsSettings({
  rail,
  hasRemote
}: {
  rail: React.ComponentProps<typeof PluginRailSettings> & { focus?: boolean }
  /** A remote computer is paired: the Inspector then says which plugins do not work with a remote project. */
  hasRemote?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>(rail.focus === true ? 'rail' : 'installed')
  /** The Installed tab's search. */
  const [query, setQuery] = useState('')
  /** Add plugin's menu, at its button. */
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null)
  /** The npm package field, shown once Add plugin asks for it, and focused then. */
  const [npmOpen, setNpmOpen] = useState(false)
  const npmInput = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (npmOpen) npmInput.current?.focus()
  }, [npmOpen])
  const [plugins, setPlugins] = useState<Plugin[] | null>(null)
  /** Safe Mode, as the Host's list says (Phase 4). */
  const [safeMode, setSafeMode] = useState(false)
  /** Why, when the Host turned it on after a crash loop (PE-D part 3): the list's fields, worded at render in the
   *  person's language. */
  const [safeModeWhy, setSafeModeWhy] = useState<Record<string, unknown>>({})
  /** The kept data of removed plugins, as the Host's list says (PE-D part 3). */
  const [kept, setKept] = useState<Record<string, unknown>[]>([])
  /** Why the last list could not be read; the list before it stays (review focus 1). */
  const [listFailure, setListFailure] = useState<Failure | null>(null)
  /** The install button's state: a folder being read and shown, or the install itself. */
  const [installing, setInstalling] = useState<'idle' | 'reading' | 'installing'>('idle')
  /** What the install in flight reads from, so the button it came from says what it is doing. */
  const [installingFrom, setInstallingFrom] = useState<'folder' | 'npm'>('folder')
  /** Plugins with a change in flight. */
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  /** The control an install or a change starts from gets the focus back when the tab is idle again: it is turned off
   *  meanwhile, which leaves the focus on nothing (test matrix T17, a plugin installed by keys alone). A removal takes the
   *  row it was pressed in, so the install button has it then. */
  const installButton = useRef<HTMLButtonElement | null>(null)
  const markFocus = useFocusBack(installing === 'idle' && busy.size === 0, () => installButton.current)
  /** A plugin removed here takes its row, and the focus with it: the change is over before the list is read again, so
   *  the removal's button had it back by then. The install button takes it when the plugin leaves the list and the
   *  focus is left on nothing; a list that comes back shorter for another reason (a Host starting again, the CLI) moves
   *  no focus. */
  const removedHere = useRef<Set<string>>(new Set())
  useEffect(() => {
    const ids = new Set((plugins ?? []).map((p) => str(p.id)))
    const gone = [...removedHere.current].filter((id) => !ids.has(id))
    for (const id of gone) removedHere.current.delete(id)
    if (gone.length > 0 && restoreTarget(installButton.current, document.activeElement, document.body)) installButton.current?.focus()
  }, [plugins])
  const [open, setOpen] = useState<Record<string, 'settings' | 'logs' | 'inspect' | 'access'>>({})
  /** Bumped each time a plugin's Inspector opens, so it reads the plugin afresh (Phase 2 remaining). */
  const [inspectNonce, setInspectNonce] = useState(0)
  const [shown, setShown] = useState<Record<string, Shown>>({})
  /** What the person typed, by plugin: kept across the list's refreshes until it is saved (review focus 5). */
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [clears, setClears] = useState<Record<string, ReadonlySet<string>>>({})
  const [logs, setLogs] = useState<Record<string, string[]>>({})
  const [saving, setSaving] = useState<string | null>(null)
  /** An npm package to install, as the person types it (plugins 2e). */
  const [npmSpec, setNpmSpec] = useState('')
  /** Why npm itself could not be had (a blocking network, an altered download), kept under the package row until an
   *  install from npm works (plugins 2e-2; the user's decision 2026-10-13). */
  const [npmProblem, setNpmProblem] = useState<string | null>(null)

  /** What the Host is installing (PE-E part 1), and the last failed install's line for a screen reader's alert. */
  const [progress, setProgress] = useState<Record<string, unknown>[]>([])
  const [alert, setAlert] = useState('')
  /** Changes in flight (installs, saves, enables, removals): the list is not polled meanwhile (2d final review I1). */
  const inFlight = useRef(0)
  const progressPoller = useMemo(
    () => createProgressPoller({ read: () => window.api.plugins.progress().catch(failed), onRecords: setProgress, fast: () => inFlight.current > 0 }),
    []
  )
  useEffect(() => progressPoller.start(), [progressPoller])
  const during = async <R,>(work: () => Promise<R>): Promise<R> => {
    inFlight.current += 1
    // PE-E part 1: the progress is read often from now on, and an alert of an earlier failure is not said again
    setAlert('')
    void progressPoller.now()
    try {
      return await work()
    } finally {
      inFlight.current -= 1
    }
  }
  /** Everything the tab keeps about one plugin: dropped when it goes, or when a new copy of it comes (M3). */
  const forget = (id: string): void => {
    setOpen((o) => without(o, id))
    setShown((s) => without(s, id))
    setDrafts((d) => without(d, id))
    setClears((c) => without(c, id))
    setLogs((l) => without(l, id))
  }
  const poller = useMemo(
    () =>
      createPluginsPoller({
        read: () => window.api.plugins.list().catch(failed),
        onList: (listed, body) => {
          setListFailure(null)
          setPlugins(listed)
          setSafeMode(body.safeMode === true)
          // PE-D part 3: why the Host turned Safe Mode on, and the kept data of removed plugins
          setSafeModeWhy({ safeMode: body.safeMode, safeModeBy: body.safeModeBy, safeModeAt: body.safeModeAt })
          setKept(Array.isArray(body.kept) ? body.kept.filter(isObject) : [])
          // A plugin removed from elsewhere (the CLI) takes its form, typing and log with it (M3).
          const ids = new Set(listed.map((p) => str(p.id)))
          setOpen((o) => keepOnly(o, ids))
          setShown((s) => keepOnly(s, ids))
          setDrafts((d) => keepOnly(d, ids))
          setClears((c) => keepOnly(c, ids))
          setLogs((l) => keepOnly(l, ids))
        },
        onFailure: setListFailure,
        busy: () => inFlight.current > 0,
        everyMs: LIST_EVERY_MS
      }),
    []
  )
  useEffect(() => poller.start(), [poller])
  const reload = (): void => void poller.now()

  const installFolder = async (): Promise<void> => {
    if (installing !== 'idle') return
    const folder = await window.api.system.pickFolder()
    if (folder) await install({ path: folder })
  }
  const installNpm = async (): Promise<void> => {
    if (installing !== 'idle' || npmSpec.trim() === '') return
    if (await install({ npm: npmSpec.trim() })) setNpmSpec('')
  }

  /** Shows what `source` holds and asks, then installs it; says whether it was installed. */
  const install = async (source: PluginSource): Promise<boolean> => {
    markFocus()
    setInstalling('reading')
    setInstallingFrom('path' in source ? 'folder' : 'npm')
    try {
      // In flight like a change: an npm inspect downloads, and the list would wait behind it (2e final review I4).
      const seen = await during(() => window.api.plugins.inspect(source).catch(failed))
      if (!seen.ok) {
        toast.error(failureLine(seen, t, { read: true }))
        setAlert(failureLine(seen, t, { read: true }))
        if (npmNotice(seen)) setNpmProblem(failureLine(seen, t))
        return false
      }
      if ('npm' in source) setNpmProblem(null)
      const id = str(seen.body.id)
      // On an update, what the installed copy was granted (I2).
      const before = plugins?.find((p) => str(p.id) === id)
      // PE-D part 2b: a raised trust level or another publisher first, nothing new checked, and the data choice on going back
      const approved = await approveInstall(seen.body, 'path' in source ? source.path : source, t, before)
      if (!approved) return false
      setInstalling('installing')
      // What was shown is what the Host checks the copy against (design P6), and from npm the version it fetches.
      const name = str(seen.body.displayName) || id
      const r = await during(() =>
        // Provider plugin SDK §8: an update while its agents are in use asks to end their sessions first
        endingSessionsFirst({ title: t('settings.plugins.inUse.updateTitle', { name }), body: t('settings.plugins.inUse.updateBody'), action: 'update' }, t, (ends) =>
          window.api.plugins
            .install({
              ...source,
              grant: approved.grant,
              ...(approved.data !== undefined ? { data: approved.data } : {}),
              // The trust level shown too, so a folder that changed it in between is refused (final review M7)
              // PE-D part 1: and the installed source it showed as changed
              expect: { name: str(seen.body.name), version: str(seen.body.version), ...(str(seen.body.trust) !== '' ? { trust: str(seen.body.trust) } : {}), ...replacesOf(seen.body) },
              ...ends
            })
            .catch(failed)
        )
      )
      if (!r.ok) {
        // PE-E part 1: a person cancelled it, which is no failure; the cancel's own answer said so
        if (r.cancelled === true) return false
        toast.error(installFailureLine(r, t))
        setAlert(installFailureLine(r, t))
        if (npmNotice(r)) setNpmProblem(failureLine(r, t))
        return false
      }
      // A new copy may have a new schema: a form or log of the old one goes (M3).
      forget(id)
      toast.success(t('settings.plugins.installed', { name: str(seen.body.displayName) || id }))
      return true
    } finally {
      setInstalling('idle')
      reload()
    }
  }

  /** One change to one plugin at a time, then the list again. */
  const change = async (id: string, work: () => Promise<PluginsCallAnswer>, done?: (body: Record<string, unknown>) => void): Promise<void> => {
    if (busy.has(id)) return
    markFocus()
    setBusy((s) => new Set(s).add(id))
    try {
      const r = await during(() => work().catch(failed))
      // A person who kept the sessions a change would have ended said no, which is no failure (provider plugin SDK §8)
      if (!r.ok) {
        if (r.cancelled !== true) toast.error(failureLine(r, t))
      } else done?.(r.body)
    } finally {
      setBusy((s) => {
        const next = new Set(s)
        next.delete(id)
        return next
      })
      reload()
    }
  }

  /** PE-D part 2b: the row's update, the catalog card's flow; a new copy may have a new schema, so its form goes (M3). */
  const updateFromRow = async (p: Plugin): Promise<void> => {
    const id = str(p.id)
    const version = typeof p.update === 'object' && p.update !== null ? str((p.update as { version?: unknown }).version) : ''
    if (busy.has(id) || version === '') return
    markFocus()
    setBusy((s) => new Set(s).add(id))
    try {
      if (await during(() => installFromCatalog(id, version, p, t, setAlert))) forget(id)
    } finally {
      setBusy((s) => {
        const next = new Set(s)
        next.delete(id)
        return next
      })
      reload()
    }
  }
  /** PE-D part 2b: auto-update on or off; on for a plugin with code says what that means first (the person's decision 1). */
  const setAutoUpdate = async (p: Plugin, on: boolean): Promise<void> => {
    const id = str(p.id)
    const ask = on ? autoUpdateConfirm(p, t) : null
    if (ask && !(await confirmModal(ask))) return
    await change(id, () => window.api.plugins.autoUpdate(id, on))
  }

  /** PE-E part 1: asks the Host to cancel an install, and says what it answered: cancelled (the install then ends as
   *  cancelled, whoever started it, so its own answer says nothing more), or why not, a late click's refusals as
   *  information in the person's language (final review I4). */
  const cancel = async (id: string): Promise<void> => {
    const name = str(plugins?.find((p) => str(p.id) === id)?.displayName) || id
    const r = await window.api.plugins.cancel(id).catch(failed)
    if (r.ok) toast.info(t('settings.plugins.progress.cancelled', { name }))
    else {
      const said = cancelRefusal(r, name, t)
      if (said.info) toast.info(said.text)
      else toast.error(said.text)
    }
    void progressPoller.now()
  }

  /** Provider plugin SDK §8: turning off a plugin whose agents are in use asks to end their sessions first. */
  const toggle = (p: Plugin, enabled: boolean): Promise<void> => {
    const id = str(p.id)
    if (enabled) return change(id, () => window.api.plugins.setEnabled(id, true))
    const dialog = { title: t('settings.plugins.inUse.disableTitle', { name: str(p.displayName) || id }), body: t('settings.plugins.inUse.disableBody'), action: 'disable' as const }
    return change(id, () => endingSessionsFirst(dialog, t, (ends) => window.api.plugins.setEnabled(id, false, ends)))
  }

  const remove = async (p: Plugin): Promise<void> => {
    const id = str(p.id)
    const name = str(p.displayName) || id
    // Provider plugin SDK §8, the approved mockup: what uses its agents is listed in the dialog that asks, read first, and
    // its agents' registrations and accounts are said to stay. An agent working on a Task makes it wait, asking nothing.
    const got = await window.api.plugins.get(id).catch(failed)
    const use = got.ok ? inUseOf(got.body.agentsInUse) : null
    const ask = use !== null ? inUseAsk(use, 'remove', t) : null
    if (ask !== null && 'wait' in ask) return void toast.error(ask.wait)
    const body = removeBody(
      declaredAgents()
        .agents.filter((a) => a.plugin.id === id)
        .map((a) => a.name),
      t
    )
    // PE-D part 3: its settings and panel data are kept unless the person checks the choice to delete them too
    const answer = await confirmModalWithChoices({
      title: t('settings.plugins.remove.title', { name }),
      body,
      ...(ask !== null ? { notice: inUseNotice(ask.notice) } : {}),
      confirmLabel: ask !== null ? ask.confirmLabel : t('settings.plugins.remove'),
      choices: [{ id: DELETE_DATA, label: t('settings.plugins.remove.deleteData'), hint: t('settings.plugins.remove.deleteDataHint'), defaultChecked: false }]
    })
    if (!answer.ok) return
    const deleteData = answer.checked.includes(DELETE_DATA)
    // The sessions it listed end first; one opened since is asked about again
    const opts = (ends?: { endSessions: true }) => {
      const o = { ...(deleteData ? { deleteData: true } : {}), ...(ask !== null ? { endSessions: true as const } : {}), ...ends }
      return Object.keys(o).length > 0 ? o : undefined
    }
    await change(
      id,
      () => endingSessionsFirst({ title: t('settings.plugins.remove.title', { name }), body, action: 'remove' }, t, (ends) => window.api.plugins.remove(id, opts(ends))),
      (body) => {
        const lines = removeDoneLines(name, body, t).join('\n')
        if (typeof body.warning === 'string') toast.error(lines)
        else toast.success(lines)
        forget(id)
        removedHere.current.add(id)
      }
    )
  }
  /** PE-D part 3: the kept data of a removed plugin, deleted by its id after asking. */
  const deleteKept = async (id: string): Promise<void> => {
    if (!(await confirmModal({ title: t('settings.plugins.kept.deleteTitle', { id }), body: t('settings.plugins.kept.deleteBody'), confirmLabel: t('settings.plugins.kept.delete') }))) return
    await change(
      id,
      // Kept data only: a plugin installed again since the list was read is refused, not removed (final review m9)
      () => window.api.plugins.remove(id, { keptOnly: true }),
      () => toast.success(t('settings.plugins.kept.deleted', { id }))
    )
  }

  const readShown = async (id: string): Promise<void> => {
    const r = await window.api.plugins.settings(id).catch(failed)
    if (!r.ok) {
      toast.error(failureLine(r, t, { read: true }))
      return setOpen((o) => without(o, id))
    }
    setShown((s) => ({ ...s, [id]: shownOf(r.body) }))
  }
  const readLogs = async (id: string): Promise<void> => {
    const r = await window.api.plugins.logs(id, LOG_LINES).catch(failed)
    if (!r.ok) return void toast.error(failureLine(r, t, { read: true }))
    setLogs((l) => ({ ...l, [id]: list(r.body.lines) }))
  }
  const toggleOpen = (id: string, what: 'settings' | 'logs' | 'inspect' | 'access'): void => {
    if (open[id] === what) return setOpen((o) => without(o, id))
    setOpen((o) => ({ ...o, [id]: what }))
    if (what === 'inspect' || what === 'access') return setInspectNonce((n) => n + 1)
    void (what === 'settings' ? readShown(id) : readLogs(id))
  }

  const save = async (id: string): Promise<void> => {
    const view = shown[id]
    const changes = view ? configureChanges(view.fields, view, drafts[id] ?? {}, clears[id] ?? new Set()) : null
    if (!changes || saving !== null) return
    setSaving(id)
    try {
      const r = await during(() => window.api.plugins.configure(id, changes.set, changes.unset).catch(failed))
      // A refusal keeps what was typed, so the person can correct it.
      if (!r.ok) return void toast.error(failureLine(r, t))
      toast.success(configureDoneLine(r.body, t))
      setShown((s) => ({ ...s, [id]: shownOf(r.body) }))
      setDrafts((d) => without(d, id))
      setClears((c) => without(c, id))
    } finally {
      setSaving(null)
      reload()
    }
  }

  const iconOf = (id: string): string | undefined => rail.views.find((v) => v.pluginId === id && v.icon !== undefined)?.icon
  const shownPlugins = plugins === null ? [] : filterInstalled(plugins, query)
  const npmShown = npmOpen || npmSpec !== '' || npmProblem !== null || (installing !== 'idle' && installingFrom === 'npm')
  const safeModeWhyLine = safeMode ? safeModeLine(safeModeWhy, t) : null
  const tabLabel = (id: Tab): string =>
    id === 'installed' ? t('settings.plugins.tab.installed') : id === 'catalog' ? t('settings.plugins.catalog.title') : id === 'rail' ? t('settings.plugins.rail.title') : t('settings.plugins.tab.advanced')

  return (
    <div className="settings-stack plugins-settings">
      <div className="plugins-intro">
        <p className="settings-hint">{t('settings.plugins.intro')}</p>
        {/* The three kinds, and where an extension for every account goes instead, folded under a link (the person,
            2026-12-08: the long text at the top made the page hard to read) */}
        <details className="plugins-kinds"><summary>{t('settings.plugins.kinds')}</summary>
          <p className="settings-hint">{t('settings.plugins.hint')}</p>
          <p className="settings-hint">{t('settings.extensions.pluginsLink')}</p>
        </details>
      </div>
      {/* Phase 4: Safe Mode on says so above every tab, and why when the Host turned it on */}
      {safeMode && <p className="settings-hint is-warning">{t('settings.plugins.safeMode.banner')}</p>}
      {safeModeWhyLine !== null && <p className="settings-hint is-warning">{safeModeWhyLine}</p>}
      {/* The person, 2026-12-08: one thing at a time, in four tabs (ARIA's tabs pattern, the arrows move between them) */}
      <div className="plugins-tabs" role="tablist" aria-label={t('settings.plugins.tabs')}>
        {PLUGIN_TABS.map((id) => (
          <button
            key={id}
            id={`plugins-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={id === tab}
            aria-controls="plugins-tab-panel"
            tabIndex={id === tab ? 0 : -1}
            className={'plugins-tab' + (id === tab ? ' active' : '')}
            onClick={() => setTab(id)}
            onKeyDown={(e) => {
              const to = arrowStep(PLUGIN_TABS, tab, e.key)
              if (to === null) return
              e.preventDefault()
              setTab(to)
              document.getElementById(`plugins-tab-${to}`)?.focus()
            }}
          >
            {tabLabel(id)}
            {id === 'installed' && plugins !== null && <span className="plugins-tab-count">{plugins.length}</span>}
          </button>
        ))}
      </div>
      <div id="plugins-tab-panel" role="tabpanel" aria-labelledby={`plugins-tab-${tab}`} className="plugins-tab-panel">
        {tab === 'installed' && (
          <>
            <div className="plugins-toolbar">
              <label className="plugins-search">
                <Search size={14} aria-hidden="true" />
                <input type="search" aria-label={t('settings.plugins.search')} placeholder={t('settings.plugins.search')} value={query} spellCheck={false} autoComplete="off" onChange={(e) => setQuery(e.target.value)} />
              </label>
              {/* Nothing to install into with no Host, or one that runs no plugins (M5). Its menu: the catalog, a folder
                  after the trust warning, or a package published on npm (plugins 2e) */}
              <button
                ref={installButton}
                className="primary plugins-add"
                aria-haspopup="menu"
                disabled={installing !== 'idle' || installBlocked(listFailure?.code ?? null)}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setAddMenu({ x: r.left, y: r.bottom + 4 })
                }}
              >
                <Plus size={14} aria-hidden="true" />
                {installing === 'installing' && installingFrom === 'folder' ? t('settings.plugins.installing') : t('settings.plugins.add')}
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            </div>
            {/* A plugin published on npm (plugins 2e): the person's npm fetches it, or Astera's own where they have none
                (2e-2), after the same warning. Shown once asked for, and while it holds anything or says why npm failed */}
            {npmShown && (
              <div className="plugins-npm">
                <div className="remote-actions">
                  <input
                    ref={npmInput}
                    className="settings-gen-input remote-actions-grow"
                    aria-label={t('settings.plugins.installNpm')}
                    placeholder={t('settings.plugins.npmPlaceholder')}
                    value={npmSpec}
                    spellCheck={false}
                    autoComplete="off"
                    disabled={installing !== 'idle'}
                    onChange={(e) => setNpmSpec(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void installNpm()
                    }}
                  />
                  <button
                    className="settings-gen-refresh"
                    disabled={installing !== 'idle' || npmSpec.trim() === '' || installBlocked(listFailure?.code ?? null)}
                    onClick={() => void installNpm()}
                  >
                    {installingFrom !== 'npm' || installing === 'idle'
                      ? t('settings.plugins.installNpm')
                      : installing === 'reading'
                        ? t('settings.plugins.fetching')
                        : t('settings.plugins.installing')}
                  </button>
                </div>
                <p className="settings-hint">{t('settings.plugins.npmHint')}</p>
                {npmProblem !== null && <p className="settings-hint is-warning">{npmProblem}</p>}
              </div>
            )}
            {/* Final review I3: a new install's stage and Cancel, which has no row yet */}
            <NewInstalls progress={progress} installed={plugins} onCancel={(id) => void cancel(id)} />
            {listFailure !== null && <p className="settings-hint is-warning">{failureLine(listFailure, t, { read: true })}</p>}
            {plugins !== null && plugins.length === 0 && <p className="settings-hint">{t('settings.plugins.none')}</p>}
            {plugins !== null && plugins.length > 0 && (
              <div className="plugins-table">
                <div className="plugins-table-head" aria-hidden="true">
                  <span />
                  <span>{t('settings.plugins.col.plugin')}</span>
                  <span>{t('settings.plugins.col.status')}</span>
                  <span>{t('settings.plugins.col.version')}</span>
                  <span>{t('settings.plugins.col.on')}</span>
                  <span />
                </div>
                {shownPlugins.length === 0 && <p className="settings-hint plugins-no-match">{t('settings.plugins.noMatch')}</p>}
                {shownPlugins.map((p) => {
                  const id = str(p.id)
                  const view = shown[id]
                  return (
                    <div key={id} className="plugin-entry">
                      <InstalledRow
                        plugin={p}
                        icon={iconOf(id)}
                        // During an install, from the read on, every plugin call waits behind it in the Host, so every row waits
                        // too (2d I1, 2e I4).
                        busy={busy.has(id) || installHolds(installing)}
                        onConfigure={() => toggleOpen(id, 'settings')}
                        onToggle={(enabled) => void toggle(p, enabled)}
                        onStartAgain={() => void change(id, () => window.api.plugins.setEnabled(id, true))}
                        onRemove={() => void remove(p)}
                        onLogs={() => toggleOpen(id, 'logs')}
                        onInspect={() => toggleOpen(id, 'inspect')}
                        // PE-D part 2b: an update from the row, and auto-update for an install from the catalog that is set
                        onUpdate={() => void updateFromRow(p)}
                        onAutoUpdate={(on) => void setAutoUpdate(p, on)}
                        // PE-E part 1: an update or auto-update of it in flight, with Cancel
                        progress={progress.find((r) => str(r.id) === id)}
                        onCancel={() => void cancel(id)}
                        // A plugin with panels: what they were allowed (PE-B part 1)
                        {...(str(p.ui) !== '' ? { onAccess: () => toggleOpen(id, 'access') } : {})}
                      />
                      {open[id] !== undefined && (
                        <div className="plugin-entry-open">
                          {open[id] === 'settings' && view && (
                            <PluginSettingsForm
                              fields={view.fields}
                              values={view.values}
                              secrets={view.secrets}
                              draft={drafts[id] ?? {}}
                              clear={clears[id] ?? new Set()}
                              onDraft={(key, v) => setDrafts((d) => ({ ...d, [id]: { ...(d[id] ?? {}), [key]: v } }))}
                              onClear={(key, on) =>
                                setClears((c) => {
                                  const next = new Set(c[id] ?? [])
                                  if (on) next.add(key)
                                  else next.delete(key)
                                  return { ...c, [id]: next }
                                })
                              }
                              onSave={() => void save(id)}
                              saving={saving === id}
                              changed={configureChanges(view.fields, view, drafts[id] ?? {}, clears[id] ?? new Set()) !== null}
                            />
                          )}
                          {open[id] === 'logs' && <PluginLogs lines={logs[id] ?? null} onRefresh={() => void readLogs(id)} />}
                          {open[id] === 'inspect' && <PluginInspector id={id} nonce={inspectNonce} hasRemote={hasRemote} />}
                          {open[id] === 'access' && <PluginAccess id={id} name={str(p.displayName) || id} nonce={inspectNonce} />}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            {addMenu !== null && (
              <ContextMenu
                x={addMenu.x}
                y={addMenu.y}
                items={[
                  { label: t('settings.plugins.add.catalog'), icon: <PackageSearch size={14} />, onSelect: () => setTab('catalog') },
                  { label: t('settings.plugins.installFolder'), icon: <FolderOpen size={14} />, onSelect: () => void installFolder() },
                  { label: t('settings.plugins.add.npm'), icon: <Package size={14} />, onSelect: () => setNpmOpen(true) }
                ]}
                onClose={() => setAddMenu(null)}
              />
            )}
          </>
        )}
        {tab === 'catalog' && <PluginCatalog installed={plugins} onChanged={reload} progress={progress} onCancel={(id) => void cancel(id)} during={during} onFailed={setAlert} iconOf={iconOf} />}
        {/* The person, 2026-12-08: which plugins show a button on the left rail, and in what order */}
        {tab === 'rail' && <PluginRailSettings views={rail.views} hidden={rail.hidden} onToggle={rail.onToggle} onMove={rail.onMove} />}
        {tab === 'advanced' && (
          <>
            {/* Phase 4: Safe Mode */}
            <section className="plugins-box">
              <div className="plugins-box-line">
                <div className="plugins-box-text">
                  <h3 className="settings-subhead">{t('settings.plugins.safeMode.title')}</h3>
                  <p className="settings-hint">{t('settings.plugins.safeMode.hint')}</p>
                </div>
                <button
                  className="settings-gen-refresh"
                  disabled={installBlocked(listFailure?.code ?? null)}
                  onClick={() =>
                    void window.api.plugins
                      .safeMode(!safeMode)
                      .catch(failed)
                      .then((r) => {
                        if (!r.ok) toast.error(failureLine(r, t))
                        reload()
                      })
                  }
                >
                  {safeMode ? t('settings.plugins.safeMode.turnOff') : t('settings.plugins.safeMode.turnOn')}
                </button>
              </div>
            </section>
            {/* PE-D part 3: what removed plugins left */}
            <section className="plugins-box">
              <KeptDataList kept={kept} busy={installHolds(installing)} onDelete={(id) => void deleteKept(id)} />
            </section>
            {/* PE-D part 2a and PE-C: the automatic catalog check, and one's own catalog */}
            <CatalogSource />
          </>
        )}
      </div>
      <ProgressAnnouncer progress={progress} alert={alert} />
    </div>
  )
}

/** Installs of plugins with no row yet (final review I3): a new install from a folder, npm or a package file, or one the
 *  CLI started, with its stage and Cancel under the install buttons. An installed plugin's update shows on its row. */
export function NewInstalls({ progress, installed, onCancel }: { progress: Record<string, unknown>[]; installed: Plugin[] | null; onCancel: (id: string) => void }): React.JSX.Element | null {
  const rows = new Set((installed ?? []).map((p) => str(p.id)))
  const fresh = progress.filter((r) => !rows.has(str(r.id)))
  if (fresh.length === 0) return null
  return (
    <div className="plugin-new-installs">
      {fresh.map((r) => (
        <InstallProgress key={str(r.id)} record={r} named onCancel={() => onCancel(str(r.id))} />
      ))}
    </div>
  )
}

/** What a screen reader hears of installs (PE-E part 1): each stage once, politely (a download's bytes are left out, so
 *  the text changes only with the stage), and a failed install at once. Both regions stay in the page so a change of
 *  their text is announced. */
export function ProgressAnnouncer({ progress, alert }: { progress: Record<string, unknown>[]; alert: string }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <>
      <p className="sr-only" aria-live="polite">
        {progress.map((r) => `${str(r.id)}: ${progressLine(r, t, { bytes: false })}`).join('. ')}
      </p>
      <p className="sr-only" role="alert">
        {alert}
      </p>
    </>
  )
}

/** What a row's More menu holds (the person, 2026-12-08): Logs, Inspect, Access for a plugin with panels, auto-update on
 *  or off for an install from the catalog that is set (PE-D part 2b), and Remove apart. Configure has its own button. */
export function installedMenu(
  plugin: Record<string, unknown>,
  h: { onLogs: () => void; onRemove: () => void; onInspect?: () => void; onAccess?: () => void; onAutoUpdate?: (on: boolean) => void },
  t: ReturnType<typeof useI18n>['t']
): MenuItem[] {
  const auto = plugin.autoUpdate
  return [
    { label: t('settings.plugins.logs'), icon: <ScrollText size={14} />, onSelect: h.onLogs },
    ...(h.onInspect ? [{ label: t('settings.plugins.inspect'), icon: <Info size={14} />, onSelect: h.onInspect }] : []),
    ...(h.onAccess ? [{ label: t('settings.plugins.access'), icon: <KeyRound size={14} />, onSelect: h.onAccess }] : []),
    ...(typeof auto === 'boolean' && h.onAutoUpdate
      ? [
          {
            label: auto ? t('settings.plugins.autoUpdate.turnOff') : t('settings.plugins.autoUpdate.turnOn'),
            title: t('settings.plugins.autoUpdate.hint'),
            icon: <RefreshCw size={14} />,
            onSelect: () => h.onAutoUpdate?.(!auto)
          }
        ]
      : []),
    'separator',
    { label: t('settings.plugins.remove'), icon: <Trash2 size={14} />, danger: true, onSelect: h.onRemove }
  ]
}

/** One installed plugin on the Installed tab (the person, 2026-12-08, the B mockup): its rail icon, name and description,
 *  status, version, the switch that enables it, Configure, and More (installedMenu). Under it, only what needs the
 *  person: an update, Start again, a revoked or rolled back version, why it does not run, an install in flight. */
export function InstalledRow({
  plugin,
  icon,
  busy,
  onConfigure,
  onToggle,
  onStartAgain,
  onRemove,
  onLogs,
  onInspect,
  onAccess,
  onUpdate,
  onAutoUpdate,
  progress,
  onCancel
}: {
  plugin: Record<string, unknown>
  /** The icon its sidebar view names (plugin rail icons); absent, the puzzle. */
  icon?: string
  /** A change to it, or an install, is in flight: its controls wait, Logs too, since a read would wait behind it. */
  busy: boolean
  onConfigure: () => void
  onToggle: (enabled: boolean) => void
  /** A failed plugin stays failed until it is enabled again (design P11). */
  onStartAgain: () => void
  onRemove: () => void
  onLogs: () => void
  /** Opens the Plugin Inspector (Phase 2 remaining); absent: not in the menu. */
  onInspect?: () => void
  /** Opens what its panels were allowed (PE-B part 1); absent: not in the menu. */
  onAccess?: () => void
  /** PE-D part 2b: installs the update the row offers; absent, or with no update: no button. */
  onUpdate?: () => void
  /** PE-D part 2b: turns auto-update on or off, from the menu of a row that can have it. */
  onAutoUpdate?: (on: boolean) => void
  /** PE-E part 1: the Host's record of an install of this plugin in flight (an update, an auto-update), and its Cancel. */
  progress?: Record<string, unknown>
  onCancel?: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const id = str(plugin.id)
  const name = str(plugin.displayName) || id
  const status = str(plugin.status)
  const description = str(plugin.description)
  const reason = str(plugin.reason)
  const dev = plugin.dev === true
  const source = (typeof plugin.source === 'object' && plugin.source !== null ? plugin.source : {}) as { kind?: unknown; path?: unknown }
  const devFolder = dev && source.kind === 'folder' ? str(source.path) : ''
  const checking = checkingLabel(plugin, t)
  const rolledBack = rolledBackLine(plugin, t)
  const revoked = typeof plugin.revoked === 'string' ? plugin.revoked : null
  const updateTo = onUpdate && typeof plugin.update === 'object' && plugin.update !== null ? str((plugin.update as { version?: unknown }).version) : ''
  // PE-J: its catalog says it is no longer maintained; the reason is among the notices
  const deprecated = isObject(plugin.deprecated) && typeof plugin.deprecated.reason === 'string'
  // PE-D part 2a: an update, what to install instead of a revoked version, a revocation of a copy from elsewhere
  const notices = [...noticeLines(plugin, t), ...autoUpdateLines(plugin, t)]
  const failed = status === 'failed'
  const notes = devFolder !== '' || revoked !== null || rolledBack !== null || notices.length > 0 || reason !== '' || (progress !== undefined && onCancel !== undefined) || updateTo !== '' || failed
  return (
    <div className="plugin-row">
      <div className="plugin-row-main">
        <span className="plugin-tile" aria-hidden="true">
          <SidebarIcon name={icon} size={16} />
        </span>
        <div className="plugin-row-text">
          <div className="plugin-row-name">
            <span className="plugin-name">{name}</span>
            {/* PE-B part 3: an install astera plugins dev made */}
            {dev && <span className="plugin-trust plugin-dev">{t('settings.plugins.dev')}</span>}
            {deprecated && <span className="plugin-trust is-deprecated">{t('settings.plugins.catalog.deprecatedBadge')}</span>}
          </div>
          {description !== '' && (
            <span className="plugin-row-desc" title={description}>
              {description}
            </span>
          )}
        </div>
        <span className="plugin-row-status">
          <span className={`plugin-status is-${status}`}>{statusLabel(status, t)}</span>
          {/* PE-D part 1: a new copy under its check, beside its status */}
          {checking !== null && <span className="plugin-status is-checking">{checking}</span>}
        </span>
        <span className="plugin-row-version">{str(plugin.version)}</span>
        <input
          type="checkbox"
          role="switch"
          className="plugin-switch"
          aria-label={t('settings.plugins.switch', { name })}
          checked={plugin.enabled === true}
          disabled={busy}
          onChange={(e) => onToggle(e.target.checked)}
        />
        <span className="plugin-row-actions">
          <button className="plugin-icon-btn" aria-label={t('settings.plugins.configureOf', { name })} title={t('settings.plugins.configure')} disabled={busy} onClick={onConfigure}>
            <Settings size={15} aria-hidden="true" />
          </button>
          <button
            className="plugin-icon-btn"
            aria-label={t('settings.plugins.moreOf', { name })}
            title={t('settings.plugins.moreOf', { name })}
            aria-haspopup="menu"
            disabled={busy}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setMenu({ x: r.right, y: r.bottom + 4 })
            }}
          >
            <Ellipsis size={15} aria-hidden="true" />
          </button>
        </span>
      </div>
      {notes && (
        <div className="plugin-row-notes">
          {devFolder !== '' && <span className="settings-hint">{t('settings.plugins.devFrom', { path: devFolder })}</span>}
          {/* Phase 4: a version the catalog revoked */}
          {revoked !== null && <span className="settings-hint is-warning">{t('settings.plugins.catalog.revoked', { reason: revoked })}</span>}
          {rolledBack !== null && <span className="settings-hint is-warning">{rolledBack}</span>}
          {notices.map((l) => (
            <span key={l.text} className={`settings-hint${l.warning ? ' is-warning' : ''}`}>
              {l.text}
            </span>
          ))}
          {progress && onCancel && <InstallProgress record={progress} onCancel={onCancel} />}
          {reason !== '' && <span className={`settings-hint${failed || status === 'incompatible' ? ' is-warning' : ''}`}>{reasonLine(reason, t)}</span>}
          {(updateTo !== '' || failed) && (
            <div className="remote-actions">
              {updateTo !== '' && (
                <button className="settings-gen-refresh" disabled={busy} onClick={onUpdate}>
                  {t('settings.plugins.updateTo', { version: updateTo })}
                </button>
              )}
              {failed && (
                <button className="settings-gen-refresh" disabled={busy} onClick={onStartAgain}>
                  {t('settings.plugins.startAgain')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {/* Right aligned under its button: the menu flips back inside the window when it would leave it */}
      {menu !== null && <ContextMenu x={menu.x - 200} y={menu.y} items={installedMenu(plugin, { onLogs, onRemove, onInspect, onAccess, onAutoUpdate }, t)} onClose={() => setMenu(null)} />}
    </div>
  )
}

/** The form spec §24 asks Astera to make from a plugin's settings schema. A secret is never shown (§23): its box is
 *  empty, says whether one is set, and is cleared only by its own checkbox. */
export function PluginSettingsForm({
  fields,
  values,
  secrets,
  draft,
  clear,
  onDraft,
  onClear,
  onSave,
  saving,
  changed
}: {
  fields: readonly SettingField[]
  values: Record<string, unknown>
  secrets: Record<string, unknown>
  /** What the person typed; a field not in it shows what is stored. */
  draft: Draft
  clear: ReadonlySet<string>
  onDraft: (key: string, value: string | boolean) => void
  onClear: (key: string, on: boolean) => void
  onSave: () => void
  saving: boolean
  changed: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  if (fields.length === 0) return <p className="settings-hint">{t('settings.plugins.form.none')}</p>
  const textOf = (f: SettingField): string =>
    typeof draft[f.key] === 'string' ? (draft[f.key] as string) : values[f.key] === undefined ? '' : String(values[f.key])
  const defaultLine = (f: SettingField): string => (f.default === undefined ? '' : t('settings.plugins.form.default', { value: String(f.default) }))
  return (
    // Held while it saves: a save restarts a running plugin, and what is typed meanwhile would go with its answer
    // (2d final review M2).
    <fieldset className="plugin-form" disabled={saving}>
      {fields.map((f) => {
        const label = (
          <span className="plugin-field-label">
            {f.title ?? f.key}
            {f.required && <span className="plugin-required">{t('settings.plugins.form.required')}</span>}
          </span>
        )
        const set = secrets[f.key] === 'set'
        return (
          <div key={f.key} className="plugin-field">
            {f.type === 'boolean' ? (
              <label className="check-small">
                <input
                  type="checkbox"
                  checked={typeof draft[f.key] === 'boolean' ? (draft[f.key] as boolean) : values[f.key] === true}
                  onChange={(e) => onDraft(f.key, e.target.checked)}
                />
                {label}
              </label>
            ) : (
              label
            )}
            {f.description !== undefined && <span className="settings-hint">{f.description}</span>}
            {f.secret ? (
              <div className="remote-actions">
                <input
                  type="password"
                  className="settings-gen-input remote-actions-grow"
                  aria-label={f.title ?? f.key}
                  value={typeof draft[f.key] === 'string' ? (draft[f.key] as string) : ''}
                  placeholder={set ? t('settings.plugins.form.secretPlaceholder') : t('settings.plugins.form.secretPlaceholderNew')}
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={clear.has(f.key)}
                  onChange={(e) => onDraft(f.key, e.target.value)}
                />
                <span className="settings-hint">{set ? t('settings.plugins.form.secretSet') : t('settings.plugins.form.secretUnset')}</span>
                {set && (
                  <label className="check-small">
                    <input type="checkbox" checked={clear.has(f.key)} onChange={(e) => onClear(f.key, e.target.checked)} />
                    <span>{t('settings.plugins.form.clear')}</span>
                  </label>
                )}
              </div>
            ) : f.enum ? (
              <Select
                className="settings-gen-select"
                ariaLabel={f.title ?? f.key}
                value={textOf(f)}
                onChange={(v) => onDraft(f.key, v)}
                items={[
                  { value: '', label: f.default === undefined ? t('settings.plugins.form.notSet') : defaultLine(f) },
                  ...f.enum.map((v) => ({ value: String(v), label: String(v) }))
                ]}
              />
            ) : f.type !== 'boolean' ? (
              <input
                type="text"
                className="settings-gen-input"
                aria-label={f.title ?? f.key}
                inputMode={f.type === 'string' ? undefined : 'decimal'}
                value={textOf(f)}
                placeholder={defaultLine(f)}
                spellCheck={false}
                onChange={(e) => onDraft(f.key, e.target.value)}
              />
            ) : null}
          </div>
        )
      })}
      <div className="remote-actions is-end">
        <button className="primary" disabled={!changed || saving} onClick={onSave}>
          {t('settings.plugins.form.save')}
        </button>
      </div>
    </fieldset>
  )
}

/** The kept data of removed plugins (PE-D part 3), each with Delete, on the Advanced tab: says so when there is none. */
export function KeptDataList({ kept, busy, onDelete }: { kept: Record<string, unknown>[]; busy: boolean; onDelete: (id: string) => void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <>
      <h3 className="settings-subhead">{t('settings.plugins.kept.title')}</h3>
      {kept.length === 0 && <p className="settings-hint">{t('settings.plugins.kept.none')}</p>}
      {kept.map((k) => (
        <div key={str(k.id)} className="remote-actions">
          <span className="settings-hint remote-actions-grow">{keptLine(k, t)}</span>
          <button className="ghost danger" disabled={busy} onClick={() => onDelete(str(k.id))}>
            {t('settings.plugins.kept.delete')}
          </button>
        </div>
      ))}
    </>
  )
}

/** The tail of a plugin's log, its secrets already redacted by the Host (design P13). */
export function PluginLogs({ lines, onRefresh }: { lines: string[] | null; onRefresh: () => void }): React.JSX.Element {
  const { t } = useI18n()
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [lines])
  return (
    <div className="plugin-logs">
      <div className="remote-actions is-end">
        <button className="settings-gen-refresh" onClick={onRefresh}>
          {t('settings.plugins.logs.refresh')}
        </button>
      </div>
      {lines !== null && (lines.length === 0 ? <p className="settings-hint">{t('settings.plugins.logs.none')}</p> : <pre ref={box} className="plugin-log">{lines.join('\n')}</pre>)}
    </div>
  )
}
