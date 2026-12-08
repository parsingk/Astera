// The plugin catalog in Settings, Plugins (Phase 4, spec M3): where the catalog is and when its index was read, each
// plugin with the newest version this Astera runs and the one installed, its trust level, publisher, license, source and
// report address, and install or update through the same approval as any install. No download count or rating is
// shown: none is measured. The Host fetches, verifies and installs; this only shows and asks.
import { Check, Copy, RefreshCw, X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { CATALOG_CATEGORIES, compareVersions } from '../../../core/plugins/catalog'
import { useI18n } from '../i18n/I18nProvider'
import { arrowStep } from '../lib/arrowStep'
import { backdropProps } from '../lib/backdrop'
import { useDialogFocus } from '../lib/dialogFocus'
import { toast } from '../lib/toast'
import { Select } from './Select'
import { SidebarIcon } from './SidebarIcon'
import { changelogOf, failureLine, permissionLabel, progressLine, trustClass, trustLabel, unusableLine } from './pluginsText'
import { installFromCatalog } from './installFlow'

type Row = Record<string, unknown>
type Translate = (key: MessageKey, params?: MessageParams) => string
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)

/** What the catalog's filter row finds (PE-E part 1, spec §6.1 Discover). */
export interface CatalogFilter {
  query: string
  category: string
  source: 'all' | 'official' | 'community'
  trust: '' | 'trusted' | 'restricted-ui' | 'declarative'
  /** `runs`: only what this Astera can install or has installed; `all` adds what needs a newer Astera or another platform. */
  shows: 'runs' | 'all'
}

export const DEFAULT_CATALOG_FILTER: CatalogFilter = { query: '', category: '', source: 'all', trust: '', shows: 'runs' }

/** Whether a catalog row says its plugin is no longer maintained (PE-J). */
const isDeprecated = (p: Row): boolean => isRow(p.deprecated) && str(p.deprecated.reason) !== ''

/** The filter that finds a deprecated plugin's replacement (PE-J): its id, with every other filter cleared and whatever
 *  this Astera runs or not, so the replacement shows even when it needs a newer Astera. */
export const replacementFilter = (id: string): CatalogFilter => ({ query: id, category: '', source: 'all', trust: '', shows: 'all' })

/** How many plugins a page of the catalog shows (the person, 2026-12-08). */
export const CATALOG_PAGE_SIZE = 10

/** A page of `rows`: the rows it shows, the page kept in range, the number of pages (one, empty, for no rows), and which
 *  rows it shows counted from 1. */
export function catalogPage<T>(rows: readonly T[], page: number): { rows: T[]; page: number; pages: number; from: number; to: number; total: number } {
  const pages = Math.max(1, Math.ceil(rows.length / CATALOG_PAGE_SIZE))
  const at = Math.min(Math.max(0, Math.floor(page)), pages - 1)
  const shown = rows.slice(at * CATALOG_PAGE_SIZE, (at + 1) * CATALOG_PAGE_SIZE)
  return { rows: shown, page: at, pages, from: shown.length === 0 ? 0 : at * CATALOG_PAGE_SIZE + 1, to: at * CATALOG_PAGE_SIZE + shown.length, total: rows.length }
}

/** Whether the tab reads the catalog on its own as it opens (the person, 2026-12-08): the Host holds no verified index
 *  yet, or one past its date. Opening the tab is the person's asking; setting a catalog alone still reaches nothing. */
export const needsFirstRead = (catalog: Row | null): boolean => catalog !== null && (typeof catalog.sequence !== 'number' || catalog.expired === true)

/** Whether a press on a card opens its plugin's dialog (the person, 2026-12-08): anywhere on it but a control of its own,
 *  its Install and its replacement link; its name, the button a keyboard reaches, opens it. */
export function cardPressOpens(target: { closest: (selectors: string) => { classList: { contains: (name: string) => boolean } } | null }): boolean {
  const control = target.closest('button, a, input, select, textarea')
  return control === null || control.classList.contains('plugin-catalog-open')
}

/** What a card and its plugin's dialog both say of a catalog entry: its name, versions, whether it can be installed or
 *  updated here, the notices a person must see before choosing, and a deprecated one's replacement. */
function entryShown(p: Row, plugins: readonly Row[], expired: boolean, t: Translate) {
  const id = str(p.id)
  const latest = isRow(p.latest) ? p.latest : null
  const installed = isRow(p.installed) ? p.installed : null
  // An update only to a newer version: a newer one installed by hand is not offered an older one (final review m14)
  const newer = latest !== null && installed !== null && compareVersions(str(installed.version), str(latest.version)) > 0
  const canInstall = latest !== null && !expired && (installed === null || compareVersions(str(latest.version), str(installed.version)) > 0)
  const newestUsable = changelogOf(p).find((v) => v.revoked === undefined)
  const whyNot = newestUsable ? unusableLine(newestUsable, t) : null
  // PE-J: no longer maintained, why, and the plugin that replaces it by its name in this catalog (else its id)
  const deprecated = isRow(p.deprecated) && str(p.deprecated.reason) !== '' ? p.deprecated : null
  const replacement = deprecated ? str(deprecated.replacement) : ''
  const replacementName = replacement !== '' ? str(plugins.find((x) => str(x.id) === replacement)?.name) || replacement : ''
  const versions = `${installed ? t('settings.plugins.catalog.installedVersion', { version: str(installed.version) }) : ''}${installed && latest ? ' · ' : ''}${
    latest ? t('settings.plugins.catalog.latest', { version: str(latest.version) }) : t('settings.plugins.catalog.noVersion')
  }`
  // What the person must see before choosing, a line each ahead of the description: no longer maintained, why there is no
  // version for this Astera (final review I2, from its newest version not revoked), a revoked install (an install from
  // elsewhere gets the softer warning its row gives, PE-D part 2a) and the newer version to install instead
  const notices: { text: string; warning: boolean }[] = [
    ...(deprecated ? [{ text: t('settings.plugins.deprecated', { reason: str(deprecated.reason) }), warning: true }] : []),
    ...(!latest && whyNot !== null ? [{ text: whyNot, warning: true }] : []),
    ...(typeof p.installedRevoked === 'string' ? [{ text: t('settings.plugins.catalog.revoked', { reason: p.installedRevoked }), warning: true }] : []),
    ...(typeof p.installedCatalogRevoked === 'string' ? [{ text: t('settings.plugins.catalogRevoked', { reason: p.installedCatalogRevoked }), warning: true }] : []),
    ...(typeof p.installedRevoked === 'string' && canInstall && latest && installed ? [{ text: t('settings.plugins.replacement', { version: str(latest.version) }), warning: false }] : [])
  ]
  return { id, name: str(p.name) || id, latest, installed, newer, canInstall, deprecated, replacement, replacementName, versions, notices }
}

/** The plugins `f` finds: the query over id, name, publisher, description and tags, case folded, then the category,
 *  source, trust level and what runs here; the official ones first (the person, 2026-12-08), then the others, and a
 *  deprecated one after both (PE-J), each group in its given order. */
export function filterCatalog<T extends Row>(plugins: readonly T[], f: CatalogFilter): T[] {
  const q = f.query.trim().toLowerCase()
  const found = plugins.filter(
    (p) =>
      (f.category === '' || p.category === f.category) &&
      (f.source === 'all' || (f.source === 'official') === (p.official === true)) &&
      (f.trust === '' || trustClass(p.trustLevel) === f.trust) &&
      (f.shows === 'all' || isRow(p.latest) || isRow(p.installed)) &&
      (q === '' || [p.id, p.name, p.publisher, p.publisherName, p.description, ...strings(p.tags)].some((v) => str(v).toLowerCase().includes(q)))
  )
  const live = found.filter((p) => !isDeprecated(p))
  return [...live.filter((p) => p.official === true), ...live.filter((p) => p.official !== true), ...found.filter(isDeprecated)]
}

export function PluginCatalogView({
  catalog,
  filter,
  busy,
  onFilter,
  progress,
  onCancel,
  onRefresh,
  onInstall,
  iconOf,
  failure,
  onRetry
}: {
  /** The Host's `plugins-catalog` answer; null while it is read. */
  catalog: Row | null
  /** Why the catalog could not be read (no Host, no answer); absent while it is being read. */
  failure?: string
  onRetry?: () => void
  filter: CatalogFilter
  /** The plugin an install is under way for, or `refresh`, or null. */
  busy: string | null
  onFilter: (f: CatalogFilter) => void
  /** The Host's records of what is being installed (PE-E part 1). */
  progress: Row[]
  /** Asks the Host to cancel the install of a plugin; what it answers is what the tab says. */
  onCancel: (id: string) => void
  onRefresh: () => void
  onInstall: (id: string, version: string) => void
  /** The rail icon of an installed plugin (plugin rail icons); absent, or none, the card draws the puzzle. */
  iconOf?: (id: string) => string | undefined
}): React.JSX.Element {
  const { t } = useI18n()
  const [page, setPage] = useState(0)
  /** The plugin whose dialog is open, by id, so it shows the catalog as it is read again (the person, 2026-12-08). */
  const [openId, setOpenId] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  // Another page from its top: the list has no scroll of its own since the tab took the whole page (the person,
  // 2026-12-08), so the page scrolls back to it; the first page as the tab opens moves nothing
  const pageShown = useRef(page)
  useEffect(() => {
    if (pageShown.current === page) return
    pageShown.current = page
    list.current?.scrollIntoView({ block: 'start' })
  }, [page])
  // Not read: why, and a way to read it again, never a reading line that never ends (final review I5)
  if (catalog === null && failure !== undefined)
    return (
      <div className="plugin-catalog">
        <p className="settings-hint is-warning">{failure}</p>
        <div className="remote-actions">
          <button className="settings-gen-refresh" onClick={onRetry}>
            {t('settings.plugins.catalog.retry')}
          </button>
        </div>
      </div>
    )
  // The list area keeps its place while the catalog is read, and says so with the app's spinner: it shows a beat late as
  // the tab opens (the person, 2026-12-08)
  if (catalog === null)
    return (
      <div className="plugin-catalog">
        <div className="plugin-catalog-list is-empty">
          <Reading text={t('settings.plugins.catalog.reading')} />
        </div>
      </div>
    )
  // PE-C: the official catalog is the source when none is set; one's own replaces it until the person goes back
  const official = catalog.official === true
  const unavailableRows = (Array.isArray(catalog.unavailable) ? catalog.unavailable : []).filter(isRow)
  const unavailable = unavailableRows.length
  const plugins = (Array.isArray(catalog.plugins) ? catalog.plugins : []).filter(isRow)
  const shown = filterCatalog(plugins, filter)
  const expired = catalog.expired === true
  const read = typeof catalog.fetchedAt === 'number' ? new Date(catalog.fetchedAt).toLocaleString() : null
  // A new filter starts from its first page
  const filterTo = (f: CatalogFilter): void => {
    setPage(0)
    onFilter(f)
  }
  const set = (change: Partial<CatalogFilter>): void => filterTo({ ...filter, ...change })
  const current = catalogPage(shown, page)
  const notRead = typeof catalog.sequence !== 'number' && plugins.length === 0
  const opened = openId === null ? undefined : plugins.find((p) => str(p.id) === openId)
  return (
    <div className="plugin-catalog">
      {/* Which catalog, and Refresh; its index's address, number, read time and expiry are not shown (the person,
          2026-12-08), a plugin's details naming the index it was verified in. One's own catalog and the automatic check
          are set on the Advanced tab */}
      <div className="plugins-box plugin-catalog-head">
        <div className="plugins-box-text">
          <strong className="plugin-catalog-official">{official ? t('settings.plugins.catalog.official') : str(catalog.url)}</strong>
        </div>
        {/* The refresh icon, its name on hover and for a screen reader; it turns while the catalog is read again (the
            person, 2026-12-08) */}
        <button
          className="plugin-icon-btn"
          aria-label={busy === 'refresh' ? t('settings.plugins.catalog.refreshing') : t('settings.plugins.catalog.refresh')}
          title={busy === 'refresh' ? t('settings.plugins.catalog.refreshing') : t('settings.plugins.catalog.refresh')}
          disabled={busy !== null}
          onClick={onRefresh}
        >
          <RefreshCw size={14} className={busy === 'refresh' ? 'plugin-catalog-refreshing' : undefined} />
        </button>
      </div>
      {expired && <p className="settings-hint is-warning">{t('settings.plugins.catalog.expired')}</p>}
      {typeof catalog.problem === 'string' && <p className="settings-hint is-warning">{t('settings.plugins.catalog.problem', { problem: catalog.problem })}</p>}
      {unavailable > 0 && <p className="settings-hint">{t('settings.plugins.catalog.unavailable', { count: unavailable })}</p>}
      <div className="settings-row plugin-catalog-filter">
        <input className="settings-gen-input" placeholder={t('settings.plugins.catalog.search')} aria-label={t('settings.plugins.catalog.search')} value={filter.query} onChange={(e) => set({ query: e.target.value })} />
        <Select
          ariaLabel={t('settings.plugins.catalog.category')}
          value={filter.category}
          onChange={(category) => set({ category })}
          items={[{ value: '', label: t('settings.plugins.catalog.allCategories') }, ...CATALOG_CATEGORIES.map((c) => ({ value: c, label: t(`settings.plugins.catalog.category.${c}` as MessageKey) }))]}
        />
        {/* PE-E part 1 (spec §6.1): by source, trust level, and what runs on this Astera */}
        <Select
          ariaLabel={t('settings.plugins.catalog.origin')}
          value={filter.source}
          onChange={(source) => set({ source: source as CatalogFilter['source'] })}
          items={[
            { value: 'all', label: t('settings.plugins.catalog.origin.all') },
            { value: 'official', label: t('settings.plugins.catalog.origin.official') },
            { value: 'community', label: t('settings.plugins.catalog.origin.community') }
          ]}
        />
        <Select
          ariaLabel={t('settings.plugins.catalog.trust')}
          value={filter.trust}
          onChange={(trust) => set({ trust: trust as CatalogFilter['trust'] })}
          items={[
            { value: '', label: t('settings.plugins.catalog.trust.all') },
            ...(['trusted', 'restricted-ui', 'declarative'] as const).map((v) => ({ value: v, label: trustLabel(v, t) }))
          ]}
        />
        <Select
          ariaLabel={t('settings.plugins.catalog.shows')}
          value={filter.shows}
          onChange={(shows) => set({ shows: shows as CatalogFilter['shows'] })}
          items={[
            { value: 'runs', label: t('settings.plugins.catalog.shows.runs') },
            { value: 'all', label: t('settings.plugins.catalog.shows.all') }
          ]}
        />
      </div>
      {/* The person, 2026-12-08: the plugins in a list area of its own, a page of 10 at a time */}
      <div ref={list} className={current.rows.length === 0 ? 'plugin-catalog-list is-empty' : 'plugin-catalog-list'}>
        {/* An index not read yet is being read as the tab opens (needsFirstRead); one that is still not read says so */}
        {notRead && (busy === 'refresh' ? <Reading text={t('settings.plugins.catalog.refreshing')} /> : <p className="settings-hint">{t('settings.plugins.catalog.notRead')}</p>)}
        {/* PE-E part 1: an official catalog with nothing in it yet says so, not that nothing matched; an index never read
            is not known to be empty, and the head says it was not read */}
        {shown.length === 0 && (typeof catalog.sequence === 'number' || plugins.length > 0) && (
          <p className="settings-hint">{official && plugins.length === 0 && unavailable === 0 ? t('settings.plugins.catalog.officialEmpty') : t('settings.plugins.catalog.empty')}</p>
        )}
        {current.rows.map((p) => {
          const { id, name, latest, installed, canInstall, replacement, replacementName, versions, notices } = entryShown(p, plugins, expired, t)
          const doing = progress.find((r) => str(r.id) === id)
          // The body holds two lines: the description has those the notices and the replacement leave, and shows whole in
          // the plugin's dialog
          const lines = notices.length + (replacement !== '' ? 1 : 0)
          const descClass = lines === 0 ? 'plugin-catalog-desc' : lines === 1 ? 'plugin-catalog-desc is-one-line' : 'plugin-catalog-desc is-folded'
          return (
            // Pressed anywhere but its Install and replacement link, the card opens its plugin's dialog (the person,
            // 2026-12-08); the focus goes to its name first, so it comes back there as the dialog closes
            <div
              key={id}
              className="plugin-catalog-card"
              onClick={(e) => {
                if (!(e.target instanceof Element) || !cardPressOpens(e.target)) return
                e.currentTarget.querySelector<HTMLElement>('.plugin-catalog-open')?.focus({ preventScroll: true })
                setOpenId(id)
              }}
            >
              {/* Its own rail icon once installed, else the one its catalog entry names (the person, 2026-12-08) */}
              <div className="plugin-catalog-title">
                <span className="plugin-tile" aria-hidden="true">
                  <SidebarIcon name={iconOf?.(id) ?? (str(p.icon) || undefined)} size={16} />
                </span>
                <button className="plugin-catalog-open" aria-haspopup="dialog">
                  <strong title={name}>{name}</strong>
                </button>
              </div>
              <CatalogBadges entry={p} />
              <div className="plugin-catalog-body">
                {/* PE-E part 1: what the install is doing, and Cancel until it is being placed */}
                {doing && <InstallProgress record={doing} onCancel={() => onCancel(id)} />}
                {notices.map((n) => (
                  <p key={n.text} className={n.warning ? 'settings-hint is-warning plugin-catalog-notice' : 'settings-hint plugin-catalog-notice'} title={n.text}>
                    {n.text}
                  </p>
                ))}
                {/* PE-J: the plugin that replaces a deprecated one, found in this catalog, under its notice */}
                {replacement !== '' && (
                  <button className="plugin-catalog-replacement" title={t('settings.plugins.catalog.showReplacement', { name: replacementName })} onClick={() => filterTo(replacementFilter(replacement))}>
                    {t('settings.plugins.catalog.showReplacement', { name: replacementName })}
                  </button>
                )}
                {str(p.description) !== '' && (
                  <p className={descClass} title={str(p.description)}>
                    {str(p.description)}
                  </p>
                )}
              </div>
              <div className="plugin-catalog-foot">
                <span className="plugin-catalog-versions" title={versions}>
                  {versions}
                </span>
                {canInstall && latest && <InstallButton id={id} version={str(latest.version)} update={installed !== null} busy={busy} onInstall={onInstall} />}
              </div>
            </div>
          )
        })}
        {/* PE-E part 1: under "all", what this Astera cannot use, with why and no install. Such a row names no category,
            source or trust level, so it shows only while none is chosen, and when the search matches its id */}
        {filter.shows === 'all' &&
          current.page === current.pages - 1 &&
          filter.category === '' &&
          filter.source === 'all' &&
          filter.trust === '' &&
          unavailableRows
            .filter((u) => str(u.id).toLowerCase().includes(filter.query.trim().toLowerCase()))
            .map((u) => (
            <p key={`${str(u.id)}@${str(u.version)}`} className="settings-hint plugin-catalog-unavailable">
              {t('settings.plugins.catalog.unavailableRow', { id: str(u.version) !== '' ? `${str(u.id)} ${str(u.version)}` : str(u.id), reason: str(u.reason) })}
            </p>
          ))}
      </div>
      {current.pages > 1 && (
        <div className="settings-row plugin-catalog-pages">
          <button className="ghost" disabled={current.page === 0} onClick={() => setPage(current.page - 1)}>
            {t('settings.plugins.catalog.previousPage')}
          </button>
          <span className="plugin-catalog-range">{t('settings.plugins.catalog.pageRange', { from: current.from, to: current.to, total: current.total })}</span>
          <button className="ghost" disabled={current.page === current.pages - 1} onClick={() => setPage(current.page + 1)}>
            {t('settings.plugins.catalog.nextPage')}
          </button>
        </div>
      )}
      {/* Drawn apart from the cards, so a press in it never reaches the card that opened it */}
      {opened && (
        <CatalogPluginDialog
          entry={opened}
          plugins={plugins}
          expired={expired}
          sequence={typeof catalog.sequence === 'number' ? catalog.sequence : null}
          verifiedAt={read}
          busy={busy}
          progress={progress.find((r) => str(r.id) === openId)}
          iconOf={iconOf}
          onInstall={onInstall}
          onCancel={onCancel}
          onShowReplacement={(id) => {
            setOpenId(null)
            filterTo(replacementFilter(id))
          }}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  )
}

/** That the catalog is being read, with the app's spinner (the person, 2026-12-08). */
function Reading({ text }: { text: string }): React.JSX.Element {
  return (
    <p className="settings-hint plugin-catalog-reading" role="status">
      <span className="loading-spinner small" aria-hidden="true" />
      {text}
    </p>
  )
}

/** A catalog plugin's badges, on its card and in its dialog: official, no longer maintained (PE-J), and its trust level. */
function CatalogBadges({ entry }: { entry: Row }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="plugin-catalog-badges">
      {entry.official === true && <span className="plugin-trust is-official">{t('settings.plugins.catalog.officialBadge')}</span>}
      {isDeprecated(entry) && <span className="plugin-trust is-deprecated">{t('settings.plugins.catalog.deprecatedBadge')}</span>}
      <span className={`plugin-trust is-${str(entry.trustLevel) === 'restricted-ui' || str(entry.trustLevel) === 'declarative' ? str(entry.trustLevel) : 'trusted'}`}>{trustLabel(entry.trustLevel, t)}</span>
    </div>
  )
}

/** Install, or Update to a newer version, through the approval every install has; waiting while any install runs. */
function InstallButton({ id, version, update, busy, onInstall }: { id: string; version: string; update: boolean; busy: string | null; onInstall: (id: string, version: string) => void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <button className={update ? 'settings-gen-refresh' : 'primary'} disabled={busy !== null} onClick={() => onInstall(id, version)}>
      {busy === id ? t('settings.plugins.installing') : update ? t('settings.plugins.catalog.update', { version }) : t('settings.plugins.catalog.install')}
    </button>
  )
}

/** The tabs of a plugin's dialog (the person chose the C mockup, 2026-12-08). */
type DetailTab = 'overview' | 'permissions' | 'verification' | 'changelog'

/** A sha256 shortened to its first and last 8 characters, whole on hover and in what Copy takes. */
const shortSha = (sha: string): string => (sha.length > 16 ? `${sha.slice(0, 8)}…${sha.slice(-8)}` : sha)

/**
 * A catalog plugin in a dialog, as its card opens it (the person, 2026-12-08): its icon and name, its badges, the notices
 * in full, its description, versions and Install, then what a person judges it by (PE-E part 1, spec §6.1 Details) in
 * tabs: who publishes it and where its source is, the permissions it asks for, what it was verified by and what it runs
 * on, and its changelog. A tab with nothing in it is left out. Drawn in Settings, it keeps the keyboard while open: Tab
 * goes round in it, the arrows move between its tabs, Escape closes it, and the focus goes back to the card's name.
 */
export function CatalogPluginDialog({
  entry,
  plugins,
  expired,
  sequence,
  verifiedAt,
  busy,
  progress,
  iconOf,
  onInstall,
  onCancel,
  onShowReplacement,
  onClose
}: {
  entry: Row
  /** The catalog's plugins, to name a deprecated one's replacement. */
  plugins: readonly Row[]
  expired: boolean
  /** The signed index the catalog was verified in, and when. */
  sequence: number | null
  verifiedAt: string | null
  busy: string | null
  /** The Host's record of this plugin's install, while one is under way. */
  progress?: Row
  iconOf?: (id: string) => string | undefined
  onInstall: (id: string, version: string) => void
  onCancel: (id: string) => void
  /** Closes the dialog and finds the plugin that replaces a deprecated one. */
  onShowReplacement: (id: string) => void
  onClose: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const box = useRef<HTMLDivElement>(null)
  const heading = useId()
  // The focus goes to the dialog itself as it opens (found on screen: on Close, a press with the mouse ringed it)
  useDialogFocus(box, true, { first: () => null, onClose })
  const { id, name, latest, installed, newer, canInstall, replacement, replacementName, versions, notices } = entryShown(entry, plugins, expired, t)
  const fresh = strings(entry.newPermissions)
  const publisherName = str(entry.publisherName)
  const permissions = latest ? strings(latest.permissions) : []
  const changelog = changelogOf(entry)
  const platforms = latest && Array.isArray(latest.platforms) ? latest.platforms.filter(isRow).map((x) => `${str(x.os)}/${str(x.arch)}`) : []
  const sha = latest ? str(latest.sha256) : ''
  const range = latest ? str(latest.asteraRange) : ''
  const api = latest ? str(latest.apiVersion) : ''
  const verified = sequence !== null && verifiedAt !== null
  const tabs: { which: DetailTab; count?: number }[] = [
    { which: 'overview' },
    ...(permissions.length > 0 ? [{ which: 'permissions' as const, count: permissions.length }] : []),
    ...(verified || sha !== '' || range !== '' || api !== '' ? [{ which: 'verification' as const }] : []),
    ...(changelog.length > 0 ? [{ which: 'changelog' as const, count: changelog.length }] : [])
  ]
  const [tab, setTab] = useState<DetailTab>('overview')
  const tabsId = useId()
  const tabLabel = (which: DetailTab): string =>
    which === 'overview'
      ? t('settings.plugins.catalog.tab.overview')
      : which === 'permissions'
        ? t('settings.plugins.catalog.tab.permissions')
        : which === 'verification'
          ? t('settings.plugins.catalog.tab.verification')
          : t('settings.plugins.catalog.changelog')
  // Every tab's panel is drawn, the others hidden, so the dialog keeps the height of its tallest (styles.css)
  const panel = (which: DetailTab, body: React.ReactNode): React.JSX.Element | null =>
    tabs.some((x) => x.which === which) ? (
      <div id={`${tabsId}-panel-${which}`} role="tabpanel" aria-labelledby={`${tabsId}-tab-${which}`} hidden={tab !== which}>
        {body}
      </div>
    ) : null
  return (
    <div className="modal-backdrop" {...backdropProps(onClose)}>
      <div ref={box} className="modal plugin-catalog-dialog" role="dialog" aria-modal="true" aria-labelledby={heading} tabIndex={-1}>
        <div className="plugin-catalog-dialog-head">
          <span className="plugin-tile" aria-hidden="true">
            <SidebarIcon name={iconOf?.(id) ?? (str(entry.icon) || undefined)} size={20} />
          </span>
          <h2 id={heading}>{name}</h2>
          <button className="plugin-icon-btn" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <CatalogBadges entry={entry} />
        {progress && <InstallProgress record={progress} onCancel={() => onCancel(id)} />}
        {notices.map((n) => (
          <p key={n.text} className={n.warning ? 'settings-hint is-warning' : 'settings-hint'}>
            {n.text}
          </p>
        ))}
        {replacement !== '' && (
          <button className="plugin-catalog-replacement" onClick={() => onShowReplacement(replacement)}>
            {t('settings.plugins.catalog.showReplacement', { name: replacementName })}
          </button>
        )}
        {str(entry.description) !== '' && <p className="plugin-catalog-dialog-desc">{str(entry.description)}</p>}
        <div className="plugin-catalog-foot">
          <span className="plugin-catalog-versions">{versions}</span>
          {canInstall && latest && <InstallButton id={id} version={str(latest.version)} update={installed !== null} busy={busy} onInstall={onInstall} />}
        </div>
        {/* ARIA's tabs pattern, as Settings › Plugins draws its own: the arrows move between the tabs */}
        <div className="plugins-tabs" role="tablist" aria-label={t('settings.plugins.catalog.detailTabs')}>
          {tabs.map(({ which, count }) => (
            <button
              key={which}
              id={`${tabsId}-tab-${which}`}
              type="button"
              role="tab"
              aria-selected={which === tab}
              aria-controls={`${tabsId}-panel-${which}`}
              tabIndex={which === tab ? 0 : -1}
              className={'plugins-tab' + (which === tab ? ' active' : '')}
              onClick={() => setTab(which)}
              onKeyDown={(e) => {
                const to = arrowStep(
                  tabs.map((x) => x.which),
                  tab,
                  e.key
                )
                if (to === null) return
                e.preventDefault()
                setTab(to)
                document.getElementById(`${tabsId}-tab-${to}`)?.focus()
              }}
            >
              {tabLabel(which)}
              {count !== undefined && <span className="plugins-tab-count">{count}</span>}
            </button>
          ))}
        </div>
        <div className="plugin-catalog-dialog-panels">
          {panel(
            'overview',
            <>
              <dl className="plugin-catalog-fields">
                <dt>{t('settings.plugins.catalog.field.publisher')}</dt>
                <dd>
                  {publisherName !== '' ? (
                    <>
                      {publisherName} <span className="plugin-catalog-dim">({str(entry.publisher)})</span>
                    </>
                  ) : (
                    str(entry.publisher)
                  )}
                </dd>
                {str(entry.license) !== '' && (
                  <>
                    <dt>{t('settings.plugins.catalog.field.license')}</dt>
                    <dd>{str(entry.license)}</dd>
                  </>
                )}
                <dt>{t('settings.plugins.catalog.field.id')}</dt>
                <dd>
                  <span className="plugin-catalog-id">{id}</span>
                </dd>
                {str(entry.sourceUrl) !== '' && <Address label={t('settings.plugins.catalog.field.source')} url={str(entry.sourceUrl)} />}
                {str(entry.issuesUrl) !== '' && <Address label={t('settings.plugins.catalog.field.report')} url={str(entry.issuesUrl)} />}
                {str(entry.docsUrl) !== '' && <Address label={t('settings.plugins.catalog.field.docs')} url={str(entry.docsUrl)} />}
              </dl>
              {newer && <p className="settings-hint">{t('settings.plugins.catalog.newerInstalled')}</p>}
              {/* PE-D part 2b: going back to an older version of an install from this catalog, through the same approval */}
              {installed && !expired && strings(entry.older).length > 0 && <GoBack versions={strings(entry.older)} disabled={busy !== null} onGoBack={(v) => onInstall(id, v)} />}
            </>
          )}
          {panel(
            'permissions',
            <>
              {fresh.length > 0 && <p className="settings-hint">{t('settings.plugins.catalog.newPermissions', { list: fresh.map((x) => permissionLabel(x, t)).join(', ') })}</p>}
              <ul className="plugin-catalog-perms">
                {permissions.map((x) => (
                  <li key={x} className={fresh.includes(x) ? 'plugin-catalog-perm is-new' : 'plugin-catalog-perm'}>
                    {permissionLabel(x, t)}
                  </li>
                ))}
              </ul>
            </>
          )}
          {panel(
            'verification',
            <dl className="plugin-catalog-fields">
              {verified && (
                <>
                  <dt>{t('settings.plugins.catalog.field.signature')}</dt>
                  <dd>
                    <span className="plugin-catalog-signed">
                      <Check size={13} aria-hidden="true" />
                      {t('settings.plugins.catalog.signedIndex', { sequence, when: verifiedAt })}
                    </span>
                  </dd>
                </>
              )}
              {sha !== '' && (
                <>
                  <dt>{t('settings.plugins.catalog.field.package')}</dt>
                  <dd>
                    <span className="plugin-catalog-value plugin-catalog-sha" title={sha}>{`sha256 ${shortSha(sha)}`}</span>
                    <CopyButton text={sha} name={t('settings.plugins.catalog.field.package')} />
                  </dd>
                </>
              )}
              {range !== '' && (
                <>
                  <dt>{t('settings.plugins.catalog.field.runsOn')}</dt>
                  <dd>{`Astera ${range} · ${platforms.length > 0 ? platforms.join(', ') : t('settings.plugins.catalog.everyPlatform')}`}</dd>
                </>
              )}
              {api !== '' && (
                <>
                  <dt>{t('settings.plugins.catalog.field.apiVersion')}</dt>
                  <dd>{api}</dd>
                </>
              )}
            </dl>
          )}
          {panel(
            'changelog',
            // Every version newest first with its notes, the latest marked, a revoked one warned, and why this Astera cannot
            // use one (final review I2)
            <ul className="plugin-catalog-changelog">
              {changelog.map((v) => (
                <li key={v.version}>
                  <div className="plugin-catalog-version-head">
                    <span className="plugin-catalog-version">{v.version}</span>
                    {latest && v.version === str(latest.version) && <span className="plugin-catalog-latest">{t('settings.plugins.catalog.latestTag')}</span>}
                    {v.platforms !== undefined && <span className="plugin-inspector-dim">{v.platforms}</span>}
                  </div>
                  {v.notes !== '' && <p className="plugin-catalog-notes">{v.notes}</p>}
                  {v.revoked !== undefined && <p className="is-warning">{t('settings.plugins.catalog.revokedVersion', { version: v.version, reason: v.revoked })}</p>}
                  {unusableLine(v, t) !== null && <p className="plugin-inspector-dim">{unusableLine(v, t)}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}

/** An address in a plugin's dialog: shown without its https://, whole on hover, and a button that copies it. It stays text,
 *  as the card's others: nothing in the dialog opens a browser. */
function Address({ label, url }: { label: string; url: string }): React.JSX.Element {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span className="plugin-catalog-value" title={url}>
          {url.startsWith('https://') ? url.slice('https://'.length) : url}
        </span>
        <CopyButton text={url} name={label} />
      </dd>
    </>
  )
}

/** Copies `text`, and says so on itself for a moment: a toast as well would be two notices for one click (BrowserPane's
 *  Copy does the same). */
function CopyButton({ text, name }: { text: string; name: string }): React.JSX.Element {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const label = copied ? t('settings.plugins.catalog.copied') : t('settings.plugins.catalog.copy', { name })
  return (
    <button
      type="button"
      className="plugin-icon-btn plugin-catalog-copy"
      aria-label={label}
      title={label}
      onClick={() => {
        window.api.clipboard.writeText(text)
        window.clearTimeout(timer.current)
        setCopied(true)
        timer.current = window.setTimeout(() => setCopied(false), 1400)
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  )
}

/** An install in flight (PE-E part 1): its stage in words, and Cancel until the plugin is being placed. Cancel never
 *  waits on the install's busy state: stopping it is what it is for. */
export function InstallProgress({ record, onCancel, named = false }: { record: Row; onCancel: () => void; named?: boolean }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="settings-row plugin-progress">
      {/* Named where no card or row says whose install it is (final review I3) */}
      <span>{named ? `${str(record.id)}: ${progressLine(record, t)}` : progressLine(record, t)}</span>
      {record.cancellable === true && (
        <button className="ghost" onClick={onCancel}>
          {t('settings.plugins.progress.cancel')}
        </button>
      )}
    </div>
  )
}

/** The older versions an install can go back to (PE-D part 2b), newest first, and the button that does it. */
function GoBack({ versions, disabled, onGoBack }: { versions: string[]; disabled: boolean; onGoBack: (version: string) => void }): React.JSX.Element {
  const { t } = useI18n()
  const [chosen, setChosen] = useState(versions[0] ?? '')
  const version = versions.includes(chosen) ? chosen : (versions[0] ?? '')
  return (
    <div className="settings-row plugin-catalog-goback">
      <Select ariaLabel={t('settings.plugins.catalog.goBackTo')} value={version} onChange={setChosen} items={versions.map((v) => ({ value: v, label: v }))} />
      <button className="settings-gen-refresh" disabled={disabled || version === ''} onClick={() => onGoBack(version)}>
        {t('settings.plugins.catalog.goBack')}
      </button>
    </div>
  )
}

/** The catalog section: reads the catalog when it opens, and installs through the approval every install has. */
/** What is installed, as the catalog reads it: each id at its version. The catalog is read again when this changes (a
 *  plugin removed, installed or updated in this tab or by the CLI), so its rows never show a removed plugin as installed
 *  (PE-D part 3 real run). */
export const installedKey = (installed: Row[] | null): string =>
  installed === null
    ? ''
    : installed
        .map((p) => `${str(p.id)}@${str(p.version)}`)
        .sort()
        .join('\n')

export function PluginCatalog({
  installed,
  onChanged,
  progress,
  onCancel,
  during,
  onFailed,
  iconOf
}: {
  installed: Row[] | null
  onChanged: () => void
  /** PE-E part 1: what is being installed, read by the tab (pluginsProgress.ts), and the tab's cancel. */
  progress: Row[]
  onCancel: (id: string) => void
  /** Runs an install as a change of the tab's: the list waits and the progress is read often meanwhile. */
  during: <R>(work: () => Promise<R>) => Promise<R>
  /** A failed install's line, for the tab's alert (PE-E part 1). */
  onFailed: (line: string) => void
  /** The rail icon of an installed plugin, for its card. */
  iconOf?: (id: string) => string | undefined
}): React.JSX.Element {
  const { t } = useI18n()
  const [catalog, setCatalog] = useState<Row | null>(null)
  const [filter, setFilter] = useState<CatalogFilter>(DEFAULT_CATALOG_FILTER)
  const [busy, setBusy] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const read = async (refresh: boolean): Promise<void> => {
    const r = await window.api.plugins.catalog(refresh).catch(hostLost)
    if (!r.ok) {
      // Kept on screen with a way to read again (final review I5); a catalog shown before stays shown
      setFailure(failureLine(r, t, { read: true }))
      return
    }
    setFailure(undefined)
    setCatalog(r.body)
  }
  const installedNow = installedKey(installed)
  useEffect(() => {
    void read(false)
    // read is this render's; the catalog is read when the tab opens and again when what is installed changes, from the
    // index the Host kept (no network)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installedNow])
  // The person, 2026-12-08: when the Host holds no verified index yet, or one past its date, the tab reads the catalog
  // once as it opens, as Refresh does, so the plugins show without pressing it. Once a tab is opened, never again in it
  const readOnOpen = useRef(false)
  useEffect(() => {
    if (readOnOpen.current || busy !== null || !needsFirstRead(catalog)) return
    readOnOpen.current = true
    setBusy('refresh')
    void read(true).finally(() => setBusy(null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog])
  // PE-D part 2b: the approval every install has (installFlow.ts), going back included
  const install = async (id: string, version: string): Promise<void> => {
    setBusy(id)
    try {
      if (!(await during(() => installFromCatalog(id, version, installed?.find((p) => str(p.id) === id), t, onFailed)))) return
      onChanged()
      await read(false)
    } finally {
      setBusy(null)
    }
  }
  return (
    <PluginCatalogView
      catalog={catalog}
      failure={failure}
      onRetry={() => void read(false)}
      filter={filter}
      busy={busy}
      onFilter={setFilter}
      progress={progress}
      onCancel={onCancel}
      onRefresh={() => {
        setBusy('refresh')
        void read(true).finally(() => setBusy(null))
      }}
      onInstall={(id, version) => void install(id, version)}
      iconOf={iconOf}
    />
  )
}

/** A call that threw (main gone) answers like the Host lost, so every path says why. */
const hostLost = (e: unknown) => ({ ok: false as const, code: 'HOST_LOST', message: e instanceof Error ? e.message : String(e) })

/** The Advanced tab's catalog settings (the person, 2026-12-08, the B mockup): the Host's automatic check (PE-D part 2a),
 *  and one's own catalog in place of the official one until the person goes back (PE-C). Nothing until the catalog is
 *  read: a switch drawn before would say off when it is on. */
export function CatalogSourceView({
  catalog,
  failure,
  busy,
  onAutoCheck,
  onConfigure,
  onClear
}: {
  /** The Host's `plugins-catalog` answer, from the index it kept; null until read. */
  catalog: Row | null
  failure?: string
  /** A change is in flight. */
  busy: boolean
  onAutoCheck: (on: boolean) => void
  onConfigure: (url: string, keys: string) => void
  onClear: () => void
}): React.JSX.Element | null {
  const { t } = useI18n()
  const [url, setUrl] = useState('')
  const [keys, setKeys] = useState('')
  if (catalog === null) return failure !== undefined ? <p className="settings-hint is-warning">{failure}</p> : null
  const official = catalog.official === true
  return (
    <>
      <section className="plugins-box">
        <div className="plugins-box-line">
          <div className="plugins-box-text">
            <h3 className="settings-subhead">{t('settings.plugins.catalog.autoCheck')}</h3>
            <p className="settings-hint">{t('settings.plugins.catalog.autoCheckHint')}</p>
            {catalog.autoCheck === false && <p className="settings-hint is-warning">{t('settings.plugins.catalog.autoCheckOff')}</p>}
          </div>
          <input type="checkbox" role="switch" className="plugin-switch" aria-label={t('settings.plugins.catalog.autoCheck')} checked={catalog.autoCheck !== false} disabled={busy} onChange={(e) => onAutoCheck(e.target.checked)} />
        </div>
      </section>
      <section className="plugins-box">
        <h3 className="settings-subhead">{t('settings.plugins.catalog.ownTitle')}</h3>
        {official ? (
          <details className="plugin-catalog-own">
            <summary>{t('settings.plugins.catalog.useOwn')}</summary>
            <p className="settings-hint">{t('settings.plugins.catalog.ownHint')}</p>
            <div className="settings-row plugin-catalog-source">
              <input className="settings-gen-input" placeholder={t('settings.plugins.catalog.urlPlaceholder')} aria-label={t('settings.plugins.catalog.url')} value={url} onChange={(e) => setUrl(e.target.value)} />
              <input className="settings-gen-input" placeholder={t('settings.plugins.catalog.keysPlaceholder')} aria-label={t('settings.plugins.catalog.keys')} value={keys} onChange={(e) => setKeys(e.target.value)} />
              <button className="settings-gen-refresh" disabled={busy || url.trim() === '' || keys.trim() === ''} onClick={() => onConfigure(url.trim(), keys.trim())}>
                {t('settings.plugins.catalog.save')}
              </button>
            </div>
          </details>
        ) : (
          <div className="plugins-box-line">
            <p className="settings-hint plugins-box-text">{t('settings.plugins.catalog.ownInUse', { url: str(catalog.url) })}</p>
            <button className="settings-gen-refresh" disabled={busy} onClick={onClear}>
              {t('settings.plugins.catalog.backToOfficial')}
            </button>
          </div>
        )}
      </section>
    </>
  )
}

/** The catalog settings on the Advanced tab: read from the index the Host kept (no network) as the tab opens and after
 *  each change; one's own catalog is read from the network once set, as Refresh would. */
export function CatalogSource(): React.JSX.Element | null {
  const { t } = useI18n()
  const [catalog, setCatalog] = useState<Row | null>(null)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const read = async (refresh: boolean): Promise<void> => {
    const r = await window.api.plugins.catalog(refresh).catch(hostLost)
    if (!r.ok) return setFailure(failureLine(r, t, { read: true }))
    setFailure(undefined)
    setCatalog(r.body)
  }
  useEffect(() => {
    void read(false)
    // read is this render's; once as the tab opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const set = async (change: Parameters<typeof window.api.plugins.catalogConfigure>[0], refresh: boolean): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.api.plugins.catalogConfigure(change).catch(hostLost)
      if (!r.ok) return void toast.error(failureLine(r, t))
      await read(refresh)
    } finally {
      setBusy(false)
    }
  }
  return (
    <CatalogSourceView
      catalog={catalog}
      failure={failure}
      busy={busy}
      onAutoCheck={(on) => void set({ autoCheck: on }, false)}
      onConfigure={(url, keysText) => {
        const keys = keysText
          .split(',')
          .map((k) => k.trim())
          .filter((k) => k !== '')
          .map((k) => ({ id: k.slice(0, Math.max(0, k.indexOf('='))), publicKey: k.slice(k.indexOf('=') + 1) }))
        void set({ url, keys }, true)
      }}
      onClear={() => void set({ clear: true }, false)}
    />
  )
}
