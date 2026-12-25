// "지금" in a paired Runtime's detail (remote status design §7.7 to §7.11): how busy the remote computer is, what runs
// there with a stop on each row, its checks, and the three actions, each with the line that says what it ends. The view
// is pure; what its buttons do is `nowActions`, a plain object of functions with every effect handed in; the section
// joins the two to the reading loop (lib/remoteNow.ts).
import { useEffect, useId, useRef, useState } from 'react'
import type { RemoteApi, RemoteRuntimeInfo } from '../../../core/types'
import type { MessageKey } from '../../../core/i18n'
import { cpuLevel, diskLevel, memoryLevel, type Level, type OverviewCheck, type OverviewRow, type RuntimeOverview } from '../../../core/remote/overview'
import { LevelMark } from './RemoteNowMark'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import { confirmModal } from '../lib/confirm'
import { remoteCall } from '../lib/remoteSessions'
import { canTurnOnServer, disconnectServer, noteServerPing } from '../lib/serverLinks'
import { NOW_POLL_MS, byWord, caseKeys, checkSummary, createNowLoop, elapsedMs, gbText, sizeText, spanText, stopAllAsk, stopArgs, turnOffAsk, type NowState, NOW_FAILED_POLL_MS, windowShown } from '../lib/remoteNow'
import { failureLine } from './remoteRuntimesText'

type T = (key: MessageKey, params?: Record<string, string | number>) => string
type Ping = Awaited<ReturnType<RemoteApi['ping']>>
type Reply = { status: number; body: unknown }

/** One of this app's own preview tabs of the Runtime: the remote does not count them, so the app lists them itself. */
export interface NowPreview {
  tabId: string
  title: string
}
/** The wide action or the check read in flight, if any. */
export type NowBusy = null | 'stopAll' | 'turnOff' | 'checks'

const LEVEL_CLASS: Record<Level, string> = { ok: '', warn: ' is-warn', danger: ' is-danger' }
/** A share as a whole percent a bar can be as wide as. */
const share = (n: number): number => Math.max(0, Math.min(100, Math.round(n)))

function Card(p: { level: Level; word: string; label: string; value: string; bar: number | null; foot: string }): React.JSX.Element {
  return (
    <div className={`remote-now-card${LEVEL_CLASS[p.level]}`}>
      <span className="remote-now-label">{p.label}</span>
      <span className="remote-now-figure">
        {p.value}
        <LevelMark level={p.level} word={p.word} />
      </span>
      <span className="remote-now-bar" role="img" aria-label={p.bar === null ? p.label : `${p.label} ${p.bar}%`}>
        {p.bar !== null && <span style={{ width: `${p.bar}%` }} />}
      </span>
      <span className="remote-now-foot">{p.foot}</span>
    </div>
  )
}

function Action(p: { label: string; line: string; disabled: boolean; danger?: boolean; onClick(): void }): React.JSX.Element {
  return (
    <div className="remote-now-action">
      <button className={p.danger ? 'remote-now-act is-danger' : 'remote-now-act'} disabled={p.disabled} onClick={p.onClick}>
        {p.label}
      </button>
      <span className="remote-now-line">{p.line}</span>
    </div>
  )
}

/** A check that is not ok: its status word, then the case's title and line, or its name alone for a case this build has
 *  no words for (§7.4). */
function CheckBlock(p: { check: OverviewCheck; t: T }): React.JSX.Element {
  const { check: c, t } = p
  const keys = caseKeys(c)
  const fail = c.status === 'fail'
  return (
    <div className={`remote-now-check ${fail ? 'is-fail' : 'is-warn'}`}>
      <span className="remote-now-check-status">{t(fail ? 'settings.remote.now.checks.fail' : 'settings.remote.now.checks.warn')}</span>
      {keys === null ? (
        <span className="remote-now-check-title">{t(`settings.remote.now.check.${c.id}` as MessageKey)}</span>
      ) : (
        <span>
          <span className="remote-now-check-title">{t(keys.title, c.params)}</span> <span className="remote-now-check-line">{t(keys.line, c.params)}</span>
        </span>
      )}
    </div>
  )
}

export function RemoteNowView(p: {
  runtime: RemoteRuntimeInfo
  state: NowState
  previews: readonly NowPreview[]
  busy: NowBusy
  /** The rows being stopped, as `<kind>:<id>`: their buttons are off until they are gone. */
  stopping?: ReadonlySet<string>
  notice: string | null
  onRowStop(row: OverviewRow): void
  onClosePreview(tabId: string): void
  onRecheck(): void
  onDisconnect(): void
  onStopAll(): void
  onTurnOff(): void
}): React.JSX.Element {
  const { t: translate } = useI18n()
  const t = translate as unknown as T
  const { runtime, state } = p
  const fullControl = runtime.permission === 'full-control'
  /** A wide action is on its way: nothing else is pressed meanwhile. */
  const wait = p.busy === 'stopAll' || p.busy === 'turnOff'
  const runningId = useId()
  const title = (
    <div className="remote-now-head">
      <h3 className="remote-now-title">{t('settings.remote.now.title')}</h3>
      {state.phase === 'ready' && (
        <span className="remote-now-sub">
          {t('settings.remote.now.uptime', { span: spanText(state.overview.at - Date.parse(state.overview.startedAt), t, 2) })}
        </span>
      )}
    </div>
  )
  const disconnect = (
    <Action
      label={t('settings.remote.now.disconnect.label')}
      line={fullControl ? t('settings.remote.now.disconnect.line') : t('serverRun.readOnly')}
      disabled={wait}
      onClick={p.onDisconnect}
    />
  )

  if (state.phase === 'reading')
    return (
      <div className="remote-now">
        {title}
        <p className="settings-hint">{t('settings.remote.now.reading')}</p>
      </div>
    )
  // An older remote says nothing of itself, and a read that failed says why: either way this computer can still leave
  if (state.phase !== 'ready')
    return (
      <div className="remote-now">
        {title}
        {state.phase === 'older' ? (
          <p className="settings-hint">{t('settings.remote.now.older', { name: runtime.name })}</p>
        ) : (
          <p className="settings-hint is-warning">{failureLine({ ok: false, code: state.code, message: state.message }, t as never)}</p>
        )}
        <div className="remote-now-actions">{disconnect}</div>
      </div>
    )

  const o = state.overview
  const rows = o.rows ?? []
  const used = Math.max(0, o.memory.total - o.memory.available)
  const shown = rows.length + p.previews.length
  /** With the rows the Runtime left out past its limit: the head then says how many are shown of how many. */
  const count = shown + (o.more ?? 0)
  const ask = stopAllAsk(o)
  const checks = o.checks === undefined ? null : checkSummary(o.checks)
  /** What a reader hears for a meter that is not well, at either level: the word the checks use. */
  const levelWord = t('settings.remote.now.checks.warn')
  const checkName = (id: string): string => t(`settings.remote.now.check.${id}` as MessageKey)

  return (
    <div className="remote-now">
      <div className="remote-now-block">
        {title}
        <div className="remote-now-meters">
          <Card
            level={cpuLevel(o.cpu.percent)}
            word={levelWord}
            label={t('settings.remote.now.cpu')}
            value={o.cpu.percent === null ? '' : `${Math.round(o.cpu.percent)}%`}
            bar={o.cpu.percent === null ? null : share(o.cpu.percent)}
            foot={t('settings.remote.now.cores', { n: o.cpu.cores })}
          />
          <Card
            level={memoryLevel(o.memory)}
            word={levelWord}
            label={t('settings.remote.now.memory')}
            value={`${gbText(used)} GB`}
            bar={o.memory.total > 0 ? share((used / o.memory.total) * 100) : null}
            foot={t('settings.remote.now.memoryCard', { total: gbText(o.memory.total) })}
          />
          {o.disk !== null && (
            <Card
              level={diskLevel(o.disk.free)}
              word={levelWord}
              label={t('settings.remote.now.disk')}
              value={t('settings.remote.now.diskFree', { free: gbText(o.disk.free) })}
              bar={o.disk.total > 0 ? share(((o.disk.total - o.disk.free) / o.disk.total) * 100) : null}
              foot={t(o.disk.where === 'projects' ? 'settings.remote.now.diskCard.projects' : 'settings.remote.now.diskCard.astera', { total: gbText(o.disk.total) })}
            />
          )}
        </div>
      </div>

      <div className="remote-now-block">
        <div className="remote-now-head">
          <h3 className="remote-now-title" id={runningId}>
            {t('settings.remote.now.running')}
          </h3>
          <span className="remote-now-sub">{count > shown ? `${shown} / ${count}` : count}</span>
        </div>
        {count === 0 ? (
          <p className="settings-hint">{t('settings.remote.now.empty')}</p>
        ) : (
          <div className="remote-now-table-wrap">
            <table className="remote-now-table" aria-labelledby={runningId}>
              <thead>
                <tr>
                  <th scope="col">{t('settings.remote.now.col.kind')}</th>
                  <th scope="col">{t('settings.remote.now.col.name')}</th>
                  <th scope="col">{t('settings.remote.now.col.by')}</th>
                  <th scope="col">{t('settings.remote.now.col.elapsed')}</th>
                  <th scope="col" className="is-num" title={t('settings.remote.now.cpuTip')}>
                    {t('settings.remote.now.cpu')}
                  </th>
                  <th scope="col" className="is-num">
                    {t('settings.remote.now.memory')}
                  </th>
                  {fullControl && (
                    <th scope="col" className="is-act">
                      <span className="sr-only">{t('settings.remote.now.col.action')}</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const elapsed = elapsedMs(o, row.startedAt)
                  const label = t(row.kind === 'terminal' ? 'settings.remote.now.row.close' : 'settings.remote.now.row.stop')
                  return (
                    <tr key={`${row.kind}:${row.id}`}>
                      <td className="is-dim">{t(`settings.remote.now.kind.${row.kind}`)}</td>
                      <th scope="row">{row.name}</th>
                      <td>{byWord(row.by, t)}</td>
                      <td>{elapsed === null ? '' : spanText(elapsed, t, 1)}</td>
                      <td className="is-num">{o.rowUsage && row.cpu !== null ? `${Math.round(row.cpu)}%` : ''}</td>
                      <td className="is-num">{o.rowUsage && row.memory !== null ? sizeText(row.memory) : ''}</td>
                      {fullControl && (
                        <td className="is-act">
                          {row.stop !== null && (
                            <button
                              className="remote-now-row-act"
                              disabled={wait || p.stopping?.has(`${row.kind}:${row.id}`) === true}
                              aria-label={`${label} ${row.name}`}
                              onClick={() => p.onRowStop(row)}
                            >
                              {label}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  )
                })}
                {p.previews.map((v) => (
                  <tr key={`preview:${v.tabId}`}>
                    <td className="is-dim">{t('settings.remote.now.kind.preview')}</td>
                    <th scope="row">{v.title}</th>
                    <td>{t('settings.remote.now.by.you')}</td>
                    <td />
                    <td className="is-num" />
                    <td className="is-num" />
                    {fullControl && (
                      <td className="is-act">
                        <button
                          className="remote-now-row-act"
                          disabled={wait}
                          aria-label={`${t('settings.remote.now.row.close')} ${v.title}`}
                          onClick={() => p.onClosePreview(v.tabId)}
                        >
                          {t('settings.remote.now.row.close')}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {o.rowUsage && typeof o.own?.memory === 'number' && <span className="settings-hint">{t('settings.remote.now.own', { size: sizeText(o.own.memory) })}</span>}
      </div>

      <div className="remote-now-block">
        <div className="remote-now-head">
          <h3 className="remote-now-title">{t('settings.remote.now.checks.title')}</h3>
          {checks !== null && (
            <span className="remote-now-sub">
              {checks.fail > 0
                ? t('settings.remote.now.checks.countsFail', { ok: checks.ok, warn: checks.warn, fail: checks.fail })
                : t('settings.remote.now.checks.counts', { ok: checks.ok, warn: checks.warn })}
            </span>
          )}
          <button className="remote-now-row-act is-end" disabled={p.busy !== null} onClick={p.onRecheck}>
            {t('settings.remote.now.checks.again')}
          </button>
        </div>
        {checks?.open.map((c) => <CheckBlock key={c.id} check={c} t={t} />)}
        {checks !== null && checks.passed.length > 0 && (
          <span className="settings-hint">{t('settings.remote.now.checks.passed', { names: checks.passed.map(checkName).join(', ') })}</span>
        )}
      </div>

      <div className="remote-now-actions">
        {disconnect}
        {fullControl && (
          <Action
            label={t('settings.remote.now.stopAll.label')}
            line={ask.total === 0 ? t('settings.remote.now.stopAll.none') : t('settings.remote.now.stopAll.line', { n: ask.total })}
            disabled={p.busy !== null || ask.total === 0}
            onClick={p.onStopAll}
          />
        )}
        {canTurnOnServer(runtime) && (
          <Action
            danger
            label={t(p.busy === 'turnOff' ? 'settings.remote.now.turnOff.busy' : 'settings.remote.now.turnOff.label')}
            line={o.appAttached ? t('settings.remote.now.turnOff.appOpen') : t('settings.remote.now.turnOff.line')}
            disabled={p.busy !== null || o.appAttached}
            onClick={p.onTurnOff}
          />
        )}
        <p className="settings-hint" role="status">
          {p.notice ?? ''}
        </p>
      </div>
    </div>
  )
}

/** Everything `nowActions` touches, handed in: the section gives the real ones, a test its own. */
export interface NowActionsDeps {
  runtime: { runtimeId: string; name: string }
  t: T
  /** A Host command on the Runtime. */
  call(cmd: string, args: Record<string, unknown>): Promise<Reply>
  confirm(q: { title: string; body: string; confirmLabel: string; cancelFocus: true }): Promise<boolean>
  /** Turns the Runtime's Astera off over the pairing's SSH route. */
  shutdown(): Promise<{ ok: true; ping: Ping } | { ok: false; code: string; message: string }>
  /** Disconnects this computer from the Runtime; `onRefused` hears why not. */
  disconnect(onRefused: (why: { code: string; message: string }) => void): Promise<boolean>
  /** Reads the status again now, the checks too when asked. */
  again(checks: boolean): Promise<void>
  /** Says a failure to the person. */
  fail(line: string): void
  busy(): NowBusy
  setBusy(b: NowBusy): void
  setNotice(line: string | null): void
  /** Tells the link store what the Runtime answered after it was turned off. */
  notePing(ping: Ping): void
  /** The pairing's state changed (disconnected, or its Astera off): whoever lists the Runtimes reads again. */
  onChanged(): void
  /** The rows whose stop is on its way, so a second press sends nothing more. A row stays here until it is gone. */
  inFlight: { has(key: string): boolean; add(key: string): unknown; delete(key: string): unknown }
  /** Whether the status read last still lists the row. */
  listed(key: string): boolean
  sleep(ms: number): Promise<void>
}

/** After a row's stop was answered, how long until the status is read again while the row is still listed, and how many
 *  times: the Runtime answers when it has ended the row, and the row's processes may take a moment more to leave. */
export const ROW_GONE_LOOK_MS = 1_000
export const ROW_GONE_LOOKS = 3

const answered = (status: number): boolean => status >= 200 && status < 300
/** The sum of a tally the Runtime sent (`{ job, session, run, terminal }`), nothing for anything else. */
const tallied = (v: unknown): number =>
  typeof v === 'object' && v !== null ? Object.values(v as Record<string, unknown>).reduce<number>((n, x) => n + (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0), 0) : 0

/** What the buttons of "지금" do (§7.7 to §7.10). A row's stop and 연결 끊기 ask nothing first; the two wide actions ask,
 *  one at a time. Every one of them ends with the status read again, so the screen shows what is there now. */
export function nowActions(d: NowActionsDeps): {
  rowStop(row: OverviewRow): Promise<void>
  stopAll(o: RuntimeOverview): Promise<void>
  turnOff(o: RuntimeOverview): Promise<void>
  disconnect(): Promise<void>
  recheck(): Promise<void>
} {
  const { t } = d
  const refusal = (r: Reply): string => {
    const body = typeof r.body === 'object' && r.body !== null ? (r.body as Record<string, unknown>) : {}
    return failureLine({ ok: false, code: typeof body.code === 'string' ? body.code : String(r.status), message: typeof body.error === 'string' ? body.error : '' }, t as never)
  }
  const thrown = (err: unknown): string => failureLine({ ok: false, code: 'FAILED', message: err instanceof Error ? err.message : String(err) }, t as never)

  return {
    async rowStop(row) {
      const key = `${row.kind}:${row.id}`
      if (row.stop === null || d.inFlight.has(key)) return
      d.inFlight.add(key)
      let ended = false
      try {
        const r = await d.call(row.stop, stopArgs(row))
        // 404: it ended by itself between the read and the press, which the read below shows
        ended = answered(r.status) || r.status === 404
        if (!ended) d.fail(refusal(r))
      } catch (err) {
        d.fail(thrown(err))
      }
      try {
        await d.again(false)
        // Ended, and the read right after may list it still: its button stays off and the list is read again shortly,
        // so the row goes without the person waiting for the next turn or pressing twice
        for (let look = 0; ended && look < ROW_GONE_LOOKS && d.listed(key); look++) {
          await d.sleep(ROW_GONE_LOOK_MS)
          await d.again(false)
        }
      } finally {
        d.inFlight.delete(key)
      }
    },

    async stopAll(o) {
      if (d.busy() !== null) return
      const ask = stopAllAsk(o)
      if (ask.total === 0) return
      const list = ask.parts.map((part) => `${t(`settings.remote.now.kind.${part.kind}`)} ${part.n}`).join(', ')
      const lines = [t('settings.remote.now.stopAll.ends', { list }), ...(ask.others > 0 ? [t('settings.remote.now.stopAll.others', { n: ask.others })] : [])]
      const yes = await d.confirm({
        title: t('settings.remote.now.stopAll.title', { name: d.runtime.name }),
        body: lines.join('\n'),
        confirmLabel: t('settings.remote.now.stopAll.label'),
        cancelFocus: true
      })
      if (!yes) return
      d.setBusy('stopAll')
      d.setNotice(null)
      try {
        const r = await d.call('runtime-stop-all', {})
        if (answered(r.status)) {
          const body = typeof r.body === 'object' && r.body !== null ? (r.body as { ended?: unknown; left?: unknown }) : {}
          const n = tallied(body.ended)
          const m = tallied(body.left)
          d.setNotice(m > 0 ? t('settings.remote.now.stopAll.doneSome', { n, m }) : t('settings.remote.now.stopAll.done', { n }))
        } else d.fail(refusal(r))
      } catch (err) {
        d.fail(thrown(err))
      }
      await d.again(false)
      d.setBusy(null)
    },

    async turnOff(o) {
      if (d.busy() !== null) return
      const ask = turnOffAsk(o)
      const lines = [
        ...(ask.total > 0 ? [t('settings.remote.now.turnOff.count', { n: ask.total })] : []),
        ...(ask.jobs === null ? [] : [t(ask.jobs === 'resume' ? 'settings.remote.now.turnOff.jobs' : 'settings.remote.now.turnOff.jobsOff')])
      ]
      const yes = await d.confirm({
        title: t('settings.remote.now.turnOff.title', { name: d.runtime.name }),
        body: lines.join('\n'),
        confirmLabel: t('settings.remote.now.turnOff.confirm'),
        cancelFocus: true
      })
      if (!yes) return
      d.setBusy('turnOff')
      d.setNotice(null)
      try {
        const r = await d.shutdown()
        if (r.ok) {
          // Off now: the band and the status bar say so at once, and the list shows the row with 켜기
          d.notePing(r.ping)
          d.onChanged()
        } else {
          d.fail(failureLine(r, t as never))
          await d.again(false)
        }
      } catch (err) {
        d.fail(thrown(err))
      }
      d.setBusy(null)
    },

    async disconnect() {
      if (await d.disconnect((why) => d.fail(failureLine({ ok: false, ...why }, t as never)))) d.onChanged()
    },

    async recheck() {
      if (d.busy() !== null) return
      d.setBusy('checks')
      await d.again(true)
      d.setBusy(null)
    }
  }
}

/** "지금" for one paired Runtime: reads its status when it opens (the checks too) and every few seconds after, resting
 *  while the window is hidden, and stops reading when it closes. */
export function RemoteNowSection(p: {
  runtime: RemoteRuntimeInfo
  previews: readonly NowPreview[]
  onClosePreview(tabId: string): void
  /** This computer disconnected from the Runtime, or turned its Astera off. */
  onChanged(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const { runtimeId, name } = p.runtime
  const [state, setState] = useState<NowState>({ phase: 'reading' })
  const [busy, setBusy] = useState<NowBusy>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** What is in flight, for a press that comes before the next render. */
  const busyNow = useRef<NowBusy>(null)
  const inFlight = useRef(new Set<string>())
  /** The same rows for the view, which turns their buttons off. */
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set())
  /** The status read last, for an action that asks right after its own read. */
  const latest = useRef<NowState>({ phase: 'reading' })
  const loop = useRef<ReturnType<typeof createNowLoop> | null>(null)
  useEffect(() => {
    const made = createNowLoop({
      read: (args) => remoteCall(runtimeId, 'runtime-overview', args),
      onState: (s) => {
        latest.current = s
        setState(s)
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      paused: () => document.hidden,
      resumed: windowShown,
      everyMs: NOW_POLL_MS,
      failedEveryMs: NOW_FAILED_POLL_MS
    })
    loop.current = made
    made.start({ rows: true, checks: true })
    return () => {
      made.stop()
      loop.current = null
    }
  }, [runtimeId])

  const actions = nowActions({
    runtime: { runtimeId, name },
    t: t as unknown as T,
    call: (cmd, args) => remoteCall(runtimeId, cmd, args),
    confirm: confirmModal,
    shutdown: () => window.api.remote.shutdownServer(runtimeId),
    disconnect: (onRefused) => disconnectServer(runtimeId, onRefused),
    again: (checks) => loop.current?.again({ rows: true, checks }) ?? Promise.resolve(),
    fail: (line) => void toast.error(line),
    busy: () => busyNow.current,
    setBusy: (b) => {
      busyNow.current = b
      setBusy(b)
    },
    setNotice,
    notePing: (ping) => noteServerPing(runtimeId, ping),
    onChanged: p.onChanged,
    inFlight: {
      has: (key) => inFlight.current.has(key),
      add: (key) => {
        inFlight.current.add(key)
        setStopping(new Set(inFlight.current))
      },
      delete: (key) => {
        inFlight.current.delete(key)
        setStopping(new Set(inFlight.current))
      }
    },
    listed: (key) => latest.current.phase === 'ready' && (latest.current.overview.rows ?? []).some((r) => `${r.kind}:${r.id}` === key),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  })
  const overview = state.phase === 'ready' ? state.overview : null

  return (
    <RemoteNowView
      runtime={p.runtime}
      state={state}
      previews={p.previews}
      busy={busy}
      stopping={stopping}
      notice={notice}
      onRowStop={(row) => void actions.rowStop(row)}
      onClosePreview={p.onClosePreview}
      onRecheck={() => void actions.recheck()}
      onDisconnect={() => void actions.disconnect()}
      onStopAll={() => overview && void actions.stopAll(overview)}
      onTurnOff={() => overview && void actions.turnOff(overview)}
    />
  )
}
