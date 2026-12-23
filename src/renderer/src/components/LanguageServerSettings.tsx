import { useEffect, useMemo, useRef, useState } from 'react'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { LSP_SERVERS } from '../../../core/lsp/languages'
import type { LanguageServerSettings as Settings, LspInstalled, LspServerId, LspServerStatus } from '../../../core/lsp/model'
import { useI18n } from '../i18n/I18nProvider'
import { confirmModal } from '../lib/confirm'
import { toast } from '../lib/toast'
import { installFailureKey, localLspTarget, serverLspTarget, type LspTarget, type LspTargetRow } from '../lib/lspTarget'
import { remoteCall } from '../lib/remoteSessions'
import { Select } from './Select'

type T = (key: MessageKey, params?: MessageParams) => string

const errorOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const megabytes = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`

/** The install confirmation's body: where the packages go, that each is checked before it is used, and each package's
 *  name, version, licence and size (design §5 Part 3: the person approves name, version, licence, size and place). */
export function installConfirmBody(t: T, row: LspInstalled): string {
  const lines = row.packages.map((p) => t('lsp.installConfirm.package', { name: p.name, version: p.version, licence: p.licence, size: megabytes(p.bytes) }))
  return `${t('lsp.installConfirm.body', { folder: row.folder })}\n\n${lines.join('\n')}`
}

const STATUS_KEY: Record<LspServerStatus['status'], MessageKey> = {
  starting: 'lsp.status.starting',
  running: 'lsp.status.running',
  stopped: 'lsp.status.stopped',
  failed: 'lsp.status.failed'
}

/** One server: whether it is installed (and its version), Install or Remove, and each root it runs for with its state,
 *  why it stopped, its notes, its log, and Restart for one that crashed or was stopped to make room (final review I4). */
export function ServerRow({
  installed,
  statuses,
  busy,
  disabled = false,
  onInstall,
  onRemove,
  onLog,
  onRestart,
  logs
}: {
  installed: LspInstalled
  statuses: LspServerStatus[]
  busy: boolean
  /** A paired server this pairing may not change (read-only): Install, Remove and Restart are off. */
  disabled?: boolean
  onInstall(): void
  onRemove(): void
  onLog(root: string): void
  onRestart(root: string): void
  logs: Record<string, string[] | undefined>
}): React.JSX.Element {
  const { t } = useI18n()
  const version = installed.packages.map((p) => `${p.name} ${p.version}`).join(', ')
  return (
    <div className="lsp-server">
      <div className="settings-row">
        <span>{LSP_SERVERS[installed.server].title}</span>
        <span className="settings-hint">
          {!installed.available ? t('lsp.unavailable') : installed.installed ? t('lsp.installed', { version }) : t('lsp.notInstalled')}
        </span>
        {installed.available && !installed.installed && (
          <button type="button" disabled={busy || disabled} onClick={onInstall}>
            {busy ? t('lsp.installing') : t('lsp.install')}
          </button>
        )}
        {installed.installed && (
          <button type="button" disabled={busy || disabled} onClick={onRemove}>
            {t('lsp.remove')}
          </button>
        )}
      </div>
      {statuses.map((s) => (
        <div key={s.root} className="lsp-server-root">
          <div className="settings-row">
            <span className="lsp-root">{s.root}</span>
            <span>{t(STATUS_KEY[s.status])}</span>
            <button type="button" onClick={() => onLog(s.root)}>
              {t('lsp.log')}
            </button>
            {(s.why === 'crashed' || s.why === 'room') && (
              <button type="button" disabled={disabled} onClick={() => onRestart(s.root)}>
                {t('lsp.restart')}
              </button>
            )}
          </div>
          {s.why !== undefined && <span className="settings-hint is-warning">{t(`lsp.why.${s.why}` as MessageKey)}</span>}
          {s.reason !== undefined && <span className="settings-hint">{s.reason}</span>}
          {(s.notes ?? []).map((n) => (
            <span key={n} className="settings-hint">
              {t(`lsp.note.${n}` as MessageKey)}
            </span>
          ))}
          {logs[s.root] !== undefined && <pre className="lsp-log">{logs[s.root]!.length > 0 ? logs[s.root]!.join('\n') : t('lsp.logEmpty')}</pre>}
        </div>
      ))}
    </div>
  )
}

/** This PC in the machine choice. */
export const LOCAL_MACHINE = 'local'

/** A paired server as the machine choice offers it: its pairing's permission, and whether its hello offers language
 *  servers (`remote.lsp`). */
export type LspMachine = { id: string; name: string; permission?: string; lsp: boolean }

/** The machine choice (server language servers design §5.5): this PC first, then each paired server. */
export function machineItems(t: T, machines: readonly LspMachine[]): Array<{ value: string; label: string }> {
  return [{ value: LOCAL_MACHINE, label: t('lsp.machine.local') }, ...machines.map((m) => ({ value: m.id, label: m.name }))]
}

/** What the tab offers for the machine chosen (null: this PC): an older server's Astera answers none of it; a read-only
 *  pairing reads but changes nothing; a server whose own app is attached keeps its settings there. */
export function machineState(m: LspMachine | null, appAttached: boolean): { line: MessageKey | null; controls: boolean; fields: boolean; rows: boolean } {
  if (m === null) return { line: null, controls: true, fields: true, rows: true }
  if (!m.lsp) return { line: 'lsp.server.update', controls: false, fields: false, rows: false }
  if (m.permission !== 'full-control') return { line: 'lsp.server.readOnly', controls: false, fields: false, rows: true }
  if (appAttached) return { line: 'lsp.server.appAttached', controls: true, fields: false, rows: true }
  return { line: null, controls: true, fields: true, rows: true }
}

/** One install or remove under way: the machine and the server. */
const busyKey = (machine: string, server: LspServerId): string => `${machine}\n${server}`

/**
 * Settings › 언어 서버 (Phase 3 Part 3): each server Astera can install (after the person approves its packages), the
 * roots it runs for and its log; each language on or off; the paths that replace Astera's install; pyright's interpreter;
 * and, for the explorer's project, whether pyright may use the virtual environment found in it. For this PC or, chosen
 * at the top (server language servers design §5.5), a paired server: the same rows, through its lsp-* commands.
 */
export function LanguageServerSettings({
  project,
  serverProject = null,
  machines = []
}: {
  /** The explorer's project on this PC. */
  project: string | null
  /** The server project in view, whose server is chosen first and whose venv the server rows offer. */
  serverProject?: { runtimeId: string; projectId: string } | null
  machines?: readonly LspMachine[]
}): React.JSX.Element {
  const { t } = useI18n()
  const [machine, setMachine] = useState<string>(() =>
    serverProject !== null && machines.some((m) => m.id === serverProject.runtimeId) ? serverProject.runtimeId : LOCAL_MACHINE
  )
  const machineRef = useRef(machine)
  machineRef.current = machine
  const chosen = machine === LOCAL_MACHINE ? null : (machines.find((m) => m.id === machine) ?? null)
  const target = useMemo<LspTarget>(() => (machine === LOCAL_MACHINE ? localLspTarget(() => window.api) : serverLspTarget(machine, remoteCall)), [machine])
  /** The project whose venv the rows offer: this PC's folder, or the server project's id on its own server. */
  const venvProject = machine === LOCAL_MACHINE ? project : serverProject !== null && serverProject.runtimeId === machine ? serverProject.projectId : null
  const [installed, setInstalled] = useState<LspInstalled[] | null>(null)
  const [servers, setServers] = useState<LspTargetRow[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [drafts, setDrafts] = useState({ typescript: '', python: '', interpreter: '' })
  const [venv, setVenv] = useState<{ path: string | null; allowed: boolean }>({ path: null, allowed: false })
  const [appAttached, setAppAttached] = useState(false)
  /** The installs and removes under way, per machine: one on a server does not show as under way on another (M5). */
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set())
  const busyFor = (key: string, on: boolean): void =>
    setBusy((b) => {
      const next = new Set(b)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  const [logs, setLogs] = useState<Record<string, Record<string, string[] | undefined>>>({})
  const [loadError, setLoadError] = useState<string | null>(null)
  const state = machineState(chosen, appAttached)

  const refresh = async (): Promise<void> => {
    const asked = target
    try {
      const s = await asked.status()
      if (asked !== targetRef.current) return
      setInstalled(s.installed)
      setServers(s.servers)
      setLoadError(null)
    } catch (e) {
      if (asked === targetRef.current) setLoadError(errorOf(e))
    }
  }
  const targetRef = useRef(target)
  targetRef.current = target

  const readSettings = async (): Promise<void> => {
    const asked = target
    try {
      const r = await asked.settings(venvProject)
      if (asked !== targetRef.current) return
      setSettings(r.settings)
      setDrafts({ typescript: r.settings.typescript.path ?? '', python: r.settings.python.path ?? '', interpreter: r.settings.python.interpreter ?? '' })
      setVenv({ path: r.venv, allowed: r.venvAllowed })
      setAppAttached(r.appAttached)
    } catch (e) {
      if (asked === targetRef.current) setLoadError(errorOf(e))
    }
  }

  useEffect(() => {
    // Another machine: nothing of the last one stays on screen
    setInstalled(null)
    setServers([])
    setSettings(null)
    setLogs({})
    setAppAttached(false)
    setLoadError(null)
    if (!state.rows) return
    void refresh()
    void readSettings()
    if (machine !== LOCAL_MACHINE) {
      const timer = setInterval(() => void refresh(), 5_000)
      return () => clearInterval(timer)
    }
    return undefined
    // The target is the machine's; the venv project follows the explorer
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, venvProject, state.rows])

  useEffect(
    () =>
      window.api.on('lsp:state', (s) => {
        if (machineRef.current === LOCAL_MACHINE) setServers(s)
      }),
    []
  )

  const save = async (next: Settings, venvChange?: { project: string; allow: boolean }): Promise<void> => {
    const asked = target
    try {
      // Kept as written, the venv list as changed, so the next save does not undo the choice (final review I1); a save
      // another machine was chosen during is not drawn on that machine's settings (M5)
      const written = await asked.save(next, venvChange)
      if (asked !== targetRef.current) return
      setSettings(written)
      if (venvChange !== undefined) setVenv((v) => ({ ...v, allowed: venvChange.allow }))
    } catch (e) {
      toast.error(t('lsp.saveFailed', { error: errorOf(e) }))
    }
  }

  const install = async (row: LspInstalled): Promise<void> => {
    const title = LSP_SERVERS[row.server].title
    if (!(await confirmModal({ title: t('lsp.installConfirm.title', { title }), body: installConfirmBody(t, row), confirmLabel: t('lsp.install') }))) return
    const key = busyKey(machine, row.server)
    busyFor(key, true)
    try {
      await target.install(row.server)
      toast.success(t('lsp.installDone', { title }))
    } catch (e) {
      // A server with no internet says so, and where to point it instead (design §6, review focus 4)
      const offline = machine !== LOCAL_MACHINE ? installFailureKey((e as { code?: string }).code, errorOf(e), row.server) : null
      toast.error(offline !== null ? t(offline, { title }) : t('lsp.installFailed', { title, error: errorOf(e) }))
    } finally {
      busyFor(key, false)
      await refresh()
    }
  }

  const remove = async (row: LspInstalled): Promise<void> => {
    const title = LSP_SERVERS[row.server].title
    if (!(await confirmModal({ title: t('lsp.removeConfirm.title', { title }), body: t('lsp.removeConfirm.body'), confirmLabel: t('lsp.remove') }))) return
    const key = busyKey(machine, row.server)
    busyFor(key, true)
    try {
      await target.remove(row.server)
    } catch (e) {
      toast.error(t('lsp.removeFailed', { title, error: errorOf(e) }))
    } finally {
      busyFor(key, false)
      await refresh()
    }
  }

  const rowOf = (server: LspServerId, root: string): LspTargetRow => servers.find((s) => s.server === server && s.root === root) ?? { server, root, status: 'stopped' }

  const showLog = async (server: LspServerId, root: string): Promise<void> => {
    const asked = target
    try {
      const lines = await asked.log(server, rowOf(server, root))
      if (asked !== targetRef.current) return
      setLogs((prev) => ({ ...prev, [server]: { ...prev[server], [root]: lines } }))
    } catch (e) {
      toast.error(t('lsp.loadFailed', { error: errorOf(e) }))
    }
  }

  const restart = async (server: LspServerId, root: string): Promise<void> => {
    try {
      await target.restart(server, rowOf(server, root))
    } catch (e) {
      toast.error(t('lsp.restartFailed', { title: LSP_SERVERS[server].title, error: errorOf(e) }))
    } finally {
      if (machine !== LOCAL_MACHINE) await refresh()
    }
  }

  const useVenv = (use: boolean): void => {
    if (settings === null || venvProject === null) return
    void save(settings, { project: venvProject, allow: use })
  }

  const pathField = (language: 'typescript' | 'python', key: 'typescript' | 'python' | 'interpreter', label: MessageKey): React.JSX.Element => (
    <div className="settings-row">
      <span>{t(label)}</span>
      <input
        type="text"
        className="settings-gen-input"
        value={drafts[key]}
        spellCheck={false}
        disabled={!state.fields}
        onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
        onBlur={() => {
          if (settings === null || !state.fields) return
          const value = drafts[key].trim()
          const field = key === 'interpreter' ? 'interpreter' : 'path'
          const lang = { ...settings[language] } as Record<string, unknown>
          if (value === '') delete lang[field]
          else lang[field] = value
          if ((settings[language] as Record<string, unknown>)[field] === lang[field]) return
          void save({ ...settings, [language]: lang } as Settings)
        }}
      />
    </div>
  )

  return (
    <>
      <span className="settings-hint">{chosen === null ? t('lsp.hint') : t('lsp.hint.server', { server: chosen.name })}</span>
      {machines.length > 0 && (
        <div className="settings-row">
          <span>{t('lsp.machine.label')}</span>
          <Select items={machineItems(t, machines)} value={machine} onChange={setMachine} ariaLabel={t('lsp.machine.label')} />
        </div>
      )}
      {state.line !== null && <span className="settings-hint is-warning">{t(state.line)}</span>}
      {loadError !== null && <span className="settings-hint is-warning">{t('lsp.loadFailed', { error: loadError })}</span>}
      {state.rows &&
        (installed ?? []).map((row) => (
          <ServerRow
            key={row.server}
            installed={row}
            statuses={servers.filter((s) => s.server === row.server)}
            busy={busy.has(busyKey(machine, row.server))}
            disabled={!state.controls}
            onInstall={() => void install(row)}
            onRemove={() => void remove(row)}
            onLog={(root) => void showLog(row.server, root)}
            onRestart={(root) => void restart(row.server, root)}
            logs={logs[row.server] ?? {}}
          />
        ))}
      {state.rows && settings !== null && (
        <>
          {(['typescript', 'python'] as const).map((language) => (
            <label key={language} className="settings-row">
              <span>{t(`lsp.language.${language}` as MessageKey)}</span>
              <input
                type="checkbox"
                disabled={!state.fields}
                checked={settings[language].enabled}
                onChange={(e) => void save({ ...settings, [language]: { ...settings[language], enabled: e.target.checked } })}
              />
            </label>
          ))}
          {pathField('typescript', 'typescript', 'lsp.path.typescript')}
          {pathField('python', 'python', 'lsp.path.python')}
          <span className="settings-hint">{t('lsp.path.hint')}</span>
          {pathField('python', 'interpreter', 'lsp.interpreter')}
          <span className="settings-hint">{chosen === null ? t('lsp.interpreter.hint') : t('lsp.interpreter.hint.server', { server: chosen.name })}</span>
          {venv.path !== null && (
            <div className="settings-row">
              <span>{t('lsp.venv.found', { path: venv.path })}</span>
              <button type="button" disabled={!state.fields} onClick={() => useVenv(!venv.allowed)}>
                {venv.allowed ? t('lsp.venv.stop') : t('lsp.venv.use')}
              </button>
            </div>
          )}
        </>
      )}
    </>
  )
}
