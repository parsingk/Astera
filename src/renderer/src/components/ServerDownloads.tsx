// The downloads strip at the bottom of the server explorer (server file operations design, Download): toasts cannot
// update in place and only five show, so each download gets a row with its name, how far it is and ✕ (cancel while it
// runs, dismiss once it stopped). A finished row offers to show the file in its folder; a stopped one says why.
import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { TaskFileTarget } from '../../../core/panes/tabId'
import type { DownloadRow } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'

/** The rows with `row` in its place (one per id, in the order they started); a cancelled one leaves: the person asked. */
export function withDownloadRow(rows: ReadonlyArray<DownloadRow>, row: DownloadRow): DownloadRow[] {
  if (row.state === 'cancelled') return rows.filter((r) => r.id !== row.id)
  const i = rows.findIndex((r) => r.id === row.id)
  return i < 0 ? [...rows, row] : rows.map((r, j) => (j === i ? row : r))
}
export const withoutDownloadRow = (rows: ReadonlyArray<DownloadRow>, id: string): DownloadRow[] => rows.filter((r) => r.id !== id)

// The app's downloads, heard once for every explorer that shows the strip
let shared: DownloadRow[] = []
/** The strips on screen, each with the remote its rows are about: undefined is an explorer's, of the projects' files. */
const listeners = new Map<(rows: DownloadRow[]) => void, string | undefined>()
/** The rows one strip shows: a remote's diagnostic file under that remote in Settings, a project's file in the explorers. */
export const rowsAbout = (rows: ReadonlyArray<DownloadRow>, about: string | undefined): DownloadRow[] => rows.filter((r) => r.about === about)
const stripsFor = (row: DownloadRow): number => [...listeners.values()].filter((about) => about === row.about).length
let heard = false
const publish = (rows: DownloadRow[]): void => {
  shared = rows
  for (const fn of [...listeners.keys()]) fn(rows)
}
export function dismissDownload(id: string): void {
  publish(withoutDownloadRow(shared, id))
}
/** Whether a row is the end of a download nobody could watch: it is done or has failed, and no strip is on screen
 *  (`strips`: how many are). A cancelled one is the person's own doing. */
export const unseenEnd = (row: DownloadRow, strips: number): boolean => strips === 0 && (row.state === 'done' || row.state === 'failed')
let onUnseenEnd: ((row: DownloadRow) => void) | null = null
/** Hears main's download rows, once for the app (App calls it at start, final review): a download begun before any server
 *  explorer showed keeps its rows for the strip that shows later. `unseen` is told of each download that ends while no
 *  strip is on screen: the strip is the remote explorer's, and a download can be started from a tab with the sidebar
 *  closed. */
export function listenServerDownloads(unseen?: (row: DownloadRow) => void): void {
  if (unseen) onUnseenEnd = unseen
  if (heard || !window.api?.serverFiles) return
  heard = true
  window.api.serverFiles.onProgress((row) => {
    publish(withDownloadRow(shared, row))
    if (unseenEnd(row, stripsFor(row))) onUnseenEnd?.(row)
  })
}
export function useServerDownloads(about?: string): DownloadRow[] {
  const [rows, setRows] = useState(shared)
  useEffect(() => {
    listenServerDownloads()
    listeners.set(setRows, about)
    setRows(shared)
    return () => void listeners.delete(setRows)
  }, [about])
  return rowsAbout(rows, about)
}

/** Asks main to download a server file: the save dialog is main's, and the strip shows how it goes. */
export async function startServerDownload(root: { runtimeId: string; projectId: string }, rel: string, failed: string): Promise<void> {
  try {
    await window.api.serverFiles.download({ runtimeId: root.runtimeId, projectId: root.projectId, rel })
  } catch {
    toast.error(failed)
  }
}
/** The same for a Task's file on another computer (mobile outputs design §6). */
export const startTaskDownload = (target: TaskFileTarget, failed: string): Promise<void> =>
  window.api.serverFiles.download(target).then(
    () => {},
    () => void toast.error(failed)
  )

/** The strip, its buttons wired to main: an explorer's, or the one about a remote in Settings. */
export function ServerDownloadsStrip({ about }: { about?: string } = {}): React.JSX.Element | null {
  const rows = useServerDownloads(about)
  return (
    <ServerDownloads
      rows={rows}
      onCancel={(id) => void window.api.serverFiles.cancel(id)}
      onDismiss={dismissDownload}
      onOpenFolder={(id) => void window.api.serverFiles.reveal(id)}
    />
  )
}

const REASON_KEY: Record<
  string,
  'workspace.server.download.changed' | 'workspace.server.download.offline' | 'workspace.server.download.failed' | 'workspace.server.download.busy'
> = {
  busy: 'workspace.server.download.busy',
  changed: 'workspace.server.download.changed',
  offline: 'workspace.server.download.offline',
  // Ended because the person disconnected its remote (remote status design §7.8): the remote is not connected
  RUNTIME_DISCONNECTED: 'workspace.server.download.offline',
  failed: 'workspace.server.download.failed'
}

/** What a download that stopped says, in the strip and in the toast of one nobody watched: that it is done, or why not. */
export const downloadEndKey = (r: DownloadRow): (typeof REASON_KEY)[string] | 'workspace.server.download.done' =>
  r.state === 'done' ? 'workspace.server.download.done' : (REASON_KEY[r.reason ?? 'failed'] ?? 'workspace.server.download.failed')

export function ServerDownloads(p: {
  rows: ReadonlyArray<DownloadRow>
  onCancel(id: string): void
  onDismiss(id: string): void
  onOpenFolder(id: string): void
}): React.JSX.Element | null {
  const { t } = useI18n()
  if (p.rows.length === 0) return null
  return (
    <div className="server-downloads">
      {p.rows.map((r) => {
        const running = r.state === 'running'
        const pct = r.total > 0 ? Math.floor((r.done / r.total) * 100) : 0
        // A file its remote is still making has no size yet
        const making = running && r.about !== undefined && r.total === 0
        const state = making ? t('settings.remote.logs.reading') : running ? `${pct}%` : t(downloadEndKey(r))
        return (
          <div key={r.id} className={`server-download server-download-${r.state}`}>
            <span className="server-download-name" title={r.dest ?? r.name}>
              {r.name}
            </span>
            <span className="server-download-state" {...(r.message ? { title: r.message } : {})}>
              {state}
            </span>
            {running && !making && (
              <span className="server-download-bar" aria-hidden="true">
                <span style={{ width: `${pct}%` }} />
              </span>
            )}
            {r.state === 'done' && (
              <button type="button" className="link-btn" onClick={() => p.onOpenFolder(r.id)}>
                {t('workspace.server.download.openFolder')}
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label={running ? t('common.cancel') : t('common.close')}
              title={running ? t('common.cancel') : t('common.close')}
              onClick={() => (running ? p.onCancel(r.id) : p.onDismiss(r.id))}
            >
              <X size={12} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
