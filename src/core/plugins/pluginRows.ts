// The Host's plugin list as panels need it, read the same way in main (which prepares a panel) and in the renderer
// (which lists the commands and keeps the tabs): which plugins are installed, which can show a panel now, and why not.
// node: no imports, the renderer imports this.
import { INVISIBLE, contributionKey, statusTextProblem, type ContributionKey, type PluginContributions } from './manifest'
import { pluginThemeOf, pluginThemeProblem, type PluginTheme, type PluginThemeDecl } from './pluginThemes'
import { isSidebarIcon, type SidebarIconName } from './sidebarIcons'
import { agentDeclarationsOf } from './agentDeclarations'
import { reorder } from '../reorder'

/** One installed plugin as the Host lists it, the fields a panel needs. */
export interface PluginRow {
  id: string
  enabled: boolean
  status: string
  ui?: string
  dir: string
  /** What the person granted. */
  permissions: string[]
  /** The name the plugin shows people; absent when its manifest gives none. */
  displayName?: string
  /** When this copy was installed: a later one is a reinstall (`plugins dev`, the CLI), whose old pages are stale. */
  installedAt?: number
  /** Which install this is: an update keeps it, a removal and install again does not (final review I2). */
  installId?: string
  contributes?: PluginContributions
  /** trusted, restricted-ui or declarative: a trusted plugin has Host code, which a panel's `host.*` reaches. */
  trust?: string
  /** What the catalog says about it (PE-D part 2a), as keys the Settings dot remembers having shown: `update:<id>@<v>`,
   *  `revoked:<id>@<installed>`, `catalogRevoked:<id>@<installed>`, `autoUpdated:<id>@<to>` (PE-D part 2b), and
   *  `deprecated:<id>` (PE-J). Absent when there is nothing. */
  notices?: string[]
  /** What its Host code set in its status bar items, by item id (batch C design §1a); absent when nothing. */
  statusText?: Record<string, string>
  /** The capabilities its manifest names (`job-source`, `agent-tool`, ...); absent when none. */
  capabilities?: string[]
}

/** The notice keys of one row of the Host's list (PE-D part 2a). */
function noticesOf(o: Record<string, unknown>): string[] {
  const id = String(o.id)
  const installed = typeof o.version === 'string' ? o.version : ''
  const update = isRecord(o.update) && typeof o.update.version === 'string' ? o.update.version : null
  return [
    ...(update !== null ? [`update:${id}@${update}`] : []),
    ...(typeof o.revoked === 'string' ? [`revoked:${id}@${installed}`] : []),
    ...(typeof o.catalogRevoked === 'string' ? [`catalogRevoked:${id}@${installed}`] : []),
    // PE-D part 2b: what auto-update installed, once per version
    ...(isRecord(o.autoUpdated) && typeof o.autoUpdated.to === 'string' ? [`autoUpdated:${id}@${o.autoUpdated.to}`] : []),
    // PE-J final review I1: the catalog no longer maintains it, said once
    ...(isRecord(o.deprecated) && typeof o.deprecated.reason === 'string' ? [`deprecated:${id}`] : [])
  ]
}

const isText = (v: unknown): v is string => typeof v === 'string'
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** The items of a listed contribution whose named fields are all text, each copied with those fields only. */
const itemsOf = <K extends string>(v: unknown, fields: readonly K[]): Record<K, string>[] =>
  Array.isArray(v)
    ? v.filter((x): x is Record<string, unknown> => isRecord(x) && fields.every((f) => isText(x[f]))).map((x) => Object.fromEntries(fields.map((f) => [f, x[f]])) as Record<K, string>)
    : []

/** A listed row's contributions, their shape checked again here (final review M7): a list that is not one and an item
 *  whose fields are not text are dropped, so nothing malformed reaches an effect or a render; a theme's colours are
 *  checked again where it is used (pluginThemesOf). Undefined when panels and commands are not lists. */
function contributionsOf(v: unknown): PluginContributions | undefined {
  if (!isRecord(v) || !Array.isArray(v.panels) || !Array.isArray(v.commands)) return undefined
  const panels = itemsOf(v.panels, ['id', 'title'] as const).map((p, i) => {
    const raw = (v.panels as Record<string, unknown>[]).filter((x) => isRecord(x) && isText(x.id) && isText(x.title))[i]?.fileTypes
    return Array.isArray(raw) ? { ...p, fileTypes: raw.filter(isText) } : p
  })
  const out: PluginContributions = { commands: itemsOf(v.commands, ['id', 'title', 'panel'] as const), panels }
  // Plugin rail icons: an icon name kept only when Astera draws it
  const sidebar = itemsOf(v.sidebar, ['id', 'title', 'panel'] as const).map((s, i) => {
    const icon = (v.sidebar as Record<string, unknown>[]).filter((x) => isRecord(x) && isText(x.id) && isText(x.title) && isText(x.panel))[i]?.icon
    return isSidebarIcon(icon) ? { ...s, icon } : s
  })
  if (sidebar.length > 0) out.sidebar = sidebar
  const statusBar = itemsOf(v.statusBar, ['id', 'text', 'command'] as const)
  if (statusBar.length > 0) out.statusBar = statusBar
  const themes = Array.isArray(v.themes)
    ? v.themes
        .filter((t): t is Record<string, unknown> => isRecord(t) && isText(t.id) && isText(t.title) && isText(t.base) && isRecord(t.colors))
        .map((t) => ({ id: t.id as string, title: t.title as string, base: t.base as PluginThemeDecl['base'], colors: { ...(t.colors as PluginThemeDecl['colors']) } }))
    : []
  if (themes.length > 0) out.themes = themes
  // Provider plugin SDK: declared agents, each held to its rules again; one Astera has built in since is kept, as a list
  // puts it to sleep (core/agents/declared.ts)
  const agents = agentDeclarationsOf(v.agents, [], { keepBuiltIn: true })
  if (agents.length > 0) out.agents = agents
  return out
}

/** Whether the Host's `plugins-list` answer says Safe Mode is on: every plugin hidden, none removed. A panel tells the
 *  two apart by this, as the rows alone are the same empty list for both. */
export function inSafeMode(body: unknown): boolean {
  return typeof body === 'object' && body !== null && (body as { safeMode?: unknown }).safeMode === true
}

/** The rows of the Host's `plugins-list` answer a panel needs; a malformed row is left out. */
export function pluginRowsOf(body: unknown): PluginRow[] {
  // Safe Mode (Phase 4): nothing of a plugin draws, so no row reaches a panel, a sidebar view, a status item or a theme
  if (inSafeMode(body)) return []
  const list = typeof body === 'object' && body !== null ? (body as { plugins?: unknown }).plugins : undefined
  if (!Array.isArray(list)) return []
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const rows: PluginRow[] = []
  for (const r of list) {
    if (typeof r !== 'object' || r === null) continue
    const o = r as Record<string, unknown>
    if (typeof o.id !== 'string' || typeof o.dir !== 'string' || typeof o.status !== 'string') continue
    const c = contributionsOf(o.contributes)
    const notices = noticesOf(o)
    const statusText = statusTextsOf(o.statusText)
    const capabilities = strings(o.capabilities)
    rows.push({
      id: o.id,
      enabled: o.enabled === true,
      status: o.status,
      dir: o.dir,
      permissions: strings(o.permissions),
      ...(typeof o.ui === 'string' ? { ui: o.ui } : {}),
      ...(typeof o.displayName === 'string' ? { displayName: o.displayName } : {}),
      ...(typeof o.installedAt === 'number' ? { installedAt: o.installedAt } : {}),
      ...(typeof o.installId === 'string' ? { installId: o.installId } : {}),
      ...(typeof o.trust === 'string' ? { trust: o.trust } : {}),
      ...(c ? { contributes: c } : {}),
      ...(notices.length > 0 ? { notices } : {}),
      ...(statusText ? { statusText } : {}),
      ...(capabilities.length > 0 ? { capabilities } : {})
    })
  }
  return rows
}

/** The status texts a row carries, each held to the manifest text's rules (batch C design §1a); undefined when none is
 *  left. */
function statusTextsOf(v: unknown): Record<string, string> | undefined {
  if (!isRecord(v)) return undefined
  const out: Record<string, string> = {}
  for (const [k, t] of Object.entries(v)) if (typeof t === 'string' && t !== '' && statusTextProblem(t) === null) out[k] = t
  return Object.keys(out).length > 0 ? out : undefined
}

/** Why a panel was not shown, as the renderer words it: the Host could not list plugins, the plugin is not installed,
 *  turned off, not ready, has no page, does not contribute that panel, its id reads as an address, the request named
 *  no plugin and panel, or Safe Mode hides every plugin. */
export type PanelRefusalCode = 'host' | 'missing' | 'disabled' | 'notReady' | 'noUi' | 'noPanel' | 'address' | 'invalid' | 'safeMode'

/** Why a plugin cannot show a panel now, or null; `reason` is main's English for logs. */
export function unusablePlugin(pluginId: string, p: PluginRow | undefined): { code: PanelRefusalCode; reason: string } | null {
  if (!p) return { code: 'missing', reason: `no plugin ${pluginId} is installed` }
  if (!p.enabled) return { code: 'disabled', reason: `${pluginId} is disabled` }
  if (p.status !== 'ready' && p.status !== 'running') return { code: 'notReady', reason: `${pluginId} is ${p.status}` }
  if (p.ui === undefined) return { code: 'noUi', reason: `${pluginId} has no ui page` }
  return null
}

/** A contributed command the palette lists: running it opens its panel. */
export interface PanelCommand {
  key: ContributionKey
  pluginId: string
  panelId: string
  /** The command's title, as the palette lists it. */
  title: string
  /** The title of the panel it opens, which that panel's tab shows. */
  panelTitle: string
  /** The plugin's display name, or its id when it has none. */
  pluginName: string
}

/** The name a plugin is shown by: its display name, or its id when it has none or its display name holds a character
 *  that could make it read as another plugin's. */
export const shownName = (p: PluginRow): string => (p.displayName !== undefined && !INVISIBLE.test(p.displayName) ? p.displayName : p.id)

/** The panels "Open in <panel>" offers for a file (PE-B part 1): of plugins that can show a panel now and hold
 *  files.read, the panels whose fileTypes list the file's extension. */
export function panelsForFile(rows: readonly PluginRow[], path: string): { pluginId: string; panelId: string; panelTitle: string; pluginName: string }[] {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return []
  const ext = name.slice(dot + 1).toLowerCase()
  return rows.flatMap((p) =>
    unusablePlugin(p.id, p) !== null || !p.contributes || !p.permissions.includes('files.read')
      ? []
      : p.contributes.panels
          .filter((x) => (x.fileTypes ?? []).includes(ext))
          .map((x) => ({ pluginId: p.id, panelId: x.id, panelTitle: x.title, pluginName: shownName(p) }))
  )
}

/** The commands of the plugins that can show a panel now, in the Host's order; a command whose panel is not
 *  contributed is left out. */
export function panelCommands(rows: readonly PluginRow[]): PanelCommand[] {
  return rows.flatMap((p) => {
    if (unusablePlugin(p.id, p) !== null || !p.contributes) return []
    const panels = new Map(p.contributes.panels.map((x) => [x.id, x.title]))
    return p.contributes.commands.flatMap((c) => {
      const panelTitle = panels.get(c.panel)
      return panelTitle === undefined
        ? []
        : [{ key: contributionKey(p.id, c.id), pluginId: p.id, panelId: c.panel, title: c.title, panelTitle, pluginName: shownName(p) }]
    })
  })
}

/** An installed plugin's panel, whether or not the plugin can show it now; null when the plugin is not installed or no
 *  longer contributes it. */
export function panelInfo(rows: readonly PluginRow[], pluginId: string, panelId: string): { title: string; pluginName: string } | null {
  const p = rows.find((r) => r.id === pluginId)
  const panel = p?.contributes?.panels.find((x) => x.id === panelId)
  return p && panel ? { title: panel.title, pluginName: shownName(p) } : null
}

/** The themes the plugins offer now (Phase 2 remaining): an enabled, ready plugin granted themes.register, each theme
 *  checked again by the theme rules, since what reaches a CSS variable must be a colour whatever a Host listed. */
export function pluginThemesOf(rows: readonly PluginRow[]): PluginTheme[] {
  return rows.flatMap((p) => {
    // A theme is data the app applies itself: a trusted plugin's process starting, stopped or failed does not take it
    // away; turned off or incompatible does (final review M6)
    if (!p.enabled || p.status === 'incompatible' || p.status === 'disabled' || !p.permissions.includes('themes.register')) return []
    return (p.contributes?.themes ?? []).filter((d) => pluginThemeProblem(d) === null).map((d) => pluginThemeOf(p.id, shownName(p), d))
  })
}

/** A plugin's sidebar view the rail offers a button for (Phase 2 remaining). */
export interface SidebarViewEntry {
  key: ContributionKey
  pluginId: string
  viewId: string
  /** The contributed panel it shows: the same guest a panel tab draws. */
  panelId: string
  title: string
  pluginName: string
  /** The icon the view names, one Astera draws (plugin rail icons); absent, the rail draws the puzzle. */
  icon?: SidebarIconName
}

/** The sidebar views of the plugins that can show a panel now and were granted panels.register, in the Host's order; a
 *  view whose panel is not contributed is left out. */
export function sidebarViewsOf(rows: readonly PluginRow[]): SidebarViewEntry[] {
  return rows.flatMap((p) => {
    if (unusablePlugin(p.id, p) !== null || !p.contributes || !p.permissions.includes('panels.register')) return []
    const panels = new Set(p.contributes.panels.map((x) => x.id))
    return (p.contributes.sidebar ?? [])
      .filter((v) => panels.has(v.panel))
      .map((v) => ({ key: contributionKey(p.id, v.id), pluginId: p.id, viewId: v.id, panelId: v.panel, title: v.title, pluginName: shownName(p), ...(v.icon ? { icon: v.icon } : {}) }))
  })
}

/** Which sidebar views the rail draws and which go to its More menu (the person, 2026-12-08): the views not hidden, in
 *  order, as many as `capacity` places hold; when any is hidden or does not fit, the More button takes one of those
 *  places, and the menu lists what did not fit, then the hidden ones. `capacity` is Infinity before the rail is measured. */
export function railViews(views: readonly SidebarViewEntry[], hidden: readonly string[], capacity: number): { rail: SidebarViewEntry[]; more: SidebarViewEntry[] } {
  const shown = views.filter((v) => !hidden.includes(v.key))
  const away = views.filter((v) => hidden.includes(v.key))
  if (away.length === 0 && shown.length <= capacity) return { rail: [...shown], more: [] }
  const slots = Math.max(0, capacity - 1)
  return { rail: shown.slice(0, slots), more: [...shown.slice(slots), ...away] }
}

/** The sidebar views in the order the person dragged them to (the person, 2026-12-08): those `order` names, in its
 *  order, then the others as given (a plugin installed since comes last). An ordered key whose view is gone is passed over. */
export function orderedViews<V extends { key: string }>(views: readonly V[], order: readonly string[]): V[] {
  const at = new Map(order.map((k, i) => [k, i]))
  const named = views.filter((v) => at.has(v.key)).sort((a, b) => (at.get(a.key) ?? 0) - (at.get(b.key) ?? 0))
  return [...named, ...views.filter((v) => !at.has(v.key))]
}

/** The order to store after a view is dragged: the view at `from` in front of `insertBefore`, both counted in
 *  orderedViews(views, order), every view then named, and a stored key whose view is gone kept after them, so a plugin
 *  removed and installed again keeps a place. */
export function movedOrder(views: readonly { key: string }[], order: readonly string[], from: number, insertBefore: number): string[] {
  const shown = orderedViews(views, order).map((v) => v.key)
  return [...reorder(shown, from, insertBefore), ...order.filter((k) => !shown.includes(k))]
}

/** The icon a plugin's panel tab wears (plugin rail icons): that of the sidebar view showing the panel, else the plugin's
 *  first sidebar icon; undefined, the tab draws the puzzle. */
export function panelIconOf(rows: readonly PluginRow[], pluginId: string, panelId: string): SidebarIconName | undefined {
  const sidebar = rows.find((p) => p.id === pluginId)?.contributes?.sidebar ?? []
  return sidebar.find((v) => v.panel === panelId && v.icon)?.icon ?? sidebar.find((v) => v.icon)?.icon
}

/** At most this many plugin items share the status bar, so plugins never crowd out Astera's own. */
export const STATUS_ITEMS_MAX = 6

/** A plugin's status item (Phase 2 remaining): its text, and the command clicking it runs. */
export interface StatusItemEntry {
  key: ContributionKey
  text: string
  pluginName: string
  command: PanelCommand
}

/** The status items of the plugins that can run their commands now and were granted commands.register, in plugin id
 *  order, at most STATUS_ITEMS_MAX; an item whose command the palette would not list is left out. */
export function statusItemsOf(rows: readonly PluginRow[], live?: ReadonlyMap<string, string>): StatusItemEntry[] {
  const commands = new Map(panelCommands(rows).map((c) => [c.key, c]))
  return [...rows]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .flatMap((p) => {
      if (!p.permissions.includes('commands.register')) return []
      return (p.contributes?.statusBar ?? []).flatMap((item) => {
        const command = commands.get(contributionKey(p.id, item.command))
        if (!command) return []
        const key = contributionKey(p.id, item.id)
        // What Host code set (batch C design §1a): a change heard since the list was read, else the list's; an empty live
        // text, or one the manifest's rules refuse, shows the manifest's
        const said = live?.get(key)
        const text = said !== undefined ? (said !== '' && statusTextProblem(said) === null ? said : item.text) : (p.statusText?.[item.id] ?? item.text)
        return [{ key, text, pluginName: shownName(p), command }]
      })
    })
    .slice(0, STATUS_ITEMS_MAX)
}
