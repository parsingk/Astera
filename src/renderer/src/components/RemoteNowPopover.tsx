// The small window over the status bar's Runtime name (remote status design §7.6): the remote computer at a glance,
// what runs there counted by kind, and the way to leave it or to the detail in Settings. The view is pure; the window
// reads the Runtime while it is open and its link is usable, and closes on Escape, a press outside it, or a resize.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import type { RemoteRuntimeInfo } from '../../../core/types'
import type { MessageKey } from '../../../core/i18n'
import { cpuLevel, diskLevel, memoryLevel, type Level } from '../../../core/remote/overview'
import { LINK_FAILURE_KEYS } from '../../../core/remote/linkFailures'
import { LevelMark } from './RemoteNowMark'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import { remoteCall } from '../lib/remoteSessions'
import { disconnectServer, linkUsable, reconnectServer, useServerLink, type ServerLink } from '../lib/serverLinks'
import { NOW_POLL_MS, busiestRow, createNowLoop, gbText, holdIsShort, kindCounts, overviewAsk, sizeText, spanText, type NowState, NOW_FAILED_POLL_MS, windowShown } from '../lib/remoteNow'
import { failureLine } from './remoteRuntimesText'

type T = (key: MessageKey, params?: Record<string, string | number>) => string

/** The room kept between the window and the view's edges, and between it and the button it opens from. */
const MARGIN = 8
const GAP = 6

/** Where the window sits (`position: fixed`, by its left and bottom): its bottom `GAP` above the button's top and its left
 *  edge on the button's, moved left to stay inside the view. In a view too short for it above the button it comes down,
 *  so that its top stays in the view. */
export function popoverPlace(
  anchor: { left: number; top: number; right: number },
  size: { width: number; height: number },
  view: { width: number; height: number }
): { left: number; bottom: number } {
  return {
    left: Math.max(MARGIN, Math.min(anchor.left, view.width - size.width - MARGIN)),
    bottom: Math.min(view.height - anchor.top + GAP, Math.max(MARGIN, view.height - size.height - MARGIN))
  }
}

const share = (n: number): number => Math.max(0, Math.min(100, Math.round(n)))

function Meter(p: { level: Level; word: string; label: string; bar: number | null; children: ReactNode }): React.JSX.Element {
  return (
    <div className={`remote-now-pop-meter is-${p.level}`}>
      <span className="remote-now-pop-label">{p.label}</span>
      <span className="remote-now-bar" role="img" aria-label={p.bar === null ? p.label : `${p.label} ${p.bar}%`}>
        {p.bar !== null && <span style={{ width: `${p.bar}%` }} />}
      </span>
      <span className="remote-now-pop-value">
        {p.children}
        <LevelMark level={p.level} word={p.word} />
      </span>
    </div>
  )
}

export function RemoteNowPopoverView(p: {
  runtime: RemoteRuntimeInfo
  link: ServerLink
  state: NowState
  /** How many of this app's own preview tabs show the Runtime. */
  previews: number
  onDisconnect(): void
  onReconnect(): void
  onDetails(): void
  /** The dialog itself, which takes the focus when the window opens so that its name is said. */
  dialogRef?: Ref<HTMLDivElement>
}): React.JSX.Element {
  const { t: translate } = useI18n()
  const t = translate as unknown as T
  const { runtime, link, state } = p
  /** What a reader hears for a meter that is not well, at either level: the word the checks use. */
  const levelWord = t('settings.remote.now.checks.warn')
  /** The answer is shown only over a link that is up: what was read before it dropped says nothing of now. */
  const o = linkUsable(link) && state.phase === 'ready' ? state.overview : null
  const used = o === null ? 0 : Math.max(0, o.memory.total - o.memory.available)
  const kinds = o === null ? [] : kindCounts(o, p.previews)
  const top = o !== null && o.rowUsage ? busiestRow(o.rows ?? []) : null
  const head = [
    t(runtime.ssh !== undefined && runtime.ssh !== null ? 'workspace.server.method.ssh' : 'workspace.server.method.direct'),
    t(runtime.permission === 'read-only' ? 'settings.remote.connect.readOnly' : 'settings.remote.connect.fullControl'),
    ...(o === null ? [] : [t('settings.remote.now.uptime', { span: spanText(o.at - Date.parse(o.startedAt), t, 1) })])
  ]
  /** The one line in the meters' place while there is no answer to show. */
  const line: { text: string; warn?: true } | null = link.disconnected
    ? { text: t('settings.remote.now.disconnected.state') }
    : link.down
      ? { text: t(link.refused !== undefined ? LINK_FAILURE_KEYS[link.refused] : link.hostOff ? 'workspace.server.status.hostOff' : 'workspace.server.status.down') }
      : state.phase === 'reading'
        ? { text: t('settings.remote.now.reading') }
        : state.phase === 'older'
          ? { text: t('settings.remote.now.older', { name: runtime.name }) }
          : state.phase === 'failed'
            ? { text: failureLine({ ok: false, code: state.code, message: state.message }, t as never), warn: true }
            : null

  return (
    <div className="remote-now-pop" role="dialog" aria-label={`${runtime.name} · ${t('settings.remote.now.title')}`} tabIndex={-1} ref={p.dialogRef}>
      <div className="remote-now-pop-head">
        <span className={link.disconnected ? 'server-dot' : link.down ? 'server-dot is-down' : 'server-dot is-up'} aria-hidden="true" />
        <span className="remote-now-pop-name">{runtime.name}</span>
        <span className="remote-now-pop-sub">{head.join(' · ')}</span>
      </div>

      {line !== null && <p className={line.warn ? 'remote-now-pop-state is-warning' : 'remote-now-pop-state'}>{line.text}</p>}

      {o !== null && (
        <>
          <div className="remote-now-pop-meters">
            <Meter level={cpuLevel(o.cpu.percent)} word={levelWord} label={t('settings.remote.now.cpu')} bar={o.cpu.percent === null ? null : share(o.cpu.percent)}>
              {o.cpu.percent === null ? '' : `${Math.round(o.cpu.percent)}% `}
              <span className="remote-now-pop-dim">
                {o.cpu.percent === null ? '' : '· '}
                {t('settings.remote.now.cores', { n: o.cpu.cores })}
              </span>
            </Meter>
            <Meter level={memoryLevel(o.memory, o.limits)} word={levelWord} label={t('settings.remote.now.memory')} bar={o.memory.total > 0 ? share((used / o.memory.total) * 100) : null}>
              {t('settings.remote.now.memoryOf', { used: gbText(used), total: gbText(o.memory.total) })}
            </Meter>
            {o.disk !== null && (
              <Meter
                level={diskLevel(o.disk.free, o.limits)}
                word={levelWord}
                label={t('settings.remote.now.disk')}
                bar={o.disk.total > 0 ? share(((o.disk.total - o.disk.free) / o.disk.total) * 100) : null}
              >
                {t('settings.remote.now.diskFree', { free: gbText(o.disk.free) })}
              </Meter>
            )}
          </div>

          <div className="remote-now-pop-running">
            <span className="remote-now-pop-label">{t('settings.remote.now.running')}</span>
            {kinds.length === 0 ? (
              <span className="remote-now-pop-dim">{t('settings.remote.now.empty')}</span>
            ) : (
              <div className="remote-now-pop-kinds">
                {kinds.map((c) => {
                  // What waits for the disk or the memory is a shortage: the danger tone and its mark. What waits for
                  // a place among the work agents that run at once is the Runtime working as set
                  const short = c.kind === 'waiting' && holdIsShort(o.waiting?.hold)
                  return (
                    <span key={c.kind} className={short ? 'remote-now-pop-kind is-danger' : 'remote-now-pop-kind'}>
                      {`${t(`settings.remote.now.kind.${c.kind}`)} `}
                      <b>{c.n}</b>
                      {short && <LevelMark level="danger" word={levelWord} />}
                    </span>
                  )
                })}
              </div>
            )}
            {top !== null && top.cpu !== null && top.memory !== null && (
              <span className="remote-now-pop-busy">
                {t('settings.remote.now.busiest', {
                  kind: t(`settings.remote.now.kind.${top.kind}`),
                  rowName: top.name,
                  cpu: Math.round(top.cpu),
                  size: sizeText(top.memory)
                })}
              </span>
            )}
            {o.update?.waiting === true && <span className="remote-now-pop-update">{t('settings.remote.now.update.waiting', { installed: o.update.installed })}</span>}
          </div>
        </>
      )}

      <div className="remote-now-pop-foot">
        {link.disconnected ? (
          <button className="remote-now-act" onClick={p.onReconnect}>
            {t('settings.remote.now.reconnect')}
          </button>
        ) : (
          <>
            <button className="remote-now-act" onClick={p.onDisconnect}>
              {t('settings.remote.now.disconnect.label')}
            </button>
            <span className="remote-now-pop-dim">{t('settings.remote.now.disconnect.short')}</span>
          </>
        )}
        <button className="remote-now-pop-link" onClick={p.onDetails}>
          {t('settings.remote.detail.open')}
        </button>
      </div>
    </div>
  )
}

/** The window itself, fixed over the button it opened from (the status bar clips what it holds). It reads the Runtime
 *  every few seconds while its link is usable and the app's window is shown, and asks nothing of one that is down or
 *  disconnected. */
export function RemoteNowPopover(p: {
  runtime: RemoteRuntimeInfo
  /** The status bar button's box when it was pressed. */
  anchor: DOMRect
  previews: number
  onClose(): void
  onDetails(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const { runtimeId } = p.runtime
  const link = useServerLink(runtimeId)
  const usable = linkUsable(link)
  const [state, setState] = useState<NowState>({ phase: 'reading' })
  const box = useRef<HTMLDivElement | null>(null)
  const dialog = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 380, height: 0 })
  const close = useRef(p.onClose)
  close.current = p.onClose
  /** A disconnect or reconnect on its way: a second press asks nothing more. */
  const asking = useRef(false)

  useEffect(() => {
    if (!usable) return
    setState({ phase: 'reading' })
    const loop = createNowLoop({
      read: (args) => remoteCall(runtimeId, 'runtime-overview', overviewAsk(args)),
      onState: setState,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      paused: () => document.hidden,
      resumed: windowShown,
      everyMs: NOW_POLL_MS,
      failedEveryMs: NOW_FAILED_POLL_MS
    })
    loop.start({ rows: true, checks: false })
    return () => loop.stop()
  }, [runtimeId, usable])

  // Its size is known once it is drawn, and changes with what it shows
  useLayoutEffect(() => {
    const r = box.current?.getBoundingClientRect()
    if (r && (Math.round(r.width) !== size.width || Math.round(r.height) !== size.height)) setSize({ width: Math.round(r.width), height: Math.round(r.height) })
  })

  useEffect(() => {
    dialog.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close.current()
    }
    const onDown = (e: MouseEvent): void => {
      const el = e.target instanceof Element ? e.target : null
      // The button itself closes it, by its own handler: closing here too would open it again
      if (el !== null && (box.current?.contains(el) || el.closest('.status-remote-now') !== null)) return
      close.current()
    }
    // The button moved with the view: the window would stand where it was
    const onResize = (): void => close.current()
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('mousedown', onDown, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  const once = (work: () => Promise<unknown>): void => {
    if (asking.current) return
    asking.current = true
    void work().finally(() => {
      asking.current = false
    })
  }
  const place = popoverPlace(p.anchor, size, { width: window.innerWidth, height: window.innerHeight })

  return (
    <div className="remote-now-pop-place" ref={box} style={{ left: place.left, bottom: place.bottom }}>
      <RemoteNowPopoverView
        runtime={p.runtime}
        link={link}
        state={state}
        previews={p.previews}
        onDisconnect={() => once(() => disconnectServer(runtimeId, (why) => toast.error(failureLine({ ok: false, ...why }, t as never))))}
        onReconnect={() => once(() => reconnectServer(runtimeId, (why) => toast.error(failureLine({ ok: false, ...why }, t as never))))}
        onDetails={p.onDetails}
        dialogRef={dialog}
      />
    </div>
  )
}
